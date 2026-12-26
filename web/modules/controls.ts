// web/modules/controls.ts — concatenation unit of the web bundle (see scripts/build-web.mjs).
// Modules share one scope in bundle order; this file is not loaded directly
// (ES modules would fail under file:// CORS), bundle.js is the artifact.
// Phase 3 操作流加速：Pointer Events 拖曳落子、桌機快捷鍵、長按/Space 按住
// 演出 2x 快轉、無可用技能自動結束回合、手機直屏底部拇指操作列。
// 所有提交仍走 onCell/submit 既有路徑（幽靈預覽設定、連線狀態鎖定、
// 非己方回合禁止拖曳提交皆由 myTurn/phase 守門），不複製規則邏輯。

interface DragState {
  pointerId: number;
  pieceId: string;
  originX: number;
  originY: number;
  startClientX: number;
  startClientY: number;
  active: boolean; // passed the movement threshold: ghost is following
  ghost: HTMLElement | null;
  cellPx: number;
  overX: number;
  overY: number;
}
let ctlDrag: DragState | null = null;
let ctlSuppressClickUntil = 0;
let ctlHoldTimer: unknown = null;
let ctlHoldBoostOn = false;
let ctlSpaceBoostOn = false;
let ctlAutoEndTimer: unknown = null;

function ctlCellFromEvent(e: any): { x: number; y: number } | null {
  let node: any = e ? e.target : null;
  while (node) {
    if (node.dataset && node.dataset.x !== undefined && node.dataset.y !== undefined) {
      return { x: Number(node.dataset.x), y: Number(node.dataset.y) };
    }
    node = node.parentNode;
  }
  return null;
}
function ctlBoardRect(): { left: number; top: number; width: number; height: number } | null {
  const board = el('board') as any;
  if (!board || typeof board.getBoundingClientRect !== 'function') return null;
  const r = board.getBoundingClientRect();
  if (!r || !r.width || !r.height) return null;
  return r;
}
/**
 * Oblique-camera geometry, read from the same CSS variables that drive
 * #board.view-25 so hit-testing can never drift from the visuals.
 * Board transform: perspective(d) translate(shift) scale(s) rotateX(tilt)
 * rotateZ(roll), origin at the board centre. Returns null in 2D mode or
 * when layout/computed style is unavailable (headless stub), and callers
 * fall back to the linear rect mapping.
 */
interface BoardGeom {
  cx: number; cy: number; size: number; tilt: number; roll: number;
  scale: number; shiftX: number; shiftY: number; persp: number;
}
function ctlBoardGeometry(): BoardGeom | null {
  const board = el('board') as any;
  const wrap = el('board-wrap') as any;
  if (!board || !wrap || typeof getComputedStyle !== 'function') return null;
  if (!String(board.className || '').includes('view-25')) return null;
  const size = board.offsetWidth || board.clientWidth || 0;
  if (!size || typeof wrap.getBoundingClientRect !== 'function') return null;
  const wr = wrap.getBoundingClientRect();
  if (!wr || !wr.width) return null;
  const cs = getComputedStyle(board);
  const num = (name: string, fallback: number): number => {
    const v = parseFloat(cs.getPropertyValue(name));
    return Number.isFinite(v) ? v : fallback;
  };
  const tilt = num('--board-tilt', 48) * Math.PI / 180;
  if (!tilt) return null;
  return {
    // Untransformed board centre in client coordinates.
    cx: wr.left + (board.offsetLeft || 0) + size / 2,
    cy: wr.top + (board.offsetTop || 0) + size / 2,
    size, tilt,
    roll: num('--board-roll', -12) * Math.PI / 180,
    scale: num('--board-scale', 0.72),
    shiftX: num('--board-shift-x', -5.2) / 100 * size,
    shiftY: num('--board-shift-y', -6) / 100 * size,
    persp: num('--board-perspective', 820),
  };
}
/**
 * Forward projection: fractional display cell coords (col,row in 0..8)
 * -> client point + perspective magnification. Used for FX particles so
 * bursts land on the projected tile, not the layout tile.
 */
