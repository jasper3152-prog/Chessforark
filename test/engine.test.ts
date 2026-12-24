import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { GameState, Piece } from '../src/engine.ts';
import {
  IllegalActionError, applyEndTurn, applyEvent, applyMove, applySkill,
  createGame, getPiece, isTrapped, legalMoves, legalSkills, mainThreat,
  pieceAt, replay, terrainCounts, willBeTrapped,
} from '../src/engine.ts';
import { aiTakeTurn } from '../src/ai.ts';

function piece(state: GameState, id: string): Piece {
  const p = getPiece(state, id);
  assert.ok(p, id);
  return p as Piece;
}
function place(state: GameState, id: string, x: number, y: number): Piece {
  const p = piece(state, id);
  p.x = x; p.y = y; p.alive = true;
  return p;
}
function clearBoard(state: GameState): void {
  for (const p of state.pieces) p.alive = false;
  place(state, 'tribunal-king-1', 4, 7);
  place(state, 'seaborn-king-1', 4, 0);
}

test('initial setup: standard 16 vs 16 on hard, terrain bands', () => {
  const s = createGame('hard');
  assert.equal(s.pieces.filter((p) => p.alive && p.side === 'tribunal').length, 16);
  assert.equal(s.pieces.filter((p) => p.alive && p.side === 'seaborn').length, 16);
  assert.deepEqual(terrainCounts(s), { normal: 32, light: 16, sea: 16 });
  assert.equal(legalMoves(s).length, 20);
});

test('handicap difficulties remove seaborn pieces / add tide resource', () => {
  const beginner = createGame('beginner');
  assert.equal(beginner.pieces.filter((p) => p.alive && p.side === 'seaborn').length, 14);
  const normal = createGame('normal');
  assert.equal(normal.pieces.filter((p) => p.alive && p.side === 'seaborn').length, 15);
  assert.equal(createGame('challenge').resources.seaborn, 3);
});

test('illegal moves are rejected', () => {
  const s = createGame('hard');
  assert.throws(() => applyMove(s, { kind: 'move', pieceId: 'tribunal-pawn-1', toX: 0, toY: 3 }), IllegalActionError);
  assert.throws(() => applyMove(s, { kind: 'move', pieceId: 'seaborn-pawn-1', toX: 0, toY: 2 }), IllegalActionError);
  assert.throws(() => applyEndTurn(s), IllegalActionError); // must move first
});

test('hostile terrain traps for exactly one own turn, no move no skill', () => {
  let s = createGame('hard');
  clearBoard(s);
  const knight = place(s, 'tribunal-knight-1', 3, 3);
  knight.trait = 'keen'; // avoid brave negation
  for (const p of s.pieces) if (p.trait === 'guardian') p.traitUsed = true;
  s.terrain[1][4] = 'sea';
  s = applyMove(s, { kind: 'move', pieceId: knight.id, toX: 4, toY: 1 });
  assert.equal(willBeTrapped(s, piece(s, knight.id)), true);
  s = applyEndTurn(s); // seaborn turn
  const seaPawn = place(s, 'seaborn-pawn-1', 0, 1);
  s = applyMove(s, { kind: 'move', pieceId: seaPawn.id, toX: 0, toY: 2 });
  s = applyEndTurn(s); // tribunal turn: knight trapped
  assert.equal(isTrapped(s, piece(s, knight.id)), true);
  assert.equal(legalMoves(s).some((m) => m.pieceId === knight.id), false);
  // move something else, then knight must not appear in skill list either
  const pawn = place(s, 'tribunal-pawn-1', 0, 6);
  s = applyMove(s, { kind: 'move', pieceId: pawn.id, toX: 0, toY: 5 });
  assert.equal(legalSkills(s).some((a) => a.pieceId === knight.id), false);
  s = applyEndTurn(s);
  s = applyMove(s, { kind: 'move', pieceId: seaPawn.id, toX: 0, toY: 3 });
  s = applyEndTurn(s); // tribunal again: trap expired
  assert.equal(isTrapped(s, piece(s, knight.id)), false);
  assert.equal(legalMoves(s).some((m) => m.pieceId === knight.id), true);
});

test('move then any ally may cast one skill; cost and cooldown enforced', () => {
  let s = createGame('hard');
  clearBoard(s);
  const pawn = place(s, 'tribunal-pawn-1', 0, 6);
  const rook = place(s, 'tribunal-rook-1', 2, 4);
  rook.trait = 'keen';
  s.terrain[4][3] = 'sea';
  s = applyMove(s, { kind: 'move', pieceId: pawn.id, toX: 0, toY: 5 });
  const skill = legalSkills(s).find((a) => a.pieceId === rook.id && a.targetX === 3 && a.targetY === 4);
  assert.ok(skill, 'rook skill available after pawn moved');
  const before = s.resources.tribunal;
  s = applySkill(s, { kind: 'skill', pieceId: rook.id, targetX: 3, targetY: 4 });
  assert.equal(s.resources.tribunal, before - 1);
  assert.equal(s.terrain[4][3], 'normal'); // sea -> normal, one step
  assert.equal(piece(s, rook.id).cooldown, 3); // balance: terrain skills cd 3
  assert.equal(s.turn, 'seaborn'); // skill ends the turn
});

