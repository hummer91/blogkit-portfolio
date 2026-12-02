/**
 * 블로그 디자인 에셋 자동 생성 모듈
 * 브랜드 컬러 + 선택 로고 반영
 *
 * 브랜드 프로필의 visual_guidelines(컬러), selected_logos, persona_json을
 * 참조하여 네이버 블로그용 디자인 에셋을 SVG로 생성하고 PNG로 렌더링.
 *
 * 생성 에셋:
 * - header-banner-01~03.png (966×260px) — 블로그 헤더 배너
 * - profile-icon.png (161×161px) — 블로그 프로필 이미지
 * - og-general.png (1200×630px) — 범용 OG 이미지
 * - og-category-01~02.png (1200×630px) — 카테고리별 OG 이미지
 */

const fs = require('fs');
const path = require('path');
const { assertSafePath, resolveBrandDir, resolveLogoPath } = require('./brand-config');
let sharp;
try { sharp = require('sharp'); } catch (error) { sharp = null; }

function hasKorean(str) { return /[가-힯ᄀ-ᇿ㄰-㆏]/.test(str || ''); }
function extractColors(visualGuidelines = {}) {
  const colors = visualGuidelines.colors || {};
  return {
    primary: colors.primary && colors.primary.hex || '#1B2A4A',
    secondary: colors.secondary && colors.secondary.hex || '#6B7B8D',
    accent: colors.accent && colors.accent.hex || '#3D7BCC',
    bg: colors.background && colors.background.hex || '#F8F9FA',
  };
}
function getInitials(name) {
  const eng = String(name || '').replace(/[^\\x20-\\x7E]/g, ' ').trim();
  if (!eng) return '';
  const words = eng.split(/\\s+/).filter(Boolean);
  return (words.length >= 2 ? words[0][0] + words[1][0] : words[0].slice(0, 2)).toUpperCase();
}

