'use strict';

/**
 * lib/keyword-research.js — 키워드 리서치 + 발행 캘린더 매핑
 *
 * 블로그운영 체인. T1(blog_goals: 주제분야·타깃 키워드군·월 발행목표)을 받아
 * 실제 "포스트 단위"로 쪼갠다. 기존엔 키워드군이 포스트로 분해되지 않아 발행 계획이
 * 없었다 — 이 모듈이 그 다리를 놓는다.
 *
 *   1) discoverKeywords()  : LLM 으로 키워드군 → 포스트 단위 타깃 키워드 발굴.
 *                            검색의도(4분류) 분류 + 주제축(topic_category) 정렬(C-Rank).
 *                            opts.invoke 명시 주입 필수(소비자 실행 어댑터).
 *   2) buildCalendar()     : 발행일(publish_date) 배치 — 주간 모드(주 N회 요일 분산) +
 *                            옛 월간 간격. 결정적(UTC, TZ 무관)·startDate 주입으로 재현 가능.
 *   3) generateCalendar()  : 발굴 → 캘린더 배치 오케스트레이션.
 *   4) generateCalendar()  : 파일 기반 주차 메타에 넣을 수 있는 날짜를 계산한다.
 *
 * 검색의도는 글쓰기 인풋(lib/blog-input-spec.js)의 content_type 으로 매핑해
 * 캘린더 한 행이 T6 인풋(keyword/search_intent/content_type)에 그대로 들어가게 한다.
 */

const { CONTENT_TYPES } = require('./blog-input-spec'); // content_type 단일소스

// 검색의도 4분류 → content_type 매핑
// ============================================
// SEO 검색의도 4종. 각각을 글유형(정보/후기/비교/스토리)에 1:1 정렬한다.
//   정보형(무엇/방법 탐색)        → 정보
//   거래형(구매 직전, 후기·증거)   → 후기
//   상업조사형(구매 전 비교·검토)  → 비교
//   탐색형(특정 대상/경험 둘러보기) → 스토리
const SEARCH_INTENTS = Object.freeze(['정보형', '거래형', '탐색형', '상업조사형']);

const INTENT_TO_CONTENT_TYPE = Object.freeze({
  '정보형': '정보',
  '거래형': '후기',
  '상업조사형': '비교',
  '탐색형': '스토리',
});

/**
 * 검색의도 → content_type. 알 수 없는 의도는 정보(정보형)로 폴백.
 * @param {string} intent
 * @returns {string} CONTENT_TYPES 중 하나
 */
function intentToContentType(intent) {
  return INTENT_TO_CONTENT_TYPE[intent] || '정보';
}

/** 의도 문자열을 4분류로 보정(목록 외 → 정보형). */
function normalizeIntent(intent) {
  const s = typeof intent === 'string' ? intent.trim() : '';
  return SEARCH_INTENTS.includes(s) ? s : '정보형';
}

// ============================================
// 발굴 프롬프트
// ============================================

function requireGoal(blogGoal) {
  const topic = blogGoal && typeof blogGoal.topic_category === 'string' ? blogGoal.topic_category.trim() : '';
  const groups = blogGoal && Array.isArray(blogGoal.target_keywords)
    ? blogGoal.target_keywords.map((k) => String(k).trim()).filter(Boolean)
    : [];
  if (!topic || groups.length === 0) {
    throw new Error('keyword-research: blogGoal 에 topic_category 와 target_keywords 가 필요합니다 (T1 미설정?)');
  }
  return { topic, groups };
}

/**
 * 발굴용 LLM 프롬프트 빌드 — 키워드군 → 포스트 단위 키워드 + 검색의도(4분류) 라벨. JSON 배열 응답 요구.
 * @param {object} p
 * @param {object} p.blogGoal - T1 blog_goal (topic_category, target_keywords[])
 * @param {number} [p.count]  - 발굴 개수 (기본 monthly_target; 후보 모드는 15~20 범위)
 * @param {object} [p.packet] - 입력패킷 — 주입 시 후보 모드(미주입 = 기존 출력 불변)
 * @returns {string}
 */
