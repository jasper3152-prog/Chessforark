// Balance/content/cards/online-completeness tests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyCard, applyEndTurn, applyLegalMove, applyLegalSkill, applyMove, createGame,
  RULES_VERSION, legalCards, legalMoves, legalSkills, replay,
} from '../src/engine.ts';
import type { GameState } from '../src/engine.ts';
import { AI_PERSONALITIES, aiProfileFor, aiTakeTurn, evaluate } from '../src/ai.ts';
import {
  ACHIEVEMENTS, AI_STYLE_LABELS, CAMPAIGN, LINE_PACKS, PUZZLES, SHOP_ITEMS, analyzeGameEvents,
  campaignStars, dailyChallenge, evaluateAchievements, localFinishReward,
  pickLine, puzzleComplete,
} from '../src/content.ts';
import { WsConnection, MAX_BUFFERED_BYTES } from '../src/ws.ts';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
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
  ], turn: 'seaborn', round: 48 } });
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
  // Prefer a non-resource card: lantern-oil nets +1 resource by design.
  const card = cards.find((c) => c.cardId !== 'lantern-oil') || cards[0];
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

// ---- regression: per-side attribution, daily system, ws backpressure ----
test('analyzeGameEvents attributes traps/skills to the causing side only', () => {
  const puzzle = PUZZLES.find((q) => q.id === 'p06') as typeof PUZZLES[number];
  const s0 = createGame(puzzle.difficulty, puzzle.options);
  const pawn = s0.pieces.find((q) => q.side === 'tribunal' && q.type === 'pawn') as NonNullable<typeof s0.pieces[number]>;
  const queen = s0.pieces.find((q) => q.side === 'tribunal' && q.type === 'queen') as NonNullable<typeof s0.pieces[number]>;
  const knight = s0.pieces.find((q) => q.side === 'seaborn' && q.type === 'knight') as NonNullable<typeof s0.pieces[number]>;
  const analysis = analyzeGameEvents(puzzle.difficulty, [
    { kind: 'move', pieceId: pawn.id, toX: 4, toY: 5 },
    { kind: 'skill', pieceId: queen.id, targetPieceId: knight.id },
  ], puzzle.options);
  assert.equal(analysis.tribunal.skills, 1);
  assert.equal(analysis.tribunal.trapsInflicted, 1, 'knight pushed into light');
  assert.equal(analysis.seaborn.skills, 0);
  assert.equal(analysis.seaborn.trapsInflicted, 0, 'victim side gets no trap credit');
  assert.equal(campaignStars(analysis.finalState) >= 1, true);
});

test('ws send backpressure cap closes slow consumers', () => {
  const socket = new EventEmitter() as any;
  socket.writableLength = MAX_BUFFERED_BYTES + 1;
  let writes = 0;
  socket.write = () => { writes += 1; return true; };
  socket.end = () => undefined;
  const ws = new WsConnection(socket);
  assert.equal(ws.send('hello'), false);
  assert.equal(ws.alive, false);
  assert.ok(writes <= 1, 'only the close frame may be written');
});

