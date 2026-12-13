import type { Fx } from '../types';
import type { SimConfig } from '../config';
import { FX_ONE, toFx } from '../config';
import { abs, add, clamp, cos, div, mul, neg, sin, sqrt, sub } from '../fixed';
import type { Stage } from './stage';
import type { Character, InputFrame } from './state';

/**
 * Spring-leg walking (spec `spring-leg-walking`).
 *
 * Each Character has two spring Legs from a Hip on the body to a Foot on the ground. The Leg
 * forces hold the body up and, through the gait state machine (Stand, Draw, Release,
 * Reposition), pull and push it along. All values are Q16.16 fixed-point (`Fx`) or plain
 * integers, and everything here is pure and deterministic.
 *
 * Coordinates: x right, y down. A positive body angle rotates +x toward +y (a lean to the right).
 */

/** Which of a Character's two Legs this is. Leg A has its Hip on the left, Leg B on the right. */
export type LegSide = 'A' | 'B';

export type FootPhase = 'Planted' | 'Swing';

export const GAIT_PHASES = ['Stand', 'Draw', 'Release', 'Reposition'] as const;
export type GaitPhase = (typeof GAIT_PHASES)[number];

export interface LegState {
  side: LegSide;
  phase: FootPhase;
  /** World-space foot position. A Planted Foot never moves. */
  footX: Fx;
  footY: Fx;
}

/** Per-Character locomotion state (Leg_State). */
export interface LocomotionState {
  legA: LegState;
  legB: LegState;
  gait: GaitPhase;
  /** Frames spent in the current Draw or Release. */
  gaitFrame: number;
  /** The Front_Leg of the current Draw. */
  frontLeg: LegSide;
  /** Step_Direction of the last Draw or Reposition: 1 = right, -1 = left. Also the Facing. */
  dir: 1 | -1;
  /** Frames left in a Reposition swing; 0 when no Foot is swinging. */
  swingFrames: number;
  /** Target footX of the swinging Foot; 0 when `swingFrames` is 0. */
  swingTargetX: Fx;
}

export interface LocomotionParams {
  /** Angle between a standing Leg and vertical, in radians (Fx). */
  standAngle: Fx;
  /** Horizontal distance of each Hip from the body center. */
  hipSpan: Fx;
  /** Vertical distance of each Hip below the body center. */
  hipDepth: Fx;
  /** Clearance between the lowest point of the body and the ground while standing. */
  rideHeight: Fx;
  /** Extra clearance beyond `rideHeight` that still counts as Foot_Contact. */
  legSlack: Fx;
  /** Leg_Force per unit of Leg_Length error. */
  springStiffness: Fx;
  /** Leg_Force per unit of Leg_Length rate (damps motion along the Leg). */
  springDamping: Fx;
  /** Leg_Force per unit of vertical Hip speed along the Leg (damps bobbing). */
  bobDamping: Fx;
  /** Cap on the pushing Leg_Force of one Leg. */
  maxSupportForce: Fx;
  /** Cap on the pulling Leg_Force of a Leg with Suction. */
  suctionForce: Fx;
  /** How much the Front_Leg shortens in a Draw, at full input. */
  drawShorten: Fx;
  /** How much the Rear_Leg extends in a Draw, at full input. */
  pushExtend: Fx;
  drawFrames: number;
  releaseFrames: number;
  repositionFrames: number;
  /** A Draw starts only when the Front Foot is at least this far ahead of its Hip. */
  drawReachMin: Fx;
  /** A Draw ends once the Front Hip is within this distance of the Front Foot (horizontally). */
  drawEndReach: Fx;
  /** How far ahead of the front edge of the Hips (`hipSpan`) a catching Foot lands. */
  stepReach: Fx;
  /** A Rear Foot further than this behind its Hip swings forward (past the other) before a Draw. */
  rearReachMax: Fx;
  /** How far a Foot may be from its standing position before the Legs reposition it at rest. */
  standTolerance: Fx;
  /** A Planted Leg longer than this stumbles. */
  maxLegLength: Fx;
  /** A Planted Leg further than this from vertical (radians, Fx) stumbles. */
  maxLegAngle: Fx;
  /** Converts Leg torque to angular acceleration (about 1 / moment of inertia). */
  legTorqueScale: Fx;
  /**
   * Standing balance: Leg_Length change per unit the body is off-center between its Feet
   * (plus `balanceDamping` frames of velocity). The Leg on the side the body drifts toward
   * lengthens and the other shortens, pushing the body back over its Feet.
   */
  balanceGain: Fx;
  balanceDamping: Fx;
  /**
   * Catch steps: a Foot stepping home with no input lands this many frames of body velocity
   * ahead of its standing spot (capped at stepReach), so its Leg can brake the body.
   */
  catchLead: Fx;
  /** Cap on the standing-balance Leg_Length change. */
  balanceMax: Fx;

