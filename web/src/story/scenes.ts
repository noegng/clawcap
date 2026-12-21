// The six scenes and the ending: captions for the DOM, and one pure draw function for the canvas.
// `t` is the time since the scene started; with reduced motion it is huge, so every scene shows its final frame.
import {
  CAM_STOP,
  COMPLIANCE_LOOK,
  drawBurn,
  drawCaseBox,
  drawClaw,
  drawCoin,
  drawHud,
  drawKey,
  drawKofi,
  drawLabel,
  drawNotice,
  drawOfficer,
  drawRain,
  drawRoad,
  drawScreenFx,
  drawShield,
  drawShredder,
  drawSparks,
  drawStreet,
  drawTitle,
  drawWallet,
  FINANCE_LOOK,
  P,
  SHREDDER,
  SLOT_Y,
  slotX,
  TOWER_SCREEN_X,
  W,
  type ClawPose,
  type CoinKind,
  type Mood,
} from './art';
import type { Cue } from './music';
import { clamp01, easeInOut, easeOut, lerp, rng, seg, type Ctx } from './pixel';

export type AttackKind = 'drain' | 'typo' | 'replay';
export type StoryAttackKind = 'replay' | 'drain';
export type Outcome = 'blocked' | 'network' | 'allowed';
export type CaseBoxState = 'none' | 'active' | 'exhausted';

/** One click in "Your turn": the claw lunges now, the testnet answer lands later. Times in seconds. */
export interface AttackAnim {
  kind: StoryAttackKind;
  startedAt: number;
  outcome?: { type: Outcome; at: number };
}

export interface FrameState {
  scene: number;
  t: number;
  time: number;
  animate: boolean;
  attack: AttackAnim | null;
}

export interface SceneInfo {
  title: string;
  caption: string;
  objective: string;
  /** Text alternative for the canvas. */
  alt: string;
  /** When the proof stamp lands, in seconds after the scene starts. */
  stampAt?: number;
  /** Sound effects in step with the animation: [seconds after the scene starts, cue]. */
  cues?: readonly (readonly [number, Cue])[];
}

export const SCENES: readonly SceneInfo[] = [
  {
    title: 'Night shift',
    caption:
      'After a night delivering orders in the rain, Kofi has earned 400. Enough for rent.',
    objective: 'DELIVER ORDERS',
    cues: [[1.6, 'coin'], [2.7, 'coin'], [3.8, 'coin'], [4.9, 'coin']],
    alt: 'Pixel-art night street in the rain. Kofi rides a hover-moto past neon shops; four gold coins fly into his wallet after each delivery.',
  },
  {
    title: 'The glitch',
    caption:
      'His wallet shows 500. The app paid him 100 more than he earned.',
    objective: 'CHECK PAYOUT',
    cues: [[0.3, 'glitch'], [1.2, 'coin']],
    alt: 'A glitching notice says the payout arrived twice. Kofi’s wallet hologram shows four gold coins and one pink coin labelled “not his”.',
  },
  {
    title: 'The second correction',
    caption:
      'Payroll takes back 100 twice. That’s 200 gone. Kofi has just 300 left.\nTwo people approved each withdrawal. The system never checked whether the mistake had already been corrected.',
    objective: 'WATCH THE CLAW',
    cues: [[0.1, 'whoosh'], [1.55, 'grab'], [2.5, 'whoosh'], [3.95, 'grab']],
    alt: 'A robotic claw drops from the platform tower and takes the pink coin, then returns for one of Kofi’s gold coins. Kofi looks shocked with 300 left.',
    stampAt: 4.4,
  },
  {
    title: 'The right way',
    caption:
      'Rewind. Support opens one correction case (#42) for this mistaken payout, capped at 100 BONUSD. Finance and Compliance both turn their keys (2 of 2). ClawCap recovers the 100 and burns it. Kofi keeps 400.',
    objective: 'RECOVER THE DUPLICATE',
    cues: [[0.9, 'key'], [1.8, 'key'], [2, 'whoosh'], [3.3, 'grab'], [4.3, 'burn'], [5.1, 'win']],
    alt: 'A cyan shield covers Kofi’s four gold coins. Finance and Compliance turn their keys, the ClawCap limiter turns green, and the claw lifts and burns only the pink coin.',
    stampAt: 4.6,
  },
  {
    title: 'Your turn',
    caption:
      'Kofi’s balance is now 400 BONUSD and this correction case (#42) is spent. Try to take 100 again in a live read-only simulation on Stellar testnet. Nothing is signed.',
    objective: 'TRY TO TAKE MORE',
    alt: 'Kofi’s wallet holds only his four gold coins behind a cyan shield, next to an empty dashed case slot marked zero. The claw wears a ClawCap limiter ready to test a repeat withdrawal.',
  },
  {
    title: 'No back door',
    caption:
      'Even the company that paid Kofi has to go through ClawCap to take money back. The limit still applies.',
    objective: 'LOCK THE ISSUER',
    cues: [[0.3, 'whoosh'], [2, 'shred']],
    alt: 'A golden master key floats out of the tower into a shredder and comes out as strips while Kofi’s four gold coins stay shielded.',
    stampAt: 3,
  },
  {
    title: 'Ride on',
    caption:
      'Kofi rides home with the 400 he earned intact. On this case, ClawCap took back the 100 paid by mistake and blocked a second 100. The limit applies per case: this correction case covers one mistaken payout, not his whole wallet.',
    objective: 'RIDE ON',
    cues: [[1.2, 'win']],
    alt: 'Kofi rides off to the right with his four gold coins intact. The title ClawCap glows above the street.',
  },
];

