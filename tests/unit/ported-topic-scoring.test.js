/**
 * Unit tests — lib/topic-scoring.js
 *
 * 글감 파이프라인 v2. 정찰이 부착된 후보 키워드를 "LLM 추측이 아니라 결정적 규칙"으로
 * 거르고 점수화하는 순수 lib. 네트워크·DB·LLM 접점 0.
 *
 *   규칙 1) 소스 부족 컷   — recon.totalResults < 3 (BE-11 팩트 파이프라인 성립 불가 → 폴백 강등 예방)
 *   규칙 2) 중복 컷        — ctx.publishedKeywords / ctx.plannedKeywords 와 동일·정규화 유사
 *   규칙 3) 경쟁 과열 컷   — 총량 + 상위글 최근성 AND 휴리스틱
 *   규칙 4) 시즌 가점      — 데이터랩 추세 상승
 *   정책)   unverified     — recon null(정찰 실패)은 컷이 아니라 flag + 기본 통과
 *
 * Run: node --test tests/unit/topic-scoring.test.qa-sonnet.js
 */

'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const ts = require('../../lib/topic-scoring');

// ============================================
// 픽스처
// ============================================

// 결정성 고정점 — 최근성 계산의 기준시각을 주입한다(Date.now() 금지).
const NOW = '2026-07-14';

/** 'YYYY-MM-DD' → 네이버 오픈API postdate 포맷('YYYYMMDD'). */
function postdate(iso) {
  return iso.replace(/-/g, '');
}

/** NOW 기준 daysAgo 일 전의 postdate. */
function daysAgo(n) {
  const base = Date.UTC(2026, 6, 14); // NOW
  return postdate(new Date(base - n * 86400000).toISOString().slice(0, 10));
}

/** 상위글 5편 — 전부 recentDays 일 이내(최근 도배). */
function freshTopPosts(recentDays = 5) {
  return Array.from({ length: 5 }, (_, i) => ({
    title: `상위글 ${i + 1}`,
    postdate: daysAgo(recentDays + i),
  }));
}

/** 상위글 5편 — 전부 2년 전(빈틈). */
function staleTopPosts() {
  return Array.from({ length: 5 }, (_, i) => ({
    title: `묵은 글 ${i + 1}`,
    postdate: daysAgo(700 + i),
  }));
}

/** 후보 1건 — discoverKeywords 레코드 + recon 부착 형태. */
function candidate(keyword, recon) {
  return {
    keyword,
    search_intent: '정보형',
    content_type: '정보',
    topic_axis: 'IT·컴퓨터',
    recon: recon === undefined ? null : recon,
  };
}

/** 어떤 컷 규칙에도 걸리지 않는 건강한 recon(추세 부재 → 가점 0). */
function healthyRecon(overrides = {}) {
  return {
    totalResults: 50000,
    topPosts: staleTopPosts(),
    trend: null,
    ...overrides,
  };
}

/** 데이터랩 raw 응답(POST /v1/datalab/search) 형태 — 상승 곡선. */
const TREND_RAW_RISING = {
  startDate: '2026-04-01',
  endDate: '2026-07-01',
  timeUnit: 'week',
  results: [{
    title: '키워드',
    keywords: ['키워드'],
    data: [
      { period: '2026-04-01', ratio: 20 },
      { period: '2026-05-01', ratio: 30 },
      { period: '2026-06-01', ratio: 40 },
      { period: '2026-07-01', ratio: 55 },
    ],
  }],
};

/** 벗겨낸 포인트 배열 — 동일 상승 곡선. */
const TREND_POINTS_RISING = TREND_RAW_RISING.results[0].data;

/** 요약본 — 동일 상승 판정. */
const TREND_SUMMARY_RISING = { direction: 'rising' };

const TREND_POINTS_FALLING = [
  { period: '2026-04-01', ratio: 55 },
  { period: '2026-05-01', ratio: 40 },
  { period: '2026-06-01', ratio: 30 },
  { period: '2026-07-01', ratio: 20 },
];

const TREND_POINTS_FLAT = [
  { period: '2026-04-01', ratio: 30 },
  { period: '2026-05-01', ratio: 31 },
  { period: '2026-06-01', ratio: 30 },
  { period: '2026-07-01', ratio: 31 },
];

const CTX = { publishedKeywords: [], plannedKeywords: [], now: NOW };

/** 후보 1건을 돌려 결과 1건을 꺼내는 헬퍼. */
function scoreOne(cand, ctx = CTX) {
  const out = ts.scoreCandidates([cand], ctx);
  assert.equal(out.length, 1);
  return out[0];
}

// ============================================
// 상수 계약 — 임계는 코드 상단 상수로 명시(카드 요구)
// ============================================

describe('상수 계약 — 임계·정책 노출', () => {
  it('컷 임계와 unverified 정책이 상수로 export 된다', () => {
    assert.equal(ts.MIN_SOURCE_RESULTS, 3, '소스 부족 컷 = 3건 미만');
    assert.equal(typeof ts.COMPETITION_TOTAL_HOT, 'number');
    assert.equal(typeof ts.COMPETITION_RECENT_DAYS, 'number');
    assert.equal(typeof ts.COMPETITION_RECENT_MIN, 'number');
    // unverified 정책 — 나중에 조일 수 있게 상수로 노출(카드 요구)
    assert.equal(ts.UNVERIFIED_POLICY, 'pass');
    assert.equal(ts.UNVERIFIED_PENALTY, 0, '지금은 감점 0 — 조이려면 이 상수만 올린다');
  });

  it('컷 사유 코드가 고정 집합으로 노출된다', () => {
    assert.deepEqual(
      Object.keys(ts.CUT_REASONS).sort(),
      ['competition_hot', 'duplicate', 'source_thin'],
    );
  });

  it('상수 테이블은 동결되어 소비측이 못 바꾼다', () => {
    assert.ok(Object.isFrozen(ts.CUT_REASONS));
    assert.throws(() => { ts.CUT_REASONS.duplicate = 'x'; }, TypeError);
  });
});

