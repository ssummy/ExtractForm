import type { Fx, Vec2 } from './types';
import { mul, sub, add } from './fixed';

export type Zone = 'near' | 'far';

export interface ZoneConfig {
  interactionRadius: Fx;
  /** Consecutive frames outside the radius before Near becomes Far (>= 30). */
  hysteresisFrames: number;
}

export interface ZoneEntity {
  id: number;
  pos: Vec2;
}

/**
 * Per-frame Near/Far classification of remote characters relative to the local one.
 *
 * - Far -> Near immediately when distance <= interactionRadius.
 * - Near -> Far only after the character has stayed outside the radius for
 *   `hysteresisFrames` consecutive frames; re-entering resets the counter.
 * - New characters start as Far unless already inside the radius.
 * - Characters absent from an update are forgotten.
 *
 * Uses saturating fixed-point squared distance, so results are deterministic
 * and identical on client and server.
 */
export class ZoneClassifier {
  private readonly radiusSq: Fx;
  private readonly hysteresis: number;
  private readonly zones = new Map<number, Zone>();
  private readonly outFrames = new Map<number, number>();

  constructor(cfg: ZoneConfig) {
    this.radiusSq = mul(cfg.interactionRadius, cfg.interactionRadius);
    this.hysteresis = cfg.hysteresisFrames;
  }

  /** Classify all remote entities for this frame. Returns a map id -> zone. */
  update(local: Vec2, remotes: readonly ZoneEntity[]): ReadonlyMap<number, Zone> {
    const seen = new Set<number>();
    for (const r of remotes) {
      seen.add(r.id);
      const dx = sub(r.pos.x, local.x);
      const dy = sub(r.pos.y, local.y);
      const inside = add(mul(dx, dx), mul(dy, dy)) <= this.radiusSq;
      const prev = this.zones.get(r.id) ?? 'far';
      let next: Zone = prev;
      if (inside) {
        next = 'near';
        this.outFrames.set(r.id, 0);
      } else if (prev === 'near') {
        const n = (this.outFrames.get(r.id) ?? 0) + 1;
        this.outFrames.set(r.id, n);
        if (n >= this.hysteresis) next = 'far';
      }
      this.zones.set(r.id, next);
    }
    for (const id of [...this.zones.keys()]) {
      if (!seen.has(id)) {
        this.zones.delete(id);
        this.outFrames.delete(id);
      }
    }
    return this.zones;
  }

  zoneOf(id: number): Zone | undefined {
    return this.zones.get(id);
  }

  reset(): void {
    this.zones.clear();
    this.outFrames.clear();
  }
}
