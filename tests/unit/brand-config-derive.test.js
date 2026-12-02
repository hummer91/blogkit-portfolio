'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { deriveSafePalette, buildBrandConfig } = require('../../lib/brand-config');

const COLORS = {
  primary: { hex: '#1A3A5C' },
  secondary: { hex: '#2A9D8F' },
  secondary2: { hex: '#7B2CBF' },
  accent: { hex: '#E9C46A' },
  background: { hex: '#F4F1DE' },
};

test('deriveSafePalette preserves existing keys and adds explicit publish roles', () => {
  assert.deepEqual(Object.keys(deriveSafePalette(COLORS)), [
    '--brand-bg', '--accent', '--secondary', '--red', '--green', '--q-bg',
    '--q-main', '--q-sub', '--title', '--subtitle', '--body-text', '--card-bg',
    '--card-radius', '--publish-body-text', '--publish-emphasis-text',
    '--publish-accent-bg', '--publish-accent-fg',
  ]);
  assert.deepEqual(deriveSafePalette(COLORS), {
    '--brand-bg': '#1A3A5C',
    '--accent': '#E9C46A',
    '--secondary': '#1c6960',
    '--red': '#D45050',
    '--green': '#2A9D6A',
    '--q-bg': '#F4F1DE',
    '--q-main': '#1A3A5C',
    '--q-sub': '#20756b',
    '--title': '#222222',
    '--subtitle': '#AAAAAA',
    '--body-text': '#444444',
    '--card-bg': '#FFFFFF',
    '--card-radius': '0',
    '--publish-body-text': '#1A3A5C',
    '--publish-emphasis-text': '#7B2CBF',
    '--publish-accent-bg': '#E9C46A',
    '--publish-accent-fg': '#000000',
  });
});

test('publish color roles have deterministic source fallbacks and readable text', () => {
  const palette = deriveSafePalette({
    primary: { hex: '#F4C2C2' },
    secondary: { hex: '#2A9D8F' },
    accent: { hex: '#111111' },
  });
  assert.notEqual(palette['--publish-body-text'], '#F4C2C2');
  assert.equal(palette['--publish-emphasis-text'], palette['--secondary']);
  assert.equal(palette['--publish-accent-bg'], '#111111');
  assert.equal(palette['--publish-accent-fg'], '#FFFFFF');
});

test('buildBrandConfig derives from plain brand.json fields and preserves CTA settings', () => {
  const config = buildBrandConfig({
    brand: {
      name: 'Sample Bakery',
      persona: { phone: '010-1234-5678' },
      visual: { colors: COLORS },
      cta: { enabled: true, 문구: '상담하기', 연락처: '010-1234-5678' },
      related_posts: { enabled: true },
    },
    existingConfig: { cta: { enabled: false, 문구: '기존 문구' } },
  });
  assert.equal(config.text, 'Sample Bakery');
  assert.equal(config.phone, '010-1234-5678');
  assert.equal(config.cta.문구, '상담하기');
  assert.equal(config.related_posts.enabled, true);
  assert.equal(config.logo, null);
});
