// Every drawing in the comic, generated in code: no image files.
// The street is procedural (seeded), the sprites are text maps, the claw is drawn from primitives.
import { drawSprite, glow, line, neonText, rect, rng, scale2x, sprite, text, textWidth, type Ctx } from './pixel';

export const W = 480;
export const H = 270;
/** Bottom of the shopfronts, top of the sidewalk. */
const GROUND = 190;
/** Top of the wet road. */
const ROAD = 201;
/** Camera position once Kofi reaches the platform tower (scenes 2 to the end). */
export const CAM_STOP = 840;
/** Screen x of the tower's left edge when the camera has stopped. */
export const TOWER_SCREEN_X = 398;
const TOWER_X = CAM_STOP + TOWER_SCREEN_X;
const BOOM_LENGTH = 300;
const BOOM_Y = 26;

export const P = {
  sky0: '#06051a',
  sky1: '#0f0c31',
  sky2: '#1c1750',
  haze: '#3a2c80',
  far: '#120f36',
  farLit: '#4b3fa8',
  mid: '#1a1745',
  midEdge: '#2a2563',
  midLit: '#7465de',
  warm: '#ffb454',
  warmHi: '#ffe2a6',
  warmDim: '#b8642e',
  pink: '#ff3fa4',
  pinkHi: '#ff9bd2',
  cyan: '#3ff2ff',
  cyanDim: '#1b8fb4',
  violet: '#a467ff',
  lime: '#7dffb0',
  red: '#ff4a5a',
  amber: '#ffb020',
  walk: '#221f52',
  walkHi: '#433d98',
  road: '#0b0922',
  steel: '#9aa0cc',
  steelHi: '#dfe2fb',
  steelDk: '#4d5288',
  steelDeep: '#23224f',
  outline: '#0b0920',
  white: '#ffffff',
} as const;

// ---------------------------------------------------------------- sprites

const MOTO = scale2x(sprite(
  [
    '.....................kkkk...............',
    '....................khhhhk..............',
    '...................khhhvvvk.............',
    '...................kHhhvvck.............',
    '...................kHHkkkk..............',
    '.kkkkkkkkkk........kOOok................',
    '.kggggggggk.......kooooOk...............',
    '.kggggggggk......kooooOOOOok............',
    '.krrrrrrrrk.....kooooOk...kssk..........',
    '.kggggggggk....kooooOk...kbbbbbk........',
    '.kggggggggk...kooooOOk..kbbbbbbbbbk.....',
    '.kkkkkkkkkkdddkppppppkkkbbbbbbbbbbbk....',
    '...kBBBBBBBBBBBkppppppkbbbbbbbbbbbbbyyk.',
    '..kBccccccccccBBkpppkBBBBBBBBBBBBBBBBk..',
    '..kddddddddddddddkkkkddddddddddddddk....',
    '...kdddddddddddddddddddddddddddddddk....',
    '.....kCCCCCCk..........kCCCCCCk.........',
    '......kccccck...........kccccck.........',
  ],
  {
    k: P.outline, h: '#ecebff', H: '#a9a5e0', v: P.cyan, c: '#bffcff',
    o: '#ff8a3d', O: '#c4562a', s: '#7a4a2e', p: '#2b2860', g: '#2d2a6a', r: P.pink,
    b: '#c9c6ff', B: '#8d88d8', d: '#4a4590', C: P.cyanDim, y: '#fff1a8',
  },
));

const COIN_ROWS = ['..kkk..', '.khhhk.', 'khhyyyk', 'khyyydk', 'kyyyddk', '.kyddk.', '..kkk..'];
const MINI_ROWS = ['.kkk.', 'khyyk', 'kyyyk', 'kyydk', '.kkk.'];
export type CoinKind = 'gold' | 'dup';
const COIN_COLORS: Record<CoinKind, Record<string, string>> = {
  gold: { k: '#5a3a06', h: '#fff3b0', y: '#ffd24a', d: '#b97a12' },
  dup: { k: '#4a0b45', h: '#ffc2f2', y: '#ff4fd8', d: '#8e1f86' },
};
const COIN = { gold: sprite(COIN_ROWS, COIN_COLORS.gold), dup: sprite(COIN_ROWS, COIN_COLORS.dup) };
const MINI = { gold: sprite(MINI_ROWS, COIN_COLORS.gold), dup: sprite(MINI_ROWS, COIN_COLORS.dup) };
const COIN_SIZE = 7;
export const COIN_HEX: Record<CoinKind, string> = { gold: '#ffd24a', dup: '#ff4fd8' };

const KEY = sprite(
  [
    '.kkkkk..............',
    'khyyyyk.............',
    'ky...ykkkkkkkkkkkkk.',
    'ky...yyyyyyyyyyyyyyk',
    'ky...ykkkkkkkkkkkkkk',
    'kyyyyyk......kyk.kyk',
    '.kkkkk.......kkk.kkk',
  ],
  { k: '#5a3a06', h: '#fff3b0', y: '#ffd24a' },
);

// ---------------------------------------------------------------- city

const SIGNS = ['NOODLES', 'ARCADE', 'REPAIR', 'DUMPLING', 'KARAOKE', 'DELI', 'PAWN', 'LAUNDRY', 'TEA', 'BOOKS', 'NIGHT MART', 'PHO'];
const VERTICAL = ['BAR', 'HOTEL', 'SUSHI', '24H', 'OPEN', 'CAFE'];
const NEONS = [P.pink, P.cyan, P.violet, P.warm, P.lime];
const FACADES = ['#2b2866', '#332c6c', '#3a2d5c', '#283466', '#2f2a5e'];

/** Neon tubes flicker on a seeded schedule: mostly on, sometimes stuttering. */
function neonOn(seed: number, time: number, animate: boolean): boolean {
  if (!animate) return true;
  const r = rng(seed)();
  if (r > 0.3) return true;
  const phase = (time * (0.7 + r) + r * 10) % 4;
  return !(phase > 3.55 && phase < 3.7) && !(phase > 3.8 && phase < 3.86);
}