function ctlProjectBoardPoint(col: number, row: number, g: BoardGeom):
  { x: number; y: number; mag: number } {
  const cell = g.size / 8;
  const u = (col - 4) * cell; const v = (row - 4) * cell;
  const cr = Math.cos(g.roll); const sr = Math.sin(g.roll);
  const x1 = u * cr - v * sr; const y1 = u * sr + v * cr; // rotateZ(roll)
  const y2 = y1 * Math.cos(g.tilt); const z = y1 * Math.sin(g.tilt); // rotateX(tilt)
  const qx = g.cx + g.shiftX + g.scale * x1;
  const qy = g.cy + g.shiftY + g.scale * y2;
  const mag = g.persp / (g.persp - g.scale * z);
  return { x: g.cx + (qx - g.cx) * mag, y: g.cy + (qy - g.cy) * mag, mag };
}
/**
 * Exact inverse of ctlProjectBoardPoint: client point -> fractional
 * display cell coords, or null outside the board plane. Perspective
 * couples depth into the screen position, so solve for z first:
 * q = c + (p-c)*(1 - z/d) and z = scale*tan(tilt)*Y where Y is the
 * pre-perspective board-plane Y; both are linear, one scalar solve.
 */
function ctlInverseBoardPoint(clientX: number, clientY: number, g: BoardGeom):
  { col: number; row: number } | null {
  const ax = clientX - g.cx; const ay = clientY - g.cy;
  const tanT = Math.tan(g.tilt);
  // qy = cy + ay*(1-z/d); also qy = cy + shiftY + scale*Y, z = scale*tanT*Y
  // => Y = (ay - shiftY - ay*scale*tanT*Y/d) / scale
  const denom = g.scale + ay * g.scale * tanT / g.persp;
  if (!denom) return null;
  const Y = (ay - g.shiftY) / denom;
  const z = g.scale * tanT * Y;
  const qx = g.cx + ax * (1 - z / g.persp);
  const X = (qx - g.cx - g.shiftX) / g.scale;
  const y1 = Y / Math.cos(g.tilt);
  const cr = Math.cos(g.roll); const sr = Math.sin(g.roll);
  const u = X * cr + y1 * sr; const v = -X * sr + y1 * cr; // rotateZ(-roll)
  const cell = g.size / 8;
  const col = u / cell + 4; const row = v / cell + 4;
  if (col < 0 || col >= 8 || row < 0 || row >= 8) return null;
  return { col, row };
}
/** Pointer position -> board square (flip-aware; inverse oblique transform). */
function ctlCellFromPoint(clientX: number, clientY: number): { x: number; y: number } | null {
  const geom = ctlBoardGeometry();
  if (geom) {
    const hit = ctlInverseBoardPoint(clientX, clientY, geom);
    if (!hit) return null;
    const col = Math.floor(hit.col); const row = Math.floor(hit.row);
    return { x: flipped ? 7 - col : col, y: flipped ? 7 - row : row };
  }
  const r = ctlBoardRect();
  if (!r) return null;
  const col = Math.floor((clientX - r.left) / r.width * 8);
  const row = Math.floor((clientY - r.top) / r.height * 8);
  if (col < 0 || col > 7 || row < 0 || row > 7) return null;
  return { x: flipped ? 7 - col : col, y: flipped ? 7 - row : row };
}
function ctlDraggableAt(x: number, y: number): Piece | null {
  // 連線狀態鎖定：非己方回合/觀戰/同步中/技能階段一律不可拖曳提交。
  if (spectating || pendingSubmit || casting || !myTurn() || state.phase !== 'move') return null;
  const piece = pieceAt(state, x, y);
  if (!piece || piece.side !== mySide || isTrapped(state, piece)) return null;
  return piece;
}
function ctlLegalDrop(x: number, y: number): boolean {
  if (!selected) return false;
  return legalMoves(state).some((m) => m.pieceId === selected && m.toX === x && m.toY === y);
}
function ctlClearDragOver(): void {
  for (const row of cellEls) for (const cell of row) {
    if (cell) cell.classList.remove('drag-over', 'drag-over-illegal');
  }
}
function ctlPlaceGhost(drag: DragState, clientX: number, clientY: number): void {
  if (!drag.ghost) return;
  // Ghost footprint matches the billboard piece: 122% x 144% of a cell,
  // feet near the pointer so the drop cell reads under the shadow.
  const w = drag.cellPx * 1.22;
  const h = drag.cellPx * 1.44;
  drag.ghost.style.transform = 'translate(' + Math.round(clientX - w / 2) + 'px,' +
    Math.round(clientY - h * 0.92) + 'px) scale(1.08)';
}
function ctlStartDragGhost(drag: DragState, clientX: number, clientY: number): void {
  const piece = getPiece(state, drag.pieceId);
  if (!piece) return;
  // Select through the normal click path so hints/command panel stay in sync.
  if (selected !== drag.pieceId) onCell(drag.originX, drag.originY);
  const rect = ctlBoardRect();
  const geom = ctlBoardGeometry();
  // Visual cell width under the oblique camera (layout cell x scale).
  drag.cellPx = geom ? geom.size / 8 * geom.scale : rect ? rect.width / 8 : 64;
  const ghost = document.createElement('div');
  ghost.className = 'drag-ghost piece ' + piece.side + ' p-' + piece.type +
    ((piece.side === 'seaborn') !== flipped ? ' face-left' : ' face-right');
  ghost.setAttribute('aria-hidden', 'true');
  ghost.dataset.pieceId = piece.id;
  ghost.style.width = Math.round(drag.cellPx * 1.22) + 'px';
  ghost.style.height = Math.round(drag.cellPx * 1.44) + 'px';
  ghost.style.zIndex = '80';
  const figWrap = document.createElement('span');
  figWrap.className = 'fig-wrap';
  figWrap.appendChild(buildUnitFigure(piece.side, piece.type, piece.trait, 'move'));
  ghost.appendChild(figWrap);
  const plate = document.createElement('span');
  plate.className = 'nameplate';
  plate.textContent = SYMBOLS[piece.side + '-' + piece.type];
  ghost.appendChild(plate);
  document.body.appendChild(ghost);
  drag.ghost = ghost;
  drag.active = true;
  ctlPlaceGhost(drag, clientX, clientY);
  const originCell = cellEls[drag.originY] && cellEls[drag.originY][drag.originX];
  if (originCell) {
    for (const node of Array.from(originCell.children)) {
      const span = node as HTMLElement;
      if (span.dataset && span.dataset.pieceId === drag.pieceId) span.classList.add('drag-source');
    }
  }
  playSound('select');
}
function ctlEndDragVisual(drag: DragState, bounce: boolean): void {
  ctlClearDragOver();
  const originCell = cellEls[drag.originY] && cellEls[drag.originY][drag.originX];
  const unhide = (): void => {
    if (!originCell) return;
    for (const node of Array.from(originCell.children)) {
      const span = node as HTMLElement;
      if (span.dataset && span.dataset.pieceId === drag.pieceId) span.classList.remove('drag-source');
    }
  };
  const ghost = drag.ghost;
  drag.ghost = null;
  if (!ghost) { unhide(); return; }
  if (!bounce || settings.reduced || !settings.anim) {
    ghost.remove();
    unhide();
    return;
  }
  // 拖出棋盤/非法格：平滑彈回原位再消失。
  const rect = ctlBoardRect();
  ghost.classList.add('drag-return');
  const col = flipped ? 7 - drag.originX : drag.originX;
  const row = flipped ? 7 - drag.originY : drag.originY;
  const geom = ctlBoardGeometry();
  if (geom) {
    const p = ctlProjectBoardPoint(col + 0.5, row + 1, geom);
    ctlPlaceGhost({ ...drag, ghost }, p.x, p.y);
  } else if (rect) {
    const cx = rect.left + (col + 0.5) * rect.width / 8;
    const cy = rect.top + (row + 0.5) * rect.height / 8;
    ctlPlaceGhost({ ...drag, ghost }, cx, cy + drag.cellPx * 0.28);
  }
  window.setTimeout(() => { ghost.remove(); unhide(); }, 190);
}

