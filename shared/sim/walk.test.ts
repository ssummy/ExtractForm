import { describe, expect, it } from 'vitest';
import { DEFAULT_SIM_CONFIG, fromFx, toFx } from '../config';
import { shapeForCharacter } from '../characters';
import { createStage } from './stage';
import { placeAtSpawn, step } from './step';
import { DEFAULT_PHYSICS_PARAMS } from './physics';
import {
  DEFAULT_LOCOMOTION_PARAMS, hasSuction, hipPosition, isDrawSuction, restingLegs, stepLegs, validateLocomotionParams,
} from './locomotion';
import { BTN_JUMP, checksum, type Character, type InputFrame, type SimState } from './state';

// Feature: spring-leg-walking. Scripted-input scenarios with the default configuration.

const cfg = DEFAULT_SIM_CONFIG;
const stage = createStage(cfg);
const lp = DEFAULT_LOCOMOTION_PARAMS;
const BALL = 0;
const OVAL = 1;

function spawn(kind: number): SimState {
  const c: Character = {
    id: 0, spawnSlot: 0, name: 'a', pos: { x: 0, y: 0 }, vel: { x: 0, y: 0 },
    shape: shapeForCharacter(kind, cfg), angle: 0, angVel: 0, grounded: false, airJumpsLeft: 1,
    damage: 0, balance: toFx(100), mode: 'Idle', attack: null, hitstunFrames: 0, knockdownFrames: 0,
    invulnFrames: 0, shielding: false, combo: null, juggle: false,
    lastInput: { buttons: 0, moveX: 0, moveY: 0 }, legs: restingLegs(0, 0, 1),
  };
  placeAtSpawn(c, stage.spawnPoints[0]!, stage);
  return { frame: 0, rngSeed: 1, characters: [c] };
}

const input = (moveX: number, buttons = 0): InputFrame => ({ buttons, moveX, moveY: 0 });
const IDLE = input(0);
const RIGHT = input(127);
const LEFT = input(-127);

/** Runs `n` frames with `inp` and returns the character after each frame. */
function run(s: SimState, inp: InputFrame, n: number): { s: SimState; trace: Character[] } {
  const trace: Character[] = [];
  for (let i = 0; i < n; i++) {
    s = step(s, [inp], cfg);
    trace.push(s.characters[0]!);
  }
  return { s, trace };
}

const ch = (s: SimState): Character => s.characters[0]!;
const clearance = (c: Character): number =>
  fromFx(stage.ground.y0) - (fromFx(c.pos.y) + fromFx(c.shape.kind === 'circle' ? c.shape.r : c.shape.ry));

