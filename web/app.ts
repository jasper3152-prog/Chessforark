// Minimal text/symbol frontend. No images, no framework.
// Bundled with the engine + AI by scripts/build-web.mjs into web/bundle.js.
// Modes: offline solo (file:// works), cloud solo (server save + server AI),
// online room (WebSocket, server validates every step).
import type { Difficulty, GameEvent, GameState, Move, Side, SkillAction } from '../src/engine.ts';
import {
  PIECE_NAMES, TRAIT_NAMES, applyEndTurn, applyMove, applySkill,
  createGame, getPiece, isTrapped, legalMoves, legalSkills, mainThreat,
  pieceAt, terrainCounts, willBeTrapped,
} from '../src/engine.ts';
import { aiTakeTurn } from '../src/ai.ts';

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
  return !state.winner && state.turn === mySide;
}

function render(): void {
  const counts = terrainCounts(state);
  const threat = !state.winner ? mainThreat(state, mySide) : null;
  const modeLabel = mode === 'offline' ? '離線單人' : mode === 'cloud' ? '雲端存檔' : '連線房間 ' + roomCode;
  statusEl.textContent =
    modeLabel + '｜第 ' + state.round + ' 回合｜' +
    (state.winner ? (state.winner === mySide ? '勝利：擊破對方核心' : '敗北：核心被擊破')
      : myTurn() ? (state.phase === 'move' ? '你的回合：移動' : '你的回合：可放一次技能或結束回合')
      : mode === 'online' ? '等待對手' : '海嗣行動中') +
    '｜燈火 ' + state.resources.tribunal + '／潮力 ' + state.resources.seaborn +
    '｜燈光 ' + counts.light + ' 海水 ' + counts.sea +
    (state.pendingTide ? '｜領地預告 ' + 'abcdefgh'[state.pendingTide.x] + (8 - state.pendingTide.y) : '') +
    (threat && state.turn !== mySide ? '｜警告：' + describeMove(threat) : '');
  const moves = myTurn() && state.phase === 'move' ? legalMoves(state) : [];
  const targets = selected ? moves.filter((m) => m.pieceId === selected) : [];
  boardEl.innerHTML = '';
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const cell = document.createElement('button');
      cell.className = 'cell terrain-' + state.terrain[y][x] + ((x + y) % 2 ? ' dark' : '');
      const piece = pieceAt(state, x, y);
      const target = targets.find((m) => m.toX === x && m.toY === y);
      if (target) cell.classList.add(target.captureId ? 'capture' : 'legal');
      if (piece && piece.id === selected) cell.classList.add('selected');
      if (piece) {
        const span = document.createElement('span');
        span.className = 'piece ' + piece.side;
        span.textContent = SYMBOLS[piece.side + '-' + piece.type];
        cell.appendChild(span);
        const marks: string[] = [];
        if (willBeTrapped(state, piece)) marks.push('困');
        if (piece.marked) marks.push('標');
        if (piece.type === 'king' && piece.shield) marks.push('盾');
        if (piece.cooldown > 0) marks.push('冷' + piece.cooldown);
        if (marks.length) {
          const mark = document.createElement('small');
          mark.textContent = marks.join(' ');
          cell.appendChild(mark);
        }
        cell.title = PIECE_NAMES[piece.side][piece.type] + '｜' + TRAIT_NAMES[piece.trait];
      }
      cell.addEventListener('click', () => onCell(x, y));
      boardEl.appendChild(cell);
    }
  }
  renderSkills();
  const acceptBtn = el('draw-accept') as HTMLButtonElement | null;
  if (acceptBtn) acceptBtn.hidden = !(mode === 'online' && drawOfferBy && drawOfferBy !== myUserId);
  logEl.textContent = message;
}

