#!/usr/bin/env node
// AI 티 밀도 검사 (BE-73 기계 체크).
//
// 본문에서 'AI 가 쓴 티'가 나는 상투구를 세어 1000자당 밀도로 환산하고,
// TH.per1000Max 를 넘으면 exit 1 로 막는다. 형태 선례는 BE-51 measure_visual_width.js —
// 임계는 TH 한 곳, 분포는 stdout, 위반은 별도 블록, 마지막에 process.exit(anyFail ? 1 : 0).
//
// 입력은 두 가지다.
//   · `_51_mobile.md`  모바일 원문 — 파일 원문 그대로 센다.
//   · `_61_blog.html`  발행 HTML — 태그·주석을 걷어낸 본문 글자로 센다.
//     (태그를 남기면 분모가 부풀어 밀도가 거짓으로 낮아진다.)
//
// 글자수 = 공백·개행을 모두 뺀 코드포인트 수. 적발도 같은 '공백 없는' 면에서 찾는다 —
// 모바일 원문은 가독성 때문에 문장을 줄로 자르므로, 줄바꿈으로 끊긴 상투구를 놓치면 안 된다.
//
// 사용법:
//   node skills/BE-73/check_ai_tell.js <파일...>
// exit: 0 통과 · 1 밀도 위반 · 2 사용법/입력 오류

'use strict';

const fs = require('fs');
const path = require('path');

// 임계 (한 곳에 모은다)
//
// per1000Max = 1.0 의 근거 — 회귀 세트 6편을 **두 면 모두에서** 실측한 값이다(md · HTML).
//
//     무리        _51_mobile.md                   _61_blog.html
//     통과 4편    0.57 · 0.58 · 0.00 · 0.00       0.54 · 0.55 · 0.00 · 0.00
//     위반 2편    2.63 · 2.66                     2.53 · 2.50
//
// 입력을 발행 HTML 로 옮기면 두 힘이 맞선다 — 태그·주석을 걷으면 분모가 줄어 밀도가 오르고,
// BE-65 맺음말·CTA 블록(md 에 없는 글)이 붙으면 분모가 늘어 밀도가 내린다. 지금은 뒤가 더 커서
// 편마다 조금씩 내려갔다. 그래도 통과 무리 최대 0.55 와 위반 무리 최소 2.50 사이 빈 구간이
// 1.95 로 임계 자신보다 넓어, **임계를 옮기지 않았다.**
//
// ⚠ 이 축은 예민하다. 편이 800~1800자라 1.0 은 사실상 "적발 1~2건"이고, 통과본 어디든 상투구를
//   한 건만 더 심으면 1.09~1.20 으로 넘는다. 0.1 을 움직이는 것이 "한 건 봐준다"와 같다.
const TH = {
  per1000Max: 1.0,   // 1000자당 적발 건수 상한 (blocking)
  topHits: 10,       // 적발 줄 출력 개수
};

/**
 * AI 티 상투구 — **이 목록이 정본이다.** 문서·테스트에 사본을 만들지 않는다
 * (사본이 생기면 다음 편집이 반드시 갈라진다).
 *
 * 고르는 기준: 뜻을 더하지 않으면서 글을 늘리는 **조립식 문구**만 넣는다.
 * '또한' '한편' '마지막으로' 처럼 사람 글에도 제 몫이 있는 단독 접속어는 넣지 않는다 —
 * 넣으면 멀쩡한 글이 걸려 밀도 축이 못 쓰게 된다.
 *
 * 겹치는 문구(예: 짧은 쪽이 긴 쪽에 들어 있는 경우)는 findHits 가 **긴 쪽으로 한 번만** 센다.
 */
const AI_TELL = [
  // ① 마무리·요약 상투구
  '결론적으로',
  '종합적으로 볼 때',
  '종합해 보면',
  '요약하자면',
  '정리하자면',
  '마무리하자면',
  '한마디로 말해',
  '이상으로 살펴본',
  '지금까지 살펴본 바와 같이',
  '앞서 살펴본 바와 같이',
  '다시 한번 강조하자면',

  // ② 도입·전개 상투구 ("오늘은 ~에 대해 알아보도록 하겠습니다" 계열)
  '알아보도록 하겠습니다',
  '알아보겠습니다',
  '살펴보도록 하겠습니다',
  '살펴보겠습니다',
  '알아보는 시간을',
  '함께 알아보',
  '이번 시간에는',
  '에 대해 알아보',
  '자세히 알아보',

  // ③ 과장·강조 상투구
  '무엇보다도',
  '핵심은 바로',
  '가장 중요한 것은 바로',
  '그야말로',
  '두말할 나위 없이',
  '아무리 강조해도 지나치지 않',
  '반드시 기억해야 할',
  '절대 놓쳐서는 안',

  // ④ 알맹이 없는 평가·단정문
  '중요한 역할을 합니다',
  '중요한 역할을 한다',
  '필수적입니다',
  '필수적이다',
  '필수 요소입니다',
  '라고 할 수 있습니다',
  '고 할 수 있습니다',
  '라고 볼 수 있습니다',
  '매우 중요합니다',
  '큰 도움이 됩니다',
  '도움이 되셨기를',
  '빼놓을 수 없는',
  '주목할 만한',
  '효과적으로 활용',
  '극대화할 수 있습니다',
  '다양한 방법이 있습니다',
  '다양한 요소를 고려',
  '중요한 포인트입니다',
  '유의해야 합니다',
  '명심해야 합니다',
  '기억해 두시면 좋습니다',
];

