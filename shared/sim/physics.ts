import type { Fx } from '../types';
import type { SimConfig } from '../config';
import { FX_ONE, toFx } from '../config';
import {
  FX_TWO_PI, abs, add, clamp, cos, div, mul, neg, sin, sqrt, sub,
} from '../fixed';
import type { Stage } from './stage';
import type { Character, InputFrame, SimState } from './state';
import { BTN_JUMP, NEUTRAL_INPUT } from './state';
import type { LocomotionParams } from './locomotion';
import {
  DEFAULT_LOCOMOTION_PARAMS, hasFootContact, stepLegs, supportSurface,
} from './locomotion';

/**
 * Physics_Engine (Req 4.1-4.6, 7.2-7.4).
 *
 * All arithmetic is Q16.16 fixed-point from `fixed.ts` (no Math.sin/cos, no float
 * accumulation). Coordinates: x grows right, y grows DOWN (gravity adds to vy), so a
 * jump is a negative vy and `moveY > 0` means "down".
 *
 * `stepPhysics` handles motion and collision only. It does not advance `frame`,
 * does not touch `lastInput`, and does not decrement combat timers (hitstun,
 * knockdown, invulnerability); those belong to the combat phase and `step()`.
 * `inputs[i]` belongs to `state.characters[i]`; a missing entry is neutral.
 *
 * Phase order per call: (1) per-body input, gravity, friction, rotation and
 * integration; (2) body-body broadphase and resolution; (3) ground, wall and
 * one-way platform collision.
 */

/** Tuning that is physics-specific and not part of the shared `SimConfig`. */
export interface PhysicsParams {
  /** Ground horizontal acceleration at full stick deflection. */
  moveAccel: Fx;
  /** Airborne horizontal acceleration at full stick deflection. */
  airAccel: Fx;
  /** Horizontal speed that input alone can reach. */
  runSpeed: Fx;
  /** Upward speed of a ground jump (applied as negative vy). */
  jumpSpeed: Fx;
  /** Upward speed of an air jump. */
  airJumpSpeed: Fx;
  /** Air jumps restored on ground contact. */
  maxAirJumps: number;
  /** Per-axis speed cap for every body. */
  maxSpeed: Fx;
  /** Body-body restitution, 0..1. */
  bodyRestitution: Fx;
  /** Ellipse restoring torque gain. */
  torqueK: Fx;
  /** Per-frame angular velocity retention. */
  angDamp: Fx;
  /** `moveY` above this drops through a one-way platform. */
  dropThroughMoveY: number;
  /** Body-body resolution passes. */
  collisionPasses: number;
}

export const DEFAULT_PHYSICS_PARAMS: Readonly<PhysicsParams> = Object.freeze({
  moveAccel: toFx(0.6),
  airAccel: toFx(0.4),
  runSpeed: toFx(8),
  jumpSpeed: toFx(11),
  airJumpSpeed: toFx(10),
  maxAirJumps: 1,
  maxSpeed: toFx(40),
  bodyRestitution: toFx(0.3),
  torqueK: toFx(0.02),
  angDamp: toFx(0.9),
  dropThroughMoveY: 64,
  collisionPasses: 2,
});

/** Extra separation (raw Fx units) so rounding never leaves bodies overlapping. */
const SEPARATION_MARGIN = 16;

const FX_HALF_PERIOD: Fx = FX_TWO_PI >> 1; // ellipse symmetry period (pi)

export function cloneCharacter(c: Character): Character {
  return {
    ...c,
    pos: { x: c.pos.x, y: c.pos.y },
    vel: { x: c.vel.x, y: c.vel.y },
    shape: { ...c.shape },
    attack: c.attack ? { ...c.attack } : null,
    combo: c.combo ? { ...c.combo } : null,
    lastInput: { ...c.lastInput },
    legs: { ...c.legs, legA: { ...c.legs.legA }, legB: { ...c.legs.legB } },
  };
}

