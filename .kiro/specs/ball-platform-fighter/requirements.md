# Requirements Document

## Introduction

Ball Platform Fighter is a 2D platform fighting game that runs in a web browser. Up to 50 players take part in the same match at once. Each character has a round or oval ball-shaped body. Players score combos by juggling opponents in the air and by bouncing them off the ground and walls. A character can be knocked over when a hit pushes its body off balance. Players can use keyboard or gamepad input. Interactions between nearby players use rollback netcode for responsive and consistent play. Interactions between distant players use a cheaper synchronization method to save computing and network resources.

## Glossary

- **Game_Client**: The browser application that renders the game, reads input, and simulates the match locally.
- **Match_Server**: The server-side service that hosts a match, admits players, relays network messages, and arbitrates authoritative state.
- **Match**: A single game session containing between 2 and 50 Players on one Stage.
- **Player**: A human participant in a Match.
- **Character**: The ball-shaped body controlled by a Player.
- **Stage**: The 2D arena containing the ground, walls, and platforms in which a Match takes place.
- **Input_Manager**: The Game_Client component that reads keyboard and Gamepad input and maps the input to game actions.
- **Gamepad**: A game controller accessed through the browser Gamepad API.
- **Physics_Engine**: The deterministic component that simulates movement, collisions, and bounces for Characters and the Stage.
- **Combat_System**: The component that resolves attacks, hits, hitstun, combos, and knockdowns.
- **Combo**: A sequence of hits on one Character in which the Character remains in hitstun between consecutive hits.
- **Juggle**: The state of a Character being airborne after a hit and receiving further hits before touching a Stage surface in a non-bouncing state.
- **Bounce**: A rebound of a Character off the ground or a wall after being hit, which preserves a defined fraction of the Character's speed.
- **Balance**: A per-Character value from 0 to 100 representing how upright the Character body is. A value of 0 means the Character is off balance.
- **Knockdown**: The state in which a Character has been knocked over because Balance reached 0.
- **Hitstun**: The period in which a Character cannot act after being hit.
- **Rollback_Netcode**: A synchronization method in which the Game_Client predicts remote input, then restores a prior saved state and re-simulates when actual remote input differs from the prediction.
- **Interaction_Zone**: The circular region around a Character, with a configurable radius, inside which other Characters are synchronized using Rollback_Netcode.
- **Near_Player**: A Player whose Character is inside the Interaction_Zone of the local Player's Character.
- **Far_Player**: A Player whose Character is outside the Interaction_Zone of the local Player's Character.
- **Snapshot_Sync**: A lower-cost synchronization method in which the Game_Client receives periodic state snapshots of Far_Players and interpolates between the snapshots.
- **Message_Printer**: The component that formats typed message objects into the binary network format.
- **Frame**: One fixed simulation step of the Physics_Engine, running at 60 Frames per second.

## Requirements

### Requirement 1: Browser Platform

**User Story:** As a Player, I want to play in a web browser, so that I can join a Match without installing software.

#### Acceptance Criteria

1. THE Game_Client SHALL run in the current stable releases of Chrome, Firefox, and Edge on desktop operating systems.
2. WHEN a Player opens the Game_Client URL, THE Game_Client SHALL load and display the main menu without requiring a plug-in or native installation.
3. THE Game_Client SHALL render the Match at a target rate of 60 frames per second on a reference desktop machine with a 4-core CPU and integrated graphics.
4. IF the browser does not support the features required by the Game_Client, THEN THE Game_Client SHALL display a message listing the missing features.

### Requirement 2: Gamepad and Keyboard Input

**User Story:** As a Player, I want to use a controller or keyboard, so that I can play with the input device I prefer.

#### Acceptance Criteria

