// src/server/context.ts — shared types, helpers and the ctx registry type
// for the backend domain modules (db/auth/games/daily/rooms/http/routes).
// 《審判庭棋局》backend: HTTP API + WebSocket + SQLite, zero dependencies.
import { createHash, randomBytes } from 'node:crypto';
// @ts-ignore node:sqlite is built into Node >= 22.5
import type { DatabaseSync } from 'node:sqlite';
import type { GameState } from '../engine.ts';
import type { WsConnection } from '../ws.ts';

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

export const DIFFICULTIES: Difficulty[] = ['beginner', 'normal', 'hard', 'challenge'];
const ROOM_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no look-alikes

export function now(): number { return Date.now(); }
export function sha256(text: string): string { return createHash('sha256').update(text).digest('hex'); }
export function newToken(): string { return randomBytes(32).toString('base64url'); }
export function roomCode(): string {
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

export interface UserRow { id: string; display_name: string; google_sub: string | null; is_guest: number; created_at: number; rating?: number; }
export interface GameRow {
  id: string; mode: string; difficulty: string; rules_version: string;
  tribunal_user: string; seaborn_user: string | null; status: string;
  winner_side: string | null; winner_user: string | null; end_reason: string | null;
  seq: number; draw_offer_by: string | null; turn_deadline_at: number | null;
  setup_json?: string | null; content_id?: string | null; rated?: number;
  turn_paused_remaining_ms?: number | null;
  created_at: number; updated_at: number; finished_at: number | null;
}
export interface RoomRow {
  code: string; host_user: string; guest_user: string | null; game_id: string | null;
  status: string; host_ready: number; guest_ready: number;
  created_at: number; expires_at: number;
}


export interface Client { ws: WsConnection; userId: string; roomCode: string | null; spectating?: boolean; ip: string; }
export type ChatEntry = { userId: string; name: string; text: string; at: number; emote?: boolean };
export interface Period { key: string; startAt: number; endAt: number; }

/** Shared registry for the domain modules under src/server/.
 *  Stage A decoupling of the former monolithic createApp closure: createApp
 *  builds this ctx, each installX(ctx) registers its domain functions on it,
 *  and cross-domain calls go through ctx (registration order is irrelevant
 *  because lookups happen at call time). Data fields are stable references
 *  destructured by modules at install time. Function slots are intentionally
 *  loose-typed in stage A; tightening signatures is follow-up work. */
export interface Ctx {
  db: DatabaseSync;
  webDir: string;
  google: GoogleOptions | null;
  fetchImpl: typeof fetch;
  moveTimeoutMs: number;
  disconnectGraceMs: number;
  roomTtlMs: number;
  sessionTtlMs: number;
  matchmakingTtlMs: number;
  wsHeartbeatMs: number;
  wsPongTimeoutMs: number;
  wsMessageLimitPerMinute: number;
  spectateLimitPerMinute: number;
  stateCacheLimit: number;
  clients: Set<Client>;
  moveTimers: Map<string, ReturnType<typeof setTimeout>>;
  disconnectTimers: Map<string, ReturnType<typeof setTimeout>>;
  rateBuckets: Map<string, number[]>;
  roomChats: Map<string, { entries: ChatEntry[]; updatedAt: number }>;
  stateCache: Map<string, { seq: number; state: GameState }>;
  tx: <T>(fn: () => T) => T;
  onCommit: (...args: any[]) => any;
  rateLimit: (...args: any[]) => any;
  sweepRateBuckets: (...args: any[]) => any;
  sweepRoomChats: (...args: any[]) => any;
  publicUser: (...args: any[]) => any;
  createSession: (...args: any[]) => any;
  authUser: (...args: any[]) => any;
  userByToken: (...args: any[]) => any;
  getGame: (...args: any[]) => any;
  gameEvents: (...args: any[]) => any;
  cacheState: (...args: any[]) => any;
  rulesCompatible: (...args: any[]) => any;
  assertRulesCompatible: (...args: any[]) => any;
  gameState: (...args: any[]) => any;
  safeGameState: (...args: any[]) => any;
  sideOfUser: (...args: any[]) => any;
  playerView: (...args: any[]) => any;
  gameView: (...args: any[]) => any;
  appendEvents: (...args: any[]) => any;
  ensureWallet: (...args: any[]) => any;
  creditWallet: (...args: any[]) => any;
  debitWallet: (...args: any[]) => any;
  gameRewards: (...args: any[]) => any;
  walletView: (...args: any[]) => any;
  taipeiDateString: (...args: any[]) => any;
  taipeiDayStartMs: (...args: any[]) => any;
  addDays: (...args: any[]) => any;
  dailyPeriod: (...args: any[]) => any;
  weeklyPeriod: (...args: any[]) => any;
  writeRecords: (...args: any[]) => any;
  finishGame: (...args: any[]) => any;
  grantFinishRewards: (...args: any[]) => any;
  applyElo: (...args: any[]) => any;
  getProgress: (...args: any[]) => any;
  setProgress: (...args: any[]) => any;
  recordContentProgress: (...args: any[]) => any;
  refreshAchievements: (...args: any[]) => any;
  clearMoveTimer: (...args: any[]) => any;
  armMoveTimer: (...args: any[]) => any;
  pauseMoveTimer: (...args: any[]) => any;
  resumeMoveTimerIfTurn: (...args: any[]) => any;
  armDisconnectTimer: (...args: any[]) => any;
  cancelDisconnectTimer: (...args: any[]) => any;
  notePresence: (...args: any[]) => any;
  roomOfGame: (...args: any[]) => any;
  roomView: (...args: any[]) => any;
  sendTo: (...args: any[]) => any;
  broadcastRoom: (...args: any[]) => any;
  broadcastGame: (...args: any[]) => any;
  submitEvent: (...args: any[]) => any;
  checkContentGoal: (...args: any[]) => any;
  validateEventShape: (...args: any[]) => any;
  getRoom: (...args: any[]) => any;
  requireRoomParticipant: (...args: any[]) => any;
  assertRoomNotExpired: (...args: any[]) => any;
  assertSpectatable: (...args: any[]) => any;
  spectateRateLimit: (...args: any[]) => any;
  maybeStartRoom: (...args: any[]) => any;
  resignGame: (...args: any[]) => any;
  leaveRoom: (...args: any[]) => any;
  mergeGuestInto: (...args: any[]) => any;
  handleGoogleCallback: (...args: any[]) => any;
  missionProgress: (...args: any[]) => any;
  missionsView: (...args: any[]) => any;
  ownedItemIds: (...args: any[]) => any;
  appearanceView: (...args: any[]) => any;
  checkinView: (...args: any[]) => any;
  campaignView: (...args: any[]) => any;
  codexView: (...args: any[]) => any;
  sendJson: (...args: any[]) => any;
  readJson: (...args: any[]) => any;
  serveStatic: (...args: any[]) => any;
  validateSettings: (...args: any[]) => any;
  route: (...args: any[]) => any;
  detachFromRoom: (...args: any[]) => any;
  handleWsMessage: (...args: any[]) => any;
}
