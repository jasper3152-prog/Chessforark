// Symbol frontend with original CSS art. No images, no framework, zero dependencies.
// Bundled with the engine + AI by scripts/build-web.mjs into web/bundle.js.
// Modes: offline solo (file:// works), cloud solo (server save + server AI),
// online room (WebSocket, server validates every step).
import type { CardAction, Difficulty, GameEvent, GameState, Move, Side, SkillAction } from '../src/engine.ts';
import {
  CARD_COST, CARD_DEFS, PIECE_NAMES, SKILL_DEFS, TRAIT_NAMES, applyCard, applyEndTurn, applyMove, applySkill,
  createGame, getPiece, isTrapped, lateGameRoundFor, legalCards, legalMoves, legalSkills, mainThreat,
  pieceAt, replay, terrainCounts, willBeTrapped,
} from '../src/engine.ts';
import { aiProfileFor, aiTakeTurn } from '../src/ai.ts';
import { ACHIEVEMENTS, CAMPAIGN, PUZZLES, TUTORIAL, pickLine } from '../src/content.ts';

const SYMBOLS: Record<string, string> = {
  'tribunal-pawn': '守', 'tribunal-knight': '騎', 'tribunal-bishop': '審',
  'tribunal-rook': '燈', 'tribunal-queen': '艾', 'tribunal-king': '判',
  'seaborn-pawn': '幼', 'seaborn-knight': '獵', 'seaborn-bishop': '祭',
  'seaborn-rook': '礁', 'seaborn-queen': '潮', 'seaborn-king': '心',
};

type Mode = 'offline' | 'cloud' | 'online';
let mode: Mode = 'offline';
let mySide: Side = 'tribunal';
let state: GameState = createGame('normal');
let selected: string | null = null;
let message = '選一顆審判庭棋子移動。踏入海水會受困一回合。';
let token: string | null = null;
let gameId: string | null = null;
let seq = 0;
let roomCode: string | null = null;
let drawOfferBy: string | null = null;
let myUserId: string | null = null;
let socket: WebSocket | null = null;
let flipped = false;
let spectating = false;
let history: GameState[] = [];
let lineText = '';
let settings = {
  hints: true, lines: true, anim: true,
  voice: false, subtitle: true, voiceVol: 80, sfxVol: 70,
  music: false, musicVol: 50, view25: true, ambience: true, reduced: false,
  theme: 'terminal', userViewChoice: false,
};
let winnerSide: Side | null = null; // server winner (resign may not set state.winner)
let endReasonText: string | null = null;
let aiGeneration = 0; // bumped on restart/mode change; stale AI timers check it
let pendingSubmit = false; // one in-flight cloud/online step at a time
let pendingTimer: unknown = null;
const chatSeen = new Set<string>();
let fxPieceId: string | null = null;
let fxState = '';
let currentView = 'home';
let currentStageId: string | null = null;
let gameOverKey = '';
let shieldPrev: Record<string, boolean> = {};
let gameFinished = false;
let focusPos = { x: 4, y: 6 }; // roving tabindex anchor on the board
let cellEls: (HTMLElement | null)[][] = [];
let pendingFocus = false; // restore board focus after a click/keyboard-driven re-render
let lastFx: { x: number; y: number; kind: string } | null = null;
let fxFresh = false; // fx ring/pop plays once, not on every re-render
let lastTo: { x: number; y: number } | null = null;
let bannerKey = '';
let backendReady = false;
let socketOpen = false;
let socketClosed = false;
let soundOn = false; // WebAudio effects are opt-in, default off
let audioCtx: any = null;
let replayData: { difficulty: Difficulty; options: unknown; events: GameEvent[]; index: number } | null = null;
let tutorialStep = -1;
const TUTORIAL_TEXT = [
  '教學 1/4 移動：點選棋子再點亮起格。海水是敵對地板，踏入受困一回合但得 1 燈火。',
  '教學 2/4 技能：移動後任一友軍可放一次技能（燈火＋冷卻）。試著放一次。',
  '教學 3/4 領地：吃子、技能、潮汐一格一格推進領地。結束回合看海嗣行動。',
  '教學 4/4 擊破核心：護盾擋第一次攻擊。自由對弈，擊破深海之心。',
];
function say(trigger: string): void {
  if (settings.lines) lineText = '艾麗妮：「' + pickLine(trigger, state.turnIndex + state.round) + '」';
  playVoice(trigger);
}
function effectiveWinner(): Side | null { return winnerSide ?? state.winner; }
function isOver(): boolean { return gameFinished || state.phase === 'over'; }

const coordName = (x: number, y: number): string => 'abcdefgh'[x] + (8 - y);
const TERRAIN_LABEL: Record<string, string> = { light: '燈光地板', sea: '海水地板', normal: '普通石板地板' };
const sideLabel = (side: Side): string => (side === 'tribunal' ? '審判庭' : '海嗣');
const resourceLabel = (side: Side): string => (side === 'tribunal' ? '燈火' : '潮力');
/** Engine labels embed raw "x,y"; show chess coordinates instead. */
function displayLabel(label: string): string {
  return label.replace(/\b([0-7]),([0-7])\b/g, (_m, x, y) => coordName(Number(x), Number(y)));
}
function setFx(x: number, y: number, kind: string): void {
  lastFx = { x, y, kind };
  fxFresh = true;
}

type SoundKind = 'select' | 'move' | 'capture' | 'skill' | 'card' | 'trapped' | 'tide' | 'win' | 'lose' | 'error' | 'end';
/** Original synthesized blips (oscillator only, no audio assets). Silent unless enabled. */
function playSound(kind: SoundKind): void {
  if (!soundOn) return;
  try {
    const AC = (window as any).AudioContext || (window as any).webkitAudioContext;
    if (!AC) return;
    if (!audioCtx) audioCtx = new AC();
    if (audioCtx.state === 'suspended') void audioCtx.resume();
    const notes: Record<SoundKind, [number, number, string][]> = {
      select: [[660, 0, 'sine']],
      move: [[440, 0, 'sine'], [587, 0.07, 'sine']],
      capture: [[196, 0, 'sawtooth'], [147, 0.09, 'square']],
      skill: [[523, 0, 'sine'], [659, 0.07, 'sine'], [784, 0.14, 'sine']],
      card: [[784, 0, 'triangle'], [988, 0.09, 'triangle']],
      trapped: [[330, 0, 'triangle'], [262, 0.11, 'triangle']],
      tide: [[392, 0, 'sine'], [330, 0.13, 'sine'], [262, 0.26, 'sine']],
      win: [[523, 0, 'triangle'], [659, 0.12, 'triangle'], [784, 0.24, 'triangle'], [1047, 0.37, 'triangle']],
      lose: [[392, 0, 'triangle'], [330, 0.17, 'triangle'], [262, 0.34, 'triangle']],
      error: [[220, 0, 'square']],
      end: [[494, 0, 'sine']],
    };
    const now = audioCtx.currentTime;
    for (const [freq, delay, type] of notes[kind]) {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = type;
      osc.frequency.value = freq;
      const peak = (type === 'sine' || type === 'triangle' ? 0.055 : 0.028) * (settings.sfxVol / 70);
      gain.gain.setValueAtTime(0.0001, now + delay);
      gain.gain.exponentialRampToValueAtTime(peak, now + delay + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + delay + 0.22);
      osc.connect(gain).connect(audioCtx.destination);
      osc.start(now + delay);
      osc.stop(now + delay + 0.26);
    }
  } catch { /* sound is optional; never break the game for it */ }
}

function renderConn(): void {
  const dot = el('conn-dot');
  const label = el('conn-label');
  if (!dot || !label) return;
  let cls = 'offline';
  let text = '離線單人';
  if (mode === 'online') {
    if (socketOpen) { cls = 'online'; text = '連線房間 ' + (roomCode || ''); }
    else if (socketClosed) { cls = 'down'; text = '連線中斷'; }
    else { cls = 'waiting'; text = '連線中…'; }
  } else if (mode === 'cloud') { cls = 'cloud'; text = '雲端存檔'; }
  else if (backendReady) { cls = 'cloud'; text = '後台已連線 · 離線單人'; }
  dot.className = 'conn-dot ' + cls;
  label.textContent = text;
}

const boardEl = document.getElementById('board') as HTMLElement;
const statusEl = document.getElementById('status') as HTMLElement;
const skillsEl = document.getElementById('skills') as HTMLElement;
const logEl = document.getElementById('log') as HTMLElement;
const difficultyEl = document.getElementById('difficulty') as HTMLSelectElement;
const el = (id: string): HTMLElement | null => document.getElementById(id);

function describeMove(m: Move): string {
  const p = getPiece(state, m.pieceId);
  const name = p ? PIECE_NAMES[p.side][p.type] : m.pieceId;
  return name + ' ' + 'abcdefgh'[m.fromX] + (8 - m.fromY) + '→' + 'abcdefgh'[m.toX] + (8 - m.toY) +
    (m.captureId ? ' 吃子' : '') + (m.promoteTo ? ' 升變' : '');
}

function myTurn(): boolean {
  return !spectating && state.phase !== 'over' && state.turn === mySide;
}

function render(): void {
  const counts = terrainCounts(state);
  const threat = !effectiveWinner() && !isOver() ? mainThreat(state, mySide) : null;
  const modeLabel = mode === 'offline' ? '離線單人' : mode === 'cloud' ? '雲端存檔' : '連線房間 ' + roomCode;
  statusEl.textContent =
    modeLabel + '｜第 ' + state.round + ' 回合｜' +
    (isOver() ? (effectiveWinner() ? (effectiveWinner() === mySide ? '勝利' : '敗北') + '（' + (endReasonText || state.endReason || '') + '）' : '和局（' + (endReasonText || state.endReason || '') + '）')
      : myTurn() ? (state.phase === 'move' ? '你的回合：移動' : '你的回合：可放一次技能或結束回合')
      : mode === 'online' ? '等待對手' : '海嗣行動中') +
    '｜燈火 ' + state.resources.tribunal + '／潮力 ' + state.resources.seaborn +
    '｜燈光 ' + counts.light + ' 海水 ' + counts.sea +
    (state.pendingTide ? '｜領地預告 ' + 'abcdefgh'[state.pendingTide.x] + (8 - state.pendingTide.y) : '') +
    (threat && state.turn !== mySide ? '｜警告：' + describeMove(threat) : '');
  const moves = myTurn() && state.phase === 'move' && !spectating ? legalMoves(state) : [];
  const targets = selected ? moves.filter((m) => m.pieceId === selected) : [];
  boardEl.className = (settings.view25 && !settings.reduced ? 'view-25' : 'view-2d') +
    (settings.anim && !settings.reduced ? ' anim' : '') +
    (isOver() && effectiveWinner() ? (effectiveWinner() === mySide ? ' over-win' : ' over-lose') : '');
  applyBodyClasses();
  updateTideBanner();
  const banner = el('result-banner');
  if (banner) {
    if (isOver()) {
      const key = String(effectiveWinner()) + '|' + (endReasonText || state.endReason || '') + '|' + state.round;
      banner.hidden = false;
      banner.className = settings.anim && bannerKey !== key ? 'anim' : '';
      bannerKey = key;
      banner.textContent = (effectiveWinner()
        ? (effectiveWinner() === mySide ? '勝利 — 提燈未熄' : '敗北 — 深海暫勝')
        : '和局 — 潮汐退去') + ((endReasonText || state.endReason) ? '（' + (endReasonText || state.endReason) + '）' : '');
    } else {
      banner.hidden = true;
      banner.textContent = '';
      bannerKey = '';
    }
  }
  renderConn();
  boardEl.innerHTML = '';
  cellEls = Array.from({ length: 8 }, () => Array(8).fill(null));
  const showFx = fxFresh;
  const ys = flipped ? [7,6,5,4,3,2,1,0] : [0,1,2,3,4,5,6,7];
  const xs = flipped ? [7,6,5,4,3,2,1,0] : [0,1,2,3,4,5,6,7];
  for (let r = 0; r < 8; r++) {
    const y = ys[r];
    for (let c = 0; c < 8; c++) {
      const x = xs[c];
      const terrain = state.terrain[y][x];
      const cell = document.createElement('button');
      cell.className = 'cell terrain-' + terrain + ((x + y) % 2 ? ' dark' : '');
      cell.setAttribute('type', 'button');
      cell.dataset.x = String(x);
      cell.dataset.y = String(y);
      cell.tabIndex = x === focusPos.x && y === focusPos.y ? 0 : -1;
      // Territory seam: light/sea cell touching a different terrain.
      const frontier = [[1,0],[-1,0],[0,1],[0,-1]].some(([dx, dy]) => {
        const nx = x + dx; const ny = y + dy;
        return nx >= 0 && nx < 8 && ny >= 0 && ny < 8 && state.terrain[ny][nx] !== terrain;
      });
      if (frontier && terrain !== 'normal') cell.classList.add('frontier');
      const piece = pieceAt(state, x, y);
      const target = targets.find((m) => m.toX === x && m.toY === y);
      if (target && settings.hints) cell.classList.add(target.captureId ? 'capture' : 'legal');
      const isTide = !!(state.pendingTide && state.pendingTide.x === x && state.pendingTide.y === y);
      const isThreat = !!(threat && threat.toX === x && threat.toY === y);
      if (isTide) cell.classList.add('tide-warn');
      if (isThreat) cell.classList.add('threat');
      if (piece && piece.id === selected) cell.classList.add('selected');
      if (lastTo && lastTo.x === x && lastTo.y === y) cell.classList.add('last-to');
      if (showFx && lastFx && lastFx.x === x && lastFx.y === y) {
        cell.classList.add('fx-ring');
        cell.classList.add('fx-' + lastFx.kind);
      }
      if (terrain === 'sea' || terrain === 'light') {
        const fx = document.createElement('span');
        fx.className = terrain === 'sea' ? 'sea-fx' : 'light-fx';
        fx.setAttribute('aria-hidden', 'true');
        cell.appendChild(fx);
      }
      if (cell.style) cell.style.zIndex = String(r + 1);
      // Coordinates only on the displayed left file / bottom rank.
      if (c === 0) cell.classList.add('coord-left');
      if (r === 7) cell.classList.add('coord-bottom');
      if (c === 0) {
        const coord = document.createElement('span');
        coord.className = 'coord coord-rank';
        coord.setAttribute('aria-hidden', 'true');
        coord.textContent = String(8 - y);
        cell.appendChild(coord);
      }
      if (r === 7) {
        const coord = document.createElement('span');
        coord.className = 'coord coord-file';
        coord.setAttribute('aria-hidden', 'true');
        coord.textContent = 'abcdefgh'[x];
        cell.appendChild(coord);
      }
      const labelParts: string[] = [coordName(x, y), TERRAIN_LABEL[terrain]];
      if (piece) {
        const trapped = willBeTrapped(state, piece);
        const span = document.createElement('span');
        const animState = isOver() && effectiveWinner()
          ? (piece.side === effectiveWinner() ? 'anim-victory' : 'anim-down')
          : trapped ? 'anim-trapped'
          : showFx && fxPieceId === piece.id && fxState ? 'anim-' + fxState : 'anim-idle';
        span.className = 'piece ' + piece.side + ' p-' + piece.type + ' ' + animState +
          (piece.side === 'tribunal' && piece.type === 'queen' ? ' irene' : '') +
          (trapped ? ' trapped' : '') +
          ((piece.side === 'seaborn') !== flipped ? ' face-left' : ' face-right');
        span.setAttribute('aria-hidden', 'true');
        span.dataset.pieceId = piece.id;
        span.dataset.animState = animState;
        if (span.style && typeof span.style.setProperty === 'function') {
          let h = 0; for (const ch of piece.id) h = (h * 31 + ch.charCodeAt(0)) % 260;
          span.style.setProperty('--phase', '-' + (h / 100) + 's');
        }
        const figWrap = document.createElement('span');
        figWrap.className = 'fig-wrap';
        figWrap.appendChild(buildFigure(piece.side, piece.type));
        span.appendChild(figWrap);
        const plate = document.createElement('span');
        plate.className = 'nameplate';
        plate.textContent = SYMBOLS[piece.side + '-' + piece.type];
        span.appendChild(plate);
        cell.appendChild(span);
        const badge = (cls: string, text: string): void => {
          const b = document.createElement('span');
          b.className = 'badge ' + cls;
          b.setAttribute('aria-hidden', 'true');
          b.textContent = text;
          cell.appendChild(b);
        };
        if (trapped) badge('badge-trapped', '困');
        if (piece.marked) badge('badge-marked', '標');
        if (piece.type === 'king' && piece.shield) badge('badge-shield', '盾');
        if (piece.cooldown > 0) badge('badge-cooldown', '冷' + piece.cooldown);
        cell.title = PIECE_NAMES[piece.side][piece.type] + '｜' + TRAIT_NAMES[piece.trait];
        labelParts.push(sideLabel(piece.side) + PIECE_NAMES[piece.side][piece.type], TRAIT_NAMES[piece.trait]);
        if (trapped) labelParts.push('受困中，本回合不能移動也不能放技能');
        if (piece.marked) labelParts.push('已被標記');
        if (piece.type === 'king' && piece.shield) labelParts.push('核心護盾尚存');
        if (piece.cooldown > 0) labelParts.push('技能冷卻還剩 ' + piece.cooldown + ' 回合');
        if (piece.id === selected) labelParts.push('已選取');
        else if (myTurn() && state.phase === 'move' && piece.side === mySide && !isTrapped(state, piece)) labelParts.push('可選取');
      } else {
        labelParts.push('空格');
      }
      if (target) {
        const victim = target.captureId ? getPiece(state, target.captureId) : null;
        labelParts.push(victim ? '可吃掉' + PIECE_NAMES[victim.side][victim.type] : '可移動到此');
      }
      if (isTide) labelParts.push('潮汐預告：領地將推進至此');
      if (isThreat) labelParts.push('警告：對手主要威脅落點');
      cell.setAttribute('aria-label', labelParts.join('，'));
      if (piece && piece.id === selected) cell.setAttribute('aria-pressed', 'true');
      cell.addEventListener('click', () => { focusPos = { x, y }; pendingFocus = true; onCell(x, y); });
      cell.addEventListener('keydown', (e) => onCellKey(e, x, y));
      cellEls[y][x] = cell;
      boardEl.appendChild(cell);
    }
  }
  fxFresh = false;
  renderSkills();
  renderCards();
  const lineEl = el('line');
  if (lineEl) lineEl.textContent = lineText;
  const capEl = el('captured');
  if (capEl) {
    const dead = (side: Side): string => state.pieces
      .filter((q) => !q.alive && q.side === side)
      .map((q) => SYMBOLS[q.side + '-' + q.type]).join(' ');
    capEl.textContent = '吃子紀錄｜審判庭損失：' + (dead('tribunal') || '無') + '｜海嗣損失：' + (dead('seaborn') || '無');
  }
  const acceptBtn = el('draw-accept') as HTMLButtonElement | null;
  if (acceptBtn) acceptBtn.hidden = !(mode === 'online' && drawOfferBy && drawOfferBy !== myUserId);
  const declineBtn = el('draw-decline') as HTMLButtonElement | null;
  if (declineBtn) declineBtn.hidden = !(mode === 'online' && drawOfferBy && drawOfferBy !== myUserId);
  renderSettlement();
  renderSubtitle();
  logEl.textContent = message;
  if (pendingFocus) {
    pendingFocus = false;
    const cell = cellEls[focusPos.y] && cellEls[focusPos.y][focusPos.x];
    if (cell) cell.focus({ preventScroll: true });
  }
}

