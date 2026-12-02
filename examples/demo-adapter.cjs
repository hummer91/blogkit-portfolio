'use strict';
/**
 * Demo adapter — every model, Naver and image-host response here is canned dummy data.
 *
 * The engine (lib/) runs for real: input validation, Naver response parsing, scoring and cuts,
 * approval checks, step stamps, publish gate, card geometry audit and publish prep.
 * Only the outside world is faked, so the demo needs no API key and makes no network call.
 *
 * Swap this file for an adapter that calls a real LLM / Naver Open API to run it for real
 * (see README "실제 모델로 돌리기").
 */

const DAY = 24 * 60 * 60 * 1000;

// ── 1. Naver Open API (blog search + DataLab) ────────────────────────────────
// total = blog search hit count; ages = days since each top post; trend = DataLab shape.
const NAVER = {
  '천연발효빵 보관법':        { total: 18420,  ages: [400, 520, 700, 900, 1100], trend: 'flat' },
  '사워도우 데우는 법':       { total: 6120,   ages: [380, 610, 820, 1000, 1300], trend: 'rise' },
  '식빵 냉동 보관':           { total: 214800, ages: [3, 9, 14, 21, 26],         trend: 'flat' },
  '생일 케이크 예약 시기':    { total: 9310,   ages: [60, 300, 500, 800, 900],   trend: 'flat' },
  '레터링 케이크 주문 팁':    { total: 23500,  ages: [45, 200, 410, 640, 700],   trend: 'rise' },
  '통밀빵 고르는 법':         { total: 11870,  ages: [250, 480, 530, 900, 1200], trend: 'flat' },
  '비건 케이크 당일 픽업':    { total: 2,      ages: [700, 900],                 trend: 'flat' },
  '바게트 냉동 보관':         { total: 8840,   ages: [500, 640, 800, 1000, 1500],trend: 'fall' },
  '어린이 생일 케이크 알레르기': { total: 3960, ages: [120, 400, 650, 800, 1200], trend: 'flat' },
  '빵 오래 보관하는 법':      { total: 187300, ages: [2, 5, 11, 17, 24],         trend: 'rise' },
  '캄파뉴 먹는 법':           { total: 7410,   ages: [210, 330, 600, 900, 1000], trend: 'flat' },
  '케이크 픽업 시간 팁':      { total: 1520,   ages: [90, 420, 700, 1000, 1300], trend: 'flat' },
};

function ymd(date) { return date.toISOString().slice(0, 10).replace(/-/g, ''); }
function jsonResponse(body) { return { ok: true, status: 200, json: async () => body }; }

async function fakeNaverFetch(url, init = {}) {
  const parsed = new URL(url);
  if (parsed.pathname === '/v1/search/blog.json') {
    const keyword = parsed.searchParams.get('query');
    const row = NAVER[keyword] || { total: 500, ages: [300, 600, 900], trend: 'flat' };
    const display = Number(parsed.searchParams.get('display')) || 5;
    return jsonResponse({
      total: row.total,
      items: row.ages.slice(0, display).map((age, i) => ({
        title: `[예시 상위글 ${i + 1}] ${keyword} 정리`,
        link: `https://blog.example.com/post/${encodeURIComponent(keyword)}-${i + 1}`,
        bloggername: `예시 블로거 ${i + 1}`,
        bloggerlink: `https://blog.example.com/blogger-${i + 1}`,
        postdate: ymd(new Date(Date.now() - age * DAY)),
      })),
    });
  }
  if (parsed.pathname === '/v1/datalab/search') {
    const request = JSON.parse(init.body);
    const start = new Date(`${request.startDate}T00:00:00Z`);
    const end = new Date(`${request.endDate}T00:00:00Z`);
    const weeks = Math.max(1, Math.floor((end - start) / (7 * DAY)) + 1);
    return jsonResponse({
      startDate: request.startDate, endDate: request.endDate, timeUnit: request.timeUnit,
      results: request.keywordGroups.map(({ groupName }) => {
        const shape = (NAVER[groupName] || {}).trend || 'flat';
        return {
          title: groupName, keywords: [groupName],
          data: Array.from({ length: weeks }, (_, i) => {
            const t = weeks === 1 ? 1 : i / (weeks - 1);
            const ratio = shape === 'rise' ? 40 + 50 * t : shape === 'fall' ? 90 - 45 * t : 60 + 4 * Math.sin(i);
            return { period: new Date(start.getTime() + i * 7 * DAY).toISOString().slice(0, 10), ratio: Math.round(ratio * 100) / 100 };
          }),
        };
      }),
    });
  }
  throw new Error(`demo adapter: unexpected network call ${url}`);
}