// ============================================
// 키워드 정규화 (중복 판정의 기반)
// ============================================

describe('normalizeKeyword — 정규화', () => {
  it('공백·대소문자·문장부호를 지운다', () => {
    assert.equal(ts.normalizeKeyword('  강남 임플란트 비용 '), ts.normalizeKeyword('강남임플란트비용'));
    assert.equal(ts.normalizeKeyword('MacBook Pro'), ts.normalizeKeyword('macbook  pro'));
    assert.equal(ts.normalizeKeyword('노트북, 추천!'), ts.normalizeKeyword('노트북 추천'));
  });

  it('비문자 입력은 빈 문자열', () => {
    assert.equal(ts.normalizeKeyword(null), '');
    assert.equal(ts.normalizeKeyword(undefined), '');
    assert.equal(ts.normalizeKeyword(42), '');
  });
});

// ============================================
// 규칙 1) 소스 부족 컷 — 경계값 2건/3건
// ============================================

describe('규칙1 소스 부족 컷 — 경계값 2건/3건', () => {
  it('2건 → 컷(경계 바로 아래)', () => {
    const r = scoreOne(candidate('키워드A', healthyRecon({ totalResults: 2 })));
    assert.equal(r.cut, 'source_thin');
    assert.match(r.cut_reason, /소스 부족/);
    assert.match(r.cut_reason, /2건/, '실제 건수가 사유에 박힌다');
    assert.match(r.cut_reason, /3건/, '임계가 사유에 박힌다');
  });

  it('3건 → 생존(경계 정확히)', () => {
    const r = scoreOne(candidate('키워드A', healthyRecon({ totalResults: 3 })));
    assert.equal(r.cut, null);
    assert.equal(r.cut_reason, null);
  });

  it('0건 → 컷', () => {
    const r = scoreOne(candidate('키워드A', healthyRecon({ totalResults: 0 })));
    assert.equal(r.cut, 'source_thin');
  });

  it('totalResults 가 숫자가 아니면 소스 불명 → 컷이 아니라 unverified 통과', () => {
    const r = scoreOne(candidate('키워드A', healthyRecon({ totalResults: null })));
    assert.equal(r.cut, null);
    assert.ok(r.flags.includes('unverified'));
  });
});

// ============================================
// 규칙 2) 중복 컷 — 완전·정규화·부분일치
// ============================================

describe('규칙2 중복 컷 — 완전·부분일치', () => {
  it('발행이력과 완전일치 → 컷', () => {
    const ctx = { ...CTX, publishedKeywords: ['노트북 추천'] };
    const r = scoreOne(candidate('노트북 추천', healthyRecon()), ctx);
    assert.equal(r.cut, 'duplicate');
    assert.match(r.cut_reason, /중복/);
    assert.match(r.cut_reason, /발행/, '어느 소스와 중복인지 사유에 박힌다');
  });

  it('공백·대소문자 변형(정규화 일치) → 컷', () => {
    const ctx = { ...CTX, publishedKeywords: ['노트북추천'] };
    const r = scoreOne(candidate('노트북 추천', healthyRecon()), ctx);
    assert.equal(r.cut, 'duplicate');
  });

  it('발행예정(planned)과 부분일치(토큰 포함) → 컷', () => {
    // 후보가 계획 키워드의 부분집합 = 같은 글감
    const ctx = { ...CTX, plannedKeywords: ['강남 임플란트 비용'] };
    const r = scoreOne(candidate('임플란트 비용', healthyRecon()), ctx);
    assert.equal(r.cut, 'duplicate');
    assert.match(r.cut_reason, /예정|계획/);
  });

  it('부분일치는 역방향(후보가 더 김)도 컷', () => {
    const ctx = { ...CTX, publishedKeywords: ['임플란트 비용'] };
    const r = scoreOne(candidate('강남 임플란트 비용 후기', healthyRecon()), ctx);
    assert.equal(r.cut, 'duplicate');
  });

  it('토큰이 겹쳐도 포함관계가 아니면 생존(과잉 컷 방지)', () => {
    const ctx = { ...CTX, publishedKeywords: ['임플란트 비용'] };
    const r = scoreOne(candidate('임플란트 통증', healthyRecon()), ctx);
    assert.equal(r.cut, null, '"임플란트"만 공유 — 서로 부분집합이 아니라 다른 글감');
  });

  it('무관한 키워드는 생존', () => {
    const ctx = { ...CTX, publishedKeywords: ['노트북 추천'], plannedKeywords: ['코딩 입문'] };
    const r = scoreOne(candidate('기계식 키보드 소음', healthyRecon()), ctx);
    assert.equal(r.cut, null);
  });

  it('중복 목록이 문자열이 아닌 객체({keyword})여도 읽는다 (패킷 관용)', () => {
    const ctx = { ...CTX, publishedKeywords: [{ keyword: '노트북 추천' }] };
    const r = scoreOne(candidate('노트북 추천', healthyRecon()), ctx);
    assert.equal(r.cut, 'duplicate');
  });

  it('중복은 정찰 성패와 무관 — unverified 후보도 중복이면 컷', () => {
    const ctx = { ...CTX, publishedKeywords: ['노트북 추천'] };
    const r = scoreOne(candidate('노트북 추천', null), ctx);
    assert.equal(r.cut, 'duplicate', '정찰 실패라도 중복은 확정 컷');
    assert.ok(r.flags.includes('unverified'));
  });
});

// ============================================
// 규칙 3) 경쟁 과열 컷 — 총량 AND 상위글 최근성
// ============================================

