import type { Handedness, HandGrip, KolmoParams } from './types.ts';

export interface MeleePreset {
  id: string;
  label: string;
  handedness: Handedness;
  params: KolmoParams;
}

const BASE_PARAMS: KolmoParams = {
  kind: 'short_sword',
  pommelStyle: 'disk',
  pommelSize: 0.03,
  gripLength: 0.17,
  gripRadius: 0.02,
  gripRibs: 6,
  gripSides: 12,
  guardStyle: 'cross',
  guardWidth: 0.14,
  guardHeight: 0.018,
  guardDepth: 0.035,
  bladeStyle: 'slab_broadsword',
  bladeLength: 0.62,
  bladeWidth: 0.065,
  bladeThickness: 0.016,
  bladeBevel: 0.014,
  bladeTaper: 0.42,
  bladeCurve: 0,
  tipLength: 0.11,
  bladeSegments: 6,
  shaftLength: 0.45,
  maceRadius: 0.105,
  spikeLength: 0.055,
  saberColor: '#55e6f5',
  saberIgnited: true,
  chainsawLinks: 30,
};

function preset(
  id: string,
  label: string,
  handedness: Handedness,
  kind: KolmoParams['kind'],
  overrides: Partial<KolmoParams> = {},
): MeleePreset {
  return { id, label, handedness, params: { ...BASE_PARAMS, kind, ...overrides } };
}

export const MELEE_PRESETS: MeleePreset[] = [
  preset('short_sword', 'Short Sword', '1H', 'short_sword'),
  preset('long_sword', 'Long Sword', '1H', 'long_sword', {
    gripLength: 0.22,
    bladeLength: 0.94,
    bladeWidth: 0.072,
    bladeSegments: 8,
    pommelStyle: 'ring',
  }),
  preset('heavy_sword', 'Heavy Two-Hander', '2H', 'heavy_sword', {
    gripLength: 0.32,
    gripRadius: 0.023,
    gripRibs: 9,
    guardWidth: 0.2,
    bladeLength: 1.24,
    bladeWidth: 0.115,
    bladeThickness: 0.024,
    bladeBevel: 0.025,
    bladeTaper: 0.72,
    bladeSegments: 8,
    pommelStyle: 'ring',
    pommelSize: 0.038,
  }),
  preset('scimitar', 'Curve Scimitar', '1H', 'scimitar', {
    bladeStyle: 'scimitar',
    bladeLength: 0.8,
    bladeWidth: 0.078,
    bladeThickness: 0.014,
    bladeCurve: 0.19,
    bladeTaper: 0.55,
    bladeSegments: 10,
    tipLength: 0.14,
  }),
  preset('dagger', 'Compact Dagger', '1H', 'dagger', {
    bladeStyle: 'dagger',
    gripLength: 0.125,
    gripRadius: 0.017,
    guardStyle: 'slab',
    guardWidth: 0.09,
    bladeLength: 0.29,
    bladeWidth: 0.042,
    bladeThickness: 0.012,
    bladeTaper: 0.25,
    tipLength: 0.085,
    bladeSegments: 5,
    pommelStyle: 'ball',
    pommelSize: 0.025,
  }),
  preset('spear', 'Long Spear', '2H', 'spear', {
    guardStyle: 'none',
    pommelStyle: 'disk',
    pommelSize: 0.018,
    gripLength: 0.25,
    gripRadius: 0.016,
    gripRibs: 5,
    shaftLength: 1.2,
    bladeLength: 0.28,
    bladeWidth: 0.085,
    bladeThickness: 0.018,
    bladeTaper: 0.3,
    bladeSegments: 4,
  }),
  preset('cane', 'Hook Cane', '1H', 'cane', {
    guardStyle: 'none',
    pommelStyle: 'none',
    gripLength: 0.15,
    gripRadius: 0.018,
    gripRibs: 0,
    bladeLength: 0.82,
    bladeCurve: 0.075,
  }),
  preset('crowbar', 'Wrecking Crowbar', '1H', 'crowbar', {
    bladeStyle: 'crowbar',
    guardStyle: 'none',
    pommelStyle: 'hook',
    pommelSize: 0.028,
    gripLength: 0.25,
    gripRadius: 0.016,
    gripRibs: 0,
    gripSides: 8,
    bladeLength: 0.46,
    bladeThickness: 0.018,
  }),
  preset('tire_iron', 'Tire Iron', '1H', 'tire_iron', {
    guardStyle: 'none',
    pommelStyle: 'none',
    gripLength: 0.2,
    gripRadius: 0.018,
    gripRibs: 3,
    gripSides: 8,
    bladeLength: 0.38,
  }),
  preset('mace', 'Twenty-Spike Mace', '1H', 'mace', {
    guardStyle: 'none',
    pommelStyle: 'disk',
    gripLength: 0.2,
    gripRadius: 0.021,
    gripRibs: 6,
    shaftLength: 0.36,
    maceRadius: 0.105,
    spikeLength: 0.06,
  }),
  preset('hatchet', 'Salvage Hatchet', '1H', 'hatchet', {
    bladeStyle: 'hatchet',
    guardStyle: 'none',
    gripLength: 0.24,
    gripRadius: 0.019,
    gripRibs: 4,
    shaftLength: 0.25,
    bladeLength: 0.16,
    bladeWidth: 0.14,
    bladeThickness: 0.026,
    bladeBevel: 0.02,
  }),
  preset('chainsaw', 'Jointed Chainsaw', '2H', 'chainsaw', {
    guardStyle: 'none',
    pommelStyle: 'none',
    gripLength: 0.18,
    gripRadius: 0.022,
    gripRibs: 5,
    bladeLength: 0.62,
    chainsawLinks: 30,
  }),
  preset('bright_saber', 'Bright Saber', '1H', 'bright_saber', {
    guardStyle: 'disk',
    guardWidth: 0.065,
    guardHeight: 0.025,
    guardDepth: 0.04,
    pommelStyle: 'none',
    gripLength: 0.24,
    gripRadius: 0.019,
    gripRibs: 8,
    bladeLength: 0.92,
    bladeWidth: 0.065,
    saberColor: '#55e6f5',
    saberIgnited: true,
  }),
];

