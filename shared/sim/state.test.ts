import { describe, expect, it } from 'vitest';
import { checksum, deserialize, serialize, type Character, type SimState } from './state';
import { restingLegs } from './locomotion';

function makeChar(id: number): Character {
  return {
    id, spawnSlot: id + 7, name: 'Bäll' + id,
    pos: { x: 65536 * id, y: -123 }, vel: { x: -5, y: 7 },
    shape: id % 2 ? { kind: 'ellipse', rx: 100, ry: 200 } : { kind: 'circle', r: 300 },
    angle: 1, angVel: -2, grounded: true, airJumpsLeft: 1, damage: 500, balance: 6553600,
    mode: 'Attack', attack: { phase: 'active', frame: 3 },
    hitstunFrames: 4, knockdownFrames: 5, invulnFrames: 6, shielding: false,
    combo: { hits: 2, totalDamage: 900, attackerId: id ? 0 : null }, juggle: true,
    lastInput: { buttons: 0x0a, moveX: -128, moveY: 127 },
    legs: restingLegs(1, 2, id ? -1 : 1),
  };
}

describe('SimState serialization', () => {
  it('round-trips a state with varied characters', () => {
    const s: SimState = { frame: 4000000000, rngSeed: 123, characters: [makeChar(0), makeChar(1)] };
    s.characters.push({ ...makeChar(2), attack: null, combo: null });
    expect(deserialize(serialize(s))).toEqual(s);
  });

  it('round-trips an empty state', () => {
    const s: SimState = { frame: 0, rngSeed: 0, characters: [] };
    expect(deserialize(serialize(s))).toEqual(s);
  });

  it('rejects truncated buffers', () => {
    const buf = serialize({ frame: 1, rngSeed: 2, characters: [makeChar(0)] });
    expect(() => deserialize(buf.subarray(0, buf.length - 1))).toThrow(RangeError);
  });

  it('checksum is stable and sensitive to changes', () => {
    const s: SimState = { frame: 1, rngSeed: 2, characters: [makeChar(0)] };
    const c = checksum(s);
    expect(checksum(deserialize(serialize(s)))).toBe(c);
    s.characters[0]!.pos.x += 1;
    expect(checksum(s)).not.toBe(c);
  });
});
