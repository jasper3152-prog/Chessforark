// web/modules/sprites.ts — concatenation unit of the web bundle (see scripts/build-web.mjs).
// Modules share one scope in bundle order; this file is not loaded directly
// (ES modules would fail under file:// CORS), bundle.js is the artifact.
// Dual-track unit art: optional sprite sheets in web/art/sprites/ take
// priority over the built-in chibi SVG. Detection order per unit:
//   1. art/sprites/manifest.json entry (frames/size/scale/anchor/fps)
//   2. probe art/sprites/<unitId>-idle.webp (+ optional -attack.webp)
// Missing files, failed loads, file:// fetch blocks and headless stubs
// all degrade silently to the new SVG figure — never an error, never
// the old toy-soldier art. Sheets are horizontal strips played at 12fps
// via background-position steps(); only transform/opacity animate.
// See web/art/sprites/README.md for the naming + manifest contract.
interface SpriteSheet {
  file: string; frames: number; fps: number; scale: number;
  anchorX: number; anchorY: number; frameWidth: number; frameHeight: number;
}
interface SpriteUnit {
  status: 'pending' | 'ready' | 'missing';
  idle: SpriteSheet | null;
  attack: SpriteSheet | null;
}
const SPRITE_UNITS: string[] = [];
for (const side of ['tribunal', 'seaborn']) {
  for (const type of ['pawn', 'knight', 'bishop', 'rook', 'queen', 'king']) {
    SPRITE_UNITS.push(side + '-' + type);
  }
}
const spriteCache = new Map<string, SpriteUnit>();
let spriteManifestPromise: Promise<Record<string, any> | null> | null = null;

function spriteSheetFrom(raw: any, unitId: string, kind: string): SpriteSheet {
  const r = (raw && typeof raw === 'object') ? raw : {};
  const num = (v: any, fallback: number): number => {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : fallback;
  };
  return {
    file: typeof r.file === 'string' && r.file ? r.file : unitId + '-' + kind + '.webp',
    frames: Math.max(1, Math.round(num(r.frames, 1))),
    fps: num(r.fps, 12),
    scale: num(r.scale, 1),
    anchorX: Number.isFinite(Number(r.anchorX)) ? Number(r.anchorX) : 0.5,
    anchorY: Number.isFinite(Number(r.anchorY)) ? Number(r.anchorY) : 0.92,
    frameWidth: num(r.frameWidth, 256),
    frameHeight: num(r.frameHeight, 302),
  };
}
function spriteManifest(): Promise<Record<string, any> | null> {
  if (spriteManifestPromise) return spriteManifestPromise;
  spriteManifestPromise = (async (): Promise<Record<string, any> | null> => {
    try {
      if (typeof fetch !== 'function') return null;
      if (typeof window !== 'undefined' && window.location
        && window.location.protocol === 'file:') return null;
      const res = await fetch('art/sprites/manifest.json', { cache: 'no-cache' });
      if (!res || !res.ok) return null;
      const data = await res.json();
      return (data && typeof data === 'object' && data.units) ? data.units : null;
    } catch { return null; }
  })();
  return spriteManifestPromise;
}
function spriteProbe(file: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      if (typeof Image !== 'function') { resolve(false); return; }
      const img = new Image();
      img.onload = () => resolve(true);
      img.onerror = () => resolve(false);
      img.src = 'art/sprites/' + file;
    } catch { resolve(false); }
  });
}
/** Resolve one unit's sheets once; updates every live node afterwards. */
function ensureSprite(unitId: string): void {
  if (spriteCache.has(unitId)) return;
  const entry: SpriteUnit = { status: 'pending', idle: null, attack: null };
  spriteCache.set(unitId, entry);
  void (async (): Promise<void> => {
    const manifest = await spriteManifest();
    const declared = manifest ? manifest[unitId] : null;
    const idle = spriteSheetFrom(declared && declared.idle, unitId, 'idle');
    const attack = spriteSheetFrom(declared && declared.attack, unitId, 'attack');
    // A declared sheet is verified by loading it; an undeclared unit is
    // probed by convention name. Either way failure means SVG fallback.
    if (await spriteProbe(idle.file)) {
      entry.idle = idle;
      entry.status = 'ready';
      if (await spriteProbe(attack.file)) entry.attack = attack;
    } else {
      entry.status = 'missing';
    }
    spriteRefreshDom(unitId);
  })();
}
function spriteApplyToNode(node: HTMLElement): void {
  const unitId = node.dataset.spriteUnit || '';
  const entry = spriteCache.get(unitId);
  const sheetEl = node.children && node.children[1] as HTMLElement | undefined;
  if (!entry || !sheetEl) return;
  node.dataset.spriteStatus = entry.status;
  if (entry.status !== 'ready' || !entry.idle) {
    node.classList.remove('sprite-on');
    return;
  }
  const wantAttack = node.dataset.spriteAnim === 'attack' && entry.attack;
  const sheet = wantAttack ? entry.attack as SpriteSheet : entry.idle;
  node.classList.add('sprite-on');
  node.classList.toggle('sprite-attack', !!wantAttack);
  if (sheetEl.style && typeof sheetEl.style.setProperty === 'function') {
    sheetEl.style.setProperty('background-image', 'url("art/sprites/' + sheet.file + '")');
    sheetEl.style.setProperty('--frames', String(sheet.frames));
    sheetEl.style.setProperty('--sprite-dur', (sheet.frames / sheet.fps).toFixed(3) + 's');
    sheetEl.style.setProperty('--sprite-scale', String(sheet.scale));
    sheetEl.style.setProperty('transform-origin',
      Math.round(sheet.anchorX * 100) + '% ' + Math.round(sheet.anchorY * 100) + '%');
  }
  sheetEl.dataset.frames = String(sheet.frames);
  sheetEl.dataset.fps = String(sheet.fps);
}
function spriteRefreshDom(unitId: string): void {
  if (typeof document.querySelectorAll !== 'function') return;
  document.querySelectorAll('[data-sprite-unit="' + unitId + '"]')
    .forEach((node) => spriteApplyToNode(node as HTMLElement));
  const status = el('sprite-preview-status');
  if (status) status.textContent = spriteStatusText();
}
function spriteStatusText(): string {
  let ready = 0; let missing = 0; let pending = 0;
  for (const unitId of SPRITE_UNITS) {
    const entry = spriteCache.get(unitId);
    if (!entry || entry.status === 'pending') pending++;
    else if (entry.status === 'ready') ready++;
    else missing++;
  }
  return 'Sprite 偵測：' + ready + ' 兵種使用序列幀、' + missing
    + ' 兵種使用內建 Q 版 SVG' + (pending ? '、' + pending + ' 偵測中' : '')
    + '。把圖集放進 web/art/sprites/ 並寫 manifest.json 即可替換，缺檔不報錯。';
}
/**
 * Board/drag/ghost figure: SVG fallback + sprite sheet overlay.
 * animState 'attack'/'skill' prefers the -attack sheet when present.
 */
