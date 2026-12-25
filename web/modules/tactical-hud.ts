// web/modules/tactical-hud.ts — concatenation unit of the web bundle (see scripts/build-web.mjs).
// Modules share one scope in bundle order; this file is not loaded directly
// (ES modules would fail under file:// CORS), bundle.js is the artifact.
// 階段 D 商業戰棋 HUD：拆掉 statusEl 長字串，改為雙方資源槽、領地拉鋸條、
// 回合/階段指示、滿潮倒數、核心護盾狀態與關鍵字規則氣泡。statusEl 只留
// 簡短 aria-live 播報（見 board.ts render）。手機版資訊分層：第一列雙方
// 資源+回合，第二列拉鋸條，第三列關鍵字，氣泡展開時才佔高。
const KEYWORD_DEFS: Record<string, { en: string; text: string }> = {
  '燈火': { en: 'LANTERN', text: '審判庭資源，上限 5。放技能與判令卡要花燈火；吃子、踏入海水、破盾、升變都會補燈火。' },
  '潮力': { en: 'TIDE POWER', text: '海嗣資源，上限 5。海嗣技能要花潮力；吃子、踏入燈光、破盾都會補潮力。' },
  '受困': { en: 'TRAPPED', text: '踏入敵對地板（審判庭進海水、海嗣進燈光）會受困：下個己方回合不能移動也不能放技能，但得 1 資源。被標記時受困兩回合。' },
  '護盾': { en: 'CORE SHIELD', text: '核心（大審判官／深海之心）第一次被攻擊只破盾、攻擊者停在原地；破盾方得 1 資源並推進核心腳下領地。滿潮決戰後護盾消散且無法恢復。' },
  '滿潮': { en: 'FULL TIDE', text: '第 14 回合（入門第 18 回合）起滿潮決戰：雙方護盾消散且無法恢復，必須擊破核心分勝負；48 回合未分勝負依領地＋子力裁定。' },
  '領地': { en: 'TERRITORY', text: '燈光／石板／海水三種地板。吃子、技能、判令卡與潮汐預告一格一格把地板推向我方；站在敵對地板會受困。' },
  '勇敢': { en: 'BRAVE', text: '特性：第一次受困被抵消（一次性）。預覽會直接標出「免疫抵消」與原因。' },
  '守護': { en: 'GUARDIAN', text: '特性：相鄰友軍第一次受困被抵消（一次性）。預覽會標出是哪位友軍的守護生效。' },
  '標記': { en: 'MARKED', text: '被標記者被吃時攻擊方額外得 1 資源，且受困時間加倍（兩回合）。標記不自動消失。' },
  '冷卻': { en: 'COOLDOWN', text: '技能放完進入冷卻，回合數見技能卡；迅捷特性冷卻少 1。受困的棋子不能放技能。' },
  '潮汐預告': { en: 'TIDE FORECAST', text: '棋盤波浪標記格：下一輪領地將向該方推進一格，站在那格的棋子可能被地板覆蓋而受困。' },
  '反吃威脅': { en: 'RECAPTURE', text: '戰術預覽的「!」標記：落點下回合會被哪位敵人吃掉（或破盾），來源棋子與座標一併標出；不含敵方技能推/拉。' },
};
let openKeyword: string | null = null;

function hudIconSvg(kind: string): string {
  const paths: Record<string, string> = {
    lantern: '<path d="M12 3v3M8 6h8l1.5 12h-11Z"/><path d="M9.5 21h5M12 10v5"/>',
    wave: '<path d="M3 9c3-3 6-3 9 0s6 3 9 0M3 15c3-3 6-3 9 0s6 3 9 0"/>',
    shield: '<path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6Z"/><path d="M9 12l2 2 4-4"/>',
    shieldOff: '<path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6Z"/><path d="M5 5l14 14"/>',
  };
  return '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" '
    + 'stroke-width="1.8" stroke-linecap="square">' + (paths[kind] || paths.lantern) + '</svg>';
}

