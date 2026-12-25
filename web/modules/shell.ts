// web/modules/shell.ts — concatenation unit of the web bundle (see scripts/build-web.mjs).
// Modules share one scope in bundle order; this file is not loaded directly
// (ES modules would fail under file:// CORS), bundle.js is the artifact.
// shell meta/settings persistence, view switching.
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
    achievementsClaimed: [], themesOwned: ['terminal'], cosmeticsOwned: ['lines-default'],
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
function captureGrowthSnapshot(): void {
  growthSnapshot = {
    resources: { lampOil: localMeta.resources.lampOil, tideShard: localMeta.resources.tideShard },
    counters: { ...localMeta.counters },
    stars: { ...localMeta.stars },
    achievementsUnlocked: ACHIEVEMENTS
      .filter((def) => {
        const remote = remoteAchievements?.find((a) => a.id === def.id);
        return remote ? !!remote.unlockedAt : achievementUnlocked(def.id);
      })
      .map((def) => def.id),
    missionProgress: Object.fromEntries(
      (remoteMissions || []).map((m) => [m.id, m.progress || 0])),
  };
  settlementFeedback = null;
  lastGameRewards = null;
}
async function loadMetaRemote(): Promise<boolean> {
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
      if (item.kind === 'linePack' && item.owned && !localMeta.cosmeticsOwned.includes(item.id)) {
        localMeta.cosmeticsOwned.push(item.id);
      }
    }
    const remoteTheme = shop.appearance?.theme && THEME_FROM_BACKEND[shop.appearance.theme];
    if (remoteTheme && localMeta.themesOwned.includes(remoteTheme)) settings.theme = remoteTheme;
    const remotePack = shop.appearance?.linePack;
    if (remotePack && localMeta.cosmeticsOwned.includes(remotePack)) settings.linePack = remotePack;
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
  return !!(wallet || missions);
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
  const lateGame = currentView === 'game' && state.round >= late; // Phase 4 決戰邊緣壓暗（狀態推導，重連不重播轉場）
  document.body.className =
    (settings.anim && !settings.reduced ? 'anim' : '') +
    (settings.ambience && !settings.reduced ? '' : ' no-ambience') +
    (tideHigh ? ' tide-high' : '') + (lateGame ? ' late-game' : '') +
    (settings.fxLevel === 'off' || settings.reduced || !settings.anim ? ' fx-off' : settings.fxLevel === 'low' ? ' fx-low' : ' fx-high');
  syncArtVideos();
}
function applyTheme(): void {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.setAttribute('data-theme', previewThemeId || settings.theme);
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
  setChecked('set-ghost', settings.ghostConfirm !== false); setChecked('set-ghost2', settings.ghostConfirm !== false);
  setChecked('set-auto-end', settings.autoEndTurn === true); setChecked('set-auto-end2', settings.autoEndTurn === true);
  setChecked('set-voice', settings.voice);
  setChecked('set-subtitle', settings.subtitle);
  setChecked('set-music', settings.music);
  setChecked('set-view25', settings.view25);
  setChecked('set-ambience', settings.ambience);
  setChecked('set-reduced', settings.reduced);
  const fxSel = el('set-fx-level') as HTMLSelectElement | null;
  if (fxSel) fxSel.value = settings.fxLevel || 'high';
  const cutinSel = el('set-cutin') as HTMLSelectElement | null;
  if (cutinSel) cutinSel.value = settings.cutin || 'full';
  const setRange = (id: string, v: number): void => {
    const input = el(id) as HTMLInputElement | null;
    if (input) input.value = String(v);
  };
  setRange('set-master-vol', settings.masterVol ?? 80);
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
  updateBgmStage(); // 主畫面/對戰氛圍交叉淡化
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
  lastGameSpec = {
    kind: 'offline', difficulty: next.difficulty, cards: next.cardsEnabled,
    stageId, content: null,
  };
  mySide = 'tribunal';
  gameId = null; roomCode = null;
  currentStageId = stageId;
  state = next;
  reviewInitial = cloneState(next); reviewMomentsCache = null;
  rogueActive = false; // Phase 8: only startRogueFloor re-arms it
  history = [];
  lastFx = null; lastTo = null; selected = null;
  focusPos = { x: 4, y: 6 };
  shieldPrev = {};
  for (const p of state.pieces) if (p.type === 'king') shieldPrev[p.side] = p.shield;
  bumpCounter('plays');
  showView('game');
}