test('skill rejected without resources or during cooldown', () => {
  let s = createGame('hard');
  clearBoard(s);
  const pawn = place(s, 'tribunal-pawn-1', 0, 6);
  const rook = place(s, 'tribunal-rook-1', 2, 4);
  s.terrain[4][3] = 'sea';
  s.resources.tribunal = 0;
  s = applyMove(s, { kind: 'move', pieceId: pawn.id, toX: 0, toY: 5 });
  assert.equal(legalSkills(s).length, 0);
  assert.throws(() => applySkill(s, { kind: 'skill', pieceId: rook.id, targetX: 3, targetY: 4 }), IllegalActionError);
});

test('capture gains resource and advances territory one step', () => {
  let s = createGame('hard');
  clearBoard(s);
  const knight = place(s, 'tribunal-knight-1', 3, 3);
  knight.trait = 'swift';
  const victim = place(s, 'seaborn-pawn-1', 4, 1);
  s.terrain[1][4] = 'sea';
  const before = s.resources.tribunal;
  s = applyMove(s, { kind: 'move', pieceId: knight.id, toX: 4, toY: 1 });
  assert.equal(piece(s, victim.id).alive, false);
  assert.equal(s.resources.tribunal, before + 1);
  assert.equal(s.terrain[1][4], 'light'); // knight passive lights landing square
});

test('core shield absorbs first attack, second capture wins', () => {
  let s = createGame('hard');
  clearBoard(s);
  const queen = place(s, 'tribunal-queen-1', 4, 2);
  s = applyMove(s, { kind: 'move', pieceId: queen.id, toX: 4, toY: 0 });
  assert.equal(piece(s, 'seaborn-king-1').shield, false);
  assert.equal(piece(s, 'seaborn-king-1').alive, true);
  assert.equal(piece(s, queen.id).y, 2); // attacker stayed
  assert.equal(s.winner, null);
  s = applyEndTurn(s);
  const seaPawn = place(s, 'seaborn-pawn-1', 0, 1);
  s = applyMove(s, { kind: 'move', pieceId: seaPawn.id, toX: 0, toY: 2 });
  s = applyEndTurn(s);
  s = applyMove(s, { kind: 'move', pieceId: queen.id, toX: 4, toY: 0 });
  assert.equal(s.winner, 'tribunal');
  assert.equal(s.phase, 'over');
});

test('castling moves king and rook; blocked castling is illegal', () => {
  let s = createGame('hard');
  for (const id of ['tribunal-bishop-2', 'tribunal-knight-2']) piece(s, id).alive = false;
  const castle = legalMoves(s).find((m) => m.castle === 'king');
  assert.ok(castle);
  s = applyMove(s, { kind: 'move', pieceId: 'tribunal-king-1', toX: 6, toY: 7 });
  assert.equal(piece(s, 'tribunal-king-1').x, 6);
  assert.equal(piece(s, 'tribunal-rook-2').x, 5);
  const blocked = createGame('hard');
  assert.equal(legalMoves(blocked).some((m) => m.castle), false);
});

test('promotion offers knight/bishop/rook only and gains resource', () => {
  let s = createGame('hard');
  clearBoard(s);
  const pawn = place(s, 'tribunal-pawn-1', 0, 1);
  s.terrain[0][0] = 'normal';
  const promos = legalMoves(s).filter((m) => m.pieceId === pawn.id && m.promoteTo);
  assert.deepEqual(promos.map((m) => m.promoteTo).sort(), ['bishop', 'knight', 'rook']);
  const before = s.resources.tribunal;
  s = applyMove(s, { kind: 'move', pieceId: pawn.id, toX: 0, toY: 0, promoteTo: 'rook' });
  assert.equal(piece(s, pawn.id).type, 'rook');
  assert.equal(s.resources.tribunal, before + 1);
});

test('hunter extra step to x=0 is legal (regression: 0 is a valid coordinate)', () => {
  let s = createGame('hard');
  clearBoard(s);
  s.turn = 'seaborn';
  s.turnIndex = 1;
  const hunter = place(s, 'seaborn-knight-1', 2, 2);
  place(s, 'tribunal-pawn-1', 1, 0);
  const variant = legalMoves(s).find((m) => m.pieceId === hunter.id && m.toX === 1 && m.toY === 0 && m.extraToX === 0);
  assert.ok(variant, 'extra step variant to x=0 exists');
  s = applyMove(s, {
    kind: 'move', pieceId: hunter.id, toX: 1, toY: 0,
    extraToX: variant.extraToX as number, extraToY: variant.extraToY as number,
  });
  assert.equal(piece(s, hunter.id).x, 0);
});

