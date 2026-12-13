# Requirements Document

## Introduction

This feature redesigns ground movement in `shared/sim`. It supersedes Requirements 3 to 6 and 13 of the spec `physics-leg-locomotion` and the Walk-related parts of Requirement 7, 10 and 12 of that spec. Requirements 1, 2, 8, 9 and 11 of that spec still hold unless this document changes them.

Today, walking is a sequence of discrete foot steps that add a velocity impulse, a ramped acceleration and Plant_Friction. A separate Suspension holds the body at Ride_Height. Under this feature, the legs are springs, and they are the only source of ground-based movement and of the force that holds the body up:

- Each Leg is a spring from a hip point on the body to a Foot on the ground. The Leg forces replace the Suspension.
- At standing, each Leg reaches the ground 15 degrees off vertical.
- To walk, the front Leg shortens and its Foot sucks onto the ground. This pulls the body forward and tilts it. The rear Leg extends and pushes the body forward. The front Leg then lengthens in time to reduce the forward lean.
- A weak attack that moves or tilts the body disturbs the Legs. If a Leg overextends, its Foot lets go and the gait resets. This is the reason for the leg-driven design. Changes to combat are out of scope.

All of this stays deterministic, uses Q16.16 fixed-point math, and is part of `SimState`, `serialize`, `deserialize` and `checksum`.

## Glossary

Terms of `physics-leg-locomotion` that are not redefined here keep their meaning (Character, Foot, Support_Surface, Move_Input, Foot_Contact, Supporting_Mode, Hit_Resolver, Renderer, Locomotion_Params).

- **Leg**: A spring between a Hip and a Foot. A Character has two Legs, A and B.
- **Hip**: The attachment point of a Leg on the body, `hipDepth` below the body center. Each Hip slides along the bottom of the body toward its own Foot: its body-frame x is the Foot's offset from the body center, limited to `±hipSpan`. A Foot ahead of the body pulls from the front of the body and a Foot behind pushes from the back, whichever Leg it is.
- **Leg_Length**: The distance from the Hip to the Foot.
- **Stand_Length**: The Leg_Length at which a Leg stands, `(rideHeight + body half-height - hipDepth) / cos(standAngle)`.
- **Stand_Angle**: The angle between a standing Leg and vertical. It is 15 degrees.
- **Target_Length**: The Leg_Length the Leg's spring is commanded toward. It is derived each frame from the Gait_Phase and the Gait_Frame.
- **Leg_Force**: The force a Leg exerts on the body along the Leg, positive when it pushes the Hip away from the Foot. It equals `springStiffness * (Target_Length - Leg_Length) - springDamping * Leg_Length_Rate`, computed from the velocity at the start of the frame. Each Planted Leg also adds a vertical-only bobbing damper (`bobDamping`).
- **Suction**: A state of a Planted Foot in which the Foot is held to the ground and its Leg may pull the Hip toward the Foot, down to `-suctionForce`. Without Suction, a Leg_Force is limited to the range 0 to `maxSupportForce`. The Front_Leg has Suction during a Draw. Both Feet also grip with Suction while standing, so the Legs can hold the body over them.
- **Front_Leg**: The Leg whose Foot is further in the Step_Direction. The Legs alternate and cross: after each Draw the Rear Foot swings past the other and becomes the Front_Leg.
- **Rear_Leg**: The other Leg.
- **Reach**: How far a Foot is ahead of its own Hip in the Step_Direction (negative when behind).
- **Standing_Balance**: While no step is under way, the Leg on the side the body drifts toward lengthens and the other shortens, by `balanceGain` times the body's offset from the midpoint of its Feet (plus `balanceDamping` frames of velocity), capped at `balanceMax`.
- **Catch_Step**: A step taken with no input lands `catchLead` frames of body velocity ahead of the standing spot (capped at `stepReach`), so the Leg brakes a moving body.
- **Gait_Phase**: One of `Stand`, `Draw`, `Release` or `Reposition`.
- **Gait_Frame**: The number of frames spent in the current Gait_Phase.
- **Draw**: The Gait_Phase in which the Front_Leg shortens with Suction and the Rear_Leg extends.
- **Release**: The Gait_Phase in which the Front_Leg lengthens back to Stand_Length without Suction and the Rear_Leg returns to Stand_Length.
- **Reposition**: The Gait_Phase in which one Foot swings to a new Planting position while the other Leg carries the body.
- **Lean**: The rotation of the body toward the Step_Direction. It is not commanded. It results from Leg_Force torque and gravity.
- **Overextension**: A Planted Leg whose Leg_Length exceeds `maxLegLength`.
- **Stumble**: The reaction to Overextension. The Foot of the overextended Leg is released, the gait resets to Stand and the Foot swings back to its standing position.
- **Step_Direction**: The sign of `moveX` (left or right), as before.
- **Waiting**: No direction pressed (Move_Input zero). The "waiting animation" is how the Character moves and stands while Waiting.
- **Waiting_Glide**: While Waiting and sliding, both Feet stay Planted and glide along with the body instead of stepping.

