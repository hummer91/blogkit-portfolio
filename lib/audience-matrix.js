/**
 * Audience Matrix — 오디언스 매트릭스 "칸" 스키마 단일소스
 *
 * 후보 글감에 "어느 오디언스용인지 · 어느 칸인지"를 달기 위한 칸 스키마. 이
 * lib/audience-card.js 에 오디언스 카드 6필드를 못 박았고, 그 위에 F5 가 필요한 것이
 * 칸이다 — 칸마다 상태(미사용/작성/발행/부적합+사유)를 갖고 있어야 부적합 칸을
 * 후보에서 뺄 수 있다.
 *
 * 축 결정:
 *   칸 = 오디언스(카드 index) × 유형(쿼리형 query | 각도형 angle)
 *
 * 근거는 실측이다 — 같은 브랜드에서 "소상공인 블로그 마케팅"은 온토픽 7/10 인데
 * "소상공인 블로그 운영 방법"은 지원금 글만 나왔다. 즉 오디언스가 쿼리에 안 붙는
 * 조합이 있고, 그게 곧 (그 오디언스 × 쿼리형) 칸이 부적합이라는 뜻이다.
 *
 * ⚠ 두 축을 섞지 말 것:
 *   - 오디언스 카드의 is_query_type : 그 독자가 "검색해서" 오는가
 *   - 칸의 유형 query               : 이 글감이 "쿼리를" 노렸는가
 *   검색 안 하는 독자에게 쿼리형 글감을 미는 조합이 바로 부적합 후보다. 이 lib 은
 *   is_query_type 을 보고 칸의 유형을 추측하지 않는다 — 부적합 판단은 상태(unfit)가
 *   기록으로 남기는 것이지 여기서 지어낼 값이 아니다.
 *
 * 이 모듈은 순수 함수만 담는다 — DB·HTTP·파일 접근 0, 다른 모듈 참조 0.
 * DB 배선·목표 화면·글감 프롬프트(형제 태스크)가 이 파일을 정본으로 미러한다.
 *
 * 상태 그릇(states) = 칸 키를 열쇠로 쓰는 객체:
 *   { "1:query": { state: 'unfit', reason: '검색으로 오지 않는 독자' }, "0:angle": 'writing' }
 *   값은 { state, reason } 객체 또는 상태 문자열(사유 없는 상태의 짧은 표기) 둘 다 수용하고,
 *   정규화는 언제나 { state, reason } 로 통일한다. 배열이 아니라 객체인 이유는 같은 칸이
 *   두 번 들어오는 일이 구조적으로 불가능해야 하기 때문이다.
 *
 * 에러 모양(형제 태스크가 이 키로 화면 에러를 붙인다 — 바꾸지 말 것):
 *   errors.cell_states : 문자열 — 그릇 자체의 문제(객체가 아님 등)
 *   errors.cells       : 배열   — [{ key, message }]. 문제 없는 칸은 항목 자체를 넣지 않는다.
 * 반환은 { valid, errors, normalized } — validateAudiences 관례와 동일.
 */

'use strict';

// ============================================
// 축 상수 (단일소스)
// ============================================

// 유형 목록 — 축이 나중에 바뀌어도(예: 각도형을 여러 각도로 세분) 이 배열만 바뀐다.
const MATRIX_TYPES = Object.freeze(['query', 'angle']);

// 칸 상태 4종. 이 목록 밖의 값은 거부한다(정규화에서 지어내지 않는다).
const CELL_STATES = Object.freeze(['unused', 'writing', 'published', 'unfit']);

// 상태 없는 칸의 기본값 — 빈 칸도 "미사용"이라는 상태를 갖는다.
const DEFAULT_CELL_STATE = 'unused';

// 사유가 반드시 있어야 하는 상태. 사유 없는 부적합은 다음 사람이 되살릴 수 없다(fail-closed).
const UNFIT_STATE = 'unfit';

// 칸 키 표기 — `${오디언스 index}:${유형}` (예: '1:query')
const CELL_KEY_SEPARATOR = ':';

// 화면·프롬프트가 한글 사본을 만들지 않도록 여기서 내보낸다(AUDIENCE_MESSAGES 선례).
const CELL_STATE_LABELS = Object.freeze({
  unused: '미사용',
  writing: '작성',
  published: '발행',
  unfit: '부적합',
});

const MATRIX_TYPE_LABELS = Object.freeze({
  query: '쿼리형',
  angle: '각도형',
});

