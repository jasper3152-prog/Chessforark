// 《審判庭棋局：滿潮判令》deterministic rules engine.
// Pure functions only: no DOM, no network, no storage, no Math.random.
// A game is fully described by createGame(options) + an event list (event sourcing).

export type Side = 'tribunal' | 'seaborn';
export type PieceType = 'pawn' | 'knight' | 'bishop' | 'rook' | 'queen' | 'king';
export type Terrain = 'normal' | 'light' | 'sea';
export type Phase = 'move' | 'skill' | 'over';
export type Difficulty = 'beginner' | 'normal' | 'hard' | 'challenge';
export type TraitId = 'brave' | 'swift' | 'keen' | 'guardian';

export interface Piece {
  id: string;
  side: Side;
  type: PieceType;
  x: number;
  y: number;
  alive: boolean;
  hasMoved: boolean;
  /** Inclusive turnIndex of the last own turn this piece must skip; -1 = not trapped. */
  trappedUntil: number;
  cooldown: number;
  marked: boolean;
  shield: boolean;
  trait: TraitId;
  traitUsed: boolean;
  evolved: number;
}

export interface GameState {
  version: string;
  difficulty: Difficulty;
  turn: Side;
  phase: Phase;
  /** Increments after seaborn ends a turn; starts at 1. */
  round: number;
  /** Increments every side turn; starts at 0 (tribunal to move). */
  turnIndex: number;
  pieces: Piece[];
  terrain: Terrain[][];
  resources: Record<Side, number>;
  winner: Side | null;
  endReason: string | null;
  pendingTide: { x: number; y: number; side: Side } | null;
  stats: { trapped: number; captures: number; skills: number };
  log: GameEvent[];
}

export type GameEvent =
  | { kind: 'move'; pieceId: string; toX: number; toY: number; promoteTo?: PieceType; extraToX?: number; extraToY?: number }
  | { kind: 'skill'; pieceId: string; targetPieceId?: string; targetX?: number; targetY?: number }
  | { kind: 'endTurn' };

export interface Move {
  pieceId: string;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  captureId: string | null;
  castle: 'king' | 'queen' | null;
  promoteTo: PieceType | null;
  extraToX: number | null;
  extraToY: number | null;
}

export interface SkillAction {
  pieceId: string;
  skillName: string;
  cost: number;
  cooldown: number;
  targetPieceId: string | null;
  targetX: number | null;
  targetY: number | null;
  label: string;
}

export const RULES_VERSION = '0.2.0';
export const RESOURCE_CAP = 5;

export const PIECE_NAMES: Record<Side, Record<PieceType, string>> = {
  tribunal: { pawn: '守夜人', knight: '巡海騎士', bishop: '審判官', rook: '燈塔守衛', queen: '艾麗妮', king: '大審判官' },
  seaborn: { pawn: '幼體', knight: '獵手', bishop: '溺亡祭司', rook: '礁岩', queen: '潮母', king: '深海之心' },
};

export const SKILL_DEFS: Record<Side, Record<PieceType, { name: string; cost: number; cooldown: number; desc: string }>> = {
  tribunal: {
    pawn: { name: '結陣', cost: 1, cooldown: 2, desc: '解除一名相鄰友軍的受困' },
    knight: { name: '提燈躍擊', cost: 1, cooldown: 2, desc: '把相鄰一格地板推向燈光' },
    bishop: { name: '標記判決', cost: 1, cooldown: 3, desc: '標記斜線上一名敵人，被吃時額外得燈火、受困加倍' },
    rook: { name: '照亮航道', cost: 1, cooldown: 2, desc: '把直線相鄰一格地板推向燈光' },
    queen: { name: '細劍與手炮', cost: 3, cooldown: 4, desc: '擊退相鄰敵人一格，或與相鄰友軍交換位置' },
    king: { name: '審判結界', cost: 2, cooldown: 3, desc: '解除一名友軍受困，並把其腳下地板推向燈光' },
  },
  seaborn: {
    pawn: { name: '適應進化', cost: 1, cooldown: 2, desc: '解除一名相鄰友軍幼體的受困並使其獲得「敏銳」' },
    knight: { name: '嗜血連跳', cost: 1, cooldown: 2, desc: '移動到相鄰空格（不能吃子）' },
    bishop: { name: '深海牽引', cost: 1, cooldown: 3, desc: '把斜線上一名棋子往海水方向拉一格' },
    rook: { name: '潮汐衝擊', cost: 1, cooldown: 2, desc: '震退相鄰敵人一格' },
    queen: { name: '漲潮產卵', cost: 3, cooldown: 4, desc: '擴張相鄰一格海水，或在相鄰海水空格召喚幼體' },
    king: { name: '潮汐護盾', cost: 2, cooldown: 4, desc: '恢復核心護盾' },
  },
};

