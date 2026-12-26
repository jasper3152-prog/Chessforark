// web/modules/game.ts — concatenation unit of the web bundle (see scripts/build-web.mjs).
// Modules share one scope in bundle order; this file is not loaded directly
// (ES modules would fail under file:// CORS), bundle.js is the artifact.
// cell input, AI turns, submit/adopt game state.
function onCell(x: number, y: number): void {
  if (pendingSubmit) { pendingFocus = false; message = '上一步還在同步中，稍候。'; render(); return; }
  if (typeof isMobileBattle === 'function' && isMobileBattle() && mobileOnCell(x, y)) return;
  if (myTurn() && state.phase === 'skill' && !spectating) {
    // Board skill/card targets mirror the panel: first click previews the
    // zero-guess outcome on the board, second click confirms the cast.
    const hit = pvSkillCellHit(x, y);
    if (hit.skill || hit.card) trailFadeOut(); // Phase 4 己方開始操作，軌跡淡出
    if (hit.skill) {
      if (!previewSkill || previewSkill.label !== hit.skill.label) {
        previewSkill = hit.skill; previewCard = null;
        commandPieceId = hit.skill.pieceId; commandCollapsed = false; commandRenderKey = '';
        message = '技能預覽：' + displayLabel(hit.skill.label) + '。再點一次該格確認施放。';
        render();
      } else {
        castWithCharge('skill', hit.skill.pieceId, {
          kind: 'skill', pieceId: hit.skill.pieceId,
          targetPieceId: hit.skill.targetPieceId || undefined,
          targetX: hit.skill.targetX ?? undefined, targetY: hit.skill.targetY ?? undefined,
        }, displayLabel(hit.skill.label));
      }
      return;
    }
    if (hit.card) {
      if (!previewCard || previewCard.label !== hit.card.label) {
        previewCard = hit.card; previewSkill = null; commandRenderKey = '';
        message = '判令卡預覽：' + displayLabel(hit.card.label) + '。再點一次該格確認打出。';
        render();
      } else {
        say('card');
        castWithCharge('card', commandPieceId, {
          kind: 'card', cardId: hit.card.cardId,
          targetPieceId: hit.card.targetPieceId || undefined,
          targetX: hit.card.targetX ?? undefined, targetY: hit.card.targetY ?? undefined,
        }, displayLabel(hit.card.label));
      }
      return;
    }
    pendingFocus = false;
    return;
  }
  if (!myTurn() || state.phase !== 'move') { pendingFocus = false; return; }
  const piece = pieceAt(state, x, y);
  if (selected) {
    const options = legalMoves(state).filter((m) => m.pieceId === selected && m.toX === x && m.toY === y);
    if (options.length) {
      // Ghost preview confirm (default on, all inputs): first click arms
      // the zero-guess preview, second click on the same square (or the
      // confirm button / Enter) executes. Setting off = one-click move.
      if (settings.ghostConfirm !== false && !pvConfirmBypass && !(pendingMoveCell && pendingMoveCell.x === x && pendingMoveCell.y === y)) {
        armPendingMove(x, y);
        return;
      }
      pendingMoveCell = null;
      pvConfirmBypass = false;
      const doMove = (move: Move): void => {
        message = describeMove(move) + '。可由任一友軍放一次技能。';
        fxPieceId = move.pieceId; fxState = move.captureId ? 'attack' : 'move';
        if (move.captureId) { say('capture'); bumpCounter('captures'); unlockFileForCapture(move.captureId); }
        else playVoice('move');
        lastTo = { x: move.toX, y: move.toY };
        setFx(move.toX, move.toY,
          move.promoteTo ? 'promotion'
          : Math.abs(move.toX - (getPiece(state, move.pieceId)?.x ?? move.toX)) === 2 && getPiece(state, move.pieceId)?.type === 'king' ? 'castle'
          : move.captureId && getPiece(state, move.captureId)?.type === 'king' ? 'corehit'
          : move.captureId ? 'capture' : 'move', mySide);
        // 滑行/刃擊/落子/吃子音效由 sequencer cue 對齊演出觸發。
        selected = null;
        commandPieceId = move.pieceId; commandCollapsed = false; previewSkill = null; previewCard = null; commandRenderKey = '';
        const choicesEl = el('choices');
        if (choicesEl) choicesEl.innerHTML = '';
        submit({
          kind: 'move', pieceId: move.pieceId, toX: move.toX, toY: move.toY,
          promoteTo: move.promoteTo || undefined,
          extraToX: move.extraToX ?? undefined, extraToY: move.extraToY ?? undefined,
        });
      };
      const distinct = options.filter((m, i) => options.findIndex((o) =>
        o.promoteTo === m.promoteTo && o.extraToX === m.extraToX && o.extraToY === m.extraToY) === i);
      if (distinct.length === 1) { doMove(distinct[0]); return; }
      // Promotion choice / hunter extra-step choice.
      const choicesEl = el('choices');
      if (choicesEl) {
        choicesEl.innerHTML = '';
        const label = document.createElement('span');
        label.className = 'choices-label';
        label.textContent = distinct[0].promoteTo ? 'PROMOTION // 選擇升變形態' : 'CHAIN LEAP // 獵手連跳落點';
        choicesEl.appendChild(label);
        for (const move of distinct) {
          const btn = document.createElement('button');
          btn.className = 'choice-card';
          btn.setAttribute('type', 'button');
          if (move.promoteTo) btn.appendChild(artFigure(mySide, move.promoteTo, 'brave', 'art-figure choice-figure'));
          const text = document.createElement('span');
          text.className = 'choice-text';
          text.textContent = move.promoteTo
            ? PIECE_NAMES[mySide][move.promoteTo] + '｜' + SKILL_DEFS[mySide][move.promoteTo].name
            : move.extraToX === null ? '不連跳' : '連跳至 ' + 'abcdefgh'[move.extraToX] + (8 - (move.extraToY as number));
          btn.appendChild(text);
          const pvSum = pvMoveSummary([move]);
          if (pvSum) {
            const sum = document.createElement('span');
            sum.className = 'pv-inline';
            sum.textContent = '預覽：' + pvSum;
            btn.appendChild(sum);
          }
          btn.setAttribute('aria-label', btn.textContent);
          btn.addEventListener('click', () => doMove(move));
          choicesEl.appendChild(btn);
        }
      }
      message = '請選擇。';
      pendingFocus = false;
      render();
      const firstChoice = choicesEl
        ? Array.from(choicesEl.children).find((b) => b.tagName.toLowerCase() === 'button')
        : null;
      if (firstChoice) (firstChoice as HTMLElement).focus({ preventScroll: true });
      return;
    }
  }
  if (piece && piece.side === mySide && !isTrapped(state, piece)) {
    trailFadeOut(); // Phase 4 選棋即淡出對手軌跡
    clearHoverPreview(); // clicking another piece cancels ghost preview
    selected = piece.id;
    commandPieceId = piece.id; commandCollapsed = false; previewSkill = null; previewCard = null; commandRenderKey = '';
    message = PIECE_NAMES[mySide][piece.type] + '｜' + TRAIT_NAMES[piece.trait] + '。點亮起的格子移動。';
    playSound('select');
    playVoice('select');
  } else if (piece && piece.side === mySide && isTrapped(state, piece)) {
    trailFadeOut();
    message = PIECE_NAMES[mySide][piece.type] + '受困中，本回合不能移動也不能放技能。換一顆棋子，或等救援技能。';
    selected = null;
    commandPieceId = piece.id; commandCollapsed = false; commandRenderKey = '';
    playSound('error');
  } else if (selected) {
    clearHoverPreview(); // clicking blank/illegal square cancels ghost preview
    selected = null; commandPieceId = null; commandRenderKey = '';
    message = '那格不能移動，已取消選取。重新選一顆' + sideLabel(mySide) + '棋子。';
    playSound('error');
  } else if (piece) {
    commandPieceId = piece.id; commandCollapsed = false; commandRenderKey = '';
    message = sideLabel(piece.side) + PIECE_NAMES[piece.side][piece.type] + '｜' + TRAIT_NAMES[piece.trait] +
      '。這是對手棋子；先選你的棋子，亮起紅框時可吃掉它。';
  } else {
    message = '先選一顆' + sideLabel(mySide) + '棋子，亮起的格子就是可移動位置。';
  }
  render();
}