// ─── XML 이스케이프 ─────────────────────────────────────
function esc(str) {
  return (str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// ─── 컬러 유틸리티 ──────────────────────────────────────
function hexToRgba(hex, alpha) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}

function darkenHex(hex, amount) {
  let r = parseInt(hex.slice(1, 3), 16);
  let g = parseInt(hex.slice(3, 5), 16);
  let b = parseInt(hex.slice(5, 7), 16);
  r = Math.max(0, Math.round(r * (1 - amount)));
  g = Math.max(0, Math.round(g * (1 - amount)));
  b = Math.max(0, Math.round(b * (1 - amount)));
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

function lightenHex(hex, amount) {
  let r = parseInt(hex.slice(1, 3), 16);
  let g = parseInt(hex.slice(3, 5), 16);
  let b = parseInt(hex.slice(5, 7), 16);
  r = Math.min(255, r + Math.round((255 - r) * amount));
  g = Math.min(255, g + Math.round((255 - g) * amount));
  b = Math.min(255, b + Math.round((255 - b) * amount));
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

function isLightColor(hex) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return (r * 299 + g * 587 + b * 114) / 1000 > 128;
}

// ═══════════════════════════════════════════════════════════
// 로고 SVG 삽입 헬퍼
// ═══════════════════════════════════════════════════════════

/**
 * 선택된 로고 SVG를 읽어서 <svg> 내 group으로 변환
 * @param {string} logoPath - 로고 SVG 파일 절대경로
 * @param {Object} opts - { x, y, width, height }
 * @returns {string} SVG 마크업 또는 빈 문자열
 */
function embedLogoSvg(logoPath, { x, y, width, height }) {
  if (!logoPath || !fs.existsSync(logoPath)) return '';
  const ext = path.extname(logoPath).toLowerCase();
  if (ext === '.png') {
    const base64 = fs.readFileSync(logoPath, 'base64');
    return `<image x="${x}" y="${y}" width="${width}" height="${height}" preserveAspectRatio="xMidYMid meet" href="data:image/png;base64,${base64}"/>`;
  }
  if (ext !== '.svg') return '';

  try {
    let svgContent = fs.readFileSync(logoPath, 'utf8');
    // viewBox 추출
    const vbMatch = svgContent.match(/viewBox="([^"]+)"/);
    const viewBox = vbMatch ? vbMatch[1] : `0 0 ${width} ${height}`;

    // 내부 요소만 추출 (<svg> 태그 제거)
    const innerMatch = svgContent.match(/<svg[^>]*>([\s\S]*)<\/svg>/i);
    const inner = innerMatch ? innerMatch[1] : '';

    return `<svg x="${x}" y="${y}" width="${width}" height="${height}" viewBox="${viewBox}">${inner}</svg>`;
  } catch (e) {
    return '';
  }
}


// ═══════════════════════════════════════════════════════════
// 헤더 배너 생성 (966×260px)
// ═══════════════════════════════════════════════════════════

/**
 * 배너 01: 미니멀 타이포 + 악센트 라인
 */
function generateBanner01({ brandName, koreanName, tagline, c, logoSvgPath }) {
  const textColor = isLightColor(c.primary) ? '#1B2A4A' : '#FFFFFF';
  const subColor = isLightColor(c.primary) ? hexToRgba('#1B2A4A', 0.6) : hexToRgba('#FFFFFF', 0.7);
  const engName = brandName.replace(/[^\x20-\x7E]/g, '').trim().toUpperCase() || koreanName;
  const displayKor = hasKorean(koreanName) ? koreanName : '';

  const logoEmbed = embedLogoSvg(logoSvgPath, { x: 60, y: 60, width: 140, height: 140 });
  const textX = logoEmbed ? 220 : 60;

  return {
    filename: 'header-banner-01.png',
    label: '미니멀 타이포 + 로고',
    width: 966,
    height: 260,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 966 260" width="966" height="260">
  <rect width="966" height="260" fill="${c.primary}"/>
  <rect x="${textX}" y="70" width="40" height="3" rx="1.5" fill="${c.accent}"/>
  ${logoEmbed}
  <text x="${textX}" y="116" font-family="Inter, Pretendard, -apple-system, sans-serif" font-weight="700" font-size="36" fill="${textColor}" letter-spacing="0.18em">${esc(engName)}</text>
  <line x1="${textX}" y1="132" x2="${966 - 60}" y2="132" stroke="${subColor}" stroke-width="0.5"/>
  ${displayKor ? `<text x="${textX}" y="160" font-family="Pretendard, Apple SD Gothic Neo, Noto Sans KR, sans-serif" font-weight="400" font-size="15" fill="${subColor}" letter-spacing="0.12em">${esc(displayKor)}</text>` : ''}
  ${tagline ? `<text x="${966 - 60}" y="160" font-family="Inter, Pretendard, sans-serif" font-weight="300" font-size="11" fill="${subColor}" text-anchor="end" letter-spacing="0.25em">${esc(tagline.toUpperCase())}</text>` : ''}
  <rect x="${textX}" y="220" width="80" height="2" rx="1" fill="${c.accent}" opacity="0.5"/>
</svg>`
  };
}

/**
 * 배너 02: 중앙 정렬 + 그라디언트 오버레이
 */
function generateBanner02({ brandName, koreanName, tagline, c, logoSvgPath }) {
  const engName = brandName.replace(/[^\x20-\x7E]/g, '').trim().toUpperCase() || koreanName;
  const darkerPrimary = darkenHex(c.primary, 0.3);
  const displayKor = hasKorean(koreanName) ? koreanName : '';

  const logoEmbed = embedLogoSvg(logoSvgPath, { x: 411, y: 30, width: 144, height: 60 });
  const titleY = logoEmbed ? 130 : 115;

  return {
    filename: 'header-banner-02.png',
    label: '중앙 정렬 그라디언트',
    width: 966,
    height: 260,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 966 260" width="966" height="260">
  <defs>
    <linearGradient id="bg02" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${c.primary}"/>
      <stop offset="100%" stop-color="${darkerPrimary}"/>
    </linearGradient>
  </defs>
  <rect width="966" height="260" fill="url(#bg02)"/>
  ${logoEmbed}
  <text x="483" y="${titleY}" font-family="Inter, Pretendard, -apple-system, sans-serif" font-weight="800" font-size="32" fill="#FFFFFF" text-anchor="middle" letter-spacing="0.22em">${esc(engName)}</text>
  <rect x="383" y="${titleY + 14}" width="200" height="2" rx="1" fill="${c.accent}"/>
  ${displayKor ? `<text x="483" y="${titleY + 38}" font-family="Pretendard, Apple SD Gothic Neo, Noto Sans KR, sans-serif" font-weight="400" font-size="14" fill="${hexToRgba('#FFFFFF', 0.8)}" text-anchor="middle" letter-spacing="0.15em">${esc(displayKor)}</text>` : ''}
  ${tagline ? `<text x="483" y="${titleY + 62}" font-family="Pretendard, sans-serif" font-weight="300" font-size="12" fill="${hexToRgba('#FFFFFF', 0.6)}" text-anchor="middle" letter-spacing="0.2em">${esc(tagline)}</text>` : ''}
  <circle cx="60" cy="130" r="3" fill="${c.accent}" opacity="0.3"/>
  <circle cx="906" cy="130" r="3" fill="${c.accent}" opacity="0.3"/>
</svg>`
  };
}

/**
 * 배너 03: 와이드 자간 + 배경 악센트 바
 */
function generateBanner03({ brandName, koreanName, tagline, c, logoSvgPath }) {
  const engName = brandName.replace(/[^\x20-\x7E]/g, '').trim().toUpperCase() || koreanName;
  const lightBg = lightenHex(c.primary, 0.92);
  const displayKor = hasKorean(koreanName) ? koreanName : '';

  const logoEmbed = embedLogoSvg(logoSvgPath, { x: 826, y: 60, width: 100, height: 100 });

  return {
    filename: 'header-banner-03.png',
    label: '라이트 톤 와이드 자간',
    width: 966,
    height: 260,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 966 260" width="966" height="260">
  <rect width="966" height="260" fill="${lightBg}"/>
  <rect x="0" y="0" width="6" height="260" fill="${c.accent}"/>
  <rect x="0" y="254" width="966" height="6" fill="${c.primary}"/>
  ${logoEmbed}
  <text x="60" y="100" font-family="Inter, Pretendard, -apple-system, sans-serif" font-weight="700" font-size="38" fill="${c.primary}" letter-spacing="0.28em">${esc(engName)}</text>
  ${displayKor ? `<text x="60" y="136" font-family="Pretendard, Apple SD Gothic Neo, Noto Sans KR, sans-serif" font-weight="400" font-size="16" fill="${c.secondary}" letter-spacing="0.1em">${esc(displayKor)}</text>` : ''}
  ${tagline ? `<text x="60" y="170" font-family="Pretendard, sans-serif" font-weight="300" font-size="13" fill="${c.secondary}" letter-spacing="0.15em" opacity="0.7">${esc(tagline)}</text>` : ''}
  <line x1="60" y1="200" x2="300" y2="200" stroke="${c.accent}" stroke-width="1.5" opacity="0.6"/>
</svg>`
  };
}


// ═══════════════════════════════════════════════════════════
// 프로필 아이콘 생성 (161×161px)
// ═══════════════════════════════════════════════════════════

function generateProfileIcon({ brandName, c, logoSvgPath }) {
  // 로고가 있으면 로고 사용, 없으면 이니셜 기반
  const logoEmbed = embedLogoSvg(logoSvgPath, { x: 16, y: 16, width: 129, height: 129 });

  if (logoEmbed) {
    return {
      filename: 'profile-icon.png',
      label: '프로필 아이콘 (로고)',
      width: 161,
      height: 161,
      svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 161 161" width="161" height="161">
  <rect width="161" height="161" rx="80.5" fill="${c.primary}"/>
  <clipPath id="profileClip"><circle cx="80.5" cy="80.5" r="72"/></clipPath>
  <g clip-path="url(#profileClip)">${logoEmbed}</g>
</svg>`
    };
  }

  const initials = getInitials(brandName);
  return {
    filename: 'profile-icon.png',
    label: '프로필 아이콘 (이니셜)',
    width: 161,
    height: 161,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 161 161" width="161" height="161">
  <rect width="161" height="161" rx="80.5" fill="${c.primary}"/>
  <text x="80.5" y="92" font-family="Inter, Pretendard, sans-serif" font-weight="700" font-size="48" fill="#FFFFFF" text-anchor="middle" letter-spacing="0.08em">${esc(initials)}</text>
  <rect x="50" y="106" width="61" height="2.5" rx="1.25" fill="${c.accent}" opacity="0.7"/>
</svg>`
  };
}


// ═══════════════════════════════════════════════════════════
// OG 이미지 생성 (1200×630px)
// ═══════════════════════════════════════════════════════════

/**
 * OG 범용 — 브랜드명 + 슬로건 중앙 배치
 */
function generateOgGeneral({ brandName, koreanName, tagline, c, logoSvgPath }) {
  const engName = brandName.replace(/[^\x20-\x7E]/g, '').trim().toUpperCase() || koreanName;
  const darkerPrimary = darkenHex(c.primary, 0.2);
  const displayKor = hasKorean(koreanName) ? koreanName : '';

  const logoEmbed = embedLogoSvg(logoSvgPath, { x: 520, y: 120, width: 160, height: 70 });
  const titleY = logoEmbed ? 260 : 240;

  return {
    filename: 'og-general.png',
    label: '범용 OG 이미지',
    width: 1200,
    height: 630,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 630" width="1200" height="630">
  <defs>
    <linearGradient id="ogBg" x1="0" y1="0" x2="0.6" y2="1">
      <stop offset="0%" stop-color="${c.primary}"/>
      <stop offset="100%" stop-color="${darkerPrimary}"/>
    </linearGradient>
  </defs>
  <rect width="1200" height="630" fill="url(#ogBg)"/>
  <rect x="0" y="0" width="1200" height="6" fill="${c.accent}"/>
  ${logoEmbed}
  <text x="600" y="${titleY}" font-family="Inter, Pretendard, -apple-system, sans-serif" font-weight="800" font-size="48" fill="#FFFFFF" text-anchor="middle" letter-spacing="0.15em">${esc(engName)}</text>
  <rect x="450" y="${titleY + 20}" width="300" height="3" rx="1.5" fill="${c.accent}"/>
  ${displayKor ? `<text x="600" y="${titleY + 56}" font-family="Pretendard, Apple SD Gothic Neo, Noto Sans KR, sans-serif" font-weight="400" font-size="20" fill="${hexToRgba('#FFFFFF', 0.8)}" text-anchor="middle" letter-spacing="0.12em">${esc(displayKor)}</text>` : ''}
  ${tagline ? `<text x="600" y="${titleY + 90}" font-family="Pretendard, sans-serif" font-weight="300" font-size="16" fill="${hexToRgba('#FFFFFF', 0.6)}" text-anchor="middle" letter-spacing="0.2em">${esc(tagline)}</text>` : ''}
  <rect x="0" y="624" width="1200" height="6" fill="${c.accent}" opacity="0.5"/>
</svg>`
  };
}

