'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');

test('risk-cases is an on-disk source with the complete seven-field contract', () => {
  const cases = JSON.parse(fs.readFileSync(path.join(ROOT, 'rules', 'risk-cases.json'), 'utf8'));
  assert.equal(cases.length, 8);
  const required = ['category', 'title', 'bad_example', 'why', 'keywords', 'severity', 'source'];
  for (const item of cases) {
    for (const key of required) assert.ok(Object.hasOwn(item, key), `missing ${key}`);
    assert.ok(item.title);
    assert.ok(item.source);
  }
});

test('industry rules are versioned files rather than DB-backed modules', () => {
  for (const industry of ['hospital', 'realestate']) {
    const file = path.join(ROOT, 'rules', 'industry', `${industry}.json`);
    const rules = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(rules.length, 4);
    for (const rule of rules) {
      assert.equal(rule.industry, industry);
      assert.ok(rule.rule_id);
      assert.ok(Array.isArray(rule.check_hint));
      assert.ok(rule.source);
    }
  }
});

