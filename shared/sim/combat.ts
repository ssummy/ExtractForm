import type { Fx } from '../types';
import type { SimConfig } from '../config';
import { FX_ONE, toFx } from '../config';
import { abs, add, cos, div, mul, neg, sin, sqrt, sub } from '../fixed';
import type { AttackPhase, Character, InputFrame, SimState } from './state';
import { BTN_ATTACK, BTN_JUMP, BTN_SHIELD, NEUTRAL_INPUT } from './state';
import { cloneCharacter, boundingRadius, support } from './physics';

/**
 * Combat_System, part 1 (Req 5.1, 5.2, 5.3, 5.11).
 *
 * Attack phases, hitbox overlap, damage, hitstun, knockback, shield scaling and
 * blocking of attacks and jumps during hitstun, plus balance and knockdown (Req 6).
 *
 * Conventions:
 * - `stepCombat` is pure and returns cloned characters. It does not advance `frame`
 *   and does not update `lastInput` (the caller does that after all phases).
 * - `inputs[i]` belongs to `state.characters[i]`; a missing entry is neutral.
 * - `attack.frame` counts frames elapsed inside the current phase, starting at 0.
 * - Facing: sign of this frame's `moveX`, else of the previous `moveX`, else of
 *   horizontal velocity, else right (+1).
 * - An attack starts on the rising edge of the attack input while Idle.
 * - An attack connects at most once: when its hitbox hits at least one target the
 *   attacker moves straight to recovery. A hit lands on every overlapping target
 *   in the same frame.
 * - A shielded hit applies scaled damage and knockback but no hitstun.
 * - Hitstun frame counting is done here (hitstun ends back in Idle).
 */

export interface AttackParams {
  startupFrames: number;
  activeFrames: number;
  recoveryFrames: number;
  /** Distance from the attacker center to the hitbox center, in the facing direction. */
  hitboxOffset: Fx;
  hitboxRadius: Fx;
  /** Damage percent added to the target. */
  damage: Fx;
  /** Hitstun frames applied by an unshielded hit. */
  hitstunFrames: number;
  /** Horizontal launch speed in the facing direction. */
  knockbackX: Fx;
  /** Upward launch speed (applied as negative vy). */
  knockbackY: Fx;
  /** Extra knockback fraction per damage percent already on the target. */
  knockbackGrowth: Fx;
  /** Balance lost by any hit before strength and offset terms (Req 6.2). */
  balanceBase: Fx;
  /** Balance lost per damage point of hit strength. */
  balanceStrengthFactor: Fx;
  /** Balance lost per pixel between the hit point and the target body center. */
  balanceOffsetFactor: Fx;
}

export const BALANCE_MAX: Fx = toFx(100);
/** Balance after recovering from Knockdown (Req 6.6). */
export const BALANCE_RECOVERED: Fx = toFx(50);

export const DEFAULT_ATTACK_PARAMS: Readonly<AttackParams> = Object.freeze({
  startupFrames: 6,
  activeFrames: 4,
  recoveryFrames: 14,
  hitboxOffset: toFx(28),
  hitboxRadius: toFx(16),
  damage: toFx(6),
  hitstunFrames: 24,
  knockbackX: toFx(6),
  knockbackY: toFx(7),
  knockbackGrowth: toFx(0.01),
  balanceBase: toFx(10),
  balanceStrengthFactor: toFx(1.5),
  balanceOffsetFactor: toFx(0.5),
});

const isTargetable = (c: Character): boolean => c.mode !== 'Dead' && c.mode !== 'Respawning';

function phaseLength(phase: AttackPhase, p: AttackParams): number {
  return phase === 'startup' ? p.startupFrames : phase === 'active' ? p.activeFrames : p.recoveryFrames;
}

/** Resolve phase overflow (skipping zero-length phases). Ends the attack after recovery. */
function normalizeAttack(c: Character, p: AttackParams): void {
  const a = c.attack;
  if (!a) return;
  for (;;) {
    if (a.frame < phaseLength(a.phase, p)) return;
    if (a.phase === 'recovery') {
      c.attack = null;
      c.mode = 'Idle';
      return;
    }
    a.phase = a.phase === 'startup' ? 'active' : 'recovery';
    a.frame = 0;
  }
}

function facing(c: Character, input: InputFrame): number {
  if (input.moveX !== 0) return input.moveX > 0 ? 1 : -1;
  if (c.lastInput.moveX !== 0) return c.lastInput.moveX > 0 ? 1 : -1;
  if (c.vel.x !== 0) return c.vel.x > 0 ? 1 : -1;
  return 1;
}