/**
 * OG 카테고리 01 — 좌측 컬러 블록 + 제목 공간
 */
function generateOgCategory01({ brandName, koreanName, categoryName, c, logoSvgPath }) {
  const engName = brandName.replace(/[^\x20-\x7E]/g, '').trim().toUpperCase() || koreanName;
  const logoEmbed = embedLogoSvg(logoSvgPath, { x: 40, y: 36, width: 120, height: 50 });
  const catDisplay = categoryName || '카테고리';

  return {
    filename: 'og-category-01.png',
    label: `OG 카테고리 (${catDisplay})`,
    width: 1200,
    height: 630,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 630" width="1200" height="630">
  <rect width="1200" height="630" fill="#FFFFFF"/>
  <rect x="0" y="0" width="380" height="630" fill="${c.primary}"/>
  <rect x="380" y="0" width="4" height="630" fill="${c.accent}"/>
  ${logoEmbed}
  <text x="190" y="280" font-family="Inter, Pretendard, sans-serif" font-weight="300" font-size="13" fill="${hexToRgba('#FFFFFF', 0.6)}" text-anchor="middle" letter-spacing="0.4em">${esc(engName)}</text>
  <text x="190" y="340" font-family="Pretendard, Apple SD Gothic Neo, Noto Sans KR, sans-serif" font-weight="700" font-size="20" fill="#FFFFFF" text-anchor="middle" letter-spacing="0.08em">${esc(catDisplay)}</text>
  <rect x="130" y="360" width="120" height="2" rx="1" fill="${c.accent}" opacity="0.6"/>
  <text x="790" y="260" font-family="Pretendard, Apple SD Gothic Neo, Noto Sans KR, sans-serif" font-weight="700" font-size="32" fill="${c.primary}" text-anchor="middle" letter-spacing="0.04em">포스트 제목 입력</text>
  <text x="790" y="300" font-family="Pretendard, sans-serif" font-weight="300" font-size="16" fill="${c.secondary}" text-anchor="middle" letter-spacing="0.1em">서브타이틀 영역</text>
  <rect x="0" y="624" width="1200" height="6" fill="${c.accent}"/>
</svg>`
  };
}

/**
 * OG 카테고리 02 — 하단 컬러 밴드 + 상단 로고
 */
function generateOgCategory02({ brandName, koreanName, categoryName, c, logoSvgPath }) {
  const engName = brandName.replace(/[^\x20-\x7E]/g, '').trim().toUpperCase() || koreanName;
  const logoEmbed = embedLogoSvg(logoSvgPath, { x: 40, y: 24, width: 130, height: 50 });
  const catDisplay = categoryName || '카테고리';
  const lightBg = lightenHex(c.primary, 0.94);

  return {
    filename: 'og-category-02.png',
    label: `OG 카테고리 (${catDisplay})`,
    width: 1200,
    height: 630,
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 630" width="1200" height="630">
  <rect width="1200" height="630" fill="${lightBg}"/>
  <rect x="0" y="530" width="1200" height="100" fill="${c.primary}"/>
  <rect x="0" y="526" width="1200" height="4" fill="${c.accent}"/>
  ${logoEmbed}
  <text x="1160" y="50" font-family="Inter, Pretendard, sans-serif" font-weight="300" font-size="11" fill="${c.secondary}" text-anchor="end" letter-spacing="0.3em">${esc(engName)}</text>
  <text x="600" y="240" font-family="Pretendard, Apple SD Gothic Neo, Noto Sans KR, sans-serif" font-weight="700" font-size="36" fill="${c.primary}" text-anchor="middle" letter-spacing="0.04em">포스트 제목 입력</text>
  <text x="600" y="290" font-family="Pretendard, sans-serif" font-weight="300" font-size="18" fill="${c.secondary}" text-anchor="middle">서브타이틀 영역</text>
  <rect x="540" y="310" width="120" height="2" rx="1" fill="${c.accent}" opacity="0.5"/>
  <text x="600" y="580" font-family="Pretendard, Apple SD Gothic Neo, Noto Sans KR, sans-serif" font-weight="600" font-size="16" fill="#FFFFFF" text-anchor="middle" letter-spacing="0.2em">${esc(catDisplay)}</text>
</svg>`
  };
}


