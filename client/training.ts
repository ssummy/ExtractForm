import {
  DEFAULT_SIM_CONFIG,
  NEUTRAL_INPUT,
  SIM_FPS,
  step,
} from '@bpf/shared';
import type { Character, InputFrame, SimConfig, SimState } from '@bpf/shared';
import { BALANCE_MAX } from '../shared/sim/combat';
import { createStage } from '../shared/sim/stage';
import { restingLegs } from '../shared/sim/locomotion';
import { placeAtSpawn } from '../shared/sim/step';
import { Hud, drawHud } from './hud';
import type { HudContext } from './hud';
import type { InputManager } from './input';
import { Renderer } from './render';
import type { Ctx2D } from './render';

const FRAME_MS = 1000 / SIM_FPS;
const MAX_CATCHUP_STEPS = 5;

/** Character ids in a training session. */
export const PLAYER_ID = 0;
export const DUMMY_ID = 1;

export type TrainingMode = 'idle' | 'recording' | 'playing';

function newCharacter(id: number, name: string, cfg: SimConfig): Character {
  const stage = createStage(cfg);
  const spawn = stage.spawnPoints[id]!;
  const c: Character = {
    id,
    spawnSlot: id,
    name,
    pos: { x: spawn.x, y: spawn.y },
    vel: { x: 0, y: 0 },
    shape: { kind: 'circle', r: (cfg.charDiameter >> 1) | 0 },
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
    legs: restingLegs(spawn.x, spawn.y, 1),
  };
  // Ride_Height placement and Facing toward the stage center (Req 13.15, 1.2).
  placeAtSpawn(c, spawn, stage);
  return c;
}

export function createTrainingState(cfg: SimConfig = DEFAULT_SIM_CONFIG): SimState {
  return {
    frame: 0,
    rngSeed: 1,
    characters: [newCharacter(PLAYER_ID, 'You', cfg), newCharacter(DUMMY_ID, 'Dummy', cfg)],
  };
}

/**
 * Offline two-character sandbox (no server).
 *
 * - idle: the user controls the player; the dummy stands still.
 * - recording: the user controls the dummy; the player stands still. Every frame's
 *   input is stored, and the starting state is snapshotted.
 * - playing: the user controls the player; the dummy replays the recording in a loop.
 *   Each time the recording ends, the dummy (only) is restored to its recorded start.
 */
export class TrainingSession {
  private st: SimState;
  private m: TrainingMode = 'idle';
  private recording: InputFrame[] = [];
  private snapshot: SimState | null = null;
  private cursor = 0;

  constructor(private readonly cfg: SimConfig = DEFAULT_SIM_CONFIG, initial?: SimState) {
    this.st = initial ?? createTrainingState(cfg);
  }

  get state(): SimState {
    return this.st;
  }

  get mode(): TrainingMode {
    return this.m;
  }

  /** Number of recorded frames. */
  get recordedFrames(): number {
    return this.recording.length;
  }

  /** Index of the next recorded frame to play. */
  get playbackFrame(): number {
    return this.cursor;
  }

  /** Begin a new recording from the current state. Replaces any earlier recording. */
  startRecording(): void {
    this.snapshot = structuredClone(this.st);
    this.recording = [];
    this.cursor = 0;
    this.m = 'recording';
  }

  /** Stop recording. An empty recording is discarded. */
  stopRecording(): void {
    if (this.m !== 'recording') return;
    this.m = 'idle';
    if (this.recording.length === 0) this.snapshot = null;
  }

  /** Start looping the recording. Returns false when there is nothing to play. */
  startPlayback(): boolean {
    if (this.recording.length === 0 || !this.snapshot) return false;
    this.m = 'playing';
    this.cursor = 0;
    this.restoreDummy();
    return true;
  }

  stopPlayback(): void {
    if (this.m === 'playing') this.m = 'idle';
  }

  /** Put both characters back at the recorded start (or the initial spawn if nothing is recorded). */
  reset(): void {
    const frame = this.st.frame;
    const base = this.snapshot ?? createTrainingState(this.cfg);
    this.st = { ...structuredClone(base), frame };
    this.cursor = 0;
  }

  private restoreDummy(): void {
    const saved = this.snapshot?.characters.find((c) => c.id === DUMMY_ID);
    if (!saved) return;
    this.st.characters = this.st.characters.map((c) => (c.id === DUMMY_ID ? structuredClone(saved) : c));
  }

