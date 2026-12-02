'use strict';

/**
 * The only filesystem boundary used by the blogkit engine.
 *
 * The approval web app exports brand.json, goals.json, tone-guide.md and assets.  The
 * engine owns weekly themes/article metadata.  Keeping the path checks and
 * schema checks here makes every consumer use the same fail-closed boundary.
 */

const fs = require('node:fs');
const path = require('node:path');
const { validateAudiences } = require('./audience-card');

const PERSONA_FIELDS = Object.freeze([
  'brand_name', 'business_type', 'customer_persona', 'customer_detail',
  'differentiator', 'persona_age_gender', 'persona_job', 'persona_job_detail',
  'personality', 'style', 'relationship',
]);

const BRAND_FIELDS = Object.freeze([
  'schema_version', 'id', 'slug', 'name', 'industry', 'description',
  'target_audience', 'tone_keywords', 'risk_allowlist', 'persona', 'visual',
  'logo', 'cta', 'related_posts', 'exported_at',
]);

const GOAL_FIELDS = Object.freeze([
  'topic_category', 'target_keywords', 'weekly_target', 'publish_weekdays',
  'publish_time', 'benchmark_urls', 'audiences', 'audience_matrix',
]);

class BrandFilesError extends Error {
  constructor(code, message, file) {
    super(message);
    this.name = 'BrandFilesError';
    this.code = code;
    if (file) this.file = file;
  }
}

function fail(code, message, file) {
  throw new BrandFilesError(code, message, file);
}

function nonEmptyString(value, label) {
  if (typeof value !== 'string' || value.trim() === '') fail('invalid', `${label} must be a non-empty string`);
  return value;
}

function assertObject(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('invalid', `${label} must be an object`);
  return value;
}

function assertArray(value, label) {
  if (!Array.isArray(value)) fail('invalid', `${label} must be an array`);
  return value;
}

function assertSafeRoot(root) {
  if (typeof root !== 'string' || root.trim() === '') fail('root-missing', 'brands root is required');
  const resolved = path.resolve(root);
  let stat;
  try { stat = fs.lstatSync(resolved); } catch (error) {
    if (error.code === 'ENOENT') fail('root-missing', `brands root does not exist: ${resolved}`);
    fail('unreadable', `cannot inspect brands root: ${resolved}`);
  }
  if (!stat.isDirectory() || stat.isSymbolicLink()) fail('unsafe-path', `brands root must be a real directory: ${resolved}`);
  assertAncestors(resolved);
  return resolved;
}

function assertSlug(slug, label = 'slug') {
  if (typeof slug !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
    fail('invalid-path', `${label} must be an ASCII kebab-case path segment`);
  }
  return slug;
}

function assertWeek(week) {
  if (typeof week !== 'string' || !/^\d{4}-W(?:0[1-9]|[1-4]\d|5[0-3])$/.test(week)) {
    fail('invalid-path', 'week must be an ISO week such as 2026-W34');
  }
  return week;
}

function assertWithin(root, candidate) {
  const relative = path.relative(root, candidate);
  if (relative === '' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    fail('unsafe-path', `path escapes brands root: ${candidate}`);
  }
}

function lstatOrNull(file) {
  try { return fs.lstatSync(file); } catch (error) {
    if (error.code === 'ENOENT') return null;
    fail('unreadable', `cannot inspect ${file}`);
  }
}

function assertRealPath(file, label = file) {
  const stat = lstatOrNull(file);
  if (stat && stat.isSymbolicLink()) fail('unsafe-path', `${label} must not be a symbolic link`);
  return stat;
}

function assertAncestors(file) {
  const absolute = path.resolve(file);
  let current = path.parse(absolute).root;
  for (const segment of absolute.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    const stat = assertRealPath(current);
    if (stat && current !== absolute && !stat.isDirectory()) fail('unsafe-path', `ancestor must be a directory: ${current}`);
  }
}

