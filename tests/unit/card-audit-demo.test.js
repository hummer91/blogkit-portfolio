'use strict';

// The engine does not trust a PNG on its own: it re-renders the card HTML in Chromium,
// compares pixels and measures clipped or overflowing text. These tests run the demo
// adapter's cards through that audit, then show that a stale PNG and an overflowing
// card are both rejected.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { auditCard } = require('../../lib/card-geometry');
const { generateImage } = require('../../examples/demo-adapter.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const brand = JSON.parse(fs.readFileSync(path.join(ROOT, 'examples/brands/sample-bakery/brand.json'), 'utf8'));
const context = (keyword) => ({ brand, theme: { keyword, title: keyword } });

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'blogkit-card-audit-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function writeCard(dir, name, card) {
  const htmlPath = path.join(dir, `${name}.html`);
  const pngPath = path.join(dir, `${name}.png`);
  fs.writeFileSync(htmlPath, card.html);
  fs.writeFileSync(pngPath, card.buffer);
  return { htmlPath, pngPath };
}

test('demo adapter cards pass the engine card audit', async (t) => {
  const dir = tmp(t);
  const report = await auditCard(await writeCard(dir, 'card', await generateImage({ context: context('사워도우 데우는 법') })));
  assert.equal(report.passed, true, report.errors.join('\n'));
  assert.equal(report.measurements.png.width, 1572);
  assert.equal(report.measurements.dom.barCount, 1);
  assert.equal(report.measurements.linkage.pixelComparison, 'exact-rgba-match');
});

test('a PNG that no longer matches its HTML is rejected', async (t) => {
  const dir = tmp(t);
  const card = await generateImage({ context: context('사워도우 데우는 법') });
  const paths = await writeCard(dir, 'stale', card);
  fs.writeFileSync(paths.htmlPath, card.html.replace('한눈에 보기', '내용이 바뀐 카드'));
  const report = await auditCard(paths);
  assert.equal(report.passed, false);
  assert.ok(report.errors.some((error) => error.startsWith('E_RENDERED_PIXEL_MISMATCH')), report.errors.join('\n'));
});

test('a card whose text overflows is rejected even when the PNG matches', async (t) => {
  const dir = tmp(t);
  const keyword = '아주 긴 제목이 카드 한 장에 다 들어가지 않을 때 '.repeat(6).trim();
  const report = await auditCard(await writeCard(dir, 'overflow', await generateImage({ context: context(keyword) })));
  assert.equal(report.passed, false);
  assert.ok(report.errors.some((error) => error.startsWith('E_TEXT_OVERFLOW')), report.errors.join('\n'));
});
