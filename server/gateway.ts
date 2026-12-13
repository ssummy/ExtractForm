import { parse } from '../shared/codec';
import type { Message } from '../shared/codec';

/** Maximum messages accepted per connection in any one-second window (Req 10.7). */
export const RATE_LIMIT_PER_SECOND = 120;
const WINDOW_MS = 1000;

/**
 * Per-connection rate limiter. Behaves as a token bucket of `limit` tokens that
 * refills one token per `1000 / limit` ms, but tracks the timestamps of accepted
 * messages so that no one-second window ever holds more than `limit` of them
 * (a plain bucket allows `limit` + refill in a window after a burst).
 */
export class RateLimiter {
  private readonly times: number[];
  private head = 0;
  private count = 0;

  constructor(private readonly limit: number = RATE_LIMIT_PER_SECOND) {
    this.times = new Array<number>(limit).fill(0);
  }

  /** Returns true and records the message if it fits; returns false to drop it. */
  tryAccept(nowMs: number): boolean {
    // Evict accepted messages that are at least one window old.
    while (this.count > 0 && nowMs - this.times[this.head]! >= WINDOW_MS) {
      this.head = (this.head + 1) % this.limit;
      this.count--;
    }
    if (this.count >= this.limit) return false;
    this.times[(this.head + this.count) % this.limit] = nowMs;
    this.count++;
    return true;
  }
}

export type GatewayResult =
  | { kind: 'accepted'; msg: Message }
  | { kind: 'invalid'; error: string }
  | { kind: 'rate_limited' };

export interface GatewayStats {
  accepted: number;
  invalid: number;
  rateLimited: number;
}

/**
 * Gateway: parses every inbound message with the codec, discards invalid ones,
 * and rate limits each connection. It holds no match state, so a rejected
 * message cannot change it. Callers pass the clock value in milliseconds.
 */
export class Gateway {
  private readonly limiters = new Map<number, RateLimiter>();
  private readonly stats = new Map<number, GatewayStats>();

  constructor(private readonly limit: number = RATE_LIMIT_PER_SECOND) {}

  /** Registers a connection. Called implicitly by `receive` if omitted. */
  open(connId: number): void {
    if (!this.limiters.has(connId)) {
      this.limiters.set(connId, new RateLimiter(this.limit));
      this.stats.set(connId, { accepted: 0, invalid: 0, rateLimited: 0 });
    }
  }

  close(connId: number): void {
    this.limiters.delete(connId);
    this.stats.delete(connId);
  }

  getStats(connId: number): GatewayStats | undefined {
    return this.stats.get(connId);
  }

  /**
   * Processes one raw message. Rate limiting runs first so that floods of
   * garbage cost no parsing work. Excess messages are dropped silently.
   */
  receive(connId: number, data: Uint8Array, nowMs: number): GatewayResult {
    this.open(connId);
    const stats = this.stats.get(connId)!;
    if (!this.limiters.get(connId)!.tryAccept(nowMs)) {
      stats.rateLimited++;
      return { kind: 'rate_limited' };
    }
    const result = parse(data);
    if (!result.ok) {
      stats.invalid++;
      return { kind: 'invalid', error: result.error };
    }
    stats.accepted++;
    return { kind: 'accepted', msg: result.msg };
  }
}
