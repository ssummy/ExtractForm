import type { SimConfig } from './config';
import type { CharacterShape } from './sim/state';

export interface CharacterType {
  /** Wire id sent in Join. */
  id: number;
  name: string;
  /** Body shape for a given config. Both bodies are `charDiameter` tall at rest. */
  shape(cfg: SimConfig): CharacterShape;
}

export const CHARACTER_TYPES: readonly CharacterType[] = [
  {
    id: 0,
    name: 'Ball',
    shape: (cfg) => ({ kind: 'circle', r: (cfg.charDiameter >> 1) | 0 }),
  },
  {
    // Tall oval: stands upright (physics rest angle 0), so its height equals the ball's diameter.
    id: 1,
    name: 'Oval',
    shape: (cfg) => ({ kind: 'ellipse', rx: ((cfg.charDiameter * 7) / 20) | 0, ry: (cfg.charDiameter >> 1) | 0 }),
  },
];

/** The ball is the original default character; the oval is the new default in the selection screen. */
export const DEFAULT_CHARACTER_ID = 1;

/** Shape for a character id; unknown ids fall back to the ball. */
export function shapeForCharacter(id: number | undefined, cfg: SimConfig): CharacterShape {
  const t = CHARACTER_TYPES.find((c) => c.id === id) ?? CHARACTER_TYPES[0]!;
  return t.shape(cfg);
}
