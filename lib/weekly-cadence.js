'use strict';

/**
 * lib/weekly-cadence.js — 주간 케이던스 프리셋
 *
 * 주 발행목표 N(1~7)이 정해지면 파이프라인 파라미터가 전부 따라 나온다: 운영진에게 보여줄
 * 테마 선택지 수, 고객이 고르는 수, 그리고 그 주 어느 요일에 발행할지. 그 산식을 한 군데
 * 모아 둔 단일 소스다. 체인의 후속 태스크(blog_goals 주간 전환·캘린더 주간화·
 * 개수 파라미터화)가 전부 이 모듈을 import 한다 — 같은 산식을 두 번 쓰지 않기 위해서다.
 *
 *   왜 필요한가: 지금 파이프라인은 주 1회 고정이다. 기존 제안 모듈은 THEME_COUNT=3
 *   (3안 중 1택)으로 굳어 있고, lib/keyword-research.js 의 발행 간격은 월 목표에서 역산한다.
 *   주 1~7회를 지원하려면 "회수 → 파라미터" 표가 먼저 있어야 한다.
 *
 *   계약:
 *     - validateWeeklyTarget(N) → { ok:true, value } | { ok:false, error }
 *         소프트 검증. 사람 입력이 들어오는 경계(폼·라우트)에서 쓴다. 에러 문구는 그대로
 *         화면에 띄울 수 있게 한국어 한 줄로 돌려준다.
 *     - presetFor(N) → { weekly_target, theme_count, select_count, publish_weekdays }
 *         내부 불변식. 유효하지 않은 N 이면 throw 한다 — 프리셋을 못 만들었는데 빈 값을
 *         돌려주면 그 주 발행이 조용히 0건이 되기 때문이다(fail-closed).
 *     - weeklyToMonthly(N) = N*4
 *         월 목표를 쓰는 옛 경로에 값을 넘겨줄 때만 쓰는 파생. 주 3회 → 12 로, 기존
 *         기본값(THEME_COUNT*4=12)과 맞아떨어진다.
 *
 *   theme_count = N×3 : 발행할 편(슬롯)마다 3개씩 후보를 깐다(사용자 확정 — 슬롯당 3개
 *                       중 1개 발행, 나머지는 삭제/보류 → 보류분은 다음 주 선택지로 이월된다).
 *                       N=1 이면 3 — 기존 3안 1택과 정확히 같아서 주1회 브랜드는 달라지는 게 없다.
 *
 *   publish_weekdays : JS getDay() 번호(0=일 ~ 6=토)로 담는다. 기존 운영 날짜 모듈의
 *                      WEEKDAY_LABELS/weekdayOf 와 같은 규약이라 라벨 헬퍼를 그대로 쓸 수 있다.
 *                      배열은 월요일 시작 순서라 항상 1(월)로 시작하고, N=7 이면 끝이 0(일)이다.
 *                      그 주 월요일 기준 오프셋이 필요하면 (day+6)%7 — 레포 관용구다.
 *                      ⚠(사용자 확정 260723): "평일 우선" 고정표다. 초기엔 floor(i*7/N)로
 *                      한 주에 고르게 벌렸지만, 운영진이 평일 위주 발행을 원해 손으로 고른 표로
 *                      바꿨다(4·5 는 더 이상 균등하지 않다).
 *                        1 → 월 / 2 → 월,목 / 3 → 월,수,금 / 4 → 월,화,목,금 /
 *                        5 → 월,화,수,목,금 / 6 → 월~토 / 7 → 월~일
 *                      브랜드가 요일을 직접 고르면(직접지정) 이 표 대신 그 요일을 쓴다 —
 *                      validatePublishWeekdays 로 검증하고 소비는 buildCalendar.
 *
 *   LLM 0 · DB 0 · 부작용 0 — 입력이 같으면 언제나 같은 값이 나오는 순수 함수만 있다.
 *   반환값은 동결(freeze)해서 내보낸다. 호출자가 프리셋을 주무르면 다음 호출자가 그 여파를
 *   맞기 때문이다.
 *
 *   ※ 이 모듈을 실제로 부르는 곳은 아직 없다(배선은 후속 태스크 몫 — 범위는 lib+테스트).
 */

// 주 발행목표 허용 범위. 8회 이상은 하루 2편이 되는 주가 생겨 요일 분산이 성립하지 않는다.
const MIN_WEEKLY_TARGET = 1;
const MAX_WEEKLY_TARGET = 7;

