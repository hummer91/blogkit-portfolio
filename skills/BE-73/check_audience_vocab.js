#!/usr/bin/env node
// 오디언스 금지 어휘 검사.
//
// 한 편의 실제 산출물 — 본문(04.write/*_33_polish.md, 없으면 *_31_draft.md)과 카드 문구
// (05.optimize/*_41_images/*.html) — 에서 그 브랜드 목표에 적힌 '쓰지 말 말'이 몇 번 나오는지
// 센다. 허용 0건.
//
// 왜 이 스크립트가 있나:
//   어휘 목록을, 파일 주입 경로를·BE-31·BE-41 의 지시문을
//   만들었다. 여기까지는 전부 "문서가 그렇게 적혀 있다"까지다. 에이전트가 실제로 그렇게 쓰는지는
//   산출물을 열어 세어야만 알 수 있고, 그 셈이 손이면 다음 사람이 재현하지 못한다.
//
// ⚠ 이 검사가 맡는 것은 **적어 둔 낱말과 같은 글자**까지다. 금지어를 피하려고 뜻만 같은 다른
//    말로 바꿔 쓴 자리는 기계가 못 잡는다 — 눈 판정으로 남는다. 그 경계는 stdout 에도 적는다.
//    (이 파일에 예시 낱말조차 적지 않는다 — 목록 정본은 어휘 파일 하나뿐이어야 한다.)
//
// 목록 정본은 **어휘 파일**이다 — 이 소스에 낱말을 박아 두지 않는다(박으면 목록이 두 벌이 되고,
// 다음 편집이 반드시 갈라진다 — 단일소스 계약).
//
// 대조면
//   · 본문 — `04.write/*_33_polish.md` 중 **최신 리비전 하나**. 이후 하류가 읽는
//     정본 초안은 윤문본이고 발행 본문은 _33_polish.md → _51_mobile.md → _61_blog.html 로
//     이어진다 — 초안(_31_draft.md)을 세면 윤문이 되돌려 놓은 금지어를 영영 못 본다.
//     윤문본이 없는 BE-33 이전 옛 주차 워크스페이스는 `_31_draft.md` 최신 리비전으로 폴백하고,
//     폴백으로 잰 것은 stdout 에 밝힌다. 발행 HTML 이 아니라 .md 윤문본을 쓰는 까닭: 어휘는
//     낱말 단위 대조라 BE-51 의 호흡선 줄바꿈이 낱말을 가를 수 있어 .md 가 안전하다
//     (HTML 로 옮긴 형제 검사들과 다른 판단 — 여긴 낱말 축이다).
//     옛 리비전은 보정 전 상태라 그걸 같이 세면 고쳐진 편이 영영 빨갛다.
//   · 카드 — `05.optimize/*_41_images/*.html` 중 **최신 버전 폴더**. 카드는 PNG 지만 같은 stem 의
//     HTML 소스가 공식 산출물로 함께 남는다 — 그래서 그림을 읽지 않고 글자로 센다.
//   · 본문의 내부 주석(`<!-- FACT: ... -->`)은 세지 않는다. 독자에게 안 보인다.
//   · 다만 `<!-- IMAGE: 설명 -->` 의 **설명은 센다** — BE-31 이 '제목·본문·이미지 설명'을
//     대상으로 못박았고, 그 설명이 그대로 카드 문구·캡션이 된다. 뒤의 인자(type=·tpl=)는 뺀다.
//   · 카드 HTML 은 태그·속성값·주석·CSS·script 를 걷고 **보이는 글자만** 센다
//     (안 걷으면 금지어가 CSS 안에서 헛적발되거나, 반대로 태그 사이 글자를 놓친다).
//
// 사용법:
//   node skills/BE-73/check_audience_vocab.js [--vocab <어휘파일>] <편 워크스페이스>
//     --vocab  어휘 목록을 워크스페이스 밖에서 지정한다. 어휘 없이 돌린 편을 **같은 목록으로**
//              재는 대조군 측정에 쓴다(그 편의 워크스페이스에는 어휘 파일이 없기 때문).
//
// 종료 코드
//   0 위반 없음 · 1 금지 어휘 적발 · 2 사용법/입력 오류 · 3 어휘 주입 없음(측정 못 함)
//   ⚠ 3 을 1 이나 0 에 합치지 않는다 — 합치면 "어휘가 없어 못 쟀다"와 "깨끗하다"가 같은
//     모양이 되어, 스크립트가 헛돌아도 통과로 읽힌다(실측).
//
// stdout 형식은 BE-51 measure_visual_width.js 와 check_card_diction.js 를 따른다 —
// BE-73 이 stdout 전문을 결정서에 코드블록으로 인용하기 때문이다.