## Requirements

### Requirement 1: Standing on two spring Legs

**User Story:** As a player, I want my character to stand on two splayed legs, so that the legs visibly hold the body up.

#### Acceptance Criteria

1. THE Simulation SHALL keep two Legs per Character, each defined by its Hip offset and its Foot position.
2. WHEN a Character stands in the `Stand` Gait_Phase, THE Locomotion_System SHALL place each Foot on the Support_Surface 15 degrees off vertical from its Hip, with Hip A's Foot to the left and Hip B's Foot to the right.
3. WHILE a Character is in the `Stand` Gait_Phase and no external force acts, THE Leg_Forces SHALL hold the body with the Legs at Stand_Length, with a body Clearance of `rideHeight`.
4. WHEN a Character spawns or respawns above a Support_Surface, THE Simulation SHALL place the body at Stand_Length above the surface, mark the Character as grounded, set the Gait_Phase to `Stand` and Plant both Feet at the Stand_Angle.
5. WHEN a Character spawns or respawns with no Support_Surface beneath it, THE Simulation SHALL place it airborne with both Feet in Swing, as in `physics-leg-locomotion`.

### Requirement 2: Leg springs replace the Suspension

**User Story:** As a player, I want the legs, not a separate hover force, to hold my character up.

#### Acceptance Criteria

1. THE Locomotion_System SHALL compute a Leg_Force for each Planted Leg from the Target_Length, the current Leg_Length and the rate of change of Leg_Length.
2. THE Locomotion_System SHALL apply each Leg_Force to the body as an acceleration along the Leg, directed away from the Foot for a positive value and toward the Foot for a negative value.
3. WHILE a Leg has no Suction, THE Locomotion_System SHALL limit its Leg_Force to the range 0 to `maxSupportForce`.
4. WHILE a Leg has Suction, THE Locomotion_System SHALL limit its Leg_Force to the range `-suctionForce` to `maxSupportForce`.
5. THE Simulation SHALL NOT apply any vertical force to a Character from a source other than gravity, the Legs, jumps, collisions and attacks. In particular, `suspensionAccel` SHALL be removed.
6. WHILE a Character is grounded in a Supporting_Mode, THE Simulation SHALL apply gravity every frame so that the Legs carry the body's weight.
7. WHEN a Character in the `Stand` Gait_Phase has stood for 90 frames with no external force, THE Legs SHALL hold the body within 0.5 world units of the equilibrium Clearance.
8. WHILE exactly one Foot is Planted in a Supporting_Mode, THE Leg SHALL still hold the body above the Support_Surface (Clearance greater than zero).
9. IF no Foot is Planted, THEN THE Locomotion_System SHALL apply no Leg_Force.
10. WHEN a Supported Character jumps, THE Simulation SHALL set the vertical velocity to the jump speed and apply no Leg_Force in the frame of takeoff.

