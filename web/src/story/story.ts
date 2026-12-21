import repeat from '../../../deployments/repeated-correction.json';
// The comic's controller: navigation, the live proof stamps, and the three attacks of "Your turn".
// Every stamp comes from testnet: a live read (Horizon or Soroban RPC simulation) or a recorded tx hash.
import { checkIssuerLocked, EXCEEDS_CASE_CAP_ERROR_CODE } from '../../../scripts/lib/verify-core';
import { describeRejection, DRAIN_STROOPS, OVER_CAP_STROOPS } from '../checks';
import {
  buildSceneTwoWitnessFacts,
  buildStoryWitnessFacts,
  type StoryWitnessFact,
} from '../multisig-view';
import {
  deployment,
  explorer,
  horizonAccount,
  horizonTransaction,
  multisigComparison,
  NetworkError,
  proof,
  simulateClawback,
} from '../stellar';
import { H, W } from './art';
import type { Cue } from './music';
import { ATTACK_SCENE, drawScene, SCENES, type AttackAnim, type AttackKind, type Outcome } from './scenes';

type Tone = 'good' | 'bad' | 'warn' | 'wait';

interface Stamp {
  tone: Tone;
  kicker: string;
  title: string;
  detail: string;
  meta?: string;
  href: string;
}

const ATTACK_STROOPS: Record<AttackKind, bigint> = {
  drain: DRAIN_STROOPS,
  typo: OVER_CAP_STROOPS,
  replay: 1_000_000_000n,
};

/** What `pnpm verify` recorded at setup, shown when the RPC cannot answer. Never a fake success. */
const RECORDED_FALLBACK: Record<AttackKind, string> = {
  drain: `At setup, the full withdrawal failed with ${proof.reject101Error}.`,
  typo: `Recorded at setup: the same over-cap attempt failed with ${proof.reject101Error}.`,
  replay: `No live result for the second 100. See the first recovery on Stellar.`,
};

const short = (value: string): string => `${value.slice(0, 6)}…${value.slice(-4)}`;
const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

function el<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id}`);
  return node as T;
}

// ---------------------------------------------------------------- live stamps per scene

async function recordedTxStamp(hash: string, base: Omit<Stamp, 'meta' | 'href'>): Promise<Stamp> {
  const href = explorer.tx(hash);
  try {
    const tx = await horizonTransaction(hash);
    return tx.successful
      ? { ...base, href, meta: `Confirmed live on Horizon · ledger ${tx.ledger}` }
      : { ...base, href, tone: 'warn', meta: 'Horizon now reports this transaction as failed' };
  } catch (err) {
    const why = err instanceof NetworkError ? 'Horizon unreachable right now' : errorText(err);
    return { ...base, href, meta: `Recorded at setup · ${why}` };
  }
}

async function issuerStamp(): Promise<Stamp> {
  const href = explorer.account(deployment.issuerPublicKey);
  const bypass = `Classic ClawbackOp → ${proof.rejectClassicBypassError} (recorded at setup)`;
  try {
    const lock = checkIssuerLocked(await horizonAccount(deployment.issuerPublicKey));
    if (!lock.locked) {
      return { tone: 'bad', kicker: 'Live · Horizon', title: 'Issuer not locked', detail: lock.reason ?? 'Unexpected issuer state', href };
    }
    return {
      tone: 'good',
      kicker: 'Live · Horizon',
      title: 'Issuer locked',
      detail: `master_weight = ${lock.masterWeight} · ${lock.activeSignersCount} active signers`,
      meta: bypass,
      href,
    };
  } catch (err) {
    return {
      tone: 'warn',
      kicker: 'Network unavailable',
      title: 'Locked at setup',
      detail: `master_weight = ${proof.issuerMasterWeight} · ${proof.issuerSignersCount} signers (recorded)`,
      meta: `${bypass} · live read failed: ${errorText(err)}`,
      href,
    };
  }
}

const LIVE_STAMPS: Partial<Record<number, { pending: Stamp; load: () => Promise<Stamp> }>> = {
  2: (() => {
    const hash = repeat.receipts[1]!.hash;
    const base = {
      tone: 'bad' as const,
      kicker: `Without ClawCap · 2/2 ${multisigComparison.assetCode}`,
      title: 'Second 100 taken',
      detail: `Separate 2-of-2 multisig witness (${multisigComparison.assetCode}): two separately signed withdrawals of 100 (500 → 400 → 300) · tx ${short(hash)}`,
    };
    return {
      pending: { ...base, meta: 'Checking Horizon…', href: explorer.tx(hash) },
      load: () => recordedTxStamp(hash, base),
    };
  })(),
  4: (() => {
    const base = {
      tone: 'good' as const,
      kicker: 'With ClawCap · testnet',
      title: 'Recovered once, 2 of 2',
      detail: `BONUSD · tx ${short(proof.accept100TxHash)}`,
    };
    return {
      pending: { ...base, meta: 'Checking Horizon…', href: explorer.tx(proof.accept100TxHash) },
      load: () => recordedTxStamp(proof.accept100TxHash, base),
    };
  })(),
  5: {
    pending: {
      tone: 'wait',
      kicker: 'Live · Horizon',
      title: 'Reading the issuer…',
      detail: 'Checking master weight and signers',
      href: explorer.account(deployment.issuerPublicKey),
    },
    load: issuerStamp,
  },
};

function attackStamp(kind: AttackKind, result: Awaited<ReturnType<typeof simulateClawback>> | Error): { stamp: Stamp; outcome: Outcome } {
  const href = explorer.contract(deployment.clawcapContractId);
  if (result instanceof Error) {
    return {
      outcome: 'network',
      stamp: { tone: 'warn', kicker: 'Network unavailable', title: 'No live answer', detail: RECORDED_FALLBACK[kind], meta: result.message, href: '#proof' },
    };
  }
  const meta = `Simulated on ledger ${result.latestLedger} · ${result.latencyMs} ms · nothing signed`;
  if (result.ok) {
    return {
      outcome: 'allowed',
      stamp: { tone: 'bad', kicker: 'Live · Soroban RPC', title: 'Not refused', detail: 'Unexpected: the live simulation succeeded. Nothing was signed or sent.', meta, href },
    };
  }
  const expected = result.code === EXCEEDS_CASE_CAP_ERROR_CODE;
  return {
    outcome: 'blocked',
    stamp: {
      tone: expected ? 'good' : 'warn',
      kicker: 'Live simulation',
      title: expected ? 'Blocked' : 'Refused',
      detail: describeRejection(result),
      meta: expected ? meta : `${meta} · expected #11`,
      href: kind === 'replay' ? '#proof' : explorer.tx(proof.failedTransactions[kind]),
    },
  };
}

