'use strict';

// This audit re-renders the source HTML at its capture settings and compares
// decoded RGBA pixels with the supplied PNG. Font availability and rasterisation
// are intentionally part of this fail-closed check: a PNG that cannot be
// reproduced in the current audit environment cannot be accepted as evidence.

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const CSS_SIZE = 393;
const PNG_SIZE = CSS_SIZE * 4;
const TOLERANCE = 1;
const AUDIT_TIMEOUT_MS = 10_000;

function digest(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function blankMeasurements() {
  return {
    contract: {
      captureCssPixels: CSS_SIZE,
      pngPixels: PNG_SIZE,
      deviceScaleFactor: 4,
      coordinateToleranceCssPixels: TOLERANCE,
    },
    png: null,
    dom: null,
    text: null,
    boxes: null,
    linkage: {
      method: 'DOM geometry + 4x dimensions + decoded RGBA pixel comparison + SHA-256 artifact digests',
      pixelComparison: 'pending',
      pixelComparisonPolicy: 'The supplied PNG must exactly match a fresh local 4x capture of .capture after metadata is ignored. Font or rasterisation drift is unmeasurable linkage and fails closed.',
    },
  };
}

function serializeError(error) {
  return error && error.message ? error.message.replace(/\s+/g, ' ').trim() : String(error);
}

function regularFileBuffer(filePath, kind, errors) {
  if (typeof filePath !== 'string' || !filePath) {
    errors.push(`E_${kind}_PATH: a non-empty path is required`);
    return null;
  }
  try {
    if (!fs.statSync(filePath).isFile()) {
      errors.push(`E_${kind}_READ: path is not a regular file`);
      return null;
    }
    return fs.readFileSync(filePath);
  } catch (error) {
    errors.push(`E_${kind}_READ: ${serializeError(error)}`);
    return null;
  }
}

async function inspectPng(buffer, measurements, errors) {
  let sharp;
  try { sharp = require('sharp'); }
  catch (error) {
    errors.push(`E_PNG_DECODER: sharp is unavailable: ${serializeError(error)}`);
    return;
  }
  try {
    const image = sharp(buffer, { failOn: 'error' });
    const metadata = await image.metadata();
    // Fully decode the image; metadata alone can succeed for a truncated PNG.
    const raw = await image.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    measurements.png = {
      format: metadata.format || null,
      width: metadata.width || null,
      height: metadata.height || null,
      decoded: true,
      channels: raw.info.channels,
    };
    if (metadata.format !== 'png') errors.push(`E_PNG_FORMAT: expected PNG, got ${metadata.format || 'unknown'}`);
    if (metadata.width !== PNG_SIZE || metadata.height !== PNG_SIZE) {
      errors.push(`E_PNG_DIMENSIONS: expected ${PNG_SIZE}x${PNG_SIZE}, got ${metadata.width || 'unknown'}x${metadata.height || 'unknown'}`);
    }
    return raw.data;
  } catch (error) {
    measurements.png = { decoded: false };
    errors.push(`E_PNG_DECODE: ${serializeError(error)}`);
    return null;
  }
}

async function inspectDom(htmlPath, pngRaw, measurements, errors) {
  let chromium;
  try { ({ chromium } = require('playwright')); }
  catch (error) {
    errors.push(`E_BROWSER_UNAVAILABLE: playwright is unavailable: ${serializeError(error)}`);
    return;
  }

  let browser;
  const browserErrors = [];
  const failedResources = [];
  try {
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({
      viewport: { width: CSS_SIZE, height: CSS_SIZE },
      deviceScaleFactor: 4,
    });
    // An audit must not be made contingent on an external font, script, or
    // stylesheet. Local/data resources remain available to a card source.
    await context.route('**/*', route => {
      let protocol = '';
      try { protocol = new URL(route.request().url()).protocol; } catch { /* handled below */ }
      if (protocol === 'file:' || protocol === 'data:' || protocol === 'about:' || protocol === 'blob:') return route.continue();
      failedResources.push(route.request().url());
      return route.abort();
    });
    const page = await context.newPage();
    page.on('pageerror', error => browserErrors.push(`page error: ${serializeError(error)}`));
    page.on('requestfailed', request => {
      const url = request.url();
      if (!url.startsWith('data:') && !url.startsWith('about:')) failedResources.push(url);
    });
    await page.goto(pathToFileURL(path.resolve(htmlPath)).href, { waitUntil: 'load', timeout: AUDIT_TIMEOUT_MS });
    await page.evaluate(() => document.fonts && document.fonts.ready);
    const dom = await page.evaluate(({ cssSize, tolerance }) => {
      const round = value => Number(value.toFixed(3));
      const rect = value => ({
        left: round(value.left), top: round(value.top), right: round(value.right), bottom: round(value.bottom),
        width: round(value.width), height: round(value.height),
      });
      const within = (actual, expected) => Math.abs(actual - expected) <= tolerance;
      const contains = (outer, inner) => inner.left >= outer.left - tolerance && inner.top >= outer.top - tolerance
        && inner.right <= outer.right + tolerance && inner.bottom <= outer.bottom + tolerance;
      const contentRect = element => {
        const r = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        const left = r.left + parseFloat(style.borderLeftWidth || 0) + parseFloat(style.paddingLeft || 0);
        const top = r.top + parseFloat(style.borderTopWidth || 0) + parseFloat(style.paddingTop || 0);
        const right = r.right - parseFloat(style.borderRightWidth || 0) - parseFloat(style.paddingRight || 0);
        const bottom = r.bottom - parseFloat(style.borderBottomWidth || 0) - parseFloat(style.paddingBottom || 0);
        return { left, top, right, bottom, width: right - left, height: bottom - top };
      };
      const clipsChildren = element => {
        const style = getComputedStyle(element);
        return ['hidden', 'clip', 'scroll', 'auto'].includes(style.overflowX) || ['hidden', 'clip', 'scroll', 'auto'].includes(style.overflowY);
      };
      const clippingAncestors = element => {
        const ancestors = [];
        for (let node = element.parentElement; node && node !== card.parentElement; node = node.parentElement) {
          if (clipsChildren(node)) ancestors.push(node);
          if (node === card) break;
        }
        return ancestors;
      };
      const styleVisible = element => {
        for (let node = element; node && node.nodeType === Node.ELEMENT_NODE; node = node.parentElement) {
          const style = getComputedStyle(node);
          if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || Number(style.opacity) === 0) return false;
        }
        return true;
      };
      const describe = element => {
        const r = element.getBoundingClientRect();
        const style = getComputedStyle(element);
        return { tag: element.tagName.toLowerCase(), id: element.id || null, className: typeof element.className === 'string' ? element.className : null,
          rect: rect(r), visible: styleVisible(element), position: style.position, overflowX: style.overflowX, overflowY: style.overflowY };
      };
      const captures = [...document.querySelectorAll('.capture')];
      const cards = [...document.querySelectorAll('.card')];
      const bars = [...document.querySelectorAll('.bar')];
      const capture = captures.length === 1 ? captures[0] : null;
      const card = cards.length === 1 ? cards[0] : null;
      const bar = bars.length === 1 ? bars[0] : null;
      const violations = [];
      const structure = {
        captureCount: captures.length, cardCount: cards.length, barCount: bars.length,
        capture: capture ? describe(capture) : null, card: card ? describe(card) : null, bar: bar ? describe(bar) : null,
      };
      if (captures.length !== 1) violations.push(`E_CAPTURE_COUNT: expected exactly one .capture, found ${captures.length}`);
      if (cards.length !== 1) violations.push(`E_CARD_COUNT: expected exactly one .card, found ${cards.length}`);
      if (bars.length !== 1) violations.push(`E_BAR_COUNT: expected exactly one .bar, found ${bars.length}`);
      if (!capture || !card || !bar) return { structure, text: null, boxes: null, violations };

      const captureRect = capture.getBoundingClientRect();
      const cardRect = card.getBoundingClientRect();
      const barRect = bar.getBoundingClientRect();
      if (!capture.contains(card)) violations.push('E_CARD_CONTAINMENT: .card must be inside .capture');
      if (!card.contains(bar)) violations.push('E_BAR_CONTAINMENT: .bar must be inside .card');
      if (!styleVisible(capture) || captureRect.width <= 0 || captureRect.height <= 0) violations.push('E_CAPTURE_HIDDEN: .capture is not visibly measurable');
      if (!styleVisible(card) || cardRect.width <= 0 || cardRect.height <= 0) violations.push('E_CARD_HIDDEN: .card is not visibly measurable');
      if (!styleVisible(bar) || barRect.width <= 0 || barRect.height <= 0) violations.push('E_BAR_HIDDEN: .bar is not visibly measurable');
      if (!within(captureRect.width, cssSize) || !within(captureRect.height, cssSize)) violations.push(`E_CAPTURE_DIMENSIONS: expected ${cssSize}x${cssSize} CSS px`);
      if (!within(cardRect.width, cssSize) || !within(cardRect.height, cssSize)) violations.push(`E_CARD_DIMENSIONS: expected ${cssSize}x${cssSize} CSS px`);
      if (!contains(captureRect, cardRect)) violations.push('E_CARD_OUTSIDE_CAPTURE: .card exceeds .capture bounds');
      if (!within(cardRect.left, captureRect.left) || !within(cardRect.top, captureRect.top)
          || !within(cardRect.right, captureRect.right) || !within(cardRect.bottom, captureRect.bottom)) {
        violations.push('E_CARD_CAPTURE_ALIGNMENT: .card must fill the .capture bounds');
      }
      if (!contains(cardRect, barRect)) violations.push('E_BAR_OUTSIDE_CARD: .bar exceeds .card bounds');
      if (!within(barRect.left, cardRect.left) || !within(barRect.right, cardRect.right)) violations.push('E_BAR_WIDTH_ALIGNMENT: .bar must span the full card width');
      if (!within(barRect.bottom, cardRect.bottom) || !within(barRect.bottom, captureRect.bottom)) violations.push('E_BAR_BOTTOM_ALIGNMENT: .bar must touch the card and capture bottom');
      if (['absolute', 'fixed', 'sticky'].includes(getComputedStyle(bar).position)) violations.push(`E_BAR_FLOATING: .bar position ${getComputedStyle(bar).position} is not permitted`);

      let rangesChecked = 0;
      let textViolations = 0;
      const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
      let textNode;
      while ((textNode = walker.nextNode())) {
        if (!textNode.data.trim() || ['script', 'style', 'noscript', 'template'].includes(textNode.parentElement?.tagName.toLowerCase())) continue;
        rangesChecked++;
        const range = document.createRange();
        range.selectNodeContents(textNode);
        const rects = [...range.getClientRects()];
        if (!rects.length) {
          textViolations++;
          violations.push(`E_TEXT_UNMEASURABLE: non-empty text node ${rangesChecked} has no Range rectangle`);
          continue;
        }
        if (!styleVisible(textNode.parentElement)) {
          textViolations++;
          violations.push(`E_TEXT_HIDDEN: text node ${rangesChecked} is hidden`);
        }
        for (const textRect of rects) {
          if (textRect.width <= 0 || textRect.height <= 0 || !contains(cardRect, textRect)) {
            textViolations++;
            violations.push(`E_TEXT_OVERFLOW: text node ${rangesChecked} Range rectangle exceeds .card`);
            break;
          }
          const clippedBy = clippingAncestors(textNode.parentElement).find(ancestor => !contains(contentRect(ancestor), textRect));
          if (clippedBy) {
            textViolations++;
            violations.push(`E_TEXT_CLIPPED: text node ${rangesChecked} exceeds clipping <${clippedBy.tagName.toLowerCase()}> content box`);
            break;
          }
        }
      }

      let boxesChecked = 0;
      let boxViolations = 0;
      for (const element of card.querySelectorAll('*')) {
        if (['script', 'style', 'noscript', 'template'].includes(element.tagName.toLowerCase())) continue;
        const elementRect = element.getBoundingClientRect();
        if (!styleVisible(element) || elementRect.width <= 0 || elementRect.height <= 0) continue;
        boxesChecked++;
        if (!contains(cardRect, elementRect)) {
          boxViolations++;
          violations.push(`E_BOX_OVERFLOW: <${element.tagName.toLowerCase()}> exceeds .card`);
        }
        if (element.scrollWidth > element.clientWidth + tolerance || element.scrollHeight > element.clientHeight + tolerance) {
          boxViolations++;
          violations.push(`E_BOX_INTERNAL_OVERFLOW: <${element.tagName.toLowerCase()}> exceeds its content box`);
        }
        const clippedBy = clippingAncestors(element).find(ancestor => !contains(contentRect(ancestor), elementRect));
        if (clippedBy) {
          boxViolations++;
          violations.push(`E_BOX_CLIPPED: <${element.tagName.toLowerCase()}> exceeds clipping <${clippedBy.tagName.toLowerCase()}> content box`);
        }
      }
      return {
        structure,
        text: { rangesChecked, violations: textViolations },
        boxes: { boxesChecked, violations: boxViolations },
        violations,
      };
    }, { cssSize: CSS_SIZE, tolerance: TOLERANCE });
    measurements.dom = dom.structure;
    measurements.text = dom.text;
    measurements.boxes = dom.boxes;
    measurements.linkage.domCaptureCssPixels = dom.structure.capture?.rect?.width || null;
    measurements.linkage.expectedPngDimensions = { width: PNG_SIZE, height: PNG_SIZE };
    errors.push(...dom.violations);
    if (dom.structure.captureCount === 1 && pngRaw) {
      try {
        const capturePng = await page.locator('.capture').screenshot({ type: 'png' });
        const sharp = require('sharp');
        const rendered = await sharp(capturePng, { failOn: 'error' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
        const pixelsMatch = rendered.info.width === PNG_SIZE && rendered.info.height === PNG_SIZE
          && rendered.info.channels === 4 && pngRaw.length === rendered.data.length && pngRaw.equals(rendered.data);
        measurements.linkage = {
          ...measurements.linkage,
          pixelComparison: pixelsMatch ? 'exact-rgba-match' : 'mismatch',
          capturePng: { width: rendered.info.width, height: rendered.info.height, channels: rendered.info.channels },
        };
        if (!pixelsMatch) errors.push('E_RENDERED_PIXEL_MISMATCH: supplied PNG does not exactly match the local 4x .capture render');
      } catch (error) {
        measurements.linkage.pixelComparison = 'unmeasurable';
        errors.push(`E_RENDERED_PIXEL_UNMEASURABLE: ${serializeError(error)}`);
      }
    } else {
      measurements.linkage.pixelComparison = 'unmeasurable';
      errors.push('E_RENDERED_PIXEL_UNMEASURABLE: an exactly one .capture DOM and decoded PNG are required');
    }
    if (browserErrors.length) errors.push(...browserErrors.map(message => `E_BROWSER_RENDER: ${message}`));
    if (failedResources.length) errors.push(...[...new Set(failedResources)].map(url => `E_RESOURCE_LOAD: ${url}`));
  } catch (error) {
    errors.push(`E_BROWSER_RENDER: ${serializeError(error)}`);
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}

/**
 * Audit an HTML source card and its claimed 4x PNG artifact.
 *
 * The function is deliberately report-oriented: malformed or unmeasurable
 * inputs produce a failed report instead of a partial success or a thrown
 * approval path. Callers can persist the complete report as review evidence.
 */
async function auditCard({ htmlPath, pngPath } = {}) {
  const errors = [];
  const measurements = blankMeasurements();
  const htmlBuffer = regularFileBuffer(htmlPath, 'HTML', errors);
  const pngBuffer = regularFileBuffer(pngPath, 'PNG', errors);
  const report = {
    passed: false,
    errors,
    measurements,
    htmlSha256: htmlBuffer ? digest(htmlBuffer) : null,
    pngSha256: pngBuffer ? digest(pngBuffer) : null,
  };
  if (!htmlBuffer || !pngBuffer) return report;

  const pngRaw = await inspectPng(pngBuffer, measurements, errors);
  await inspectDom(htmlPath, pngRaw, measurements, errors);
  // The file used by Chromium must be exactly the file whose digest becomes
  // review evidence. A concurrent replacement cannot be silently approved.
  try {
    if (digest(fs.readFileSync(htmlPath)) !== report.htmlSha256) errors.push('E_HTML_MUTATED: HTML changed while the audit ran');
    if (digest(fs.readFileSync(pngPath)) !== report.pngSha256) errors.push('E_PNG_MUTATED: PNG changed while the audit ran');
  } catch (error) {
    errors.push(`E_INPUT_RECHECK: ${serializeError(error)}`);
  }
  report.passed = errors.length === 0;
  return report;
}

function formatAuditMarkdown(report) {
  const safe = report && typeof report === 'object' ? report : {};
  const errors = Array.isArray(safe.errors) ? safe.errors : ['E_REPORT_INVALID: report.errors is missing'];
  const dimensions = safe.measurements?.png;
  const dom = safe.measurements?.dom;
  const capture = dom?.capture?.rect;
  const card = dom?.card?.rect;
  const bar = dom?.bar?.rect;
  const gap = capture && bar ? Number((capture.bottom - bar.bottom).toFixed(3)) : null;
  const cardGap = card && bar ? Number((card.bottom - bar.bottom).toFixed(3)) : null;
  const outcome = safe.passed === true && errors.length === 0 ? 'PASS' : 'FAIL';
  const lines = [
    `## Card geometry audit: ${outcome === 'PASS' ? 'PASS' : 'BLOCK'}`,
    '',
    `- HTML SHA-256: ${safe.htmlSha256 || 'unavailable'}`,
    `- PNG SHA-256: ${safe.pngSha256 || 'unavailable'}`,
    `- PNG: ${dimensions?.width || 'unavailable'}×${dimensions?.height || 'unavailable'} ${dimensions?.format || ''}`.trim(),
    `- DOM counts: capture=${dom?.captureCount ?? 'unavailable'}, card=${dom?.cardCount ?? 'unavailable'}, bar=${dom?.barCount ?? 'unavailable'}`,
    `- Capture rect (CSS px): ${capture ? `${capture.left},${capture.top} → ${capture.right},${capture.bottom} (${capture.width}×${capture.height})` : 'unavailable'}`,
    `- Card rect (CSS px): ${card ? `${card.left},${card.top} → ${card.right},${card.bottom} (${card.width}×${card.height})` : 'unavailable'}`,
    `- Bar rect (CSS px): ${bar ? `${bar.left},${bar.top} → ${bar.right},${bar.bottom} (${bar.width}×${bar.height})` : 'unavailable'}; capture bottom gap=${gap ?? 'unavailable'}; card bottom gap=${cardGap ?? 'unavailable'}`,
    `- Text ranges: checked=${safe.measurements?.text?.rangesChecked ?? 'unavailable'}, violations=${safe.measurements?.text?.violations ?? 'unavailable'}; boxes: checked=${safe.measurements?.boxes?.boxesChecked ?? 'unavailable'}, violations=${safe.measurements?.boxes?.violations ?? 'unavailable'}`,
    `- Linkage: ${safe.measurements?.linkage?.pixelComparison || 'unavailable'}; supplied PNG must match a fresh local 4× .capture RGBA render. Font/rasterisation drift is fail-closed.`,
  ];
  if (errors.length) {
    lines.push('', '### Errors', '');
    for (const error of errors) lines.push(`- ${error}`);
  }
  return lines.join('\n');
}

module.exports = { auditCard, formatAuditMarkdown, CSS_SIZE, PNG_SIZE, TOLERANCE };
