'use strict';

/**
 * lib/topic-brief.js — 글감 정찰 브리핑 조립기
 *
 * weekly-topic-scout 파이프라인 산출물(입력패킷·정찰·채점·후보)을 받아
 * 운영진이 '이번 주 전체 그림'을 읽을 수 있는 브리핑 객체를 만든다.
 *
 * 개별 후보 카드(title/description/keywords/rationale/evidence)만으로는
 * "왜 이 묶음인지·정찰이 붙긴 했는지·무엇이 왜 잘렸는지"가 안 보인다.
 * 이 모듈이 그 빈칸을 채운다 — 승인 화면의 요약 한 덩어리.
 *
 *   진입점:
 *     summarizeScoutRun({ packet, recon, scored, proposals, blogGoal })
 *       → LLM 0 의 결정적 지표 집계(숫자 추정 금지 — 실데이터만)
 *     buildBriefPrompt(summary, { blogGoal, proposals })
 *       → 3~5문장 서술 요청 프롬프트
 *     parseBrief(raw)
 *       → LLM 응답 → narrative 문자열(실패 시 '')
 *     buildTopicBrief({ ..., invoke })
 *       → 오케스트레이션. invoke 명시 주입 필수.
 *         LLM/파싱 실패 시 throw 하지 않고 narrative='' + summary 만 반환(fail-soft).
 *
 * 소비(예정): weekly-topic-scout 스킬 결과 보고 / 승인 화면 상단 요약.
 * 이 태스크는 lib + 단위테스트까지 — 배선은 후속 몫. 기존 lib 은 읽기만.
 */

// ============================================
// 순수 헬퍼
// ============================================

const topicScoring = require('./topic-scoring'); // 축 적용 여부 판정의 단일소스

const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** 후보가 정찰 수치를 실제로 갖고 있는가 — totalResults 가 유한수일 때만 "정찰됨". */
function hasReconData(candidate) {
  if (!candidate || typeof candidate !== 'object') return false;
  if (candidate.recon && Number.isFinite(candidate.recon.totalResults)) return true;
  if (candidate.signals && Number.isFinite(candidate.signals.totalResults)) return true;
  return false;
}

/** 제안 1건이 근거 없는(unverified) 테마인가. evidence.unverified 만 신뢰 — 지어내지 않는다. */
function isUnverifiedProposal(p) {
  if (!p || typeof p !== 'object') return false;
  const ev = p.evidence;
  if (!ev || typeof ev !== 'object') return true; // 근거 카드 자체가 없으면 unverified
  return ev.unverified === true;
}

/**
 * 고객 신호(보류/삭제)가 패킷에 실려 있는가.
 * selected 만 있고 held/deleted 가 비면 "반영 여부"는 false — 스펙이 보류/삭제를 지목한다.
 */
function hasCustomerHoldOrDelete(packet) {
  const cs = packet && isObject(packet.customerSignals) ? packet.customerSignals : null;
  if (!cs) return false;
  const held = Array.isArray(cs.held) ? cs.held : [];
  const deleted = Array.isArray(cs.deleted) ? cs.deleted : [];
  return held.length > 0 || deleted.length > 0;
}

/** 서술 문장 수 — . ! ? 。 로 나눈 비어 있지 않은 조각. */
function sentenceCount(text) {
  if (typeof text !== 'string') return 0;
  return text
    .split(/[.!?。]+/)
    .map((s) => s.trim())
    .filter(Boolean).length;
}

// ============================================
// 1) summarizeScoutRun — LLM 0 결정적 집계
// ============================================

/**
 * 스카우트 1회 산출을 결정적 지표로 요약한다. 숫자는 전부 입력에서만 센다(추정 금지).
 *
 * @param {object} input
 * @param {object} [input.packet] 입력패킷
 * @param {object} [input.recon] { available, results }
 * @param {Array}  [input.scored] 채점 결과(컷 포함 전량) — 우선 사용
 * @param {Array}  [input.proposals] 제안 후보
 * @param {object} [input.blogGoal]   (예약 — 집계엔 안 씀, 프롬프트 쪽 몫)
 * @returns {object} summary
 */
