'use strict';

/**
 * lib/theme-candidate-proposals.js — 운영진 승인용 테마 후보 제안 (v2)
 *
 * 분리: 이 코드는 원래 lib/board-keyword-themes.js(보드 keyword→3테마 흐름)의
 * 아랫절반이었다. 그 위절반(3테마 확정·run-keyword 라우트)은 죽은 경로라 폐기했고(판정 2),
 * 살아있는 이 절반만 자기 파일로 남긴다. 소비자는 weekly-topic-scout 스킬이다.
 *
 * 하는 일: 채점 후보 pool → LLM(AI②) → 근거 카드가 붙은 후보 4~5개.
 *
 * 근거 숫자는 LLM 이 아니라 **시스템이 붙인다**. LLM 에게 totalResults·score 를 되받아 적게 하면
 * 환각 숫자가 승인 판단을 오염시킨다(운영진이 "3천건짜리 빈틈"인 줄 알고 승인했는데 실제 25만건).
 * LLM 은 판단(제목·설명·rationale)만 내고, 숫자는 후보 pool(recon + score)에서 재파생한다.
 * 영속화·전이·화면은 승인 게이트와 스카우트 스킬 소유 — 이 모듈은 순수 산출까지다.
 *
 * 헤비 의존(express·better-sqlite3)을 top-level require 하지 않는다(worktree 로드 안전).
 */

const topicScoring = require('./topic-scoring');       // 키워드 정규화(중복 판정 규약) — 순수 lib, 무의존
const cadence = require('./weekly-cadence');           // 주간 케이던스 프리셋 단일소스(K 산식)
const audienceMatrix = require('./audience-matrix');   // 칸 키·유형 어휘·부적합 필터 단일소스

/** blogGoal → 이 브랜드의 테마 수 K. 산식은 weekly-cadence 단일소스(무목표=3·무회귀). */
function themeCountForGoal(blogGoal) {
  return cadence.themeCountForGoal(blogGoal);
}

/**
 * blogGoal → 운영진 승인용 후보 개수 범위 {min, max}. 후보는 승인할 K개보다 넉넉해야 하므로
 * 상한은 K+2(고를 여지), 하한은 K. 다만 무목표/저목표에서도 최소 4~5는 유지한다(기존 계약).
 *   무목표(K=3): {min:4, max:5} — 기존 CANDIDATE_MIN/MAX 그대로(무회귀).
 *   N=2(K=6): {min:6, max:8} · N=7(K=21): {min:21, max:23}.
 */
function candidateRange(blogGoal) {
  const K = themeCountForGoal(blogGoal);
  return { min: Math.max(CANDIDATE_MIN, K), max: Math.max(CANDIDATE_MAX, K + 2) };
}



// 카드: "운영진 승인용 후보 4~5개". 상한만 클램프하고 하한은 지어내지 않는다(아래 파서 주석 참조).
const CANDIDATE_MIN = 4;
const CANDIDATE_MAX = 5;

/** 근거 카드에 실을 상위글 최대 편수(프롬프트·근거 공용). */
const EVIDENCE_TOP_POSTS = 3;

/** 추세 어휘 — trendDirection 산출값. 'unknown' 은 'absent' 로 접는다. */
const SEASONS = Object.freeze(['rising', 'falling', 'flat', 'absent']);
const SEASON_LABELS = Object.freeze({
  rising: '상승', falling: '하락', flat: '보합', absent: '추세 미확인',
});

/** 후보 점수(scoreCandidates) — 없으면 null. */
function readScore(c) {
  return c && Number.isFinite(c.score) ? c.score : null;
}

/**
 * 검색 총건수 — signals 우선, 없으면 recon 직접.
 * 정찰 실패는 **null**(0 아님): 0 으로 지어내면 "0건으로 확인됨"(소스 부족)과 "확인 못함"(미검증)이
 * 뒤섞여 하위 판단이 뒤집힌다(계약).
 */
function readTotalResults(c) {
  if (c && c.signals && Number.isFinite(c.signals.totalResults)) return c.signals.totalResults;
  if (c && c.recon && Number.isFinite(c.recon.totalResults)) return c.recon.totalResults;
  return null;
}

/**
 * 상위글 — recon 에서만 온다.
 * ⚠ signals.topPosts 는 배열이 아니라 '편수'(숫자)다 — 그걸 목록으로 읽으면 안 된다.
 */
