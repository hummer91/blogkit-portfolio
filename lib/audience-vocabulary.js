'use strict';

/**
 * goals.json 의 audiences 를 스킬에 주입할 하나의 문단으로 만드는 순수 모듈.
 *
 * blogkit 은 브랜드 콘텐츠 리포의 파일만 읽는다. 이 모듈은
 *   root/<slug>/goals.json       (읽기)
 *   root/<slug>/weekly/<week>/<theme-slug>/audience-vocabulary.md (쓰기)
 * 경계를 지키며, 호출자가 파일명을 다시 조립하지 않도록 경로·포맷을 함께 소유한다.
 * 어휘가 없어도 원고 자체는 만들 수 있으므로 읽기 판정은 경고용으로 돌려주고,
 * 오래된 파생 파일은 제거해 다음 실행이 낡은 어휘를 주입하지 않게 한다.
 */

const fs = require('node:fs');
const path = require('node:path');

const CODES = Object.freeze({
  INVALID: 'invalid',
  NO_GOAL: 'no_goal',
  NO_AUDIENCES: 'no_audiences',
  NO_WORDS: 'no_words',
});

const WRITE_CODES = Object.freeze({
  NO_WORKSPACE: 'no_workspace',
  UNWRITABLE: 'unwritable',
});

const AUDIENCE_VOCAB_FILENAME = 'audience-vocabulary.md';
const AUDIENCE_VOCAB_ARG = 'audience_vocab_path';

const MARKDOWN_TITLE = '## 오디언스 어휘 (원문 그대로)';
const MARKDOWN_INTRO = [
  "아래는 이 브랜드 목표에 적힌 독자별 어휘다. '쓸 말'을 우선 쓰고,",
  "'쓰지 말 말'은 한 번도 쓰지 마라.",
].join('\n');
const MARKDOWN_TOTAL_TITLE = '### 전체 (중복 제거, 적은 순서 그대로)';
const USE_LABEL = '쓸 말';
const AVOID_LABEL = '쓰지 말 말';

function notFound(code, reason) {
  return {
    found: false,
    wordsUse: [],
    wordsAvoid: [],
    perAudience: [],
    markdown: '',
    reason,
    code,
  };
}

function notWritten(code, reason) {
  return { written: false, path: null, reason, code };
}

function assertRoot(root) {
  if (typeof root !== 'string' || root.trim() === '') {
    throw new TypeError('root는 비어 있지 않은 문자열이어야 합니다');
  }
  return path.resolve(root);
}

function assertSlug(slug) {
  if (typeof slug !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug.trim())) {
    throw new TypeError('slug는 ASCII kebab 형식이어야 합니다');
  }
  return slug.trim();
}

function inputOf(input, maybeSlug) {
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    return { root: assertRoot(input.root), slug: assertSlug(input.slug) };
  }
  if (typeof input === 'string' && typeof maybeSlug === 'string') {
    return { root: assertRoot(input), slug: assertSlug(maybeSlug) };
  }
  return null;
}

function brandDir(root, slug) {
  const base = assertRoot(root);
  const name = assertSlug(slug);
  const dir = path.join(base, name);
  try {
    if (fs.lstatSync(dir).isSymbolicLink()) throw new Error('symlink brand directory rejected');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return dir;
}

function asStringList(value) {
  const values = Array.isArray(value)
    ? value
    : (typeof value === 'string' ? value.split(',') : []);
  return values
    .map((item) => typeof item === 'string' ? item.trim() : String(item == null ? '' : item).trim())
    .filter(Boolean);
}

function toVocabularyCard(card) {
  const src = card && typeof card === 'object' && !Array.isArray(card) ? card : {};
  return {
    definition: typeof src.definition === 'string' ? src.definition : '',
    words_use: asStringList(src.words_use),
    words_avoid: asStringList(src.words_avoid),
  };
}

function unionWords(perAudience, field) {
  const seen = new Set();
  const output = [];
  for (const card of perAudience) {
    for (const word of card[field]) {
      if (seen.has(word)) continue;
      seen.add(word);
      output.push(word);
    }
  }
  return output;
}

function wordLine(label, words) {
  return words.length ? `- ${label}: ${words.join(', ')}` : null;
}

function buildMarkdown(perAudience, wordsUse, wordsAvoid) {
  const blocks = [`${MARKDOWN_TITLE}\n${MARKDOWN_INTRO}`];
  perAudience.forEach((card, index) => {
    if (!card.words_use.length && !card.words_avoid.length) return;
    const title = card.definition.trim() || `오디언스 ${index + 1}`;
    const lines = [
      `### ${title}`,
      wordLine(USE_LABEL, card.words_use),
      wordLine(AVOID_LABEL, card.words_avoid),
    ].filter(Boolean);
    blocks.push(lines.join('\n'));
  });
  const totalLines = [
    MARKDOWN_TOTAL_TITLE,
    wordLine(USE_LABEL, wordsUse),
    wordLine(AVOID_LABEL, wordsAvoid),
  ].filter(Boolean);
  blocks.push(totalLines.join('\n'));
  return blocks.join('\n\n');
}

function readGoals(root, slug) {
  const file = path.join(brandDir(root, slug), 'goals.json');
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') {
      return { value: null, code: CODES.NO_GOAL, reason: `오디언스 어휘가 없습니다 — goals.json 을 찾을 수 없습니다: ${file}` };
    }
    return { value: null, code: CODES.NO_GOAL, reason: `오디언스 어휘를 읽지 못했습니다 — ${file}: ${error.message}` };
  }
  try {
    const value = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('goals.json object required');
    return { value, code: null, reason: null };
  } catch (error) {
    return { value: null, code: CODES.NO_GOAL, reason: `오디언스 어휘를 읽지 못했습니다 — goals.json 형식이 올바르지 않습니다: ${error.message}` };
  }
}

