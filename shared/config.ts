import type { Fx, Vec2 } from './types';

/** Axis-aligned rectangle in fixed-point world units. */
export interface Rect {
  x0: Fx;
  y0: Fx;
  x1: Fx;
  y1: Fx;
}

/**
 * Tunable simulation parameters. Fields marked with a range are validated by
 * `validateSimConfig`.
 *
 * Unless noted, scalar values are Q16.16 fixed-point (`Fx`); counts and frame
 * durations are plain integers.
 */
export interface SimConfig {
  /** Downward acceleration added to vertical velocity each frame. */
  gravity: Fx;
  /** Per-frame ground friction factor. */
  friction: Fx;
  /** Bounce coefficient, 0.3..0.9 (Req 5.6). */
  bounceCoeff: Fx;
  /** Hitstun scaling factor applied per successive combo hit, (0, 1] (Req 5.8). */
  hitstunScale: Fx;
  /** Combo hit cap (Req 5.9). */
  maxComboHits: number;
  /** Invulnerability frames granted when a combo ends (Req 5.9). */
  invulnFrames: number;
  /** Damage and knockback multiplier while shielding (Req 5.11). */
  shieldFactor: Fx;
  /** Balance restored per frame when free (Req 6.3). */
  balanceRegenRate: Fx;
  /** Knockdown duration in frames, 30..180 (0.5-3 s at 60 fps, Req 6.6). */
  knockdownFrames: number;
  /** Respawn delay in seconds, 1..10 (Req 3.5). */
  respawnSeconds: number;
  /** Interaction Zone radius (Req 9.1). */
  interactionRadius: Fx;
  /** Frames beyond the radius before Near becomes Far, >= 30 (Req 9.6). */
  hysteresisFrames: number;
  /** Character diameter (Req 3.6, 9.5, 12.6). */
  charDiameter: Fx;
  /** Blast boundary of the stage (Req 7.5). */
  blastBounds: Rect;
  /** Gamepad stick dead zone as a fraction of full deflection, 0..0.30 (Req 2.7). Plain number. */
  deadZone: number;
}

export const SIM_FPS = 60;

export const SIM_CONFIG_RANGES = {
  bounceCoeff: { min: 0.3, max: 0.9 },
  knockdownFrames: { min: 30, max: 180 },
  respawnSeconds: { min: 1, max: 10 },
  hysteresisFrames: { min: 30 },
  deadZone: { min: 0, max: 0.3 },
} as const;

export const FX_SHIFT = 16;
export const FX_ONE: Fx = 1 << FX_SHIFT;

/** Convert a plain number to Q16.16 (rounded). Intended for config and tests, not sim hot paths. */
export const toFx = (n: number): Fx => Math.round(n * FX_ONE) | 0;
/** Convert Q16.16 to a plain number. */
export const fromFx = (f: Fx): number => f / FX_ONE;

export const DEFAULT_SIM_CONFIG: SimConfig = {
  gravity: toFx(0.5),
  friction: toFx(0.9),
  bounceCoeff: toFx(0.6),
  hitstunScale: toFx(0.9),
  maxComboHits: 20,
  invulnFrames: 60,
  shieldFactor: toFx(0.5),
  balanceRegenRate: toFx(0.25),
  knockdownFrames: 90,
  respawnSeconds: 3,
  interactionRadius: toFx(400),
  hysteresisFrames: 30,
  charDiameter: toFx(40),
  blastBounds: { x0: toFx(-2000), y0: toFx(-1500), x1: toFx(2000), y1: toFx(1500) },
  deadZone: 0.15,
};

/** Returns a list of human-readable problems; empty when the config is valid. */
export function validateSimConfig(cfg: SimConfig): string[] {
  const errs: string[] = [];
  const R = SIM_CONFIG_RANGES;
  const bounce = fromFx(cfg.bounceCoeff);
  if (!(bounce >= R.bounceCoeff.min && bounce <= R.bounceCoeff.max)) {
    errs.push(`bounceCoeff must be in [${R.bounceCoeff.min}, ${R.bounceCoeff.max}]`);
  }
  const scale = fromFx(cfg.hitstunScale);
  if (!(scale > 0 && scale <= 1)) errs.push('hitstunScale must be in (0, 1]');
  if (!(cfg.knockdownFrames >= R.knockdownFrames.min && cfg.knockdownFrames <= R.knockdownFrames.max)) {
    errs.push(`knockdownFrames must be in [${R.knockdownFrames.min}, ${R.knockdownFrames.max}]`);
  }
  if (!(cfg.respawnSeconds >= R.respawnSeconds.min && cfg.respawnSeconds <= R.respawnSeconds.max)) {
    errs.push(`respawnSeconds must be in [${R.respawnSeconds.min}, ${R.respawnSeconds.max}]`);
  }
  if (!(cfg.hysteresisFrames >= R.hysteresisFrames.min)) {
    errs.push(`hysteresisFrames must be >= ${R.hysteresisFrames.min}`);
  }
  if (!(cfg.deadZone >= R.deadZone.min && cfg.deadZone <= R.deadZone.max)) {
    errs.push(`deadZone must be in [${R.deadZone.min}, ${R.deadZone.max}]`);
  }
  if (!(cfg.maxComboHits >= 1)) errs.push('maxComboHits must be >= 1');
  if (!(cfg.charDiameter > 0)) errs.push('charDiameter must be > 0');
  if (!(cfg.interactionRadius > 0)) errs.push('interactionRadius must be > 0');
  const b = cfg.blastBounds;
  if (!(b.x0 < b.x1 && b.y0 < b.y1)) errs.push('blastBounds must have x0 < x1 and y0 < y1');
  return errs;
}

export type { Vec2 };