export const RECOVERY_SCENE = 3;
export const ATTACK_SCENE = 4;

/** Parses `#scene-N` direct-access hashes into a safe 0-based scene index. */
export function parseSceneHash(hash: string): number {
  const match = /^#scene-(\d+)$/.exec(hash);
  if (!match) return 0;
  return Math.max(0, Math.min(SCENES.length - 1, Number(match[1]) - 1));
}

/** Returns the adjacent scene index, or `null` when already at the first or last scene. */
export function stepScene(current: number, delta: number): number | null {
  const next = current + delta;
  if (next < 0 || next >= SCENES.length || next === current) return null;
  return next;
}

const KOFI_X = 172;
const KOFI_Y = 204;
const REST: ClawPose = { x: 362, y: 84, open: 0.4, collar: 'none' };
const EARNED: readonly CoinKind[] = ['gold', 'gold', 'gold', 'gold'];
const PAYOUT: readonly (CoinKind | null)[] = [...EARNED, 'dup'];
const KEPT: readonly (CoinKind | null)[] = [...EARNED, null];
const PRESS_Y = SLOT_Y - 9;
const coinCenter = (i: number): number => slotX(i) + 3;

const ATTACK_TARGET: Record<StoryAttackKind, { x: number; open: number }> = {
  replay: { x: coinCenter(3), open: 1 },
  drain: { x: (coinCenter(1) + coinCenter(2)) / 2, open: 3 },
};

/** Moves the claw between poses; `p` is already eased. */
function toward(from: ClawPose, to: Partial<ClawPose>, p: number): ClawPose {
  return {
    ...from,
    ...to,
    x: lerp(from.x, to.x ?? from.x, p),
    y: lerp(from.y, to.y ?? from.y, p),
    open: lerp(from.open, to.open ?? from.open, p),
  };
}

export interface WalletSceneState {
  coins: readonly (CoinKind | null)[];
  hudCoins: readonly (CoinKind | null)[];
  lost: number;
  caseBox: CaseBoxState;
}

/** Pure coin/case state for any scene and elapsed time, shared by the renderer and unit tests. */
export function walletStateForScene(scene: number, t: number): WalletSceneState {
  switch (scene) {
    case 0: {
      const hud: (CoinKind | null)[] = [null, null, null, null, null];
      for (let k = 0; k < 4; k += 1) {
        if (seg(t, 0.9 + k * 1.1, 1.6 + k * 1.1) >= 1) hud[k] = 'gold';
      }
      return { coins: PAYOUT, hudCoins: hud, lost: 0, caseBox: 'none' };
    }
    case 1:
      return { coins: PAYOUT, hudCoins: t >= 1.2 ? PAYOUT : KEPT, lost: 0, caseBox: 'none' };
    case 2: {
      const lost = t >= 3.95;
      const coins = lost ? [...EARNED.slice(0, 3), null, null] : t >= 1.55 ? KEPT : PAYOUT;
      return { coins, hudCoins: coins, lost: lost ? 4 : 0, caseBox: 'none' };
    }
    case RECOVERY_SCENE: {
      const taken = t >= 3.6;
      const coins = taken ? KEPT : PAYOUT;
      return { coins, hudCoins: coins, lost: 0, caseBox: taken ? 'none' : 'active' };
    }
    case ATTACK_SCENE:
      return { coins: KEPT, hudCoins: KEPT, lost: 0, caseBox: 'exhausted' };
    default:
      return { coins: KEPT, hudCoins: KEPT, lost: 0, caseBox: 'none' };
  }
}

