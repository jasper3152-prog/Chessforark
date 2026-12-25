// Scoring AI shared by the web frontend, backend and balance simulator.
// Deterministic for a given (state, seed) whenever the node budget completes
// (the wall-clock cap is only a safety valve). Stage E search:
//   - negamax alpha-beta over full-turn outcomes (move + skill/card/end),
//     iterative deepening so a budget abort keeps the last completed depth;
//   - move ordering: core kill / shield break / MVV-LVA captures first,
//     then promotion, core pressure, terrain and history heuristic;
//   - quiescence search over captures + shield breaks + promotions at the
//     horizon, so a hanging queen or a shield break is never just past the
//     search edge (horizon effect);
//   - evaluation: material, shield, trapped/marked, skill-cooldown value,
//     territory (row-weighted), resources, core pressure/safety, advance;
//   - difficulty = depth + width + quiescence + personality weights
//     (aggression / territory / skill). Lower difficulties make bounded
//     "soft mistakes" (a near-best line within a centipawn window), never
//     the old random blunder that hung pieces for free.
// Time contract: every profile targets <100ms per turn on average; the hard
// wall-clock cap is profile.timeLimitMs (<=150ms) and the deterministic node
// budget (profile.maxNodes) normally stops the search well before it.
import type { CardAction, Difficulty, GameState, Move, Piece, PieceType, Side, SkillAction } from './engine.ts';
import type { AiStyleName } from './content.ts';
import {
  RESOURCE_CAP, applyEndTurn, applyEvent, applyLegalCard, applyLegalMove, applyLegalSkill,
  createGame, legalCards, lateGameRoundFor, legalMoves, legalSkills,
  otherSide, willBeTrapped,
} from './engine.ts';

const VALUES: Record<PieceType, number> = {
  pawn: 100, knight: 300, bishop: 320, rook: 560, queen: 1050, king: 100000,
};
const MATE = 1000000;

export interface AiPersonality {
  /** Core-pressure / capture appetite multiplier. */
  aggression: number;
  /** Territory (light vs sea) value multiplier. */
  territory: number;
  /** Skill-readiness value + willingness to cast multiplier. */
  skill: number;
}
const BALANCED: AiPersonality = { aggression: 1, territory: 1, skill: 1 };

/**
 * Named personality presets (Phase 6). A preset only reweights evaluation
 * and ordering; depth/width/node/time budgets still come from difficulty,
 * so swapping style never changes the per-turn time contract. Campaign
 * stages pick one via CampaignStage.aiStyle (content.ts); the style name
 * type lives in content.ts and is imported here as a type only (no cycle).
 *   balanced  均衡型     — reference weights.
 *   territory 鋪地壓制型 — territory/trap coverage first, less core diving.
 *   hunter    獵手斬殺型 — core pressure and captures first, cedes ground.
 *   skill     技能連招型 — values ready skills and casts far more readily.
 */
export const AI_PERSONALITIES: Record<AiStyleName, AiPersonality> = {
  balanced: { aggression: 1, territory: 1, skill: 1 },
  territory: { aggression: 0.9, territory: 1.45, skill: 1 },
  hunter: { aggression: 1.45, territory: 0.85, skill: 0.95 },
  skill: { aggression: 1, territory: 1.05, skill: 1.5 },
};

/**
 * Static evaluation from `side`'s perspective. Antisymmetric by construction
 * (evaluate(s, a) === -evaluate(s, b)) so negamax sign flips are exact even
 * with personality weights: weights scale both sides' terms equally.
 */
