import { describe, expect, it } from 'vitest';
import { decodeCorrection, parse, print, type Message } from './codec';
import { checksum, serialize, type Character, type SimState } from './sim/state';
import { restingLegs } from './sim/locomotion';

function makeChar(id: number): Character {
  return {
    id, spawnSlot: id, name: 'Ball' + id,
    pos: { x: 65536 * id, y: -123 }, vel: { x: -5, y: 7 },
    shape: id % 2 ? { kind: 'ellipse', rx: 100, ry: 200 } : { kind: 'circle', r: 300 },
    angle: 1, angVel: -2, grounded: true, airJumpsLeft: 1, damage: 500 + id, balance: 6553600,
    mode: 'Attack', attack: { phase: 'active', frame: 3 },
    hitstunFrames: 4, knockdownFrames: 5, invulnFrames: 6, shielding: false,
    combo: { hits: 2, totalDamage: 900, attackerId: id ? 0 : null }, juggle: true,
    lastInput: { buttons: 0x0a, moveX: -128, moveY: 127 },
    legs: restingLegs(1, 2, id ? -1 : 1),
  };
}

const makeState = (n: number): SimState => ({
  frame: 1234,
  rngSeed: 99,
  characters: Array.from({ length: n }, (_, i) => makeChar(i)),
});

const correctionOf = (s: SimState): Extract<Message, { t: 'Correction' }> => ({
  t: 'Correction',
  frame: s.frame >>> 0,
  state: serialize(s),
});

describe('Correction codec', () => {
  it.each([0, 2, 50])('round-trips %i characters and preserves the checksum', (n) => {
    const s = makeState(n);
    const bytes = print(correctionOf(s));
    expect(bytes.length).toBe(1 + 4 + 2 + serialize(s).length);
    const r = parse(bytes);
    expect(r.ok).toBe(true);
    if (!r.ok || r.msg.t !== 'Correction') throw new Error('bad parse');
    expect(r.msg).toEqual(correctionOf(s));
    const decoded = decodeCorrection(r.msg);
    expect(decoded).toEqual(s);
    expect(checksum(decoded)).toBe(checksum(s));
  });

  it('rejects truncated, over-long and trailing-byte buffers without throwing', () => {
    const bytes = print(correctionOf(makeState(2)));
    for (const cut of [1, 5, 6, 7, bytes.length - 1]) expect(parse(bytes.subarray(0, cut)).ok).toBe(false);
    const trailing = new Uint8Array(bytes.length + 1);
    trailing.set(bytes);
    expect(parse(trailing).ok).toBe(false);
    const lying = bytes.slice();
    lying[5] = 0xff;
    lying[6] = 0xff;
    expect(parse(lying).ok).toBe(false);
  });

  it('print throws RangeError for invalid state fields', () => {
    expect(() => print({ t: 'Correction', frame: 0, state: new Uint8Array(0x10000) })).toThrow(RangeError);
    expect(() => print({ t: 'Correction', frame: -1, state: new Uint8Array(1) })).toThrow(RangeError);
    expect(() => print({ t: 'Correction', frame: 0, state: [] as unknown as Uint8Array })).toThrow(RangeError);
  });

  it('round-trips non-resting Leg_State through print/parse/decodeCorrection', () => {
    const s = makeState(2);
    const c = s.characters[0]!;
    c.legs = {
      ...c.legs,
      legA: { ...c.legs.legA, phase: 'Swing', footX: -4321, footY: 777 },
      gait: 'Reposition', gaitFrame: 17, frontLeg: 'A', dir: -1, swingFrames: 3, swingTargetX: 99999,
    };
    const r = parse(print(correctionOf(s)));
    if (!r.ok || r.msg.t !== 'Correction') throw new Error('bad parse');
    expect(decodeCorrection(r.msg)).toEqual(s);
  });

  it('Input message format is unchanged (11 bytes, fixed layout)', () => {
    const bytes = print({ t: 'Input', frame: 0x01020304, playerId: 7, buttons: 0x0a0b, moveX: -1, moveY: 127 });
    expect(Array.from(bytes)).toEqual([1, 4, 3, 2, 1, 7, 0x0b, 0x0a, 0xff, 127]);
  });

  it('decodeCorrection throws RangeError for out-of-range Leg_State in the payload', () => {
    const s = makeState(1);
    const base = serialize(s);
    const legStart = base.length - 24; // Leg_State block is the tail of the last character record
    const corrupt = (offset: number, value: number): Message & { t: 'Correction' } => {
      const st = base.slice();
      st[legStart + offset] = value;
      return { t: 'Correction', frame: s.frame >>> 0, state: st };
    };
    // Reserved flag bit 17 set; swingTargetX non-zero with no swing.
    for (const [off, val] of [[22, 0x02], [16, 5]] as const) {
      const msg = corrupt(off, val);
      const parsed = parse(print(msg)); // framing is still valid
      expect(parsed.ok).toBe(true);
      expect(() => decodeCorrection(msg)).toThrow(RangeError);
    }
  });

  it('decodeCorrection throws RangeError on garbage payload or frame mismatch', () => {
    expect(() => decodeCorrection({ t: 'Correction', frame: 0, state: new Uint8Array(3) })).toThrow(RangeError);
    const s = makeState(1);
    expect(() => decodeCorrection({ ...correctionOf(s), frame: s.frame + 1 })).toThrow(RangeError);
  });
});
