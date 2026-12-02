#!/usr/bin/env node
// 카드·캡션 문구 금칙 검사 (BE-73 기계 체크).
//
// 인포그래픽 카드 문구와 발행 HTML 캡션에 금칙어가 있으면 잡아낸다. 허용 0건,
// 하나라도 걸리면 exit 1.
//
// ⚠ 이 검사가 맡는 것은 **적어 둔 낱말과 같은 글자**까지다. 뜻은 같은데 다르게 쓴 과장·광고
//    문구는 기계가 못 잡고 BE-71 의 눈 판정으로 남는다. 그 경계는 stdout 에도 적는다.
//
// 대조면 (정해 둔 것을 카드 본문까지 넓혔다)
//   · 카드 문구 — `05.optimize/<slug>_41_images/*.html` 의 `<div class="card">` **상자 안**
//     글자 전부. 타이틀뿐 아니라 머리말·부제·요약행·브랜드바까지 카드에 인쇄되는 글자를 다 본다.
//     이 축을 만들게 한 실제 사례가 타이틀이 아니라 카드 **안 문구** 자리였다(승격 검토).
//     표지 카드도 넣는다 — 표지 예외는 캡션 중복 축만의 것이다.
//   · 상자 **밖**(`<title>` 태그 · `.label` 뱃지)은 안 본다. 거기 찍히는 건 카드 파일명이라
//     내부 용어 금칙이 전 카드에서 헛걸린다(픽스처 18장 실측). 경계는 BE-41/SKILL.md:364 서식.
//   · 상자를 못 찾은 카드는 **통과가 아니라 입력 오류(exit 2)** 다. 0줄을 조용히 통과로 세면
//     검사가 헛돌아도 초록이 된다.
//   · 캡션 — `07.publish/*_61_blog.html` 의 `<img>` 바로 다음 회색 `<p>`.
//   · alt 는 **넣지 않는다.** alt 와 캡션은 구조 계약상 같은 문구라(BE-61:199) 둘 다 세면
//     한 사고가 두 번 잡힌다.
//   · HTML 주석은 걷어낸 뒤 잰다. 주석 안 글자는 독자에게 안 보인다.
//
// 사용법:
//   node skills/BE-73/check_card_diction.js <에피소드 폴더 | _61_blog.html ...>
// exit: 0 통과 · 1 금칙어 적발 · 2 사용법/입력 오류
//
// stdout 형식은 BE-51 measure_visual_width.js 를 따른다 — BE-73 이 stdout 전문을
// _73_final_qa.md 에 코드블록으로 인용하기 때문이다.

'use strict';

const path = require('path');
const { readEpisode } = require('./extract_article_parts');

/**
 * 금칙어 — **이 목록이 정본이다.** 문서·테스트에 사본을 만들지 않는다
 * (사본이 생기면 다음 편집이 반드시 갈라진다).
 *
 * 갈래와 출처를 함께 적는다. 적발 줄에 "무엇이 왜 걸렸는지"가 같이 나가야 사람이 결정서를
 * 쓸 수 있고, 나중에 목록을 늘릴 때 근거 없는 낱말이 슬쩍 끼는 것을 막는다.
 *
 * 담는 기준(사용자 확정 A): **문서에 근거가 있는 낱말만** 담는다. 문서에 없는 광고 문구까지
 * 넓히면 "누가 정했나"가 생기고, 멀쩡한 문구를 막아 이 축을 못 쓰게 만든다.
 */
const BANNED_TERMS = [
  // ① 금지 용어 — 근거 없는 출처 표기 (→ "시장 추정치" 를 쓴다)
  { term: '블로거 분석', category: '금지 용어', source: 'BE-73 SKILL.md §F' },

  // ② 과장 표현 — 근거 없는 최상급
  { term: '최고', category: '과장 표현', source: 'BE-73 SKILL.md §F' },
  { term: '최대', category: '과장 표현', source: 'BE-73 SKILL.md §F' },
  { term: '유일', category: '과장 표현', source: 'BE-73 SKILL.md §F' },

  // ③ 광고성 — 매수를 부추기는 문구
  { term: '투자 기회', category: '광고성', source: 'BE-73 SKILL.md §F' },
  { term: '지금이 적기', category: '광고성', source: 'BE-73 SKILL.md §F' },

  // ④ 단정 표현 — 오르내림을 못 박는 말
  { term: '반드시 오른다', category: '단정 표현', source: 'BE-73 SKILL.md §F' },
  { term: '확실히', category: '단정 표현', source: 'BE-73 SKILL.md §F' },

  // ⑤ 내부 용어 — 템플릿 이름이 그대로 독자에게 나간 자리
  { term: 'INF', category: '내부 용어', source: 'BE-61 SKILL.md:200' },
  { term: 'CTA', category: '내부 용어', source: 'BE-61 SKILL.md:200' },
  { term: '질문카드', category: '내부 용어', source: 'BE-61 SKILL.md:200' },
  { term: '썸네일', category: '내부 용어', source: 'BE-61 SKILL.md:200' },
];