function articleDir(root, slug, week, themeSlug) {
  const { dir } = safeBrandDir(root, slug);
  const target = path.join(dir, 'weekly', assertWeek(week), assertSlug(themeSlug, 'theme slug'));
  assertAncestors(target);
  const stat = lstatOrNull(target);
  if (stat && !stat.isDirectory()) fail('unsafe-path', 'article directory must be a directory');
  return target;
}

function safeBrandDir(root, slug, { mustExist = true } = {}) {
  const base = assertSafeRoot(root);
  const safeSlug = assertSlug(slug);
  const dir = path.join(base, safeSlug);
  assertWithin(base, dir);
  const stat = lstatOrNull(dir);
  if (!stat) {
    if (mustExist) fail('missing', `brand directory is missing: ${safeSlug}`, dir);
    return { base, slug: safeSlug, dir };
  }
  if (!stat.isDirectory() || stat.isSymbolicLink()) fail('unsafe-path', `brand directory is unsafe or symlinked: ${safeSlug}`, dir);
  return { base, slug: safeSlug, dir };
}

function ensureDirectory(dir, base) {
  assertWithin(base, dir);
  const relative = path.relative(base, dir);
  let current = base;
  for (const segment of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    const stat = lstatOrNull(current);
    if (!stat) {
      try { fs.mkdirSync(current); } catch (error) {
        fail('unreadable', `cannot create directory ${current}: ${error.message}`);
      }
    }
    const after = assertRealPath(current, current);
    if (!after || !after.isDirectory()) fail('unsafe-path', `${current} must be a directory`);
  }
}

function safeFile(root, slug, parts, { createParent = false } = {}) {
  const { base, dir } = safeBrandDir(root, slug, { mustExist: !createParent });
  const file = path.join(dir, ...parts);
  assertWithin(base, file);
  assertAncestors(file);
  const parent = path.dirname(file);
  if (createParent) ensureDirectory(parent, base);
  else {
    const parentStat = assertRealPath(parent, parent);
    if (!parentStat || !parentStat.isDirectory()) fail('missing', `parent directory is missing: ${parent}`);
  }
  assertRealPath(file, file);
  return { base, file };
}

function readJson(file, label) {
  const stat = assertRealPath(file, file);
  if (!stat) fail('missing', `${label} is missing`, file);
  if (!stat.isFile()) fail('invalid', `${label} is not a file`, file);
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (error) { fail('unreadable', `cannot read ${label}: ${error.message}`, file); }
  try { return JSON.parse(raw); } catch (error) { fail('invalid', `${label} is not valid JSON: ${error.message}`, file); }
}

function readText(file, label) {
  const stat = assertRealPath(file, file);
  if (!stat) fail('missing', `${label} is missing`, file);
  if (!stat.isFile()) fail('invalid', `${label} is not a file`, file);
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (error) { fail('unreadable', `cannot read ${label}: ${error.message}`, file); }
  if (raw.trim() === '') fail('empty', `${label} is empty`, file);
  return raw;
}

function requireKeys(value, keys, label) {
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) fail('invalid', `${label}.${key} is required`);
  }
}

