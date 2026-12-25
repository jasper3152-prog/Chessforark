// web/modules/audio.ts — concatenation unit of the web bundle (see scripts/build-web.mjs).
// Modules share one scope in bundle order; this file is not loaded directly
// (ES modules would fail under file:// CORS), bundle.js is the artifact.
// Audio Engine 階段C+Phase5（與 synth.ts 分工）：本檔管「何時出聲」——動態 BGM
// 三階段＋主畫面/結算氛圍、web/bgm 真實音檔自動優先、切換分頁自動靜音/恢復、
// sequencer cue 對齊觸發、語音＋voice ducking、背景氛圍畫布；
// 合成配方/混音/sfx 音檔探測在 synth.ts。

// ---------- sequencer cue 對齊：起手(anticipation)/滑行(glide)/命中(impact)/波紋(settle) ----------
// 每個 plan 只觸發一次（audioFired 去重）；skip/cancel 不補播；特效關閉走
// instant 時仍播 impact/settle——音效與特效獨立可控（soundOn 單獨開關）。
function playSeqCue(plan: SeqPlan, phase: string): void {
  const host = seqHost();
  for (const cue of plan.audioCues) {
    if (cue.phase !== phase) continue;
    const key = cue.phase + ':' + cue.sound;
    if (plan.audioFired.has(key)) continue;
    plan.audioFired.add(key);
    playSound(cue.sound, { side: plan.actorSide });
    if (host) {
      host.dataset.audioLast = cue.sound;
      const hist = ((host.dataset.audioHistory || '') + ',' + cue.phase + ':' + cue.sound)
        .split(',').filter(Boolean).slice(-24);
      host.dataset.audioHistory = hist.join(',');
    }
  }
  if (phase === 'impact' || phase === 'settle') updateBgmStage();
}

// ---------- 動態 BGM：主畫面/開局偵察/中盤交火/滿潮決戰/結算，層增益交叉淡化 ----------
// 連續節點常駐（海浪/提燈嗡鳴/pad/脈衝/張力低鳴/稀疏鐘聲），切階段只 ramp
// 各層增益（setTargetAtTime tau 0.9，約 2.7s 平滑交叉淡化），不重建節點不爆音。
interface BgmStageDef {
  label: string; sea: number; hum: number; pad: number;
  pulse: number; tension: number; bell: number; seaFilter: number;
}
const BGM_STAGES: Record<string, BgmStageDef> = {
  home: { label: '主畫面：稀疏提燈氛圍', sea: 0.5, hum: 0.5, pad: 0.35, pulse: 0, tension: 0, bell: 0.7, seaFilter: 380 },
  scout: { label: '開局偵察：海浪＋提燈＋稀疏鐘聲', sea: 0.55, hum: 0.55, pad: 0.4, pulse: 0, tension: 0, bell: 0.55, seaFilter: 420 },
  battle: { label: '中盤交火：節奏脈衝層加入', sea: 0.5, hum: 0.45, pad: 0.5, pulse: 0.65, tension: 0.18, bell: 0.25, seaFilter: 520 },
  fulltide: { label: '滿潮決戰：張力低鳴＋密集脈衝', sea: 0.72, hum: 0.3, pad: 0.42, pulse: 0.9, tension: 0.85, bell: 0.12, seaFilter: 680 },
  'settlement-win': { label: '結算勝利：燈火回暖', sea: 0.38, hum: 0.6, pad: 0.55, pulse: 0, tension: 0, bell: 0.8, seaFilter: 360 },
  'settlement-lose': { label: '結算敗北：潮聲沉降', sea: 0.66, hum: 0.25, pad: 0.3, pulse: 0, tension: 0.4, bell: 0.2, seaFilter: 300 },
};
/** 純函數階段判定（可測）：回合＋局勢（損失/破盾提前進中盤）。 */
function bgmStageFor(view: string, round: number, lateRound: number, over: boolean,
  winner: string | null, mine: string, lostCount: number, shieldBroken: boolean): string {
  if (over) return winner === mine ? 'settlement-win' : 'settlement-lose';
  if (view !== 'game') return 'home';
  if (round >= lateRound) return 'fulltide';
  if (round >= 8 || lostCount >= 6 || shieldBroken) return 'battle';
  return 'scout';
}
let bgmStageDesired = 'home';
let bgmStageApplied = '';
interface BgmNodes {
  layers: Record<string, any>; seaFilter: any; fadeGain: any; timer: unknown; step: number;
  stop: () => void;
}
let bgmNodes: BgmNodes | null = null;