interface Layer extends WalletSceneState {
  mood: Mood;
  wallet: number;
  shield: number | null;
  claw: ClawPose | null;
}

export function drawScene(ctx: Ctx, buf: Ctx, f: FrameState): void {
  const { scene, t, time, animate } = f;
  const info = SCENES[scene]!;
  const ride = easeOut(seg(t, 0, 5.5));
  const camX = scene === 0 ? lerp(0, CAM_STOP, ride) : CAM_STOP;
  let kofiX = KOFI_X;
  let speed = 0;
  if (scene === 0) {
    kofiX = lerp(40, KOFI_X, ride);
    speed = 1 - seg(t, 3.5, 5.5);
  } else if (scene === 6) {
    kofiX = KOFI_X + seg(t, 0.4, 2.4) ** 2 * 320;
    speed = seg(t, 0.4, 1.2);
  }

  drawStreet(buf, camX, time, animate);
  ctx.drawImage(buf.canvas, 0, 0);
  drawRoad(ctx, buf.canvas, time, animate);

  const layer: Layer = {
    ...walletStateForScene(scene, t),
    mood: 'calm',
    wallet: 1,
    shield: null,
    claw: { ...REST, x: REST.x + (CAM_STOP - camX) },
  };

  if (scene === 5) drawShredder(ctx, seg(t, 2, 3), t > 1.8 && t < 3, time, animate);
  drawKofi(ctx, kofiX, KOFI_Y, time, speed, animate);

  const overlay: (() => void)[] = [];
  switch (scene) {
    case 0:
      nightShift(ctx, layer, t, kofiX);
      break;
    case 1:
      glitch(ctx, layer, overlay, t, time, animate);
      break;
    case 2:
      usual(ctx, layer, overlay, t);
      break;
    case RECOVERY_SCENE:
      rightWay(ctx, layer, overlay, t);
      break;
    case ATTACK_SCENE:
      yourTurn(ctx, layer, overlay, f);
      break;
    case 5:
      noBackDoor(ctx, layer, overlay, t);
      break;
    default:
      layer.wallet = 0;
      layer.mood = 'happy';
      layer.claw = { ...REST, collar: 'armed' };
      overlay.push(() => drawTitle(ctx, seg(t, 1.2, 1.8)));
  }

  drawWallet(ctx, layer.coins, layer.wallet, time, animate);
  if (layer.wallet >= 1 && layer.shield !== null) drawShield(ctx, layer.shield, time, animate);
  if (layer.wallet >= 1 && layer.caseBox !== 'none') drawCaseBox(ctx, layer.caseBox === 'exhausted');
  if (layer.claw && layer.claw.x < W + 30) drawClaw(ctx, layer.claw, time, animate);
  for (const draw of overlay) draw();

  drawRain(ctx, time, animate);
  if (scene === 1 && animate && t > 0.5 && t < 1.3) glitchSlices(ctx, buf, time);
  drawHud(ctx, { coins: layer.hudCoins, lost: layer.lost, mood: layer.mood, objective: info.objective, time, animate });
  drawScreenFx(ctx);
}

function nightShift(ctx: Ctx, layer: Layer, t: number, kofiX: number): void {
  layer.wallet = 0;
  for (let k = 0; k < 4; k += 1) {
    const start = 0.9 + k * 1.1;
    const p = seg(t, start, start + 0.7);
    if (p > 0 && p < 1) {
      const x = lerp(kofiX + 8, 41 + k * 8, easeInOut(p));
      const y = lerp(KOFI_Y + 10, 18, p) - Math.sin(p * Math.PI) * 30;
      drawCoin(ctx, 'gold', x, y, 1);
      drawLabel(ctx, 'PAID', kofiX + 12, KOFI_Y - 8 - p * 10, P.lime, 1, 1 - p);
    }
  }
}

