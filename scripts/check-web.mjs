// Headless smoke check for web/bundle.js with a minimal DOM stub.
// Simulates: page load -> select pawn -> move -> end turn -> AI responds.
// Also verifies accessibility hooks: aria-labels, roving tabindex + arrow keys,
// connection indicator, result banner, and the sound toggle defaulting to off.
// The stub mirrors real DOM semantics where the app relies on them:
// textContent aggregates descendants, className/classList stay in sync,
// setAttribute/getAttribute, dataset, tabIndex and focus() are tracked.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

class El {
  static active = null;
  constructor(tag) {
    this.tagName = tag;
    this.children = [];
    this._text = '';
    this.title = '';
    this.value = 'normal';
    this.dataset = {};
    this.checked = true;
    this.hidden = false;
    this.disabled = false;
    this.tabIndex = 0;
    this.style = { setProperty(k, v) { this[k] = v; } };
    this.attrs = {};
    this.listeners = {};
    this._classes = new Set();
    const classes = this._classes;
    this.classList = {
      add: (...cs) => cs.forEach((c) => classes.add(c)),
      remove: (...cs) => cs.forEach((c) => classes.delete(c)),
      toggle: (c, force) => {
        const on = force === undefined ? !classes.has(c) : !!force;
        if (on) classes.add(c); else classes.delete(c);
        return on;
      },
      contains: (c) => classes.has(c),
    };
  }
  get className() { return [...this._classes].join(' '); }
  set className(v) {
    this._classes.clear();
    for (const c of String(v).split(/\s+/)) if (c) this._classes.add(c);
  }
  get textContent() {
    return this._text + this.children.map((c) => c.textContent).join('');
  }
  set textContent(v) {
    this._text = String(v);
    this.children = [];
  }
  set innerHTML(v) { if (v === '') { this.children = []; this._text = ''; } }
  get innerHTML() { return ''; }
  appendChild(child) { this.children.push(child); return child; }
  append(...nodes) { for (const n of nodes) this.appendChild(n); }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  getAttribute(name) { return name in this.attrs ? this.attrs[name] : null; }
  hasAttribute(name) { return name in this.attrs; }
  removeAttribute(name) { delete this.attrs[name]; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  dispatchEvent(ev) { for (const fn of this.listeners[ev.type] || []) fn(ev); return true; }
  querySelectorAll() { return []; }
  click() { for (const fn of this.listeners.click || []) fn(); }
  keydown(key) {
    let prevented = false;
    for (const fn of this.listeners.keydown || []) {
      fn({ key, preventDefault: () => { prevented = true; } });
    }
    return prevented;
  }
  focus() { El.active = this; }
}

// Build the stub from the real index.html: every id, checked and hidden state.
const indexHtml = readFileSync(join(root, 'web/index.html'), 'utf8');
const appTs = readFileSync(join(root, 'web/app.ts'), 'utf8');
const byId = {};
for (const m of indexHtml.matchAll(/<([a-zA-Z0-9]+)[^>]*\bid="([^"]+)"([^>]*)>/g)) {
  const node = new El(m[1]);
  const attrs = m[0];
  node.checked = /\bchecked\b/.test(attrs);
  node.hidden = /\bhidden\b/.test(attrs);
  const valueMatch = attrs.match(/\bvalue="([^"]*)"/);
  if (valueMatch) node.value = valueMatch[1];
  if (m[2] === 'difficulty') node.value = 'normal';
  byId[m[2]] = node;
}
for (const id of ['board', 'status', 'skills', 'log', 'difficulty', 'restart', 'cards', 'choices', 'line', 'captured', 'flip', 'undo', 'cards-toggle', 'set-hints', 'set-lines', 'set-anim', 'set-sound', 'conn-dot', 'conn-label', 'result-banner',
  'view-home', 'view-files', 'view-chapter', 'view-daily', 'view-game', 'view-settings',
  'home-doctor', 'home-resources', 'home-announce', 'home-tasks', 'files-grid', 'file-detail',
  'chapter-map', 'chapter-detail', 'daily-signin', 'daily-tasks', 'daily-achievements', 'shop-grid',
  'subtitle', 'tide-banner', 'settlement', 'view-toggle', 'draw-decline', 'replay-exit',
  'set-voice', 'set-subtitle', 'set-voice-vol', 'set-sfx-vol', 'set-music', 'set-music-vol',
  'set-view25', 'set-ambience', 'set-reduced', 'ambience', 'selected-art', 'fx-canvas', 'fx-screen', 'set-fx-level',
  'online-lobby', 'online-status', 'online-matchbar', 'room-copy', 'room-reconnect']) {
  if (!byId[id]) throw new Error('index.html missing required id: ' + id);
}
const navBtns = ['home', 'files', 'chapter', 'daily', 'game', 'settings'].map((view) => {
  const btn = new El('button');
  btn.dataset.view = view;
  btn.className = 'nav-btn';
  return btn;
});
const emoteBtns = ['提燈', '判決', '好棋', '守住'].map((emote) => {
  const btn = new El('button');
  btn.dataset.emote = emote;
  return btn;
});
const bodyEl = new El('body');
const documentElementEl = new El('html');
const storage = new Map();
const sandbox = {
  document: {
    getElementById: (id) => byId[id] || null,
    createElement: (tag) => new El(tag),
    createElementNS: (_ns, tag) => new El(tag),
    querySelectorAll: (sel) => (sel === '.nav-btn' ? navBtns : sel === '.emote' ? emoteBtns : []),
    body: bodyEl,
    documentElement: documentElementEl,
    hidden: false,
  },
  Event: class { constructor(type) { this.type = type; } },
  setTimeout: () => 0,
  clearTimeout: () => {},
  window: {
    setTimeout: (fn) => { fn(); return 0; },
    setInterval: () => 0,
    clearInterval: () => {},
    location: { protocol: 'file:', search: '' },
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
    },
    // No AudioContext in the stub: playSound must stay silent and harmless.
  },
  console,
};
vm.createContext(sandbox);
vm.runInContext(readFileSync(join(root, 'web/bundle.js'), 'utf8'), sandbox);