function renderSkills(): void {
  skillsEl.innerHTML = '';
  if (!myTurn() || state.phase !== 'skill') return;
  const skills: SkillAction[] = legalSkills(state);
  for (const skill of skills.slice(0, 24)) {
    const btn = document.createElement('button');
    btn.textContent = skill.label + '（' + (mySide === 'tribunal' ? '燈火' : '潮力') + skill.cost + '）';
    btn.addEventListener('click', () => {
      message = '技能：' + skill.label;
      submit({
        kind: 'skill', pieceId: skill.pieceId,
        targetPieceId: skill.targetPieceId || undefined,
        targetX: skill.targetX ?? undefined, targetY: skill.targetY ?? undefined,
      });
    });
    skillsEl.appendChild(btn);
  }
  const end = document.createElement('button');
  end.textContent = '結束回合（不放技能）';
  end.addEventListener('click', () => {
    message = '回合結束。';
    submit({ kind: 'endTurn' });
  });
  skillsEl.appendChild(end);
}

function onCell(x: number, y: number): void {
  if (!myTurn() || state.phase !== 'move') return;
  const piece = pieceAt(state, x, y);
  if (selected) {
    const options = legalMoves(state).filter((m) => m.pieceId === selected && m.toX === x && m.toY === y);
    if (options.length) {
      const move = options.find((m) => !m.promoteTo) || options[0];
      message = describeMove(move) + '。可由任一友軍放一次技能。';
      selected = null;
      submit({
        kind: 'move', pieceId: move.pieceId, toX: move.toX, toY: move.toY,
        promoteTo: move.promoteTo || undefined,
      });
      return;
    }
  }
  if (piece && piece.side === mySide && !isTrapped(state, piece)) {
    selected = piece.id;
    message = PIECE_NAMES[mySide][piece.type] + '｜' + TRAIT_NAMES[piece.trait] + '。點亮起的格子移動。';
  } else if (piece && piece.side === mySide && isTrapped(state, piece)) {
    message = PIECE_NAMES[mySide][piece.type] + '受困中，本回合不能移動也不能放技能。';
    selected = null;
  } else {
    selected = null;
  }
  render();
}

function maybeAi(): void {
  if (mode !== 'offline' || state.winner || state.turn !== 'seaborn') return;
  window.setTimeout(() => {
    const result = aiTakeTurn(state, 20261225, state.difficulty === 'challenge' ? 1.4 : 1);
    state = result.state;
    message = result.move ? '海嗣：' + describeMove(result.move) + (result.skill ? '，技能 ' + result.skill.label : '') : '海嗣無棋可下。';
    if (state.winner) message += state.winner === 'tribunal' ? '。審判庭勝利。' : '。海嗣勝利。';
    render();
  }, 250);
}

/** One entry point for every step: offline applies locally, cloud/online ask the server. */
function submit(event: GameEvent): void {
  selected = null;
  if (mode === 'offline') {
    if (event.kind === 'move') state = applyMove(state, event);
    else if (event.kind === 'skill') state = applySkill(state, event);
    else state = applyEndTurn(state);
    if (state.winner) message += state.winner === mySide ? '。對局結束，你獲勝。' : '。對局結束。';
    render();
    maybeAi();
    return;
  }
  if (mode === 'online' && socket && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type: 'event', gameId, seq, event }));
    render();
    return;
  }
  api('POST', '/api/games/' + gameId + '/events', { seq, event })
    .then((data) => adoptGame(data.game))
    .catch((err) => { message = '後台拒絕：' + err.message + '（已重新載入棋局）'; refreshGame(); });
  render();
}

