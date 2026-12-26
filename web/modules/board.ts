// web/modules/board.ts — concatenation unit of the web bundle (see scripts/build-web.mjs).
// Modules share one scope in bundle order; this file is not loaded directly
// (ES modules would fail under file:// CORS), bundle.js is the artifact.
// board rendering, command panel, skills/cards UI.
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
  const threat = !effectiveWinner() && !isOver() ? mainThreat(state, mySide) : null;
  // 階段 D: detail moved to the tactical HUD (resources/tug/countdown/
  // shields); statusEl keeps only a short aria-live announcement.
  statusEl.textContent =
    '第 ' + state.round + ' 回合｜' +
    (isOver() ? (effectiveWinner() ? (effectiveWinner() === mySide ? '勝利' : '敗北') : '和局')
      : myTurn() ? (state.phase === 'move' ? '你的回合：移動' : '你的回合：技能')
      : mode === 'online' ? '等待對手' : '海嗣行動中') +
    '｜燈火 ' + state.resources.tribunal + '／潮力 ' + state.resources.seaborn +
    (threat && state.turn !== mySide ? '｜警告：' + describeMove(threat) : '');
  renderTacticalHud();
  const moves = myTurn() && state.phase === 'move' && !spectating ? legalMoves(state) : [];
  const targets = selected ? moves.filter((m) => m.pieceId === selected) : [];
  const previewCells = new Set<string>();
  let previewFocusCell = '';
  const addPreview = (targetPieceId: string | null, tx: number | null, ty: number | null): void => {
    if (tx !== null && ty !== null) { previewCells.add(tx + ',' + ty); previewFocusCell = tx + ',' + ty; return; }
    const tp = targetPieceId ? getPiece(state, targetPieceId) : null;
    if (tp) { previewCells.add(tp.x + ',' + tp.y); previewFocusCell = tp.x + ',' + tp.y; }
  };
  if (previewSkill && myTurn() && state.phase === 'skill') {
    for (const a of legalSkills(state).filter((k) => k.pieceId === previewSkill!.pieceId)) addPreview(a.targetPieceId, a.targetX, a.targetY);
    addPreview(previewSkill.targetPieceId, previewSkill.targetX, previewSkill.targetY);
  }
  if (previewCard && myTurn() && state.phase === 'skill') addPreview(previewCard.targetPieceId, previewCard.targetX, previewCard.targetY);
  // Skill-ready glow + mobile target highlight share one legalSkills pass.
  const skillReadyIds = new Set<string>();
  const mobileTargets = new Set<string>();
  if (myTurn() && state.phase === 'skill' && !spectating) {
    for (const a of legalSkills(state)) {
      skillReadyIds.add(a.pieceId);
      if (typeof mobileSkillPieceId !== 'undefined' && mobileSkillPieceId === a.pieceId) {
        const tp = a.targetPieceId ? getPiece(state, a.targetPieceId) : null;
        const tx = a.targetX !== null ? a.targetX : tp ? tp.x : null;
        const ty = a.targetY !== null ? a.targetY : tp ? tp.y : null;
        if (tx !== null && ty !== null) mobileTargets.add(tx + ',' + ty);
      }
    }
  }
  boardEl.className = (settings.view25 && !settings.reduced ? 'view-25' : 'view-2d') +
    (settings.anim && !settings.reduced ? ' anim' : '') +
    (isOver() && effectiveWinner() ? (effectiveWinner() === mySide ? ' over-win' : ' over-lose') : '');
  applyBodyClasses();
  updateBgmStage(); // 回合/局勢推進 BGM 階段（偵察→交火→滿潮→結算）
  updateTideBanner();
  const banner = el('result-banner');
  if (banner) {
    if (isOver()) {
      const key = String(effectiveWinner()) + '|' + (endReasonText || state.endReason || '') + '|' + state.round;
      banner.hidden = false;
      banner.className = settings.anim && bannerKey !== key ? 'anim' : '';
      bannerKey = key;
      banner.textContent = (effectiveWinner()
        ? (effectiveWinner() === mySide ? '勝利 — 提燈未熄' : '敗北 — 深海暫勝')
        : '和局 — 潮汐退去') + ((endReasonText || state.endReason) ? '（' + (endReasonText || state.endReason) + '）' : '');
    } else {
      banner.hidden = true;
      banner.textContent = '';
      bannerKey = '';
    }
  }
  renderConn();
  if (lastTurnRendered && lastTurnRendered !== state.turn + '|' + state.round && fxLevel() !== 'off') {
    const wrap = el('board-wrap');
    if (wrap) {
      wrap.classList.remove('turn-scan');
      void (wrap as HTMLElement).offsetWidth;
      wrap.classList.add('turn-scan');
      window.setTimeout(() => wrap.classList.remove('turn-scan'), 650);
    }
  }
  lastTurnRendered = state.turn + '|' + state.round;
  boardEl.innerHTML = '';
  cellEls = Array.from({ length: 8 }, () => Array(8).fill(null));
  const showFx = fxFresh;
  const ys = flipped ? [7,6,5,4,3,2,1,0] : [0,1,2,3,4,5,6,7];
  const xs = flipped ? [7,6,5,4,3,2,1,0] : [0,1,2,3,4,5,6,7];
  for (let r = 0; r < 8; r++) {
    const y = ys[r];
    for (let c = 0; c < 8; c++) {
      const x = xs[c];
      const terrain = state.terrain[y][x];
      const cell = document.createElement('button');
      cell.className = 'cell terrain-' + terrain + ((x + y) % 2 ? ' dark' : '');
      cell.setAttribute('type', 'button');
      cell.dataset.x = String(x);
      cell.dataset.y = String(y);
      cell.tabIndex = x === focusPos.x && y === focusPos.y ? 0 : -1;
      // Territory seam: light/sea cell touching a different terrain.
      const frontier = [[1,0],[-1,0],[0,1],[0,-1]].some(([dx, dy]) => {
        const nx = x + dx; const ny = y + dy;
        return nx >= 0 && nx < 8 && ny >= 0 && ny < 8 && state.terrain[ny][nx] !== terrain;
      });
      if (frontier && terrain !== 'normal') cell.classList.add('frontier');
      const piece = pieceAt(state, x, y);
      const target = targets.find((m) => m.toX === x && m.toY === y);
      if (target && settings.hints) cell.classList.add(target.captureId ? 'capture' : 'legal');
      const isTide = !!(state.pendingTide && state.pendingTide.x === x && state.pendingTide.y === y);
      const isThreat = !!(threat && threat.toX === x && threat.toY === y);
      if (isTide) cell.classList.add('tide-warn');
      if (isThreat) cell.classList.add('threat');
      if (piece && piece.id === selected) cell.classList.add('selected');
      if (piece && piece.id === commandPieceId) cell.classList.add('command-focus');
      if (previewCells.has(x + ',' + y)) cell.classList.add('skill-preview-range');
      if (mobileTargets.has(x + ',' + y)) cell.classList.add('mobile-skill-target');
      if (previewFocusCell === x + ',' + y) cell.classList.add('skill-preview-target');
      if (lastTo && lastTo.x === x && lastTo.y === y) cell.classList.add('last-to');
      if (showFx && lastFx && lastFx.x === x && lastFx.y === y) {
        cell.classList.add('fx-ring');
        cell.classList.add('fx-' + lastFx.kind);
        cell.classList.add('fx-side-' + lastFx.side);
        if (lastFx.skill) cell.classList.add('fx-skill-' + lastFx.side + '-' + lastFx.skill);
      }
      if (lastTo && lastTo.x === x && lastTo.y === y && lastFx) cell.classList.add('trail-' + lastFx.side);
      const fx = document.createElement('span');
      fx.className = 'terrain-fx ' + (terrain === 'sea' ? 'sea-fx' : terrain === 'light' ? 'light-fx' : 'stone-fx') +
        ' fx-v' + ((x * 3 + y * 5) % 4) + (frontier && terrain !== 'normal' ? ' frontier-fx' : '');
      fx.setAttribute('aria-hidden', 'true');
      for (const layerCls of ['fx-a', 'fx-b']) {
        const layer = document.createElement('i');
        layer.className = layerCls;
        fx.appendChild(layer);
      }
      cell.appendChild(fx);
      if (cell.style) cell.style.zIndex = String(r + 1);
      // Coordinates only on the displayed left file / bottom rank.
      if (c === 0) cell.classList.add('coord-left');
      if (r === 7) cell.classList.add('coord-bottom');
      if (c === 0) {
        const coord = document.createElement('span');
        coord.className = 'coord coord-rank';
        coord.setAttribute('aria-hidden', 'true');
        coord.textContent = String(8 - y);
        cell.appendChild(coord);
      }
      if (r === 7) {
        const coord = document.createElement('span');
        coord.className = 'coord coord-file';
        coord.setAttribute('aria-hidden', 'true');
        coord.textContent = 'abcdefgh'[x];
        cell.appendChild(coord);
      }
      const labelParts: string[] = [coordName(x, y), TERRAIN_LABEL[terrain]];
      if (piece) {
        const trapped = willBeTrapped(state, piece);
        const span = document.createElement('span');
        const animState = isOver() && effectiveWinner()
          ? (piece.side === effectiveWinner() ? 'anim-victory' : 'anim-down')
          : trapped ? 'anim-trapped'
          : showFx && fxPieceId === piece.id && fxState ? 'anim-' + fxState : 'anim-idle';
        const skillReady = skillReadyIds.has(piece.id);
        span.className = 'piece ' + piece.side + ' p-' + piece.type + ' ' + animState +
          (piece.side === 'tribunal' && piece.type === 'queen' ? ' irene' : '') +
          (trapped ? ' trapped' : '') +
          (skillReady ? ' skill-ready' : '') +
          ((piece.side === 'seaborn') !== flipped ? ' face-left' : ' face-right');
        span.setAttribute('aria-hidden', 'true');
        span.dataset.pieceId = piece.id;
        span.dataset.animState = animState;
        span.dataset.row = String(r);
        // Billboard occlusion: front display rows paint over back rows.
        if (span.style) span.style.zIndex = String(10 + r);
        if (span.style && typeof span.style.setProperty === 'function') {
          let h = 0; for (const ch of piece.id) h = (h * 31 + ch.charCodeAt(0)) % 260;
          span.style.setProperty('--phase', '-' + (h / 100) + 's');
        }
        const figWrap = document.createElement('span');
        figWrap.className = 'fig-wrap';
        figWrap.appendChild(buildUnitFigure(piece.side, piece.type, piece.trait,
          animState.replace('anim-', '')));
        span.appendChild(figWrap);
        if (skillReady) {
          const ring = document.createElement('span');
          ring.className = 'skill-ready-ring';
          ring.setAttribute('aria-hidden', 'true');
          span.appendChild(ring);
          const skillBadge = document.createElement('span');
          skillBadge.className = 'skill-ready-badge';
          skillBadge.setAttribute('aria-hidden', 'true');
          skillBadge.textContent = '技';
          span.appendChild(skillBadge);
        }
        const plate = document.createElement('span');
        plate.className = 'nameplate';
        plate.textContent = SYMBOLS[piece.side + '-' + piece.type];
        span.appendChild(plate);
        cell.appendChild(span);
        const badge = (cls: string, text: string): void => {
          const b = document.createElement('span');
          b.className = 'badge ' + cls;
          b.setAttribute('aria-hidden', 'true');
          b.textContent = text;
          cell.appendChild(b);
        };
        if (trapped) badge('badge-trapped', '困');
        if (piece.marked) badge('badge-marked', '標');
        if (piece.type === 'king' && piece.shield) badge('badge-shield', '盾');
        if (piece.cooldown > 0) badge('badge-cooldown', '冷' + piece.cooldown);
        cell.title = PIECE_NAMES[piece.side][piece.type] + '｜' + TRAIT_NAMES[piece.trait];
        labelParts.push(sideLabel(piece.side) + PIECE_NAMES[piece.side][piece.type], TRAIT_NAMES[piece.trait]);
        if (trapped) labelParts.push('受困中，本回合不能移動也不能放技能');
        if (piece.marked) labelParts.push('已被標記');
        if (piece.type === 'king' && piece.shield) labelParts.push('核心護盾尚存');
        if (piece.cooldown > 0) labelParts.push('技能冷卻還剩 ' + piece.cooldown + ' 回合');
        if (piece.id === selected) labelParts.push('已選取');
        else if (myTurn() && state.phase === 'move' && piece.side === mySide && !isTrapped(state, piece)) labelParts.push('可選取');
      } else {
        labelParts.push('空格');
      }
      if (target) {
        const victim = target.captureId ? getPiece(state, target.captureId) : null;
        labelParts.push(victim ? '可吃掉' + PIECE_NAMES[victim.side][victim.type] : '可移動到此');
      }
      if (isTide) labelParts.push('潮汐預告：領地將推進至此');
      if (isThreat) labelParts.push('警告：對手主要威脅落點');
      cell.setAttribute('aria-label', labelParts.join('，'));
      if (piece && piece.id === selected) cell.setAttribute('aria-pressed', 'true');
      cell.addEventListener('click', () => { focusPos = { x, y }; pendingFocus = true; onCell(x, y); });
      cell.addEventListener('mouseenter', () => hoverCellPreview(x, y));
      cell.addEventListener('mouseleave', () => leaveCellPreview(x, y));
      cell.addEventListener('focus', () => hoverCellPreview(x, y));
      cell.addEventListener('touchstart', () => { pvTouchAt = Date.now(); });
      cell.addEventListener('keydown', (e) => onCellKey(e, x, y));
      cellEls[y][x] = cell;
      boardEl.appendChild(cell);
    }
  }
  // Sequencer owns impact particles for event-stream steps; board keeps cell FX.
  if (showFx && lastFx && !seqConsumeBoardFxSuppress()) spawnBoardFx(lastFx.kind, lastFx.side, lastFx.skill, lastFx.x, lastFx.y);
  fxFresh = false;
  seqApplyMask(); // arriving piece stays hidden until its glide lands
  renderTrailLayer(); // Phase 4 軌跡常駐：翻轉/視角/設定變更即重繪座標
  renderSkills();
  renderCards();
  renderSelectedArt();
  renderCommandPanel();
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
  const declineBtn = el('draw-decline') as HTMLButtonElement | null;
  if (declineBtn) declineBtn.hidden = !(mode === 'online' && drawOfferBy && drawOfferBy !== myUserId);
  renderSettlement();
  renderThumbBar();
  renderMobileBattle();
  applyPreviewOverlay(activeTacticalPreview());
  renderPreviewPanel(activeTacticalPreview());
  renderOnlineLobby();
  renderOnlineMatchbar();
  renderSubtitle();
  logEl.textContent = message;
  if (pendingFocus) {
    pendingFocus = false;
    const cell = cellEls[focusPos.y] && cellEls[focusPos.y][focusPos.x];
    if (cell) cell.focus({ preventScroll: true });
  }
}