/** Bodies that take part in physics. */
const isActive = (c: Character): boolean => c.mode !== 'Dead' && c.mode !== 'Respawning';

/** Largest half-extent of the shape (bounding radius). */
export function boundingRadius(c: Character): Fx {
  return c.shape.kind === 'circle' ? c.shape.r : c.shape.rx > c.shape.ry ? c.shape.rx : c.shape.ry;
}

/** Half-extents of the rotated shape along the world axes. */
export function bodyExtents(c: Character): { hw: Fx; hh: Fx } {
  if (c.shape.kind === 'circle') return { hw: c.shape.r, hh: c.shape.r };
  const s2 = mul(sin(c.angle), sin(c.angle));
  const c2 = mul(cos(c.angle), cos(c.angle));
  const rx2 = mul(c.shape.rx, c.shape.rx);
  const ry2 = mul(c.shape.ry, c.shape.ry);
  return {
    hw: sqrt(add(mul(rx2, c2), mul(ry2, s2))),
    hh: sqrt(add(mul(rx2, s2), mul(ry2, c2))),
  };
}

/** Support distance of the body along the unit direction (nx, ny). */
export function support(c: Character, nx: Fx, ny: Fx, cs: Fx, sn: Fx): Fx {
  if (c.shape.kind === 'circle') return c.shape.r;
  const ux = add(mul(nx, cs), mul(ny, sn));
  const uy = sub(mul(ny, cs), mul(nx, sn));
  const rx2 = mul(c.shape.rx, c.shape.rx);
  const ry2 = mul(c.shape.ry, c.shape.ry);
  return sqrt(add(mul(rx2, mul(ux, ux)), mul(ry2, mul(uy, uy))));
}

function massOf(c: Character): Fx {
  const m = c.shape.kind === 'circle' ? mul(c.shape.r, c.shape.r) : mul(c.shape.rx, c.shape.ry);
  return m > 0 ? m : 1;
}

interface Contact {
  nx: Fx;
  ny: Fx;
  /** Penetration depth along the normal; > 0 means overlapping. */
  pen: Fx;
}

/** Overlap test used by both detection and resolution. Normal points from a to b. */
function contactOf(a: Character, b: Character): Contact | null {
  const dx = sub(b.pos.x, a.pos.x);
  const dy = sub(b.pos.y, a.pos.y);
  const bound = add(boundingRadius(a), boundingRadius(b));
  if (abs(dx) >= bound || abs(dy) >= bound) return null;
  const dist = sqrt(add(mul(dx, dx), mul(dy, dy)));
  let nx: Fx;
  let ny: Fx;
  if (dist === 0) {
    nx = FX_ONE;
    ny = 0;
  } else {
    nx = div(dx, dist);
    ny = div(dy, dist);
  }
  const reach = add(
    support(a, nx, ny, cos(a.angle), sin(a.angle)),
    support(b, nx, ny, cos(b.angle), sin(b.angle)),
  );
  if (dist >= reach) return null;
  return { nx, ny, pen: sub(reach, dist) };
}

/** True when the two bodies overlap (circle and ellipse support-distance test). */
export function bodiesOverlap(a: Character, b: Character): boolean {
  return contactOf(a, b) !== null;
}

