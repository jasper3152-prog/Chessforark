// src/server/routes.ts — HTTP API routes.
// Stage A split of the former monolithic createApp closure: install
// functions register domain functions on the shared ctx (see context.ts);
// cross-domain calls go through ctx so registration order does not matter.
import { ACHIEVEMENTS, CAMPAIGN, MISSIONS, PUZZLES, SHOP_ITEMS, TUTORIAL, dailyChallenge } from '../content.ts';
import type { MissionDef } from '../content.ts';
import { RULES_VERSION } from '../engine.ts';
import type { Difficulty, GameOptions } from '../engine.ts';
import { DIFFICULTIES, HttpError, cleanDisplayName, newToken, now, roomCode, sha256 } from './context.ts';
import type { Ctx, GameRow, RoomRow, UserRow  } from './context.ts';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

export function installRoutes(ctx: Ctx): void {
  const { db, disconnectTimers, roomChats, stateCache, google, roomTtlMs, matchmakingTtlMs } = ctx;
  ctx.route = async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url || '/', 'http://localhost');
    const path = url.pathname;
    const method = req.method || 'GET';
    const ip = req.socket.remoteAddress || 'unknown';

    if (path === '/healthz') {
      db.prepare('SELECT 1').get();
      return ctx.sendJson(res, 200, { ok: true, rulesVersion: RULES_VERSION, time: now() });
    }
    if (!path.startsWith('/api/')) {
      if (method === 'GET' && ctx.serveStatic(res, path)) return;
      throw new HttpError(404, 'not_found', '找不到頁面');
    }

    // --- auth ---
    if (path === '/api/guest' && method === 'POST') {
      ctx.rateLimit('guest:' + ip, 120, 60_000);
      const body = await ctx.readJson(req);
      const name = cleanDisplayName(body.displayName);
      const id = randomUUID();
      db.prepare('INSERT INTO users (id, display_name, is_guest, created_at, last_login_at) VALUES (?, ?, 1, ?, ?)')
        .run(id, name, now(), now());
      const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as UserRow;
      return ctx.sendJson(res, 201, { token: ctx.createSession(id), user: ctx.publicUser(user) });
    }
    if (path === '/api/auth/google/status' && method === 'GET') {
      return ctx.sendJson(res, 200, { configured: !!google });
    }
    if (path === '/api/auth/google/callback' && method === 'GET') {
      const code = url.searchParams.get('code') || '';
      const state = url.searchParams.get('state') || '';
      if (!code || !state) throw new HttpError(400, 'bad_callback', 'Google 回呼缺少參數');
      const user = await ctx.handleGoogleCallback(code, state);
      if ((req.headers.accept || '').includes('application/json')) {
        return ctx.sendJson(res, 200, { bound: true, user: ctx.publicUser(user) });
      }
      res.writeHead(302, { location: '/?bound=1' });
      res.end();
      return;
    }

    const user = ctx.authUser(req);

    if (path === '/api/me' && method === 'GET') return ctx.sendJson(res, 200, { user: ctx.publicUser(user) });
    if (path === '/api/logout' && method === 'POST') {
      const token = (req.headers.authorization || '').slice(7);
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
      return ctx.sendJson(res, 200, { ok: true });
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
      return ctx.sendJson(res, 200, { url: auth.toString() });
    }
    if (path === '/api/settings' && method === 'GET') {
      const row = db.prepare('SELECT json FROM settings WHERE user_id = ?').get(user.id) as { json: string } | undefined;
      return ctx.sendJson(res, 200, { settings: row ? JSON.parse(row.json) : {} });
    }
    if (path === '/api/settings' && method === 'PUT') {
      const body = await ctx.readJson(req);
      const settings = ctx.validateSettings(body.settings);
      db.prepare('INSERT INTO settings (user_id, json) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET json = excluded.json')
        .run(user.id, JSON.stringify(settings));
      return ctx.sendJson(res, 200, { ok: true, settings });
    }

    // --- solo cloud saves ---
    if (path === '/api/games' && method === 'POST') {
      ctx.rateLimit('games:' + user.id, 120, 60_000);
      const body = await ctx.readJson(req);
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
      return ctx.sendJson(res, 201, { game: ctx.gameView(ctx.getGame(id) as GameRow, user.id) });
    }
    if (path === '/api/games' && method === 'GET') {
      const rows = db.prepare(
        'SELECT * FROM games WHERE tribunal_user = ? OR seaborn_user = ? ORDER BY updated_at DESC LIMIT 50',
      ).all(user.id, user.id) as GameRow[];
      return ctx.sendJson(res, 200, {
        games: rows.map((g) => ({
          id: g.id, mode: g.mode, difficulty: g.difficulty, status: g.status, seq: g.seq,
          yourSide: ctx.sideOfUser(g, user.id), winnerSide: g.winner_side, endReason: g.end_reason,
          rulesVersion: g.rules_version, compatible: ctx.rulesCompatible(g),
          updatedAt: g.updated_at,
        })),
      });
    }
    const gameMatch = path.match(/^\/api\/games\/([0-9a-f-]{36})(\/(events|resign|replay|undo))?$/);
    if (gameMatch) {
      const game = ctx.getGame(gameMatch[1]);
      if (!game || !ctx.sideOfUser(game, user.id)) throw new HttpError(404, 'game_not_found', '找不到這場棋局');
      const action = gameMatch[3];
      if (!action && method === 'GET') {
        // HTTP refresh counts as presence: cancels disconnect grace and
        // resumes a paused move clock (see clock priority in timers).
        const fresh = ctx.notePresence(game, user.id);
        return ctx.sendJson(res, 200, { game: ctx.gameView(fresh, user.id) });
      }
      if (!action && method === 'DELETE') {
        if (game.mode === 'online') throw new HttpError(403, 'cannot_delete', '連線對局不能刪除');
        ctx.tx(() => {
          db.prepare('DELETE FROM moves WHERE game_id = ?').run(game.id);
          db.prepare('DELETE FROM records WHERE game_id = ?').run(game.id);
          db.prepare('DELETE FROM games WHERE id = ?').run(game.id);
        });
        stateCache.delete(game.id);
        ctx.clearMoveTimer(game.id);
        for (const key of [...disconnectTimers.keys()]) {
          if (key.startsWith(game.id + ':')) { clearTimeout(disconnectTimers.get(key)); disconnectTimers.delete(key); }
        }
        return ctx.sendJson(res, 200, { ok: true });
      }
      if (action === 'events' && method === 'POST') {
        const body = await ctx.readJson(req);
        const updated = ctx.submitEvent(game, user.id, body.seq, body.event);
        return ctx.sendJson(res, 200, { game: ctx.gameView(updated, user.id) });
      }
      if (action === 'resign' && method === 'POST') {
        const updated = ctx.resignGame(game, user.id);
        return ctx.sendJson(res, 200, { game: ctx.gameView(updated, user.id) });
      }
      if (action === 'undo' && method === 'POST') {
        if (game.mode === 'online') throw new HttpError(403, 'cannot_undo', '連線對局不能悔棋');
        if (game.status !== 'active') throw new HttpError(409, 'game_finished', '對局已結束');
        ctx.assertRulesCompatible(game);
        const events = ctx.gameEvents(game.id);
        // Roll back to the start of the player's last turn (their last move).
        let cut = -1;
        for (let i = events.length - 1; i >= 0; i--) {
          const ev = events[i];
          if (ev.kind === 'move' && ev.pieceId.startsWith('tribunal-')) { cut = i; break; }
        }
        if (cut < 0) throw new HttpError(409, 'nothing_to_undo', '沒有可悔的棋');
        ctx.tx(() => {
          db.prepare('DELETE FROM moves WHERE game_id = ? AND seq >= ?').run(game.id, cut);
          db.prepare('UPDATE games SET seq = ?, updated_at = ?, draw_offer_by = NULL WHERE id = ?')
            .run(cut, now(), game.id);
          ctx.onCommit(() => stateCache.delete(game.id));
        });
        return ctx.sendJson(res, 200, { game: ctx.gameView(ctx.getGame(game.id) as GameRow, user.id) });
      }
      if (action === 'replay' && method === 'GET') {
        // Read-only replay is always available, even for old-rules games
        // whose event stream no longer replays (finalState then null).
        const events = ctx.gameEvents(game.id);
        const compatible = ctx.rulesCompatible(game);
        const rawFinal = compatible ? ctx.gameState(game) : ctx.safeGameState(game);
        return ctx.sendJson(res, 200, {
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
      return ctx.sendJson(res, 200, {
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
      return ctx.sendJson(res, 200, {
        puzzles: PUZZLES.map((q) => ({ id: q.id, title: q.title, brief: q.brief, goalLabel: q.goalLabel, maxRounds: q.maxRounds, difficulty: q.difficulty })),
        campaign: ctx.campaignView(user.id).stages,
        tutorial: { title: TUTORIAL.title, steps: TUTORIAL.steps },
        daily: dailyChallenge(today),
        progress: ctx.getProgress(user.id),
      });
    }
    if (path === '/api/progress' && method === 'GET') {
      return ctx.sendJson(res, 200, { progress: ctx.getProgress(user.id) });
    }
    if (path === '/api/achievements' && method === 'GET') {
      ctx.refreshAchievements(user.id);
      const rows = db.prepare('SELECT achievement_id, unlocked_at FROM user_achievements WHERE user_id = ?').all(user.id) as { achievement_id: string; unlocked_at: number }[];
      const unlocked = new Map(rows.map((r) => [r.achievement_id, r.unlocked_at]));
      const claimRows = db.prepare('SELECT achievement_id, claimed_at FROM achievement_claims WHERE user_id = ?')
        .all(user.id) as { achievement_id: string; claimed_at: number }[];
      const claimed = new Map(claimRows.map((r) => [r.achievement_id, r.claimed_at]));
      return ctx.sendJson(res, 200, {
        achievements: ACHIEVEMENTS.map((a) => ({
          ...a, unlockedAt: unlocked.get(a.id) ?? null,
          claimedAt: claimed.get(a.id) ?? null,
          claimable: unlocked.has(a.id) && !claimed.has(a.id),
        })),
      });
    }
    const achievementClaim = path.match(/^\/api\/achievements\/([a-z0-9-]+)\/claim$/);
    if (achievementClaim && method === 'POST') {
      ctx.rateLimit('claim:' + user.id, 60, 60_000);
      const def = ACHIEVEMENTS.find((a) => a.id === achievementClaim[1]);
      if (!def) throw new HttpError(404, 'achievement_not_found', '找不到這個成就');
      ctx.refreshAchievements(user.id);
      const unlockedRow = db.prepare('SELECT achievement_id FROM user_achievements WHERE user_id = ? AND achievement_id = ?')
        .get(user.id, def.id);
      if (!unlockedRow) throw new HttpError(409, 'achievement_locked', '成就尚未解鎖');
      ctx.tx(() => {
        const info = db.prepare('INSERT OR IGNORE INTO achievement_claims (user_id, achievement_id, claimed_at) VALUES (?, ?, ?)')
          .run(user.id, def.id, now());
        if (Number(info.changes) === 0) throw new HttpError(409, 'already_claimed', '獎勵已領取');
        ctx.creditWallet(user.id, def.reward, 'achievement:' + def.id, 'achievement');
      });
      return ctx.sendJson(res, 200, { ok: true, reward: def.reward, wallet: ctx.walletView(user.id) });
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
      return ctx.sendJson(res, 200, {
        rating: user.rating ?? 1200,
        total: records.length, wins,
        losses: records.filter((r) => r.result === 'loss').length,
        draws: records.filter((r) => r.result === 'draw').length,
        winRate: records.length ? wins / records.length : 0,
        avgRounds: records.length ? records.reduce((a, r) => a + Number(r.rounds), 0) / records.length : 0,
        byMode, skillUse,
        progress: ctx.getProgress(user.id),
      });
    }
    if (path === '/api/leaderboard' && method === 'GET') {
      const rows = db.prepare(
        `SELECT u.display_name, u.rating,
           (SELECT COUNT(*) FROM records r WHERE r.user_id = u.id AND r.mode = 'online' AND r.result = 'win') AS wins,
           (SELECT COUNT(*) FROM records r WHERE r.user_id = u.id AND r.mode = 'online') AS games
         FROM users u ORDER BY u.rating DESC LIMIT 50`,
      ).all() as Record<string, unknown>[];
      return ctx.sendJson(res, 200, {
        leaderboard: rows.map((r) => ({ displayName: r.display_name, rating: r.rating, wins: r.wins, games: r.games })),
      });
    }


    // --- daily system: wallet / missions / checkin / shop / appearance ---
    if (path === '/api/wallet' && method === 'GET') {
      return ctx.sendJson(res, 200, { wallet: ctx.walletView(user.id) });
    }
    if (path === '/api/missions' && method === 'GET') {
      return ctx.sendJson(res, 200, ctx.missionsView(user.id));
    }
    const missionClaim = path.match(/^\/api\/missions\/([a-z0-9-]+)\/claim$/);
    if (missionClaim && method === 'POST') {
      ctx.rateLimit('claim:' + user.id, 60, 60_000);
      const def: MissionDef | undefined = MISSIONS.find((m) => m.id === missionClaim[1]);
      if (!def) throw new HttpError(404, 'mission_not_found', '找不到這個任務');
      const period = def.period === 'daily' ? ctx.dailyPeriod(now()) : ctx.weeklyPeriod(now());
      const progress = ctx.missionProgress(user.id, period)[def.metric] || 0;
      if (progress < def.target) {
        throw new HttpError(409, 'mission_incomplete', '任務尚未完成（' + progress + '/' + def.target + '）');
      }
      ctx.tx(() => {
        const info = db.prepare('INSERT OR IGNORE INTO mission_claims (user_id, period_key, mission_id, claimed_at) VALUES (?, ?, ?, ?)')
          .run(user.id, period.key, def.id, now());
        if (Number(info.changes) === 0) throw new HttpError(409, 'already_claimed', '獎勵已領取');
        ctx.creditWallet(user.id, def.reward, 'mission:' + period.key + ':' + def.id, 'mission');
      });
      return ctx.sendJson(res, 200, { ok: true, reward: def.reward, wallet: ctx.walletView(user.id), missions: ctx.missionsView(user.id) });
    }
    if (path === '/api/checkin' && method === 'GET') {
      return ctx.sendJson(res, 200, { checkin: ctx.checkinView(user.id) });
    }
    if (path === '/api/checkin' && method === 'POST') {
      ctx.rateLimit('checkin:' + user.id, 30, 60_000);
      // Date is server-side (Asia/Taipei); a repeat check-in the same day
      // is idempotent and never double-counts the streak. Check-in grants
      // a stamp/streak only — currency stays play-earned by design.
      const today = ctx.taipeiDateString(now());
      const info = db.prepare('INSERT OR IGNORE INTO checkins (user_id, date, created_at) VALUES (?, ?, ?)')
        .run(user.id, today, now());
      return ctx.sendJson(res, 200, {
        ok: true, alreadyCheckedIn: Number(info.changes) === 0,
        checkin: ctx.checkinView(user.id),
      });
    }
    if (path === '/api/shop' && method === 'GET') {
      const owned = ctx.ownedItemIds(user.id);
      return ctx.sendJson(res, 200, {
        wallet: ctx.walletView(user.id), appearance: ctx.appearanceView(user.id),
        items: SHOP_ITEMS.map((item) => ({ ...item, owned: owned.has(item.id) })),
      });
    }
    const purchase = path.match(/^\/api\/shop\/([a-z0-9-]+)\/purchase$/);
    if (purchase && method === 'POST') {
      ctx.rateLimit('shop:' + user.id, 60, 60_000);
      const item = SHOP_ITEMS.find((i) => i.id === purchase[1]);
      if (!item) throw new HttpError(404, 'item_not_found', '找不到這個商品');
      if (ctx.ownedItemIds(user.id).has(item.id)) {
        throw new HttpError(409, 'already_owned', '已經擁有這個外觀');
      }
      ctx.tx(() => {
        ctx.debitWallet(user.id, item.price, 'shop:' + item.id, 'shop-purchase');
        db.prepare('INSERT INTO user_inventory (user_id, item_id, acquired_at) VALUES (?, ?, ?)')
          .run(user.id, item.id, now());
      });
      return ctx.sendJson(res, 200, { ok: true, item, wallet: ctx.walletView(user.id), appearance: ctx.appearanceView(user.id) });
    }
    if (path === '/api/appearance' && method === 'GET') {
      return ctx.sendJson(res, 200, { appearance: ctx.appearanceView(user.id) });
    }
    if (path === '/api/appearance' && method === 'PUT') {
      ctx.rateLimit('appearance:' + user.id, 60, 60_000);
      const body = await ctx.readJson(req);
      const current = ctx.appearanceView(user.id);
      const owned = ctx.ownedItemIds(user.id);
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
      return ctx.sendJson(res, 200, { appearance: ctx.appearanceView(user.id) });
    }
    if (path === '/api/campaign' && method === 'GET') {
      return ctx.sendJson(res, 200, { campaign: ctx.campaignView(user.id) });
    }
    if (path === '/api/codex' && method === 'GET') {
      return ctx.sendJson(res, 200, { codex: ctx.codexView(user.id) });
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
        return ctx.sendJson(res, 200, { ok: true });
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
        const room = result ? ctx.getRoom(result.room_code) : null;
        const game = result ? ctx.getGame(result.game_id) : null;
        // Polling the matched game is also a presence heartbeat.
        const freshGame = game ? ctx.notePresence(game, user.id) : null;
        return ctx.sendJson(res, 200, {
          waiting: !!mine,
          room: room ? ctx.roomView(room, user.id) : null,
          game: freshGame ? ctx.gameView(freshGame, user.id) : null,
        });
      }
      // POST: queue / re-heartbeat / fillAi
      ctx.rateLimit('matchmaking:' + user.id, 60, 60_000);
      const body = await ctx.readJson(req);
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
        while (ctx.getRoom(code)) code = roomCode();
        const gameId = randomUUID();
        const t = now();
        // The player who waited longer hosts (tribunal); a fresh queuer
        // matching a waiting player therefore plays seaborn.
        const hostId = myEntry && myEntry.created_at < opponent.created_at ? user.id : opponent.user_id;
        const guestId = hostId === user.id ? opponent.user_id : user.id;
        ctx.tx(() => {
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
        ctx.armMoveTimer(ctx.getGame(gameId) as GameRow);
        const room = ctx.getRoom(code) as RoomRow;
        ctx.broadcastRoom(room);
        return ctx.sendJson(res, 200, { matched: true, room: ctx.roomView(room, user.id), game: ctx.gameView(ctx.getGame(gameId) as GameRow, user.id) });
      }
      if (fillAi) {
        db.prepare('DELETE FROM matchmaking WHERE user_id = ?').run(user.id);
        db.prepare('DELETE FROM matchmaking_results WHERE user_id = ?').run(user.id);
        const id = randomUUID();
        const t = now();
        db.prepare(`INSERT INTO games (id, mode, difficulty, rules_version, tribunal_user, seaborn_user, created_at, updated_at)
          VALUES (?, 'solo', 'hard', ?, ?, NULL, ?, ?)`).run(id, RULES_VERSION, user.id, t, t);
        return ctx.sendJson(res, 200, { matched: true, aiFill: true, game: ctx.gameView(ctx.getGame(id) as GameRow, user.id) });
      }
      // Queue (or heartbeat): keep the original created_at so wait time and
      // rating-window widening are not reset by re-POSTing.
      db.prepare('DELETE FROM matchmaking_results WHERE user_id = ?').run(user.id);
      db.prepare(`INSERT INTO matchmaking (user_id, rating, fill_ai, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET rating = excluded.rating, fill_ai = excluded.fill_ai,
          last_seen_at = excluded.last_seen_at`)
        .run(user.id, rating, fillAi ? 1 : 0, now(), now());
      return ctx.sendJson(res, 202, { matched: false, waiting: true, queueTtlMs: matchmakingTtlMs });
    }

    // --- rooms ---
    if (path === '/api/rooms' && method === 'POST') {
      ctx.rateLimit('rooms:' + user.id, 60, 60_000);
      let code = roomCode();
      while (ctx.getRoom(code)) code = roomCode();
      db.prepare('INSERT INTO rooms (code, host_user, created_at, expires_at) VALUES (?, ?, ?, ?)')
        .run(code, user.id, now(), now() + roomTtlMs);
      const room = ctx.getRoom(code) as RoomRow;
      return ctx.sendJson(res, 201, { room: ctx.roomView(room, user.id) });
    }
    const roomMatch = path.match(/^\/api\/rooms\/([A-Za-z0-9]{4,16})(\/(join|ready|leave|draw-offer|draw-accept|draw-decline|spectate))?$/);
    if (roomMatch) {
      const action = roomMatch[3];
      if (action === 'spectate' && method === 'GET') ctx.spectateRateLimit(ip, user.id);
      if (action === 'join' && method === 'POST') {
        ctx.rateLimit('join:' + ip, 120, 60_000);
        ctx.rateLimit('join-user:' + user.id, 60, 60_000);
      }
      const room = ctx.getRoom(roomMatch[1]);
      if (!room) throw new HttpError(404, 'room_not_found', '房間碼不存在或已過期');
      if (!action && method === 'GET') {
        ctx.requireRoomParticipant(room, user.id);
        ctx.assertRoomNotExpired(room);
        const game = room.game_id ? ctx.getGame(room.game_id) : null;
        const freshGame = game ? ctx.notePresence(game, user.id) : null;
        return ctx.sendJson(res, 200, { room: ctx.roomView(room, user.id), game: freshGame ? ctx.gameView(freshGame, user.id) : null });
      }
      if (action === 'spectate' && method === 'GET') {
        ctx.assertSpectatable(room);
        const game = room.game_id ? ctx.getGame(room.game_id) : null;
        return ctx.sendJson(res, 200, {
          room: ctx.roomView(room, user.id), spectating: true,
          game: game ? ctx.gameView(game, user.id) : null,
          chat: roomChats.get(room.code)?.entries || [],
        });
      }
      if (action === 'join' && method === 'POST') {
        ctx.assertRoomNotExpired(room);
        if (room.host_user === user.id) return ctx.sendJson(res, 200, { room: ctx.roomView(room, user.id) });
        if (room.status !== 'waiting' || room.guest_user) throw new HttpError(409, 'room_full', '房間已滿或已開局');
        db.prepare('UPDATE rooms SET guest_user = ?, guest_ready = 0, host_ready = 0 WHERE code = ?')
          .run(user.id, room.code);
        const updated = ctx.getRoom(room.code) as RoomRow;
        ctx.broadcastRoom(updated);
        return ctx.sendJson(res, 200, { room: ctx.roomView(updated, user.id) });
      }
      if (action === 'leave' && method === 'POST') {
        const result = ctx.leaveRoom(room, user.id);
        return ctx.sendJson(res, 200, {
          ok: true, closed: result.closed,
          room: result.room ? ctx.roomView(result.room, user.id) : null,
          game: result.room?.game_id
            ? ctx.gameView(ctx.getGame(result.room.game_id) as GameRow, user.id) : null,
        });
      }
      ctx.requireRoomParticipant(room, user.id);
      if (action === 'ready' && method === 'POST') {
        ctx.assertRoomNotExpired(room);
        if (room.status === 'finished') throw new HttpError(409, 'room_finished', '房間已結束');
        if (room.host_user === user.id) db.prepare('UPDATE rooms SET host_ready = 1 WHERE code = ?').run(room.code);
        else db.prepare('UPDATE rooms SET guest_ready = 1 WHERE code = ?').run(room.code);
        const updated = ctx.maybeStartRoom(ctx.getRoom(room.code) as RoomRow);
        ctx.broadcastRoom(updated);
        const game = updated.game_id ? ctx.getGame(updated.game_id) : null;
        return ctx.sendJson(res, 200, { room: ctx.roomView(updated, user.id), game: game ? ctx.gameView(game, user.id) : null });
      }
      if (action && action.startsWith('draw') && method === 'POST') {
        ctx.assertRoomNotExpired(room);
        const game = room.game_id ? ctx.getGame(room.game_id) : null;
        if (!game || game.status !== 'active') throw new HttpError(409, 'no_active_game', '沒有進行中的對局');
        ctx.assertRulesCompatible(game);
        if (action === 'draw-offer') {
          if (game.draw_offer_by && game.draw_offer_by !== user.id) {
            throw new HttpError(409, 'draw_offer_pending', '對方已提出求和，請接受或拒絕');
          }
          db.prepare('UPDATE games SET draw_offer_by = ? WHERE id = ?').run(user.id, game.id);
        } else if (action === 'draw-accept') {
          if (!game.draw_offer_by || game.draw_offer_by === user.id) {
            throw new HttpError(409, 'no_draw_offer', '對方尚未提出求和');
          }
          const finished = ctx.finishGame(game, null, 'draw');
          return ctx.sendJson(res, 200, { room: ctx.roomView(ctx.getRoom(room.code) as RoomRow, user.id), game: ctx.gameView(finished, user.id) });
        } else {
          if (!game.draw_offer_by || game.draw_offer_by === user.id) {
            throw new HttpError(409, 'no_draw_offer', '對方尚未提出求和');
          }
          db.prepare('UPDATE games SET draw_offer_by = NULL WHERE id = ?').run(game.id);
        }
        const updatedGame = ctx.getGame(game.id) as GameRow;
        ctx.broadcastGame(updatedGame);
        return ctx.sendJson(res, 200, { room: ctx.roomView(room, user.id), game: ctx.gameView(updatedGame, user.id) });
      }
    }

    throw new HttpError(404, 'not_found', '找不到這個 API');
  }
}