// ── 2. Topic scout model calls (discovery → proposals → brief) ───────────────
const DISCOVERED = Object.keys(NAVER).map((keyword) => ({
  keyword,
  search_intent: /법|팁|시기|확인/.test(keyword) ? '방법형' : '정보형',
}));

const PROPOSALS = [
  { title: '딱딱해진 사워도우, 5분 만에 되살리는 데우기 방법', description: '오븐·에어프라이어·프라이팬별 데우기 기준',
    keywords: ['사워도우 데우는 법'], rationale: '검색 추세가 오르는데 상위글이 1년 넘게 갱신되지 않았습니다. 퇴근길 직장인의 "다음 날 딱딱해진다" 고민과 맞닿아 있습니다.' },
  { title: '레터링 케이크 주문 전에 확인할 5가지', description: '문구 길이·예약 시점·픽업 시간 체크리스트',
    keywords: ['레터링 케이크 주문 팁'], rationale: '기념일 준비 부모 칸이 비어 있고, 검색 추세가 상승 중입니다.' },
  { title: '통밀빵 고를 때 성분표에서 먼저 볼 것', description: '통밀 함량·첨가물 표기 읽는 법',
    keywords: ['통밀빵 고르는 법'], rationale: '경쟁이 적당하고 상위글이 오래돼 들어갈 틈이 있습니다.' },
  { title: '아이 생일 케이크, 알레르기 확인은 이렇게', description: '주문 전에 가게에 물어볼 질문 목록',
    keywords: ['어린이 생일 케이크 알레르기'], rationale: '총 문서 수가 적어 상위 노출 가능성이 큽니다. 다만 건강 표현은 법무 검토가 필요합니다.' },
];

function scoutResponse(prompt) {
  if (prompt.includes('브리핑하는 편집장')) {
    return JSON.stringify({ narrative: '[데모 응답] 후보 12개를 정찰해 중복 2개, 소스 부족 1개, 경쟁 과열 2개를 걸렀습니다. '
      + '보관·데우기 같은 생활 정보는 상위글이 오래돼 틈이 있고, 기념일 케이크 쪽은 아직 다루지 않은 독자 칸입니다. '
      + '후보 4개를 올리니 운영진이 3개를 골라 주세요.' });
  }
  if (prompt.includes('네이버 블로그 콘텐츠 전략가')) return JSON.stringify(PROPOSALS);
  return JSON.stringify(DISCOVERED);
}

