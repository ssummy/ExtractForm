import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { MAX_NAME_BYTES, decodeCorrection, parse, print, type EntitySnapshot, type Message } from './codec';
import { serialize, type Character } from './sim/state';
import { GAIT_PHASES, restingLegs } from './sim/locomotion';

function makeCharacter(id: number): Character {
  return {
    id, spawnSlot: id, name: 'Ball' + id,
    pos: { x: 65536 * id, y: -123 }, vel: { x: -5, y: 7 },
    shape: { kind: 'circle', r: 300 },
    angle: 1, angVel: -2, grounded: true, airJumpsLeft: 1, damage: 500, balance: 6553600,
    mode: 'Idle', attack: null,
    hitstunFrames: 0, knockdownFrames: 0, invulnFrames: 0, shielding: false,
    combo: { hits: 0, totalDamage: 0, attackerId: null }, juggle: false,
    lastInput: { buttons: 0, moveX: 0, moveY: 0 },
    legs: restingLegs(0, 0, 1),
  } as Character;
}

const u8 = fc.integer({ min: 0, max: 0xff });
const i8 = fc.integer({ min: -128, max: 127 });
const u16 = fc.integer({ min: 0, max: 0xffff });
const i16 = fc.integer({ min: -32768, max: 32767 });
const u32 = fc.integer({ min: 0, max: 0xffffffff });

const entity: fc.Arbitrary<EntitySnapshot> = fc.record({ id: u8, x: i16, y: i16, vx: i16, vy: i16, flags: u8 });

const name = fc
  .oneof(fc.string({ maxLength: MAX_NAME_BYTES }), fc.string({ unit: 'binary', maxLength: 8 }))
  .filter((s) => new TextEncoder().encode(s).length <= MAX_NAME_BYTES && s.isWellFormed());

const message: fc.Arbitrary<Message> = fc.oneof(
  fc.record({ t: fc.constant('Input' as const), frame: u32, playerId: u8, buttons: u16, moveX: i8, moveY: i8 }),
  fc.record({ t: fc.constant('Snapshot' as const), frame: u32, entities: fc.array(entity, { maxLength: 255 }) }),
  fc.record({ t: fc.constant('Checksum' as const), frame: u32, value: u32 }),
  fc.record({ t: fc.constant('Join' as const), name }),
  fc.record({ t: fc.constant('JoinAccepted' as const), playerId: u8, frame: u32 }),
  fc.record({ t: fc.constant('JoinRejected' as const), reason: u8 }),
  fc.record({ t: fc.constant('PlayerLeft' as const), playerId: u8 }),
  fc.record({ t: fc.constant('Correction' as const), frame: u32, state: fc.uint8Array({ maxLength: 512 }) }),
  fc.record({ t: fc.constant('Ping' as const), time: u32 }),
  fc.record({ t: fc.constant('Pong' as const), time: u32 }),
);

const KNOWN_TYPES = [
  'Input', 'Snapshot', 'Checksum', 'Join', 'JoinAccepted', 'JoinRejected', 'PlayerLeft', 'Correction', 'Ping', 'Pong',
];

// Arbitrary byte buffers, mutated/truncated/extended valid messages, and unknown type bytes.
const mutatedValid = fc
  .tuple(message, fc.array(fc.tuple(fc.nat(600), u8), { maxLength: 4 }), fc.option(fc.nat(600), { nil: undefined }), fc.uint8Array({ maxLength: 8 }))
  .map(([msg, edits, cut, extra]) => {
    let b = Uint8Array.from(print(msg));
    for (const [i, v] of edits) if (b.length > 0) b[i % b.length] = v;
    if (cut !== undefined) b = b.slice(0, cut % (b.length + 1));
    const out = new Uint8Array(b.length + extra.length);
    out.set(b);
    out.set(extra, b.length);
    return out;
  });
const unknownType = fc
  .tuple(fc.integer({ min: 11, max: 255 }), fc.uint8Array({ maxLength: 16 }))
  .map(([t, rest]) => Uint8Array.from([t, ...rest]));
const anyBytes = fc.oneof(fc.uint8Array({ maxLength: 64 }), mutatedValid, unknownType);