'use strict';

const fs = require('node:fs');
const path = require('node:path');

// 어휘 파일 이름은 정한 계약이다 — 여기서 다시 적으면 파일명이 갈라진다.
const { AUDIENCE_VOCAB_FILENAME } = require(path.resolve(__dirname, '..', '..', 'lib', 'audience-vocabulary.js'));

// 카드 HTML 에서 보이는 글자를 뽑는 일의 정본은 추출 모듈 하나다 — 이 파일이 먼저 지었지만
// 카드 문구 금칙 축과 함께 쓰려고 그리로 옮겼다. 사본을 여기 되살리지 않는다.
const { visibleCardText } = require('./extract_article_parts');

// 어휘 파일의 목록 줄 라벨. 낱말이 아니라 **표 머리글**이라 여기 둔다.
// 목록 줄(`- <라벨>: a, b`)만 본다 — 안내 문장에도 같은 라벨이 따옴표로 들어 있어서,
// 줄 시작을 안 박으면 안내 문장이 통째로 낱말로 끌려온다(실측).
const AVOID_LABEL = '쓰지 말 말';

const BAR = '='.repeat(64);
const THIN = '-'.repeat(64);

// ── 인자 ──────────────────────────────────────────────────────────────────────
function parseArgs(argv) {
  const out = { vocab: null, dir: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--vocab') {
      i += 1;
      if (i >= argv.length) return { error: '--vocab 뒤에 어휘 파일 경로가 없다.' };
      out.vocab = argv[i];
    } else if (a.startsWith('--')) {
      return { error: `모르는 옵션: ${a}` };
    } else if (out.dir === null) {
      out.dir = a;
    } else {
      return { error: '편 워크스페이스는 하나만 준다.' };
    }
  }
  if (out.dir === null) return { error: '편 워크스페이스 경로가 없다.' };
  return out;
}

function usage() {
  return [
    '사용법: node skills/BE-73/check_audience_vocab.js [--vocab <어휘파일>] <편 워크스페이스>',
    '',
    '  <편 워크스페이스>  04.write/ 와 05.optimize/ 를 품은 편 폴더',
    `  --vocab <경로>     어휘 목록을 워크스페이스 밖에서 지정한다(기본: <워크스페이스>/${AUDIENCE_VOCAB_FILENAME})`,
    '',
    '종료 코드: 0 위반 없음 · 1 적발 · 2 사용법/입력 오류 · 3 어휘 주입 없음(측정 못 함)',
  ].join('\n');
}

// ── 어휘 목록 ─────────────────────────────────────────────────────────────────
/**
 * 어휘 파일에서 '쓰지 말 말'만 뽑는다. 오디언스별 블록과 맨 끝 전체 합집합에 같은 낱말이
 * 겹쳐 적히므로 순서를 지키며 중복만 걷는다(정렬 금지 — 적은 순서가 곧 우선순위다).
 */
function parseAvoidWords(markdown) {
  const seen = new Set();
  const words = [];
  for (const rawLine of markdown.split('\n')) {
    const line = rawLine.trim();
    if (!line.startsWith('- ')) continue;                 // 목록 줄만 — 안내 문장은 낱말이 아니다
    const body = line.slice(2);
    const colon = body.indexOf(':');
    if (colon < 0) continue;
    if (body.slice(0, colon).trim() !== AVOID_LABEL) continue;  // '쓸 말' 줄은 금지어가 아니다
    for (const piece of body.slice(colon + 1).split(',')) {
      const word = piece.trim();
      if (!word || seen.has(word)) continue;
      seen.add(word);
      words.push(word);
    }
  }
  return words;
}

// ── 대조면 찾기 ───────────────────────────────────────────────────────────────
// `_v01.2_` 의 (01, 2). 못 읽으면 null — 이름순 폴백으로 넘긴다.
function versionOf(name) {
  const m = /_v(\d+)\.(\d+)_/.exec(name);
  return m ? [Number(m[1]), Number(m[2])] : null;
}

function pickLatest(names) {
  if (names.length === 0) return null;
  const versioned = names.filter((n) => versionOf(n));
  if (versioned.length === 0) return names.slice().sort().pop();
  return versioned.slice().sort((a, b) => {
    const [am, ar] = versionOf(a);
    const [bm, br] = versionOf(b);
    return am - bm || ar - br;
  }).pop();
}

function listDir(dir) {
  try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
}

// 04.write 에서 주어 접미사(_33_polish.md·_31_draft.md)의 최신 리비전 하나. 없으면 null.
function latestBody(ws, suffix) {
  const dir = path.join(ws, '04.write');
  const names = listDir(dir).filter((e) => e.isFile() && e.name.endsWith(suffix)).map((e) => e.name);
  const pick = pickLatest(names);
  return pick ? path.join(dir, pick) : null;
}