// ---------- Phase5 真實 BGM 音檔自動優先：web/bgm/<stage>.mp3|ogg ----------
// stage 鍵同 BGM_STAGES（home/scout/battle/fulltide/settlement-win/-lose）。
// 有檔：HTMLAudio 循環播放（file:// 可運作），音量 = 主×音樂×0.55×duck×淡化，
// 與程序化 BGM 同一套設定與 voice ducking；缺檔/探測失敗回落程序化分層 BGM。
// 探測背景進行、不阻塞、不報錯（比照 web/sfx 探測）；探測中先播程序化，
// 探到檔案再切換。自動播放被擋（NotAllowedError）不標記缺檔，改播程序化，
// 下次使用者開音樂/回前景再試。
interface BgmFileState { state: 'probing' | 'ready' | 'none'; src: string; el: any }
const bgmFileCache: Record<string, BgmFileState> = {};
let bgmFileStage = ''; // 目前以音檔播放的 stage（'' = 程序化 BGM）
let bgmFileBlockedStage = ''; // 自動播放被擋的 stage，避免反覆嘗試
let bgmFileFade = 1; // 切換分頁淡化係數 0..1
let bgmFileFadeTimer: unknown = null;
let bgmHidden = false; // 切換分頁自動靜音中（只影響聲音，不影響遊戲狀態）

function bgmFileVolume(): number {
  const duck = duckCount > 0 ? DUCK_FACTOR : 1;
  return Math.max(0, Math.min(1,
    ((settings.masterVol ?? 80) / 100) * (settings.musicVol / 100) * 0.55 * duck * bgmFileFade));
}
/** 音量/ducking 變更時同步真實 BGM 音檔（synth.ts applyMixerVolumes/duckBgm 呼叫）。 */
function syncBgmFileVolume(): void {
  try {
    const entry = bgmFileCache[bgmFileStage];
    if (entry && entry.el) entry.el.volume = bgmFileVolume();
  } catch { /* audio is optional */ }
}
function probeBgmFile(stage: string): void {
  if (bgmFileCache[stage] || !BGM_STAGES[stage]) return;
  if (typeof Audio === 'undefined') {
    bgmFileCache[stage] = { state: 'none', src: '', el: null };
    return;
  }
  const entry: BgmFileState = { state: 'probing', src: '', el: null };
  bgmFileCache[stage] = entry;
  const candidates = ['bgm/' + stage + '.mp3', 'bgm/' + stage + '.ogg'];
  let idx = 0;
  const attempt = (): void => {
    if (idx >= candidates.length) { entry.state = 'none'; entry.el = null; return; }
    try {
      const elx = new Audio();
      entry.el = elx;
      elx.preload = 'metadata';
      let settled = false;
      const timer = window.setTimeout(() => { if (!settled) { settled = true; idx++; attempt(); } }, 4000);
      elx.addEventListener('loadedmetadata', () => {
        if (settled) return;
        settled = true; clearTimeout(timer);
        entry.state = 'ready'; entry.src = candidates[idx];
        if (settings.music && !bgmHidden && stage === bgmStageDesired) updateBgmStage();
      });
      elx.addEventListener('error', () => {
        if (settled) return;
        settled = true; clearTimeout(timer); idx++; attempt();
      });
      elx.src = candidates[idx];
    } catch { entry.state = 'none'; entry.el = null; }
  };
  attempt();
}
function probeAllBgm(): void {
  Object.keys(BGM_STAGES).forEach((stage, i) => {
    window.setTimeout(() => probeBgmFile(stage), i * 60);
  });
}
function stopBgmFile(): void {
  if (bgmFileFadeTimer) { clearInterval(bgmFileFadeTimer as never); bgmFileFadeTimer = null; }
  bgmFileFade = 1;
  for (const stage of Object.keys(bgmFileCache)) {
    const entry = bgmFileCache[stage];
    if (entry && entry.el) { try { entry.el.pause(); } catch { /* noop */ } }
  }
  bgmFileStage = '';
}
function playBgmFile(stage: string): boolean {
  const entry = bgmFileCache[stage];
  if (!entry || entry.state !== 'ready' || !entry.el) return false;
  try {
    for (const other of Object.keys(bgmFileCache)) {
      if (other !== stage && bgmFileCache[other].el) {
        try { bgmFileCache[other].el.pause(); } catch { /* noop */ }
      }
    }
    bgmFileStage = stage;
    entry.el.loop = true;
    syncBgmFileVolume();
    if (typeof document !== 'undefined' && document.body) {
      document.body.dataset.bgmSource = 'file:' + stage;
    }
    // 程序化分層靜音待命（切回無檔 stage 時 updateBgmStage 重新 ramp）。
    if (bgmNodes && audioCtx) {
      const t = audioCtx.currentTime;
      for (const key of Object.keys(bgmNodes.layers)) {
        bgmNodes.layers[key].gain.setTargetAtTime(0.0001, t, 0.4);
      }
      bgmStageApplied = '';
    }
    const played = entry.el.play();
    if (played && typeof played.catch === 'function') {
      played.catch((err: any) => {
        if (bgmFileStage !== stage) return;
        bgmFileStage = '';
        if (err && err.name === 'NotAllowedError') bgmFileBlockedStage = stage;
        else entry.state = 'none';
        if (settings.music && !bgmHidden) startProceduralBgm();
      });
    }
    return true;
  } catch { return false; }
}
function fadeBgmFileTo(target: number, ms: number, pauseAtEnd: boolean): void {
  try {
    if (bgmFileFadeTimer) clearInterval(bgmFileFadeTimer as never);
    const from = bgmFileFade;
    const steps = Math.max(1, Math.round(ms / 40));
    let i = 0;
    bgmFileFadeTimer = window.setInterval(() => {
      i++;
      bgmFileFade = from + (target - from) * Math.min(1, i / steps);
      syncBgmFileVolume();
      if (i >= steps) {
        if (bgmFileFadeTimer) clearInterval(bgmFileFadeTimer as never);
        bgmFileFadeTimer = null;
        if (pauseAtEnd && target === 0) {
          const entry = bgmFileCache[bgmFileStage];
          if (entry && entry.el) { try { entry.el.pause(); } catch { /* noop */ } }
        }
      }
    }, 40);
  } catch { /* audio is optional */ }
}
/** 切換分頁自動靜音/降噪：隱藏時 BGM 淡出並暫停脈衝（程序化 fadeGain +
 *  音檔音量淡化後 pause），回前景依設定淡入恢復；不影響遊戲狀態，錯誤靜默。 */