function summarizeScoutRun({ packet, recon, scored, proposals /*, blogGoal */ } = {}) {
  // scored 가 있으면 그걸 정본으로, 없으면 recon.results 폴백(스카우트가 scored 를 안 넘긴 경우).
  const list = Array.isArray(scored)
    ? scored
    : (recon && Array.isArray(recon.results) ? recon.results : []);

  const reconAvailable = !!(recon && recon.available === true);

  let reconedCount = 0;
  let unverifiedCount = 0;
  let cutCount = 0;
  let survivorCount = 0;
  let overlapCount = 0;
  const cutReasons = Object.create(null);

  for (const c of list) {
    if (!c || typeof c !== 'object') continue;

    if (hasReconData(c)) reconedCount += 1;
    else unverifiedCount += 1;

    if (c.cut) {
      cutCount += 1;
      const code = String(c.cut);
      cutReasons[code] = (cutReasons[code] || 0) + 1;
      // 기발행/발행예정 겹침 = 중복 컷. 다른 컷 코드는 겹침이 아니다.
      if (code === 'duplicate') overlapCount += 1;
    } else {
      survivorCount += 1;
    }
  }

  const propList = Array.isArray(proposals) ? proposals : [];
  let unverifiedProposalCount = 0;
  for (const p of propList) {
    if (isUnverifiedProposal(p)) unverifiedProposalCount += 1;
  }

  return {
    recon_available: reconAvailable,
    scored_count: list.length,
    reconed_count: reconedCount,
    unverified_count: unverifiedCount,
    cut_count: cutCount,
    cut_reasons: { ...cutReasons },
    survivor_count: survivorCount,
    proposal_count: propList.length,
    unverified_proposal_count: unverifiedProposalCount,
    customer_signals_reflected: hasCustomerHoldOrDelete(packet),
    overlap_count: overlapCount,
    // 독자 부합 축 적용 여부 — 세션 콘솔 보고에만 남던 사실을 브리핑에
    // 영속한다(Q-11). scored(실제 채점 결과)가 정본이다. scored 없이 recon.results 로 폴백한
    // 목록엔 판정 흔적이 없으므로 이 경우엔 카드 유무만으로 not_applied/unknown 을 가른다 —
    // 판정됐다고 거짓말하지 않는 것이 목적이다.
    audience_axis_status: topicScoring.audienceAxisStatus(
      Array.isArray(scored) ? scored : [],
      packet && typeof packet === 'object' ? packet.audiences : null,
    ),
  };
}

// ============================================
// 2) buildBriefPrompt / parseBrief
// ============================================

/**
 * summary 지표 + 후보 묶음을 근거로 3~5문장 서술을 요청하는 프롬프트.
 * @param {object} summary summarizeScoutRun 결과
 * @param {object} [opts]
 * @param {object} [opts.blogGoal]
 * @param {Array}  [opts.proposals]
 * @returns {string}
 */
function buildBriefPrompt(summary, { blogGoal, proposals } = {}) {
  const s = summary && typeof summary === 'object' ? summary : {};
  const goal = blogGoal && typeof blogGoal === 'object' ? blogGoal : {};
  const propList = Array.isArray(proposals) ? proposals : [];

  const cutLines = Object.entries(s.cut_reasons || {})
    .map(([code, n]) => `  - ${code}: ${n}건`)
    .join('\n');

  const proposalLines = propList
    .map((p, i) => {
      const title = p && typeof p.title === 'string' ? p.title : '(제목 없음)';
      const unverified = isUnverifiedProposal(p) ? ' [근거 없음·unverified]' : '';
      const kws = p && Array.isArray(p.keywords) ? p.keywords.join(', ') : '';
      return `  ${i + 1}. ${title}${unverified}${kws ? ` — 키워드: ${kws}` : ''}`;
    })
    .join('\n');

  const topic = typeof goal.topic_category === 'string' ? goal.topic_category : '(미설정)';
  const weekly = Number.isFinite(goal.weekly_target) ? goal.weekly_target : null;
  const targets = Array.isArray(goal.target_keywords) ? goal.target_keywords.join(', ') : '';

  return [
    '당신은 브랜드 블로그의 주간 글감 정찰 결과를 운영진에게 브리핑하는 편집장이다.',
    '아래 **실측 지표**만 근거로 이번 주 판을 읽어라. 지표에 없는 숫자를 지어내지 마라.',
    '',
    '## 블로그 목표',
    `- 주제 분야: ${topic}`,
    weekly != null ? `- 주 발행목표: ${weekly}회` : '- 주 발행목표: (미설정)',
    targets ? `- 타깃 키워드: ${targets}` : null,
    '',
    '## 정찰·채점 지표 (결정적 집계)',
    `- 정찰 가용(recon available): ${s.recon_available === true ? 'yes' : 'no'}`,
    `- 채점 후보 수: ${s.scored_count ?? 0}`,
    `- 정찰된 후보 수: ${s.reconed_count ?? 0}`,
    `- 미검증(unverified) 후보 수: ${s.unverified_count ?? 0}`,
    `- 컷된 후보 수: ${s.cut_count ?? 0}`,
    `- 생존 후보 수: ${s.survivor_count ?? 0}`,
    `- 제안 후보 수: ${s.proposal_count ?? 0}`,
    `- 근거 없는(unverified) 제안 수: ${s.unverified_proposal_count ?? 0}`,
    `- 고객 신호(보류/삭제) 반영: ${s.customer_signals_reflected === true ? 'yes' : 'no'}`,
    `- 기발행/발행예정 겹침(중복 컷) 수: ${s.overlap_count ?? 0}`,
    cutLines ? `- 컷 사유별 집계:\n${cutLines}` : '- 컷 사유별 집계: (없음)',
    '',
    '## 이번 주 제안 후보 묶음',
    proposalLines || '  (제안 없음)',
    '',
    '## 작성 요청',
    '위 지표와 후보 묶음만 보고 **3~5문장** 한국어 서술로 브리핑하라. 반드시 다음을 다뤄라:',
    '1) 이번 주 판을 어떻게 읽었는가 (정찰 가용 여부·컷 분포·생존 풀의 두께)',
    '2) 이 후보 묶음이 노리는 각도 (목표 주제·타깃과의 연결)',
    '3) 승인 시 주의점 (미검증 제안·중복 컷·고객 보류/삭제 신호 등)',
    '',
    '출력 형식: JSON 한 객체만. 다른 설명·코드펜스 없이.',
    '{"narrative":"...3~5문장..."}',
  ].filter((line) => line !== null).join('\n');
}

