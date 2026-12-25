// 《審判庭棋局》零猜測戰術預覽核心（階段 D）。
// Pure trial computation: every preview runs the engine's pure apply*
// functions on the current state and diffs before/after. The real game
// state is never mutated (applyMove/applySkill/applyCard clone first),
// so hovering a destination cannot change the game. No DOM here: the web
// layer (web/modules/preview.ts) renders ghosts/arrows/badges from this
// data, and unit tests import this file directly with setup scenarios.
import {
  BALANCE, CARD_COST, CARD_DEFS, PIECE_NAMES, RESOURCE_CAP, SKILL_DEFS, applyCard, applyLegalMove, applySkill,
  getPiece, hostileTerrain, lateGameRoundFor, legalCards, legalMoves, legalSkills,
  otherSide, willBeTrapped,
} from './engine.ts';
import type {
  CardAction, GameState, Move, Piece, Side, SkillAction, Terrain,
} from './engine.ts';

export interface PvChip { cls: string; text: string }
export interface PvGhost {
  pieceId: string; side: Side; type: Piece['type']; trait: Piece['trait'];
  fromX: number; fromY: number; toX: number; toY: number;
  kind: 'move' | 'push' | 'swap' | 'summon' | 'castle' | 'ally';
  label: string;
}
export interface PvTrap {
  pieceId: string; name: string; side: Side; x: number; y: number;
  outcome: 'trapped' | 'negated' | 'rescued' | 'already';
  reason: string; turns: number;
}
export interface PvThreat {
  x: number; y: number; victimId: string; victimName: string;
  attackerId: string; attackerName: string; fromX: number; fromY: number;
  shieldBreak: boolean;
}
export interface PvTerrainChange { x: number; y: number; from: Terrain; to: Terrain }
export interface TacticalPreview {
  kind: 'move' | 'skill' | 'card';
  title: string;
  chips: PvChip[];
  lines: string[];
  ghosts: PvGhost[];
  traps: PvTrap[];
  threats: PvThreat[];
  terrainChanges: PvTerrainChange[];
  rangeCells: { x: number; y: number }[];
  focusCell: { x: number; y: number } | null;
  summary: string;
}

const pvCoord = (x: number, y: number): string => 'abcdefgh'[x] + (8 - y);
const pvName = (p: Piece): string => PIECE_NAMES[p.side][p.type];
const TERRAIN_ZH: Record<Terrain, string> = { light: '燈光', sea: '海水', normal: '石板' };
/** Engine labels embed raw "x,y"; show chess coordinates instead. */
function pvDisplayLabel(label: string): string {
  return label.replace(/\b([0-7]),([0-7])\b/g, (_m, x, y) => pvCoord(Number(x), Number(y)));
}

/**
 * Enemy recapture threats on the defender's pieces, computed with the
 * engine's own legalMoves for the enemy side on the trial state.
 * Trapped enemy pieces are excluded by legalMoves itself; a shielded
 * core shows as a shield-break threat, not a kill. Skill push/pull
 * follow-ups are NOT included (callers state that assumption in text).
 */
export function previewThreatsAfter(after: GameState, defender: Side): PvThreat[] {
  if (after.winner || after.phase === 'over') return [];
  const enemy = otherSide(defender);
  const seen = new Set<string>();
  const threats: PvThreat[] = [];
  for (const m of legalMoves(after, enemy)) {
    if (!m.captureId) continue;
    const victim = getPiece(after, m.captureId);
    const attacker = getPiece(after, m.pieceId);
    if (!victim || !attacker || victim.side !== defender) continue;
    const key = victim.id + '|' + attacker.id;
    if (seen.has(key)) continue; // promotion / hunter-extra variants
    seen.add(key);
    threats.push({
      x: victim.x, y: victim.y, victimId: victim.id, victimName: pvName(victim),
      attackerId: attacker.id, attackerName: pvName(attacker),
      fromX: attacker.x, fromY: attacker.y,
      shieldBreak: victim.type === 'king' && victim.shield,
    });
  }
  const rank = (t: PvThreat): number => {
    const v = getPiece(after, t.victimId);
    const values: Record<Piece['type'], number> = { pawn: 1, knight: 3, bishop: 3, rook: 5, queen: 9, king: 99 };
    return v ? values[v.type] : 0;
  };
  return threats.sort((a, b) => rank(b) - rank(a));
}

interface PvDiffOpts {
  actorSide: Side;
  actorId: string | null;
  targetId: string | null;
  threatLine: string;
}

