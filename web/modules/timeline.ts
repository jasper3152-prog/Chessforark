// web/modules/timeline.ts — concatenation unit of the web bundle (see scripts/build-web.mjs).
// Modules share one scope in bundle order; this file is not loaded directly
// (ES modules would fail under file:// CORS), bundle.js is the artifact.
// Action Sequencer 演出規劃（純函數，無 DOM）：吃引擎事件流，不吃狀態差異。
// 觸發單位是 GameEvent；每個事件以 (before, event, after) 三元組推導演出
// 後果（吃子/破盾/受困/免疫/潮汐/升變/召喚/推拉…）。after 由 sequencer 以
// applyEvent 逐事件折疊事件流得到，本地/AI/連線/回放/觀戰共用同一管線；
// 重連/載入存檔不進佇列（見 sequencer.ts seqFromAdopt 的水位線規則）。
// 開閉原則：新技能/判令卡特效只加 SEQ_SKILL_FX / SEQ_CARD_FX 資料列，
// 新後果類型以 registerSeqBeatRule 註冊規則，皆不改規劃核心與播放器。

/** 每步演出總時長預算（1x 速度）；規劃器強制縮放至預算內。 */
const SEQ_BUDGET_MS = 900;

interface SeqFloater { text: string; side: Side; x: number; y: number; tone: string }
interface SeqGlide {
  pieceId: string; side: Side; type: string; trait: string;
  fromX: number; fromY: number; toX: number; toY: number;
  viaX: number | null; viaY: number | null; lunge: boolean; mask: boolean;
}
interface SeqGhost { pieceId: string; side: Side; type: string; trait: string; x: number; y: number }
interface SeqAudioCue { phase: string; sound: string; priority: number }
// Phase 4：常駐軌跡段（對手上一步 move 箭頭 / skill·card 作用連線）、
// 立繪切入規格、滿潮決戰消散護盾位置。皆為事件 diff 推導的純資料，
// 播放/持久化/設定判斷在 presentation.ts，規劃器不碰 DOM 與規則。
interface SeqTrailSegment {
  kind: string; side: Side;
  fromX: number; fromY: number; toX: number; toY: number;
  viaX: number | null; viaY: number | null;
}
interface SeqCutin {
  id: string; side: Side; type: string; title: string; subtitle: string; voice: string;
}
interface SeqPlan {
  kind: string; actorSide: Side; actorType: string; readable: boolean;
  originX: number | null; originY: number | null;
  destX: number | null; destY: number | null;
  focusX: number; focusY: number;
  glides: SeqGlide[]; victim: SeqGhost | null; summons: SeqGhost[];
  floaters: SeqFloater[]; ripples: { x: number; y: number; side: Side }[];
  banner: { en: string; zh: string; side: Side } | null;
  arrow: boolean; fxKind: string; fxSkill: string;
  hitstopMs: number; shake: string; screenFxKind: string | null;
  tags: string[]; phases: { name: string; ms: number }[]; totalMs: number;
  empty: boolean;
  // Audio Engine 階段C：音效 cue 對齊演出相位（起手/滑行/命中/波紋），
  // 由 SEQ_AUDIO_CUES 資料表推導，sequencer 播放時以 audioFired 去重。
  audioCues: SeqAudioCue[]; audioFired: Set<string>; trappedSide: Side | null;
  turnIndex: number; round: number;
  trail: SeqTrailSegment | null; cutin: SeqCutin | null;
  lateShields: { x: number; y: number; side: Side }[];
}
interface SeqCtx {
  before: GameState; event: GameEvent; after: GameState; readable: boolean;
  actorBefore: Piece | null; actorAfter: Piece | null;
  beforeById: Map<string, Piece>; afterById: Map<string, Piece>;
  lateCrossed: boolean;
}

