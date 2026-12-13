import type { Message } from '@bpf/shared';

export const CHECKSUM_INTERVAL_FRAMES = 60;
export const PING_INTERVAL_MS = 1000;
export const LOSS_TIMEOUT_MS = 5000;
export const BACKOFF_BASE_MS = 500;
export const BACKOFF_MAX_MS = 8000;

/** Sends a Checksum message every 60 frames (Req 10.2). */
export class ChecksumReporter {
  private lastReported = -1;

  constructor(
    private readonly send: (msg: Message) => void,
    private readonly interval: number = CHECKSUM_INTERVAL_FRAMES,
  ) {}

  /** Call after each simulated frame with its checksum provider; returns true if sent. */
  onFrame(frame: number, checksum: () => number): boolean {
    if (frame <= 0 || frame % this.interval !== 0 || frame === this.lastReported) return false;
    this.lastReported = frame;
    this.send({ t: 'Checksum', frame: frame >>> 0, value: checksum() >>> 0 });
    return true;
  }
}

export type ConnectionState = 'connected' | 'lost' | 'reconnecting';

/**
 * Tracks liveness and RTT. Time is injected (ms) so the logic is deterministic and testable.
 */
export class ConnectionMonitor {
  private lastDataAt: number;
  private lastPingAt: number;
  private rtt: number | null = null;
  private state: ConnectionState = 'connected';
  private attempts = 0;
  private nextReconnectAt = 0;

  constructor(
    now: number,
    private readonly send: (msg: Message) => void,
    private readonly reconnect: () => void = () => {},
  ) {
    this.lastDataAt = now;
    this.lastPingAt = now;
  }

  get rttMs(): number | null {
    return this.rtt;
  }

  get connectionState(): ConnectionState {
    return this.state;
  }

  get reconnectAttempts(): number {
    return this.attempts;
  }

  /** Call for any received message. Pong updates RTT. */
  onMessage(msg: Message, now: number): void {
    this.lastDataAt = now;
    if (this.state !== 'connected') {
      this.state = 'connected';
      this.attempts = 0;
      this.lastPingAt = now;
    }
    if (msg.t === 'Pong') {
      this.rtt = Math.max(0, now - msg.time);
    }
  }

  /** Delay before the given (0-based) reconnect attempt: exponential backoff, capped. */
  static backoffMs(attempt: number): number {
    return Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** attempt);
  }

  /** Drive periodically. */
  tick(now: number): void {
    if (this.state === 'connected') {
      if (now - this.lastDataAt >= LOSS_TIMEOUT_MS) {
        this.state = 'lost';
        this.rtt = null;
        this.nextReconnectAt = now;
      } else if (now - this.lastPingAt >= PING_INTERVAL_MS) {
        this.lastPingAt = now;
        this.send({ t: 'Ping', time: now >>> 0 });
      }
    }
    if (this.state !== 'connected' && now >= this.nextReconnectAt) {
      this.state = 'reconnecting';
      this.reconnect();
      this.nextReconnectAt = now + ConnectionMonitor.backoffMs(this.attempts);
      this.attempts++;
    }
  }
}