function ctlOnPointerDown(e: any): void {
  if (e.isPrimary === false) return;
  if (typeof e.button === 'number' && e.button !== 0) return;
  const cell = ctlCellFromEvent(e);
  if (!cell) return;
  const piece = ctlDraggableAt(cell.x, cell.y);
  if (!piece) return;
  ctlDrag = {
    pointerId: typeof e.pointerId === 'number' ? e.pointerId : 0,
    pieceId: piece.id, originX: cell.x, originY: cell.y,
    startClientX: e.clientX || 0, startClientY: e.clientY || 0,
    active: false, ghost: null, cellPx: 64, overX: -1, overY: -1,
  };
  const board = el('board') as any;
  if (board && typeof board.setPointerCapture === 'function' && typeof e.pointerId === 'number') {
    try { board.setPointerCapture(e.pointerId); } catch { /* capture is best-effort */ }
  }
}
function ctlOnPointerMove(e: any): void {
  const drag = ctlDrag;
  if (!drag || (typeof e.pointerId === 'number' && e.pointerId !== drag.pointerId)) return;
  const dx = (e.clientX || 0) - drag.startClientX;
  const dy = (e.clientY || 0) - drag.startClientY;
  if (!drag.active) {
    if (Math.hypot(dx, dy) < 8) return; // below threshold: still a click/tap
    ctlStartDragGhost(drag, e.clientX || 0, e.clientY || 0);
    if (!drag.active) return;
  }
  if (typeof e.preventDefault === 'function') e.preventDefault();
  ctlPlaceGhost(drag, e.clientX || 0, e.clientY || 0);
  const cell = ctlCellFromPoint(e.clientX || 0, e.clientY || 0);
  const nx = cell ? cell.x : -1;
  const ny = cell ? cell.y : -1;
  if (nx === drag.overX && ny === drag.overY) return;
  drag.overX = nx; drag.overY = ny;
  ctlClearDragOver();
  if (cell) {
    const cellEl = cellEls[cell.y] && cellEls[cell.y][cell.x];
    if (cellEl) cellEl.classList.add(ctlLegalDrop(cell.x, cell.y) ? 'drag-over' : 'drag-over-illegal');
    if (ctlLegalDrop(cell.x, cell.y)) hoverCellPreview(cell.x, cell.y); // 拖曳中即時零猜測預覽
  }
}
function ctlOnPointerUp(e: any): void {
  const drag = ctlDrag;
  if (!drag || (typeof e.pointerId === 'number' && e.pointerId !== drag.pointerId)) return;
  ctlDrag = null;
  if (!drag.active) return; // plain click/tap: native click path handles it
  // The browser fires a click after pointerup; swallow it so the drop is
  // submitted exactly once through onCell below.
  ctlSuppressClickUntil = Date.now() + 350;
  const cell = ctlCellFromPoint(e.clientX || 0, e.clientY || 0);
  if (cell && ctlLegalDrop(cell.x, cell.y)) {
    ctlEndDragVisual(drag, false);
    focusPos = { x: cell.x, y: cell.y };
    pendingFocus = true;
    onCell(cell.x, cell.y); // 依幽靈預覽設定：先預覽或直接落子
    return;
  }
  ctlEndDragVisual(drag, true);
  message = '拖曳取消：該格不能移動，棋子已彈回。仍可點選落點。';
  if (logEl) logEl.textContent = message;
}
function ctlOnPointerCancel(e: any): void {
  const drag = ctlDrag;
  if (!drag || (typeof e.pointerId === 'number' && e.pointerId !== drag.pointerId)) return;
  ctlDrag = null;
  if (drag.active) {
    ctlSuppressClickUntil = Date.now() + 350;
    ctlEndDragVisual(drag, true);
  }
}

