# Design Document

## Overview

This feature replaces the direct-velocity ground movement in `shared/sim/physics.ts` with a Locomotion_System that simulates two Legs per Character. Each Leg ends in a Foot that is either Planted (gripping the Support_Surface with high friction) or in Swing (moving toward a target position, exerting no ground force). Pushing a direction starts a quick Step; holding it chains Steps into a Walk with a short ramp-up; reversing direction turns the Feet and brakes the old momentum with a Braking_Step.

The Locomotion_System sits inside the existing physics phase, between `applyMotion`'s current direct-velocity update and the static-geometry collision pass. It is a pure function of the previous `SimState`, the `InputFrame`s, the `Stage`, and a new `LocomotionParams` config object, matching the purity and determinism conventions already used by `stepPhysics` and `stepCombat`.

Legs and Feet never participate in hitbox or body collision tests: `Leg_State` is extra per-Character data that `combat.ts` and the body-body resolution in `physics.ts` do not read. This makes Requirement 2 (legs are not hittable) true by construction rather than by a runtime exclusion check, which also makes it trivially cheap (Requirement 12).

### Key design decisions

| Decision | Rationale |
|---|---|
| Model Plant_Friction as a velocity clamp on the component opposing Facing, not a classic friction force (`μN`) | The existing sim has no normal force model (characters are kept on the ground by direct position correction in `collideStatic`, not a resting contact force). A velocity-domain clamp is Q16.16-exact, order-independent, and composes simply with the existing `clamp`/`mul` fixed-point helpers. |
| Legs replace `applyMotion`'s horizontal accel/friction block entirely, rather than running alongside it | Requirement 4.6 and the feature's "ground movement comes from Planted Feet" premise mean there must be exactly one source of ground horizontal force. Running both would double-apply acceleration and make the properties in Requirement 4 unverifiable. Airborne horizontal motion (`airAccel`, Requirement 7.6) is unaffected; Legs apply no force while airborne. |
| `LegState` stored as two fixed slots (`legA`, `legB`) each with a `side: 'A' | 'B'` identity that does not change, rather than a `left`/`right` pair that gets reassigned | `Facing` and "the leg that last stepped" need continuity across Turns; a fixed identity array plus a `lastSteppedLeg` pointer avoids re-indexing and keeps `serialize`/`deserialize` layouts simple. |
| New `LocomotionParams` object (parallel to `PhysicsParams`), not new fields merged into `PhysicsParams` | Keeps `moveAccel`/`runSpeed` (now dead for ground movement, still used for airborne) separate from the new tunables, matching the existing pattern of `PhysicsParams` vs `SimConfig` vs `AttackParams` as separate concern-scoped config objects (Requirement 10). |
| Step target and friction math done with the existing `shared/fixed.ts` Q16.16 helpers only, no new math primitives | Requirement 8.1; `fixed.ts` already provides `add/sub/mul/div/clamp/abs/neg` which are sufficient for linear interpolation, impulses and clamps. |
| Per-Character Leg state cloned by extending `cloneCharacter` in `physics.ts` | Requirement 12.2 (no extra per-frame heap allocation beyond character cloning); Legs piggyback on the clone that already happens every frame. |

### Research summary

- The existing deterministic-sim conventions (pure functions returning cloned state, Q16.16 fixed-point via `shared/fixed.ts`, canonical fixed-size binary layout for `serialize`/`checksum`) are established by `shared/sim/physics.ts`, `shared/sim/combat.ts` and `shared/sim/state.ts`. This feature reuses those conventions rather than introducing new ones, so no external research was needed for the simulation core.
- Classic 2D platformer/fighting-game "foot planting" locomotion (e.g. inverse-kinematics foot IK used in many 3D engines) typically separates a *Swing* phase (foot free, following a parabolic or linear path to a target ahead of the body) from a *Plant/Stance* phase (foot fixed to the ground, body moves relative to it). This feature adapts that split to 2D side-view and to velocity-domain friction instead of IK, because the sim has no skeletal/IK solver and does not need one for a top-down forces model.

## Architecture

```mermaid
flowchart TB
  subgraph PhysicsPhase[stepPhysics - per Character]
    AM[applyMotion\nairborne accel + gravity + jump only]
    LS[stepLocomotion\nLeg_State update + ground force]
    AR[applyRotation]
    INT[integrate position]
    AM --> LS --> AR --> INT
  end
  BB[Body-body collision\n(unchanged, ignores Legs)]
  CS[collideStatic\n(unchanged, ignores Legs)]
  INT --> BB --> CS
```

`stepLocomotion` runs once per active Character per frame, after `applyMotion` (which now only handles gravity, jump and airborne horizontal accel) and before `applyRotation`/integration, so the horizontal force it computes is included in that frame's position integration exactly like the old friction term was.

### Locomotion state machine (per Leg)

```mermaid
stateDiagram-v2
  [*] --> Planted: spawn/respawn/land
  Planted --> Swing: Step begins on this Leg
  Swing --> Planted: Step completes (target reached or shortened)
  Swing --> Swing: airborne / Step cancelled -> swing-hold beneath body
  Planted --> Planted: idle hold, Walk hold, Braking_Step
```

### Character-level locomotion phase

```mermaid
stateDiagram-v2
  [*] --> Idle
  Idle --> Stepping: moveX non-zero (first push)
  Stepping --> Planted_Hold: Step completes, moveX back to 0
  Stepping --> Walking: moveX still non-zero in Step_Direction when Step completes
  Walking --> Walking: alternate-leg Step, Walk_Ramp advancing/finished
  Walking --> Planted_Hold: moveX becomes 0
  Walking --> Turning: moveX reverses sign
  Turning --> Braking: Turn completes (turnFrames elapsed or re-triggered)
  Braking --> Walking: velocity against new Step_Direction reaches 0
  Planted_Hold --> Stepping: moveX non-zero again
  Idle --> Swing_Hold: airborne
  Walking --> Swing_Hold: airborne
  Stepping --> Swing_Hold: airborne / Step cancelled
  Swing_Hold --> Planted_Hold: landed
```

## Components and Interfaces

### `shared/sim/locomotion.ts` (new module)

