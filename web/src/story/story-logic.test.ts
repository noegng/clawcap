import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  ATTACK_SCENE,
  parseSceneHash,
  RECOVERY_SCENE,
  SCENES,
  stepScene,
  walletStateForScene,
} from './scenes';
import { clampAudioCursor, mountMusic } from './music';
import { buildRepeatAttackWitness } from '../multisig-view';

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');

describe('wallet state across the corrected chronology', () => {
  it('takes 100 twice in scene 3 (500 → 400 → 300) and marks Kofi’s lost coin', () => {
    const start = walletStateForScene(2, 0.5);
    expect(start.coins).toEqual(['gold', 'gold', 'gold', 'gold', 'dup']);
    expect(start.lost).toBe(0);

    const mid = walletStateForScene(2, 2.0);
    expect(mid.coins).toEqual(['gold', 'gold', 'gold', 'gold', null]);
    expect(mid.lost).toBe(0);

    const end = walletStateForScene(2, 4.5);
    expect(end.coins).toEqual(['gold', 'gold', 'gold', null, null]);
    expect(end.lost).toBe(4);
  });

  it('recovers and burns the single pink duplicate in scene 4 (500 → 400)', () => {
    const before = walletStateForScene(RECOVERY_SCENE, 1.0);
    expect(before.coins).toEqual(['gold', 'gold', 'gold', 'gold', 'dup']);
    expect(before.caseBox).toBe('active');

    const after = walletStateForScene(RECOVERY_SCENE, 4.0);
    expect(after.coins).toEqual(['gold', 'gold', 'gold', 'gold', null]);
    expect(after.hudCoins).toEqual(['gold', 'gold', 'gold', 'gold', null]);
    expect(after.caseBox).toBe('none');
  });

  it('shows balance 400 (four gold coins, no pink coin) and an exhausted case in scene 5 (Your turn)', () => {
    const state = walletStateForScene(ATTACK_SCENE, 0);
    expect(state.coins).toEqual(['gold', 'gold', 'gold', 'gold', null]);
    expect(state.hudCoins).toEqual(['gold', 'gold', 'gold', 'gold', null]);
    expect(state.caseBox).toBe('exhausted');
    expect(state.lost).toBe(0);
  });

  it('keeps 400 intact through scenes 6 and 7', () => {
    expect(walletStateForScene(5, 0).coins).toEqual(['gold', 'gold', 'gold', 'gold', null]);
    expect(walletStateForScene(6, 0).hudCoins).toEqual(['gold', 'gold', 'gold', 'gold', null]);
  });
});

describe('direct access and bounded scene navigation', () => {
  it('parses direct #scene-N hashes and clamps out-of-range values', () => {
    expect(parseSceneHash('')).toBe(0);
    expect(parseSceneHash('#scene-1')).toBe(0);
    expect(parseSceneHash('#scene-4')).toBe(3);
    expect(parseSceneHash('#scene-5')).toBe(4);
    expect(parseSceneHash('#scene-7')).toBe(6);
    expect(parseSceneHash('#scene-0')).toBe(0);
    expect(parseSceneHash('#scene-99')).toBe(SCENES.length - 1);
    expect(parseSceneHash('#unknown')).toBe(0);
  });

  it('does not advance past the last scene or step before the first scene', () => {
    expect(stepScene(0, -1)).toBeNull();
    expect(stepScene(0, 1)).toBe(1);
    expect(stepScene(3, 1)).toBe(4);
    expect(stepScene(SCENES.length - 1, 1)).toBeNull();
    expect(stepScene(SCENES.length - 1, -1)).toBe(SCENES.length - 2);
  });
});