describe('규칙3 경쟁 과열 컷 — 총량 + 상위글 최근성 AND', () => {
  it('총량 과다 + 상위글 최근 도배 → 컷', () => {
    const r = scoreOne(candidate('다이어트', healthyRecon({
      totalResults: ts.COMPETITION_TOTAL_HOT + 50000,
      topPosts: freshTopPosts(),
    })));
    assert.equal(r.cut, 'competition_hot');
    assert.match(r.cut_reason, /경쟁/);
  });

  it('총량 과다지만 상위글이 묵었으면 생존(빈틈) — AND 게이트', () => {
    const r = scoreOne(candidate('다이어트', healthyRecon({
      totalResults: ts.COMPETITION_TOTAL_HOT + 50000,
      topPosts: staleTopPosts(),
    })));
    assert.equal(r.cut, null, '총량만으로는 컷하지 않는다 — 상위글이 낡았으면 오히려 기회');
    assert.ok(r.flags.includes('stale_top'));
  });

  it('상위글은 최근이지만 총량이 임계 미만이면 생존 — AND 게이트', () => {
    const r = scoreOne(candidate('롱테일 키워드', healthyRecon({
      totalResults: ts.COMPETITION_TOTAL_HOT - 1,
      topPosts: freshTopPosts(),
    })));
    assert.equal(r.cut, null);
  });

  it('경계값: 총량 정확히 임계 + 최근글 정확히 임계 → 컷(>= 정의)', () => {
    const posts = freshTopPosts();
    // 상위 5편 중 정확히 COMPETITION_RECENT_MIN 편만 최근, 나머지는 묵음
    for (let i = ts.COMPETITION_RECENT_MIN; i < posts.length; i++) {
      posts[i].postdate = daysAgo(700);
    }
    const r = scoreOne(candidate('경계', healthyRecon({
      totalResults: ts.COMPETITION_TOTAL_HOT,
      topPosts: posts,
    })));
    assert.equal(r.cut, 'competition_hot');
  });

  it('경계값: 최근글이 임계보다 1편 적으면 생존', () => {
    const posts = freshTopPosts();
    for (let i = ts.COMPETITION_RECENT_MIN - 1; i < posts.length; i++) {
      posts[i].postdate = daysAgo(700);
    }
    const r = scoreOne(candidate('경계', healthyRecon({
      totalResults: ts.COMPETITION_TOTAL_HOT,
      topPosts: posts,
    })));
    assert.equal(r.cut, null);
  });

  it('postdate 가 깨졌으면 최근으로 세지 않는다(과잉 컷 방지)', () => {
    const r = scoreOne(candidate('깨진날짜', healthyRecon({
      totalResults: ts.COMPETITION_TOTAL_HOT + 1,
      topPosts: [{ title: 'x', postdate: 'garbage' }, { title: 'y', postdate: null }],
    })));
    assert.equal(r.cut, null);
  });
});

// ============================================
// 규칙 4) 시즌 가점 — 데이터랩 추세
// ============================================

describe('규칙4 시즌 가점 — 추세 상승/하락/부재', () => {
  it('추세 상승 → 가점(+), flag', () => {
    const base = scoreOne(candidate('키워드', healthyRecon({ trend: null })));
    const rising = scoreOne(candidate('키워드', healthyRecon({ trend: TREND_POINTS_RISING })));
    assert.ok(rising.score > base.score, '상승은 부재보다 높다');
    assert.equal(rising.score - base.score, ts.TREND_RISING_BONUS);
    assert.ok(rising.flags.includes('trend_rising'));
    assert.equal(rising.signals.trend, 'rising');
  });

  it('추세 하락 → 감점(-), flag', () => {
    const base = scoreOne(candidate('키워드', healthyRecon({ trend: null })));
    const falling = scoreOne(candidate('키워드', healthyRecon({ trend: TREND_POINTS_FALLING })));
    assert.ok(falling.score < base.score, '하락은 부재보다 낮다');
    assert.equal(base.score - falling.score, ts.TREND_FALLING_PENALTY);
    assert.ok(falling.flags.includes('trend_falling'));
    assert.equal(falling.signals.trend, 'falling');
  });

  it('추세 하락은 감점일 뿐 컷이 아니다', () => {
    const r = scoreOne(candidate('키워드', healthyRecon({ trend: TREND_POINTS_FALLING })));
    assert.equal(r.cut, null);
  });

  it('추세 부재 → 가점 0, 컷 아님', () => {
    const r = scoreOne(candidate('키워드', healthyRecon({ trend: null })));
    assert.equal(r.cut, null);
    assert.equal(r.signals.trend, 'absent');
    assert.ok(!r.flags.includes('trend_rising'));
    assert.ok(!r.flags.includes('trend_falling'));
  });

  it('추세 평탄 → 가점 0', () => {
    const flat = scoreOne(candidate('키워드', healthyRecon({ trend: TREND_POINTS_FLAT })));
    const absent = scoreOne(candidate('키워드', healthyRecon({ trend: null })));
    assert.equal(flat.signals.trend, 'flat');
    assert.equal(flat.score, absent.score);
  });

  it('관용 파서 — raw 데이터랩/포인트배열/요약본 3형이 같은 판정', () => {
    const a = scoreOne(candidate('키워드', healthyRecon({ trend: TREND_RAW_RISING })));
    const b = scoreOne(candidate('키워드', healthyRecon({ trend: TREND_POINTS_RISING })));
    const c = scoreOne(candidate('키워드', healthyRecon({ trend: TREND_SUMMARY_RISING })));
    assert.equal(a.signals.trend, 'rising');
    assert.equal(b.signals.trend, 'rising');
    assert.equal(c.signals.trend, 'rising');
    assert.equal(a.score, b.score);
    assert.equal(b.score, c.score);
  });

  it('판독 불가한 모양은 부재로 폴백 — 컷도 throw 도 아님(계약 미확정 방어)', () => {
    for (const junk of [{}, { data: 'nope' }, [], 'rising', 42, { results: [] }]) {
      const r = scoreOne(candidate('키워드', healthyRecon({ trend: junk })));
      assert.equal(r.signals.trend, 'absent', `판독 불가: ${JSON.stringify(junk)}`);
      assert.equal(r.cut, null);
    }
  });

  it('포인트가 최소 개수 미만이면 추세로 치지 않는다', () => {
    const r = scoreOne(candidate('키워드', healthyRecon({
      trend: TREND_POINTS_RISING.slice(0, ts.TREND_MIN_POINTS - 1),
    })));
    assert.equal(r.signals.trend, 'absent');
  });
});