export const TRAIT_NAMES: Record<TraitId, string> = {
  brave: '勇敢（第一次受困被抵消）',
  swift: '迅捷（技能冷卻少 1）',
  keen: '敏銳（吃子額外得 1 資源）',
  guardian: '守護（相鄰友軍第一次受困被抵消）',
};

const TRAIT_CYCLE: TraitId[] = ['brave', 'swift', 'keen', 'guardian'];
const BACK_RANK: PieceType[] = ['rook', 'knight', 'bishop', 'queen', 'king', 'bishop', 'knight', 'rook'];

export function otherSide(side: Side): Side {
  return side === 'tribunal' ? 'seaborn' : 'tribunal';
}
export function inBoard(x: number, y: number): boolean {
  return x >= 0 && x < 8 && y >= 0 && y < 8;
}
export function hostileTerrain(side: Side): Terrain {
  return side === 'tribunal' ? 'sea' : 'light';
}
export function ownTerrain(side: Side): Terrain {
  return side === 'tribunal' ? 'light' : 'sea';
}

function makePiece(side: Side, type: PieceType, x: number, y: number, index: number): Piece {
  return {
    id: side + '-' + type + '-' + index,
    side, type, x, y,
    alive: true, hasMoved: false, trappedUntil: -1, cooldown: 0,
    marked: false, shield: type === 'king',
    trait: TRAIT_CYCLE[(x + (side === 'seaborn' ? 2 : 0)) % 4],
    traitUsed: false, evolved: 0,
  };
}

export function createGame(difficulty: Difficulty = 'normal'): GameState {
  const terrain: Terrain[][] = [];
  for (let y = 0; y < 8; y++) {
    const row: Terrain[] = [];
    for (let x = 0; x < 8; x++) row.push(y <= 1 ? 'sea' : y >= 6 ? 'light' : 'normal');
    terrain.push(row);
  }
  const pieces: Piece[] = [];
  const counters: Record<string, number> = {};
  const add = (side: Side, type: PieceType, x: number, y: number): void => {
    const key = side + type;
    counters[key] = (counters[key] || 0) + 1;
    pieces.push(makePiece(side, type, x, y, counters[key]));
  };
  for (let x = 0; x < 8; x++) {
    add('seaborn', BACK_RANK[x], x, 0);
    add('seaborn', 'pawn', x, 1);
    add('tribunal', 'pawn', x, 6);
    add('tribunal', BACK_RANK[x], x, 7);
  }
  // Handicap by difficulty (讓子): seaborn starts short-handed except hard/challenge.
  const remove = (pred: (p: Piece) => boolean): void => {
    const p = pieces.find(pred);
    if (p) p.alive = false;
  };
  if (difficulty === 'beginner') {
    remove((p) => p.side === 'seaborn' && p.type === 'knight' && p.x === 6);
    remove((p) => p.side === 'seaborn' && p.type === 'pawn' && p.x === 4);
  } else if (difficulty === 'normal') {
    remove((p) => p.side === 'seaborn' && p.type === 'knight' && p.x === 6);
  }
  return {
    version: RULES_VERSION,
    difficulty,
    turn: 'tribunal',
    phase: 'move',
    round: 1,
    turnIndex: 0,
    pieces,
    terrain,
    resources: { tribunal: 3, seaborn: difficulty === 'challenge' ? 3 : difficulty === 'beginner' ? 1 : 2 },
    winner: null,
    endReason: null,
    pendingTide: null,
    stats: { trapped: 0, captures: 0, skills: 0 },
    log: [],
  };
}

export function cloneState(state: GameState): GameState {
  return (typeof structuredClone === 'function' ? structuredClone(state) : JSON.parse(JSON.stringify(state))) as GameState;
}
export function pieceAt(state: GameState, x: number, y: number): Piece | null {
  return state.pieces.find((p) => p.alive && p.x === x && p.y === y) || null;
}
export function getPiece(state: GameState, id: string): Piece | null {
  return state.pieces.find((p) => p.id === id) || null;
}
export function isTrapped(state: GameState, piece: Piece): boolean {
  return piece.alive && piece.trappedUntil >= state.turnIndex &&
    (piece.trappedUntil - state.turnIndex) % 2 === 0 &&
    piece.side === state.turn;
}
/** Trapped on its owner's next turn (for display / AI), regardless of whose turn it is. */
export function willBeTrapped(state: GameState, piece: Piece): boolean {
  if (!piece.alive || piece.trappedUntil < 0) return false;
  const nextOwn = piece.side === state.turn ? state.turnIndex : state.turnIndex + 1;
  return piece.trappedUntil >= nextOwn && (piece.trappedUntil - nextOwn) % 2 === 0;
}

