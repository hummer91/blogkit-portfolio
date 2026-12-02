'use strict';

/**
 * Assemble the weekly topic context from brands/<slug> files.
 *
 * This module deliberately has no database or server fallback.  The brand and
 * goals files are required inputs; weekly history is optional and fail-soft
 * only when the weekly directory has not been created yet.
 */

const brandFiles = require('./brand-files');
const rankTracker = require('./rank-tracker');

const RECENT_WEEK_COUNT = 4;
const DEFAULT_BENCHMARK_LIMIT = 5;

function shapePerfItem(snap) {
  const found = !!snap.found;
  const rank = found && Number.isInteger(snap.rank) && snap.rank > 0 ? snap.rank : null;
  return {
    keyword: snap.keyword,
    rank,
    page: rank != null && Number.isInteger(snap.page) ? snap.page : null,
    found,
    checked_at: snap.checked_at || null,
    post_url: snap.post_url || null,
  };
}

/**
 * 성과 정렬 비교자 — 좋은 순(1위가 가장 좋다). 미발견(3p 밖)은 가장 나쁨.
 * 동순위는 키워드 코드포인트 순으로 tie-break 해 정렬을 결정적으로 만든다(ICU 무관).
 */
function comparePerf(a, b) {
  const ra = a.rank != null ? a.rank : Number.POSITIVE_INFINITY;
  const rb = b.rank != null ? b.rank : Number.POSITIVE_INFINITY;
  if (ra !== rb) return ra - rb;
  if (a.keyword < b.keyword) return -1;
  if (a.keyword > b.keyword) return 1;
  return 0;
}

/**
 * 브랜드의 추적 키워드별 "최신" 스냅샷을 모아 상위/하위로 가른다.
 *   - 추적 키워드 열거 = rank-tracker 의 추적 키워드(rank_snapshots 단일소스)
 *   - 키워드별 최신 스냅샷 = rank-tracker.getLatestRank — 순위/페이지 산식 재구현 금지
 *
 * 가르는 기준은 **순위 자체(rank-tracker.RANK_THRESHOLD = 3페이지 = 30위)**이지 목록에서의 자리가
 * 아니다. 소비측(발굴 LLM)은 "성과 상위 = 확장하라 / 하위 = 각도를 바꿔라"로 읽기 때문에, 상위 5칸이
 * 남는다고 40위·미발견 키워드를 상위에 채우면 **실패한 키워드를 확장하라는 지시**가 되어버린다.
 *   상위 = 3p 안(≤30위)에 실제로 올라있는 것, 좋은 순 최대 5
 *   하위 = 3p 밖(>30위)·미발견 = rank-tracker 가 저품질로 보는 것, 최악부터 최대 5
 * 두 버킷은 임계로 갈리므로 겹치지 않는다(같은 키워드가 "좋음"과 "나쁨"에 동시에 실리는 모순 0).
 * 전부 3p 안이면 하위는 빈다 — 없는 저품질을 지어내지 않는다(그 반대도 마찬가지).
 */
function buildPerf(db, brandId) {
  const keywords = rankTracker.listTrackedKeywords(db, brandId);
  const latest = [];
  for (const keyword of keywords) {
    const snap = rankTracker.getLatestRank(db, brandId, keyword);
    if (snap) latest.push(shapePerfItem(snap));
  }
  latest.sort(comparePerf); // 좋은 순 → 나쁜 순

  const inTopPages = (p) => p.rank != null && p.rank <= rankTracker.RANK_THRESHOLD;
  const top = latest.filter(inTopPages).slice(0, 5);
  const lowQuality = latest.filter((p) => !inTopPages(p));      // 좋은 순 정렬 유지
  const bottom = lowQuality.slice(-5).reverse();        // 최악부터(가장 급한 순)
  return { top, bottom };
}


function emptySignals(weeks) {
  return { weeks, selected: [], held: [], published: [], deleted: [], feedback: [] };
}