// 技能特效註冊表：key = side-type。新技能演出 = 加一列資料（fx 粒子種類 +
// 可選浮動字），不改 sequencer 核心。fxKind 對應 spawnBoardFx / cell fx 類別。
const SEQ_SKILL_FX: Record<string, { fx: string; floater?: string }> = {
  'tribunal-pawn': { fx: 'skill' }, // 解除受困浮動字由 status 規則負責
  'tribunal-knight': { fx: 'skill' },
  'tribunal-bishop': { fx: 'skill' }, // 標記浮動字由 status 規則負責
  'tribunal-rook': { fx: 'skill' },
  'tribunal-queen': { fx: 'skill' },
  'tribunal-king': { fx: 'skill' },
  'seaborn-pawn': { fx: 'skill' },
  'seaborn-knight': { fx: 'skill' },
  'seaborn-bishop': { fx: 'skill', floater: '深海牽引' },
  'seaborn-rook': { fx: 'skill', floater: '潮汐衝擊' },
  'seaborn-queen': { fx: 'skill' },
  'seaborn-king': { fx: 'skill' }, // 護盾恢復浮動字由 status 規則負責
};
// 判令卡特效註冊表：key = cardId，未登錄者走通用 card 演出。
const SEQ_CARD_FX: Record<string, { fx: string; floater?: string }> = {
  'lantern-oil': { fx: 'card' },
  'bright-verdict': { fx: 'card' },
  'rescue-order': { fx: 'card' },
  'holy-shield': { fx: 'card' },
  'ebb-order': { fx: 'card', floater: '退潮令' },
  'mark-order': { fx: 'card' },
  'reinforcement': { fx: 'card' },
  'cooldown-reset': { fx: 'card', floater: '冷卻重置' },
  'steal-resource': { fx: 'card' },
  'bind-verdict': { fx: 'card' }, // 受困/免疫抵消浮動字由 status 規則負責
  'swap-order': { fx: 'card', floater: '移形換位' },
  'tide-reroute': { fx: 'card' },
};

function seqTag(plan: SeqPlan, tag: string): void {
  if (!plan.tags.includes(tag)) plan.tags.push(tag);
}
function seqFloater(plan: SeqPlan, text: string, side: Side, x: number, y: number, tone = ''): void {
  if (plan.floaters.length >= 4) return;
  if (plan.floaters.some((f) => f.text === text && f.x === x && f.y === y)) return;
  plan.floaters.push({ text, side, x, y, tone });
  seqTag(plan, 'floater');
}
function seqRipple(plan: SeqPlan, x: number, y: number, side: Side): void {
  if (plan.ripples.length >= 4) return;
  if (plan.ripples.some((r) => r.x === x && r.y === y)) return;
  plan.ripples.push({ x, y, side });
  seqTag(plan, 'ripple');
}
function seqBanner(plan: SeqPlan, en: string, zh: string, side: Side): void {
  plan.banner = { en, zh, side };
  seqTag(plan, 'banner');
}

// ---- 演出規則註冊表：每條規則只負責一種後果，規劃核心依序套用。 ----
interface SeqBeatRule { id: string; apply: (ctx: SeqCtx, plan: SeqPlan) => void }
const SEQ_BEAT_RULES: SeqBeatRule[] = [];
function registerSeqBeatRule(rule: SeqBeatRule): void { SEQ_BEAT_RULES.push(rule); }

// 移動本體：滑行（含獵手連跳 via 點）、破盾突刺（攻擊者不進格，突刺後退回）。
registerSeqBeatRule({
  id: 'move-glide',
  apply(ctx, plan) {
    if (ctx.event.kind !== 'move' || !ctx.actorBefore || !ctx.actorAfter) return;
    const ev = ctx.event;
    plan.originX = ctx.actorBefore.x; plan.originY = ctx.actorBefore.y;
    plan.destX = ev.toX; plan.destY = ev.toY;
    plan.focusX = ev.toX; plan.focusY = ev.toY;
    const target = ctx.before.pieces.find((p) => p.alive && p.x === ev.toX && p.y === ev.toY && p.id !== ev.pieceId);
    const shieldBreak = !!(target && target.type === 'king' && target.shield &&
      ctx.actorAfter.x === ctx.actorBefore.x && ctx.actorAfter.y === ctx.actorBefore.y);
    if (shieldBreak && target) {
      plan.kind = 'shieldbreak'; plan.fxKind = 'shieldbreak';
      plan.hitstopMs = 60; plan.shake = 'sm'; plan.screenFxKind = 'shieldbreak';
      plan.glides.push({
        pieceId: ev.pieceId, side: ctx.actorBefore.side, type: ctx.actorBefore.type,
        trait: ctx.actorBefore.trait, fromX: ctx.actorBefore.x, fromY: ctx.actorBefore.y,
        toX: target.x, toY: target.y, viaX: null, viaY: null, lunge: true, mask: true,
      });
      seqFloater(plan, '護盾碎裂', plan.actorSide, target.x, target.y, 'break');
      seqTag(plan, 'shieldbreak'); seqTag(plan, 'glide');
      return;
    }
    const via = ev.extraToX !== undefined && ev.extraToY !== undefined &&
      (ctx.actorAfter.x !== ev.toX || ctx.actorAfter.y !== ev.toY);
    plan.glides.push({
      pieceId: ev.pieceId, side: ctx.actorBefore.side, type: ctx.actorBefore.type,
      trait: ctx.actorBefore.trait, fromX: ctx.actorBefore.x, fromY: ctx.actorBefore.y,
      toX: ctx.actorAfter.x, toY: ctx.actorAfter.y,
      viaX: via ? ev.toX : null, viaY: via ? ev.toY : null, lunge: false, mask: true,
    });
    plan.destX = ctx.actorAfter.x; plan.destY = ctx.actorAfter.y;
    plan.focusX = ctx.actorAfter.x; plan.focusY = ctx.actorAfter.y;
    if (Math.abs(ev.toX - ctx.actorBefore.x) === 2 && ctx.actorBefore.type === 'king') {
      plan.fxKind = 'castle'; seqTag(plan, 'castle');
    }
    seqTag(plan, 'glide');
  },
});