// ── 3. Article content packs (BE-11 … BE-73) ─────────────────────────────────
const PACKS = {
  '사워도우 데우는 법': {
    hook: '"어제 산 사워도우가 오늘 아침엔 돌처럼 딱딱해요." 매장에서 가장 자주 듣는 말입니다.',
    sections: [
      ['왜 딱딱해질까요', '빵이 식으면 전분이 다시 굳는 노화가 시작됩니다. 수분이 날아가서가 아니라 전분 구조가 바뀌는 것이라, 다시 데우면 상당 부분 돌아옵니다.'],
      ['오븐이 가장 확실합니다', '겉에 물을 살짝 뿌리고 180도 오븐에서 5~8분 데웁니다. 껍질은 바삭하게, 속은 촉촉하게 돌아옵니다.'],
      ['에어프라이어·프라이팬도 됩니다', '에어프라이어는 170도에서 3~4분, 프라이팬은 뚜껑을 덮고 약불에서 앞뒤로 1분씩이면 충분합니다.'],
    ],
    points: ['물 살짝 뿌리기', '180도 오븐 5~8분', '남으면 잘라서 냉동'],
    facts: ['빵의 노화는 전분 재결정화 때문이다', '데우면 노화가 일부 되돌아간다', '냉동 보관이 냉장보다 노화가 느리다'],
    tags: ['사워도우', '사워도우데우기', '빵보관법', '천연발효빵', '에어프라이어빵', '동네빵집'],
  },
  '레터링 케이크 주문 팁': {
    hook: '레터링 케이크는 문구 한 줄 때문에 주문이 꼬이는 일이 많습니다.',
    sections: [
      ['예약은 3~5일 전에', '주말·기념일 시즌에는 일정이 빨리 찹니다. 원하는 날짜가 정해지면 먼저 연락하세요.'],
      ['문구는 짧을수록 예쁩니다', '케이크 지름에 따라 들어가는 글자 수가 다릅니다. 1호 기준 12자 안팎을 권합니다.'],
      ['픽업 시간과 보관', '생크림 케이크는 픽업 뒤 바로 냉장 보관하고, 이동 시간이 길면 보냉백을 챙기세요.'],
    ],
    points: ['3~5일 전 예약', '문구는 12자 안팎', '픽업 후 바로 냉장'],
    facts: ['기념일 시즌에는 예약이 빨리 마감된다', '케이크 크기에 따라 문구 길이가 제한된다', '생크림 케이크는 냉장 보관해야 한다'],
    tags: ['레터링케이크', '주문케이크', '생일케이크예약', '기념일케이크', '케이크픽업'],
  },
  '통밀빵 고르는 법': {
    hook: '"통밀빵"이라는 이름만 보고 고르셨다면, 성분표를 한 번 더 보세요.',
    sections: [
      ['원재료 순서를 보세요', '원재료는 많이 들어간 순서대로 적습니다. 통밀가루가 맨 앞에 있는지 확인하세요.'],
      ['통밀 함량 표기', '"통밀 함유"와 "통밀 100%"는 다릅니다. 함량 퍼센트가 적혀 있는지 봅니다.'],
      ['첨가물 표기', '보존료·유화제가 들어갔는지 원재료명에서 확인할 수 있습니다.'],
    ],
    points: ['원재료 첫 줄 확인', '통밀 함량 % 확인', '첨가물 표기 확인'],
    facts: ['원재료는 함량 순서로 표기한다', '통밀 함량은 제품마다 다르다', '첨가물은 원재료명에 표시된다'],
    tags: ['통밀빵', '통밀빵고르는법', '성분표보는법', '건강빵', '동네빵집'],
  },
};

function packFor(theme) {
  return PACKS[theme.keyword] || {
    hook: `${theme.title}, 손님들이 자주 물어보셔서 정리했습니다.`,
    sections: [['먼저 확인할 것', '주문 전에 가게에 원재료와 제조 환경을 물어보세요.'], ['주문할 때', '요청 사항은 글로 남겨 두면 착오가 줄어듭니다.'], ['받은 뒤에는', '받은 날 바로 확인하고, 이상하면 가게에 바로 알려 주세요.']],
    points: ['원재료 문의', '요청 사항 기록', '받은 날 확인'],
    facts: ['주문 전 원재료를 확인할 수 있다'],
    tags: ['주문케이크', '생일케이크', '동네빵집', '케이크주문'],
  };
}

const brandName = (context) => context.brand.name.replace(/\s*\(.*\)$/, '');
// '샘플 베이커리였습니다' / '밀알이었습니다': pick the copula by the last syllable's final consonant.
const signOff = (name) => { const code = name.charCodeAt(name.length - 1) - 0xac00; return `${name}${code >= 0 && code < 11172 && code % 28 ? '이었습니다' : '였습니다'}`; };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function body(pack) {
  return pack.sections.map(([h, p]) => `## ${h}\n\n${p}`).join('\n\n');
}

function mobileLines(text) {
  // ~30-char meaning lines, the BE-51 rhythm.
  return text.split(/(?<=[.!?다요])\s+/).flatMap((sentence) => {
    const out = []; let line = '';
    for (const word of sentence.split(' ')) {
      if ((line + ' ' + word).trim().length > 30) { out.push(line.trim()); line = word; } else line += ' ' + word;
    }
    if (line.trim()) out.push(line.trim());
    return out;
  }).join('\n');
}

