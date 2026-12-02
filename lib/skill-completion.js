'use strict';

// Pure persisted status vocabulary shared by artifact stamps. No service effects.
const JOB_STATUSES = Object.freeze({
  succeeded: Object.freeze({ label: '성공' }),
  blocked: Object.freeze({ label: '차단' }),
  reclaimed: Object.freeze({ label: '회수' }),
  'stale-failed': Object.freeze({ label: '유실' }),
});
function normalizeJobStatus(status) {
  const value = String(status == null ? '' : status).trim().toLowerCase().replace(/[\s_]+/g, '-');
  return Object.prototype.hasOwnProperty.call(JOB_STATUSES, value) ? value : null;
}
module.exports = { JOB_STATUSES, normalizeJobStatus };
