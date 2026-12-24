// Backend integration tests: real HTTP + real WebSocket against createApp().
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../src/server.ts';
import { legalMoves } from '../src/engine.ts';
import type { GameState } from '../src/engine.ts';

interface Ctx { base: string; app: ReturnType<typeof createApp>; }
async function startApp(options: Parameters<typeof createApp>[0] = {}): Promise<Ctx> {
  const app = createApp({ dbPath: ':memory:', ...options });
  const port = await app.listen(0);
  return { base: 'http://127.0.0.1:' + port, app };
}
async function api(ctx: Ctx, method: string, path: string, token?: string, body?: unknown) {
  const res = await fetch(ctx.base + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json().catch(() => ({})) as Record<string, any>;
  return { status: res.status, json };
}
async function guest(ctx: Ctx): Promise<string> {
  const r = await api(ctx, 'POST', '/api/guest', undefined, {});
  assert.equal(r.status, 201);
  return r.json.token as string;
}
function firstMove(state: GameState) {
  const m = legalMoves(state)[0];
  return { kind: 'move', pieceId: m.pieceId, toX: m.toX, toY: m.toY, ...(m.promoteTo ? { promoteTo: m.promoteTo } : {}) };
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class WsClient {
  ws: WebSocket;
  messages: Record<string, any>[] = [];
  waiters: { pred: (m: Record<string, any>) => boolean; resolve: (m: Record<string, any>) => void }[] = [];
  constructor(base: string, token: string) {
    this.ws = new WebSocket(base.replace('http', 'ws') + '/ws?token=' + token);
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data)) as Record<string, any>;
      this.messages.push(msg);
      this.waiters = this.waiters.filter((w) => {
        if (w.pred(msg)) { w.resolve(msg); return false; }
        return true;
      });
    });
  }
  async open(): Promise<void> {
    if (this.ws.readyState === WebSocket.OPEN) return;
    await new Promise<void>((resolve, reject) => {
      this.ws.addEventListener('open', () => resolve());
      this.ws.addEventListener('error', () => reject(new Error('ws error')));
    });
  }
  send(msg: unknown): void { this.ws.send(JSON.stringify(msg)); }
  waitFor(pred: (m: Record<string, any>) => boolean, timeoutMs = 3000): Promise<Record<string, any>> {
    const existing = this.messages.find(pred);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('ws waitFor timeout')), timeoutMs);
      this.waiters.push({ pred, resolve: (m) => { clearTimeout(timer); resolve(m); } });
    });
  }
  close(): void { this.ws.close(); }
}

async function startOnlineGame(ctx: Ctx) {
  const hostToken = await guest(ctx);
  const guestToken = await guest(ctx);
  const room = await api(ctx, 'POST', '/api/rooms', hostToken, {});
  const code = room.json.room.code as string;
  await api(ctx, 'POST', '/api/rooms/' + code + '/join', guestToken, {});
  await api(ctx, 'POST', '/api/rooms/' + code + '/ready', hostToken, {});
  const ready = await api(ctx, 'POST', '/api/rooms/' + code + '/ready', guestToken, {});
  assert.equal(ready.json.room.status, 'playing');
  return { hostToken, guestToken, code, game: ready.json.game };
}

