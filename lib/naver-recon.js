'use strict';

/**
 * lib/naver-recon.js — 네이버 오픈API 정찰 (v2)
 *
 * 글감 결정 구간에 실데이터를 꽂는다. 지금까지 후보 키워드는 LLM 2연타(discoverKeywords →
 * proposeThemes)로만 정해지고, 실제 검색은 글감이 *확정된 뒤* BE-11 수집에서야 처음 본다 —
 * 수집이 얇으면 팩트 없는 폴백으로 강등된다. 이 모듈은 그 순서를 뒤집어, 후보 15~20개를
 * 글감 확정 *전에* 네이버 실데이터로 정찰한다.
 *
 *   reconKeywords(keywords, opts) → 후보별 recon 부착
 *     recon = {
 *       totalResults,  // 블로그검색 총 문서수(경쟁/수요 대리지표)
 *       topPosts,      // 상위 5개(제목·postdate·링크·블로거) — 경쟁 상위글 스냅샷
 *       trend,         // 데이터랩 통합검색어 트렌드(보조 신호) | null
 *       volume,        // 검색광고 API 검색량·경쟁도 — opts.volumeProvider seam | null
 *     }
 *
 *   소비(예정): 규칙 필터(소스<3 컷·기발행 중복 컷·과열 컷·시즌 가점) →
 * AI② 테마 후보 프롬프트 → weekly-topic-scout 스킬.
 *              (이 태스크는 lib + 단위테스트까지 — 배선은 위 태스크 소유)
 *
 * 계약(설계 결정):
 *   - fetch 주입형(opts.fetch, 기본 global fetch) → 단위테스트 무접속·결정적.
 *   - 자격증명은 env(NAVER_CLIENT_ID / NAVER_CLIENT_SECRET) 또는 opts 로만. 하드코딩 금지.
 *   - env 부재 → throw 하지 않고 { available:false } — 상위(스카우트 스킬)가 "정찰 생략"을 판단한다.
 *   - 순차 + 짧은 간격(delayMs) 배치. 동시 호출 금지 — 오픈API 레이트리밋 배려.
 *   - 키워드별 fail-soft: 한 후보의 실패는 그 후보 recon=null 로만 남고 전체 정찰은 생존.
 *   - 데이터랩은 *보조* 신호: 실패하면 trend=null 로만 남고 블로그검색 정찰 결과는 유효하다.
 *   - **파싱 이상 → recon=null (0 으로 지어내지 않는다).** totalResults 를 0 으로 조작하면
 *     하위 규칙 필터("소스<3 컷")가 멀쩡한 후보를 조용히 잘라낸다. 미검증은 null 로 남겨
 *     "unverified → 기본통과"가 되게 한다.
 */

// ── 오픈API 엔드포인트 ────────────────────────────────────────────────────────
const BLOG_SEARCH_URL = 'https://openapi.naver.com/v1/search/blog.json';
const DATALAB_URL = 'https://openapi.naver.com/v1/datalab/search';

const TOP_POSTS_LIMIT = 5;    // topPosts 상위 N (블로그검색 display)
const MAX_TREND_GROUPS = 5;   // 데이터랩 한 요청당 키워드그룹 최대 5개(API 제한)
const DEFAULT_DELAY_MS = 120; // 콜 사이 간격(레이트리밋 배려)
const DEFAULT_TIMEOUT_MS = 10000;
const DEFAULT_TREND_WEEKS = 12;
const DATALAB_MIN_DATE = '2016-01-01'; // 데이터랩 조회 가능 하한

// 트렌드 방향 판정 임계(마지막 값 vs 앞선 구간 평균)
const RISING_RATIO = 1.15;
const FALLING_RATIO = 0.85;
// 방향 확정 최소 완결 버킷 — 2~3버킷의 기울기는 잡음이다(TREND_MIN_POINTS 와 같은 취지).
// 미달이면 direction=unknown: 소비자(스코어 시즌 가점·승인카드 근거)가 방향을 지어내지 않게 한다.
// 니치 키워드가 완결 2버킷(예: 30→60)만으로 rising +15점을 받아 검증된 후보를 제치는 것을 막는다.
const MIN_DIRECTION_BUCKETS = 4;

