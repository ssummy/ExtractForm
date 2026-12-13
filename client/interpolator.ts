import type { Fx } from '@bpf/shared';
import { DEFAULT_SIM_CONFIG } from '@bpf/shared';

/** A received position snapshot for a Far character, stamped with its sim frame. */
export interface PositionSample {
  frame: number;
  x: Fx;
  y: Fx;
}

export interface Position {
  x: Fx;
  y: Fx;
}

export interface InterpolatorOptions {
  /** Character diameter in Fx; blend steps never exceed it. */
  charDiameter?: Fx;
  /** Max samples buffered per character. */
  maxSamples?: number;
  /** Fraction (1/n) of the remaining gap closed per frame while blending. */
  blendDivisor?: number;
}

interface Blend {
  x: Fx;
  y: Fx;
}

/**
 * Buffers snapshots per Far character and interpolates position between them
 * (Req 9.4). On Far to Near promotion, `promote` starts a blend from the last
 * displayed position to the simulated position, with each frame's step capped
 * below one Character diameter (Req 9.5).
 */
export class SnapshotInterpolator {
  private readonly buffers = new Map<number, PositionSample[]>();
  private readonly blends = new Map<number, Blend>();
  private readonly lastShown = new Map<number, Position>();
  private readonly diameter: Fx;
  private readonly maxSamples: number;
  private readonly blendDivisor: number;

  constructor(opts: InterpolatorOptions = {}) {
    this.diameter = opts.charDiameter ?? DEFAULT_SIM_CONFIG.charDiameter;
    this.maxSamples = opts.maxSamples ?? 32;
    this.blendDivisor = opts.blendDivisor ?? 4;
  }

  /** Add a snapshot. Out-of-order or duplicate frames are ignored/inserted in order. */
  push(id: number, frame: number, x: Fx, y: Fx): void {
    let buf = this.buffers.get(id);
    if (!buf) {
      buf = [];
      this.buffers.set(id, buf);
    }
    let i = buf.length;
    while (i > 0 && buf[i - 1]!.frame > frame) i--;
    if (i > 0 && buf[i - 1]!.frame === frame) {
      buf[i - 1] = { frame, x, y };
    } else {
      buf.splice(i, 0, { frame, x, y });
    }
    if (buf.length > this.maxSamples) buf.splice(0, buf.length - this.maxSamples);
  }

  /**
   * Interpolated position at `renderFrame` (may be fractional). The result lies
   * on the segment between the two surrounding samples; outside the buffered
   * range it clamps to the nearest sample. Returns null with no samples.
   */
  sample(id: number, renderFrame: number): Position | null {
    const buf = this.buffers.get(id);
    if (!buf || buf.length === 0) return null;
    const first = buf[0]!;
    const last = buf[buf.length - 1]!;
    let p: Position;
    if (renderFrame <= first.frame) p = { x: first.x, y: first.y };
    else if (renderFrame >= last.frame) p = { x: last.x, y: last.y };
    else {
      let i = 1;
      while (buf[i]!.frame < renderFrame) i++;
      const a = buf[i - 1]!;
      const b = buf[i]!;
      const t = (renderFrame - a.frame) / (b.frame - a.frame);
      p = {
        x: Math.round(a.x + (b.x - a.x) * t),
        y: Math.round(a.y + (b.y - a.y) * t),
      };
    }
    this.lastShown.set(id, p);
    return p;
  }

  /** Far to Near: begin blending from the last displayed position. */
  promote(id: number): void {
    const from = this.lastShown.get(id);
    if (from) this.blends.set(id, { x: from.x, y: from.y });
    this.buffers.delete(id);
  }

  isBlending(id: number): boolean {
    return this.blends.has(id);
  }

  /**
   * Per-frame displayed position for a promoted (Near) character. Moves toward
   * the simulated position, never more than just under one diameter per frame,
   * and snaps once within one unit. Without an active blend returns the sim position.
   */
  blend(id: number, simX: Fx, simY: Fx): Position {
    const b = this.blends.get(id);
    if (!b) {
      const p = { x: simX, y: simY };
      this.lastShown.set(id, p);
      return p;
    }
    const dx = simX - b.x;
    const dy = simY - b.y;
    const dist = Math.hypot(dx, dy);
    if (dist <= 65536 / 16) {
      this.blends.delete(id);
      const p = { x: simX, y: simY };
      this.lastShown.set(id, p);
      return p;
    }
    const maxStep = Math.floor(this.diameter / 2);
    const step = Math.min(dist, Math.min(maxStep, Math.max(dist / this.blendDivisor, 65536 / 16)));
    b.x = Math.round(b.x + (dx / dist) * step);
    b.y = Math.round(b.y + (dy / dist) * step);
    const p = { x: b.x, y: b.y };
    this.lastShown.set(id, p);
    return p;
  }

  /** Drop all state for a character (left match or eliminated). */
  remove(id: number): void {
    this.buffers.delete(id);
    this.blends.delete(id);
    this.lastShown.delete(id);
  }
}
