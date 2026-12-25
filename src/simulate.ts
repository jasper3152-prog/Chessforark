// AI vs AI balance simulator. Usage: node src/simulate.ts [games] [difficulty] [cards]
import type { Difficulty, GameState } from './engine.ts';
import { createGame, terrainCounts } from './engine.ts';
import { aiProfileFor, aiTakeTurn } from './ai.ts';

const games = Math.max(1, parseInt(process.argv[2] || '20', 10) || 20);
const difficulty = (process.argv[3] || 'hard') as Difficulty;
const cards = process.argv[4] === 'cards';
const MAX_TURNS = 240;

let tribunalWins = 0;
let seabornWins = 0;
let draws = 0;
let adjudicated = 0;
let totalRounds = 0;
let totalTrapped = 0;
let totalCaptures = 0;
let totalSkills = 0;
let totalCards = 0;
let totalLight = 0;
let totalSea = 0;
let totalAiMs = 0;
let totalTurns = 0;
let maxAiMs = 0;
let totalNodes = 0;
let totalDepth = 0;

for (let g = 0; g < games; g++) {
  let state: GameState = createGame(difficulty, { cards, seed: 1000 + g });
  while (state.phase !== 'over' && state.turnIndex < MAX_TURNS) {
    const profile = aiProfileFor(difficulty, state.turn);
    const result = aiTakeTurn(state, g * 7919 + 13, profile.aggression, profile);
    state = result.state;
    totalAiMs += result.elapsedMs;
    maxAiMs = Math.max(maxAiMs, result.elapsedMs);
    totalNodes += result.nodes;
    totalDepth += result.depthReached;
    totalTurns += 1;
  }
  if (state.endReason && state.endReason.includes('裁定')) adjudicated += 1;
  if (state.winner === 'tribunal') tribunalWins += 1;
  else if (state.winner === 'seaborn') seabornWins += 1;
  else draws += 1;
  totalRounds += state.round;
  totalTrapped += state.stats.trapped;
  totalCaptures += state.stats.captures;
  totalSkills += state.stats.skills;
  totalCards += state.stats.cards;
  const counts = terrainCounts(state);
  totalLight += counts.light;
  totalSea += counts.sea;
}

console.log('difficulty=' + difficulty + ' games=' + games + (cards ? ' cards=on' : ''));
console.log('tribunalWins=' + tribunalWins + ' (' + (100 * tribunalWins / games).toFixed(1) + '%)');
console.log('seabornWins=' + seabornWins + ' (' + (100 * seabornWins / games).toFixed(1) + '%)');
console.log('draws=' + draws + ' adjudicated=' + adjudicated + ' (' + (100 * adjudicated / games).toFixed(1) + '%)');
console.log('avgRounds=' + (totalRounds / games).toFixed(1));
console.log('avgTrappedPerGame=' + (totalTrapped / games).toFixed(2));
console.log('avgCapturesPerGame=' + (totalCaptures / games).toFixed(1));
console.log('avgSkillsPerGame=' + (totalSkills / games).toFixed(1));
console.log('avgCardsPerGame=' + (totalCards / games).toFixed(1));
console.log('avgFinalTerritory light=' + (totalLight / games).toFixed(1) + ' sea=' + (totalSea / games).toFixed(1));
console.log('avgAiMsPerTurn=' + (totalAiMs / Math.max(1, totalTurns)).toFixed(1) + ' maxAiMs=' + maxAiMs);
console.log('avgNodesPerTurn=' + Math.round(totalNodes / Math.max(1, totalTurns))
  + ' avgDepthReached=' + (totalDepth / Math.max(1, totalTurns)).toFixed(2));