// ============================================
// 자격증명 (env | opts — 하드코딩 금지)
// ============================================

function getCredentials(opts = {}) {
  const clientId = String(opts.clientId || process.env.NAVER_CLIENT_ID || '').trim();
  const clientSecret = String(opts.clientSecret || process.env.NAVER_CLIENT_SECRET || '').trim();
  return { clientId, clientSecret };
}

/** 정찰 가능 여부. 상위 스킬이 호출 전에 물어보고 "정찰 생략"을 결정할 수 있다. */
function isAvailable(opts = {}) {
  const { clientId, clientSecret } = getCredentials(opts);
  return Boolean(clientId && clientSecret);
}

function authHeaders({ clientId, clientSecret }) {
  return {
    'X-Naver-Client-Id': clientId,
    'X-Naver-Client-Secret': clientSecret,
  };
}

// ============================================
// 순수 헬퍼
// ============================================

const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

function toFiniteInt(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value);
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    if (Number.isFinite(n)) return Math.trunc(n);
  }
  return null;
}

function toFiniteNumber(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

const round2 = (n) => Math.round(n * 100) / 100;

/** 오픈API 응답 텍스트: <b> 등 태그 제거 + HTML 엔티티 디코드 + 공백 정리. */
function cleanNaverText(value) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/<[^>]*>/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#0?39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    .replace(/&amp;/g, '&') // &amp; 는 마지막 — 이중 디코드 방지
    .replace(/\s+/g, ' ')
    .trim();
}

/** 블로그검색 postdate('YYYYMMDD') → ISO 'YYYY-MM-DD'. 해석 불가 → null. */
function normalizePostdate(value) {
  const s = typeof value === 'string' ? value.trim() : '';
  const compact = s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (compact) return `${compact[1]}-${compact[2]}-${compact[3]}`;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  return null;
}

/** UTC 기준 ms → KST(UTC+9) 날짜 문자열. 실행 호스트 TZ 와 무관하게 결정적. */
function toKstDateString(input) {
  const d = input instanceof Date ? input : new Date(input);
  const ms = d.getTime();
  if (!Number.isFinite(ms)) return null;
  return new Date(ms + 9 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/** 데이터랩 조회 기간. now 주입 시 결정적(테스트·재현). */
function buildTrendPeriod(now = new Date(), { weeks = DEFAULT_TREND_WEEKS, timeUnit = 'week' } = {}) {
  const base = now instanceof Date ? now : new Date(now);
  const endMs = Number.isFinite(base.getTime()) ? base.getTime() : Date.now();
  const startMs = endMs - weeks * 7 * 24 * 60 * 60 * 1000;
  const startDate = toKstDateString(startMs);
  return {
    startDate: startDate && startDate > DATALAB_MIN_DATE ? startDate : DATALAB_MIN_DATE,
    endDate: toKstDateString(endMs),
    timeUnit,
    today: toKstDateString(endMs), // 버킷 완결 판정 기준일(KST) — 응답 정규화에 흔들리지 않게 분리
  };
}

function chunk(items, size) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ============================================
// 후보 정규화 (문자열 | { keyword, ... } 둘 다 받는다)
// ============================================

function normalizeCandidate(candidate) {
  if (typeof candidate === 'string') {
    const keyword = candidate.trim();
    return { base: { keyword }, keyword };
  }
  if (isObject(candidate)) {
    const keyword = typeof candidate.keyword === 'string' ? candidate.keyword.trim() : '';
    return { base: { ...candidate, keyword }, keyword };
  }
  return { base: { keyword: '' }, keyword: '' };
}

// ============================================
// HTTP (fetch 주입형)
// ============================================

async function requestJson(fetchImpl, url, init, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { ...init, signal: controller.signal });
    if (!isObject(res)) throw new Error('naver_bad_response');
    const status = toFiniteInt(res.status);
    const ok = res.ok === true || (res.ok === undefined && status !== null && status >= 200 && status < 300);
    if (!ok) throw new Error(`naver_http_${status === null ? 'error' : status}`);
    return await res.json();
  } finally {
    clearTimeout(timer); // 타이머를 남기면 cron/테스트 프로세스가 늦게 죽는다
  }
}