  /**
   * One-way grip: below this speed the Feet give no grip against the direction of motion, so
   * the body slides forward through each step and after the direction is released. At or above
   * it the Feet grip both ways again, which caps the walking speed.
   */
  slideMaxSpeed: Fx;
  /** Light friction while sliding with no input: fraction of the speed lost per frame. */
  slideDrag: Fx;
  /** Light friction while sliding with no input: fixed speed lost per frame. */
  slideFriction: Fx;
  /**
   * With no input, below this speed the Feet grip both ways again and the Legs finish the stop.
   * Without it the one-way grip turns every small Leg wobble into a forward push and the body
   * never quite stops.
   */
  slideStopSpeed: Fx;
  /**
   * Waiting glide: with no input and the body sliding faster than this, both Feet stay Planted
   * and glide along with the body (no steps), easing into the standing splay. Between this speed
   * and `slideStopSpeed` their Suction grips in gradually, so the spring Legs take over the stop.
   */
  glideGripSpeed: Fx;
  /** Waiting glide: fraction of the way a gliding Foot moves toward its glide spot per frame. */
  glideEase: Fx;
  /**
   * Waiting glide: the body glides with no input only below this speed. It sits above the
   * walking top speed, so letting go mid-Walk always glides, while a hard shove is still caught
   * by Catch_Steps.
   */
  glideMaxSpeed: Fx;
  /** Speed a held direction must reach (used by tests and tuning, not by the simulation). */
  minWalkSpeed: Fx;
}

export const DEFAULT_LOCOMOTION_PARAMS: Readonly<LocomotionParams> = Object.freeze({
  standAngle: toFx(0.2617994), // 15 degrees
  hipSpan: toFx(8),
  hipDepth: toFx(8),
  rideHeight: toFx(18),
  legSlack: toFx(9),
  springStiffness: toFx(0.3),
  springDamping: toFx(0.1),
  bobDamping: toFx(0.35),
  maxSupportForce: toFx(3),
  suctionForce: toFx(2),
  drawShorten: toFx(6),
  pushExtend: toFx(6),
  drawFrames: 8,
  releaseFrames: 6,
  repositionFrames: 5,
  drawReachMin: toFx(6),
  drawEndReach: toFx(2),
  stepReach: toFx(14),
  rearReachMax: toFx(26),
  standTolerance: toFx(2),
  maxLegLength: toFx(42),
  maxLegAngle: toFx(0.87), // about 50 degrees
  legTorqueScale: toFx(0.002),
  balanceGain: toFx(0.5),
  balanceDamping: toFx(4),
  balanceMax: toFx(6),
  catchLead: toFx(2),
  slideMaxSpeed: toFx(5),
  slideDrag: toFx(0.02),
  slideFriction: toFx(0.01),
  slideStopSpeed: toFx(1),
  glideGripSpeed: toFx(1),
  glideEase: toFx(0.15),
  glideMaxSpeed: toFx(7),
  minWalkSpeed: toFx(1.5),
});

const isInt = (n: number): boolean => Number.isInteger(n);

/** Half-height of a body at angle 0. */
export function restHalfHeight(shape: Character['shape']): Fx {
  return shape.kind === 'circle' ? shape.r : shape.ry;
}

/** Length of a standing Leg for a body of the given rest half-height. */
export function standLegLength(halfHeight: Fx, p: LocomotionParams): Fx {
  return div(sub(add(p.rideHeight, halfHeight), p.hipDepth), cos(p.standAngle));
}

