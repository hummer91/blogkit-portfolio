'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sharp = require('sharp');
const stamps = require('./step-stamp');

const sha256 = body => crypto.createHash('sha256').update(body).digest('hex');
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();
const encode = value => encodeURIComponent(value).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
function error(message) { throw new Error(`images-host: ${message}`); }

/** AWS SigV4, S3 canonical URI (no path normalization); production region is auto. */
function signV4({ method, url, headers = {}, body = Buffer.alloc(0), accessKeyId, secretAccessKey, region = 'auto', now = new Date() }) {
  const target = new URL(url);
  const date = new Date(now).toISOString().replace(/[:-]|\.\d{3}/g, '');
  const signed = Object.fromEntries(Object.entries(headers).map(([key, value]) => [key.toLowerCase(), String(value).trim().replace(/\s+/g, ' ')]));
  signed.host = target.host;
  signed['x-amz-date'] = date;
  signed['x-amz-content-sha256'] = sha256(body);
  const names = Object.keys(signed).sort();
  const query = [...target.searchParams].map(([k, v]) => [encode(k), encode(v)]).sort((a, b) => compare(a[0], b[0]) || compare(a[1], b[1])).map(pair => pair.join('=')).join('&');
  const uri = target.pathname.split('/').map(segment => encode(decodeURIComponent(segment))).join('/');
  const canonical = [method, uri, query, names.map(key => `${key}:${signed[key]}\n`).join(''), names.join(';'), sha256(body)].join('\n');
  const scope = `${date.slice(0, 8)}/${region}/s3/aws4_request`;
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${secretAccessKey}`, date.slice(0, 8)), region), 's3'), 'aws4_request');
  const signature = hmac(signingKey, `AWS4-HMAC-SHA256\n${date}\n${scope}\n${sha256(canonical)}`).toString('hex');
  return { ...signed, authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}` };
}

function validateConfig(value) {
  if (!value || ['accountId', 'accessKeyId', 'secretAccessKey', 'bucket', 'publicBase'].some(key => typeof value[key] !== 'string' || !value[key].trim())) error('incomplete R2 configuration');
  if (!/^[a-zA-Z0-9-]+$/.test(value.accountId) || !/^[a-z0-9][a-z0-9.-]*$/.test(value.bucket)) error('invalid R2 configuration');
  let base;
  try { base = new URL(value.publicBase); } catch { error('invalid R2 public base configuration'); }
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) error('invalid R2 public base configuration');
  return { ...value, publicBase: base.href.replace(/\/$/, '') };
}

/** Read credentials without shell evaluation. Never return this object in CLI output. */
function loadR2Config({ env = process.env, configFile = path.join(os.homedir(), '.config/blogkit/r2.env') } = {}) {
  const names = { accountId: 'R2_ACCOUNT_ID', accessKeyId: 'R2_ACCESS_KEY_ID', secretAccessKey: 'R2_SECRET_ACCESS_KEY', bucket: 'R2_BUCKET', publicBase: 'R2_PUBLIC_BASE_URL' };
  const values = {};
  if (Object.values(names).some(name => !env[name])) {
    let raw;
    try {
      const stat = fs.lstatSync(configFile);
      if (stat.isSymbolicLink() || !stat.isFile() || (stat.mode & 0o777) !== 0o600) error('R2 configuration file must have mode 600 and be a regular file');
      raw = fs.readFileSync(configFile, 'utf8');
    } catch (e) {
      if (e.code !== 'ENOENT') error('R2 configuration file unavailable or mode is not 600');
    }
    for (const line of (raw || '').split(/\r?\n/)) {
      if (!line.trim() || line.trim().startsWith('#')) continue;
      const match = /^(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line.trim());
      if (!match || !Object.values(names).includes(match[1])) error('invalid R2 configuration file');
      let value = match[2];
      if (/^["']/.test(value)) {
        if (value.at(-1) !== value[0]) error('invalid R2 configuration file');
        value = value.slice(1, -1);
      }
      values[match[1]] = value;
    }
  }
  return validateConfig(Object.fromEntries(Object.entries(names).map(([key, name]) => [key, env[name] || values[name]])));
}

function assertKey(key) {
  if (typeof key !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*\/\d{4}-W(?:0[1-9]|[1-4]\d|5[0-3])\/[a-z0-9]+(?:-[a-z0-9]+)*\/[a-f0-9]{64}\.png$/.test(key)) error('invalid image key');
  return key;
}
async function validatePng(body) {
  if (!Buffer.isBuffer(body) || !body.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) error('invalid PNG signature');
  try { const meta = await sharp(body).metadata(); if (meta.format !== 'png' || !meta.width || !meta.height) error('invalid PNG metadata'); }
  catch { error('invalid PNG metadata'); }
}
function decodeXml(value) {
  return value.replace(/&#(x[0-9a-f]+|\d+);|&(amp|lt|gt|quot|apos);/gi, (full, number, name) => {
    if (number) { const code = number[0].toLowerCase() === 'x' ? parseInt(number.slice(1), 16) : Number(number); return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full; }
    return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[name.toLowerCase()];
  });
}