function pvDiff(before: GameState, after: GameState, opts: PvDiffOpts): {
  chips: PvChip[]; ghosts: PvGhost[]; traps: PvTrap[];
  threats: PvThreat[]; terrainChanges: PvTerrainChange[];
} {
  const chips: PvChip[] = [];
  const ghosts: PvGhost[] = [];
  const traps: PvTrap[] = [];
  const beforeById = new Map(before.pieces.map((p) => [p.id, p]));

  // --- displaced / summoned pieces -> ghosts with final landing cells ---
  const displaced = after.pieces.filter((p) => {
    if (!p.alive) return false;
    const b = beforeById.get(p.id);
    return !b || b.x !== p.x || b.y !== p.y || b.type !== p.type;
  });
  const swapped = new Set<string>();
  for (const p of displaced) {
    const b = beforeById.get(p.id);
    if (!b) continue;
    const partner = displaced.find((q) => {
      const qb = beforeById.get(q.id);
      return q.id !== p.id && qb && qb.x === p.x && qb.y === p.y && b.x === q.x && b.y === q.y;
    });
    if (partner) { swapped.add(p.id); swapped.add(partner.id); }
  }
  for (const p of displaced) {
    const b = beforeById.get(p.id);
    if (!b) {
      ghosts.push({
        pieceId: p.id, side: p.side, type: p.type, trait: p.trait,
        fromX: p.x, fromY: p.y, toX: p.x, toY: p.y, kind: 'summon',
        label: '召喚落點：' + pvName(p) + ' ' + pvCoord(p.x, p.y),
      });
      continue;
    }
    const kind: PvGhost['kind'] = swapped.has(p.id) ? 'swap'
      : p.id === opts.actorId ? 'move'
      : p.side !== opts.actorSide ? 'push'
      : (b.type === 'rook' && opts.actorId && getPiece(before, opts.actorId)?.type === 'king') ? 'castle'
      : 'ally';
    const verb = kind === 'swap' ? '交換至' : kind === 'push' ? '被推/拉至'
      : kind === 'castle' ? '易位至' : kind === 'ally' ? '位移至' : '最終落點';
    ghosts.push({
      pieceId: p.id, side: p.side, type: p.type, trait: p.trait,
      fromX: b.x, fromY: b.y, toX: p.x, toY: p.y, kind,
      label: pvName(p) + ' ' + pvCoord(b.x, b.y) + ' ' + verb + ' ' + pvCoord(p.x, p.y),
    });
    if (b.type !== p.type) {
      chips.push({ cls: 'pv-chip-grow', text: (p.side === 'seaborn' && b.type === 'pawn' ? '進化：' : '升變：') + PIECE_NAMES[p.side][b.type] + '→' + pvName(p) });
    }
  }
  if (ghosts.length) {
    chips.push({ cls: 'pv-chip-final', text: '最終落點：' + ghosts.map((g) => g.label).join('；') });
  }

  // --- captures / shield / winner ---
  const lateTransition = before.round < lateGameRoundFor(before.difficulty)
    && after.round >= lateGameRoundFor(after.difficulty);
  for (const p of after.pieces) {
    const b = beforeById.get(p.id);
    if (!b) continue;
    if (b.alive && !p.alive) {
      chips.push({ cls: 'pv-chip-capture', text: '吃子：' + pvName(p) + ' ' + pvCoord(b.x, b.y) + ' 被吃' });
      if (p.side === 'tribunal' && p.type === 'queen') {
        chips.push({ cls: 'pv-chip-warn', text: '艾麗妮倒下：燈火 -2（已計入下方資源變化）' });
      }
    }
    if (b.alive && p.alive && b.type === 'king' && b.shield !== p.shield && !lateTransition) {
      chips.push(p.shield
        ? { cls: 'pv-chip-shield', text: '護盾恢復：' + pvName(p) + ' 核心護盾回來了' }
        : { cls: 'pv-chip-shield', text: '破盾：' + pvName(p) + ' 護盾碎裂，攻擊者停在原地不前進' });
    }
    if (b.alive && p.alive && !b.marked && p.marked) {
      chips.push({ cls: 'pv-chip-warn', text: '標記：' + pvName(p) + ' 被標記（被吃額外 +1 資源、受困加倍）' });
    }
  }
  if (lateTransition) {
    chips.push({ cls: 'pv-chip-warn', text: '滿潮決戰開始：雙方核心護盾消散且無法恢復' });
  }
  if (after.winner && !before.winner) {
    chips.push({
      cls: 'pv-chip-win',
      text: after.winner === opts.actorSide
        ? '本步直接獲勝：' + (after.endReason || '擊破核心')
        : '對局結束：' + (after.endReason || ''),
    });
  }

  // --- trap outcomes: trapped / negated (brave, guardian, formation) / rescued ---
  // A negation is visible in the trial state as a traitUsed flip; attribute
  // it in the engine's own order (brave self -> guardian ally -> pawn
  // formation) so the preview names the exact reason, never a guess.
  const flips = after.pieces.filter((p) => {
    const b = beforeById.get(p.id);
    return b && !b.traitUsed && p.traitUsed;
  });
  const usedFlips = new Set<string>();
  for (const p of after.pieces) {
    const b = beforeById.get(p.id);
    if (!b || !p.alive) continue;
    if (b.trappedUntil >= 0 && p.trappedUntil === -1) {
      traps.push({
        pieceId: p.id, name: pvName(p), side: p.side, x: p.x, y: p.y,
        outcome: 'rescued', reason: '解除受困', turns: 0,
      });
      chips.push({ cls: 'pv-chip-safe', text: '解除受困：' + pvName(p) + ' ' + pvCoord(p.x, p.y) + ' 下回合可行動' });
      continue;
    }
    const hostile = after.terrain[p.y][p.x] === hostileTerrain(p.side);
    const moved = b.x !== p.x || b.y !== p.y;
    const covered = before.terrain[p.y][p.x] !== after.terrain[p.y][p.x];
    const wasTrapped = willBeTrapped(before, b);
    const nowTrapped = willBeTrapped(after, p);
    if (nowTrapped && (!wasTrapped || p.trappedUntil > b.trappedUntil)) {
      const nextOwn = p.side === after.turn ? after.turnIndex : after.turnIndex + 1;
      const turns = Math.max(1, Math.round((p.trappedUntil - nextOwn) / 2) + 1);
      traps.push({
        pieceId: p.id, name: pvName(p), side: p.side, x: p.x, y: p.y,
        outcome: 'trapped', reason: '落入' + TERRAIN_ZH[after.terrain[p.y][p.x]], turns,
      });
      chips.push({
        cls: 'pv-chip-trap',
        text: '受困：' + pvName(p) + ' 落入' + TERRAIN_ZH[after.terrain[p.y][p.x]] + ' ' + pvCoord(p.x, p.y)
          + (turns >= 2 ? '，受困兩回合（標記加倍）' : '，下個' + (p.side === opts.actorSide ? '我方' : '對方') + '回合不能移動/技能'),
      });
      continue;
    }
    if (!hostile || !(moved || covered || p.id === opts.targetId)) continue;
    if (wasTrapped && nowTrapped) {
      traps.push({
        pieceId: p.id, name: pvName(p), side: p.side, x: p.x, y: p.y,
        outcome: 'already', reason: '原已受困，不疊加', turns: 1,
      });
      chips.push({ cls: 'pv-chip-trap', text: '受困不疊加：' + pvName(p) + ' 原已受困，仍跳過下回合' });
      continue;
    }
    // Hostile landing but not trapped -> an immunity must have fired.
    const selfFlip = flips.find((f) => f.id === p.id && !usedFlips.has(f.id));
    const guardianFlip = flips.find((f) => f.id !== p.id && !usedFlips.has(f.id)
      && f.side === p.side && f.trait === 'guardian'
      && Math.abs(f.x - p.x) <= 1 && Math.abs(f.y - p.y) <= 1);
    let reason = '';
    if (selfFlip && p.trait === 'brave') { reason = '勇敢特性抵消（一次性，本次消耗）'; usedFlips.add(selfFlip.id); }
    else if (guardianFlip) { reason = '相鄰友軍 ' + pvName(guardianFlip) + ' 的守護抵消（一次性，本次消耗）'; usedFlips.add(guardianFlip.id); }
    else if (selfFlip && p.side === 'tribunal' && p.type === 'pawn') { reason = '守夜人結陣抵消（相鄰有友軍，一次性，本次消耗）'; usedFlips.add(selfFlip.id); }
    if (reason) {
      traps.push({
        pieceId: p.id, name: pvName(p), side: p.side, x: p.x, y: p.y,
        outcome: 'negated', reason, turns: 0,
      });
      chips.push({
        cls: 'pv-chip-negated',
        text: '免疫抵消：' + pvName(p) + ' 落入' + TERRAIN_ZH[after.terrain[p.y][p.x]] + ' ' + pvCoord(p.x, p.y)
          + ' 不受困 — ' + reason,
      });
    }
  }
  // Safe-landing chips for every ghost without a trap outcome (zero guess:
  // say explicitly that the landing square does not trap).
  for (const g of ghosts) {
    if (traps.some((t) => t.pieceId === g.pieceId)) continue;
    const terrain = after.terrain[g.toY][g.toX];
    chips.push({
      cls: 'pv-chip-safe',
      text: (g.side === opts.actorSide ? '落點安全：' : '對手落點：') + pvName(getPiece(after, g.pieceId) as Piece)
        + ' ' + pvCoord(g.toX, g.toY) + ' ' + TERRAIN_ZH[terrain] + '，不受困',
    });
  }

  // --- terrain / tide forecast ---
  const terrainChanges: PvTerrainChange[] = [];
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      if (before.terrain[y][x] !== after.terrain[y][x]) {
        terrainChanges.push({ x, y, from: before.terrain[y][x], to: after.terrain[y][x] });
      }
    }
  }
  for (const c of terrainChanges) {
    chips.push({
      cls: 'pv-chip-terrain',
      text: '領地：' + pvCoord(c.x, c.y) + ' ' + TERRAIN_ZH[c.from] + '→' + TERRAIN_ZH[c.to],
    });
  }
  const tideBefore = before.pendingTide ? before.pendingTide.x + ',' + before.pendingTide.y : '';
  const tideAfter = after.pendingTide ? after.pendingTide.x + ',' + after.pendingTide.y : '';
  if (tideAfter && tideAfter !== tideBefore && after.pendingTide) {
    chips.push({
      cls: 'pv-chip-terrain',
      text: '領地預告：下一輪 ' + pvCoord(after.pendingTide.x, after.pendingTide.y)
        + ' 將向' + (after.pendingTide.side === 'tribunal' ? '燈光' : '海水') + '推進',
    });
  }

  // --- resources (net, after cost and every gain) ---
  for (const side of ['tribunal', 'seaborn'] as Side[]) {
    const delta = after.resources[side] - before.resources[side];
    if (delta !== 0) {
      chips.push({
        cls: 'pv-chip-resource',
        text: (side === 'tribunal' ? '燈火' : '潮力') + ' ' + before.resources[side] + '→' + after.resources[side]
          + '（' + (delta > 0 ? '+' : '') + delta + '）',
      });
    }
  }

  // --- enemy recapture threats on the trial state ---
  const threats = previewThreatsAfter(after, opts.actorSide);
  if (!after.winner) {
    if (threats.length) {
      chips.push({
        cls: 'pv-chip-threat',
        text: '反吃威脅：' + threats.map((t) => t.victimName + ' ' + pvCoord(t.x, t.y)
          + ' ← ' + t.attackerName + ' ' + pvCoord(t.fromX, t.fromY)
          + (t.shieldBreak ? '（破盾）' : '')).join('；'),
      });
    } else {
      chips.push({ cls: 'pv-chip-safe', text: '無反吃威脅：敵方下回合移動吃不到我方任何棋子' });
    }
  }
  void opts.threatLine;
  return { chips, ghosts, traps, threats, terrainChanges };
}