describe.each([
  ['Oval', OVAL],
  ['Ball', BALL],
])('spring-leg walking: %s', (_name, kind) => {
  it('stands on two splayed Legs at Ride_Height without drifting (Req 1.2, 1.3, 2.7, 6.5)', () => {
    let { s } = run(spawn(kind), IDLE, 90);
    const c = ch(s);
    expect(Math.abs(clearance(c) - fromFx(lp.rideHeight))).toBeLessThan(0.5);
    expect(c.legs.gait).toBe('Stand');
    expect(c.legs.legA.footX).toBeLessThan(c.pos.x);
    expect(c.legs.legB.footX).toBeGreaterThan(c.pos.x);
    const x0 = fromFx(c.pos.x);
    s = run(s, IDLE, 60).s;
    expect(Math.abs(fromFx(ch(s).pos.x) - x0)).toBeLessThan(0.5);
  });

  it('walks right with alternating, crossing Legs and reaches minWalkSpeed (Req 6.3)', () => {
    const start = run(spawn(kind), IDLE, 60).s;
    const { trace } = run(start, RIGHT, 120);
    const dist = fromFx(trace[119]!.pos.x) - fromFx(ch(start).pos.x);
    const maxVx = Math.max(...trace.map((c) => fromFx(c.vel.x)));
    expect(dist).toBeGreaterThan(60);
    expect(maxVx).toBeGreaterThanOrEqual(fromFx(lp.minWalkSpeed));
    // The body stays up on its Legs the whole time (Req 2.8).
    for (const c of trace) {
      expect(c.grounded).toBe(true);
      expect(clearance(c)).toBeGreaterThan(0);
    }
    // The Legs take turns: each one is the sucking Front_Leg of some Draw (Req 3.7, 4.4).
    const gaits = new Set(trace.map((c) => c.legs.gait));
    expect(gaits.has('Draw') && gaits.has('Release')).toBe(true);
    expect(trace.some((c) => isDrawSuction(c.legs, 'A'))).toBe(true);
    expect(trace.some((c) => isDrawSuction(c.legs, 'B'))).toBe(true);
    let swaps = 0;
    for (let i = 1; i < trace.length; i++) if (trace[i]!.legs.frontLeg !== trace[i - 1]!.legs.frontLeg) swaps++;
    expect(swaps).toBeGreaterThanOrEqual(8);
    // The Feet cross: at some point Leg A's Foot is in front of Leg B's.
    expect(trace.some((c) => c.legs.legA.footX > c.legs.legB.footX)).toBe(true);
  });

  it('walks left as the mirror image of walking right', () => {
    const start = run(spawn(kind), IDLE, 60).s;
    const r = run(start, RIGHT, 120).trace[119]!;
    const l = run(start, LEFT, 120).trace[119]!;
    const x0 = fromFx(ch(start).pos.x);
    expect(fromFx(l.pos.x) - x0).toBeCloseTo(-(fromFx(r.pos.x) - x0), 0);
  });

  it('slides to a stop and settles in Stand within 100 frames of releasing the direction (Req 3.9, 6.4)', () => {
    let s = run(spawn(kind), IDLE, 60).s;
    s = run(s, RIGHT, 120).s;
    const stopped = run(s, IDLE, 100).s;
    const c = ch(stopped);
    expect(c.legs.gait).toBe('Stand');
    expect(Math.abs(fromFx(c.vel.x))).toBeLessThan(0.05);
    // Upright within 60 frames of settling (Req 5.4).
    if (kind === OVAL) expect(Math.abs(fromFx(ch(run(stopped, IDLE, 60).s).angle))).toBeLessThan(0.02);
  });

  it('turns around when the direction reverses, with no Turn state (Req 3.14)', () => {
    let s = run(spawn(kind), IDLE, 60).s;
    s = run(s, RIGHT, 60).s;
    const { trace } = run(s, LEFT, 60);
    expect(fromFx(trace[59]!.pos.x)).toBeLessThan(fromFx(trace[29]!.pos.x) - 20);
    expect(trace[59]!.legs.dir).toBe(-1);
  });

  it('a shove during a Walk interrupts it, then the Legs recover to Stand (Req 7.1, 7.3)', () => {
    let s = run(spawn(kind), IDLE, 60).s;
    s = run(s, RIGHT, 40).s;
    const c0 = ch(s);
    expect(fromFx(c0.vel.x)).toBeGreaterThan(1);
    s = { ...s, characters: [{ ...c0, vel: { x: c0.vel.x - toFx(6), y: c0.vel.y } }] };
    const hit = run(s, RIGHT, 8);
    // Forward progress stops even though the direction is still held.
    expect(Math.min(...hit.trace.map((c) => fromFx(c.vel.x)))).toBeLessThan(0.2);
    const c = ch(run(hit.s, IDLE, 120).s);
    expect(c.legs.gait).toBe('Stand');
    expect(c.grounded).toBe(true);
    expect(Math.abs(fromFx(c.vel.x))).toBeLessThan(0.05);
  });

  it('a hard shove makes a Foot let go and catch the body (Req 7.2, 7.6)', () => {
    let s = run(spawn(kind), IDLE, 60).s;
    const c0 = ch(s);
    s = { ...s, characters: [{ ...c0, vel: { x: c0.vel.x + toFx(8), y: c0.vel.y } }] };
    const hit = run(s, IDLE, 6).trace;
    expect(hit.some((c) => c.legs.legA.phase === 'Swing' || c.legs.legB.phase === 'Swing')).toBe(true);
    const c = ch(run(s, IDLE, 120).s);
    expect(c.legs.gait).toBe('Stand');
    expect(Math.abs(fromFx(c.vel.x))).toBeLessThan(0.05);
  });
  it('jumps with exact takeoff speed and keeps horizontal velocity (Req 2.10, 8.5)', () => {
    let s = run(spawn(kind), IDLE, 60).s;
    s = run(s, RIGHT, 30).s;
    const before = ch(s);
    const after = ch(step(s, [input(127, BTN_JUMP)], cfg));
    expect(after.vel.y).toBe(-DEFAULT_PHYSICS_PARAMS.jumpSpeed);
    expect(after.grounded).toBe(false);
    expect(after.legs.legA.phase).toBe('Swing');
    expect(after.legs.legB.phase).toBe('Swing');
    // Air control may add to vx, but the Legs take nothing away at takeoff.
    expect(after.vel.x).toBeGreaterThanOrEqual(before.vel.x);
  });

  it('lands on both Feet within 3 frames and returns to Stand (Req 8.2)', () => {
    let s = run(spawn(kind), IDLE, 60).s;
    s = step(s, [input(0, BTN_JUMP)], cfg);
    let landedAt = -1;
    for (let i = 0; i < 120 && landedAt < 0; i++) {
      s = step(s, [IDLE], cfg);
      if (ch(s).grounded) landedAt = i;
    }
    expect(landedAt).toBeGreaterThan(0);
    s = run(s, IDLE, 3).s;
    expect(ch(s).legs.legA.phase).toBe('Planted');
    expect(ch(s).legs.legB.phase).toBe('Planted');
  });

  it('is deterministic for identical inputs (Req 9.7)', () => {
    const script = (s0: SimState): number => {
      let s = s0;
      for (let i = 0; i < 200; i++) s = step(s, [i < 100 ? RIGHT : i < 150 ? LEFT : IDLE], cfg);
      return checksum(s);
    };
    expect(script(spawn(kind))).toBe(script(spawn(kind)));
  });
});

