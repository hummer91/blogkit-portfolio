'use strict';

/**
 * 단계 산출 완료 도장(/X-02a)
 *
 * 파일이 있다는 사실만으로 다음 단계에 진입하면, 쓰다 만 산출을 정본으로
 * 오인한다. 이 모듈은 산출 파일 옆에 JSON 사이드카를 남기고, 다음 재개 때
 * 사이드카의 바이트 수·SHA-256·단계명과 현재 파일을 다시 대조한다.
 *
 * 설계 결정
 *   - 마커는 파일 내부 종료 문자열이 아니라 `<산출파일>.stamp.json` 사이드카다.
 *     본문 형식·하류 소비자를 오염시키지 않고, 본문 쓰기와 도장 교체를 분리할 수
 *     있다. 도장은 임시 파일에 쓴 뒤 renameSync 하므로 부분 JSON이 정본이 되지 않는다.
 *   - 마커에는 상태축의 `succeeded`, 단계명, 바이트 수, SHA-256, ISO 시각을
 *     담는다. `blocked`·`partial` 같은 새 종국 상태는 만들지 않는다. 파일이 도장과
 *     어긋나면 `lib/skill-completion.js`의 같은 상태축에서 `blocked`를 돌려준다.
 *     산출이 없거나 도장 없는 구산출은 `status: null`과 사실 필드로 표현한다.
 *   - 하위호환은 보수적으로 점진 도입한다. 이 워크트리의 실제 `projects/`에는 주간
 *     파이프라인 산출물이 없었지만 테스트 fixture에는 도장 없는 기존 산출이 남아
 *     있었다. 따라서 파일만 있는 구산출을 곧바로 `blocked`로 바꾸지 않고
 *     `status: null`, `legacyPresence: true`로 보류하면서 기존 존재 판정을 유지한다.
 *     새로 쓰거나 다시 탄 단계는 stamp()를 남겨 이후부터 무결성 판정을 받는다.
 *
 * 외부 효과는 fsImpl로 주입할 수 있다. 기본값만 node:fs이고, 시계(now)도 주입할 수
 * 있어 테스트·호출자는 실제 디스크와 시간을 고정할 수 있다.
 */

const nodeFs = require('node:fs');
const crypto = require('node:crypto');
const {
  JOB_STATUSES,
  normalizeJobStatus,
} = require('./skill-completion');

const STAMP_SCHEMA_VERSION = 1;
const STAMP_SUFFIX = '.stamp.json';
const SUCCEEDED_STATUS = normalizeJobStatus('succeeded');
const BLOCKED_STATUS = normalizeJobStatus('blocked');
let temporaryFileSequence = 0;

if (!JOB_STATUSES || !JOB_STATUSES[SUCCEEDED_STATUS] || !JOB_STATUSES[BLOCKED_STATUS]) {
  throw new Error('JOB_STATUSES에 succeeded/blocked가 없어 단계 도장을 만들 수 없습니다');
}

function assertFilePath(filePath) {
  if (typeof filePath !== 'string' || filePath.trim() === '') {
    throw new TypeError('filePath는 비어 있지 않은 문자열이어야 합니다');
  }
  return filePath;
}

function assertStep(step) {
  if (typeof step !== 'string' || step.trim() === '') {
    throw new TypeError('step은 비어 있지 않은 문자열이어야 합니다');
  }
  return step.trim();
}

/** 산출 파일과 같은 디렉터리에 두는 사이드카 경로. */
function markerPathFor(filePath) {
  return `${assertFilePath(filePath)}${STAMP_SUFFIX}`;
}

function toBuffer(value) {
  if (Buffer.isBuffer(value)) return Buffer.from(value);
  return Buffer.from(value == null ? '' : value);
}

function digest(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function getNow(now) {
  const value = typeof now === 'function' ? now() : (now || new Date());
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) throw new TypeError('now가 유효한 시각을 만들지 못했습니다');
  return date;
}

function isMissing(error) {
  return Boolean(error && error.code === 'ENOENT');
}

function readMaybe(fsImpl, filePath) {
  try {
    return { exists: true, value: fsImpl.readFileSync(filePath), error: null };
  } catch (error) {
    if (isMissing(error)) return { exists: false, value: null, error: null };
    return { exists: false, value: null, error };
  }
}

function temporaryPathFor(markerPath, stampDate) {
  temporaryFileSequence += 1;
  return `${markerPath}.tmp-${process.pid}-${stampDate.getTime()}-${temporaryFileSequence}`;
}

/**
 * 현재 산출 파일의 무결성을 기록한다.
 *
 * @param {{filePath:string,step:string,fsImpl?:object,now?:Function|Date,markerPath?:string}} input
 * @returns {object} 기록한 마커(사이드카 경로는 markerPath 필드)
 */
