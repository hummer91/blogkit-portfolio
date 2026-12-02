#!/usr/bin/env node
// 페르소나 이탈 어휘 검사 — BE-73 기계 체크 4종 중 '기피 어휘' 축.
//
// 브랜드 톤가이드가 '기피 어휘'로 못 박은 낱말이 본문에 하나라도 있으면 잡아낸다. 허용 0건.
// 하나라도 걸리면 exit 1. 톤가이드를 못 읽거나 어휘 목록을 못 뽑아도 exit 1 이다 —
// 조용히 통과시키면 톤가이드 포맷이 흔들리는 날 이 검사가 소리 없이 죽는다(BE-31 과 같은 태도).
//
// 사용법:
//   node skills/BE-73/check_persona_drift.js <tone_guide_path> <파일...>
//
// 어휘 목록의 정본은 그 브랜드의 톤가이드다 — 이 파일에 하드코딩하지 않는다.
// 호출자가 주입한 tone-guide.md 경로를 직접 읽고 없으면 차단한다.
//
// 정해 둔 것(사용자 확정 B/A/A):
//   · 절 파싱 — 표 첫 칸을 먼저 읽고, 표가 없으면 불릿 항목의 낱말 부분을 읽는다.
//     톤가이드는 LLM 이 매번 새로 쓰는 글이라 표로도 불릿으로도 적힌다. 둘 다 없으면 막는다.
//   · 매칭 — 단순 부분문자열. '강추위' 안의 '강추'도 1건이다. 허용 0 축이라 놓치는 쪽보다
//     더 잡는 쪽으로 기운다(헛적발은 사람이 결정서에서 걷어내지만, 안 잡힌 것은 아무도 못 본다).
//   · 범위 — 파일 전체를 본다. HTML 주석 안 문구는 카드 alt·캡션으로 독자에게 나가므로
//     검사 밖에 두면 허용 0 축에 구멍이 난다.
//
// 대조면 — 입력 갈래로 가른다 (사용자 확정 A · 통합방 승인)
//   위 '범위' 한 줄은 `_51_mobile.md` 를 두고 정한 것이고 그 갈래는 **그대로 산다**. 모바일
//   원문의 `<!-- IMAGE: … -->` 주석은 아직 그림이 안 박힌 자리표라, 그 문구가 나중에 카드
//   alt·캡션이 되어 독자에게 나간다. 그래서 파일 전체를 본다(Q3=A).
//
//   `*.html` 은 다르다 — 여기서는 그 근거가 성립하지 않는다. 최종 발행 HTML 의 주석은 그림이
//   이미 박힌 **뒤에** 남는 BE-65 배선 앵커(`<!-- BE-65: 마무리 인사 -->`)지, 독자에게 나갈
//   문구가 아니다. 그래서 HTML 입력은 **독자에게 보이는 글자**만 대조면에 둔다 —
//   `src` 경로·style 값·태그·클래스·`<title>` 안쪽·CSS 블록·스크립트 블록·주석은 뺀다.
//   걷어내는 일 자체는 정본 리더(extract_article_parts 의 visibleCardText)에 맡긴다.
//     실측: 본문에 기피 어휘가 한 낱말도 없는 글이 그림 파일명('대박상권…')과 앵커
//     주석('여러분')만으로 적발 2건·exit 1 로 막혔다. 그림 경로에는 그 글의 키워드가 그대로
//     들어가므로, 톤가이드가 그 키워드와 겹치는 낱말을 기피 어휘로 올리는 날 그 브랜드의
//     **모든 편**이 걸린다(선례 — 표 머리줄을 낱말로 집었더니 본문이 전부 적발됐다).
//   ⚠ 한계 — 낱말 가운데 인라인 태그가 끼면(`강<b>추</b>`) 두 조각으로 읽혀 못 잡는다.
//     BE-61 은 숨 한 줄을 통째로 한 `<p>` 에 담으므로 실물에는 그런 자리가 없다.
//
// 계수 — 같은 문구가 alt 와 캡션에 함께 있으면 **한 자리 1건**이다 (같은 확정 A)
//   BE-61 은 캡션을 그 그림의 alt 와 같은 문구로 적는다(BE-61/SKILL.md:204-205). 그래서 사람이
//   저지른 한 자리가 두 번 찍힌다. 실측: CTA 배너 한 자리가 경로·alt·캡션으로 3건까지
//   세졌다. 이 숫자는 BE-73 이 `_73_final_qa.md` 에 코드블록으로 그대로 인용해 **사람이 읽으므로**
//   눈에 보이는 자리 수와 같아야 한다. 적발 줄은 독자가 실제로 보는 캡션 줄로 찍는다.
//     · 버린 안 B(보이는 자리마다 1건) — 한 자리가 2건으로 불어나 편끼리 심각도를 못 견준다.
//     · 버린 안 C(alt 를 통째로 제외) — 캡션을 안 다는 표지 카드가 미스캔이 된다. 허용 0 축에
//       새 구멍을 내는 것이라, 지금 고치고 있는 결함(맺음말 미스캔)과 같은 종류다.
//   캡션이 alt 와 다른 문구면 묶지 않는다 — 그건 자리가 둘이다.
//
// ⚠ alt 를 형제 축과 **일부러 다르게** 다룬다 (통합방 확인)
//   같은 발행 HTML 을 두고 이 축은 alt 를 대조면에 **남기고**, AI 티 밀도 축
//   (check_ai_tell.js)과 카드 문구 금칙 축(check_card_diction.js)은 속성을 통째로 **뺀다**.
//   맞추려 들지 말 것 — 축의 목적이 달라서 나는 갈림이다.
//     · 이 축(허용 0) — 놓치는 쪽이 치명적이다. 표지 카드는 캡션을 안 달므로 alt 를
//       빼면 그 문구를 아무도 안 본다. 미스캔은 사람이 영영 모르지만, 헛적발은 결정서에서
//       걷어낸다. 그래서 alt 를 남기고, 캡션이 되풀이하는 자리만 한 건으로 합친다.
//     · 밀도 축(임계 1.0) — 분모 위생이 관건이다. alt 는 캡션과 같은 문구라 둘 다 세면 같은
//       문장이 분모에 두 번 들어가 그림 많은 편이 불리해진다('속성은 전부 밖'으로 확정).
//   그래서 **같은 파일의 적발 수가 두 축에서 다를 수 있다.** 다른 것이 정상이다.
//
// stdout 형식은 BE-51 measure_visual_width.js 를 따른다 — BE-73 이 stdout 전문을
// _73_final_qa.md 에 코드블록으로 인용하기 때문이다.