function readTopPosts(c) {
  const posts = c && c.recon && Array.isArray(c.recon.topPosts) ? c.recon.topPosts : [];
  return posts.filter((p) => p && typeof p.title === 'string' && p.title.trim());
}

/** 추세 — signals.trend 우선, 없으면 recon.trend.direction. 판독 불가는 absent. */
function readTrend(c) {
  const fromSignals = c && c.signals ? c.signals.trend : null;
  if (SEASONS.includes(fromSignals)) return fromSignals;
  const direction = c && c.recon && c.recon.trend ? c.recon.trend.direction : null;
  return SEASONS.includes(direction) ? direction : 'absent';
}

/**
 * 후보 1건 → 오디언스 부합 판정(signals.audience). fit/unfit 판정만 근거가 되고,
 * unknown(판정 안 함)이나 미적용 옛 데이터(필드 부재)는 null — 옛 후보엔 아무 것도 안 붙는다.
 * 문구(reason)는 채점이 만든 것을 그대로 옮긴다(재판정·재조립 금지 — 낱말은 채점 결과에서만).
 */
function readAudience(c) {
  const a = c && c.signals ? c.signals.audience : null;
  if (!a || typeof a !== 'object' || Array.isArray(a)) return null;
  if (a.verdict !== 'fit' && a.verdict !== 'unfit') return null;
  return { verdict: a.verdict, reason: typeof a.reason === 'string' ? a.reason : '' };
}

/**
 * 후보에 되붙인 넓은 낱말 행. 여기서 다시 세지 않는다 —
 * 붙은 배열을 읽을 뿐, 없으면 빈 배열(줄·broad_words 모두 안 생긴다).
 */
function readBroadHits(c) {
  const a = c && c.signals ? c.signals.audience : null;
  if (!a || typeof a !== 'object' || Array.isArray(a)) return [];
  if (!Array.isArray(a.broad_hits) || a.broad_hits.length === 0) return [];
  return a.broad_hits.filter((h) => h && typeof h === 'object' && !Array.isArray(h));
}

/** 분모는 붙은 행의 judged, 없으면 hits/ratio. 둘 다 없으면 줄을 만들지 않는다(숫자를 짓지 않는다). */
function judgedFromBroadHit(hit) {
  if (Number.isFinite(hit.judged)) return hit.judged;
  if (Number.isFinite(hit.hits) && Number.isFinite(hit.ratio) && hit.ratio > 0) {
    return Math.round(hit.hits / hit.ratio);
  }
  return null;
}

function formatBroadWordLine(hit) {
  if (!hit || typeof hit.word !== 'string' || !hit.word) return null;
  if (!Number.isFinite(hit.hits)) return null;
  const judged = judgedFromBroadHit(hit);
  if (judged === null) return null;
  return `  · ⚠ 넓은 낱말: "${hit.word}" 판정 ${judged}건 중 ${hit.hits}건에 걸림 — 이 낱말로는 후보가 갈리지 않습니다`;
}

/** 테마에 묶인 후보의 broad_hits 를 낱말 단위로 모은다. 행은 첫 등장 그대로(재판정 금지). */
function collectBroadWords(matched) {
  const seen = new Set();
  const words = [];
  for (const c of matched) {
    for (const hit of readBroadHits(c)) {
      if (typeof hit.word !== 'string' || !hit.word) continue;
      if (seen.has(hit.word)) continue;
      seen.add(hit.word);
      words.push(hit);
    }
  }
  return words;
}

