/** Every sound is made here from tones and noise, so there are no files to load. */
const KEY = 'servo-sumo-sound';
let on = localStorage.getItem(KEY) !== 'off', ctx: AudioContext | null = null, noise: AudioBuffer | null = null;

export const soundOn = () => on;
export function setSound(v: boolean) { on = v; localStorage.setItem(KEY, v ? 'on' : 'off'); }

/** The audio device, or null while sound is off or the browser is still waiting for a first click. */
function audio(): AudioContext | null {
  if (!on || document.hidden) return null;
  ctx ??= new AudioContext();
  if (ctx.state !== 'running') { void ctx.resume().catch(() => {}); if (!navigator.userActivation?.hasBeenActive) return null; }
  return ctx;
}
/** Starts loud and fades to nothing. */
function fade(c: AudioContext, volume: number, seconds: number, attack = .002): GainNode {
  const g = c.createGain(), t = c.currentTime;
  g.gain.setValueAtTime(.0001, t); g.gain.linearRampToValueAtTime(volume, t + attack); g.gain.exponentialRampToValueAtTime(.0001, t + seconds);
  g.connect(c.destination);
  return g;
}
function tone(type: OscillatorType, from: number, to: number, volume: number, seconds: number) {
  const c = audio(); if (!c) return;
  const o = c.createOscillator(), t = c.currentTime;
  o.type = type; o.frequency.setValueAtTime(from, t); o.frequency.exponentialRampToValueAtTime(to, t + seconds * .6);
  o.connect(fade(c, volume, seconds)); o.start(); o.stop(t + seconds);
}
function hiss(frequency: number, volume: number, seconds: number, attack: number) {
  const c = audio(); if (!c) return;
  if (!noise) { noise = c.createBuffer(1, c.sampleRate, c.sampleRate); const d = noise.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; }
  const s = c.createBufferSource(), f = c.createBiquadFilter();
  s.buffer = noise; s.loop = true; f.type = 'bandpass'; f.frequency.value = frequency; f.Q.value = .7;
  s.connect(f).connect(fade(c, volume, seconds, attack)); s.start(); s.stop(c.currentTime + seconds);
}

/** Wooden clappers, as before a real bout. */
export const clack = () => { tone('triangle', 1900, 1300, .25, .09); tone('square', 950, 800, .05, .05); };
/** A big drum. */
export const drum = (volume = .7) => { tone('sine', 150, 52, volume, .5); hiss(300, volume * .25, .08, .002); };
/** Two robots bumping, from a tap (0) to a crash (1). */
export const bump = (force: number) => { tone('sine', 190 - 70 * force, 60, .12 + .4 * force, .16); hiss(900, .06 + .2 * force, .07, .001); };
/** A part snapping off: a dry crack and a clatter. */
export const crack = () => { hiss(2600, .5, .09, .001); tone('square', 1500, 170, .16, .13); tone('triangle', 640, 410, .18, .3); };
/** A robot giving up for good: a boom, metal grinding to a halt and steam. */
export const wreck = () => { tone('sine', 110, 32, .75, .8); hiss(420, .5, .35, .002); tone('sawtooth', 240, 36, .16, 1); hiss(3400, .12, 1.7, .2); };
export const cheer = (big: boolean) => { hiss(1100, big ? .3 : .14, big ? 3 : 1.6, .25); hiss(650, big ? .25 : .1, big ? 3.4 : 1.8, .35); };
