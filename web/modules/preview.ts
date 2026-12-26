// web/modules/preview.ts — concatenation unit of the web bundle (see scripts/build-web.mjs).
// Modules share one scope in bundle order; this file is not loaded directly
// (ES modules would fail under file:// CORS), bundle.js is the artifact.
// 階段 D 零猜測戰術預覽 DOM 層：懸停/聚焦/觸控點選落點與技能目標時，
// 以 src/preview.ts 的純函數試算（不改真狀態）即時畫出幽靈棋子+箭頭、
// 受困/免疫浮標、反吃威脅標記與預覽面板。懸停只裝飾既有棋格、不重建
// 棋盤，並以快取+節流控制成本；觸控裝置改為點選預覽→確認才執行。
let hoverPreview: TacticalPreview | null = null;
let hoverPreviewKey = '';
let pendingMoveCell: { x: number; y: number } | null = null;
let pvConfirmBypass = false; // confirm button/Enter executes without re-arming
let pvTouchAt = 0;
let pvLastComputeAt = 0;
let pvHoverTimer: unknown = null;
const pvCache = new Map<string, TacticalPreview | null>();
let pvCacheStateKey = '';

function pvStateKey(): string {
  return [state.turnIndex, state.round, state.phase, state.turn, state.log.length,
    state.resources.tribunal, state.resources.seaborn, selected || '', mySide, mode].join('|');
}
function pvCached(key: string, build: () => TacticalPreview | null): TacticalPreview | null {
  const sk = pvStateKey();
  if (sk !== pvCacheStateKey) { pvCache.clear(); pvCacheStateKey = sk; }
  if (!pvCache.has(key)) pvCache.set(key, build());
  return pvCache.get(key) || null;
}
/** Skill/card panel integration: one-line preview summary per action. */
function pvSkillSummary(action: SkillAction): string {
  const pv = pvCached('skill|' + action.pieceId + '|' + action.label,
    () => buildSkillPreview(state, action));
  return pv ? pv.summary : '';
}
function pvCardSummary(action: CardAction): string {
  const pv = pvCached('card|' + action.cardId + '|' + action.label,
    () => buildCardPreview(state, action));
  return pv ? pv.summary : '';
}
function pvMoveSummary(moves: Move[]): string {
  if (!moves.length) return '';
  const pv = pvCached('move|' + moves[0].pieceId + '|' + moves[0].toX + ',' + moves[0].toY
    + '|' + moves.map((m) => String(m.promoteTo) + ':' + String(m.extraToX)).join(','),
  () => buildMovePreview(state, moves));
  return pv ? pv.summary : '';
}

/** The preview currently shown: board hover wins, then skill/card preview. */
function activeTacticalPreview(): TacticalPreview | null {
  // A hover trial is only valid for the exact state it was computed in;
  // any state change (move/skill/adopt) invalidates it automatically.
  if (hoverPreview && hoverPreviewKey.endsWith('|' + pvStateKey())) return hoverPreview;
  if (previewSkill && myTurn() && state.phase === 'skill') {
    return pvCached('skill|' + previewSkill.pieceId + '|' + previewSkill.label,
      () => buildSkillPreview(state, previewSkill as SkillAction));
  }
  if (previewCard && myTurn() && state.phase === 'skill') {
    return pvCached('card|' + previewCard.cardId + '|' + previewCard.label,
      () => buildCardPreview(state, previewCard as CardAction));
  }
  return null;
}

function clearHoverPreview(): void {
  hoverPreview = null;
  hoverPreviewKey = '';
  pendingMoveCell = null;
  if (pvHoverTimer) { clearTimeout(pvHoverTimer as never); pvHoverTimer = null; }
}

/**
 * Hover/focus a board cell: if it is a legal destination for the selected
 * piece, trial-preview it. Throttled (30ms trailing) and cached per state,
 * so sweeping across cells never runs the engine trial per mousemove.
 */
