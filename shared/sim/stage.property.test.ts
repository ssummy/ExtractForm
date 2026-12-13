import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SIM_CONFIG } from '../config';
import { MAX_PLAYERS, createStage, generateSpawnPoints, isOutsideBlast } from './stage';
import { toFx } from '../config';
import { step } from './step';
import { stepPhysics } from './physics';
import type { Character, SimState } from './state';
import { restingLegs } from './locomotion';

describe('stage spawn points (property)', () => {
  // Feature: ball-platform-fighter, Property 5: Spawn positions are separated
  // **Validates: Requirements 3.6, 7.6**
  it('Property 5: Spawn positions are separated', () => {
    const cfg = DEFAULT_SIM_CONFIG;
    const stage = createStage(cfg);
    fc.assert(
      fc.property(fc.integer({ min: 1, max: MAX_PLAYERS }), (count) => {
        const pts = generateSpawnPoints(stage, count, cfg);
        if (pts.length !== count) return false;
        const minSq = cfg.charDiameter * cfg.charDiameter;
        for (let i = 0; i < pts.length; i++) {
          for (let j = i + 1; j < pts.length; j++) {
            const dx = pts[i].x - pts[j].x;
            const dy = pts[i].y - pts[j].y;
            if (dx * dx + dy * dy < minSq) return false;
          }
        }
        return true;
      }),
      { numRuns: 100 },
    );
  });
});

function makeChar(x: number, y: number): Character {
  return {
    id: 0, spawnSlot: 0, name: 'c0',
    pos: { x, y }, vel: { x: 0, y: 0 },
    shape: { kind: 'circle', r: toFx(20) },
    angle: 0, angVel: 0, grounded: false, airJumpsLeft: 1, damage: 0, balance: toFx(100),
    mode: 'Idle', attack: null, hitstunFrames: 0, knockdownFrames: 0, invulnFrames: 0,
    shielding: false, combo: null, juggle: false,
    lastInput: { buttons: 0, moveX: 0, moveY: 0 },
    legs: restingLegs(0, 0, 1),
  };
}

describe('blast boundary (property)', () => {
  const cfg = DEFAULT_SIM_CONFIG;
  const b = cfg.blastBounds;

  // Feature: ball-platform-fighter, Property 22: Blast boundary eliminates
  // **Validates: Requirements 7.5**
  it('Property 22: Blast boundary eliminates (predicate)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: b.x0 - toFx(1000), max: b.x1 + toFx(1000) }),
        fc.integer({ min: b.y0 - toFx(1000), max: b.y1 + toFx(1000) }),
        (x, y) => {
          const inside = x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1;
          return isOutsideBlast({ x, y }, b) === !inside;
        },
      ),
      { numRuns: 100 },
    );
  });

  // Feature: ball-platform-fighter, Property 22: Blast boundary eliminates
  // **Validates: Requirements 7.5**
  it('Property 22: Blast boundary eliminates (via step, away from the edge)', () => {
    const m = toFx(100);
    fc.assert(
      fc.property(
        fc.integer({ min: b.x0 - toFx(1000), max: b.x1 + toFx(1000) }),
        fc.integer({ min: b.y0 - toFx(1000), max: b.y1 + toFx(1000) }),
        (x, y) => {
          const nearEdge = x > b.x0 - m && x < b.x0 + m || x > b.x1 - m && x < b.x1 + m ||
            y > b.y0 - m && y < b.y0 + m || y > b.y1 - m && y < b.y1 + m;
          fc.pre(!nearEdge);
          const s: SimState = { frame: 0, rngSeed: 1, characters: [makeChar(x, y)] };
          const dead = step(s, [], cfg).characters[0]!.mode === 'Dead';
          return dead === isOutsideBlast({ x, y }, b);
        },
      ),
      { numRuns: 100 },
    );
    expect(true).toBe(true);
  });
});

describe('one-way platforms (property)', () => {
  const cfg = DEFAULT_SIM_CONFIG;
  const stage = createStage(cfg);
  const r = toFx(20);
  const platformArb = fc.constantFrom(...stage.platforms);
  const xOf = (pl: { x0: number; x1: number }) => fc.integer({ min: pl.x0, max: pl.x1 });

  // Feature: ball-platform-fighter, Property 21: One-way platforms
  // **Validates: Requirements 7.3, 7.4**
  it('Property 21: Downward-moving character lands on the platform surface', () => {
    fc.assert(
      fc.property(
        platformArb.chain((pl) => fc.tuple(fc.constant(pl), xOf(pl))),
        fc.integer({ min: 0, max: toFx(30) }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        ([pl, x], vy, frac) => {
          const newVy = vy + cfg.gravity;
          const gap = Math.floor(frac * newVy); // prevBottom <= pl.y and bottom >= pl.y
          const c = makeChar(x, pl.y - r - gap);
          c.vel.y = vy;
          const out = stepPhysics({ frame: 0, rngSeed: 1, characters: [c] }, [], stage, cfg)
            .characters[0]!;
          return out.pos.y === pl.y - r && out.vel.y === 0 && out.grounded === true;
        },
      ),
      { numRuns: 100 },
    );
  });

  // Feature: ball-platform-fighter, Property 21: One-way platforms
  // **Validates: Requirements 7.3, 7.4**
  it('Property 21: Upward-moving character passes through the platform unobstructed', () => {
    fc.assert(
      fc.property(
        platformArb.chain((pl) => fc.tuple(fc.constant(pl), xOf(pl))),
        fc.integer({ min: toFx(1), max: toFx(30) }),
        fc.integer({ min: 0, max: toFx(100) }),
        ([pl, x], speed, below) => {
          const c = makeChar(x, pl.y + below);
          c.vel.y = -speed; // still moving up after gravity (speed > gravity)
          const out = stepPhysics({ frame: 0, rngSeed: 1, characters: [c] }, [], stage, cfg)
            .characters[0]!;
          const expectedVy = -speed + cfg.gravity;
          return out.vel.y === expectedVy && out.pos.y === c.pos.y + expectedVy && !out.grounded;
        },
      ),
      { numRuns: 100 },
    );
  });
});