const KNIGHT_DELTAS = [[1, 2], [2, 1], [2, -1], [1, -2], [-1, -2], [-2, -1], [-2, 1], [-1, 2]];
const KING_DELTAS = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
const ROOK_DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const BISHOP_DIRS = [[1, 1], [1, -1], [-1, 1], [-1, -1]];

function baseMove(piece: Piece, toX: number, toY: number, captureId: string | null): Move {
  return {
    pieceId: piece.id, fromX: piece.x, fromY: piece.y, toX, toY,
    captureId, castle: null, promoteTo: null, extraToX: null, extraToY: null,
  };
}

export function legalMoves(state: GameState, side: Side = state.turn): Move[] {
  if (state.phase === 'over' || state.winner) return [];
  const moves: Move[] = [];
  for (const piece of state.pieces) {
    if (!piece.alive || piece.side !== side) continue;
    if (side === state.turn && isTrapped(state, piece)) continue;
    if (side !== state.turn && willBeTrapped(state, piece)) continue;
    const addStep = (x: number, y: number): boolean => {
      if (!inBoard(x, y)) return false;
      const target = pieceAt(state, x, y);
      if (target && target.side === side) return false;
      moves.push(baseMove(piece, x, y, target ? target.id : null));
      return !target;
    };
    const slide = (dirs: number[][]): void => {
      for (const [dx, dy] of dirs) {
        let x = piece.x + dx;
        let y = piece.y + dy;
        while (inBoard(x, y)) {
          if (!addStep(x, y)) break;
          x += dx; y += dy;
        }
      }
    };
    if (piece.type === 'pawn') {
      const dir = side === 'tribunal' ? -1 : 1;
      const startY = side === 'tribunal' ? 6 : 1;
      const lastY = side === 'tribunal' ? 0 : 7;
      const pushPawn = (x: number, y: number, captureId: string | null): void => {
        if (y === lastY) {
          for (const t of ['knight', 'bishop', 'rook'] as PieceType[]) {
            const m = baseMove(piece, x, y, captureId);
            m.promoteTo = t;
            moves.push(m);
          }
        } else {
          moves.push(baseMove(piece, x, y, captureId));
        }
      };
      if (inBoard(piece.x, piece.y + dir) && !pieceAt(state, piece.x, piece.y + dir)) {
        pushPawn(piece.x, piece.y + dir, null);
        if (piece.y === startY && !piece.hasMoved && !pieceAt(state, piece.x, piece.y + dir * 2)) {
          moves.push(baseMove(piece, piece.x, piece.y + dir * 2, null));
        }
      }
      for (const dx of [-1, 1]) {
        const x = piece.x + dx;
        const y = piece.y + dir;
        if (!inBoard(x, y)) continue;
        const target = pieceAt(state, x, y);
        if (target && target.side !== side) pushPawn(x, y, target.id);
      }
    } else if (piece.type === 'knight') {
      for (const [dx, dy] of KNIGHT_DELTAS) addStep(piece.x + dx, piece.y + dy);
      // Seaborn hunter passive 嗜血連跳: after a capture it may step one more
      // square to an empty cell (never a second capture). Offered as variants.
      if (side === 'seaborn') {
        const captures = moves.filter((m) => m.pieceId === piece.id && m.captureId);
        for (const cap of captures) {
          for (const [dx, dy] of KING_DELTAS) {
            const x = cap.toX + dx;
            const y = cap.toY + dy;
            if (!inBoard(x, y) || pieceAt(state, x, y)) continue;
            if (x === piece.x && y === piece.y) continue;
            const variant = { ...cap, extraToX: x, extraToY: y };
            moves.push(variant);
          }
        }
      }
    } else if (piece.type === 'bishop') {
      slide(BISHOP_DIRS);
    } else if (piece.type === 'rook') {
      slide(ROOK_DIRS);
    } else if (piece.type === 'queen') {
      slide(ROOK_DIRS);
      slide(BISHOP_DIRS);
    } else if (piece.type === 'king') {
      for (const [dx, dy] of KING_DELTAS) addStep(piece.x + dx, piece.y + dy);
      // Castling: king + rook unmoved, path empty, neither trapped.
      if (!piece.hasMoved && !isTrapped(state, piece)) {
        const homeY = side === 'tribunal' ? 7 : 0;
        if (piece.x === 4 && piece.y === homeY) {
          const tryCastle = (rookX: number, kingToX: number, between: number[], kind: 'king' | 'queen'): void => {
            const rook = pieceAt(state, rookX, homeY);
            if (!rook || rook.type !== 'rook' || rook.side !== side || rook.hasMoved) return;
            if (isTrapped(state, rook)) return;
            if (between.some((x) => pieceAt(state, x, homeY))) return;
            const m = baseMove(piece, kingToX, homeY, null);
            m.castle = kind;
            moves.push(m);
          };
          tryCastle(7, 6, [5, 6], 'king');
          tryCastle(0, 2, [1, 2, 3], 'queen');
        }
      }
    }
  }
  return moves;
}

