# Implementation Plan: Ball Platform Fighter

## Overview

Implementation language: TypeScript (client, server, and shared simulation), with Vitest and fast-check for tests. The plan builds the shared deterministic core first (fixed-point math, codec, sim state, stage, physics, combat), then the client modules (input, rollback, zone sync), then the server modules (gateway, match manager, relay, arbiter), and finally the renderer/HUD and the wiring of both applications.

## Tasks

- [x] 1. Set up project structure and tooling
  - Create `shared/`, `client/`, `server/` packages with a TypeScript config, Vitest, and fast-check
  - Define shared primitive types (`u8`, `u16`, `u32`, `i8`, `Fx`, `Vec2`) and the `SimConfig` interface with the configurable ranges from the design
  - Add build/test scripts (`vitest --run`)
  - _Requirements: 1.1, 8.1_

- [x] 2. Implement fixed-point math and the message codec
  - [x] 2.1 Implement Q16.16 fixed-point math in `shared/fixed.ts`
    - Add, mul, div, sqrt with saturation, and sin/cos lookup tables
    - _Requirements: 8.1_

  - [x] 2.2 Implement the message codec in `shared/codec.ts`
    - Define the `Message` union and implement `print` (Message_Printer) and `parse` for Input, Snapshot, Checksum, Join, JoinAccepted, JoinRejected, PlayerLeft, Correction, Ping, Pong
    - `parse` never throws and returns descriptive errors for unknown types, truncated buffers, trailing bytes, and out-of-range values
    - _Requirements: 11.1, 11.2, 11.3, 11.4_

  - [x] 2.3 Write property test for message serialization round trip
    - **Property 35: Message serialization round trip**
    - **Validates: Requirements 11.1, 11.2, 11.4, 11.5**

  - [x] 2.4 Write property test for malformed message rejection in the parser
    - **Property 33: Invalid and malformed messages are rejected**
    - **Validates: Requirements 10.6, 11.3**

- [x] 3. Implement simulation state model
  - [x] 3.1 Implement `SimState`, `Character`, `InputFrame`, `serialize`, `deserialize`, and `checksum`
    - Use a flat typed-array layout so save and restore is cheap
    - _Requirements: 8.4, 8.7, 8.9_

  - [x] 3.2 Write property test for simulation state serialization round trip
    - **Property 26: Simulation state serialization round trip**
    - **Validates: Requirements 8.9**

- [x] 4. Implement stage and physics
  - [x] 4.1 Implement `shared/sim/stage.ts`
    - Ground, at least two walls, at least one one-way platform, blast boundary, and spawn point generation sized for 50 characters
    - _Requirements: 3.6, 7.1, 7.5, 7.6_

  - [x] 4.2 Write property test for spawn separation
    - **Property 5: Spawn positions are separated**
    - **Validates: Requirements 3.6, 7.6**

  - [x] 4.3 Write property test for blast boundary elimination
    - **Property 22: Blast boundary eliminates**
    - **Validates: Requirements 7.5**

  - [x] 4.4 Implement `shared/sim/physics.ts`
    - Gravity, friction, rolling, move and jump input handling, circle and ellipse bodies, ellipse restoring torque, uniform-grid broadphase, body-body separation with momentum exchange, ground/wall collision, and one-way platforms
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 4.6, 7.2, 7.3, 7.4_

  - [ ] 4.5 Write property test for gravity and friction
    - **Property 6: Gravity and friction apply each frame**
    - **Validates: Requirements 4.2**

  - [ ] 4.6 Write property test for move and jump inputs
    - **Property 7: Move and jump inputs produce motion**
    - **Validates: Requirements 4.3, 4.4**

  - [ ] 4.7 Write property test for collision resolution
    - **Property 8: Collision resolution separates bodies and conserves momentum**
    - **Validates: Requirements 4.5**

  - [ ] 4.8 Write property test for ellipse torque
    - **Property 9: Ellipse torque drives toward rest orientation**
    - **Validates: Requirements 4.6**

  - [x] 4.9 Write property test for one-way platforms
    - **Property 21: One-way platforms**
    - **Validates: Requirements 7.3, 7.4**

