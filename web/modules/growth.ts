// web/modules/growth.ts — concatenation unit of the web bundle (see scripts/build-web.mjs).
// Modules share one scope in bundle order; this file is not loaded directly
// (ES modules would fail under file:// CORS), bundle.js is the artifact.
// Stage E growth loop: settlement feedback (mission progress animation,
// currency count-up, campaign stars, achievement unlock prompts), shop
// theme/line-pack preview-before-apply, and one-click same-mode restart.
// Backend daily-economy APIs are authoritative when reachable; on failure
// everything is labelled 本機紀錄 and never pretends to be synced.

// ---------- settlement feedback ----------
interface GrowthMissionRow {
  id: string; title: string; before: number; after: number; goal: number;
  claimable: boolean; remote: boolean; rewardCoins: number;
}
interface GrowthFeedback {
  syncState: 'local' | 'pending' | 'remote' | 'failed';
  coinsFrom: number; coinsTo: number; shardsFrom: number; shardsTo: number;
  rewardCoins: number; rewardShards: number;
  missions: GrowthMissionRow[];
  achievements: { id: string; name: string; rewardCoins: number; claimed: boolean }[];
  stars: number; newStars: number;
}

function growthMissionRows(): GrowthMissionRow[] {
  const snap = growthSnapshot;
  if (remoteMissions && remoteMissions.length) {
    return remoteMissions
      .map((m) => {
        const before = snap?.missionProgress[m.id] ?? m.progress ?? 0;
        const after = m.progress || 0;
        return {
          id: m.id, title: (m.period === 'weekly' ? '每週 · ' : '每日 · ') + m.title,
          before: Math.min(before, m.target), after: Math.min(after, m.target),
          goal: m.target, claimable: !!m.claimable, remote: true,
          rewardCoins: m.reward?.coins ?? 0,
        };
      })
      .filter((r) => r.after > r.before || r.claimable)
      .sort((a, b) => Number(b.claimable) - Number(a.claimable))
      .slice(0, 4);
  }
  return DAILY_TASKS
    .map((task) => {
      const before = snap ? Math.min(snap.counters[task.counterKey], task.goal) : task.progress();
      const after = Math.min(task.progress(), task.goal);
      return {
        id: task.id, title: task.title, before, after, goal: task.goal,
        claimable: after >= task.goal && localMeta.taskClaimed[task.id] !== todayKey(),
        remote: false, rewardCoins: task.reward,
      };
    })
    .filter((r) => r.after > r.before || r.claimable)
    .slice(0, 4);
}

function growthAchievementRows(): GrowthFeedback['achievements'] {
  const before = new Set(growthSnapshot?.achievementsUnlocked || []);
  const rows: GrowthFeedback['achievements'] = [];
  for (const def of ACHIEVEMENTS) {
    const remote = remoteAchievements?.find((a) => a.id === def.id);
    const unlocked = remote ? !!remote.unlockedAt : achievementUnlocked(def.id);
    if (!unlocked || before.has(def.id)) continue;
    rows.push({
      id: def.id, name: def.name,
      rewardCoins: (def as any).reward?.coins ?? 30,
      claimed: remote ? !!remote.claimedAt : localMeta.achievementsClaimed.includes(def.id),
    });
  }
  return rows;
}

function buildSettlementFeedback(
  stars: number, newStars: number, granted: { coins: number; shards: number },
): void {
  const snap = growthSnapshot;
  const rewardFromGame = (lastGameRewards || []).reduce(
    (acc, r) => {
      if (r.currency === 'coins') acc.coins += Number(r.amount) || 0;
      if (r.currency === 'shards') acc.shards += Number(r.amount) || 0;
      return acc;
    }, { coins: 0, shards: 0 });
  settlementFeedback = {
    syncState: mode === 'offline' ? 'local' : 'pending',
    coinsFrom: snap?.resources.lampOil ?? localMeta.resources.lampOil - granted.coins,
    coinsTo: localMeta.resources.lampOil,
    shardsFrom: snap?.resources.tideShard ?? localMeta.resources.tideShard - granted.shards,
    shardsTo: localMeta.resources.tideShard,
    rewardCoins: mode === 'offline' ? granted.coins : rewardFromGame.coins,
    rewardShards: mode === 'offline' ? granted.shards : rewardFromGame.shards,
    missions: growthMissionRows(),
    achievements: growthAchievementRows(),
    stars, newStars,
  };
  if (mode !== 'offline') void refreshSettlementRemote();
}

