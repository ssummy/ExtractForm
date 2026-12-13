import {
  decodeCorrection,
  NEUTRAL_INPUT,
  type Message,
  step,
  type InputFrame,
  type SimConfig,
  type SimState,
} from '@bpf/shared';

/** Rollback window and snapshot ring size (Req 8.4). */
export const ROLLBACK_WINDOW = 8;

export type AddInputResult =
  | 'accepted' // stored; no re-simulation needed
  | 'rolledBack' // stored; state was restored and re-simulated
  | 'stale'; // older than the window; caller must request a correction (Req 8.6)

const sameInput = (a: InputFrame, b: InputFrame): boolean =>
  a.buttons === b.buttons && a.moveX === b.moveX && a.moveY === b.moveY;

/**
 * GGPO-style rollback buffer. Player index equals the character index in `SimState.characters`.
 * Snapshots hold the state *before* stepping frame f, for the most recent `ROLLBACK_WINDOW` frames.
 */
export class RollbackBuffer {
  private state: SimState;
  private readonly snapshots: (SimState | null)[] = new Array(ROLLBACK_WINDOW).fill(null);
  /** Confirmed (true) inputs per player, by frame. */
  private confirmed: Map<number, InputFrame>[] = [];
  /** Last confirmed input of frames already pruned, used as the prediction base. */
  private base: InputFrame[] = [];
  /** Inputs actually used to simulate each frame, by frame. */
  private used = new Map<number, InputFrame[]>();

  constructor(
    initial: SimState,
    private readonly cfg: SimConfig,
  ) {
    this.state = initial;
    this.resetTo(initial);
  }

  /** Current simulated state (the frame about to be simulated is `state.frame`). */
  get current(): SimState {
    return this.state;
  }

  get frame(): number {
    return this.state.frame;
  }

  /** Replace state (e.g. authoritative Correction) and discard rollback history (Req 8.8). */
  resetTo(state: SimState): void {
    this.state = state;
    this.snapshots.fill(null);
    this.confirmed = state.characters.map(() => new Map());
    this.base = state.characters.map(() => NEUTRAL_INPUT);
    this.used.clear();
  }

  /**
   * Apply a Correction message: decode the authoritative state and reset to it.
   * Returns false (state unchanged) if the payload is malformed.
   */
  applyCorrection(msg: Extract<Message, { t: 'Correction' }>): boolean {
    try {
      this.resetTo(decodeCorrection(msg));
      return true;
    } catch (e) {
      if (e instanceof RangeError) return false;
      throw e;
    }
  }

  /** Frames for which a snapshot is currently retained, ascending. */
  retainedFrames(): number[] {
    const out: number[] = [];
    for (const s of this.snapshots) if (s) out.push(s.frame);
    return out.sort((a, b) => a - b);
  }

  /** Input for a player at a frame: confirmed, else last known at or before it (Req 8.2). */
  inputFor(player: number, frame: number): InputFrame {
    const m = this.confirmed[player];
    if (!m) return NEUTRAL_INPUT;
    const exact = m.get(frame);
    if (exact) return exact;
    let bestFrame = -1;
    let best: InputFrame = this.base[player] ?? NEUTRAL_INPUT;
    for (const [f, inp] of m) {
      if (f < frame && f > bestFrame) {
        bestFrame = f;
        best = inp;
      }
    }
    return best;
  }

  /** Record a true input. Triggers rollback if it differs from what was simulated. */
  addInput(player: number, frame: number, input: InputFrame): AddInputResult {
    const m = this.confirmed[player];
    if (!m) return 'accepted';
    const cur = this.state.frame;
    if (frame < cur - ROLLBACK_WINDOW) return 'stale';

    m.set(frame, input);
    if (frame >= cur) return 'accepted';

    const usedAt = this.used.get(frame);
    if (usedAt && sameInput(usedAt[player]!, input)) return 'accepted';
    // Mismatch: also later frames may have used a prediction derived from the old value.
    this.rollbackTo(frame);
    return 'rolledBack';
  }

  /** Simulate the next frame using known or predicted inputs. */
  advance(): SimState {
    const f = this.state.frame;
    this.snapshots[f % ROLLBACK_WINDOW] = this.state;
    const inputs = this.state.characters.map((_, i) => this.inputFor(i, f));
    this.used.set(f, inputs);
    this.state = step(this.state, inputs, this.cfg);
    this.prune();
    return this.state;
  }

  private rollbackTo(frame: number): void {
    const snap = this.snapshots[frame % ROLLBACK_WINDOW];
    if (!snap || snap.frame !== frame) return;
    const target = this.state.frame;
    this.state = snap;
    while (this.state.frame < target) {
      const f = this.state.frame;
      const inputs = this.state.characters.map((_, i) => this.inputFor(i, f));
      this.used.set(f, inputs);
      this.state = step(this.state, inputs, this.cfg);
    }
  }

  private prune(): void {
    const cutoff = this.state.frame - ROLLBACK_WINDOW;
    for (const f of this.used.keys()) if (f < cutoff) this.used.delete(f);
    for (let p = 0; p < this.confirmed.length; p++) {
      const m = this.confirmed[p]!;
      let latest = -1;
      for (const f of m.keys()) if (f < cutoff && f > latest) latest = f;
      if (latest < 0) continue;
      this.base[p] = m.get(latest)!;
      for (const f of [...m.keys()]) if (f < cutoff) m.delete(f);
    }
  }
}
