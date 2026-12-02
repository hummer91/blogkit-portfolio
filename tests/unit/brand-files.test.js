'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const brandFiles = require('../../lib/brand-files');

const SOURCE = path.join(__dirname, '..', 'fixtures', 'sample-bakery');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'blogkit-brand-files-'));
  fs.cpSync(SOURCE, path.join(root, 'sample-bakery'), { recursive: true });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

describe('brand-files shared loader contract', () => {
  test('reads and validates the five file shapes', (t) => {
    const root = fixture(t);
    assert.equal(brandFiles.readBrand(root, 'sample-bakery').slug, 'sample-bakery');
    assert.equal(brandFiles.readGoals(root, 'sample-bakery').weekly_target, 2);
    assert.match(brandFiles.readToneGuide(root, 'sample-bakery'), /담백한 설명/);
    assert.equal(brandFiles.readThemes(root, 'sample-bakery', '2026-W33').week, '2026-W33');
    assert.equal(brandFiles.readArticle(root, 'sample-bakery', '2026-W33', 'sourdough-storage').keyword, '천연발효빵 보관법');
  });

  test('writes only engine-owned themes and article files', (t) => {
    const root = fixture(t);
    const themes = {
      week: '2026-W34', goal_snapshot: { weekly_target: 1 }, candidates: [], brief: null,
      themes: [], approval: { status: 'candidates' }, selection: { slots: [] }, transitions: [],
    };
    const savedThemes = brandFiles.writeThemes(root, 'sample-bakery', '2026-W34', themes);
    assert.equal(savedThemes.week, '2026-W34');
    assert.deepEqual(brandFiles.readThemes(root, 'sample-bakery', '2026-W34'), themes);
    const article = {
      keyword: '테스트 키워드', title: '테스트 제목', position: 1, publish_date: '2026-08-24', version: 'v01.1',
      gate: { passed: false, status: 'pending', verdict: null, failed_axes: [], remediation: [] },
      factcheck: { errors: 0 }, eligible: false, eligibility_reason: 'pending',
      files: { draft: null, polish: null, html: null, images: [] }, published: null,
    };
    brandFiles.writeArticle(root, 'sample-bakery', '2026-W34', 'test-topic', article);
    assert.deepEqual(brandFiles.readArticle(root, 'sample-bakery', '2026-W34', 'test-topic'), article);
    assert.equal(fs.existsSync(path.join(root, 'sample-bakery', 'brand.json')), true);
  });

  test('rejects missing required input and malformed schema', (t) => {
    const root = fixture(t);
    fs.rmSync(path.join(root, 'sample-bakery', 'goals.json'));
    assert.throws(() => brandFiles.readGoals(root, 'sample-bakery'), /missing|required|goals/i);
    fs.writeFileSync(path.join(root, 'sample-bakery', 'brand.json'), JSON.stringify({ schema_version: 1, slug: 'wrong' }));
    assert.throws(() => brandFiles.readBrand(root, 'sample-bakery'), /invalid|required|brand/i);
  });

  test('rejects traversal, invalid slug/week/theme, and symlinked brand directory', (t) => {
    const root = fixture(t);
    for (const args of [
      [root, '../sample-bakery'], [root, 'sample-bakery/../other'], [root, 'sample-bakery', '../2026-W33'],
    ]) {
      assert.throws(() => {
        if (args.length === 2) return brandFiles.readBrand(...args);
        return brandFiles.readThemes(args[0], args[1], args[2]);
      }, /path|slug|week|safe|invalid/i);
    }
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'blogkit-outside-'));
    t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
    fs.symlinkSync(outside, path.join(root, 'linked'));
    assert.throws(() => brandFiles.readBrand(root, 'linked'), /symlink|unsafe|path/i);
  });
});

test('aliases, nullable goals, normalized original audience schema and future article path', (t) => {
 const root = fixture(t);
 assert.equal(brandFiles.loadBrand(root, 'sample-bakery').slug, 'sample-bakery');
 assert.equal(typeof brandFiles.loadToneGuide(root, 'sample-bakery'), 'string');
 const goals = brandFiles.readGoals(root, 'sample-bakery');
 goals.publish_time = null; goals.audience_matrix = null;
 goals.audiences[0].is_query_type = 'true'; goals.audiences[0].words_use = 'one, two';
 fs.writeFileSync(path.join(root, 'sample-bakery', 'goals.json'), JSON.stringify(goals));
 assert.deepEqual(brandFiles.loadGoals(root, 'sample-bakery').audiences[0].words_use, ['one', 'two']);
 assert.equal(brandFiles.articleDir(root, 'sample-bakery', '2026-W35', 'new-topic'), path.join(root, 'sample-bakery', 'weekly', '2026-W35', 'new-topic'));
});
test('rejects intermediate symlinks for reads and future article paths', (t) => {
 const root = fixture(t);
 fs.renameSync(path.join(root, 'sample-bakery', 'weekly'), path.join(root, 'saved'));
 fs.symlinkSync(path.join(root, 'saved'), path.join(root, 'sample-bakery', 'weekly'));
 assert.throws(() => brandFiles.readThemes(root, 'sample-bakery', '2026-W33'), /symlink|symbolic|unsafe/i);
 assert.throws(() => brandFiles.articleDir(root, 'sample-bakery', '2026-W35', 'new-topic'), /symlink|symbolic|unsafe/i);
});
