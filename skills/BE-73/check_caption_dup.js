#!/usr/bin/env node
// 캡션↔직전 소제목 중복 검사 (BE-73 기계 체크).
//
// 캡션·alt·카드 타이틀이 **바로 위 소제목과 같은 문구**면 잡아낸다. 허용 0건, 하나라도
// 걸리면 exit 1. 규칙 자체는 이미 문서에 있다(카드 타이틀 · 캡션 · BE-61
// SKILL.md:201) — 없던 것은 글 지을 때 대조하는 **기계 절차**뿐이라 이 스크립트가 그 자리를 맡는다.
//
// ⚠ 이 검사가 맡는 것은 **같은 문구·같은 낱말의 중복**까지다. '같은 뜻 다른 표현'(의미 재탕)은
//    기계가 못 잡고 BE-71 의 눈 판정으로 남는다. 그 경계는 stdout 에도 그대로 적는다.
// ⚠ 표지 카드(tpl=cover)는 건너뛴다 — 표지가 글 제목 핵심 구문을 쓰는 것은 정상이라
//    명시적으로 예외로 뒀다.
//
// 같은 문구의 범위(사용자 확정 A): 공백·문장부호를 지운 뒤 같거나, 한쪽이 다른 쪽을 통째로
// 품은 경우. 짧은 쪽이 4자 미만이면 품어도 안 잡는다(우연한 겹침이 헛걸림이 된다).
//
// 사용법:
//   node skills/BE-73/check_caption_dup.js <에피소드 폴더 | _61_blog.html ...>
// exit: 0 통과 · 1 중복 적발 · 2 사용법/입력 오류
//
// stdout 형식은 BE-51 measure_visual_width.js 를 따른다 — BE-73 이 stdout 전문을
// _73_final_qa.md 에 코드블록으로 인용하기 때문이다.

'use strict';

const path = require('path');
const { readEpisode, samePhrase } = require('./extract_article_parts');

const LIMIT_NOTE = '[경계] 기계는 같은 문구·같은 낱말의 중복만 잡는다. 같은 뜻 다른 표현(의미 재탕)은 BE-71 의 눈 판정으로 남는다.';

/**
 * 한 편의 캡션 중복을 잰다.
 *
 * 대조면은 그림 한 자리마다 셋이다 — 캡션 · alt · 그 자리 카드의 타이틀.
 * 다만 **alt 와 캡션은 구조 계약상 같은 문구**라(BE-61:199), 둘 다 세면 한 사고가 두 번
 * 잡힌다. 그래서 캡션이 걸리면 캡션 한 건으로 보고하고 alt 가 같았다는 사실만 덧붙인다.
 */
function checkEpisode(input) {
  const ep = readEpisode(input);
  const findings = [];
  const skipped = [];

  for (const img of ep.images) {
    const card = img.card;
    if (card && card.isCover) {
      skipped.push({ stem: img.stem, why: '표지 카드라 건너뛴다 (예외 · 표지는 글 제목 핵심 구문을 쓰는 것이 정상)' });
      continue;
    }
    if (!img.headingText) {
      skipped.push({ stem: img.stem, why: '앞에 소제목이 없다 — 견줄 자리가 없다' });
      continue;
    }

    const heading = img.headingText;
    if (img.caption && samePhrase(heading, img.caption)) {
      findings.push({
        heading: img.heading,
        quote: img.caption,
        where: 'blog:caption',
        at: img.stem,
        altSame: img.alt === img.caption,
      });
    } else if (img.alt && img.alt !== img.caption && samePhrase(heading, img.alt)) {
      findings.push({
        heading: img.heading,
        quote: img.alt,
        where: 'blog:alt',
        at: img.stem,
        altSame: false,
      });
    }

    if (card && card.title && samePhrase(heading, card.title)) {
      findings.push({
        heading: img.heading,
        quote: card.title,
        where: `card:${card.name}`,
        at: card.stem,
      });
    }
  }

  return { slug: ep.slug, episode: ep, findings, skipped, violates: findings.length > 0 };
}

const whereLabel = (f) => {
  if (f.where === 'blog:caption') return `캡션  ${f.at}`;
  if (f.where === 'blog:alt') return `alt   ${f.at}`;
  return `카드  ${f.where.slice('card:'.length)}`;
};

function report(r) {
  const ep = r.episode;
  console.log(`\n=== ${r.slug} ===`);
  console.log(`발행 HTML: ${path.basename(ep.blogPath)}`);
  console.log(`소제목 ${ep.headings.length}개 · 그림 ${ep.images.length}개 · 카드 ${ep.cards.length}장`);
  for (const s of r.skipped) console.log(`  건너뜀: ${s.stem} — ${s.why}`);
  console.log(`적발 ${r.findings.length}건  (캡션·alt·카드 타이틀 ↔ 직전 소제목)`);

  if (r.violates) {
    console.log('\n[BLOCKING 위반]');
    for (const f of r.findings) {
      console.log(`  ✗ 소제목  ${f.heading}`);
      console.log(`      ↔ ${whereLabel(f)}  "${f.quote}"${f.altSame ? '  (alt 도 같은 문구다)' : ''}`);
    }
  } else {
    console.log('\n[BLOCKING 검사] ✓ PASS');
  }
  console.log(LIMIT_NOTE);
}

function main(argv) {
  const inputs = argv.slice();
  if (!inputs.length) {
    console.error('사용법: node skills/BE-73/check_caption_dup.js <에피소드 폴더 | _61_blog.html ...>');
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

module.exports = { LIMIT_NOTE, checkEpisode, report, main };