1. WHEN a Gamepad is connected to the browser and the Player presses a button on the Gamepad, THE Input_Manager SHALL detect the Gamepad through the Gamepad API.
2. WHILE a Gamepad is detected, THE Input_Manager SHALL read the Gamepad state once per Frame.
3. THE Input_Manager SHALL map Gamepad buttons and sticks to the game actions move, jump, attack, special, and shield.
4. THE Input_Manager SHALL map keyboard keys to the same game actions as the Gamepad.
5. WHEN a Player changes a mapping in the settings menu, THE Input_Manager SHALL apply the new mapping to subsequent input and persist the mapping in browser local storage.
6. IF a Gamepad is disconnected during a Match, THEN THE Input_Manager SHALL switch to the keyboard mapping and display a notification to the Player.
7. WHERE a Gamepad stick is used for movement, THE Input_Manager SHALL ignore stick deflections smaller than a dead-zone value configurable from 0% to 30% of full deflection.
8. FOR ALL valid input mapping configurations, saving the configuration to local storage and then loading the configuration SHALL produce an equivalent configuration (round-trip property).

### Requirement 3: Match Capacity and Lifecycle

**User Story:** As a Player, I want to join large matches, so that I can play with many other people at the same time.

#### Acceptance Criteria

1. THE Match_Server SHALL host a Match with up to 50 concurrently connected Players.
2. WHEN a Player requests to join a Match that has fewer than 50 Players, THE Match_Server SHALL admit the Player and spawn a Character on the Stage.
3. IF a Player requests to join a Match that already has 50 Players, THEN THE Match_Server SHALL reject the request and return a message stating that the Match is full.
4. WHEN a Player disconnects, THE Match_Server SHALL remove the Character of the Player from the Match and notify the remaining Game_Clients within 1 second.
5. WHEN a Player's Character is eliminated, THE Match_Server SHALL respawn the Character at a spawn point on the Stage after a respawn delay configurable from 1 to 10 seconds.
6. THE Match_Server SHALL keep Characters spawned at the same time at least one Character diameter apart.

### Requirement 4: Ball-Shaped Characters

**User Story:** As a Player, I want my character to be a round or oval ball, so that the game has a distinctive physical feel.

#### Acceptance Criteria

1. THE Physics_Engine SHALL represent each Character body as a circle or an ellipse collision shape.
2. THE Physics_Engine SHALL apply gravity, rolling, and friction to each Character body every Frame.
3. WHEN a Player provides a move input while the Character touches the ground, THE Physics_Engine SHALL accelerate the Character in the input direction.
4. WHEN a Player provides a jump input while the Character touches the ground or has an air jump remaining, THE Physics_Engine SHALL apply an upward velocity to the Character.
5. WHEN two Character bodies overlap, THE Physics_Engine SHALL resolve the collision by separating the bodies and exchanging momentum.
6. WHERE a Character uses an elliptical body, THE Physics_Engine SHALL apply a torque that rotates the body toward its stable resting orientation.

### Requirement 5: Combat and Combos

**User Story:** As a Player, I want to build combos by juggling and bouncing opponents, so that skilled play is rewarded.

#### Acceptance Criteria

1. WHEN a Player presses the attack input, THE Combat_System SHALL start an attack with defined startup, active, and recovery Frames.
2. WHEN an active attack hitbox overlaps an opposing Character body, THE Combat_System SHALL apply damage, Hitstun, and a knockback velocity to the opposing Character.
3. WHILE a Character is in Hitstun, THE Combat_System SHALL prevent the Character from starting attacks and jumps.
4. WHEN a hit launches a Character into the air, THE Combat_System SHALL place the Character in a Juggle state.
5. WHILE a Character is in a Juggle state, THE Combat_System SHALL allow additional hits to extend the Combo.
6. WHEN a Character in Hitstun contacts the ground or a wall, THE Physics_Engine SHALL apply a Bounce that reflects the velocity component normal to the surface and scales the reflected component by a configurable bounce coefficient between 0.3 and 0.9.
7. WHEN a Character bounces off the ground or a wall during a Combo, THE Combat_System SHALL keep the Character in Hitstun and allow the Combo to continue.
8. WHILE a Combo is in progress, THE Combat_System SHALL reduce the Hitstun duration applied by each successive hit according to a configurable scaling factor.
9. WHEN a Combo reaches a configurable maximum number of hits, THE Combat_System SHALL end the Combo and grant the target Character a defined period of invulnerability.
10. WHEN a Combo ends, THE Game_Client SHALL display the hit count and total damage of the Combo.
11. WHEN a Character holds the shield input, THE Combat_System SHALL reduce incoming damage and knockback by a configurable shield factor.

