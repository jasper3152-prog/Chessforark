// web/modules/sequencer.ts — concatenation unit of the web bundle (see scripts/build-web.mjs).
// Modules share one scope in bundle order; this file is not loaded directly
// (ES modules would fail under file:// CORS), bundle.js is the artifact.
// FX演出時間軸: canvas particles + screen FX.
// ---------- faction FX system: canvas particles + CSS signatures ----------
// Tribunal language: warm gold lantern light, white dust, straight sword
// lines, bell ripples. Seaborn language: deep-sea water, bubbles, tentacle
// afterimages, bioluminescent motes, vortex currents. Cyan stays selection,
// orange stays enemy hints (rationed colors are not reused as faction paint).
interface FxParticle {
  x: number; y: number; vx: number; vy: number; life: number; maxLife: number;
  size: number; color: string; shape: string; rot: number; vr: number; grav: number;
  delay: number; sway: number; stretch: number;
}
let fxParticles: FxParticle[] = [];
let fxRaf = 0;
let fxLastFrame = 0;
let fxDpr = 1;
// Quality-first caps (Doctor lifted the size restraint): high is deliberately
// lush, while frame-rate protection + low/off + reduced-motion still protect
// phones. Particles are layered in waves rather than one uniform burst.
const FX_CAP = { off: 0, low: 180, high: 560 } as Record<string, number>;
function fxLevel(): string {
  if (!settings.anim || settings.reduced) return 'off';
  return settings.fxLevel || 'high';
}
function fxPalette(side: string, kind: string): string[] {
  if (kind === 'shieldbreak' || kind === 'corehit') return ['#EAFBFC', '#AEE6F2', '#F5F5F2', '#FF7A1A'];
  if (side === 'seaborn') return ['#7FD4F2', '#9FD8DE', '#2E7F8F', '#BFF3F5', '#57B7C4'];
  return ['#F2C14E', '#FFE9A8', '#FFF6D8', '#F5F5F2', '#D9A83E'];
}
function fxShapeFor(side: string, kind: string, skill: string): string {
  if (kind === 'capture' || kind === 'shieldbreak' || kind === 'corehit') return 'shard';
  if (kind === 'trapped' || skill === 'queen' && side === 'seaborn') return 'bubble';
  if (skill === 'knight' || skill === 'queen' && side === 'tribunal') return 'spark';
  if (side === 'seaborn') return kind === 'move' ? 'bubble' : 'mote';
  return kind === 'move' ? 'dust' : 'spark';
}
function spawnBoardFx(kind: string, side: string, skill: string, cellX: number, cellY: number): void {
  const level = fxLevel();
  if (level === 'off') return;
  const canvas = el('fx-canvas') as HTMLCanvasElement | null;
  const board = el('board');
  if (!canvas || !board || typeof canvas.getContext !== 'function') return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const wrap = el('board-wrap');
  const w = (wrap as HTMLElement)?.clientWidth || 640;
  const h = (wrap as HTMLElement)?.clientHeight || 640;
  // Crisp on retina / large displays; cap DPR at 2 for phone frame budget.
  fxDpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
  const pixelW = Math.round(w * fxDpr);
  const pixelH = Math.round(h * fxDpr);
  if (canvas.width !== pixelW || canvas.height !== pixelH) {
    canvas.width = pixelW;
    canvas.height = pixelH;
    canvas.style.width = w + 'px';
    canvas.style.height = h + 'px';
  }
  const bw = (board as HTMLElement).clientWidth || w - 28;
  const bx = (board as HTMLElement).offsetLeft || 14;
  const by = (board as HTMLElement).offsetTop || 14;
  const dispX = flipped ? 7 - cellX : cellX;
  const dispY = flipped ? 7 - cellY : cellY;
  // Particles live on the wrap canvas: project the tile centre through
  // the oblique camera so bursts land on the visible tile.
  let cx = bx + (dispX + 0.5) * bw / 8;
  let cy = by + (dispY + 0.5) * bw / 8;
  const geom = typeof ctlBoardGeometry === 'function' ? ctlBoardGeometry() : null;
  if (geom && wrap) {
    const wr = (wrap as HTMLElement).getBoundingClientRect();
    const p = ctlProjectBoardPoint(dispX + 0.5, dispY + 0.5, geom);
    cx = p.x - wr.left;
    cy = p.y - wr.top - bw / 16; // burst at the figure's feet, not tile centre
  }
  const base = kind === 'capture' || kind === 'shieldbreak' || kind === 'corehit' ? 86
    : kind === 'skill' || kind === 'card' || kind === 'promotion' ? 78
    : kind === 'tide' || kind === 'trapped' ? 58 : 34;
  const count = Math.round(base * (level === 'low' ? 0.42 : 1));
  const colors = fxPalette(side, kind);
  const primaryShape = fxShapeFor(side, kind, skill);
  const secondaryShape = side === 'seaborn' ? 'foam' : 'ember';
  const tertiaryShape = side === 'seaborn' ? 'bubble' : 'dust';
  const pushParticle = (shape: string, delay: number, scale: number): void => {
    const ang = Math.random() * Math.PI * 2;
    const speed = (0.35 + Math.random() * (kind === 'move' ? 1.25 : 3.1)) * scale;
    fxParticles.push({
      x: cx + (Math.random() - 0.5) * bw / 9,
      y: cy + (Math.random() - 0.5) * bw / 11,
      vx: Math.cos(ang) * speed * (shape === 'spark' ? 1.45 : shape === 'trail' ? 1.2 : 1),
      vy: Math.sin(ang) * speed * 0.72 -
        (shape === 'bubble' || shape === 'foam' ? 1.35 : side === 'seaborn' ? 0.8 : 0.62),
      life: 0, maxLife: 42 + Math.random() * 42,
      size: (1.2 + Math.random() * 3.6) * (shape === 'ring' ? 2.2 : 1),
      color: colors[Math.floor(Math.random() * colors.length)],
      shape, rot: Math.random() * 6.28, vr: (Math.random() - 0.5) * 0.34,
      grav: shape === 'shard' ? 0.095 : shape === 'bubble' || shape === 'foam' ? -0.038 : 0.012,
      delay, sway: 0.4 + Math.random() * 1.4, stretch: 0.8 + Math.random() * 1.8,
    });
  };
  // Three waves: anticipation motes, impact burst, dissipation tail.
  for (let i = 0; i < count; i++) {
    const wave = i / Math.max(1, count);
    if (wave < 0.18) pushParticle(tertiaryShape, 0, 0.55);
    else if (wave < 0.72) pushParticle(primaryShape, 2 + Math.random() * 4, 1);
    else pushParticle(i % 3 === 0 ? 'trail' : secondaryShape, 7 + Math.random() * 10, 0.78);
  }
  // Expanding faction rings: lantern halo / bell ripple vs water ring.
  const rings = level === 'low' ? 1 : 3;
  for (let i = 0; i < rings; i++) pushParticle('ring', i * 6, 0.18 + i * 0.08);
  if (kind === 'capture' || kind === 'corehit' || kind === 'shieldbreak') {
    document.body.classList.add('fx-hitstop');
    window.setTimeout(() => document.body.classList.remove('fx-hitstop'), level === 'low' ? 45 : 75);
  }
  const cap = FX_CAP[level] || 90;
  if (fxParticles.length > cap) fxParticles.splice(0, fxParticles.length - cap);
  startFxLoop(canvas, ctx);
}
function startFxLoop(canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D): void {
  if (fxRaf || typeof window.requestAnimationFrame !== 'function') return;
  const frame = (now: number): void => {
    fxRaf = 0;
    if (document.hidden || fxLevel() === 'off') { fxParticles = []; ctx.clearRect(0, 0, canvas.width, canvas.height); return; }
    // Frame-rate protection: skip particle updates on slow frames.
    const dt = fxLastFrame ? now - fxLastFrame : 16;
    fxLastFrame = now;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.setTransform(fxDpr, 0, 0, fxDpr, 0, 0);
    if (dt < 50) {
      fxParticles = fxParticles.filter((p) => {
        if (p.delay > 0) { p.delay--; return true; }
        return ++p.life < p.maxLife;
      });
      for (const p of fxParticles) {
        if (p.delay > 0) continue;
        // Physics: drag (ease-out travel), gravity/buoyancy, bubble wobble.
        const drag = p.shape === 'bubble' || p.shape === 'foam' ? 0.985 : p.shape === 'shard' ? 0.992 : 0.94;
        p.vx *= drag; p.vy = p.vy * drag + p.grav;
        p.x += p.vx + ((p.shape === 'bubble' || p.shape === 'foam')
          ? Math.sin(p.life * 0.35 + p.rot) * 0.45 * p.sway : 0);
        p.y += p.vy; p.rot += p.vr;
        // Three beats: fast attack, brief hold, long dissipation.
        const t = p.life / p.maxLife;
        const alpha = t < 0.12 ? t / 0.12 : t < 0.34 ? 1 : Math.max(0, 1 - (t - 0.34) / 0.66);
        ctx.save();
        ctx.globalAlpha = alpha;
        ctx.translate(p.x, p.y);
        const shrink = t < 0.34 ? 1 : 1 - (t - 0.34) * 0.55;
        ctx.scale(shrink, shrink);
        ctx.rotate(p.rot);
        ctx.fillStyle = p.color;
        ctx.strokeStyle = p.color;
        if (p.shape === 'shard') {
          ctx.beginPath(); ctx.moveTo(0, -p.size * 1.8); ctx.lineTo(p.size, p.size); ctx.lineTo(-p.size, p.size * 0.6); ctx.closePath(); ctx.fill();
        } else if (p.shape === 'bubble') {
          ctx.lineWidth = 1.4; ctx.beginPath(); ctx.arc(0, 0, p.size * 1.5, 0, 6.29); ctx.stroke();
          ctx.beginPath(); ctx.arc(-p.size * 0.5, -p.size * 0.5, p.size * 0.35, 0, 6.29); ctx.fill();
        } else if (p.shape === 'spark' || p.shape === 'trail') {
          ctx.lineWidth = p.shape === 'trail' ? 1.2 : 1.8;
          ctx.beginPath();
          ctx.moveTo(-p.size * 2.4 * p.stretch, 0);
          ctx.lineTo(p.size * 2.4 * p.stretch, 0);
          ctx.stroke();
        } else if (p.shape === 'ring') {
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.ellipse(0, 0, p.size * (2 + t * 9), p.size * (0.8 + t * 3.4), 0, 0, 6.29);
          ctx.stroke();
        } else if (p.shape === 'foam') {
          ctx.beginPath(); ctx.arc(0, 0, p.size * 1.15, 0, 6.29); ctx.fill();
          ctx.beginPath(); ctx.arc(p.size * 1.1, p.size * 0.35, p.size * 0.72, 0, 6.29); ctx.fill();
        } else if (p.shape === 'ember') {
          ctx.beginPath(); ctx.arc(0, 0, p.size * 0.82, 0, 6.29); ctx.fill();
          ctx.globalAlpha = alpha * 0.42;
          ctx.beginPath(); ctx.arc(0, 0, p.size * 1.9, 0, 6.29); ctx.fill();
        } else {
          ctx.beginPath(); ctx.arc(0, 0, p.size, 0, 6.29); ctx.fill();
        }
        ctx.restore();
      }
    }
    if (fxParticles.length) fxRaf = window.requestAnimationFrame(frame);
    else ctx.clearRect(0, 0, canvas.width, canvas.height);
  };
  fxRaf = window.requestAnimationFrame(frame);
}
let screenFxKey = '';
let lastTurnRendered = '';
function screenFx(kind: string): void {
  const host = el('fx-screen');
  if (!host || fxLevel() === 'off') return;
  const key = kind + '|' + state.round + '|' + seq;
  if (key === screenFxKey) return;
  screenFxKey = key;
  host.className = 'show fx-screen-' + kind;
  window.setTimeout(() => { host.className = ''; }, kind === 'tide-surge' ? 2400 : 2600);
  if (kind === 'corehit' || kind === 'shieldbreak') {
    const wrap = el('board-wrap');
    if (wrap) {
      wrap.classList.remove('fx-shake');
      void (wrap as HTMLElement).offsetWidth;
      wrap.classList.add('fx-shake');
      window.setTimeout(() => wrap.classList.remove('fx-shake'), 520);
    }
  }
}

