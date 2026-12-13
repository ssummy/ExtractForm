> **Superseded in part.** Requirements 3-6 and 13, and the Walk parts of 7, 10 and 12, are replaced by `.kiro/specs/spring-leg-walking`. The other requirements still apply unless that spec changes them.

# Requirements Document

## Introduction

This feature replaces the current ground movement of Characters in the Ball Platform Fighter (spec `ball-platform-fighter`, code in `shared/sim`) with leg-driven locomotion. Each Character gains two Legs, each ending in a Foot. Legs and Feet are part of the deterministic Simulation, are not hittable by opponent attacks, and produce the Character's ground movement through simulated forces. Currently `applyMotion` in `shared/sim/physics.ts` adds horizontal acceleration directly to velocity and applies a single friction factor when no direction is held. Under this feature, ground movement comes from Planted Feet exerting friction against the ground.

Behavior summary:

- Pushing a direction makes a Foot take a quick Step in that direction and Plant with high friction.
- A Planted Foot resists force opposite to the walking direction and lets the Character slide along the walking direction.
- Holding the direction chains Steps into a continuous Walk, with speed increasing at the start.
- Pushing the opposite direction while moving turns the Feet, and the first Step resists the previous momentum.

Because the Simulation is deterministic and used for rollback netcode, all Leg state must be part of `SimState`, must use Q16.16 fixed-point math, must be covered by `serialize`, `deserialize` and `checksum`, and must be reproducible from inputs alone.

## Glossary

- **Simulation**: The pure deterministic `step` function and its helpers in `shared/sim`, run identically by clients and the Match_Server.
- **Character**: A player-controlled ball or ellipse body in the Simulation.
- **Leg**: A limb attached to a Character, containing a Foot. Each Character has two Legs, named Leg A and Leg B.
- **Foot**: The end point of a Leg that contacts the ground.
- **Locomotion_System**: The part of the Simulation that updates Legs and applies Foot forces to a Character.
- **Step**: A quick movement of a Foot from its current position to a target position ahead of the Character in the Step_Direction, ending in a Plant.
- **Step_Direction**: The horizontal direction (left or right) a Step is taken in, derived from the sign of `moveX`.
- **Plant**: The state of a Foot in contact with a supporting surface and exerting Plant_Friction.
- **Plant_Friction**: The friction coefficient of a Planted Foot, higher than the Character body's own ground friction.
- **Swing**: The state of a Foot moving through the Step and not exerting ground force.
- **Walk**: Continuous locomotion produced by chaining Steps, alternating Legs, while a direction is held.
- **Walk_Ramp**: The sequence of frames after a Walk starts during which the target speed rises from the Step speed to the full Walk speed.
- **Facing**: The horizontal direction the Feet are oriented, either left or right.
- **Turn**: A change of Facing caused by pushing the direction opposite to the current Facing while moving.
- **Braking_Step**: The first Step after a Turn, taken while the Character still has momentum against the new Step_Direction.
- **Support_Surface**: The ground, a one-way platform, or any static stage geometry that can hold a Foot.
- **Move_Input**: The `moveX` field of an `InputFrame`, an integer from -127 to 127.
- **Locomotion_Params**: The tunable fixed-point and integer parameters of the Locomotion_System (step duration, step length, Plant_Friction, Walk acceleration, Walk_Ramp length, Turn duration, maximum Walk speed, Ride_Height, Leg_Slack, Spring_Stiffness, Spring_Damping, Max_Support_Force).
- **Suspension**: The part of the Locomotion_System that lets Planted Feet hold the Character body above the Support_Surface with a damped spring.
- **Supporting_Mode**: A Character mode in which Legs may carry the body. The Supporting_Modes are Idle and Attack.
- **Ride_Height**: The target vertical distance between the lowest point of the Character body and the Support_Surface while the Character is supported. It equals the leg length.
- **Leg_Slack**: The extra vertical distance beyond Ride_Height within which a Foot still counts as touching the Support_Surface.
- **Foot_Contact**: The condition in which the distance from the lowest point of the body to a Support_Surface under the body center is at most Ride_Height plus Leg_Slack, and the surface is not above the lowest point of the body.
- **Supported**: The state of a Character in a Supporting_Mode with Foot_Contact and at least one Planted Foot.
- **Support_Force**: The upward acceleration, in world units per frame squared, that Planted Feet apply to the body along the vertical axis.
- **Spring_Stiffness**: The per-Foot upward Support_Force per world unit that the body is pushed below Ride_Height.
- **Spring_Damping**: The per-Foot upward Support_Force per unit of downward body velocity.
- **Max_Support_Force**: The upper limit of the Support_Force of a single Planted Foot.
- **Clearance**: The vertical distance between the lowest point of the Character body and the Support_Surface under the body center.
- **Dip**: The amount by which Clearance is below Ride_Height.
- **Leg_State**: The per-Character data describing each Leg, including Foot position, Foot phase (Swing or Plant), Facing, Step timer, and Walk_Ramp progress.
- **Renderer**: The client module `client/render.ts` that draws Characters.
- **Hit_Resolver**: The part of the Simulation in `shared/sim/combat.ts` that decides whether an attack hits a Character.