function parseDate(value) {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : new Date();
}

function isoWeek(date) {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil((((d - yearStart) / 86400000) + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

function weekParts(week) {
  const match = /^(\d{4})-W(\d{2})$/.exec(String(week || ''));
  if (!match) throw new Error('topic-input-packet: invalid ISO week');
  return { year: Number(match[1]), number: Number(match[2]) };
}

function shiftWeek(week, delta) {
  const { year, number } = weekParts(week);
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const monday = new Date(jan4);
  monday.setUTCDate(jan4.getUTCDate() - ((jan4.getUTCDay() || 7) - 1) + delta * 7 + (number - 1) * 7);
  return isoWeek(monday);
}

function resolveWeek(opts = {}) {
  const week = opts.week || isoWeek(parseDate(opts.now));
  weekParts(week);
  return week;
}

function uniqueKeywords(values) {
  const out = [];
  const seen = new Set();
  for (const value of Array.isArray(values) ? values : []) {
    const keyword = typeof value === 'string' ? value.trim() : '';
    if (!keyword || seen.has(keyword)) continue;
    seen.add(keyword);
    out.push(keyword);
  }
  return out;
}

function themeKeyword(theme) {
  if (!theme || typeof theme !== 'object') return '';
  if (typeof theme.keyword === 'string' && theme.keyword.trim()) return theme.keyword.trim();
  if (Array.isArray(theme.keywords) && typeof theme.keywords[0] === 'string') return theme.keywords[0].trim();
  return typeof theme.title === 'string' ? theme.title.trim() : '';
}

function articleIsPublished(article) {
  return !!(article && article.published && typeof article.published === 'object');
}

function articleByPosition(weekData, position, keyword) {
  const theme = weekData.themes.themes.find((item) => item.position === position) || null;
  const expected = keyword || themeKeyword(theme);
  return weekData.articles.find((article) => article.keyword === expected)
    || weekData.articles.find((article) => article.position === position)
    || null;
}

function buildPublishedAndPlanned(weekly) {
  const published = [];
  const planned = [];
  for (const week of weekly) {
    for (const theme of week.themes.themes) {
      const keyword = themeKeyword(theme);
      if (!keyword) continue;
      const article = articleByPosition(week, theme.position, keyword);
      if (articleIsPublished(article)) published.push(keyword);
      else planned.push(keyword);
    }
  }
  const publishedKeywords = uniqueKeywords(published);
  const publishedSet = new Set(publishedKeywords);
  return { publishedKeywords, plannedKeywords: uniqueKeywords(planned).filter((keyword) => !publishedSet.has(keyword)) };
}

function shapeSignalTheme(theme, week) {
  const keyword = themeKeyword(theme);
  return {
    week,
    keyword,
    ...(typeof theme.search_intent === 'string' ? { search_intent: theme.search_intent } : {}),
    ...(typeof theme.content_type === 'string' ? { content_type: theme.content_type } : {}),
  };
}

function buildSignals(weekly, currentWeek) {
  const weeks = Array.from({ length: RECENT_WEEK_COUNT }, (_, index) => shiftWeek(currentWeek, -index));
  const byWeek = new Map(weekly.map((item) => [item.week, item]));
  const signals = emptySignals(weeks);
  const published = new Set(buildPublishedAndPlanned(weekly).publishedKeywords);

  for (const week of weeks) {
    const data = byWeek.get(week);
    if (!data) continue;
    const themes = data.themes.themes;
    const slots = new Set(data.themes.selection.slots.filter((slot) => Number.isInteger(slot)));
    for (const theme of themes) {
      const keyword = themeKeyword(theme);
      if (!keyword) continue;
      const signal = shapeSignalTheme(theme, week);
      if (theme.deleted === true) signals.deleted.push(signal);
      else if (slots.has(theme.position)) signals.selected.push(signal);
      else if (published.has(keyword) && articleIsPublished(articleByPosition(data, theme.position, keyword))) signals.published.push(signal);
      else if (data.themes.approval.status === 'approved' && slots.size > 0) signals.held.push(signal);
    }
    const feedback = data.themes.feedback
      || (data.themes.approval && data.themes.approval.feedback)
      || (data.themes.brief && data.themes.brief.feedback);
    if (typeof feedback === 'string' && feedback.trim()) signals.feedback.push({ week, message: feedback.trim() });
  }
  return signals;
}

function shapeAudiences(goal) {
  return Array.isArray(goal && goal.audiences) ? goal.audiences.filter((card) => card && typeof card === 'object') : [];
}

function brandAudience(brand) {
  const persona = brand && brand.persona && typeof brand.persona === 'object' ? brand.persona : {};
  return {
    target_audience: typeof brand.target_audience === 'string' ? brand.target_audience : null,
    customer_persona: typeof persona.customer_persona === 'string' ? persona.customer_persona : null,
  };
}

function defaultCrawl() {
  return Promise.resolve({ success: false, posts: [] });
}

async function crawlBenchmarkTitles(goal, opts = {}) {
  const urls = Array.isArray(goal && goal.benchmark_urls) ? goal.benchmark_urls.filter((url) => typeof url === 'string' && url.trim()) : [];
  if (!urls.length) return [];
  const crawl = typeof opts.crawl === 'function' ? opts.crawl : defaultCrawl;
  const limit = Number.isInteger(opts.benchmarkLimit) && opts.benchmarkLimit > 0 ? opts.benchmarkLimit : DEFAULT_BENCHMARK_LIMIT;
  const out = [];
  for (const blog_url of urls) {
    try {
      const result = await crawl(blog_url, { limit });
      if (!result || result.success === false || !Array.isArray(result.posts)) continue;
      const blog_id = typeof result.blogId === 'string' ? result.blogId : blog_url;
      for (const post of result.posts.slice(0, limit)) {
        if (!post || typeof post.title !== 'string' || !post.title.trim()) continue;
        out.push({ title: post.title.trim(), date: typeof post.date === 'string' ? post.date : null, blog_id, blog_url });
      }
    } catch {
      // Benchmark data is advisory; one unavailable site must not block topic discovery.
    }
  }
  return out;
}

function loadSource(source) {
  if (!source || typeof source !== 'object' || Array.isArray(source)) throw new Error('topic-input-packet: {root, slug} is required');
  const brand = brandFiles.readBrand(source.root, source.slug);
  const goal = brandFiles.readGoals(source.root, source.slug);
  return { brand, goal };
}

async function buildTopicInputPacket(source, opts = {}) {
  const { brand, goal } = loadSource(source);
  const week = resolveWeek(opts);
  const weekly = brandFiles.scanWeekly(source.root, source.slug);
  const { publishedKeywords, plannedKeywords } = buildPublishedAndPlanned(weekly);
  const perf = buildPerf({ brandsRoot: source.root }, source.slug);
  const packet = {
    perfTop: perf.top,
    perfBottom: perf.bottom,
    goal,
    audiences: shapeAudiences(goal),
    publishedKeywords,
    plannedKeywords,
    customerSignals: buildSignals(weekly, week),
    benchmarkTitles: await crawlBenchmarkTitles(goal, opts),
    brandAudience: brandAudience(brand),
  };
  return packet;
}

function rawText(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : '';
}

function joinWords(value) {
  return Array.isArray(value) ? value.map(rawText).filter(Boolean).join(', ') : '';
}

function formatPacketForPrompt(packet) {
  if (!packet || typeof packet !== 'object' || Array.isArray(packet)) return '';
  const sections = [];
  const goal = packet.goal && typeof packet.goal === 'object' ? packet.goal : null;
  if (goal) {
    const lines = ['### 블로그 목표'];
    if (rawText(goal.topic_category)) lines.push(`- 주제분야: ${rawText(goal.topic_category)}`);
    if (Array.isArray(goal.target_keywords) && goal.target_keywords.length) lines.push(`- 타깃 키워드군: ${goal.target_keywords.filter((v) => typeof v === 'string' && v.trim()).join(', ')}`);
    if (Number.isInteger(goal.weekly_target)) lines.push(`- 주간 발행 목표: ${goal.weekly_target}편`);
    sections.push(lines.join('\n'));
  }
  for (const [key, label] of [['perfTop', '성과 상위 키워드'], ['perfBottom', '성과 하위 키워드']]) {
    const rows = Array.isArray(packet[key]) ? packet[key] : [];
    if (rows.length) sections.push(`### ${label}\n${rows.map(row => `- ${row.keyword} — ${row.rank == null ? '미발견' : `${row.rank}위`}`).join('\n')}`);
  }
  const published = uniqueKeywords(packet.publishedKeywords);
  const planned = uniqueKeywords(packet.plannedKeywords).filter((keyword) => !published.includes(keyword));
  if (published.length) sections.push(`### 이미 발행한 키워드(중복 회피)\n${published.map((keyword) => `- ${keyword}`).join('\n')}`);
  if (planned.length) sections.push(`### 발행 예정 키워드(중복 회피)\n${planned.map((keyword) => `- ${keyword}`).join('\n')}`);

  const signals = packet.customerSignals && typeof packet.customerSignals === 'object' ? packet.customerSignals : {};
  const signalLines = [];
  for (const key of ['selected', 'held', 'published', 'deleted']) {
    for (const item of Array.isArray(signals[key]) ? signals[key] : []) {
      const keyword = rawText(item && item.keyword);
      if (keyword) signalLines.push(`- ${key}: ${keyword}`);
    }
  }
  for (const item of Array.isArray(signals.feedback) ? signals.feedback : []) {
    if (item && rawText(item.message)) signalLines.push(`- 피드백(${item.week || '주차 미상'}): ${rawText(item.message)}`);
  }
  if (signalLines.length) sections.push(`### 고객 신호(최근 4주)\n${signalLines.join('\n')}`);

  const benchmarks = Array.isArray(packet.benchmarkTitles) ? packet.benchmarkTitles : [];
  if (benchmarks.length) sections.push(`### 벤치마크 블로그 최신글\n${benchmarks.map((post) => `- ${rawText(post.title)}${post.date ? ` (${post.date})` : ''}`).join('\n')}`);

  const audiences = Array.isArray(packet.audiences) ? packet.audiences : [];
  if (audiences.length || (packet.brandAudience && typeof packet.brandAudience === 'object')) {
    const lines = ['### 오디언스'];
    for (const [index, card] of audiences.slice(0, 8).entries()) {
      if (!card || typeof card !== 'object') continue;
      const definition = rawText(card.definition);
      const pain = rawText(card.pain);
      if (definition) lines.push(`- 오디언스 ${index + 1}: ${definition}`);
      if (pain) lines.push(`  - 고민: ${pain}`);
      const use = joinWords(card.words_use);
      const avoid = joinWords(card.words_avoid);
      if (use) lines.push(`  - 쓸 말: ${use}`);
      if (avoid) lines.push(`  - 피할 말: ${avoid}`);
    }
    const audience = packet.brandAudience || {};
    if (rawText(audience.target_audience)) lines.push(`- 브랜드 대상: ${rawText(audience.target_audience)}`);
    if (rawText(audience.customer_persona)) lines.push(`- 고객 페르소나: ${rawText(audience.customer_persona)}`);
    sections.push(lines.join('\n'));
  }
  return sections.join('\n\n');
}

module.exports = {
  RECENT_WEEK_COUNT,
  DEFAULT_BENCHMARK_LIMIT,
  defaultCrawl,
  buildTopicInputPacket,
  formatPacketForPrompt,
  crawlBenchmarkTitles,
  resolveWeek,
};
