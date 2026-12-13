# Implementation Plan: Physics Leg Locomotion

## Overview

Implementation is in TypeScript, following the existing `shared/sim` conventions (pure functions, Q16.16 fixed-point from `shared/fixed.ts`, vitest and fast-check). The work starts with the standalone `locomotion.ts` module, then adds Leg_State to `Character` and the binary format, then wires `stepLocomotion` into `stepPhysics` and `respawn`. Rendering, codec verification and performance checks come last. Property tests go in `shared/sim/locomotion.property.test.ts`, and each is tagged `// Feature: physics-leg-locomotion, Property N: ...`.

## Tasks

- [x] 1. Create the locomotion module foundations
  - [x] 1.1 Create `shared/sim/locomotion.ts` with types, params and helpers
    - Define `LegSide`, `FootPhase`, `LegState`, `LocomotionState`, `LocomotionParams` and `DEFAULT_LOCOMOTION_PARAMS`
    - Implement `validateLocomotionParams` (returns a list of problem strings, never throws)
    - Implement `restingLegs` and `swingHoldLegs`
    - Export the new module from `shared/index.ts`
    - _Requirements: 1.1, 1.2, 1.3, 8.1, 10.1, 10.2, 10.3, 10.4, 10.5_

  - [ ]* 1.2 Write property test for params validation
    - **Property 26: Invalid LocomotionParams are rejected with descriptive errors**
    - **Validates: Requirements 10.2, 10.3, 10.4, 10.5**

- [x] 2. Implement `stepLocomotion`
  - [x] 2.1 Implement `stepLocomotion` in `shared/sim/locomotion.ts`
    - Step start with the alternate Leg, Swing interpolation over `stepFrames`, and Plant on completion
    - Step target shortening to the nearest Support_Surface, and Step cancel when the Character leaves the ground
    - Step impulse scaled by `|moveX|`, Walk chaining with no idle frame, Walk_Ramp acceleration, and the `maxWalkSpeed` cap
    - Plant_Friction as a velocity clamp on the component opposing Facing, with no reduction along Facing
    - Turn, Braking_Step and Walk_Ramp reset on Turn, including restart on a second reversal
    - Mode rules: ignore input in Hitstun, Knockdown and Dead; suppress friction in Hitstun; cancel Steps on entering Hitstun or Knockdown; keep processing in Attack and while shielding
    - Airborne swing-hold, Plant within 3 frames of landing, and keep takeoff velocity on jump
    - _Requirements: 1.3, 1.4, 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 5.1, 5.2, 5.3, 5.4, 5.5, 5.6, 5.7, 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 7.1, 7.2, 7.3, 7.4, 7.5, 7.6, 8.1, 8.6_

  - [ ]* 2.2 Write property tests for airborne and Step behavior
    - **Property 2: Airborne Feet swing-hold beneath the Character with no ground force**
    - **Property 5: A Step begins with the alternate Leg and reaches its target within stepFrames**
    - **Property 6: Step forward impulse scales with Move_Input magnitude**
    - **Property 7: A Step target without ground support is shortened to the nearest supported position**
    - **Validates: Requirements 1.3, 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7**

  - [ ]* 2.3 Write property tests for Plant_Friction and speed limit
    - **Property 8: Planted Foot friction never reverses velocity and is bounded by the Plant_Friction limit**
    - **Property 9: Motion along Facing is unaffected by Plant_Friction**
    - **Property 10: Horizontal speed never exceeds maxSpeed**
    - **Validates: Requirements 4.1, 4.2, 4.3, 4.4, 4.6**

  - [ ]* 2.4 Write property tests for Walk
    - **Property 11: A held direction chains Steps into a Walk with no idle gap**
    - **Property 12: Walk_Ramp acceleration is never less than steady-state Walk acceleration**
    - **Property 13: Walk acceleration is bounded by maxWalkSpeed**
    - **Property 14: Releasing input during a Walk completes the current Step then settles to Planted**
    - **Validates: Requirements 5.1, 5.3, 5.4, 5.5, 5.6, 5.7**

  - [ ]* 2.5 Write property tests for Turn and Braking_Step
    - **Property 15: Reversing direction starts a Turn, then a Braking_Step that zeroes opposing momentum**
    - **Property 16: A second reversal during a Turn restarts it without exceeding turnFrames**
    - **Property 17: Starting a Turn resets the Walk_Ramp**
    - **Validates: Requirements 6.1, 6.2, 6.3, 6.4, 6.5, 6.6**

  - [ ]* 2.6 Write property tests for combat and mode interaction
    - **Property 18: Locomotion ignores Move_Input in Hitstun, Knockdown and Dead, and cancels an in-progress Step**
    - **Property 19: Plant_Friction does not reduce Hitstun knockback velocity**
    - **Property 20: Attack mode and Shielding do not block Step/Walk or Plant_Friction**
    - **Validates: Requirements 7.1, 7.2, 7.3, 7.4, 7.5**

  - [ ]* 2.7 Write unit tests in `shared/sim/locomotion.test.ts`
    - `restingLegs` and `swingHoldLegs` examples, `DEFAULT_LOCOMOTION_PARAMS` validates cleanly
    - A concrete Step, Walk and Turn sequence with expected Foot phases
    - _Requirements: 1.2, 3.1, 5.1, 6.1, 10.1_

