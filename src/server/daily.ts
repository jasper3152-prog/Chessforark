// src/server/daily.ts — wallet, Taipei periods, missions/checkin/shop/appearance views.
// Stage A split of the former monolithic createApp closure: install
// functions register domain functions on the shared ctx (see context.ts);
// cross-domain calls go through ctx so registration order does not matter.
import { ACHIEVEMENTS, CAMPAIGN, CAMPAIGN_STAR_REWARD, DEFAULT_LINE_PACK, DEFAULT_THEME, MISSIONS, PUZZLES, SHOP_ITEMS, analyzeGameEvents } from '../content.ts';
import type { Reward } from '../content.ts';
import type { Difficulty, GameOptions, Side } from '../engine.ts';
import { HttpError, now } from './context.ts';
import type { Ctx, GameRow, Period  } from './context.ts';
import { randomUUID } from 'node:crypto';

export function installDaily(ctx: Ctx): void {
  const { db } = ctx;
  // ---- wallet: currency/materials are minted ONLY by server-verified play
  // (finished games, mission/achievement claims, campaign stars). There is
  // deliberately no client-facing grant endpoint; every credit carries an
  // idempotent source_key so replays/retries can never double-pay. ----
  ctx.ensureWallet = function ensureWallet(userId: string): { coins: number; shards: number } {
    db.prepare('INSERT OR IGNORE INTO wallets (user_id, coins, shards, updated_at) VALUES (?, 0, 0, ?)')
      .run(userId, now());
    const row = db.prepare('SELECT coins, shards FROM wallets WHERE user_id = ?').get(userId) as { coins: number; shards: number };
    return row;
  }
  ctx.creditWallet = function creditWallet(userId: string, reward: Reward, sourceKey: string, sourceType: string): boolean {
    return ctx.tx(() => {
      ctx.ensureWallet(userId);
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
  ctx.debitWallet = function debitWallet(userId: string, price: Reward, sourceKey: string, sourceType: string): void {
    ctx.tx(() => {
      ctx.ensureWallet(userId);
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
  ctx.gameRewards = function gameRewards(gameId: string, userId: string) {
    const rows = db.prepare(
      "SELECT currency, amount, source_type, created_at FROM wallet_ledger WHERE user_id = ? AND source_key LIKE ? ORDER BY created_at")
      .all(userId, 'game:' + gameId + ':%') as Record<string, unknown>[];
    return rows.map((r) => ({ currency: r.currency, amount: r.amount, source: r.source_type, at: r.created_at }));
  }
  ctx.walletView = function walletView(userId: string) {
    const wallet = ctx.ensureWallet(userId);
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
  ctx.taipeiDateString = function taipeiDateString(at: number): string {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date(at));
  }
  ctx.taipeiDayStartMs = function taipeiDayStartMs(dateStr: string): number {
    const [y, m, d] = dateStr.split('-').map(Number);
    return Date.UTC(y, m - 1, d) - 8 * 3600_000;
  }
  ctx.addDays = function addDays(dateStr: string, days: number): string {
    const [y, m, d] = dateStr.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
  }
  ctx.dailyPeriod = function dailyPeriod(at: number): Period {
    const date = ctx.taipeiDateString(at);
    const startAt = ctx.taipeiDayStartMs(date);
    return { key: 'daily:' + date, startAt, endAt: startAt + 24 * 3600_000 };
  }
  ctx.weeklyPeriod = function weeklyPeriod(at: number): Period {
    const date = ctx.taipeiDateString(at);
    const [y, m, d] = date.split('-').map(Number);
    const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0=Sun
    const monday = ctx.addDays(date, -((dow + 6) % 7));
    const startAt = ctx.taipeiDayStartMs(monday);
    return { key: 'weekly:' + monday, startAt, endAt: startAt + 7 * 24 * 3600_000 };
  }

  // ---- daily system helpers ----
  /** Mission progress is derived server-side from finished games in the
   *  period (records + per-side event analysis); clients only claim. */
  ctx.missionProgress = function missionProgress(userId: string, period: Period): Record<string, number> {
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
      const side = ctx.sideOfUser(g, userId);
      if (!side) continue;
      progress.gamesPlayed += 1;
      if (g.winner_side === side) progress.wins += 1;
      if (g.mode === 'online') progress.onlineGames += 1;
      if (['puzzle', 'daily', 'campaign'].includes(g.mode) && g.winner_side === 'tribunal' && side === 'tribunal') {
        progress.contentClears += 1;
      }
      if (ctx.rulesCompatible(g)) {
        try {
          const mine = analyzeGameEvents(g.difficulty as Difficulty, ctx.gameEvents(g.id),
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
  ctx.missionsView = function missionsView(userId: string) {
    const at = now();
    const periods = { daily: ctx.dailyPeriod(at), weekly: ctx.weeklyPeriod(at) };
    const progressByPeriod = {
      daily: ctx.missionProgress(userId, periods.daily),
      weekly: ctx.missionProgress(userId, periods.weekly),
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
  ctx.ownedItemIds = function ownedItemIds(userId: string): Set<string> {
    const rows = db.prepare('SELECT item_id FROM user_inventory WHERE user_id = ?').all(userId) as { item_id: string }[];
    return new Set([DEFAULT_THEME, DEFAULT_LINE_PACK, ...rows.map((r) => r.item_id)]);
  }
  ctx.appearanceView = function appearanceView(userId: string) {
    const row = db.prepare('SELECT theme, line_pack FROM user_appearance WHERE user_id = ?')
      .get(userId) as { theme: string; line_pack: string } | undefined;
    return {
      theme: row?.theme || DEFAULT_THEME,
      linePack: row?.line_pack || DEFAULT_LINE_PACK,
      owned: [...ctx.ownedItemIds(userId)],
    };
  }
  ctx.checkinView = function checkinView(userId: string) {
    const today = ctx.taipeiDateString(now());
    const rows = db.prepare('SELECT date FROM checkins WHERE user_id = ? ORDER BY date DESC LIMIT 400')
      .all(userId) as { date: string }[];
    const dates = new Set(rows.map((r) => r.date));
    let streak = 0;
    let cursor = dates.has(today) ? today : ctx.addDays(today, -1);
    while (dates.has(cursor)) { streak += 1; cursor = ctx.addDays(cursor, -1); }
    return {
      today, checkedInToday: dates.has(today), streak,
      total: rows.length, lastDate: rows[0]?.date ?? null,
      history: rows.slice(0, 30).map((r) => r.date),
    };
  }
  ctx.campaignView = function campaignView(userId: string) {
    const rows = db.prepare('SELECT stage_id, stars, best_rounds FROM campaign_stars WHERE user_id = ?')
      .all(userId) as { stage_id: string; stars: number; best_rounds: number | null }[];
    const byStage = new Map(rows.map((r) => [r.stage_id, r]));
    const stages = CAMPAIGN.map((stage) => ({
      id: stage.id, title: stage.title, brief: stage.brief, difficulty: stage.difficulty,
      aiStyle: stage.aiStyle,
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
  ctx.codexView = function codexView(userId: string) {
    ctx.refreshAchievements(userId);
    const progress = ctx.getProgress(userId);
    const list = (key: string): string[] => Array.isArray(progress[key]) ? progress[key] as string[] : [];
    const unlocked = new Set((db.prepare('SELECT achievement_id FROM user_achievements WHERE user_id = ?')
      .all(userId) as { achievement_id: string }[]).map((r) => r.achievement_id));
    const owned = ctx.ownedItemIds(userId);
    const campaign = ctx.campaignView(userId);
    const checkin = ctx.checkinView(userId);
    // Units encountered across the player's recent games (both sides).
    const encountered = new Set<string>();
    const recent = db.prepare(
      'SELECT * FROM games WHERE tribunal_user = ? OR seaborn_user = ? ORDER BY updated_at DESC LIMIT 100')
      .all(userId, userId) as GameRow[];
    for (const g of recent) {
      const state = ctx.safeGameState(g);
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
}