// 슬롯당 후보 수 — 발행할 편(슬롯)마다 이만큼씩 선택지를 깐다(theme_count = weekly_target × 3).
// 사용자 확정: 슬롯당 3개 중 1개 발행·나머지 삭제/보류(보류분은 다음 주로 이월).
const THEMES_PER_SLOT = 3;

const DAYS_PER_WEEK = 7;

// 주 → 월 환산 계수. 달마다 4~5주로 들쭉날쭉하지만, 옛 월 목표 경로에 넘길 보수적 파생값이라
// 4로 고정한다(주3회 → 12 = 기존 기본값).
const WEEKS_PER_MONTH = 4;

const RANGE_ERROR = '주 발행목표는 1~7 사이의 정수여야 합니다.';
const WEEKDAYS_ERROR = '발행 요일은 0~6(일~토) 정수 1~7개(중복 없이)여야 합니다.';
const TIME_ERROR = '발행 시간은 HH:MM(24시간) 형식이어야 합니다.';

// 주 발행목표 N → 발행 요일 고정표(getDay() 번호, 월 시작 순서·평일 우선).
// ⚠ floor(i*7/N) 산식을 이 표로 대체했다(사용자 확정 260723). 바꾸려면 여기 한 곳.
const PUBLISH_WEEKDAYS_BY_TARGET = Object.freeze({
  1: Object.freeze([1]),                   // 월
  2: Object.freeze([1, 4]),                // 월 목
  3: Object.freeze([1, 3, 5]),             // 월 수 금
  4: Object.freeze([1, 2, 4, 5]),          // 월 화 목 금
  5: Object.freeze([1, 2, 3, 4, 5]),       // 월 화 수 목 금
  6: Object.freeze([1, 2, 3, 4, 5, 6]),    // 월 ~ 토
  7: Object.freeze([1, 2, 3, 4, 5, 6, 0]), // 월 ~ 일
});

/**
 * 입력을 1~7 정수로 정규화. 숫자와 숫자 문자열('3', ' 7 ')만 받는다.
 * boolean/배열/객체/null/빈 문자열/소수/범위 밖은 전부 null.
 * @param {*} input
 * @returns {number|null}
 */
function normalizeWeeklyTarget(input) {
  let raw;
  if (typeof input === 'number') {
    raw = input;
  } else if (typeof input === 'string') {
    const trimmed = input.trim();
    if (trimmed === '') return null;
    raw = Number(trimmed);
  } else {
    return null;
  }
  if (!Number.isInteger(raw)) return null;                          // NaN·Infinity·소수 배제
  if (raw < MIN_WEEKLY_TARGET || raw > MAX_WEEKLY_TARGET) return null;
  return raw;
}

/**
 * 주 발행목표 소프트 검증 — 사람 입력 경계(폼·라우트)용.
 * @param {*} input
 * @returns {{ok:true, value:number}|{ok:false, error:string}}
 */
function validateWeeklyTarget(input) {
  const value = normalizeWeeklyTarget(input);
  if (value === null) return { ok: false, error: RANGE_ERROR };
  return { ok: true, value };
}

/**
 * 내부 경로용 하드 검증 — 유효하지 않으면 throw. 프리셋 없이 진행하면 그 주 발행이
 * 조용히 0건이 되므로 여기서 시끄럽게 끊는다.
 * @param {*} input
 * @returns {number}
 */
function requireWeeklyTarget(input) {
  const value = normalizeWeeklyTarget(input);
  if (value === null) throw new RangeError(`${RANGE_ERROR} (받은 값: ${JSON.stringify(input)})`);
  return value;
}

/** 월요일 기준 오프셋(월=0 … 일=6). 레포 관용구 (day+6)%7. */
function mondayOffset(day) {
  return (day + 6) % 7;
}

/**
 * 주 N회 발행 요일 — 평일 우선 고정표. 매번 새 배열을 돌려준다(호출자 변조 격리).
 * @param {number} weeklyTarget 1~7 정수(검증 완료된 값)
 * @returns {number[]} getDay() 번호 배열(0=일~6=토), 월요일 시작 순서
 */
function spreadWeekdays(weeklyTarget) {
  return PUBLISH_WEEKDAYS_BY_TARGET[weeklyTarget].slice();
}

/**
 * 브랜드 직접지정 발행요일 정규화 — getDay() 번호(또는 숫자문자열) 배열.
 * 1~7개 · 0~6 정수 · 중복 없음. 월 시작 오름차순으로 정렬해 돌려준다(일요일=0은 끝으로).
 * @param {*} input
 * @returns {number[]|null}
 */