function validateBrand(value, slug) {
  const brand = assertObject(value, 'brand.json');
  requireKeys(brand, BRAND_FIELDS, 'brand.json');
  if (brand.schema_version !== 1) fail('invalid', 'brand.json.schema_version must be 1');
  if (!Number.isInteger(brand.id) || brand.id <= 0) fail('invalid', 'brand.json.id must be a positive integer');
  if (brand.slug !== slug) fail('invalid', `brand.json.slug must match ${slug}`);
  for (const key of ['name', 'description', 'target_audience', 'tone_keywords']) nonEmptyString(brand[key], `brand.json.${key}`);
  for (const key of ['industry', 'risk_allowlist']) {
    if (brand[key] !== null && typeof brand[key] !== 'string') fail('invalid', `brand.json.${key} must be a string or null`);
  }
  const persona = assertObject(brand.persona, 'brand.json.persona');
  for (const key of PERSONA_FIELDS) nonEmptyString(persona[key], `brand.json.persona.${key}`);
  const visual = assertObject(brand.visual, 'brand.json.visual');
  assertObject(visual.colors, 'brand.json.visual.colors');
  if (visual.typography !== null) assertObject(visual.typography, 'brand.json.visual.typography');
  if (visual.imagery !== null) assertObject(visual.imagery, 'brand.json.visual.imagery');
  const logo = assertObject(brand.logo, 'brand.json.logo');
  const selected = assertObject(logo.selected, 'brand.json.logo.selected');
  nonEmptyString(selected.path, 'brand.json.logo.selected.path');
  nonEmptyString(selected.kind, 'brand.json.logo.selected.kind');
  const cta = assertObject(brand.cta, 'brand.json.cta');
  if (typeof cta.enabled !== 'boolean') fail('invalid', 'brand.json.cta.enabled must be boolean');
  for (const key of ['문구', '연락처']) if (cta[key] !== null && typeof cta[key] !== 'string') fail('invalid', `brand.json.cta.${key} must be string or null`);
  if (!brand.related_posts || typeof brand.related_posts !== 'object' || typeof brand.related_posts.enabled !== 'boolean') fail('invalid', 'brand.json.related_posts.enabled must be boolean');
  nonEmptyString(brand.exported_at, 'brand.json.exported_at');
  return brand;
}

function validateGoals(value) {
  const goals = assertObject(value, 'goals.json');
  requireKeys(goals, GOAL_FIELDS, 'goals.json');
  nonEmptyString(goals.topic_category, 'goals.json.topic_category');
  assertArray(goals.target_keywords, 'goals.json.target_keywords');
  if (goals.target_keywords.some((item) => typeof item !== 'string' || item.trim() === '')) fail('invalid', 'goals.json.target_keywords must contain non-empty strings');
  if (!Number.isInteger(goals.weekly_target) || goals.weekly_target <= 0) fail('invalid', 'goals.json.weekly_target must be a positive integer');
  assertArray(goals.publish_weekdays, 'goals.json.publish_weekdays');
  if (goals.publish_weekdays.some((item) => typeof item !== 'string' || item.trim() === '')) fail('invalid', 'goals.json.publish_weekdays must contain strings');
  if (goals.publish_time !== null) nonEmptyString(goals.publish_time, 'goals.json.publish_time');
  assertArray(goals.benchmark_urls, 'goals.json.benchmark_urls');
  if (goals.benchmark_urls.some((item) => typeof item !== 'string' || item.trim() === '')) fail('invalid', 'goals.json.benchmark_urls must contain strings');
  if (goals.audiences !== null) {
    const result = validateAudiences(goals.audiences);
    if (!result.valid) fail('invalid', `goals.json.audiences invalid: ${JSON.stringify(result.errors)}`);
    goals.audiences = result.normalized.audiences;
  }

  if (goals.audience_matrix !== null) assertObject(goals.audience_matrix, 'goals.json.audience_matrix');
  return goals;
}

function validateEvidence(value, label) {
  if (value === null) return;
  const evidence = assertObject(value, label);
  if (evidence.score !== undefined && evidence.score !== null && !Number.isFinite(evidence.score)) fail('invalid', `${label}.score must be numeric or null`);
  if (evidence.totalResults !== undefined && evidence.totalResults !== null && !Number.isFinite(evidence.totalResults)) fail('invalid', `${label}.totalResults must be numeric or null`);
  if (evidence.topPosts !== undefined) assertArray(evidence.topPosts, `${label}.topPosts`);
}

