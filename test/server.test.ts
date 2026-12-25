// Backend integration tests: real HTTP + real WebSocket against createApp().
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConnection } from 'node:net';
import { randomUUID } from 'node:crypto';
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
async function userId(ctx: Ctx, token: string): Promise<string> {
  return (await api(ctx, 'GET', '/api/me', token)).json.user.id as string;
}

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
    assert.equal(hostView.room.players.host.side, 'tribunal');
    assert.equal(hostView.room.players.guest.side, 'seaborn');
    assert.equal(typeof hostView.room.players.host.displayName, 'string');
    assert.equal(typeof hostView.room.players.guest.rating, 'number');
    assert.equal(hostView.room.players.host.id, undefined, 'nameplate must not expose user id');
    assert.equal(hostView.room.spectatorCount, 0);
    assert.equal(hostView.game.players.tribunal.displayName, hostView.room.players.host.displayName);
    assert.equal(hostView.game.players.seaborn.displayName, hostView.room.players.guest.displayName);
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

// ---- regression tests for code-review fixes ----
test('spectate: only playing rooms, finished/expired blocked, stricter rate limit', async () => {
  const ctx = await startApp({ spectateLimitPerMinute: 3 });
  try {
    const host = await guest(ctx);
    const watcher = await guest(ctx);
    const room = await api(ctx, 'POST', '/api/rooms', host, {});
    const waitingCode = room.json.room.code;
    const waiting = await api(ctx, 'GET', '/api/rooms/' + waitingCode + '/spectate', watcher);
    assert.equal(waiting.status, 409);
    assert.equal(waiting.json.error, 'room_not_playing');
    ctx.app.db.prepare('UPDATE rooms SET expires_at = ? WHERE code = ?').run(Date.now() - 1, waitingCode);
    const expired = await api(ctx, 'GET', '/api/rooms/' + waitingCode + '/spectate', watcher);
    assert.equal(expired.status, 410);
    // Ready on an expired waiting room is also blocked (unified check).
    assert.equal((await api(ctx, 'POST', '/api/rooms/' + waitingCode + '/ready', host, {})).status, 410);

    const { hostToken, code, game } = await startOnlineGame(ctx);
    const spec = await api(ctx, 'GET', '/api/rooms/' + code + '/spectate', watcher);
    assert.equal(spec.status, 200);
    assert.equal(spec.json.game.yourSide, null);
    // Rate limit: 3/min for this app (join allows 120/IP) -> 4th spectate 429.
    // (Two spectate calls above already consumed budget for this watcher.)
    await api(ctx, 'GET', '/api/rooms/' + code + '/spectate', watcher);
    const limited = await api(ctx, 'GET', '/api/rooms/' + code + '/spectate', watcher);
    assert.equal(limited.status, 429);
    // After the game finishes, spectating closes.
    await api(ctx, 'POST', '/api/games/' + game.id + '/resign', hostToken, {});
    const freshWatcher = await guest(ctx);
    const afterFinish = await api(ctx, 'GET', '/api/rooms/' + code + '/spectate', freshWatcher);
    assert.equal(afterFinish.status, 409);
    assert.equal(afterFinish.json.error, 'room_finished');
  } finally { await ctx.app.close(); }
});

test('leave room: guest frees slot, host closes waiting room, playing leave resigns', async () => {
  const ctx = await startApp();
  try {
    const host = await guest(ctx);
    const guestToken = await guest(ctx);
    const third = await guest(ctx);
    const code = (await api(ctx, 'POST', '/api/rooms', host, {})).json.room.code;
    await api(ctx, 'POST', '/api/rooms/' + code + '/join', guestToken, {});
    const left = await api(ctx, 'POST', '/api/rooms/' + code + '/leave', guestToken, {});
    assert.equal(left.json.closed, false);
    assert.equal(left.json.room.hasGuest, false);
    assert.equal((await api(ctx, 'POST', '/api/rooms/' + code + '/join', third, {})).status, 200);
    const hostLeft = await api(ctx, 'POST', '/api/rooms/' + code + '/leave', host, {});
    assert.equal(hostLeft.json.closed, true);
    assert.equal((await api(ctx, 'POST', '/api/rooms/' + code + '/join', guestToken, {})).status, 404);

    const online = await startOnlineGame(ctx);
    const resigned = await api(ctx, 'POST', '/api/rooms/' + online.code + '/leave', online.hostToken, {});
    assert.equal(resigned.json.game.status, 'finished');
    assert.equal(resigned.json.game.winnerSide, 'seaborn');
    assert.equal(resigned.json.game.state.phase, 'over');
    assert.equal(resigned.json.game.state.winner, 'seaborn');
    assert.equal(resigned.json.game.state.endReason, 'resign');
  } finally { await ctx.app.close(); }
});

