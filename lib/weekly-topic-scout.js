'use strict';

/**
 * DB/server-free weekly topic scout.  This is the operational entry point for
 * the first file-engine slice: read brand/goals/history, discover and score
 * candidates, ask for an approval menu, then write themes.json.
 */

const path = require('node:path');
const brandFiles = require('./brand-files');
const topicInput = require('./topic-input-packet');
const keywordResearch = require('./keyword-research');
const naverRecon = require('./naver-recon');
const topicScoring = require('./topic-scoring');
const proposals = require('./theme-candidate-proposals');
const topicBrief = require('./topic-brief');

function assertOptions(options) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) throw new Error('weekly-topic-scout: options are required');
  if (typeof options.root !== 'string' || !options.root.trim()) throw new Error('weekly-topic-scout: root is required');
  if (typeof options.slug !== 'string' || !options.slug.trim()) throw new Error('weekly-topic-scout: slug is required');
  if (typeof options.week !== 'string' || !/^\d{4}-W(?:0[1-9]|[1-4]\d|5[0-3])$/.test(options.week)) throw new Error('weekly-topic-scout: valid week is required');
}

function normalizeReconRows(discovered, reconResult) {
  const rows = reconResult && Array.isArray(reconResult.results) ? reconResult.results : [];
  const byKeyword = new Map(rows.map((row) => [row && row.keyword, row]));
  return discovered.map((candidate) => {
    const row = byKeyword.get(candidate.keyword);
    return { ...candidate, recon: row && row.recon && typeof row.recon === 'object' ? row.recon : null };
  });
}

function emptyThemes(week, weeklyTarget) {
  return {
    week,
    goal_snapshot: { weekly_target: weeklyTarget },
    candidates: [],
    brief: null,
    themes: [],
    approval: { status: 'candidates' },
    selection: { slots: [] },
    transitions: [],
  };
}

function readOrCreateThemes(root, slug, week, weeklyTarget) {
  try {
    return brandFiles.readThemes(root, slug, week);
  } catch (error) {
    if (error && error.code === 'missing') return emptyThemes(week, weeklyTarget);
    throw error;
  }
}

function relativeThemesPath(week) {
  return path.posix.join('weekly', week, 'themes.json');
}

function buildThemesFromProposals(proposed, goal, week) {
  const [year, weekNumber] = week.split('-W').map(Number);
  const monday = new Date(Date.UTC(year, 0, 4));
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() || 7) - 1) + (weekNumber - 1) * 7);
  const days = { mon: 0, tue: 1, wed: 2, thu: 3, fri: 4, sat: 5, sun: 6 };
  const offsets = (goal.publish_weekdays || []).map(day => days[day]).filter(Number.isInteger);
  return proposed.map((item, index) => {
    const date = new Date(monday);
    date.setUTCDate(date.getUTCDate() + (offsets[index % offsets.length] ?? index % 7));
    return { keyword: item.keywords[0] || item.title, title: item.title, position: index + 1,
      publish_date: date.toISOString().slice(0, 10), search_intent: item.search_intent || '정보형',
      content_type: item.content_type || '정보', rationale: item.rationale || '', evidence: item.evidence || null,
      source: 'candidate' };
  });
}

async function runWeeklyTopicScout(options = {}) {
  assertOptions(options);
  const packet = await topicInput.buildTopicInputPacket({ root: options.root, slug: options.slug }, options);
  const goal = packet.goal;
  const count = Number.isInteger(options.discoveryCount) && options.discoveryCount > 0
    ? options.discoveryCount
    : Math.max(keywordResearch.DISCOVERY_CANDIDATE_MIN, (goal.weekly_target || 1) * 4);
  const discovered = await keywordResearch.discoverKeywords({ blogGoal: goal, count, packet, invoke: options.invoke });

  const reconOptions = {
    clientId: options.clientId,
    clientSecret: options.clientSecret,
    fetch: options.fetch,
    sleep: options.sleep,
    now: options.now,
    delayMs: options.delayMs,
    timeoutMs: options.timeoutMs,
    trendWeeks: options.trendWeeks,
    volumeProvider: options.volumeProvider,
  };
  const reconFn = typeof options.recon === 'function' ? options.recon : naverRecon.reconKeywords;
  const reconResult = await reconFn(discovered, reconOptions);
  const attached = normalizeReconRows(discovered, reconResult);
  const scored = topicScoring.scoreCandidates(attached, {
    perfTop: packet.perfTop,
    perfBottom: packet.perfBottom,
    publishedKeywords: packet.publishedKeywords,
    plannedKeywords: packet.plannedKeywords,
    audiences: packet.audiences,
    now: options.now,
  });
  const proposed = await proposals.proposeCandidates({
    candidates: scored,
    blogGoal: goal,
    matrix: goal.audience_matrix,
    invoke: options.invoke,
  });
  if (proposed.length === 0) {
    throw new Error(`weekly-topic-scout: no surviving topic proposals for ${options.week}`);
  }
  const brief = await topicBrief.buildTopicBrief({
    packet,
    recon: reconResult,
    scored,
    proposals: proposed,
    blogGoal: goal,
    invoke: options.briefInvoke || options.invoke,
  });
  const write = options.write !== false;
  let written = null;
  if (write) {
    const current = readOrCreateThemes(options.root, options.slug, options.week, goal.weekly_target);
    if (current.approval && current.approval.status === 'approved') {
      throw new Error(`weekly-topic-scout: ${options.week} is already approved`);
    }
    written = brandFiles.writeThemes(options.root, options.slug, options.week, {
      ...current,
      week: options.week,
      goal_snapshot: { ...current.goal_snapshot, weekly_target: goal.weekly_target },
      candidates: proposed,
      themes: buildThemesFromProposals(proposed, goal, options.week),
      brief,
      approval: { ...current.approval, status: 'candidates' },
    });
  }
  return {
    ok: true,
    slug: options.slug,
    week: options.week,
    packet,
    discovered,
    scored,
    candidates: scored.filter((candidate) => !candidate.cut),
    proposals: proposed,
    themes: written,
    path: write ? relativeThemesPath(options.week) : null,
    recon: { available: reconResult && reconResult.available === true, reason: reconResult && reconResult.reason },
  };
}

module.exports = {
  buildThemesFromProposals,
  buildTopicBrief: topicBrief.buildTopicBrief,
  runWeeklyTopicScout,
};

if (require.main === module) {
  const [root, slug, week] = process.argv.slice(2);
  runWeeklyTopicScout({ root, slug, week })
    .then((result) => { process.stdout.write(`${JSON.stringify({ ok: result.ok, path: result.path, proposals: result.proposals.length })}\n`); })
    .catch((error) => { process.stderr.write(`[weekly-topic-scout] ${error.message}\n`); process.exitCode = 1; });
}