const MATRIX_MESSAGES = Object.freeze({
  cell_states_not_object: '칸 상태는 칸 키를 열쇠로 쓰는 객체여야 합니다.',
  unknown_key: '알 수 없는 칸입니다(오디언스 번호 × 유형 형식이 아닙니다).',
  unknown_state: '알 수 없는 칸 상태입니다(미사용·작성·발행·부적합 중 하나여야 합니다).',
  unfit_reason_required: '부적합으로 표시하려면 사유를 입력해주세요.',
  invalid_entry: '칸 상태 값의 모양이 올바르지 않습니다.',
});

// ============================================
// 입력 정규화 헬퍼
// ============================================

// 평범한 객체인가(배열·null 제외) — 그릇과 칸 값 모두 이 기준을 쓴다.
function isPlainObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

// 오디언스 index 정규화 — 0 이상 정수만. 폼에서 오는 정수 문자열('3')도 수용한다.
// 그 밖의 값(음수·소수·공백 섞인 문자열·null)은 추측하지 않고 null 로 거부한다.
function toAudienceIndex(value) {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value >= 0 ? value : null;
  }
  if (typeof value === 'string' && /^\d+$/.test(value)) {
    return Number(value);
  }
  return null;
}

function toTrimmed(value) {
  return typeof value === 'string' ? value.trim() : '';
}

// 칸 값({ state, reason } 또는 상태 문자열) → { state, reason } 또는 null(모양이 이상함)
function readCellEntry(entry) {
  if (typeof entry === 'string') {
    return { state: entry.trim(), reason: '' };
  }
  if (isPlainObject(entry)) {
    return { state: toTrimmed(entry.state), reason: toTrimmed(entry.reason) };
  }
  return null;
}

// ============================================
// 칸 키 — 생성·역파싱 (결정적·왕복 가능)
// ============================================

/**
 * 칸 키를 만든다.
 * @param {number|string} audienceIndex - 오디언스 카드 배열의 자리(0 이상 정수)
 * @param {string} type - MATRIX_TYPES 중 하나
 * @returns {string|null} '1:query' 모양의 키. 모양이 안 맞으면 null(키를 지어내지 않는다).
 */
function cellKey(audienceIndex, type) {
  const index = toAudienceIndex(audienceIndex);
  if (index === null) return null;
  if (typeof type !== 'string' || !MATRIX_TYPES.includes(type)) return null;
  return `${index}${CELL_KEY_SEPARATOR}${type}`;
}

/**
 * 칸 키를 되돌린다(cellKey 의 역).
 * @param {string} key
 * @returns {{ audienceIndex: number, type: string }|null} 모양이 깨졌으면 null
 */
function parseCellKey(key) {
  if (typeof key !== 'string') return null;
  const parts = key.split(CELL_KEY_SEPARATOR);
  if (parts.length !== 2) return null;
  const index = toAudienceIndex(parts[0]);
  if (index === null) return null;
  if (!MATRIX_TYPES.includes(parts[1])) return null;
  return { audienceIndex: index, type: parts[1] };
}

// ============================================
// 검증·정규화
// ============================================

/**
 * 칸 상태 그릇을 검증·정규화한다 (저장 전 진입점).
 *
 * 거부(valid=false):
 *   - 그릇이 객체가 아님                → errors.cell_states
 *   - 모양이 깨진 칸 키                 → errors.cells (부르는 쪽 버그)
 *   - CELL_STATES 밖 상태값             → errors.cells
 *   - 사유 없는 unfit                   → errors.cells (fail-closed)
 * 조용히 버림(valid 는 그대로):
 *   - 오디언스 장수를 벗어난 index 의 칸 — 카드를 지웠다고 저장이 막히면 빠져나갈 길이 없다.
 *     정규화 결과에는 남지 않으므로 유령 칸은 생기지 않는다.
 *
 * @param {object} states - 칸 키 → { state, reason } | 상태 문자열
 * @param {Array<object>} [audiences] - 오디언스 카드 배열. 주면 index 범위까지 본다.
 * @returns {{ valid: boolean, errors: object, normalized: object }}
 */
function validateCellStates(states, audiences) {
  const errors = {};
  const normalized = {};

  // 미입력 = 칸 전량이 미사용이라는 뜻. 문제가 아니다.
  if (states == null) return { valid: true, errors, normalized };

  if (!isPlainObject(states)) {
    errors.cell_states = MATRIX_MESSAGES.cell_states_not_object;
    return { valid: false, errors, normalized };
  }

  // 오디언스 목록을 안 주면 index 범위는 보지 않는다(상태만 본다).
  const audienceCount = Array.isArray(audiences) ? audiences.length : null;
  const cellErrors = [];

  for (const key of Object.keys(states)) {
    const parsed = parseCellKey(key);
    if (!parsed) {
      cellErrors.push({ key, message: MATRIX_MESSAGES.unknown_key });
      continue;
    }
    // 유령 칸 — 지워진 오디언스의 자리는 조용히 버린다.
    if (audienceCount !== null && parsed.audienceIndex >= audienceCount) continue;

    const entry = readCellEntry(states[key]);
    if (!entry) {
      cellErrors.push({ key, message: MATRIX_MESSAGES.invalid_entry });
      continue;
    }
    if (!CELL_STATES.includes(entry.state)) {
      cellErrors.push({ key, message: MATRIX_MESSAGES.unknown_state });
      continue;
    }
    if (entry.state === UNFIT_STATE && !entry.reason) {
      cellErrors.push({ key, message: MATRIX_MESSAGES.unfit_reason_required });
      continue;
    }
    normalized[key] = { state: entry.state, reason: entry.reason };
  }

  // 문제 없는 칸은 항목 자체를 넣지 않는다 — 화면이 길이로 "문제 있는 칸 수"를 센다.
  if (cellErrors.length > 0) errors.cells = cellErrors;

  return { valid: Object.keys(errors).length === 0, errors, normalized };
}