function gainResource(state: GameState, side: Side, amount: number): void {
  state.resources[side] = Math.min(RESOURCE_CAP, state.resources[side] + amount);
}

/** Shift terrain one step toward `side` control: sea→normal→light or reverse. */
export function shiftTerrain(state: GameState, x: number, y: number, side: Side): boolean {
  if (!inBoard(x, y)) return false;
  const cur = state.terrain[y][x];
  const order: Terrain[] = ['sea', 'normal', 'light'];
  const idx = order.indexOf(cur);
  const next = side === 'tribunal' ? Math.min(2, idx + 1) : Math.max(0, idx - 1);
  if (next === idx) return false;
  state.terrain[y][x] = order[next];
  const occupant = pieceAt(state, x, y);
  if (occupant) maybeTrap(state, occupant, false);
  return true;
}

function adjacentAllies(state: GameState, piece: Piece): Piece[] {
  return state.pieces.filter((p) => p.alive && p.side === piece.side && p.id !== piece.id &&
    Math.abs(p.x - piece.x) <= 1 && Math.abs(p.y - piece.y) <= 1);
}

/** Apply hostile-terrain trap to a piece standing on it. Returns true if trapped. */
export function maybeTrap(state: GameState, piece: Piece, doubleDuration: boolean): boolean {
  if (!piece.alive) return false;
  if (state.terrain[piece.y][piece.x] !== hostileTerrain(piece.side)) return false;
  if (willBeTrapped(state, piece)) return true; // no stacking
  // Negations: brave trait, guardian ally, tribunal pawn 結陣 formation.
  if (piece.trait === 'brave' && !piece.traitUsed) { piece.traitUsed = true; return false; }
  const guardian = adjacentAllies(state, piece).find((p) => p.trait === 'guardian' && !p.traitUsed);
  if (guardian) { guardian.traitUsed = true; return false; }
  if (piece.side === 'tribunal' && piece.type === 'pawn' && adjacentAllies(state, piece).length > 0 && !piece.traitUsed) {
    piece.traitUsed = true;
    return false;
  }
  const firstSkip = piece.side === state.turn ? state.turnIndex + 2 : state.turnIndex + 1;
  piece.trappedUntil = doubleDuration || piece.marked ? firstSkip + 2 : firstSkip;
  state.stats.trapped += 1;
  return true;
}

export class IllegalActionError extends Error {}

export function applyMove(state: GameState, event: Extract<GameEvent, { kind: 'move' }>): GameState {
  if (state.phase !== 'move') throw new IllegalActionError('現在不是移動階段');
  const legal = legalMoves(state);
  const move = legal.find((m) => m.pieceId === event.pieceId && m.toX === event.toX && m.toY === event.toY &&
    (m.promoteTo || null) === (event.promoteTo || null) &&
    (m.extraToX ?? null) === (event.extraToX ?? null) &&
    (m.extraToY ?? null) === (event.extraToY ?? null));
  if (!move) throw new IllegalActionError('非法移動：' + event.pieceId + ' → ' + event.toX + ',' + event.toY);
  return executeMove(state, move, event);
}

/** Apply a move already produced by legalMoves (hot path for AI search). */
export function applyLegalMove(state: GameState, move: Move): GameState {
  return executeMove(state, move, {
    kind: 'move', pieceId: move.pieceId, toX: move.toX, toY: move.toY,
    promoteTo: move.promoteTo || undefined,
    extraToX: move.extraToX ?? undefined, extraToY: move.extraToY ?? undefined,
  });
}

