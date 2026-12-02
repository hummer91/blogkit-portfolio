'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { spawnSync } = require('node:child_process');
const { chromium } = require('playwright');
const { auditCard, formatAuditMarkdown } = require('../../lib/card-geometry');

function source({ cardHeight = 393, extra = '', body = 'Measured card text' } = {}) {
  return `<!doctype html><html><head><meta charset="utf-8"><style>
    * { box-sizing: border-box; } html, body { margin: 0; padding: 0; font-family: Arial, sans-serif; }
    .capture { width: 393px; height: 393px; overflow: hidden; }
    .card { width: 393px; height: ${cardHeight}px; display: flex; flex-direction: column; background: white; color: #111; }
    .content { flex: 1; display: flex; align-items: center; justify-content: center; padding: 20px; }
    .bar { height: 44px; flex: none; background: #223344; color: white; display: flex; align-items: center; padding: 0 18px; }
    ${extra}
  </style></head><body><div class="capture"><div class="card"><div class="content">${body}</div><div class="bar">Demo bar</div></div></div></body></html>`;
}

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'blogkit-card-audit-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return { directory, html: path.join(directory, 'card.html'), png: path.join(directory, 'card.png') };
}

async function render(htmlPath, pngPath) {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 393, height: 393 }, deviceScaleFactor: 4 });
    const page = await context.newPage();
    await page.goto(pathToFileURL(htmlPath).href, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts && document.fonts.ready);
    await page.locator('.capture').screenshot({ path: pngPath, type: 'png' });
  } finally {
    await browser.close();
  }
}

async function writePair(t, html) {
  const files = fixture(t);
  fs.writeFileSync(files.html, html);
  await render(files.html, files.png);
  return files;
}

test('auditCard accepts an actual same-environment 393 CSS px / 4x HTML+PNG pair', async t => {
  const files = await writePair(t, source());
  const report = await auditCard({ htmlPath: files.html, pngPath: files.png });
  assert.equal(report.passed, true, report.errors.join('\n'));
  assert.deepEqual(report.errors, []);
  assert.equal(report.measurements.png.width, 1572);
  assert.equal(report.measurements.png.height, 1572);
  assert.equal(report.measurements.dom.captureCount, 1);
  assert.equal(report.measurements.dom.cardCount, 1);
  assert.equal(report.measurements.dom.barCount, 1);
  assert.equal(report.measurements.linkage.pixelComparison, 'exact-rgba-match');
  assert.match(report.htmlSha256, /^[a-f0-9]{64}$/);
  assert.equal(report.htmlSha256, crypto.createHash('sha256').update(fs.readFileSync(files.html)).digest('hex'));
  assert.equal(report.pngSha256, crypto.createHash('sha256').update(fs.readFileSync(files.png)).digest('hex'));
  const markdown = formatAuditMarkdown(report);
  assert.match(markdown, /Card geometry audit: PASS/);
  assert.match(markdown, /exact-rgba-match/);
  assert.match(markdown, new RegExp(report.pngSha256));
});

test('a newly valid HTML cannot approve an old PNG because pixels must match', async t => {
  const files = await writePair(t, source());
  fs.writeFileSync(files.html, source({ body: 'The HTML changed after the old capture' }));
  const report = await auditCard({ htmlPath: files.html, pngPath: files.png });
  assert.equal(report.passed, false);
  assert.ok(report.errors.some(error => error.startsWith('E_RENDERED_PIXEL_MISMATCH:')));
  assert.equal(report.measurements.linkage.pixelComparison, 'mismatch');
});