- [x] 3. Add Leg_State to `Character` and the serialized format
  - [x] 3.1 Extend `shared/sim/state.ts`
    - Add `legs: LocomotionState` to `Character`
    - Extend `CHAR_SIZE`, `serialize`, `deserialize` and `checksum` with the 21-byte Leg_State block
    - Throw `RangeError` naming the field when `phase`, `facing` or `lastSteppedLeg` is out of range
    - Update existing character factories and test helpers so the code compiles
    - _Requirements: 1.1, 8.3, 8.4, 8.7, 12.3_

  - [ ]* 3.2 Write property tests for serialization
    - **Property 22: Serialization round-trip includes Leg_State**
    - **Property 24: deserialize rejects out-of-range Leg_State encodings**
    - Add to `shared/sim/state.property.test.ts`
    - **Validates: Requirements 8.3, 8.4, 8.7**

- [x] 4. Integrate locomotion into the simulation step
  - [x] 4.1 Update `shared/sim/physics.ts`
    - Remove the grounded acceleration and friction branch from `applyMotion`, keeping gravity, jump and airborne acceleration
    - Call `stepLocomotion` in `stepPhysics` for active Characters only, after `applyMotion` and before `applyRotation`, and add `velocityDelta` to `vel.x` with the `maxSpeed` clamp
    - Add the `locoParams` parameter defaulting to `DEFAULT_LOCOMOTION_PARAMS`
    - Clone `legs` in `cloneCharacter`
    - _Requirements: 1.5, 2.1, 2.2, 4.6, 7.6, 8.2, 8.6, 12.2_

  - [x] 4.2 Update `respawn` in `shared/sim/step.ts`
    - Set `c.legs = restingLegs(...)` with Facing toward the stage center on spawn and respawn
    - Confirm `step` passes through the default `locoParams` and that existing callers compile
    - _Requirements: 1.2, 1.5_

  - [ ]* 4.3 Write property tests for simulation integration
    - **Property 1: Dead/Respawning Characters have unchanged Leg_State**
    - **Property 3: Landing plants both Feet within 3 frames**
    - **Property 21: Jumping preserves horizontal velocity at takeoff**
    - **Validates: Requirements 1.4, 1.5, 7.6**

  - [ ]* 4.4 Write property tests for combat independence, rollback and determinism
    - **Property 4: Combat outcomes are independent of Leg_State**
    - **Property 23: Rollback replay matches straight simulation, including Leg_State**
    - **Property 27: Determinism, identical inputs produce identical Leg_State**
    - **Validates: Requirements 2.1, 2.2, 2.3, 2.4, 8.2, 8.5, 8.6**

- [x] 5. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 6. Render Legs and Feet
  - [x] 6.1 Update `client/render.ts`
    - Add a leg pose helper that reads `c.legs` and converts with `fromFx`
    - Draw both Legs and Feet in `drawCharacter`, with a distinct visual state for Planted and Swing Feet
    - In Knockdown, draw Legs from Leg_State without the Planted tint or indicator
    - Keep `cullCharacters` keyed on the body, and leave hit and collision areas unchanged
    - Update `client/main.ts` and `client/rollback.ts` only if they construct Characters or need Leg_State to compile
    - _Requirements: 11.1, 11.2, 11.3, 11.4, 11.5, 11.6_

  - [ ]* 6.2 Write unit tests for leg rendering
    - Leg and Foot draw calls are issued for each Character
    - The Planted and Swing styles differ
    - Knockdown suppresses the Planted indicator
    - Off-screen Characters are culled
    - _Requirements: 11.1, 11.3, 11.5, 11.6_

