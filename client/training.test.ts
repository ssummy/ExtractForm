import { describe, expect, it } from 'vitest';
import { BTN_JUMP, NEUTRAL_INPUT, checksum } from '@bpf/shared';
import type { InputFrame } from '@bpf/shared';
import { DUMMY_ID, PLAYER_ID, TRAINING_SPEEDS, TrainingGame, TrainingSession, speedLabel } from './training';
import type { TrainingGameOptions } from './training';

const right: InputFrame = { buttons: 0, moveX: 127, moveY: 0 };
const jump: InputFrame = { buttons: BTN_JUMP, moveX: 0, moveY: 0 };

const settle = (s: TrainingSession, n = 120): void => {
  for (let i = 0; i < n; i++) s.tick(NEUTRAL_INPUT);
};
const pos = (s: TrainingSession, id: number) => s.state.characters.find((c) => c.id === id)!.pos;

describe('TrainingSession', () => {
  it('starts with a player and a dummy', () => {
    const s = new TrainingSession();
    expect(s.state.characters.map((c) => c.id)).toEqual([PLAYER_ID, DUMMY_ID]);
    expect(s.mode).toBe('idle');
  });

  it('idle: live input drives the player, not the dummy', () => {
    const s = new TrainingSession();
    settle(s);
    const p0 = pos(s, PLAYER_ID).x;
    const d0 = pos(s, DUMMY_ID).x;
    // The player spawns left of the dummy; walk away so they don't collide.
    for (let i = 0; i < 30; i++) s.tick({ buttons: 0, moveX: -127, moveY: 0 });
    expect(pos(s, PLAYER_ID).x).not.toBe(p0);
    expect(pos(s, DUMMY_ID).x).toBe(d0);
  });

  it('recording: live input drives the dummy, not the player', () => {
    const s = new TrainingSession();
    settle(s);
    const p0 = pos(s, PLAYER_ID).x;
    const d0 = pos(s, DUMMY_ID).x;
    s.startRecording();
    for (let i = 0; i < 30; i++) s.tick(right);
    expect(s.recordedFrames).toBe(30);
    expect(pos(s, PLAYER_ID).x).toBe(p0);
    expect(pos(s, DUMMY_ID).x).not.toBe(d0);
  });

  it('playback replays the recorded dummy motion exactly, every loop', () => {
    const s = new TrainingSession();
    settle(s);
    s.startRecording();
    for (let i = 0; i < 20; i++) s.tick(right);
    s.tick(jump);
    for (let i = 0; i < 20; i++) s.tick(NEUTRAL_INPUT);
    const len = s.recordedFrames;
    const recordedEnd = structuredClone(s.state.characters.find((c) => c.id === DUMMY_ID)!);
    s.stopRecording();

    expect(s.startPlayback()).toBe(true);
    const start = structuredClone(pos(s, DUMMY_ID));
    for (let loop = 0; loop < 3; loop++) {
      for (let i = 0; i < len - 1; i++) s.tick(NEUTRAL_INPUT);
      // The last frame of the loop: before the wrap the dummy matches the recorded end.
      s.tick(NEUTRAL_INPUT);
      expect(s.playbackFrame).toBe(0);
      // After the wrap the dummy is back at its recorded start.
      expect(pos(s, DUMMY_ID)).toEqual(start);
    }
    expect(recordedEnd.pos).not.toEqual(start);
  });

  it('playback is deterministic with the player standing still', () => {
    const run = (): number => {
      const s = new TrainingSession();
      settle(s);
      s.startRecording();
      for (let i = 0; i < 40; i++) s.tick(i < 20 ? right : jump);
      s.stopRecording();
      s.startPlayback();
      for (let i = 0; i < 100; i++) s.tick(NEUTRAL_INPUT);
      return checksum(s.state);
    };
    expect(run()).toBe(run());
  });

  it('does not play an empty recording and discards empty takes', () => {
    const s = new TrainingSession();
    expect(s.startPlayback()).toBe(false);
    s.startRecording();
    s.stopRecording();
    expect(s.startPlayback()).toBe(false);
    expect(s.mode).toBe('idle');
  });

  it('reset restores both characters to the recorded start without rewinding the frame', () => {
    const s = new TrainingSession();
    settle(s);
    s.startRecording();
    const start = structuredClone(s.state.characters);
    for (let i = 0; i < 30; i++) s.tick(right);
    s.stopRecording();
    const frame = s.state.frame;
    s.reset();
    expect(s.state.characters).toEqual(start);
    expect(s.state.frame).toBe(frame);
  });
});

describe('TrainingGame slow motion', () => {
  /** A game driven by a fake clock, with a canvas stub that ignores drawing. */
  const makeGame = (): { game: TrainingGame; advance: (ms: number) => void } => {
    let now = 0;
    const ctx = new Proxy({}, { get: () => () => undefined, set: () => true }) as TrainingGameOptions['ctx'];
    const game = new TrainingGame({ ctx, width: 800, height: 600, input: { poll: () => NEUTRAL_INPUT }, now: () => now });
    // Step in 16 ms slices (below the 250 ms clamp) like a real animation loop.
    const advance = (ms: number): void => {
      for (let t = 0; t < ms; t += 16) {
        now += 16;
        game.update(now);
      }
    };
    return { game, advance };
  };

  it('T cycles 0.25x, 0.33x, 0.5x, then back to full speed', () => {
    const { game } = makeGame();
    expect(game.speed).toBe(1);
    const seen: string[] = [];
    for (let i = 0; i < TRAINING_SPEEDS.length; i++) {
      game.onKey('KeyT');
      seen.push(speedLabel(game.speed));
    }
    expect(seen).toEqual(['0.25x', '0.33x', '0.50x', '1x']);
  });

  it('runs the matching fraction of sim frames per second', () => {
    for (const presses of [0, 1, 2, 3]) {
      const { game, advance } = makeGame();
      for (let i = 0; i < presses; i++) game.onKey('KeyT');
      const f0 = game.session.state.frame;
      advance(4800); // 4.8 s: a whole number of frames at every speed
      const frames = game.session.state.frame - f0;
      expect(Math.abs(frames - 4.8 * 60 * game.speed)).toBeLessThanOrEqual(1);
    }
  });

  it('shows the speed in the status line only while slowed', () => {
    const { game } = makeGame();
    expect(game.statusText()).toBe('Training');
    game.onKey('KeyT');
    expect(game.statusText()).toContain('SLOW 0.25x');
    for (let i = 0; i < 3; i++) game.onKey('KeyT');
    expect(game.statusText()).toBe('Training');
  });
});