// ============================================
// 블로그검색 (GET /v1/search/blog.json)
// ============================================

/**
 * 블로그검색 응답 → { totalResults, topPosts }.
 * 총량(total)이 없거나 숫자가 아니면 *던진다* — 0 으로 지어내면 하위 "소스<3 컷"이 오작동한다.
 *
 * @param {object} body 오픈API 블로그검색 응답
 * @param {object} [opts]
 *   limit — topPosts 상위 N. 미주입 시 TOP_POSTS_LIMIT(5) 유지(reconKeywords 등 기존 호출자 무영향).
 *           발굴은 { limit:10 } 으로 상위글을 더 넓게 본다.
 *
 * topPost.bloggerlink(예: https://blog.naver.com/{id})는 블로그 식별용으로 보존한다.
 */
function parseBlogSearch(body, opts = {}) {
  if (!isObject(body)) throw new Error('naver_blog_parse_failed: body');

  const totalResults = toFiniteInt(body.total);
  if (totalResults === null) throw new Error('naver_blog_parse_failed: total');

  const limit = toFiniteInt(opts.limit) ?? TOP_POSTS_LIMIT;

  const items = Array.isArray(body.items) ? body.items : []; // 비배열 → 총량만 살리고 목록은 빈 채로
  const topPosts = items
    .filter(isObject)
    .map((item) => ({
      title: cleanNaverText(item.title),
      link: typeof item.link === 'string' ? item.link : '',
      postdate: normalizePostdate(item.postdate),
      bloggername: cleanNaverText(item.bloggername),
      bloggerlink: typeof item.bloggerlink === 'string' ? item.bloggerlink : '',
    }))
    .filter((post) => post.title !== '')
    .slice(0, limit);

  return { totalResults, topPosts };
}

async function searchBlog(keyword, ctx) {
  // display/limit 미주입 → TOP_POSTS_LIMIT(5): reconKeywords 회귀 0.
  // 발굴은 ctx.display=10·ctx.limit=10 으로 상위글을 더 넓게 정찰한다.
  const display = toFiniteInt(ctx.display) ?? TOP_POSTS_LIMIT;
  const url = `${BLOG_SEARCH_URL}?query=${encodeURIComponent(keyword)}`
    + `&display=${display}&sort=${encodeURIComponent(ctx.sort)}`;
  const body = await requestJson(
    ctx.fetchImpl,
    url,
    { method: 'GET', headers: authHeaders(ctx.creds) },
    ctx.timeoutMs,
  );
  // Rank tracking cannot treat an invalid payload as a valid zero-result search.
  // Other recon callers retain their existing fail-soft parsing contract.
  if (ctx.strictResults && (!body || !Array.isArray(body.items)
    || body.items.some(item => !item || typeof item.title !== 'string' || !cleanNaverText(item.title)
      || typeof item.link !== 'string' || !item.link))) {
    throw new Error('naver_blog_parse_failed: items');
  }
  return parseBlogSearch(body, { limit: ctx.limit });
}

// ============================================
// 데이터랩 통합검색어 트렌드 (POST /v1/datalab/search) — 보조 신호
// ============================================

/** 버킷 시작일 → 그 버킷의 종료일(포함). 주간=+6일, 월간=말일, 일간=당일. */
function bucketEndDate(periodStart, timeUnit) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(periodStart || ''));
  if (!m) return null;
  const [, y, mo, d] = m.map(Number);
  if (timeUnit === 'month') return new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
  const span = timeUnit === 'week' ? 7 : 1;
  return new Date(Date.UTC(y, mo - 1, d) + (span - 1) * 86400000).toISOString().slice(0, 10);
}