- [x] 7. Verify codec compatibility
  - [x] 7.1 Extend codec property and unit tests for Leg_State
    - Confirm `Correction` payloads that carry `legs` round-trip through `print` and `parse`
    - Confirm the `Input` message format is unchanged
    - Confirm a `Correction` with out-of-range Leg_State yields a descriptive parse error or `RangeError` on deserialize, adjusting `shared/codec.ts` only if needed
    - **Property 25: Codec round-trip for Snapshot/Correction is unaffected by this feature**
    - **Validates: Requirements 9.1, 9.2, 9.3, 9.4, 9.5**

- [x] 8. Performance and allocation checks
  - [x] 8.1 Add benchmark and allocation tests
    - A 50-Character `step` benchmark asserting Leg overhead of at most 2 ms per frame
    - A check that `cloneCharacter` adds no allocations beyond the per-field copies
    - A check that serialized size grows by at most 24 bytes per Character
    - _Requirements: 12.1, 12.2, 12.3_

- [x] 9. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 10. Add suspension parameters and helpers (Requirement 13)
  - [x] 10.1 Extend `shared/sim/locomotion.ts`
    - Add `rideHeight`, `legSlack`, `springStiffness`, `springDamping` and `maxSupportForce` to `LocomotionParams` and `DEFAULT_LOCOMOTION_PARAMS` (18, 3, 0.3, 0.45, 3)
    - Change `validateLocomotionParams` to take `Pick<SimConfig, 'friction' | 'gravity'>` and add the bounds of Requirements 13.17 and 13.18
    - Add `supportSurface` (replaces `standingSurface`), `suspensionAccel`, `hasFootContact` and `rideHeightCenterY`
    - Place swing-hold Feet at `bodyBottom + rideHeight` and make `stepLocomotion` use `supportSurface`
    - Update existing callers of `validateLocomotionParams` and tests that build `LocomotionParams` objects
    - _Requirements: 13.1, 13.6, 13.11, 13.16, 13.17, 13.18, 13.22, 13.23_

  - [ ]* 10.2 Write property tests for the suspension arithmetic and parameters
    - **Property 28: Support_Force is bounded and shared between Planted Feet**
    - **Property 26: Invalid LocomotionParams are rejected with descriptive errors** (extend the generator with the new fields)
    - **Validates: Requirements 13.1, 13.6, 13.11, 13.17, 13.18**

- [x] 11. Wire the suspension into the physics step
  - [x] 11.1 Update `shared/sim/physics.ts` for the vertical Support_Force
    - Apply gravity in `applyMotion` when the Character is airborne, or grounded in Idle or Attack mode
    - Add `applySuspension` and call it after `stepLocomotion` and before `applyRotation`, only for a grounded Character in Idle or Attack mode with at least one Planted Foot
    - Subtract the Support_Force from `vel.y` and clamp to `maxSpeed`
    - Keep the jump branch exact so takeoff `vel.y` equals `-jumpSpeed`
    - _Requirements: 13.1, 13.2, 13.6, 13.10, 13.11, 13.12, 13.22_

  - [x] 11.2 Add the Foot_Contact pass to `collideStatic`
    - Keep the existing body contact test first (bottom-out snaps and zeroes `vel.y`)
    - For Idle and Attack Characters with no body contact, set `grounded` from `hasFootContact` when the Character was already grounded or has `vel.y >= 0`, without changing `pos.y` or `vel.y`
    - Skip platforms while dropping through, restore `airJumpsLeft` on contact, and leave non-supporting modes on the original rules
    - _Requirements: 13.7, 13.8, 13.9, 13.13, 13.14_

  - [ ]* 11.3 Write property tests for standing and stepping on the suspension
    - **Property 29: No Support_Force without a Supporting_Mode, a Planted Foot or a Support_Surface**
    - **Property 30: The body never touches the Support_Surface while supported**
    - **Property 31: A standing Character settles to the equilibrium height**
    - **Property 32: Single-Foot support holds the body with a bounded Dip**
    - Create `shared/sim/suspension.property.test.ts`
    - **Validates: Requirements 13.3, 13.4, 13.5, 13.8, 13.11, 13.12, 13.14**

  - [ ]* 11.4 Write property tests for grounded, jump, landing and unsupported modes
    - **Property 33: Foot_Contact determines grounded and a supported jump is exact**
    - **Property 34: Landing from a jump is absorbed by the Legs**
    - **Property 35: Without Foot_Contact the body behaves as before the suspension**
    - **Validates: Requirements 13.3, 13.7, 13.8, 13.9, 13.10, 13.12, 13.13**