// ---------------------------------------------------------------- controller

export interface Story {
  /** Shows the story at `scene` (0-based) and starts the animation. */
  resume(scene: number): void;
  pause(): void;
}

export function mountStory(onCue: (cue: Cue) => void = () => {}): Story {
  const canvas = el<HTMLCanvasElement>('comic-canvas');
  const comic = el('comic');
  const stampSlot = el('stamp-slot');
  const step = el('caption-step');
  const title = el('caption-title');
  const caption = el('caption-text');
  const attacks = el('attacks');
  const storyWitness = el('story-witness');
  const receipt = el<HTMLDetailsElement>('scene-receipt');
  const stage = stampSlot.parentElement!;
  const witnessHome = storyWitness.parentElement!;
  const ending = el('ending');
  const prev = el<HTMLButtonElement>('prev');
  const next = el<HTMLButtonElement>('next');
  const dots = el('dots');
  const backToStory = el<HTMLAnchorElement>('back-to-story');
  const attackButtons = Array.from(attacks.querySelectorAll<HTMLButtonElement>('[data-story-attack]'));

  const ctx = canvas.getContext('2d')!;
  const bufCanvas = document.createElement('canvas');
  bufCanvas.width = W;
  bufCanvas.height = H;
  const buf = bufCanvas.getContext('2d')!;
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');

  let scene = 0;
  let sceneStart = performance.now();
  let running = false;
  let raf = 0;
  let attack: AttackAnim | null = null;
  let attackSeq = 0;
  let stampKey = '';
  let stampShown = false;
  let lastT = 0;
  const live = new Map<number, Stamp>();

  const dotButtons = SCENES.map((info, i) => {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('aria-label', `Scene ${i + 1}: ${info.title}`);
    b.addEventListener('click', () => go(i));
    li.append(b);
    dots.append(li);
    return b;
  });

  function showStamp(stamp: Stamp | null, key: string): void {
    if (!stamp) {
      stampSlot.replaceChildren();
      stampKey = '';
      return;
    }
    const a = document.createElement('a');
    a.className = `stamp stamp--${stamp.tone}${key === stampKey ? '' : ' stamp--in'}`;
    a.href = stamp.href;
    const external = !stamp.href.startsWith('#');
    if (external) {
      a.target = '_blank';
      a.rel = 'noopener';
    }
    // The story stays free of hashes and ledgers: they live in the tooltip, for screen readers, and in the proof view.
    const technical = stamp.meta ? `${stamp.detail} · ${stamp.meta}` : stamp.detail;
    a.title = technical;
    const parts: [string, string][] = [
      ['stamp-kicker', stamp.kicker],
      ['stamp-title', stamp.title],
      ['visually-hidden', technical],
      ['stamp-cta', Object.values(proof.failedTransactions).some(hash => stamp.href === explorer.tx(hash)) ? 'Recorded refusal ↗' : external ? 'Check on testnet ↗' : 'Open the proof →'],
    ];
    a.append(
      ...parts.map(([cls, value]) => {
        const span = document.createElement('span');
        span.className = cls;
        span.textContent = value;
        return span;
      }),
    );
    stampSlot.replaceChildren(a);
    stampKey = key;
  }

  function sceneStamp(i: number): Stamp | null {
    return live.get(i) ?? LIVE_STAMPS[i]?.pending ?? null;
  }

  function loadLive(i: number): void {
    const entry = LIVE_STAMPS[i];
    if (!entry || live.has(i)) return;
    void entry.load().then((stamp) => {
      live.set(i, stamp);
      if (scene === i && stampShown) showStamp(stamp, `scene-${i}`);
    });
  }

  function draw(now: number): void {
    const animate = !motion.matches;
    const t = animate ? (now - sceneStart) / 1000 : 1e3;
    drawScene(ctx, buf, { scene, t, time: animate ? now / 1000 : 0, animate, attack });
    // Reduced motion jumps to the final frame, so the beats in between stay silent.
    if (animate) for (const [at, cue] of SCENES[scene]!.cues ?? []) if (lastT < at && at <= t) onCue(cue);
    lastT = t;
    const at = SCENES[scene]!.stampAt;
    if (!stampShown && at !== undefined && t >= at) {
      stampShown = true;
      showStamp(sceneStamp(scene), `scene-${scene}`);
    }
  }

  function loop(now: number): void {
    draw(now);
    raf = requestAnimationFrame(loop);
  }

  /** Reduced motion draws on demand; otherwise the loop runs while the story is visible. */
  function render(): void {
    if (!running) return;
    cancelAnimationFrame(raf);
    if (motion.matches) draw(performance.now());
    else raf = requestAnimationFrame(loop);
  }

  function renderWitness(rows: StoryWitnessFact[] | null): void {
    if (!rows || rows.length === 0) {
      storyWitness.replaceChildren();
      storyWitness.hidden = true;
      return;
    }
    const ul = document.createElement('ul');
    ul.className = 'story-witness-list';
    for (const row of rows) {
      const li = document.createElement('li');
      const badge = document.createElement('span');
      badge.className = `witness-badge witness-badge--${row.tone}`;
      badge.textContent = row.badge;
      const body = document.createElement('span');
      body.className = 'witness-detail';
      body.textContent = row.detail;
      if (row.link) {
        const a = document.createElement('a');
        a.href = row.link.href;
        a.target = '_blank';
        a.rel = 'noopener';
        a.className = 'witness-link';
        a.textContent = row.link.label;
        body.append(' ', a);
      }
      li.append(badge, body);
      ul.append(li);
    }
    storyWitness.replaceChildren(ul);
    storyWitness.hidden = false;
  }

  function go(i: number): void {
    scene = Math.max(0, Math.min(SCENES.length - 1, i));
    sceneStart = performance.now();
    lastT = 0;
    attack = null;
    onCue('page');
    attackSeq += 1;
    stampShown = false;
    showStamp(null, '');
    renderWitness(scene === 2 ? [
      ...repeat.receipts.map(({hash, balance}, i): StoryWitnessFact => ({
        tone: i ? 'bad' : 'neutral', badge: 'Signed twice',
        detail: `Withdrawal ${i + 1} · 100 taken · ${balance} left`,
        link: {href: explorer.tx(hash), label: 'Receipt ↗'},
      })),
      ...buildSceneTwoWitnessFacts(multisigComparison),
    ] : null);
    const info = SCENES[scene]!;
    step.textContent = `${scene + 1} / ${SCENES.length}`;
    title.textContent = info.title;
    const [lead, note] = info.caption.split('\n');
    caption.textContent = lead ?? '';
    receipt.open = false;
    receipt.hidden = !note;
    el('receipt-note').textContent = note ?? '';
    if (note) {
      receipt.append(storyWitness, stampSlot);
    } else {
      stage.append(stampSlot);
      witnessHome.insertBefore(storyWitness, ending);
    }
    canvas.setAttribute('aria-label', info.alt);
    attacks.hidden = scene !== ATTACK_SCENE;
    attackButtons.forEach((b) => (b.disabled = false));
    ending.hidden = scene !== SCENES.length - 1;
    prev.disabled = scene === 0;
    next.hidden = scene === SCENES.length - 1;
    dotButtons.forEach((b, k) => (k === scene ? b.setAttribute('aria-current', 'step') : b.removeAttribute('aria-current')));
    const hash = `#scene-${scene + 1}`;
    if (location.hash !== hash) history.replaceState(null, '', hash);
    backToStory.href = hash;
    loadLive(scene);
    render();
  }

  async function launch(kind: AttackKind): Promise<void> {
    const seq = (attackSeq += 1);
    const anim: AttackAnim = { kind, startedAt: performance.now() / 1000 };
    attack = anim;
    onCue('whoosh');
    attackButtons.forEach((b) => (b.disabled = true));
    showStamp(
      { tone: 'wait', kicker: 'Live · Soroban RPC', title: 'Asking testnet…', detail: 'Simulating execute_clawback on the deployed contract', href: explorer.contract(deployment.clawcapContractId) },
      `attack-${seq}`,
    );
    render();
    let result: Awaited<ReturnType<typeof simulateClawback>> | Error;
    try {
      result = await simulateClawback(ATTACK_STROOPS[kind]);
    } catch (err) {
      result = err instanceof Error ? err : new Error(String(err));
    }
    if (seq !== attackSeq) return; // The reader moved on.
    const { stamp, outcome } = attackStamp(kind, result);
    anim.outcome = { type: outcome, at: performance.now() / 1000 };
    // The claw lands 0.9 s after the click (see yourTurn in scenes.ts); the sound waits for the impact.
    const untilImpact = Math.max(0, 0.9 - (anim.outcome.at - anim.startedAt));
    window.setTimeout(() => onCue(outcome === 'blocked' ? 'blocked' : 'nosignal'), untilImpact * 1000);
    showStamp(stamp, `attack-${seq}`);
    const simSummary =
      result instanceof Error
        ? `RPC unreachable (${result.message})`
        : `${describeRejection(result)} · ledger ${result.latestLedger} · ${result.latencyMs} ms`;
    renderWitness(
      kind === 'replay' ? [{
        tone: outcome === 'blocked' ? 'neutral' : 'bad', badge: 'Second 100 · simulation',
        detail: simSummary,
      }] : buildStoryWitnessFacts(kind, multisigComparison, {
        assetCode: deployment.assetCode,
        failedTxHash: proof.failedTransactions[kind],
        simSummary,
      }),
    );
    attackButtons.forEach((b) => (b.disabled = false));
    render();
  }

  for (const button of attackButtons) {
    const kind = button.dataset.storyAttack as AttackKind;
    button.addEventListener('click', () => void launch(kind));
  }
  canvas.addEventListener('click', () => go(scene + 1));
  prev.addEventListener('click', () => go(scene - 1));
  next.addEventListener('click', () => go(scene + 1));
  el('replay').addEventListener('click', () => go(0));
  motion.addEventListener('change', render);

  document.addEventListener('keydown', (event) => {
    if (!running || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('input, textarea, select')) return;
    const onControl = Boolean(target?.closest('button, a'));
    if (event.key === 'ArrowRight' || (!onControl && (event.key === ' ' || event.key === 'Enter'))) {
      event.preventDefault();
      go(scene + 1);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      go(scene - 1);
    }
  });

  // Whole-number scaling keeps every pixel square once there is room for 2× or more.
  function fit(): void {
    const parent = comic.parentElement!;
    const cs = getComputedStyle(parent);
    const innerWidth = Math.max(
      280,
      parent.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight),
    );
    const room = Math.min(innerWidth, Math.max(320, (window.innerHeight - 300) * (W / H)));
    const scale = room >= W * 2 ? Math.floor(room / W) : room / W;
    comic.style.width = `${Math.floor(Math.min(innerWidth, W * scale))}px`;
  }
  window.addEventListener('resize', fit);

  return {
    resume(i: number) {
      running = true;
      fit();
      go(i);
    },
    pause() {
      running = false;
      cancelAnimationFrame(raf);
    },
  };
}