test('finish verdict injected into view state; draw offer expires on move', async () => {
  const ctx = await startApp();
  try {
    // Resign: state shows over/winner/reason, event stream untouched.
    const token = await guest(ctx);
    const game = (await api(ctx, 'POST', '/api/games', token, {})).json.game;
    await api(ctx, 'POST', '/api/games/' + game.id + '/events', token, { seq: 0, event: firstMove(game.state) });
    const resigned = await api(ctx, 'POST', '/api/games/' + game.id + '/resign', token, {});
    assert.equal(resigned.json.game.seq, 1, 'no synthetic event appended');
    assert.equal(resigned.json.game.state.phase, 'over');
    assert.equal(resigned.json.game.state.winner, 'seaborn');
    assert.equal(resigned.json.game.state.endReason, 'resign');
    const replayRes = await api(ctx, 'GET', '/api/games/' + game.id + '/replay', token);
    assert.equal(replayRes.json.events.length, 1);
    assert.equal(replayRes.json.finalState.winner, 'seaborn');

    // Draw offer dies when either side moves instead of answering.
    const online = await startOnlineGame(ctx);
    await api(ctx, 'POST', '/api/rooms/' + online.code + '/draw-offer', online.hostToken, {});
    // Offerer cannot decline own offer; opponent cannot counter-offer.
    assert.equal((await api(ctx, 'POST', '/api/rooms/' + online.code + '/draw-decline', online.hostToken, {})).status, 409);
    assert.equal((await api(ctx, 'POST', '/api/rooms/' + online.code + '/draw-offer', online.guestToken, {})).status, 409);
    const moved = await api(ctx, 'POST', '/api/games/' + online.game.id + '/events', online.hostToken,
      { seq: 0, event: firstMove(online.game.state) });
    assert.equal(moved.json.game.drawOfferBy, null, 'offer expired on move');
    assert.equal((await api(ctx, 'POST', '/api/rooms/' + online.code + '/draw-accept', online.guestToken, {})).status, 409);
    // Fresh offer + accept: draw verdict in state.
    await api(ctx, 'POST', '/api/rooms/' + online.code + '/draw-offer', online.guestToken, {});
    const drawn = await api(ctx, 'POST', '/api/rooms/' + online.code + '/draw-accept', online.hostToken, {});
    assert.equal(drawn.json.game.state.phase, 'over');
    assert.equal(drawn.json.game.state.winner, null);
    assert.equal(drawn.json.game.state.endReason, 'draw');
  } finally { await ctx.app.close(); }
});

