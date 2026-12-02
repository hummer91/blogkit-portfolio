'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const files = require('./brand-files');
const stamps = require('./step-stamp');
const { createR2ImageHost } = require('./r2-image-host');

// Measured on the real public domain (smoke 2026-11-07): the zone's Browser
// Cache TTL serves max-age=14400 even though PUT sets 3600.
const CACHE_NOTE = '공개 주소는 캐시 때문에 삭제 뒤 최대 4시간 더 보일 수 있음';
const RECORD = 'image-unpublish.json';
const STEP = 'images-unpublish';
const WEEK = /^\d{4}-W(?:0[1-9]|[1-4]\d|5[0-3])$/;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const IMAGE_NAME = /^[a-f0-9]{64}\.png$/;

function error(message) { throw new Error(`images-unpublish: ${message}`); }

function readJsonFile(file, label) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return null;
  if (stat.isSymbolicLink() || !stat.isFile()) error(`${label} must be a regular file`);
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { error(`${label} is not valid JSON`); }
}

/** Same rule as hostArticleImages: latest themes.json decision for the article's slot. */
function latestDecisionDiscarded(themes, position) {
  const latest = (Array.isArray(themes?.customer_decisions) ? themes.customer_decisions : [])
    .filter(row => Number(row?.slot ?? row?.position) === position).at(-1);
  return latest?.outcome === 'discarded' || latest?.status === 'discarded';
}

function weeksOf(root, slug, week) {
  if (week !== undefined) {
    if (!WEEK.test(week)) error('week must be YYYY-Www');
    return [week];
  }
  const weekly = path.join(path.resolve(root), slug, 'weekly');
  const stat = fs.lstatSync(weekly, { throwIfNoEntry: false });
  if (!stat) return [];
  if (stat.isSymbolicLink() || !stat.isDirectory()) error('weekly must be a real directory');
  return fs.readdirSync(weekly, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && !entry.isSymbolicLink() && WEEK.test(entry.name))
    .map(entry => entry.name).sort();
}

function scanWeek(root, slug, week) {
  // articleDir checks the brand directory and every ancestor for symlinks.
  const weekDir = path.dirname(files.articleDir(root, slug, week, 'probe'));
  const themes = readJsonFile(path.join(weekDir, 'themes.json'), `${week}/themes.json`);
  const articles = [];
  if (!themes || !fs.existsSync(weekDir)) return { themes, articles };
  for (const entry of fs.readdirSync(weekDir, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || !SLUG.test(entry.name)) continue;
    if (!fs.existsSync(path.join(weekDir, entry.name, 'article.json'))) continue;
    const workspace = files.articleDir(root, slug, week, entry.name);
    articles.push({ week, slug: entry.name, workspace, article: files.loadArticle(root, slug, week, entry.name) });
  }
  return { themes, articles };
}

function assertStillTarget(root, slug, target) {
  const weekDir = path.dirname(target.workspace);
  const themes = readJsonFile(path.join(weekDir, 'themes.json'), `${target.week}/themes.json`);
  const article = files.loadArticle(root, slug, target.week, target.slug);
  if (article.position !== target.article.position || !latestDecisionDiscarded(themes, article.position) || article.published != null) {
    error(`${target.week}/${target.slug} decision or publication changed during unpublish; nothing deleted, retry`);
  }
}

function atomicWrite(file, body) {
  const temporary = `${file}.tmp-${process.pid}-${crypto.randomUUID()}`;
  try { fs.writeFileSync(temporary, body, { flag: 'wx', mode: 0o600 }); fs.renameSync(temporary, file); }
  finally { try { fs.unlinkSync(temporary); } catch (e) { if (e.code !== 'ENOENT') throw e; } }
}