/** 천단위 구분 — toLocaleString 은 환경 로케일에 흔들려 프롬프트가 비결정적이 된다. */
function formatCount(n) {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** 후보 1건 → 프롬프트 블록(키워드 + 정찰 근거). */
function candidateBlock(c) {
  const total = readTotalResults(c);
  const score = readScore(c);
  const posts = readTopPosts(c).slice(0, EVIDENCE_TOP_POSTS);
  const flags = Array.isArray(c.flags) ? c.flags.filter(Boolean) : [];

  const lines = [
    `- "${c.keyword}"${c.search_intent ? ` (검색의도: ${c.search_intent})` : ''}${score !== null ? ` · 점수 ${score}` : ''}`,
    total !== null
      ? `  · 검색결과: ${formatCount(total)}건`
      : '  · 검색결과: 미확인(정찰이 실패한 것 — 검색결과가 없다는 뜻이 아님)',
  ];
  if (posts.length) {
    lines.push(`  · 상위글: ${posts.map((p) => `"${p.title}"${p.postdate ? ` (${p.postdate})` : ''}`).join(' / ')}`);
  }
  lines.push(`  · 검색어 추세: ${SEASON_LABELS[readTrend(c)]}`);
  if (flags.length) lines.push(`  · 신호: ${flags.join(', ')}`);
  // 오디언스 부합 근거 — flags 줄은 신호 이름(audience_fit)만 보여주므로, 어느 낱말이
  // 어느 오디언스에 걸렸는지를 채점 문구(reason)로 보여준다. 판정 없는 후보는 줄 자체를
  // 넣지 않는다(빈 줄로 흐리지 않는다).
  const audience = readAudience(c);
  if (audience) lines.push(`  · 독자 부합: ${audience.reason}`);
  // 넓은 낱말 경고 — 부합 줄만으로는 "이 낱말이 풀 전부에 걸렸다"가 안 보인다.
  // 숫자는 붙인 broad_hits 를 옮길 뿐, 여기서 다시 세지 않는다.
  for (const hit of readBroadHits(c)) {
    const line = formatBroadWordLine(hit);
    if (line) lines.push(line);
  }
  return lines.join('\n');
}

/**
 * 주입된 matrix → 오디언스 맥락. 없거나 0장이면 null (프롬프트·산출을 종전 경로로 둔다).
 * 이 모듈은 DB 를 읽지 않는다 — audiences·cell_states 는 호출측이 넣는다(배선).
 */
function readMatrixContext(matrix) {
  if (!matrix || typeof matrix !== 'object' || Array.isArray(matrix)) return null;
  const audiences = Array.isArray(matrix.audiences) ? matrix.audiences : [];
  if (audiences.length === 0) return null;
  const cellStates = (matrix.cell_states && typeof matrix.cell_states === 'object' && !Array.isArray(matrix.cell_states))
    ? matrix.cell_states
    : {};
  return {
    audiences,
    cellStates,
    unfitKeys: new Set(audienceMatrix.unfitCellKeys(cellStates)),
  };
}

/** is_query_type → 라벨. topic-input-packet 카드 요약과 같은 뜻(true/false/null 이 서로 다른 문장). */
function queryTypeLabel(value) {
  if (value === true) return '예 — 검색해서 찾아오는 독자';
  if (value === false) return '아니오 — 검색 없이 읽는 독자';
  return '미정 — 정해지지 않음(추측하지 말 것)';
}

function joinAudienceWords(list) {
  if (!Array.isArray(list)) return '';
  return list.map((v) => (typeof v === 'string' ? v.trim() : '')).filter(Boolean).join(', ');
}

/**
 * 오디언스 카드 → 프롬프트 줄. 부적합만 남은 오디언스는 통째로 빼 그 조합을 실지 않는다.
 * 칸 키 문자열은 쓰지 않는다 — 허용 유형만 라벨로 남긴다(부적합 키를 프롬프트에 남기지 않기 위해).
 */
function audiencePromptLines(ctx) {
  const lines = [
    '아래는 이 블로그의 독자입니다. 각 테마는 아래 오디언스 중 하나를 향해야 합니다 — 목록에 없는 독자를 지어내지 마세요.',
  ];
  ctx.audiences.forEach((card, index) => {
    const allowed = audienceMatrix.MATRIX_TYPES.filter((type) => {
      const key = audienceMatrix.cellKey(index, type);
      return key && !ctx.unfitKeys.has(key);
    });
    if (allowed.length === 0) return;

    const c = card && typeof card === 'object' && !Array.isArray(card) ? card : {};
    const definition = typeof c.definition === 'string' ? c.definition.trim() : '';
    const pain = typeof c.pain === 'string' ? c.pain.trim() : '';
    lines.push(`- 오디언스 ${index + 1}`);
    if (definition) lines.push(`  - 한 줄 정의: ${definition}`);
    if (pain) lines.push(`  - 통증: ${pain}`);
    lines.push(`  - 쿼리형 여부: ${queryTypeLabel(c.is_query_type)}`);
    const use = joinAudienceWords(c.words_use);
    if (use) lines.push(`  - 쓸 말: ${use}`);
    const avoid = joinAudienceWords(c.words_avoid);
    if (avoid) lines.push(`  - 쓰지 말 말: ${avoid}`);
    const examples = joinAudienceWords(c.examples);
    if (examples) lines.push(`  - 예시: ${examples}`);
    lines.push(`  - 제안 유형: ${allowed.map((t) => audienceMatrix.MATRIX_TYPE_LABELS[t]).join(', ')}`);
  });
  return lines;
}

/** LLM 이 준 audience_index(1-base) → 정수 또는 null. 목록 밖·0·소수는 지어내지 않는다. */
function readAudienceIndex(value, count) {
  let n = null;
  if (typeof value === 'number' && Number.isInteger(value)) n = value;
  else if (typeof value === 'string' && /^\d+$/.test(value)) n = Number(value);
  if (n === null || n < 1 || n > count) return null;
  return n;
}

/** type 화이트리스트 — MATRIX_TYPES 밖은 null (한글 라벨·대문자 사본을 받아주지 않는다). */
function readMatrixType(value) {
  return typeof value === 'string' && audienceMatrix.MATRIX_TYPES.includes(value) ? value : null;
}

/**
 * LLM 판단 → 시스템이 확정한 칸. cell 은 audience_index 와 type 이 둘 다 정해졌을 때만.
 * 칸 키는 cellKey(0-base, type).
 */
function resolvePlacement(raw, ctx) {
  const audience_index = readAudienceIndex(raw && raw.audience_index, ctx.audiences.length);
  const type = readMatrixType(raw && raw.type);
  const placement = { audience_index, type };
  if (audience_index !== null && type !== null) {
    placement.cell = audienceMatrix.cellKey(audience_index - 1, type);
  }
  return placement;
}

/**
 * 후보 제안 프롬프트(AI② · 운영진 승인용) — 생존 후보에 정찰 근거를 붙여 테마 후보 4~5개를 요구한다.
 *
 * 컷된 후보(cut)는 싣지 않는다 — 규칙이 이미 자른 글감을 LLM 이 되살리지 못하게 하는 방어적
 * 이중 게이트다(정찰 실패는 fail-open 이지만, 컷은 확정 판단이다).
 * 오디언스 매트릭스가 있으면 독자 카드와 허용 유형을 싣고, 부적합 칸 조합은 프롬프트에 남기지 않는다.
 * @param {object} p
 * @param {Array}  p.candidates 채점 후보(생존)
 * @param {object} [p.blogGoal] T1 목표(주제축 힌트)
 * @param {object} [p.matrix]   { audiences, cell_states } — 없으면 종전 프롬프트(fail-open)
 * @returns {string}
 */
function buildCandidateProposalPrompt({ candidates, blogGoal, min, max, matrix } = {}) {
  const range = candidateRange(blogGoal);
  const lo = Number.isInteger(min) && min > 0 ? min : range.min; // 후보 개수 K 연동(무목표=4~5)
  const hi = Number.isInteger(max) && max > 0 ? max : range.max;
  const topic = blogGoal && typeof blogGoal.topic_category === 'string' ? blogGoal.topic_category.trim() : '';
  const survivors = (Array.isArray(candidates) ? candidates : []).filter((c) => c && c.keyword && !c.cut);
  const matrixCtx = readMatrixContext(matrix);

  const parts = ['당신은 네이버 블로그 콘텐츠 전략가입니다.'];
  if (topic) parts.push(`이 블로그의 주제분야는 "${topic}" 이며, 모든 테마는 이 주제축에 정렬되어야 합니다.`);
  parts.push('아래는 발굴한 글감 후보를 네이버 실데이터로 정찰(검색 총건수·상위글·검색어 추세)하고 규칙으로 채점한 결과입니다:');
  parts.push('');
  parts.push(...survivors.map(candidateBlock));
  parts.push('');
  if (matrixCtx) {
    parts.push(...audiencePromptLines(matrixCtx));
    parts.push('');
  }
  parts.push(`위 후보들을 의미가 가까운 것끼리 묶어, 운영진 승인용 콘텐츠 테마 후보를 ${lo}~${hi}개 제안하세요.`);
  parts.push('운영진은 이 후보들을 보고 승인/반려를 고릅니다 — 서로 겹치지 않는 각도로 제안하세요.');
  parts.push('');
  parts.push('규칙:');
  parts.push('- 각 테마는 위 후보 목록에 실제로 있는 키워드만 묶으세요(목록에 없는 키워드를 새로 지어내지 마세요).');
  parts.push('- 점수·검색결과 수 같은 근거 수치는 시스템이 정찰 데이터에서 자동으로 붙입니다 — 숫자를 지어내지 마세요.');
  parts.push('- rationale 에는 위 정찰 근거를 읽고 "왜 지금 이 테마인지"를 한두 문장으로 쓰세요.');
  if (matrixCtx) {
    parts.push('- 각 테마는 위 독자 목록의 번호(audience_index, 1부터)와 유형(type: query 또는 angle)을 붙이세요. cell 은 쓰지 마세요 — 시스템이 붙입니다.');
    parts.push('- 목록에 없는 오디언스 번호를 지어내지 마세요. 각 오디언스에 적힌 제안 유형만 쓰세요.');
  }
  parts.push('');
  parts.push('반드시 아래 형태의 JSON 배열로만 응답하세요(설명/머리말 없이):');
  parts.push('[');
  if (matrixCtx) {
    parts.push('  { "title": "테마 제목", "description": "한 줄 설명", "keywords": ["키워드1", "키워드2"], "rationale": "이 테마를 지금 미는 근거", "audience_index": 1, "type": "query" }');
  } else {
    parts.push('  { "title": "테마 제목", "description": "한 줄 설명", "keywords": ["키워드1", "키워드2"], "rationale": "이 테마를 지금 미는 근거" }');
  }
  parts.push(']');
  return parts.join('\n');
}

/**
 * 후보 pool 인덱스 — 정규화 키워드(규약) → 후보.
 * 완전(정규화) 일치만 쓴다: 토큰 포함관계(isSameTopic)로 느슨하게 붙이면 옆 후보의 정찰 숫자를
 * 남의 테마 근거로 달아버린다(근거 카드는 정확해야 한다).
 */
function indexPool(candidates) {
  const index = new Map();
  for (const c of Array.isArray(candidates) ? candidates : []) {
    if (!c || typeof c.keyword !== 'string') continue;
    const key = topicScoring.normalizeKeyword(c.keyword);
    if (key && !index.has(key)) index.set(key, c);
  }
  return index;
}

/** 시즌 종합 — 상승/하락 우세로만 판정. 동률(신호 상쇄)은 보합, 신호 자체가 없으면 추세 부재. */
function summarizeSeason(trends) {
  const rising = trends.filter((t) => t === 'rising').length;
  const falling = trends.filter((t) => t === 'falling').length;
  if (rising > falling) return 'rising';
  if (falling > rising) return 'falling';
  return trends.some((t) => t !== 'absent') ? 'flat' : 'absent';
}

/**
 * 근거 카드 — 테마가 묶은 키워드 중 **pool 에서 실제로 찾은** 후보만으로 파생한다.
 * 매칭이 하나도 없으면(전부 환각) null — 없는 근거를 지어내지 않는다.
 */
function deriveEvidence(keywords, index) {
  const matched = [];
  for (const kw of keywords) {
    const found = index.get(topicScoring.normalizeKeyword(kw));
    if (found && !matched.includes(found)) matched.push(found);
  }
  if (matched.length === 0) return null;

  const scores = matched.map(readScore).filter((n) => n !== null);
  const totals = matched.map(readTotalResults).filter((n) => n !== null);
  const posts = [];
  for (const c of matched) {
    for (const p of readTopPosts(c)) posts.push({ keyword: c.keyword, title: p.title, postdate: p.postdate || null });
  }

  // ── 오디언스 부합 종합 — 판정된(fit/unfit) 키워드가 한 개라도 있을 때만 붙인다.
  //   옛 후보 pool(미적용)은 null → 근거 카드·화면 어디에도 audience 가 안 생긴다.
  //   verdict: 부합 우세도 미부합 우세도 아니면 mixed(신호 상쇄 — 승인 화면이 경고로 구분).
  const audienceVerdicts = matched.map(readAudience);
  const audienceFit = audienceVerdicts.filter((a) => a && a.verdict === 'fit').length;
  const audienceUnfit = audienceVerdicts.filter((a) => a && a.verdict === 'unfit').length;
  const audience = (audienceFit + audienceUnfit) > 0
    ? {
      verdict: audienceFit > 0 && audienceUnfit > 0 ? 'mixed' : (audienceFit > 0 ? 'fit' : 'unfit'),
      fit: audienceFit,
      unfit: audienceUnfit,
    }
    : null;
  // 테마 종합에 넓은 낱말 행을 싣는다. 판정 0개면 audience 키 자체를 안 만드는
  // 규약은 그대로 — 행이 있어도 audience 가 없으면 붙이지 않는다.
  const broadWords = collectBroadWords(matched);
  if (audience && broadWords.length) audience.broad_words = broadWords;

  return {
    // 점수는 평균 — 최댓값으로 잡으면 약한 키워드를 끼워넣어 테마를 부풀릴 수 있다.
    score: scores.length ? Math.round(scores.reduce((s, n) => s + n, 0) / scores.length) : null,
    // 총건수는 최댓값 — 이 테마의 진입 장벽은 가장 붐비는 키워드가 만든다.
    totalResults: totals.length ? Math.max(...totals) : null,
    topPosts: posts.slice(0, EVIDENCE_TOP_POSTS),
    season: summarizeSeason(matched.map(readTrend)),
    duplicate: matched.some((c) => c.cut === 'duplicate'), // 컷된 중복을 LLM 이 되살렸다 = 게이트 신호
    unverified: totals.length === 0,                        // 정찰이 하나도 안 붙은 테마
    ...(audience ? { audience } : {}),                       // 테마 단위 부합 종합(판정 0개면 키 없음)
    keywords: matched.map((c) => {
      const kwAudience = readAudience(c);
      return {
        keyword: c.keyword,
        score: readScore(c),
        totalResults: readTotalResults(c),
        trend: readTrend(c),
        flags: Array.isArray(c.flags) ? [...c.flags] : [],
        cut: c.cut || null,
        cut_reason: c.cut_reason || null,
        ...(kwAudience ? { audience: kwAudience } : {}), // 키워드 단위 판정(옛 후보는 키 없음)
      };
    }),
  };
}

/** LLM 이 준 상위글 항목 관용 읽기(문자열 | {title,postdate}). 제목 없으면 버린다. */
function readPostLike(p) {
  if (typeof p === 'string' && p.trim()) return { keyword: null, title: p.trim(), postdate: null };
  if (p && typeof p === 'object' && typeof p.title === 'string' && p.title.trim()) {
    return {
      keyword: typeof p.keyword === 'string' ? p.keyword : null,
      title: p.title.trim(),
      postdate: typeof p.postdate === 'string' ? p.postdate : null,
    };
  }
  return null;
}

/**
 * pool 미주입 시 — LLM 이 준 근거를 보존하되 방어적으로 정규화한다(숫자 아닌 값은 null).
 * ⚠ 운영 경로는 항상 pool 을 주입할 것. pool 이 없으면 LLM 숫자를 대조할 원천이 없다.
 */
function preserveEvidence(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const num = (v) => (Number.isFinite(v) ? v : null);
  return {
    score: num(raw.score),
    totalResults: num(raw.totalResults),
    topPosts: (Array.isArray(raw.topPosts) ? raw.topPosts : [])
      .map(readPostLike).filter(Boolean).slice(0, EVIDENCE_TOP_POSTS),
    season: SEASONS.includes(raw.season) ? raw.season : 'absent',
    duplicate: raw.duplicate === true,
    unverified: raw.unverified === true || !Number.isFinite(raw.totalResults),
    keywords: [], // 원천(pool)이 없으니 후보별 근거는 비운다 — 지어내지 않는다
  };
}

/**
 * LLM 항목 → 후보 테마. 상한 CANDIDATE_MAX 클램프.
 * 하한(CANDIDATE_MIN)은 **채우지 않는다** — 없는 테마를 지어내는 것이 더 나쁘고, 3개라도 살아 있으면
 * 운영진은 고를 수 있다(빈 메뉴보다 얇은 메뉴가 낫다). 개수 부족 판단은 상위 승인 게이트 몫.
 */
function normalizeCandidateThemes(themes, candidates, max = CANDIDATE_MAX, matrix) {
  const pool = Array.isArray(candidates) && candidates.length ? indexPool(candidates) : null;
  const matrixCtx = readMatrixContext(matrix);
  const out = [];
  for (const t of Array.isArray(themes) ? themes : []) {
    if (out.length >= max) break;
    if (!t || typeof t.title !== 'string') continue;
    const title = t.title.trim();
    if (!title) continue;
    const keywords = Array.isArray(t.keywords) ? t.keywords.map((k) => String(k).trim()).filter(Boolean) : [];
    const placement = matrixCtx ? resolvePlacement(t, matrixCtx) : null;
    if (placement && placement.cell && matrixCtx.unfitKeys.has(placement.cell)) continue; // 부적합 칸은 폐기(cut 과 동형)
    const item = {
      title,
      description: typeof t.description === 'string' ? t.description.trim() : '',
      keywords, // LLM 이 지어낸 키워드도 그대로 보인다(운영진이 판단) — 근거에만 안 섞는다
      rationale: typeof t.rationale === 'string' ? t.rationale.trim() : '',
      evidence: pool ? deriveEvidence(keywords, pool) : preserveEvidence(t.evidence),
    };
    if (placement) {
      item.audience_index = placement.audience_index;
      item.type = placement.type;
      if (placement.cell) item.cell = placement.cell;
    }
    out.push(item);
  }
  return out;
}

/**
 * LLM raw 응답 → 후보 테마(≤5, 근거 카드 부착). 파싱 실패/유효 0개는 [] (fail-closed).
 * @param {string} raw
 * @param {object} [opts]
 * @param {Array}  [opts.candidates] 채점 후보 pool(**컷 포함 전량** — 되살림 감지용)
 * @param {object} [opts.matrix]     { audiences, cell_states } — 없으면 칸 필드를 붙이지 않는다
 * @returns {Array<{title,description,keywords,rationale,evidence}>}
 */
function parseCandidateProposals(raw, { candidates, max, matrix } = {}) {
  if (typeof raw !== 'string') return [];
  const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/);
  const arrayLike = raw.match(/\[[\s\S]*\]/);
  const text = fence ? fence[1] : (arrayLike ? arrayLike[0] : raw);
  let parsed;
  try { parsed = JSON.parse(text); } catch (e) { return []; }
  const list = Array.isArray(parsed)
    ? parsed
    : (parsed && Array.isArray(parsed.themes) ? parsed.themes
      : (parsed && Array.isArray(parsed.candidates) ? parsed.candidates : []));
  return normalizeCandidateThemes(list, candidates, Number.isInteger(max) && max > 0 ? max : CANDIDATE_MAX, matrix);
}