test('puzzle round limit has no free extra round; daily date window enforced', async () => {
  const ctx = await startApp();
  try {
    const token = await guest(ctx);
    // p04 breakShield goal in 1 round: move rook without breaking shield,
    // end turn; after the AI turn the round counter passes maxRounds.
    const created = await api(ctx, 'POST', '/api/games', token, { content: 'puzzle:p04' });
    const game = created.json.game;
    const rook = game.state.pieces.find((q: any) => q.side === 'tribunal' && q.type === 'rook');
    const moved = await api(ctx, 'POST', '/api/games/' + game.id + '/events', token, {
      seq: 0, event: { kind: 'move', pieceId: rook.id, toX: 3, toY: 3 },
    });
    assert.equal(moved.json.game.status, 'active');
    const ended = await api(ctx, 'POST', '/api/games/' + game.id + '/events', token, {
      seq: moved.json.game.seq, event: { kind: 'endTurn' },
    });
    assert.equal(ended.json.game.status, 'finished', 'failed after 1 full round, no extra round');
    assert.equal(ended.json.game.winnerSide, 'seaborn');
    assert.equal(ended.json.game.endReason, 'content-failed');
    assert.equal(ended.json.game.state.winner, 'seaborn');
    // Solving p04 properly still completes as content-goal.
    const created2 = await api(ctx, 'POST', '/api/games', token, { content: 'puzzle:p04' });
    const g2 = created2.json.game;
    const rook2 = g2.state.pieces.find((q: any) => q.side === 'tribunal' && q.type === 'rook');
    const solved = await api(ctx, 'POST', '/api/games/' + g2.id + '/events', token, {
      seq: 0, event: { kind: 'move', pieceId: rook2.id, toX: 4, toY: 0 },
    });
    assert.equal(solved.json.game.winnerSide, 'tribunal');
    assert.equal(solved.json.game.endReason, 'content-goal');
    assert.equal(solved.json.game.state.winner, 'tribunal');
    // Daily: today and +/-1 day ok, anything else rejected.
    const today = new Date().toISOString().slice(0, 10);
    const shift = (days: number) => new Date(Date.parse(today) + days * 86400_000).toISOString().slice(0, 10);
    assert.equal((await api(ctx, 'POST', '/api/games', token, { content: 'daily:today' })).status, 201);
    assert.equal((await api(ctx, 'POST', '/api/games', token, { content: 'daily:' + shift(-1) })).status, 201);
    assert.equal((await api(ctx, 'POST', '/api/games', token, { content: 'daily:' + shift(1) })).status, 201);
    const far = await api(ctx, 'POST', '/api/games', token, { content: 'daily:' + shift(5) });
    assert.equal(far.status, 400);
    assert.equal(far.json.error, 'daily_out_of_range');
    assert.equal((await api(ctx, 'POST', '/api/games', token, { content: 'daily:2026-02-30' })).status, 400);
    assert.equal((await api(ctx, 'POST', '/api/games', token, { content: 'daily:garbage' })).status, 400);
  } finally { await ctx.app.close(); }
});

test('matchmaking: rating window widens, in-game cannot queue, GET only current room', async () => {
  const ctx = await startApp();
  try {
    const a = await guest(ctx);
    const b = await guest(ctx);
    const bId = await userId(ctx, b);
    ctx.app.db.prepare('UPDATE users SET rating = 2000 WHERE id = ?').run(bId);
    // A has an old invite room playing? No: waiting room must not leak into GET.
    const invite = await api(ctx, 'POST', '/api/rooms', a, {});
    assert.ok(invite.json.room.code);
    assert.equal((await api(ctx, 'POST', '/api/matchmaking', a, {})).json.waiting, true);
    const pollA = await api(ctx, 'GET', '/api/matchmaking', a);
    assert.equal(pollA.json.waiting, true);
    assert.equal(pollA.json.room, null, 'GET does not return unrelated rooms');
    // Rating gap 800 > initial window 200: B waits instead of matching.
    assert.equal((await api(ctx, 'POST', '/api/matchmaking', b, {})).json.waiting, true);
    // Age A's wait (heartbeat fresh): window widens to cover the gap.
    ctx.app.db.prepare('UPDATE matchmaking SET created_at = ?, last_seen_at = ? WHERE user_id = ?')
      .run(Date.now() - 70_000, Date.now(), await userId(ctx, a));
    const matched = await api(ctx, 'POST', '/api/matchmaking', b, {});
    assert.equal(matched.json.matched, true);
    assert.equal(matched.json.game.yourSide, 'seaborn', 'longer-waiting player hosts');
    const pollB = await api(ctx, 'GET', '/api/matchmaking', b);
    assert.equal(pollB.json.room.code, matched.json.room.code);
    assert.equal(pollB.json.game.id, matched.json.game.id);
    // Already in an online game: cannot queue again (also not fillAi).
    assert.equal((await api(ctx, 'POST', '/api/matchmaking', a, {})).status, 409);
    assert.equal((await api(ctx, 'POST', '/api/matchmaking', b, { fillAi: true })).status, 409);
  } finally { await ctx.app.close(); }
});

