// src/server/games.ts — event-sourced games, finish/rewards, Elo/progress, submit validation.
// Stage A split of the former monolithic createApp closure: install
// functions register domain functions on the shared ctx (see context.ts);
// cross-domain calls go through ctx so registration order does not matter.
import { aiProfileFor, aiTakeTurn } from '../ai.ts';
import { CAMPAIGN, CAMPAIGN_STAR_REWARD, PUZZLES, analyzeGameEvents, campaignStars, dailyChallenge, evaluateAchievements, puzzleComplete } from '../content.ts';
import type { Reward } from '../content.ts';
import { IllegalActionError, RULES_VERSION, applyEvent, createGame, replay } from '../engine.ts';
import type { Difficulty, GameEvent, GameOptions, GameState, Side } from '../engine.ts';
import { HttpError, now, roomCode } from './context.ts';
import type { Ctx, GameRow, UserRow  } from './context.ts';
import { randomUUID } from 'node:crypto';

export function installGames(ctx: Ctx): void {
  const { db, clients, disconnectTimers, roomChats, stateCache, moveTimeoutMs, stateCacheLimit } = ctx;
  // ---- games: event sourcing over SQLite ----
  ctx.getGame = function getGame(id: string): GameRow | null {
    return (db.prepare('SELECT * FROM games WHERE id = ?').get(id) as GameRow | undefined) || null;
  }
  ctx.gameEvents = function gameEvents(gameId: string): GameEvent[] {
    const rows = db.prepare('SELECT event_json FROM moves WHERE game_id = ? ORDER BY seq').all(gameId) as { event_json: string }[];
    return rows.map((r) => JSON.parse(r.event_json) as GameEvent);
  }
  // State cache keyed by seq; the event stream in SQLite stays the truth,
  // a cache miss (or restart) re-derives state by replaying events.
  ctx.cacheState = function cacheState(gameId: string, seq: number, state: GameState): void {
    // Backfill only after the writing transaction commits; a rollback must
    // never leave a phantom state in the cache.
    ctx.onCommit(() => {
      stateCache.delete(gameId);
      stateCache.set(gameId, { seq, state });
      while (stateCache.size > stateCacheLimit) {
        const oldest = stateCache.keys().next().value as string;
        stateCache.delete(oldest);
      }
    });
  }
  ctx.rulesCompatible = function rulesCompatible(game: GameRow): boolean {
    return game.rules_version === RULES_VERSION;
  }
  ctx.assertRulesCompatible = function assertRulesCompatible(game: GameRow): void {
    if (!ctx.rulesCompatible(game)) {
      throw new HttpError(409, 'rules_version_incompatible',
        '這場棋局以舊規則版本 ' + game.rules_version + ' 建立（目前 ' + RULES_VERSION
        + '），只能唯讀回放，不能繼續走子');
    }
  }
  ctx.gameState = function gameState(game: GameRow): GameState {
    const cached = stateCache.get(game.id);
    if (cached && cached.seq === game.seq) {
      stateCache.delete(game.id); // LRU touch
      stateCache.set(game.id, cached);
      return cached.state;
    }
    const state = replay(game.difficulty as Difficulty, ctx.gameEvents(game.id),
      game.setup_json ? JSON.parse(game.setup_json) as GameOptions : {});
    ctx.cacheState(game.id, game.seq, state);
    return state;
  }
  /** Replay that never bricks the request: null when the old event stream
   *  no longer replays under current rules (read-only replay still works). */
  ctx.safeGameState = function safeGameState(game: GameRow): GameState | null {
    try { return ctx.gameState(game); } catch { return null; }
  }
  ctx.sideOfUser = function sideOfUser(game: GameRow, userId: string): Side | null {
    if (game.tribunal_user === userId) return 'tribunal';
    if (game.seaborn_user === userId) return 'seaborn';
    return null;
  }
  /** Public nameplate for lobby / match bar / settlement. Deliberately no
   *  user id: display name, Elo, guest/bound state, ready and presence are
   *  all the presentation layer needs. */
  ctx.playerView = function playerView(userId: string | null, side: Side, ready = false, roomCode: string | null = null) {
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
  ctx.gameView = function gameView(game: GameRow, viewerId: string) {
    const compatible = ctx.rulesCompatible(game);
    const raw = compatible ? ctx.gameState(game) : ctx.safeGameState(game);
    // finishGame settles outside the event stream (resign / timeout / draw /
    // content goal), so the stored verdict is injected into the view state:
    // clients always see phase 'over' with the true winner and reason,
    // while the event stream itself stays untouched for replay/audit.
    const state: GameState | null = raw
      ? (game.status === 'finished'
        ? { ...raw, phase: 'over' as const, winner: (game.winner_side as Side | null), endReason: game.end_reason }
        : raw)
      : null;
    const room = game.mode === 'online' ? ctx.roomOfGame(game.id) : null;
    return {
      id: game.id, mode: game.mode, difficulty: game.difficulty,
      players: {
        tribunal: ctx.playerView(game.tribunal_user, 'tribunal', room?.host_ready === 1, room?.code ?? null),
        seaborn: ctx.playerView(game.seaborn_user, 'seaborn', room?.guest_ready === 1, room?.code ?? null),
      },
      rulesVersion: game.rules_version, compatible, readOnly: !compatible,
      status: game.status, seq: game.seq,
      yourSide: ctx.sideOfUser(game, viewerId),
      winnerSide: game.winner_side, endReason: game.end_reason,
      drawOfferBy: game.draw_offer_by,
      turnDeadlineAt: game.turn_deadline_at,
      turnPausedRemainingMs: game.turn_paused_remaining_ms ?? null,
      contentId: game.content_id ?? null,
      createdAt: game.created_at, updatedAt: game.updated_at,
      finishedAt: game.finished_at,
      rewards: game.status === 'finished' ? ctx.gameRewards(game.id, viewerId) : [],
      state,
    };
  }
  ctx.appendEvents = function appendEvents(
    game: GameRow, events: GameEvent[], actorUser: string | null, knownState?: GameState,
  ): GameRow {
    return ctx.tx(() => {
      const insert = db.prepare('INSERT INTO moves (game_id, seq, event_json, actor_user, created_at) VALUES (?, ?, ?, ?, ?)');
      let seq = game.seq;
      for (const event of events) {
        insert.run(game.id, seq, JSON.stringify(event), actorUser, now());
        seq += 1;
      }
      // Any accepted step expires a pending draw offer (item: offer dies on move).
      db.prepare('UPDATE games SET seq = ?, updated_at = ?, draw_offer_by = NULL WHERE id = ?')
        .run(seq, now(), game.id);
      if (knownState) ctx.cacheState(game.id, seq, knownState); // backfill, no re-replay
      return ctx.getGame(game.id) as GameRow;
    });
  }

  ctx.writeRecords = function writeRecords(game: GameRow, state: GameState): void {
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

  ctx.finishGame = function finishGame(game: GameRow, winnerSide: Side | null, reason: string): GameRow {
    if (game.status !== 'active') return game;
    ctx.clearMoveTimer(game.id);
    for (const key of [...disconnectTimers.keys()]) {
      if (key.startsWith(game.id + ':')) { clearTimeout(disconnectTimers.get(key)); disconnectTimers.delete(key); }
    }
    const winnerUser = winnerSide === 'tribunal' ? game.tribunal_user
      : winnerSide === 'seaborn' ? game.seaborn_user : null;
    const updated = ctx.tx(() => {
      db.prepare(`UPDATE games SET status = 'finished', winner_side = ?, winner_user = ?,
        end_reason = ?, draw_offer_by = NULL, turn_deadline_at = NULL,
        turn_paused_remaining_ms = NULL, finished_at = ?, updated_at = ? WHERE id = ?`)
        .run(winnerSide, winnerUser, reason, now(), now(), game.id);
      db.prepare("UPDATE rooms SET status = 'finished' WHERE game_id = ?").run(game.id);
      const fresh = ctx.getGame(game.id) as GameRow;
      // Old-rules games may not replay; settle with a safe fallback state.
      const state = ctx.safeGameState(fresh) || createGame(fresh.difficulty as Difficulty);
      ctx.writeRecords(fresh, state);
      if (fresh.mode === 'online' && fresh.seaborn_user
        && fresh.seaborn_user !== fresh.tribunal_user && !fresh.rated) ctx.applyElo(fresh);
      ctx.recordContentProgress(fresh, state);
      ctx.grantFinishRewards(fresh, state);
      for (const uid of new Set([fresh.tribunal_user, fresh.seaborn_user])) {
        if (uid) ctx.refreshAchievements(uid);
      }
      const room = ctx.roomOfGame(fresh.id);
      if (room) ctx.onCommit(() => roomChats.delete(room.code));
      ctx.onCommit(() => ctx.broadcastGame(ctx.getGame(fresh.id) as GameRow));
      return ctx.getGame(fresh.id) as GameRow;
    });
    return updated;
  }

  /**
   * Play rewards, minted once per game (ledger source_key) inside the
   * finish transaction. Anti-farm: instant resigns / unplayed games pay
   * nothing; puzzle/daily pay on first clear only; tutorial pays once.
   */
  ctx.grantFinishRewards = function grantFinishRewards(game: GameRow, state: GameState): void {
    const qualifying = game.seq >= 4 || game.end_reason === 'content-goal';
    const pay = (userId: string | null, reward: Reward, suffix: string) => {
      if (userId && (reward.coins || reward.shards)) {
        ctx.creditWallet(userId, reward, 'game:' + game.id + ':' + suffix, 'game-' + game.mode);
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
      ctx.creditWallet(userId, { coins: 30, shards: 2 }, 'content:' + game.content_id + ':first-clear', 'content-first-clear');
      return;
    }
    if (game.mode === 'tutorial') {
      if (won) ctx.creditWallet(userId, { coins: 20, shards: 1 }, 'content:tutorial:first-clear', 'content-first-clear');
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
  ctx.applyElo = function applyElo(game: GameRow): void {
    if (!game.seaborn_user || game.seaborn_user === game.tribunal_user) {
      db.prepare('UPDATE games SET rated = 1 WHERE id = ?').run(game.id);
      return;
    }
    ctx.tx(() => {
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
  ctx.getProgress = function getProgress(userId: string): Record<string, unknown> {
    const rows = db.prepare('SELECT key, value_json FROM progress WHERE user_id = ?').all(userId) as { key: string; value_json: string }[];
    const out: Record<string, unknown> = {};
    for (const r of rows) out[r.key] = JSON.parse(r.value_json);
    return out;
  }
  ctx.setProgress = function setProgress(userId: string, key: string, value: unknown): void {
    db.prepare(`INSERT INTO progress (user_id, key, value_json, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id, key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`)
      .run(userId, key, JSON.stringify(value), now());
  }
  ctx.recordContentProgress = function recordContentProgress(game: GameRow, state?: GameState): void {
    if (!game.content_id || game.winner_side !== 'tribunal') return;
    const [kind, id] = game.content_id.split(':');
    const progress = ctx.getProgress(game.tribunal_user);
    const list = (key: string): string[] => Array.isArray(progress[key]) ? progress[key] as string[] : [];
    if (kind === 'puzzle' && !list('puzzles').includes(id)) ctx.setProgress(game.tribunal_user, 'puzzles', [...list('puzzles'), id]);
    if (kind === 'campaign' && !list('campaign').includes(id)) ctx.setProgress(game.tribunal_user, 'campaign', [...list('campaign'), id]);
    if (kind === 'daily' && !list('daily').includes(id)) ctx.setProgress(game.tribunal_user, 'daily', [...list('daily'), id]);
    if (kind === 'tutorial') ctx.setProgress(game.tribunal_user, 'tutorial', true);
    if (kind === 'campaign') {
      // Star settlement (server-derived): keep the best, pay only for
      // newly earned stars so replays cannot farm the star reward.
      const finalState = state || ctx.safeGameState(game);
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
        ctx.creditWallet(game.tribunal_user, CAMPAIGN_STAR_REWARD,
          'campaign:' + id + ':star:' + star, 'campaign-star');
      }
    }
  }
  ctx.refreshAchievements = function refreshAchievements(userId: string): string[] {
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as UserRow | undefined;
    if (!user) return [];
    const records = db.prepare('SELECT * FROM records WHERE user_id = ?').all(userId) as Record<string, unknown>[];
    const progress = ctx.getProgress(userId);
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
      if (!ctx.rulesCompatible(g)) continue;
      const side = ctx.sideOfUser(g, userId);
      if (!side) continue;
      let analysis;
      try {
        analysis = analyzeGameEvents(g.difficulty as Difficulty, ctx.gameEvents(g.id),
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

  ctx.submitEvent = function submitEvent(game: GameRow, userId: string, seq: unknown, rawEvent: unknown): GameRow {
    if (game.status !== 'active') throw new HttpError(409, 'game_finished', '對局已結束');
    ctx.notePresence(game, userId); // acting is presence proof, even via HTTP
    ctx.assertRulesCompatible(game);
    if (typeof seq !== 'number' || seq !== game.seq) {
      throw new HttpError(409, 'seq_mismatch', '步驟序號不符，後台目前序號 ' + game.seq + '，請重新載入棋局');
    }
    const event = ctx.validateEventShape(rawEvent);
    const state = ctx.gameState(game);
    const side = ctx.sideOfUser(game, userId);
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
    let updated = ctx.appendEvents(game, [event], userId, next);
    if (next.phase === 'over') return ctx.finishGame(updated, next.winner, next.endReason || 'core');
    const goalDone = ctx.checkContentGoal(updated, next);
    if (goalDone) return goalDone;
    // Solo-like modes: the AI answers immediately on the server, same engine.
    if (updated.mode !== 'online' && next.turn === 'seaborn') {
      const before = next.log.length;
      // Campaign stages carry a named AI personality (aiStyle); other
      // content/solo games keep the difficulty-default personality.
      const campaignStage = updated.content_id?.startsWith('campaign:')
        ? CAMPAIGN.find((stage) => stage.id === updated.content_id?.slice('campaign:'.length))
        : undefined;
      const profile = aiProfileFor(
        updated.difficulty as Difficulty, 'seaborn', campaignStage?.aiStyle);
      const result = aiTakeTurn(next, 20261225 + updated.seq, profile.aggression, profile);
      const aiEvents = result.state.log.slice(before);
      updated = ctx.appendEvents(updated, aiEvents, null, result.state);
      if (result.state.phase === 'over') {
        return ctx.finishGame(updated, result.state.winner, result.state.endReason || 'core');
      }
      const afterAi = ctx.checkContentGoal(updated, result.state);
      if (afterAi) return afterAi;
    }
    if (updated.mode === 'online') {
      if (next.turn !== state.turn) {
        // New side to move: fresh clock, unless that player is known to be
        // disconnected — then the clock starts paused under the grace timer.
        const nextUser = next.turn === 'tribunal' ? updated.tribunal_user : updated.seaborn_user;
        if (nextUser && disconnectTimers.has(updated.id + ':' + nextUser)) {
          ctx.clearMoveTimer(updated.id);
          db.prepare('UPDATE games SET turn_deadline_at = NULL, turn_paused_remaining_ms = ? WHERE id = ?')
            .run(moveTimeoutMs, updated.id);
        } else {
          ctx.armMoveTimer(updated);
        }
      }
      updated = ctx.getGame(updated.id) as GameRow;
      ctx.broadcastGame(updated);
    }
    return updated;
  }

  ctx.checkContentGoal = function checkContentGoal(game: GameRow, state: GameState): GameRow | null {
    if (!game.content_id) return null;
    const [kind, id] = game.content_id.split(':');
    if (kind === 'puzzle' || kind === 'daily') {
      const puzzle = PUZZLES.find((p) => p.id === (kind === 'daily' ? dailyChallenge(id).puzzleId : id));
      if (!puzzle) return null;
      if (puzzleComplete(puzzle, state)) return ctx.finishGame(game, 'tribunal', 'content-goal');
      // Round increments after seaborn ends a turn, so round > maxRounds
      // means the player has already used all allowed rounds. (The old
      // +1 granted a free extra round.)
      if (state.round > puzzle.maxRounds) return ctx.finishGame(game, 'seaborn', 'content-failed');
    }
    return null;
  }

  ctx.validateEventShape = function validateEventShape(raw: unknown): GameEvent {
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
}
