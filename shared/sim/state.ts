import type { Fx, i8, u8, u16, u32, Vec2 } from '../types';
import type { FootPhase, LegSide, LegState, LocomotionState } from './locomotion';
import { GAIT_PHASES } from './locomotion';

/** Bit flags for `InputFrame.buttons`. */
export const BTN_JUMP = 1 << 0;
export const BTN_ATTACK = 1 << 1;
export const BTN_SPECIAL = 1 << 2;
export const BTN_SHIELD = 1 << 3;

export interface InputFrame {
  buttons: u16;
  moveX: i8;
  moveY: i8;
}

export type CharacterShape =
  | { kind: 'circle'; r: Fx }
  | { kind: 'ellipse'; rx: Fx; ry: Fx };

export const CHARACTER_MODES = [
  'Idle',
  'Attack',
  'Hitstun',
  'Knockdown',
  'Dead',
  'Respawning',
] as const;
export type CharacterMode = (typeof CHARACTER_MODES)[number];

export const ATTACK_PHASES = ['startup', 'active', 'recovery'] as const;
export type AttackPhase = (typeof ATTACK_PHASES)[number];

export interface Character {
  id: u8;
  /** Dedicated spawn point index (into `Stage.spawnPoints`), used for respawn. */
  spawnSlot: u8;
  name: string;
  pos: Vec2<Fx>;
  vel: Vec2<Fx>;
  shape: CharacterShape;
  angle: Fx;
  angVel: Fx;
  grounded: boolean;
  airJumpsLeft: u8;
  damage: Fx;
  balance: Fx;
  mode: CharacterMode;
  attack: { phase: AttackPhase; frame: u8 } | null;
  hitstunFrames: u16;
  knockdownFrames: u16;
  invulnFrames: u16;
  shielding: boolean;
  combo: { hits: u8; totalDamage: Fx; attackerId: u8 | null } | null;
  juggle: boolean;
  lastInput: InputFrame;
  /** Leg_State: per-Character locomotion data (Legs and Feet). */
  legs: LocomotionState;
}

export interface SimState {
  frame: u32;
  characters: Character[];
  rngSeed: u32;
}

export const NEUTRAL_INPUT: Readonly<InputFrame> = Object.freeze({ buttons: 0, moveX: 0, moveY: 0 });

/** Maximum UTF-8 byte length of a character name. */
export const MAX_CHARACTER_NAME_BYTES = 24;
/** Maximum characters in one state (count is stored in a u8). */
export const MAX_CHARACTERS = 255;

/**
 * Leg_State block (24 bytes), see spec `spring-leg-walking` design.md "Data model":
 *   0 legA.footX i32, 4 legB.footX i32, 8 legA.footY i32, 12 legB.footY i32,
 *   16 swingTargetX i32 (0 when no Foot is swinging), 20 flags u32:
 *   bits 0-1 gait, 2-7 gaitFrame, 8 frontLeg (1 = B), 9 dir (1 = left), 10 legA.phase,
 *   11 legB.phase (1 = Swing), 12-16 swingFrames, 17-31 reserved (must be 0).
 * When `swingFrames` > 0 exactly one Foot is in Swing.
 */
const LEG_STATE_SIZE = 4 + 4 + 4 + 4 + 4 + 4;
const MAX_GAIT_FRAME = 63;
const MAX_SWING_FRAMES = 31;
const FOOT_PHASES: readonly FootPhase[] = ['Planted', 'Swing'];
const LEG_SIDES: readonly LegSide[] = ['A', 'B'];

const HEADER_SIZE = 4 + 4 + 1; // frame, rngSeed, count
const CHAR_SIZE =
  1 + 1 + 1 + MAX_CHARACTER_NAME_BYTES + // id, spawnSlot, nameLen, name
  8 + 8 + // pos, vel
  1 + 4 + 4 + // shape kind, a, b
  4 + 4 + // angle, angVel
  1 + 1 + // grounded, airJumpsLeft
  4 + 4 + // damage, balance
  1 + // mode
  1 + 1 + 1 + // attack present, phase, frame
  2 + 2 + 2 + // hitstun, knockdown, invuln
  1 + // shielding
  1 + 1 + 4 + 1 + 1 + // combo present, hits, totalDamage, attacker present, attackerId
  1 + // juggle
  2 + 1 + 1 + // lastInput
  LEG_STATE_SIZE; // legs

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

