import type { Vector2Tuple, Vector3Tuple } from 'three';

/** three's own tuple types, read-only: CAD points are values, never mutated in place. */
export type Vec2 = Readonly<Vector2Tuple>;
export type Vec3 = Readonly<Vector3Tuple>;
/** A planar tri or quad face of a shell. */
export type ShellFace = readonly [Vec3, Vec3, Vec3] | readonly [Vec3, Vec3, Vec3, Vec3];
