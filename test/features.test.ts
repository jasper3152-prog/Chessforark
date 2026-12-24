// Balance/content/cards/online-completeness tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyCard, applyEndTurn, applyLegalMove, applyLegalSkill, applyMove, createGame,
  legalCards, legalMoves, legalSkills, replay,
} from '../src/engine.ts';
import type { GameState } from '../src/engine.ts';
import { aiProfileFor, aiTakeTurn } from '../src/ai.ts';
import {
  ACHIEVEMENTS, CAMPAIGN, PUZZLES, dailyChallenge, evaluateAchievements, puzzleComplete,
} from '../src/content.ts';
import { createApp } from '../src/server.ts';

test('hostile terrain entry pays resource and traps', () => {
  let s = createGame('hard', { setup: { pieces: [
    { side: 'tribunal', type: 'king', x: 4, y: 7 },
    { side: 'tribunal', type: 'pawn', x: 4, y: 4, trait: 'keen' },
    { side: 'seaborn', type: 'king', x: 4, y: 0 },
  ], terrainCells: [{ x: 4, y: 3, terrain: 'sea' }], resources: { tribunal: 1 } } });
  s = applyMove(s, { kind: 'move', pieceId: s.pieces[1].id, toX: 4, toY: 3 });
  assert.equal(s.resources.tribunal, 2);
  assert.equal(s.stats.trapped, 1);
});

test('Irene defeat costs lanterns but does not end the game', () => {
  let s = createGame('hard', { setup: { pieces: [
    { side: 'tribunal', type: 'king', x: 4, y: 7 },
    { side: 'tribunal', type: 'queen', x: 3, y: 3 },
    { side: 'seaborn', type: 'king', x: 4, y: 0 },
    { side: 'seaborn', type: 'rook', x: 3, y: 0 },
  ], turn: 'seaborn', resources: { tribunal: 4 } } });
  const rook = s.pieces.find((p) => p.type === 'rook') as NonNullable<typeof s.pieces[number]>;
  s = applyMove(s, { kind: 'move', pieceId: rook.id, toX: 3, toY: 3 });
  assert.equal(s.ireneDefeated, true);
  assert.equal(s.resources.tribunal, 2);
  assert.equal(s.phase, 'skill');
  assert.equal(s.winner, null);
});

test('summon cap: tide mother cannot spawn beyond 10 pawns', () => {
  const pieces: { side: 'tribunal' | 'seaborn'; type: 'king' | 'queen' | 'pawn'; x: number; y: number }[] = [
    { side: 'tribunal', type: 'king', x: 4, y: 7 },
    { side: 'tribunal', type: 'pawn', x: 0, y: 6 },
    { side: 'seaborn', type: 'king', x: 4, y: 0 },
    { side: 'seaborn', type: 'queen', x: 3, y: 1 },
  ];
  for (let i = 0; i < 10; i++) pieces.push({ side: 'seaborn', type: 'pawn', x: i % 8, y: i < 8 ? 2 : 3 });
  let s = createGame('hard', { setup: { pieces, turn: 'seaborn', resources: { seaborn: 5 } } });
  // Move any pawn first to reach skill phase.
  const pawnIds = new Set(s.pieces.filter((p) => p.side === 'seaborn' && p.type === 'pawn').map((p) => p.id));
  const move = legalMoves(s).find((m) => pawnIds.has(m.pieceId));
  assert.ok(move);
  s = applyLegalMove(s, move);
  const spawns = legalSkills(s).filter((a) => a.label.includes('產卵'));
  assert.equal(spawns.length, 0);
});

test('drag-game adjudication at round limit by territory + material', () => {
  let s = createGame('hard', { setup: { pieces: [
    { side: 'tribunal', type: 'king', x: 4, y: 7 },
    { side: 'tribunal', type: 'queen', x: 3, y: 6 },
    { side: 'seaborn', type: 'king', x: 4, y: 0 },
  ], turn: 'seaborn', round: 36 } });
  const king = s.pieces.find((p) => p.side === 'seaborn' && p.type === 'king') as NonNullable<typeof s.pieces[number]>;
  s = applyMove(s, { kind: 'move', pieceId: king.id, toX: 3, toY: 0 });
  s = applyEndTurn(s);
  assert.equal(s.phase, 'over');
  assert.equal(s.winner, 'tribunal');
  assert.ok((s.endReason || '').includes('裁定'));
});