test('matchmaking: queue TTL purge and fillAi semantics', async () => {
  const ctx = await startApp({ matchmakingTtlMs: 400 });
  try {
    const a = await guest(ctx);
    const b = await guest(ctx);
    assert.equal((await api(ctx, 'POST', '/api/matchmaking', a, {})).json.waiting, true);
    await sleep(550); // A's heartbeat goes stale
    const bQueue = await api(ctx, 'POST', '/api/matchmaking', b, {});
    assert.equal(bQueue.json.waiting, true, 'stale entry was purged, not matched');
    assert.equal((await api(ctx, 'GET', '/api/matchmaking', a)).json.waiting, false);
    // fillAi: human in window wins over AI; here B is waiting in window.
    await api(ctx, 'GET', '/api/matchmaking', b); // refresh B heartbeat so TTL purge cannot race this assertion
    const c = await guest(ctx);
    await api(ctx, 'GET', '/api/matchmaking', b);
    const cFill = await api(ctx, 'POST', '/api/matchmaking', c, { fillAi: true });
    assert.equal(cFill.json.matched, true);
    assert.equal(cFill.json.aiFill, undefined, 'matched a human instead of AI');
    // Nobody waiting: fillAi starts AI immediately and leaves no queue entry.
    const d = await guest(ctx);
    const dFill = await api(ctx, 'POST', '/api/matchmaking', d, { fillAi: true });
    assert.equal(dFill.json.aiFill, true);
    assert.equal((await api(ctx, 'GET', '/api/matchmaking', d)).json.waiting, false);
    assert.equal((await api(ctx, 'GET', '/api/matchmaking', d)).json.room, null);
  } finally { await ctx.app.close(); }
});

test('google merge: shared-game records conflict and active self-game settle', async () => {
  let sub = 'merge-sub-1';
  const mockFetch = (async (url: string) => {
    if (String(url).includes('token')) {
      return new Response(JSON.stringify({ access_token: 'mock' }), { status: 200 });
    }
    return new Response(JSON.stringify({ sub, name: 'Doctor' }), { status: 200 });
  }) as typeof fetch;
  const ctx = await startApp({
    google: { clientId: 'cid', clientSecret: 'secret', redirectUri: 'http://localhost/cb' },
    fetchImpl: mockFetch,
  });
  const bind = async (token: string) => {
    const start = await api(ctx, 'POST', '/api/auth/google/start', token, {});
    const state = new URL(start.json.url).searchParams.get('state');
    const cb = await fetch(ctx.base + '/api/auth/google/callback?code=x&state=' + state,
      { headers: { accept: 'application/json' } });
    return cb.status;
  };
  try {
    // Finished shared game: both accounts hold a record for the same game.
    const a = await guest(ctx);
    assert.equal(await bind(a), 200);
    const b = await guest(ctx);
    const room = await api(ctx, 'POST', '/api/rooms', a, {});
    const code = room.json.room.code;
    await api(ctx, 'POST', '/api/rooms/' + code + '/join', b, {});
    await api(ctx, 'POST', '/api/rooms/' + code + '/ready', a, {});
    const ready = await api(ctx, 'POST', '/api/rooms/' + code + '/ready', b, {});
    await api(ctx, 'POST', '/api/games/' + ready.json.game.id + '/resign', a, {});
    assert.equal((await api(ctx, 'GET', '/api/records', a)).json.summary.total, 1);
    assert.equal((await api(ctx, 'GET', '/api/records', b)).json.summary.total, 1);
    assert.equal(await bind(b), 200, 'merge survives records UNIQUE conflict');
    assert.equal((await api(ctx, 'GET', '/api/records', a)).json.summary.total, 1,
      'shared game counted once after merge');

    // Active self-game: C (bound, new sub) vs D (guest), D binds into C.
    sub = 'merge-sub-2';
    const c = await guest(ctx);
    assert.equal(await bind(c), 200);
    const d = await guest(ctx);
    const room2 = await api(ctx, 'POST', '/api/rooms', c, {});
    const code2 = room2.json.room.code;
    await api(ctx, 'POST', '/api/rooms/' + code2 + '/join', d, {});
    await api(ctx, 'POST', '/api/rooms/' + code2 + '/ready', c, {});
    const ready2 = await api(ctx, 'POST', '/api/rooms/' + code2 + '/ready', d, {});
    const ratingBefore = (await api(ctx, 'GET', '/api/me', c)).json.user.rating;
    assert.equal(await bind(d), 200);
    const view = await api(ctx, 'GET', '/api/games/' + ready2.json.game.id, c);
    assert.equal(view.json.game.status, 'finished');
    assert.equal(view.json.game.endReason, 'merged-self-game');
    assert.equal(view.json.game.winnerSide, null);
    assert.equal(view.json.game.state.phase, 'over');
    assert.equal((await api(ctx, 'GET', '/api/me', c)).json.user.rating, ratingBefore,
      'self-game does not move Elo');
    assert.equal((await api(ctx, 'GET', '/api/records', c)).json.summary.total, 1);
  } finally { await ctx.app.close(); }
});