```typescript
import type { Fx } from '../types';
import type { SimConfig } from '../config';
import type { Stage } from './stage';
import type { Character, InputFrame } from './state';

/** Which of a Character's two Legs this is. Identity is fixed for the Character's lifetime. */
export type LegSide = 'A' | 'B';

export type FootPhase = 'Planted' | 'Swing';

export interface LegState {
  side: LegSide;
  phase: FootPhase;
  /** World-space foot position. */
  footX: Fx;
  footY: Fx;
  /** Frames remaining in the current Swing, or 0 when Planted. */
  swingFrames: number;
  /** Target footX for the current Swing (ignored while Planted). */
  targetX: Fx;
}

/** Per-Character locomotion state, added alongside Leg_State. */
export interface LocomotionState {
  legA: LegState;
  legB: LegState;
  /** Horizontal direction the Feet are oriented: 1 = right, -1 = left. */
  facing: 1 | -1;
  /** 'A' | 'B': the Leg that began the most recently started Step. */
  lastSteppedLeg: LegSide;
  /** Frames elapsed since the current Walk began; 0 when not walking. Drives Walk_Ramp. */
  walkFrames: number;
  /** Frames elapsed in the current Turn; 0 when not turning. */
  turnFrames: number;
  /** True for the single Step immediately following a completed Turn. */
  isBrakingStep: boolean;
}

export interface LocomotionParams {
  /** Frames for a Step's Swing phase, 2..12 (Requirement 10.3). */
  stepFrames: number;
  /** Horizontal distance a Step target is placed ahead of the Character, in Fx world units. */
  stepLength: Fx;
  /** Friction coefficient of a Planted Foot; must exceed `SimConfig.friction` (Requirement 10.4). */
  plantFriction: Fx;
  /** Forward impulse at Step start, at full Move_Input magnitude. */
  stepImpulse: Fx;
  /** Forward acceleration while Walking, at full Move_Input magnitude, after the ramp. */
  walkAccel: Fx;
  /** Multiplier applied to `walkAccel` during the Walk_Ramp (>= 1). */
  walkRampBoost: Fx;
  /** Frames over which Walk_Ramp acceleration falls from `walkAccel * walkRampBoost` to `walkAccel`, 1..60 (Requirement 10.3). */
  walkRampFrames: number;
  /** Frames for a Turn to complete, 1..12 (Requirement 10.3). */
  turnFrames: number;
  /** Cap on forward speed produced by Walk acceleration; must be <= `PhysicsParams.maxSpeed` (Requirement 10.5). */
  maxWalkSpeed: Fx;
}

export const DEFAULT_LOCOMOTION_PARAMS: Readonly<LocomotionParams>;

/** Returns a list of human-readable problems; empty when valid (Requirement 10.2). */
export function validateLocomotionParams(
  p: LocomotionParams,
  cfg: Pick<SimConfig, 'friction'>,
  physicsMaxSpeed: Fx,
): string[];

/** Both Feet Planted beneath `x`, facing `facing`. Used on spawn/respawn/landing. */
export function restingLegs(x: Fx, y: Fx, facing: 1 | -1): LocomotionState;

/** Both Feet in Swing, held beneath `x`. Used while airborne or after a cancelled Step. */
export function swingHoldLegs(prev: LocomotionState, x: Fx, y: Fx): LocomotionState;

/**
 * Advance one Character's Leg_State by one frame and return the horizontal force
 * (Fx, added to `c.vel.x` by the caller) produced by Planted Feet and Step impulses.
 * Pure; does not mutate `c` or `prevLegs`. `groundY` is the supporting surface height
 * at a given x (ground, platform, or null if none) used to shorten/cancel Steps.
 */
export function stepLocomotion(
  prevLegs: LocomotionState,
  c: Pick<Character, 'pos' | 'vel' | 'grounded' | 'mode'>,
  input: InputFrame,
  stage: Stage,
  params: LocomotionParams,
): { legs: LocomotionState; velocityDelta: Fx };
```

`stepLocomotion` is called from `stepPhysics` for each active Character, mirroring how `applyMotion`/`applyRotation`/`collideStatic` are already called in a loop over `chars`. Its `velocityDelta` is added to `c.vel.x` (then clamped to `maxSpeed` as today) before integration.

### `shared/sim/physics.ts` changes

- `Character.legs: LocomotionState` is added to the `Character` interface (defined in `state.ts`, see Data Models).
- `applyMotion` loses its `input.moveX` ground-movement branch (lines handling `c.grounded` accel and the no-input friction `mul(c.vel.x, cfg.friction)`); it keeps gravity, jump, and the `canAct`-gated airborne (`!c.grounded`) accel branch, and the final `clamp` to `maxSpeed`.
- A new call `const { legs, velocityDelta } = stepLocomotion(c.legs, c, input, stage, locoParams)` runs right after `applyMotion` and before `applyRotation`; `c.legs = legs; c.vel.x = clamp(add(c.vel.x, velocityDelta), neg(p.maxSpeed), p.maxSpeed)`.
- `stepPhysics` gains a `locoParams: LocomotionParams = DEFAULT_LOCOMOTION_PARAMS` parameter (mirrors the existing `params: PhysicsParams = DEFAULT_PHYSICS_PARAMS` default-parameter pattern) so existing call sites (`shared/sim/step.ts`) keep compiling with the default.
- `cloneCharacter` gains cloning of `c.legs` (`legA`, `legB` are plain data objects, so a shallow-per-field copy mirrors the existing `pos`/`vel`/`shape` cloning).
- `collideStatic`'s existing grounded/airborne detection is reused unchanged as the input to `stepLocomotion`'s swing-hold vs. step logic; `stepLocomotion` runs before `collideStatic` in frame order, so it uses the *previous* frame's `c.grounded` (same source `applyMotion` already relies on for `canAct`-gated accel), which is consistent with every other per-frame field in the sim being one frame behind newly-computed ground contact.

### `shared/sim/state.ts` changes

- `Character` interface gains `legs: LocomotionState`.
- `serialize`/`deserialize`/`CHAR_SIZE` extended per Data Models below.
- `respawn` in `step.ts` (not `state.ts`) is updated to call `restingLegs` (see Error Handling / Testing Strategy for the respawn-facing direction rule from Requirement 1.2 — "toward the stage center" — which `respawn` can compute from `stage.ground` midpoint vs. the spawn point).

### `shared/sim/step.ts` changes

