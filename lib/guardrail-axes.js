'use strict';

const fs = require('node:fs');
const path = require('node:path');

const AXES = Object.freeze({
  brand_tone: { id: 'brand_tone', label: '브랜드 톤 일관성', skill: 'guardrail-brand-tone' },
  social_risk: { id: 'social_risk', label: '사회적 리스크', skill: 'guardrail-social-risk' },
  legal_risk: { id: 'legal_risk', label: '법적 리스크', skill: 'guardrail-legal-risk' },
});
const AXIS_ORDER = Object.freeze(['brand_tone', 'social_risk', 'legal_risk']);
const DEFAULT_RULES_ROOT = path.join(__dirname, '..', 'rules');

function skillFile(axis) {
  if (!AXES[axis]) throw new TypeError(`guardrail-axes: unsupported axis ${axis}`);
  return path.join(__dirname, '..', 'skills', AXES[axis].skill, 'SKILL.md');
}

function loadAxisSkill(axis) {
  const markdown = fs.readFileSync(skillFile(axis), 'utf8');
  const match = markdown.match(/```prompt\n([\s\S]*?)```/);
  if (!match) throw new Error(`guardrail-axes: ${axis} prompt template not found`);
  return match[1].replace(/\n$/, '');
}

function readJson(filePath) {
  const value = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!Array.isArray(value)) throw new Error(`guardrail-axes: ${filePath} must contain an array`);
  return value;
}

function formatRiskCases(cases) {
  return cases.map((item, index) => [
    `${index + 1}. ${item.title} [${item.severity || 'med'}]`,
    `   - 문제 예시: ${item.bad_example || ''}`,
    `   - 이유: ${item.why || ''}`,
    `   - 키워드: ${item.keywords || ''}`,
    `   - 출처: ${item.source || ''}`,
  ].join('\n')).join('\n\n');
}

function formatIndustryRules(rules) {
  return rules.map((rule, index) => [
    `${index + 1}. [rule_id: ${rule.rule_id}] ${rule.title} [${rule.severity || 'medium'}]`,
    `   - 설명: ${rule.description || ''}`,
    `   - 리스크: ${rule.risk || ''}`,
    `   - 검출 힌트: ${(rule.check_hint || []).join(', ')}`,
    `   - 회피: ${rule.avoidance_guide || ''}`,
    `   - 출처: ${rule.source || ''}`,
  ].join('\n')).join('\n\n');
}

function loadReferenceData({ industry, rulesRoot = DEFAULT_RULES_ROOT } = {}) {
  const riskCases = readJson(path.join(rulesRoot, 'risk-cases.json'));
  let industryRules = [];
  if (typeof industry === 'string' && industry.trim()) {
    if (/[\\/]/.test(industry) || industry.includes('..')) throw new TypeError('guardrail-axes: invalid industry');
    const key = industry.toLowerCase().includes('병원') || industry.toLowerCase().includes('의료')
      ? 'hospital'
      : industry.toLowerCase().includes('부동산') ? 'realestate' : industry.toLowerCase();
    if (!/^[a-z0-9_-]+$/.test(key)) return { riskCases: formatRiskCases(riskCases), industryRules: '', riskCaseRows: riskCases, industryRuleRows: [] };
    const filePath = path.join(rulesRoot, 'industry', `${key}.json`);
    if (fs.existsSync(filePath)) industryRules = readJson(filePath);
  }
  return {
    // Keep the original helper's string fields as the public contract; raw rows are
    // available under explicit names for callers that need to inspect provenance.
    riskCases: formatRiskCases(riskCases),
    industryRules: formatIndustryRules(industryRules),
    riskCaseRows: riskCases,
    industryRuleRows: industryRules,
  };
}

function guideSection(toneGuide) {
  if (typeof toneGuide !== 'string' || toneGuide.trim() === '') return '';
  return ['## 브랜드 톤 가이드 (원문)', '아래 원문을 반드시 판정에 반영하세요.', '', toneGuide].join('\n');
}

function buildAxisPrompt(axis, data = {}) {
  const brand = data.brand || {};
  const persona = brand.persona || brand.persona_json || data.persona || {};
  const ref = loadReferenceData({ industry: data.industry || brand.industry, rulesRoot: data.rulesRoot });
  const allowlist = data.allowlist != null ? data.allowlist : brand.risk_allowlist;
  const values = {
    BRAND_NAME: brand.name || '정보 없음',
    BUSINESS_TYPE: persona.business_type || brand.description || '정보 없음',
    PERSONALITY: persona.personality || '정보 없음',
    STYLE: persona.style || '정보 없음',
    CUSTOMER_PERSONA: persona.customer_persona || brand.target_audience || '정보 없음',
    DIFFERENTIATOR: persona.differentiator || '정보 없음',
    RELATIONSHIP: persona.relationship || '정보 없음',
    TONE_KEYWORDS: brand.tone_keywords || '정보 없음',
    TONE_GUIDE: guideSection(data.toneGuide),
    CONTENT: typeof data.content === 'string' ? data.content
      : (typeof data.contentByChannel === 'string' ? data.contentByChannel : ''),
    RISK_CASES: ref.riskCases || '(참고 룰 없음)',
    INDUSTRY: data.industry || brand.industry || '(미상)',
    INDUSTRY_RULES: ref.industryRules || '(해당 업종 룰 없음)',
    ALLOWLIST: Array.isArray(allowlist) ? allowlist.filter(Boolean).join(', ') : (allowlist || '(없음)'),
  };
  const prompt = loadAxisSkill(axis).replace(/\{\{(\w+)\}\}/g, (whole, key) =>
    Object.hasOwn(values, key) ? values[key] : whole);
  // Keep the same tone reference visible to every axis; the gate still refuses to
  // start before this non-empty source has been validated by its caller.
  return axis === 'brand_tone' ? prompt : `${prompt}\n\n${values.TONE_GUIDE}`;
}

