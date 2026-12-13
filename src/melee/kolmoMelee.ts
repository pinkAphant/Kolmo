import * as THREE from 'three';
import type { KolmoParams } from './types.ts';

/** Faceted blade: base at Y=0, tip +Y, cutting edge/curve +Z, flats ±X. */
export function buildBladeGeometry(p: KolmoParams): THREE.BufferGeometry {
  if (p.kind === 'hatchet') return buildHatchetHead(p);

  const segments = THREE.MathUtils.clamp(Math.round(p.bladeSegments), 2, 16);
  const tipLength = Math.min(Math.max(0.015, p.tipLength), p.bladeLength * 0.45);
  const bodyLength = Math.max(0.04, p.bladeLength - tipLength);
  const singleEdged = p.kind === 'scimitar';

  const makeRing = (t: number, y: number): number[][] => {
    const width = Math.max(0.006, p.bladeWidth * (1 - (1 - p.bladeTaper) * t));
    const halfWidth = width * 0.5;
    const bevel = Math.min(p.bladeBevel, halfWidth * 0.85);
    const halfThickness = Math.max(0.001, p.bladeThickness * 0.5 * (1 - 0.35 * t));
    const curve = p.bladeCurve * t * t;

    if (singleEdged) {
      return [
        [0, y, halfWidth + curve],
        [halfThickness, y, halfWidth - bevel + curve],
        [halfThickness, y, -halfWidth + curve],
        [-halfThickness, y, -halfWidth + curve],
        [-halfThickness, y, halfWidth - bevel + curve],
      ];
    }

    return [
      [0, y, halfWidth + curve],
      [halfThickness, y, halfWidth - bevel + curve],
      [halfThickness, y, -halfWidth + bevel + curve],
      [0, y, -halfWidth + curve],
      [-halfThickness, y, -halfWidth + bevel + curve],
      [-halfThickness, y, halfWidth - bevel + curve],
    ];
  };

  const rings = Array.from({ length: segments + 1 }, (_, index) => {
    const t = index / segments;
    return makeRing(t, t * bodyLength);
  });
  const tip: number[] = [0, p.bladeLength, p.bladeCurve * 1.15 + (singleEdged ? p.bladeWidth * 0.25 : 0)];
  const positions: number[] = [];
  const uvs: number[] = [];
  const pushTriangle = (a: number[], b: number[], c: number[]) => {
    positions.push(...a, ...b, ...c);
    uvs.push(a[2]! * 4, a[1]! * 2, b[2]! * 4, b[1]! * 2, c[2]! * 4, c[1]! * 2);
  };

  const ringSize = rings[0]!.length;
  for (let side = 1; side < ringSize - 1; side++) {
    pushTriangle(rings[0]![0]!, rings[0]![side + 1]!, rings[0]![side]!);
  }
  for (let ring = 0; ring < rings.length - 1; ring++) {
    for (let side = 0; side < ringSize; side++) {
      const next = (side + 1) % ringSize;
      pushTriangle(rings[ring]![side]!, rings[ring]![next]!, rings[ring + 1]![next]!);
      pushTriangle(rings[ring]![side]!, rings[ring + 1]![next]!, rings[ring + 1]![side]!);
    }
  }
  const last = rings[rings.length - 1]!;
  for (let side = 0; side < ringSize; side++) {
    pushTriangle(last[side]!, last[(side + 1) % ringSize]!, tip);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.computeVertexNormals();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

function buildHatchetHead(p: KolmoParams): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  const height = Math.max(0.08, p.bladeLength);
  const width = Math.max(0.06, p.bladeWidth);
  shape.moveTo(-width * 0.2, 0);
  shape.lineTo(width * 0.85, -height * 0.25);
  shape.lineTo(width * 0.95, height * 0.95);
  shape.lineTo(-width * 0.2, height * 0.75);
  shape.closePath();
  const geometry = new THREE.ExtrudeGeometry(shape, {
    depth: p.bladeThickness,
    bevelEnabled: true,
    bevelThickness: Math.min(p.bladeBevel, p.bladeThickness * 0.45),
    bevelSize: Math.min(p.bladeBevel, 0.012),
    bevelSegments: 1,
  });
  geometry.translate(0, 0, -p.bladeThickness * 0.5);
  geometry.rotateY(Math.PI / 2);
  geometry.computeVertexNormals();
  return geometry;
}

export function buildSpearheadGeometry(p: KolmoParams): THREE.BufferGeometry {
  return buildBladeGeometry({
    ...p,
    kind: 'short_sword',
    bladeCurve: 0,
    bladeTaper: Math.min(p.bladeTaper, 0.35),
    bladeSegments: Math.min(p.bladeSegments, 5),
  });
}