export function evaluate(state: GameState, side: Side, weights: AiPersonality = BALANCED): number {
  if (state.phase === 'over') {
    if (!state.winner) return 0;
    return state.winner === side ? MATE : -MATE;
  }
  const opp = otherSide(side);
  let score = 0;
  let ownKing: Piece | null = null;
  let enemyKing: Piece | null = null;
  for (const piece of state.pieces) {
    if (!piece.alive) continue;
    if (piece.type === 'king') {
      if (piece.side === side) ownKing = piece; else enemyKing = piece;
    }
  }
  const lateRamp = 1 + Math.min(3.0, Math.max(0, state.round - (lateGameRoundFor(state.difficulty) - 6)) * 0.25);
  for (const piece of state.pieces) {
    if (!piece.alive) continue;
    const sign = piece.side === side ? 1 : -1;
    let value = VALUES[piece.type];
    // A shield is roughly a minor piece: breaking one must be worth a tempo,
    // otherwise the AI rationally trades material forever and games adjudicate.
    if (piece.type === 'king' && piece.shield) value += 320;
    if (willBeTrapped(state, piece)) {
      value -= VALUES[piece.type] * 0.35 + 25;
      // Territory-trap coverage: a piece trapped ON the opponent's ground
      // is worth less again — the covering side owns the square, the rescue
      // must come to it, and the victim cannot even skill its way out.
      // Scaled by piece value (king capped at queen) and the territory
      // personality, so 鋪地壓制型 actively hunts these covers. Applied to
      // the piece's own value before the sign flip, so evaluation stays
      // exactly antisymmetric.
      if (state.terrain[piece.y][piece.x] === (piece.side === 'tribunal' ? 'sea' : 'light')) {
        value -= (Math.min(VALUES[piece.type], VALUES.queen) * 0.16 + 18) * weights.territory;
      }
    }
    if (piece.marked) value -= 45;
    // Skill-cooldown value: a ready skill is an option worth keeping; a
    // long remaining cooldown on a major piece is a real tempo loss.
    if (piece.type !== 'pawn') {
      const ready = piece.type === 'queen' ? 16 : piece.type === 'king' ? 12
        : piece.type === 'rook' ? 10 : 8;
      value += (piece.cooldown === 0 ? ready : -piece.cooldown * 3) * weights.skill;
    } else if (piece.cooldown === 0) value += 4 * weights.skill;
    if (piece.evolved > 0) value += piece.evolved * 18;
    const advance = piece.side === 'tribunal' ? 7 - piece.y : piece.y;
    value += advance * (piece.type === 'pawn' ? 7 : 2);
    value += (3.5 - Math.abs(piece.x - 3.5)) * 3;
    const cell = state.terrain[piece.y][piece.x];
    const ownCell = piece.side === 'tribunal' ? 'light' : 'sea';
    const hostileCell = piece.side === 'tribunal' ? 'sea' : 'light';
    if (cell === ownCell) value += 4 * weights.territory;
    else if (cell === hostileCell) value -= 16;
    // Core pressure: attackers near the enemy core threaten shield/core and
    // ramp up as 滿潮決戰 approaches so both AIs position before shields
    // dissolve instead of drifting into adjudication. The mirror term is
    // core safety: enemy attackers near our core cost the same, scaled by
    // how exposed (shieldless) that core is.
    if (piece.type !== 'king') {
      const w = piece.type === 'queen' ? 40 : piece.type === 'rook' ? 24
        : piece.type === 'pawn' ? 10 : 18;
      const target = piece.side === side ? enemyKing : ownKing;
      if (target) {
        const d = Math.max(Math.abs(piece.x - target.x), Math.abs(piece.y - target.y));
        value += Math.max(0, 6 - d) * w * (target.shield ? 1.0 : 2.6) * lateRamp * weights.aggression;
      }
    } else {
      // Core escape squares: a cornered shieldless core is a liability.
      let escapes = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const x = piece.x + dx; const y = piece.y + dy;
        if (x < 0 || x > 7 || y < 0 || y > 7) continue;
        if (state.terrain[y][x] !== hostileCell) escapes++;
      }
      value += escapes * (piece.shield ? 2 : 5);
    }
    score += sign * value;
  }
  // King-zone coordination: a lone attacker rarely mates a fleeing core;
  // two or more attackers inside the zone, and escape squares denied by
  // them, are what actually convert. Without this term both AIs trade
  // down into bare endgames that adjudicate (stage E sim: 28-40%).
  for (const king of [ownKing, enemyKing]) {
    if (!king) continue;
    const attackers = state.pieces.filter((q) => q.alive && q.side !== king.side
      && q.type !== 'king'
      && Math.max(Math.abs(q.x - king.x), Math.abs(q.y - king.y)) <= 3);
    if (attackers.length === 0) continue;
    const hostile = king.side === 'tribunal' ? 'sea' : 'light';
    let denied = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      const x = king.x + dx; const y = king.y + dy;
      if (x < 0 || x > 7 || y < 0 || y > 7) { denied++; continue; }
      if (state.terrain[y][x] === hostile) { denied++; continue; }
      if (attackers.some((a) => Math.max(Math.abs(a.x - x), Math.abs(a.y - y)) <= 1
        && (a.type === 'queen' || a.type === 'rook' || a.type === 'knight'))) denied++;
    }
    const zone = (Math.max(0, attackers.length - 1) * 240 + Math.max(0, denied - 3) * 150)
      * (king.shield ? 0.7 : 2.0) * lateRamp * weights.aggression;
    score += king.side === side ? -zone : zone;
  }
  // Territory: plain count plus a row-weighted term (invading the enemy
  // half is worth more than padding your own back rank).
  let territory = 0;
  for (let y = 0; y < 8; y++) {
    const rowWeight = 1 + Math.abs(y - 3.5) * 0.12;
    for (let x = 0; x < 8; x++) {
      const cell = state.terrain[y][x];
      if (cell === 'normal') continue;
      const cellSide: Side = cell === 'light' ? 'tribunal' : 'seaborn';
      territory += (cellSide === side ? 1 : -1) * rowWeight;
    }
  }
  score += territory * 6.5 * weights.territory * (state.round >= lateGameRoundFor(state.difficulty) ? 0.45 : 1);
  score += (state.resources[side] - state.resources[opp]) * 26;
  if (state.ireneDefeated) score += side === 'seaborn' ? 70 : -70;
  return score;
}

