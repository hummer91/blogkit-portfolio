'use strict';

/** File-backed rank measurements. BRANDS_ROOT/<slug>/brand.json establishes identity;
 * ranks.json stores schema_version:1, brand_slug and append-only snapshots.
 * Reads never fall back to SQL. CLI: BRANDS_ROOT=... node lib/rank-tracker.js <slug>.
 */

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const naverRecon = require('./naver-recon');

// ============================================
// 상수
// ============================================
const PAGE_SIZE = 10;                       // 네이버 블로그탭 페이지당 노출 수
const PAGE_LIMIT = 3;                        // "3페이지 이후 추락" 기준 페이지
const RANK_THRESHOLD = PAGE_SIZE * PAGE_LIMIT; // 30위 = 3페이지 경계
const DEFAULT_SHARP_DROP = 10;               // 급락 임계(순위 하락 폭)

// ============================================
// 순위 → 페이지
// ============================================
/** 1-based 순위 → 페이지 번호(1p=1~10). 미발견(null/0/음수) → null. */
function pageOf(rank) {
  return Number.isInteger(rank) && rank > 0 ? Math.ceil(rank / PAGE_SIZE) : null;
}

// ============================================
// 검색 (순위 측정 — 주입형)
// ============================================
/** 네이버 블로그탭 검색 URL(키워드 인코딩). */
function buildSearchUrl(keyword) {
  return `https://search.naver.com/search.naver?where=blog&query=${encodeURIComponent(String(keyword == null ? '' : keyword))}`;
}

/** Strict URL boundary for measurement targets (desktop/mobile permalink or PostView). */
function parsePostUrl(value) {
  if (typeof value !== 'string') return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  if (!['http:', 'https:'].includes(url.protocol)
    || !['blog.naver.com', 'm.blog.naver.com'].includes(url.hostname)
    || url.username || url.password || url.port) return null;
  const permalink = url.pathname.match(/^\/([a-zA-Z0-9_-]+)\/([1-9]\d*)\/?$/);
  const blogId = permalink ? permalink[1] : (url.pathname === '/PostView.naver' ? url.searchParams.get('blogId') : null);
  const postNo = permalink ? permalink[2] : (url.pathname === '/PostView.naver' ? url.searchParams.get('logNo') : null);
  if (!blogId || !/^[a-zA-Z0-9_-]+$/.test(blogId) || !postNo || !/^[1-9]\d*$/.test(postNo)) return null;
  return { blogId: blogId.toLowerCase(), postNo, postUrl: `https://blog.naver.com/${blogId.toLowerCase()}/${postNo}` };
}

/** Reject unusable or conflicting targets before any search can imply not-found. */
function normalizeTarget({ blogId, postUrl, postNo } = {}) {
  if (blogId != null && (typeof blogId !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(blogId))) throw new Error('invalid rank blog target');
  if (postNo != null && !((typeof postNo === 'string' || Number.isSafeInteger(postNo)) && /^[1-9]\d*$/.test(String(postNo)))) throw new Error('invalid rank post target');
  const post = postUrl == null ? null : parsePostUrl(postUrl);
  if (postUrl != null && !post) throw new Error('invalid rank post URL target');
  const wantedBlog = blogId == null ? null : blogId.toLowerCase();
  if (post && ((wantedBlog && post.blogId !== wantedBlog) || (postNo != null && post.postNo !== String(postNo)))) throw new Error('conflicting rank post target');
  const target = post || { blogId: wantedBlog, postNo: postNo == null ? null : String(postNo), postUrl: null };
  if (!target.blogId) throw new Error('rank blog target required');
  return target;
}

/** 결과 항목에서 blogId/postNo 를 해석(직접 필드 우선, 없으면 url 파싱). */
function idsOf(item) {
  if (!item) return { blogId: null, postNo: null, url: null };
  let blogId = item.blogId ? String(item.blogId) : null;
  let postNo = item.postNo != null ? String(item.postNo) : null;
  if ((!blogId || !postNo) && typeof item.url === 'string') {
    const norm = parsePostUrl(item.url);
    if (norm) { blogId = blogId || norm.blogId; postNo = postNo || norm.postNo; }
  }
  return { blogId, postNo, url: item.url || null };
}

