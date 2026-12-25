import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { GameState, Piece } from '../src/engine.ts';
import {
  BALANCE, CARD_COST, CARD_DEFS, IllegalActionError, applyCard, applyEndTurn,
  applyEvent, applyMove, applySkill, createGame, getPiece, isLateGame,
  isTrapped, legalCards, legalMoves, legalSkills, mainThreat, pieceAt,
  replay, terrainCounts, willBeTrapped,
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
/** Spend every guardian negation so trap tests measure timing only. */
function spendGuardians(state: GameState): void {
  for (const p of state.pieces) if (p.trait === 'guardian') p.traitUsed = true;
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

test('shield break pays resource and pushes core square toward attacker', () => {
  let s = createGame('hard');
  clearBoard(s);
  const queen = place(s, 'tribunal-queen-1', 4, 2);
  s.terrain[0][4] = 'sea';
  const before = s.resources.tribunal;
  s = applyMove(s, { kind: 'move', pieceId: queen.id, toX: 4, toY: 0 });
  assert.equal(piece(s, 'seaborn-king-1').shield, false);
  assert.equal(s.resources.tribunal, Math.min(5, before + BALANCE.shieldBreakResource));
  assert.equal(s.terrain[0][4], 'normal'); // sea pushed one step toward light
});

test('滿潮決戰: shields dissolve at late round and cannot be restored', () => {
  // Setup starting in late game: shields already gone.
  const late = createGame('hard', { setup: { round: BALANCE.lateGameRound } });
  assert.equal(isLateGame(late), true);
  assert.equal(piece(late, 'seaborn-king-1').shield, false);
  assert.equal(piece(late, 'tribunal-king-1').shield, false);
  // Beginner late game starts later.
  const beginner = createGame('beginner', { setup: { round: BALANCE.lateGameRound } });
  assert.equal(isLateGame(beginner), false);
  assert.equal(piece(beginner, 'seaborn-king-1').shield, true);

  // Crossing into late game dissolves shields; restore skill/card disappear.
  let s = createGame('hard', { cards: true, seed: 3, setup: {
    pieces: [
      { side: 'tribunal', type: 'king', x: 4, y: 7 },
      { side: 'tribunal', type: 'pawn', x: 0, y: 6 },
      { side: 'seaborn', type: 'king', x: 4, y: 0 },
      { side: 'seaborn', type: 'pawn', x: 0, y: 1 },
    ],
    turn: 'seaborn', round: BALANCE.lateGameRound - 1,
    resources: { tribunal: 5, seaborn: 5 },
  } });
  const seaPawn = s.pieces.find((p) => p.side === 'seaborn' && p.type === 'pawn') as Piece;
  s = applyMove(s, { kind: 'move', pieceId: seaPawn.id, toX: 0, toY: 2 });
  s = applyEndTurn(s); // round increments into 滿潮決戰
  assert.equal(s.round, BALANCE.lateGameRound);
  assert.equal(s.pieces.filter((p) => p.type === 'king').every((p) => !p.shield), true);
  // Tribunal to move: holy-shield card must not be offered even if in hand.
  s.hand = ['holy-shield'];
  const tribPawn = s.pieces.find((p) => p.side === 'tribunal' && p.type === 'pawn') as Piece;
  s = applyMove(s, { kind: 'move', pieceId: tribPawn.id, toX: 0, toY: 5 });
  assert.equal(legalCards(s).some((c) => c.cardId === 'holy-shield'), false);
  s = applyEndTurn(s);
  // Seaborn to move: shield-restore skill must not be offered.
  const seaPawn2 = s.pieces.find((p) => p.side === 'seaborn' && p.type === 'pawn') as Piece;
  s = applyMove(s, { kind: 'move', pieceId: seaPawn2.id, toX: 0, toY: 3 });
  assert.equal(legalSkills(s).some((a) => a.skillName === '潮汐護盾'), false);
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

test('regression: sea tide covering tribunal at the boundary traps one turn, not two', () => {
  let s = createGame('hard');
  clearBoard(s);
  spendGuardians(s);
  const knight = place(s, 'tribunal-knight-1', 4, 2);
  knight.trait = 'keen';
  const pawn = place(s, 'tribunal-pawn-1', 0, 6);
  pawn.trait = 'keen';
  const seaPawn = place(s, 'seaborn-pawn-1', 0, 1);
  seaPawn.trait = 'keen';
  s.pendingTide = { x: 4, y: 2, side: 'seaborn' }; // normal -> sea onto the knight
  s.turn = 'seaborn';
  s.turnIndex = 1;
  s = applyMove(s, { kind: 'move', pieceId: seaPawn.id, toX: 0, toY: 2 });
  s = applyEndTurn(s); // tide resolves; tribunal turn about to start
  assert.equal(s.terrain[2][4], 'sea');
  assert.equal(isTrapped(s, piece(s, knight.id)), true, 'trapped for the turn about to start');
  assert.equal(legalMoves(s).some((m) => m.pieceId === knight.id), false);
  s = applyMove(s, { kind: 'move', pieceId: pawn.id, toX: 0, toY: 5 });
  s = applyEndTurn(s);
  s = applyMove(s, { kind: 'move', pieceId: seaPawn.id, toX: 0, toY: 3 });
  s = applyEndTurn(s); // next tribunal turn: trap must already be over
  assert.equal(isTrapped(s, piece(s, knight.id)), false, 'not trapped a second turn');
  assert.equal(legalMoves(s).some((m) => m.pieceId === knight.id), true);
});

test('regression: light advance covering seaborn traps one turn (symmetric with sea)', () => {
  let s = createGame('hard');
  clearBoard(s);
  spendGuardians(s);
  const hunter = place(s, 'seaborn-knight-1', 4, 5);
  hunter.trait = 'keen';
  const pawn = place(s, 'tribunal-pawn-1', 0, 6);
  pawn.trait = 'keen';
  const seaPawn = place(s, 'seaborn-pawn-1', 0, 1);
  seaPawn.trait = 'keen';
  s.pendingTide = { x: 4, y: 5, side: 'tribunal' }; // normal -> light onto the hunter
  s.turn = 'seaborn';
  s.turnIndex = 1;
  s = applyMove(s, { kind: 'move', pieceId: seaPawn.id, toX: 0, toY: 2 });
  s = applyEndTurn(s); // light advance resolves before the tribunal turn
  assert.equal(s.terrain[5][4], 'light');
  assert.equal(willBeTrapped(s, piece(s, hunter.id)), true);
  s = applyMove(s, { kind: 'move', pieceId: pawn.id, toX: 0, toY: 5 });
  s = applyEndTurn(s); // seaborn turn: hunter trapped
  assert.equal(isTrapped(s, piece(s, hunter.id)), true);
  assert.equal(legalMoves(s).some((m) => m.pieceId === hunter.id), false);
  s = applyMove(s, { kind: 'move', pieceId: seaPawn.id, toX: 0, toY: 3 });
  s = applyEndTurn(s);
  s = applyMove(s, { kind: 'move', pieceId: pawn.id, toX: 0, toY: 4 });
  s = applyEndTurn(s); // seaborn again: free
  assert.equal(isTrapped(s, piece(s, hunter.id)), false);
  assert.equal(legalMoves(s).some((m) => m.pieceId === hunter.id), true);
});

test('stepping into hostile terrain traps the skill phase and the next full turn only', () => {
  let s = createGame('hard');
  clearBoard(s);
  spendGuardians(s);
  const knight = place(s, 'tribunal-knight-1', 3, 3);
  knight.trait = 'keen';
  s.terrain[1][4] = 'sea';
  s.resources.tribunal = 5;
  s = applyMove(s, { kind: 'move', pieceId: knight.id, toX: 4, toY: 1 });
  // Documented semantics: trapped immediately, so the knight itself cannot
  // cast in this skill phase; the one full turn lost is the next own turn.
  assert.equal(isTrapped(s, piece(s, knight.id)), true);
  assert.equal(legalSkills(s).some((a) => a.pieceId === knight.id), false);
});

test('regression: castling rook landing on hostile terrain is trapped', () => {
  let s = createGame('hard');
  clearBoard(s);
  spendGuardians(s);
  const rook = place(s, 'tribunal-rook-2', 7, 7);
  rook.trait = 'keen';
  rook.hasMoved = false;
  piece(s, 'tribunal-king-1').hasMoved = false;
  s.terrain[7][5] = 'sea'; // rook lands on 5,7; king lands on 6,7 (light)
  s = applyMove(s, { kind: 'move', pieceId: 'tribunal-king-1', toX: 6, toY: 7 });
  assert.equal(piece(s, rook.id).x, 5);
  assert.equal(willBeTrapped(s, piece(s, rook.id)), true);
  assert.equal(piece(s, rook.id).trappedUntil, 2); // skill phase + next tribunal turn
  assert.equal(legalSkills(s).some((a) => a.pieceId === rook.id), false);
  assert.equal(willBeTrapped(s, piece(s, 'tribunal-king-1')), false);
});

test('regression: hunter attacking a shielded core needs no chain-step landing', () => {
  let s = createGame('hard');
  clearBoard(s);
  s.turn = 'seaborn';
  s.turnIndex = 1;
  const hunter = place(s, 'seaborn-knight-1', 2, 6);
  const attacks = legalMoves(s).filter(
    (m) => m.pieceId === hunter.id && m.captureId === 'tribunal-king-1',
  );
  assert.equal(attacks.length, 1, 'exactly one core attack, no extra-step variants');
  assert.equal(attacks[0].extraToX, null);
  s = applyMove(s, { kind: 'move', pieceId: hunter.id, toX: 4, toY: 7 });
  assert.equal(piece(s, 'tribunal-king-1').shield, false);
  assert.equal(piece(s, hunter.id).x, 2, 'hunter stays put on a shield break');
  assert.equal(piece(s, hunter.id).y, 6);
});

test('regression: lantern-oil card nets +1 resource after its cost', () => {
  let s = createGame('hard', { cards: true, seed: 5 });
  clearBoard(s);
  const pawn = place(s, 'tribunal-pawn-1', 0, 6);
  s.resources.tribunal = CARD_COST;
  s.hand = ['lantern-oil'];
  s = applyMove(s, { kind: 'move', pieceId: pawn.id, toX: 0, toY: 5 });
  const action = legalCards(s).find((c) => c.cardId === 'lantern-oil');
  assert.ok(action);
  assert.match(action.label, /淨 \+1/);
  assert.match(CARD_DEFS.find((c) => c.id === 'lantern-oil')?.desc ?? '', /淨 \+1/);
  s = applyCard(s, { kind: 'card', cardId: 'lantern-oil' });
  assert.equal(s.resources.tribunal, CARD_COST + 1);
});

test('regression: bind-verdict goes through trap immunities', () => {
  const setup = (trait: 'brave' | 'keen'): { s: GameState; hunterId: string } => {
    let s = createGame('hard', { cards: true, seed: 5 });
    clearBoard(s);
    spendGuardians(s);
    const pawn = place(s, 'tribunal-pawn-1', 0, 6);
    pawn.trait = 'keen';
    const hunter = place(s, 'seaborn-knight-1', 4, 3);
    hunter.trait = trait;
    hunter.traitUsed = false;
    s.terrain[3][4] = 'light'; // hostile to seaborn, as the card requires
    s.resources.tribunal = 5;
    s.hand = ['bind-verdict'];
    s = applyMove(s, { kind: 'move', pieceId: pawn.id, toX: 0, toY: 5 });
    return { s, hunterId: hunter.id };
  };
  // Brave negates the bind exactly like a terrain trap, and is spent.
  const brave = setup('brave');
  let s = applyCard(brave.s, { kind: 'card', cardId: 'bind-verdict', targetPieceId: brave.hunterId });
  assert.equal(willBeTrapped(s, piece(s, brave.hunterId)), false);
  assert.equal(piece(s, brave.hunterId).traitUsed, true);
  // Without an immunity the bind traps for the next seaborn turn.
  const plain = setup('keen');
  s = applyCard(plain.s, { kind: 'card', cardId: 'bind-verdict', targetPieceId: plain.hunterId });
  assert.equal(isTrapped(s, piece(s, plain.hunterId)), true); // seaborn to move
  assert.equal(legalMoves(s).some((m) => m.pieceId === plain.hunterId), false);
});

test('regression: summons never create a last-rank pawn that cannot move', () => {
  // Reinforcement card: tribunal pawn on y=0 would be stuck forever.
  let s = createGame('hard', { cards: true, seed: 5 });
  clearBoard(s);
  const ally = place(s, 'tribunal-pawn-1', 1, 1);
  const mover = place(s, 'tribunal-pawn-2', 2, 6);
  s.terrain[0][0] = 'light';
  s.terrain[1][0] = 'light';
  s.resources.tribunal = 5;
  s.hand = ['reinforcement'];
  s = applyMove(s, { kind: 'move', pieceId: mover.id, toX: 2, toY: 5 });
  const summons = legalCards(s).filter((c) => c.cardId === 'reinforcement');
  assert.equal(summons.some((c) => c.targetY === 0), false, 'no summon on y=0');
  assert.equal(summons.some((c) => c.targetX === 0 && c.targetY === 1), true, 'y=1 still offered');
  assert.ok(ally.alive);
  // Queen 漲潮產卵: seaborn pawn on y=7 would be stuck forever.
  const q = createGame('hard');
  clearBoard(q);
  const queen = place(q, 'seaborn-queen-1', 4, 6);
  q.terrain[7][4] = 'sea';
  q.resources.seaborn = 5;
  q.turn = 'seaborn';
  q.turnIndex = 1;
  q.phase = 'skill';
  const spawns = legalSkills(q).filter((a) => a.pieceId === queen.id);
  assert.equal(spawns.some((a) => a.targetX === 4 && a.targetY === 7), false, 'no spawn on y=7');
});

test('mark has no expiry: it survives turns and a doubled trap', () => {
  let s = createGame('hard');
  clearBoard(s);
  spendGuardians(s);
  const bishop = place(s, 'tribunal-bishop-1', 2, 4);
  bishop.trait = 'keen';
  const pawn = place(s, 'tribunal-pawn-1', 0, 6);
  pawn.trait = 'keen';
  const hunter = place(s, 'seaborn-knight-1', 4, 2);
  hunter.trait = 'keen';
  const seaPawn = place(s, 'seaborn-pawn-1', 7, 1);
  seaPawn.trait = 'keen';
  s.resources.tribunal = 5;
  s.terrain[4][3] = 'light'; // hunter will step here and trap double
  s = applyMove(s, { kind: 'move', pieceId: pawn.id, toX: 0, toY: 5 });
  s = applySkill(s, { kind: 'skill', pieceId: bishop.id, targetPieceId: hunter.id });
  assert.equal(piece(s, hunter.id).marked, true);
  s = applyMove(s, { kind: 'move', pieceId: hunter.id, toX: 3, toY: 4 });
  // Marked entry trap: skill phase + two full seaborn turns (turnIndex 3, 5).
  assert.equal(piece(s, hunter.id).trappedUntil, 5);
  s = applyEndTurn(s);
  s = applyMove(s, { kind: 'move', pieceId: pawn.id, toX: 0, toY: 4 });
  s = applyEndTurn(s); // seaborn turn 3: trapped
  assert.equal(isTrapped(s, piece(s, hunter.id)), true);
  s = applyMove(s, { kind: 'move', pieceId: seaPawn.id, toX: 7, toY: 2 });
  s = applyEndTurn(s);
  s = applyMove(s, { kind: 'move', pieceId: pawn.id, toX: 0, toY: 3 });
  s = applyEndTurn(s); // seaborn turn 5: still trapped (doubled)
  assert.equal(isTrapped(s, piece(s, hunter.id)), true);
  s = applyMove(s, { kind: 'move', pieceId: seaPawn.id, toX: 7, toY: 3 });
  s = applyEndTurn(s);
  s = applyMove(s, { kind: 'move', pieceId: pawn.id, toX: 0, toY: 2 });
  s = applyEndTurn(s); // seaborn turn 7: free, and the mark is still there
  assert.equal(isTrapped(s, piece(s, hunter.id)), false);
  assert.equal(piece(s, hunter.id).marked, true, 'mark only clears by capture');
});

test('cooldown N: unavailable for N-1 own turns, ready on the Nth', () => {
  let s = createGame('hard');
  clearBoard(s);
  const pawn = place(s, 'tribunal-pawn-1', 0, 6);
  pawn.trait = 'keen';
  const rook = place(s, 'tribunal-rook-1', 2, 4);
  rook.trait = 'keen'; // not swift: cooldown stays 3
  const seaPawn = place(s, 'seaborn-pawn-1', 0, 1);
  seaPawn.trait = 'keen';
  s.terrain[4][3] = 'sea';
  s.resources.tribunal = 5;
  s = applyMove(s, { kind: 'move', pieceId: pawn.id, toX: 0, toY: 5 });
  s = applySkill(s, { kind: 'skill', pieceId: rook.id, targetX: 3, targetY: 4 });
  assert.equal(piece(s, rook.id).cooldown, 3);
  const kingShuttle: [number, number][] = [[3, 7], [4, 7], [3, 7]];
  for (let own = 1; own <= 3; own++) {
    s = applyMove(s, { kind: 'move', pieceId: seaPawn.id, toX: 0, toY: 1 + own });
    s = applyEndTurn(s); // tribunal turn starts: cooldown ticks down
    assert.equal(piece(s, rook.id).cooldown, 3 - own);
    s = applyMove(s, { kind: 'move', pieceId: 'tribunal-king-1', toX: kingShuttle[own - 1][0], toY: 7 });
    assert.equal(
      legalSkills(s).some((a) => a.pieceId === rook.id),
      own === 3,
      'rook skill availability on own turn ' + own,
    );
    s = applyEndTurn(s);
  }
});

test('regression: AI pruning scores the end-turn baseline with evaluate, not 0', () => {
  // Every available skill here costs 1 resource to shift one terrain cell
  // (net negative), so ending the turn is the best continuation. With the
  // old hard-coded baseline score of 0, the positive evaluate() scores of
  // the skills crowded end-turn out of the pruned top-3 and the AI was
  // forced to cast; now it must choose to just end the turn.
  const s = createGame('hard');
  clearBoard(s);
  const rook = place(s, 'tribunal-rook-1', 2, 4);
  rook.trait = 'keen';
  const knight = place(s, 'tribunal-knight-1', 5, 4);
  knight.trait = 'keen';
  const pawn = place(s, 'tribunal-pawn-1', 0, 6);
  pawn.trait = 'keen';
  s.resources.tribunal = 5;
  const turn = aiTakeTurn(s, 1);
  assert.equal(turn.skill, null);
  assert.equal(turn.card, null);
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

test('fuzz: seed sweep over difficulties and card mode keeps invariants and replays', () => {
  const difficulties = ['beginner', 'normal', 'hard', 'challenge'] as const;
  // 64 games (was 12, hard only, no cards): every difficulty, half with
  // judgment cards, each from its own RNG seed. Still ~1s locally.
  for (let game = 0; game < 64; game++) {
    const difficulty = difficulties[game % difficulties.length];
    const cards = game % 2 === 1;
    const gameSeed = 1000 + game * 7919;
    let seed = (1234567 + game * 2654435761) % 2147483648;
    const rand = (): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    let s = createGame(difficulty, { cards, seed: gameSeed });
    for (let step = 0; step < 500 && !s.winner && s.phase !== 'over'; step++) {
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
        const cardActions = legalCards(s);
        const roll = rand();
        if (skills.length > 0 && roll < 0.4) {
          const a = skills[Math.floor(rand() * skills.length)];
          s = applySkill(s, {
            kind: 'skill', pieceId: a.pieceId,
            targetPieceId: a.targetPieceId || undefined,
            targetX: a.targetX ?? undefined, targetY: a.targetY ?? undefined,
          });
        } else if (cardActions.length > 0 && roll < 0.65) {
          const a = cardActions[Math.floor(rand() * cardActions.length)];
          s = applyCard(s, {
            kind: 'card', cardId: a.cardId,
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
      assert.ok(s.round >= 1 && s.round <= 49);
      const occupied = new Set<string>();
      for (const p of s.pieces) {
        if (!p.alive) continue;
        assert.ok(p.x >= 0 && p.x < 8 && p.y >= 0 && p.y < 8, 'piece on board');
        const key = p.x + ',' + p.y;
        assert.ok(!occupied.has(key), 'no two pieces share a square: ' + key);
        occupied.add(key);
        assert.ok(p.cooldown >= 0);
        // trappedUntil is an own-turn index: even for tribunal, odd for seaborn.
        if (p.trappedUntil >= 0) {
          assert.equal(p.trappedUntil % 2, p.side === 'tribunal' ? 0 : 1,
            'trap parity for ' + p.id);
        }
        // No pawn may sit on its last rank (summons exclude it; moves promote).
        if (p.type === 'pawn') assert.notEqual(p.y, p.side === 'tribunal' ? 0 : 7);
      }
      const kings = s.pieces.filter((p) => p.alive && p.type === 'king');
      if (!s.winner) assert.equal(kings.length, 2);
    }
    const rebuilt = replay(difficulty, s.log, { cards, seed: gameSeed });
    assert.equal(rebuilt.turnIndex, s.turnIndex);
    assert.equal(rebuilt.winner, s.winner);
    assert.deepEqual(rebuilt.terrain, s.terrain);
    assert.deepEqual(rebuilt.resources, s.resources);
    assert.deepEqual(
      rebuilt.pieces.map((p) => [p.id, p.alive, p.x, p.y, p.trappedUntil, p.marked]),
      s.pieces.map((p) => [p.id, p.alive, p.x, p.y, p.trappedUntil, p.marked]),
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
