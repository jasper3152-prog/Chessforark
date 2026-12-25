// web/modules/state.ts — concatenation unit of the web bundle (see scripts/build-web.mjs).
// Modules share one scope in bundle order; this file is not loaded directly
// (ES modules would fail under file:// CORS), bundle.js is the artifact.
// global state, settings, small helpers.
// Symbol frontend with original CSS art. No images, no framework, zero dependencies.
// Bundled with the engine + AI by scripts/build-web.mjs into web/bundle.js.
// Modes: offline solo (file:// works), cloud solo (server save + server AI),
// online room (WebSocket, server validates every step).
import type { CardAction, Difficulty, GameEvent, GameState, Move, Piece, Side, SkillAction } from '../src/engine.ts';
import {
  CARD_COST, CARD_DEFS, PIECE_NAMES, RESOURCE_CAP, SKILL_DEFS, TRAIT_NAMES, applyCard, applyEndTurn, applyEvent, applyMove, applySkill,
  createGame, getPiece, isTrapped, lateGameRoundFor, legalCards, legalMoves, legalSkills, mainThreat,
  pieceAt, replay, terrainCounts, willBeTrapped,
} from '../src/engine.ts';
import { aiProfileFor, aiTakeTurn } from '../src/ai.ts';
import type { TacticalPreview } from '../src/preview.ts';
import { buildCardPreview, buildMovePreview, buildSkillPreview } from '../src/preview.ts';
import { ACHIEVEMENTS, CAMPAIGN, PUZZLES, SHOP_ITEMS, TUTORIAL, localFinishReward, pickLine } from '../src/content.ts';
import { cloneState } from '../src/engine.ts';
import { decodeBoard, encodeBoard } from '../src/board-code.ts';
import { analyzeKeyMoments, stateBeforeEvent } from '../src/key-moments.ts';
import type { KeyMoment } from '../src/key-moments.ts';
import { RELICS, applyRelic, applyRogueliteStep, buildFloorGame, clearFloor, deserializeRun, endRun, isEliteFloor, newRun, offerRelics, runSchool, serializeRun } from '../src/roguelite.ts';
import type { RelicDef, RogueliteRun } from '../src/roguelite.ts';

const SYMBOLS: Record<string, string> = {
  'tribunal-pawn': '守', 'tribunal-knight': '騎', 'tribunal-bishop': '審',
  'tribunal-rook': '燈', 'tribunal-queen': '艾', 'tribunal-king': '判',
  'seaborn-pawn': '幼', 'seaborn-knight': '獵', 'seaborn-bishop': '祭',
  'seaborn-rook': '礁', 'seaborn-queen': '潮', 'seaborn-king': '心',
};