function drawSky(ctx: Ctx): void {
  const bands: [number, string][] = [[0, P.sky0], [40, '#0a0824'], [80, P.sky1], [120, '#151146'], [150, P.sky2]];
  for (const [y, color] of bands) rect(ctx, 0, y, W, GROUND - y, color);
  rect(ctx, 0, 110, W, 80, P.haze, 0.12);
  rect(ctx, 0, 140, W, 50, P.haze, 0.12);
  // Smog streaks.
  const r = rng(7);
  for (let i = 0; i < 8; i += 1) rect(ctx, r() * W, 20 + r() * 80, 40 + r() * 80, 2, '#2a2366', 0.35);
}

function drawFar(ctx: Ctx, camX: number, time: number, animate: boolean): void {
  const slot = 36;
  const off = camX * 0.2;
  for (let i = Math.floor(off / slot) - 1; i <= Math.floor((off + W) / slot) + 1; i += 1) {
    const r = rng(i * 131 + 3);
    const x = i * slot - off;
    const top = 50 + Math.floor(r() * 70);
    const w = slot - Math.floor(r() * 8);
    rect(ctx, x, top, w, GROUND - top, P.far);
    if (r() < 0.3) {
      // Spire with an aircraft light.
      rect(ctx, x + w / 2 - 1, top - 18, 2, 18, P.far);
      if (!animate || Math.floor(time * 1.3 + i) % 2 === 0) rect(ctx, x + w / 2 - 1, top - 20, 2, 2, P.red);
    }
    for (let wy = top + 4; wy < GROUND - 6; wy += 5) {
      for (let wx = x + 2; wx < x + w - 2; wx += 4) {
        if (r() < 0.12) rect(ctx, wx, wy, 1, 2, r() < 0.7 ? P.farLit : P.warmDim);
      }
    }
  }
  rect(ctx, 0, 150, W, 40, P.haze, 0.1);
}

function drawMid(ctx: Ctx, camX: number, time: number, animate: boolean): void {
  const slot = 92;
  const off = camX * 0.5;
  for (let i = Math.floor(off / slot) - 1; i <= Math.floor((off + W) / slot) + 1; i += 1) {
    const r = rng(i * 977 + 11);
    const x = Math.round(i * slot - off);
    const top = 8 + Math.floor(r() * 52);
    const w = slot - (r() < 0.5 ? 8 : 0);
    rect(ctx, x, top, w, GROUND - top, P.mid);
    rect(ctx, x, top, w, 2, P.midEdge);
    rect(ctx, x + w - 3, top, 3, GROUND - top, '#14123a');
    for (let wy = top + 8; wy < 150; wy += 9) {
      for (let wx = x + 5; wx < x + w - 8; wx += 8) {
        const lit = r();
        if (lit < 0.22) rect(ctx, wx, wy, 4, 5, lit < 0.15 ? P.midLit : P.warmDim, 0.85);
        else rect(ctx, wx, wy, 4, 5, '#15133c');
      }
    }
    if (r() < 0.45) {
      // Rooftop water tank.
      rect(ctx, x + 10, top - 12, 14, 9, '#16143c');
      rect(ctx, x + 12, top - 3, 2, 3, '#16143c');
      rect(ctx, x + 20, top - 3, 2, 3, '#16143c');
    }
    if (r() < 0.5) {
      rect(ctx, x + w - 16, top - 20, 1, 20, '#2d2870');
      if (!animate || Math.floor(time * 2 + i) % 3 !== 0) rect(ctx, x + w - 17, top - 21, 3, 2, P.red);
    }
    if (r() < 0.35) {
      // Holographic billboard.
      const bx = x + 14;
      const by = top + 16;
      const color = NEONS[Math.floor(r() * NEONS.length)]!;
      const on = neonOn(i * 31, time, animate);
      rect(ctx, bx, by, 30, 40, '#0d0b26');
      for (let k = 0; k < 6; k += 1) rect(ctx, bx + 3, by + 4 + k * 6, 24 - (k % 3) * 6, 3, color, on ? 0.55 : 0.15);
      glow(ctx, bx, by, 30, 40, color, on ? 0.1 : 0.03, 2);
      rect(ctx, bx, by, 30, 1, color, on ? 0.9 : 0.3);
      rect(ctx, bx, by + 39, 30, 1, color, on ? 0.9 : 0.3);
    }
  }
}

function drawWindow(ctx: Ctx, x: number, y: number, r: () => number): void {
  const roll = r();
  rect(ctx, x - 1, y - 1, 14, 16, '#151233');
  if (roll < 0.45) {
    rect(ctx, x, y, 12, 14, P.warm);
    rect(ctx, x, y + 8, 12, 6, P.warmDim);
    rect(ctx, x + 1, y + 1, 4, 3, P.warmHi, 0.8);
    glow(ctx, x, y, 12, 14, P.warm, 0.07, 2);
    if (r() < 0.5) {
      // Someone at home.
      rect(ctx, x + 6, y + 5, 3, 3, '#4a2418');
      rect(ctx, x + 5, y + 8, 5, 6, '#4a2418');
    } else if (r() < 0.5) {
      for (let k = 1; k < 14; k += 3) rect(ctx, x, y + k, 12, 1, P.warmDim, 0.7);
    }
  } else if (roll < 0.58) {
    rect(ctx, x, y, 12, 14, '#5d4bc4');
    rect(ctx, x, y + 9, 12, 5, '#3a2e8a');
    glow(ctx, x, y, 12, 14, P.violet, 0.05, 2);
  } else {
    rect(ctx, x, y, 12, 14, '#100e2a');
    rect(ctx, x + 2, y + 2, 1, 6, '#2b2766');
  }
  rect(ctx, x - 2, y + 14, 16, 2, '#3c3684');
  if (r() < 0.25) {
    // Air conditioner.
    rect(ctx, x + 2, y + 17, 9, 5, '#5a5f8f');
    rect(ctx, x + 3, y + 18, 7, 1, '#2f3160');
    rect(ctx, x + 3, y + 20, 7, 1, '#2f3160');
  }
}

