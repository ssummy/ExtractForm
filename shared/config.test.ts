import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { DEFAULT_SIM_CONFIG, fromFx, toFx, validateSimConfig } from './index';

describe('SimConfig', () => {
  it('default config is valid', () => {
    expect(validateSimConfig(DEFAULT_SIM_CONFIG)).toEqual([]);
  });

  it('rejects out-of-range values', () => {
    const bad = {
      ...DEFAULT_SIM_CONFIG,
      bounceCoeff: toFx(0.95),
      knockdownFrames: 10,
      respawnSeconds: 11,
      hysteresisFrames: 29,
      deadZone: 0.31,
    };
    expect(validateSimConfig(bad)).toHaveLength(5);
  });

  it('toFx/fromFx round-trips within fixed-point precision', () => {
    fc.assert(
      fc.property(fc.double({ min: -1000, max: 1000, noNaN: true }), (n) => {
        expect(Math.abs(fromFx(toFx(n)) - n)).toBeLessThanOrEqual(1 / 65536);
      }),
      { numRuns: 100 },
    );
  });
});