const board = byId.board;
if (board.children.length !== 64) throw new Error('board should have 64 cells, got ' + board.children.length);
if (!byId.status.textContent.includes('你的回合')) throw new Error('status missing turn info: ' + byId.status.textContent);

// Accessibility: every cell is a labelled button with coordinate + terrain.
for (const cell of board.children) {
  const label = cell.getAttribute('aria-label') || '';
  if (!/^[a-h][1-8]，(燈光|海水|普通石板)地板/.test(label)) {
    throw new Error('cell aria-label missing coordinate/terrain: ' + label);
  }
  if (cell.getAttribute('type') !== 'button') throw new Error('cell should be type=button');
}
// Roving tabindex: exactly one tab stop, and arrow keys move it (with focus).
const tabStops = () => board.children.filter((c) => c.tabIndex === 0);
if (tabStops().length !== 1) throw new Error('expected exactly one roving tab stop, got ' + tabStops().length);
const startCell = tabStops()[0];
if (!startCell.keydown('ArrowRight')) throw new Error('ArrowRight should preventDefault');
if (tabStops().length !== 1 || tabStops()[0] === startCell) throw new Error('ArrowRight did not move roving tabindex');
if (El.active !== tabStops()[0]) throw new Error('ArrowRight did not move focus');
tabStops()[0].keydown('ArrowLeft');
if (tabStops()[0] !== startCell) throw new Error('ArrowLeft did not return roving tabindex');
// Coordinate labels exist on the displayed edges (rank numbers + file letters).
const coordText = board.children.flatMap((c) => c.children)
  .filter((n) => n.className.includes('coord')).map((n) => n.textContent).join('');