function jitter(seed: number, index: number): number {
  let h = (seed * 2654435761 + index * 40503) >>> 0;
  h = (h ^ (h >> 13)) >>> 0;
  return (h % 1000) / 1000;
}

export interface AiProfile {
  depth: number;
  /** Soft-mistake probability (bounded window, never a free hang). */
  blunder: number;
  /** Max centipawn loss a soft mistake may concede vs the best line. */
  mistakeWindow: number;
  aggression: number;
  /** Hard wall-clock cap per turn (ms). */
  timeLimitMs: number;
  width?: number;
  personality: AiPersonality;
  /** Quiescence plies at the horizon (captures/shield-breaks/promotions). */
  quiescence: number;
  /** Deterministic node budget; normally binds before the clock does. */
  maxNodes: number;
}

export function aiProfileFor(
  difficulty: Difficulty, side: Side, personality?: AiStyleName | AiPersonality,
): AiProfile {
  const profile = baseAiProfileFor(difficulty, side);
  if (personality === undefined) return profile;
  // Style override replaces only the personality weights (and the mirrored
  // aggression field callers pass back into aiTakeTurn); depth, width,
  // quiescence and node/time budgets are difficulty-owned and unchanged.
  const weights = typeof personality === 'string'
    ? AI_PERSONALITIES[personality] : personality;
  return { ...profile, aggression: weights.aggression, personality: { ...weights } };
}

function baseAiProfileFor(difficulty: Difficulty, side: Side): AiProfile {
  // Tribunal is the fixed reference opponent in the simulator (depth 3,
  // wide + deep quiescence: competent-player proxy); the seaborn side
  // carries the difficulty gradient around it: shallower/gentler below,
  // deeper above.
  if (side === 'tribunal') {
    return {
      depth: 3, blunder: 0, mistakeWindow: 0, aggression: 1.05, timeLimitMs: 100,
      width: 14, personality: { aggression: 1.05, territory: 1, skill: 1.05 },
      quiescence: 4, maxNodes: 7000,
    };
  }
  switch (difficulty) {
    case 'beginner': // shallow + gentle: sees one reply, soft mistakes only
      return {
        depth: 1, blunder: 0.03, mistakeWindow: 45, aggression: 1.05, timeLimitMs: 45,
        width: 13, personality: { aggression: 1.05, territory: 1, skill: 1 },
        quiescence: 2, maxNodes: 900,
      };
    case 'normal':
      return {
        depth: 3, blunder: 0.05, mistakeWindow: 40, aggression: 1.0, timeLimitMs: 80,
        width: 8, personality: { aggression: 1.0, territory: 1, skill: 1 },
        quiescence: 3, maxNodes: 3500,
      };
    case 'hard':
      return {
        depth: 3, blunder: 0, mistakeWindow: 0, aggression: 1.05, timeLimitMs: 90,
        width: 10, personality: { aggression: 1.05, territory: 0.95, skill: 1 },
        quiescence: 3, maxNodes: 4500,
      };
    case 'challenge': // deepest + aggressive/territory personality
      return {
        depth: 4, blunder: 0, mistakeWindow: 0, aggression: 1.2, timeLimitMs: 110,
        width: 11, personality: { aggression: 1.2, territory: 1.05, skill: 1.05 },
        quiescence: 4, maxNodes: 9000,
      };
  }
}