function executeMove(state: GameState, move: Move, event: Extract<GameEvent, { kind: 'move' }>): GameState {
  const next = cloneState(state);
  const piece = getPiece(next, move.pieceId) as Piece;
  const target = move.captureId ? getPiece(next, move.captureId) : null;

  // Core shield: attacking a shielded core breaks the shield, attacker stays.
  if (target && target.type === 'king' && target.shield) {
    target.shield = false;
    piece.hasMoved = true;
    next.phase = 'skill';
    next.log.push(event);
    return next;
  }

  if (target) {
    target.alive = false;
    next.stats.captures += 1;
    gainResource(next, piece.side, 1);
    if (target.marked) gainResource(next, piece.side, 1);
    if (piece.trait === 'keen') gainResource(next, piece.side, 1);
    // Territory advances on capture.
    shiftTerrain(next, move.toX, move.toY, piece.side);
    // Seaborn pawn 適應進化: captures evolve it; second capture becomes a knight.
    if (piece.side === 'seaborn' && piece.type === 'pawn') {
      piece.evolved += 1;
      piece.trait = 'keen';
      if (piece.evolved >= 2) piece.type = 'knight';
    }
    // Seaborn rook 礁岩 passive 潮汐衝擊: shove one adjacent enemy away.
    if (piece.side === 'seaborn' && piece.type === 'rook') {
      const victim = next.pieces.find((p) => p.alive && p.side !== piece.side &&
        Math.abs(p.x - move.toX) <= 1 && Math.abs(p.y - move.toY) <= 1 && p.type !== 'king');
      if (victim) pushPiece(next, victim, Math.sign(victim.x - move.toX), Math.sign(victim.y - move.toY));
    }
  }

  piece.x = move.toX;
  piece.y = move.toY;
  piece.hasMoved = true;

  if (move.castle) {
    const homeY = piece.side === 'tribunal' ? 7 : 0;
    const rook = pieceAt(next, move.castle === 'king' ? 7 : 0, homeY);
    if (rook) { rook.x = move.castle === 'king' ? 5 : 3; rook.hasMoved = true; }
  }
  if (move.promoteTo) {
    piece.type = move.promoteTo;
    gainResource(next, piece.side, 1);
  }
  // Tribunal knight 提燈躍擊 passive: capture lights the landing square.
  if (target && piece.side === 'tribunal' && piece.type === 'knight') {
    next.terrain[piece.y][piece.x] = 'light';
  }
  // Hunter extra step.
  if (move.extraToX !== null && move.extraToY !== null) {
    piece.x = move.extraToX;
    piece.y = move.extraToY;
  }
  maybeTrap(next, piece, false);

  if (target && target.type === 'king') {
    next.winner = piece.side;
    next.endReason = '擊破核心';
    next.phase = 'over';
  } else {
    next.phase = 'skill';
  }
  next.log.push(event);
  return next;
}

/** Push a piece one square; returns false if blocked. Triggers trap on landing. */
export function pushPiece(state: GameState, piece: Piece, dx: number, dy: number): boolean {
  const x = piece.x + dx;
  const y = piece.y + dy;
  if (!inBoard(x, y) || pieceAt(state, x, y)) return false;
  piece.x = x;
  piece.y = y;
  piece.hasMoved = true;
  maybeTrap(state, piece, false);
  return true;
}

function lineTargets(state: GameState, piece: Piece, dirs: number[][], enemyOnly: boolean): Piece[] {
  const out: Piece[] = [];
  for (const [dx, dy] of dirs) {
    let x = piece.x + dx;
    let y = piece.y + dy;
    while (inBoard(x, y)) {
      const target = pieceAt(state, x, y);
      if (target) {
        if (!enemyOnly || target.side !== piece.side) out.push(target);
        break;
      }
      x += dx; y += dy;
    }
  }
  return out;
}