/** Skill/card action whose target square is (x,y), preferring the command piece. */
function pvSkillCellHit(x: number, y: number): { skill: SkillAction | null; card: CardAction | null } {
  const cellOf = (targetPieceId: string | null, tx: number | null, ty: number | null): boolean => {
    if (tx !== null && ty !== null) return tx === x && ty === y;
    const tp = targetPieceId ? getPiece(state, targetPieceId) : null;
    return !!tp && tp.x === x && tp.y === y;
  };
  const skills = legalSkills(state).filter((a) => cellOf(a.targetPieceId, a.targetX, a.targetY));
  const skill = skills.find((a) => a.pieceId === commandPieceId) || skills[0] || null;
  if (skill) return { skill, card: null };
  const card = legalCards(state).find((a) => cellOf(a.targetPieceId, a.targetX, a.targetY)) || null;
  return { skill: null, card };
}
function hoverCellPreview(x: number, y: number): void {
  if (spectating || pendingSubmit || !myTurn()) return;
  if (state.phase === 'skill') {
    // Hovering a skill/card target square on the board previews that action.
    const hit = pvSkillCellHit(x, y);
    const active = typeof document !== 'undefined' ? document.activeElement as HTMLElement | null : null;
    const keyboardDriven = !!(active && active.dataset && active.dataset.x !== undefined);
    if (keyboardDriven) { focusPos = { x, y }; pendingFocus = true; }
    if (hit.skill && (!previewSkill || previewSkill.label !== hit.skill.label)) {
      previewSkill = hit.skill; previewCard = null;
      commandPieceId = hit.skill.pieceId; commandCollapsed = false; commandRenderKey = '';
      render();
    } else if (hit.card && (!previewCard || previewCard.label !== hit.card.label)) {
      previewCard = hit.card; previewSkill = null; commandRenderKey = '';
      render();
    }
    return;
  }
  if (!selected || state.phase !== 'move') return;
  const key = selected + '>' + x + ',' + y + '|' + pvStateKey();
  if (key === hoverPreviewKey) return;
  const moves = legalMoves(state).filter((m) => m.pieceId === selected && m.toX === x && m.toY === y);
  if (!moves.length) { if (hoverPreview && !pendingMoveCell) { clearHoverPreview(); refreshPreviewUi(); } return; }
  const compute = (): void => {
    pvLastComputeAt = Date.now();
    hoverPreviewKey = key;
    hoverPreview = pvCached('move|' + selected + '|' + x + ',' + y,
      () => buildMovePreview(state, moves));
    refreshPreviewUi();
  };
  const wait = 30 - (Date.now() - pvLastComputeAt);
  if (wait > 0 && typeof window.setTimeout === 'function') {
    if (pvHoverTimer) clearTimeout(pvHoverTimer as never);
    pvHoverTimer = window.setTimeout(compute, wait);
  } else compute();
}
function leaveCellPreview(x: number, y: number): void {
  if (pendingMoveCell) return; // touch preview stays until confirm/cancel
  if (hoverPreview && hoverPreview.focusCell
    && hoverPreview.focusCell.x === x && hoverPreview.focusCell.y === y) {
    clearHoverPreview();
    refreshPreviewUi();
  }
}
/** Touch tap on a destination: preview first, confirm executes (mobile zero-guess). */
function pvIsTouchClick(): boolean { return Date.now() - pvTouchAt < 700; }
function armPendingMove(x: number, y: number): void {
  trailFadeOut(); // Phase 4 己方落子預覽即淡出對手軌跡
  pendingMoveCell = { x, y };
  hoverPreviewKey = '';
  hoverPreview = null;
  hoverCellPreview(x, y);
  pendingMoveCell = { x, y }; // hoverCellPreview may clear on illegal; re-arm
  message = '移動預覽：確認落點後果後，再點一次該格或按「確認移動」。';
  render();
}
function confirmPendingMove(): void {
  if (!pendingMoveCell) return;
  const { x, y } = pendingMoveCell;
  pendingMoveCell = null;
  pvTouchAt = 0;
  pvConfirmBypass = true;
  focusPos = { x, y };
  pendingFocus = true;
  onCell(x, y);
}
function cancelPendingMove(): void {
  clearHoverPreview();
  message = '已取消移動預覽，仍可改選其他落點。';
  render();
}