function normalizePublishWeekdays(input) {
  if (!Array.isArray(input) || input.length < 1 || input.length > DAYS_PER_WEEK) return null;
  const out = [];
  const seen = new Set();
  for (const raw of input) {
    let d;
    if (typeof raw === 'number') d = raw;
    else if (typeof raw === 'string' && raw.trim() !== '') d = Number(raw.trim());
    else return null;
    if (!Number.isInteger(d) || d < 0 || d > 6) return null;
    if (seen.has(d)) return null;                        // 중복
    seen.add(d);
    out.push(d);
  }
  out.sort((a, b) => mondayOffset(a) - mondayOffset(b)); // 월 시작 순서
  return out;
}

/**
 * 브랜드 직접지정 발행요일 소프트 검증 — 폼/라우트 경계용.
 * @param {*} input
 * @returns {{ok:true, value:number[]}|{ok:false, error:string}}
 */
function validatePublishWeekdays(input) {
  const value = normalizePublishWeekdays(input);
  if (value === null) return { ok: false, error: WEEKDAYS_ERROR };
  return { ok: true, value };
}

/**
 * 브랜드 직접지정 발행시간 정규화 — 'HH:MM'(24시간). 시는 1자리 허용, 0 패딩해 돌려준다.
 * @param {*} input
 * @returns {string|null} 'HH:MM' | null
 */
function normalizePublishTime(input) {
  if (typeof input !== 'string') return null;
  const m = input.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (hour > 23 || minute > 59) return null;
  return `${String(hour).padStart(2, '0')}:${m[2]}`;
}

/**
 * 브랜드 직접지정 발행시간 소프트 검증 — 폼/라우트 경계용.
 * @param {*} input
 * @returns {{ok:true, value:string}|{ok:false, error:string}}
 */
function validatePublishTime(input) {
  const value = normalizePublishTime(input);
  if (value === null) return { ok: false, error: TIME_ERROR };
  return { ok: true, value };
}

/**
 * 주 발행목표 N → 파이프라인 파라미터 프리셋(동결된 새 객체).
 * @param {number|string} input 1~7
 * @returns {{weekly_target:number, theme_count:number, select_count:number, publish_weekdays:number[]}}
 * @throws {RangeError} N 이 1~7 정수가 아닐 때
 */
function presetFor(input) {
  const weeklyTarget = requireWeeklyTarget(input);
  return Object.freeze({
    weekly_target: weeklyTarget,
    theme_count: weeklyTarget * THEMES_PER_SLOT,
    select_count: weeklyTarget,
    publish_weekdays: Object.freeze(spreadWeekdays(weeklyTarget)),
  });
}

/**
 * 주 목표 → 월 목표 파생(하위호환용). 월 목표를 받는 옛 경로에 넘길 때만 쓴다.
 * @param {number|string} input 1~7
 * @returns {number} N*4
 * @throws {RangeError} N 이 1~7 정수가 아닐 때
 */
function weeklyToMonthly(input) {
  return requireWeeklyTarget(input) * WEEKS_PER_MONTH;
}

/**
 * blogGoal(주간 발행목표) → 그 브랜드의 K(theme_count). 후속 파이프라인(제안·
 * theme-candidate-proposals)이 "이 브랜드는 테마 몇 개?"를 물을 때의 단일 진입점 — 산식(N×3)을 두 번
 * 쓰지 않게 한다(카드: K 재정의 금지·프리셋 단일소스). weekly_target 이 유효하면 presetFor
 * 로 파생하고, 없으면(무목표 브랜드) 주1회 프리셋(=3)으로 **fail-safe** 한다 — 목표 미설정 브랜드는
 * 기존 3안 1택 그대로다(무회귀). 소프트 검증을 쓰므로 blogGoal 이 null·비객체여도 던지지 않는다.
 * @param {object|*} blogGoal  { weekly_target } 를 가진 객체(아니어도 안전)
 * @returns {number} K ≥ 3
 */
function themeCountForGoal(blogGoal) {
  const raw = (blogGoal && typeof blogGoal === 'object') ? blogGoal.weekly_target : undefined;
  const checked = validateWeeklyTarget(raw);
  return checked.ok ? presetFor(checked.value).theme_count : presetFor(1).theme_count;
}

module.exports = {
  MIN_WEEKLY_TARGET,
  MAX_WEEKLY_TARGET,
  THEMES_PER_SLOT,
  WEEKS_PER_MONTH,
  validateWeeklyTarget,
  presetFor,
  weeklyToMonthly,
  // 브랜드 직접지정(요일·시간) 소프트 검증
  validatePublishWeekdays,
  validatePublishTime,
  themeCountForGoal, // blogGoal → K(무목표=3)
};
