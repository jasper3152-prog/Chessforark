// Phase 7 post-game key-moment review: rebuild every state from the event
// stream (event sourcing) and score swings with the AI's light evaluate().
// Pure frontend-side analysis — zero backend load, never mutates the game.
import { applyEvent, cloneState } from './engine.ts';
import type { GameEvent, GameState, Side } from './engine.ts';
import { evaluate } from './ai.ts';

export interface KeyMoment {
  /** Index into the event list (the event that caused the swing). */
  eventIndex: number;
  round: number;
  kind: 'best' | 'blunder';
  /** Evaluation swing from mySide's perspective (positive = good for me). */
  delta: number;
  label: string;
}

/**
 * Find the 2-3 biggest evaluation swings: my best推進 (神之一手) and the
 * turning point against me (勝負轉折點). Deterministic; safe on short logs.
 */
export function analyzeKeyMoments(
  initial: GameState, events: GameEvent[], mySide: Side,
): KeyMoment[] {
  if (!events.length) return [];
  const swings: KeyMoment[] = [];
  let state = cloneState(initial);
  let prev = evaluate(state, mySide);
  for (let i = 0; i < events.length; i++) {
    const mover = state.turn;
    const round = state.round;
    let next: GameState;
    try { next = applyEvent(state, events[i]); } catch { break; }
    const score = evaluate(next, mySide);
    const delta = score - prev;
    if (events[i].kind !== 'endTurn' && Math.abs(delta) >= 40) {
      swings.push({
        eventIndex: i, round,
        kind: delta > 0 ? 'best' : 'blunder',
        delta,
        label: delta > 0
          ? (mover === mySide ? '神之一手' : '局勢好轉')
          : (mover === mySide ? '勝負轉折點' : '對手關鍵一擊'),
      });
    }
    state = next;
    prev = score;
  }
  if (!swings.length) return [];
  const best = swings.filter((s) => s.delta > 0).sort((a, b) => b.delta - a.delta)[0];
  const worst = swings.filter((s) => s.delta < 0).sort((a, b) => a.delta - b.delta)[0];
  const picked = new Map<number, KeyMoment>();
  if (best) picked.set(best.eventIndex, best);
  if (worst) picked.set(worst.eventIndex, worst);
  // Third moment: largest remaining swing at least 2 events away from picks.
  const third = swings
    .filter((s) => !picked.has(s.eventIndex)
      && [...picked.keys()].every((k) => Math.abs(k - s.eventIndex) >= 2))
    .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))[0];
  if (third && Math.abs(third.delta) >= 120) picked.set(third.eventIndex, third);
  return [...picked.values()].sort((a, b) => a.eventIndex - b.eventIndex);
}

/** Rebuild the state just before a key-moment event (for jump / retry). */
export function stateBeforeEvent(
  initial: GameState, events: GameEvent[], eventIndex: number,
): GameState {
  let state = cloneState(initial);
  const upto = Math.max(0, Math.min(eventIndex, events.length));
  for (let i = 0; i < upto; i++) {
    try { state = applyEvent(state, events[i]); } catch { break; }
  }
  return state;
}
