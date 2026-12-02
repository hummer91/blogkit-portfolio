'use strict';
// drafting hosts only the final eligible version; publish-prep blocks missing/stale hosting.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const sharp = require('sharp');
const { runWeeklyDrafts, themeSlug } = require('../../lib/weekly-proposal-drafts');
const { preparePublish } = require('../../lib/be-publish-prep');
const host = require('../../lib/r2-image-host');
const files = require('../../lib/brand-files');
const stamps = require('../../lib/step-stamp');
const lifecycle = require('../../lib/weekly-content-lifecycle');
const { cardImage } = require('../helpers/card-image');

const sha = body => crypto.createHash('sha256').update(body).digest('hex');
const config = { accountId: 'fake-account', accessKeyId: 'fake-key', secretAccessKey: 'fake-secret', bucket: 'images', publicBase: 'https://img.example.test' };
const WEEK = '2026-W37';

async function fakeS3(t) {
  const objects = new Map(), requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks), url = new URL(req.url, 'http://local');
    requests.push({ method: req.method, path: url.pathname });
    if (url.pathname.startsWith('/public/')) {
      const b = objects.get(url.pathname.slice(8));
      if (!b) { res.writeHead(404).end(); return; }
      res.writeHead(200, { 'content-type': 'image/png' }).end(b); return;
    }
    const key = decodeURIComponent(url.pathname.slice('/images/'.length));
    if (req.method === 'PUT') { objects.set(key, body); res.writeHead(200).end(); return; }
    const b = objects.get(key); res.writeHead(b ? 200 : 404, b ? { 'content-length': b.length } : {}).end();
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise(r => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const adapter = host.createR2ImageHost({ config, endpoint: base, fetchImpl: (url, opts) => fetch(String(url).replace(config.publicBase, base + '/public'), opts) });
  return { objects, requests, adapter, puts: () => requests.filter(r => r.method === 'PUT').length };
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'blogkit-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'demo');
  fs.mkdirSync(path.join(dir, 'weekly', WEEK), { recursive: true });
  const persona = Object.fromEntries(['brand_name','business_type','customer_persona','customer_detail','differentiator','persona_age_gender','persona_job','persona_job_detail','personality','style','relationship'].map(key => [key, '차분한 브랜드']));
  const brand = { schema_version: 1, id: 1, slug: 'demo', name: 'Demo', industry: null, description: '브랜드 안내', target_audience: '소상공인', tone_keywords: '차분함', risk_allowlist: null, persona, visual: { colors: { primary: { hex: '#223344' }, secondary: { hex: '#eeeeee' }, accent: { hex: '#77aa88' } }, typography: null, imagery: null }, logo: { selected: { path: 'logo/demo.svg', kind: 'wordmark' } }, cta: { enabled: false, 문구: null, 연락처: null }, related_posts: { enabled: false }, exported_at: '2026-09-09T00:00:00.000Z' };
  const goals = { topic_category: '비즈니스', target_keywords: ['브랜드'], weekly_target: 1, publish_weekdays: ['mon'], publish_time: '10:00', benchmark_urls: [], audiences: [{ definition: '소상공인', pain: '일관성', is_query_type: true, words_use: ['기준'], words_avoid: ['대박'], examples: [] }], audience_matrix: null };
  const themes = { week: WEEK, goal_snapshot: { weekly_target: 1 }, candidates: [], brief: null, themes: [1, 2, 3].map(position => ({ position, slug: `topic-${position}`, keyword: `브랜드 기준 ${position}`, title: `기준 ${position}`, publish_date: '2026-09-14', search_intent: '정보', content_type: '가이드', rationale: '고객 질문', evidence: {}, source: 'candidate' })), approval: { status: 'approved', by: 'editor', at: '2026-09-09T00:00:00.000Z', thread: 'approval-1' }, selection: { slots: [1], by: 'customer', at: '2026-09-09T00:00:00.000Z' }, transitions: [] };
  themes.candidate_version = 'fixture-c1';
  themes.approval.candidate_version = themes.candidate_version;
  themes.approval.candidate_digest = lifecycle.candidateDigest(themes);
  for (const [name, value] of Object.entries({ 'brand.json': brand, 'goals.json': goals, [`weekly/${WEEK}/themes.json`]: themes })) fs.writeFileSync(path.join(dir, name), JSON.stringify(value));
  fs.writeFileSync(path.join(dir, 'tone-guide.md'), '# 톤 가이드\n차분하고 구체적으로 설명합니다. 과장하지 않습니다.');
  fs.mkdirSync(path.join(dir, 'assets/logo'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'assets/logo/demo.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="#223344"/></svg>');
  const workspace = position => path.join(dir, 'weekly', WEEK, themeSlug(themes.themes[position - 1]));
  return { root, dir, themes, workspace, options: { root, slug: 'demo', week: WEEK } };
}

function adapters(events, { errors = 0, image } = {}) {
  return {
    invoke: async (request, meta) => {
      if (typeof request === 'string' && meta?.axis) return meta.axis === 'brand_tone' ? { score: 92, highlights: [], recommendations: [] } : { verdict: 'pass', needs_review: false, reasons: [], fixes: [] };
      events.push(`invoke:${request.step}`);
      if (request.step === 'BE-32') return { errors, report: `ERROR ${errors}` };
      // BE-61 contract unchanged: workspace-relative image paths.
      if (request.step === 'BE-61') return `<html><body><h1>${request.context.theme.title}</h1><p>설명</p><img src="${request.context.imagePaths[0]}" alt="카드"></body></html>`;
      if (request.step === 'BE-73') return { passed: true, report: '최종 검수 완료' };
      return `# ${request.step}\n브랜드 기준을 차분하게 설명합니다.`;
    },
    generateImage: async () => image || cardImage(),
    gate: async () => ({ passed: true, status: 'ready_for_publish', verdict: { threshold: 80, axes: [], needs_review: false }, failed_axes: [], remediation: [] }),
  };
}

function recording(adapter, events) {
  return { ...adapter, head: a => adapter.head(a), verify: a => adapter.verify(a), host: async a => { events.push(`host:${a.key}`); return adapter.host(a); } };
}

// Same pixels, different PNG bytes: a "changed picture" that still passes BE-71 geometry.
async function changedCard() {
  const base = await cardImage();
  return { html: base.html, buffer: await sharp(base.buffer).png({ compressionLevel: 0 }).toBuffer() };
}

function useDecision(f, article) {
  f.themes.customer_decisions = [{ slot: 1, outcome: 'used', by: 'customer', at: '2026-09-14T01:00:00Z', thread: 'fixture:choice', article_version: article.version, article_digest: article.content_digest }];
  files.writeThemes(f.root, 'demo', WEEK, f.themes);
}

test('missing R2 configuration stops before any model invoke or output (real default, no adapter skip)', async t => {
  const f = fixture(t), events = [];
  const saved = { HOME: process.env.HOME, ...Object.fromEntries(Object.keys(process.env).filter(k => k.startsWith('R2_')).map(k => [k, process.env[k]])) };
  process.env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'blogkit-home-'));
  for (const k of Object.keys(saved)) if (k.startsWith('R2_')) delete process.env[k];
  try {
    await assert.rejects(runWeeklyDrafts({ ...f.options, ...adapters(events) }), /R2|configuration/i);
  } finally {
    fs.rmSync(process.env.HOME, { recursive: true, force: true });
    for (const [k, v] of Object.entries(saved)) process.env[k] = v;
  }
  assert.equal(events.length, 0);
  assert.deepEqual(fs.readdirSync(path.join(f.dir, 'weekly', WEEK)), ['themes.json']);
  await assert.rejects(runWeeklyDrafts({ ...f.options, ...adapters(events), imageHost: { provider: 'cloudflare-r2' } }), /imageHost/);
  assert.equal(events.length, 0);
});