## Requirements

### Requirement 1: Legs and Feet on every Character

**User Story:** As a player, I want my character to have legs and feet, so that movement looks and behaves like walking.

#### Acceptance Criteria

1. THE Simulation SHALL maintain two Legs, each with one Foot, for every Character in `SimState`.
2. WHEN a Character spawns or respawns, THE Locomotion_System SHALL initialize both Feet to the Planted phase beneath the Character, with Facing set to the direction toward the stage center.
3. WHILE a Character is airborne, THE Locomotion_System SHALL hold both Feet in a Swing phase beneath the Character without applying ground force.
4. WHEN a Character lands on a Support_Surface, THE Locomotion_System SHALL Plant both Feet within 3 frames.
5. WHILE a Character is in Dead or Respawning mode, THE Locomotion_System SHALL leave Leg_State unchanged.

### Requirement 2: Legs are not hittable

**User Story:** As a player, I want legs to be unaffected by attacks, so that combat stays based on the character body.

#### Acceptance Criteria

1. THE Hit_Resolver SHALL exclude Legs and Feet from hitbox overlap tests against attacks.
2. THE Simulation SHALL exclude Legs and Feet from body-to-body collision between Characters.
3. WHEN an attack overlaps only the area occupied by a Leg or Foot, THE Hit_Resolver SHALL register no hit.
4. THE Simulation SHALL produce identical combat outcomes (damage, hitstun, knockback, balance) for a given attack against a Character regardless of Leg_State. This criterion applies to the combat phase for a fixed body state (position, velocity, shape, angle and mode). Under Requirement 13 the Leg_State determines the Support_Force in the physics phase, so Leg_State can change the later body trajectory but cannot change how the Hit_Resolver resolves a hit.

### Requirement 3: Taking a Step

**User Story:** As a player, I want a tap on a direction to quickly step that way, so that I can make small precise movements.

#### Acceptance Criteria

1. WHEN Move_Input becomes non-zero while a Character is grounded and able to act, THE Locomotion_System SHALL begin a Step with the Foot opposite the leading Foot, in the Step_Direction.
2. WHEN a Step begins, THE Locomotion_System SHALL move the stepping Foot to its target position, `stepLength` ahead of the Character, within `stepFrames` frames.
3. WHILE a Foot is in Swing, THE Locomotion_System SHALL exert no horizontal ground force from that Foot.
4. WHEN a Step completes, THE Locomotion_System SHALL Plant the stepping Foot on the Support_Surface at the Foot position.
5. WHEN a Step begins, THE Locomotion_System SHALL apply a forward impulse to the Character along the Step_Direction scaled by the magnitude of Move_Input.
6. IF a Step target position has no Support_Surface beneath it, THEN THE Locomotion_System SHALL shorten the Step to the nearest position that has a Support_Surface.
7. IF a Character leaves the ground during a Step, THEN THE Locomotion_System SHALL cancel the Step and return both Feet to the Swing phase beneath the Character.

### Requirement 4: Planted Foot friction

**User Story:** As a player, I want planted feet to grip the ground in the opposite direction while letting me slide forward, so that stepping feels like pushing off a surface.

#### Acceptance Criteria