/** Re-decorate board + panel without rebuilding the board (hover path). */
function refreshPreviewUi(): void {
  applyPreviewOverlay(activeTacticalPreview());
  renderPreviewPanel(activeTacticalPreview());
}

function pvBadge(cell: HTMLElement, cls: string, text: string, title: string): void {
  const b = document.createElement('span');
  b.className = 'pv-badge ' + cls;
  b.setAttribute('aria-hidden', 'true');
  b.textContent = text;
  if (title) b.title = title;
  cell.appendChild(b);
}

/**
 * Paint a preview onto the existing cells: range, ghost pieces with
 * direction arrows, trap/negation/rescue floaters, terrain-change marks
 * and recapture-threat markers with their attacker source in the title
 * and aria-label. Idempotent: previous pv-* decoration is removed first.
 */
function applyPreviewOverlay(pv: TacticalPreview | null): void {
  for (const row of cellEls) {
    for (const cell of row) {
      if (!cell) continue;
      cell.classList.remove('pv-range', 'pv-focus', 'pv-threat-cell', 'pv-origin', 'pv-terrain-cell');
      const stale = Array.from(cell.children).filter((c) => (c.className || '').split(/\s+/)
        .some((k) => k.startsWith('pv-')));
      for (const node of stale) node.remove();
      if (cell.dataset.pvAria) {
        cell.setAttribute('aria-label', cell.dataset.pvAria);
        delete cell.dataset.pvAria;
      }
    }
  }
  if (!pv) return;
  const cellAt = (x: number, y: number): HTMLElement | null =>
    (cellEls[y] && cellEls[y][x]) || null;
  const annotate = (cell: HTMLElement, text: string): void => {
    if (!cell.dataset.pvAria) cell.dataset.pvAria = cell.getAttribute('aria-label') || '';
    cell.setAttribute('aria-label', (cell.dataset.pvAria || '') + '。預覽：' + text);
  };
  for (const c of pv.rangeCells) cellAt(c.x, c.y)?.classList.add('pv-range');
  for (const c of pv.terrainChanges) {
    const cell = cellAt(c.x, c.y);
    if (!cell) continue;
    cell.classList.add('pv-terrain-cell');
    pvBadge(cell, 'pv-badge-terrain',
      c.to === 'light' ? '燈' : c.to === 'sea' ? '海' : '石',
      '領地變化：' + coordName(c.x, c.y));
    annotate(cell, '領地將變為' + (c.to === 'light' ? '燈光' : c.to === 'sea' ? '海水' : '石板'));
  }
  for (const g of pv.ghosts) {
    const origin = cellAt(g.fromX, g.fromY);
    if (origin && (g.fromX !== g.toX || g.fromY !== g.toY)) origin.classList.add('pv-origin');
    const cell = cellAt(g.toX, g.toY);
    if (!cell) continue;
    cell.classList.add('pv-focus');
    const ghost = document.createElement('span');
    ghost.className = 'pv-ghost ' + g.side + ' pv-ghost-' + g.kind;
    ghost.setAttribute('aria-hidden', 'true');
    ghost.dataset.pieceId = g.pieceId;
    ghost.appendChild(buildUnitFigure(g.side, g.type, g.trait, 'idle'));
    const plate = document.createElement('span');
    plate.className = 'pv-ghost-plate';
    plate.textContent = SYMBOLS[g.side + '-' + g.type];
    ghost.appendChild(plate);
    cell.appendChild(ghost);
    if (g.fromX !== g.toX || g.fromY !== g.toY) {
      const arrow = document.createElement('span');
      arrow.className = 'pv-arrow ' + g.side;
      arrow.setAttribute('aria-hidden', 'true');
      // Direction in displayed coordinates (flip-aware), CSS rotates the shaft.
      const dx = (g.toX - g.fromX) * (flipped ? -1 : 1);
      const dy = (g.toY - g.fromY) * (flipped ? -1 : 1);
      const angle = Math.round(Math.atan2(dy, dx) * 180 / Math.PI);
      if (arrow.style && typeof arrow.style.setProperty === 'function') {
        arrow.style.setProperty('--pv-angle', angle + 'deg');
      }
      arrow.dataset.angle = String(angle);
      cell.appendChild(arrow);
    }
    annotate(cell, g.label);
  }
  for (const t of pv.traps) {
    const cell = cellAt(t.x, t.y);
    if (!cell) continue;
    if (t.outcome === 'trapped' || t.outcome === 'already') {
      pvBadge(cell, 'pv-badge-trap', '困', t.name + ' 受困：' + t.reason);
      annotate(cell, t.name + '將受困（' + t.reason + '）');
    } else if (t.outcome === 'negated') {
      pvBadge(cell, 'pv-badge-negated', '免', t.name + ' 免疫抵消：' + t.reason);
      annotate(cell, t.name + '不受困，' + t.reason);
    } else {
      pvBadge(cell, 'pv-badge-rescue', '救', t.name + ' 解除受困');
      annotate(cell, t.name + '解除受困');
    }
  }
  for (const t of pv.threats) {
    const cell = cellAt(t.x, t.y);
    if (!cell) continue;
    cell.classList.add('pv-threat-cell');
    pvBadge(cell, 'pv-badge-threat', '!',
      '反吃威脅：' + t.attackerName + ' ' + coordName(t.fromX, t.fromY)
      + ' 下回合可' + (t.shieldBreak ? '破盾' : '吃掉') + t.victimName);
    annotate(cell, '反吃威脅，' + t.attackerName + ' ' + coordName(t.fromX, t.fromY)
      + ' 下回合可' + (t.shieldBreak ? '破盾' : '吃掉') + t.victimName);
  }
  if (pv.focusCell) cellAt(pv.focusCell.x, pv.focusCell.y)?.classList.add('pv-focus');
}