test('daily system: wallet, missions, checkin, shop, appearance, codex', async () => {
  const ctx = await startApp();
  try {
    const token = await guest(ctx);
    assert.equal((await api(ctx, 'GET', '/api/wallet', token)).json.wallet.coins, 0);
    // Cannot buy before earning; currency has no client grant path.
    assert.equal((await api(ctx, 'POST', '/api/shop/theme-parchment/purchase', token, {})).status, 402);
    assert.equal((await api(ctx, 'POST', '/api/shop/nope/purchase', token, {})).status, 404);
    // Check-in: same-day repeat is idempotent, streak/wallet unchanged.
    const first = await api(ctx, 'POST', '/api/checkin', token, {});
    assert.equal(first.json.checkin.checkedInToday, true);
    assert.equal(first.json.checkin.streak, 1);
    const again = await api(ctx, 'POST', '/api/checkin', token, {});
    assert.equal(again.json.alreadyCheckedIn, true);
    assert.equal(again.json.checkin.total, 1);
    assert.equal((await api(ctx, 'GET', '/api/wallet', token)).json.wallet.coins, 0,
      'check-in grants a stamp, not currency (play-earned only)');
    // Mission claim before completion is rejected.
    assert.equal((await api(ctx, 'POST', '/api/missions/daily-play-1/claim', token, {})).status, 409);
    assert.equal((await api(ctx, 'POST', '/api/missions/nope/claim', token, {})).status, 404);
    // Win puzzle p01: first-clear reward only.
    const created = await api(ctx, 'POST', '/api/games', token, { content: 'puzzle:p01' });
    const game = created.json.game;
    const queen = game.state.pieces.find((q: any) => q.side === 'tribunal' && q.type === 'queen');
    const done = await api(ctx, 'POST', '/api/games/' + game.id + '/events', token, {
      seq: game.seq, event: { kind: 'move', pieceId: queen.id, toX: 4, toY: 0 },
    });
    assert.equal(done.json.game.status, 'finished');
    assert.equal(done.json.game.state.phase, 'over');
    assert.equal(done.json.game.state.winner, 'tribunal');
    assert.equal(done.json.game.state.endReason, '擊破核心');
    let wallet = (await api(ctx, 'GET', '/api/wallet', token)).json.wallet;
    assert.equal(wallet.coins, 30);
    assert.equal(wallet.shards, 2);
    // Puzzle win must not grant first-win / speed-win achievements.
    const achievements = (await api(ctx, 'GET', '/api/achievements', token)).json.achievements;
    const byId = Object.fromEntries(achievements.map((a: any) => [a.id, a]));
    assert.ok(byId['puzzle-1'].unlockedAt);
    assert.equal(byId['first-win'].unlockedAt, null);
    assert.equal(byId['speed-win'].unlockedAt, null);
    assert.ok(byId['irene-survives'].unlockedAt, 'tribunal win with Irene alive');
    // Missions derived from the finished game; claim once only.
    const missions = (await api(ctx, 'GET', '/api/missions', token)).json.missions;
    const play = missions.find((m: any) => m.id === 'daily-play-1');
    assert.equal(play.progress, 1);
    assert.equal(play.claimable, true);
    const claimed = await api(ctx, 'POST', '/api/missions/daily-play-1/claim', token, {});
    assert.equal(claimed.json.wallet.coins, 60);
    assert.equal((await api(ctx, 'POST', '/api/missions/daily-play-1/claim', token, {})).status, 409);
    assert.equal((await api(ctx, 'GET', '/api/wallet', token)).json.wallet.coins, 60,
      'duplicate claim does not double-pay');
    await api(ctx, 'POST', '/api/missions/daily-win-1/claim', token, {});
    const achClaim = await api(ctx, 'POST', '/api/achievements/puzzle-1/claim', token, {});
    assert.equal(achClaim.json.wallet.coins, 130);
    assert.equal((await api(ctx, 'POST', '/api/achievements/puzzle-1/claim', token, {})).status, 409);
    assert.equal((await api(ctx, 'POST', '/api/achievements/first-win/claim', token, {})).status, 409);
    // Shop: buy theme, duplicate rejected, equip owned only, cloud-saved.
    const bought = await api(ctx, 'POST', '/api/shop/theme-parchment/purchase', token, {});
    assert.equal(bought.status, 200);
    assert.equal(bought.json.wallet.coins, 50);
    assert.equal((await api(ctx, 'POST', '/api/shop/theme-parchment/purchase', token, {})).status, 409);
    assert.equal((await api(ctx, 'PUT', '/api/appearance', token, { theme: 'theme-deep-sea' })).status, 403);
    const equipped = await api(ctx, 'PUT', '/api/appearance', token, { theme: 'theme-parchment' });
    assert.equal(equipped.json.appearance.theme, 'theme-parchment');
    assert.equal((await api(ctx, 'GET', '/api/appearance', token)).json.appearance.theme, 'theme-parchment');
    const shop = (await api(ctx, 'GET', '/api/shop', token)).json;
    assert.ok(shop.items.filter((i: any) => i.kind === 'theme').length >= 3);
    assert.ok(shop.items.some((i: any) => i.kind === 'linePack' && i.id === 'lines-calm'));
    // Codex collection progress.
    const codex = (await api(ctx, 'GET', '/api/codex', token)).json.codex;
    const themes = codex.categories.find((c: any) => c.id === 'themes');
    assert.equal(themes.owned, 2);
    assert.equal(codex.categories.find((c: any) => c.id === 'puzzles').owned, 1);
    assert.ok(codex.percent > 0 && codex.percent < 1);
    wallet = (await api(ctx, 'GET', '/api/wallet', token)).json.wallet;
    assert.ok(wallet.ledger.length >= 4);
  } finally { await ctx.app.close(); }
});

test('campaign stars settle once per new star; repeat pays no star reward', async () => {
  const ctx = await startApp();
  try {
    const token = await guest(ctx);
    const me = await api(ctx, 'GET', '/api/me', token);
    const insertCampaignWin = async () => {
      const id = randomUUID();
      const setup = {
        pieces: [
          { side: 'tribunal', type: 'king', x: 4, y: 7 },
          { side: 'tribunal', type: 'queen', x: 3, y: 1 },
          { side: 'seaborn', type: 'king', x: 4, y: 0, shield: false },
        ],
      };
      ctx.app.db.prepare(`INSERT INTO games
        (id, mode, difficulty, rules_version, tribunal_user, seaborn_user, created_at, updated_at, setup_json, content_id)
        VALUES (?, 'campaign', 'beginner', ?, ?, NULL, ?, ?, ?, 'campaign:c1')`)
        .run(id, RULES_VERSION, me.json.user.id, Date.now(), Date.now(), JSON.stringify({ setup }));
      const view = await api(ctx, 'GET', '/api/games/' + id, token);
      const queen = view.json.game.state.pieces.find((q: any) => q.side === 'tribunal' && q.type === 'queen');
      return api(ctx, 'POST', '/api/games/' + id + '/events', token, {
        seq: 0, event: { kind: 'move', pieceId: queen.id, toX: 4, toY: 0 },
      });
    };
    const done = await insertCampaignWin();
    assert.equal(done.json.game.winnerSide, 'tribunal');
    const campaign = (await api(ctx, 'GET', '/api/campaign', token)).json.campaign;
    assert.equal(campaign.stages[0].stars, 3, 'win + fast + Irene alive');
    assert.equal(campaign.totalStars, 3);
    assert.equal(campaign.maxStars, 24);
    const wallet1 = (await api(ctx, 'GET', '/api/wallet', token)).json.wallet;
    assert.equal(wallet1.coins, 120, '3 stars x 40, short game pays no repeat-win reward');
    assert.equal(wallet1.shards, 6);
    await insertCampaignWin();
    const wallet2 = (await api(ctx, 'GET', '/api/wallet', token)).json.wallet;
    assert.equal(wallet2.coins, wallet1.coins, 'star reward is not farmable');
    assert.equal((await api(ctx, 'GET', '/api/campaign', token)).json.campaign.totalStars, 3);
  } finally { await ctx.app.close(); }
});

