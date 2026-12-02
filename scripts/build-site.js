'use strict';
/**
 * Builds the static result viewer from one sample run (scripts/sample.js).
 * The viewer is plain HTML/CSS with no script, so it opens from disk, from `npm start`,
 * or from any static host. Every value from the run is escaped before it is written.
 */
const fs = require('node:fs');
const path = require('node:path');

const STEP_LABELS = {
  'BE-11': '경쟁글 수집', 'BE-21': '팩트 추출', 'BE-31': '초안', 'BE-33': '윤문', 'BE-32': '팩트체크',
  'BE-41': '인포그래픽', 'BE-51': '모바일 줄바꿈', 'BE-52': '해시태그', 'BE-65': '마무리 블록',
  'BE-61': '붙여넣기용 HTML', 'BE-71': '이미지 감사', 'BE-72': '팩트 대조', 'BE-73': '최종 검수',
};
const AXIS_LABELS = { brand_tone: '브랜드 톤', social_risk: '사회적 리스크', legal_risk: '업종 규제' };
const CUT_LABELS = { duplicate: '중복', source_thin: '소스 부족', competition_hot: '경쟁 과열' };
const TREND_LABELS = { rising: '↗ 상승', falling: '↘ 하락', flat: '→ 보합' };
const PUBLISH_DIRS = ['01.collect', '02.analyze', '04.write', '05.optimize', '06.review', '07.publish'];


const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (value) => (Number.isFinite(value) ? value.toLocaleString('ko-KR') : '-');
const short = (hash) => (typeof hash === 'string' ? hash.slice(0, 12) : '-');

function page(title, body, { css = 'style.css' } = {}) {
  return `<!doctype html>
<html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title><link rel="stylesheet" href="${css}"></head>
<body>${body}</body></html>
`;
}

const NOTICE = '가상의 데이터로 만든 데모입니다. 브랜드, 검색 결과, 모델 응답은 모두 지어낸 값이며 실존 업체와 관계없습니다.';

function articleSlugOf(article) {
  return path.basename(article.files.html).replace(/_v\d+\.\d+_61_blog\.html$/, '');
}

/** Copies one article's stamped step files (cards included) and returns their rows for the index. */
function copyArticleFiles(workspace, target) {
  const rows = [];
  const walk = (rel) => {
    const from = path.join(workspace, rel);
    for (const name of fs.readdirSync(from).sort()) {
      const relName = `${rel}/${name}`;
      const file = path.join(workspace, relName);
      if (fs.statSync(file).isDirectory()) { walk(relName); continue; }
      if (name.endsWith('.stamp.json')) continue;
      const stampPath = `${file}.stamp.json`;
      const stamp = fs.existsSync(stampPath) ? JSON.parse(fs.readFileSync(stampPath, 'utf8')) : null;
      fs.mkdirSync(path.dirname(path.join(target, relName)), { recursive: true });
      fs.copyFileSync(file, path.join(target, relName));
      if (stamp) fs.copyFileSync(stampPath, path.join(target, `${relName}.stamp.json`));
      rows.push({ href: relName, name, step: stamp && stamp.step, bytes: stamp ? stamp.bytes : fs.statSync(file).size, sha256: stamp && stamp.sha256 });
    }
  };
  for (const dir of PUBLISH_DIRS) if (fs.existsSync(path.join(workspace, dir))) walk(dir);
  return rows;
}

// The engine keeps workspace-relative image paths, and the article page sits at the
// workspace root of its copy, so the paths resolve as they are.
function articlePage(html, backHref) {
  const out = html;
  const bar = `<div style="position:sticky;top:0;margin:-40px -20px 24px;padding:10px 20px;background:#1f2328;color:#fff;font:13px/1.5 system-ui,sans-serif">`
    + `<a href="${backHref}" style="color:#9cd3ff">← 데모 결과로 돌아가기</a> · ${esc(NOTICE)}</div>`;
  return out.replace(/<body([^>]*)>/i, (m) => `${m}\n${bar}`);
}