/** Returns a list of human-readable problems; empty when valid. Never throws. */
export function validateLocomotionParams(
  p: LocomotionParams,
  cfg: Pick<SimConfig, 'friction' | 'gravity'>,
  physicsMaxSpeed: Fx,
  halfHeight: Fx = toFx(20),
): string[] {
  void physicsMaxSpeed;
  const errs: string[] = [];
  const frames: [string, number][] = [
    ['drawFrames', p.drawFrames], ['releaseFrames', p.releaseFrames], ['repositionFrames', p.repositionFrames],
  ];
  for (const [name, n] of frames) {
    if (!(isInt(n) && n >= 1 && n <= 31)) errs.push(`${name} must be an integer in [1, 31]`);
  }
  if (!(p.standAngle > 0 && p.standAngle <= toFx(0.7853982))) errs.push('standAngle must be in (0, 45 degrees]');
  if (!(p.hipSpan >= 0)) errs.push('hipSpan must be >= 0');
  if (!(p.hipDepth >= 0 && p.hipDepth < halfHeight)) errs.push('hipDepth must be >= 0 and inside the body');
  if (!(p.hipSpan < halfHeight)) errs.push('hipSpan must be inside the body');
  if (!(p.rideHeight > 0)) errs.push('rideHeight must be > 0');
  if (!(p.legSlack >= 0)) errs.push('legSlack must be >= 0');
  if (!(p.springStiffness > 0)) errs.push('springStiffness must be > 0');
  if (!(p.springDamping >= 0 && p.springDamping <= toFx(0.5))) errs.push('springDamping must be in [0, 0.5]');
  if (!(p.bobDamping >= 0 && p.bobDamping <= toFx(0.5))) errs.push('bobDamping must be in [0, 0.5]');
  if (!(p.suctionForce >= 0)) errs.push('suctionForce must be >= 0');
  if (!(p.drawShorten >= 0)) errs.push('drawShorten must be >= 0');
  if (!(p.pushExtend >= 0)) errs.push('pushExtend must be >= 0');
  if (!(p.drawReachMin >= 0)) errs.push('drawReachMin must be >= 0');
  if (!(p.drawEndReach >= 0 && p.drawEndReach < p.drawReachMin)) errs.push('drawEndReach must be >= 0 and less than drawReachMin');
  if (!(p.stepReach >= p.drawReachMin)) errs.push('stepReach must be >= drawReachMin');
  if (!(p.rearReachMax > 0)) errs.push('rearReachMax must be > 0');
  if (!(p.standTolerance >= 0)) errs.push('standTolerance must be >= 0');
  if (!(p.legTorqueScale >= 0)) errs.push('legTorqueScale must be >= 0');
  if (!(p.balanceGain >= 0)) errs.push('balanceGain must be >= 0');
  if (!(p.balanceDamping >= 0)) errs.push('balanceDamping must be >= 0');
  if (!(p.balanceMax >= 0)) errs.push('balanceMax must be >= 0');
  if (!(p.catchLead >= 0)) errs.push('catchLead must be >= 0');
  if (!(p.slideMaxSpeed >= 0)) errs.push('slideMaxSpeed must be >= 0');
  if (!(p.slideDrag >= 0 && p.slideDrag <= FX_ONE)) errs.push('slideDrag must be in [0, 1]');
  if (!(p.slideFriction >= 0)) errs.push('slideFriction must be >= 0');
  if (!(p.slideStopSpeed >= 0 && p.slideStopSpeed <= p.slideMaxSpeed)) errs.push('slideStopSpeed must be in [0, slideMaxSpeed]');
  if (!(p.glideMaxSpeed >= p.slideStopSpeed)) errs.push('glideMaxSpeed must be >= slideStopSpeed');
  if (!(p.glideGripSpeed >= p.slideStopSpeed && p.glideGripSpeed <= p.glideMaxSpeed)) errs.push('glideGripSpeed must be in [slideStopSpeed, glideMaxSpeed]');
  if (!(p.glideEase >= 0 && p.glideEase <= FX_ONE)) errs.push('glideEase must be in [0, 1]');
  if (!(p.maxLegAngle > p.standAngle)) errs.push('maxLegAngle must be greater than standAngle');
  if (!(p.maxSupportForce > cfg.gravity)) errs.push('maxSupportForce must be greater than gravity');
  if (p.standAngle > 0 && p.standAngle <= toFx(0.7853982)) {
    const stand = standLegLength(halfHeight, p);
    if (!(p.drawShorten < stand)) errs.push('drawShorten must be less than the standing Leg length');
    if (!(p.maxLegLength > add(stand, p.pushExtend))) {
      errs.push('maxLegLength must be greater than the standing Leg length plus pushExtend');
    }
    if (!(mul(mul(p.springStiffness, stand), cos(p.standAngle)) > cfg.gravity)) {
      errs.push('springStiffness * standing Leg length * cos(standAngle) must be greater than gravity');
    }
  }
  return errs;
}

function plantedLeg(side: LegSide, x: Fx, y: Fx): LegState {
  return { side, phase: 'Planted', footX: x, footY: y };
}

function swingLeg(side: LegSide, x: Fx, y: Fx): LegState {
  return { side, phase: 'Swing', footX: x, footY: y };
}

/**
 * Both Feet Planted at their standing positions around `x`, on a surface at height `y`.
 * Used on spawn, respawn and in test factories. `halfHeight` is the body's rest half-height.
 */
export function restingLegs(
  x: Fx,
  y: Fx,
  facing: 1 | -1,
  p: LocomotionParams = DEFAULT_LOCOMOTION_PARAMS,
  halfHeight: Fx = toFx(20),
): LocomotionState {
  const reach = add(p.hipSpan, mul(standLegLength(halfHeight, p), sin(p.standAngle)));
  return {
    legA: plantedLeg('A', sub(x, reach), y),
    legB: plantedLeg('B', add(x, reach), y),
    gait: 'Stand',
    gaitFrame: 0,
    frontLeg: 'B',
    dir: facing,
    swingFrames: 0,
    swingTargetX: 0,
  };
}

// ---------------------------------------------------------------------------
// Geometry helpers
// ---------------------------------------------------------------------------

/** Body fields `stepLegs` reads. */
export type LocomotionBody = Pick<
  Character,
  'pos' | 'vel' | 'angVel' | 'grounded' | 'mode' | 'shape' | 'angle'
>;

export interface Surface {
  x0: Fx;
  x1: Fx;
  y: Fx;
}

function cloneLeg(l: LegState): LegState {
  return { ...l };
}

export function cloneLegs(s: LocomotionState): LocomotionState {
  return { ...s, legA: cloneLeg(s.legA), legB: cloneLeg(s.legB) };
}