function pvFinish(
  kind: TacticalPreview['kind'], title: string, lines: string[],
  diff: ReturnType<typeof pvDiff>, rangeCells: { x: number; y: number }[],
  focusCell: { x: number; y: number } | null, headChips: PvChip[] = [],
): TacticalPreview {
  const chips = [...headChips, ...diff.chips];
  return {
    kind, title, chips, lines,
    ghosts: diff.ghosts, traps: diff.traps, threats: diff.threats,
    terrainChanges: diff.terrainChanges, rangeCells, focusCell,
    summary: chips.slice(0, 3).map((c) => c.text).join('｜'),
  };
}

/**
 * Preview a move destination. `moves` are every legal variant landing on
 * that square (promotion choices / hunter extra-step choices); the trial
 * uses the base variant and the notes name the still-open choices.
 * Returns null for a stale/illegal variant instead of throwing.
 */
export function buildMovePreview(before: GameState, moves: Move[]): TacticalPreview | null {
  if (!moves.length) return null;
  const primary = moves.find((m) => m.extraToX === null && (!m.promoteTo || m.promoteTo === 'knight'))
    || moves.find((m) => m.extraToX === null) || moves[0];
  const piece = getPiece(before, primary.pieceId);
  if (!piece) return null;
  let after: GameState;
  try {
    // Ghost trial via the engine's pure applyLegalMove: real state untouched.
    after = applyLegalMove(before, primary);
  } catch { return null; }
  const lines = ['反吃評估：假設你放完技能或直接結束回合，算敵方下回合的移動吃子（不含敵方技能推/拉）。'];
  const rangeCells: { x: number; y: number }[] = [];
  const promos = moves.filter((m) => m.promoteTo);
  if (promos.length > 1) {
    lines.push('升變三選一（' + promos.map((m) => PIECE_NAMES[piece.side][m.promoteTo as Piece['type']]).join('／')
      + '）：落點與資源相同，預覽以' + PIECE_NAMES[piece.side][primary.promoteTo as Piece['type']] + '試算，點選後再選形態。');
  }
  const extras = moves.filter((m) => m.extraToX !== null);
  if (extras.length) {
    for (const m of extras) rangeCells.push({ x: m.extraToX as number, y: m.extraToY as number });
    lines.push('獵手連跳：吃子後可再步進至 ' + extras.map((m) => pvCoord(m.extraToX as number, m.extraToY as number)).join('／')
      + ' 或不連跳，點選後選擇；預覽先以不連跳試算。');
  }
  const victim = primary.captureId ? getPiece(before, primary.captureId) : null;
  const title = '移動預覽：' + pvName(piece) + ' ' + pvCoord(primary.fromX, primary.fromY)
    + '→' + pvCoord(primary.toX, primary.toY)
    + (victim ? ' 吃' + pvName(victim) : '') + (primary.castle ? ' 易位' : '');
  const diff = pvDiff(before, after, {
    actorSide: piece.side, actorId: piece.id, targetId: primary.captureId, threatLine: lines[0],
  });
  // Resource-change reasons, attributed from the before/after diff only.
  const resName = piece.side === 'tribunal' ? '燈火' : '潮力';
  const reasons: string[] = [];
  const afterPiece = getPiece(after, piece.id);
  if (victim && victim.type === 'king' && victim.shield) reasons.push('+' + BALANCE.shieldBreakResource + ' ' + resName + '（破盾）');
  else if (victim) {
    reasons.push('+1 ' + resName + '（吃子）');
    if (victim.marked) reasons.push('+1 ' + resName + '（標記）');
    if (piece.trait === 'keen') reasons.push('+1 ' + resName + '（敏銳）');
  }
  if (primary.promoteTo) reasons.push('+1 ' + resName + '（升變）');
  if (afterPiece && after.terrain[afterPiece.y][afterPiece.x] === hostileTerrain(piece.side)
    && !(victim && victim.type === 'king' && victim.shield)) {
    reasons.push('+' + BALANCE.hostileEntryResource + ' ' + resName + '（踏入敵對地板）');
  }
  if (reasons.length) {
    const capped = before.resources[piece.side] >= RESOURCE_CAP;
    diff.chips.push({ cls: 'pv-chip-resource', text: '資源變化：' + reasons.join('、')
      + (capped ? '（已達上限 ' + RESOURCE_CAP + '，超出不計）' : '') });
  }
  // Skill-phase outlook after this move: available skills or trap seal.
  if (after.phase === 'skill' && !after.winner) {
    const skills = legalSkills(after);
    const moverTrapped = !!afterPiece && willBeTrapped(after, afterPiece);
    if (moverTrapped) {
      diff.chips.push({ cls: 'pv-chip-trap', text: '技能封印：' + pvName(piece) + ' 受困，本回合不能放技能'
        + (skills.length ? '；其他友軍仍可放 ' + skills.length + ' 個技能' : '；無其他友軍可放技能，將直接結束回合') });
    } else if (skills.length) {
      const names = [...new Set(skills.map((s) => SKILL_DEFS[piece.side][(getPiece(after, s.pieceId) as Piece).type].name))];
      diff.chips.push({ cls: 'pv-chip-safe', text: '移動後技能可用：' + skills.length + ' 個（' + names.join('／') + '），任一友軍可放一次' });
    } else {
      diff.chips.push({ cls: 'pv-chip-warn', text: '移動後無技能可用（資源/冷卻不足），將結束回合' });
    }
  }
  return pvFinish('move', title, lines, diff, rangeCells, { x: primary.toX, y: primary.toY });
}