### Requirement 6: Balance and Knockdown

**User Story:** As a Player, I want to knock opponents over by hitting their bodies off balance, so that I have a way to create openings.

#### Acceptance Criteria

1. THE Combat_System SHALL maintain a Balance value from 0 to 100 for each Character, starting at 100 at spawn.
2. WHEN a hit lands on a Character, THE Combat_System SHALL reduce the Balance of the Character by an amount determined by the hit strength and the offset between the hit point and the center of the Character body.
3. WHILE a Character is not in Hitstun and not in Knockdown, THE Combat_System SHALL restore Balance toward 100 at a configurable rate.
4. WHEN the Balance of a Character reaches 0, THE Combat_System SHALL place the Character in Knockdown.
5. WHILE a Character is in Knockdown, THE Combat_System SHALL prevent the Character from moving, jumping, and attacking.
6. WHEN a Character has been in Knockdown for a configurable duration between 0.5 and 3 seconds, THE Combat_System SHALL return the Character to an upright state with Balance set to 50.
7. WHEN a Character in Knockdown is hit, THE Combat_System SHALL apply the hit and keep the Character in Knockdown for the remainder of the Knockdown duration.
8. WHILE a Character is in Knockdown, THE Game_Client SHALL display the Character body in a toppled orientation.

### Requirement 7: Stage

**User Story:** As a Player, I want a stage with ground, walls, and platforms, so that I can use the environment for bounces and movement.

#### Acceptance Criteria

1. THE Stage SHALL contain a ground surface, at least two wall surfaces, and at least one platform.
2. THE Physics_Engine SHALL treat the ground and wall surfaces as bounce surfaces for Characters in Hitstun.
3. WHEN a Character moves downward onto a platform from above, THE Physics_Engine SHALL stop the Character on the platform surface.
4. WHEN a Character moves upward through a platform from below, THE Physics_Engine SHALL allow the Character to pass through the platform.
5. WHEN a Character crosses the blast boundary of the Stage, THE Match_Server SHALL eliminate the Character.
6. THE Stage SHALL be sized so that 50 Characters fit on the Stage without all Characters overlapping at spawn.

### Requirement 8: Rollback Netcode for Near Players

**User Story:** As a Player, I want responsive and consistent close-range fights, so that combos and hits feel fair despite network latency.

#### Acceptance Criteria

1. THE Physics_Engine SHALL simulate Characters deterministically so that identical initial state and identical input sequences produce identical results on every Game_Client.
2. WHEN the Game_Client receives no remote input for a Near_Player on a Frame, THE Game_Client SHALL predict the input by repeating the most recent known input of the Near_Player.
3. WHEN the Game_Client receives remote input for a past Frame that differs from the predicted input, THE Game_Client SHALL restore the saved state at that Frame and re-simulate to the current Frame within a single rendering interval.
4. THE Game_Client SHALL save a state snapshot every Frame for the most recent 8 Frames.
5. WHILE a Character is a Near_Player, THE Game_Client SHALL synchronize the Character using Rollback_Netcode.
6. IF a remote input arrives for a Frame older than the rollback window, THEN THE Game_Client SHALL request an authoritative state correction from the Match_Server.
7. THE Game_Client SHALL compute a checksum of the simulation state at an interval of 60 Frames and send the checksum to the Match_Server.
8. IF the Match_Server detects checksums from different Game_Clients that disagree for the same Frame, THEN THE Match_Server SHALL send an authoritative state correction to the affected Game_Clients.
9. FOR ALL saved simulation states, serializing the state and then restoring the state SHALL produce a state equivalent to the original (round-trip property).

