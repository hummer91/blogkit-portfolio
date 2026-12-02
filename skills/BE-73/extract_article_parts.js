// 발행 HTML·카드 HTML 에서 측정면을 꺼내는 추출 모듈.
//
// 두 검사 스크립트가 이 한 본을 나눠 쓴다 — check_caption_dup.js 와 check_card_diction.js.
// 소제목·캡션·alt·카드 타이틀을 뽑는 일은 둘이 똑같기 때문이고, 각자 뽑으면 같은 글을
// 서로 다르게 읽는 날이 온다.
//
// 이 모듈이 아는 구조 계약 (근거는 문서에 있다)
//   · 소제목 — 네이버가 h1~h6 를 막아서, 소제목은
//     `<p style="font-size:20px; font-weight:700; ...">## 섹션 제목</p>` 로 쓴다.
//     `##` 마커가 본문에 **글자로 남는다**(skills/BE-61/SKILL.md:170).
//     ⚠ 글 제목(H1)도 같은 방식이라 `# 제목` 이 22px/800 `<p>` 안에 남아 있다.
//     마커만 보고 훑으면 제목까지 소제목으로 세므로 **마커와 스타일 서명을 함께** 본다.
//   · 캡션 — `<img>` **바로 다음**의 `font-size: 13px; color: #999` 인 `<p>` 이고,
//     alt 와 같은 문구다(BE-61/SKILL.md:204-205). 표지 카드에는 캡션을 달지 않는다.
//   · 카드 — `05.optimize/<slug>_41_images/` 안에 PNG 와 **같은 stem** 으로 짝지어 있다.
//     타이틀 요소는 표지가 `.q-main`, 일반 카드가 `.title` 이다.
//   · 카드에서 **독자가 읽는 문구**는 `<div class="card">` **상자 안** 글자 전부다.
//     카드 파일에는 상자 **밖**에 파일명이 두 군데 찍힌다 — `<title>` 태그와 `.label` 뱃지
//     (BE-41/SKILL.md:364 의 카드 식별자 서식). 이 둘은 개발용 표식이지 카드에 인쇄되는 문구가
//     아니므로 대조면에 넣지 않는다. 넣으면 내부 용어 금칙이 전 카드에서 헛걸린다(실측).
//
// 측정에서 HTML 주석은 걷어낸다. 주석 안 글자는 독자에게 안 보이므로 세면 거짓 적발이 된다.
// (주석이 '있는지 없는지'를 보는 가드는 만들지 않는다 — 그건 아무것도 안 하고도 초록인 함정이다.)
//
// ⚠ 카드 HTML 에서 보이는 글자를 뽑는 구현(`visibleCardText`)의 **정본은 이 모듈 하나다**.
//    `check_audience_vocab.js` 가 먼저 지었던 것을 여기로 옮겼고, 그쪽은 이제 이 모듈을
//    가져다 쓴다. 사본을 만들지 않는다 — 사본이 생기면 같은 카드를 서로 다르게 읽는 날이 온다.

'use strict';

const fs = require('fs');
const path = require('path');

/** 품음 판정의 최소 길이. 이보다 짧은 문구는 우연히 겹쳐 헛걸림을 만든다. */
const MIN_CONTAIN = 4;

const stripComments = (html) => String(html).replace(/<!--[\s\S]*?-->/g, ' ');

/** 엔티티를 사람이 읽는 글자로 되돌린다. 캡션에 `&nbsp;` 가 흔하다. */
function decodeEntities(text) {
  return String(text)
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/gi, '&');
}

/** HTML 조각에서 사람이 읽는 글자만 남긴다. `<br>` 는 줄바꿈이므로 공백으로 편다. */
function htmlText(fragment) {
  return decodeEntities(
    stripComments(fragment)
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<[^>]*>/g, ' '),
  ).replace(/\s+/g, ' ').trim();
}

