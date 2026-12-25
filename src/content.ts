// Single-player content, achievements and lines. Data-driven; all text original.
import type { Difficulty, GameEvent, GameOptions, GameState, SetupPiece, Side } from './engine.ts';
import { applyEvent, createGame, terrainCounts, willBeTrapped } from './engine.ts';

const P = (side: Side, type: SetupPiece['type'], x: number, y: number, extra: Partial<SetupPiece> = {}): SetupPiece =>
  ({ side, type, x, y, ...extra });
const TK = P('tribunal', 'king', 4, 7);
const SK = (shield = true) => P('seaborn', 'king', 4, 0, { shield });

export type PuzzleGoal = 'win' | 'breakShield' | 'captureQueen' | 'promote' | 'rescue' | 'territory';
export interface Puzzle {
  id: string; title: string; brief: string; goal: PuzzleGoal; goalLabel: string;
  maxRounds: number; difficulty: Difficulty; options: GameOptions;
}

export const PUZZLES: Puzzle[] = [
  { id: 'p01', title: '細劍破心', brief: '艾麗妮斜線直取無盾核心。', goal: 'win', goalLabel: '1 回合內擊破核心', maxRounds: 1, difficulty: 'beginner',
    options: { setup: { pieces: [TK, P('tribunal', 'queen', 3, 1), SK(false), P('seaborn', 'pawn', 0, 1)] } } },
  { id: 'p02', title: '騎士躍海', brief: '巡海騎士跳過海水，一擊破心。', goal: 'win', goalLabel: '1 回合內擊破核心', maxRounds: 1, difficulty: 'beginner',
    options: { setup: { pieces: [TK, P('tribunal', 'knight', 2, 2), P('seaborn', 'king', 4, 1, { shield: false })] } } },
  { id: 'p03', title: '守夜人升變', brief: '守夜人斜吃核心並升變。', goal: 'win', goalLabel: '1 回合內擊破核心', maxRounds: 1, difficulty: 'beginner',
    options: { setup: { pieces: [TK, P('tribunal', 'pawn', 3, 1), SK(false)] } } },
  { id: 'p04', title: '燈塔破盾', brief: '燈塔守衛直線轟擊，先碎潮汐護盾。', goal: 'breakShield', goalLabel: '1 回合內擊碎核心護盾', maxRounds: 1, difficulty: 'beginner',
    options: { setup: { pieces: [P('tribunal', 'king', 0, 7), P('tribunal', 'rook', 4, 3), SK(true)] } } },
  { id: 'p05', title: '標記潮母', brief: '審判官斜線獵殺潮母。', goal: 'captureQueen', goalLabel: '1 回合內擊敗潮母', maxRounds: 1, difficulty: 'normal',
    options: { setup: { pieces: [TK, P('tribunal', 'bishop', 2, 4), SK(true), P('seaborn', 'queen', 5, 1)] } } },
  { id: 'p06', title: '手炮退潮', brief: '先移動，再用艾麗妮手炮把獵手推入燈光使其受困，接著破心。', goal: 'win', goalLabel: '3 回合內擊破核心', maxRounds: 3, difficulty: 'normal',
    options: { setup: { pieces: [TK, P('tribunal', 'queen', 3, 2), P('tribunal', 'pawn', 4, 6), SK(false), P('seaborn', 'knight', 3, 1)],
      terrainCells: [{ x: 3, y: 0, terrain: 'light' }] } } },
  { id: 'p07', title: '結陣救援', brief: '艾麗妮困在海水裡。移動守夜人後以結陣救援她。', goal: 'rescue', goalLabel: '1 回合內解除艾麗妮受困', maxRounds: 1, difficulty: 'normal',
    options: { setup: { pieces: [TK, P('tribunal', 'queen', 4, 3, { trapped: true }), P('tribunal', 'pawn', 3, 4), SK(true)],
      terrainCells: [{ x: 4, y: 3, terrain: 'sea' }], resources: { tribunal: 3 } } } },
  { id: 'p08', title: '航道點燈', brief: '用照亮航道與提燈躍擊把燈光推過中線。', goal: 'territory', goalLabel: '2 回合內燈光達 18 格', maxRounds: 2, difficulty: 'normal',
    options: { setup: { pieces: [TK, P('tribunal', 'rook', 3, 4), P('tribunal', 'knight', 5, 4), SK(true)],
      resources: { tribunal: 5 } } } },
  { id: 'p09', title: '升變抉擇', brief: '守夜人抵達底線，選擇升變形態。', goal: 'promote', goalLabel: '1 回合內完成升變', maxRounds: 1, difficulty: 'beginner',
    options: { setup: { pieces: [TK, P('tribunal', 'pawn', 2, 1), P('seaborn', 'king', 6, 0, { shield: true })] } } },
  { id: 'p10', title: '滿潮前夜', brief: '殘局決戰：破盾、避開獵手、擊破深海之心。', goal: 'win', goalLabel: '4 回合內擊破核心', maxRounds: 4, difficulty: 'hard',
    options: { setup: { pieces: [P('tribunal', 'king', 4, 7), P('tribunal', 'queen', 2, 3), P('tribunal', 'rook', 4, 4), P('tribunal', 'pawn', 3, 5),
      SK(true), P('seaborn', 'queen', 6, 1), P('seaborn', 'knight', 5, 3), P('seaborn', 'pawn', 4, 2)],
      resources: { tribunal: 4, seaborn: 2 } } } },
];

