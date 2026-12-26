// web/modules/mobile-battle.ts — concatenation unit of the web bundle.
// Mobile battle shell (<=768px, or coarse pointer up to 1024px): the
// board owns the full 100dvh viewport; navigation, side art, long
// battle log and the bottom skill panel are hidden by CSS and replaced
// with a floating capsule HUD, a radial piece menu, large-type info
// cards and single-thumb floating actions. Desktop layout is untouched:
// every node here renders only when isMobileBattle() matches, and all
// actions reuse onCell / castWithCharge / submit (no rule duplication).
let mobileMenuOpen = false;
let mobileRadialPieceId: string | null = null;
let mobileSkillPieceId: string | null = null;
let mobileInfo: { kind: string; pieceId: string | null } | null = null;

function isMobileBattle(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      && window.matchMedia('(max-width: 768px), (pointer: coarse) and (max-width: 1024px)').matches;
  } catch { return false; }
}
function mobileCloseOverlays(): void {
  mobileMenuOpen = false;
  mobileRadialPieceId = null;
  mobileInfo = null;
}
function mobileResetAfterCast(): void {
  mobileCloseOverlays();
  mobileSkillPieceId = null;
}
function mobileBtn(cls: string, label: string, fn: () => void): HTMLElement {
  const btn = document.createElement('button');
  btn.setAttribute('type', 'button');
  btn.className = cls;
  btn.textContent = label;
  btn.setAttribute('aria-label', label);
  btn.addEventListener('click', fn);
  return btn;
}
/**
 * Board tap interception for the mobile shell. Returns true when the
 * tap was consumed (radial/info open-close, direct skill cast); false
 * falls through to the normal onCell move/preview/cast flow.
 */
