#!/usr/bin/env node
// BE-61 산출물을 실제 Chromium Ctrl+C 경로로 복사해 plain/html 전달 형식을 검증한다.

'use strict';

const fs = require('node:fs');
const path = require('node:path');

const EMPHASIS_RE = /\*\*([^*\n]+)\*\*/g;
const STRONG_RE = /<strong\b([^>]*)>([\s\S]*?)<\/strong>/gi;
const EMPTY_P_RE = /<p\b[^>]*>\s*<br\s*\/?\s*>\s*<\/p>/gi;

const stripComments = (text) => String(text).replace(/<!--[\s\S]*?-->/g, '');
const stripTags = (text) => String(text).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const count = (text, re) => (String(text).match(re) || []).length;

function markdownFacts(markdown) {
  const source = stripComments(String(markdown)).replace(/\r\n?/g, '\n');
  const lines = source.split('\n');
  while (lines[0] === '') lines.shift();
  while (lines.at(-1) === '') lines.pop();
  return {
    blankBoundaries: lines.filter((line) => line === '').length,
    emphasis: [...source.matchAll(EMPHASIS_RE)].map((match) => match[1].trim()),
    h2: lines.filter((line) => /^##\s+\S/.test(line)).length,
    meaningLines: lines
      .filter((line) => line.trim() && !/^```/.test(line.trim()))
      .map((line) => line.replace(/^#{1,6}\s+/, '').replace(/^[-*+]\s+/, '').replace(/\*\*([^*]+)\*\*/g, '$1').trim())
      .filter(Boolean),
  };
}

function strongFacts(html) {
  return [...String(html).matchAll(STRONG_RE)].map((match) => ({
    attrs: match[1],
    text: stripTags(match[2]),
    exact: /^\s+style=["']color:#[0-9a-f]{6};font-weight:700["']\s*$/i.test(match[1]),
    semantic: /\bstyle\s*=/.test(match[1])
      && /(?:^|[;"'])\s*color\s*:\s*(?:#[0-9a-f]{6}|rgb\()/i.test(match[1])
      && /font-weight\s*:\s*700/i.test(match[1]),
  }));
}

function headingFacts(html) {
  const headings = [];
  const re = /<p\b([^>]*)>([\s\S]*?)<\/p>/gi;
  for (const match of String(html).matchAll(re)) {
    const text = stripTags(match[2]);
    if (!/^##\s+\S/.test(text)) continue;
    const attrs = match[1];
    headings.push({
      text,
      hexColor: /color\s*:\s*#[0-9a-f]{6}/i.test(attrs),
      inline: /\bstyle\s*=/.test(attrs)
        && /font-size\s*:\s*20px/i.test(attrs)
        && /font-weight\s*:\s*700/i.test(attrs)
        && /line-height\s*:/i.test(attrs)
        && /color\s*:\s*(?:#[0-9a-f]{6}|rgb\()/i.test(attrs),
    });
  }
  return headings;
}

function analyzeDelivery({ markdown, sourceHtml, clipboardPlain, clipboardHtml, clipboardTypes = null }) {
  const mobile = markdownFacts(markdown);
  const sourceStrong = strongFacts(sourceHtml);
  const copiedStrong = strongFacts(clipboardHtml);
  const sourceHeadings = headingFacts(sourceHtml);
  const copiedHeadings = headingFacts(clipboardHtml);
  const sourceBoundaries = count(sourceHtml, EMPTY_P_RE);
  const copiedBoundaries = count(clipboardHtml, EMPTY_P_RE);
  const altTexts = [...String(sourceHtml).matchAll(/<img\b[^>]*\balt\s*=\s*["']([^"']+)["']/gi)].map((m) => m[1]);
  const leakedAlt = altTexts.filter((alt) => alt && String(clipboardPlain).includes(alt));
  const normalizedPlain = String(clipboardPlain).replace(/\s+/g, ' ').trim();
  const missingMeaningLines = mobile.meaningLines.filter((line) => !normalizedPlain.includes(line.replace(/\s+/g, ' ')));
  const newlineRuns = [...String(clipboardPlain).matchAll(/\n{3,}/g)].map((match) => match[0].length);
  const excessNewlineRuns = newlineRuns.filter((length, index) => length > 4 || index >= mobile.blankBoundaries).length;
  const errors = [];

  if (Array.isArray(clipboardTypes)) {
    for (const mime of ['text/plain', 'text/html']) {
      if (!clipboardTypes.includes(mime)) errors.push(`clipboard MIME ${mime}이 없다`);
    }
  }
  if (mobile.emphasis.length !== sourceStrong.length) errors.push(`mobile 강조 ${mobile.emphasis.length}개 != HTML strong ${sourceStrong.length}개`);
  if (sourceStrong.some((item) => !item.exact)) errors.push('HTML 강조는 정확한 <strong style="color:#RRGGBB;font-weight:700"> 형식이어야 한다');
  if (sourceStrong.some((item) => !item.semantic)) errors.push('HTML strong에 inline color/font-weight:700이 빠졌다');
  if (mobile.emphasis.some((text, index) => sourceStrong[index]?.text !== text)) errors.push('mobile 강조 순서/문구와 HTML strong이 1:1이 아니다');
  if (sourceStrong.length !== copiedStrong.length || copiedStrong.some((item) => !item.semantic)) errors.push('clipboard HTML에서 semantic strong/style이 손실됐다');
  if (mobile.blankBoundaries !== sourceBoundaries) errors.push(`mobile 빈 줄 ${mobile.blankBoundaries}개 != HTML p+br ${sourceBoundaries}개`);
  if (sourceBoundaries !== copiedBoundaries) errors.push(`HTML p+br ${sourceBoundaries}개 != clipboard HTML p+br ${copiedBoundaries}개`);
  if (/<p\b[^>]*>\s*(?:&nbsp;|\u00a0|[ \t])+\s*<\/p>/i.test(sourceHtml)) errors.push('whitespace/NBSP spacer가 있다');
  if (new RegExp(`(?:${EMPTY_P_RE.source})\\s*(?:${EMPTY_P_RE.source})`, 'i').test(sourceHtml)) errors.push('연속 p+br spacer가 있다');
  if (mobile.h2 !== sourceHeadings.length || sourceHeadings.some((item) => !item.inline || !item.hexColor)) errors.push('소제목 inline 역할색/크기/굵기/line-height 계약이 깨졌다');
  if (sourceHeadings.length !== copiedHeadings.length || copiedHeadings.some((item) => !item.inline)) errors.push('clipboard HTML에서 소제목 inline style이 손실됐다');
  if (leakedAlt.length) errors.push(`clipboard plain에 이미지 alt가 유입됐다: ${leakedAlt.join(', ')}`);
  if (missingMeaningLines.length) errors.push(`clipboard plain에서 mobile 의미 줄 ${missingMeaningLines.length}개가 손실됐다`);
  if (excessNewlineRuns) errors.push(`clipboard plain에 과다 개행 묶음 ${excessNewlineRuns}개가 있다`);

  return {
    ok: errors.length === 0,
    errors,
    summary: {
      mobileEmphasis: mobile.emphasis.length,
      htmlStrong: sourceStrong.length,
      clipboardStrong: copiedStrong.length,
      mobileBlankBoundaries: mobile.blankBoundaries,
      htmlBlankBoundaries: sourceBoundaries,
      clipboardBlankBoundaries: copiedBoundaries,
      mobileH2: mobile.h2,
      htmlInlineH2: sourceHeadings.length,
      clipboardInlineH2: copiedHeadings.length,
      plainExcessNewlineRuns: excessNewlineRuns,
      plainMissingMeaningLines: missingMeaningLines.length,
      leakedAlt: leakedAlt.length,
    },
  };
}

async function copyWithChromium(html) {
  let chromium;
  try { ({ chromium } = require('playwright')); } catch {
    throw new Error('playwright를 불러올 수 없습니다. npx playwright install chromium 후 다시 실행하세요.');
  }
  const origin = 'https://blogkit-clipboard.test';
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext();
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin });
    const page = await context.newPage();
    await page.route(`${origin}/`, (route) => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html }));
    await page.goto(`${origin}/`);
    await page.evaluate(() => {
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(document.body);
      selection.removeAllRanges();
      selection.addRange(range);
      document.body.tabIndex = -1;
      document.body.focus();
    });
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+C' : 'Control+C');
    return await page.evaluate(async () => {
      const items = await navigator.clipboard.read();
      const out = { plain: '', html: '', types: [] };
      for (const item of items) {
        out.types.push(...item.types);
        for (const type of item.types) {
          const value = await (await item.getType(type)).text();
          if (type === 'text/plain') out.plain = value;
          if (type === 'text/html') out.html = value;
        }
      }
      return out;
    });
  } finally {
    await browser.close();
  }
}

async function main(argv) {
  if (argv.length !== 2) {
    console.error('사용법: node skills/BE-73/check_naver_clipboard.js <_51_mobile.md> <_61_blog.html>');
    return 2;
  }
  const [mobilePath, htmlPath] = argv.map((file) => path.resolve(file));
  let markdown;
  let sourceHtml;
  try {
    markdown = fs.readFileSync(mobilePath, 'utf8');
    sourceHtml = fs.readFileSync(htmlPath, 'utf8');
  } catch (error) {
    console.error(`입력 오류: ${error.message}`);
    return 2;
  }
  let copied;
  try { copied = await copyWithChromium(sourceHtml); } catch (error) {
    console.error(`실행 오류: ${error.message}`);
    return 2;
  }
  const result = analyzeDelivery({
    markdown,
    sourceHtml,
    clipboardPlain: copied.plain,
    clipboardHtml: copied.html,
    clipboardTypes: copied.types,
  });
  console.log('BE-73 Chromium Ctrl+C 전달 검사');
  console.log(`clipboard MIME: ${[...new Set(copied.types)].join(', ') || '(없음)'}`);
  for (const [key, value] of Object.entries(result.summary)) console.log(`${key}: ${value}`);
  if (result.ok) console.log('[BLOCKING 검사] ✓ PASS');
  else {
    console.log('[BLOCKING 위반]');
    for (const error of result.errors) console.log(`  ✗ ${error}`);
  }
  return result.ok ? 0 : 1;
}

if (require.main === module) main(process.argv.slice(2)).then((code) => { process.exitCode = code; });

module.exports = { markdownFacts, strongFacts, headingFacts, analyzeDelivery, copyWithChromium, main };