/** S3 effects adapter. Credentials stay inside this closure, including on failures. */
function createR2ImageHost({ config = loadR2Config(), endpoint, fetchImpl = globalThis.fetch, now = () => new Date() } = {}) {
  const settings = validateConfig(config);
  const origin = endpoint || `https://${settings.accountId}.r2.cloudflarestorage.com`;
  const publicUrl = key => `${settings.publicBase}/${assertKey(key)}`;
  async function request(method, key, { body, headers, query } = {}) {
    const target = new URL(`${origin}/${encode(settings.bucket)}/${key ? assertKey(key).split('/').map(encode).join('/') : ''}`);
    if (query) target.search = new URLSearchParams(query).toString();
    try {
      return await fetchImpl(target.href, { method, headers: signV4({ method, url: target, body, headers, accessKeyId: settings.accessKeyId, secretAccessKey: settings.secretAccessKey, now: now() }), ...(body ? { body } : {}), redirect: 'error', signal: AbortSignal.timeout(30000) });
    } catch { error(`R2 ${method} request failed`); }
  }
  async function head({ key }) {
    const res = await request('HEAD', key);
    if (res.status === 404) return null;
    if (res.status !== 200 || !/^\d+$/.test(res.headers.get('content-length') || '')) error('R2 HEAD failed');
    return { bytes: Number(res.headers.get('content-length')) };
  }
  async function verify({ key, sha256: expected }) {
    let res, body;
    try {
      res = await fetchImpl(publicUrl(key), { method: 'GET', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(30000) });
      body = Buffer.from(await res.arrayBuffer());
    } catch { error('public verification failed'); }
    if (res.status !== 200 || res.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'image/png' || sha256(body) !== expected) error('public verification failed');
    return { verified_at: new Date(now()).toISOString() };
  }
  async function put({ key, body }) {
    assertKey(key);
    await validatePng(body);
    if (!key.endsWith(`/${sha256(body)}.png`)) error('image key hash does not match PNG');
    const res = await request('PUT', key, { body, headers: { 'content-type': 'image/png', 'cache-control': 'public, max-age=3600' } });
    if (res.status !== 200) error('R2 PUT failed');
    try { await res.arrayBuffer(); } catch { error('R2 PUT response failed'); }
  }
  return {
    provider: 'cloudflare-r2', bucket: settings.bucket, publicBase: settings.publicBase, publicUrl, head, put, verify,
    async host({ key, body }) {
      await validatePng(body);
      if (!assertKey(key).endsWith(`/${sha256(body)}.png`)) error('image key hash does not match PNG');
      const existing = await head({ key });
      const skipped = existing?.bytes === body.length;
      if (!skipped) await put({ key, body });
      const verified = await verify({ key, sha256: sha256(body) });
      return { skipped_existing: skipped, ...(!skipped ? { uploaded_at: new Date(now()).toISOString() } : {}), ...verified };
    },
    async delete({ key }) {
      const res = await request('DELETE', key);
      if (![200, 204, 404].includes(res.status)) error('R2 DELETE failed');
      try { await res.arrayBuffer(); } catch { error('R2 DELETE response failed'); }
    },
    async list({ prefix = '' } = {}) {
      if (prefix && !/^[a-zA-Z0-9/._-]+$/.test(prefix)) error('invalid list prefix');
      const result = []; const seen = new Set(); let token;
      do {
        const res = await request('GET', null, { query: { 'list-type': '2', prefix, ...(token ? { 'continuation-token': token } : {}) } });
        if (res.status !== 200) error('R2 list failed');
        let xml;
        try { xml = await res.text(); } catch { error('R2 list failed'); }
        if (!/<ListBucketResult\b/.test(xml) || !/<IsTruncated>(true|false)<\/IsTruncated>/.test(xml)) error('invalid R2 list response');
        for (const match of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
          const key = match[1].match(/<Key>([\s\S]*?)<\/Key>/)?.[1];
          const size = match[1].match(/<Size>(\d+)<\/Size>/)?.[1];
          if (key === undefined || size === undefined) error('invalid R2 list response');
          result.push({ key: decodeXml(key), bytes: Number(size) });
        }
        token = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? decodeXml(xml.match(/<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/)?.[1] || '') : null;
        if (token === '' || (token && seen.has(token))) error('invalid R2 list continuation');
        if (token) seen.add(token);
      } while (token);
      return result;
    },
  };
}

