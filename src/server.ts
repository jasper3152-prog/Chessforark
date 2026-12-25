// 《審判庭棋局》backend entry: HTTP API + WebSocket + SQLite, zero dependencies.
// Thin entry (stage A): domain logic lives in src/server/{db,auth,games,
// daily,rooms,http,routes}.ts, registered on a shared ctx (server/context.ts).
// One service: guest accounts, Google binding, cloud saves (event sourcing),
// records/replay, invite rooms with server-side rule validation via the
// same engine the frontend uses. Run: node src/server.ts (npm start)
import { createServer as createHttpServer } from 'node:http';
import type { Server } from 'node:http';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
// @ts-ignore node:sqlite is built into Node >= 22.5
import { DatabaseSync } from 'node:sqlite';
import { otherSide } from './engine.ts';
import type { GameState } from './engine.ts';
import { acceptWebSocket } from './ws.ts';
import { HttpError, now } from './server/context.ts';
import type { AppOptions, Client, Ctx, GameRow, GoogleOptions } from './server/context.ts';
import { installDb } from './server/db.ts';
import { installAuth } from './server/auth.ts';
import { installGames } from './server/games.ts';
import { installDaily } from './server/daily.ts';
import { installRooms } from './server/rooms.ts';
import { installHttp } from './server/http.ts';
import { installRoutes } from './server/routes.ts';

export type { AppOptions, GoogleOptions } from './server/context.ts';
export { cleanDisplayName, HttpError } from './server/context.ts';