### Requirement 9: Reduced-Cost Synchronization for Far Players

**User Story:** As a Player in a large match, I want distant players to use cheaper synchronization, so that the game stays smooth with 50 players.

#### Acceptance Criteria

1. THE Game_Client SHALL determine for each remote Character every Frame whether the Character is a Near_Player or a Far_Player, using the distance between the Characters and the Interaction_Zone radius.
2. WHILE a Character is a Far_Player, THE Game_Client SHALL synchronize the Character using Snapshot_Sync.
3. WHILE a Character is a Far_Player, THE Match_Server SHALL send state snapshots of the Character to the Game_Client at a rate between 5 and 20 snapshots per second.
4. WHILE a Character is a Far_Player, THE Game_Client SHALL interpolate the Character position between received snapshots.
5. WHEN a Far_Player Character moves into the Interaction_Zone of the local Character, THE Game_Client SHALL switch the Character to Rollback_Netcode synchronization without a visible position discontinuity larger than one Character diameter.
6. WHEN a Near_Player Character moves out of the Interaction_Zone of the local Character, THE Game_Client SHALL switch the Character to Snapshot_Sync after a hysteresis delay of at least 30 Frames.
7. THE Game_Client SHALL maintain a total downstream bandwidth of no more than 256 kilobits per second per Player in a Match with 50 Players.
8. THE Match_Server SHALL send input data to a Game_Client only for the Near_Players of the Game_Client.

### Requirement 10: Network Connection and Resilience

**User Story:** As a Player, I want the game to cope with imperfect networks, so that I can keep playing during minor connection problems.

#### Acceptance Criteria

1. THE Game_Client SHALL connect to the Match_Server using a browser-supported real-time transport.
2. THE Game_Client SHALL measure round-trip latency to the Match_Server once per second and display the value to the Player.
3. WHEN the Game_Client has not received any data from the Match_Server for 5 seconds, THE Game_Client SHALL display a connection-lost message and attempt to reconnect.
4. IF a reconnection succeeds within 30 seconds, THEN THE Match_Server SHALL restore the Player to the Match with a state correction.
5. IF the reconnection does not succeed within 30 seconds, THEN THE Match_Server SHALL remove the Player from the Match.
6. THE Match_Server SHALL validate the structure and value ranges of every received message and discard messages that fail validation.
7. IF a Game_Client sends more than 120 messages in one second, THEN THE Match_Server SHALL drop the excess messages.

### Requirement 11: Message Serialization

**User Story:** As a developer, I want a well-defined network message format, so that clients and servers exchange data reliably.

#### Acceptance Criteria

1. THE Game_Client SHALL serialize input messages, snapshot messages, and checksum messages into a compact binary format.
2. THE Match_Server SHALL parse the binary messages received from Game_Clients into typed message objects.
3. IF a received binary message is malformed, THEN THE Match_Server SHALL return a descriptive error and discard the message.
4. THE Message_Printer SHALL format typed message objects into the binary format.
5. FOR ALL valid message objects, parsing the printed binary form and then printing again SHALL produce an equivalent message (round-trip property).

### Requirement 12: Game Heads-Up Display and Camera

**User Story:** As a Player, I want a clear view of my Character and nearby fighters, so that I can follow the action in a crowded Match.

#### Acceptance Criteria

1. THE Game_Client SHALL display a camera view centered on the local Character.
2. WHILE other Characters are within the view, THE Game_Client SHALL render each visible Character with a name label.
3. THE Game_Client SHALL display the Balance value and damage of the local Character.
4. WHEN a Player's Character is off-screen and another Character eliminates the Player, THE Game_Client SHALL display the elimination in a kill feed.
5. WHILE a Combo is in progress, THE Game_Client SHALL display the current Combo hit count.
6. THE Game_Client SHALL render only Characters inside the camera view plus a margin of one Character diameter.
