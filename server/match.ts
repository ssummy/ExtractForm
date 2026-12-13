import type { EntitySnapshot, Message, SimConfig, SimState, Character, InputFrame, Vec2, Fx } from '@bpf/shared';
import {
  DEFAULT_SIM_CONFIG,
  JOIN_REJECT_MATCH_FULL,
  SIM_CONFIG_RANGES,
  step,
  NEUTRAL_INPUT,
  CHARACTER_MODES,
  serialize,
  shapeForCharacter,
} from '@bpf/shared';
import { createStage, MAX_PLAYERS } from '../shared/sim/stage';
import type { Stage } from '../shared/sim/stage';
import { BALANCE_MAX } from '../shared/sim/combat';
import { cloneCharacter } from '../shared/sim/physics';
import { placeAtSpawn } from '../shared/sim/step';
import { restingLegs } from '../shared/sim/locomotion';

/** JoinRejected reason: reconnect window expired or unknown player. */
export const JOIN_REJECT_NOT_RECONNECTABLE = 2;
/** JoinRejected reason: connection already joined. */
export const JOIN_REJECT_ALREADY_JOINED = 3;

/** Reconnect window after a disconnect (Req 10.4, 10.5). */
export const RECONNECT_WINDOW_MS = 30_000;

export interface MatchOptions {
  cfg?: SimConfig;
  /** Clock in milliseconds. Injectable for tests. */
  now?: () => number;
  maxPlayers?: number;
  reconnectWindowMs?: number;
}

export type JoinResult =
  | { ok: true; playerId: number; accepted: Message; spawn: Vec2<Fx> }
  | { ok: false; reason: number; rejected: Message };

export type ReconnectResult =
  | { ok: true; playerId: number; accepted: Message; correction: Message; notify: Message[] }
  | { ok: false; reason: number; rejected: Message };

export interface DisconnectResult {
  playerId: number;
  /** Messages to send to all remaining clients immediately (Req 3.4). */
  broadcast: Message[];
}

interface Session {
  playerId: number;
  connId: string | null;
  name: string;
  status: 'connected' | 'disconnected';
  disconnectedAtMs: number | null;
  /** Dedicated spawn point index, kept for the whole session (initial placement and respawn). */
  spawnSlot: number;
  /** Selected character type id. */
  characterId: number;
  /** Character snapshot taken at disconnect, restored on reconnect; null while connected. */
  saved: Character | null;
}

const clampI16 = (n: number): number => Math.max(-32768, Math.min(32767, n));

/** Convert a character to the wire snapshot form (integer world units). */
export function toEntitySnapshot(c: Character): EntitySnapshot {
  return {
    id: c.id,
    x: clampI16(c.pos.x >> 16),
    y: clampI16(c.pos.y >> 16),
    vx: clampI16(c.vel.x >> 16),
    vy: clampI16(c.vel.y >> 16),
    flags: Math.max(0, CHARACTER_MODES.indexOf(c.mode)),
  };
}

function newCharacter(id: number, spawnSlot: number, name: string, pos: Vec2<Fx>, cfg: SimConfig, stage: Stage, characterId = 0): Character {
  const c: Character = {
    id,
    spawnSlot,
    name,
    pos: { x: pos.x, y: pos.y },
    vel: { x: 0, y: 0 },
    shape: shapeForCharacter(characterId, cfg),
    angle: 0,
    angVel: 0,
    grounded: false,
    airJumpsLeft: 0,
    damage: 0,
    balance: BALANCE_MAX,
    mode: 'Idle',
    attack: null,
    hitstunFrames: 0,
    knockdownFrames: 0,
    invulnFrames: 0,
    shielding: false,
    combo: null,
    juggle: false,
    lastInput: { ...NEUTRAL_INPUT },
    legs: restingLegs(pos.x, pos.y, 1),
  };
  // Ride_Height placement and Facing toward the stage center (Req 13.15, 1.2).
  placeAtSpawn(c, pos, stage);
  return c;
}

