// web/app.ts (thin entry) — concatenation unit of the web bundle (see scripts/build-web.mjs).
// Modules share one scope in bundle order; this file is not loaded directly
// (ES modules would fail under file:// CORS), bundle.js is the artifact.
// Shell wiring + boot sequence; all logic lives in web/modules/*.ts,
// assembled ahead of this file by scripts/build-web.mjs.
// ---------- shell wiring ----------
function wireShell(): void {
  if (typeof document.querySelectorAll === 'function') {
    document.querySelectorAll('.nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        playSound('ui-click');
        showView((btn as HTMLElement).dataset.view || 'home');
      });
    });
  }
  el('home-quick')?.addEventListener('click', () => {
    playSound('ui-confirm');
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
      playSound('ui-click');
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
  el('set-cutin')?.addEventListener('change', () => {
    const sel = el('set-cutin') as HTMLSelectElement;
    settings.cutin = sel.value; // full/lite/off，saveShellSettings 持久化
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
  bindRange('set-master-vol', (v) => { settings.masterVol = v; applyMixerVolumes(); });
  bindRange('set-voice-vol', (v) => { settings.voiceVol = v; applyMixerVolumes(); });
  bindRange('set-sfx-vol', (v) => { settings.sfxVol = v; applyMixerVolumes(); });
  bindRange('set-music-vol', (v) => { settings.musicVol = v; applyMixerVolumes(); if (settings.music) setMusic(true); });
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
wireReviewShare();
wireRoguelite();
applySettingsUI();
renderShell();
showView('home');
say('start');
render();
renderSpritePreview();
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