/** Refresh wallet/missions/achievements from the backend and re-render. */
async function refreshSettlementRemote(): Promise<void> {
  const ok = await loadMetaRemote();
  if (!settlementFeedback) return;
  settlementFeedback.syncState = ok ? 'remote' : 'failed';
  if (ok) {
    settlementFeedback.coinsTo = localMeta.resources.lampOil;
    settlementFeedback.shardsTo = localMeta.resources.tideShard;
    settlementFeedback.rewardCoins = Math.max(0,
      settlementFeedback.coinsTo - settlementFeedback.coinsFrom);
    settlementFeedback.rewardShards = Math.max(0,
      settlementFeedback.shardsTo - settlementFeedback.shardsFrom);
    settlementFeedback.missions = growthMissionRows();
    settlementFeedback.achievements = growthAchievementRows();
  }
  settlementRenderKey = '';
  renderSettlement();
  renderShell();
}

function countUp(el: HTMLElement, from: number, to: number): void {
  el.dataset.from = String(from);
  el.dataset.to = String(to);
  if (from === to || settings.reduced || !settings.anim
    || typeof window.requestAnimationFrame !== 'function') {
    el.textContent = String(to);
    return;
  }
  const started = Date.now();
  const step = (): void => {
    const t = Math.min(1, (Date.now() - started) / 700);
    el.textContent = String(Math.round(from + (to - from) * t));
    if (t < 1) window.requestAnimationFrame(step);
  };
  el.textContent = String(from);
  window.requestAnimationFrame(step);
}

function renderGrowthSettlement(body: HTMLElement): void {
  const fb = settlementFeedback;
  if (!fb) return;
  const box = document.createElement('div');
  box.className = 'settle-growth';
  const head = document.createElement('div');
  head.className = 'settle-growth-head';
  const title = document.createElement('span');
  title.className = 'task-title';
  title.textContent = '成長結算';
  head.appendChild(title);
  const source = document.createElement('span');
  source.className = 'tag settle-source';
  source.textContent = fb.syncState === 'remote' ? '後台已同步'
    : fb.syncState === 'pending' ? '後台同步中…'
    : fb.syncState === 'failed' ? '後台同步失敗，顯示本機紀錄（未假裝同步）'
    : '本機紀錄（未同步）';
  head.appendChild(source);
  box.appendChild(head);
  // Currency count-up: balance before -> after, reward delta called out.
  const wallet = document.createElement('div');
  wallet.className = 'settle-wallet';
  for (const [label, from, to, reward] of [
    ['燈油', fb.coinsFrom, fb.coinsTo, fb.rewardCoins],
    ['潮汐碎片', fb.shardsFrom, fb.shardsTo, fb.rewardShards],
  ] as [string, number, number, number][]) {
    const cell = document.createElement('div');
    cell.className = 'resource settle-coin';
    const name = document.createElement('span');
    name.className = 'r-name';
    name.textContent = label;
    const val = document.createElement('span');
    val.className = 'r-val num settle-count';
    countUp(val, from, to);
    const delta = document.createElement('span');
    delta.className = 'tag' + (reward > 0 ? ' done' : '');
    delta.textContent = reward > 0 ? '入帳 +' + reward : '無入帳';
    cell.appendChild(name); cell.appendChild(val); cell.appendChild(delta);
    wallet.appendChild(cell);
  }
  box.appendChild(wallet);
  if (currentStageId && fb.stars > 0) {
    const starNote = document.createElement('p');
    starNote.className = 'muted settle-stars-note';
    starNote.textContent = fb.newStars > 0
      ? '遠征星級 +' + fb.newStars + '（新星獎勵已計入上方入帳）。'
      : '遠征星級 ' + fb.stars + ' 星（未超過最佳紀錄，無新星獎勵）。';
    box.appendChild(starNote);
  }
  // Mission progress: bar animates from the pre-game snapshot to now.
  for (const row of fb.missions) {
    const wrap = document.createElement('div');
    wrap.className = 'task-row settle-mission';
    wrap.dataset.missionId = row.id;
    const main = document.createElement('div');
    main.className = 'task-main';
    const t = document.createElement('div');
    t.className = 'task-title';
    t.textContent = row.title;
    main.appendChild(t);
    const bar = document.createElement('div');
    bar.className = 'progress settle-progress';
    const fill = document.createElement('i');
    if (fill.style) {
      fill.style.width = Math.round((row.before / row.goal) * 100) + '%';
      if (typeof window.requestAnimationFrame === 'function' && settings.anim && !settings.reduced) {
        window.requestAnimationFrame(() => {
          if (fill.style) fill.style.width = Math.round((row.after / row.goal) * 100) + '%';
        });
      } else fill.style.width = Math.round((row.after / row.goal) * 100) + '%';
    }
    bar.appendChild(fill);
    main.appendChild(bar);
    wrap.appendChild(main);
    const tag = document.createElement('span');
    tag.className = 'tag' + (row.after >= row.goal ? ' done' : '');
    tag.textContent = row.before + ' → ' + row.after + '/' + row.goal + ' · 燈油 ' + row.rewardCoins;
    wrap.appendChild(tag);
    if (row.claimable) {
      const btn = document.createElement('button');
      btn.setAttribute('type', 'button');
      btn.className = 'btn-primary settle-claim';
      btn.textContent = '領取';
      btn.addEventListener('click', () => void claimSettlementMission(row));
      wrap.appendChild(btn);
    }
    box.appendChild(wrap);
  }
  // Achievement unlock prompts with direct claim (shortest path).
  for (const row of fb.achievements) {
    const wrap = document.createElement('div');
    wrap.className = 'list-row settle-achievement';
    wrap.dataset.achievementId = row.id;
    const main = document.createElement('div');
    main.className = 'task-main';
    const t = document.createElement('div');
    t.className = 'task-title';
    t.textContent = '成就解鎖 · ' + row.name;
    main.appendChild(t);
    const desc = document.createElement('div');
    desc.className = 'muted';
    desc.textContent = '獎勵燈油 ' + row.rewardCoins + (row.claimed ? '（已領取）' : '');
    main.appendChild(desc);
    wrap.appendChild(main);
    if (!row.claimed) {
      const btn = document.createElement('button');
      btn.setAttribute('type', 'button');
      btn.className = 'btn-primary settle-claim';
      btn.textContent = '領取成就';
      btn.addEventListener('click', () => void claimAchievement(row.id));
      wrap.appendChild(btn);
    }
    box.appendChild(wrap);
  }
  body.appendChild(box);
}