function buildUnitFigure(side: Side, type: string, trait = 'brave', animState = 'idle'): any {
  const unitId = side + '-' + type;
  const wrap = document.createElement('span');
  wrap.className = 'unit-figure';
  wrap.dataset.spriteUnit = unitId;
  wrap.dataset.spriteAnim = (animState === 'attack' || animState === 'skill') ? 'attack' : 'idle';
  wrap.dataset.spriteStatus = 'pending';
  wrap.appendChild(buildFigure(side, type, trait));
  const sheet = document.createElement('span');
  sheet.className = 'sprite-sheet';
  sheet.setAttribute('aria-hidden', 'true');
  wrap.appendChild(sheet);
  ensureSprite(unitId);
  spriteApplyToNode(wrap as HTMLElement);
  return wrap;
}

// ---------- settings preview: 12 units on oblique tiles ----------
// Each tile reuses the board camera variables (perspective 820, tilt 48,
// roll -12, billboard counter-rotation) so proportion, contact shadow
// and head overhang can be judged exactly as on the real board.
let spritePreviewAnim = 'idle';
function renderSpritePreview(): void {
  const host = el('sprite-preview');
  if (!host) return;
  host.innerHTML = '';
  const bar = document.createElement('div');
  bar.className = 'sprite-preview-bar';
  const status = document.createElement('span');
  status.id = 'sprite-preview-status';
  status.className = 'muted';
  status.textContent = spriteStatusText();
  bar.appendChild(status);
  const modes: [string, string][] = [
    ['idle', '待機'], ['move', '移動'], ['attack', '攻擊'], ['hit', '受擊'],
  ];
  for (const [mode, label] of modes) {
    const btn = document.createElement('button');
    btn.setAttribute('type', 'button');
    btn.className = 'sprite-preview-btn' + (spritePreviewAnim === mode ? ' active' : '');
    btn.dataset.previewAnim = mode;
    btn.textContent = label;
    btn.setAttribute('aria-pressed', spritePreviewAnim === mode ? 'true' : 'false');
    btn.addEventListener('click', () => {
      spritePreviewAnim = mode;
      renderSpritePreview();
    });
    bar.appendChild(btn);
  }
  host.appendChild(bar);
  const grid = document.createElement('div');
  grid.className = 'sprite-preview-grid';
  grid.dataset.previewAnim = spritePreviewAnim;
  const terrains = ['light', 'normal', 'sea'];
  SPRITE_UNITS.forEach((unitId, i) => {
    const [side, type] = unitId.split('-') as [Side, string];
    const tile = document.createElement('div');
    tile.className = 'sprite-preview-tile';
    tile.dataset.unit = unitId;
    const scene = document.createElement('div');
    scene.className = 'sprite-preview-scene';
    const plane = document.createElement('div');
    plane.className = 'sprite-preview-plane terrain-' + terrains[i % 3];
    const piece = document.createElement('span');
    piece.className = 'piece ' + side + ' p-' + type + ' anim-' + spritePreviewAnim +
      (side === 'seaborn' ? ' face-left' : ' face-right');
    piece.dataset.pieceId = 'preview-' + unitId;
    if (piece.style && typeof piece.style.setProperty === 'function') {
      piece.style.setProperty('--phase', '-' + (i * 0.23).toFixed(2) + 's');
    }
    const figWrap = document.createElement('span');
    figWrap.className = 'fig-wrap';
    figWrap.appendChild(buildUnitFigure(side, type, 'brave', spritePreviewAnim));
    piece.appendChild(figWrap);
    const plate = document.createElement('span');
    plate.className = 'nameplate';
    plate.textContent = SYMBOLS[unitId];
    piece.appendChild(plate);
    plane.appendChild(piece);
    scene.appendChild(plane);
    tile.appendChild(scene);
    const caption = document.createElement('div');
    caption.className = 'sprite-preview-caption';
    caption.textContent = sideLabel(side) + PIECE_NAMES[side][type] + '｜' + unitId;
    tile.appendChild(caption);
    grid.appendChild(tile);
  });
  host.appendChild(grid);
}