// ═══════════════════════════════════════════════════════════
// SVG → PNG 변환
// ═══════════════════════════════════════════════════════════

/**
 * SVG 문자열을 PNG 파일로 렌더링
 * @param {string} svgString
 * @param {string} outputPath
 * @param {number} width
 * @param {number} height
 * @param {number} [density=2] - 해상도 배율
 */
async function svgToPng(svgString, outputPath, width, height, density = 2, renderer = sharp) {
  if (typeof renderer !== 'function') throw new Error('blog-assets: sharp is required; install sharp or inject opts.sharp');
  const buf = Buffer.from(svgString, 'utf8');
  await renderer(buf, { density: 72 * density })
    .resize(width, height)
    .png()
    .toFile(outputPath);
}


// ═══════════════════════════════════════════════════════════
// 메인 생성 함수
// ═══════════════════════════════════════════════════════════

/**
 * 브랜드 데이터를 받아 블로그 디자인 에셋 일괄 생성
 *
 * @param {Object} opts
 * @param {Object} opts.brand - brand.json object
 * @param {Object} opts.persona - persona_json parsed
 * @param {Object} opts.visualGuidelines - visual_guidelines parsed
 * @param {string[]} opts.selectedLogos - 선택된 로고 파일명 배열
 * @param {string} opts.projectDir - 프로젝트 디렉토리 절대경로
 * @param {string[]} [opts.categories] - OG 이미지용 카테고리명 배열
 * @param {Function} [opts.onProgress] - 진행 콜백 (message)
 * @returns {Promise<Array<{filename, label, path}>>} 생성된 에셋 목록
 */
