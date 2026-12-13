import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  ATTACK_PHASES,
  CHARACTER_MODES,
  MAX_CHARACTER_NAME_BYTES,
  checksum,
  deserialize,
  serialize,
  type Character,
  type CharacterShape,
  type SimState,
} from './state';
import type { LegSide, LegState, LocomotionState } from './locomotion';
import { GAIT_PHASES } from './locomotion';

const i32 = fc.integer({ min: -2147483648, max: 2147483647 });
const u8 = fc.integer({ min: 0, max: 255 });
const u16 = fc.integer({ min: 0, max: 65535 });
const u32 = fc.integer({ min: 0, max: 4294967295 });

const nameArb = fc
  .string({ unit: 'grapheme', maxLength: 24 })
  .filter((s) => new TextEncoder().encode(s).length <= MAX_CHARACTER_NAME_BYTES && s.isWellFormed());

const shapeArb: fc.Arbitrary<CharacterShape> = fc.oneof(
  i32.map((r): CharacterShape => ({ kind: 'circle', r })),
  fc.record({ rx: i32, ry: i32 }).map(({ rx, ry }): CharacterShape => ({ kind: 'ellipse', rx, ry })),
);

/** Encodable Leg_States: when a swing is in progress exactly one Foot is in Swing. */
const legsArb: fc.Arbitrary<LocomotionState> = fc
  .record({
    footXA: i32, footXB: i32, footYA: i32, footYB: i32,
    phaseA: fc.constantFrom('Planted' as const, 'Swing' as const),
    phaseB: fc.constantFrom('Planted' as const, 'Swing' as const),
    gait: fc.constantFrom(...GAIT_PHASES),
    gaitFrame: fc.integer({ min: 0, max: 63 }),
    frontLeg: fc.constantFrom('A' as const, 'B' as const),
    dir: fc.constantFrom(1 as const, -1 as const),
    swingFrames: fc.integer({ min: 0, max: 31 }),
    swingTargetX: i32,
  })
  .map((r): LocomotionState => {
    const swinging = r.swingFrames > 0;
    const phaseA = swinging ? (r.phaseA === r.phaseB ? 'Planted' : r.phaseA) : r.phaseA;
    const phaseB = swinging ? (phaseA === 'Planted' ? 'Swing' : 'Planted') : r.phaseB;
    const leg = (side: LegSide, phase: LegState['phase'], x: number, y: number): LegState => ({
      side, phase, footX: x, footY: y,
    });
    return {
      legA: leg('A', phaseA, r.footXA, r.footYA),
      legB: leg('B', phaseB, r.footXB, r.footYB),
      gait: r.gait, gaitFrame: r.gaitFrame, frontLeg: r.frontLeg, dir: r.dir,
      swingFrames: r.swingFrames, swingTargetX: swinging ? r.swingTargetX : 0,
    };
  });const characterArb: fc.Arbitrary<Character> = fc.record({
  id: u8,
  spawnSlot: u8,
  name: nameArb,
  pos: fc.record({ x: i32, y: i32 }),
  vel: fc.record({ x: i32, y: i32 }),
  shape: shapeArb,
  angle: i32,
  angVel: i32,
  grounded: fc.boolean(),
  airJumpsLeft: u8,
  damage: i32,
  balance: i32,
  mode: fc.constantFrom(...CHARACTER_MODES),
  attack: fc.option(fc.record({ phase: fc.constantFrom(...ATTACK_PHASES), frame: u8 }), { nil: null }),
  hitstunFrames: u16,
  knockdownFrames: u16,
  invulnFrames: u16,
  shielding: fc.boolean(),
  combo: fc.option(
    fc.record({ hits: u8, totalDamage: i32, attackerId: fc.option(u8, { nil: null }) }),
    { nil: null },
  ),
  juggle: fc.boolean(),
  lastInput: fc.record({
    buttons: u16,
    moveX: fc.integer({ min: -128, max: 127 }),
    moveY: fc.integer({ min: -128, max: 127 }),
  }),
  legs: legsArb,
});

const simStateArb: fc.Arbitrary<SimState> = fc.record({
  frame: u32,
  rngSeed: u32,
  characters: fc.array(characterArb, { minLength: 1, maxLength: 50 }),
});

describe('SimState serialization properties', () => {
  // Feature: ball-platform-fighter, Property 26: Simulation state serialization round trip
  // **Validates: Requirements 8.9**
  it('Property 26: deserialize(serialize(s)) equals s, with a stable checksum', () => {
    fc.assert(
      fc.property(simStateArb, (state) => {
        const bytes = serialize(state);
        const restored = deserialize(bytes);
        expect(restored).toEqual(state);
        expect(checksum(restored)).toBe(checksum(state));
        expect(serialize(restored)).toEqual(bytes);
      }),
      { numRuns: 200 },
    );
  });
});
