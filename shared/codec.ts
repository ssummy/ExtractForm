import type { i8, u8, u16, u32 } from './types';
import { deserialize } from './sim/state';
import type { SimState } from './sim/state';

/** Per-entity data sent in Snapshot messages. */
export interface EntitySnapshot {
  id: u8;
  x: number; // i16
  y: number; // i16
  vx: number; // i16
  vy: number; // i16
  flags: u8;
}

export const JOIN_REJECT_MATCH_FULL = 1;
/** Maximum encoded length of a player name in bytes. */
export const MAX_NAME_BYTES = 24;

export type Message =
  | { t: 'Input'; frame: u32; playerId: u8; buttons: u16; moveX: i8; moveY: i8 }
  | { t: 'Snapshot'; frame: u32; entities: EntitySnapshot[] }
  | { t: 'Checksum'; frame: u32; value: u32 }
  | { t: 'Join'; name: string; /** Character type id (see characters.ts); omitted means the default. */ character?: u8 }
  | { t: 'JoinAccepted'; playerId: u8; frame: u32 }
  | { t: 'JoinRejected'; reason: u8 }
  | { t: 'PlayerLeft'; playerId: u8 }
  | { t: 'Correction'; frame: u32; state: Uint8Array }
  | { t: 'Ping'; time: u32 }
  | { t: 'Pong'; time: u32 };

export type ParseResult = { ok: true; msg: Message } | { ok: false; error: string };

const TYPE_IDS: Record<Message['t'], number> = {
  Input: 1,
  Snapshot: 2,
  Checksum: 3,
  Join: 4,
  JoinAccepted: 5,
  JoinRejected: 6,
  PlayerLeft: 7,
  Correction: 8,
  Ping: 9,
  Pong: 10,
};

const TYPE_NAMES: Record<number, Message['t']> = {};
for (const k of Object.keys(TYPE_IDS) as Message['t'][]) TYPE_NAMES[TYPE_IDS[k]] = k;

const ENTITY_BYTES = 10; // id u8 + 4 x i16 + flags u8

class CodecError extends Error {}

function checkInt(name: string, v: unknown, min: number, max: number): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) {
    throw new CodecError(`field '${name}' out of range [${min}, ${max}]: ${String(v)}`);
  }
  return v;
}

// ---------------------------------------------------------------- writer

class Writer {
  private bytes: number[] = [];
  u8(name: string, v: unknown): void {
    this.bytes.push(checkInt(name, v, 0, 0xff));
  }
  i8(name: string, v: unknown): void {
    this.bytes.push(checkInt(name, v, -128, 127) & 0xff);
  }
  u16(name: string, v: unknown): void {
    const n = checkInt(name, v, 0, 0xffff);
    this.bytes.push(n & 0xff, n >>> 8);
  }
  i16(name: string, v: unknown): void {
    const n = checkInt(name, v, -32768, 32767) & 0xffff;
    this.bytes.push(n & 0xff, n >>> 8);
  }
  u32(name: string, v: unknown): void {
    const n = checkInt(name, v, 0, 0xffffffff);
    this.bytes.push(n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, n >>> 24);
  }
  raw(b: Uint8Array): void {
    for (const x of b) this.bytes.push(x);
  }
  done(): Uint8Array {
    return Uint8Array.from(this.bytes);
  }
}

function writeEntities(w: Writer, entities: unknown): void {
  if (!Array.isArray(entities)) throw new CodecError("field 'entities' must be an array");
  if (entities.length > 0xff) throw new CodecError(`field 'entities' has too many items: ${entities.length}`);
  w.u8('entityCount', entities.length);
  for (const e of entities as EntitySnapshot[]) {
    if (e === null || typeof e !== 'object') throw new CodecError('entity must be an object');
    w.u8('entity.id', e.id);
    w.i16('entity.x', e.x);
    w.i16('entity.y', e.y);
    w.i16('entity.vx', e.vx);
    w.i16('entity.vy', e.vy);
    w.u8('entity.flags', e.flags);
  }
}

/**
 * Message_Printer. Encodes a message as `[type:u8][payload]`, little-endian.
 * Throws a RangeError if the message is not valid (unknown type or out-of-range field).
 */
export function print(msg: Message): Uint8Array {
  try {
    const w = new Writer();
    const typeId = TYPE_IDS[msg?.t];
    if (typeId === undefined) throw new CodecError(`unknown message type: ${String(msg?.t)}`);
    w.u8('type', typeId);
    switch (msg.t) {
      case 'Input':
        w.u32('frame', msg.frame);
        w.u8('playerId', msg.playerId);
        w.u16('buttons', msg.buttons);
        w.i8('moveX', msg.moveX);
        w.i8('moveY', msg.moveY);
        break;
      case 'Snapshot':
        w.u32('frame', msg.frame);
        writeEntities(w, msg.entities);
        break;
      case 'Correction':
        w.u32('frame', msg.frame);
        if (!(msg.state instanceof Uint8Array)) throw new CodecError("field 'state' must be a Uint8Array");
        w.u16('stateLength', msg.state.length);
        w.raw(msg.state);
        break;
      case 'Checksum':
        w.u32('frame', msg.frame);
        w.u32('value', msg.value);
        break;
      case 'Join': {
        if (typeof msg.name !== 'string') throw new CodecError("field 'name' must be a string");
        const nameBytes = new TextEncoder().encode(msg.name);
        if (nameBytes.length > MAX_NAME_BYTES) {
          throw new CodecError(`field 'name' exceeds ${MAX_NAME_BYTES} bytes`);
        }
        w.u8('nameLength', nameBytes.length);
        w.raw(nameBytes);
        if (msg.character !== undefined) w.u8('character', msg.character);
        break;
      }
      case 'JoinAccepted':
        w.u8('playerId', msg.playerId);
        w.u32('frame', msg.frame);
        break;
      case 'JoinRejected':
        w.u8('reason', msg.reason);
        break;
      case 'PlayerLeft':
        w.u8('playerId', msg.playerId);
        break;
      case 'Ping':
      case 'Pong':
        w.u32('time', msg.time);
        break;
    }
    return w.done();
  } catch (e) {
    if (e instanceof CodecError) throw new RangeError(e.message);
    throw e;
  }
}