function runAxis(axis, data, opts = {}) {
  if (typeof opts.invoke !== 'function') throw new TypeError('guardrail-axes: explicit invoke is required');
  return opts.invoke(buildAxisPrompt(axis, data), { axis });
}

function parseAxisOutput(axis, raw) {
  if (raw && typeof raw === 'object') return raw;
  const text = String(raw == null ? '' : raw).trim();
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = (fenced ? fenced[1] : text).trim();
  const first = body.indexOf('{');
  const last = body.lastIndexOf('}');
  const candidate = first >= 0 && last > first ? body.slice(first, last + 1) : body;
  try { return JSON.parse(candidate); }
  catch (error) { throw new Error(`${axis} output JSON parse failed: ${error.message}`); }
}

function normalizeReason(reason) {
  const value = reason || {};
  return {
    summary: String(value.summary ?? value.title ?? value.issue ?? ''),
    detail: String(value.detail ?? value.description ?? value.root_cause ?? ''),
    evidence: String(value.evidence ?? ''),
  };
}

function normalizeFix(fix) {
  const value = fix || {};
  return {
    summary: String(value.summary ?? value.suggestion ?? value.issue ?? ''),
    detail: String(value.detail ?? value.description ?? value.root_cause ?? ''),
    expected: String(value.expected ?? value.expected_impact ?? ''),
  };
}

function normalizeAxisOutput(axis, raw) {
  const value = parseAxisOutput(axis, raw);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${axis} output must be an object`);
  if (axis === 'brand_tone') {
    const score = value.score ?? value.overall_score;
    if (typeof score !== 'number' || !Number.isFinite(score) || score < 0 || score > 100) {
      throw new Error('brand_tone score is required and must be 0..100');
    }
    if (value.verdict !== undefined && value.verdict !== 'pass' && value.verdict !== 'fail') {
      throw new Error('brand_tone verdict must be pass or fail');
    }
    for (const key of ['reasons', 'highlights', 'fixes', 'recommendations']) {
      if (value[key] !== undefined && !Array.isArray(value[key])) throw new Error(`brand_tone ${key} must be an array`);
    }
    if (value.needs_review !== undefined && typeof value.needs_review !== 'boolean') throw new Error('brand_tone needs_review must be boolean');
    return {
      axis, label: AXES[axis].label, verdict: value.verdict || (score >= 80 ? 'pass' : 'fail'),
      score, score_based: true,
      reasons: (value.reasons || value.highlights || []).map(normalizeReason),
      fixes: (value.fixes || value.recommendations || []).map(normalizeFix),
      needs_review: value.needs_review === true,
    };
  }
  if (value.verdict !== 'pass' && value.verdict !== 'fail') throw new Error(`${axis} verdict must be pass or fail`);
  for (const key of ['reasons', 'fixes']) {
    if (value[key] !== undefined && !Array.isArray(value[key])) throw new Error(`${axis} ${key} must be an array`);
  }
  if (value.needs_review !== undefined && typeof value.needs_review !== 'boolean') throw new Error(`${axis} needs_review must be boolean`);
  return {
    axis, label: AXES[axis].label, verdict: value.verdict, score: null, score_based: false,
    reasons: Array.isArray(value.reasons) ? value.reasons.map(normalizeReason) : [],
    fixes: Array.isArray(value.fixes) ? value.fixes.map(normalizeFix) : [],
    needs_review: value.needs_review === true,
  };
}

function validateVerdict(value) {
  if (!value || typeof value !== 'object' || value.threshold !== 80 || !Array.isArray(value.axes) || value.axes.length !== 3) {
    throw new Error('verdict must contain all three axes and threshold 80');
  }
  if (value.axes.map((axis) => axis.axis).join(',') !== AXIS_ORDER.join(',')) throw new Error('verdict axes are incomplete or out of order');
  for (const axis of value.axes) {
    if (!['pass', 'fail'].includes(axis.verdict) || typeof axis.score_based !== 'boolean') throw new Error(`invalid ${axis.axis} verdict`);
    if (axis.score_based && typeof axis.score !== 'number') throw new Error(`invalid ${axis.axis} score`);
    if (!axis.score_based && axis.score !== null) throw new Error(`invalid ${axis.axis} score`);
  }
  return true;
}

function assembleVerdict(axes) {
  const normalized = AXIS_ORDER.map((axis) => axes.find((item) => item.axis === axis));
  if (normalized.some((axis) => !axis)) throw new Error('all three evaluation axes are required');
  const value = { threshold: 80, axes: normalized, evaluated_at: new Date().toISOString() };
  value.needs_review = normalized.some((axis) => axis.needs_review);
  if (value.needs_review) value.needs_review_axes = normalized.filter((axis) => axis.needs_review).map((axis) => axis.axis);
  validateVerdict(value);
  return value;
}

async function runAllAxes(data = {}, opts = {}) {
  const outputs = [];
  for (const axis of AXIS_ORDER) {
    const raw = await runAxis(axis, data, opts);
    outputs.push(normalizeAxisOutput(axis, raw));
  }
  return assembleVerdict(outputs);
}

module.exports = {
  AXES, AXIS_ORDER, DEFAULT_RULES_ROOT, skillFile, loadAxisSkill, loadReferenceData,
  buildAxisPrompt, runAxis, parseAxisOutput, normalizeAxisOutput, assembleVerdict,
  validateVerdict, runAllAxes, formatRiskCases, formatIndustryRules,
};