function maybeAi(): void {
  if (mode !== 'offline' || state.winner || state.turn !== 'seaborn') return;
  const gen = aiGeneration;
  const scheduledState = state;
  window.setTimeout(() => {
    // Race guard: restart / mode switch / undo bump aiGeneration and replace
    // state; a stale timer must never apply an AI turn to the new game.
    if (gen !== aiGeneration || state !== scheduledState) return;
    if (mode !== 'offline' || state.winner || state.turn !== 'seaborn') return;
    const prevTide = state.pendingTide;
    // Offline campaign: same per-stage personality the server would use.
    const campaignStage = CAMPAIGN.find((stage) => stage.id === currentStageId);
    const profile = aiProfileFor(state.difficulty, 'seaborn', campaignStage?.aiStyle);
    const result = aiTakeTurn(state, 20261225, profile.aggression, profile);
    state = result.state;
    message = result.move ? '海嗣：' + describeMove(result.move) + (result.skill ? '，技能 ' + displayLabel(result.skill.label) : '') : '海嗣無棋可下。';
    if (result.move) {
      fxPieceId = result.move.pieceId;
      fxState = result.move.captureId ? 'attack' : 'move';
      lastTo = { x: result.move.toX, y: result.move.toY };
      const mover = getPiece(state, result.move.pieceId);
      const trapped = !!(mover && willBeTrapped(state, mover));
      setFx(result.move.toX, result.move.toY,
        result.move.promoteTo ? 'promotion'
        : trapped ? 'trapped'
        : result.move.captureId && getPiece(state, result.move.captureId)?.type === 'king' ? 'corehit'
        : result.move.captureId ? 'capture' : 'move', 'seaborn');
      void trapped; // 受困/吃子/技能/潮汐音效由 sequencer cue 觸發
    }
    void prevTide;
    detectShieldBreak();
    if (state.phase === 'over') {
      gameFinished = true;
      message += state.winner === 'tribunal' ? '。審判庭勝利。' : state.winner ? '。海嗣勝利。' : '。和局。';
      say(state.winner === 'tribunal' ? 'win' : 'lose');
      playSound(state.winner === mySide ? 'win' : 'lose');
      onGameOver();
    }
    if (state.ireneDefeated) say('ireneDown');
    // AI 回合事件流進同一演出管線（箭頭/橫幅/節奏停頓讓玩家看懂）。
    seqEnqueue(scheduledState, state.log.slice(scheduledState.log.length), 'ai');
    render();
  }, 250);
}