// ============================================
// unverified 정책 — recon null 은 컷이 아니라 flag + 통과
// ============================================

describe('unverified 정책 — 정찰 실패는 컷이 아니다', () => {
  it('recon null → 통과 + unverified flag', () => {
    const r = scoreOne(candidate('정찰실패', null));
    assert.equal(r.cut, null, '정찰 실패를 컷하지 않는다(기본 통과 정책)');
    assert.equal(r.cut_reason, null);
    assert.ok(r.flags.includes('unverified'));
    assert.equal(r.signals.totalResults, null);
  });

  it('recon 키 자체가 없어도 동일(통과 + unverified)', () => {
    const bare = { keyword: '정찰없음', search_intent: '정보형' };
    const r = scoreOne(bare);
    assert.equal(r.cut, null);
    assert.ok(r.flags.includes('unverified'));
  });

  it('unverified 는 소스 부족 컷과 구별된다 — 0건(확인됨) vs 미확인', () => {
    const thin = scoreOne(candidate('빈약', healthyRecon({ totalResults: 0 })));
    const unknown = scoreOne(candidate('미확인', null));
    assert.equal(thin.cut, 'source_thin', '0건은 "확인된 빈약" → 컷');
    assert.equal(unknown.cut, null, 'null 은 "확인 못함" → 통과');
  });

  it('unverified 후보는 기본 감점 0 (UNVERIFIED_PENALTY 상수로 조인다)', () => {
    const r = scoreOne(candidate('미확인', null));
    assert.equal(r.score, ts.BASE_SCORE - ts.UNVERIFIED_PENALTY);
  });
});

// ============================================
// 점수 계약
// ============================================

describe('score — 0~100 범위·결정적 산식', () => {
  it('점수는 0~100 정수로 클램프된다', () => {
    const cands = [
      candidate('a', healthyRecon({ totalResults: 3, trend: TREND_POINTS_RISING, topPosts: staleTopPosts() })),
      candidate('b', healthyRecon({ totalResults: 999999, trend: TREND_POINTS_FALLING, topPosts: freshTopPosts() })),
      candidate('c', null),
    ];
    for (const r of ts.scoreCandidates(cands, CTX)) {
      assert.ok(Number.isInteger(r.score), `정수여야 함: ${r.score}`);
      assert.ok(r.score >= 0 && r.score <= 100, `0~100 범위: ${r.score}`);
    }
  });

  it('경쟁 여유가 클수록(총량이 적을수록) 점수가 높다', () => {
    const roomy = scoreOne(candidate('a', healthyRecon({ totalResults: 1000, topPosts: [] })));
    const tight = scoreOne(candidate('a', healthyRecon({ totalResults: 90000, topPosts: [] })));
    assert.ok(roomy.score > tight.score);
  });

  it('컷된 후보도 score·signals 는 계산된다(운영 화면 투명성)', () => {
    const ctx = { ...CTX, publishedKeywords: ['노트북 추천'] };
    const r = scoreOne(candidate('노트북 추천', healthyRecon({ trend: TREND_POINTS_RISING })), ctx);
    assert.equal(r.cut, 'duplicate');
    assert.equal(typeof r.score, 'number');
    assert.equal(r.signals.trend, 'rising');
  });
});

// ============================================
// 컷 우선순위
// ============================================

describe('컷 우선순위 — 중복 > 소스부족 > 경쟁과열', () => {
  it('중복이면서 소스도 부족하면 중복이 사유', () => {
    const ctx = { ...CTX, publishedKeywords: ['노트북 추천'] };
    const r = scoreOne(candidate('노트북 추천', healthyRecon({ totalResults: 1 })), ctx);
    assert.equal(r.cut, 'duplicate');
  });

  it('소스 부족이면서 경쟁 과열이면 소스 부족이 사유', () => {
    const r = scoreOne(candidate('희귀', healthyRecon({
      totalResults: 2,
      topPosts: freshTopPosts(),
    })));
    assert.equal(r.cut, 'source_thin');
  });

  it('CUT_PRECEDENCE 상수로 순서가 고정된다', () => {
    assert.deepEqual(ts.CUT_PRECEDENCE, ['duplicate', 'source_thin', 'competition_hot']);
  });
});

// ============================================
// 결정성·순수성
// ============================================

describe('결정성·순수성 — 동일 입력 = 동일 출력', () => {
  const cands = [
    candidate('노트북 추천', healthyRecon({ trend: TREND_POINTS_RISING })),
    candidate('코딩 입문', healthyRecon({ totalResults: 2 })),
    candidate('기계식 키보드', null),
    candidate('다이어트', healthyRecon({ totalResults: 200000, topPosts: freshTopPosts() })),
  ];
  const ctx = { publishedKeywords: ['노트북추천'], plannedKeywords: ['코딩 입문 강의'], now: NOW };

  it('같은 입력을 두 번 돌리면 완전히 같은 출력', () => {
    const a = ts.scoreCandidates(cands, ctx);
    const b = ts.scoreCandidates(cands, ctx);
    assert.deepEqual(a, b);
  });

  it('입력 후보를 변형하지 않는다(순수 함수)', () => {
    const snapshot = JSON.parse(JSON.stringify(cands));
    ts.scoreCandidates(cands, ctx);
    assert.deepEqual(cands, snapshot, '입력 배열·객체 불변');
  });

  it('입력 순서를 보존한다', () => {
    const out = ts.scoreCandidates(cands, ctx);
    assert.deepEqual(out.map((r) => r.keyword), cands.map((c) => c.keyword));
  });

  it('now 미주입이어도 throw 하지 않는다(기본 현재시각)', () => {
    assert.doesNotThrow(() => ts.scoreCandidates(cands, { publishedKeywords: [] }));
  });

  it('candidates 가 배열이 아니면 빈 배열', () => {
    assert.deepEqual(ts.scoreCandidates(null, CTX), []);
    assert.deepEqual(ts.scoreCandidates(undefined, undefined), []);
  });

  it('ctx 없이도 동작한다(중복목록 부재 = 중복 컷 없음)', () => {
    const out = ts.scoreCandidates([candidate('노트북 추천', healthyRecon())]);
    assert.equal(out[0].cut, null);
  });
});

