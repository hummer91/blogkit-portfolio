/**
 * Blog Input Spec — 글쓰기 인풋 표준 스키마 + 검증
 *
 * 블로그운영 체인의 T5(글쓰기 입력 계약). "가이드에 맞춰 글을 쓸 때 받을
 * 인풋"의 단일 표준 스키마를 정의·검증한다. 기존에는 톤(brand-tone-fix/
 * generate-tone-guide)과 가드레일(BP-07)이 분리돼 글 생성의 단일 입력 계약이
 * 없었다 — 이 모듈이 그 계약을 한곳에 모은다.
 *
 * 검증된 인풋은 lib/blog-prompt-builder.js 가 브랜드톤·가드레일·SEO 와 합성해
 * 글쓰기 시스템 프롬프트로 만든다(T6 가 소비).
 *
 * 필드 (단일 폼/호출 1회, LLM 호출 없음):
 *   keyword                 키워드                  필수  문자열
 *   search_intent           검색의도                필수  문자열
 *   content_type            글유형                  필수  enum(정보/후기/비교/스토리)
 *   target_length           목표 길이(글자)         필수  양의 정수
 *   required_headings       필수 소제목             선택  문자열 배열/콤마
 *   forbidden_words         금칙어                  선택  문자열 배열/콤마
 *   image_slots             이미지 슬롯 수          선택  0 이상 정수 (기본 0)
 *   cta_tone                CTA 톤                  선택  enum (기본 null)
 *   first_person_experience 1인칭 경험 요소(DIA)    선택  문자열 배열/콤마
 */

'use strict';

// ============================================
// enum 상수
// ============================================
// 글유형 — 검색의도/SEO 전개가 갈리는 4종(정보·후기·비교·스토리)
const CONTENT_TYPES = Object.freeze(['정보', '후기', '비교', '스토리']);

// CTA 톤 — 브랜드 포지셔닝(가드레일: 영업형 어휘 지양)에 맞춘 4종
const CTA_TONES = Object.freeze(['부드러운 제안', '정보 중심', '공감형', '직접 행동유도']);

// 스키마 기술(문서·T6 소비용). name/type/required + enum/default 메타.
const INPUT_SCHEMA = Object.freeze([
  Object.freeze({ name: 'keyword', label: '키워드', type: 'string', required: true }),
  Object.freeze({ name: 'search_intent', label: '검색의도', type: 'string', required: true }),
  Object.freeze({ name: 'content_type', label: '글유형', type: 'enum', required: true, values: CONTENT_TYPES }),
  Object.freeze({ name: 'target_length', label: '목표 길이', type: 'integer', required: true, min: 1 }),
  Object.freeze({ name: 'required_headings', label: '필수 소제목', type: 'string[]', required: false, default: [] }),
  Object.freeze({ name: 'forbidden_words', label: '금칙어', type: 'string[]', required: false, default: [] }),
  Object.freeze({ name: 'image_slots', label: '이미지 슬롯', type: 'integer', required: false, min: 0, default: 0 }),
  Object.freeze({ name: 'cta_tone', label: 'CTA 톤', type: 'enum', required: false, values: CTA_TONES, default: null }),
  Object.freeze({ name: 'first_person_experience', label: '1인칭 경험 요소', type: 'string[]', required: false, default: [] }),
]);

// ============================================
// 정규화 헬퍼
// ============================================
// 배열 또는 콤마구분 문자열 → 트림·빈값 제거된 문자열 배열
function toStringList(value) {
  let arr;
  if (Array.isArray(value)) arr = value;
  else if (typeof value === 'string') arr = value.split(',');
  else if (value == null) arr = [];
  else arr = [value];
  return arr.map((v) => String(v).trim()).filter((v) => v.length > 0);
}

// 정수 파싱(숫자 또는 숫자 문자열). 정수 아니면 NaN.
function toInt(value) {
  if (typeof value === 'number') return Number.isInteger(value) ? value : NaN;
  if (typeof value === 'string') {
    const s = value.trim();
    if (s === '') return NaN;
    const n = Number(s);
    return Number.isInteger(n) ? n : NaN;
  }
  return NaN;
}

// ============================================
// 검증
// ============================================
/**
 * 글쓰기 인풋 검증·정규화
 * @param {object} input
 * @returns {{ valid: boolean, errors: object, normalized: object }}
 */
function validateBlogInput(input = {}) {
  const errors = {};
  const normalized = {};

  // 1) keyword — 필수, 비어있지 않은 문자열
  const keyword = typeof input.keyword === 'string' ? input.keyword.trim() : '';
  if (!keyword) errors.keyword = '키워드를 입력해주세요.';
  else normalized.keyword = keyword;

  // 2) search_intent — 필수
  const intent = typeof input.search_intent === 'string' ? input.search_intent.trim() : '';
  if (!intent) errors.search_intent = '검색의도를 입력해주세요.';
  else normalized.search_intent = intent;

  // 3) content_type — 필수, enum
  const ctype = typeof input.content_type === 'string' ? input.content_type.trim() : '';
  if (!ctype) errors.content_type = '글유형을 선택해주세요.';
  else if (!CONTENT_TYPES.includes(ctype)) errors.content_type = `글유형은 ${CONTENT_TYPES.join('/')} 중 하나여야 합니다.`;
  else normalized.content_type = ctype;

  // 4) target_length — 필수, 양의 정수
  const len = toInt(input.target_length);
  if (Number.isNaN(len) || len < 1) errors.target_length = '목표 길이는 1 이상의 정수여야 합니다.';
  else normalized.target_length = len;

  // 5) required_headings — 선택, 배열/콤마
  normalized.required_headings = toStringList(input.required_headings);

  // 6) forbidden_words — 선택, 배열/콤마
  normalized.forbidden_words = toStringList(input.forbidden_words);

  // 7) image_slots — 선택, 0 이상 정수 (기본 0)
  if (input.image_slots == null || input.image_slots === '') {
    normalized.image_slots = 0;
  } else {
    const slots = toInt(input.image_slots);
    if (Number.isNaN(slots) || slots < 0) errors.image_slots = '이미지 슬롯 수는 0 이상의 정수여야 합니다.';
    else normalized.image_slots = slots;
  }

  // 8) cta_tone — 선택, enum (기본 null)
  const cta = typeof input.cta_tone === 'string' ? input.cta_tone.trim() : '';
  if (!cta) {
    normalized.cta_tone = null;
  } else if (!CTA_TONES.includes(cta)) {
    errors.cta_tone = `CTA 톤은 ${CTA_TONES.join('/')} 중 하나여야 합니다.`;
  } else {
    normalized.cta_tone = cta;
  }

  // 9) first_person_experience — 선택, 배열/콤마 (DIA 신호)
  normalized.first_person_experience = toStringList(input.first_person_experience);

  return { valid: Object.keys(errors).length === 0, errors, normalized };
}

module.exports = {
  // 상수
  CONTENT_TYPES,
  CTA_TONES,
  INPUT_SCHEMA,
  // 헬퍼(빌더·테스트 재사용)
  toStringList,
  toInt,
  // 검증
  validateBlogInput,
};