export interface AiTurn {
  state: GameState;
  move: Move | null;
  skill: SkillAction | null;
  card: CardAction | null;
  elapsedMs: number;
  /** Deepest fully completed iterative-deepening iteration. */
  depthReached: number;
  nodes: number;
}

interface Outcome {
  state: GameState; move: Move; skill: SkillAction | null; card: CardAction | null;
  quick: number; tactical: boolean;
}

interface SearchCtx {
  weights: AiPersonality;
  seed: number;
  deadline: number;
  maxNodes: number;
  nodes: number;
  aborted: boolean;
  history: Map<string, number>;
}

function budgetHit(ctx: SearchCtx): boolean {
  if (ctx.aborted) return true;
  if (ctx.nodes >= ctx.maxNodes) { ctx.aborted = true; return true; }
  if (Date.now() > ctx.deadline) { ctx.aborted = true; return true; }
  return false;
}

/** Cheap move-ordering score (no apply): tactical moves first. */
function moveOrderScore(
  state: GameState, move: Move, byId: Map<string, Piece>, ctx: SearchCtx,
  enemyKing: Piece | null,
): number {
  const mover = byId.get(move.pieceId) as Piece;
  const side = mover.side;
  let score = ctx.history.get(move.pieceId + '>' + move.toX + ',' + move.toY) || 0;
  if (move.captureId) {
    const victim = byId.get(move.captureId) as Piece;
    if (victim.type === 'king') {
      // Core kill ends the game; shield break is the biggest non-terminal
      // swing. Both must survive candidate pruning at every node.
      score += victim.shield ? 60000 : 1000000;
    } else {
      // MVV-LVA: most valuable victim, least valuable attacker.
      score += 10000 + VALUES[victim.type] * 10 - VALUES[mover.type] / 10;
      if (victim.marked) score += 300;
    }
    score *= 0.7 + 0.3 * ctx.weights.aggression;
  }
  if (move.promoteTo) score += 8000 + VALUES[move.promoteTo] * 5;
  if (move.castle) score += 120;
  const cell = state.terrain[move.toY][move.toX];
  const ownCell = side === 'tribunal' ? 'light' : 'sea';
  const hostileCell = side === 'tribunal' ? 'sea' : 'light';
  if (cell === hostileCell && !move.captureId) {
    // Stepping onto hostile ground traps the mover next turn, but the
    // engine pays 1 resource for the invasion (hostileEntryResource) —
    // worth 26, the same rate evaluate() prices resources at. Credit it
    // explicitly (only below the resource cap, where it is not wasted)
    // so ordering treats a cheap piece's invasion as an exchange —
    // resource + advanced square for one trapped turn — instead of
    // avoiding hostile ground unconditionally.
    score -= VALUES[mover.type] * 0.22;
    if (state.resources[side] < RESOURCE_CAP) score += 26;
  }
  if (move.captureId && cell === hostileCell) {
    // Capture on hostile ground: the square shifts one step toward us
    // (hostile -> normal), so the attacker lands safe AND erases enemy
    // territory — a swing a plain capture on neutral ground does not get.
    score += 220 * ctx.weights.territory;
  } else if (move.captureId && cell === ownCell) {
    // Capture on our own ground: square shifts toward us and the attacker
    // cannot be trap-covered there; safer than a neutral-ground capture.
    score += 90 * ctx.weights.territory;
  }
  if (cell === ownCell) {
    score += 30 * ctx.weights.territory;
    // Key-terrain push: holding our territory on the midline rows (or
    // beyond, in the enemy half) is the beachhead the tide/skill push
    // expands from; order those advances ahead of back-rank shuffling.
    if (move.toY === 3 || move.toY === 4) score += 70 * ctx.weights.territory;
    else if (side === 'tribunal' ? move.toY < 3 : move.toY > 4) score += 50 * ctx.weights.territory;
  }
  const advance = side === 'tribunal' ? 7 - move.toY : move.toY;
  score += advance * (mover.type === 'pawn' ? 14 : 4);
  score += (3.5 - Math.abs(move.toX - 3.5)) * 6;
  if (enemyKing && mover.type !== 'king') {
    const before = Math.max(Math.abs(mover.x - enemyKing.x), Math.abs(mover.y - enemyKing.y));
    const after = Math.max(Math.abs(move.toX - enemyKing.x), Math.abs(move.toY - enemyKing.y));
    score += (before - after) * 26 * ctx.weights.aggression * (enemyKing.shield ? 1 : 1.6);
    if (after <= 1) score += 380 * ctx.weights.aggression;
    else if (after === 2) score += 90 * ctx.weights.aggression;
  }
  return score;
}