/**
 * 정렬된 검색결과에서 우리 블로그(또는 특정 글)의 1-based 순위를 찾는다. (pure)
 * postNo(글 단위) 매칭이 blogId(블로그 단위) 매칭보다 정확하다.
 * @param {Array} results [{rank?, url, blogId, postNo}] (rank 없으면 인덱스+1)
 * @param {object} target { blogId?, postUrl?, postNo? }
 * @returns {{found, rank, post_url, matched}}
 */
function findRankInResults(results, target = {}) {
  const list = Array.isArray(results) ? results : [];
  const normalized = normalizeTarget(target);
  const wantBlog = normalized.blogId;
  const wantPost = normalized.postNo;

  for (let i = 0; i < list.length; i++) {
    const r = list[i] || {};
    const { blogId, postNo, url } = idsOf(r);
    const rank = Number.isInteger(r.rank) && r.rank > 0 ? r.rank : i + 1;
    if (wantPost && wantBlog && postNo === wantPost && blogId && blogId.toLowerCase() === wantBlog) {
      return { found: true, rank, post_url: url || target.postUrl || null, matched: 'postNo' };
    }
    if (!wantPost && wantBlog && blogId && blogId.toLowerCase() === wantBlog) {
      return { found: true, rank, post_url: url || null, matched: 'blogId' };
    }
  }
  return { found: false, rank: null, post_url: null, matched: null };
}

/**
 * 기본 검색 — naver-recon 공식 블로그 검색 API 재사용. 키워드 블로그탭
 * 검색결과의 블로그 링크를 노출 순서대로 수집한다. (네트워크 — 테스트는 scrape 주입)
 * @param {string} keyword
 * @param {object} [opts] { limit }
 * @returns {Promise<Array<{rank,url,blogId,postNo}>>}
 */
async function defaultScrapeSearch(keyword, opts = {}) {
  const limit = Number.isInteger(opts.limit) && opts.limit > 0 ? Math.min(opts.limit, 100) : RANK_THRESHOLD;
  const creds = naverRecon.getCredentials(opts);
  if (!creds.clientId || !creds.clientSecret) throw new Error('naver search credentials required');
  const result = await naverRecon.searchBlog(keyword, {
    creds, fetchImpl: opts.fetch || globalThis.fetch, timeoutMs: opts.timeoutMs || 10000,
    display: limit, limit, sort: 'sim', strictResults: true,
  });
  return result.topPosts.map((post, i) => ({ rank: i + 1, url: post.link }));
}

/**
 * 타깃 키워드 1건의 현재 순위를 측정한다. scrape 주입 가능(기본=네이버 검색).
 * @param {object} p { keyword, blogId?, postUrl?, postNo?, scrape?, limit? }
 * @returns {Promise<{keyword, found, rank, page, post_url, matched, result_count}>}
 */
async function checkRank({ keyword, blogId, postUrl, postNo, scrape, limit } = {}) {
  const target = normalizeTarget({ blogId, postUrl, postNo });
  const fetchFn = typeof scrape === 'function' ? scrape : defaultScrapeSearch;
  const results = await fetchFn(keyword, { limit });
  if (!Array.isArray(results)) throw new Error('invalid search results');
  const hit = findRankInResults(results, target);
  return {
    keyword,
    found: hit.found,
    rank: hit.found ? hit.rank : null,
    page: hit.found ? pageOf(hit.rank) : null,
    post_url: hit.post_url || target.postUrl || null,
    matched: hit.matched,
    result_count: Array.isArray(results) ? results.length : 0,
  };
}

/**
 * 발행 캘린더의 키워드를 순회하며 순위를 측정·기록한다.
 * @param {object} p { brandsRoot, brandSlug|brandId, calendar, blogId?, scrape?, limit? }
 * @returns {Promise<Array>} 각 키워드 스냅샷(brands/<slug>/ranks.json 저장)
 */