test('eligible final versions are hosted after all gates, right before article.json; digest unchanged', async t => {
  const f = fixture(t), s = await fakeS3(t), events = [];
  const result = await runWeeklyDrafts({ ...f.options, ...adapters(events), imageHost: recording(s.adapter, events) });
  assert.equal(result.articles.length, 3);
  assert.equal(s.puts(), 3, 'one PUT per article key');
  // Hosting for article 1 happens after its final QA and before article 2 starts.
  const firstHost = events.findIndex(e => e.startsWith('host:'));
  assert.ok(firstHost > events.indexOf('invoke:BE-73'));
  assert.ok(firstHost < events.indexOf('invoke:BE-11', 1));
  for (const position of [1, 2, 3]) {
    const workspace = f.workspace(position);
    const stored = JSON.parse(fs.readFileSync(path.join(workspace, 'article.json'), 'utf8'));
    assert.equal(stored.files.html_hosted, stored.files.html.replace(/\.html$/, '_r2.html'));
    assert.equal(stored.files.image_hosting_manifest, stored.files.html.replace(/\.html$/, '_r2.json'));
    const png = fs.readFileSync(path.join(workspace, stored.files.images[0]));
    const slug = path.basename(workspace);
    assert.deepEqual(stored.files.image_hosting.map(r => r.url), [`https://img.example.test/demo/${WEEK}/${slug}/${sha(png)}.png`]);
    const hosted = fs.readFileSync(path.join(workspace, stored.files.html_hosted), 'utf8');
    assert.ok(hosted.includes(stored.files.image_hosting[0].url));
    assert.equal(hosted.replace(stored.files.image_hosting[0].url, stored.files.images[0]), fs.readFileSync(path.join(workspace, stored.files.html), 'utf8'));
    assert.equal(stored.content_digest, lifecycle.articleContentDigest(workspace, stored), 'hosting keys stay outside content_digest');
    assert.equal(stored.version_history[0].content_digest, stored.content_digest);
    files.validateArticle(stored);
    host.verifyHostedArticle({ workspace, article: stored });
    assert.deepEqual(result.articles[position - 1].files.image_hosting, stored.files.image_hosting);
  }
});