- [x] 5. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 6. Implement combat, balance, and the step function
  - [x] 6.1 Implement attacks and hit resolution in `shared/sim/combat.ts`
    - Attack phases (startup, active, recovery), hitbox overlap, damage, hitstun, knockback, shield scaling, and blocking of attacks and jumps during hitstun
    - _Requirements: 5.1, 5.2, 5.3, 5.11_

  - [x] 6.2 Add combo, juggle, and bounce handling to the combat system
    - Juggle state, combo hit count and total damage, hitstun scaling, bounce with configurable coefficient (0.3 to 0.9) that keeps the combo, combo cap with invulnerability
    - _Requirements: 5.4, 5.5, 5.6, 5.7, 5.8, 5.9_

  - [x] 6.3 Add balance and knockdown handling to the combat system
    - Balance 0 to 100 starting at 100, hit-based reduction by strength and offset, regeneration, knockdown entry, action lock, hits during knockdown, and recovery to Balance 50
    - _Requirements: 6.1, 6.2, 6.3, 6.4, 6.5, 6.6, 6.7_

  - [x] 6.4 Implement the pure `step(state, inputs, cfg)` function
    - Order the physics and combat phases, handle respawn state, and keep results deterministic
    - _Requirements: 8.1, 3.5_

  - [ ]* 6.5 Write property test for hit effects
    - **Property 10: Hits apply damage, hitstun, knockback, and balance loss**
    - **Validates: Requirements 5.2, 6.2**

  - [ ]* 6.6 Write property test for hitstun action blocking
    - **Property 11: Hitstun blocks attacks and jumps**
    - **Validates: Requirements 5.3**

  - [ ]* 6.7 Write property test for bounce reflection
    - **Property 12: Ground and wall bounce reflects the normal velocity**
    - **Validates: Requirements 5.6, 5.7, 7.2**

  - [ ]* 6.8 Write property test for juggle combo extension
    - **Property 13: Juggle allows combo extension**
    - **Validates: Requirements 5.4, 5.5**

  - [ ]* 6.9 Write property test for hitstun scaling
    - **Property 14: Hitstun shrinks along a combo**
    - **Validates: Requirements 5.8**

  - [ ]* 6.10 Write property test for the combo cap
    - **Property 15: Combo cap ends combo and grants invulnerability**
    - **Validates: Requirements 5.9**

  - [ ]* 6.11 Write property test for shield scaling
    - **Property 16: Shield scales damage and knockback**
    - **Validates: Requirements 5.11**

  - [ ]* 6.12 Write property test for balance range and recovery
    - **Property 17: Balance stays in range and recovers when free**
    - **Validates: Requirements 6.1, 6.3**

  - [ ]* 6.13 Write property test for knockdown entry
    - **Property 18: Zero balance causes knockdown**
    - **Validates: Requirements 6.4**

  - [ ]* 6.14 Write property test for knockdown action lock
    - **Property 19: Knockdown locks actions but still takes hits**
    - **Validates: Requirements 6.5, 6.7**

  - [ ]* 6.15 Write property test for knockdown recovery
    - **Property 20: Knockdown recovery restores upright state**
    - **Validates: Requirements 6.6**

  - [ ]* 6.16 Write property test for simulation determinism
    - **Property 23: Simulation is deterministic**
    - **Validates: Requirements 8.1**

  - [ ]* 6.17 Write unit tests for attack phases and combo summary data
    - Test startup, active, and recovery frame sequencing and the hit count and total damage reported at combo end
    - _Requirements: 5.1, 5.10_

- [x] 7. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 8. Implement the client Input_Manager
  - [x] 8.1 Implement `client/input.ts`
    - `resolveInput` with dead zone (0% to 30%), keyboard and Gamepad mappings for move, jump, attack, special, shield, `saveMapping` and `loadMapping` (versioned JSON in `bpf.inputMapping.v1`), per-frame `navigator.getGamepads()` polling, gamepad connect detection, and disconnect fallback to keyboard with a notification
    - Fall back to the default mapping when stored data is corrupt
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 2.7, 2.8_

  - [ ]* 8.2 Write property test for mapping resolution
    - **Property 1: Input mapping resolves bound inputs to actions**
    - **Validates: Requirements 2.3, 2.4, 2.5**

  - [ ]* 8.3 Write property test for mapping persistence round trip
    - **Property 2: Input mapping persistence round trip**
    - **Validates: Requirements 2.5, 2.8**

  - [ ]* 8.4 Write property test for dead zone
    - **Property 3: Dead zone suppresses small deflections**
    - **Validates: Requirements 2.7**

  - [ ]* 8.5 Write unit tests for Gamepad detection, polling, and disconnect fallback
    - Mock `navigator.getGamepads` and the connect/disconnect events
    - _Requirements: 2.1, 2.2, 2.6_