async function claimSettlementMission(row: GrowthMissionRow): Promise<void> {
  if (row.remote) {
    const remote = await metaApi('POST', '/api/missions/' + row.id + '/claim', {});
    if (!remote) { message = '任務領取失敗（後台未回應），獎勵未入帳，稍後在日常頁重試。'; render(); return; }
    if (remote.wallet) applyWallet(remote.wallet);
    if (remote.missions?.missions) remoteMissions = remote.missions.missions;
    saveLocalMeta();
  } else {
    const task = DAILY_TASKS.find((t) => t.id === row.id);
    if (task) await claimTask(task);
  }
  if (settlementFeedback) {
    settlementFeedback.missions = growthMissionRows();
    settlementFeedback.coinsTo = localMeta.resources.lampOil;
    settlementFeedback.shardsTo = localMeta.resources.tideShard;
  }
  settlementRenderKey = '';
  renderSettlement();
  renderShell();
}

// ---------- one-click restart: same mode, same difficulty, same content ----------
function startCampaignStage(stageId: string): void {
  const index = CAMPAIGN.findIndex((c) => c.id === stageId);
  if (index < 0) return;
  const stage = CAMPAIGN[index];
  selectedStage = stageId;
  if (backendReady && token && mode !== 'offline') {
    void startContent('campaign:' + stageId, '潮汐遠征開始');
    return;
  }
  const cards = stageId === 'c5' || stageId === 'c7' || stageId === 'c8';
  startOfflineGame(
    createGame(stage.difficulty, cards ? { cards: true, seed: 500 + index } : {}), stageId);
  message = '章節節點「' + stage.title + '」開始（離線）。' + stage.brief;
  say('start');
  render();
}

function restartSameGame(): void {
  const spec = lastGameSpec;
  if (mode === 'online') {
    if (spectating) { message = '已回到連線大廳，可開房、加入、配對或觀戰。'; render(); }
    else el('room-create')?.dispatchEvent(new Event('click'));
    return;
  }
  if (spec?.kind === 'content' && spec.content) {
    void startContent(spec.content, '再來一局');
    return;
  }
  if (spec?.kind === 'offline' && spec.stageId) { startCampaignStage(spec.stageId); return; }
  if (mode === 'cloud' || spec?.kind === 'cloud') {
    void (async () => {
      try {
        const data = await api('POST', '/api/games', {
          difficulty: spec?.difficulty || state.difficulty,
          cards: !!(spec?.cards ?? state.cardsEnabled),
        });
        enterMode('cloud');
        currentStageId = null;
        bumpCounter('plays');
        message = '再來一局（雲端，同難度' + (spec?.cards ? '＋判令卡' : '') + '）。';
        adoptGame(data.game, { silent: true });
      } catch (err) { message = '建立失敗：' + (err as Error).message; render(); }
    })();
    return;
  }
  // Offline plain game: same difficulty + cards toggle as the finished game,
  // not whatever the selectors happen to show now.
  const difficulty = spec?.difficulty || state.difficulty;
  const cards = spec?.cards ?? state.cardsEnabled;
  startOfflineGame(createGame(difficulty, cards ? { cards: true, seed: Date.now() % 100000 } : {}));
  message = '再來一局（同難度' + (cards ? '＋判令卡' : '') + '）。選一顆審判庭棋子移動。';
  say('start');
  render();
}

