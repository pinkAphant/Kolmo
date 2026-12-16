import type { KolmoParams } from '../types/melee';

export interface WeaponFrame {
  distance: number;
  centerY: number;
}

export function getWeaponFrame(params: KolmoParams): WeaponFrame {
  let headLength = params.bladeLength;
  if (params.kind === 'spear' || params.kind === 'hatchet') headLength += params.shaftLength;
  if (params.kind === 'mace') headLength = params.shaftLength + params.maceRadius * 1.64 + params.spikeLength;
  if (params.kind === 'chainsaw') headLength += 0.12;
  if (['cane', 'crowbar', 'tire_iron'].includes(params.kind)) headLength += 0.1;

  const guardHeight = params.guardStyle === 'none' ? 0 : params.guardHeight;
  const totalHeight = headLength + params.gripLength + guardHeight + 0.22;
  return {
    distance: Math.max(1.15, totalHeight * 1.5),
    centerY: Math.max(0.2, (headLength + guardHeight + params.gripLength * 0.5) * 0.45),
  };
}