function glitch(ctx: Ctx, layer: Layer, overlay: (() => void)[], t: number, time: number, animate: boolean): void {
  layer.wallet = seg(t, 1.3, 1.8);
  layer.mood = t > 0.6 ? 'shocked' : 'calm';
  overlay.push(() => {
    drawNotice(ctx, seg(t, 0.3, 0.6), animate && t < 1.6);
    const p = seg(t, 0.7, 1.2);
    if (p > 0 && p < 1) drawCoin(ctx, 'dup', lerp(W / 2, 73, p), lerp(24, 19, p) - Math.sin(p * Math.PI) * 10, 1);
    const blink = !animate || Math.floor(time * 2) % 2 === 0;
    if (t > 2 && blink) drawLabel(ctx, 'NOT HIS', coinCenter(4), SLOT_Y - 22, '#ff4fd8');
  });
}

function usual(ctx: Ctx, layer: Layer, overlay: (() => void)[], t: number): void {
  const second = t >= 2.4;
  const phase = second ? t - 2.4 : t;
  const grabbed = phase >= 1.55;
  layer.mood = layer.lost > 0 ? 'shocked' : 'calm';
  let pose = toward(REST, { x: coinCenter(second ? 3 : 4), y: SLOT_Y + 3, open: 1 }, easeInOut(seg(phase, 0.1, 1.3)));
  if (grabbed) pose = { ...toward(pose, REST, easeInOut(seg(phase, 1.55, 2.35))), carry: [second ? 'gold' : 'dup'] };
  layer.claw = pose;
  overlay.push(() => {
    if (t > 0.4) drawLabel(ctx, second ? 'ANOTHER 100' : 'TAKE 100', pose.x, pose.y - 34, P.red);
  });
}

function rightWay(ctx: Ctx, layer: Layer, overlay: (() => void)[], t: number): void {
  const taken = t >= 3.6;
  layer.shield = 0;
  layer.mood = t >= 4.6 ? 'happy' : 'calm';
  const finance = seg(t, 0.6, 0.9);
  const compliance = seg(t, 1.5, 1.8);
  const approvals = (finance >= 1 ? 1 : 0) + (compliance >= 1 ? 1 : 0);
  let pose: ClawPose = { ...REST, collar: approvals === 2 ? 'approved' : 'armed', quorum: `${approvals}/2` };
  pose = toward(pose, { x: coinCenter(4), y: 128, open: 1 }, easeInOut(seg(t, 2, 2.7)));
  pose = toward(pose, { y: SLOT_Y + 3 }, easeInOut(seg(t, 2.7, 3.3)));
  pose = toward(pose, { open: 0.3 }, seg(t, 3.3, 3.6));
  if (taken) pose = toward(pose, { y: 100 }, easeInOut(seg(t, 3.6, 4.3)));
  const burnt = t >= 4.3;
  if (taken && !burnt) pose = { ...pose, carry: ['dup'] };
  if (burnt) pose = toward(pose, { x: REST.x, y: REST.y, open: REST.open }, easeInOut(seg(t, 5.1, 5.8)));
  layer.claw = pose;
  const burnX = coinCenter(4);
  overlay.push(() => {
    drawOfficer(ctx, 10, 46, 'FINANCE', FINANCE_LOOK, finance, seg(t, 0, 0.3));
    drawOfficer(ctx, 10, 96, 'COMPLIANCE', COMPLIANCE_LOOK, compliance, seg(t, 0.9, 1.2));
    drawBurn(ctx, burnX, 100, seg(t, 4.3, 5.1));
    if (t >= 5.1) drawLabel(ctx, 'BURNED', burnX, 86, '#ff4fd8', 1, seg(t, 5.1, 5.4));
  });
}

