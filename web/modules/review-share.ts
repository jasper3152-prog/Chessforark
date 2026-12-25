// web/modules/review-share.ts — concatenation unit of the web bundle.
// Phase 7: key-moment review (settlement + replay), board-code sharing,
// custom puzzle entry. All analysis is frontend-only (zero backend load).
let reviewInitial: GameState | null = null;
let reviewMomentsCache: { key: string; moments: KeyMoment[] } | null = null;

function currentKeyMoments(): KeyMoment[] {
  if (!reviewInitial) return [];
  const events = state.log.slice(reviewInitial.log.length);
  if (events.length < 4) return [];
  const key = events.length + '|' + state.round + '|' + String(state.winner);
  if (reviewMomentsCache?.key === key) return reviewMomentsCache.moments;
  const moments = analyzeKeyMoments(reviewInitial, events, mySide);
  reviewMomentsCache = { key, moments };
  return moments;
}
function retryFromMoment(moment: KeyMoment): void {
  if (!reviewInitial) return;
  const events = state.log.slice(reviewInitial.log.length);
  const snapshot = stateBeforeEvent(reviewInitial, events, moment.eventIndex);
  snapshot.winner = null; snapshot.endReason = null;
  if (snapshot.phase === 'over') snapshot.phase = 'move';
  startOfflineGame(snapshot);
  message = '接關重試：第 ' + moment.round + ' 回合「' + moment.label
    + '」之前。離線練習局，不影響雲端戰績。';
  render();
  maybeAi();
}
function jumpReplayTo(eventIndex: number): void {
  if (!replayData) return;
  seqCancelAll();
  replayData.index = Math.max(0, Math.min(replayData.events.length, eventIndex));
  state = replay(replayData.difficulty,
    replayData.events.slice(0, replayData.index), replayData.options as never);
  message = '回放跳轉至第 ' + replayData.index + '/' + replayData.events.length + ' 步。';
  render();
}
function momentRow(moment: KeyMoment, onJump: () => void): HTMLElement {
  const row = document.createElement('div');
  row.className = 'task-row key-moment ' + moment.kind;
  const main = document.createElement('div');
  main.className = 'task-main';
  const title = document.createElement('div');
  title.className = 'task-title';
  title.textContent = '第 ' + moment.round + ' 回合 · ' + moment.label;
  main.appendChild(title);
  const desc = document.createElement('div');
  desc.className = 'muted';
  desc.textContent = '評分波動 ' + (moment.delta > 0 ? '+' : '') + moment.delta
    + '（第 ' + (moment.eventIndex + 1) + ' 步）';
  main.appendChild(desc);
  row.appendChild(main);
  const jump = document.createElement('button');
  jump.setAttribute('type', 'button');
  jump.className = 'key-moment-jump';
  jump.textContent = '跳轉盤面';
  jump.addEventListener('click', onJump);
  row.appendChild(jump);
  const retry = document.createElement('button');
  retry.setAttribute('type', 'button');
  retry.className = 'btn-primary key-moment-retry';
  retry.textContent = '從這回合接關重試';
  retry.addEventListener('click', () => retryFromMoment(moment));
  row.appendChild(retry);
  return row;
}
/** Settlement: key-moment labels with jump + retry (Phase 7). */
function renderKeyMoments(body: HTMLElement): void {
  const moments = currentKeyMoments();
  if (!moments.length) return;
  const head = document.createElement('div');
  head.className = 'task-title key-moments-head';
  head.textContent = '關鍵轉折點復盤';
  body.appendChild(head);
  for (const moment of moments) {
    body.appendChild(momentRow(moment, () => {
      if (!reviewInitial) return;
      const events = state.log.slice(reviewInitial.log.length);
      const snapshot = stateBeforeEvent(reviewInitial, events, moment.eventIndex + 1);
      replayData = {
        difficulty: state.difficulty, options: {},
        events: state.log.slice(reviewInitial.log.length), index: moment.eventIndex + 1,
      };
      state = snapshot;
      spectating = true;
      const exitBtn = el('replay-exit') as HTMLButtonElement | null;
      if (exitBtn) exitBtn.hidden = false;
      message = '復盤跳轉：第 ' + moment.round + ' 回合「' + moment.label + '」。退出回放回到新局。';
      render();
    }));
  }
}
/** Replay panel: same labels, click jumps the replay cursor. */
function renderReplayMoments(): void {
  const info = el('meta-info');
  if (!info || !replayData) return;
  const initial = replay(replayData.difficulty, [], replayData.options as never);
  const moments = analyzeKeyMoments(initial, replayData.events, mySide);
  if (!moments.length) return;
  reviewInitial = initial;
  const head = document.createElement('div');
  head.className = 'task-title key-moments-head';
  head.textContent = '關鍵轉折點（點擊跳轉）';
  info.appendChild(head);
  for (const moment of moments) {
    info.appendChild(momentRow(moment, () => jumpReplayTo(moment.eventIndex + 1)));
  }
}
// ---------- board-code sharing / custom puzzle ----------
function boardShareUrl(): string {
  const code = encodeBoard(state);
  const base = window.location.href.split('?')[0].split('#')[0];
  return base + '?board=' + code;
}
async function copyBoardLink(): Promise<void> {
  const url = boardShareUrl();
  try {
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(url);
    message = '已複製當前盤面挑戰連結：' + url;
  } catch {
    message = '盤面挑戰連結（手動複製）：' + url;
  }
  render();
}
function loadBoardCode(code: string): boolean {
  const decoded = decodeBoard(code);
  if (!decoded) {
    message = '盤面編碼無效或已損壞，未載入。請確認連結完整。';
    render();
    return false;
  }
  startOfflineGame(decoded.state);
  message = '自訂殘局載入完成（離線練習，不影響雲端排位）'
    + (decoded.goalRounds ? '：目標 ' + decoded.goalRounds + ' 回合內分勝負。' : '。')
    + '選一顆審判庭棋子移動。';
  render();
  maybeAi();
  return true;
}
function wireReviewShare(): void {
  el('share-board')?.addEventListener('click', () => void copyBoardLink());
  el('custom-puzzle-load')?.addEventListener('click', () => {
    const input = el('custom-puzzle-input') as HTMLInputElement | null;
    const raw = (input?.value || '').trim();
    const code = raw.includes('board=') ? raw.split('board=')[1].split('&')[0] : raw;
    if (code) loadBoardCode(decodeURIComponent(code));
  });
  // Opening a shared link auto-loads the puzzle (validated, offline only).
  try {
    const params = new URLSearchParams(window.location.search);
    const code = params.get('board');
    if (code) loadBoardCode(code);
  } catch { /* malformed query: ignore, normal boot */ }
}