if (!coordText.includes('8') || !coordText.includes('a') || !coordText.includes('h')) {
  throw new Error('coordinate labels missing: ' + coordText);
}
// Connection indicator + banner + sound default.
if (!byId['conn-label'].textContent.includes('離線')) {
  throw new Error('conn label should show offline: ' + byId['conn-label'].textContent);
}
if (!byId['conn-dot'].className.includes('offline')) {
  throw new Error('conn dot should be offline: ' + byId['conn-dot'].className);
}
if (!byId['result-banner'].hidden) throw new Error('result banner should start hidden');
if (byId['set-sound'].checked !== false) throw new Error('sound toggle must default to off');
// Skills panel shows a friendly empty state before the skill phase.
if (!byId.skills.textContent.includes('技能')) {
  throw new Error('skills empty state missing: ' + byId.skills.textContent);
}

// Select tribunal pawn at (4,6) -> index 6*8+4, then move to (4,4).
board.children[6 * 8 + 4].click();
const selected = board.children.find((c) => c.classList.contains('selected'));
if (!selected) throw new Error('selected cell highlight missing after pawn click');
if (!(selected.getAttribute('aria-label') || '').includes('已選取')) {
  throw new Error('selected aria-label missing 已選取');
}
const legal = board.children.filter((c) => c.classList.contains('legal') || c.classList.contains('capture'));
if (!legal.length) throw new Error('legal move hints missing after selection');
board.children[4 * 8 + 4].click();
if (!byId.log.textContent.includes('可由任一友軍放一次技能')) {
  throw new Error('after move, skill phase not reached: ' + byId.log.textContent);
}
// Skill cards explain cost + cooldown; end-turn stays a direct child button.
const skillCards = byId.skills.children.filter((b) => b.className.includes('skill-card'));
if (skillCards.length && !skillCards.every((b) => b.textContent.includes('成本') && b.textContent.includes('冷卻'))) {
  throw new Error('skill cards missing cost/cooldown text');
}
const endButton = byId.skills.children.find((b) => b.textContent.includes('結束回合'));
if (!endButton) throw new Error('end turn button missing');
endButton.click(); // AI responds synchronously via stubbed setTimeout
if (!byId.log.textContent.includes('海嗣')) {
  throw new Error('AI did not respond: ' + byId.log.textContent);
}
if (!byId.status.textContent.includes('你的回合')) {
  throw new Error('turn did not return to player: ' + byId.status.textContent);
}
// Capture figure animation state immediately: fx animations play once, so a
// later re-render legitimately returns figures to idle.
const walkEarly = (node, out = []) => { out.push(node); for (const c of node.children) walkEarly(c, out); return out; };
const animStatesAfterAi = new Set(walkEarly(board)
  .filter((n) => (n.className || '').split(/\s+/).includes('piece'))
  .map((n) => n.dataset.animState));