function validateThemeItem(theme, label) {
  const item = assertObject(theme, label);
  for (const key of ['keyword', 'title']) nonEmptyString(item[key], `${label}.${key}`);
  for (const key of ['search_intent', 'content_type', 'rationale', 'source']) {
    if (typeof item[key] !== 'string') fail('invalid', `${label}.${key} must be a string`);
  }
  if (!Number.isInteger(item.position) || item.position <= 0) fail('invalid', `${label}.position must be a positive integer`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(item.publish_date)) fail('invalid', `${label}.publish_date must be YYYY-MM-DD`);
  validateEvidence(item.evidence, `${label}.evidence`);
  return item;
}

function validateThemes(value, week) {
  const themes = assertObject(value, 'themes.json');
  requireKeys(themes, ['week', 'goal_snapshot', 'candidates', 'brief', 'themes', 'approval', 'selection', 'transitions'], 'themes.json');
  if (themes.week !== week) fail('invalid', `themes.json.week must match ${week}`);
  const goalSnapshot = assertObject(themes.goal_snapshot, 'themes.json.goal_snapshot');
  if (!Number.isInteger(goalSnapshot.weekly_target) || goalSnapshot.weekly_target <= 0) fail('invalid', 'themes.json.goal_snapshot.weekly_target must be positive');
  assertArray(themes.candidates, 'themes.json.candidates');
  themes.candidates.forEach((candidate, i) => {
    const item = assertObject(candidate, `themes.json.candidates[${i}]`);
    for (const key of ['title', 'description', 'rationale']) nonEmptyString(item[key], `themes.json.candidates[${i}].${key}`);
    assertArray(item.keywords, `themes.json.candidates[${i}].keywords`);
    item.keywords.forEach((keyword) => nonEmptyString(keyword, 'themes candidate keyword'));
    validateEvidence(item.evidence, `themes.json.candidates[${i}].evidence`);
  });
  if (themes.brief !== null) assertObject(themes.brief, 'themes.json.brief');
  assertArray(themes.themes, 'themes.json.themes');
  themes.themes.forEach((theme, i) => validateThemeItem(theme, `themes.json.themes[${i}]`));
  const positions = themes.themes.map((theme) => theme.position);
  if (positions.some((position, index) => position !== index + 1)) fail('invalid', 'themes.json.themes.position must be contiguous from 1');
  const approval = assertObject(themes.approval, 'themes.json.approval');
  if (!['candidates', 'approved'].includes(approval.status)) fail('invalid', 'themes.json.approval.status must be candidates or approved');
  const selection = assertObject(themes.selection, 'themes.json.selection');
  assertArray(selection.slots, 'themes.json.selection.slots');
  assertArray(themes.transitions, 'themes.json.transitions');
  return themes;
}