/** Arrow-key roving focus. Enter/Space keep native button activation (no double-fire). */
function onCellKey(e: KeyboardEvent, x: number, y: number): void {
  const raw: Record<string, [number, number]> = {
    ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
  };
  let nx = x;
  let ny = y;
  if (raw[e.key]) {
    const [dx, dy] = raw[e.key];
    nx = Math.max(0, Math.min(7, x + (flipped ? -dx : dx)));
    ny = Math.max(0, Math.min(7, y + (flipped ? -dy : dy)));
  } else if (e.key === 'Home') nx = flipped ? 7 : 0;
  else if (e.key === 'End') nx = flipped ? 0 : 7;
  else if (e.key === 'PageUp') ny = flipped ? 7 : 0;
  else if (e.key === 'PageDown') ny = flipped ? 0 : 7;
  else return;
  e.preventDefault();
  focusPos = { x: nx, y: ny };
  for (const row of cellEls) for (const cell of row) {
    if (cell) cell.tabIndex = cell === cellEls[ny][nx] ? 0 : -1;
  }
  const next = cellEls[ny][nx];
  if (next) next.focus({ preventScroll: true });
}

function emptyHint(parent: HTMLElement, text: string): void {
  const hint = document.createElement('div');
  hint.className = 'empty-hint';
  hint.textContent = text;
  parent.appendChild(hint);
}