function buildDiscoveryPrompt({ blogGoal, count, packet } = {}) {
  const { topic, groups } = requireGoal(blogGoal);
  if (isTopicPacket(packet)) return buildCandidatePrompt({ topic, groups, count, packet }); // 후보 모드
  const n = Number.isInteger(count) && count > 0 ? count
    : (Number.isInteger(blogGoal.monthly_target) && blogGoal.monthly_target > 0 ? blogGoal.monthly_target : groups.length);

  return [
    '당신은 네이버 블로그 SEO 키워드 리서처입니다.',
    `이 블로그의 주제분야는 "${topic}" 이며, C-Rank(주제 일관성) 공략을 위해 모든 키워드는 이 주제축에 정렬되어야 합니다.`,
    `운영자가 정한 타깃 키워드군: ${groups.map((g) => `"${g}"`).join(', ')}`,
    '',
    `위 키워드군을 실제 발행할 포스트 단위의 구체적 타깃 키워드 ${n}개로 확장하세요.`,
    '각 키워드마다 검색의도를 다음 4분류 중 하나로 분류하세요:',
    `  - 정보형: 무엇/방법을 알아보는 의도`,
    `  - 거래형: 구매·실행 직전(후기·증거를 찾는) 의도`,
    `  - 상업조사형: 구매 전 옵션을 비교·검토하는 의도`,
    `  - 탐색형: 특정 대상·경험을 둘러보는 의도`,
    `허용된 search_intent 값은 정확히 [${SEARCH_INTENTS.join(', ')}] 뿐입니다.`,
    '',
    '반드시 아래 형태의 JSON 배열로만 응답하세요(설명/머리말 없이):',
    '[',
    '  { "keyword": "구체적 키워드", "search_intent": "정보형" }',
    ']',
  ].join('\n');
}

// ============================================
// 발굴 (LLM)
// ============================================

/** LLM raw 응답에서 JSON(배열 또는 {keywords:[]})을 추출·파싱한다. 실패 시 []. */
function parseDiscoveryResponse(responseText) {
  if (typeof responseText !== 'string') return [];
  const fence = responseText.match(/```(?:json)?\s*([\s\S]*?)```/);
  const arrayLike = responseText.match(/\[[\s\S]*\]/);
  const raw = fence ? fence[1] : (arrayLike ? arrayLike[0] : responseText);
  let parsed;
  try { parsed = JSON.parse(raw); } catch (e) { return []; }
  if (Array.isArray(parsed)) return parsed;
  if (parsed && Array.isArray(parsed.keywords)) return parsed.keywords;
  return [];
}

/**
 * 파싱된 LLM 항목 → 정규화된 키워드 레코드. (환각 방지)
 *   - keyword 비문자/빈값 드롭, 트림 후 중복 제거
 *   - search_intent 4분류로 보정, content_type 매핑, 주제축(topic_axis) 부착
 * @param {Array} items
 * @param {string} topicAxis
 * @returns {Array<{keyword,search_intent,content_type,topic_axis}>}
 */
function normalizeKeywords(items, topicAxis) {
  const out = [];
  const seen = new Set();
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || typeof item.keyword !== 'string') continue;
    const keyword = item.keyword.trim();
    if (!keyword) continue;
    if (seen.has(keyword)) continue;
    seen.add(keyword);
    const search_intent = normalizeIntent(item.search_intent);
    out.push({
      keyword,
      search_intent,
      content_type: intentToContentType(search_intent),
      topic_axis: topicAxis,
    });
  }
  return out;
}

/**
 * 타깃 키워드 발굴 — LLM 으로 키워드군을 포스트 단위로 확장.
 * @param {object} p
 * @param {object} p.blogGoal           T1 blog_goal
 * @param {number} [p.count]            발굴 개수(기본 monthly_target)
 * @param {(prompt:string)=>Promise<string>} [p.invoke] LLM 호출 주입(테스트)
 * @param {object} [p.packet] 입력패킷 — 주입 시 후보 모드(미주입 = 기존 동작 그대로)
 * @returns {Promise<Array<{keyword,search_intent,content_type,topic_axis}>>}
 */
async function discoverKeywords({ blogGoal, count, invoke, packet } = {}) {
  const { topic } = requireGoal(blogGoal);
  const prompt = buildDiscoveryPrompt({ blogGoal, count, packet });
  if (typeof invoke !== 'function') throw new TypeError('keyword-research: invoke function is required');
  const call = invoke;
  const raw = await call(prompt);
  return normalizeKeywords(parseDiscoveryResponse(raw), topic);
}

