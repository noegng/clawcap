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
export type Outcome = 'blocked' | 'network' | 'allowed';

/** One click in "Your turn": the claw lunges now, the testnet answer lands later. Times in seconds. */
export interface AttackAnim {
  kind: AttackKind;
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
      'Kofi rides a hover-moto for Swiftlane, a delivery platform. Every drop-off pays him in a regulated digital dollar on Stellar. Each gold coin is pay he earned.',
    objective: 'DELIVER ORDERS',
    cues: [[1.6, 'coin'], [2.7, 'coin'], [3.8, 'coin'], [4.9, 'coin']],
    alt: 'Pixel-art night street in the rain. Kofi rides a hover-moto past neon shops; a gold coin flies into his wallet after each delivery.',
  },
  {
    title: 'The glitch',
    caption:
      'A retry bug pays his last 100 a second time. That pink coin is a mistake and has to go back. The risk: a careless correction also takes pay Kofi earned.',
    objective: 'CHECK PAYOUT',
    cues: [[0.3, 'glitch'], [1.2, 'coin']],
    alt: 'A glitching notice says the payout arrived twice. Kofi’s wallet hologram shows four gold coins and one pink coin labelled “not his”.',
  },
  {
    title: 'How it usually goes',
    caption:
      'On an ordinary regulated token, clawback has no limit: whoever holds the issuer key can take any amount, any number of times. One typo, and the claw takes the pink coin plus one Kofi earned.',
    objective: 'WATCH THE CLAW',
    cues: [[0.4, 'whoosh'], [1.8, 'grab']],
    alt: 'A robotic claw drops from the platform tower and lifts the pink coin together with one of Kofi’s gold coins. Kofi looks shocked.',
    stampAt: 2.6,
  },
  {
    title: 'Your turn',
    caption:
      'Rewind. This time the claw runs through ClawCap: one case, opened for exactly the duplicate, usable once. Try to make it take more. Each button asks the live contract on Stellar testnet; nothing is signed.',
    objective: 'TRY TO TAKE MORE',
    alt: 'The claw now wears a ClawCap limiter. A cyan shield covers Kofi’s gold coins; a dashed case marks the pink coin.',
  },
  {
    title: 'The right way',
    caption:
      'Finance and Compliance each turn a key: two signatures out of two. The claw takes exactly the duplicate, and it is burned. The case had no room for a single coin Kofi earned.',
    objective: 'RECOVER THE DUPLICATE',
    cues: [[0.9, 'key'], [1.8, 'key'], [2, 'whoosh'], [3.3, 'grab'], [4.3, 'burn'], [5.1, 'win']],
    alt: 'Two officers turn their keys and the limiter turns green. The claw lifts only the pink coin, which dissolves into pixels.',
    stampAt: 4.6,
  },
  {
    title: 'No back door',
    caption:
      'The issuer’s master key goes into the shredder. Nobody, not even the platform’s bosses, can skip the contract and claw back directly.',
    objective: 'LOCK THE ISSUER',
    cues: [[0.3, 'whoosh'], [2, 'shred']],
    alt: 'A golden master key floats out of the tower into a shredder and comes out as strips.',
    stampAt: 3,
  },
  {
    title: 'Ride on',
    caption:
      'Kofi rides on. This case took back the 100 paid by mistake and could not take one coin more. ClawCap caps each case; it does not judge whether a case is fair, and a new one needs Support and both officers again. Everything here is checkable on Stellar testnet.',
    objective: 'RIDE ON',
    cues: [[1.2, 'win']],
    alt: 'Kofi rides off to the right. The title ClawCap glows above the street.',
  },
];

export const ATTACK_SCENE = 3;

const KOFI_X = 172;
const KOFI_Y = 204;
const REST: ClawPose = { x: 362, y: 84, open: 0.4, collar: 'none' };
const EARNED: readonly CoinKind[] = ['gold', 'gold', 'gold', 'gold'];
const PAYOUT: readonly (CoinKind | null)[] = [...EARNED, 'dup'];
const KEPT: readonly (CoinKind | null)[] = [...EARNED, null];
const PRESS_Y = SLOT_Y - 9;
const coinCenter = (i: number): number => slotX(i) + 3;

const ATTACK_TARGET: Record<AttackKind, { x: number; open: number }> = {
  drain: { x: coinCenter(2), open: 3.2 },
  typo: { x: (coinCenter(3) + coinCenter(4)) / 2, open: 2 },
  replay: { x: coinCenter(3), open: 1 },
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

interface Layer {
  coins: readonly (CoinKind | null)[];
  hudCoins: readonly (CoinKind | null)[];
  lost: number;
  mood: Mood;
  wallet: number;
  shield: number | null;
  caseBox: boolean;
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
    coins: PAYOUT,
    hudCoins: PAYOUT,
    lost: 0,
    mood: 'calm',
    wallet: 1,
    shield: null,
    caseBox: false,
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
    case 3:
      yourTurn(ctx, layer, overlay, f);
      break;
    case 4:
      rightWay(ctx, layer, overlay, t);
      break;
    case 5:
      noBackDoor(ctx, layer, overlay, t);
      break;
    default:
      layer.coins = KEPT;
      layer.hudCoins = KEPT;
      layer.wallet = 0;
      layer.mood = 'happy';
      layer.claw = { ...REST, collar: 'armed' };
      overlay.push(() => drawTitle(ctx, seg(t, 1.2, 1.8)));
  }

  drawWallet(ctx, layer.coins, layer.wallet, time, animate);
  if (layer.wallet >= 1 && layer.shield !== null) drawShield(ctx, layer.shield, time, animate);
  if (layer.wallet >= 1 && layer.caseBox) drawCaseBox(ctx);
  if (layer.claw && layer.claw.x < W + 30) drawClaw(ctx, layer.claw, time, animate);
  for (const draw of overlay) draw();

  drawRain(ctx, time, animate);
  if (scene === 1 && animate && t > 0.5 && t < 1.3) glitchSlices(ctx, buf, time);
  drawHud(ctx, { coins: layer.hudCoins, lost: layer.lost, mood: layer.mood, objective: info.objective, time, animate });
  drawScreenFx(ctx);
}