/**
 * 그 버킷이 "다 쌓였는가".
 *
 * 데이터랩 주간 버킷은 월요일 시작이라, 오늘이 화요일이면 마지막 포인트는 이틀치만 쌓인
 * *진행 중인* 주다. 그걸 latest 로 쓰면 모든 키워드가 기계적으로 falling 이 된다(실 API
 * 스모크 실측: '제주 한달살기' latest=13 vs 평균 65 — 7월 제주가 급락일 리 없다).
 * 진행 중인 버킷은 신호가 아니라 아직 안 쌓인 것이므로 요약에서 뺀다.
 */
function isBucketComplete(periodStart, timeUnit, today, endDate) {
  const end = bucketEndDate(periodStart, timeUnit);
  if (!end || !today) return true;          // 판단 불가 → 보존(임의 폐기 금지)
  if (end >= today) return false;           // 오늘이 낀 버킷 = 진행 중
  if (endDate && end > endDate) return false; // 조회 상한 너머 = 데이터가 잘린 구간
  return true;
}

/** 데이터 포인트 → 결정적 요약(최근값·평균·방향). 데이터 없음(=검색량 미미)은 실패가 아니다. */
function summarizeTrend(points, period = {}) {
  const clean = Array.isArray(points) ? [...points] : [];

  // 꼬리의 미완결 버킷 제거 — latest·average·direction 을 완결 버킷끼리만 비교한다.
  let droppedIncomplete = false;
  while (
    clean.length
    && !isBucketComplete(clean[clean.length - 1].period, period.timeUnit || 'week', period.today, period.endDate)
  ) {
    clean.pop();
    droppedIncomplete = true;
  }

  const latest = clean.length ? clean[clean.length - 1].ratio : null;
  const average = clean.length
    ? round2(clean.reduce((sum, p) => sum + p.ratio, 0) / clean.length)
    : null;

  // 방향은 완결 버킷 MIN_DIRECTION_BUCKETS(4)개부터만 확정한다 — 미달은 unknown(잡음 가드).
  // latest·average 파생은 버킷 수와 무관하게 유지한다(있는 데이터를 숨기지 않는다).
  let direction = 'unknown';
  if (clean.length >= MIN_DIRECTION_BUCKETS) {
    const prior = clean.slice(0, -1);
    const priorAvg = prior.reduce((sum, p) => sum + p.ratio, 0) / prior.length;
    if (priorAvg <= 0) direction = latest > 0 ? 'rising' : 'flat';
    else if (latest >= priorAvg * RISING_RATIO) direction = 'rising';
    else if (latest <= priorAvg * FALLING_RATIO) direction = 'falling';
    else direction = 'flat';
  }

  return {
    timeUnit: period.timeUnit || 'week',
    startDate: period.startDate || null,
    endDate: period.endDate || null,
    points: clean,
    latest,
    average,
    direction,
    droppedIncomplete, // 진행 중인 꼬리 버킷을 뺐는지 — 조용히 버리지 않는다
  };
}

/** 데이터랩 응답 → Map<keyword, trend>. results 가 비배열이면 던진다(파싱 이상). */
function parseTrendResponse(body, period) {
  if (!isObject(body) || !Array.isArray(body.results)) throw new Error('naver_datalab_parse_failed');

  // 네이버는 요청 기간을 버킷 경계로 정규화해서 되돌려준다(예: 04-21 → 04-20 월요일).
  // 완결 판정 기준일(today)은 응답이 아니라 우리가 아는 '지금'에서 온다.
  const echo = {
    timeUnit: typeof body.timeUnit === 'string' ? body.timeUnit : period.timeUnit,
    startDate: typeof body.startDate === 'string' ? body.startDate : period.startDate,
    endDate: typeof body.endDate === 'string' ? body.endDate : period.endDate,
    today: period.today,
  };

  const map = new Map();
  for (const group of body.results) {
    if (!isObject(group) || typeof group.title !== 'string') continue;
    const points = (Array.isArray(group.data) ? group.data : [])
      .filter(isObject)
      .map((d) => ({ period: String(d.period ?? ''), ratio: toFiniteNumber(d.ratio) }))
      .filter((p) => p.ratio !== null);
    map.set(group.title, summarizeTrend(points, echo));
  }
  return map;
}

