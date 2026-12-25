// 《審判庭棋局》backend: HTTP API + WebSocket + SQLite, zero dependencies.
// One service: guest accounts, Google binding, cloud saves (event sourcing),
// records/replay, invite rooms with server-side rule validation via the
// same engine the frontend uses. Run: node src/server.ts
import { createServer as createHttpServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
// @ts-ignore node:sqlite is built into Node >= 22.5
import { DatabaseSync } from 'node:sqlite';
import {
  IllegalActionError, RULES_VERSION, applyEvent, createGame, otherSide, replay,
} from './engine.ts';
import type { Difficulty, GameEvent, GameState, Side } from './engine.ts';
import { aiProfileFor, aiTakeTurn } from './ai.ts';
import {
  ACHIEVEMENTS, CAMPAIGN, CAMPAIGN_STAR_REWARD, DEFAULT_LINE_PACK, DEFAULT_THEME,
  MISSIONS, PUZZLES, SHOP_ITEMS, TUTORIAL, analyzeGameEvents, campaignStars,
  dailyChallenge, evaluateAchievements, puzzleComplete,
} from './content.ts';
import type { MissionDef, Reward } from './content.ts';
import type { GameOptions } from './engine.ts';
import { acceptWebSocket } from './ws.ts';
import type { WsConnection } from './ws.ts';

export interface GoogleOptions {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  authUrl?: string;
  tokenUrl?: string;
  userinfoUrl?: string;
}

export interface AppOptions {
  dbPath?: string;
  webDir?: string;
  moveTimeoutMs?: number;       // per-turn limit in online games (default 90s)
  disconnectGraceMs?: number;   // reconnect grace (default 120s)
  roomTtlMs?: number;           // waiting-room expiry (default 24h)
  sessionTtlMs?: number;        // default 90 days
  google?: GoogleOptions | null;
  fetchImpl?: typeof fetch;     // injectable for tests (mock Google)
  matchmakingTtlMs?: number;    // queue heartbeat TTL (default 30s)
  wsHeartbeatMs?: number;       // server ping interval (default 30s)
  wsPongTimeoutMs?: number;     // kick when no pong/frame this long (default 75s)
  wsMessageLimitPerMinute?: number; // per-user WS message cap (default 240)
  spectateLimitPerMinute?: number;  // stricter than join (default 20/user, 30/IP)
  stateCacheLimit?: number;     // LRU cap for replayed states (default 200)
}

const DIFFICULTIES: Difficulty[] = ['beginner', 'normal', 'hard', 'challenge'];
const ROOM_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no look-alikes

function now(): number { return Date.now(); }
function sha256(text: string): string { return createHash('sha256').update(text).digest('hex'); }
function newToken(): string { return randomBytes(32).toString('base64url'); }
function roomCode(): string {
  // Rejection sampling: 256 is not a multiple of the alphabet length, so a
  // plain modulo would bias toward the first symbols. Discard bytes at or
  // above the largest multiple of the alphabet length that fits in a byte.
  const limit = Math.floor(256 / ROOM_ALPHABET.length) * ROOM_ALPHABET.length;
  let code = '';
  while (code.length < 8) {
    for (const b of randomBytes(16)) {
      if (b >= limit) continue;
      code += ROOM_ALPHABET[b % ROOM_ALPHABET.length];
      if (code.length === 8) break;
    }
  }
  return code;
}

/** Strip control/zero-width chars, collapse whitespace, cap length. */
export function cleanDisplayName(raw: unknown, fallback = '訪客指揮官'): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\ufeff]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40)
    .trim();
  return cleaned || fallback;
}

export class HttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