const LIMIT_NOTE = '[경계] 기계는 적어 둔 낱말과 같은 글자만 잡는다. 뜻만 같고 다르게 쓴 과장·광고 문구는 BE-71 의 눈 판정으로 남는다.';

const isAsciiTerm = (term) => /^[A-Za-z]+$/.test(term);

/**
 * 한 문구에서 금칙어를 찾는다.
 *
 * 한국어 금칙어는 **띄어쓰기를 무시하고** 견준다 — "블로거분석" 처럼 붙여 써도 같은 말이다.
 * 영문 약어는 낱말 경계를 지킨다 — 그러지 않으면 더 긴 영문 낱말 속 글자가 헛걸린다.
 */
function scanText(text, where) {
  const s = String(text == null ? '' : text);
  if (!s.trim()) return [];
  const dense = s.replace(/\s+/g, '');

  const out = [];
  for (const t of BANNED_TERMS) {
    const hit = isAsciiTerm(t.term)
      ? new RegExp(`(?<![A-Za-z0-9])${t.term}(?![A-Za-z0-9])`, 'i').test(s)
      : dense.includes(t.term.replace(/\s+/g, ''));
    if (hit) out.push({ quote: t.term, where, context: s, category: t.category, source: t.source });
  }
  return out;
}

/**
 * 한 편의 카드 문구·캡션을 훑는다.
 *
 * 카드는 상자 안 글자를 **줄 단위로** 본다. 타이틀은 그 줄 가운데 하나일 뿐이라 따로 또 세지
 * 않는다 — 따로 세면 타이틀 한 자리의 사고가 두 건으로 잡힌다.
 */
function checkEpisode(input) {
  const ep = readEpisode(input);
  const findings = [];

  let cardLineCount = 0;
  for (const card of ep.cards) {
    if (card.lines === null) {
      throw new Error(`카드 상자(<div class="card">)를 찾지 못했습니다 — 0줄을 통과로 세지 않습니다: ${card.file}`);
    }
    cardLineCount += card.lines.length;
    for (const line of card.lines) {
      for (const f of scanText(line, `card:${card.name}`)) findings.push({ ...f, at: card.stem });
    }
  }
  const captions = ep.images.filter((img) => img.caption);
  for (const img of captions) {
    for (const f of scanText(img.caption, 'blog:caption')) findings.push({ ...f, at: img.stem });
  }

  return {
    slug: ep.slug,
    episode: ep,
    cardLineCount,
    captionCount: captions.length,
    findings,
    violates: findings.length > 0,
  };
}

const whereLabel = (f) => (f.where === 'blog:caption' ? `캡션 ${f.at}` : `카드 ${f.where.slice('card:'.length)}`);

function report(r) {
  const ep = r.episode;
  console.log(`\n=== ${r.slug} ===`);
  console.log(`발행 HTML: ${path.basename(ep.blogPath)}`);
  // 이 줄의 앞 두 칸(`카드 N장 · 캡션 M개`)은 BE-73 배선 검사가 못박은 모양이다 — 새 칸은 뒤에 붙인다.
  console.log(`카드 ${ep.cards.length}장 · 캡션 ${r.captionCount}개 · 카드 문구 ${r.cardLineCount}줄`);
  console.log('  (카드는 <div class="card"> 상자 안만 본다 — 상자 밖 .label 뱃지·<title> 은 카드 파일명이라 대조면 밖)');
  console.log('  (alt 도 대조면 밖 — 캡션과 같은 문구라 두 번 세진다)');
  console.log(`금칙어 ${BANNED_TERMS.length}개 · 적발 ${r.findings.length}건`);

  if (r.violates) {
    console.log('\n[BLOCKING 위반]');
    for (const f of r.findings) {
      console.log(`  ✗ "${f.quote}"  [${f.category} · ${f.source}]  ${whereLabel(f)}`);
      console.log(`      ${f.context}`);
    }
  } else {
    console.log('\n[BLOCKING 검사] ✓ PASS');
  }
  console.log(LIMIT_NOTE);
}

function main(argv) {
  const inputs = argv.slice();
  if (!inputs.length) {
    console.error('사용법: node skills/BE-73/check_card_diction.js <에피소드 폴더 | _61_blog.html ...>');
    return 2;
  }

  let anyFail = false;
  for (const input of inputs) {
    let r;
    try {
      r = checkEpisode(input);
    } catch (err) {
      console.error(`[입력 오류] ${input}: ${err && err.message ? err.message : err}`);
      return 2;
    }
    report(r);
    if (r.violates) anyFail = true;
  }
  return anyFail ? 1 : 0;
}

if (require.main === module) {
  process.exit(main(process.argv.slice(2)));
}

module.exports = { BANNED_TERMS, LIMIT_NOTE, scanText, checkEpisode, report, main };
