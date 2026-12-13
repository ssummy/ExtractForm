import { FX_ONE } from '@bpf/shared';
import type { Character, SimState } from '@bpf/shared';

/** How long a combo-end summary stays on screen (ms). */
export const COMBO_SUMMARY_MS = 2000;
/** How long a kill feed entry stays on screen (ms). */
export const KILL_FEED_MS = 5000;
/** Maximum simultaneous kill feed entries. */
export const KILL_FEED_MAX = 5;

export interface KillFeedEntry {
  killerName: string | null;
  victimName: string;
  /** Wall-clock time (ms) at which the entry was created. */
  atMs: number;
}

export interface ComboSummary {
  hits: number;
  /** Total damage as a plain number. */
  totalDamage: number;
  atMs: number;
}

export interface HudView {
  /** Local character Balance and damage as plain numbers; null when no local character exists. */
  balance: number | null;
  damage: number | null;
  /** Current combo hit count while a combo is in progress (Req 12.5); 0 otherwise. */
  comboHits: number;
  /** Summary of the most recently ended combo, while still fresh (Req 5.10). */
  comboSummary: ComboSummary | null;
  killFeed: KillFeedEntry[];
  /** Round-trip latency in ms, or null when not yet measured (Req 10.2). */
  rttMs: number | null;
}

/** Converts Q16.16 to a number. */
const fxToNumber = (v: number): number => v / FX_ONE;

/**
 * Tracks HUD data derived from successive sim states.
 * Pure data; drawing is done by `drawHud` against a minimal 2D context.
 */
export class Hud {
  private prev: SimState | null = null;
  private summary: ComboSummary | null = null;
  private feed: KillFeedEntry[] = [];
  private rtt: number | null = null;
  private view: HudView = { balance: null, damage: null, comboHits: 0, comboSummary: null, killFeed: [], rttMs: null };

  constructor(private readonly localId: number) {}

  setRtt(ms: number | null): void {
    this.rtt = ms;
  }

  /**
   * Feed the latest state. `isOnScreen` tells whether a character is inside the camera view;
   * eliminations of off-screen characters go to the kill feed (Req 12.4).
   */
  update(state: SimState, nowMs: number, isOnScreen: (c: Character) => boolean): void {
    const prev = this.prev;
    if (prev) {
      const prevById = new Map<number, Character>();
      for (const c of prev.characters) prevById.set(c.id, c);
      const byId = new Map<number, Character>();
      for (const c of state.characters) byId.set(c.id, c);

      for (const c of state.characters) {
        const p = prevById.get(c.id);
        if (!p) continue;
        if (c.id === this.localId && p.combo && !c.combo && p.combo.hits > 0) {
          this.summary = { hits: p.combo.hits, totalDamage: fxToNumber(p.combo.totalDamage), atMs: nowMs };
        }
        if (p.mode !== 'Dead' && c.mode === 'Dead' && !isOnScreen(c)) {
          const killerId = p.combo?.attackerId ?? c.combo?.attackerId ?? null;
          const killer = killerId === null ? undefined : (byId.get(killerId) ?? prevById.get(killerId));
          this.feed.push({ killerName: killer?.name ?? null, victimName: c.name, atMs: nowMs });
        }
      }
    }
    this.prev = state;

    this.feed = this.feed.filter((e) => nowMs - e.atMs < KILL_FEED_MS).slice(-KILL_FEED_MAX);
    if (this.summary && nowMs - this.summary.atMs >= COMBO_SUMMARY_MS) this.summary = null;

    const local = state.characters.find((c) => c.id === this.localId);
    this.view = {
      balance: local ? fxToNumber(local.balance) : null,
      damage: local ? fxToNumber(local.damage) : null,
      comboHits: local?.combo ? local.combo.hits : 0,
      comboSummary: this.summary,
      killFeed: this.feed.slice(),
      rttMs: this.rtt,
    };
  }

  getView(): HudView {
    return { ...this.view, rttMs: this.rtt };
  }
}

/** Subset of CanvasRenderingContext2D used by the HUD. */
export interface HudContext {
  fillStyle: string | CanvasGradient | CanvasPattern;
  font: string;
  textAlign: CanvasTextAlign;
  fillText(text: string, x: number, y: number): void;
}

/** Returns the HUD text lines (useful for tests and snapshotting). */
export function hudLines(view: HudView): { left: string[]; right: string[]; center: string[] } {
  const left: string[] = [];
  if (view.balance !== null) left.push(`Balance: ${view.balance.toFixed(1)}`);
  if (view.damage !== null) left.push(`Damage: ${view.damage.toFixed(1)}%`);
  if (view.comboHits > 0) left.push(`Combo: ${view.comboHits} hits`);

  const center: string[] = [];
  if (view.comboSummary) {
    center.push(`${view.comboSummary.hits} hit combo! ${view.comboSummary.totalDamage.toFixed(1)} damage`);
  }

  const right: string[] = [view.rttMs === null ? 'Ping: --' : `Ping: ${Math.round(view.rttMs)} ms`];
  for (const e of view.killFeed) {
    right.push(e.killerName === null ? `${e.victimName} was eliminated` : `${e.killerName} eliminated ${e.victimName}`);
  }
  return { left, right, center };
}

/** Draws the HUD onto a 2D context of the given pixel size. */
export function drawHud(ctx: HudContext, view: HudView, width: number, _height: number): void {
  const lines = hudLines(view);
  ctx.fillStyle = '#fff';
  ctx.font = '16px sans-serif';
  ctx.textAlign = 'left';
  lines.left.forEach((t, i) => ctx.fillText(t, 12, 24 + i * 20));
  ctx.textAlign = 'right';
  lines.right.forEach((t, i) => ctx.fillText(t, width - 12, 24 + i * 20));
  ctx.textAlign = 'center';
  lines.center.forEach((t, i) => ctx.fillText(t, width / 2, 48 + i * 20));
}