- `respawn(c, stage)` sets `c.legs = restingLegs(p.x, stage.ground.y0, facingTowardCenter(p.x, stage))`, where `facingTowardCenter` returns `1` if the spawn x is left of the ground's horizontal midpoint, else `-1` (Requirement 1.2).
- The Dead/Respawning early-return behavior for Leg_State (Requirement 1.5) is satisfied because `stepLocomotion` is only called for `active` Characters in `stepPhysics` (same `isActive` gate already used there), so a Dead/Respawning Character's `legs` field is simply not touched that frame — consistent with how `vel`, `angle`, etc. are already left alone for inactive Characters.

### `shared/codec.ts` changes

`Correction` already carries the full serialized `SimState` (`Uint8Array`), so it automatically carries `Leg_State` once `serialize`/`deserialize` are extended — no codec field changes needed for `Correction` (Requirement 9.1, 9.2 for Correction).

`Snapshot`'s `EntitySnapshot` is a compact interpolation-only wire format (`id, x, y, vx, vy, flags`) for *Far* characters; Leg_State is derived simulation detail, not required for Far-character interpolation rendering (the existing design only interpolates body position). No change to `EntitySnapshot` is required by this feature; Requirement 9.1's "Snapshot ... carrying Leg_State" is satisfied because Near characters (which show Legs in detail per Requirement 11) are rendered from locally-simulated `SimState`/`Correction`, not from `Snapshot`. This is called out explicitly for user review below.

### `client/render.ts` changes

- New `legPose(c: Character): { legA: {x,y,planted}, legB: {x,y,planted} }`-style helper (exact shape TBD in implementation) reading `c.legs`, converting `Fx` to display units with `fromFx`.
- `drawCharacter` gains a step that draws both Legs (a line or thin shape from the body to each `footX/footY`) and a Foot marker whose fill style differs when `phase === 'Planted'` vs `'Swing'` (Requirement 11.3).
- Drawing order: Legs/Feet drawn before the body ellipse so the body visually sits on top, or after — a presentation choice left to implementation; it does not affect hit/collision area (Requirement 11.4), since `render.ts` never feeds back into `sim`.
- `cullCharacters` is unchanged: culling stays keyed on the body position/diameter margin (Requirement 11.6 says Legs use "the same culling rule as the Character body", i.e. no separate cull pass for Legs).
- Knockdown rendering (Requirement 11.5): `bodyPose`'s existing `toppled` flag already distinguishes Knockdown; the new Leg-drawing code checks `c.mode === 'Knockdown'` and skips the Planted-tint/indicator styling in that branch (Legs are still drawn from `c.legs`, just without the Planted visual distinction).

## Data Models

```typescript
// shared/sim/locomotion.ts
type LegSide = 'A' | 'B';
type FootPhase = 'Planted' | 'Swing';

interface LegState {
  side: LegSide;
  phase: FootPhase;
  footX: Fx;
  footY: Fx;
  swingFrames: number;   // 0..12, fits u8
  targetX: Fx;
}

interface LocomotionState {
  legA: LegState;
  legB: LegState;
  facing: 1 | -1;        // stored as i8: 1 or -1
  lastSteppedLeg: LegSide;
  walkFrames: number;    // 0..~3600, fits u16 (generous cap, see validation)
  turnFrames: number;    // 0..12, fits u8
  isBrakingStep: boolean;
}

// shared/sim/state.ts
interface Character {
  // ...existing fields unchanged...
  legs: LocomotionState;
}
```

### Binary layout addition (`shared/sim/state.ts`)

`Leg_State` is appended to the existing fixed-size per-Character record (`CHAR_SIZE`) as a fixed-size block, keeping the "canonical fixed-size records" convention used by `serialize`/`deserialize`/`checksum`:

| Offset | Field | Bytes | Encoding |
|---|---|---|---|
| 0 | `legA.footX` | 4 | i32 LE (Fx) |
| 4 | `legB.footX` | 4 | i32 LE (Fx) |
| 8 | `legA.footY` | 4 | i32 LE (Fx) |
| 12 | `legB.footY` | 4 | i32 LE (Fx) |
| 16 | step `targetX` | 4 | i32 LE (Fx); target of the stepping Foot, 0 when no Foot is stepping |
| 20 | `walkFrames` | 2 | u16 LE |
| 22 | flags | 2 | u16 LE, bit-packed (below) |

Flags (u16): bit 0 `legA.phase`, bit 1 `legB.phase` (0=Planted, 1=Swing), bit 2 `facing` (0=+1, 1=-1), bit 3 `lastSteppedLeg` (0='A', 1='B'), bit 4 `isBrakingStep`, bits 5-9 stepping Foot `swingFrames` (0..31), bits 10-15 `turnFrames` (0..63).

Total: `4 + 4 + 4 + 4 + 4 + 2 + 2 = 24` bytes per Character, meeting the 24-byte budget in Requirement 12.3.

The format is lossless for every Leg_State that `restingLegs`, `swingHoldLegs` and `stepLocomotion` produce, because of these invariants in `shared/sim/locomotion.ts`:

- `side` is implied by position (legA/legB).
- At most one Foot has `swingFrames > 0`: a Step starts only when no Foot is stepping, and held (`swingFrames` 0) Feet are Planted before a Step starts. That Foot is the one named by `lastSteppedLeg`, which Step start sets. The other Foot has `swingFrames` 0.
- `targetX == footX` for every Foot that is not stepping (Planted, or held in Swing with `swingFrames` 0). Only the stepping Foot's `targetX` is stored.
- `footX`/`footY` stay full i32 per Foot, since a Planted Foot keeps the `footY` of the surface it was planted on (which can differ between Feet on different platforms).

`serialize` throws `RangeError` naming the field when a value does not fit (`walkFrames` > 65535, `turnFrames` > 63, `swingFrames` > 31) or an invariant is violated (`swingFrames > 0` on a Foot other than `lastSteppedLeg` or not in Swing; `targetX != footX` on a non-stepping Foot; invalid `phase`, `facing`, `lastSteppedLeg`, `side`). `deserialize` throws `RangeError` when the decoded flags break the invariants (`swingFrames > 0` while the `lastSteppedLeg` Foot is Planted, or a non-zero step `targetX` with no stepping Foot), matching the existing `mode`/`shape kind` validation pattern (Requirement 8.7). `swingFrames` is not range-checked against `stepFrames` because params are external.
### `shared/config.ts` / new `shared/sim/locomotion.ts` params