export function puzzleComplete(puzzle: Puzzle, state: GameState): boolean {
  const seaKing = state.pieces.find((p) => p.side === 'seaborn' && p.type === 'king');
  switch (puzzle.goal) {
    case 'win': return state.winner === 'tribunal';
    case 'breakShield': return !!seaKing && seaKing.alive && !seaKing.shield;
    case 'captureQueen': return !state.pieces.some((p) => p.alive && p.side === 'seaborn' && p.type === 'queen');
    case 'promote': return state.pieces.some((p) => p.alive && p.side === 'tribunal' && p.y === 0 && p.type !== 'pawn' && p.type !== 'king');
    case 'rescue': {
      const queen = state.pieces.find((p) => p.side === 'tribunal' && p.type === 'queen');
      return !!queen && queen.alive && !willBeTrapped(state, queen) && state.stats.skills > 0;
    }
    case 'territory': return terrainCounts(state).light >= 18;
  }
}

/**
 * Named AI personality styles. The name type lives here (content data) and
 * src/ai.ts imports it as a type only, so content never imports ai.ts and
 * there is no import cycle; ai.ts owns the numeric weights per style.
 */
export type AiStyleName = 'balanced' | 'territory' | 'hunter' | 'skill';
export const AI_STYLE_LABELS: Record<AiStyleName, string> = {
  balanced: '均衡型', territory: '鋪地壓制型', hunter: '獵手斬殺型', skill: '技能連招型',
};
export interface CampaignStage {
  id: string; title: string; brief: string; difficulty: Difficulty; options: GameOptions;
  /** Seaborn AI personality for this stage (see AI_PERSONALITIES in ai.ts). */
  aiStyle: AiStyleName;
}
export const CAMPAIGN: CampaignStage[] = [
  { id: 'c1', title: '鹽風海岸', brief: '海嗣初現，守住燈光。敵方風格：均衡型。', difficulty: 'beginner', aiStyle: 'balanced', options: {} },
  { id: 'c2', title: '退潮礁岩', brief: '礁岩逼近航道。敵方風格：鋪地壓制型。', difficulty: 'beginner', aiStyle: 'territory', options: { setup: { resources: { seaborn: 2 } } } },
  { id: 'c3', title: '溺亡祭壇', brief: '祭司牽引著海水。敵方風格：技能連招型。', difficulty: 'normal', aiStyle: 'skill', options: {} },
  { id: 'c4', title: '獵手之夜', brief: '獵手成群，提燈而行。敵方風格：獵手斬殺型。', difficulty: 'normal', aiStyle: 'hunter', options: { setup: { resources: { seaborn: 3 } } } },
  { id: 'c5', title: '漲潮判令', brief: '判令卡模式開啟。敵方風格：技能連招型。', difficulty: 'normal', aiStyle: 'skill', options: { cards: true, seed: 501 } },
  { id: 'c6', title: '深海迴廊', brief: '海水已漫過中線。敵方風格：鋪地壓制型。', difficulty: 'hard', aiStyle: 'territory',
    options: { setup: { terrainCells: [{ x: 3, y: 3, terrain: 'sea' }, { x: 4, y: 3, terrain: 'sea' }, { x: 3, y: 4, terrain: 'sea' }, { x: 4, y: 4, terrain: 'sea' }] } } },
  { id: 'c7', title: '潮母產卵場', brief: '阻止幼體淹沒海岸。敵方風格：技能連招型。', difficulty: 'hard', aiStyle: 'skill', options: { cards: true, seed: 701 } },
  { id: 'c8', title: '滿潮決戰', brief: '擊破深海之心，退回深海。敵方風格：獵手斬殺型。', difficulty: 'challenge', aiStyle: 'hunter', options: { cards: true, seed: 801 } },
];