function ctlCancelSelection(): boolean {
  const had = !!(selected || pendingMoveCell || previewSkill || previewCard || commandPieceId);
  clearHoverPreview();
  previewSkill = null; previewCard = null; commandRenderKey = '';
  selected = null; commandPieceId = null;
  if (had) {
    message = '已取消選取／預覽。';
    render();
  }
  return had;
}

/** 1–4 預選：技能在前、判令卡在後，順序與面板列出一致。 */
function ctlPreselect(index: number): boolean {
  if (spectating || pendingSubmit || casting || !myTurn() || state.phase !== 'skill') return false;
  trailFadeOut(); // Phase 4 快捷鍵/拇指列預選技能即淡出對手軌跡
  const skills = legalSkills(state);
  if (index < skills.length) {
    const action = skills[index];
    previewSkill = action; previewCard = null;
    commandPieceId = action.pieceId; commandCollapsed = false; commandRenderKey = '';
    message = '技能預覽（' + (index + 1) + '）：' + displayLabel(action.label) + '。再點一次目標或按確認施放。';
    render();
    return true;
  }
  const seen = new Set<string>();
  const cards: CardAction[] = [];
  for (const card of legalCards(state)) {
    const key = card.cardId + '|' + card.label;
    if (seen.has(key)) continue;
    seen.add(key);
    cards.push(card);
  }
  const card = cards[index - skills.length];
  if (!card) return false;
  previewCard = card; previewSkill = null; commandRenderKey = '';
  message = '判令卡預覽（' + (index + 1) + '）：' + displayLabel(card.label) + '。再點一次目標確認打出。';
  render();
  return true;
}

