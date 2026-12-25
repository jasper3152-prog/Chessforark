// web/modules/synth.ts — concatenation unit of the web bundle (see scripts/build-web.mjs).
// Modules share one scope in bundle order; this file is not loaded directly
// (ES modules would fail under file:// CORS), bundle.js is the artifact.
// Audio Engine 階段C+Phase5: 多層物理質感合成音效（取代 8-bit 蜂鳴）、四軌混音
// （主音量/音效/音樂/語音）＋壓限、真實音檔自動替換探測、輕混響 send、
// tone/partials 音高微隨機（旋律音 fixedPitch 排除）、voice ducking 規格化。
// 開閉原則：新音效 = registerSfx 加一列資料（layer 配方），不改播放核心。
// 關注點分離：本檔只管「聲音怎麼合成/混音/找檔」；何時觸發由 sequencer
// 時間軸（timeline cue 表）與 UI 事件決定；BGM/語音在 audio.ts。

// ---------- layer 配方：osc（音高滑移）/ noise（摩擦/浪/碎裂）/ partials（金屬/玻璃/鐘） ----------
interface SfxLayer {
  kind: 'osc' | 'noise' | 'partials';
  at?: number; // 起始偏移（秒）
  dur: number;
  gain: number; // 0..1 相對峰值
  attack?: number; // 起音秒數（swell 用大值）
  type?: string; // osc 波形
  freq?: number;
  freqEnd?: number; // 音高滑移終點（thump 下墜 / 氣泡上揚）
  noiseKind?: 'white' | 'pink' | 'brown';
  filter?: string; // biquad type
  filterFreq?: number;
  filterEnd?: number;
  q?: number;
  partials?: [number, number, number][]; // [倍率, 相對增益, 時長倍率]
  fixedPitch?: boolean; // 旋律/和聲層排除音高隨機，避免走音
}
interface SfxDef {
  label: string; file: string; gain: number;
  reverb?: number; // 輕混響 send 量 0..1（提燈/破盾/鐘聲類少量，見 ensureReverb）
  fixedPitch?: boolean; // 勝負終曲等旋律音效整體排除音高隨機
  layers: SfxLayer[];
}

const tone = (freq: number, freqEnd: number, dur: number, gain: number, extra: Partial<SfxLayer> = {}): SfxLayer =>
  ({ kind: 'osc', type: 'sine', freq, freqEnd, dur, gain, ...extra });
const noiseL = (noiseKind: 'white' | 'pink' | 'brown', filter: string, filterFreq: number,
  filterEnd: number, dur: number, gain: number, extra: Partial<SfxLayer> = {}): SfxLayer =>
  ({ kind: 'noise', noiseKind, filter, filterFreq, filterEnd, dur, gain, ...extra });
const part = (freq: number, partials: [number, number, number][], dur: number, gain: number,
  extra: Partial<SfxLayer> = {}): SfxLayer =>
  ({ kind: 'partials', freq, partials, dur, gain, ...extra });
// 共用泛音配方：鐘（非諧和長衰減）、玻璃（高頻脆響）、金屬刃（極高泛音）、石板（低悶共鳴）。
const BELL: [number, number, number][] = [[1, 1, 1], [2.02, 0.55, 0.7], [2.74, 0.32, 0.45], [3.76, 0.18, 0.3], [5.4, 0.07, 0.16]];
const GLASS: [number, number, number][] = [[1, 1, 1], [2.31, 0.6, 0.6], [3.87, 0.4, 0.4], [5.13, 0.22, 0.25]];
const BLADE: [number, number, number][] = [[1, 1, 1], [1.5, 0.5, 0.7], [2.76, 0.34, 0.45], [4.07, 0.16, 0.28]];
const STONE: [number, number, number][] = [[1, 1, 1], [1.63, 0.5, 0.55], [2.48, 0.24, 0.3]];
const CHAIN: [number, number, number][] = [[1, 1, 1], [1.83, 0.62, 0.6], [2.97, 0.4, 0.42], [4.31, 0.22, 0.26]]; // 鎖鏈金屬環扣（短促非諧和）
const thump = (from: number, to: number, dur: number, gain: number, at = 0): SfxLayer =>
  tone(from, to, dur, gain, { at, attack: 0.004 });
