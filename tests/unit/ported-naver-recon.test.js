/**
 * Unit tests — 네이버 정찰 lib (lib/naver-recon.js) — 오픈API 실데이터 정찰
 *
 * 배경(v2): 글감 결정 구간에 실데이터 접점이 0 이다. 후보 키워드는 LLM 2연타로만
 * 정해지고, 실제 검색(BE-11)은 글감이 *확정된 뒤*에야 처음 본다 — 수집이 얇으면 팩트 없는
 * 폴백으로 강등된다. 이 lib 은 네이버 오픈API(블로그검색 + 데이터랩 트렌드)를 글감 *앞으로*
 * 당겨, 후보 15~20개를 실데이터로 정찰한다.
 *
 * 계약(카드 스펙):
 *   (1) reconKeywords(keywords, opts) — 후보별 recon { totalResults, topPosts(제목·postdate 상위 5), trend } 부착
 *   (2) fetch 주입형(기본 global fetch) — 테스트는 무접속
 *   (3) 후보 15~20개 배치: 순차 + 짧은 간격(레이트리밋 배려). 동시 호출 금지
 *   (4) 키워드별 fail-soft — 한 후보의 API 실패는 그 후보 recon=null 로만 남고 전체 정찰은 생존
 *   (5) env(NAVER_CLIENT_ID/NAVER_CLIENT_SECRET) 부재 → throw 금지, { available:false } 반환
 *       (상위 스카우트 스킬이 "정찰 생략"을 판단)
 *   (6) 데이터랩은 보조 신호 — 실패해도 블로그검색 정찰 결과는 유효(trend=null 로만 남음)
 *   (7) opts.volumeProvider 주입 seam 만(검색광고 API 는 이번 범위 아님 — 키 미발급)
 *   (8) 하드코딩 금지 — 키는 env/opts 로만
 *
 * 파싱 이상 시 recon=null 계약(설계 결정): 응답이 깨졌을 때 totalResults 를 0 으로 지어내면
 * 하위 규칙 필터("소스<3 컷")가 멀쩡한 후보를 조용히 잘라낸다. 파싱 실패는 0 이 아니라
 * null(=미검증 → 기본통과)로 남긴다.
 *
 * Run: node --test tests/unit/naver-recon.test.qa-sonnet.js
 */

'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const recon = require('../../lib/naver-recon');

const ROOT = path.join(__dirname, '..', '..');
const SRC = fs.readFileSync(path.join(ROOT, 'lib', 'naver-recon.js'), 'utf8');

const BLOG_URL = 'https://openapi.naver.com/v1/search/blog.json';
const DATALAB_URL = 'https://openapi.naver.com/v1/datalab/search';

const CREDS = { clientId: 'test-id', clientSecret: 'test-secret' };

// ── fetch mock: URL 로 라우팅 + 호출 기록 + 동시성(in-flight) 추적 ──────────────
// 핸들러는 매크로태스크 한 틱을 쉬어간다 — 구현이 Promise.all 로 병렬 호출하면
// maxInflight 가 2 이상으로 관측된다(순차 계약 검증).
function tick() {
  return new Promise((resolve) => setImmediate(resolve));
}