export function legalSkills(state: GameState): SkillAction[] {
  if (state.phase !== 'skill' || state.winner) return [];
  const side = state.turn;
  const actions: SkillAction[] = [];
  for (const piece of state.pieces) {
    if (!piece.alive || piece.side !== side) continue;
    if (isTrapped(state, piece) || piece.cooldown > 0) continue;
    const def = SKILL_DEFS[side][piece.type];
    if (state.resources[side] < def.cost) continue;
    const cooldown = Math.max(1, def.cooldown - (piece.trait === 'swift' ? 1 : 0));
    const add = (targetPieceId: string | null, targetX: number | null, targetY: number | null, label: string): void => {
      actions.push({ pieceId: piece.id, skillName: def.name, cost: def.cost, cooldown, targetPieceId, targetX, targetY, label });
    };
    const name = PIECE_NAMES[side][piece.type];
    if (side === 'tribunal' && piece.type === 'pawn') {
      for (const ally of adjacentAllies(state, piece)) {
        if (willBeTrapped(state, ally)) add(ally.id, null, null, name + '結陣救援 ' + PIECE_NAMES[side][ally.type]);
      }
    } else if (piece.type === 'knight' && side === 'tribunal') {
      for (const [dx, dy] of KING_DELTAS) {
        const x = piece.x + dx; const y = piece.y + dy;
        if (inBoard(x, y) && state.terrain[y][x] !== 'light') add(null, x, y, name + '提燈躍擊照亮 ' + x + ',' + y);
      }
    } else if (piece.type === 'bishop' && side === 'tribunal') {
      for (const enemy of lineTargets(state, piece, BISHOP_DIRS, true)) {
        if (!enemy.marked) add(enemy.id, null, null, name + '標記判決 ' + PIECE_NAMES.seaborn[enemy.type]);
      }
    } else if (piece.type === 'rook' && side === 'tribunal') {
      for (const [dx, dy] of ROOK_DIRS) {
        const x = piece.x + dx; const y = piece.y + dy;
        if (inBoard(x, y) && state.terrain[y][x] !== 'light') add(null, x, y, name + '照亮航道 ' + x + ',' + y);
      }
    } else if (piece.type === 'queen' && side === 'tribunal') {
      for (const other of state.pieces) {
        if (!other.alive || other.id === piece.id) continue;
        if (Math.abs(other.x - piece.x) > 1 || Math.abs(other.y - piece.y) > 1) continue;
        if (other.side !== side) {
          const px = other.x + Math.sign(other.x - piece.x);
          const py = other.y + Math.sign(other.y - piece.y);
          if (inBoard(px, py) && !pieceAt(state, px, py)) add(other.id, null, null, '艾麗妮手炮擊退 ' + PIECE_NAMES.seaborn[other.type]);
        } else {
          add(other.id, null, null, '艾麗妮與 ' + PIECE_NAMES[side][other.type] + ' 交換位置');
        }
      }
    } else if (piece.type === 'king' && side === 'tribunal') {
      for (const ally of state.pieces) {
        if (ally.alive && ally.side === side && ally.id !== piece.id && willBeTrapped(state, ally)) {
          add(ally.id, null, null, '大審判官審判結界救援 ' + PIECE_NAMES[side][ally.type]);
        }
      }
    } else if (side === 'seaborn' && piece.type === 'pawn') {
      for (const ally of adjacentAllies(state, piece)) {
        if (ally.type === 'pawn' && willBeTrapped(state, ally)) add(ally.id, null, null, name + '適應進化救援幼體');
      }
    } else if (side === 'seaborn' && piece.type === 'knight') {
      for (const [dx, dy] of KING_DELTAS) {
        const x = piece.x + dx; const y = piece.y + dy;
        if (inBoard(x, y) && !pieceAt(state, x, y)) add(null, x, y, name + '嗜血連跳至 ' + x + ',' + y);
      }
    } else if (side === 'seaborn' && piece.type === 'bishop') {
      for (const target of lineTargets(state, piece, BISHOP_DIRS, false)) {
        const y = target.y - 1;
        if (inBoard(target.x, y) && !pieceAt(state, target.x, y)) {
          add(target.id, null, null, name + '深海牽引 ' + PIECE_NAMES[target.side][target.type]);
        }
      }
    } else if (side === 'seaborn' && piece.type === 'rook') {
      for (const enemy of state.pieces) {
        if (!enemy.alive || enemy.side === side) continue;
        if (Math.abs(enemy.x - piece.x) > 1 || Math.abs(enemy.y - piece.y) > 1) continue;
        const px = enemy.x + Math.sign(enemy.x - piece.x);
        const py = enemy.y + Math.sign(enemy.y - piece.y);
        if (inBoard(px, py) && !pieceAt(state, px, py)) add(enemy.id, null, null, name + '潮汐衝擊 ' + PIECE_NAMES.tribunal[enemy.type]);
      }
    } else if (side === 'seaborn' && piece.type === 'queen') {
      for (const [dx, dy] of KING_DELTAS) {
        const x = piece.x + dx; const y = piece.y + dy;
        if (!inBoard(x, y)) continue;
        if (!pieceAt(state, x, y) && state.terrain[y][x] === 'sea') add(null, x, y, '潮母漲潮產卵於 ' + x + ',' + y);
        else if (state.terrain[y][x] !== 'sea') add(null, x, y, '潮母漲潮擴張 ' + x + ',' + y);
      }
    } else if (side === 'seaborn' && piece.type === 'king') {
      if (!piece.shield) add(piece.id, null, null, '深海之心恢復潮汐護盾');
    }
  }
  return actions;
}