/**
 * LLM raw → narrative 문자열. 실패·쓰레기 → '' (호출부가 fail-soft 로 수렴).
 * @param {*} raw
 * @returns {string}
 */
function parseBrief(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';

  // 1) 코드펜스 안 JSON
  const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = fence ? fence[1].trim() : trimmed;

  // 2) JSON { narrative } 우선
  const jsonLike = candidate.match(/\{[\s\S]*\}/);
  if (jsonLike) {
    try {
      const parsed = JSON.parse(jsonLike[0]);
      if (parsed && typeof parsed === 'object' && typeof parsed.narrative === 'string') {
        const n = parsed.narrative.trim();
        return isPlausibleNarrative(n) ? n : '';
      }
      // JSON 인데 narrative 키가 없으면 거절 — 관련 없는 객체로 오염시키지 않는다.
      if (parsed && typeof parsed === 'object') return '';
    } catch { /* fall through to plain text */ }
  }

  // 3) plain text 서술
  return isPlausibleNarrative(trimmed) ? trimmed : '';
}

/**
 * "브리핑 서술"로 볼 최소 요건 — 문장 2개 이상 + 의미 있는 길이.
 * 잡음('이것은 브리핑이 아닌 잡음 #$@')·한 단어·기호 나열을 거른다.
 */
function isPlausibleNarrative(text) {
  if (typeof text !== 'string') return false;
  const t = text.trim();
  if (t.length < 10) return false;
  if (sentenceCount(t) < 2) return false;
  // 글자(한글/영문/숫자) 비율이 너무 낮으면 잡음(기호 나열).
  // 한글 짧은 브리핑("한 문장. 두 문장. 세 문장." = 글자 9)도 통과시키도록 하한을 낮춘다.
  const letters = (t.match(/[\p{L}\p{N}]/gu) || []).length;
  if (letters < 8 || letters / t.length < 0.45) return false;
  return true;
}

// ============================================
// 3) buildTopicBrief — 오케스트레이션 (fail-soft)
// ============================================

/**
 * 스카우트 산출 → 브리핑 객체 { summary, narrative }.
 * invoke 미주입은 설정 오류로 즉시 거부한다.
 * LLM 실패·파싱 실패 → throw 하지 않고 narrative='' + summary 유지.
 *
 * @param {object} input
 * @param {object} [input.packet]
 * @param {object} [input.recon]
 * @param {Array}  [input.scored]
 * @param {Array}  [input.proposals]
 * @param {object} [input.blogGoal]
 * @param {(prompt:string)=>Promise<string>} [input.invoke]
 * @returns {Promise<{summary:object, narrative:string}>}
 */
async function buildTopicBrief({ packet, recon, scored, proposals, blogGoal, invoke } = {}) {
  if (typeof invoke !== 'function') throw new TypeError('topic-brief: invoke function is required');
  const summary = summarizeScoutRun({ packet, recon, scored, proposals, blogGoal });
  try {
    const call = invoke;
    const prompt = buildBriefPrompt(summary, { blogGoal, proposals });
    const raw = await call(prompt);
    const narrative = parseBrief(raw);
    return { summary, narrative };
  } catch {
    // fail-soft: 브리핑이 없다고 스카우트 전체를 죽이지 않는다.
    return { summary, narrative: '' };
  }
}

module.exports = {
  summarizeScoutRun,
  buildBriefPrompt,
  parseBrief,
  buildTopicBrief,
};