// ============================================
// filterSurvivors — 생존 후보만
// ============================================

describe('filterSurvivors — 생존 후보만 남기는 필터', () => {
  const cands = [
    candidate('생존1', healthyRecon()),
    candidate('중복', healthyRecon()),
    candidate('빈약', healthyRecon({ totalResults: 1 })),
    candidate('생존2', healthyRecon({ trend: TREND_POINTS_RISING })),
    candidate('과열', healthyRecon({ totalResults: 500000, topPosts: freshTopPosts() })),
  ];
  const ctx = { ...CTX, publishedKeywords: ['중복'] };

  it('컷된 후보를 제거하고 순서를 보존한다', () => {
    const survivors = ts.filterSurvivors(ts.scoreCandidates(cands, ctx));
    assert.deepEqual(survivors.map((r) => r.keyword), ['생존1', '생존2']);
  });

  it('생존 후보는 cut 이 null 이다', () => {
    for (const r of ts.filterSurvivors(ts.scoreCandidates(cands, ctx))) {
      assert.equal(r.cut, null);
    }
  });

  it('전멸해도 빈 배열(throw 없음)', () => {
    const all = ts.scoreCandidates([candidate('빈약', healthyRecon({ totalResults: 0 }))], CTX);
    assert.deepEqual(ts.filterSurvivors(all), []);
  });

  it('비배열 입력은 빈 배열', () => {
    assert.deepEqual(ts.filterSurvivors(null), []);
  });
});

// ============================================
// 오디언스 카드 부합 판정 (audienceFit)
// ============================================
//
// "이 키워드로 검색해 오는 사람이 우리 독자인가"를 결정적 규칙으로 묻는다.
// 오디언스 카드(6필드) 정본은 lib/audience-card.js — 여기서는 그 배열을 **호출자가 넘겨준 그대로**
// 읽기만 한다(DB 재조회 0 · require 0 을 깨지 않는다). 이 블록은 판정(fit/unfit/unknown)과
// 근거만 검사한다. 산식 편입은 아래 블록.

/** 오디언스 카드 1장 — lib/audience-card.js 정규화 산출과 같은 6필드 모양. */
function audienceCard(over = {}) {
  return {
    definition: '임플란트 상담을 앞둔 40대',
    pain: '수술 뒤 아픈 게 정상인지 몰라 불안하다',
    words_use: ['잇몸', '임플란트'],
    words_avoid: ['최저가'],
    examples: ['임플란트 후 붓기'],
    is_query_type: true,
    ...over,
  };
}

describe('상수 계약 — 어휘원·최소 길이 가드 노출', () => {
  it('최소 길이 가드가 상수로 export 된다', () => {
    // 2 인 이유는 구현 주석에 — 한국어 핵심 낱말 다수가 2자(잇몸·치아·통증)라 3 으로 올리면
    // 아래 "붙은말" 계약이 통째로 죽는다.
    assert.equal(ts.MIN_AUDIENCE_WORD_LENGTH, 2);
  });

  it('1차 어휘원이 words_use·examples 로 고정돼 있다', () => {
    assert.deepEqual(ts.AUDIENCE_VOCAB_FIELDS, ['words_use', 'examples']);
  });

  it('판정 세 갈래가 상수로 노출된다', () => {
    assert.deepEqual(ts.AUDIENCE_VERDICTS, { fit: 'fit', unfit: 'unfit', unknown: 'unknown' });
  });
});

describe('검증1 붙은말 — 부분문자열 포함으로 잡는다', () => {
  it('words_use 의 "잇몸" 이 "임플란트 후 잇몸통증" 에 걸린다(토큰 동등이면 못 잡는 자리)', () => {
    const out = ts.audienceFit(candidate('임플란트 후 잇몸통증'), [audienceCard()]);
    assert.equal(out.verdict, 'fit');
    const words = out.hits.map((h) => h.word);
    assert.ok(words.includes('잇몸'), `hits 에 "잇몸" 이 없다: ${JSON.stringify(out.hits)}`);
  });

  it('걸린 낱말이 어느 오디언스의 어느 필드인지 사람이 읽게 담긴다', () => {
    const out = ts.audienceFit(candidate('임플란트 후 잇몸통증'), [audienceCard()]);
    const hit = out.hits.find((h) => h.word === '잇몸');
    assert.equal(hit.index, 0);
    assert.equal(hit.field, 'words_use');
    assert.equal(hit.audience, '임플란트 상담을 앞둔 40대');
    assert.equal(typeof out.reason, 'string');
    assert.ok(out.reason.includes('잇몸'), `reason 에 낱말이 없다: ${out.reason}`);
  });

  it('examples 도 1차 어휘원이다', () => {
    const card = audienceCard({ words_use: [], examples: ['임플란트 후 붓기'] });
    const out = ts.audienceFit(candidate('임플란트 후 붓기 언제까지'), [card]);
    assert.equal(out.verdict, 'fit');
    assert.deepEqual(out.hits.map((h) => h.field), ['examples']);
  });

  it('어느 낱말도 안 걸리면 미부합(unfit) — 판정 안 함과 구분된다', () => {
    const out = ts.audienceFit(candidate('노트북 추천'), [audienceCard()]);
    assert.equal(out.verdict, 'unfit');
    assert.deepEqual(out.hits, []);
    assert.equal(out.checked_audiences, 1);
  });
});

