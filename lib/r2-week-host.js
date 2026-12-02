'use strict';

// host an existing week article by article with the
// hostArticleImages contract, and persist article.json the way brands does.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const files = require('./brand-files');
const stamps = require('./step-stamp');
const { hostArticleImages, createR2ImageHost } = require('./r2-image-host');

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const sha256 = body => crypto.createHash('sha256').update(body).digest('hex');

// An existing sidecar is resealed under its own step only when it still proves
// the bytes we read. Absent or already stale stamps are never created/repaired.
function stampState(articleFile, bytes) {
  let marker;
  try { marker = JSON.parse(fs.readFileSync(stamps.markerPathFor(articleFile), 'utf8')); }
  catch (e) { if (e.code === 'ENOENT') return { state: 'none' }; return { state: 'stale' }; }
  const valid = marker && marker.status === 'succeeded' && typeof marker.step === 'string' && marker.step.trim()
    && marker.bytes === bytes.length && marker.sha256 === sha256(bytes);
  return valid ? { state: 'valid', step: marker.step } : { state: 'stale' };
}

/**
 * Host one article and persist hosting fields. Returns the result plus
 * `stamp`: resealed | none | stale-kept | unchanged (nothing written).
 */
async function hostArticleFile({ root, slug, week, article: name, mode = 'dry-run', imageHost }) {
  root = path.resolve(root);
  const workspace = files.articleDir(root, slug, week, name);
  const articleFile = path.join(workspace, 'article.json');
  const snapshot = fs.readFileSync(articleFile);
  const stamp = stampState(articleFile, snapshot);
  const article = files.loadArticle(root, slug, week, name);
  const result = await hostArticleImages({ workspace, article, imageHost, mode });
  if (mode !== 'apply' || !result.changed) return { ...result, stamp: 'unchanged' };
  if (!fs.readFileSync(articleFile).equals(snapshot)) throw new Error('images-host: article changed during hosting; retry current version');
  if (fs.existsSync(stamps.markerPathFor(articleFile)) !== (stamp.state !== 'none')) throw new Error('images-host: article stamp changed during hosting; retry current version');
  files.writeArticle(root, slug, week, name, result.article);
  if (stamp.state === 'valid') stamps.stamp({ filePath: articleFile, step: stamp.step });
  return { ...result, stamp: stamp.state === 'valid' ? 'resealed' : stamp.state === 'none' ? 'none' : 'stale-kept' };
}

function weekArticles(root, slug, week) {
  const weekDir = path.dirname(files.articleDir(root, slug, week, 'probe'));
  return fs.readdirSync(weekDir, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && !entry.isSymbolicLink() && SLUG.test(entry.name)
      && fs.existsSync(path.join(weekDir, entry.name, 'article.json')))
    .map(entry => entry.name).sort();
}

const PROOF_ERROR = /src|reverse proof|UTF-8|base element|source HTML/;
const message = error => String(error && error.message || error).split('\n')[0];

/**
 * Apply hosting to every target article of a week, one at a time.
 * mode: dry-run (default, HEAD only), apply, check. A failing article is
 * reported and left unwritten; others keep their result. Rerun is idempotent.
 */
async function hostWeek({ root, slug, week, mode = 'dry-run', imageHost }) {
  if (!['dry-run', 'apply', 'check'].includes(mode)) throw new Error('images-host: invalid hosting mode');
  root = path.resolve(root);
  const names = weekArticles(root, slug, week);
  // One adapter for the week: missing configuration fails before any article.
  const adapter = imageHost || createR2ImageHost();
  const rows = [];
  for (const name of names) {
    const row = { article: name };
    rows.push(row);
    let article;
    try {
      article = files.loadArticle(root, slug, week, name);
      Object.assign(row, { version: article.version, images: article.files.images.length });
      if (article.published != null) { Object.assign(row, { status: 'skipped', reason: 'published' }); continue; }
      if (article.eligible !== true || article.gate?.passed !== true) { Object.assign(row, { status: 'skipped', reason: 'not-eligible' }); continue; }
      let result;
      if (mode === 'dry-run' && article.files.html_hosted) {
        try { result = await hostArticleFile({ root, slug, week, article: name, mode: 'check', imageHost: adapter }); }
        catch { result = null; }
      }
      if (!result) result = await hostArticleFile({ root, slug, week, article: name, mode, imageHost: adapter });
      if (result.skipped) { Object.assign(row, { status: 'skipped', reason: result.skipped }); continue; }
      const manifestImages = result.manifest?.images || [];
      const upload = result.mode === 'dry-run' ? result.counts.upload
        : result.changed ? new Set(manifestImages.filter(i => !i.skipped_existing).map(i => i.key)).size : 0;
      const skippedExisting = result.mode === 'dry-run' ? result.counts.skipped_existing
        : result.counts.upload_candidates - upload;
      Object.assign(row, {
        status: result.mode === 'dry-run' ? 'would-host' : result.changed ? 'hosted' : 'current',
        replaced_src: result.counts.replaced_src, upload, skipped_existing: skippedExisting, proof: 'ok',
        hosted_html: result.article.files.html_hosted,
        ...(mode === 'apply' ? { stamp: result.stamp } : {}),
      });
    } catch (error) {
      Object.assign(row, { status: 'failed', proof: PROOF_ERROR.test(message(error)) ? 'failed' : 'n/a', error: message(error) });
    }
  }
  const sum = key => rows.reduce((total, row) => total + (Number.isFinite(row[key]) ? row[key] : 0), 0);
  const count = status => rows.filter(row => row.status === status).length;
  const targets = rows.filter(row => row.status !== 'skipped');
  return {
    mode, slug, week, articles: rows,
    totals: {
      articles: rows.length, targets: targets.length,
      images: targets.reduce((total, row) => total + (row.images || 0), 0),
      replaced_src: sum('replaced_src'), upload: sum('upload'), skipped_existing: sum('skipped_existing'),
      would_host: count('would-host'), hosted: count('hosted'), current: count('current'),
      skipped: count('skipped'), failed: count('failed'),
    },
  };
}

function formatWeekTable(result) {
  const header = ['article', 'status', 'images', 'src', 'upload', 'skip', 'proof', 'note'];
  const lines = result.articles.map(row => [row.article, row.status, row.images ?? '-', row.replaced_src ?? '-', row.upload ?? '-',
    row.skipped_existing ?? '-', row.proof ?? '-', row.error || row.reason || row.stamp || ''].map(String));
  const t = result.totals;
  lines.push(['TOTAL', `${t.targets}/${t.articles} targets`, t.images, t.replaced_src, t.upload, t.skipped_existing, '',
    `would-host ${t.would_host} · hosted ${t.hosted} · current ${t.current} · skipped ${t.skipped} · failed ${t.failed}`].map(String));
  const widths = header.map((h, i) => Math.max(h.length, ...lines.map(line => line[i].length)));
  const render = line => line.map((cell, i) => i === line.length - 1 ? cell : cell.padEnd(widths[i])).join('  ').trimEnd();
  return [`images-host --all ${result.slug} ${result.week} (${result.mode})`, render(header), ...lines.map(render)].join('\n') + '\n';
}

module.exports = { hostArticleFile, hostWeek, formatWeekTable };