/** Arrow-key roving focus. Enter/Space keep native button activation (no double-fire). */
function onCellKey(e: KeyboardEvent, x: number, y: number): void {
  const raw: Record<string, [number, number]> = {
    ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
  };
  let nx = x;
  let ny = y;
  if (raw[e.key]) {
    const [dx, dy] = raw[e.key];
    nx = Math.max(0, Math.min(7, x + (flipped ? -dx : dx)));
    ny = Math.max(0, Math.min(7, y + (flipped ? -dy : dy)));
  } else if (e.key === 'Home') nx = flipped ? 7 : 0;
  else if (e.key === 'End') nx = flipped ? 0 : 7;
  else if (e.key === 'PageUp') ny = flipped ? 7 : 0;
  else if (e.key === 'PageDown') ny = flipped ? 0 : 7;
  else return;
  e.preventDefault();
  focusPos = { x: nx, y: ny };
  for (const row of cellEls) for (const cell of row) {
    if (cell) cell.tabIndex = cell === cellEls[ny][nx] ? 0 : -1;
  }
  const next = cellEls[ny][nx];
  if (next) next.focus({ preventScroll: true });
}

function emptyHint(parent: HTMLElement, text: string): void {
  const hint = document.createElement('div');
  hint.className = 'empty-hint';
  hint.textContent = text;
  parent.appendChild(hint);
}

function renderSkills(): void {
  skillsEl.innerHTML = '';
  skillsEl.className = settings.anim ? 'anim' : '';
  if (spectating) { emptyHint(skillsEl, '觀戰中（唯讀）：技能由對局雙方施放。'); return; }
  if (!myTurn() || state.phase !== 'skill') {
    emptyHint(skillsEl, isOver()
      ? '對局已結束。按「重開」再來一局，或載入回放覆盤。'
      : myTurn()
        ? '技能：先移動一顆棋子，移動後任一友軍可放一次技能（成本＋冷卻見卡片）。'
        : mode === 'online' ? '技能：等待對手行動中…' : '技能：海嗣行動中，稍候。');
    return;
  }
  const head = document.createElement('div');
  head.className = 'skills-head';
  const headTitle = document.createElement('span');
  headTitle.textContent = '技能階段';
  head.appendChild(headTitle);
  const headNote = document.createElement('span');
  headNote.className = 'head-note';
  headNote.textContent = '任一友軍放一次 · 現有' + resourceLabel(mySide) + ' ' + state.resources[mySide];
  head.appendChild(headNote);
  skillsEl.appendChild(head);
  const skills: SkillAction[] = legalSkills(state); // grouped + scrollable, never truncated
  if (!skills.length) {
    emptyHint(skillsEl, '目前沒有可用技能（' + resourceLabel(mySide) + '不足、全體冷卻中或受困）。可以直接結束回合。');
  }
  let lastPieceId = '';
  for (const skill of skills) {
    const piece = getPiece(state, skill.pieceId);
    if (skill.pieceId !== lastPieceId) {
      lastPieceId = skill.pieceId;
      const title = document.createElement('div');
      title.className = 'skill-group-title';
      title.textContent = (piece ? PIECE_NAMES[piece.side][piece.type] + ' ' + coordName(piece.x, piece.y) : skill.pieceId) +
        '「' + skill.skillName + '」';
      skillsEl.appendChild(title);
    }
    const btn = document.createElement('button');
    btn.className = 'skill-card';
    btn.setAttribute('type', 'button');
    const name = document.createElement('span');
    name.className = 'skill-name';
    name.textContent = displayLabel(skill.label);
    btn.appendChild(name);
    const meta = document.createElement('span');
    meta.className = 'skill-meta';
    meta.textContent = '成本 ' + resourceLabel(mySide) + ' ' + skill.cost + ' · 冷卻 ' + skill.cooldown + ' 回合';
    btn.appendChild(meta);
    if (piece) {
      const desc = document.createElement('span');
      desc.className = 'skill-desc';
      desc.textContent = SKILL_DEFS[piece.side][piece.type].desc;
      btn.appendChild(desc);
    }
    btn.setAttribute('aria-label', displayLabel(skill.label) + '，' + meta.textContent);
    btn.addEventListener('click', () => {
      pendingFocus = true;
      message = '技能：' + displayLabel(skill.label);
      submit({
        kind: 'skill', pieceId: skill.pieceId,
        targetPieceId: skill.targetPieceId || undefined,
        targetX: skill.targetX ?? undefined, targetY: skill.targetY ?? undefined,
      });
    });
    skillsEl.appendChild(btn);
  }
  const end = document.createElement('button');
  end.className = 'btn-primary';
  end.setAttribute('type', 'button');
  end.textContent = '結束回合（不放技能）';
  end.addEventListener('click', () => {
    pendingFocus = true;
    message = '回合結束。';
    submit({ kind: 'endTurn' });
  });
  skillsEl.appendChild(end);
}

function renderCards(): void {
  const cardsEl = el('cards');
  if (!cardsEl) return;
  cardsEl.innerHTML = '';
  cardsEl.className = settings.anim ? 'anim' : '';
  if (!state.cardsEnabled) return;
  if (!myTurn() || state.phase !== 'skill' || spectating) {
    emptyHint(cardsEl, '判令卡：移動後進入技能階段，可三選一打出一張（成本 ' + resourceLabel(mySide) + ' ' + CARD_COST + '）。');
    return;
  }
  const head = document.createElement('div');
  head.className = 'cards-head';
  const headTitle = document.createElement('span');
  headTitle.textContent = '判令卡 · 三選一';
  head.appendChild(headTitle);
  const headNote = document.createElement('span');
  headNote.className = 'head-note';
  headNote.textContent = '成本 ' + resourceLabel(mySide) + ' ' + CARD_COST + ' · 打出後結束本回合 · 現有 ' + state.resources[mySide] + ' · 無合法目標的卡不列出';
  head.appendChild(headNote);
  cardsEl.appendChild(head);
  const seen = new Set<string>();
  const cards: CardAction[] = [];
  for (const card of legalCards(state)) {
    const key = card.cardId + '|' + card.label;
    if (seen.has(key)) continue;
    seen.add(key);
    cards.push(card); // grouped + scrollable, never truncated
  }
  if (!cards.length) {
    emptyHint(cardsEl, '目前無可打出的判令卡（' + resourceLabel(mySide) + '不足或沒有合法目標）。可改放技能或結束回合。');
    return;
  }
  let lastCardId = '';
  for (const card of cards) {
    if (card.cardId !== lastCardId) {
      lastCardId = card.cardId;
      const def = CARD_DEFS.find((d) => d.id === card.cardId);
      const group = document.createElement('div');
      group.className = 'card-group';
      const name = document.createElement('span');
      name.className = 'card-name';
      name.textContent = card.cardName;
      group.appendChild(name);
      if (def) {
        const desc = document.createElement('span');
        desc.className = 'card-desc';
        desc.textContent = def.desc + '（成本 ' + resourceLabel(mySide) + ' ' + CARD_COST + '）';
        group.appendChild(desc);
      }
      cardsEl.appendChild(group);
    }
    const btn = document.createElement('button');
    btn.className = 'card-target';
    btn.setAttribute('type', 'button');
    const short = card.label.startsWith(card.cardName + '：')
      ? card.label.slice(card.cardName.length + 1) : card.label;
    btn.textContent = displayLabel(short);
    btn.setAttribute('aria-label', '打出判令卡 ' + displayLabel(card.label));
    btn.addEventListener('click', () => {
      pendingFocus = true;
      message = '判令卡：' + displayLabel(card.label);
      say('card');
      submit({
        kind: 'card', cardId: card.cardId,
        targetPieceId: card.targetPieceId || undefined,
        targetX: card.targetX ?? undefined, targetY: card.targetY ?? undefined,
      });
    });
    cardsEl.appendChild(btn);
  }
}

function onCell(x: number, y: number): void {
  if (pendingSubmit) { pendingFocus = false; message = '上一步還在同步中，稍候。'; render(); return; }
  if (!myTurn() || state.phase !== 'move') { pendingFocus = false; return; }
  const piece = pieceAt(state, x, y);
  if (selected) {
    const options = legalMoves(state).filter((m) => m.pieceId === selected && m.toX === x && m.toY === y);
    if (options.length) {
      const doMove = (move: Move): void => {
        message = describeMove(move) + '。可由任一友軍放一次技能。';
        fxPieceId = move.pieceId; fxState = move.captureId ? 'attack' : 'move';
        if (move.captureId) { say('capture'); bumpCounter('captures'); unlockFileForCapture(move.captureId); }
        else playVoice('move');
        lastTo = { x: move.toX, y: move.toY };
        setFx(move.toX, move.toY, move.captureId ? 'capture' : 'move');
        playSound(move.captureId ? 'capture' : 'move');
        selected = null;
        const choicesEl = el('choices');
        if (choicesEl) choicesEl.innerHTML = '';
        submit({
          kind: 'move', pieceId: move.pieceId, toX: move.toX, toY: move.toY,
          promoteTo: move.promoteTo || undefined,
          extraToX: move.extraToX ?? undefined, extraToY: move.extraToY ?? undefined,
        });
      };
      const distinct = options.filter((m, i) => options.findIndex((o) =>
        o.promoteTo === m.promoteTo && o.extraToX === m.extraToX && o.extraToY === m.extraToY) === i);
      if (distinct.length === 1) { doMove(distinct[0]); return; }
      // Promotion choice / hunter extra-step choice.
      const choicesEl = el('choices');
      if (choicesEl) {
        choicesEl.innerHTML = '';
        const label = document.createElement('span');
        label.className = 'choices-label';
        label.textContent = distinct[0].promoteTo ? '選擇升變：' : '獵手連跳落點：';
        choicesEl.appendChild(label);
        for (const move of distinct) {
          const btn = document.createElement('button');
          btn.className = 'btn-primary';
          btn.setAttribute('type', 'button');
          btn.textContent = move.promoteTo
            ? PIECE_NAMES[mySide][move.promoteTo]
            : move.extraToX === null ? '不連跳' : '連跳至 ' + 'abcdefgh'[move.extraToX] + (8 - (move.extraToY as number));
          btn.addEventListener('click', () => doMove(move));
          choicesEl.appendChild(btn);
        }
      }
      message = '請選擇。';
      pendingFocus = false;
      render();
      const firstChoice = choicesEl
        ? Array.from(choicesEl.children).find((b) => b.tagName.toLowerCase() === 'button')
        : null;
      if (firstChoice) (firstChoice as HTMLElement).focus({ preventScroll: true });
      return;
    }
  }
  if (piece && piece.side === mySide && !isTrapped(state, piece)) {
    selected = piece.id;
    message = PIECE_NAMES[mySide][piece.type] + '｜' + TRAIT_NAMES[piece.trait] + '。點亮起的格子移動。';
    playSound('select');
    playVoice('select');
  } else if (piece && piece.side === mySide && isTrapped(state, piece)) {
    message = PIECE_NAMES[mySide][piece.type] + '受困中，本回合不能移動也不能放技能。換一顆棋子，或等救援技能。';
    selected = null;
    playSound('error');
  } else if (selected) {
    selected = null;
    message = '那格不能移動，已取消選取。重新選一顆' + sideLabel(mySide) + '棋子。';
    playSound('error');
  } else if (piece) {
    message = sideLabel(piece.side) + PIECE_NAMES[piece.side][piece.type] + '｜' + TRAIT_NAMES[piece.trait] +
      '。這是對手棋子；先選你的棋子，亮起紅框時可吃掉它。';
  } else {
    message = '先選一顆' + sideLabel(mySide) + '棋子，亮起的格子就是可移動位置。';
  }
  render();
}

function maybeAi(): void {
  if (mode !== 'offline' || state.winner || state.turn !== 'seaborn') return;
  const gen = aiGeneration;
  const scheduledState = state;
  window.setTimeout(() => {
    // Race guard: restart / mode switch / undo bump aiGeneration and replace
    // state; a stale timer must never apply an AI turn to the new game.
    if (gen !== aiGeneration || state !== scheduledState) return;
    if (mode !== 'offline' || state.winner || state.turn !== 'seaborn') return;
    const prevTide = state.pendingTide;
    const profile = aiProfileFor(state.difficulty, 'seaborn');
    const result = aiTakeTurn(state, 20261225, profile.aggression, profile);
    state = result.state;
    message = result.move ? '海嗣：' + describeMove(result.move) + (result.skill ? '，技能 ' + displayLabel(result.skill.label) : '') : '海嗣無棋可下。';
    if (result.move) {
      fxPieceId = result.move.pieceId;
      fxState = result.move.captureId ? 'attack' : 'move';
      lastTo = { x: result.move.toX, y: result.move.toY };
      const mover = getPiece(state, result.move.pieceId);
      const trapped = !!(mover && willBeTrapped(state, mover));
      setFx(result.move.toX, result.move.toY, trapped ? 'trapped' : result.move.captureId ? 'capture' : 'move');
      playSound(trapped ? 'trapped' : result.move.captureId ? 'capture' : 'move');
    }
    if (result.skill) window.setTimeout(() => playSound('skill'), 190);
    if (prevTide && (!state.pendingTide || state.pendingTide.x !== prevTide.x || state.pendingTide.y !== prevTide.y)) {
      window.setTimeout(() => playSound('tide'), 340);
    }
    detectShieldBreak();
    if (state.phase === 'over') {
      gameFinished = true;
      message += state.winner === 'tribunal' ? '。審判庭勝利。' : state.winner ? '。海嗣勝利。' : '。和局。';
      say(state.winner === 'tribunal' ? 'win' : 'lose');
      playSound(state.winner === mySide ? 'win' : 'lose');
      onGameOver();
    }
    if (state.ireneDefeated) say('ireneDown');
    render();
  }, 250);
}

