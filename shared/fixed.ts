import type { Fx } from './types';
import { FX_ONE, FX_SHIFT } from './config';

/**
 * Q16.16 fixed-point math. Integer-only and deterministic across engines.
 *
 * Rules:
 * - Every result is an Int32 and saturates to [FX_MIN, FX_MAX] on overflow.
 * - `add`/`sub` saturate.
 * - `mul` and `div` round to nearest, ties away from zero (`div`) or toward
 *   +infinity (`mul`), computed exactly (no float rounding in the result).
 * - `div` by zero saturates by the sign of the dividend (0/0 = 0).
 * - `sqrt` floors; negative input returns 0.
 * - Trig uses a 4096-entry table built at load time with BigInt integer math
 *   (no `Math.sin`/`Math.cos`), so every engine produces identical tables.
 *   Angles are Fx radians; trig wraps every full turn.
 */

export const FX_MAX: Fx = 0x7fffffff;
export const FX_MIN: Fx = -0x80000000;

const FRAC_MASK = FX_ONE - 1;

/** Clamp an exact integer (|v| < 2^53) to Int32. */
export function saturate(v: number): Fx {
  return v > FX_MAX ? FX_MAX : v < FX_MIN ? FX_MIN : v | 0; // `| 0` normalizes -0
}

export const add = (a: Fx, b: Fx): Fx => saturate(a + b);
export const sub = (a: Fx, b: Fx): Fx => saturate(a - b);
export const neg = (a: Fx): Fx => (a === FX_MIN ? FX_MAX : -a);
export const abs = (a: Fx): Fx => (a < 0 ? neg(a) : a);

/** Q16.16 multiply: round(a*b / 2^16), ties toward +infinity, saturating. Exact for all Int32 inputs. */
export function mul(a: Fx, b: Fx): Fx {
  // a*b = a*hi*2^16 + a*lo, with hi signed (b >> 16) and lo in [0, 65535].
  // Both partial products stay below 2^47, so doubles are exact.
  const hi = b >> FX_SHIFT;
  const lo = b & FRAC_MASK;
  const low = Math.floor((a * lo + (FX_ONE >> 1)) / FX_ONE);
  return saturate(a * hi + low);
}

/** Q16.16 divide: round(a / b) in Q16.16, ties away from zero, saturating. */
export function div(a: Fx, b: Fx): Fx {
  if (b === 0) return a === 0 ? 0 : a > 0 ? FX_MAX : FX_MIN;
  const n = a * FX_ONE; // |n| <= 2^47, exact
  let q = Math.trunc(n / b);
  let r = n - q * b; // exact: |q*b| is within 1 ulp-free range of n
  // Correct possible off-by-one from float division so (q, r) is the exact truncated result.
  if (r !== 0 && (r < 0) !== (n < 0)) {
    q += n < 0 === b < 0 ? -1 : 1;
    r = n - q * b;
  } else if (Math.abs(r) >= Math.abs(b)) {
    q += n < 0 === b < 0 ? 1 : -1;
    r = n - q * b;
  }
  if (r !== 0 && 2 * Math.abs(r) >= Math.abs(b)) q += n < 0 === b < 0 ? 1 : -1;
  return saturate(q);
}

/** Integer square root of a Q16.16 value, floored. Negative input returns 0. */
export function sqrt(a: Fx): Fx {
  if (a <= 0) return 0;
  const n = a * FX_ONE; // < 2^47, exact
  let s = Math.floor(Math.sqrt(n));
  while (s * s > n) s--;
  while ((s + 1) * (s + 1) <= n) s++;
  return s;
}

export const min = (a: Fx, b: Fx): Fx => (a < b ? a : b);
export const max = (a: Fx, b: Fx): Fx => (a > b ? a : b);
export const clamp = (v: Fx, lo: Fx, hi: Fx): Fx => (v < lo ? lo : v > hi ? hi : v);

// ---------------------------------------------------------------------------
// Trig tables
// ---------------------------------------------------------------------------