/** Vertical distance from the body center to its lowest point. */
function bodyHalfHeight(c: Pick<Character, 'shape' | 'angle'>): Fx {
  if (c.shape.kind === 'circle') return c.shape.r;
  const s2 = mul(sin(c.angle), sin(c.angle));
  const c2 = mul(cos(c.angle), cos(c.angle));
  const rx2 = mul(c.shape.rx, c.shape.rx);
  const ry2 = mul(c.shape.ry, c.shape.ry);
  return sqrt(add(mul(rx2, s2), mul(ry2, c2)));
}

/** World y of the lowest point of the body (half-height below `pos.y`). */
function bodyBottom(c: LocomotionBody): Fx {
  return add(c.pos.y, bodyHalfHeight(c));
}

/**
 * Nearest Support_Surface under `x` at or below `bottom`. When none lies at or below,
 * falls back to the nearest surface by distance so rounding at body contact still resolves.
 */
export function supportSurface(stage: Stage, x: Fx, bottom: Fx): Surface | null {
  let below: Surface | null = null;
  let belowD = 0;
  let near: Surface | null = null;
  let nearD = 0;
  const consider = (x0: Fx, x1: Fx, y: Fx): void => {
    if (x < x0 || x > x1) return;
    const signed = sub(y, bottom);
    const d = abs(signed);
    if (signed >= 0 && (below === null || d < belowD)) {
      below = { x0, x1, y };
      belowD = d;
    }
    if (near === null || d < nearD) {
      near = { x0, x1, y };
      nearD = d;
    }
  };
  consider(stage.ground.x0, stage.ground.x1, stage.ground.y0);
  for (const pl of stage.platforms) consider(pl.x0, pl.x1, pl.y);
  return below ?? near;
}

/** True when a Foot touches the surface: gap in [0, rideHeight + legSlack] (Foot_Contact). */
export function hasFootContact(gap: Fx, p: LocomotionParams): boolean {
  return gap >= 0 && gap <= add(p.rideHeight, p.legSlack);
}

/** Body center y that gives Clearance == rideHeight above `surfaceY` for this body. */
export function rideHeightCenterY(
  c: Pick<Character, 'shape' | 'angle'>,
  surfaceY: Fx,
  p: LocomotionParams,
): Fx {
  return sub(sub(surfaceY, p.rideHeight), bodyHalfHeight(c));
}

// Scratch outputs, written by `setHip`. Module-level to avoid per-frame allocation.
let hipX: Fx = 0;
let hipY: Fx = 0;

/**
 * Body tilt that the Legs see. A circle's `angle` is its rolling angle, not a tilt, so its Hips
 * stay level.
 */
function tiltOf(c: Pick<Character, 'angle'> & { shape?: Character['shape'] }): Fx {
  return c.shape?.kind === 'circle' ? 0 : c.angle;
}

type HipBody = Pick<Character, 'pos' | 'angle'> & { shape?: Character['shape'] };

/** World position of a Hip at body-frame offset (`lx`, `hipDepth`), written to `hipX`/`hipY`. */
function setHipAt(c: HipBody, lx: Fx, p: LocomotionParams): void {
  const tilt = tiltOf(c);
  const cs = cos(tilt);
  const sn = sin(tilt);
  hipX = add(c.pos.x, sub(mul(lx, cs), mul(p.hipDepth, sn)));
  hipY = add(c.pos.y, add(mul(lx, sn), mul(p.hipDepth, cs)));
}

const signOf = (s: LegSide): 1 | -1 => (s === 'A' ? -1 : 1);

/**
 * The Hips slide along the bottom of the body toward their Feet, like a pelvis turning: a Hip's
 * body-frame x is its Foot's offset from the body center, limited to `±hipSpan`. A Foot ahead of
 * the body pulls from the front of the body and a Foot behind pushes from the back, whichever
 * Leg it is. This lets the Legs cross while walking.
 */
function setHip(c: HipBody, leg: Pick<LegState, 'footX'>, p: LocomotionParams): void {
  setHipAt(c, clamp(sub(leg.footX, c.pos.x), neg(p.hipSpan), p.hipSpan), p);
}

/** Hip world position of a Leg, for the Renderer and tests. */
export function hipPosition(
  c: HipBody & { legs: LocomotionState },
  side: LegSide,
  p: LocomotionParams = DEFAULT_LOCOMOTION_PARAMS,
): { x: Fx; y: Fx } {
  setHip(c, side === 'A' ? c.legs.legA : c.legs.legB, p);
  return { x: hipX, y: hipY };
}

/**
 * Both Feet in Swing, hanging at standing length from the Hips. Used while airborne and in
 * Hitstun and Knockdown. Keeps `dir`, clears the gait.
 */
