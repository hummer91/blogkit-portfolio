'use strict';

// The public copy ships example prompts, not the production prompt pack. These tests
// keep the contract the engine relies on: every drafting step has a prompt file, the
// gate prompts carry the placeholders the engine fills, and no file pins a model.
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const SKILLS_ROOT = path.join(ROOT, 'skills');
const DRAFT_STEPS = ['BE-11', 'BE-21', 'BE-31', 'BE-32', 'BE-33', 'BE-41', 'BE-51', 'BE-52', 'BE-61', 'BE-65', 'BE-71', 'BE-72', 'BE-73'];
const GATE_SKILLS = {
  'guardrail-brand-tone': ['BRAND_NAME', 'TONE_GUIDE', 'CONTENT'],
  'guardrail-social-risk': ['BRAND_NAME', 'RISK_CASES', 'ALLOWLIST', 'CONTENT'],
  'guardrail-legal-risk': ['BRAND_NAME', 'INDUSTRY', 'INDUSTRY_RULES', 'CONTENT'],
};
const read = (name) => fs.readFileSync(path.join(SKILLS_ROOT, name, 'SKILL.md'), 'utf8');

describe('skill prompts', () => {
  test('every drafting step has an example prompt named after its directory', () => {
    for (const step of DRAFT_STEPS) {
      const source = read(step);
      assert.match(source, new RegExp(`^---\\nname: ${step}\\ndescription: .+\\n---`), step);
      assert.match(source, /공개본용 예시 프롬프트/, `${step} must say it is an example`);
    }
  });

  test('steps whose result the engine checks state the exact return shape', () => {
    assert.match(read('BE-32'), /"errors": 0, "report"/);
    assert.match(read('BE-73'), /"passed": true, "report"/);
    assert.match(read('BE-61'), /context\.imagePaths/);
  });

  test('gate prompts contain a prompt block with every placeholder the engine fills', () => {
    for (const [skill, keys] of Object.entries(GATE_SKILLS)) {
      const block = read(skill).match(/```prompt\n([\s\S]*?)```/);
      assert.ok(block, `${skill} prompt block missing`);
      for (const key of keys) assert.ok(block[1].includes(`{{${key}}}`), `${skill} missing {{${key}}}`);
      assert.match(block[1], /JSON/);
    }
  });

  test('no prompt hard-codes a model or provider', () => {
    const sources = [...DRAFT_STEPS, ...Object.keys(GATE_SKILLS)].map(read).join('\n');
    assert.doesNotMatch(sources, /claude-(?:opus|sonnet|haiku)|gpt-[0-9]|gemini-[0-9]|glm-[0-9]/i);
  });
});