function ctlSeqBusy(): boolean { return seqPlaying || seqQueue.length > 0; }
function ctlHoldBoost(on: boolean): void {
  ctlHoldBoostOn = on;
  seqSetHoldBoost(on || ctlSpaceBoostOn);
}
function ctlClearHoldTimer(): void {
  if (ctlHoldTimer) { clearTimeout(ctlHoldTimer as never); ctlHoldTimer = null; }
}

function ctlIsTypingTarget(e: any): boolean {
  const t = e ? e.target : null;
  if (!t) return false;
  const tag = String(t.tagName || '').toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || !!t.isContentEditable;
}
function ctlOnKeyDown(e: any): void {
  if (currentView !== 'game' || ctlIsTypingTarget(e)) return;
  const key = String(e.key || '');
  if (key === 'Escape') {
    if (ctlCancelSelection() && typeof e.preventDefault === 'function') e.preventDefault();
    return;
  }
  if (e.altKey || e.metaKey) return;
  if (key === ' ' || key === 'Spacebar') {
    if (e.repeat) return; // 按住不放：第一次 keydown 已處理（結束/確認/快轉）
    if (pendingMoveCell) {
      if (typeof e.preventDefault === 'function') e.preventDefault();
      confirmPendingMove();
    } else if (myTurn() && state.phase === 'skill' && !spectating && !pendingSubmit && !casting) {
      if (typeof e.preventDefault === 'function') e.preventDefault();
      message = '回合結束（Space）。';
      submit({ kind: 'endTurn' });
    } else if (ctlSeqBusy()) {
      if (typeof e.preventDefault === 'function') e.preventDefault();
      ctlSpaceBoostOn = true;
      seqSetHoldBoost(true);
    }
    // 否則不攔截：Space 保留原生按鈕啟動（無障礙）。
    return;
  }
  if (key === 'z' || key === 'Z') {
    if (spectating || replayData || mode === 'online') return;
    if (typeof e.preventDefault === 'function') e.preventDefault();
    const undoBtn = el('undo') as any;
    if (undoBtn && typeof undoBtn.dispatchEvent === 'function') undoBtn.dispatchEvent(new Event('click'));
    else if (undoBtn && typeof undoBtn.click === 'function') undoBtn.click();
    return;
  }
  if (e.ctrlKey) return;
  if (key === 'f' || key === 'F') {
    flipped = !flipped;
    message = flipped ? '棋盤已翻轉（海嗣視角）。' : '棋盤已翻正（審判庭視角）。';
    render();
    return;
  }
  if (key >= '1' && key <= '4') {
    if (ctlPreselect(Number(key) - 1) && typeof e.preventDefault === 'function') e.preventDefault();
  }
}
function ctlOnKeyUp(e: any): void {
  const key = String(e.key || '');
  if ((key === ' ' || key === 'Spacebar') && ctlSpaceBoostOn) {
    ctlSpaceBoostOn = false;
    seqSetHoldBoost(ctlHoldBoostOn);
  }
}