function adoptGame(game: {
  id: string; seq: number; state: GameState; yourSide: Side | null;
  status: string; endReason: string | null; drawOfferBy: string | null;
}): void {
  gameId = game.id;
  seq = game.seq;
  state = game.state;
  if (game.yourSide) mySide = game.yourSide;
  drawOfferBy = game.drawOfferBy;
  selected = null;
  if (game.status === 'finished') {
    message = '對局結束（' + (game.endReason || '') + '）：' +
      (state.winner ? (state.winner === mySide ? '你獲勝。' : '對手獲勝。') : '和局。');
  }
  render();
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

function setMode(next: Mode): void {
  mode = next;
  const online = next === 'online';
  for (const id of ['room-ready', 'draw-offer', 'resign', 'go-offline']) {
    const btn = el(id) as HTMLButtonElement | null;
    if (btn) btn.hidden = !(online || id === 'go-offline' ? next !== 'offline' : false);
  }
  const resignBtn = el('resign') as HTMLButtonElement | null;
  if (resignBtn) resignBtn.hidden = next === 'offline';
}

function connectSocket(): void {
  if (socket && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type: 'joinRoom', code: roomCode }));
    return;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  socket = new WebSocket(proto + '//' + window.location.host + '/ws?token=' + token);
  socket.addEventListener('open', () => {
    socket?.send(JSON.stringify({ type: 'joinRoom', code: roomCode }));
  });
  socket.addEventListener('message', (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.type === 'room') {
      if (msg.game) adoptGame(msg.game);
      else {
        message = '房間 ' + msg.room.code + (msg.room.hasGuest ? '：對手已加入，雙方按「準備」開局。' : '：等待對手加入，把房間碼給對方。');
        render();
      }
    } else if (msg.type === 'game') {
      adoptGame(msg.game);
    } else if (msg.type === 'error') {
      message = '後台拒絕：' + msg.message;
      refreshGame();
    }
  });
  socket.addEventListener('close', () => {
    if (mode === 'online') {
      message = '連線中斷，120 秒內重新整理或再按加入房間可回到原局。';
      render();
    }
  });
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
    panel.hidden = false;
    const account = el('account');
    if (account) {
      account.textContent = '帳號：' + me.user.displayName +
        (me.user.bound ? '（已綁定 Google）' : '（訪客；未綁定前清除瀏覽器資料會失去存檔）');
    }
    const googleStatus = await api('GET', '/api/auth/google/status').catch(() => ({ configured: false }));
    const bindBtn = el('bind-google') as HTMLButtonElement | null;
    if (bindBtn) bindBtn.hidden = !(googleStatus.configured && !me.user.bound);
    if (window.location.search.includes('bound=1')) message = 'Google 綁定完成，存檔與戰績已保留。';
    render();
  } catch {
    // Backend unreachable: stay offline, do not pretend anything is synced.
    message = '後台連不上，目前是離線單人（未同步）。';
    render();
  }
}

function wireOnlineButtons(): void {
  el('cloud-new')?.addEventListener('click', async () => {
    try {
      const data = await api('POST', '/api/games', { difficulty: difficultyEl.value });
      setMode('cloud');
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
      setMode('cloud');
      message = '已接續雲端存檔。';
      adoptGame(data.game);
    } catch (err) { message = '讀取失敗：' + (err as Error).message; render(); }
  });
  el('room-create')?.addEventListener('click', async () => {
    try {
      const data = await api('POST', '/api/rooms', {});
      roomCode = data.room.code;
      setMode('online');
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
      setMode('online');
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
  el('go-offline')?.addEventListener('click', () => {
    setMode('offline');
    mySide = 'tribunal';
    gameId = null;
    roomCode = null;
    state = createGame(difficultyEl.value as Difficulty);
    message = '離線單人（未同步）。';
    render();
  });
}

document.getElementById('restart')?.addEventListener('click', () => {
  if (mode === 'cloud') { el('cloud-new')?.dispatchEvent(new Event('click')); return; }
  if (mode === 'online') { message = '連線對局不能重開，請投降或開新房間。'; render(); return; }
  state = createGame(difficultyEl.value as Difficulty);
  selected = null;
  message = '新對局。選一顆審判庭棋子移動。';
  render();
});
difficultyEl.addEventListener('change', () => {
  if (mode !== 'offline') return;
  state = createGame(difficultyEl.value as Difficulty);
  selected = null;
  message = '難度已切換，新對局開始。';
  render();
});

wireOnlineButtons();
render();
void initOnline();