function stepOutput(step, context) {
  const { theme } = context;
  const pack = packFor(theme);
  const name = brandName(context);
  const color = context.brand.visual.colors;
  switch (step) {
    case 'BE-11':
      return `# 경쟁글 수집 — ${theme.keyword}\n\n> [데모 응답] 실제 실행에서는 네이버 상위글 원문을 수집합니다.\n\n`
        + [1, 2, 3].map((i) => `## 예시 상위글 ${i}\n- URL: https://blog.example.com/post/${encodeURIComponent(theme.keyword)}-${i}\n- 요지: ${pack.sections[i - 1][1]}`).join('\n\n');
    case 'BE-21':
      return `# 팩트 리스트 — ${theme.keyword}\n\n| ID | 팩트 | 출처 | 신뢰도 |\n|----|------|------|--------|\n`
        + pack.facts.map((f, i) => `| FACT-0${i + 1} | ${f} | https://blog.example.com/post/${i + 1} | 중 |`).join('\n');
    case 'BE-31':
      return `# ${theme.title}\n\n${pack.hook}\n\n${body(pack)}\n\n[IMAGE: ${pack.points.join(' / ')}]\n\n오늘 내용이 ${name}을(를) 찾는 분들께 도움이 되면 좋겠습니다.`;
    case 'BE-33':
      return `# ${theme.title}\n\n${pack.hook}\n\n${body(pack)}\n\n[IMAGE: ${pack.points.join(' / ')}]\n\n궁금한 점은 매장에서 편하게 물어봐 주세요.`;
    case 'BE-32':
      return { errors: 0, report: `# 팩트체크 — ${theme.keyword}\n\nERROR 0\n\n` + pack.facts.map((f, i) => `- FACT-0${i + 1} "${f}": 출처와 일치`).join('\n') };
    case 'BE-41':
      return `# 이미지 맵\n\n- 01.png: 요약 카드 — ${pack.points.join(', ')} (본문 마지막 소제목 아래)`;
    case 'BE-51':
      return `# ${theme.title}\n\n${mobileLines(pack.hook)}\n\n` + pack.sections.map(([h, p]) => `## ${h}\n\n${mobileLines(p)}`).join('\n\n');
    case 'BE-52':
      return `# 해시태그\n\n${pack.tags.map((t) => `#${t}`).join(' ')}\n\n> [데모 응답] 검색량 검증 생략(키워드 도구 미연결)`;
    case 'BE-65':
      return `# 발행 후처리 블록\n\n- 마무리 인사: 오늘도 맛있는 하루 보내세요. ${signOff(name)}.\n- 해시태그: ${pack.tags.map((t) => `#${t}`).join(' ')}`;
    case 'BE-61': {
      const p = (text) => `<p style="font-size:16px;line-height:1.9;color:#333">${esc(text)}</p>`;
      return `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>${esc(theme.title)}</title></head>
<body style="max-width:680px;margin:40px auto;padding:0 20px;font-family:'Noto Sans KR','Apple SD Gothic Neo',sans-serif">
<article>
<h1 style="font-size:26px;color:${color.primary.hex}">${esc(theme.title)}</h1>
${p(pack.hook)}
${pack.sections.map(([h, t]) => `<h2 style="font-size:20px;color:${color.primary.hex};border-left:5px solid ${color.accent.hex};padding-left:10px">${esc(h)}</h2>\n${p(t)}`).join('\n')}
<p style="text-align:center"><img src="${context.imagePaths[0]}" alt="${esc(pack.points.join(', '))}" style="width:100%;max-width:393px"></p>
${p(`오늘도 맛있는 하루 보내세요. ${signOff(name)}.`)}
<p style="color:${color.secondary2.hex}">${esc(pack.tags.map((t) => `#${t}`).join(' '))}</p>
</article>
<p style="margin-top:48px;font-size:12px;color:#999">이 글은 blogkit 데모가 미리 써 둔 가짜 응답으로 만든 예시입니다. 실존 업체와 관계없습니다.</p>
</body></html>`;
    }
    case 'BE-71':
      return '# 이미지 감사\n\n- 01.png: 캡션·브랜드 색 일치 (아래 실측 결과 참조)';
    case 'BE-72':
      return `# 최종 팩트 감사\n\n` + pack.facts.map((f, i) => `- FACT-0${i + 1}: 최종 HTML 문장과 원문 대조 일치`).join('\n');
    case 'BE-73':
      return { passed: true, report: `# 최종 검수\n\n- 이미지·팩트 감사 통과\n- HTML 구조·해시태그 ${pack.tags.length}개 확인\n- 판정: 발행 가능` };
    default:
      throw new Error(`demo adapter: unexpected step ${step}`);
  }
}

// ── 4. Publish-gate axes (brand tone / legal / social) ───────────────────────
function axisResponse(axis) {
  if (axis === 'brand_tone') {
    return { score: 88, highlights: [{ summary: '[데모 응답] 과장 없이 온도·시간으로 설명함', detail: '톤 가이드의 "담백한 설명"과 맞습니다.', evidence: '180도 오븐에서 5~8분' }],
      recommendations: [{ summary: '도입부에 손님 질문을 먼저 보여 주세요.', detail: '공감형 도입이 톤 가이드와 더 잘 맞습니다.', expected: '도입 몰입도 향상' }] };
  }
  return { verdict: 'pass', needs_review: false, reasons: [], fixes: [] };
}

async function invoke(request, meta) {
  if (typeof request === 'string') return meta && meta.axis ? axisResponse(meta.axis) : scoutResponse(request);
  return stepOutput(request.step, request.context);
}

// ── 5. Info card (BE-41) — rendered locally with Playwright, audited by BE-71 ─
function cardHtml(context) {
  const pack = packFor(context.theme);
  const c = context.brand.visual.colors;
  return `<!doctype html><html><head><meta charset="utf-8"><style>
*{box-sizing:border-box;margin:0;padding:0}
html,body{font-family:'Noto Sans CJK KR','Noto Sans KR','Apple SD Gothic Neo','Malgun Gothic',sans-serif}
.capture,.card{width:393px;height:393px}
.card{display:flex;flex-direction:column;background:${c.secondary.hex}}
.content{flex:1;padding:24px 26px;display:flex;flex-direction:column;justify-content:center}
.label{font-size:12px;font-weight:700;color:${c.secondary2.hex};margin-bottom:10px}
.title{font-size:20px;line-height:1.4;font-weight:800;color:${c.primary.hex};word-break:keep-all;margin-bottom:18px}
.item{font-size:15px;line-height:1.5;color:#3d2a1f;background:#fff;border-left:4px solid ${c.accent.hex};padding:8px 12px;margin-bottom:9px;border-radius:6px}
.bar{height:44px;flex:none;background:${c.primary.hex};color:${c.secondary.hex};display:flex;align-items:center;padding:0 18px;font-size:13px;font-weight:700}
</style></head><body><div class="capture"><div class="card"><div class="content">
<div class="label">한눈에 보기</div>
<div class="title">${esc(context.theme.keyword)}</div>
${pack.points.map((pt, i) => `<div class="item">${i + 1}. ${esc(pt)}</div>`).join('\n')}
</div><div class="bar">${esc(brandName(context))}</div></div></div></body></html>`;
}

async function generateImage({ context }) {
  const html = cardHtml(context);
  // One browser per card: the CLI process must be free to exit when drafting ends.
  const browser = await require('playwright').chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 393, height: 393 }, deviceScaleFactor: 4 });
    await page.setContent(html);
    return { html, buffer: await page.locator('.capture').screenshot() };
  } finally { await browser.close(); }
}

// ── 6. Image host — in memory instead of Cloudflare R2 ───────────────────────
const objects = new Map();
const now = () => new Date().toISOString();
const imageHost = {
  provider: 'cloudflare-r2', bucket: 'demo-bucket', publicBase: 'https://img.example.com',
  async head({ key }) { return objects.has(key) ? { bytes: objects.get(key).length } : null; },
  async host({ key, body }) { objects.set(key, Buffer.from(body)); return { skipped_existing: false, uploaded_at: now(), verified_at: now() }; },
  async verify({ key }) { if (!objects.has(key)) throw new Error('missing object'); return { verified_at: now() }; },
};

module.exports = { invoke, generateImage, imageHost, fetch: fakeNaverFetch, sleep: async () => {} };
