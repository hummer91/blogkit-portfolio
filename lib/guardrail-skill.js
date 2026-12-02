'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const SKILL_FILE = path.join(__dirname, '..', 'skills', 'guardrail-brand-tone', 'SKILL.md');

function loadSkillTemplate() {
  const markdown = fs.readFileSync(SKILL_FILE, 'utf8');
  const match = markdown.match(/```prompt\n([\s\S]*?)```/);
  if (!match) throw new Error('guardrail-skill: prompt template not found');
  return match[1].replace(/\n$/, '');
}

function toneGuideSection(markdown) {
  if (typeof markdown !== 'string' || markdown.trim() === '') return '';
  return [
    '',
    '## 브랜드 톤 가이드 (원문)',
    '아래 원문을 판정 근거로 사용하세요.',
    '',
    markdown,
  ].join('\n');
}

function buildPrompt({ brand = {}, toneGuide = '', content = '', contentByChannel } = {}) {
  const persona = brand.persona || brand.persona_json || {};
  const values = {
    BRAND_NAME: brand.name || '',
    BUSINESS_TYPE: persona.business_type || brand.description || '정보 없음',
    PERSONALITY: persona.personality || '정보 없음',
    STYLE: persona.style || '정보 없음',
    CUSTOMER_PERSONA: persona.customer_persona || brand.target_audience || '정보 없음',
    DIFFERENTIATOR: persona.differentiator || '정보 없음',
    RELATIONSHIP: persona.relationship || '정보 없음',
    TONE_KEYWORDS: brand.tone_keywords || '정보 없음',
    TONE_GUIDE: toneGuideSection(toneGuide),
    CONTENT: typeof content === 'string' ? content
      : (typeof contentByChannel === 'string' ? contentByChannel : ''),
  };
  const template = loadSkillTemplate();
  return template.replace(/\{\{(\w+)\}\}/g, (whole, key) =>
    Object.hasOwn(values, key) ? values[key] : whole);
}

function defaultInvoke(prompt) {
  return new Promise((resolve, reject) => {
    const child = execFile('claude', ['--print'], {
      encoding: 'utf8',
      maxBuffer: 50 * 1024 * 1024,
      timeout: 600000,
      env: { ...process.env, CLAUDECODE: undefined },
    }, (error, stdout, stderr) => {
      if (error) {
        reject(new Error(`Claude CLI error: ${error.message}${stderr ? ` — ${stderr.slice(0, 500)}` : ''}`));
        return;
      }
      resolve(String(stdout || '').trim());
    });
    child.stdin.end(prompt);
  });
}

function runAnalysis(data, opts = {}) {
  const invoke = opts.invoke || defaultInvoke;
  return invoke(buildPrompt(data), { axis: 'brand_tone' });
}

module.exports = { SKILL_FILE, loadSkillTemplate, buildPrompt, runAnalysis, toneGuideSection };