function legPhaseBit(leg: LegState, name: string): number {
  const phase = FOOT_PHASES.indexOf(leg.phase);
  if (phase < 0) throw new RangeError(`invalid ${name} phase: ${leg.phase}`);
  return phase;
}

/** Throws `RangeError` naming the field when a Leg_State is not encodable. */
function writeLegState(dv: DataView, o: number, s: LocomotionState): number {
  if (s.legA.side !== 'A') throw new RangeError(`invalid legA.side: ${s.legA.side}`);
  if (s.legB.side !== 'B') throw new RangeError(`invalid legB.side: ${s.legB.side}`);
  const phaseA = legPhaseBit(s.legA, 'legA');
  const phaseB = legPhaseBit(s.legB, 'legB');
  const gait = GAIT_PHASES.indexOf(s.gait);
  if (gait < 0) throw new RangeError(`invalid gait: ${s.gait}`);
  if (s.dir !== 1 && s.dir !== -1) throw new RangeError(`invalid dir: ${s.dir}`);
  const front = LEG_SIDES.indexOf(s.frontLeg);
  if (front < 0) throw new RangeError(`invalid frontLeg: ${s.frontLeg}`);
  if (!Number.isInteger(s.gaitFrame) || s.gaitFrame < 0 || s.gaitFrame > MAX_GAIT_FRAME) {
    throw new RangeError(`gaitFrame out of range: ${s.gaitFrame}`);
  }
  if (!Number.isInteger(s.swingFrames) || s.swingFrames < 0 || s.swingFrames > MAX_SWING_FRAMES) {
    throw new RangeError(`swingFrames out of range: ${s.swingFrames}`);
  }
  if (s.swingFrames > 0 && phaseA + phaseB !== 1) {
    throw new RangeError('swingFrames > 0 requires exactly one Foot in Swing');
  }
  if (s.swingFrames === 0 && s.swingTargetX !== 0) throw new RangeError('swingTargetX must be 0 when no Foot is swinging');
  dv.setInt32(o, s.legA.footX, true);
  dv.setInt32(o + 4, s.legB.footX, true);
  dv.setInt32(o + 8, s.legA.footY, true);
  dv.setInt32(o + 12, s.legB.footY, true);
  dv.setInt32(o + 16, s.swingTargetX, true);
  const flags =
    gait | (s.gaitFrame << 2) | (front << 8) | (s.dir === 1 ? 0 : 1 << 9) |
    (phaseA << 10) | (phaseB << 11) | (s.swingFrames << 12);
  dv.setUint32(o + 20, flags >>> 0, true);
  return o + LEG_STATE_SIZE;
}