function drawFireEscape(ctx: Ctx, x: number, w: number, top: number): void {
  const dark = '#0c0a22';
  for (let y = top + 24; y < 132; y += 24) {
    rect(ctx, x, y, w, 2, dark);
    rect(ctx, x, y - 6, w, 1, dark);
    for (let k = x; k < x + w; k += 4) rect(ctx, k, y - 6, 1, 6, dark);
    line(ctx, x + w - 3, y + 2, x + 4, y + 22, dark, 2);
    rect(ctx, x, y + 2, w, 1, '#3c3684', 0.5);
  }
}

function drawStorefront(ctx: Ctx, x: number, w: number, r: () => number, seed: number, time: number, animate: boolean): void {
  const neon = NEONS[Math.floor(r() * NEONS.length)]!;
  const label = SIGNS[Math.floor(r() * SIGNS.length)]!;
  const on = neonOn(seed, time, animate);
  // Sign board.
  rect(ctx, x + 6, 124, w - 12, 13, '#0d0b26');
  neonText(ctx, label, x + Math.round((w - textWidth(label)) / 2), 128, neon, on);
  // Awning.
  for (let k = 0; k < w; k += 4) rect(ctx, x + k, 139, 4, 8, k % 8 === 0 ? neon : '#1d1a4a', k % 8 === 0 ? 0.45 : 1);
  for (let k = 0; k < w; k += 4) rect(ctx, x + k + 1, 147, 2, 1, '#1d1a4a');
  // Display window.
  const winW = w - 34;
  rect(ctx, x + 6, 150, winW, 38, P.warmDim);
  rect(ctx, x + 6, 150, winW, 18, P.warm, 0.85);
  rect(ctx, x + 6, 150, winW, 3, P.warmHi, 0.7);
  glow(ctx, x + 6, 150, winW, 38, P.warm, 0.06, 3);
  for (let s = 158; s < 186; s += 9) rect(ctx, x + 8, s, winW - 4, 1, '#5a2c16', 0.7);
  for (let s = 0; s < winW - 10; s += 7) if (r() < 0.6) rect(ctx, x + 9 + s, 153 + Math.floor(r() * 3) * 9, 4, 4, NEONS[Math.floor(r() * 5)]!, 0.7);
  const people = Math.floor(r() * 3);
  for (let k = 0; k < people; k += 1) {
    const px = x + 12 + Math.floor(r() * (winW - 20));
    rect(ctx, px + 1, 165, 4, 4, '#2a1410');
    rect(ctx, px, 169, 6, 19, '#2a1410');
  }
  rect(ctx, x + 6, 186, winW, 2, '#120f30');
  // Door.
  const dx = x + w - 24;
  rect(ctx, dx - 1, 151, 16, 39, '#100e28');
  rect(ctx, dx, 152, 14, 38, r() < 0.5 ? '#1f1b4c' : P.warmDim);
  rect(ctx, dx + 3, 156, 8, 10, P.warm, 0.6);
  rect(ctx, dx + 11, 170, 2, 2, P.warmHi);
}

function drawNear(ctx: Ctx, camX: number, time: number, animate: boolean): void {
  const slot = 128;
  for (let i = Math.floor(camX / slot) - 1; i <= Math.floor((camX + W) / slot) + 1; i += 1) {
    const r = rng(i * 7919 + 13);
    const x = Math.round(i * slot - camX);
    const alley = r() < 0.3 ? 12 + Math.floor(r() * 10) : 0;
    const w = slot - alley;
    const top = 22 + Math.floor(r() * 56);
    const facade = FACADES[Math.floor(r() * FACADES.length)]!;
    rect(ctx, x, top, w, GROUND - top, facade);
    rect(ctx, x, top, w, 3, '#4a4396');
    rect(ctx, x, top + 3, w, 1, '#14123a');
    for (let y = top + 8; y < 122; y += 6) rect(ctx, x, y, w, 1, '#000000', 0.12);
    rect(ctx, x + w - 2, top, 2, GROUND - top, '#000000', 0.25);
    const cols = Math.floor((w - 10) / 24);
    for (let y = top + 10; y < 104; y += 26) {
      for (let c = 0; c < cols; c += 1) drawWindow(ctx, x + 8 + c * 24, y, r);
    }
    if (r() < 0.4) drawFireEscape(ctx, x + Math.floor(w / 2), Math.floor(w / 2) - 6, top);
    if (r() < 0.45) {
      const word = VERTICAL[Math.floor(r() * VERTICAL.length)]!;
      const color = NEONS[Math.floor(r() * NEONS.length)]!;
      const on = neonOn(i * 17 + 5, time, animate);
      const sy = top + 18;
      rect(ctx, x + 3, sy - 3, 9, word.length * 7 + 4, '#0d0b26');
      for (let k = 0; k < word.length; k += 1) neonText(ctx, word[k]!, x + 6, sy + k * 7, color, on);
    }
    drawStorefront(ctx, x, w, r, i * 53 + 1, time, animate);
    if (alley > 0) {
      rect(ctx, x + w, top + 30, alley, GROUND - top - 30, '#0a0920');
      rect(ctx, x + w + 2, 176, alley - 4, 14, '#20305a');
      rect(ctx, x + w + 2, 176, alley - 4, 2, '#35508a');
      glow(ctx, x + w + alley / 2 - 1, 150, 2, 2, P.cyan, 0.15, 3);
    }
  }
}

function drawLamps(ctx: Ctx, camX: number): void {
  const slot = 256;
  for (let i = Math.floor(camX / slot) - 1; i <= Math.floor((camX + W) / slot) + 1; i += 1) {
    const x = Math.round(i * slot + 60 - camX);
    rect(ctx, x, 112, 2, GROUND - 112 + 6, '#0c0a22');
    rect(ctx, x, 112, 10, 2, '#0c0a22');
    rect(ctx, x + 6, 114, 6, 2, P.warmHi);
    for (let k = 1; k <= 5; k += 1) rect(ctx, x + 6 - k * 3, 116 + k * 12, 6 + k * 6, 12, P.warm, 0.035);
  }
}

