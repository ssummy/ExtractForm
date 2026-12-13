import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { FX_ONE, fromFx, toFx } from './config';
import { FX_MAX, FX_MIN, add, cos, div, mul, sin, sqrt, sub } from './fixed';

const int32 = fc.integer({ min: FX_MIN, max: FX_MAX });

describe('fixed-point math', () => {
  it('add and sub saturate', () => {
    expect(add(FX_MAX, 1)).toBe(FX_MAX);
    expect(sub(FX_MIN, 1)).toBe(FX_MIN);
    expect(add(toFx(1.5), toFx(2))).toBe(toFx(3.5));
  });

  it('mul basics, rounding, saturation', () => {
    expect(mul(toFx(1.5), toFx(2))).toBe(toFx(3));
    expect(mul(toFx(-1.5), toFx(2))).toBe(toFx(-3));
    expect(mul(1, 32768)).toBe(1); // 0.5 ulp rounds up
    expect(mul(toFx(30000), toFx(30000))).toBe(FX_MAX);
    expect(mul(toFx(-30000), toFx(30000))).toBe(FX_MIN);
  });

  it('mul matches exact BigInt rounding', () => {
    fc.assert(
      fc.property(int32, int32, (a, b) => {
        const p = BigInt(a) * BigInt(b);
        let e = (p + 32768n) >> 16n;
        if (e > BigInt(FX_MAX)) e = BigInt(FX_MAX);
        if (e < BigInt(FX_MIN)) e = BigInt(FX_MIN);
        expect(mul(a, b)).toBe(Number(e));
      }),
      { numRuns: 500 },
    );
  });

  it('div basics, zero, saturation', () => {
    expect(div(toFx(3), toFx(2))).toBe(toFx(1.5));
    expect(div(toFx(-3), toFx(2))).toBe(toFx(-1.5));
    expect(div(toFx(1), 0)).toBe(FX_MAX);
    expect(div(toFx(-1), 0)).toBe(FX_MIN);
    expect(div(0, 0)).toBe(0);
    expect(div(toFx(30000), toFx(0.5))).toBe(FX_MAX);
    expect(div(1, 2 * FX_ONE)).toBe(1); // exact tie rounds away from zero
  });

  it('div matches exact BigInt rounding (ties away from zero)', () => {
    fc.assert(
      fc.property(int32, int32.filter((b) => b !== 0), (a, b) => {
        const n = BigInt(a) << 16n;
        const d = BigInt(b);
        let q = n / d;
        const r = n - q * d;
        const neg = (n < 0n) !== (d < 0n);
        const ar = r < 0n ? -r : r;
        const ad = d < 0n ? -d : d;
        if (2n * ar >= ad) q += neg ? -1n : 1n;
        if (q > BigInt(FX_MAX)) q = BigInt(FX_MAX);
        if (q < BigInt(FX_MIN)) q = BigInt(FX_MIN);
        expect(div(a, b)).toBe(Number(q));
      }),
      { numRuns: 500 },
    );
  });

  it('sqrt', () => {
    expect(sqrt(toFx(4))).toBe(toFx(2));
    expect(sqrt(0)).toBe(0);
    expect(sqrt(-5)).toBe(0);
    fc.assert(
      fc.property(fc.integer({ min: 0, max: FX_MAX }), (a) => {
        const s = sqrt(a);
        expect(BigInt(s) * BigInt(s)).toBeLessThanOrEqual(BigInt(a) << 16n);
        expect(BigInt(s + 1) * BigInt(s + 1)).toBeGreaterThan(BigInt(a) << 16n);
      }),
      { numRuns: 200 },
    );
  });

  it('sin/cos tables are accurate and wrap', () => {
    expect(sin(0)).toBe(0);
    expect(cos(0)).toBe(FX_ONE);
    expect(sin(toFx(Math.PI / 2))).toBeGreaterThan(FX_ONE - 100);
    expect(Math.abs(fromFx(sin(toFx(1))) - Math.sin(1))).toBeLessThan(0.002);
    expect(Math.abs(fromFx(cos(toFx(-2))) - Math.cos(-2))).toBeLessThan(0.002);
    expect(sin(toFx(0.7))).toBe(sin(toFx(0.7 + 2 * Math.PI)));
    fc.assert(
      fc.property(int32, (a) => {
        const s = fromFx(sin(a));
        const c = fromFx(cos(a));
        expect(Math.abs(s * s + c * c - 1)).toBeLessThan(1e-3);
      }),
      { numRuns: 200 },
    );
  });
});
