import type { InputFrame, Message, SimConfig } from '@bpf/shared';
import { DEFAULT_SIM_CONFIG, print } from '@bpf/shared';
import { Arbiter } from './arbiter';
import type { Outgoing } from './arbiter';
import { Gateway } from './gateway';
import { MatchManager } from './match';
import type { MatchOptions } from './match';
import { Relay } from './relay';

type InputMsg = Extract<Message, { t: 'Input' }>;

/** Transport-neutral handle for one client connection. */
export interface Connection {
  send(data: Uint8Array): void;
}

export interface GameServerOptions {
  cfg?: SimConfig;
  match?: MatchOptions;
  /** Clock in milliseconds. Injectable for tests. */
  now?: () => number;
}

/**
 * Wires Gateway, MatchManager, Relay and Arbiter together. It is independent of the
 * transport: the caller feeds it raw binary messages and calls `tick()` at 60 Hz.
 */
export class GameServer {
  readonly match: MatchManager;
  readonly arbiter: Arbiter;
  readonly relay: Relay;
  readonly gateway: Gateway;

  private readonly now: () => number;
  private nextConnId = 1;
  private readonly conns = new Map<number, Connection>();
  /** playerId -> connId for connected players. */
  private readonly playerConn = new Map<number, number>();
  /** Last input per player; repeated until a new one arrives. */
  private readonly lastInput = new Map<number, InputFrame>();
  /** Input messages received since the previous tick (relayed to Near players only). */
  private fresh = new Map<number, InputMsg>();

  constructor(opts: GameServerOptions = {}) {
    const cfg = opts.cfg ?? DEFAULT_SIM_CONFIG;
    this.now = opts.now ?? Date.now;
    this.match = new MatchManager({ cfg, now: this.now, ...opts.match });
    this.arbiter = new Arbiter(this.match);
    this.relay = new Relay({ interactionRadius: cfg.interactionRadius, hysteresisFrames: cfg.hysteresisFrames });
    this.gateway = new Gateway();
  }

  /** Register a new connection and return its ID. */
  connect(conn: Connection): number {
    const id = this.nextConnId++;
    this.conns.set(id, conn);
    this.gateway.open(id);
    return id;
  }

  /** Handle one raw inbound message. Invalid or rate-limited messages are dropped. */
  receive(connId: number, data: Uint8Array): void {
    if (!this.conns.has(connId)) return;
    const r = this.gateway.receive(connId, data, this.now());
    if (r.kind !== 'accepted') return;
    const msg = r.msg;
    const playerId = this.match.playerIdForConn(String(connId));

    switch (msg.t) {
      case 'Join': {
        const j = this.match.join(String(connId), msg.name, msg.character);
        if (!j.ok) {
          this.send(connId, j.rejected);
          return;
        }
        this.playerConn.set(j.playerId, connId);
        this.send(connId, j.accepted);
        this.send(connId, this.match.correction());
        return;
      }
      case 'Input': {
        // A client may only drive its own character.
        if (playerId === undefined || msg.playerId !== playerId) return;
        this.lastInput.set(playerId, { buttons: msg.buttons, moveX: msg.moveX, moveY: msg.moveY });
        this.fresh.set(playerId, msg);
        return;
      }
      case 'Checksum': {
        if (playerId === undefined) return;
        this.sendOut(this.arbiter.reportChecksum(playerId, msg.frame, msg.value));
        return;
      }
      case 'Ping':
        this.send(connId, { t: 'Pong', time: msg.time });
        return;
      default:
        // Server-to-client message types sent by a client are ignored.
        return;
    }
  }

  /** Handle a closed connection: notify the remaining clients (Req 3.4). */
  disconnect(connId: number): void {
    if (!this.conns.delete(connId)) return;
    this.gateway.close(connId);
    const d = this.match.disconnect(String(connId));
    if (!d) return;
    this.playerConn.delete(d.playerId);
    this.lastInput.delete(d.playerId);
    this.fresh.delete(d.playerId);
    this.arbiter.forget(d.playerId);
    this.relay.removeClient(d.playerId);
    for (const m of d.broadcast) this.broadcast(m);
  }

  /** Advance the authoritative sim one frame and deliver relay output. */
  tick(): void {
    const res = this.arbiter.tick(this.lastInput);
    const out = this.relay.tick(res.frame, this.match.state.characters, this.fresh);
    this.fresh = new Map();
    for (const [playerId, o] of out) {
      const connId = this.playerConn.get(playerId);
      if (connId === undefined) continue;
      for (const m of o.inputs) this.send(connId, m);
      if (o.snapshot) this.send(connId, o.snapshot);
    }
    for (const c of res.corrections) this.sendOut(c);
  }

  private sendOut(o: Outgoing | undefined): void {
    if (!o) return;
    const connId = this.playerConn.get(o.playerId);
    if (connId !== undefined) this.send(connId, o.msg);
  }

  private broadcast(msg: Message): void {
    const bytes = print(msg);
    for (const c of this.conns.values()) c.send(bytes);
  }

  private send(connId: number, msg: Message): void {
    this.conns.get(connId)?.send(print(msg));
  }
}