`LocomotionParams` is validated by `validateLocomotionParams`, following the existing `validateSimConfig` pattern (collect all problems into a string array, never throw):

- `stepFrames` in `[2, 12]`.
- `turnFrames` in `[1, 12]`.
- `walkRampFrames` in `[1, 60]`.
- `plantFriction > cfg.friction` (Requirement 10.4).
- `maxWalkSpeed <= physicsMaxSpeed` (Requirement 10.5).
- `walkRampBoost >= toFx(1)` (so Walk_Ramp acceleration is never less than steady-state Walk acceleration, Requirement 5.4).

### Hit_Resolver / body collision (no data model change)

`hitboxOverlapsBody` (combat.ts) and `contactOf`/`bodiesOverlap` (physics.ts) take a `Character` but only ever read `pos`, `angle`, `shape`; they are not modified to read `legs`, which is how Requirement 2.1/2.2 are satisfied structurally rather than with an added exclusion branch.

## Spring Suspension (Requirement 13)

This section extends the design so that Planted Feet hold the body above the Support_Surface. It supersedes the earlier statement that `collideStatic` is unchanged: `collideStatic` gains a Foot_Contact pass, and `applyMotion` applies gravity to a Supported Character. Everything else in the earlier sections stays as written.

### Model

Each Planted Foot is a one-sided damped spring between the body and the Support_Surface. The spring pushes up and never pulls. Let `y` grow downward as elsewhere in `shared/sim`.

```
bottom   = bodyBottom(c)                       // existing helper in locomotion.ts
gap      = surfaceY - bottom                   // Clearance, Fx, >= 0 while the body is above the surface
dip      = rideHeight - gap                    // Fx, negative inside the Leg_Slack zone
perFoot  = clamp(mul(springStiffness, dip) + mul(springDamping, c.vel.y), 0, maxSupportForce)
accel    = planted * perFoot                   // planted in {0, 1, 2}, integer count of Planted Feet
c.vel.y  = sub(c.vel.y, accel)                // upward is negative y
```

`c.vel.y` is positive while the body moves down, so the damping term pushes up when falling and is clamped to zero when the sum is negative. Gravity (`cfg.gravity`, 0.5) keeps pulling down every frame. In equilibrium `planted * springStiffness * dip = gravity`, so the body settles at `gap = rideHeight - gravity / (planted * springStiffness)`. With the defaults this is a Dip of about 0.83 units with two Feet and 1.67 units with one Foot. The 0.83 unit change when weight shifts between one and two Feet is the visible bob.

The force uses the position and velocity at the start of the frame (semi-implicit Euler: velocity is updated first, then integrated by the existing position update). All operations are `mul`, `add`, `sub`, `clamp` on Q16.16 values plus one integer multiply by a count of at most 2, so the result is bit-exact on every platform (Requirement 13.22).

Stability: the damping coefficient per Foot is capped at 0.5, so the total damping stays at or below 1 and the velocity update cannot overshoot its sign. The total stiffness is `planted * springStiffness`, which is at most 0.6 per unit for the defaults.

### Where it runs in `stepPhysics`

```mermaid
flowchart TB
  AM[applyMotion<br/>gravity if airborne or Supported, jump, air accel] --> LS[stepLocomotion<br/>Leg_State, horizontal delta]
  LS --> SU[applySuspension<br/>vertical Support_Force, new]
  SU --> AR[applyRotation]
  AR --> INT[integrate pos]
  INT --> BB[body-body collision]
  BB --> CS[collideStatic<br/>body contact, then Foot_Contact grounded]
```

1. `applyMotion`: gravity is added when `!c.grounded` (as before) or when the Character is in a Supporting_Mode and `c.grounded` (new, so the spring has a weight to carry). The jump branch is unchanged. It sets `vel.y = -jumpSpeed` and `grounded = false`.
2. `stepLocomotion`: unchanged apart from two details. It picks its surface with the shared `supportSurface` helper (below), and `swingHoldLegs` places the Feet at `bodyBottom + rideHeight` so the Legs dangle at full length when airborne or in Hitstun and Knockdown.
3. `applySuspension(c, legs, stage, locoParams)` (new, in `physics.ts`, with the pure arithmetic in `suspensionAccel` in `locomotion.ts`): runs only when `c.grounded` and `c.mode` is Idle or Attack and at least one Foot of the updated `legs` is Planted. Because a jump clears `grounded` in step 1, the takeoff frame receives no Support_Force and `vel.y` is exactly `-jumpSpeed` (Requirement 13.10). The result is clamped to `maxSpeed` like every other velocity write.
4. `applyRotation`, integration and body-body collision are unchanged.
5. `collideStatic` runs the existing body contact test first. A body that reaches the surface (bottom-out) is snapped, its `vel.y` is zeroed and it is grounded, exactly as before. If there is no body contact, the Character is in a Supporting_Mode and is not dropping through a platform, the Foot_Contact pass runs.

### Shared helpers (`shared/sim/locomotion.ts`)

```typescript
/** Nearest Support_Surface at or below `bottom` under `x`; falls back to the nearest surface by distance. */
export function supportSurface(stage: Stage, x: Fx, bottom: Fx): Surface | null;

/** Upward acceleration (Fx, >= 0) from `planted` Planted Feet. Pure. */
export function suspensionAccel(gap: Fx, velY: Fx, planted: number, p: LocomotionParams): Fx;

/** True when a Foot touches the surface: gap in [0, rideHeight + legSlack]. */
export function hasFootContact(gap: Fx, p: LocomotionParams): boolean;

/** Body center y that gives Clearance == rideHeight above `surfaceY` for this body. */
export function rideHeightCenterY(c: Pick<Character, 'shape' | 'angle'>, surfaceY: Fx, p: LocomotionParams): Fx;
```

`standingSurface` (existing) is replaced by `supportSurface`. The old helper chose the surface nearest the body bottom in either direction, which can pick a platform above a hovering body. `supportSurface` prefers surfaces at or below the body bottom and falls back to the old rule so that rounding at body contact still resolves.

### New `LocomotionParams` fields and defaults

