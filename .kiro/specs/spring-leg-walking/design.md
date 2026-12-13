# Design Document: Spring Leg Walking

## Overview

Walking is produced by two spring Legs. The Legs hold the body up (replacing `suspensionAccel`). A small gait state machine changes each Leg's target length, so the Legs pull and push the body along. The Legs alternate and cross: the Rear Foot pushes, lets go, swings past the other Foot and catches the body ahead. All code is in `shared/sim`. Terms are defined in `requirements.md`.

Changed files:

| File | Change |
| --- | --- |
| `shared/sim/locomotion.ts` | New `LegState`, `LocomotionState`, `LocomotionParams`. New `stepLegs` replaces `stepLocomotion`. The step, walk, turn and plant-friction code and `suspensionAccel` are gone. `supportSurface`, `hasFootContact`, `rideHeightCenterY`, `restingLegs` and `swingHoldLegs` are kept (reshaped). New `hipPosition`, `hasSuction`, `isDrawSuction`. |
| `shared/sim/physics.ts` | `applyMotion` adds no ground acceleration. `stepPhysics` calls `stepLegs`, which returns a linear and an angular acceleration. `applySuspension` is deleted. |
| `shared/sim/state.ts` | New 24-byte Leg_State block in `serialize`, `deserialize`, `checksum`. |
| `shared/sim/step.ts` | `placeAtSpawn` passes the body half-height to `restingLegs`. |
| `client/render.ts` | `legPose` and `drawLegs` draw Hip to Foot, with a Suction state. |
| `.kiro/specs/physics-leg-locomotion` | "Superseded in part" note. |

`combat.ts` is not touched.

## Geometry

Coordinates: x right, y down (as in `physics.ts`). Body angle `a` rotates body-frame offsets with the table `sin` and `cos`. A circle's `angle` is its rolling angle, so the Legs treat a circle as upright (`tiltOf`).

- **Hips slide.** A Hip's body-frame offset is `(clamp(footX - pos.x, -hipSpan, hipSpan), hipDepth)`. Each Hip slides along the bottom of the body toward its own Foot, like a pelvis turning. A Foot ahead pulls from the front of the body and a Foot behind pushes from the back, whichever Leg it is. This is what lets the Legs cross. With Hips fixed to one side, a crossed Front_Leg pulled from the back of the body, tipped it backward, and the second step stalled.
- **Hips sit high.** Defaults `hipSpan = 8`, `hipDepth = 8`. The vertical pull of the Front_Leg (lever `hipSpan`) then dominates the horizontal forces (lever `hipDepth`). With low Hips (`hipDepth = 17`, the first try) the body leaned backward during each step.
- **Stand_Length** = `(rideHeight + halfHeight - hipDepth) / cos(standAngle)`, with `halfHeight` the half-height at angle 0. Defaults give `(18 + 20 - 8) / cos 15° = 31.06`.
- **Standing Foot x** = `pos.x ± (hipSpan + standDx)`, with `standDx = Stand_Length * sin(standAngle)`. It is measured from the upright body, so a tilt does not move the standing spots. The more-left Foot takes the left spot, so crossed Legs stay crossed at rest.
- `standAngle` is stored as an Fx radian value and used only through `sin` and `cos` from `fixed.ts`.

Spawn placement keeps `rideHeightCenterY`: the standing equilibrium puts the body at exactly `rideHeight` Clearance.

## Leg force

For each Planted Leg:

```
u        = (foot - hip) / len                       // unit vector, Hip -> Foot
hipVel   = (vel.x, vel.y - gravity) + angVel x (hip - center)   // start-of-frame velocity
rate     = -dot(u, hipVel)                          // d(len)/dt, the Foot is fixed
f        = springStiffness * (target - len) - springDamping * rate
f        = clamp(f, suction ? -suctionForce : 0, maxSupportForce)
accel   += -f * u                                   // f > 0 pushes the body away from the Foot
accel.y -= bobDamping * u.y² * hipVel.y             // bobbing damper, vertical only
angAccel += cross(hip - center, -f * u) * legTorqueScale   // ellipse bodies only
```