function jsonRes(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

function mockFetch({ blog, datalab } = {}) {
  const calls = { blog: [], datalab: [], inflight: 0, maxInflight: 0 };
  const fetchImpl = async (url, init = {}) => {
    calls.inflight += 1;
    calls.maxInflight = Math.max(calls.maxInflight, calls.inflight);
    try {
      const u = String(url);
      await tick();
      if (u.startsWith(BLOG_URL)) {
        const parsed = new URL(u);
        const query = parsed.searchParams.get('query');
        calls.blog.push({ url: u, query, params: parsed.searchParams, init });
        if (typeof blog !== 'function') throw new Error('no blog handler');
        return blog(query, init);
      }
      if (u.startsWith(DATALAB_URL)) {
        const body = init.body ? JSON.parse(init.body) : null;
        calls.datalab.push({ url: u, body, init });
        if (typeof datalab !== 'function') throw new Error('no datalab handler');
        return datalab(body, init);
      }
      throw new Error(`unexpected url: ${u}`);
    } finally {
      calls.inflight -= 1;
    }
  };
  return { fetchImpl, calls };
}

// 블로그검색 응답 픽스처(네이버 오픈API 실응답 형태 — title 에 <b> 태그·HTML 엔티티 포함)
function blogBody(keyword, { total = 1234, count = 6 } = {}) {
  const items = [];
  for (let i = 1; i <= count; i += 1) {
    items.push({
      title: `<b>${keyword}</b> 후기 &amp; 정리 ${i}`,
      link: `https://blog.naver.com/user${i}/22${i}`,
      description: `<b>${keyword}</b> 설명 ${i}`,
      bloggername: `블로거${i}`,
      bloggerlink: `https://blog.naver.com/user${i}`,
      postdate: `2026070${i}`,
    });
  }
  return { lastBuildDate: 'Mon, 13 Jul 2026 10:00:00 +0900', total, start: 1, display: count, items };
}

function datalabBody(groups, { ratios = [30, 45, 55, 100] } = {}) {
  return {
    startDate: '2026-04-20',
    endDate: '2026-07-13',
    timeUnit: 'week',
    results: groups.map((g) => ({
      title: g,
      keywords: [g],
      // 5월 안의 주간 버킷(04·11·18·25) — 오늘(07-13) 기준 전부 완결이라 방향 판정 입력이 된다.
      // 방향 확정엔 완결 버킷 4개가 필요하다(MIN_DIRECTION_BUCKETS) → 기본 ratios 도 4개.
      data: ratios.map((r, i) => ({ period: `2026-05-${String(4 + 7 * i).padStart(2, '0')}`, ratio: r })),
    })),
  };
}

// 결정적 sleep 스파이 — 실제 대기 없이 간격 호출만 기록
function sleepSpy() {
  const waits = [];
  const sleep = async (ms) => { waits.push(ms); };
  return { sleep, waits };
}

const NOW = new Date('2026-07-13T04:00:00Z'); // KST 2026-07-13 13:00

function baseOpts(fetchImpl, extra = {}) {
  const { sleep } = sleepSpy();
  return { ...CREDS, fetch: fetchImpl, sleep, now: NOW, ...extra };
}

describe('naver-recon — env 게이트(정찰 생략 판단)', () => {
  const saved = {};

  beforeEach(() => {
    saved.id = process.env.NAVER_CLIENT_ID;
    saved.secret = process.env.NAVER_CLIENT_SECRET;
    delete process.env.NAVER_CLIENT_ID;
    delete process.env.NAVER_CLIENT_SECRET;
  });

  afterEach(() => {
    if (saved.id === undefined) delete process.env.NAVER_CLIENT_ID;
    else process.env.NAVER_CLIENT_ID = saved.id;
    if (saved.secret === undefined) delete process.env.NAVER_CLIENT_SECRET;
    else process.env.NAVER_CLIENT_SECRET = saved.secret;
  });

  it('env 부재 → throw 하지 않고 { available:false } 반환 · fetch 0회', async () => {
    const { fetchImpl, calls } = mockFetch({});
    const out = await recon.reconKeywords(['제주 한달살기', '워케이션'], { fetch: fetchImpl });

    assert.equal(out.available, false, 'env 부재면 available:false');
    assert.equal(calls.blog.length, 0, 'API 를 때리지 않는다');
    assert.equal(calls.datalab.length, 0);
    assert.ok(out.reason, '생략 사유가 붙는다(상위가 로그로 남길 수 있게)');
  });

  it('env 부재여도 후보 배열은 recon:null 로 보존된다(상위 파이프라인 통과 계약)', async () => {
    const out = await recon.reconKeywords(['제주 한달살기'], { fetch: async () => { throw new Error('no'); } });

    assert.equal(out.available, false);
    assert.equal(out.results.length, 1);
    assert.equal(out.results[0].keyword, '제주 한달살기');
    assert.equal(out.results[0].recon, null, '미검증(unverified) → recon null');
  });

  it('id 만 있고 secret 이 없으면 available:false (부분 자격증명 fail-closed)', async () => {
    process.env.NAVER_CLIENT_ID = 'only-id';
    const out = await recon.reconKeywords(['워케이션'], {});
    assert.equal(out.available, false);
  });

  it('env 로 자격증명이 채워지면 available:true (opts 미주입 경로)', async () => {
    process.env.NAVER_CLIENT_ID = 'env-id';
    process.env.NAVER_CLIENT_SECRET = 'env-secret';
    const { fetchImpl, calls } = mockFetch({
      blog: (q) => jsonRes(blogBody(q)),
      datalab: (b) => jsonRes(datalabBody(b.keywordGroups.map((g) => g.groupName))),
    });
    const { sleep } = sleepSpy();
    const out = await recon.reconKeywords(['워케이션'], { fetch: fetchImpl, sleep, now: NOW });

    assert.equal(out.available, true);
    assert.equal(calls.blog[0].init.headers['X-Naver-Client-Id'], 'env-id');
    assert.equal(calls.blog[0].init.headers['X-Naver-Client-Secret'], 'env-secret');
  });

  it('isAvailable — 상위가 호출 전에 정찰 가능 여부를 물어볼 수 있다', () => {
    assert.equal(recon.isAvailable({}), false);
    assert.equal(recon.isAvailable(CREDS), true);
    process.env.NAVER_CLIENT_ID = 'env-id';
    process.env.NAVER_CLIENT_SECRET = 'env-secret';
    assert.equal(recon.isAvailable({}), true);
  });
});

describe('naver-recon — 정상 정찰(블로그검색 + 데이터랩)', () => {
  it('후보별 { totalResults, topPosts, trend } 부착', async () => {
    const { fetchImpl, calls } = mockFetch({
      blog: (q) => jsonRes(blogBody(q, { total: 4210 })),
      datalab: (b) => jsonRes(datalabBody(b.keywordGroups.map((g) => g.groupName))),
    });
    const out = await recon.reconKeywords(['제주 한달살기', '워케이션'], baseOpts(fetchImpl));

    assert.equal(out.available, true);
    assert.equal(out.results.length, 2);

    const first = out.results[0];
    assert.equal(first.keyword, '제주 한달살기');
    assert.equal(first.recon.totalResults, 4210, '총량 = 오픈API total');
    assert.equal(first.recon.topPosts.length, 5, '상위 5개만(6개 응답이어도)');
    assert.equal(first.recon.trend.latest, 100);
    assert.equal(first.recon.trend.direction, 'rising');
  });

  it('topPosts — 제목의 <b> 태그·HTML 엔티티 제거, postdate ISO 정규화', async () => {
    const { fetchImpl } = mockFetch({
      blog: (q) => jsonRes(blogBody(q)),
      datalab: (b) => jsonRes(datalabBody(b.keywordGroups.map((g) => g.groupName))),
    });
    const out = await recon.reconKeywords(['워케이션'], baseOpts(fetchImpl));
    const post = out.results[0].recon.topPosts[0];

    assert.equal(post.title, '워케이션 후기 & 정리 1', '태그 제거 + 엔티티 디코드');
    assert.equal(post.postdate, '2026-07-01', 'YYYYMMDD → YYYY-MM-DD');
    assert.equal(post.link, 'https://blog.naver.com/user1/221');
    assert.equal(post.bloggername, '블로거1');
  });

  it('블로그검색 요청 — 엔드포인트·헤더·쿼리 파라미터', async () => {
    const { fetchImpl, calls } = mockFetch({
      blog: (q) => jsonRes(blogBody(q)),
      datalab: (b) => jsonRes(datalabBody(b.keywordGroups.map((g) => g.groupName))),
    });
    await recon.reconKeywords(['제주 한달살기'], baseOpts(fetchImpl));

    const call = calls.blog[0];
    assert.ok(call.url.startsWith(BLOG_URL), '오픈API 블로그검색 엔드포인트');
    assert.equal(call.query, '제주 한달살기', 'query 는 인코딩되어 전달');
    assert.equal(call.params.get('display'), '5', 'topPosts 상위 5');
    assert.equal(call.params.get('sort'), 'sim', '관련도순(경쟁 상위글)');
    assert.equal(call.init.headers['X-Naver-Client-Id'], 'test-id');
    assert.equal(call.init.headers['X-Naver-Client-Secret'], 'test-secret');
    assert.ok(call.init.signal, '타임아웃 AbortSignal — 주간 cron 이 매달리지 않게');
  });

  it('데이터랩 요청 — POST · 키워드그룹 · 기간(now 주입으로 결정적)', async () => {
    const { fetchImpl, calls } = mockFetch({
      blog: (q) => jsonRes(blogBody(q)),
      datalab: (b) => jsonRes(datalabBody(b.keywordGroups.map((g) => g.groupName))),
    });
    await recon.reconKeywords(['제주 한달살기', '워케이션'], baseOpts(fetchImpl));

    assert.equal(calls.datalab.length, 1, '후보 2개 → 1콜(그룹 5개까지 한 콜)');
    const call = calls.datalab[0];
    assert.equal(call.init.method, 'POST');
    assert.equal(call.init.headers['Content-Type'], 'application/json');
    assert.equal(call.init.headers['X-Naver-Client-Id'], 'test-id');
    assert.equal(call.body.timeUnit, 'week');
    assert.equal(call.body.endDate, '2026-07-13', 'KST 오늘');
    assert.match(call.body.startDate, /^\d{4}-\d{2}-\d{2}$/);
    assert.ok(call.body.startDate < call.body.endDate);
    assert.deepEqual(call.body.keywordGroups, [
      { groupName: '제주 한달살기', keywords: ['제주 한달살기'] },
      { groupName: '워케이션', keywords: ['워케이션'] },
    ]);
  });

  it('trend — 데이터 포인트·평균·방향(결정적 파생)', async () => {
    const { fetchImpl } = mockFetch({
      blog: (q) => jsonRes(blogBody(q)),
      datalab: (b) => jsonRes(datalabBody(b.keywordGroups.map((g) => g.groupName), { ratios: [100, 80, 60, 20] })),
    });
    const out = await recon.reconKeywords(['워케이션'], baseOpts(fetchImpl));
    const trend = out.results[0].recon.trend;

    assert.equal(trend.points.length, 4);
    assert.equal(trend.latest, 20);
    assert.equal(trend.average, 65);
    assert.equal(trend.direction, 'falling', '마지막 값이 앞선 구간 평균 대비 하락');
    assert.equal(trend.timeUnit, 'week');
  });

  it('방향 확정은 완결 버킷 4개부터 — 2~3버킷 기울기는 unknown(잡음 가드, TREND_MIN_POINTS 동취지)', async () => {
    const { fetchImpl } = mockFetch({
      blog: (q) => jsonRes(blogBody(q)),
      datalab: (b) => jsonRes(datalabBody(b.keywordGroups.map((g) => g.groupName), { ratios: [30, 60, 100] })),
    });
    const out = await recon.reconKeywords(['워케이션'], baseOpts(fetchImpl));
    const trend = out.results[0].recon.trend;

    assert.equal(trend.points.length, 3, '완결 버킷 3개는 그대로 보존');
    assert.equal(trend.latest, 100, 'latest·average 파생은 버킷 수와 무관하게 유지');
    assert.equal(trend.direction, 'unknown', '3버킷 상승 기울기로 rising 을 확정하면 안 된다 — 가짜 시즌 가점의 원천');
  });

  it('데이터랩 data 빈 배열(검색량 미미) → trend 는 살아있고 direction=unknown (실패와 구분)', async () => {
    const { fetchImpl } = mockFetch({
      blog: (q) => jsonRes(blogBody(q)),
      datalab: (b) => jsonRes({
        startDate: '2026-04-20',
        endDate: '2026-07-13',
        timeUnit: 'week',
        results: b.keywordGroups.map((g) => ({ title: g.groupName, keywords: [g.groupName], data: [] })),
      }),
    });
    const out = await recon.reconKeywords(['아주 희귀한 키워드'], baseOpts(fetchImpl));
    const trend = out.results[0].recon.trend;

    assert.notEqual(trend, null, '데이터 없음 ≠ 실패');
    assert.deepEqual(trend.points, []);
    assert.equal(trend.latest, null);
    assert.equal(trend.direction, 'unknown');
  });

  it('후보를 객체로 줘도 원본 필드 보존 + recon 부착(부착 계약)', async () => {
    const { fetchImpl } = mockFetch({
      blog: (q) => jsonRes(blogBody(q)),
      datalab: (b) => jsonRes(datalabBody(b.keywordGroups.map((g) => g.groupName))),
    });
    const candidates = [{ keyword: '워케이션', intent: '정보형', source: 'ai' }];
    const out = await recon.reconKeywords(candidates, baseOpts(fetchImpl));

    assert.equal(out.results[0].intent, '정보형', '원본 후보 필드 보존');
    assert.equal(out.results[0].source, 'ai');
    assert.equal(out.results[0].recon.totalResults, 1234);
    assert.equal(candidates[0].recon, undefined, '입력 배열은 변형하지 않는다(순수)');
  });
});

// ── 진행 중(미완결) 버킷 제외 ────────────────────────────────────────────────
// 실 API 스모크에서 잡힌 버그: 데이터랩 주간 버킷은 월요일 시작이라, 오늘이 화요일이면
// 마지막 포인트는 "이틀치만 쌓인 진행 중인 주"다. 그걸 latest 로 쓰면 모든 키워드가
// 기계적으로 falling 이 된다(실측: 제주 한달살기 latest=13 vs 평균 65 — 7월 제주가
// 급락일 리 없다). 진행 중인 버킷은 신호가 아니라 **아직 안 쌓인 것**이므로 제외한다.
// 그대로 두면 과열 컷·시즌 가점이 통째로 오염된다.
function trendBody({ timeUnit = 'week', startDate = '2026-06-01', endDate = '2026-07-13', points, groups = ['워케이션'] }) {
  return {
    startDate,
    endDate,
    timeUnit,
    results: groups.map((g) => ({ title: g, keywords: [g], data: points })),
  };
}

describe('naver-recon — 진행 중 버킷 제외(실 API 스모크에서 발견)', () => {
  it('주간 — 오늘이 낀 마지막 주는 제외(가짜 falling 방지)', async () => {
    const { fetchImpl } = mockFetch({
      blog: (q) => jsonRes(blogBody(q)),
      datalab: () => jsonRes(trendBody({
        points: [
          { period: '2026-06-29', ratio: 50 },
          { period: '2026-07-06', ratio: 60 },
          { period: '2026-07-13', ratio: 7 }, // 오늘(07-13)이 낀 주 — 아직 하루치
        ],
      })),
    });
    const out = await recon.reconKeywords(['워케이션'], baseOpts(fetchImpl));
    const trend = out.results[0].recon.trend;

    assert.equal(trend.points.length, 2, '진행 중인 마지막 주는 버린다');
    assert.equal(trend.latest, 60, 'latest = 마지막 *완결* 주');
    assert.equal(trend.average, 55, '평균도 완결 버킷만으로');
    assert.equal(trend.direction, 'unknown', '가짜 falling(7) 금지 + 완결 2버킷으론 방향 확정도 안 한다(4버킷 미만=unknown)');
    assert.equal(trend.droppedIncomplete, true, '버렸다는 사실을 숨기지 않는다');
  });

  it('주간 — 마지막 주가 이미 끝났으면 그대로 유지(경계)', async () => {
    const { fetchImpl } = mockFetch({
      blog: (q) => jsonRes(blogBody(q)),
      datalab: () => jsonRes(trendBody({
        points: [
          { period: '2026-06-29', ratio: 50 },
          { period: '2026-07-06', ratio: 60 }, // 07-06~07-12 = 어제 종료 → 완결
        ],
      })),
    });
    const out = await recon.reconKeywords(['워케이션'], baseOpts(fetchImpl));
    const trend = out.results[0].recon.trend;

    assert.equal(trend.points.length, 2, '완결 버킷은 버리지 않는다');
    assert.equal(trend.latest, 60);
    assert.equal(trend.droppedIncomplete, false);
  });

  it('일간(timeUnit=date) — 오늘 포인트는 제외', async () => {
    const { fetchImpl } = mockFetch({
      blog: (q) => jsonRes(blogBody(q)),
      datalab: () => jsonRes(trendBody({
        timeUnit: 'date',
        points: [
          { period: '2026-07-11', ratio: 10 },
          { period: '2026-07-12', ratio: 20 },
          { period: '2026-07-13', ratio: 3 }, // 오늘 — 진행 중
        ],
      })),
    });
    const out = await recon.reconKeywords(['워케이션'], baseOpts(fetchImpl, { timeUnit: 'date' }));
    const trend = out.results[0].recon.trend;

    assert.equal(trend.points.length, 2);
    assert.equal(trend.latest, 20, '오늘(3)이 아니라 어제(20)');
  });

  it('완결 버킷이 하나도 없으면 → points 빈 배열 · direction unknown (trend 는 살아있다)', async () => {
    const { fetchImpl } = mockFetch({
      blog: (q) => jsonRes(blogBody(q)),
      datalab: () => jsonRes(trendBody({ points: [{ period: '2026-07-13', ratio: 5 }] })),
    });
    const out = await recon.reconKeywords(['워케이션'], baseOpts(fetchImpl));
    const trend = out.results[0].recon.trend;

    assert.notEqual(trend, null, '실패가 아니다 — 아직 안 쌓였을 뿐');
    assert.deepEqual(trend.points, []);
    assert.equal(trend.latest, null);
    assert.equal(trend.direction, 'unknown');
    assert.equal(out.results[0].recon.totalResults, 1234, '블로그 정찰은 무관하게 유효');
  });

  it('조회 상한(endDate)을 넘는 버킷도 제외(데이터 잘림 구간)', async () => {
    const { fetchImpl } = mockFetch({
      blog: (q) => jsonRes(blogBody(q)),
      datalab: () => jsonRes(trendBody({
        endDate: '2026-06-30', // 이 날까지만 데이터가 있다
        points: [
          { period: '2026-06-22', ratio: 40 },
          { period: '2026-06-29', ratio: 80 }, // 06-29~07-05 → 상한 넘김(6/30 까지만 집계)
        ],
      })),
    });
    const out = await recon.reconKeywords(['워케이션'], baseOpts(fetchImpl));
    const trend = out.results[0].recon.trend;

    assert.equal(trend.points.length, 1, '상한에 잘린 버킷은 완결이 아니다');
    assert.equal(trend.latest, 40);
    assert.equal(trend.droppedIncomplete, true);
  });
});

describe('naver-recon — fail-soft (키워드별 격리)', () => {
  it('한 후보의 블로그검색 실패(네트워크) → 그 후보만 recon:null · 나머지 생존', async () => {
    const { fetchImpl, calls } = mockFetch({
      blog: (q) => {
        if (q === '실패키워드') throw new Error('ECONNRESET');
        return jsonRes(blogBody(q));
      },
      datalab: (b) => jsonRes(datalabBody(b.keywordGroups.map((g) => g.groupName))),
    });
    const out = await recon.reconKeywords(['정상A', '실패키워드', '정상B'], baseOpts(fetchImpl));

    assert.equal(out.available, true, '전체 정찰은 생존');
    assert.equal(out.results.length, 3);
    assert.equal(out.results[0].recon.totalResults, 1234);
    assert.equal(out.results[1].recon, null, '실패 후보만 null');
    assert.ok(out.results[1].error, '사유는 남긴다');
    assert.equal(out.results[2].recon.totalResults, 1234, '실패 뒤 후보도 계속 정찰');
    assert.equal(calls.blog.length, 3, '실패가 배치를 끊지 않는다');
  });

  it('HTTP 429/500 → recon:null (throw 금지)', async () => {
    const { fetchImpl } = mockFetch({
      blog: (q) => (q === '과열' ? jsonRes({ errorMessage: 'rate limit' }, 429) : jsonRes(blogBody(q), 500)),
      datalab: (b) => jsonRes(datalabBody(b.keywordGroups.map((g) => g.groupName))),
    });
    const out = await recon.reconKeywords(['과열', '서버오류'], baseOpts(fetchImpl));

    assert.equal(out.results[0].recon, null);
    assert.equal(out.results[1].recon, null);
    assert.match(out.results[0].error, /429/);
    assert.match(out.results[1].error, /500/);
  });

  it('데이터랩 전체 실패 → trend:null 이지만 블로그검색 정찰은 유효(보조 신호 계약)', async () => {
    const { fetchImpl } = mockFetch({
      blog: (q) => jsonRes(blogBody(q, { total: 777 })),
      datalab: () => { throw new Error('datalab down'); },
    });
    const out = await recon.reconKeywords(['제주 한달살기', '워케이션'], baseOpts(fetchImpl));

    assert.equal(out.available, true);
    for (const r of out.results) {
      assert.equal(r.recon.totalResults, 777, '블로그검색 결과는 유효');
      assert.equal(r.recon.trend, null, '트렌드만 비어있다');
    }
    assert.ok(out.trendError, '보조 신호 실패는 상위가 볼 수 있게 남긴다');
  });

  it('데이터랩 응답에 일부 그룹이 빠져도 나머지 후보 trend 는 붙는다', async () => {
    const { fetchImpl } = mockFetch({
      blog: (q) => jsonRes(blogBody(q)),
      datalab: (b) => jsonRes(datalabBody(b.keywordGroups.map((g) => g.groupName).filter((g) => g !== '워케이션'))),
    });
    const out = await recon.reconKeywords(['제주 한달살기', '워케이션'], baseOpts(fetchImpl));

    assert.ok(out.results[0].recon.trend, '응답에 있는 그룹 → trend 부착');
    assert.equal(out.results[1].recon.trend, null, '응답에서 빠진 그룹 → trend null');
    assert.equal(out.results[1].recon.totalResults, 1234, '블로그검색은 무관하게 유효');
  });

  it('빈/무효 키워드 → API 호출 없이 recon:null (전체는 생존)', async () => {
    const { fetchImpl, calls } = mockFetch({
      blog: (q) => jsonRes(blogBody(q)),
      datalab: (b) => jsonRes(datalabBody(b.keywordGroups.map((g) => g.groupName))),
    });
    const out = await recon.reconKeywords(['  ', null, '워케이션', { keyword: '' }], baseOpts(fetchImpl));

    assert.equal(out.results.length, 4);
    assert.equal(out.results[0].recon, null);
    assert.equal(out.results[1].recon, null);
    assert.equal(out.results[2].recon.totalResults, 1234);
    assert.equal(out.results[3].recon, null);
    assert.equal(calls.blog.length, 1, '무효 후보는 API 를 태우지 않는다');
  });

  it('keywords 가 배열이 아니면 빈 결과로 fail-soft', async () => {
    const out = await recon.reconKeywords(null, { ...CREDS, fetch: async () => { throw new Error('nope'); } });
    assert.deepEqual(out.results, []);
  });
});

describe('naver-recon — 응답 파싱 이상', () => {
  it('JSON 파싱 실패 → recon:null (0 으로 지어내지 않는다)', async () => {
    const { fetchImpl } = mockFetch({
      blog: () => ({ ok: true, status: 200, json: async () => { throw new SyntaxError('Unexpected token <'); }, text: async () => '<html>' }),
      datalab: (b) => jsonRes(datalabBody(b.keywordGroups.map((g) => g.groupName))),
    });
    const out = await recon.reconKeywords(['워케이션'], baseOpts(fetchImpl));

    assert.equal(out.results[0].recon, null, '파싱 이상 = 미검증(null) ≠ 소스 0건');
    assert.ok(out.results[0].error);
  });

  it('total 누락/비숫자 → recon:null (하위 "소스<3 컷" 오작동 방지)', async () => {
    const { fetchImpl } = mockFetch({
      blog: (q) => (q === 'A' ? jsonRes({ items: [] }) : jsonRes({ total: 'many', items: [] })),
      datalab: (b) => jsonRes(datalabBody(b.keywordGroups.map((g) => g.groupName))),
    });
    const out = await recon.reconKeywords(['A', 'B'], baseOpts(fetchImpl));

    assert.equal(out.results[0].recon, null);
    assert.equal(out.results[1].recon, null);
  });

  it('total 은 정상인데 items 가 비배열/깨짐 → totalResults 유효 · topPosts 는 건진 것만', async () => {
    const { fetchImpl } = mockFetch({
      blog: (q) => (q === 'A'
        ? jsonRes({ total: 91, items: 'broken' })
        : jsonRes({ total: 42, items: [null, { title: '제목만', postdate: 'xx' }, 'junk'] })),
      datalab: (b) => jsonRes(datalabBody(b.keywordGroups.map((g) => g.groupName))),
    });
    const out = await recon.reconKeywords(['A', 'B'], baseOpts(fetchImpl));

    assert.equal(out.results[0].recon.totalResults, 91);
    assert.deepEqual(out.results[0].recon.topPosts, [], 'items 비배열 → 빈 목록(총량은 유효)');

    assert.equal(out.results[1].recon.totalResults, 42);
    assert.equal(out.results[1].recon.topPosts.length, 1, '쓰레기 항목은 버리고 건진 것만');
    assert.equal(out.results[1].recon.topPosts[0].title, '제목만');
    assert.equal(out.results[1].recon.topPosts[0].postdate, null, '해석 불가 postdate → null');
  });

  it('데이터랩 응답이 깨져도(results 비배열) 블로그 정찰은 유효', async () => {
    const { fetchImpl } = mockFetch({
      blog: (q) => jsonRes(blogBody(q)),
      datalab: () => jsonRes({ results: 'nope' }),
    });
    const out = await recon.reconKeywords(['워케이션'], baseOpts(fetchImpl));

    assert.equal(out.results[0].recon.totalResults, 1234);
    assert.equal(out.results[0].recon.trend, null);
  });
});

describe('naver-recon — 레이트리밋 배려(후보 15~20개 배치)', () => {
  it('후보 20개 — 순차 호출(동시 0) + 콜 사이 간격 + 데이터랩 5개씩 4콜', async () => {
    const keywords = Array.from({ length: 20 }, (_, i) => `키워드${i + 1}`);
    const { fetchImpl, calls } = mockFetch({
      blog: (q) => jsonRes(blogBody(q)),
      datalab: (b) => jsonRes(datalabBody(b.keywordGroups.map((g) => g.groupName))),
    });
    const { sleep, waits } = sleepSpy();
    const out = await recon.reconKeywords(keywords, { ...CREDS, fetch: fetchImpl, sleep, now: NOW, delayMs: 120 });

    assert.equal(calls.blog.length, 20, '후보당 1콜');
    assert.equal(calls.maxInflight, 1, '동시 호출 금지 — 순차 배치');
    assert.equal(calls.datalab.length, 4, '데이터랩 그룹 최대 5개 → 20/5 = 4콜');
    for (const call of calls.datalab) {
      assert.ok(call.body.keywordGroups.length <= 5, '한 콜에 그룹 5개 초과 금지(API 제한)');
    }
    assert.ok(waits.length >= 20, '콜 사이 간격을 둔다');
    assert.ok(waits.every((ms) => ms === 120), 'delayMs 주입 존중');
    assert.equal(out.results.filter((r) => r.recon).length, 20);
  });

  it('중복 키워드는 캐시 재사용 — API 를 두 번 태우지 않는다', async () => {
    const { fetchImpl, calls } = mockFetch({
      blog: (q) => jsonRes(blogBody(q)),
      datalab: (b) => jsonRes(datalabBody(b.keywordGroups.map((g) => g.groupName))),
    });
    const out = await recon.reconKeywords(['워케이션', '워케이션', '제주'], baseOpts(fetchImpl));

    assert.equal(calls.blog.length, 2, '고유 키워드 2개 → 2콜');
    assert.equal(calls.datalab[0].body.keywordGroups.length, 2, '데이터랩 그룹도 중복 제거');
    assert.equal(out.results.length, 3, '결과는 후보 수만큼');
    assert.equal(out.results[1].recon.totalResults, 1234, '중복 후보도 recon 부착');
  });
});

describe('naver-recon — volumeProvider seam (검색광고 API 는 이번 범위 밖)', () => {
  it('미주입 → volume:null · 아무것도 호출하지 않는다', async () => {
    const { fetchImpl } = mockFetch({
      blog: (q) => jsonRes(blogBody(q)),
      datalab: (b) => jsonRes(datalabBody(b.keywordGroups.map((g) => g.groupName))),
    });
    const out = await recon.reconKeywords(['워케이션'], baseOpts(fetchImpl));
    assert.equal(out.results[0].recon.volume, null);
  });

  it('주입 → 키워드별 volume 부착(고유 키워드로 1회 호출)', async () => {
    const seen = [];
    const volumeProvider = async (keywords) => {
      seen.push(keywords);
      return keywords.map((k) => ({ keyword: k, monthlySearches: k.length * 100, competition: 'mid' }));
    };
    const { fetchImpl } = mockFetch({
      blog: (q) => jsonRes(blogBody(q)),
      datalab: (b) => jsonRes(datalabBody(b.keywordGroups.map((g) => g.groupName))),
    });
    const out = await recon.reconKeywords(['워케이션', '제주'], baseOpts(fetchImpl, { volumeProvider }));

    assert.deepEqual(seen, [['워케이션', '제주']], '고유 키워드 배치로 1회');
    assert.equal(out.results[0].recon.volume.monthlySearches, 400);
    assert.equal(out.results[1].recon.volume.competition, 'mid');
  });

  it('volumeProvider 실패 → volume:null · 정찰 전체는 생존(fail-soft)', async () => {
    const { fetchImpl } = mockFetch({
      blog: (q) => jsonRes(blogBody(q)),
      datalab: (b) => jsonRes(datalabBody(b.keywordGroups.map((g) => g.groupName))),
    });
    const volumeProvider = async () => { throw new Error('검색광고 키 미발급'); };
    const out = await recon.reconKeywords(['워케이션'], baseOpts(fetchImpl, { volumeProvider }));

    assert.equal(out.available, true);
    assert.equal(out.results[0].recon.totalResults, 1234);
    assert.equal(out.results[0].recon.volume, null);
    assert.ok(out.volumeError);
  });
});

describe('naver-recon — fetch 주입 계약 · 하드코딩 금지', () => {
  it('fetch 미주입 → global fetch 를 쓴다', async () => {
    const original = globalThis.fetch;
    const seen = [];
    globalThis.fetch = async (url, init) => {
      seen.push(String(url));
      const u = String(url);
      if (u.startsWith(BLOG_URL)) return jsonRes(blogBody('워케이션'));
      return jsonRes(datalabBody(['워케이션']));
    };
    try {
      const { sleep } = sleepSpy();
      const out = await recon.reconKeywords(['워케이션'], { ...CREDS, sleep, now: NOW });
      assert.equal(out.results[0].recon.totalResults, 1234);
      assert.ok(seen.some((u) => u.startsWith(BLOG_URL)), 'global fetch 경유');
    } finally {
      globalThis.fetch = original;
    }
  });

  it('키 하드코딩 금지 — env(NAVER_CLIENT_ID/SECRET)에서만 읽는다', () => {
    assert.match(SRC, /process\.env\.NAVER_CLIENT_ID/, 'env 키 이름 계약');
    assert.match(SRC, /process\.env\.NAVER_CLIENT_SECRET/);
    assert.match(SRC, /X-Naver-Client-Id/);
    assert.match(SRC, /X-Naver-Client-Secret/);

    // 헤더에 리터럴 자격증명을 박아넣은 흔적이 없어야 한다
    assert.doesNotMatch(SRC, /['"]X-Naver-Client-(Id|Secret)['"]\s*:\s*['"][A-Za-z0-9_-]{6,}['"]/);
  });

  it('오픈API 엔드포인트 계약(블로그검색 GET · 데이터랩 POST)', () => {
    assert.match(SRC, /https:\/\/openapi\.naver\.com\/v1\/search\/blog\.json/);
    assert.match(SRC, /https:\/\/openapi\.naver\.com\/v1\/datalab\/search/);
  });
});
