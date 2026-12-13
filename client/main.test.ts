import { describe, expect, it } from 'vitest';
import { parse, print, serialize, toFx } from '@bpf/shared';
import type { Character, Message, SimState } from '@bpf/shared';
import { FRAME_MS, GameClient, MAX_CATCHUP_STEPS } from './main';
import type { SocketLike } from './main';
import { restingLegs } from '../shared/sim/locomotion';

function makeChar(id: number, x: number, y: number): Character {
  return {
    id, spawnSlot: id, name: 'c' + id,
    pos: { x: toFx(x), y: toFx(y) }, vel: { x: 0, y: 0 },
    shape: { kind: 'circle', r: toFx(20) },
    angle: 0, angVel: 0, grounded: false, airJumpsLeft: 1, damage: 0, balance: toFx(100),
    mode: 'Idle', attack: null, hitstunFrames: 0, knockdownFrames: 0, invulnFrames: 0,
    shielding: false, combo: null, juggle: false,
    lastInput: { buttons: 0, moveX: 0, moveY: 0 },
    legs: restingLegs(0, 0, 1),
  };
}

class FakeSocket implements SocketLike {
  binaryType = '';
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  sent: Message[] = [];
  send(d: Uint8Array): void {
    const r = parse(d);
    if (r.ok) this.sent.push(r.msg);
  }
  close(): void {}
  deliver(m: Message): void {
    const b = print(m);
    this.onmessage?.({ data: b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) });
  }
}

const ctx = new Proxy({}, { get: () => () => {}, set: () => true }) as never;

function setup(): { game: GameClient; sock: FakeSocket; clock: { t: number } } {
  const sock = new FakeSocket();
  const clock = { t: 0 };
  const game = new GameClient({
    url: 'ws://localhost:8090',
    name: 'tester',
    ctx,
    width: 800,
    height: 600,
    createSocket: () => sock,
    input: { poll: () => ({ buttons: 0, moveX: 10, moveY: 0 }) },
    now: () => clock.t,
  });
  game.connect();
  sock.onopen?.();
  return { game, sock, clock };
}

describe('GameClient', () => {
  it('joins, applies the correction, and sends one Input per fixed step', () => {
    const { game, sock, clock } = setup();
    expect(sock.sent[0]).toEqual({ t: 'Join', name: 'tester' });

    sock.deliver({ t: 'JoinAccepted', playerId: 0, frame: 0 });
    const state: SimState = { frame: 0, rngSeed: 1, characters: [makeChar(0, 0, 300)] };
    sock.deliver({ t: 'Correction', frame: 0, state: serialize(state) });
    expect(game.frame).toBe(0);

    clock.t = FRAME_MS * 3 + 1;
    game.update(clock.t);
    expect(game.frame).toBe(3);
    const inputs = sock.sent.filter((m) => m.t === 'Input');
    expect(inputs.map((m) => (m as { frame: number }).frame)).toEqual([0, 1, 2]);
  });

  it('caps catch-up steps per update', () => {
    const { game, sock, clock } = setup();
    sock.deliver({ t: 'JoinAccepted', playerId: 0, frame: 0 });
    const state: SimState = { frame: 0, rngSeed: 1, characters: [makeChar(0, 0, 300)] };
    sock.deliver({ t: 'Correction', frame: 0, state: serialize(state) });
    clock.t = 10_000;
    game.update(clock.t);
    expect(game.frame).toBe(MAX_CATCHUP_STEPS);
  });

  it('requests a correction when a relayed input is from an unknown player', () => {
    const { game, sock, clock } = setup();
    sock.deliver({ t: 'JoinAccepted', playerId: 0, frame: 0 });
    const state: SimState = { frame: 0, rngSeed: 1, characters: [makeChar(0, 0, 300)] };
    sock.deliver({ t: 'Correction', frame: 0, state: serialize(state) });
    clock.t = 1000;
    const before = sock.sent.filter((m) => m.t === 'Checksum').length;
    sock.deliver({ t: 'Input', frame: 0, playerId: 5, buttons: 0, moveX: 0, moveY: 0 });
    expect(sock.sent.filter((m) => m.t === 'Checksum').length).toBe(before + 1);
    expect(game.localId).toBe(0);
  });
});