The mass is 1, as in the rest of the simulation, so a force is an acceleration. `legTorqueScale` stands in for 1 / moment of inertia. A Swing Leg adds nothing.

**Preload.** Every Target_Length includes `gravity / (2 * springStiffness * cos(standAngle))`. Two standing Legs then carry the body at exactly Stand_Length, and the body sits at exactly `rideHeight` Clearance (Requirement 2.7).

**Start-of-frame velocity.** `applyMotion` adds gravity before `stepLegs` runs. Damping on that velocity read 0.5 units/frame of "falling" every frame and lifted the body 0.75 units.

**Two dampers.** `springDamping` (0.1) damps motion along the Leg and is kept low: with a high value, a Front_Leg whose Hip moves toward its Foot pushes the body back. `bobDamping` (0.35) damps vertical bobbing and is applied as a vertical force. When it acted along the Leg, a Foot planted far behind turned every fall into a forward push, and the Ball hopped away indefinitely after a shove.

**One-way grip.** While a direction is held, the body already moves that way, and its speed is below `slideMaxSpeed` (5), a Planted Leg's horizontal force against the walking direction is dropped (`fx = 0`), as if the Foot slid. Only that force component is dropped: vertical support, forward pushes and pulls still count, and the torque uses the reduced force. The body carries its speed through each step instead of being braked by the Front_Leg as it straightens. While turning around and at or above `slideMaxSpeed`, the Feet grip both ways. The cap is needed: without it the Oval kept accelerating (3.0, 5.5, 7.7, 9.6 units/frame in successive seconds).

**Waiting glide.** While Waiting (no direction pressed) and moving at between `slideStopSpeed` (1) and `glideMaxSpeed` (7 units/frame), both Feet stay Planted and glide along with the body. Each frame they ease 15% of the way (`glideEase`) toward their Catch_Step spots, the standing spot plus `catchLead` frames of speed, so they run slightly ahead. No new steps are taken and Stumbles are not checked. The Legs only push up and down: the sideways force and the Suction pull are scaled by `grip`, which is 0 while gliding, and Standing_Balance is scaled the same way. Leg damping uses the Hip speed relative to the gliding Foot. `stepLegs` adds light friction, `min(speed, slideFriction + slideDrag * speed)` per frame (0.01 plus 2% of the speed), and moves the gliding Feet with the body by the velocity `stepPhysics` is about to integrate. Below `slideStopSpeed` the Feet stop gliding and grip both ways. Because they are already at the Catch_Step spots, no step is needed: the body rolls into its spring Legs, the Suction holds, and the springs rock it back over its Feet.

Each part was needed:

- **Glide instead of stepping.** Before this, the Legs kept taking Catch_Steps every 5 frames during the slide, the body bobbed about 10 units, and the grab at 1 unit/frame was a jolt (speed 0.98, 0.52, 0.20 in two frames, then a rebound).
- **Suction off while gliding.** With Suction on, the stretched rear Leg pulled the back of the body down while the front Leg pushed up, and the Oval toppled backward.
- **Damping relative to the Foot.** Treating gliding Feet as fixed read the slide as one Leg squashing and the other stretching, and held a 0.22 rad backward tilt.
- **Balance faded out.** At glide speed Standing_Balance lengthened the front Leg by its full 6 units and tipped the body back.
- **Feet ahead at the grab, no grip ramp.** Blending the grip in from 2 units/frame let the body slide about 19 units past its slowing Feet, and the trailing Suction pulled it over. Easing the Feet to exactly the Catch_Step spot avoids a tidy step at the hand-over.
- **`glideMaxSpeed` above walking speed.** Walking can reach 5.1 units/frame; with the glide capped at 5 the Feet gripped hard for one frame on release (a 0.93 jolt on the Ball).
- **Friction plus a stop speed.** Without friction the body glided about 1,000 units. Without `slideStopSpeed` the one-way grip pumped small Leg wobbles into forward pushes and the body never quite stopped.