test('ineligible versions are written without hosting and make no bucket requests', async t => {
  const f = fixture(t), s = await fakeS3(t);
  const result = await runWeeklyDrafts({ ...f.options, ...adapters([], { errors: 1 }), imageHost: s.adapter });
  assert.equal(result.articles[0].eligible, false);
  assert.equal(s.requests.length, 0);
  const stored = files.loadArticle(f.root, 'demo', WEEK, 'topic-1');
  assert.equal(stored.files.html_hosted, undefined);
  assert.equal(fs.readdirSync(path.join(f.workspace(1), '07.publish')).some(n => n.includes('_r2')), false);
});

test('interrupted runs upload nothing (BE-71 block, late step failure)', async t => {
  const f = fixture(t), s = await fakeS3(t), image = await cardImage();
  const short = { ...image, html: image.html.replace('.card{display:flex;', '.card{height:261px;display:flex;') };
  await assert.rejects(runWeeklyDrafts({ ...f.options, ...adapters([], { image: short }), imageHost: s.adapter }), /BE-71 card geometry BLOCK/);
  const a = adapters([]);
  await assert.rejects(runWeeklyDrafts({ ...f.options, ...a, invoke: async (r, m) => { if (r.step === 'BE-73') throw new Error('stopped'); return a.invoke(r, m); }, imageHost: s.adapter }), /stopped/);
  assert.equal(s.requests.length, 0);
  assert.equal(fs.existsSync(path.join(f.workspace(1), 'article.json')), false);
});

test('revised runs re-host: unchanged picture is not re-uploaded, links move to the new version, history keeps old hosting', async t => {
  const f = fixture(t), s = await fakeS3(t);
  const first = await runWeeklyDrafts({ ...f.options, ...adapters([]), imageHost: s.adapter });
  assert.equal(s.puts(), 3);
  const second = await runWeeklyDrafts({ ...f.options, ...adapters([]), imageHost: s.adapter });
  assert.equal(s.puts(), 3, 'same bytes -> same key -> HEAD skip');
  const [a1, a2] = [first.articles[0], second.articles[0]];
  assert.equal(a2.version, 'v01.2');
  assert.notEqual(a2.files.html_hosted, a1.files.html_hosted);
  assert.equal(a2.files.image_hosting[0].url, a1.files.image_hosting[0].url);
  assert.ok(fs.readFileSync(path.join(f.workspace(1), a2.files.html_hosted), 'utf8').includes(a2.files.image_hosting[0].url));
  const superseded = a2.version_history.find(h => h.kind === 'superseded');
  assert.deepEqual(superseded.files, a1.files, 'previous files incl. html_hosted/image_hosting are preserved');
  assert.ok(fs.existsSync(path.join(f.workspace(1), a1.files.html_hosted)), 'old hosted HTML stays on disk');
  const third = await runWeeklyDrafts({ ...f.options, ...adapters([], { image: await changedCard() }), imageHost: s.adapter });
  assert.equal(s.puts(), 6, 'changed picture uploads once per article');
  const a3 = third.articles[0];
  assert.notEqual(a3.files.image_hosting[0].url, a2.files.image_hosting[0].url);
  assert.ok(fs.readFileSync(path.join(f.workspace(1), a3.files.html_hosted), 'utf8').includes(a3.files.image_hosting[0].url));
  assert.deepEqual(a3.version_history.filter(h => h.kind === 'superseded').map(h => h.files.html_hosted), [a1.files.html_hosted, a2.files.html_hosted]);
});

