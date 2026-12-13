import { describe, expect, it } from 'vitest';
import { DEFAULT_SIM_CONFIG, toFx } from '../config';
import { serialize, type Character, type InputFrame, type SimState } from './state';
import { step } from './step';
import { cloneCharacter } from './physics';
import { restingLegs } from './locomotion';

const cfg = DEFAULT_SIM_CONFIG;

/** Serialized bytes per Character before Leg_State was added (see CHAR_SIZE layout in state.ts). */
const PRE_LEG_CHAR_BYTES = 94;
const MAX_LEG_BYTES_PER_CHARACTER = 24;

function makeChar(id: number): Character {
  return {
    id, spawnSlot: id, name: 'c' + id,
    pos: { x: toFx(-1200 + id * 48), y: toFx(300) }, vel: { x: 0, y: 0 },
    shape: { kind: 'circle', r: toFx(20) },
    angle: 0, angVel: 0, grounded: false, airJumpsLeft: 1, damage: 0, balance: toFx(100),
    mode: 'Idle', attack: null, hitstunFrames: 0, knockdownFrames: 0, invulnFrames: 0,
    shielding: false, combo: null, juggle: false,
    lastInput: { buttons: 0, moveX: 0, moveY: 0 },
    legs: restingLegs(0, 0, 1),
  };
}

function makeState(n: number): SimState {
  return { frame: 0, rngSeed: 1, characters: Array.from({ length: n }, (_, i) => makeChar(i)) };
}

/** Collects every distinct object reachable from `root`. */
function reachableObjects(root: unknown, seen = new Set<object>()): Set<object> {
  if (root !== null && typeof root === 'object' && !seen.has(root)) {
    seen.add(root);
    for (const v of Object.values(root)) reachableObjects(v, seen);
  }
  return seen;
}

describe('locomotion performance (Requirement 12)', () => {
  it('12.1: Leg overhead on a 50-Character step is at most 2 ms per frame', () => {
    const frames = 120;
    const inputs: InputFrame[] = Array.from({ length: 50 }, (_, i) => ({
      buttons: 0, moveX: i % 2 === 0 ? 100 : -100, moveY: 0,
    }));
    // Let characters settle onto the ground first.
    let s = makeState(50);
    for (let i = 0; i < 120; i++) s = step(s, inputs, cfg);

    const run = (): number => {
      let st = s;
      const t0 = performance.now();
      for (let i = 0; i < frames; i++) st = step(st, inputs, cfg);
      return (performance.now() - t0) / frames;
    };
    run(); // warm up JIT
    // Median of several runs to limit noise.
    const samples = [run(), run(), run(), run(), run()].sort((a, b) => a - b);
    const perFrame = samples[2]!;
    // Total step cost (including Legs) is an upper bound on the Leg overhead.
    expect(perFrame).toBeLessThanOrEqual(2);
  });

  it('12.2: cloneCharacter allocates only the per-field Leg copies', () => {
    const c = makeChar(0);
    const clone = cloneCharacter(c);
    const legObjects = [clone.legs, clone.legs.legA, clone.legs.legB];
    // Exactly the LocomotionState object and its two LegState objects.
    const legGraph = reachableObjects(clone.legs);
    expect(legGraph.size).toBe(3);
    // All freshly allocated, none shared with the source.
    const original = reachableObjects(c);
    for (const o of legObjects) expect(original.has(o)).toBe(false);
    // Whole clone allocates the same object count as the source graph (no extras).
    expect(reachableObjects(clone).size).toBe(original.size);
  });

  it('12.3: serialized size grows by at most 24 bytes per Character', () => {
    const one = serialize(makeState(1)).length;
    const fifty = serialize(makeState(50)).length;
    const perChar = (fifty - one) / 49;
    expect(Number.isInteger(perChar)).toBe(true);
    expect(perChar - PRE_LEG_CHAR_BYTES).toBeLessThanOrEqual(MAX_LEG_BYTES_PER_CHARACTER);
  });
});
