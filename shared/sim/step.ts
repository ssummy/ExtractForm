import type { SimConfig } from '../config';
import { SIM_FPS } from '../config';
import type { Character, InputFrame, SimState } from './state';
import { NEUTRAL_INPUT } from './state';
import type { Stage } from './stage';
import { createStage, isOutsideBlast } from './stage';
import type { Fx } from '../types';
import type { PhysicsParams } from './physics';
import { DEFAULT_PHYSICS_PARAMS, cloneCharacter, stepPhysics } from './physics';
import type { LocomotionParams } from './locomotion';
import { DEFAULT_LOCOMOTION_PARAMS, restingLegs, rideHeightCenterY, supportSurface } from './locomotion';
import { BALANCE_MAX, filterInputs, stepCombat } from './combat';
import type { ComboSummary } from './combat';

/**
 * The pure simulation step (Req 8.1, 3.5).
 *
 * Phase order per frame:
 *  1. `filterInputs` (blocks jump/attack in hitstun, everything in knockdown)
 *  2. `stepPhysics` (motion and collision)
 *  3. `stepCombat` (timers, attacks, hits, balance)
 *  4. Elimination and respawn: a live character outside the blast boundary becomes
 *     `Dead` with a respawn countdown of `respawnSeconds * 60` frames stored in
 *     `knockdownFrames`; when it reaches 0 the character is reset at its spawn point.
 *  5. `lastInput` is updated from the raw inputs and `frame` advances.
 *
 * `inputs[i]` belongs to `state.characters[i]`; missing entries are neutral.
 * The stage is derived from `cfg` (cached per config object) so the signature stays
 * `step(state, inputs, cfg)`. Uses only integer / fixed-point arithmetic.
 */

const stageCache = new WeakMap<SimConfig, Stage>();

function stageFor(cfg: SimConfig): Stage {
  let s = stageCache.get(cfg);
  if (!s) {
    s = createStage(cfg);
    stageCache.set(cfg, s);
  }
  return s;
}

/** Respawn delay in frames. */
export function respawnFrames(cfg: SimConfig): number {
  return cfg.respawnSeconds * SIM_FPS;
}

/**
 * Place `c` at spawn point `p`: upright and at rest, Facing the stage center (Req 1.2).
 * When a Support_Surface lies under the point, the body is set at Ride_Height above it,
 * grounded, standing on both Legs at the Stand_Angle (spring-leg-walking Req 1.4). Otherwise it
 * spawns airborne; its Feet are swung under it on the first frame. Sets only placement fields
 * (pos, vel, angle, angVel, grounded, airJumpsLeft, legs).
 */
export function placeAtSpawn(
  c: Character,
  p: { x: Fx; y: Fx },
  stage: Stage,
  physics: PhysicsParams = DEFAULT_PHYSICS_PARAMS,
  loco: LocomotionParams = DEFAULT_LOCOMOTION_PARAMS,
): void {
  const centerX = ((stage.ground.x0 + stage.ground.x1) / 2) | 0;
  const facing: 1 | -1 = p.x > centerX ? -1 : 1;
  c.vel = { x: 0, y: 0 };
  c.angle = 0;
  c.angVel = 0;
  // Body half-height from the Ride_Height helper: center = surface - rideHeight - half.
  const half = -loco.rideHeight - rideHeightCenterY(c, 0, loco);
  const bottom = p.y + half;
  const s = supportSurface(stage, p.x, bottom);
  if (s !== null && s.y >= bottom) {
    c.pos = { x: p.x, y: rideHeightCenterY(c, s.y, loco) };
    c.grounded = true;
    c.airJumpsLeft = physics.maxAirJumps;
    c.legs = restingLegs(p.x, s.y, facing, loco, half);
  } else {
    c.pos = { x: p.x, y: p.y };
    c.grounded = false;
    c.airJumpsLeft = 0;
    c.legs = restingLegs(p.x, p.y, facing, loco, half);
  }
}

function respawn(c: Character, stage: Stage): void {
  const pts = stage.spawnPoints;
  const p = pts[c.spawnSlot % pts.length]!;
  c.damage = 0;
  c.balance = BALANCE_MAX;
  c.mode = 'Idle';
  c.attack = null;
  c.hitstunFrames = 0;
  c.knockdownFrames = 0;
  c.invulnFrames = 0;
  c.shielding = false;
  c.combo = null;
  c.juggle = false;
  placeAtSpawn(c, p, stage);
}

export function step(
  state: SimState,
  inputs: readonly InputFrame[],
  cfg: SimConfig,
  events?: ComboSummary[],
): SimState {
  const stage = stageFor(cfg);
  const filtered = filterInputs(state, inputs);

  const afterPhysics = stepPhysics(state, filtered, stage, cfg);
  const afterCombat = stepCombat(afterPhysics, filtered, cfg, undefined, events);

  const chars = afterCombat.characters.map(cloneCharacter);
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i]!;
    if (c.mode === 'Dead') {
      if (c.knockdownFrames > 0) c.knockdownFrames -= 1;
      if (c.knockdownFrames === 0) respawn(c, stage);
    } else if (c.mode !== 'Respawning' && isOutsideBlast(c.pos, stage.blast)) {
      c.mode = 'Dead';
      c.knockdownFrames = respawnFrames(cfg);
      c.vel = { x: 0, y: 0 };
      c.angVel = 0;
      c.attack = null;
      c.hitstunFrames = 0;
      c.shielding = false;
      c.juggle = false;
      if (c.combo && events) {
        events.push({ characterId: c.id, hits: c.combo.hits, totalDamage: c.combo.totalDamage });
      }
      c.combo = null;
    }
    const raw = inputs[i] ?? NEUTRAL_INPUT;
    c.lastInput = { buttons: raw.buttons, moveX: raw.moveX, moveY: raw.moveY };
  }

  return { frame: (state.frame + 1) >>> 0, characters: chars, rngSeed: state.rngSeed };
}
