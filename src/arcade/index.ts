import * as THREE from "three";
import type { KhrColliderSpec } from "@khr3/core";
import {
  buildChamferBox, createCadMaterial, disposeObjectTree, extrudeProfileGeometry, makeRing, type Vec2,
} from "../cad/index.ts";
import { compileScreenBundle } from "../screens/compiler.ts";

import { ARCADE_WINGS, ArcadeRecipeSchema, type ArcadeOptions, type ArcadeWing, type ArcadeAssignment } from "./recipe.ts";
export * from "./recipe.ts";

export interface ArcadeStation {
  readonly id: string;
  readonly wing: ArcadeWing;
  readonly mount: THREE.Group;
  readonly assignment: ArcadeAssignment;
  readonly display: THREE.Object3D;
  readonly screen: THREE.Object3D;
  readonly marquee: THREE.Object3D;
}

export interface ArcadeLayout {
  readonly scene: THREE.Group;
  readonly floor: THREE.Mesh;
  readonly walls: THREE.Mesh;
  /** Instance indices in the shared cabinet meshes map directly to this array. */
  readonly stations: readonly ArcadeStation[];
  readonly cabinetColliders: readonly KhrColliderSpec[];
  dispose(): void;
}

export const ARCADE_COLORS = { northwest: 0x23d58a, northeast: 0xff882a, southeast: 0xff4667, southwest: 0x4285ff };
const halfWidth = 2.25, height = 2.75;
const yaw = (index: number) => -Math.PI * (0.75 + index / 2);

// A single continuous outline keeps the four doorways flush with the circular lobby.
// The CAD XZ basis maps profile (u, v) to world (u, y, -v).
function footprint(radius: number, end: number, margin: number): Vec2[] {
  const r = radius + margin, w = halfWidth + margin;
  const delta = Math.asin(w / r);
  const points: Vec2[] = [];
  for (let i = 0; i < ARCADE_WINGS.length; i++) {
    const a = yaw(i);
    const polar = (angle: number): Vec2 => [r * Math.sin(angle), -r * Math.cos(angle)];
    points.push(polar(a + delta));
    for (const x of [w, -w]) {
      points.push([x * Math.cos(a) + (end + margin) * Math.sin(a),
        x * Math.sin(a) - (end + margin) * Math.cos(a)]);
    }
    for (let j = 0; j < 8; j++) points.push(polar(a - delta - (Math.PI / 2 - 2 * delta) * j / 8));
  }
  return points;
}

export function compileArcade(options: ArcadeOptions = {}): ArcadeLayout {
  const recipe = ArcadeRecipeSchema.parse(options);
  const { cabinetsPerRow: count, pitchM: pitch, lobbyRadiusM: radius } = recipe;
  const mouth = Math.sqrt(radius ** 2 - halfWidth ** 2);
  const end = mouth + count * pitch + 0.8;
  const scene = new THREE.Group();
  scene.name = "Arcade";
  const inner = footprint(radius, end, 0), outer = footprint(radius, end, 0.16);
  const carpet = createCadMaterial("ArcadeCarpet", recipe.carpetColor, { roughness: 0.98 });
  const shell = createCadMaterial("ArcadeWall", 0x252643);
  const cad = { snapToLattice: false };
  const floor = new THREE.Mesh(extrudeProfileGeometry(outer, [], 0.14, "XZ", -0.07, cad), carpet);
  const walls = new THREE.Mesh(extrudeProfileGeometry(outer, [inner], height, "XZ", height / 2, cad), shell);
  floor.name = "Carpet";
  walls.name = "Perimeter";
  scene.add(floor, walls);

  const rim = createCadMaterial("LobbyPearl", 0xebe5ff, { emissive: 0xd6ceff });
  for (const r of [radius * 0.67, radius * 0.67 + 0.16]) {
    const ring = new THREE.Mesh(makeRing(r, r - 0.046, 0.004, 96, cad), rim);
    ring.rotation.x = -Math.PI / 2;
    scene.add(ring);
  }
  const cabinet = compileScreenBundle("arcade-cabinet", { bodyColor: recipe.cabinetColor });
  const glass = cabinet.scene.getObjectByName("Socket_Screen")!;
  const sign = cabinet.scene.getObjectByName("Socket_Screen_1")!;
  const stations: ArcadeStation[] = [];
  const length = end - mouth;
  for (const [i, wing] of ARCADE_WINGS.entries()) {
    const hall = new THREE.Group();
    hall.name = wing;
    hall.rotation.y = yaw(i);
    scene.add(hall);
    const color = recipe.wingColors[wing] ?? ARCADE_COLORS[wing];
    const trim = createCadMaterial(wing + "Light", color, { emissive: color });
    hall.add(buildChamferBox("Lintel", [2 * halfWidth + 0.16, 0.07, 0.12], 0.01, trim,
      { pos: [0, height, end + 0.08] }));
    for (const side of [-1, 1]) {
      hall.add(buildChamferBox("Cove", [0.12, 0.07, length], 0.01, trim,
        { pos: [side * (halfWidth + 0.08), height, mouth + length / 2] }));
      hall.add(buildChamferBox("AisleStripe", [0.045, 0.01, length - 0.4], 0.002, trim,
        { pos: [side * 1.03, 0, mouth + length / 2] }));
      for (let j = 0; j < count; j++) {
        const id = wing + "-" + (side < 0 ? "a" : "b") + (j + 1);
        const mount = new THREE.Group();
        mount.name = id;
        mount.position.set(side * (halfWidth - 0.49), 0, mouth + 0.4 + pitch * (j + 0.5));
        mount.rotation.y = -side * Math.PI / 2;
        hall.add(mount);
        const socket = (source: THREE.Object3D, suffix: string) => {
          const node = source.clone(false);
          source.matrixWorld.decompose(node.position, node.quaternion, node.scale);
          node.name = node.userData.socketId = "Socket_Screen_" + id + suffix;
          mount.add(node);
          return node;
        };
        const screen = socket(glass, ""), marquee = socket(sign, "_marquee");
        const assignment = recipe.stations[id] ?? {};
        const display = assignment.target === "marquee" ? marquee : screen;
        if (assignment.tech) display.userData.screenTech = assignment.tech;
        stations.push({ id, wing, mount, screen, marquee, display, assignment });
      }
    }
  }

  // Transfer the prototype's geometry and materials to one draw per part for the entire room.
  scene.updateMatrixWorld(true);
  const transform = new THREE.Matrix4();
  cabinet.scene.traverse(part => {
    if (!(part instanceof THREE.Mesh)) return;
    const batch = new THREE.InstancedMesh(part.geometry, part.material, stations.length);
    batch.name = part.name;
    stations.forEach(({ mount }, i) => batch.setMatrixAt(i, transform.multiplyMatrices(mount.matrixWorld, part.matrixWorld)));
    scene.add(batch);
  });
  return {
    scene, floor, walls, stations, cabinetColliders: cabinet.bodies[0].colliders,
    dispose: () => disposeObjectTree(scene, { disposeTextures: false }),
  };
}