function keywordButton(term: string): HTMLElement {
  const btn = document.createElement('button');
  btn.setAttribute('type', 'button');
  btn.className = 'kw-chip' + (openKeyword === term ? ' open' : '');
  btn.dataset.kw = term;
  btn.setAttribute('aria-expanded', openKeyword === term ? 'true' : 'false');
  btn.setAttribute('aria-label', '規則說明：' + term);
  btn.textContent = term;
  btn.addEventListener('click', () => {
    openKeyword = openKeyword === term ? null : term;
    renderTacticalHud();
    // Keep keyboard focus on the same chip after the HUD rebuild.
    const host = el('tactical-hud');
    if (host) {
      const again = Array.from(host.querySelectorAll ? host.querySelectorAll('.kw-chip') : [])
        .find((n) => (n as HTMLElement).dataset.kw === term) as HTMLElement | undefined;
      if (again && typeof again.focus === 'function') again.focus({ preventScroll: true });
    }
  });
  return btn;
}

function hudSideCard(side: Side): HTMLElement {
  const card = document.createElement('div');
  const mine = side === mySide && !spectating;
  const active = state.turn === side && !isOver();
  card.className = 'thud-side ' + side + (active ? ' active' : '') + (mine ? ' mine' : '');
  card.dataset.side = side;
  const head = document.createElement('div');
  head.className = 'thud-side-head';
  const name = document.createElement('span');
  name.className = 'thud-side-name';
  name.textContent = sideLabel(side) + (mine ? '（你）' : spectating ? '' : '（對手）');
  const en = document.createElement('span');
  en.className = 'thud-side-en';
  en.textContent = side === 'tribunal' ? 'TRIBUNAL' : 'SEABORN';
  head.appendChild(name);
  head.appendChild(en);
  if (active) {
    const turn = document.createElement('span');
    turn.className = 'thud-turn-dot';
    turn.textContent = '行動中';
    head.appendChild(turn);
  }
  card.appendChild(head);
  // Resource slot: icon + 5 pips (cap) + number, keyword bubble on the label.
  const resRow = document.createElement('div');
  resRow.className = 'thud-resource';
  const icon = document.createElement('span');
  icon.className = 'thud-res-icon';
  icon.innerHTML = hudIconSvg(side === 'tribunal' ? 'lantern' : 'wave');
  resRow.appendChild(icon);
  resRow.appendChild(keywordButton(resourceLabel(side)));
  const pips = document.createElement('span');
  pips.className = 'thud-pips';
  pips.setAttribute('aria-label', resourceLabel(side) + ' ' + state.resources[side] + ' / ' + RESOURCE_CAP);
  for (let i = 0; i < RESOURCE_CAP; i++) {
    const pip = document.createElement('i');
    pip.className = 'thud-pip' + (i < state.resources[side] ? ' lit' : '');
    pips.appendChild(pip);
  }
  resRow.appendChild(pips);
  const num = document.createElement('span');
  num.className = 'thud-res-num num';
  num.textContent = state.resources[side] + '/' + RESOURCE_CAP;
  resRow.appendChild(num);
  card.appendChild(resRow);
  // Core shield state.
  const core = state.pieces.find((p) => p.side === side && p.type === 'king');
  const late = state.round >= lateGameRoundFor(state.difficulty);
  const shieldRow = document.createElement('div');
  shieldRow.className = 'thud-shield' + (core && core.alive && core.shield ? ' on' : ' off');
  const sIcon = document.createElement('span');
  sIcon.className = 'thud-shield-icon';
  sIcon.innerHTML = hudIconSvg(core && core.alive && core.shield ? 'shield' : 'shieldOff');
  shieldRow.appendChild(sIcon);
  const sText = document.createElement('span');
  sText.className = 'thud-shield-text';
  sText.textContent = !core || !core.alive ? '核心已擊破'
    : core.shield ? '核心護盾尚存'
    : late ? '護盾已消散（滿潮）' : '核心護盾已破';
  shieldRow.appendChild(sText);
  shieldRow.appendChild(keywordButton('護盾'));
  card.appendChild(shieldRow);
  return card;
}