function skillIconSvg(side: Side, type: string): string {
  const c = side === 'tribunal' ? '#F2C14E' : '#7FD8C9';
  const paths: Record<string, string> = {
    pawn: '<path d="M24 6 L40 24 L24 42 L8 24 Z"/><circle cx="24" cy="24" r="5"/>',
    knight: '<path d="M10 38 L34 10 M26 8 L38 10 L36 22 M12 30 L20 38"/>',
    bishop: '<path d="M24 6 V42 M12 18 H36 M24 6 L34 18 M24 6 L14 18"/>',
    rook: '<path d="M8 14 H40 M14 14 V38 M34 14 V38 M8 38 H40 M24 20 V32"/>',
    queen: side === 'tribunal' ? '<path d="M8 40 L34 8 M28 6 L40 8 L38 20 M10 28 L18 36 M34 34 h6 v6 h-6 z"/>' : '<circle cx="16" cy="30" r="7"/><circle cx="30" cy="22" r="9"/><circle cx="24" cy="36" r="5"/>',
    king: side === 'tribunal' ? '<circle cx="24" cy="24" r="13"/><circle cx="24" cy="24" r="6"/><path d="M24 4 V12 M24 36 V44 M4 24 H12 M36 24 H44"/>' : '<circle cx="24" cy="24" r="8"/><path d="M24 6 C34 14 34 34 24 42 C14 34 14 14 24 6 Z"/>',
  };
  return '<svg viewBox="0 0 48 48" aria-hidden="true" fill="none" stroke="' + c + '" stroke-width="2.4" stroke-linecap="square">' + (paths[type] || paths.pawn) + '</svg>';
}

