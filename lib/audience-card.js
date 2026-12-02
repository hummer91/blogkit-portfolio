/**
 * Audience Card — 오디언스 카드 스키마 단일소스
 *
 * "누가 읽는 글인가"를 데이터로 못 박기 위한 카드 스키마. 지금 blog_goals 의 목표는
 * topic_category + target_keywords + weekly_target 뿐이라 독자가 어디에도 없다
 * (글감 스카우트가 시킨 대로 했는데도 빗나가는 원인). 오디언스를 카드 1장 = 1오디언스로
 * 정형화하고, 그 형식·검증·정규화를 이 파일 하나로 모은다.
 *
 * 이 모듈은 순수 함수만 담는다 — DB·HTTP·파일 접근 0, require 0.
 * blog_goals 배선(형제 태스크)과 브랜드 목표 화면(형제 태스크)이 이 파일을 정본으로 미러한다.
 *
 * 카드 1장 = 6필드:
 *   - definition    : string   한 줄 정의 — 필수(트림 후 1자 이상)
 *   - pain          : string   통증       — 필수(트림 후 1자 이상)
 *   - words_use     : string[] 쓸 말      — 선택, 기본 []
 *   - words_avoid   : string[] 쓰지 말 말 — 선택, 기본 []
 *   - examples      : string[] 예시       — 선택, 기본 []
 *   - is_query_type : boolean  쿼리형 여부 — 필수. 기본값을 추측하지 않는다(누락 = 거부).
 *                              폼에서 오는 문자열 "true"/"false" 는 수용한다.
 *
 * audiences = 위 카드의 배열. 1장 이상이어야 한다(0장·미입력 = 거부).
 * 3장을 강제하지는 않는다 — 몇 장이 적정인지는 이 lib 이 정할 문제가 아니다.
 *
 * 에러 모양(형제 태스크가 이 키로 화면 에러를 붙인다 — 바꾸지 말 것):
 *   errors.audiences      : 문자열 — 배열 자체의 문제(0장·배열 아님 등)
 *   errors.audience_cards : 배열   — [{ index, fields: { definition: 메시지, ... } }]
 *                                    문제 없는 카드는 항목 자체를 넣지 않는다.
 * 반환은 { valid, errors, normalized } — lib/blog-goal-intake.js 의 validateBlogGoal 관례와 동일.
 * normalized.audiences 는 입력 카드 수만큼 항상 채운다(길이·순서 보존) — 화면이 에러와 함께
 * 사용자 입력을 그대로 되그릴 수 있어야 하고, errors.audience_cards[].index 가 그 배열의
 * 자리와 1:1 로 맞아야 하기 때문이다. 값이 없어 못 정한 is_query_type 은 null 로 남긴다.
 */

'use strict';

// ============================================
// 스키마 상수
// ============================================

// 카드가 보존하는 6필드 — 이 목록 밖의 키는 정규화에서 버린다(스키마 단일소스).
const AUDIENCE_CARD_FIELDS = Object.freeze([
  'definition', 'pain', 'words_use', 'words_avoid', 'examples', 'is_query_type',
]);

// 배열로 정규화하는 3필드 (배열 또는 콤마구분 문자열 수용)
const AUDIENCE_LIST_FIELDS = Object.freeze(['words_use', 'words_avoid', 'examples']);

// 화면이 그대로 노출하는 문구 — 형제 태스크가 사본을 만들지 않도록 여기서 내보낸다.
const AUDIENCE_MESSAGES = Object.freeze({
  audiences_required: '오디언스를 1장 이상 입력해주세요.',
  audiences_not_array: '오디언스는 카드 목록(배열)이어야 합니다.',
  definition: '오디언스 한 줄 정의를 입력해주세요.',
  pain: '이 오디언스가 겪는 통증을 입력해주세요.',
  is_query_type: '쿼리형 여부를 선택해주세요(예/아니오).',
});

// ============================================
// 입력 정규화 헬퍼
// ============================================

