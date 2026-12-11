/**
 * Retro 8-bit sound effects, synthesized live with Web Audio (no audio files).
 * Pulse and triangle waves like an old console's sound chip; every tune here
 * is original. Players can mute from the speaker button; the choice is
 * remembered on that device.
 */

export type Sfx =
  | 'click'
  | 'select'
  | 'start'
  | 'coin'
  | 'wrong'
  | 'tick'
  | 'tickLast'
  | 'go'
  | 'next'
  | 'move'
  | 'capture'
  | 'check'
  | 'buzz'
  | 'ring'
  | 'news'
  | 'win'
  | 'lose'
  | 'end'
  // Land Grab
  | 'turn'
  | 'stepOut'
  | 'claim'
  | 'claimBig'
  | 'ko'
  | 'die'
  | 'respawn'
  | 'hurt'
  | 'lead'
  | 'pop'
  // Land Grab crazy mode
  | 'bombDrop'
  | 'boom'
  | 'gift'
  | 'ghost';

const STORE_KEY = 'sfx-muted';

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
let pulse: PeriodicWave | null = null;
let noise: AudioBuffer | null = null;
let muted = readMuted();
const listeners = new Set<(muted: boolean) => void>();

function readMuted(): boolean {
  try {
    return localStorage.getItem(STORE_KEY) === '1';
  } catch {
    return false;
  }
}

export function isMuted() {
  return muted;
}

export function setMuted(next: boolean) {
  muted = next;
  try {
    localStorage.setItem(STORE_KEY, next ? '1' : '0');
  } catch {
    /* private mode: just not remembered */
  }
  if (master && ctx) master.gain.setTargetAtTime(next ? 0 : 0.18, ctx.currentTime, 0.02);
  for (const l of listeners) l(next);
}

