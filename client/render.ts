import type { Character, Fx, Rect } from '@bpf/shared';
import { DEFAULT_SIM_CONFIG, fromFx } from '@bpf/shared';
import type { SimState } from '@bpf/shared';
import type { Stage } from '../shared/sim/stage';
import { hipPosition, isDrawSuction } from '../shared/sim/locomotion';

/** World-space (plain number) camera view centered on a point (Req 12.1). */
export interface Camera {
  cx: number;
  cy: number;
  /** Half the visible world width / height. */
  halfW: number;
  halfH: number;
}

/** Position override in Fx (e.g. interpolated Far characters). */
export interface PosOverride {
  x: Fx;
  y: Fx;
}

/** Camera centered on a world position; `viewW`/`viewH` are the visible world extents. */
export function cameraOn(x: number, y: number, viewW: number, viewH: number): Camera {
  return { cx: x, cy: y, halfW: viewW / 2, halfH: viewH / 2 };
}

/**
 * True iff the point lies inside the camera view expanded by `margin` on every
 * side (Req 12.6). Edges are inclusive.
 */
export function isVisible(cam: Camera, x: number, y: number, margin: number): boolean {
  return (
    Math.abs(x - cam.cx) <= cam.halfW + margin &&
    Math.abs(y - cam.cy) <= cam.halfH + margin
  );
}

/** Characters whose position lies in the view plus a margin of one Character diameter (Req 12.6). */
export function cullCharacters(
  chars: readonly Character[],
  cam: Camera,
  diameter: number = fromFx(DEFAULT_SIM_CONFIG.charDiameter),
  overrides?: ReadonlyMap<number, PosOverride>,
): Character[] {
  return chars.filter((c) => {
    const p = overrides?.get(c.id) ?? c.pos;
    return isVisible(cam, fromFx(p.x), fromFx(p.y), diameter);
  });
}

export interface BodyPose {
  rx: number;
  ry: number;
  /** Radians, canvas orientation. */
  rotation: number;
  toppled: boolean;
}

/** Body radii and rotation; a Knockdown character is rotated a quarter turn onto its side (Req 6.8). */
export function bodyPose(c: Character): BodyPose {
  const rx = c.shape.kind === 'circle' ? fromFx(c.shape.r) : fromFx(c.shape.rx);
  const ry = c.shape.kind === 'circle' ? fromFx(c.shape.r) : fromFx(c.shape.ry);
  const toppled = c.mode === 'Knockdown';
  return { rx, ry, rotation: fromFx(c.angle) + (toppled ? Math.PI / 2 : 0), toppled };
}

export interface FootPose {
  x: number;
  y: number;
  planted: boolean;
  /** True while the Foot pulls the body in a step (the Front_Leg during a Draw). */
  suction: boolean;
  /** Hip (top of the Leg) on the body, in display units. */
  hipX: number;
  hipY: number;
}

export interface LegPose {
  legA: FootPose;
  legB: FootPose;
}

/**
 * Foot positions in display units, read from `c.legs`. `at` shifts the feet by the
 * difference between a display position override and the sim position, so Legs follow
 * an interpolated body.
 */
export function legPose(c: Character, at?: PosOverride): LegPose {
  const dx = at ? fromFx(at.x) - fromFx(c.pos.x) : 0;
  const dy = at ? fromFx(at.y) - fromFx(c.pos.y) : 0;
  const foot = (l: Character['legs']['legA']): FootPose => {
    const hip = hipPosition(c, l.side);
    return {
      x: fromFx(l.footX) + dx,
      y: fromFx(l.footY) + dy,
      planted: l.phase === 'Planted',
      suction: isDrawSuction(c.legs, l.side),
      hipX: fromFx(hip.x) + dx,
      hipY: fromFx(hip.y) + dy,
    };
  };
  return { legA: foot(c.legs.legA), legB: foot(c.legs.legB) };
}

/** Subset of CanvasRenderingContext2D used by the renderer. */
export interface Ctx2D {
  save(): void;
  restore(): void;
  translate(x: number, y: number): void;
  rotate(a: number): void;
  scale(x: number, y: number): void;
  beginPath(): void;
  ellipse(x: number, y: number, rx: number, ry: number, rot: number, a0: number, a1: number): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  fill(): void;
  stroke(): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  strokeRect(x: number, y: number, w: number, h: number): void;
  fillText(text: string, x: number, y: number): void;
  clearRect(x: number, y: number, w: number, h: number): void;
  fillStyle: string | CanvasGradient | CanvasPattern;
  strokeStyle: string | CanvasGradient | CanvasPattern;
  lineWidth: number;
  font: string;
  textAlign: CanvasTextAlign;
}

export interface RendererOptions {
  /** Pixels per world unit. */
  scale?: number;
  /** Character diameter in world units, used as the cull margin. */
  diameter?: number;
}

export interface RenderInput {
  state: SimState;
  localId: number;
  stage?: Stage;
  /** Display positions replacing sim positions (interpolated Far characters). */
  overrides?: ReadonlyMap<number, PosOverride>;
}

const TAU = Math.PI * 2;

