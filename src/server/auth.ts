// src/server/auth.ts — users/sessions + Google binding.
// Stage A split of the former monolithic createApp closure: install
// functions register domain functions on the shared ctx (see context.ts);
// cross-domain calls go through ctx so registration order does not matter.
import { HttpError, cleanDisplayName, newToken, now, sha256 } from './context.ts';
import type { Ctx, GameRow, UserRow  } from './context.ts';
import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';

export function installAuth(ctx: Ctx): void {
  const { db, disconnectTimers, google, fetchImpl, sessionTtlMs } = ctx;
  // ---- users / sessions ----
  ctx.publicUser = function publicUser(u: UserRow) {
    return { id: u.id, displayName: u.display_name, isGuest: u.is_guest === 1, bound: !!u.google_sub, rating: u.rating ?? 1200 };
  }
  ctx.createSession = function createSession(userId: string): string {
    const token = newToken();
    db.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
      .run(sha256(token), userId, now() + sessionTtlMs, now());
    return token;
  }
  ctx.authUser = function authUser(req: IncomingMessage): UserRow {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!token) throw new HttpError(401, 'unauthorized', '需要登入');
    const row = db.prepare(
      'SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?',
    ).get(sha256(token), now()) as UserRow | undefined;
    if (!row) throw new HttpError(401, 'unauthorized', '登入已過期，請重新登入');
    return row;
  }
  ctx.userByToken = function userByToken(token: string): UserRow | null {
    if (!token) return null;
    const row = db.prepare(
      'SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?',
    ).get(sha256(token), now()) as UserRow | undefined;
    return row || null;
  }

  // ---- Google binding ----
  ctx.mergeGuestInto = function mergeGuestInto(guest: UserRow, target: UserRow): void {
    // Reassign everything the guest owns; saves/records/settings survive.
    // Tables with per-user uniqueness use UPDATE OR IGNORE + delete the
    // residual guest rows, so a shared game/record can never abort the merge.
    ctx.tx(() => {
      // Self-games: guest and target were opponents. An active one is
      // settled as a draw (no Elo, one record); a finished one keeps a
      // single record (handled by the OR IGNORE below).
      const selfGames = db.prepare(
        `SELECT * FROM games WHERE (tribunal_user = ? AND seaborn_user = ?)
           OR (tribunal_user = ? AND seaborn_user = ?)`)
        .all(guest.id, target.id, target.id, guest.id) as GameRow[];
      for (const g of selfGames) {
        if (g.status === 'active') {
          ctx.clearMoveTimer(g.id);
          for (const key of [...disconnectTimers.keys()]) {
            if (key.startsWith(g.id + ':')) { clearTimeout(disconnectTimers.get(key)); disconnectTimers.delete(key); }
          }
          const state = ctx.safeGameState(g);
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
      const guestWallet = ctx.ensureWallet(guest.id);
      ctx.ensureWallet(target.id);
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

  ctx.handleGoogleCallback = async function handleGoogleCallback(code: string, state: string): Promise<UserRow> {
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
      ctx.mergeGuestInto(user, existing);
      return existing;
    }
    db.prepare('UPDATE users SET google_sub = ?, is_guest = 0, display_name = ?, last_login_at = ? WHERE id = ?')
      .run(info.sub, cleanDisplayName(info.name, user.display_name), now(), user.id);
    return db.prepare('SELECT * FROM users WHERE id = ?').get(user.id) as UserRow;
  }
}