// ============================================
// 후보 발굴 모드 (v2)
//
// 발굴을 "확정자"에서 "후보 생성기"로 바꾸는 블록. buildDiscoveryPrompt 가 packet 주입 시
// 여기로 디스패치한다(함수 선언 호이스팅 — 위에서 부르고 아래에 정의한다).
//
// ⚠ 이 블록은 defaultInvoke **아래**에 있어야 한다. lib/keyword-research.js:119(execFile 'claude')는
//   LLM 감사 인벤토리(docs/llm-audit/00-inventory.md)가 file:line 으로 박아둔 앵커이고,
//   llm-inventory 가드가 그 줄번호를 실제 소스와 대조한다. 위쪽에 줄을 더하면 앵커가 밀려
//   이 작업과 무관한 가드가 깨진다(server.js LINE-NEUTRAL 규약과 동형).
//   같은 이유로 위쪽 확정자 프롬프트는 문구를 공유 상수로 빼지 않고 그대로 둔다(줄 수 보존).
// ============================================

/**
 * 후보 개수 범위 — 확정 뽑기(monthly_target 개)와 달리 넓게 뽑는다.
 * 뒤에 정찰과 규칙 필터(중복·소스 부족·경쟁 과열 컷)가 붙으므로, 여기서 좁히면
 * 걸러낼 여지 자체가 사라진다. 상한 20 은 정찰 예산과 맞물린다(데이터랩은 요청당 키워드그룹 5개 → 4콜).
 */
const DISCOVERY_CANDIDATE_MIN = 15;
const DISCOVERY_CANDIDATE_MAX = 20;

/**
 * 후보 모드 진입 판정 — packet 인자의 **유무**로만 가른다.
 * 패킷 내용물이 비었다고 확정자 모드로 되돌아가지 않는다: 이력이 없는 신규 브랜드가 조용히
 * "monthly_target 개 확정"으로 새는 것을 막는다(데이터 유무에 따른 모드 플립 금지).
 */
function isTopicPacket(packet) {
  return !!packet && typeof packet === 'object' && !Array.isArray(packet);
}

/**
 * 기발행·발행예정 키워드 제외 지시 — 제외할 목록이 실제로 있을 때만 붙인다.
 * (빈 목록에 대고 "제외하라"고 하면 LLM 이 헛된 자기검열을 한다.)
 * 키워드 목록 자체는 패킷 요약이 이미 싣고 있으므로 여기선 규칙만 건다 — 중복 게재 금지.
 */
function buildExclusionRules(packet) {
  const published = Array.isArray(packet.publishedKeywords) ? packet.publishedKeywords.filter(Boolean) : [];
  const planned = Array.isArray(packet.plannedKeywords) ? packet.plannedKeywords.filter(Boolean) : [];
  if (published.length === 0 && planned.length === 0) return [];

  const rules = ['제외 규칙(반드시 지킬 것):'];
  if (published.length) rules.push('- 위 "이미 발행한 키워드" 목록에 있는 키워드는 제외하세요.');
  if (planned.length) rules.push('- 위 "발행 예정 키워드" 목록에 있는 키워드도 제외하세요.');
  rules.push('- 표현만 다른 같은 글감(공백·조사·어순 차이, 한쪽이 다른 쪽을 포함하는 관계)도 중복으로 보고 제외하세요.');
  rules.push('- 제외 대상을 그대로 다시 내면 그 후보는 규칙 필터에서 버려집니다 — 새 각도의 글감을 찾으세요.');
  return rules;
}

/**
 * 후보 생성기 프롬프트 — 입력패킷(이력·성과·고객신호·벤치마크)을 싣고 15~20개를 넓게 요구한다.
 * 패킷 요약 텍스트는 formatPacketForPrompt 단일소스를 그대로 싣는다(재구현 금지).
 *
 * ⚠ topic-input-packet 은 지연 require 한다 — 그 모듈이 발행 캘린더 모듈을 거쳐 이 모듈을 다시
 *   물기 때문에(순환), top-level 로 물면 로드 순서에 따라 부분 초기화된 exports 를 잡을 수 있다.
 */