type Mode = 'offline' | 'cloud' | 'online';
let mode: Mode = 'offline';
let mySide: Side = 'tribunal';
let state: GameState = createGame('normal');
let selected: string | null = null;
let commandPieceId: string | null = null;
let commandCollapsed = false;
let previewSkill: SkillAction | null = null;
let previewCard: CardAction | null = null;
let commandRenderKey = '';
let casting = false;
let resignArmed = false;
let message = '選一顆審判庭棋子移動。踏入海水會受困一回合。';
let token: string | null = null;
let gameId: string | null = null;
let seq = 0;
let roomCode: string | null = null;
let drawOfferBy: string | null = null;
let myUserId: string | null = null;
let socket: WebSocket | null = null;
let flipped = false;
let spectating = false;
let history: GameState[] = [];
let lineText = '';
let settings = {
  hints: true, lines: true, anim: true,
  voice: false, subtitle: true, masterVol: 80, voiceVol: 80, sfxVol: 70,
  music: false, musicVol: 40, view25: true, ambience: true, reduced: false,
  ghostConfirm: true, autoEndTurn: false,
  theme: 'terminal', linePack: 'lines-default', userViewChoice: false, fxLevel: 'high', fxUserChoice: false,
  cutin: 'full', // Phase 4 立繪切入：full/lite/off（設定頁持久化）
};
let winnerSide: Side | null = null; // server winner (resign may not set state.winner)
let endReasonText: string | null = null;
let aiGeneration = 0; // bumped on restart/mode change; stale AI timers check it
let pendingSubmit = false; // one in-flight cloud/online step at a time
let pendingTimer: unknown = null;
const chatSeen = new Set<string>();
let fxPieceId: string | null = null;
let fxState = '';
let currentView = 'home';
let currentStageId: string | null = null;
let gameOverKey = '';
let shieldPrev: Record<string, boolean> = {};
let gameFinished = false;
let focusPos = { x: 4, y: 6 }; // roving tabindex anchor on the board
let cellEls: (HTMLElement | null)[][] = [];
let pendingFocus = false; // restore board focus after a click/keyboard-driven re-render
let lastFx: { x: number; y: number; kind: string; side: string; skill: string } | null = null;
let fxFresh = false; // fx ring/pop plays once, not on every re-render
let lastTo: { x: number; y: number } | null = null;
let bannerKey = '';
let backendReady = false;
let socketOpen = false;
let socketClosed = false;
interface OnlinePlayer {
  displayName?: string; rating?: number; side?: Side; ready?: boolean;
  present?: boolean; isGuest?: boolean; bound?: boolean;
}
let onlineRoom: any = null;
let onlinePlayers: Record<Side, OnlinePlayer | null> = { tribunal: null, seaborn: null };
let spectatorCount = 0;
let matchmakingState: 'idle' | 'searching' | 'matched' = 'idle';
let turnDeadlineAt: number | null = null;
let turnPausedRemainingMs: number | null = null;
let reconnectAttempt = 0;
let reconnectDeadline = 0;
let reconnectTimer: unknown = null;
let socketIntentionalClose = false;
let onlineLobbyKey = '';
let onlineMatchbarKey = '';
let settlementRenderKey = '';
// Stage E growth loop state: pre-game snapshot, settlement feedback,
// same-mode restart spec, shop preview, last server reward rows.
let growthSnapshot: {
  resources: { lampOil: number; tideShard: number };
  counters: { plays: number; wins: number; skills: number; captures: number; cards: number };
  stars: Record<string, number>;
  achievementsUnlocked: string[];
  missionProgress: Record<string, number>;
} | null = null;
let settlementFeedback: any = null;
let lastGameSpec: {
  kind: 'offline' | 'cloud' | 'content'; difficulty: Difficulty;
  cards: boolean; stageId: string | null; content: string | null;
} | null = null;
let lastGameRewards: { currency: string; amount: number; source: string }[] | null = null;
let previewThemeId: string | null = null;
let previewItem: any = null;
let soundOn = false; // WebAudio effects are opt-in, default off
let audioCtx: any = null;
let replayData: { difficulty: Difficulty; options: unknown; events: GameEvent[]; index: number } | null = null;
let tutorialStep = -1;
const TUTORIAL_TEXT = [
  '教學 1/4 移動：點選棋子再點亮起格。海水是敵對地板，踏入受困一回合但得 1 燈火。',
  '教學 2/4 技能：移動後任一友軍可放一次技能（燈火＋冷卻）。試著放一次。',
  '教學 3/4 領地：吃子、技能、潮汐一格一格推進領地。結束回合看海嗣行動。',
  '教學 4/4 擊破核心：護盾擋第一次攻擊。自由對弈，擊破深海之心。',
];
function say(trigger: string): void {
  if (settings.lines) lineText = '艾麗妮：「' + pickLine(trigger, state.turnIndex + state.round, settings.linePack) + '」';
  playVoice(trigger);
}
function effectiveWinner(): Side | null { return winnerSide ?? state.winner; }
function isOver(): boolean { return gameFinished || state.phase === 'over'; }

const coordName = (x: number, y: number): string => 'abcdefgh'[x] + (8 - y);
const TERRAIN_LABEL: Record<string, string> = { light: '燈光地板', sea: '海水地板', normal: '普通石板地板' };
const sideLabel = (side: Side): string => (side === 'tribunal' ? '審判庭' : '海嗣');
const resourceLabel = (side: Side): string => (side === 'tribunal' ? '燈火' : '潮力');
/** Engine labels embed raw "x,y"; show chess coordinates instead. */
function displayLabel(label: string): string {
  return label.replace(/\b([0-7]),([0-7])\b/g, (_m, x, y) => coordName(Number(x), Number(y)));
}
function setFx(x: number, y: number, kind: string, side = 'tribunal', skill = ''): void {
  lastFx = { x, y, kind, side, skill };
  fxFresh = true;
}
