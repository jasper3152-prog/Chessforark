// Minimal text/symbol frontend. No images, no framework.
// Bundled with the engine + AI by scripts/build-web.mjs into web/bundle.js.
// Modes: offline solo (file:// works), cloud solo (server save + server AI),
// online room (WebSocket, server validates every step).
import type { Difficulty, GameEvent, GameState, Move, Side, SkillAction } from '../src/engine.ts';
import {
  CARD_COST, PIECE_NAMES, TRAIT_NAMES, applyCard, applyEndTurn, applyMove, applySkill,
  createGame, getPiece, isTrapped, legalCards, legalMoves, legalSkills, mainThreat,
  pieceAt, replay, terrainCounts, willBeTrapped,
} from '../src/engine.ts';
import { aiProfileFor, aiTakeTurn } from '../src/ai.ts';
import { pickLine } from '../src/content.ts';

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
let settings = { hints: true, lines: true, anim: true };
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
  const threat = !state.winner ? mainThreat(state, mySide) : null;
  const modeLabel = mode === 'offline' ? '離線單人' : mode === 'cloud' ? '雲端存檔' : '連線房間 ' + roomCode;
  statusEl.textContent =
    modeLabel + '｜第 ' + state.round + ' 回合｜' +
    (state.phase === 'over' ? (state.winner ? (state.winner === mySide ? '勝利' : '敗北') + '（' + (state.endReason || '') + '）' : '和局（' + (state.endReason || '') + '）')
      : myTurn() ? (state.phase === 'move' ? '你的回合：移動' : '你的回合：可放一次技能或結束回合')
      : mode === 'online' ? '等待對手' : '海嗣行動中') +
    '｜燈火 ' + state.resources.tribunal + '／潮力 ' + state.resources.seaborn +
    '｜燈光 ' + counts.light + ' 海水 ' + counts.sea +
    (state.pendingTide ? '｜領地預告 ' + 'abcdefgh'[state.pendingTide.x] + (8 - state.pendingTide.y) : '') +
    (threat && state.turn !== mySide ? '｜警告：' + describeMove(threat) : '');
  const moves = myTurn() && state.phase === 'move' && !spectating ? legalMoves(state) : [];
  const targets = selected ? moves.filter((m) => m.pieceId === selected) : [];
  boardEl.className = settings.anim ? 'anim' : '';
  boardEl.innerHTML = '';
  const ys = flipped ? [7,6,5,4,3,2,1,0] : [0,1,2,3,4,5,6,7];
  const xs = flipped ? [7,6,5,4,3,2,1,0] : [0,1,2,3,4,5,6,7];
  for (const y of ys) {
    for (const x of xs) {
      const cell = document.createElement('button');
      cell.className = 'cell terrain-' + state.terrain[y][x] + ((x + y) % 2 ? ' dark' : '');
      const piece = pieceAt(state, x, y);
      const target = targets.find((m) => m.toX === x && m.toY === y);
      if (target && settings.hints) cell.classList.add(target.captureId ? 'capture' : 'legal');
      if (state.pendingTide && state.pendingTide.x === x && state.pendingTide.y === y) cell.classList.add('tide-warn');
      if (threat && threat.toX === x && threat.toY === y) cell.classList.add('threat');
      if (piece && piece.id === selected) cell.classList.add('selected');
      if (piece) {
        const span = document.createElement('span');
        span.className = 'piece ' + piece.side + (willBeTrapped(state, piece) ? ' trapped' : '');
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

function renderCards(): void {
  const cardsEl = el('cards');
  if (!cardsEl) return;
  cardsEl.innerHTML = '';
  if (!state.cardsEnabled || !myTurn() || state.phase !== 'skill' || spectating) return;
  const label = document.createElement('span');
  label.textContent = '判令卡（抽三選一，成本 ' + CARD_COST + '）：';
  cardsEl.appendChild(label);
  const seen = new Set<string>();
  for (const card of legalCards(state)) {
    const key = card.cardId + '|' + card.label;
    if (seen.has(key)) continue;
    seen.add(key);
    if (seen.size > 18) break;
    const btn = document.createElement('button');
    btn.textContent = card.label;
    btn.addEventListener('click', () => {
      message = '判令卡：' + card.label;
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
  if (!myTurn() || state.phase !== 'move') return;
  const piece = pieceAt(state, x, y);
  if (selected) {
    const options = legalMoves(state).filter((m) => m.pieceId === selected && m.toX === x && m.toY === y);
    if (options.length) {
      const doMove = (move: Move): void => {
        message = describeMove(move) + '。可由任一友軍放一次技能。';
        if (move.captureId) say('capture');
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
        label.textContent = distinct[0].promoteTo ? '選擇升變：' : '獵手連跳落點：';
        choicesEl.appendChild(label);
        for (const move of distinct) {
          const btn = document.createElement('button');
          btn.textContent = move.promoteTo
            ? PIECE_NAMES[mySide][move.promoteTo]
            : move.extraToX === null ? '不連跳' : '連跳至 ' + 'abcdefgh'[move.extraToX] + (8 - (move.extraToY as number));
          btn.addEventListener('click', () => doMove(move));
          choicesEl.appendChild(btn);
        }
      }
      message = '請選擇。';
      render();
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
    const profile = aiProfileFor(state.difficulty, 'seaborn');
    const result = aiTakeTurn(state, 20261225, profile.aggression, profile);
    state = result.state;
    message = result.move ? '海嗣：' + describeMove(result.move) + (result.skill ? '，技能 ' + result.skill.label : '') : '海嗣無棋可下。';
    if (state.phase === 'over') { message += state.winner === 'tribunal' ? '。審判庭勝利。' : state.winner ? '。海嗣勝利。' : '。和局。'; say(state.winner === 'tribunal' ? 'win' : 'lose'); }
    if (state.ireneDefeated) say('ireneDown');
    render();
  }, 250);
}

/** One entry point for every step: offline applies locally, cloud/online ask the server. */
function submit(event: GameEvent): void {
  selected = null;
  if (mode === 'offline') {
    if (event.kind === 'move') history.push(state);
    if (event.kind === 'move') state = applyMove(state, event);
    else if (event.kind === 'skill') state = applySkill(state, event);
    else if (event.kind === 'card') state = applyCard(state, event);
    else state = applyEndTurn(state);
    if (tutorialStep >= 0) {
      const checks = ['move', 'skill', 'endTurn', 'win'];
      if (event.kind === checks[tutorialStep] || (checks[tutorialStep] === 'win' && state.winner === 'tribunal')) {
        tutorialStep = Math.min(3, tutorialStep + 1);
        message = TUTORIAL_TEXT[tutorialStep];
      }
    }
    if (state.phase === 'over') { message += state.winner === mySide ? '。對局結束，你獲勝。' : '。對局結束。'; say(state.winner === mySide ? 'win' : 'lose'); }
    if (state.ireneDefeated) say('ireneDown');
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

function appendChat(entry: { name: string; text: string; emote?: boolean }): void {
  const log = el('chat-log');
  if (!log) return;
  const div = document.createElement('div');
  div.textContent = entry.name + '：' + (entry.emote ? '【' + entry.text + '】' : entry.text);
  log.appendChild(div);
}

async function startContent(content: string, label: string): Promise<void> {
  try {
    const data = await api('POST', '/api/games', { content });
    setMode('cloud');
    spectating = false;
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
    const saved = await api('GET', '/api/settings').catch(() => null);
    if (saved && saved.settings) {
      settings = { ...settings, ...saved.settings };
      const hints = el('set-hints') as HTMLInputElement | null;
      const lines = el('set-lines') as HTMLInputElement | null;
      const anim = el('set-anim') as HTMLInputElement | null;
      if (hints) hints.checked = settings.hints;
      if (lines) lines.checked = settings.lines;
      if (anim) anim.checked = settings.anim;
      if (saved.settings.difficulty) difficultyEl.value = saved.settings.difficulty;
    }
    void loadContentPanels();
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
  el('matchmake')?.addEventListener('click', async () => {
    try {
      const data = await api('POST', '/api/matchmaking', {});
      if (data.matched) {
        roomCode = data.room.code;
        setMode('online'); spectating = false;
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
            setMode('online'); spectating = false;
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
      if (data.aiFill) { setMode('cloud'); spectating = false; message = 'AI 補位對局（困難）。'; adoptGame(data.game); }
      else if (data.matched) { roomCode = data.room.code; setMode('online'); connectSocket(); adoptGame(data.game); }
    } catch (err) { message = '配對失敗：' + (err as Error).message; render(); }
  });
  el('room-spectate')?.addEventListener('click', async () => {
    const input = el('room-code') as HTMLInputElement | null;
    const code = (input?.value || '').trim().toUpperCase();
    if (!code) { message = '請輸入房間碼。'; render(); return; }
    try {
      const data = await api('GET', '/api/rooms/' + code + '/spectate');
      roomCode = code;
      setMode('online');
      spectating = true;
      message = '觀戰中（唯讀）。';
      if (socket && socket.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: 'joinSpectate', code }));
      } else {
        const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        socket = new WebSocket(proto + '//' + window.location.host + '/ws?token=' + token);
        socket.addEventListener('open', () => socket?.send(JSON.stringify({ type: 'joinSpectate', code })));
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
    if (!text || !socket || socket.readyState !== WebSocket.OPEN) return;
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
    }
  });
  el('show-stats')?.addEventListener('click', async () => {
    const data = await api('GET', '/api/stats').catch(() => null);
    const info = el('meta-info');
    if (info && data) {
      info.textContent = '排名分 ' + data.rating + '｜總場 ' + data.total + ' 勝 ' + data.wins +
        ' 負 ' + data.losses + ' 和 ' + data.draws + '｜勝率 ' + Math.round(data.winRate * 100) +
        '%｜平均回合 ' + data.avgRounds.toFixed(1) + '｜常用技能 ' + JSON.stringify(data.skillUse);
    }
  });
  el('show-leaderboard')?.addEventListener('click', async () => {
    const data = await api('GET', '/api/leaderboard').catch(() => null);
    const info = el('meta-info');
    if (info && data) {
      info.textContent = data.leaderboard.length
        ? data.leaderboard.map((r: any, i: number) => (i + 1) + '. ' + r.displayName + ' ' + r.rating + '（' + r.wins + '/' + r.games + '）').join('｜')
        : '尚無排名資料。';
    }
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
    setMode('offline');
    mySide = 'tribunal';
    gameId = null;
    roomCode = null;
    state = createGame(difficultyEl.value as Difficulty);
    message = '離線單人（未同步）。';
    render();
  });
}

el('flip')?.addEventListener('click', () => { flipped = !flipped; render(); });
el('undo')?.addEventListener('click', async () => {
  if (mode === 'offline') {
    const prev = history.pop();
    if (prev) { state = prev; message = '已悔棋。'; render(); }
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
    if (token) void api('PUT', '/api/settings', { settings: { ...settings, difficulty: difficultyEl.value } }).catch(() => undefined);
    render();
  });
}
document.getElementById('restart')?.addEventListener('click', () => {
  if (mode === 'cloud') { el('cloud-new')?.dispatchEvent(new Event('click')); return; }
  if (mode === 'online') { message = '連線對局不能重開，請投降或開新房間。'; render(); return; }
  const cardsOn = (el('cards-toggle') as HTMLInputElement | null)?.checked;
  state = createGame(difficultyEl.value as Difficulty, cardsOn ? { cards: true, seed: Date.now() % 100000 } : {});
  history = [];
  spectating = false;
  selected = null;
  message = '新對局。選一顆審判庭棋子移動。';
  say('start');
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
say('start');
render();
void initOnline();
if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator && window.location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('./sw.js').catch(() => undefined);
}