// ---------- Action Sequencer player: event-stream queue + overlay stage ----------
// 規則狀態永遠先行（state 已是終局），演出只是覆蓋層：幽靈棋子沿弧線滑行、
// 軌跡箭頭、技能橫幅、浮動戰鬥字、領地波紋；真棋子在抵達前以 seq-masked
// 隱藏。演出不阻塞規則：可跳過/加速，特效關閉或 reduced-motion 時即時完成。
// 陣營語言：審判庭暖金（--warm）、海嗣海沫（--sea-foam）；青/橘配給色不挪用。
let seqQueue: SeqPlan[] = [];
let seqPlaying = false;
let seqGen = 0;
let seqSpeed = 1;
let seqHoldBoost = false; // Phase 3 長按/Space 按住：演出再 2x，鬆開恢復
let seqTimer: unknown = null;
let seqMaskIds = new Set<string>();
let seqSuppressBoardFx = false;
let seqControlsWired = false;
let seqStepsPlayed = 0;
let seqStepsSkipped = 0;
let seqHistoryTags: string[] = [];

function seqInstant(): boolean { return fxLevel() === 'off'; }
function seqHost(): HTMLElement | null { return document.getElementById('seq-overlay'); }
function seqTelemetry(mode: string, plan?: SeqPlan, record = false): void {
  const host = seqHost();
  if (!host) return;
  host.dataset.seqMode = mode;
  host.dataset.seqSpeed = String(seqSpeed);
  host.dataset.seqBoost = seqHoldBoost ? '2' : '1';
  host.dataset.seqQueue = String(seqQueue.length + (seqPlaying ? 1 : 0));
  host.dataset.seqSteps = String(seqStepsPlayed);
  host.dataset.seqSkipped = String(seqStepsSkipped);
  if (plan) {
    host.dataset.seqLast = plan.tags.join(',');
    host.dataset.seqMs = String(plan.totalMs);
    if (record) seqHistoryTags = seqHistoryTags.concat(plan.tags).slice(-48);
    host.dataset.seqHistory = seqHistoryTags.join(',');
  }
}
function seqWireControls(): void {
  if (seqControlsWired) return;
  seqControlsWired = true;
  const skip = document.getElementById('seq-skip');
  if (skip) skip.addEventListener('click', () => seqSkip());
  const speed = document.getElementById('seq-speed');
  if (speed) speed.addEventListener('click', () => seqToggleSpeed());
  if (typeof document.addEventListener === 'function') {
    document.addEventListener('keydown', (e: KeyboardEvent) => {
      if (e.key === 'Escape' && (seqPlaying || seqQueue.length)) seqSkip();
    });
  }
}
function seqShowControls(show: boolean): void {
  seqWireControls();
  const controls = document.getElementById('seq-controls');
  if (controls) controls.hidden = !show;
  const speed = document.getElementById('seq-speed');
  if (speed) {
    speed.textContent = '演出 ×' + seqEffectiveSpeed();
    speed.setAttribute('aria-label', '演出速度，目前 ' + seqEffectiveSpeed() + ' 倍，點擊切換');
  }
}
function seqToggleSpeed(): void {
  seqSpeed = seqSpeed === 1 ? 2 : 1;
  seqShowControls(seqPlaying || seqQueue.length > 0);
  seqTelemetry(seqPlaying ? 'playing' : 'idle');
}
/** Phase 3 快轉：長按畫面或按住 Space 時演出速度再乘 2（下一相位起生效）。 */
function seqSetHoldBoost(on: boolean): void {
  if (seqHoldBoost === on) return;
  seqHoldBoost = on;
  seqShowControls(seqPlaying || seqQueue.length > 0);
  seqTelemetry(seqPlaying ? 'playing' : 'idle');
}
function seqEffectiveSpeed(): number { return seqSpeed * (seqHoldBoost ? 2 : 1); }
function seqClearStage(): void {
  const host = seqHost();
  if (host) host.innerHTML = '';
  seqMaskIds = new Set<string>();
  seqUnmaskAll();
  document.body.classList.remove('fx-hitstop');
  const wrap = el('board-wrap');
  if (wrap) wrap.classList.remove('seq-shake-sm', 'seq-shake-lg');
}
function seqSkip(): void {
  seqHoldBoost = false;
  if (!seqPlaying && !seqQueue.length) return;
  seqGen++;
  if (seqTimer) { clearTimeout(seqTimer as never); seqTimer = null; }
  seqStepsSkipped += seqQueue.length + (seqPlaying ? 1 : 0);
  seqQueue = [];
  seqPlaying = false;
  seqClearStage();
  presOnSkip(); // 跳過演出清 cut-in/決戰轉場，對手軌跡保留判讀
  seqShowControls(false);
  seqTelemetry('skipped');
}
/** 模式切換/悔棋/回放倒退/載入存檔：取消演出且不重播歷史。 */
function seqCancelAll(): void {
  seqHoldBoost = false;
  seqGen++;
  if (seqTimer) { clearTimeout(seqTimer as never); seqTimer = null; }
  seqQueue = [];
  seqPlaying = false;
  seqSuppressBoardFx = false;
  seqClearStage();
  presReset(); // 悔棋/模式/重連/載入：軌跡+cut-in+決戰轉場全清不重播
  seqShowControls(false);
  seqTelemetry('cancelled');
}
/** board render 用：演出已接管粒子時，棋盤格 fx 不再重複噴粒子（只留格面特效）。 */
function seqConsumeBoardFxSuppress(): boolean {
  const v = seqSuppressBoardFx;
  seqSuppressBoardFx = false;
  return v;
}
function seqScanPieces(fn: (piece: HTMLElement) => void): void {
  const board = document.getElementById('board');
  if (!board) return;
  for (const cell of Array.from(board.children)) {
    for (const node of Array.from(cell.children)) {
      const piece = node as HTMLElement;
      if (piece.dataset && piece.dataset.pieceId) fn(piece);
    }
  }
}
function seqApplyMask(): void {
  if (!seqMaskIds.size) return;
  seqScanPieces((piece) => {
    if (seqMaskIds.has(piece.dataset.pieceId as string)) piece.classList.add('seq-masked');
  });
}
function seqUnmaskAll(): void {
  seqScanPieces((piece) => piece.classList.remove('seq-masked'));
}

