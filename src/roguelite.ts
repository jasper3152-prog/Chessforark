// Phase 8 「無盡燈塔」roguelite extension layer. Strictly isolated: standard
// createGame()/engine/server behaviour is untouched; relics only transform
// the setup of a roguelite floor game and clamp cooldowns/hand in the
// frontend extension layer (open/closed principle).
import { cloneState, createGame } from './engine.ts';
import type { Difficulty, GameState, PieceType, TraitId } from './engine.ts';

export interface RelicDef {
  id: string; name: string; desc: string;
  school: 'light' | 'irene' | 'cards' | 'general';
}
export const RELICS: RelicDef[] = [
  { id: 'trait-queen-brave', name: '艾麗妮·勇敢', desc: '艾麗妮獲得勇敢特性（第一次受困被抵消）', school: 'irene' },
  { id: 'trait-queen-swift', name: '艾麗妮·迅捷', desc: '艾麗妮獲得迅捷特性（技能冷卻少 1）', school: 'irene' },
  { id: 'trait-knight-keen', name: '巡海騎士·敏銳', desc: '巡海騎士獲得敏銳特性（吃子額外得燈火）', school: 'irene' },
  { id: 'trait-rook-guardian', name: '燈塔守衛·守護', desc: '燈塔守衛獲得守護特性（相鄰友軍免受困）', school: 'light' },
  { id: 'trait-pawn-brave', name: '守夜人·勇敢', desc: '守夜人獲得勇敢特性', school: 'light' },
  { id: 'start-lantern', name: '燈油儲備', desc: '每層起始燈火 +1（可疊加）', school: 'general' },
  { id: 'cooldown-down', name: '提燈熟練', desc: '我方技能冷卻 -1（最低 1，可疊加）', school: 'irene' },
  { id: 'card-verdict', name: '專屬判令·明光', desc: '每回合手牌保證含「明光判令」強力判令卡', school: 'cards' },
  { id: 'card-reset', name: '專屬判令·重置', desc: '每回合手牌保證含「冷卻重置」強力判令卡', school: 'cards' },
  { id: 'light-push', name: '燈塔光域', desc: '開局推進 1 格燈光領地（可疊加格數）', school: 'light' },
];
const RELIC_BY_ID = new Map(RELICS.map((r) => [r.id, r]));

export interface RogueliteRun {
  seed: number;
  floor: number;        // next floor to play (1-based)
  bestFloor: number;    // highest floor cleared
  relics: string[];     // picked relic ids (stacking allowed)
  active: boolean;
}
export function newRun(seed: number, bestFloor = 0): RogueliteRun {
  return { seed: seed >>> 0, floor: 1, bestFloor, relics: [], active: true };
}
function rng(seed: number): () => number {
  let h = seed >>> 0;
  return () => {
    h = (h * 1664525 + 1013904223) >>> 0;
    return h / 4294967296;
  };
}
/** Deterministic 3-choice relic offer for clearing `floor`. */
export function offerRelics(run: RogueliteRun): RelicDef[] {
  const rand = rng(run.seed ^ (run.floor * 2654435761));
  const pool = [...RELICS];
  const picks: RelicDef[] = [];
  while (picks.length < 3 && pool.length) {
    picks.push(pool.splice(Math.floor(rand() * pool.length), 1)[0]);
  }
  return picks;
}
export function applyRelic(run: RogueliteRun, relicId: string): RogueliteRun {
  if (!RELIC_BY_ID.has(relicId)) return run;
  return { ...run, relics: [...run.relics, relicId] };
}
export function clearFloor(run: RogueliteRun): RogueliteRun {
  return { ...run, bestFloor: Math.max(run.bestFloor, run.floor), floor: run.floor + 1 };
}
export function endRun(run: RogueliteRun): RogueliteRun {
  return { ...run, active: false, bestFloor: Math.max(run.bestFloor, run.floor - 1) };
}
export function relicCount(run: RogueliteRun, id: string): number {
  return run.relics.filter((r) => r === id).length;
}
/** Build summary for defeat settlement. */
export function runSchool(run: RogueliteRun): string {
  const counts = { light: 0, irene: 0, cards: 0, general: 0 };
  for (const id of run.relics) counts[RELIC_BY_ID.get(id)?.school ?? 'general']++;
  const top = (Object.entries(counts) as [string, number][])
    .sort((a, b) => b[1] - a[1])[0];
  if (!top || top[1] === 0) return '未成型';
  return { light: '燈光鋪地流', irene: '艾麗妮速殺流', cards: '判令卡連發流', general: '均衡流' }[top[0]] as string;
}

