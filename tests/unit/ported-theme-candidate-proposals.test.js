/**
 * Unit tests — lib/theme-candidate-proposals.js 후보 제안 빌더/파서 (v2)
 *
 * proposeThemes 는 고객 노출용으로 **정확히 3개**를 확정 요구한다. v2 는 그 앞에
 * **운영진 전수승인 게이트**를 놓는다 — 운영진은 3개 확정이 아니라 **후보 4~5개 + 정찰 근거 카드**를
 * 보고 승인/반려한다. 그래서 기존 계약(THEME_COUNT=3·normalizeThemes·persistThemesAndAdvance·
 * run-keyword 라우트)은 **한 줄도 건드리지 않고**, 후보용 빌더/파서를 분리 신설한다.
 *
 *   buildCandidateProposalPrompt : 정찰(recon)·점수(scoring)를 실은 후보 4~5개 요구 프롬프트
 *   parseCandidateProposals      : 4~5 클램프 + 근거 카드 부착 + 파싱 실패 시 [] (fail-closed)
 *
 * ⚠ 근거 숫자(totalResults·score)는 **LLM 이 아니라 시스템이 붙인다**. LLM 에 숫자를 에코시키면
 *   환각 숫자가 승인 판단을 오염시킨다("파싱 이상은 0 이 아니라 null" 과 같은 취지).
 *   LLM 은 판단(제목·설명·rationale)만, 숫자는 후보 pool 에서 재파생한다.
 *
 * Run: node --test tests/unit/theme-candidate-proposals.test.qa-sonnet.js
 */

'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const bkt = require('../../lib/theme-candidate-proposals');

// ============================================
// 픽스처 — scoreCandidates 산출(= recon 부착 후보에 score·cut·flags·signals)
// ============================================

const GOAL = Object.freeze({ topic_category: '인테리어', target_keywords: ['원룸 인테리어', '조명'] });

/** 생존 후보 ① — 정찰 성공·추세 상승·상위글 낡음. */
const C_RISING = Object.freeze({
  keyword: '원룸 조명 배치',
  search_intent: '정보형',
  content_type: '정보',
  topic_axis: '인테리어',
  recon: {
    totalResults: 8420,
    topPosts: [
      { title: '원룸 조명 배치 팁 10가지', link: 'https://blog.naver.com/a/1', postdate: '2026-05-02', bloggername: '집꾸미기' },
      { title: '조명으로 넓어보이게', link: 'https://blog.naver.com/b/2', postdate: '2025-11-20', bloggername: '데코노트' },
    ],
    trend: { timeUnit: 'week', latest: 77.2, average: 64.7, direction: 'rising', droppedIncomplete: true, points: [] },
    volume: null,
  },
  score: 72,
  cut: null,
  cut_reason: null,
  flags: ['stale_top', 'trend_rising'],
  signals: { totalResults: 8420, topPosts: 2, recentTopPosts: 0, trend: 'rising' },
});

/** 생존 후보 ② — 경쟁 총량 큼(컷은 아님)·추세 보합. */
const C_FLAT = Object.freeze({
  keyword: '무드등 추천',
  search_intent: '상업조사형',
  content_type: '비교',
  topic_axis: '인테리어',
  recon: {
    totalResults: 152000,
    topPosts: [
      { title: '무드등 추천 top5', link: 'https://blog.naver.com/c/3', postdate: '2026-06-30', bloggername: '조명러' },
    ],
    trend: { timeUnit: 'week', latest: 40, average: 41, direction: 'flat', droppedIncomplete: false, points: [] },
    volume: null,
  },
  score: 61,
  cut: null,
  cut_reason: null,
  flags: ['stale_top'],
  signals: { totalResults: 152000, topPosts: 1, recentTopPosts: 1, trend: 'flat' },
});

/** 생존 후보 ③ — 정찰 실패(unverified). 0 건이 아니라 "확인 못함"이다(계약). */
const C_UNVERIFIED = Object.freeze({
  keyword: '조명 색온도',
  search_intent: '정보형',
  content_type: '정보',
  topic_axis: '인테리어',
  recon: null,
  score: 50,
  cut: null,
  cut_reason: null,
  flags: ['unverified'],
  signals: { totalResults: null, topPosts: 0, recentTopPosts: 0, trend: 'absent' },
});

