// web/modules/figures.ts — concatenation unit of the web bundle (see scripts/build-web.mjs).
// Modules share one scope in bundle order; this file is not loaded directly
// (ES modules would fail under file:// CORS), bundle.js is the artifact.
// Chibi figure SVG (2.3-head, layered), portrait art, parallax.
// ---------- original chibi mini figures (avatar style language) ----------
// 2.2-2.5 head proportions on a 100x118 stage: oversized head, watery
// eyes with timed blink, cel-shaded gradients, layered hair / cape /
// sleeves / weapons (Tribunal) and fins / tentacles / glow organs
// (Seaborn). Every layer is transform/opacity animated with per-piece
// phase offsets; the same definition serves board pieces (122% of the
// cell, head above the tile), file-page figures and the sprite preview.
// Irene (tribunal queen) matches the avatar: silver long ponytail,
// black feather ornament, waist lantern, rapier + hand cannon.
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
  s('circle', { cx: '86', cy: '17', r: '10', fill: bg, stroke: '#111111', 'stroke-width': '2.4' }, badge);
  if (trait === 'swift') s('path', { d: 'M80 13 L86 17 L80 21 M86 13 L92 17 L86 21', fill: 'none', stroke: fg, 'stroke-width': '2.2', 'stroke-linecap': 'round' }, badge);
  else if (trait === 'keen') { s('path', { d: 'M79 17 Q86 11 93 17 Q86 23 79 17 Z', fill: 'none', stroke: fg, 'stroke-width': '2' }, badge); s('circle', { cx: '86', cy: '17', r: '2.2', fill: fg }, badge); }
  else if (trait === 'guardian') s('path', { d: 'M86 10 L92 13 L91 20 Q86 24 81 20 L80 13 Z', fill: 'none', stroke: fg, 'stroke-width': '2.2' }, badge);
  else s('polygon', { points: '86,10 92,17 86,24 80,17', fill: '#F2C14E', stroke: '#111111', 'stroke-width': '1.6' }, badge);
}
function buildFigure(side: Side, type: string, trait = 'brave', detail = false): any {
  const uid = 'fg' + (++figSeq);
  const svg = svgEl('svg', { viewBox: '0 0 100 118', class: 'fig' + (detail ? ' fig-detail' : ''), 'aria-hidden': 'true', 'data-figure': side + '-' + type, 'data-trait': trait });
  const defs = svgEl('defs', {}, svg);
  const grad = (id: string, stops: [string, string][], radial = false): void => {
    const gr = svgEl(radial ? 'radialGradient' : 'linearGradient',
      radial ? { id: uid + id, cx: '38%', cy: '30%', r: '82%' } : { id: uid + id, x1: '0', y1: '0', x2: '1', y2: '1' }, defs);
    for (const [off, col] of stops) svgEl('stop', { offset: off, 'stop-color': col }, gr);
  };
  grad('coat', [['0', '#55554F'], ['52%', '#2E2E2C'], ['100%', '#161616']]);
  grad('cloth', [['0', '#FFFFFF'], ['70%', '#EDEDE6'], ['100%', '#C9C9C0']]);
  grad('skin', [['0', '#FFF0DA'], ['62%', '#FFE0BC'], ['100%', '#E8B98A']], true);
  grad('silver', [['0', '#F4F7FA'], ['55%', '#D8DCE2'], ['100%', '#9AA3AE']]);
  grad('sea', [['0', '#6FC7D2'], ['52%', '#2E8A9A'], ['100%', '#164E5E']]);
  grad('seaDark', [['0', '#2E7F8F'], ['100%', '#0E323C']]);
  grad('shell', [['0', '#8AA5AD'], ['55%', '#4E6B74'], ['100%', '#24383F']]);
  grad('glow', [['0', '#FFF6D8'], ['55%', '#F2C14E'], ['100%', 'rgba(242,193,78,0)']], true);
  grad('core', [['0', '#EAFBFC'], ['55%', '#7FD4F2'], ['100%', '#1E6E7E']], true);
  grad('iris', [['0', '#7FB8A4'], ['100%', '#23483C']], true);
  // Elliptical contact shadow; breathes opposite the body (CSS).
  svgEl('ellipse', { cx: '50', cy: '112', rx: '34', ry: '6', class: 'fig-shadow' }, svg);
  const s = figPainter(svg);
  if (side === 'tribunal') {
    s('polygon', { points: '20,102 80,102 90,110 80,117 20,117 10,110', fill: '#1B1B1B', stroke: '#F5F5F2', 'stroke-width': '2.6', 'stroke-linejoin': 'round' });
    s('polygon', { points: '26,105 74,105 81,110 74,114 26,114 19,110', fill: 'none', stroke: '#4A4A46', 'stroke-width': '1.4' });
    s('rect', { x: '40', y: '108.4', width: '20', height: '3.4', fill: '#F2C14E' });
    for (const x of [27, 73]) s('circle', { cx: String(x), cy: '110', r: '1.7', fill: '#B8B8B2' });
  } else {
    s('path', { d: 'M12 109 Q25 100 38 109 T64 109 T90 109 L85 116 Q50 121 16 116 Z', fill: '#0E323C', stroke: '#9FD8DE', 'stroke-width': '2.6', 'stroke-dasharray': '5 3', 'stroke-linejoin': 'round' });
    s('path', { d: 'M22 112 Q33 107 44 112 T68 112', fill: 'none', stroke: '#57B7C4', 'stroke-width': '1.6' });
    for (const x of [30, 50, 70]) s('circle', { cx: String(x), cy: '114', r: '1.6', fill: '#D9F4F1' });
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
  const silver = 'url(#' + uid + 'silver)';
  const ink = '#141414';
  // Back hair mass (queen/king/bishop) behind cape so strands read layered.
  if (queen) {
    const back = s('g', { class: 'fig-hair fig-hair-back' });
    s('path', { d: 'M64 20 Q88 34 86 68 Q84 94 70 104 Q78 66 62 40 Z', fill: silver, stroke: ink, 'stroke-width': '2.6', 'stroke-linejoin': 'round' }, back);
    s('path', { d: 'M70 36 Q82 54 78 84 M66 46 Q76 64 72 92', fill: 'none', stroke: '#9AA3AE', 'stroke-width': '1.9', 'stroke-linecap': 'round' }, back);
    s('path', { d: 'M30 34 Q24 66 30 92 L40 88 Q36 60 38 40 Z', fill: silver, stroke: ink, 'stroke-width': '2.4', 'stroke-linejoin': 'round' }, back);
  }
  // Cape with two coat tails that sway independently.
  const cape = s('g', { class: 'fig-cape' });
  s('path', { d: 'M34 56 Q20 80 24 104 L38 100 Q34 76 40 58 Z', fill: '#1F1F1F', stroke: ink, 'stroke-width': '2.4', 'stroke-linejoin': 'round' }, cape);
  if (queen || type === 'king' || type === 'bishop') {
    s('path', { d: 'M66 56 Q80 80 76 104 L62 100 Q66 76 60 58 Z', fill: '#262626', stroke: ink, 'stroke-width': '2.4', 'stroke-linejoin': 'round' }, cape);
  }
  s('path', { d: 'M27 96 Q32 99 37 97 M63 97 Q68 99 73 96', fill: 'none', stroke: '#F2C14E', 'stroke-width': '1.6' }, cape);
  // Boots + short legs under the coat skirt.
  s('path', { d: 'M40 94 L39 106 L47 106 L47 94 Z M53 94 L53 106 L61 106 L60 94 Z', fill: '#232323', stroke: ink, 'stroke-width': '2.2' });
  s('path', { d: 'M37 104 L48 104 L48 109 L35 109 Z M52 104 L63 104 L65 109 L52 109 Z', fill: '#111111', stroke: ink, 'stroke-width': '1.8' });
  s('path', { d: 'M39 106 L46 106 M54 106 L61 106', stroke: '#F2C14E', 'stroke-width': '1.4' });
  // Coat: flared skirt, cel side-shade, lapels, sash, buttons, belt, hem trim.
  const skirt = s('g', { class: 'fig-coat-tail' });
  s('path', { d: 'M31 102 L37 56 Q50 48 63 56 L69 102 Q59 107 50 102 Q41 107 31 102 Z', fill: coat, stroke: ink, 'stroke-width': '2.8', 'stroke-linejoin': 'round' }, skirt);
  s('path', { d: 'M50 51 L63 56 L69 102 Q59 107 50 102 Z', fill: 'rgba(0,0,0,.30)' }, skirt);
  s('path', { d: 'M36 62 Q34 82 35 98 M64 62 Q66 82 65 98', fill: 'none', stroke: 'rgba(245,245,242,.20)', 'stroke-width': '1.6' }, skirt);
  s('path', { d: 'M41 54 L50 66 L59 54 L56 76 L44 76 Z', fill: cloth, stroke: ink, 'stroke-width': '2' });
  s('path', { d: 'M41 54 L50 66 L44 76 M59 54 L50 66 L56 76', fill: 'none', stroke: '#8A8A84', 'stroke-width': '1.4' });
  s('polygon', { points: '50,60 54,66 50,72 46,66', fill: queen ? '#3E6E5E' : '#F2C14E', stroke: ink, 'stroke-width': '1.4' });
  s('path', { d: 'M50 76 L50 100', stroke: queen ? '#F2C14E' : '#F5F5F2', 'stroke-width': '2.2' });
  for (const y of [81, 88, 95]) s('circle', { cx: '45.5', cy: String(y), r: '1.6', fill: '#F2C14E', stroke: ink, 'stroke-width': '.8' });
  s('rect', { x: '36', y: '75', width: '28', height: '6', fill: '#171717', stroke: ink, 'stroke-width': '1.8' });
  s('rect', { x: '45.5', y: '75.8', width: '9', height: '4.4', fill: 'none', stroke: '#F2C14E', 'stroke-width': '1.8' });
  s('path', { d: 'M35 97 Q50 102 65 97', fill: 'none', stroke: '#F2C14E', 'stroke-width': '1.7', 'stroke-dasharray': '3 2.4' });
  // Shoulder guards + feather epaulettes (faction language).
  for (const [x, flip] of [[35, -1], [65, 1]] as [number, number][]) {
    s('path', { d: 'M' + x + ' 54 Q' + (x + 9 * flip) + ' 56 ' + (x + 8 * flip) + ' 63 Q' + x + ' 66 ' + (x - 3 * flip) + ' 60 Z', fill: '#3A3A38', stroke: ink, 'stroke-width': '2.2' });
    s('path', { d: 'M' + x + ' 55 Q' + (x + 10 * flip) + ' 50 ' + (x + 13 * flip) + ' 54 Q' + (x + 6 * flip) + ' 58 ' + x + ' 58 Z', fill: '#1B1B1B', stroke: ink, 'stroke-width': '1.4' });
  }
  // Arms: puff sleeves + cuffs + hands; weapon arm micro-moves as a layer.
  const sleeveL = s('g', { class: 'fig-sleeve' });
  s('path', { d: 'M38 58 Q27 64 26 76 L34 80 Q36 68 42 62 Z', fill: coat, stroke: ink, 'stroke-width': '2.4' }, sleeveL);
  s('path', { d: 'M26 74 L34 78 L33 82 L25 78 Z', fill: cloth, stroke: ink, 'stroke-width': '1.8' }, sleeveL);
  s('circle', { cx: '28', cy: '82', r: '4.4', fill: 'url(#' + uid + 'skin)', stroke: ink, 'stroke-width': '2' }, sleeveL);
  const armR = s('g', { class: 'fig-weapon' });
  s('path', { d: 'M62 58 Q73 64 74 76 L66 80 Q64 68 58 62 Z', fill: coat, stroke: ink, 'stroke-width': '2.4' }, armR);
  s('path', { d: 'M74 74 L66 78 L67 82 L75 78 Z', fill: cloth, stroke: ink, 'stroke-width': '1.8' }, armR);
  s('circle', { cx: '72', cy: '82', r: '4.4', fill: 'url(#' + uid + 'skin)', stroke: ink, 'stroke-width': '2' }, armR);
  // Head: 40px of the 118px stage (2.3-head). Ears, cel shade, watery eyes.
  s('circle', { cx: '30', cy: '40', r: '5', fill: 'url(#' + uid + 'skin)', stroke: ink, 'stroke-width': '2' });
  s('circle', { cx: '70', cy: '40', r: '5', fill: 'url(#' + uid + 'skin)', stroke: ink, 'stroke-width': '2' });
  s('ellipse', { cx: '50', cy: '38', rx: '20', ry: '19', fill: 'url(#' + uid + 'skin)', stroke: ink, 'stroke-width': '2.8' });
  s('path', { d: 'M60 22 Q71 32 66 48 Q62 55 55 56 Q64 40 60 22 Z', fill: 'rgba(190,130,80,.20)' });
  const brow = (d: string, cls: string): void => { s('path', { d, class: 'fig-brow ' + cls, fill: 'none', stroke: '#2B2B2B', 'stroke-width': '2.4', 'stroke-linecap': 'round' }); };
  brow('M38 35 Q42 33 46 35', 'fig-brow-l'); brow('M54 35 Q58 33 62 35', 'fig-brow-r');
  for (const cx of [42.5, 57.5]) {
    const eye = s('g', { class: 'fig-eye' });
    s('ellipse', { cx: String(cx), cy: '41', rx: '4', ry: '5.4', fill: '#FFFFFF', stroke: ink, 'stroke-width': '1.7' }, eye);
    s('ellipse', { cx: String(cx), cy: '41.6', rx: '2.7', ry: '3.9', fill: queen ? 'url(#' + uid + 'iris)' : '#3A2E28' }, eye);
    s('circle', { cx: String(cx), cy: '42', r: '1.35', fill: '#141414' }, eye);
    s('circle', { cx: String(cx + 1.1), cy: '39.2', r: '1.05', fill: '#FFFFFF' }, eye);
    s('circle', { cx: String(cx - 1), cy: '43.6', r: '.55', fill: 'rgba(255,255,255,.85)' }, eye);
    s('path', { d: 'M' + (cx - 4.4) + ' 37.6 Q' + cx + ' 34.8 ' + (cx + 4.4) + ' 37.6', fill: 'none', stroke: ink, 'stroke-width': '2.4', 'stroke-linecap': 'round' }, eye);
    s('path', { d: 'M' + (cx - 4.4) + ' 37.6 L' + (cx - 6) + ' 36.4 M' + (cx + 4.4) + ' 37.6 L' + (cx + 6) + ' 36.4', stroke: ink, 'stroke-width': '1.8', 'stroke-linecap': 'round' }, eye);
  }
  s('path', { d: 'M50 43 L49 47 Q50 48.2 51.4 47.4', fill: 'none', stroke: '#C98F5F', 'stroke-width': '1.5', 'stroke-linecap': 'round' });
  s('path', { d: 'M45.5 50.5 Q50 53 54.5 50.5', class: 'fig-mouth', fill: 'none', stroke: '#8A4B3A', 'stroke-width': '2.1', 'stroke-linecap': 'round' });
  s('path', { d: 'M45 50 Q50 56 55 50 Q50 52.4 45 50 Z', class: 'fig-mouth-happy', fill: '#8A4B3A', stroke: ink, 'stroke-width': '1.2' });
  s('ellipse', { cx: '36.5', cy: '48', rx: '4.2', ry: '2.3', fill: 'rgba(232,150,130,.45)' });
  s('ellipse', { cx: '63.5', cy: '48', rx: '4.2', ry: '2.3', fill: 'rgba(232,150,130,.45)' });
  const lantern = (x: number, y: number, big = false, parent?: any): void => {
    const lg = s('g', { class: 'fig-lantern' }, parent);
    const w = big ? 17 : 13; const h = big ? 22 : 17;
    s('circle', { cx: String(x), cy: String(y + h / 2), r: big ? '16' : '12', fill: 'url(#' + uid + 'glow)', class: 'fig-lamp-glow' }, lg);
    s('path', { d: 'M' + x + ' ' + (y - 10) + ' Q' + (x + 3) + ' ' + (y - 5) + ' ' + x + ' ' + y, fill: 'none', stroke: '#8A6414', 'stroke-width': '2.2' }, lg);
    s('circle', { cx: String(x), cy: String(y - 10), r: '2.5', fill: 'none', stroke: '#8A6414', 'stroke-width': '2' }, lg);
    s('path', { d: 'M' + (x - w / 2 - 2) + ' ' + y + ' L' + (x + w / 2 + 2) + ' ' + y + ' L' + (x + w / 2) + ' ' + (y + 4) + ' L' + (x - w / 2) + ' ' + (y + 4) + ' Z', fill: '#3A2C10', stroke: '#F2C14E', 'stroke-width': '2' }, lg);
    s('rect', { x: String(x - w / 2), y: String(y + 3), width: String(w), height: String(h - 5), fill: '#FFF3C4', stroke: '#8A6414', 'stroke-width': '2.4' }, lg);
    s('path', { d: 'M' + x + ' ' + (y + 3) + ' L' + x + ' ' + (y + h - 2) + ' M' + (x - w / 2) + ' ' + (y + h / 2) + ' L' + (x + w / 2) + ' ' + (y + h / 2), stroke: '#8A6414', 'stroke-width': '1.4' }, lg);
    s('path', { d: 'M' + x + ' ' + (y + 5) + ' Q' + (x + 3.6) + ' ' + (y + h / 2) + ' ' + x + ' ' + (y + h - 4) + ' Q' + (x - 3.6) + ' ' + (y + h / 2) + ' ' + x + ' ' + (y + 5) + ' Z', fill: '#F2C14E', class: 'fig-flame' }, lg);
    s('rect', { x: String(x - w / 2 - 1), y: String(y + h - 2), width: String(w + 2), height: '3.6', fill: '#3A2C10', stroke: '#F2C14E', 'stroke-width': '1.8' }, lg);
  };
  const rapier = (x1: number, y1: number, x2: number, y2: number): void => {
    const rg = s('g', { class: 'fig-blade' }, armR);
    s('path', { d: 'M' + x1 + ' ' + y1 + ' L' + x2 + ' ' + y2, stroke: '#EDEDE8', 'stroke-width': '3.8', 'stroke-linecap': 'round' }, rg);
    s('path', { d: 'M' + x1 + ' ' + y1 + ' L' + x2 + ' ' + y2, stroke: '#8A8A84', 'stroke-width': '1.2', 'stroke-linecap': 'round' }, rg);
    s('path', { d: 'M' + (x1 - 5) + ' ' + (y1 + 5) + ' Q' + x1 + ' ' + (y1 - 2) + ' ' + (x1 + 5) + ' ' + (y1 - 5), fill: 'none', stroke: '#F2C14E', 'stroke-width': '3' }, rg);
    s('path', { d: 'M' + x1 + ' ' + y1 + ' L' + (x1 - 5) + ' ' + (y1 + 7), stroke: '#2B2B2B', 'stroke-width': '4', 'stroke-linecap': 'round' }, rg);
    s('circle', { cx: String(x1 - 6), cy: String(y1 + 8), r: '2.5', fill: '#F2C14E', stroke: ink, 'stroke-width': '1.2' }, rg);
  };
  const shield = (x: number, big = false): void => {
    const w = big ? 25 : 19;
    const sg = s('g', { class: 'fig-shield' });
    s('path', { d: 'M' + x + ' 54 L' + (x + w) + ' 48 L' + (x + w) + ' 82 Q' + (x + w / 2) + ' 96 ' + x + ' 87 Z', fill: '#313131', stroke: '#F5F5F2', 'stroke-width': '2.6', 'stroke-linejoin': 'round' }, sg);
    s('path', { d: 'M' + (x + 4) + ' 58 L' + (x + w - 4) + ' 54 L' + (x + w - 4) + ' 80 Q' + (x + w / 2) + ' 89 ' + (x + 4) + ' 83 Z', fill: 'none', stroke: '#F2C14E', 'stroke-width': '1.8' }, sg);
    s('polygon', { points: (x + w / 2) + ',61 ' + (x + w / 2 + 4.5) + ',69 ' + (x + w / 2) + ',77 ' + (x + w / 2 - 4.5) + ',69', fill: '#F2C14E' }, sg);
    s('path', { d: 'M' + (x + 3) + ' 66 L' + (x + w - 3) + ' 63', stroke: 'rgba(245,245,242,.35)', 'stroke-width': '1.5' }, sg);
  };
  const feather = (parent: any, x: number, y: number, flip = 1): void => {
    s('path', { d: 'M' + x + ' ' + y + ' Q' + (x + 12 * flip) + ' ' + (y - 9) + ' ' + (x + 20 * flip) + ' ' + (y - 6) +
      ' Q' + (x + 11 * flip) + ' ' + (y - 1) + ' ' + (x + 5 * flip) + ' ' + (y + 5) + ' Z',
      fill: '#1B1B1B', stroke: ink, 'stroke-width': '1.7', class: 'fig-feather' }, parent);
    s('path', { d: 'M' + x + ' ' + y + ' Q' + (x + 10 * flip) + ' ' + (y - 4) + ' ' + (x + 18 * flip) + ' ' + (y - 6), fill: 'none', stroke: '#6E6E68', 'stroke-width': '1.3' }, parent);
  };
  const hair = s('g', { class: 'fig-hair' });
  if (type === 'pawn') {
    s('path', { d: 'M29 44 Q26 16 50 15 Q74 16 71 44 L62 37 Q63 26 50 25 Q37 26 38 37 Z', fill: '#3A3A38', stroke: ink, 'stroke-width': '2.6' }, hair);
    s('path', { d: 'M38 26 Q43 20 50 19 M57 20 Q63 23 64 30', fill: 'none', stroke: '#6E6E68', 'stroke-width': '1.9', 'stroke-linecap': 'round' }, hair);
    s('rect', { x: '31', y: '14', width: '38', height: '7', fill: '#232323', stroke: ink, 'stroke-width': '2' }, hair);
    s('rect', { x: '31', y: '19.5', width: '38', height: '2.2', fill: '#F2C14E' }, hair);
    feather(hair, 66, 18, 1);
    lantern(20, 74); rapier(70, 76, 88, 52);
  } else if (type === 'knight') {
    s('path', { d: 'M30 42 Q30 15 50 14 Q70 15 70 42 L62 42 L62 29 L38 29 L38 42 Z', fill: '#55554F', stroke: ink, 'stroke-width': '2.6' }, hair);
    s('path', { d: 'M34 29 L66 29 M50 14 L50 29 M38 20 L62 20', stroke: '#2B2B2B', 'stroke-width': '1.8' }, hair);
    const plume = s('g', { class: 'fig-hair-strand' }, hair);
    s('path', { d: 'M50 14 Q57 0 73 2 Q62 8 56 18 Z M53 13 Q64 3 76 7 Q64 11 58 19 Z', fill: '#F2C14E', stroke: '#8A6414', 'stroke-width': '1.6' }, plume);
    shield(8); rapier(71, 78, 92, 36);
  } else if (type === 'bishop') {
    s('path', { d: 'M33 38 L50 4 L67 38 Q50 30 33 38 Z', fill: cloth, stroke: ink, 'stroke-width': '2.6', 'stroke-linejoin': 'round' }, hair);
    s('path', { d: 'M50 11 L50 30 M42 20 L58 20', stroke: '#F2C14E', 'stroke-width': '3.4', 'stroke-linecap': 'round' }, hair);
    s('path', { d: 'M38 34 Q50 28 62 34', fill: 'none', stroke: '#8A6414', 'stroke-width': '1.8', 'stroke-dasharray': '3 2' }, hair);
    const strand = s('g', { class: 'fig-hair-strand' }, hair);
    s('path', { d: 'M34 36 Q30 52 34 64 L40 60 Q37 48 39 38 Z M66 36 Q70 52 66 64 L60 60 Q63 48 61 38 Z', fill: '#D8D8D2', stroke: ink, 'stroke-width': '2' }, strand);
    s('path', { d: 'M80 104 L80 48', stroke: '#8A6414', 'stroke-width': '4.2', 'stroke-linecap': 'round' });
    s('polygon', { points: '80,26 90,42 80,58 70,42', fill: 'rgba(242,193,78,.18)', stroke: '#F2C14E', 'stroke-width': '2.6' });
    s('circle', { cx: '80', cy: '42', r: '3.8', fill: '#FFE9A8', class: 'fig-glowdot' });
    lantern(19, 76);
  } else if (type === 'rook') {
    s('path', { d: 'M29 38 L29 16 L39 16 L39 24 L46 24 L46 16 L54 16 L54 24 L61 24 L61 16 L71 16 L71 38 Q50 30 29 38 Z', fill: '#7A7466', stroke: ink, 'stroke-width': '2.6', 'stroke-linejoin': 'round' }, hair);
    s('path', { d: 'M33 30 L67 30 M39 16 L39 30 M61 16 L61 30', stroke: '#4A463C', 'stroke-width': '1.6' }, hair);
    s('circle', { cx: '50', cy: '21', r: '3', fill: '#F2C14E', stroke: '#8A6414', 'stroke-width': '1.4' }, hair);
    feather(hair, 30, 20, -1);
    shield(5, true); lantern(83, 62, true);
  } else if (queen) {
    // Avatar likeness: silver bangs + long ponytail, black feather, waist lantern.
    s('path', { d: 'M28 58 Q24 16 50 14 Q76 16 72 58 L63 58 Q66 32 50 29 Q34 32 37 58 Z', fill: silver, stroke: ink, 'stroke-width': '2.6' }, hair);
    s('path', { d: 'M36 30 Q43 20 52 19 M56 20 Q64 24 65 34 M33 44 Q32 52 34 56', fill: 'none', stroke: '#AEB7C2', 'stroke-width': '2', 'stroke-linecap': 'round' }, hair);
    const strand = s('g', { class: 'fig-hair-strand' }, hair);
    s('path', { d: 'M62 22 Q74 30 72 46 Q66 34 58 28 Z', fill: silver, stroke: ink, 'stroke-width': '2' }, strand);
    s('circle', { cx: '63', cy: '23', r: '3.4', fill: '#1B1B1B', stroke: '#F2C14E', 'stroke-width': '1.6' }, hair);
    feather(hair, 34, 26, -1);
    s('polygon', { points: '50,7 55.5,16 50,25 44.5,16', fill: '#F2C14E', stroke: '#8A6414', 'stroke-width': '1.6' }, hair);
    lantern(26, 80); rapier(71, 74, 94, 34);
    const cannon = s('g', { class: 'fig-cannon', transform: 'rotate(-16 68 88)' }, armR);
    s('rect', { x: '57', y: '84', width: '24', height: '9', fill: '#4A4A46', stroke: ink, 'stroke-width': '2.2' }, cannon);
    s('rect', { x: '77', y: '83', width: '7', height: '11', fill: '#232323', stroke: ink, 'stroke-width': '2' }, cannon);
    s('path', { d: 'M63 84 L63 93 M71 84 L71 93', stroke: '#F2C14E', 'stroke-width': '2' }, cannon);
    s('path', { d: 'M61 93 L59 101 L66 101 L66 93 Z', fill: '#2B2B2B', stroke: ink, 'stroke-width': '1.8' }, cannon);
  } else {
    s('path', { d: 'M31 40 L39 8 L50 22 L61 8 L69 40 Q50 31 31 40 Z', fill: '#1B1B1B', stroke: '#F2C14E', 'stroke-width': '2.8', 'stroke-linejoin': 'round' }, hair);
    s('path', { d: 'M39 13 L45 28 M61 13 L55 28', stroke: '#4A4A46', 'stroke-width': '1.8' }, hair);
    s('circle', { cx: '50', cy: '19', r: '4.4', fill: '#F2C14E', stroke: '#8A6414', 'stroke-width': '1.6' }, hair);
    feather(hair, 66, 24, 1); feather(hair, 34, 24, -1);
    s('path', { d: 'M40 54 Q50 63 60 54 L57 68 Q50 73 43 68 Z', fill: '#D8D8D2', stroke: ink, 'stroke-width': '2' });
    s('path', { d: 'M45 60 Q50 64 55 60', fill: 'none', stroke: '#9A9A92', 'stroke-width': '1.6' });
    lantern(18, 64, true);
    s('path', { d: 'M84 104 L84 44', stroke: '#8A6414', 'stroke-width': '4.2', 'stroke-linecap': 'round' });
    s('circle', { cx: '84', cy: '36', r: '9', fill: 'rgba(242,193,78,.16)', stroke: '#F2C14E', 'stroke-width': '2.8' });
    s('path', { d: 'M84 29 L84 43 M77 36 L91 36', stroke: '#F2C14E', 'stroke-width': '2.2' });
  }
  if (detail) {
    s('path', { d: 'M37 64 Q50 69 63 64 M38 90 Q50 94 62 90', fill: 'none', stroke: 'rgba(245,245,242,.35)', 'stroke-width': '1.3', 'stroke-dasharray': '2.5 2.5' });
  }
}
function buildSeabornFigure(g: any, type: string, uid: string, detail: boolean): void {
  const s = figPainter(g);
  const skin = 'url(#' + uid + 'sea)';
  const darkSkin = 'url(#' + uid + 'seaDark)';
  const dark = '#164E5E'; const pale = '#9FD8DE'; const ink = '#0B303C';
  const tentacle = (x: number, flip: number, len = 1): void => {
    const tg = s('g', { class: 'fig-tentacle' });
    const tipY = 100 + 7 * len;
    s('path', { d: 'M' + x + ' 80 Q' + (x + 14 * flip) + ' 92 ' + (x + 8 * flip) + ' ' + (tipY - 4) + ' Q' + (x + 2 * flip) + ' ' + (tipY + 3) + ' ' + (x - 8 * flip) + ' ' + (tipY - 5),
      fill: 'none', stroke: dark, 'stroke-width': '7.5', 'stroke-linecap': 'round' }, tg);
    s('path', { d: 'M' + x + ' 80 Q' + (x + 14 * flip) + ' 92 ' + (x + 8 * flip) + ' ' + (tipY - 4),
      fill: 'none', stroke: '#57B7C4', 'stroke-width': '2.5', 'stroke-linecap': 'round' }, tg);
    for (let i = 0; i < 3; i++) {
      s('circle', { cx: String(x + (9 - i * 3.4) * flip), cy: String(90 + i * 5.5), r: String(2.1 - i * 0.35), fill: '#D9F4F1', stroke: dark, 'stroke-width': '1' }, tg);
    }
  };
  const eyes = (y = 52, glow = '#EAFBFC'): void => {
    for (const cx of [41.5, 58.5]) {
      const eye = s('g', { class: 'fig-eye fig-eye-sea' });
      s('ellipse', { cx: String(cx), cy: String(y), rx: '4.8', ry: '6', fill: glow, stroke: ink, 'stroke-width': '1.9' }, eye);
      s('ellipse', { cx: String(cx), cy: String(y + .6), rx: '2', ry: '3.7', fill: '#0B303C' }, eye);
      s('circle', { cx: String(cx + 1.4), cy: String(y - 2.2), r: '1.05', fill: '#FFFFFF' }, eye);
      s('circle', { cx: String(cx - 1.2), cy: String(y + 2.6), r: '.55', fill: 'rgba(255,255,255,.78)' }, eye);
      s('path', { d: 'M' + (cx - 5.4) + ' ' + (y - 6.6) + ' Q' + cx + ' ' + (y - 9.4) + ' ' + (cx + 5.4) + ' ' + (y - 6.6), class: 'fig-brow', fill: 'none', stroke: ink, 'stroke-width': '2.5', 'stroke-linecap': 'round' }, eye);
    }
    s('ellipse', { cx: '33', cy: String(y + 8), rx: '4', ry: '2.2', fill: 'rgba(127,212,242,.4)' });
    s('ellipse', { cx: '67', cy: String(y + 8), rx: '4', ry: '2.2', fill: 'rgba(127,212,242,.4)' });
  };
  const mouth = (y = 66): void => {
    s('path', { d: 'M42 ' + y + ' Q50 ' + (y + 5) + ' 58 ' + y + ' L55 ' + (y + 4.6) + ' L51.5 ' + y + ' L48.5 ' + (y + 4.6) + ' L45 ' + y + ' Z', fill: '#0B303C', stroke: ink, 'stroke-width': '1.4', 'stroke-linejoin': 'round', class: 'fig-mouth' });
    s('path', { d: 'M44.5 ' + y + ' L46.5 ' + (y + 3.4) + ' L48.5 ' + y + ' M51.5 ' + y + ' L53.5 ' + (y + 3.4) + ' L55.5 ' + y, fill: '#EAFBFC' });
  };
  const scales = (rows: number[]): void => {
    for (const y of rows) {
      s('path', { d: 'M34 ' + y + ' Q42 ' + (y + 5.5) + ' 50 ' + y + ' Q58 ' + (y + 5.5) + ' 66 ' + y, fill: 'none', stroke: 'rgba(217,244,241,.55)', 'stroke-width': '1.8' });
      s('path', { d: 'M38 ' + (y + 4.5) + ' Q50 ' + (y + 10) + ' 62 ' + (y + 4.5), fill: 'none', stroke: 'rgba(11,48,60,.45)', 'stroke-width': '1.5' });
    }
  };
  const glowDots = (pts: [number, number][]): void => {
    for (const [x, y] of pts) s('circle', { cx: String(x), cy: String(y), r: '2.1', fill: '#BFF3F5', class: 'fig-glowdot' });
  };
  const fin = (d: string, ribs: string): void => {
    const fg = s('g', { class: 'fig-fin' });
    s('path', { d, fill: 'rgba(87,183,196,.72)', stroke: dark, 'stroke-width': '2.4', 'stroke-linejoin': 'round' }, fg);
    s('path', { d: ribs, fill: 'none', stroke: 'rgba(217,244,241,.75)', 'stroke-width': '1.5' }, fg);
  };
  const gills = (): void => {
    for (const flip of [-1, 1]) {
      const gg = s('g', { class: 'fig-gill' });
      for (let i = 0; i < 3; i++) {
        s('path', { d: 'M' + (50 + 19 * flip) + ' ' + (58 + i * 6) + ' Q' + (50 + 25 * flip) + ' ' + (61 + i * 6) + ' ' + (50 + 19 * flip) + ' ' + (64 + i * 6),
          fill: 'none', stroke: 'rgba(191,243,245,.65)', 'stroke-width': '1.8', 'stroke-linecap': 'round' }, gg);
      }
    }
  };
  const antenna = (x: number, flip: number): void => {
    const ag = s('g', { class: 'fig-antenna' });
    s('path', { d: 'M' + x + ' 30 Q' + (x + 8 * flip) + ' 16 ' + (x + 15 * flip) + ' 14', fill: 'none', stroke: dark, 'stroke-width': '3', 'stroke-linecap': 'round' }, ag);
    s('circle', { cx: String(x + 16 * flip), cy: '13', r: '3.6', fill: '#BFF3F5', stroke: dark, 'stroke-width': '1.6', class: 'fig-glowdot' }, ag);
  };
  if (type === 'pawn') {
    fin('M48 44 Q40 22 24 17 Q38 29 41 44 Z', 'M45 41 Q37 29 30 23');
    fin('M52 44 Q60 22 74 19 Q62 30 59 44 Z', 'M55 41 Q63 30 69 25');
    antenna(42, -1); antenna(58, 1);
    s('path', { d: 'M28 100 Q22 48 50 42 Q78 48 72 100 Q50 108 28 100 Z', fill: skin, stroke: ink, 'stroke-width': '2.9', 'stroke-linejoin': 'round' });
    s('path', { d: 'M50 42 Q60 47 65 62 Q62 84 53 102 Q67 94 71 78 Q73 52 50 42 Z', fill: 'rgba(11,48,60,.25)' });
    s('ellipse', { cx: '40', cy: '54', rx: '9', ry: '6', fill: 'rgba(234,251,252,.28)' });
    eyes(60); mouth(71); gills(); scales([80, 88]); glowDots([[33, 70], [67, 70], [50, 96]]);
    tentacle(32, -1); tentacle(68, 1);
  } else if (type === 'knight') {
    fin('M47 48 Q34 12 12 7 Q32 27 37 50 Z', 'M43 44 Q30 25 19 15 M45 47 Q34 32 25 23');
    fin('M53 48 Q66 12 88 7 Q68 27 63 50 Z', 'M57 44 Q70 25 81 15 M55 47 Q66 32 75 23');
    s('path', { d: 'M30 101 Q25 52 50 44 Q75 52 70 101 Q50 108 30 101 Z', fill: darkSkin, stroke: ink, 'stroke-width': '2.9', 'stroke-linejoin': 'round' });
    s('path', { d: 'M36 62 Q50 53 64 62 L61 94 Q50 100 39 94 Z', fill: skin, opacity: '.8' });
    eyes(60); mouth(71); gills(); scales([82]);
    const claw = s('g', { class: 'fig-weapon' });
    s('path', { d: 'M67 68 Q81 61 92 50 M68 78 Q83 76 94 69', fill: 'none', stroke: pale, 'stroke-width': '5.2', 'stroke-linecap': 'round' }, claw);
    s('path', { d: 'M92 50 L97 43 M94 69 L99 65', stroke: '#EAFBFC', 'stroke-width': '3.6', 'stroke-linecap': 'round' }, claw);
    s('path', { d: 'M33 70 Q22 66 15 58', fill: 'none', stroke: pale, 'stroke-width': '4.6', 'stroke-linecap': 'round' }, claw);
    glowDots([[36, 88], [64, 90]]); tentacle(32, -1);
  } else if (type === 'bishop') {
    s('path', { d: 'M28 101 Q24 42 50 34 Q76 42 72 101 Q50 108 28 101 Z', fill: darkSkin, stroke: ink, 'stroke-width': '2.9', 'stroke-linejoin': 'round' });
    s('path', { d: 'M31 50 Q50 25 69 50 Q61 38 50 40 Q39 38 31 50 Z', fill: '#0E323C', stroke: pale, 'stroke-width': '1.9' });
    s('path', { d: 'M38 42 Q50 33 62 42', fill: 'none', stroke: pale, 'stroke-width': '1.7', 'stroke-dasharray': '3 2.4' });
    antenna(50, 1);
    eyes(57, '#BFF3F5'); mouth(68); gills(); scales([78, 87]);
    s('path', { d: 'M82 104 L82 50', stroke: pale, 'stroke-width': '3.8', 'stroke-linecap': 'round' });
    s('circle', { cx: '82', cy: '42', r: '8.5', fill: 'rgba(127,212,242,.22)', stroke: pale, 'stroke-width': '2.6' });
    s('circle', { cx: '82', cy: '42', r: '3.4', fill: '#EAFBFC', class: 'fig-glowdot' });
    tentacle(38, -1); tentacle(50, 1, .8); tentacle(62, -1);
  } else if (type === 'rook') {
    s('path', { d: 'M21 103 L27 56 L40 40 L61 40 L74 58 L79 103 Q50 110 21 103 Z', fill: 'url(#' + uid + 'shell)', stroke: ink, 'stroke-width': '2.9', 'stroke-linejoin': 'round' });
    s('path', { d: 'M27 66 Q50 54 74 66 M29 82 Q50 71 72 82 M33 95 Q50 87 68 95', fill: 'none', stroke: pale, 'stroke-width': '2.5' });
    s('path', { d: 'M40 40 L45 22 L56 22 L61 40 Z', fill: skin, stroke: ink, 'stroke-width': '2.4', 'stroke-linejoin': 'round' });
    s('path', { d: 'M45 30 L57 30 M50 22 L50 40', stroke: dark, 'stroke-width': '1.7' });
    for (const [x, y, r] of [[31, 73, 3.2], [69, 73, 2.6], [60, 90, 3], [38, 90, 2.2]] as [number, number, number][]) {
      s('circle', { cx: String(x), cy: String(y), r: String(r), fill: '#D9F4F1', stroke: ink, 'stroke-width': '1.2' });
      s('circle', { cx: String(x), cy: String(y), r: String(r * .42), fill: dark });
    }
    eyes(52); mouth(62); glowDots([[50, 75]]);
    tentacle(26, -1); tentacle(74, 1);
  } else if (type === 'queen') {
    fin('M34 47 Q22 13 4 6 Q26 24 37 45 Z', 'M32 42 Q21 24 11 14');
    fin('M66 47 Q78 13 96 6 Q74 24 63 45 Z', 'M68 42 Q79 24 89 14');
    fin('M50 42 Q50 11 36 3 Q56 9 58 38 Z', 'M50 36 Q48 20 42 10');
    antenna(40, -1); antenna(60, 1);
    s('path', { d: 'M28 101 Q23 48 50 41 Q77 48 72 101 Q50 108 28 101 Z', fill: skin, stroke: ink, 'stroke-width': '2.9', 'stroke-linejoin': 'round' });
    s('path', { d: 'M59 45 Q70 56 66 82 Q62 94 53 102 Q67 82 59 45 Z', fill: 'rgba(11,48,60,.24)' });
    eyes(58); mouth(69); gills();
    for (const [x, y, r] of [[40, 86, 6.5], [51, 90, 7.5], [61, 84, 5.5], [46, 97, 5.5]] as [number, number, number][]) {
      s('ellipse', { cx: String(x), cy: String(y), rx: String(r), ry: String(r + 2.2), fill: '#D9F4F1', stroke: dark, 'stroke-width': '1.8' });
      s('circle', { cx: String(x - 1.6), cy: String(y - 2.2), r: '1.7', fill: '#FFFFFF' });
      s('circle', { cx: String(x + 1), cy: String(y + 1), r: '1.8', fill: 'rgba(87,183,196,.55)' });
    }
    glowDots([[32, 68], [68, 68], [50, 47]]);
    tentacle(30, -1); tentacle(70, 1);
  } else {
    fin('M36 45 Q27 15 12 10 Q32 25 41 43 Z', 'M35 41 Q25 26 18 18');
    fin('M64 45 Q73 15 88 10 Q68 25 59 43 Z', 'M65 41 Q75 26 82 18');
    antenna(42, -1); antenna(58, 1);
    s('path', { d: 'M23 103 Q16 46 50 38 Q84 46 77 103 Q50 110 23 103 Z', fill: darkSkin, stroke: ink, 'stroke-width': '2.9', 'stroke-linejoin': 'round' });
    s('path', { d: 'M26 58 Q50 44 74 58 M28 78 Q50 65 72 78 M33 93 Q50 84 67 93', fill: 'none', stroke: '#57B7C4', 'stroke-width': '2.7' });
    s('circle', { cx: '50', cy: '68', r: '18', fill: 'none', stroke: 'rgba(159,216,222,.65)', 'stroke-width': '2', 'stroke-dasharray': '4 3', class: 'fig-core-ring' });
    s('circle', { cx: '50', cy: '68', r: '14', fill: 'url(#' + uid + 'core)', stroke: '#EAFBFC', 'stroke-width': '2.7', class: 'fig-core' });
    s('ellipse', { cx: '50', cy: '68', rx: '5.2', ry: '8', fill: '#0E323C' });
    s('circle', { cx: '45.5', cy: '60.5', r: '2.8', fill: '#FFFFFF' });
    s('path', { d: 'M36 54 Q43 61 41 68 M64 54 Q57 61 59 68 M40 82 Q46 76 50 77 Q54 76 60 82', fill: 'none', stroke: '#BFF3F5', 'stroke-width': '1.8' });
    glowDots([[30, 70], [70, 70], [50, 44]]);
    tentacle(26, -1); tentacle(74, 1);
  }
  if (detail) scales([98]);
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