### Requirement 3: Taking a step

**User Story:** As a player, I want pressing left or right to make my character walk that way by pulling and pushing with its legs.

#### Acceptance Criteria

1. WHEN Move_Input is non-zero while the Gait_Phase is `Stand`, THE Locomotion_System SHALL make the Foot further in the Step_Direction the Front_Leg and enter `Draw` if its Reach is at least `drawReachMin` and the Rear Foot trails its Hip by no more than `rearReachMax`. Otherwise it SHALL enter `Reposition` with the Rear Foot swinging forward past the other.
2. WHILE the Gait_Phase is `Draw`, THE Locomotion_System SHALL ramp the Front_Leg's Target_Length down to `Stand_Length - drawShorten` and enable Suction on the Front_Leg's Foot.
3. WHILE the Gait_Phase is `Draw`, THE Locomotion_System SHALL ramp the Rear_Leg's Target_Length up by up to `pushExtend`, limited to `maxLegLength`. The extension SHALL scale with how far the Rear Foot is behind its Hip (none when it is level or ahead, full at the standing splay), so the Rear_Leg only pushes the body forward.
4. WHILE a Foot is Planted, THE Locomotion_System SHALL keep it at its world position, with no sliding.
5. WHEN the Gait_Phase has been `Draw` for `drawFrames` frames, or the Front_Leg's Reach falls to `drawEndReach` or less, or Move_Input becomes zero or reverses, THE Locomotion_System SHALL enter `Release`.
6. WHEN `Release` begins, THE Rear Foot SHALL let go at once and swing. While a direction is held it SHALL swing past the Planted Foot to land ahead of the body and catch it; with no input it SHALL take a Catch_Step.
7. WHILE the Gait_Phase is `Release`, THE Locomotion_System SHALL return the Front_Leg's Target_Length to Stand_Length over `releaseFrames` frames without Suction.
8. WHEN `Release` ends (its frames are done and the swing has planted), or a `Reposition` swing plants, THE Locomotion_System SHALL choose the next phase as in criterion 1 when Move_Input is non-zero, with no idle frame. The Foot that just landed ahead SHALL be the Front_Leg of the next Draw.
9. WHEN Move_Input is zero and no step is under way, THE Locomotion_System SHALL enter `Stand`. It SHALL take a Catch_Step with any Foot more than `standTolerance` from its spot: the Catch_Step spot while the body moves at 0.5 units per frame or more, else the standing spot.
10. WHILE a Foot swings, THE Locomotion_System SHALL move it toward its target over `repositionFrames` frames with no Leg_Force from that Leg. The target follows the body: `hipSpan + stepReach` ahead of the body center while a direction is held, or a Catch_Step.
11. WHILE a direction is held but the body moves against it at 0.5 units per frame or more, a swinging Foot SHALL take a Catch_Step in the direction of motion. Otherwise a Foot landing ahead in the input direction would land on the trailing side and push the body further away.
12. A Catch_Step SHALL land on the side of the body away from the Planted Foot, `hipSpan + standDx` from the body center plus the `catchLead` lead.
13. WHEN a swing completes, THE Locomotion_System SHALL Plant the Foot on the Support_Surface. IF a Planting position has no Support_Surface beneath it, THEN THE Locomotion_System SHALL shorten the position to the nearest point that has one.
14. THE Locomotion_System SHALL scale the Draw shortening and the Rear_Leg extension by `|Move_Input| / 127`.
15. WHEN Move_Input reverses, THE Locomotion_System SHALL end any Draw, with no separate Turn or Braking_Step state.
16. WHILE no step is under way, THE Locomotion_System SHALL apply Standing_Balance to the Planted Legs' Target_Lengths. The side of a Foot (for standing spots and balance) SHALL follow the order of the Feet, so crossed Legs stay crossed at rest.
### Requirement 4: Suction