test('short card, duplicate structure, floating bar, overflowed text, and hidden bars fail closed', async t => {
  const cases = [
    { name: 'W39 short INF-02 with logo and square PNG', html: source({
      cardHeight: 261, extra: '.capture { display:grid; place-items:center; } .ba {display:flex;gap:10px} .ba-box {width:140px;padding:8px}',
      body: '<div class="ba"><div class="ba-box">Before: broad question</div><div class="ba-box">After: bounded answer</div></div>',
    }).replace('Demo bar', '<img alt="Demo logo" width="16" height="16" src="data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 width=%2216%22 height=%2216%22%3E%3Crect width=%2216%22 height=%2216%22 fill=%22white%22/%3E%3C/svg%3E">Demo bar'), code: 'E_CARD_DIMENSIONS:' },
    { name: 'duplicate', html: source({ body: 'x</div><div class="card"><div class="bar">Duplicate</div>' }), code: 'E_CARD_COUNT:' },
    { name: 'floating', html: source({ extra: '.bar { position: fixed; bottom: 0; left: 0; width: 393px; }' }), code: 'E_BAR_FLOATING:' },
    { name: 'range overflow', html: source({ extra: '.content { overflow: hidden; } .content span { display: inline-block; transform: translateY(300px); }', body: '<span>Text must not escape this card</span>' }), code: 'E_TEXT_' },
    { name: 'narrow bar', html: source({ extra: '.bar { width:200px; }' }), code: 'E_BAR_WIDTH_ALIGNMENT:' },
    { name: 'hidden', html: source({ extra: '.bar { display: none; }' }), code: 'E_BAR_HIDDEN:' },
  ];
  for (const item of cases) {
    await t.test(item.name, async subtest => {
      const files = await writePair(subtest, item.html);
      const report = await auditCard({ htmlPath: files.html, pngPath: files.png });
      assert.equal(report.passed, false, `${item.name} unexpectedly passed`);
      assert.ok(report.errors.some(error => error.startsWith(item.code)), report.errors.join('\n'));
      if (item.name.startsWith('W39')) {
        assert.equal(report.measurements.png.width, 1572);
        assert.equal(report.measurements.png.height, 1572);
        assert.equal(report.measurements.dom.barCount, 1);
        assert.equal(report.measurements.dom.card.rect.height, 261);
        assert.equal(report.measurements.dom.capture.rect.bottom - report.measurements.dom.bar.rect.bottom, 66);
        assert.equal(report.measurements.linkage.pixelComparison, 'exact-rgba-match');
        assert.match(formatAuditMarkdown(report), /capture bottom gap=66; card bottom gap=0/);
      }
    });
  }
});

test('text leaking outside an ancestor content box on either axis fails closed', async t => {
  const files = await writePair(t, source({
    extra: '.content { overflow: hidden; } .content span { display: inline-block; transform: translateY(185px); }',
    body: '<span>Text remains inside card but overlaps the bar after escaping content</span>',
  }));
  const report = await auditCard({ htmlPath: files.html, pngPath: files.png });
  assert.equal(report.passed, false);
  assert.ok(report.errors.some(error => error.startsWith('E_TEXT_CLIPPED:')), report.errors.join('\n'));
});

test('bad inputs and invalid PNGs return failed reports rather than an approval path', async t => {
  const missing = await auditCard({ htmlPath: path.join(os.tmpdir(), 'not-a-card.html'), pngPath: path.join(os.tmpdir(), 'not-a-card.png') });
  assert.equal(missing.passed, false);
  assert.equal(missing.htmlSha256, null);
  assert.equal(missing.pngSha256, null);
  assert.ok(missing.errors.some(error => error.startsWith('E_HTML_READ:')));
  assert.ok(missing.errors.some(error => error.startsWith('E_PNG_READ:')));

  const files = fixture(t);
  fs.writeFileSync(files.html, source());
  fs.writeFileSync(files.png, Buffer.from('not a png'));
  const corrupt = await auditCard({ htmlPath: files.html, pngPath: files.png });
  assert.equal(corrupt.passed, false);
  assert.match(corrupt.pngSha256, /^[a-f0-9]{64}$/);
  assert.ok(corrupt.errors.some(error => error.startsWith('E_PNG_DECODE:')));
  assert.ok(corrupt.errors.some(error => error.startsWith('E_RENDERED_PIXEL_UNMEASURABLE:')));

  const wrongSize = fixture(t);
  fs.writeFileSync(wrongSize.html, source());
  await render(wrongSize.html, wrongSize.png);
  const sharp = require('sharp');
  await sharp(wrongSize.png).extract({ left: 0, top: 0, width: 1572, height: 1571 }).png().toFile(`${wrongSize.png}.short`);
  const dimensions = await auditCard({ htmlPath: wrongSize.html, pngPath: `${wrongSize.png}.short` });
  assert.equal(dimensions.passed, false);
  assert.ok(dimensions.errors.some(error => error.startsWith('E_PNG_DIMENSIONS:')));
});

test('audit-card CLI emits JSON and returns its verdict as the process status', async t => {
  const files = await writePair(t, source());
  const cli = path.resolve(__dirname, '../../bin/audit-card.js');
  const pass = spawnSync(process.execPath, [cli, '--html', files.html, '--png', files.png], { encoding: 'utf8' });
  assert.equal(pass.status, 0, pass.stderr);
  assert.equal(JSON.parse(pass.stdout).passed, true);

  fs.writeFileSync(files.html, source({ body: 'modified after capture' }));
  const fail = spawnSync(process.execPath, [cli, '--html', files.html, '--png', files.png, '--format', 'markdown'], { encoding: 'utf8' });
  assert.equal(fail.status, 1, fail.stderr);
  assert.match(fail.stdout, /Card geometry audit: BLOCK/);
  assert.match(fail.stdout, /E_RENDERED_PIXEL_MISMATCH/);

  const usage = spawnSync(process.execPath, [cli, '--html', files.html], { encoding: 'utf8' });
  assert.equal(usage.status, 2);
  assert.match(usage.stderr, /Usage: audit-card/);
});
