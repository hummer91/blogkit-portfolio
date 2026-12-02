'use strict';

/**
 * lib/topic-scoring.js — 글감 후보 필터·스코어
 *
 * 글감 파이프라인 v2. 정찰(naver-recon)이 부착된 후보 키워드를 **결정적 규칙**으로
 * 거르고 점수화한다. LLM 추측이 아니라 규칙으로 자르는 단계 — 네트워크·DB·LLM 접점 0의 순수 함수.
 *
 *   scoreCandidates(candidates, ctx) : 모든 후보에 score·cut(사유)·flags·signals 부착 (컷 포함 전량 반환)
 *   filterSurvivors(scored)          : 컷된 후보를 제거 (생존만)
 *   audienceWordCoverage(scored)     : 오디언스 낱말이 판정된 후보 중 몇 건에 걸렸나
 *
 * 컷/가점은 전량 반환 + 별도 필터의 2단 구조다. 컷된 후보도 score·signals 를 그대로 달고 나가야
 * 운영 화면에서 "왜 잘렸는지"를 보여줄 수 있다(전수승인 게이트의 근거).
 *
 * ── 입력 계약 ────────────────────────────────────────────────
 * candidate : discoverKeywords 레코드 { keyword, search_intent, content_type, topic_axis }
 *             + 정찰 결과 recon { totalResults, topPosts:[{title, postdate}], trend } (실패 시 null)
 * ctx       : topic-input-packet 산출 { publishedKeywords, plannedKeywords, audiences? }
 *             + now(주입형 기준시각). 중복 목록은 문자열 배열이 원칙이나 {keyword} 객체 배열도
 *             관용적으로 읽는다. audiences 가 배열이 아니면 부합 축은 타지 않는다(fail-open).
 *
 * recon.trend 는 병렬 개발이라 착지 모양이 확정 전이다. 여기서 모양을 하나로 못박으면
 * 어긋났을 때 "테스트는 green 인데 운영에선 시즌 가점이 영영 0" 인 죽은 green 이 된다. 그래서
 * readTrendPoints() 가 데이터랩 raw · 포인트 배열 · 요약본을 모두 읽고, 판독 불가는 '추세 부재'로
 * 폴백한다(가점 0 — 컷 아님). 추세는 보조 신호라 부재가 후보를 죽여선 안 된다(카드 계약).
 *
 * 최근성 계산은 ctx.now 주입형이다 — Date.now() 를 내부에서 읽으면 "동일 입력 = 동일 출력" 이
 * 깨진다(lib/keyword-research.buildCalendar 의 startDate 주입과 같은 규약).
 */

// ============================================
// 임계 상수 — 근거를 주석으로 남긴다 (카드 요구)
// 조이거나 풀 때 이 블록만 고치면 된다. 규칙 본문에 숫자를 박지 않는다.
// ============================================

/**
 * 규칙1) 소스 부족 컷 — 정찰 검색결과가 이 건수 미만이면 컷.
 * 근거: BE-11(경쟁글 수집 → 팩트 추출) 파이프라인은 참고할 경쟁글이 최소 3편은 있어야 성립한다.
 * 2편 이하로 글감을 확정하면 BE-21 팩트 리스트가 비고, 결국 "팩트 없는 폴백"으로 강등된다.
 * 글감 확정 뒤에 알아채면 이미 늦으므로 이 단계에서 미리 자른다.
 */
const MIN_SOURCE_RESULTS = 3;

/**
 * 규칙3) 경쟁 과열 컷 — 총량 임계.
 * 근거: 네이버 블로그 검색 총건수가 10만을 넘으면 이미 대형 키워드로, 신생/소규모 블로그가
 * 상위 노출을 노리기 어렵다. 단 총량만으로는 컷하지 않는다(아래 AND 게이트 참조).
 * 실데이터가 쌓이면 이 값을 브랜드별로 조정할 수 있다 — 지금은 보수적 1차 휴리스틱.
 */
const COMPETITION_TOTAL_HOT = 100000;

/** 규칙3) "최근 글"의 기준 일수. 30일 이내 발행글을 최신으로 본다. */
const COMPETITION_RECENT_DAYS = 30;

/**
 * 규칙3) 상위글 최근성 임계 — 상위 5편 중 이 편수 이상이 최근이면 "최신글이 상위를 도배" 로 본다.
 * 근거: 총량이 크면서 상위권이 최신글로 계속 갈리는 키워드는 진입해도 금방 밀린다.
 * 반대로 총량이 커도 상위글이 낡았으면 오히려 빈틈(기회)이다 — 그래서 총량 AND 최근성이다.
 * 총량 하나만으로 컷하면 "큰 시장의 낡은 빈틈"을 통째로 버리게 된다.
 */
const COMPETITION_RECENT_MIN = 4;

/** 상위글 최근성을 볼 창 — 정찰이 상위 5편을 준다. */
const TOP_POSTS_WINDOW = 5;

/**
 * 규칙4) 시즌 가점 — 데이터랩 추세 판정.
 * 포인트가 이 개수 미만이면 추세로 치지 않는다(2~3점짜리 기울기는 잡음).
 */
const TREND_MIN_POINTS = 4;

/** 후반부 평균 / 전반부 평균 이 이 비율 이상이면 상승. (+10% 이상) */
const TREND_RISE_RATIO = 1.10;

/** 후반부 평균 / 전반부 평균 이 이 비율 이하면 하락. (-10% 이하) */
const TREND_FALL_RATIO = 0.90;

// ── 점수 산식 (0~100) ────────────────────────────────────────
/** 기준점. 신호가 하나도 없는 후보(=정찰 실패)의 점수. */
const BASE_SCORE = 50;

/** 경쟁 여유 가점 최대치 — 총량이 적을수록 선형으로 크게 준다. */
const COMPETITION_ROOM_BONUS_MAX = 20;

/** 상위글이 낡았을 때(빈틈) 가점. */
const STALE_TOP_BONUS = 10;