// ---------- 階段 D 零猜測戰術預覽核心 (src/preview.ts) ----------
import { buildCardPreview, buildMovePreview, buildSkillPreview, previewThreatsAfter } from '../src/preview.ts';

const pvChips = (pv: NonNullable<ReturnType<typeof buildMovePreview>>): string =>
  pv.chips.map((c) => c.text).join('｜');

test('preview (a): stepping into hostile terrain predicts trap + resource, state untouched', () => {
  const s = createGame('hard', { setup: { pieces: [
    { side: 'tribunal', type: 'king', x: 4, y: 7 },
    { side: 'tribunal', type: 'pawn', x: 4, y: 4, trait: 'keen' },
    { side: 'seaborn', type: 'king', x: 4, y: 0 },
  ], terrainCells: [{ x: 4, y: 3, terrain: 'sea' }], resources: { tribunal: 1 } } });
  const snapshot = JSON.stringify(s);
  const moves = legalMoves(s).filter((m) => m.toX === 4 && m.toY === 3);
  const pv = buildMovePreview(s, moves);
  assert.ok(pv);
  assert.equal(pv.traps.length, 1);
  assert.equal(pv.traps[0].outcome, 'trapped');
  assert.ok(pvChips(pv).includes('受困：守夜人 落入海水 e5'));
  assert.ok(pvChips(pv).includes('燈火 1→2（+1）'));
  assert.ok(pvChips(pv).includes('+1 燈火（踏入敵對地板）'), 'resource reason named');
  assert.ok(pvChips(pv).includes('技能封印'), 'trapped mover skill seal previewed');
  assert.ok(pvChips(pv).includes('最終落點'));
  assert.equal(JSON.stringify(s), snapshot, 'preview must not mutate real state');
});

test('preview (b): brave / guardian / formation negations name their exact reason', () => {
  const mk = (pieces: any[]) => createGame('hard', { setup: { pieces,
    terrainCells: [{ x: 4, y: 3, terrain: 'sea' }] } });
  // Brave self-negation.
  let s = mk([
    { side: 'tribunal', type: 'king', x: 0, y: 7 },
    { side: 'tribunal', type: 'knight', x: 3, y: 5, trait: 'brave' },
    { side: 'seaborn', type: 'king', x: 4, y: 0 },
  ]);
  let pv = buildMovePreview(s, legalMoves(s).filter((m) => m.toX === 4 && m.toY === 3));
  assert.ok(pv && pv.traps[0]?.outcome === 'negated' && pv.traps[0].reason.includes('勇敢'));
  // Guardian ally adjacent to the landing square.
  s = mk([
    { side: 'tribunal', type: 'king', x: 0, y: 7 },
    { side: 'tribunal', type: 'knight', x: 3, y: 5, trait: 'keen' },
    { side: 'tribunal', type: 'rook', x: 5, y: 4, trait: 'guardian' },
    { side: 'seaborn', type: 'king', x: 4, y: 0 },
  ]);
  pv = buildMovePreview(s, legalMoves(s).filter((m) => m.toX === 4 && m.toY === 3));
  assert.ok(pv && pv.traps[0]?.outcome === 'negated' && pv.traps[0].reason.includes('守護'));
  assert.ok(pvChips(pv).includes('免疫抵消'));
  // Tribunal pawn formation with an adjacent ally.
  s = mk([
    { side: 'tribunal', type: 'king', x: 0, y: 7 },
    { side: 'tribunal', type: 'pawn', x: 4, y: 4, trait: 'keen' },
    { side: 'tribunal', type: 'rook', x: 5, y: 4, trait: 'swift' },
    { side: 'seaborn', type: 'king', x: 4, y: 0 },
  ]);
  pv = buildMovePreview(s, legalMoves(s).filter((m) => m.toX === 4 && m.toY === 3));
  assert.ok(pv && pv.traps[0]?.outcome === 'negated' && pv.traps[0].reason.includes('結陣'));
});