function castWithCharge(kind: 'skill' | 'card', actorId: string | null, event: GameEvent, label: string): void {
  if (casting || pendingSubmit) return;
  if (typeof mobileResetAfterCast === 'function') mobileResetAfterCast();
  trailFadeOut(); // Phase 4 己方施放技能/判令卡，軌跡淡出
  const actor = actorId ? getPiece(state, actorId) : null;
  message = (kind === 'skill' ? '技能蓄力：' : '判令卡：') + label;
  if (actor) { fxPieceId = actor.id; fxState = 'skill'; commandPieceId = actor.id; }
  const doCast = (): void => {
    casting = false;
    previewSkill = null; previewCard = null; commandRenderKey = '';
    submit(event);
  };
  if (settings.anim && !settings.reduced && fxLevel() !== 'off') {
    casting = true;
    document.body.classList.add('casting');
    render();
    window.setTimeout(() => { document.body.classList.remove('casting'); doCast(); }, 240);
  } else doCast();
}

function renderCommandPanel(): void {
  const host = el('command-panel');
  if (!host) return;
  const piece = commandPieceId ? getPiece(state, commandPieceId) : null;
  const show = !!piece && piece.alive && !isOver() && (myTurn() || spectating);
  if (!show) {
    if (commandRenderKey !== 'hidden') { host.innerHTML = ''; host.hidden = true; commandRenderKey = 'hidden'; }
    return;
  }
  const def = SKILL_DEFS[piece.side][piece.type];
  const actions = myTurn() && state.phase === 'skill' && piece.side === mySide
    ? legalSkills(state).filter((a) => a.pieceId === piece.id) : [];
  const key = [piece.id, piece.x, piece.y, piece.cooldown, state.phase, state.turn, state.resources[piece.side],
    commandCollapsed, previewSkill ? previewSkill.pieceId + previewSkill.label : '', casting, spectating].join('|');
  if (key === commandRenderKey && host.children.length) return;
  commandRenderKey = key;
  host.hidden = false;
  host.innerHTML = '';
  const panel = document.createElement('div');
  panel.className = 'command-panel side-' + piece.side + (commandCollapsed ? ' collapsed' : '') + (casting ? ' charging' : '');
  panel.setAttribute('role', 'group');
  panel.setAttribute('aria-label', PIECE_NAMES[piece.side][piece.type] + '指揮面板');
  const scan = document.createElement('span'); scan.className = 'command-scan'; scan.setAttribute('aria-hidden', 'true');
  panel.appendChild(scan);
  const art = document.createElement('div'); art.className = 'command-art depth-scene';
  art.appendChild(artFigure(piece.side, piece.type, piece.trait, 'art-figure command-figure'));
  const fileCode = document.createElement('span'); fileCode.className = 'command-file-code';
  fileCode.textContent = 'FILE-' + piece.side.toUpperCase() + '-' + piece.type.toUpperCase() + ' // ' + coordName(piece.x, piece.y);
  art.appendChild(fileCode);
  panel.appendChild(art);
  const main = document.createElement('div'); main.className = 'command-main';
  const head = document.createElement('div'); head.className = 'command-head';
  const title = document.createElement('span'); title.className = 'command-title';
  title.textContent = PIECE_NAMES[piece.side][piece.type];
  const en = document.createElement('span'); en.className = 'command-en';
  en.textContent = (piece.side === 'tribunal' ? 'TRIBUNAL' : 'SEABORN') + ' // ' + piece.type.toUpperCase() + ' // ' + (state.phase === 'move' ? 'DEPLOY' : 'SKILL PHASE');
  head.appendChild(title); head.appendChild(en);
  const collapse = document.createElement('button'); collapse.className = 'command-collapse'; collapse.setAttribute('type', 'button');
  collapse.textContent = commandCollapsed ? '展開' : '收合';
  collapse.setAttribute('aria-label', commandCollapsed ? '展開指揮面板' : '收合指揮面板');
  collapse.addEventListener('click', () => { commandCollapsed = !commandCollapsed; commandRenderKey = ''; render(); });
  head.appendChild(collapse);
  main.appendChild(head);
  if (!commandCollapsed) {
    const trait = document.createElement('div'); trait.className = 'command-trait';
    trait.textContent = '特性｜' + TRAIT_NAMES[piece.trait] + (willBeTrapped(state, piece) ? '｜受困：本回合不能移動／技能' : '');
    main.appendChild(trait);
    const skillRow = document.createElement('div'); skillRow.className = 'command-skill';
    const maxCd = Math.max(1, def.cooldown - (piece.trait === 'swift' ? 1 : 0));
    const cdPct = piece.cooldown <= 0 ? 100 : Math.max(8, Math.round((1 - piece.cooldown / maxCd) * 100));
    const icon = document.createElement('span'); icon.className = 'skill-icon-ring';
    icon.innerHTML = skillIconSvg(piece.side, piece.type);
    if (icon.style && typeof icon.style.setProperty === 'function') icon.style.setProperty('--cd-pct', cdPct + '%');
    const cdText = document.createElement('i'); cdText.className = 'skill-cd-text';
    cdText.textContent = piece.cooldown > 0 ? String(piece.cooldown) : 'READY';
    icon.appendChild(cdText);
    skillRow.appendChild(icon);
    const skillInfo = document.createElement('div'); skillInfo.className = 'command-skill-info';
    const skillName = document.createElement('span'); skillName.className = 'command-skill-name';
    skillName.textContent = def.name;
    const pips = document.createElement('span'); pips.className = 'cost-pips';
    pips.setAttribute('aria-label', resourceLabel(piece.side) + '成本 ' + def.cost + '，現有 ' + state.resources[piece.side]);
    for (let i = 0; i < def.cost; i++) {
      const pip = document.createElement('i');
      pip.className = 'cost-pip' + (i < state.resources[piece.side] ? ' lit' : '');
      pips.appendChild(pip);
    }
    const costText = document.createElement('span'); costText.className = 'command-cost';
    costText.textContent = resourceLabel(piece.side) + ' ' + def.cost + ' · 冷卻 ' + maxCd + (piece.cooldown > 0 ? '（剩 ' + piece.cooldown + '）' : ' · 就緒');
    const desc = document.createElement('span'); desc.className = 'command-skill-desc';
    desc.textContent = def.desc;
    skillInfo.appendChild(skillName); skillInfo.appendChild(pips); skillInfo.appendChild(costText); skillInfo.appendChild(desc);
    skillRow.appendChild(skillInfo);
    main.appendChild(skillRow);
    if (state.phase === 'skill' && piece.side === mySide && myTurn() && !spectating) {
      const targets = document.createElement('div'); targets.className = 'command-targets';
      if (!actions.length) {
        const none = document.createElement('span'); none.className = 'command-none';
        none.textContent = piece.cooldown > 0 ? '技能冷卻中，可選其他友軍或待機。'
          : state.resources[piece.side] < def.cost ? resourceLabel(piece.side) + '不足，可待機結束回合。'
          : '此棋子目前無合法技能目標，可選其他友軍或待機。';
        targets.appendChild(none);
      }
      for (const action of actions) {
        const btn = document.createElement('button'); btn.className = 'command-target' +
          (previewSkill && previewSkill.label === action.label ? ' previewing' : '');
        btn.setAttribute('type', 'button');
        btn.textContent = (previewSkill && previewSkill.label === action.label ? '確認施放｜' : '預覽｜') + displayLabel(action.label);
        const pvSum = pvSkillSummary(action);
        if (pvSum) {
          const sum = document.createElement('span');
          sum.className = 'pv-inline';
          sum.textContent = pvSum;
          btn.appendChild(sum);
        }
        btn.setAttribute('aria-label', btn.textContent);
        const preview = (): void => {
          if (!previewSkill || previewSkill.label !== action.label) {
            previewSkill = action; previewCard = null; commandRenderKey = '';
            message = '技能預覽：' + displayLabel(action.label) + '。高亮格為可影響範圍，再按一次確認施放。';
            render();
          }
        };
        btn.addEventListener('mouseenter', preview);
        btn.addEventListener('focus', preview);
        btn.addEventListener('click', () => {
          if (!previewSkill || previewSkill.label !== action.label) { preview(); return; }
          castWithCharge('skill', action.pieceId, {
            kind: 'skill', pieceId: action.pieceId,
            targetPieceId: action.targetPieceId || undefined,
            targetX: action.targetX ?? undefined, targetY: action.targetY ?? undefined,
          }, displayLabel(action.label));
        });
        targets.appendChild(btn);
      }
      main.appendChild(targets);
      if (previewSkill) {
        const pv = activeTacticalPreview();
        if (pv && pv.kind === 'skill') {
          const detail = document.createElement('div');
          detail.className = 'pv-command-detail';
          detail.textContent = pv.chips.map((c) => c.text).join('｜');
          main.appendChild(detail);
        }
      }
    }
    const ops = document.createElement('div'); ops.className = 'command-ops';
    const mkOp = (enLabel: string, zh: string, fn: () => void, disabled = false): void => {
      const b = document.createElement('button'); b.className = 'command-op'; b.setAttribute('type', 'button');
      b.disabled = disabled;
      const e = document.createElement('span'); e.className = 'op-en'; e.textContent = enLabel;
      const z = document.createElement('span'); z.className = 'op-zh'; z.textContent = zh;
      b.appendChild(e); b.appendChild(z);
      b.addEventListener('click', fn);
      ops.appendChild(b);
    };
    mkOp('MOVE', state.phase === 'move' ? '移動' : '已移動', () => {
      commandCollapsed = true; commandRenderKey = '';
      message = '移動：點亮起的格子。指揮面板已收合，棋盤全開。';
      render();
    }, state.phase !== 'move' || piece.side !== mySide || spectating);
    mkOp('SKILL', state.phase === 'skill' ? '技能預覽' : '移動後技能', () => {
      message = state.phase === 'skill'
        ? '技能：先預覽範圍高亮，再確認施放。任一友軍皆可，點其他友軍切換面板。'
        : '技能在移動後開放：先移動任一棋子，再由任一友軍放一次「' + def.name + '」。';
      render();
    }, spectating);
    mkOp('STANDBY', state.phase === 'skill' && piece.side === mySide ? '待機結束' : '待機／取消', () => {
      previewSkill = null; previewCard = null; commandRenderKey = '';
      if (state.phase === 'skill' && myTurn() && !spectating) {
        message = '待機：不放技能，回合結束。';
        commandPieceId = null;
        submit({ kind: 'endTurn' });
      } else {
        selected = null; commandPieceId = null;
        message = '待機：已取消選取。';
        render();
      }
    }, spectating);
    main.appendChild(ops);
  }
  panel.appendChild(main);
  host.appendChild(panel);
}