function drawSidewalk(ctx: Ctx, camX: number): void {
  rect(ctx, 0, GROUND, W, ROAD - GROUND, P.walk);
  rect(ctx, 0, GROUND, W, 1, P.walkHi);
  const off = Math.round(camX) % 16;
  for (let x = -off; x < W; x += 16) rect(ctx, x, GROUND + 1, 1, ROAD - GROUND - 2, '#1a1844');
  rect(ctx, 0, ROAD - 2, W, 2, '#4a4596');
}

/** The delivery platform's tower and the clawback boom that hangs over the street. */
function drawTower(ctx: Ctx, camX: number, time: number, animate: boolean): void {
  const tx = Math.round(TOWER_X - camX);
  if (tx > W + BOOM_LENGTH || tx + 92 < -BOOM_LENGTH) return;
  rect(ctx, tx, 0, 92, GROUND, '#0d0b2a');
  for (let x = tx + 4; x < tx + 90; x += 6) rect(ctx, x, 0, 1, GROUND, '#1d1a4e');
  for (let y = 6; y < 150; y += 8) rect(ctx, tx, y, 92, 1, '#16143e');
  const r = rng(404);
  for (let y = 46; y < 150; y += 8) if (r() < 0.35) rect(ctx, tx + 30, y + 2, 58, 4, P.cyanDim, 0.35);
  rect(ctx, tx, 0, 2, GROUND, P.cyan, 0.5);
  // Vertical brand sign.
  const on = neonOn(99, time, animate);
  rect(ctx, tx + 8, 46, 11, 9 * 7 + 6, '#07061a');
  'SWIFTLANE'.split('').forEach((ch, k) => neonText(ctx, ch, tx + 12, 50 + k * 7, P.pink, on));
  // Lobby.
  rect(ctx, tx + 24, 156, 60, 34, '#0f3d55');
  rect(ctx, tx + 24, 156, 60, 2, P.cyan);
  glow(ctx, tx + 24, 156, 60, 34, P.cyan, 0.08, 3);
  for (let x = tx + 34; x < tx + 84; x += 12) rect(ctx, x, 158, 1, 32, '#07263a');
  text(ctx, 'HQ', tx + 49, 164, P.cyan);
  // Boom.
  const left = tx - BOOM_LENGTH;
  rect(ctx, left, BOOM_Y, BOOM_LENGTH + 6, 2, P.steelDk);
  rect(ctx, left, BOOM_Y, BOOM_LENGTH + 6, 1, P.steel);
  rect(ctx, left, BOOM_Y + 8, BOOM_LENGTH + 6, 2, P.steelDk);
  for (let x = left; x < tx; x += 8) line(ctx, x, BOOM_Y + 2, x + 4, BOOM_Y + 7, P.steelDeep);
  for (let x = tx - 28; x < tx; x += 4) rect(ctx, x, BOOM_Y + 2, 2, 6, x % 8 === 0 ? '#ffcc33' : '#1a1830');
  rect(ctx, tx - 4, BOOM_Y - 6, 10, 22, P.steelDk);
  rect(ctx, left - 2, BOOM_Y - 2, 4, 14, P.steelDk);
  if (!animate || Math.floor(time * 2) % 2 === 0) rect(ctx, left - 1, BOOM_Y - 4, 2, 2, P.red);
}

/** Everything above the road, drawn into `buf` so the road can reflect it. */
export function drawStreet(buf: Ctx, camX: number, time: number, animate: boolean): void {
  drawSky(buf);
  drawFar(buf, camX, time, animate);
  drawMid(buf, camX, time, animate);
  drawNear(buf, camX, time, animate);
  drawLamps(buf, camX);
  drawSidewalk(buf, camX);
  drawTower(buf, camX, time, animate);
}

/** Wet asphalt: a wobbling, fading mirror of the street above. */
export function drawRoad(ctx: Ctx, src: HTMLCanvasElement, time: number, animate: boolean): void {
  rect(ctx, 0, ROAD, W, H - ROAD, P.road);
  for (let y = ROAD; y < H; y += 1) {
    const d = y - ROAD;
    const from = ROAD - 1 - Math.floor(d * 1.2);
    if (from < 0) break;
    const wobble = animate ? Math.round(Math.sin(y * 0.8 + time * 2.4) * 1.3) : 0;
    ctx.globalAlpha = 0.27 - d * 0.003;
    ctx.drawImage(src, 0, from, W, 1, wobble, y, W, 1);
  }
  ctx.globalAlpha = 1;
  for (let x = 8; x < W; x += 34) rect(ctx, x, 244, 16, 1, '#5a54b0', 0.35);
  const r = rng(77);
  for (let k = 0; k < 14; k += 1) rect(ctx, r() * W, ROAD + 4 + r() * 60, 6 + r() * 20, 1, '#8b84ff', 0.12);
}

// ---------------------------------------------------------------- Kofi

/** Kofi on the hover-moto, with thruster glow and his reflection in the wet road. */
export function drawKofi(ctx: Ctx, x: number, y: number, time: number, speed: number, animate: boolean): void {
  const bob = animate ? Math.round(Math.sin(time * 4) * 1) : 0;
  const ky = y + bob;
  // Light trails while riding.
  if (speed > 0.05) {
    for (let k = 0; k < 3; k += 1) {
      rect(ctx, x - 70 * speed - k * 8, ky + 22 + k * 2, 70 * speed, 1, k === 1 ? P.pink : P.cyan, 0.5 - k * 0.12);
    }
  }
  // Headlight beam.
  for (let k = 1; k <= 6; k += 1) rect(ctx, x + 78 + (k - 1) * 7, ky + 25 - k * 2, 7, 2 + k * 4, '#fff1a8', 0.05);
  // Thrusters.
  const flicker = animate ? (Math.floor(time * 20) % 2) : 0;
  for (const tx of [x + 12, x + 50]) {
    rect(ctx, tx, ky + 36, 14, 2 + flicker, P.cyan, 0.8);
    rect(ctx, tx - 3, ky + 38, 20, 4, P.cyan, 0.18);
    rect(ctx, tx - 6, ky + 42, 26, 4, P.cyan, 0.08);
  }
  // Reflection on the wet road.
  drawSprite(ctx, MOTO, x, ky + 46, { flipY: true, alpha: 0.18 });
  rect(ctx, x + 4, ky + 44, MOTO.w - 12, 2, P.cyan, 0.16);
  drawSprite(ctx, MOTO, x, ky);
}