export const TUTORIAL = {
  id: 'tutorial',
  title: '審判庭入門',
  options: {
    setup: {
      pieces: [TK, P('tribunal', 'queen', 3, 5), P('tribunal', 'pawn', 4, 5), P('tribunal', 'knight', 2, 5),
        SK(true), P('seaborn', 'pawn', 4, 2), P('seaborn', 'knight', 5, 2)],
      terrainCells: [{ x: 4, y: 3, terrain: 'sea' }, { x: 3, y: 3, terrain: 'sea' }],
      resources: { tribunal: 4, seaborn: 1 },
    },
  } as GameOptions,
  difficulty: 'beginner' as Difficulty,
  steps: [
    { title: '移動', text: '點選一顆審判庭棋子，再點亮起的格子移動。海水是敵對地板，踏入會受困一回合，但能獲得 1 燈火。', check: 'move' },
    { title: '技能', text: '移動後，任一友軍可以放一次技能（消耗燈火＋冷卻），或結束回合。試著放一次技能。', check: 'skill' },
    { title: '領地與潮汐', text: '吃子、技能與潮汐會一格一格推進領地，推進前會預告。結束回合，觀察海嗣行動。', check: 'endTurn' },
    { title: '擊破核心', text: '核心有護盾擋第一次攻擊，破盾能得燈火並推進領地。第 14 回合起進入滿潮決戰（入門第 18 回合），護盾消散且無法恢復。自由對弈，擊破深海之心獲勝。', check: 'win' },
  ],
};

/** Deterministic daily challenge from a YYYY-MM-DD date string. */
export function dailyChallenge(date: string): { date: string; puzzleId: string; difficulty: Difficulty } {
  let h = 0;
  for (const ch of date) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const puzzle = PUZZLES[h % PUZZLES.length];
  const difficulties: Difficulty[] = ['beginner', 'normal', 'normal', 'hard'];
  return { date, puzzleId: puzzle.id, difficulty: difficulties[h % difficulties.length] };
}

export interface Reward { coins: number; shards: number; }
export interface AchievementDef { id: string; name: string; desc: string; reward: Reward; }
export const ACHIEVEMENTS: AchievementDef[] = [
  { id: 'first-win', name: '初次判決', desc: '贏得第一場對局' , reward: { coins: 50, shards: 2 } },
  { id: 'ten-wins', name: '海岸守望', desc: '累計贏得 10 場' , reward: { coins: 200, shards: 10 } },
  { id: 'online-win', name: '決鬥判令', desc: '贏得一場連線對局' , reward: { coins: 80, shards: 4 } },
  { id: 'puzzle-1', name: '殘局入門', desc: '完成一個殘局挑戰' , reward: { coins: 30, shards: 1 } },
  { id: 'puzzle-all', name: '殘局大師', desc: '完成全部 10 個殘局' , reward: { coins: 300, shards: 15 } },
  { id: 'campaign-1', name: '遠征啟程', desc: '通過潮汐遠征第 1 關' , reward: { coins: 50, shards: 2 } },
  { id: 'campaign-clear', name: '滿潮退散', desc: '通過潮汐遠征全部 8 關' , reward: { coins: 400, shards: 20 } },
  { id: 'daily-1', name: '每日守夜', desc: '完成一次每日挑戰' , reward: { coins: 40, shards: 2 } },
  { id: 'cards-win', name: '判令執行', desc: '在判令卡模式獲勝' , reward: { coins: 80, shards: 4 } },
  { id: 'trap-master', name: '燈光陷阱', desc: '單場使敵人受困 3 次以上並獲勝' , reward: { coins: 100, shards: 5 } },
  { id: 'skill-master', name: '提燈連招', desc: '單場使用技能 8 次以上並獲勝' , reward: { coins: 100, shards: 5 } },
  { id: 'irene-survives', name: '提燈不熄', desc: '艾麗妮存活並獲勝' , reward: { coins: 60, shards: 3 } },
  { id: 'comeback', name: '絕境判決', desc: '艾麗妮被擊敗後仍獲勝' , reward: { coins: 120, shards: 6 } },
  { id: 'speed-win', name: '迅捷審判', desc: '15 回合內獲勝' , reward: { coins: 80, shards: 4 } },
  { id: 'rating-1400', name: '審判庭菁英', desc: '連線排名分達 1400' , reward: { coins: 250, shards: 12 } },
];

