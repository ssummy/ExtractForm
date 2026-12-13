import type { InputFrame } from '@bpf/shared';
import { BTN_ATTACK, BTN_JUMP, BTN_SHIELD, BTN_SPECIAL } from '@bpf/shared';

export type Action = 'move' | 'jump' | 'attack' | 'special' | 'shield';
export type KeyCode = string;

export const MAPPING_STORAGE_KEY = 'bpf.inputMapping.v1';
export const MAPPING_VERSION = 1;
export const MAX_DEAD_ZONE = 0.3;

export interface KeyboardMoveKeys {
  left: KeyCode;
  right: KeyCode;
  up: KeyCode;
  down: KeyCode;
}

export interface InputMapping {
  /** Button actions bound to keys (jump, attack, special, shield). */
  keyboard: Record<KeyCode, Action>;
  /** Keys that produce the `move` action. */
  keyboardMove: KeyboardMoveKeys;
  gamepad: { buttons: Record<number, Action>; moveAxes: [number, number] };
  /** Fraction of full stick deflection ignored, 0..0.30. */
  deadZone: number;
}

export interface RawGamepad {
  buttons: readonly boolean[];
  axes: readonly number[];
}

export interface RawInput {
  /** Currently held keys (KeyboardEvent.code). */
  keys: ReadonlySet<KeyCode> | readonly KeyCode[];
  gamepad?: RawGamepad | null;
}

export const DEFAULT_MAPPING: InputMapping = {
  keyboard: { Space: 'jump', KeyJ: 'attack', KeyK: 'special', KeyL: 'shield' },
  keyboardMove: { left: 'KeyA', right: 'KeyD', up: 'KeyW', down: 'KeyS' },
  gamepad: { buttons: { 0: 'jump', 2: 'attack', 3: 'special', 5: 'shield' }, moveAxes: [0, 1] },
  deadZone: 0.15,
};

export function defaultMapping(): InputMapping {
  return JSON.parse(JSON.stringify(DEFAULT_MAPPING)) as InputMapping;
}

const ACTION_BITS: Record<Action, number> = {
  move: 0,
  jump: BTN_JUMP,
  attack: BTN_ATTACK,
  special: BTN_SPECIAL,
  shield: BTN_SHIELD,
};

const ACTIONS: readonly Action[] = ['move', 'jump', 'attack', 'special', 'shield'];

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function toI8(v: number): number {
  return clamp(Math.round(v * 127), -127, 127);
}

/** Resolve raw device state into an InputFrame, applying the dead zone to stick movement. */
export function resolveInput(raw: RawInput, mapping: InputMapping): InputFrame {
  const keys = raw.keys instanceof Set ? raw.keys : new Set(raw.keys);
  let buttons = 0;
  for (const [code, action] of Object.entries(mapping.keyboard)) {
    if (keys.has(code)) buttons |= ACTION_BITS[action] ?? 0;
  }

  const mk = mapping.keyboardMove;
  let kx = (keys.has(mk.right) ? 1 : 0) - (keys.has(mk.left) ? 1 : 0);
  let ky = (keys.has(mk.down) ? 1 : 0) - (keys.has(mk.up) ? 1 : 0);

  let sx = 0;
  let sy = 0;
  const gp = raw.gamepad;
  if (gp) {
    for (const [idx, action] of Object.entries(mapping.gamepad.buttons)) {
      if (gp.buttons[Number(idx)]) buttons |= ACTION_BITS[action] ?? 0;
    }
    const ax = gp.axes[mapping.gamepad.moveAxes[0]] ?? 0;
    const ay = gp.axes[mapping.gamepad.moveAxes[1]] ?? 0;
    const dz = clamp(mapping.deadZone, 0, MAX_DEAD_ZONE);
    const mag = Math.hypot(ax, ay);
    if (Number.isFinite(mag) && mag > 0 && mag >= dz) {
      sx = clamp(ax, -1, 1);
      sy = clamp(ay, -1, 1);
    }
  }

  // Stick takes priority over keyboard when deflected.
  if (sx !== 0 || sy !== 0) {
    kx = sx;
    ky = sy;
  }
  return { buttons, moveX: toI8(kx), moveY: toI8(ky) };
}

interface StoredMapping {
  version: number;
  mapping: InputMapping;
}

export function saveMapping(m: InputMapping): string {
  const stored: StoredMapping = { version: MAPPING_VERSION, mapping: m };
  return JSON.stringify(stored);
}

function isAction(v: unknown): v is Action {
  return typeof v === 'string' && (ACTIONS as readonly string[]).includes(v);
}

function isRecordOf<T>(v: unknown, pred: (x: unknown) => x is T): v is Record<string, T> {
  return typeof v === 'object' && v !== null && !Array.isArray(v) && Object.values(v).every(pred);
}