export type Mood = 'calm' | 'shocked' | 'happy';

function drawFace(ctx: Ctx, x: number, y: number, mood: Mood, look: { skin: string; shade: string; hair: string; top: string; glasses?: boolean }): void {
  rect(ctx, x + 5, y + 20, 18, 8, look.top);
  rect(ctx, x + 11, y + 19, 6, 2, look.shade);
  rect(ctx, x + 9, y + 7, 10, 13, look.skin);
  rect(ctx, x + 18, y + 9, 1, 10, look.shade);
  rect(ctx, x + 10, y + 19, 8, 1, look.shade);
  rect(ctx, x + 9, y + 4, 10, 4, look.hair);
  rect(ctx, x + 8, y + 5, 12, 3, look.hair);
  rect(ctx, x + 8, y + 8, 1, 5, look.hair);
  rect(ctx, x + 19, y + 8, 1, 4, look.hair);
  const dark = '#1a0d08';
  if (mood === 'happy') {
    for (const ex of [x + 10, x + 15]) {
      rect(ctx, ex, y + 12, 1, 1, dark);
      rect(ctx, ex + 1, y + 11, 1, 1, dark);
      rect(ctx, ex + 2, y + 12, 1, 1, dark);
    }
    rect(ctx, x + 11, y + 16, 1, 1, dark);
    rect(ctx, x + 12, y + 17, 4, 1, dark);
    rect(ctx, x + 16, y + 16, 1, 1, dark);
  } else if (mood === 'shocked') {
    for (const ex of [x + 10, x + 15]) {
      rect(ctx, ex, y + 11, 3, 3, '#f2f0ff');
      rect(ctx, ex + 1, y + 12, 1, 1, dark);
      rect(ctx, ex, y + 9, 3, 1, look.hair);
    }
    rect(ctx, x + 13, y + 16, 2, 3, dark);
  } else {
    for (const ex of [x + 10, x + 15]) {
      rect(ctx, ex, y + 12, 3, 1, '#f2f0ff');
      rect(ctx, ex + 1, y + 12, 1, 1, dark);
      rect(ctx, ex, y + 10, 3, 1, look.hair);
    }
    rect(ctx, x + 12, y + 17, 4, 1, dark);
  }
  rect(ctx, x + 13, y + 14, 1, 2, look.shade);
  if (look.glasses) {
    rect(ctx, x + 9, y + 11, 5, 1, '#e8e6ff');
    rect(ctx, x + 14, y + 11, 5, 1, '#e8e6ff');
  }
}

const KOFI_LOOK = { skin: '#7a4a2e', shade: '#5a331d', hair: '#17122e', top: '#ff8a3d' };

// ---------------------------------------------------------------- coins and wallet

export function drawCoin(ctx: Ctx, kind: CoinKind, x: number, y: number, shine = 0): void {
  if (shine > 0) glow(ctx, x, y, COIN_SIZE, COIN_SIZE, COIN_HEX[kind], 0.12 * shine, 2);
  drawSprite(ctx, COIN[kind], x, y);
}

const WALLET = { x: 176, y: 146, w: 72, h: 25 };
export const slotX = (i: number): number => WALLET.x + 6 + i * 13;
export const SLOT_Y = WALLET.y + 12;

/** Kofi's wallet, projected above the moto as a hologram. `appear` wipes it in from the top. */
export function drawWallet(ctx: Ctx, coins: readonly (CoinKind | null)[], appear: number, time: number, animate: boolean): void {
  if (appear <= 0) return;
  const h = Math.round(WALLET.h * appear);
  // Projection beam from the moto's dash.
  ctx.globalAlpha = 0.07;
  ctx.fillStyle = P.cyan;
  const dashY = 222;
  for (let y = WALLET.y + WALLET.h; y < dashY; y += 1) {
    const p = (y - WALLET.y - WALLET.h) / (dashY - WALLET.y - WALLET.h);
    const half = Math.round(36 - p * 32);
    ctx.fillRect(WALLET.x + WALLET.w / 2 + p * 16 - half, y, half * 2, 1);
  }
  ctx.globalAlpha = 1;
  rect(ctx, WALLET.x, WALLET.y, WALLET.w, h, '#061226', 0.78);
  rect(ctx, WALLET.x, WALLET.y, WALLET.w, 1, P.cyan);
  rect(ctx, WALLET.x, WALLET.y + h - 1, WALLET.w, 1, P.cyan, 0.7);
  rect(ctx, WALLET.x, WALLET.y, 1, h, P.cyan, 0.7);
  rect(ctx, WALLET.x + WALLET.w - 1, WALLET.y, 1, h, P.cyan, 0.7);
  if (appear < 1) return;
  text(ctx, 'WALLET', WALLET.x + 5, WALLET.y + 4, P.cyan, 1, 0.8);
  coins.forEach((kind, i) => {
    if (kind) drawCoin(ctx, kind, slotX(i), SLOT_Y, kind === 'dup' ? 1 : 0.5);
  });
  // Hologram scanline.
  const sweep = animate ? WALLET.y + ((time * 14) % WALLET.h) : -10;
  rect(ctx, WALLET.x, sweep, WALLET.w, 1, P.cyan, 0.18);
}

