#!/usr/bin/env node
// BE-73 final QA가 필수 실행 stdout 전문을 실제로 품는지 fail-closed 검증한다.

'use strict';

const fs = require('node:fs');
const path = require('node:path');

const REQUIRED = [
  ['mobile visual width', ['[Char count 의미 줄 진단]', '[Top 10 longest lines]', '[Visual width 보조 진단']],
  ['caption duplication', ['발행 HTML:', '소제목 ', '[경계] 기계는 같은 문구']],
  ['card diction', ['카드 문구 ', '금칙어 ', '[경계] 기계는 적어 둔 낱말']],
  ['AI tell', ['본문 글자수:', '적발 건수:', '1000자당 밀도:']],
  ['persona drift', ['[페르소나 이탈 어휘 검사]', '톤가이드:', '기피 어휘 ']],
  ['audience vocabulary', ['BE-73 오디언스 금지 어휘 검사', '어휘 파일:', '판정:']],
  ['Chromium clipboard', ['BE-73 Chromium Ctrl+C 전달 검사', 'clipboard MIME: text/plain', 'text/html', 'mobileBlankBoundaries:', 'htmlBlankBoundaries:', 'clipboardBlankBoundaries:']],
];

function inspect(report) {
  const blocks = [...String(report).matchAll(/```[^\n]*\n([\s\S]*?)```/g)].map((match) => match[1]);
  const missing = [];
  for (const [name, markers] of REQUIRED) {
    const complete = blocks.some((block) => markers.every((marker) => block.includes(marker)));
    if (!complete) missing.push({ name, markers });
  }
  return { ok: missing.length === 0, missing };
}

function main(argv) {
  if (argv.length !== 1) {
    console.error('사용법: node skills/BE-73/check_delivery_evidence.js <_73_final_qa.md>');
    return 2;
  }
  let report;
  const file = path.resolve(argv[0]);
  try { report = fs.readFileSync(file, 'utf8'); } catch (error) {
    console.error(`입력 오류: ${error.message}`);
    return 2;
  }
  const result = inspect(report);
  console.log(`BE-73 필수 근거 검사: ${path.basename(file)}`);
  if (result.ok) {
    console.log(`stdout 전문 ${REQUIRED.length}종 확인`);
    console.log('[BLOCKING 검사] ✓ PASS');
    return 0;
  }
  console.log('[BLOCKING 위반]');
  for (const item of result.missing) console.log(`  ✗ ${item.name}: ${item.markers.join(' / ')}`);
  console.log('필수 근거가 하나라도 없으면 최종 판정 PASS를 선언할 수 없습니다.');
  return 1;
}

if (require.main === module) process.exit(main(process.argv.slice(2)));
module.exports = { REQUIRED, inspect, main };
