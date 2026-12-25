// web/modules/presentation.ts — concatenation unit of the web bundle (see scripts/build-web.mjs).
// Modules share one scope in bundle order; this file is not loaded directly
// (ES modules would fail under file:// CORS), bundle.js is the artifact.
// Phase 4 演出補齊：對手行動軌跡常駐、立繪切入 Cut-in、滿潮決戰轉場。
// 只消費 timeline 規劃好的 SeqPlan（事件 diff），不讀寫規則狀態、不改 state；
// 唯一讀取的局面資訊是 flipped/mySide/spectating 等呈現旗標與 settings。
// 生命週期對齊：seqSkip 只清 cut-in/決戰轉場（軌跡保留可讀）；seqCancelAll
// （悔棋/模式切換/回放倒退/重連快照/載入存檔）全清且決戰不重播。

// ---------- 對手行動軌跡常駐（SVG 軌跡層） ----------
// 同一對手回合的 move 箭頭與 skill/card 作用連線累積顯示，直到己方開始
// 下一步操作（選棋/預覽/落子/施放）才淡出。軌跡是判讀資訊不是動效：
// 特效關閉/reduced-motion 時仍靜態顯示（無流動虛線），自己操作不顯示。
let trailSegments: SeqTrailSegment[] = [];
let trailSide: Side | null = null;
let trailTurnIndex = -1;
let trailGen = 0;
let trailTimer: unknown = null;

function trailHost(): HTMLElement | null { return document.getElementById('trail-layer'); }
function trailTelemetry(stateName: string): void {
  const host = trailHost();
  if (!host) return;
  host.dataset.trailState = stateName;
  host.dataset.trailCount = String(trailSegments.length);
  host.dataset.trailSide = trailSide || '';
  host.dataset.trailKinds = trailSegments.map((s) => s.kind).join(',');
}
function renderTrailLayer(): void {
  const host = trailHost();
  if (!host) return;
  host.className = (settings.view25 && !settings.reduced ? 'trail-25 ' : '') +
    (trailSegments.length ? 'show side-' + trailSide : '');
  if (!trailSegments.length) { host.innerHTML = ''; trailTelemetry('idle'); return; }
  const pt = (x: number, y: number): string =>
    ((flipped ? 7 - x : x) + 0.5) * 100 + ',' + ((flipped ? 7 - y : y) + 0.5) * 100;
  const shapes = trailSegments.map((seg) => {
    const points = [pt(seg.fromX, seg.fromY)];
    if (seg.viaX !== null && seg.viaY !== null) points.push(pt(seg.viaX, seg.viaY));
    points.push(pt(seg.toX, seg.toY));
    const [ox, oy] = pt(seg.fromX, seg.fromY).split(',');
    const [dx, dy] = pt(seg.toX, seg.toY).split(',');
    // move=實線箭頭、skill=虛線連線+目標圈、card=點線連線，形狀不只靠顏色。
    const dash = seg.kind === 'skill' ? ' stroke-dasharray="18 12"'
      : seg.kind === 'card' ? ' stroke-dasharray="3 13" stroke-linecap="round"' : '';
    return '<polyline class="trail-line trail-' + seg.kind + '" points="' + points.join(' ') + '"' +
      ' fill="none" stroke="currentColor" stroke-width="' + (seg.kind === 'move' ? 10 : 7) + '"' + dash +
      ' marker-end="url(#trail-head-' + seg.side + ')"/>' +
      '<circle class="trail-origin" cx="' + ox + '" cy="' + oy + '" r="17" fill="none" stroke="currentColor" stroke-width="6"/>' +
      (seg.kind === 'move' ? '' :
        '<circle class="trail-target" cx="' + dx + '" cy="' + dy + '" r="30" fill="none" stroke="currentColor" stroke-width="5" stroke-dasharray="10 8"/>');
  }).join('');
  host.innerHTML = '<svg viewBox="0 0 800 800" preserveAspectRatio="none" aria-hidden="true">' +
    '<defs>' + (['tribunal', 'seaborn'] as Side[]).map((side) =>
      '<marker id="trail-head-' + side + '" markerWidth="7" markerHeight="7" refX="5" refY="3.5" orient="auto">' +
      '<path d="M0 0 L7 3.5 L0 7 Z" fill="currentColor"/></marker>').join('') + '</defs>' + shapes + '</svg>';
  trailTelemetry('show');
}
function trailClear(): void {
  trailGen++;
  if (trailTimer) { clearTimeout(trailTimer as never); trailTimer = null; }
  trailSegments = [];
  trailSide = null;
  trailTurnIndex = -1;
  renderTrailLayer();
}
/** 己方開始操作：軌跡淡出（reduced-motion/特效關時直接清除，不做動畫）。 */
function trailFadeOut(): void {
  if (!trailSegments.length) return;
  const host = trailHost();
  if (!host || settings.reduced || fxLevel() === 'off') { trailClear(); return; }
  const gen = ++trailGen;
  host.classList.add('trail-fading');
  trailTelemetry('fading');
  if (trailTimer) clearTimeout(trailTimer as never);
  trailTimer = window.setTimeout(() => {
    trailTimer = null;
    if (gen === trailGen) trailClear();
  }, 320);
}
function trailObservePlan(plan: SeqPlan): void {
  if (plan.trail) {
    // 新對手回合取代舊軌跡；同回合 move+skill/card 累積，同 kind 只留最新。
    if (trailSide !== plan.trail.side || trailTurnIndex !== plan.turnIndex) trailSegments = [];
    trailSegments = trailSegments.filter((s) => s.kind !== plan.trail!.kind);
    trailSegments.push(plan.trail);
    trailSide = plan.trail.side;
    trailTurnIndex = plan.turnIndex;
    trailGen++;
    if (trailTimer) { clearTimeout(trailTimer as never); trailTimer = null; }
    renderTrailLayer();
  } else if (!plan.readable && !spectating && plan.actorSide === mySide) {
    trailFadeOut(); // 自己操作不顯示軌跡（落子/技能/判令卡/結束回合）
  }
}