/** 공백·개행을 뺀 코드포인트 수. 분모(본문 글자수)의 정의다. */
const countChars = (text) => [...text.replace(/\s/g, '')].length;

/** 주석·태그를 지우되 **줄 수는 그대로** 둔다 — 적발 줄번호가 원본 파일과 어긋나면 못 찾는다. */
const blankOut = (m) => m.replace(/[^\n]/g, '');

/**
 * 센다고 할 본문을 꺼낸다 — **분모(본문)의 정의는 여기 한 곳이다.**
 *
 * 마크다운은 원문 그대로다(주석도 글자수에 넣는다 — 규칙을 단순하게 두려는 의도).
 *
 * 발행 HTML 의 분모 계약
 *
 *   들어간다                                  나간다
 *   ─────────────────────────────────────     ─────────────────────────────────────
 *   · 요소 안 글자 (`<p>` 본문·캡션 줄)        · 태그 자체
 *   · 제목·소제목 마커 `#` `##`                · **태그 속성 안 글자 (`alt`·`src`·`style`)**
 *     (네이버가 h1~h6 를 못 써 글자로 남는다)  · HTML 주석
 *   · BE-65 맺음말·CTA 블록 (독자가 읽는 글)   · script·style 요소 안쪽
 *   · 엔티티를 되돌린 글자                     · `&nbsp;` (공백이라 글자수 0)
 *
 * ⚠ **`alt` 를 왜 뺐나** — 이 비대칭(`alt` 는 사라지고 캡션 `<p>` 는 남는다)은 원래 태그를
 * 통째로 지운 결과일 뿐 정해진 바가 없었다. "속성은 전부 밖"으로 정했고 근거는 넷이다.
 *
 *   ① `alt` 는 캡션과 **같은 문구**다(BE-61 SKILL.md:204-205 구조 계약). 둘 다 세면 같은 문장이
 *      분모에도 적발에도 두 번 들어가, 카드를 많이 단 편일수록 밀도가 왜곡된다.
 *   ② 표지 카드는 캡션을 안 달지만, 표지 `alt` 는 그림 안 글자를 옮겨 적은 것이다.
 *      그림 안 글자는 애초에 HTML 텍스트가 아니라 이 축의 분모 밖이다 — `alt` 로만 따로 세면
 *      "그림에 글자가 많은 편"이 밀도에서 불리해진다.
 *   ③ 형제 축(카드 문구 금칙)도 같은 이유로 `alt` 를 대조면 밖에 뒀다. 축마다 다르게 두면
 *      같은 파일을 두 뜻으로 읽게 된다.
 *   ④ `src`·`style` 은 사람 글이 아니다. 넣으면 경로·CSS 가 분모를 부풀려 밀도가 거짓으로
 *      낮아진다. "속성은 전부 밖" 한 줄이 낱말별 예외보다 새지 않는다.
 *
 *   다시 볼 조건: BE-61 이 `alt` 와 캡션을 **다른 문구**로 쓰기 시작하면 ①이 무너진다.
 *   회귀 세트 테스트가 "표지 말고는 `alt` 문구가 본문에 그대로 남는다"를 못으로 박아 두었다.
 *
 * ⚠ 태그를 지우면서 **공백을 끼우지 않는다.** 그래서 두 `<p>` 로 갈린 문구도 densify 뒤 이어
 * 붙어 한 건으로 잡힌다 — BE-61의 의미 묶음 내부 `<br>`과 묶음 사이 `<p><br></p>`도 태그라
 * 제거되므로 조립식 문구가 태그 경계에서 새지 않는다. 문단 경계를 넘겨 헛적발이 나지 않는 것은
 * 목록이 조립식 문구만 담기 때문이다.
 */