export function createApp(options: AppOptions = {}) {
  const moveTimeoutMs = options.moveTimeoutMs ?? 90_000;
  const disconnectGraceMs = options.disconnectGraceMs ?? 120_000;
  const roomTtlMs = options.roomTtlMs ?? 24 * 3600_000;
  const sessionTtlMs = options.sessionTtlMs ?? 90 * 24 * 3600_000;
  const matchmakingTtlMs = options.matchmakingTtlMs ?? 30_000;
  const wsHeartbeatMs = options.wsHeartbeatMs ?? 30_000;
  const wsPongTimeoutMs = options.wsPongTimeoutMs ?? 75_000;
  const wsMessageLimitPerMinute = options.wsMessageLimitPerMinute ?? 240;
  const spectateLimitPerMinute = options.spectateLimitPerMinute ?? 20;
  const stateCacheLimit = options.stateCacheLimit ?? 200;
  const google = options.google ?? null;
  const fetchImpl = options.fetchImpl ?? fetch;
  const rootDir = join(dirname(fileURLToPath(import.meta.url)), '..');
  const webDir = options.webDir ?? join(rootDir, 'web');
  const dbPath = options.dbPath ?? join(rootDir, 'data', 'chessforark.db');
  if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);

  // Shared registry: data fields now, domain functions filled by installX.
  const ctx = {
    db, webDir, google, fetchImpl,
    moveTimeoutMs, disconnectGraceMs, roomTtlMs, sessionTtlMs, matchmakingTtlMs,
    wsHeartbeatMs, wsPongTimeoutMs, wsMessageLimitPerMinute, spectateLimitPerMinute,
    stateCacheLimit,
    clients: new Set<Client>(),
    moveTimers: new Map<string, ReturnType<typeof setTimeout>>(),
    disconnectTimers: new Map<string, ReturnType<typeof setTimeout>>(), // key gameId:userId
    rateBuckets: new Map<string, number[]>(),
    roomChats: new Map<string, { entries: { userId: string; name: string; text: string; at: number; emote?: boolean }[]; updatedAt: number }>(),
    // State cache keyed by seq; the event stream in SQLite stays the truth,
    // a cache miss (or restart) re-derives state by replaying events.
    stateCache: new Map<string, { seq: number; state: GameState }>(),
  } as Ctx;
  installDb(ctx);
  installAuth(ctx);
  installGames(ctx);
  installDaily(ctx);
  installRooms(ctx);
  installHttp(ctx);
  installRoutes(ctx);
  const { clients, moveTimers, disconnectTimers, rateBuckets, roomChats, stateCache } = ctx;

  const server: Server = createHttpServer((req, res) => {
    ctx.route(req, res).catch((err: unknown) => {
      if (err instanceof HttpError) ctx.sendJson(res, err.status, { error: err.code, message: err.message });
      else {
        console.error(err);
        if (!res.headersSent) ctx.sendJson(res, 500, { error: 'internal', message: '後台錯誤' });
      }
    });
  });

  server.on('upgrade', (req, socket) => {
    const url = new URL(req.url || '/', 'http://localhost');
    if (url.pathname !== '/ws') { socket.destroy(); return; }
    const user = ctx.userByToken(url.searchParams.get('token') || '');
    if (!user) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    const ws = acceptWebSocket(req, socket as never);
    if (!ws) return;
    const client: Client = {
      ws, userId: user.id, roomCode: null, ip: req.socket.remoteAddress || 'unknown',
    };
    clients.add(client);
    ws.onMessage = (text) => ctx.handleWsMessage(client, text);
    ws.onClose = () => {
      clients.delete(client);
      ctx.detachFromRoom(client);
    };
    ctx.sendTo(client, { type: 'hello', user: ctx.publicUser(user) });
  });

  // Heartbeat: server pings; peers with no pong/frame within the timeout
  // are kicked (their room detach starts disconnect grace as usual).
  const heartbeatTimer = setInterval(() => {
    const t = now();
    for (const client of [...clients]) {
      if (t - client.ws.lastSeenAt > wsPongTimeoutMs) client.ws.close();
      else client.ws.ping();
    }
  }, wsHeartbeatMs);
  heartbeatTimer.unref?.();

  // Periodic maintenance: expired rate buckets, dead room chats, stale
  // queue entries, expired sessions/oauth states.
  function maintenanceSweep(): void {
    ctx.sweepRateBuckets();
    ctx.sweepRoomChats();
    db.prepare('DELETE FROM matchmaking WHERE COALESCE(last_seen_at, created_at) < ?')
      .run(now() - matchmakingTtlMs);
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now());
    db.prepare('DELETE FROM oauth_states WHERE expires_at < ?').run(now());
  }
  const maintenanceTimer = setInterval(maintenanceSweep, 60_000);
  maintenanceTimer.unref?.();

  // Restart recovery: re-arm move clocks from the stored deadline's
  // REMAINING time (never a fresh full clock). A deadline already passed
  // during downtime settles as a timeout; a paused clock resumes with its
  // remaining time (disconnect grace does not survive a restart);
  // old-rules games are left untouched as read-only, never bricked.
  for (const game of db.prepare("SELECT * FROM games WHERE mode = 'online' AND status = 'active'").all() as GameRow[]) {
    if (!ctx.rulesCompatible(game)) continue;
    if (game.turn_paused_remaining_ms != null) {
      ctx.armMoveTimer(game, game.turn_paused_remaining_ms);
    } else if (game.turn_deadline_at && game.turn_deadline_at < now()) {
      const state = ctx.safeGameState(game);
      if (state) ctx.finishGame(game, otherSide(state.turn), 'timeout');
    } else if (game.turn_deadline_at) {
      ctx.armMoveTimer(game, game.turn_deadline_at - now());
    } else {
      ctx.armMoveTimer(game);
    }
  }

  return {
    server,
    db,
    /** Diagnostics for tests/ops; not exposed over HTTP. */
    _internals: {
      stateCacheSize: () => stateCache.size,
      rateBucketCount: () => rateBuckets.size,
      roomChatCount: () => roomChats.size,
      clientCount: () => clients.size,
      sweep: maintenanceSweep,
    },
    listen(port: number): Promise<number> {
      return new Promise((resolve) => {
        server.listen(port, () => {
          const address = server.address();
          resolve(typeof address === 'object' && address ? address.port : port);
        });
      });
    },
    async close(): Promise<void> {
      clearInterval(heartbeatTimer);
      clearInterval(maintenanceTimer);
      for (const t of moveTimers.values()) clearTimeout(t);
      for (const t of disconnectTimers.values()) clearTimeout(t);
      for (const client of clients) client.ws.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      db.close();
    },
  };
}

export function googleFromEnv(env: Record<string, string | undefined> = process.env): GoogleOptions | null {
  const clientId = env.GOOGLE_CLIENT_ID;
  const clientSecret = env.GOOGLE_CLIENT_SECRET;
  const redirectUri = env.GOOGLE_REDIRECT_URI;
  if (!clientId || !clientSecret || !redirectUri) return null;
  return { clientId, clientSecret, redirectUri };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const port = Number(process.env.PORT || 3000);
  const app = createApp({
    dbPath: process.env.DB_PATH || undefined,
    google: googleFromEnv(),
  });
  app.listen(port).then((actual) => {
    console.log('審判庭棋局後台已啟動：http://localhost:' + actual +
      '（Google 綁定' + (googleFromEnv() ? '已設定' : '未設定') + '）');
  });
}