/** ClawCap's shield over the coins Kofi earned, and the dashed case around the duplicate. */
export function drawShield(ctx: Ctx, flash: number, time: number, animate: boolean): void {
  const x0 = slotX(0) - 3;
  const x1 = slotX(3) + COIN_SIZE + 3;
  const y0 = SLOT_Y - 5;
  const pulse = animate ? 0.06 * Math.sin(time * 3) : 0;
  ctx.globalAlpha = 0.18 + pulse + flash * 0.5;
  ctx.fillStyle = flash > 0.3 ? P.white : P.cyan;
  for (let y = y0 + 2; y < SLOT_Y + COIN_SIZE + 2; y += 1) {
    for (let x = x0 + ((y & 1) === 0 ? 0 : 1); x < x1; x += 2) ctx.fillRect(x, y, 1, 1);
  }
  ctx.globalAlpha = 1;
  rect(ctx, x0 + 3, y0, x1 - x0 - 6, 1, P.cyan, 0.9);
  rect(ctx, x0 + 1, y0 + 1, 2, 1, P.cyan, 0.9);
  rect(ctx, x1 - 3, y0 + 1, 2, 1, P.cyan, 0.9);
  rect(ctx, x0, y0 + 2, 1, SLOT_Y + COIN_SIZE - y0, P.cyan, 0.9);
  rect(ctx, x1 - 1, y0 + 2, 1, SLOT_Y + COIN_SIZE - y0, P.cyan, 0.9);
  if (flash > 0) glow(ctx, x0, y0, x1 - x0, SLOT_Y + COIN_SIZE + 2 - y0, P.cyan, 0.25 * flash, 3);
}

export function drawCaseBox(ctx: Ctx, exhausted = false): void {
  const x0 = slotX(4) - 2;
  const y0 = SLOT_Y - 3;
  const color = exhausted ? P.cyanDim : P.cyan;
  const alpha = exhausted ? 0.65 : 1;
  for (let k = 0; k < 12; k += 2) {
    rect(ctx, x0 + k, y0, 1, 1, color, alpha);
    rect(ctx, x0 + k, y0 + 12, 1, 1, color, alpha);
    rect(ctx, x0, y0 + k, 1, 1, color, alpha);
    rect(ctx, x0 + 11, y0 + k, 1, 1, color, alpha);
  }
  if (exhausted) {
    text(ctx, '0', slotX(4) + 2, SLOT_Y + 1, P.cyanDim, 1, 0.9);
  }
}

// ---------------------------------------------------------------- claw

type CollarState = 'none' | 'armed' | 'approved' | 'blocked';

export interface ClawPose {
  x: number;
  /** Where the prong tips meet. */
  y: number;
  /** 0 = closed, 1 = open around one coin, larger = wider. */
  open: number;
  collar: CollarState;
  /** Quorum shown on the collar, e.g. "2/2". */
  quorum?: string;
  carry?: readonly CoinKind[];
}

export function drawClaw(ctx: Ctx, pose: ClawPose, time: number, animate: boolean): void {
  const x = Math.round(pose.x);
  const y = Math.round(pose.y);
  const hubTop = y - 14;
  // Trolley on the boom.
  rect(ctx, x - 9, BOOM_Y + 10, 18, 7, P.steelDk);
  rect(ctx, x - 9, BOOM_Y + 10, 18, 1, P.steel);
  rect(ctx, x - 7, BOOM_Y + 8, 3, 2, P.steelDeep);
  rect(ctx, x + 4, BOOM_Y + 8, 3, 2, P.steelDeep);
  rect(ctx, x - 1, BOOM_Y + 13, 3, 2, P.red);
  glow(ctx, x - 1, BOOM_Y + 13, 3, 2, P.red, 0.2, 1);
  // Telescopic arm.
  for (let ay = BOOM_Y + 17; ay < hubTop; ay += 1) {
    const ring = (ay - BOOM_Y) % 7 === 0;
    rect(ctx, x - (ring ? 3 : 2), ay, ring ? 7 : 5, 1, ring ? P.steelDeep : P.steelDk);
    if (!ring) rect(ctx, x - 2, ay, 1, 1, P.steel);
  }
  // Hub.
  rect(ctx, x - 7, hubTop, 15, 7, P.steel);
  rect(ctx, x - 7, hubTop, 15, 1, P.steelHi);
  rect(ctx, x - 7, hubTop + 6, 15, 1, P.steelDeep);
  rect(ctx, x - 1, hubTop + 2, 3, 3, P.red);
  // Prongs.
  const spread = 2 + 4 * pose.open;
  for (const side of [-1, 1]) {
    const elbowX = x + side * (4 + 4 * pose.open);
    const tipX = x + side * spread;
    line(ctx, x + side * 5, hubTop + 7, elbowX, y - 4, P.steelDk, 2);
    line(ctx, elbowX, y - 4, tipX, y + 3, P.steelDk, 2);
    line(ctx, x + side * 5, hubTop + 7, elbowX, y - 4, P.steel, 1);
    rect(ctx, tipX - (side > 0 ? 2 : -1), y + 3, 2, 1, P.steelHi);
  }
  // Carried coins sit between the prongs.
  (pose.carry ?? []).forEach((kind, i, all) => {
    const cx = x - Math.round((all.length * 9 - 2) / 2) + i * 9;
    drawCoin(ctx, kind, cx, y - 3, 1);
  });
  // ClawCap collar: a holographic limiter clamped on the arm.
  if (pose.collar !== 'none') {
    const color = pose.collar === 'approved' ? P.lime : pose.collar === 'blocked' ? P.red : P.cyan;
    const cy = hubTop - 9;
    const blink = animate && pose.collar === 'blocked' ? Math.floor(time * 12) % 2 === 0 : true;
    glow(ctx, x - 9, cy, 19, 6, color, 0.16, 2);
    rect(ctx, x - 9, cy, 19, 6, '#04121f', 0.85);
    rect(ctx, x - 9, cy, 19, 1, color);
    rect(ctx, x - 9, cy + 5, 19, 1, color);
    rect(ctx, x - 9, cy, 1, 6, color);
    rect(ctx, x + 9, cy, 1, 6, color);
    if (blink) text(ctx, pose.quorum ?? 'CAP', x - Math.floor(textWidth(pose.quorum ?? 'CAP') / 2), cy + 1, color);
    text(ctx, 'CLAWCAP', x + 12, cy + 1, color, 1, 0.8);
  }
}