function yourTurn(ctx: Ctx, layer: Layer, overlay: (() => void)[], f: FrameState): void {
  layer.shield = 0;
  const armed: ClawPose = { ...REST, collar: 'armed' };
  layer.claw = armed;
  const attack = f.attack;
  if (!attack) {
    const blink = !f.animate || Math.floor(f.time * 2) % 2 === 0;
    if (blink) overlay.push(() => drawLabel(ctx, 'TEST CLAWCAP BELOW', W / 2, 108, P.cyan));
    return;
  }
  const dt = f.animate ? f.time - attack.startedAt : 1e3;
  const target = ATTACK_TARGET[attack.kind];
  let pose = toward(armed, { x: target.x, y: PRESS_Y, open: target.open }, easeInOut(seg(dt, 0, 0.9)));
  const outcome = attack.outcome;
  if (!outcome) {
    if (dt > 0.9 && f.animate) pose = { ...pose, x: pose.x + (Math.floor(f.time * 16) % 2) };
    const blink = !f.animate || Math.floor(f.time * 3) % 2 === 0;
    overlay.push(() => blink && drawLabel(ctx, 'ASKING TESTNET', pose.x, 104, P.amber));
    layer.claw = pose;
    return;
  }
  const hit = f.animate ? Math.max(outcome.at - attack.startedAt, 0.9) : 0;
  const after = dt - hit;
  if (outcome.type === 'blocked') {
    layer.shield = after >= 0 ? 1 - seg(after, 0, 0.6) : 0;
    if (after >= 0) layer.mood = 'happy';
    pose = { ...pose, collar: after >= 0 && after < 1.5 ? 'blocked' : 'armed' };
    const impactX = pose.x;
    overlay.push(() => {
      drawSparks(ctx, impactX, SLOT_Y - 5, seg(after, 0, 0.6));
      if (after >= 0) drawLabel(ctx, 'BLOCKED', W / 2, 100, P.red, 2);
    });
  } else {
    if (outcome.type === 'allowed' && after >= 0) layer.mood = 'shocked';
    const label = outcome.type === 'network' ? 'NO SIGNAL' : 'NOT REFUSED?';
    overlay.push(() => after >= 0 && drawLabel(ctx, label, W / 2, 100, P.amber, 2));
  }
  layer.claw = toward(pose, { x: REST.x, y: REST.y, open: REST.open }, easeOut(seg(after, 0.3, 1.2)));
}

const KEY_FROM = { x: TOWER_SCREEN_X + 40, y: 168 };
const KEY_TO = { x: SHREDDER.x + 6, y: SHREDDER.y - 20 };

function noBackDoor(ctx: Ctx, layer: Layer, overlay: (() => void)[], t: number): void {
  layer.shield = 0;
  layer.claw = { ...REST, collar: 'armed' };
  overlay.push(() => {
    if (t >= 0.2 && t < 2.8) {
      const fly = easeInOut(seg(t, 0.3, 1.6));
      const sink = easeInOut(seg(t, 1.8, 2.8));
      const x = lerp(KEY_FROM.x, KEY_TO.x, fly);
      const y = lerp(KEY_FROM.y, KEY_TO.y, fly) - Math.sin(fly * Math.PI) * 50 + sink * 24;
      drawKey(ctx, x, y, SHREDDER.y - 1);
      if (t < 1.8) drawLabel(ctx, 'MASTER KEY', x + 20, y - 12, '#ffd24a');
    }
    if (t >= 3) drawLabel(ctx, 'NO BACK DOOR', SHREDDER.x + SHREDDER.w / 2, 122, P.cyan, 1, clamp01((t - 3) / 0.4));
  });
}

/** A few horizontal slices of the street, shifted sideways: the payroll glitch. */
function glitchSlices(ctx: Ctx, buf: Ctx, time: number): void {
  const r = rng(Math.floor(time * 20));
  for (let k = 0; k < 6; k += 1) {
    const y = Math.floor(r() * 190);
    const h = 2 + Math.floor(r() * 9);
    const dx = Math.round((r() - 0.5) * 14);
    ctx.drawImage(buf.canvas, 0, y, W, h, dx, y, W, h);
  }
  ctx.globalAlpha = 0.08;
  ctx.fillStyle = '#ff4fd8';
  ctx.fillRect(0, 0, W, 270);
  ctx.globalAlpha = 1;
}