/** 규칙4) 추세 상승 가점. */
const TREND_RISING_BONUS = 15;

/** 규칙4) 추세 하락 감점 — 감점일 뿐 컷이 아니다(시즌이 지났어도 쓸 수는 있다). */
const TREND_FALLING_PENALTY = 10;

/**
 * unverified 정책 — 정찰 실패(recon null)한 후보를 어떻게 다룰지.
 * 'pass' = 컷하지 않고 flag 만 달아 통과시킨다. 근거: 정찰 실패는 후보의 문제가 아니라
 * 우리 쪽 API 실패다. 이걸 컷하면 네이버 API 장애 때 글감이 통째로 증발한다(fail-open).
 * 나중에 조이려면 이 상수를 'cut' 으로 바꾸는 것이 아니라, UNVERIFIED_PENALTY 를 올려
 * 검증된 후보에 밀리게 하는 쪽이 안전하다.
 */
const UNVERIFIED_POLICY = 'pass';

/** unverified 감점 — 지금은 0(중립). 조이려면 이 값만 올린다. */
const UNVERIFIED_PENALTY = 0;

/**
 * 오디언스 부합 가점.
 * 15 인 이유: 추세 상승(TREND_RISING_BONUS)과 같은 크기라 새 축이 정찰 추세를 삼키지 않는다.
 * 경쟁여유 최대(20)보다는 작다 — 가점만으로는 검색량 큰 일반명사(+20 여유)를 못 끌어내린다.
 * 그래서 아래 미부합 감점과 짝을 이룬다(스프레드 25 > 20). 정찰 풀스택(20+10+15=45)보다는
 * 작아서, 소스 부족 컷을 점수만으로 덮어 1위로 올리는 일은 없다(컷은 그대로 자른다).
 */
const AUDIENCE_FIT_BONUS = 15;

/**
 * 오디언스 미부합 감점.
 * 10 인 이유: 추세 하락(TREND_FALLING_PENALTY)과 같은 크기 — 감점이지 컷이 아니다.
 * 가점만 두면 여유 +20 인 일반명사가 부합 후보(여유 0 +15)를 계속 이긴다(80 > 75).
 * 감점 10을 더해야 고검색 부합(75)이 저검색 미부합(70)을 뒤집는다. 축이 처음이라
 * 오판 비용이 크므로 컷은 만들지 않고, words_avoid 히트에도 추가 감점을 두지 않는다
 * (판정은 1차 어휘 히트만 — avoid 는 signals 근거로만 남긴다).
 */
const AUDIENCE_MISS_PENALTY = 10;

/**
 * 넓은 낱말 비율 임계 — 판정된 후보 중 이 비율 이상에 걸린 오디언스 낱말은 '넓다'로 본다.
 * 0.8 인 이유: 픽스처(2026-W33 실키워드 10개) 실측에서 좁은 카드의 최대 커버리지는
 * `블로그 마케팅`·`블로그 브랜딩` 각 2/10(20%)인데, 광역 낱말 `블로그` 하나를 넣으면 10/10(100%)이
 * 된다. 20% 와 100% 사이가 텅 비어 있어 임계를 그 사이 어디에 놓아도 헛경고가 나지 않는다.
 * 100% 쪽에 붙여 두는 편이 안전하다 — 이 축은 "축이 조용히 죽었다"를 알리는 경고라 과잉 경보가
 * 나면 사람이 곧 무시하게 된다(경고 하나당 사람의 확인 비용이 붙는다).
 */
const AUDIENCE_BROAD_WORD_RATIO = 0.8;

/**
 * 넓은 낱말 최소 판정 건수 — 판정된 후보가 이 수 미만이면 비율이 100% 라도 넓다고 하지 않는다.
 * 비율 가드와 별개로 필요한 이유: 후보 2건 중 2건도 100% 지만 그건 낱말이 넓다는 증거가 아니라
 * 표본이 작다는 뜻이다. 5인 이유는 한 주차 제안 풀이 보통 8~10건이라(실측 10건) 그 절반이
 * 안 되는 표본으로는 "이 낱말이 풀 전체를 먹는다"를 말할 수 없기 때문이다.
 */
const AUDIENCE_BROAD_MIN_JUDGED = 5;

// ── 오디언스 부합 판정 ────────────────────────────────
// "이 키워드로 검색해 오는 사람이 우리 독자인가"를 묻는 축의 임계·어휘원.
// 아래 판정을 scoreCandidate 가점/감점·signals·flags 에 잇는다.

/**
 * 1차 어휘원 — words_use(쓸 말) · examples(예시)만 낱말로 본다.
 * definition·pain 을 안 쓰는 이유: 둘 다 문장이다("수술 뒤 아픈 게 정상인지 몰라 불안하다").
 * 문장에서 낱말을 뽑으려면 조사·어미를 떼야 하는데(불안하다→불안), 이 파일은 require 0 의 순수
 * lib 라 형태소 분석기를 못 쓴다. 공백 토큰만으로 자르면 '정상인지'·'아픈' 같은 활용형이 그대로
 * 어휘가 돼 어떤 키워드에도 안 걸리거나(활용형 불일치), '있는'·'하는' 처럼 아무 데나 걸린다.
 * 즉 근거로 쓸 수 없는 잡음이라 어휘원에서 뺀다 — 대신 definition 은 "어느 오디언스인지"를
 * 사람이 알아보는 이름표로만 쓴다(hits[].audience).
 */
const AUDIENCE_VOCAB_FIELDS = Object.freeze(['words_use', 'examples']);

/** 반대 근거 어휘원 — 부합 근거와 절대 섞지 않고 따로 센다(카드 요구 4). */
const AUDIENCE_AVOID_FIELD = 'words_avoid';