- [x] 9. Implement client netcode
  - [x] 9.1 Implement `client/rollback.ts`
    - Ring buffer of 8 state snapshots, per-player input history, prediction by repeating the last known input, restore and re-simulate on mismatch, and a correction request when input is older than the window
    - _Requirements: 8.2, 8.3, 8.4, 8.5, 8.6_

  - [ ]* 9.2 Write property test for input prediction
    - **Property 24: Missing input is predicted by repetition**
    - **Validates: Requirements 8.2**

  - [ ]* 9.3 Write property test for rollback equivalence
    - **Property 25: Rollback re-simulation equals straight simulation**
    - **Validates: Requirements 8.3, 8.4**

  - [x] 9.4 Implement `shared/zone.ts` (`ZoneClassifier`)
    - Per-frame Near/Far classification by distance and Interaction_Zone radius, with a 30-frame exit hysteresis; usable by both client and server
    - _Requirements: 8.5, 9.1, 9.2, 9.6_

  - [ ]* 9.5 Write property test for Near/Far classification
    - **Property 28: Near/Far classification with hysteresis**
    - **Validates: Requirements 8.5, 9.1, 9.2, 9.6**

  - [x] 9.6 Implement `client/interpolator.ts` (`SnapshotInterpolator`)
    - Buffer snapshots per Far character, interpolate position, and blend on Far to Near promotion so the jump stays under one Character diameter
    - _Requirements: 9.2, 9.4, 9.5_

  - [ ]* 9.7 Write property test for interpolation and promotion
    - **Property 29: Snapshot interpolation stays between samples and promotion is continuous**
    - **Validates: Requirements 9.4, 9.5**

  - [x] 9.8 Implement `client/session.ts` (`ChecksumReporter` and `ConnectionMonitor`)
    - Send a checksum every 60 frames, ping once per second and expose RTT, declare connection loss after 5 seconds without data, and reconnect with backoff
    - _Requirements: 8.7, 10.1, 10.2, 10.3_

  - [ ]* 9.9 Write unit tests for checksum interval and connection monitoring
    - Use fake timers for the 60-frame checksum interval, 1 second ping, and 5 second loss detection; test the stale-input correction request
    - _Requirements: 8.6, 8.7, 10.2, 10.3_

- [x] 10. Implement the Match_Server
  - [x] 10.1 Implement `server/gateway.ts`
    - Parse every message with the codec, validate structure and ranges, discard invalid messages, and apply a per-connection token bucket of 120 messages per second
    - _Requirements: 10.6, 10.7, 11.2, 11.3_

  - [ ]* 10.2 Write property test for rate limiting
    - **Property 34: Rate limiting caps accepted messages**
    - **Validates: Requirements 10.7**

  - [ ]* 10.3 Write property test that invalid messages leave match state unchanged
    - **Property 33: Invalid and malformed messages are rejected**
    - **Validates: Requirements 10.6, 11.3**

  - [x] 10.4 Implement `server/match.ts` (Match Manager)
    - Admission up to 50 players with a "match full" rejection, spawn placement, disconnect removal with notification within 1 second, respawn timer (1 to 10 seconds), and a 30-second reconnect window with a state correction
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 10.4, 10.5_

  - [ ]* 10.5 Write property test for admission capacity
    - **Property 4: Admission respects capacity**
    - **Validates: Requirements 3.1, 3.2, 3.3**

  - [ ]* 10.6 Write property test for the reconnect window
    - **Property 32: Reconnect window**
    - **Validates: Requirements 10.4, 10.5**

  - [x] 10.7 Implement `server/relay.ts` (Relay with Interest Filter)
    - Forward inputs only for Near players, send Far snapshots at 5 to 20 Hz, and cap the Near set to bound bandwidth to 256 kbit/s per client
    - _Requirements: 9.3, 9.7, 9.8_

  - [ ]* 10.8 Write property test for Near-only input relay
    - **Property 31: Inputs are relayed only for Near players**
    - **Validates: Requirements 9.8**

  - [ ]* 10.9 Write property test for snapshot send rate
    - **Property 30: Snapshot send rate is within bounds**
    - **Validates: Requirements 9.3**

  - [x] 10.10 Implement `server/arbiter.ts` (Authoritative Sim and Checksum Arbiter)
    - Run the shared sim headlessly, eliminate characters outside the blast boundary, collect checksums per frame, send `Correction` only to disagreeing clients, and answer correction requests
    - _Requirements: 7.5, 8.6, 8.8_

  - [ ]* 10.11 Write property test for checksum arbitration
    - **Property 27: Checksum disagreement triggers correction**
    - **Validates: Requirements 8.7, 8.8**

  - [ ]* 10.12 Write unit tests for disconnect notification and respawn delay
    - Use a fake clock
    - _Requirements: 3.4, 3.5_