test('preview (c): skill push / swap / pull show ghost final landings', () => {
  // Irene pushes an adjacent enemy into light terrain -> enemy trapped there.
  let s = createGame('hard', { setup: { pieces: [
    { side: 'tribunal', type: 'king', x: 0, y: 7 },
    { side: 'tribunal', type: 'queen', x: 4, y: 4, trait: 'swift' },
    { side: 'tribunal', type: 'pawn', x: 3, y: 4, trait: 'keen' },
    { side: 'seaborn', type: 'pawn', x: 4, y: 3, trait: 'keen' },
    { side: 'seaborn', type: 'king', x: 7, y: 0 },
  ], terrainCells: [{ x: 4, y: 2, terrain: 'light' }], resources: { tribunal: 3 } } });
  s = applyMove(s, { kind: 'move', pieceId: s.pieces[2].id, toX: 3, toY: 3 });
  const push = legalSkills(s).find((a) => a.label.includes('擊退'));
  assert.ok(push);
  const snapshot = JSON.stringify(s);
  let pv = buildSkillPreview(s, push);
  assert.ok(pv);
  assert.ok(pv.ghosts.some((g) => g.kind === 'push' && g.toX === 4 && g.toY === 2));
  assert.ok(pv.traps.some((t) => t.outcome === 'trapped' && t.side === 'seaborn'));
  assert.ok(pvChips(pv).includes('成本 燈火 2'));
  assert.ok(pvChips(pv).includes('冷卻 2 回合')); // swift trait: 3-1
  assert.equal(JSON.stringify(s), snapshot, 'skill preview must not mutate real state');
  // Swap with an adjacent ally: two ghosts exchange squares.
  const swap = legalSkills(s).find((a) => a.label.includes('交換'));
  assert.ok(swap);
  pv = buildSkillPreview(s, swap);
  assert.ok(pv && pv.ghosts.filter((g) => g.kind === 'swap').length === 2);
  // Seaborn bishop pull: tribunal piece dragged one square toward the sea.
  let s2 = createGame('hard', { setup: { pieces: [
    { side: 'tribunal', type: 'king', x: 0, y: 7 },
    { side: 'tribunal', type: 'rook', x: 5, y: 5, trait: 'keen' },
    { side: 'seaborn', type: 'bishop', x: 3, y: 3, trait: 'swift' },
    { side: 'seaborn', type: 'pawn', x: 0, y: 1, trait: 'keen' },
    { side: 'seaborn', type: 'king', x: 7, y: 0 },
  ], turn: 'seaborn', resources: { seaborn: 3 } } });
  s2 = applyMove(s2, { kind: 'move', pieceId: s2.pieces[3].id, toX: 0, toY: 2 });
  const pull = legalSkills(s2).find((a) => a.label.includes('牽引'));
  assert.ok(pull);
  pv = buildSkillPreview(s2, pull);
  assert.ok(pv && pv.ghosts.some((g) => g.kind === 'push' && g.toX === 5 && g.toY === 4));
  assert.ok(pv.traps.some((t) => t.outcome === 'trapped' && t.side === 'tribunal'));
});

test('preview (d): recapture threat names victim, attacker and shield-break', () => {
  const s = createGame('hard', { setup: { pieces: [
    { side: 'tribunal', type: 'king', x: 0, y: 7 },
    { side: 'tribunal', type: 'pawn', x: 4, y: 4, trait: 'keen' },
    { side: 'seaborn', type: 'knight', x: 2, y: 2, trait: 'swift' },
    { side: 'seaborn', type: 'king', x: 7, y: 0 },
  ] } });
  const pv = buildMovePreview(s, legalMoves(s).filter((m) => m.toX === 4 && m.toY === 3));
  assert.ok(pv);
  assert.ok(pv.threats.some((t) => t.victimName === '守夜人' && t.attackerName === '獵手'));
  assert.ok(pvChips(pv).includes('反吃威脅：守夜人 e5 ← 獵手 c6'));
  // Safe square: explicit no-threat chip (zero guess, not silence).
  const sSafe = createGame('hard', { setup: { pieces: [
    { side: 'tribunal', type: 'king', x: 0, y: 7 },
    { side: 'tribunal', type: 'pawn', x: 4, y: 6, trait: 'keen', hasMoved: false },
    { side: 'seaborn', type: 'king', x: 7, y: 0 },
  ] } });
  const safe = buildMovePreview(sSafe, legalMoves(sSafe).filter((m) => m.toX === 4 && m.toY === 4));
  assert.ok(safe && safe.threats.length === 0 && pvChips(safe).includes('無反吃威脅'));
  assert.ok(pvChips(safe).includes('落點安全'));
  // Shielded core threat is a shield break, and trapped attackers are excluded.
  const s2 = createGame('hard', { setup: { pieces: [
    { side: 'tribunal', type: 'king', x: 4, y: 4 },
    { side: 'seaborn', type: 'rook', x: 4, y: 1, trait: 'swift' },
    { side: 'seaborn', type: 'king', x: 7, y: 0 },
  ] } });
  const threats = previewThreatsAfter(s2, 'tribunal');
  assert.ok(threats.some((t) => t.shieldBreak && t.victimName === '大審判官'));
});