/**
 * 無可用技能自動結束回合（預設關）：進入技能階段且技能/判令卡皆無合法
 * 動作時，短暫停頓讓玩家看清移動結果後自動結束，省去每回合多點一次。
 */
function maybeAutoEndTurn(): void {
  if (settings.autoEndTurn !== true) return;
  if (spectating || pendingSubmit || casting || !myTurn() || state.phase !== 'skill') return;
  if (legalSkills(state).length || legalCards(state).length) return;
  const stamp = state.turnIndex + '|' + state.log.length;
  if (ctlAutoEndTimer) { clearTimeout(ctlAutoEndTimer as never); ctlAutoEndTimer = null; }
  ctlAutoEndTimer = window.setTimeout(() => {
    ctlAutoEndTimer = null;
    if (settings.autoEndTurn !== true || spectating || pendingSubmit || casting) return;
    if (!myTurn() || state.phase !== 'skill') return;
    if (state.turnIndex + '|' + state.log.length !== stamp) return; // 局面已變，不代打
    if (legalSkills(state).length || legalCards(state).length) return;
    message = '無可用技能，自動結束回合。';
    submit({ kind: 'endTurn' });
  }, 450);
}

/** 手機直屏底部拇指操作列：確認/結束/技能/判令卡，狀態隨 render 同步。 */
function renderThumbBar(): void {
  const bar = el('thumb-bar');
  if (!bar) return;
  const inSkill = myTurn() && state.phase === 'skill' && !spectating;
  const skillCount = inSkill ? legalSkills(state).length : 0;
  const cardCount = inSkill ? legalCards(state).length : 0;
  bar.dataset.state = pendingMoveCell ? 'confirm' : inSkill ? 'skill' : myTurn() ? 'move' : 'wait';
  const setBtn = (id: string, enabled: boolean, label?: string): void => {
    const btn = el(id) as HTMLButtonElement | null;
    if (!btn) return;
    btn.disabled = !enabled;
    if (label) btn.textContent = label;
  };
  setBtn('thumb-confirm', !!pendingMoveCell,
    pendingMoveCell ? '確認移動 ' + coordName(pendingMoveCell.x, pendingMoveCell.y) : '確認移動');
  setBtn('thumb-end', inSkill && !pendingSubmit && !casting, '結束回合');
  setBtn('thumb-skill', skillCount > 0, '技能' + (skillCount ? ' ×' + skillCount : ''));
  setBtn('thumb-card', cardCount > 0, '判令卡' + (cardCount ? ' ×' + cardCount : ''));
}
function ctlCyclePreselect(kind: 'skill' | 'card'): void {
  if (!myTurn() || state.phase !== 'skill' || spectating) return;
  const skills = legalSkills(state);
  if (kind === 'skill' && skills.length) {
    const cur = previewSkill ? skills.findIndex((s) => s.label === previewSkill!.label) : -1;
    ctlPreselect((cur + 1) % Math.min(4, skills.length));
    const host = el('skills') as any;
    if (host && typeof host.scrollIntoView === 'function') host.scrollIntoView({ block: 'nearest' });
  } else if (kind === 'card') {
    const seen = new Set<string>();
    let count = 0;
    for (const card of legalCards(state)) {
      const key = card.cardId + '|' + card.label;
      if (seen.has(key)) continue;
      seen.add(key);
      count++;
    }
    if (count) ctlPreselect(skills.length); // 第一張判令卡（1–4 序位之後）
    const host = el('cards') as any;
    if (host && typeof host.scrollIntoView === 'function') host.scrollIntoView({ block: 'nearest' });
  }
}