function resolvePair(a: Character, b: Character, restitution: Fx): void {
  const ct = contactOf(a, b);
  if (!ct) return;
  const mA = massOf(a);
  const mB = massOf(b);
  const total = add(mA, mB);
  const shareA = div(mB, total); // lighter body moves more
  const shareB = div(mA, total);

  // Positional separation.
  const push = add(ct.pen, SEPARATION_MARGIN);
  const moveA = mul(push, shareA);
  const moveB = sub(push, moveA);
  a.pos.x = sub(a.pos.x, mul(ct.nx, moveA));
  a.pos.y = sub(a.pos.y, mul(ct.ny, moveA));
  b.pos.x = add(b.pos.x, mul(ct.nx, moveB));
  b.pos.y = add(b.pos.y, mul(ct.ny, moveB));

  // Momentum exchange along the normal (equal and opposite impulse).
  const vn = add(mul(sub(b.vel.x, a.vel.x), ct.nx), mul(sub(b.vel.y, a.vel.y), ct.ny));
  if (vn < 0) {
    const delta = mul(add(FX_ONE, restitution), neg(vn));
    const dvA = mul(delta, shareA);
    const dvB = mul(delta, shareB);
    a.vel.x = sub(a.vel.x, mul(dvA, ct.nx));
    a.vel.y = sub(a.vel.y, mul(dvA, ct.ny));
    b.vel.x = add(b.vel.x, mul(dvB, ct.nx));
    b.vel.y = add(b.vel.y, mul(dvB, ct.ny));
  }
}

/** Wrap an angle difference into [-pi/2, pi/2] (ellipse symmetry period is pi). */
function wrapPeriod(x: number): Fx {
  const m = ((x % FX_HALF_PERIOD) + FX_HALF_PERIOD) % FX_HALF_PERIOD;
  return m > FX_HALF_PERIOD >> 1 ? m - FX_HALF_PERIOD : m;
}

/** Wrap an angle into [-pi, pi). */
function wrapTurn(x: number): Fx {
  let m = x % FX_TWO_PI;
  const half = FX_TWO_PI >> 1;
  if (m >= half) m -= FX_TWO_PI;
  else if (m < -half) m += FX_TWO_PI;
  return m;
}

/** Stable resting angle of an ellipse: its own upright orientation (tall ellipses stand, wide ones lie flat). Circles rest anywhere (0). */
export function restAngle(_c: Character): Fx {
  return 0;
}

/** Angular distance (>= 0, modulo the ellipse symmetry period) from the rest orientation. */
export function angularDistanceToRest(c: Character): Fx {
  return abs(wrapPeriod(c.angle - restAngle(c)));
}

function applyMotion(c: Character, input: InputFrame, cfg: SimConfig, p: PhysicsParams): void {
  const canAct = c.mode === 'Idle' || c.mode === 'Attack';

  // Gravity first so a jump's upward speed is exact. A grounded Character that can act is
  // carried by its Legs, which need a weight to hold up (spring-leg-walking Req 2.6).
  if (!c.grounded || canAct) c.vel.y = add(c.vel.y, cfg.gravity);

  if (canAct) {
    // Grounded movement comes only from the Legs (stepLegs).
    if (input.moveX !== 0 && !c.grounded) {
      const ax = (Math.trunc((input.moveX * p.airAccel) / 127)) | 0;
      if (ax > 0) {
        if (c.vel.x < p.runSpeed) c.vel.x = Math.min(add(c.vel.x, ax), p.runSpeed);
      } else if (c.vel.x > -p.runSpeed) {
        c.vel.x = Math.max(add(c.vel.x, ax), -p.runSpeed);
      }
    }
    if ((input.buttons & BTN_JUMP) !== 0) {
      if (c.grounded) {
        c.vel.y = neg(p.jumpSpeed);
        c.grounded = false;
      } else if (c.airJumpsLeft > 0 && (c.lastInput.buttons & BTN_JUMP) === 0) {
        c.vel.y = neg(p.airJumpSpeed);
        c.airJumpsLeft -= 1;
      }
    }
  }

  c.vel.x = clamp(c.vel.x, neg(p.maxSpeed), p.maxSpeed);
  c.vel.y = clamp(c.vel.y, neg(p.maxSpeed), p.maxSpeed);
}