test('preview: card trial shows cost, terrain shift and final state without mutating', () => {
  let s = createGame('hard', { cards: true, seed: 7, setup: { pieces: [
    { side: 'tribunal', type: 'king', x: 4, y: 7 },
    { side: 'tribunal', type: 'pawn', x: 4, y: 6, trait: 'keen' },
    { side: 'seaborn', type: 'king', x: 4, y: 0 },
  ], resources: { tribunal: 4 } } });
  s = applyMove(s, { kind: 'move', pieceId: s.pieces[1].id, toX: 4, toY: 5 });
  const cards = legalCards(s);
  assert.ok(cards.length > 0);
  const snapshot = JSON.stringify(s);
  const pv = buildCardPreview(s, cards[0]);
  assert.ok(pv && pvChips(pv).includes('成本 燈火 2'));
  assert.equal(JSON.stringify(s), snapshot);
  // Stale/illegal previews degrade to null, never throw.
  assert.equal(buildMovePreview(s, []), null);
});

// ---- stage E: AI depth/personality/time, growth-loop pure helpers ----
test('stage E AI profiles: depth gradient, personality, hard time caps', () => {
  const depths = (['beginner', 'normal', 'hard', 'challenge'] as const)
    .map((d) => aiProfileFor(d, 'seaborn'));
  assert.deepEqual(depths.map((p) => p.depth), [1, 3, 3, 4]);
  assert.ok(depths[1].width < depths[2].width, 'normal narrower than hard at same depth');
  assert.ok(depths[0].personality.aggression < depths[3].personality.aggression);
  assert.ok(depths[0].quiescence >= 1 && depths[3].quiescence > depths[0].quiescence);
  for (const p of depths) {
    assert.ok(p.timeLimitMs <= 150, 'hard cap explicit and <=150ms');
    assert.ok(p.maxNodes > 0, 'deterministic node budget set');
    // Soft mistakes are bounded-window only; hard/challenge never blunder.
    if (p.blunder > 0) assert.ok(p.mistakeWindow > 0 && p.mistakeWindow <= 60);
  }
  assert.equal(depths[2].blunder, 0);
  assert.equal(depths[3].blunder, 0);
  assert.equal(aiProfileFor('hard', 'tribunal').depth, 3);
});

test('stage E AI tactics: mate, shield break, free queen, poisoned pawn', () => {
  const mate = createGame('hard', { setup: { pieces: [
    { side: 'tribunal', type: 'king', x: 4, y: 7 },
    { side: 'tribunal', type: 'queen', x: 3, y: 1 },
    { side: 'seaborn', type: 'king', x: 4, y: 0, shield: false },
  ] } });
  const mateTurn = aiTakeTurn(mate, 1, 1, aiProfileFor('hard', 'tribunal'));
  assert.equal(mateTurn.state.winner, 'tribunal');
  const shield = createGame('hard', { setup: { pieces: [
    { side: 'tribunal', type: 'king', x: 0, y: 7 },
    { side: 'tribunal', type: 'rook', x: 4, y: 3 },
    { side: 'seaborn', type: 'king', x: 4, y: 0, shield: true },
  ] } });
  const shieldTurn = aiTakeTurn(shield, 1, 1, aiProfileFor('hard', 'tribunal'));
  assert.equal(shieldTurn.state.pieces.find((q) => q.side === 'seaborn')?.shield, false);
  // Beginner soft mistakes never decline a free queen (window-bounded).
  for (let seed = 1; seed <= 12; seed++) {
    const free = createGame('beginner', { setup: { pieces: [
      { side: 'tribunal', type: 'king', x: 4, y: 7 },
      { side: 'tribunal', type: 'queen', x: 4, y: 4 },
      { side: 'seaborn', type: 'king', x: 4, y: 0 },
      { side: 'seaborn', type: 'rook', x: 4, y: 2 },
    ], turn: 'seaborn' } });
    const turn = aiTakeTurn(free, seed, 1, aiProfileFor('beginner', 'seaborn'));
    assert.equal(
      turn.state.pieces.find((q) => q.side === 'tribunal' && q.type === 'queen')?.alive,
      false, 'seed ' + seed + ' must take the free queen');
  }
  // Quiescence: rook must not take a pawn defended by the queen.
  const poisoned = createGame('beginner', { setup: { pieces: [
    { side: 'tribunal', type: 'king', x: 0, y: 7 },
    { side: 'tribunal', type: 'queen', x: 3, y: 5 },
    { side: 'tribunal', type: 'pawn', x: 4, y: 4, trait: 'keen' },
    { side: 'seaborn', type: 'king', x: 7, y: 0 },
    { side: 'seaborn', type: 'rook', x: 4, y: 2 },
  ], turn: 'seaborn' } });
  const poisonTurn = aiTakeTurn(poisoned, 3, 1, aiProfileFor('beginner', 'seaborn'));
  assert.notEqual(poisonTurn.move?.captureId,
    poisoned.pieces.find((q) => q.type === 'pawn')?.id);
});