// 吃子 / 核心擊破：受害者殘影停在落點，命中頓幀 + 微震。
registerSeqBeatRule({
  id: 'capture',
  apply(ctx, plan) {
    for (const p of ctx.before.pieces) {
      const q = ctx.afterById.get(p.id);
      if (!p.alive || !q || q.alive) continue;
      plan.victim = { pieceId: p.id, side: p.side, type: p.type, trait: p.trait, x: p.x, y: p.y };
      plan.focusX = p.x; plan.focusY = p.y;
      if (p.type === 'king') {
        plan.kind = 'corehit'; plan.fxKind = 'corehit';
        plan.hitstopMs = 80; plan.shake = 'lg';
        seqBanner(plan, 'CORE DOWN', '核心擊破', plan.actorSide);
        seqTag(plan, 'corehit');
      } else {
        if (plan.kind === 'move') plan.kind = 'capture';
        plan.fxKind = 'capture'; plan.hitstopMs = Math.max(plan.hitstopMs, 60);
        if (plan.shake === 'none') plan.shake = 'sm';
        seqFloater(plan, '擊破 ' + PIECE_NAMES[p.side][p.type], plan.actorSide, p.x, p.y, 'capture');
        seqTag(plan, 'capture');
      }
      seqTag(plan, 'hitstop');
    }
    if (ctx.after.ireneDefeated && !ctx.before.ireneDefeated) {
      const queen = ctx.before.pieces.find((p) => p.side === 'tribunal' && p.type === 'queen');
      if (queen) seqFloater(plan, '艾麗妮倒下', 'seaborn', queen.x, queen.y, 'capture');
      seqTag(plan, 'irene-down');
    }
  },
});

// 位移（推/拉/交換/易位車/技能步）：非移動本體的棋子位置改變，一律滑行呈現。
registerSeqBeatRule({
  id: 'displacement',
  apply(ctx, plan) {
    for (const p of ctx.before.pieces) {
      const q = ctx.afterById.get(p.id);
      if (!p.alive || !q || !q.alive) continue;
      if (p.x === q.x && p.y === q.y) continue;
      if (plan.glides.some((g) => g.pieceId === p.id)) continue;
      if (plan.glides.length >= 3) break;
      plan.glides.push({
        pieceId: p.id, side: p.side, type: p.type, trait: p.trait,
        fromX: p.x, fromY: p.y, toX: q.x, toY: q.y,
        viaX: null, viaY: null, lunge: false, mask: true,
      });
      seqTag(plan, 'glide');
      seqTag(plan, ctx.event.kind === 'move' ? 'castle' : 'push-pull');
    }
  },
});

// 召喚 / 升變 / 進化。
registerSeqBeatRule({
  id: 'summon-promotion',
  apply(ctx, plan) {
    for (const q of ctx.after.pieces) {
      if (!q.alive || ctx.beforeById.has(q.id)) continue;
      plan.summons.push({ pieceId: q.id, side: q.side, type: q.type, trait: q.trait, x: q.x, y: q.y });
      plan.focusX = q.x; plan.focusY = q.y;
      seqFloater(plan, '召喚 ' + PIECE_NAMES[q.side][q.type], q.side, q.x, q.y, 'summon');
      seqRipple(plan, q.x, q.y, q.side);
      seqTag(plan, 'summon');
    }
    for (const p of ctx.before.pieces) {
      const q = ctx.afterById.get(p.id);
      if (!p.alive || !q || !q.alive || p.type === q.type) continue;
      plan.fxKind = plan.fxKind === 'capture' || plan.fxKind === 'corehit' ? plan.fxKind : 'promotion';
      seqFloater(plan, (ctx.event.kind === 'move' && ctx.event.promoteTo ? '升變 ' : '進化 ') +
        PIECE_NAMES[q.side][q.type], q.side, q.x, q.y, 'promotion');
      seqRipple(plan, q.x, q.y, q.side);
      seqTag(plan, 'promotion');
    }
  },
});