/** One entry point for every step: offline applies locally, cloud/online ask the server. */
function submit(event: GameEvent): void {
  if (pendingSubmit && mode !== 'offline') { message = '上一步還在同步中，稍候。'; render(); return; }
  if (!spectating) trailFadeOut(); // Phase 4 己方落子/施放/結束回合，軌跡淡出
  clearHoverPreview();
  selected = null;
  previewSkill = null; previewCard = null; commandRenderKey = '';
  if (event.kind === 'endTurn' || event.kind === 'skill' || event.kind === 'card') commandPieceId = null;
  if (mode === 'offline') {
    const prevState = state;
    const prevTide = state.pendingTide;
    let fxPos: { x: number; y: number } | null = null;
    if (event.kind === 'skill' || event.kind === 'card') {
      if (event.targetX !== undefined && event.targetY !== undefined) fxPos = { x: event.targetX, y: event.targetY };
      else {
        const tp = event.targetPieceId ? getPiece(state, event.targetPieceId)
          : event.kind === 'skill' ? getPiece(state, event.pieceId) : null;
        if (tp) fxPos = { x: tp.x, y: tp.y };
      }
    }
    if (event.kind === 'move') history.push(state);
    if (event.kind === 'move') state = applyMove(state, event);
    else if (event.kind === 'skill') state = applySkill(state, event);
    else if (event.kind === 'card') state = applyCard(state, event);
    else state = applyEndTurn(state);
    if (rogueActive && rogueRun) state = applyRogueliteStep(rogueRun, state); // Phase 8 extension layer
    if (event.kind === 'move') {
      const mover = getPiece(state, event.pieceId);
      if (mover && willBeTrapped(state, mover)) {
        setFx(event.toX, event.toY, 'trapped', getPiece(state, event.pieceId)?.side || state.turn);
        fxPieceId = event.pieceId; fxState = 'trapped';
        message += '踏入敵對地板，受困一回合（獲得 1 資源）。';
        say('trapped');
      }
    } else if (event.kind === 'skill' || event.kind === 'card') {
      if (fxPos) {
        const actor = event.kind === 'skill' ? getPiece(state, event.pieceId) : null;
        setFx(fxPos.x, fxPos.y, event.kind, actor?.side || state.turn, actor?.type || '');
      }
      if (event.kind === 'skill') {
        fxPieceId = event.pieceId; fxState = 'skill';
        bumpCounter('skills');
        say('skill');
      } else { bumpCounter('cards'); }
      // 技能/判令卡音效由 sequencer cue（起手＋命中）觸發。
    } else {
      playSound('end');
    }
    if (prevTide && (!state.pendingTide || state.pendingTide.x !== prevTide.x || state.pendingTide.y !== prevTide.y)) {
      if (event.kind === 'endTurn') setFx(prevTide.x, prevTide.y, 'tide', 'seaborn');
      // 潮汐浪聲由 sequencer impact cue 觸發。
    }
    if (tutorialStep >= 0) {
      const checks = ['move', 'skill', 'endTurn', 'win'];
      if (event.kind === checks[tutorialStep] || (checks[tutorialStep] === 'win' && state.winner === 'tribunal')) {
        tutorialStep = Math.min(3, tutorialStep + 1);
        message = TUTORIAL_TEXT[tutorialStep];
      }
    }
    detectShieldBreak();
    if (state.phase === 'over') {
      gameFinished = true;
      message += state.winner === mySide ? '。對局結束，你獲勝。' : '。對局結束。';
      say(state.winner === mySide ? 'win' : 'lose');
      playSound(state.winner === mySide ? 'win' : 'lose');
      onGameOver();
    }
    if (state.ireneDefeated) say('ireneDown');
    seqEnqueue(prevState, [event], 'local');
    render();
    maybeAutoEndTurn();
    maybeAi();
    return;
  }
  // 雲端/連線：技能/判令卡音效等 adopt 後由 sequencer cue 對齊演出，不樂觀預播。
  if (event.kind === 'endTurn') playSound('end');
  setPending(true);
  if (mode === 'online' && socket && socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type: 'event', gameId, seq, event }));
    render();
    return;
  }
  api('POST', '/api/games/' + gameId + '/events', { seq, event })
    .then((data) => adoptGame(data.game))
    .catch((err) => { setPending(false); message = '後台拒絕：' + err.message + '（已重新載入棋局）'; playSound('error'); refreshGame(); });
  render();
}