**Standing_Balance.** The passive sideways stiffness of two splayed springs is small (about `k * sin²θ - f * cos²θ / L`). While no step is under way, each Planted Leg's target changes by `±clamp(balanceGain * (x - feetMid + balanceDamping * vx), ±balanceMax)`. The Leg on the side the body drifts toward lengthens and pushes it back. Both standing Feet also have Suction, so the other Leg can pull. An uprighting term on the body angle was tried and removed, because it coupled with the centring term into a slow unstable drift.

## Gait state machine

The state is per Character and is part of Leg_State. The Front_Leg is the Foot further in the Step_Direction.

```
 Stand --(input, front Reach >= drawReachMin, rear trails <= rearReachMax)--> Draw
   |  \--(input, otherwise)--> Reposition (Rear Foot swings past, lands ahead) --> Draw
   |
 Draw --(drawFrames, or front Reach <= drawEndReach, or input zero / reversed)--> Release
 Release: Front_Leg lengthens back; Rear Foot lets go at once and swings forward past it
 Release done --> input held: Draw, with the Foot that just landed as the Front_Leg
              --> no input:   Stand, with a Catch_Step for any Foot out of place
```

Target lengths, with `t` the progress through the phase (0..1) and `s = |moveX| / 127` (1 with no input):

| Phase | Front_Leg target | Rear_Leg target | Suction |
| --- | --- | --- | --- |
| Stand | preload ± balance | preload ± balance | both Feet |
| Draw | `preload - drawShorten * s * t` | `min(preload + pushExtend * s * t * behind, maxLegLength)` | Front_Leg |
| Release | `preload - drawShorten * s * (1 - t)` | swinging, no force | none |
| Reposition | the Planted Leg holds at preload (± balance with no input); the other swings | | none |

`preload = Stand_Length + gravity / (2 * springStiffness * cos(standAngle))`. `behind = clamp(-Reach / standDx, 0, 1)`: a Rear_Leg pushes only once its Foot is behind its Hip. Without this, a Rear Foot still ahead of the body pushed it backward and walking went the wrong way.

Swing targets follow the body every frame:

- **Direction held, body not moving against it** (slower than 0.5 units/frame the other way): `pos.x + dir * (hipSpan + stepReach)`, ahead of the body.
- **Otherwise** (no input, or still moving against the input): a Catch_Step on the side of the body away from the Planted Foot, at `hipSpan + standDx` from the center plus `clamp(vx * catchLead, ±stepReach)`. Without the "against the input" rule, a reversal made the Ball run away backward: each forward Foot landed on its trailing side and pushed it faster.

Why the gait works physically:

1. **Draw.** The Front Foot is ahead of the body. Its Leg shortens and Suction lets it pull the front of the body down and forward, which tips the body forward. The Rear_Leg, behind, extends and pushes.
2. **Release.** The Front_Leg lengthens and lifts the lean. The Rear Foot lets go and swings past to land `hipSpan + stepReach` ahead.
3. **Next step.** The Foot that landed becomes the Front_Leg of the next Draw. A steady Walk is Draw and Release alone, about 10 frames per step, with the Oval's lean holding at about 0.11 to 0.14 rad.

**Stumble** (Requirement 7.2) runs every frame on the Planted Feet. If a Planted Leg is longer than `maxLegLength`, tilted more than `maxLegAngle`, or has its Foot above its Hip, the Foot lets go into a Catch_Step. If the other Foot is already swinging, both re-plant at once at their Catch_Step positions.

**Standing tidy-up.** While the body moves at 0.5 units/frame or more, each Foot is compared with its Catch_Step spot, so a Foot that just landed ahead to brake stays planted. Nearly at rest, it is compared with the standing spot. Always using the standing spot made the catch Foot step straight back, so nothing braked. Always using the Catch_Step spot made the Ball shuffle in place forever.