const bubble = (from: number, to: number, at: number, gain: number): SfxLayer =>
  tone(from, to, 0.14, gain, { at, attack: 0.02 });
const mechClick = (at: number, gain: number): SfxLayer =>
  noiseL('white', 'bandpass', 2400, 1600, 0.035, gain, { at, q: 2.2, attack: 0.002 });

// ---------- 音效註冊表：name 同時是 web/sfx/<name>.mp3|ogg 的檔名 ----------
const SFX_REGISTRY: Record<string, SfxDef> = {};
function registerSfx(name: string, def: SfxDef): void { SFX_REGISTRY[name] = def; }

registerSfx('select', { label: '選棋：金屬輕觸＋提燈玻璃', file: 'select', gain: 0.5, reverb: 0.12, layers: [
  mechClick(0, 0.2), part(2093, BLADE, 0.28, 0.14),
  part(1568, GLASS, 0.32, 0.3, { at: 0.015 }), tone(784, 740, 0.18, 0.14, { at: 0.015 }),
] });
registerSfx('ui-click', { label: 'UI 點擊：終端機機械鍵', file: 'ui-click', gain: 0.55, layers: [
  mechClick(0, 0.5), thump(210, 130, 0.07, 0.3),
] });
registerSfx('ui-confirm', { label: 'UI 確認：機械鍵＋終端機雙音', file: 'ui-confirm', gain: 0.55, layers: [
  mechClick(0, 0.45), part(1175, GLASS, 0.22, 0.2, { at: 0.05 }), part(1568, GLASS, 0.3, 0.18, { at: 0.13 }),
] });
registerSfx('error', { label: '錯誤：終端機低鳴拒絕', file: 'error', gain: 0.6, fixedPitch: true, layers: [
  mechClick(0, 0.4),
  tone(185, 165, 0.22, 0.34, { type: 'sawtooth', filter: 'lowpass', filterFreq: 720, filterEnd: 480 }),
  tone(196, 175, 0.22, 0.22, { type: 'sawtooth', filter: 'lowpass', filterFreq: 720, filterEnd: 480 }),
] });
registerSfx('end', { label: '結束回合：機械開關落下', file: 'end', gain: 0.6, layers: [
  mechClick(0, 0.5), mechClick(0.07, 0.34), thump(150, 88, 0.16, 0.42, 0.07),
] });
registerSfx('slide', { label: '棋子滑行：石面摩擦', file: 'slide', gain: 0.7, layers: [
  noiseL('pink', 'bandpass', 950, 520, 0.34, 0.34, { q: 1.1, attack: 0.05 }),
  noiseL('brown', 'lowpass', 380, 240, 0.34, 0.3, { attack: 0.05 }),
] });
registerSfx('land', { label: '石板落子：低頻 thump＋石共鳴', file: 'land', gain: 0.95, layers: [
  thump(124, 47, 0.3, 0.95), noiseL('brown', 'lowpass', 320, 160, 0.18, 0.55),
  part(212, STONE, 0.22, 0.3),
] });
registerSfx('move', { label: '移動（直呼相容）：滑行＋落子', file: 'move', gain: 0.9, layers: [
  noiseL('pink', 'bandpass', 950, 520, 0.3, 0.3, { q: 1.1, attack: 0.05 }),
  thump(124, 47, 0.3, 0.9, 0.24), part(212, STONE, 0.22, 0.28, { at: 0.24 }),
] });
registerSfx('blade', { label: '劍刃揮擊：破風＋金屬共鳴', file: 'blade', gain: 0.75, reverb: 0.16, layers: [
  noiseL('white', 'highpass', 6200, 1900, 0.18, 0.3, { attack: 0.03 }),
  part(2637, BLADE, 0.55, 0.16, { at: 0.07 }),
] });
registerSfx('capture', { label: '吃子衝擊：重擊＋刃鳴＋碎屑', file: 'capture', gain: 1, reverb: 0.18, layers: [
  thump(148, 40, 0.38, 1), noiseL('white', 'lowpass', 1400, 500, 0.22, 0.55),
  part(1976, BLADE, 0.6, 0.24, { at: 0.02 }),
  noiseL('white', 'highpass', 3400, 5200, 0.3, 0.16, { at: 0.06 }),
] });
registerSfx('corehit', { label: '核心擊破：巨震＋玻璃＋低鳴', file: 'corehit', gain: 1, reverb: 0.3, layers: [
  thump(110, 32, 0.7, 1), noiseL('brown', 'lowpass', 520, 140, 0.6, 0.7),
  part(2349, GLASS, 0.9, 0.3, { at: 0.03 }), part(131, BELL, 1.4, 0.42, { at: 0.05 }),
] });
registerSfx('shieldbreak', { label: '破盾：玻璃碎裂（噪聲＋高頻碎片）', file: 'shieldbreak', gain: 0.95, reverb: 0.26, layers: [
  noiseL('white', 'highpass', 3800, 6500, 0.28, 0.5, { attack: 0.003 }),
  part(3136, GLASS, 0.7, 0.34), part(4186, GLASS, 0.55, 0.26, { at: 0.07 }),
  part(5274, GLASS, 0.45, 0.2, { at: 0.15 }), thump(96, 44, 0.32, 0.5),
] });
registerSfx('lantern', { label: '提燈共鳴：玻璃輕響＋火焰氣息＋泛音共鳴', file: 'lantern', gain: 0.65, reverb: 0.32, layers: [
  part(1568, GLASS, 0.5, 0.26),
  noiseL('pink', 'bandpass', 420, 560, 0.7, 0.16, { q: 0.8, attack: 0.22 }),
  tone(523, 523, 0.55, 0.12, { attack: 0.12 }),
  tone(1046, 1046, 0.5, 0.055, { at: 0.04, attack: 0.16 }),
  tone(1568, 1568, 0.42, 0.03, { at: 0.08, attack: 0.2 }),
] });
registerSfx('pressure', { label: '海嗣起手：水壓湧動＋氣泡', file: 'pressure', gain: 0.8, layers: [
  tone(74, 46, 0.65, 0.6, { attack: 0.2 }),
  noiseL('brown', 'lowpass', 260, 420, 0.65, 0.5, { attack: 0.2 }),
  bubble(320, 880, 0.1, 0.14), bubble(260, 720, 0.26, 0.12), bubble(390, 990, 0.42, 0.1),
] });
registerSfx('skill-tribunal', { label: '審判庭技能：鐘聲＋燈火', file: 'skill-tribunal', gain: 0.9, reverb: 0.34, layers: [
  part(392, BELL, 1.5, 0.5), part(784, BELL, 1.1, 0.24, { at: 0.04 }),
  part(1568, GLASS, 0.5, 0.2, { at: 0.02 }),
  noiseL('pink', 'bandpass', 460, 640, 0.9, 0.18, { q: 0.8, attack: 0.25 }),
] });
registerSfx('skill-seaborn', { label: '海嗣技能：水壓＋氣泡湧升', file: 'skill-seaborn', gain: 0.9, layers: [
  tone(68, 42, 0.9, 0.7, { attack: 0.18 }),
  noiseL('pink', 'bandpass', 720, 260, 0.85, 0.42, { q: 0.9, attack: 0.15 }),
  bubble(240, 760, 0.08, 0.16), bubble(330, 940, 0.24, 0.15),
  bubble(210, 640, 0.4, 0.13), bubble(420, 1100, 0.55, 0.11),
] });
registerSfx('card', { label: '判令卡：紙聲翻動＋終端機確認', file: 'card', gain: 0.7, reverb: 0.1, layers: [
  noiseL('pink', 'bandpass', 1800, 900, 0.2, 0.34, { q: 1.4, attack: 0.02 }),
  noiseL('white', 'bandpass', 3200, 1500, 0.14, 0.18, { q: 1.1, at: 0.07, attack: 0.015 }),
  mechClick(0.12, 0.36), part(988, BELL, 0.7, 0.2, { at: 0.14 }),
] });
registerSfx('trapped-sea', { label: '受困（海水）：吞沒＋氣泡下沉', file: 'trapped-sea', gain: 0.85, layers: [
  tone(520, 170, 0.42, 0.4, { attack: 0.03 }),
  noiseL('brown', 'lowpass', 640, 220, 0.5, 0.55, { attack: 0.04 }),
  bubble(620, 300, 0.12, 0.13), bubble(480, 240, 0.3, 0.11),
] });
registerSfx('trapped-light', { label: '受困（燈光）：光牢嗡鳴＋玻璃', file: 'trapped-light', gain: 0.85, reverb: 0.16, layers: [
  tone(880, 860, 0.55, 0.22, { attack: 0.02 }),
  tone(1318, 1290, 0.45, 0.12, { attack: 0.02 }),
  part(2093, GLASS, 0.6, 0.26), thump(140, 70, 0.3, 0.4),
] });
registerSfx('chain', { label: '受困鎖鏈：金屬環扣收緊', file: 'chain', gain: 0.8, reverb: 0.14, layers: [
  part(2637, CHAIN, 0.3, 0.3), part(2093, CHAIN, 0.34, 0.26, { at: 0.09 }),
  part(1568, CHAIN, 0.42, 0.24, { at: 0.19 }),
  noiseL('white', 'bandpass', 3600, 2200, 0.3, 0.2, { q: 1.6, at: 0.03, attack: 0.01 }),
  thump(132, 64, 0.3, 0.42, 0.19),
] });
registerSfx('tide', { label: '潮汐推進：浪聲湧上＋泡沫', file: 'tide', gain: 0.9, layers: [
  noiseL('pink', 'lowpass', 320, 980, 0.95, 0.62, { attack: 0.34 }),
  noiseL('brown', 'lowpass', 240, 380, 0.95, 0.5, { attack: 0.3 }),
  noiseL('white', 'highpass', 2600, 3800, 0.6, 0.14, { at: 0.38, attack: 0.2 }),
] });
registerSfx('fulltide', { label: '滿潮決戰：低鳴＋遠鐘＋浪湧', file: 'fulltide', gain: 1, reverb: 0.24, fixedPitch: true, layers: [
  tone(55, 55, 1.8, 0.72, { attack: 0.5 }), tone(82.4, 82.4, 1.8, 0.4, { attack: 0.5 }),
  noiseL('brown', 'lowpass', 300, 640, 1.7, 0.6, { attack: 0.6 }),
  part(196, BELL, 2, 0.36, { at: 0.15 }),
] });
registerSfx('territory', { label: '領地波紋：水面漣漪/燈火擴散', file: 'territory', gain: 0.55, layers: [
  tone(660, 440, 0.4, 0.2, { attack: 0.03 }),
  noiseL('pink', 'bandpass', 820, 520, 0.45, 0.2, { q: 1, attack: 0.08 }),
] });
registerSfx('promotion', { label: '升變：鐘聲上揚＋火焰', file: 'promotion', gain: 0.85, reverb: 0.3, fixedPitch: true, layers: [
  part(523, BELL, 1, 0.36), part(784, BELL, 1.1, 0.32, { at: 0.14 }),
  noiseL('pink', 'bandpass', 460, 720, 0.8, 0.18, { q: 0.8, attack: 0.2 }),
  thump(110, 55, 0.4, 0.45, 0.14),
] });
registerSfx('summon', { label: '召喚：湧現＋泛音', file: 'summon', gain: 0.8, reverb: 0.2, layers: [
  noiseL('pink', 'bandpass', 380, 1100, 0.6, 0.36, { q: 1, attack: 0.18 }),
  part(659, BELL, 0.9, 0.28, { at: 0.18 }), bubble(300, 820, 0.22, 0.1),
] });
registerSfx('rescue', { label: '解除受困/護盾恢復：燈火重燃', file: 'rescue', gain: 0.7, reverb: 0.2, layers: [
  part(1318, GLASS, 0.55, 0.26), tone(659, 659, 0.5, 0.16, { attack: 0.06 }),
  noiseL('pink', 'bandpass', 440, 620, 0.6, 0.14, { q: 0.8, attack: 0.18 }),
] });
registerSfx('win', { label: '勝利終曲：鐘聲琶音＋提燈', file: 'win', gain: 0.95, reverb: 0.3, fixedPitch: true, layers: [
  part(523, BELL, 1.4, 0.4), part(659, BELL, 1.4, 0.38, { at: 0.17 }),
  part(784, BELL, 1.5, 0.4, { at: 0.34 }), part(1047, BELL, 1.9, 0.44, { at: 0.53 }),
  noiseL('pink', 'bandpass', 460, 660, 1.4, 0.16, { q: 0.8, attack: 0.3 }),
  thump(98, 49, 0.6, 0.5, 0.53),
] });
registerSfx('lose', { label: '敗北終曲：沉鐘＋海潮吞沒', file: 'lose', gain: 0.95, reverb: 0.3, fixedPitch: true, layers: [
  part(392, BELL, 1.5, 0.4), part(330, BELL, 1.6, 0.38, { at: 0.24 }),
  part(262, BELL, 2.1, 0.42, { at: 0.5 }),
  noiseL('brown', 'lowpass', 280, 520, 1.9, 0.55, { at: 0.2, attack: 0.6 }),
  tone(55, 49, 1.9, 0.5, { at: 0.5, attack: 0.4 }),
] });