/**
 * 본문 대조면 — 윤문본이 정본, 초안은 옛 주차 폴백.
 * 발행 본문은 윤문본에서 시작해 _51_mobile.md → _61_blog.html 로 이어지므로 윤문본을 잰다.
 * 어느 쪽을 쟀는지 label·fallback 로 밝혀 stdout 에 그대로 드러낸다.
 */
function findBody(ws) {
  const polish = latestBody(ws, '_33_polish.md');
  if (polish) return { abs: polish, label: '윤문', fallback: false };
  const draft = latestBody(ws, '_31_draft.md');
  if (draft) return { abs: draft, label: '초안', fallback: true };
  return null;
}

function findCards(ws) {
  const dir = path.join(ws, '05.optimize');
  const folders = listDir(dir).filter((e) => e.isDirectory() && e.name.endsWith('_41_images')).map((e) => e.name);
  const pick = pickLatest(folders);
  if (!pick) return [];
  const folder = path.join(dir, pick);
  return listDir(folder)
    .filter((e) => e.isFile() && e.name.toLowerCase().endsWith('.html'))
    .map((e) => path.join(folder, e.name))
    .sort();
}

// ── 글자 고르기 ───────────────────────────────────────────────────────────────
// 지운 자리를 같은 길이의 공백으로 바꾼다 — 줄 번호와 줄 안 위치가 어긋나지 않는다.
function blank(text) {
  return text.replace(/[^\n]/g, ' ');
}

// full 안에서 [keepStart, keepEnd) 만 남기고 나머지는 공백으로.
function keepOnly(full, keepStart, keepEnd) {
  return blank(full.slice(0, keepStart)) + full.slice(keepStart, keepEnd) + blank(full.slice(keepEnd));
}

/**
 * 초안(마크다운)에서 독자에게 닿는 글자만 남긴다.
 * IMAGE 플레이스홀더는 설명만 남기고(그 설명이 곧 카드 문구가 된다), 그 밖의 주석은 통째로 지운다.
 */
function visibleDraftText(md) {
  return md.replace(/<!--[\s\S]*?-->/g, (full) => {
    const m = /^<!--\s*IMAGE\s*:/i.exec(full);
    if (!m) return blank(full);                    // FACT 태그 등 내부 주석
    const start = m[0].length;
    const rest = full.slice(start, full.length - 3); // 닫는 '-->' 앞까지
    const cut = rest.indexOf('|');                   // 뒤의 type=·tpl= 인자는 설명이 아니다
    const end = start + (cut < 0 ? rest.length : cut);
    return keepOnly(full, start, end);
  });
}

const NAMED_ENTITIES = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", ensp: ' ', emsp: ' ', thinsp: ' ' };

// 줄 단위로 푼다 — 길이가 바뀌어도 줄 번호는 이미 정해진 뒤라 어긋나지 않는다.
function decodeEntities(line) {
  return line
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&([a-z]+);/gi, (full, name) => {
      const hit = NAMED_ENTITIES[name.toLowerCase()];
      return hit === undefined ? full : hit;
    })
    .replace(/ /g, ' ');
}

// ── 세기 ──────────────────────────────────────────────────────────────────────
function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * 낱말 하나의 검색 규칙.
 *   한글·기호만인 말   → 그대로 부분 일치. 한국어는 낱말 사이가 안 띄어져서 경계를 걸면 다 빠져나간다.
 *   영문·숫자가 섞인 말 → 낱말 경계. 안 걸면 더 긴 영어 낱말 속에 우연히 든 철자가 헛적발된다.
 */
function matcherFor(word) {
  const body = escapeRe(word);
  if (/[A-Za-z0-9]/.test(word)) {
    return new RegExp(`(?<![A-Za-z0-9_])${body}(?![A-Za-z0-9_])`, 'gi');
  }
  return new RegExp(body, 'g');
}

function excerpt(line, index, word) {
  const from = Math.max(0, index - 18);
  const to = Math.min(line.length, index + word.length + 18);
  return `${from > 0 ? '…' : ''}${line.slice(from, to).trim()}${to < line.length ? '…' : ''}`;
}

/** 한 파일에서 적발 목록을 만든다. */
function scan(label, absPath, relPath, visibleText, words) {
  const hits = [];
  const lines = visibleText.split('\n');
  lines.forEach((raw, i) => {
    const line = decodeEntities(raw);
    if (!line.trim()) return;
    for (const word of words) {
      const re = matcherFor(word);
      let m = re.exec(line);
      while (m) {
        hits.push({ word, label, relPath, line: i + 1, text: excerpt(line, m.index, word) });
        m = re.exec(line);
      }
    }
  });
  return hits;
}