export function drawSparks(ctx: Ctx, x: number, y: number, p: number): void {
  if (p <= 0 || p >= 1) return;
  const r = rng(9);
  for (let k = 0; k < 14; k += 1) {
    const a = Math.PI + r() * Math.PI;
    const len = 4 + r() * 14;
    const d = p * len;
    const sx = x + Math.cos(a) * d;
    const sy = y + Math.sin(a) * d * 0.8;
    rect(ctx, sx, sy, 1, 1, k % 3 === 0 ? P.white : P.cyan, 1 - p);
    rect(ctx, sx - Math.cos(a) * 2, sy - Math.sin(a) * 2, 1, 1, P.cyan, (1 - p) * 0.5);
  }
}

/** A coin dissolving into pixels: the burn. */
export function drawBurn(ctx: Ctx, x: number, y: number, p: number): void {
  if (p <= 0 || p >= 1) return;
  const r = rng(21);
  for (let k = 0; k < 26; k += 1) {
    const a = r() * Math.PI * 2;
    const d = p * (6 + r() * 16);
    const color = k % 4 === 0 ? P.white : k % 2 === 0 ? COIN_HEX.dup : '#8e1f86';
    rect(ctx, x + Math.cos(a) * d, y + Math.sin(a) * d - p * 10, 1 + (k % 2), 1, color, 1 - p);
  }
}

// ---------------------------------------------------------------- props

/** A comic inset: one officer turning their key. `turn` goes 0 → 1. */
export function drawOfficer(ctx: Ctx, x: number, y: number, name: string, look: { skin: string; shade: string; hair: string; top: string; glasses?: boolean }, turn: number, appear: number): void {
  if (appear <= 0) return;
  const w = 74;
  const h = Math.round(44 * appear);
  rect(ctx, x + 2, y + 2, w, h, '#000000', 0.45);
  rect(ctx, x, y, w, h, '#100d2c');
  rect(ctx, x, y, w, 1, P.white);
  rect(ctx, x, y + h - 1, w, 1, P.white);
  rect(ctx, x, y, 1, h, P.white);
  rect(ctx, x + w - 1, y, 1, h, P.white);
  if (appear < 1) return;
  text(ctx, name, x + 4, y + 4, P.white);
  drawFace(ctx, x + 2, y + 13, turn >= 1 ? 'happy' : 'calm', look);
  // Key console.
  const kx = x + 40;
  const ky = y + 16;
  rect(ctx, kx, ky, 28, 22, '#2a2760');
  rect(ctx, kx, ky, 28, 1, P.steel);
  rect(ctx, kx + 11, ky + 8, 6, 6, P.outline);
  if (turn < 0.5) {
    rect(ctx, kx + 4, ky + 10, 20, 2, '#ffd24a');
    rect(ctx, kx + 2, ky + 9, 4, 4, '#ffd24a');
  } else {
    rect(ctx, kx + 13, ky + 2, 2, 18, '#ffd24a');
    rect(ctx, kx + 12, ky + 1, 4, 4, '#ffd24a');
  }
  const lamp = turn >= 1 ? P.lime : P.red;
  rect(ctx, kx + 22, ky + 3, 3, 3, lamp);
  glow(ctx, kx + 22, ky + 3, 3, 3, lamp, 0.25, 1);
}

export const FINANCE_LOOK = { skin: '#c58c5c', shade: '#9a6a42', hair: '#3b2414', top: '#2aa198' };
export const COMPLIANCE_LOOK = { skin: '#e0b48c', shade: '#b98c66', hair: '#a99ad8', top: '#7d4fd8', glasses: true };

export function drawKey(ctx: Ctx, x: number, y: number, clipBottom = H): void {
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, W, clipBottom);
  ctx.clip();
  glow(ctx, x, y, KEY.w * 2, KEY.h * 2, '#ffd24a', 0.12, 2);
  drawSprite(ctx, KEY, x, y, { scale: 2 });
  ctx.restore();
}

export const SHREDDER = { x: 270, y: 160, w: 52, h: 30 };

export function drawShredder(ctx: Ctx, strips: number, running: boolean, time: number, animate: boolean): void {
  const { x, y, w, h } = SHREDDER;
  const shake = running && animate ? (Math.floor(time * 30) % 2) : 0;
  rect(ctx, x + shake, y, w, h, '#3a3f6e');
  rect(ctx, x + shake, y, w, 2, P.steel);
  rect(ctx, x + 4 + shake, y - 2, w - 8, 3, P.outline);
  for (let k = 0; k < w; k += 6) rect(ctx, x + k + shake, y + 8, 3, 4, k % 12 === 0 ? '#ffcc33' : '#1a1830');
  rect(ctx, x + 6 + shake, y + 20, w - 12, 2, P.outline);
  text(ctx, 'SHRED', x + 7 + shake, y + 14, P.white, 1, 0.8);
  rect(ctx, x + w - 8, y + 4, 3, 3, running ? P.lime : P.red);
  // Shredded strips falling and piling up.
  const r = rng(5);
  for (let k = 0; k < Math.floor(strips * 18); k += 1) {
    const sx = x + 8 + Math.floor(r() * (w - 16));
    rect(ctx, sx, y + h - 3 - Math.floor(r() * 4), 1, 3, '#ffd24a', 0.9);
  }
  if (running && animate) {
    for (let k = 0; k < 5; k += 1) {
      const fall = (time * 30 + k * 7) % 8;
      rect(ctx, x + 10 + k * 8, y + 22 + fall, 1, 3, '#ffd24a');
    }
  }
}

// ---------------------------------------------------------------- HUD and finish

