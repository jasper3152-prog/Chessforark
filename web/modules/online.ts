// web/modules/online.ts — concatenation unit of the web bundle (see scripts/build-web.mjs).
// Modules share one scope in bundle order; this file is not loaded directly
// (ES modules would fail under file:// CORS), bundle.js is the artifact.
// connection indicator + online lobby/matchbar presentation.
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