test('guest session, solo cloud save, AI answers on server, seq enforced', async () => {
  const ctx = await startApp();
  try {
    const token = await guest(ctx);
    const me = await api(ctx, 'GET', '/api/me', token);
    assert.equal(me.json.user.isGuest, true);
    const created = await api(ctx, 'POST', '/api/games', token, { difficulty: 'normal' });
    assert.equal(created.status, 201);
    const game = created.json.game;
    assert.equal(game.seq, 0);
    // Wrong seq rejected, state unchanged.
    const bad = await api(ctx, 'POST', '/api/games/' + game.id + '/events', token,
      { seq: 5, event: firstMove(game.state) });
    assert.equal(bad.status, 409);
    assert.equal(bad.json.error, 'seq_mismatch');
    // Illegal move rejected by engine validation.
    const illegal = await api(ctx, 'POST', '/api/games/' + game.id + '/events', token,
      { seq: 0, event: { kind: 'move', pieceId: 'tribunal-pawn-1', toX: 0, toY: 0 } });
    assert.equal(illegal.status, 422);
    const after = await api(ctx, 'GET', '/api/games/' + game.id, token);
    assert.equal(after.json.game.seq, 0);
    // Legal move + end turn -> AI events appended by server.
    const moved = await api(ctx, 'POST', '/api/games/' + game.id + '/events', token,
      { seq: 0, event: firstMove(game.state) });
    assert.equal(moved.status, 200);
    assert.equal(moved.json.game.state.phase, 'skill');
    const ended = await api(ctx, 'POST', '/api/games/' + game.id + '/events', token,
      { seq: 1, event: { kind: 'endTurn' } });
    assert.equal(ended.json.game.state.turn, 'tribunal');
    assert.ok(ended.json.game.seq >= 3, 'AI events appended, seq=' + ended.json.game.seq);
    // Duplicate resend of an old step is rejected (no fork).
    const dup = await api(ctx, 'POST', '/api/games/' + game.id + '/events', token,
      { seq: 1, event: { kind: 'endTurn' } });
    assert.equal(dup.status, 409);
    // Save list + delete slot.
    const list = await api(ctx, 'GET', '/api/games', token);
    assert.equal(list.json.games.length, 1);
    const del = await api(ctx, 'DELETE', '/api/games/' + game.id, token);
    assert.equal(del.status, 200);
    assert.equal((await api(ctx, 'GET', '/api/games', token)).json.games.length, 0);
  } finally { await ctx.app.close(); }
});

test('permission isolation: other users cannot read or play your save', async () => {
  const ctx = await startApp();
  try {
    const a = await guest(ctx);
    const b = await guest(ctx);
    const game = (await api(ctx, 'POST', '/api/games', a, {})).json.game;
    assert.equal((await api(ctx, 'GET', '/api/games/' + game.id, b)).status, 404);
    assert.equal((await api(ctx, 'GET', '/api/games/' + game.id + '/replay', b)).status, 404);
    assert.equal((await api(ctx, 'POST', '/api/games/' + game.id + '/events', b,
      { seq: 0, event: firstMove(game.state) })).status, 404);
    assert.equal((await api(ctx, 'GET', '/api/games', b)).json.games.length, 0);
    assert.equal((await api(ctx, 'GET', '/api/me')).status, 401);
    assert.equal((await api(ctx, 'GET', '/api/me', 'bogus-token')).status, 401);
  } finally { await ctx.app.close(); }
});

test('resign writes record; replay rebuilds from events', async () => {
  const ctx = await startApp();
  try {
    const token = await guest(ctx);
    const game = (await api(ctx, 'POST', '/api/games', token, { difficulty: 'beginner' })).json.game;
    await api(ctx, 'POST', '/api/games/' + game.id + '/events', token, { seq: 0, event: firstMove(game.state) });
    const resigned = await api(ctx, 'POST', '/api/games/' + game.id + '/resign', token, {});
    assert.equal(resigned.json.game.status, 'finished');
    assert.equal(resigned.json.game.winnerSide, 'seaborn');
    assert.equal(resigned.json.game.endReason, 'resign');
    const records = await api(ctx, 'GET', '/api/records', token);
    assert.equal(records.json.summary.total, 1);
    assert.equal(records.json.summary.losses, 1);
    const replayRes = await api(ctx, 'GET', '/api/games/' + game.id + '/replay', token);
    assert.equal(replayRes.json.events.length, 1);
    assert.equal(replayRes.json.finalState.log.length, 1);
    // Finished game rejects further events.
    const late = await api(ctx, 'POST', '/api/games/' + game.id + '/events', token,
      { seq: 1, event: { kind: 'endTurn' } });
    assert.equal(late.status, 409);
  } finally { await ctx.app.close(); }
});

test('settings sync round-trip', async () => {
  const ctx = await startApp();
  try {
    const token = await guest(ctx);
    await api(ctx, 'PUT', '/api/settings', token, { settings: { difficulty: 'hard', sound: false } });
    const got = await api(ctx, 'GET', '/api/settings', token);
    assert.deepEqual(got.json.settings, { difficulty: 'hard', sound: false });
  } finally { await ctx.app.close(); }
});