**User Story:** As a player, I want the front foot to grip the ground so that the leg can pull my body forward.

#### Acceptance Criteria

1. WHILE a Foot has Suction, THE Locomotion_System SHALL keep the Foot Planted at a fixed world position.
2. WHILE a Foot has Suction, THE Locomotion_System SHALL allow the Leg to pull the Hip toward the Foot with a Leg_Force no lower than `-suctionForce`.
3. WHEN a Foot loses Suction, THE Locomotion_System SHALL limit the Leg_Force of that Leg to the range 0 to `maxSupportForce` from the same frame.
4. THE Locomotion_System SHALL enable Suction only on the Front_Leg in the `Draw` Gait_Phase and on both Planted Feet in the `Stand` Gait_Phase. Suction SHALL be a function of the stored Leg_State only.

### Requirement 5: Lean from leg forces and gravity

**User Story:** As a player, I want the body to tip into a step and recover afterwards, so that walking looks and feels like the legs are doing the work.

#### Acceptance Criteria

1. THE Locomotion_System SHALL apply each Leg_Force at its Hip, so that the force produces a torque on the body about its center.
2. THE Locomotion_System SHALL NOT set the body angle from the Gait_Phase. Lean SHALL result only from Leg_Force torque, gravity and the existing angular restoring torque.
3. WHEN an Oval at rest enters `Draw`, THE body SHALL tilt toward the Step_Direction by more than 0.05 radians within its first `Draw`.
4. WHEN a Character that has walked returns to `Stand` with no input and no external force, THE body angle SHALL return to within 0.02 radians of upright within 60 frames.
5. THE Locomotion_System SHALL apply Leg_Force torque to ellipse bodies. THE circle body SHALL keep its rolling rule, so its angular velocity is not changed by Leg_Force torque.

### Requirement 6: Walking speed comes from the Legs only

**User Story:** As a developer, I want walking to need no special movement code beyond the legs, so that the legs can be disturbed.

#### Acceptance Criteria

1. THE Simulation SHALL remove the step impulse, Walk acceleration, Walk_Ramp, Plant_Friction, Turn, Braking_Step and `maxWalkSpeed` behaviors, and their parameters and Leg_State fields.
2. THE Simulation SHALL keep horizontal velocity within `maxSpeed` of `PhysicsParams`, as before.
3. WHILE Move_Input is held in one direction for 120 frames from standing, THE Character SHALL move in that direction by a distance greater than zero and SHALL reach a horizontal speed of at least `minWalkSpeed` (default 1.5 units per frame), measured in the default configuration.
4. WHEN Move_Input becomes zero after a Walk, THE Character SHALL slide to a stop and settle in `Stand` within 100 frames, with horizontal speed below 0.05 units per frame.
5. WHILE Move_Input is zero in the `Stand` Gait_Phase, THE Legs SHALL hold the Character in place against the legs' own residual motion with horizontal drift below 0.5 world units per 60 frames.
6. WHILE Move_Input is held in one direction and the body moves that way below `slideMaxSpeed`, THE Planted Feet SHALL give no grip against the walking direction: the horizontal component of a Leg_Force that would push the body back SHALL be dropped, so the body slides forward through each step. Vertical support and forward forces SHALL still apply.
7. WHILE the body moves against Move_Input, or at `slideMaxSpeed` or faster, THE Planted Feet SHALL grip both ways, so the Legs can turn the body and the walking speed stays capped near `slideMaxSpeed`.
8. WHILE Waiting and the body moves at between `slideStopSpeed` and `glideMaxSpeed`, THE Locomotion_System SHALL perform a Waiting_Glide: both Feet stay Planted and glide with the body, easing toward their Catch_Step spots (standing spot plus `catchLead` frames of speed); no new steps are taken and Stumbles are not checked; the Legs push only up and down (no sideways force, no Suction pull, no Standing_Balance); and the body is slowed by light friction, `min(speed, slideFriction + slideDrag * speed)` per frame. A step already under way at release SHALL finish first.
9. WHEN a Waiting_Glide slows below `slideStopSpeed`, THE Feet SHALL stop gliding and grip both ways with Suction, so the spring Legs absorb the rest of the speed and rock the body back over its Feet, with no step needed.
10. WHILE Waiting after a full-speed Walk, THE body SHALL stay level within 5 units, keep both Feet Planted after the first 10 frames, and change speed by less than 0.25 units per frame between frames until it stops.

