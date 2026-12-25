// src/server/rooms.ts — timers, broadcast, rooms, WebSocket protocol.
// Stage A split of the former monolithic createApp closure: install
// functions register domain functions on the shared ctx (see context.ts);
// cross-domain calls go through ctx so registration order does not matter.
import { RULES_VERSION, otherSide } from '../engine.ts';
import { HttpError, now } from './context.ts';
import type { Ctx, ChatEntry, Client, GameRow, RoomRow, UserRow  } from './context.ts';
import { randomUUID } from 'node:crypto';

export function installRooms(ctx: Ctx): void {
  const { db, clients, moveTimers, disconnectTimers, roomChats, moveTimeoutMs, disconnectGraceMs, roomTtlMs, wsMessageLimitPerMinute, spectateLimitPerMinute } = ctx;
  // ---- timers (online games) ----
  // Clock priority (explicit): a known disconnect PAUSES the move clock.
  // The disconnect grace is the only clock running while a player is gone;
  // on reconnect (WS joinRoom or an HTTP refresh by that player) the move
  // clock resumes with its remaining time, never a fresh full clock.
  // If the turn passes to a disconnected player, their clock starts paused.
  ctx.clearMoveTimer = function clearMoveTimer(gameId: string): void {
    const t = moveTimers.get(gameId);
    if (t) { clearTimeout(t); moveTimers.delete(gameId); }
  }
  ctx.armMoveTimer = function armMoveTimer(game: GameRow, remainingMs: number = moveTimeoutMs): void {
    ctx.clearMoveTimer(game.id);
    if (game.mode !== 'online' || game.status !== 'active' || !ctx.rulesCompatible(game)) return;
    const remaining = Math.max(0, remainingMs);
    const deadline = now() + remaining;
    db.prepare('UPDATE games SET turn_deadline_at = ?, turn_paused_remaining_ms = NULL WHERE id = ?')
      .run(deadline, game.id);
    const timer = setTimeout(() => {
      moveTimers.delete(game.id);
      const fresh = ctx.getGame(game.id);
      if (!fresh || fresh.status !== 'active') return;
      if (fresh.turn_paused_remaining_ms != null) return; // paused by disconnect
      if (fresh.turn_deadline_at && fresh.turn_deadline_at > now() + 5) {
        ctx.armMoveTimer(fresh, fresh.turn_deadline_at - now()); // stale timer
        return;
      }
      const state = ctx.safeGameState(fresh);
      if (state) ctx.finishGame(fresh, otherSide(state.turn), 'timeout');
    }, remaining);
    timer.unref?.();
    moveTimers.set(game.id, timer);
  }
  ctx.pauseMoveTimer = function pauseMoveTimer(game: GameRow): void {
    if (game.mode !== 'online' || game.status !== 'active') return;
    if (game.turn_paused_remaining_ms != null) return;
    const remaining = game.turn_deadline_at
      ? Math.max(0, game.turn_deadline_at - now()) : moveTimeoutMs;
    ctx.clearMoveTimer(game.id);
    db.prepare('UPDATE games SET turn_deadline_at = NULL, turn_paused_remaining_ms = ? WHERE id = ?')
      .run(remaining, game.id);
  }
  ctx.resumeMoveTimerIfTurn = function resumeMoveTimerIfTurn(game: GameRow, userId: string): void {
    if (game.status !== 'active' || game.turn_paused_remaining_ms == null) return;
    const state = ctx.safeGameState(game);
    if (state && ctx.sideOfUser(game, userId) === state.turn) {
      ctx.armMoveTimer(game, game.turn_paused_remaining_ms);
    }
  }
  ctx.armDisconnectTimer = function armDisconnectTimer(game: GameRow, userId: string): void {
    const key = game.id + ':' + userId;
    if (disconnectTimers.has(key)) return;
    const side = ctx.sideOfUser(game, userId);
    if (!side) return; // spectators never start a grace clock
    const state = ctx.safeGameState(game);
    if (state && state.turn === side) ctx.pauseMoveTimer(game);
    const timer = setTimeout(() => {
      disconnectTimers.delete(key);
      const fresh = ctx.getGame(game.id);
      if (!fresh || fresh.status !== 'active') return;
      const freshSide = ctx.sideOfUser(fresh, userId);
      if (freshSide) ctx.finishGame(fresh, otherSide(freshSide), 'disconnect');
    }, disconnectGraceMs);
    timer.unref?.();
    disconnectTimers.set(key, timer);
  }
  ctx.cancelDisconnectTimer = function cancelDisconnectTimer(gameId: string, userId: string): void {
    const key = gameId + ':' + userId;
    const t = disconnectTimers.get(key);
    if (t) { clearTimeout(t); disconnectTimers.delete(key); }
  }
  /** Presence proof from a participant (WS join or HTTP refresh): cancels
   *  the grace clock and resumes a paused move clock on their turn. */
  ctx.notePresence = function notePresence(game: GameRow, userId: string): GameRow {
    if (game.mode !== 'online' || !ctx.sideOfUser(game, userId)) return game;
    ctx.cancelDisconnectTimer(game.id, userId);
    ctx.resumeMoveTimerIfTurn(game, userId);
    return ctx.getGame(game.id) as GameRow;
  }

  // ---- websocket broadcast ----
  ctx.roomOfGame = function roomOfGame(gameId: string): RoomRow | null {
    return (db.prepare('SELECT * FROM rooms WHERE game_id = ?').get(gameId) as RoomRow | undefined) || null;
  }
  ctx.roomView = function roomView(room: RoomRow, viewerId: string) {
    const present = (uid: string | null) => !!uid && [...clients].some(
      (c) => c.userId === uid && c.roomCode === room.code && !c.spectating);
    return {
      code: room.code, status: room.status, gameId: room.game_id,
      isHost: room.host_user === viewerId,
      hostReady: room.host_ready === 1, guestReady: room.guest_ready === 1,
      hasGuest: !!room.guest_user, expiresAt: room.expires_at,
      presence: { host: present(room.host_user), guest: present(room.guest_user) },
      players: {
        host: ctx.playerView(room.host_user, 'tribunal', room.host_ready === 1, room.code),
        guest: ctx.playerView(room.guest_user, 'seaborn', room.guest_ready === 1, room.code),
      },
      spectatorCount: new Set([...clients]
        .filter((c) => c.roomCode === room.code && c.spectating)
        .map((c) => c.userId)).size,
    };
  }
  ctx.sendTo = function sendTo(client: Client, payload: unknown): void {
    client.ws.send(JSON.stringify(payload));
  }
  ctx.broadcastRoom = function broadcastRoom(room: RoomRow): void {
    const targets = [...clients].filter((c) => c.roomCode === room.code);
    if (!targets.length) return;
    // Compute the shared views once; only isHost/yourSide differ per viewer.
    const baseRoom = ctx.roomView(room, '');
    const game = room.game_id ? ctx.getGame(room.game_id) : null;
    const baseGame = game ? ctx.gameView(game, '') : null;
    for (const client of targets) {
      ctx.sendTo(client, {
        type: 'room',
        room: { ...baseRoom, isHost: room.host_user === client.userId },
        game: baseGame && game
          ? { ...baseGame, yourSide: ctx.sideOfUser(game, client.userId) } : null,
      });
    }
  }
  ctx.broadcastGame = function broadcastGame(game: GameRow): void {
    const room = ctx.roomOfGame(game.id);
    if (room) { ctx.broadcastRoom(room); return; }
    const base = ctx.gameView(game, '');
    for (const client of clients) {
      const side = ctx.sideOfUser(game, client.userId);
      if (side) ctx.sendTo(client, { type: 'game', game: { ...base, yourSide: side } });
    }
  }

  /**
   * Validate and apply one client event. The server is the referee:
   * sequence must match exactly, actor must own the side to move, and the
   * shared engine must accept the event. Illegal steps change nothing.
   */
  // ---- rooms ----
  ctx.getRoom = function getRoom(code: string): RoomRow | null {
    return (db.prepare('SELECT * FROM rooms WHERE code = ?').get(code.toUpperCase()) as RoomRow | undefined) || null;
  }
  ctx.requireRoomParticipant = function requireRoomParticipant(room: RoomRow, userId: string): void {
    if (room.host_user !== userId && room.guest_user !== userId) {
      throw new HttpError(403, 'not_participant', '你不在這個房間裡');
    }
  }
  /** Unified room-expiry check for join / ready / spectate / WS / draw.
   *  Expiry applies to waiting rooms; a playing room's expiry is extended
   *  at start so an active game is never killed by the invite TTL. */
  ctx.assertRoomNotExpired = function assertRoomNotExpired(room: RoomRow): void {
    if (room.status === 'waiting' && room.expires_at < now()) {
      throw new HttpError(410, 'room_expired', '房間碼已過期');
    }
  }
  ctx.assertSpectatable = function assertSpectatable(room: RoomRow): void {
    ctx.assertRoomNotExpired(room);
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
  ctx.spectateRateLimit = function spectateRateLimit(ip: string, userId: string): void {
    // Stricter than join (120/IP/min): room codes are guessable targets,
    // so spectating is capped per user AND per IP.
    ctx.rateLimit('spectate-user:' + userId, spectateLimitPerMinute, 60_000);
    ctx.rateLimit('spectate-ip:' + ip, Math.ceil(spectateLimitPerMinute * 1.5), 60_000);
  }
  ctx.maybeStartRoom = function maybeStartRoom(room: RoomRow): RoomRow {
    if (room.status === 'playing' || room.status === 'finished') return room;
    ctx.assertRoomNotExpired(room);
    if (!room.guest_user || room.host_ready !== 1 || room.guest_ready !== 1) return room;
    if (room.host_user === room.guest_user) {
      throw new HttpError(409, 'self_game', '不能與自己開局');
    }
    const gameId = randomUUID();
    const t = now();
    const updated = ctx.tx(() => {
      // Online games always use the full standard formation (hard).
      db.prepare(`INSERT INTO games (id, mode, difficulty, rules_version, tribunal_user, seaborn_user, created_at, updated_at)
        VALUES (?, 'online', 'hard', ?, ?, ?, ?, ?)`)
        .run(gameId, RULES_VERSION, room.host_user, room.guest_user, t, t);
      db.prepare("UPDATE rooms SET status = 'playing', game_id = ?, expires_at = ? WHERE code = ?")
        .run(gameId, t + roomTtlMs, room.code);
      return ctx.getRoom(room.code) as RoomRow;
    });
    ctx.armMoveTimer(ctx.getGame(gameId) as GameRow);
    ctx.broadcastRoom(updated);
    return updated;
  }
  ctx.resignGame = function resignGame(game: GameRow, userId: string): GameRow {
    const side = ctx.sideOfUser(game, userId);
    if (!side) throw new HttpError(403, 'not_participant', '你不是這場對局的參與者');
    if (game.status !== 'active') throw new HttpError(409, 'game_finished', '對局已結束');
    ctx.cancelDisconnectTimer(game.id, userId);
    // Resigning an old-rules game is allowed: it is the way to close it.
    return ctx.finishGame(game, otherSide(side), 'resign');
  }
  /** Leave a room. Waiting guest: slot freed. Waiting host: room closed.
   *  Playing participant: resigns. Spectator / finished: idempotent ok. */
  ctx.leaveRoom = function leaveRoom(room: RoomRow, userId: string): { closed: boolean; room: RoomRow | null } {
    const isHost = room.host_user === userId;
    const isGuest = room.guest_user === userId;
    if (!isHost && !isGuest) return { closed: false, room }; // spectator leave
    if (room.status === 'playing' && room.game_id) {
      const game = ctx.getGame(room.game_id);
      if (game && game.status === 'active') ctx.resignGame(game, userId);
      return { closed: false, room: ctx.getRoom(room.code) };
    }
    if (room.status === 'finished') return { closed: false, room };
    // waiting
    if (isGuest && !isHost) {
      db.prepare('UPDATE rooms SET guest_user = NULL, guest_ready = 0, host_ready = 0 WHERE code = ?')
        .run(room.code);
      const updated = ctx.getRoom(room.code) as RoomRow;
      ctx.broadcastRoom(updated);
      return { closed: false, room: updated };
    }
    // host closes the waiting room entirely
    for (const client of clients) {
      if (client.roomCode === room.code) {
        ctx.sendTo(client, { type: 'roomClosed', code: room.code });
        client.roomCode = null;
        client.spectating = false;
      }
    }
    roomChats.delete(room.code);
    db.prepare('DELETE FROM rooms WHERE code = ?').run(room.code);
    return { closed: true, room: null };
  }

  // ---- WebSocket protocol ----
  /** Detach a client from its current room: update old-room presence and,
   *  if it was a player in an active game with no other socket left, start
   *  that game's disconnect grace (which pauses the move clock). */
  ctx.detachFromRoom = function detachFromRoom(client: Client): void {
    const oldCode = client.roomCode;
    if (!oldCode) return;
    const wasSpectating = client.spectating;
    client.roomCode = null;
    client.spectating = false;
    const oldRoom = ctx.getRoom(oldCode);
    if (!oldRoom) return;
    const stillConnected = [...clients].some(
      (c) => c !== client && c.userId === client.userId && c.roomCode === oldCode && !c.spectating);
    if (!wasSpectating && !stillConnected && oldRoom.game_id) {
      const game = ctx.getGame(oldRoom.game_id);
      if (game && game.status === 'active') ctx.armDisconnectTimer(game, client.userId);
    }
    ctx.broadcastRoom(oldRoom);
  }
  ctx.handleWsMessage = function handleWsMessage(client: Client, text: string): void {
    try {
      ctx.rateLimit('ws-msg:' + client.userId, wsMessageLimitPerMinute, 60_000);
    } catch {
      ctx.sendTo(client, { type: 'error', code: 'rate_limited', message: '訊息太頻繁，連線已關閉', status: 429 });
      client.ws.close();
      return;
    }
    let msg: Record<string, unknown>;
    try { msg = JSON.parse(text) as Record<string, unknown>; }
    catch { ctx.sendTo(client, { type: 'error', code: 'bad_json', message: '訊息格式錯誤' }); return; }
    try {
      if (msg.type === 'joinRoom' && typeof msg.code === 'string') {
        const room = ctx.getRoom(msg.code);
        if (!room) throw new HttpError(404, 'room_not_found', '房間碼不存在或已過期');
        ctx.requireRoomParticipant(room, client.userId);
        ctx.assertRoomNotExpired(room);
        if (client.roomCode !== room.code) ctx.detachFromRoom(client);
        client.roomCode = room.code;
        client.spectating = false; // joining as player clears spectator mode
        const game = room.game_id ? ctx.getGame(room.game_id) : null;
        const freshGame = game ? ctx.notePresence(game, client.userId) : null;
        ctx.sendTo(client, { type: 'room', room: ctx.roomView(room, client.userId), game: freshGame ? ctx.gameView(freshGame, client.userId) : null });
        ctx.broadcastRoom(room);
        return;
      }
      if (msg.type === 'joinSpectate' && typeof msg.code === 'string') {
        ctx.spectateRateLimit(client.ip, client.userId);
        const room = ctx.getRoom(msg.code);
        if (!room) throw new HttpError(404, 'room_not_found', '房間碼不存在或已過期');
        ctx.assertSpectatable(room);
        if (client.roomCode !== room.code) ctx.detachFromRoom(client);
        client.roomCode = room.code;
        client.spectating = true;
        const game = room.game_id ? ctx.getGame(room.game_id) : null;
        ctx.sendTo(client, {
          type: 'room', room: ctx.roomView(room, client.userId), spectating: true,
          game: game ? ctx.gameView(game, client.userId) : null,
          chat: roomChats.get(room.code)?.entries || [],
        });
        ctx.broadcastRoom(room); // spectator count / presence for everyone else
        return;
      }
      if (msg.type === 'leaveRoom') {
        const code = typeof msg.code === 'string' ? msg.code : client.roomCode;
        if (code) {
          const room = ctx.getRoom(code);
          if (room) ctx.leaveRoom(room, client.userId);
        }
        ctx.detachFromRoom(client);
        ctx.sendTo(client, { type: 'leftRoom', code: code || null });
        return;
      }
      if ((msg.type === 'chat' || msg.type === 'emote') && typeof msg.text === 'string') {
        if (!client.roomCode) throw new HttpError(400, 'no_room', '尚未加入房間');
        if (client.spectating) throw new HttpError(403, 'spectator_readonly', '觀戰者不能發言');
        const room = ctx.getRoom(client.roomCode);
        if (!room) throw new HttpError(404, 'room_not_found', '房間碼不存在或已過期');
        ctx.assertRoomNotExpired(room);
        const EMOTES = ['提燈', '判決', '退潮', '守住', '好棋', '再來一局'];
        const text = msg.type === 'emote'
          ? (EMOTES.includes(msg.text) ? msg.text : '')
          : msg.text.trim().slice(0, 200);
        if (!text) throw new HttpError(400, 'bad_chat', '訊息為空或不允許的快捷訊息');
        ctx.rateLimit('chat:' + client.userId, 10, 10_000);
        const sender = db.prepare('SELECT * FROM users WHERE id = ?').get(client.userId) as UserRow;
        const entry: ChatEntry = { userId: client.userId, name: sender.display_name, text, at: now(), emote: msg.type === 'emote' };
        const entries = [...(roomChats.get(client.roomCode)?.entries || []), entry].slice(-50);
        roomChats.delete(client.roomCode);
        roomChats.set(client.roomCode, { entries, updatedAt: now() });
        ctx.sweepRoomChats();
        for (const c of clients) {
          if (c.roomCode === client.roomCode) ctx.sendTo(c, { type: 'chat', chat: entry });
        }
        return;
      }
      if (msg.type === 'event' && typeof msg.gameId === 'string') {
        const game = ctx.getGame(msg.gameId);
        if (!game) throw new HttpError(404, 'game_not_found', '找不到這場棋局');
        const updated = ctx.submitEvent(game, client.userId, msg.seq, msg.event);
        ctx.sendTo(client, { type: 'game', game: ctx.gameView(updated, client.userId) });
        return;
      }
      if (msg.type === 'resign' && typeof msg.gameId === 'string') {
        const game = ctx.getGame(msg.gameId);
        if (!game) throw new HttpError(404, 'game_not_found', '找不到這場棋局');
        const updated = ctx.resignGame(game, client.userId);
        ctx.sendTo(client, { type: 'game', game: ctx.gameView(updated, client.userId) });
        return;
      }
      if (msg.type === 'ping') { ctx.sendTo(client, { type: 'pong' }); return; }
      throw new HttpError(400, 'bad_message', '未知的訊息種類');
    } catch (err) {
      if (err instanceof HttpError) {
        ctx.sendTo(client, { type: 'error', code: err.code, message: err.message, status: err.status });
      } else {
        ctx.sendTo(client, { type: 'error', code: 'internal', message: '後台錯誤' });
      }
    }
  }
}