## Interaction with existing physics

- `applyMotion` keeps gravity, jump and air control. Grounded movement comes only from the Legs.
- `stepPhysics` order per body: `applyMotion`, `stepLegs`, add accelerations to `vel` (and `aw` to `angVel` for a supported ellipse), `applyRotation`, integrate.
- `applyRotation`: the ellipse's grounded `div(vel.x, boundingRadius) >> 2` term would add a tilt proportional to speed. It is skipped for characters in a Supporting_Mode, so the lean comes from the Legs only (Requirement 5.2). The circle keeps rolling (Requirement 5.5).
- `collideStatic` keeps the body contact test and the Foot_Contact pass (`hasFootContact` with `rideHeight + legSlack`).
- Hitstun, Knockdown, airborne: `swingHoldLegs` hangs the Feet at Stand_Length below the Hips with gait `Stand` and no force.
- Landing: `stepLegs` Plants both Feet at standing positions in the first grounded frame.
- The Renderer reads `hipPosition` and `isDrawSuction` from `locomotion.ts`.

## Data model

```ts
type GaitPhase = 'Stand' | 'Draw' | 'Release' | 'Reposition';

interface LegState { side: 'A' | 'B'; phase: 'Planted' | 'Swing'; footX: Fx; footY: Fx; }

interface LocomotionState {
  legA: LegState; legB: LegState;
  gait: GaitPhase;
  gaitFrame: number;      // 0..63
  frontLeg: 'A' | 'B';
  dir: 1 | -1;            // Step_Direction of the last step
  swingFrames: number;    // frames left in a swing, 0..31
  swingTargetX: Fx;       // target x of the swinging Foot (0 when none)
}
```

Binary layout (24 bytes, little-endian):

| Offset | Size | Field |
| --- | --- | --- |
| 0 | 4 | legA.footX (i32) |
| 4 | 4 | legB.footX (i32) |
| 8 | 4 | legA.footY (i32) |
| 12 | 4 | legB.footY (i32) |
| 16 | 4 | swingTargetX (i32, 0 when `swingFrames` is 0) |
| 20 | 4 | flags (u32): bits 0-1 gait, 2-7 gaitFrame, 8 frontLeg (1 = B), 9 dir (1 = left), 10 legA.phase, 11 legB.phase (1 = Swing), 12-16 swingFrames, 17-31 must be 0 |

Same size as before, so Requirement 12.3 holds. `deserialize` throws `RangeError` for reserved bits, `swingTargetX` non-zero with no swing, or `swingFrames > 0` without exactly one Foot in Swing. `checksum` hashes the same bytes. There is no wire version field in `codec.ts`, so old saved states and replays fail with `RangeError` or a length mismatch. This is accepted.

## Default parameters (tuned)

| Param | Default | Param | Default |
| --- | --- | --- | --- |
| standAngle | 15° | suctionForce | 2 |
| hipSpan | 8 | drawShorten | 6 |
| hipDepth | 8 | pushExtend | 6 |
| rideHeight | 18 | drawFrames | 8 |
| legSlack | 9 | releaseFrames | 6 |
| springStiffness | 0.3 | repositionFrames | 5 |
| springDamping | 0.1 | drawReachMin | 6 |
| bobDamping | 0.35 | drawEndReach | 2 |
| maxSupportForce | 3 | stepReach | 14 |
| maxLegLength | 42 | rearReachMax | 26 |
| maxLegAngle | 0.87 rad (about 50°) | standTolerance | 2 |
| legTorqueScale | 0.002 | catchLead | 2 frames |
| balanceGain | 0.5 | balanceDamping | 4 frames |
| balanceMax | 6 | minWalkSpeed | 1.5 |
| slideMaxSpeed | 5 | slideStopSpeed | 1 |
| slideDrag | 0.02 | slideFriction | 0.01 |
| glideMaxSpeed | 7 | glideGripSpeed | 1 (no grip ramp) |
| glideEase | 0.15 | | |