function renderSkills(): void {
  skillsEl.innerHTML = '';
  skillsEl.className = settings.anim ? 'anim' : '';
  if (spectating) { emptyHint(skillsEl, '觀戰中（唯讀）：技能由對局雙方施放。'); return; }
  if (!myTurn() || state.phase !== 'skill') {
    emptyHint(skillsEl, isOver()
      ? '對局已結束。按「重開」再來一局，或載入回放覆盤。'
      : myTurn()
        ? '技能：先移動一顆棋子，移動後任一友軍可放一次技能（成本＋冷卻見卡片）。'
        : mode === 'online' ? '技能：等待對手行動中…' : '技能：海嗣行動中，稍候。');
    return;
  }
  const head = document.createElement('div');
  head.className = 'skills-head';
  const headTitle = document.createElement('span');
  headTitle.textContent = '技能階段';
  head.appendChild(headTitle);
  const headNote = document.createElement('span');
  headNote.className = 'head-note';
  headNote.textContent = '任一友軍放一次 · 現有' + resourceLabel(mySide) + ' ' + state.resources[mySide];
  head.appendChild(headNote);
  skillsEl.appendChild(head);
  const skills: SkillAction[] = legalSkills(state); // grouped + scrollable, never truncated
  if (!skills.length) {
    emptyHint(skillsEl, '目前沒有可用技能（' + resourceLabel(mySide) + '不足、全體冷卻中或受困）。可以直接結束回合。');
  }
  let lastPieceId = '';
  let skillIdx = 0;
  for (const skill of skills) {
    const hotkey = skillIdx < 4 ? skillIdx + 1 : 0;
    skillIdx++;
    const piece = getPiece(state, skill.pieceId);
    if (skill.pieceId !== lastPieceId) {
      lastPieceId = skill.pieceId;
      const title = document.createElement('div');
      title.className = 'skill-group-title';
      title.textContent = (piece ? PIECE_NAMES[piece.side][piece.type] + ' ' + coordName(piece.x, piece.y) : skill.pieceId) +
        '「' + skill.skillName + '」';
      skillsEl.appendChild(title);
    }
    const btn = document.createElement('button');
    btn.className = 'skill-card';
    btn.setAttribute('type', 'button');
    const name = document.createElement('span');
    name.className = 'skill-name';
    name.textContent = displayLabel(skill.label);
    btn.appendChild(name);
    if (hotkey) {
      const chip = document.createElement('span');
      chip.className = 'hotkey-chip';
      chip.textContent = String(hotkey);
      chip.setAttribute('aria-hidden', 'true');
      btn.appendChild(chip);
      btn.dataset.hotkey = String(hotkey);
    }
    const meta = document.createElement('span');
    meta.className = 'skill-meta';
    meta.textContent = '成本 ' + resourceLabel(mySide) + ' ' + skill.cost + ' · 冷卻 ' + skill.cooldown + ' 回合';
    btn.appendChild(meta);
    if (piece) {
      const desc = document.createElement('span');
      desc.className = 'skill-desc';
      desc.textContent = SKILL_DEFS[piece.side][piece.type].desc;
      btn.appendChild(desc);
    }
    const pvSum = pvSkillSummary(skill);
    if (pvSum) {
      const sum = document.createElement('span');
      sum.className = 'pv-inline';
      sum.textContent = '預覽：' + pvSum;
      btn.appendChild(sum);
    }
    btn.setAttribute('aria-label', displayLabel(skill.label) + '，' + meta.textContent);
    const previewThis = (): void => {
      if (!previewSkill || previewSkill.label !== skill.label) {
        previewSkill = skill; previewCard = null; commandPieceId = skill.pieceId; commandCollapsed = false; commandRenderKey = '';
        render();
      }
    };
    btn.addEventListener('mouseenter', previewThis);
    btn.addEventListener('focus', previewThis);
    btn.addEventListener('click', () => {
      // Touch has no hover: first tap previews, second tap casts.
      if (pvIsTouchClick() && (!previewSkill || previewSkill.label !== skill.label)) {
        previewThis();
        message = '技能預覽：' + displayLabel(skill.label) + '。再點一次確認施放。';
        render();
        return;
      }
      pendingFocus = true;
      castWithCharge('skill', skill.pieceId, {
        kind: 'skill', pieceId: skill.pieceId,
        targetPieceId: skill.targetPieceId || undefined,
        targetX: skill.targetX ?? undefined, targetY: skill.targetY ?? undefined,
      }, displayLabel(skill.label));
    });
    skillsEl.appendChild(btn);
  }
  const end = document.createElement('button');
  end.className = 'btn-primary';
  end.setAttribute('type', 'button');
  end.textContent = '結束回合（不放技能）';
  end.addEventListener('click', () => {
    pendingFocus = true;
    message = '回合結束。';
    submit({ kind: 'endTurn' });
  });
  skillsEl.appendChild(end);
}