// Paths are workspace relative. Check every existing ancestor, including workspace.
function localFile(workspace, relative, { allowParent = false } = {}) {
  if (typeof relative !== 'string' || !relative || /[\x00-\x1f\\]/.test(relative) || path.isAbsolute(relative) || (!allowParent && relative.split('/').some(p => p === '..' || p === '.' || !p))) error('unsafe image hosting path');
  const base = path.resolve(workspace), target = path.resolve(base, relative);
  if (!target.startsWith(base + path.sep)) error('image hosting path escapes workspace');
  let current = path.parse(target).root;
  for (const part of target.slice(current.length).split(path.sep)) {
    current = path.join(current, part);
    try { const stat = fs.lstatSync(current); if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory())) error('unsafe image hosting symlink or special file'); }
    catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  return target;
}

// Quote-aware tokenization preserves all bytes outside each img src value.
function imageSources(html) {
  const result = [];
  const tokens = /<!--[\s\S]*?-->|<(script|style|textarea|title|xmp)\b[^>]*>[\s\S]*?<\/\1\s*>|<[^<>"']*(?:"[^"]*"|'[^']*'|[^<>"']*)*>/gi;
  for (const token of html.matchAll(tokens)) {
    if (/^<base\b/i.test(token[0])) error('base element makes img src ambiguous');
    if (!/^<img\b/i.test(token[0])) continue;
    const attrs = [...token[0].slice(4, -1).matchAll(/([^\s=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)];
    const sources = attrs.filter(m => m[1].toLowerCase() === 'src');
    if (sources.length !== 1 || sources[0][0].indexOf('=') < 0) error('img src is missing or duplicated');
    const attr = sources[0];
    const value = attr[2] ?? attr[3] ?? attr[4];
    if (!value) error('img src is empty');
    const offset = attr[0].indexOf('=') + 1;
    const rest = attr[0].slice(offset);
    const start = token.index + 4 + attr.index + offset + rest.length - rest.trimStart().length + (/^["']/.test(rest.trimStart()) ? 1 : 0);
    result.push({ start, end: start + value.length, value });
  }
  return result;
}
function replaceSources(source, replacements) {
  let hosted = '', end = 0;
  const reverse = [];
  for (const r of replacements) {
    const unchanged = source.slice(end, r.start);
    hosted += unchanged;
    reverse.push({ start: hosted.length, end: hosted.length + r.url.length, value: r.value });
    hosted += r.url;
    end = r.end;
  }
  hosted += source.slice(end);
  let restored = '', hostedEnd = 0;
  // Reverse the actual hosted string per occurrence, including duplicate hashes.
  for (const item of reverse) {
    restored += hosted.slice(hostedEnd, item.start) + item.value;
    hostedEnd = item.end;
  }
  restored += hosted.slice(hostedEnd);
  if (!Buffer.from(restored).equals(Buffer.from(source))) error('HTML reverse proof failed');
  return hosted;
}
// Map each img src to exactly one current files.images entry. HTML-relative (`../05.optimize/…`)
// is the contract; a workspace-relative src (`05.optimize/…`, what runWeeklyDrafts' BE-61 check
// requires) is accepted only when the HTML-relative reading maps to nothing. Either way the
// target must be a declared image, so the fallback cannot widen what gets published.
function mapSources(workspace, sourcePath, source, images) {
  return imageSources(source).map(src => {
    let decoded, relative;
    try {
      decoded = decodeURIComponent(decodeXml(src.value));
      if (/^[a-z][a-z0-9+.-]*:|^[\/\\]|[?#]/i.test(decoded)) error('unmatched img src');
      relative = path.join(path.dirname(sourcePath), decoded);
    } catch { error('invalid or unmatched img src'); }
    const file = localFile(workspace, relative, { allowParent: true });
    let image = images.find(image => image.file === file);
    if (!image && !decoded.split('/').includes('..')) {
      const fallback = localFile(workspace, path.normalize(decoded), { allowParent: true });
      image = images.find(image => image.file === fallback);
    }
    if (!image) error('unmatched img src');
    return { ...src, url: image.url };
  });
}
function jsonRead(file) { return JSON.parse(fs.readFileSync(file, 'utf8')); }
function snapshot(file) {
  try { return fs.readFileSync(file); }
  catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}
function unchanged(file, expected) {
  const actual = snapshot(file);
  if (expected === null ? actual !== null : actual === null || !expected.equals(actual)) error('input changed during hosting; retry current version');
}
function atomicWrite(file, body) {
  const temporary = `${file}.tmp-${process.pid}-${crypto.randomUUID()}`;
  try { fs.writeFileSync(temporary, body, { flag: 'wx', mode: 0o600 }); fs.renameSync(temporary, file); }
  finally { try { fs.unlinkSync(temporary); } catch (e) { if (e.code !== 'ENOENT') throw e; } }
}
function identity(workspace) {
  const article = path.basename(workspace), week = path.basename(path.dirname(workspace));
  const weekly = path.dirname(path.dirname(workspace)), brand = path.basename(path.dirname(weekly));
  if (path.basename(weekly) !== 'weekly') error('workspace must be brands/<brand>/weekly/<week>/<article>');
  assertKey(`${brand}/${week}/${article}/${'0'.repeat(64)}.png`);
  return { brand, week, article };
}
function latestDiscarded(workspace, article) {
  const file = path.join(path.dirname(workspace), 'themes.json');
  const themes = fs.existsSync(file) ? jsonRead(localFile(path.dirname(workspace), 'themes.json')) : null;
  const latest = themes?.customer_decisions?.filter(row => Number(row.slot ?? row.position) === article.position).at(-1)
    || (article.customer_decisions || article.decision_history || []).at(-1);
  return latest?.outcome === 'discarded' || latest?.status === 'discarded';
}

/**
 * Shared contract for (see README): workspace is an absolute article
 * directory; article is the current final in-memory record (need not be saved).
 * mode: apply (default), dry-run (HEAD only), check (read-only proof + GET).
 * imageHost: {provider,bucket,publicBase,head({key}),host({key,body}),verify({key,sha256})}.
 * Writes/stamps derived HTML and manifest only; returns a cloned article with
 * the three hosting fields. Caller owns persisting article.json. Never mutates
 * input, source files, version/history, digest, or decisions. Failures throw.
 */
async function hostArticleImages({ workspace, article, imageHost, mode = 'apply' }) {
  if (!['apply', 'dry-run', 'check'].includes(mode)) error('invalid hosting mode');
  workspace = path.resolve(workspace);
  const id = identity(workspace);
  const articleFile = localFile(workspace, 'article.json');
  const articleSnapshot = snapshot(articleFile);
  const themesFile = localFile(path.dirname(workspace), 'themes.json');
  const themesSnapshot = snapshot(themesFile);
  if (article.published != null) error('published article cannot be hosted');
  if (latestDiscarded(workspace, article)) return { article, changed: false, skipped: 'discarded', mode };
  if (article.eligible !== true || article.gate?.passed !== true) error('article must be eligible and gate passed');
  const adapter = imageHost || createR2ImageHost();
  // Only public adapter metadata is copied into output.
  const publicBase = validateConfig({ ...{ accountId: 'unused', accessKeyId: 'unused', secretAccessKey: 'unused' }, bucket: adapter.bucket, publicBase: adapter.publicBase }).publicBase;
  const sourcePath = article.files.html;
  if (typeof sourcePath !== 'string' || !sourcePath.endsWith('.html')) error('source HTML is required');
  const sourceBuffer = fs.readFileSync(localFile(workspace, sourcePath));
  const source = sourceBuffer.toString('utf8');
  if (!Buffer.from(source).equals(sourceBuffer)) error('source HTML must be valid UTF-8 for byte proof');
  const hostedPath = sourcePath.slice(0, -5) + '_r2.html', manifestPath = sourcePath.slice(0, -5) + '_r2.json';
  for (const relative of [hostedPath, manifestPath]) { localFile(workspace, relative); localFile(workspace, relative + stamps.STAMP_SUFFIX); }
  if (!Array.isArray(article.files.images) || new Set(article.files.images).size !== article.files.images.length) error('invalid files.images');
  const images = [];
  for (const relative of article.files.images) {
    const file = localFile(workspace, relative), body = fs.readFileSync(file);
    await validatePng(body);
    const hash = sha256(body), key = `${id.brand}/${id.week}/${id.article}/${hash}.png`;
    images.push({ path: relative, sha256: hash, bytes: body.length, key, url: `${publicBase}/${key}`, body, file });
  }
  const replacements = mapSources(workspace, sourcePath, source, images);
  const hosted = Buffer.from(replaceSources(source, replacements));
  const publicImages = images.map(({ body, file, ...image }) => image);
  const nextArticle = { ...article, files: { ...article.files, html_hosted: hostedPath, image_hosting: publicImages, image_hosting_manifest: manifestPath } };
  const counts = { images: images.length, replaced_src: replacements.length, upload_candidates: new Set(images.map(i => i.key)).size };
  const assertUnchanged = () => {
    unchanged(localFile(workspace, 'article.json'), articleSnapshot);
    unchanged(localFile(path.dirname(workspace), 'themes.json'), themesSnapshot);
    unchanged(localFile(workspace, sourcePath), sourceBuffer);
    for (const image of images) unchanged(localFile(workspace, image.path), image.body);
  };
  if (mode === 'dry-run') {
    counts.upload = 0; counts.skipped_existing = 0;
    for (const key of new Set(images.map(image => image.key))) {
      const image = images.find(image => image.key === key);
      const existing = await adapter.head({ key });
      if (existing?.bytes === image.bytes) counts.skipped_existing++;
      else counts.upload++;
    }
    assertUnchanged();
    return { article: nextArticle, changed: true, mode, counts };
  }
  let current = false, manifest;
  try {
    manifest = jsonRead(localFile(workspace, manifestPath));
    current = Array.isArray(article.files.image_hosting) && article.files.image_hosting.length === publicImages.length
      && article.files.image_hosting.every((row, i) => row && Object.entries(publicImages[i]).every(([k, v]) => row[k] === v))
      && article.files.html_hosted === hostedPath && article.files.image_hosting_manifest === manifestPath
      && manifest.schema_version === 1 && manifest.provider === 'cloudflare-r2' && manifest.bucket === adapter.bucket && manifest.public_base === publicBase
      && manifest.version === article.version && manifest.source_html.path === sourcePath && manifest.source_html.sha256 === sha256(sourceBuffer)
      && manifest.hosted_html.path === hostedPath && manifest.hosted_html.sha256 === sha256(hosted) && manifest.replaced_src_count === replacements.length
      && manifest.images.length === images.length && manifest.images.every((row, i) => Object.entries(publicImages[i]).every(([k, v]) => row[k] === v) && Number.isFinite(Date.parse(row.verified_at)))
      && fs.readFileSync(localFile(workspace, hostedPath)).equals(hosted)
      && [hostedPath, manifestPath].every(relative => stamps.verify({ filePath: localFile(workspace, relative), step: 'images-host' }).status === 'succeeded');
  } catch { current = false; }
  if (mode === 'check' && !current) error('current image hosting is missing or stale');
  if (current) {
    for (const image of images) await adapter.verify({ key: image.key, sha256: image.sha256 });
    assertUnchanged();
    return { article: nextArticle, manifest, changed: false, mode, counts };
  }
  const hostedImages = [], uploaded = new Map();
  for (const image of images) {
    if (!uploaded.has(image.key)) uploaded.set(image.key, await adapter.host({ key: image.key, body: image.body }));
    const receipt = uploaded.get(image.key);
    if (!receipt || !Number.isFinite(Date.parse(receipt.verified_at))) error('missing public verification receipt');
    hostedImages.push({ ...publicImages[hostedImages.length], ...(receipt.uploaded_at ? { uploaded_at: receipt.uploaded_at } : { skipped_existing: true }), verified_at: receipt.verified_at });
  }
  manifest = { schema_version: 1, provider: 'cloudflare-r2', bucket: adapter.bucket, public_base: publicBase, version: article.version, source_html: { path: sourcePath, sha256: sha256(sourceBuffer) }, hosted_html: { path: hostedPath, sha256: sha256(hosted) }, replaced_src_count: replacements.length, images: hostedImages };
  // All network checks finish before any local publication. article.json is caller-owned.
  assertUnchanged();
  atomicWrite(localFile(workspace, hostedPath), hosted);
  stamps.stamp({ filePath: localFile(workspace, hostedPath), step: 'images-host' });
  atomicWrite(localFile(workspace, manifestPath), JSON.stringify(manifest, null, 2) + '\n');
  stamps.stamp({ filePath: localFile(workspace, manifestPath), step: 'images-host' });
  return { article: nextArticle, manifest, changed: true, mode, counts };
}

/**
 * Local, synchronous, network-free proof that the article's CURRENT version is hosted
 * (publish-prep gate): fields present and named after files.html, manifest for this
 * version, both images-host stamps valid, local PNG sha = article ledger = manifest = key
 * hash, and hosted HTML equals the source with only mapped src replaced. Throws otherwise.
 */
function verifyHostedArticle({ workspace, article }) {
  workspace = path.resolve(workspace);
  const id = identity(workspace);
  const f = article?.files || {};
  if (f.html_hosted === undefined && f.image_hosting === undefined && f.image_hosting_manifest === undefined) error('current version has no image hosting');
  const sourcePath = f.html;
  if (typeof sourcePath !== 'string' || !sourcePath.endsWith('.html')) error('source HTML is required');
  const hostedPath = sourcePath.slice(0, -5) + '_r2.html', manifestPath = sourcePath.slice(0, -5) + '_r2.json';
  if (f.html_hosted !== hostedPath || f.image_hosting_manifest !== manifestPath) error('image hosting does not belong to the current HTML');
  for (const relative of [hostedPath, manifestPath]) {
    if (stamps.verify({ filePath: localFile(workspace, relative), step: 'images-host' }).status !== 'succeeded') error(`image hosting stamp failed: ${relative}`);
  }
  let manifest;
  try { manifest = jsonRead(localFile(workspace, manifestPath)); } catch { error('image hosting manifest unreadable'); }
  const sourceBuffer = fs.readFileSync(localFile(workspace, sourcePath)), hostedBuffer = fs.readFileSync(localFile(workspace, hostedPath));
  const source = sourceBuffer.toString('utf8');
  if (!Buffer.from(source).equals(sourceBuffer)) error('source HTML must be valid UTF-8 for byte proof');
  const publicBase = validateConfig({ accountId: 'unused', accessKeyId: 'unused', secretAccessKey: 'unused', bucket: manifest?.bucket, publicBase: manifest?.public_base }).publicBase;
  if (manifest.schema_version !== 1 || manifest.provider !== 'cloudflare-r2' || manifest.public_base !== publicBase || manifest.version !== article.version
    || manifest.source_html?.path !== sourcePath || manifest.source_html.sha256 !== sha256(sourceBuffer)
    || manifest.hosted_html?.path !== hostedPath || manifest.hosted_html.sha256 !== sha256(hostedBuffer)) error('image hosting manifest is not for the current version');
  if (!Array.isArray(f.images) || !Array.isArray(f.image_hosting) || !Array.isArray(manifest.images)
    || f.image_hosting.length !== f.images.length || manifest.images.length !== f.images.length) error('image hosting does not cover files.images');
  const images = f.images.map((relative, i) => {
    const file = localFile(workspace, relative), body = fs.readFileSync(file), hash = sha256(body);
    const key = `${id.brand}/${id.week}/${id.article}/${hash}.png`;
    const expected = { path: relative, sha256: hash, bytes: body.length, key, url: `${publicBase}/${key}` };
    for (const row of [f.image_hosting[i], manifest.images[i]]) {
      if (!row || Object.entries(expected).some(([k, v]) => row[k] !== v)) error(`image hosting ledger does not match local PNG: ${relative}`);
    }
    if (!Number.isFinite(Date.parse(manifest.images[i].verified_at))) error(`image hosting public verification missing: ${relative}`);
    return { ...expected, file };
  });
  const replacements = mapSources(workspace, sourcePath, source, images);
  if (manifest.replaced_src_count !== replacements.length || !Buffer.from(replaceSources(source, replacements)).equals(hostedBuffer)) error('hosted HTML equality proof failed');
  return { html_hosted: hostedPath, image_hosting_manifest: manifestPath, images: images.length, replaced_src: replacements.length };
}

module.exports = { signV4, loadR2Config, createR2ImageHost, hostArticleImages, verifyHostedArticle };