/** Heuristic value of a skill/card continuation, for preselection only. */
function continuationScore(
  state: GameState, skill: SkillAction | null, card: CardAction | null, byId: Map<string, Piece>,
): number {
  const target = (skill?.targetPieceId || card?.targetPieceId)
    ? byId.get((skill?.targetPieceId || card?.targetPieceId) as string) : undefined;
  let score = 0;
  if (skill) {
    const actor = byId.get(skill.pieceId) as Piece;
    if (target && target.side === actor.side && willBeTrapped(state, target)) {
      score += VALUES[target.type] * 0.35; // rescue
    }
    if (actor.type === 'king' && target?.type === 'king') score += 300; // shield restore
    if (actor.type === 'queen' && actor.side === 'seaborn' && !target) score += 130; // summon/expand
    if (target && target.side !== actor.side) score += VALUES[target.type] * 0.18 + 40; // mark/push/pull
    if (!target) score += 45; // terrain push / reposition
    score -= skill.cost * 26;
  }
  if (card) {
    const byCard: Record<string, number> = {
      'lantern-oil': 26, 'holy-shield': 300, 'reinforcement': 120, 'steal-resource': 52,
      'bind-verdict': 90, 'rescue-order': 80, 'mark-order': 60, 'cooldown-reset': 70,
      'bright-verdict': 45, 'tide-reroute': 70, 'ebb-order': 55, 'swap-order': 40,
    };
    score += (byCard[card.cardId] ?? 40) - 52;
    if (target && target.side === state.turn && willBeTrapped(state, target)) score += VALUES[target.type] * 0.3;
  }
  return score;
}

/**
 * Pruned full-turn outcomes for the side to move, best-ordered first.
 * `width` moves survive ordering; per move the end-turn baseline plus the
 * best skill/card continuations compete on static evaluation, and
 * `contKeep` of them survive (the end-turn baseline is always kept when
 * contKeep >= 2, so the AI is never forced into a net-negative cast).
 */