function applyRotation(c: Character, p: PhysicsParams, supported: boolean): void {
  if (c.shape.kind === 'circle') {
    // Rolling: surface speed matches angular speed while grounded.
    c.angVel = c.grounded && c.shape.r > 0 ? div(c.vel.x, c.shape.r) : mul(c.angVel, p.angDamp);
  } else {
    let w = mul(c.angVel, p.angDamp);
    // A body carried by its Legs leans only from Leg forces, not from its speed.
    if (c.grounded && !supported) w = add(w, div(c.vel.x, boundingRadius(c)) >> 2);
    const delta = wrapPeriod(c.angle - restAngle(c));
    w = sub(w, mul(p.torqueK, sin(delta * 2)));
    // Never overshoot the rest orientation within one step.
    if (delta > 0 && w < -delta) w = -delta;
    else if (delta < 0 && w > -delta) w = -delta;
    c.angVel = w;
  }
  c.angle = wrapTurn(c.angle + c.angVel);
}

function collideStatic(
  c: Character,
  prevY: Fx,
  input: InputFrame,
  stage: Stage,
  cfg: SimConfig,
  p: PhysicsParams,
  lp: LocomotionParams,
): void {
  const { hw, hh } = bodyExtents(c);
  const inHitstun = c.mode === 'Hitstun';
  let grounded = false;

  // Ground (horizontal segment).
  const g = stage.ground;
  const gy = g.y0;
  if (c.pos.x >= g.x0 && c.pos.x <= g.x1) {
    const bottom = add(c.pos.y, hh);
    const prevBottom = add(prevY, hh);
    if (bottom >= gy && (prevBottom <= gy || c.pos.y <= gy)) {
      c.pos.y = sub(gy, hh);
      if (c.vel.y > 0 && inHitstun) c.vel.y = neg(mul(c.vel.y, cfg.bounceCoeff));
      else if (c.vel.y > 0) c.vel.y = 0;
      grounded = c.vel.y >= 0;
    }
  }

  // One-way platforms: solid only when landing from above.
  const dropping = (c.mode === 'Idle' || c.mode === 'Attack') && input.moveY > p.dropThroughMoveY;
  if (!grounded && !dropping) {
    const bottom = add(c.pos.y, hh);
    const prevBottom = add(prevY, hh);
    for (const pl of stage.platforms) {
      if (c.vel.y < 0) break; // moving up: pass through from below
      if (c.pos.x < pl.x0 || c.pos.x > pl.x1) continue;
      if (bottom >= pl.y && prevBottom <= pl.y) {
        c.pos.y = sub(pl.y, hh);
        c.vel.y = 0;
        grounded = true;
        break;
      }
    }
  }

  // Foot_Contact pass (Req 13.7-13.9, 13.13, 13.14): no body contact, Supporting_Mode. Never
  // moves pos.y or changes vel.y. A rising body that was not grounded does not land.
  if (!grounded && (c.mode === 'Idle' || c.mode === 'Attack') && (c.grounded || c.vel.y >= 0)) {
    const bottom = add(c.pos.y, hh);
    const surfStage = dropping ? { ...stage, platforms: [] } : stage;
    const surf = supportSurface(surfStage, c.pos.x, bottom);
    if (surf && hasFootContact(sub(surf.y, bottom), lp)) grounded = true;
  }

  // Walls (vertical segments at x0).
  for (const w of stage.walls) {
    if (c.pos.y < w.y0 || c.pos.y > w.y1) continue;
    const wx = w.x0;
    if (c.pos.x >= wx) {
      if (sub(c.pos.x, hw) < wx) {
        c.pos.x = add(wx, hw);
        if (c.vel.x < 0) c.vel.x = inHitstun ? neg(mul(c.vel.x, cfg.bounceCoeff)) : 0;
      }
    } else if (add(c.pos.x, hw) > wx) {
      c.pos.x = sub(wx, hw);
      if (c.vel.x > 0) c.vel.x = inHitstun ? neg(mul(c.vel.x, cfg.bounceCoeff)) : 0;
    }
  }

  c.grounded = grounded;
  if (grounded) c.airJumpsLeft = p.maxAirJumps;
}