/**
 * (decision 3B, command only). Removes every bucket object under
 * {slug}/{week}/{article}/ for articles whose latest themes.json decision is
 * discarded. mode: dry-run (default, list only) | apply. Published discarded
 * articles are refused before any request. article.json is never written; the
 * evidence goes to <article>/image-unpublish.json (stamped images-unpublish).
 * imageHost needs {bucket, list({prefix}), delete({key}), head({key})}.
 */
async function unpublishDiscardedImages({ root, slug, week, mode = 'dry-run', imageHost, now = () => new Date() } = {}) {
  if (!['dry-run', 'apply'].includes(mode)) error('invalid mode');
  if (typeof root !== 'string' || !root) error('root is required');
  if (typeof slug !== 'string' || !SLUG.test(slug)) error('slug is invalid');
  root = path.resolve(root);

  const targets = [];
  let excluded = 0;
  for (const w of weeksOf(root, slug, week)) {
    const { themes, articles } = scanWeek(root, slug, w);
    for (const entry of articles) {
      if (latestDecisionDiscarded(themes, entry.article.position)) targets.push(entry);
      else excluded++;
    }
  }
  const published = targets.filter(target => target.article.published != null);
  if (published.length) error(`published article cannot be unpublished: ${published.map(t => `${t.week}/${t.slug}`).join(', ')}`);

  const adapter = targets.length ? (imageHost || createR2ImageHost()) : imageHost;
  const results = [];
  let changed = false;
  for (const target of targets) {
    const prefix = `${slug}/${target.week}/${target.slug}/`;
    // Filter locally too: never trust the server to have honoured the prefix.
    const keys = [...new Set((await adapter.list({ prefix })).map(row => row.key).filter(key => typeof key === 'string' && key.startsWith(prefix)))].sort();
    const unexpected = keys.filter(key => !IMAGE_NAME.test(key.slice(prefix.length)));
    if (unexpected.length) error(`unexpected object keys under ${prefix}; nothing deleted`);
    const result = { week: target.week, article: target.slug, position: target.article.position, prefix, found: keys.length, keys };
    results.push(result);
    if (mode === 'dry-run') continue;

    const recordFile = path.join(target.workspace, RECORD);
    for (const file of [recordFile, recordFile + stamps.STAMP_SUFFIX]) {
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (stat && (stat.isSymbolicLink() || !stat.isFile())) error('record path must be a regular file');
    }
    const existing = readJsonFile(recordFile, `${target.week}/${target.slug}/${RECORD}`);
    if (existing && (existing.schema_version !== 1 || existing.prefix !== prefix || !Array.isArray(existing.runs))) error(`existing ${RECORD} is not a valid record for ${prefix}`);
    if (!keys.length) {
      result.deleted = 0; result.nothing_to_delete = true; result.verified = true;
      if (existing) { result.record = RECORD; continue; }
    }

    assertStillTarget(root, slug, target);
    for (const key of keys) await adapter.delete({ key });
    const verification = [];
    for (const key of keys) {
      let headStatus;
      try { headStatus = (await adapter.head({ key })) === null ? 404 : 200; } catch { headStatus = 'error'; }
      verification.push({ key, head_status: headStatus });
    }
    const verified = verification.every(row => row.head_status === 404);
    const record = existing || { schema_version: 1, step: STEP, slug, week: target.week, article: target.slug, prefix, runs: [] };
    record.bucket = adapter.bucket;
    record.cache_note = CACHE_NOTE;
    record.runs = [...record.runs, { at: new Date(now()).toISOString(), keys, deleted: keys.length, verification, verified }];
    atomicWrite(recordFile, JSON.stringify(record, null, 2) + '\n');
    stamps.stamp({ filePath: recordFile, step: STEP });
    changed = true;
    Object.assign(result, { deleted: keys.length, verified, record: RECORD });
    if (!verified) error(`objects still present after delete under ${prefix}; see ${RECORD}`);
  }
  return { mode, slug, week: week ?? null, changed, excluded, cache_note: CACHE_NOTE, targets: results };
}

module.exports = { unpublishDiscardedImages, CACHE_NOTE };