function mobileOnCell(x: number, y: number): boolean {
  if (typeof ctlDrag !== 'undefined' && ctlDrag) return false; // drag selects normally
  const piece = pieceAt(state, x, y);
  if (myTurn() && state.phase === 'skill' && !spectating) {
    const hit = pvSkillCellHit(x, y);
    if (hit.skill && mobileSkillPieceId === hit.skill.pieceId) {
      const action = hit.skill;
      mobileResetAfterCast();
      castWithCharge('skill', action.pieceId, {
        kind: 'skill', pieceId: action.pieceId,
        targetPieceId: action.targetPieceId || undefined,
        targetX: action.targetX ?? undefined, targetY: action.targetY ?? undefined,
      }, displayLabel(action.label));
      return true;
    }
    if ((hit.skill && previewSkill && previewSkill.label === hit.skill.label)
      || (hit.card && previewCard && previewCard.label === hit.card.label)) {
      mobileResetAfterCast(); // second tap casts through onCell
      return false;
    }
    if (hit.skill || hit.card) return false; // first tap previews + highlights
  }
  if (piece && piece.side !== mySide && !spectating) {
    const capture = selected && state.phase === 'move'
      ? legalMoves(state).some((m) => m.pieceId === selected && m.toX === x && m.toY === y)
      : false;
    if (capture) return false;
    commandPieceId = piece.id; commandCollapsed = false; commandRenderKey = '';
    mobileRadialPieceId = null;
    mobileInfo = { kind: 'enemy', pieceId: piece.id };
    render();
    return true;
  }
  if (piece && piece.side === mySide && !spectating && !isOver()) {
    commandPieceId = piece.id; commandCollapsed = false; commandRenderKey = '';
    if (state.phase === 'move' && myTurn() && !isTrapped(state, piece)) {
      selected = piece.id;
      clearHoverPreview();
    }
    mobileInfo = null;
    mobileRadialPieceId = piece.id;
    playSound('select');
    render();
    return true;
  }
  if (!piece && (mobileInfo || mobileRadialPieceId || mobileMenuOpen)) {
    // A legal destination tap moves/casts; only true blank taps close.
    const legalDest = selected && state.phase === 'move'
      ? legalMoves(state).some((m) => m.pieceId === selected && m.toX === x && m.toY === y)
      : false;
    if (legalDest) { mobileCloseOverlays(); return false; }
    mobileCloseOverlays();
    render();
    return true;
  }
  return false;
}
function mobileSkillActions(pieceId: string): SkillAction[] {
  if (!myTurn() || state.phase !== 'skill' || spectating) return [];
  return legalSkills(state).filter((a) => a.pieceId === pieceId);
}
function mobileInfoCard(): HTMLElement | null {
  if (!mobileInfo) return null;
  const card = document.createElement('div');
  const piece = mobileInfo.pieceId ? getPiece(state, mobileInfo.pieceId) : null;
  const dispRow = piece ? (flipped ? 7 - piece.y : piece.y) : 7;
  card.className = 'mobile-info-card ' + (dispRow <= 3 ? 'card-bottom' : 'card-top');
  card.dataset.infoKind = mobileInfo.kind;
  card.setAttribute('role', 'dialog');
  card.setAttribute('aria-label', '說明卡');
  card.addEventListener('dblclick', () => { mobileInfo = null; render(); });
  const close = mobileBtn('mobile-info-close', '關閉', () => { mobileInfo = null; render(); });
  card.appendChild(close);
  const title = document.createElement('div');
  title.className = 'mobile-info-title';
  const body = document.createElement('div');
  body.className = 'mobile-info-body';
  const addLine = (text: string): void => {
    const line = document.createElement('p');
    line.textContent = text;
    body.appendChild(line);
  };
  if (mobileInfo.kind === 'report') {
    title.textContent = '戰報';
    addLine((el('status')?.textContent || '') + '');
    addLine(el('log')?.textContent || message);
    const cap = el('captured')?.textContent;
    if (cap) addLine(cap);
  } else if (mobileInfo.kind === 'cards') {
    title.textContent = '判令卡';
    const seen = new Set<string>();
    for (const action of legalCards(state)) {
      if (seen.has(action.label)) continue;
      seen.add(action.label);
      const def = CARD_DEFS.find((d) => d.id === action.cardId);
      const btn = mobileBtn('mobile-card-btn',
        action.cardName + '｜' + displayLabel(action.label.replace(action.cardName + '：', '')),
        () => {
          previewCard = action; previewSkill = null;
          commandRenderKey = '';
          mobileCloseOverlays();
          message = '判令卡預覽：' + displayLabel(action.label) + '。再點一次目標格確認打出。';
          render();
        });
      if (def) btn.title = def.desc;
      body.appendChild(btn);
    }
    if (!seen.size) addLine('目前沒有可打出的判令卡。');
  } else if (piece) {
    const def = SKILL_DEFS[piece.side][piece.type];
    const name = sideLabel(piece.side) + PIECE_NAMES[piece.side][piece.type];
    if (mobileInfo.kind === 'skill') {
      title.textContent = def.name + '｜' + name;
      addLine('成本 ' + resourceLabel(piece.side) + ' ' + def.cost
        + '｜冷卻 ' + def.cooldown + ' 回合'
        + (piece.cooldown > 0 ? '（剩 ' + piece.cooldown + '）' : '（就緒）'));
      addLine(def.desc);
      const actions = mobileSkillActions(piece.id);
      if (actions.length) {
        addLine('合法目標 ' + actions.length + ' 個，選定後點亮起的格子施放。');
        const cast = mobileBtn('mobile-info-primary', '選擇目標施放', () => {
          mobileSkillPieceId = piece.id;
          mobileCloseOverlays();
          message = '技能「' + def.name + '」：點亮起的格子施放。';
          render();
        });
        body.appendChild(cast);
      } else {
        addLine(state.phase === 'skill'
          ? '目前不可施放（資源不足、冷卻中或受困）。'
          : '移動後進入技能階段即可施放。');
      }
    } else if (mobileInfo.kind === 'enemy') {
      title.textContent = name + '｜' + TRAIT_NAMES[piece.trait];
      addLine('位置 ' + coordName(piece.x, piece.y)
        + '｜技能「' + def.name + '」成本 ' + resourceLabel(piece.side) + ' ' + def.cost
        + '、冷卻 ' + def.cooldown + (piece.cooldown > 0 ? '（剩 ' + piece.cooldown + '）' : '（就緒）'));
      addLine(def.desc);
      const threats = legalMoves(state, piece.side).filter((m) => m.pieceId === piece.id);
      const captures = threats.filter((m) => m.captureId)
        .map((m) => { const v = getPiece(state, m.captureId as string); return v ? PIECE_NAMES[v.side][v.type] : ''; })
        .filter(Boolean);
      addLine('威脅範圍：下回合可移動 ' + threats.length + ' 格'
        + (captures.length ? '，可吃掉 ' + [...new Set(captures)].join('、') : '，目前吃不到你的棋子') + '。');
      const flags = [
        willBeTrapped(state, piece) ? '受困中' : '',
        piece.marked ? '已被標記' : '',
        piece.type === 'king' && piece.shield ? '核心護盾尚存' : '',
      ].filter(Boolean);
      if (flags.length) addLine(flags.join('｜'));
    } else {
      title.textContent = name + '｜' + TRAIT_NAMES[piece.trait];
      addLine('位置 ' + coordName(piece.x, piece.y)
        + '｜技能「' + def.name + '」' + resourceLabel(piece.side) + ' ' + def.cost
        + '／冷卻 ' + def.cooldown + (piece.cooldown > 0 ? '（剩 ' + piece.cooldown + '）' : '（就緒）'));
      addLine(def.desc);
      const flags = [
        willBeTrapped(state, piece) ? '受困：本回合不能移動／技能' : '',
        piece.marked ? '已被標記' : '',
        piece.type === 'king' && piece.shield ? '核心護盾尚存' : '',
      ].filter(Boolean);
      if (flags.length) addLine(flags.join('｜'));
      body.appendChild(mobileBtn('mobile-info-primary', '技能說明', () => {
        mobileInfo = { kind: 'skill', pieceId: piece.id };
        render();
      }));
    }
  }
  card.appendChild(title);
  card.appendChild(body);
  return card;
}
function mobileRadial(): HTMLElement | null {
  if (!mobileRadialPieceId) return null;
  const piece = getPiece(state, mobileRadialPieceId);
  if (!piece || !piece.alive) return null;
  const col = flipped ? 7 - piece.x : piece.x;
  const row = flipped ? 7 - piece.y : piece.y;
  const host = document.createElement('div');
  host.className = 'mobile-radial';
  host.dataset.pieceId = piece.id;
  // Fan inward from edges/corners so buttons never clip off-screen.
  const dx = col <= 1 ? 1 : col >= 6 ? -1 : 0;
  const dy = row <= 1 ? 1 : row >= 6 ? -1 : -0.55;
  const base = Math.atan2(dy, dx === 0 ? 0.001 : dx);
  host.dataset.fan = (row <= 1 ? 'top' : row >= 6 ? 'bottom' : 'mid')
    + '-' + (col <= 1 ? 'left' : col >= 6 ? 'right' : 'center');
  const geom = typeof ctlBoardGeometry === 'function' ? ctlBoardGeometry() : null;
  const vw = (typeof window !== 'undefined' && window.innerWidth) || 390;
  const vh = (typeof window !== 'undefined' && window.innerHeight) || 844;
  let px = (col + 0.5) / 8 * vw;
  let py = vh * 0.22 + (row + 0.5) / 8 * vw * 0.62;
  if (geom) {
    const p = ctlProjectBoardPoint(col + 0.5, row + 0.5, geom);
    px = p.x; py = p.y;
  }
  px = Math.max(112, Math.min(vw - 112, px));
  py = Math.max(150, Math.min(vh - 150, py));
  if (host.style && typeof host.style.setProperty === 'function') {
    host.style.setProperty('left', Math.round(px) + 'px');
    host.style.setProperty('top', Math.round(py) + 'px');
  }
  const actions = mobileSkillActions(piece.id);
  const items: { label: string; cls: string; fn: () => void }[] = [
    {
      label: '技能', cls: 'mobile-radial-btn radial-skill' + (actions.length ? ' ready' : ''),
      fn: () => {
        // Tapping the same icon again closes the info card.
        mobileInfo = mobileInfo && mobileInfo.kind === 'skill' && mobileInfo.pieceId === piece.id
          ? null : { kind: 'skill', pieceId: piece.id };
        render();
      },
    },
    {
      label: '詳情', cls: 'mobile-radial-btn radial-info',
      fn: () => {
        mobileInfo = mobileInfo && mobileInfo.kind === 'piece' && mobileInfo.pieceId === piece.id
          ? null : { kind: 'piece', pieceId: piece.id };
        render();
      },
    },
    {
      label: '取消', cls: 'mobile-radial-btn radial-cancel',
      fn: () => {
        mobileCloseOverlays();
        mobileSkillPieceId = null;
        selected = null; commandPieceId = null; commandRenderKey = '';
        previewSkill = null; previewCard = null;
        render();
      },
    },
  ];
  items.forEach((item, i) => {
    const btn = mobileBtn(item.cls, item.label, item.fn);
    const angle = base + (i - 1) * 0.92;
    const radius = 82;
    if (btn.style && typeof btn.style.setProperty === 'function') {
      btn.style.setProperty('transform', 'translate(-50%,-50%) translate('
        + Math.round(Math.cos(angle) * radius) + 'px,'
        + Math.round(Math.sin(angle) * radius) + 'px)');
    }
    btn.dataset.angle = String(Math.round(angle * 180 / Math.PI));
    host.appendChild(btn);
  });
  return host;
}
function renderMobileBattle(): void {
  const host = el('mobile-battle');
  if (!host) return;
  if (!isMobileBattle() || currentView !== 'game') {
    host.innerHTML = '';
    host.dataset.state = 'off';
    return;
  }
  host.innerHTML = '';
  host.dataset.state = 'on';
  host.dataset.phase = state.phase;
  // Top capsule: round / tide countdown, resources, phase, menu.
  const capsule = document.createElement('div');
  capsule.className = 'mobile-capsule';
  const late = lateGameRoundFor(state.difficulty);
  const toLate = late - state.round;
  const round = document.createElement('span');
  round.className = 'mobile-capsule-round';
  round.textContent = '第' + state.round + '回合'
    + (isOver() ? '｜結束' : toLate > 0 ? '｜滿潮倒數' + toLate : '｜滿潮決戰');
  capsule.appendChild(round);
  const res = document.createElement('span');
  res.className = 'mobile-capsule-res';
  res.textContent = '燈火 ' + state.resources.tribunal + ' vs 潮力 ' + state.resources.seaborn;
  capsule.appendChild(res);
  const phase = document.createElement('span');
  phase.className = 'mobile-capsule-phase';
  phase.textContent = isOver() ? '結算'
    : spectating ? '觀戰'
    : myTurn() ? (state.phase === 'move' ? '移動' : '技能')
    : mode === 'online' ? '等待對手' : '海嗣行動';
  capsule.appendChild(phase);
  capsule.appendChild(mobileBtn('mobile-menu-btn', '選單', () => {
    mobileMenuOpen = !mobileMenuOpen;
    render();
  }));
  host.appendChild(capsule);
  if (mobileMenuOpen) {
    const menu = document.createElement('div');
    menu.className = 'mobile-menu';
    menu.setAttribute('role', 'menu');
    const item = (label: string, fn: () => void): void => {
      menu.appendChild(mobileBtn('mobile-menu-item', label, () => { mobileMenuOpen = false; fn(); }));
    };
    item('悔棋', () => { el('undo')?.dispatchEvent(new Event('click')); });
    item(mode === 'online' ? '投降' : '投降／重開', () => {
      if (mode === 'online') el('resign')?.dispatchEvent(new Event('click'));
      else el('restart')?.dispatchEvent(new Event('click'));
    });
    item('戰報', () => { mobileInfo = { kind: 'report', pieceId: null }; render(); });
    item(settings.view25 ? '視角：2.5D' : '視角：2D', () => { el('view-toggle')?.dispatchEvent(new Event('click')); });
    item('翻轉棋盤', () => { el('flip')?.dispatchEvent(new Event('click')); });
    item('設定', () => { showView('settings'); });
    item('關閉選單', () => { render(); });
    host.appendChild(menu);
  }
  const radial = mobileRadial();
  if (radial) host.appendChild(radial);
  const card = mobileInfoCard();
  if (card) host.appendChild(card);
  // Floating verdict-card button (bottom-left) when a card is playable.
  const cards = myTurn() && state.phase === 'skill' && !spectating ? legalCards(state) : [];
  if (cards.length) {
    const fab = mobileBtn('mobile-cards-fab', '判令', () => {
      mobileInfo = mobileInfo && mobileInfo.kind === 'cards' ? null : { kind: 'cards', pieceId: null };
      render();
    });
    fab.dataset.count = String(new Set(cards.map((c) => c.cardId)).size);
    host.appendChild(fab);
  }
  // Single end-turn FAB (bottom-right), only on the player's turn;
  // warm gold ring during the skill phase.
  if (myTurn() && !spectating && !isOver()) {
    const end = mobileBtn(
      'mobile-end-fab' + (state.phase === 'skill' ? ' skill-phase' : ''),
      '結束回合',
      () => {
        if (state.phase !== 'skill' || pendingSubmit || casting) return;
        mobileResetAfterCast();
        message = '回合結束。';
        submit({ kind: 'endTurn' });
      });
    (end as HTMLButtonElement).disabled = state.phase !== 'skill' || pendingSubmit || casting;
    host.appendChild(end);
  }
}