function adoptGame(game: {
  id: string; seq: number; state: GameState; yourSide: Side | null;
  status: string; endReason: string | null; drawOfferBy: string | null;
  winnerSide?: Side | null; contentId?: string | null;
  players?: Record<Side, OnlinePlayer | null>;
  turnDeadlineAt?: number | null; turnPausedRemainingMs?: number | null;
  rewards?: { currency: string; amount: number; source: string }[];
}, opts: { silent?: boolean } = {}): void {
  // Stale-response guard: an older seq for the same game never overwrites newer state.
  if (game.id === gameId && typeof game.seq === 'number' && game.seq < seq) return;
  const prevState = state;
  const prevGameId = gameId;
  const wasOver = isOver();
  setPending(false);
  gameId = game.id;
  seq = game.seq;
  if (game.id !== prevGameId || game.state.log.length === 0) { reviewInitial = cloneState(game.state); reviewMomentsCache = null; }
  state = game.state;
  if (game.yourSide) mySide = game.yourSide;
  if (game.players) onlinePlayers = { tribunal: game.players.tribunal, seaborn: game.players.seaborn };
  turnDeadlineAt = game.turnDeadlineAt ?? null;
  turnPausedRemainingMs = game.turnPausedRemainingMs ?? null;
  drawOfferBy = game.drawOfferBy;
  winnerSide = game.winnerSide ?? state.winner ?? null;
  endReasonText = game.endReason ?? state.endReason ?? null;
  gameFinished = game.status === 'finished' || state.phase === 'over';
  if (game.rewards) lastGameRewards = game.rewards;
  if (game.contentId) {
    currentStageId = game.contentId.startsWith('campaign:') ? game.contentId.slice(9) : null;
    lastGameSpec = {
      kind: 'content', difficulty: game.state.difficulty,
      cards: game.state.cardsEnabled, stageId: currentStageId, content: game.contentId,
    };
  } else if (mode === 'cloud') {
    currentStageId = null;
    lastGameSpec = {
      kind: 'cloud', difficulty: game.state.difficulty,
      cards: game.state.cardsEnabled, stageId: null, content: null,
    };
  }
  selected = null;
  clearHoverPreview();
  detectShieldBreak();
  if (gameFinished) {
    message = '對局結束（' + (endReasonText || '') + '）：' +
      (effectiveWinner() ? (effectiveWinner() === mySide ? '你獲勝。' : '對手獲勝。') : '和局。');
    if (!wasOver) {
      if (effectiveWinner()) playSound(effectiveWinner() === mySide ? 'win' : 'lose');
      say(effectiveWinner() === mySide ? 'win' : effectiveWinner() ? 'lose' : 'start');
      onGameOver();
    }
  }
  // 連線對手步/觀戰共用演出管線；silent（重連/載入/加入）不重播歷史。
  seqFromAdopt(prevState, prevGameId, state, game.id, !!opts.silent);
  render();
  maybeAutoEndTurn();
}
function setPending(on: boolean): void {
  pendingSubmit = on;
  if (pendingTimer) { clearTimeout(pendingTimer as never); pendingTimer = null; }
  if (on && typeof setTimeout === 'function') {
    // Safety release: a lost response must not lock the board forever.
    pendingTimer = setTimeout(() => { pendingSubmit = false; pendingTimer = null; render(); }, 9000);
  }
}

function refreshGame(): void {
  if (!gameId) { render(); return; }
  api('GET', '/api/games/' + gameId).then((data) => adoptGame(data.game, { silent: true })).catch(() => render());
}