describe('검증2 과잉매칭 — 최소 길이 가드', () => {
  it('1자 낱말은 부분문자열로 들어맞아도 걸리지 않는다("치" ⊄ "김치찌개")', () => {
    const card = audienceCard({ words_use: ['치'], words_avoid: [], examples: [] });
    const out = ts.audienceFit(candidate('김치찌개 맛있게 끓이는 법'), [card]);
    assert.deepEqual(out.hits, []);
    assert.equal(out.verdict, 'unfit');
  });

  it('1자 낱말은 words_avoid 에서도 똑같이 막힌다(가드는 어휘원 공통)', () => {
    const card = audienceCard({ words_use: [], words_avoid: ['치'], examples: [] });
    const out = ts.audienceFit(candidate('김치찌개 맛있게 끓이는 법'), [card]);
    assert.deepEqual(out.avoid_hits, []);
  });

  it('2자 낱말은 실제로 들어 있을 때만 걸린다', () => {
    const card = audienceCard({ words_use: ['치아'], words_avoid: [], examples: [] });
    assert.deepEqual(ts.audienceFit(candidate('노트북 추천'), [card]).hits, []);
    assert.equal(ts.audienceFit(candidate('치아교정 비용'), [card]).hits.length, 1);
  });
});

describe('검증3 words_avoid — 부합 근거와 섞이지 않는다', () => {
  const out = ts.audienceFit(candidate('임플란트 최저가'), [audienceCard()]);

  it('avoid 히트가 hits 가 아니라 avoid_hits 로 따로 나온다', () => {
    assert.deepEqual(out.hits.map((h) => h.word), ['임플란트']);
    assert.deepEqual(out.avoid_hits.map((h) => h.word), ['최저가']);
    assert.deepEqual(out.avoid_hits.map((h) => h.field), ['words_avoid']);
  });

  it('avoid 히트가 있어도 판정은 1차 어휘 히트로 정한다(감점은 다음 태스크 몫)', () => {
    assert.equal(out.verdict, 'fit');
  });

  it('avoid 만 걸리면 부합 근거 0 → 미부합', () => {
    const card = audienceCard({ words_use: [], examples: [], words_avoid: ['최저가'] });
    const only = ts.audienceFit(candidate('임플란트 최저가'), [card]);
    assert.equal(only.verdict, 'unfit');
    assert.deepEqual(only.hits, []);
    assert.equal(only.avoid_hits.length, 1);
  });
});

describe('검증4 fail-open — 못 읽으면 판정 안 함(던지지 않는다)', () => {
  const cand = candidate('임플란트 후 잇몸통증');

  it('0장·배열 아님·미지정 전부 unknown', () => {
    for (const bad of [[], null, undefined, 'audiences', 42, { definition: '객체 1장' }]) {
      const out = ts.audienceFit(cand, bad);
      assert.equal(out.verdict, 'unknown', `입력 ${JSON.stringify(bad)} 이 unknown 이 아니다`);
      assert.deepEqual(out.hits, []);
      assert.equal(out.checked_audiences, 0);
    }
  });

  it('필드가 깨진 카드만 있으면 unknown', () => {
    const broken = [null, 'card', { definition: '어휘가 하나도 없는 카드', is_query_type: true }];
    const out = ts.audienceFit(cand, broken);
    assert.equal(out.verdict, 'unknown');
    assert.equal(out.checked_audiences, 0);
  });

  it('깨진 카드가 섞여 있어도 성한 카드로 판정한다', () => {
    const out = ts.audienceFit(cand, [null, audienceCard(), { pain: '' }]);
    assert.equal(out.verdict, 'fit');
    assert.equal(out.checked_audiences, 1);
    assert.equal(out.hits[0].index, 1, '히트의 index 는 원본 배열 자리를 가리킨다');
  });

  it('후보 키워드가 비었거나 문자열이 아니면 unknown', () => {
    assert.equal(ts.audienceFit({ keyword: '' }, [audienceCard()]).verdict, 'unknown');
    assert.equal(ts.audienceFit({ keyword: 123 }, [audienceCard()]).verdict, 'unknown');
    assert.equal(ts.audienceFit(null, [audienceCard()]).verdict, 'unknown');
  });

  it('unknown 도 사람이 읽는 사유가 붙는다', () => {
    const out = ts.audienceFit(cand, []);
    assert.equal(typeof out.reason, 'string');
    assert.ok(out.reason.length > 0);
  });
});

describe('검증5 입력 불변 — 후보도 카드도 고치지 않는다', () => {
  it('scoreCandidate 관례대로 입력을 건드리지 않는다', () => {
    const cand = candidate('임플란트 후 잇몸통증');
    const cards = [audienceCard()];
    const candBefore = JSON.stringify(cand);
    const cardsBefore = JSON.stringify(cards);

    const out = ts.audienceFit(cand, cards);

    assert.equal(JSON.stringify(cand), candBefore);
    assert.equal(JSON.stringify(cards), cardsBefore);
    assert.equal(cand.audience_fit, undefined, '후보에 판정을 심지 않는다');
    assert.notEqual(out, cand);
  });

  it('동일 입력 = 동일 출력(결정적)', () => {
    const cand = candidate('임플란트 후 잇몸통증');
    const a = ts.audienceFit(cand, [audienceCard()]);
    const b = ts.audienceFit(cand, [audienceCard()]);
    assert.deepEqual(a, b);
  });
});