test('stage E AI evaluate antisymmetry, core pressure, time budget', () => {
  const s = createGame('hard');
  assert.equal(evaluate(s, 'tribunal'), -evaluate(s, 'seaborn'));
  const near = createGame('hard', { setup: { pieces: [
    { side: 'tribunal', type: 'king', x: 0, y: 7 },
    { side: 'tribunal', type: 'queen', x: 4, y: 2 },
    { side: 'seaborn', type: 'king', x: 4, y: 0 },
  ] } });
  const far = createGame('hard', { setup: { pieces: [
    { side: 'tribunal', type: 'king', x: 0, y: 7 },
    { side: 'tribunal', type: 'queen', x: 0, y: 2 },
    { side: 'seaborn', type: 'king', x: 4, y: 0 },
  ] } });
  assert.ok(evaluate(near, 'tribunal') > evaluate(far, 'tribunal'));
  for (const d of ['hard', 'challenge'] as const) {
    const profile = aiProfileFor(d, 'seaborn');
    const turn = aiTakeTurn({ ...createGame(d), turn: 'seaborn' }, 5, profile.aggression, profile);
    assert.ok(turn.depthReached >= 2, d + ' completes depth>=2, got ' + turn.depthReached);
    assert.ok(turn.elapsedMs <= profile.timeLimitMs + 120,
      d + ' elapsed ' + turn.elapsedMs + 'ms vs cap ' + profile.timeLimitMs);
    assert.ok(turn.nodes <= profile.maxNodes + 1500, d + ' nodes ' + turn.nodes);
  }
});

test('stage E growth helpers: local reward mirror and line packs', () => {
  assert.deepEqual(localFinishReward('normal', 'win', false), { coins: 30, shards: 2 });
  assert.deepEqual(localFinishReward('challenge', 'win', false), { coins: 60, shards: 4 });
  assert.deepEqual(localFinishReward('hard', 'loss', false), { coins: 5, shards: 0 });
  assert.deepEqual(localFinishReward('beginner', 'win', true), { coins: 40, shards: 2 });
  for (const item of SHOP_ITEMS.filter((i) => i.kind === 'linePack')) {
    assert.ok(LINE_PACKS[item.id], 'line pack lines exist: ' + item.id);
    assert.ok(pickLine('start', 1, item.id).length > 0);
  }
  assert.notEqual(pickLine('win', 1, 'lines-stern'), pickLine('win', 1, 'lines-calm'));
  assert.equal(pickLine('win', 1, 'unknown-pack'), pickLine('win', 1, 'lines-default'));
});

// ---- phase 6: named personalities, campaign styles, trap-territory eval ----
test('phase 6 personalities: presets distinct, override keeps budgets', () => {
  const names = Object.keys(AI_PERSONALITIES) as (keyof typeof AI_PERSONALITIES)[];
  assert.deepEqual(names.sort(), ['balanced', 'hunter', 'skill', 'territory']);
  // Pairwise distinct weight vectors; each named style leads its own axis.
  const vectors = names.map((n) => JSON.stringify(AI_PERSONALITIES[n]));
  assert.equal(new Set(vectors).size, names.length);
  assert.ok(AI_PERSONALITIES.territory.territory > AI_PERSONALITIES.balanced.territory);
  assert.ok(AI_PERSONALITIES.hunter.aggression > AI_PERSONALITIES.balanced.aggression);
  assert.ok(AI_PERSONALITIES.skill.skill > AI_PERSONALITIES.balanced.skill);
  for (const name of names) {
    const base = aiProfileFor('hard', 'seaborn');
    const styled = aiProfileFor('hard', 'seaborn', name);
    assert.deepEqual(styled.personality, AI_PERSONALITIES[name], name);
    assert.equal(styled.aggression, AI_PERSONALITIES[name].aggression, name);
    // Budgets are difficulty-owned: style never widens time/node caps.
    assert.equal(styled.depth, base.depth);
    assert.equal(styled.width, base.width);
    assert.equal(styled.maxNodes, base.maxNodes);
    assert.equal(styled.timeLimitMs, base.timeLimitMs);
    assert.equal(styled.quiescence, base.quiescence);
  }
  // Raw weight-object override also works; no-arg call is unchanged.
  const custom = aiProfileFor('normal', 'seaborn', { aggression: 2, territory: 0.5, skill: 0.5 });
  assert.equal(custom.personality.aggression, 2);
  assert.equal(custom.aggression, 2);
  assert.deepEqual(aiProfileFor('hard', 'seaborn').personality,
    { aggression: 1.05, territory: 0.95, skill: 1 });
});

test('phase 6 campaign: 8 stages carry legal styles with a gradient', () => {
  assert.equal(CAMPAIGN.length, 8);
  for (const stage of CAMPAIGN) {
    assert.ok(stage.aiStyle in AI_PERSONALITIES, stage.id + ' style ' + stage.aiStyle);
    assert.ok(stage.brief.includes(AI_STYLE_LABELS[stage.aiStyle]),
      stage.id + ' brief names its style');
  }
  assert.equal(CAMPAIGN[0].aiStyle, 'balanced', 'c1 opens balanced');
  assert.equal(CAMPAIGN[7].aiStyle, 'hunter', 'c8 closes hunter');
  assert.ok(new Set(CAMPAIGN.map((stage) => stage.aiStyle)).size >= 4,
    'all four styles appear across the campaign');
});

