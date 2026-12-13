/** Unsigned 8-bit integer (0..255). */
export type u8 = number;
/** Unsigned 16-bit integer (0..65535). */
export type u16 = number;
/** Unsigned 32-bit integer (0..4294967295). */
export type u32 = number;
/** Signed 8-bit integer (-128..127). */
export type i8 = number;

/** Q16.16 fixed-point scalar stored in an Int32. */
export type Fx = number;

/** 2D vector. Defaults to fixed-point components. */
export interface Vec2<T = Fx> {
  x: T;
  y: T;
}