export function applySkill(state: GameState, event: Extract<GameEvent, { kind: 'skill' }>): GameState {
  if (state.phase !== 'skill') throw new IllegalActionError('現在不是技能階段');
  const legal = legalSkills(state);
  const action = legal.find((a) => a.pieceId === event.pieceId &&
    (a.targetPieceId || null) === (event.targetPieceId ?? null) &&
    (a.targetX ?? null) === (event.targetX ?? null) &&
    (a.targetY ?? null) === (event.targetY ?? null));
  if (!action) throw new IllegalActionError('非法技能：' + event.pieceId);
  return executeSkill(state, action, event);
}

/** Apply a skill already produced by legalSkills (hot path for AI search). */
export function applyLegalSkill(state: GameState, action: SkillAction): GameState {
  return executeSkill(state, action, {
    kind: 'skill', pieceId: action.pieceId,
    targetPieceId: action.targetPieceId || undefined,
    targetX: action.targetX ?? undefined, targetY: action.targetY ?? undefined,
  });
}

function executeSkill(state: GameState, action: SkillAction, event: Extract<GameEvent, { kind: 'skill' }>): GameState {
  const next = cloneState(state);
  const piece = getPiece(next, action.pieceId) as Piece;
  const target = action.targetPieceId ? getPiece(next, action.targetPieceId) : null;
  next.resources[next.turn] -= action.cost;
  piece.cooldown = action.cooldown;
  next.stats.skills += 1;

  if (piece.side === 'tribunal' && piece.type === 'pawn' && target) {
    target.trappedUntil = -1;
  } else if (piece.type === 'knight' && piece.side === 'tribunal' && action.targetX !== null) {
    shiftTerrain(next, action.targetX, action.targetY as number, 'tribunal');
  } else if (piece.type === 'bishop' && piece.side === 'tribunal' && target) {
    target.marked = true;
  } else if (piece.type === 'rook' && piece.side === 'tribunal' && action.targetX !== null) {
    shiftTerrain(next, action.targetX, action.targetY as number, 'tribunal');
  } else if (piece.type === 'queen' && piece.side === 'tribunal' && target) {
    if (target.side !== piece.side) {
      pushPiece(next, target, Math.sign(target.x - piece.x), Math.sign(target.y - piece.y));
    } else {
      const tx = target.x; const ty = target.y;
      target.x = piece.x; target.y = piece.y;
      piece.x = tx; piece.y = ty;
      piece.hasMoved = true; target.hasMoved = true;
      maybeTrap(next, piece, false);
      maybeTrap(next, target, false);
    }
  } else if (piece.type === 'king' && piece.side === 'tribunal' && target) {
    target.trappedUntil = -1;
    shiftTerrain(next, target.x, target.y, 'tribunal');
  } else if (piece.side === 'seaborn' && piece.type === 'pawn' && target) {
    target.trappedUntil = -1;
    target.trait = 'keen';
  } else if (piece.side === 'seaborn' && piece.type === 'knight' && action.targetX !== null) {
    piece.x = action.targetX;
    piece.y = action.targetY as number;
    piece.hasMoved = true;
    maybeTrap(next, piece, false);
  } else if (piece.side === 'seaborn' && piece.type === 'bishop' && target) {
    target.y -= 1;
    target.hasMoved = true;
    maybeTrap(next, target, false);
  } else if (piece.side === 'seaborn' && piece.type === 'rook' && target) {
    pushPiece(next, target, Math.sign(target.x - piece.x), Math.sign(target.y - piece.y));
  } else if (piece.side === 'seaborn' && piece.type === 'queen' && action.targetX !== null) {
    const x = action.targetX; const y = action.targetY as number;
    if (!pieceAt(next, x, y) && next.terrain[y][x] === 'sea') {
      const count = next.pieces.filter((p) => p.id.startsWith('seaborn-pawn-')).length + 1;
      const spawn = makePiece('seaborn', 'pawn', x, y, 100 + count);
      spawn.hasMoved = true;
      next.pieces.push(spawn);
    } else {
      shiftTerrain(next, x, y, 'seaborn');
    }
  } else if (piece.side === 'seaborn' && piece.type === 'king') {
    piece.shield = true;
  }
  next.log.push(event);
  return endTurnInternal(next);
}

