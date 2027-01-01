// The metric realization of the C12 lattice that every house shares: its dimensions, the clamp an opening
// keeps inside its bay, and the physics constants of imported houses. The pieces themselves are drawn
// as khr3 CAD schemas in c12Document.ts.
import { SIDE_METERS, STORY_METERS } from '@khr3/c12';
import { DEFAULT_WALL_OPENING, type WallOpeningSpec } from './houseSchema.ts';

export const defaultBuildingDimensions = Object.freeze({
  bayWidthM: Number(SIDE_METERS),
  storyHeightM: Number(STORY_METERS),
  foundationDepthM: 0.22,
  rimWidthM: 0.11,
});
export type BuildingDimensions = Record<keyof typeof defaultBuildingDimensions, number>;

/** Each graph owns one metric realization of the exact C12 lattice. */
export function buildingKit(dimensions: Partial<BuildingDimensions> = {}) {
  const metrics = { ...defaultBuildingDimensions, ...dimensions };
  for (const key of Object.keys(defaultBuildingDimensions) as (keyof BuildingDimensions)[]) {
    const ratio = metrics[key] / defaultBuildingDimensions[key];
    if (!(ratio >= 0.75 && ratio <= 1.25)) throw new RangeError('Invalid building dimension ' + key);
  }
  const { bayWidthM: S, storyHeightM: H, foundationDepthM: depth } = metrics;
  const STAIR_WIDTH_M = S * 0.45;
  const STAIR_RUN_M = S - 0.3;
  const C12_PHYSICS_SPEC = Object.freeze({
    paperColliderThicknessM: 0.08,
    foundationDepthM: depth,
    floorDepthM: 0.14,
    surface: Object.freeze({ friction: 0.68, restitution: 0.05 }),
    stairs: Object.freeze({
      stepsCount: 12,
      widthM: STAIR_WIDTH_M,
      offsetXM: -0.68 * S / SIDE_METERS,
      runM: STAIR_RUN_M,
      landingWidthM: S - STAIR_WIDTH_M - 0.2,
      landingOffsetXM: 0.72 * S / SIDE_METERS,
      rampThicknessM: 0.09,
      rampLengthM: Math.hypot(STAIR_RUN_M, H),
      rampCenterYM: H * 0.5,
      rampSlopeRad: -Math.atan2(H, STAIR_RUN_M),
    }),
  });

  function clampWallOpening(raw?: Partial<WallOpeningSpec> & { panelMode?: string }): WallOpeningSpec {
    const base = { ...DEFAULT_WALL_OPENING, ...raw };
    const widthM = Number(Math.min(S - 0.36, Math.max(0.35, base.widthM)).toFixed(3));
    const sillM = Number(Math.min(H - 0.65, Math.max(0, base.sillM)).toFixed(3));
    const heightM = Number(Math.min(H - 0.14 - sillM, Math.max(0.35, base.heightM)).toFixed(3));
    const rawMode = String(base.panelMode);
    const panelMode: WallOpeningSpec['panelMode'] =
      rawMode === 'sliding-up'
        ? sillM > 0.25 ? 'sash' : 'overhead'
        : rawMode === 'overhead' || rawMode === 'sash' || rawMode === 'casement' || rawMode === 'open'
          ? rawMode
          : 'hinged';
    return { widthM, heightM, sillM, panelMode };
  }

  return { metrics, ROOF_RIDGE_M: H * 0.5, FOUNDATION_PLINTH_DEPTH_M: depth, C12_PHYSICS_SPEC, clampWallOpening };
}

export const { ROOF_RIDGE_M, FOUNDATION_PLINTH_DEPTH_M, C12_PHYSICS_SPEC, clampWallOpening } = buildingKit();