/** Uniform-grid broadphase. Returns candidate index pairs (i < j) in ascending order. */
function broadphasePairs(chars: Character[], active: boolean[], cfg: SimConfig): number[][] {
  let maxR: Fx = cfg.charDiameter >> 1;
  for (let i = 0; i < chars.length; i++) {
    if (active[i]) {
      const r = boundingRadius(chars[i]!);
      if (r > maxR) maxR = r;
    }
  }
  const cell = maxR > 0 ? maxR * 2 : FX_ONE;
  const key = (cx: number, cy: number): number => (cx + 32768) * 65536 + (cy + 32768);
  const grid = new Map<number, number[]>();
  const cellOf: number[][] = [];
  for (let i = 0; i < chars.length; i++) {
    if (!active[i]) continue;
    const cx = Math.floor(chars[i]!.pos.x / cell);
    const cy = Math.floor(chars[i]!.pos.y / cell);
    cellOf[i] = [cx, cy];
    const k = key(cx, cy);
    const list = grid.get(k);
    if (list) list.push(i);
    else grid.set(k, [i]);
  }
  const pairs: number[][] = [];
  for (let i = 0; i < chars.length; i++) {
    if (!active[i]) continue;
    const [cx, cy] = cellOf[i]!;
    const found: number[] = [];
    for (let ox = -1; ox <= 1; ox++) {
      for (let oy = -1; oy <= 1; oy++) {
        const list = grid.get(key(cx! + ox, cy! + oy));
        if (!list) continue;
        for (const j of list) if (j > i) found.push(j);
      }
    }
    found.sort((a, b) => a - b);
    for (const j of found) pairs.push([i, j]);
  }
  return pairs;
}

/**
 * Advance physics by one frame. Pure: returns a new state with cloned characters.
 * `frame` and `lastInput` are left unchanged.
 */
export function stepPhysics(
  state: SimState,
  inputs: readonly InputFrame[],
  stage: Stage,
  cfg: SimConfig,
  params: PhysicsParams = DEFAULT_PHYSICS_PARAMS,
  locoParams: LocomotionParams = DEFAULT_LOCOMOTION_PARAMS,
): SimState {
  const chars = state.characters.map(cloneCharacter);
  const active = chars.map(isActive);
  const prevY: Fx[] = chars.map((c) => c.pos.y);

  // Phase 1: per-body motion.
  for (let i = 0; i < chars.length; i++) {
    if (!active[i]) continue;
    const c = chars[i]!;
    const input = inputs[i] ?? NEUTRAL_INPUT;
    applyMotion(c, input, cfg, params);
    const loco = stepLegs(c.legs, c, input, stage, locoParams, cfg.gravity);
    c.legs = loco.legs;
    c.vel.x = clamp(add(c.vel.x, loco.ax), neg(params.maxSpeed), params.maxSpeed);
    c.vel.y = clamp(add(c.vel.y, loco.ay), neg(params.maxSpeed), params.maxSpeed);
    const supported = c.grounded && (c.mode === 'Idle' || c.mode === 'Attack');
    if (supported && c.shape.kind === 'ellipse') c.angVel = add(c.angVel, loco.aw);
    applyRotation(c, params, supported);
    c.pos.x = add(c.pos.x, c.vel.x);
    c.pos.y = add(c.pos.y, c.vel.y);
  }

  // Phase 2: body-body collisions.
  const pairs = broadphasePairs(chars, active, cfg);
  for (let pass = 0; pass < params.collisionPasses; pass++) {
    for (const [i, j] of pairs) resolvePair(chars[i!]!, chars[j!]!, params.bodyRestitution);
  }

  // Phase 3: static geometry.
  for (let i = 0; i < chars.length; i++) {
    if (!active[i]) continue;
    collideStatic(chars[i]!, prevY[i]!, inputs[i] ?? NEUTRAL_INPUT, stage, cfg, params, locoParams);
  }

  return { frame: state.frame, characters: chars, rngSeed: state.rngSeed };
}