test('old rules_version: explicit error, read-only replay, never 500', async () => {
  const ctx = await startApp();
  try {
    const token = await guest(ctx);
    const uid = await userId(ctx, token);
    const id = randomUUID();
    ctx.app.db.prepare(`INSERT INTO games
      (id, mode, difficulty, rules_version, tribunal_user, seaborn_user, seq, created_at, updated_at)
      VALUES (?, 'solo', 'normal', '0.0.1-ancient', ?, NULL, 1, ?, ?)`)
      .run(id, uid, Date.now(), Date.now());
    ctx.app.db.prepare('INSERT INTO moves (game_id, seq, event_json, actor_user, created_at) VALUES (?, 0, ?, ?, ?)')
      .run(id, JSON.stringify({ kind: 'move', pieceId: 'no-such-piece', toX: 0, toY: 0 }), uid, Date.now());
    const view = await api(ctx, 'GET', '/api/games/' + id, token);
    assert.equal(view.status, 200);
    assert.equal(view.json.game.compatible, false);
    assert.equal(view.json.game.readOnly, true);
    assert.equal(view.json.game.state, null, 'unreplayable state is null, not a 500');
    const replayRes = await api(ctx, 'GET', '/api/games/' + id + '/replay', token);
    assert.equal(replayRes.status, 200);
    assert.equal(replayRes.json.events.length, 1, 'event stream preserved for read-only replay');
    assert.equal(replayRes.json.finalState, null);
    const move = await api(ctx, 'POST', '/api/games/' + id + '/events', token,
      { seq: 1, event: { kind: 'endTurn' } });
    assert.equal(move.status, 409);
    assert.equal(move.json.error, 'rules_version_incompatible');
    assert.equal((await api(ctx, 'POST', '/api/games/' + id + '/undo', token, {})).status, 409);
    const list = await api(ctx, 'GET', '/api/games', token);
    assert.equal(list.json.games[0].compatible, false);
    // Resign still closes it.
    const resigned = await api(ctx, 'POST', '/api/games/' + id + '/resign', token, {});
    assert.equal(resigned.json.game.status, 'finished');
    assert.equal(resigned.json.game.winnerSide, 'seaborn');
  } finally { await ctx.app.close(); }
});