function onVisibilityChange(): void {
  try {
    bgmHidden = typeof document !== 'undefined' && !!document.hidden;
    if (typeof document !== 'undefined' && document.body) {
      document.body.dataset.bgmVisibility = bgmHidden ? 'hidden' : 'visible';
    }
    if (!settings.music) return;
    if (bgmHidden) {
      if (bgmNodes && audioCtx) {
        bgmNodes.fadeGain.gain.setTargetAtTime(0.0001, audioCtx.currentTime, 0.12);
      }
      if (bgmFileStage) fadeBgmFileTo(0, 360, true);
      return;
    }
    bgmFileBlockedStage = '';
    if (bgmNodes && audioCtx) {
      bgmNodes.fadeGain.gain.setTargetAtTime(1, audioCtx.currentTime, 0.25);
    }
    if (bgmFileStage && bgmFileStage === bgmStageDesired) {
      const entry = bgmFileCache[bgmFileStage];
      if (entry && entry.el) {
        const played = entry.el.play();
        if (played && typeof played.catch === 'function') played.catch(() => { /* stay silent */ });
      }
      fadeBgmFileTo(1, 500, false);
    } else {
      if (bgmFileStage) stopBgmFile();
      updateBgmStage(); // 依目前 stage/設定恢復（音檔優先，否則程序化）
    }
  } catch { /* audio is optional; never break the game for it */ }
}
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  document.addEventListener('visibilitychange', onVisibilityChange);
}

