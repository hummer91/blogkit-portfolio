'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { buildBrandConfig, writeBrandConfig } = require('../../lib/brand-config');
const { generateBlogAssets } = require('../../lib/blog-assets');
const { runAxis, loadReferenceData } = require('../../lib/guardrail-axes');
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'blogkit-review-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'demo/assets/logo'), { recursive: true });
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="red"/></svg>';
  fs.writeFileSync(path.join(root, 'demo/assets/logo/selected.svg'), svg);
  return { root, slug: 'demo', brand: { name: 'Demo', logo: { selected: { path: 'logo/selected.svg' } } }, svg };
}
test('standalone axes require explicit invoke without provider spawn', () => {
  // Invalid axis avoids launching the old provider while still distinguishing validation order.
  assert.throws(() => runAxis('invalid', {}), /invoke/);
  assert.throws(() => runAxis('brand_tone', {}), /invoke/);
});
test('industry traversal is rejected', () => {
  assert.throws(() => loadReferenceData({ industry: '../../outside' }), /industry/);
});
test('config JSON roundtrips and uses source logo independently of output workspace', t => {
  const f = fixture(t);
  const config = buildBrandConfig({ ...f, projectDir: path.join(f.root, 'output') });
  assert.equal(config.logo.base64, Buffer.from(f.svg).toString('base64'));
  const target = writeBrandConfig(path.join(f.root, 'output'), config);
  assert.deepEqual(JSON.parse(fs.readFileSync(target, 'utf8')), config);
});
test('config JSON roundtrips without a logo', t => {
  const f = fixture(t);
  assert.deepEqual(JSON.parse(fs.readFileSync(writeBrandConfig(f.root, { text: '한글' }), 'utf8')), { text: '한글' });
});
test('brand authoritative CTA and related posts override old generated config', () => {
  const c = buildBrandConfig({ brand: { cta: { enabled: false }, related_posts: { enabled: false } }, existingConfig: { cta: { enabled: true }, related_posts: { enabled: true } } });
  assert.equal(c.cta.enabled, false);
  assert.equal(c.related_posts.enabled, false);
});
for (const selectedPath of ['../../secret.svg', '/tmp/secret.svg', 'logo/../selected.svg']) {
  test(`both asset consumers reject traversal ${selectedPath}`, async t => {
    const f = fixture(t); f.brand.logo.selected.path = selectedPath;
    assert.throws(() => buildBrandConfig(f), /path|traversal|relative/);
    await assert.rejects(generateBlogAssets(f), /path|traversal|relative/);
  });
}
test('selected logo symlink is rejected by both consumers', async t => {
  const f = fixture(t);
  fs.symlinkSync('selected.svg', path.join(f.root, 'demo/assets/logo/link.svg'));
  f.brand.logo.selected.path = 'logo/link.svg';
  assert.throws(() => buildBrandConfig(f), /symlink/);
  await assert.rejects(generateBlogAssets(f), /symlink/);
});
test('missing selected logo fails instead of substituting discovered logo', async t => {
  const f = fixture(t); f.brand.logo.selected.path = 'logo/missing.svg';
  assert.throws(() => buildBrandConfig(f), /ENOENT|missing/);
  await assert.rejects(generateBlogAssets(f), /ENOENT|missing/);
});
test('assets blog symlink cannot write outside output', async t => {
  const f = fixture(t);
  const outside = path.join(f.root, 'outside'); fs.mkdirSync(outside);
  fs.symlinkSync(outside, path.join(f.root, 'demo/assets/blog'));
  await assert.rejects(generateBlogAssets(f), /symlink/);
  assert.deepEqual(fs.readdirSync(outside), []);
});
test('root slug traversal is rejected by both consumers', async t => {
  const f = fixture(t); f.slug = '../escape';
  assert.throws(() => buildBrandConfig(f), /slug/);
  await assert.rejects(generateBlogAssets(f), /slug/);
});

test('PNG output leaf symlink is rejected before renderer writes', async t => {
  const f = fixture(t);
  fs.mkdirSync(path.join(f.root, 'demo/assets/blog'));
  const outside = path.join(f.root, 'protected.png'); fs.writeFileSync(outside, 'unchanged');
  fs.symlinkSync(outside, path.join(f.root, 'demo/assets/blog/header-banner-01.png'));
  await assert.rejects(generateBlogAssets(f), /symlink/);
  assert.equal(fs.readFileSync(outside, 'utf8'), 'unchanged');
});

test('selected PNG logo is embedded and rendered in all seven assets', async t => {
  const f = fixture(t);
  const sharp = require('sharp');
  const logoFile = path.join(f.root, 'demo/assets/logo/selected.png');
  await sharp({ create: { width: 10, height: 10, channels: 4, background: '#ff0000' } }).png().toFile(logoFile);
  f.brand.logo.selected.path = 'logo/selected.png';
  const config = buildBrandConfig(f);
  assert.equal(config.logo.mime, 'image/png');
  assert.equal(config.logo.base64, fs.readFileSync(logoFile, 'base64'));
  const files = await generateBlogAssets(f);
  assert.equal(files.length, 7);
  const icon = files.find(file => file.filename === 'profile-icon.png');
  const { data, info } = await sharp(icon.path).raw().toBuffer({ resolveWithObject: true });
  const center = (80 * info.width + 80) * info.channels;
  assert.deepEqual([...data.subarray(center, center + 3)], [255, 0, 0]);
});