async function trackRanks({ brandsRoot, brandSlug, brandId, calendar, blogId, scrape, limit } = {}) {
  const source = { brandsRoot };
  const identity = brandSlug || brandId;
  if (!resolveRankBrand(source, identity)) throw new Error('brand metadata not found'); // validate before network
  const entries = Array.isArray(calendar) ? calendar : [];
  const targets = entries.map(e => {
    if (!e || typeof e.keyword !== 'string' || !e.keyword.trim()) throw new Error('invalid keyword');
    return normalizeTarget({ blogId, postUrl: e.post_url, postNo: e.post_no ?? e.postNo });
  });
  const snapshots = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const snap = await checkRank({ keyword: e.keyword, ...targets[i], scrape, limit });
    const record = { ...snap, calendar_id: Number.isInteger(e.id) ? e.id : null };
    saveRankSnapshot(source, identity, record);
    snapshots.push(record);
  }
  return snapshots;
}

// ============================================
// 추락 감지 (순수, 결정적)
// ============================================
/** 스냅샷 정규화 — { found, rank }. found 는 rank>0 또는 found===true. */
function normSnap(s) {
  if (!s) return { found: false, rank: null };
  const found = s.found === true || (Number.isInteger(s.rank) && s.rank > 0);
  return { found, rank: found && Number.isInteger(s.rank) ? s.rank : null };
}

/**
 * 직전(prev) → 현재(curr) 비교로 추락을 감지한다.
 *   - out_of_top_pages : 직전 3p 안(≤30)이었는데 현재 30위 밖/미발견 (high)
 *   - sharp_drop       : 둘 다 발견, 순위 하락 폭 Δ≥sharpDrop (medium)
 * 기준선(직전 미발견)이 없으면 추락 판단 불가 → 경보 아님.
 * @param {object} prev
 * @param {object} curr
 * @param {object} [opts] { rankThreshold=30, sharpDrop=10 }
 * @returns {{alert, reasons, severity, prev_rank, curr_rank, delta, prev_found, curr_found}}
 */
function detectDrop(prev, curr, opts = {}) {
  const threshold = Number.isInteger(opts.rankThreshold) && opts.rankThreshold > 0 ? opts.rankThreshold : RANK_THRESHOLD;
  const sharp = Number.isInteger(opts.sharpDrop) && opts.sharpDrop > 0 ? opts.sharpDrop : DEFAULT_SHARP_DROP;
  const p = normSnap(prev);
  const c = normSnap(curr);
  const reasons = [];

  const withinTop = p.found && p.rank <= threshold;
  if (withinTop && (!c.found || c.rank > threshold)) reasons.push('out_of_top_pages');

  const delta = (p.found && c.found) ? (c.rank - p.rank) : null;
  if (delta !== null && delta >= sharp) reasons.push('sharp_drop');

  const alert = reasons.length > 0;
  const severity = reasons.includes('out_of_top_pages') ? 'high' : (alert ? 'medium' : 'none');
  return { alert, reasons, severity, prev_rank: p.rank, curr_rank: c.rank, delta, prev_found: p.found, curr_found: c.found };
}

/**
 * 시계열(시간 오름차순) 마지막 두 스냅샷으로 추락을 판정한다.
 * @param {Array} history getRankHistory 산출(또는 동형)
 * @param {object} [opts] detectDrop 옵션
 * @returns {object} { keyword, post_url?, alert, reasons, severity, ... } (1개면 insufficient)
 */
function evaluateHistory(history, opts = {}) {
  const list = Array.isArray(history) ? history : [];
  if (list.length < 2) {
    return { keyword: list[0] && list[0].keyword, alert: false, reasons: [], severity: 'none', insufficient: true };
  }
  const prev = list[list.length - 2];
  const curr = list[list.length - 1];
  const drop = detectDrop(prev, curr, opts);
  return { keyword: curr.keyword, post_url: curr.post_url || prev.post_url || null, checked_at: curr.checked_at, ...drop };
}

