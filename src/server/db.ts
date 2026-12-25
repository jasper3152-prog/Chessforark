// src/server/db.ts — SQLite schema/migrations, transactions, rate limiting, sweeps.
// Stage A split of the former monolithic createApp closure: install
// functions register domain functions on the shared ctx (see context.ts);
// cross-domain calls go through ctx so registration order does not matter.
import { HttpError, now } from './context.ts';
import type { Ctx } from './context.ts';

export function installDb(ctx: Ctx): void {
  const { db, rateBuckets, roomChats } = ctx;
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

  // ---- SQLite transactions (re-entrant; side effects run after commit) ----
  let txDepth = 0;
  const onCommitQueue: (() => void)[] = [];
  ctx.onCommit = function onCommit(fn: () => void): void {
    if (txDepth > 0) onCommitQueue.push(fn); else fn();
  }
  ctx.tx = function tx<T>(fn: () => T): T {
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

  ctx.rateLimit = function rateLimit(key: string, limit: number, windowMs: number): void {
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
  ctx.sweepRateBuckets = function sweepRateBuckets(): void {
    const t = now();
    for (const [key, arr] of rateBuckets) {
      const fresh = arr.filter((x) => t - x < 60_000);
      if (!fresh.length) rateBuckets.delete(key);
      else if (fresh.length !== arr.length) rateBuckets.set(key, fresh);
    }
  }
  ctx.sweepRoomChats = function sweepRoomChats(): void {
    const t = now();
    for (const [code, chat] of roomChats) {
      const room = ctx.getRoom(code);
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
}