| Field | Default | Meaning |
|---|---|---|
| `rideHeight` | `toFx(18)` | Leg length. Clearance target. The body radius is 20 with the default `charDiameter` of 40 |
| `legSlack` | `toFx(3)` | Extra reach that still counts as Foot_Contact, so a rebound after landing does not drop grounded for a frame |
| `springStiffness` | `toFx(0.3)` | Per-Foot force per unit of Dip |
| `springDamping` | `toFx(0.45)` | Per-Foot force per unit of downward velocity |
| `maxSupportForce` | `toFx(3)` | Per-Foot cap, six times gravity |

`validateLocomotionParams` takes `Pick<SimConfig, 'friction' | 'gravity'>` as its second argument (the only signature change, existing callers pass a full `SimConfig`) and adds these checks: `rideHeight > 0`; `0 <= legSlack < rideHeight`; `springStiffness > 0`; `0 <= springDamping <= toFx(0.5)`; `maxSupportForce > cfg.gravity`; `springStiffness * rideHeight > cfg.gravity` (Requirement 13.17, 13.18). The defaults are a starting point and are tuned by the simulation tests of tasks 11 and 13.

### Grounded and Foot_Contact in `collideStatic`

For a Character in Idle or Attack mode with no body contact, the pass finds `surf = supportSurface(stage, c.pos.x, bottom)` over the ground and the one-way platforms (platforms are skipped while the Character is dropping through, as today). It sets `grounded = true` when `hasFootContact(gap)` and either `c.grounded` is already true or `c.vel.y >= 0`. The second condition is the landing rule and the platform pass-through rule in one: a rising body (after a jump) does not land, and a body that was already supported keeps contact through the small upward rebound inside the Leg_Slack zone. The pass never moves `pos.y` and never changes `vel.y`, so it cannot fight the spring. Walls, `airJumpsLeft` restoration and the existing platform and ground code for non-supporting modes are unchanged.

Because grounded now means Foot_Contact for Supported Characters, `stepLocomotion`, `applyRotation` (rolling) and the jump check keep working on the hovering body without change. Landing and gravity while airborne are unchanged: no Foot_Contact means no spring and no new collision rule, and the body is stopped by body contact as before.

### Landing

A Character that falls onto a surface reaches Foot_Contact at `gap = rideHeight + legSlack`. On the next frame `stepLocomotion` Plants both held Feet (existing Requirement 1.4 behavior), and the spring decelerates the body. For a landing speed up to `jumpSpeed` (11) the defaults give a peak Dip of roughly 11 to 15 units, which stays below `rideHeight`, so the body does not touch the surface. A faster fall (up to `maxSpeed` 40) exceeds the force limit and bottoms out through body contact, which snaps and zeroes `vel.y` as before.

### Jump takeoff

From a supported stance the jump branch of `applyMotion` sets `vel.y = -jumpSpeed` and `grounded = false`. `applySuspension` and the Foot_Contact pass see `grounded = false` and `vel.y < 0`, so neither applies. `stepLocomotion` returns swing-hold legs on the same frame. Horizontal velocity is untouched (Requirement 7.6).

### Non-supporting modes

In Hitstun, Knockdown, Dead and Respawning, `applySuspension` and the Foot_Contact pass do not run. A Character that enters Hitstun or Knockdown while hovering still has `grounded = true` from Foot_Contact on that frame, so `applyMotion` adds no gravity (the gravity rule is "airborne, or grounded in a Supporting_Mode"). `collideStatic` finds no body contact and does not run the Foot_Contact pass for the new mode, so it sets `grounded = false`. From the next frame gravity applies and the body falls to the surface through body contact, so Knockdown lies on the ground. This costs one frame without gravity and no extra code. The existing bounce in Hitstun is unchanged.

A Character that wakes from Knockdown into Idle with body contact is grounded and Supported. Its Dip is `rideHeight`, so the spring (capped at `2 * maxSupportForce`) lifts the body to Ride_Height without a separate code path.

### Spawn and respawn

`respawn` (`shared/sim/step.ts`), `server/match.ts` and `client/training.ts` find `supportSurface` under the spawn point. When one exists they set `pos.y = rideHeightCenterY(...)`, `grounded = true`, `airJumpsLeft = maxAirJumps`, and `legs = restingLegs(x, surface.y, facing)` (Feet on the surface, not at the body). When no surface lies under the spawn point the Character spawns airborne with swing-hold legs as before.

### Combat

`hitboxOverlapsBody` reads only the body (`pos`, `angle`, `shape`), so the hurtbox follows the hovering body automatically and Legs stay unhittable (Requirements 13.19, 13.20, 2.1 to 2.3). The suspension makes the body trajectory depend on the number of Planted Feet, so Requirement 2.4 is scoped to the combat phase for a fixed body state. Property 4 keeps this scope: it substitutes `legs` and compares `stepCombat` outcomes. Properties 22, 23 and 27 use generators that include hovering and bobbing Characters.

### Serialization and rollback

No serialized field is added. The compression comes from `pos.y`, `vel.y`, `shape`, `angle`, the Stage and the Planted count that the 24-byte Leg_State already carries. The Leg_State layout, `serialize`, `deserialize` and `checksum` are unchanged (Requirement 13.21). Every input to the suspension is part of the saved `SimState`, so replay from a restored state is exact (Requirement 8.5).

### Renderer

`legPose` already reads `footX` and `footY` and `drawLegs` already draws from the body to each Foot, so the Legs lengthen to the hover gap with no code change beyond the new Foot heights. The airborne swing-hold Feet now dangle at `bodyBottom + rideHeight` (Requirement 13.23). Requirement 11 needs no change.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system—essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

### Property 1: Dead/Respawning Characters have unchanged Leg_State

For all `SimState` values and input sequences, for any Character in `Dead` or `Respawning` mode before a `step` call, that Character's `legs` after the call is deeply equal to its `legs` before the call.

**Validates: Requirements 1.5**

### Property 2: Airborne Feet swing-hold beneath the Character with no ground force

For all airborne Characters (`grounded === false`) and any input, after one locomotion update both Feet are in the `Swing` phase positioned beneath the Character's body, and the horizontal velocity change attributable to Legs is zero.

**Validates: Requirements 1.3, 3.3, 3.7**

### Property 3: Landing plants both Feet within 3 frames

For all Characters that transition from airborne to grounded on some frame, simulating forward from that frame results in both Feet reaching the `Planted` phase within 3 frames.

**Validates: Requirements 1.4**