test('online room: join, ready, websocket play, illegal step rejected', async () => {
  const ctx = await startApp();
  const clients: WsClient[] = [];
  try {
    const { hostToken, guestToken, code, game } = await startOnlineGame(ctx);
    assert.equal(game.difficulty, 'hard');
    assert.equal(game.yourSide, 'seaborn'); // ready response is from guest view
    const host = new WsClient(ctx.base, hostToken);
    const guestWs = new WsClient(ctx.base, guestToken);
    clients.push(host, guestWs);
    await host.open(); await guestWs.open();
    host.send({ type: 'joinRoom', code });
    guestWs.send({ type: 'joinRoom', code });
    const hostView = await host.waitFor((m) => m.type === 'room' && m.game);
    assert.equal(hostView.game.yourSide, 'tribunal');
    assert.equal(hostView.room.presence.host, true);
    // Guest tries to move on tribunal turn -> rejected over WS.
    guestWs.send({ type: 'event', gameId: game.id, seq: 0, event: firstMove(game.state) });
    const err = await guestWs.waitFor((m) => m.type === 'error');
    assert.equal(err.code, 'not_your_turn');
    // Host moves; both sides receive the new state.
    host.send({ type: 'event', gameId: game.id, seq: 0, event: firstMove(game.state) });
    const guestState = await guestWs.waitFor((m) => m.type === 'room' && m.game && m.game.seq === 1);
    assert.equal(guestState.game.state.phase, 'skill');
    host.send({ type: 'event', gameId: game.id, seq: 1, event: { kind: 'endTurn' } });
    const turn2 = await guestWs.waitFor((m) => m.type === 'room' && m.game && m.game.seq === 2);
    assert.equal(turn2.game.state.turn, 'seaborn');
    assert.ok(turn2.game.turnDeadlineAt > Date.now(), 'move clock armed');
    // Draw: offer by host, accept by guest.
    await api(ctx, 'POST', '/api/rooms/' + code + '/draw-offer', hostToken, {});
    const selfAccept = await api(ctx, 'POST', '/api/rooms/' + code + '/draw-accept', hostToken, {});
    assert.equal(selfAccept.status, 409);
    const drawn = await api(ctx, 'POST', '/api/rooms/' + code + '/draw-accept', guestToken, {});
    assert.equal(drawn.json.game.status, 'finished');
    assert.equal(drawn.json.game.endReason, 'draw');
    assert.equal((await api(ctx, 'GET', '/api/records', hostToken)).json.summary.draws, 1);
    assert.equal((await api(ctx, 'GET', '/api/records', guestToken)).json.summary.draws, 1);
  } finally {
    clients.forEach((c) => c.close());
    await ctx.app.close();
  }
});

test('room codes: unknown, expired, full', async () => {
  const ctx = await startApp({ roomTtlMs: 30 });
  try {
    const a = await guest(ctx);
    const b = await guest(ctx);
    const c = await guest(ctx);
    assert.equal((await api(ctx, 'POST', '/api/rooms/ZZZZZZZZ/join', a, {})).status, 404);
    const room = await api(ctx, 'POST', '/api/rooms', a, {});
    const code = room.json.room.code;
    assert.equal(code.length, 8);
    await sleep(50);
    assert.equal((await api(ctx, 'POST', '/api/rooms/' + code + '/join', b, {})).status, 410);
    const room2 = await api(ctx, 'POST', '/api/rooms', a, {});
    const code2 = room2.json.room.code;
    assert.equal((await api(ctx, 'POST', '/api/rooms/' + code2 + '/join', b, {})).status, 200);
    assert.equal((await api(ctx, 'POST', '/api/rooms/' + code2 + '/join', c, {})).status, 409);
    // Non-participant cannot view room.
    assert.equal((await api(ctx, 'GET', '/api/rooms/' + code2, c)).status, 403);
  } finally { await ctx.app.close(); }
});