describe('keyboard, stamps, replay, audio, and proof consistency guards', () => {
  const storyTs = read('./story.ts');
  const storyCss = read('./story.css');
  const styleCss = read('../style.css');
  const html = read('../../index.html');
  const musicTs = read('./music.ts');

  it('lets Space and Enter toggle <summary> inside <details> and ignores held key repeat', () => {
    expect(storyTs).toMatch(/closest\(['"`][^'"`]*summary[^'"`]*['"`]\)/);
    expect(storyTs).toMatch(/event\.repeat/);
  });

  it('maps live stamps to scenes 2, 3 (recovery), and 5 (issuer lock) and retries transient network errors', () => {
    expect(storyTs).toMatch(/\[RECOVERY_SCENE\]:/);
    expect(storyTs).not.toMatch(/\n\s*4:\s*\(\(\)/);
    expect(storyTs).toMatch(/stamp\.tone !== ['"]warn['"]/);
  });

  it('cancels pending impact audio and async attack callbacks on scene change or pause', () => {
    expect(storyTs).toMatch(/clearTimeout/);
    expect(storyTs).toMatch(/visibilitychange/);
  });

  it('guards localStorage and clamps Web Audio scheduling cursor against catch-up bursts', () => {
    expect(clampAudioCursor(1.0, 5.0)).toBeGreaterThanOrEqual(5.0);
    expect(clampAudioCursor(5.05, 5.0)).toBeCloseTo(5.05, 5);
    expect(musicTs).toMatch(/try\s*\{[\s\S]*localStorage/);
  });

  it('distinguishes live simulation from recorded receipt for Take 100 again without mentioning 101', () => {
    const rows = buildRepeatAttackWitness({
      outcome: 'blocked',
      assetCode: 'BONUSD',
      simSummary: 'Error(Contract, #11) ExceedsCaseCap · ledger 6370000 · 80 ms',
      accept100TxHash: 'b'.repeat(64),
    });
    expect(rows).toHaveLength(2);
    expect(rows[0]!.tone).toBe('good');
    expect(rows[0]!.badge).toMatch(/Live simulation/i);
    expect(rows[0]!.detail).toMatch(/nothing signed/i);
    expect(rows[0]!.detail).not.toMatch(/\b101\b/);
    expect(rows[1]!.badge).toMatch(/Recorded receipt/i);
    expect(rows[1]!.link?.href).toContain('b'.repeat(64));
  });

  it('keeps #next layout slot on the final scene and uses a 2-column attack grid on desktop', () => {
    expect(storyCss).toMatch(/\.attacks\s*\{[^}]*repeat\(2,\s*minmax\(0,\s*1fr\)\)/s);
    expect(storyCss).toMatch(/is-invisible/);
    expect(storyCss).toMatch(/@media\s*\(max-width:\s*720px\)[\s\S]*safe-area-inset/);
  });

  it('aligns Proof panels, puts Take 100 again first, and opens external receipts safely', () => {
    const proofHtml = html.slice(html.indexOf('id="proof-view"'));
    expect(proofHtml).toContain('class="proof-band"');
    expect(proofHtml).toContain('class="comparison-details"');
    expect(proofHtml).toMatch(
      /tx\/45a984563a4c25e6722bb5bdc6149b0955c508ddc7ff0ee5fdfe23813cbbd997"[^>]*target="_blank"[^>]*rel="noopener"/,
    );
    const repeatPos = proofHtml.indexOf('data-attack="repeat"');
    const drainPos = proofHtml.indexOf('data-attack="drain"');
    expect(repeatPos).toBeGreaterThan(-1);
    expect(repeatPos).toBeLessThan(drainPos);
    expect(styleCss).toMatch(/\.sim-input input\s*\{[^}]*color:\s*var\(--ink\)/s);
  });

  it('left-aligns mobile attack buttons, shows visible refusal summary in stamps, and keeps Proof return accessible', () => {
    expect(storyCss).toMatch(/\.story\s+\.attacks\s+button\s*\{[^}]*justify-content:\s*start/s);
    expect(storyCss).toMatch(/\.stamp-summary/);
    expect(storyCss).toMatch(/@media\s*\(max-width:\s*720px\)[\s\S]*\.proof-bar[\s\S]*position:\s*sticky/);
    expect(storyTs).toMatch(/stamp-summary/);
    expect(storyTs).toMatch(/resume\([\s\S]*scrollTo\(0,\s*0\)/);
  });

  it('gives Technical comparison clear link/disclosure affordance and brings the simulator close to the repeat explanation (P0-2)', () => {
    const proofHtml = html.slice(html.indexOf('id="proof-view"'));
    const proofTs = read('../proof.ts');

    // Technical comparison summary has explicit disclosure arrow and underlined label affordance.
    expect(proofHtml).toContain('<span class="summary-label">Technical comparison');
    expect(styleCss).toMatch(/\.comparison-details\s*>\s*summary::before\s*\{[^}]*content:\s*['"]▸['"]/s);
    expect(styleCss).toMatch(/\.comparison-details\s*>\s*summary\s+\.summary-label\s*\{[^}]*text-decoration:\s*underline/s);
    expect(styleCss).toMatch(/\.comparison-details\s*>\s*summary\s*\{[^}]*color:\s*var\(--ink\)/s);

    // Simulator is placed ahead of the facts table, with a non-hash jump button from the top panel.
    const simPos = proofHtml.indexOf('class="sim"');
    const factsPos = proofHtml.indexOf('class="facts"');
    expect(simPos).toBeGreaterThan(-1);
    expect(factsPos).toBeGreaterThan(-1);
    expect(simPos).toBeLessThan(factsPos);
    expect(proofHtml).toContain('id="jump-to-sim"');
    expect(proofHtml).not.toContain('href="#sim"');
    expect(proofTs).toContain("el<HTMLButtonElement>('jump-to-sim')");
  });
});

describe('audio gesture unlock, mute toggle, and blocked AudioContext safety (iOS Safari)', () => {
  function createFakeEnv() {
    const docListeners = new Map<string, Set<EventListener>>();
    const btnListeners = new Map<string, Set<EventListener>>();
    const attrs = new Map<string, string>();
    const timers: ReturnType<typeof setInterval>[] = [];
    const button = {
      hidden: false,
      textContent: '',
      setAttribute: (k: string, v: string) => attrs.set(k, v),
      getAttribute: (k: string) => attrs.get(k) ?? null,
      addEventListener: (type: string, fn: EventListener) => {
        if (!btnListeners.has(type)) btnListeners.set(type, new Set());
        btnListeners.get(type)!.add(fn);
      },
      click: () => {
        for (const fn of btnListeners.get('click') ?? []) fn({} as Event);
      },
    };
    const fakeDocument = {
      hidden: false,
      addEventListener: (type: string, fn: EventListener) => {
        if (!docListeners.has(type)) docListeners.set(type, new Set());
        docListeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: EventListener) => {
        docListeners.get(type)?.delete(fn);
      },
      dispatch: (type: string, target: { closest?: (sel: string) => unknown } | null = null) => {
        for (const fn of [...(docListeners.get(type) ?? [])]) fn({ target } as unknown as Event);
      },
    };
    const fakeWindow = {
      setInterval: (fn: () => void, ms: number) => {
        const id = setInterval(fn, ms);
        timers.push(id);
        return id;
      },
      clearInterval: (id: ReturnType<typeof setInterval>) => clearInterval(id),
    };
    return {
      button,
      fakeDocument,
      fakeWindow,
      cleanup: () => timers.forEach((id) => clearInterval(id)),
    };
  }

  function makeFakeAudioContext(opts: {
    rejectResume?: boolean;
    rejectSuspend?: boolean;
    staySuspendedOnFirstResume?: boolean;
  } = {}) {
    let created = 0;
    let resumeCalls = 0;
    let suspendCalls = 0;
    class FakeAudioContext {
      state: AudioContextState = 'suspended';
      sampleRate = 44100;
      currentTime = 0;
      destination = {};
      constructor() {
        created += 1;
      }
      createGain() {
        const node = {
          gain: {
            value: 0,
            setValueAtTime() {},
            linearRampToValueAtTime() {},
            exponentialRampToValueAtTime() {},
          },
          connect: (next: unknown) => next,
        };
        return node;
      }
      createBiquadFilter() {
        return {
          type: 'lowpass',
          frequency: { value: 0, setValueAtTime() {}, exponentialRampToValueAtTime() {} },
          connect: (next: unknown) => next,
        };
      }
      createBuffer(_ch: number, len: number) {
        const data = new Float32Array(Math.max(1, Math.floor(len)));
        return { getChannelData: () => data };
      }
      createOscillator() {
        return {
          type: 'square',
          frequency: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
          connect: (next: unknown) => next,
          start() {},
          stop() {},
        };
      }
      createBufferSource() {
        return {
          buffer: null,
          loop: false,
          connect: (next: unknown) => next,
          start() {},
          stop() {},
        };
      }
      resume() {
        resumeCalls += 1;
        if (opts.rejectResume) return Promise.reject(new Error('NotAllowedError: AudioContext blocked'));
        if (opts.staySuspendedOnFirstResume && resumeCalls === 1) {
          this.state = 'suspended';
          return Promise.resolve();
        }
        this.state = 'running';
        return Promise.resolve();
      }
      suspend() {
        suspendCalls += 1;
        if (opts.rejectSuspend) return Promise.reject(new Error('InvalidStateError'));
        this.state = 'suspended';
        return Promise.resolve();
      }
    }
    return {
      Ctor: FakeAudioContext,
      stats: () => ({ created, resumeCalls, suspendCalls }),
    };
  }

  it('does not construct AudioContext before a user gesture and toggles mute cleanly', async () => {
    const env = createFakeEnv();
    const fakeAudio = makeFakeAudioContext();
    const prevDoc = globalThis.document;
    const prevWin = globalThis.window;
    const prevAC = globalThis.AudioContext;
    Object.assign(globalThis, {
      document: env.fakeDocument,
      window: env.fakeWindow,
      AudioContext: fakeAudio.Ctor,
    });
    try {
      const music = mountMusic(env.button as unknown as HTMLButtonElement);
      expect(fakeAudio.stats().created).toBe(0);
      expect(env.button.getAttribute('aria-pressed')).toBe('true');
      expect(env.button.textContent).toBe('♪ On');

      // First user gesture unlocks AudioContext
      env.fakeDocument.dispatch('pointerdown', { closest: () => null });
      await Promise.resolve();
      expect(fakeAudio.stats().created).toBe(1);
      expect(fakeAudio.stats().resumeCalls).toBe(1);

      // Mute button suspends audio and updates aria-pressed/label
      env.button.click();
      expect(env.button.getAttribute('aria-pressed')).toBe('false');
      expect(env.button.textContent).toBe('♪ Off');
      expect(fakeAudio.stats().suspendCalls).toBe(1);

      // Unmute resumes audio
      env.button.click();
      expect(env.button.getAttribute('aria-pressed')).toBe('true');
      expect(env.button.textContent).toBe('♪ On');
      expect(fakeAudio.stats().resumeCalls).toBe(2);

      music.setActive(false);
      expect(fakeAudio.stats().suspendCalls).toBe(2);
    } finally {
      env.cleanup();
      Object.assign(globalThis, { document: prevDoc, window: prevWin, AudioContext: prevAC });
    }
  });

  it('catches rejected resume/suspend promises and retries unlock on click/touchend (iOS Safari)', async () => {
    const env = createFakeEnv();
    const rejectedAudio = makeFakeAudioContext({ rejectResume: true, rejectSuspend: true });
    const prevDoc = globalThis.document;
    const prevWin = globalThis.window;
    const prevAC = globalThis.AudioContext;
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    Object.assign(globalThis, {
      document: env.fakeDocument,
      window: env.fakeWindow,
      AudioContext: rejectedAudio.Ctor,
    });
    try {
      const music = mountMusic(env.button as unknown as HTMLButtonElement);
      env.fakeDocument.dispatch('pointerdown', { closest: () => null });
      env.button.click();
      env.button.click();
      music.setActive(false);
      await new Promise((r) => setTimeout(r, 20));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
      env.cleanup();
      Object.assign(globalThis, { document: prevDoc, window: prevWin, AudioContext: prevAC });
    }

    // Also verify iOS Safari pattern: pointerdown leaves context suspended, subsequent click unlocks it.
    const env2 = createFakeEnv();
    const iosAudio = makeFakeAudioContext({ staySuspendedOnFirstResume: true });
    Object.assign(globalThis, {
      document: env2.fakeDocument,
      window: env2.fakeWindow,
      AudioContext: iosAudio.Ctor,
    });
    try {
      mountMusic(env2.button as unknown as HTMLButtonElement);
      env2.fakeDocument.dispatch('pointerdown', { closest: () => null });
      await Promise.resolve();
      expect(iosAudio.stats().resumeCalls).toBe(1);
      // Because pointerdown did not reach running, a subsequent touchend/click retries resume!
      env2.fakeDocument.dispatch('touchend', { closest: () => null });
      await Promise.resolve();
      expect(iosAudio.stats().resumeCalls).toBe(2);
    } finally {
      env2.cleanup();
      Object.assign(globalThis, { document: prevDoc, window: prevWin, AudioContext: prevAC });
    }
  });
});
