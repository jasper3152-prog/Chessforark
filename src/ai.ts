// Scoring AI shared by the web frontend and the balance simulator.
// Deterministic for a given (state, seed): no Math.random.
import type { GameState, Move, PieceType, Side, SkillAction } from './engine.ts';
import {
  applyEndTurn, applyLegalMove, applyLegalSkill, legalMoves, legalSkills,
  otherSide, terrainCounts, willBeTrapped,
} from './engine.ts';

const VALUES: Record<PieceType, number> = {
  pawn: 100, knight: 300, bishop: 320, rook: 500, queen: 900, king: 100000,
};

export function evaluate(state: GameState, side: Side): number {
  if (state.winner) return state.winner === side ? 1000000 : -1000000;
  let score = 0;
  for (const piece of state.pieces) {
    if (!piece.alive) continue;
    let value = VALUES[piece.type];
    if (piece.type === 'king' && piece.shield) value += 250;
    if (willBeTrapped(state, piece)) value -= VALUES[piece.type] * 0.45;
    if (piece.marked) value -= 40;
    // Advancement toward the enemy home rows.
    const advance = piece.side === 'tribunal' ? 7 - piece.y : piece.y;
    value += advance * (piece.type === 'pawn' ? 6 : 2);
    score += piece.side === side ? value : -value;
  }
  const counts = terrainCounts(state);
  const territory = side === 'tribunal' ? counts.light - counts.sea : counts.sea - counts.light;
  score += territory * 12;
  score += (state.resources[side] - state.resources[otherSide(side)]) * 18;
  return score;
}

function jitter(seed: number, index: number): number {
  let h = (seed * 2654435761 + index * 40503) >>> 0;
  h = (h ^ (h >> 13)) >>> 0;
  return (h % 1000) / 1000;
}

export interface AiTurn {
  state: GameState;
  move: Move | null;
  skill: SkillAction | null;
}

/** Play one full side turn: best move by 1-ply evaluation, then best skill if it helps. */
export function aiTakeTurn(state: GameState, seed: number = 1, aggression: number = 1): AiTurn {
  const side = state.turn;
  const moves = legalMoves(state);
  if (moves.length === 0) {
    return { state: applyEndTurn(state), move: null, skill: null };
  }
  let bestMove: Move = moves[0];
  let bestState: GameState | null = null;
  let bestScore = -Infinity;
  moves.forEach((move, i) => {
    const after = applyLegalMove(state, move);
    let score = evaluate(after, side) + jitter(seed + state.turnIndex, i) * 8;
    if (move.captureId) score += 10 * aggression;
    // Personality: seaborn hunters/pawns press forward, tribunal guards light.
    if (side === 'seaborn' && move.toY > move.fromY) score += 4 * aggression;
    if (score > bestScore) { bestScore = score; bestMove = move; bestState = after; }
  });
  let current = bestState as GameState;
  if (current.phase === 'over') return { state: current, move: bestMove, skill: null };

  const skills = legalSkills(current);
  let chosen: SkillAction | null = null;
  let chosenState: GameState | null = null;
  let chosenScore = evaluate(current, side) + 6; // only spend if clearly useful
  skills.forEach((skill, i) => {
    const after = applyLegalSkill(current, skill);
    const score = evaluate(after, side) + jitter(seed + 99, i) * 4;
    if (score > chosenScore) { chosenScore = score; chosen = skill; chosenState = after; }
  });
  if (chosen && chosenState) {
    return { state: chosenState, move: bestMove, skill: chosen };
  }
  return { state: applyEndTurn(current), move: bestMove, skill: null };
}