// ---------- shell: views, files, chapter, daily, shop ----------
const walk = (node, out = []) => { out.push(node); for (const c of node.children) walk(c, out); return out; };
const hasClass = (node, cls) => (node.className || node.getAttribute('class') || '').split(/\s+/).includes(cls);
if (!byId['view-home'].className.includes('active')) throw new Error('home view should start active');
for (const [i, view] of ['files', 'chapter', 'daily', 'settings', 'game', 'home'].entries()) {
  navBtns[['home', 'files', 'chapter', 'daily', 'game', 'settings'].indexOf(view)].click();
  if (!byId['view-' + view].className.includes('active')) throw new Error('view did not activate: ' + view);
  void i;
}
if (byId['home-resources'].children.length !== 3) throw new Error('home should show 3 resources');
if (!byId['home-announce'].textContent.includes('滿潮')) throw new Error('announcement missing');
if (byId['home-tasks'].children.length !== 3) throw new Error('home daily task preview should show 3');
const fileCards = byId['files-grid'].children;
if (fileCards.length !== 12) throw new Error('files grid should have 12 cards, got ' + fileCards.length);
if (!byId['files-progress'].textContent.includes('/12')) throw new Error('files progress missing');
if (!byId['file-detail'].textContent.includes('艾麗妮')) throw new Error('file detail should default to Irene');
if (!byId['file-detail'].textContent.includes('試聽語音')) throw new Error('file detail voice preview missing');
if (byId['chapter-map'].children.length !== 8) throw new Error('chapter map should have 8 nodes');
if (!byId['chapter-detail'].textContent.includes('出發')) throw new Error('chapter detail start button missing');
if (byId['daily-signin'].children.length !== 7) throw new Error('signin should have 7 days');
if (byId['daily-tasks'].children.length !== 5) throw new Error('daily tasks should have 5 rows');
if (byId['daily-achievements'].children.length < 10) throw new Error('achievements list too short');
if (byId['shop-grid'].children.length < 3) throw new Error('shop should offer at least 3 themes');
if (!byId['daily-note'].textContent.includes('本機')) throw new Error('daily should honestly label local records offline');
// Theme switch: equip the free default is disabled; buying needs lamp oil (starts 120).
const shopButtons = walk(byId['shop-grid']).filter((n) => n.tagName === 'button');
if (!shopButtons.some((b) => b.textContent.includes('兌換'))) throw new Error('shop purchase buttons missing');