// 受困 / 免疫抵消 / 解除受困 / 標記 / 護盾恢復（破盾已由 move-glide 處理，
// 滿潮消散由 tide-late 處理，避免重複浮動字）。
registerSeqBeatRule({
  id: 'status',
  apply(ctx, plan) {
    for (const p of ctx.before.pieces) {
      const q = ctx.afterById.get(p.id);
      if (!p.alive || !q || !q.alive) continue;
      if (q.trappedUntil > p.trappedUntil) {
        plan.trappedSide = p.side;
        seqFloater(plan, '受困', p.side === 'tribunal' ? 'seaborn' : 'tribunal', q.x, q.y, 'trapped');
        seqRipple(plan, q.x, q.y, p.side === 'tribunal' ? 'seaborn' : 'tribunal');
        if (ctx.actorBefore && p.id === ctx.actorBefore.id && plan.fxKind === 'move') plan.fxKind = 'trapped';
        plan.hitstopMs = Math.max(plan.hitstopMs, 40);
        seqTag(plan, 'trapped'); seqTag(plan, 'hitstop');
      } else if (p.trappedUntil >= 0 && q.trappedUntil < 0) {
        seqFloater(plan, '解除受困', q.side, q.x, q.y, 'rescue');
        seqTag(plan, 'rescue');
      }
      if (!p.traitUsed && q.traitUsed) {
        seqFloater(plan, '免疫抵消', q.side, q.x, q.y, 'immune');
        seqRipple(plan, q.x, q.y, q.side);
        seqTag(plan, 'immune');
      }
      if (!p.marked && q.marked) {
        seqFloater(plan, '標記', plan.actorSide, q.x, q.y, 'mark');
        seqTag(plan, 'mark');
      }
      if (p.type === 'king' && !p.shield && q.shield) {
        seqFloater(plan, '護盾恢復', q.side, q.x, q.y, 'shield');
        seqRipple(plan, q.x, q.y, q.side);
        seqTag(plan, 'shield-restore');
      }
    }
  },
});

// 技能 / 判令卡：橫幅（技能名＋陣營語言）＋註冊表特效；焦點落在目標。
registerSeqBeatRule({
  id: 'skill-card',
  apply(ctx, plan) {
    if (ctx.event.kind === 'skill' && ctx.actorBefore) {
      const def = SKILL_DEFS[ctx.actorBefore.side][ctx.actorBefore.type];
      const reg = SEQ_SKILL_FX[ctx.actorBefore.side + '-' + ctx.actorBefore.type] || { fx: 'skill' };
      plan.kind = 'skill'; plan.fxKind = reg.fx; plan.fxSkill = ctx.actorBefore.type;
      plan.originX = ctx.actorBefore.x; plan.originY = ctx.actorBefore.y;
      const tp = ctx.event.targetPieceId ? ctx.beforeById.get(ctx.event.targetPieceId) : null;
      plan.destX = ctx.event.targetX ?? (tp ? tp.x : ctx.actorBefore.x);
      plan.destY = ctx.event.targetY ?? (tp ? tp.y : ctx.actorBefore.y);
      plan.focusX = plan.destX; plan.focusY = plan.destY;
      seqBanner(plan, (plan.actorSide === 'tribunal' ? 'TRIBUNAL SKILL' : 'SEABORN SKILL'),
        PIECE_NAMES[plan.actorSide][ctx.actorBefore.type] + '「' + def.name + '」', plan.actorSide);
      if (reg.floater) seqFloater(plan, reg.floater, plan.actorSide, plan.focusX, plan.focusY, 'skill');
      seqTag(plan, 'skill');
    } else if (ctx.event.kind === 'card') {
      const def = CARD_DEFS.find((d) => d.id === (ctx.event as { cardId: string }).cardId);
      const reg = SEQ_CARD_FX[(ctx.event as { cardId: string }).cardId] || { fx: 'card' };
      plan.kind = 'card'; plan.fxKind = reg.fx;
      const king = ctx.before.pieces.find((p) => p.alive && p.side === plan.actorSide && p.type === 'king');
      plan.originX = king ? king.x : null; plan.originY = king ? king.y : null;
      const tp = ctx.event.targetPieceId ? ctx.beforeById.get(ctx.event.targetPieceId) : null;
      plan.destX = ctx.event.targetX ?? (tp ? tp.x : plan.originX);
      plan.destY = ctx.event.targetY ?? (tp ? tp.y : plan.originY);
      if (plan.destX !== null && plan.destY !== null) { plan.focusX = plan.destX; plan.focusY = plan.destY; }
      seqBanner(plan, plan.actorSide === 'tribunal' ? 'TRIBUNAL DECREE' : 'SEABORN DECREE',
        '判令卡「' + (def ? def.name : '判令') + '」', plan.actorSide);
      if (reg.floater) seqFloater(plan, reg.floater, plan.actorSide, plan.focusX, plan.focusY, 'skill');
      seqTag(plan, 'card');
    }
  },
});