### Requirement 7: Disturbance by weak attacks

**User Story:** As a player, I want the legs to be disturbed when my body is hit lightly, so that my movement is interrupted without a full hitstun.

#### Acceptance Criteria

1. THE Leg_Force of each Planted Leg SHALL be a function of the body position, velocity, angle and angular velocity, so that any velocity or angle change from combat changes the Leg_Forces from the next frame.
2. WHEN a Planted Leg's Leg_Length exceeds `maxLegLength` or its angle from vertical exceeds `maxLegAngle`, THE Locomotion_System SHALL release that Foot into a Catch_Step (Gait_Phase `Reposition`). IF the other Foot is already swinging, THEN both Feet SHALL re-plant at their Catch_Step positions and the Gait_Phase SHALL become `Stand`.
6. WHEN a standing Character is shoved to a horizontal speed of up to 8 units per frame with no input, THE Legs SHALL bring it back to `Stand` at rest within 120 frames.
7. WHEN a walking Character is shoved against its direction, its forward progress SHALL stop, and it SHALL return to `Stand` at rest within 120 frames once the input is released. The planted Front_Leg may absorb such a shove without letting go.
3. WHEN a Stumble occurs, THE Locomotion_System SHALL discard the rest of the current `Draw` or `Release`.
4. THE Locomotion_System SHALL NOT read attack or combat state, so that no combat code needs to change for the Legs to be disturbed.
5. THE Hit_Resolver SHALL continue to exclude Legs and Feet from hit tests (Requirement 2 of `physics-leg-locomotion`).

### Requirement 8: Interaction with modes and the air

**User Story:** As a player, I want legs to behave sensibly when I jump, get hit or die.

#### Acceptance Criteria

1. WHILE a Character is airborne, THE Locomotion_System SHALL hold both Feet in Swing beneath the body at Stand_Length with no Leg_Force.
2. WHEN a Character lands, THE Locomotion_System SHALL Plant both Feet at their standing position within 3 frames and set the Gait_Phase to `Stand`.
3. WHILE a Character is in Hitstun, Knockdown, Dead or Respawning mode, THE Locomotion_System SHALL apply no Leg_Force and SHALL ignore Move_Input. A Character entering Hitstun or Knockdown SHALL have both Feet in Swing and the Gait_Phase set to `Stand`.
4. WHILE a Character is in Attack mode and grounded, THE Locomotion_System SHALL continue to process Move_Input and apply Leg_Forces.
5. WHEN a Character jumps, THE Simulation SHALL keep the horizontal velocity the Character had at takeoff.
6. WHEN the body center leaves the horizontal extent of every Support_Surface, THE Locomotion_System SHALL apply no Leg_Force.

### Requirement 9: Determinism and serialization

**User Story:** As a player, I want leg movement to stay in sync across clients.

#### Acceptance Criteria