const TRAIT_GRANTS: Record<string, { type: PieceType; trait: TraitId }> = {
  'trait-queen-brave': { type: 'queen', trait: 'brave' },
  'trait-queen-swift': { type: 'queen', trait: 'swift' },
  'trait-knight-keen': { type: 'knight', trait: 'keen' },
  'trait-rook-guardian': { type: 'rook', trait: 'guardian' },
  'trait-pawn-brave': { type: 'pawn', trait: 'brave' },
};
export function floorDifficulty(floor: number): Difficulty {
  return floor <= 2 ? 'beginner' : floor <= 5 ? 'normal' : floor <= 8 ? 'hard' : 'challenge';
}
export function isEliteFloor(floor: number): boolean { return floor % 3 === 0; }

/**
 * Build one floor's game purely through createGame setup + extension-layer
 * state transforms. Enemy affixes scale with floor; every 3rd floor is an
 * elite boss formation. Standard games never pass through here.
 */
export function buildFloorGame(run: RogueliteRun): GameState {
  const floor = run.floor;
  const cards = relicCount(run, 'card-verdict') + relicCount(run, 'card-reset') > 0;
  const state = createGame(floorDifficulty(floor), {
    cards, seed: (run.seed ^ (floor * 40503)) >>> 0,
  });
  const next = cloneState(state);
  // Player relics.
  next.resources.tribunal = Math.min(5, next.resources.tribunal + relicCount(run, 'start-lantern'));
  for (const id of run.relics) {
    const grant = TRAIT_GRANTS[id];
    if (grant) {
      for (const p of next.pieces) {
        if (p.side === 'tribunal' && p.type === grant.type) p.trait = grant.trait;
      }
    }
  }
  const push = relicCount(run, 'light-push');
  for (let i = 0; i < push; i++) {
    // Push light one cell into the midline, centre-out, deterministic.
    const cells = [3, 4, 2, 5, 1, 6, 0, 7];
    const x = cells[i % cells.length];
    const y = 5 - Math.floor(i / cells.length);
    if (y >= 0) next.terrain[y][x] = 'light';
  }
  // Enemy affixes by floor.
  next.resources.seaborn = Math.min(5, next.resources.seaborn + Math.floor(floor / 3));
  if (floor >= 4) {
    // Unit strengthening: seaborn back rank starts evolved/marked-resistant
    // via evolved counter + guardian traits on rooks.
    for (const p of next.pieces) {
      if (p.side === 'seaborn' && (p.type === 'rook' || p.type === 'bishop')) p.trait = 'guardian';
      if (p.side === 'seaborn' && p.type === 'queen') p.evolved = Math.min(3, Math.floor(floor / 4));
    }
  }
  if (isEliteFloor(floor)) {
    // Elite boss formation: revive handicapped seaborn pieces + sea push.
    for (const p of next.pieces) if (p.side === 'seaborn') p.alive = true;
    for (let x = 0; x < 8; x++) if (next.terrain[2][x] === 'normal') next.terrain[2][x] = 'sea';
    next.resources.seaborn = Math.min(5, next.resources.seaborn + 1);
  }
  return next;
}

/**
 * Extension-layer per-step transform (frontend calls after each tribunal
 * step): cooldown relics clamp cooldowns (min 1), exclusive-card relics
 * guarantee the card in hand. Returns a new state only when changed.
 */
export function applyRogueliteStep(run: RogueliteRun, state: GameState): GameState {
  const cdDown = relicCount(run, 'cooldown-down');
  const guaranteed = relicCount(run, 'card-reset') > 0 ? 'cooldown-reset'
    : relicCount(run, 'card-verdict') > 0 ? 'bright-verdict' : null;
  let changed = false;
  const next = cloneState(state);
  if (cdDown > 0) {
    for (const p of next.pieces) {
      if (p.side === 'tribunal' && p.cooldown > 1) {
        const clamped = Math.max(1, p.cooldown - cdDown);
        if (clamped !== p.cooldown) { p.cooldown = clamped; changed = true; }
      }
    }
  }
  if (guaranteed && next.cardsEnabled && next.turn === 'tribunal'
    && next.phase === 'skill' && next.hand.length && !next.hand.includes(guaranteed)) {
    next.hand = [guaranteed, ...next.hand.slice(1)];
    changed = true;
  }
  return changed ? next : state;
}

// ---------- serialization (localStorage / settings channel) ----------
export function serializeRun(run: RogueliteRun): string {
  return JSON.stringify(run);
}
export function deserializeRun(raw: unknown): RogueliteRun | null {
  try {
    const data = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!data || typeof data !== 'object') return null;
    const r = data as Record<string, unknown>;
    if (!Number.isInteger(r.seed) || !Number.isInteger(r.floor)
      || !Number.isInteger(r.bestFloor) || !Array.isArray(r.relics)) return null;
    const floor = r.floor as number;
    if (floor < 1 || floor > 999) return null;
    const relics = (r.relics as unknown[]).filter(
      (id): id is string => typeof id === 'string' && RELIC_BY_ID.has(id));
    return {
      seed: (r.seed as number) >>> 0, floor,
      bestFloor: Math.max(0, Math.min(999, r.bestFloor as number)),
      relics, active: r.active !== false,
    };
  } catch { return null; }
}