export function drawHud(ctx: Ctx, opts: { coins: readonly (CoinKind | null)[]; lost: number; mood: Mood; objective: string; time: number; animate: boolean }): void {
  const { coins, lost, mood, objective, time, animate } = opts;
  // Portrait.
  rect(ctx, 5, 5, 30, 30, '#000000', 0.5);
  rect(ctx, 6, 6, 28, 28, '#120f30');
  for (let y = 7; y < 34; y += 2) rect(ctx, 6, y, 28, 1, '#1c1846');
  drawFace(ctx, 6, 6, mood, KOFI_LOOK);
  rect(ctx, 26, 18, 2, 3, P.cyan);
  for (const [x, y, w, h] of [[5, 5, 30, 1], [5, 34, 30, 1], [5, 5, 1, 30], [34, 5, 1, 30]] as const) rect(ctx, x, y, w, h, P.cyan);
  rect(ctx, 5, 5, 4, 2, P.pink);
  rect(ctx, 31, 33, 4, 2, P.pink);
  // Name and wallet.
  text(ctx, 'KOFI', 40, 7, P.white);
  text(ctx, 'COURIER', 58, 7, P.cyanDim);
  rect(ctx, 40, 14, 56, 1, P.cyanDim);
  coins.forEach((kind, i) => {
    const x = 40 + i * 8;
    rect(ctx, x, 18, 7, 7, '#120f30');
    if (kind) drawSprite(ctx, MINI[kind], x + 1, 19);
  });
  if (lost > 0) {
    rect(ctx, 40 + lost * 8 - 8, 18, 7, 7, P.red, 0.6);
    text(ctx, 'LOST', 82, 27, P.red, 1, 0.9);
  }
  text(ctx, 'WALLET', 40, 27, P.cyanDim);
  // Objective.
  const label = 'OBJECTIVE';
  text(ctx, label, W - 6 - textWidth(label), 7, P.cyanDim);
  rect(ctx, W - 6 - textWidth(objective) - 6, 14, textWidth(objective) + 6, 1, P.cyanDim);
  text(ctx, objective, W - 6 - textWidth(objective), 18, P.white);
  rect(ctx, W - 6 - textWidth(objective) - 5, 18, 2, 5, P.pink);
  // Network chip.
  const chip = 'STELLAR TESTNET';
  const cw = textWidth(chip) + 14;
  rect(ctx, W - cw - 6, H - 15, cw, 10, '#04121f', 0.85);
  rect(ctx, W - cw - 6, H - 15, cw, 1, P.lime, 0.8);
  if (!animate || Math.floor(time * 1.5) % 2 === 0) rect(ctx, W - cw - 2, H - 12, 3, 3, P.lime);
  text(ctx, chip, W - cw + 4, H - 12, P.lime);
}

/** Payroll notification, with an RGB-split glitch. */
export function drawNotice(ctx: Ctx, appear: number, glitch: boolean): void {
  if (appear <= 0) return;
  const msg = 'PAYOUT RECEIVED  ×2';
  const w = textWidth(msg) + 16;
  const x = Math.round((W - w) / 2);
  const y = 8 - Math.round((1 - appear) * 20);
  rect(ctx, x, y, w, 15, '#1a0620', 0.9);
  rect(ctx, x, y, w, 1, COIN_HEX.dup);
  rect(ctx, x, y + 14, w, 1, COIN_HEX.dup);
  if (glitch) {
    text(ctx, msg, x + 7, y + 5, P.cyan, 1, 0.8);
    text(ctx, msg, x + 9, y + 5, P.red, 1, 0.8);
  }
  text(ctx, msg, x + 8, y + 5, P.white);
}

export function drawLabel(ctx: Ctx, str: string, cx: number, y: number, color: string, scale = 1, alpha = 1): void {
  const w = textWidth(str, scale);
  rect(ctx, cx - w / 2 - 3, y - 3, w + 6, 5 * scale + 6, '#06051a', 0.75 * alpha);
  text(ctx, str, cx - w / 2, y, color, scale, alpha);
}

export function drawTitle(ctx: Ctx, p: number): void {
  if (p <= 0) return;
  const title = 'CLAWCAP';
  const w = textWidth(title, 4);
  const x = Math.round((W - w) / 2);
  rect(ctx, x - 12, 52, w + 24, 50, '#06051a', 0.7 * p);
  text(ctx, title, x + 2, 62, P.pink, 4, 0.8 * p);
  text(ctx, title, x, 60, P.cyan, 4, p);
  const sub = 'CLAWBACK WITH A HARD CAP';
  text(ctx, sub, Math.round((W - textWidth(sub)) / 2), 88, P.white, 1, p);
}

export function drawRain(ctx: Ctx, time: number, animate: boolean): void {
  const r = rng(3);
  for (let k = 0; k < 150; k += 1) {
    const sx = r() * W;
    const sy = r() * H;
    const sp = 180 + r() * 140;
    const t = animate ? time : 0;
    const y = (sy + t * sp) % H;
    const x = (sx - t * sp * 0.25 + W * 4) % W;
    rect(ctx, x, y, 1, 3, '#a9b8ff', 0.28);
    rect(ctx, x - 1, y + 3, 1, 1, '#a9b8ff', 0.18);
  }
  if (!animate) return;
  for (let k = 0; k < 18; k += 1) {
    const phase = (time * 2 + r()) % 1;
    const sx = r() * W;
    const sy = ROAD + 6 + r() * 60;
    if (phase < 0.25) {
      rect(ctx, sx - 1, sy, 1, 1, '#c8d2ff', 0.5);
      rect(ctx, sx + 1, sy, 1, 1, '#c8d2ff', 0.5);
      rect(ctx, sx, sy - 1, 1, 1, '#c8d2ff', 0.4);
    }
  }
}

let vignette: CanvasGradient | null = null;

export function drawScreenFx(ctx: Ctx): void {
  for (let y = 0; y < H; y += 2) rect(ctx, 0, y, W, 1, '#000000', 0.06);
  vignette ??= (() => {
    const g = ctx.createRadialGradient(W / 2, H / 2, H * 0.45, W / 2, H / 2, W * 0.62);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, 'rgba(3,2,14,0.55)');
    return g;
  })();
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, W, H);
}