export function swingHoldLegs(prev: LocomotionState, c: LocomotionBody, p: LocomotionParams): LocomotionState {
  const stand = standLegLength(restHalfHeight(c.shape), p);
  const dx = mul(stand, sin(p.standAngle));
  const dy = mul(stand, cos(p.standAngle));
  setHipAt(c, neg(p.hipSpan), p);
  const a = swingLeg('A', sub(hipX, dx), add(hipY, dy));
  setHipAt(c, p.hipSpan, p);
  const b = swingLeg('B', add(hipX, dx), add(hipY, dy));
  return {
    legA: a, legB: b, gait: 'Stand', gaitFrame: 0, frontLeg: prev.frontLeg, dir: prev.dir,
    swingFrames: 0, swingTargetX: 0,
  };
}

// ---------------------------------------------------------------------------
// stepLegs
// ---------------------------------------------------------------------------

/**
 * True when a Planted Foot has Suction, so its Leg may pull the body toward it: the Front_Leg
 * during a Draw, and both Feet while standing (so the Legs can hold the body over them).
 */
export function hasSuction(legs: LocomotionState, side: LegSide): boolean {
  if (legOf(legs, side).phase !== 'Planted') return false;
  return legs.gait === 'Stand' || (legs.gait === 'Draw' && side === legs.frontLeg);
}

/** True for the Front_Leg's Foot during a Draw: the step's suction pull (drawn by the Renderer). */
export function isDrawSuction(legs: LocomotionState, side: LegSide): boolean {
  return legs.gait === 'Draw' && side === legs.frontLeg && legOf(legs, side).phase === 'Planted';
}

const GAIT_FRAME_CAP = 63;

export interface LegStep {
  legs: LocomotionState;
  /** Linear acceleration to add to the body velocity. */
  ax: Fx;
  ay: Fx;
  /** Angular acceleration from Leg torque (applied to ellipse bodies only). */
  aw: Fx;
}

const ZERO_ACC = (legs: LocomotionState): LegStep => ({ legs, ax: 0, ay: 0, aw: 0 });

function clampX(x: Fx, s: Surface): Fx {
  return clamp(x, s.x0, s.x1);
}

function plant(leg: LegState, y: Fx): void {
  leg.phase = 'Planted';
  leg.footY = y;
}

const legOf = (legs: LocomotionState, side: LegSide): LegState => (side === 'A' ? legs.legA : legs.legB);
const otherSide = (s: LegSide): LegSide => (s === 'A' ? 'B' : 'A');

/** The Front_Leg for direction `d`: the Leg whose Foot is further that way. */
function frontOf(legs: LocomotionState, d: 1 | -1): LegSide {
  return (legs.legB.footX - legs.legA.footX) * d >= 0 ? 'B' : 'A';
}

/** True when a Planted Leg is longer or more tilted than allowed (or its Foot is above the Hip). */
function overextended(leg: LegState, c: LocomotionBody, p: LocomotionParams): boolean {
  setHip(c, leg, p);
  const dx = sub(leg.footX, hipX);
  const dy = sub(leg.footY, hipY);
  if (dy <= 0) return true;
  const adx = abs(dx);
  if (adx > p.maxLegLength || dy > p.maxLegLength) return true;
  if (sqrt(add(mul(dx, dx), mul(dy, dy))) > p.maxLegLength) return true;
  return mul(adx, cos(p.maxLegAngle)) > mul(dy, sin(p.maxLegAngle));
}

/**
 * Leg_Force of one Planted Leg (see design.md "Leg force"). Adds the body acceleration to
 * `acc[0..1]` and the torque about the body center to `acc[2]`.
 *
 * `slideDir` is the direction of a Walk in progress (0 when none). The ground then gives no
 * grip against it: the part of the force that would push the body back is dropped, as if the
 * Foot slid, so the body carries its speed through each step.
 *
 * `grip` (0..1) is how far a gliding Foot's Suction has taken hold. It scales the sideways force and the
 * Suction pull; it is 1 when the Foot is not gliding.
 */
function legForce(
  leg: LegState,
  c: LocomotionBody,
  target: Fx,
  suction: boolean,
  p: LocomotionParams,
  vy: Fx,
  slideDir: -1 | 0 | 1,
  grip: Fx,
  acc: Fx[],
): void {
  setHip(c, leg, p);
  const dx = sub(leg.footX, hipX);
  const dy = sub(leg.footY, hipY);
  const len = sqrt(add(mul(dx, dx), mul(dy, dy)));
  if (len <= 0) return;
  const ux = div(dx, len);
  const uy = div(dy, len);
  const rx = sub(hipX, c.pos.x);
  const ry = sub(hipY, c.pos.y);
  // Hip velocity relative to the Foot: a gliding Foot moves with the body at (1 - grip) of its speed.
  const footVx = grip < FX_ONE ? mul(c.vel.x, sub(FX_ONE, grip)) : 0;
  const hvx = sub(sub(c.vel.x, footVx), mul(c.angVel, ry));
  const hvy = add(vy, mul(c.angVel, rx));
  const rate = neg(add(mul(ux, hvx), mul(uy, hvy))); // d(len)/dt
  let f = sub(mul(p.springStiffness, sub(target, len)), mul(p.springDamping, rate));
  // A gliding Foot's Suction takes hold with `grip`: at 0 its Leg can only push.
  f = clamp(f, suction ? neg(mul(p.suctionForce, grip)) : 0, p.maxSupportForce);
  let fx = neg(mul(f, ux));
  if (slideDir !== 0 && fx * slideDir < 0) fx = 0;
  // A gliding Foot (see `glideGripSpeed`) only pushes sideways as much as its Suction grips.
  if (grip < FX_ONE) fx = mul(fx, grip);
  // Bobbing damper: vertical only, so it never pushes the body sideways along a slanted Leg.
  const fy = sub(neg(mul(f, uy)), mul(p.bobDamping, mul(mul(uy, uy), hvy)));
  acc[0] = add(acc[0]!, fx);
  acc[1] = add(acc[1]!, fy);
  acc[2] = add(acc[2]!, sub(mul(rx, fy), mul(ry, fx)));
}