function hudCenter(): HTMLElement {
  const center = document.createElement('div');
  center.className = 'thud-center';
  const late = lateGameRoundFor(state.difficulty);
  const toLate = late - state.round;
  const round = document.createElement('div');
  round.className = 'thud-round';
  const roundNum = document.createElement('span');
  roundNum.className = 'thud-round-num num';
  roundNum.textContent = '第 ' + state.round + ' 回合';
  const roundEn = document.createElement('span');
  roundEn.className = 'thud-round-en';
  roundEn.textContent = 'ROUND ' + state.round + ' / 36';
  round.appendChild(roundNum);
  round.appendChild(roundEn);
  center.appendChild(round);
  // Phase indicator: 1 移動 -> 2 技能 (or over / waiting).
  const phase = document.createElement('div');
  phase.className = 'thud-phase';
  phase.dataset.phase = state.phase;
  const phaseText = isOver()
    ? (effectiveWinner() ? sideLabel(effectiveWinner() as Side) + '勝利' : '和局')
    : spectating ? sideLabel(state.turn) + (state.phase === 'move' ? '移動中' : '技能階段')
    : myTurn() ? (state.phase === 'move' ? '你的回合：移動' : '你的回合：技能')
    : mode === 'online' ? '等待對手' : '海嗣行動中';
  const steps: [string, string][] = [['move', '1 移動'], ['skill', '2 技能']];
  for (const [key, label] of steps) {
    const step = document.createElement('span');
    step.className = 'thud-step' + (!isOver() && state.phase === key ? ' current' : '');
    step.textContent = label;
    phase.appendChild(step);
  }
  const phaseLabel = document.createElement('span');
  phaseLabel.className = 'thud-phase-label';
  phaseLabel.textContent = phaseText;
  phase.appendChild(phaseLabel);
  center.appendChild(phase);
  // Full-tide countdown / warning.
  const countdown = document.createElement('div');
  countdown.className = 'thud-countdown'
    + (toLate <= 0 ? ' late' : toLate <= 2 ? ' warn' : '');
  countdown.dataset.toLate = String(toLate);
  const cdText = document.createElement('span');
  cdText.textContent = isOver() ? '對局結束'
    : toLate > 0 ? '距滿潮決戰 ' + toLate + ' 回合（第 ' + late + ' 回合護盾消散）'
    : '滿潮決戰進行中：護盾消散，擊破核心';
  countdown.appendChild(cdText);
  countdown.appendChild(keywordButton('滿潮'));
  // Full-tide countdown progress bar (round -> lateGameRound, BALANCE-driven).
  const bar = document.createElement('div');
  bar.className = 'thud-tide-bar';
  bar.setAttribute('role', 'progressbar');
  bar.setAttribute('aria-label', '滿潮決戰倒數進度');
  const pct = Math.max(0, Math.min(100, Math.round(state.round / late * 100)));
  bar.dataset.pct = String(pct);
  bar.setAttribute('aria-valuenow', String(pct));
  const fill = document.createElement('i');
  fill.className = 'thud-tide-fill';
  if (fill.style && typeof fill.style.setProperty === 'function') fill.style.setProperty('width', pct + '%');
  bar.appendChild(fill);
  countdown.appendChild(bar);
  center.appendChild(countdown);
  return center;
}