// ---------- 立繪切入 Cut-in ----------
// 關鍵事件中段（glide/effect 相位）滑入 0.65 秒斜切半透明橫幅：立繪 +
// 技能/事件名 + 同步語音（playVoice 既有冷卻/字幕/缺檔降級，不強制開語音）。
// 設定 full/lite/off 持久化；特效低自動精簡，特效關/reduced-motion 跳過
// 視覺（語音仍走既有流程），pointer-events:none 不擋判讀與操作。
let cutinGen = 0;
let cutinTimer: unknown = null;
let cutinCount = 0;
function cutinHost(): HTMLElement | null { return document.getElementById('cutin-layer'); }
function cutinMode(): string {
  const pref = settings.cutin || 'full';
  if (pref === 'off' || fxLevel() === 'off') return 'off';
  if (pref === 'lite' || fxLevel() === 'low') return 'lite';
  return 'full';
}
function cutinClear(): void {
  cutinGen++;
  if (cutinTimer) { clearTimeout(cutinTimer as never); cutinTimer = null; }
  const host = cutinHost();
  if (host) { host.innerHTML = ''; host.className = ''; }
}
function cutinShow(plan: SeqPlan): void {
  if (!plan.cutin) return;
  const mode = cutinMode();
  const host = cutinHost();
  if (!host) return;
  host.dataset.cutinLast = plan.cutin.id;
  host.dataset.cutinMode = mode;
  if (mode === 'off') return;
  cutinClear();
  const gen = cutinGen;
  cutinCount++;
  host.dataset.cutinCount = String(cutinCount);
  const band = document.createElement('div');
  band.className = 'cutin-band side-' + plan.cutin.side + ' cutin-' + mode;
  band.setAttribute('aria-hidden', 'true');
  if (mode === 'full') {
    const artPath = typeof ART_PATHS !== 'undefined'
      ? ART_PATHS[plan.cutin.side + '-' + plan.cutin.type] : '';
    if (artPath) {
      const img = document.createElement('img');
      img.className = 'cutin-art';
      img.setAttribute('src', './' + artPath);
      img.setAttribute('alt', '');
      img.setAttribute('decoding', 'async');
      // 缺檔降級：只藏立繪，橫幅與技能名照常，不報錯。
      img.addEventListener('error', () => { img.style.display = 'none'; });
      band.appendChild(img);
    }
  }
  const text = document.createElement('div');
  text.className = 'cutin-text';
  const title = document.createElement('span');
  title.className = 'cutin-title';
  title.textContent = plan.cutin.title;
  const sub = document.createElement('span');
  sub.className = 'cutin-sub';
  sub.textContent = plan.cutin.subtitle;
  text.appendChild(title);
  text.appendChild(sub);
  band.appendChild(text);
  const ms = Math.round((mode === 'lite' ? 450 : 650) / seqEffectiveSpeed());
  band.style.animationDuration = ms + 'ms'; // 快轉時動畫與清除同步縮放
  host.appendChild(band);
  host.className = 'show';
  playVoice(plan.cutin.voice); // 同步語音：voice 設定關閉時只出字幕（既有規則）
  cutinTimer = window.setTimeout(() => { if (gen === cutinGen) cutinClear(); }, ms);
}