test('phase 6 AI determinism: same state+seed, no Math.random, time cap', () => {
  const source = readFileSync(new URL('../src/ai.ts', import.meta.url), 'utf8');
  assert.ok(!source.includes('Math.random'), 'ai.ts must stay deterministic');
  const pick = (turn: ReturnType<typeof aiTakeTurn>) => ({
    move: turn.move && [turn.move.pieceId, turn.move.toX, turn.move.toY, turn.move.promoteTo],
    skill: turn.skill && [turn.skill.pieceId, turn.skill.targetPieceId, turn.skill.targetX, turn.skill.targetY],
    card: turn.card && [turn.card.cardId, turn.card.targetPieceId],
  });
  for (const difficulty of ['hard', 'challenge'] as const) {
    const state = { ...createGame(difficulty), turn: 'seaborn' as const };
    const profile = aiProfileFor(difficulty, 'seaborn', 'hunter');
    const first = aiTakeTurn(state, 4242, profile.aggression, profile);
    const second = aiTakeTurn(state, 4242, profile.aggression,
      aiProfileFor(difficulty, 'seaborn', 'hunter'));
    assert.deepEqual(pick(second), pick(first), difficulty + ' deterministic');
    // Loose bound on purpose: the hard cap is profile.timeLimitMs (<=110ms)
    // plus root outcome generation; 500ms only guards runaway search.
    assert.ok(first.elapsedMs < 500, difficulty + ' elapsed ' + first.elapsedMs + 'ms');
    assert.ok(second.elapsedMs < 500, difficulty + ' elapsed ' + second.elapsedMs + 'ms');
  }
});

test('phase 6 evaluate: trapped on enemy territory costs extra, antisymmetric', () => {
  const setup = (trapped: boolean) => createGame('hard', { setup: { pieces: [
    { side: 'tribunal', type: 'king', x: 0, y: 7 },
    { side: 'tribunal', type: 'queen', x: 4, y: 3, trapped },
    { side: 'seaborn', type: 'king', x: 4, y: 0 },
  ], terrainCells: [{ x: 4, y: 3, terrain: 'sea' }] } });
  const free = setup(false);
  const caught = setup(true);
  // Same square, same terrain: the only difference is the trap itself.
  const balancedGap = evaluate(free, 'tribunal') - evaluate(caught, 'tribunal');
  const territoryGap = evaluate(free, 'tribunal', AI_PERSONALITIES.territory)
    - evaluate(caught, 'tribunal', AI_PERSONALITIES.territory);
  assert.ok(balancedGap > 1050 * 0.35, 'trap penalty beyond the base term: ' + balancedGap);
  assert.ok(territoryGap > balancedGap, 'territory personality prices the cover higher');
  for (const weights of [AI_PERSONALITIES.territory, AI_PERSONALITIES.hunter]) {
    const sum = evaluate(caught, 'tribunal', weights) + evaluate(caught, 'seaborn', weights);
    assert.ok(Math.abs(sum) < 1e-6, 'antisymmetric under personality weights: ' + sum);
  }
});

// ---------- Phase 7: board codes + key moments ----------
import { decodeBoard, encodeBoard } from '../src/board-code.ts';
import { analyzeKeyMoments, stateBeforeEvent } from '../src/key-moments.ts';

test('phase7 board code round-trips pieces terrain resources round goal', () => {
  const s = createGame('hard', { setup: {
    pieces: [
      { side: 'tribunal', type: 'king', x: 4, y: 7, shield: true },
      { side: 'tribunal', type: 'queen', x: 3, y: 5, trait: 'swift', cooldown: 2, marked: true },
      { side: 'seaborn', type: 'king', x: 4, y: 0, shield: false },
      { side: 'seaborn', type: 'knight', x: 2, y: 2, trait: 'keen' },
    ],
    terrainCells: [{ x: 3, y: 4, terrain: 'sea' }, { x: 5, y: 4, terrain: 'light' }],
    resources: { tribunal: 4, seaborn: 1 }, round: 9, turn: 'seaborn',
  } });
  const code = encodeBoard(s, 4);
  assert.match(code, /^CF1\.[0-9a-z.]+\.[0-9a-z]{6}$/);
  const decoded = decodeBoard(code);
  assert.ok(decoded);
  assert.equal(decoded.goalRounds, 4);
  assert.equal(decoded.state.round, 9);
  assert.equal(decoded.state.turn, 'seaborn');
  assert.deepEqual(decoded.state.resources, { tribunal: 4, seaborn: 1 });
  assert.equal(decoded.state.terrain[4][3], 'sea');
  assert.equal(decoded.state.terrain[4][5], 'light');
  const queen = decoded.state.pieces.find((p) => p.type === 'queen');
  assert.equal(queen?.x, 3); assert.equal(queen?.trait, 'swift');
  assert.equal(queen?.cooldown, 2); assert.equal(queen?.marked, true);
  assert.equal(encodeBoard(decoded.state, 4), code, 'deterministic re-encode');
});