/**
 * 브랜드 목표의 어휘를 모은다.
 * 선호 입력은 loadAudienceVocabulary({ root, slug }) 이며 root/slug 두 인자도 허용한다.
 */
function loadAudienceVocabulary(input, maybeSlug) {
  const location = inputOf(input, maybeSlug);
  if (!location) return notFound(CODES.INVALID, '오디언스 어휘를 찾을 수 없습니다 — root와 slug가 필요합니다.');

  let goals;
  try {
    goals = readGoals(location.root, location.slug);
  } catch (error) {
    return notFound(CODES.INVALID, `오디언스 어휘를 읽지 못했습니다 — ${error.message}`);
  }
  if (!goals.value) return notFound(goals.code, goals.reason);

  const cards = Array.isArray(goals.value.audiences) ? goals.value.audiences : [];
  if (cards.length === 0) {
    return notFound(CODES.NO_AUDIENCES, `오디언스 어휘가 없습니다 — ${location.slug} 목표에 오디언스 카드가 0장입니다. 목표 파일에서 어휘를 채우세요.`);
  }

  const perAudience = cards.map(toVocabularyCard);
  const wordsUse = unionWords(perAudience, 'words_use');
  const wordsAvoid = unionWords(perAudience, 'words_avoid');
  if (wordsUse.length === 0 && wordsAvoid.length === 0) {
    return notFound(CODES.NO_WORDS, `오디언스 어휘가 없습니다 — ${location.slug} 의 오디언스 카드에 '${USE_LABEL}'·'${AVOID_LABEL}'이 하나도 적혀 있지 않습니다. 목표 파일에서 어휘를 채우세요.`);
  }

  return {
    found: true,
    wordsUse,
    wordsAvoid,
    perAudience,
    markdown: buildMarkdown(perAudience, wordsUse, wordsAvoid),
    reason: null,
    code: null,
  };
}

function audienceVocabularyPath(workspaceDir) {
  if (typeof workspaceDir !== 'string' || workspaceDir.trim() === '') {
    throw new TypeError('workspaceDir는 비어 있지 않은 문자열이어야 합니다');
  }
  return path.join(path.resolve(workspaceDir.trim()), AUDIENCE_VOCAB_FILENAME);
}

/**
 * goals.json 의 어휘를 편 워크스페이스에 파생한다.
 * 선호 입력은 writeAudienceVocabularyFile({ root, slug, workspaceDir }) 이며,
 * root, slug, workspaceDir 세 인자도 허용한다.
 */
function writeAudienceVocabularyFile(input, maybeSlug, maybeWorkspaceDir) {
  let options;
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    options = { ...input };
  } else if (typeof input === 'string' && typeof maybeSlug === 'string' && typeof maybeWorkspaceDir === 'string') {
    options = { root: input, slug: maybeSlug, workspaceDir: maybeWorkspaceDir };
  }
  if (!options || typeof options.workspaceDir !== 'string' || options.workspaceDir.trim() === '') {
    return notWritten(WRITE_CODES.NO_WORKSPACE, '오디언스 어휘 파일을 쓰지 못했습니다 — 편 워크스페이스 경로가 전달되지 않았습니다.');
  }

  let target;
  try {
    target = audienceVocabularyPath(options.workspaceDir);
  } catch (error) {
    return notWritten(WRITE_CODES.NO_WORKSPACE, `오디언스 어휘 파일을 쓰지 못했습니다 — ${error.message}`);
  }
  const vocabulary = loadAudienceVocabulary(options.root, options.slug);
  if (!vocabulary.found) {
    try { fs.rmSync(target, { force: true }); } catch (_) { /* stale output is best effort */ }
    return notWritten(vocabulary.code, vocabulary.reason);
  }

  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, vocabulary.markdown, { encoding: 'utf8' });
  } catch (error) {
    return notWritten(WRITE_CODES.UNWRITABLE, `오디언스 어휘 파일을 쓰지 못했습니다 — ${target}: ${error.message}`);
  }
  return { written: true, path: target, reason: null, code: null };
}

module.exports = {
  loadAudienceVocabulary,
  writeAudienceVocabularyFile,
  audienceVocabularyPath,
  CODES,
  WRITE_CODES,
  AUDIENCE_VOCAB_FILENAME,
  AUDIENCE_VOCAB_ARG,
};
