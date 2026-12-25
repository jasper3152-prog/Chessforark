// Phase 7 shareable board codes: deterministic, URL-safe, strict whitelist
// validation. Pure functions; decoding never throws — malformed or hostile
// input returns null. Format: CF1.<payload>.<checksum>
// payload = header(10) + terrain(64) + pieces(8 each), all [0-9a-z].
import { createGame } from './engine.ts';
import type { Difficulty, GameState, PieceType, SetupPiece, Side, Terrain, TraitId } from './engine.ts';

const SIDES: Side[] = ['tribunal', 'seaborn'];
const TYPES: PieceType[] = ['pawn', 'knight', 'bishop', 'rook', 'queen', 'king'];
const TRAITS: TraitId[] = ['brave', 'swift', 'keen', 'guardian'];
const DIFFS: Difficulty[] = ['beginner', 'normal', 'hard', 'challenge'];
const MAX_CODE_LENGTH = 600;
const MAX_PIECES_PER_SIDE = 20;

function checksum(payload: string): string {
  let h = 2166136261;
  for (let i = 0; i < payload.length; i++) {
    h ^= payload.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36).padStart(6, '0').slice(-6);
}
const d2 = (n: number): string => String(n).padStart(2, '0');

/** Encode a live board into a short URL-safe challenge code. */
export function encodeBoard(state: GameState, goalRounds = 0): string {
  const header = [
    DIFFS.indexOf(state.difficulty),
    state.turn === 'seaborn' ? 1 : 0,
    d2(Math.min(48, Math.max(1, state.round))),
    Math.min(5, Math.max(0, state.resources.tribunal)),
    Math.min(5, Math.max(0, state.resources.seaborn)),
    d2(Math.min(48, Math.max(0, goalRounds))),
    state.cardsEnabled ? 1 : 0,
  ].join('');
  let terrain = '';
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    terrain += state.terrain[y][x] === 'light' ? 'l' : state.terrain[y][x] === 'sea' ? 's' : '.';
  }
  const pieces = state.pieces.filter((p) => p.alive)
    .sort((a, b) => (a.side + a.type + a.y + a.x).localeCompare(b.side + b.type + b.y + b.x))
    .map((p) => {
      const flags = (p.shield ? 1 : 0) | (p.hasMoved ? 2 : 0) | (p.marked ? 4 : 0)
        | (p.trappedUntil >= 0 ? 8 : 0);
      return [
        SIDES.indexOf(p.side), TYPES.indexOf(p.type), p.x, p.y,
        TRAITS.indexOf(p.trait), flags.toString(16),
        Math.min(9, Math.max(0, p.cooldown)), Math.min(9, p.evolved),
      ].join('');
    }).join('');
  const payload = header + terrain + pieces;
  return 'CF1.' + payload + '.' + checksum(payload);
}

export interface DecodedBoard { state: GameState; goalRounds: number }

/** Strict whitelist decode. Returns null for anything malformed/hostile. */
export function decodeBoard(code: unknown): DecodedBoard | null {
  try {
    if (typeof code !== 'string' || code.length > MAX_CODE_LENGTH) return null;
    const m = /^CF1\.([0-9a-z.]{74,560})\.([0-9a-z]{6})$/.exec(code.trim());
    if (!m) return null;
    const payload = m[1];
    if (checksum(payload) !== m[2]) return null;
    const num = (s: string): number => (/^[0-9]+$/.test(s) ? Number(s) : NaN);
    const diffIdx = num(payload[0]);
    const turnIdx = num(payload[1]);
    const round = num(payload.slice(2, 4));
    const resT = num(payload[4]);
    const resS = num(payload[5]);
    const goal = num(payload.slice(6, 8));
    const cards = num(payload[8]);
    if (!(diffIdx >= 0 && diffIdx < 4) || !(turnIdx === 0 || turnIdx === 1)) return null;
    if (!(round >= 1 && round <= 48) || !(resT >= 0 && resT <= 5) || !(resS >= 0 && resS <= 5)) return null;
    if (!(goal >= 0 && goal <= 48) || !(cards === 0 || cards === 1)) return null;
    const terrainStr = payload.slice(9, 73);
    if (!/^[ls.]{64}$/.test(terrainStr)) return null;
    const pieceStr = payload.slice(73);
    if (pieceStr.length === 0 || pieceStr.length % 8 !== 0) return null;
    const setupPieces: SetupPiece[] = [];
    const occupied = new Set<string>();
    const counts: Record<Side, number> = { tribunal: 0, seaborn: 0 };
    const kings: Record<Side, number> = { tribunal: 0, seaborn: 0 };
    const evolved: number[] = [];
    for (let i = 0; i < pieceStr.length; i += 8) {
      const c = pieceStr.slice(i, i + 8);
      const sideIdx = num(c[0]); const typeIdx = num(c[1]);
      const x = num(c[2]); const y = num(c[3]); const traitIdx = num(c[4]);
      const flags = /^[0-9a-f]$/.test(c[5]) ? parseInt(c[5], 16) : NaN;
      const cooldown = num(c[6]); const evo = num(c[7]);
      if (!(sideIdx === 0 || sideIdx === 1) || !(typeIdx >= 0 && typeIdx < 6)) return null;
      if (!(x >= 0 && x < 8) || !(y >= 0 && y < 8) || !(traitIdx >= 0 && traitIdx < 4)) return null;
      if (!(flags >= 0 && flags <= 15) || !(cooldown >= 0 && cooldown <= 9) || !(evo >= 0 && evo <= 9)) return null;
      const key = x + ',' + y;
      if (occupied.has(key)) return null;
      occupied.add(key);
      const side = SIDES[sideIdx];
      counts[side]++;
      if (counts[side] > MAX_PIECES_PER_SIDE) return null;
      if (TYPES[typeIdx] === 'king') kings[side]++;
      setupPieces.push({
        side, type: TYPES[typeIdx], x, y, trait: TRAITS[traitIdx],
        shield: !!(flags & 1), hasMoved: !!(flags & 2), marked: !!(flags & 4),
        trapped: !!(flags & 8), cooldown,
      });
      evolved.push(evo);
    }
    if (kings.tribunal !== 1 || kings.seaborn !== 1) return null;
    const terrainRows: string[] = [];
    for (let y = 0; y < 8; y++) {
      terrainRows.push(terrainStr.slice(y * 8, y * 8 + 8).replace(/l/g, 'L').replace(/s/g, 'S'));
    }
    const state = createGame(DIFFS[diffIdx], {
      cards: cards === 1,
      setup: {
        pieces: setupPieces, terrainRows, round,
        turn: SIDES[turnIdx], resources: { tribunal: resT, seaborn: resS },
      },
    });
    // Restore exact shield/evolved (createGame dissolves shields in late game;
    // a shared puzzle must reproduce the encoded board faithfully).
    state.pieces.forEach((p, i) => {
      p.shield = !!setupPieces[i].shield;
      p.evolved = evolved[i];
    });
    return { state, goalRounds: goal };
  } catch {
    return null;
  }
}