test('revision of a legacy article without hosting stays backward compatible', async t => {
  const f = fixture(t), s = await fakeS3(t);
  const first = await runWeeklyDrafts({ ...f.options, ...adapters([]), imageHost: s.adapter });
  const legacy = { ...first.articles[0], files: { ...first.articles[0].files } };
  for (const key of ['html_hosted', 'image_hosting', 'image_hosting_manifest']) delete legacy.files[key];
  files.writeArticle(f.root, 'demo', WEEK, 'topic-1', legacy);
  assert.equal(files.loadArticle(f.root, 'demo', WEEK, 'topic-1').files.html_hosted, undefined);
  const second = await runWeeklyDrafts({ ...f.options, ...adapters([]), imageHost: s.adapter });
  assert.deepEqual(second.articles[0].version_history.find(h => h.kind === 'superseded').files, legacy.files);
  assert.ok(second.articles[0].files.html_hosted);
});

test('publish-prep blocks missing or stale hosting with the command to run, and passes when current', async t => {
  const f = fixture(t), s = await fakeS3(t);
  const result = await runWeeklyDrafts({ ...f.options, ...adapters([]), imageHost: s.adapter });
  const article = result.articles[0], workspace = f.workspace(1);
  const digestBefore = article.content_digest;
  useDecision(f, article);
  assert.equal(preparePublish(f.options).articles.length, 1);
  const command = new RegExp(`blogkit images-host --root .* --slug demo --week ${WEEK} --article topic-1 --apply`);

  // (a) current version without hosting (legacy or forgotten images-host)
  const bare = { ...article, files: { ...article.files } };
  for (const key of ['html_hosted', 'image_hosting', 'image_hosting_manifest']) delete bare.files[key];
  files.writeArticle(f.root, 'demo', WEEK, 'topic-1', bare);
  assert.throws(() => preparePublish(f.options), command);
  files.writeArticle(f.root, 'demo', WEEK, 'topic-1', article);
  assert.equal(preparePublish(f.options).articles.length, 1);

  // (b) ledger sha != local PNG: article.json image_hosting row, then the manifest row
  const row = article.files.image_hosting[0], fake = 'f'.repeat(64);
  const wrongRow = { ...row, sha256: fake, key: row.key.replace(row.sha256, fake), url: row.url.replace(row.sha256, fake) };
  files.writeArticle(f.root, 'demo', WEEK, 'topic-1', { ...article, files: { ...article.files, image_hosting: [wrongRow] } });
  assert.throws(() => preparePublish(f.options), command);
  files.writeArticle(f.root, 'demo', WEEK, 'topic-1', article);
  const manifestPath = path.join(workspace, article.files.image_hosting_manifest), manifest = fs.readFileSync(manifestPath);
  const wrongManifest = JSON.parse(manifest); wrongManifest.images[0].sha256 = fake;
  fs.writeFileSync(manifestPath, JSON.stringify(wrongManifest, null, 2) + '\n'); stamps.stamp({ filePath: manifestPath, step: 'images-host' });
  assert.throws(() => preparePublish(f.options), command);
  fs.writeFileSync(manifestPath, manifest); stamps.stamp({ filePath: manifestPath, step: 'images-host' });
  assert.equal(preparePublish(f.options).articles.length, 1);

  // (c) hosted HTML differs outside src (re-stamped, ledger sha updated): equality proof fails
  const hostedPath = path.join(workspace, article.files.html_hosted), hosted = fs.readFileSync(hostedPath);
  const tampered = Buffer.from(hosted.toString('utf8').replace('<p>설명</p>', '<p>바뀐 설명</p>'));
  fs.writeFileSync(hostedPath, tampered); stamps.stamp({ filePath: hostedPath, step: 'images-host' });
  fs.writeFileSync(manifestPath, JSON.stringify({ ...JSON.parse(manifest), hosted_html: { path: article.files.html_hosted, sha256: sha(tampered) } }, null, 2) + '\n'); stamps.stamp({ filePath: manifestPath, step: 'images-host' });
  assert.throws(() => preparePublish(f.options), command);
  fs.writeFileSync(hostedPath, hosted); stamps.stamp({ filePath: hostedPath, step: 'images-host' });
  fs.writeFileSync(manifestPath, manifest); stamps.stamp({ filePath: manifestPath, step: 'images-host' });

  // (d) hosting recorded for a previous version only
  files.writeArticle(f.root, 'demo', WEEK, 'topic-1', { ...article, files: { ...article.files, html_hosted: 'x/old_r2.html', image_hosting_manifest: 'x/old_r2.json' } });
  assert.throws(() => preparePublish(f.options), command);
  files.writeArticle(f.root, 'demo', WEEK, 'topic-1', article);

  const ready = preparePublish(f.options).articles[0];
  assert.equal(ready.content_digest, digestBefore);
  assert.equal(lifecycle.articleContentDigest(workspace, ready), digestBefore, 'content_digest and customer decision binding unchanged');
});

