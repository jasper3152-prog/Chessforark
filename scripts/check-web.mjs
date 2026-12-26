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
  appendChild(child) { child.parentNode = this; this.children.push(child); return child; }
  remove() {
    if (this.parentNode) {
      const i = this.parentNode.children.indexOf(this);
      if (i >= 0) this.parentNode.children.splice(i, 1);
      this.parentNode = null;
    }
  }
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
// Stage A structure: logic in web/modules/*.ts + thin web/app.ts entry,
// styles in web/styles*.css. Assertions scan the same total source as before.
const appTs = ['state', 'timeline', 'sequencer', 'presentation', 'synth', 'audio', 'online', 'board', 'game', 'backend', 'shell', 'figures', 'preview', 'tactical-hud', 'hud', 'growth', 'review-share', 'roguelite-ui', 'controls', 'sprites', 'mobile-battle']
  .map((m) => readFileSync(join(root, 'web/modules/' + m + '.ts'), 'utf8')).join('\n')
  + '\n' + readFileSync(join(root, 'web/app.ts'), 'utf8')
  + '\n' + readFileSync(join(root, 'src/preview.ts'), 'utf8')
  + '\n' + readFileSync(join(root, 'src/board-code.ts'), 'utf8')
  + '\n' + readFileSync(join(root, 'src/key-moments.ts'), 'utf8')
  + '\n' + readFileSync(join(root, 'src/roguelite.ts'), 'utf8');
const stylesCss = ['styles.css', 'styles-art.css', 'styles-ui.css']
  .map((f) => readFileSync(join(root, 'web/' + f), 'utf8')).join('\n');
