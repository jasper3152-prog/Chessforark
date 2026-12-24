// 《審判庭棋局》backend: HTTP API + WebSocket + SQLite, zero dependencies.
// One service: guest accounts, Google binding, cloud saves (event sourcing),
// records/replay, invite rooms with server-side rule validation via the
// same engine the frontend uses. Run: node src/server.ts
import { createServer as createHttpServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
// @ts-ignore node:sqlite is built into Node >= 22.5
import { DatabaseSync } from 'node:sqlite';
import {
  IllegalActionError, RULES_VERSION, applyEvent, createGame, otherSide, replay,
} from './engine.ts';
import type { Difficulty, GameEvent, GameState, Side } from './engine.ts';
import { aiProfileFor, aiTakeTurn } from './ai.ts';
import { ACHIEVEMENTS, CAMPAIGN, PUZZLES, TUTORIAL, dailyChallenge, evaluateAchievements, puzzleComplete } from './content.ts';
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
}

const DIFFICULTIES: Difficulty[] = ['beginner', 'normal', 'hard', 'challenge'];
const ROOM_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no look-alikes

function now(): number { return Date.now(); }
function sha256(text: string): string { return createHash('sha256').update(text).digest('hex'); }
function newToken(): string { return randomBytes(32).toString('base64url'); }
function roomCode(): string {
  const bytes = randomBytes(8);
  let code = '';
  for (const b of bytes) code += ROOM_ALPHABET[b % ROOM_ALPHABET.length];
  return code;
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
  `);
  // Migrations for databases created by earlier versions.
  const columns = (table: string): string[] =>
    (db.prepare('PRAGMA table_info(' + table + ')').all() as { name: string }[]).map((r) => r.name);
  if (!columns('users').includes('rating')) db.exec('ALTER TABLE users ADD COLUMN rating INTEGER NOT NULL DEFAULT 1200');
  if (!columns('games').includes('setup_json')) db.exec('ALTER TABLE games ADD COLUMN setup_json TEXT');
  if (!columns('games').includes('content_id')) db.exec('ALTER TABLE games ADD COLUMN content_id TEXT');
  if (!columns('games').includes('rated')) db.exec('ALTER TABLE games ADD COLUMN rated INTEGER NOT NULL DEFAULT 0');

  // ---- in-memory runtime state (timers, sockets) ----
  interface Client { ws: WsConnection; userId: string; roomCode: string | null; spectating?: boolean; }
  const clients = new Set<Client>();
  const moveTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const disconnectTimers = new Map<string, ReturnType<typeof setTimeout>>(); // key gameId:userId
  const rateBuckets = new Map<string, number[]>();
  const roomChats = new Map<string, { userId: string; name: string; text: string; at: number; emote?: boolean }[]>();

  function rateLimit(key: string, limit: number, windowMs: number): void {
    const t = now();
    const arr = (rateBuckets.get(key) || []).filter((x) => t - x < windowMs);
    if (arr.length >= limit) throw new HttpError(429, 'rate_limited', '操作太頻繁，請稍後再試');
    arr.push(t);
    rateBuckets.set(key, arr);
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
  function gameState(game: GameRow): GameState {
    const cached = stateCache.get(game.id);
    if (cached && cached.seq === game.seq) return cached.state;
    const state = replay(game.difficulty as Difficulty, gameEvents(game.id),
      game.setup_json ? JSON.parse(game.setup_json) as GameOptions : {});
    stateCache.set(game.id, { seq: game.seq, state });
    return state;
  }
  function sideOfUser(game: GameRow, userId: string): Side | null {
    if (game.tribunal_user === userId) return 'tribunal';
    if (game.seaborn_user === userId) return 'seaborn';
    return null;
  }
  function gameView(game: GameRow, viewerId: string) {
    const state = gameState(game);
    return {
      id: game.id, mode: game.mode, difficulty: game.difficulty,
      rulesVersion: game.rules_version, status: game.status, seq: game.seq,
      yourSide: sideOfUser(game, viewerId),
      winnerSide: game.winner_side, endReason: game.end_reason,
      drawOfferBy: game.draw_offer_by,
      turnDeadlineAt: game.turn_deadline_at, contentId: game.content_id ?? null,
      createdAt: game.created_at, updatedAt: game.updated_at,
      state,
    };
  }
  function appendEvents(game: GameRow, events: GameEvent[], actorUser: string | null): GameRow {
    const insert = db.prepare('INSERT INTO moves (game_id, seq, event_json, actor_user, created_at) VALUES (?, ?, ?, ?, ?)');
    let seq = game.seq;
    for (const event of events) {
      insert.run(game.id, seq, JSON.stringify(event), actorUser, now());
      seq += 1;
    }
    db.prepare('UPDATE games SET seq = ?, updated_at = ? WHERE id = ?').run(seq, now(), game.id);
    return getGame(game.id) as GameRow;
  }

  function writeRecords(game: GameRow, state: GameState): void {
    const insert = db.prepare(
      'INSERT OR IGNORE INTO records (id, user_id, game_id, result, mode, difficulty, rounds, end_reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const participants: { userId: string; side: Side }[] = [{ userId: game.tribunal_user, side: 'tribunal' }];
    if (game.seaborn_user) participants.push({ userId: game.seaborn_user, side: 'seaborn' });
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
    db.prepare(`UPDATE games SET status = 'finished', winner_side = ?, winner_user = ?,
      end_reason = ?, draw_offer_by = NULL, turn_deadline_at = NULL, finished_at = ?, updated_at = ? WHERE id = ?`)
      .run(winnerSide, winnerUser, reason, now(), now(), game.id);
    db.prepare("UPDATE rooms SET status = 'finished' WHERE game_id = ?").run(game.id);
    const updated = getGame(game.id) as GameRow;
    writeRecords(updated, gameState(updated));
    if (updated.mode === 'online' && updated.seaborn_user && !updated.rated) applyElo(updated);
    recordContentProgress(updated);
    for (const uid of [updated.tribunal_user, updated.seaborn_user]) {
      if (uid) refreshAchievements(uid);
    }
    broadcastGame(updated);
    return updated;
  }


  // ---- Elo, progress, achievements ----
  function applyElo(game: GameRow): void {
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
  function recordContentProgress(game: GameRow): void {
    if (!game.content_id || game.winner_side !== 'tribunal') return;
    const [kind, id] = game.content_id.split(':');
    const progress = getProgress(game.tribunal_user);
    const list = (key: string): string[] => Array.isArray(progress[key]) ? progress[key] as string[] : [];
    if (kind === 'puzzle' && !list('puzzles').includes(id)) setProgress(game.tribunal_user, 'puzzles', [...list('puzzles'), id]);
    if (kind === 'campaign' && !list('campaign').includes(id)) setProgress(game.tribunal_user, 'campaign', [...list('campaign'), id]);
    if (kind === 'daily' && !list('daily').includes(id)) setProgress(game.tribunal_user, 'daily', [...list('daily'), id]);
    if (kind === 'tutorial') setProgress(game.tribunal_user, 'tutorial', true);
  }
  function refreshAchievements(userId: string): string[] {
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as UserRow | undefined;
    if (!user) return [];
    const records = db.prepare('SELECT * FROM records WHERE user_id = ?').all(userId) as Record<string, unknown>[];
    const progress = getProgress(userId);
    const list = (key: string): string[] => Array.isArray(progress[key]) ? progress[key] as string[] : [];
    // Per-game detail for the most recent wins (bounded work).
    let trappedInWin = 0; let skillsInWin = 0; let ireneAliveWin = false;
    let comebackWin = false; let speedWin = false; let cardsWin = false;
    const winGames = db.prepare(
      "SELECT * FROM games WHERE status = 'finished' AND winner_user = ? ORDER BY finished_at DESC LIMIT 30",
    ).all(userId) as GameRow[];
    for (const g of winGames) {
      const st = gameState(g);
      trappedInWin = Math.max(trappedInWin, st.stats.trapped);
      skillsInWin = Math.max(skillsInWin, st.stats.skills);
      if (st.pieces.some((q) => q.alive && q.side === 'tribunal' && q.type === 'queen')) ireneAliveWin = true;
      if (st.ireneDefeated) comebackWin = true;
      if (st.round <= 15) speedWin = true;
      if (st.cardsEnabled) cardsWin = true;
    }
    const unlocked = evaluateAchievements({
      wins: records.filter((r) => r.result === 'win').length,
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
  function clearMoveTimer(gameId: string): void {
    const t = moveTimers.get(gameId);
    if (t) { clearTimeout(t); moveTimers.delete(gameId); }
  }
  function armMoveTimer(game: GameRow): void {
    clearMoveTimer(game.id);
    if (game.mode !== 'online' || game.status !== 'active') return;
    const deadline = now() + moveTimeoutMs;
    db.prepare('UPDATE games SET turn_deadline_at = ? WHERE id = ?').run(deadline, game.id);
    const timer = setTimeout(() => {
      const fresh = getGame(game.id);
      if (!fresh || fresh.status !== 'active') return;
      const state = gameState(fresh);
      finishGame(fresh, otherSide(state.turn), 'timeout');
    }, moveTimeoutMs);
    timer.unref?.();
    moveTimers.set(game.id, timer);
  }
  function armDisconnectTimer(game: GameRow, userId: string): void {
    const key = game.id + ':' + userId;
    if (disconnectTimers.has(key)) return;
    const timer = setTimeout(() => {
      disconnectTimers.delete(key);
      const fresh = getGame(game.id);
      if (!fresh || fresh.status !== 'active') return;
      const side = sideOfUser(fresh, userId);
      if (side) finishGame(fresh, otherSide(side), 'disconnect');
    }, disconnectGraceMs);
    timer.unref?.();
    disconnectTimers.set(key, timer);
  }
  function cancelDisconnectTimer(gameId: string, userId: string): void {
    const key = gameId + ':' + userId;
    const t = disconnectTimers.get(key);
    if (t) { clearTimeout(t); disconnectTimers.delete(key); }
  }

  // ---- websocket broadcast ----
  function roomOfGame(gameId: string): RoomRow | null {
    return (db.prepare('SELECT * FROM rooms WHERE game_id = ?').get(gameId) as RoomRow | undefined) || null;
  }
  function roomView(room: RoomRow, viewerId: string) {
    return {
      code: room.code, status: room.status, gameId: room.game_id,
      isHost: room.host_user === viewerId,
      hostReady: room.host_ready === 1, guestReady: room.guest_ready === 1,
      hasGuest: !!room.guest_user, expiresAt: room.expires_at,
      presence: {
        host: [...clients].some((c) => c.userId === room.host_user && c.roomCode === room.code),
        guest: room.guest_user
          ? [...clients].some((c) => c.userId === room.guest_user && c.roomCode === room.code) : false,
      },
    };
  }
  function sendTo(client: Client, payload: unknown): void {
    client.ws.send(JSON.stringify(payload));
  }
  function broadcastRoom(room: RoomRow): void {
    for (const client of clients) {
      if (client.roomCode !== room.code) continue;
      const game = room.game_id ? getGame(room.game_id) : null;
      sendTo(client, {
        type: 'room', room: roomView(room, client.userId),
        game: game ? gameView(game, client.userId) : null,
      });
    }
  }
  function broadcastGame(game: GameRow): void {
    const room = roomOfGame(game.id);
    if (room) { broadcastRoom(room); return; }
    for (const client of clients) {
      if (sideOfUser(game, client.userId)) {
        sendTo(client, { type: 'game', game: gameView(game, client.userId) });
      }
    }
  }

  /**
   * Validate and apply one client event. The server is the referee:
   * sequence must match exactly, actor must own the side to move, and the
   * shared engine must accept the event. Illegal steps change nothing.
   */
  function submitEvent(game: GameRow, userId: string, seq: unknown, rawEvent: unknown): GameRow {
    if (game.status !== 'active') throw new HttpError(409, 'game_finished', '對局已結束');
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
    let updated = appendEvents(game, [event], userId);
    if (next.phase === 'over') return finishGame(updated, next.winner, next.endReason || 'core');
    const goalDone = checkContentGoal(updated, next);
    if (goalDone) return goalDone;
    // Solo-like modes: the AI answers immediately on the server, same engine.
    if (updated.mode !== 'online' && next.turn === 'seaborn') {
      const before = next.log.length;
      const profile = aiProfileFor(updated.difficulty as Difficulty, 'seaborn');
      const result = aiTakeTurn(next, 20261225 + updated.seq, profile.aggression, profile);
      const aiEvents = result.state.log.slice(before);
      updated = appendEvents(updated, aiEvents, null);
      if (result.state.phase === 'over') {
        return finishGame(updated, result.state.winner, result.state.endReason || 'core');
      }
      const afterAi = checkContentGoal(updated, result.state);
      if (afterAi) return afterAi;
    }
    if (updated.mode === 'online') {
      // New side to move gets a fresh clock; same side (skill phase) keeps it.
      if (next.turn !== state.turn) armMoveTimer(updated);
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
      if (state.round > puzzle.maxRounds + 1) return finishGame(game, 'seaborn', 'content-failed');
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
  function maybeStartRoom(room: RoomRow): RoomRow {
    if (room.status === 'playing' || room.status === 'finished') return room;
    if (!room.guest_user || room.host_ready !== 1 || room.guest_ready !== 1) return room;
    const gameId = randomUUID();
    const t = now();
    // Online games always use the full standard formation (hard).
    db.prepare(`INSERT INTO games (id, mode, difficulty, rules_version, tribunal_user, seaborn_user, created_at, updated_at)
      VALUES (?, 'online', 'hard', ?, ?, ?, ?, ?)`)
      .run(gameId, RULES_VERSION, room.host_user, room.guest_user, t, t);
    db.prepare("UPDATE rooms SET status = 'playing', game_id = ? WHERE code = ?").run(gameId, room.code);
    const updated = getRoom(room.code) as RoomRow;
    armMoveTimer(getGame(gameId) as GameRow);
    broadcastRoom(updated);
    return updated;
  }
  function resignGame(game: GameRow, userId: string): GameRow {
    const side = sideOfUser(game, userId);
    if (!side) throw new HttpError(403, 'not_participant', '你不是這場對局的參與者');
    if (game.status !== 'active') throw new HttpError(409, 'game_finished', '對局已結束');
    return finishGame(game, otherSide(side), 'resign');
  }

  // ---- Google binding ----
  function mergeGuestInto(guest: UserRow, target: UserRow): void {
    // Reassign everything the guest owns; saves/records/settings survive.
    const tx = db.prepare('BEGIN');
    tx.run();
    try {
      db.prepare('UPDATE games SET tribunal_user = ? WHERE tribunal_user = ?').run(target.id, guest.id);
      db.prepare('UPDATE games SET seaborn_user = ? WHERE seaborn_user = ?').run(target.id, guest.id);
      db.prepare('UPDATE rooms SET host_user = ? WHERE host_user = ?').run(target.id, guest.id);
      db.prepare('UPDATE rooms SET guest_user = ? WHERE guest_user = ?').run(target.id, guest.id);
      db.prepare('UPDATE records SET user_id = ? WHERE user_id = ?').run(target.id, guest.id);
      db.prepare('UPDATE sessions SET user_id = ? WHERE user_id = ?').run(target.id, guest.id);
      const guestSettings = db.prepare('SELECT json FROM settings WHERE user_id = ?').get(guest.id) as { json: string } | undefined;
      const targetSettings = db.prepare('SELECT json FROM settings WHERE user_id = ?').get(target.id) as { json: string } | undefined;
      if (guestSettings && !targetSettings) {
        db.prepare('UPDATE settings SET user_id = ? WHERE user_id = ?').run(target.id, guest.id);
      } else if (guestSettings) {
        db.prepare('DELETE FROM settings WHERE user_id = ?').run(guest.id);
      }
      db.prepare('UPDATE OR IGNORE progress SET user_id = ? WHERE user_id = ?').run(target.id, guest.id);
      db.prepare('DELETE FROM progress WHERE user_id = ?').run(guest.id);
      db.prepare('UPDATE OR IGNORE user_achievements SET user_id = ? WHERE user_id = ?').run(target.id, guest.id);
      db.prepare('DELETE FROM user_achievements WHERE user_id = ?').run(guest.id);
      db.prepare('DELETE FROM matchmaking WHERE user_id = ?').run(guest.id);
      db.prepare('DELETE FROM oauth_states WHERE user_id = ?').run(guest.id);
      db.prepare('DELETE FROM users WHERE id = ?').run(guest.id);
      db.prepare('COMMIT').run();
    } catch (err) {
      db.prepare('ROLLBACK').run();
      throw err;
    }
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
      .run(info.sub, info.name || user.display_name, now(), user.id);
    return db.prepare('SELECT * FROM users WHERE id = ?').get(user.id) as UserRow;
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
    const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
    const filePath = normalize(join(webDir, rel));
    if (!filePath.startsWith(normalize(webDir)) || !existsSync(filePath) || !statSync(filePath).isFile()) return false;
    const body = readFileSync(filePath);
    res.writeHead(200, { 'content-type': MIME[extname(filePath)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(body);
    return true;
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
      const name = typeof body.displayName === 'string' && body.displayName.trim()
        ? body.displayName.trim().slice(0, 40) : '訪客指揮官';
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
      db.prepare('INSERT INTO settings (user_id, json) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET json = excluded.json')
        .run(user.id, JSON.stringify(body.settings ?? {}));
      return sendJson(res, 200, { ok: true });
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
          const date = /^\d{4}-\d{2}-\d{2}$/.test(id || '') ? id : new Date().toISOString().slice(0, 10);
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
          updatedAt: g.updated_at,
        })),
      });
    }
    const gameMatch = path.match(/^\/api\/games\/([0-9a-f-]{36})(\/(events|resign|replay|undo))?$/);
    if (gameMatch) {
      const game = getGame(gameMatch[1]);
      if (!game || !sideOfUser(game, user.id)) throw new HttpError(404, 'game_not_found', '找不到這場棋局');
      const action = gameMatch[3];
      if (!action && method === 'GET') return sendJson(res, 200, { game: gameView(game, user.id) });
      if (!action && method === 'DELETE') {
        if (game.mode === 'online') throw new HttpError(403, 'cannot_delete', '連線對局不能刪除');
        db.prepare('DELETE FROM moves WHERE game_id = ?').run(game.id);
        db.prepare('DELETE FROM games WHERE id = ?').run(game.id);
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
        const events = gameEvents(game.id);
        // Roll back to the start of the player's last turn (their last move).
        let cut = -1;
        for (let i = events.length - 1; i >= 0; i--) {
          const ev = events[i];
          if (ev.kind === 'move' && ev.pieceId.startsWith('tribunal-')) { cut = i; break; }
        }
        if (cut < 0) throw new HttpError(409, 'nothing_to_undo', '沒有可悔的棋');
        db.prepare('DELETE FROM moves WHERE game_id = ? AND seq >= ?').run(game.id, cut);
        db.prepare('UPDATE games SET seq = ?, updated_at = ? WHERE id = ?').run(cut, now(), game.id);
        stateCache.delete(game.id);
        return sendJson(res, 200, { game: gameView(getGame(game.id) as GameRow, user.id) });
      }
      if (action === 'replay' && method === 'GET') {
        const events = gameEvents(game.id);
        return sendJson(res, 200, {
          gameId: game.id, mode: game.mode, difficulty: game.difficulty,
          rulesVersion: game.rules_version, winnerSide: game.winner_side,
          endReason: game.end_reason, events,
          options: game.setup_json ? JSON.parse(game.setup_json) : {},
          finalState: gameState(game),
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
        campaign: CAMPAIGN.map((q) => ({ id: q.id, title: q.title, brief: q.brief, difficulty: q.difficulty })),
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
      return sendJson(res, 200, {
        achievements: ACHIEVEMENTS.map((a) => ({ ...a, unlockedAt: unlocked.get(a.id) ?? null })),
      });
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

    // --- matchmaking ---
    if (path === '/api/matchmaking' && method === 'POST') {
      rateLimit('matchmaking:' + user.id, 60, 60_000);
      const body = await readJson(req);
      const fillAi = body.fillAi === true;
      const rating = user.rating ?? 1200;
      const waiting = db.prepare(
        'SELECT * FROM matchmaking WHERE user_id != ? ORDER BY ABS(rating - ?) ASC, created_at ASC LIMIT 1',
      ).get(user.id, rating) as { user_id: string } | undefined;
      if (waiting) {
        db.prepare('DELETE FROM matchmaking WHERE user_id IN (?, ?)').run(user.id, waiting.user_id);
        // Waiting player hosts (tribunal); create a playing room directly.
        let code = roomCode();
        while (getRoom(code)) code = roomCode();
        const gameId = randomUUID();
        const t = now();
        db.prepare(`INSERT INTO games (id, mode, difficulty, rules_version, tribunal_user, seaborn_user, created_at, updated_at)
          VALUES (?, 'online', 'hard', ?, ?, ?, ?, ?)`).run(gameId, RULES_VERSION, waiting.user_id, user.id, t, t);
        db.prepare(`INSERT INTO rooms (code, host_user, guest_user, game_id, status, host_ready, guest_ready, created_at, expires_at)
          VALUES (?, ?, ?, ?, 'playing', 1, 1, ?, ?)`).run(code, waiting.user_id, user.id, gameId, t, t + roomTtlMs);
        armMoveTimer(getGame(gameId) as GameRow);
        const room = getRoom(code) as RoomRow;
        broadcastRoom(room);
        return sendJson(res, 200, { matched: true, room: roomView(room, user.id), game: gameView(getGame(gameId) as GameRow, user.id) });
      }
      if (fillAi) {
        db.prepare('DELETE FROM matchmaking WHERE user_id = ?').run(user.id);
        const id = randomUUID();
        const t = now();
        db.prepare(`INSERT INTO games (id, mode, difficulty, rules_version, tribunal_user, seaborn_user, created_at, updated_at)
          VALUES (?, 'solo', 'hard', ?, ?, NULL, ?, ?)`).run(id, RULES_VERSION, user.id, t, t);
        return sendJson(res, 200, { matched: true, aiFill: true, game: gameView(getGame(id) as GameRow, user.id) });
      }
      db.prepare(`INSERT INTO matchmaking (user_id, rating, fill_ai, created_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET rating = excluded.rating, fill_ai = excluded.fill_ai, created_at = excluded.created_at`)
        .run(user.id, rating, fillAi ? 1 : 0, now());
      return sendJson(res, 202, { matched: false, waiting: true });
    }
    if (path === '/api/matchmaking' && method === 'GET') {
      const mine = db.prepare('SELECT * FROM matchmaking WHERE user_id = ?').get(user.id);
      const room = db.prepare(
        "SELECT * FROM rooms WHERE (host_user = ? OR guest_user = ?) AND status = 'playing' ORDER BY created_at DESC LIMIT 1",
      ).get(user.id, user.id) as RoomRow | undefined;
      return sendJson(res, 200, {
        waiting: !!mine,
        room: room ? roomView(room, user.id) : null,
        game: room?.game_id ? gameView(getGame(room.game_id) as GameRow, user.id) : null,
      });
    }
    if (path === '/api/matchmaking' && method === 'DELETE') {
      db.prepare('DELETE FROM matchmaking WHERE user_id = ?').run(user.id);
      return sendJson(res, 200, { ok: true });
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
    const roomMatch = path.match(/^\/api\/rooms\/([A-Za-z0-9]{4,16})(\/(join|ready|draw-offer|draw-accept|draw-decline|spectate))?$/);
    if (roomMatch) {
      const room = getRoom(roomMatch[1]);
      if (!room) throw new HttpError(404, 'room_not_found', '房間碼不存在或已過期');
      const action = roomMatch[3];
      if (!action && method === 'GET') {
        requireRoomParticipant(room, user.id);
        const game = room.game_id ? getGame(room.game_id) : null;
        return sendJson(res, 200, { room: roomView(room, user.id), game: game ? gameView(game, user.id) : null });
      }
      if (action === 'spectate' && method === 'GET') {
        const game = room.game_id ? getGame(room.game_id) : null;
        return sendJson(res, 200, {
          room: roomView(room, user.id), spectating: true,
          game: game ? gameView(game, user.id) : null,
          chat: roomChats.get(room.code) || [],
        });
      }
      if (action === 'join' && method === 'POST') {
        rateLimit('join:' + ip, 120, 60_000);
        if (room.host_user === user.id) return sendJson(res, 200, { room: roomView(room, user.id) });
        if (room.status !== 'waiting' || room.guest_user) throw new HttpError(409, 'room_full', '房間已滿或已開局');
        if (room.expires_at < now()) throw new HttpError(410, 'room_expired', '房間碼已過期');
        db.prepare('UPDATE rooms SET guest_user = ? WHERE code = ?').run(user.id, room.code);
        const updated = getRoom(room.code) as RoomRow;
        broadcastRoom(updated);
        return sendJson(res, 200, { room: roomView(updated, user.id) });
      }
      requireRoomParticipant(room, user.id);
      if (action === 'ready' && method === 'POST') {
        if (room.status === 'finished') throw new HttpError(409, 'room_finished', '房間已結束');
        if (room.host_user === user.id) db.prepare('UPDATE rooms SET host_ready = 1 WHERE code = ?').run(room.code);
        else db.prepare('UPDATE rooms SET guest_ready = 1 WHERE code = ?').run(room.code);
        const updated = maybeStartRoom(getRoom(room.code) as RoomRow);
        broadcastRoom(updated);
        const game = updated.game_id ? getGame(updated.game_id) : null;
        return sendJson(res, 200, { room: roomView(updated, user.id), game: game ? gameView(game, user.id) : null });
      }
      if (action && action.startsWith('draw') && method === 'POST') {
        const game = room.game_id ? getGame(room.game_id) : null;
        if (!game || game.status !== 'active') throw new HttpError(409, 'no_active_game', '沒有進行中的對局');
        if (action === 'draw-offer') {
          db.prepare('UPDATE games SET draw_offer_by = ? WHERE id = ?').run(user.id, game.id);
        } else if (action === 'draw-accept') {
          if (!game.draw_offer_by || game.draw_offer_by === user.id) {
            throw new HttpError(409, 'no_draw_offer', '對方尚未提出求和');
          }
          const finished = finishGame(game, null, 'draw');
          return sendJson(res, 200, { room: roomView(getRoom(room.code) as RoomRow, user.id), game: gameView(finished, user.id) });
        } else {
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
  function handleWsMessage(client: Client, text: string): void {
    let msg: Record<string, unknown>;
    try { msg = JSON.parse(text) as Record<string, unknown>; }
    catch { sendTo(client, { type: 'error', code: 'bad_json', message: '訊息格式錯誤' }); return; }
    try {
      if (msg.type === 'joinRoom' && typeof msg.code === 'string') {
        const room = getRoom(msg.code);
        if (!room) throw new HttpError(404, 'room_not_found', '房間碼不存在或已過期');
        requireRoomParticipant(room, client.userId);
        client.roomCode = room.code;
        if (room.game_id) cancelDisconnectTimer(room.game_id, client.userId);
        const game = room.game_id ? getGame(room.game_id) : null;
        sendTo(client, { type: 'room', room: roomView(room, client.userId), game: game ? gameView(game, client.userId) : null });
        broadcastRoom(room);
        return;
      }
      if (msg.type === 'joinSpectate' && typeof msg.code === 'string') {
        const room = getRoom(msg.code);
        if (!room) throw new HttpError(404, 'room_not_found', '房間碼不存在或已過期');
        client.roomCode = room.code;
        client.spectating = true;
        const game = room.game_id ? getGame(room.game_id) : null;
        sendTo(client, {
          type: 'room', room: roomView(room, client.userId), spectating: true,
          game: game ? gameView(game, client.userId) : null,
          chat: roomChats.get(room.code) || [],
        });
        return;
      }
      if ((msg.type === 'chat' || msg.type === 'emote') && typeof msg.text === 'string') {
        if (!client.roomCode) throw new HttpError(400, 'no_room', '尚未加入房間');
        if (client.spectating) throw new HttpError(403, 'spectator_readonly', '觀戰者不能發言');
        const EMOTES = ['提燈', '判決', '退潮', '守住', '好棋', '再來一局'];
        const text = msg.type === 'emote'
          ? (EMOTES.includes(msg.text) ? msg.text : '')
          : msg.text.trim().slice(0, 200);
        if (!text) throw new HttpError(400, 'bad_chat', '訊息為空或不允許的快捷訊息');
        rateLimit('chat:' + client.userId, 10, 10_000);
        const sender = db.prepare('SELECT * FROM users WHERE id = ?').get(client.userId) as UserRow;
        const entry = { userId: client.userId, name: sender.display_name, text, at: now(), emote: msg.type === 'emote' };
        const list = [...(roomChats.get(client.roomCode) || []), entry].slice(-50);
        roomChats.set(client.roomCode, list);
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
    const client: Client = { ws, userId: user.id, roomCode: null };
    clients.add(client);
    ws.onMessage = (text) => handleWsMessage(client, text);
    ws.onClose = () => {
      clients.delete(client);
      if (!client.roomCode) return;
      const room = getRoom(client.roomCode);
      if (!room) return;
      // Only start the grace clock if no other socket for this user remains.
      const stillConnected = [...clients].some((c) => c.userId === client.userId && c.roomCode === room.code);
      if (!stillConnected && room.game_id) {
        const game = getGame(room.game_id);
        if (game && game.status === 'active') armDisconnectTimer(game, client.userId);
      }
      broadcastRoom(room);
    };
    sendTo(client, { type: 'hello', user: publicUser(user) });
  });

  // Restart recovery: re-arm move clocks for unfinished online games.
  // A deadline already passed during downtime settles as a timeout.
  for (const game of db.prepare("SELECT * FROM games WHERE mode = 'online' AND status = 'active'").all() as GameRow[]) {
    if (game.turn_deadline_at && game.turn_deadline_at < now()) {
      const state = gameState(game);
      finishGame(game, otherSide(state.turn), 'timeout');
    } else {
      armMoveTimer(game);
    }
  }

  return {
    server,
    db,
    listen(port: number): Promise<number> {
      return new Promise((resolve) => {
        server.listen(port, () => {
          const address = server.address();
          resolve(typeof address === 'object' && address ? address.port : port);
        });
      });
    },
    async close(): Promise<void> {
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
