// Headless smoke check for web/bundle.js with a minimal DOM stub.
// Simulates: page load -> select pawn -> move -> end turn -> AI responds.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

class El {
  constructor(tag) {
    this.tagName = tag;
    this.children = [];
    this.className = '';
    this.textContent = '';
    this.title = '';
    this.value = 'normal';
    this.dataset = {};
    this.checked = true;
    this.hidden = false;
    this.listeners = {};
    const classes = new Set();
    this.classList = {
      add: (c) => classes.add(c),
      contains: (c) => classes.has(c),
    };
  }
  set innerHTML(v) { if (v === '') this.children = []; }
  get innerHTML() { return ''; }
  appendChild(child) { this.children.push(child); return child; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  click() { for (const fn of this.listeners.click || []) fn(); }
}

const byId = {};
for (const id of ['board', 'status', 'skills', 'log', 'difficulty', 'restart', 'cards', 'choices', 'line', 'captured', 'flip', 'undo', 'cards-toggle', 'set-hints', 'set-lines', 'set-anim']) {
  byId[id] = new El('div');
}
const sandbox = {
  document: {
    getElementById: (id) => byId[id] || null,
    createElement: (tag) => new El(tag),
  },
  window: { setTimeout: (fn) => { fn(); return 0; }, setInterval: () => 0, clearInterval: () => {}, location: { protocol: 'file:', search: '' } },
  console,
};
vm.createContext(sandbox);
vm.runInContext(readFileSync(join(root, 'web/bundle.js'), 'utf8'), sandbox);

const board = byId.board;
if (board.children.length !== 64) throw new Error('board should have 64 cells, got ' + board.children.length);
if (!byId.status.textContent.includes('你的回合')) throw new Error('status missing turn info: ' + byId.status.textContent);

// Select tribunal pawn at (4,6) -> index 6*8+4, then move to (4,4).
board.children[6 * 8 + 4].click();
board.children[4 * 8 + 4].click();
if (!byId.log.textContent.includes('可由任一友軍放一次技能')) {
  throw new Error('after move, skill phase not reached: ' + byId.log.textContent);
}
const endButton = byId.skills.children.find((b) => b.textContent.includes('結束回合'));
if (!endButton) throw new Error('end turn button missing');
endButton.click(); // AI responds synchronously via stubbed setTimeout
if (!byId.log.textContent.includes('海嗣')) {
  throw new Error('AI did not respond: ' + byId.log.textContent);
}
if (!byId.status.textContent.includes('你的回合')) {
  throw new Error('turn did not return to player: ' + byId.status.textContent);
}
console.log('web smoke ok: board=64 cells, move+skill-phase+end-turn+AI response verified');
console.log('status:', byId.status.textContent);
