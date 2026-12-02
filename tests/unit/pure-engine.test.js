'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');

const topicScoring = require('../../lib/topic-scoring');
const naverRecon = require('../../lib/naver-recon');
const rankTracker = require('../../lib/rank-tracker');
const keywordResearch = require('../../lib/keyword-research');
const proposals = require('../../lib/theme-candidate-proposals');

describe('pure engine ports', () => {
  test('topic scoring keeps duplicate and survivor semantics', () => {
    const out = topicScoring.scoreCandidates([
      { keyword: '이미 쓴 글' }, { keyword: '새 글' },
    ], { publishedKeywords: ['이미 쓴 글'], plannedKeywords: [] });
    assert.equal(out[0].cut, 'duplicate');
    assert.equal(out[1].cut, null);
  });

  test('naver recon exposes deterministic unavailable branch without credentials', async () => {
    const result = await naverRecon.reconKeywords(['새 키워드'], { clientId: '', clientSecret: '' });
    assert.equal(result.available, false);
    assert.equal(result.results[0].recon, null);
  });

  test('rank tracker persists append-only file and exposes latest contract', async (t) => {
    const fs = require('node:fs');
    const os = require('node:os');
    const path = require('node:path');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'blogkit-ranks-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    fs.mkdirSync(path.join(root, 'sample-bakery'));
    fs.writeFileSync(path.join(root, 'sample-bakery', 'brand.json'), JSON.stringify({ id: 1, slug: 'sample-bakery', name: 'Sample Bakery' }));
    await rankTracker.trackRanks({ brandsRoot: root, brandSlug: 'sample-bakery', calendar: [{ keyword: 'k' }], blogId: 'ours', scrape: async () => [{ rank: 4, url: 'https://blog.naver.com/ours/1' }] });
    assert.equal(rankTracker.getLatestRank({ brandsRoot: root }, 'sample-bakery', 'k').rank, 4);
    assert.equal(rankTracker.getRankHistory({ brandsRoot: root }, 'sample-bakery', 'k').length, 1);
  });

  test('keyword discovery and candidate proposal accept injected AI only', async () => {
    const goal = { topic_category: 'IT', target_keywords: ['컴퓨터'], weekly_target: 1 };
    const discovered = await keywordResearch.discoverKeywords({ blogGoal: goal, count: 1, invoke: async () => JSON.stringify([{ keyword: '컴퓨터 입문', search_intent: '정보형' }]) });
    assert.equal(discovered[0].content_type, '정보');
    const proposed = await proposals.proposeCandidates({
      candidates: [{ keyword: '컴퓨터 입문', score: 50, cut: null, recon: null, flags: ['unverified'] }], blogGoal: goal,
      invoke: async () => JSON.stringify([{ title: '입문', description: '설명', keywords: ['컴퓨터 입문'], rationale: '근거' }]),
    });
    assert.equal(proposed[0].evidence.unverified, true);
  });
});

test('AI entrypoints require an explicit provider and have no hidden process fallback', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '../../lib/keyword-research.js'), 'utf8'), /require\('child_process'\)/);
  await assert.rejects(keywordResearch.discoverKeywords({ blogGoal: {topic_category: 'IT', target_keywords: ['computer']} }), /invoke.*required/i);
  await assert.rejects(proposals.proposeCandidates({candidates: [{keyword: 'new', cut: null}]}), /invoke.*required/i);
  await assert.rejects(require('../../lib/topic-brief').buildTopicBrief({}), /invoke.*required/i);
});

test('brief missing provider rejects rather than hiding setup errors as an empty narrative', async () => {
  await assert.rejects(require('../../lib/topic-brief').buildTopicBrief({}), /invoke.*required/i);
});