// ---------- 四軌混音：master -> compressor -> destination；sfx/music 子匯流排 ----------
// 語音軌走 HTMLAudio/speechSynthesis（file:// 下不經 WebAudio 以免 CORS 靜音），
// 以 voiceTrackVolume() = 主音量 × 語音音量 套用，與其他軌同一套設定。
let masterBus: any = null;
let sfxBus: any = null;
let musicBus: any = null;
let duckGain: any = null;
let reverbSend: any = null; // 輕混響 send bus（null = 降級無混響，靜默）
const DUCK_FACTOR = 0.35; // Phase5 規格：語音時 BGM 降至 35%（約 -9dB，語音清晰優先）
const DUCK_ATTACK_TAU = 0.04; // setTargetAtTime tau 0.04 ≈ 120ms 內降至目標（3 tau）
const DUCK_RELEASE_TAU = 0.13; // tau 0.13 ≈ 400ms 恢復（3 tau），不搶耳
let duckCount = 0;

function ensureAudio(): boolean {
  try {
    if (!audioCtx) {
      const AC = (window as any).AudioContext || (window as any).webkitAudioContext;
      if (!AC) return false;
      audioCtx = new AC();
      const comp = audioCtx.createDynamicsCompressor();
      comp.threshold.value = -18; comp.knee.value = 24; comp.ratio.value = 12;
      comp.attack.value = 0.003; comp.release.value = 0.25;
      masterBus = audioCtx.createGain();
      masterBus.connect(comp).connect(audioCtx.destination);
      sfxBus = audioCtx.createGain(); sfxBus.connect(masterBus);
      duckGain = audioCtx.createGain(); duckGain.gain.value = duckCount > 0 ? DUCK_FACTOR : 1;
      musicBus = audioCtx.createGain();
      musicBus.connect(duckGain).connect(masterBus);
      ensureReverb();
      applyMixerVolumes();
    }
    if (audioCtx.state === 'suspended') void audioCtx.resume();
    return true;
  } catch { return false; }
}
/** 輕混響：程序化 impulse response（立體聲衰減噪聲 ~1.8s）send bus。
 *  layer gain --send--> reverbSend -> convolver -> return -> sfxBus（音效音量
 *  只套用一次）。建立失敗靜默降級：reverbSend 保持 null，乾聲照播。 */