// ---------- 滿潮決戰轉場 ----------
// 進入決戰回合（timeline lateCrossed）impact 相位觸發一次：棋盤邊緣色溫
// 壓暗（body.late-game 持續，見 shell applyBodyClasses）、全屏潮水掃過、
// 雙方消散護盾碎裂標記、警示橫幅。lateShownKey 防重播；重連快照不進
// 演出佇列故不重播，悔棋/新局經 seqCancelAll 重置後可再觸發。
let lateShownKey = '';
let lateGen = 0;
let lateTimer: unknown = null;
function lateHost(): HTMLElement | null { return document.getElementById('late-layer'); }
function lateClear(): void {
  lateGen++;
  if (lateTimer) { clearTimeout(lateTimer as never); lateTimer = null; }
  const host = lateHost();
  if (host) { host.innerHTML = ''; host.className = ''; }
  const wrap = el('board-wrap');
  if (wrap) wrap.classList.remove('late-surge');
}
function lateShow(plan: SeqPlan): void {
  if (!plan.tags.includes('late-game')) return;
  const key = plan.round + '|' + plan.turnIndex;
  const host = lateHost();
  if (host) host.dataset.lateLast = key;
  if (key === lateShownKey) return; // 只觸發一次
  lateShownKey = key;
  if (!host || fxLevel() === 'off') return; // reduced/特效關：HUD 橫幅+邊緣壓暗仍在
  lateClear();
  const gen = lateGen;
  host.className = 'show' + (settings.view25 && !settings.reduced ? ' late-25' : '') +
    (fxLevel() === 'low' ? ' late-lite' : '');
  host.dataset.lateShields = String(plan.lateShields.length);
  const sweep = document.createElement('div');
  sweep.className = 'late-sweep';
  sweep.setAttribute('aria-hidden', 'true');
  host.appendChild(sweep);
  for (const shield of plan.lateShields) {
    const crack = document.createElement('span');
    crack.className = 'late-crack side-' + shield.side;
    crack.setAttribute('aria-hidden', 'true');
    crack.style.left = (flipped ? 7 - shield.x : shield.x) * 12.5 + '%';
    crack.style.top = (flipped ? 7 - shield.y : shield.y) * 12.5 + '%';
    const label = document.createElement('i');
    label.textContent = '護盾消散';
    crack.appendChild(label);
    host.appendChild(crack);
  }
  const banner = document.createElement('div');
  banner.className = 'late-banner';
  banner.setAttribute('aria-hidden', 'true');
  const en = document.createElement('span');
  en.className = 'late-banner-en';
  en.textContent = 'FULL TIDE // FINAL PHASE';
  const zh = document.createElement('span');
  zh.className = 'late-banner-zh';
  zh.textContent = '滿潮決戰—護盾消散';
  banner.appendChild(en);
  banner.appendChild(zh);
  host.appendChild(banner);
  const wrap = el('board-wrap');
  if (wrap) wrap.classList.add('late-surge');
  const ms = Math.round(1600 / seqEffectiveSpeed());
  sweep.style.animationDuration = ms + 'ms';
  banner.style.animationDuration = ms + 'ms';
  lateTimer = window.setTimeout(() => { if (gen === lateGen) lateClear(); }, ms);
}

// ---------- sequencer 掛鉤 ----------
/** 每步規劃完成即觀察：軌跡常駐（含特效關即時步）；決戰 key 先登記防重播。 */
function presObservePlan(plan: SeqPlan, instant: boolean): void {
  trailObservePlan(plan);
  if (instant) {
    if (plan.tags.includes('late-game')) lateShownKey = plan.round + '|' + plan.turnIndex;
    if (plan.cutin) {
      const host = cutinHost();
      if (host) { host.dataset.cutinLast = plan.cutin.id; host.dataset.cutinMode = 'off'; }
      playVoice(plan.cutin.voice);
    }
  }
}
/** 中段相位（glide/effect）：立繪切入滑入。 */
function presOnMid(plan: SeqPlan): void { cutinShow(plan); }
/** 命中相位：滿潮決戰轉場。 */
function presOnImpact(plan: SeqPlan): void { lateShow(plan); }
/** 跳過演出：清 cut-in/轉場，軌跡保留（跳過不該失去判讀資訊）。 */
function presOnSkip(): void { cutinClear(); lateClear(); }
/** 取消全部（悔棋/模式/重連/載入/回放倒退）：全清，決戰 key 重置。 */
function presReset(): void {
  trailClear();
  cutinClear();
  lateClear();
  lateShownKey = '';
}