/**
 * Remove the jump and attack buttons from characters in Hitstun (Req 5.3).
 * Intended to be applied to inputs before the physics phase.
 */
export function filterInputs(state: SimState, inputs: readonly InputFrame[]): InputFrame[] {
  return state.characters.map((c, i) => {
    const input = inputs[i] ?? NEUTRAL_INPUT;
    // Knockdown prevents moving, jumping, and attacking (Req 6.5).
    if (c.mode === 'Knockdown') return { buttons: 0, moveX: 0, moveY: 0 };
    if (c.mode !== 'Hitstun') return { ...input };
    return { ...input, buttons: input.buttons & ~(BTN_JUMP | BTN_ATTACK) };
  });
}

/** True when a circle hitbox overlaps the target body (circle or ellipse). */
export function hitboxOverlapsBody(cx: Fx, cy: Fx, radius: Fx, t: Character): boolean {
  const dx = sub(cx, t.pos.x);
  const dy = sub(cy, t.pos.y);
  const bound = add(boundingRadius(t), radius);
  if (abs(dx) > bound || abs(dy) > bound) return false;
  const dist = sqrt(add(mul(dx, dx), mul(dy, dy)));
  if (dist === 0) return true;
  const nx = div(dx, dist);
  const ny = div(dy, dist);
  // Target support distance along the direction toward the hitbox.
  const reach = add(support(t, nx, ny, cos(t.angle), sin(t.angle)), radius);
  return dist <= reach;
}

/** Reported when a combo ends (Req 5.10). */
export interface ComboSummary {
  characterId: number;
  hits: number;
  totalDamage: Fx;
}

/**
 * Hitstun frames for the n-th hit of a combo (n >= 1): base * hitstunScale^(n-1),
 * rounded down in integer arithmetic, at least 1 frame (Req 5.8).
 */
export function scaledHitstun(base: number, hitNumber: number, hitstunScale: Fx): number {
  let s: Fx = FX_ONE;
  for (let k = 1; k < hitNumber; k++) s = mul(s, hitstunScale);
  const frames = Math.floor((base * s) / FX_ONE);
  return frames < 1 ? 1 : frames;
}

function endCombo(c: Character, events: ComboSummary[] | undefined): void {
  if (c.combo && events) {
    events.push({ characterId: c.id, hits: c.combo.hits, totalDamage: c.combo.totalDamage });
  }
  c.combo = null;
  c.juggle = false;
}

function applyHit(
  target: Character,
  attackerId: number,
  dir: number,
  hitX: Fx,
  hitY: Fx,
  cfg: SimConfig,
  p: AttackParams,
  events: ComboSummary[] | undefined,
): void {
  // An earlier hit this frame may have capped the combo and granted invulnerability.
  if (target.invulnFrames > 0) return;
  const shielded = target.shielding;
  const scale = shielded ? cfg.shieldFactor : FX_ONE;
  const growth = add(FX_ONE, mul(target.damage, p.knockbackGrowth));
  const dealt = mul(p.damage, scale);

  target.damage = add(target.damage, dealt);

  // Balance loss grows with hit strength and with the offset between the hit point
  // and the body center (Req 6.2). Applies to hits during Knockdown too (Req 6.7).
  const ox = sub(hitX, target.pos.x);
  const oy = sub(hitY, target.pos.y);
  const offset = sqrt(add(mul(ox, ox), mul(oy, oy)));
  const rawLoss = add(
    p.balanceBase,
    add(mul(p.damage, p.balanceStrengthFactor), mul(offset, p.balanceOffsetFactor)),
  );
  const loss = mul(rawLoss, scale);
  target.balance = target.balance > loss ? sub(target.balance, loss) : 0;

  const kbX = mul(mul(p.knockbackX, growth), scale);
  const kbY = mul(mul(p.knockbackY, growth), scale);
  target.vel.x = dir > 0 ? kbX : neg(kbX);
  target.vel.y = neg(kbY);
  if (target.vel.y < 0) target.grounded = false;

  if (!shielded && target.mode !== 'Knockdown') {
    // Combo tracking: a hit on a target in Hitstun extends its combo (Req 5.5, 5.7);
    // otherwise a new combo starts.
    if (!target.combo) {
      target.combo = { hits: 0, totalDamage: 0, attackerId };
    }
    target.combo.hits += 1;
    target.combo.totalDamage = add(target.combo.totalDamage, dealt);

    target.mode = 'Hitstun';
    target.hitstunFrames = scaledHitstun(p.hitstunFrames, target.combo.hits, cfg.hitstunScale);
    target.attack = null;
    target.shielding = false;
    // Launched into the air: Juggle state (Req 5.4).
    target.juggle = target.vel.y < 0;

    // Combo cap: end the combo and grant invulnerability (Req 5.9).
    if (target.combo.hits >= cfg.maxComboHits) {
      endCombo(target, events);
      target.invulnFrames = cfg.invulnFrames;
    }

    // Balance reached 0: topple into Knockdown (Req 6.4). The combo ends because
    // the target is no longer in hitstun (Req 5.5).
    if (target.balance <= 0) {
      target.balance = 0;
      target.mode = 'Knockdown';
      target.knockdownFrames = cfg.knockdownFrames;
      target.hitstunFrames = 0;
      target.juggle = false;
      endCombo(target, events);
    }
  }
}