function scoutSection(run) {
  const scored = run.scout.scored || [];
  const cut = scored.filter((c) => c.cut);
  const rows = scored.map((c) => {
    const trend = c.signals && c.signals.trend;
    const result = c.cut
      ? `<span class="tag bad">✕ ${esc(CUT_LABELS[c.cut] || c.cut)}</span><span class="why">${esc(String(c.cut_reason || '').split(' — ')[1] || '')}</span>`
      : '<span class="tag ok">통과</span>';
    return `<tr><td>${esc(c.keyword)}</td><td class="n">${num(c.recon && c.recon.totalResults)}</td><td>${esc(TREND_LABELS[trend] || '-')}</td><td class="n">${esc(c.score ?? '-')}</td><td>${result}</td></tr>`;
  }).join('\n');
  const proposals = (run.scout.proposals || []).map((p, i) => `
    <li class="proposal"><div class="pn">${i + 1}</div><div>
      <strong>${esc(p.title)}</strong>
      <p>${esc(p.rationale)}</p>
      <p class="meta">키워드 ${esc((p.keywords || []).join(', '))} · 점수 ${esc(p.evidence && p.evidence.score)} · 블로그 문서 ${num(p.evidence && p.evidence.totalResults)}건</p>
    </div></li>`).join('');
  const brief = run.themes.brief && run.themes.brief.narrative;
  return `
  <section id="scout"><h2><span class="step">1</span>글감 정찰 <code>scout</code></h2>
    <p class="lead">모델이 키워드를 발굴하면 엔진이 네이버 블로그 검색·데이터랩 응답으로 정찰하고 규칙으로 채점합니다.
    키워드 ${scored.length}개 중 ${cut.length}개가 규칙에 걸려 탈락했습니다.</p>
    <div class="table"><table><thead><tr><th>키워드</th><th class="n">블로그 문서 수</th><th>검색 추세</th><th class="n">점수</th><th>결과</th></tr></thead>
    <tbody>${rows}</tbody></table></div>
    <h3>운영진에게 올린 승인 후보 ${(run.scout.proposals || []).length}개</h3>
    <ol class="proposals">${proposals}</ol>
    ${brief ? `<h3>정찰 브리프</h3><blockquote>${esc(brief)}</blockquote>` : ''}
  </section>`;
}

function approvalSection(run) {
  const a = run.themes.approval || {};
  const themes = (run.themes.themes || []).map((t) => `<li>${esc(t.title)} <span class="meta">발행 예정 ${esc(t.publish_date)}</span></li>`).join('');
  return `
  <section id="approval"><h2><span class="step">2</span>사람 승인</h2>
    <div class="callout"><strong>승인 전 제작 시도 → 거부</strong><code>${esc(run.early)}</code>
    <p>엔진은 승인 기록이 없으면 모델을 한 번도 부르지 않습니다.</p></div>
    <p class="lead">운영에서는 승인 웹 화면에서 받는 단계입니다. 데모는 후보 4개 중 3개를 승인한 기록을 스크립트로 남겼습니다.
    승인 기록에는 그 시점의 후보 버전과 digest가 함께 들어가, 승인 뒤 후보가 바뀌면 제작이 거부됩니다.</p>
    <dl class="kv"><dt>후보 버전</dt><dd><code>${esc(a.candidate_version)}</code></dd>
    <dt>후보 digest</dt><dd><code>${esc(short(a.candidate_digest))}…</code></dd>
    <dt>승인자</dt><dd>${esc(a.by)}</dd></dl>
    <ol class="plain">${themes}</ol>
  </section>`;
}

function articleCard(article, info) {
  const axes = (article.gate.verdict.axes || []).map((x) => {
    const pass = x.verdict === 'pass';
    const value = x.score_based ? `${x.score}점` : (pass ? '통과' : '차단');
    return `<span class="tag ${pass ? 'ok' : 'bad'}">${esc(AXIS_LABELS[x.axis] || x.axis)} ${esc(value)}</span>`;
  }).join('');
  const steps = info.rows.map((r) => `<tr><td>${esc(r.step ? `${r.step} ${STEP_LABELS[r.step] || ''}` : '')}</td><td><a href="${esc(info.dir)}/${esc(r.href)}">${esc(r.name)}</a></td><td class="n">${num(r.bytes)}</td><td><code>${esc(short(r.sha256))}</code></td></tr>`).join('\n');
  return `
  <article class="draft">
    <a class="thumb" href="${esc(info.dir)}/index.html"><img src="${esc(info.dir)}/${esc(info.card)}" alt="${esc(article.title)} 인포그래픽 카드" width="196" height="196"></a>
    <div class="body">
      <h3><a href="${esc(info.dir)}/index.html">${esc(article.title)}</a></h3>
      <p class="meta">발행 예정 ${esc(article.publish_date)} · ${esc(article.version)} · 키워드 ${esc(article.keyword)}</p>
      <p>${article.eligible ? '<span class="tag ok strong">발행 적격</span>' : '<span class="tag bad strong">발행 부적격</span>'}${axes}<span class="tag ${article.factcheck.errors === 0 ? 'ok' : 'bad'}">팩트 오류 ${esc(article.factcheck.errors)}건</span></p>
      <details><summary>단계별 산출물 ${info.rows.length}개와 SHA-256 도장</summary>
        <div class="table"><table><thead><tr><th>단계</th><th>파일</th><th class="n">바이트</th><th>SHA-256</th></tr></thead><tbody>${steps}</tbody></table></div>
      </details>
    </div>
  </article>`;
}