/**
 * 키워드별 트렌드. 그룹 5개씩(API 제한) 순차 배치.
 * 실패는 던지지 않는다 — 보조 신호이므로 { trends, error } 로만 알린다.
 */
async function fetchTrends(keywords, ctx) {
  const period = buildTrendPeriod(ctx.now, { weeks: ctx.trendWeeks, timeUnit: ctx.timeUnit });
  const trends = new Map();
  let error = null;

  for (const group of chunk(keywords, MAX_TREND_GROUPS)) {
    await ctx.sleep(ctx.delayMs);
    try {
      const body = await requestJson(
        ctx.fetchImpl,
        DATALAB_URL,
        {
          method: 'POST',
          headers: { ...authHeaders(ctx.creds), 'Content-Type': 'application/json' },
          body: JSON.stringify({
            startDate: period.startDate,
            endDate: period.endDate,
            timeUnit: period.timeUnit,
            keywordGroups: group.map((k) => ({ groupName: k, keywords: [k] })),
          }),
        },
        ctx.timeoutMs,
      );
      for (const [keyword, trend] of parseTrendResponse(body, period)) trends.set(keyword, trend);
    } catch (err) {
      error = err.message || String(err); // 청크 실패 → 그 청크만 trend 없음
    }
  }

  return { trends, error };
}

// ============================================
// 검색량·경쟁도 seam (검색광고 API — 이번 범위 밖, 키는 운영자 발급 예정)
// ============================================

/** opts.volumeProvider(keywords) → [{ keyword, ... }] | Map. 미주입/실패 → volume null. */
async function fetchVolumes(keywords, volumeProvider) {
  if (typeof volumeProvider !== 'function' || keywords.length === 0) {
    return { volumes: new Map(), error: null };
  }
  try {
    const raw = await volumeProvider(keywords);
    if (raw instanceof Map) return { volumes: raw, error: null };
    const volumes = new Map();
    if (Array.isArray(raw)) {
      for (const entry of raw) {
        if (isObject(entry) && typeof entry.keyword === 'string') volumes.set(entry.keyword, entry);
      }
    }
    return { volumes, error: null };
  } catch (err) {
    return { volumes: new Map(), error: err.message || String(err) };
  }
}

// ============================================
// 정찰 오케스트레이션
// ============================================

/**
 * 후보 키워드를 네이버 실데이터로 정찰한다.
 *
 * @param {Array<string|{keyword:string}>} keywords 후보 15~20개
 * @param {object} [opts]
 *   fetch, sleep, now            — 주입(테스트·결정성). 기본: global fetch / setTimeout / new Date()
 *   clientId, clientSecret       — 미주입 시 env(NAVER_CLIENT_ID/NAVER_CLIENT_SECRET)
 *   delayMs, timeoutMs           — 레이트리밋 간격 / 요청 타임아웃
 *   trendWeeks, timeUnit, sort   — 데이터랩 기간·단위 / 블로그검색 정렬
 *   volumeProvider               — 검색광고 API seam(선택)
 * @returns {Promise<{available:boolean, reason?:string, results:Array, trendError?:string, volumeError?:string}>}
 */