/** Canvas 2D renderer: camera on the local character, culling, name labels, toppled bodies. */
export class Renderer {
  private readonly scale: number;
  private readonly diameter: number;
  /** Ids drawn in the last `render` call (useful for tests/diagnostics). */
  lastDrawn: number[] = [];

  constructor(
    private readonly ctx: Ctx2D,
    private width: number,
    private height: number,
    opts: RendererOptions = {},
  ) {
    this.scale = opts.scale ?? 1;
    this.diameter = opts.diameter ?? fromFx(DEFAULT_SIM_CONFIG.charDiameter);
  }

  resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
  }

  /** Current camera for a local character position; falls back to the origin if absent. */
  camera(input: RenderInput): Camera {
    const local = input.state.characters.find((c) => c.id === input.localId);
    const p = local ? (input.overrides?.get(local.id) ?? local.pos) : { x: 0, y: 0 };
    return cameraOn(fromFx(p.x), fromFx(p.y), this.width / this.scale, this.height / this.scale);
  }

  render(input: RenderInput): void {
    const { ctx } = this;
    const cam = this.camera(input);
    ctx.clearRect(0, 0, this.width, this.height);
    ctx.save();
    ctx.translate(this.width / 2, this.height / 2);
    ctx.scale(this.scale, this.scale);
    ctx.translate(-cam.cx, -cam.cy);

    if (input.stage) this.drawStage(input.stage);

    const visible = cullCharacters(input.state.characters, cam, this.diameter, input.overrides);
    this.lastDrawn = visible.map((c) => c.id);
    for (const c of visible) this.drawCharacter(c, c.id === input.localId, input.overrides?.get(c.id));
    ctx.restore();
  }

  private drawStage(stage: Stage): void {
    const { ctx } = this;
    ctx.strokeStyle = '#888';
    ctx.lineWidth = 2 / this.scale;
    const seg = (x0: Fx, y0: Fx, x1: Fx, y1: Fx): void => {
      ctx.beginPath();
      ctx.moveTo(fromFx(x0), fromFx(y0));
      ctx.lineTo(fromFx(x1), fromFx(y1));
      ctx.stroke();
    };
    seg(stage.ground.x0, stage.ground.y0, stage.ground.x1, stage.ground.y1);
    for (const w of stage.walls) seg(w.x0, w.y0, w.x1, w.y1);
    for (const p of stage.platforms) seg(p.x0, p.y, p.x1, p.y);
    const b: Rect = stage.blast;
    ctx.strokeStyle = '#a33';
    ctx.strokeRect(fromFx(b.x0), fromFx(b.y0), fromFx(b.x1 - b.x0), fromFx(b.y1 - b.y0));
  }

  /** Legs and Feet, drawn in world space from each Hip to its Foot. Visual only. */
  private drawLegs(c: Character, at?: PosOverride): void {
    const { ctx } = this;
    const pose = legPose(c, at);
    const knockdown = c.mode === 'Knockdown';
    const footR = 4 / this.scale;
    for (const f of [pose.legA, pose.legB]) {
      ctx.strokeStyle = '#555';
      ctx.lineWidth = 2 / this.scale;
      ctx.beginPath();
      ctx.moveTo(f.hipX, f.hipY);
      ctx.lineTo(f.x, f.y);
      ctx.stroke();

      // Knockdown: no Planted tint or indicator; Legs drawn from Leg_State only.
      const planted = f.planted && !knockdown;
      // Suction (the Front_Leg pulling in a step) is magenta, other Planted Feet green.
      ctx.fillStyle = knockdown ? '#999' : planted && f.suction ? '#d3c' : planted ? '#3c3' : '#ddd';
      ctx.beginPath();
      ctx.ellipse(f.x, f.y, footR, footR, 0, 0, TAU);
      ctx.fill();
      if (planted) {
        ctx.strokeStyle = '#141';
        ctx.lineWidth = 2 / this.scale;
        ctx.beginPath();
        ctx.moveTo(f.x - footR * 1.5, f.y + footR);
        ctx.lineTo(f.x + footR * 1.5, f.y + footR);
        ctx.stroke();
      }
    }
  }

  private drawCharacter(c: Character, local: boolean, at?: PosOverride): void {
    const { ctx } = this;
    const pos = at ?? c.pos;
    const x = fromFx(pos.x);
    const y = fromFx(pos.y);
    const pose = bodyPose(c);

    this.drawLegs(c, at);

    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(pose.rotation);
    ctx.fillStyle = local ? '#4af' : '#fa4';
    ctx.beginPath();
    ctx.ellipse(0, 0, pose.rx, pose.ry, 0, 0, TAU);
    ctx.fill();
    // Orientation marker so rotation (and the toppled pose) is visible on round bodies.
    ctx.strokeStyle = '#222';
    ctx.lineWidth = 2 / this.scale;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, -pose.ry);
    ctx.stroke();
    ctx.restore();

    // Name label (Req 12.2), drawn unrotated above the body.
    ctx.fillStyle = '#fff';
    ctx.font = `${12 / this.scale}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.fillText(c.name, x, y - Math.max(pose.rx, pose.ry) - 4 / this.scale);
  }
}