/**
 * 事件流入口：以 applyEvent 逐事件折疊 before 狀態規劃演出，本地單人、AI、
 * 連線對手、回放、觀戰共用。折疊失敗（版本不一致等）直接降級不演出，
 * 絕不阻塞規則。特效關閉/reduced-motion 時即時完成。
 */
function seqEnqueue(before: GameState, events: GameEvent[], source: string): void {
  if (!events.length) return;
  const plans: SeqPlan[] = [];
  let cur = before;
  try {
    for (const event of events) {
      const next = applyEvent(cur, event);
      const readable = spectating || source === 'replay' || cur.turn !== mySide;
      const plan = seqPlanStep(cur, event, next, readable);
      if (!plan.empty) plans.push(plan);
      cur = next;
    }
  } catch {
    seqCancelAll();
    seqTelemetry('degraded');
    return;
  }
  if (!plans.length) return;
  if (seqInstant()) {
    // 特效關閉：演出即時完成，但音效獨立可控——命中/波紋 cue 照播（去重）。
    // Phase 4：軌跡仍常駐（判讀資訊），cut-in/決戰只登記不播視覺。
    for (const plan of plans) presObservePlan(plan, true);
    for (const plan of plans) {
      playSeqCue(plan, 'impact');
      playSeqCue(plan, 'settle');
      seqStepsPlayed++; seqTelemetry('instant', plan, true);
    }
    return;
  }
  for (const plan of plans) presObservePlan(plan, false);
  seqQueue.push(...plans);
  seqSuppressBoardFx = true;
  seqPump();
}
/**
 * 連線/雲端 adopt 水位線：只有同一局、log 前綴吻合且新增事件才演出；
 * 重連快照、載入存檔、加入房間、悔棋（log 縮短）一律靜默不重播歷史。
 */