// ── 본체 ──────────────────────────────────────────────────────────────────────
function main(argv) {
  const args = parseArgs(argv);
  if (args.error) {
    console.error(`오류: ${args.error}\n\n${usage()}`);
    return 2;
  }

  const ws = path.resolve(args.dir);
  if (!fs.existsSync(ws) || !fs.statSync(ws).isDirectory()) {
    console.error(`오류: 편 워크스페이스가 없다 — ${ws}\n\n${usage()}`);
    return 2;
  }

  const lines = [];
  lines.push('BE-73 오디언스 금지 어휘 검사');
  lines.push(BAR);

  // ── 어휘 목록
  const external = args.vocab !== null;
  const vocabPath = external ? path.resolve(args.vocab) : path.join(ws, AUDIENCE_VOCAB_FILENAME);
  if (!fs.existsSync(vocabPath)) {
    if (external) {
      console.error(`오류: 지정한 어휘 파일이 없다 — ${vocabPath}`);
      return 2;
    }
    // 주입 없이 돈 편이다. 이건 통과가 아니라 **못 잰 것**이다 — 종료 코드도 문장도 가른다.
    lines.push(`어휘 파일: ${vocabPath} (없음)`);
    lines.push('');
    lines.push(THIN);
    lines.push(`판정: 어휘 주입 없음 — ${AUDIENCE_VOCAB_FILENAME} 이 없어 잴 수 없다(통과가 아니다).`);
    lines.push(`      어휘 없이 돈 편을 재려면 --vocab 로 목록을 지정한다.`);
    console.log(lines.join('\n'));
    return 3;
  }

  const words = parseAvoidWords(fs.readFileSync(vocabPath, 'utf8'));
  lines.push(`어휘 파일: ${vocabPath}${external ? ' (외부 지정 --vocab)' : ''}`);
  if (words.length === 0) {
    lines.push('');
    lines.push(THIN);
    lines.push(`판정: 어휘 주입 없음 — 어휘 파일에 '${AVOID_LABEL}' 줄이 없어 잴 수 없다(통과가 아니다).`);
    console.log(lines.join('\n'));
    return 3;
  }
  lines.push(`금지 어휘 ${words.length}개: ${words.join(', ')}`);

  // ── 대조면
  const body = findBody(ws);
  if (!body) {
    console.error(`오류: 잴 본문이 없다 — 윤문본(04.write/*_33_polish.md)도 초안(04.write/*_31_draft.md)도 없다: ${ws}`);
    return 2;
  }
  const cards = findCards(ws);
  if (cards.length === 0) {
    console.error(`오류: 잴 카드 HTML이 없다 — 최신 05.optimize/*_41_images/*.html 세트를 찾지 못했습니다: ${ws}`);
    return 2;
  }

  // md 면 본문 리더(visibleDraftText), 아니면 카드 리더(visibleCardText) — 둘 다 정본 하나를 재사용.
  const targets = [
    { label: body.label, abs: body.abs, rel: path.relative(ws, body.abs), md: true },
    ...cards.map((c) => ({ label: '카드', abs: c, rel: path.relative(ws, c) })),
  ];

  lines.push('검사 대상:');
  lines.push(`  · ${body.label}  ${targets[0].rel}${body.fallback ? ' (폴백 — 윤문본 없음)' : ''}`);
  for (const t of targets.filter((t) => !t.md)) lines.push(`  · ${t.label}  ${t.rel}`);
  lines.push('');

  // ── 세기
  const hits = [];
  for (const t of targets) {
    const raw = fs.readFileSync(t.abs, 'utf8');
    const visible = t.md ? visibleDraftText(raw) : visibleCardText(raw);
    hits.push(...scan(t.label, t.abs, t.rel, visible, words));
  }

  lines.push(`적발 ${hits.length}건`);
  for (const h of hits) lines.push(`  [${h.word}] ${h.relPath}:${h.line} · ${h.text}`);
  lines.push('');
  lines.push('셈에서 빠지는 것: 뜻은 같은데 다르게 쓴 말은 기계가 못 잡는다 — 눈 판정으로 남는다.');
  lines.push('');
  lines.push(THIN);
  lines.push(
    `판정: 위반 ${hits.length}건 · 금지 어휘 ${words.length}개 · ${body.label} 1편${body.fallback ? '(폴백)' : ''} + 카드 ${cards.length}장 검사`
  );

  console.log(lines.join('\n'));
  return hits.length === 0 ? 0 : 1;
}

if (require.main === module) {
  process.exit(main(process.argv.slice(2)));
}

module.exports = { parseAvoidWords, visibleDraftText, visibleCardText, matcherFor, main };
