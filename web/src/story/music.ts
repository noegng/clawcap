// A quiet chiptune loop synthesised with Web Audio: no audio files, nothing to license.
// Browsers only allow sound after a user gesture, so playback starts on the first click or key press.

const STORAGE_KEY = 'clawcap-music';
const VOLUME = 0.1;
const STEP = 60 / 88 / 4; // one sixteenth note at 88 BPM
const LOOKAHEAD_S = 0.15;
const UNLOCK_EVENTS = ['pointerdown', 'touchend', 'click', 'keydown'] as const;

// Am, F, C, G: one bar each, as MIDI notes.
const BARS = [
  { bass: 45, chord: [57, 60, 64] },
  { bass: 41, chord: [57, 60, 65] },
  { bass: 48, chord: [55, 60, 64] },
  { bass: 43, chord: [55, 59, 62] },
];
const ARP = [0, 1, 2, 3, 2, 1, 2, 1];

const freq = (midi: number): number => 440 * 2 ** ((midi - 69) / 12);

/** Prevents a burst of stacked notes when AudioContext resumes after being suspended or throttled. */
export function clampAudioCursor(nextAt: number, currentTime: number): number {
  return nextAt < currentTime ? currentTime + 0.02 : nextAt;
}

function readStoredMute(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'off';
  } catch {
    return false;
  }
}

function writeStoredMute(muted: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, muted ? 'off' : 'on');
  } catch {
    // Private browsing or blocked storage: keep session state only.
  }
}

/** Short sound effects the comic plays on story beats. */
export type Cue = 'page' | 'coin' | 'glitch' | 'whoosh' | 'grab' | 'blocked' | 'nosignal' | 'key' | 'burn' | 'shred' | 'win';

export interface Music {
  /** The comic plays music; the proof view stays silent. */
  setActive(active: boolean): void;
  /** Plays a sound effect now, if sound is on. */
  cue(cue: Cue): void;
}