Measured with these defaults (default `SimConfig`, from rest, full input):

| Scenario | Oval | Ball |
| --- | --- | --- |
| Distance in 120 frames | 469 | 515 |
| Speed after the first 30 frames | 3.1 to 5.1 | 3.7 to 5.2 |
| Average speed from the second second on | about 4.9 | about 5.0 |
| Lean while walking (after 60 frames) | 0.02 to 0.085 rad | n/a (rolls) |
| Waiting after 120 frames of walking | glides 163 units with no steps, bob 1.4 units, biggest speed change 0.18, still at 73 frames, upright by about 110 | glides 172 units with no steps, bob 3.7, biggest change 0.17, still at 73 |
| Reversal, frames until moving the other way at 1 unit/frame | 7 | 10 |

Before the one-way grip, the Oval covered 269 units in 120 frames at 1.95 to 2.7 units/frame, leaned 0.10 to 0.20 rad, and stopped in 38 frames.
| Reversal, frames until moving the new way | about 10 | about 30 |

## Risks and decisions

- **Tuning**: the gait is an emergent result of the force balance. The scenario tests in `walk.test.ts` pin the behaviour: standing, walking both ways, stopping, reversing, shoves, jumps and landings.
- **Single-leg support in swings**: one Leg holds the body for 5 frames during each swing. The Legs stay within `maxLegAngle` in normal walking.
- **Circle body**: Legs do not tilt it (rolling stays). Walking works through the same translational forces.
- **Latency**: a reversal ends the current Draw at once. The Oval moves the other way within about 10 frames. The Ball needs about 30, because it must first catch its own momentum.
- **Earlier gait**: before the Legs crossed, the Leg on the walking side was always the front (a shuffle). It needed two swings per step and its speed swung between 0.6 and 4.2 units/frame.
- **Alternatives considered**: (a) commanding the lean angle directly, rejected because hits could not disturb it; (b) Hips fixed to one side, rejected because crossed Legs then lean the body backward.

## Correctness properties

- **P1**: `deserialize(serialize(s))` equals `s`, including Leg_State.
- **P2**: Rollback replay equals straight simulation.
- **P3**: Determinism for identical inputs.
- **P4**: Leg_Force is within `[0, maxSupportForce]` without Suction and within `[-suctionForce, maxSupportForce]` with it. Suction is true only in `Draw` on the `frontLeg`, or on both Feet in `Stand`.
- **P5**: A standing Character settles to the equilibrium Clearance within 0.5 units and drifts less than 0.5 units per 60 frames.
- **P6**: Holding a direction for 120 frames moves the Character that way, reaches `minWalkSpeed`, and alternates the Front_Leg with the Feet crossing.
- **P7**: Releasing the direction returns the Character to `Stand`, upright, at rest within 60 frames.
- **P8**: A shove during a Walk stops its progress and the Character recovers to `Stand`. A hard shove from standing makes a Foot let go and catch the body.
- **P9**: No Leg_Force in Hitstun, Knockdown, Dead, Respawning or airborne.
- **P10**: A jump from `Stand` has `vel.y == -jumpSpeed` and keeps `vel.x`.
- **P11**: Combat outcomes for a fixed body state do not depend on Leg_State.
- **P12**: Invalid `LocomotionParams` are rejected with a descriptive message.
- **P13**: Swinging Feet plant on a Support_Surface (a platform edge shortens the target).

## Testing strategy

Vitest and fast-check, as in the rest of `shared/sim`. `shared/sim/walk.test.ts` holds scripted input scenarios with the default `SimConfig` for both the Oval and the Ball, plus `stepLegs` and validation unit tests. The property generators in `state.property.test.ts` and `codec.property.test.ts` cover the new Leg_State. The property tests for P4, P5, P9, P10 and P13 are not written yet; the scenarios cover them by example. `locomotion.perf.test.ts` keeps the 50-Character benchmark.
