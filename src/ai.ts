// Scoring AI shared by the web frontend, backend and balance simulator.
// Deterministic for a given (state, seed): no Math.random.
// Depth-2 search (own turn incl. skill/card, then opponent best reply)
// with candidate pruning and a hard time cap; difficulty profiles vary
// search depth, blunder rate and aggression for the seaborn side.
import type { CardAction, Difficulty, GameState, Move, PieceType, Side, SkillAction } from './engine.ts';
import {
  applyEndTurn, applyLegalCard, applyLegalMove, applyLegalSkill, legalCards,
  lateGameRoundFor, legalMoves, legalSkills, otherSide, terrainCounts, willBeTrapped,
} from './engine.ts';

const VALUES: Record<PieceType, number> = {
  pawn: 100, knight: 300, bishop: 320, rook: 500, queen: 900, king: 100000,
};

export function evaluate(state: GameState, side: Side): number {
  if (state.phase === 'over') {
    if (!state.winner) return 0;
    return state.winner === side ? 1000000 : -1000000;
  }
  let score = 0;
  for (const piece of state.pieces) {
    if (!piece.alive) continue;
    let value = VALUES[piece.type];
    // A shield is roughly a minor piece: breaking one must be worth a tempo,
    // otherwise the AI rationally trades material forever and games adjudicate.
    if (piece.type === 'king' && piece.shield) value += 320;
    if (willBeTrapped(state, piece)) value -= VALUES[piece.type] * 0.35;
    if (piece.marked) value -= 40;
    if (piece.cooldown === 0 && piece.type !== 'pawn') value += 8;
    const advance = piece.side === 'tribunal' ? 7 - piece.y : piece.y;
    value += advance * (piece.type === 'pawn' ? 7 : 2);
    // Central control helps reach the enemy core.
    value += (3.5 - Math.abs(piece.x - 3.5)) * 3;
    score += piece.side === side ? value : -value;
  }
  const counts = terrainCounts(state);
  const territory = side === 'tribunal' ? counts.light - counts.sea : counts.sea - counts.light;
  score += territory * 9;
  score += (state.resources[side] - state.resources[otherSide(side)]) * 26;
  if (state.ireneDefeated) score += side === 'seaborn' ? 60 : -60;
  // Core pressure: pieces near the enemy core threaten shield/core. Pressure
  // ramps up as 滿潮決戰 approaches so both AIs position attackers before the
  // shields dissolve instead of drifting into adjudication.
  const enemyKing = state.pieces.find((q) => q.alive && q.side !== side && q.type === 'king');
  const ownKing = state.pieces.find((q) => q.alive && q.side === side && q.type === 'king');
  const lateRamp = 1 + Math.min(1.2, Math.max(0, state.round - (lateGameRoundFor(state.difficulty) - 6)) * 0.1);
  for (const piece of state.pieces) {
    if (!piece.alive || piece.type === 'king') continue;
    const weight = piece.type === 'queen' ? 40 : piece.type === 'rook' ? 24
      : piece.type === 'pawn' ? 10 : 18;
    if (piece.side === side && enemyKing) {
      const d = Math.max(Math.abs(piece.x - enemyKing.x), Math.abs(piece.y - enemyKing.y));
      score += Math.max(0, 6 - d) * weight * (enemyKing.shield ? 1.0 : 1.8) * lateRamp;
    }
    if (piece.side !== side && ownKing) {
      const d = Math.max(Math.abs(piece.x - ownKing.x), Math.abs(piece.y - ownKing.y));
      score -= Math.max(0, 6 - d) * weight * (ownKing.shield ? 1.0 : 1.8) * lateRamp;
    }
  }
  return score;
}

function jitter(seed: number, index: number): number {
  let h = (seed * 2654435761 + index * 40503) >>> 0;
  h = (h ^ (h >> 13)) >>> 0;
  return (h % 1000) / 1000;
}

export interface AiProfile { depth: number; blunder: number; aggression: number; timeLimitMs: number; width?: number; }
export function aiProfileFor(difficulty: Difficulty, side: Side): AiProfile {
  if (side === 'tribunal') return { depth: 2, blunder: 0, aggression: 1, timeLimitMs: 800 };
  switch (difficulty) {
    case 'beginner': return { depth: 2, blunder: 0.30, aggression: 0.8, timeLimitMs: 600, width: 6 };
    // Normal softened (blunder 0.1->0.17, width 10->8, aggression 1->0.95)
    // after the end-turn baseline pruning fix: the AI now declines marginal
    // skills it used to be forced into, which collapsed normal tribunal
    // win rate to the hard level (35% vs 36% over 100 games). With this
    // profile normal is back to ~53% over 200 games, gradient restored.
    case 'normal': return { depth: 2, blunder: 0.17, aggression: 0.95, timeLimitMs: 600, width: 8 };
    case 'hard': return { depth: 2, blunder: 0, aggression: 1.05, timeLimitMs: 900, width: 10 };
    case 'challenge': return { depth: 2, blunder: 0, aggression: 1.25, timeLimitMs: 1200, width: 12 };
  }
}