// ============================================
// File snapshots (브랜드 1:N 시계열)
// ============================================

function resolveRankBrand(source = {}, identity) {
  const root = path.resolve(source.brandsRoot || source.rankBrandsRoot || process.env.BRANDS_ROOT || path.join(__dirname, '..', 'brands'));
  const numeric = typeof identity === 'number' || /^\d+$/.test(String(identity));
  if (numeric && (!Number.isSafeInteger(Number(identity)) || Number(identity) <= 0)) throw new Error('invalid brand identity');
  let slug = numeric ? null : identity;
  if (!numeric && (typeof slug !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(slug))) throw new Error('invalid brand slug');
  const inspect = (name) => {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(name)) return null;
    const dir = path.join(root, name);
    if (!fs.existsSync(dir)) return null;
    if (fs.lstatSync(dir).isSymbolicLink() || !fs.lstatSync(dir).isDirectory()) throw new Error('unsafe brand path');
    const file = path.join(dir, 'brand.json');
    if (!fs.existsSync(file)) return null;
    if (fs.lstatSync(file).isSymbolicLink()) throw new Error('unsafe brand metadata');
    const brand = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!brand || typeof brand !== 'object' || Array.isArray(brand) || (brand.slug != null && brand.slug !== name)) throw new Error('brand identity mismatch');
    const rawId = brand.id ?? brand.brand_id;
    if (rawId != null && (!Number.isSafeInteger(Number(rawId)) || Number(rawId) <= 0)) throw new Error('invalid brand identity');
    if (brand.id != null && brand.brand_id != null && Number(brand.id) !== Number(brand.brand_id)) throw new Error('brand identity mismatch');
    return { root, slug: name, dir, brand, brandId: rawId == null ? null : Number(rawId) };
  };
  if (!numeric) {
    const resolved = inspect(slug);
    if (!resolved) throw new Error('brand metadata not found');
    return resolved;
  }
  const matches = fs.existsSync(root) ? fs.readdirSync(root).map(inspect).filter(x => x && x.brandId === Number(identity)) : [];
  if (matches.length > 1) throw new Error('ambiguous brand identity');
  if (matches.length) return matches[0];
  return null;
}

function readRankFile(resolved) {
  if (!resolved) return [];
  const file = path.join(resolved.dir, 'ranks.json');
  if (!fs.existsSync(file)) return [];
  if (fs.lstatSync(file).isSymbolicLink()) throw new Error('unsafe ranks path');
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!data || data.schema_version !== 1 || data.brand_slug !== resolved.slug || !Array.isArray(data.snapshots)) throw new Error('invalid ranks schema or brand identity');
  const seen = new Set();
  for (const row of data.snapshots) {
    if (!row || !Number.isSafeInteger(row.id) || row.id < 1 || seen.has(row.id)
      || typeof row.keyword !== 'string' || !row.keyword.trim()
      || typeof row.found !== 'boolean'
      || (row.found ? !Number.isSafeInteger(row.rank) || row.rank < 1 : row.rank !== null)
      || row.page !== pageOf(row.rank)
      || typeof row.checked_at !== 'string' || !Number.isFinite(Date.parse(row.checked_at))
      || (row.post_url !== null && typeof row.post_url !== 'string')
      || (row.calendar_id !== null && !Number.isSafeInteger(row.calendar_id))
      || (row.brand_id !== resolved.brandId)) throw new Error('invalid rank snapshot');
    seen.add(row.id);
  }
  return data.snapshots;
}

