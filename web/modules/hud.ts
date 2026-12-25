// web/modules/hud.ts — concatenation unit of the web bundle (see scripts/build-web.mjs).
// Modules share one scope in bundle order; this file is not loaded directly
// (ES modules would fail under file:// CORS), bundle.js is the artifact.
// HUD/shell panels: settlement, home/files/chapter/daily/shop.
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
  const stars = currentStageId ? computeStars() : 0;
  const prevStars = currentStageId
    ? (growthSnapshot?.stars[currentStageId] ?? localMeta.stars[currentStageId] ?? 0) : 0;
  const newStars = Math.max(0, stars - prevStars);
  if (currentStageId && stars > (localMeta.stars[currentStageId] || 0)) {
    localMeta.stars[currentStageId] = stars;
  }
  // Currency: offline mirrors the backend table locally (labelled 本機紀錄);
  // cloud/online never grant locally — the server ledger is authoritative
  // and settlement feedback refreshes from it. Star reward pays only for
  // newly earned stars, matching the backend anti-farm rule.
  let granted = { coins: 0, shards: 0 };
  if (mode === 'offline' && !spectating) {
    const qualifying = state.log.length >= 4 || (currentStageId !== null && won);
    if (qualifying) {
      const base = localFinishReward(
        state.difficulty, won ? 'win' : effectiveWinner() ? 'loss' : 'draw', !!currentStageId);
      granted = {
        coins: base.coins + newStars * 40,
        shards: base.shards + newStars * 2,
      };
      localMeta.resources.lampOil += granted.coins;
      localMeta.resources.tideShard += granted.shards;
    }
  }
  saveLocalMeta();
  buildSettlementFeedback(stars, newStars, granted);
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
    settlementFeedback?.syncState, settlementFeedback?.coinsTo, settlementFeedback?.missions?.length,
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
    note.textContent = '星級條件：獲勝 1 星、艾麗妮存活 1 星、18 回合內獲勝 1 星。'
      + '新星每顆獎勵燈油 40、潮汐碎片 2（只發新星，重打不重複領）。';
    body.appendChild(note);
  }
  renderGrowthSettlement(body);
  renderKeyMoments(body);
  renderRogueSettlement(body);
  const row = document.createElement('div');
  row.className = 'controls settle-actions';
  const again = document.createElement('button');
  again.setAttribute('type', 'button');
  again.className = 'btn-primary settle-again';
  again.textContent = mode === 'online' ? (spectating ? '回連線大廳' : '開新房間再戰') : '再來一局（同模式同難度）';
  again.addEventListener('click', () => restartSameGame());
  row.appendChild(again);
  if (currentStageId) {
    const idx = CAMPAIGN.findIndex((c) => c.id === currentStageId);
    if (idx >= 0 && idx < CAMPAIGN.length - 1 && won) {
      const next = document.createElement('button');
      next.setAttribute('type', 'button');
      next.className = 'settle-next-stage';
      next.textContent = '直接挑戰下一節點：' + CAMPAIGN[idx + 1].title;
      next.addEventListener('click', () => startCampaignStage(CAMPAIGN[idx + 1].id));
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
interface DailyTask { id: string; title: string; goal: number; reward: number; counterKey: 'plays' | 'wins' | 'skills' | 'captures' | 'cards'; progress: () => number }
const DAILY_TASKS: DailyTask[] = [
  { id: 'play-1', title: '完成 1 場對局', goal: 1, reward: 30, counterKey: 'plays', progress: () => localMeta.counters.plays },
  { id: 'win-1', title: '贏得 1 場對局', goal: 1, reward: 40, counterKey: 'wins', progress: () => localMeta.counters.wins },
  { id: 'skill-3', title: '施放 3 次技能', goal: 3, reward: 25, counterKey: 'skills', progress: () => localMeta.counters.skills },
  { id: 'capture-3', title: '吃掉 3 顆敵子', goal: 3, reward: 25, counterKey: 'captures', progress: () => localMeta.counters.captures },
  { id: 'card-1', title: '打出 1 張判令卡', goal: 1, reward: 20, counterKey: 'cards', progress: () => localMeta.counters.cards },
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
  if (!remote && remoteMissions) {
    message = '任務領取失敗（後台未回應），未入帳、未標記已領，稍後重試。';
    render();
    return;
  }
  if (remote?.wallet) applyWallet(remote.wallet);
  else if (remote?.resources) localMeta.resources = { ...localMeta.resources, ...remote.resources };
  else if (!remoteMissions) localMeta.resources.lampOil += task.reward;
  if (remote?.missions?.missions) remoteMissions = remote.missions.missions;
  localMeta.taskClaimed[task.id] = todayKey();
  saveLocalMeta();
  if (settlementFeedback) {
    settlementFeedback.missions = growthMissionRows();
    settlementFeedback.coinsTo = localMeta.resources.lampOil;
    settlementRenderKey = '';
    renderSettlement();
  }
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
          counterKey: 'plays' as const, progress: () => m.progress || 0,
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
    ['獎勵', '新星每顆燈油 40 + 潮汐碎片 2（只發新星）'],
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
  { id: 'terminal', name: '終端炭灰', desc: '預設主題：#313131 面板、青色選取。', swatch: ['#313131', '#1B1B1B', '#2FD4C4', '#F2C14E'] },
  { id: 'lantern', name: '燈塔暖光', desc: '暖色面板與提燈金選取，夜守海岸。', swatch: ['#37312A', '#241A05', '#FFC95E', '#F5F5F2'] },
  { id: 'deepsea', name: '深海夜航', desc: '深海藍綠面板，潮汐碎片的顏色。', swatch: ['#22363C', '#101E23', '#2FD4C4', '#7FD4F2'] },
  { id: 'hazard', name: '黃黑警戒', desc: '警告黃黑配給，滿潮決戰專用。', swatch: ['#333333', '#111111', '#FFD400', '#FF7A1A'] },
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
          counterKey: 'plays' as const,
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
  renderShop();
}
async function claimAchievement(id: string): Promise<void> {
  const remote = await metaApi('POST', '/api/achievements/' + id + '/claim', {})
    || await metaApi('POST', '/api/meta/achievements/claim', { achievementId: id });
  if (!remote && remoteAchievements) {
    message = '成就領取失敗（後台未回應），未入帳、未標記已領，稍後重試。';
    render();
    return;
  }
  if (remote?.wallet) applyWallet(remote.wallet);
  else if (remote?.resources) localMeta.resources = { ...localMeta.resources, ...remote.resources };
  else if (!remoteAchievements) localMeta.resources.lampOil += 30;
  if (remoteAchievements) {
    const entry = remoteAchievements.find((a) => a.id === id);
    if (entry) entry.claimedAt = Date.now();
  }
  if (!localMeta.achievementsClaimed.includes(id)) localMeta.achievementsClaimed.push(id);
  saveLocalMeta();
  if (settlementFeedback) {
    settlementFeedback.achievements = growthAchievementRows();
    settlementFeedback.coinsTo = localMeta.resources.lampOil;
    settlementRenderKey = '';
    renderSettlement();
  }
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