test('move timeout settles the game; disconnect grace then reconnect cancels', async () => {
  const ctx = await startApp({ moveTimeoutMs: 250, disconnectGraceMs: 200 });
  const clients: WsClient[] = [];
  try {
    // Timeout: tribunal never moves.
    const g1 = await startOnlineGame(ctx);
    await sleep(400);
    const view = await api(ctx, 'GET', '/api/games/' + g1.game.id, g1.hostToken);
    assert.equal(view.json.game.status, 'finished');
    assert.equal(view.json.game.endReason, 'timeout');
    assert.equal(view.json.game.winnerSide, 'seaborn');

    // Disconnect + reconnect within grace: game survives.
    const ctx2 = await startApp({ moveTimeoutMs: 60_000, disconnectGraceMs: 250 });
    try {
      const g2 = await startOnlineGame(ctx2);
      const host = new WsClient(ctx2.base, g2.hostToken);
      clients.push(host);
      await host.open();
      host.send({ type: 'joinRoom', code: g2.code });
      await host.waitFor((m) => m.type === 'room');
      host.close();
      await sleep(80);
      const host2 = new WsClient(ctx2.base, g2.hostToken);
      clients.push(host2);
      await host2.open();
      host2.send({ type: 'joinRoom', code: g2.code });
      const rejoined = await host2.waitFor((m) => m.type === 'room' && m.game);
      assert.equal(rejoined.game.status, 'active');
      await sleep(350); // past grace: must NOT have been settled
      const still = await api(ctx2, 'GET', '/api/games/' + g2.game.id, g2.hostToken);
      assert.equal(still.json.game.status, 'active');
      // Disconnect for good: grace expires, opponent wins.
      host2.close();
      await sleep(450);
      const settled = await api(ctx2, 'GET', '/api/games/' + g2.game.id, g2.guestToken);
      assert.equal(settled.json.game.status, 'finished');
      assert.equal(settled.json.game.endReason, 'disconnect');
      assert.equal(settled.json.game.winnerSide, 'seaborn');
    } finally { await ctx2.app.close(); }
  } finally {
    clients.forEach((c) => c.close());
    await ctx.app.close();
  }
});