/** One entry point for every step: offline applies locally, cloud/online ask the server. */
function submit(event: GameEvent): void {
  if (pendingSubmit && mode !== 'offline') { message = '上一步還在同步中，稍候。'; render(); return; }
  selected = null;
  if (mode === 'offline') {
    const prevTide = state.pendingTide;
    let fxPos: { x: number; y: number } | null = null;
    if (event.kind === 'skill' || event.kind === 'card') {
      if (event.targetX !== undefined && event.targetY !== undefined) fxPos = { x: event.targetX, y: event.targetY };
      else {
        const tp = event.targetPieceId ? getPiece(state, event.targetPieceId)
          : event.kind === 'skill' ? getPiece(state, event.pieceId) : null;
        if (tp) fxPos = { x: tp.x, y: tp.y };
      }
    }
    if (event.kind === 'move') history.push(state);
    if (event.kind === 'move') state = applyMove(state, event);
    else if (event.kind === 'skill') state = applySkill(state, event);
    else if (event.kind === 'card') state = applyCard(state, event);
    else state = applyEndTurn(state);
    if (event.kind === 'move') {
      const mover = getPiece(state, event.pieceId);
      if (mover && willBeTrapped(state, mover)) {
        setFx(event.toX, event.toY, 'trapped');
        fxPieceId = event.pieceId; fxState = 'trapped';
        message += '踏入敵對地板，受困一回合（獲得 1 資源）。';
        playSound('trapped');
        say('trapped');
      }
    } else if (event.kind === 'skill' || event.kind === 'card') {
      if (fxPos) setFx(fxPos.x, fxPos.y, event.kind);
      if (event.kind === 'skill') {
        fxPieceId = event.pieceId; fxState = 'skill';
        bumpCounter('skills');
        say('skill');
      } else { bumpCounter('cards'); }
      playSound(event.kind);
    } else {
      playSound('end');
    }
    if (prevTide && (!state.pendingTide || state.pendingTide.x !== prevTide.x || state.pendingTide.y !== prevTide.y)) {
      if (event.kind === 'endTurn') setFx(prevTide.x, prevTide.y, 'tide');
      window.setTimeout(() => playSound('tide'), 300);
    }
    if (tutorialStep >= 0) {
      const checks = ['move', 'skill', 'endTurn', 'win'];
      if (event.kind === checks[tutorialStep] || (checks[tutorialStep] === 'win' && state.winner === 'tribunal')) {
        tutorialStep = Math.min(3, tutorialStep + 1);
        message = TUTORIAL_TEXT[tutorialStep];
      }
    }
    detectShieldBreak();
    if (state.phase === 'over') {
      gameFinished = true;
      message += state.winner === mySide ? '。對局結束，你獲勝。' : '。對局結束。';
      say(state.winner === mySide ? 'win' : 'lose');
      playSound(state.winner === mySide ? 'win' : 'lose');
      onGameOver();
    }
    if (state.ireneDefeated) say('ireneDown');
    render();
    maybeAi();
    return;
  }
  if (event.kind === 'skill' || event.kind === 'card') playSound(event.kind);
  else if (event.kind === 'endTurn') playSound('end');
  setPending(true);
  if (mode === 'online' && socket && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type: 'event', gameId, seq, event }));
    render();
    return;
  }
  api('POST', '/api/games/' + gameId + '/events', { seq, event })
    .then((data) => adoptGame(data.game))
    .catch((err) => { setPending(false); message = '後台拒絕：' + err.message + '（已重新載入棋局）'; playSound('error'); refreshGame(); });
  render();
}

function adoptGame(game: {
  id: string; seq: number; state: GameState; yourSide: Side | null;
  status: string; endReason: string | null; drawOfferBy: string | null;
  winnerSide?: Side | null; contentId?: string | null;
}): void {
  // Stale-response guard: an older seq for the same game never overwrites newer state.
  if (game.id === gameId && typeof game.seq === 'number' && game.seq < seq) return;
  const wasOver = isOver();
  setPending(false);
  gameId = game.id;
  seq = game.seq;
  state = game.state;
  if (game.yourSide) mySide = game.yourSide;
  drawOfferBy = game.drawOfferBy;
  winnerSide = game.winnerSide ?? state.winner ?? null;
  endReasonText = game.endReason ?? state.endReason ?? null;
  gameFinished = game.status === 'finished' || state.phase === 'over';
  if (game.contentId && game.contentId.startsWith('campaign:')) currentStageId = game.contentId.slice(9);
  selected = null;
  detectShieldBreak();
  if (gameFinished) {
    message = '對局結束（' + (endReasonText || '') + '）：' +
      (effectiveWinner() ? (effectiveWinner() === mySide ? '你獲勝。' : '對手獲勝。') : '和局。');
    if (!wasOver) {
      if (effectiveWinner()) playSound(effectiveWinner() === mySide ? 'win' : 'lose');
      say(effectiveWinner() === mySide ? 'win' : effectiveWinner() ? 'lose' : 'start');
      onGameOver();
    }
  }
  render();
}
function setPending(on: boolean): void {
  pendingSubmit = on;
  if (pendingTimer) { clearTimeout(pendingTimer as never); pendingTimer = null; }
  if (on && typeof setTimeout === 'function') {
    // Safety release: a lost response must not lock the board forever.
    pendingTimer = setTimeout(() => { pendingSubmit = false; pendingTimer = null; render(); }, 9000);
  }
}

function refreshGame(): void {
  if (!gameId) { render(); return; }
  api('GET', '/api/games/' + gameId).then((data) => adoptGame(data.game)).catch(() => render());
}

// ---- backend integration (only when served over http/https) ----
async function api(method: string, path: string, body?: unknown): Promise<any> {
  const res = await fetch(path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || ('HTTP ' + res.status));
  return data;
}

function enterMode(next: Mode, opts: { spectate?: boolean } = {}): void {
  // Every mode switch resets transient per-game UI state so nothing leaks
  // across modes (spectating flag, selection, replay, draw offer, pending lock).
  aiGeneration++;
  spectating = !!opts.spectate;
  selected = null;
  replayData = null;
  drawOfferBy = null;
  setPending(false);
  winnerSide = null;
  endReasonText = null;
  gameFinished = false;
  gameOverKey = '';
  fxPieceId = null; fxState = '';
  const exitBtn = el('replay-exit') as HTMLButtonElement | null;
  if (exitBtn) exitBtn.hidden = true;
  mode = next;
  const online = next === 'online';
  for (const id of ['room-ready', 'draw-offer', 'resign', 'go-offline']) {
    const btn = el(id) as HTMLButtonElement | null;
    if (btn) btn.hidden = !(online || id === 'go-offline' ? next !== 'offline' : false);
  }
  const resignBtn = el('resign') as HTMLButtonElement | null;
  if (resignBtn) resignBtn.hidden = next === 'offline';
  renderConn();
}

function connectSocket(): void {
  if (socket && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type: 'joinRoom', code: roomCode }));
    return;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  socketClosed = false;
  socket = new WebSocket(proto + '//' + window.location.host + '/ws?token=' + token);
  socket.addEventListener('open', () => {
    socketOpen = true;
    socketClosed = false;
    renderConn();
    socket?.send(JSON.stringify({ type: 'joinRoom', code: roomCode }));
  });
  socket.addEventListener('message', (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.type === 'room') {
      if (Array.isArray(msg.chat)) for (const entry of msg.chat) appendChat(entry);
      if (msg.game) adoptGame(msg.game);
      else {
        message = '房間 ' + msg.room.code + (msg.room.hasGuest ? '：對手已加入，雙方按「準備」開局。' : '：等待對手加入，把房間碼給對方。');
        render();
      }
    } else if (msg.type === 'chat') {
      appendChat(msg.chat);
    } else if (msg.type === 'game') {
      adoptGame(msg.game);
    } else if (msg.type === 'error') {
      message = '後台拒絕：' + msg.message;
      playSound('error');
      refreshGame();
    }
  });
  socket.addEventListener('close', () => {
    socketOpen = false;
    socketClosed = true;
    renderConn();
    if (mode === 'online') {
      message = '連線中斷，120 秒內重新整理或再按加入房間可回到原局。';
      render();
    }
  });
}

function appendChat(entry: { name: string; text: string; emote?: boolean; userId?: string; at?: number }): void {
  const log = el('chat-log');
  if (!log) return;
  const key = (entry.userId || entry.name) + '|' + (entry.at ?? '') + '|' + entry.text;
  if (entry.at !== undefined) {
    if (chatSeen.has(key)) return; // room history replay must not duplicate lines
    chatSeen.add(key);
  }
  const div = document.createElement('div');
  div.textContent = entry.name + '：' + (entry.emote ? '【' + entry.text + '】' : entry.text);
  log.appendChild(div);
}

async function startContent(content: string, label: string): Promise<void> {
  try {
    const data = await api('POST', '/api/games', { content });
    enterMode('cloud');
    currentStageId = content.startsWith('campaign:') ? content.slice(9) : null;
    showView('game');
    bumpCounter('plays');
    tutorialStep = content.startsWith('tutorial') ? 0 : -1;
    message = label + (tutorialStep === 0 ? '。' + TUTORIAL_TEXT[0] : '。進度會存雲端。');
    say('start');
    adoptGame(data.game);
  } catch (err) { message = '開始失敗：' + (err as Error).message; render(); }
}

async function loadContentPanels(): Promise<void> {
  try {
    const data = await api('GET', '/api/content');
    const puzzleSel = el('puzzle-select') as HTMLSelectElement | null;
    if (puzzleSel) {
      puzzleSel.innerHTML = '';
      for (const q of data.puzzles) {
        const opt = document.createElement('option');
        opt.value = q.id;
        opt.textContent = q.title + '（' + q.goalLabel + '）' +
          ((data.progress.puzzles || []).includes(q.id) ? ' ✓' : '');
        puzzleSel.appendChild(opt);
      }
    }
    const campaignSel = el('campaign-select') as HTMLSelectElement | null;
    if (campaignSel) {
      campaignSel.innerHTML = '';
      data.campaign.forEach((q: any, i: number) => {
        const opt = document.createElement('option');
        opt.value = q.id;
        opt.textContent = '第' + (i + 1) + '關 ' + q.title +
          ((data.progress.campaign || []).includes(q.id) ? ' ✓' : '');
        campaignSel.appendChild(opt);
      });
    }
    const info = el('content-info');
    if (info) {
      info.textContent = '每日挑戰：' + data.daily.date + ' 殘局 ' + data.daily.puzzleId +
        '｜已完成殘局 ' + (data.progress.puzzles || []).length + '/10、遠征 ' +
        (data.progress.campaign || []).length + '/8、每日 ' + (data.progress.daily || []).length + ' 次';
    }
    const panel = el('content-panel');
    if (panel) panel.hidden = false;
    const meta = el('meta-panel');
    if (meta) meta.hidden = false;
  } catch { /* offline */ }
}

async function initOnline(): Promise<void> {
  const panel = el('online-panel');
  if (!panel || typeof fetch !== 'function' || !window.location.protocol.startsWith('http')) return;
  try {
    token = window.localStorage.getItem('chessforark-token');
  } catch { token = null; }
  try {
    if (token) {
      const me = await api('GET', '/api/me').catch(() => null);
      if (!me) token = null;
      else myUserId = me.user.id;
    }
    if (!token) {
      const guest = await api('POST', '/api/guest', {});
      token = guest.token;
      myUserId = guest.user.id;
      try { window.localStorage.setItem('chessforark-token', token as string); } catch { /* private mode */ }
    }
    const me = await api('GET', '/api/me');
    myUserId = me.user.id;
    backendReady = true;
    panel.hidden = false;
    doctorName = me.user.displayName || 'Doctor';
    const account = el('account');
    if (account) {
      account.textContent = '帳號：' + me.user.displayName +
        (me.user.bound ? '（已綁定 Google）' : '（訪客；未綁定前清除瀏覽器資料會失去存檔）');
    }
    const googleStatus = await api('GET', '/api/auth/google/status').catch(() => ({ configured: false }));
    const bindBtn = el('bind-google') as HTMLButtonElement | null;
    if (bindBtn) bindBtn.hidden = !(googleStatus.configured && !me.user.bound);
    if (window.location.search.includes('bound=1')) message = 'Google 綁定完成，存檔與戰績已保留。';
    const saved = await api('GET', '/api/settings').catch(() => null);
    if (saved && saved.settings) {
      settings = { ...settings, ...saved.settings };
      const hints = el('set-hints') as HTMLInputElement | null;
      const lines = el('set-lines') as HTMLInputElement | null;
      const anim = el('set-anim') as HTMLInputElement | null;
      if (hints) hints.checked = settings.hints;
      if (lines) lines.checked = settings.lines;
      if (anim) anim.checked = settings.anim;
      const sound = el('set-sound') as HTMLInputElement | null;
      if (sound) sound.checked = soundOn;
      if (saved.settings.difficulty) difficultyEl.value = saved.settings.difficulty;
      applySettingsUI();
    }
    void loadContentPanels();
    void loadMetaRemote();
    render();
  } catch {
    // Backend unreachable: stay offline, do not pretend anything is synced.
    backendReady = false;
    message = '後台連不上，目前是離線單人（未同步）。棋局照常可玩。';
    render();
  }
}