/**
 * Match Manager: admission, spawn placement, disconnect handling, respawn timing,
 * and the reconnect window. Owns the authoritative `SimState`.
 */
export class MatchManager {
  readonly cfg: SimConfig;
  readonly maxPlayers: number;
  readonly reconnectWindowMs: number;
  state: SimState = { frame: 0, characters: [], rngSeed: 1 };

  private readonly now: () => number;
  private readonly stage: Stage;
  private readonly sessions = new Map<number, Session>();
  private readonly byConn = new Map<string, number>();

  constructor(opts: MatchOptions = {}) {
    this.cfg = opts.cfg ?? DEFAULT_SIM_CONFIG;
    const r = SIM_CONFIG_RANGES.respawnSeconds;
    if (!(this.cfg.respawnSeconds >= r.min && this.cfg.respawnSeconds <= r.max)) {
      throw new RangeError(`respawnSeconds must be in [${r.min}, ${r.max}]`);
    }
    this.maxPlayers = Math.min(opts.maxPlayers ?? MAX_PLAYERS, MAX_PLAYERS);
    this.reconnectWindowMs = opts.reconnectWindowMs ?? RECONNECT_WINDOW_MS;
    this.now = opts.now ?? Date.now;
    this.stage = createStage(this.cfg);
  }

  /** Number of currently connected players (Req 3.1). */
  get playerCount(): number {
    let n = 0;
    for (const s of this.sessions.values()) if (s.status === 'connected') n++;
    return n;
  }

  /** Player IDs that are connected or inside their reconnect window. */
  playerIds(): number[] {
    return [...this.sessions.keys()].sort((a, b) => a - b);
  }

  getSession(playerId: number): Readonly<Session> | undefined {
    return this.sessions.get(playerId);
  }

  playerIdForConn(connId: string): number | undefined {
    return this.byConn.get(connId);
  }

  /** Respawn delay in frames (Req 3.5). */
  get respawnDelayFrames(): number {
    return this.cfg.respawnSeconds * 60;
  }

  /** Admit a player or reject with "match full" (Req 3.2, 3.3). */
  join(connId: string, name: string, characterId = 0): JoinResult {
    if (this.byConn.has(connId)) {
      return { ok: false, reason: JOIN_REJECT_ALREADY_JOINED, rejected: { t: 'JoinRejected', reason: JOIN_REJECT_ALREADY_JOINED } };
    }
    if (this.playerCount >= this.maxPlayers) {
      return { ok: false, reason: JOIN_REJECT_MATCH_FULL, rejected: { t: 'JoinRejected', reason: JOIN_REJECT_MATCH_FULL } };
    }
    const playerId = this.allocateId();
    if (playerId < 0) {
      return { ok: false, reason: JOIN_REJECT_MATCH_FULL, rejected: { t: 'JoinRejected', reason: JOIN_REJECT_MATCH_FULL } };
    }
    const spawnSlot = this.allocateSpawnSlot();
    if (spawnSlot < 0) {
      return { ok: false, reason: JOIN_REJECT_MATCH_FULL, rejected: { t: 'JoinRejected', reason: JOIN_REJECT_MATCH_FULL } };
    }
    const spawn = this.stage.spawnPoints[spawnSlot]!;
    this.state.characters.push(newCharacter(playerId, spawnSlot, name, spawn, this.cfg, this.stage, characterId));
    this.sessions.set(playerId, { playerId, connId, name, status: 'connected', disconnectedAtMs: null, spawnSlot, characterId, saved: null });
    this.byConn.set(connId, playerId);
    return {
      ok: true,
      playerId,
      spawn,
      accepted: { t: 'JoinAccepted', playerId, frame: this.state.frame >>> 0 },
    };
  }