// 領地波紋 / 潮汐推進 / 領地預告 / 滿潮決戰（技能與判令卡內含回合結束，
// 潮汐與滿潮可能在同一步發生，併入同一步預算不另開一步）。
registerSeqBeatRule({
  id: 'tide-late',
  apply(ctx, plan) {
    const changed: { x: number; y: number; side: Side }[] = [];
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
      if (ctx.before.terrain[y][x] === ctx.after.terrain[y][x]) continue;
      const t = ctx.after.terrain[y][x];
      if (t !== 'normal') changed.push({ x, y, side: t === 'light' ? 'tribunal' : 'seaborn' });
    }
    for (const c of changed) seqRipple(plan, c.x, c.y, c.side);
    if (changed.length) {
      seqTag(plan, 'territory');
      if (ctx.event.kind !== 'move' || plan.kind === 'shieldbreak') {
        seqFloater(plan, '領地推進', changed[0].side, changed[0].x, changed[0].y, 'territory');
      }
      if (ctx.event.kind === 'endTurn') {
        plan.kind = 'tide'; plan.fxKind = 'tide';
        plan.focusX = changed[0].x; plan.focusY = changed[0].y;
        plan.originX = changed[0].x; plan.originY = changed[0].y;
        plan.destX = changed[0].x; plan.destY = changed[0].y;
        seqBanner(plan, changed[0].side === 'tribunal' ? 'LANTERN ADVANCE' : 'TIDE ADVANCE',
          changed[0].side === 'tribunal' ? '燈火推進' : '潮汐推進', changed[0].side);
        seqTag(plan, 'tide');
      }
    }
    const tideBefore = ctx.before.pendingTide;
    const tideAfter = ctx.after.pendingTide;
    if (tideAfter && (!tideBefore || tideBefore.x !== tideAfter.x || tideBefore.y !== tideAfter.y)) {
      seqRipple(plan, tideAfter.x, tideAfter.y, tideAfter.side);
      seqFloater(plan, '領地預告', tideAfter.side, tideAfter.x, tideAfter.y, 'territory');
      seqTag(plan, 'tide-warn');
    }
    if (ctx.lateCrossed) {
      plan.screenFxKind = 'tide-surge'; plan.shake = plan.shake === 'none' ? 'sm' : plan.shake;
      seqBanner(plan, 'FULL TIDE', '滿潮決戰—護盾消散', 'seaborn');
      for (const p of ctx.before.pieces) {
        const q = ctx.afterById.get(p.id);
        if (p.type === 'king' && p.shield && q && !q.shield) {
          seqFloater(plan, '護盾消散', 'seaborn', p.x, p.y, 'break');
          plan.lateShields.push({ x: p.x, y: p.y, side: p.side });
        }
      }
      seqTag(plan, 'late-game');
    }
    if (ctx.after.winner && !ctx.before.winner && plan.kind !== 'corehit') {
      seqBanner(plan, 'ADJUDICATION', '拖局裁定', ctx.after.winner);
      seqTag(plan, 'adjudication');
    }
  },
});

