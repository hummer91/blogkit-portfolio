'use strict';

const fs = require('node:fs');
const crypto = require('node:crypto');
const stamps = require('./step-stamp');
const sha = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

// Read-only publication boundary. Old versions remain readable but cannot gain
// publishing eligibility from a PNG-only or stale geometry review.
function verifyCardAudit({ article, resolveFile }) {
  const { images, image_sources: sources, image_audit: auditPath } = article.files;
  if (!Array.isArray(sources) || !sources.length || sources.length !== images.length || !auditPath) {
    throw new Error('BE-71 card geometry evidence missing; create a new reviewed version');
  }
  for (const [relative, step] of [...sources.map(file => [file, 'BE-41']), [auditPath, 'BE-71']]) {
    if (stamps.verify({ filePath: resolveFile(relative), step }).status !== 'succeeded') {
      throw new Error('BE-71 card geometry integrity/stamp failed: ' + relative);
    }
  }
  const audit = JSON.parse(fs.readFileSync(resolveFile(auditPath), 'utf8'));
  if (audit.schemaVersion !== 1 || !Array.isArray(audit.cards) || audit.cards.length !== images.length) {
    throw new Error('BE-71 card geometry evidence incomplete');
  }
  for (let i = 0; i < images.length; i++) {
    const card = audit.cards[i];
    if (!card || card.png !== images[i] || card.html !== sources[i] || card.report?.passed !== true
        || !Array.isArray(card.report.errors) || card.report.errors.length
        || card.report.measurements?.linkage?.pixelComparison !== 'exact-rgba-match'
        || card.report.measurements?.png?.decoded !== true
        || card.report.measurements?.contract?.captureCssPixels !== 393
        || card.report.measurements?.contract?.deviceScaleFactor !== 4
        || card.report.htmlSha256 !== sha(resolveFile(sources[i]))
        || card.report.pngSha256 !== sha(resolveFile(images[i]))) {
      throw new Error('BE-71 card geometry BLOCK or stale source/PNG digest');
    }
  }
  return audit;
}

module.exports = { verifyCardAudit };