/** 견주기 전 다듬는다 — 공백·문장부호를 지우고 라틴 문자는 소문자로 모은다. */
const PUNCT_RE = /[\s.,!?~·…‥"'“”‘’「」『』()[\]{}:;、。，！？\-–—_/\\|]/g;
const normalizePhrase = (text) => String(text == null ? '' : text)
  .normalize('NFC')
  .replace(PUNCT_RE, '')
  .toLowerCase();

/**
 * 두 문구가 '같은 문구'인가 (사용자 확정 A).
 * 다듬은 뒤 같으면 같은 문구이고, 한쪽이 다른 쪽을 **통째로 품고** 있어도 같은 문구로 본다
 * (소제목 뒤에 꼬리말만 붙인 재탕이 흔하다). 단 짧은 쪽이 MIN_CONTAIN 자 미만이면 안 잡는다.
 */
function samePhrase(a, b) {
  const x = normalizePhrase(a);
  const y = normalizePhrase(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  if (short.length < MIN_CONTAIN) return false;
  return long.includes(short);
}

/** 소제목 줄에서 마커와 번호를 벗겨 낸다 — `## 1. 지금 사도 되는가` → `지금 사도 되는가` */
const headingText = (raw) => String(raw)
  .replace(/^#{1,6}\s*/, '')
  .replace(/^\d+\s*[.)]\s*/, '')
  .trim();

const attrsOf = (tag) => String(tag).replace(/\s+/g, '');
const isHeadingP = (attrs) => /font-size:20px/i.test(attrsOf(attrs)) && /font-weight:700/i.test(attrsOf(attrs));
const isCaptionP = (attrs) => /font-size:13px/i.test(attrsOf(attrs)) && /color:#999/i.test(attrsOf(attrs));

const attrValue = (tag, name) => {
  const m = new RegExp(`${name}\\s*=\\s*"([^"]*)"`, 'i').exec(String(tag));
  return m ? m[1] : null;
};

/** 이미지 주소에서 카드 stem 을 딴다. 실물 규약은 `workspace-relative-path=<절대경로>` 다. */
function stemOfSrc(src) {
  let s = String(src || '');
  if (!s) return null;
  const q = /[?&]path=([^&]*)/.exec(s);
  if (q) s = q[1];
  try { s = decodeURIComponent(s); } catch { /* 인코딩이 아니면 원문 그대로 쓴다 */ }
  const base = (s.split(/[?#]/)[0].split('/').pop() || '').trim();
  return base.replace(/\.[^.]+$/, '') || null;
}

/**
 * 발행 HTML 을 소제목 목록과 그림 목록으로 가른다.
 * 그림마다 그 자리의 **직전 소제목**을 달아 둔다 — 이 대응이 캡션 중복 판정의 전부다.
 * @returns {{headings: {raw:string,text:string,index:number}[], images: object[]}}
 */
function parseBlog(html) {
  const clean = stripComments(html);
  const headings = [];
  const images = [];
  let current = null;   // 직전 소제목
  let pending = null;   // 캡션을 기다리는 그림 (바로 다음 p 만 캡션이다)

  const TOKEN_RE = /<p\b([^>]*)>([\s\S]*?)<\/p>|<img\b([^>]*)>/gi;
  let m;
  while ((m = TOKEN_RE.exec(clean)) !== null) {
    const isP = m[1] !== undefined;
    const attrs = isP ? m[1] : m[3];
    const inner = isP ? m[2] : '';
    const imgTags = isP ? (inner.match(/<img\b[^>]*>/gi) || []) : [m[0]];

    if (imgTags.length) {
      for (const tag of imgTags) {
        const alt = htmlText(attrValue(tag, 'alt') || '');
        const img = {
          stem: stemOfSrc(attrValue(tag, 'src')),
          src: attrValue(tag, 'src'),
          alt: alt || null,
          caption: null,
          heading: current ? current.raw : null,
          headingText: current ? current.text : null,
          card: null,
        };
        images.push(img);
        pending = img;
      }
      continue;
    }

    const text = htmlText(inner);
    if (isHeadingP(attrs) && /^#{2,6}/.test(text)) {
      const h = { raw: text, text: headingText(text), index: headings.length };
      headings.push(h);
      current = h;
      pending = null;
      continue;
    }
    if (isCaptionP(attrs) && pending && pending.caption === null && text) {
      pending.caption = text;
      pending = null;
      continue;
    }
    pending = null;   // 본문 단락이 끼면 캡션 자리가 닫힌다
  }

  return { headings, images };
}

/**
 * class 로 고른 요소의 안쪽을 꺼낸다.
 * 카드는 `<div>` 가 여러 겹이라 게으른 `</div>` 짝짓기로는 **바깥 상자가 안쪽 첫 닫힘을
 * 제 짝으로 먹어** 정작 타이틀을 건너뛴다. 그래서 같은 태그 이름의 열림·닫힘을 세어 짝을 찾는다.
 */
function findElementInner(html, className) {
  const OPEN_RE = /<(\w+)\b[^>]*class\s*=\s*"([^"]*)"[^>]*>/gi;
  let m;
  while ((m = OPEN_RE.exec(html)) !== null) {
    if (!m[2].trim().split(/\s+/).includes(className)) continue;
    const tag = m[1];
    const start = m.index + m[0].length;
    const SCAN_RE = new RegExp(`<${tag}\\b[^>]*>|</${tag}\\s*>`, 'gi');
    SCAN_RE.lastIndex = start;
    let depth = 1;
    let s;
    while ((s = SCAN_RE.exec(html)) !== null) {
      depth += s[0][1] === '/' ? -1 : 1;
      if (depth === 0) return html.slice(start, s.index);
    }
    return html.slice(start);
  }
  return null;
}

/** 지운 자리를 같은 길이의 공백으로 바꾼다 — 줄 번호와 줄 안 위치가 어긋나지 않는다. */
function blank(text) {
  return String(text).replace(/[^\n]/g, ' ');
}

/**
 * 카드 HTML 에서 보이는 글자만 남긴다 — CSS·script·주석·태그·속성값을 걷는다.
 * (안 걷으면 금지어가 CSS 안에서 헛적발되거나, 반대로 태그 사이 글자를 놓친다.)
 *
 * 이 함수가 **카드 리더의 정본**이다 — `check_audience_vocab.js` 에 먼저 지었고,
 * 여기로 옮겨 두 검사가 같은 본을 쓰게 했다.
 */
function visibleCardText(html) {
  return String(html)
    .replace(/<style\b[\s\S]*?<\/style\s*>/gi, blank)
    .replace(/<script\b[\s\S]*?<\/script\s*>/gi, blank)
    .replace(/<!--[\s\S]*?-->/g, blank)
    .replace(/<[^>]*>/g, blank);
}

/** 카드에서 '독자가 읽는 문구'의 경계 — BE-41 카드 식별자 서식이 정해 둔 상자다. */
const CARD_BOX_CLASS = 'card';

/**
 * 카드 상자 안 글자를 **줄 단위로** 내준다 (사용자 확정 A).
 * 적발 줄에 "어느 카드의 어느 문구"가 찍혀야 사람이 결정서를 쓸 수 있으므로, 카드 한 장을
 * 한 덩이로 뭉치지 않고 소스 줄을 그대로 단위로 쓴다.
 *
 * `<br>` 은 한 문구 안의 줄바꿈이라 **먼저 공백으로 편다**. 그러지 않으면 소스에서 `<br>` 뒤에
 * 줄이 갈린 문구가 두 조각으로 읽혀, 걸쳐 있는 금칙 문구를 놓친다.
 *
 * @returns {string[]|null} 상자를 못 찾으면 null — 부르는 쪽이 '통과'가 아니라 '못 읽음'으로 다룬다.
 */
function cardTextLines(html) {
  const box = findElementInner(String(html), CARD_BOX_CLASS);
  if (box === null) return null;

  return visibleCardText(box.replace(/<br\s*\/?>\s*/gi, ' '))
    .split('\n')
    .map((line) => decodeEntities(line).replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

/**
 * 카드 HTML 에서 타이틀·표지 여부·상자 안 글자를 꺼낸다.
 * 표지 판별은 두 갈래다 — `tpl=cover` 표식과 `.q-main` 타이틀 요소. 한쪽만 보면
 * 템플릿이 흔들리는 날 표지가 일반 카드로 세어져 캡션 중복 축이 헛걸린다.
 */
function parseCard(html) {
  const raw = String(html);
  const isCover = /tpl\s*=\s*cover/i.test(raw) || /class\s*=\s*"[^"]*\bq-main\b[^"]*"/i.test(raw);
  const clean = stripComments(raw);

  const inner = findElementInner(clean, 'q-main') ?? findElementInner(clean, 'title');
  return {
    title: inner === null ? null : (htmlText(inner) || null),
    isCover,
    lines: cardTextLines(clean),
  };
}

// ── 에피소드 워크스페이스 찾기 ───────────────────────────────────────────────

const listDir = (dir) => { try { return fs.readdirSync(dir); } catch { return []; } };
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };

// `_v01.10_` sorts after `_v01.9_`; plain lexicographic sorting does not.
function artifactVersion(name) {
  const match = /_v(\d+)\.(\d+)_/i.exec(String(name));
  return match ? [Number(match[1]), Number(match[2])] : null;
}

function latestArtifact(names) {
  if (!names.length) return null;
  return names.slice().sort((a, b) => {
    const av = artifactVersion(a);
    const bv = artifactVersion(b);
    if (av && bv) return av[0] - bv[0] || av[1] - bv[1] || a.localeCompare(b);
    if (av) return 1;
    if (bv) return -1;
    return a.localeCompare(b);
  }).pop();
}

/**
 * 입력을 에피소드 자리로 푼다 (사용자 확정 A) — **에피소드 폴더도, 발행 HTML 파일도** 받는다.
 * 폴더면 `07.publish/*_61_blog.html` 을 찾고, 파일이면 두 단계 위를 에피소드 폴더로 본다.
 */
function resolveEpisode(input) {
  const target = path.resolve(String(input));
  let stat;
  try { stat = fs.statSync(target); } catch {
    throw new Error(`읽을 수 없는 자리입니다: ${input}`);
  }

  let episodeDir;
  let blogPath;
  if (stat.isDirectory()) {
    episodeDir = target;
    const publishDir = path.join(target, '07.publish');
    const found = latestArtifact(listDir(publishDir).filter((n) => /_61_blog\.html$/i.test(n)));
    if (!found) throw new Error(`발행 HTML(07.publish/*_61_blog.html)을 찾지 못했습니다: ${input}`);
    blogPath = path.join(publishDir, found);
  } else {
    if (!/_61_blog\.html$/i.test(path.basename(target))) {
      throw new Error(`명시 파일은 *_61_blog.html 이어야 합니다: ${input}`);
    }
    blogPath = target;
    episodeDir = path.dirname(path.dirname(target));
  }

  const slug = path.basename(episodeDir);
  const optimizeDir = path.join(episodeDir, '05.optimize');
  const blogVersion = artifactVersion(path.basename(blogPath));
  const folders = listDir(optimizeDir)
    .filter((n) => /_41_images$/i.test(n) && isDir(path.join(optimizeDir, n)));
  const sameVersion = blogVersion
    ? folders.filter((name) => {
      const version = artifactVersion(name);
      return version && version[0] === blogVersion[0] && version[1] === blogVersion[1];
    })
    : [];
  // 버전이 명시된 HTML에 다른 버전 카드를 붙이는 것은 조용한 오감사다. 같은 버전이
  // 없으면 존재하지 않는 예상 경로를 돌려 readEpisode가 명시적으로 막게 한다.
  const pickedImages = blogVersion ? latestArtifact(sameVersion) : latestArtifact(folders);
  const imagesDir = pickedImages ? path.join(optimizeDir, pickedImages) : path.join(optimizeDir, `${slug}_41_images`);

  return { episodeDir, blogPath, imagesDir, slug };
}

/**
 * 한 편의 측정면을 통째로 읽는다 — 소제목·그림(캡션·alt)·카드 목록.
 * 카드 폴더가 없거나 카드가 0장이면 **막는다**. 0장을 조용히 통과로 세면 두 축이 함께 죽는다.
 */
function readEpisode(input) {
  const at = resolveEpisode(input);

  let blogHtml;
  try { blogHtml = fs.readFileSync(at.blogPath, 'utf8'); } catch (err) {
    throw new Error(`발행 HTML 을 읽지 못했습니다: ${at.blogPath}${err && err.message ? ` (${err.message})` : ''}`);
  }

  if (!isDir(at.imagesDir)) {
    throw new Error(`카드 폴더(05.optimize/*_41_images)를 찾지 못했습니다 — 0장을 통과로 세지 않습니다: ${at.imagesDir}`);
  }
  const cardFiles = listDir(at.imagesDir).filter((n) => /\.html?$/i.test(n)).sort();
  if (!cardFiles.length) {
    throw new Error(`카드 HTML 이 0장입니다 — 통과로 세지 않습니다: ${at.imagesDir}`);
  }

  const cards = cardFiles.map((name) => {
    const file = path.join(at.imagesDir, name);
    const parsed = parseCard(fs.readFileSync(file, 'utf8'));
    return {
      name,
      file,
      stem: name.replace(/\.html?$/i, ''),
      title: parsed.title,
      isCover: parsed.isCover,
      lines: parsed.lines,
    };
  });

  const { headings, images } = parseBlog(blogHtml);
  const byStem = new Map(cards.map((c) => [c.stem, c]));
  for (const img of images) img.card = img.stem ? (byStem.get(img.stem) || null) : null;

  return { ...at, headings, images, cards };
}

module.exports = {
  MIN_CONTAIN,
  CARD_BOX_CLASS,
  stripComments,
  decodeEntities,
  htmlText,
  blank,
  visibleCardText,
  cardTextLines,
  normalizePhrase,
  samePhrase,
  headingText,
  stemOfSrc,
  findElementInner,
  parseBlog,
  parseCard,
  artifactVersion,
  latestArtifact,
  resolveEpisode,
  readEpisode,
};