function validateArticle(value) {
  const article = assertObject(value, 'article.json');
  requireKeys(article, ['keyword', 'title', 'position', 'publish_date', 'version', 'gate', 'factcheck', 'eligible', 'eligibility_reason', 'files', 'published'], 'article.json');
  nonEmptyString(article.keyword, 'article.json.keyword');
  nonEmptyString(article.title, 'article.json.title');
  if (!Number.isInteger(article.position) || article.position <= 0) fail('invalid', 'article.json.position must be positive');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(article.publish_date)) fail('invalid', 'article.json.publish_date must be YYYY-MM-DD');
  nonEmptyString(article.version, 'article.json.version');
  const gate = assertObject(article.gate, 'article.json.gate');
  if (typeof gate.passed !== 'boolean') fail('invalid', 'article.json.gate.passed must be boolean');
  nonEmptyString(gate.status, 'article.json.gate.status');
  if (gate.verdict !== null) assertObject(gate.verdict, 'article.json.gate.verdict');
  assertArray(gate.failed_axes, 'article.json.gate.failed_axes');
  assertArray(gate.remediation, 'article.json.gate.remediation');
  const factcheck = assertObject(article.factcheck, 'article.json.factcheck');
  if (!Number.isInteger(factcheck.errors) || factcheck.errors < 0) fail('invalid', 'article.json.factcheck.errors must be a non-negative integer');
  if (typeof article.eligible !== 'boolean') fail('invalid', 'article.json.eligible must be boolean');
  nonEmptyString(article.eligibility_reason, 'article.json.eligibility_reason');
  const files = assertObject(article.files, 'article.json.files');
  for (const key of ['draft', 'polish', 'html']) {
    if (files[key] !== null && typeof files[key] !== 'string') fail('invalid', `article.json.files.${key} must be string or null`);
    if (typeof files[key] === 'string') assertRelativePath(files[key], `article.json.files.${key}`);
  }
  assertArray(files.images, 'article.json.files.images');
  files.images.forEach((file, index) => {
    if (typeof file !== 'string') fail('invalid', `article.json.files.images[${index}] must be a string`);
    assertRelativePath(file, `article.json.files.images[${index}]`, { unicode: true });
  });
  if (files.image_sources !== undefined) {
    assertArray(files.image_sources, 'article.json.files.image_sources');
    files.image_sources.forEach((file, index) => assertRelativePath(file, 'article.json.files.image_sources[' + index + ']', { unicode: true }));
    if (files.image_sources.length !== files.images.length) fail('invalid', 'Card HTML/PNG source counts must match');
  }
  if (files.image_audit !== undefined) assertRelativePath(files.image_audit, 'article.json.files.image_audit');
  const hasHosted = Object.prototype.hasOwnProperty.call(files, 'html_hosted');
  const hasHosting = Object.prototype.hasOwnProperty.call(files, 'image_hosting');
  if (hasHosted !== hasHosting) fail('invalid', 'html_hosted and image_hosting must be present together');
  if (hasHosted) {
    nonEmptyString(files.html_hosted, 'files.html_hosted');
    assertRelativePath(files.html_hosted, 'files.html_hosted');
    assertArray(files.image_hosting, 'files.image_hosting');
    if (files.image_hosting.length !== files.images.length || new Set(files.images).size !== files.images.length) fail('invalid', 'image_hosting must match files.images 1:1');
    files.image_hosting.forEach((entry, index) => {
      const item = assertObject(entry, 'files.image_hosting entry');
      if (item.path !== files.images[index]) fail('invalid', 'image_hosting order/path must match files.images');
      if (typeof item.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(item.sha256)
          || typeof item.key !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*\/\d{4}-W(?:0[1-9]|[1-4]\d|5[0-3])\/[a-z0-9]+(?:-[a-z0-9]+)*\/[a-f0-9]{64}\.png$/.test(item.key)
          || !item.key.endsWith(`/${item.sha256}.png`)) fail('invalid', 'image_hosting key must contain its sha256');
      if (!Number.isSafeInteger(item.bytes) || item.bytes <= 0) fail('invalid', 'image_hosting bytes must be positive');
      let url;
      try { url = new URL(item.url); } catch { fail('invalid', 'image_hosting url must be https'); }
      if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) fail('invalid', 'image_hosting url must be https');
    });
  }
  if (files.image_hosting_manifest !== undefined) {
    if (!hasHosted) fail('invalid', 'image_hosting_manifest requires hosting fields');
    nonEmptyString(files.image_hosting_manifest, 'files.image_hosting_manifest');
    assertRelativePath(files.image_hosting_manifest, 'files.image_hosting_manifest');
  }
  if (article.published !== null) assertObject(article.published, 'article.json.published');
  return article;
}

function assertRelativePath(value, label, { unicode = false } = {}) {
  if (!value || /[\x00-\x1f\x7f]/.test(value) || value.includes('\\') || value.startsWith('/') || /^[A-Za-z]:/.test(value) || value.split('/').some(part => part === '..' || part === '.' || !part)) {
    fail('invalid', `${label} must be a relative workspace path`);
  }
  if (!unicode && !/^[\x20-\x7E]+$/.test(value)) fail('invalid', `${label} must use ASCII path segments`);
  return value;
}