describe('spring-leg walking: Ellipse lean', () => {
  it('the Oval leans toward the Step_Direction during its first Draw (Req 5.3)', () => {
    const start = run(spawn(OVAL), IDLE, 60).s;
    const { trace } = run(start, RIGHT, 40);
    const firstDraw = trace.filter((c, i) => c.legs.gait === 'Draw' && trace.slice(0, i).every((p) => p.legs.gait !== 'Release'));
    expect(firstDraw.length).toBeGreaterThan(0);
    expect(Math.max(...firstDraw.map((c) => fromFx(c.angle)))).toBeGreaterThan(0.05);
  });
});

describe('stepLegs', () => {
  const standing = (): Character => ch(run(spawn(OVAL), IDLE, 60).s);

  it('applies no Leg force and ignores input in Hitstun or Knockdown (Req 8.3)', () => {
    for (const mode of ['Hitstun', 'Knockdown'] as const) {
      const c = { ...standing(), mode };
      const r = stepLegs(c.legs, c, RIGHT, stage, lp, cfg.gravity);
      expect([r.ax, r.ay, r.aw]).toEqual([0, 0, 0]);
      expect(r.legs.legA.phase).toBe('Swing');
      expect(r.legs.legB.phase).toBe('Swing');
      expect(r.legs.gait).toBe('Stand');
    }
  });

  it('applies no Leg force while airborne (Req 8.1)', () => {
    const c = { ...standing(), grounded: false };
    const r = stepLegs(c.legs, c, RIGHT, stage, lp, cfg.gravity);
    expect([r.ax, r.ay, r.aw]).toEqual([0, 0, 0]);
  });

  it('leaves Leg_State unchanged while Dead', () => {
    const c = { ...standing(), mode: 'Dead' as const };
    const r = stepLegs(c.legs, c, RIGHT, stage, lp, cfg.gravity);
    expect(r.legs).toEqual(c.legs);
    expect(r.legs).not.toBe(c.legs);
  });

  it('carries the body weight exactly while standing at rest (Req 2.6)', () => {
    const c = standing();
    // Gravity has been added to vel.y by applyMotion before stepLegs runs.
    const r = stepLegs(c.legs, { ...c, vel: { x: 0, y: cfg.gravity } }, IDLE, stage, lp, cfg.gravity);
    expect(fromFx(r.ay)).toBeCloseTo(-fromFx(cfg.gravity), 2);
    expect(fromFx(r.ax)).toBeCloseTo(0, 2);
  });

  it('gives Suction only while standing and to the Front_Leg in a Draw (Req 4.4)', () => {
    const legs = standing().legs;
    expect(hasSuction(legs, 'A') && hasSuction(legs, 'B')).toBe(true);
    const draw = { ...legs, gait: 'Draw' as const, frontLeg: 'B' as const };
    expect(hasSuction(draw, 'B')).toBe(true);
    expect(hasSuction(draw, 'A')).toBe(false);
    expect(isDrawSuction(draw, 'B')).toBe(true);
    for (const gait of ['Release', 'Reposition'] as const) {
      expect(hasSuction({ ...legs, gait }, 'A')).toBe(false);
      expect(hasSuction({ ...legs, gait }, 'B')).toBe(false);
    }
  });
});

