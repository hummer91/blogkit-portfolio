'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { buildTopicInputPacket, formatPacketForPrompt } = require('../../lib/topic-input-packet');
const { runWeeklyTopicScout } = require('../../lib/weekly-topic-scout');

const SOURCE = path.join(__dirname, '..', 'fixtures', 'sample-bakery');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'blogkit-engine-'));
  fs.cpSync(SOURCE, path.join(root, 'sample-bakery'), { recursive: true });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

describe('file-only topic packet', () => {
  test('uses root+slug, scans weekly files, and includes latest file rank signals', async (t) => {
    const root = fixture(t);
    const weekDir = path.join(root, 'sample-bakery', 'weekly', '2026-W32', 'published-topic');
    fs.mkdirSync(weekDir, { recursive: true });
    fs.writeFileSync(path.join(root, 'sample-bakery', 'weekly', '2026-W32', 'themes.json'), JSON.stringify({
      week: '2026-W32', goal_snapshot: { weekly_target: 1 }, candidates: [], brief: null,
      themes: [{ keyword: '이미 발행한 파일 키워드', title: '제목', position: 1, publish_date: '2026-08-03', search_intent: '정보형', content_type: '정보', rationale: '', evidence: null, source: 'candidate' }],
      approval: { status: 'approved' }, selection: { slots: [] }, transitions: [],
    }));
    fs.writeFileSync(path.join(weekDir, 'article.json'), JSON.stringify({
      keyword: '이미 발행한 파일 키워드', title: '제목', position: 1, publish_date: '2026-08-03', version: 'v01.1',
      gate: { passed: true, status: 'ready_for_publish', verdict: null, failed_axes: [], remediation: [] },
      factcheck: { errors: 0 }, eligible: true, eligibility_reason: 'ok', files: { draft: null, polish: null, html: null, images: [] },
      published: { post_url: 'https://blog.naver.com/example/1', at: '2026-08-04T00:00:00Z' },
    }));
    const packet = await buildTopicInputPacket({ root, slug: 'sample-bakery' }, { week: '2026-W34' });
    assert.equal(packet.goal.topic_category, '음식·레시피');
    assert.deepEqual(packet.publishedKeywords, ['이미 발행한 파일 키워드']);
    assert.ok(packet.plannedKeywords.includes('천연발효빵 보관법'));
    assert.deepEqual(packet.perfTop, []);
    assert.deepEqual(packet.perfBottom, []);
    assert.equal(formatPacketForPrompt(packet).includes('이미 발행한 파일 키워드'), true);
  });
});

describe('weekly-topic-scout direct run API', () => {
  test('discovers candidates and writes themes.json without DB/server', async (t) => {
    const root = fixture(t);
    const calls = [];
    const invoke = async (prompt) => {
      calls.push(prompt);
      if (calls.length === 2) {
        return JSON.stringify([{ title: '파일 기반 글감', description: '설명', keywords: ['파일 기반 블로그'], rationale: '파일 근거' }]);
      }
      if (calls.length === 3) return JSON.stringify({ narrative: '정찰 결과를 확인했고 승인 후보를 정리했습니다. 운영진 승인을 기다립니다.' });
      return JSON.stringify([{ keyword: '파일 기반 블로그', search_intent: '정보형' }]);
    };
    const result = await runWeeklyTopicScout({
      root, slug: 'sample-bakery', week: '2026-W34', invoke,
      recon: async () => ({ available: false, results: [] }),
    });
    assert.equal(result.ok, true);
    assert.equal(result.path, 'weekly/2026-W34/themes.json');
    assert.equal(calls.length, 3);
    const saved = JSON.parse(fs.readFileSync(path.join(root, 'sample-bakery', result.path), 'utf8'));
    assert.equal(saved.week, '2026-W34');
    assert.equal(saved.approval.status, 'candidates');
    assert.equal(saved.candidates[0].title, '파일 기반 글감');
    assert.equal(saved.themes[0].keyword, '파일 기반 블로그');
    assert.equal(saved.themes[0].publish_date, '2026-08-17');
  });

  test('fails before writing when required brand input is missing or path escapes', async (t) => {
    const root = fixture(t);
    fs.rmSync(path.join(root, 'sample-bakery', 'brand.json'));
    await assert.rejects(runWeeklyTopicScout({ root, slug: 'sample-bakery', week: '2026-W34', invoke: async () => '[]' }), /brand|required|missing/i);
    await assert.rejects(runWeeklyTopicScout({ root, slug: '../sample-bakery', week: '2026-W34', invoke: async () => '[]' }), /path|slug|safe|invalid/i);
    assert.equal(fs.existsSync(path.join(root, 'sample-bakery', 'weekly', '2026-W34', 'themes.json')), false);
  });
});

test('latest ranks feed packet and prompts', async (t) => {
  const root = fixture(t);
  const ranks = require('../../lib/rank-tracker');
  for (const [keyword, rank, checked_at] of [['winner', 45, '2026-08-01'], ['winner', 2, '2026-08-02'], ['loser', 50, '2026-08-02']]) {
    ranks.saveRankSnapshot({brandsRoot: root}, 'sample-bakery', {keyword, rank, found: true, checked_at});
  }
  const packet = await buildTopicInputPacket({root, slug: 'sample-bakery'}, {week: '2026-W34'});
  assert.equal(packet.perfTop[0].keyword, 'winner');
  assert.equal(packet.perfTop[0].rank, 2);
  assert.equal(packet.perfBottom[0].keyword, 'loser');
  assert.match(formatPacketForPrompt(packet), /winner/);
});
