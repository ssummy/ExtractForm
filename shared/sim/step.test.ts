import { describe, expect, it } from 'vitest';
import { DEFAULT_SIM_CONFIG, toFx } from '../config';
import { checksum, BTN_JUMP, type Character, type InputFrame, type SimState } from './state';
import { step, respawnFrames } from './step';
import { createStage } from './stage';
import {
  DEFAULT_LOCOMOTION_PARAMS, restingLegs, rideHeightCenterY, supportSurface,
} from './locomotion';

const cfg = DEFAULT_SIM_CONFIG;

function makeChar(id: number, x: number, y: number): Character {
  return {
    id, spawnSlot: id, name: 'c' + id,
    pos: { x: toFx(x), y: toFx(y) }, vel: { x: 0, y: 0 },
    shape: { kind: 'circle', r: toFx(20) },
    angle: 0, angVel: 0, grounded: false, airJumpsLeft: 1, damage: 0, balance: toFx(100),
    mode: 'Idle', attack: null, hitstunFrames: 0, knockdownFrames: 0, invulnFrames: 0,
    shielding: false, combo: null, juggle: false,
    lastInput: { buttons: 0, moveX: 0, moveY: 0 },
    legs: restingLegs(0, 0, 1),
  };
}

describe('step', () => {
  it('advances frame, updates lastInput, and is deterministic', () => {
    const s: SimState = { frame: 0, rngSeed: 1, characters: [makeChar(0, -300, 300), makeChar(1, 300, 300)] };
    const ins: InputFrame[] = [{ buttons: BTN_JUMP, moveX: 100, moveY: 0 }, { buttons: 0, moveX: -50, moveY: 0 }];
    const a = step(s, ins, cfg);
    const b = step(s, ins, cfg);
    expect(a.frame).toBe(1);
    expect(a.characters[0]!.lastInput).toEqual(ins[0]);
    expect(checksum(a)).toBe(checksum(b));
    expect(s.frame).toBe(0);
  });

  it('eliminates outside the blast boundary and respawns after the delay', () => {
    let s: SimState = { frame: 0, rngSeed: 1, characters: [makeChar(0, 0, 2000)] };
    s = step(s, [], cfg);
    expect(s.characters[0]!.mode).toBe('Dead');
    for (let i = 0; i < respawnFrames(cfg); i++) s = step(s, [], cfg);
    const c = s.characters[0]!;
    expect(c.mode).toBe('Idle');
    expect(c.balance).toBe(toFx(100));
    expect(c.pos.y).toBeLessThan(toFx(400));
  });

  it('respawns at its dedicated spawn slot regardless of list position', () => {
    const c = { ...makeChar(5, 0, 2000), spawnSlot: 9 };
    let s: SimState = { frame: 0, rngSeed: 1, characters: [c] };
    for (let i = 0; i <= respawnFrames(cfg); i++) s = step(s, [], cfg);
    const p = createStage(cfg).spawnPoints[9]!;
    const out = s.characters[0]!;
    // x is the raw spawn x; y is Ride_Height above the Support_Surface under the spawn point.
    const surf = supportSurface(createStage(cfg), p.x, p.y)!;
    expect(out.pos).toEqual({ x: p.x, y: rideHeightCenterY(out, surf.y, DEFAULT_LOCOMOTION_PARAMS) });
    expect(out.grounded).toBe(true);
    expect(out.legs.legA.phase).toBe('Planted');
    expect(out.legs.legB.phase).toBe('Planted');
  });
});