/** Preview one skill action: cost/cooldown, range, final landings, traps, threats. */
export function buildSkillPreview(before: GameState, action: SkillAction): TacticalPreview | null {
  const piece = getPiece(before, action.pieceId);
  if (!piece) return null;
  let after: GameState;
  try {
    after = applySkill(before, {
      kind: 'skill', pieceId: action.pieceId,
      targetPieceId: action.targetPieceId || undefined,
      targetX: action.targetX ?? undefined, targetY: action.targetY ?? undefined,
    });
  } catch { return null; }
  const def = SKILL_DEFS[piece.side][piece.type];
  const rangeCells: { x: number; y: number }[] = [];
  for (const a of legalSkills(before).filter((k) => k.pieceId === action.pieceId)) {
    if (a.targetX !== null && a.targetY !== null) rangeCells.push({ x: a.targetX, y: a.targetY });
    else if (a.targetPieceId) {
      const tp = getPiece(before, a.targetPieceId);
      if (tp) rangeCells.push({ x: tp.x, y: tp.y });
    }
  }
  const focus = action.targetX !== null && action.targetY !== null
    ? { x: action.targetX, y: action.targetY }
    : action.targetPieceId
      ? (() => { const tp = getPiece(before, action.targetPieceId); return tp ? { x: tp.x, y: tp.y } : null; })()
      : { x: piece.x, y: piece.y };
  const resource = piece.side === 'tribunal' ? '燈火' : '潮力';
  const head: PvChip[] = [{
    cls: 'pv-chip-cost',
    text: '成本 ' + resource + ' ' + action.cost + '（現有 ' + before.resources[piece.side] + '）· 冷卻 ' + action.cooldown + ' 回合',
  }];
  const lines = [
    '「' + def.name + '」' + def.desc + '。施放後結束本回合。影響範圍：棋盤高亮 '
      + rangeCells.length + ' 格為此技能全部可選目標，幽靈小人為最終落點。',
    '反吃評估：施放後即輪到敵方，算敵方下回合的移動吃子（不含敵方技能推/拉）。',
  ];
  const diff = pvDiff(before, after, {
    actorSide: piece.side, actorId: piece.id, targetId: action.targetPieceId, threatLine: lines[1],
  });
  return pvFinish('skill', '技能預覽：' + pvDisplayLabel(action.label), lines, diff, rangeCells, focus, head);
}