function hudTugBar(): HTMLElement {
  const counts = terrainCounts(state);
  const wrap = document.createElement('div');
  wrap.className = 'thud-tug-wrap';
  const bar = document.createElement('div');
  bar.className = 'thud-tug';
  bar.setAttribute('role', 'img');
  bar.setAttribute('aria-label', '領地拉鋸：燈光 ' + counts.light + ' 格、石板 '
    + counts.normal + ' 格、海水 ' + counts.sea + ' 格');
  bar.dataset.light = String(counts.light);
  bar.dataset.normal = String(counts.normal);
  bar.dataset.sea = String(counts.sea);
  const segs: [string, number, string][] = [
    ['light', counts.light, '燈光 ' + counts.light],
    ['normal', counts.normal, '石板 ' + counts.normal],
    ['sea', counts.sea, '海水 ' + counts.sea],
  ];
  for (const [kind, count, label] of segs) {
    const seg = document.createElement('span');
    seg.className = 'thud-tug-seg seg-' + kind;
    if (seg.style && typeof seg.style.setProperty === 'function') {
      seg.style.setProperty('width', (count / 64 * 100) + '%');
    }
    seg.dataset.count = String(count);
    const text = document.createElement('span');
    text.className = 'thud-tug-label';
    text.textContent = label;
    seg.appendChild(text);
    bar.appendChild(seg);
  }
  // Frontier markers at the light/normal and normal/sea boundaries.
  for (const pct of [counts.light / 64 * 100, (counts.light + counts.normal) / 64 * 100]) {
    if (pct <= 0 || pct >= 100) continue;
    const mark = document.createElement('i');
    mark.className = 'thud-tug-frontier';
    if (mark.style && typeof mark.style.setProperty === 'function') {
      mark.style.setProperty('left', pct + '%');
    }
    bar.appendChild(mark);
  }
  wrap.appendChild(bar);
  const meta = document.createElement('div');
  meta.className = 'thud-tug-meta';
  const modeLabel = mode === 'offline' ? '離線單人' : mode === 'cloud' ? '雲端存檔' : '連線房間 ' + roomCode;
  if (state.pendingTide) {
    const tideIcon = document.createElement('span');
    tideIcon.className = 'thud-tide-icon ' + state.pendingTide.side;
    tideIcon.innerHTML = hudIconSvg(state.pendingTide.side === 'tribunal' ? 'lantern' : 'wave');
    tideIcon.setAttribute('aria-hidden', 'true');
    meta.appendChild(tideIcon);
  }
  const metaText = document.createElement('span');
  metaText.textContent = modeLabel
    + (state.pendingTide
      ? '｜領地預告 ' + coordName(state.pendingTide.x, state.pendingTide.y)
        + ' 將向' + (state.pendingTide.side === 'tribunal' ? '燈光' : '海水') + '推進'
      : '')
    + (spectating ? '｜觀戰中（唯讀）' : '');
  meta.appendChild(metaText);
  meta.appendChild(keywordButton('領地'));
  if (state.pendingTide) meta.appendChild(keywordButton('潮汐預告'));
  wrap.appendChild(meta);
  return wrap;
}

function renderTacticalHud(): void {
  const host = el('tactical-hud');
  if (!host) return;
  host.innerHTML = '';
  host.className = 'thud' + (state.round >= lateGameRoundFor(state.difficulty) && !isOver() ? ' tide-late' : '');
  host.dataset.round = String(state.round);
  host.dataset.phase = state.phase;
  const top = document.createElement('div');
  top.className = 'thud-top';
  top.appendChild(hudSideCard('tribunal'));
  top.appendChild(hudCenter());
  top.appendChild(hudSideCard('seaborn'));
  host.appendChild(top);
  host.appendChild(hudTugBar());
  const kwRow = document.createElement('div');
  kwRow.className = 'kw-row';
  const kwLabel = document.createElement('span');
  kwLabel.className = 'kw-row-label';
  kwLabel.textContent = 'RULES // 規則';
  kwRow.appendChild(kwLabel);
  for (const term of ['受困', '勇敢', '守護', '標記', '冷卻', '反吃威脅']) {
    kwRow.appendChild(keywordButton(term));
  }
  host.appendChild(kwRow);
  if (openKeyword && KEYWORD_DEFS[openKeyword]) {
    const def = KEYWORD_DEFS[openKeyword];
    const bubble = document.createElement('div');
    bubble.className = 'kw-bubble';
    bubble.setAttribute('role', 'note');
    bubble.dataset.kw = openKeyword;
    const bHead = document.createElement('div');
    bHead.className = 'kw-bubble-head';
    const bTitle = document.createElement('span');
    bTitle.className = 'kw-bubble-title';
    bTitle.textContent = openKeyword;
    const bEn = document.createElement('span');
    bEn.className = 'kw-bubble-en';
    bEn.textContent = def.en;
    const close = document.createElement('button');
    close.setAttribute('type', 'button');
    close.className = 'kw-bubble-close';
    close.textContent = '關閉';
    close.setAttribute('aria-label', '關閉規則說明');
    close.addEventListener('click', () => { openKeyword = null; renderTacticalHud(); });
    bHead.appendChild(bTitle);
    bHead.appendChild(bEn);
    bHead.appendChild(close);
    bubble.appendChild(bHead);
    const bText = document.createElement('p');
    bText.className = 'kw-bubble-text';
    bText.textContent = def.text;
    bubble.appendChild(bText);
    host.appendChild(bubble);
  }
}