// ---------- shop: theme + line-pack preview before apply ----------
interface CosmeticItem {
  kind: 'theme' | 'linePack'; id: string; backendId: string; name: string;
  desc: string; coins: number; shards: number; swatch?: string[];
}
function cosmeticItems(kind: 'theme' | 'linePack'): CosmeticItem[] {
  if (kind === 'theme') {
    return THEME_ITEMS.map((t) => {
      const backend = SHOP_ITEMS.find((i) => i.id === THEME_TO_BACKEND[t.id]);
      return {
        kind, id: t.id, backendId: THEME_TO_BACKEND[t.id], name: t.name, desc: t.desc,
        coins: backend?.price.coins ?? 0, shards: backend?.price.shards ?? 0, swatch: t.swatch,
      };
    });
  }
  return SHOP_ITEMS.filter((i) => i.kind === 'linePack').map((i) => ({
    kind, id: i.id, backendId: i.id, name: i.name, desc: i.desc,
    coins: i.price.coins, shards: i.price.shards,
  }));
}
function cosmeticOwned(item: CosmeticItem): boolean {
  return item.kind === 'theme'
    ? localMeta.themesOwned.includes(item.id)
    : item.id === 'lines-default' || localMeta.cosmeticsOwned.includes(item.id);
}
function cosmeticEquipped(item: CosmeticItem): boolean {
  return item.kind === 'theme' ? settings.theme === item.id : settings.linePack === item.id;
}
function priceLabel(item: CosmeticItem): string {
  if (!item.coins && !item.shards) return '免費';
  return '燈油 ' + item.coins + (item.shards ? ' + 碎片 ' + item.shards : '');
}
function cosmeticAffordable(item: CosmeticItem): boolean {
  return localMeta.resources.lampOil >= item.coins && localMeta.resources.tideShard >= item.shards;
}

function previewCosmetic(item: CosmeticItem): void {
  previewItem = item;
  previewThemeId = item.kind === 'theme' ? item.id : null;
  applyTheme();
  renderShopPreview();
  renderShop();
}
function cancelPreview(): void {
  previewItem = null;
  previewThemeId = null;
  applyTheme();
  renderShopPreview();
  renderShop();
}

function renderShopPreview(): void {
  const host = el('shop-preview');
  if (!host) return;
  host.innerHTML = '';
  const item = previewItem as CosmeticItem | null;
  host.hidden = !item;
  if (!item) return;
  const main = document.createElement('div');
  main.className = 'task-main';
  const title = document.createElement('div');
  title.className = 'task-title';
  title.textContent = '預覽中 · ' + item.name + '（尚未套用）';
  main.appendChild(title);
  const desc = document.createElement('div');
  desc.className = 'muted shop-preview-desc';
  desc.textContent = item.kind === 'theme'
    ? '整個介面已暫時切換為此主題，取消預覽即恢復「' + item.name + '」套用前的外觀。' + item.desc
    : '台詞範例：「' + pickLine('start', 1, item.id) + '」／「' + pickLine('win', 1, item.id)
      + '」套用後艾麗妮的台詞改用此包。';
  main.appendChild(desc);
  host.appendChild(main);
  const owned = cosmeticOwned(item);
  const equipped = cosmeticEquipped(item);
  const apply = document.createElement('button');
  apply.setAttribute('type', 'button');
  apply.className = 'btn-primary shop-preview-apply';
  apply.textContent = equipped ? '使用中' : owned ? '套用預覽' : '兌換並套用 · ' + priceLabel(item);
  apply.disabled = equipped || (!owned && !cosmeticAffordable(item));
  if (!owned && !cosmeticAffordable(item)) {
    const lack = document.createElement('span');
    lack.className = 'tag';
    lack.textContent = '資源不足（現有燈油 ' + localMeta.resources.lampOil
      + '、碎片 ' + localMeta.resources.tideShard + '）';
    host.appendChild(lack);
  }
  apply.addEventListener('click', () => void buyOrEquipCosmetic(item));
  host.appendChild(apply);
  if (item.kind === 'linePack') {
    const listen = document.createElement('button');
    listen.setAttribute('type', 'button');
    listen.className = 'shop-preview-listen';
    listen.textContent = '試聽台詞';
    listen.addEventListener('click', () => { say('start'); playVoice('start', true); });
    host.appendChild(listen);
  }
  const cancel = document.createElement('button');
  cancel.setAttribute('type', 'button');
  cancel.className = 'shop-preview-cancel';
  cancel.textContent = '取消預覽';
  cancel.addEventListener('click', () => cancelPreview());
  host.appendChild(cancel);
}