/** 컷된 후보 — 중복(이미 발행). 규칙이 자른 글감은 LLM 이 되살리면 안 된다. */
const C_CUT = Object.freeze({
  keyword: '이케아 조명 후기',
  search_intent: '거래형',
  content_type: '후기',
  topic_axis: '인테리어',
  recon: { totalResults: 4000, topPosts: [], trend: null, volume: null },
  score: 55,
  cut: 'duplicate',
  cut_reason: '중복 — 이미 발행한 키워드와 겹침("이케아 조명 후기")',
  flags: [],
  signals: { totalResults: 4000, topPosts: 0, recentTopPosts: 0, trend: 'absent' },
});

const SURVIVORS = Object.freeze([C_RISING, C_FLAT, C_UNVERIFIED]);
const POOL = Object.freeze([C_RISING, C_FLAT, C_UNVERIFIED, C_CUT]); // 파서 pool 은 컷 포함(되살림 감지)

function themeJson(themes) {
  return JSON.stringify(themes);
}

function spyInvoke(response) {
  const calls = [];
  return { calls, invoke: async (prompt) => { calls.push(prompt); return response; } };
}

// ============================================
// ① 옛 3테마 경로 무수정 가드는 사라졌다 — 그 절반(THEME_COUNT·buildThemeProposalPrompt·
//    parseThemeProposals·normalizeThemes·persistThemesAndAdvance·runKeywordThemes·
//    createRunKeywordHandler)이 죽은 코드라 폐기됐기 때문이다(판정 2). 부재는
//    tests/unit/-board-keyword-themes-removed 가 계속 잰다.
// ============================================
// ============================================
// ② buildCandidateProposalPrompt — 후보 4~5 + 정찰 근거
// ============================================

describe('buildCandidateProposalPrompt — 운영진 승인용 후보 요구', () => {
  it('4~5개 후보를 요구한다(3개 확정 요구 아님)', () => {
    const prompt = bkt.buildCandidateProposalPrompt({ candidates: SURVIVORS, blogGoal: GOAL });
    assert.ok(prompt.includes('4~5개'), '4~5 범위 요구 없음');
    assert.ok(!prompt.includes('정확히 3개'), '3개 확정 요구가 남아있다');
    assert.equal(bkt.CANDIDATE_MIN, 4);
    assert.equal(bkt.CANDIDATE_MAX, 5);
  });

  it('후보마다 정찰 근거(총건수·상위글·추세·점수)가 실린다', () => {
    const prompt = bkt.buildCandidateProposalPrompt({ candidates: SURVIVORS, blogGoal: GOAL });
    assert.ok(prompt.includes('원룸 조명 배치'), '키워드 누락');
    assert.ok(prompt.includes('8,420건'), '검색결과 총건수 누락(천단위 구분)');
    assert.ok(prompt.includes('원룸 조명 배치 팁 10가지'), '상위글 제목 누락');
    assert.ok(prompt.includes('2026-05-02'), '상위글 발행일 누락');
    assert.ok(prompt.includes('상승'), '추세(시즌) 신호 누락');
    assert.ok(prompt.includes('72'), '점수 누락');
  });

  it('정찰 실패 후보는 "미확인"으로 싣는다 — 0건으로 위조하지 않는다(계약)', () => {
    const prompt = bkt.buildCandidateProposalPrompt({ candidates: [C_UNVERIFIED], blogGoal: GOAL });
    assert.ok(prompt.includes('조명 색온도'), '미검증 후보가 통째로 빠졌다');
    assert.ok(/미확인/.test(prompt), '미확인 표기 없음');
    assert.ok(!/0건/.test(prompt), '미검증을 0건으로 위조했다(하위 소스부족 컷을 오작동시킨다)');
  });

  it('컷된 후보는 제안 대상에서 빠진다 — 규칙이 자른 글감을 LLM 이 되살리지 못하게', () => {
    const prompt = bkt.buildCandidateProposalPrompt({ candidates: [...SURVIVORS, C_CUT], blogGoal: GOAL });
    assert.ok(!prompt.includes('이케아 조명 후기'), '컷된 후보가 프롬프트에 실렸다');
    assert.ok(prompt.includes('원룸 조명 배치'), '생존 후보까지 사라졌다');
  });

  it('근거 수치는 시스템이 붙인다고 명시 — LLM 에 숫자를 지어내지 말라고 지시한다', () => {
    const prompt = bkt.buildCandidateProposalPrompt({ candidates: SURVIVORS, blogGoal: GOAL });
    assert.ok(/지어내지 마세요|지어내지 말/.test(prompt), '환각 금지 지시 없음');
  });

  it('JSON 스키마로 title·description·keywords·rationale 을 요구한다', () => {
    const prompt = bkt.buildCandidateProposalPrompt({ candidates: SURVIVORS, blogGoal: GOAL });
    assert.ok(prompt.includes('"title"'));
    assert.ok(prompt.includes('"description"'));
    assert.ok(prompt.includes('"keywords"'));
    assert.ok(prompt.includes('"rationale"'), 'rationale(근거 판단) 요구 없음');
    assert.ok(prompt.includes('JSON 배열로만 응답'), 'JSON-only 지시 없음');
  });

  it('주제축(C-Rank) 정렬 지시는 유지된다', () => {
    const prompt = bkt.buildCandidateProposalPrompt({ candidates: SURVIVORS, blogGoal: GOAL });
    assert.ok(prompt.includes('인테리어'), '주제분야 누락');
  });

  it('목록에 없는 키워드를 지어내지 말라고 지시한다', () => {
    const prompt = bkt.buildCandidateProposalPrompt({ candidates: SURVIVORS, blogGoal: GOAL });
    assert.ok(/위 후보 목록에 (실제로 )?있는 키워드만|목록에 없는 키워드/.test(prompt), '키워드 환각 금지 지시 없음');
  });
});