export function defaultPrimaryHand(gripRadius = 0.02): HandGrip {
  const r = gripRadius;
  return {
    palm: [0, 0, -r],
    fingers: {
      thumb: [r * 0.9, 0.028, r * 0.6],
      index: [-r * 0.85, 0.026, r * 0.75],
      middle: [-r * 0.85, 0.008, r * 0.8],
      ring: [-r * 0.85, -0.01, r * 0.75],
      pinky: [-r * 0.85, -0.028, r * 0.65],
    },
  };
}

export function defaultOffHand(gripRadius = 0.02, yOffset = -0.1): HandGrip {
  const r = gripRadius;
  return {
    palm: [0, yOffset, -r],
    fingers: {
      thumb: [-r * 0.9, yOffset + 0.028, r * 0.6],
      index: [r * 0.85, yOffset + 0.026, r * 0.75],
      middle: [r * 0.85, yOffset + 0.008, r * 0.8],
      ring: [r * 0.85, yOffset - 0.01, r * 0.75],
      pinky: [r * 0.85, yOffset - 0.028, r * 0.65],
    },
  };
}

/**
 * Resolves ergonomic 1H/2H primary and off-hand grip coordinates for a weapon preset or params,
 * seating the chainsaw's off-hand on its front bail handle and sizing standard two-hand spacing to `gripLength`.
 */
export function defaultHandGripsForPreset(
  presetOrParams: Pick<KolmoParams, 'kind' | 'gripRadius' | 'gripLength'> | MeleePreset,
): { primaryHand: HandGrip; offHand: HandGrip } {
  const p = 'params' in presetOrParams ? presetOrParams.params : presetOrParams;
  const primaryHand = defaultPrimaryHand(p.gripRadius);
  if (p.kind === 'chainsaw') {
    // Seat off-hand palm and curled fingers directly on the Chainsaw_Front_Handle bail tube (radius 0.012 m)
    const bailY = Number((p.gripLength * 0.5 + 0.168).toFixed(4));
    const bailZ = 0.145;
    const tubeR = 0.012;
    const offHand: HandGrip = {
      palm: [0, bailY, bailZ],
      fingers: {
        thumb: [-0.024, Number((bailY + tubeR).toFixed(4)), Number((bailZ - tubeR).toFixed(4))],
        index: [-0.026, Number((bailY - tubeR).toFixed(4)), Number((bailZ + tubeR).toFixed(4))],
        middle: [-0.008, Number((bailY - tubeR).toFixed(4)), Number((bailZ + tubeR).toFixed(4))],
        ring: [0.01, Number((bailY - tubeR).toFixed(4)), Number((bailZ + tubeR).toFixed(4))],
        pinky: [0.028, Number((bailY - tubeR).toFixed(4)), Number((bailZ + tubeR).toFixed(4))],
      },
    };
    return { primaryHand, offHand };
  }
  const offHand = defaultOffHand(p.gripRadius, -Math.min(0.11, p.gripLength * 0.42));
  return { primaryHand, offHand };
}