export interface AiTurn {
  state: GameState;
  move: Move | null;
  skill: SkillAction | null;
  card: CardAction | null;
  elapsedMs: number;
}

interface Outcome { state: GameState; move: Move; skill: SkillAction | null; card: CardAction | null; quick: number; }

/** All pruned full-turn outcomes (move + optional skill/card, or end turn). */
function turnOutcomes(state: GameState, side: Side, moveLimit: number, seed: number, aggression: number): Outcome[] {
  const moves = legalMoves(state);
  const kingIds = new Set(state.pieces.filter((p) => p.type === 'king').map((p) => p.id));
  const scored = moves.map((move, i) => {
    const after = applyLegalMove(state, move);
    let quick = evaluate(after, side) + jitter(seed + state.turnIndex, i) * 6;
    if (move.captureId) quick += 12 * aggression;
    // Attacking the core (shield break or kill) must survive candidate pruning.
    if (move.captureId && kingIds.has(move.captureId)) quick += 160 * aggression;
    return { move, after, quick };
  }).sort((a, b) => b.quick - a.quick).slice(0, moveLimit);

  const outcomes: Outcome[] = [];
  for (const { move, after } of scored) {
    if (after.phase === 'over') {
      outcomes.push({ state: after, move, skill: null, card: null, quick: evaluate(after, side) });
      continue;
    }
    // End-turn baseline plus the best few skill/card continuations.
    const endTurnState = applyEndTurn(after);
    const continuations: { state: GameState; skill: SkillAction | null; card: CardAction | null; score: number }[] = [
      { state: endTurnState, skill: null, card: null, score: evaluate(endTurnState, side) },
    ];
    for (const skill of legalSkills(after)) {
      const s2 = applyLegalSkill(after, skill);
      continuations.push({ state: s2, skill, card: null, score: evaluate(s2, side) });
    }
    for (const card of legalCards(after)) {
      const s2 = applyLegalCard(after, card);
      continuations.push({ state: s2, skill: null, card, score: evaluate(s2, side) });
    }
    continuations.sort((a, b) => b.score - a.score);
    for (const c of continuations.slice(0, 3)) {
      outcomes.push({ state: c.state, move, skill: c.skill, card: c.card, quick: evaluate(c.state, side) });
    }
  }
  return outcomes.sort((a, b) => b.quick - a.quick);
}

/** Opponent's best reply value (from the opponent's perspective). */
function opponentBest(state: GameState, seed: number): number {
  if (state.phase === 'over') return evaluate(state, state.turn);
  const opp = state.turn;
  const outcomes = turnOutcomes(state, opp, 6, seed + 17, 1);
  if (outcomes.length === 0) return evaluate(state, opp);
  return Math.max(...outcomes.slice(0, 10).map((o) => evaluate(o.state, opp)));
}

/**
 * Play one full side turn. `aggression` kept for backward compatibility;
 * pass a profile for difficulty-aware play.
 */
export function aiTakeTurn(
  state: GameState, seed: number = 1, aggression: number = 1, profile?: AiProfile,
): AiTurn {
  const started = Date.now();
  const side = state.turn;
  const prof: AiProfile = profile ?? { depth: 2, blunder: 0, aggression, timeLimitMs: 800 };
  // Search on a log-stripped copy; chosen events are re-applied to the real state.
  const searchRoot: GameState = { ...state, log: [] };
  const outcomes = turnOutcomes(searchRoot, side, prof.width ?? (prof.depth >= 2 ? 10 : 14), seed, prof.aggression);
  if (outcomes.length === 0) {
    return { state: applyEndTurn(state), move: null, skill: null, card: null, elapsedMs: Date.now() - started };
  }
  const ranked = outcomes.map((o) => {
    let score = o.quick;
    if (prof.depth >= 2 && o.state.phase !== 'over' && Date.now() - started < prof.timeLimitMs) {
      score = -opponentBest(o.state, seed) + o.quick * 0.15;
    }
    return { outcome: o, score };
  }).sort((a, b) => b.score - a.score);

  let pick = ranked[0];
  // Deterministic blunders for lower difficulties: sometimes take a worse line.
  if (prof.blunder > 0 && ranked.length > 3 && jitter(seed * 31 + state.turnIndex, 7) < prof.blunder) {
    const idx = 2 + Math.floor(jitter(seed * 57 + state.turnIndex, 11) * Math.min(4, ranked.length - 2));
    pick = ranked[idx];
  }
  const { move, skill, card } = pick.outcome;
  // Re-apply the chosen line to the real state so the event log is intact.
  let real = applyLegalMove(state, move);
  if (real.phase !== 'over') {
    if (skill) real = applyLegalSkill(real, skill);
    else if (card) real = applyLegalCard(real, card);
    else real = applyEndTurn(real);
  }
  return { state: real, move, skill, card, elapsedMs: Date.now() - started };
}