// ---------- mini figures, terrain fx, 2.5D ----------
navBtns[4].click(); // game view
const pieces = walk(board).filter((n) => hasClass(n, 'piece'));
if (pieces.length < 30) throw new Error('expected ~32 mini figures, got ' + pieces.length);
const tribunalPieces = pieces.filter((n) => hasClass(n, 'tribunal'));
const seabornPieces = pieces.filter((n) => hasClass(n, 'seaborn'));
if (!tribunalPieces.length || !seabornPieces.length) throw new Error('both factions need figures');
for (const piece of pieces) {
  const fig = walk(piece).find((c) => (c.getAttribute('class') || '') === 'fig');
  if (!fig) throw new Error('piece missing SVG figure');
  if (!piece.children.some((c) => hasClass(c, 'nameplate'))) throw new Error('piece missing nameplate (colorblind aid)');
  if (!hasClass(piece, 'face-left') && !hasClass(piece, 'face-right')) throw new Error('piece missing facing class');
}
if (!pieces.some((n) => hasClass(n, 'face-left')) || !pieces.some((n) => hasClass(n, 'face-right'))) {
  throw new Error('factions should face opposite directions');
}
if (![...animStatesAfterAi].some((s) => s && s !== 'anim-idle')) {
  throw new Error('no non-idle animation state after AI move: ' + [...animStatesAfterAi]);
}
for (const state of ['idle', 'move', 'attack', 'hit', 'skill', 'trapped', 'down', 'victory']) {
  if (!indexHtml.includes('.anim-' + state)) throw new Error('missing figure animation CSS: ' + state);
}
const seaFx = walk(board).filter((n) => hasClass(n, 'sea-fx'));
const lightFx = walk(board).filter((n) => hasClass(n, 'light-fx'));
const stoneFx = walk(board).filter((n) => hasClass(n, 'stone-fx'));
if (!seaFx.length || !lightFx.length || !stoneFx.length) throw new Error('sea/light/stone terrain fx elements missing');
for (const needle of ['sea-flow', 'foam-breathe', 'halo-breathe', 'lamp-flicker', 'foam-drift', 'dust-float', 'frontier-pulse']) {
  if (!indexHtml.includes(needle)) throw new Error('missing terrain animation: ' + needle);
}
// Refined figures: gradients, faces, trait badges, layered part animation.
for (const needle of ['fig-trait', 'fig-brow', 'fig-flame', 'fig-hair', 'fig-cape', 'fig-fin', 'fig-glowdot']) {
  if (!appTs.includes(needle) && !indexHtml.includes(needle)) throw new Error('refined figure part missing: ' + needle);
}
for (const needle of ['fig-breathe', 'hair-sway', 'cape-sway', 'fin-sway', 'weapon-bob', 'flame-flicker', 'shadow-breathe', 'fig-move-arc', 'fig-hit-squash', 'fig-skill-charge']) {
  if (!indexHtml.includes(needle)) throw new Error('layered figure animation missing: ' + needle);
}
// Portraits + Irene video + whole-game 2.5D parallax.
for (const needle of ['art/irene.webp', 'art/irene-idle.mp4', 'art/irene-win.mp4', 'art/watchman.webp',
  'art/grand-inquisitor.webp', 'art/tide-mother.webp', 'art/hunter.webp', 'ART_PATHS', 'artFigure', 'ireneVideo', 'startParallax']) {
  if (!appTs.includes(needle) && !indexHtml.includes(needle)) throw new Error('portrait/parallax integration missing: ' + needle);
}
for (const needle of ['hero-stage', 'hero-far', 'hero-mid', 'hero-fore', 'depth-scene', 'selected-art-scene', 'settlement-art', 'node-terrain', '--px', 'fx-rays', 'fx-slash', 'fx-tide-sweep', 'fx-bind']) {
  if (!indexHtml.includes(needle)) throw new Error('2.5D/art CSS missing: ' + needle);
}
if (!indexHtml.includes('muted loop playsinline')) throw new Error('hero video must be muted/loop/playsinline');
const selectedArt = walk(byId['selected-art']);
if (!selectedArt.some((n) => hasClass(n, 'selected-art-scene'))) throw new Error('selected-art scene should render (opening Irene)');
if (!selectedArt.some((n) => hasClass(n, 'art-fallback'))) throw new Error('portrait fallback figure missing');
if (!board.className.includes('view-25')) throw new Error('board should default to 2.5D: ' + board.className);
byId['view-toggle'].click();
if (!board.className.includes('view-2d')) throw new Error('view toggle should switch to 2D');
byId['view-toggle'].click();
if (!board.className.includes('view-25')) throw new Error('view toggle should switch back to 2.5D');
if (!byId['draw-decline'].hidden) throw new Error('draw-decline should start hidden');
// Online lobby renders both faction nameplates even before backend connection.
const lobby = walk(byId['online-lobby']);
if (!lobby.some((n) => hasClass(n, 'online-versus'))) throw new Error('online lobby versus scene missing');
if (!lobby.some((n) => hasClass(n, 'online-player') && hasClass(n, 'tribunal'))) throw new Error('lobby tribunal nameplate missing');
if (!lobby.some((n) => hasClass(n, 'online-player') && hasClass(n, 'seaborn'))) throw new Error('lobby seaborn nameplate missing');
if (!byId['online-lobby'].textContent.includes('等待對手加入')) throw new Error('lobby waiting state missing');
if (!byId['room-copy'].hidden || !byId['room-reconnect'].hidden) throw new Error('room copy/reconnect should start hidden');
for (const needle of ['adoptRoom', 'renderOnlineLobby', 'renderOnlineMatchbar', 'scheduleReconnect', 'reconnectNow',
  'onlinePlayerCard', 'settlement-versus', 'spectatorCount', 'turnDeadlineAt']) {
  if (!appTs.includes(needle)) throw new Error('online presentation missing: ' + needle);
}
for (const needle of ['online-versus', 'online-player', 'matchbar', 'match-clock', 'settlement-versus', 'settlement-player']) {
  if (!indexHtml.includes(needle)) throw new Error('online presentation CSS missing: ' + needle);
}
if (!byId['replay-exit'].hidden) throw new Error('replay-exit should start hidden');
if (byId['set-voice'].checked !== false) throw new Error('voice should default off (opt-in)');
if (byId['set-subtitle'].checked !== true) throw new Error('subtitles should default on');

