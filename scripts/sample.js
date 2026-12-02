#!/usr/bin/env node
'use strict';
/**
 * End-to-end sample run with dummy data: scout → human approval → draft → customer decision → prepare.
 * Every external response comes from examples/demo-adapter.cjs. No API key, no network.
 * The run lands in output/ and the static result viewer in examples/sample-run/ (SITE_DIR to change it).
 */
const fs = require('node:fs');
const path = require('node:path');
const util = require('node:util');
const { spawnSync } = require('node:child_process');
const { candidateDigest } = require('../lib/weekly-content-lifecycle');
const { buildSite } = require('./build-site');

// Keep what the terminal shows so the viewer can replay it.
const logLines = [];
const print = console.log;
console.log = (...args) => { const line = util.format(...args); logLines.push(line); print(line); };

const ROOT_DIR = path.resolve(__dirname, '..');
const OUT = process.env.STATE_DIRECTORY ? path.join(process.env.STATE_DIRECTORY, 'run') : path.join(ROOT_DIR, 'output');
const BRANDS = path.join(OUT, 'brands');
const SLUG = 'sample-bakery';
const CLI = path.join(ROOT_DIR, 'bin/blogkit.js');
const ADAPTER = path.join(ROOT_DIR, 'examples/demo-adapter.cjs');
const SITE = path.resolve(process.env.SITE_DIR || path.join(ROOT_DIR, 'examples/sample-run'));