// 資源浮動字：行動方增益（+N 燈火/潮力）；技能/判令卡成本不跳字（橫幅已說明），
// 對手損失（奪取/艾麗妮倒下）跳在對手核心。
registerSeqBeatRule({
  id: 'resources',
  apply(ctx, plan) {
    for (const side of ['tribunal', 'seaborn'] as Side[]) {
      const delta = ctx.after.resources[side] - ctx.before.resources[side];
      if (!delta) continue;
      const label = resourceLabel(side);
      if (delta > 0) {
        seqFloater(plan, '+' + delta + ' ' + label, side, plan.focusX, plan.focusY, 'resource');
        seqTag(plan, 'resource');
      } else if (side !== plan.actorSide) {
        const king = ctx.after.pieces.find((p) => p.alive && p.side === side && p.type === 'king');
        seqFloater(plan, delta + ' ' + label, plan.actorSide, king ? king.x : plan.focusX, king ? king.y : plan.focusY, 'resource');
        seqTag(plan, 'resource');
      }
    }
  },
});


// 立繪切入（Phase 4）：關鍵事件才規劃 cutin 資料，優先序 勝利 > 艾麗妮倒下
// > 艾麗妮被擊退 > 破核心護盾 > 獵手嗜血連跳（被動連跳/技能皆是）> 艾麗妮技能。
// 是否顯示/精簡/關閉由 presentation 依設定與特效等級決定；浮動字在此補齊
// 連跳/擊退（cutin 關閉時仍可讀），其餘浮動字由既有規則涵蓋（見稽核）。
registerSeqBeatRule({
  id: 'cutin',
  apply(ctx, plan) {
    const queenBefore = ctx.before.pieces.find((p) => p.side === 'tribunal' && p.type === 'queen');
    const queenAfter = queenBefore ? ctx.afterById.get(queenBefore.id) : null;
    const irenePushed = !!(queenBefore && queenAfter && queenBefore.alive && queenAfter.alive &&
      (queenBefore.x !== queenAfter.x || queenBefore.y !== queenAfter.y) &&
      plan.actorSide === 'seaborn');
    const hunterChain = plan.actorSide === 'seaborn' && ctx.actorBefore?.type === 'knight' &&
      ((ctx.event.kind === 'move' && ctx.event.extraToX !== undefined) || ctx.event.kind === 'skill');
    if (hunterChain) {
      seqFloater(plan, '嗜血連跳', 'seaborn', plan.focusX, plan.focusY, 'skill');
      seqTag(plan, 'hunter-chain');
    }
    if (irenePushed && queenAfter) {
      seqFloater(plan, '艾麗妮被擊退', 'seaborn', queenAfter.x, queenAfter.y, 'trapped');
      seqTag(plan, 'irene-pushed');
    }
    const set = (id: string, side: Side, type: string, title: string, subtitle: string, voice: string): void => {
      plan.cutin = { id, side, type, title, subtitle, voice };
      seqTag(plan, 'cutin'); seqTag(plan, 'cutin-' + id);
    };
    if (ctx.after.winner === 'tribunal' && !ctx.before.winner) {
      set('victory', 'tribunal', 'queen', '滿潮退去', '艾麗妮勝利 — 提燈未熄', 'win');
    } else if (plan.tags.includes('irene-down')) {
      set('irene-down', 'tribunal', 'queen', '艾麗妮倒下', '提燈託付 — 繼續前進', 'ireneDown');
    } else if (irenePushed) {
      set('irene-pushed', 'tribunal', 'queen', '艾麗妮被擊退', '細劍未折 — 重整陣線', 'trapped');
    } else if (plan.tags.includes('shieldbreak') && ctx.actorBefore) {
      const core = ctx.before.pieces.find((p) => p.alive && p.type === 'king' && p.side !== plan.actorSide);
      set('shieldbreak', plan.actorSide, ctx.actorBefore.type, '護盾碎裂',
        (core ? PIECE_NAMES[core.side][core.type] : '核心') + '護盾已破 — 就是現在', 'breakShield');
    } else if (hunterChain) {
      set('hunter-chain', 'seaborn', 'knight', '嗜血連跳', '獵手「嗜血連跳」', 'threat');
    } else if (ctx.event.kind === 'skill' && plan.actorSide === 'tribunal' && ctx.actorBefore?.type === 'queen') {
      set('irene-skill', 'tribunal', 'queen', '細劍與手炮', '艾麗妮「細劍與手炮」', 'skill');
    }
  },
});