export function onMuteChange(fn: (muted: boolean) => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Browsers only allow audio after a tap or key press, so the engine starts on the first one. */
function unlock() {
  if (!ctx) {
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    ctx = new AC();
    master = ctx.createGain();
    master.gain.value = muted ? 0 : 0.18;
    master.connect(ctx.destination);
    // 25% duty pulse: the classic bright, nasal chip-tune lead.
    const n = 32;
    const real = new Float32Array(n);
    const imag = new Float32Array(n);
    for (let k = 1; k < n; k++) imag[k] = (2 / (k * Math.PI)) * Math.sin(k * Math.PI * 0.25);
    pulse = ctx.createPeriodicWave(real, imag);
    noise = ctx.createBuffer(1, ctx.sampleRate * 0.5, ctx.sampleRate);
    const data = noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }
  if (ctx.state === 'suspended') void ctx.resume();
}

for (const ev of ['pointerdown', 'keydown', 'touchstart'] as const) window.addEventListener(ev, unlock, { capture: true, passive: true });

// ── Note helpers ───────────────────────────────────────────────────────────

const NOTE: Record<string, number> = { C: -9, 'C#': -8, D: -7, 'D#': -6, E: -5, F: -4, 'F#': -3, G: -2, 'G#': -1, A: 0, 'A#': 1, B: 2 };
/** 'E5' → Hz. */
function hz(name: string): number {
  const m = /^([A-G]#?)(\d)$/.exec(name)!;
  return 440 * 2 ** ((NOTE[m[1]!]! + (Number(m[2]) - 4) * 12) / 12);
}

type Wave = 'pulse' | 'square' | 'triangle';

function tone(freq: number, start: number, dur: number, opts: { wave?: Wave; vol?: number; slideTo?: number; decay?: boolean } = {}) {
  if (!ctx || !master) return;
  const osc = ctx.createOscillator();
  if ((opts.wave ?? 'pulse') === 'pulse' && pulse) osc.setPeriodicWave(pulse);
  else osc.type = opts.wave === 'triangle' ? 'triangle' : 'square';
  osc.frequency.setValueAtTime(freq, start);
  if (opts.slideTo) osc.frequency.exponentialRampToValueAtTime(opts.slideTo, start + dur);
  const g = ctx.createGain();
  const vol = opts.vol ?? 0.5;
  g.gain.setValueAtTime(0.0001, start);
  g.gain.exponentialRampToValueAtTime(vol, start + 0.005);
  if (opts.decay) g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
  else {
    g.gain.setValueAtTime(vol, start + Math.max(0.006, dur - 0.02));
    g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
  }
  osc.connect(g).connect(master);
  osc.start(start);
  osc.stop(start + dur + 0.02);
}

function hiss(start: number, dur: number, vol = 0.4, cutoff = 3000) {
  if (!ctx || !master || !noise) return;
  const src = ctx.createBufferSource();
  src.buffer = noise;
  const f = ctx.createBiquadFilter();
  f.type = 'lowpass';
  f.frequency.value = cutoff;
  const g = ctx.createGain();
  g.gain.setValueAtTime(vol, start);
  g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
  src.connect(f).connect(g).connect(master);
  src.start(start);
  src.stop(start + dur + 0.02);
}

/** A run of notes: [note or null for a rest, length in steps]. */
function melody(notes: [string | null, number][], step: number, at: number, opts: { wave?: Wave; vol?: number } = {}) {
  let t = at;
  for (const [n, len] of notes) {
    if (n) tone(hz(n), t, step * len * 0.92, opts);
    t += step * len;
  }
  return t;
}

// ── The sounds ─────────────────────────────────────────────────────────────

const lastPlayed = new Map<Sfx, number>();

export function play(name: Sfx) {
  if (muted || !ctx || ctx.state !== 'running') return;
  const t = ctx.currentTime + 0.01;
  // The same sound twice within a blink (e.g. two renders) plays once.
  if (t - (lastPlayed.get(name) ?? -1) < 0.06) return;
  lastPlayed.set(name, t);
  switch (name) {
    case 'click':
      tone(1320, t, 0.035, { vol: 0.18, decay: true });
      break;
    case 'select': // power-up style rising arpeggio
      melody([['C5', 1], ['G5', 1], ['C6', 1], ['E5', 1], ['A5', 1], ['D6', 1], ['G5', 1], ['C6', 1], ['E6', 2]], 0.04, t, { vol: 0.35 });
      break;
    case 'start': // short "here we go" fanfare
      melody([['G4', 1], ['C5', 1], ['E5', 1], ['G5', 2], ['E5', 1], ['G5', 4]], 0.075, t, { vol: 0.4 });
      melody([['C3', 3], ['G3', 3], ['C4', 4]], 0.075, t, { wave: 'triangle', vol: 0.6 });
      break;
    case 'coin':
      tone(hz('A5'), t, 0.07, { vol: 0.4 });
      tone(hz('E6'), t + 0.07, 0.32, { vol: 0.4, decay: true });
      break;
    case 'wrong': // bonk
      tone(220, t, 0.09, { wave: 'square', vol: 0.35, slideTo: 140 });
      tone(160, t + 0.1, 0.18, { wave: 'square', vol: 0.35, slideTo: 90, decay: true });
      break;
    case 'tick':
      tone(hz('A5'), t, 0.04, { vol: 0.22, decay: true });
      break;
    case 'tickLast':
      tone(hz('E6'), t, 0.06, { vol: 0.3, decay: true });
      break;
    case 'go': // jump
      tone(260, t, 0.16, { wave: 'square', vol: 0.35, slideTo: 1050 });
      break;
    case 'next':
      melody([['E5', 1], ['G5', 1], ['B5', 2]], 0.05, t, { vol: 0.3 });
      break;
    case 'move':
      tone(150, t, 0.06, { wave: 'triangle', vol: 0.8, slideTo: 90, decay: true });
      hiss(t, 0.03, 0.15, 1500);
      break;
    case 'capture': // stomp
      tone(380, t, 0.12, { wave: 'square', vol: 0.3, slideTo: 90, decay: true });
      hiss(t, 0.09, 0.35, 2200);
      break;
    case 'check':
      tone(hz('B5'), t, 0.06, { vol: 0.35 });
      tone(hz('B5'), t + 0.09, 0.06, { vol: 0.35 });
      break;
    case 'buzz': // "can't do that" buzzer: two detuned square waves
      tone(98, t, 0.3, { wave: 'square', vol: 0.32 });
      tone(104, t, 0.3, { wave: 'square', vol: 0.28, decay: true });
      break;
    case 'ring': // alarm-clock bell: a fast trill, twice
      for (let i = 0; i < 16; i++) tone(hz(i % 2 ? 'C7' : 'A6'), t + i * 0.045 + (i >= 8 ? 0.12 : 0), 0.04, { vol: 0.26 });
      break;
    case 'news':
      tone(hz('C6'), t, 0.05, { vol: 0.25 });
      tone(hz('G6'), t + 0.06, 0.12, { vol: 0.25, decay: true });
      break;
    case 'win': {
      const e = melody(
        [['C5', 1], ['E5', 1], ['G5', 1], ['C6', 2], [null, 1], ['G5', 1], ['C6', 1], ['D6', 1], ['E6', 1], ['D6', 1], ['E6', 1], ['G6', 6]],
        0.085,
        t,
        { vol: 0.4 },
      );
      melody([['C3', 3], ['G3', 3], ['C4', 2], ['G3', 2], ['E3', 2], ['C3', 6]], 0.085, t, { wave: 'triangle', vol: 0.6 });
      hiss(e - 0.085 * 6, 0.3, 0.15, 6000);
      break;
    }
    case 'end': // neutral "level clear" for when nobody in particular won
      melody([['G4', 1], ['C5', 1], ['E5', 1], ['G5', 1], ['E5', 1], ['C6', 4]], 0.09, t, { vol: 0.38 });
      melody([['C3', 4], ['G3', 2], ['C4', 4]], 0.09, t, { wave: 'triangle', vol: 0.6 });
      break;
    case 'lose':
      melody([['G4', 2], ['F#4', 2], ['F4', 2], ['E4', 6]], 0.12, t, { vol: 0.35 });
      melody([['C3', 6], ['B2', 6]], 0.12, t, { wave: 'triangle', vol: 0.6 });
      break;
    // ── Land Grab ──
    case 'turn': // tiny tick so steering feels responsive
      tone(hz('E5'), t, 0.025, { wave: 'triangle', vol: 0.5, decay: true });
      break;
    case 'stepOut': // leaving safe ground: a small warning slide
      tone(hz('A4'), t, 0.09, { vol: 0.18, slideTo: hz('D5') });
      break;
    case 'claim': // closed a loop: coin-like pickup
      tone(hz('C6'), t, 0.06, { vol: 0.35 });
      tone(hz('G6'), t + 0.06, 0.22, { vol: 0.35, decay: true });
      break;
    case 'claimBig': // a big area: rising run
      melody([['C5', 1], ['E5', 1], ['G5', 1], ['C6', 1], ['E6', 1], ['G6', 3]], 0.045, t, { vol: 0.35 });
      melody([['C4', 3], ['G4', 3]], 0.045, t, { wave: 'triangle', vol: 0.5 });
      break;
    case 'ko': // you knocked someone out: stomp, then a reward chime
      tone(420, t, 0.1, { wave: 'square', vol: 0.3, slideTo: 100, decay: true });
      hiss(t, 0.08, 0.35, 2500);
      melody([['G5', 1], ['C6', 1], ['E6', 1], ['G6', 2]], 0.05, t + 0.1, { vol: 0.33 });
      break;
    case 'die': // you're out: a falling "lost a life" tune
      tone(hz('B5'), t, 0.08, { vol: 0.35 });
      tone(hz('F5'), t + 0.09, 0.08, { vol: 0.35 });
      tone(700, t + 0.2, 0.55, { wave: 'square', vol: 0.3, slideTo: 90, decay: true });
      hiss(t + 0.2, 0.25, 0.25, 1500);
      break;
    case 'respawn': // warp back in
      tone(200, t, 0.3, { vol: 0.25, slideTo: 1200 });
      tone(hz('C6'), t + 0.3, 0.12, { vol: 0.3, decay: true });
      break;
    case 'hurt': // someone took some of your land
      tone(hz('D#4'), t, 0.07, { wave: 'square', vol: 0.22 });
      tone(hz('A3'), t + 0.07, 0.12, { wave: 'square', vol: 0.22, decay: true });
      break;
    case 'lead': // you just took first place
      melody([['E5', 1], ['G5', 1], ['E6', 1], ['C6', 1], ['D6', 1], ['G6', 3]], 0.06, t, { vol: 0.35 });
      break;
    case 'pop': // somebody else got knocked out somewhere
      hiss(t, 0.06, 0.12, 1800);
      tone(300, t, 0.06, { wave: 'triangle', vol: 0.3, slideTo: 120, decay: true });
      break;
    case 'bombDrop': // bombs incoming: a falling whistle
      tone(1500, t, 0.7, { wave: 'triangle', vol: 0.3, slideTo: 500 });
      break;
    case 'boom': // a bomb went off: low thump and a long rumble
      tone(160, t, 0.4, { wave: 'square', vol: 0.35, slideTo: 40, decay: true });
      hiss(t, 0.6, 0.45, 900);
      break;
    case 'gift': // opened a gift box: sparkly arpeggio
      melody([['G5', 1], ['B5', 1], ['D6', 1], ['G6', 1], ['B6', 3]], 0.04, t, { vol: 0.33 });
      melody([['G4', 2], ['D5', 3]], 0.05, t, { wave: 'triangle', vol: 0.45 });
      break;
    case 'ghost': // turned into a ghost: wobbly "ooo"
      tone(hz('E5'), t, 0.25, { wave: 'triangle', vol: 0.4, slideTo: hz('A5') });
      tone(hz('A5'), t + 0.25, 0.35, { wave: 'triangle', vol: 0.35, slideTo: hz('D5'), decay: true });
      break;
  }
}

// ── Shared triggers for game screens ───────────────────────────────────────

const ACTIVE_IDLE = new Set(['lobby', 'finished', undefined, null]);

/**
 * Plays the standard sound for a phase change: a fanfare when a game starts,
 * a jingle on each new round/phase, and the ending tune when it finishes.
 * `won` picks the ending: true = you won, false = you lost, undefined = neutral.
 * Nothing plays on the first state after joining (prev undefined).
 */
export function phaseSound(prev: string | undefined, next: string, won?: boolean) {
  if (prev === undefined || prev === next) return;
  if (next === 'finished') play(won === true ? 'win' : won === false ? 'lose' : 'end');
  else if (next === 'lobby') return;
  else if (ACTIVE_IDLE.has(prev)) play('start');
  else play('next');
}

const lastTick = new WeakMap<HTMLElement, number>();

/** Countdown beeps for the last few seconds of a timer, once per second per timer element. */
export function countdownTick(timer: HTMLElement, seconds: number | null, from: number) {
  if (seconds === null || seconds > from || seconds <= 0) {
    lastTick.delete(timer);
    return;
  }
  if (lastTick.get(timer) === seconds) return;
  const first = !lastTick.has(timer);
  lastTick.set(timer, seconds);
  // Joining with 2s left shouldn't beep straight away; ticks start on a change.
  if (first && seconds < from) return;
  play(seconds <= 3 ? 'tickLast' : 'tick');
}

/** True when the player is (tied) first in a final ranking with points, so they get the winner's tune. */
export function iWon(ranking: { id: string; score: number }[], me: string): true | undefined {
  const top = Math.max(...ranking.map((p) => p.score));
  return top > 0 && ranking.some((p) => p.id === me && p.score === top) ? true : undefined;
}