/** Advance the combat phase by one frame. Pure; returns a new state. */
export function stepCombat(
  state: SimState,
  inputs: readonly InputFrame[],
  cfg: SimConfig,
  params: AttackParams = DEFAULT_ATTACK_PARAMS,
  events?: ComboSummary[],
): SimState {
  const chars = state.characters.map(cloneCharacter);
  const ins = filterInputs(state, inputs);

  // 1. Timers: hitstun countdown (back to Idle at zero) and invulnerability.
  for (const c of chars) {
    if (c.invulnFrames > 0) c.invulnFrames -= 1;
    if (c.mode === 'Hitstun') {
      if (c.hitstunFrames > 0) c.hitstunFrames -= 1;
      if (c.hitstunFrames === 0) {
        c.mode = 'Idle';
        endCombo(c, events);
      }
    } else if (c.mode === 'Knockdown') {
      // Knockdown lasts a fixed duration, even if hit again (Req 6.6, 6.7).
      if (c.knockdownFrames > 0) c.knockdownFrames -= 1;
      if (c.knockdownFrames === 0) {
        c.mode = 'Idle';
        c.balance = BALANCE_RECOVERED;
      }
    } else if (c.balance < BALANCE_MAX) {
      // Regeneration while not in Hitstun or Knockdown (Req 6.3).
      const next = add(c.balance, cfg.balanceRegenRate);
      c.balance = next > BALANCE_MAX ? BALANCE_MAX : next;
    }
  }

  // 2. Advance running attacks.
  for (const c of chars) {
    if (c.mode === 'Attack' && c.attack) {
      c.attack.frame += 1;
      normalizeAttack(c, params);
    } else if (c.mode !== 'Attack' && c.attack) {
      c.attack = null;
    }
  }

  // 3. Start new attacks (rising edge of the attack input while Idle).
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i]!;
    const pressed = (ins[i]!.buttons & BTN_ATTACK) !== 0 && (c.lastInput.buttons & BTN_ATTACK) === 0;
    if (c.mode === 'Idle' && pressed) {
      c.mode = 'Attack';
      c.attack = { phase: 'startup', frame: 0 };
      c.shielding = false;
      normalizeAttack(c, params);
    }
  }

  // 4. Shield state.
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i]!;
    c.shielding = c.mode === 'Idle' && (ins[i]!.buttons & BTN_SHIELD) !== 0;
  }

  // 5. Find hits from the pre-hit state so results do not depend on character order.
  const hits: { a: number; t: number; dir: number; cx: Fx; cy: Fx }[] = [];
  for (let i = 0; i < chars.length; i++) {
    const a = chars[i]!;
    if (a.mode !== 'Attack' || !a.attack || a.attack.phase !== 'active') continue;
    const dir = facing(a, ins[i]!);
    const cx = add(a.pos.x, dir > 0 ? params.hitboxOffset : neg(params.hitboxOffset));
    const cy = a.pos.y;
    for (let j = 0; j < chars.length; j++) {
      if (j === i) continue;
      const t = chars[j]!;
      if (!isTargetable(t) || t.invulnFrames > 0) continue;
      if (hitboxOverlapsBody(cx, cy, params.hitboxRadius, t)) hits.push({ a: i, t: j, dir, cx, cy });
    }
  }

  // 6. Apply hits, then send successful attackers to recovery.
  const connected = new Set<number>();
  for (const h of hits) {
    applyHit(chars[h.t]!, chars[h.a]!.id, h.dir, h.cx, h.cy, cfg, params, events);
    connected.add(h.a);
  }
  for (const i of connected) {
    const a = chars[i]!;
    if (a.mode === 'Attack' && a.attack) {
      a.attack.phase = 'recovery';
      a.attack.frame = 0;
      normalizeAttack(a, params);
    }
  }

  return { frame: state.frame, characters: chars, rngSeed: state.rngSeed };
}