describe('validateLocomotionParams (Req 10.3)', () => {
  const ok = (): string[] => validateLocomotionParams(lp, cfg, DEFAULT_PHYSICS_PARAMS.maxSpeed);

  it('accepts the defaults', () => {
    expect(ok()).toEqual([]);
  });

  it('rejects invalid values with one message each', () => {
    const bad = {
      ...lp,
      drawFrames: 0,
      standAngle: toFx(1.2),
      suctionForce: toFx(-1),
      maxLegLength: toFx(10),
      hipDepth: toFx(25),
    };
    const errs = validateLocomotionParams(bad, cfg, DEFAULT_PHYSICS_PARAMS.maxSpeed);
    expect(errs).toEqual(expect.arrayContaining([
      'drawFrames must be an integer in [1, 31]',
      'standAngle must be in (0, 45 degrees]',
      'suctionForce must be >= 0',
      'hipDepth must be >= 0 and inside the body',
    ]));
  });

  it('rejects springs too weak to hold the body and too-short Legs', () => {
    const errs = validateLocomotionParams(
      { ...lp, springStiffness: toFx(0.01), maxLegLength: toFx(20) }, cfg, DEFAULT_PHYSICS_PARAMS.maxSpeed,
    );
    expect(errs).toContain('springStiffness * standing Leg length * cos(standAngle) must be greater than gravity');
    expect(errs).toContain('maxLegLength must be greater than the standing Leg length plus pushExtend');
  });
});

describe('spring-leg walking: sliding Hips', () => {
  it('each Hip slides toward its own Foot, limited to hipSpan', () => {
    const c = ch(run(spawn(OVAL), IDLE, 60).s);
    const rel = (side: 'A' | 'B'): number => fromFx(hipPosition(c, side).x) - fromFx(c.pos.x);
    expect(rel('A')).toBeCloseTo(-fromFx(lp.hipSpan), 3);
    expect(rel('B')).toBeCloseTo(fromFx(lp.hipSpan), 3);
    const crossed = { ...c, legs: { ...c.legs, legA: { ...c.legs.legA, footX: c.pos.x + toFx(3) } } };
    expect(fromFx(hipPosition(crossed, 'A').x) - fromFx(c.pos.x)).toBeCloseTo(3, 3);
  });

  it('a steady Walk leans the Oval forward by a small, steady angle', () => {
    const start = run(spawn(OVAL), IDLE, 60).s;
    const late = run(start, RIGHT, 120).trace.slice(60).map((c) => fromFx(c.angle));
    expect(Math.min(...late)).toBeGreaterThan(0);
    expect(Math.max(...late)).toBeLessThan(0.25);
  });
});