  /** Advance one sim frame. `live` is the user's current input. */
  tick(live: InputFrame): SimState {
    let player: InputFrame = live;
    let dummy: InputFrame = NEUTRAL_INPUT;
    if (this.m === 'recording') {
      player = NEUTRAL_INPUT;
      dummy = live;
      this.recording.push({ buttons: live.buttons, moveX: live.moveX, moveY: live.moveY });
    } else if (this.m === 'playing') {
      dummy = this.recording[this.cursor] ?? NEUTRAL_INPUT;
      this.cursor++;
    }
    this.st = step(this.st, [player, dummy], this.cfg);
    if (this.m === 'playing' && this.cursor >= this.recording.length) {
      this.cursor = 0;
      this.restoreDummy();
    }
    return this.st;
  }
}

export interface TrainingGameOptions {
  ctx: Ctx2D & HudContext;
  width: number;
  height: number;
  input: Pick<InputManager, 'poll'>;
  now: () => number;
  cfg?: SimConfig;
}

export const TRAINING_HELP = 'R: record dummy   P: play/stop   O: reset   T: slow motion   (recording controls the dummy)';

/** Playback speeds the T key cycles through, starting from full speed. */
export const TRAINING_SPEEDS: readonly number[] = [1, 1 / 4, 1 / 3, 1 / 2];

/** Label for a speed, e.g. "0.25x". */
export function speedLabel(speed: number): string {
  return speed === 1 ? '1x' : `${(Math.round(speed * 100) / 100).toFixed(2)}x`;
}

/** Fixed-timestep loop, renderer and overlay around a TrainingSession. */
export class TrainingGame {
  readonly session: TrainingSession;
  private readonly renderer: Renderer;
  private readonly stage;
  private readonly hud = new Hud(PLAYER_ID);
  private rw: number;
  private rh: number;
  private acc = 0;
  private last: number;
  private speedIdx = 0;

  constructor(private readonly o: TrainingGameOptions) {
    const cfg = o.cfg ?? DEFAULT_SIM_CONFIG;
    this.session = new TrainingSession(cfg);
    this.stage = createStage(cfg);
    this.renderer = new Renderer(o.ctx, o.width, o.height);
    this.rw = o.width;
    this.rh = o.height;
    this.last = o.now();
  }

  resize(width: number, height: number): void {
    this.rw = width;
    this.rh = height;
    this.renderer.resize(width, height);
  }

  /** Current playback speed (1 = full speed). */
  get speed(): number {
    return TRAINING_SPEEDS[this.speedIdx]!;
  }

  /** R toggles recording, P toggles playback, O resets, T cycles the speed. */
  onKey(code: string): void {
    const s = this.session;
    switch (code) {
      case 'KeyR':
        if (s.mode === 'recording') s.stopRecording();
        else s.startRecording();
        break;
      case 'KeyP':
        if (s.mode === 'playing') s.stopPlayback();
        else {
          if (s.mode === 'recording') s.stopRecording();
          s.startPlayback();
        }
        break;
      case 'KeyO':
        s.reset();
        break;
      case 'KeyT':
        this.speedIdx = (this.speedIdx + 1) % TRAINING_SPEEDS.length;
        break;
      default:
        break;
    }
  }

  update(nowMs: number = this.o.now()): void {
    // Slow motion runs fewer fixed-length sim frames per second; each frame is unchanged, so a
    // recording made in slow motion plays back the same at full speed.
    this.acc += Math.min(Math.max(nowMs - this.last, 0), 250) * this.speed;
    this.last = nowMs;
    let steps = 0;
    while (this.acc >= FRAME_MS && steps < MAX_CATCHUP_STEPS) {
      this.session.tick(this.o.input.poll());
      this.acc -= FRAME_MS;
      steps++;
    }
    if (this.acc >= FRAME_MS) this.acc = 0;
    this.render(nowMs);
  }

  statusText(): string {
    const s = this.session;
    const speed = this.speed === 1 ? '' : `   [SLOW ${speedLabel(this.speed)}]`;
    switch (s.mode) {
      case 'recording':
        return `RECORDING dummy: ${s.recordedFrames} frames${speed}`;
      case 'playing':
        return `PLAYING: ${s.playbackFrame}/${s.recordedFrames}${speed}`;
      default:
        return (s.recordedFrames > 0 ? `Training (recorded ${s.recordedFrames} frames)` : 'Training') + speed;
    }
  }

  render(nowMs: number = this.o.now()): void {
    const { ctx } = this.o;
    const state = this.session.state;
    this.renderer.render({ state, localId: PLAYER_ID, stage: this.stage });
    this.hud.update(state, nowMs, () => true);
    drawHud(ctx, this.hud.getView(), this.rw, this.rh);
    ctx.fillStyle = this.session.mode === 'recording' ? '#f55' : '#fff';
    ctx.font = '16px sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(this.statusText(), 12, this.rh - 40);
    ctx.fillStyle = '#aaa';
    ctx.fillText(TRAINING_HELP, 12, this.rh - 20);
  }
}