### Property 4: Combat outcomes are independent of Leg_State

For all attacker/target `Character` pairs and any two `Leg_State` values substituted for the target's `legs`, running one combat step produces identical damage, hitstun, knockback and balance results, and for all attacks, overlap against a target is determined only by the target's body shape, never by Leg or Foot position.

**Validates: Requirements 2.1, 2.2, 2.3, 2.4**

### Property 5: A Step begins with the alternate Leg and reaches its target within `stepFrames`

For all grounded, act-able Characters at rest (both Feet Planted, no Step in progress) and any non-zero `Move_Input`, a Step begins using the Leg other than `lastSteppedLeg`, in the direction of the sign of `Move_Input`, and that Leg's Foot reaches its target position within `stepFrames` frames of simulation, at which point it is `Planted`.

**Validates: Requirements 3.1, 3.2, 3.4**

### Property 6: Step forward impulse scales with Move_Input magnitude

For all Steps that begin, the horizontal velocity change applied at Step start is in the Step_Direction and its magnitude is a non-decreasing function of `|Move_Input|`, reaching the configured maximum impulse at `|Move_Input| = 127`.

**Validates: Requirements 3.5**

### Property 7: A Step target without ground support is shortened to the nearest supported position

For all Step attempts whose unshortened target position (`stepLength` ahead of the Character) has no Support_Surface beneath it, the Locomotion_System places the Foot at the nearest x position (between the Character and the unshortened target) that does have a Support_Surface beneath it, never beyond the original target.

**Validates: Requirements 3.6**

### Property 8: Planted Foot friction never reverses velocity and is bounded by the Plant_Friction limit

For all Characters with at least one Foot Planted and any horizontal velocity, the velocity-domain reduction applied against the Facing-opposing component of velocity is between 0 and that component's magnitude (it never flips the sign of the opposing component) and the per-frame reduction never exceeds the configured Plant_Friction limit.

**Validates: Requirements 4.1, 4.2, 4.4**

### Property 9: Motion along Facing is unaffected by Plant_Friction

For all Characters with at least one Foot Planted, the velocity component along the Facing direction after a locomotion update differs from before only by the Step/Walk acceleration terms, never by a Plant_Friction reduction.

**Validates: Requirements 4.3**

### Property 10: Horizontal speed never exceeds `maxSpeed`

For all Characters and any input sequence, after every simulation step the magnitude of horizontal velocity is less than or equal to `PhysicsParams.maxSpeed`.

**Validates: Requirements 4.6**

### Property 11: A held direction chains Steps into a Walk with no idle gap and at least 1 Planted frame between Steps

For all Characters that hold `Move_Input` non-zero in one direction while grounded across multiple Step completions, each new Step begins on the alternate Leg with no frame in between where both Feet are simultaneously unplanted and uncommitted to a new Step, and at least one Foot is Planted for at least 1 frame between any two consecutive Steps.

**Validates: Requirements 5.1, 5.7**

### Property 12: Walk_Ramp acceleration is never less than steady-state Walk acceleration

For all Walks in progress, the forward acceleration applied during the `walkRampFrames` immediately after the Walk starts is greater than or equal to the acceleration applied once the ramp has finished, for the same `Move_Input` magnitude.

**Validates: Requirements 5.3, 5.4**

### Property 13: Walk acceleration is bounded by `maxWalkSpeed`

For all Walks in progress and any input sequence, the forward speed produced by Walk acceleration never exceeds `maxWalkSpeed`.

**Validates: Requirements 5.5**

### Property 14: Releasing input during a Walk completes the current Step then settles to Planted

For all Walks where `Move_Input` becomes zero, the Locomotion_System finishes the Step already in progress (does not cancel it mid-Swing) and both Feet end Planted once that Step completes, after which Plant_Friction alone governs the Character's deceleration.

**Validates: Requirements 5.6**

### Property 15: Reversing direction while moving starts a Turn that completes within `turnFrames`, then a Braking_Step that zeroes opposing momentum before resuming a Walk

For all Characters walking with nonzero velocity when `Move_Input` reverses to point opposite the current Facing, a Turn begins and Facing changes to the new Step_Direction within `turnFrames` frames; the Step that follows is marked as a Braking_Step and, while Planted, reduces the Character's velocity component against the new Step_Direction every frame until it reaches zero, at which point the Locomotion_System continues into an ordinary Walk in the new Step_Direction.

**Validates: Requirements 6.1, 6.2, 6.3, 6.4**

### Property 16: A second reversal during a Turn restarts the Turn toward the latest direction without exceeding `turnFrames` from that reversal

For all Turns in progress, if `Move_Input` reverses again before the Turn completes, the Turn restarts toward the new Step_Direction and completes within `turnFrames` frames counted from the second reversal, not from the first.

**Validates: Requirements 6.5**

### Property 17: Starting a Turn resets the Walk_Ramp

For all Walks in progress, when a Turn begins, `walkFrames` (the Walk_Ramp progress counter) resets to 0, so the following Walk ramps up from the Step speed again rather than resuming the prior ramp position.

**Validates: Requirements 6.6**

### Property 18: Locomotion ignores Move_Input during Hitstun, Knockdown and Dead, and cancels an in-progress Step into swing-hold

For all Characters in `Hitstun`, `Knockdown` or `Dead` mode, no Step or Walk begins or continues regardless of `Move_Input`, and if a Step was in progress when the Character entered `Hitstun` or `Knockdown` that frame, both Feet move to the `Swing` phase held beneath the Character on the following frame.

**Validates: Requirements 7.1, 7.3**

### Property 19: Plant_Friction does not reduce Hitstun knockback velocity

For all Characters in `Hitstun` mode with at least one Foot Planted and nonzero velocity from knockback, the locomotion velocity delta applied that frame is zero (Plant_Friction is suppressed).

**Validates: Requirements 7.2**

### Property 20: Attack mode and Shielding do not block Step/Walk or Plant_Friction

For all Characters in `Attack` mode while grounded, `Move_Input` continues to produce Steps and Walks exactly as in `Idle`; for all shielding Characters with a Planted Foot, Plant_Friction continues to apply.

**Validates: Requirements 7.4, 7.5**

### Property 21: Jumping preserves horizontal velocity at takeoff

For all grounded Characters that jump, the horizontal velocity immediately after takeoff equals the horizontal velocity immediately before takeoff (the jump changes only `vel.y` and Leg phase, never `vel.x`).