describe('is_query_type=false — 검색으로 오지 않는 독자', () => {
  const offline = audienceCard({ definition: '내원 상담만 하는 단골', is_query_type: false });

  it('쿼리형이 아닌 카드는 판정 분모에서 빠진다(그 카드만 있으면 unknown)', () => {
    const out = ts.audienceFit(candidate('임플란트 후 잇몸통증'), [offline]);
    assert.equal(out.verdict, 'unknown');
    assert.equal(out.checked_audiences, 0);
    assert.deepEqual(out.hits, []);
  });

  it('걸린 낱말은 버리지 않고 non_query_hits 로 남긴다', () => {
    const out = ts.audienceFit(candidate('임플란트 후 잇몸통증'), [offline]);
    assert.ok(out.non_query_hits.some((h) => h.word === '잇몸'));
  });

  it('쿼리형 카드가 하나라도 있으면 그 카드로 판정한다', () => {
    const cards = [offline, audienceCard({ definition: '검색으로 오는 독자', words_use: ['노트북'], examples: [] })];
    const out = ts.audienceFit(candidate('임플란트 후 잇몸통증'), cards);
    assert.equal(out.verdict, 'unfit');
    assert.equal(out.checked_audiences, 1);
    // 비쿼리형 카드의 '잇몸'·'임플란트' 두 낱말은 판정 밖이지만 근거로는 남는다.
    assert.deepEqual(out.non_query_hits.map((h) => h.word), ['잇몸', '임플란트']);
  });

  it('is_query_type 이 null/미지정이면 쿼리형으로 치지 않는다(추측 금지 — audience-card 관례)', () => {
    const out = ts.audienceFit(candidate('임플란트 후 잇몸통증'), [audienceCard({ is_query_type: null })]);
    assert.equal(out.verdict, 'unknown');
  });
});

describe('매칭 규약 — normalizeKeyword 정규화 뒤 비교', () => {
  it('공백·문장부호 차이를 넘어 걸린다', () => {
    const card = audienceCard({ words_use: ['임플란트 비용'], words_avoid: [], examples: [] });
    const out = ts.audienceFit(candidate('강남 임플란트비용!'), [card]);
    assert.equal(out.verdict, 'fit');
  });

  it('영문 대소문자 차이를 넘어 걸린다', () => {
    const card = audienceCard({ words_use: ['SEO'], words_avoid: [], examples: [] });
    assert.equal(ts.audienceFit(candidate('블로그 seo 최적화'), [card]).verdict, 'fit');
  });

  it('같은 낱말이 여러 어휘원에 있어도 히트는 낱말당 1건', () => {
    const card = audienceCard({ words_use: ['임플란트'], examples: ['임플란트'], words_avoid: [] });
    const out = ts.audienceFit(candidate('임플란트 후 잇몸통증'), [card]);
    assert.equal(out.hits.length, 1);
  });
});

// ============================================
// 부합 판정을 scoreCandidate 산식·signals 에 편입
// ============================================
//
// audienceFit 은 판정만 하고 점수를 안 건드렸다. 이 블록이 그 판정을 가점/감점으로 잇고,
// 근거를 signals 에, 부합/미부합을 flags 에 남긴다. 컷은 만들지 않는다.

const AUDIENCE_CTX = { ...CTX, audiences: [audienceCard()] };

describe('상수 계약 — 부합 가점·미부합 감점 노출', () => {
  it('가점·감점이 상수로 export 된다', () => {
    assert.equal(typeof ts.AUDIENCE_FIT_BONUS, 'number');
    assert.equal(typeof ts.AUDIENCE_MISS_PENALTY, 'number');
    assert.equal(ts.AUDIENCE_FIT_BONUS, 15, '추세 상승과 같은 크기 — 새 축이 정찰 추세를 삼키지 않게');
    assert.equal(ts.AUDIENCE_MISS_PENALTY, 10, '추세 하락과 같은 크기');
  });

  it('가점+감점 합이 경쟁여유 최대(20)를 넘어 순위를 뒤집을 만하다', () => {
    // 가점만 15면 여유 +20 인 일반명사를 못 끌어내린다. 감점 10을 더해야 스프레드 25 > 20.
    assert.ok(
      ts.AUDIENCE_FIT_BONUS + ts.AUDIENCE_MISS_PENALTY > ts.COMPETITION_ROOM_BONUS_MAX,
      `스프레드 ${ts.AUDIENCE_FIT_BONUS}+${ts.AUDIENCE_MISS_PENALTY} 가 여유 최대 ${ts.COMPETITION_ROOM_BONUS_MAX} 이하다`,
    );
  });
});

describe('검증1 — 같은 recon 에서 부합이 미부합보다 점수·순위 위', () => {
  it('같은 후보군·같은 recon 이면 부합 후보가 미부합보다 점수가 높고 1위다', () => {
    const recon = healthyRecon();
    const fitKw = '임플란트 후 잇몸통증';
    const missKw = '노트북 추천';
    const out = ts.scoreCandidates(
      [candidate(missKw, recon), candidate(fitKw, recon)],
      AUDIENCE_CTX,
    );
    const fit = out.find((r) => r.keyword === fitKw);
    const miss = out.find((r) => r.keyword === missKw);
    assert.ok(fit.score > miss.score, `부합 ${fit.score} ≤ 미부합 ${miss.score}`);
    const ranked = [...out].sort((a, b) => b.score - a.score);
    assert.equal(ranked[0].keyword, fitKw);
    assert.equal(fit.score - miss.score, ts.AUDIENCE_FIT_BONUS + ts.AUDIENCE_MISS_PENALTY);
  });

  it('여유 최대(+20)를 축이 뒤집는다 — 고검색 부합 > 저검색 미부합', () => {
    // 부합: 총량 임계(여유 0). 미부합: 생존 하한 3건(여유 ≈ 20). 둘 다 stale, 추세 없음.
    // 가점만이면 50+0+10+15=75 < 50+20+10=80 이라 일반명사가 이긴다. 감점까지 있어야 75 > 70.
    const fit = scoreOne(
      candidate('임플란트 후 잇몸통증', healthyRecon({ totalResults: ts.COMPETITION_TOTAL_HOT })),
      AUDIENCE_CTX,
    );
    const miss = scoreOne(
      candidate('노트북 추천', healthyRecon({ totalResults: ts.MIN_SOURCE_RESULTS })),
      AUDIENCE_CTX,
    );
    assert.equal(fit.cut, null);
    assert.equal(miss.cut, null);
    assert.ok(fit.score > miss.score, `고검색 부합 ${fit.score} ≤ 저검색 미부합 ${miss.score}`);
  });
});