1. WHILE a Foot is Planted, THE Locomotion_System SHALL apply Plant_Friction between that Foot and the Support_Surface.
2. WHILE a Foot is Planted, THE Locomotion_System SHALL apply a horizontal force on the Character opposing the Character's velocity component directed opposite to the Foot's Facing, with a magnitude up to the Plant_Friction limit.
3. WHILE a Foot is Planted, THE Locomotion_System SHALL permit the Character to move along the Facing direction without applying the Plant_Friction force to that motion.
4. WHEN an external force acts on a Planted Character opposite to its Facing, THE Locomotion_System SHALL reduce the resulting velocity change by the Plant_Friction force, up to the Plant_Friction limit.
5. THE Locomotion_System SHALL use a Plant_Friction coefficient higher than the Character body ground friction coefficient.
6. THE Locomotion_System SHALL keep the horizontal velocity of every Character within the `maxSpeed` limit defined in `PhysicsParams`.

### Requirement 5: Continuous Walk and acceleration

**User Story:** As a player, I want holding a direction to walk smoothly and speed up, so that I can cover distance quickly after a precise start.

#### Acceptance Criteria

1. WHILE Move_Input stays non-zero in one direction and the Character is grounded, THE Locomotion_System SHALL start each following Step with the alternate Leg when the previous Step completes, with no idle frame between Steps.
2. WHILE a Walk is in progress, THE Locomotion_System SHALL apply forward acceleration along the Step_Direction scaled by the magnitude of Move_Input.
3. WHEN a Walk starts, THE Locomotion_System SHALL raise the target speed from the Step speed to the full Walk speed over `walkRampFrames` frames.
4. WHILE the Walk_Ramp is in progress, THE Locomotion_System SHALL produce an acceleration that is greater than or equal to the acceleration in the final Walk phase.
5. THE Locomotion_System SHALL limit forward speed from Walk acceleration to `maxWalkSpeed`.
6. WHEN Move_Input becomes zero during a Walk, THE Locomotion_System SHALL complete the current Step, Plant both Feet, and let Plant_Friction slow the Character.
7. WHILE a Walk is in progress, THE Locomotion_System SHALL keep a Foot Planted for at least 1 frame between consecutive Steps.

### Requirement 6: Reversing direction

**User Story:** As a player, I want reversing direction while moving to turn my feet and brake my momentum, so that stopping and turning feel weighty.

#### Acceptance Criteria

1. WHEN Move_Input points opposite to the current Facing while the Character is grounded and moving, THE Locomotion_System SHALL begin a Turn that changes Facing to the new Step_Direction within `turnFrames` frames.
2. WHEN a Turn completes, THE Locomotion_System SHALL begin a Braking_Step in the new Step_Direction.
3. WHILE a Braking_Step is Planted, THE Locomotion_System SHALL apply Plant_Friction against the velocity carried over from the previous Walk, reducing the momentum against the new Step_Direction.
4. WHEN the Character velocity against the new Step_Direction reaches zero during a Braking_Step, THE Locomotion_System SHALL continue into a Walk in the new Step_Direction.
5. IF Move_Input reverses again during a Turn, THEN THE Locomotion_System SHALL restart the Turn toward the latest Step_Direction without exceeding `turnFrames` frames from the latest reversal.
6. WHEN a Turn begins, THE Locomotion_System SHALL reset the Walk_Ramp.

### Requirement 7: Interaction with combat and other states

**User Story:** As a player, I want locomotion to respect hitstun, attacks and knockdown, so that leg movement does not undo the game's combat rules.

#### Acceptance Criteria

1. WHILE a Character is in Hitstun, Knockdown or Dead mode, THE Locomotion_System SHALL ignore Move_Input for Step and Walk.
2. WHILE a Character is in Hitstun, THE Locomotion_System SHALL keep Plant_Friction from reducing knockback velocity.
3. WHEN a Character enters Hitstun or Knockdown, THE Locomotion_System SHALL cancel any Step in progress and return both Feet to the Swing phase beneath the Character.
4. WHILE a Character is in Attack mode and grounded, THE Locomotion_System SHALL continue to process Move_Input for Step and Walk.
5. WHILE a Character is shielding, THE Locomotion_System SHALL continue to apply Plant_Friction to planted Feet.
6. WHEN a Character jumps, THE Locomotion_System SHALL keep the horizontal velocity the Character had at takeoff.