export interface AchievementStats {
  wins: number; onlineWins: number; puzzlesDone: number; campaignDone: number;
  dailyDone: number; cardsWin: boolean; trappedInWin: number; skillsInWin: number;
  ireneAliveWin: boolean; comebackWin: boolean; speedWin: boolean; rating: number;
}
export function evaluateAchievements(s: AchievementStats): string[] {
  const out: string[] = [];
  if (s.wins >= 1) out.push('first-win');
  if (s.wins >= 10) out.push('ten-wins');
  if (s.onlineWins >= 1) out.push('online-win');
  if (s.puzzlesDone >= 1) out.push('puzzle-1');
  if (s.puzzlesDone >= PUZZLES.length) out.push('puzzle-all');
  if (s.campaignDone >= 1) out.push('campaign-1');
  if (s.campaignDone >= CAMPAIGN.length) out.push('campaign-clear');
  if (s.dailyDone >= 1) out.push('daily-1');
  if (s.cardsWin) out.push('cards-win');
  if (s.trappedInWin >= 3) out.push('trap-master');
  if (s.skillsInWin >= 8) out.push('skill-master');
  if (s.ireneAliveWin) out.push('irene-survives');
  if (s.comebackWin) out.push('comeback');
  if (s.speedWin) out.push('speed-win');
  if (s.rating >= 1400) out.push('rating-1400');
  return out;
}

/** Original restrained lines for key moments (not official quotes). */
export const LINES: Record<string, string[]> = {
  start: ['提燈已點上，Doctor。守住海岸線。', '海潮在漲。判決，從第一步開始。'],
  capture: ['判決執行。', '又退回去一格。'],
  trapped: ['海水纏住了腳步……下一回合再戰。', '受困不是退縮的理由。'],
  skill: ['燈火所至，皆為審判庭的領地。'],
  ireneDown: ['我還站得起來……提燈交給你們了，繼續前進。'],
  threat: ['警告，Doctor。核心正在被盯上。'],
  win: ['滿潮已退。海岸線，守住了。'],
  lose: ['這次是海潮贏了。下一次，我們會更堅定。'],
  card: ['判令已下。'],
};
/** Shop line packs (original lines; missing triggers fall back to default). */
export const LINE_PACKS: Record<string, Record<string, string[]>> = {
  'lines-default': LINES,
  'lines-calm': {
    start: ['提燈已點上。先看清潮汐，再落子，Doctor。'],
    capture: ['一格，退回去。'],
    skill: ['燈火所至，秩序所至。'],
    trapped: ['受困一回合。呼吸，等待。'],
    threat: ['核心被盯上了。冷靜應對。'],
    win: ['滿潮已退。海岸線，守住了。'],
    lose: ['這次退一步。下一次，我們更堅定。'],
    card: ['判令已下。'],
    ireneDown: ['提燈交給你們了。繼續前進。'],
  },
  'lines-stern': {
    start: ['判決開始。海嗣，一步也不許越線。'],
    capture: ['判決執行。退回深海。'],
    skill: ['燈火即律法，違者受困。'],
    trapped: ['受困不是藉口。下一回合，討回來。'],
    threat: ['警告。核心若失守，判決由我親自執行。'],
    win: ['滿潮退散。海岸線，無人越界。'],
    lose: ['這次是海潮贏了。記住這份恥辱，下次討回。'],
    card: ['判令已下，不容置疑。'],
    ireneDown: ['我還站得起來。提燈不熄，判決不停。'],
  },
  'lines-fulltide': {
    start: ['滿潮將至，提燈照亮前路。深海，退回深海。'],
    capture: ['潮水退了一格，判決進了一步。'],
    skill: ['燈火連成海岸線，滿潮也沖不散。'],
    trapped: ['海水纏腳，燈火未熄。等我一回合。'],
    threat: ['滿潮在盯著核心。守住它，Doctor。'],
    win: ['滿潮已退，海岸線守住了。這是我們的判決。'],
    lose: ['潮水暫勝。燈還亮著，我們會回來。'],
    card: ['滿潮判令，已下。'],
    ireneDown: ['提燈交給你們了。滿潮之前，不要熄燈。'],
  },
};
export function pickLine(trigger: string, seed: number, packId: string = 'lines-default'): string {
  const pack = LINE_PACKS[packId] || LINES;
  const lines = pack[trigger] || LINES[trigger] || LINES.start;
  return lines[Math.abs(seed) % lines.length];
}