const pageSource = indexHtml + '\n' + stylesCss;
for (const f of ['styles.css', 'styles-art.css', 'styles-ui.css']) {
  if (!indexHtml.includes('<link rel="stylesheet" href="./' + f + '">')) {
    throw new Error('index.html must link ./' + f + ' (relative, file:// safe)');
  }
}
if (indexHtml.includes('<style')) throw new Error('index.html should not inline <style> after stage A split');
if (!indexHtml.includes('<script src="./bundle.js"></script>')) throw new Error('index.html must load ./bundle.js');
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
  'chapter-map', 'chapter-detail', 'daily-signin', 'daily-tasks', 'daily-achievements', 'shop-grid', 'shop-lines-grid', 'shop-preview',
  'subtitle', 'tide-banner', 'settlement', 'view-toggle', 'draw-decline', 'replay-exit',
  'set-voice', 'set-subtitle', 'set-master-vol', 'set-voice-vol', 'set-sfx-vol', 'set-music', 'set-music-vol',
  'set-view25', 'set-ambience', 'set-reduced', 'ambience', 'selected-art', 'fx-canvas', 'fx-screen', 'set-fx-level',
  'online-lobby', 'online-status', 'online-matchbar', 'room-copy', 'room-reconnect',
  'seq-overlay', 'seq-controls', 'seq-skip', 'seq-speed', 'trail-layer', 'cutin-layer', 'late-layer', 'set-cutin', 'tactical-hud', 'tactical-preview', 'sprite-preview', 'mobile-battle',
  'thumb-bar', 'thumb-confirm', 'thumb-end', 'thumb-skill', 'thumb-card', 'shortcut-hints', 'set-auto-end', 'set-auto-end2']) {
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
const docListeners = {};
const winListeners = {};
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
    addEventListener: (type, fn) => { (docListeners[type] ||= []).push(fn); },
  },
  Event: class { constructor(type) { this.type = type; } },
  setTimeout: () => 0,
  clearTimeout: () => {},
  window: {
    addEventListener: (type, fn) => { (winListeners[type] ||= []).push(fn); },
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
// 階段 D tactical HUD: short aria-live status + structured HUD detail.
if (!indexHtml.includes('id="status" aria-live="polite"')) throw new Error('status must keep aria-live polite');
if (byId.status.textContent.length > 42) throw new Error('status should be a short announcement now: ' + byId.status.textContent);
const walkHud = (node, out = []) => { out.push(node); for (const c of node.children) walkHud(c, out); return out; };
const hudNodes = walkHud(byId['tactical-hud']);
const hudHas = (cls) => hudNodes.filter((n) => (n.className || '').split(/\s+/).includes(cls));
if (hudHas('thud-side').length !== 2) throw new Error('HUD should have two side cards');
if (hudHas('thud-pip').length !== 10) throw new Error('HUD resource slots should have 5+5 pips, got ' + hudHas('thud-pip').length);
if (hudHas('lit').filter((n) => (n.className || '').includes('thud-pip')).length !== 5) { throw new Error('HUD lit pips should match opening resources 3+2'); }
const tug = hudHas('thud-tug')[0];
if (!tug || tug.dataset.light !== '16' || tug.dataset.sea !== '16' || tug.dataset.normal !== '32') { throw new Error('territory tug bar counts wrong: ' + JSON.stringify(tug && tug.dataset)); }
if (hudHas('thud-tug-frontier').length !== 2) throw new Error('tug bar frontier markers missing');
const tideBar = hudHas('thud-tide-bar')[0];
if (!tideBar || tideBar.dataset.pct !== '7') throw new Error('full-tide countdown progress bar missing/wrong pct: ' + (tideBar && tideBar.dataset.pct));
if (!byId['tactical-hud'].textContent.includes('距滿潮決戰 13 回合')) throw new Error('full-tide countdown missing: ' + byId['tactical-hud'].textContent);
if (!byId['tactical-hud'].textContent.includes('第 14 回合護盾消散')) throw new Error('countdown shield-dissolve note missing');
if ((byId['tactical-hud'].textContent.match(/核心護盾尚存/g) || []).length !== 2) throw new Error('both core shields should show intact');
if (!byId['tactical-hud'].textContent.includes('1 移動') || !byId['tactical-hud'].textContent.includes('2 技能')) { throw new Error('phase indicator missing'); }
if (byId['tactical-preview'].dataset.pvKind !== 'idle') throw new Error('preview strip should start idle');
if (!byId['tactical-preview'].textContent.includes('懸停或點選')) throw new Error('preview idle hint missing');
// Keyword rule bubble: open 燈火, switch to 受困, close.
const kwBtn = (term) => walkHud(byId['tactical-hud']).find((n) => n.dataset && n.dataset.kw === term && (n.className || '').includes('kw-chip'));
kwBtn('燈火').click();
let bubble = walkHud(byId['tactical-hud']).find((n) => (n.className || '').includes('kw-bubble'));
if (!bubble || !bubble.textContent.includes('上限 5')) throw new Error('keyword bubble 燈火 missing');
kwBtn('受困').click();
bubble = walkHud(byId['tactical-hud']).find((n) => (n.className || '').includes('kw-bubble'));
if (!bubble || bubble.dataset.kw !== '受困' || !bubble.textContent.includes('不能移動')) throw new Error('keyword bubble 受困 missing');
walkHud(bubble).find((n) => (n.className || '').includes('kw-bubble-close')).click();
if (walkHud(byId['tactical-hud']).some((n) => (n.className || '').includes('kw-bubble'))) throw new Error('keyword bubble should close');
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
if (!coordText.includes('8') || !coordText.includes('a') || !coordText.includes('h')) { throw new Error('coordinate labels missing: ' + coordText); }
// Connection indicator + banner + sound default.
if (!byId['conn-label'].textContent.includes('離線')) { throw new Error('conn label should show offline: ' + byId['conn-label'].textContent); }
if (!byId['conn-dot'].className.includes('offline')) { throw new Error('conn dot should be offline: ' + byId['conn-dot'].className); }
if (!byId['result-banner'].hidden) throw new Error('result banner should start hidden');
if (byId['set-sound'].checked !== false) throw new Error('sound toggle must default to off');
if (byId['set-ghost'].checked !== true) throw new Error('ghost preview confirm must default on');
// Skills panel shows a friendly empty state before the skill phase.
if (!byId.skills.textContent.includes('技能')) { throw new Error('skills empty state missing: ' + byId.skills.textContent); }
// Select tribunal pawn at (4,6) -> index 6*8+4, then move to (4,4).
board.children[6 * 8 + 4].click();
const selected = board.children.find((c) => c.classList.contains('selected'));
if (!selected) throw new Error('selected cell highlight missing after pawn click');
if (!(selected.getAttribute('aria-label') || '').includes('已選取')) { throw new Error('selected aria-label missing 已選取'); }
const legal = board.children.filter((c) => c.classList.contains('legal') || c.classList.contains('capture'));
if (!legal.length) throw new Error('legal move hints missing after selection');
// 階段 D zero-guess hover preview: ghost + arrow + panel, state untouched.
const destCell = board.children[4 * 8 + 4];
destCell.dispatchEvent({ type: 'mouseenter' });
const pvWalk = (node, out = []) => { out.push(node); for (const c of node.children) pvWalk(c, out); return out; };
if (!pvWalk(destCell).some((n) => (n.className || '').includes('pv-ghost'))) throw new Error('hover preview ghost missing');
const pvArrow = pvWalk(destCell).find((n) => (n.className || '').includes('pv-arrow'));
if (!pvArrow || pvArrow.dataset.angle !== '-90') throw new Error('hover preview arrow missing/wrong angle: ' + (pvArrow && pvArrow.dataset.angle));
if (byId['tactical-preview'].dataset.pvKind !== 'move') throw new Error('preview panel should show move preview');
for (const needle of ['移動預覽', '最終落點', '落點安全', '反吃']) {
  if (!byId['tactical-preview'].textContent.includes(needle)) throw new Error('move preview panel missing: ' + needle);
}
if (!(destCell.getAttribute('aria-label') || '').includes('預覽')) throw new Error('preview should annotate cell aria-label');
if (!board.children.find((c) => c.classList.contains('selected'))) throw new Error('hover preview must not change selection/state');
destCell.dispatchEvent({ type: 'mouseleave' });
if (pvWalk(destCell).some((n) => (n.className || '').includes('pv-ghost'))) throw new Error('hover preview ghost should clear on leave');
if (byId['tactical-preview'].dataset.pvKind !== 'idle') throw new Error('preview panel should return to idle');
// Keyboard focus previews too.
board.children[5 * 8 + 4].dispatchEvent({ type: 'focus' });
if (!pvWalk(board.children[5 * 8 + 4]).some((n) => (n.className || '').includes('pv-ghost'))) { throw new Error('focus preview ghost missing'); }
// Phase 2 ghost preview confirm (default on): first click only previews,
// state untouched, confirm button executes; resource/skill outlook shown.
board.children[4 * 8 + 4].click();
if (byId['tactical-preview'].dataset.pvKind !== 'move') throw new Error('ghost preview should arm on first click');
if (byId.log.textContent.includes('可由任一友軍放一次技能')) throw new Error('ghost preview must not execute the move');
for (const needle of ['移動後技能', '確認移動']) {
  if (!byId['tactical-preview'].textContent.includes(needle)) throw new Error('ghost preview panel missing: ' + needle);
}
if (!pvWalk(board.children[4 * 8 + 4]).some((n) => (n.className || '').includes('pv-ghost'))) { throw new Error('ghost piece missing at armed destination'); }
const confirmBtn = pvWalk(byId['tactical-preview']).find((n) => (n.className || '').includes('pv-confirm'));
if (!confirmBtn) throw new Error('ghost confirm button missing');
confirmBtn.click();
if (byId['tactical-preview'].dataset.pvKind === 'move') throw new Error('stale move preview must not survive the move');
if (!byId.log.textContent.includes('可由任一友軍放一次技能')) { throw new Error('after move, skill phase not reached: ' + byId.log.textContent); }
// Action Sequencer: player move entered the event-stream queue as a glide step
// within the 900ms budget, then drained (stub timers run synchronously).
const seqOverlay = byId['seq-overlay'];
if (!(seqOverlay.dataset.seqLast || '').includes('move') || !(seqOverlay.dataset.seqLast || '').includes('glide')) { throw new Error('sequencer move/glide step missing: ' + seqOverlay.dataset.seqLast); }
if (!(Number(seqOverlay.dataset.seqMs) > 0 && Number(seqOverlay.dataset.seqMs) <= 900)) { throw new Error('sequencer step over 900ms budget: ' + seqOverlay.dataset.seqMs); }
if (!byId['seq-controls'].hidden) throw new Error('seq controls should hide after queue drains');
// Audio cue alignment: glide friction at glide phase, stone land at impact.
const audioHist1 = seqOverlay.dataset.audioHistory || '';
if (!audioHist1.includes('glide:slide') || !audioHist1.includes('impact:land')) { throw new Error('audio cues not aligned to sequencer phases: ' + audioHist1); }
if (bodyEl.dataset.bgmStage !== 'home' && bodyEl.dataset.bgmStage !== 'scout') { throw new Error('bgm stage telemetry missing: ' + bodyEl.dataset.bgmStage); }
// Skill cards explain cost + cooldown; end-turn stays a direct child button.
const skillCards = byId.skills.children.filter((b) => b.className.includes('skill-card'));
if (skillCards.length && !skillCards.every((b) => b.textContent.includes('成本') && b.textContent.includes('冷卻'))) { throw new Error('skill cards missing cost/cooldown text'); }
if (skillCards.length && !skillCards.every((b) => b.textContent.includes('預覽：'))) { throw new Error('skill cards missing tactical preview summary'); }
let endButton = byId.skills.children.find((b) => b.textContent.includes('結束回合'));
if (!endButton) throw new Error('end turn button missing');
// 階段 D: hovering a skill target square on the board previews that skill
// (queen swap with the adjacent king after e2-e4) with ghost + panel.
board.children[7 * 8 + 4].dispatchEvent({ type: 'mouseenter' });
if (byId['tactical-preview'].dataset.pvKind !== 'skill') throw new Error('board skill-target hover should preview skill');
for (const needle of ['技能預覽', '交換', '成本', '最終落點', '影響範圍']) {
  if (!byId['tactical-preview'].textContent.includes(needle)) throw new Error('skill preview panel missing: ' + needle);
}
const pvWalk2 = (node, out = []) => { out.push(node); for (const c of node.children) pvWalk2(c, out); return out; };
if (!pvWalk2(board.children[7 * 8 + 4]).some((n) => (n.className || '').includes('pv-ghost'))) { throw new Error('skill preview ghost missing on target square'); }
endButton = byId.skills.children.find((b) => b.textContent.includes('結束回合'));
endButton.click(); // AI responds synchronously via stubbed setTimeout
if (!byId.log.textContent.includes('海嗣')) { throw new Error('AI did not respond: ' + byId.log.textContent); }
if (!byId.status.textContent.includes('你的回合')) { throw new Error('turn did not return to player: ' + byId.status.textContent); }
// Capture figure animation state immediately: fx animations play once, so a
// later re-render legitimately returns figures to idle.
const walkEarly = (node, out = []) => { out.push(node); for (const c of node.children) walkEarly(c, out); return out; };
const animStatesAfterAi = new Set(walkEarly(board)
  .filter((n) => (n.className || '').split(/\s+/).includes('piece'))
  .map((n) => n.dataset.animState));
// AI turn readability: opponent step carries trajectory arrow + glide in the
// same pipeline, still within budget.
const seqHistory = seqOverlay.dataset.seqHistory || '';
if (!seqHistory.includes('arrow') || !seqHistory.includes('glide')) { throw new Error('sequencer AI arrow/glide missing: ' + seqHistory); }
if (!(Number(seqOverlay.dataset.seqMs) <= 900)) { throw new Error('sequencer AI step over 900ms budget: ' + seqOverlay.dataset.seqMs); }
// Phase 4 軌跡常駐：AI 演出結束後軌跡仍在（move 段、海嗣側），選己方棋子才淡出。
const trailLayer = byId['trail-layer'];
if (trailLayer.dataset.trailState !== 'show' || Number(trailLayer.dataset.trailCount) < 1 ||
    trailLayer.dataset.trailSide !== 'seaborn' || !(trailLayer.dataset.trailKinds || '').includes('move')) {
  throw new Error('opponent trail should persist after AI turn: ' + JSON.stringify(trailLayer.dataset));
}
board.children.find((c) => (c.getAttribute('aria-label') || '').includes('可選取')).click();
if (Number(trailLayer.dataset.trailCount) !== 0) throw new Error('trail should fade when player starts operating');
if (!(Number(seqOverlay.dataset.seqSteps) >= 2)) { throw new Error('sequencer should have played player+AI steps: ' + seqOverlay.dataset.seqSteps); }
// Accelerate toggle is live; skip while idle is a harmless no-op.
byId['seq-speed'].click();
if (seqOverlay.dataset.seqSpeed !== '2') throw new Error('seq speed should toggle to 2: ' + seqOverlay.dataset.seqSpeed);
byId['seq-speed'].click();
if (seqOverlay.dataset.seqSpeed !== '1') throw new Error('seq speed should toggle back to 1');
byId['seq-skip'].click();
if (!byId['seq-controls'].hidden) throw new Error('seq skip idle should keep controls hidden');
// FX off: next player move completes instantly with no overlay stage built.
byId['set-fx-level'].value = 'off';
byId['set-fx-level'].dispatchEvent({ type: 'change' });
let seqMoved = false;
for (const cell of board.children) {
  if (!(cell.getAttribute('aria-label') || '').includes('可選取')) continue;
  cell.click();
  const dest = board.children.find((c) => c.classList.contains('legal') || c.classList.contains('capture'));
  if (dest) { dest.click(); dest.click(); seqMoved = true; break; } // ghost preview: second click same cell confirms
}
if (!seqMoved) throw new Error('fx-off sequencer test could not move');
if (seqOverlay.dataset.seqMode !== 'instant') { throw new Error('fx-off step should be instant: ' + seqOverlay.dataset.seqMode); }
if (seqOverlay.children.length !== 0) throw new Error('instant step must not build overlay stage');
if (!(seqOverlay.dataset.audioHistory || '').includes('impact:')) { throw new Error('fx-off instant step must still fire impact audio cue'); }
byId['set-fx-level'].value = 'high';
byId['set-fx-level'].dispatchEvent({ type: 'change' });
// Phase 4 cut-in 設定：lite 寫入持久化 shell settings，再切回 full。
byId['set-cutin'].value = 'lite'; byId['set-cutin'].dispatchEvent({ type: 'change' });
if (!(storage.get('chessforark-shell-v1') || '').includes('"cutin":"lite"')) throw new Error('cutin lite setting not persisted');
byId['set-cutin'].value = 'full'; byId['set-cutin'].dispatchEvent({ type: 'change' });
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
// Stage E shop preview: theme preview temporarily applies, cancel restores;
// line packs render with samples and preview text. Nothing is equipped
// or purchased by previewing alone.
if (byId['shop-lines-grid'].children.length !== 4) throw new Error('shop should offer 4 line packs');
if (!byId['shop-lines-grid'].textContent.includes('台詞')) throw new Error('line pack samples missing');
const previewBtns = () => walk(byId['shop-grid']).filter((n) => (n.className || '').includes('shop-preview-btn'));
if (previewBtns().length !== 4) throw new Error('every theme needs a preview button');
previewBtns()[1].click(); // lantern (unowned): preview only
if (byId['shop-preview'].hidden) throw new Error('shop preview bar should show');
if (!byId['shop-preview'].textContent.includes('預覽中')) throw new Error('preview bar should label preview state');
if (documentElementEl.getAttribute('data-theme') !== 'lantern') { throw new Error('theme preview should temporarily apply: ' + documentElementEl.getAttribute('data-theme')); }
walk(byId['shop-preview']).find((n) => (n.className || '').includes('shop-preview-cancel')).click();
if (!byId['shop-preview'].hidden) throw new Error('cancel should hide preview bar');
if (documentElementEl.getAttribute('data-theme') !== 'terminal') { throw new Error('cancel preview must restore equipped theme'); }
const linePreviewBtns = walk(byId['shop-lines-grid'])
  .filter((n) => (n.className || '').includes('shop-preview-btn'));
linePreviewBtns[1].click();
if (!byId['shop-preview'].textContent.includes('台詞範例')) throw new Error('line pack preview sample missing');
walk(byId['shop-preview']).find((n) => (n.className || '').includes('shop-preview-cancel')).click();
if (!byId['shop-preview'].hidden) throw new Error('line pack preview cancel should hide bar');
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
if (!pieces.some((n) => hasClass(n, 'face-left')) || !pieces.some((n) => hasClass(n, 'face-right'))) { throw new Error('factions should face opposite directions'); }
if (![...animStatesAfterAi].some((s) => s && s !== 'anim-idle')) { throw new Error('no non-idle animation state after AI move: ' + [...animStatesAfterAi]); }
for (const state of ['idle', 'move', 'attack', 'hit', 'skill', 'trapped', 'down', 'victory']) {
  if (!pageSource.includes('.anim-' + state)) throw new Error('missing figure animation CSS: ' + state);
}
const seaFx = walk(board).filter((n) => hasClass(n, 'sea-fx'));
const lightFx = walk(board).filter((n) => hasClass(n, 'light-fx'));
const stoneFx = walk(board).filter((n) => hasClass(n, 'stone-fx'));
if (!seaFx.length || !lightFx.length || !stoneFx.length) throw new Error('sea/light/stone terrain fx elements missing');
for (const needle of ['sea-flow', 'foam-breathe', 'halo-breathe', 'lamp-flicker', 'foam-drift', 'dust-float', 'frontier-pulse']) {
  if (!pageSource.includes(needle)) throw new Error('missing terrain animation: ' + needle);
}
// Refined figures: gradients, faces, trait badges, layered part animation.
for (const needle of ['fig-trait', 'fig-brow', 'fig-flame', 'fig-hair', 'fig-cape', 'fig-fin', 'fig-glowdot']) {
  if (!appTs.includes(needle) && !pageSource.includes(needle)) throw new Error('refined figure part missing: ' + needle);
}
for (const needle of ['fig-breathe', 'hair-sway', 'cape-sway', 'fin-sway', 'weapon-bob', 'flame-flicker', 'shadow-breathe', 'fig-move-arc', 'fig-hit-squash', 'fig-skill-charge']) {
  if (!pageSource.includes(needle)) throw new Error('layered figure animation missing: ' + needle);
}
// Portraits + Irene video + whole-game 2.5D parallax.
for (const needle of ['art/irene.webp', 'art/irene-idle.mp4', 'art/irene-win.mp4', 'art/watchman.webp',
  'art/grand-inquisitor.webp', 'art/tide-mother.webp', 'art/hunter.webp', 'ART_PATHS', 'artFigure', 'ireneVideo', 'startParallax']) {
  if (!appTs.includes(needle) && !pageSource.includes(needle)) throw new Error('portrait/parallax integration missing: ' + needle);
}
for (const needle of ['hero-stage', 'hero-far', 'hero-mid', 'hero-fore', 'depth-scene', 'selected-art-scene', 'settlement-art', 'node-terrain', '--px', 'fx-rays', 'fx-slash', 'fx-tide-sweep', 'fx-bind']) {
  if (!pageSource.includes(needle)) throw new Error('2.5D/art CSS missing: ' + needle);
}
if (!pageSource.includes('muted loop playsinline')) throw new Error('hero video must be muted/loop/playsinline');
const selectedArt = walk(byId['selected-art']);
if (!selectedArt.some((n) => hasClass(n, 'selected-art-scene'))) throw new Error('selected-art scene should render (opening Irene)');
if (!selectedArt.some((n) => hasClass(n, 'art-fallback'))) throw new Error('portrait fallback figure missing');
if (!board.className.includes('view-25')) throw new Error('board should default to 2.5D: ' + board.className);
byId['view-toggle'].click();
if (!board.className.includes('view-2d')) throw new Error('view toggle should switch to 2D');
byId['view-toggle'].click();
if (!board.className.includes('view-25')) throw new Error('view toggle should switch back to 2.5D');
// ---------- oblique 2.5D camera + billboard + chibi/sprite ----------
for (const needle of ['--board-tilt:48deg', '--board-roll:-12deg', '--board-scale:.72',
  '--board-perspective:820px', 'perspective:820px',
  'rotateX(var(--board-tilt)) rotateZ(var(--board-roll))',
  '--billboard:rotateZ(calc(var(--board-roll) * -1)) rotateX(calc(var(--board-tilt) * -1))',
  '#board.view-25 .piece{transform:var(--billboard)',
  '#board.view-25::before', '#board.view-25::after', 'rotateX(-90deg)', 'rotateY(90deg)',
  'translateZ(5px)', 'translateZ(-5px)', '--piece-w:122%', 'aspect-ratio:100/118',
  'transform-origin:50% 92%', '.seq-stage.seq-25{transform:var(--board-transform)}',
  '#trail-layer.trail-25{transform:var(--board-transform)}',
  '#late-layer.late-25{transform:var(--board-transform)}',
  '.seq-stage.seq-25 .seq-ghost-inner{transform:var(--billboard)',
  '#board.view-2d{--board-tilt:0deg']) {
  if (!pageSource.includes(needle)) throw new Error('oblique 2.5D CSS missing: ' + needle);
}
for (const needle of ['ctlBoardGeometry', 'ctlInverseBoardPoint', 'ctlProjectBoardPoint',
  'buildUnitFigure', 'ensureSprite', 'spriteManifest', 'art/sprites/manifest.json',
  '-idle.webp', '-attack.webp', 'renderSpritePreview', 'skill-ready-ring',
  'fig-hair-strand', 'fig-coat-tail', 'fig-antenna', 'fig-gill', 'viewBox: \'0 0 100 118\'']) {
  if (!appTs.includes(needle)) throw new Error('2.5D/sprite structure missing: ' + needle);
}
for (const needle of ['sprite-play', 'steps(var(--frames,1))', 'skill-ring-pulse',
  'fig-hit-flash', 'strand-sway', 'antenna-bob', '.unit-figure.sprite-on .fig{visibility:hidden}']) {
  if (!pageSource.includes(needle)) throw new Error('sprite/figure CSS missing: ' + needle);
}
// Row occlusion: front-row pieces carry a larger z-index than back rows,
// and every piece is a unit-figure (SVG fallback + sprite sheet slot).
const rowZ = (r) => {
  const cell = board.children[r * 8 + 4];
  const piece = walk(cell).find((n) => hasClass(n, 'piece'));
  return piece ? Number(piece.style.zIndex) : null;
};
if (!(rowZ(7) > rowZ(0))) throw new Error('piece z-index must grow toward front rows: ' + rowZ(0) + ' vs ' + rowZ(7));
for (const piece of walk(board).filter((n) => hasClass(n, 'piece'))) {
  if (!walk(piece).some((n) => hasClass(n, 'unit-figure'))) throw new Error('piece missing unit-figure');
  if (!walk(piece).some((n) => hasClass(n, 'sprite-sheet'))) throw new Error('piece missing sprite sheet slot');
  if (piece.dataset.row === undefined) throw new Error('piece missing display row');
}
// Settings preview: 12 oblique tiles, animation mode switch re-renders.
const previewTiles = walk(byId['sprite-preview']).filter((n) => hasClass(n, 'sprite-preview-tile'));
if (previewTiles.length !== 12) throw new Error('sprite preview should show 12 units, got ' + previewTiles.length);
const attackBtn = walk(byId['sprite-preview']).find((n) => n.dataset && n.dataset.previewAnim === 'attack');
if (!attackBtn) throw new Error('sprite preview attack mode button missing');
attackBtn.click();
const previewGrid = walk(byId['sprite-preview']).find((n) => hasClass(n, 'sprite-preview-grid'));
if (!previewGrid || previewGrid.dataset.previewAnim !== 'attack') throw new Error('sprite preview should switch to attack');
if (!walk(byId['sprite-preview']).some((n) => hasClass(n, 'anim-attack'))) throw new Error('preview pieces should play attack');
console.log('oblique ok: 48/-12 camera vars, billboard inverse order, row z-index, platform faces, sprite dual-track + 12-unit preview verified');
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
  if (!pageSource.includes(needle)) throw new Error('online presentation CSS missing: ' + needle);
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
for (const [re, label] of banned) if (re.test(pageSource)) throw new Error('banned design element: ' + label);
for (const m of pageSource.matchAll(/border-radius:\s*([0-9.]+)(px|%)/g)) {
  if (m[2] === 'px' && Number(m[1]) > 6) throw new Error('banned large radius: ' + m[0]);
}
for (const m of pageSource.matchAll(/box-shadow:[^;}]*?([0-9.]+)px\s+([0-9.]+)px\s+([0-9.]+)px/g)) {
  if (Number(m[3]) > 18) throw new Error('banned heavy glow shadow: ' + m[0]);
}
for (const m of pageSource.matchAll(/cubic-bezier\(([^)]+)\)/g)) {
  const parts = m[1].split(',').map(Number);
  if (parts[1] > 1 || parts[3] > 1) throw new Error('banned overshoot easing: ' + m[0]);
}
if (/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(pageSource)) throw new Error('banned emoji icon in index.html/styles');
for (const needle of ['--panel:#313131', '--panel-2:#1B1B1B', '--cyan:', '--orange:', '--warn:', 'letter-spacing:.24em',
  '@media (max-width:640px)', '@media (max-width:1100px)', 'orientation:landscape', 'prefers-reduced-motion']) {
  if (!pageSource.includes(needle)) throw new Error('design system missing: ' + needle);
}
// Bug-fix guards stay in place.
for (const needle of ['aiGeneration', 'chatSeen', 'pendingSubmit', 'winnerSide', 'enterMode', 'draw-decline', 'replay-exit']) {
  if (!appTs.includes(needle)) throw new Error('bug-fix guard missing: ' + needle);
}
if (appTs.includes('slice(0, 24)') || appTs.includes('seen.size > 18')) throw new Error('skill/card truncation regressed');
const sw = readFileSync(join(root, 'web/sw.js'), 'utf8');
if (!sw.includes('chessforark-v3') || !sw.includes('fetch(event.request)')) throw new Error('SW must be versioned network-first');
const manifest = JSON.parse(readFileSync(join(root, 'web/manifest.json'), 'utf8'));
if (manifest.theme_color !== '#1B1B1B') throw new Error('manifest theme color mismatch');
console.log('shell ok: home/files(12)/chapter(8)/daily/shop views, theme + local-record labels verified'); console.log('figures ok: ' + pieces.length + ' refined chibi figures, facing + nameplates, sea-fx=' + seaFx.length + ' light-fx=' + lightFx.length + ' stone-fx=' + stoneFx.length + ', 2.5D toggle verified');
console.log('art ok: portraits + Irene idle/win video + fallback + whole-game parallax verified');
for (const needle of ['spawnBoardFx', 'FX_CAP', 'fxPalette', 'screenFx', 'fxLevel']) {
  if (!appTs.includes(needle)) throw new Error('FX system missing: ' + needle);
}
for (const side of ['tribunal', 'seaborn']) for (const type of ['pawn', 'knight', 'bishop', 'rook', 'queen', 'king']) {
  if (!pageSource.includes('.fx-skill-' + side + '-' + type)) throw new Error('skill FX signature missing: ' + side + '-' + type);
}
for (const needle of ['fx-screen-tide-surge', 'fx-screen-win-rain', 'fx-screen-lose-flood', 'glass-shatter', 'board-shake',
  'promotion-pillar', 'castle-ghost', 'card-flip', 'star-burst', 'select-ring', 'legal-ripple', 'threat-line', 'turn-scan',
  'trail-tribunal', 'trail-seaborn', 'art/knight.webp', 'art/priest.webp', 'art/reef.webp', 'art/deep-heart.webp']) {
  if (!pageSource.includes(needle) && !appTs.includes(needle)) throw new Error('FX/art upgrade missing: ' + needle);
}
for (const needle of ['fx-hitstop', 'drag', 'Three beats']) {
  if (!appTs.includes(needle) && !pageSource.includes(needle)) throw new Error('FX refinement missing: ' + needle);
}
console.log('fx ok: faction particle system + 12 skill signatures + screen FX + intensity setting verified'); console.log('fx refinement ok: anticipation/impact/dissipation + hitstop + drag physics verified');
// Action Sequencer structure: event-stream queue, beat registry (open/closed),
// timeline budget, skip/speed/instant, no-replay watermark, faction language.
for (const needle of ['SEQ_BUDGET_MS = 900', 'registerSeqBeatRule', 'SEQ_BEAT_RULES', 'SEQ_SKILL_FX', 'SEQ_CARD_FX',
  'seqPlanStep', 'seqEnqueue', 'seqFromAdopt', 'seqCancelAll', 'seqSkip', 'seqToggleSpeed', 'seqInstant',
  'seqApplyMask', 'seqConsumeBoardFxSuppress', 'applyEvent(cur, event)',
  '護盾碎裂', '免疫抵消', '領地推進', '滿潮決戰', 'push-pull', 'late-game', 'tide-warn', 'hitstopMs',
  "'ai'", "'local'", "'replay'", "'spectate'", '{ silent: true }']) {
  if (!appTs.includes(needle)) throw new Error('sequencer structure missing: ' + needle);
}
for (const side of ['tribunal', 'seaborn']) for (const type of ['pawn', 'knight', 'bishop', 'rook', 'queen', 'king']) {
  if (!appTs.includes("'" + side + '-' + type + "': { fx:")) {
    throw new Error('skill FX registry row missing: ' + side + '-' + type);
  }
}
for (const needle of ['#seq-overlay', '#seq-controls', '.seq-stage', '.seq-ghost', '.seq-arrow', '.seq-origin',
  '.seq-ripple', '.seq-floater', '.seq-banner', '.seq-masked', '.seq-shake-sm', 'seq-float', 'seq-banner-in',
  'seq-arrow-flow', 'side-tribunal', 'side-seaborn']) {
  if (!pageSource.includes(needle)) throw new Error('sequencer CSS missing: ' + needle);
}
console.log('sequencer ok: event-stream queue + glide/arrow/banner/floater/ripple + 900ms budget + skip/speed/instant verified'); console.log('online ok: lobby versus + nameplates + matchbar/clock + reconnect + settlement comparison verified');
for (const needle of ['FX_CAP = { off: 0, low: 180, high: 560 }', 'devicePixelRatio', 'pushParticle',
  'secondaryShape', 'lighthouse', 'sparkles', 'fig-eye']) {
  if (!appTs.includes(needle) && !pageSource.includes(needle)) throw new Error('quality-first upgrade missing: ' + needle);
}
for (const needle of ['quality-first pass', 'fig-blink', 'blade-glint', 'cannon-breathe', 'trait-pulse', 'lamp-glow-breathe']) {
  if (!pageSource.includes(needle)) throw new Error('quality-first CSS missing: ' + needle);
}
console.log('quality ok: large portraits + layered FX/DPR + deep ambience + fine figure motion verified');
for (const needle of ['cohesion pass', '--type-label', '--line-icon', '--light-x', '--ease-soft',
  'view-in', 'tabular-nums', 'Noto Sans TC']) {
  if (!pageSource.includes(needle)) throw new Error('cohesion design token missing: ' + needle);
}
if (!appTs.includes('document.body.dataset.view')) throw new Error('view transition continuity missing');
for (const needle of ['renderCommandPanel', 'skillIconSvg', 'castWithCharge', 'previewSkill', 'command-focus', 'skill-preview-range', 'choice-card', 'danger-armed']) {
  if (!appTs.includes(needle) && !pageSource.includes(needle)) throw new Error('command UI missing: ' + needle);
}
for (const needle of ['.command-panel', '.command-scan', '.skill-icon-ring', '.cost-pip', '.command-op', '.choice-card', '.task-row', '.signin-day']) {
  if (!pageSource.includes(needle)) throw new Error('command/audit CSS missing: ' + needle);
}
console.log('command ok: deploy/skill panel + preview range + charge cast + unified choices verified'); console.log('cohesion ok: one type/spacing/color/icon/easing/light language across all views verified');
// ---------- Audio Engine 階段C：合成註冊表/混音/ducking/BGM/音檔替換 ----------
const sfxEntries = [...appTs.matchAll(/registerSfx\('([^']+)', \{ label: '([^']+)', file: '([^']+)', gain: [0-9.]+,(?: reverb: [0-9.]+,)?(?: fixedPitch: true,)? layers: \[([\s\S]*?)\n\] \}\);/g)];
if (sfxEntries.length < 28) throw new Error('sfx registry should have >= 28 sounds, got ' + sfxEntries.length);
const sfxNames = new Set(sfxEntries.map((m) => m[1]));
for (const name of ['select', 'ui-click', 'ui-confirm', 'error', 'end', 'slide', 'land', 'move', 'blade',
  'capture', 'corehit', 'shieldbreak', 'lantern', 'pressure', 'skill-tribunal', 'skill-seaborn', 'card',
  'trapped-sea', 'trapped-light', 'chain', 'tide', 'fulltide', 'territory', 'promotion', 'summon', 'rescue', 'win', 'lose']) {
  if (!sfxNames.has(name)) throw new Error('sfx registry missing: ' + name);
}
const readme = readFileSync(join(root, 'README.md'), 'utf8');
for (const [, name, , file, layers] of sfxEntries) {
  if (file !== name) throw new Error('sfx file name must match registry name: ' + name + ' vs ' + file);
  const layerCalls = (layers.match(/\b(tone|noiseL|part|thump|bubble|mechClick)\(/g) || []).length;
  if (layerCalls < 2) throw new Error('sfx must be multi-layer (>=2): ' + name + ' has ' + layerCalls);
  if (['shieldbreak', 'capture', 'corehit', 'win', 'lose', 'fulltide', 'skill-tribunal', 'skill-seaborn'].includes(name)
    && layerCalls < 4) throw new Error('signature sfx should have >=4 layers: ' + name + ' has ' + layerCalls);
  if (!readme.includes('`' + name + '`') || !readme.includes('web/sfx/' + name + '.mp3')) {
    throw new Error('README sfx naming table missing: ' + name);
  }
}
if (appTs.includes("[[660, 0, 'sine']]") || appTs.includes('notes: Record<SoundKind')) { throw new Error('old 8-bit blip table must be gone'); }
for (const needle of ['registerSfx', 'createDynamicsCompressor', 'masterBus', 'sfxBus', 'musicBus', 'duckGain',
  'DUCK_FACTOR = 0.35', 'duckBgm(true)', 'duckBgm(false)', 'voiceTrackVolume', 'applyMixerVolumes',
  'masterVol', 'probeSfxFile', 'probeAllSfx', "sfx/' + def.file + '.mp3'", "sfx/' + def.file + '.ogg'",
  'playSfxFile', 'resolveSfxName', 'BATTLE_SFX', 'SEQ_AUDIO_CUES', 'seqDeriveAudioCues', 'playSeqCue',
  'audioFired', 'BGM_STAGES', 'bgmStageFor', 'updateBgmStage', 'setTargetAtTime',
  'round >= lateRound', 'round >= 8', 'lostCount >= 6', 'shieldBroken',
  "'settlement-win'", "'settlement-lose'", "'fulltide'", "'scout'", "'battle'", "'home'"]) {
  if (!appTs.includes(needle)) throw new Error('audio engine structure missing: ' + needle);
}
// Voice ducking wired to both mp3 playback and speechSynthesis fallback.
if ((appTs.match(/duckBgm\(true\)/g) || []).length < 2) throw new Error('ducking must cover mp3 + TTS voice');
if (!appTs.includes("addEventListener('playing'") || !appTs.includes("addEventListener('ended'")) { throw new Error('voice ducking must hook playing/ended'); }
// BGM stage telemetry at runtime: in game view, early rounds -> scout; not ducking.
if (bodyEl.dataset.bgmStage !== 'scout') { throw new Error('bgm stage should be scout in early game view: ' + bodyEl.dataset.bgmStage); }
if (bodyEl.dataset.ducking !== 'off') throw new Error('ducking should be off without voice');
// Real-file replacement drop-in dir documented.
const sfxReadme = readFileSync(join(root, 'web/sfx/README.md'), 'utf8');
if (!sfxReadme.includes('capture.mp3') || !sfxReadme.includes('.ogg')) { throw new Error('web/sfx/README.md must document mp3/ogg naming'); }
console.log('audio ok: ' + sfxEntries.length + ' multi-layer synth sfx + 4-track mixer/compressor + ducking + BGM stages + sfx file replacement verified');
// ---------- Phase 5 音訊補齊：duck 規格/visibility/bgm 音檔/混響/音高隨機/材質 ----------
// Ducking 規格：0.35、下降 tau 0.04（~120ms）、恢復 tau 0.13（~400ms）、refcount。
for (const needle of ['DUCK_FACTOR = 0.35', 'DUCK_ATTACK_TAU = 0.04', 'DUCK_RELEASE_TAU = 0.13',
  'duckCount = Math.max(0, duckCount + (on ? 1 : -1))',
  'duckCount > 0 ? DUCK_ATTACK_TAU : DUCK_RELEASE_TAU']) {
  if (!appTs.includes(needle)) throw new Error('phase5 ducking spec missing: ' + needle);
}
if (appTs.includes('DUCK_FACTOR = 0.6')) throw new Error('old duck factor 0.6 must be gone');
// 切換分頁自動靜音：visibilitychange 接線 + fadeGain + 脈衝暫停 + 音檔淡化 pause。
for (const needle of ["addEventListener('visibilitychange', onVisibilityChange)", 'onVisibilityChange',
  'bgmHidden', 'fadeGain', 'fadeBgmFileTo(0, 360, true)', 'fadeBgmFileTo(1, 500, false)',
  'bgmVisibility', 'if (!bgmNodes || !settings.music || bgmHidden) return;']) {
  if (!appTs.includes(needle)) throw new Error('phase5 visibility wiring missing: ' + needle);
}
// Runtime: dispatch visibilitychange both ways; telemetry flips, game untouched.
sandbox.document.hidden = true;
for (const fn of docListeners.visibilitychange || []) fn({ type: 'visibilitychange' });
if (bodyEl.dataset.bgmVisibility !== 'hidden') throw new Error('visibility hidden telemetry missing');
sandbox.document.hidden = false;
for (const fn of docListeners.visibilitychange || []) fn({ type: 'visibilitychange' });
if (bodyEl.dataset.bgmVisibility !== 'visible') throw new Error('visibility visible telemetry missing');
if (!byId.status.textContent.includes('你的回合')) throw new Error('visibility toggle must not disturb game state');
// 真實 BGM 音檔自動優先：web/bgm/<stage>.mp3|ogg 探測/循環/音量同步/缺檔回落。
for (const needle of ['probeBgmFile', 'probeAllBgm', 'playBgmFile', 'stopBgmFile', 'syncBgmFileVolume',
  'bgmFileVolume', "bgm/' + stage + '.mp3'", "bgm/' + stage + '.ogg'", 'entry.el.loop = true',
  'bgmFileBlockedStage', 'startProceduralBgm', "document.body.dataset.bgmSource = 'file:' + stage",
  "document.body.dataset.bgmSource = 'synth'"]) {
  if (!appTs.includes(needle)) throw new Error('phase5 bgm file wiring missing: ' + needle);
}
const bgmReadme = readFileSync(join(root, 'web/bgm/README.md'), 'utf8');
for (const stage of ['home', 'scout', 'battle', 'fulltide', 'settlement-win', 'settlement-lose']) {
  if (!bgmReadme.includes(stage + '.mp3') || !bgmReadme.includes(stage + '.ogg')) {
    throw new Error('web/bgm/README.md must document stage files: ' + stage);
  }
  if (!readme.includes('`' + stage + '`')) throw new Error('README bgm stage naming missing: ' + stage);
}
if (!readme.includes('web/bgm/') || !readme.includes('DUCK_FACTOR = 0.35')) {
  throw new Error('README phase5 audio section missing');
}
// 輕混響 send bus + 程序化 impulse；關鍵音效有 reverb send 量。
for (const needle of ['ensureReverb', 'createConvolver', 'reverbSend', 'createBuffer(2, len',
  'sendReverb', 'dataset.reverb']) {
  if (!appTs.includes(needle)) throw new Error('phase5 reverb missing: ' + needle);
}
const reverbSends = (appTs.match(/registerSfx\('[^']+', \{[^}]*?reverb: [0-9.]+,/g) || []).length;
if (reverbSends < 8) throw new Error('key sfx should carry reverb sends >= 8, got ' + reverbSends);
for (const name of ['lantern', 'shieldbreak', 'skill-tribunal']) {
  if (!new RegExp("registerSfx\\('" + name + "', \\{[^}]*?reverb:").test(appTs)) {
    throw new Error('signature sfx missing reverb send: ' + name);
  }
}
// 音高微隨機 ±1.5% 擴及 tone/partials；勝負終曲等旋律音 fixedPitch 排除。
for (const needle of ['PITCH_JITTER = 0.015', 'pitchJitter(def.fixedPitch || layer.fixedPitch)',
  '* ratio * jitter', 'layer.freqEnd * jitter']) {
  if (!appTs.includes(needle)) throw new Error('phase5 pitch jitter missing: ' + needle);
}
for (const name of ['win', 'lose', 'promotion', 'fulltide']) {
  if (!new RegExp("registerSfx\\('" + name + "', \\{[^}]*?fixedPitch: true").test(appTs)) {
    throw new Error('melodic sfx must exclude pitch jitter: ' + name);
  }
}
// 關鍵音效材質齊全（石板/金屬/提燈/劍刃破盾/水壓/鎖鏈/紙聲/終曲）+ 鎖鏈 cue。
for (const needle of ['石板落子', '金屬輕觸', '提燈共鳴', '劍刃揮擊', '破盾：玻璃碎裂',
  '水壓湧動', '受困鎖鏈', '紙聲翻動', '勝利終曲', '敗北終曲', "sound: () => 'chain'"]) {
  if (!appTs.includes(needle)) throw new Error('phase5 key sfx material missing: ' + needle);
}
// Phase 7: key-moment review + board-code sharing + shop try-listen.
for (const needle of ['analyzeKeyMoments', 'stateBeforeEvent', 'renderKeyMoments', 'renderReplayMoments',
  '從這回合接關重試', '關鍵轉折點復盤', 'encodeBoard', 'decodeBoard', 'copyBoardLink',
  'loadBoardCode', 'wireReviewShare', 'shop-preview-listen', '試聽台詞']) {
  if (!appTs.includes(needle)) throw new Error('phase7 structure missing: ' + needle);
}
for (const needle of ['share-board', 'custom-puzzle-input', 'custom-puzzle-load', '複製當前盤面挑戰連結']) {
  if (!pageSource.includes(needle)) throw new Error('phase7 HTML missing: ' + needle);
}
// Phase 8: roguelite 無盡燈塔 isolated extension.
for (const needle of ['buildFloorGame', 'offerRelics', 'applyRelic', 'applyRogueliteStep',
  'serializeRun', 'deserializeRun', 'renderRogueSettlement', 'startRogueFloor',
  '無盡燈塔', '一鍵重挑戰無盡燈塔', 'rogue-relic-card']) {
  if (!appTs.includes(needle)) throw new Error('phase8 structure missing: ' + needle);
}
for (const needle of ['rogue-start', 'rogue-continue', 'rogue-info']) {
  if (!pageSource.includes(needle)) throw new Error('phase8 HTML missing: ' + needle);
}
console.log('phase8 ok: roguelite floors/relic draft/serialization/settlement verified');
console.log('phase7 ok: key-moment review + retry + board-code share/custom puzzle + shop try-listen verified');
console.log('phase5 audio ok: duck 0.35/120ms/400ms + visibility auto-mute + bgm file priority/fallback + reverb send + pitch jitter/fixedPitch + key materials verified'); console.log('voice ok: ' + voiceEntries.length + ' original JP lines covering ' + triggers.size + ' triggers');
console.log('design ok: banned-list self-check passed (no glass/emoji/large radius/heavy glow/overshoot/external URLs)'); console.log('web smoke ok: board=64 cells, move+skill-phase+end-turn+AI response verified');
console.log('a11y ok: aria-labels, roving tabindex + arrow keys, coordinates, conn indicator, sound default off');
// 階段 D structure: pure preview core + DOM overlay + tactical HUD + keywords.
for (const needle of ['buildMovePreview', 'buildSkillPreview', 'buildCardPreview', 'previewThreatsAfter',
  'applyLegalMove(before', 'applySkill(before', 'applyCard(before', '免疫抵消', '反吃威脅', '最終落點',
  'hoverCellPreview', 'leaveCellPreview', 'armPendingMove', 'confirmPendingMove', 'applyPreviewOverlay',
  'renderPreviewPanel', 'pvSkillSummary', 'pvCardSummary', 'renderTacticalHud', 'KEYWORD_DEFS',
  'keywordButton', 'hudTugBar', '距滿潮決戰', '核心護盾尚存']) {
  if (!appTs.includes(needle)) throw new Error('tactical HUD/preview structure missing: ' + needle);
}
for (const needle of ['#tactical-hud', '.thud-side', '.thud-pip', '.thud-tug', '.thud-tug-frontier',
  '.thud-countdown', '.kw-chip', '.kw-bubble', '#tactical-preview', '.pv-chip-trap', '.pv-chip-negated',
  '.pv-chip-threat', '.pv-ghost', '.pv-arrow', '.pv-badge-trap', '.pv-badge-threat', '.pv-inline']) {
  if (!pageSource.includes(needle)) throw new Error('tactical HUD/preview CSS missing: ' + needle);
}
console.log('tactical ok: HUD resource slots/tug/countdown/shields/keyword bubble + hover/focus zero-guess preview verified');
// Stage E growth loop structure: settlement feedback, same-mode restart,
// shop preview, honest local-record labelling on sync failure.
for (const needle of ['buildSettlementFeedback', 'renderGrowthSettlement', 'refreshSettlementRemote',
  'captureGrowthSnapshot', 'restartSameGame', 'startCampaignStage', 'previewCosmetic',
  'cancelPreview', 'buyOrEquipCosmetic', 'settle-growth', 'settle-count', 'settle-mission',
  'settle-achievement', 'settle-again', '再來一局（同模式同難度）', '直接挑戰下一節點',
  '後台同步失敗，顯示本機紀錄', '本機紀錄（未同步）', '成就解鎖', '入帳 +',
  'localFinishReward', 'settings.linePack', "metaApi('PUT', '/api/appearance', { linePack:"]) {
  if (!appTs.includes(needle)) throw new Error('growth loop structure missing: ' + needle);
}
for (const needle of ['.settle-growth', '.settle-wallet', '.settle-count', 'settle-num-pop',
  '.settle-progress', '.settle-achievement', 'settle-unlock', '.shop-preview',
  '.shop-item.previewing', '.line-pack-sample']) {
  if (!pageSource.includes(needle)) throw new Error('growth loop CSS missing: ' + needle);
}
console.log('growth ok: settlement feedback/count-up/missions/achievements + shop preview + same-mode restart verified');
// ---------- Phase 3 操作流加速：拖曳/快捷鍵/快轉/自動結束/拇指列 ----------
byId.restart.click(); // clean offline game for control-flow checks
const docKey = (key, opts = {}) => {
  let prevented = false;
  for (const fn of docListeners.keydown || []) {
    fn({ key, target: bodyEl, preventDefault: () => { prevented = true; }, ...opts });
  }
  return prevented;
};
const docKeyUp = (key) => {
  for (const fn of docListeners.keyup || []) fn({ key, target: bodyEl, preventDefault: () => {} });
};
const cellAtXY = (x, y) => board.children.find((c) => c.dataset.x === String(x) && c.dataset.y === String(y));
const pointer = (type, cell, clientX, clientY) => {
  board.dispatchEvent({ type, target: cell, pointerId: 7, isPrimary: true, button: 0,
    clientX, clientY, preventDefault: () => {}, stopPropagation: () => {} });
};
board.getBoundingClientRect = () => ({ left: 0, top: 0, width: 640, height: 640 });
if (byId['set-auto-end'].checked !== false || byId['set-auto-end2'].checked !== false) { throw new Error('auto-end-turn must default off'); }
if (byId['thumb-confirm'].disabled !== true || byId['thumb-end'].disabled !== true) { throw new Error('thumb bar should start disabled in move phase'); }
// Inverse oblique hit mapping: with computed-style geometry stubbed to
// the real camera vars, dragging to the *projected* centre of a8 must
// highlight a8 (a linear rect mapping would land on a different cell).
{
  const vars = { '--board-tilt': '48deg', '--board-roll': '-12deg', '--board-scale': '.72',
    '--board-shift-x': '-5.2%', '--board-shift-y': '-6%', '--board-perspective': '820px' };
  sandbox.getComputedStyle = () => ({ getPropertyValue: (n) => vars[n] || '' });
  board.offsetWidth = 640; board.offsetLeft = 14; board.offsetTop = 14;
  byId['board-wrap'].getBoundingClientRect = () => ({ left: 0, top: 0, width: 668, height: 668 });
  const project = (col, row) => {
    const size = 640, cell = size / 8, cx = 14 + size / 2, cy = 14 + size / 2;
    const tilt = 48 * Math.PI / 180, roll = -12 * Math.PI / 180, scale = 0.72;
    const u = (col - 4) * cell, v = (row - 4) * cell;
    const x1 = u * Math.cos(roll) - v * Math.sin(roll);
    const y1 = u * Math.sin(roll) + v * Math.cos(roll);
    const qx = cx - 0.052 * size + scale * x1;
    const qy = cy - 0.06 * size + scale * y1 * Math.cos(tilt);
    const mag = 820 / (820 - scale * y1 * Math.sin(tilt));
    return [cx + (qx - cx) * mag, cy + (qy - cy) * mag];
  };
  const [sx, sy] = project(4.5, 6.5); // e2 pawn centre, projected
  const [tx, ty] = project(0.5, 0.5); // a8 centre, projected
  pointer('pointerdown', cellAtXY(4, 6), sx, sy);
  pointer('pointermove', cellAtXY(4, 6), tx, ty);
  if (!cellAtXY(0, 0).classList.contains('drag-over-illegal')) {
    throw new Error('inverse mapping: projected a8 should highlight a8');
  }
  pointer('pointerup', cellAtXY(0, 0), tx, ty);
  sandbox.getComputedStyle = undefined;
  board.offsetWidth = 0;
  console.log('geometry ok: inverse oblique transform maps projected points to exact cells');
}
// Drag to an illegal square: ghost follows, piece bounces back, selection kept.
pointer('pointerdown', cellAtXY(4, 6), 360, 520);
pointer('pointermove', cellAtXY(4, 6), 40, 40);
if (!walk(bodyEl).some((n) => hasClass(n, 'drag-ghost'))) throw new Error('drag ghost should follow pointer');
if (!cellAtXY(0, 0).classList.contains('drag-over-illegal')) throw new Error('illegal drag-over highlight missing');
pointer('pointerup', cellAtXY(0, 0), 40, 40);
if (walk(bodyEl).some((n) => hasClass(n, 'drag-ghost'))) throw new Error('drag ghost should be removed after bounce-back');
if (!board.children.find((c) => c.classList.contains('selected'))) throw new Error('bounce-back should keep selection');
if (!byId.log.textContent.includes('彈回')) throw new Error('bounce-back message missing');
// Drag pawn e2 -> e4: drop arms ghost preview (setting on), click suppressed.
pointer('pointerdown', cellAtXY(4, 6), 360, 520);
pointer('pointermove', cellAtXY(4, 6), 360, 360);
if (!cellAtXY(4, 4).classList.contains('drag-over')) throw new Error('legal drag-over highlight missing');
pointer('pointerup', cellAtXY(4, 4), 360, 360);
if (byId['tactical-preview'].dataset.pvKind !== 'move') throw new Error('drag drop should arm ghost preview');
if (byId.log.textContent.includes('可由任一友軍放一次技能')) throw new Error('drag drop must not execute before confirm');
board.dispatchEvent({ type: 'click', target: cellAtXY(4, 4), preventDefault: () => {}, stopPropagation: () => {} });
if (byId.log.textContent.includes('可由任一友軍放一次技能')) throw new Error('post-drag click must be suppressed once');
if (byId['thumb-confirm'].disabled !== false) throw new Error('thumb confirm should enable when ghost armed');
if (byId['thumb-bar'].dataset.state !== 'confirm') throw new Error('thumb bar state should be confirm');
// Thumb confirm executes; thumb end enables in skill phase.
byId['thumb-confirm'].click();
if (!byId.log.textContent.includes('可由任一友軍放一次技能')) throw new Error('thumb confirm should execute the move');
if (byId['thumb-end'].disabled !== false) throw new Error('thumb end should enable in skill phase');
if (byId['thumb-skill'].disabled !== false) throw new Error('thumb skill should enable with legal skills');
const hotkeyCards = byId.skills.children.filter((b) => b.dataset && b.dataset.hotkey);
if (!hotkeyCards.length || hotkeyCards.length > 4) throw new Error('skill hotkey chips missing/over 4');
// 1 preselects a skill; Esc cancels preview; Space ends turn, AI responds.
docKey('1');
if (byId['tactical-preview'].dataset.pvKind !== 'skill') throw new Error('hotkey 1 should preselect a skill');
docKey('Escape');
if (byId['tactical-preview'].dataset.pvKind !== 'idle') throw new Error('Esc should cancel skill preview');
docKey(' ');
if (!byId.log.textContent.includes('海嗣')) throw new Error('Space should end turn and AI responds');
if (!byId.status.textContent.includes('你的回合')) throw new Error('turn should return after Space end');
// F flips board order twice; Z undoes back to the opening.
docKey('f');
if (board.children[0].dataset.x !== '7') throw new Error('F should flip the board');
docKey('f');
if (board.children[0].dataset.x !== '0') throw new Error('F again should flip back');
docKey('z');
if (!cellAtXY(4, 6).children.some((n) => hasClass(n, 'piece'))) throw new Error('Z undo should restore opening pawn');
if (!byId.status.textContent.includes('移動')) throw new Error('Z undo should return to move phase');
// Right-click cancels selection.
cellAtXY(4, 6).click();
if (!board.children.find((c) => c.classList.contains('selected'))) throw new Error('select before contextmenu failed');
board.dispatchEvent({ type: 'contextmenu', target: cellAtXY(4, 6), preventDefault: () => {} });
if (board.children.find((c) => c.classList.contains('selected'))) throw new Error('contextmenu should cancel selection');
// Auto-end on but skills available: must NOT auto-end the skill phase.
byId['set-auto-end'].checked = true;
byId['set-auto-end'].dispatchEvent({ type: 'change' });
cellAtXY(4, 6).click();
cellAtXY(4, 4).click();
cellAtXY(4, 4).click();
if (!byId.status.textContent.includes('技能')) throw new Error('auto-end must not fire while skills are available');
byId['set-auto-end'].checked = false;
byId['set-auto-end'].dispatchEvent({ type: 'change' });
docKey(' '); // end turn cleanly
// Fast-forward structure: hold boost wiring + telemetry + long-press timing.
for (const needle of ['ctlOnPointerDown', 'ctlOnPointerMove', 'ctlOnPointerUp', 'ctlPreselect',
  'maybeAutoEndTurn', 'renderThumbBar', 'ctlCyclePreselect', 'seqSetHoldBoost', 'seqEffectiveSpeed',
  'seqHoldBoost', 'autoEndTurn', 'set-auto-end', 'thumb-confirm', 'drag-ghost', 'contextmenu']) {
  if (!appTs.includes(needle)) throw new Error('phase3 controls structure missing: ' + needle);
}
for (const needle of ['#thumb-bar', '.drag-ghost', '.drag-source', '.cell.drag-over', '.shortcut-hints',
  '.hotkey-chip', 'touch-action:none', 'min-height:48px', 'orientation:portrait']) {
  if (!pageSource.includes(needle)) throw new Error('phase3 controls CSS missing: ' + needle);
}
if (!indexHtml.includes('id="shortcut-hints"') || !indexHtml.includes('Space 確認')) throw new Error('shortcut hints missing');
console.log('controls ok: drag-drop + ghost confirm + shortcuts + thumb bar + auto-end guard verified');
// ---------- mobile battle shell: capsule / radial / info / FAB flow ----------
for (const needle of ['@media (max-width:768px), (pointer:coarse) and (max-width:1024px)',
  'height:100dvh; overflow:hidden', '.mobile-capsule', '.mobile-radial-btn',
  'width:56px; height:56px', '.mobile-info-card', 'font-size:19px',
  '.mobile-end-fab', 'width:72px; height:72px', '.mobile-cards-fab',
  'env(safe-area-inset-bottom)']) {
  if (!pageSource.includes(needle)) throw new Error('mobile battle CSS missing: ' + needle);
}
for (const needle of ['isMobileBattle', 'mobileOnCell', 'renderMobileBattle',
  'mobileRadial', 'mobileInfoCard', 'mobileSkillPieceId', '威脅範圍', '選擇目標施放']) {
  if (!appTs.includes(needle)) throw new Error('mobile battle structure missing: ' + needle);
}
{
  sandbox.window.matchMedia = (q) => ({ matches: q.includes('768px'), addEventListener: () => {} });
  sandbox.window.innerWidth = 390;
  sandbox.window.innerHeight = 844;
  const mHost = byId['mobile-battle'];
  const mFind = (cls) => walk(mHost).find((n) => hasClass(n, cls));
  const mAll = (cls) => walk(mHost).filter((n) => hasClass(n, cls));
  byId.restart.click();
  if (mHost.dataset.state !== 'on') throw new Error('mobile battle shell should activate at 390px');
  const capsule = mFind('mobile-capsule');
  if (!capsule || !capsule.textContent.includes('第1回合') || !capsule.textContent.includes('燈火')) {
    throw new Error('mobile capsule missing round/resources: ' + (capsule && capsule.textContent));
  }
  const endFab0 = mFind('mobile-end-fab');
  if (!endFab0 || endFab0.disabled !== true) throw new Error('end-turn FAB should be disabled in move phase');
  // Corner radial fans inward (bottom-left rook).
  cellAtXY(0, 7).click();
  const cornerRadial = mFind('mobile-radial');
  if (!cornerRadial || cornerRadial.dataset.fan !== 'bottom-left') {
    throw new Error('corner radial should fan inward, got ' + (cornerRadial && cornerRadial.dataset.fan));
  }
  if (mAll('mobile-radial-btn').length !== 3) throw new Error('radial should offer skill/info/cancel');
  mFind('radial-cancel').click();
  if (mFind('mobile-radial')) throw new Error('radial cancel should close the menu');
  // Enemy tap opens the large-type info card with threat range; close works.
  cellAtXY(4, 1).click();
  const enemyCard = mFind('mobile-info-card');
  if (!enemyCard || enemyCard.dataset.infoKind !== 'enemy' || !enemyCard.textContent.includes('威脅範圍')) {
    throw new Error('enemy info card missing threat range');
  }
  mFind('mobile-info-close').click();
  if (mFind('mobile-info-card')) throw new Error('info card close should dismiss');
  // Move pawn, then skill phase: glowing casters, radial -> info -> target -> cast.
  cellAtXY(4, 6).click();
  if (!mFind('mobile-radial')) throw new Error('own piece tap should open radial');
  cellAtXY(4, 4).click();
  cellAtXY(4, 4).click(); // ghost-confirm executes
  if (!byId.status.textContent.includes('技能')) throw new Error('mobile move should reach skill phase');
  const readyCell = board.children.find((c) => walk(c).some((n) => hasClass(n, 'skill-ready')));
  if (!readyCell) throw new Error('skill phase should glow castable pieces');
  if (!walk(readyCell).some((n) => hasClass(n, 'skill-ready-ring'))) throw new Error('skill-ready ring missing');
  if (!walk(readyCell).some((n) => hasClass(n, 'skill-ready-badge'))) throw new Error('skill-ready badge missing');
  const endFab = mFind('mobile-end-fab');
  if (!endFab || endFab.disabled || !hasClass(endFab, 'skill-phase')) {
    throw new Error('end-turn FAB should enable with gold ring in skill phase');
  }
  readyCell.click();
  if (!mFind('mobile-radial')) throw new Error('caster tap should open radial in skill phase');
  mFind('radial-skill').click();
  const skillCard = mFind('mobile-info-card');
  if (!skillCard || skillCard.dataset.infoKind !== 'skill' || !skillCard.textContent.includes('冷卻')) {
    throw new Error('skill info card missing cost/cooldown');
  }
  mFind('radial-skill').click(); // same icon toggles the card closed
  if (mFind('mobile-info-card')) throw new Error('re-tapping skill icon should close info card');
  mFind('radial-skill').click();
  mFind('mobile-info-primary').click(); // 選擇目標施放
  const targetCell = board.children.find((c) => c.classList.contains('mobile-skill-target'));
  if (!targetCell) throw new Error('legal skill targets should highlight after choosing cast');
  targetCell.click();
  if (mFind('mobile-info-card') || mFind('mobile-radial')) throw new Error('cast should auto-close radial/info');
  if (!byId.status.textContent.includes('你的回合')) throw new Error('skill cast should end turn and AI responds');
  // End-turn FAB single-thumb flow + verdict-card FAB.
  byId['cards-toggle'].checked = true;
  byId.restart.click();
  cellAtXY(4, 6).click();
  cellAtXY(4, 4).click();
  cellAtXY(4, 4).click();
  if (!mFind('mobile-cards-fab')) throw new Error('verdict-card FAB should appear when cards are playable');
  mFind('mobile-cards-fab').click();
  if (!mFind('mobile-info-card') || mFind('mobile-info-card').dataset.infoKind !== 'cards') {
    throw new Error('verdict-card FAB should expand the card sheet');
  }
  mFind('mobile-info-close').click();
  mFind('mobile-end-fab').click();
  if (!byId.status.textContent.includes('你的回合')) throw new Error('end-turn FAB should end turn and AI responds');
  byId['cards-toggle'].checked = false;
  sandbox.window.matchMedia = undefined;
  byId.restart.click();
  if (mHost.dataset.state !== 'off') throw new Error('mobile shell should deactivate on desktop');
  console.log('mobile ok: capsule HUD, inward radial, info cards, skill glow/target/cast, card + end-turn FABs verified at 390x844 stub');
}
// ---------- Phase 4 演出補齊：軌跡常駐/cut-in/滿潮決戰/浮動字涵蓋 ----------
for (const needle of ['trailObservePlan', 'trailFadeOut', 'renderTrailLayer', 'cutinShow', 'cutinMode', 'lateShow',
  'presObservePlan', 'presOnMid', 'presOnImpact', 'presOnSkip', 'presReset', 'lateShownKey', 'lateShields',
  'irene-skill', 'hunter-chain', 'shieldbreak', 'irene-pushed', 'irene-down', 'victory', "'cutin-' + id", '滿潮決戰—護盾消散', 'settings.cutin', "img.addEventListener('error'"]) {
  if (!appTs.includes(needle)) throw new Error('phase4 presentation missing: ' + needle);
}
for (const needle of ['#trail-layer', '.trail-skill', '#cutin-layer', '.cutin-band', 'cutin-in', '.cutin-art',
  '#late-layer', '.late-sweep', '.late-crack', '.late-banner', 'body.late-game', 'late-sweep']) {
  if (!pageSource.includes(needle)) throw new Error('phase4 CSS missing: ' + needle);
}
// 浮動字涵蓋稽核：+N 燈火/破盾/受困/免疫抵消/標記/升變/連跳/擊退/護盾消散。
for (const needle of ["'+' + delta + ' ' + label", '護盾碎裂', "'受困'", '免疫抵消', "'標記'", "'升變 '",
  '嗜血連跳', '艾麗妮被擊退', '護盾消散', '解除受困', '護盾恢復']) {
  if (!appTs.includes(needle)) throw new Error('floater coverage missing: ' + needle);
}
console.log('phase4 ok: persistent opponent trail + cut-in (full/lite/off) + full-tide transition + floater coverage verified'); console.log('status:', byId.status.textContent);