// ============================================
// ③ parseCandidateProposals — 4~5 클램프 · 근거 보존 · fail-closed
// ============================================

describe('parseCandidateProposals — 클램프·근거·fail-closed', () => {
  it('5개 초과는 5개로 클램프한다', () => {
    const raw = themeJson([1, 2, 3, 4, 5, 6, 7].map((n) => ({
      title: `테마${n}`, description: `설명${n}`, keywords: ['원룸 조명 배치'], rationale: `근거${n}`,
    })));
    const out = bkt.parseCandidateProposals(raw, { candidates: POOL });
    assert.equal(out.length, 5);
    assert.equal(out[0].title, '테마1');
    assert.equal(out[4].title, '테마5');
  });

  it('4개 미만(3개)이면 온 만큼만 — 없는 후보를 지어내지 않는다', () => {
    const raw = themeJson([1, 2, 3].map((n) => ({
      title: `테마${n}`, description: '', keywords: ['원룸 조명 배치'], rationale: '',
    })));
    const out = bkt.parseCandidateProposals(raw, { candidates: POOL });
    assert.equal(out.length, 3, '얇은 메뉴는 빈 메뉴보다 낫다 — 개수 판단은 상위(승인 게이트) 몫');
  });

  it('파싱 실패(비JSON)는 빈 배열 fail-closed', () => {
    assert.deepEqual(bkt.parseCandidateProposals('죄송합니다. 응답할 수 없습니다.', { candidates: POOL }), []);
    assert.deepEqual(bkt.parseCandidateProposals('{깨진 json', { candidates: POOL }), []);
    assert.deepEqual(bkt.parseCandidateProposals(null, { candidates: POOL }), []);
    assert.deepEqual(bkt.parseCandidateProposals(undefined), []);
  });

  it('유효 테마 0개(제목 없음)도 빈 배열', () => {
    assert.deepEqual(bkt.parseCandidateProposals('[]', { candidates: POOL }), []);
    assert.deepEqual(bkt.parseCandidateProposals(themeJson([{ description: '제목 없음' }]), { candidates: POOL }), []);
  });

  it('코드펜스·{themes:[]} 래핑 응답도 읽는다', () => {
    const themes = [{ title: 'A', description: 'd', keywords: ['원룸 조명 배치'], rationale: 'r' }];
    const fenced = '```json\n' + themeJson(themes) + '\n```';
    assert.equal(bkt.parseCandidateProposals(fenced, { candidates: POOL }).length, 1);
    assert.equal(bkt.parseCandidateProposals(themeJson({ themes }), { candidates: POOL }).length, 1);
    assert.equal(bkt.parseCandidateProposals(themeJson({ candidates: themes }), { candidates: POOL }).length, 1);
  });

  it('근거 카드를 후보 pool 에서 재파생한다(totalResults·상위글·시즌·중복·score)', () => {
    const raw = themeJson([{
      title: '원룸 조명 리뉴얼',
      description: '조명만 바꿔도 넓어 보인다',
      keywords: ['원룸 조명 배치', '무드등 추천'],
      rationale: '상위글이 낡았고 추세가 오른다',
    }]);
    const [theme] = bkt.parseCandidateProposals(raw, { candidates: POOL });

    assert.equal(theme.rationale, '상위글이 낡았고 추세가 오른다', 'rationale 보존 실패');
    assert.ok(theme.evidence, '근거 카드가 없다');
    assert.equal(theme.evidence.score, 67, '점수 = 매칭 후보 평균(72·61 → 67)');
    assert.equal(theme.evidence.totalResults, 152000, '총건수 = 매칭 후보 중 최대(진입 장벽)');
    assert.equal(theme.evidence.season, 'rising', '시즌 = 상승 우세');
    assert.equal(theme.evidence.duplicate, false);
    assert.equal(theme.evidence.unverified, false);
    assert.equal(theme.evidence.topPosts.length, 3, '상위글은 최대 3편');
    assert.equal(theme.evidence.topPosts[0].title, '원룸 조명 배치 팁 10가지');
    assert.equal(theme.evidence.topPosts[0].postdate, '2026-05-02');
    assert.equal(theme.evidence.topPosts[0].keyword, '원룸 조명 배치', '어느 키워드의 상위글인지 남는다');

    assert.equal(theme.evidence.keywords.length, 2, '후보별 원천 근거');
    assert.deepEqual(theme.evidence.keywords[0], {
      keyword: '원룸 조명 배치',
      score: 72,
      totalResults: 8420,
      trend: 'rising',
      flags: ['stale_top', 'trend_rising'],
      cut: null,
      cut_reason: null,
    });
  });

  it('LLM 이 근거 숫자를 지어내도 pool 값이 이긴다(환각 차단)', () => {
    const raw = themeJson([{
      title: '조명 리뉴얼',
      description: 'd',
      keywords: ['원룸 조명 배치'],
      rationale: 'r',
      evidence: { score: 999, totalResults: 1, season: 'falling', duplicate: true, topPosts: [{ title: '가짜 글' }] },
    }]);
    const [theme] = bkt.parseCandidateProposals(raw, { candidates: POOL });
    assert.equal(theme.evidence.score, 72, 'LLM 이 지어낸 점수가 살아남았다');
    assert.equal(theme.evidence.totalResults, 8420, 'LLM 이 지어낸 총건수가 살아남았다');
    assert.equal(theme.evidence.season, 'rising');
    assert.equal(theme.evidence.duplicate, false);
    assert.ok(!JSON.stringify(theme.evidence.topPosts).includes('가짜 글'), 'LLM 이 지어낸 상위글이 살아남았다');
  });

  it('정찰 미검증만 묶인 테마는 unverified + 총건수 null(0 아님)', () => {
    const raw = themeJson([{ title: '색온도 가이드', description: 'd', keywords: ['조명 색온도'], rationale: 'r' }]);
    const [theme] = bkt.parseCandidateProposals(raw, { candidates: POOL });
    assert.equal(theme.evidence.totalResults, null, '미검증을 0 으로 위조했다');
    assert.equal(theme.evidence.unverified, true);
    assert.equal(theme.evidence.season, 'absent');
    assert.equal(theme.evidence.score, 50);
    assert.deepEqual(theme.evidence.topPosts, []);
  });

  it('LLM 이 컷된 키워드를 되살리면 근거 카드가 중복으로 표시한다(게이트 신호)', () => {
    const raw = themeJson([{ title: '이케아 조명', description: 'd', keywords: ['이케아 조명 후기'], rationale: 'r' }]);
    const [theme] = bkt.parseCandidateProposals(raw, { candidates: POOL });
    assert.equal(theme.evidence.duplicate, true, '컷된 중복 키워드가 근거에 드러나지 않는다');
    assert.equal(theme.evidence.keywords[0].cut, 'duplicate');
    assert.ok(theme.evidence.keywords[0].cut_reason.includes('중복'));
  });

  it('pool 에 없는(환각) 키워드는 근거에 섞이지 않지만 키워드 자체는 보존한다(운영진이 본다)', () => {
    const raw = themeJson([{
      title: '혼합 테마', description: 'd',
      keywords: ['원룸 조명 배치', '존재하지 않는 키워드'],
      rationale: 'r',
    }]);
    const [theme] = bkt.parseCandidateProposals(raw, { candidates: POOL });
    assert.deepEqual(theme.keywords, ['원룸 조명 배치', '존재하지 않는 키워드'], '키워드 목록은 그대로 보인다');
    assert.equal(theme.evidence.keywords.length, 1, '환각 키워드가 근거에 섞였다');
    assert.equal(theme.evidence.keywords[0].keyword, '원룸 조명 배치');
  });

  it('전부 환각 키워드면 근거 카드는 null(지어내지 않는다)', () => {
    const raw = themeJson([{ title: '유령 테마', description: 'd', keywords: ['없는 키워드'], rationale: 'r' }]);
    const [theme] = bkt.parseCandidateProposals(raw, { candidates: POOL });
    assert.equal(theme.evidence, null);
  });

  it('pool 미주입이면 LLM 근거를 보존하되 방어적으로 정규화한다', () => {
    const raw = themeJson([{
      title: 'A', description: 'd', keywords: ['k'], rationale: 'r',
      evidence: { score: 70, totalResults: '많음', season: '아무거나', duplicate: 'yes', topPosts: ['제목만 있는 글'] },
    }]);
    const [theme] = bkt.parseCandidateProposals(raw);
    assert.equal(theme.evidence.score, 70, '숫자 근거 보존 실패');
    assert.equal(theme.evidence.totalResults, null, '숫자 아닌 값을 통과시켰다');
    assert.equal(theme.evidence.season, 'absent', '미지 시즌 값을 통과시켰다');
    assert.equal(theme.evidence.duplicate, false, '불리언 아닌 값을 참으로 읽었다');
    assert.deepEqual(theme.evidence.topPosts, [{ keyword: null, title: '제목만 있는 글', postdate: null }]);
  });

  it('입력(후보 pool·LLM 항목)을 변형하지 않는다', () => {
    const snapshot = JSON.stringify(POOL);
    const raw = themeJson([{ title: 'A', description: 'd', keywords: ['원룸 조명 배치'], rationale: 'r' }]);
    bkt.parseCandidateProposals(raw, { candidates: POOL });
    assert.equal(JSON.stringify(POOL), snapshot, '후보 pool 이 변형됐다');
  });
});