export const TRIG_TABLE_SIZE = 4096;
const TRIG_MASK = TRIG_TABLE_SIZE - 1;
const QUARTER = TRIG_TABLE_SIZE >> 2;

const BIG_SHIFT = 96n;
const BIG_ONE = 1n << BIG_SHIFT;

/** atan(1/n) at BIG_ONE scale via the Taylor series. */
function atanInv(n: bigint): bigint {
  const n2 = n * n;
  let term = BIG_ONE / n;
  let sum = term;
  for (let k = 1n; term !== 0n; k++) {
    term /= n2;
    const t = term / (2n * k + 1n);
    sum += k % 2n === 1n ? -t : t;
    if (t === 0n) break;
  }
  return sum;
}

function buildSinTable(): Int32Array {
  // Machin: pi = 16 atan(1/5) - 4 atan(1/239)
  const pi = 16n * atanInv(5n) - 4n * atanInv(239n);
  const table = new Int32Array(TRIG_TABLE_SIZE);
  const size = BigInt(TRIG_TABLE_SIZE);
  const roundBias = 1n << (BIG_SHIFT - BigInt(FX_SHIFT) - 1n);
  for (let i = 0; i < TRIG_TABLE_SIZE; i++) {
    // Reduce to [-pi, pi] so the Taylor series converges quickly.
    let idx = BigInt(i);
    if (idx > size / 2n) idx -= size;
    const x = (2n * pi * idx) / size;
    const x2 = (x * x) / BIG_ONE;
    let term = x;
    let sum = x;
    for (let k = 1n; k < 60n; k++) {
      term = -((term * x2) / BIG_ONE) / ((2n * k) * (2n * k + 1n));
      sum += term;
      if (term === 0n) break;
    }
    // Round to nearest; BigInt shift floors, so add a half-unit bias.
    table[i] = Number((sum + roundBias) >> (BIG_SHIFT - BigInt(FX_SHIFT)));
  }
  return table;
}

const SIN_TABLE = buildSinTable();

/** 2*pi in Q16.16 (411775 / 65536 = 6.28318481...). Derived from the table construction constants. */
export const FX_TWO_PI: Fx = 411775;
/** TRIG_TABLE_SIZE / (2*pi) in Q16.16 (651.8986469 * 65536). */
const INDEX_PER_RADIAN: Fx = 42722830;

/** Table index (wrapped to one turn) for an angle in Fx radians. */
export function angleToIndex(angle: Fx): number {
  return mulExactIndex(angle) & TRIG_MASK;
}

function mulExactIndex(angle: Fx): number {
  // Unsaturated round(angle * INDEX_PER_RADIAN / 2^16); |result| < 2^41, exact.
  const hi = INDEX_PER_RADIAN >> FX_SHIFT;
  const lo = INDEX_PER_RADIAN & FRAC_MASK;
  const q16 = angle * hi + Math.floor((angle * lo + (FX_ONE >> 1)) / FX_ONE); // index in Q16.16
  const v = Math.floor((q16 + (FX_ONE >> 1)) / FX_ONE);
  // Reduce modulo table size in a way that keeps the value in int32 range for `&`.
  return ((v % TRIG_TABLE_SIZE) + TRIG_TABLE_SIZE) % TRIG_TABLE_SIZE;
}

/** Sine of a table index (any integer, wraps). Returns Q16.16. */
export const sinIndex = (i: number): Fx => SIN_TABLE[i & TRIG_MASK]!;
/** Cosine of a table index (any integer, wraps). Returns Q16.16. */
export const cosIndex = (i: number): Fx => SIN_TABLE[(i + QUARTER) & TRIG_MASK]!;

/** Sine of an angle in Fx radians. */
export const sin = (angle: Fx): Fx => sinIndex(angleToIndex(angle));
/** Cosine of an angle in Fx radians. */
export const cos = (angle: Fx): Fx => cosIndex(angleToIndex(angle));
