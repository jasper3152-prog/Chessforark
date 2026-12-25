// web/modules/figures.ts — concatenation unit of the web bundle (see scripts/build-web.mjs).
// Modules share one scope in bundle order; this file is not loaded directly
// (ES modules would fail under file:// CORS), bundle.js is the artifact.
// chibi figure SVG, portrait art, parallax.
// ---------- original chibi mini figures (avatar style language) ----------
// Style: big head / small body, thick outline, soft cel shading. Tribunal =
// black-white uniform + small lantern; Seaborn = teal shell + glow organs.
// Same definition serves board pieces and enlarged file-page figures.
let figSeq = 0;
const ART_PATHS: Record<string, string> = {
  'tribunal-pawn': 'art/watchman.webp',
  'tribunal-knight': 'art/knight.webp',
  'tribunal-bishop': 'art/inquisitor.webp',
  'tribunal-rook': 'art/lighthouse-guard.webp',
  'tribunal-queen': 'art/irene.webp',
  'tribunal-king': 'art/grand-inquisitor.webp',
  'seaborn-pawn': 'art/larva.webp',
  'seaborn-knight': 'art/hunter.webp',
  'seaborn-bishop': 'art/priest.webp',
  'seaborn-rook': 'art/reef.webp',
  'seaborn-queen': 'art/tide-mother.webp',
  'seaborn-king': 'art/deep-heart.webp',
};
const ART_VIDEO = { idle: 'art/irene-idle.mp4', win: 'art/irene-win.mp4', poster: 'art/irene.webp' };
function svgEl(tag: string, attrs: Record<string, string>, parent?: unknown): any {
  const node = typeof document.createElementNS === 'function'
    ? document.createElementNS('http://www.w3.org/2000/svg', tag)
    : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (parent) (parent as HTMLElement).appendChild(node);
  return node;
}
type FigPainter = (tag: string, attrs: Record<string, string>, parent?: any) => any;
function figPainter(g: any): FigPainter {
  return (tag, attrs, parent) => svgEl(tag, attrs, parent || g);
}
function traitBadge(g: any, trait: string, side: Side): void {
  const s = figPainter(g);
  const bg = side === 'tribunal' ? '#F5F5F2' : '#0E323C';
  const fg = side === 'tribunal' ? '#1B1B1B' : '#9FD8DE';
  const badge = s('g', { class: 'fig-trait trait-' + trait });
  s('circle', { cx: '84', cy: '16', r: '9', fill: bg, stroke: '#111111', 'stroke-width': '2.4' }, badge);
  if (trait === 'swift') s('path', { d: 'M78 12 L84 16 L78 20 M84 12 L90 16 L84 20', fill: 'none', stroke: fg, 'stroke-width': '2.2', 'stroke-linecap': 'round' }, badge);
  else if (trait === 'keen') { s('path', { d: 'M77 16 Q84 10 91 16 Q84 22 77 16 Z', fill: 'none', stroke: fg, 'stroke-width': '2' }, badge); s('circle', { cx: '84', cy: '16', r: '2.2', fill: fg }, badge); }
  else if (trait === 'guardian') s('path', { d: 'M84 9 L90 12 L89 19 Q84 23 79 19 L78 12 Z', fill: 'none', stroke: fg, 'stroke-width': '2.2' }, badge);
  else s('polygon', { points: '84,9 90,16 84,23 78,16', fill: '#F2C14E', stroke: '#111111', 'stroke-width': '1.6' }, badge);
}
function buildFigure(side: Side, type: string, trait = 'brave', detail = false): any {
  const uid = 'fg' + (++figSeq);
  const svg = svgEl('svg', { viewBox: '0 0 100 100', class: 'fig' + (detail ? ' fig-detail' : ''), 'aria-hidden': 'true', 'data-figure': side + '-' + type, 'data-trait': trait });
  const defs = svgEl('defs', {}, svg);
  const grad = (id: string, stops: [string, string][], radial = false): void => {
    const gr = svgEl(radial ? 'radialGradient' : 'linearGradient',
      radial ? { id: uid + id, cx: '38%', cy: '30%', r: '80%' } : { id: uid + id, x1: '0', y1: '0', x2: '1', y2: '1' }, defs);
    for (const [off, col] of stops) svgEl('stop', { offset: off, 'stop-color': col }, gr);
  };
  grad('coat', [['0', '#4A4A46'], ['55%', '#2B2B2B'], ['100%', '#171717']]);
  grad('cloth', [['0', '#FFFFFF'], ['100%', '#CFCFC8']]);
  grad('skin', [['0', '#FFE7C9'], ['100%', '#E4B98F']], true);
  grad('sea', [['0', '#57B7C4'], ['55%', '#2E7F8F'], ['100%', '#164E5E']]);
  grad('shell', [['0', '#6E8B93'], ['100%', '#2C454D']]);
  grad('glow', [['0', '#FFF6D8'], ['55%', '#F2C14E'], ['100%', 'rgba(242,193,78,0)']], true);
  grad('core', [['0', '#EAFBFC'], ['55%', '#7FD4F2'], ['100%', '#1E6E7E']], true);
  // Ground shadow scales with the breathing body (CSS), base plate is shape-coded.
  svgEl('ellipse', { cx: '50', cy: '93', rx: '31', ry: '6.5', class: 'fig-shadow' }, svg);
  const s = figPainter(svg);
  if (side === 'tribunal') {
    s('polygon', { points: '22,83 78,83 87,91 78,99 22,99 13,91', fill: '#1B1B1B', stroke: '#F5F5F2', 'stroke-width': '2.6', 'stroke-linejoin': 'round' });
    s('polygon', { points: '27,86 73,86 79,91 73,96 27,96 21,91', fill: 'none', stroke: '#4A4A46', 'stroke-width': '1.4' });
    s('rect', { x: '41', y: '89', width: '18', height: '3.4', fill: '#F2C14E' });
    for (const x of [28, 72]) s('circle', { cx: String(x), cy: '91', r: '1.7', fill: '#B8B8B2' });
  } else {
    s('path', { d: 'M14 90 Q26 81 38 90 T62 90 T88 90 L84 98 Q50 104 18 98 Z', fill: '#0E323C', stroke: '#9FD8DE', 'stroke-width': '2.6', 'stroke-dasharray': '5 3', 'stroke-linejoin': 'round' });
    s('path', { d: 'M24 93 Q34 88 44 93 T66 93', fill: 'none', stroke: '#57B7C4', 'stroke-width': '1.6' });
    for (const x of [30, 50, 70]) s('circle', { cx: String(x), cy: '95', r: '1.6', fill: '#D9F4F1' });
  }
  const body = svgEl('g', { class: 'fig-body' }, svg);
  if (side === 'tribunal') buildTribunalFigure(body, type, uid, detail);
  else buildSeabornFigure(body, type, uid, detail);
  traitBadge(svg, trait, side);
  return svg;
}
function buildTribunalFigure(g: any, type: string, uid: string, detail: boolean): void {
  const s = figPainter(g);
  const queen = type === 'queen';
  const coat = 'url(#' + uid + 'coat)';
  const cloth = 'url(#' + uid + 'cloth)';
  const ink = '#141414';
  // Cape / cloak back layer (sways as its own layer).
  const cape = s('g', { class: 'fig-cape' });
  s('path', { d: queen || type === 'king'
    ? 'M34 50 Q22 72 26 90 L40 86 Q36 66 40 52 Z M66 50 Q78 72 74 90 L60 86 Q64 66 60 52 Z'
    : 'M36 52 Q28 72 31 88 L42 85 Q39 66 42 54 Z', fill: '#1F1F1F', stroke: ink, 'stroke-width': '2.4', 'stroke-linejoin': 'round' }, cape);
  // Boots + legs.
  s('path', { d: 'M40 82 L39 92 L47 92 L47 82 Z M53 82 L53 92 L61 92 L60 82 Z', fill: '#232323', stroke: ink, 'stroke-width': '2.2' });
  s('path', { d: 'M38 90 L48 90 L48 94 L36 94 Z M52 90 L62 90 L64 94 L52 94 Z', fill: '#111111', stroke: ink, 'stroke-width': '1.8' });
  // Coat: layered skirt, side shade, lapels, buttons, belt.
  s('path', { d: 'M33 88 L38 50 Q50 43 62 50 L67 88 Q58 92 50 88 Q42 92 33 88 Z', fill: coat, stroke: ink, 'stroke-width': '2.8', 'stroke-linejoin': 'round' });
  s('path', { d: 'M50 46 L62 50 L67 88 Q58 92 50 88 Z', fill: 'rgba(0,0,0,.28)' });
  s('path', { d: 'M42 48 L50 58 L58 48 L55 66 L45 66 Z', fill: cloth, stroke: ink, 'stroke-width': '2' });
  s('path', { d: 'M42 48 L50 58 L45 66 M58 48 L50 58 L55 66', fill: 'none', stroke: '#8A8A84', 'stroke-width': '1.4' });
  s('path', { d: 'M50 66 L50 87', stroke: queen ? '#F2C14E' : '#F5F5F2', 'stroke-width': '2.2' });
  for (const y of [70, 76, 82]) s('circle', { cx: '46.5', cy: String(y), r: '1.5', fill: '#F2C14E', stroke: ink, 'stroke-width': '.8' });
  s('rect', { x: '37', y: '66', width: '26', height: '5.5', fill: '#171717', stroke: ink, 'stroke-width': '1.8' });
  s('rect', { x: '46', y: '66.8', width: '8', height: '4', fill: 'none', stroke: '#F2C14E', 'stroke-width': '1.8' });
  s('path', { d: 'M38 84 Q50 88 62 84', fill: 'none', stroke: '#F2C14E', 'stroke-width': '1.6', 'stroke-dasharray': '3 2.4' });
  // Arms (sleeves + hands), weapon arm gets its own micro-motion layer.
  s('path', { d: 'M39 53 Q30 60 29 70 L36 73 Q38 63 43 57 Z', fill: coat, stroke: ink, 'stroke-width': '2.4' });
  s('circle', { cx: '31', cy: '72', r: '4', fill: 'url(#' + uid + 'skin)', stroke: ink, 'stroke-width': '2' });
  const armR = s('g', { class: 'fig-weapon' });
  s('path', { d: 'M61 53 Q70 60 71 70 L64 73 Q62 63 57 57 Z', fill: coat, stroke: ink, 'stroke-width': '2.4' }, armR);
  s('circle', { cx: '69', cy: '72', r: '4', fill: 'url(#' + uid + 'skin)', stroke: ink, 'stroke-width': '2' }, armR);
  // Head: big-head chibi, cel shade, ears, expressive face.
  s('circle', { cx: '35', cy: '39', r: '4.5', fill: 'url(#' + uid + 'skin)', stroke: ink, 'stroke-width': '2' });
  s('circle', { cx: '65', cy: '39', r: '4.5', fill: 'url(#' + uid + 'skin)', stroke: ink, 'stroke-width': '2' });
  s('ellipse', { cx: '50', cy: '37', rx: '17', ry: '16', fill: 'url(#' + uid + 'skin)', stroke: ink, 'stroke-width': '2.8' });
  s('path', { d: 'M58 23 Q68 32 64 46 Q60 52 54 53 Q62 40 58 23 Z', fill: 'rgba(190,130,80,.20)' });
  const brow = (d: string, cls: string): void => { s('path', { d, class: 'fig-brow ' + cls, fill: 'none', stroke: '#2B2B2B', 'stroke-width': '2.2', 'stroke-linecap': 'round' }); };
  brow('M40 34 Q44 32 47 34', 'fig-brow-l'); brow('M53 34 Q56 32 60 34', 'fig-brow-r');
  for (const cx of [44, 56]) {
    const eye = s('g', { class: 'fig-eye' });
    s('ellipse', { cx: String(cx), cy: '39', rx: '3.1', ry: '4', fill: '#FFFFFF', stroke: ink, 'stroke-width': '1.6' }, eye);
    s('circle', { cx: String(cx), cy: '39.6', r: '2.1', fill: queen ? '#3E6E5E' : '#2B2B2B' }, eye);
    s('circle', { cx: String(cx + 0.8), cy: '38.2', r: '.85', fill: '#FFFFFF' }, eye);
    s('circle', { cx: String(cx - 0.7), cy: '40.8', r: '.45', fill: 'rgba(255,255,255,.82)' }, eye);
    s('path', { d: 'M' + (cx - 3.4) + ' 36.4 Q' + cx + ' 34.4 ' + (cx + 3.4) + ' 36.4', fill: 'none', stroke: ink, 'stroke-width': '2', 'stroke-linecap': 'round' }, eye);
  }
  s('path', { d: 'M50 41 L49 45 Q50 46 51.4 45.4', fill: 'none', stroke: '#C98F5F', 'stroke-width': '1.5', 'stroke-linecap': 'round' });
  s('path', { d: 'M46 48.5 Q50 50.5 54 48.5', class: 'fig-mouth', fill: 'none', stroke: '#8A4B3A', 'stroke-width': '2', 'stroke-linecap': 'round' });
  s('path', { d: 'M45.5 48 Q50 53 54.5 48 Q50 50 45.5 48 Z', class: 'fig-mouth-happy', fill: '#8A4B3A', stroke: ink, 'stroke-width': '1.2' });
  s('ellipse', { cx: '39', cy: '46', rx: '3.6', ry: '2', fill: 'rgba(232,150,130,.45)' });
  s('ellipse', { cx: '61', cy: '46', rx: '3.6', ry: '2', fill: 'rgba(232,150,130,.45)' });
  const lantern = (x: number, y: number, big = false, parent?: any): void => {
    const lg = s('g', { class: 'fig-lantern' }, parent);
    const w = big ? 16 : 12; const h = big ? 20 : 15;
    s('circle', { cx: String(x), cy: String(y + h / 2), r: big ? '15' : '11', fill: 'url(#' + uid + 'glow)', class: 'fig-lamp-glow' }, lg);
    s('path', { d: 'M' + x + ' ' + (y - 9) + ' Q' + (x + 3) + ' ' + (y - 4) + ' ' + x + ' ' + y, fill: 'none', stroke: '#8A6414', 'stroke-width': '2.2' }, lg);
    s('circle', { cx: String(x), cy: String(y - 9), r: '2.4', fill: 'none', stroke: '#8A6414', 'stroke-width': '2' }, lg);
    s('path', { d: 'M' + (x - w / 2 - 2) + ' ' + y + ' L' + (x + w / 2 + 2) + ' ' + y + ' L' + (x + w / 2) + ' ' + (y + 4) + ' L' + (x - w / 2) + ' ' + (y + 4) + ' Z', fill: '#3A2C10', stroke: '#F2C14E', 'stroke-width': '2' }, lg);
    s('rect', { x: String(x - w / 2), y: String(y + 3), width: String(w), height: String(h - 5), fill: '#FFF3C4', stroke: '#8A6414', 'stroke-width': '2.4' }, lg);
    s('path', { d: 'M' + x + ' ' + (y + 3) + ' L' + x + ' ' + (y + h - 2) + ' M' + (x - w / 2) + ' ' + (y + h / 2) + ' L' + (x + w / 2) + ' ' + (y + h / 2), stroke: '#8A6414', 'stroke-width': '1.4' }, lg);
    s('path', { d: 'M' + x + ' ' + (y + 5) + ' Q' + (x + 3.4) + ' ' + (y + h / 2) + ' ' + x + ' ' + (y + h - 4) + ' Q' + (x - 3.4) + ' ' + (y + h / 2) + ' ' + x + ' ' + (y + 5) + ' Z', fill: '#F2C14E', class: 'fig-flame' }, lg);
    s('rect', { x: String(x - w / 2 - 1), y: String(y + h - 2), width: String(w + 2), height: '3.4', fill: '#3A2C10', stroke: '#F2C14E', 'stroke-width': '1.8' }, lg);
  };
  const rapier = (x1: number, y1: number, x2: number, y2: number): void => {
    const rg = s('g', { class: 'fig-blade' }, armR);
    s('path', { d: 'M' + x1 + ' ' + y1 + ' L' + x2 + ' ' + y2, stroke: '#EDEDE8', 'stroke-width': '3.6', 'stroke-linecap': 'round' }, rg);
    s('path', { d: 'M' + x1 + ' ' + y1 + ' L' + x2 + ' ' + y2, stroke: '#8A8A84', 'stroke-width': '1.2', 'stroke-linecap': 'round' }, rg);
    s('path', { d: 'M' + (x1 - 5) + ' ' + (y1 + 5) + ' Q' + x1 + ' ' + (y1 - 2) + ' ' + (x1 + 5) + ' ' + (y1 - 5), fill: 'none', stroke: '#F2C14E', 'stroke-width': '3' }, rg);
    s('path', { d: 'M' + x1 + ' ' + y1 + ' L' + (x1 - 5) + ' ' + (y1 + 7), stroke: '#2B2B2B', 'stroke-width': '4', 'stroke-linecap': 'round' }, rg);
    s('circle', { cx: String(x1 - 6), cy: String(y1 + 8), r: '2.4', fill: '#F2C14E', stroke: ink, 'stroke-width': '1.2' }, rg);
  };
  const shield = (x: number, big = false): void => {
    const w = big ? 24 : 18;
    s('path', { d: 'M' + x + ' 48 L' + (x + w) + ' 43 L' + (x + w) + ' 72 Q' + (x + w / 2) + ' 84 ' + x + ' 76 Z', fill: '#313131', stroke: '#F5F5F2', 'stroke-width': '2.6', 'stroke-linejoin': 'round' });
    s('path', { d: 'M' + (x + 4) + ' 52 L' + (x + w - 4) + ' 49 L' + (x + w - 4) + ' 70 Q' + (x + w / 2) + ' 78 ' + (x + 4) + ' 72 Z', fill: 'none', stroke: '#F2C14E', 'stroke-width': '1.8' });
    s('polygon', { points: (x + w / 2) + ',55 ' + (x + w / 2 + 4) + ',62 ' + (x + w / 2) + ',69 ' + (x + w / 2 - 4) + ',62', fill: '#F2C14E' });
  };
  const hair = s('g', { class: 'fig-hair' });
  if (type === 'pawn') {
    s('path', { d: 'M32 42 Q30 18 50 17 Q70 18 68 42 L61 36 Q62 27 50 26 Q38 27 39 36 Z', fill: '#3A3A38', stroke: ink, 'stroke-width': '2.6' }, hair);
    s('path', { d: 'M40 26 Q44 21 50 20 M56 21 Q61 24 62 30', fill: 'none', stroke: '#6E6E68', 'stroke-width': '1.8', 'stroke-linecap': 'round' }, hair);
    s('rect', { x: '34', y: '17', width: '32', height: '6', fill: '#232323', stroke: ink, 'stroke-width': '2' }, hair);
    lantern(24, 64); rapier(67, 66, 84, 46);
  } else if (type === 'knight') {
    s('path', { d: 'M33 40 Q33 17 50 16 Q67 17 67 40 L60 40 L60 30 L40 30 L40 40 Z', fill: '#55554F', stroke: ink, 'stroke-width': '2.6' }, hair);
    s('path', { d: 'M36 30 L64 30 M50 16 L50 30', stroke: '#2B2B2B', 'stroke-width': '1.8' }, hair);
    s('path', { d: 'M50 16 Q56 3 70 5 Q60 10 55 20 Z M52 15 Q62 6 72 10 Q61 13 56 21 Z', fill: '#F2C14E', stroke: '#8A6414', 'stroke-width': '1.6' }, hair);
    shield(13); rapier(68, 68, 88, 32);
  } else if (type === 'bishop') {
    s('path', { d: 'M36 36 L50 6 L64 36 Q50 29 36 36 Z', fill: cloth, stroke: ink, 'stroke-width': '2.6', 'stroke-linejoin': 'round' }, hair);
    s('path', { d: 'M50 12 L50 29 M43 20 L57 20', stroke: '#F2C14E', 'stroke-width': '3.2', 'stroke-linecap': 'round' }, hair);
    s('path', { d: 'M40 32 Q50 27 60 32', fill: 'none', stroke: '#8A6414', 'stroke-width': '1.8', 'stroke-dasharray': '3 2' }, hair);
    s('path', { d: 'M76 90 L76 42', stroke: '#8A6414', 'stroke-width': '4', 'stroke-linecap': 'round' });
    s('polygon', { points: '76,24 85,38 76,52 67,38', fill: 'rgba(242,193,78,.18)', stroke: '#F2C14E', 'stroke-width': '2.6' });
    s('circle', { cx: '76', cy: '38', r: '3.4', fill: '#FFE9A8', class: 'fig-glowdot' });
    lantern(23, 66);
  } else if (type === 'rook') {
    s('path', { d: 'M32 36 L32 18 L41 18 L41 25 L47 25 L47 18 L54 18 L54 25 L60 25 L60 18 L68 18 L68 36 Q50 29 32 36 Z', fill: '#7A7466', stroke: ink, 'stroke-width': '2.6', 'stroke-linejoin': 'round' }, hair);
    s('path', { d: 'M36 29 L64 29 M41 18 L41 29 M60 18 L60 29', stroke: '#4A463C', 'stroke-width': '1.6' }, hair);
    shield(10, true); lantern(80, 54, true);
  } else if (queen) {
    // Avatar likeness: silver long ponytail, black feather ornament, waist lantern.
    s('path', { d: 'M62 24 Q82 34 80 62 Q78 82 68 88 Q74 58 60 38 Z', fill: '#D8DCE2', stroke: ink, 'stroke-width': '2.6', 'stroke-linejoin': 'round' }, hair);
    s('path', { d: 'M66 34 Q76 48 73 72 M62 42 Q70 56 68 78', fill: 'none', stroke: '#9AA3AE', 'stroke-width': '1.8', 'stroke-linecap': 'round' }, hair);
    s('path', { d: 'M31 54 Q27 18 50 16 Q73 18 69 54 L61 54 Q64 32 50 30 Q36 32 39 54 Z', fill: '#E8ECF1', stroke: ink, 'stroke-width': '2.6' }, hair);
    s('path', { d: 'M38 30 Q44 21 52 20 M55 21 Q62 25 63 34', fill: 'none', stroke: '#AEB7C2', 'stroke-width': '2', 'stroke-linecap': 'round' }, hair);
    s('path', { d: 'M35 24 Q24 14 14 18 Q24 22 30 32 Z M37 28 Q27 24 19 29 Q29 31 34 37 Z', fill: '#1B1B1B', stroke: ink, 'stroke-width': '1.8' }, hair);
    s('polygon', { points: '50,9 55,17 50,25 45,17', fill: '#F2C14E', stroke: '#8A6414', 'stroke-width': '1.6' }, hair);
    lantern(30, 70, false); rapier(68, 64, 90, 30);
    const cannon = s('g', { class: 'fig-cannon', transform: 'rotate(-16 66 76)' }, armR);
    s('rect', { x: '56', y: '72', width: '22', height: '8', fill: '#4A4A46', stroke: ink, 'stroke-width': '2.2' }, cannon);
    s('rect', { x: '74', y: '71', width: '6', height: '10', fill: '#232323', stroke: ink, 'stroke-width': '2' }, cannon);
    s('path', { d: 'M62 72 L62 80 M69 72 L69 80', stroke: '#F2C14E', 'stroke-width': '2' }, cannon);
    s('path', { d: 'M60 80 L58 87 L64 87 L64 80 Z', fill: '#2B2B2B', stroke: ink, 'stroke-width': '1.8' }, cannon);
  } else {
    s('path', { d: 'M34 38 L41 10 L50 23 L59 10 L66 38 Q50 30 34 38 Z', fill: '#1B1B1B', stroke: '#F2C14E', 'stroke-width': '2.8', 'stroke-linejoin': 'round' }, hair);
    s('path', { d: 'M41 14 L46 27 M59 14 L54 27', stroke: '#4A4A46', 'stroke-width': '1.8' }, hair);
    s('circle', { cx: '50', cy: '19', r: '4', fill: '#F2C14E', stroke: '#8A6414', 'stroke-width': '1.6' }, hair);
    s('path', { d: 'M41 50 Q50 58 59 50 L56 62 Q50 66 44 62 Z', fill: '#D8D8D2', stroke: ink, 'stroke-width': '2' });
    lantern(22, 56, true);
    s('path', { d: 'M80 90 L80 38', stroke: '#8A6414', 'stroke-width': '4', 'stroke-linecap': 'round' });
    s('circle', { cx: '80', cy: '31', r: '8', fill: 'rgba(242,193,78,.16)', stroke: '#F2C14E', 'stroke-width': '2.8' });
    s('path', { d: 'M80 25 L80 37 M74 31 L86 31', stroke: '#F2C14E', 'stroke-width': '2.2' });
  }
  if (detail) {
    s('path', { d: 'M38 58 Q50 63 62 58 M39 78 Q50 82 61 78', fill: 'none', stroke: 'rgba(245,245,242,.35)', 'stroke-width': '1.3', 'stroke-dasharray': '2.5 2.5' });
  }
}
function buildSeabornFigure(g: any, type: string, uid: string, detail: boolean): void {
  const s = figPainter(g);
  const skin = 'url(#' + uid + 'sea)';
  const dark = '#164E5E'; const pale = '#9FD8DE'; const ink = '#0B303C';
  const tentacle = (x: number, flip: number, len = 1): void => {
    const tg = s('g', { class: 'fig-tentacle' });
    const tipX = x + 2 * flip; const tipY = 88 + 6 * len;
    s('path', { d: 'M' + x + ' 70 Q' + (x + 13 * flip) + ' 80 ' + (x + 7 * flip) + ' ' + (tipY - 4) + ' Q' + tipX + ' ' + (tipY + 3) + ' ' + (x - 7 * flip) + ' ' + (tipY - 5),
      fill: 'none', stroke: dark, 'stroke-width': '7', 'stroke-linecap': 'round' }, tg);
    s('path', { d: 'M' + x + ' 70 Q' + (x + 13 * flip) + ' 80 ' + (x + 7 * flip) + ' ' + (tipY - 4),
      fill: 'none', stroke: '#57B7C4', 'stroke-width': '2.4', 'stroke-linecap': 'round' }, tg);
    for (let i = 0; i < 3; i++) {
      s('circle', { cx: String(x + (8 - i * 3) * flip), cy: String(79 + i * 5), r: String(2 - i * 0.35), fill: '#D9F4F1', stroke: dark, 'stroke-width': '1' }, tg);
    }
  };
  const eyes = (y = 48, glow = '#EAFBFC'): void => {
    for (const cx of [43, 57]) {
      const eye = s('g', { class: 'fig-eye fig-eye-sea' });
      s('ellipse', { cx: String(cx), cy: String(y), rx: '4', ry: '5', fill: glow, stroke: ink, 'stroke-width': '1.8' }, eye);
      s('ellipse', { cx: String(cx), cy: String(y + .5), rx: '1.7', ry: '3', fill: '#0B303C' }, eye);
      s('circle', { cx: String(cx + 1.2), cy: String(y - 1.8), r: '.9', fill: '#FFFFFF' }, eye);
      s('circle', { cx: String(cx - 1), cy: String(y + 2.2), r: '.5', fill: 'rgba(255,255,255,.78)' }, eye);
      s('path', { d: 'M' + (cx - 4.6) + ' ' + (y - 5.6) + ' Q' + cx + ' ' + (y - 8) + ' ' + (cx + 4.6) + ' ' + (y - 5.6), class: 'fig-brow', fill: 'none', stroke: ink, 'stroke-width': '2.4', 'stroke-linecap': 'round' }, eye);
    }
  };
  const mouth = (y = 60): void => {
    s('path', { d: 'M43 ' + y + ' Q50 ' + (y + 4) + ' 57 ' + y + ' L54 ' + (y + 4) + ' L51 ' + y + ' L48 ' + (y + 4) + ' L45 ' + y + ' Z', fill: '#0B303C', stroke: ink, 'stroke-width': '1.4', 'stroke-linejoin': 'round' });
    s('path', { d: 'M45 ' + y + ' L47 ' + (y + 3) + ' L49 ' + y + ' M52 ' + y + ' L54 ' + (y + 3) + ' L56 ' + y, fill: '#EAFBFC' });
  };
  const scales = (rows: number[]): void => {
    for (const y of rows) {
      s('path', { d: 'M36 ' + y + ' Q43 ' + (y + 5) + ' 50 ' + y + ' Q57 ' + (y + 5) + ' 64 ' + y, fill: 'none', stroke: 'rgba(217,244,241,.55)', 'stroke-width': '1.7' });
      s('path', { d: 'M40 ' + (y + 4) + ' Q50 ' + (y + 9) + ' 60 ' + (y + 4), fill: 'none', stroke: 'rgba(11,48,60,.45)', 'stroke-width': '1.5' });
    }
  };
  const glowDots = (pts: [number, number][]): void => {
    for (const [x, y] of pts) s('circle', { cx: String(x), cy: String(y), r: '2', fill: '#BFF3F5', class: 'fig-glowdot' });
  };
  const fin = (d: string, ribs: string): void => {
    const fg = s('g', { class: 'fig-fin' });
    s('path', { d, fill: 'rgba(87,183,196,.72)', stroke: dark, 'stroke-width': '2.4', 'stroke-linejoin': 'round' }, fg);
    s('path', { d: ribs, fill: 'none', stroke: 'rgba(217,244,241,.75)', 'stroke-width': '1.5' }, fg);
  };
  if (type === 'pawn') {
    s('path', { d: 'M31 86 Q26 44 50 40 Q74 44 69 86 Q50 93 31 86 Z', fill: skin, stroke: ink, 'stroke-width': '2.8', 'stroke-linejoin': 'round' });
    s('path', { d: 'M50 40 Q58 44 62 58 Q60 76 52 88 Q64 82 68 70 Q70 48 50 40 Z', fill: 'rgba(11,48,60,.25)' });
    fin('M50 42 Q44 24 30 20 Q42 30 44 42 Z', 'M47 40 Q40 30 34 25');
    fin('M52 42 Q58 24 70 22 Q60 31 58 42 Z', 'M55 40 Q62 31 67 27');
    eyes(56); mouth(66); scales([72, 79]); glowDots([[36, 64], [64, 64], [50, 84]]);
    tentacle(34, -1); tentacle(66, 1);
  } else if (type === 'knight') {
    fin('M48 46 Q36 14 16 10 Q34 28 38 48 Z', 'M44 42 Q32 26 22 17 M46 45 Q36 32 28 24');
    fin('M52 46 Q64 14 84 10 Q66 28 62 48 Z', 'M56 42 Q68 26 78 17 M54 45 Q64 32 72 24');
    s('path', { d: 'M33 87 Q29 48 50 42 Q71 48 67 87 Q50 93 33 87 Z', fill: dark, stroke: ink, 'stroke-width': '2.8', 'stroke-linejoin': 'round' });
    s('path', { d: 'M38 58 Q50 50 62 58 L59 82 Q50 87 41 82 Z', fill: skin, opacity: '.75' });
    eyes(56); mouth(66); scales([72]);
    const claw = s('g', { class: 'fig-weapon' });
    s('path', { d: 'M65 62 Q78 56 88 46 M66 70 Q80 68 90 62', fill: 'none', stroke: pale, 'stroke-width': '5', 'stroke-linecap': 'round' }, claw);
    s('path', { d: 'M88 46 L92 40 M90 62 L95 58', stroke: '#EAFBFC', 'stroke-width': '3.4', 'stroke-linecap': 'round' }, claw);
    glowDots([[38, 76], [62, 78]]); tentacle(34, -1);
  } else if (type === 'bishop') {
    s('path', { d: 'M31 87 Q28 38 50 31 Q72 38 69 87 Q50 93 31 87 Z', fill: dark, stroke: ink, 'stroke-width': '2.8', 'stroke-linejoin': 'round' });
    s('path', { d: 'M34 46 Q50 24 66 46 Q59 35 50 37 Q41 35 34 46 Z', fill: '#0E323C', stroke: pale, 'stroke-width': '1.8' });
    s('path', { d: 'M40 38 Q50 30 60 38', fill: 'none', stroke: pale, 'stroke-width': '1.6', 'stroke-dasharray': '3 2.4' });
    eyes(52, '#BFF3F5'); mouth(62); scales([70, 78]);
    s('path', { d: 'M78 90 L78 42', stroke: pale, 'stroke-width': '3.6', 'stroke-linecap': 'round' });
    s('circle', { cx: '78', cy: '35', r: '7.5', fill: 'rgba(127,212,242,.22)', stroke: pale, 'stroke-width': '2.6' });
    s('circle', { cx: '78', cy: '35', r: '3', fill: '#EAFBFC', class: 'fig-glowdot' });
    tentacle(40, -1); tentacle(50, 1, .8); tentacle(60, -1);
  } else if (type === 'rook') {
    s('path', { d: 'M24 89 L29 50 L41 35 L61 35 L73 52 L77 89 Q50 95 24 89 Z', fill: 'url(#' + uid + 'shell)', stroke: ink, 'stroke-width': '2.8', 'stroke-linejoin': 'round' });
    s('path', { d: 'M30 58 Q50 47 72 58 M32 72 Q50 62 70 72 M36 84 Q50 77 66 84', fill: 'none', stroke: pale, 'stroke-width': '2.4' });
    s('path', { d: 'M41 35 L45 20 L55 20 L60 35 Z', fill: skin, stroke: ink, 'stroke-width': '2.4', 'stroke-linejoin': 'round' });
    s('path', { d: 'M45 27 L56 27 M50 20 L50 35', stroke: dark, 'stroke-width': '1.6' });
    for (const [x, y, r] of [[34, 64, 3], [66, 64, 2.4], [58, 80, 2.8], [40, 80, 2]] as [number, number, number][]) {
      s('circle', { cx: String(x), cy: String(y), r: String(r), fill: '#D9F4F1', stroke: ink, 'stroke-width': '1.2' });
      s('circle', { cx: String(x), cy: String(y), r: String(r * .42), fill: dark });
    }
    eyes(47); mouth(56); glowDots([[50, 66]]);
    tentacle(29, -1); tentacle(71, 1);
  } else if (type === 'queen') {
    fin('M36 44 Q26 14 8 8 Q28 24 38 42 Z', 'M34 40 Q24 24 14 15');
    fin('M64 44 Q74 14 92 8 Q72 24 62 42 Z', 'M66 40 Q76 24 86 15');
    fin('M50 40 Q50 12 38 4 Q56 10 57 36 Z', 'M50 34 Q48 20 43 11');
    s('path', { d: 'M31 87 Q27 44 50 38 Q73 44 69 87 Q50 93 31 87 Z', fill: skin, stroke: ink, 'stroke-width': '2.8', 'stroke-linejoin': 'round' });
    s('path', { d: 'M58 42 Q68 52 64 74 Q60 84 52 88 Q64 72 58 42 Z', fill: 'rgba(11,48,60,.24)' });
    eyes(54); mouth(64);
    for (const [x, y, r] of [[42, 76, 6], [52, 79, 7], [60, 74, 5], [47, 85, 5]] as [number, number, number][]) {
      s('ellipse', { cx: String(x), cy: String(y), rx: String(r), ry: String(r + 2), fill: '#D9F4F1', stroke: dark, 'stroke-width': '1.8' });
      s('circle', { cx: String(x - 1.5), cy: String(y - 2), r: '1.6', fill: '#FFFFFF' });
    }
    glowDots([[35, 62], [65, 62], [50, 44]]);
    tentacle(32, -1); tentacle(68, 1);
  } else {
    fin('M38 42 Q30 16 16 12 Q34 26 42 40 Z', 'M37 38 Q28 25 21 18');
    fin('M62 42 Q70 16 84 12 Q66 26 58 40 Z', 'M63 38 Q72 25 79 18');
    s('path', { d: 'M26 89 Q20 42 50 35 Q80 42 74 89 Q50 95 26 89 Z', fill: dark, stroke: ink, 'stroke-width': '2.8', 'stroke-linejoin': 'round' });
    s('path', { d: 'M29 53 Q50 40 71 53 M31 70 Q50 58 69 70 M36 83 Q50 75 64 83', fill: 'none', stroke: '#57B7C4', 'stroke-width': '2.6' });
    s('circle', { cx: '50', cy: '60', r: '16', fill: 'none', stroke: 'rgba(159,216,222,.65)', 'stroke-width': '2', 'stroke-dasharray': '4 3', class: 'fig-core-ring' });
    s('circle', { cx: '50', cy: '60', r: '12.5', fill: 'url(#' + uid + 'core)', stroke: '#EAFBFC', 'stroke-width': '2.6', class: 'fig-core' });
    s('ellipse', { cx: '50', cy: '60', rx: '4.6', ry: '7', fill: '#0E323C' });
    s('circle', { cx: '46', cy: '53', r: '2.6', fill: '#FFFFFF' });
    s('path', { d: 'M38 48 Q44 54 42 60 M62 48 Q56 54 58 60 M42 72 Q47 67 50 68 Q53 67 58 72', fill: 'none', stroke: '#BFF3F5', 'stroke-width': '1.7' });
    glowDots([[33, 62], [67, 62], [50, 40]]);
    tentacle(29, -1); tentacle(71, 1);
  }
  if (detail) scales([86]);
}

