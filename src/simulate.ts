// AI vs AI balance simulator. Usage: node src/simulate.ts [games] [difficulty]
import type { Difficulty, GameState } from './engine.ts';
import { createGame } from './engine.ts';
import { aiTakeTurn, evaluate } from './ai.ts';

const games = Math.max(1, parseInt(process.argv[2] || '20', 10) || 20);
const difficulty = (process.argv[3] || 'hard') as Difficulty;
const MAX_TURNS = 240;

let tribunalWins = 0;
let seabornWins = 0;
let adjudicated = 0;
let totalRounds = 0;
let totalTrapped = 0;
let totalCaptures = 0;
let totalSkills = 0;

for (let g = 0; g < games; g++) {
  let state: GameState = createGame(difficulty);
  const aggression = difficulty === 'challenge' ? 1.4 : 1;
  while (!state.winner && state.turnIndex < MAX_TURNS) {
    state = aiTakeTurn(state, g * 7919 + 13, aggression).state;
  }
  let winner = state.winner;
  if (!winner) {
    adjudicated += 1;
    winner = evaluate(state, 'tribunal') >= 0 ? 'tribunal' : 'seaborn';
  }
  if (winner === 'tribunal') tribunalWins += 1; else seabornWins += 1;
  totalRounds += state.round;
  totalTrapped += state.stats.trapped;
  totalCaptures += state.stats.captures;
  totalSkills += state.stats.skills;
}

console.log('difficulty=' + difficulty + ' games=' + games);
console.log('tribunalWins=' + tribunalWins + ' (' + (100 * tribunalWins / games).toFixed(1) + '%)');
console.log('seabornWins=' + seabornWins + ' (' + (100 * seabornWins / games).toFixed(1) + '%)');
console.log('adjudicatedAtTurnLimit=' + adjudicated);
console.log('avgRounds=' + (totalRounds / games).toFixed(1));
console.log('avgTrappedPerGame=' + (totalTrapped / games).toFixed(1));
console.log('avgCapturesPerGame=' + (totalCaptures / games).toFixed(1));
console.log('avgSkillsPerGame=' + (totalSkills / games).toFixed(1));