function buildSite({ run, brandsDir, slug, siteDir, log }) {
  fs.rmSync(siteDir, { recursive: true, force: true });
  fs.mkdirSync(siteDir, { recursive: true });
  fs.copyFileSync(path.join(__dirname, 'site.css'), path.join(siteDir, 'style.css'));

  const infos = new Map();
  for (const article of run.draft.articles) {
    const workspace = path.join(brandsDir, slug, 'weekly', run.week, articleSlugOf(article));
    const dir = `articles/${article.position}`;
    const target = path.join(siteDir, dir);
    const rows = copyArticleFiles(workspace, target);
    const card = article.files.images[0];
    const html = fs.readFileSync(path.join(workspace, article.files.html), 'utf8');
    fs.writeFileSync(path.join(target, 'index.html'), articlePage(html, '../../index.html'));
    infos.set(article.position, { dir, rows, card });
  }

  const decisions = (run.themes.customer_decisions || []).map((d) => {
    const article = run.draft.articles.find((a) => a.position === d.slot);
    return `<li><span class="tag ok">${d.outcome === 'used' ? '사용' : esc(d.outcome)}</span> ${esc(article ? article.title : `슬롯 ${d.slot}`)} <span class="meta">결정 당시 digest <code>${esc(short(d.article_digest))}…</code></span></li>`;
  }).join('');
  const kept = run.draft.articles.length - (run.themes.customer_decisions || []).length;
  const body = `
<header class="top"><div class="wrap">
  <p class="eyebrow">blogkit 데모 실행 결과</p>
  <h1>가상 브랜드 “샘플 베이커리”의 ${esc(run.week)} 한 주</h1>
  <p class="lead">글감 정찰부터 사람 승인, 원고 제작, 고객 결정, 발행 준비 검사까지 엔진을 한 번에 돌린 결과입니다.</p>
  <p class="notice">${esc(NOTICE)} 모델·네이버 검색·이미지 호스팅 자리에는 가짜 어댑터가 들어 있고, 엔진 코드(채점, 승인 확인, 해시 도장, 카드 실측, 발행 준비 검사)는 그대로 실행됐습니다.</p>
  <nav class="flow"><a href="#scout">1 글감 정찰</a><a href="#approval">2 사람 승인</a><a href="#drafts">3 원고 제작</a><a href="#prepare">4 고객 결정·발행 준비</a><a href="#log">실행 로그</a></nav>
</div></header>
<main class="wrap">
${scoutSection(run)}
${approvalSection(run)}
  <section id="drafts"><h2><span class="step">3</span>원고 제작 <code>draft</code></h2>
    <p class="lead">승인된 글감마다 BE-11부터 BE-73까지 13단계를 거칩니다. 단계 산출물마다 SHA-256 도장을 찍고,
    인포그래픽은 PNG만 받지 않고 카드 원본 HTML을 Chromium으로 다시 그려 픽셀과 글자 넘침을 실측합니다.
    발행 적격은 3축 게이트 통과, 팩트 오류 0건, 최종 검수 통과가 모두 참일 때만 붙습니다.</p>
    ${run.draft.articles.map((a) => articleCard(a, infos.get(a.position))).join('\n')}
  </section>
  <section id="prepare"><h2><span class="step">4</span>고객 결정과 발행 준비 <code>prepare</code></h2>
    <ul class="plain">${decisions}<li><span class="tag">보관</span> 나머지 ${kept}편은 다음 주에 다시 쓸 수 있게 남겨 둡니다.</li></ul>
    <div class="callout ok"><strong>발행 준비 검사 통과 ${esc(run.ready.articles.length)}편</strong>
    <p>승인 기록, 고객 결정, 단계별 해시 도장, 카드 실측, 이미지 호스팅 확인이 모두 맞아야 통과합니다.</p></div>
    <div class="callout"><strong>변조 감지 ${run.tamperedRejected ? '→ 거부됨' : '→ ⚠ 통과됨'}</strong>
    <p>최종 HTML 끝에 공백 한 칸을 붙이고 다시 검사했습니다. 내용 해시가 고객이 결정할 때와 달라 발행 준비가 거부됐습니다.</p></div>
  </section>
  <section id="log"><h2>실행 로그</h2>
    <p class="lead"><code>npm run sample</code>이 터미널에 찍은 내용 그대로입니다.</p>
    <pre>${esc(log)}</pre>
  </section>
</main>
<footer class="wrap">blogkit 공개본 · 이 페이지는 <code>npm run sample</code>이 만든 정적 결과물입니다.</footer>`;
  fs.writeFileSync(path.join(siteDir, 'index.html'), page(`blogkit 데모 — ${run.week}`, body));
}

module.exports = { buildSite };