**Validates: Requirements 7.6**

### Property 22: Serialization round-trip includes Leg_State

For all valid `SimState` values (including their `legs` fields), `deserialize(serialize(state))` produces a `SimState` deeply equal to the original, including every field of `legs` for every Character.

**Validates: Requirements 8.3, 8.4**

### Property 23: Rollback replay matches straight simulation, including Leg_State

For all initial `SimState` values and input sequences, restoring a saved state via `deserialize` partway through and re-simulating the remaining inputs produces a `SimState` equal to simulating the full input sequence straight through, including `legs` for every Character.

**Validates: Requirements 8.5**

### Property 24: `deserialize` rejects out-of-range Leg_State encodings

For all byte buffers that are structurally valid except for an out-of-range `legA.phase`, `legB.phase`, `facing`, or `lastSteppedLeg` encoding, `deserialize` throws a `RangeError`.

**Validates: Requirements 8.7**

### Property 25: Codec round-trip for Snapshot/Correction is unaffected by this feature

For all valid `Message` values of type `Snapshot` or `Correction`, `parse(print(msg))` (chained through a second `print`) produces an equivalent message, consistent with the existing codec round-trip guarantee, now also covering `Correction` payloads whose embedded `SimState` carries `legs`.

**Validates: Requirements 9.1, 9.2, 9.3**

### Property 26: Invalid `LocomotionParams` are rejected with descriptive errors

For all `LocomotionParams` values with at least one field outside its valid range (`stepFrames`, `turnFrames`, `walkRampFrames` out of bounds, `plantFriction` not greater than ground friction, or `maxWalkSpeed` greater than `PhysicsParams.maxSpeed`), `validateLocomotionParams` returns a non-empty list of problem strings, and for all values with every field in range it returns an empty list.

**Validates: Requirements 10.2, 10.3, 10.4, 10.5**

### Property 27: Determinism — identical inputs produce identical Leg_State

For all initial `SimState` values and input sequences, running `step` twice from the same starting state with the same inputs produces identical `legs` for every Character on every frame (byte-identical under `serialize`).

**Validates: Requirements 8.1, 8.2, 8.6**

### Property 28: Support_Force is bounded and shared between Planted Feet

For all `gap`, `velY` and `planted` in {0, 1, 2}, `suspensionAccel` returns a value between 0 and `planted * maxSupportForce`, returns 0 when `planted` is 0, and equals the sum of the per-Foot forces, so the value for 2 Planted Feet equals twice the value for 1 Planted Foot.

**Validates: Requirements 13.1, 13.6, 13.11**

### Property 29: No Support_Force without a Supporting_Mode, a Planted Foot or a Support_Surface

For all Characters in Hitstun, Knockdown, Dead or Respawning mode, for all Characters with no Planted Foot, and for all Characters whose body center lies outside every Support_Surface, one `stepPhysics` call changes `vel.y` only by gravity, body collision and body-body resolution, never by a Support_Force.

**Validates: Requirements 13.11, 13.12, 13.14**

### Property 30: The body never touches the Support_Surface while supported

For all Supported Characters (circle or ellipse at rest angle, ground or platform) with no external force that start at Ride_Height or land from a jump at a speed up to `jumpSpeed`, and for all input sequences of Step, Walk, Turn, Braking_Step and idle holds, Clearance stays greater than zero on every frame and the Character stays grounded.

**Validates: Requirements 13.3, 13.8**

### Property 31: A standing Character settles to the equilibrium height

For all Supported Characters standing still with no external force, after 90 frames Clearance is within 0.5 world units of `rideHeight - gravity / (planted * springStiffness)` and `|vel.y|` is below 0.05 world units per frame.

**Validates: Requirements 13.4, 13.2**

### Property 32: Single-Foot support holds the body with a bounded Dip

For all Supported Characters taking Steps or Walking from rest, on every frame with exactly one Planted Foot the Dip is at most one quarter of `rideHeight`, and across a Step the Clearance varies by less than `rideHeight` divided by 4.

**Validates: Requirements 13.5, 13.6**

### Property 33: Foot_Contact determines grounded and a supported jump is exact

For all Supported Characters, `grounded` is true on every frame in which `hasFootContact` holds and the Character is not rising, and for every jump taken from a supported stance, the vertical velocity after `applyMotion` and `applySuspension` equals `-jumpSpeed` and horizontal velocity is unchanged.

**Validates: Requirements 13.7, 13.8, 13.10**

### Property 34: Landing from a jump is absorbed by the Legs

For all Characters that jump and land again on the same Support_Surface with no external force, grounded becomes true at the first frame with Foot_Contact, both Feet Plant within 3 frames, and the body does not touch the Support_Surface during the landing.

**Validates: Requirements 13.3, 13.7, 13.9**

### Property 35: Without Foot_Contact the body behaves as before the suspension

For all Characters with no Foot_Contact (airborne) and for all Characters in Hitstun or Knockdown, one `stepPhysics` call changes `vel.y` only by gravity and body collision (matching a reference model of gravity plus the original `collideStatic` ground rule), and for all Knockdown Characters above a Support_Surface, the body bottom rests on the Support_Surface after enough frames of falling.

**Validates: Requirements 13.9, 13.12, 13.13**

### Property 36: Spawn and respawn place the body at Ride_Height

For all spawn points above a Support_Surface and all body shapes, the spawned Character has Clearance equal to `rideHeight` within 1 raw Fx unit of rounding, `grounded` true and both Feet Planted at the surface height.

**Validates: Requirements 13.15**

### Reflection on redundant properties