function ensureReverb(): void {
  if (reverbSend || !audioCtx || !sfxBus) return;
  try {
    const dur = 1.8;
    const len = Math.floor(audioCtx.sampleRate * dur);
    const impulse = audioCtx.createBuffer(2, len, audioCtx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const data = impulse.getChannelData(ch);
      for (let i = 0; i < len; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.6);
      }
    }
    const convolver = audioCtx.createConvolver();
    convolver.buffer = impulse;
    const damp = audioCtx.createBiquadFilter(); // 尾音收暗，避免高頻毛邊
    damp.type = 'lowpass'; damp.frequency.value = 4200;
    const ret = audioCtx.createGain();
    ret.gain.value = 0.55;
    reverbSend = audioCtx.createGain();
    reverbSend.connect(convolver).connect(damp).connect(ret).connect(sfxBus);
    if (typeof document !== 'undefined' && document.body) document.body.dataset.reverb = 'on';
  } catch {
    reverbSend = null;
    if (typeof document !== 'undefined' && document.body) document.body.dataset.reverb = 'off';
  }
}
/** 音高微隨機 ±1.5%：tone/partials 層避免機械重複；旋律音以 fixedPitch 排除。 */
const PITCH_JITTER = 0.015;
function pitchJitter(fixed: boolean | undefined): number {
  return fixed ? 1 : 1 + (Math.random() * 2 - 1) * PITCH_JITTER;
}
function applyMixerVolumes(): void {
  syncBgmFileVolume(); // 真實 BGM 音檔（HTMLAudio）同步主/音樂音量，見 audio.ts
  if (!audioCtx || !masterBus) return;
  const t = audioCtx.currentTime;
  const ramp = (node: any, v: number): void => {
    node.gain.cancelScheduledValues(t);
    node.gain.setTargetAtTime(Math.max(0, Math.min(1, v)), t, 0.03);
  };
  ramp(masterBus, (settings.masterVol ?? 80) / 100);
  ramp(sfxBus, settings.sfxVol / 100);
  ramp(musicBus, settings.musicVol / 100 * 0.55); // 預設克制：音樂軌上限再壓一級
}
function voiceTrackVolume(): number {
  return Math.max(0, Math.min(1, ((settings.masterVol ?? 80) / 100) * (settings.voiceVol / 100)));
}
/** Voice ducking（Phase5 規格）：refcount 支援重疊語音；目標 DUCK_FACTOR
 *  0.35，下降 tau 0.04（約 120ms 內到位）、恢復 tau 0.13（約 400ms）。
 *  程序化 BGM 走 duckGain；真實 BGM 音檔以 syncBgmFileVolume 同步同一係數。 */
