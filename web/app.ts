// Minimal text/symbol frontend. No images, no framework.
// Bundled with the engine + AI by scripts/build-web.mjs into web/bundle.js.
import type { Difficulty, GameState, Move, SkillAction } from '../src/engine.ts';
import {
  PIECE_NAMES, TRAIT_NAMES, applyEndTurn, applyMove, applySkill,
  createGame, getPiece, isTrapped, legalMoves, legalSkills, mainThreat,
  pieceAt, terrainCounts, willBeTrapped,
} from '../src/engine.ts';
import { aiTakeTurn } from '../src/ai.ts';

const SYMBOLS: Record<string, string> = {
  'tribunal-pawn': '守', 'tribunal-knight': '騎', 'tribunal-bishop': '審',
  'tribunal-rook': '燈', 'tribunal-queen': '艾', 'tribunal-king': '判',
  'seaborn-pawn': '幼', 'seaborn-knight': '獵', 'seaborn-bishop': '祭',
  'seaborn-rook': '礁', 'seaborn-queen': '潮', 'seaborn-king': '心',
};

let state: GameState = createGame('normal');
let selected: string | null = null;
let message = '選一顆審判庭棋子移動。踏入海水會受困一回合。';

const boardEl = document.getElementById('board') as HTMLElement;
const statusEl = document.getElementById('status') as HTMLElement;
const skillsEl = document.getElementById('skills') as HTMLElement;
const logEl = document.getElementById('log') as HTMLElement;
const difficultyEl = document.getElementById('difficulty') as HTMLSelectElement;

function describeMove(m: Move): string {
  const p = getPiece(state, m.pieceId);
  const name = p ? PIECE_NAMES[p.side][p.type] : m.pieceId;
  return name + ' ' + 'abcdefgh'[m.fromX] + (8 - m.fromY) + '→' + 'abcdefgh'[m.toX] + (8 - m.toY) +
    (m.captureId ? ' 吃子' : '') + (m.promoteTo ? ' 升變' : '');
}

function render(): void {
  const counts = terrainCounts(state);
  const threat = !state.winner ? mainThreat(state, 'tribunal') : null;
  statusEl.textContent =
    '第 ' + state.round + ' 回合｜' +
    (state.winner ? (state.winner === 'tribunal' ? '審判庭勝利：擊破深海之心' : '海嗣勝利：大審判官被擊破')
      : state.turn === 'tribunal' ? (state.phase === 'move' ? '你的回合：移動' : '你的回合：可放一次技能或結束回合') : '海嗣行動中') +
    '｜燈火 ' + state.resources.tribunal + '／潮力 ' + state.resources.seaborn +
    '｜燈光 ' + counts.light + ' 海水 ' + counts.sea +
    (state.pendingTide ? '｜領地預告 ' + 'abcdefgh'[state.pendingTide.x] + (8 - state.pendingTide.y) : '') +
    (threat ? '｜警告：' + describeMove(threat) : '');
  const moves = state.turn === 'tribunal' && state.phase === 'move' ? legalMoves(state) : [];
  const targets = selected ? moves.filter((m) => m.pieceId === selected) : [];
  boardEl.innerHTML = '';
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const cell = document.createElement('button');
      cell.className = 'cell terrain-' + state.terrain[y][x] + ((x + y) % 2 ? ' dark' : '');
      const piece = pieceAt(state, x, y);
      const target = targets.find((m) => m.toX === x && m.toY === y);
      if (target) cell.classList.add(target.captureId ? 'capture' : 'legal');
      if (piece && piece.id === selected) cell.classList.add('selected');
      if (piece) {
        const span = document.createElement('span');
        span.className = 'piece ' + piece.side;
        span.textContent = SYMBOLS[piece.side + '-' + piece.type];
        cell.appendChild(span);
        const marks: string[] = [];
        if (willBeTrapped(state, piece)) marks.push('困');
        if (piece.marked) marks.push('標');
        if (piece.type === 'king' && piece.shield) marks.push('盾');
        if (piece.cooldown > 0) marks.push('冷' + piece.cooldown);
        if (marks.length) {
          const mark = document.createElement('small');
          mark.textContent = marks.join(' ');
          cell.appendChild(mark);
        }
        cell.title = PIECE_NAMES[piece.side][piece.type] + '｜' + TRAIT_NAMES[piece.trait];
      }
      cell.addEventListener('click', () => onCell(x, y));
      boardEl.appendChild(cell);
    }
  }
  renderSkills();
  logEl.textContent = message;
}