async function reconKeywords(keywords, opts = {}) {
  const candidates = (Array.isArray(keywords) ? keywords : []).map(normalizeCandidate);
  const creds = getCredentials(opts);

  // env 부재 — throw 금지. 후보는 recon:null(미검증)로 보존해 상위 파이프라인이 그대로 흐르게.
  if (!creds.clientId || !creds.clientSecret) {
    return {
      available: false,
      reason: 'missing_credentials: NAVER_CLIENT_ID / NAVER_CLIENT_SECRET',
      results: candidates.map((c) => ({ ...c.base, recon: null })),
    };
  }

  const ctx = {
    creds,
    fetchImpl: typeof opts.fetch === 'function' ? opts.fetch : globalThis.fetch,
    sleep: typeof opts.sleep === 'function' ? opts.sleep : defaultSleep,
    now: opts.now || new Date(),
    delayMs: toFiniteInt(opts.delayMs) ?? DEFAULT_DELAY_MS,
    timeoutMs: toFiniteInt(opts.timeoutMs) ?? DEFAULT_TIMEOUT_MS,
    trendWeeks: toFiniteInt(opts.trendWeeks) ?? DEFAULT_TREND_WEEKS,
    timeUnit: typeof opts.timeUnit === 'string' ? opts.timeUnit : 'week',
    sort: typeof opts.sort === 'string' ? opts.sort : 'sim',
  };

  if (typeof ctx.fetchImpl !== 'function') {
    return { available: false, reason: 'no_fetch_available', results: candidates.map((c) => ({ ...c.base, recon: null })) };
  }

  // 고유 키워드만 API 에 태운다(중복 후보는 캐시 재사용 — 레이트리밋 배려).
  const unique = [...new Set(candidates.map((c) => c.keyword).filter((k) => k !== ''))];

  // 1) 블로그검색 — 후보당 1콜, 순차 + 간격. 키워드별 fail-soft.
  const blog = new Map();   // keyword → { totalResults, topPosts }
  const errors = new Map(); // keyword → 실패 사유
  for (let i = 0; i < unique.length; i += 1) {
    if (i > 0) await ctx.sleep(ctx.delayMs);
    const keyword = unique[i];
    try {
      blog.set(keyword, await searchBlog(keyword, ctx));
    } catch (err) {
      errors.set(keyword, err.message || String(err));
    }
  }

  // 2) 데이터랩(보조) + 3) 검색량 seam — 실패해도 블로그 정찰 결과는 유효.
  const { trends, error: trendError } = unique.length
    ? await fetchTrends(unique, ctx)
    : { trends: new Map(), error: null };
  const { volumes, error: volumeError } = await fetchVolumes(unique, opts.volumeProvider);

  const results = candidates.map(({ base, keyword }) => {
    if (!keyword) return { ...base, recon: null, error: 'invalid_keyword' };

    const found = blog.get(keyword);
    if (!found) return { ...base, recon: null, error: errors.get(keyword) || 'recon_failed' };

    return {
      ...base,
      recon: {
        totalResults: found.totalResults,
        topPosts: found.topPosts,
        trend: trends.get(keyword) || null,
        volume: volumes.get(keyword) || null,
      },
    };
  });

  const out = { available: true, results };
  if (trendError) out.trendError = trendError;
  if (volumeError) out.volumeError = volumeError;
  return out;
}

module.exports = {
  reconKeywords,
  searchBlog, // 발굴 lib 이 블로그검색 seam 을 재사용(단일 소스 — URL 은 실검색에서만 파생)
  isAvailable,
  getCredentials,
  // 순수 헬퍼(하위 태스크·테스트 재사용)
  parseBlogSearch,
  parseTrendResponse,
  summarizeTrend,
  buildTrendPeriod,
  bucketEndDate, // 스모크·하위 태스크가 버킷 경계를 재구현하지 않게(단일 소스)
  cleanNaverText,
  normalizePostdate,
  toKstDateString,
  // 상수
  BLOG_SEARCH_URL,
  DATALAB_URL,
  TOP_POSTS_LIMIT,
  MAX_TREND_GROUPS,
  MIN_DIRECTION_BUCKETS,
};
