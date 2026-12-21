// Story copy contract: the hook names the accidental 100 and the risk to Kofi's earned pay,
// and no line promises more than the per-case guarantee the contract enforces.
// Run from the repository root with `pnpm test`.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SCENES } from './scenes';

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
  });

  it('states the duplicate amount and the earned pay at risk in the glitch scene', () => {
    expect(SCENES[1]!.caption).toMatch(/100/);
    expect(SCENES[1]!.caption).toMatch(/earned/i);
  });

  it('ends on a per-case guarantee, without promising Kofi is safe from every future case', () => {
    const ending = SCENES[SCENES.length - 1]!.caption;
    expect(ending).toMatch(/this case/i);
    expect(ending).not.toMatch(OVERCLAIM);
    expect(SCENES[4]!.caption).not.toMatch(OVERCLAIM);
  });
});

describe('proof masthead', () => {
  it('scopes the guarantee to the case instead of all earned wages', () => {
    const masthead = between('class="masthead"', '</header>');
    expect(masthead).toMatch(/per case/i);
    expect(masthead).not.toMatch(OVERCLAIM);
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