function tideInterval(state: GameState): number {
  return state.difficulty === 'beginner' ? 6 : 4;
}

function chooseTideCell(state: GameState, side: Side): { x: number; y: number; side: Side } | null {
  // Deterministic frontier cell adjacent to that side's terrain, near center.
  const own = ownTerrain(side);
  let best: { x: number; y: number; score: number } | null = null;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      if (state.terrain[y][x] === own) continue;
      const near = KING_DELTAS.some(([dx, dy]) => inBoard(x + dx, y + dy) && state.terrain[y + dy][x + dx] === own);
      if (!near) continue;
      const score = Math.abs(x - 3.5) * 2 + ((x + state.round) % 3) - Math.abs(y - 3.5) * 0.1;
      if (!best || score < best.score) best = { x, y, score };
    }
  }
  return best ? { x: best.x, y: best.y, side } : null;
}

function endTurnInternal(state: GameState): GameState {
  const next = state;
  const endingSide = next.turn;
  next.turn = otherSide(next.turn);
  next.turnIndex += 1;
  next.phase = 'move';
  if (endingSide === 'seaborn') {
    // Tide: warn one round ahead, then advance sea by one cell.
    if (next.pendingTide) {
      shiftTerrain(next, next.pendingTide.x, next.pendingTide.y, next.pendingTide.side);
      next.pendingTide = null;
    }
    next.round += 1;
    if (next.round % tideInterval(next) === 0) {
      // Tide and lantern-light advance alternately so both territories press.
      const side: Side = (next.round / tideInterval(next)) % 2 === 0 ? 'tribunal' : 'seaborn';
      next.pendingTide = chooseTideCell(next, side);
    }
  }
  // Start-of-turn upkeep for the side to move.
  for (const piece of next.pieces) {
    if (piece.alive && piece.side === next.turn && piece.cooldown > 0) piece.cooldown -= 1;
  }
  // Tribunal king aura 審判結界: adjacent allies shed trap at turn start.
  if (next.turn === 'tribunal') {
    const king = next.pieces.find((p) => p.alive && p.side === 'tribunal' && p.type === 'king');
    if (king) {
      for (const ally of adjacentAllies(next, king)) {
        if (isTrapped(next, ally)) ally.trappedUntil = -1;
      }
    }
  }
  // If the whole side is trapped, free one piece so the game cannot stall.
  const alive = next.pieces.filter((p) => p.alive && p.side === next.turn);
  if (alive.length > 0 && alive.every((p) => isTrapped(next, p))) {
    const freed = alive.find((p) => p.type === 'king') || alive[0];
    freed.trappedUntil = -1;
  }
  return next;
}

export function applyEndTurn(state: GameState): GameState {
  if (state.phase === 'over') throw new IllegalActionError('對局已結束');
  if (state.phase === 'move' && legalMoves(state).length > 0) {
    throw new IllegalActionError('必須先移動一顆棋子');
  }
  const next = cloneState(state);
  next.log.push({ kind: 'endTurn' });
  return endTurnInternal(next);
}

export function applyEvent(state: GameState, event: GameEvent): GameState {
  if (event.kind === 'move') return applyMove(state, event);
  if (event.kind === 'skill') return applySkill(state, event);
  return applyEndTurn(state);
}

/** Event sourcing: rebuild a game from its initial options + event list. */
export function replay(difficulty: Difficulty, events: GameEvent[]): GameState {
  let state = createGame(difficulty);
  for (const event of events) state = applyEvent(state, event);
  return state;
}

/** Enemy intent: only the main threat (core or queen capturable next turn). */
export function mainThreat(state: GameState, defender: Side): Move | null {
  const attacker = otherSide(defender);
  const moves = legalMoves(state, attacker);
  const scored = moves
    .filter((m) => m.captureId)
    .map((m) => ({ m, target: getPiece(state, m.captureId as string) as Piece }))
    .filter(({ target }) => target.type === 'king' || target.type === 'queen')
    .sort((a, b) => (b.target.type === 'king' ? 1 : 0) - (a.target.type === 'king' ? 1 : 0));
  return scored.length ? scored[0].m : null;
}

export function terrainCounts(state: GameState): Record<Terrain, number> {
  const counts: Record<Terrain, number> = { normal: 0, light: 0, sea: 0 };
  for (const row of state.terrain) for (const cell of row) counts[cell] += 1;
  return counts;
}