### Requirement 8: Determinism and rollback compatibility

**User Story:** As a player, I want leg movement to stay in sync across clients, so that rollback netcode keeps working.

#### Acceptance Criteria

1. THE Locomotion_System SHALL compute all Leg and Foot values with Q16.16 fixed-point arithmetic from `shared/fixed.ts`.
2. THE Locomotion_System SHALL produce identical `SimState` for identical initial states and input sequences, regardless of the platform.
3. THE Simulation SHALL include Leg_State in the output of `serialize`, in the input of `deserialize`, and in the data covered by `checksum`.
4. FOR ALL valid `SimState` values, `deserialize(serialize(state))` SHALL produce a `SimState` equal to the original, including Leg_State (round-trip property).
5. WHEN rollback restores a saved state and re-simulates the same inputs, THE Simulation SHALL produce a `SimState` equal to straight simulation of the same inputs, including Leg_State.
6. THE Locomotion_System SHALL derive all Leg_State changes from the previous `SimState`, the `InputFrame` values, the Stage and the Locomotion_Params only.
7. IF `deserialize` receives a buffer whose Leg_State values are outside their valid ranges, THEN THE Simulation SHALL throw a `RangeError`.

### Requirement 9: Network message and format compatibility

**User Story:** As a developer, I want the wire format and saved state to account for legs, so that old and new data are not confused.

#### Acceptance Criteria

1. THE Codec SHALL encode and decode Snapshot and Correction messages carrying Leg_State.
2. FOR ALL valid Snapshot and Correction messages, parsing then printing then parsing SHALL produce an equivalent message (round-trip property).
3. IF a Snapshot or Correction message carries a Leg_State value outside its valid range, THEN THE Codec SHALL return a descriptive parse error.
4. THE Input message format SHALL remain unchanged, with Legs driven only by existing `moveX`, `moveY` and `buttons` fields.
5. THE Locomotion_System SHALL require no additional player input beyond the existing Input_Manager mappings.

### Requirement 10: Configurable parameters

**User Story:** As a designer, I want to tune leg behavior, so that I can balance how movement feels.

#### Acceptance Criteria

1. THE Simulation SHALL expose Locomotion_Params as configuration with default values.
2. THE Simulation SHALL validate Locomotion_Params and return a descriptive error for each invalid value.
3. THE Simulation SHALL accept `stepFrames` from 2 to 12 frames, `turnFrames` from 1 to 12 frames, and `walkRampFrames` from 1 to 60 frames.
4. THE Simulation SHALL require `plantFriction` to be greater than the ground friction coefficient in `SimConfig`.
5. THE Simulation SHALL require `maxWalkSpeed` to be less than or equal to `maxSpeed` in `PhysicsParams`.

### Requirement 11: Rendering of legs

**User Story:** As a player, I want to see legs and feet moving under my character, so that I can read steps, turns and planted feet.

#### Acceptance Criteria

1. THE Renderer SHALL draw both Legs and Feet of every visible Character from Leg_State.
2. THE Renderer SHALL draw a Leg and its Foot attached to the Character body at the Foot position stored in Leg_State.
3. WHERE a Foot is in the Planted phase, THE Renderer SHALL draw the Foot in a visual state distinct from a Foot in Swing.
4. THE Renderer SHALL draw Legs and Feet without changing the hit area or collision area of the Character.
5. WHILE a Character is in Knockdown, THE Renderer SHALL draw the Legs from the Leg_State of that Character without applying Leg tint or Plant indicators.
6. THE Renderer SHALL exclude Legs of Characters outside the camera view from drawing, using the same culling rule as the Character body.

### Requirement 12: Performance and scale

**User Story:** As a player, I want leg physics to keep the game at full speed with many players, so that matches stay smooth.

#### Acceptance Criteria

1. THE Locomotion_System SHALL add no more than 2 ms per frame to a 50-Character `step` call on the reference development machine, measured by a benchmark test.
2. THE Locomotion_System SHALL perform no per-frame heap allocation of new Leg objects beyond those created when cloning Characters.
3. THE Locomotion_System SHALL add no more than 24 bytes per Character to the serialized `SimState`.

### Requirement 13: Spring suspension of the body on the Legs