function seqFromAdopt(prev: GameState, prevId: string | null, next: GameState, nextId: string, silent: boolean): void {
  const prefixOk = prev.log.length > 0 && next.log.length > prev.log.length &&
    JSON.stringify(prev.log[prev.log.length - 1]) === JSON.stringify(next.log[prev.log.length - 1]) &&
    JSON.stringify(prev.log[0]) === JSON.stringify(next.log[0]);
  const fresh = !silent && prevId === nextId &&
    (prev.log.length === 0 ? next.log.length > 0 : prefixOk);
  if (!fresh) { if (silent || prevId !== nextId || next.log.length < prev.log.length) seqCancelAll(); return; }
  seqEnqueue(prev, next.log.slice(prev.log.length), spectating ? 'spectate' : 'online');
}

function seqDisp(x: number): number { return flipped ? 7 - x : x; }
function seqGhostEl(g: { side: Side; type: string; trait: string }, cls: string): HTMLElement {
  const ghost = document.createElement('div');
  ghost.className = 'seq-ghost ' + g.side + ' ' + cls +
    ((g.side === 'seaborn') !== flipped ? ' face-left' : ' face-right');
  ghost.setAttribute('aria-hidden', 'true');
  const inner = document.createElement('span');
  inner.className = 'seq-ghost-inner';
  inner.appendChild(buildUnitFigure(g.side, g.type, g.trait,
    cls.includes('victim') ? 'hit' : 'move'));
  const plate = document.createElement('span');
  plate.className = 'nameplate';
  plate.textContent = SYMBOLS[g.side + '-' + g.type] || '';
  inner.appendChild(plate);
  ghost.appendChild(inner);
  return ghost;
}
function seqPlace(elx: HTMLElement, x: number, y: number, cell: number): void {
  // Same footprint as a board piece: 122% wide, 144% tall, feet on the
  // tile's bottom edge, front rows above back rows.
  elx.style.width = Math.round(cell * 1.22) + 'px';
  elx.style.height = Math.round(cell * 1.44) + 'px';
  elx.style.zIndex = String(10 + seqDisp(y));
  elx.dataset.row = String(seqDisp(y));
  elx.style.transform = 'translate(' + Math.round((seqDisp(x) - 0.11) * cell) + 'px,' +
    Math.round((seqDisp(y) - 0.44) * cell) + 'px)';
}
interface SeqStage {
  stage: HTMLElement; cell: number;
  ghosts: { el: HTMLElement; glide: SeqGlide }[];
  victimEl: HTMLElement | null; summonEls: HTMLElement[];
  bannerEl: HTMLElement | null; arrowEl: HTMLElement | null; spawnedFx: boolean;
}
function seqBuildStage(plan: SeqPlan): SeqStage | null {
  const host = seqHost();
  if (!host) return null;
  host.innerHTML = '';
  const stage = document.createElement('div');
  stage.className = 'seq-stage' + (settings.view25 && !settings.reduced ? ' seq-25' : '');
  host.appendChild(stage);
  const board = document.getElementById('board');
  const width = stage.clientWidth || (board as HTMLElement | null)?.clientWidth || 640;
  const cell = width / 8;
  // 軌跡箭頭（起點→終點，陣營色，虛線流動）。
  let arrowEl: HTMLElement | null = null;
  if (plan.arrow && plan.originX !== null && plan.destX !== null && plan.originY !== null && plan.destY !== null) {
    arrowEl = document.createElement('div');
    arrowEl.className = 'seq-arrow side-' + plan.actorSide;
    const x1 = (seqDisp(plan.originX) + 0.5) * 100;
    const y1 = (seqDisp(plan.originY) + 0.5) * 100;
    const x2 = (seqDisp(plan.destX) + 0.5) * 100;
    const y2 = (seqDisp(plan.destY) + 0.5) * 100;
    arrowEl.innerHTML = '<svg viewBox="0 0 800 800" preserveAspectRatio="none" aria-hidden="true">' +
      '<defs><marker id="seq-head-' + plan.actorSide + '" markerWidth="7" markerHeight="7" refX="5" refY="3.5" orient="auto">' +
      '<path d="M0 0 L7 3.5 L0 7 Z" fill="currentColor"/></marker></defs>' +
      '<line x1="' + x1 + '" y1="' + y1 + '" x2="' + x2 + '" y2="' + y2 +
      '" stroke="currentColor" stroke-width="9" stroke-dasharray="26 16" marker-end="url(#seq-head-' +
      plan.actorSide + ')"/></svg>';
    stage.appendChild(arrowEl);
  }
  if (plan.originX !== null && plan.originY !== null) {
    const ring = document.createElement('span');
    ring.className = 'seq-origin side-' + plan.actorSide;
    ring.style.left = seqDisp(plan.originX) * 12.5 + '%';
    ring.style.top = seqDisp(plan.originY) * 12.5 + '%';
    stage.appendChild(ring);
  }
  const ghosts: { el: HTMLElement; glide: SeqGlide }[] = [];
  seqMaskIds = new Set<string>();
  for (const glide of plan.glides) {
    const ghost = seqGhostEl(glide, 'seq-gliding');
    seqPlace(ghost, glide.fromX, glide.fromY, cell);
    stage.appendChild(ghost);
    ghosts.push({ el: ghost, glide });
    if (glide.mask) seqMaskIds.add(glide.pieceId);
  }
  let victimEl: HTMLElement | null = null;
  if (plan.victim) {
    victimEl = seqGhostEl(plan.victim, 'seq-victim');
    seqPlace(victimEl, plan.victim.x, plan.victim.y, cell);
    stage.appendChild(victimEl);
  }
  const summonEls: HTMLElement[] = [];
  for (const summon of plan.summons) {
    const ghost = seqGhostEl(summon, 'seq-summon-wait');
    seqPlace(ghost, summon.x, summon.y, cell);
    stage.appendChild(ghost);
    summonEls.push(ghost);
    seqMaskIds.add(summon.pieceId);
  }
  let bannerEl: HTMLElement | null = null;
  if (plan.banner) {
    bannerEl = document.createElement('div');
    bannerEl.className = 'seq-banner side-' + plan.banner.side;
    const en = document.createElement('span');
    en.className = 'seq-banner-en';
    en.textContent = plan.banner.en + ' // ' + (plan.banner.side === 'tribunal' ? '審判庭' : '海嗣');
    const zh = document.createElement('span');
    zh.className = 'seq-banner-zh';
    zh.textContent = plan.banner.zh;
    bannerEl.appendChild(en);
    bannerEl.appendChild(zh);
    host.appendChild(bannerEl);
  }
  seqApplyMask();
  return { stage, cell, ghosts, victimEl, summonEls, bannerEl, arrowEl, spawnedFx: false };
}
function seqAnimateGlides(view: SeqStage, ms: number, gen: number): void {
  const cell = view.cell;
  const pos = (g: SeqGlide, t: number): [number, number] => {
    let fx = g.fromX; let fy = g.fromY; let tx = g.toX; let ty = g.toY; let u = t;
    if (g.lunge) u = t < 0.55 ? (t / 0.55) * 0.62 : 0.62 * (1 - (t - 0.55) / 0.45);
    else if (g.viaX !== null && g.viaY !== null) {
      if (t < 0.5) { tx = g.viaX; ty = g.viaY; u = t * 2; }
      else { fx = g.viaX; fy = g.viaY; u = (t - 0.5) * 2; }
    }
    const ease = 1 - Math.pow(1 - u, 3);
    return [fx + (tx - fx) * ease, fy + (ty - fy) * ease];
  };
  const draw = (t: number): void => {
    for (const { el: ghost, glide } of view.ghosts) {
      const [x, y] = pos(glide, t);
      const lift = Math.sin(Math.PI * Math.min(1, t)) * cell * 0.38;
      const scale = 1 + Math.sin(Math.PI * Math.min(1, t)) * 0.1;
      // Face the travel direction; occlusion follows the display row.
      const dx = (glide.toX - glide.fromX) * (flipped ? -1 : 1);
      if (dx !== 0) {
        ghost.classList.toggle('face-left', dx < 0);
        ghost.classList.toggle('face-right', dx > 0);
      }
      ghost.style.zIndex = String(10 + Math.round(seqDisp(y)));
      ghost.style.transform = 'translate(' + Math.round((seqDisp(x) - 0.11) * cell) + 'px,' +
        Math.round((seqDisp(y) - 0.44) * cell - lift) + 'px) scale(' + scale.toFixed(3) + ')';
    }
  };
  if (typeof window.requestAnimationFrame !== 'function' || ms <= 0) { draw(1); return; }
  const started = performance.now();
  const frame = (now: number): void => {
    if (gen !== seqGen) return;
    const t = Math.min(1, (now - started) / ms);
    draw(t);
    if (t < 1) window.requestAnimationFrame(frame);
  };
  window.requestAnimationFrame(frame);
}
function seqImpactFx(plan: SeqPlan, view: SeqStage): void {
  if (!view.spawnedFx) {
    spawnBoardFx(plan.fxKind, plan.actorSide, plan.fxSkill, plan.focusX, plan.focusY);
    view.spawnedFx = true;
  }
  if (plan.screenFxKind) screenFx(plan.screenFxKind);
  if (view.victimEl) view.victimEl.classList.add('seq-shatter');
  for (const ghost of view.summonEls) ghost.classList.add('seq-pop');
  seqMaskIds = new Set<string>();
  seqUnmaskAll();
  plan.ripples.forEach((ripple) => {
    const ring = document.createElement('span');
    ring.className = 'seq-ripple side-' + ripple.side;
    ring.style.left = seqDisp(ripple.x) * 12.5 + '%';
    ring.style.top = seqDisp(ripple.y) * 12.5 + '%';
    view.stage.appendChild(ring);
  });
  plan.floaters.forEach((floater, i) => {
    const chip = document.createElement('span');
    chip.className = 'seq-floater side-' + floater.side + (floater.tone ? ' tone-' + floater.tone : '');
    chip.textContent = floater.text;
    chip.style.left = (seqDisp(floater.x) + 0.5) * 12.5 + '%';
    chip.style.top = seqDisp(floater.y) * 12.5 + '%';
    chip.style.animationDelay = i * 70 + 'ms';
    view.stage.appendChild(chip);
  });
}
function seqPump(): void {
  if (seqPlaying) return;
  const plan = seqQueue.shift();
  if (!plan) { seqShowControls(false); seqTelemetry('idle'); return; }
  seqPlaying = true;
  const gen = ++seqGen;
  seqShowControls(true);
  seqTelemetry('playing', plan, true);
  let view: SeqStage | null = null;
  let phaseIdx = 0;
  const finish = (): void => {
    if (gen !== seqGen) return;
    seqPlaying = false;
    seqStepsPlayed++;
    seqClearStage();
    seqTelemetry(seqQueue.length ? 'playing' : 'idle', plan);
    seqPump();
  };
  const runPhase = (): void => {
    if (gen !== seqGen) return;
    if (seqInstant()) { // 演出中關閉特效：立即完成，不阻塞規則；命中音效照播
      playSeqCue(plan, 'impact');
      playSeqCue(plan, 'settle');
      seqQueue = [];
      finish();
      return;
    }
    if (phaseIdx >= plan.phases.length) { finish(); return; }
    const phase = plan.phases[phaseIdx++];
    const ms = Math.max(1, Math.round(phase.ms / seqEffectiveSpeed()));
    // 音效對齊相位起點：起手/滑行（effect 段同 glide）/命中/波紋；hitstop 靜默頓幀。
    playSeqCue(plan, phase.name === 'effect' ? 'glide' : phase.name);
    if (phase.name === 'anticipation') {
      view = seqBuildStage(plan);
      if (!view) { finish(); return; }
    } else if ((phase.name === 'glide' || phase.name === 'effect') && view) {
      presOnMid(plan); // Phase 4 立繪切入：中段滑入 0.65 秒
      if (view.ghosts.length) seqAnimateGlides(view, ms, gen);
      else { // 無位移的技能/潮汐：效果粒子在 effect 段先行，浮動字留待 impact
        spawnBoardFx(plan.fxKind, plan.actorSide, plan.fxSkill, plan.focusX, plan.focusY);
        view.spawnedFx = true;
      }
    } else if (phase.name === 'hitstop') {
      document.body.classList.add('fx-hitstop');
      const wrap = el('board-wrap');
      if (wrap && plan.shake !== 'none') wrap.classList.add('seq-shake-' + plan.shake);
    } else if (phase.name === 'impact' && view) {
      document.body.classList.remove('fx-hitstop');
      if (plan.shake !== 'none' && !plan.hitstopMs) {
        const wrap = el('board-wrap');
        if (wrap) wrap.classList.add('seq-shake-' + plan.shake);
      }
      seqImpactFx(plan, view);
      presOnImpact(plan); // Phase 4 滿潮決戰轉場（只觸發一次）
    } else if (phase.name === 'settle' && view) {
      if (view.bannerEl) view.bannerEl.classList.add('seq-fade');
      if (view.arrowEl) view.arrowEl.classList.add('seq-fade');
      for (const { el: ghost } of view.ghosts) ghost.classList.add('seq-ghost-fade');
    }
    seqTimer = window.setTimeout(runPhase, ms);
  };
  runPhase();
}
