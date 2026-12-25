// web/modules/roguelite-ui.ts — concatenation unit of the web bundle.
// Phase 8 「無盡燈塔」: isolated roguelite UI. Progress persists in
// localStorage (+ settings object); backend settings whitelist does not
// accept custom fields, so cloud sync is best-effort via the same channel.
const ROGUE_KEY = 'chessforark-roguelite-v1';
let rogueRun: RogueliteRun | null = null;
let rogueActive = false;
let rogueOffer: RelicDef[] | null = null;

function saveRogue(): void {
  try {
    if (rogueRun) window.localStorage?.setItem(ROGUE_KEY, serializeRun(rogueRun));
  } catch { /* private mode */ }
  (settings as Record<string, unknown>).roguelite = rogueRun ? serializeRun(rogueRun) : null;
  saveShellSettings();
}
function loadRogue(): void {
  try {
    rogueRun = deserializeRun(window.localStorage?.getItem(ROGUE_KEY))
      || deserializeRun((settings as Record<string, unknown>).roguelite);
  } catch { rogueRun = null; }
}
function rogueBadges(): string {
  if (!rogueRun || !rogueRun.relics.length) return '尚無聖物';
  const counts = new Map<string, number>();
  for (const id of rogueRun.relics) counts.set(id, (counts.get(id) || 0) + 1);
  return [...counts.entries()].map(([id, n]) => {
    const def = RELICS.find((r) => r.id === id);
    return (def ? def.name : id) + (n > 1 ? ' ×' + n : '');
  }).join('｜');
}
function renderRoguePanel(): void {
  const info = el('rogue-info');
  if (!info) return;
  info.textContent = rogueRun
    ? '無盡燈塔：第 ' + rogueRun.floor + ' 層（最高通關 ' + rogueRun.bestFloor
      + ' 層）｜流派：' + runSchool(rogueRun) + '｜聖物：' + rogueBadges()
      + (isEliteFloor(rogueRun.floor) ? '｜本層菁英頭目陣容' : '')
    : '無盡燈塔：連戰逐層推進，每關三選一聖物強化，戰敗結算。標準對局不受影響。';
  const cont = el('rogue-continue') as HTMLButtonElement | null;
  if (cont) cont.disabled = !(rogueRun && rogueRun.active);
}
function startRogueFloor(): void {
  if (!rogueRun) return;
  rogueOffer = null;
  startOfflineGame(buildFloorGame(rogueRun));
  rogueActive = true;
  message = '無盡燈塔第 ' + rogueRun.floor + ' 層'
    + (isEliteFloor(rogueRun.floor) ? '（菁英頭目）' : '')
    + '。擊破深海之心過關，三選一聖物。';
  say('start');
  render();
}
function newRogueRun(): void {
  const best = rogueRun?.bestFloor || 0;
  rogueRun = newRun((Date.now() % 2147483647) >>> 0, best);
  saveRogue();
  startRogueFloor();
}
/** Settlement hook: win -> relic draft; lose/draw -> run summary + retry. */
function renderRogueSettlement(body: HTMLElement): void {
  if (!rogueActive || !rogueRun) return;
  const won = effectiveWinner() === mySide;
  const head = document.createElement('div');
  head.className = 'task-title rogue-head';
  if (won) {
    if (!rogueOffer) {
      rogueRun = clearFloor(rogueRun);
      rogueOffer = offerRelics(rogueRun);
      saveRogue();
    }
    head.textContent = '無盡燈塔：通關第 ' + (rogueRun.floor - 1)
      + ' 層 — 選擇一件聖物（下一層第 ' + rogueRun.floor + ' 層）';
    body.appendChild(head);
    const row = document.createElement('div');
    row.className = 'controls rogue-offer';
    rogueOffer.forEach((relic, i) => {
      const card = document.createElement('button');
      card.setAttribute('type', 'button');
      card.className = 'rogue-relic-card flip-in';
      card.style.animationDelay = (i * 120) + 'ms';
      card.textContent = relic.name + ' — ' + relic.desc;
      card.addEventListener('click', () => {
        if (!rogueRun) return;
        rogueRun = applyRelic(rogueRun, relic.id);
        saveRogue();
        playSound('ui-confirm');
        startRogueFloor();
      });
      row.appendChild(card);
    });
    body.appendChild(row);
  } else {
    if (rogueRun.active) { rogueRun = endRun(rogueRun); saveRogue(); }
    head.textContent = '無盡燈塔結算：止步第 ' + rogueRun.floor + ' 層｜最高通關 '
      + rogueRun.bestFloor + ' 層｜流派：' + runSchool(rogueRun)
      + '｜聖物：' + rogueBadges();
    body.appendChild(head);
    const retry = document.createElement('button');
    retry.setAttribute('type', 'button');
    retry.className = 'btn-primary rogue-retry';
    retry.textContent = '一鍵重挑戰無盡燈塔';
    retry.addEventListener('click', () => newRogueRun());
    body.appendChild(retry);
  }
}
function wireRoguelite(): void {
  loadRogue();
  el('rogue-start')?.addEventListener('click', () => newRogueRun());
  el('rogue-continue')?.addEventListener('click', () => {
    if (rogueRun && rogueRun.active) startRogueFloor();
  });
  renderRoguePanel();
}