test('server restart recovers unfinished solo and online games from SQLite', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'chessforark-'));
  const dbPath = join(dir, 'game.db');
  try {
    const ctx = await startApp({ dbPath });
    const token = await guest(ctx);
    const game = (await api(ctx, 'POST', '/api/games', token, { difficulty: 'hard' })).json.game;
    await api(ctx, 'POST', '/api/games/' + game.id + '/events', token, { seq: 0, event: firstMove(game.state) });
    const online = await startOnlineGame(ctx);
    await ctx.app.close();

    const ctx2 = await startApp({ dbPath });
    try {
      const me = await api(ctx2, 'GET', '/api/me', token);
      assert.equal(me.status, 200, 'session survives restart');
      const resumed = await api(ctx2, 'GET', '/api/games/' + game.id, token);
      assert.equal(resumed.json.game.seq, 1);
      assert.equal(resumed.json.game.state.phase, 'skill');
      const ended = await api(ctx2, 'POST', '/api/games/' + game.id + '/events', token,
        { seq: 1, event: { kind: 'endTurn' } });
      assert.equal(ended.json.game.state.turn, 'tribunal', 'AI still answers after restart');
      const onlineView = await api(ctx2, 'GET', '/api/games/' + online.game.id, online.hostToken);
      assert.equal(onlineView.json.game.status, 'active');
    } finally { await ctx2.app.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('google binding: not configured is explicit; mock OAuth binds and keeps data', async () => {
  const plain = await startApp();
  try {
    const token = await guest(plain);
    const status = await api(plain, 'GET', '/api/auth/google/status');
    assert.equal(status.json.configured, false);
    const start = await api(plain, 'POST', '/api/auth/google/start', token, {});
    assert.equal(start.status, 503);
    assert.equal(start.json.error, 'google_not_configured');
  } finally { await plain.app.close(); }

  const mockFetch = (async (url: string) => {
    if (String(url).includes('token')) {
      return new Response(JSON.stringify({ access_token: 'mock-access' }), { status: 200 });
    }
    return new Response(JSON.stringify({ sub: 'google-sub-1', name: 'Doctor', email: 'd@example.com' }), { status: 200 });
  }) as typeof fetch;
  const ctx = await startApp({
    google: { clientId: 'cid', clientSecret: 'secret', redirectUri: 'http://localhost/api/auth/google/callback' },
    fetchImpl: mockFetch,
  });
  try {
    const token = await guest(ctx);
    const game = (await api(ctx, 'POST', '/api/games', token, {})).json.game;
    await api(ctx, 'POST', '/api/games/' + game.id + '/resign', token, {});
    const start = await api(ctx, 'POST', '/api/auth/google/start', token, {});
    assert.equal(start.status, 200);
    const state = new URL(start.json.url).searchParams.get('state');
    assert.ok(state);
    // Wrong state rejected.
    const badCb = await fetch(ctx.base + '/api/auth/google/callback?code=x&state=wrong',
      { headers: { accept: 'application/json' } });
    assert.equal(badCb.status, 400);
    const cb = await fetch(ctx.base + '/api/auth/google/callback?code=mock-code&state=' + state,
      { headers: { accept: 'application/json' } });
    assert.equal(cb.status, 200);
    const cbJson = await cb.json() as Record<string, any>;
    assert.equal(cbJson.user.bound, true);
    assert.equal(cbJson.user.isGuest, false);
    // Saves and records survive binding; same session token still works.
    assert.equal((await api(ctx, 'GET', '/api/games', token)).json.games.length, 1);
    assert.equal((await api(ctx, 'GET', '/api/records', token)).json.summary.total, 1);
    // Second guest binding the same Google account merges into the first.
    const token2 = await guest(ctx);
    const game2 = (await api(ctx, 'POST', '/api/games', token2, {})).json.game;
    const start2 = await api(ctx, 'POST', '/api/auth/google/start', token2, {});
    const state2 = new URL(start2.json.url).searchParams.get('state');
    const cb2 = await fetch(ctx.base + '/api/auth/google/callback?code=mock-code&state=' + state2,
      { headers: { accept: 'application/json' } });
    assert.equal(cb2.status, 200);
    const games = await api(ctx, 'GET', '/api/games', token);
    assert.equal(games.json.games.length, 2, 'merged guest save visible on bound account');
    assert.ok(games.json.games.some((g: any) => g.id === game2.id));
  } finally { await ctx.app.close(); }
});

test('fuzz: malformed events and bodies never corrupt state', async () => {
  const ctx = await startApp();
  try {
    const token = await guest(ctx);
    const game = (await api(ctx, 'POST', '/api/games', token, {})).json.game;
    const junk: unknown[] = [
      null, 42, 'move', [], {}, { kind: 'teleport' },
      { kind: 'move' }, { kind: 'move', pieceId: 1, toX: 0, toY: 0 },
      { kind: 'move', pieceId: 'x', toX: -1, toY: 0 },
      { kind: 'move', pieceId: 'x', toX: 8, toY: 0 },
      { kind: 'move', pieceId: 'x', toX: 1.5, toY: 0 },
      { kind: 'move', pieceId: 'tribunal-pawn-1', toX: 0, toY: 5, promoteTo: 'king' },
      { kind: 'skill', pieceId: 'tribunal-pawn-1' },
      { kind: 'endTurn' }, // must move first
    ];
    for (const event of junk) {
      const r = await api(ctx, 'POST', '/api/games/' + game.id + '/events', token, { seq: 0, event });
      assert.ok(r.status >= 400 && r.status < 500, 'junk rejected: ' + JSON.stringify(event) + ' -> ' + r.status);
    }
    for (const seq of [undefined, null, '0', -1, 0.5, 999]) {
      const r = await api(ctx, 'POST', '/api/games/' + game.id + '/events', token,
        { seq, event: firstMove(game.state) });
      assert.equal(r.status, 409, 'bad seq rejected: ' + String(seq));
    }
    const after = await api(ctx, 'GET', '/api/games/' + game.id, token);
    assert.equal(after.json.game.seq, 0, 'state untouched by fuzz');
    // Bad JSON body.
    const res = await fetch(ctx.base + '/api/games', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
      body: '{not json',
    });
    assert.equal(res.status, 400);
    // Static traversal blocked.
    const trav = await fetch(ctx.base + '/../src/server.ts');
    assert.equal(trav.status, 404);
    const home = await fetch(ctx.base + '/');
    assert.equal(home.status, 200);
    assert.ok((await home.text()).includes('審判庭棋局'));
  } finally { await ctx.app.close(); }
});

test('websocket requires auth; ping/pong and bad messages handled', async () => {
  const ctx = await startApp();
  try {
    const bad = new WebSocket(ctx.base.replace('http', 'ws') + '/ws?token=nope');
    const closed = await new Promise<boolean>((resolve) => {
      bad.addEventListener('open', () => resolve(false));
      bad.addEventListener('error', () => resolve(true));
      setTimeout(() => resolve(bad.readyState !== WebSocket.OPEN), 1000);
    });
    assert.equal(closed, true);
    const token = await guest(ctx);
    const client = new WsClient(ctx.base, token);
    await client.open();
    client.send({ type: 'ping' });
    await client.waitFor((m) => m.type === 'pong');
    client.ws.send('not json');
    const err = await client.waitFor((m) => m.type === 'error');
    assert.equal(err.code, 'bad_json');
    client.close();
  } finally { await ctx.app.close(); }
});
