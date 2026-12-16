import * as THREE from "three";
import { extrudeProfile, finalizeCadGeometry, makeChamferBox, type Vec2, type Vec3 } from "../cad/index.js";
import type { VesselAssembly } from "./assembly.js";
import type { WalkSurface } from "./types.js";

export function rectangle(width: number, height: number, center: Vec2 = [0, 0]): Vec2[] {
  const [x, y] = center;
  return [
    [x - width / 2, y - height / 2],
    [x + width / 2, y - height / 2],
    [x + width / 2, y + height / 2],
    [x - width / 2, y + height / 2],
  ];
}

export function wallXY(
  id: string,
  width: number,
  height: number,
  thickness: number,
  center: Vec3,
  holes: readonly (readonly Vec2[])[],
  material: THREE.Material,
  assembly: VesselAssembly,
  massKg = 30,
  explodeOffset?: Vec3,
): void {
  const geometry = extrudeProfile(rectangle(width, height), holes, thickness, "XY", 0, {
    cornerRadiusM: holes.length === 0 ? 0.03 : 0,
    translate: center,
  });
  assembly.add(id, geometry, material, "interior", massKg, {
    collider: true,
    trimesh: holes.length > 0,
    explodeOffset,
  });
}

export function wallYZ(
  id: string,
  height: number,
  length: number,
  thickness: number,
  center: Vec3,
  holes: readonly (readonly Vec2[])[],
  material: THREE.Material,
  assembly: VesselAssembly,
  massKg = 30,
  explodeOffset?: Vec3,
): void {
  const geometry = extrudeProfile(rectangle(height, length), holes, thickness, "YZ", 0, {
    cornerRadiusM: holes.length === 0 ? 0.03 : 0,
    translate: center,
  });
  assembly.add(id, geometry, material, "interior", massKg, {
    collider: true,
    trimesh: holes.length > 0,
    explodeOffset,
  });
}

export function deckWithHoles(
  id: string,
  outline: readonly Vec2[],
  holes: readonly (readonly Vec2[])[],
  thickness: number,
  topY: number,
  material: THREE.Material,
  assembly: VesselAssembly,
  massKg: number,
  level: WalkSurface["level"] = "main",
  explodeOffset?: Vec3,
): void {
  const geometry = extrudeProfile(outline, holes, thickness, "XY", 0, {
    rotate: [Math.PI / 2, 0, 0],
    translate: [0, topY - thickness / 2, 0],
  });
  assembly.add(id, geometry, material, "deck", massKg, {
    collider: true,
    trimesh: holes.length > 0,
    walkable: true,
    explodeOffset,
  });
  assembly.walk(`${id}-walk`, id, level, outline.map(([x, z]) => [x, topY, z]));
}

export function addStairFlight(
  assembly: VesselAssembly,
  id: string,
  options: {
    start: Vec3;
    width: number;
    run: number;
    rise: number;
    steps: number;
    material: THREE.Material;
    stringerMaterial?: THREE.Material;
    upperLevel?: WalkSurface["level"];
  },
): void {
  const { start, width, run, rise, steps, material } = options;
  const tread = run / steps;
  const increment = rise / steps;
  const treadThick = Math.min(0.055, increment * 0.35);

  // Twin sloped CAD stair stringers on port & starboard flanks
  const sMat = options.stringerMaterial ?? material;
  for (const side of [-1, 1] as const) {
    const sx = start[0] + side * (width * 0.46);
    assembly.strut(
      `${id}-stringer-${side < 0 ? "port" : "stbd"}`,
      [sx, start[1] + 0.03, start[2] + tread * 0.25],
      [sx, start[1] + rise - 0.03, start[2] + run - tread * 0.15],
      0.026,
      sMat,
      "hardware",
      3.5,
      0.026,
      8,
    );
  }

  for (let index = 0; index < steps; index += 1) {
    const topY = start[1] + (index + 1) * increment;
    const center: Vec3 = [start[0], topY - treadThick * 0.5, start[2] + (index + 0.5) * tread];
    const partId = `${id}-stair-${index}`;
    assembly.box(partId, center, [width, treadThick, tread * 1.06], material, "interior", 1.8, {
      collider: false,
      walkable: true,
      bevelM: 0.007,
    });
    const z0 = start[2] + index * tread;
    const z1 = z0 + tread;
    assembly.walk(`${partId}-walk`, partId, options.upperLevel ?? "main", [
      [start[0] - width / 2, topY, z0],
      [start[0] + width / 2, topY, z0],
      [start[0] + width / 2, topY, z1],
      [start[0] - width / 2, topY, z1],
    ]);
  }
  const z0 = start[2];
  const z1 = start[2] + run;
  const ramp = extrudeProfile(
    [
      [start[1] - 0.12, z0],
      [start[1], z0],
      [start[1] + rise, z1],
      [start[1] + rise - 0.12, z1],
    ],
    [],
    width,
    "YZ",
    start[0],
  );
  const positions = ramp.getAttribute("position");
  const unique = new Map<string, Vec3>();
  for (let index = 0; index < positions.count; index += 1) {
    const point: Vec3 = [positions.getX(index), positions.getY(index), positions.getZ(index)];
    unique.set(point.join(","), point);
  }
  ramp.dispose();
  const rampId = `${id}-walking-ramp`;
  assembly.collision({ id: rampId, vertices: [...unique.values()], walkable: true });
  assembly.walk(`${rampId}-surface`, rampId, options.upperLevel ?? "main", [
    [start[0] - width / 2, start[1], z0],
    [start[0] + width / 2, start[1], z0],
    [start[0] + width / 2, start[1] + rise, z1],
    [start[0] - width / 2, start[1] + rise, z1],
  ]);
}

export function addOpenDoor(
  assembly: VesselAssembly,
  id: string,
  hinge: Vec3,
  width: number,
  height: number,
  side: 1 | -1,
  material: THREE.Material,
  handleMaterial?: THREE.Material,
): void {
  const leaf = makeChamferBox([width, height, 0.044], 0.008, {
    translate: [side * (width / 2), height / 2, 0],
    rotate: [0, side * Math.PI * 0.52, 0],
  });
  assembly.add(id, finalizeCadGeometry(leaf), material, "interior", 12, {
    collider: true,
    position: hinge,
    explodeOffset: [side * 0.35, 0.15, -0.45],
  });
  if (handleMaterial) {
    const latch = makeChamferBox([0.11, 0.028, 0.09], 0.006, {
      translate: [side * (width * 0.84), height * 0.52, 0],
      rotate: [0, side * Math.PI * 0.52, 0],
    });
    assembly.add(`${id}-handle`, latch, handleMaterial, "hardware", 0.4, {
      collider: false,
      position: hinge,
      explodeOffset: [side * 0.42, 0.18, -0.5],
    });
  }
}