/**
 * Advance one Character's Leg_State by one frame and return the Leg forces on the body.
 * Pure: neither `c` nor `prevLegs` is mutated. `gravity` is `SimConfig.gravity`; it sets the
 * spring preload so that two standing Legs carry the body at exactly `rideHeight`.
 */
export function stepLegs(
  prevLegs: LocomotionState,
  c: LocomotionBody,
  input: InputFrame,
  stage: Stage,
  p: LocomotionParams,
  gravity: Fx,
): LegStep {
  // Dead / Respawning: unchanged.
  if (c.mode === 'Dead' || c.mode === 'Respawning') return ZERO_ACC(cloneLegs(prevLegs));
  // Hitstun, Knockdown and airborne: no force, Feet hang.
  if (c.mode === 'Hitstun' || c.mode === 'Knockdown' || !c.grounded) {
    return ZERO_ACC(swingHoldLegs(prevLegs, c, p));
  }
  const surf = supportSurface(stage, c.pos.x, bodyBottom(c));
  if (surf === null) return ZERO_ACC(swingHoldLegs(prevLegs, c, p));

  const legs = cloneLegs(prevLegs);
  // `applyMotion` has already added this frame's gravity; damp on the start-of-frame velocity.
  const vy0 = sub(c.vel.y, gravity);
  const dirIn: 1 | -1 | 0 = input.moveX > 0 ? 1 : input.moveX < 0 ? -1 : 0;

  const cosA = cos(p.standAngle);
  const stand = standLegLength(restHalfHeight(c.shape), p);
  const standDx = mul(stand, sin(p.standAngle));
  const target0 = add(stand, div(gravity, mul(mul(p.springStiffness, cosA), 2 * FX_ONE)));

  /**
   * Which side of the body a Foot stands on: the more-left Foot takes the left standing spot.
   * Feet swap sides when the Legs cross, so a stop never uncrosses them with a long swing.
   */
  const sideSign = (side: LegSide): 1 | -1 => {
    const self = legOf(legs, side).footX;
    const other = legOf(legs, otherSide(side)).footX;
    return self === other ? signOf(side) : self < other ? -1 : 1;
  };
  /** Standing x of a Foot on `side`, measured from the upright body so a tilt does not move it. */
  const standX = (side: LegSide): Fx =>
    clampX(add(c.pos.x, sideSign(side) * add(p.hipSpan, standDx)), surf);
  /** Standing x plus a lead in the direction of motion, so a moving body is caught (see `catchLead`). */
  const catchX = (side: LegSide): Fx => {
    const lead = clamp(mul(c.vel.x, p.catchLead), neg(p.stepReach), p.stepReach);
    return clampX(add(standX(side), lead), surf);
  };
  const startSwing = (side: LegSide, targetX: Fx): void => {
    const leg = legOf(legs, side);
    leg.phase = 'Swing';
    leg.footY = surf.y;
    legs.swingFrames = p.repositionFrames;
    legs.swingTargetX = targetX;
  };
  const startReposition = (side: LegSide, targetX: Fx): void => {
    startSwing(side, targetX);
    legs.gait = 'Reposition';
    legs.gaitFrame = 0;
  };

  // Landing or return from hold: Plant both Feet at their standing positions.
  if (legs.legA.phase === 'Swing' && legs.legB.phase === 'Swing' && legs.swingFrames === 0) {
    legs.legA.footX = clampX(sub(c.pos.x, add(p.hipSpan, standDx)), surf);
    legs.legB.footX = clampX(add(c.pos.x, add(p.hipSpan, standDx)), surf);
    plant(legs.legA, surf.y);
    plant(legs.legB, surf.y);
    legs.gait = 'Stand';
    legs.gaitFrame = 0;
  }

  /**
   * Where a swinging Foot is heading this frame; the target follows the body. While a direction
   * is held every swing reaches forward past the body to catch it, so the Feet alternate.
   */
  const swingTarget = (side: LegSide): Fx => {
    // Reach forward unless the body is still moving against the input: then a forward Foot would
    // land on the trailing side and push the body further away, so take a Catch_Step first.
    if (dirIn !== 0 && dirIn * c.vel.x > -(FX_ONE >> 1)) {
      return clampX(add(c.pos.x, dirIn * add(p.hipSpan, p.stepReach)), surf);
    }
    // A Catch_Step on the side of the body away from the Planted Foot, so the Feet end up on
    // both sides of the body whichever way it is moving.
    const planted = legOf(legs, otherSide(side));
    const s: 1 | -1 = planted.footX === c.pos.x ? sideSign(side) : planted.footX < c.pos.x ? 1 : -1;
    const lead = clamp(mul(c.vel.x, p.catchLead), neg(p.stepReach), p.stepReach);
    return clampX(add(add(c.pos.x, s * add(p.hipSpan, standDx)), lead), surf);
  };
  /** Reach of a Foot ahead of its own Hip in direction `d`. */
  const reachOf = (side: LegSide, d: 1 | -1): Fx => {
    const leg = legOf(legs, side);
    setHip(c, leg, p);
    return Math.trunc((leg.footX - hipX) * d);
  };

  // Waiting glide (see `glideGripSpeed`): with no input and the body sliding, the Feet glide
  // along with it instead of stepping. `grip` is how far their Suction has taken hold (0..1).
  const speed0 = abs(c.vel.x);
  const gliding = dirIn === 0 && speed0 >= p.slideStopSpeed && speed0 < p.glideMaxSpeed;
  let grip: Fx = FX_ONE;
  if (gliding) {
    const span = sub(p.glideGripSpeed, p.slideStopSpeed);
    grip = span > 0 ? clamp(div(sub(p.glideGripSpeed, speed0), span), 0, FX_ONE) : 0;
    // Planted Feet ease toward their Catch_Step spots (standing spot plus `catchLead` frames of
    // speed), so when Suction takes hold the body rolls into its Legs and the springs push it
    // back, with no step needed. The move with the body is added at the end.
    const lead = clamp(mul(c.vel.x, p.catchLead), neg(p.stepReach), p.stepReach);
    for (const leg of [legs.legA, legs.legB]) {
      if (leg.phase !== 'Planted') continue;
      const off = sub(leg.footX, c.pos.x);
      const spot = add(sideSign(leg.side) * add(p.hipSpan, standDx), lead);
      leg.footX = clampX(add(c.pos.x, add(off, mul(sub(spot, off), p.glideEase))), surf);
    }
  }

  // Advance a swing.
  if (legs.swingFrames > 0) {
    const leg = legs.legA.phase === 'Swing' ? legs.legA : legs.legB;
    const n = legs.swingFrames;
    legs.swingTargetX = swingTarget(leg.side);
    if (n <= 1) {
      leg.footX = legs.swingTargetX;
      plant(leg, surf.y);
      legs.swingFrames = 0;
      legs.swingTargetX = 0;
    } else {
      leg.footX = add(leg.footX, Math.trunc(sub(legs.swingTargetX, leg.footX) / n) | 0);
      leg.footY = surf.y;
      legs.swingFrames = n - 1;
    }
  }

  // Stumble: a Planted Leg that is too long or too tilted lets go (Requirement 7.2). If the other
  // Foot is already swinging, this one is being dragged: the swing is cut short and both Feet
  // re-plant at their catch positions.
  for (const leg of gliding ? [] : [legs.legA, legs.legB]) {
    if (leg.phase !== 'Planted' || !overextended(leg, c, p)) continue;
    if (legs.swingFrames === 0) {
      startReposition(leg.side, catchX(leg.side));
    } else {
      const other = leg.side === 'A' ? legs.legB : legs.legA;
      leg.footX = catchX(leg.side);
      other.footX = catchX(other.side);
      plant(other, surf.y);
      legs.swingFrames = 0;
      legs.swingTargetX = 0;
      legs.gait = 'Stand';
      legs.gaitFrame = 0;
    }
    break;
  }

  /** Choose the next phase when standing or after a Release or a swing. */
  const decide = (): void => {
    legs.gait = 'Stand';
    legs.gaitFrame = 0;
    if (dirIn !== 0) {
      const front = frontOf(legs, dirIn);
      const rear = otherSide(front);
      legs.dir = dirIn;
      legs.frontLeg = front;
      if (reachOf(front, dirIn) >= p.drawReachMin && reachOf(rear, dirIn) >= neg(p.rearReachMax)) {
        legs.gait = 'Draw';
      } else {
        startReposition(rear, swingTarget(rear)); // the Rear Foot swings past to become the front
      }
      return;
    }
    // While the body still moves, compare with the Catch_Step spot, so a Foot that just landed
    // ahead to brake it stays planted. Nearly at rest, compare with the standing spot, so the
    // small drift of a one-Leg tidy step does not trigger another one.
    const moving = abs(c.vel.x) >= FX_ONE >> 1;
    let worst: LegSide | null = null;
    let worstD = p.standTolerance;
    for (const side of ['A', 'B'] as const) {
      const d = abs(sub(legOf(legs, side).footX, moving ? catchX(side) : standX(side)));
      if (d > worstD) {
        worst = side;
        worstD = d;
      }
    }
    if (worst !== null) startReposition(worst, catchX(worst));
  };

  if (gliding) {
    // No new steps while gliding; a swing already under way finishes, then the gait waits in Stand.
    if (legs.swingFrames === 0) {
      legs.gait = 'Stand';
      legs.gaitFrame = 0;
    }
  } else {
    switch (legs.gait) {
    case 'Stand':
      if (legs.swingFrames === 0) decide();
      break;
    case 'Draw':
      if (
        dirIn !== legs.dir || legs.gaitFrame >= p.drawFrames ||
        reachOf(legs.frontLeg, legs.dir) <= p.drawEndReach
      ) {
        legs.gait = 'Release';
        legs.gaitFrame = 0;
        // The Rear Foot lets go at once and swings forward past the body to catch it.
        const rear = otherSide(legs.frontLeg);
        if (legs.swingFrames === 0) startSwing(rear, swingTarget(rear));
      }
      break;
    case 'Release':
      if (legs.swingFrames === 0 && legs.gaitFrame >= p.releaseFrames) decide();
      break;
    case 'Reposition':
      if (legs.swingFrames === 0) decide();
      break;
    }
  }
  // Forces from the Planted Legs.
  const acc: Fx[] = [0, 0, 0];
  const drawing = legs.gait === 'Draw';
  const releasing = legs.gait === 'Release';
  // Draw ramps the length change in; Release ramps it back out.
  let sT: Fx = 0;
  if (drawing || releasing) {
    const s = dirIn === 0 ? FX_ONE : div(Math.abs(input.moveX) * FX_ONE, 127 * FX_ONE);
    const frames = drawing ? p.drawFrames : p.releaseFrames;
    const t = Math.min(FX_ONE, div((legs.gaitFrame + 1) * FX_ONE, frames * FX_ONE));
    sT = mul(s, drawing ? t : sub(FX_ONE, t));
  }
  // One-way grip (see `legForce`): only while a direction is held, the body already moves that
  // way, and it is below `slideMaxSpeed`. Stopping, Catch_Steps and turning around keep full grip
  // so the Legs can brake.
  // With no input the body keeps sliding the way it moves, slowed only by light friction below.
  const along = dirIn * c.vel.x;
  const motion: -1 | 0 | 1 = c.vel.x > 0 ? 1 : c.vel.x < 0 ? -1 : 0;
  const slideDir: -1 | 0 | 1 = dirIn !== 0
    ? (along > 0 && along < p.slideMaxSpeed ? dirIn : 0)
    : (gliding ? motion : 0);
  // Standing balance while no step is under way (see `balanceGain`).
  let balance: Fx = 0;
  if (dirIn === 0 || legs.gait === 'Stand') {
    const mid = (legs.legA.footX + legs.legB.footX) / 2;
    const off = add(sub(c.pos.x, Math.trunc(mid)), mul(p.balanceDamping, c.vel.x));
    balance = clamp(mul(p.balanceGain, off), neg(p.balanceMax), p.balanceMax);
    if (gliding) balance = mul(balance, grip); // balance takes hold with the Suction
  }
  for (const leg of [legs.legA, legs.legB]) {
    if (leg.phase !== 'Planted') continue;
    let target = add(target0, sideSign(leg.side) * balance);
    const suction = hasSuction(legs, leg.side);
    if (leg.side === legs.frontLeg && (drawing || releasing)) {
      target = sub(target0, mul(p.drawShorten, sT));
    } else if (drawing) {
      // A Leg only pushes forward once its Foot is behind its Hip; full push at `standDx` behind.
      const behind = clamp(div(neg(reachOf(leg.side, legs.dir)), standDx), 0, FX_ONE);
      target = Math.min(add(target0, mul(mul(p.pushExtend, sT), behind)), p.maxLegLength);
    }
    legForce(leg, c, target, suction, p, vy0, slideDir, gliding ? grip : FX_ONE, acc);
  }

  if (legs.gait === 'Draw' || legs.gait === 'Release') legs.gaitFrame = Math.min(legs.gaitFrame + 1, GAIT_FRAME_CAP);

  // Light friction while sliding with no input: a fraction of the speed plus a small fixed amount,
  // never more than the speed itself, so the slide eases out and then stops.
  let ax = acc[0]!;
  if (dirIn === 0 && slideDir !== 0) {
    const speed = abs(c.vel.x);
    ax = sub(ax, slideDir * Math.min(speed, add(p.slideFriction, mul(speed, p.slideDrag))));
  }

  // Gliding Feet move with the body (this frame's velocity, as `stepPhysics` will integrate it),
  // less the share their Suction holds back.
  if (gliding) {
    const move = mul(add(c.vel.x, ax), sub(FX_ONE, grip));
    for (const leg of [legs.legA, legs.legB]) {
      if (leg.phase === 'Planted') leg.footX = clampX(add(leg.footX, move), surf);
    }
  }

  return { legs, ax, ay: acc[1]!, aw: mul(acc[2]!, p.legTorqueScale) };
}