/**
 * 최소 길이 가드 — 정규화 후 이 글자 수 미만인 낱말은 매칭에서 제외한다.
 * 근거: 매칭 규약이 "정규화 뒤 부분문자열 포함"이라(한국어는 토큰 동등으로 보면 '잇몸통증' 안의
 * '잇몸'을 영영 못 잡는다) 짧은 낱말일수록 아무 키워드에나 박힌다 — 1자 '치'는 '김치찌개'·'가치'·
 * '설치'에 전부 걸려 근거가 되지 못한다.
 * 값이 2인 이유: 한국어 핵심 낱말의 상당수가 2자다(잇몸·치아·통증·비용). 3으로 올리면 이것들이
 * 통째로 죽어 축 자체가 거의 안 걸린다 — 과잉매칭보다 과소매칭 쪽 손해가 크다.
 * 남는 위험: 라틴 문자 2자('ai' 가 'main' 에 걸리는 류). 지금 어휘원이 한국어 중심이라 감수하고,
 * 실데이터에서 오탐이 보이면 문자종별 임계로 쪼갠다(이 상수만 고치면 되는 자리).
 */
const MIN_AUDIENCE_WORD_LENGTH = 2;

/** 부합 판정 세 갈래 — 다음 태스크가 이 문자열을 그대로 signals 에 싣는다. */
const AUDIENCE_VERDICTS = Object.freeze({
  fit: 'fit',         // 부합      — 1차 어휘가 후보 키워드에 걸렸다
  unfit: 'unfit',     // 미부합    — 판정은 했는데 걸린 낱말이 없다
  unknown: 'unknown', // 판정 안 함 — 판정할 카드가 없다(0장·깨짐·비쿼리형만·키워드 없음)
});

/** 컷 사유 코드 → 사람이 읽는 라벨. */
const CUT_REASONS = Object.freeze({
  duplicate: '중복',
  source_thin: '소스 부족',
  competition_hot: '경쟁 과열',
});

/**
 * 컷 우선순위 — 여러 규칙에 동시에 걸린 후보의 대표 사유를 정한다.
 * 중복이 최우선인 이유: 중복은 정찰 성패와 무관한 **확정** 컷이다(이미 쓴 글감은 정찰 결과가
 * 아무리 좋아도 못 쓴다). 그래서 정찰 실패한 unverified 후보도 중복이면 잘린다.
 */
const CUT_PRECEDENCE = Object.freeze(['duplicate', 'source_thin', 'competition_hot']);

// ============================================
// 키워드 정규화 · 중복 판정
// ============================================

/**
 * 키워드 정규화 — 소문자화 + 공백·문장부호 제거. 중복 "완전/정규화 일치" 판정의 기반.
 * '노트북 추천' / '노트북추천' / '노트북, 추천!' 은 모두 같은 글감이다.
 * @param {*} value
 * @returns {string} 정규화 문자열(비문자 입력은 '')
 */