export function loadMapping(s: string): InputMapping | Error {
  let parsed: unknown;
  try {
    parsed = JSON.parse(s);
  } catch {
    return new Error('Input mapping is not valid JSON');
  }
  if (typeof parsed !== 'object' || parsed === null) return new Error('Input mapping must be an object');
  const p = parsed as Partial<StoredMapping>;
  if (p.version !== MAPPING_VERSION) return new Error(`Unsupported input mapping version: ${String(p.version)}`);
  const m = p.mapping as Partial<InputMapping> | undefined;
  if (typeof m !== 'object' || m === null) return new Error('Input mapping is missing');
  if (!isRecordOf(m.keyboard, isAction)) return new Error('Invalid keyboard mapping');
  const km = m.keyboardMove;
  if (
    typeof km !== 'object' || km === null ||
    typeof km.left !== 'string' || typeof km.right !== 'string' ||
    typeof km.up !== 'string' || typeof km.down !== 'string'
  ) return new Error('Invalid keyboard move keys');
  const g = m.gamepad;
  if (typeof g !== 'object' || g === null) return new Error('Invalid gamepad mapping');
  if (!isRecordOf(g.buttons, isAction)) return new Error('Invalid gamepad buttons');
  for (const k of Object.keys(g.buttons)) {
    if (!/^\d+$/.test(k)) return new Error('Invalid gamepad button index');
  }
  const axes = g.moveAxes;
  if (
    !Array.isArray(axes) || axes.length !== 2 ||
    !axes.every((a) => Number.isInteger(a) && a >= 0 && a < 64)
  ) return new Error('Invalid gamepad move axes');
  if (typeof m.deadZone !== 'number' || !Number.isFinite(m.deadZone) || m.deadZone < 0 || m.deadZone > MAX_DEAD_ZONE) {
    return new Error('Dead zone must be between 0 and 0.30');
  }
  return {
    keyboard: { ...m.keyboard },
    keyboardMove: { left: km.left, right: km.right, up: km.up, down: km.down },
    gamepad: { buttons: { ...g.buttons }, moveAxes: [axes[0] as number, axes[1] as number] },
    deadZone: m.deadZone,
  };
}

/** Minimal storage surface (subset of the Web Storage API). */
export interface MappingStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Load the persisted mapping, falling back to the default when absent or corrupt. */
export function loadStoredMapping(storage: MappingStorage): InputMapping {
  let s: string | null = null;
  try {
    s = storage.getItem(MAPPING_STORAGE_KEY);
  } catch {
    return defaultMapping();
  }
  if (s === null) return defaultMapping();
  const r = loadMapping(s);
  return r instanceof Error ? defaultMapping() : r;
}

export interface InputManagerEnv {
  /** Event target for key and gamepad events (defaults to `window`). */
  target?: EventTarget;
  storage?: MappingStorage;
  getGamepads?: () => ArrayLike<Gamepad | null>;
  notify?: (message: string) => void;
}

/** Reads keyboard and Gamepad state once per frame and resolves it to an InputFrame. */
export class InputManager {
  private mapping: InputMapping;
  private readonly keys = new Set<KeyCode>();
  private gamepadIndex: number | null = null;
  private readonly target: EventTarget | undefined;
  private readonly storage: MappingStorage | undefined;
  private readonly getGamepads: () => ArrayLike<Gamepad | null>;
  private readonly notify: (message: string) => void;
  private readonly listeners: Array<[string, EventListener]> = [];

  constructor(env: InputManagerEnv = {}) {
    this.target = env.target ?? (typeof window !== 'undefined' ? window : undefined);
    this.storage = env.storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
    this.getGamepads = env.getGamepads ?? (() => (typeof navigator !== 'undefined' && navigator.getGamepads ? navigator.getGamepads() : []));
    this.notify = env.notify ?? (() => {});
    this.mapping = this.storage ? loadStoredMapping(this.storage) : defaultMapping();

    const on = (type: string, fn: (e: any) => void): void => {
      this.target?.addEventListener(type, fn as EventListener);
      this.listeners.push([type, fn as EventListener]);
    };
    on('keydown', (e: KeyboardEvent) => this.keys.add(e.code));
    on('keyup', (e: KeyboardEvent) => this.keys.delete(e.code));
    on('blur', () => this.keys.clear());
    on('gamepadconnected', (e: GamepadEvent) => {
      if (this.gamepadIndex === null) this.gamepadIndex = e.gamepad.index;
    });
    on('gamepaddisconnected', (e: GamepadEvent) => {
      if (this.gamepadIndex === e.gamepad.index) {
        this.gamepadIndex = null;
        this.notify('Gamepad disconnected. Switched to keyboard.');
      }
    });
  }

  dispose(): void {
    for (const [type, fn] of this.listeners) this.target?.removeEventListener(type, fn);
    this.listeners.length = 0;
  }

  getMapping(): InputMapping {
    return this.mapping;
  }

  /** Apply a new mapping to subsequent input and persist it. */
  setMapping(m: InputMapping): void {
    this.mapping = m;
    try {
      this.storage?.setItem(MAPPING_STORAGE_KEY, saveMapping(m));
    } catch {
      // Storage may be unavailable or full; the in-memory mapping still applies.
    }
  }

  hasGamepad(): boolean {
    return this.gamepadIndex !== null;
  }

  /** Poll devices and resolve the current InputFrame. Call once per frame. */
  poll(): InputFrame {
    let gamepad: RawGamepad | null = null;
    const pads = this.getGamepads();
    if (this.gamepadIndex === null) {
      // Detect a pad that has a pressed button (connect detection).
      for (let i = 0; i < pads.length; i++) {
        const p = pads[i];
        if (p && p.connected && p.buttons.some((b) => b.pressed)) {
          this.gamepadIndex = p.index;
          break;
        }
      }
    }
    if (this.gamepadIndex !== null) {
      const p = pads[this.gamepadIndex];
      if (p && p.connected) {
        gamepad = { buttons: p.buttons.map((b) => b.pressed), axes: Array.from(p.axes) };
      } else {
        this.gamepadIndex = null;
        this.notify('Gamepad disconnected. Switched to keyboard.');
      }
    }
    return resolveInput({ keys: this.keys, gamepad }, this.mapping);
  }
}