  /**
   * Handle a disconnect: remove the Character from the live match and return the
   * PlayerLeft notification for immediate broadcast (Req 3.4). The session is kept for
   * the reconnect window (Req 10.4).
   */
  disconnect(connId: string): DisconnectResult | undefined {
    const playerId = this.byConn.get(connId);
    if (playerId === undefined) return undefined;
    this.byConn.delete(connId);
    const s = this.sessions.get(playerId)!;
    s.status = 'disconnected';
    s.connId = null;
    s.disconnectedAtMs = this.now();
    const c = this.state.characters.find((x) => x.id === playerId);
    s.saved = c ? cloneCharacter(c) : null;
    this.removeCharacter(playerId);
    return { playerId, broadcast: [{ t: 'PlayerLeft', playerId }] };
  }

  /**
   * Reconnect a disconnected player within the window. Returns the acceptance and an
   * authoritative state correction (Req 10.4). Outside the window the player is removed
   * and the request is rejected (Req 10.5).
   */
  reconnect(playerId: number, connId: string): ReconnectResult {
    const fail = (reason: number): ReconnectResult => ({ ok: false, reason, rejected: { t: 'JoinRejected', reason } });
    this.expire();
    const s = this.sessions.get(playerId);
    if (!s || s.status !== 'disconnected') return fail(JOIN_REJECT_NOT_RECONNECTABLE);
    if (this.byConn.has(connId)) return fail(JOIN_REJECT_ALREADY_JOINED);
    if (this.playerCount >= this.maxPlayers) return fail(JOIN_REJECT_MATCH_FULL);

    const restored = s.saved ?? newCharacter(playerId, s.spawnSlot, s.name, this.stage.spawnPoints[s.spawnSlot]!, this.cfg, this.stage, s.characterId);
    this.state.characters.push(cloneCharacter(restored));
    s.saved = null;
    s.status = 'connected';
    s.connId = connId;
    s.disconnectedAtMs = null;
    this.byConn.set(connId, playerId);
    return {
      ok: true,
      playerId,
      accepted: { t: 'JoinAccepted', playerId, frame: this.state.frame >>> 0 },
      correction: this.correction(),
      notify: [],
    };
  }

  /** Authoritative full-state correction message. */
  correction(): Message {
    return { t: 'Correction', frame: this.state.frame >>> 0, state: serialize(this.state) };
  }

  /**
   * Remove sessions whose reconnect window has elapsed (Req 10.5).
   * Returns the removed player IDs.
   */
  expire(): number[] {
    const t = this.now();
    const removed: number[] = [];
    for (const s of this.sessions.values()) {
      if (s.status === 'disconnected' && s.disconnectedAtMs !== null && t - s.disconnectedAtMs >= this.reconnectWindowMs) {
        removed.push(s.playerId);
      }
    }
    for (const id of removed) this.sessions.delete(id);
    return removed;
  }

  /** Voluntary leave: the session is removed with no reconnect window. */
  leave(connId: string): DisconnectResult | undefined {
    const playerId = this.byConn.get(connId);
    if (playerId === undefined) return undefined;
    this.byConn.delete(connId);
    this.sessions.delete(playerId);
    this.removeCharacter(playerId);
    return { playerId, broadcast: [{ t: 'PlayerLeft', playerId }] };
  }

  /**
   * Advance the sim one frame. `inputs` maps playerId to that player's input; missing
   * players get neutral input. The sim handles elimination and the respawn timer.
   */
  tick(inputs: ReadonlyMap<number, InputFrame> = new Map()): void {
    this.expire();
    const list = this.state.characters.map((c) => inputs.get(c.id) ?? NEUTRAL_INPUT);
    this.state = step(this.state, list, this.cfg);
  }

  private removeCharacter(playerId: number): void {
    this.state = { ...this.state, characters: this.state.characters.filter((c) => c.id !== playerId) };
  }

  private allocateId(): number {
    for (let id = 0; id < 256; id++) if (!this.sessions.has(id)) return id;
    return -1;
  }

  /** Lowest spawn slot not owned by any session (connected or inside its reconnect window). */
  private allocateSpawnSlot(): number {
    const used = new Set<number>();
    for (const s of this.sessions.values()) used.add(s.spawnSlot);
    for (let i = 0; i < this.stage.spawnPoints.length; i++) if (!used.has(i)) return i;
    return -1;
  }
}