/** Preview strip above the board: title, consequence chips, assumptions. */
function renderPreviewPanel(pv: TacticalPreview | null): void {
  const host = el('tactical-preview');
  if (!host) return;
  host.innerHTML = '';
  host.className = pv ? 'pv-panel active pv-' + pv.kind : 'pv-panel idle';
  host.dataset.pvKind = pv ? pv.kind : 'idle';
  const head = document.createElement('div');
  head.className = 'pv-head';
  const tag = document.createElement('span');
  tag.className = 'pv-tag';
  tag.textContent = 'TACTICAL PREVIEW // 戰術預覽';
  head.appendChild(tag);
  const title = document.createElement('span');
  title.className = 'pv-title';
  title.textContent = pv ? pv.title
    : '懸停或點選落點／技能目標，先看後果再下令（受困・免疫・最終落點・反吃威脅）';
  head.appendChild(title);
  host.appendChild(head);
  if (!pv) return;
  const chips = document.createElement('div');
  chips.className = 'pv-chips';
  for (const chip of pv.chips) {
    const c = document.createElement('span');
    c.className = 'pv-chip ' + chip.cls;
    c.textContent = chip.text;
    chips.appendChild(c);
  }
  host.appendChild(chips);
  if (pendingMoveCell && pv.kind === 'move') {
    const ops = document.createElement('div');
    ops.className = 'pv-ops';
    const confirm = document.createElement('button');
    confirm.setAttribute('type', 'button');
    confirm.className = 'btn-primary pv-confirm';
    confirm.textContent = '確認移動至 ' + coordName(pendingMoveCell.x, pendingMoveCell.y);
    confirm.addEventListener('click', confirmPendingMove);
    const cancel = document.createElement('button');
    cancel.setAttribute('type', 'button');
    cancel.className = 'pv-cancel';
    cancel.textContent = '取消預覽';
    cancel.addEventListener('click', cancelPendingMove);
    ops.appendChild(confirm);
    ops.appendChild(cancel);
    host.appendChild(ops);
  }
  for (const line of pv.lines) {
    const note = document.createElement('div');
    note.className = 'pv-note';
    note.textContent = line;
    host.appendChild(note);
  }
}
