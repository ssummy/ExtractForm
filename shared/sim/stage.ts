import type { Fx, Vec2 } from '../types';
import type { Rect, SimConfig } from '../config';
import { toFx } from '../config';

/** Line segment in fixed-point world units. Ground is horizontal, walls are vertical. */
export interface Segment {
  x0: Fx;
  y0: Fx;
  x1: Fx;
  y1: Fx;
}

/** One-way platform: solid from above, passable from below (Req 7.3, 7.4). */
export interface Platform {
  y: Fx;
  x0: Fx;
  x1: Fx;
  oneWay: true;
}

export interface Stage {
  ground: Segment;
  walls: Segment[];
  platforms: Platform[];
  blast: Rect;
  spawnPoints: Vec2<Fx>[];
}

/** Maximum characters per match (Req 3.1). */
export const MAX_PLAYERS = 50;

const SPAWN_COLUMNS = 10;

/**
 * Generate `count` spawn points, each at least one character diameter apart
 * from every other (Req 3.6, 7.6). Points are laid out on a grid above the
 * ground, centered horizontally between the walls. Deterministic.
 *
 * The grid pitch is two diameters, so the minimum pairwise distance is 2 * charDiameter.
 */
export function generateSpawnPoints(
  stage: Pick<Stage, 'ground' | 'walls'>,
  count: number,
  cfg: Pick<SimConfig, 'charDiameter'>,
): Vec2<Fx>[] {
  const n = Math.max(0, Math.min(MAX_PLAYERS, Math.floor(count)));
  const pitch = (cfg.charDiameter * 2) | 0;
  const centerX = ((stage.ground.x0 + stage.ground.x1) / 2) | 0;
  const baseY = (stage.ground.y0 - pitch) | 0; // first row sits above the ground
  const out: Vec2<Fx>[] = [];
  for (let i = 0; i < n; i++) {
    const col = i % SPAWN_COLUMNS;
    const row = (i / SPAWN_COLUMNS) | 0;
    // Center the columns: offsets of (col - 4.5) * pitch, in integer arithmetic.
    const x = (centerX + (2 * col - (SPAWN_COLUMNS - 1)) * (pitch >> 1)) | 0;
    const y = (baseY - row * pitch) | 0;
    out.push({ x, y });
  }
  return out;
}

/** Build the default stage: ground, two walls, three one-way platforms, blast boundary, 50 spawns. */
export function createStage(cfg: Pick<SimConfig, 'charDiameter' | 'blastBounds'>): Stage {
  // y grows downward (gravity is added to vy).
  const ground: Segment = { x0: toFx(-1200), y0: toFx(400), x1: toFx(1200), y1: toFx(400) };
  const walls: Segment[] = [
    { x0: toFx(-1200), y0: toFx(-1000), x1: toFx(-1200), y1: toFx(400) },
    { x0: toFx(1200), y0: toFx(-1000), x1: toFx(1200), y1: toFx(400) },
  ];
  const platforms: Platform[] = [
    { y: toFx(250), x0: toFx(-800), x1: toFx(-400), oneWay: true },
    { y: toFx(250), x0: toFx(400), x1: toFx(800), oneWay: true },
    { y: toFx(100), x0: toFx(-200), x1: toFx(200), oneWay: true },
  ];
  const base = { ground, walls };
  return {
    ground,
    walls,
    platforms,
    blast: { ...cfg.blastBounds },
    spawnPoints: generateSpawnPoints(base, MAX_PLAYERS, cfg),
  };
}

/** True iff the position lies strictly outside the blast boundary (Req 7.5). */
export function isOutsideBlast(pos: Vec2<Fx>, blast: Rect): boolean {
  return pos.x < blast.x0 || pos.x > blast.x1 || pos.y < blast.y0 || pos.y > blast.y1;
}