/** Preview one judgment-card action with the same zero-guess diff. */
export function buildCardPreview(before: GameState, action: CardAction): TacticalPreview | null {
  let after: GameState;
  try {
    after = applyCard(before, {
      kind: 'card', cardId: action.cardId,
      targetPieceId: action.targetPieceId || undefined,
      targetX: action.targetX ?? undefined, targetY: action.targetY ?? undefined,
    });
  } catch { return null; }
  const def = CARD_DEFS.find((d) => d.id === action.cardId);
  const rangeCells: { x: number; y: number }[] = [];
  for (const a of legalCards(before).filter((k) => k.cardId === action.cardId)) {
    if (a.targetX !== null && a.targetY !== null) rangeCells.push({ x: a.targetX, y: a.targetY });
    else if (a.targetPieceId) {
      const tp = getPiece(before, a.targetPieceId);
      if (tp) rangeCells.push({ x: tp.x, y: tp.y });
    }
  }
  const focus = action.targetX !== null && action.targetY !== null
    ? { x: action.targetX, y: action.targetY }
    : action.targetPieceId
      ? (() => { const tp = getPiece(before, action.targetPieceId); return tp ? { x: tp.x, y: tp.y } : null; })()
      : null;
  const resource = before.turn === 'tribunal' ? '燈火' : '潮力';
  const head: PvChip[] = [{
    cls: 'pv-chip-cost',
    text: '成本 ' + resource + ' ' + CARD_COST + '（現有 ' + before.resources[before.turn] + '）',
  }];
  const lines = [
    '「' + action.cardName + '」' + (def ? def.desc : '') + '。打出後結束本回合。影響範圍：棋盤高亮 '
      + rangeCells.length + ' 格為此卡全部可選目標，幽靈小人為最終落點。',
    '反吃評估：打出後即輪到敵方，算敵方下回合的移動吃子（不含敵方技能推/拉）。',
  ];
  const diff = pvDiff(before, after, {
    actorSide: before.turn, actorId: null, targetId: action.targetPieceId, threatLine: lines[1],
  });
  return pvFinish('card', '判令卡預覽：' + pvDisplayLabel(action.label), lines, diff, rangeCells, focus, head);
}