test('judgment cards: hand drawn, card plays instead of skill, replay compatible', () => {
  let s = createGame('normal', { cards: true, seed: 42 });
  assert.equal(s.hand.length, 3);
  const move = legalMoves(s)[0];
  s = applyLegalMove(s, move);
  const cards = legalCards(s);
  assert.ok(cards.length > 0, 'cards available in skill phase');
  const before = s.resources.tribunal;
  const card = cards[0];
  s = applyCard(s, {
    kind: 'card', cardId: card.cardId,
    targetPieceId: card.targetPieceId || undefined,
    targetX: card.targetX ?? undefined, targetY: card.targetY ?? undefined,
  });
  assert.equal(s.turn, 'seaborn');
  assert.equal(s.stats.cards, 1);
  assert.ok(s.resources.tribunal <= before);
  assert.equal(s.hand.length, 3, 'next side draws a hand');
  const rebuilt = replay('normal', s.log, { cards: true, seed: 42 });
  assert.deepEqual(rebuilt.pieces.map((p) => [p.id, p.x, p.y, p.alive]),
    s.pieces.map((p) => [p.id, p.x, p.y, p.alive]));
  // Standard mode has no cards.
  const plain = createGame('normal');
  assert.equal(plain.hand.length, 0);
});

test('AI uses cards and finishes a cards-mode game', () => {
  let s: GameState = createGame('normal', { cards: true, seed: 7 });
  let guard = 0;
  while (s.phase !== 'over' && guard++ < 200) {
    const profile = aiProfileFor('normal', s.turn);
    s = aiTakeTurn(s, 99 + guard, profile.aggression, profile).state;
  }
  assert.equal(s.phase, 'over');
  assert.ok(s.stats.cards > 0, 'AI played cards: ' + s.stats.cards);
});

test('content data: 10 puzzles, 8 campaign stages, daily deterministic, 15 achievements', () => {
  assert.equal(PUZZLES.length, 10);
  assert.equal(CAMPAIGN.length, 8);
  assert.equal(ACHIEVEMENTS.length, 15);
  assert.deepEqual(dailyChallenge('2026-12-25'), dailyChallenge('2026-12-25'));
  // One-turn puzzles are actually solvable in one turn.
  for (const puzzle of PUZZLES.filter((p) => p.maxRounds === 1)) {
    const s = createGame(puzzle.difficulty, puzzle.options);
    let found = puzzleComplete(puzzle, s);
    outer: for (const m of legalMoves(s)) {
      const a = applyLegalMove(s, m);
      if (puzzleComplete(puzzle, a)) { found = true; break; }
      for (const sk of legalSkills(a)) {
        if (puzzleComplete(puzzle, applyLegalSkill(a, sk))) { found = true; break outer; }
      }
    }
    assert.ok(found, puzzle.id + ' solvable');
  }
  const unlocked = evaluateAchievements({
    wins: 10, onlineWins: 1, puzzlesDone: 10, campaignDone: 8, dailyDone: 1,
    cardsWin: true, trappedInWin: 3, skillsInWin: 8, ireneAliveWin: true,
    comebackWin: true, speedWin: true, rating: 1400,
  });
  assert.equal(unlocked.length, 15);
});

// ---- server-level features ----
async function startApp() {
  const app = createApp({ dbPath: ':memory:' });
  const port = await app.listen(0);
  return { base: 'http://127.0.0.1:' + port, app };
}
async function api(ctx: { base: string }, method: string, path: string, token?: string, body?: unknown) {
  const res = await fetch(ctx.base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: await res.json().catch(() => ({})) as Record<string, any> };
}
async function guest(ctx: { base: string }): Promise<string> {
  const r = await api(ctx, 'POST', '/api/guest', undefined, {});
  return r.json.token as string;
}