async function generateBlogAssets(opts = {}) {
  const { brand = {}, root, slug, projectDir, categories, onProgress, sharp: injectedSharp } = opts;
  const brandDir = resolveBrandDir({ root, slug, projectDir });
  const sourceDir = root && slug ? resolveBrandDir({ root, slug }) : brandDir;
  if (!brandDir) throw new TypeError('blog-assets: root+slug 또는 projectDir가 필요합니다');
  const persona = opts.persona || brand.persona || brand.persona_json || {};
  const visualGuidelines = opts.visualGuidelines || brand.visual || brand.visual_guidelines || {};
  const c = extractColors(visualGuidelines);
  const brandName = String(persona.brand_name || brand.name || '브랜드');
  const koreanName = hasKorean(brandName) ? brandName : String(persona.brand_name_ko || brand.name || brandName);
  const tagline = String(persona.mission || persona.tagline || persona.slogan || '');

  const selected = brand.logo && brand.logo.selected;
  const selectedLogos = Array.isArray(opts.selectedLogos) ? opts.selectedLogos : [];
  let logoSvgPath = '';
  if (selected && selected.path != null) {
    logoSvgPath = resolveLogoPath(sourceDir, selected.path);
    if (!['.svg', '.png'].includes(path.extname(logoSvgPath).toLowerCase())) throw new Error('selected logo path must be SVG or PNG for blog assets');
  } else if (selectedLogos.length) {
    logoSvgPath = resolveLogoPath(sourceDir, `logo/${selectedLogos[0]}`);
    if (!['.svg', '.png'].includes(path.extname(logoSvgPath).toLowerCase())) throw new Error('selected logo path must be SVG or PNG for blog assets');
  }

  const assetsDir = path.join(brandDir, 'assets', 'blog');
  assertSafePath(assetsDir);
  fs.mkdirSync(assetsDir, { recursive: true });
  const params = { brandName, koreanName, tagline, c, logoSvgPath };
  const progress = onProgress || (() => {});
  const cats = Array.isArray(categories) ? categories : [];
  const assets = [
    generateBanner01(params),
    generateBanner02(params),
    generateBanner03(params),
    generateProfileIcon(params),
    generateOgGeneral(params),
    generateOgCategory01({ ...params, categoryName: cats[0] || '인사이트' }),
    generateOgCategory02({ ...params, categoryName: cats[1] || '포트폴리오' }),
  ];

  const results = [];
  for (let i = 0; i < assets.length; i += 1) {
    const asset = assets[i];
    progress(`에셋 생성 중 (${i + 1}/${assets.length}): ${asset.label}`);
    const outPath = assertSafePath(path.join(assetsDir, asset.filename));
    try {
      await svgToPng(asset.svg, outPath, asset.width, asset.height, 2, injectedSharp || sharp);
      results.push({ filename: asset.filename, label: asset.label, path: outPath, width: asset.width, height: asset.height });
    } catch (error) {
      if (injectedSharp || sharp) throw error;
      throw new Error(`blog-assets: PNG 렌더러를 사용할 수 없습니다 — ${error.message}`);
    }
  }
  return results;
}

module.exports = {
  generateBlogAssets,
  generateBanner01,
  generateBanner02,
  generateBanner03,
  generateProfileIcon,
  generateOgGeneral,
  generateOgCategory01,
  generateOgCategory02,
  svgToPng,
  extractColors,
};