// ============================================
// ④ proposeCandidates — 오케스트레이션(AI②)
// ============================================

describe('proposeCandidates — 후보 제안 오케스트레이션', () => {
  it('후보가 없으면 LLM 을 부르지 않고 빈 배열', async () => {
    const { invoke, calls } = spyInvoke('[]');
    assert.deepEqual(await bkt.proposeCandidates({ candidates: [], blogGoal: GOAL, invoke }), []);
    assert.equal(calls.length, 0, '후보 0 인데 LLM 을 불렀다(낭비·환각)');
  });

  it('생존 후보가 하나도 없으면(전부 컷) LLM 을 부르지 않는다', async () => {
    const { invoke, calls } = spyInvoke('[]');
    assert.deepEqual(await bkt.proposeCandidates({ candidates: [C_CUT], blogGoal: GOAL, invoke }), []);
    assert.equal(calls.length, 0);
  });

  it('프롬프트를 건네고, 파싱 결과에 근거 카드를 자동 부착한다(pool 자동 주입)', async () => {
    const { invoke, calls } = spyInvoke(themeJson([
      { title: '원룸 조명 리뉴얼', description: 'd', keywords: ['원룸 조명 배치', '무드등 추천'], rationale: 'r' },
      { title: '색온도 가이드', description: 'd', keywords: ['조명 색온도'], rationale: 'r' },
    ]));
    const out = await bkt.proposeCandidates({ candidates: SURVIVORS, blogGoal: GOAL, invoke });

    assert.equal(calls.length, 1);
    assert.ok(calls[0].includes('8,420건'), '정찰 근거가 프롬프트에 없다');
    assert.equal(out.length, 2);
    assert.equal(out[0].evidence.score, 67, '근거 카드가 자동 부착되지 않았다');
    assert.equal(out[1].evidence.unverified, true);
  });

  it('LLM 응답 파싱 실패는 빈 배열(fail-closed) — 전이/영속은 상위가 막는다', async () => {
    const { invoke } = spyInvoke('테마를 만들 수 없습니다');
    assert.deepEqual(await bkt.proposeCandidates({ candidates: SURVIVORS, blogGoal: GOAL, invoke }), []);
  });
});