function turnOutcomes(
  state: GameState, width: number, contKeep: number, ctx: SearchCtx, tacticalOnly = false,
): Outcome[] {
  const side = state.turn;
  const byId = new Map(state.pieces.map((p) => [p.id, p]));
  let moves = legalMoves(state);
  if (tacticalOnly) moves = moves.filter((m) => m.captureId || m.promoteTo);
  const enemyKing = state.pieces.find((q) => q.alive && q.side !== side && q.type === 'king') || null;
  const ownKing = state.pieces.find((q) => q.alive && q.side === side && q.type === 'king') || null;
  const scoredMoves = moves
    .map((move, i) => ({ move, order: moveOrderScore(state, move, byId, ctx, enemyKing) + jitter(ctx.seed + state.turnIndex, i) * 4 }))
    .sort((a, b) => b.order - a.order);
  const ordered = scoredMoves.slice(0, width);
  if (!tacticalOnly && scoredMoves.length > width) {
    // Diversity reserve: a quiet king escape or a capture of the piece
    // threatening our core scores poorly on ordering heuristics, but
    // pruning it away is how the AI used to walk into mate-in-1.
    const reserve: typeof scoredMoves = [];
    const bestKingMove = scoredMoves.find((e) => byId.get(e.move.pieceId)?.type === 'king');
    if (bestKingMove) reserve.push(bestKingMove);
    if (ownKing) {
      const defender = scoredMoves.find((e) => {
        if (!e.move.captureId) return false;
        const victim = byId.get(e.move.captureId);
        return !!victim && Math.max(Math.abs(victim.x - ownKing.x), Math.abs(victim.y - ownKing.y)) <= 3;
      });
      if (defender) reserve.push(defender);
    }
    for (const entry of reserve) {
      if (ordered.includes(entry)) continue;
      // Replace the lowest-ordered non-tactical entry, keep width fixed.
      for (let i = ordered.length - 1; i >= 0; i--) {
        if (!ordered[i].move.captureId && !ordered[i].move.promoteTo) { ordered[i] = entry; break; }
      }
    }
  }
  const outcomes: Outcome[] = [];
  for (const { move } of ordered) {
    if (outcomes.length > 0 && Date.now() > ctx.deadline) { ctx.aborted = true; break; }
    ctx.nodes++;
    const after = applyLegalMove(state, move);
    const tactical = !!move.captureId || !!move.promoteTo;
    if (after.phase === 'over') {
      outcomes.push({ state: after, move, skill: null, card: null, quick: evaluate(after, side, ctx.weights), tactical });
      continue;
    }
    if (tacticalOnly) {
      // Quiescence resolves material swings; the skill phase is folded into
      // the static eval instead of branching on every cast.
      const end = applyEndTurn(after);
      outcomes.push({ state: end, move, skill: null, card: null, quick: evaluate(end, side, ctx.weights), tactical });
      continue;
    }
    const endTurnState = applyEndTurn(after);
    const continuations: { state: GameState; skill: SkillAction | null; card: CardAction | null; score: number }[] = [
      { state: endTurnState, skill: null, card: null, score: evaluate(endTurnState, side, ctx.weights) },
    ];
    const afterById = new Map(after.pieces.map((p) => [p.id, p]));
    const casts: { skill: SkillAction | null; card: CardAction | null; guess: number }[] = [
      ...legalSkills(after).map((skill) => ({ skill, card: null, guess: continuationScore(after, skill, null, afterById) })),
      ...legalCards(after).map((card) => ({ skill: null, card, guess: continuationScore(after, null, card, afterById) })),
    ].sort((a, b) => b.guess - a.guess);
    // Skill personality: skill-typed AI preselects more casts and credits
    // casting a small bonus; gentle AI often just ends the turn.
    const castLimit = contKeep >= 2 ? 5 : 1;
    for (const cast of casts.slice(0, castLimit)) {
      if (cast.guess < (contKeep >= 2 ? -40 : -10)) continue;
      ctx.nodes++;
      const s2 = cast.skill ? applyLegalSkill(after, cast.skill) : applyLegalCard(after, cast.card as CardAction);
      const bonus = (ctx.weights.skill - 1) * 30;
      continuations.push({
        state: s2, skill: cast.skill, card: cast.card,
        score: evaluate(s2, side, ctx.weights) + bonus,
      });
    }
    continuations.sort((a, b) => b.score - a.score);
    let kept = continuations.slice(0, contKeep);
    if (contKeep >= 2 && !kept.some((c) => !c.skill && !c.card)) {
      kept = [...kept.slice(0, contKeep - 1), continuations.find((c) => !c.skill && !c.card) as typeof kept[number]];
    }
    for (const c of kept) {
      outcomes.push({ state: c.state, move, skill: c.skill, card: c.card, quick: c.score, tactical });
    }
  }
  return outcomes.sort((a, b) => b.quick - a.quick);
}

function widthAt(profile: AiProfile, ply: number): number {
  const base = profile.width ?? 10;
  return Math.max(5, base - ply * 3);
}

/** Quiescence: captures / shield breaks / promotions only, with stand-pat. */
function quiescence(state: GameState, alpha: number, beta: number, qDepth: number, ctx: SearchCtx): number {
  ctx.nodes++;
  const side = state.turn;
  if (state.phase === 'over') return evaluate(state, side, ctx.weights);
  const standPat = evaluate(state, side, ctx.weights);
  if (qDepth <= 0 || budgetHit(ctx)) return standPat;
  if (standPat >= beta) return beta;
  if (standPat > alpha) alpha = standPat;
  const outcomes = turnOutcomes(state, 5, 1, ctx, true);
  for (const outcome of outcomes) {
    if (budgetHit(ctx)) break;
    const score = outcome.state.phase === 'over'
      ? evaluate(outcome.state, side, ctx.weights)
      : -quiescence(outcome.state, -beta, -alpha, qDepth - 1, ctx);
    if (score >= beta) return beta;
    if (score > alpha) alpha = score;
  }
  return alpha;
}

