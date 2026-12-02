/**
 * BE 인포그래픽 팔레트 소스 단일화 — brand-config.json 생성기
 *
 * visual_guidelines.colors 를 단일 소스로 삼아
 * projects/<brandId>/brand-config.json(팔레트+logoBase64+text+phone)을
 * 자동 생성한다. 저대비 입력에도 WCAG 대비 계산으로 안전 파생색을 산출한다.
 */

'use strict';

const fs = require('fs');
const path = require('path');

const DEFAULT_TEXT_DARK = '#222222';
const DEFAULT_TEXT_MID = '#444444';
const DEFAULT_TEXT_LIGHT = '#AAAAAA';
const WHITE = '#FFFFFF';
const BLACK = '#000000';
const DEFAULT_RED = '#D45050';
const DEFAULT_GREEN = '#2A9D6A';
const MIN_CONTRAST = 4.5;

// ============================================
// 색상 유틸리티
// ============================================
function safeJson(value, fallback) {
  if (value == null) return fallback;
  if (typeof value === 'object') return value;
  try { return JSON.parse(value); } catch (e) { return fallback; }
}

function normalizeHex(hex) {
  if (typeof hex !== 'string') return null;
  const s = hex.trim();
  if (!s) return null;
  if (s[0] !== '#') return null;
  if (/^#([0-9A-Fa-f]{6})$/.test(s)) return s.toUpperCase();
  if (/^#([0-9A-Fa-f]{3})$/.test(s)) {
    return '#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3];
  }
  return null;
}

function hexToRgb(hex) {
  const h = normalizeHex(hex);
  if (!h) return null;
  return {
    r: parseInt(h.slice(1, 3), 16),
    g: parseInt(h.slice(3, 5), 16),
    b: parseInt(h.slice(5, 7), 16),
  };
}

function rgbToHex({ r, g, b }) {
  const clamp = (n) => Math.max(0, Math.min(255, Math.round(n)));
  const toHex = (n) => clamp(n).toString(16).padStart(2, '0');
  return '#' + toHex(r) + toHex(g) + toHex(b);
}

function relativeLuminance(rgb) {
  if (!rgb) return 0;
  const channel = (c) => {
    c = c / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  const { r, g, b } = rgb;
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrastRatio(a, b) {
  const rgbA = typeof a === 'string' ? hexToRgb(a) : a;
  const rgbB = typeof b === 'string' ? hexToRgb(b) : b;
  if (!rgbA || !rgbB) return 0;
  const l1 = relativeLuminance(rgbA);
  const l2 = relativeLuminance(rgbB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function chooseTextColor(bgHex) {
  const whiteRatio = contrastRatio(bgHex, WHITE);
  const blackRatio = contrastRatio(bgHex, BLACK);
  return whiteRatio >= blackRatio ? WHITE : BLACK;
}

function mixColor(hexA, hexB, weightA) {
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  if (!a || !b) return hexA;
  const w = Math.max(0, Math.min(1, weightA));
  return rgbToHex({
    r: a.r * w + b.r * (1 - w),
    g: a.g * w + b.g * (1 - w),
    b: a.b * w + b.b * (1 - w),
  });
}

function scaleLightness(hex, factor) {
  const rgb = hexToRgb(hex);
  if (!rgb) return hex;
  const scale = (c) => Math.max(0, Math.min(255, Math.round(c * factor)));
  return rgbToHex({ r: scale(rgb.r), g: scale(rgb.g), b: scale(rgb.b) });
}

function adjustTowardContrast(hex, targetHex, minContrast) {
  let current = hex;
  for (let i = 0; i < 20; i += 1) {
    if (contrastRatio(current, targetHex) >= minContrast) return current;
    const rgb = hexToRgb(current);
    const targetRgb = hexToRgb(targetHex);
    if (!rgb || !targetRgb) return current;
    const currentLum = relativeLuminance(rgb);
    const targetLum = relativeLuminance(targetRgb);
    // 대비를 키우려면 target 의 '반대쪽'으로 벌어져야 한다 — 이미 target 보다 밝으면 더 밝게,
    // 어두우면 더 어둡게(target 쪽으로 가면 대비가 줄어든다). 밝은 primary 를 흰 극으로 밀어
    // #ffffff 클램프로 hue 를 잃고 제네릭 회색으로 붕괴시키던 방향 역전 버그를 바로잡는다 —
    // 이제 밝은 색은 원본 hue 를 보존한 채 단조 다크닝으로 수렴한다.
    const needLighter = currentLum > targetLum;
    const factor = needLighter
      ? 1 + 0.12 * (i + 1)
      : 1 - 0.12 * (i + 1);
    current = scaleLightness(current, factor);
  }
  // 루프가 대비를 못 맞춘 stuck 케이스(예: 밝은 배경 위 옐로 — 배경보다 밝아질 수 없어
  // 계속 밝게만 시도하다 클램프에 갇힘)를 결정적으로 마감한다. 배경 반대극(흑/백)으로
  // 원본 hue 를 보존한 채 최소 비율만 섞어 임계를 넘긴다. 루프에서 이미 임계를 통과한
  // 기존 게이트(브랜드바/accent)는 여기 도달하지 않으므로 출력이 불변이다.
  if (contrastRatio(current, targetHex) < minContrast) {
    const targetRgb = hexToRgb(targetHex);
    const pole = targetRgb && relativeLuminance(targetRgb) > 0.5 ? BLACK : WHITE;
    for (let w = 0.1; w <= 1.0001; w += 0.1) {
      const candidate = mixColor(pole, hex, w);
      if (contrastRatio(candidate, targetHex) >= minContrast) return candidate;
    }
    return pole;
  }
  return current;
}

function lightenForBackground(hex) {
  const rgb = hexToRgb(hex);
  if (!rgb) return '#F8FAFC';
  const lum = relativeLuminance(rgb);
  if (lum > 0.85) return rgbToHex(rgb);
  return mixColor(WHITE, rgbToHex(rgb), 0.9);
}

function darkenColor(hex, steps = 1) {
  return scaleLightness(hex, Math.pow(0.85, steps));
}

// 팔레트(플랫 문자열 맵) deep-equal — 키 순서 무관. 백필 출력 비교(멱등 skip 판정)용.
//   양쪽 모두 deriveSafePalette 산출이라 값은 전부 문자열 → 얕은 키·값 비교로 충분하다.
function palettesEqual(a, b) {
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    if (a[k] !== b[k]) return false;
  }
  return true;
}

// ============================================
// 안전 팔레트 파생
// ============================================
function deriveSafePalette(colors) {
  const primary = normalizeHex(colors.primary && colors.primary.hex) || '#1A3A5C';
  const secondary = normalizeHex(colors.secondary && colors.secondary.hex);
  const secondary2 = normalizeHex(colors.secondary2 && colors.secondary2.hex);
  const accent = normalizeHex(colors.accent && colors.accent.hex) || secondary || primary;
  const background = normalizeHex(colors.background && colors.background.hex);

  // 브랜드바 배경: primary 를 기본으로 사용한다. 흰색 텍스트 대비가 부족한 '밝은 primary'는
  // 기존엔 adjustTowardContrast 가 흰색 극으로 진동하다 hue-무관 제네릭 회색(#292929 등)으로
  // 붕괴했다. 이제 가드 발화 시 입력 팔레트의 '자기 다크색'을 먼저 채택한다 — 명시 role
  // 배열을 순서대로(⚠Object.values 금지=키순서 비결정) 스캔 → 유효 hex → 흰 대비>=4.5 → 최저
  // luminance 채택(동률=role 순서로 결정적). 후보 0(all-light)이면 기존 폴백 보정을 유지한다.
  // ⚠가드 미발화(어두운 primary) 시 스캔 자체 금지 — 더 어두운 secondary 가 있어도 primary 보존.
  let brandBg = primary;
  if (contrastRatio(brandBg, WHITE) < MIN_CONTRAST) {
    const roleHexes = [
      colors.secondary && colors.secondary.hex,
      colors.secondary2 && colors.secondary2.hex,
      colors.accent && colors.accent.hex,
      colors.accent2 && colors.accent2.hex,
      colors.background && colors.background.hex,
    ];
    let darkCandidate = null;
    let darkLum = Infinity;
    for (const raw of roleHexes) {
      const hex = normalizeHex(raw); // 쓰레기값은 null → 무해 통과
      if (!hex) continue;
      if (contrastRatio(hex, WHITE) < MIN_CONTRAST) continue; // 흰 대비 부족 = 후보 아님
      const lum = relativeLuminance(hexToRgb(hex));
      if (lum < darkLum) { darkCandidate = hex; darkLum = lum; } // 최저 luminance·동률=role 순서
    }
    brandBg = darkCandidate || adjustTowardContrast(brandBg, WHITE, MIN_CONTRAST);
  }

  // 강조색: accent 를 기본으로, 흰색/검정색 텍스트 대비가 부족하면 보정
  let safeAccent = accent;
  const accentText = chooseTextColor(safeAccent);
  if (contrastRatio(safeAccent, accentText) < MIN_CONTRAST) {
    safeAccent = adjustTowardContrast(safeAccent, accentText, MIN_CONTRAST);
  }

  const qBg = background || lightenForBackground(primary);

  // 표지/질문 카드 제목(q-main)·서브(q-sub): 밝은 q-bg 위에서도 가독성(WCAG 4.5:1)을
  // 확보하도록 accent 와 동일한 게이트-후-adjustTowardContrast 패턴으로 보정한다.
  // 파스텔 primary(예: #F4C2C2 대비 1.5)·옐로 극단은 네이버 썸네일이 되는 표지 제목이
  // 사실상 안 보이던 블로커 → q-bg 대비 4.5 미만이면 q-bg 반대 방향으로 대비를 끌어올린다.
  let qMain = primary;
  if (contrastRatio(qMain, qBg) < MIN_CONTRAST) {
    qMain = adjustTowardContrast(qMain, qBg, MIN_CONTRAST);
  }

  let qSub = secondary ? darkenColor(secondary, 1) : darkenColor(primary, 1);
  if (contrastRatio(qSub, qBg) < MIN_CONTRAST) {
    qSub = adjustTowardContrast(qSub, qBg, MIN_CONTRAST);
  }

  // 보조색(--secondary): 브랜드 보조색을 원색 그대로 계약에 노출한다(데이터층 갭 수리).
  // 폴백 체인 보조색→강조색(accent)→주조색(primary): accent 변수가 이미 secondary||primary 를
  // 내장하므로 `secondary || accent` 가 곧 3단 폴백이다. 보조색은 흰 카드배경(#fff) 위 텍스트로도
  // 쓰이므로 흰 대비가 부족하면 accent 와 동형(게이트-후-adjustTowardContrast)으로 흰 배경 반대극
  // 방향의 hue 보존 안전값을 파생한다 — 신규 색수학 없이 기존 헬퍼만 재사용.
  let safeSecondary = secondary || accent;
  if (contrastRatio(safeSecondary, WHITE) < MIN_CONTRAST) {
    safeSecondary = adjustTowardContrast(safeSecondary, WHITE, MIN_CONTRAST);
  }

  // 발행 HTML 색상은 원본 visual.colors 역할을 그대로 드러내는 별도 토큰이다.
  // 기존 카드 토큰(--accent/--secondary/--body-text)은 공개 소비자가 있으므로 의미를 바꾸지 않는다.
  // 본문과 텍스트 강조는 흰 편집면에서 읽혀야 하므로 원본 hue를 보존해 WCAG 4.5까지 보정한다.
  let publishBodyText = primary;
  if (contrastRatio(publishBodyText, WHITE) < MIN_CONTRAST) {
    publishBodyText = adjustTowardContrast(publishBodyText, WHITE, MIN_CONTRAST);
  }
  let publishEmphasisText = secondary2 || safeSecondary || publishBodyText;
  if (contrastRatio(publishEmphasisText, WHITE) < MIN_CONTRAST) {
    publishEmphasisText = adjustTowardContrast(publishEmphasisText, WHITE, MIN_CONTRAST);
  }
  const publishAccentBg = safeAccent;
  const publishAccentFg = chooseTextColor(publishAccentBg);

  return {
    '--brand-bg': brandBg,
    '--accent': safeAccent,
    '--secondary': safeSecondary,
    '--red': DEFAULT_RED,
    '--green': DEFAULT_GREEN,
    '--q-bg': qBg,
    '--q-main': qMain,
    '--q-sub': qSub,
    '--title': DEFAULT_TEXT_DARK,
    '--subtitle': DEFAULT_TEXT_LIGHT,
    '--body-text': DEFAULT_TEXT_MID,
    '--card-bg': WHITE,
    '--card-radius': '0',
    '--publish-body-text': publishBodyText,
    '--publish-emphasis-text': publishEmphasisText,
    '--publish-accent-bg': publishAccentBg,
    '--publish-accent-fg': publishAccentFg,
  };
}


// File-input adapter: the engine consumes brand.json only.
function readJsonValue(value, fallback) {
  if (value == null) return fallback;
  if (typeof value === 'object') return value;
  try { return JSON.parse(value); } catch (error) { return fallback; }
}

function visualColors(brand = {}) {
  const visual = readJsonValue(brand.visual, null)
    || readJsonValue(brand.visual_guidelines, {});
  return (visual && visual.colors) || {};
}

function personaValue(brand = {}, key) {
  const persona = readJsonValue(brand.persona, null)
    || readJsonValue(brand.persona_json, {});
  return persona && persona[key] ? persona[key] : '';
}

const FILE_LOGO_PRIORITY = ['wordmark', 'combined', 'icon', 'monogram'];

function logoKind(logo = {}) {
  const explicit = logo.kind || logo.type;
  if (typeof explicit === 'string' && explicit.trim()) return explicit.trim().toLowerCase();
  const filename = typeof logo.path === 'string' ? path.basename(logo.path).toLowerCase() : '';
  return FILE_LOGO_PRIORITY.find((kind) => filename.includes(kind)) || 'other';
}

function selectedLogo(brand = {}) {
  const selected = brand.logo && brand.logo.selected;
  if (selected && typeof selected === 'object') return selected;
  const logos = readJsonValue(brand.selected_logos, []);
  if (!Array.isArray(logos) || logos.length === 0) return null;
  return FILE_LOGO_PRIORITY.map((kind) => logos.find((logo) => logoKind(logo) === kind))
    .find(Boolean) || logos[0];
}

// Reject symlinks in every existing component, including the output leaf.
function assertSafePath(filePath) {
  const absolute = path.resolve(filePath);
  let current = path.parse(absolute).root;
  for (const part of absolute.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    try {
      if (fs.lstatSync(current).isSymbolicLink()) throw new Error(`unsafe symlink path: ${current}`);
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return absolute;
}

function resolveLogoPath(brandDir, relativePath) {
  if (typeof relativePath !== 'string' || !relativePath || path.isAbsolute(relativePath)
      || relativePath.includes('\\') || relativePath.split('/').some(part => !part || part === '.' || part === '..')) {
    throw new TypeError('logo path must be a safe relative path without traversal');
  }
  if (!brandDir) throw new TypeError('logo source root+slug or projectDir is required');
  const local = relativePath.startsWith('logo/') ? `assets/${relativePath}` : relativePath;
  const filePath = assertSafePath(path.resolve(brandDir, local));
  if (!fs.statSync(filePath).isFile()) throw new Error('logo path must be a file');
  return filePath;
}

function logoConfig(brand, projectDir) {
  const selected = selectedLogo(brand);
  if (!selected) return null;
  const filePath = selected.path == null ? null : resolveLogoPath(projectDir, selected.path);
  const ext = selected.path ? path.extname(selected.path).toLowerCase() : '';
  const mime = ext === '.svg' || selected.svg != null ? 'image/svg+xml'
    : ext === '.png' ? 'image/png' : null;
  if (!mime) return null;
  let base64 = selected.base64 || '';
  if (!base64 && typeof selected.svg === 'string') base64 = Buffer.from(selected.svg, 'utf8').toString('base64');
  if (!base64 && filePath) {
    base64 = fs.readFileSync(filePath, 'base64');
  }
  if (!base64) return null;
  const kind = logoKind(selected);
  return { base64, mime, kind, replacesName: kind === 'wordmark' || kind === 'combined' };
}

function buildBrandConfig({ brand = {}, existingConfig = null, projectDir = null, root, slug } = {}) {
  const resolvedProjectDir = root && slug ? resolveBrandDir({ root, slug }) : projectDir ? resolveBrandDir({ projectDir }) : null;
  const palette = deriveSafePalette(visualColors(brand));
  const logo = logoConfig(brand, resolvedProjectDir);
  const legacyLogo = logo && logo.base64 ? logo.base64 : '';
  const brandCta = brand.cta && typeof brand.cta === 'object' ? brand.cta : { enabled: false };
  const brandRelated = brand.related_posts && typeof brand.related_posts === 'object'
    ? brand.related_posts : { enabled: false };
  const config = {
    cta: { ...brandCta },
    related_posts: { ...brandRelated },
    palette,
    logo,
    logoBase64: legacyLogo,
    text: brand.name || '',
    phone: personaValue(brand, 'phone'),
  };
  return config;
}

function resolveBrandDir({ root, slug, projectDir } = {}) {
  if (slug !== undefined && (typeof slug !== 'string' || !/^[a-z0-9][a-z0-9_-]*$/i.test(slug))) throw new TypeError('invalid brand slug');
  if (projectDir) return assertSafePath(projectDir);
  if (root && slug) return assertSafePath(path.resolve(root, slug));
  throw new TypeError('brand-config: root+slug 또는 projectDir가 필요합니다');
}

function readExistingConfig(projectDir) {
  try { return JSON.parse(fs.readFileSync(path.join(projectDir, 'brand-config.json'), 'utf8')); }
  catch (error) { return null; }
}

function writeBrandConfig(projectDir, config) {
  assertSafePath(path.join(projectDir, 'brand-config.json'));
  fs.mkdirSync(projectDir, { recursive: true });
  const filePath = path.join(projectDir, 'brand-config.json');
  fs.writeFileSync(filePath, JSON.stringify(config, null, 2) + '\n', 'utf8');
  return filePath;
}

function generateBrandConfig({ brand, root, slug, projectDir, existingConfig } = {}) {
  if (!brand || typeof brand !== 'object') return { success: false, error: 'brand가 필요합니다' };
  try {
    const dir = resolveBrandDir({ root, slug, projectDir });
    const previous = existingConfig === undefined ? readExistingConfig(dir) : existingConfig;
    const config = buildBrandConfig({ brand, existingConfig: previous, projectDir: dir, root, slug });
    return { success: true, path: writeBrandConfig(dir, config), config };
  } catch (error) {
    return { success: false, error: error.message };
  }
}

function hasPalette(brand) {
  const colors = visualColors(brand);
  return normalizeHex(colors.primary && colors.primary.hex) !== null;
}

module.exports = {
  assertSafePath, resolveBrandDir, resolveLogoPath,
  deriveSafePalette,
  buildBrandConfig,
  generateBrandConfig,
  hasPalette,
  readExistingConfig,
  writeBrandConfig,
  hexToRgb,
  rgbToHex,
  relativeLuminance,
  contrastRatio,
  chooseTextColor,
  palettesEqual,
  normalizeHex,
};