test('settings whitelist, displayName cleanup, static path containment', async () => {
  const ctx = await startApp();
  try {
    const named = await api(ctx, 'POST', '/api/guest', undefined,
      { displayName: '  艾\u0000麗\u200b妮   Doctor  ' });
    assert.equal(named.json.user.displayName, '艾 麗 妮 Doctor');
    const token = named.json.token as string;
    assert.equal((await api(ctx, 'PUT', '/api/settings', token,
      { settings: { hints: true, evil: 'x' } })).status, 400);
    assert.equal((await api(ctx, 'PUT', '/api/settings', token,
      { settings: { hints: 'yes' } })).status, 400);
    assert.equal((await api(ctx, 'PUT', '/api/settings', token,
      { settings: { difficulty: 'impossible' } })).status, 400);
    assert.equal((await api(ctx, 'PUT', '/api/settings', token,
      { settings: { volume: 2 } })).status, 400);
    const ok = await api(ctx, 'PUT', '/api/settings', token,
      { settings: { hints: false, difficulty: 'hard', volume: 0.5 } });
    assert.equal(ok.status, 200);
    assert.deepEqual((await api(ctx, 'GET', '/api/settings', token)).json.settings,
      { hints: false, difficulty: 'hard', volume: 0.5 });
    for (const path of ['/%2e%2e/src/server.ts', '/..%2fsrc%2fserver.ts',
      '/%2e%2e%2fpackage.json', '/....//src/server.ts']) {
      const res = await fetch(ctx.base + path);
      assert.equal(res.status, 404, path);
    }
  } finally { await ctx.app.close(); }
});

test('ws: joinRoom clears spectating; switching rooms starts disconnect grace', async () => {
  const ctx = await startApp({ moveTimeoutMs: 60_000, disconnectGraceMs: 250 });
  const clients: WsClient[] = [];
  try {
    const online = await startOnlineGame(ctx);
    const host = new WsClient(ctx.base, online.hostToken);
    const guestWs = new WsClient(ctx.base, online.guestToken);
    clients.push(host, guestWs);
    await host.open(); await guestWs.open();
    // Host first spectates own room, then joins as player: chat must work.
    host.send({ type: 'joinSpectate', code: online.code });
    await host.waitFor((m) => m.type === 'room' && m.spectating === true);
    host.send({ type: 'chat', text: '觀戰不能說話' });
    const denied = await host.waitFor((m) => m.type === 'error' && m.code === 'spectator_readonly');
    assert.ok(denied);
    host.send({ type: 'joinRoom', code: online.code });
    await host.waitFor((m) => m.type === 'room' && m.game && !m.spectating);
    guestWs.send({ type: 'joinRoom', code: online.code });
    await guestWs.waitFor((m) => m.type === 'room' && m.room.presence.host === true);
    host.send({ type: 'chat', text: '提燈已點上' });
    await guestWs.waitFor((m) => m.type === 'chat');
    // Host switches to another room: old room presence drops and the
    // disconnect grace for the abandoned game starts (then settles it).
    const other = await api(ctx, 'POST', '/api/rooms', online.hostToken, {});
    host.send({ type: 'joinRoom', code: other.json.room.code });
    await guestWs.waitFor((m) => m.type === 'room' && m.room.presence.host === false);
    await sleep(450);
    const settled = await api(ctx, 'GET', '/api/games/' + online.game.id, online.guestToken);
    assert.equal(settled.json.game.status, 'finished');
    assert.equal(settled.json.game.endReason, 'disconnect');
  } finally {
    clients.forEach((c) => c.close());
    await ctx.app.close();
  }
});