'use strict';

const fs = require('fs');
const path = require('path');
// HTML 을 사람이 읽는 글자로 읽는 일은 형제 축과 같은 본을 쓴다 — 사본을 만들면 같은 글을
// 서로 다르게 읽는 날이 온다(extract_article_parts 머리 주석).
const {
  blank, decodeEntities, htmlText, samePhrase, visibleCardText,
} = require('./extract_article_parts');

// ── 톤가이드에서 기피 어휘 목록 뽑기 ────────────────────────────────────────

/** 제목 줄에 '기피 어휘'가 든 절을 찾는다. 본문에 그 말이 나오는 것만으로는 절이 아니다. */
const AVOID_HEADING_RE = /^[ \t]{0,3}(#{1,6})[ \t]*[^\n]*기피\s*어휘[^\n]*$/m;

/**
 * 기피 어휘 절의 본문을 잘라낸다(머리줄 다음부터 같은 급 이하 다음 제목 전까지).
 * 하위 제목(더 깊은 급)은 절 안에 남긴다 — 잘라내면 어휘가 조용히 사라진다.
 */
function avoidSection(markdown) {
  const m = AVOID_HEADING_RE.exec(String(markdown));
  if (!m) return null;
  const level = m[1].length;
  const after = String(markdown).slice(m.index + m[0].length);
  const nextRe = new RegExp(`^[ \\t]{0,3}#{1,${level}}[ \\t]+\\S`, 'm');
  const next = nextRe.exec(after);
  return next ? after.slice(0, next.index) : after;
}

/** 강조·따옴표·백틱을 벗긴 낱말. */
function cleanWord(raw) {
  return String(raw)
    .replace(/`/g, '')
    .replace(/\*\*/g, '')
    .replace(/^[*_]+|[*_]+$/g, '')
    .replace(/^["'“”‘’]+|["'“”‘’]+$/g, '')
    .trim();
}

/**
 * 표 첫 칸에서 어휘를 뽑는다.
 * 구분줄(|---|)을 본 뒤의 행만 센다 — 머리줄의 '어휘' 를 낱말로 집으면 본문의 '어휘'가
 * 전부 적발된다.
 */
function tableWords(section) {
  const words = [];
  let afterSeparator = false;
  for (const line of section.split('\n')) {
    const t = line.trim();
    if (!t.startsWith('|')) {
      afterSeparator = false; // 표 블록이 끊겼다
      continue;
    }
    const first = t.replace(/^\|/, '').replace(/\|$/, '').split('|')[0].trim();
    if (/^:?-+:?$/.test(first)) {
      afterSeparator = true;
      continue;
    }
    if (!afterSeparator) continue; // 아직 머리줄
    const w = cleanWord(first);
    if (w) words.push(w);
  }
  return words;
}

/**
 * 불릿 항목에서 어휘를 뽑는다 — 낱말은 첫 구분자 앞까지다.
 * `- 대박 — 감탄이 근거를 밀어낸다` · `- **강추**: 판단을 대신해 준다` · `- 여러분 (호칭)`
 * 체크리스트 항목(`- [ ] …`)은 어휘가 아니라 점검 문장이므로 세지 않는다.
 */
function bulletWords(section) {
  const words = [];
  for (const line of section.split('\n')) {
    const m = line.match(/^[ \t]{0,6}[-*+][ \t]+(.+)$/);
    if (!m) continue;
    const item = m[1].trim();
    if (/^\[[ xX]\]/.test(item)) continue;
    const head = item.split(/\s*(?:[:：—–]|\s-\s|\(|（|\||→|,|、)/)[0];
    const w = cleanWord(head);
    if (w) words.push(w);
  }
  return words;
}

/**
 * 톤가이드 원문 → 기피 어휘 목록.
 * @returns {{words: string[], reason: string|null}} reason 이 있으면 막아야 한다.
 */
function extractAvoidWords(markdown) {
  const section = avoidSection(markdown);
  if (section === null) {
    return {
      words: [],
      reason:
        "톤가이드에서 '기피 어휘' 절을 찾지 못했습니다 — 절 제목이 바뀌었거나 절이 빠졌습니다. " +
        '톤가이드에 기피 어휘 절을 두고 다시 시도하세요.',
    };
  }
  const fromTable = tableWords(section);
  const words = [...new Set(fromTable.length ? fromTable : bulletWords(section))];
  if (words.length === 0) {
    return {
      words: [],
      reason:
        "톤가이드의 '기피 어휘' 절에서 어휘를 한 개도 읽지 못했습니다 — 표 첫 칸 또는 불릿 목록으로 " +
        '어휘를 적어 주세요. 목록이 비었는데 통과시키면 검사가 조용히 죽습니다.',
    };
  }
  return { words, reason: null };
}

// ── 발행 HTML 의 대조면 ─────────────────────────────────────────────────────

/** 입력이 HTML 갈래인가. 갈래는 확장자로 가른다 — md 는 지금 그대로 파일 전체를 본다. */
const isHtmlInput = (file) => /\.html?$/i.test(String(file));

/** 읽는 사람에게 글자로 나가는 유일한 속성. 카드가 안 뜨면 이 글자가 대신 뜬다. */
const ALT_RE = /\balt\s*=\s*("([^"]*)"|'([^']*)')/i;

/** 태그 안에서 alt 값이 앉은 자리 [start, end). 없으면 null. */
function altRangeIn(tag) {
  const m = ALT_RE.exec(String(tag));
  if (!m) return null;
  const value = m[2] !== undefined ? m[2] : m[3];
  const start = m.index + m[0].length - value.length - 1; // 닫는 따옴표 한 칸 앞
  return { start, end: start + value.length, value };
}

/** 그 자리를 같은 길이의 다른 글자로 갈아 끼운다 — 줄 번호도 줄 안 자리도 안 어긋난다. */
function spliceSame(text, start, piece) {
  return text.slice(0, start) + piece + text.slice(start + piece.length);
}

/**
 * 그림마다 alt 가 앉은 자리와 '캡션이 그 alt 를 되풀이하는가'를 함께 낸다.
 * 캡션은 `<img>` 바로 다음 문단이다 — 본문 단락이 하나라도 끼면 그 자리는 닫힌다.
 * 캡션 서식(13px/#999)까지 보지 않는 것은 일부러다: 서식이 흔들리는 날 계수가 갈리는 것보다,
 * '그림 바로 다음에 같은 문구를 되풀이하면 한 자리'가 사람이 읽는 뜻에 가깝다.
 */
function scanAlts(html) {
  const alts = [];
  const TOKEN_RE = /<p\b([^>]*)>([\s\S]*?)<\/p>|<img\b[^>]*>/gi;
  let pending = null; // 캡션을 기다리는 그림
  let m;
  while ((m = TOKEN_RE.exec(html)) !== null) {
    const isP = m[1] !== undefined;
    const imgs = [];
    if (isP) {
      const innerAt = m.index + 2 + m[1].length + 1; // '<p' + 속성 + '>'
      const IMG_RE = /<img\b[^>]*>/gi;
      let g;
      while ((g = IMG_RE.exec(m[2])) !== null) imgs.push({ tag: g[0], at: innerAt + g.index });
    } else {
      imgs.push({ tag: m[0], at: m.index });
    }

    if (imgs.length) {
      pending = null;
      for (const img of imgs) {
        const r = altRangeIn(img.tag);
        if (r === null) continue;
        const entry = {
          start: img.at + r.start,
          value: r.value,
          text: htmlText(r.value),
          duplicated: false,
        };
        alts.push(entry);
        pending = entry; // 캡션을 기다리는 것은 마지막 그림이다
      }
      continue;
    }

    const text = htmlText(m[2]);
    if (pending && text && samePhrase(pending.text, text)) pending.duplicated = true;
    pending = null;
  }
  return alts;
}

/**
 * 발행 HTML 에서 독자에게 보이는 글자만 남긴다.
 * 걷어낸 자리는 **같은 길이의 공백**으로 남으므로 줄 번호가 원문 줄과 그대로 맞는다.
 */
function readableSurface(html) {
  // 브라우저 탭 제목과 주석은 지면에 인쇄되지 않는다.
  const source = String(html)
    .replace(/<title\b[^>]*>[\s\S]*?<\/title\s*>/gi, blank)
    .replace(/<!--[\s\S]*?-->/g, blank);

  // 태그·속성·CSS·스크립트를 걷는 일은 정본 리더에 맡긴다 — 사본을 만들면 같은 글을 서로
  // 다르게 읽는 날이 온다(정해 둔 카드 리더 단일소스가 그대로 여기에도 맞는다).
  let surface = visibleCardText(source);

  // 독자에게 글자로 나가는 alt 만 제자리에 되돌린다. 단 캡션이 그 문구를 되풀이하면 사람이
  // 쓴 한 자리이므로 캡션 쪽만 남긴다 — 적발 줄이 독자가 실제로 보는 자리가 된다.
  for (const a of scanAlts(source)) {
    if (!a.duplicated) surface = spliceSame(surface, a.start, a.value);
  }

  // 엔티티는 줄 안에서만 되돌린다. 줄이 갈리면 줄 번호가 어긋난다.
  return surface
    .split('\n')
    .map((line) => decodeEntities(line).replace(/[\r\n]+/g, ' '))
    .join('\n');
}

// ── 본문 대조 ───────────────────────────────────────────────────────────────

/** 낱말이 나온 줄과 건수. 단순 부분문자열, 겹치지 않게 센다. */
function findHits(text, word) {
  const lines = String(text).split('\n');
  const hits = [];
  let total = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    let count = 0;
    let idx = line.indexOf(word);
    while (idx !== -1) {
      count += 1;
      idx = line.indexOf(word, idx + word.length);
    }
    if (count > 0) {
      hits.push({ line: i + 1, count, text: line.trim() });
      total += count;
    }
  }
  return { total, hits };
}

/** 한 파일 판정. */
function checkFile(text, words) {
  const findings = [];
  let total = 0;
  for (const word of words) {
    const { total: n, hits } = findHits(text, word);
    if (n > 0) {
      findings.push({ word, count: n, hits });
      total += n;
    }
  }
  return { findings, total };
}

// ── 출력 ────────────────────────────────────────────────────────────────────

const MAX_QUOTE = 60;

function blockingViolation(reasons) {
  console.log('');
  console.log('[BLOCKING 위반]');
  for (const r of reasons) console.log(`  ✗ ${r}`);
}

function main(argv) {
  const [toneGuidePath, ...files] = argv;

  if (!toneGuidePath) {
    console.log('usage: node skills/BE-73/check_persona_drift.js <tone_guide_path> <파일...>');
    blockingViolation(['브랜드 ID 가 없습니다 — 어느 브랜드의 톤가이드로 잴지 정해지지 않았습니다.']);
    return 1;
  }

  console.log(`[페르소나 이탈 어휘 검사] BE-73 · 톤가이드 ${toneGuidePath}`);

  let guide;
  try {
    guide = { path: toneGuidePath, markdown: fs.readFileSync(toneGuidePath, 'utf8') };
  } catch (error) {
    blockingViolation([`톤가이드를 읽지 못했습니다: ${error.message}`]);
    return 1;
  }
  console.log(`톤가이드: ${guide.path}`);

  const { words, reason } = extractAvoidWords(guide.markdown);
  if (reason) {
    blockingViolation([`${reason} (${guide.path})`]);
    return 1;
  }
  console.log(`기피 어휘 ${words.length}개: ${words.join(', ')}`);

  if (files.length === 0) {
    blockingViolation(['검사할 파일이 없습니다 — 파일 0개를 통과로 세지 않습니다.']);
    return 1;
  }

  let anyFail = false;
  for (const file of files) {
    console.log('');
    console.log(`=== ${path.basename(file)} ===`);

    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (err) {
      anyFail = true;
      blockingViolation([`검사할 파일을 읽지 못했습니다 — ${file}${err && err.message ? `: ${err.message}` : ''}`]);
      continue;
    }

    const isHtml = isHtmlInput(file);
    if (isHtml) {
      console.log('대조면: 독자에게 보이는 글자 — 그림 경로·style·태그·<title>·주석은 세지 않는다');
    }

    const { findings, total } = checkFile(isHtml ? readableSurface(text) : text, words);
    console.log(`기피 어휘 ${words.length}개 · 적발 ${total}건`);

    if (total === 0) {
      console.log('');
      console.log('[BLOCKING 검사] ✓ PASS');
      continue;
    }

    anyFail = true;
    console.log('');
    console.log('[BLOCKING 위반]');
    for (const f of findings) {
      console.log(`  ✗ "${f.word}" ${f.count}건`);
      for (const h of f.hits) {
        // 대조면에서 걷어낸 자리는 공백으로 남아 있다 — 인용은 한 칸으로 모아 읽히게 한다.
        const line = h.text.replace(/\s+/g, ' ');
        const quote = line.length > MAX_QUOTE ? `${line.slice(0, MAX_QUOTE)}…` : line;
        console.log(`      L${h.line}  ${quote}`);
      }
    }
  }

  return anyFail ? 1 : 0;
}

if (require.main === module) {
  process.exit(main(process.argv.slice(2)));
}

module.exports = {
  avoidSection,
  extractAvoidWords,
  tableWords,
  bulletWords,
  isHtmlInput,
  scanAlts,
  readableSurface,
  findHits,
  checkFile,
  main,
};