// ---- 音效 cue 註冊表：tag/kind -> (相位, 音效, 優先序)。每相位取最高優先
// 一聲（impact 主聲 + settle 餘韻），新後果加一列即可，不改規劃核心。
// 相位對齊：anticipation=起手、glide=滑行/揮擊、impact=命中頓幀、settle=波紋。
interface SeqAudioCueRule {
  phase: string; priority: number;
  when: (plan: SeqPlan) => boolean;
  sound: (plan: SeqPlan) => string;
}
const SEQ_AUDIO_CUES: SeqAudioCueRule[] = [
  { phase: 'anticipation', priority: 30, when: (p) => p.kind === 'skill',
    sound: (p) => p.actorSide === 'seaborn' ? 'pressure' : 'lantern' },
  { phase: 'anticipation', priority: 20, when: (p) => p.kind === 'card', sound: () => 'card' },
  { phase: 'glide', priority: 30, when: (p) => p.glides.length > 0 &&
      (p.tags.includes('capture') || p.tags.includes('shieldbreak') || p.tags.includes('corehit')),
    sound: () => 'blade' },
  { phase: 'glide', priority: 20, when: (p) => p.glides.length > 0, sound: () => 'slide' },
  { phase: 'impact', priority: 90, when: (p) => p.tags.includes('shieldbreak'), sound: () => 'shieldbreak' },
  { phase: 'impact', priority: 85, when: (p) => p.tags.includes('corehit'), sound: () => 'corehit' },
  { phase: 'impact', priority: 80, when: (p) => p.tags.includes('capture'), sound: () => 'capture' },
  { phase: 'impact', priority: 70, when: (p) => p.kind === 'skill',
    sound: (p) => p.actorSide === 'seaborn' ? 'skill-seaborn' : 'skill-tribunal' },
  { phase: 'impact', priority: 60, when: (p) => p.kind === 'card', sound: () => 'ui-confirm' },
  { phase: 'impact', priority: 55, when: (p) => p.kind === 'tide', sound: () => 'tide' },
  { phase: 'impact', priority: 50, when: (p) => p.tags.includes('promotion'), sound: () => 'promotion' },
  { phase: 'impact', priority: 45, when: (p) => p.tags.includes('summon'), sound: () => 'summon' },
  { phase: 'impact', priority: 40, when: (p) => p.tags.includes('trapped'),
    sound: (p) => p.trappedSide === 'seaborn' ? 'trapped-light' : 'trapped-sea' },
  { phase: 'impact', priority: 30, when: (p) => p.glides.length > 0, sound: () => 'land' },
  { phase: 'settle', priority: 90, when: (p) => p.tags.includes('late-game'), sound: () => 'fulltide' },
  { phase: 'settle', priority: 70, when: (p) => p.tags.includes('trapped') &&
      p.audioCues.some((c) => c.phase === 'impact' && c.sound !== 'trapped-sea' && c.sound !== 'trapped-light'),
    sound: (p) => p.trappedSide === 'seaborn' ? 'trapped-light' : 'trapped-sea' },
  { phase: 'settle', priority: 60, when: (p) => p.tags.includes('trapped'),
    sound: () => 'chain' }, // 受困鎖鏈收緊餘韻（impact 已播受困主聲時）
  { phase: 'settle', priority: 50, when: (p) => p.tags.includes('rescue') ||
      p.tags.includes('immune') || p.tags.includes('shield-restore'), sound: () => 'rescue' },
  { phase: 'settle', priority: 40, when: (p) => p.tags.includes('territory') && p.kind !== 'tide',
    sound: () => 'territory' },
];
function seqDeriveAudioCues(plan: SeqPlan): void {
  for (const phase of ['anticipation', 'glide', 'impact', 'settle']) {
    let best: SeqAudioCueRule | null = null;
    for (const rule of SEQ_AUDIO_CUES) {
      if (rule.phase !== phase) continue;
      // settle 的受困餘韻規則需先看 impact 結果，故依相位順序推導。
      if (rule.when(plan) && (!best || rule.priority > best.priority)) best = rule;
    }
    if (best) plan.audioCues.push({ phase, sound: best.sound(plan), priority: best.priority });
  }
}