function buildCandidatePrompt({ topic, groups, count, packet }) {
  const { formatPacketForPrompt } = require('./topic-input-packet'); // 단일소스(지연 require = 순환 회피)
  const context = formatPacketForPrompt(packet);
  const ask = Number.isInteger(count) && count > 0
    ? `${count}개`
    : `${DISCOVERY_CANDIDATE_MIN}~${DISCOVERY_CANDIDATE_MAX}개`;

  const parts = [
    '당신은 네이버 블로그 SEO 키워드 리서처입니다.',
    `이 블로그의 주제분야는 "${topic}" 이며, C-Rank(주제 일관성) 공략을 위해 모든 키워드는 이 주제축에 정렬되어야 합니다.`,
    `운영자가 정한 타깃 키워드군: ${groups.map((g) => `"${g}"`).join(', ')}`,
  ];
  if (context) parts.push('', context);

  parts.push(
    '',
    '이 단계는 글감 확정이 아니라 후보 발굴입니다. 여기서 뽑은 키워드는 이후 네이버 실데이터 정찰',
    '(검색 총건수·상위글·검색어 추세)과 규칙 필터(중복·소스 부족·경쟁 과열)로 걸러지고, 살아남은 것만',
    '테마 후보가 됩니다. 좁게 확정하지 말고, 확신이 낮은 것도 포함해 폭넓게 제시하세요.',
    '',
    `위 키워드군을 실제 발행할 포스트 단위의 구체적 타깃 키워드 ${ask}로 넓게 확장하세요.`,
    '서로 다른 각도(세부 롱테일·계절/시기·비교·후기·문제해결)를 섞으세요.',
  );

  const exclusions = buildExclusionRules(packet);
  if (exclusions.length) parts.push('', ...exclusions);

  parts.push(
    '',
    '각 키워드마다 검색의도를 다음 4분류 중 하나로 분류하세요:',
    '  - 정보형: 무엇/방법을 알아보는 의도',
    '  - 거래형: 구매·실행 직전(후기·증거를 찾는) 의도',
    '  - 상업조사형: 구매 전 옵션을 비교·검토하는 의도',
    '  - 탐색형: 특정 대상·경험을 둘러보는 의도',
    `허용된 search_intent 값은 정확히 [${SEARCH_INTENTS.join(', ')}] 뿐입니다.`,
    '',
    '반드시 아래 형태의 JSON 배열로만 응답하세요(설명/머리말 없이):',
    '[',
    '  { "keyword": "구체적 키워드", "search_intent": "정보형" }',
    ']',
  );
  return parts.join('\n');
}

// ============================================
// 발행 캘린더 배치 (결정적, UTC)
//
// 배치 방식은 두 가지다.
//   - 주간 모드(weekly_target 지정): 그 주 어느 요일에 낼지를 lib/weekly-cadence 의
//     publish_weekdays 표에서 받아 배치한다. 넘치는 분량은 다음 주 같은 요일 패턴으로 이어진다.
//   - 월간 모드(옛 경로): 간격 = round(30/monthly_target) 일. 주 1회가 아닌 목표에서 발행일이
//     주차를 넘나들던 원인이라 새 경로가 대체하지만, 옛 목표(monthly_target 만 가진 blog_goal)를
//     위해 그대로 남긴다.
//
// ⚠ require 를 파일 상단이 아니라 여기 두는 이유: 위쪽 블록의 경고와 같다 —
//   lib/keyword-research.js:119(defaultInvoke 의 execFile 'claude')가 LLM 감사 인벤토리의
//   file:line 앵커라, 그 위에 줄을 더하면 이 작업과 무관한 가드가 깨진다.
// ============================================

const cadence = require('./weekly-cadence'); // 주간 케이던스 프리셋 단일소스

/** 목표 미지정 브랜드의 기본 케이던스 — 주 1회. 더 내야 하는 브랜드는 목표를 올려서 쓴다. */
const DEFAULT_WEEKLY_TARGET = 1;

/** 'YYYY-MM-DD' 문자열 또는 Date → UTC 자정 Date. 미지정 시 오늘(UTC). */
function toUTCDate(value) {
  if (value instanceof Date && !isNaN(value)) {
    return new Date(Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate()));
  }
  if (typeof value === 'string') {
    const m = value.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (m) return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  }
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

function addDaysUTC(d, days) {
  return new Date(d.getTime() + days * 86400000);
}

function fmtUTC(d) {
  return d.toISOString().slice(0, 10);
}

