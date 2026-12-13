import type { Character, Message, ZoneConfig } from '@bpf/shared';
import { ZoneClassifier, print } from '@bpf/shared';
import { toEntitySnapshot } from './match';

/** Frames per second of the sim. */
const FPS = 60;
/** Allowed Far snapshot rate (Req 9.3). */
export const MIN_SNAPSHOT_HZ = 5;
export const MAX_SNAPSHOT_HZ = 20;
/** Downstream cap per client in bits per second (Req 9.7). */
export const BANDWIDTH_CAP_BPS = 256_000;
/** Fraction of the cap reserved for headers, corrections and pongs. */
const HEADROOM = 0.25;
/** Players per match (Req 3.2). */
const MAX_MATCH_PLAYERS = 50;

export interface RelayOptions extends ZoneConfig {
  /** Far snapshot rate in Hz; clamped to [5, 20]. Default 10. */
  snapshotHz?: number;
  /** Explicit cap on the Near set. Defaults to a value derived from the bandwidth budget. */
  maxNear?: number;
  /** Per-client downstream budget in bits per second. Default 256 kbit/s. */
  bandwidthBps?: number;
}

type InputMsg = Extract<Message, { t: 'Input' }>;

const INPUT_BYTES = print({ t: 'Input', frame: 0, playerId: 0, buttons: 0, moveX: 0, moveY: 0 }).length;
const SNAP_BASE_BYTES = print({ t: 'Snapshot', frame: 0, entities: [] }).length;
const ENTITY_BYTES =
  print({ t: 'Snapshot', frame: 0, entities: [{ id: 0, x: 0, y: 0, vx: 0, vy: 0, flags: 0 }] }).length - SNAP_BASE_BYTES;

/**
 * Largest Near set such that worst-case downstream (n Near input streams at 60 Hz plus
 * every other player as a Far snapshot entity at `hz`) stays within the usable budget.
 */
export function maxNearForBudget(hz: number, bandwidthBps: number, players = MAX_MATCH_PLAYERS): number {
  const budget = (bandwidthBps / 8) * (1 - HEADROOM);
  const others = players - 1;
  let best = 0;
  for (let n = 0; n <= others; n++) {
    const bytes = n * INPUT_BYTES * FPS + (others - n) * ENTITY_BYTES * hz + SNAP_BASE_BYTES * hz;
    if (bytes <= budget) best = n;
  }
  return best;
}

export interface RelayOutput {
  /** Input messages forwarded to this client (Near players only). */
  inputs: InputMsg[];
  /** Snapshot message for Far players due this frame, if any. */
  snapshot: Message | null;
}

/**
 * Relay with Interest Filter. For each client it classifies other characters Near/Far
 * from authoritative positions (same rule and hysteresis as the client), forwards inputs
 * only for Near players, and sends Far snapshots at a fixed rate.
 */
export class Relay {
  readonly snapshotHz: number;
  /** Frames between snapshots of a given Far character. */
  readonly snapshotInterval: number;
  readonly maxNear: number;

  private readonly zoneCfg: ZoneConfig;
  private readonly classifiers = new Map<number, ZoneClassifier>();

  constructor(opts: RelayOptions) {
    this.zoneCfg = { interactionRadius: opts.interactionRadius, hysteresisFrames: opts.hysteresisFrames };
    const hz = Math.min(MAX_SNAPSHOT_HZ, Math.max(MIN_SNAPSHOT_HZ, opts.snapshotHz ?? 10));
    // Integer frame interval in [3, 12] gives 20..5 Hz, always inside the allowed band.
    this.snapshotInterval = Math.min(12, Math.max(3, Math.round(FPS / hz)));
    this.snapshotHz = FPS / this.snapshotInterval;
    const budgetMax = maxNearForBudget(this.snapshotHz, opts.bandwidthBps ?? BANDWIDTH_CAP_BPS);
    this.maxNear = Math.max(0, Math.min(opts.maxNear ?? budgetMax, budgetMax));
  }

  /** Forget a client (disconnect or leave). */
  removeClient(playerId: number): void {
    this.classifiers.delete(playerId);
  }

  /**
   * Compute outputs for one frame for every character in `characters` (each is a client).
   * `inputs` maps playerId to that player's input message for this frame.
   */
  tick(
    frame: number,
    characters: readonly Character[],
    inputs: ReadonlyMap<number, InputMsg>,
  ): Map<number, RelayOutput> {
    const out = new Map<number, RelayOutput>();
    const live = new Set(characters.map((c) => c.id));
    for (const id of [...this.classifiers.keys()]) if (!live.has(id)) this.classifiers.delete(id);

    for (const me of characters) {
      let zc = this.classifiers.get(me.id);
      if (!zc) {
        zc = new ZoneClassifier(this.zoneCfg);
        this.classifiers.set(me.id, zc);
      }
      const remotes = characters.filter((c) => c.id !== me.id);
      const zones = zc.update(me.pos, remotes.map((c) => ({ id: c.id, pos: c.pos })));

      const near = remotes.filter((c) => zones.get(c.id) === 'near');
      let kept = near;
      if (near.length > this.maxNear) {
        // Keep the closest players; the rest are demoted to snapshot delivery.
        const d2 = (c: Character): number => {
          const dx = (c.pos.x - me.pos.x) / 65536;
          const dy = (c.pos.y - me.pos.y) / 65536;
          return dx * dx + dy * dy;
        };
        kept = [...near].sort((a, b) => d2(a) - d2(b) || a.id - b.id).slice(0, this.maxNear);
      }
      const keptIds = new Set(kept.map((c) => c.id));

      const fwd: InputMsg[] = [];
      for (const c of kept) {
        const m = inputs.get(c.id);
        if (m) fwd.push(m);
      }

      const due: Character[] = [];
      for (const c of remotes) {
        if (keptIds.has(c.id)) continue;
        // Stagger by id so snapshots are spread across frames.
        if ((frame + c.id) % this.snapshotInterval === 0) due.push(c);
      }
      const snapshot: Message | null =
        due.length === 0
          ? null
          : {
              t: 'Snapshot',
              frame: frame >>> 0,
              entities: due.map(toEntitySnapshot),
            };
      out.set(me.id, { inputs: fwd, snapshot });
    }
    return out;
  }
}
