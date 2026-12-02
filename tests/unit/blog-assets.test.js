'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { generateBlogAssets } = require('../../lib/blog-assets');

const COLORS = {
  primary: { hex: '#1A3A5C' },
  secondary: { hex: '#2A9D8F' },
  accent: { hex: '#E9C46A' },
  background: { hex: '#F4F1DE' },
};

test('generateBlogAssets writes seven PNGs at the contractual dimensions', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'blogkit-assets-'));
  const logoDir = path.join(root, 'sample-bakery', 'assets', 'logo');
  fs.mkdirSync(logoDir, { recursive: true });
  fs.writeFileSync(path.join(logoDir, 'sample-bakery-icon.svg'), '<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="5" fill="#fff"/></svg>');

  const files = await generateBlogAssets({
    root,
    slug: 'sample-bakery',
    brand: {
      name: 'Sample Bakery',
      persona: { brand_name: 'Sample Bakery', brand_name_ko: '샘플 베이커리', tagline: '함께 성장' },
      visual: { colors: COLORS },
      logo: { selected: { path: 'assets/logo/sample-bakery-icon.svg', kind: 'icon' } },
    },
    categories: ['인사이트', '포트폴리오'],
  });

  assert.deepEqual(files.map((file) => file.filename), [
    'header-banner-01.png', 'header-banner-02.png', 'header-banner-03.png',
    'profile-icon.png', 'og-general.png', 'og-category-01.png', 'og-category-02.png',
  ]);
  const sharp = require('sharp');
  const expected = new Map([
    ['header-banner-01.png', [966, 260]],
    ['header-banner-02.png', [966, 260]],
    ['header-banner-03.png', [966, 260]],
    ['profile-icon.png', [161, 161]],
    ['og-general.png', [1200, 630]],
    ['og-category-01.png', [1200, 630]],
    ['og-category-02.png', [1200, 630]],
  ]);
  for (const file of files) {
    assert.equal(path.dirname(file.path), path.join(root, 'sample-bakery', 'assets', 'blog'));
    const meta = await sharp(file.path).metadata();
    assert.deepEqual([meta.width, meta.height], expected.get(file.filename));
  }
});