test('phase7 board decoder rejects hostile and damaged codes without throwing', () => {
  const good = encodeBoard(createGame('normal'));
  const bad: unknown[] = [
    '', null, undefined, 42, {}, 'CF1.', 'hello',
    good.slice(0, -1) + (good.endsWith('0') ? '1' : '0'), // checksum damage
    good.replace('CF1', 'CF2'),
    'CF1.' + 'a'.repeat(700) + '.aaaaaa', // overlong
    'CF1.' + '<script>alert(1)</script>' + '.aaaaaa',
    good + 'extra',
  ];
  for (const code of bad) assert.equal(decodeBoard(code), null, String(code).slice(0, 40));
});

test('phase7 key moments find swings and rebuild pre-event state', () => {
  const initial = createGame('hard', { setup: { pieces: [
    { side: 'tribunal', type: 'king', x: 4, y: 7 },
    { side: 'tribunal', type: 'queen', x: 3, y: 3 },
    { side: 'tribunal', type: 'pawn', x: 0, y: 6 },
    { side: 'seaborn', type: 'king', x: 4, y: 0, shield: false },
    { side: 'seaborn', type: 'rook', x: 3, y: 0 },
  ], resources: { tribunal: 3, seaborn: 2 } } });
  const queen = initial.pieces.find((p) => p.type === 'queen')!;
  const events = [
    { kind: 'move', pieceId: queen.id, toX: 3, toY: 0 } as const, // captures rook: big swing
    { kind: 'endTurn' } as const,
  ];
  const moments = analyzeKeyMoments(initial, [...events], 'tribunal');
  assert.ok(moments.length >= 1);
  assert.equal(moments[0].kind, 'best');
  assert.ok(moments[0].delta > 0);
  const before = stateBeforeEvent(initial, [...events], moments[0].eventIndex);
  assert.ok(before.pieces.some((p) => p.alive && p.type === 'rook'), 'retry starts before capture');
  assert.deepEqual(analyzeKeyMoments(initial, [], 'tribunal'), []);
});

// ---------- Phase 8: roguelite 無盡燈塔 (isolated extension) ----------
import {
  applyRelic, applyRogueliteStep, buildFloorGame, clearFloor, deserializeRun,
  endRun, isEliteFloor, newRun, offerRelics, runSchool, serializeRun,
} from '../src/roguelite.ts';

test('phase8 floor progression, elite floors and relic draft are deterministic', () => {
  let run = newRun(12345);
  assert.equal(run.floor, 1);
  const offer1 = offerRelics(run).map((r) => r.id);
  assert.equal(offer1.length, 3);
  assert.deepEqual(offerRelics(run).map((r) => r.id), offer1, 'same seed same offer');
  run = applyRelic(run, offer1[0]);
  run = clearFloor(run);
  assert.equal(run.floor, 2); assert.equal(run.bestFloor, 1);
  assert.ok(isEliteFloor(3) && isEliteFloor(6) && !isEliteFloor(4));
  const ended = endRun(run);
  assert.equal(ended.active, false); assert.equal(ended.bestFloor, 1);
});

test('phase8 relics transform floor setup without touching standard games', () => {
  let run = newRun(999);
  run = applyRelic(run, 'start-lantern');
  run = applyRelic(run, 'trait-queen-swift');
  run = applyRelic(run, 'light-push');
  run = applyRelic(run, 'cooldown-down');
  run = applyRelic(run, 'card-reset');
  const floor = buildFloorGame(run);
  assert.ok(floor.resources.tribunal >= 4, 'start lantern +1');
  assert.equal(floor.pieces.find((p) => p.side === 'tribunal' && p.type === 'queen')?.trait, 'swift');
  assert.equal(floor.terrain[5][3], 'light', 'light territory pushed');
  assert.equal(floor.cardsEnabled, true);
  // Cooldown clamp + guaranteed card via extension step.
  const s2 = { ...floor, phase: 'skill' as const, hand: ['lantern-oil', 'mark-order', 'ebb-order'] };
  s2.pieces = floor.pieces.map((p) => p.side === 'tribunal' && p.type === 'queen' ? { ...p, cooldown: 4 } : p);
  const stepped = applyRogueliteStep(run, s2);
  assert.equal(stepped.pieces.find((p) => p.side === 'tribunal' && p.type === 'queen')?.cooldown, 3);
  assert.equal(stepped.hand[0], 'cooldown-reset');
  // Standard game regression: untouched by roguelite.
  const standard = createGame('normal');
  assert.equal(standard.resources.tribunal, 3);
  assert.equal(standard.cardsEnabled, false);
  assert.equal(standard.terrain[5][3], 'normal');
});

test('phase8 run serialization rebuilds and rejects garbage', () => {
  let run = newRun(777, 5);
  run = applyRelic(clearFloor(run), 'light-push');
  const rebuilt = deserializeRun(serializeRun(run));
  assert.deepEqual(rebuilt, run);
  assert.equal(runSchool(run), '燈光鋪地流');
  for (const bad of ['', 'x', '{}', '{"seed":"a"}', null, 42]) {
    assert.equal(deserializeRun(bad), null);
  }
  const filtered = deserializeRun(JSON.stringify(
    { seed: 1, floor: 2, bestFloor: 1, relics: ['light-push', 'evil-relic'], active: true }));
  assert.deepEqual(filtered?.relics, ['light-push']);
});
