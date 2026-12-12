import * as THREE from 'three';
import { type MuzzleAttachmentId } from '../../types/physicsSchema.js';
import { type ArmoryMaterials } from '../materials.js';
import { buildHollowTubeZ, extrudeFrontProfile, mergeClean } from './cadKernel.js';

/**
 * Crisp flat-shaded Muzzle Attachments seated dead-flush at `z = 0` (`effectiveMuzzlePos`)
 * with genuine hollow bores and strictly non-overlapping axial baffles/collars.
 */
export function buildMuzzleAttachment(
  muzzle: MuzzleAttachmentId,
  boreRadius: number,
  mats: ArmoryMaterials
): THREE.Group {
  const g = new THREE.Group();
  g.name = `Muzzle_${muzzle}`;
  const innerBore = boreRadius * 0.66;

  if (muzzle === 'standard') {
    const crown = new THREE.Mesh(
      buildHollowTubeZ(boreRadius * 1.15, innerBore, 0, 0.012, 12, 0.001, 0),
      mats.machinedRail
    );
    crown.name = 'Muzzle_ThreadProtector';
    crown.castShadow = true;
    g.add(crown);
    return g;
  }

  if (muzzle === 'compensator') {
    const outerProfile: [number, number][] = [
      [-boreRadius * 1.36, -boreRadius * 1.15],
      [boreRadius * 1.36, -boreRadius * 1.15],
      [boreRadius * 1.48, -boreRadius * 0.3],
      [boreRadius * 1.48, boreRadius * 0.8],
      [boreRadius * 0.98, boreRadius * 1.32],
      [-boreRadius * 0.98, boreRadius * 1.32],
      [-boreRadius * 1.48, boreRadius * 0.8],
      [-boreRadius * 1.48, -boreRadius * 0.3],
    ];
    const boreHole = [{ kind: 'circle' as const, cx: 0, cy: 0, r: innerBore * 1.1, segments: 8 }];

    // Baffles at z in [0, 0.010], [0.016, 0.022], [0.028, 0.036]; struts span ONLY port windows [0.010, 0.016] & [0.022, 0.028]
    const portCenters = [0.013, 0.025];
    const geos: THREE.BufferGeometry[] = [
      extrudeFrontProfile(outerProfile, 0.01, 0, boreHole, 3).translate(0, 0, 0.005),
      extrudeFrontProfile(outerProfile, 0.006, 0, boreHole, 3).translate(0, 0, 0.019),
      extrudeFrontProfile(outerProfile, 0.008, 0, boreHole, 3).translate(0, 0, 0.032),
    ];
    for (const pz of portCenters) {
      geos.push(
        new THREE.BoxGeometry(boreRadius * 2.4, boreRadius * 0.44, 0.006).translate(
          0,
          -boreRadius * 0.9,
          pz
        ),
        new THREE.BoxGeometry(boreRadius * 0.38, boreRadius * 0.4, 0.006).translate(
          -boreRadius * 1.08,
          boreRadius * 0.9,
          pz
        ),
        new THREE.BoxGeometry(boreRadius * 0.38, boreRadius * 0.4, 0.006).translate(
          boreRadius * 1.08,
          boreRadius * 0.9,
          pz
        )
      );
    }

    const body = new THREE.Mesh(mergeClean(geos, 3), mats.slideSteel);
    body.name = 'Compensator_BaffledBody';
    body.castShadow = true;
    g.add(body);
    return g;
  }

  if (muzzle === 'suppressor') {
    const canR = Math.max(0.015, boreRadius * 1.7);
    const canLen = 0.132;
    const collar = buildHollowTubeZ(canR * 0.84, innerBore, 0, 0.009, 12, 0, 0);
    const tube = buildHollowTubeZ(canR, innerBore * 1.12, 0.009, canLen, 14, 0.002, 3);
    const can = new THREE.Mesh(mergeClean([collar, tube], 3), mats.darkGunmetal);
    can.name = 'Suppressor_HollowCanister';
    can.castShadow = true;
    g.add(can);
    return g;
  }

  const hub = buildHollowTubeZ(boreRadius * 1.28, innerBore * 1.04, 0, 0.014, 12, 0, 3);
  const parts: THREE.BufferGeometry[] = [hub];
  for (let i = 0; i < 3; i++) {
    const ang = (i * Math.PI * 2) / 3 + Math.PI / 6;
    const prong = new THREE.BoxGeometry(0.0034, 0.0042, 0.026);
    prong.rotateZ(ang);
    prong.translate(
      Math.cos(ang) * boreRadius * 0.96,
      Math.sin(ang) * boreRadius * 0.96,
      0.027
    );
    parts.push(prong);
  }
  const hider = new THREE.Mesh(mergeClean(parts, 3), mats.darkGunmetal);
  hider.name = 'TriLug_HollowFlashHider';
  hider.castShadow = true;
  g.add(hider);
  return g;
}