/** 規劃一步演出：套用註冊規則，組時間軸並強制 ≤ SEQ_BUDGET_MS。 */
function seqPlanStep(before: GameState, event: GameEvent, after: GameState, readable: boolean): SeqPlan {
  const beforeById = new Map(before.pieces.map((p) => [p.id, p]));
  const afterById = new Map(after.pieces.map((p) => [p.id, p]));
  const actorId = event.kind === 'move' || event.kind === 'skill' ? event.pieceId : null;
  const actorBefore = actorId ? beforeById.get(actorId) || null : null;
  const actorAfter = actorId ? afterById.get(actorId) || null : null;
  const lateRound = lateGameRoundFor(before.difficulty);
  const ctx: SeqCtx = {
    before, event, after, readable, actorBefore, actorAfter, beforeById, afterById,
    lateCrossed: before.round < lateRound && after.round >= lateRound,
  };
  const plan: SeqPlan = {
    kind: event.kind, actorSide: before.turn, actorType: actorBefore ? actorBefore.type : '',
    readable, originX: null, originY: null, destX: null, destY: null,
    focusX: actorBefore ? actorBefore.x : 4, focusY: actorBefore ? actorBefore.y : 4,
    glides: [], victim: null, summons: [], floaters: [], ripples: [],
    banner: null, arrow: false, fxKind: event.kind === 'endTurn' ? 'tide' : event.kind,
    fxSkill: '', hitstopMs: 0, shake: 'none', screenFxKind: null,
    tags: [event.kind], phases: [], totalMs: 0, empty: false,
    audioCues: [], audioFired: new Set<string>(), trappedSide: null,
    turnIndex: before.turnIndex, round: before.round,
    trail: null, cutin: null, lateShields: [],
  };
  for (const rule of SEQ_BEAT_RULES) rule.apply(ctx, plan);
  // 對手/AI/觀戰/回放可讀性：起點→終點軌跡箭頭（自己操作不畫，避免遮擋判讀）。
  plan.arrow = readable && plan.originX !== null && plan.destX !== null &&
    (plan.originX !== plan.destX || plan.originY !== plan.destY) &&
    (plan.glides.length > 0 || event.kind === 'skill' || event.kind === 'card');
  if (plan.arrow) seqTag(plan, 'arrow');
  // Phase 4 常駐軌跡：與演出箭頭同源，但生命週期獨立（presentation 保存，
  // 直到己方開始操作才淡出）。自己操作 readable=false，不產生軌跡段。
  if (plan.arrow && plan.originX !== null && plan.originY !== null &&
      plan.destX !== null && plan.destY !== null) {
    const glide = plan.glides.find((g) => g.viaX !== null && g.viaY !== null);
    plan.trail = {
      kind: event.kind, side: plan.actorSide,
      fromX: plan.originX, fromY: plan.originY, toX: plan.destX, toY: plan.destY,
      viaX: glide ? glide.viaX : null, viaY: glide ? glide.viaY : null,
    };
    seqTag(plan, 'trail');
  }
  seqTag(plan, 'particles');
  // 無後果的結束回合不佔演出時間（節奏停頓已含在前一步 settle）。
  plan.empty = event.kind === 'endTurn' && plan.kind === 'endTurn' &&
    !plan.floaters.length && !plan.ripples.length && !plan.banner && !plan.glides.length;
  const hasGlide = plan.glides.length > 0;
  const phases = [
    { name: 'anticipation', ms: plan.banner ? 140 : readable ? 110 : 70 },
    { name: hasGlide ? 'glide' : 'effect', ms: hasGlide ? (plan.kind === 'shieldbreak' ? 240 : 280) : 260 },
    { name: 'hitstop', ms: plan.hitstopMs },
    { name: 'impact', ms: plan.kind === 'corehit' ? 220 : 190 },
    { name: 'settle', ms: readable ? 140 : 90 },
  ].filter((p) => p.ms > 0);
  let total = phases.reduce((s, p) => s + p.ms, 0);
  if (total > SEQ_BUDGET_MS) {
    // 預算縮放：頓幀保底 40ms，其餘等比壓縮，總長不超預算。
    const hit = phases.find((p) => p.name === 'hitstop');
    const hitMs = hit ? Math.max(40, hit.ms) : 0;
    const rest = total - (hit ? hit.ms : 0);
    const scale = (SEQ_BUDGET_MS - hitMs) / Math.max(1, rest);
    for (const p of phases) p.ms = p.name === 'hitstop' ? hitMs : Math.max(30, Math.round(p.ms * scale));
    total = phases.reduce((s, p) => s + p.ms, 0);
    while (total > SEQ_BUDGET_MS) {
      const p = phases.reduce((a, b) => (b.ms > a.ms ? b : a));
      p.ms -= 10; total -= 10;
    }
  }
  plan.phases = phases;
  plan.totalMs = total;
  seqDeriveAudioCues(plan);
  return plan;
}
