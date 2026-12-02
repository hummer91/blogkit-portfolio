'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const CHECKER = path.resolve(__dirname, '..', '..', 'skills', 'BE-51', 'measure_visual_width.js');

function check(lines) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blogkit-rhythm-'));
  const file = path.join(dir, 'mobile.md');
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
  const result = spawnSync(process.execPath, [CHECKER, file], { encoding: 'utf8' });
  fs.rmSync(dir, { recursive: true, force: true });
  return result;
}

test('semantic line checker reports 25~35 characters without mechanically rejecting short complete lines', () => {
  const result = check([
    '짧지만 의미가 완결된 결론입니다.',
    '의미 경계를 지킨 모바일 본문 줄을 확인하는 예시 문장입니다.',
  ]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /목표 25~35자/);
  assert.match(result.stdout, /진단값/);
});

test('semantic line checker blocks only grossly long lines and asks for a meaning-boundary review', () => {
  const result = check(['가'.repeat(46)]);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /45자 초과/);
  assert.match(result.stdout, /고정 위치가 아닌 의미 경계/);
});