// ---------------------------------------------------------------- reader

class Reader {
  private pos = 0;
  private view: DataView;
  constructor(private buf: Uint8Array) {
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  private need(n: number, what: string): void {
    if (this.buf.length - this.pos < n) {
      throw new CodecError(
        `truncated buffer: need ${n} byte(s) for ${what} at offset ${this.pos}, have ${this.buf.length - this.pos}`,
      );
    }
  }
  u8(what: string): number {
    this.need(1, what);
    return this.view.getUint8(this.pos++);
  }
  i8(what: string): number {
    this.need(1, what);
    return this.view.getInt8(this.pos++);
  }
  u16(what: string): number {
    this.need(2, what);
    const v = this.view.getUint16(this.pos, true);
    this.pos += 2;
    return v;
  }
  i16(what: string): number {
    this.need(2, what);
    const v = this.view.getInt16(this.pos, true);
    this.pos += 2;
    return v;
  }
  u32(what: string): number {
    this.need(4, what);
    const v = this.view.getUint32(this.pos, true);
    this.pos += 4;
    return v;
  }
  bytes(n: number, what: string): Uint8Array {
    this.need(n, what);
    const out = this.buf.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }
  remaining(): number {
    return this.buf.length - this.pos;
  }
}

function readEntities(r: Reader): EntitySnapshot[] {
  const count = r.u8('entity count');
  if (r.remaining() < count * ENTITY_BYTES) {
    throw new CodecError(
      `truncated buffer: ${count} entities need ${count * ENTITY_BYTES} byte(s), have ${r.remaining()}`,
    );
  }
  const entities: EntitySnapshot[] = [];
  for (let i = 0; i < count; i++) {
    entities.push({
      id: r.u8('entity.id'),
      x: r.i16('entity.x'),
      y: r.i16('entity.y'),
      vx: r.i16('entity.vx'),
      vy: r.i16('entity.vy'),
      flags: r.u8('entity.flags'),
    });
  }
  return entities;
}

function readMessage(r: Reader, t: Message['t']): Message {
  switch (t) {
    case 'Input':
      return {
        t,
        frame: r.u32('frame'),
        playerId: r.u8('playerId'),
        buttons: r.u16('buttons'),
        moveX: r.i8('moveX'),
        moveY: r.i8('moveY'),
      };
    case 'Snapshot': {
      const frame = r.u32('frame');
      return { t, frame, entities: readEntities(r) };
    }
    case 'Correction': {
      const frame = r.u32('frame');
      const len = r.u16('state length');
      return { t, frame, state: r.bytes(len, 'state').slice() };
    }
    case 'Checksum':
      return { t, frame: r.u32('frame'), value: r.u32('value') };
    case 'Join': {
      const len = r.u8('name length');
      if (len > MAX_NAME_BYTES) {
        throw new CodecError(`out-of-range value: name length ${len} exceeds ${MAX_NAME_BYTES}`);
      }
      const raw = r.bytes(len, 'name');
      let name: string;
      try {
        name = new TextDecoder('utf-8', { fatal: true }).decode(raw);
      } catch {
        throw new CodecError('invalid value: name is not valid UTF-8');
      }
      if (r.remaining() > 0) return { t, name, character: r.u8('character') };
      return { t, name };
    }
    case 'JoinAccepted':
      return { t, playerId: r.u8('playerId'), frame: r.u32('frame') };
    case 'JoinRejected':
      return { t, reason: r.u8('reason') };
    case 'PlayerLeft':
      return { t, playerId: r.u8('playerId') };
    case 'Ping':
    case 'Pong':
      return { t, time: r.u32('time') };
  }
}

/** Parses a binary message. Never throws; returns a descriptive error on failure. */
export function parse(buf: Uint8Array): ParseResult {
  try {
    if (!(buf instanceof Uint8Array)) return { ok: false, error: 'input is not a Uint8Array' };
    if (buf.length === 0) return { ok: false, error: 'truncated buffer: empty message' };
    const r = new Reader(buf);
    const typeId = r.u8('type');
    const t = TYPE_NAMES[typeId];
    if (t === undefined) return { ok: false, error: `unknown message type: ${typeId}` };
    const msg = readMessage(r, t);
    if (r.remaining() > 0) {
      return { ok: false, error: `trailing bytes: ${r.remaining()} extra byte(s) after ${t} message` };
    }
    return { ok: true, msg };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : 'parse failure' };
  }
}

/**
 * Decode the authoritative state carried by a Correction. Throws RangeError if the payload is
 * malformed or its frame disagrees with the message frame.
 */
export function decodeCorrection(msg: Extract<Message, { t: 'Correction' }>): SimState {
  const state = deserialize(msg.state);
  if (state.frame >>> 0 !== msg.frame) throw new RangeError('correction frame does not match state frame');
  return state;
}
