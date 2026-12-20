// A quiet chiptune loop synthesised with Web Audio: no audio files, nothing to license.
// Browsers only allow sound after a user gesture, so playback starts on the first click or key press.

const STORAGE_KEY = 'clawcap-music';
const VOLUME = 0.1;
const STEP = 60 / 88 / 4; // one sixteenth note at 88 BPM
const LOOKAHEAD_S = 0.15;

// Am, F, C, G: one bar each, as MIDI notes.
const BARS = [
  { bass: 45, chord: [57, 60, 64] },
  { bass: 41, chord: [57, 60, 65] },
  { bass: 48, chord: [55, 60, 64] },
  { bass: 43, chord: [55, 59, 62] },
];
const ARP = [0, 1, 2, 3, 2, 1, 2, 1];

const freq = (midi: number): number => 440 * 2 ** ((midi - 69) / 12);

export interface Music {
  /** The comic plays music; the proof view stays silent. */
  setActive(active: boolean): void;
}

export function mountMusic(button: HTMLButtonElement): Music {
  let muted = localStorage.getItem(STORAGE_KEY) === 'off';
  let active = true;
  let audio: { ctx: AudioContext; out: AudioNode; noise: AudioBuffer } | null = null;
  let step = 0;
  let nextAt = 0;

  /** Starts the loop; a browser without working Web Audio just loses the button. */
  function start(): void {
    if (audio) return;
    try {
      build();
    } catch {
      button.hidden = true;
    }
  }

  function build(): void {
    const ctx = new AudioContext();
    const out = ctx.createGain();
    out.gain.value = VOLUME;
    const soften = ctx.createBiquadFilter();
    soften.type = 'lowpass';
    soften.frequency.value = 2200;
    out.connect(soften).connect(ctx.destination);
    const noise = ctx.createBuffer(1, ctx.sampleRate / 10, ctx.sampleRate);
    const samples = noise.getChannelData(0);
    for (let i = 0; i < samples.length; i += 1) samples[i] = Math.random() * 2 - 1;
    audio = { ctx, out, noise };
    nextAt = ctx.currentTime + 0.05;
    window.setInterval(schedule, 25);
  }

  function note(type: OscillatorType, midi: number, at: number, length: number, level: number, attack = 0.005): void {
    const { ctx, out } = audio!;
    const osc = ctx.createOscillator();
    const env = ctx.createGain();
    osc.type = type;
    osc.frequency.value = freq(midi);
    env.gain.setValueAtTime(0, at);
    env.gain.linearRampToValueAtTime(level, at + attack);
    env.gain.exponentialRampToValueAtTime(0.0001, at + length);
    osc.connect(env).connect(out);
    osc.start(at);
    osc.stop(at + length + 0.05);
  }

  function hat(at: number): void {
    const { ctx, out, noise } = audio!;
    const src = ctx.createBufferSource();
    src.buffer = noise;
    const band = ctx.createBiquadFilter();
    band.type = 'highpass';
    band.frequency.value = 7000;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.12, at);
    env.gain.exponentialRampToValueAtTime(0.0001, at + 0.05);
    src.connect(band).connect(env).connect(out);
    src.start(at);
    src.stop(at + 0.06);
  }

  function play(at: number): void {
    const bar = BARS[Math.floor(step / 16) % BARS.length]!;
    const i = step % 16;
    if (i === 0) for (const n of bar.chord) note('sawtooth', n - 12, at, STEP * 16, 0.05, 0.5);
    if (i % 4 === 0) note('triangle', bar.bass, at, STEP * 3, 0.45);
    const tones = [...bar.chord, bar.chord[0]! + 12];
    note('square', tones[ARP[i % ARP.length]!]!, at, STEP * 0.9, 0.07);
    if (i % 4 === 2) hat(at);
  }

  function schedule(): void {
    if (!audio || audio.ctx.state !== 'running') return;
    while (nextAt < audio.ctx.currentTime + LOOKAHEAD_S) {
      play(nextAt);
      nextAt += STEP;
      step = (step + 1) % (16 * BARS.length);
    }
  }

  function sync(): void {
    button.setAttribute('aria-pressed', String(!muted));
    button.textContent = muted ? '♪ Sound off' : '♪ Sound on';
    if (!audio) return;
    const audible = !muted && active && !document.hidden;
    void (audible ? audio.ctx.resume() : audio.ctx.suspend());
  }

  function unlock(): void {
    if (muted) return;
    start();
    sync();
  }

  button.addEventListener('click', () => {
    muted = !muted;
    localStorage.setItem(STORAGE_KEY, muted ? 'off' : 'on');
    sync();
    if (!muted) start();
    sync();
  });
  document.addEventListener('pointerdown', unlock, { once: true });
  document.addEventListener('keydown', unlock, { once: true });
  document.addEventListener('visibilitychange', sync);
  sync();

  return {
    setActive(next: boolean): void {
      active = next;
      sync();
    },
  };
}