function readLegState(dv: DataView, o: number): { legs: LocomotionState; next: number } {
  const footXA = dv.getInt32(o, true);
  const footXB = dv.getInt32(o + 4, true);
  const footYA = dv.getInt32(o + 8, true);
  const footYB = dv.getInt32(o + 12, true);
  const swingTargetX = dv.getInt32(o + 16, true);
  const flags = dv.getUint32(o + 20, true);
  const gait = flags & 3;
  const gaitFrame = (flags >>> 2) & 63;
  const frontIdx = (flags >>> 8) & 1;
  const dir: 1 | -1 = (flags >>> 9) & 1 ? -1 : 1;
  const phaseA = (flags >>> 10) & 1;
  const phaseB = (flags >>> 11) & 1;
  const swingFrames = (flags >>> 12) & 31;
  if (flags >>> 17 !== 0) throw new RangeError('invalid Leg_State flags: reserved bits set');
  if (swingFrames > 0 && phaseA + phaseB !== 1) throw new RangeError('invalid swingFrames: need exactly one Foot in Swing');
  if (swingFrames === 0 && swingTargetX !== 0) throw new RangeError('invalid swingTargetX: no swinging Foot');
  const legA: LegState = { side: 'A', phase: FOOT_PHASES[phaseA]!, footX: footXA, footY: footYA };
  const legB: LegState = { side: 'B', phase: FOOT_PHASES[phaseB]!, footX: footXB, footY: footYB };
  return {
    legs: {
      legA, legB, gait: GAIT_PHASES[gait]!, gaitFrame, frontLeg: LEG_SIDES[frontIdx]!, dir, swingFrames, swingTargetX,
    },
    next: o + LEG_STATE_SIZE,
  };
}
/** Serialize a state to a canonical little-endian byte layout (fixed-size records). */
export function serialize(state: SimState): Uint8Array {
  const n = state.characters.length;
  if (n > MAX_CHARACTERS) throw new RangeError(`too many characters: ${n}`);
  const buf = new Uint8Array(HEADER_SIZE + n * CHAR_SIZE);
  const dv = new DataView(buf.buffer);
  let o = 0;
  dv.setUint32(o, state.frame >>> 0, true); o += 4;
  dv.setUint32(o, state.rngSeed >>> 0, true); o += 4;
  dv.setUint8(o++, n);

  for (const c of state.characters) {
    dv.setUint8(o++, c.id);
    dv.setUint8(o++, c.spawnSlot);
    const nameBytes = encoder.encode(c.name);
    if (nameBytes.length > MAX_CHARACTER_NAME_BYTES) throw new RangeError(`name too long: ${c.name}`);
    dv.setUint8(o++, nameBytes.length);
    buf.set(nameBytes, o); o += MAX_CHARACTER_NAME_BYTES;

    dv.setInt32(o, c.pos.x, true); o += 4;
    dv.setInt32(o, c.pos.y, true); o += 4;
    dv.setInt32(o, c.vel.x, true); o += 4;
    dv.setInt32(o, c.vel.y, true); o += 4;

    if (c.shape.kind === 'circle') {
      dv.setUint8(o++, 0);
      dv.setInt32(o, c.shape.r, true); o += 4;
      o += 4;
    } else {
      dv.setUint8(o++, 1);
      dv.setInt32(o, c.shape.rx, true); o += 4;
      dv.setInt32(o, c.shape.ry, true); o += 4;
    }

    dv.setInt32(o, c.angle, true); o += 4;
    dv.setInt32(o, c.angVel, true); o += 4;
    dv.setUint8(o++, c.grounded ? 1 : 0);
    dv.setUint8(o++, c.airJumpsLeft);
    dv.setInt32(o, c.damage, true); o += 4;
    dv.setInt32(o, c.balance, true); o += 4;

    const mode = CHARACTER_MODES.indexOf(c.mode);
    if (mode < 0) throw new RangeError(`invalid mode: ${c.mode}`);
    dv.setUint8(o++, mode);

    if (c.attack) {
      const phase = ATTACK_PHASES.indexOf(c.attack.phase);
      if (phase < 0) throw new RangeError(`invalid attack phase: ${c.attack.phase}`);
      dv.setUint8(o++, 1);
      dv.setUint8(o++, phase);
      dv.setUint8(o++, c.attack.frame);
    } else {
      o += 3;
    }

    dv.setUint16(o, c.hitstunFrames, true); o += 2;
    dv.setUint16(o, c.knockdownFrames, true); o += 2;
    dv.setUint16(o, c.invulnFrames, true); o += 2;
    dv.setUint8(o++, c.shielding ? 1 : 0);

    if (c.combo) {
      dv.setUint8(o++, 1);
      dv.setUint8(o++, c.combo.hits);
      dv.setInt32(o, c.combo.totalDamage, true); o += 4;
      if (c.combo.attackerId !== null) {
        dv.setUint8(o++, 1);
        dv.setUint8(o++, c.combo.attackerId);
      } else {
        o += 2;
      }
    } else {
      o += 8;
    }

    dv.setUint8(o++, c.juggle ? 1 : 0);
    dv.setUint16(o, c.lastInput.buttons, true); o += 2;
    dv.setInt8(o++, c.lastInput.moveX);
    dv.setInt8(o++, c.lastInput.moveY);

    o = writeLegState(dv, o, c.legs);
  }
  return buf;
}