test('drafted articles stay consistent with the images-host CLI (--check, idempotent --apply)', async t => {
  const f = fixture(t), s = await fakeS3(t);
  await runWeeklyDrafts({ ...f.options, ...adapters([]), imageHost: s.adapter });
  const { main } = require('../../bin/blogkit');
  const args = ['images-host', '--root', f.root, '--slug', 'demo', '--week', WEEK, '--article', 'topic-1'];
  const before = fs.readFileSync(path.join(f.workspace(1), 'article.json'));
  const out = process.stdout.write; process.stdout.write = () => true;
  try {
    assert.equal((await main([...args, '--check'], { imageHost: s.adapter })).changed, false);
    assert.equal((await main([...args, '--apply'], { imageHost: s.adapter })).changed, false);
  } finally { process.stdout.write = out; }
  assert.deepEqual(fs.readFileSync(path.join(f.workspace(1), 'article.json')), before);
  assert.equal(s.puts(), 3);
});

test('src resolution: HTML-relative first, workspace-relative only as a declared-image fallback', async t => {
  const f = fixture(t), workspace = f.workspace(1);
  fs.mkdirSync(path.join(workspace, '07.publish'), { recursive: true }); fs.mkdirSync(path.join(workspace, '05.optimize'));
  const png = (await cardImage()).buffer;
  fs.writeFileSync(path.join(workspace, '05.optimize/a.png'), png);
  const article = { keyword: 'k', title: 't', position: 1, publish_date: '2026-09-14', version: 'v01.1', gate: { passed: true, status: 'ready', verdict: null, failed_axes: [], remediation: [] }, factcheck: { errors: 0 }, eligible: true, eligibility_reason: 'ok', files: { draft: null, polish: null, html: '07.publish/a.html', images: ['05.optimize/a.png'] }, published: null };
  const run = async html => { fs.writeFileSync(path.join(workspace, article.files.html), html); stamps.stamp({ filePath: path.join(workspace, article.files.html), step: 'BE-61' }); return host.hostArticleImages({ workspace, article, imageHost: require('../helpers/memory-image-host').memoryImageHost() }); };
  for (const html of ['<img src="../05.optimize/a.png">', '<img src="05.optimize/a.png">', '<img src="./05.optimize/a.png">']) {
    const r = await run(html);
    assert.equal(r.manifest.replaced_src_count, 1);
    host.verifyHostedArticle({ workspace, article: r.article });
  }
  for (const html of ['<img src="05.optimize/b.png">', '<img src="../../05.optimize/a.png">', '<img src="07.publish/../05.optimize/a.png">', '<img src="https://img.example.test/a.png">']) {
    await assert.rejects(run(html), /src|escapes/);
  }
});
