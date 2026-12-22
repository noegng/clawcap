// Story copy contract: the hook names the accidental 100 and the risk to Kofi's earned pay,
// and no line promises more than the per-case guarantee the contract enforces.
// Run from the repository root with `pnpm test`.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ATTACK_SCENE, RECOVERY_SCENE, SCENES } from './scenes';

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), 'utf8');
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
const html = read('../../index.html');
const between = (start: string, end: string) => text(html.slice(html.indexOf(start), html.indexOf(end, html.indexOf(start))));
const OVERCLAIM = /\bnever\b|can ?not ever|every coin he earned|any case/i;

describe('comic hook', () => {
  it('opens on an accidental overpayment of 100 and the risk to what Kofi earned', () => {
    const hook = between('class="story-brand"', '</p>');
    expect(hook).toMatch(/100/);
    expect(hook).toMatch(/by mistake/i);
    expect(hook).toMatch(/earned/i);
    // A visitor should learn what the product does before the first click.
    expect(hook).toMatch(/ClawCap caps what one case can take back/);
  });

  it('opens Scene 1 with Kofi’s lived night-shift stake and earned wages', () => {
    expect(SCENES[0]!.caption).toMatch(/rain|night|hours/i);
    expect(SCENES[0]!.caption).toMatch(/rent|groceries|bills|wages/i);
    expect(SCENES[0]!.caption).toMatch(/earned/i);
  });

  it('states the duplicate amount and the earned pay at risk in the glitch scene', () => {
    expect(SCENES[1]!.caption).toMatch(/100/);
    expect(SCENES[1]!.caption).toMatch(/earned/i);
  });

  it('explains the repeated approval and keeps the separate 101 experiment in the proof view', () => {
    const receipt = SCENES[2]!.caption.split('\n')[1]!;
    expect(receipt).toContain('Two people approved each withdrawal');
    expect(receipt).toContain('already been taken back');
    expect(SCENES[2]!.caption).not.toMatch(/101|MSIGUSD/);
    expect(read('./story.ts')).not.toContain('buildSceneTwoWitnessFacts');
    const proof = html.slice(html.indexOf('id="proof-view"'));
    expect(proof).toMatch(/2-of-2 multisig/i);
    expect(proof).toContain('MSIGUSD');
    expect(proof).toContain('101 taken');
  });

  it('shows ClawCap’s first authorized 100 recovery before inviting the repeat attempt', () => {
    expect(RECOVERY_SCENE).toBe(3);
    expect(ATTACK_SCENE).toBe(4);
    const recovery = SCENES[RECOVERY_SCENE]!;
    expect(recovery.title).toMatch(/right way/i);
    expect(recovery.caption).toMatch(/100/);
    expect(recovery.caption).toContain('Two people approve.');
    expect(recovery.caption).toContain('its own case with a limit of 100');
    expect(recovery.caption).not.toMatch(/BONUSD|#42|2 of 2|Compliance/);
    expect(recovery.caption).toMatch(/400/);
    expect(recovery.caption).not.toMatch(OVERCLAIM);
    expect(recovery.stampAt).toBeDefined();
  });

  it('marks interactive tries as read-only simulations after the case is exhausted at 400', () => {
    const yourTurn = SCENES[ATTACK_SCENE]!;
    expect(yourTurn.title).toMatch(/your turn/i);
    expect(yourTurn.caption).toMatch(/400/);
    expect(yourTurn.caption).toMatch(/spent|exhausted|already/i);
    expect(yourTurn.caption).not.toMatch(/BONUSD|PAYUSD|#42/);
    expect(yourTurn.caption).toMatch(/read-only|simulation/i);
    expect(yourTurn.caption).toMatch(/nothing is signed/i);
    expect(yourTurn.alt).not.toMatch(/pink coin/i);
    expect(yourTurn.alt).toMatch(/four gold coins/i);
    expect(yourTurn.alt).toMatch(/empty|exhausted|spent/i);
  });

  it('keeps every mention of 101 out of the comic narrative', () => {
    const storyHtml = html.slice(0, html.indexOf('id="proof-view"'));
    expect(storyHtml).not.toMatch(/\b101\b/);
    for (const s of SCENES) {
      expect(`${s.title} ${s.caption} ${s.objective} ${s.alt}`).not.toMatch(/\b101\b/);
    }
  });

  it('ends on Kofi’s earned pay intact and a per-case guarantee, without overclaiming', () => {
    const ending = SCENES[SCENES.length - 1]!.caption;
    expect(ending).toMatch(/400|wages|earned/i);
    expect(ending).toMatch(/intact|home/i);
    expect(ending).toMatch(/this correction case covers one mistaken payout/i);
    expect(ending).toMatch(/per case/i);
    expect(ending).not.toMatch(OVERCLAIM);
    expect(SCENES[RECOVERY_SCENE]!.caption).not.toMatch(OVERCLAIM);
  });

  it('keeps the full 7-scene comic readable within 60 seconds', () => {
    expect(SCENES).toHaveLength(7);
    const totalWords = SCENES.reduce((sum, s) => sum + s.caption.trim().split(/\s+/).length, 0);
    expect(totalWords).toBeLessThanOrEqual(250);
  });
});

describe('proof view & multisig comparison', () => {
  it('scopes the guarantee to the case instead of all earned wages', () => {
    const masthead = between('class="masthead"', '</header>');
    expect(masthead).toMatch(/per case/i);
    expect(masthead).not.toMatch(OVERCLAIM);
  });

  it('includes a dedicated 2-of-2 multisig (MSIGUSD) vs ClawCap (BONUSD) comparison in #proof', () => {
    const proofHtml = html.slice(html.indexOf('id="proof-view"'));
    const plain = text(proofHtml);
    expect(plain).toMatch(/2-of-2 multisig/i);
    expect(plain).toMatch(/MSIGUSD/);
    expect(plain).toMatch(/UNCAPUSD/);
    expect(plain).toMatch(/BONUSD/);
    expect(plain).toMatch(/tx_bad_auth/);
    expect(plain).toMatch(/pre-ledger|before ledger/i);
    expect(plain).toMatch(/simulation/i);
    expect(plain).toMatch(/verify:multisig/);
  });

  it('provides a witness comparison slot in the comic view for MSIGUSD vs BONUSD links', () => {
    const storyHtml = html.slice(0, html.indexOf('id="proof-view"'));
    expect(storyHtml).toContain('id="story-witness"');
  });
});

describe('mobile & baseline-ui guards', () => {
  const storyCss = read('./story.css');
  const storyTs = read('./story.ts');

  it('uses dvh instead of 100vh and constrains .comic width to prevent 375px overflow', () => {
    expect(storyCss).not.toMatch(/\b100vh\b/);
    expect(storyCss).toMatch(/100dvh/);
    expect(storyCss).toMatch(/\.comic\s*\{[^}]*max-width:\s*min\(100%,/s);
    expect(storyTs).toMatch(/paddingLeft/);
  });
});

describe('README hook', () => {
  const readme = read('../../../README.md');
  const opening = readme.split('\n---')[0]!;

  it('opens on the accidental 100 and the risk of taking Kofi’s earned pay', () => {
    expect(opening).toMatch(/100/);
    expect(opening).toMatch(/by mistake/i);
    expect(opening).toMatch(/earned/i);
    expect(opening).toMatch(/per case/i);
  });

  it('documents the plain 2-of-2 multisig comparison and its command', () => {
    expect(readme).toContain('pnpm verify:multisig');
    expect(readme).toContain('deployments/multisig-comparison.json');
  });
});

it('opens with three short beats and keeps the multisig explanation optional', () => {
  for (const scene of SCENES.slice(0, 3)) {
    const lead = scene.caption.split('\n')[0]!;
    expect(lead.split(/\s+/).length).toBeLessThanOrEqual(16);
    expect(lead).not.toMatch(/multisig|MSIGUSD|Stellar|retry/i);
  }
  expect(SCENES[2]!.caption.split('\n')[1]).toMatch(/withdrawal/);
  expect(html).toContain('<details id="scene-receipt" hidden>');
});

it('shows two corrections of 100 and the resulting loss before the technical detail', () => {
  const panel = SCENES[2]!.caption.split('\n')[0]!;
  expect(panel).toMatch(/twice/);
  expect(panel).toContain('200');
  expect(panel).toContain('300');
  expect(panel).not.toContain('101');
});

describe('case vs payment distinction (P1)', () => {
  const storyTs = read('./story.ts');

  it('keeps the simplified issuer sentence in Scene 6 verbatim', () => {
    expect(SCENES[5]!.caption).toBe(
      'Even the company that paid Kofi has to go through ClawCap to take money back. The limit still applies.',
    );
  });

  it('states in plain language that the limit covers this correction case for one mistaken payout, not the whole wallet', () => {
    const ending = SCENES[SCENES.length - 1]!.caption;
    expect(ending).toMatch(/this correction case/i);
    expect(ending).toMatch(/mistaken payout|mistaken payment/i);
    expect(ending).toMatch(/whole wallet/i);
    expect(ending).not.toMatch(/contract prevents two cases|blocks opening two cases/i);
  });

  it('points to Proof and README for app-side payment-reference checks and states accurately that the rolling 200 limit caps newly opened cases', () => {
    expect(storyTs).not.toMatch(/lose at most 200|at most 200 a day|200 a day/i);
    expect(html.slice(0, html.indexOf('id="proof-view"'))).not.toContain('New cases for Kofi');
    expect(between('class="limits"', '</section>')).toContain(
      'New cases for Kofi share a limit of 200 over roughly a day. Our example client checks for duplicate reports: ',
    );
    expect(html).toMatch(/examples\/payment-reference/);
    expect(html).toMatch(/#proof/);

    const masthead = between('class="masthead"', '</header>');
    expect(masthead).not.toMatch(/lose at most 200|at most 200 a day|200 a day/i);
    // The opening screen stays free of ledger jargon; the exact window rule lives in the limits section.
    expect(masthead).not.toMatch(/master_weight|ledgers|rolling/i);

    const limits = between('class="limits"', '</section>');
    expect(limits).toMatch(/open new cases up to 200 in total caps/i);
    expect(limits).toMatch(/executable until expiry/i);
    expect(limits).toMatch(/17,280 ledgers/);
  });

  it('avoids ambiguous "paid 100 twice" phrasing in index.html meta description and masthead (P0-3)', () => {
    expect(html).toContain('A payroll bug sent Kofi the same payment of 100 twice.');
    expect(text(between('class="masthead"', '</h1>'))).toContain('A payroll bug sent the same payment of 100 twice.');
  });
});

describe('scope of the prototype', () => {
  const limits = between('class="limits"', '</section>');

  it('says that setup ends minting and freezing instead of advising on them', () => {
    expect(limits).toMatch(/cannot issue more tokens, freeze an account, cancel a case/i);
    expect(html).not.toMatch(/give minting its own/i);
    expect(read('../../../README.md')).toMatch(/no mint, freeze/i);
  });

  it('says that a second case under an unrelated ID can take more', () => {
    expect(limits).toMatch(/a second case can take more/i);
    expect(limits).toMatch(/cannot detect a case opened under an unrelated ID/i);
  });
});