/** Inverse of `serialize`. Throws `RangeError` on malformed input. */
export function deserialize(buf: Uint8Array): SimState {
  if (buf.length < HEADER_SIZE) throw new RangeError('buffer too short');
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let o = 0;
  const frame = dv.getUint32(o, true); o += 4;
  const rngSeed = dv.getUint32(o, true); o += 4;
  const n = dv.getUint8(o++);
  if (buf.length !== HEADER_SIZE + n * CHAR_SIZE) throw new RangeError('buffer length mismatch');

  const characters: Character[] = [];
  for (let i = 0; i < n; i++) {
    const id = dv.getUint8(o++);
    const spawnSlot = dv.getUint8(o++);
    const nameLen = dv.getUint8(o++);
    if (nameLen > MAX_CHARACTER_NAME_BYTES) throw new RangeError('invalid name length');
    const name = decoder.decode(buf.subarray(o, o + nameLen)); o += MAX_CHARACTER_NAME_BYTES;

    const pos = { x: dv.getInt32(o, true), y: dv.getInt32(o + 4, true) }; o += 8;
    const vel = { x: dv.getInt32(o, true), y: dv.getInt32(o + 4, true) }; o += 8;

    const kind = dv.getUint8(o++);
    const a = dv.getInt32(o, true); o += 4;
    const b = dv.getInt32(o, true); o += 4;
    if (kind > 1) throw new RangeError('invalid shape kind');
    const shape: CharacterShape = kind === 0 ? { kind: 'circle', r: a } : { kind: 'ellipse', rx: a, ry: b };

    const angle = dv.getInt32(o, true); o += 4;
    const angVel = dv.getInt32(o, true); o += 4;
    const grounded = dv.getUint8(o++) !== 0;
    const airJumpsLeft = dv.getUint8(o++);
    const damage = dv.getInt32(o, true); o += 4;
    const balance = dv.getInt32(o, true); o += 4;

    const modeIdx = dv.getUint8(o++);
    if (modeIdx >= CHARACTER_MODES.length) throw new RangeError('invalid mode');

    const hasAttack = dv.getUint8(o++) !== 0;
    const phaseIdx = dv.getUint8(o++);
    const attackFrame = dv.getUint8(o++);
    if (hasAttack && phaseIdx >= ATTACK_PHASES.length) throw new RangeError('invalid attack phase');
    const attack = hasAttack ? { phase: ATTACK_PHASES[phaseIdx]!, frame: attackFrame } : null;

    const hitstunFrames = dv.getUint16(o, true); o += 2;
    const knockdownFrames = dv.getUint16(o, true); o += 2;
    const invulnFrames = dv.getUint16(o, true); o += 2;
    const shielding = dv.getUint8(o++) !== 0;

    const hasCombo = dv.getUint8(o++) !== 0;
    const hits = dv.getUint8(o++);
    const totalDamage = dv.getInt32(o, true); o += 4;
    const hasAttacker = dv.getUint8(o++) !== 0;
    const attackerRaw = dv.getUint8(o++);
    const combo = hasCombo ? { hits, totalDamage, attackerId: hasAttacker ? attackerRaw : null } : null;

    const juggle = dv.getUint8(o++) !== 0;
    const buttons = dv.getUint16(o, true); o += 2;
    const moveX = dv.getInt8(o++);
    const moveY = dv.getInt8(o++);

    const legsRes = readLegState(dv, o);
    o = legsRes.next;

    characters.push({
      id, spawnSlot, name, pos, vel, shape, angle, angVel, grounded, airJumpsLeft, damage, balance,
      mode: CHARACTER_MODES[modeIdx]!, attack, hitstunFrames, knockdownFrames, invulnFrames,
      shielding, combo, juggle, lastInput: { buttons, moveX, moveY },
      legs: legsRes.legs,
    });
  }
  return { frame, characters, rngSeed };
}

/** FNV-1a 32-bit hash over the canonical serialized bytes. */
export function checksum(state: SimState): u32 {
  const bytes = serialize(state);
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i]!;
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}