function saveRankSnapshot(source, identity, snap = {}) {
  const resolved = resolveRankBrand(source, identity);
  if (!resolved) throw new Error('brand metadata not found');
  const file = path.join(resolved.dir, 'ranks.json');
  const lock = file + '.lock';
  let fd;
  const deadline = Date.now() + 5000;
  while (fd === undefined) {
    try { fd = fs.openSync(lock, 'wx', 0o600); }
    catch (err) {
      if (err.code !== 'EEXIST' || Date.now() >= deadline) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
  }
  const temp = file + '.' + crypto.randomUUID() + '.tmp';
  try {
    const rows = readRankFile(resolved);
    const norm = normSnap(snap);
    if (typeof snap.keyword !== 'string' || !snap.keyword.trim() || (snap.rank != null && (!Number.isSafeInteger(snap.rank) || snap.rank < 1)) || (norm.found && norm.rank === null)) throw new Error('invalid rank snapshot');
    if ((snap.post_url != null && typeof snap.post_url !== 'string')
      || (snap.checked_at != null && typeof snap.checked_at !== 'string')
      || (snap.calendar_id != null && !Number.isSafeInteger(snap.calendar_id))
      || (snap.found != null && typeof snap.found !== 'boolean')) throw new Error('invalid rank snapshot');
    const checked_at = snap.checked_at || new Date().toISOString();
    if (!Number.isFinite(Date.parse(checked_at))) throw new Error('invalid checked_at');
    const row = { id: rows.reduce((n, r) => Math.max(n, r.id), 0) + 1,
      brand_id: resolved.brandId,
      calendar_id: Number.isInteger(snap.calendar_id) ? snap.calendar_id : null,
      keyword: snap.keyword, rank: norm.rank, page: pageOf(norm.rank), found: norm.found,
      post_url: snap.post_url || null, checked_at };
    fs.writeFileSync(temp, JSON.stringify({ schema_version: 1, brand_slug: resolved.slug, snapshots: [...rows, row] }, null, 2) + '\n', {flag:'wx',mode:0o600});
    fs.renameSync(temp, file);
    return row.id;
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
    fs.closeSync(fd);
    fs.unlinkSync(lock);
  }
}

function getRankHistory(source, identity, keyword) {
  return readRankFile(resolveRankBrand(source, identity)).filter(row => keyword == null || row.keyword === keyword)
    .sort((a,b) => Date.parse(a.checked_at) - Date.parse(b.checked_at) || a.id - b.id);
}
function getLatestRank(source, identity, keyword) {
  const rows = getRankHistory(source, identity, keyword);
  return rows.at(-1) || null;
}
function listTrackedKeywords(source, identity) {
  return [...new Set(getRankHistory(source, identity).map(row => row.keyword))].sort();
}
function findAlerts(source, identity, opts = {}) {
  return listTrackedKeywords(source, identity).map(keyword => evaluateHistory(getRankHistory(source, identity, keyword), opts)).filter(row => row.alert);
}

// ============================================
// 브랜드 블로그 ID 해석
// ============================================
/** 브랜드/페르소나의 자유 필드에서 네이버 blogId 를 best-effort 추출. 없으면 null. */
function resolveBlogId(brand = {}, persona = {}) {
  const b = brand || {};
  const p = persona || {};
  const candidates = [
    b.blog_url, b.blog, b.naver_blog, b.url, b.description,
    p.blog_url, p.blog, p.naver_blog, p.description,
  ];
  for (const c of candidates) {
    if (typeof c !== 'string') continue;
    for (const candidate of c.match(/https?:\/\/[^\s<>"']+/g) || []) {
      const post = parsePostUrl(candidate);
      if (post) return post.blogId;
      let url;
      try { url = new URL(candidate); } catch { continue; }
      if (!['blog.naver.com', 'm.blog.naver.com'].includes(url.hostname)
        || url.username || url.password || url.port) continue;
      const blog = url.pathname.match(/^\/([a-zA-Z0-9_-]+)\/?$/);
      if (blog) return blog[1].toLowerCase();
    }
  }
  return null;
}

// ============================================
// CLI 진입점 (운영 진입점 — 죽은 green 방지)
// ============================================
/** CLI reads brand.json and calendar.json or goals.json target_keywords.
 * Options: {brandsRoot, blogId?, calendar?, scrape?, limit?, alertsOpts?, log?}.
 * Returns measured snapshots and read-only trend changes, without sending alerts.
 */
async function main(argv, opts = {}) {
  const log = opts.log || console.log;
  const target = (argv && argv[0]) || '';
  if (!target) { log('사용법: node lib/rank-tracker.js <brandSlugOrId>'); return null; }

  const source = { brandsRoot: opts.brandsRoot };
  const resolved = resolveRankBrand(source, target);
  if (!resolved) { log(`브랜드를 찾을 수 없습니다: ${target}`); return null; }
  const brand = resolved.brand;
  const blogId = opts.blogId || resolveBlogId(brand, brand.persona || {});
  let calendar = opts.calendar;
  if (!calendar) {
    const calendarFile = path.join(resolved.dir, 'calendar.json');
    if (fs.existsSync(calendarFile)) {
      if (fs.lstatSync(calendarFile).isSymbolicLink()) throw new Error('unsafe calendar path');
      const stored = JSON.parse(fs.readFileSync(calendarFile, 'utf8'));
      calendar = Array.isArray(stored) ? stored : stored.entries;
      if (!Array.isArray(calendar)) throw new Error('invalid calendar file');
    } else {
      const goalsFile = path.join(resolved.dir, 'goals.json');
      if (fs.existsSync(goalsFile)) {
        if (fs.lstatSync(goalsFile).isSymbolicLink()) throw new Error('unsafe goals path');
        const goals = JSON.parse(fs.readFileSync(goalsFile, 'utf8'));
        if (!Array.isArray(goals.target_keywords)) throw new Error('invalid goal target_keywords');
        calendar = goals.target_keywords.map(keyword => typeof keyword === 'string' ? { keyword } : keyword);
      } else calendar = [];
    }
  }
  if (!Array.isArray(calendar) || calendar.length === 0) {
    log('발행 캘린더가 비어있습니다. 키워드 리서치를 먼저 실행하세요.');
    return { brand_id: brand.id, brand_name: brand.name, blog_id: blogId, snapshots: [], alerts: [] };
  }
  if (!blogId && !opts.scrape) {
    log('⚠ 대상 블로그 ID를 해석할 수 없습니다 — 브랜드에 blog.naver.com URL을 등록하거나 opts.blogId 로 지정하세요.');
  }

  // 1) 순위 측정·기록
  const snapshots = await trackRanks({ brandsRoot: resolved.root, brandSlug: resolved.slug, calendar, blogId, scrape: opts.scrape, limit: opts.limit });
  log(`■ 순위 기록 — ${brand.name} (#${brand.id})  ·  ${snapshots.length}건`);
  for (const s of snapshots) {
    log(`  ${s.keyword}: ${s.found ? `${s.rank}위(${s.page}p)` : '미발견(3p 밖)'}`);
  }

  const alerts = findAlerts(source, resolved.slug, opts.alertsOpts || {});
  log(`추세 변화 ${alerts.length}건`);

  return { brand_id: brand.id, brand_name: brand.name, blog_id: blogId, snapshots, alerts };
}

module.exports = {
  // 상수
  PAGE_SIZE,
  PAGE_LIMIT,
  RANK_THRESHOLD,
  DEFAULT_SHARP_DROP,
  // 순위 측정
  pageOf,
  buildSearchUrl,
  findRankInResults,
  defaultScrapeSearch,
  checkRank,
  trackRanks,
  // 추락 감지
  detectDrop,
  evaluateHistory,
  // file-backed history
  resolveRankBrand,
  listTrackedKeywords,
  saveRankSnapshot,
  getRankHistory,
  getLatestRank,
  findAlerts,
  // 브랜드 해석
  resolveBlogId,
  // CLI
  main,
};

// CLI 직접 실행 시에만 — require 부수효과 없음(동일 규약)
if (require.main === module) {
  main(process.argv.slice(2)).catch((err) => {
    console.error('[rank-tracker] 오류:', err.message);
    process.exit(1);
  });
}