/**
 * 주간 목표가 "지정됐는지"만 가른다 — 미지정(null·undefined·빈 문자열)과 잘못된 값은 다르다.
 * 미지정은 옛 월간 경로로 보내고, 잘못된 값은 presetFor 가 throw 한다(fail-closed).
 */
function hasWeeklyTarget(value) {
  if (value === null || value === undefined) return false;
  if (typeof value === 'string' && value.trim() === '') return false;
  return true;
}

/** getDay() 번호(0=일~6=토) → 그 주 월요일부터의 일수(월=0 … 일=6). 레포 관용구 (d+6)%7. */
function mondayOffsetOf(weekday) {
  return (weekday + 6) % 7;
}

/** UTC 자정 Date → 그 주 월요일(UTC 자정 Date). */
function mondayOfWeekUTC(date) {
  return addDaysUTC(date, -mondayOffsetOf(date.getUTCDay()));
}

/**
 * 주간 모드 발행일 — 시작 주 월요일에 요일 슬롯을 걸고, 넘치면 다음 주 같은 패턴으로 잇는다.
 * 시작일보다 이른 슬롯은 건너뛴다: 오늘이 금요일인데 이번 주 월·수 슬롯을 채우면 태어나자마자
 * 지각한 발행 예정일이 생긴다(사용자 결정 260721). 승인 경로는 주차 월요일로 시작하므로 무영향.
 * @param {number} count        배치할 글 수
 * @param {number[]} weekdays   발행 요일(getDay() 번호, 월 시작 순서·검증 완료)
 * @param {Date} start          시작일(UTC 자정)
 * @returns {string[]} 'YYYY-MM-DD' 오름차순
 */
function weeklyPublishDates(count, weekdays, start) {
  const monday = mondayOfWeekUTC(start);
  const dateOf = (week, weekday) => addDaysUTC(monday, week * 7 + mondayOffsetOf(weekday));
  const out = [];

  // 시작 주 — 시작일보다 이른 요일 슬롯만 버린다. 버릴 슬롯은 이 주에만 있다(다음 주부터는
  // 어느 요일이든 시작일 이후다). 그래서 건너뛰기 판정도 여기서 끝난다.
  for (const weekday of weekdays) {
    const date = dateOf(0, weekday);
    if (date.getTime() >= start.getTime()) out.push(fmtUTC(date));
  }
  // 이후 주 — 같은 요일 패턴 반복. 한 바퀴마다 최소 1개가 쌓이므로 반드시 끝난다(무한루프 불가).
  for (let week = 1; out.length < count; week++) {
    for (const weekday of weekdays) out.push(fmtUTC(dateOf(week, weekday)));
  }
  // 한 주 단위로 채우다 보면 마지막 주가 넘칠 수 있다. 유일한 호출자(buildCalendar)는 앞에서부터
  // 글 수만큼만 꺼내 쓰므로 넘쳐도 결과는 같지만, "count 개를 준다"는 이 함수의 약속은 지킨다.
  return out.slice(0, count);
}

/**
 * 발행 요일을 결정한다 — 커스텀 요일(직접지정) > 주 발행목표(프리셋) > 없음(월간 경로).
 * @param {number[]} [publish_weekdays] 브랜드 직접지정 요일(getDay() 번호)
 * @param {number|string} [weekly_target] 주 발행목표 1~7
 * @returns {number[]|null} 발행 요일 배열 또는 null(월간 경로로 폴백)
 */
function resolveWeekdays(publish_weekdays, weekly_target) {
  if (Array.isArray(publish_weekdays) && publish_weekdays.length > 0) {
    const chk = cadence.validatePublishWeekdays(publish_weekdays); // 잘못되면 조용히 넘어가지 않는다
    if (!chk.ok) throw new RangeError(`buildCalendar: ${chk.error} (받은 값: ${JSON.stringify(publish_weekdays)})`);
    return chk.value;
  }
  if (hasWeeklyTarget(weekly_target)) {
    return cadence.presetFor(weekly_target).publish_weekdays; // 1~7 아니면 throw
  }
  return null;
}