- [x] 11. Checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

- [x] 12. Implement rendering, camera, and HUD
  - [x] 12.1 Implement `client/compat.ts`
    - Detect WebSocket, Gamepad API, localStorage, Canvas/WebGL, and typed array support; display a list of missing features
    - _Requirements: 1.2, 1.4_

  - [x] 12.2 Implement `client/render.ts`
    - Camera centered on the local character, culling to the view plus one Character diameter, name labels, and toppled drawing during Knockdown
    - _Requirements: 6.8, 12.1, 12.2, 12.6_

  - [x] 12.3 Implement `client/hud.ts`
    - Balance and damage display, combo hit count, combo-end summary, kill feed for off-screen eliminations, and RTT display
    - _Requirements: 5.10, 10.2, 12.3, 12.4, 12.5_

  - [ ]* 12.4 Write property test for render culling
    - **Property 36: Render culling**
    - **Validates: Requirements 12.6**

  - [ ]* 12.5 Write unit and snapshot tests for HUD, renderer, and compat messaging
    - Cover HUD elements, toppled rendering, and the missing-feature message
    - _Requirements: 1.4, 6.8, 12.1, 12.2, 12.3, 12.4, 12.5_

- [x] 13. Integration and wiring
  - [x] 13.1 Wire the client application in `client/main.ts`
    - Connect Input_Manager, Net Session (rollback, zone classifier, interpolator, checksum reporter, connection monitor), the sim core, and the renderer in a fixed 60 Hz frame loop with a cap on catch-up steps and a correction request when re-simulation overruns
    - _Requirements: 1.2, 1.3, 8.3, 8.5, 9.1, 9.2, 9.5, 9.6, 10.1_

  - [x] 13.2 Wire the server entry point in `server/main.ts`
    - Connect gateway, match manager, relay, and arbiter over a WebSocket transport with the shared tick loop
    - _Requirements: 3.1, 9.8, 10.1, 10.6_

  - [ ]* 13.3 Write integration tests with a headless server and simulated clients
    - Cover 10 to 50 clients, the 256 kbit/s downstream cap, RTT measurement, desync-free checksums under injected latency, jitter, and packet loss, and a fixed-seed sim test vector for cross-browser checks
    - _Requirements: 1.1, 8.1, 8.8, 9.7, 10.1, 10.2_

- [x] 14. Final checkpoint - Ensure all tests pass
  - Ensure all tests pass, ask the user if questions arise.

## Notes

- Tasks marked with `*` are optional and can be skipped for faster MVP
- Each task references specific requirements for traceability
- Checkpoints ensure incremental validation
- Property tests validate universal correctness properties from the design (each uses fast-check with at least 100 runs and a tag comment `Feature: ball-platform-fighter, Property N: ...`)
- Unit tests validate specific examples and edge cases

## Task Dependency Graph

```json
{
  "waves": [
    { "id": 0, "tasks": ["1"] },
    { "id": 1, "tasks": ["2.1"] },
    { "id": 2, "tasks": ["2.2", "3.1", "4.1"] },
    { "id": 3, "tasks": ["2.3", "2.4", "3.2", "4.2", "4.3", "4.4"] },
    { "id": 4, "tasks": ["4.5", "4.6", "4.7", "4.8", "4.9"] },
    { "id": 5, "tasks": ["5"] },
    { "id": 6, "tasks": ["6.1"] },
    { "id": 7, "tasks": ["6.2"] },
    { "id": 8, "tasks": ["6.3"] },
    { "id": 9, "tasks": ["6.4"] },
    { "id": 10, "tasks": ["6.5", "6.6", "6.7", "6.8", "6.9", "6.10", "6.11", "6.12", "6.13", "6.14", "6.15", "6.16", "6.17"] },
    { "id": 11, "tasks": ["7"] },
    { "id": 12, "tasks": ["8.1", "9.1", "9.4", "9.6", "9.8", "10.1", "10.4"] },
    { "id": 13, "tasks": ["8.2", "8.3", "8.4", "8.5", "9.2", "9.3", "9.5", "9.7", "9.9", "10.2", "10.3", "10.5", "10.6", "10.7", "10.10"] },
    { "id": 14, "tasks": ["10.8", "10.9", "10.11", "10.12"] },
    { "id": 15, "tasks": ["11"] },
    { "id": 16, "tasks": ["12.1", "12.2", "12.3"] },
    { "id": 17, "tasks": ["12.4", "12.5", "13.1", "13.2"] },
    { "id": 18, "tasks": ["13.3"] },
    { "id": 19, "tasks": ["14"] }
  ]
}
```