function nightShift(ctx: Ctx, layer: Layer, t: number, kofiX: number): void {
  layer.wallet = 0;
  const hud: (CoinKind | null)[] = [null, null, null, null, null];
  for (let k = 0; k < 4; k += 1) {
    const start = 0.9 + k * 1.1;
    const p = seg(t, start, start + 0.7);
    if (p >= 1) {
      hud[k] = 'gold';
    } else if (p > 0) {
      const x = lerp(kofiX + 8, 41 + k * 8, easeInOut(p));
      const y = lerp(KOFI_Y + 10, 18, p) - Math.sin(p * Math.PI) * 30;
      drawCoin(ctx, 'gold', x, y, 1);
      drawLabel(ctx, 'PAID', kofiX + 12, KOFI_Y - 8 - p * 10, P.lime, 1, 1 - p);
    }
  }
  layer.hudCoins = hud;
}

function glitch(ctx: Ctx, layer: Layer, overlay: (() => void)[], t: number, time: number, animate: boolean): void {
  const arrived = t >= 1.2;
  layer.hudCoins = arrived ? PAYOUT : KEPT;
  layer.coins = PAYOUT;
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
  const grabbed = t >= 2.1;
  layer.coins = grabbed ? [...EARNED.slice(0, 3), null, null] : PAYOUT;
  layer.hudCoins = layer.coins;
  layer.lost = grabbed ? 4 : 0;
  layer.mood = grabbed ? 'shocked' : 'calm';
  const target = (coinCenter(3) + coinCenter(4)) / 2;
  let pose = toward(REST, { x: target, y: 120, open: 1.2 }, easeInOut(seg(t, 0.4, 1.2)));
  pose = toward(pose, { y: SLOT_Y + 3, open: 2 }, easeInOut(seg(t, 1.2, 1.8)));
  pose = toward(pose, { open: 1.1 }, seg(t, 1.8, 2.1));
  if (grabbed) pose = { ...toward(pose, { x: REST.x, y: REST.y }, easeInOut(seg(t, 2.1, 3))), carry: ['gold', 'dup'] };
  layer.claw = pose;
  overlay.push(() => {
    if (t > 0.4) drawLabel(ctx, 'NO LIMIT', pose.x, pose.y - 34, P.red);
  });
}

function yourTurn(ctx: Ctx, layer: Layer, overlay: (() => void)[], f: FrameState): void {
  layer.shield = 0;
  layer.caseBox = true;
  const armed: ClawPose = { ...REST, collar: 'armed' };
  layer.claw = armed;
  const attack = f.attack;
  if (!attack) {
    const blink = !f.animate || Math.floor(f.time * 2) % 2 === 0;
    if (blink) overlay.push(() => drawLabel(ctx, 'PICK AN ATTACK BELOW', W / 2, 108, P.cyan));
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
    pose = { ...pose, collar: after >= 0 && after < 1.5 ? 'blocked' : 'armed' };
    const impactX = pose.x;
    overlay.push(() => {
      drawSparks(ctx, impactX, SLOT_Y - 5, seg(after, 0, 0.6));
      if (after >= 0) drawLabel(ctx, 'BLOCKED', W / 2, 100, P.red, 2);
    });
  } else {
    const label = outcome.type === 'network' ? 'NO SIGNAL' : 'NOT REFUSED?';
    overlay.push(() => after >= 0 && drawLabel(ctx, label, W / 2, 100, P.amber, 2));
  }
  layer.claw = toward(pose, { x: REST.x, y: REST.y, open: REST.open }, easeOut(seg(after, 0.3, 1.2)));
}

function rightWay(ctx: Ctx, layer: Layer, overlay: (() => void)[], t: number): void {
  const taken = t >= 3.6;
  layer.coins = taken ? KEPT : PAYOUT;
  layer.hudCoins = layer.coins;
  layer.shield = 0;
  layer.caseBox = !taken;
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

const KEY_FROM = { x: TOWER_SCREEN_X + 40, y: 168 };
const KEY_TO = { x: SHREDDER.x + 6, y: SHREDDER.y - 20 };

function noBackDoor(ctx: Ctx, layer: Layer, overlay: (() => void)[], t: number): void {
  layer.coins = KEPT;
  layer.hudCoins = KEPT;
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