The initial draft also considered separate properties for "Step begins on alternate leg" and "Step reaches target in `stepFrames`" (merged into Property 5, since both describe the single observable outcome of one Step), for "Plant_Friction applies" and "Plant_Friction bounded by limit and never reverses sign" (merged into Property 8, which subsumes both the existence and the bound), and for "external force reduced by friction" as a separate property from "velocity opposing Facing is reduced" (folded into Property 8, since an external force is just another contributor to the pre-friction velocity — the property is agnostic to the velocity's source). "Combat outcome independent of Leg_State" and "Hit_Resolver excludes Legs/Feet from overlap" were merged into Property 4, since structurally they are the same claim (overlap/outcome depend only on body data) tested at two call sites (`hitboxOverlapsBody` directly, and `stepCombat` end-to-end).

## Error Handling

- **Invalid `LocomotionParams`**: `validateLocomotionParams` returns descriptive strings (never throws), matching `validateSimConfig`. Callers (server/match setup, tests) are expected to check this before starting a match, the same way `validateSimConfig` is already checked.
- **Malformed serialized Leg_State**: `deserialize` throws `RangeError` with a message identifying the offending field (`legA.phase`, `facing`, etc.), matching the existing style (`'invalid mode'`, `'invalid shape kind'`).
- **Step target with no Support_Surface anywhere between the Character and the unshortened target**: the Locomotion_System keeps the Foot at the Character's current support point (does not step at all / Step length degrades to the maximum walkable distance) rather than throwing; there is always a valid fallback (stand still) so no error path is needed here, only the shortening behavior in Property 7.
- **Invalid suspension parameters**: `validateLocomotionParams` reports each violated bound of Requirement 13.17 and 13.18 and never throws.
- **Landing faster than the springs can absorb**: the Support_Force cap lets the body reach the surface. Body contact snaps it and zeroes `vel.y` as before, so no error path is needed.
- **No Support_Surface under the body center**: the Support_Force is zero and the Character is airborne, as for walking off a ledge.
- **Leg_State for an unknown/removed Character index**: not applicable — `legs` lives on `Character`, which is already removed from `SimState.characters` when a player leaves (existing behavior, unchanged).
- **Stage with no Support_Surface anywhere under the Character (e.g. mid-air platform edge cases)**: Property 2/3 cover the airborne swing-hold fallback; a Character with `grounded === false` never attempts a Step, so there is no error case, only the airborne branch.

## Testing Strategy

**Suspension additions (Requirement 13):** Properties 28 to 36 use the same fast-check setup. New arbitraries generate supported stances at Ride_Height on the ground and on platforms, circle and ellipse bodies, and input sequences of Steps, Walks and Turns. The existing property generators for Properties 22, 23 and 27 are extended with hovering Characters. Existing tests that place a Character directly on the ground and assert `pos.y == ground - radius`, `vel.y == 0` after landing, or a body resting on the ground while Idle must be updated to expect Ride_Height and the damped bob (`stage.property.test.ts`, `step.test.ts`, `locomotion.test.ts`, `locomotion.perf.test.ts`, `client/main.test.ts`, `client/training.test.ts`). Concrete unit tests cover the equilibrium heights with one and two Feet, the default-parameter landing at 11 units per frame, and a bottom-out at 40 units per frame.

**Property-based testing is appropriate for this feature.** The Locomotion_System is a pure function (`stepLocomotion`, plus the pure `stepPhysics`/`step` it plugs into) with a rich input space (Character state, input sequences, Stage geometry, params) and many universal invariants (friction bounds, speed caps, round-trip serialization, determinism), which is exactly the profile property-based testing targets. `shared/codec.property.test.ts`, `shared/sim/stage.property.test.ts` and `shared/sim/state.property.test.ts` already establish the project's property-testing conventions using **fast-check** (already a dev dependency, see `package.json`), with `vitest` as the runner.

**Library and configuration:**
- Use `fast-check` (`fc`), the library already used throughout `shared/sim/*.property.test.ts`.
- Each property test runs a minimum of 100 iterations: `fc.assert(fc.property(...), { numRuns: 100 })` (or higher, matching the existing files' convention of using `numRuns` explicitly where the default is insufficient).
- Each test is tagged with a comment immediately above it: `// Feature: physics-leg-locomotion, Property N: <property text>`.
- Each of the 36 properties above is implemented as a single property-based test in a new `shared/sim/locomotion.property.test.ts` (Properties 28 to 36 may live in `shared/sim/suspension.property.test.ts`), following the file-per-module pattern already used (`stage.property.test.ts`, `state.property.test.ts`, `codec.property.test.ts`).

**Arbitraries needed (new, alongside existing ones in the `*.property.test.ts` files):**
- Random `LegState`/`LocomotionState` generators (valid phase/side/frame-count combinations).
- Random grounded/airborne `Character` generators extending the existing `makeChar`-style helpers seen in `stage.property.test.ts`/`step.test.ts`, now including a `legs` field.
- Random `InputFrame` sequences biased toward sustained direction holds and reversals (needed to exercise Walk/Turn/Braking_Step properties, which require multi-frame sequences rather than single-frame inputs).
- Random `LocomotionParams` within and outside valid ranges (for Property 26).

**Unit tests** (new `shared/sim/locomotion.test.ts`, plus small additions to `shared/sim/state.test.ts`-equivalent coverage and `client/render.ts`'s existing test file if present) cover concrete examples and integration points that are awkward to state as universal properties:
- A concrete spawn/respawn example asserting both Feet Planted and Facing toward center for a specific spawn point left and right of center (Requirement 1.2).
- A concrete example of an attack hitbox placed exactly over a Foot position (away from the body) registering no hit (Requirement 2.3 — the specific "only a Leg/Foot" placement scenario).
- A benchmark-style timing test asserting `stepPhysics` on 50 Characters adds no more than 2 ms versus a baseline without Legs, run as a single measurement rather than 100 property iterations (Requirement 12.1 — a performance assertion, not a universal property; iterating it 100 times would only add noise).
- A unit test on `cloneCharacter` confirming it performs no additional heap allocation pattern beyond the existing per-field copies (code-inspection-backed assertion / allocation count check), covering Requirement 12.2 directly rather than through generated inputs.
- Rendering: `client/render.ts` changes get example-based tests (consistent with the existing non-property tests for rendering in this codebase) checking that `drawCharacter` issues leg/foot draw calls with the expected Planted/Swing visual distinction, and that Knockdown mode suppresses the Planted indicator — UI drawing output is example/snapshot territory, not a property (matching the workflow guidance that UI rendering is not a PBT target), so these stay as targeted unit tests even though the rest of the feature uses PBT.

**Balance between unit and property tests:** property tests own every universal invariant (friction bounds, round-trips, determinism, Walk/Turn state-machine timing); unit tests are kept few and are reserved for concrete integration points (spawn direction, a specific hit-exclusion example, performance/allocation checks, and rendering) that either cannot be stated as "for all X" or are explicitly out of PBT's scope per the workflow's rendering/performance guidance.