describe('spring-leg walking: one-way grip', () => {
  it('while walking below slideMaxSpeed, the Legs never push the body back', () => {
    for (const kind of [OVAL, BALL]) {
      const { trace } = run(run(spawn(kind), IDLE, 60).s, RIGHT, 200);
      let checked = 0;
      for (const c of trace) {
        const v = c.vel.x;
        if (v <= 0 || v >= lp.slideMaxSpeed) continue;
        // stepLegs sees vel.y after gravity, as in stepPhysics.
        const r = stepLegs(c.legs, c, RIGHT, stage, lp, cfg.gravity);
        expect(r.ax).toBeGreaterThanOrEqual(0);
        checked++;
      }
      expect(checked).toBeGreaterThan(50);
    }
  });

  it('the Feet grip again at slideMaxSpeed, which caps the walking speed', () => {
    for (const kind of [OVAL, BALL]) {
      const { trace } = run(run(spawn(kind), IDLE, 60).s, RIGHT, 300);
      const late = trace.slice(120).map((c) => fromFx(c.vel.x));
      expect(Math.max(...late)).toBeLessThan(fromFx(lp.slideMaxSpeed) + 1);
      expect(late.reduce((a, b) => a + b, 0) / late.length).toBeGreaterThan(fromFx(lp.slideMaxSpeed) - 1);
    }
  });

  it('after release the body slides, slowed only by light friction, until slideStopSpeed (Req 6.8)', () => {
    for (const kind of [OVAL, BALL]) {
      const s = run(run(spawn(kind), IDLE, 60).s, RIGHT, 120).s;
      const { trace } = run(s, IDLE, 100);
      let sliding = 0;
      for (const k of trace) {
        const v = k.vel.x;
        if (v < lp.slideStopSpeed || v >= lp.slideMaxSpeed) continue;
        // The Legs add nothing backward; the whole slowdown is the friction.
        const friction = Math.min(v, lp.slideFriction + Math.round((v * lp.slideDrag) / 65536));
        const r = stepLegs(k.legs, k, IDLE, stage, lp, cfg.gravity);
        expect(r.ax).toBeGreaterThanOrEqual(-friction - 2);
        sliding++;
      }
      // A long, smooth slide (over half a second), then the Legs stop it.
      expect(sliding).toBeGreaterThan(30);
      expect(Math.abs(fromFx(trace[99]!.vel.x))).toBeLessThan(0.05);
    }
  });

  it('below slideStopSpeed with no input the Feet grip both ways, so the Legs finish the stop (Req 6.9)', () => {
    for (const kind of [OVAL, BALL]) {
      const s = run(run(spawn(kind), IDLE, 60).s, RIGHT, 120).s;
      const { trace } = run(s, IDLE, 100);
      expect(trace.some((k) => k.vel.x > 0 && k.vel.x < lp.slideStopSpeed &&
        stepLegs(k.legs, k, IDLE, stage, lp, cfg.gravity).ax < -lp.slideFriction)).toBe(true);
    }
  });
});

describe('spring-leg walking: waiting glide', () => {
  // "Waiting" = no direction pressed.
  for (const [name, kind] of [['Oval', OVAL], ['Ball', BALL]] as const) {
    it(`${name}: after a Walk, both Feet glide planted with no steps and the body stays level`, () => {
      const s = run(run(spawn(kind), IDLE, 60).s, RIGHT, 120).s;
      const { trace } = run(s, IDLE, 100);
      // The swing under way at release may finish; after that no Foot leaves the ground.
      const settled = trace.slice(10);
      for (const c of settled) {
        expect(c.legs.legA.phase).toBe('Planted');
        expect(c.legs.legB.phase).toBe('Planted');
      }
      const ys = trace.map((c) => fromFx(c.pos.y));
      expect(Math.max(...ys) - Math.min(...ys)).toBeLessThan(5);
      // Speed only ever falls: no frame-to-frame jolt bigger than 0.25 units per frame.
      for (let i = 1; i < trace.length; i++) {
        expect(Math.abs(fromFx(trace[i]!.vel.x) - fromFx(trace[i - 1]!.vel.x))).toBeLessThan(0.25);
      }
    });
  }

  it('the gliding Feet stay ahead of the body by the catch lead, so the springs can take over', () => {
    const s = run(run(spawn(OVAL), IDLE, 60).s, RIGHT, 120).s;
    const c = ch(run(s, IDLE, 40).s);
    const mid = (fromFx(c.legs.legA.footX) + fromFx(c.legs.legB.footX)) / 2 - fromFx(c.pos.x);
    // The Feet ease toward a lead that shrinks as the body slows, so they trail it slightly.
    expect(mid).toBeGreaterThan(0);
    expect(Math.abs(mid - fromFx(c.vel.x) * fromFx(lp.catchLead))).toBeLessThan(1.5);
  });
});