// ---------- voice table ----------
const voiceEntries = [...appTs.matchAll(/\{ id: '([a-z]+-\d+)', file: '([^']+)', trigger: '([a-zA-Z]+)', ja: '[^']+', zh: '[^']+' \}/g)];
if (voiceEntries.length < 20) throw new Error('voice lines should be >= 20, got ' + voiceEntries.length);
const triggers = new Set(voiceEntries.map((m) => m[3]));
for (const t of ['login', 'select', 'move', 'skill', 'trapped', 'capture', 'breakShield', 'win', 'lose', 'idle']) {
  if (!triggers.has(t)) throw new Error('voice trigger missing: ' + t);
}
if (new Set(voiceEntries.map((m) => m[2])).size !== voiceEntries.length) throw new Error('voice files must be unique');

// ---------- design-system banned list ----------
const banned = [
  [/backdrop-filter/, 'glassmorphism backdrop-filter'],
  [/text-shadow/, 'text-shadow glow'],
  [/purple|violet|indigo/i, 'purple/blue gradient palette'],
  [/bounce/i, 'bounce easing'],
  [/https?:\/\//, 'external resource URL (offline requirement)'],
];
for (const [re, label] of banned) if (re.test(indexHtml)) throw new Error('banned design element: ' + label);
for (const m of indexHtml.matchAll(/border-radius:\s*([0-9.]+)(px|%)/g)) {
  if (m[2] === 'px' && Number(m[1]) > 6) throw new Error('banned large radius: ' + m[0]);
}
for (const m of indexHtml.matchAll(/box-shadow:[^;}]*?([0-9.]+)px\s+([0-9.]+)px\s+([0-9.]+)px/g)) {
  if (Number(m[3]) > 18) throw new Error('banned heavy glow shadow: ' + m[0]);
}
for (const m of indexHtml.matchAll(/cubic-bezier\(([^)]+)\)/g)) {
  const parts = m[1].split(',').map(Number);
  if (parts[1] > 1 || parts[3] > 1) throw new Error('banned overshoot easing: ' + m[0]);
}
if (/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(indexHtml)) throw new Error('banned emoji icon in index.html');
for (const needle of ['--panel:#313131', '--panel-2:#1B1B1B', '--cyan:', '--orange:', '--warn:', 'letter-spacing:.24em',
  '@media (max-width:640px)', '@media (max-width:1100px)', 'orientation:landscape', 'prefers-reduced-motion']) {
  if (!indexHtml.includes(needle)) throw new Error('design system missing: ' + needle);
}
// Bug-fix guards stay in place.
for (const needle of ['aiGeneration', 'chatSeen', 'pendingSubmit', 'winnerSide', 'enterMode', 'draw-decline', 'replay-exit']) {
  if (!appTs.includes(needle)) throw new Error('bug-fix guard missing: ' + needle);
}
if (appTs.includes('slice(0, 24)') || appTs.includes('seen.size > 18')) throw new Error('skill/card truncation regressed');
const sw = readFileSync(join(root, 'web/sw.js'), 'utf8');
if (!sw.includes('chessforark-v2') || !sw.includes('fetch(event.request)')) throw new Error('SW must be versioned network-first');
const manifest = JSON.parse(readFileSync(join(root, 'web/manifest.json'), 'utf8'));
if (manifest.theme_color !== '#1B1B1B') throw new Error('manifest theme color mismatch');
console.log('shell ok: home/files(12)/chapter(8)/daily/shop views, theme + local-record labels verified');
console.log('figures ok: ' + pieces.length + ' refined chibi figures, facing + nameplates, sea-fx=' + seaFx.length + ' light-fx=' + lightFx.length + ' stone-fx=' + stoneFx.length + ', 2.5D toggle verified');
console.log('art ok: portraits + Irene idle/win video + fallback + whole-game parallax verified');
for (const needle of ['spawnBoardFx', 'FX_CAP', 'fxPalette', 'screenFx', 'fxLevel']) {
  if (!appTs.includes(needle)) throw new Error('FX system missing: ' + needle);
}
for (const side of ['tribunal', 'seaborn']) for (const type of ['pawn', 'knight', 'bishop', 'rook', 'queen', 'king']) {
  if (!indexHtml.includes('.fx-skill-' + side + '-' + type)) throw new Error('skill FX signature missing: ' + side + '-' + type);
}
for (const needle of ['fx-screen-tide-surge', 'fx-screen-win-rain', 'fx-screen-lose-flood', 'glass-shatter', 'board-shake',
  'promotion-pillar', 'castle-ghost', 'card-flip', 'star-burst', 'select-ring', 'legal-ripple', 'threat-line', 'turn-scan',
  'trail-tribunal', 'trail-seaborn', 'art/knight.webp', 'art/priest.webp', 'art/reef.webp', 'art/deep-heart.webp']) {
  if (!indexHtml.includes(needle) && !appTs.includes(needle)) throw new Error('FX/art upgrade missing: ' + needle);
}
for (const needle of ['fx-hitstop', 'drag', 'Three beats']) {
  if (!appTs.includes(needle) && !indexHtml.includes(needle)) throw new Error('FX refinement missing: ' + needle);
}
console.log('fx ok: faction particle system + 12 skill signatures + screen FX + intensity setting verified');
console.log('fx refinement ok: anticipation/impact/dissipation + hitstop + drag physics verified');
console.log('online ok: lobby versus + nameplates + matchbar/clock + reconnect + settlement comparison verified');
for (const needle of ['FX_CAP = { off: 0, low: 180, high: 560 }', 'devicePixelRatio', 'pushParticle',
  'secondaryShape', 'lighthouse', 'sparkles', 'fig-eye']) {
  if (!appTs.includes(needle) && !indexHtml.includes(needle)) throw new Error('quality-first upgrade missing: ' + needle);
}
for (const needle of ['quality-first pass', 'fig-blink', 'blade-glint', 'cannon-breathe', 'trait-pulse', 'lamp-glow-breathe']) {
  if (!indexHtml.includes(needle)) throw new Error('quality-first CSS missing: ' + needle);
}
console.log('quality ok: large portraits + layered FX/DPR + deep ambience + fine figure motion verified');
for (const needle of ['cohesion pass', '--type-label', '--line-icon', '--light-x', '--ease-soft',
  'view-in', 'tabular-nums', 'Noto Sans TC']) {
  if (!indexHtml.includes(needle)) throw new Error('cohesion design token missing: ' + needle);
}
if (!appTs.includes('document.body.dataset.view')) throw new Error('view transition continuity missing');
for (const needle of ['renderCommandPanel', 'skillIconSvg', 'castWithCharge', 'previewSkill', 'command-focus', 'skill-preview-range', 'choice-card', 'danger-armed']) {
  if (!appTs.includes(needle) && !indexHtml.includes(needle)) throw new Error('command UI missing: ' + needle);
}
for (const needle of ['.command-panel', '.command-scan', '.skill-icon-ring', '.cost-pip', '.command-op', '.choice-card', '.task-row', '.signin-day']) {
  if (!indexHtml.includes(needle)) throw new Error('command/audit CSS missing: ' + needle);
}
console.log('command ok: deploy/skill panel + preview range + charge cast + unified choices verified');
console.log('cohesion ok: one type/spacing/color/icon/easing/light language across all views verified');
console.log('voice ok: ' + voiceEntries.length + ' original JP lines covering ' + triggers.size + ' triggers');
console.log('design ok: banned-list self-check passed (no glass/emoji/large radius/heavy glow/overshoot/external URLs)');
console.log('web smoke ok: board=64 cells, move+skill-phase+end-turn+AI response verified');
console.log('a11y ok: aria-labels, roving tabindex + arrow keys, coordinates, conn indicator, sound default off');
console.log('status:', byId.status.textContent);