1. THE Locomotion_System SHALL compute all values with Q16.16 fixed-point arithmetic from `shared/fixed.ts`, and SHALL derive the Stand_Angle with the `sin` and `cos` of that module. It SHALL NOT call `Math.sin`, `Math.cos` or `Math.sqrt` in the Simulation.
2. THE Leg_State SHALL store, for each Leg, the Foot x and y position and phase (Planted or Swing). It SHALL store once per Character the Gait_Phase, the Gait_Frame, the Front_Leg, the Step_Direction, the `Reposition` target x, and the frames left in the swing.
3. THE Target_Length, Suction state and Leg_Force SHALL be derived from the stored Leg_State, the body state, the Stage and the Locomotion_Params, with no additional stored field.
4. THE Leg_State block in `serialize`, `deserialize` and `checksum` SHALL be at most 24 bytes per Character. This replaces the layout in `state.ts`.
5. FOR ALL valid `SimState` values, `deserialize(serialize(state))` SHALL produce an equal `SimState` (round-trip property).
6. IF `deserialize` receives a Leg_State outside its valid ranges (unknown Gait_Phase, Gait_Frame above its limit, swing frames above the limit, inconsistent Foot phase), THEN IT SHALL throw a `RangeError` that names the field.
7. WHEN rollback restores a saved state and re-simulates the same inputs, THE Simulation SHALL produce a state equal to straight simulation, including Leg_State.
8. THE Input message format SHALL stay unchanged. The old serialized layout is not readable by the new code, and this is accepted.

### Requirement 10: Parameters

**User Story:** As a designer, I want to tune the walk.

#### Acceptance Criteria

1. THE `LocomotionParams` SHALL contain `standAngle` (default 15 degrees), `hipSpan`, `hipDepth`, `rideHeight`, `legSlack`, `springStiffness`, `springDamping`, `bobDamping`, `maxSupportForce`, `suctionForce`, `drawShorten`, `pushExtend`, `drawFrames`, `releaseFrames`, `repositionFrames`, `drawReachMin`, `drawEndReach`, `stepReach`, `rearReachMax`, `standTolerance`, `maxLegLength`, `maxLegAngle`, `legTorqueScale`, `balanceGain`, `balanceDamping`, `balanceMax`, `catchLead`, `slideMaxSpeed`, `slideDrag`, `slideFriction`, `slideStopSpeed`, `glideMaxSpeed`, `glideGripSpeed`, `glideEase` and `minWalkSpeed`, with default values.
2. THE Simulation SHALL remove `stepFrames`, `stepLength`, `plantFriction`, `stepImpulse`, `walkAccel`, `walkRampBoost`, `walkRampFrames`, `turnFrames`, `maxWalkSpeed` and `legSlack` where they are no longer used. `legSlack` SHALL remain as part of Foot_Contact.
3. THE `validateLocomotionParams` function SHALL return one descriptive message per invalid value and SHALL reject: a `standAngle` outside 0 to 45 degrees, a Hip outside the body, `drawShorten >= Stand_Length`, `maxLegLength <= Stand_Length + pushExtend`, frame counts outside 1 to 31, `suctionForce < 0`, and `springStiffness * Stand_Length * cos(standAngle) <= gravity`.

### Requirement 11: Rendering

**User Story:** As a player, I want to see the legs bend, pull and push.

#### Acceptance Criteria

1. THE Renderer SHALL draw each Leg from its Hip on the body, using the body angle, to its Foot, from Leg_State.
2. THE Renderer SHALL draw a Foot with Suction in a visual state different from a Planted Foot without Suction and from a Swinging Foot.
3. THE Renderer SHALL NOT change the hit area or collision area of the Character.
4. THE Renderer SHALL cull Legs with the body, as before.

### Requirement 12: Performance

**User Story:** As a player, I want matches to stay smooth.

#### Acceptance Criteria

1. THE Locomotion_System, including the Leg_Force calculation, SHALL add no more than 2 ms per frame to a 50-Character `step` call on the reference development machine, measured by the benchmark in `shared/sim/locomotion.perf.test.ts`.
2. THE Locomotion_System SHALL perform no per-frame heap allocation of new Leg objects beyond those created when cloning Characters.
3. THE serialized size per Character SHALL not grow by more than 0 bytes relative to the current layout (Requirement 9.4).
