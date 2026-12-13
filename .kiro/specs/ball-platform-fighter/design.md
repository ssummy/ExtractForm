# Design Document

## Overview

Ball Platform Fighter is a browser-based 2D platform fighter for up to 50 players per match. The design has three main parts:

1. **A deterministic simulation core** (`sim`): physics, combat, balance, and stage logic as pure functions over a plain-data `SimState`. The same code runs in the browser and on the server, so both sides produce identical results from identical inputs.
2. **A hybrid network layer**: rollback netcode for nearby characters (the Interaction Zone) and snapshot interpolation for distant characters. A relay-style Match Server forwards inputs only to clients that need them, and arbitrates through checksums and authoritative corrections.
3. **A thin client shell**: input mapping (keyboard and Gamepad), rendering with camera and culling, HUD, and connection handling.

### Key design decisions

| Decision | Rationale |
|---|---|
| TypeScript for client, server, and shared sim | One deterministic sim implementation; shared message codec avoids drift. |
| Fixed-point arithmetic (Q16.16 integers via `Int32` math) in the sim | JavaScript floats are deterministic for `+ - * /` and `sqrt` under IEEE-754, but `sin/cos/atan2` differ between engines. Fixed-point plus lookup tables for trig removes cross-browser risk (Chrome, Firefox, Edge). |
| WebSocket for the transport, with an abstraction allowing WebRTC DataChannel | Req 10.1 only needs a browser-supported real-time transport. WebSocket is simplest for a server-relay topology and works through firewalls. Head-of-line blocking is accepted for the first version. |
| Server-relayed topology (not peer to peer) | The server must enforce Req 9.8 (filter inputs by proximity), Req 10.6/10.7 (validation, rate limit), and Req 8.8 (corrections). |
| Server runs the same sim headlessly | Provides authoritative state for corrections, blast-zone eliminations, respawns, and checksum arbitration. |
| Rollback window of 8 frames, ring buffer of snapshots | Directly from Req 8.4. Larger gaps are handled by authoritative correction (Req 8.6). |
| Hysteresis on the Near/Far boundary | Prevents flapping (Req 9.6). |

### Research summary