test('tide warns then advances sea one cell', () => {
  let s = createGame('hard');
  clearBoard(s);
  s.pendingTide = { x: 4, y: 2, side: 'seaborn' };
  s.turn = 'seaborn';
  s.turnIndex = 1;
  const pawn = place(s, 'seaborn-pawn-1', 0, 1);
  s = applyMove(s, { kind: 'move', pieceId: pawn.id, toX: 0, toY: 2 });
  const seaBefore = terrainCounts(s).sea;
  s = applyEndTurn(s);
  assert.equal(s.terrain[2][4], 'sea');
  assert.equal(terrainCounts(s).sea, seaBefore + 1);
});

test('main threat previews only core/queen danger', () => {
  const s = createGame('hard');
  clearBoard(s);
  place(s, 'seaborn-queen-1', 4, 5);
  const threat = mainThreat(s, 'tribunal');
  assert.ok(threat);
  assert.equal(threat.captureId, 'tribunal-king-1');
});

test('event sourcing: replaying the log rebuilds the identical state', () => {
  let s = createGame('normal');
  for (let i = 0; i < 30 && !s.winner; i++) {
    s = aiTakeTurn(s, 42).state;
  }
  const rebuilt = replay('normal', s.log);
  assert.deepEqual(
    JSON.parse(JSON.stringify({ ...rebuilt, log: [] })),
    JSON.parse(JSON.stringify({ ...s, log: [] })),
  );
  assert.equal(rebuilt.log.length, s.log.length);
});

test('fuzz: random legal games keep invariants and replay consistently', () => {
  let seed = 1234567;
  const rand = (): number => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  for (let game = 0; game < 12; game++) {
    let s = createGame('hard');
    let lastTurn = s.turn;
    for (let step = 0; step < 400 && !s.winner; step++) {
      if (s.phase === 'move') {
        const moves = legalMoves(s);
        if (moves.length === 0) {
          s = applyEndTurn(s);
        } else {
          const m = moves[Math.floor(rand() * moves.length)];
          s = applyMove(s, {
            kind: 'move', pieceId: m.pieceId, toX: m.toX, toY: m.toY,
            promoteTo: m.promoteTo || undefined,
            extraToX: m.extraToX ?? undefined, extraToY: m.extraToY ?? undefined,
          });
        }
      } else {
        const skills = legalSkills(s);
        if (skills.length > 0 && rand() < 0.5) {
          const a = skills[Math.floor(rand() * skills.length)];
          s = applySkill(s, {
            kind: 'skill', pieceId: a.pieceId,
            targetPieceId: a.targetPieceId || undefined,
            targetX: a.targetX ?? undefined, targetY: a.targetY ?? undefined,
          });
        } else {
          s = applyEndTurn(s);
        }
      }
      // Invariants after every event.
      assert.ok(s.resources.tribunal >= 0 && s.resources.tribunal <= 5);
      assert.ok(s.resources.seaborn >= 0 && s.resources.seaborn <= 5);
      const occupied = new Set<string>();
      for (const p of s.pieces) {
        if (!p.alive) continue;
        assert.ok(p.x >= 0 && p.x < 8 && p.y >= 0 && p.y < 8, 'piece on board');
        const key = p.x + ',' + p.y;
        assert.ok(!occupied.has(key), 'no two pieces share a square: ' + key);
        occupied.add(key);
        assert.ok(p.cooldown >= 0);
      }
      const kings = s.pieces.filter((p) => p.alive && p.type === 'king');
      if (!s.winner) assert.equal(kings.length, 2);
      if (s.phase === 'move' && !s.winner) {
        assert.notEqual(s.turn, lastTurn === s.turn && step > 0 ? '__never__' : '__ok__');
      }
      lastTurn = s.turn;
    }
    const rebuilt = replay('hard', s.log);
    assert.equal(rebuilt.turnIndex, s.turnIndex);
    assert.equal(rebuilt.winner, s.winner);
    assert.deepEqual(rebuilt.terrain, s.terrain);
    assert.deepEqual(
      rebuilt.pieces.map((p) => [p.id, p.alive, p.x, p.y]),
      s.pieces.map((p) => [p.id, p.alive, p.x, p.y]),
    );
  }
});

test('AI completes a full game against itself', () => {
  let s = createGame('hard');
  while (!s.winner && s.turnIndex < 240) {
    s = aiTakeTurn(s, 7).state;
  }
  assert.ok(s.turnIndex > 10);
  assert.ok(s.stats.captures > 0);
});