/**
 * Offline finish reward mirroring the backend solo/campaign table
 * (src/server/games.ts grantFinishRewards) so local settlement feedback
 * matches what the server would pay. Online/content first-clear rewards
 * stay server-only.
 */
export function localFinishReward(
  difficulty: Difficulty, outcome: 'win' | 'draw' | 'loss', campaign: boolean,
): Reward {
  if (campaign) return outcome === 'win' ? { coins: 40, shards: 2 } : { coins: 5, shards: 0 };
  if (outcome === 'win') {
    return {
      beginner: { coins: 20, shards: 1 }, normal: { coins: 30, shards: 2 },
      hard: { coins: 45, shards: 3 }, challenge: { coins: 60, shards: 4 },
    }[difficulty];
  }
  return outcome === 'draw' ? { coins: 10, shards: 0 } : { coins: 5, shards: 0 };
}

// ---- per-side game analysis (achievements / missions, anti-farm) ----
export interface SideStats { moves: number; skills: number; cards: number; captures: number; trapsInflicted: number; }
export interface GameAnalysis { tribunal: SideStats; seaborn: SideStats; finalState: GameState; }

/**
 * Replay events step by step and attribute every contribution to the side
 * that caused it. Engine-wide counters (state.stats) mix both sides, so
 * achievements/missions must not read them directly: a seaborn winner must
 * not inherit the tribunal player's skill/trap counts (and vice versa).
 * Traps only count when an *enemy* piece newly becomes trapped; walking
 * your own piece into hostile terrain earns nothing here.
 */
export function analyzeGameEvents(
  difficulty: Difficulty, events: GameEvent[], options: GameOptions = {},
): GameAnalysis {
  const blank = (): SideStats => ({ moves: 0, skills: 0, cards: 0, captures: 0, trapsInflicted: 0 });
  const out: Record<Side, SideStats> = { tribunal: blank(), seaborn: blank() };
  let state = createGame(difficulty, options);
  for (const event of events) {
    const actor = state.turn;
    // Tide traps landing on endTurn belong to the tide's side, not the
    // player who happened to end the turn.
    const credit: Side = event.kind === 'endTurn' && state.pendingTide ? state.pendingTide.side : actor;
    const trappedBefore = new Set(
      state.pieces.filter((q) => q.alive && q.trappedUntil >= state.turnIndex).map((q) => q.id));
    const capturesBefore = state.stats.captures;
    const next = applyEvent(state, event);
    if (event.kind === 'move') out[actor].moves += 1;
    if (event.kind === 'skill') out[actor].skills += 1;
    if (event.kind === 'card') out[actor].cards += 1;
    out[actor].captures += Math.max(0, next.stats.captures - capturesBefore);
    for (const q of next.pieces) {
      if (!q.alive || q.side === credit) continue;
      if (q.trappedUntil >= next.turnIndex && !trappedBefore.has(q.id)) out[credit].trapsInflicted += 1;
    }
    state = next;
  }
  return { tribunal: out.tribunal, seaborn: out.seaborn, finalState: state };
}

/** Campaign star settlement: 1 win, +1 fast (<=18 rounds), +1 Irene alive. */
export function campaignStars(state: GameState): number {
  let stars = 1;
  if (state.round <= 18) stars += 1;
  if (state.pieces.some((q) => q.alive && q.side === 'tribunal' && q.type === 'queen')) stars += 1;
  return stars;
}
export const CAMPAIGN_STAR_REWARD: Reward = { coins: 40, shards: 2 };