function renderCards(): void {
  const cardsEl = el('cards');
  if (!cardsEl) return;
  cardsEl.innerHTML = '';
  cardsEl.className = settings.anim ? 'anim' : '';
  if (!state.cardsEnabled) return;
  if (!myTurn() || state.phase !== 'skill' || spectating) {
    emptyHint(cardsEl, '判令卡：移動後進入技能階段，可三選一打出一張（成本 ' + resourceLabel(mySide) + ' ' + CARD_COST + '）。');
    return;
  }
  const head = document.createElement('div');
  head.className = 'cards-head';
  const headTitle = document.createElement('span');
  headTitle.textContent = '判令卡 · 三選一';
  head.appendChild(headTitle);
  const headNote = document.createElement('span');
  headNote.className = 'head-note';
  headNote.textContent = '成本 ' + resourceLabel(mySide) + ' ' + CARD_COST + ' · 打出後結束本回合 · 現有 ' + state.resources[mySide] + ' · 無合法目標的卡不列出';
  head.appendChild(headNote);
  cardsEl.appendChild(head);
  const seen = new Set<string>();
  const cards: CardAction[] = [];
  for (const card of legalCards(state)) {
    const key = card.cardId + '|' + card.label;
    if (seen.has(key)) continue;
    seen.add(key);
    cards.push(card); // grouped + scrollable, never truncated
  }
  if (!cards.length) {
    emptyHint(cardsEl, '目前無可打出的判令卡（' + resourceLabel(mySide) + '不足或沒有合法目標）。可改放技能或結束回合。');
    return;
  }
  let lastCardId = '';
  let cardIdx = legalSkills(state).length;
  for (const card of cards) {
    const hotkey = cardIdx < 4 ? cardIdx + 1 : 0;
    cardIdx++;
    if (card.cardId !== lastCardId) {
      lastCardId = card.cardId;
      const def = CARD_DEFS.find((d) => d.id === card.cardId);
      const group = document.createElement('div');
      group.className = 'card-group';
      const name = document.createElement('span');
      name.className = 'card-name';
      name.textContent = card.cardName;
      group.appendChild(name);
      if (def) {
        const desc = document.createElement('span');
        desc.className = 'card-desc';
        desc.textContent = def.desc + '（成本 ' + resourceLabel(mySide) + ' ' + CARD_COST + '）';
        group.appendChild(desc);
      }
      cardsEl.appendChild(group);
    }
    const btn = document.createElement('button');
    btn.className = 'card-target';
    btn.setAttribute('type', 'button');
    const short = card.label.startsWith(card.cardName + '：')
      ? card.label.slice(card.cardName.length + 1) : card.label;
    btn.textContent = displayLabel(short);
    if (hotkey) {
      const chip = document.createElement('span');
      chip.className = 'hotkey-chip';
      chip.textContent = String(hotkey);
      chip.setAttribute('aria-hidden', 'true');
      btn.appendChild(chip);
      btn.dataset.hotkey = String(hotkey);
    }
    const pvSum = pvCardSummary(card);
    if (pvSum) {
      const sum = document.createElement('span');
      sum.className = 'pv-inline';
      sum.textContent = '預覽：' + pvSum;
      btn.appendChild(sum);
    }
    btn.setAttribute('aria-label', '打出判令卡 ' + displayLabel(card.label));
    const previewThisCard = (): void => {
      if (!previewCard || previewCard.label !== card.label) {
        previewCard = card; previewSkill = null; commandRenderKey = '';
        render();
      }
    };
    btn.addEventListener('mouseenter', previewThisCard);
    btn.addEventListener('focus', previewThisCard);
    btn.addEventListener('click', () => {
      if (pvIsTouchClick() && (!previewCard || previewCard.label !== card.label)) {
        previewThisCard();
        message = '判令卡預覽：' + displayLabel(card.label) + '。再點一次確認打出。';
        render();
        return;
      }
      pendingFocus = true;
      say('card');
      castWithCharge('card', commandPieceId, {
        kind: 'card', cardId: card.cardId,
        targetPieceId: card.targetPieceId || undefined,
        targetX: card.targetX ?? undefined, targetY: card.targetY ?? undefined,
      }, displayLabel(card.label));
    });
    cardsEl.appendChild(btn);
  }
}
