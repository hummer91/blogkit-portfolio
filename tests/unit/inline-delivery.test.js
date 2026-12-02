'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const { analyzeDelivery } = require('../../skills/BE-73/check_naver_clipboard');
const { inspect } = require('../../skills/BE-73/check_delivery_evidence');
const { resolveEpisode, readEpisode } = require('../../skills/BE-73/extract_article_parts');

const goodHtml = [
  '<p style="font-size:20px;font-weight:700;line-height:1.5;color:#52B788;">## 판단 기준</p>',
  '<p style="color:#1A3A5C;">계약 전에는 <strong style="color:#52B788;font-weight:700">권리 관계</strong>를 봅니다.<br>가격만으로 결정하지 않습니다.</p>',
  '<p><br></p>',
  '<p style="color:#1A3A5C;">마지막 결론입니다.</p>',
  '<img src="card.png" alt="카드 대체 문구">',
].join('\n');

test('synthetic Ctrl+C payload preserves semantic strong, inline heading, and one blank boundary', () => {
  const result = analyzeDelivery({
    markdown: '## 판단 기준\n계약 전에는 **권리 관계**를 봅니다.\n가격만으로 결정하지 않습니다.\n\n마지막 결론입니다.\n',
    sourceHtml: goodHtml,
    clipboardPlain: '판단 기준\n계약 전에는 권리 관계를 봅니다.\n가격만으로 결정하지 않습니다.\n\n마지막 결론입니다.',
    clipboardHtml: goodHtml,
  });
  assert.equal(result.ok, true, result.errors.join('\n'));
  assert.deepEqual(result.summary, {
    mobileEmphasis: 1,
    htmlStrong: 1,
    clipboardStrong: 1,
    mobileBlankBoundaries: 1,
    htmlBlankBoundaries: 1,
    clipboardBlankBoundaries: 1,
    mobileH2: 1,
    htmlInlineH2: 1,
    clipboardInlineH2: 1,
    plainExcessNewlineRuns: 0,
    plainMissingMeaningLines: 0,
    leakedAlt: 0,
  });
});

test('delivery analysis fails closed on class-only emphasis, boundary drift, and image-alt leakage', () => {
  const broken = goodHtml
    .replace('<strong style="color:#52B788;font-weight:700">', '<span class="emphasis">')
    .replace('</strong>', '</span>')
    .replace('<p><br></p>', '<p class="section-gap"></p>');
  const result = analyzeDelivery({
    markdown: '## 판단 기준\n**권리 관계**를 봅니다.\n\n결론입니다.\n',
    sourceHtml: broken,
    clipboardPlain: '판단 기준\n권리 관계를 봅니다.\n카드 대체 문구\n결론입니다.',
    clipboardHtml: broken,
  });
  assert.equal(result.ok, false);
  assert.match(result.errors.join('\n'), /strong|p\+br|alt/);
});

function write(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

test('episode directory chooses semantic latest HTML and its matching card set; explicit HTML stays authoritative', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'blogkit-episode-'));
  write(path.join(ws, '07.publish', 'topic_v01.9_61_blog.html'), '<p>old</p>');
  write(path.join(ws, '07.publish', 'topic_v01.10_61_blog.html'), '<p>new</p><img src="topic_v01.10_card.png" alt="새 카드">');
  write(path.join(ws, '05.optimize', 'topic_v01.9_41_images', 'topic_v01.9_card.html'), '<div class="card"><div class="title">old</div></div>');
  write(path.join(ws, '05.optimize', 'topic_v01.10_41_images', 'topic_v01.10_card.html'), '<div class="card"><div class="title">new</div></div>');
  try {
    const latest = resolveEpisode(ws);
    assert.equal(path.basename(latest.blogPath), 'topic_v01.10_61_blog.html');
    assert.equal(path.basename(latest.imagesDir), 'topic_v01.10_41_images');
    assert.equal(readEpisode(ws).cards[0].title, 'new');

    const explicit = resolveEpisode(path.join(ws, '07.publish', 'topic_v01.9_61_blog.html'));
    assert.equal(path.basename(explicit.blogPath), 'topic_v01.9_61_blog.html');
    assert.equal(path.basename(explicit.imagesDir), 'topic_v01.9_41_images');
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('episode reader fails closed instead of combining mismatched HTML and card versions', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'blogkit-version-drift-'));
  write(path.join(ws, '07.publish', 'topic_v01.10_61_blog.html'), '<p>new</p>');
  write(path.join(ws, '05.optimize', 'topic_v01.9_41_images', 'card.html'), '<div class="card">old</div>');
  try {
    assert.throws(() => readEpisode(ws), /카드 폴더/);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('audience checker resolves BlogKit lib in a worktree and rejects zero-card measurement', () => {
  const checker = path.join(ROOT, 'skills', 'BE-73', 'check_audience_vocab.js');
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'blogkit-audience-'));
  write(path.join(ws, 'audience-vocabulary.md'), '- 쓰지 말 말: 금지표현\n');
  write(path.join(ws, '04.write', 'topic_v01.10_33_polish.md'), '안전한 본문\n');
  let result = spawnSync(process.execPath, [checker, ws], { cwd: ROOT, encoding: 'utf8' });
  assert.equal(result.status, 2, result.stdout + result.stderr);
  assert.match(result.stderr, /카드 HTML이 없다/);

  write(path.join(ws, '05.optimize', 'topic_v01.10_41_images', 'card.html'), '<div class="card"><p>안전한 카드</p></div>');
  result = spawnSync(process.execPath, [checker, ws], { cwd: ROOT, encoding: 'utf8' });
  fs.rmSync(ws, { recursive: true, force: true });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /판정: 위반 0건/);
});

test('BE-73 evidence gate refuses a summary when any full stdout surface is missing', () => {
  const result = inspect('## 최종 판정: PASS\n모든 검사를 요약해 통과했습니다.');
  assert.equal(result.ok, false);
  assert.equal(result.missing.length, 7);
});

test('BE-73 evidence gate requires each stdout surface in one fenced block', () => {
  const { REQUIRED } = require('../../skills/BE-73/check_delivery_evidence');
  const splitMarkers = REQUIRED.flatMap(([, markers]) => markers).map((marker) => `\`${marker}\``).join('\n');
  assert.equal(inspect(splitMarkers).ok, false, 'prose marker mentions must not count as stdout evidence');
  const blocks = REQUIRED.map(([, markers]) => `\`\`\`text\n${markers.join('\n')}\n\`\`\``).join('\n');
  assert.equal(inspect(blocks).ok, true);
});
