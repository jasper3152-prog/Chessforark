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
let commandPieceId: string | null = null;
let commandCollapsed = false;
let previewSkill: SkillAction | null = null;
let previewCard: CardAction | null = null;
let commandRenderKey = '';
let casting = false;
let resignArmed = false;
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
  theme: 'terminal', userViewChoice: false, fxLevel: 'high', fxUserChoice: false,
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
let lastFx: { x: number; y: number; kind: string; side: string; skill: string } | null = null;
let fxFresh = false; // fx ring/pop plays once, not on every re-render
let lastTo: { x: number; y: number } | null = null;
let bannerKey = '';
let backendReady = false;
let socketOpen = false;
let socketClosed = false;
interface OnlinePlayer {
  displayName?: string; rating?: number; side?: Side; ready?: boolean;
  present?: boolean; isGuest?: boolean; bound?: boolean;
}
let onlineRoom: any = null;
let onlinePlayers: Record<Side, OnlinePlayer | null> = { tribunal: null, seaborn: null };
let spectatorCount = 0;
let matchmakingState: 'idle' | 'searching' | 'matched' = 'idle';
let turnDeadlineAt: number | null = null;
let turnPausedRemainingMs: number | null = null;
let reconnectAttempt = 0;
let reconnectDeadline = 0;
let reconnectTimer: unknown = null;
let socketIntentionalClose = false;
let onlineLobbyKey = '';
let onlineMatchbarKey = '';
let settlementRenderKey = '';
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
function setFx(x: number, y: number, kind: string, side = 'tribunal', skill = ''): void {
  lastFx = { x, y, kind, side, skill };
  fxFresh = true;
}


// ---------- faction FX system: canvas particles + CSS signatures ----------
// Tribunal language: warm gold lantern light, white dust, straight sword
// lines, bell ripples. Seaborn language: deep-sea water, bubbles, tentacle
// afterimages, bioluminescent motes, vortex currents. Cyan stays selection,
// orange stays enemy hints (rationed colors are not reused as faction paint).
interface FxParticle {
  x: number; y: number; vx: number; vy: number; life: number; maxLife: number;
  size: number; color: string; shape: string; rot: number; vr: number; grav: number;
  delay: number; sway: number; stretch: number;
}
let fxParticles: FxParticle[] = [];
let fxRaf = 0;
let fxLastFrame = 0;
let fxDpr = 1;
// Quality-first caps (Doctor lifted the size restraint): high is deliberately
// lush, while frame-rate protection + low/off + reduced-motion still protect
// phones. Particles are layered in waves rather than one uniform burst.
const FX_CAP = { off: 0, low: 180, high: 560 } as Record<string, number>;
function fxLevel(): string {
  if (!settings.anim || settings.reduced) return 'off';
  return settings.fxLevel || 'high';
}
function fxPalette(side: string, kind: string): string[] {
  if (kind === 'shieldbreak' || kind === 'corehit') return ['#EAFBFC', '#AEE6F2', '#F5F5F2', '#FF7A1A'];
  if (side === 'seaborn') return ['#7FD4F2', '#9FD8DE', '#2E7F8F', '#BFF3F5', '#57B7C4'];
  return ['#F2C14E', '#FFE9A8', '#FFF6D8', '#F5F5F2', '#D9A83E'];
}
function fxShapeFor(side: string, kind: string, skill: string): string {
  if (kind === 'capture' || kind === 'shieldbreak' || kind === 'corehit') return 'shard';
  if (kind === 'trapped' || skill === 'queen' && side === 'seaborn') return 'bubble';
  if (skill === 'knight' || skill === 'queen' && side === 'tribunal') return 'spark';
  if (side === 'seaborn') return kind === 'move' ? 'bubble' : 'mote';
  return kind === 'move' ? 'dust' : 'spark';
}
function spawnBoardFx(kind: string, side: string, skill: string, cellX: number, cellY: number): void {
  const level = fxLevel();
  if (level === 'off') return;
  const canvas = el('fx-canvas') as HTMLCanvasElement | null;
  const board = el('board');
  if (!canvas || !board || typeof canvas.getContext !== 'function') return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const wrap = el('board-wrap');
  const w = (wrap as HTMLElement)?.clientWidth || 640;
  const h = (wrap as HTMLElement)?.clientHeight || 640;
  // Crisp on retina / large displays; cap DPR at 2 for phone frame budget.
  fxDpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
  const pixelW = Math.round(w * fxDpr);
  const pixelH = Math.round(h * fxDpr);
  if (canvas.width !== pixelW || canvas.height !== pixelH) {
    canvas.width = pixelW;
    canvas.height = pixelH;
    canvas.style.width = w + 'px';
    canvas.style.height = h + 'px';
  }
  const bw = (board as HTMLElement).clientWidth || w - 28;
  const bx = (board as HTMLElement).offsetLeft || 14;
  const by = (board as HTMLElement).offsetTop || 14;
  const dispX = flipped ? 7 - cellX : cellX;
  const dispY = flipped ? 7 - cellY : cellY;
  const cx = bx + (dispX + 0.5) * bw / 8;
  const cy = by + (dispY + 0.5) * bw / 8 * (settings.view25 ? 0.86 : 1);
  const base = kind === 'capture' || kind === 'shieldbreak' || kind === 'corehit' ? 86
    : kind === 'skill' || kind === 'card' || kind === 'promotion' ? 78
    : kind === 'tide' || kind === 'trapped' ? 58 : 34;
  const count = Math.round(base * (level === 'low' ? 0.42 : 1));
  const colors = fxPalette(side, kind);
  const primaryShape = fxShapeFor(side, kind, skill);
  const secondaryShape = side === 'seaborn' ? 'foam' : 'ember';
  const tertiaryShape = side === 'seaborn' ? 'bubble' : 'dust';
  const pushParticle = (shape: string, delay: number, scale: number): void => {
    const ang = Math.random() * Math.PI * 2;
    const speed = (0.35 + Math.random() * (kind === 'move' ? 1.25 : 3.1)) * scale;
    fxParticles.push({
      x: cx + (Math.random() - 0.5) * bw / 9,
      y: cy + (Math.random() - 0.5) * bw / 11,
      vx: Math.cos(ang) * speed * (shape === 'spark' ? 1.45 : shape === 'trail' ? 1.2 : 1),
      vy: Math.sin(ang) * speed * 0.72 -
        (shape === 'bubble' || shape === 'foam' ? 1.35 : side === 'seaborn' ? 0.8 : 0.62),
      life: 0, maxLife: 42 + Math.random() * 42,
      size: (1.2 + Math.random() * 3.6) * (shape === 'ring' ? 2.2 : 1),
      color: colors[Math.floor(Math.random() * colors.length)],
      shape, rot: Math.random() * 6.28, vr: (Math.random() - 0.5) * 0.34,
      grav: shape === 'shard' ? 0.095 : shape === 'bubble' || shape === 'foam' ? -0.038 : 0.012,
      delay, sway: 0.4 + Math.random() * 1.4, stretch: 0.8 + Math.random() * 1.8,
    });
  };
  // Three waves: anticipation motes, impact burst, dissipation tail.
  for (let i = 0; i < count; i++) {
    const wave = i / Math.max(1, count);
    if (wave < 0.18) pushParticle(tertiaryShape, 0, 0.55);
    else if (wave < 0.72) pushParticle(primaryShape, 2 + Math.random() * 4, 1);
    else pushParticle(i % 3 === 0 ? 'trail' : secondaryShape, 7 + Math.random() * 10, 0.78);
  }
  // Expanding faction rings: lantern halo / bell ripple vs water ring.
  const rings = level === 'low' ? 1 : 3;
  for (let i = 0; i < rings; i++) pushParticle('ring', i * 6, 0.18 + i * 0.08);
  if (kind === 'capture' || kind === 'corehit' || kind === 'shieldbreak') {
    document.body.classList.add('fx-hitstop');
    window.setTimeout(() => document.body.classList.remove('fx-hitstop'), level === 'low' ? 45 : 75);
  }
  const cap = FX_CAP[level] || 90;
  if (fxParticles.length > cap) fxParticles.splice(0, fxParticles.length - cap);
  startFxLoop(canvas, ctx);
}
function startFxLoop(canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D): void {
  if (fxRaf || typeof window.requestAnimationFrame !== 'function') return;
  const frame = (now: number): void => {
    fxRaf = 0;
    if (document.hidden || fxLevel() === 'off') { fxParticles = []; ctx.clearRect(0, 0, canvas.width, canvas.height); return; }
    // Frame-rate protection: skip particle updates on slow frames.
    const dt = fxLastFrame ? now - fxLastFrame : 16;
    fxLastFrame = now;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(fxDpr, 0, 0, fxDpr, 0, 0);
    if (dt < 50) {
      fxParticles = fxParticles.filter((p) => {
        if (p.delay > 0) { p.delay--; return true; }
        return ++p.life < p.maxLife;
      });
      for (const p of fxParticles) {
        if (p.delay > 0) continue;
        // Physics: drag (ease-out travel), gravity/buoyancy, bubble wobble.
        const drag = p.shape === 'bubble' || p.shape === 'foam' ? 0.985 : p.shape === 'shard' ? 0.992 : 0.94;
        p.vx *= drag; p.vy = p.vy * drag + p.grav;
        p.x += p.vx + ((p.shape === 'bubble' || p.shape === 'foam')
          ? Math.sin(p.life * 0.35 + p.rot) * 0.45 * p.sway : 0);
        p.y += p.vy; p.rot += p.vr;
        // Three beats: fast attack, brief hold, long dissipation.
        const t = p.life / p.maxLife;
        const alpha = t < 0.12 ? t / 0.12 : t < 0.34 ? 1 : Math.max(0, 1 - (t - 0.34) / 0.66);
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.translate(p.x, p.y);
        const shrink = t < 0.34 ? 1 : 1 - (t - 0.34) * 0.55;
        ctx.scale(shrink, shrink);
        ctx.rotate(p.rot);
        ctx.fillStyle = p.color;
        ctx.strokeStyle = p.color;
        if (p.shape === 'shard') {
          ctx.beginPath(); ctx.moveTo(0, -p.size * 1.8); ctx.lineTo(p.size, p.size); ctx.lineTo(-p.size, p.size * 0.6); ctx.closePath(); ctx.fill();
        } else if (p.shape === 'bubble') {
          ctx.lineWidth = 1.4; ctx.beginPath(); ctx.arc(0, 0, p.size * 1.5, 0, 6.29); ctx.stroke();
          ctx.beginPath(); ctx.arc(-p.size * 0.5, -p.size * 0.5, p.size * 0.35, 0, 6.29); ctx.fill();
        } else if (p.shape === 'spark' || p.shape === 'trail') {
          ctx.lineWidth = p.shape === 'trail' ? 1.2 : 1.8;
          ctx.beginPath();
          ctx.moveTo(-p.size * 2.4 * p.stretch, 0);
          ctx.lineTo(p.size * 2.4 * p.stretch, 0);
          ctx.stroke();
        } else if (p.shape === 'ring') {
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.ellipse(0, 0, p.size * (2 + t * 9), p.size * (0.8 + t * 3.4), 0, 0, 6.29);
          ctx.stroke();
        } else if (p.shape === 'foam') {
          ctx.beginPath(); ctx.arc(0, 0, p.size * 1.15, 0, 6.29); ctx.fill();
          ctx.beginPath(); ctx.arc(p.size * 1.1, p.size * 0.35, p.size * 0.72, 0, 6.29); ctx.fill();
        } else if (p.shape === 'ember') {
          ctx.beginPath(); ctx.arc(0, 0, p.size * 0.82, 0, 6.29); ctx.fill();
          ctx.globalAlpha = alpha * 0.42;
          ctx.beginPath(); ctx.arc(0, 0, p.size * 1.9, 0, 6.29); ctx.fill();
        } else {
          ctx.beginPath(); ctx.arc(0, 0, p.size, 0, 6.29); ctx.fill();
        }
        ctx.restore();
      }
    }
    if (fxParticles.length) fxRaf = window.requestAnimationFrame(frame);
    else ctx.clearRect(0, 0, canvas.width, canvas.height);
  };
  fxRaf = window.requestAnimationFrame(frame);
}
let screenFxKey = '';
let lastTurnRendered = '';
function screenFx(kind: string): void {
  const host = el('fx-screen');
  if (!host || fxLevel() === 'off') return;
  const key = kind + '|' + state.round + '|' + seq;
  if (key === screenFxKey) return;
  screenFxKey = key;
  host.className = 'show fx-screen-' + kind;
  window.setTimeout(() => { host.className = ''; }, kind === 'tide-surge' ? 2400 : 2600);
  if (kind === 'corehit' || kind === 'shieldbreak') {
    const wrap = el('board-wrap');
    if (wrap) {
      wrap.classList.remove('fx-shake');
      void (wrap as HTMLElement).offsetWidth;
      wrap.classList.add('fx-shake');
      window.setTimeout(() => wrap.classList.remove('fx-shake'), 520);
    }
  }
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
    if (socketOpen) {
      cls = 'online';
      text = (spectating ? '觀戰 ' : '連線房間 ') + (roomCode || '') +
        (spectatorCount ? ' · 觀戰 ' + spectatorCount : '');
    } else if (socketClosed) {
      cls = 'down';
      text = reconnectDeadline && Date.now() < reconnectDeadline
        ? '連線中斷 · 自動重連中' : '連線中斷';
    } else { cls = 'waiting'; text = reconnectAttempt ? '重新連線中…' : '連線中…'; }
  } else if (mode === 'cloud') { cls = 'cloud'; text = '雲端存檔'; }
  else if (backendReady) { cls = 'cloud'; text = '後台已連線 · 離線單人'; }
  dot.className = 'conn-dot ' + cls;
  label.textContent = text;
}