function wireOnlineButtons(): void {
  el('cloud-new')?.addEventListener('click', async () => {
    try {
      const data = await api('POST', '/api/games', { difficulty: difficultyEl.value });
      enterMode('cloud');
      message = '雲端新局已建立，每一步自動存檔。';
      adoptGame(data.game);
    } catch (err) { message = '建立失敗：' + (err as Error).message; render(); }
  });
  el('cloud-continue')?.addEventListener('click', async () => {
    try {
      const list = await api('GET', '/api/games');
      const save = list.games.find((g: any) => g.mode === 'solo' && g.status === 'active');
      if (!save) { message = '沒有進行中的雲端存檔。'; render(); return; }
      const data = await api('GET', '/api/games/' + save.id);
      enterMode('cloud');
      message = '已接續雲端存檔。';
      adoptGame(data.game);
    } catch (err) { message = '讀取失敗：' + (err as Error).message; render(); }
  });
  el('room-create')?.addEventListener('click', async () => {
    try {
      const data = await api('POST', '/api/rooms', {});
      roomCode = data.room.code;
      enterMode('online');
      message = '房間碼 ' + roomCode + '，把碼給對手加入；你執審判庭。';
      connectSocket();
      render();
    } catch (err) { message = '開房失敗：' + (err as Error).message; render(); }
  });
  el('room-join')?.addEventListener('click', async () => {
    const input = el('room-code') as HTMLInputElement | null;
    const code = (input?.value || '').trim().toUpperCase();
    if (!code) { message = '請輸入房間碼。'; render(); return; }
    try {
      const data = await api('POST', '/api/rooms/' + code + '/join', {});
      roomCode = data.room.code;
      enterMode('online');
      message = '已加入房間 ' + roomCode + '，按「準備」開局。';
      connectSocket();
      render();
    } catch (err) { message = '加入失敗：' + (err as Error).message; render(); }
  });
  el('room-ready')?.addEventListener('click', async () => {
    try {
      const data = await api('POST', '/api/rooms/' + roomCode + '/ready', {});
      if (data.game) { message = '開局。'; adoptGame(data.game); }
      else { message = '已準備，等待對手準備。'; render(); }
    } catch (err) { message = '準備失敗：' + (err as Error).message; render(); }
  });
  el('draw-offer')?.addEventListener('click', async () => {
    try {
      await api('POST', '/api/rooms/' + roomCode + '/draw-offer', {});
      message = '已提出求和，等待對手同意。';
      render();
    } catch (err) { message = '求和失敗：' + (err as Error).message; render(); }
  });
  el('draw-accept')?.addEventListener('click', async () => {
    try {
      const data = await api('POST', '/api/rooms/' + roomCode + '/draw-accept', {});
      adoptGame(data.game);
    } catch (err) { message = '接受求和失敗：' + (err as Error).message; render(); }
  });
  el('resign')?.addEventListener('click', async () => {
    try {
      const data = await api('POST', '/api/games/' + gameId + '/resign', {});
      adoptGame(data.game);
    } catch (err) { message = '投降失敗：' + (err as Error).message; render(); }
  });
  el('bind-google')?.addEventListener('click', async () => {
    try {
      const data = await api('POST', '/api/auth/google/start', {});
      window.location.href = data.url;
    } catch (err) { message = '綁定失敗：' + (err as Error).message; render(); }
  });
  el('matchmake')?.addEventListener('click', async () => {
    try {
      const data = await api('POST', '/api/matchmaking', {});
      if (data.matched) {
        roomCode = data.room.code;
        enterMode('online');
        message = '配對成功，房間 ' + roomCode + '，你執海嗣。';
        connectSocket();
        adoptGame(data.game);
      } else {
        message = '配對中……有對手加入會自動開局，稍後再按一次查看。';
        const poll = window.setInterval(async () => {
          const st = await api('GET', '/api/matchmaking').catch(() => null);
          if (st && st.game) {
            window.clearInterval(poll);
            roomCode = st.room.code;
            enterMode('online');
            message = '配對成功，你執審判庭。';
            connectSocket();
            adoptGame(st.game);
          }
        }, 3000);
        window.setTimeout(() => window.clearInterval(poll), 120000);
        render();
      }
    } catch (err) { message = '配對失敗：' + (err as Error).message; render(); }
  });
  el('matchmake-ai')?.addEventListener('click', async () => {
    try {
      const data = await api('POST', '/api/matchmaking', { fillAi: true });
      if (data.aiFill) { enterMode('cloud'); message = 'AI 補位對局（困難）。'; adoptGame(data.game); }
      else if (data.matched) { roomCode = data.room.code; enterMode('online'); connectSocket(); adoptGame(data.game); }
    } catch (err) { message = '配對失敗：' + (err as Error).message; render(); }
  });
  el('room-spectate')?.addEventListener('click', async () => {
    const input = el('room-code') as HTMLInputElement | null;
    const code = (input?.value || '').trim().toUpperCase();
    if (!code) { message = '請輸入房間碼。'; render(); return; }
    try {
      const data = await api('GET', '/api/rooms/' + code + '/spectate');
      roomCode = code;
      enterMode('online', { spectate: true });
      message = '觀戰中（唯讀）。';
      if (socket && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: 'joinSpectate', code }));
      } else {
        const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        socketClosed = false;
        socket = new WebSocket(proto + '//' + window.location.host + '/ws?token=' + token);
        socket.addEventListener('open', () => {
          socketOpen = true;
          socketClosed = false;
          renderConn();
          socket?.send(JSON.stringify({ type: 'joinSpectate', code }));
        });
        socket.addEventListener('close', () => { socketOpen = false; socketClosed = true; renderConn(); });
        socket.addEventListener('message', (ev) => {
          const msg = JSON.parse(String(ev.data));
          if (msg.type === 'room' && msg.game) adoptGame(msg.game);
          if (msg.type === 'chat') appendChat(msg.chat);
        });
      }
      if (data.game) adoptGame(data.game); else render();
    } catch (err) { message = '觀戰失敗：' + (err as Error).message; render(); }
  });
  el('chat-send')?.addEventListener('click', () => {
    const input = el('chat-input') as HTMLInputElement | null;
    const text = (input?.value || '').trim();
    if (!text) { message = '請先輸入聊天內容再傳送。'; render(); return; }
    if (!socket || socket.readyState !== WebSocket.OPEN) {
      message = '尚未連上房間，聊天無法傳送。先開房間或加入房間。';
      render();
      return;
    }
    socket.send(JSON.stringify({ type: 'chat', text }));
    if (input) input.value = '';
  });
  if (typeof document.querySelectorAll === 'function') {
    document.querySelectorAll('.emote').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (socket && socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: 'emote', text: (btn as HTMLElement).dataset.emote }));
        }
      });
    });
  }
  el('tutorial-start')?.addEventListener('click', () => void startContent('tutorial:tutorial', '教學關開始'));
  el('puzzle-start')?.addEventListener('click', () => {
    const sel = el('puzzle-select') as HTMLSelectElement | null;
    if (sel) void startContent('puzzle:' + sel.value, '殘局挑戰開始');
  });
  el('campaign-start')?.addEventListener('click', () => {
    const sel = el('campaign-select') as HTMLSelectElement | null;
    if (sel) void startContent('campaign:' + sel.value, '潮汐遠征開始');
  });
  el('daily-start')?.addEventListener('click', () => void startContent('daily:today', '每日挑戰開始'));
  el('show-achievements')?.addEventListener('click', async () => {
    const data = await api('GET', '/api/achievements').catch(() => null);
    const info = el('meta-info');
    if (info && data) {
      info.textContent = data.achievements
        .map((a: any) => (a.unlockedAt ? '✓ ' : '○ ') + a.name + '：' + a.desc).join('｜');
    } else if (info) info.textContent = '成就載入失敗，後台可能暫時連不上，稍後再試。';
  });
  el('show-stats')?.addEventListener('click', async () => {
    const data = await api('GET', '/api/stats').catch(() => null);
    const info = el('meta-info');
    if (info && data) {
      info.textContent = '排名分 ' + data.rating + '｜總場 ' + data.total + ' 勝 ' + data.wins +
        ' 負 ' + data.losses + ' 和 ' + data.draws + '｜勝率 ' + Math.round(data.winRate * 100) +
        '%｜平均回合 ' + data.avgRounds.toFixed(1) + '｜常用技能 ' + JSON.stringify(data.skillUse);
    } else if (info) info.textContent = '個人統計載入失敗，後台可能暫時連不上，稍後再試。';
  });
  el('show-leaderboard')?.addEventListener('click', async () => {
    const data = await api('GET', '/api/leaderboard').catch(() => null);
    const info = el('meta-info');
    if (info && data) {
      info.textContent = data.leaderboard.length
        ? data.leaderboard.map((r: any, i: number) => (i + 1) + '. ' + r.displayName + ' ' + r.rating + '（' + r.wins + '/' + r.games + '）').join('｜')
        : '尚無排名資料。完成一場連線對局後就會出現。';
    } else if (info) info.textContent = '排行榜載入失敗，後台可能暫時連不上，稍後再試。';
  });
  el('replay-load')?.addEventListener('click', async () => {
    try {
      const list = await api('GET', '/api/games');
      const finished = list.games.find((g: any) => g.status === 'finished') || list.games[0];
      if (!finished) { message = '沒有可回放的棋局。'; render(); return; }
      const data = await api('GET', '/api/games/' + finished.id + '/replay');
      replayData = { difficulty: data.difficulty, options: data.options, events: data.events, index: data.events.length };
      state = data.finalState;
      spectating = true;
      winnerSide = null; endReasonText = null; gameFinished = state.phase === 'over';
      const exitBtn = el('replay-exit') as HTMLButtonElement | null;
      if (exitBtn) exitBtn.hidden = false;
      message = '回放：共 ' + data.events.length + ' 步，用上一步／下一步瀏覽。';
      render();
    } catch (err) { message = '回放載入失敗：' + (err as Error).message; render(); }
  });
  const replayStep = (delta: number): void => {
    if (!replayData) return;
    replayData.index = Math.max(0, Math.min(replayData.events.length, replayData.index + delta));
    state = replay(replayData.difficulty, replayData.events.slice(0, replayData.index), replayData.options as never);
    message = '回放第 ' + replayData.index + '/' + replayData.events.length + ' 步。';
    render();
  };
  el('replay-prev')?.addEventListener('click', () => replayStep(-1));
  el('replay-next')?.addEventListener('click', () => replayStep(1));
  el('go-offline')?.addEventListener('click', () => {
    enterMode('offline');
    mySide = 'tribunal';
    gameId = null;
    roomCode = null;
    currentStageId = null;
    state = createGame(difficultyEl.value as Difficulty);
    history = [];
    lastFx = null; lastTo = null; selected = null;
    message = '離線單人（未同步）。';
    render();
  });
}

el('flip')?.addEventListener('click', () => { flipped = !flipped; render(); });
el('undo')?.addEventListener('click', async () => {
  if (mode === 'offline') {
    const prev = history.pop();
    if (prev) { aiGeneration++; state = prev; gameFinished = false; winnerSide = null; endReasonText = null; gameOverKey = ''; lastFx = null; lastTo = null; selected = null; message = '已悔棋。'; render(); }
    else { message = '沒有可悔的棋。'; render(); }
    return;
  }
  if (mode === 'cloud' && gameId) {
    try {
      const data = await api('POST', '/api/games/' + gameId + '/undo', {});
      message = '已悔棋。';
      adoptGame(data.game);
    } catch (err) { message = '悔棋失敗：' + (err as Error).message; render(); }
  }
});
for (const [id, key] of [['set-hints', 'hints'], ['set-lines', 'lines'], ['set-anim', 'anim']] as const) {
  el(id)?.addEventListener('change', () => {
    const input = el(id) as HTMLInputElement;
    settings = { ...settings, [key]: input.checked };
    saveShellSettings();
    applySettingsUI();
    render();
  });
}
try { soundOn = window.localStorage?.getItem('chessforark-sound') === '1'; } catch { soundOn = false; }
const soundEl = el('set-sound') as HTMLInputElement | null;
if (soundEl) {
  soundEl.checked = soundOn;
  soundEl.addEventListener('change', () => {
    soundOn = soundEl.checked;
    try { window.localStorage?.setItem('chessforark-sound', soundOn ? '1' : '0'); } catch { /* private mode */ }
    if (soundOn) playSound('select');
  });
}
document.getElementById('restart')?.addEventListener('click', () => {
  if (mode === 'cloud') { el('cloud-new')?.dispatchEvent(new Event('click')); return; }
  if (mode === 'online') { message = '連線對局不能重開，請投降或開新房間。'; render(); return; }
  const cardsOn = (el('cards-toggle') as HTMLInputElement | null)?.checked;
  startOfflineGame(createGame(difficultyEl.value as Difficulty, cardsOn ? { cards: true, seed: Date.now() % 100000 } : {}));
  message = '新對局。選一顆審判庭棋子移動。';
  say('start');
  render();
});
difficultyEl.addEventListener('change', () => {
  if (mode !== 'offline') return;
  startOfflineGame(createGame(difficultyEl.value as Difficulty));
  message = '難度已切換，新對局開始。';
  render();
});


// ================= Shell: views, files, chapter, daily, shop, voice, ambience =================
// Defensive meta layer: /api/meta/* is being built on another track. Every call
// may 404; the shell then shows local records and says so. Never crash, never
// pretend local data is synced.
let doctorName = 'Doctor';
let metaRemoteOk = false;
let selectedFile = 'tribunal-queen';
let selectedStage = 'c1';
let subtitleText = '';
let lastVoiceAt = 0;
const voiceCooldownUntil: Record<string, number> = {};

