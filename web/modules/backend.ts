// web/modules/backend.ts — concatenation unit of the web bundle (see scripts/build-web.mjs).
// Modules share one scope in bundle order; this file is not loaded directly
// (ES modules would fail under file:// CORS), bundle.js is the artifact.
// HTTP/WS backend integration + online buttons wiring.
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
  seqCancelAll(); // 模式切換不留舊演出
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
  captureGrowthSnapshot();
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
      if (msg.game) adoptGame(msg.game, { silent: true }); // 加入/重連快照不重播歷史演出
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
    lastGameSpec = {
      kind: 'content', difficulty: data.game.state.difficulty,
      cards: !!data.game.state.cardsEnabled, stageId: currentStageId, content,
    };
    showView('game');
    bumpCounter('plays');
    tutorialStep = content.startsWith('tutorial') ? 0 : -1;
    message = label + (tutorialStep === 0 ? '。' + TUTORIAL_TEXT[0] : '。進度會存雲端。');
    say('start');
    adoptGame(data.game, { silent: true });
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
      const cardsOn = !!(el('cards-toggle') as HTMLInputElement | null)?.checked;
      const data = await api('POST', '/api/games', { difficulty: difficultyEl.value, cards: cardsOn });
      enterMode('cloud');
      currentStageId = null;
      lastGameSpec = {
        kind: 'cloud', difficulty: difficultyEl.value as Difficulty,
        cards: cardsOn, stageId: null, content: null,
      };
      bumpCounter('plays');
      message = '雲端新局已建立，每一步自動存檔。';
      adoptGame(data.game, { silent: true });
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
      adoptGame(data.game, { silent: true });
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
      if (data.game) { message = '雙方已準備，開局。'; adoptGame(data.game, { silent: true }); }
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
      adoptGame(data.game, { silent: true });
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
      adoptGame(data.game, { silent: true });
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
        adoptGame(data.game, { silent: true });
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
            adoptGame(st.game, { silent: true });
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
      if (data.aiFill) { enterMode('cloud'); message = 'AI 補位對局（困難）。'; adoptGame(data.game, { silent: true }); }
      else if (data.matched) {
        enterMode('online');
        adoptRoom(data.room);
        message = '配對成功，雙方名牌已入座。';
        connectSocket();
        adoptGame(data.game, { silent: true });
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
      if (data.game) adoptGame(data.game, { silent: true }); else render();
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
      seqCancelAll(); // 回放載入不重播歷史，逐步前進才演出
      replayData = { difficulty: data.difficulty, options: data.options, events: data.events, index: data.events.length };
      state = data.finalState;
      spectating = true;
      winnerSide = null; endReasonText = null; gameFinished = state.phase === 'over';
      const exitBtn = el('replay-exit') as HTMLButtonElement | null;
      if (exitBtn) exitBtn.hidden = false;
      message = '回放：共 ' + data.events.length + ' 步，用上一步／下一步瀏覽。';
      render();
      renderReplayMoments();
    } catch (err) { message = '回放載入失敗：' + (err as Error).message; render(); }
  });
  const replayStep = (delta: number): void => {
    if (!replayData) return;
    const prevState = state;
    const prevIndex = replayData.index;
    replayData.index = Math.max(0, Math.min(replayData.events.length, replayData.index + delta));
    state = replay(replayData.difficulty, replayData.events.slice(0, replayData.index), replayData.options as never);
    message = '回放第 ' + replayData.index + '/' + replayData.events.length + ' 步。';
    // 回放前進走同一事件流管線；倒退只取消演出不倒放。
    if (replayData.index > prevIndex) seqEnqueue(prevState, [replayData.events[replayData.index - 1]], 'replay');
    else if (replayData.index < prevIndex) seqCancelAll();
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
    if (prev) { aiGeneration++; seqCancelAll(); state = prev; gameFinished = false; winnerSide = null; endReasonText = null; gameOverKey = ''; lastFx = null; lastTo = null; selected = null; message = '已悔棋。'; render(); }
    else { message = '沒有可悔的棋。'; render(); }
    return;
  }
  if (mode === 'cloud' && gameId) {
    try {
      const data = await api('POST', '/api/games/' + gameId + '/undo', {});
      message = '已悔棋。';
      adoptGame(data.game, { silent: true });
    } catch (err) { message = '悔棋失敗：' + (err as Error).message; render(); }
  }
});
for (const [id, key] of [['set-hints', 'hints'], ['set-lines', 'lines'], ['set-anim', 'anim'], ['set-ghost', 'ghostConfirm'], ['set-ghost2', 'ghostConfirm'], ['set-auto-end', 'autoEndTurn'], ['set-auto-end2', 'autoEndTurn']] as const) {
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
    if (soundOn) { probeAllSfx(); playSound('select'); }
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