// ---------- online presentation: lobby, nameplates, reconnect ----------
// Presentation principles learned from public fan-remake descriptions:
// room state first, persistent player nameplates, explicit presence and
// reconnect state, and a two-sided settlement report. Layout/art are ours.
function adoptRoom(room: any): void {
  if (!room) return;
  onlineRoom = room;
  if (room.code) roomCode = room.code;
  spectatorCount = Number(room.spectatorCount || 0);
  if (room.players) {
    onlinePlayers = {
      tribunal: room.players.host || onlinePlayers.tribunal,
      seaborn: room.players.guest || null,
    };
  }
  if (room.status === 'playing') matchmakingState = 'matched';
  renderConn();
}
function playerForSide(side: Side): OnlinePlayer | null {
  const player = onlinePlayers[side];
  if (player) return player;
  if (mode === 'online' && side === mySide && !spectating) {
    return { displayName: doctorName, side, present: socketOpen, ready: false };
  }
  return null;
}
function onlineChip(text: string, cls = ''): HTMLElement {
  const chip = document.createElement('span');
  chip.className = 'online-chip' + (cls ? ' ' + cls : '');
  chip.textContent = text;
  return chip;
}
function onlinePlayerCard(side: Side, context: 'lobby' | 'match' | 'settlement'): HTMLElement {
  const player = playerForSide(side) ||
    (context === 'lobby' && side === 'tribunal'
      ? { displayName: doctorName, side, present: backendReady, ready: false }
      : null);
  const waiting = !player;
  const card = document.createElement('div');
  card.className = (context === 'match' ? 'match-player ' : context === 'settlement' ? 'settlement-player ' : 'online-player ') +
    side + (waiting ? ' waiting' : '') +
    (context === 'match' && mode === 'online' && !isOver() && state.turn === side ? ' turn' : '') +
    (context === 'settlement' && effectiveWinner() === side ? ' winner' : '') +
    (context === 'settlement' && effectiveWinner() && effectiveWinner() !== side ? ' loser' : '');
  if (context !== 'match') {
    const sideEl = document.createElement('div');
    sideEl.className = 'p-side';
    sideEl.textContent = side === 'tribunal' ? 'TRIBUNAL // 審判庭' : 'SEABORN // 海嗣';
    card.appendChild(sideEl);
  }
  card.appendChild(side === 'tribunal' && context === 'settlement' && effectiveWinner() === 'tribunal'
    ? ireneVideo('settlement-video', 'win')
    : artFigure(side, 'queen', 'brave', 'art-figure online-figure'));
  const info = document.createElement('div');
  info.className = 'p-info';
  const name = document.createElement('div');
  name.className = 'p-name';
  name.textContent = player?.displayName ||
    (context === 'lobby' || mode === 'online' ? '等待對手加入' : side === 'tribunal' ? doctorName : '海嗣 AI');
  info.appendChild(name);
  const meta = document.createElement('div');
  meta.className = 'p-meta';
  const rating = typeof player?.rating === 'number' ? 'Elo ' + player.rating : 'Elo --';
  const account = player ? (player.bound ? '已綁定帳號' : player.isGuest ? '訪客帳號' : '帳號') : '尚未入座';
  meta.textContent = context === 'match'
    ? sideLabel(side) + '｜' + rating
    : sideLabel(side) + '｜' + rating + '｜' + account;
  info.appendChild(meta);
  if (context === 'settlement') {
    const result = document.createElement('div');
    result.className = 'settlement-result';
    result.textContent = !effectiveWinner() ? 'DRAW' : effectiveWinner() === side ? 'VICTORY' : 'DEFEAT';
    info.appendChild(result);
    const counts = terrainCounts(state);
    const alive = state.pieces.filter((q) => q.side === side && q.alive).length;
    const core = state.pieces.find((q) => q.side === side && q.type === 'king');
    const stats = document.createElement('div');
    stats.className = 'p-stats';
    stats.textContent = '存活棋子 ' + alive + '/16｜領地 ' +
      (side === 'tribunal' ? counts.light : counts.sea) + ' 格｜' +
      (side === 'tribunal' ? '燈火 ' : '潮力 ') + state.resources[side] +
      '｜核心 ' + (core?.alive ? (core.shield ? '護盾完整' : '護盾已破') : '已擊破');
    info.appendChild(stats);
  } else {
    const chips = document.createElement('div');
    chips.className = 'online-chips';
    if (waiting) chips.appendChild(onlineChip('等待入座', 'warn'));
    else {
      const present = side === mySide && !spectating ? socketOpen : player?.present;
      chips.appendChild(onlineChip(present ? '在線' : '離線／重連中', present ? 'ok' : 'down'));
      if (onlineRoom?.status === 'waiting') {
        chips.appendChild(onlineChip(player?.ready ? '已準備' : '未準備', player?.ready ? 'ok' : 'warn'));
      } else if (mode === 'online' && !isOver()) {
        chips.appendChild(onlineChip(state.turn === side ? '行動中' : '等待行動', state.turn === side ? 'turn' : ''));
      }
      if (side === mySide && !spectating) chips.appendChild(onlineChip('你'));
      if (spectating) chips.appendChild(onlineChip('觀戰視角'));
    }
    info.appendChild(chips);
  }
  card.appendChild(info);
  return card;
}
function onlineVsMark(codeText: string): HTMLElement {
  const vs = document.createElement('div');
  vs.className = 'online-vs';
  const mark = document.createElement('div');
  mark.className = 'vs-mark';
  const markText = document.createElement('span');
  markText.textContent = 'VS';
  mark.appendChild(markText);
  vs.appendChild(mark);
  const code = document.createElement('div');
  code.className = 'vs-code';
  code.textContent = codeText;
  vs.appendChild(code);
  return vs;
}
function renderOnlineStatus(): void {
  const host = el('online-status');
  const copyBtn = el('room-copy') as HTMLButtonElement | null;
  const reconnectBtn = el('room-reconnect') as HTMLButtonElement | null;
  if (copyBtn) copyBtn.hidden = !(mode === 'online' && roomCode);
  if (reconnectBtn) reconnectBtn.hidden = !(mode === 'online' && roomCode && !socketOpen);
  if (!host) return;
  let text = '';
  let cls = '';
  if (matchmakingState === 'searching') {
    text = '快速配對中：依 Elo 接近程度尋找對手；配對成功會自動進入房間。';
  } else if (mode === 'online' && !socketOpen && reconnectDeadline) {
    const remain = Math.max(0, Math.ceil((reconnectDeadline - Date.now()) / 1000));
    if (remain > 0) {
      text = '連線中斷：正在自動重連（第 ' + Math.max(1, reconnectAttempt) +
        ' 次），寬限剩餘約 ' + remain + ' 秒；步時已暫停，回到原局不會重開。';
      cls = 'warn';
    } else {
      text = '重連寬限已結束：若對局已結算，請看結算與戰績；也可開新房間再戰。';
      cls = 'down';
    }
  } else if (mode === 'online' && onlineRoom?.status === 'waiting') {
    text = onlinePlayers.seaborn
      ? '雙方已入座：兩邊都按「準備」後開局。房主執審判庭，客人執海嗣。'
      : '房間已建立：把房間碼給對手加入；等待期間可先按「準備」。';
  } else if (mode === 'online' && spectating) {
    text = '觀戰中（唯讀）：可看雙方名牌、步時與聊天，不能走子或發言。';
  } else if (mode === 'online' && onlineRoom?.status === 'playing') {
    const oppSide: Side = mySide === 'tribunal' ? 'seaborn' : 'tribunal';
    const opp = playerForSide(oppSide);
    text = '對局進行中：對手 ' + (opp?.displayName || '未知') +
      (opp?.present ? ' 在線。' : ' 目前離線，等待其在 120 秒寬限內重連。') +
      (spectatorCount ? ' 觀戰 ' + spectatorCount + ' 人。' : '');
    if (opp && !opp.present) cls = 'warn';
  }
  host.className = text ? 'show' + (cls ? ' ' + cls : '') : '';
  host.textContent = text;
}
function renderOnlineLobby(): void {
  const host = el('online-lobby');
  renderOnlineStatus();
  if (!host) return;
  const key = JSON.stringify([
    mode, roomCode, onlineRoom?.status, onlinePlayers, spectatorCount,
    spectating, matchmakingState, backendReady, mySide, socketOpen, doctorName,
  ]);
  if (key === onlineLobbyKey && host.children.length) return;
  onlineLobbyKey = key;
  host.innerHTML = '';
  if (onlineRoom?.status === 'playing' && mode === 'online') {
    const summary = document.createElement('div');
    summary.className = 'online-step active';
    const oppSide: Side = mySide === 'tribunal' ? 'seaborn' : 'tribunal';
    summary.textContent = '房間 ' + (roomCode || '') + ' 對局中｜你執' + sideLabel(mySide) +
      '｜對手 ' + (playerForSide(oppSide)?.displayName || '未知') +
      '｜觀戰 ' + spectatorCount + ' 人';
    host.appendChild(summary);
    return;
  }
  const versus = document.createElement('div');
  versus.className = 'online-versus depth-scene';
  versus.appendChild(onlinePlayerCard('tribunal', 'lobby'));
  versus.appendChild(onlineVsMark(roomCode ? 'ROOM ' + roomCode : matchmakingState === 'searching' ? 'MATCHING' : 'LOBBY'));
  versus.appendChild(onlinePlayerCard('seaborn', 'lobby'));
  host.appendChild(versus);
  const steps = document.createElement('div');
  steps.className = 'online-steps';
  const stepDefs: [string, string, boolean][] = [
    ['01 入座', '開房間、輸入房間碼加入，或快速配對。', !onlineRoom],
    ['02 準備', '雙方立繪對峙、確認 Elo 與在線狀態後按準備。', onlineRoom?.status === 'waiting'],
    ['03 對局', '每步 90 秒；斷線暫停步時，120 秒內自動重連回原局。', false],
  ];
  for (const [title, desc, active] of stepDefs) {
    const step = document.createElement('div');
    step.className = 'online-step' + (active ? ' active' : '');
    const b = document.createElement('b');
    b.textContent = title + ' ';
    step.appendChild(b);
    const descEl = document.createElement('span');
    descEl.textContent = desc;
    step.appendChild(descEl);
    steps.appendChild(step);
  }
  host.appendChild(steps);
}
function onlineClockText(): { value: string; label: string; paused: boolean } {
  if (isOver()) return { value: '--', label: '已結算', paused: false };
  if (turnPausedRemainingMs !== null) {
    return { value: String(Math.ceil(turnPausedRemainingMs / 1000)), label: '步時暫停', paused: true };
  }
  if (turnDeadlineAt) {
    return { value: String(Math.max(0, Math.ceil((turnDeadlineAt - Date.now()) / 1000))), label: '本步剩餘', paused: false };
  }
  return { value: '90', label: '每步秒數', paused: false };
}
function updateOnlineClock(): void {
  const val = el('online-clock-value');
  const label = el('online-clock-label');
  const box = el('online-clock');
  if (!val || !label || !box) return;
  const clock = onlineClockText();
  val.textContent = clock.value;
  label.textContent = clock.label;
  box.className = 'match-clock' + (clock.paused ? ' paused' : '');
}
function renderOnlineMatchbar(): void {
  const host = el('online-matchbar');
  if (!host) return;
  const show = mode === 'online' && !!onlineRoom;
  host.className = show ? 'show' : '';
  if (!show) { host.innerHTML = ''; onlineMatchbarKey = ''; return; }
  const key = JSON.stringify([
    roomCode, onlineRoom?.status, onlinePlayers, spectatorCount, spectating,
    mySide, socketOpen, state.turn, state.phase, isOver(), turnPausedRemainingMs !== null,
  ]);
  if (key !== onlineMatchbarKey || !host.children.length) {
    onlineMatchbarKey = key;
    host.innerHTML = '';
    const bar = document.createElement('div');
    bar.className = 'matchbar';
    bar.appendChild(onlinePlayerCard('tribunal', 'match'));
    const clock = document.createElement('div');
    clock.id = 'online-clock';
    clock.className = 'match-clock';
    const val = document.createElement('div');
    val.id = 'online-clock-value';
    val.className = 'clock-val num';
    const label = document.createElement('div');
    label.id = 'online-clock-label';
    label.className = 'clock-label';
    clock.appendChild(val);
    clock.appendChild(label);
    bar.appendChild(clock);
    bar.appendChild(onlinePlayerCard('seaborn', 'match'));
    host.appendChild(bar);
  }
  updateOnlineClock();
}
function cancelReconnect(): void {
  if (reconnectTimer) { clearTimeout(reconnectTimer as never); reconnectTimer = null; }
  reconnectAttempt = 0;
  reconnectDeadline = 0;
}
function scheduleReconnect(): void {
  if (mode !== 'online' || !roomCode || reconnectTimer) return;
  if (!reconnectDeadline) reconnectDeadline = Date.now() + 120_000;
  if (Date.now() >= reconnectDeadline) { renderOnlineStatus(); renderConn(); return; }
  reconnectAttempt++;
  const delay = Math.min(15_000, 1000 * Math.pow(2, Math.min(4, reconnectAttempt - 1)));
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    if (mode === 'online' && roomCode && !socketOpen) connectSocket();
    render();
  }, delay);
  renderOnlineStatus();
  renderConn();
}
function reconnectNow(): void {
  if (mode !== 'online' || !roomCode) return;
  if (reconnectTimer) { clearTimeout(reconnectTimer as never); reconnectTimer = null; }
  if (!reconnectDeadline) reconnectDeadline = Date.now() + 120_000;
  if (socket && socket.readyState !== WebSocket.OPEN) {
    socketIntentionalClose = true;
    try { socket.close(); } catch { /* reconnect below */ }
    socket = null;
  }
  socketClosed = false;
  connectSocket();
  render();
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
  const previewCells = new Set<string>();
  let previewFocusCell = '';
  const addPreview = (targetPieceId: string | null, tx: number | null, ty: number | null): void => {
    if (tx !== null && ty !== null) { previewCells.add(tx + ',' + ty); previewFocusCell = tx + ',' + ty; return; }
    const tp = targetPieceId ? getPiece(state, targetPieceId) : null;
    if (tp) { previewCells.add(tp.x + ',' + tp.y); previewFocusCell = tp.x + ',' + tp.y; }
  };
  if (previewSkill && myTurn() && state.phase === 'skill') {
    for (const a of legalSkills(state).filter((k) => k.pieceId === previewSkill!.pieceId)) addPreview(a.targetPieceId, a.targetX, a.targetY);
    addPreview(previewSkill.targetPieceId, previewSkill.targetX, previewSkill.targetY);
  }
  if (previewCard && myTurn() && state.phase === 'skill') addPreview(previewCard.targetPieceId, previewCard.targetX, previewCard.targetY);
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
  if (lastTurnRendered && lastTurnRendered !== state.turn + '|' + state.round && fxLevel() !== 'off') {
    const wrap = el('board-wrap');
    if (wrap) {
      wrap.classList.remove('turn-scan');
      void (wrap as HTMLElement).offsetWidth;
      wrap.classList.add('turn-scan');
      window.setTimeout(() => wrap.classList.remove('turn-scan'), 650);
    }
  }
  lastTurnRendered = state.turn + '|' + state.round;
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
      if (piece && piece.id === commandPieceId) cell.classList.add('command-focus');
      if (previewCells.has(x + ',' + y)) cell.classList.add('skill-preview-range');
      if (previewFocusCell === x + ',' + y) cell.classList.add('skill-preview-target');
      if (lastTo && lastTo.x === x && lastTo.y === y) cell.classList.add('last-to');
      if (showFx && lastFx && lastFx.x === x && lastFx.y === y) {
        cell.classList.add('fx-ring');
        cell.classList.add('fx-' + lastFx.kind);
        cell.classList.add('fx-side-' + lastFx.side);
        if (lastFx.skill) cell.classList.add('fx-skill-' + lastFx.side + '-' + lastFx.skill);
      }
      if (lastTo && lastTo.x === x && lastTo.y === y && lastFx) cell.classList.add('trail-' + lastFx.side);
      const fx = document.createElement('span');
      fx.className = 'terrain-fx ' + (terrain === 'sea' ? 'sea-fx' : terrain === 'light' ? 'light-fx' : 'stone-fx') +
        ' fx-v' + ((x * 3 + y * 5) % 4) + (frontier && terrain !== 'normal' ? ' frontier-fx' : '');
      fx.setAttribute('aria-hidden', 'true');
      for (const layerCls of ['fx-a', 'fx-b']) {
        const layer = document.createElement('i');
        layer.className = layerCls;
        fx.appendChild(layer);
      }
      cell.appendChild(fx);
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
        figWrap.appendChild(buildFigure(piece.side, piece.type, piece.trait));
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
  if (showFx && lastFx) spawnBoardFx(lastFx.kind, lastFx.side, lastFx.skill, lastFx.x, lastFx.y);
  fxFresh = false;
  renderSkills();
  renderCards();
  renderSelectedArt();
  renderCommandPanel();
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
  renderOnlineLobby();
  renderOnlineMatchbar();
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

function skillIconSvg(side: Side, type: string): string {
  const c = side === 'tribunal' ? '#F2C14E' : '#7FD8C9';
  const paths: Record<string, string> = {
    pawn: '<path d="M24 6 L40 24 L24 42 L8 24 Z"/><circle cx="24" cy="24" r="5"/>',
    knight: '<path d="M10 38 L34 10 M26 8 L38 10 L36 22 M12 30 L20 38"/>',
    bishop: '<path d="M24 6 V42 M12 18 H36 M24 6 L34 18 M24 6 L14 18"/>',
    rook: '<path d="M8 14 H40 M14 14 V38 M34 14 V38 M8 38 H40 M24 20 V32"/>',
    queen: side === 'tribunal' ? '<path d="M8 40 L34 8 M28 6 L40 8 L38 20 M10 28 L18 36 M34 34 h6 v6 h-6 z"/>' : '<circle cx="16" cy="30" r="7"/><circle cx="30" cy="22" r="9"/><circle cx="24" cy="36" r="5"/>',
    king: side === 'tribunal' ? '<circle cx="24" cy="24" r="13"/><circle cx="24" cy="24" r="6"/><path d="M24 4 V12 M24 36 V44 M4 24 H12 M36 24 H44"/>' : '<circle cx="24" cy="24" r="8"/><path d="M24 6 C34 14 34 34 24 42 C14 34 14 14 24 6 Z"/>',
  };
  return '<svg viewBox="0 0 48 48" aria-hidden="true" fill="none" stroke="' + c + '" stroke-width="2.4" stroke-linecap="square">' + (paths[type] || paths.pawn) + '</svg>';
}

function castWithCharge(kind: 'skill' | 'card', actorId: string | null, event: GameEvent, label: string): void {
  if (casting || pendingSubmit) return;
  const actor = actorId ? getPiece(state, actorId) : null;
  message = (kind === 'skill' ? '技能蓄力：' : '判令卡：') + label;
  if (actor) { fxPieceId = actor.id; fxState = 'skill'; commandPieceId = actor.id; }
  const doCast = (): void => {
    casting = false;
    previewSkill = null; previewCard = null; commandRenderKey = '';
    submit(event);
  };
  if (settings.anim && !settings.reduced && fxLevel() !== 'off') {
    casting = true;
    document.body.classList.add('casting');
    render();
    window.setTimeout(() => { document.body.classList.remove('casting'); doCast(); }, 240);
  } else doCast();
}

function renderCommandPanel(): void {
  const host = el('command-panel');
  if (!host) return;
  const piece = commandPieceId ? getPiece(state, commandPieceId) : null;
  const show = !!piece && piece.alive && !isOver() && (myTurn() || spectating);
  if (!show) {
    if (commandRenderKey !== 'hidden') { host.innerHTML = ''; host.hidden = true; commandRenderKey = 'hidden'; }
    return;
  }
  const def = SKILL_DEFS[piece.side][piece.type];
  const actions = myTurn() && state.phase === 'skill' && piece.side === mySide
    ? legalSkills(state).filter((a) => a.pieceId === piece.id) : [];
  const key = [piece.id, piece.x, piece.y, piece.cooldown, state.phase, state.turn, state.resources[piece.side],
    commandCollapsed, previewSkill ? previewSkill.pieceId + previewSkill.label : '', casting, spectating].join('|');
  if (key === commandRenderKey && host.children.length) return;
  commandRenderKey = key;
  host.hidden = false;
  host.innerHTML = '';
  const panel = document.createElement('div');
  panel.className = 'command-panel side-' + piece.side + (commandCollapsed ? ' collapsed' : '') + (casting ? ' charging' : '');
  panel.setAttribute('role', 'group');
  panel.setAttribute('aria-label', PIECE_NAMES[piece.side][piece.type] + '指揮面板');
  const scan = document.createElement('span'); scan.className = 'command-scan'; scan.setAttribute('aria-hidden', 'true');
  panel.appendChild(scan);
  const art = document.createElement('div'); art.className = 'command-art depth-scene';
  art.appendChild(artFigure(piece.side, piece.type, piece.trait, 'art-figure command-figure'));
  const fileCode = document.createElement('span'); fileCode.className = 'command-file-code';
  fileCode.textContent = 'FILE-' + piece.side.toUpperCase() + '-' + piece.type.toUpperCase() + ' // ' + coordName(piece.x, piece.y);
  art.appendChild(fileCode);
  panel.appendChild(art);
  const main = document.createElement('div'); main.className = 'command-main';
  const head = document.createElement('div'); head.className = 'command-head';
  const title = document.createElement('span'); title.className = 'command-title';
  title.textContent = PIECE_NAMES[piece.side][piece.type];
  const en = document.createElement('span'); en.className = 'command-en';
  en.textContent = (piece.side === 'tribunal' ? 'TRIBUNAL' : 'SEABORN') + ' // ' + piece.type.toUpperCase() + ' // ' + (state.phase === 'move' ? 'DEPLOY' : 'SKILL PHASE');
  head.appendChild(title); head.appendChild(en);
  const collapse = document.createElement('button'); collapse.className = 'command-collapse'; collapse.setAttribute('type', 'button');
  collapse.textContent = commandCollapsed ? '展開' : '收合';
  collapse.setAttribute('aria-label', commandCollapsed ? '展開指揮面板' : '收合指揮面板');
  collapse.addEventListener('click', () => { commandCollapsed = !commandCollapsed; commandRenderKey = ''; render(); });
  head.appendChild(collapse);
  main.appendChild(head);
  if (!commandCollapsed) {
    const trait = document.createElement('div'); trait.className = 'command-trait';
    trait.textContent = '特性｜' + TRAIT_NAMES[piece.trait] + (willBeTrapped(state, piece) ? '｜受困：本回合不能移動／技能' : '');
    main.appendChild(trait);
    const skillRow = document.createElement('div'); skillRow.className = 'command-skill';
    const maxCd = Math.max(1, def.cooldown - (piece.trait === 'swift' ? 1 : 0));
    const cdPct = piece.cooldown <= 0 ? 100 : Math.max(8, Math.round((1 - piece.cooldown / maxCd) * 100));
    const icon = document.createElement('span'); icon.className = 'skill-icon-ring';
    icon.innerHTML = skillIconSvg(piece.side, piece.type);
    if (icon.style && typeof icon.style.setProperty === 'function') icon.style.setProperty('--cd-pct', cdPct + '%');
    const cdText = document.createElement('i'); cdText.className = 'skill-cd-text';
    cdText.textContent = piece.cooldown > 0 ? String(piece.cooldown) : 'READY';
    icon.appendChild(cdText);
    skillRow.appendChild(icon);
    const skillInfo = document.createElement('div'); skillInfo.className = 'command-skill-info';
    const skillName = document.createElement('span'); skillName.className = 'command-skill-name';
    skillName.textContent = def.name;
    const pips = document.createElement('span'); pips.className = 'cost-pips';
    pips.setAttribute('aria-label', resourceLabel(piece.side) + '成本 ' + def.cost + '，現有 ' + state.resources[piece.side]);
    for (let i = 0; i < def.cost; i++) {
      const pip = document.createElement('i');
      pip.className = 'cost-pip' + (i < state.resources[piece.side] ? ' lit' : '');
      pips.appendChild(pip);
    }
    const costText = document.createElement('span'); costText.className = 'command-cost';
    costText.textContent = resourceLabel(piece.side) + ' ' + def.cost + ' · 冷卻 ' + maxCd + (piece.cooldown > 0 ? '（剩 ' + piece.cooldown + '）' : ' · 就緒');
    const desc = document.createElement('span'); desc.className = 'command-skill-desc';
    desc.textContent = def.desc;
    skillInfo.appendChild(skillName); skillInfo.appendChild(pips); skillInfo.appendChild(costText); skillInfo.appendChild(desc);
    skillRow.appendChild(skillInfo);
    main.appendChild(skillRow);
    if (state.phase === 'skill' && piece.side === mySide && myTurn() && !spectating) {
      const targets = document.createElement('div'); targets.className = 'command-targets';
      if (!actions.length) {
        const none = document.createElement('span'); none.className = 'command-none';
        none.textContent = piece.cooldown > 0 ? '技能冷卻中，可選其他友軍或待機。'
          : state.resources[piece.side] < def.cost ? resourceLabel(piece.side) + '不足，可待機結束回合。'
          : '此棋子目前無合法技能目標，可選其他友軍或待機。';
        targets.appendChild(none);
      }
      for (const action of actions) {
        const btn = document.createElement('button'); btn.className = 'command-target' +
          (previewSkill && previewSkill.label === action.label ? ' previewing' : '');
        btn.setAttribute('type', 'button');
        btn.textContent = (previewSkill && previewSkill.label === action.label ? '確認施放｜' : '預覽｜') + displayLabel(action.label);
        btn.setAttribute('aria-label', btn.textContent);
        const preview = (): void => {
          if (!previewSkill || previewSkill.label !== action.label) {
            previewSkill = action; previewCard = null; commandRenderKey = '';
            message = '技能預覽：' + displayLabel(action.label) + '。高亮格為可影響範圍，再按一次確認施放。';
            render();
          }
        };
        btn.addEventListener('mouseenter', preview);
        btn.addEventListener('focus', preview);
        btn.addEventListener('click', () => {
          if (!previewSkill || previewSkill.label !== action.label) { preview(); return; }
          castWithCharge('skill', action.pieceId, {
            kind: 'skill', pieceId: action.pieceId,
            targetPieceId: action.targetPieceId || undefined,
            targetX: action.targetX ?? undefined, targetY: action.targetY ?? undefined,
          }, displayLabel(action.label));
        });
        targets.appendChild(btn);
      }
      main.appendChild(targets);
    }
    const ops = document.createElement('div'); ops.className = 'command-ops';
    const mkOp = (enLabel: string, zh: string, fn: () => void, disabled = false): void => {
      const b = document.createElement('button'); b.className = 'command-op'; b.setAttribute('type', 'button');
      b.disabled = disabled;
      const e = document.createElement('span'); e.className = 'op-en'; e.textContent = enLabel;
      const z = document.createElement('span'); z.className = 'op-zh'; z.textContent = zh;
      b.appendChild(e); b.appendChild(z);
      b.addEventListener('click', fn);
      ops.appendChild(b);
    };
    mkOp('MOVE', state.phase === 'move' ? '移動' : '已移動', () => {
      commandCollapsed = true; commandRenderKey = '';
      message = '移動：點亮起的格子。指揮面板已收合，棋盤全開。';
      render();
    }, state.phase !== 'move' || piece.side !== mySide || spectating);
    mkOp('SKILL', state.phase === 'skill' ? '技能預覽' : '移動後技能', () => {
      message = state.phase === 'skill'
        ? '技能：先預覽範圍高亮，再確認施放。任一友軍皆可，點其他友軍切換面板。'
        : '技能在移動後開放：先移動任一棋子，再由任一友軍放一次「' + def.name + '」。';
      render();
    }, spectating);
    mkOp('STANDBY', state.phase === 'skill' && piece.side === mySide ? '待機結束' : '待機／取消', () => {
      previewSkill = null; previewCard = null; commandRenderKey = '';
      if (state.phase === 'skill' && myTurn() && !spectating) {
        message = '待機：不放技能，回合結束。';
        commandPieceId = null;
        submit({ kind: 'endTurn' });
      } else {
        selected = null; commandPieceId = null;
        message = '待機：已取消選取。';
        render();
      }
    }, spectating);
    main.appendChild(ops);
  }
  panel.appendChild(main);
  host.appendChild(panel);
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
    const previewThis = (): void => {
      if (!previewSkill || previewSkill.label !== skill.label) {
        previewSkill = skill; previewCard = null; commandPieceId = skill.pieceId; commandCollapsed = false; commandRenderKey = '';
        render();
      }
    };
    btn.addEventListener('mouseenter', previewThis);
    btn.addEventListener('focus', previewThis);
    btn.addEventListener('click', () => {
      pendingFocus = true;
      castWithCharge('skill', skill.pieceId, {
        kind: 'skill', pieceId: skill.pieceId,
        targetPieceId: skill.targetPieceId || undefined,
        targetX: skill.targetX ?? undefined, targetY: skill.targetY ?? undefined,
      }, displayLabel(skill.label));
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
    const previewThisCard = (): void => {
      if (!previewCard || previewCard.label !== card.label) {
        previewCard = card; previewSkill = null; commandRenderKey = '';
        render();
      }
    };
    btn.addEventListener('mouseenter', previewThisCard);
    btn.addEventListener('focus', previewThisCard);
    btn.addEventListener('click', () => {
      pendingFocus = true;
      say('card');
      castWithCharge('card', commandPieceId, {
        kind: 'card', cardId: card.cardId,
        targetPieceId: card.targetPieceId || undefined,
        targetX: card.targetX ?? undefined, targetY: card.targetY ?? undefined,
      }, displayLabel(card.label));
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
        setFx(move.toX, move.toY,
          move.promoteTo ? 'promotion'
          : Math.abs(move.toX - (getPiece(state, move.pieceId)?.x ?? move.toX)) === 2 && getPiece(state, move.pieceId)?.type === 'king' ? 'castle'
          : move.captureId && getPiece(state, move.captureId)?.type === 'king' ? 'corehit'
          : move.captureId ? 'capture' : 'move', mySide);
        playSound(move.captureId ? 'capture' : 'move');
        selected = null;
        commandPieceId = move.pieceId; commandCollapsed = false; previewSkill = null; previewCard = null; commandRenderKey = '';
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
        label.textContent = distinct[0].promoteTo ? 'PROMOTION // 選擇升變形態' : 'CHAIN LEAP // 獵手連跳落點';
        choicesEl.appendChild(label);
        for (const move of distinct) {
          const btn = document.createElement('button');
          btn.className = 'choice-card';
          btn.setAttribute('type', 'button');
          if (move.promoteTo) btn.appendChild(artFigure(mySide, move.promoteTo, 'brave', 'art-figure choice-figure'));
          const text = document.createElement('span');
          text.className = 'choice-text';
          text.textContent = move.promoteTo
            ? PIECE_NAMES[mySide][move.promoteTo] + '｜' + SKILL_DEFS[mySide][move.promoteTo].name
            : move.extraToX === null ? '不連跳' : '連跳至 ' + 'abcdefgh'[move.extraToX] + (8 - (move.extraToY as number));
          btn.appendChild(text);
          btn.setAttribute('aria-label', text.textContent);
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
    commandPieceId = piece.id; commandCollapsed = false; previewSkill = null; previewCard = null; commandRenderKey = '';
    message = PIECE_NAMES[mySide][piece.type] + '｜' + TRAIT_NAMES[piece.trait] + '。點亮起的格子移動。';
    playSound('select');
    playVoice('select');
  } else if (piece && piece.side === mySide && isTrapped(state, piece)) {
    message = PIECE_NAMES[mySide][piece.type] + '受困中，本回合不能移動也不能放技能。換一顆棋子，或等救援技能。';
    selected = null;
    commandPieceId = piece.id; commandCollapsed = false; commandRenderKey = '';
    playSound('error');
  } else if (selected) {
    selected = null; commandPieceId = null; commandRenderKey = '';
    message = '那格不能移動，已取消選取。重新選一顆' + sideLabel(mySide) + '棋子。';
    playSound('error');
  } else if (piece) {
    commandPieceId = piece.id; commandCollapsed = false; commandRenderKey = '';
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
      setFx(result.move.toX, result.move.toY,
        result.move.promoteTo ? 'promotion'
        : trapped ? 'trapped'
        : result.move.captureId && getPiece(state, result.move.captureId)?.type === 'king' ? 'corehit'
        : result.move.captureId ? 'capture' : 'move', 'seaborn');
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
  previewSkill = null; previewCard = null; commandRenderKey = '';
  if (event.kind === 'endTurn' || event.kind === 'skill' || event.kind === 'card') commandPieceId = null;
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
        setFx(event.toX, event.toY, 'trapped', getPiece(state, event.pieceId)?.side || state.turn);
        fxPieceId = event.pieceId; fxState = 'trapped';
        message += '踏入敵對地板，受困一回合（獲得 1 資源）。';
        playSound('trapped');
        say('trapped');
      }
    } else if (event.kind === 'skill' || event.kind === 'card') {
      if (fxPos) {
        const actor = event.kind === 'skill' ? getPiece(state, event.pieceId) : null;
        setFx(fxPos.x, fxPos.y, event.kind, actor?.side || state.turn, actor?.type || '');
      }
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
      if (event.kind === 'endTurn') setFx(prevTide.x, prevTide.y, 'tide', 'seaborn');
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
  players?: Record<Side, OnlinePlayer | null>;
  turnDeadlineAt?: number | null; turnPausedRemainingMs?: number | null;
}): void {
  // Stale-response guard: an older seq for the same game never overwrites newer state.
  if (game.id === gameId && typeof game.seq === 'number' && game.seq < seq) return;
  const wasOver = isOver();
  setPending(false);
  gameId = game.id;
  seq = game.seq;
  state = game.state;
  if (game.yourSide) mySide = game.yourSide;
  if (game.players) onlinePlayers = { tribunal: game.players.tribunal, seaborn: game.players.seaborn };
  turnDeadlineAt = game.turnDeadlineAt ?? null;
  turnPausedRemainingMs = game.turnPausedRemainingMs ?? null;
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
  if (next !== 'online') {
    cancelReconnect();
    matchmakingState = 'idle';
    onlineRoom = null;
    onlinePlayers = { tribunal: null, seaborn: null };
    spectatorCount = 0;
    turnDeadlineAt = null;
    turnPausedRemainingMs = null;
    onlineLobbyKey = '';
    onlineMatchbarKey = '';
    if (socket) {
      socketIntentionalClose = true;
      try { socket.close(); } catch { /* already closed */ }
      socket = null;
    }
    socketOpen = false;
    socketClosed = false;
  }
  const online = next === 'online';
  for (const id of ['room-ready', 'draw-offer', 'resign', 'go-offline']) {
    const btn = el(id) as HTMLButtonElement | null;
    if (btn) btn.hidden = !(online || id === 'go-offline' ? next !== 'offline' : false);
  }
  const resignBtn = el('resign') as HTMLButtonElement | null;
  if (resignBtn) resignBtn.hidden = next === 'offline';
  renderConn();
}

function connectSocket(joinType: 'joinRoom' | 'joinSpectate' = spectating ? 'joinSpectate' : 'joinRoom'): void {
  if (!roomCode || !token) return;
  if (socket && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type: joinType, code: roomCode }));
    return;
  }
  if (socket && socket.readyState === WebSocket.CONNECTING) return;
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  socketClosed = false;
  const ws = new WebSocket(proto + '//' + window.location.host + '/ws?token=' + token);
  socket = ws;
  ws.addEventListener('open', () => {
    if (socket !== ws) return;
    const wasReconnect = reconnectAttempt > 0 || reconnectDeadline > 0;
    socketOpen = true;
    socketClosed = false;
    cancelReconnect();
    if (wasReconnect && mode === 'online') message = '已重新連線，回到原房間／原局。';
    renderConn();
    ws.send(JSON.stringify({ type: joinType, code: roomCode }));
    render();
  });
  ws.addEventListener('message', (ev) => {
    if (socket !== ws) return;
    const msg = JSON.parse(String(ev.data));
    if (msg.type === 'room') {
      adoptRoom(msg.room);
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
    } else if (msg.type === 'roomClosed') {
      onlineRoom = null;
      onlinePlayers = { tribunal: null, seaborn: null };
      message = '房間已關閉。';
      render();
    } else if (msg.type === 'error') {
      message = '後台拒絕：' + msg.message;
      playSound('error');
      refreshGame();
    }
  });
  ws.addEventListener('close', () => {
    if (socket !== ws) return;
    socket = null;
    socketOpen = false;
    if (socketIntentionalClose) {
      socketIntentionalClose = false;
      socketClosed = false;
      renderConn();
      return;
    }
    socketClosed = true;
    renderConn();
    if (mode === 'online' && roomCode) {
      message = '連線中斷，正在自動重連；120 秒寬限內會回到原局，步時已暫停。';
      scheduleReconnect();
      render();
    }
  });
  ws.addEventListener('error', () => {
    if (socket !== ws) return;
    socketOpen = false;
    socketClosed = true;
    renderConn();
    renderOnlineStatus();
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
      account.textContent = '帳號：' + me.user.displayName + '｜Elo ' + (me.user.rating ?? 1200) +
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
      enterMode('online');
      adoptRoom(data.room);
      mySide = 'tribunal';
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
      enterMode('online');
      adoptRoom(data.room);
      mySide = data.room.isHost ? 'tribunal' : 'seaborn';
      message = '已加入房間 ' + roomCode + '，雙方確認名牌後按「準備」開局。';
      connectSocket();
      render();
    } catch (err) { message = '加入失敗：' + (err as Error).message; render(); }
  });
  el('room-ready')?.addEventListener('click', async () => {
    try {
      const data = await api('POST', '/api/rooms/' + roomCode + '/ready', {});
      adoptRoom(data.room);
      if (data.game) { message = '雙方已準備，開局。'; adoptGame(data.game); }
      else { message = '已準備，等待對手準備。'; render(); }
    } catch (err) { message = '準備失敗：' + (err as Error).message; render(); }
  });
  el('draw-offer')?.addEventListener('click', async () => {
    try {
      const data = await api('POST', '/api/rooms/' + roomCode + '/draw-offer', {});
      adoptRoom(data.room);
      message = '已提出求和，等待對手同意。';
      render();
    } catch (err) { message = '求和失敗：' + (err as Error).message; render(); }
  });
  el('draw-accept')?.addEventListener('click', async () => {
    try {
      const data = await api('POST', '/api/rooms/' + roomCode + '/draw-accept', {});
      adoptRoom(data.room);
      adoptGame(data.game);
    } catch (err) { message = '接受求和失敗：' + (err as Error).message; render(); }
  });
  el('resign')?.addEventListener('click', async () => {
    const btn = el('resign') as HTMLButtonElement | null;
    if (!resignArmed) {
      resignArmed = true;
      if (btn) { btn.textContent = '確認投降？再按一次'; btn.classList.add('danger-armed'); }
      message = '投降確認：再按一次「確認投降」才會結束對局。';
      render();
      window.setTimeout(() => {
        resignArmed = false;
        const b = el('resign') as HTMLButtonElement | null;
        if (b) { b.textContent = '投降'; b.classList.remove('danger-armed'); }
      }, 5000);
      return;
    }
    resignArmed = false;
    if (btn) { btn.textContent = '投降'; btn.classList.remove('danger-armed'); }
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
      matchmakingState = 'searching';
      render();
      const data = await api('POST', '/api/matchmaking', {});
      if (data.matched) {
        enterMode('online');
        adoptRoom(data.room);
        message = '配對成功，房間 ' + roomCode + '，雙方名牌已入座。';
        connectSocket();
        adoptGame(data.game);
      } else {
        message = '配對中……依 Elo 尋找對手，成功會自動進入房間。';
        const poll = window.setInterval(async () => {
          const st = await api('GET', '/api/matchmaking').catch(() => null);
          if (st && st.game) {
            window.clearInterval(poll);
            enterMode('online');
            adoptRoom(st.room);
            message = '配對成功，雙方名牌已入座。';
            connectSocket();
            adoptGame(st.game);
          }
        }, 3000);
        window.setTimeout(() => {
          window.clearInterval(poll);
          if (matchmakingState === 'searching') {
            matchmakingState = 'idle';
            message = '配對等待逾時，可再按快速配對或改開房間。';
            render();
          }
        }, 120000);
        render();
      }
    } catch (err) {
      matchmakingState = 'idle';
      message = '配對失敗：' + (err as Error).message;
      render();
    }
  });
  el('matchmake-ai')?.addEventListener('click', async () => {
    try {
      const data = await api('POST', '/api/matchmaking', { fillAi: true });
      if (data.aiFill) { enterMode('cloud'); message = 'AI 補位對局（困難）。'; adoptGame(data.game); }
      else if (data.matched) {
        enterMode('online');
        adoptRoom(data.room);
        message = '配對成功，雙方名牌已入座。';
        connectSocket();
        adoptGame(data.game);
      }
    } catch (err) { message = '配對失敗：' + (err as Error).message; render(); }
  });
  el('room-spectate')?.addEventListener('click', async () => {
    const input = el('room-code') as HTMLInputElement | null;
    const code = (input?.value || '').trim().toUpperCase();
    if (!code) { message = '請輸入房間碼。'; render(); return; }
    try {
      const data = await api('GET', '/api/rooms/' + code + '/spectate');
      enterMode('online', { spectate: true });
      adoptRoom(data.room);
      roomCode = code;
      if (Array.isArray(data.chat)) for (const entry of data.chat) appendChat(entry);
      message = '觀戰中（唯讀）：雙方名牌與步時在戰況面板。';
      connectSocket('joinSpectate');
      if (data.game) adoptGame(data.game); else render();
    } catch (err) { message = '觀戰失敗：' + (err as Error).message; render(); }
  });
  el('room-copy')?.addEventListener('click', async () => {
    if (!roomCode) return;
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(roomCode);
      else throw new Error('clipboard unavailable');
      message = '房間碼 ' + roomCode + ' 已複製，傳給對手加入。';
    } catch {
      const input = el('room-code') as HTMLInputElement | null;
      if (input) { input.value = roomCode; input.focus(); input.select?.(); }
      message = '房間碼 ' + roomCode + ' 已填入輸入框，請手動複製。';
    }
    render();
  });
  el('room-reconnect')?.addEventListener('click', () => reconnectNow());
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
  if (weak && !settings.fxUserChoice) settings.fxLevel = 'low';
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
    (tideHigh ? ' tide-high' : '') +
    (settings.fxLevel === 'off' || settings.reduced || !settings.anim ? ' fx-off' : settings.fxLevel === 'low' ? ' fx-low' : ' fx-high');
  syncArtVideos();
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
  const fxSel = el('set-fx-level') as HTMLSelectElement | null;
  if (fxSel) fxSel.value = settings.fxLevel || 'high';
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
  const changed = currentView !== name;
  currentView = name;
  document.body.dataset.view = name;
  if (changed && typeof window.scrollTo === 'function') {
    try {
      window.scrollTo({ top: 0, behavior: settings.anim && !settings.reduced ? 'smooth' : 'auto' });
    } catch { window.scrollTo(0, 0); }
  }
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
      setFx(p.x, p.y, 'shieldbreak', p.side === 'tribunal' ? 'seaborn' : 'tribunal');
      screenFx('shieldbreak');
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
  if (text && state.round >= late) screenFx('tide-surge');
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
  if (!isOver() || replayData) {
    panel.className = 'panel';
    settlementRenderKey = '';
    return;
  }
  panel.className = 'panel show';
  const won = effectiveWinner() === mySide;
  const key = JSON.stringify([
    mode, gameId, seq, effectiveWinner(), endReasonText || state.endReason,
    state.round, onlinePlayers, currentStageId, spectating,
    state.pieces.filter((q) => q.alive).length, terrainCounts(state), state.resources,
  ]);
  screenFx(won && !spectating ? 'win-rain' : effectiveWinner() === 'seaborn' ? 'lose-flood' : effectiveWinner() ? 'win-rain' : 'draw-tide');
  if (key === settlementRenderKey && body.children.length) return;
  settlementRenderKey = key;
  body.innerHTML = '';
  const title = document.createElement('div');
  title.className = 'task-title';
  title.textContent = effectiveWinner()
    ? (spectating
      ? sideLabel(effectiveWinner() as Side) + '勝利'
      : won ? '勝利 — 提燈未熄' : '敗北 — 深海暫勝') +
      '（' + (endReasonText || state.endReason || '') + '｜第 ' + state.round + ' 回合）'
    : '和局 — 潮汐退去（第 ' + state.round + ' 回合）';
  body.appendChild(title);
  const versus = document.createElement('div');
  versus.className = 'settlement-versus depth-scene';
  versus.appendChild(onlinePlayerCard('tribunal', 'settlement'));
  versus.appendChild(onlineVsMark(mode === 'online' && roomCode ? 'ROOM ' + roomCode : 'RESULT'));
  versus.appendChild(onlinePlayerCard('seaborn', 'settlement'));
  body.appendChild(versus);
  if (currentStageId) {
    const stars = computeStars();
    const starEl = document.createElement('div');
    starEl.className = 'settlement-stars star-burst';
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
  again.textContent = mode === 'online' ? (spectating ? '回連線大廳' : '開新房間再戰') : '再來一局';
  again.addEventListener('click', () => {
    if (mode === 'online' && !spectating) el('room-create')?.dispatchEvent(new Event('click'));
    else if (mode === 'online') { message = '已回到連線大廳，可開房、加入、配對或觀戰。'; render(); }
    else el('restart')?.dispatchEvent(new Event('click'));
  });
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
      slot.appendChild(buildFigure(side, type, 'brave', true));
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
  figBox.appendChild(artFigure(side, type, 'brave', 'art-figure file-art'));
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
    const terrainArt = document.createElement('span');
    terrainArt.className = 'node-terrain node-terrain-' + (i % 4);
    terrainArt.setAttribute('aria-hidden', 'true');
    node.appendChild(terrainArt);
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
  interface Mote { x: number; y: number; r: number; v: number; drift: number; depth: number }
  interface Sparkle { x: number; y: number; phase: number; size: number }
  let motes: Mote[] = [];
  let sparkles: Sparkle[] = [];
  let ambienceDpr = 1;
  let ambienceW = 800;
  let ambienceH = 600;
  const resize = (): void => {
    ambienceW = window.innerWidth || 800;
    ambienceH = window.innerHeight || 600;
    ambienceDpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
    canvas.width = Math.round(ambienceW * ambienceDpr);
    canvas.height = Math.round(ambienceH * ambienceDpr);
    canvas.style.width = ambienceW + 'px';
    canvas.style.height = ambienceH + 'px';
    const areaScale = Math.min(1.6, Math.max(0.55, ambienceW * ambienceH / 900000));
    motes = Array.from({ length: Math.round(118 * areaScale) }, () => {
      const depth = Math.random();
      return {
        x: Math.random() * ambienceW, y: Math.random() * ambienceH,
        r: 0.55 + depth * 2.3, v: 0.07 + depth * 0.34,
        drift: Math.random() * 6.28, depth,
      };
    });
    sparkles = Array.from({ length: Math.round(72 * areaScale) }, () => ({
      x: Math.random() * ambienceW,
      y: ambienceH * (0.58 + Math.random() * 0.4),
      phase: Math.random() * 6.28, size: 2 + Math.random() * 7,
    }));
  };
  resize();
  if (typeof window.addEventListener === 'function') window.addEventListener('resize', resize);
  let t = 0;
  let lastFrame = 0;
  const frame = (now = 0): void => {
    window.requestAnimationFrame(frame);
    if (!settings.ambience || settings.reduced || !settings.anim) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    // Phone protection: if frames are consistently slow, draw every other
    // frame's worth of motion instead of piling up work.
    if (lastFrame && now - lastFrame > 42 && Math.floor(now / 16) % 2 === 0) return;
    lastFrame = now;
    t += 0.016;
    ctx.setTransform(ambienceDpr, 0, 0, ambienceDpr, 0, 0);
    ctx.clearRect(0, 0, ambienceW, ambienceH);
    const lush = fxLevel() === 'high';
    // Distant coast: horizon glow, tribunal tower windows, lighthouse beam.
    const horizon = ambienceH * 0.62;
    const skyGlow = ctx.createLinearGradient(0, 0, 0, horizon);
    skyGlow.addColorStop(0, 'rgba(159,216,222,0.035)');
    skyGlow.addColorStop(0.72, 'rgba(242,193,78,0.045)');
    skyGlow.addColorStop(1, 'rgba(30,110,126,0.10)');
    ctx.fillStyle = skyGlow;
    ctx.fillRect(0, 0, ambienceW, horizon);
    ctx.fillStyle = 'rgba(10,14,15,0.34)';
    for (let i = 0; i < (lush ? 7 : 4); i++) {
      const x = ambienceW * (0.04 + i * 0.145);
      const towerH = 54 + ((i * 37) % 72);
      ctx.fillRect(x, horizon - towerH, 26 + (i % 3) * 9, towerH);
      ctx.fillStyle = 'rgba(255,233,168,0.34)';
      for (let wy = horizon - towerH + 12; wy < horizon - 10; wy += 17) {
        if ((Math.floor(wy) + i) % 3 !== 0) ctx.fillRect(x + 6 + (i % 2) * 8, wy, 3, 4);
      }
      ctx.fillStyle = 'rgba(10,14,15,0.34)';
    }
    const lampX = ambienceW * 0.86;
    const lampY = horizon - 118;
    ctx.fillStyle = 'rgba(10,14,15,0.52)';
    ctx.beginPath();
    ctx.moveTo(lampX - 13, horizon); ctx.lineTo(lampX - 6, lampY);
    ctx.lineTo(lampX + 7, lampY); ctx.lineTo(lampX + 15, horizon); ctx.closePath(); ctx.fill();
    const beamAngle = Math.sin(t * 0.22) * 0.38 - 0.12;
    ctx.save();
    ctx.translate(lampX, lampY + 4);
    ctx.rotate(beamAngle);
    const beam = ctx.createLinearGradient(0, 0, -ambienceW * 0.42, 0);
    beam.addColorStop(0, 'rgba(255,246,216,0.20)');
    beam.addColorStop(1, 'rgba(255,246,216,0)');
    ctx.fillStyle = beam;
    ctx.beginPath();
    ctx.moveTo(0, 0); ctx.lineTo(-ambienceW * 0.42, -34); ctx.lineTo(-ambienceW * 0.42, 34);
    ctx.closePath(); ctx.fill();
    ctx.restore();
    ctx.beginPath(); ctx.arc(lampX, lampY + 4, 5, 0, 6.29);
    ctx.fillStyle = 'rgba(255,246,216,0.82)'; ctx.fill();
    // Fog bands at three depths.
    for (let i = 0; i < (lush ? 5 : 3); i++) {
      const y = ambienceH * (0.16 + i * 0.17) + Math.sin(t * (0.22 + i * 0.05) + i) * (8 + i * 3);
      ctx.fillStyle = 'rgba(184,184,178,' + (0.028 + i * 0.009) + ')';
      ctx.fillRect(-30, y, ambienceW + 60, 34 + i * 13);
    }
    // Lantern motes / sea foam motes in depth layers.
    for (const mote of motes) {
      if (!lush && mote.depth < 0.42) continue;
      mote.y -= mote.v;
      mote.x += Math.sin(t * (0.7 + mote.depth) + mote.drift) * (0.12 + mote.depth * 0.28);
      if (mote.y < -5) { mote.y = ambienceH + 5; mote.x = Math.random() * ambienceW; }
      const seaSide = mote.x > ambienceW * 0.58;
      ctx.beginPath();
      ctx.arc(mote.x, mote.y, mote.r, 0, 6.29);
      ctx.fillStyle = seaSide
        ? 'rgba(159,216,222,' + (0.16 + mote.depth * 0.34) + ')'
        : 'rgba(242,193,78,' + (0.20 + mote.depth * 0.42) + ')';
      ctx.fill();
      if (lush && mote.depth > 0.82) {
        ctx.beginPath(); ctx.arc(mote.x, mote.y, mote.r * 2.7, 0, 6.29);
        ctx.fillStyle = seaSide ? 'rgba(127,212,242,0.055)' : 'rgba(242,193,78,0.065)';
        ctx.fill();
      }
    }
    // Sea surface sparkles below the horizon.
    ctx.lineWidth = 1.2;
    for (const sparkle of sparkles) {
      const alpha = 0.08 + 0.22 * (0.5 + 0.5 * Math.sin(t * 1.7 + sparkle.phase));
      ctx.strokeStyle = 'rgba(191,243,245,' + alpha + ')';
      ctx.beginPath();
      ctx.moveTo(sparkle.x - sparkle.size, sparkle.y);
      ctx.lineTo(sparkle.x + sparkle.size, sparkle.y + Math.sin(t + sparkle.phase) * 1.6);
      ctx.stroke();
    }
    // Foreground reef silhouettes + layered wave lines.
    ctx.fillStyle = 'rgba(8,12,13,0.42)';
    ctx.beginPath();
    ctx.moveTo(0, ambienceH);
    for (let x = 0; x <= ambienceW; x += 46) {
      ctx.lineTo(x, ambienceH - 18 - Math.abs(Math.sin(x * 0.018 + 1.4)) * 34);
    }
    ctx.lineTo(ambienceW, ambienceH); ctx.closePath(); ctx.fill();
    for (let row = 0; row < (lush ? 4 : 2); row++) {
      ctx.beginPath();
      ctx.strokeStyle = 'rgba(47,212,196,' + (0.22 - row * 0.035) + ')';
      ctx.lineWidth = 1.6 - row * 0.18;
      const baseY = ambienceH - 22 - row * 17;
      for (let x = 0; x <= ambienceW; x += 14) {
        const y = baseY + Math.sin(x * 0.02 + t * (1.05 + row * 0.38)) * (3.4 + row);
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
    message = backendReady ? '連線大廳在下方「雲端與連線」面板：開房、加入、快速配對或觀戰。' : '後台尚未連接，目前離線單人；連上後台後可開房與配對。';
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
      adoptRoom(data.room);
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
  el('set-fx-level')?.addEventListener('change', () => {
    const sel = el('set-fx-level') as HTMLSelectElement;
    settings.fxLevel = sel.value; settings.fxUserChoice = true;
    saveShellSettings(); applySettingsUI(); render();
  });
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
startAmbience(); startParallax(); syncArtVideos();
if (typeof window.setInterval === 'function') {
  window.setInterval(() => {
    if (document.hidden || mode !== 'online') return;
    updateOnlineClock();
    renderOnlineStatus();
    renderConn();
  }, 1000);
}
void initOnline();
if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator && window.location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('./sw.js').catch(() => undefined);
}
