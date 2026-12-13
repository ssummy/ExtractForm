import type { InputFrame, Message } from '@bpf/shared';
import { checksum } from '@bpf/shared';
import type { MatchManager } from './match';

/** A message addressed to one player. */
export interface Outgoing {
  playerId: number;
  msg: Message;
}

export interface TickResult {
  /** Frame number of the state after this tick. */
  frame: number;
  /** Player IDs that were eliminated (left the blast boundary) during this tick (Req 7.5). */
  eliminated: number[];
  /** Corrections for clients whose earlier-reported future-frame checksums disagreed. */
  corrections: Outgoing[];
}

export interface ArbiterOptions {
  /** How many frames of authoritative checksums to keep. Default 600 (10 s). */
  historyFrames?: number;
  /** How far ahead of the server a client checksum may be and still be held. Default 600. */
  maxFutureFrames?: number;
}

/**
 * Decide which reporters disagree for a single frame (Req 8.8).
 *
 * If `reference` (the authoritative checksum) is known, every report that differs from it
 * disagrees. Otherwise the most common reported value is the reference (ties go to the
 * smallest value so the result is deterministic). Returns the IDs that disagree; this is
 * empty exactly when no reference is known and all reports are equal, or all match the
 * reference.
 */
export function arbitrateChecksums(reports: ReadonlyMap<number, number>, reference?: number): number[] {
  let ref = reference;
  if (ref === undefined) {
    const counts = new Map<number, number>();
    for (const v of reports.values()) counts.set(v, (counts.get(v) ?? 0) + 1);
    let bestCount = 0;
    for (const [v, n] of counts) {
      if (n > bestCount || (n === bestCount && ref !== undefined && v < ref)) {
        ref = v;
        bestCount = n;
      }
    }
  }
  const out: number[] = [];
  for (const [id, v] of reports) if (v !== ref) out.push(id);
  return out.sort((a, b) => a - b);
}

/**
 * Authoritative Sim and Checksum Arbiter.
 *
 * Drives the shared sim headlessly through the Match Manager (whose `step` already
 * eliminates characters outside the blast boundary and handles respawn), records the
 * authoritative checksum of every frame, compares client checksum reports against it, and
 * returns `Correction` messages addressed only to the disagreeing clients (Req 8.8). It also
 * answers correction requests from clients with stale input (Req 8.6).
 */
export class Arbiter {
  private readonly history = new Map<number, number>();
  /** frame -> (playerId -> reported checksum) for frames the server has not reached yet. */
  private readonly pending = new Map<number, Map<number, number>>();
  private readonly historyFrames: number;
  private readonly maxFutureFrames: number;

  constructor(
    readonly match: MatchManager,
    opts: ArbiterOptions = {},
  ) {
    this.historyFrames = opts.historyFrames ?? 600;
    this.maxFutureFrames = opts.maxFutureFrames ?? 600;
    this.record();
  }

  /** Authoritative checksum for `frame`, if still retained. */
  checksumAt(frame: number): number | undefined {
    return this.history.get(frame >>> 0);
  }

  /** Advance the authoritative sim one frame and record its checksum. */
  tick(inputs: ReadonlyMap<number, InputFrame> = new Map()): TickResult {
    const wasDead = new Set<number>();
    for (const c of this.match.state.characters) if (c.mode === 'Dead') wasDead.add(c.id);

    this.match.tick(inputs);

    const eliminated: number[] = [];
    for (const c of this.match.state.characters) {
      if (c.mode === 'Dead' && !wasDead.has(c.id)) eliminated.push(c.id);
    }

    const frame = this.record();
    const corrections: Outgoing[] = [];
    const held = this.pending.get(frame);
    if (held) {
      this.pending.delete(frame);
      const bad = arbitrateChecksums(held, this.history.get(frame));
      for (const id of bad) corrections.push(this.correctionFor(id));
    }
    for (const f of this.pending.keys()) if (f < frame) this.pending.delete(f);
    return { frame, eliminated, corrections };
  }

  /**
   * Record a client's checksum report. Returns a `Correction` for that client alone if its
   * value differs from the authoritative checksum for that frame; returns `undefined` if it
   * agrees, if the frame is no longer retained, or if the frame is still in the future (the
   * report is then held and judged when the server reaches that frame).
   */
  reportChecksum(playerId: number, frame: number, value: number): Outgoing | undefined {
    frame >>>= 0;
    const known = this.history.get(frame);
    if (known !== undefined) {
      return known === value ? undefined : this.correctionFor(playerId);
    }
    const now = this.match.state.frame >>> 0;
    if (frame > now && frame - now <= this.maxFutureFrames) {
      let m = this.pending.get(frame);
      if (!m) this.pending.set(frame, (m = new Map()));
      m.set(playerId, value >>> 0);
    }
    return undefined;
  }

  /**
   * Answer a client's request for authoritative state, sent when it received an input older
   * than its rollback window (Req 8.6). Only connected players are answered.
   */
  requestCorrection(playerId: number): Outgoing | undefined {
    const s = this.match.getSession(playerId);
    if (!s || s.status !== 'connected') return undefined;
    return this.correctionFor(playerId);
  }

  /** Forget everything held for a player (call on disconnect). */
  forget(playerId: number): void {
    for (const [f, m] of this.pending) {
      m.delete(playerId);
      if (m.size === 0) this.pending.delete(f);
    }
  }

  private correctionFor(playerId: number): Outgoing {
    return { playerId, msg: this.match.correction() };
  }

  private record(): number {
    const frame = this.match.state.frame >>> 0;
    this.history.set(frame, checksum(this.match.state));
    this.history.delete(frame - this.historyFrames);
    return frame;
  }
}
