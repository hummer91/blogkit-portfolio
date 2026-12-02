#!/usr/bin/env node
// Diagnose mobile.md body lines for the BE-51 semantic-line contract.
// 25~35 characters is an observational target, never a fixed cut point. Exit 1 only for
// grossly long (>45 chars) lines that require a semantic-boundary review.

'use strict';

const fs = require('fs');
const path = require('path');

const visualWidth = (line) => [...line].reduce((width, char) => {
  if (/[가-힯　-〿＀-￯一-鿿]/.test(char)) return width + 1.0;
  if (char === ' ') return width + 0.25;
  return width + 0.5;
}, 0);

const isBodyLine = (line) => {
  const text = line.trim();
  if (!text || text.startsWith('<!--') || text.startsWith('#') || text.startsWith('|')) return false;
  if (text.startsWith('---') || text.startsWith('- ') || text.startsWith('* ')) return false;
  if (text.startsWith('> ') || text.startsWith('![') || text.startsWith('```')) return false;
  return true;
};

const stripMd = (line) => line
  .replace(/<!--[\s\S]*?-->/g, '')
  .replace(/\*\*/g, '')
  .replace(/__/g, '')
  .replace(/\*([^*]+)\*/g, '$1')
  .replace(/_([^_]+)_/g, '$1')
  .trimEnd();

const TARGET_LOW = 25;
const TARGET_HIGH = 35;
const HARD_MAX = 45;

const files = process.argv.slice(2);
let anyFail = false;

for (const file of files) {
  const body = fs.readFileSync(file, 'utf8').split('\n').filter(isBodyLine).map(stripMd);
  const rows = body.map((line) => ({ line, chars: [...line].length, width: visualWidth(line) }));
  const total = rows.length;
  if (!total) {
    anyFail = true;
    console.log(`\n=== ${path.basename(file)} ===`);
    console.log('[BLOCKING 위반]\n  ✗ 측정할 본문 줄이 없습니다.');
    continue;
  }

  const avgChars = rows.reduce((sum, row) => sum + row.chars, 0) / total;
  const avgWidth = rows.reduce((sum, row) => sum + row.width, 0) / total;
  const maxChars = Math.max(...rows.map((row) => row.chars));
  const maxWidth = Math.max(...rows.map((row) => row.width));
  const inTarget = rows.filter((row) => row.chars >= TARGET_LOW && row.chars <= TARGET_HIGH);
  const hardOver = rows.filter((row) => row.chars > HARD_MAX);

  console.log(`\n=== ${path.basename(file)} ===`);
  console.log(`본문 줄 수: ${total}`);
  console.log('\n[Char count 의미 줄 진단]');
  console.log(`  평균: ${avgChars.toFixed(2)}`);
  console.log(`  최대: ${maxChars}`);
  console.log(`  목표 ${TARGET_LOW}~${TARGET_HIGH}자: ${inTarget.length}줄 / ${((inTarget.length / total) * 100).toFixed(1)}% (진단값)`);
  console.log(`  ${HARD_MAX}자 초과: ${hardOver.length}줄 (의미 경계 재검토)`);
  console.log('\n[Visual width 보조 진단 (나눔스퀘어)]');
  console.log(`  평균: ${avgWidth.toFixed(2)}`);
  console.log(`  최대: ${maxWidth.toFixed(2)}`);

  console.log('\n[Top 10 longest lines]');
  console.log('  chr    vw  text');
  for (const row of [...rows].sort((a, b) => b.chars - a.chars).slice(0, 10)) {
    console.log(`  ${String(row.chars).padStart(3)} ${row.width.toFixed(1).padStart(5)}  ${row.line.slice(0, 80)}`);
  }

  if (hardOver.length) {
    anyFail = true;
    console.log('\n[BLOCKING 위반]');
    console.log(`  ✗ ${HARD_MAX}자 초과 ${hardOver.length}줄 — 고정 위치가 아닌 의미 경계를 재검토`);
    for (const row of hardOver.slice(0, 15)) {
      console.log(`  chr=${String(row.chars).padStart(3)} vw=${row.width.toFixed(2).padStart(5)}  ${row.line.slice(0, 80)}`);
    }
  } else {
    console.log('\n[BLOCKING 검사] ✓ PASS');
  }
}

process.exit(anyFail ? 1 : 0);
