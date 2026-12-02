'use strict';

const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const stamps = require('../../lib/step-stamp');
const completion = require('../../lib/skill-completion');

describe('file workspace stamp contract', () => {
  test('stamps and verifies an output beside its atomic sidecar', (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'blogkit-stamp-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const artifact = path.join(root, '2026-W37', 'demo-topic', '04.write', 'demo-topic_v09.1_33_polish.md');
    fs.mkdirSync(path.dirname(artifact), { recursive: true });
    fs.writeFileSync(artifact, '본문\n');

    const marked = stamps.stamp({ filePath: artifact, step: 'BE-33', now: () => new Date('2026-09-09T00:00:00.000Z') });
    const verified = stamps.verify({ filePath: artifact, step: 'BE-33' });

    assert.equal(marked.status, 'succeeded');
    assert.equal(verified.status, 'succeeded');
    assert.equal(verified.marker.step, 'BE-33');
    assert.equal(path.basename(verified.markerPath), `${path.basename(artifact)}${stamps.STAMP_SUFFIX}`);
  });

  test('tampering or a missing artifact is blocked, while an unmarked legacy file remains explicit', (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'blogkit-stamp-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const artifact = path.join(root, 'output.md');
    fs.writeFileSync(artifact, 'original');
    stamps.stamp({ filePath: artifact, step: 'BE-31' });
    fs.writeFileSync(artifact, 'tampered');
    assert.equal(stamps.verify({ filePath: artifact, step: 'BE-31' }).status, 'blocked');
    fs.rmSync(artifact);
    assert.equal(stamps.verify({ filePath: artifact, step: 'BE-31' }).status, 'blocked');

    const legacy = path.join(root, 'legacy.md');
    fs.writeFileSync(legacy, 'old output');
    const result = stamps.verify({ filePath: legacy, step: 'BE-31' });
    assert.equal(result.status, null);
    assert.equal(result.legacyPresence, true);
  });

  test('step stamp consumes the shared job status vocabulary', () => {
    assert.equal(stamps.SUCCEEDED_STATUS, completion.normalizeJobStatus('succeeded'));
    assert.equal(stamps.BLOCKED_STATUS, completion.normalizeJobStatus('blocked'));
    assert.equal(completion.normalizeJobStatus('not-a-status'), null);
  });
});
