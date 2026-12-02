'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const files = require('./brand-files');
const stamps = require('./step-stamp');
const REUSE_CHECKS = ['facts', 'date', 'direction', 'images', 'integrity'];
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const stable = value => Array.isArray(value) ? value.map(stable)
  : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])])) : value;

function candidateDigest(input) {
  const payload = {};
  for (const key of ['week', 'goal_snapshot', 'candidates', 'brief', 'themes']) {
    if (input[key] !== undefined) payload[key] = input[key];
  }
  return sha(JSON.stringify(stable(payload)));
}

function assertProductionApproval(themes) {
  const approval = themes.production_approval || themes.productionApproval || themes.approval;
  if (!approval || approval.status !== 'approved' || !approval.by || !approval.thread
      || !approval.at || !Number.isFinite(Date.parse(approval.at))) throw new Error('Production approval requires a real response');
  const version = themes.candidate_version || themes.candidateVersion;
  const digest = candidateDigest(themes);
  if (!version || (approval.candidate_version || approval.candidateVersion) !== version
      || (approval.candidate_digest || approval.candidateDigest) !== digest
      || (themes.candidate_digest && themes.candidate_digest !== digest)) throw new Error('Stale production approval version/digest');
  if (themes.themes.length !== themes.goal_snapshot.weekly_target * 3) throw new Error('Production bundle must contain exactly 3N candidates');
  return { version, digest, by: approval.by, at: approval.at, thread: approval.thread };
}

function safeFile(workspace, relative) {
  if (typeof relative !== 'string' || !relative || path.isAbsolute(relative) || relative.includes('\\')
      || relative.split('/').some(part => !part || part === '.' || part === '..')) throw new Error('Unsafe reuse file path');
  let current = workspace;
  for (const segment of relative.split('/')) {
    current = path.join(current, segment);
    if (fs.lstatSync(current).isSymbolicLink()) throw new Error('Unsafe reuse symlink');
  }
  if (!fs.statSync(current).isFile()) throw new Error('Reuse artifact is not a file');
  return current;
}

function artifactEntries(article) {
  if (!article.files || !Array.isArray(article.files.images) || !article.files.images.length) throw new Error('Reuse requires complete files and images');
  return [[article.files.draft, 'BE-31'], [article.files.polish, 'BE-33'], [article.files.html, 'BE-61'], ...article.files.images.map(file => [file, 'BE-41']),
    ...(article.files.image_sources || []).map(file => [file, 'BE-41']),
    ...(article.files.image_audit ? [[article.files.image_audit, 'BE-71']] : [])];
}

function articleContentDigest(workspace, article) {
  const manifest = artifactEntries(article).map(([relative]) => ({ path: relative, sha256: sha(fs.readFileSync(safeFile(workspace, relative))) }))
    .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return sha(JSON.stringify(manifest));
}

function assertRealTree(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) throw new Error('Unsafe reuse tree symlink');
    if (entry.isDirectory()) assertRealTree(file);
    else if (!entry.isFile()) throw new Error('Unsafe reuse special file');
  }
}

function inspectReuse({ root, slug, week, theme, articleSlug }) {
  const request = { root, slug, week, theme, articleSlug };
  const ref = theme.reuse || theme.reuse_reference || theme.reused_from;
  if (!ref) {
    if (['held', 'held_reuse'].includes(theme.source)) throw new Error('Held reuse requires a source reference');
    return null;
  }
  if (ref.source_brand !== slug) throw new Error('Cross-brand reuse denied');
  if (!ref.source_week || ref.source_week >= week) throw new Error('Reuse source must precede the target week');
  const sourceDir = files.articleDir(root, slug, ref.source_week, ref.source_slug);
  const article = files.loadArticle(root, slug, ref.source_week, ref.source_slug);
  const latest = (article.customer_decisions || article.decision_history || []).at(-1);
  const status = latest ? latest.outcome || latest.status : article.status;
  if (status !== 'held' || ['discarded', 'deleted'].includes(article.status) || article.discarded || article.published != null
      || article.eligible !== true || article.gate.passed !== true || article.factcheck.errors !== 0) throw new Error('Reuse requires an eligible unpublished held article');
  if (article.version !== ref.source_version) throw new Error('Stale reuse source version');
  const digest = articleContentDigest(sourceDir, article);
  if (ref.source_digest !== digest || (article.content_digest && article.content_digest !== digest)) throw new Error('Stale reuse source integrity/digest');
  for (const [relative, step] of artifactEntries(article)) {
    if (stamps.verify({ filePath: safeFile(sourceDir, relative), step }).status !== 'succeeded') throw new Error('Reuse artifact integrity/stamp failed');
  }
  const review = theme.reuse_review || theme.reuseReview;
  if (!review || !(review.by || review.reviewer) || !review.at || !Number.isFinite(Date.parse(review.at))
      || review.source_version !== article.version || review.source_digest !== digest || review.content_digest !== digest
      || !REUSE_CHECKS.every(key => review.checks && review.checks[key] === true)) throw new Error('Reuse review incomplete or stale');
  assertRealTree(sourceDir);
  const targetDir = files.articleDir(root, slug, week, articleSlug);
  if (fs.existsSync(targetDir)) {
    const existing = files.loadArticle(root, slug, week, articleSlug);
    if (JSON.stringify(existing.reuse) !== JSON.stringify(ref) || existing.position !== theme.position
        || existing.keyword !== theme.keyword || existing.title !== theme.title || existing.publish_date !== theme.publish_date
        || articleContentDigest(targetDir, existing) !== digest) throw new Error('Reuse destination already exists with a different version');
    return { existing, targetDir, request };
  }
  return { sourceDir, targetDir, article, ref, review, digest, theme, week, slug, request };
}

function materializeReuse(plan) {
  // Other candidates may have awaited adapters since the batch preflight.
  plan = inspectReuse(plan.request);
  if (plan.existing) return plan.existing;
  const { sourceDir, targetDir, article, ref, review, digest, theme, week, slug } = plan;
  // Copy to a private sibling and publish the complete directory atomically.
  fs.mkdirSync(path.dirname(targetDir), { recursive: true });
  const temporary = fs.mkdtempSync(path.join(path.dirname(targetDir), '.reuse-'));
  try {
    fs.cpSync(sourceDir, temporary, { recursive: true });
    const next = {
      ...article, keyword: theme.keyword, title: theme.title, position: theme.position, publish_date: theme.publish_date,
      brand_slug: slug, status: 'pending', published: null, reuse: ref, reuse_review: review, content_digest: digest,
      first_topic: article.first_topic === undefined ? null : article.first_topic,
      first_topic_status: article.first_topic ? 'recorded' : 'not-recorded',
      version_history: [...(article.version_history || []), { version: article.version, kind: 'carried_forward', at: review.at, source_week: ref.source_week, target_week: week, content_digest: digest }],
    };
    files.validateArticle(next);
    if (articleContentDigest(temporary, next) !== digest) throw new Error('Reuse copy integrity mismatch');
    fs.writeFileSync(path.join(temporary, 'article.json'), JSON.stringify(next, null, 2) + '\n');
    fs.renameSync(temporary, targetDir);
    return next;
  } catch (error) {
    fs.rmSync(temporary, { recursive: true, force: true });
    throw error;
  }
}

module.exports = { candidateDigest, assertProductionApproval, articleContentDigest, inspectReuse, materializeReuse, REUSE_CHECKS };