function readBrand(root, slug) {
  const { file } = safeFile(root, slug, ['brand.json']);
  return validateBrand(readJson(file, 'brand.json'), assertSlug(slug));
}

function readGoals(root, slug) {
  const { file } = safeFile(root, slug, ['goals.json']);
  return validateGoals(readJson(file, 'goals.json'));
}

function readToneGuide(root, slug) {
  const { file } = safeFile(root, slug, ['tone-guide.md']);
  return readText(file, 'tone-guide.md');
}

function readThemes(root, slug, week) {
  const safeWeek = assertWeek(week);
  const { file } = safeFile(root, slug, ['weekly', safeWeek, 'themes.json']);
  return validateThemes(readJson(file, 'themes.json'), safeWeek);
}

function readArticle(root, slug, week, themeSlug) {
  const safeWeek = assertWeek(week);
  const safeTheme = assertSlug(themeSlug, 'theme slug');
  const { file } = safeFile(root, slug, ['weekly', safeWeek, safeTheme, 'article.json']);
  return validateArticle(readJson(file, 'article.json'));
}

function scanWeekly(root, slug) {
  const { dir } = safeBrandDir(root, slug);
  const weekly = path.join(dir, 'weekly');
  const stat = lstatOrNull(weekly);
  if (!stat) return [];
  if (!stat.isDirectory() || stat.isSymbolicLink()) fail('unsafe-path', 'weekly must be a real directory', weekly);
  const weeks = fs.readdirSync(weekly, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink() && /^\d{4}-W(?:0[1-9]|[1-4]\d|5[0-3])$/.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  return weeks.map((week) => {
    const themes = readThemes(root, slug, week);
    const articles = [];
    const weekDir = path.join(dir, 'weekly', week);
    for (const entry of fs.readdirSync(weekDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.isSymbolicLink() || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(entry.name)) continue;
      const articleFile = path.join(weekDir, entry.name, 'article.json');
      if (lstatOrNull(articleFile)) articles.push(readArticle(root, slug, week, entry.name));
    }
    return { week, themes, articles };
  });
}

function slugify(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/[^\x00-\x7F]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

function writeJson(file, value) {
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  const data = `${JSON.stringify(value, null, 2)}\n`;
  let fd;
  try {
    fd = fs.openSync(temp, 'wx', 0o600);
    fs.writeFileSync(fd, data, 'utf8');
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(temp, file);
  } catch (error) {
    if (fd !== undefined && fd !== null) { try { fs.closeSync(fd); } catch {} }
    try { fs.unlinkSync(temp); } catch {}
    fail('unreadable', `cannot write ${file}: ${error.message}`, file);
  }
}

function writeThemes(root, slug, week, value) {
  const safeWeek = assertWeek(week);
  const { file } = safeFile(root, slug, ['weekly', safeWeek, 'themes.json'], { createParent: true });
  const themes = validateThemes(value, safeWeek);
  writeJson(file, themes);
  return themes;
}

function writeArticle(root, slug, week, themeSlug, value) {
  const safeWeek = assertWeek(week);
  const safeTheme = assertSlug(themeSlug, 'theme slug');
  const { file } = safeFile(root, slug, ['weekly', safeWeek, safeTheme, 'article.json'], { createParent: true });
  const article = validateArticle(value);
  writeJson(file, article);
  return article;
}

module.exports = {
  articleDir,
  loadBrand: readBrand,
  loadGoals: readGoals,
  loadToneGuide: readToneGuide,
  loadThemes: readThemes,
  loadArticle: readArticle,
  PERSONA_FIELDS,
  BRAND_FIELDS,
  GOAL_FIELDS,
  BrandFilesError,
  slugify,
  validateBrand,
  validateGoals,
  validateThemes,
  validateArticle,
  readBrand,
  readGoals,
  readToneGuide,
  readThemes,
  readArticle,
  scanWeekly,
  writeThemes,
  writeArticle,
};
