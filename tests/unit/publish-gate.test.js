'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { runPublishGate } = require('../../lib/blog-draft-generator');

const BRAND = {
  id: 52,
  name: 'Sample Bakery',
  industry: 'hospital',
  description: '브랜드 전략과 콘텐츠를 돕습니다.',
  target_audience: '작은 팀의 운영자',
  tone_keywords: '다정한, 명료한',
  risk_allowlist: '',
  persona: {
    business_type: '브랜드 컨설팅',
    personality: '다정하고 명료한',
    style: '실용적인 안내',
    customer_persona: '작은 팀의 운영자',
    differentiator: '현장에서 바로 쓰는 방법',
    relationship: '함께 해결하는 동료',
  },
};

function axisReply(axis, overrides = {}) {
  if (axis === 'brand_tone') return { score: 92, highlights: [], recommendations: [], ...overrides };
  return { verdict: 'pass', needs_review: false, reasons: [], fixes: [], ...overrides };
}

test('runPublishGate exposes the plain-input API', () => {
  assert.equal(typeof runPublishGate, 'function');
});

test('missing or blank tone guide is fail-closed before invoke', async () => {
  let calls = 0;
  const invoke = async () => { calls += 1; return '{}'; };

  for (const toneGuide of [undefined, null, '', '  \n\t']) {
    const result = await runPublishGate({ brand: BRAND, toneGuide, content: '안내문', invoke });
    assert.equal(result.passed, false);
    assert.equal(result.status, 'blocked');
    assert.equal(result.error.code, toneGuide == null ? 'missing' : 'empty');
  }
  assert.equal(calls, 0, '톤이 없으면 평가 호출을 시작하지 않아야 한다');
});

test('three axis outputs produce a publishable gate without DB input', async () => {
  const calls = [];
  const result = await runPublishGate({
    brand: BRAND,
    toneGuide: '# 톤 가이드\n다정하고 명료하게 씁니다.',
    content: '고객이 오늘 바로 적용할 수 있는 안내입니다.',
    invoke: async (prompt, meta) => {
      calls.push({ prompt, meta });
      return JSON.stringify(axisReply(meta.axis));
    },
  });

  assert.equal(result.passed, true);
  assert.equal(result.status, 'ready_for_publish');
  assert.deepEqual(result.failed_axes, []);
  assert.deepEqual(result.verdict.axes.map((axis) => axis.axis), [
    'brand_tone', 'social_risk', 'legal_risk',
  ]);
  assert.equal(calls.length, 3);
  assert.ok(calls.every(({ prompt }) => prompt.includes(BRAND.name)));
  assert.ok(calls.every(({ prompt }) => prompt.includes('고객이 오늘')));
  assert.ok(calls.every(({ prompt }) => prompt.includes('톤 가이드')));
});

test('an axis failure blocks publication and keeps remediation', async () => {
  const result = await runPublishGate({
    brand: BRAND,
    toneGuide: '짧고 명료하게 씁니다.',
    content: '본문',
    invoke: async (_prompt, meta) => meta.axis === 'social_risk'
      ? axisReply(meta.axis, {
        verdict: 'fail',
        reasons: [{ summary: '사회 리스크', detail: '검토 필요', evidence: '본문' }],
        fixes: [{ summary: '표현 수정', detail: '완화', expected: '오해 감소' }],
      })
      : axisReply(meta.axis),
  });

  assert.equal(result.passed, false);
  assert.deepEqual(result.failed_axes, ['social_risk']);
  assert.equal(result.verdict.axes.find((axis) => axis.axis === 'social_risk').verdict, 'fail');
  assert.equal(result.remediation[0].axis, 'social_risk');
});

test('missing, malformed, or non-numeric axis output blocks publication', async (t) => {
  await t.test('missing axis', async () => {
    const result = await runPublishGate({
      brand: BRAND, toneGuide: '가이드', content: '본문',
      invoke: async (_prompt, meta) => meta.axis === 'legal_risk' ? '' : axisReply(meta.axis),
    });
    assert.equal(result.passed, false);
    assert.equal(result.error.code, 'axis-output');
  });

  await t.test('brand tone score is required', async () => {
    const result = await runPublishGate({
      brand: BRAND, toneGuide: '가이드', content: '본문',
      invoke: async (_prompt, meta) => meta.axis === 'brand_tone'
        ? { verdict: 'pass' }
        : axisReply(meta.axis),
    });
    assert.equal(result.passed, false);
    assert.equal(result.error.code, 'axis-output');
  });
});