function extractBody(text, isHtml) {
  if (!isHtml) return text;
  return text
    .replace(/<!--[\s\S]*?-->/g, blankOut)
    .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, blankOut)
    // `<title>` 안쪽은 브라우저 탭에 뜨는 글자지 지면에 인쇄되는 본문이 아니다. 태그만 지우면
    // 그 글자가 분모에 남아 밀도가 거짓으로 낮아진다(분모가 커지면 이 검사는 느슨해진다).
    // 형제 축 둘이 이미 같은 자리를 대조면 밖에 뒀다 — 카드 문구 금칙은 카드 `<title>` 이
    // 파일명이라, 이탈 어휘는 지면에 안 나온다는 이유로. 축 하나만 달리 읽으면
    // 같은 파일을 두 뜻으로 보게 되므로 여기서 맞춘다(통합).
    // 지금 발행 HTML(`_61_blog.html`)에는 `<title>` 이 없어 6편+대조편 수치는 한 자도 안 변한다 —
    // 사람이 이 스크립트를 카드 HTML 에 잘못 겨눴을 때만 드러나던 자리다.
    .replace(/<title\b[^>]*>[\s\S]*?<\/title\s*>/gi, blankOut)
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&amp;/gi, '&');
}

/**
 * 공백을 뺀 '조밀한' 문자열과, 그 글자마다의 원본 줄번호를 함께 만든다.
 * 조밀면에서 찾아야 줄바꿈으로 끊긴 상투구("종합적으로\n볼 때")를 놓치지 않는다.
 */
function densify(text) {
  let dense = '';
  const lineOf = [];
  let line = 1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\n') { line++; continue; }
    if (/\s/.test(ch)) continue;
    dense += ch;
    lineOf.push(line);
  }
  return { dense, lineOf };
}

/**
 * 상투구를 찾는다. 겹치는 적발은 **왼쪽 우선·긴 쪽 우선**으로 하나만 남긴다
 * (목록이 넓어져도 같은 자리가 두 번 세지지 않는다).
 * @returns {{term:string, line:number, text:string}[]}
 */
function findHits(bodyText) {
  const { dense, lineOf } = densify(bodyText);
  const lines = bodyText.split('\n');

  const raw = [];
  for (const term of AI_TELL) {
    const needle = term.replace(/\s/g, '');
    if (!needle) continue;
    let i = 0;
    while ((i = dense.indexOf(needle, i)) !== -1) {
      raw.push({ term, start: i, end: i + needle.length });
      i += 1;
    }
  }
  raw.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));

  const hits = [];
  let taken = -1;
  for (const m of raw) {
    if (m.start < taken) continue;
    taken = m.end;
    const line = lineOf[m.start];
    hits.push({ term: m.term, line, text: (lines[line - 1] || '').trim() });
  }
  return hits;
}

const isHtmlFile = (file) => /\.html?$/i.test(file);

/** 한 파일의 밀도를 잰다. */
function analyzeFile(file) {
  const isHtml = isHtmlFile(file);
  const body = extractBody(fs.readFileSync(file, 'utf8'), isHtml);
  const charCount = countChars(body);
  const hits = findHits(body);
  const per1000 = charCount ? (hits.length / charCount) * 1000 : 0;
  return {
    file,
    isHtml,
    charCount,
    hitCount: hits.length,
    per1000,
    hits,
    violates: per1000 > TH.per1000Max,
  };
}

function report(r) {
  console.log(`\n=== ${path.basename(r.file)} ===`);
  console.log(`본문 글자수: ${r.charCount}  (공백·개행 제외${r.isHtml ? ' · 태그·주석 걷어낸 뒤' : ''})`);
  console.log(`적발 건수: ${r.hitCount}`);
  console.log(`1000자당 밀도: ${r.per1000.toFixed(2)}  (blocking ≤ ${TH.per1000Max.toFixed(1)})`);

  if (r.hits.length) {
    const top = r.hits.slice(0, TH.topHits);
    console.log(`\n[적발 줄 (상위 ${top.length}건 / 전체 ${r.hitCount}건)]`);
    console.log(`  line  문구`);
    for (const h of top) {
      console.log(`  ${String(h.line).padStart(4)}  ${h.term}`);
      console.log(`        ${h.text.slice(0, 60)}`);
    }
  }

  if (r.violates) {
    console.log(`\n[BLOCKING 위반]`);
    console.log(`  ✗ 1000자당 밀도 ${r.per1000.toFixed(2)} > ${TH.per1000Max.toFixed(1)}  (적발 ${r.hitCount}건 / ${r.charCount}자)`);
  } else {
    console.log(`\n[BLOCKING 검사] ✓ PASS`);
  }
}

function main(argv) {
  const files = argv.slice(2);
  if (!files.length) {
    console.error('사용법: node skills/BE-73/check_ai_tell.js <_51_mobile.md | _61_blog.html ...>');
    process.exit(2);
  }

  let anyFail = false;
  for (const f of files) {
    let r;
    try {
      r = analyzeFile(f);
    } catch (e) {
      console.error(`[입력 오류] ${f}: ${e.message}`);
      process.exit(2);
    }
    report(r);
    if (r.violates) anyFail = true;
  }
  process.exit(anyFail ? 1 : 0);
}

if (require.main === module) main(process.argv);

module.exports = { TH, AI_TELL, countChars, extractBody, findHits, analyzeFile, isHtmlFile };
