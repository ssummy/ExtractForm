import { describe, expect, it } from 'vitest';
import { DEFAULT_SIM_CONFIG, NEUTRAL_INPUT, fromFx } from '@bpf/shared';
import type { Character } from '@bpf/shared';
import { createStage } from '../shared/sim/stage';
import { restingLegs, hipPosition, DEFAULT_LOCOMOTION_PARAMS } from '../shared/sim/locomotion';
import { placeAtSpawn } from '../shared/sim/step';
import { BALANCE_MAX } from '../shared/sim/combat';
import { Renderer, legPose } from './render';
import type { Ctx2D } from './render';

function standing(): { c: Character; surfaceY: number; spawnX: number } {
  const cfg = DEFAULT_SIM_CONFIG;
  const stage = createStage(cfg);
  const spawn = stage.spawnPoints[0]!;
  const c: Character = {
    id: 0,
    spawnSlot: 0,
    name: 'a',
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
  placeAtSpawn(c, spawn, stage);
  return { c, surfaceY: fromFx(stage.ground.y0), spawnX: fromFx(spawn.x) };
}

const pose0 = (c: Character) => legPose(c);

describe('leg rendering at Ride_Height', () => {
  it('legPose puts both Feet on the surface below a body at Ride_Height, splayed 15 degrees', () => {
    const { c, surfaceY, spawnX } = standing();
    expect(pose0(c).legA.x).toBeLessThan(spawnX);
    expect(pose0(c).legB.x).toBeGreaterThan(spawnX);
    const pose = legPose(c);
    const r = fromFx(c.shape.kind === 'circle' ? c.shape.r : c.shape.ry);
    const bodyBottom = fromFx(c.pos.y) + r;
    for (const f of [pose.legA, pose.legB]) {
      expect(f.y).toBeCloseTo(surfaceY, 3);
      expect(f.planted).toBe(true);
      expect(f.y - bodyBottom).toBeCloseTo(fromFx(DEFAULT_LOCOMOTION_PARAMS.rideHeight), 3);
      expect(f.suction).toBe(false);
      // 15 degrees off vertical from the Hip.
      expect(Math.atan2(Math.abs(f.x - f.hipX), f.y - f.hipY)).toBeCloseTo(0.2618, 2);
    }
  });

  it('each leg line starts at its Hip and ends at its Foot', () => {
    const { c } = standing();
    const moves: [number, number][] = [];
    const lines: [number, number][] = [];
    const base = {
      save() {},
      restore() {},
      translate() {},
      rotate() {},
      scale() {},
      beginPath() {},
      ellipse() {},
      fill() {},
      stroke() {},
      fillRect() {},
      strokeRect() {},
      fillText() {},
      clearRect() {},
      moveTo(x: number, y: number) {
        moves.push([x, y]);
      },
      lineTo(x: number, y: number) {
        lines.push([x, y]);
      },
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      font: '',
      textAlign: 'center',
    } as unknown as Ctx2D;
    const renderer = new Renderer(base, 800, 600);
    renderer.render({ state: { frame: 0, characters: [c] } as never, localId: c.id });
    const pose = legPose(c);
    // Per planted Foot: leg line (moveTo/lineTo), then the Planted indicator (moveTo/lineTo).
    // Leg lines are therefore calls 0 and 2.
    for (const [i, foot] of [
      [0, pose.legA],
      [2, pose.legB],
    ] as const) {
      const hip = hipPosition(c, i === 0 ? 'A' : 'B');
      expect(moves[i]![0]).toBeCloseTo(fromFx(hip.x), 3);
      expect(moves[i]![1]).toBeCloseTo(fromFx(hip.y), 3);
      expect(lines[i]![0]).toBeCloseTo(foot.x, 3);
      expect(lines[i]![1]).toBeCloseTo(foot.y, 3);
    }
  });
});