function duckBgm(on: boolean): void {
  duckCount = Math.max(0, duckCount + (on ? 1 : -1));
  if (typeof document !== 'undefined' && document.body) {
    document.body.dataset.ducking = duckCount > 0 ? 'on' : 'off';
  }
  syncBgmFileVolume();
  if (!audioCtx || !duckGain) return;
  const t = audioCtx.currentTime;
  duckGain.gain.cancelScheduledValues(t);
  duckGain.gain.setTargetAtTime(duckCount > 0 ? DUCK_FACTOR : 1, t,
    duckCount > 0 ? DUCK_ATTACK_TAU : DUCK_RELEASE_TAU);
}

// ---------- 合成播放核心 ----------
const noiseBuffers: Record<string, any> = {};
function noiseBuffer(kind: string): any {
  if (noiseBuffers[kind]) return noiseBuffers[kind];
  const len = audioCtx.sampleRate * 2;
  const buffer = audioCtx.createBuffer(1, len, audioCtx.sampleRate);
  const data = buffer.getChannelData(0);
  let last = 0; let pinkState = [0, 0, 0];
  for (let i = 0; i < len; i++) {
    const white = Math.random() * 2 - 1;
    if (kind === 'brown') { last = (last + 0.02 * white) / 1.02; data[i] = last * 3.5; }
    else if (kind === 'pink') {
      pinkState = [0.997 * pinkState[0] + 0.029 * white, 0.985 * pinkState[1] + 0.032 * white,
        0.95 * pinkState[2] + 0.048 * white];
      data[i] = (pinkState[0] + pinkState[1] + pinkState[2] + white * 0.05) * 1.6;
    } else data[i] = white;
  }
  noiseBuffers[kind] = buffer;
  return buffer;
}
function playLayer(layer: SfxLayer, def: SfxDef, startAt: number): void {
  const defGain = def.gain;
  const at = startAt + (layer.at || 0);
  const peak = Math.max(0.0002, layer.gain * defGain * 0.5);
  const attack = layer.attack ?? 0.008;
  const env = (gainNode: any, dur: number, level: number): void => {
    gainNode.gain.setValueAtTime(0.0001, at);
    gainNode.gain.linearRampToValueAtTime(level, at + Math.min(attack, dur * 0.9));
    gainNode.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  };
  const sendReverb = (gainNode: any): void => {
    if (!def.reverb || !reverbSend) return; // 無混響時靜默降級，乾聲照播
    try {
      const send = audioCtx.createGain();
      send.gain.value = def.reverb;
      gainNode.connect(send).connect(reverbSend);
    } catch { /* reverb is optional */ }
  };
  const chain = (source: any, gainNode: any): void => {
    if (layer.filter) {
      const filter = audioCtx.createBiquadFilter();
      filter.type = layer.filter;
      filter.frequency.setValueAtTime(layer.filterFreq || 1000, at);
      if (layer.filterEnd) {
        filter.frequency.exponentialRampToValueAtTime(Math.max(30, layer.filterEnd), at + layer.dur);
      }
      filter.Q.value = layer.q ?? 0.7;
      source.connect(filter).connect(gainNode).connect(sfxBus);
    } else source.connect(gainNode).connect(sfxBus);
    sendReverb(gainNode);
  };
  if (layer.kind === 'noise') {
    const src = audioCtx.createBufferSource();
    src.buffer = noiseBuffer(layer.noiseKind || 'white');
    src.loop = true;
    src.playbackRate.value = 0.9 + Math.random() * 0.2; // 微變化避免機械重複
    const gain = audioCtx.createGain();
    env(gain, layer.dur, peak);
    chain(src, gain);
    src.start(at, Math.random() * 1.2);
    src.stop(at + layer.dur + 0.05);
  } else if (layer.kind === 'partials') {
    const jitter = pitchJitter(def.fixedPitch || layer.fixedPitch); // 同層共用，保泛音比例
    for (const [ratio, rel, durScale] of layer.partials || [[1, 1, 1]]) {
      const osc = audioCtx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = (layer.freq || 440) * ratio * jitter;
      const gain = audioCtx.createGain();
      env(gain, layer.dur * durScale, peak * rel);
      osc.connect(gain).connect(sfxBus);
      sendReverb(gain);
      osc.start(at);
      osc.stop(at + layer.dur * durScale + 0.05);
    }
  } else {
    const jitter = pitchJitter(def.fixedPitch || layer.fixedPitch);
    const osc = audioCtx.createOscillator();
    osc.type = layer.type || 'sine';
    osc.frequency.setValueAtTime((layer.freq || 440) * jitter, at);
    if (layer.freqEnd && layer.freqEnd !== layer.freq) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, layer.freqEnd * jitter), at + layer.dur);
    }
    const gain = audioCtx.createGain();
    env(gain, layer.dur, peak);
    chain(osc, gain);
    osc.start(at);
    osc.stop(at + layer.dur + 0.05);
  }
}
function playSynth(name: string): boolean {
  const def = SFX_REGISTRY[name];
  if (!def || !ensureAudio()) return false;
  try {
    const now = audioCtx.currentTime + 0.01;
    for (const layer of def.layers) playLayer(layer, def, now);
    return true;
  } catch { return false; }
}

