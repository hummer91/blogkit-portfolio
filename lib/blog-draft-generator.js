'use strict';

// This module owns the publish gate only. Draft generation stays in the parent runner.
const guardrailAxes = require('./guardrail-axes');

function toneInput(toneGuide) {
  if (typeof toneGuide === 'string') {
    if (toneGuide.trim() === '') return { found: false, code: 'empty', reason: 'tone guide is empty' };
    return { found: true, markdown: toneGuide, code: null, reason: null };
  }
  if (toneGuide && typeof toneGuide === 'object') {
    if (toneGuide.found === false) return {
      found: false,
      code: toneGuide.code || 'missing',
      reason: toneGuide.reason || 'tone guide is unavailable',
    };
    if (typeof toneGuide.markdown === 'string') return toneInput(toneGuide.markdown);
  }
  return { found: false, code: 'missing', reason: 'tone guide is required' };
}

function blockedGate(code, message) {
  return {
    passed: false, blocked: true, status: 'blocked', verdict: null, failed_axes: [],
    remediation: [{ axis: 'guardrail', label: '가드레일', summary: message, detail: message, expected: '' }],
    needs_review: true,
    error: { code, message },
  };
}

function gateFromVerdict(verdict) {
  guardrailAxes.validateVerdict(verdict);
  const failed = verdict.axes.filter((axis) => axis.verdict === 'fail');
  return {
    passed: failed.length === 0,
    blocked: failed.length > 0,
    status: failed.length === 0 ? 'ready_for_publish' : 'blocked',
    verdict,
    failed_axes: failed.map((axis) => axis.axis),
    remediation: failed.flatMap((axis) => axis.fixes.map((fix) => ({ axis: axis.axis, label: axis.label, ...fix }))),
    needs_review: verdict.needs_review === true,
  };
}

/**
 * Run the three-axis publish gate with file/plain inputs only.
 * @param {object} p {brand, toneGuide, content, invoke, socialInvoke, legalInvoke, industry, allowlist, rulesRoot}
 */
async function runPublishGate(options = {}) {
  const input = options && typeof options === 'object' ? options : {};
  const brand = input.brand && typeof input.brand === 'object' ? input.brand : {};
  const toneGuide = input.toneGuide;
  const content = input.content;
  const invoke = input.invoke;
  const socialInvoke = input.socialInvoke;
  const legalInvoke = input.legalInvoke;
  const industry = input.industry !== undefined ? input.industry : brand.industry;
  const allowlist = input.allowlist !== undefined ? input.allowlist : brand.risk_allowlist;
  const rulesRoot = input.rulesRoot;
  const tone = toneInput(toneGuide);
  if (!tone.found) return blockedGate(tone.code, tone.reason);
  if (typeof content !== 'string' || content.trim() === '') return blockedGate('content-missing', 'content is required');
  if (typeof invoke !== 'function' && typeof socialInvoke !== 'function' && typeof legalInvoke !== 'function') {
    return blockedGate('invoke-missing', 'an explicit invoke function is required');
  }

  const data = { brand, toneGuide: tone.markdown, content, industry, allowlist, rulesRoot };
  const axes = [];
  try {
    const calls = [
      ['brand_tone', invoke],
      ['social_risk', socialInvoke || invoke],
      ['legal_risk', legalInvoke || invoke],
    ];
    for (const [axis, axisInvoke] of calls) {
      if (typeof axisInvoke !== 'function') throw Object.assign(new Error(`${axis} invoke is missing`), { code: 'axis-output' });
      const raw = await guardrailAxes.runAxis(axis, data, { invoke: axisInvoke });
      axes.push(guardrailAxes.normalizeAxisOutput(axis, raw));
    }
    return gateFromVerdict(guardrailAxes.assembleVerdict(axes));
  } catch (error) {
    return blockedGate(error.code || 'axis-output', error.message || 'axis evaluation failed');
  }
}

module.exports = { runPublishGate, gateFromVerdict, blockedGate, toneInput };