function updateBgmStage(): void {
  const lost = state.pieces.filter((p) => !p.alive).length;
  const shieldBroken = state.pieces.some((p) => p.alive && p.type === 'king' && !p.shield) &&
    state.round < lateGameRoundFor(state.difficulty);
  const stage = bgmStageFor(currentView, state.round, lateGameRoundFor(state.difficulty),
    isOver(), effectiveWinner(), mySide, lost, shieldBroken);
  bgmStageDesired = stage;
  if (typeof document !== 'undefined' && document.body) {
    if (document.body.dataset.bgmStage !== stage) document.body.dataset.bgmStage = stage;
    if (!document.body.dataset.ducking) document.body.dataset.ducking = 'off';
    if (!document.body.dataset.bgmVisibility) document.body.dataset.bgmVisibility = 'visible';
  }
  if (!settings.music) return;
  probeBgmFile(stage);
  const entry = bgmFileCache[stage];
  if (entry && entry.state === 'ready' && bgmFileBlockedStage !== stage) {
    if (!bgmHidden && bgmFileStage !== stage) playBgmFile(stage);
    else if (bgmFileStage === stage) syncBgmFileVolume();
    return;
  }
  if (bgmFileStage) stopBgmFile();
  if (!bgmNodes || !audioCtx) {
    if (!bgmHidden) startProceduralBgm();
    return;
  }
  if (bgmStageApplied === stage) return;
  bgmStageApplied = stage;
  if (typeof document !== 'undefined' && document.body) document.body.dataset.bgmSource = 'synth';
  const def = BGM_STAGES[stage];
  const t = audioCtx.currentTime;
  for (const key of ['sea', 'hum', 'pad', 'pulse', 'tension', 'bell']) {
    bgmNodes.layers[key].gain.setTargetAtTime(def[key as keyof BgmStageDef] as number, t, 0.9);
  }
  bgmNodes.seaFilter.frequency.setTargetAtTime(def.seaFilter, t, 0.9);
}
function bgmNote(freq: number, dur: number, gain: number, dest: any, type = 'sine'): void {
  if (!audioCtx) return;
  const t = audioCtx.currentTime + 0.02;
  const osc = audioCtx.createOscillator();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t);
  const g = audioCtx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.linearRampToValueAtTime(gain, t + 0.015);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  osc.connect(g).connect(dest);
  osc.start(t); osc.stop(t + dur + 0.05);
}
function bgmPulseStep(): void {
  if (!bgmNodes || !settings.music || bgmHidden) return; // 切換分頁：脈衝暫停
  const stage = bgmStageDesired;
  const step = bgmNodes.step++;
  const def = BGM_STAGES[stage];
  // 節奏層：中盤稀疏心跳式脈衝，滿潮加密＋低鐘。
  const pattern = stage === 'fulltide' ? [1, 0, 1, 0, 1, 1, 0, 1] : [1, 0, 0, 1, 0, 0, 1, 0];
  if (def.pulse > 0 && pattern[step % 8]) {
    bgmNote(92, 0.32, 0.5, bgmNodes.layers.pulse);
    if (stage === 'fulltide' && step % 16 === 0) bgmNote(196, 1.6, 0.16, bgmNodes.layers.pulse);
  }
  // 稀疏鐘聲：主畫面/偵察/勝利結算的提燈氛圍（五聲音階隨機，不搶戲）。
  if (def.bell > 0.4 && Math.random() < 0.16) {
    const scale = [523.25, 587.33, 659.25, 783.99, 880];
    bgmNote(scale[Math.floor(Math.random() * scale.length)], 1.8, 0.07, bgmNodes.layers.bell);
  }
}
function setMusic(on: boolean): void {
  try {
    if (!on) {
      stopBgmFile();
      if (typeof document !== 'undefined' && document.body) document.body.dataset.bgmSource = 'off';
      if (bgmNodes) {
        const nodes = bgmNodes;
        bgmNodes = null;
        bgmStageApplied = '';
        if (nodes.timer) clearInterval(nodes.timer as never);
        if (audioCtx) {
          const t = audioCtx.currentTime;
          for (const key of Object.keys(nodes.layers)) {
            nodes.layers[key].gain.setTargetAtTime(0.0001, t, 0.25);
          }
        }
        window.setTimeout(() => nodes.stop(), 900);
      }
      return;
    }
    // 開音樂（使用者互動）：預探 web/bgm 各 stage，音檔優先、缺檔程序化。
    // WebAudio 不可用時真實音檔仍可播（HTMLAudio），故 ensureAudio 失敗不早退。
    bgmFileBlockedStage = '';
    probeAllBgm();
    ensureAudio();
    applyMixerVolumes();
    updateBgmStage();
  } catch { /* music is optional; never break the game for it */ }
}
/** 程序化分層 BGM 啟動（無真實音檔/音檔被擋時的回落）；已啟動則只同步 stage。 */
function startProceduralBgm(): boolean {
  try {
    if (!ensureAudio() || !musicBus) return false;
    applyMixerVolumes();
    if (bgmNodes) { updateBgmStage(); return true; }
    const fadeGain = audioCtx.createGain(); // 切換分頁淡出/恢復的總閘門
    fadeGain.gain.value = bgmHidden ? 0.0001 : 1;
    fadeGain.connect(musicBus);
    const layer = (): any => {
      const g = audioCtx.createGain();
      g.gain.value = 0.0001;
      g.connect(fadeGain);
      return g;
    };
    const layers: Record<string, any> = {
      sea: layer(), hum: layer(), pad: layer(), pulse: layer(), tension: layer(), bell: layer(),
    };
    const sources: any[] = [];
    // 海浪：棕噪聲循環＋低通，慢 swell LFO。
    const sea = audioCtx.createBufferSource();
    sea.buffer = noiseBuffer('brown'); sea.loop = true;
    const seaFilter = audioCtx.createBiquadFilter();
    seaFilter.type = 'lowpass'; seaFilter.frequency.value = 420;
    const swell = audioCtx.createGain(); swell.gain.value = 0.62;
    const lfo = audioCtx.createOscillator(); lfo.frequency.value = 0.09;
    const lfoGain = audioCtx.createGain(); lfoGain.gain.value = 0.34;
    lfo.connect(lfoGain).connect(swell.gain);
    sea.connect(seaFilter).connect(swell).connect(layers.sea);
    sea.start(); lfo.start(); sources.push(sea, lfo);
    // 提燈嗡鳴＋暖 pad（A-C-E，審判庭燈火和聲）。
    for (const [freq, gain, dest, type] of [
      [196, 0.05, layers.hum, 'sine'], [293.66, 0.02, layers.hum, 'sine'],
      [220, 0.028, layers.pad, 'triangle'], [261.63, 0.024, layers.pad, 'triangle'],
      [329.63, 0.02, layers.pad, 'triangle'],
      [55, 0.16, layers.tension, 'sine'], [58.27, 0.1, layers.tension, 'sine'],
      [155.56, 0.035, layers.tension, 'triangle'],
    ] as [number, number, any, string][]) {
      const osc = audioCtx.createOscillator();
      osc.type = type; osc.frequency.value = freq;
      const g = audioCtx.createGain(); g.gain.value = gain;
      osc.connect(g).connect(dest);
      osc.start(); sources.push(osc);
    }
    const timer = typeof window.setInterval === 'function'
      ? window.setInterval(bgmPulseStep, 480) : null;
    bgmNodes = {
      layers, seaFilter, fadeGain, timer, step: 0,
      stop: () => {
        for (const src of sources) { try { src.stop(); } catch { /* already stopped */ } }
        for (const key of Object.keys(layers)) { try { layers[key].disconnect(); } catch { /* noop */ } }
        try { fadeGain.disconnect(); } catch { /* noop */ }
      },
    };
    bgmStageApplied = '';
    updateBgmStage();
    return true;
  } catch { return false; /* music is optional; never break the game for it */ }
}