export function mountMusic(button: HTMLButtonElement): Music {
  let muted = readStoredMute();
  let active = true;
  let audio: { ctx: AudioContext; out: AudioNode; noise: AudioBuffer } | null = null;
  let step = 0;
  let nextAt = 0;

  function detachUnlock(): void {
    for (const type of UNLOCK_EVENTS) document.removeEventListener(type, unlock);
  }

  /** Starts the loop; a browser without working Web Audio just loses the button. */
  function start(): void {
    if (audio) return;
    try {
      build();
      if (audio && (audio as { ctx: AudioContext }).ctx.state === 'running') detachUnlock();
    } catch {
      detachUnlock();
      button.hidden = true;
    }
  }

  function build(): void {
    const AudioCtor =
      globalThis.AudioContext ??
      (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtor) throw new Error('AudioContext unavailable');
    const ctx = new AudioCtor();
    const out = ctx.createGain();
    out.gain.value = VOLUME;
    const soften = ctx.createBiquadFilter();
    soften.type = 'lowpass';
    soften.frequency.value = 2200;
    out.connect(soften).connect(ctx.destination);
    const noise = ctx.createBuffer(1, Math.max(1, Math.floor(ctx.sampleRate / 10)), ctx.sampleRate);
    const samples = noise.getChannelData(0);
    for (let i = 0; i < samples.length; i += 1) samples[i] = Math.random() * 2 - 1;
    audio = { ctx, out, noise };
    nextAt = ctx.currentTime + 0.05;
    window.setInterval(schedule, 25);
  }

  /** One oscillator with a percussive envelope; `slideTo` bends the pitch over the note. */
  function note(type: OscillatorType, hz: number, at: number, length: number, level: number, attack = 0.005, slideTo?: number): void {
    const { ctx, out } = audio!;
    const osc = ctx.createOscillator();
    const env = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(hz, at);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, at + length);
    env.gain.setValueAtTime(0, at);
    env.gain.linearRampToValueAtTime(level, at + attack);
    env.gain.exponentialRampToValueAtTime(0.0001, at + length);
    osc.connect(env).connect(out);
    osc.start(at);
    osc.stop(at + length + 0.05);
  }

  /** Filtered noise; the filter sweeps from `from` to `to` Hz. */
  function noise(at: number, length: number, type: BiquadFilterType, from: number, to: number, level: number): void {
    const { ctx, out, noise: buffer } = audio!;
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.setValueAtTime(from, at);
    filter.frequency.exponentialRampToValueAtTime(to, at + length);
    const env = ctx.createGain();
    env.gain.setValueAtTime(level, at);
    env.gain.exponentialRampToValueAtTime(0.0001, at + length);
    src.connect(filter).connect(env).connect(out);
    src.start(at);
    src.stop(at + length + 0.02);
  }

  const SFX: Record<Cue, (at: number) => void> = {
    page: (at) => note('square', 990, at, 0.06, 0.12),
    coin: (at) => {
      note('square', freq(83), at, 0.07, 0.18);
      note('square', freq(88), at + 0.07, 0.2, 0.18);
    },
    glitch: (at) => {
      [74, 62, 77, 58].forEach((m, k) => note('square', freq(m), at + k * 0.045, 0.04, 0.14));
      noise(at, 0.2, 'bandpass', 3000, 900, 0.25);
    },
    whoosh: (at) => noise(at, 0.35, 'bandpass', 600, 2400, 0.3),
    grab: (at) => {
      note('square', 320, at, 0.22, 0.22, 0.005, 90);
      noise(at, 0.08, 'lowpass', 1200, 200, 0.4);
    },
    blocked: (at) => {
      noise(at, 0.12, 'highpass', 5000, 2000, 0.3);
      note('square', 220, at, 0.12, 0.2);
      note('square', 156, at + 0.13, 0.22, 0.2);
    },
    nosignal: (at) => note('triangle', 520, at, 0.4, 0.2, 0.01, 300),
    key: (at) => {
      noise(at, 0.03, 'highpass', 6000, 4000, 0.35);
      note('triangle', 1400, at + 0.03, 0.05, 0.15);
    },
    burn: (at) => noise(at, 0.7, 'lowpass', 4000, 250, 0.3),
    shred: (at) => {
      note('sawtooth', 70, at, 0.9, 0.12, 0.05);
      noise(at, 0.9, 'bandpass', 900, 500, 0.22);
    },
    win: (at) => [72, 76, 79, 84].forEach((m, k) => note('square', freq(m), at + k * 0.08, 0.12, 0.13)),
  };

  function hat(at: number): void {
    noise(at, 0.05, 'highpass', 7000, 7000, 0.12);
  }

  function play(at: number): void {
    const bar = BARS[Math.floor(step / 16) % BARS.length]!;
    const i = step % 16;
    if (i === 0) for (const n of bar.chord) note('sawtooth', freq(n - 12), at, STEP * 16, 0.05, 0.5);
    if (i % 4 === 0) note('triangle', freq(bar.bass), at, STEP * 3, 0.45);
    const tones = [...bar.chord, bar.chord[0]! + 12];
    note('square', freq(tones[ARP[i % ARP.length]!]!), at, STEP * 0.9, 0.07);
    if (i % 4 === 2) hat(at);
  }

  function schedule(): void {
    if (!audio || audio.ctx.state !== 'running') return;
    nextAt = clampAudioCursor(nextAt, audio.ctx.currentTime);
    while (nextAt < audio.ctx.currentTime + LOOKAHEAD_S) {
      play(nextAt);
      nextAt += STEP;
      step = (step + 1) % (16 * BARS.length);
    }
  }

  function sync(): void {
    button.setAttribute('aria-pressed', String(!muted));
    button.textContent = muted ? '♪ Off' : '♪ On';
    if (!audio) return;
    const audible = !muted && active && !document.hidden;
    if (audible) nextAt = clampAudioCursor(nextAt, audio.ctx.currentTime);
    try {
      const pending = audible ? audio.ctx.resume() : audio.ctx.suspend();
      void Promise.resolve(pending)
        .then(() => {
          if (audio?.ctx.state === 'running') detachUnlock();
        })
        .catch(() => {
          // Blocked AudioContext (e.g. iOS Safari before a trusted gesture): stay silent without console errors.
        });
    } catch {
      // Restricted browser context threw synchronously: ignore silently.
    }
  }

  function unlock(event: Event): void {
    if (muted || !active) return;
    if ((event.target as HTMLElement | null)?.closest?.('#sound')) return;
    start();
    sync();
  }

  button.addEventListener('click', () => {
    muted = !muted;
    writeStoredMute(muted);
    if (!muted) start();
    sync();
  });
  for (const type of UNLOCK_EVENTS) document.addEventListener(type, unlock);
  document.addEventListener('visibilitychange', sync);
  sync();

  return {
    setActive(next: boolean): void {
      active = next;
      sync();
    },
    cue(cue: Cue): void {
      if (muted || !active || !audio || audio.ctx.state !== 'running') return;
      try {
        SFX[cue](audio.ctx.currentTime + 0.01);
      } catch {
        // Ignore transient scheduling errors on restricted audio contexts.
      }
    },
  };
}