- [x] 12. Spawn and respawn at Ride_Height
  - [x] 12.1 Update spawn code paths
    - In `respawn` (`shared/sim/step.ts`), `server/match.ts` and `client/training.ts`, find the Support_Surface under the spawn point with `supportSurface`
    - Set `pos.y` with `rideHeightCenterY`, `grounded` true, `airJumpsLeft` to `maxAirJumps` and `legs` from `restingLegs` with the surface height, keeping the Facing rule of Requirement 1.2
    - Keep the airborne spawn when no surface lies under the spawn point
    - _Requirements: 13.15, 1.2_

  - [ ]* 12.2 Write property test for spawn height
    - **Property 36: Spawn and respawn place the body at Ride_Height**
    - **Validates: Requirements 13.15**

- [x] 13. Update existing tests and tune defaults
  - [x] 13.1 Update existing tests that assume the body rests on the ground
    - Review `shared/sim/step.test.ts`, `shared/sim/stage.property.test.ts`, `shared/sim/state.test.ts`, `shared/sim/locomotion.test.ts`, `shared/sim/locomotion.perf.test.ts`, `shared/codec.test.ts`, `client/main.test.ts` and `client/training.test.ts`
    - Replace expectations of `pos.y == ground - radius` and of `vel.y == 0` while standing with Ride_Height and the settled equilibrium, and update test helpers that call `restingLegs` or `validateLocomotionParams`
    - Run the simulation tests and adjust the default suspension values only if Properties 30 and 34 fail
    - _Requirements: 13.2, 13.3, 13.4, 13.7, 13.16_

  - [ ]* 13.2 Extend existing property generators and combat property
    - Add hovering and bobbing Characters to the generators of **Property 22**, **Property 23** and **Property 27**
    - Extend **Property 4** so the Hit_Resolver result is compared for a fixed body state with different `legs`
    - **Validates: Requirements 2.4, 8.5, 13.19, 13.20, 13.21, 13.22**

  - [ ]* 13.3 Write unit tests for the suspension
    - Equilibrium Clearance with one and two Planted Feet for the default parameters
    - Landing at 11 units per frame stays above the surface and landing at 40 units per frame bottoms out
    - Walking off a ledge, dropping through a platform and waking from Knockdown
    - Serialized size stays at 24 bytes of Leg_State per Character
    - _Requirements: 13.4, 13.5, 13.7, 13.14, 13.21_

- [x] 14. Renderer and performance checks for the suspension
  - [x] 14.1 Verify rendering of Legs at the new height in `client/render.ts`
    - Confirm `legPose` and `drawLegs` draw from the body to Feet that are Ride_Height below it, and adjust only if the Legs clip or detach
    - Update the leg rendering tests in `client/` for the new Foot heights
    - _Requirements: 13.23, 11.2_

  - [x] 14.2 Extend the 50-Character benchmark in `shared/sim/locomotion.perf.test.ts`
    - Assert the Suspension adds at most 0.5 ms per frame over the version without it
    - _Requirements: 13.24, 12.1_

- [x] 15. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for a faster MVP
- Each task references specific requirements for traceability
- Checkpoints ensure incremental validation
- Property tests validate universal correctness properties
- Unit tests validate specific examples and edge cases
- Requirements 2.1 and 2.2 hold by construction, because `combat.ts` and body collision never read `legs`. Property 4 guards against regressions.
- Requirement 9.1 is met through `Correction`. `Snapshot` carries only Far-character interpolation data, as the design states.

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1.1"] },
    { "id": 1, "tasks": ["2.1", "3.1"] },
    { "id": 2, "tasks": ["4.1", "1.2", "3.2"] },
    { "id": 3, "tasks": ["4.2", "2.2"] },
    { "id": 4, "tasks": ["2.3"] },
    { "id": 5, "tasks": ["2.4", "2.7"] },
    { "id": 6, "tasks": ["2.5"] },
    { "id": 7, "tasks": ["2.6"] },
    { "id": 8, "tasks": ["4.3"] },
    { "id": 9, "tasks": ["4.4"] },
    { "id": 10, "tasks": ["5"] },
    { "id": 11, "tasks": ["6.1", "7.1", "8.1"] },
    { "id": 12, "tasks": ["6.2"] },
    { "id": 13, "tasks": ["9"] },
    { "id": 14, "tasks": ["10.1"] },
    { "id": 15, "tasks": ["10.2", "11.1"] },
    { "id": 16, "tasks": ["11.2", "12.1"] },
    { "id": 17, "tasks": ["11.3", "13.1"] },
    { "id": 18, "tasks": ["11.4", "14.1"] },
    { "id": 19, "tasks": ["12.2", "13.3", "14.2"] },
    { "id": 20, "tasks": ["13.2"] },
    { "id": 21, "tasks": ["15"] }
  ]
}
```