// ---------- voice: original JP lines, mp3 -> speechSynthesis -> subtitle ----------
interface VoiceLine { id: string; file: string; trigger: string; ja: string; zh: string }
const VOICE_LINES: VoiceLine[] = [
  { id: 'login-01', file: 'login-01.mp3', trigger: 'login', ja: 'ドクター、提灯は点っています。海岸線を守りましょう。', zh: 'Doctor，提燈已點上。守住海岸線。' },
  { id: 'login-02', file: 'login-02.mp3', trigger: 'login', ja: '潮が満ちてきます。判決の準備を。', zh: '海潮正在漲。準備判決。' },
  { id: 'start-01', file: 'start-01.mp3', trigger: 'start', ja: '一歩目から、退きません。', zh: '從第一步起，不退。' },
  { id: 'start-02', file: 'start-02.mp3', trigger: 'start', ja: '深海へ帰る道は、私が照らします。', zh: '退回深海的路，由我照亮。' },
  { id: 'select-01', file: 'select-01.mp3', trigger: 'select', ja: 'はい、ここにいます。', zh: '是，我在這裡。' },
  { id: 'select-02', file: 'select-02.mp3', trigger: 'select', ja: '指示を、ドクター。', zh: '請指示，Doctor。' },
  { id: 'move-01', file: 'move-01.mp3', trigger: 'move', ja: '進みます。灯りは絶やしません。', zh: '前進。燈火不會熄。' },
  { id: 'move-02', file: 'move-02.mp3', trigger: 'move', ja: '足元に気をつけて。海水が近い。', zh: '小心腳下，海水很近。' },
  { id: 'skill-01', file: 'skill-01.mp3', trigger: 'skill', ja: '灯火の届く場所は、審判庭の領地です。', zh: '燈火所至，皆為審判庭的領地。' },
  { id: 'skill-02', file: 'skill-02.mp3', trigger: 'skill', ja: '細剣と手炮、どちらも判決のため。', zh: '細劍與手炮，都是為了判決。' },
  { id: 'trapped-01', file: 'trapped-01.mp3', trigger: 'trapped', ja: '海水に足を取られました……次で取り返します。', zh: '海水纏住了腳步……下一回合討回來。' },
  { id: 'trapped-02', file: 'trapped-02.mp3', trigger: 'trapped', ja: '動けなくても、提灯は掲げ続けます。', zh: '即使動不了，也會繼續舉著提燈。' },
  { id: 'capture-01', file: 'capture-01.mp3', trigger: 'capture', ja: '判決、執行。', zh: '判決，執行。' },
  { id: 'capture-02', file: 'capture-02.mp3', trigger: 'capture', ja: '一格、押し戻しました。', zh: '又退回去一格。' },
  { id: 'shield-01', file: 'shield-01.mp3', trigger: 'breakShield', ja: '護盾が砕けました。今です、ドクター。', zh: '護盾碎了。就是現在，Doctor。' },
  { id: 'shield-02', file: 'shield-02.mp3', trigger: 'breakShield', ja: '核心が見えました。あと一押し。', zh: '看見核心了。再推一步。' },
  { id: 'win-01', file: 'win-01.mp3', trigger: 'win', ja: '満潮は退きました。海岸線は守られました。', zh: '滿潮已退。海岸線，守住了。' },
  { id: 'win-02', file: 'win-02.mp3', trigger: 'win', ja: '提灯は、消えていません。', zh: '提燈，沒有熄。' },
  { id: 'lose-01', file: 'lose-01.mp3', trigger: 'lose', ja: '今回は潮に負けました。次は、もっと堅く。', zh: '這次輸給了海潮。下一次，我們會更堅定。' },
  { id: 'lose-02', file: 'lose-02.mp3', trigger: 'lose', ja: '退くのは今日だけです。必ず戻ります。', zh: '退卻只有今天。一定會回來。' },
  { id: 'idle-01', file: 'idle-01.mp3', trigger: 'idle', ja: 'ドクター、潮の音が聞こえますか。', zh: 'Doctor，聽得見潮聲嗎？' },
  { id: 'idle-02', file: 'idle-02.mp3', trigger: 'idle', ja: '古いレコードの音を、思い出していました。', zh: '想起了舊唱片的聲音。' },
  { id: 'card-01', file: 'card-01.mp3', trigger: 'card', ja: '判令は下りました。', zh: '判令已下。' },
  { id: 'tide-01', file: 'tide-01.mp3', trigger: 'tide', ja: '満潮決戦が近づいています。護盾は消えます。', zh: '滿潮決戰將至，護盾將消散。' },
  { id: 'down-01', file: 'down-01.mp3', trigger: 'ireneDown', ja: 'まだ立てます……提灯を託します、前へ。', zh: '我還站得起來……提燈交給你們，繼續前進。' },
  { id: 'threat-01', file: 'threat-01.mp3', trigger: 'threat', ja: '警告です、ドクター。核心が狙われています。', zh: '警告，Doctor。核心正在被盯上。' },
];
function voiceLineFor(trigger: string): VoiceLine | null {
  const pool = VOICE_LINES.filter((v) => v.trigger === trigger);
  if (!pool.length) return null;
  return pool[(state.turnIndex + state.round) % pool.length];
}
function renderSubtitle(): void {
  const sub = el('subtitle');
  if (!sub) return;
  const show = settings.subtitle && subtitleText.length > 0;
  sub.className = show ? 'show' : '';
  sub.textContent = show ? '艾麗妮：「' + subtitleText + '」' : '';
}
function speakFallback(line: VoiceLine): void {
  try {
    const synth = (window as any).speechSynthesis;
    if (!synth || typeof (window as any).SpeechSynthesisUtterance !== 'function') return;
    const utter = new (window as any).SpeechSynthesisUtterance(line.ja);
    utter.lang = 'ja-JP';
    utter.rate = 0.95;
    utter.volume = voiceTrackVolume();
    const voices = typeof synth.getVoices === 'function' ? synth.getVoices() : [];
    const ja = voices.find((v: any) => String(v.lang || '').toLowerCase().startsWith('ja'));
    if (ja) utter.voice = ja;
    duckBgm(true);
    let unducked = false;
    const unduck = (): void => { if (!unducked) { unducked = true; duckBgm(false); } };
    utter.onend = unduck;
    utter.onerror = unduck;
    window.setTimeout(unduck, 4000 + line.ja.length * 220); // safety if onend never fires
    synth.speak(utter);
  } catch { /* subtitle already shown */ }
}
function playVoice(trigger: string, force = false): void {
  const line = voiceLineFor(trigger);
  if (!line) return;
  const now = Date.now();
  if (!force) {
    if (!settings.voice) { subtitleText = settings.lines ? line.zh : subtitleText; renderSubtitle(); return; }
    if (now - lastVoiceAt < 2600) return; // global anti-spam cooldown
    if ((voiceCooldownUntil[trigger] || 0) > now) return;
  }
  lastVoiceAt = now;
  voiceCooldownUntil[trigger] = now + (trigger === 'select' || trigger === 'move' ? 9000 : 5000);
  subtitleText = line.zh;
  renderSubtitle();
  // Priority: web/voice/<file>.mp3 -> speechSynthesis (ja) -> subtitle only.
  try {
    if (typeof Audio === 'undefined') { speakFallback(line); return; }
    const audio = new Audio('voice/' + line.file);
    audio.volume = voiceTrackVolume();
    let fellBack = false;
    let ducking = false;
    const unduck = (): void => { if (ducking) { ducking = false; duckBgm(false); } };
    const fallback = (): void => { unduck(); if (!fellBack) { fellBack = true; speakFallback(line); } };
    audio.addEventListener('playing', () => { if (!ducking) { ducking = true; duckBgm(true); } });
    audio.addEventListener('ended', unduck);
    audio.addEventListener('pause', unduck);
    audio.addEventListener('error', fallback);
    const played = audio.play();
    if (played && typeof played.catch === 'function') played.catch(fallback);
  } catch { speakFallback(line); }
}
function detectShieldBreak(): void {
  for (const p of state.pieces) {
    if (p.type !== 'king') continue;
    const before = shieldPrev[p.side];
    if (before === true && p.alive && !p.shield) {
      playVoice('breakShield');
      // 破盾音效由 sequencer impact cue（shieldbreak）觸發，避免重複。
      setFx(p.x, p.y, 'shieldbreak', p.side === 'tribunal' ? 'seaborn' : 'tribunal');
      screenFx('shieldbreak');
    }
    shieldPrev[p.side] = p.shield;
  }
}