interface UserRow { id: string; display_name: string; google_sub: string | null; is_guest: number; created_at: number; rating?: number; }
interface GameRow {
  id: string; mode: string; difficulty: string; rules_version: string;
  tribunal_user: string; seaborn_user: string | null; status: string;
  winner_side: string | null; winner_user: string | null; end_reason: string | null;
  seq: number; draw_offer_by: string | null; turn_deadline_at: number | null;
  setup_json?: string | null; content_id?: string | null; rated?: number;
  turn_paused_remaining_ms?: number | null;
  created_at: number; updated_at: number; finished_at: number | null;
}
interface RoomRow {
  code: string; host_user: string; guest_user: string | null; game_id: string | null;
  status: string; host_ready: number; guest_ready: number;
  created_at: number; expires_at: number;
}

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
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, display_name TEXT NOT NULL, google_sub TEXT UNIQUE,
      is_guest INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, last_login_at INTEGER);
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS games (
      id TEXT PRIMARY KEY, mode TEXT NOT NULL, difficulty TEXT NOT NULL, rules_version TEXT NOT NULL,
      tribunal_user TEXT NOT NULL, seaborn_user TEXT, status TEXT NOT NULL DEFAULT 'active',
      winner_side TEXT, winner_user TEXT, end_reason TEXT, seq INTEGER NOT NULL DEFAULT 0,
      draw_offer_by TEXT, turn_deadline_at INTEGER,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, finished_at INTEGER);
    CREATE TABLE IF NOT EXISTS moves (
      game_id TEXT NOT NULL, seq INTEGER NOT NULL, event_json TEXT NOT NULL,
      actor_user TEXT, created_at INTEGER NOT NULL, PRIMARY KEY (game_id, seq));
    CREATE TABLE IF NOT EXISTS rooms (
      code TEXT PRIMARY KEY, host_user TEXT NOT NULL, guest_user TEXT, game_id TEXT,
      status TEXT NOT NULL DEFAULT 'waiting', host_ready INTEGER NOT NULL DEFAULT 0,
      guest_ready INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS records (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, game_id TEXT NOT NULL, result TEXT NOT NULL,
      mode TEXT NOT NULL, difficulty TEXT NOT NULL, rounds INTEGER NOT NULL,
      end_reason TEXT, created_at INTEGER NOT NULL, UNIQUE (user_id, game_id));
    CREATE TABLE IF NOT EXISTS settings (user_id TEXT PRIMARY KEY, json TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS oauth_states (
      state_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL, expires_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS progress (
      user_id TEXT NOT NULL, key TEXT NOT NULL, value_json TEXT NOT NULL, updated_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, key));
    CREATE TABLE IF NOT EXISTS user_achievements (
      user_id TEXT NOT NULL, achievement_id TEXT NOT NULL, unlocked_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, achievement_id));
    CREATE TABLE IF NOT EXISTS matchmaking (
      user_id TEXT PRIMARY KEY, rating INTEGER NOT NULL, fill_ai INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS matchmaking_results (
      user_id TEXT PRIMARY KEY, room_code TEXT NOT NULL, game_id TEXT NOT NULL, created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS wallets (
      user_id TEXT PRIMARY KEY, coins INTEGER NOT NULL DEFAULT 0 CHECK (coins >= 0),
      shards INTEGER NOT NULL DEFAULT 0 CHECK (shards >= 0), updated_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS wallet_ledger (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, currency TEXT NOT NULL,
      amount INTEGER NOT NULL, source_key TEXT NOT NULL, source_type TEXT NOT NULL,
      created_at INTEGER NOT NULL, UNIQUE (user_id, source_key, currency));
    CREATE TABLE IF NOT EXISTS mission_claims (
      user_id TEXT NOT NULL, period_key TEXT NOT NULL, mission_id TEXT NOT NULL,
      claimed_at INTEGER NOT NULL, PRIMARY KEY (user_id, period_key, mission_id));
    CREATE TABLE IF NOT EXISTS achievement_claims (
      user_id TEXT NOT NULL, achievement_id TEXT NOT NULL, claimed_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, achievement_id));
    CREATE TABLE IF NOT EXISTS checkins (
      user_id TEXT NOT NULL, date TEXT NOT NULL, created_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, date));
    CREATE TABLE IF NOT EXISTS user_inventory (
      user_id TEXT NOT NULL, item_id TEXT NOT NULL, acquired_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, item_id));
    CREATE TABLE IF NOT EXISTS user_appearance (
      user_id TEXT PRIMARY KEY, theme TEXT NOT NULL, line_pack TEXT NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS campaign_stars (
      user_id TEXT NOT NULL, stage_id TEXT NOT NULL, stars INTEGER NOT NULL,
      best_rounds INTEGER, updated_at INTEGER NOT NULL, PRIMARY KEY (user_id, stage_id));
  `);
  // Migrations for databases created by earlier versions.
  const columns = (table: string): string[] =>
    (db.prepare('PRAGMA table_info(' + table + ')').all() as { name: string }[]).map((r) => r.name);
  if (!columns('users').includes('rating')) db.exec('ALTER TABLE users ADD COLUMN rating INTEGER NOT NULL DEFAULT 1200');
  if (!columns('games').includes('setup_json')) db.exec('ALTER TABLE games ADD COLUMN setup_json TEXT');
  if (!columns('games').includes('content_id')) db.exec('ALTER TABLE games ADD COLUMN content_id TEXT');
  if (!columns('games').includes('rated')) db.exec('ALTER TABLE games ADD COLUMN rated INTEGER NOT NULL DEFAULT 0');
  if (!columns('games').includes('turn_paused_remaining_ms')) db.exec('ALTER TABLE games ADD COLUMN turn_paused_remaining_ms INTEGER');
  if (!columns('matchmaking').includes('last_seen_at')) db.exec('ALTER TABLE matchmaking ADD COLUMN last_seen_at INTEGER');

  // ---- in-memory runtime state (timers, sockets) ----
  interface Client { ws: WsConnection; userId: string; roomCode: string | null; spectating?: boolean; ip: string; }
  const clients = new Set<Client>();
  const moveTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const disconnectTimers = new Map<string, ReturnType<typeof setTimeout>>(); // key gameId:userId
  const rateBuckets = new Map<string, number[]>();
  type ChatEntry = { userId: string; name: string; text: string; at: number; emote?: boolean };
  const roomChats = new Map<string, { entries: ChatEntry[]; updatedAt: number }>();

  // ---- SQLite transactions (re-entrant; side effects run after commit) ----
  let txDepth = 0;
  const onCommitQueue: (() => void)[] = [];
  function onCommit(fn: () => void): void {
    if (txDepth > 0) onCommitQueue.push(fn); else fn();
  }
  function tx<T>(fn: () => T): T {
    if (txDepth > 0) return fn(); // nested call joins the outer transaction
    db.exec('BEGIN IMMEDIATE');
    txDepth = 1;
    try {
      const result = fn();
      db.exec('COMMIT');
      txDepth = 0;
      const queued = onCommitQueue.splice(0);
      for (const q of queued) q();
      return result;
    } catch (err) {
      txDepth = 0;
      onCommitQueue.length = 0; // discard cache/broadcast side effects
      try { db.exec('ROLLBACK'); } catch { /* already rolled back */ }
      throw err;
    }
  }

  function rateLimit(key: string, limit: number, windowMs: number): void {
    const t = now();
    const arr = (rateBuckets.get(key) || []).filter((x) => t - x < windowMs);
    if (arr.length >= limit) {
      if (arr.length) rateBuckets.set(key, arr); else rateBuckets.delete(key);
      throw new HttpError(429, 'rate_limited', '操作太頻繁，請稍後再試');
    }
    arr.push(t);
    rateBuckets.delete(key); // refresh LRU position
    rateBuckets.set(key, arr);
    while (rateBuckets.size > 10_000) {
      const oldest = rateBuckets.keys().next().value as string;
      rateBuckets.delete(oldest);
    }
  }
  function sweepRateBuckets(): void {
    const t = now();
    for (const [key, arr] of rateBuckets) {
      const fresh = arr.filter((x) => t - x < 60_000);
      if (!fresh.length) rateBuckets.delete(key);
      else if (fresh.length !== arr.length) rateBuckets.set(key, fresh);
    }
  }
  function sweepRoomChats(): void {
    const t = now();
    for (const [code, chat] of roomChats) {
      const room = getRoom(code);
      const dead = !room || room.status === 'finished'
        || (room.status === 'waiting' && room.expires_at < t)
        || t - chat.updatedAt > 3600_000;
      if (dead) roomChats.delete(code);
    }
    while (roomChats.size > 500) {
      const oldest = roomChats.keys().next().value as string;
      roomChats.delete(oldest);
    }
  }

  // ---- users / sessions ----
  function publicUser(u: UserRow) {
    return { id: u.id, displayName: u.display_name, isGuest: u.is_guest === 1, bound: !!u.google_sub, rating: u.rating ?? 1200 };
  }
  function createSession(userId: string): string {
    const token = newToken();
    db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
      .run(sha256(token), userId, now() + sessionTtlMs, now());
    return token;
  }
  function authUser(req: IncomingMessage): UserRow {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!token) throw new HttpError(401, 'unauthorized', '需要登入');
    const row = db.prepare(
      'SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?',
    ).get(sha256(token), now()) as UserRow | undefined;
    if (!row) throw new HttpError(401, 'unauthorized', '登入已過期，請重新登入');
    return row;
  }
  function userByToken(token: string): UserRow | null {
    if (!token) return null;
    const row = db.prepare(
      'SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?',
    ).get(sha256(token), now()) as UserRow | undefined;
    return row || null;
  }

  // ---- games: event sourcing over SQLite ----
  function getGame(id: string): GameRow | null {
    return (db.prepare('SELECT * FROM games WHERE id = ?').get(id) as GameRow | undefined) || null;
  }
  function gameEvents(gameId: string): GameEvent[] {
    const rows = db.prepare('SELECT event_json FROM moves WHERE game_id = ? ORDER BY seq').all(gameId) as { event_json: string }[];
    return rows.map((r) => JSON.parse(r.event_json) as GameEvent);
  }
  // State cache keyed by seq; the event stream in SQLite stays the truth,
  // a cache miss (or restart) re-derives state by replaying events.
  const stateCache = new Map<string, { seq: number; state: GameState }>();
  function cacheState(gameId: string, seq: number, state: GameState): void {
    // Backfill only after the writing transaction commits; a rollback must
    // never leave a phantom state in the cache.
    onCommit(() => {
      stateCache.delete(gameId);
      stateCache.set(gameId, { seq, state });
      while (stateCache.size > stateCacheLimit) {
        const oldest = stateCache.keys().next().value as string;
        stateCache.delete(oldest);
      }
    });
  }
  function rulesCompatible(game: GameRow): boolean {
    return game.rules_version === RULES_VERSION;
  }
  function assertRulesCompatible(game: GameRow): void {
    if (!rulesCompatible(game)) {
      throw new HttpError(409, 'rules_version_incompatible',
        '這場棋局以舊規則版本 ' + game.rules_version + ' 建立（目前 ' + RULES_VERSION
        + '），只能唯讀回放，不能繼續走子');
    }
  }
  function gameState(game: GameRow): GameState {
    const cached = stateCache.get(game.id);
    if (cached && cached.seq === game.seq) {
      stateCache.delete(game.id); // LRU touch
      stateCache.set(game.id, cached);
      return cached.state;
    }
    const state = replay(game.difficulty as Difficulty, gameEvents(game.id),
      game.setup_json ? JSON.parse(game.setup_json) as GameOptions : {});
    cacheState(game.id, game.seq, state);
    return state;
  }
  /** Replay that never bricks the request: null when the old event stream
   *  no longer replays under current rules (read-only replay still works). */
  function safeGameState(game: GameRow): GameState | null {
    try { return gameState(game); } catch { return null; }
  }
  function sideOfUser(game: GameRow, userId: string): Side | null {
    if (game.tribunal_user === userId) return 'tribunal';
    if (game.seaborn_user === userId) return 'seaborn';
    return null;
  }
  /** Public nameplate for lobby / match bar / settlement. Deliberately no
   *  user id: display name, Elo, guest/bound state, ready and presence are
   *  all the presentation layer needs. */
  function playerView(userId: string | null, side: Side, ready = false, roomCode: string | null = null) {
    if (!userId) return null;
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as UserRow | undefined;
    if (!user) return null;
    return {
      displayName: user.display_name, rating: user.rating ?? 1200,
      isGuest: user.is_guest === 1, bound: !!user.google_sub,
      side, ready,
      present: !!roomCode && [...clients].some(
        (c) => c.userId === userId && c.roomCode === roomCode && !c.spectating),
    };
  }
  function gameView(game: GameRow, viewerId: string) {
    const compatible = rulesCompatible(game);
    const raw = compatible ? gameState(game) : safeGameState(game);
    // finishGame settles outside the event stream (resign / timeout / draw /
    // content goal), so the stored verdict is injected into the view state:
    // clients always see phase 'over' with the true winner and reason,
    // while the event stream itself stays untouched for replay/audit.
    const state: GameState | null = raw
      ? (game.status === 'finished'
        ? { ...raw, phase: 'over' as const, winner: (game.winner_side as Side | null), endReason: game.end_reason }
        : raw)
      : null;
    const room = game.mode === 'online' ? roomOfGame(game.id) : null;
    return {
      id: game.id, mode: game.mode, difficulty: game.difficulty,
      players: {
        tribunal: playerView(game.tribunal_user, 'tribunal', room?.host_ready === 1, room?.code ?? null),
        seaborn: playerView(game.seaborn_user, 'seaborn', room?.guest_ready === 1, room?.code ?? null),
      },
      rulesVersion: game.rules_version, compatible, readOnly: !compatible,
      status: game.status, seq: game.seq,
      yourSide: sideOfUser(game, viewerId),
      winnerSide: game.winner_side, endReason: game.end_reason,
      drawOfferBy: game.draw_offer_by,
      turnDeadlineAt: game.turn_deadline_at,
      turnPausedRemainingMs: game.turn_paused_remaining_ms ?? null,
      contentId: game.content_id ?? null,
      createdAt: game.created_at, updatedAt: game.updated_at,
      finishedAt: game.finished_at,
      rewards: game.status === 'finished' ? gameRewards(game.id, viewerId) : [],
      state,
    };
  }
  function appendEvents(
    game: GameRow, events: GameEvent[], actorUser: string | null, knownState?: GameState,
  ): GameRow {
    return tx(() => {
      const insert = db.prepare('INSERT INTO moves (game_id, seq, event_json, actor_user, created_at) VALUES (?, ?, ?, ?, ?)');
      let seq = game.seq;
      for (const event of events) {
        insert.run(game.id, seq, JSON.stringify(event), actorUser, now());
        seq += 1;
      }
      // Any accepted step expires a pending draw offer (item: offer dies on move).
      db.prepare('UPDATE games SET seq = ?, updated_at = ?, draw_offer_by = NULL WHERE id = ?')
        .run(seq, now(), game.id);
      if (knownState) cacheState(game.id, seq, knownState); // backfill, no re-replay
      return getGame(game.id) as GameRow;
    });
  }

  // ---- wallet: currency/materials are minted ONLY by server-verified play
  // (finished games, mission/achievement claims, campaign stars). There is
  // deliberately no client-facing grant endpoint; every credit carries an
  // idempotent source_key so replays/retries can never double-pay. ----
  function ensureWallet(userId: string): { coins: number; shards: number } {
    db.prepare('INSERT OR IGNORE INTO wallets (user_id, coins, shards, updated_at) VALUES (?, 0, 0, ?)')
      .run(userId, now());
    const row = db.prepare('SELECT coins, shards FROM wallets WHERE user_id = ?').get(userId) as { coins: number; shards: number };
    return row;
  }
  function creditWallet(userId: string, reward: Reward, sourceKey: string, sourceType: string): boolean {
    return tx(() => {
      ensureWallet(userId);
      let paid = false;
      const insert = db.prepare(
        'INSERT OR IGNORE INTO wallet_ledger (id, user_id, currency, amount, source_key, source_type, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
      for (const currency of ['coins', 'shards'] as const) {
        const amount = reward[currency];
        if (!amount) continue;
        const info = insert.run(randomUUID(), userId, currency, amount, sourceKey, sourceType, now());
        if (Number(info.changes) > 0) {
          db.prepare('UPDATE wallets SET ' + currency + ' = ' + currency + ' + ?, updated_at = ? WHERE user_id = ?')
            .run(amount, now(), userId);
          paid = true;
        }
      }
      return paid;
    });
  }
  function debitWallet(userId: string, price: Reward, sourceKey: string, sourceType: string): void {
    tx(() => {
      ensureWallet(userId);
      const info = db.prepare(
        'UPDATE wallets SET coins = coins - ?, shards = shards - ?, updated_at = ? WHERE user_id = ? AND coins >= ? AND shards >= ?')
        .run(price.coins, price.shards, now(), userId, price.coins, price.shards);
      if (Number(info.changes) === 0) throw new HttpError(402, 'insufficient_funds', '審判幣或燈芯碎片不足');
      const insert = db.prepare(
        'INSERT INTO wallet_ledger (id, user_id, currency, amount, source_key, source_type, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
      if (price.coins) insert.run(randomUUID(), userId, 'coins', -price.coins, sourceKey, sourceType, now());
      if (price.shards) insert.run(randomUUID(), userId, 'shards', -price.shards, sourceKey, sourceType, now());
    });
  }
  function gameRewards(gameId: string, userId: string) {
    const rows = db.prepare(
      "SELECT currency, amount, source_type, created_at FROM wallet_ledger WHERE user_id = ? AND source_key LIKE ? ORDER BY created_at")
      .all(userId, 'game:' + gameId + ':%') as Record<string, unknown>[];
    return rows.map((r) => ({ currency: r.currency, amount: r.amount, source: r.source_type, at: r.created_at }));
  }
  function walletView(userId: string) {
    const wallet = ensureWallet(userId);
    const ledger = db.prepare(
      'SELECT currency, amount, source_key, source_type, created_at FROM wallet_ledger WHERE user_id = ? ORDER BY created_at DESC LIMIT 50')
      .all(userId) as Record<string, unknown>[];
    return {
      coins: wallet.coins, shards: wallet.shards,
      ledger: ledger.map((r) => ({
        currency: r.currency, amount: r.amount, sourceKey: r.source_key,
        source: r.source_type, at: r.created_at,
      })),
    };
  }

  // Daily/weekly periods use Asia/Taipei calendar days (UTC+8, no DST).
  function taipeiDateString(at: number): string {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date(at));
  }
  function taipeiDayStartMs(dateStr: string): number {
    const [y, m, d] = dateStr.split('-').map(Number);
    return Date.UTC(y, m - 1, d) - 8 * 3600_000;
  }
  function addDays(dateStr: string, days: number): string {
    const [y, m, d] = dateStr.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
  }
  interface Period { key: string; startAt: number; endAt: number; }
  function dailyPeriod(at: number): Period {
    const date = taipeiDateString(at);
    const startAt = taipeiDayStartMs(date);
    return { key: 'daily:' + date, startAt, endAt: startAt + 24 * 3600_000 };
  }
  function weeklyPeriod(at: number): Period {
    const date = taipeiDateString(at);
    const [y, m, d] = date.split('-').map(Number);
    const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0=Sun
    const monday = addDays(date, -((dow + 6) % 7));
    const startAt = taipeiDayStartMs(monday);
    return { key: 'weekly:' + monday, startAt, endAt: startAt + 7 * 24 * 3600_000 };
  }

  function writeRecords(game: GameRow, state: GameState): void {
    const insert = db.prepare(
      'INSERT OR IGNORE INTO records (id, user_id, game_id, result, mode, difficulty, rounds, end_reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const participants: { userId: string; side: Side }[] = [{ userId: game.tribunal_user, side: 'tribunal' }];
    // Self-game (same account both sides after a Google merge): one record only.
    if (game.seaborn_user && game.seaborn_user !== game.tribunal_user) {
      participants.push({ userId: game.seaborn_user, side: 'seaborn' });
    }
    for (const p of participants) {
      const result = !game.winner_side ? 'draw' : game.winner_side === p.side ? 'win' : 'loss';
      insert.run(randomUUID(), p.userId, game.id, result, game.mode, game.difficulty, state.round, game.end_reason, now());
    }
  }

  function finishGame(game: GameRow, winnerSide: Side | null, reason: string): GameRow {
    if (game.status !== 'active') return game;
    clearMoveTimer(game.id);
    for (const key of [...disconnectTimers.keys()]) {
      if (key.startsWith(game.id + ':')) { clearTimeout(disconnectTimers.get(key)); disconnectTimers.delete(key); }
    }
    const winnerUser = winnerSide === 'tribunal' ? game.tribunal_user
      : winnerSide === 'seaborn' ? game.seaborn_user : null;
    const updated = tx(() => {
      db.prepare(`UPDATE games SET status = 'finished', winner_side = ?, winner_user = ?,
        end_reason = ?, draw_offer_by = NULL, turn_deadline_at = NULL,
        turn_paused_remaining_ms = NULL, finished_at = ?, updated_at = ? WHERE id = ?`)
        .run(winnerSide, winnerUser, reason, now(), now(), game.id);
      db.prepare("UPDATE rooms SET status = 'finished' WHERE game_id = ?").run(game.id);
      const fresh = getGame(game.id) as GameRow;
      // Old-rules games may not replay; settle with a safe fallback state.
      const state = safeGameState(fresh) || createGame(fresh.difficulty as Difficulty);
      writeRecords(fresh, state);
      if (fresh.mode === 'online' && fresh.seaborn_user
        && fresh.seaborn_user !== fresh.tribunal_user && !fresh.rated) applyElo(fresh);
      recordContentProgress(fresh, state);
      grantFinishRewards(fresh, state);
      for (const uid of new Set([fresh.tribunal_user, fresh.seaborn_user])) {
        if (uid) refreshAchievements(uid);
      }
      const room = roomOfGame(fresh.id);
      if (room) onCommit(() => roomChats.delete(room.code));
      onCommit(() => broadcastGame(getGame(fresh.id) as GameRow));
      return getGame(fresh.id) as GameRow;
    });
    return updated;
  }

  /**
   * Play rewards, minted once per game (ledger source_key) inside the
   * finish transaction. Anti-farm: instant resigns / unplayed games pay
   * nothing; puzzle/daily pay on first clear only; tutorial pays once.
   */
  function grantFinishRewards(game: GameRow, state: GameState): void {
    const qualifying = game.seq >= 4 || game.end_reason === 'content-goal';
    const pay = (userId: string | null, reward: Reward, suffix: string) => {
      if (userId && (reward.coins || reward.shards)) {
        creditWallet(userId, reward, 'game:' + game.id + ':' + suffix, 'game-' + game.mode);
      }
    };
    if (game.mode === 'online') {
      if (!qualifying || game.tribunal_user === game.seaborn_user) return;
      for (const [userId, side] of [[game.tribunal_user, 'tribunal'], [game.seaborn_user, 'seaborn']] as const) {
        if (!game.winner_side) pay(userId, { coins: 35, shards: 2 }, 'draw');
        else if (game.winner_side === side) pay(userId, { coins: 60, shards: 3 }, 'win');
        else pay(userId, { coins: 20, shards: 1 }, 'loss');
      }
      return;
    }
    const userId = game.tribunal_user;
    const won = game.winner_side === 'tribunal';
    if (game.mode === 'puzzle' || game.mode === 'daily') {
      if (!won || !game.content_id) return;
      // First clear only: source key is the content, not the game, so
      // replaying a one-move puzzle can never farm currency.
      creditWallet(userId, { coins: 30, shards: 2 }, 'content:' + game.content_id + ':first-clear', 'content-first-clear');
      return;
    }
    if (game.mode === 'tutorial') {
      if (won) creditWallet(userId, { coins: 20, shards: 1 }, 'content:tutorial:first-clear', 'content-first-clear');
      return;
    }
    if (!qualifying) return;
    if (game.mode === 'campaign') {
      pay(userId, won ? { coins: 40, shards: 2 } : { coins: 5, shards: 0 }, won ? 'win' : 'loss');
      return;
    }
    // solo vs AI, scaled by difficulty
    const winReward: Record<string, Reward> = {
      beginner: { coins: 20, shards: 1 }, normal: { coins: 30, shards: 2 },
      hard: { coins: 45, shards: 3 }, challenge: { coins: 60, shards: 4 },
    };
    if (won) pay(userId, winReward[game.difficulty] || winReward.normal, 'win');
    else if (!game.winner_side) pay(userId, { coins: 10, shards: 0 }, 'draw');
    else pay(userId, { coins: 5, shards: 0 }, 'loss');
    void state;
  }

  // ---- Elo, progress, achievements ----
  function applyElo(game: GameRow): void {
    if (!game.seaborn_user || game.seaborn_user === game.tribunal_user) {
      db.prepare('UPDATE games SET rated = 1 WHERE id = ?').run(game.id);
      return;
    }
    tx(() => {
      const a = db.prepare('SELECT * FROM users WHERE id = ?').get(game.tribunal_user) as UserRow;
      const b = db.prepare('SELECT * FROM users WHERE id = ?').get(game.seaborn_user) as UserRow;
      if (!a || !b) return;
      const ra = a.rating ?? 1200; const rb = b.rating ?? 1200;
      const expectedA = 1 / (1 + Math.pow(10, (rb - ra) / 400));
      const scoreA = !game.winner_side ? 0.5 : game.winner_side === 'tribunal' ? 1 : 0;
      const delta = Math.round(32 * (scoreA - expectedA));
      db.prepare('UPDATE users SET rating = ? WHERE id = ?').run(ra + delta, a.id);
      db.prepare('UPDATE users SET rating = ? WHERE id = ?').run(rb - delta, b.id);
      db.prepare('UPDATE games SET rated = 1 WHERE id = ?').run(game.id);
    });
  }
  function getProgress(userId: string): Record<string, unknown> {
    const rows = db.prepare('SELECT key, value_json FROM progress WHERE user_id = ?').all(userId) as { key: string; value_json: string }[];
    const out: Record<string, unknown> = {};
    for (const r of rows) out[r.key] = JSON.parse(r.value_json);
    return out;
  }
  function setProgress(userId: string, key: string, value: unknown): void {
    db.prepare(`INSERT INTO progress (user_id, key, value_json, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id, key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`)
      .run(userId, key, JSON.stringify(value), now());
  }
  function recordContentProgress(game: GameRow, state?: GameState): void {
    if (!game.content_id || game.winner_side !== 'tribunal') return;
    const [kind, id] = game.content_id.split(':');
    const progress = getProgress(game.tribunal_user);
    const list = (key: string): string[] => Array.isArray(progress[key]) ? progress[key] as string[] : [];
    if (kind === 'puzzle' && !list('puzzles').includes(id)) setProgress(game.tribunal_user, 'puzzles', [...list('puzzles'), id]);
    if (kind === 'campaign' && !list('campaign').includes(id)) setProgress(game.tribunal_user, 'campaign', [...list('campaign'), id]);
    if (kind === 'daily' && !list('daily').includes(id)) setProgress(game.tribunal_user, 'daily', [...list('daily'), id]);
    if (kind === 'tutorial') setProgress(game.tribunal_user, 'tutorial', true);
    if (kind === 'campaign') {
      // Star settlement (server-derived): keep the best, pay only for
      // newly earned stars so replays cannot farm the star reward.
      const finalState = state || safeGameState(game);
      if (!finalState) return;
      const stars = campaignStars(finalState);
      const prev = db.prepare('SELECT stars, best_rounds FROM campaign_stars WHERE user_id = ? AND stage_id = ?')
        .get(game.tribunal_user, id) as { stars: number; best_rounds: number | null } | undefined;
      const bestRounds = prev?.best_rounds == null ? finalState.round : Math.min(prev.best_rounds, finalState.round);
      db.prepare(`INSERT INTO campaign_stars (user_id, stage_id, stars, best_rounds, updated_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(user_id, stage_id) DO UPDATE SET stars = MAX(stars, excluded.stars),
          best_rounds = excluded.best_rounds, updated_at = excluded.updated_at`)
        .run(game.tribunal_user, id, stars, bestRounds, now());
      for (let star = (prev?.stars || 0) + 1; star <= stars; star++) {
        creditWallet(game.tribunal_user, CAMPAIGN_STAR_REWARD,
          'campaign:' + id + ':star:' + star, 'campaign-star');
      }
    }
  }
  function refreshAchievements(userId: string): string[] {
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as UserRow | undefined;
    if (!user) return [];
    const records = db.prepare('SELECT * FROM records WHERE user_id = ?').all(userId) as Record<string, unknown>[];
    const progress = getProgress(userId);
    const list = (key: string): string[] => Array.isArray(progress[key]) ? progress[key] as string[] : [];
    // Per-game, per-side detail for the most recent wins (bounded work).
    // Contributions are attributed to the side that caused them; Irene
    // achievements only count tribunal wins; puzzle/daily/tutorial wins
    // never grant first-win / speed-win (one-move puzzles must not farm).
    let trappedInWin = 0; let skillsInWin = 0; let ireneAliveWin = false;
    let comebackWin = false; let speedWin = false; let cardsWin = false;
    const winGames = db.prepare(
      "SELECT * FROM games WHERE status = 'finished' AND winner_user = ? ORDER BY finished_at DESC LIMIT 30",
    ).all(userId) as GameRow[];
    for (const g of winGames) {
      if (!rulesCompatible(g)) continue;
      const side = sideOfUser(g, userId);
      if (!side) continue;
      let analysis;
      try {
        analysis = analyzeGameEvents(g.difficulty as Difficulty, gameEvents(g.id),
          g.setup_json ? JSON.parse(g.setup_json) as GameOptions : {});
      } catch { continue; }
      const mine = analysis[side];
      const st = analysis.finalState;
      trappedInWin = Math.max(trappedInWin, mine.trapsInflicted);
      skillsInWin = Math.max(skillsInWin, mine.skills);
      if (side === 'tribunal'
        && st.pieces.some((q) => q.alive && q.side === 'tribunal' && q.type === 'queen')) ireneAliveWin = true;
      if (side === 'tribunal' && st.ireneDefeated) comebackWin = true;
      const contentFarm = g.mode === 'puzzle' || g.mode === 'daily' || g.mode === 'tutorial';
      if (!contentFarm && st.round <= 15) speedWin = true;
      if (st.cardsEnabled) cardsWin = true;
    }
    const eligibleWins = records.filter(
      (r) => r.result === 'win' && !['puzzle', 'daily', 'tutorial'].includes(String(r.mode))).length;
    const unlocked = evaluateAchievements({
      wins: eligibleWins,
      onlineWins: records.filter((r) => r.result === 'win' && r.mode === 'online').length,
      puzzlesDone: list('puzzles').length,
      campaignDone: list('campaign').length,
      dailyDone: list('daily').length,
      cardsWin, trappedInWin, skillsInWin, ireneAliveWin, comebackWin, speedWin,
      rating: user.rating ?? 1200,
    });
    const insert = db.prepare('INSERT OR IGNORE INTO user_achievements (user_id, achievement_id, unlocked_at) VALUES (?, ?, ?)');
    for (const id of unlocked) insert.run(userId, id, now());
    return unlocked;
  }

  // ---- timers (online games) ----
  // Clock priority (explicit): a known disconnect PAUSES the move clock.
  // The disconnect grace is the only clock running while a player is gone;
  // on reconnect (WS joinRoom or an HTTP refresh by that player) the move
  // clock resumes with its remaining time, never a fresh full clock.
  // If the turn passes to a disconnected player, their clock starts paused.
  function clearMoveTimer(gameId: string): void {
    const t = moveTimers.get(gameId);
    if (t) { clearTimeout(t); moveTimers.delete(gameId); }
  }
  function armMoveTimer(game: GameRow, remainingMs: number = moveTimeoutMs): void {
    clearMoveTimer(game.id);
    if (game.mode !== 'online' || game.status !== 'active' || !rulesCompatible(game)) return;
    const remaining = Math.max(0, remainingMs);
    const deadline = now() + remaining;
    db.prepare('UPDATE games SET turn_deadline_at = ?, turn_paused_remaining_ms = NULL WHERE id = ?')
      .run(deadline, game.id);
    const timer = setTimeout(() => {
      moveTimers.delete(game.id);
      const fresh = getGame(game.id);
      if (!fresh || fresh.status !== 'active') return;
      if (fresh.turn_paused_remaining_ms != null) return; // paused by disconnect
      if (fresh.turn_deadline_at && fresh.turn_deadline_at > now() + 5) {
        armMoveTimer(fresh, fresh.turn_deadline_at - now()); // stale timer
        return;
      }
      const state = safeGameState(fresh);
      if (state) finishGame(fresh, otherSide(state.turn), 'timeout');
    }, remaining);
    timer.unref?.();
    moveTimers.set(game.id, timer);
  }
  function pauseMoveTimer(game: GameRow): void {
    if (game.mode !== 'online' || game.status !== 'active') return;
    if (game.turn_paused_remaining_ms != null) return;
    const remaining = game.turn_deadline_at
      ? Math.max(0, game.turn_deadline_at - now()) : moveTimeoutMs;
    clearMoveTimer(game.id);
    db.prepare('UPDATE games SET turn_deadline_at = NULL, turn_paused_remaining_ms = ? WHERE id = ?')
      .run(remaining, game.id);
  }
  function resumeMoveTimerIfTurn(game: GameRow, userId: string): void {
    if (game.status !== 'active' || game.turn_paused_remaining_ms == null) return;
    const state = safeGameState(game);
    if (state && sideOfUser(game, userId) === state.turn) {
      armMoveTimer(game, game.turn_paused_remaining_ms);
    }
  }
  function armDisconnectTimer(game: GameRow, userId: string): void {
    const key = game.id + ':' + userId;
    if (disconnectTimers.has(key)) return;
    const side = sideOfUser(game, userId);
    if (!side) return; // spectators never start a grace clock
    const state = safeGameState(game);
    if (state && state.turn === side) pauseMoveTimer(game);
    const timer = setTimeout(() => {
      disconnectTimers.delete(key);
      const fresh = getGame(game.id);
      if (!fresh || fresh.status !== 'active') return;
      const freshSide = sideOfUser(fresh, userId);
      if (freshSide) finishGame(fresh, otherSide(freshSide), 'disconnect');
    }, disconnectGraceMs);
    timer.unref?.();
    disconnectTimers.set(key, timer);
  }
  function cancelDisconnectTimer(gameId: string, userId: string): void {
    const key = gameId + ':' + userId;
    const t = disconnectTimers.get(key);
    if (t) { clearTimeout(t); disconnectTimers.delete(key); }
  }
  /** Presence proof from a participant (WS join or HTTP refresh): cancels
   *  the grace clock and resumes a paused move clock on their turn. */
  function notePresence(game: GameRow, userId: string): GameRow {
    if (game.mode !== 'online' || !sideOfUser(game, userId)) return game;
    cancelDisconnectTimer(game.id, userId);
    resumeMoveTimerIfTurn(game, userId);
    return getGame(game.id) as GameRow;
  }

  // ---- websocket broadcast ----
  function roomOfGame(gameId: string): RoomRow | null {
    return (db.prepare('SELECT * FROM rooms WHERE game_id = ?').get(gameId) as RoomRow | undefined) || null;
  }
  function roomView(room: RoomRow, viewerId: string) {
    const present = (uid: string | null) => !!uid && [...clients].some(
      (c) => c.userId === uid && c.roomCode === room.code && !c.spectating);
    return {
      code: room.code, status: room.status, gameId: room.game_id,
      isHost: room.host_user === viewerId,
      hostReady: room.host_ready === 1, guestReady: room.guest_ready === 1,
      hasGuest: !!room.guest_user, expiresAt: room.expires_at,
      presence: { host: present(room.host_user), guest: present(room.guest_user) },
      players: {
        host: playerView(room.host_user, 'tribunal', room.host_ready === 1, room.code),
        guest: playerView(room.guest_user, 'seaborn', room.guest_ready === 1, room.code),
      },
      spectatorCount: new Set([...clients]
        .filter((c) => c.roomCode === room.code && c.spectating)
        .map((c) => c.userId)).size,
    };
  }
  function sendTo(client: Client, payload: unknown): void {
    client.ws.send(JSON.stringify(payload));
  }
  function broadcastRoom(room: RoomRow): void {
    const targets = [...clients].filter((c) => c.roomCode === room.code);
    if (!targets.length) return;
    // Compute the shared views once; only isHost/yourSide differ per viewer.
    const baseRoom = roomView(room, '');
    const game = room.game_id ? getGame(room.game_id) : null;
    const baseGame = game ? gameView(game, '') : null;
    for (const client of targets) {
      sendTo(client, {
        type: 'room',
        room: { ...baseRoom, isHost: room.host_user === client.userId },
        game: baseGame && game
          ? { ...baseGame, yourSide: sideOfUser(game, client.userId) } : null,
      });
    }
  }
  function broadcastGame(game: GameRow): void {
    const room = roomOfGame(game.id);
    if (room) { broadcastRoom(room); return; }
    const base = gameView(game, '');
    for (const client of clients) {
      const side = sideOfUser(game, client.userId);
      if (side) sendTo(client, { type: 'game', game: { ...base, yourSide: side } });
    }
  }

  /**
   * Validate and apply one client event. The server is the referee:
   * sequence must match exactly, actor must own the side to move, and the
   * shared engine must accept the event. Illegal steps change nothing.
   */
  function submitEvent(game: GameRow, userId: string, seq: unknown, rawEvent: unknown): GameRow {
    if (game.status !== 'active') throw new HttpError(409, 'game_finished', '對局已結束');
    notePresence(game, userId); // acting is presence proof, even via HTTP
    assertRulesCompatible(game);
    if (typeof seq !== 'number' || seq !== game.seq) {
      throw new HttpError(409, 'seq_mismatch', '步驟序號不符，後台目前序號 ' + game.seq + '，請重新載入棋局');
    }
    const event = validateEventShape(rawEvent);
    const state = gameState(game);
    const side = sideOfUser(game, userId);
    if (!side) throw new HttpError(403, 'not_participant', '你不是這場對局的參與者');
    if (state.turn !== side) throw new HttpError(403, 'not_your_turn', '還沒輪到你');
    let next: GameState;
    try {
      next = applyEvent(state, event);
    } catch (err) {
      if (err instanceof IllegalActionError) throw new HttpError(422, 'illegal_event', err.message);
      throw err;
    }
    // appendEvents clears any draw offer: moving instead of answering it
    // (or moving after offering) expires the offer.
    let updated = appendEvents(game, [event], userId, next);
    if (next.phase === 'over') return finishGame(updated, next.winner, next.endReason || 'core');
    const goalDone = checkContentGoal(updated, next);
    if (goalDone) return goalDone;
    // Solo-like modes: the AI answers immediately on the server, same engine.
    if (updated.mode !== 'online' && next.turn === 'seaborn') {
      const before = next.log.length;
      const profile = aiProfileFor(updated.difficulty as Difficulty, 'seaborn');
      const result = aiTakeTurn(next, 20261225 + updated.seq, profile.aggression, profile);
      const aiEvents = result.state.log.slice(before);
      updated = appendEvents(updated, aiEvents, null, result.state);
      if (result.state.phase === 'over') {
        return finishGame(updated, result.state.winner, result.state.endReason || 'core');
      }
      const afterAi = checkContentGoal(updated, result.state);
      if (afterAi) return afterAi;
    }
    if (updated.mode === 'online') {
      if (next.turn !== state.turn) {
        // New side to move: fresh clock, unless that player is known to be
        // disconnected — then the clock starts paused under the grace timer.
        const nextUser = next.turn === 'tribunal' ? updated.tribunal_user : updated.seaborn_user;
        if (nextUser && disconnectTimers.has(updated.id + ':' + nextUser)) {
          clearMoveTimer(updated.id);
          db.prepare('UPDATE games SET turn_deadline_at = NULL, turn_paused_remaining_ms = ? WHERE id = ?')
            .run(moveTimeoutMs, updated.id);
        } else {
          armMoveTimer(updated);
        }
      }
      updated = getGame(updated.id) as GameRow;
      broadcastGame(updated);
    }
    return updated;
  }

  function checkContentGoal(game: GameRow, state: GameState): GameRow | null {
    if (!game.content_id) return null;
    const [kind, id] = game.content_id.split(':');
    if (kind === 'puzzle' || kind === 'daily') {
      const puzzle = PUZZLES.find((p) => p.id === (kind === 'daily' ? dailyChallenge(id).puzzleId : id));
      if (!puzzle) return null;
      if (puzzleComplete(puzzle, state)) return finishGame(game, 'tribunal', 'content-goal');
      // Round increments after seaborn ends a turn, so round > maxRounds
      // means the player has already used all allowed rounds. (The old
      // +1 granted a free extra round.)
      if (state.round > puzzle.maxRounds) return finishGame(game, 'seaborn', 'content-failed');
    }
    return null;
  }

  function validateEventShape(raw: unknown): GameEvent {
    if (!raw || typeof raw !== 'object') throw new HttpError(400, 'bad_event', '步驟格式錯誤');
    const e = raw as Record<string, unknown>;
    const int = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < 8;
    if (e.kind === 'endTurn') return { kind: 'endTurn' };
    if (e.kind === 'move') {
      if (typeof e.pieceId !== 'string' || !int(e.toX) || !int(e.toY)) {
        throw new HttpError(400, 'bad_event', '移動格式錯誤');
      }
      const event: Extract<GameEvent, { kind: 'move' }> = { kind: 'move', pieceId: e.pieceId, toX: e.toX, toY: e.toY };
      if (e.promoteTo !== undefined) {
        if (!['knight', 'bishop', 'rook'].includes(e.promoteTo as string)) {
          throw new HttpError(400, 'bad_event', '升變格式錯誤');
        }
        event.promoteTo = e.promoteTo as 'knight' | 'bishop' | 'rook';
      }
      if (e.extraToX !== undefined || e.extraToY !== undefined) {
        if (!int(e.extraToX) || !int(e.extraToY)) throw new HttpError(400, 'bad_event', '連跳格式錯誤');
        event.extraToX = e.extraToX; event.extraToY = e.extraToY;
      }
      return event;
    }
    if (e.kind === 'card') {
      if (typeof e.cardId !== 'string') throw new HttpError(400, 'bad_event', '判令卡格式錯誤');
      const event: Extract<GameEvent, { kind: 'card' }> = { kind: 'card', cardId: e.cardId };
      if (e.targetPieceId !== undefined) {
        if (typeof e.targetPieceId !== 'string') throw new HttpError(400, 'bad_event', '判令卡目標格式錯誤');
        event.targetPieceId = e.targetPieceId;
      }
      if (e.targetX !== undefined || e.targetY !== undefined) {
        if (!int(e.targetX) || !int(e.targetY)) throw new HttpError(400, 'bad_event', '判令卡目標格格式錯誤');
        event.targetX = e.targetX; event.targetY = e.targetY;
      }
      return event;
    }
    if (e.kind === 'skill') {
      if (typeof e.pieceId !== 'string') throw new HttpError(400, 'bad_event', '技能格式錯誤');
      const event: Extract<GameEvent, { kind: 'skill' }> = { kind: 'skill', pieceId: e.pieceId };
      if (e.targetPieceId !== undefined) {
        if (typeof e.targetPieceId !== 'string') throw new HttpError(400, 'bad_event', '技能目標格式錯誤');
        event.targetPieceId = e.targetPieceId;
      }
      if (e.targetX !== undefined || e.targetY !== undefined) {
        if (!int(e.targetX) || !int(e.targetY)) throw new HttpError(400, 'bad_event', '技能目標格格式錯誤');
        event.targetX = e.targetX; event.targetY = e.targetY;
      }
      return event;
    }
    throw new HttpError(400, 'bad_event', '未知的步驟種類');
  }

  // ---- rooms ----
  function getRoom(code: string): RoomRow | null {
    return (db.prepare('SELECT * FROM rooms WHERE code = ?').get(code.toUpperCase()) as RoomRow | undefined) || null;
  }
  function requireRoomParticipant(room: RoomRow, userId: string): void {
    if (room.host_user !== userId && room.guest_user !== userId) {
      throw new HttpError(403, 'not_participant', '你不在這個房間裡');
    }
  }
  /** Unified room-expiry check for join / ready / spectate / WS / draw.
   *  Expiry applies to waiting rooms; a playing room's expiry is extended
   *  at start so an active game is never killed by the invite TTL. */
  function assertRoomNotExpired(room: RoomRow): void {
    if (room.status === 'waiting' && room.expires_at < now()) {
      throw new HttpError(410, 'room_expired', '房間碼已過期');
    }
  }
  function assertSpectatable(room: RoomRow): void {
    assertRoomNotExpired(room);
    if (room.status === 'finished') {
      throw new HttpError(409, 'room_finished', '對局已結束，觀戰已關閉（參與者可看回放）');
    }
    if (room.status !== 'playing' || !room.game_id) {
      throw new HttpError(409, 'room_not_playing', '房間尚未開局，不能觀戰');
    }
    if (room.expires_at < now()) {
      throw new HttpError(410, 'room_expired', '房間碼已過期');
    }
  }
  function spectateRateLimit(ip: string, userId: string): void {
    // Stricter than join (120/IP/min): room codes are guessable targets,
    // so spectating is capped per user AND per IP.
    rateLimit('spectate-user:' + userId, spectateLimitPerMinute, 60_000);
    rateLimit('spectate-ip:' + ip, Math.ceil(spectateLimitPerMinute * 1.5), 60_000);
  }
  function maybeStartRoom(room: RoomRow): RoomRow {
    if (room.status === 'playing' || room.status === 'finished') return room;
    assertRoomNotExpired(room);
    if (!room.guest_user || room.host_ready !== 1 || room.guest_ready !== 1) return room;
    if (room.host_user === room.guest_user) {
      throw new HttpError(409, 'self_game', '不能與自己開局');
    }
    const gameId = randomUUID();
    const t = now();
    const updated = tx(() => {
      // Online games always use the full standard formation (hard).
      db.prepare(`INSERT INTO games (id, mode, difficulty, rules_version, tribunal_user, seaborn_user, created_at, updated_at)
        VALUES (?, 'online', 'hard', ?, ?, ?, ?, ?)`)
        .run(gameId, RULES_VERSION, room.host_user, room.guest_user, t, t);
      db.prepare("UPDATE rooms SET status = 'playing', game_id = ?, expires_at = ? WHERE code = ?")
        .run(gameId, t + roomTtlMs, room.code);
      return getRoom(room.code) as RoomRow;
    });
    armMoveTimer(getGame(gameId) as GameRow);
    broadcastRoom(updated);
    return updated;
  }
  function resignGame(game: GameRow, userId: string): GameRow {
    const side = sideOfUser(game, userId);
    if (!side) throw new HttpError(403, 'not_participant', '你不是這場對局的參與者');
    if (game.status !== 'active') throw new HttpError(409, 'game_finished', '對局已結束');
    cancelDisconnectTimer(game.id, userId);
    // Resigning an old-rules game is allowed: it is the way to close it.
    return finishGame(game, otherSide(side), 'resign');
  }
  /** Leave a room. Waiting guest: slot freed. Waiting host: room closed.
   *  Playing participant: resigns. Spectator / finished: idempotent ok. */
  function leaveRoom(room: RoomRow, userId: string): { closed: boolean; room: RoomRow | null } {
    const isHost = room.host_user === userId;
    const isGuest = room.guest_user === userId;
    if (!isHost && !isGuest) return { closed: false, room }; // spectator leave
    if (room.status === 'playing' && room.game_id) {
      const game = getGame(room.game_id);
      if (game && game.status === 'active') resignGame(game, userId);
      return { closed: false, room: getRoom(room.code) };
    }
    if (room.status === 'finished') return { closed: false, room };
    // waiting
    if (isGuest && !isHost) {
      db.prepare('UPDATE rooms SET guest_user = NULL, guest_ready = 0, host_ready = 0 WHERE code = ?')
        .run(room.code);
      const updated = getRoom(room.code) as RoomRow;
      broadcastRoom(updated);
      return { closed: false, room: updated };
    }
    // host closes the waiting room entirely
    for (const client of clients) {
      if (client.roomCode === room.code) {
        sendTo(client, { type: 'roomClosed', code: room.code });
        client.roomCode = null;
        client.spectating = false;
      }
    }
    roomChats.delete(room.code);
    db.prepare('DELETE FROM rooms WHERE code = ?').run(room.code);
    return { closed: true, room: null };
  }

  // ---- Google binding ----
  function mergeGuestInto(guest: UserRow, target: UserRow): void {
    // Reassign everything the guest owns; saves/records/settings survive.
    // Tables with per-user uniqueness use UPDATE OR IGNORE + delete the
    // residual guest rows, so a shared game/record can never abort the merge.
    tx(() => {
      // Self-games: guest and target were opponents. An active one is
      // settled as a draw (no Elo, one record); a finished one keeps a
      // single record (handled by the OR IGNORE below).
      const selfGames = db.prepare(
        `SELECT * FROM games WHERE (tribunal_user = ? AND seaborn_user = ?)
           OR (tribunal_user = ? AND seaborn_user = ?)`)
        .all(guest.id, target.id, target.id, guest.id) as GameRow[];
      for (const g of selfGames) {
        if (g.status === 'active') {
          clearMoveTimer(g.id);
          for (const key of [...disconnectTimers.keys()]) {
            if (key.startsWith(g.id + ':')) { clearTimeout(disconnectTimers.get(key)); disconnectTimers.delete(key); }
          }
          const state = safeGameState(g);
          db.prepare(`UPDATE games SET status = 'finished', winner_side = NULL, winner_user = NULL,
            end_reason = 'merged-self-game', draw_offer_by = NULL, turn_deadline_at = NULL,
            turn_paused_remaining_ms = NULL, rated = 1, finished_at = ?, updated_at = ? WHERE id = ?`)
            .run(now(), now(), g.id);
          db.prepare("UPDATE rooms SET status = 'finished' WHERE game_id = ?").run(g.id);
          db.prepare(`INSERT OR IGNORE INTO records
            (id, user_id, game_id, result, mode, difficulty, rounds, end_reason, created_at)
            VALUES (?, ?, ?, 'draw', ?, ?, ?, 'merged-self-game', ?)`)
            .run(randomUUID(), target.id, g.id, g.mode, g.difficulty, state?.round ?? 1, now());
        }
      }
      db.prepare('UPDATE games SET tribunal_user = ? WHERE tribunal_user = ?').run(target.id, guest.id);
      db.prepare('UPDATE games SET seaborn_user = ? WHERE seaborn_user = ?').run(target.id, guest.id);
      // Rooms where both seats become the target: free the guest seat.
      db.prepare(`UPDATE rooms SET guest_user = NULL, guest_ready = 0, host_ready = 0
        WHERE status = 'waiting' AND ((host_user = ? AND guest_user = ?) OR (host_user = ? AND guest_user = ?))`)
        .run(guest.id, target.id, target.id, guest.id);
      db.prepare('UPDATE rooms SET host_user = ? WHERE host_user = ?').run(target.id, guest.id);
      db.prepare('UPDATE rooms SET guest_user = ? WHERE guest_user = ?').run(target.id, guest.id);
      db.prepare('UPDATE OR IGNORE records SET user_id = ? WHERE user_id = ?').run(target.id, guest.id);
      db.prepare('DELETE FROM records WHERE user_id = ?').run(guest.id);
      db.prepare('UPDATE sessions SET user_id = ? WHERE user_id = ?').run(target.id, guest.id);
      const guestSettings = db.prepare('SELECT json FROM settings WHERE user_id = ?').get(guest.id) as { json: string } | undefined;
      const targetSettings = db.prepare('SELECT json FROM settings WHERE user_id = ?').get(target.id) as { json: string } | undefined;
      if (guestSettings && !targetSettings) {
        db.prepare('UPDATE settings SET user_id = ? WHERE user_id = ?').run(target.id, guest.id);
      } else if (guestSettings) {
        db.prepare('DELETE FROM settings WHERE user_id = ?').run(guest.id);
      }
      for (const table of ['progress', 'user_achievements', 'mission_claims',
        'achievement_claims', 'checkins', 'user_inventory']) {
        db.prepare('UPDATE OR IGNORE ' + table + ' SET user_id = ? WHERE user_id = ?').run(target.id, guest.id);
        db.prepare('DELETE FROM ' + table + ' WHERE user_id = ?').run(guest.id);
      }
      // Campaign stars: keep the best of both accounts per stage.
      const guestStars = db.prepare('SELECT stage_id, stars, best_rounds FROM campaign_stars WHERE user_id = ?')
        .all(guest.id) as { stage_id: string; stars: number; best_rounds: number | null }[];
      for (const row of guestStars) {
        db.prepare(`INSERT INTO campaign_stars (user_id, stage_id, stars, best_rounds, updated_at)
          VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(user_id, stage_id) DO UPDATE SET
            stars = MAX(stars, excluded.stars),
            best_rounds = CASE
              WHEN best_rounds IS NULL THEN excluded.best_rounds
              WHEN excluded.best_rounds IS NULL THEN best_rounds
              ELSE MIN(best_rounds, excluded.best_rounds) END,
            updated_at = excluded.updated_at`)
          .run(target.id, row.stage_id, row.stars, row.best_rounds, now());
      }
      db.prepare('DELETE FROM campaign_stars WHERE user_id = ?').run(guest.id);
      // Wallet: balances add up; ledger rows move unless the same source
      // already paid the target (then the guest row is residual).
      const guestWallet = ensureWallet(guest.id);
      ensureWallet(target.id);
      // Ledger rows whose source already paid the target are residual:
      // their amount must not be added a second time via the balance sum.
      const residual = db.prepare(
        `SELECT currency, COALESCE(SUM(amount), 0) AS total FROM wallet_ledger
         WHERE user_id = ? AND EXISTS (
           SELECT 1 FROM wallet_ledger t WHERE t.user_id = ?
             AND t.source_key = wallet_ledger.source_key AND t.currency = wallet_ledger.currency)
         GROUP BY currency`).all(guest.id, target.id) as { currency: string; total: number }[];
      const residualOf = (currency: string) =>
        residual.find((r) => r.currency === currency)?.total || 0;
      db.prepare('UPDATE wallets SET coins = coins + ?, shards = shards + ?, updated_at = ? WHERE user_id = ?')
        .run(guestWallet.coins - residualOf('coins'), guestWallet.shards - residualOf('shards'), now(), target.id);
      db.prepare('DELETE FROM wallets WHERE user_id = ?').run(guest.id);
      db.prepare('UPDATE OR IGNORE wallet_ledger SET user_id = ? WHERE user_id = ?').run(target.id, guest.id);
      db.prepare('DELETE FROM wallet_ledger WHERE user_id = ?').run(guest.id);
      // Appearance: target's choice wins; otherwise inherit the guest's.
      const guestAppearance = db.prepare('SELECT user_id FROM user_appearance WHERE user_id = ?').get(guest.id);
      const targetAppearance = db.prepare('SELECT user_id FROM user_appearance WHERE user_id = ?').get(target.id);
      if (guestAppearance && !targetAppearance) {
        db.prepare('UPDATE user_appearance SET user_id = ? WHERE user_id = ?').run(target.id, guest.id);
      } else {
        db.prepare('DELETE FROM user_appearance WHERE user_id = ?').run(guest.id);
      }
      db.prepare('DELETE FROM matchmaking WHERE user_id = ?').run(guest.id);
      db.prepare('DELETE FROM matchmaking_results WHERE user_id = ?').run(guest.id);
      db.prepare('DELETE FROM oauth_states WHERE user_id = ?').run(guest.id);
      db.prepare('DELETE FROM users WHERE id = ?').run(guest.id);
    });
  }

  async function handleGoogleCallback(code: string, state: string): Promise<UserRow> {
    if (!google) throw new HttpError(503, 'google_not_configured', 'Google 綁定尚未設定');
    const stateRow = db.prepare('SELECT user_id FROM oauth_states WHERE state_hash = ? AND expires_at > ?')
      .get(sha256(state), now()) as { user_id: string } | undefined;
    if (!stateRow) throw new HttpError(400, 'bad_state', '綁定連結已過期或無效，請重新開始綁定');
    db.prepare('DELETE FROM oauth_states WHERE state_hash = ?').run(sha256(state));
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(stateRow.user_id) as UserRow;
    const tokenRes = await fetchImpl(google.tokenUrl || 'https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code, client_id: google.clientId, client_secret: google.clientSecret,
        redirect_uri: google.redirectUri, grant_type: 'authorization_code',
      }).toString(),
    });
    if (!tokenRes.ok) throw new HttpError(502, 'google_token_failed', 'Google 驗證失敗，請重試');
    const tokenJson = await tokenRes.json() as { access_token?: string };
    if (!tokenJson.access_token) throw new HttpError(502, 'google_token_failed', 'Google 驗證失敗，請重試');
    const infoRes = await fetchImpl(google.userinfoUrl || 'https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { authorization: 'Bearer ' + tokenJson.access_token },
    });
    if (!infoRes.ok) throw new HttpError(502, 'google_userinfo_failed', '讀取 Google 帳號失敗，請重試');
    const info = await infoRes.json() as { sub?: string; name?: string; email?: string };
    if (!info.sub) throw new HttpError(502, 'google_userinfo_failed', 'Google 帳號缺少識別碼');
    if (user.google_sub && user.google_sub !== info.sub) {
      throw new HttpError(409, 'already_bound', '這個帳號已綁定另一個 Google 帳號');
    }
    const existing = db.prepare('SELECT * FROM users WHERE google_sub = ?').get(info.sub) as UserRow | undefined;
    if (existing && existing.id !== user.id) {
      mergeGuestInto(user, existing);
      return existing;
    }
    db.prepare('UPDATE users SET google_sub = ?, is_guest = 0, display_name = ?, last_login_at = ? WHERE id = ?')
      .run(info.sub, cleanDisplayName(info.name, user.display_name), now(), user.id);
    return db.prepare('SELECT * FROM users WHERE id = ?').get(user.id) as UserRow;
  }


  // ---- daily system helpers ----
  /** Mission progress is derived server-side from finished games in the
   *  period (records + per-side event analysis); clients only claim. */
  function missionProgress(userId: string, period: Period): Record<string, number> {
    const games = db.prepare(
      `SELECT g.* FROM games g JOIN records r ON r.game_id = g.id AND r.user_id = ?
       WHERE g.status = 'finished' AND g.finished_at >= ? AND g.finished_at < ?
       ORDER BY g.finished_at DESC LIMIT 200`)
      .all(userId, period.startAt, period.endAt) as GameRow[];
    const progress: Record<string, number> = {
      gamesPlayed: 0, wins: 0, onlineGames: 0, skillsUsed: 0,
      trapsInflicted: 0, captures: 0, contentClears: 0, cardsPlayed: 0,
    };
    for (const g of games) {
      if (g.mode === 'tutorial') continue;
      const qualifying = g.seq >= 4 || g.end_reason === 'content-goal'
        || (['puzzle', 'daily', 'campaign'].includes(g.mode) && g.winner_side === 'tribunal');
      if (!qualifying) continue;
      const side = sideOfUser(g, userId);
      if (!side) continue;
      progress.gamesPlayed += 1;
      if (g.winner_side === side) progress.wins += 1;
      if (g.mode === 'online') progress.onlineGames += 1;
      if (['puzzle', 'daily', 'campaign'].includes(g.mode) && g.winner_side === 'tribunal' && side === 'tribunal') {
        progress.contentClears += 1;
      }
      if (rulesCompatible(g)) {
        try {
          const mine = analyzeGameEvents(g.difficulty as Difficulty, gameEvents(g.id),
            g.setup_json ? JSON.parse(g.setup_json) as GameOptions : {})[side];
          progress.skillsUsed += mine.skills;
          progress.trapsInflicted += mine.trapsInflicted;
          progress.captures += mine.captures;
          progress.cardsPlayed += mine.cards;
        } catch { /* old/broken stream contributes nothing */ }
      }
    }
    return progress;
  }
  function missionsView(userId: string) {
    const at = now();
    const periods = { daily: dailyPeriod(at), weekly: weeklyPeriod(at) };
    const progressByPeriod = {
      daily: missionProgress(userId, periods.daily),
      weekly: missionProgress(userId, periods.weekly),
    };
    const claims = db.prepare('SELECT period_key, mission_id FROM mission_claims WHERE user_id = ?')
      .all(userId) as { period_key: string; mission_id: string }[];
    const claimed = new Set(claims.map((c) => c.period_key + '|' + c.mission_id));
    return {
      periods: {
        daily: { key: periods.daily.key, resetsAt: periods.daily.endAt },
        weekly: { key: periods.weekly.key, resetsAt: periods.weekly.endAt },
      },
      missions: MISSIONS.map((m) => {
        const progress = progressByPeriod[m.period][m.metric] || 0;
        const isClaimed = claimed.has(periods[m.period].key + '|' + m.id);
        return {
          ...m, progress, target: m.target,
          complete: progress >= m.target, claimed: isClaimed,
          claimable: progress >= m.target && !isClaimed,
          periodKey: periods[m.period].key, resetsAt: periods[m.period].endAt,
        };
      }),
    };
  }
  function ownedItemIds(userId: string): Set<string> {
    const rows = db.prepare('SELECT item_id FROM user_inventory WHERE user_id = ?').all(userId) as { item_id: string }[];
    return new Set([DEFAULT_THEME, DEFAULT_LINE_PACK, ...rows.map((r) => r.item_id)]);
  }
  function appearanceView(userId: string) {
    const row = db.prepare('SELECT theme, line_pack FROM user_appearance WHERE user_id = ?')
      .get(userId) as { theme: string; line_pack: string } | undefined;
    return {
      theme: row?.theme || DEFAULT_THEME,
      linePack: row?.line_pack || DEFAULT_LINE_PACK,
      owned: [...ownedItemIds(userId)],
    };
  }
  function checkinView(userId: string) {
    const today = taipeiDateString(now());
    const rows = db.prepare('SELECT date FROM checkins WHERE user_id = ? ORDER BY date DESC LIMIT 400')
      .all(userId) as { date: string }[];
    const dates = new Set(rows.map((r) => r.date));
    let streak = 0;
    let cursor = dates.has(today) ? today : addDays(today, -1);
    while (dates.has(cursor)) { streak += 1; cursor = addDays(cursor, -1); }
    return {
      today, checkedInToday: dates.has(today), streak,
      total: rows.length, lastDate: rows[0]?.date ?? null,
      history: rows.slice(0, 30).map((r) => r.date),
    };
  }
  function campaignView(userId: string) {
    const rows = db.prepare('SELECT stage_id, stars, best_rounds FROM campaign_stars WHERE user_id = ?')
      .all(userId) as { stage_id: string; stars: number; best_rounds: number | null }[];
    const byStage = new Map(rows.map((r) => [r.stage_id, r]));
    const stages = CAMPAIGN.map((stage) => ({
      id: stage.id, title: stage.title, brief: stage.brief, difficulty: stage.difficulty,
      stars: byStage.get(stage.id)?.stars || 0,
      bestRounds: byStage.get(stage.id)?.best_rounds ?? null,
      maxStars: 3, starReward: CAMPAIGN_STAR_REWARD,
    }));
    return {
      stages,
      totalStars: stages.reduce((a, x) => a + x.stars, 0),
      maxStars: CAMPAIGN.length * 3,
    };
  }
  function codexView(userId: string) {
    refreshAchievements(userId);
    const progress = getProgress(userId);
    const list = (key: string): string[] => Array.isArray(progress[key]) ? progress[key] as string[] : [];
    const unlocked = new Set((db.prepare('SELECT achievement_id FROM user_achievements WHERE user_id = ?')
      .all(userId) as { achievement_id: string }[]).map((r) => r.achievement_id));
    const owned = ownedItemIds(userId);
    const campaign = campaignView(userId);
    const checkin = checkinView(userId);
    // Units encountered across the player's recent games (both sides).
    const encountered = new Set<string>();
    const recent = db.prepare(
      'SELECT * FROM games WHERE tribunal_user = ? OR seaborn_user = ? ORDER BY updated_at DESC LIMIT 100')
      .all(userId, userId) as GameRow[];
    for (const g of recent) {
      const state = safeGameState(g);
      if (!state) continue;
      for (const piece of state.pieces) encountered.add(piece.side + '-' + piece.type);
    }
    const unitTypes = ['king', 'queen', 'rook', 'bishop', 'knight', 'pawn'];
    const units = (['tribunal', 'seaborn'] as Side[]).flatMap((side) =>
      unitTypes.map((type) => ({ id: side + '-' + type, side, type, encountered: encountered.has(side + '-' + type) })));
    const categories = [
      { id: 'achievements', name: '成就', owned: unlocked.size, total: ACHIEVEMENTS.length,
        items: ACHIEVEMENTS.map((a) => ({ id: a.id, name: a.name, unlocked: unlocked.has(a.id) })) },
      { id: 'puzzles', name: '殘局', owned: list('puzzles').length, total: PUZZLES.length,
        items: PUZZLES.map((q) => ({ id: q.id, name: q.title, unlocked: list('puzzles').includes(q.id) })) },
      { id: 'campaign', name: '潮汐遠征星級', owned: campaign.totalStars, total: campaign.maxStars,
        items: campaign.stages.map((x) => ({ id: x.id, name: x.title, unlocked: x.stars > 0, stars: x.stars })) },
      { id: 'themes', name: '外觀主題', owned: SHOP_ITEMS.filter((i) => i.kind === 'theme' && owned.has(i.id)).length,
        total: SHOP_ITEMS.filter((i) => i.kind === 'theme').length,
        items: SHOP_ITEMS.filter((i) => i.kind === 'theme').map((i) => ({ id: i.id, name: i.name, unlocked: owned.has(i.id) })) },
      { id: 'linePacks', name: '台詞包', owned: SHOP_ITEMS.filter((i) => i.kind === 'linePack' && owned.has(i.id)).length,
        total: SHOP_ITEMS.filter((i) => i.kind === 'linePack').length,
        items: SHOP_ITEMS.filter((i) => i.kind === 'linePack').map((i) => ({ id: i.id, name: i.name, unlocked: owned.has(i.id) })) },
      { id: 'units', name: '棋子圖鑑', owned: units.filter((u) => u.encountered).length, total: units.length,
        items: units.map((u) => ({ id: u.id, name: u.id, unlocked: u.encountered })) },
      { id: 'checkin', name: '簽到印記', owned: checkin.total, total: Math.max(checkin.total, 30),
        items: checkin.history.map((d) => ({ id: d, name: d, unlocked: true })) },
    ];
    const ownedTotal = categories.reduce((a, c) => a + Math.min(c.owned, c.total), 0);
    const grandTotal = categories.reduce((a, c) => a + c.total, 0);
    return { categories, owned: ownedTotal, total: grandTotal, percent: grandTotal ? ownedTotal / grandTotal : 0 };
  }

  // ---- HTTP plumbing ----
  function sendJson(res: ServerResponse, status: number, payload: unknown): void {
    const body = JSON.stringify(payload);
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body) });
    res.end(body);
  }
  async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > 64 * 1024) throw new HttpError(413, 'too_large', '請求太大');
      chunks.push(chunk as Buffer);
    }
    if (chunks.length === 0) return {};
    try {
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not object');
      return parsed as Record<string, unknown>;
    } catch {
      throw new HttpError(400, 'bad_json', 'JSON 格式錯誤');
    }
  }

  const MIME: Record<string, string> = {
    '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.md': 'text/markdown; charset=utf-8',
  };
  function serveStatic(res: ServerResponse, pathname: string): boolean {
    let decoded: string;
    try { decoded = decodeURIComponent(pathname); } catch { return false; }
    if (decoded.includes('\0')) return false;
    const rel = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '');
    const root = resolve(webDir);
    const filePath = resolve(root, rel);
    // path.relative containment check (a startsWith prefix check would let
    // a sibling like web-evil/ slip through).
    const relToRoot = relative(root, filePath);
    if (!relToRoot || relToRoot.startsWith('..' + sep) || relToRoot === '..'
      || relToRoot.startsWith('/') || !existsSync(filePath) || !statSync(filePath).isFile()) return false;
    // Symlinks inside web/ must not escape the root either.
    const realRel = relative(realpathSync(root), realpathSync(filePath));
    if (!realRel || realRel.startsWith('..' + sep) || realRel === '..') return false;
    const body = readFileSync(filePath);
    res.writeHead(200, { 'content-type': MIME[extname(filePath)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(body);
    return true;
  }

  /** Settings whitelist: unknown keys / wrong types are rejected, never stored. */
  function validateSettings(raw: unknown): Record<string, unknown> {
    if (raw === undefined) return {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new HttpError(400, 'bad_settings', '設定格式錯誤');
    }
    const boolKeys = ['hints', 'lines', 'anim', 'sound'];
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
      if (boolKeys.includes(key)) {
        if (typeof value !== 'boolean') throw new HttpError(400, 'bad_settings', '設定 ' + key + ' 必須是布林值');
        out[key] = value;
      } else if (key === 'difficulty') {
        if (!DIFFICULTIES.includes(value as Difficulty)) {
          throw new HttpError(400, 'bad_settings', '設定 difficulty 不合法');
        }
        out[key] = value;
      } else if (key === 'volume') {
        if (typeof value !== 'number' || value < 0 || value > 1) {
          throw new HttpError(400, 'bad_settings', '設定 volume 必須介於 0 與 1');
        }
        out[key] = value;
      } else {
        throw new HttpError(400, 'bad_settings', '未知設定：' + key);
      }
    }
    return out;
  }

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url || '/', 'http://localhost');
    const path = url.pathname;
    const method = req.method || 'GET';
    const ip = req.socket.remoteAddress || 'unknown';

    if (path === '/healthz') {
      db.prepare('SELECT 1').get();
      return sendJson(res, 200, { ok: true, rulesVersion: RULES_VERSION, time: now() });
    }
    if (!path.startsWith('/api/')) {
      if (method === 'GET' && serveStatic(res, path)) return;
      throw new HttpError(404, 'not_found', '找不到頁面');
    }

    // --- auth ---
    if (path === '/api/guest' && method === 'POST') {
      rateLimit('guest:' + ip, 120, 60_000);
      const body = await readJson(req);
      const name = cleanDisplayName(body.displayName);
      const id = randomUUID();
      db.prepare('INSERT INTO users (id, display_name, is_guest, created_at, last_login_at) VALUES (?, ?, 1, ?, ?)')
        .run(id, name, now(), now());
      const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow;
      return sendJson(res, 201, { token: createSession(id), user: publicUser(user) });
    }
    if (path === '/api/auth/google/status' && method === 'GET') {
      return sendJson(res, 200, { configured: !!google });
    }
    if (path === '/api/auth/google/callback' && method === 'GET') {
      const code = url.searchParams.get('code') || '';
      const state = url.searchParams.get('state') || '';
      if (!code || !state) throw new HttpError(400, 'bad_callback', 'Google 回呼缺少參數');
      const user = await handleGoogleCallback(code, state);
      if ((req.headers.accept || '').includes('application/json')) {
        return sendJson(res, 200, { bound: true, user: publicUser(user) });
      }
      res.writeHead(302, { location: '/?bound=1' });
      res.end();
      return;
    }

    const user = authUser(req);

    if (path === '/api/me' && method === 'GET') return sendJson(res, 200, { user: publicUser(user) });
    if (path === '/api/logout' && method === 'POST') {
      const token = (req.headers.authorization || '').slice(7);
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
      return sendJson(res, 200, { ok: true });
    }
    if (path === '/api/auth/google/start' && method === 'POST') {
      if (!google) throw new HttpError(503, 'google_not_configured', 'Google 綁定尚未設定：部署時需設定 GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET / GOOGLE_REDIRECT_URI');
      const state = newToken();
      db.prepare('INSERT INTO oauth_states (state_hash, user_id, expires_at) VALUES (?, ?, ?)')
        .run(sha256(state), user.id, now() + 10 * 60_000);
      const auth = new URL(google.authUrl || 'https://accounts.google.com/o/oauth2/v2/auth');
      auth.searchParams.set('client_id', google.clientId);
      auth.searchParams.set('redirect_uri', google.redirectUri);
      auth.searchParams.set('response_type', 'code');
      auth.searchParams.set('scope', 'openid profile email');
      auth.searchParams.set('state', state);
      return sendJson(res, 200, { url: auth.toString() });
    }
    if (path === '/api/settings' && method === 'GET') {
      const row = db.prepare('SELECT json FROM settings WHERE user_id = ?').get(user.id) as { json: string } | undefined;
      return sendJson(res, 200, { settings: row ? JSON.parse(row.json) : {} });
    }
    if (path === '/api/settings' && method === 'PUT') {
      const body = await readJson(req);
      const settings = validateSettings(body.settings);
      db.prepare('INSERT INTO settings (user_id, json) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET json = excluded.json')
        .run(user.id, JSON.stringify(settings));
      return sendJson(res, 200, { ok: true, settings });
    }

    // --- solo cloud saves ---
    if (path === '/api/games' && method === 'POST') {
      rateLimit('games:' + user.id, 120, 60_000);
      const body = await readJson(req);
      let difficulty = DIFFICULTIES.includes(body.difficulty as Difficulty) ? body.difficulty as Difficulty : 'normal';
      let mode = 'solo';
      let contentId: string | null = null;
      let gameOptions: GameOptions = body.cards === true ? { cards: true, seed: Math.floor(Math.random() * 1e9) } : {};
      // Content is resolved server-side; clients never supply raw setups.
      if (typeof body.content === 'string') {
        const [kind, id] = body.content.split(':');
        if (kind === 'puzzle') {
          const puzzle = PUZZLES.find((q) => q.id === id);
          if (!puzzle) throw new HttpError(404, 'content_not_found', '找不到這個殘局');
          difficulty = puzzle.difficulty; gameOptions = puzzle.options; mode = 'puzzle'; contentId = body.content;
        } else if (kind === 'campaign') {
          const stage = CAMPAIGN.find((q) => q.id === id);
          if (!stage) throw new HttpError(404, 'content_not_found', '找不到這個關卡');
          difficulty = stage.difficulty; gameOptions = stage.options; mode = 'campaign'; contentId = body.content;
        } else if (kind === 'daily') {
          // Only today +/- 1 day (timezone tolerance); farming past/future
          // daily challenges is rejected. 'daily:today' is the frontend alias.
          const today = new Date().toISOString().slice(0, 10);
          let date = today;
          if (id && id !== 'today') {
            if (!/^\d{4}-\d{2}-\d{2}$/.test(id)) {
              throw new HttpError(400, 'bad_daily_date', '每日挑戰日期格式錯誤');
            }
            const parsed = new Date(id + 'T00:00:00Z');
            if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== id) {
              throw new HttpError(400, 'bad_daily_date', '每日挑戰日期不合法');
            }
            const diffDays = Math.round(
              (parsed.getTime() - new Date(today + 'T00:00:00Z').getTime()) / 86400_000);
            if (Math.abs(diffDays) > 1) {
              throw new HttpError(400, 'daily_out_of_range', '每日挑戰只能玩今天前後一天');
            }
            date = id;
          }
          const daily = dailyChallenge(date);
          const puzzle = PUZZLES.find((q) => q.id === daily.puzzleId) as typeof PUZZLES[number];
          difficulty = daily.difficulty; gameOptions = puzzle.options; mode = 'daily'; contentId = 'daily:' + date;
        } else if (kind === 'tutorial') {
          difficulty = TUTORIAL.difficulty; gameOptions = TUTORIAL.options; mode = 'tutorial'; contentId = 'tutorial:tutorial';
        } else {
          throw new HttpError(400, 'bad_content', '未知的內容種類');
        }
      }
      const id = randomUUID();
      const t = now();
      db.prepare(`INSERT INTO games (id, mode, difficulty, rules_version, tribunal_user, seaborn_user, created_at, updated_at, setup_json, content_id)
        VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?)`)
        .run(id, mode, difficulty, RULES_VERSION, user.id, t, t, JSON.stringify(gameOptions), contentId);
      return sendJson(res, 201, { game: gameView(getGame(id) as GameRow, user.id) });
    }
    if (path === '/api/games' && method === 'GET') {
      const rows = db.prepare(
        'SELECT * FROM games WHERE tribunal_user = ? OR seaborn_user = ? ORDER BY updated_at DESC LIMIT 50',
      ).all(user.id, user.id) as GameRow[];
      return sendJson(res, 200, {
        games: rows.map((g) => ({
          id: g.id, mode: g.mode, difficulty: g.difficulty, status: g.status, seq: g.seq,
          yourSide: sideOfUser(g, user.id), winnerSide: g.winner_side, endReason: g.end_reason,
          rulesVersion: g.rules_version, compatible: rulesCompatible(g),
          updatedAt: g.updated_at,
        })),
      });
    }
    const gameMatch = path.match(/^\/api\/games\/([0-9a-f-]{36})(\/(events|resign|replay|undo))?$/);
    if (gameMatch) {
      const game = getGame(gameMatch[1]);
      if (!game || !sideOfUser(game, user.id)) throw new HttpError(404, 'game_not_found', '找不到這場棋局');
      const action = gameMatch[3];
      if (!action && method === 'GET') {
        // HTTP refresh counts as presence: cancels disconnect grace and
        // resumes a paused move clock (see clock priority in timers).
        const fresh = notePresence(game, user.id);
        return sendJson(res, 200, { game: gameView(fresh, user.id) });
      }
      if (!action && method === 'DELETE') {
        if (game.mode === 'online') throw new HttpError(403, 'cannot_delete', '連線對局不能刪除');
        tx(() => {
          db.prepare('DELETE FROM moves WHERE game_id = ?').run(game.id);
          db.prepare('DELETE FROM records WHERE game_id = ?').run(game.id);
          db.prepare('DELETE FROM games WHERE id = ?').run(game.id);
        });
        stateCache.delete(game.id);
        clearMoveTimer(game.id);
        for (const key of [...disconnectTimers.keys()]) {
          if (key.startsWith(game.id + ':')) { clearTimeout(disconnectTimers.get(key)); disconnectTimers.delete(key); }
        }
        return sendJson(res, 200, { ok: true });
      }
      if (action === 'events' && method === 'POST') {
        const body = await readJson(req);
        const updated = submitEvent(game, user.id, body.seq, body.event);
        return sendJson(res, 200, { game: gameView(updated, user.id) });
      }
      if (action === 'resign' && method === 'POST') {
        const updated = resignGame(game, user.id);
        return sendJson(res, 200, { game: gameView(updated, user.id) });
      }
      if (action === 'undo' && method === 'POST') {
        if (game.mode === 'online') throw new HttpError(403, 'cannot_undo', '連線對局不能悔棋');
        if (game.status !== 'active') throw new HttpError(409, 'game_finished', '對局已結束');
        assertRulesCompatible(game);
        const events = gameEvents(game.id);
        // Roll back to the start of the player's last turn (their last move).
        let cut = -1;
        for (let i = events.length - 1; i >= 0; i--) {
          const ev = events[i];
          if (ev.kind === 'move' && ev.pieceId.startsWith('tribunal-')) { cut = i; break; }
        }
        if (cut < 0) throw new HttpError(409, 'nothing_to_undo', '沒有可悔的棋');
        tx(() => {
          db.prepare('DELETE FROM moves WHERE game_id = ? AND seq >= ?').run(game.id, cut);
          db.prepare('UPDATE games SET seq = ?, updated_at = ?, draw_offer_by = NULL WHERE id = ?')
            .run(cut, now(), game.id);
          onCommit(() => stateCache.delete(game.id));
        });
        return sendJson(res, 200, { game: gameView(getGame(game.id) as GameRow, user.id) });
      }
      if (action === 'replay' && method === 'GET') {
        // Read-only replay is always available, even for old-rules games
        // whose event stream no longer replays (finalState then null).
        const events = gameEvents(game.id);
        const compatible = rulesCompatible(game);
        const rawFinal = compatible ? gameState(game) : safeGameState(game);
        return sendJson(res, 200, {
          gameId: game.id, mode: game.mode, difficulty: game.difficulty,
          rulesVersion: game.rules_version, compatible, readOnly: !compatible,
          winnerSide: game.winner_side,
          endReason: game.end_reason, events,
          options: game.setup_json ? JSON.parse(game.setup_json) : {},
          finalState: rawFinal && game.status === 'finished'
            ? { ...rawFinal, phase: 'over', winner: game.winner_side, endReason: game.end_reason }
            : rawFinal,
        });
      }
    }
    if (path === '/api/records' && method === 'GET') {
      const rows = db.prepare('SELECT * FROM records WHERE user_id = ? ORDER BY created_at DESC LIMIT 100').all(user.id) as Record<string, unknown>[];
      const wins = rows.filter((r) => r.result === 'win').length;
      return sendJson(res, 200, {
        summary: { total: rows.length, wins, losses: rows.filter((r) => r.result === 'loss').length, draws: rows.filter((r) => r.result === 'draw').length },
        records: rows.map((r) => ({
          gameId: r.game_id, result: r.result, mode: r.mode, difficulty: r.difficulty,
          rounds: r.rounds, endReason: r.end_reason, createdAt: r.created_at,
        })),
      });
    }


    // --- content / progress / achievements / stats / leaderboard ---
    if (path === '/api/content' && method === 'GET') {
      const today = new Date().toISOString().slice(0, 10);
      return sendJson(res, 200, {
        puzzles: PUZZLES.map((q) => ({ id: q.id, title: q.title, brief: q.brief, goalLabel: q.goalLabel, maxRounds: q.maxRounds, difficulty: q.difficulty })),
        campaign: campaignView(user.id).stages,
        tutorial: { title: TUTORIAL.title, steps: TUTORIAL.steps },
        daily: dailyChallenge(today),
        progress: getProgress(user.id),
      });
    }
    if (path === '/api/progress' && method === 'GET') {
      return sendJson(res, 200, { progress: getProgress(user.id) });
    }
    if (path === '/api/achievements' && method === 'GET') {
      refreshAchievements(user.id);
      const rows = db.prepare('SELECT achievement_id, unlocked_at FROM user_achievements WHERE user_id = ?').all(user.id) as { achievement_id: string; unlocked_at: number }[];
      const unlocked = new Map(rows.map((r) => [r.achievement_id, r.unlocked_at]));
      const claimRows = db.prepare('SELECT achievement_id, claimed_at FROM achievement_claims WHERE user_id = ?')
        .all(user.id) as { achievement_id: string; claimed_at: number }[];
      const claimed = new Map(claimRows.map((r) => [r.achievement_id, r.claimed_at]));
      return sendJson(res, 200, {
        achievements: ACHIEVEMENTS.map((a) => ({
          ...a, unlockedAt: unlocked.get(a.id) ?? null,
          claimedAt: claimed.get(a.id) ?? null,
          claimable: unlocked.has(a.id) && !claimed.has(a.id),
        })),
      });
    }
    const achievementClaim = path.match(/^\/api\/achievements\/([a-z0-9-]+)\/claim$/);
    if (achievementClaim && method === 'POST') {
      rateLimit('claim:' + user.id, 60, 60_000);
      const def = ACHIEVEMENTS.find((a) => a.id === achievementClaim[1]);
      if (!def) throw new HttpError(404, 'achievement_not_found', '找不到這個成就');
      refreshAchievements(user.id);
      const unlockedRow = db.prepare('SELECT achievement_id FROM user_achievements WHERE user_id = ? AND achievement_id = ?')
        .get(user.id, def.id);
      if (!unlockedRow) throw new HttpError(409, 'achievement_locked', '成就尚未解鎖');
      tx(() => {
        const info = db.prepare('INSERT OR IGNORE INTO achievement_claims (user_id, achievement_id, claimed_at) VALUES (?, ?, ?)')
          .run(user.id, def.id, now());
        if (Number(info.changes) === 0) throw new HttpError(409, 'already_claimed', '獎勵已領取');
        creditWallet(user.id, def.reward, 'achievement:' + def.id, 'achievement');
      });
      return sendJson(res, 200, { ok: true, reward: def.reward, wallet: walletView(user.id) });
    }
    if (path === '/api/stats' && method === 'GET') {
      const records = db.prepare('SELECT * FROM records WHERE user_id = ?').all(user.id) as Record<string, unknown>[];
      const byMode: Record<string, { total: number; wins: number }> = {};
      for (const r of records) {
        const m = String(r.mode);
        byMode[m] = byMode[m] || { total: 0, wins: 0 };
        byMode[m].total += 1;
        if (r.result === 'win') byMode[m].wins += 1;
      }
      const skillRows = db.prepare(
        `SELECT m.event_json FROM moves m JOIN games g ON g.id = m.game_id
         WHERE m.actor_user = ? AND m.event_json LIKE '%"skill"%' LIMIT 5000`,
      ).all(user.id) as { event_json: string }[];
      const skillUse: Record<string, number> = {};
      for (const row of skillRows) {
        try {
          const ev = JSON.parse(row.event_json) as { pieceId?: string };
          const type = (ev.pieceId || '').split('-')[1] || 'unknown';
          skillUse[type] = (skillUse[type] || 0) + 1;
        } catch { /* ignore */ }
      }
      const wins = records.filter((r) => r.result === 'win').length;
      return sendJson(res, 200, {
        rating: user.rating ?? 1200,
        total: records.length, wins,
        losses: records.filter((r) => r.result === 'loss').length,
        draws: records.filter((r) => r.result === 'draw').length,
        winRate: records.length ? wins / records.length : 0,
        avgRounds: records.length ? records.reduce((a, r) => a + Number(r.rounds), 0) / records.length : 0,
        byMode, skillUse,
        progress: getProgress(user.id),
      });
    }
    if (path === '/api/leaderboard' && method === 'GET') {
      const rows = db.prepare(
        `SELECT u.display_name, u.rating,
           (SELECT COUNT(*) FROM records r WHERE r.user_id = u.id AND r.mode = 'online' AND r.result = 'win') AS wins,
           (SELECT COUNT(*) FROM records r WHERE r.user_id = u.id AND r.mode = 'online') AS games
         FROM users u ORDER BY u.rating DESC LIMIT 50`,
      ).all() as Record<string, unknown>[];
      return sendJson(res, 200, {
        leaderboard: rows.map((r) => ({ displayName: r.display_name, rating: r.rating, wins: r.wins, games: r.games })),
      });
    }


    // --- daily system: wallet / missions / checkin / shop / appearance ---
    if (path === '/api/wallet' && method === 'GET') {
      return sendJson(res, 200, { wallet: walletView(user.id) });
    }
    if (path === '/api/missions' && method === 'GET') {
      return sendJson(res, 200, missionsView(user.id));
    }
    const missionClaim = path.match(/^\/api\/missions\/([a-z0-9-]+)\/claim$/);
    if (missionClaim && method === 'POST') {
      rateLimit('claim:' + user.id, 60, 60_000);
      const def: MissionDef | undefined = MISSIONS.find((m) => m.id === missionClaim[1]);
      if (!def) throw new HttpError(404, 'mission_not_found', '找不到這個任務');
      const period = def.period === 'daily' ? dailyPeriod(now()) : weeklyPeriod(now());
      const progress = missionProgress(user.id, period)[def.metric] || 0;
      if (progress < def.target) {
        throw new HttpError(409, 'mission_incomplete', '任務尚未完成（' + progress + '/' + def.target + '）');
      }
      tx(() => {
        const info = db.prepare('INSERT OR IGNORE INTO mission_claims (user_id, period_key, mission_id, claimed_at) VALUES (?, ?, ?, ?)')
          .run(user.id, period.key, def.id, now());
        if (Number(info.changes) === 0) throw new HttpError(409, 'already_claimed', '獎勵已領取');
        creditWallet(user.id, def.reward, 'mission:' + period.key + ':' + def.id, 'mission');
      });
      return sendJson(res, 200, { ok: true, reward: def.reward, wallet: walletView(user.id), missions: missionsView(user.id) });
    }
    if (path === '/api/checkin' && method === 'GET') {
      return sendJson(res, 200, { checkin: checkinView(user.id) });
    }
    if (path === '/api/checkin' && method === 'POST') {
      rateLimit('checkin:' + user.id, 30, 60_000);
      // Date is server-side (Asia/Taipei); a repeat check-in the same day
      // is idempotent and never double-counts the streak. Check-in grants
      // a stamp/streak only — currency stays play-earned by design.
      const today = taipeiDateString(now());
      const info = db.prepare('INSERT OR IGNORE INTO checkins (user_id, date, created_at) VALUES (?, ?, ?)')
        .run(user.id, today, now());
      return sendJson(res, 200, {
        ok: true, alreadyCheckedIn: Number(info.changes) === 0,
        checkin: checkinView(user.id),
      });
    }
    if (path === '/api/shop' && method === 'GET') {
      const owned = ownedItemIds(user.id);
      return sendJson(res, 200, {
        wallet: walletView(user.id), appearance: appearanceView(user.id),
        items: SHOP_ITEMS.map((item) => ({ ...item, owned: owned.has(item.id) })),
      });
    }
    const purchase = path.match(/^\/api\/shop\/([a-z0-9-]+)\/purchase$/);
    if (purchase && method === 'POST') {
      rateLimit('shop:' + user.id, 60, 60_000);
      const item = SHOP_ITEMS.find((i) => i.id === purchase[1]);
      if (!item) throw new HttpError(404, 'item_not_found', '找不到這個商品');
      if (ownedItemIds(user.id).has(item.id)) {
        throw new HttpError(409, 'already_owned', '已經擁有這個外觀');
      }
      tx(() => {
        debitWallet(user.id, item.price, 'shop:' + item.id, 'shop-purchase');
        db.prepare('INSERT INTO user_inventory (user_id, item_id, acquired_at) VALUES (?, ?, ?)')
          .run(user.id, item.id, now());
      });
      return sendJson(res, 200, { ok: true, item, wallet: walletView(user.id), appearance: appearanceView(user.id) });
    }
    if (path === '/api/appearance' && method === 'GET') {
      return sendJson(res, 200, { appearance: appearanceView(user.id) });
    }
    if (path === '/api/appearance' && method === 'PUT') {
      rateLimit('appearance:' + user.id, 60, 60_000);
      const body = await readJson(req);
      const current = appearanceView(user.id);
      const owned = ownedItemIds(user.id);
      let theme = current.theme;
      let linePack = current.linePack;
      if (body.theme !== undefined) {
        const item = SHOP_ITEMS.find((i) => i.id === body.theme && i.kind === 'theme');
        if (!item) throw new HttpError(400, 'bad_appearance', '未知的主題');
        if (!owned.has(item.id)) throw new HttpError(403, 'not_owned', '尚未擁有這個主題');
        theme = item.id;
      }
      if (body.linePack !== undefined) {
        const item = SHOP_ITEMS.find((i) => i.id === body.linePack && i.kind === 'linePack');
        if (!item) throw new HttpError(400, 'bad_appearance', '未知的台詞包');
        if (!owned.has(item.id)) throw new HttpError(403, 'not_owned', '尚未擁有這個台詞包');
        linePack = item.id;
      }
      db.prepare(`INSERT INTO user_appearance (user_id, theme, line_pack, updated_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET theme = excluded.theme, line_pack = excluded.line_pack,
          updated_at = excluded.updated_at`)
        .run(user.id, theme, linePack, now());
      return sendJson(res, 200, { appearance: appearanceView(user.id) });
    }
    if (path === '/api/campaign' && method === 'GET') {
      return sendJson(res, 200, { campaign: campaignView(user.id) });
    }
    if (path === '/api/codex' && method === 'GET') {
      return sendJson(res, 200, { codex: codexView(user.id) });
    }

    // --- matchmaking ---
    // Queue entries live by heartbeat: POST queues, GET (poll) refreshes
    // last_seen_at; entries silent for matchmakingTtlMs are purged and can
    // never be matched. Rating window starts at +/-200 and widens by 100
    // per 10s the waiting player has waited (cap 1000). fillAi semantics:
    // try a human match first; only when nobody is in window, start an AI
    // game immediately and leave the queue. GET returns only the room of
    // the caller's current queue attempt (matchmaking_results), never an
    // older invite/match room.
    if (path === '/api/matchmaking' && (method === 'POST' || method === 'GET' || method === 'DELETE')) {
      const purgeStaleQueue = () => {
        db.prepare('DELETE FROM matchmaking WHERE COALESCE(last_seen_at, created_at) < ?')
          .run(now() - matchmakingTtlMs);
      };
      const activeOnlineGame = (uid: string) => db.prepare(
        `SELECT id FROM games WHERE mode = 'online' AND status = 'active'
         AND (tribunal_user = ? OR seaborn_user = ?) LIMIT 1`).get(uid, uid);
      if (method === 'DELETE') {
        db.prepare('DELETE FROM matchmaking WHERE user_id = ?').run(user.id);
        return sendJson(res, 200, { ok: true });
      }
      if (method === 'GET') {
        purgeStaleQueue();
        const mine = db.prepare('SELECT * FROM matchmaking WHERE user_id = ?').get(user.id) as
          { created_at: number } | undefined;
        if (mine) {
          db.prepare('UPDATE matchmaking SET last_seen_at = ? WHERE user_id = ?').run(now(), user.id);
        }
        const result = db.prepare('SELECT * FROM matchmaking_results WHERE user_id = ?').get(user.id) as
          { room_code: string; game_id: string } | undefined;
        const room = result ? getRoom(result.room_code) : null;
        const game = result ? getGame(result.game_id) : null;
        // Polling the matched game is also a presence heartbeat.
        const freshGame = game ? notePresence(game, user.id) : null;
        return sendJson(res, 200, {
          waiting: !!mine,
          room: room ? roomView(room, user.id) : null,
          game: freshGame ? gameView(freshGame, user.id) : null,
        });
      }
      // POST: queue / re-heartbeat / fillAi
      rateLimit('matchmaking:' + user.id, 60, 60_000);
      const body = await readJson(req);
      const fillAi = body.fillAi === true;
      if (activeOnlineGame(user.id)) {
        throw new HttpError(409, 'already_in_game', '已有進行中的連線對局，不能再排隊');
      }
      purgeStaleQueue();
      const rating = user.rating ?? 1200;
      const myEntry = db.prepare('SELECT * FROM matchmaking WHERE user_id = ?').get(user.id) as
        { created_at: number } | undefined;
      const candidates = db.prepare(
        `SELECT m.user_id, m.created_at, u.rating AS rating
         FROM matchmaking m JOIN users u ON u.id = m.user_id
         WHERE m.user_id != ? ORDER BY m.created_at ASC`)
        .all(user.id) as { user_id: string; rating: number; created_at: number }[];
      let waiting: { user_id: string; rating: number; created_at: number } | undefined;
      for (const cand of candidates) {
        if (activeOnlineGame(cand.user_id)) {
          db.prepare('DELETE FROM matchmaking WHERE user_id = ?').run(cand.user_id);
          continue;
        }
        const waitedMs = Math.max(now() - cand.created_at, myEntry ? now() - myEntry.created_at : 0);
        const window = Math.min(1000, 200 + Math.floor(waitedMs / 10_000) * 100);
        if (Math.abs(cand.rating - rating) <= window) { waiting = cand; break; }
      }
      if (waiting) {
        const opponent = waiting;
        let code = roomCode();
        while (getRoom(code)) code = roomCode();
        const gameId = randomUUID();
        const t = now();
        // The player who waited longer hosts (tribunal); a fresh queuer
        // matching a waiting player therefore plays seaborn.
        const hostId = myEntry && myEntry.created_at < opponent.created_at ? user.id : opponent.user_id;
        const guestId = hostId === user.id ? opponent.user_id : user.id;
        tx(() => {
          db.prepare('DELETE FROM matchmaking WHERE user_id IN (?, ?)').run(user.id, opponent.user_id);
          db.prepare(`INSERT INTO games (id, mode, difficulty, rules_version, tribunal_user, seaborn_user, created_at, updated_at)
            VALUES (?, 'online', 'hard', ?, ?, ?, ?, ?)`).run(gameId, RULES_VERSION, hostId, guestId, t, t);
          db.prepare(`INSERT INTO rooms (code, host_user, guest_user, game_id, status, host_ready, guest_ready, created_at, expires_at)
            VALUES (?, ?, ?, ?, 'playing', 1, 1, ?, ?)`).run(code, hostId, guestId, gameId, t, t + roomTtlMs);
          for (const uid of [user.id, opponent.user_id]) {
            db.prepare(`INSERT INTO matchmaking_results (user_id, room_code, game_id, created_at) VALUES (?, ?, ?, ?)
              ON CONFLICT(user_id) DO UPDATE SET room_code = excluded.room_code,
                game_id = excluded.game_id, created_at = excluded.created_at`)
              .run(uid, code, gameId, t);
          }
        });
        armMoveTimer(getGame(gameId) as GameRow);
        const room = getRoom(code) as RoomRow;
        broadcastRoom(room);
        return sendJson(res, 200, { matched: true, room: roomView(room, user.id), game: gameView(getGame(gameId) as GameRow, user.id) });
      }
      if (fillAi) {
        db.prepare('DELETE FROM matchmaking WHERE user_id = ?').run(user.id);
        db.prepare('DELETE FROM matchmaking_results WHERE user_id = ?').run(user.id);
        const id = randomUUID();
        const t = now();
        db.prepare(`INSERT INTO games (id, mode, difficulty, rules_version, tribunal_user, seaborn_user, created_at, updated_at)
          VALUES (?, 'solo', 'hard', ?, ?, NULL, ?, ?)`).run(id, RULES_VERSION, user.id, t, t);
        return sendJson(res, 200, { matched: true, aiFill: true, game: gameView(getGame(id) as GameRow, user.id) });
      }
      // Queue (or heartbeat): keep the original created_at so wait time and
      // rating-window widening are not reset by re-POSTing.
      db.prepare('DELETE FROM matchmaking_results WHERE user_id = ?').run(user.id);
      db.prepare(`INSERT INTO matchmaking (user_id, rating, fill_ai, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET rating = excluded.rating, fill_ai = excluded.fill_ai,
          last_seen_at = excluded.last_seen_at`)
        .run(user.id, rating, fillAi ? 1 : 0, now(), now());
      return sendJson(res, 202, { matched: false, waiting: true, queueTtlMs: matchmakingTtlMs });
    }

    // --- rooms ---
    if (path === '/api/rooms' && method === 'POST') {
      rateLimit('rooms:' + user.id, 60, 60_000);
      let code = roomCode();
      while (getRoom(code)) code = roomCode();
      db.prepare('INSERT INTO rooms (code, host_user, created_at, expires_at) VALUES (?, ?, ?, ?)')
        .run(code, user.id, now(), now() + roomTtlMs);
      const room = getRoom(code) as RoomRow;
      return sendJson(res, 201, { room: roomView(room, user.id) });
    }
    const roomMatch = path.match(/^\/api\/rooms\/([A-Za-z0-9]{4,16})(\/(join|ready|leave|draw-offer|draw-accept|draw-decline|spectate))?$/);
    if (roomMatch) {
      const action = roomMatch[3];
      if (action === 'spectate' && method === 'GET') spectateRateLimit(ip, user.id);
      if (action === 'join' && method === 'POST') {
        rateLimit('join:' + ip, 120, 60_000);
        rateLimit('join-user:' + user.id, 60, 60_000);
      }
      const room = getRoom(roomMatch[1]);
      if (!room) throw new HttpError(404, 'room_not_found', '房間碼不存在或已過期');
      if (!action && method === 'GET') {
        requireRoomParticipant(room, user.id);
        assertRoomNotExpired(room);
        const game = room.game_id ? getGame(room.game_id) : null;
        const freshGame = game ? notePresence(game, user.id) : null;
        return sendJson(res, 200, { room: roomView(room, user.id), game: freshGame ? gameView(freshGame, user.id) : null });
      }
      if (action === 'spectate' && method === 'GET') {
        assertSpectatable(room);
        const game = room.game_id ? getGame(room.game_id) : null;
        return sendJson(res, 200, {
          room: roomView(room, user.id), spectating: true,
          game: game ? gameView(game, user.id) : null,
          chat: roomChats.get(room.code)?.entries || [],
        });
      }
      if (action === 'join' && method === 'POST') {
        assertRoomNotExpired(room);
        if (room.host_user === user.id) return sendJson(res, 200, { room: roomView(room, user.id) });
        if (room.status !== 'waiting' || room.guest_user) throw new HttpError(409, 'room_full', '房間已滿或已開局');
        db.prepare('UPDATE rooms SET guest_user = ?, guest_ready = 0, host_ready = 0 WHERE code = ?')
          .run(user.id, room.code);
        const updated = getRoom(room.code) as RoomRow;
        broadcastRoom(updated);
        return sendJson(res, 200, { room: roomView(updated, user.id) });
      }
      if (action === 'leave' && method === 'POST') {
        const result = leaveRoom(room, user.id);
        return sendJson(res, 200, {
          ok: true, closed: result.closed,
          room: result.room ? roomView(result.room, user.id) : null,
          game: result.room?.game_id
            ? gameView(getGame(result.room.game_id) as GameRow, user.id) : null,
        });
      }
      requireRoomParticipant(room, user.id);
      if (action === 'ready' && method === 'POST') {
        assertRoomNotExpired(room);
        if (room.status === 'finished') throw new HttpError(409, 'room_finished', '房間已結束');
        if (room.host_user === user.id) db.prepare('UPDATE rooms SET host_ready = 1 WHERE code = ?').run(room.code);
        else db.prepare('UPDATE rooms SET guest_ready = 1 WHERE code = ?').run(room.code);
        const updated = maybeStartRoom(getRoom(room.code) as RoomRow);
        broadcastRoom(updated);
        const game = updated.game_id ? getGame(updated.game_id) : null;
        return sendJson(res, 200, { room: roomView(updated, user.id), game: game ? gameView(game, user.id) : null });
      }
      if (action && action.startsWith('draw') && method === 'POST') {
        assertRoomNotExpired(room);
        const game = room.game_id ? getGame(room.game_id) : null;
        if (!game || game.status !== 'active') throw new HttpError(409, 'no_active_game', '沒有進行中的對局');
        assertRulesCompatible(game);
        if (action === 'draw-offer') {
          if (game.draw_offer_by && game.draw_offer_by !== user.id) {
            throw new HttpError(409, 'draw_offer_pending', '對方已提出求和，請接受或拒絕');
          }
          db.prepare('UPDATE games SET draw_offer_by = ? WHERE id = ?').run(user.id, game.id);
        } else if (action === 'draw-accept') {
          if (!game.draw_offer_by || game.draw_offer_by === user.id) {
            throw new HttpError(409, 'no_draw_offer', '對方尚未提出求和');
          }
          const finished = finishGame(game, null, 'draw');
          return sendJson(res, 200, { room: roomView(getRoom(room.code) as RoomRow, user.id), game: gameView(finished, user.id) });
        } else {
          if (!game.draw_offer_by || game.draw_offer_by === user.id) {
            throw new HttpError(409, 'no_draw_offer', '對方尚未提出求和');
          }
          db.prepare('UPDATE games SET draw_offer_by = NULL WHERE id = ?').run(game.id);
        }
        const updatedGame = getGame(game.id) as GameRow;
        broadcastGame(updatedGame);
        return sendJson(res, 200, { room: roomView(room, user.id), game: gameView(updatedGame, user.id) });
      }
    }

    throw new HttpError(404, 'not_found', '找不到這個 API');
  }

  // ---- WebSocket protocol ----
  /** Detach a client from its current room: update old-room presence and,
   *  if it was a player in an active game with no other socket left, start
   *  that game's disconnect grace (which pauses the move clock). */
  function detachFromRoom(client: Client): void {
    const oldCode = client.roomCode;
    if (!oldCode) return;
    const wasSpectating = client.spectating;
    client.roomCode = null;
    client.spectating = false;
    const oldRoom = getRoom(oldCode);
    if (!oldRoom) return;
    const stillConnected = [...clients].some(
      (c) => c !== client && c.userId === client.userId && c.roomCode === oldCode && !c.spectating);
    if (!wasSpectating && !stillConnected && oldRoom.game_id) {
      const game = getGame(oldRoom.game_id);
      if (game && game.status === 'active') armDisconnectTimer(game, client.userId);
    }
    broadcastRoom(oldRoom);
  }
  function handleWsMessage(client: Client, text: string): void {
    try {
      rateLimit('ws-msg:' + client.userId, wsMessageLimitPerMinute, 60_000);
    } catch {
      sendTo(client, { type: 'error', code: 'rate_limited', message: '訊息太頻繁，連線已關閉', status: 429 });
      client.ws.close();
      return;
    }
    let msg: Record<string, unknown>;
    try { msg = JSON.parse(text) as Record<string, unknown>; }
    catch { sendTo(client, { type: 'error', code: 'bad_json', message: '訊息格式錯誤' }); return; }
    try {
      if (msg.type === 'joinRoom' && typeof msg.code === 'string') {
        const room = getRoom(msg.code);
        if (!room) throw new HttpError(404, 'room_not_found', '房間碼不存在或已過期');
        requireRoomParticipant(room, client.userId);
        assertRoomNotExpired(room);
        if (client.roomCode !== room.code) detachFromRoom(client);
        client.roomCode = room.code;
        client.spectating = false; // joining as player clears spectator mode
        const game = room.game_id ? getGame(room.game_id) : null;
        const freshGame = game ? notePresence(game, client.userId) : null;
        sendTo(client, { type: 'room', room: roomView(room, client.userId), game: freshGame ? gameView(freshGame, client.userId) : null });
        broadcastRoom(room);
        return;
      }
      if (msg.type === 'joinSpectate' && typeof msg.code === 'string') {
        spectateRateLimit(client.ip, client.userId);
        const room = getRoom(msg.code);
        if (!room) throw new HttpError(404, 'room_not_found', '房間碼不存在或已過期');
        assertSpectatable(room);
        if (client.roomCode !== room.code) detachFromRoom(client);
        client.roomCode = room.code;
        client.spectating = true;
        const game = room.game_id ? getGame(room.game_id) : null;
        sendTo(client, {
          type: 'room', room: roomView(room, client.userId), spectating: true,
          game: game ? gameView(game, client.userId) : null,
          chat: roomChats.get(room.code)?.entries || [],
        });
        broadcastRoom(room); // spectator count / presence for everyone else
        return;
      }
      if (msg.type === 'leaveRoom') {
        const code = typeof msg.code === 'string' ? msg.code : client.roomCode;
        if (code) {
          const room = getRoom(code);
          if (room) leaveRoom(room, client.userId);
        }
        detachFromRoom(client);
        sendTo(client, { type: 'leftRoom', code: code || null });
        return;
      }
      if ((msg.type === 'chat' || msg.type === 'emote') && typeof msg.text === 'string') {
        if (!client.roomCode) throw new HttpError(400, 'no_room', '尚未加入房間');
        if (client.spectating) throw new HttpError(403, 'spectator_readonly', '觀戰者不能發言');
        const room = getRoom(client.roomCode);
        if (!room) throw new HttpError(404, 'room_not_found', '房間碼不存在或已過期');
        assertRoomNotExpired(room);
        const EMOTES = ['提燈', '判決', '退潮', '守住', '好棋', '再來一局'];
        const text = msg.type === 'emote'
          ? (EMOTES.includes(msg.text) ? msg.text : '')
          : msg.text.trim().slice(0, 200);
        if (!text) throw new HttpError(400, 'bad_chat', '訊息為空或不允許的快捷訊息');
        rateLimit('chat:' + client.userId, 10, 10_000);
        const sender = db.prepare('SELECT * FROM users WHERE id = ?').get(client.userId) as UserRow;
        const entry: ChatEntry = { userId: client.userId, name: sender.display_name, text, at: now(), emote: msg.type === 'emote' };
        const entries = [...(roomChats.get(client.roomCode)?.entries || []), entry].slice(-50);
        roomChats.delete(client.roomCode);
        roomChats.set(client.roomCode, { entries, updatedAt: now() });
        sweepRoomChats();
        for (const c of clients) {
          if (c.roomCode === client.roomCode) sendTo(c, { type: 'chat', chat: entry });
        }
        return;
      }
      if (msg.type === 'event' && typeof msg.gameId === 'string') {
        const game = getGame(msg.gameId);
        if (!game) throw new HttpError(404, 'game_not_found', '找不到這場棋局');
        const updated = submitEvent(game, client.userId, msg.seq, msg.event);
        sendTo(client, { type: 'game', game: gameView(updated, client.userId) });
        return;
      }
      if (msg.type === 'resign' && typeof msg.gameId === 'string') {
        const game = getGame(msg.gameId);
        if (!game) throw new HttpError(404, 'game_not_found', '找不到這場棋局');
        const updated = resignGame(game, client.userId);
        sendTo(client, { type: 'game', game: gameView(updated, client.userId) });
        return;
      }
      if (msg.type === 'ping') { sendTo(client, { type: 'pong' }); return; }
      throw new HttpError(400, 'bad_message', '未知的訊息種類');
    } catch (err) {
      if (err instanceof HttpError) {
        sendTo(client, { type: 'error', code: err.code, message: err.message, status: err.status });
      } else {
        sendTo(client, { type: 'error', code: 'internal', message: '後台錯誤' });
      }
    }
  }

  const server: Server = createHttpServer((req, res) => {
    route(req, res).catch((err) => {
      if (err instanceof HttpError) sendJson(res, err.status, { error: err.code, message: err.message });
      else {
        console.error(err);
        if (!res.headersSent) sendJson(res, 500, { error: 'internal', message: '後台錯誤' });
      }
    });
  });

  server.on('upgrade', (req, socket) => {
    const url = new URL(req.url || '/', 'http://localhost');
    if (url.pathname !== '/ws') { socket.destroy(); return; }
    const user = userByToken(url.searchParams.get('token') || '');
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
    ws.onMessage = (text) => handleWsMessage(client, text);
    ws.onClose = () => {
      clients.delete(client);
      detachFromRoom(client);
    };
    sendTo(client, { type: 'hello', user: publicUser(user) });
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
    sweepRateBuckets();
    sweepRoomChats();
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
    if (!rulesCompatible(game)) continue;
    if (game.turn_paused_remaining_ms != null) {
      armMoveTimer(game, game.turn_paused_remaining_ms);
    } else if (game.turn_deadline_at && game.turn_deadline_at < now()) {
      const state = safeGameState(game);
      if (state) finishGame(game, otherSide(state.turn), 'timeout');
    } else if (game.turn_deadline_at) {
      armMoveTimer(game, game.turn_deadline_at - now());
    } else {
      armMoveTimer(game);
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