**User Story:** As a player, I want my character's legs to hold the body up above the ground while it stands and steps, so that the character looks like it walks on its legs and the body bobs slightly as weight shifts between Feet.

#### Acceptance Criteria

1. WHILE a Character is Supported, THE Suspension SHALL apply an upward Support_Force for each Planted Foot equal to Spring_Stiffness times the Dip plus Spring_Damping times the downward body velocity, limited to the range 0 to Max_Support_Force.
2. WHILE a Character is Supported, THE Simulation SHALL apply gravity to the Character each frame so that the Support_Force balances the weight of the body.
3. WHILE a Character is Supported and no external force acts, THE Suspension SHALL keep Clearance greater than zero during standing, Step, Walk, Turn and Braking_Step.
4. WHEN a Supported Character has stood still with no external force for 90 frames, THE Suspension SHALL hold Clearance within 0.5 world units of Ride_Height minus gravity divided by the product of Spring_Stiffness and the number of Planted Feet.
5. WHILE exactly one Foot is Planted and the Character is Supported, THE Suspension SHALL hold the body up with that Foot and keep the Dip at or below one quarter of Ride_Height.
6. WHILE two Feet are Planted and the Character is Supported, THE Suspension SHALL apply the sum of the Support_Force of both Feet.
7. WHEN a Foot_Contact begins for a Character in a Supporting_Mode with a downward or zero vertical velocity, THE Simulation SHALL mark the Character as grounded without moving the body to the Support_Surface.
8. WHILE a Supported Character keeps Foot_Contact, THE Simulation SHALL keep the Character grounded, so that jump, Step and Walk remain available while the body hovers.
9. WHILE a Character has no Foot_Contact, THE Simulation SHALL apply gravity and static geometry collision to the Character as before this requirement.
10. WHEN a Supported Character jumps, THE Simulation SHALL set the vertical velocity to the jump speed and apply no Support_Force to that Character in the frame of takeoff.
11. IF no Foot is Planted, THEN THE Suspension SHALL apply a Support_Force of zero.
12. WHILE a Character is in Hitstun, Knockdown, Dead or Respawning mode, THE Suspension SHALL apply a Support_Force of zero.
13. WHILE a Character is not Supported, THE Simulation SHALL collide the body with static geometry at the lowest point of the body, so that a Character in Knockdown lies on the Support_Surface.
14. WHEN the body center of a Character leaves the horizontal extent of every Support_Surface, THE Suspension SHALL apply a Support_Force of zero.
15. WHEN a Character spawns or respawns above a Support_Surface, THE Simulation SHALL place the body with Clearance equal to Ride_Height, mark the Character as grounded and Plant both Feet.
16. THE Locomotion_Params SHALL include Ride_Height, Leg_Slack, Spring_Stiffness, Spring_Damping and Max_Support_Force with default values.
17. THE Simulation SHALL validate Ride_Height greater than zero, Leg_Slack from zero up to but not including Ride_Height, Spring_Stiffness greater than zero, Spring_Damping from zero to half of one, and Max_Support_Force greater than gravity.
18. THE Simulation SHALL require the product of Spring_Stiffness and Ride_Height to be greater than gravity, so that a single Planted Foot can hold the body at Ride_Height.
19. THE Hit_Resolver SHALL test attacks against the body hurtbox at the body position, which moves with the body while the body hovers.
20. THE Hit_Resolver SHALL continue to exclude Legs and Feet from attack overlap tests, as in Requirement 2.
21. THE Simulation SHALL represent the Suspension with no additional serialized Leg_State field, deriving the spring compression from the body position, the body velocity, the Stage and the Leg_State already serialized, so that Requirement 12.3 holds at 24 bytes per Character.
22. THE Suspension SHALL compute the Support_Force with Q16.16 fixed-point arithmetic from `shared/fixed.ts` as a function of the previous `SimState`, the `InputFrame` values, the Stage and the Locomotion_Params only.
23. WHERE a Character is Supported, THE Renderer SHALL draw each Leg from the body to its Foot at the Foot position stored in Leg_State, so that the Legs span the gap between the body and the Support_Surface.
24. THE Suspension SHALL add no more than 0.5 ms per frame to a 50-Character `step` call on the reference development machine, measured by the benchmark test of Requirement 12.1.