// ---------- character art (webp portraits + Irene video, graceful fallback) ----------
function artFigure(side: Side, type: string, trait = 'brave', cls = 'art-figure'): any {
  const wrap = document.createElement('span');
  wrap.className = cls + ' art-' + side + '-' + type;
  const fallback = document.createElement('span');
  fallback.className = 'art-fallback';
  fallback.appendChild(buildFigure(side, type, trait, true));
  wrap.appendChild(fallback);
  const img = document.createElement('img');
  img.className = 'art-img';
  img.setAttribute('src', './' + ART_PATHS[side + '-' + type]);
  img.setAttribute('alt', '');
  img.setAttribute('loading', 'lazy');
  img.setAttribute('decoding', 'async');
  img.addEventListener('load', () => { wrap.classList.add('art-loaded'); });
  img.addEventListener('error', () => { wrap.classList.add('art-missing'); img.remove?.(); });
  wrap.appendChild(img);
  return wrap;
}
function ireneVideo(cls: string, kind: 'idle' | 'win' = 'idle'): any {
  const wrap = document.createElement('span');
  wrap.className = cls + ' irene-video-wrap';
  const fallback = document.createElement('span');
  fallback.className = 'art-fallback';
  fallback.appendChild(buildFigure('tribunal', 'queen', 'brave', true));
  wrap.appendChild(fallback);
  const img = document.createElement('img');
  img.className = 'art-img irene-poster';
  img.setAttribute('src', './' + ART_VIDEO.poster);
  img.setAttribute('alt', '艾麗妮');
  img.setAttribute('loading', 'lazy');
  img.setAttribute('decoding', 'async');
  img.addEventListener('load', () => { wrap.classList.add('art-loaded'); });
  img.addEventListener('error', () => { wrap.classList.add('art-missing'); });
  wrap.appendChild(img);
  const video = document.createElement('video') as any;
  video.className = 'irene-video';
  video.setAttribute('src', './' + ART_VIDEO[kind]);
  video.setAttribute('poster', './' + ART_VIDEO.poster);
  video.setAttribute('muted', '');
  video.setAttribute('loop', '');
  video.setAttribute('playsinline', '');
  video.setAttribute('preload', 'metadata');
  video.muted = true; video.loop = true; video.playsInline = true;
  video.addEventListener('canplay', () => {
    wrap.classList.add('video-ready');
    if (settings.anim && !settings.reduced && typeof video.play === 'function') {
      const p = video.play(); if (p && typeof p.catch === 'function') p.catch(() => { /* poster stays */ });
    }
  });
  video.addEventListener('error', () => { wrap.classList.add('video-missing'); });
  wrap.appendChild(video);
  return wrap;
}