// ---- daily system: missions, shop (cosmetics only) ----
export type MissionMetric =
  | 'gamesPlayed' | 'wins' | 'onlineGames' | 'skillsUsed' | 'trapsInflicted'
  | 'captures' | 'contentClears' | 'cardsPlayed';
export interface MissionDef {
  id: string; period: 'daily' | 'weekly'; title: string; desc: string;
  metric: MissionMetric; target: number; reward: Reward;
}
export const MISSIONS: MissionDef[] = [
  { id: 'daily-play-1', period: 'daily', title: '守夜一局', desc: '完成 1 場對局', metric: 'gamesPlayed', target: 1, reward: { coins: 30, shards: 1 } },
  { id: 'daily-win-1', period: 'daily', title: '今日判決', desc: '贏得 1 場對局', metric: 'wins', target: 1, reward: { coins: 40, shards: 2 } },
  { id: 'daily-content-1', period: 'daily', title: '殘局／遠征', desc: '完成 1 次殘局、每日挑戰或遠征關卡', metric: 'contentClears', target: 1, reward: { coins: 30, shards: 1 } },
  { id: 'daily-skill-5', period: 'daily', title: '提燈連招', desc: '使用技能 5 次', metric: 'skillsUsed', target: 5, reward: { coins: 40, shards: 2 } },
  { id: 'daily-trap-2', period: 'daily', title: '燈光陷阱', desc: '使敵人受困 2 次', metric: 'trapsInflicted', target: 2, reward: { coins: 40, shards: 2 } },
  { id: 'weekly-play-5', period: 'weekly', title: '海岸巡守', desc: '本週完成 5 場對局', metric: 'gamesPlayed', target: 5, reward: { coins: 120, shards: 5 } },
  { id: 'weekly-win-3', period: 'weekly', title: '三度判決', desc: '本週贏得 3 場對局', metric: 'wins', target: 3, reward: { coins: 150, shards: 6 } },
  { id: 'weekly-online-1', period: 'weekly', title: '連線決鬥', desc: '本週完成 1 場連線對局', metric: 'onlineGames', target: 1, reward: { coins: 100, shards: 4 } },
  { id: 'weekly-skill-20', period: 'weekly', title: '燈火不熄', desc: '本週使用技能 20 次', metric: 'skillsUsed', target: 20, reward: { coins: 150, shards: 6 } },
  { id: 'weekly-content-3', period: 'weekly', title: '遠征補給', desc: '本週完成 3 次殘局、每日挑戰或遠征關卡', metric: 'contentClears', target: 3, reward: { coins: 120, shards: 5 } },
];

export interface ShopItem {
  id: string; kind: 'theme' | 'linePack'; name: string; desc: string;
  price: Reward; // pure cosmetics: never affects rules, stats or matchmaking
}
export const SHOP_ITEMS: ShopItem[] = [
  { id: 'theme-lantern', kind: 'theme', name: '提燈原色', desc: '預設外觀：炭灰面板與提燈暖光', price: { coins: 0, shards: 0 } },
  { id: 'theme-parchment', kind: 'theme', name: '羊皮紙判令', desc: '羊皮紙底色與墨字判令', price: { coins: 80, shards: 0 } },
  { id: 'theme-deep-sea', kind: 'theme', name: '深海墨綠', desc: '深海墨綠藍與潮汐微光', price: { coins: 180, shards: 4 } },
  { id: 'theme-full-tide', kind: 'theme', name: '滿潮金紋', desc: '黑白金審判庭紋章', price: { coins: 260, shards: 8 } },
  { id: 'lines-default', kind: 'linePack', name: '守夜台詞', desc: '預設原創台詞包', price: { coins: 0, shards: 0 } },
  { id: 'lines-calm', kind: 'linePack', name: '冷靜判令', desc: '克制冷靜的原創台詞包', price: { coins: 60, shards: 0 } },
  { id: 'lines-stern', kind: 'linePack', name: '嚴厲判決', desc: '嚴厲判決的原創台詞包', price: { coins: 120, shards: 3 } },
  { id: 'lines-fulltide', kind: 'linePack', name: '滿潮退散', desc: '滿潮決戰的原創台詞包', price: { coins: 200, shards: 6 } },
];
export const DEFAULT_THEME = 'theme-lantern';
export const DEFAULT_LINE_PACK = 'lines-default';