function stamp({ filePath, step, fsImpl = nodeFs, now, markerPath } = {}) {
  const artifactPath = assertFilePath(filePath);
  const stage = assertStep(step);
  const sidecarPath = markerPath || markerPathFor(artifactPath);
  const stampDate = getNow(now);
  const content = toBuffer(fsImpl.readFileSync(artifactPath));
  const marker = {
    schemaVersion: STAMP_SCHEMA_VERSION,
    status: SUCCEEDED_STATUS,
    step: stage,
    bytes: content.length,
    sha256: digest(content),
    stampedAt: stampDate.toISOString(),
  };
  const temporaryPath = temporaryPathFor(sidecarPath, stampDate);

  try {
    fsImpl.writeFileSync(temporaryPath, `${JSON.stringify(marker, null, 2)}\n`, {
      encoding: 'utf8',
      flag: 'wx',
    });
    fsImpl.renameSync(temporaryPath, sidecarPath);
  } catch (error) {
    try {
      if (typeof fsImpl.unlinkSync === 'function') fsImpl.unlinkSync(temporaryPath);
    } catch (_) { /* 원래 기록 실패를 보존한다. */ }
    throw error;
  }

  return { ...marker, markerPath: sidecarPath };
}

function baseResult({ artifactPath, sidecarPath, artifact, marker }) {
  return {
    filePath: artifactPath,
    markerPath: sidecarPath,
    status: null,
    artifactExists: artifact.exists,
    markerExists: marker.exists,
    legacyPresence: false,
    reason: null,
    mismatches: [],
    marker: null,
    errorCode: (artifact.error || marker.error) && (artifact.error || marker.error).code,
  };
}

function blockedResult(result, reason, mismatches = []) {
  return {
    ...result,
    status: BLOCKED_STATUS,
    reason,
    mismatches,
  };
}

/**
 * 산출 파일과 사이드카를 대조한다.
 *
 * status는 상태축만 사용한다.
 *   - succeeded: 파일·마커가 있고 단계/크기/해시/시각이 모두 맞음
 *   - blocked: 마커만 있거나 파일이 마커와 어긋남(다음 단계 진입 금지)
 *   - null: 파일과 마커가 모두 없거나, 파일만 있는 구산출(하위호환 보류)
 *
 * @param {{filePath:string,step?:string,fsImpl?:object,markerPath?:string}} input
 * @returns {object} status와 파일/마커 존재 사실, 불일치 목록
 */
function verify({ filePath, step, fsImpl = nodeFs, markerPath } = {}) {
  const artifactPath = assertFilePath(filePath);
  const expectedStep = step == null ? null : assertStep(step);
  const sidecarPath = markerPath || markerPathFor(artifactPath);
  const artifact = readMaybe(fsImpl, artifactPath);
  const markerFile = readMaybe(fsImpl, sidecarPath);
  const result = baseResult({
    artifactPath,
    sidecarPath,
    artifact,
    marker: markerFile,
  });

  if (artifact.error) return blockedResult(result, 'artifact-read-error');
  if (markerFile.error) return blockedResult(result, 'marker-read-error');
  if (!artifact.exists && !markerFile.exists) {
    return { ...result, reason: 'missing' };
  }
  if (!artifact.exists && markerFile.exists) {
    return blockedResult(result, 'artifact-missing');
  }
  if (artifact.exists && !markerFile.exists) {
    return { ...result, legacyPresence: true, reason: 'unmarked' };
  }

  let marker;
  try {
    marker = JSON.parse(toBuffer(markerFile.value).toString('utf8'));
  } catch (_) {
    return blockedResult(result, 'invalid-marker', ['marker']);
  }
  if (!marker || typeof marker !== 'object' || Array.isArray(marker)) {
    return blockedResult(result, 'invalid-marker', ['marker']);
  }

  const content = toBuffer(artifact.value);
  const mismatches = [];
  if (marker.schemaVersion !== STAMP_SCHEMA_VERSION) mismatches.push('schemaVersion');
  if (normalizeJobStatus(marker.status) !== SUCCEEDED_STATUS) mismatches.push('status');
  if (typeof marker.step !== 'string' || marker.step.trim() === '') mismatches.push('step');
  else if (expectedStep !== null && marker.step !== expectedStep) mismatches.push('step');
  if (!Number.isInteger(marker.bytes) || marker.bytes !== content.length) mismatches.push('bytes');
  if (typeof marker.sha256 !== 'string' || marker.sha256 !== digest(content)) mismatches.push('sha256');
  if (typeof marker.stampedAt !== 'string' || !Number.isFinite(new Date(marker.stampedAt).getTime())) {
    mismatches.push('stampedAt');
  }

  const withMarker = { ...result, marker };
  if (mismatches.length) return blockedResult(withMarker, 'integrity-mismatch', mismatches);
  return { ...withMarker, status: SUCCEEDED_STATUS, reason: 'verified' };
}

module.exports = {
  STAMP_SCHEMA_VERSION,
  STAMP_SUFFIX,
  SUCCEEDED_STATUS,
  BLOCKED_STATUS,
  markerPathFor,
  stamp,
  verify,
};
