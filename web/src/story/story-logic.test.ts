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
import { clampAudioCursor } from './music';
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
});