/** Negamax alpha-beta; returns score from the side-to-move perspective. */
function search(
  state: GameState, depth: number, alpha: number, beta: number, ply: number,
  profile: AiProfile, ctx: SearchCtx,
): number {
  ctx.nodes++;
  const side = state.turn;
  if (state.phase === 'over') {
    const terminal = evaluate(state, side, ctx.weights);
    // Prefer faster wins / slower losses.
    return terminal > 0 ? terminal + depth * 1000 : terminal < 0 ? terminal - depth * 1000 : 0;
  }
  if (depth <= 0) return quiescence(state, alpha, beta, profile.quiescence, ctx);
  if (budgetHit(ctx)) return evaluate(state, side, ctx.weights);
  const outcomes = turnOutcomes(state, widthAt(profile, ply), 1, ctx);
  if (outcomes.length === 0) return evaluate(state, side, ctx.weights);
  let best = -Infinity;
  for (const outcome of outcomes) {
    if (budgetHit(ctx)) break;
    const score = outcome.state.phase === 'over'
      ? evaluate(outcome.state, side, ctx.weights) + depth * 1000
      : -search(outcome.state, depth - 1, -beta, -alpha, ply + 1, profile, ctx);
    if (score > best) best = score;
    if (score > alpha) alpha = score;
    if (alpha >= beta) {
      const key = outcome.move.pieceId + '>' + outcome.move.toX + ',' + outcome.move.toY;
      ctx.history.set(key, Math.min(400, (ctx.history.get(key) || 0) + depth * depth * 8));
      break;
    }
  }
  return best === -Infinity ? evaluate(state, side, ctx.weights) : best;
}

let replayCache: {
  difficulty: Difficulty; cards: boolean; seed: number;
  events: GameState['log']; state: GameState; recent: Map<string, number>;
} | null = null;

/**
 * Play one full side turn. `aggression` kept for backward compatibility;
 * pass a profile for difficulty-aware play.
 */