// 배열 또는 콤마구분 문자열 → 트림·빈값 제거된 문자열 배열
// (lib/blog-goal-intake.js 의 toStringList 와 같은 모양 — 그 파일은 이 태스크에서 건드리지 않는다)
function toStringList(value) {
  let arr;
  if (Array.isArray(value)) {
    arr = value;
  } else if (typeof value === 'string') {
    arr = value.split(',');
  } else if (value == null) {
    arr = [];
  } else {
    arr = [value];
  }
  return arr.map((v) => String(v).trim()).filter((v) => v.length > 0);
}

// 문자열 필드 → 트림된 문자열. 문자열이 아니면 빈 문자열(= 미입력 취급).
function toTrimmed(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * 쿼리형 여부 정규화 — boolean 과 문자열 "true"/"false"(공백·대소문자 관용)만 수용한다.
 * 그 밖의 값(1/0·'yes'·'on'·null·미입력)은 추측하지 않고 null 을 돌려 거부로 이어진다.
 * @param {*} value
 * @returns {boolean|null}
 */
function toQueryType(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const s = value.trim().toLowerCase();
    if (s === 'true') return true;
    if (s === 'false') return false;
  }
  return null;
}

// ============================================
// 카드 1장 검증·정규화
// ============================================

/**
 * 오디언스 카드 1장을 검증·정규화한다.
 * @param {object} card
 * @returns {{ fields: object, normalized: object }} fields = 필드별 에러 메시지(문제 없으면 빈 객체),
 *                                                   normalized = 6필드 카드(못 정한 is_query_type 은 null)
 */
function validateAudienceCard(card) {
  // 객체가 아니면(문자열·null 등) 빈 카드로 보고 필수 3필드를 모두 문제로 잡는다.
  const src = card && typeof card === 'object' && !Array.isArray(card) ? card : {};
  const fields = {};

  const definition = toTrimmed(src.definition);
  if (!definition) fields.definition = AUDIENCE_MESSAGES.definition;

  const pain = toTrimmed(src.pain);
  if (!pain) fields.pain = AUDIENCE_MESSAGES.pain;

  const isQueryType = toQueryType(src.is_query_type);
  if (isQueryType === null) fields.is_query_type = AUDIENCE_MESSAGES.is_query_type;

  const normalized = { definition, pain, is_query_type: isQueryType };
  for (const key of AUDIENCE_LIST_FIELDS) normalized[key] = toStringList(src[key]);

  return { fields, normalized };
}

// ============================================
// 진입점
// ============================================

/**
 * 오디언스 카드 배열 검증·정규화 (형제 태스크가 부르는 고정 진입점).
 * @param {Array<object>} list - 카드 배열
 * @returns {{ valid: boolean, errors: object, normalized: { audiences: object[] } }}
 */
function validateAudiences(list) {
  const errors = {};

  if (!Array.isArray(list)) {
    errors.audiences = list == null
      ? AUDIENCE_MESSAGES.audiences_required
      : AUDIENCE_MESSAGES.audiences_not_array;
    return { valid: false, errors, normalized: { audiences: [] } };
  }
  if (list.length === 0) {
    errors.audiences = AUDIENCE_MESSAGES.audiences_required;
    return { valid: false, errors, normalized: { audiences: [] } };
  }

  const audiences = [];
  const cardErrors = [];
  list.forEach((card, index) => {
    const { fields, normalized } = validateAudienceCard(card);
    audiences.push(normalized);
    // 문제 없는 카드는 항목 자체를 넣지 않는다 — 화면이 길이로 "문제 있는 카드 수"를 센다.
    if (Object.keys(fields).length > 0) cardErrors.push({ index, fields });
  });

  if (cardErrors.length > 0) errors.audience_cards = cardErrors;

  return { valid: Object.keys(errors).length === 0, errors, normalized: { audiences } };
}

module.exports = {
  // 스키마 상수
  AUDIENCE_CARD_FIELDS,
  AUDIENCE_LIST_FIELDS,
  AUDIENCE_MESSAGES,

  // 정규화 헬퍼
  toStringList,
  toQueryType,

  // 검증
  validateAudienceCard,
  validateAudiences,
};