describe('검증2 — audiences 없으면 기존과 1도 안 달라진다', () => {
  it('ctx.audiences 부재 시 점수·flags·signals 가 축 없는 산식과 같다', () => {
    const cand = candidate('임플란트 후 잇몸통증', healthyRecon({ trend: TREND_POINTS_RISING }));
    const r = scoreOne(cand, CTX);
    const room = Math.round(ts.COMPETITION_ROOM_BONUS_MAX * (1 - 50000 / ts.COMPETITION_TOTAL_HOT));
    assert.equal(r.score, ts.BASE_SCORE + room + ts.STALE_TOP_BONUS + ts.TREND_RISING_BONUS);
    assert.deepEqual(r.flags, ['stale_top', 'trend_rising']);
    assert.deepEqual(r.signals, {
      totalResults: 50000,
      topPosts: 5,
      recentTopPosts: 0,
      trend: 'rising',
    });
    assert.equal(r.signals.audience, undefined);
  });

  it('audiences 가 배열이 아니면(null·객체·문자열) 축을 타지 않는다', () => {
    const cand = candidate('노트북 추천', healthyRecon());
    const base = scoreOne(cand, CTX);
    for (const bad of [null, undefined, 'audiences', { definition: '객체 1장' }, 42]) {
      const r = scoreOne(cand, { ...CTX, audiences: bad });
      assert.equal(r.score, base.score, `audiences=${JSON.stringify(bad)} 가 점수를 바꿨다`);
      assert.deepEqual(r.flags, base.flags);
      assert.deepEqual(r.signals, base.signals);
    }
  });
});

describe('검증3 — signals 에 부합 근거(오디언스·낱말)', () => {
  it('부합 후보 signals.audience 에 걸린 오디언스와 낱말이 남는다', () => {
    const r = scoreOne(candidate('임플란트 후 잇몸통증', healthyRecon()), AUDIENCE_CTX);
    assert.ok(r.signals.audience, 'signals.audience 가 없다');
    assert.equal(r.signals.audience.verdict, 'fit');
    const hit = r.signals.audience.hits.find((h) => h.word === '잇몸');
    assert.ok(hit, `hits 에 "잇몸" 이 없다: ${JSON.stringify(r.signals.audience.hits)}`);
    assert.equal(hit.audience, '임플란트 상담을 앞둔 40대');
    assert.equal(hit.field, 'words_use');
    assert.ok(r.signals.audience.reason.includes('잇몸'));
  });

  it('미부합도 판정·근거 칸은 남긴다(히트만 비어 있다)', () => {
    const r = scoreOne(candidate('노트북 추천', healthyRecon()), AUDIENCE_CTX);
    assert.equal(r.signals.audience.verdict, 'unfit');
    assert.deepEqual(r.signals.audience.hits, []);
    assert.equal(typeof r.signals.audience.reason, 'string');
  });
});

describe('검증4 — 부합/미부합만으로는 아무도 cut 되지 않는다', () => {
  it('부합이든 미부합이든 건강한 recon 후보는 cut 이 null 이다', () => {
    for (const kw of ['임플란트 후 잇몸통증', '노트북 추천']) {
      const r = scoreOne(candidate(kw, healthyRecon()), AUDIENCE_CTX);
      assert.equal(r.cut, null, `${kw} 가 부합 축 때문에 잘렸다`);
      assert.equal(r.cut_reason, null);
    }
  });

  it('CUT_REASONS 에 부합 사유가 생기지 않는다', () => {
    assert.deepEqual(
      Object.keys(ts.CUT_REASONS).sort(),
      ['competition_hot', 'duplicate', 'source_thin'],
    );
  });

  it('flags 는 기존 신호 뒤에 부합/미부합을 결정적 순서로 붙인다', () => {
    const fit = scoreOne(
      candidate('임플란트 후 잇몸통증', healthyRecon({ trend: TREND_POINTS_RISING })),
      AUDIENCE_CTX,
    );
    assert.deepEqual(fit.flags, ['stale_top', 'trend_rising', 'audience_fit']);
    const miss = scoreOne(candidate('노트북 추천', null), AUDIENCE_CTX);
    assert.deepEqual(miss.flags, ['unverified', 'audience_unfit']);
  });
});

describe('검증5 — 소스 부족 후보는 부합 가점으로 생존 1위가 되지 않는다', () => {
  it('정찰 2건 + 부합이어도 source_thin 컷이 유지되고 생존 집합에 없다', () => {
    const thinFit = candidate('임플란트 후 잇몸통증', healthyRecon({ totalResults: 2 }));
    const healthyMiss = candidate('노트북 추천', healthyRecon());
    const scored = ts.scoreCandidates([thinFit, healthyMiss], AUDIENCE_CTX);
    const thin = scored.find((r) => r.keyword === thinFit.keyword);
    assert.equal(thin.cut, 'source_thin', '부합 가점이 소스 부족 컷을 덮어썼다');
    const survivors = ts.filterSurvivors(scored);
    assert.deepEqual(survivors.map((r) => r.keyword), ['노트북 추천']);
    assert.equal(survivors[0].cut, null);
  });
});