// ---------- 真實音檔自動替換：web/sfx/<name>.mp3 優先，其次 .ogg，缺檔用合成 ----------
// 探測不阻塞、不報錯：首次播放先合成出聲、背景探測，探到檔案後續改播檔案；
// 開啟音效時 probeAllSfx 分批預探，正式對局前多半已就緒。file:// 亦可（HTMLAudio）。
interface SfxFileState { state: 'probing' | 'ready' | 'none'; src: string; el: any }
const sfxFileCache: Record<string, SfxFileState> = {};
function probeSfxFile(name: string): void {
  if (sfxFileCache[name]) return;
  const def = SFX_REGISTRY[name];
  if (!def || typeof Audio === 'undefined') {
    sfxFileCache[name] = { state: 'none', src: '', el: null };
    return;
  }
  const entry: SfxFileState = { state: 'probing', src: '', el: null };
  sfxFileCache[name] = entry;
  const candidates = ['sfx/' + def.file + '.mp3', 'sfx/' + def.file + '.ogg'];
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
function probeAllSfx(): void {
  Object.keys(SFX_REGISTRY).forEach((name, i) => {
    window.setTimeout(() => probeSfxFile(name), i * 40);
  });
}
function playSfxFile(name: string): boolean {
  const entry = sfxFileCache[name];
  const def = SFX_REGISTRY[name];
  if (!entry || entry.state !== 'ready' || !def || typeof Audio === 'undefined') return false;
  try {
    const elx = new Audio(entry.src);
    elx.volume = Math.max(0, Math.min(1,
      ((settings.masterVol ?? 80) / 100) * (settings.sfxVol / 100) * def.gain));
    const played = elx.play();
    if (played && typeof played.catch === 'function') {
      played.catch(() => { entry.state = 'none'; playSynth(name); });
    }
    return true;
  } catch { return false; }
}

// ---------- 對外入口：別名解析（陣營）＋戰鬥音去重（防 sequencer/直呼重複觸發） ----------
type SoundKind = string;
const BATTLE_SFX = new Set(['slide', 'land', 'move', 'blade', 'capture', 'corehit', 'shieldbreak',
  'skill-tribunal', 'skill-seaborn', 'card', 'trapped-sea', 'trapped-light', 'chain', 'tide', 'fulltide',
  'territory', 'promotion', 'summon', 'rescue', 'lantern', 'pressure']);
const lastSfxAt: Record<string, number> = {};
function resolveSfxName(kind: string, side?: string): string {
  if (kind === 'skill') return side === 'seaborn' ? 'skill-seaborn' : 'skill-tribunal';
  if (kind === 'trapped') return side === 'seaborn' ? 'trapped-light' : 'trapped-sea';
  return kind;
}
function playSound(kind: SoundKind, opts: { side?: string; force?: boolean } = {}): void {
  if (!soundOn) return;
  const name = resolveSfxName(kind, opts.side);
  if (!SFX_REGISTRY[name]) return;
  const now = Date.now();
  if (!opts.force && BATTLE_SFX.has(name) && now - (lastSfxAt[name] || 0) < 420) return;
  lastSfxAt[name] = now;
  if (typeof document !== 'undefined' && document.body) document.body.dataset.sfxLast = name;
  if (playSfxFile(name)) return;
  probeSfxFile(name); // 背景探測，下次改播真實音檔
  playSynth(name);
}