function renderSkills(): void {
  skillsEl.innerHTML = '';
  if (state.turn !== 'tribunal' || state.phase !== 'skill' || state.winner) return;
  const skills: SkillAction[] = legalSkills(state);
  for (const skill of skills.slice(0, 24)) {
    const btn = document.createElement('button');
    btn.textContent = skill.label + '（燈火' + skill.cost + '）';
    btn.addEventListener('click', () => {
      state = applySkill(state, {
        kind: 'skill', pieceId: skill.pieceId,
        targetPieceId: skill.targetPieceId || undefined,
        targetX: skill.targetX ?? undefined, targetY: skill.targetY ?? undefined,
      });
      selected = null;
      message = '技能：' + skill.label;
      render();
      maybeAi();
    });
    skillsEl.appendChild(btn);
  }
  const end = document.createElement('button');
  end.textContent = '結束回合（不放技能）';
  end.addEventListener('click', () => {
    state = applyEndTurn(state);
    selected = null;
    message = '回合結束。';
    render();
    maybeAi();
  });
  skillsEl.appendChild(end);
}

function onCell(x: number, y: number): void {
  if (state.winner || state.turn !== 'tribunal' || state.phase !== 'move') return;
  const piece = pieceAt(state, x, y);
  if (selected) {
    const options = legalMoves(state).filter((m) => m.pieceId === selected && m.toX === x && m.toY === y);
    if (options.length) {
      // Promotion defaults to knight in the minimal UI; hunter variants unused by player.
      const move = options.find((m) => !m.promoteTo) || options[0];
      state = applyMove(state, {
        kind: 'move', pieceId: move.pieceId, toX: move.toX, toY: move.toY,
        promoteTo: move.promoteTo || undefined,
      });
      message = describeMove(move) + (state.winner ? '。對局結束。' : '。可由任一友軍放一次技能。');
      selected = null;
      render();
      return;
    }
  }
  if (piece && piece.side === 'tribunal' && !isTrapped(state, piece)) {
    selected = piece.id;
    message = PIECE_NAMES.tribunal[piece.type] + '｜' + TRAIT_NAMES[piece.trait] + '。點亮起的格子移動。';
  } else if (piece && piece.side === 'tribunal' && isTrapped(state, piece)) {
    message = PIECE_NAMES.tribunal[piece.type] + '受困中，本回合不能移動也不能放技能。';
    selected = null;
  } else {
    selected = null;
  }
  render();
}

function maybeAi(): void {
  if (state.winner || state.turn !== 'seaborn') return;
  window.setTimeout(() => {
    const result = aiTakeTurn(state, 20261225, state.difficulty === 'challenge' ? 1.4 : 1);
    state = result.state;
    message = result.move ? '海嗣：' + describeMove(result.move) + (result.skill ? '，技能 ' + result.skill.label : '') : '海嗣無棋可下。';
    if (state.winner) message += state.winner === 'tribunal' ? '。審判庭勝利。' : '。海嗣勝利。';
    render();
  }, 250);
}

document.getElementById('restart')?.addEventListener('click', () => {
  state = createGame(difficultyEl.value as Difficulty);
  selected = null;
  message = '新對局。選一顆審判庭棋子移動。';
  render();
});
difficultyEl.addEventListener('change', () => {
  state = createGame(difficultyEl.value as Difficulty);
  selected = null;
  message = '難度已切換，新對局開始。';
  render();
});

render();