function isoWeek(date = new Date()) {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((d - yearStart) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}
const WEEK = process.env.DEMO_WEEK || isoWeek();
const rel = (p) => path.relative(ROOT_DIR, p);

function cli(command, { adapter = true } = {}) {
  const args = [CLI, command, '--root', BRANDS, '--slug', SLUG, '--week', WEEK, ...(adapter ? ['--adapter', ADAPTER] : [])];
  // Dummy credentials only switch the Naver recon code path on; the adapter's fake fetch answers every call.
  const env = { ...process.env, NAVER_CLIENT_ID: 'demo-dummy', NAVER_CLIENT_SECRET: 'demo-dummy' };
  const run = spawnSync(process.execPath, args, { encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024 });
  return { ok: run.status === 0, stdout: run.stdout, stderr: run.stderr.trim() };
}
function must(result, label) {
  if (!result.ok) { console.error(`\n✖ ${label} 실패\n${result.stderr}`); process.exit(1); }
  return JSON.parse(result.stdout);
}
const themesPath = () => path.join(BRANDS, SLUG, 'weekly', WEEK, 'themes.json');
const readThemes = () => JSON.parse(fs.readFileSync(themesPath(), 'utf8'));
const writeThemes = (value) => fs.writeFileSync(themesPath(), JSON.stringify(value, null, 2) + '\n');
const title = (n, text) => console.log(`\n━━ ${n}. ${text} ${'━'.repeat(Math.max(0, 50 - text.length))}`);
const pad = (s, n) => { const str = String(s); const w = [...str].reduce((a, ch) => a + (/[ᄀ-ￜ]/.test(ch) ? 2 : 1), 0); return str + ' '.repeat(Math.max(0, n - w)); };

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(BRANDS, { recursive: true });
fs.cpSync(path.join(ROOT_DIR, 'examples/brands', SLUG), path.join(BRANDS, SLUG), { recursive: true });
console.log(`blogkit 데모 — 가상 브랜드 "${SLUG}", ${WEEK}`);
console.log('모델·네이버·이미지 호스팅 응답은 모두 examples/demo-adapter.cjs 의 가짜 데이터입니다.');

// 1. Topic scout
title(1, '글감 후보 발굴 (scout)');
const scout = must(cli('scout'), 'scout');
console.log(`키워드 ${scout.scored.length}개 정찰 → 탈락 ${scout.scored.filter((c) => c.cut).length}개\n`);
console.log(`  ${pad('키워드', 28)}${pad('블로그 문서 수', 16)}${pad('점수', 6)}결과`);
for (const c of scout.scored) {
  const total = c.recon ? c.recon.totalResults.toLocaleString('ko-KR') : '-';
  console.log(`  ${pad(c.keyword, 28)}${pad(total, 16)}${pad(c.score ?? '-', 6)}${c.cut ? `✖ ${c.cut_reason.split(' — ')[0]}` : '✔ 통과'}`);
}
console.log(`\n승인 후보 ${scout.proposals.length}개:`);
scout.proposals.forEach((p, i) => console.log(`  ${i + 1}) ${p.title}`));
const brief = readThemes().brief;
if (brief && brief.narrative) console.log(`\n브리프: ${brief.narrative}`);

// 2. Engine refuses to draft before a person approves.
title(2, '승인 전 제작 시도');
const early = cli('draft');
console.log(early.ok ? '⚠ 예상과 달리 통과했습니다' : `✔ 거부됨 — ${early.stderr.split('\n')[0]}`);

// 3. Human approval (in production this comes from the approval web UI).
title(3, '운영진 승인 (사람이 하는 단계를 흉내)');
const proposal = readThemes();
proposal.themes = proposal.themes.slice(0, 3);
proposal.candidate_version = `demo-${WEEK}-c1`;
proposal.approval = { status: 'approved', by: 'demo-editor', at: new Date().toISOString(), thread: 'demo-approval' };
proposal.approval.candidate_version = proposal.candidate_version;
proposal.approval.candidate_digest = candidateDigest(proposal);
proposal.selection = { slots: [1], by: 'demo-customer', at: new Date().toISOString() };
writeThemes(proposal);
proposal.themes.forEach((t) => console.log(`  승인 ${t.position}) ${t.title}  (발행 예정 ${t.publish_date})`));

// 4. Draft every approved theme through BE-11 … BE-73.
title(4, '원고 제작 (draft: BE-11 → BE-73)');
const started = Date.now();
const draft = must(cli('draft'), 'draft');
for (const a of draft.articles) {
  const tone = a.gate.verdict.axes.find((x) => x.axis === 'brand_tone');
  console.log(`  ${a.eligible ? '✔' : '✖'} ${a.title}`);
  console.log(`      톤 ${tone.score}점 · 3축 ${a.gate.passed ? '통과' : '차단'} · 팩트 오류 ${a.factcheck.errors} · ${a.version}`);
}
console.log(`  (${((Date.now() - started) / 1000).toFixed(1)}초, 편마다 13단계 산출 + SHA-256 도장 + 카드 실측)`);

// 5. Customer decides which article to use.
title(5, '고객 결정');
const decided = readThemes();
const used = draft.articles.find((a) => a.position === 1);
decided.customer_decisions = [
  { slot: 1, outcome: 'used', by: 'demo-customer', at: new Date().toISOString(), thread: 'demo-decision', article_version: used.version, article_digest: used.content_digest },
];
writeThemes(decided);
console.log(`  사용: ${used.title}`);
console.log(`  보관: 나머지 ${draft.articles.length - 1}편 (다음 주에 재사용 가능)`);

// 6. Publish prep verifies approval, decision, stamps, card audit and hosting.
title(6, '발행 준비 검사 (prepare)');
const ready = must(cli('prepare', { adapter: false }), 'prepare');
const article = ready.articles[0];
const html = path.join(article.workspace, article.files.html);
const png = path.join(article.workspace, article.files.images[0]);
console.log(`  ✔ 발행 준비 완료 ${ready.articles.length}편`);

// 7. Tamper check: change one byte of the final HTML and prepare must refuse.
title(7, '변조 감지');
const original = fs.readFileSync(html);
fs.appendFileSync(html, ' ');
const tampered = cli('prepare', { adapter: false });
fs.writeFileSync(html, original);
console.log(tampered.ok ? '⚠ 예상과 달리 통과했습니다' : '  ✔ 최종 HTML에 공백 한 칸 추가 → 내용 해시가 고객 결정 때와 달라 거부됨');

title(8, '결과물');
const run = { week: WEEK, scout, early: early.stderr.split('\n')[0], draft, ready, tamperedRejected: !tampered.ok, themes: readThemes() };
console.log(`  결과 화면           ${rel(path.join(SITE, 'index.html'))}   ← npm start 또는 브라우저로 열어 보세요`);
console.log(`  글감 후보·승인 기록  ${rel(themesPath())}`);
console.log(`  붙여넣기용 HTML     ${rel(html)}`);
console.log(`  인포그래픽 카드     ${rel(png)}`);
console.log(`  단계별 산출·도장     ${rel(article.workspace)}/0*/`);
buildSite({ run, brandsDir: BRANDS, slug: SLUG, siteDir: SITE, log: logLines.join('\n').trim() });