function wireControls(): void {
  const board = el('board');
  if (board && typeof board.addEventListener === 'function') {
    board.addEventListener('pointerdown', ctlOnPointerDown);
    board.addEventListener('pointermove', ctlOnPointerMove);
    board.addEventListener('pointerup', ctlOnPointerUp);
    board.addEventListener('pointercancel', ctlOnPointerCancel);
    board.addEventListener('click', (e: any) => {
      if (Date.now() < ctlSuppressClickUntil) {
        if (typeof e.preventDefault === 'function') e.preventDefault();
        if (typeof e.stopPropagation === 'function') e.stopPropagation();
      }
    }, true);
    board.addEventListener('contextmenu', (e: any) => {
      if (typeof e.preventDefault === 'function') e.preventDefault();
      ctlCancelSelection();
    });
  }
  const wrap = el('board-wrap');
  if (wrap && typeof wrap.addEventListener === 'function') {
    // 長按快轉：對手/AI 演出期間按住畫面 350ms 後 2x，鬆開恢復。
    // 拖曳候選（己方棋子）優先，不啟動快轉計時。
    wrap.addEventListener('pointerdown', (e: any) => {
      if (ctlDrag || !ctlSeqBusy()) return;
      let node: any = e.target;
      while (node) {
        if (node.id === 'seq-skip' || node.id === 'seq-speed') return;
        node = node.parentNode;
      }
      ctlClearHoldTimer();
      ctlHoldTimer = window.setTimeout(() => {
        ctlHoldTimer = null;
        if (ctlSeqBusy()) ctlHoldBoost(true);
      }, 350);
    });
    const releaseHold = (): void => {
      ctlClearHoldTimer();
      if (ctlHoldBoostOn) {
        ctlHoldBoost(false);
        ctlSuppressClickUntil = Date.now() + 350; // 長按鬆開不誤觸落子
      }
    };
    wrap.addEventListener('pointerup', releaseHold);
    wrap.addEventListener('pointercancel', releaseHold);
    wrap.addEventListener('pointerleave', releaseHold);
  }
  if (typeof document.addEventListener === 'function') {
    document.addEventListener('keydown', ctlOnKeyDown);
    document.addEventListener('keyup', ctlOnKeyUp);
  }
  el('thumb-confirm')?.addEventListener('click', () => confirmPendingMove());
  el('thumb-end')?.addEventListener('click', () => {
    if (myTurn() && state.phase === 'skill' && !spectating && !pendingSubmit && !casting) {
      message = '回合結束。';
      submit({ kind: 'endTurn' });
    }
  });
  el('thumb-skill')?.addEventListener('click', () => ctlCyclePreselect('skill'));
  el('thumb-card')?.addEventListener('click', () => ctlCyclePreselect('card'));
  // 開啟自動結束的當下若已在無技能的技能階段，立即生效。
  for (const id of ['set-auto-end', 'set-auto-end2']) {
    el(id)?.addEventListener('change', () => maybeAutoEndTurn());
  }
}
wireControls();