describe('codec properties', () => {
  // Feature: ball-platform-fighter, Property 33: Invalid and malformed messages are rejected
  // **Validates: Requirements 10.6, 11.3**
  it('Property 33: Invalid and malformed messages are rejected', () => {
    fc.assert(
      fc.property(anyBytes, (bytes) => {
        const res = parse(bytes);
        if (res.ok) {
          expect(KNOWN_TYPES).toContain(res.msg.t);
          expect(() => print(res.msg)).not.toThrow();
        } else {
          expect(typeof res.error).toBe('string');
          expect(res.error.trim().length).toBeGreaterThan(0);
        }
      }),
      { numRuns: 500 },
    );
    // Specific rejections
    for (const bytes of [new Uint8Array(0), Uint8Array.of(0), Uint8Array.of(99, 1), Uint8Array.of(9, 1, 0, 0), Uint8Array.of(9, 1, 0, 0, 0, 7), Uint8Array.of(4, 25)]) {
      const res = parse(bytes);
      expect(res.ok).toBe(false);
    }
  });

  // Feature: spring-leg-walking, Property 1: Codec round-trip for Correction payloads carrying the new Leg_State
  // **Validates: Requirements 9.1, 9.2, 9.3, 9.4, 9.5**
  it('Property 25: Correction payloads carrying Leg_State round-trip', () => {
    const fx = fc.integer({ min: -1_000_000, max: 1_000_000 });
    // Encodable Leg_States: when a swing is in progress exactly one Foot is in Swing.
    const legs = fc
      .record({
        xA: fx, xB: fx, yA: fx, yB: fx, target: fx,
        phaseA: fc.constantFrom('Planted' as const, 'Swing' as const),
        phaseB: fc.constantFrom('Planted' as const, 'Swing' as const),
        gait: fc.constantFrom(...GAIT_PHASES),
        gaitFrame: fc.integer({ min: 0, max: 63 }),
        frontLeg: fc.constantFrom('A' as const, 'B' as const),
        dir: fc.constantFrom(1 as const, -1 as const),
        swingFrames: fc.integer({ min: 0, max: 31 }),
      })
      .map((r) => {
        const swinging = r.swingFrames > 0;
        const phaseA = swinging ? (r.phaseA === r.phaseB ? 'Planted' as const : r.phaseA) : r.phaseA;
        const phaseB = swinging ? (phaseA === 'Planted' ? 'Swing' as const : 'Planted' as const) : r.phaseB;
        return {
          legA: { side: 'A' as const, phase: phaseA, footX: r.xA, footY: r.yA },
          legB: { side: 'B' as const, phase: phaseB, footX: r.xB, footY: r.yB },
          gait: r.gait, gaitFrame: r.gaitFrame, frontLeg: r.frontLeg, dir: r.dir,
          swingFrames: r.swingFrames, swingTargetX: swinging ? r.target : 0,
        };
      });
    const base = restingLegs(0, 0, 1);
    fc.assert(
      fc.property(fc.array(legs, { minLength: 1, maxLength: 4 }), u32, (legList, rng) => {
        const characters = legList.map((l, i) => ({ ...makeCharacter(i), legs: { ...base, ...l } }));
        const state = { frame: 5, rngSeed: rng, characters };
        const msg: Message = { t: 'Correction', frame: 5, state: serialize(state) };
        const bytes = print(msg);
        const parsed = parse(bytes);
        expect(parsed.ok).toBe(true);
        if (!parsed.ok || parsed.msg.t !== 'Correction') return;
        expect(parsed.msg).toEqual(msg);
        expect(print(parsed.msg)).toEqual(bytes);
        expect(decodeCorrection(parsed.msg)).toEqual(state);
      }),
      { numRuns: 200 },
    );
  });

  // Feature: ball-platform-fighter, Property 35: Message serialization round trip
  // **Validates: Requirements 11.1, 11.2, 11.4, 11.5**
  it('Property 35: Message serialization round trip', () => {
    fc.assert(
      fc.property(message, (msg) => {
        const bytes = print(msg);
        const parsed = parse(bytes);
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) return;
        expect(parsed.msg).toEqual(msg);
        expect(print(parsed.msg)).toEqual(bytes);
      }),
      { numRuns: 500 },
    );
  });
});