- Rollback netcode (GGPO-style): predict remote input by repeating the last known input, save state each frame, and on mismatch restore and re-simulate. This requires a deterministic, serializable and fast-to-copy state, which drives the flat typed-array `SimState` layout below. See [GGPO overview](https://www.ggpo.net/) and [Infil's rollback explanation](https://words.infil.net/w02-netcode.html).
- Snapshot interpolation: render remote entities slightly in the past and interpolate between two received snapshots. See [Gaffer On Games: Snapshot Interpolation](https://gafferongames.com/post/snapshot_interpolation/).
- Gamepad API: browsers expose controllers through `navigator.getGamepads()`, which must be polled each frame, plus `gamepadconnected` / `gamepaddisconnected` events. See [MDN Gamepad API](https://developer.mozilla.org/en-US/docs/Web/API/Gamepad_API/Using_the_Gamepad_API).
- Float determinism: sharing trig results between engines is not guaranteed by the ECMAScript spec for `Math.sin` and similar, so the sim avoids them. See [Gaffer On Games: Floating Point Determinism](https://gafferongames.com/post/floating_point_determinism/).

*Content was rephrased for compliance with licensing restrictions.*

## Architecture

```mermaid
flowchart LR
  subgraph Client[Game_Client - Browser]
    IM[Input_Manager]
    NET[Net Session\nRollback + Snapshot Sync]
    SIM[Sim Core\nPhysics_Engine + Combat_System]
    REN[Renderer + Camera + HUD]
    IM --> NET --> SIM --> REN
  end
  subgraph Server[Match_Server]
    GW[Gateway\nValidation + Rate Limit]
    MM[Match Manager\nAdmission + Lifecycle]
    REL[Relay + Interest Filter]
    AUTH[Authoritative Sim + Checksum Arbiter]
    GW --> MM --> REL
    REL --- AUTH
  end
  NET <-- WebSocket / binary messages --> GW
  CODEC[(Shared: Message codec, Sim core, Fixed-point math)]
  CODEC -.-> Client
  CODEC -.-> Server
```

### Frame loop (client)

```mermaid
sequenceDiagram
  participant I as Input_Manager
  participant N as Net Session
  participant S as Sim Core
  participant R as Renderer
  loop every 1/60 s
    I->>N: local input for frame F
    N->>N: send input; apply late remote inputs
    alt remote input differs from prediction at frame P <= F
      N->>S: restore snapshot P, re-simulate P..F
    end
    N->>S: step(F) with confirmed + predicted inputs
    S->>N: save snapshot F (ring buffer, 8 frames)
    N->>R: state + interpolated far characters
  end
```

### Near/Far synchronization

```mermaid
stateDiagram-v2
  [*] --> Far
  Far --> Near: distance <= radius
  Near --> Far: distance > radius for >= 30 consecutive frames
  Near: Rollback_Netcode (inputs relayed)
  Far: Snapshot_Sync (5-20 Hz snapshots, interpolated)
```

### Match and connection lifecycle

```mermaid
stateDiagram-v2
  [*] --> Connected
  Connected --> InMatch: join accepted (count < 50)
  Connected --> [*]: join rejected (match full)
  InMatch --> Disconnected: no data 5 s (client) / socket closed
  Disconnected --> InMatch: reconnect <= 30 s, state correction sent
  Disconnected --> [*]: 30 s elapsed, player removed
  InMatch --> [*]: player leaves
```

## Components and Interfaces

### Shared modules

**FixedMath** (`shared/fixed.ts`): Q16.16 add, mul, div, sqrt, and sin/cos tables. All sim arithmetic uses it.

**Codec** (`shared/codec.ts`): implements `Message_Printer` and the parser.

```ts
type Message =
  | { t: 'Input';    frame: u32; playerId: u8; buttons: u16; moveX: i8; moveY: i8 }
  | { t: 'Snapshot'; frame: u32; entities: EntitySnapshot[] }
  | { t: 'Checksum'; frame: u32; value: u32 }
  | { t: 'Join' | 'JoinAccepted' | 'JoinRejected' | 'PlayerLeft' | 'Correction' | 'Ping' | 'Pong'; /* fields per type */ };

function print(msg: Message): Uint8Array;          // Message_Printer
function parse(buf: Uint8Array): ParseResult;      // { ok: true, msg } | { ok: false, error: string }
```

Wire layout: `[type:u8][payload]`, little-endian, fixed-length per type except `Snapshot` and `Correction`, which carry a `u8` entity count. `parse` never throws and returns a descriptive error for unknown types, truncated buffers, trailing bytes, and out-of-range values.

**Sim Core** (`shared/sim/*`): pure functions.

```ts
interface SimConfig { gravity; friction; bounceCoeff /*0.3-0.9*/; hitstunScale; maxComboHits;
  invulnFrames; shieldFactor; balanceRegenRate; knockdownFrames /*30-180*/; respawnSeconds /*1-10*/;
  interactionRadius; hysteresisFrames /*>=30*/; charDiameter; blastBounds; deadZone /*0-0.30*/ }

function step(state: SimState, inputs: InputFrame[], cfg: SimConfig): SimState;
function serialize(state: SimState): Uint8Array;
function deserialize(buf: Uint8Array): SimState;
function checksum(state: SimState): u32;
```

Sub-modules:
- **Physics_Engine** (`physics.ts`): gravity, friction, rolling, move/jump acceleration, circle and ellipse bodies, body-body collision (separation and momentum exchange), ground/wall bounce, one-way platforms, ellipse restoring torque.
- **Combat_System** (`combat.ts`): attack phases (startup/active/recovery), hitbox overlap, damage/hitstun/knockback, juggle, combo tracking and hitstun scaling, combo cap and invulnerability, shield, balance and knockdown.
- **Stage** (`stage.ts`): ground, walls, platforms, blast boundary, spawn point generation.

Collision between 50 characters uses a uniform grid broadphase so cost stays near O(n).

### Client modules

**Input_Manager** (`client/input.ts`)

```ts
interface InputMapping { keyboard: Record<KeyCode, Action>; gamepad: { buttons: Record<number, Action>; moveAxes: [number, number] }; deadZone: number }
type Action = 'move' | 'jump' | 'attack' | 'special' | 'shield';

resolveInput(raw: RawInput, mapping: InputMapping): InputFrame; // applies dead zone
saveMapping(m: InputMapping): string;   // JSON for localStorage
loadMapping(s: string): InputMapping | Error;
```
Polls `navigator.getGamepads()` once per frame while a gamepad is present, listens for `gamepaddisconnected` to fall back to keyboard and show a notification.

**Net Session** (`client/net.ts`)
- `RollbackBuffer`: ring buffer of 8 `SimState` snapshots, per-player input history, last-known input for prediction.
- `ZoneClassifier`: per remote character computes Near/Far each frame using distance and the radius, with a 30-frame exit hysteresis.
- `SnapshotInterpolator`: buffers snapshots per Far character and interpolates position between two samples. On promotion to Near, blends from interpolated position to the simulated position over a few frames so the jump is under one diameter.
- `ChecksumReporter`: every 60 frames sends `Checksum`.
- `ConnectionMonitor`: pings every 1 s, shows RTT, declares loss after 5 s without data, and reconnects.

**Renderer / HUD** (`client/render.ts`): Canvas 2D or WebGL (via a thin abstraction). Camera centers on the local character. Culling renders only characters within the view plus one diameter margin. HUD shows Balance, damage, combo count, name labels, kill feed, and RTT. Toppled orientation is drawn during Knockdown.

**Feature detection** (`client/compat.ts`): checks for WebSocket, Gamepad API, localStorage, Canvas/WebGL and `Uint8Array`/`DataView`, and renders a list of missing features.

### Server modules

**Gateway**: parses every message with `Codec.parse`, validates ranges, discards invalid messages with an error reply where a reply is useful, and applies a per-connection token bucket of 120 messages per second (excess dropped).

**Match Manager**: admission (reject at 50 with a "match full" message), spawn placement, disconnect handling (remove and notify within 1 s), respawn timers, reconnect window of 30 s.

**Relay with Interest Filter**: each tick, for every client computes the set of Near players (same distance rule as the client, using authoritative positions) and forwards inputs only for those. For Far players it sends `Snapshot` messages at a configured rate between 5 and 20 Hz.

**Authoritative Sim and Checksum Arbiter**: runs the shared sim, handles blast-boundary eliminations, collects checksums per frame, and on disagreement sends `Correction` (serialized state) to the affected clients. It also answers correction requests for inputs older than the rollback window.

### Bandwidth budget (Req 9.7)

Estimated downstream per client with 50 players: Near inputs about 6 bytes each at 60 Hz, assuming up to about 8 near players (about 2.9 KB/s). Far snapshots: about 14 bytes per entity (id, x, y, vx, vy, state flags) at 10 Hz for about 42 players (about 5.9 KB/s). Total is about 8.8 KB/s, about 70 kbit/s, which fits inside 256 kbit/s with headroom for headers, corrections, and pongs. The server also caps Near-set inputs per client to bound the worst case when the crowd is dense, degrading extra characters to Snapshot_Sync.

## Data Models

```ts
// Fixed-point scalar (Q16.16) stored in Int32
type Fx = number;

interface Character {
  id: u8; name: string;
  pos: Vec2<Fx>; vel: Vec2<Fx>;
  shape: { kind: 'circle'; r: Fx } | { kind: 'ellipse'; rx: Fx; ry: Fx };
  angle: Fx; angVel: Fx;
  grounded: boolean; airJumpsLeft: u8;
  damage: Fx;                    // percent
  balance: Fx;                   // 0..100
  mode: 'Idle' | 'Attack' | 'Hitstun' | 'Knockdown' | 'Dead' | 'Respawning';
  attack: { phase: 'startup' | 'active' | 'recovery'; frame: u8 } | null;
  hitstunFrames: u16; knockdownFrames: u16; invulnFrames: u16;
  shielding: boolean;
  combo: { hits: u8; totalDamage: Fx; attackerId: u8 | null } | null;
  juggle: boolean;
  lastInput: InputFrame;
}

interface SimState { frame: u32; characters: Character[]; rngSeed: u32 }

interface InputFrame { buttons: u16; moveX: i8; moveY: i8 }   // bit flags: jump, attack, special, shield

interface Stage { ground: Segment; walls: Segment[]; platforms: Platform[]; blast: Rect; spawnPoints: Vec2<Fx>[] }
interface Platform { y: Fx; x0: Fx; x1: Fx; oneWay: true }

interface EntitySnapshot { id: u8; x: i16; y: i16; vx: i16; vy: i16; flags: u8 }

interface PlayerSession { playerId: u8; connId: string; status: 'connected' | 'disconnected'; disconnectedAtMs: number | null; bucket: TokenBucket }
```

`SimState` is stored as flat arrays in practice (struct-of-arrays in typed arrays) so that save and restore is a few `set()` calls per frame. The interface above is the logical view.

Persisted settings (localStorage key `bpf.inputMapping.v1`): `InputMapping` as JSON including a version field.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

Redundancy review: Req 7.2 is covered by the bounce property. Req 7.6 is covered by the spawn spacing property. Req 8.5 is covered by the zone classification property. 11.1/11.2/11.4 are covered by the message round trip. Req 2.3/2.4/2.5 are merged into one mapping property. Req 6.2 is merged with 5.2 into one hit-effect property. Req 5.4/5.5/5.7 are merged into one juggle/combo-continuity property. Req 8.3/8.4 are merged into one rollback-equivalence property.

### Property 1: Input mapping resolves bound inputs to actions

For any valid input mapping and any keyboard key or Gamepad button bound in that mapping, resolving the raw input produces exactly the bound game action, and for any mapping updated by the user, subsequent resolution uses the new binding.

**Validates: Requirements 2.3, 2.4, 2.5**

### Property 2: Input mapping persistence round trip

For any valid input mapping configuration, saving it and then loading it produces an equivalent configuration.

**Validates: Requirements 2.5, 2.8**

### Property 3: Dead zone suppresses small deflections

For any stick vector and any dead-zone value between 0% and 30%, if the deflection magnitude is smaller than the dead zone the resolved movement is zero, and otherwise the resolved movement is non-zero in the direction of the stick.

**Validates: Requirements 2.7**

### Property 4: Admission respects capacity

For any match with player count n and any join request, the request is admitted if and only if n < 50, a rejected request returns a "match full" result and leaves the player set unchanged, and the player count never exceeds 50.

**Validates: Requirements 3.1, 3.2, 3.3**

### Property 5: Spawn positions are separated

For any set of 1 to 50 simultaneous spawns on the stage, every pair of spawn positions is at least one Character diameter apart.

**Validates: Requirements 3.6, 7.6**

### Property 6: Gravity and friction apply each frame

For any airborne character with no collisions, one step changes vertical velocity by exactly the configured gravity, and for any grounded character with no input, one step does not increase horizontal speed magnitude.

**Validates: Requirements 4.2**

### Property 7: Move and jump inputs produce motion

For any grounded character and any non-zero move input, one step increases velocity in the input direction. For any character that is grounded or has an air jump remaining and any jump input, one step sets an upward velocity and consumes an air jump when airborne.

**Validates: Requirements 4.3, 4.4**

### Property 8: Collision resolution separates bodies and conserves momentum

For any two overlapping character bodies (circle or ellipse), after one step the bodies no longer overlap and the total momentum of the pair is conserved within fixed-point tolerance.

**Validates: Requirements 4.5**

### Property 9: Ellipse torque drives toward rest orientation

For any elliptical character at any non-resting angle with no other forces, the angular distance to the stable resting orientation after one step is not greater than before.

**Validates: Requirements 4.6**

### Property 10: Hits apply damage, hitstun, knockback, and balance loss

For any attacker, target, and hit where an active hitbox overlaps the target (and the target is not invulnerable or shielding), the target gains damage, enters Hitstun, receives a knockback velocity, and loses Balance by an amount that is non-decreasing in hit strength and non-decreasing in the offset between hit point and body center.

**Validates: Requirements 5.2, 6.2**

### Property 11: Hitstun blocks attacks and jumps

For any character in Hitstun and any input, the step does not start an attack and does not apply a jump.

**Validates: Requirements 5.3**

### Property 12: Ground and wall bounce reflects the normal velocity

For any character in Hitstun contacting the ground or a wall with any approach velocity and any bounce coefficient between 0.3 and 0.9, the normal velocity component after the bounce equals the negated pre-contact component scaled by the coefficient, and the character remains in Hitstun with its combo intact.

**Validates: Requirements 5.6, 5.7, 7.2**

### Property 13: Juggle allows combo extension

For any character launched airborne by a hit, the character is in a Juggle state, and for any further hit while in Juggle (including after bounces) the combo hit count increases by one.

**Validates: Requirements 5.4, 5.5**

### Property 14: Hitstun shrinks along a combo

For any combo of successive hits with the same base hit and any scaling factor in (0, 1], the hitstun applied by each hit is not greater than that applied by the previous hit.

**Validates: Requirements 5.8**

### Property 15: Combo cap ends combo and grants invulnerability

For any combo reaching the configured maximum hit count, the combo ends, the target gains the configured invulnerability, and hits during the invulnerability period apply no damage.

**Validates: Requirements 5.9**

### Property 16: Shield scales damage and knockback

For any hit on a shielding character and any shield factor, damage and knockback magnitude equal the unshielded values scaled by the shield factor.

**Validates: Requirements 5.11**

### Property 17: Balance stays in range and recovers when free

For any sequence of hits and idle frames, Balance stays within 0 to 100 and starts at 100 at spawn. For any character not in Hitstun or Knockdown with Balance below 100, a step moves Balance toward 100 by the configured rate without exceeding 100.

**Validates: Requirements 6.1, 6.3**

### Property 18: Zero balance causes knockdown

For any character whose Balance reaches 0 after a hit, the character enters Knockdown.

**Validates: Requirements 6.4**

### Property 19: Knockdown locks actions but still takes hits

For any character in Knockdown and any input, the step does not move, jump, or attack the character. For any hit during Knockdown, the hit is applied and the character remains in Knockdown until the knockdown duration elapses.

**Validates: Requirements 6.5, 6.7**

### Property 20: Knockdown recovery restores upright state

For any character that has been in Knockdown for the configured duration, the next step returns it to an upright state with Balance equal to 50.

**Validates: Requirements 6.6**

### Property 21: One-way platforms

For any character moving downward onto a platform from above, the character stops on the platform surface, and for any character moving upward through a platform from below, its trajectory passes through unobstructed.

**Validates: Requirements 7.3, 7.4**

### Property 22: Blast boundary eliminates

For any character position, the character is eliminated if and only if it is outside the stage blast boundary.

**Validates: Requirements 7.5**

### Property 23: Simulation is deterministic

For any initial state and any input sequence, running the simulation twice (including across separate instances) produces identical states at every frame.

**Validates: Requirements 8.1**

### Property 24: Missing input is predicted by repetition

For any player and any frame with no received input, the input used for simulation equals that player's most recent known input.

**Validates: Requirements 8.2**

### Property 25: Rollback re-simulation equals straight simulation

For any input history, any prediction, and any late-arriving true input within the 8-frame window, restoring the saved state and re-simulating to the current frame yields the same state as simulating from the start with the true inputs, and the snapshot buffer retains exactly the most recent 8 frames.

**Validates: Requirements 8.3, 8.4**

### Property 26: Simulation state serialization round trip

For any valid simulation state, deserializing its serialized form produces an equivalent state.

**Validates: Requirements 8.9**

### Property 27: Checksum disagreement triggers correction

For any set of reported checksums for one frame, the server sends corrections if and only if the set contains differing values, and corrections go only to the disagreeing clients.

**Validates: Requirements 8.7, 8.8**

### Property 28: Near/Far classification with hysteresis

For any sequence of distances between two characters, a character is classified Near whenever its distance is within the Interaction Zone radius, and a Near character becomes Far only after its distance has been beyond the radius for at least 30 consecutive frames.

**Validates: Requirements 8.5, 9.1, 9.2, 9.6**

### Property 29: Snapshot interpolation stays between samples and promotion is continuous

For any two snapshots and any time between them, the interpolated position lies on the segment between the snapshot positions, and for any Far to Near promotion the displayed position changes by no more than one Character diameter.

**Validates: Requirements 9.4, 9.5**

### Property 30: Snapshot send rate is within bounds

For any configured snapshot rate and any Far character over any window of one second, the server sends between 5 and 20 snapshots for that character.

**Validates: Requirements 9.3**

### Property 31: Inputs are relayed only for Near players

For any set of character positions and any client, the server forwards input messages only for characters inside that client's Interaction Zone and for no others.

**Validates: Requirements 9.8**

### Property 32: Reconnect window

For any disconnect time and any reconnect attempt time, the player is restored with a state correction if the attempt is within 30 seconds, and removed from the match if 30 seconds elapse first.

**Validates: Requirements 10.4, 10.5**

### Property 33: Invalid and malformed messages are rejected

For any byte sequence, the parser either returns a valid typed message or a descriptive error without throwing, and for any message with an out-of-range field the server discards it without altering match state.

**Validates: Requirements 10.6, 11.3**

### Property 34: Rate limiting caps accepted messages

For any message arrival pattern from one connection, the number of messages accepted in any one-second window is at most 120.

**Validates: Requirements 10.7**

### Property 35: Message serialization round trip

For any valid message object, parsing the printed binary form and printing it again produces bytes equal to the first printed form, and the parsed message equals the original.

**Validates: Requirements 11.1, 11.2, 11.4, 11.5**

### Property 36: Render culling

For any camera and any set of characters, the set rendered equals the characters within the camera view expanded by a margin of one Character diameter.

**Validates: Requirements 12.6**

## Error Handling

| Condition | Handling |
|---|---|
| Missing browser features (Req 1.4) | Compat check runs before loading the game and lists missing features. |
| Gamepad disconnect mid-match (2.6) | Switch to keyboard mapping and show a notification. |
| Corrupt or missing localStorage mapping | `loadMapping` returns an error, so the default mapping is used and the user is told. |
| Match full (3.3) | `JoinRejected{reason:'full'}` and the menu shows the message. |
| Malformed or invalid message (10.6, 11.3) | Server returns a descriptive error where useful and discards the message, state unchanged. |
| Rate limit exceeded (10.7) | Excess messages dropped silently; a counter is logged. Persistent offenders may be disconnected. |
| Remote input older than rollback window (8.6) | Client sends a correction request, and the server replies with an authoritative `Correction`. |
| Checksum mismatch (8.8) | Server sends `Correction`, and the client replaces its state and discards the rollback history. |
| No server data for 5 s (10.3) | Show a connection-lost message and attempt reconnect with backoff, within the 30 s window. |
| Reconnect fails after 30 s (10.5) | Server removes the player, and the client returns to the menu. |
| Frame time overrun | Client caps catch-up steps per rendering interval to avoid a spiral of death. If rollback re-simulation cannot complete in time, it requests a correction. |
| Simulation invariants broken (NaN-like overflow) | Fixed-point saturation, and an assertion in development builds. |

## Testing Strategy

### Approach

Property-based testing applies to the core of this feature: the sim core, codec, input resolution, zone classification, rollback buffer, and server admission and rate limiting are pure or fake-clock-driven logic with large input spaces. It does not apply to rendering, browser support, real network behavior, and performance targets, which use other test types.

**Property-based tests**
- Library: [fast-check](https://github.com/dubzzz/fast-check) with Vitest. Do not hand-roll property testing.
- Each property in the Correctness Properties section is implemented by a single property-based test.
- Each test runs at least 100 iterations (`numRuns: 100` or more; use more for Properties 23, 25, 35).
- Each test carries a tag comment: `Feature: ball-platform-fighter, Property {number}: {property text}`.
- Generators: arbitrary `SimState` (1 to 50 characters, valid ranges), arbitrary `InputFrame` sequences, arbitrary `InputMapping`, arbitrary `Message` objects, arbitrary byte arrays (including mutated valid messages), and arrival-time patterns with a fake clock.

**Unit and example tests**
- Gamepad detection and per-frame polling using a mocked `navigator.getGamepads` (2.1, 2.2).
- Gamepad disconnect fallback (2.6), respawn delay (3.5), disconnect removal and notification (3.4), attack phases (5.1), combo summary display (5.10), toppled rendering (6.8), connection-lost message after 5 s with fake timers (10.3), checksum every 60 frames (8.7), HUD elements (12.1 to 12.5), missing-feature message (1.4), and the stale-input correction request (8.6).
- Snapshot tests for HUD and renderer output on fixed states.

**Integration and smoke tests**
- Smoke: stage contains ground, at least two walls, and a platform (7.1); the collision shape is circle or ellipse (4.1); the main menu loads without plug-ins (1.2).
- Integration: a headless server plus N simulated WebSocket clients for 10 to 50 players, which verify the 256 kbit/s downstream cap (9.7), RTT measurement (10.2), the transport connection (10.1), and the 1-second disconnect notification (3.4), and which also include a multi-client desync test confirming that the checksums match under injected latency, jitter, and packet loss.
- Cross-browser: run the deterministic sim test vector (fixed seed, fixed inputs, expected final checksum) in Chrome, Firefox, and Edge through Playwright (1.1). The test also reports frame rate on a reference machine profile (1.3), with a manual check on the reference hardware.