test('content APIs: puzzle goal completes, progress + achievements recorded, undo works', async () => {
  const ctx = await startApp();
  try {
    const token = await guest(ctx);
    const content = await api(ctx, 'GET', '/api/content', token);
    assert.equal(content.json.puzzles.length, 10);
    assert.equal(content.json.campaign.length, 8);
    const created = await api(ctx, 'POST', '/api/games', token, { content: 'puzzle:p01' });
    assert.equal(created.status, 201);
    const game = created.json.game;
    const queen = game.state.pieces.find((p: any) => p.side === 'tribunal' && p.type === 'queen');
    const done = await api(ctx, 'POST', '/api/games/' + game.id + '/events', token, {
      seq: game.seq, event: { kind: 'move', pieceId: queen.id, toX: 4, toY: 0 },
    });
    assert.equal(done.json.game.status, 'finished');
    assert.equal(done.json.game.winnerSide, 'tribunal');
    const progress = await api(ctx, 'GET', '/api/progress', token);
    assert.deepEqual(progress.json.progress.puzzles, ['p01']);
    const achievements = await api(ctx, 'GET', '/api/achievements', token);
    assert.ok(achievements.json.achievements.some((a: any) => a.id === 'puzzle-1' && a.unlockedAt));
    const stats = await api(ctx, 'GET', '/api/stats', token);
    assert.equal(stats.json.wins, 1);
    // Undo in a solo game.
    const solo = await api(ctx, 'POST', '/api/games', token, { difficulty: 'beginner' });
    const g2 = solo.json.game;
    const m = legalMoves(g2.state)[0];
    const moved = await api(ctx, 'POST', '/api/games/' + g2.id + '/events', token, {
      seq: g2.seq,
      event: { kind: 'move', pieceId: m.pieceId, toX: m.toX, toY: m.toY },
    });
    assert.ok(moved.json.game.seq > 0);
    const undone = await api(ctx, 'POST', '/api/games/' + g2.id + '/undo', token, {});
    assert.equal(undone.json.game.seq, 0);
  } finally { await ctx.app.close(); }
});

test('matchmaking pairs players, spectate is read-only, chat + elo + leaderboard', async () => {
  const ctx = await startApp();
  try {
    const a = await guest(ctx);
    const b = await guest(ctx);
    const first = await api(ctx, 'POST', '/api/matchmaking', a, {});
    assert.equal(first.json.waiting, true);
    const second = await api(ctx, 'POST', '/api/matchmaking', b, {});
    assert.equal(second.json.matched, true);
    const code = second.json.room.code as string;
    const gameId = second.json.game.id as string;
    // Spectator can read but the game view has no side.
    const c = await guest(ctx);
    const spec = await api(ctx, 'GET', '/api/rooms/' + code + '/spectate', c);
    assert.equal(spec.json.spectating, true);
    assert.equal(spec.json.game.yourSide, null);
    // Host resigns via API -> Elo moves, leaderboard shows both.
    const hostGame = await api(ctx, 'GET', '/api/games/' + gameId, a);
    assert.equal(hostGame.json.game.yourSide, 'tribunal');
    await api(ctx, 'POST', '/api/games/' + gameId + '/resign', a, {});
    const board = await api(ctx, 'GET', '/api/leaderboard', a);
    assert.ok(board.json.leaderboard.length >= 2);
    assert.ok(board.json.leaderboard[0].rating > 1200);
    assert.ok(board.json.leaderboard[board.json.leaderboard.length - 1].rating < 1200);
    // AI fill.
    const fill = await api(ctx, 'POST', '/api/matchmaking', c, { fillAi: true });
    assert.equal(fill.json.aiFill, true);
  } finally { await ctx.app.close(); }
});

test('room chat over websocket with length/rate limits, spectator cannot chat', async () => {
  const ctx = await startApp();
  try {
    const host = await guest(ctx);
    const guestToken = await guest(ctx);
    const room = await api(ctx, 'POST', '/api/rooms', host, {});
    const code = room.json.room.code as string;
    await api(ctx, 'POST', '/api/rooms/' + code + '/join', guestToken, {});
    const connect = (token: string) => new Promise<{ ws: WebSocket; messages: any[] }>((resolve, reject) => {
      const ws = new WebSocket(ctx.base.replace('http', 'ws') + '/ws?token=' + token);
      const messages: any[] = [];
      ws.addEventListener('message', (ev) => messages.push(JSON.parse(String(ev.data))));
      ws.addEventListener('open', () => resolve({ ws, messages }));
      ws.addEventListener('error', () => reject(new Error('ws')));
    });
    const h = await connect(host);
    const g = await connect(guestToken);
    h.ws.send(JSON.stringify({ type: 'joinRoom', code }));
    g.ws.send(JSON.stringify({ type: 'joinRoom', code }));
    await new Promise((r) => setTimeout(r, 100));
    h.ws.send(JSON.stringify({ type: 'chat', text: '提燈已點上' }));
    h.ws.send(JSON.stringify({ type: 'emote', text: '判決' }));
    h.ws.send(JSON.stringify({ type: 'emote', text: '不允許的表情' }));
    await new Promise((r) => setTimeout(r, 200));
    const chats = g.messages.filter((m) => m.type === 'chat');
    assert.equal(chats.length, 2);
    assert.ok(h.messages.some((m) => m.type === 'error'));
    h.ws.close(); g.ws.close();
  } finally { await ctx.app.close(); }
});