// ============================================
// 칸 전량
// ============================================

/**
 * 오디언스 카드 배열 × 유형 → 칸 전량. 상태가 없는 칸은 unused 로 채운다.
 * 오디언스 0장이면 칸 0개 — 빈 껍데기를 지어내지 않는다.
 *
 * 순서는 결정적이다: 오디언스 순 → MATRIX_TYPES 순.
 * 상태가 이상한 칸(알 수 없는 상태·사유 없는 부적합)은 붙이지 않고 unused 로 남긴다 —
 * 그런 입력은 validateCellStates 가 저장 단계에서 거부할 몫이다.
 *
 * @param {Array<object>} audiences - 오디언스 카드 배열(스키마)
 * @param {object} [states] - 칸 상태 그릇
 * @returns {Array<object>} [{ key, audienceIndex, type, typeLabel, state, stateLabel, reason, audience }]
 */
function buildMatrix(audiences, states) {
  if (!Array.isArray(audiences) || audiences.length === 0) return [];

  const { normalized } = validateCellStates(states, audiences);
  const cells = [];

  audiences.forEach((audience, audienceIndex) => {
    for (const type of MATRIX_TYPES) {
      const key = cellKey(audienceIndex, type);
      const entry = normalized[key] || { state: DEFAULT_CELL_STATE, reason: '' };
      cells.push({
        key,
        audienceIndex,
        type,
        typeLabel: MATRIX_TYPE_LABELS[type],
        state: entry.state,
        stateLabel: CELL_STATE_LABELS[entry.state],
        reason: entry.reason,
        audience,
      });
    }
  });

  return cells;
}

// ============================================
// 부적합 칸 제외 필터의 진입점
// ============================================

/**
 * 이 칸이 부적합인가 — buildMatrix 의 칸·정규화된 상태 객체·상태 문자열 모두 받는다.
 * @param {object|string} cell
 * @returns {boolean}
 */
function isUnfit(cell) {
  if (typeof cell === 'string') return cell.trim() === UNFIT_STATE;
  if (isPlainObject(cell)) return toTrimmed(cell.state) === UNFIT_STATE;
  return false;
}

/**
 * 부적합 칸의 키 목록 — 후보에서 뺄 칸을 고르는 진입점.
 * 순서는 결정적이다(오디언스 index 순 → MATRIX_TYPES 순). 모양이 깨진 키는 조용히 뺀다.
 *
 * 사유가 비어 있어도 부적합으로 센다 — 저장은 validateCellStates 가 막지만, 이미 들어있는
 * 데이터를 만나면 후보를 빼는 쪽(보수적)이 안전하다.
 *
 * @param {object} states - 칸 상태 그릇
 * @returns {string[]}
 */
function unfitCellKeys(states) {
  if (!isPlainObject(states)) return [];

  const found = [];
  for (const key of Object.keys(states)) {
    const parsed = parseCellKey(key);
    if (!parsed) continue;
    if (!isUnfit(states[key])) continue;
    found.push({ key, audienceIndex: parsed.audienceIndex, typeOrder: MATRIX_TYPES.indexOf(parsed.type) });
  }

  found.sort((a, b) => (a.audienceIndex - b.audienceIndex) || (a.typeOrder - b.typeOrder));
  return found.map((item) => item.key);
}

module.exports = {
  // 축 상수
  MATRIX_TYPES,
  CELL_STATES,
  DEFAULT_CELL_STATE,
  CELL_KEY_SEPARATOR,

  // 라벨·문구
  CELL_STATE_LABELS,
  MATRIX_TYPE_LABELS,
  MATRIX_MESSAGES,

  // 칸 키
  cellKey,
  parseCellKey,

  // 칸 전량·검증
  buildMatrix,
  validateCellStates,

  // 부적합 필터
  isUnfit,
  unfitCellKeys,
};