export function aiTakeTurn(
  state: GameState, seed: number = 1, aggression: number = 1, profile?: AiProfile,
): AiTurn {
  const started = Date.now();
  const side = state.turn;
  const prof: AiProfile = profile ?? {
    depth: 2, blunder: 0, mistakeWindow: 0, aggression, timeLimitMs: 100,
    width: 10, personality: { aggression, territory: 1, skill: 1 },
    quiescence: 2, maxNodes: 4000,
  };
  // Search on a log-stripped copy; chosen events are re-applied to the real
  // state so the event log stays intact (event sourcing).
  const searchRoot: GameState = { ...state, log: [] };
  const ctx: SearchCtx = {
    weights: prof.personality, seed,
    deadline: started + prof.timeLimitMs, maxNodes: prof.maxNodes,
    nodes: 0, aborted: false, history: new Map(),
  };
  const outcomes = turnOutcomes(searchRoot, prof.width ?? 10, 2, ctx);
  if (outcomes.length === 0) {
    return {
      state: applyEndTurn(state), move: null, skill: null, card: null,
      elapsedMs: Date.now() - started, depthReached: 0, nodes: ctx.nodes,
    };
  }
  // Repetition penalty: competent defence otherwise shuttles into
  // adjudication. Replay the event log (standard games only; a setup game
  // fails the final-hash check and is ignored) and penalise root outcomes
  // that recreate a recent position.
  const repeatPenalty = new Map<Outcome, number>();
  if (state.round >= 10 && state.log.length >= 8) {
    try {
      const hashOf = (st: GameState): string => st.turn + '|' + st.pieces
        .filter((q) => q.alive)
        .map((q) => q.id + '@' + q.x + ',' + q.y + (q.shield ? 'S' : ''))
        .join(' ') + '|' + st.terrain.map((row) => row.join('')).join('/');
      // Incremental replay cache: consecutive AI turns in one game extend
      // the same event log (identity-checked prefix), so only new events
      // are applied instead of replaying the whole game every turn.
      const cache = replayCache;
      const prefixOk = cache && cache.difficulty === state.difficulty
        && cache.cards === state.cardsEnabled && cache.seed === state.seed
        && cache.events.length <= state.log.length
        && cache.events.every((event, i) => event === state.log[i]);
      let replayed = prefixOk && cache
        ? cache.state
        : createGame(state.difficulty, { cards: state.cardsEnabled, seed: state.seed });
      const recent = prefixOk && cache ? cache.recent : new Map<string, number>();
      const from = prefixOk && cache ? cache.events.length : 0;
      for (let i = from; i < state.log.length; i++) {
        replayed = applyEvent(replayed, state.log[i]);
        recent.set(hashOf(replayed), i);
      }
      replayCache = {
        difficulty: state.difficulty, cards: state.cardsEnabled, seed: state.seed,
        events: [...state.log], state: replayed, recent,
      };
      if (hashOf(replayed) === hashOf(state)) {
        for (const outcome of outcomes) {
          const at = recent.get(hashOf(outcome.state));
          if (at !== undefined && at >= state.log.length - 16) {
            repeatPenalty.set(outcome, (at >= state.log.length - 8 ? 160 : 80) * (state.round >= 20 ? 2 : 1));
          }
        }
      }
    } catch { replayCache = null; /* setup/content game: play on */ }
  }
  // Iterative deepening: each completed iteration reorders the root for the
  // next (better alpha-beta cutoffs); a budget abort keeps the previous
  // iteration's ranking instead of a half-searched one.
  let ranked = outcomes.map((outcome) => ({
    outcome, score: outcome.quick - (repeatPenalty.get(outcome) || 0),
  }));
  let depthReached = 0;
  for (let depth = Math.max(1, prof.depth - 1); depth <= prof.depth; depth++) {
    if (Date.now() > ctx.deadline || ctx.nodes >= ctx.maxNodes) break;
    ctx.aborted = false;
    let alpha = -Infinity;
    const iteration: { outcome: Outcome; score: number }[] = [];
    for (const entry of ranked) {
      if (budgetHit(ctx)) break;
      const outcome = entry.outcome;
      // Principal-variation search at the root: first line full window,
      // the rest null-window probes with an exact re-search only when a
      // probe beats alpha. (Feeding -alpha as beta without the null
      // window would turn fail-hard bounds into fake mate scores.)
      let score: number;
      if (outcome.state.phase === 'over') {
        score = evaluate(outcome.state, side, ctx.weights) + depth * 1000;
      } else if (depth === 1 && prof.quiescence === 0) {
        score = evaluate(outcome.state, side, ctx.weights);
      } else if (alpha === -Infinity) {
        score = -search(outcome.state, depth - 1, -Infinity, Infinity, 1, prof, ctx);
      } else {
        score = -search(outcome.state, depth - 1, -alpha - 1, -alpha, 1, prof, ctx);
        if (score > alpha && !ctx.aborted) {
          score = -search(outcome.state, depth - 1, -Infinity, -alpha, 1, prof, ctx);
        }
      }
      iteration.push({ outcome, score: score - (repeatPenalty.get(outcome) || 0) });
      if (score > alpha) alpha = score;
      if (alpha > MATE / 2) {
        // Forced core kill: nothing later can beat it at this depth.
        for (const rest of ranked.slice(iteration.length)) {
          iteration.push({ outcome: rest.outcome, score: -Infinity });
        }
        break;
      }
    }
    if (ctx.aborted || iteration.length < ranked.length) break;
    ranked = iteration.sort((a, b) => b.score - a.score);
    depthReached = depth;
    if (ranked[0].score > MATE / 2) break; // forced core kill found
  }
  let pick = ranked[0];
  // Soft mistake (lower difficulties): occasionally take a near-best line
  // within the centipawn window. The window bound is the whole point: the
  // AI may drift positionally, but it never hangs a piece for free and
  // never declines a forced win.
  if (prof.blunder > 0 && ranked.length > 2 && pick.score < MATE / 2
    && jitter(seed * 31 + state.turnIndex, 7) < prof.blunder) {
    const nearBest = ranked.filter((r) => pick.score - r.score <= prof.mistakeWindow);
    if (nearBest.length > 1) {
      const idx = 1 + Math.floor(jitter(seed * 57 + state.turnIndex, 11) * (nearBest.length - 1));
      const candidate = nearBest[idx];
      // Root probe scores are bounds, not exact values: re-search the
      // candidate full-window and only accept it inside the window.
      ctx.aborted = Date.now() > ctx.deadline - 5;
      const exact = ctx.aborted ? -Infinity : candidate.outcome.state.phase === 'over'
        ? candidate.score
        : -search(candidate.outcome.state, Math.max(0, depthReached - 1),
          -Infinity, Infinity, 1, prof, ctx);
      if (!ctx.aborted && pick.score - exact <= prof.mistakeWindow) pick = candidate;
    }
  }
  const { move, skill, card } = pick.outcome;
  let real = applyLegalMove(state, move);
  if (real.phase !== 'over') {
    if (skill) real = applyLegalSkill(real, skill);
    else if (card) real = applyLegalCard(real, card);
    else real = applyEndTurn(real);
  }
  return {
    state: real, move, skill, card,
    elapsedMs: Date.now() - started, depthReached, nodes: ctx.nodes,
  };
}