interface LocalMeta {
  resources: { lampOil: number; verdictTicket: number; tideShard: number };
  stars: Record<string, number>;
  unlockedFiles: string[];
  taskClaimed: Record<string, string>;
  signinLast: string; signinStreak: number; signinClaimedDay: number;
  achievementsClaimed: string[];
  themesOwned: string[]; cosmeticsOwned: string[];
  counterDate: string;
  counters: { plays: number; wins: number; skills: number; captures: number; cards: number };
  totalWins: number; totalPlays: number;
  flags: Record<string, boolean>;
}
const META_KEY = 'chessforark-meta-v1';
const SHELL_KEY = 'chessforark-shell-v1';
function todayKey(): string {
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function defaultMeta(): LocalMeta {
  return {
    resources: { lampOil: 120, verdictTicket: 3, tideShard: 0 },
    stars: {}, unlockedFiles: ['tribunal-pawn', 'tribunal-knight', 'tribunal-bishop', 'tribunal-rook', 'tribunal-queen', 'tribunal-king'],
    taskClaimed: {}, signinLast: '', signinStreak: 0, signinClaimedDay: 0,
    achievementsClaimed: [], themesOwned: ['terminal'], cosmeticsOwned: [],
    counterDate: todayKey(), counters: { plays: 0, wins: 0, skills: 0, captures: 0, cards: 0 },
    totalWins: 0, totalPlays: 0, flags: {},
  };
}
let localMeta: LocalMeta = defaultMeta();
function loadLocalMeta(): void {
  try {
    const raw = window.localStorage?.getItem(META_KEY);
    if (raw) localMeta = { ...defaultMeta(), ...JSON.parse(raw) };
  } catch { localMeta = defaultMeta(); }
  if (localMeta.counterDate !== todayKey()) {
    localMeta.counterDate = todayKey();
    localMeta.counters = { plays: 0, wins: 0, skills: 0, captures: 0, cards: 0 };
  }
}
function saveLocalMeta(): void {
  try { window.localStorage?.setItem(META_KEY, JSON.stringify(localMeta)); } catch { /* private mode */ }
}
function bumpCounter(key: 'plays' | 'wins' | 'skills' | 'captures' | 'cards'): void {
  if (localMeta.counterDate !== todayKey()) loadLocalMeta();
  localMeta.counters[key]++;
  if (key === 'plays') localMeta.totalPlays++;
  if (key === 'wins') localMeta.totalWins++;
  saveLocalMeta();
  renderHome(); renderDaily();
}
function unlockFileForCapture(captureId: string): void {
  const victim = getPiece(state, captureId);
  if (!victim) return;
  const id = victim.side + '-' + victim.type;
  if (!localMeta.unlockedFiles.includes(id)) {
    localMeta.unlockedFiles.push(id);
    saveLocalMeta();
    renderFiles();
  }
}
async function metaApi(method: string, path: string, body?: unknown): Promise<any | null> {
  if (!window.location.protocol.startsWith('http') || typeof fetch !== 'function') return null;
  try {
    const data = await api(method, path, body);
    metaRemoteOk = true;
    return data;
  } catch { return null; }
}
async function loadMetaRemote(): Promise<void> {
  // Real backend (same snapshot): wallet/missions/checkin/shop/appearance/
  // campaign/codex/achievements. /api/meta/* kept as fallback assumption.
  const wallet = await metaApi('GET', '/api/wallet');
  if (wallet?.wallet) applyWallet(wallet.wallet);
  const missions = await metaApi('GET', '/api/missions');
  if (Array.isArray(missions?.missions)) remoteMissions = missions.missions;
  const checkin = await metaApi('GET', '/api/checkin');
  if (checkin?.checkin) {
    if (checkin.checkin.checkedInToday) localMeta.signinLast = todayKey();
    if (typeof checkin.checkin.streak === 'number') localMeta.signinStreak = checkin.checkin.streak;
    localMeta.signinClaimedDay = (localMeta.signinStreak % 7) || (checkin.checkin.checkedInToday ? 7 : 0);
  }
  const shop = await metaApi('GET', '/api/shop');
  if (shop) {
    applyWallet(shop.wallet);
    for (const item of shop.items || []) {
      const localId = THEME_FROM_BACKEND[item.id];
      if (localId && item.owned && !localMeta.themesOwned.includes(localId)) localMeta.themesOwned.push(localId);
    }
    const remoteTheme = shop.appearance?.theme && THEME_FROM_BACKEND[shop.appearance.theme];
    if (remoteTheme && localMeta.themesOwned.includes(remoteTheme)) settings.theme = remoteTheme;
  }
  const campaign = await metaApi('GET', '/api/campaign');
  if (campaign?.campaign?.stages) {
    for (const st of campaign.campaign.stages) {
      if (typeof st.stars === 'number') localMeta.stars[st.id] = Math.max(localMeta.stars[st.id] || 0, st.stars);
    }
  }
  const codex = await metaApi('GET', '/api/codex');
  const units = codex?.codex?.categories?.find((c: any) => c.id === 'units');
  if (units) {
    for (const item of units.items || []) {
      if (item.unlocked && !localMeta.unlockedFiles.includes(item.id)) localMeta.unlockedFiles.push(item.id);
    }
  }
  const achievements = await metaApi('GET', '/api/achievements');
  if (Array.isArray(achievements?.achievements)) remoteAchievements = achievements.achievements;
  if (!wallet && !missions) {
    // Fallback assumption if backend moves to /api/meta/* naming.
    const home = await metaApi('GET', '/api/meta/home');
    if (home) {
      if (home.doctor?.name) doctorName = home.doctor.name;
      if (home.resources) localMeta.resources = { ...localMeta.resources, ...home.resources };
      if (home.announcement) remoteAnnouncement = home.announcement;
    }
  }
  saveLocalMeta();
  applySettingsUI();
  renderShell();
}
let remoteAnnouncement: { title?: string; body?: string } | null = null;
let remoteMissions: any[] | null = null;
let remoteAchievements: any[] | null = null;
// Backend shop theme ids <-> local CSS theme ids.
const THEME_TO_BACKEND: Record<string, string> = {
  terminal: 'theme-lantern', lantern: 'theme-parchment', deepsea: 'theme-deep-sea', hazard: 'theme-full-tide',
};
const THEME_FROM_BACKEND: Record<string, string> = {
  'theme-lantern': 'terminal', 'theme-parchment': 'lantern', 'theme-deep-sea': 'deepsea', 'theme-full-tide': 'hazard',
};
function applyWallet(wallet: any): void {
  if (!wallet) return;
  if (typeof wallet.coins === 'number') localMeta.resources.lampOil = wallet.coins;
  if (typeof wallet.shards === 'number') localMeta.resources.tideShard = wallet.shards;
}

// ---------- settings persistence / body classes / theme ----------
function loadShellSettings(): void {
  try {
    const raw = window.localStorage?.getItem(SHELL_KEY);
    if (raw) settings = { ...settings, ...JSON.parse(raw) };
  } catch { /* defaults */ }
  // Performance degrade: weak device or OS reduced-motion -> 2D + no particles,
  // unless the player explicitly chose a view before.
  let osReduced = false;
  try { osReduced = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { osReduced = false; }
  const weak = typeof navigator !== 'undefined' && typeof navigator.hardwareConcurrency === 'number' && navigator.hardwareConcurrency <= 2;
  if (osReduced) settings.reduced = true;
  if ((weak || osReduced) && !settings.userViewChoice) { settings.view25 = false; settings.ambience = false; }
}
function saveShellSettings(): void {
  try { window.localStorage?.setItem(SHELL_KEY, JSON.stringify(settings)); } catch { /* private mode */ }
  // Backend settings whitelist: hints/lines/anim/sound/difficulty/volume only.
  if (token) void api('PUT', '/api/settings', { settings: {
    hints: settings.hints, lines: settings.lines, anim: settings.anim,
    sound: soundOn, difficulty: difficultyEl.value, volume: settings.sfxVol / 100,
  } }).catch(() => undefined);
}
function applyBodyClasses(): void {
  if (typeof document === 'undefined' || !document.body) return;
  const late = lateGameRoundFor(state.difficulty);
  const tideHigh = currentView === 'game' && !isOver() && state.round >= late - 3;
  document.body.className =
    (settings.anim && !settings.reduced ? 'anim' : '') +
    (settings.ambience && !settings.reduced ? '' : ' no-ambience') +
    (tideHigh ? ' tide-high' : '');
}
function applyTheme(): void {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.setAttribute('data-theme', settings.theme);
  }
}
function setChecked(id: string, on: boolean): void {
  const input = el(id) as HTMLInputElement | null;
  if (input) input.checked = on;
}
function applySettingsUI(): void {
  setChecked('set-hints', settings.hints); setChecked('set-hints2', settings.hints);
  setChecked('set-lines', settings.lines); setChecked('set-lines2', settings.lines);
  setChecked('set-anim', settings.anim); setChecked('set-anim2', settings.anim);
  setChecked('set-voice', settings.voice);
  setChecked('set-subtitle', settings.subtitle);
  setChecked('set-music', settings.music);
  setChecked('set-view25', settings.view25);
  setChecked('set-ambience', settings.ambience);
  setChecked('set-reduced', settings.reduced);
  const setRange = (id: string, v: number): void => {
    const input = el(id) as HTMLInputElement | null;
    if (input) input.value = String(v);
  };
  setRange('set-voice-vol', settings.voiceVol);
  setRange('set-sfx-vol', settings.sfxVol);
  setRange('set-music-vol', settings.musicVol);
  const toggle = el('view-toggle');
  if (toggle) {
    toggle.textContent = '視角：' + (settings.view25 ? '2.5D' : '2D');
    toggle.setAttribute('aria-pressed', settings.view25 ? 'true' : 'false');
  }
  applyTheme();
  applyBodyClasses();
}

// ---------- view switching ----------
function showView(name: string): void {
  currentView = name;
  for (const view of ['home', 'files', 'chapter', 'daily', 'game', 'settings']) {
    const section = el('view-' + view);
    if (section) section.className = 'view' + (view === name ? ' active' : '');
  }
  if (typeof document.querySelectorAll === 'function') {
    document.querySelectorAll('.nav-btn').forEach((btn) => {
      btn.setAttribute('aria-selected', (btn as HTMLElement).dataset.view === name ? 'true' : 'false');
    });
  }
  if (name === 'home') renderHome();
  if (name === 'files') renderFiles();
  if (name === 'chapter') renderChapter();
  if (name === 'daily') renderDaily();
  if (name === 'game') render();
  applyBodyClasses();
}
function startOfflineGame(next: GameState, stageId: string | null = null): void {
  enterMode('offline');
  mySide = 'tribunal';
  gameId = null; roomCode = null;
  currentStageId = stageId;
  state = next;
  history = [];
  lastFx = null; lastTo = null; selected = null;
  focusPos = { x: 4, y: 6 };
  shieldPrev = {};
  for (const p of state.pieces) if (p.type === 'king') shieldPrev[p.side] = p.shield;
  bumpCounter('plays');
  showView('game');
}

// ---------- original geometric mini figures ----------
function svgEl(tag: string, attrs: Record<string, string>, parent?: unknown): any {
  const node = typeof document.createElementNS === 'function'
    ? document.createElementNS('http://www.w3.org/2000/svg', tag)
    : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (parent) (parent as HTMLElement).appendChild(node);
  return node;
}
function buildFigure(side: Side, type: string): any {
  const svg = svgEl('svg', { viewBox: '0 0 100 100', class: 'fig', 'aria-hidden': 'true' });
  // Elliptical ground shadow (shape-coded base plate differs per faction).
  svgEl('ellipse', { cx: '50', cy: '92', rx: '30', ry: '6', class: 'fig-shadow' }, svg);
  if (side === 'tribunal') {
    svgEl('polygon', { points: '24,84 76,84 84,92 76,98 24,98 16,92', fill: '#1B1B1B', stroke: '#F5F5F2', 'stroke-width': '2' }, svg);
    svgEl('rect', { x: '42', y: '89', width: '16', height: '3', fill: '#F2C14E' }, svg);
  } else {
    svgEl('path', { d: 'M16 90 Q28 82 40 90 T64 90 T88 90 L84 97 Q50 103 20 97 Z', fill: '#0E323C', stroke: '#9FD8DE', 'stroke-width': '2', 'stroke-dasharray': '4 3' }, svg);
  }
  const body = svgEl('g', { class: 'fig-body' }, svg);
  if (side === 'tribunal') buildTribunalFigure(body, type);
  else buildSeabornFigure(body, type);
  return svg;
}
function buildTribunalFigure(g: any, type: string): void {
  const coat = type === 'queen' ? '#232323' : '#2E2E2E';
  const trim = type === 'queen' ? '#F2C14E' : '#F5F5F2';
  // Cloak / uniform silhouette.
  svgEl('path', { d: 'M34 88 L40 52 Q50 46 60 52 L66 88 Q50 93 34 88 Z', fill: coat, stroke: '#111111', 'stroke-width': '2' }, g);
  svgEl('path', { d: 'M50 52 L50 88', stroke: trim, 'stroke-width': '2.5' }, g);
  svgEl('rect', { x: '40', y: '68', width: '20', height: '4', fill: '#F2C14E' }, g);
  // Head.
  svgEl('circle', { cx: '50', cy: '38', r: '15', fill: '#EFD3B3', stroke: '#111111', 'stroke-width': '2' }, g);
  svgEl('circle', { cx: '45', cy: '38', r: '1.8', fill: '#1B1B1B' }, g);
  svgEl('circle', { cx: '55', cy: '38', r: '1.8', fill: '#1B1B1B' }, g);
  const lantern = (x: number, y: number, big = false): void => {
    const lg = svgEl('g', { class: 'fig-lantern' }, g);
    const w = big ? 15 : 11; const h = big ? 19 : 14;
    svgEl('path', { d: 'M' + x + ' ' + (y - 8) + ' L' + x + ' ' + y, stroke: '#8A6414', 'stroke-width': '2' }, lg);
    svgEl('rect', { x: String(x - w / 2), y: String(y), width: String(w), height: String(h), fill: '#2A200C', stroke: '#F2C14E', 'stroke-width': '2.5' }, lg);
    svgEl('circle', { cx: String(x), cy: String(y + h / 2), r: big ? '4.5' : '3.4', fill: '#FFE9A8' }, lg);
  };
  const rapier = (x1: number, y1: number, x2: number, y2: number): void => {
    svgEl('path', { d: 'M' + x1 + ' ' + y1 + ' L' + x2 + ' ' + y2, stroke: '#D8D8D2', 'stroke-width': '3', 'stroke-linecap': 'round' }, g);
    svgEl('path', { d: 'M' + (x1 - 4) + ' ' + (y1 + 4) + ' L' + (x1 + 4) + ' ' + (y1 - 4), stroke: '#F2C14E', 'stroke-width': '3' }, g);
  };
  if (type === 'pawn') {
    svgEl('path', { d: 'M34 40 Q36 20 50 20 Q64 20 66 40 L60 34 Q50 28 40 34 Z', fill: '#3A3A38', stroke: '#111111', 'stroke-width': '2' }, g);
    lantern(26, 62);
    rapier(64, 62, 80, 44);
  } else if (type === 'knight') {
    svgEl('path', { d: 'M35 38 Q36 20 50 20 Q64 20 65 38 L58 38 L58 30 L42 30 L42 38 Z', fill: '#4A4A46', stroke: '#111111', 'stroke-width': '2' }, g);
    svgEl('path', { d: 'M50 20 Q58 8 68 12 Q58 16 54 24 Z', fill: '#F2C14E' }, g);
    rapier(66, 66, 86, 34);
    svgEl('polygon', { points: '20,54 34,50 34,76 27,84 20,76', fill: '#313131', stroke: '#F5F5F2', 'stroke-width': '2' }, g);
  } else if (type === 'bishop') {
    svgEl('path', { d: 'M38 34 L50 8 L62 34 Q50 28 38 34 Z', fill: '#F5F5F2', stroke: '#111111', 'stroke-width': '2' }, g);
    svgEl('path', { d: 'M50 14 L50 28 M44 21 L56 21', stroke: '#F2C14E', 'stroke-width': '3' }, g);
    svgEl('path', { d: 'M74 88 L74 40', stroke: '#8A6414', 'stroke-width': '3.5' }, g);
    svgEl('polygon', { points: '74,26 82,38 74,50 66,38', fill: 'none', stroke: '#F2C14E', 'stroke-width': '2.5' }, g);
    lantern(26, 64);
  } else if (type === 'rook') {
    svgEl('path', { d: 'M34 34 L34 20 L42 20 L42 26 L48 26 L48 20 L56 20 L56 26 L62 26 L62 20 L68 20 L68 34 Q50 28 34 34 Z', fill: '#6E695E', stroke: '#111111', 'stroke-width': '2' }, g);
    svgEl('polygon', { points: '16,50 36,44 36,82 26,90 16,82', fill: '#313131', stroke: '#F2C14E', 'stroke-width': '2.5' }, g);
    lantern(78, 52, true);
  } else if (type === 'queen') {
    // Irene: black/white/gold, bob hair, lantern + rapier + hand cannon.
    svgEl('path', { d: 'M33 52 Q30 22 50 20 Q70 22 67 52 L60 52 Q62 34 50 32 Q38 34 40 52 Z', fill: '#1B1B1B', stroke: '#000000', 'stroke-width': '2' }, g);
    svgEl('path', { d: 'M40 52 L60 52 L56 60 L44 60 Z', fill: '#F5F5F2' }, g);
    svgEl('polygon', { points: '50,12 55,20 50,28 45,20', fill: '#F2C14E', stroke: '#8A6414', 'stroke-width': '1.5' }, g);
    lantern(22, 58, true);
    rapier(66, 60, 88, 30);
    svgEl('rect', { x: '60', y: '70', width: '16', height: '7', fill: '#4A4A46', stroke: '#111111', 'stroke-width': '2', transform: 'rotate(-18 68 73)' }, g);
  } else { // king: grand inquisitor
    svgEl('path', { d: 'M36 36 L42 12 L50 24 L58 12 L64 36 Q50 29 36 36 Z', fill: '#1B1B1B', stroke: '#F2C14E', 'stroke-width': '2.5' }, g);
    svgEl('circle', { cx: '50', cy: '20', r: '3.5', fill: '#F2C14E' }, g);
    svgEl('path', { d: 'M30 88 Q26 58 38 50 L34 88 Z M70 88 Q74 58 62 50 L66 88 Z', fill: '#3A3A38' }, g);
    lantern(24, 54, true);
    svgEl('path', { d: 'M78 88 L78 36', stroke: '#8A6414', 'stroke-width': '3.5' }, g);
    svgEl('circle', { cx: '78', cy: '30', r: '7', fill: 'none', stroke: '#F2C14E', 'stroke-width': '2.5' }, g);
  }
}
function buildSeabornFigure(g: any, type: string): void {
  const skin = '#2E7F8F'; const dark = '#164E5E'; const pale = '#9FD8DE';
  const tentacle = (x: number, flip: number): void => {
    const tg = svgEl('g', { class: 'fig-tentacle' }, g);
    svgEl('path', { d: 'M' + x + ' 74 Q' + (x + 10 * flip) + ' 84 ' + (x + 4 * flip) + ' 92 Q' + (x - 2 * flip) + ' 96 ' + (x - 6 * flip) + ' 90',
      fill: 'none', stroke: dark, 'stroke-width': '5', 'stroke-linecap': 'round' }, tg);
  };
  const eyes = (y = 42): void => {
    svgEl('circle', { cx: '44', cy: String(y), r: '2.4', fill: '#EAFBFC' }, g);
    svgEl('circle', { cx: '56', cy: String(y), r: '2.4', fill: '#EAFBFC' }, g);
  };
  if (type === 'pawn') {
    svgEl('path', { d: 'M32 84 Q28 48 50 44 Q72 48 68 84 Q50 90 32 84 Z', fill: skin, stroke: dark, 'stroke-width': '2' }, g);
    svgEl('path', { d: 'M50 44 Q46 30 36 28 Q46 24 52 34 Q58 24 66 28 Q56 32 54 44 Z', fill: pale }, g);
    eyes(60); tentacle(34, -1); tentacle(66, 1);
  } else if (type === 'knight') {
    svgEl('path', { d: 'M34 86 Q30 50 50 44 Q70 50 66 86 Q50 92 34 86 Z', fill: dark, stroke: '#0B303C', 'stroke-width': '2' }, g);
    svgEl('path', { d: 'M50 44 Q40 18 22 16 Q38 30 40 46 Z M50 44 Q60 18 78 16 Q62 30 60 46 Z', fill: skin, stroke: dark, 'stroke-width': '2' }, g);
    eyes(58);
    svgEl('path', { d: 'M66 62 L86 50 M66 70 L88 66', stroke: pale, 'stroke-width': '4', 'stroke-linecap': 'round' }, g);
    tentacle(34, -1);
  } else if (type === 'bishop') {
    svgEl('path', { d: 'M32 86 Q30 40 50 34 Q70 40 68 86 Q50 92 32 86 Z', fill: dark, stroke: '#0B303C', 'stroke-width': '2' }, g);
    svgEl('path', { d: 'M36 44 Q50 26 64 44 Q58 36 50 38 Q42 36 36 44 Z', fill: '#0E323C' }, g);
    eyes(50);
    tentacle(42, -1); tentacle(50, 1); tentacle(58, -1);
    svgEl('path', { d: 'M76 88 L76 44', stroke: pale, 'stroke-width': '3' }, g);
    svgEl('circle', { cx: '76', cy: '38', r: '6', fill: 'none', stroke: pale, 'stroke-width': '2.5' }, g);
  } else if (type === 'rook') {
    svgEl('path', { d: 'M26 88 L30 52 L42 38 L62 38 L74 54 L76 88 Q50 94 26 88 Z', fill: '#3D5A63', stroke: '#0B303C', 'stroke-width': '2' }, g);
    svgEl('path', { d: 'M34 60 Q50 50 68 60 M36 74 Q50 65 66 74', fill: 'none', stroke: pale, 'stroke-width': '2.5' }, g);
    svgEl('path', { d: 'M42 38 L46 24 L54 24 L58 38 Z', fill: skin, stroke: dark, 'stroke-width': '2' }, g);
    eyes(48); tentacle(30, -1); tentacle(70, 1);
  } else if (type === 'queen') {
    svgEl('path', { d: 'M32 86 Q28 46 50 40 Q72 46 68 86 Q50 92 32 86 Z', fill: skin, stroke: dark, 'stroke-width': '2' }, g);
    svgEl('path', { d: 'M34 42 Q28 18 14 14 Q30 28 38 40 Z M66 42 Q72 18 86 14 Q70 28 62 40 Z M50 38 Q50 14 40 8 Q54 12 56 34 Z', fill: pale, stroke: dark, 'stroke-width': '1.5' }, g);
    eyes(56);
    svgEl('ellipse', { cx: '50', cy: '74', rx: '10', ry: '12', fill: '#D9F4F1', stroke: dark, 'stroke-width': '2' }, g);
    tentacle(32, -1); tentacle(68, 1);
  } else { // king: deep-sea heart
    svgEl('path', { d: 'M28 88 Q22 44 50 38 Q78 44 72 88 Q50 94 28 88 Z', fill: dark, stroke: '#0B303C', 'stroke-width': '2' }, g);
    svgEl('path', { d: 'M30 52 Q50 40 70 52 M32 68 Q50 57 68 68', fill: 'none', stroke: skin, 'stroke-width': '3' }, g);
    svgEl('circle', { cx: '50', cy: '58', r: '13', fill: '#7FD4F2', stroke: '#EAFBFC', 'stroke-width': '2.5' }, g);
    svgEl('circle', { cx: '50', cy: '58', r: '5', fill: '#0E323C' }, g);
    svgEl('path', { d: 'M38 40 Q34 20 22 16 Q36 28 42 38 Z M62 40 Q66 20 78 16 Q64 28 58 38 Z', fill: skin }, g);
    tentacle(30, -1); tentacle(70, 1);
  }
}

// ---------- voice: original JP lines, mp3 -> speechSynthesis -> subtitle ----------
interface VoiceLine { id: string; file: string; trigger: string; ja: string; zh: string }
const VOICE_LINES: VoiceLine[] = [
  { id: 'login-01', file: 'login-01.mp3', trigger: 'login', ja: 'ドクター、提灯は点っています。海岸線を守りましょう。', zh: 'Doctor，提燈已點上。守住海岸線。' },
  { id: 'login-02', file: 'login-02.mp3', trigger: 'login', ja: '潮が満ちてきます。判決の準備を。', zh: '海潮正在漲。準備判決。' },
  { id: 'start-01', file: 'start-01.mp3', trigger: 'start', ja: '一歩目から、退きません。', zh: '從第一步起，不退。' },
  { id: 'start-02', file: 'start-02.mp3', trigger: 'start', ja: '深海へ帰る道は、私が照らします。', zh: '退回深海的路，由我照亮。' },
  { id: 'select-01', file: 'select-01.mp3', trigger: 'select', ja: 'はい、ここにいます。', zh: '是，我在這裡。' },
  { id: 'select-02', file: 'select-02.mp3', trigger: 'select', ja: '指示を、ドクター。', zh: '請指示，Doctor。' },
  { id: 'move-01', file: 'move-01.mp3', trigger: 'move', ja: '進みます。灯りは絶やしません。', zh: '前進。燈火不會熄。' },
  { id: 'move-02', file: 'move-02.mp3', trigger: 'move', ja: '足元に気をつけて。海水が近い。', zh: '小心腳下，海水很近。' },
  { id: 'skill-01', file: 'skill-01.mp3', trigger: 'skill', ja: '灯火の届く場所は、審判庭の領地です。', zh: '燈火所至，皆為審判庭的領地。' },
  { id: 'skill-02', file: 'skill-02.mp3', trigger: 'skill', ja: '細剣と手炮、どちらも判決のため。', zh: '細劍與手炮，都是為了判決。' },
  { id: 'trapped-01', file: 'trapped-01.mp3', trigger: 'trapped', ja: '海水に足を取られました……次で取り返します。', zh: '海水纏住了腳步……下一回合討回來。' },
  { id: 'trapped-02', file: 'trapped-02.mp3', trigger: 'trapped', ja: '動けなくても、提灯は掲げ続けます。', zh: '即使動不了，也會繼續舉著提燈。' },
  { id: 'capture-01', file: 'capture-01.mp3', trigger: 'capture', ja: '判決、執行。', zh: '判決，執行。' },
  { id: 'capture-02', file: 'capture-02.mp3', trigger: 'capture', ja: '一格、押し戻しました。', zh: '又退回去一格。' },
  { id: 'shield-01', file: 'shield-01.mp3', trigger: 'breakShield', ja: '護盾が砕けました。今です、ドクター。', zh: '護盾碎了。就是現在，Doctor。' },
  { id: 'shield-02', file: 'shield-02.mp3', trigger: 'breakShield', ja: '核心が見えました。あと一押し。', zh: '看見核心了。再推一步。' },
  { id: 'win-01', file: 'win-01.mp3', trigger: 'win', ja: '満潮は退きました。海岸線は守られました。', zh: '滿潮已退。海岸線，守住了。' },
  { id: 'win-02', file: 'win-02.mp3', trigger: 'win', ja: '提灯は、消えていません。', zh: '提燈，沒有熄。' },
  { id: 'lose-01', file: 'lose-01.mp3', trigger: 'lose', ja: '今回は潮に負けました。次は、もっと堅く。', zh: '這次輸給了海潮。下一次，我們會更堅定。' },
  { id: 'lose-02', file: 'lose-02.mp3', trigger: 'lose', ja: '退くのは今日だけです。必ず戻ります。', zh: '退卻只有今天。一定會回來。' },
  { id: 'idle-01', file: 'idle-01.mp3', trigger: 'idle', ja: 'ドクター、潮の音が聞こえますか。', zh: 'Doctor，聽得見潮聲嗎？' },
  { id: 'idle-02', file: 'idle-02.mp3', trigger: 'idle', ja: '古いレコードの音を、思い出していました。', zh: '想起了舊唱片的聲音。' },
  { id: 'card-01', file: 'card-01.mp3', trigger: 'card', ja: '判令は下りました。', zh: '判令已下。' },
  { id: 'tide-01', file: 'tide-01.mp3', trigger: 'tide', ja: '満潮決戦が近づいています。護盾は消えます。', zh: '滿潮決戰將至，護盾將消散。' },
  { id: 'down-01', file: 'down-01.mp3', trigger: 'ireneDown', ja: 'まだ立てます……提灯を託します、前へ。', zh: '我還站得起來……提燈交給你們，繼續前進。' },
  { id: 'threat-01', file: 'threat-01.mp3', trigger: 'threat', ja: '警告です、ドクター。核心が狙われています。', zh: '警告，Doctor。核心正在被盯上。' },
];
function voiceLineFor(trigger: string): VoiceLine | null {
  const pool = VOICE_LINES.filter((v) => v.trigger === trigger);
  if (!pool.length) return null;
  return pool[(state.turnIndex + state.round) % pool.length];
}
function renderSubtitle(): void {
  const sub = el('subtitle');
  if (!sub) return;
  const show = settings.subtitle && subtitleText.length > 0;
  sub.className = show ? 'show' : '';
  sub.textContent = show ? '艾麗妮：「' + subtitleText + '」' : '';
}
function speakFallback(line: VoiceLine): void {
  try {
    const synth = (window as any).speechSynthesis;
    if (!synth || typeof (window as any).SpeechSynthesisUtterance !== 'function') return;
    const utter = new (window as any).SpeechSynthesisUtterance(line.ja);
    utter.lang = 'ja-JP';
    utter.rate = 0.95;
    utter.volume = Math.max(0, Math.min(1, settings.voiceVol / 100));
    const voices = typeof synth.getVoices === 'function' ? synth.getVoices() : [];
    const ja = voices.find((v: any) => String(v.lang || '').toLowerCase().startsWith('ja'));
    if (ja) utter.voice = ja;
    synth.speak(utter);
  } catch { /* subtitle already shown */ }
}
function playVoice(trigger: string, force = false): void {
  const line = voiceLineFor(trigger);
  if (!line) return;
  const now = Date.now();
  if (!force) {
    if (!settings.voice) { subtitleText = settings.lines ? line.zh : subtitleText; renderSubtitle(); return; }
    if (now - lastVoiceAt < 2600) return; // global anti-spam cooldown
    if ((voiceCooldownUntil[trigger] || 0) > now) return;
  }
  lastVoiceAt = now;
  voiceCooldownUntil[trigger] = now + (trigger === 'select' || trigger === 'move' ? 9000 : 5000);
  subtitleText = line.zh;
  renderSubtitle();
  // Priority: web/voice/<file>.mp3 -> speechSynthesis (ja) -> subtitle only.
  try {
    if (typeof Audio === 'undefined') { speakFallback(line); return; }
    const audio = new Audio('voice/' + line.file);
    audio.volume = Math.max(0, Math.min(1, settings.voiceVol / 100));
    let fellBack = false;
    const fallback = (): void => { if (!fellBack) { fellBack = true; speakFallback(line); } };
    audio.addEventListener('error', fallback);
    const played = audio.play();
    if (played && typeof played.catch === 'function') played.catch(fallback);
  } catch { speakFallback(line); }
}
function detectShieldBreak(): void {
  for (const p of state.pieces) {
    if (p.type !== 'king') continue;
    const before = shieldPrev[p.side];
    if (before === true && p.alive && !p.shield) {
      playVoice('breakShield');
      playSound('skill');
    }
    shieldPrev[p.side] = p.shield;
  }
}

// ---------- tide banner / settlement / game over ----------
let tideVoiceRound = -1;
function updateTideBanner(): void {
  const banner = el('tide-banner');
  if (!banner) return;
  const late = lateGameRoundFor(state.difficulty);
  let text = '';
  if (!isOver() && state.round === late - 2) text = '滿潮決戰預告：2 回合後核心護盾消散且無法恢復，準備決戰。';
  else if (!isOver() && state.round === late - 1) text = '滿潮決戰預告：下一回合護盾消散。';
  else if (!isOver() && state.round >= late) text = '滿潮決戰：護盾已消散，擊破核心分勝負。';
  banner.className = text ? 'show' : '';
  banner.textContent = text;
  if (text && tideVoiceRound !== state.round && state.round >= late - 2) {
    tideVoiceRound = state.round;
    playVoice('tide');
  }
}
function computeStars(): number {
  if (effectiveWinner() !== mySide) return 0;
  let stars = 1;
  const irene = state.pieces.find((p) => p.side === 'tribunal' && p.type === 'queen');
  if (irene && irene.alive) stars++;
  if (state.round <= 18) stars++;
  return stars;
}
function onGameOver(): void {
  const key = (gameId || 'offline') + '|' + seq + '|' + String(effectiveWinner()) + '|' + state.round;
  if (gameOverKey === key) return;
  gameOverKey = key;
  const won = effectiveWinner() === mySide;
  if (won) {
    bumpCounter('wins');
    const irene = state.pieces.find((p) => p.side === 'tribunal' && p.type === 'queen');
    if (irene?.alive) localMeta.flags['irene-survives'] = true;
    if (state.ireneDefeated) localMeta.flags['comeback'] = true;
    if (state.cardsEnabled) localMeta.flags['cards-win'] = true;
    if (state.round <= 15) localMeta.flags['speed-win'] = true;
    if (mode === 'online') localMeta.flags['online-win'] = true;
  }
  if (currentStageId) {
    const stars = computeStars();
    if (stars > (localMeta.stars[currentStageId] || 0)) localMeta.stars[currentStageId] = stars;
    if (stars > 0) {
      localMeta.resources.lampOil += 20 * stars;
      localMeta.resources.tideShard += stars;
    }
    saveLocalMeta();
    // Backend settles campaign stars/rewards itself when a cloud campaign
    // game finishes; refresh wallet+campaign, meta POST is fallback only.
    if (mode === 'cloud') void loadMetaRemote();
    else void metaApi('POST', '/api/meta/chapters/' + currentStageId + '/result',
      { stars, rounds: state.round, winnerSide: effectiveWinner() });
  }
  saveLocalMeta();
  renderShell();
}
function renderSettlement(): void {
  const panel = el('settlement');
  const body = el('settlement-body');
  if (!panel || !body) return;
  if (!isOver() || replayData) { panel.className = 'panel'; return; }
  panel.className = 'panel show';
  body.innerHTML = '';
  const won = effectiveWinner() === mySide;
  const title = document.createElement('div');
  title.className = 'task-title';
  title.textContent = effectiveWinner()
    ? (won ? '勝利 — 提燈未熄' : '敗北 — 深海暫勝') + '（' + (endReasonText || state.endReason || '') + '）'
    : '和局 — 潮汐退去';
  body.appendChild(title);
  if (currentStageId) {
    const stars = computeStars();
    const starEl = document.createElement('div');
    starEl.className = 'settlement-stars';
    starEl.setAttribute('aria-label', '三星結算：' + stars + ' 星');
    for (let i = 1; i <= 3; i++) {
      const s = document.createElement('span');
      if (i > stars) s.className = 'off';
      s.textContent = '★';
      starEl.appendChild(s);
    }
    body.appendChild(starEl);
    const note = document.createElement('p');
    note.className = 'muted';
    note.textContent = '星級條件：獲勝 1 星、艾麗妮存活 1 星、18 回合內獲勝 1 星。' +
      (stars > 0 ? '獎勵燈油 ' + 20 * stars + '、潮汐碎片 ' + stars + ' 已入帳（' + (metaRemoteOk ? '後台同步中' : '本機紀錄') + '）。' : '');
    body.appendChild(note);
  }
  const row = document.createElement('div');
  row.className = 'controls';
  const again = document.createElement('button');
  again.setAttribute('type', 'button');
  again.className = 'btn-primary';
  again.textContent = '再來一局';
  again.addEventListener('click', () => { el('restart')?.dispatchEvent(new Event('click')); });
  row.appendChild(again);
  if (currentStageId) {
    const idx = CAMPAIGN.findIndex((c) => c.id === currentStageId);
    if (idx >= 0 && idx < CAMPAIGN.length - 1 && won) {
      const next = document.createElement('button');
      next.setAttribute('type', 'button');
      next.textContent = '下一節點';
      next.addEventListener('click', () => { selectedStage = CAMPAIGN[idx + 1].id; showView('chapter'); });
      row.appendChild(next);
    }
  }
  const home = document.createElement('button');
  home.setAttribute('type', 'button');
  home.textContent = '回主畫面';
  home.addEventListener('click', () => showView('home'));
  row.appendChild(home);
  body.appendChild(row);
}

// ---------- home / files / chapter / daily rendering ----------
const RESOURCE_DEFS = [
  { key: 'lampOil', name: '燈油', en: 'LAMP OIL' },
  { key: 'verdictTicket', name: '判令券', en: 'VERDICT' },
  { key: 'tideShard', name: '潮汐碎片', en: 'TIDE SHARD' },
] as const;
function renderResourcesInto(host: HTMLElement | null): void {
  if (!host) return;
  host.innerHTML = '';
  for (const def of RESOURCE_DEFS) {
    const box = document.createElement('div');
    box.className = 'resource';
    const name = document.createElement('span');
    name.className = 'r-name';
    name.textContent = def.name;
    const val = document.createElement('span');
    val.className = 'r-val num';
    val.textContent = String(localMeta.resources[def.key]);
    box.appendChild(name); box.appendChild(val);
    host.appendChild(box);
  }
}
interface DailyTask { id: string; title: string; goal: number; reward: number; progress: () => number }
const DAILY_TASKS: DailyTask[] = [
  { id: 'play-1', title: '完成 1 場對局', goal: 1, reward: 30, progress: () => localMeta.counters.plays },
  { id: 'win-1', title: '贏得 1 場對局', goal: 1, reward: 40, progress: () => localMeta.counters.wins },
  { id: 'skill-3', title: '施放 3 次技能', goal: 3, reward: 25, progress: () => localMeta.counters.skills },
  { id: 'capture-3', title: '吃掉 3 顆敵子', goal: 3, reward: 25, progress: () => localMeta.counters.captures },
  { id: 'card-1', title: '打出 1 張判令卡', goal: 1, reward: 20, progress: () => localMeta.counters.cards },
];
function taskRow(task: DailyTask, withClaim: boolean): HTMLElement {
  const row = document.createElement('div');
  row.className = 'task-row';
  const main = document.createElement('div');
  main.className = 'task-main';
  const title = document.createElement('div');
  title.className = 'task-title';
  title.textContent = task.title;
  main.appendChild(title);
  const done = Math.min(task.progress(), task.goal);
  const bar = document.createElement('div');
  bar.className = 'progress';
  const fill = document.createElement('i');
  if (fill.style) fill.style.width = Math.round((done / task.goal) * 100) + '%';
  bar.appendChild(fill);
  main.appendChild(bar);
  row.appendChild(main);
  const tag = document.createElement('span');
  const claimed = localMeta.taskClaimed[task.id] === todayKey();
  tag.className = 'tag' + (claimed ? ' done' : '');
  tag.textContent = claimed ? '已領取' : done + '/' + task.goal + ' · 燈油 ' + task.reward;
  row.appendChild(tag);
  if (withClaim) {
    const btn = document.createElement('button');
    btn.setAttribute('type', 'button');
    btn.textContent = claimed ? '已領取' : '領取';
    btn.disabled = claimed || done < task.goal;
    btn.addEventListener('click', () => void claimTask(task));
    row.appendChild(btn);
  }
  return row;
}
async function claimTask(task: DailyTask): Promise<void> {
  const remote = await metaApi('POST', '/api/missions/' + task.id + '/claim', {})
    || await metaApi('POST', '/api/meta/daily/claim', { taskId: task.id });
  if (remote?.wallet) applyWallet(remote.wallet);
  else if (remote?.resources) localMeta.resources = { ...localMeta.resources, ...remote.resources };
  else if (!remoteMissions) localMeta.resources.lampOil += task.reward;
  if (remote?.missions?.missions) remoteMissions = remote.missions.missions;
  localMeta.taskClaimed[task.id] = todayKey();
  saveLocalMeta();
  renderShell();
}
function renderHome(): void {
  const doctor = el('home-doctor');
  if (doctor) {
    doctor.innerHTML = '';
    const level = 1 + Math.floor(localMeta.totalWins / 3);
    const exp = (localMeta.totalWins % 3) * 34 + Math.min(32, localMeta.totalPlays * 2);
    const who = document.createElement('span');
    who.className = 'task-title';
    who.textContent = doctorName;
    doctor.appendChild(who);
    const lv = document.createElement('span');
    lv.className = 'tag';
    lv.textContent = 'LV ' + level;
    doctor.appendChild(lv);
    const bar = document.createElement('div');
    bar.className = 'exp-bar';
    bar.setAttribute('aria-label', '經驗值 ' + exp + '%');
    const fill = document.createElement('i');
    if (fill.style) fill.style.width = Math.min(100, exp) + '%';
    bar.appendChild(fill);
    doctor.appendChild(bar);
    const record = document.createElement('span');
    record.className = 'muted num';
    record.textContent = '總場 ' + localMeta.totalPlays + ' · 勝 ' + localMeta.totalWins;
    doctor.appendChild(record);
  }
  renderResourcesInto(el('home-resources'));
  const announce = el('home-announce');
  if (announce) {
    announce.textContent = remoteAnnouncement
      ? (remoteAnnouncement.title || '公告') + '：' + (remoteAnnouncement.body || '')
      : '滿潮將至：章節遠征八個節點已開放，星級獎勵燈油與潮汐碎片。判令卡模式與每日挑戰同步上線，離線也能玩，進度存本機。';
  }
  const tasks = el('home-tasks');
  if (tasks) {
    tasks.innerHTML = '';
    const preview = remoteMissions && remoteMissions.length
      ? remoteMissions.filter((m) => m.period === 'daily').slice(0, 3).map((m) => ({
          id: m.id, title: m.title, goal: m.target, reward: m.reward?.coins ?? 0,
          progress: () => m.progress || 0,
        }))
      : DAILY_TASKS.slice(0, 3);
    for (const task of preview) tasks.appendChild(taskRow(task, false));
  }
  const note = el('home-meta-note');
  if (note) note.textContent = metaRemoteOk ? '後台 meta 已連線，資源與進度以伺服器為準。' : '後台 meta 尚未連接，顯示本機紀錄（離線可玩，不假裝同步）。';
}
const FILE_INFO: Record<string, { code: string; intro: string; voiceTrigger: string }> = {
  'tribunal-pawn': { code: 'TRB-PW-001', intro: '守夜人提著小燈走在最前線。結陣救援相鄰友軍，是海岸線最可靠的縫補者。', voiceTrigger: 'move' },
  'tribunal-knight': { code: 'TRB-KN-002', intro: '巡海騎士躍過海水與礁岩，提燈躍擊把燈光推向敵陣。機動即是判決。', voiceTrigger: 'skill' },
  'tribunal-bishop': { code: 'TRB-BP-003', intro: '審判官以標記判決鎖定斜線上的敵人，被標記者無處遁形。', voiceTrigger: 'capture' },
  'tribunal-rook': { code: 'TRB-RK-004', intro: '燈塔守衛守著直線航道，照亮航道讓燈光沿海岸蔓延。', voiceTrigger: 'start' },
  'tribunal-queen': { code: 'TRB-QN-000', intro: '艾麗妮，前伊比利亞審判官，現為審判庭信使。提燈、細劍與手炮，黑白金三色。身份不能決定她是誰，所作所為才能。', voiceTrigger: 'login' },
  'tribunal-king': { code: 'TRB-KG-005', intro: '大審判官坐鎮核心，審判結界解除友軍受困並點亮腳下土地。核心不倒，海岸不退。', voiceTrigger: 'win' },
  'seaborn-pawn': { code: 'SEA-PW-101', intro: '幼體成群湧上礁岩，適應進化讓牠們在燈光下也能掙扎求生。', voiceTrigger: 'threat' },
  'seaborn-knight': { code: 'SEA-KN-102', intro: '獵手以鰭與爪連跳突襲，嗜血連跳讓牠們難以預測落點。', voiceTrigger: 'threat' },
  'seaborn-bishop': { code: 'SEA-BP-103', intro: '溺亡祭司以深海牽引把棋子拉向海水，祭壇的低語從不停止。', voiceTrigger: 'tide' },
  'seaborn-rook': { code: 'SEA-RK-104', intro: '礁岩是活著的甲殼堡壘，潮汐衝擊震退靠近的敵人。', voiceTrigger: 'trapped' },
  'seaborn-queen': { code: 'SEA-QN-105', intro: '潮母漲潮產卵，海水與幼體一起擴張。她是滿潮本身的意志。', voiceTrigger: 'tide' },
  'seaborn-king': { code: 'SEA-KG-106', intro: '深海之心被甲殼與觸手環抱，潮汐護盾擋下第一次攻擊。擊破它，滿潮才會退。', voiceTrigger: 'breakShield' },
};
const PIECE_TYPES = ['pawn', 'knight', 'bishop', 'rook', 'queen', 'king'];
function renderFiles(): void {
  const grid = el('files-grid');
  if (!grid) return;
  grid.innerHTML = '';
  let unlocked = 0;
  for (const side of ['tribunal', 'seaborn'] as Side[]) {
    for (const type of PIECE_TYPES) {
      const id = side + '-' + type;
      const isUnlocked = localMeta.unlockedFiles.includes(id);
      if (isUnlocked) unlocked++;
      const card = document.createElement('button');
      card.setAttribute('type', 'button');
      card.className = 'file-card' + (isUnlocked ? '' : ' locked');
      card.setAttribute('aria-selected', selectedFile === id ? 'true' : 'false');
      card.dataset.fileId = id;
      const slot = document.createElement('span');
      slot.className = 'fig-slot';
      slot.appendChild(buildFigure(side, type));
      card.appendChild(slot);
      const name = document.createElement('span');
      name.className = 'f-name';
      name.textContent = isUnlocked ? PIECE_NAMES[side][type as keyof typeof PIECE_NAMES.tribunal] : '未解鎖';
      card.appendChild(name);
      const code = document.createElement('span');
      code.className = 'f-code';
      code.textContent = FILE_INFO[id].code + (isUnlocked ? '' : ' · LOCKED');
      card.appendChild(code);
      card.addEventListener('click', () => { selectedFile = id; renderFiles(); });
      grid.appendChild(card);
    }
  }
  const progress = el('files-progress');
  if (progress) progress.textContent = 'FILE ' + unlocked + '/12';
  renderFileDetail();
}
function renderFileDetail(): void {
  const host = el('file-detail');
  if (!host) return;
  const [side, type] = selectedFile.split('-') as [Side, string];
  const info = FILE_INFO[selectedFile];
  const isUnlocked = localMeta.unlockedFiles.includes(selectedFile);
  const codeEl = el('file-detail-code');
  if (codeEl) codeEl.textContent = info.code;
  host.innerHTML = '';
  const figBox = document.createElement('div');
  figBox.className = 'file-detail-fig';
  if (!isUnlocked && figBox.style) figBox.style.filter = 'grayscale(1) brightness(.5)';
  figBox.appendChild(buildFigure(side, type));
  host.appendChild(figBox);
  const dl = document.createElement('dl');
  dl.className = 'kv';
  const skill = SKILL_DEFS[side][type as keyof typeof SKILL_DEFS.tribunal];
  const rows: [string, string][] = [
    ['名稱', isUnlocked ? PIECE_NAMES[side][type as keyof typeof PIECE_NAMES.tribunal] : '未解鎖（對局中擊敗此種類後解鎖）'],
    ['陣營', side === 'tribunal' ? '審判庭（切角方座）' : '海嗣（波浪圓座）'],
    ['介紹', isUnlocked ? info.intro : '檔案封存中。'],
    ['技能', skill.name + '：' + skill.desc + '（成本 ' + skill.cost + ' · 冷卻 ' + skill.cooldown + ' 回合）'],
    ['特性', Object.values(TRAIT_NAMES).join('；')],
  ];
  for (const [k, v] of rows) {
    const dt = document.createElement('dt'); dt.textContent = k;
    const dd = document.createElement('dd'); dd.textContent = v;
    dl.appendChild(dt); dl.appendChild(dd);
  }
  host.appendChild(dl);
  const line = voiceLineFor(info.voiceTrigger);
  if (line) {
    const quote = document.createElement('p');
    quote.className = 'muted';
    quote.textContent = '語音台詞：「' + line.zh + '」';
    host.appendChild(quote);
  }
  const row = document.createElement('div');
  row.className = 'controls';
  const preview = document.createElement('button');
  preview.setAttribute('type', 'button');
  preview.className = 'btn-primary';
  preview.textContent = '試聽語音';
  preview.addEventListener('click', () => playVoice(info.voiceTrigger, true));
  row.appendChild(preview);
  host.appendChild(row);
}
const CHAPTER_STORY: Record<string, string> = {
  c1: '鹽風吹過海岸，幼體的影子第一次出現在燈光邊緣。守夜人舉起提燈，判決從守住第一格開始。',
  c2: '退潮的礁岩露出水面，獵手在岩縫間等待。航道必須保持暢通。',
  c3: '溺亡祭壇的低語牽引著海水，祭司把每一格土地都拖向深海。',
  c4: '獵手之夜，鰭影成群。提燈而行的人，不能熄燈。',
  c5: '漲潮判令下達，判令卡加入戰局。三選一的判決，改變潮汐方向。',
  c6: '深海迴廊裡海水已漫過中線，每一步都可能受困。結陣，救援，前進。',
  c7: '潮母的產卵場在漲潮中膨脹，幼體淹沒海岸之前，先擊退她。',
  c8: '滿潮決戰。護盾消散，深海之心裸露。提燈照亮前路，深海退回深海。',
};
function stageLocked(index: number): boolean {
  if (index === 0) return false;
  return (localMeta.stars[CAMPAIGN[index - 1].id] || 0) === 0;
}
function renderChapter(): void {
  const map = el('chapter-map');
  if (!map) return;
  map.innerHTML = '';
  let totalStars = 0;
  CAMPAIGN.forEach((stage, i) => {
    const stars = localMeta.stars[stage.id] || 0;
    totalStars += stars;
    const locked = stageLocked(i);
    const node = document.createElement('button');
    node.setAttribute('type', 'button');
    node.className = 'chapter-node' + (locked ? ' locked' : '');
    node.setAttribute('aria-selected', selectedStage === stage.id ? 'true' : 'false');
    node.dataset.stageId = stage.id;
    const idx = document.createElement('span');
    idx.className = 'node-idx num';
    idx.textContent = String(i + 1).padStart(2, '0');
    node.appendChild(idx);
    const main = document.createElement('span');
    main.className = 'task-main';
    const title = document.createElement('span');
    title.className = 'task-title';
    title.textContent = stage.title + (locked ? '（未解鎖）' : '');
    main.appendChild(title);
    const brief = document.createElement('span');
    brief.className = 'muted';
    brief.textContent = ' ' + stage.brief;
    main.appendChild(brief);
    node.appendChild(main);
    const starEl = document.createElement('span');
    starEl.className = 'node-stars';
    starEl.setAttribute('aria-label', stars + ' 星');
    for (let k = 1; k <= 3; k++) {
      const s = document.createElement('span');
      if (k > stars) s.className = 'off';
      s.textContent = '★';
      starEl.appendChild(s);
    }
    node.appendChild(starEl);
    node.addEventListener('click', () => { selectedStage = stage.id; renderChapter(); });
    map.appendChild(node);
  });
  const progress = el('chapter-progress');
  if (progress) progress.textContent = 'CH ★ ' + totalStars + '/' + CAMPAIGN.length * 3;
  renderChapterDetail();
}
function renderChapterDetail(): void {
  const host = el('chapter-detail');
  if (!host) return;
  const index = CAMPAIGN.findIndex((c) => c.id === selectedStage);
  const stage = CAMPAIGN[Math.max(0, index)];
  const locked = stageLocked(Math.max(0, index));
  const codeEl = el('chapter-detail-code');
  if (codeEl) codeEl.textContent = 'CH-' + String(index + 1).padStart(2, '0');
  host.innerHTML = '';
  const title = document.createElement('div');
  title.className = 'task-title';
  title.textContent = '第 ' + (index + 1) + ' 節點 · ' + stage.title;
  host.appendChild(title);
  const story = document.createElement('p');
  story.className = 'muted';
  story.textContent = CHAPTER_STORY[stage.id] || stage.brief;
  host.appendChild(story);
  const dl = document.createElement('dl');
  dl.className = 'kv';
  const rows: [string, string][] = [
    ['難度', stage.difficulty],
    ['星級', (localMeta.stars[stage.id] || 0) + '/3（獲勝、艾麗妮存活、18 回合內）'],
    ['獎勵', '每星燈油 20 + 潮汐碎片 1'],
    ['狀態', locked ? '未解鎖：先通過前一節點' : '可出發'],
  ];
  for (const [k, v] of rows) {
    const dt = document.createElement('dt'); dt.textContent = k;
    const dd = document.createElement('dd'); dd.textContent = v;
    dl.appendChild(dt); dl.appendChild(dd);
  }
  host.appendChild(dl);
  const row = document.createElement('div');
  row.className = 'controls';
  const start = document.createElement('button');
  start.setAttribute('type', 'button');
  start.className = 'btn-primary';
  start.textContent = locked ? '尚未解鎖' : '出發';
  start.disabled = locked;
  start.addEventListener('click', () => {
    if (backendReady && token) { void startContent('campaign:' + stage.id, '潮汐遠征開始'); return; }
    const cards = stage.id === 'c5' || stage.id === 'c7' || stage.id === 'c8';
    startOfflineGame(createGame(stage.difficulty, cards ? { cards: true, seed: 500 + index } : {}), stage.id);
    message = '章節節點「' + stage.title + '」開始（離線）。' + stage.brief;
    say('start');
    render();
  });
  row.appendChild(start);
  host.appendChild(row);
}

const SIGNIN_REWARDS = [20, 25, 30, 40, 35, 45, 80];
function achievementUnlocked(id: string): boolean {
  switch (id) {
    case 'first-win': return localMeta.totalWins >= 1;
    case 'ten-wins': return localMeta.totalWins >= 10;
    case 'campaign-1': return (localMeta.stars['c1'] || 0) > 0;
    case 'campaign-clear': return CAMPAIGN.every((c) => (localMeta.stars[c.id] || 0) > 0);
    case 'puzzle-1': case 'puzzle-all': case 'daily-1': case 'rating-1400':
      return !!localMeta.flags[id];
    default: return !!localMeta.flags[id];
  }
}
const THEME_ITEMS = [
  { id: 'terminal', name: '終端炭灰', desc: '預設主題：#313131 面板、青色選取。', price: 0, swatch: ['#313131', '#1B1B1B', '#2FD4C4', '#F2C14E'] },
  { id: 'lantern', name: '燈塔暖光', desc: '暖色面板與提燈金選取，夜守海岸。', price: 60, swatch: ['#37312A', '#241A05', '#FFC95E', '#F5F5F2'] },
  { id: 'deepsea', name: '深海夜航', desc: '深海藍綠面板，潮汐碎片的顏色。', price: 60, swatch: ['#22363C', '#101E23', '#2FD4C4', '#7FD4F2'] },
  { id: 'hazard', name: '黃黑警戒', desc: '警告黃黑配給，滿潮決戰專用。', price: 90, swatch: ['#333333', '#111111', '#FFD400', '#FF7A1A'] },
];
function renderDaily(): void {
  const signin = el('daily-signin');
  if (signin) {
    signin.innerHTML = '';
    const claimedToday = localMeta.signinLast === todayKey();
    SIGNIN_REWARDS.forEach((reward, i) => {
      const day = document.createElement('div');
      const isClaimed = claimedToday ? i < localMeta.signinClaimedDay : i < localMeta.signinStreak % 7;
      const isToday = claimedToday ? i === localMeta.signinClaimedDay - 1 : i === localMeta.signinStreak % 7;
      day.className = 'signin-day' + (isClaimed ? ' claimed' : '') + (isToday ? ' today' : '');
      day.textContent = '第 ' + (i + 1) + ' 天 · 燈油 ' + reward + (isClaimed ? ' · 已領' : '');
      signin.appendChild(day);
    });
    const claimBtn = el('signin-claim') as HTMLButtonElement | null;
    if (claimBtn) {
      claimBtn.disabled = claimedToday;
      claimBtn.textContent = claimedToday ? '今日已簽到' : '領取今日簽到';
    }
  }
  const note = el('daily-note');
  if (note) note.textContent = metaRemoteOk ? '後台 meta 已連線。' : '本機紀錄（後台 meta 未連接，離線照常領取）。';
  const tasks = el('daily-tasks');
  if (tasks) {
    tasks.innerHTML = '';
    if (remoteMissions && remoteMissions.length) {
      for (const m of remoteMissions) {
        if (m.claimed) localMeta.taskClaimed[m.id] = todayKey();
        tasks.appendChild(taskRow({
          id: m.id,
          title: (m.period === 'weekly' ? '每週 · ' : '每日 · ') + m.title,
          goal: m.target,
          reward: m.reward?.coins ?? 0,
          progress: () => m.progress || 0,
        }, true));
      }
    } else {
      for (const task of DAILY_TASKS) tasks.appendChild(taskRow(task, true));
    }
  }
  const achievements = el('daily-achievements');
  if (achievements) {
    achievements.innerHTML = '';
    for (const def of ACHIEVEMENTS) {
      const remote = remoteAchievements?.find((a) => a.id === def.id);
      const unlocked = remote ? !!remote.unlockedAt : achievementUnlocked(def.id);
      const claimed = remote ? !!remote.claimedAt : localMeta.achievementsClaimed.includes(def.id);
      const row = document.createElement('div');
      row.className = 'list-row';
      const main = document.createElement('div');
      main.className = 'task-main';
      const title = document.createElement('div');
      title.className = 'task-title';
      title.textContent = (unlocked ? '已達成 · ' : '未達成 · ') + def.name;
      main.appendChild(title);
      const desc = document.createElement('div');
      desc.className = 'muted';
      desc.textContent = def.desc + '（獎勵燈油 ' + ((def as any).reward?.coins ?? 30) + '）';
      main.appendChild(desc);
      row.appendChild(main);
      const btn = document.createElement('button');
      btn.setAttribute('type', 'button');
      btn.textContent = claimed ? '已領取' : '領取';
      btn.disabled = !unlocked || claimed;
      btn.addEventListener('click', () => void claimAchievement(def.id));
      row.appendChild(btn);
      achievements.appendChild(row);
    }
  }
  renderResourcesInto(el('shop-resources'));
  const shop = el('shop-grid');
  if (shop) {
    shop.innerHTML = '';
    for (const item of THEME_ITEMS) {
      const owned = localMeta.themesOwned.includes(item.id);
      const equipped = settings.theme === item.id;
      const box = document.createElement('div');
      box.className = 'shop-item';
      const swatch = document.createElement('div');
      swatch.className = 'theme-swatch';
      swatch.setAttribute('aria-hidden', 'true');
      for (const color of item.swatch) {
        const chip = document.createElement('i');
        if (chip.style) chip.style.background = color;
        swatch.appendChild(chip);
      }
      box.appendChild(swatch);
      const name = document.createElement('div');
      name.className = 'task-title';
      name.textContent = item.name + (equipped ? '（使用中）' : '');
      box.appendChild(name);
      const desc = document.createElement('div');
      desc.className = 'muted';
      desc.textContent = item.desc;
      box.appendChild(desc);
      const btn = document.createElement('button');
      btn.setAttribute('type', 'button');
      btn.className = equipped ? '' : 'btn-primary';
      btn.textContent = equipped ? '使用中' : owned ? '切換主題' : '兌換 · 燈油 ' + item.price;
      btn.disabled = equipped || (!owned && localMeta.resources.lampOil < item.price);
      btn.addEventListener('click', () => void buyOrEquipTheme(item.id, item.price));
      box.appendChild(btn);
      shop.appendChild(box);
    }
  }
}
async function claimAchievement(id: string): Promise<void> {
  const remote = await metaApi('POST', '/api/achievements/' + id + '/claim', {})
    || await metaApi('POST', '/api/meta/achievements/claim', { achievementId: id });
  if (remote?.wallet) applyWallet(remote.wallet);
  else if (remote?.resources) localMeta.resources = { ...localMeta.resources, ...remote.resources };
  else if (!remoteAchievements) localMeta.resources.lampOil += 30;
  if (remoteAchievements) {
    const entry = remoteAchievements.find((a) => a.id === id);
    if (entry) entry.claimedAt = Date.now();
  }
  if (!localMeta.achievementsClaimed.includes(id)) localMeta.achievementsClaimed.push(id);
  saveLocalMeta();
  renderShell();
}
async function buyOrEquipTheme(id: string, price: number): Promise<void> {
  const backendId = THEME_TO_BACKEND[id];
  if (!localMeta.themesOwned.includes(id)) {
    const remote = (backendId && await metaApi('POST', '/api/shop/' + backendId + '/purchase', {}))
      || await metaApi('POST', '/api/meta/shop/purchase', { itemId: id });
    if (remote?.wallet) applyWallet(remote.wallet);
    else if (remote?.resources) localMeta.resources = { ...localMeta.resources, ...remote.resources };
    else if (!metaRemoteOk) localMeta.resources.lampOil -= price;
    else { renderShell(); return; } // backend refused (funds): do not grant locally
    localMeta.themesOwned.push(id);
  }
  settings.theme = id;
  saveLocalMeta();
  saveShellSettings();
  if (backendId) void metaApi('PUT', '/api/appearance', { theme: backendId });
  void metaApi('POST', '/api/meta/shop/equip', { itemId: id });
  applySettingsUI();
  renderShell();
}
async function claimSignin(): Promise<void> {
  if (localMeta.signinLast === todayKey()) return;
  const dayIndex = localMeta.signinStreak % 7;
  const remote = await metaApi('POST', '/api/checkin', {})
    || await metaApi('POST', '/api/meta/signin/claim', {});
  if (remote?.checkin) {
    // Backend check-in grants a stamp/streak only; currency stays play-earned.
    if (typeof remote.checkin.streak === 'number') localMeta.signinStreak = remote.checkin.streak - 1;
  } else if (remote?.resources) localMeta.resources = { ...localMeta.resources, ...remote.resources };
  else if (!metaRemoteOk) localMeta.resources.lampOil += SIGNIN_REWARDS[dayIndex];
  localMeta.signinLast = todayKey();
  localMeta.signinStreak++;
  localMeta.signinClaimedDay = dayIndex + 1;
  saveLocalMeta();
  renderShell();
}
function renderShell(): void {
  renderHome();
  renderFiles();
  renderChapter();
  renderDaily();
}

// ---------- ambience canvas + synthesized music ----------
let ambienceStarted = false;
function startAmbience(): void {
  if (ambienceStarted) return;
  const canvas = el('ambience') as HTMLCanvasElement | null;
  if (!canvas || typeof canvas.getContext !== 'function') return;
  if (typeof window.requestAnimationFrame !== 'function') return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ambienceStarted = true;
  interface Mote { x: number; y: number; r: number; v: number; drift: number }
  let motes: Mote[] = [];
  const resize = (): void => {
    canvas.width = window.innerWidth || 800;
    canvas.height = window.innerHeight || 600;
    motes = Array.from({ length: 38 }, () => ({
      x: Math.random() * canvas.width, y: Math.random() * canvas.height,
      r: 0.8 + Math.random() * 1.9, v: 0.12 + Math.random() * 0.3, drift: Math.random() * 6.28,
    }));
  };
  resize();
  if (typeof window.addEventListener === 'function') window.addEventListener('resize', resize);
  let t = 0;
  const frame = (): void => {
    window.requestAnimationFrame(frame);
    if (!settings.ambience || settings.reduced || !settings.anim) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    t += 0.016;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    // Fog bands drifting sideways.
    ctx.fillStyle = 'rgba(184,184,178,0.045)';
    for (let i = 0; i < 3; i++) {
      const y = canvas.height * (0.22 + i * 0.24) + Math.sin(t * 0.3 + i) * 12;
      ctx.fillRect(0, y, canvas.width, 46);
    }
    // Lantern motes rising.
    for (const mote of motes) {
      mote.y -= mote.v;
      mote.x += Math.sin(t + mote.drift) * 0.25;
      if (mote.y < -4) { mote.y = canvas.height + 4; mote.x = Math.random() * canvas.width; }
      ctx.beginPath();
      ctx.arc(mote.x, mote.y, mote.r, 0, 6.29);
      ctx.fillStyle = 'rgba(242,193,78,0.55)';
      ctx.fill();
    }
    // Bottom wave lines.
    ctx.strokeStyle = 'rgba(47,212,196,0.20)';
    ctx.lineWidth = 1.5;
    for (let row = 0; row < 2; row++) {
      ctx.beginPath();
      const baseY = canvas.height - 26 - row * 16;
      for (let x = 0; x <= canvas.width; x += 18) {
        const y = baseY + Math.sin(x * 0.02 + t * (1.1 + row * 0.4)) * 4;
        if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  };
  window.requestAnimationFrame(frame);
}
let musicNodes: { gain: any; stop: () => void } | null = null;
function setMusic(on: boolean): void {
  try {
    if (!on) {
      if (musicNodes) { musicNodes.stop(); musicNodes = null; }
      return;
    }
    if (musicNodes) { musicNodes.gain.gain.value = settings.musicVol / 100 * 0.16; return; }
    const AC = (window as any).AudioContext || (window as any).webkitAudioContext;
    if (!AC) return;
    if (!audioCtx) audioCtx = new AC();
    if (audioCtx.state === 'suspended') void audioCtx.resume();
    const gain = audioCtx.createGain();
    gain.gain.value = settings.musicVol / 100 * 0.16;
    gain.connect(audioCtx.destination);
    // Sea: looped filtered noise with slow swell LFO.
    const len = audioCtx.sampleRate * 3;
    const buffer = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
    const data = buffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) { const white = Math.random() * 2 - 1; last = (last + 0.03 * white) / 1.03; data[i] = last * 3.2; }
    const noise = audioCtx.createBufferSource();
    noise.buffer = buffer; noise.loop = true;
    const filter = audioCtx.createBiquadFilter();
    filter.type = 'lowpass'; filter.frequency.value = 420;
    const swell = audioCtx.createGain(); swell.gain.value = 0.6;
    const lfo = audioCtx.createOscillator(); lfo.frequency.value = 0.09;
    const lfoGain = audioCtx.createGain(); lfoGain.gain.value = 0.35;
    lfo.connect(lfoGain).connect(swell.gain);
    noise.connect(filter).connect(swell).connect(gain);
    noise.start(); lfo.start();
    // Lantern hum: soft low sine.
    const hum = audioCtx.createOscillator();
    hum.type = 'sine'; hum.frequency.value = 196;
    const humGain = audioCtx.createGain(); humGain.gain.value = 0.05;
    hum.connect(humGain).connect(gain);
    hum.start();
    musicNodes = { gain, stop: () => { try { noise.stop(); lfo.stop(); hum.stop(); gain.disconnect(); } catch { /* already stopped */ } } };
  } catch { /* music is optional */ }
}

// ---------- shell wiring ----------
function wireShell(): void {
  if (typeof document.querySelectorAll === 'function') {
    document.querySelectorAll('.nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => showView((btn as HTMLElement).dataset.view || 'home'));
    });
  }
  el('home-quick')?.addEventListener('click', () => {
    if (mode !== 'offline' || isOver()) {
      startOfflineGame(createGame(difficultyEl.value as Difficulty));
      message = '快速對局。選一顆審判庭棋子移動。';
    } else showView('game');
    say('start');
    render();
  });
  el('home-chapter')?.addEventListener('click', () => showView('chapter'));
  el('home-go-daily')?.addEventListener('click', () => showView('daily'));
  el('home-daily-challenge')?.addEventListener('click', () => {
    if (backendReady && token) { void startContent('daily:today', '每日挑戰開始'); return; }
    const puzzle = PUZZLES[new Date().getDate() % PUZZLES.length];
    startOfflineGame(createGame(puzzle.difficulty, puzzle.options));
    localMeta.flags['daily-1'] = true; saveLocalMeta();
    message = '每日挑戰（離線）：' + puzzle.title + ' — ' + puzzle.goalLabel;
    say('start');
    render();
  });
  el('home-cards')?.addEventListener('click', () => {
    const toggle = el('cards-toggle') as HTMLInputElement | null;
    if (toggle) toggle.checked = true;
    startOfflineGame(createGame(difficultyEl.value as Difficulty, { cards: true, seed: Date.now() % 100000 }));
    message = '判令卡模式。移動後可三選一打出一張判令卡。';
    say('card');
    render();
  });
  el('home-tutorial')?.addEventListener('click', () => {
    if (backendReady && token) { void startContent('tutorial:tutorial', '教學關開始'); return; }
    startOfflineGame(createGame(TUTORIAL.difficulty, TUTORIAL.options));
    tutorialStep = 0;
    message = TUTORIAL_TEXT[0];
    say('start');
    render();
  });
  el('home-online')?.addEventListener('click', () => {
    showView('game');
    message = backendReady ? '連線房間在下方「雲端與連線」面板。' : '後台尚未連接，目前離線單人；連上後台後可開房與配對。';
    render();
  });
  el('signin-claim')?.addEventListener('click', () => void claimSignin());
  el('view-toggle')?.addEventListener('click', () => {
    settings.view25 = !settings.view25;
    settings.userViewChoice = true;
    saveShellSettings();
    applySettingsUI();
    render();
  });
  el('draw-decline')?.addEventListener('click', async () => {
    try {
      const data = await api('POST', '/api/rooms/' + roomCode + '/draw-decline', {});
      drawOfferBy = null;
      message = '已拒絕求和，對局繼續。';
      if (data.game) adoptGame(data.game); else render();
    } catch {
      // Older backend without draw-decline: clear locally, game continues.
      drawOfferBy = null;
      message = '已拒絕求和，對局繼續。';
      render();
    }
  });
  el('replay-exit')?.addEventListener('click', () => {
    replayData = null;
    spectating = false;
    winnerSide = null; endReasonText = null; gameFinished = false; gameOverKey = '';
    const exitBtn = el('replay-exit') as HTMLButtonElement | null;
    if (exitBtn) exitBtn.hidden = true;
    startOfflineGame(createGame(difficultyEl.value as Difficulty));
    message = '已退出回放，回到離線單人新局。';
    render();
  });
  const bindToggle = (id: string, apply: (on: boolean) => void): void => {
    el(id)?.addEventListener('change', () => {
      const input = el(id) as HTMLInputElement;
      apply(input.checked);
      saveShellSettings();
      applySettingsUI();
      render();
    });
  };
  bindToggle('set-voice', (on) => { settings.voice = on; if (on) playVoice('login', true); });
  bindToggle('set-subtitle', (on) => { settings.subtitle = on; renderSubtitle(); });
  bindToggle('set-music', (on) => { settings.music = on; setMusic(on); });
  bindToggle('set-view25', (on) => { settings.view25 = on; settings.userViewChoice = true; });
  bindToggle('set-ambience', (on) => { settings.ambience = on; });
  bindToggle('set-reduced', (on) => { settings.reduced = on; });
  bindToggle('set-anim2', (on) => { settings.anim = on; });
  bindToggle('set-hints2', (on) => { settings.hints = on; });
  bindToggle('set-lines2', (on) => { settings.lines = on; });
  const bindRange = (id: string, apply: (v: number) => void): void => {
    el(id)?.addEventListener('input', () => {
      const input = el(id) as HTMLInputElement;
      apply(Number(input.value) || 0);
      saveShellSettings();
    });
  };
  bindRange('set-voice-vol', (v) => { settings.voiceVol = v; });
  bindRange('set-sfx-vol', (v) => { settings.sfxVol = v; });
  bindRange('set-music-vol', (v) => { settings.musicVol = v; if (settings.music) setMusic(true); });
  el('voice-preview')?.addEventListener('click', () => playVoice('login', true));
  // Idle voice: gentle, long cooldown, only during my turn in game view.
  if (typeof window.setInterval === 'function') {
    window.setInterval(() => {
      if (currentView === 'game' && settings.voice && myTurn() && Date.now() - lastVoiceAt > 60000) {
        playVoice('idle');
      }
    }, 30000);
  }
}

loadLocalMeta();
loadShellSettings();
wireOnlineButtons();
wireShell();
applySettingsUI();
renderShell();
showView('home');
say('start');
render();
startAmbience();
void initOnline();
if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator && window.location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('./sw.js').catch(() => undefined);
}