/**
 * 키워드에 발행일을 매긴다 — 주간 모드(커스텀 요일/주 발행목표) 또는 옛 월간 모드(monthly_target).
 *   주간: 시작 주 월요일 기준 요일 배치(직접지정 요일 우선, 없으면 프리셋), 초과분은 다음 주.
 *   월간: 간격 = round(30 / monthly_target) 일(최소 1). i번째 발행일 = startDate + i*간격.
 * @param {object} p
 * @param {Array} p.keywords          discoverKeywords 결과(또는 동형 레코드)
 * @param {number[]} [p.publish_weekdays] 브랜드 직접지정 요일(getDay() 번호). 주면 최우선.
 * @param {number|string} [p.weekly_target] 주 발행목표 1~7 — 주면 주간 모드(월간보다 우선).
 *                                    지정됐는데 1~7 정수가 아니면 RangeError(조용한 오배치 금지).
 * @param {number} [p.monthly_target] 월 발행목표(간격 산정용; 기본 keywords.length)
 * @param {string|Date} [p.startDate] 시작일(기본 오늘 UTC)
 * @returns {Array} 각 항목에 position·publish_date 부착
 */
function buildCalendar({ keywords, publish_weekdays, weekly_target, monthly_target, startDate } = {}) {
  const list = Array.isArray(keywords) ? keywords : [];
  if (list.length === 0) return [];
  const start = toUTCDate(startDate);

  const weekdays = resolveWeekdays(publish_weekdays, weekly_target);
  let publishDates;
  if (weekdays) {
    publishDates = weeklyPublishDates(list.length, weekdays, start);
  } else {
    const target = Number.isInteger(monthly_target) && monthly_target > 0 ? monthly_target : list.length;
    const interval = Math.max(1, Math.round(30 / target));
    publishDates = list.map((_, i) => fmtUTC(addDaysUTC(start, i * interval)));
  }

  return list.map((k, i) => ({
    position: i + 1,
    keyword: k.keyword,
    search_intent: k.search_intent,
    content_type: k.content_type,
    topic_axis: k.topic_axis,
    publish_date: publishDates[i],
  }));
}

/**
 * blog_goal → buildCalendar 목표 인자. 주간 캘린더를 쓰는 모든 경로(generateCalendar ·
 * 승인 테마 일정 배치)가 같은 우선순위를 쓰도록 여기 한 곳에 둔다.
 *   ① publish_weekdays(직접지정 요일)가 있으면 그 요일(최우선).
 *   ② weekly_target 이 있으면 주간 모드(프리셋 요일).
 *   ③ 없고 옛 monthly_target 만 있으면 월간 모드(무회귀).
 *   ④ 목표가 아예 없으면 주 1회 — 기본은 주 1회이고, 더 내야 하는 브랜드가 목표를 올린다.
 * @param {object} [blogGoal]
 * @returns {{publish_weekdays:number[]}|{weekly_target:number|string}|{monthly_target:number}}
 */
function calendarTargetOf(blogGoal) {
  const days = blogGoal ? blogGoal.publish_weekdays : null;
  if (Array.isArray(days) && days.length > 0) return { publish_weekdays: days };
  const weekly = blogGoal ? blogGoal.weekly_target : null;
  if (hasWeeklyTarget(weekly)) return { weekly_target: weekly };
  const monthly = blogGoal ? blogGoal.monthly_target : null;
  if (Number.isInteger(monthly) && monthly > 0) return { monthly_target: monthly };
  return { weekly_target: DEFAULT_WEEKLY_TARGET };
}

/**
 * 발굴 → 캘린더 배치 오케스트레이션.
 * @param {object} p
 * @param {object} p.blogGoal
 * @param {string|Date} [p.startDate]
 * @param {number} [p.count]
 * @param {function} [p.invoke]
 * @returns {Promise<Array>} 캘린더 엔트리
 */
async function generateCalendar({ blogGoal, startDate, count, invoke } = {}) {
  const keywords = await discoverKeywords({ blogGoal, count, invoke });
  return buildCalendar({ keywords, ...calendarTargetOf(blogGoal), startDate });
}

module.exports = {
  SEARCH_INTENTS,
  INTENT_TO_CONTENT_TYPE,
  intentToContentType,
  buildDiscoveryPrompt,
  discoverKeywords,
  parseDiscoveryResponse,
  normalizeKeywords,
  DISCOVERY_CANDIDATE_MIN,
  DISCOVERY_CANDIDATE_MAX,
  DEFAULT_WEEKLY_TARGET,
  buildCalendar,
  calendarTargetOf,
  generateCalendar,
};
