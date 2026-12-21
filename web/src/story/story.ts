import repeat from '../../../deployments/repeated-correction.json';
// The comic's controller: navigation, live proof stamps, and the "Your turn" simulations.
// Every stamp comes from testnet: a live read (Horizon or Soroban RPC simulation) or a recorded tx hash.
import { checkIssuerLocked, EXCEEDS_CASE_CAP_ERROR_CODE } from '../../../scripts/lib/verify-core';
import { describeRejection, DRAIN_STROOPS } from '../checks';
import {
  buildRepeatAttackWitness,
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
import {
  ATTACK_SCENE,
  drawScene,
  RECOVERY_SCENE,
  SCENES,
  stepScene,
  type AttackAnim,
  type Outcome,
  type StoryAttackKind,
} from './scenes';

type Tone = 'good' | 'bad' | 'warn' | 'wait';

interface Stamp {
  tone: Tone;
  kicker: string;
  title: string;
  summary?: string;
  detail: string;
  meta?: string;
  href: string;
  cta?: string;
}

const ATTACK_STROOPS: Record<StoryAttackKind, bigint> = {
  replay: 1_000_000_000n,
  drain: DRAIN_STROOPS,
};

/** Fallback shown when the RPC cannot answer. Never a fake success. */
const RECORDED_FALLBACK: Record<StoryAttackKind, string> = {
  replay: 'No live simulation answer for the second 100. Inspect the recorded first recovery in Proof.',
  drain: `At setup, the full 500 withdrawal failed with ${proof.reject101Error}.`,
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
    return { ...base, href, tone: 'warn', meta: `Recorded at setup · ${why}` };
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
      kicker: 'Recorded receipt · without ClawCap',
      title: 'Second 100 taken',
      detail: `Two approved withdrawals of 100 (500 → 400 → 300) · tx ${short(hash)}`,
      cta: 'Recorded receipt ↗',
    };
    return {
      pending: { ...base, meta: 'Checking Horizon…', href: explorer.tx(hash) },
      load: () => recordedTxStamp(hash, base),
    };
  })(),
  [RECOVERY_SCENE]: (() => {
    const base = {
      tone: 'good' as const,
      kicker: 'Recorded receipt · BONUSD',
      title: '100 recovered once',
      detail: `ClawCap case #42 · 2 of 2 (500 → 400 BONUSD) · tx ${short(proof.accept100TxHash)}`,
      cta: 'Recorded receipt ↗',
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

function attackStamp(kind: StoryAttackKind, result: Awaited<ReturnType<typeof simulateClawback>> | Error): { stamp: Stamp; outcome: Outcome } {
  const href = explorer.contract(deployment.clawcapContractId);
  if (result instanceof Error) {
    return {
      outcome: 'network',
      stamp: {
        tone: 'warn',
        kicker: 'Network unavailable',
        title: 'No live answer',
        summary: 'Testnet did not respond — nothing was signed or taken.',
        detail: RECORDED_FALLBACK[kind],
        meta: result.message,
        href: '#proof',
        cta: 'Open the proof →',
      },
    };
  }
  const meta = `Simulated on ledger ${result.latestLedger} · ${result.latencyMs} ms · nothing signed`;
  if (result.ok) {
    return {
      outcome: 'allowed',
      stamp: {
        tone: 'bad',
        kicker: 'Live simulation',
        title: 'Not refused',
        summary: 'Simulation succeeded unexpectedly — nothing was signed.',
        detail: 'Unexpected: the live simulation succeeded. Nothing was signed or sent.',
        meta,
        href,
      },
    };
  }
  const expected = result.code === EXCEEDS_CASE_CAP_ERROR_CODE;
  const plainReason = expected
    ? kind === 'replay'
      ? 'This correction case is spent — Kofi keeps 400.'
      : 'Exceeds this correction case’s 100 limit — Kofi keeps 400.'
    : describeRejection(result);
  return {
    outcome: 'blocked',
    stamp: {
      tone: expected ? 'good' : 'warn',
      kicker: 'Live simulation',
      title: expected ? 'Blocked' : 'Refused',
      summary: plainReason,
      detail: describeRejection(result),
      meta: expected ? meta : `${meta} · expected #11`,
      href: kind === 'replay' ? '#proof' : explorer.tx(proof.failedTransactions.drain),
      cta: kind === 'replay' ? 'Open the proof →' : 'Recorded 500 refusal ↗',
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
  const replay = el<HTMLButtonElement>('replay');
  const dots = el('dots');
  const backToStory = el<HTMLAnchorElement>('back-to-story');
  const attackButtons = Array.from(attacks.querySelectorAll<HTMLButtonElement>('[data-story-attack]'));

  // Plain-language case-vs-payment scope note in the ending panel, linking to Proof and the README.
  if (!ending.querySelector('.caption-scope')) {
    const scope = document.createElement('p');
    scope.className = 'caption-scope';
    const makeLink = (href: string, label: string): HTMLAnchorElement => {
      const a = document.createElement('a');
      a.href = href;
      a.textContent = label;
      if (!href.startsWith('#')) {
        a.target = '_blank';
        a.rel = 'noopener';
      }
      return a;
    };
    scope.append(
      'Across all cases, Kofi can lose at most 200 a day. Whether a payout was already reported is checked in the app, not on-chain: ',
      makeLink('https://github.com/noegng/clawcap/tree/main/examples/payment-reference', 'see how'),
      ' · ',
      makeLink('#proof', 'Proof'),
      '.',
    );
    ending.prepend(scope);
  }

  const ctx = canvas.getContext('2d')!;
  const bufCanvas = document.createElement('canvas');
  bufCanvas.width = W;
  bufCanvas.height = H;
  const buf = bufCanvas.getContext('2d')!;
  const motion = window.matchMedia('(prefers-reduced-motion: reduce)');

  let scene = 0;
  let elapsed = 0;
  let clock = 0;
  let lastFrameAt: number | null = null;
  let running = false;
  let raf = 0;
  let attack: AttackAnim | null = null;
  let attackSeq = 0;
  let impactTimer: number | null = null;
  let stampKey = '';
  let stampShown = false;
  let lastT = 0;
  const live = new Map<number, Stamp>();
  const loadingLive = new Set<number>();

  const dotButtons = SCENES.map((info, i) => {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('aria-label', `Scene ${i + 1}: ${info.title}`);
    b.addEventListener('click', () => {
      if (i !== scene) go(i);
    });
    li.append(b);
    dots.append(li);
    return b;
  });

  function clearImpactTimer(): void {
    if (impactTimer !== null) {
      window.clearTimeout(impactTimer);
      impactTimer = null;
    }
  }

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
      ...(stamp.summary ? ([['stamp-summary', stamp.summary]] as [string, string][]) : []),
      ['visually-hidden', technical],
      ['stamp-cta', stamp.cta ?? (external ? 'Check on testnet ↗' : 'Open the proof →')],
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
    if (!entry || live.has(i) || loadingLive.has(i)) return;
    loadingLive.add(i);
    void entry.load().then((stamp) => {
      loadingLive.delete(i);
      if (stamp.tone !== 'warn') live.set(i, stamp);
      if (scene === i && stampShown) showStamp(stamp, `scene-${i}`);
    });
  }

  function draw(now: number): void {
    const animate = !motion.matches;
    if (animate) {
      if (lastFrameAt !== null) {
        const dt = Math.min(0.1, Math.max(0, (now - lastFrameAt) / 1000));
        elapsed += dt;
        clock += dt;
      }
      lastFrameAt = now;
    }
    const t = animate ? elapsed : 1e3;
    drawScene(ctx, buf, { scene, t, time: animate ? clock : 0, animate, attack });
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
    if (!running || document.hidden) return;
    draw(now);
    raf = requestAnimationFrame(loop);
  }

  /** Reduced motion draws on demand; otherwise the loop runs while the story is visible. */
  function render(): void {
    if (!running || document.hidden) return;
    cancelAnimationFrame(raf);
    lastFrameAt = null;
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

  function go(i: number, opts: { silent?: boolean } = {}): void {
    const activeBefore = document.activeElement;
    scene = Math.max(0, Math.min(SCENES.length - 1, i));
    elapsed = 0;
    lastFrameAt = null;
    lastT = 0;
    attack = null;
    clearImpactTimer();
    if (!opts.silent) onCue('page');
    attackSeq += 1;
    stampShown = false;
    showStamp(null, '');
    renderWitness(
      scene === 2
        ? repeat.receipts.map(({ hash, balance }, idx): StoryWitnessFact => ({
            tone: idx ? 'bad' : 'neutral',
            badge: 'Recorded receipt',
            detail: `Withdrawal ${idx + 1} (2 approvals) · 100 taken · ${balance} left`,
            link: { href: explorer.tx(hash), label: 'Receipt ↗' },
          }))
        : null,
    );
    const info = SCENES[scene]!;
    const isFirst = scene === 0;
    const isLast = scene === SCENES.length - 1;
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
    canvas.dataset.last = String(isLast);
    attacks.hidden = scene !== ATTACK_SCENE;
    attackButtons.forEach((b) => (b.disabled = false));
    ending.hidden = !isLast;
    prev.disabled = isFirst;
    next.disabled = isLast;
    next.classList.toggle('is-invisible', isLast);
    next.setAttribute('aria-hidden', String(isLast));
    dotButtons.forEach((b, k) => (k === scene ? b.setAttribute('aria-current', 'step') : b.removeAttribute('aria-current')));

    // Prevent keyboard focus loss when the active button becomes disabled or hidden.
    if (activeBefore === replay || (isFirst && activeBefore === prev)) next.focus();
    else if (isLast && activeBefore === next) replay.focus();

    const hash = `#scene-${scene + 1}`;
    if (location.hash !== hash) history.replaceState(null, '', hash);
    backToStory.href = hash;
    if (!opts.silent && window.scrollY > 0) window.scrollTo(0, 0);
    loadLive(scene);
    render();
  }

  function stepBy(delta: number): void {
    const target = stepScene(scene, delta);
    if (target !== null) go(target);
  }

  async function launch(kind: StoryAttackKind): Promise<void> {
    const seq = (attackSeq += 1);
    clearImpactTimer();
    const anim: AttackAnim = { kind, startedAt: clock };
    attack = anim;
    onCue('whoosh');
    attackButtons.forEach((b) => (b.disabled = true));
    canvas.setAttribute('aria-label', 'Testing a withdrawal against ClawCap on Stellar testnet.');
    showStamp(
      {
        tone: 'wait',
        kicker: 'Live simulation',
        title: 'Asking testnet…',
        detail: 'Simulating execute_clawback on the deployed contract (nothing signed)',
        href: explorer.contract(deployment.clawcapContractId),
        cta: 'Contract ↗',
      },
      `attack-${seq}`,
    );
    render();
    let result: Awaited<ReturnType<typeof simulateClawback>> | Error;
    try {
      result = await simulateClawback(ATTACK_STROOPS[kind]);
    } catch (err) {
      result = err instanceof Error ? err : new Error(String(err));
    }
    if (seq !== attackSeq || !running) return; // The reader moved on or switched to Proof.
    const { stamp, outcome } = attackStamp(kind, result);
    anim.outcome = { type: outcome, at: clock };
    // The claw lands 0.9 s after the click (see yourTurn in scenes.ts); reduced motion lands immediately.
    const untilImpact = motion.matches ? 0 : Math.max(0, 0.9 - (anim.outcome.at - anim.startedAt));
    impactTimer = window.setTimeout(() => {
      impactTimer = null;
      if (seq === attackSeq && running) onCue(outcome === 'blocked' ? 'blocked' : 'nosignal');
    }, untilImpact * 1000);
    showStamp(stamp, `attack-${seq}`);
    canvas.setAttribute(
      'aria-label',
      outcome === 'blocked'
        ? 'The ClawCap limiter flashes red and blocks the claw at the cyan shield. Kofi’s four gold coins stay intact.'
        : outcome === 'network'
          ? 'Stellar testnet could not be reached for the live simulation. Kofi’s four gold coins remain untouched.'
          : SCENES[ATTACK_SCENE]!.alt,
    );
    const simSummary =
      result instanceof Error
        ? `RPC unreachable (${result.message})`
        : `${describeRejection(result)} · ledger ${result.latestLedger} · ${result.latencyMs} ms`;
    renderWitness(
      kind === 'replay'
        ? buildRepeatAttackWitness({
            outcome,
            assetCode: deployment.assetCode,
            simSummary,
            accept100TxHash: proof.accept100TxHash,
          })
        : buildStoryWitnessFacts(kind, multisigComparison, {
            assetCode: deployment.assetCode,
            failedTxHash: proof.failedTransactions.drain,
            simSummary,
          }),
    );
    attackButtons.forEach((b) => (b.disabled = false));
    render();
  }

  for (const button of attackButtons) {
    const kind = button.dataset.storyAttack as StoryAttackKind;
    button.addEventListener('click', () => void launch(kind));
  }
  canvas.addEventListener('click', () => stepBy(1));
  prev.addEventListener('click', () => stepBy(-1));
  next.addEventListener('click', () => stepBy(1));
  replay.addEventListener('click', () => go(0));
  motion.addEventListener('change', render);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      cancelAnimationFrame(raf);
      lastFrameAt = null;
    } else if (running) {
      render();
    }
  });

  document.addEventListener('keydown', (event) => {
    if (!running || event.repeat || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('input, textarea, select')) return;
    const onControl = Boolean(target?.closest('button, a, summary'));
    if (event.key === 'ArrowRight' || (!onControl && (event.key === ' ' || event.key === 'Enter'))) {
      event.preventDefault();
      stepBy(1);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      stepBy(-1);
    }
  });

  // Whole-number scaling keeps every pixel square once there is room for 2× or more.
  function fit(): void {
    if (!running) return;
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
      go(i, { silent: true });
      window.scrollTo(0, 0);
    },
    pause() {
      running = false;
      attackSeq += 1;
      clearImpactTimer();
      cancelAnimationFrame(raf);
      lastFrameAt = null;
    },
  };
}