async function buyOrEquipCosmetic(item: CosmeticItem): Promise<void> {
  if (!cosmeticOwned(item)) {
    const remote = await metaApi('POST', '/api/shop/' + item.backendId + '/purchase', {});
    if (remote?.wallet) applyWallet(remote.wallet);
    else if (remote?.resources) localMeta.resources = { ...localMeta.resources, ...remote.resources };
    else if (!metaRemoteOk) {
      if (!cosmeticAffordable(item)) { renderShopPreview(); return; }
      localMeta.resources.lampOil -= item.coins;
      localMeta.resources.tideShard -= item.shards;
    } else { renderShell(); return; } // backend refused: never grant locally
    if (item.kind === 'theme') localMeta.themesOwned.push(item.id);
    else if (!localMeta.cosmeticsOwned.includes(item.id)) localMeta.cosmeticsOwned.push(item.id);
  }
  if (item.kind === 'theme') settings.theme = item.id;
  else settings.linePack = item.id;
  previewItem = null;
  previewThemeId = null;
  saveLocalMeta();
  saveShellSettings();
  if (item.kind === 'theme') void metaApi('PUT', '/api/appearance', { theme: item.backendId });
  else void metaApi('PUT', '/api/appearance', { linePack: item.backendId });
  applySettingsUI();
  renderShopPreview();
  renderShell();
}

function renderShop(): void {
  renderResourcesInto(el('shop-resources'));
  for (const [hostId, kind] of [['shop-grid', 'theme'], ['shop-lines-grid', 'linePack']] as const) {
    const shop = el(hostId);
    if (!shop) continue;
    shop.innerHTML = '';
    for (const item of cosmeticItems(kind)) {
      const owned = cosmeticOwned(item);
      const equipped = cosmeticEquipped(item);
      const previewing = (previewItem as CosmeticItem | null)?.id === item.id
        && (previewItem as CosmeticItem | null)?.kind === item.kind;
      const box = document.createElement('div');
      box.className = 'shop-item' + (previewing ? ' previewing' : '');
      box.dataset.cosmeticId = item.id;
      if (item.swatch) {
        const swatch = document.createElement('div');
        swatch.className = 'theme-swatch';
        swatch.setAttribute('aria-hidden', 'true');
        for (const color of item.swatch) {
          const chip = document.createElement('i');
          if (chip.style) chip.style.background = color;
          swatch.appendChild(chip);
        }
        box.appendChild(swatch);
      } else {
        const sample = document.createElement('div');
        sample.className = 'line-pack-sample';
        sample.textContent = '「' + pickLine('start', 1, item.id) + '」';
        box.appendChild(sample);
      }
      const name = document.createElement('div');
      name.className = 'task-title';
      name.textContent = item.name + (equipped ? '（使用中）' : previewing ? '（預覽中）' : '');
      box.appendChild(name);
      const desc = document.createElement('div');
      desc.className = 'muted';
      desc.textContent = item.desc + (owned ? '' : ' · ' + priceLabel(item));
      box.appendChild(desc);
      const row = document.createElement('div');
      row.className = 'controls';
      const previewBtn = document.createElement('button');
      previewBtn.setAttribute('type', 'button');
      previewBtn.className = 'shop-preview-btn';
      previewBtn.textContent = previewing ? '預覽中' : '預覽';
      previewBtn.disabled = previewing;
      previewBtn.addEventListener('click', () => previewCosmetic(item));
      row.appendChild(previewBtn);
      const btn = document.createElement('button');
      btn.setAttribute('type', 'button');
      btn.className = equipped ? '' : 'btn-primary';
      btn.textContent = equipped ? '使用中' : owned ? '切換' : '兌換 · ' + priceLabel(item);
      btn.disabled = equipped || (!owned && !cosmeticAffordable(item));
      btn.addEventListener('click', () => void buyOrEquipCosmetic(item));
      row.appendChild(btn);
      box.appendChild(row);
      shop.appendChild(box);
    }
  }
  renderShopPreview();
}