// ---------- ambience canvas（背景氛圍畫面；BGM 見上方） ----------
let ambienceStarted = false;
function startAmbience(): void {
  if (ambienceStarted) return;
  const canvas = el('ambience') as HTMLCanvasElement | null;
  if (!canvas || typeof canvas.getContext !== 'function') return;
  if (typeof window.requestAnimationFrame !== 'function') return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ambienceStarted = true;
  interface Mote { x: number; y: number; r: number; v: number; drift: number; depth: number }
  interface Sparkle { x: number; y: number; phase: number; size: number }
  let motes: Mote[] = [];
  let sparkles: Sparkle[] = [];
  let ambienceDpr = 1;
  let ambienceW = 800;
  let ambienceH = 600;
  const resize = (): void => {
    ambienceW = window.innerWidth || 800;
    ambienceH = window.innerHeight || 600;
    ambienceDpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
    canvas.width = Math.round(ambienceW * ambienceDpr);
    canvas.height = Math.round(ambienceH * ambienceDpr);
    canvas.style.width = ambienceW + 'px';
    canvas.style.height = ambienceH + 'px';
    const areaScale = Math.min(1.6, Math.max(0.55, ambienceW * ambienceH / 900000));
    motes = Array.from({ length: Math.round(118 * areaScale) }, () => {
      const depth = Math.random();
      return {
        x: Math.random() * ambienceW, y: Math.random() * ambienceH,
        r: 0.55 + depth * 2.3, v: 0.07 + depth * 0.34,
        drift: Math.random() * 6.28, depth,
      };
    });
    sparkles = Array.from({ length: Math.round(72 * areaScale) }, () => ({
      x: Math.random() * ambienceW,
      y: ambienceH * (0.58 + Math.random() * 0.4),
      phase: Math.random() * 6.28, size: 2 + Math.random() * 7,
    }));
  };
  resize();
  if (typeof window.addEventListener === 'function') window.addEventListener('resize', resize);
  let t = 0;
  let lastFrame = 0;
  const frame = (now = 0): void => {
    window.requestAnimationFrame(frame);
    if (!settings.ambience || settings.reduced || !settings.anim) return;
    if (typeof document !== 'undefined' && document.hidden) return;
    // Phone protection: if frames are consistently slow, draw every other
    // frame's worth of motion instead of piling up work.
    if (lastFrame && now - lastFrame > 42 && Math.floor(now / 16) % 2 === 0) return;
    lastFrame = now;
    t += 0.016;
    ctx.setTransform(ambienceDpr, 0, 0, ambienceDpr, 0, 0);
    ctx.clearRect(0, 0, ambienceW, ambienceH);
    const lush = fxLevel() === 'high';
    // Distant coast: horizon glow, tribunal tower windows, lighthouse beam.
    const horizon = ambienceH * 0.62;
    const skyGlow = ctx.createLinearGradient(0, 0, 0, horizon);
    skyGlow.addColorStop(0, 'rgba(159,216,222,0.035)');
    skyGlow.addColorStop(0.72, 'rgba(242,193,78,0.045)');
    skyGlow.addColorStop(1, 'rgba(30,110,126,0.10)');
    ctx.fillStyle = skyGlow;
    ctx.fillRect(0, 0, ambienceW, horizon);
    ctx.fillStyle = 'rgba(10,14,15,0.34)';
    for (let i = 0; i < (lush ? 7 : 4); i++) {
      const x = ambienceW * (0.04 + i * 0.145);
      const towerH = 54 + ((i * 37) % 72);
      ctx.fillRect(x, horizon - towerH, 26 + (i % 3) * 9, towerH);
      ctx.fillStyle = 'rgba(255,233,168,0.34)';
      for (let wy = horizon - towerH + 12; wy < horizon - 10; wy += 17) {
        if ((Math.floor(wy) + i) % 3 !== 0) ctx.fillRect(x + 6 + (i % 2) * 8, wy, 3, 4);
      }
      ctx.fillStyle = 'rgba(10,14,15,0.34)';
    }
    const lampX = ambienceW * 0.86;
    const lampY = horizon - 118;
    ctx.fillStyle = 'rgba(10,14,15,0.52)';
    ctx.beginPath();
    ctx.moveTo(lampX - 13, horizon); ctx.lineTo(lampX - 6, lampY);
    ctx.lineTo(lampX + 7, lampY); ctx.lineTo(lampX + 15, horizon); ctx.closePath(); ctx.fill();
    const beamAngle = Math.sin(t * 0.22) * 0.38 - 0.12;
    ctx.save();
    ctx.translate(lampX, lampY + 4);
    ctx.rotate(beamAngle);
    const beam = ctx.createLinearGradient(0, 0, -ambienceW * 0.42, 0);
    beam.addColorStop(0, 'rgba(255,246,216,0.20)');
    beam.addColorStop(1, 'rgba(255,246,216,0)');
    ctx.fillStyle = beam;
    ctx.beginPath();
    ctx.moveTo(0, 0); ctx.lineTo(-ambienceW * 0.42, -34); ctx.lineTo(-ambienceW * 0.42, 34);
    ctx.closePath(); ctx.fill();
    ctx.restore();
    ctx.beginPath(); ctx.arc(lampX, lampY + 4, 5, 0, 6.29);
    ctx.fillStyle = 'rgba(255,246,216,0.82)'; ctx.fill();
    // Fog bands at three depths.
    for (let i = 0; i < (lush ? 5 : 3); i++) {
      const y = ambienceH * (0.16 + i * 0.17) + Math.sin(t * (0.22 + i * 0.05) + i) * (8 + i * 3);
      ctx.fillStyle = 'rgba(184,184,178,' + (0.028 + i * 0.009) + ')';
      ctx.fillRect(-30, y, ambienceW + 60, 34 + i * 13);
    }
    // Lantern motes / sea foam motes in depth layers.
    for (const mote of motes) {
      if (!lush && mote.depth < 0.42) continue;
      mote.y -= mote.v;
      mote.x += Math.sin(t * (0.7 + mote.depth) + mote.drift) * (0.12 + mote.depth * 0.28);
      if (mote.y < -5) { mote.y = ambienceH + 5; mote.x = Math.random() * ambienceW; }
      const seaSide = mote.x > ambienceW * 0.58;
      ctx.beginPath();
      ctx.arc(mote.x, mote.y, mote.r, 0, 6.29);
      ctx.fillStyle = seaSide
        ? 'rgba(159,216,222,' + (0.16 + mote.depth * 0.34) + ')'
        : 'rgba(242,193,78,' + (0.20 + mote.depth * 0.42) + ')';
      ctx.fill();
      if (lush && mote.depth > 0.82) {
        ctx.beginPath(); ctx.arc(mote.x, mote.y, mote.r * 2.7, 0, 6.29);
        ctx.fillStyle = seaSide ? 'rgba(127,212,242,0.055)' : 'rgba(242,193,78,0.065)';
        ctx.fill();
      }
    }
    // Sea surface sparkles below the horizon.
    ctx.lineWidth = 1.2;
    for (const sparkle of sparkles) {
      const alpha = 0.08 + 0.22 * (0.5 + 0.5 * Math.sin(t * 1.7 + sparkle.phase));
      ctx.strokeStyle = 'rgba(191,243,245,' + alpha + ')';
      ctx.beginPath();
      ctx.moveTo(sparkle.x - sparkle.size, sparkle.y);
      ctx.lineTo(sparkle.x + sparkle.size, sparkle.y + Math.sin(t + sparkle.phase) * 1.6);
      ctx.stroke();
    }
    // Foreground reef silhouettes + layered wave lines.
    ctx.fillStyle = 'rgba(8,12,13,0.42)';
    ctx.beginPath();
    ctx.moveTo(0, ambienceH);
    for (let x = 0; x <= ambienceW; x += 46) {
      ctx.lineTo(x, ambienceH - 18 - Math.abs(Math.sin(x * 0.018 + 1.4)) * 34);
    }
    ctx.lineTo(ambienceW, ambienceH); ctx.closePath(); ctx.fill();
    for (let row = 0; row < (lush ? 4 : 2); row++) {
      ctx.beginPath();
      ctx.strokeStyle = 'rgba(47,212,196,' + (0.22 - row * 0.035) + ')';
      ctx.lineWidth = 1.6 - row * 0.18;
      const baseY = ambienceH - 22 - row * 17;
      for (let x = 0; x <= ambienceW; x += 14) {
        const y = baseY + Math.sin(x * 0.02 + t * (1.05 + row * 0.38)) * (3.4 + row);
        if (x === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
  };
  window.requestAnimationFrame(frame);
}