function normalizeKeyword(value) {
  if (typeof value !== 'string') return '';
  return value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

/**
 * 키워드 → 토큰 집합. 중복 "부분일치"(토큰 포함관계) 판정용.
 * @param {*} value
 * @returns {string[]} 정규화된 토큰 배열
 */
function tokenizeKeyword(value) {
  if (typeof value !== 'string') return [];
  return value
    .normalize('NFKC')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/** 중복 목록 원소 관용 읽기 — 문자열 또는 {keyword} 객체(패킷). */
function readKeyword(entry) {
  if (typeof entry === 'string') return entry;
  if (entry && typeof entry === 'object' && typeof entry.keyword === 'string') return entry.keyword;
  return '';
}

/** a 의 토큰집합이 b 의 부분집합인가. (빈 집합은 부분집합으로 치지 않는다 — 전건 컷 방지) */
function isTokenSubset(a, b) {
  if (a.length === 0 || b.length === 0) return false;
  const setB = new Set(b);
  return a.every((t) => setB.has(t));
}

/**
 * 두 키워드가 같은 글감인가 — 완전/정규화 일치 또는 토큰 포함관계.
 * 포함관계를 중복으로 보는 이유: '임플란트 비용' 과 '강남 임플란트 비용' 은 검색의도가 겹쳐
 * 자기잠식(cannibalization)한다. 한쪽이 다른 쪽의 부분집합이면 같은 글감으로 취급한다.
 * 단순 토큰 교집합(예: '임플란트 비용' vs '임플란트 통증')은 중복이 아니다 — 과잉 컷 방지.
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function isSameTopic(a, b) {
  const na = normalizeKeyword(a);
  const nb = normalizeKeyword(b);
  if (!na || !nb) return false;
  if (na === nb) return true; // 완전·정규화 일치
  const ta = tokenizeKeyword(a);
  const tb = tokenizeKeyword(b);
  return isTokenSubset(ta, tb) || isTokenSubset(tb, ta); // 부분일치(양방향)
}

/**
 * 중복 컷 판정 — 발행이력/발행예정 중 먼저 걸리는 쪽을 사유로 돌려준다.
 * @param {string} keyword
 * @param {object} ctx
 * @returns {{source:string, matched:string}|null}
 */
function findDuplicate(keyword, ctx) {
  const sources = [
    { label: '이미 발행한', list: ctx.publishedKeywords },
    { label: '발행 예정인', list: ctx.plannedKeywords },
  ];
  for (const { label, list } of sources) {
    for (const entry of Array.isArray(list) ? list : []) {
      const existing = readKeyword(entry);
      if (existing && isSameTopic(keyword, existing)) {
        return { source: label, matched: existing };
      }
    }
  }
  return null;
}

// ============================================
// 정찰 신호 읽기 (계약 — 관용 파서)
// ============================================

/**
 * 추세 데이터에서 ratio 포인트만 뽑는다. 착지 모양이 미확정이라 셋 다 읽는다:
 *   - 데이터랩 raw   : { results: [{ data: [{period, ratio}] }] }
 *   - 벗겨낸 배열     : [{period, ratio}] 또는 [숫자]
 *   - 요약본(direction) 은 여기가 아니라 trendDirection 이 직접 처리
 * 판독 불가는 빈 배열 — throw 하지 않는다.
 * @param {*} trend
 * @returns {number[]} ratio 시계열
 */
function readTrendPoints(trend) {
  let raw = null;
  if (Array.isArray(trend)) {
    raw = trend;
  } else if (trend && typeof trend === 'object') {
    if (Array.isArray(trend.data)) {
      raw = trend.data;
    } else if (Array.isArray(trend.results) && trend.results[0] && Array.isArray(trend.results[0].data)) {
      raw = trend.results[0].data;
    }
  }
  if (!Array.isArray(raw)) return [];
  const points = [];
  for (const p of raw) {
    if (Number.isFinite(p)) points.push(p);
    else if (p && typeof p === 'object' && Number.isFinite(p.ratio)) points.push(p.ratio);
  }
  return points;
}

/** 산술평균. 빈 배열은 0. */
function mean(nums) {
  if (nums.length === 0) return 0;
  return nums.reduce((s, n) => s + n, 0) / nums.length;
}

/**
 * 추세 방향 판정 — 전반부 평균 대비 후반부 평균의 비율.
 * 요약본({direction})이 오면 그대로 신뢰한다(앞 단계가 이미 판정한 경우).
 * 포인트가 TREND_MIN_POINTS 미만이거나 판독 불가면 'absent'(가점 0, 컷 아님).
 * @param {*} trend
 * @returns {'rising'|'falling'|'flat'|'absent'}
 */
function trendDirection(trend) {
  if (trend && typeof trend === 'object' && !Array.isArray(trend)
      && ['rising', 'falling', 'flat'].includes(trend.direction)) {
    return trend.direction;
  }
  const points = readTrendPoints(trend);
  if (points.length < TREND_MIN_POINTS) return 'absent';

  const half = Math.floor(points.length / 2);
  const earlier = mean(points.slice(0, half));
  const later = mean(points.slice(points.length - half)); // 홀수면 가운데 1점은 버린다

  if (earlier === 0) return later > 0 ? 'rising' : 'flat';
  const ratio = later / earlier;
  if (ratio >= TREND_RISE_RATIO) return 'rising';
  if (ratio <= TREND_FALL_RATIO) return 'falling';
  return 'flat';
}

/** 'YYYYMMDD'(네이버 오픈API postdate) 또는 'YYYY-MM-DD' → UTC ms. 판독 불가는 null. */
function parsePostdate(value) {
  if (typeof value !== 'string') return null;
  const m = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return Date.UTC(y, mo - 1, d);
}

/** 기준시각 관용 읽기 — Date | 'YYYY-MM-DD' | ms. 미지정이면 현재시각. */
function resolveNow(now) {
  if (now instanceof Date && !Number.isNaN(now.getTime())) return now.getTime();
  if (Number.isFinite(now)) return now;
  if (typeof now === 'string') {
    const parsed = parsePostdate(now);
    if (parsed !== null) return parsed;
    const d = Date.parse(now);
    if (!Number.isNaN(d)) return d;
  }
  return Date.now();
}

/**
 * 상위글 중 "최근"(COMPETITION_RECENT_DAYS 이내) 편수. 판독 불가한 postdate 는 세지 않는다
 * (모르는 날짜를 최근으로 치면 과잉 컷이 된다 — fail-open).
 * @param {Array} topPosts
 * @param {number} nowMs
 * @returns {number}
 */
function countRecentTopPosts(topPosts, nowMs) {
  if (!Array.isArray(topPosts)) return 0;
  const cutoff = nowMs - COMPETITION_RECENT_DAYS * 86400000;
  let count = 0;
  for (const post of topPosts.slice(0, TOP_POSTS_WINDOW)) {
    const at = parsePostdate(post && post.postdate);
    if (at !== null && at >= cutoff) count += 1;
  }
  return count;
}

// ============================================
// 오디언스 부합 판정
// ============================================
//
// 지금까지의 신호는 전부 검색시장 지표였다(경쟁 총건수·상위글 최근성·추세). 독자가 누구인지는
// 한 군데도 안 봤다. 여기서 "이 키워드로 검색해 오는 사람이 우리 독자인가"를 결정적 규칙으로 묻는다.
//
// 오디언스 카드(6필드) 정본은 lib/audience-card.js 지만 **require 하지 않는다** — 이 파일은
// require 0 · DB 0 · LLM 0 의 순수 lib 다. 카드는 호출자가 넘겨준 배열만 읽는다(DB 재조회 없음).
// 그래서 카드 모양이 조금 어긋나도(문자열·null·필드 누락) 던지지 않고 '판정 안 함'으로 닫는다.
//
// 이 단계는 판정과 근거만 만든다. scoreCandidate 가 ctx.audiences 가 배열일 때
// 이 함수를 불러 가점/감점·signals·flags 에 잇는다.

/** is_query_type 관용 읽기 — 폼에서 오는 "true" 문자열까지만 수용(audience-card.js 관례). 추측 금지. */
function isQueryAudience(card) {
  if (card.is_query_type === true) return true;
  return typeof card.is_query_type === 'string' && card.is_query_type.trim().toLowerCase() === 'true';
}

/**
 * 카드에서 어휘를 뽑는다.
 * @returns {{words: Array<{word:string, field:string, norm:string}>, written:number}}
 *   words   : 최소 길이 가드를 통과해 실제로 매칭에 쓸 낱말(정규화 중복 제거, 필드 순서 보존)
 *   written : 가드 이전에 카드에 **적혀 있던** 낱말 수. "판정할 카드인가"는 이걸로 본다 —
 *             낱말을 적어뒀는데 전부 너무 짧아 못 쓰는 카드는 '판정 안 함'이 아니라 '미부합'이다
 *             (사람은 어휘를 채워넣었고, 그 어휘로는 이 후보가 안 걸린 것이므로).
 */
function readAudienceVocab(card, fields) {
  const words = [];
  const seen = new Set();
  let written = 0;
  for (const field of fields) {
    const value = card[field];
    // 배열이 정본이고, 콤마 구분 문자열은 관용 수용(audience-card.js toStringList 와 같은 폭).
    const list = Array.isArray(value) ? value : (typeof value === 'string' ? value.split(',') : []);
    for (const item of list) {
      if (typeof item !== 'string') continue;
      const word = item.trim();
      if (!word) continue;
      written += 1;
      const norm = normalizeKeyword(word);
      if (norm.length < MIN_AUDIENCE_WORD_LENGTH) continue; // 과잉매칭 가드
      if (seen.has(norm)) continue; // 같은 낱말이 여러 어휘원에 있어도 근거는 1건
      seen.add(norm);
      words.push({ word, field, norm });
    }
  }
  return { words, written };
}

/** 정규화된 후보 키워드에 실제로 들어 있는 낱말만 근거로 만든다(부분문자열 포함). */
function matchAudienceWords(words, normKeyword, index, label) {
  return words
    .filter((w) => normKeyword.includes(w.norm))
    .map((w) => ({ index, audience: label, field: w.field, word: w.word }));
}

/** 근거 배열 → 사람이 읽는 한 줄. 길어지지 않게 앞 3건만 적고 나머지는 건수로 줄인다. */
function describeAudienceHits(hits) {
  const head = hits.slice(0, 3).map((h) => `"${h.word}"(${h.audience}·${h.field})`).join(', ');
  return hits.length > 3 ? `${head} 외 ${hits.length - 3}건` : head;
}

/**
 * 후보 1건이 오디언스 카드와 부합하는지 판정한다 — 순수 함수, 입력 불변.
 *
 * 매칭 규약: normalizeKeyword 로 양쪽을 정규화(소문자화 + 공백·문장부호 제거)한 뒤 **부분문자열
 * 포함**으로 본다. 토큰 동등만 보면 '임플란트 후 잇몸통증' 안의 '잇몸'을 못 잡아 한국어에서는
 * 거의 안 걸린다(붙여 쓰는 복합어가 기본형이라서). 과잉매칭은 MIN_AUDIENCE_WORD_LENGTH 가 막는다.
 *
 * is_query_type=false 인 오디언스는 **판정 분모에서 뺀다**. 이 함수가 묻는 것은 "이 키워드로
 * 검색해 오는 사람이 우리 독자인가"인데, 검색으로 오지 않는 독자와의 부합은 그 물음의 답이 될 수
 * 없기 때문이다(그 카드에 걸렸다고 검색 글감으로서 좋다는 근거가 되지 않는다). 다만 걸린 낱말을
 * 버리면 근거가 사라지므로 non_query_hits 로 따로 남긴다 — 브랜드 적합성은 맞는데 검색 유입은
 * 아니라는 신호라, 다음 단계가 원하면 참고할 수 있다.
 *
 * @param {object} candidate 후보 1건(keyword 만 읽는다)
 * @param {Array<object>} audiences blog_goals.audiences 카드 배열(호출자가 넘겨준 그대로)
 * @returns {{verdict:string, reason:string, hits:Array, avoid_hits:Array, avoid_reason:(string|null),
 *            non_query_hits:Array, checked_audiences:number}}
 */
function audienceFit(candidate, audiences) {
  const keyword = candidate && typeof candidate.keyword === 'string' ? candidate.keyword : '';
  const normKeyword = normalizeKeyword(keyword);

  const hits = [];
  const avoidHits = [];
  const nonQueryHits = [];
  let checked = 0;

  const close = (verdict, reason) => ({
    verdict,
    reason,
    hits,
    avoid_hits: avoidHits,
    avoid_reason: avoidHits.length > 0 ? `반대 근거 — ${describeAudienceHits(avoidHits)}` : null,
    non_query_hits: nonQueryHits,
    checked_audiences: checked,
  });

  // fail-open ①: 판정할 후보가 없다(키워드 비었거나 문자열 아님).
  if (!normKeyword) return close(AUDIENCE_VERDICTS.unknown, '판정 안 함 — 후보 키워드를 읽을 수 없음');
  // fail-open ②: 카드 배열이 아니거나 0장.
  if (!Array.isArray(audiences) || audiences.length === 0) {
    return close(AUDIENCE_VERDICTS.unknown, '판정 안 함 — 오디언스 카드가 없음');
  }

  audiences.forEach((card, index) => {
    if (!card || typeof card !== 'object' || Array.isArray(card)) return; // 깨진 카드는 건너뛴다
    const use = readAudienceVocab(card, AUDIENCE_VOCAB_FIELDS);
    const avoid = readAudienceVocab(card, [AUDIENCE_AVOID_FIELD]);
    if (use.written + avoid.written === 0) return; // 어휘가 한 톨도 없는 카드는 판정 근거가 못 된다

    // 사람이 어느 카드인지 알아보는 이름표. definition 은 어휘로는 안 쓰고 여기에만 쓴다.
    const label = typeof card.definition === 'string' && card.definition.trim()
      ? card.definition.trim()
      : `${index + 1}번 오디언스`;

    if (!isQueryAudience(card)) {
      nonQueryHits.push(...matchAudienceWords(use.words, normKeyword, index, label));
      return; // 분모에도 avoid 에도 넣지 않는다 — 판정 밖 카드다
    }

    checked += 1;
    hits.push(...matchAudienceWords(use.words, normKeyword, index, label));
    avoidHits.push(...matchAudienceWords(avoid.words, normKeyword, index, label));
  });

  // fail-open ③: 읽을 수 있는 쿼리형 카드가 한 장도 없었다.
  if (checked === 0) {
    return close(AUDIENCE_VERDICTS.unknown, '판정 안 함 — 읽을 수 있는 쿼리형 오디언스 카드가 없음');
  }
  // 판정은 1차 어휘 히트만으로 정한다. words_avoid 는 반대 근거로 따로 세어 내보내고 여기 섞지
  // 않는다 — 점수 산식은 unfit 감점만 두고 avoid 히트에는 추가 감점을 두지 않는다.
  if (hits.length === 0) {
    return close(AUDIENCE_VERDICTS.unfit, `미부합 — 오디언스 ${checked}장의 어휘 중 걸린 낱말 없음`);
  }
  return close(AUDIENCE_VERDICTS.fit, `부합 — ${describeAudienceHits(hits)}`);
}

// ============================================
// 오디언스 낱말 커버리지
// ============================================
//
// audienceFit 은 후보 1건씩만 본다 — 후보마다 "어느 낱말이 걸렸나"는 남지만 풀 전체를 가로지르는
// 시야가 없다. 그래서 낱말이 넓으면(예: `블로그` 한 낱말) 그 주차 후보가 전부 부합이 되어 다 같이
// +15 를 받고 순위가 하나도 안 바뀐다 — 축을 넣기 전과 사실상 같은 상태인데 보고에는 "독자 부합
// 축 적용"으로 찍힌다. 여기서 낱말 하나가 몇 건에 걸렸는지를 세어 그 상태를 보이게 만든다.
//
// 분모는 **판정된 후보 수**(verdict !== unknown)다. 카드 장수도, 전체 후보 수도 아니다 —
// 통합 수리가 결과 보고를 이 기준으로 고쳤으므로, 여기서 어긋나면 화면의 두 숫자가 서로
// 다른 말을 한다(같은 낱말이 "10건 중 10건"과 "12건 중 10건"으로 동시에 찍히는 식).
//
// 집계원은 signals.audience.hits[] 뿐이다. avoid_hits(반대 근거)·non_query_hits(판정 분모 밖
// 카드)는 세지 않는다 — 판정에 안 쓰인 히트를 커버리지에 섞으면 경고가 판정과 다른 말을 한다.

/** 후보 1건에서 판정에 쓰인 히트 배열만 관용적으로 읽는다. 판정 안 함(unknown)·깨진 모양은 null. */
function readJudgedAudience(scored) {
  if (!scored || typeof scored !== 'object' || Array.isArray(scored)) return null;
  const signals = scored.signals;
  if (!signals || typeof signals !== 'object' || Array.isArray(signals)) return null;
  const audience = signals.audience;
  if (!audience || typeof audience !== 'object' || Array.isArray(audience)) return null;
  if (typeof audience.verdict !== 'string' || audience.verdict === AUDIENCE_VERDICTS.unknown) return null;
  return audience;
}

/**
 * 채점된 후보 풀에서 오디언스 낱말별 커버리지를 센다 — 순수 함수, 입력 불변.
 *
 * 낱말 동일성은 normalizeKeyword 기준으로 합친다('블로그 마케팅' 과 '블로그마케팅' 은 한 낱말).
 * 한 후보에서 같은 낱말이 여러 카드에 걸려도 1건이다(커버리지는 "몇 건에 걸렸나"지 "몇 번
 * 걸렸나"가 아니다). 대신 어느 오디언스에서 온 낱말인지는 audiences 에 라벨로 누적한다.
 *
 * @param {Array} scoredCandidates scoreCandidates 결과(다른 모양이 섞여 있어도 던지지 않는다)
 * @returns {{judged:number, words:Array<{word:string, field:string, audiences:string[],
 *            hits:number, ratio:number, broad:boolean}>, broad:Array}}
 *          words 는 hits 내림차순, 동률이면 첫 등장 순서(결정적). broad 는 그중 broad=true 만.
 */
function audienceWordCoverage(scoredCandidates) {
  if (!Array.isArray(scoredCandidates)) return { judged: 0, words: [], broad: [] };

  let judged = 0;
  const rows = new Map(); // 정규화 낱말 → 행. Map 삽입 순서 = 첫 등장 순서(동률 정렬의 기준).

  for (const scored of scoredCandidates) {
    const audience = readJudgedAudience(scored);
    if (!audience) continue;
    judged += 1;

    const counted = new Set(); // 한 후보 안에서 같은 낱말은 1건까지만
    for (const hit of Array.isArray(audience.hits) ? audience.hits : []) {
      if (!hit || typeof hit !== 'object' || typeof hit.word !== 'string') continue;
      const norm = normalizeKeyword(hit.word);
      if (!norm) continue;

      let row = rows.get(norm);
      if (!row) {
        row = {
          word: hit.word, // 첫 등장 원문을 대표 표기로 쓴다(사람이 카드에서 찾을 수 있게)
          field: typeof hit.field === 'string' ? hit.field : '',
          audiences: [],
          hits: 0,
        };
        rows.set(norm, row);
      }
      if (typeof hit.audience === 'string' && hit.audience && !row.audiences.includes(hit.audience)) {
        row.audiences.push(hit.audience);
      }
      if (counted.has(norm)) continue;
      counted.add(norm);
      row.hits += 1;
    }
  }

  const words = [...rows.values()]
    .map((row, order) => {
      const ratio = judged > 0 ? row.hits / judged : 0;
      return {
        ...row,
        ratio,
        broad: judged >= AUDIENCE_BROAD_MIN_JUDGED && ratio >= AUDIENCE_BROAD_WORD_RATIO,
        _order: order,
      };
    })
    .sort((a, b) => b.hits - a.hits || a._order - b._order) // 동률은 첫 등장 순서(결정적)
    .map(({ _order, ...row }) => row);

  return { judged, words, broad: words.filter((w) => w.broad) };
}

/**
 * 넓은 낱말에 걸린 후보의 signals.audience 에 broad_hits 를 되붙인다(2-pass 의 뒷단).
 * 되붙이는 값은 커버리지 낱말 행 그대로다 — 후보 하나만 들고도 "`블로그` 10/10(100%)" 을 그릴 수
 * 있어야 소비자(근거 줄·보고 경고)가 커버리지 객체를 따로 들고 다니지 않는다.
 * 안 걸린 후보에는 **키를 만들지 않는다** — 빈 배열이라도 붙이면 옛 signals 모양이 달라진다.
 */
function attachBroadHits(scored, coverage) {
  if (coverage.broad.length === 0) return scored;
  const broadByNorm = coverage.broad.map((row) => ({ norm: normalizeKeyword(row.word), row }));

  for (const candidate of scored) {
    const audience = readJudgedAudience(candidate);
    if (!audience) continue;
    const norms = new Set(
      (Array.isArray(audience.hits) ? audience.hits : [])
        .filter((h) => h && typeof h === 'object' && typeof h.word === 'string')
        .map((h) => normalizeKeyword(h.word)),
    );
    const broadHits = broadByNorm.filter(({ norm }) => norms.has(norm)).map(({ row }) => row);
    if (broadHits.length > 0) audience.broad_hits = broadHits;
  }
  return scored;
}

// ============================================
// 독자 부합 축 적용 여부
// ============================================
//
// 축이 꺼진 채 채점됐다는 사실은 지금 세션 콘솔 보고에만 남는다 — 결과만 봐서는
// 적용된 채점과 그렇지 않은 채점이 구별되지 않는다(Q-11). 이 함수가 채점 결과를 읽어 축 적용
// 여부를 3값으로 판정해 내보낸다. 점수 산식·scoreCandidates 반환 모양은 무변경이다(fail-open
// 회귀 0 — 표식은 결과에 되붙이지 않고, 소비자(topic-brief)가 이 함수로 읽어 영속한다).
//
// 판정 규약은 통합 수리와 같다: 축의 적용 여부는 카드 장수가 아니라 실제 판정된 후보
// (verdict !== unknown)로 센다. 판정 흔적이 하나도 없을 때만 audiences 입력(카드 유무)으로
// not_applied/unknown 을 가른다 — 흔적이 없으면 입력 주장이 유일한 근거다.

const AUDIENCE_AXIS_STATUS = Object.freeze({
  applied: 'applied',         // 적용됨 — 판정된 후보(fit/unfit)가 존재한다
  not_applied: 'not_applied', // 미적용 — 오디언스 카드 없음(비배열·0장), 축을 아예 타지 않았다
  unknown: 'unknown',         // 판정 불가 — 카드는 있으나 판정된 후보가 없다(전부 비쿼리형·어휘 빈 카드)
});

/**
 * 채점 결과 풀에서 독자 부합 축의 적용 상태를 3값으로 판정한다 — 순수 함수, 입력 불변.
 * @param {Array} scoredCandidates scoreCandidates 결과(깨진 모양이 섞여 있어도 던지지 않는다)
 * @param {*} audiences 채점 때 ctx.audiences 로 주입했던 그 배열(모르면 비배열을 넘긴다)
 * @returns {string} AUDIENCE_AXIS_STATUS 값
 */
function audienceAxisStatus(scoredCandidates, audiences) {
  if (Array.isArray(scoredCandidates)) {
    for (const scored of scoredCandidates) {
      if (readJudgedAudience(scored)) return AUDIENCE_AXIS_STATUS.applied;
    }
  }
  return Array.isArray(audiences) && audiences.length > 0
    ? AUDIENCE_AXIS_STATUS.unknown
    : AUDIENCE_AXIS_STATUS.not_applied;
}

// ============================================
// 점수·컷 산출
// ============================================

/** 경쟁 여유 가점 — 총량이 적을수록 선형으로 크게. 임계 이상은 0. */
function competitionRoomBonus(totalResults) {
  if (totalResults === null || totalResults >= COMPETITION_TOTAL_HOT) return 0;
  const room = 1 - (totalResults / COMPETITION_TOTAL_HOT);
  return Math.round(COMPETITION_ROOM_BONUS_MAX * room);
}

function clampScore(n) {
  return Math.max(0, Math.min(100, Math.round(n)));
}

/**
 * 후보 1건 채점 — score·cut·cut_reason·flags·signals 를 부착한 **새 객체**를 돌려준다(입력 불변).
 * @param {object} candidate
 * @param {object} ctx
 * @param {number} nowMs
 * @returns {object}
 */
function scoreCandidate(candidate, ctx, nowMs) {
  const keyword = candidate && typeof candidate.keyword === 'string' ? candidate.keyword : '';
  const recon = candidate && candidate.recon && typeof candidate.recon === 'object' ? candidate.recon : null;

  // ── 신호 추출 ──
  // totalResults 가 숫자가 아니면 "정찰 못함"(unverified) — "0건으로 확인됨"(source_thin)과 다르다.
  const totalResults = recon && Number.isFinite(recon.totalResults) ? recon.totalResults : null;
  const unverified = totalResults === null;
  const topPosts = recon && Array.isArray(recon.topPosts) ? recon.topPosts : [];
  const recentTopPosts = countRecentTopPosts(topPosts, nowMs);
  const trend = trendDirection(recon ? recon.trend : null);
  const staleTop = topPosts.length > 0 && recentTopPosts < COMPETITION_RECENT_MIN;

  // ── 컷 판정 (전부 계산한 뒤 CUT_PRECEDENCE 로 대표 사유를 고른다) ──
  const cuts = {};

  const dup = findDuplicate(keyword, ctx);
  if (dup) {
    cuts.duplicate = `${CUT_REASONS.duplicate} — ${dup.source} 키워드와 겹침("${dup.matched}")`;
  }

  if (!unverified && totalResults < MIN_SOURCE_RESULTS) {
    cuts.source_thin = `${CUT_REASONS.source_thin} — 정찰 결과 ${totalResults}건 < 최소 ${MIN_SOURCE_RESULTS}건 `
      + '(BE-11 팩트 파이프라인 성립 불가)';
  }

  if (!unverified && totalResults >= COMPETITION_TOTAL_HOT && recentTopPosts >= COMPETITION_RECENT_MIN) {
    cuts.competition_hot = `${CUT_REASONS.competition_hot} — 총 ${totalResults}건 + 상위 ${topPosts.length}편 중 `
      + `${recentTopPosts}편이 최근 ${COMPETITION_RECENT_DAYS}일 (신규 진입 난망)`;
  }

  const cut = CUT_PRECEDENCE.find((code) => cuts[code]) || null;

  // ── 점수 ──
  let score = BASE_SCORE;
  score += competitionRoomBonus(totalResults);
  if (staleTop) score += STALE_TOP_BONUS;
  if (trend === 'rising') score += TREND_RISING_BONUS;
  if (trend === 'falling') score -= TREND_FALLING_PENALTY;
  if (unverified) score -= UNVERIFIED_PENALTY;

  // ── 오디언스 부합 축 — 배열이 있을 때만. 없으면 점수·flags·signals 가 지금과 동일.
  // 컷은 만들지 않는다. unknown(판정 안 함)은 가감 0 · 플래그 없음.
  const audience = ctx && Array.isArray(ctx.audiences)
    ? audienceFit(candidate, ctx.audiences)
    : null;
  if (audience && audience.verdict === AUDIENCE_VERDICTS.fit) score += AUDIENCE_FIT_BONUS;
  if (audience && audience.verdict === AUDIENCE_VERDICTS.unfit) score -= AUDIENCE_MISS_PENALTY;

  // ── flags (결정적 순서) ──
  const flags = [];
  if (unverified) flags.push('unverified');
  if (staleTop) flags.push('stale_top');
  if (trend === 'rising') flags.push('trend_rising');
  if (trend === 'falling') flags.push('trend_falling');
  if (audience && audience.verdict === AUDIENCE_VERDICTS.fit) flags.push('audience_fit');
  if (audience && audience.verdict === AUDIENCE_VERDICTS.unfit) flags.push('audience_unfit');

  return {
    ...candidate,
    score: clampScore(score),
    cut,
    cut_reason: cut ? cuts[cut] : null,
    flags,
    signals: {
      totalResults,
      topPosts: topPosts.length,
      recentTopPosts,
      trend,
      ...(audience ? { audience } : {}),
    },
  };
}

/**
 * 후보 전량 채점 — 컷된 후보도 그대로 반환한다(사유를 보여주기 위해). 입력 순서 보존·입력 불변.
 *
 * 2-pass 다. 1패스로 전량 채점한 뒤(후보 1건씩) 풀 전체의 낱말 커버리지를 세어, 넓은 낱말에
 * 걸린 후보의 signals.audience 에 broad_hits 를 되붙인다. 커버리지는 풀이 다 채점돼야 나오므로
 * 1패스 안에서는 알 수 없다. 되붙임은 ctx.audiences 가 배열일 때만 — 축이 꺼져 있으면 부합 판정
 * 자체가 없으니 아무것도 붙지 않는다(무회귀).
 *
 * @param {Array} candidates 레코드 + recon 부착
 * @param {object} [ctx] { publishedKeywords, plannedKeywords, audiences, now }
 * @returns {Array} 각 후보에 score·cut·cut_reason·flags·signals 부착
 */
function scoreCandidates(candidates, ctx) {
  if (!Array.isArray(candidates)) return [];
  const context = ctx && typeof ctx === 'object' ? ctx : {};
  const nowMs = resolveNow(context.now);
  const scored = candidates.map((c) => scoreCandidate(c, context, nowMs));
  if (!Array.isArray(context.audiences)) return scored; // 축 미적용 — 되붙일 것이 없다
  return attachBroadHits(scored, audienceWordCoverage(scored));
}

/**
 * 생존 후보만 남기는 필터 — cut 이 붙은 후보를 제거한다. 순서 보존.
 * @param {Array} scored scoreCandidates 결과
 * @returns {Array}
 */
function filterSurvivors(scored) {
  if (!Array.isArray(scored)) return [];
  return scored.filter((c) => c && !c.cut);
}

module.exports = {
  // 임계·정책 상수 (조이려면 여기만)
  MIN_SOURCE_RESULTS,
  COMPETITION_TOTAL_HOT,
  COMPETITION_RECENT_DAYS,
  COMPETITION_RECENT_MIN,
  TOP_POSTS_WINDOW,
  TREND_MIN_POINTS,
  TREND_RISE_RATIO,
  TREND_FALL_RATIO,
  BASE_SCORE,
  COMPETITION_ROOM_BONUS_MAX,
  STALE_TOP_BONUS,
  TREND_RISING_BONUS,
  TREND_FALLING_PENALTY,
  UNVERIFIED_POLICY,
  UNVERIFIED_PENALTY,
  CUT_REASONS,
  CUT_PRECEDENCE,
  // 오디언스 부합 산식 상수 (조이려면 여기만)
  AUDIENCE_FIT_BONUS,
  AUDIENCE_MISS_PENALTY,
  // 넓은 낱말 임계 (조이려면 여기만)
  AUDIENCE_BROAD_WORD_RATIO,
  AUDIENCE_BROAD_MIN_JUDGED,
  // 오디언스 부합 판정 상수
  AUDIENCE_VOCAB_FIELDS,
  AUDIENCE_AVOID_FIELD,
  MIN_AUDIENCE_WORD_LENGTH,
  AUDIENCE_VERDICTS,
  // 축 적용 여부 3값 (조이려면 여기만)
  AUDIENCE_AXIS_STATUS,
  // 진입점
  scoreCandidates,
  filterSurvivors,
  audienceFit,
  audienceWordCoverage,
  audienceAxisStatus,
  // 규칙 단위 (테스트·상위 소비자가 개별 재사용)
  normalizeKeyword,
  tokenizeKeyword,
  isSameTopic,
  findDuplicate,
  readTrendPoints,
  trendDirection,
  parsePostdate,
  countRecentTopPosts,
};