let selectedArtKey = '';
function renderSelectedArt(): void {
  const host = el('selected-art');
  if (!host) return;
  const piece = selected ? getPiece(state, selected) : null;
  const key = piece ? piece.side + '-' + piece.type + '-' + piece.trait : 'opening-irene';
  if (key === selectedArtKey && host.children.length) return;
  selectedArtKey = key;
  host.innerHTML = '';
  const scene = document.createElement('div');
  scene.className = 'selected-art-scene depth-scene' + (piece ? ' has-piece' : ' opening');
  if (!piece) scene.appendChild(ireneVideo('selected-video', 'idle'));
  else if (piece.side === 'tribunal' && piece.type === 'queen') scene.appendChild(ireneVideo('selected-video', 'idle'));
  else scene.appendChild(artFigure(piece.side, piece.type, piece.trait, 'art-figure selected-figure'));
  const caption = document.createElement('div');
  caption.className = 'selected-art-caption';
  caption.textContent = piece
    ? sideLabel(piece.side) + PIECE_NAMES[piece.side][piece.type] + '｜' + TRAIT_NAMES[piece.trait]
    : '艾麗妮待命｜選一顆棋子，立繪會滑入';
  scene.appendChild(caption);
  host.appendChild(scene);
}
// Whole-game 2.5D parallax: pointer / device tilt / slow auto drift.
// Only CSS variables move; layers use transform/opacity. Off with ambience,
// animation toggle, reduced motion, or weak hardware.
let parallaxStarted = false;
function startParallax(): void {
  if (parallaxStarted || typeof window.addEventListener !== 'function') return;
  parallaxStarted = true;
  let tx = 0; let ty = 0; let cx = 0; let cy = 0; let raf = 0;
  const apply = (): void => {
    raf = 0;
    if (!settings.ambience || !settings.anim || settings.reduced) {
      document.body.style.setProperty('--px', '0');
      document.body.style.setProperty('--py', '0');
      return;
    }
    cx += (tx - cx) * 0.06; cy += (ty - cy) * 0.06;
    document.body.style.setProperty('--px', cx.toFixed(3));
    document.body.style.setProperty('--py', cy.toFixed(3));
    if (Math.abs(tx - cx) > 0.002 || Math.abs(ty - cy) > 0.002) raf = window.requestAnimationFrame(apply);
  };
  const kick = (): void => { if (!raf && typeof window.requestAnimationFrame === 'function') raf = window.requestAnimationFrame(apply); };
  window.addEventListener('pointermove', (e: PointerEvent) => {
    tx = ((e.clientX / Math.max(1, window.innerWidth)) - 0.5) * 2;
    ty = ((e.clientY / Math.max(1, window.innerHeight)) - 0.5) * 2;
    kick();
  }, { passive: true });
  window.addEventListener('deviceorientation', (e: DeviceOrientationEvent) => {
    if (e.gamma === null || e.beta === null) return;
    tx = Math.max(-1, Math.min(1, e.gamma / 28));
    ty = Math.max(-1, Math.min(1, (e.beta - 42) / 32));
    kick();
  }, { passive: true });
  // Slow auto drift so the scene lives even without input (touch devices).
  if (typeof window.setInterval === 'function') {
    window.setInterval(() => {
      if (document.hidden || !settings.ambience || !settings.anim || settings.reduced) return;
      const t = Date.now() / 9000;
      tx = Math.sin(t) * 0.35; ty = Math.cos(t * 0.8) * 0.22;
      kick();
    }, 2400);
  }
  kick();
}
function syncArtVideos(): void {
  const videos = typeof document.querySelectorAll === 'function' ? document.querySelectorAll('video.irene-video, video.hero-video') : [];
  videos.forEach((video: any) => {
    try {
      const want = settings.anim && !settings.reduced ? 'play' : 'pause';
      if (video.dataset.artState === want) return;
      video.dataset.artState = want;
      if (want === 'play') { const p = video.play?.(); if (p?.catch) p.catch(() => { video.dataset.artState = ''; }); }
      else video.pause?.();
    } catch { /* poster fallback remains */ }
  });
}