test('ws: message rate limit closes flooding clients; heartbeat kicks silent peers', async () => {
  const ctx = await startApp({ wsMessageLimitPerMinute: 5, wsHeartbeatMs: 50, wsPongTimeoutMs: 150 });
  try {
    const token = await guest(ctx);
    const client = new WsClient(ctx.base, token);
    await client.open();
    for (let i = 0; i < 8; i++) client.send({ type: 'ping' });
    const err = await client.waitFor((m) => m.type === 'error' && m.code === 'rate_limited');
    assert.ok(err);
    client.close();
    // Raw socket that completes the handshake but never pongs gets kicked.
    const port = Number(new URL(ctx.base).port);
    const kicked = await new Promise<boolean>((resolve) => {
      const socket = createConnection(port, '127.0.0.1', () => {
        socket.write(
          'GET /ws?token=' + token + ' HTTP/1.1\r\nHost: 127.0.0.1\r\n'
          + 'Upgrade: websocket\r\nConnection: Upgrade\r\n'
          + 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n');
      });
      socket.on('data', () => undefined); // read frames but never pong
      const timer = setTimeout(() => { socket.destroy(); resolve(false); }, 3000);
      socket.on('close', () => { clearTimeout(timer); resolve(true); });
      socket.on('error', () => { clearTimeout(timer); resolve(true); });
    });
    assert.equal(kicked, true, 'silent peer kicked by heartbeat timeout');
  } finally { await ctx.app.close(); }
});

test('clock priority: disconnect pauses move clock, HTTP refresh resumes it', async () => {
  const ctx = await startApp({ moveTimeoutMs: 400, disconnectGraceMs: 5000 });
  const clients: WsClient[] = [];
  try {
    const online = await startOnlineGame(ctx);
    const host = new WsClient(ctx.base, online.hostToken);
    clients.push(host);
    await host.open();
    host.send({ type: 'joinRoom', code: online.code });
    await host.waitFor((m) => m.type === 'room' && m.game);
    host.close(); // disconnect on own turn: move clock pauses
    await sleep(650); // beyond the 400ms move clock, within grace
    const paused = await api(ctx, 'GET', '/api/games/' + online.game.id, online.guestToken);
    assert.equal(paused.json.game.status, 'active', 'move clock was paused, not expired');
    assert.ok(paused.json.game.turnPausedRemainingMs > 0);
    assert.equal(paused.json.game.turnDeadlineAt, null);
    // HTTP refresh by the disconnected player cancels grace + resumes clock.
    const refreshed = await api(ctx, 'GET', '/api/games/' + online.game.id, online.hostToken);
    assert.equal(refreshed.json.game.turnPausedRemainingMs, null);
    assert.ok(refreshed.json.game.turnDeadlineAt > Date.now());
    await sleep(650);
    const settled = await api(ctx, 'GET', '/api/games/' + online.game.id, online.guestToken);
    assert.equal(settled.json.game.status, 'finished');
    assert.equal(settled.json.game.endReason, 'timeout');
    assert.equal(settled.json.game.state.winner, 'seaborn');
  } finally {
    clients.forEach((c) => c.close());
    await ctx.app.close();
  }
});

test('restart re-arms move clock with remaining time, not a fresh clock', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'chessforark-clock-'));
  const dbPath = join(dir, 'game.db');
  try {
    const ctx = await startApp({ dbPath, moveTimeoutMs: 60_000 });
    const online = await startOnlineGame(ctx);
    ctx.app.db.prepare('UPDATE games SET turn_deadline_at = ? WHERE id = ?')
      .run(Date.now() + 300, online.game.id);
    await ctx.app.close();
    const ctx2 = await startApp({ dbPath, moveTimeoutMs: 60_000 });
    try {
      await sleep(550);
      const view = await api(ctx2, 'GET', '/api/games/' + online.game.id, online.guestToken);
      assert.equal(view.json.game.status, 'finished', 'remaining 300ms honoured after restart');
      assert.equal(view.json.game.endReason, 'timeout');
    } finally { await ctx2.app.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('state cache is LRU-capped; room chat cleaned when game finishes', async () => {
  const ctx = await startApp({ stateCacheLimit: 5 });
  const clients: WsClient[] = [];
  try {
    const token = await guest(ctx);
    for (let i = 0; i < 9; i++) await api(ctx, 'POST', '/api/games', token, {});
    assert.ok(ctx.app._internals.stateCacheSize() <= 5,
      'cache size ' + ctx.app._internals.stateCacheSize());
    const online = await startOnlineGame(ctx);
    const host = new WsClient(ctx.base, online.hostToken);
    clients.push(host);
    await host.open();
    host.send({ type: 'joinRoom', code: online.code });
    await host.waitFor((m) => m.type === 'room');
    host.send({ type: 'chat', text: '守住海岸線' });
    await host.waitFor((m) => m.type === 'chat');
    assert.equal(ctx.app._internals.roomChatCount(), 1);
    await api(ctx, 'POST', '/api/games/' + online.game.id + '/resign', online.hostToken, {});
    assert.equal(ctx.app._internals.roomChatCount(), 0, 'chat dropped with finished room');
    ctx.app._internals.sweep();
    assert.ok(ctx.app._internals.rateBucketCount() >= 0);
  } finally {
    clients.forEach((c) => c.close());
    await ctx.app.close();
  }
});