/**
 * 후보 제안 오케스트레이션(AI②) — 생존 후보 → LLM → 근거 카드 부착 후보 4~5개.
 * 생존 후보가 없으면 LLM 을 부르지 않는다(낭비·환각 방지 — proposeThemes 와 동형).
 * 영속화·전이는 하지 않는다(승인 게이트 소유) — 여기서 전이하면 승인 없이 통과한다.
 * @param {object} p
 * @param {Array}  p.candidates 채점 후보(컷 포함 가능 — 생존만 제안 대상)
 * @param {object} [p.blogGoal]
 * @param {object} [p.matrix] { audiences, cell_states } — 주입형. 없으면 종전 동작(fail-open)
 * @param {(prompt:string)=>Promise<string>} [p.invoke] LLM 호출 주입(테스트/세션/cron)
 * @returns {Promise<Array>}
 */
async function proposeCandidates({ candidates, blogGoal, matrix, invoke } = {}) {
  const list = Array.isArray(candidates) ? candidates : [];
  const survivors = list.filter((c) => c && c.keyword && !c.cut);
  if (survivors.length === 0) return [];
  const range = candidateRange(blogGoal); // 후보 개수 K 연동(무목표=4~5)
  const prompt = buildCandidateProposalPrompt({ candidates: survivors, blogGoal, min: range.min, max: range.max, matrix });
  if (typeof invoke !== 'function') throw new TypeError('theme-candidate-proposals: invoke function is required');
  const call = invoke;
  const raw = await call(prompt);
  return parseCandidateProposals(raw, { candidates: list, max: range.max, matrix }); // pool 은 컷 포함 전량
}

module.exports = {
  // 운영진 승인용 후보 제안(자기 파일로 분리)
  CANDIDATE_MIN,
  CANDIDATE_MAX,
  buildCandidateProposalPrompt,
  parseCandidateProposals,
  proposeCandidates,
  candidateRange,
  themeCountForGoal,
};
