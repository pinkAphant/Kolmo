import ecctrlPackage from "@pinkaphant/ecctrl/package.json" with { type: "json" };
import type { VesselRig } from "./vessels/types.js";

export function createAssemblyManifest(rig: VesselRig) {
  return {
    format: "marina.assembly.v1",
    ecctrlVersion: ecctrlPackage.version,
    units: { length: "m", mass: "kg", force: "N", forward: "+Z", up: "+Y" },
    craft: { ...rig.spec, palette: { ...rig.spec.palette } },
    dimensions: { ...rig.spec.dimensions },
    loadout: { ...rig.loadout },
    mass: { ...rig.mass },
    colliders: {
      displacement: rig.displacementCells.length,
      physical: rig.parts.filter((part) => part.collider).length + rig.collisionCells.length,
      walkable: rig.walkSurfaces.length,
    },
    parts: rig.parts.map((part) => ({
      id: part.id,
      role: part.role,
      massKg: part.massKg,
      centerOfMass: [...part.centerOfMass],
      size: [...part.size],
      ...(part.socketId ? { socketId: part.socketId } : {}),
      ...(part.variantId ? { variantId: part.variantId } : {}),
      collider: part.collider,
      walkable: part.walkable,
      triangles: (part.mesh.geometry.index?.count ?? part.mesh.geometry.getAttribute("position").count) / 3,
    })),
    sockets: rig.sockets.map((socket) => ({ ...socket, position: [...socket.position], normal: [...socket.normal] })),
    anchors: { ...rig.anchors },
    thrusters: rig.thrusters.map((thruster) => ({ ...thruster, position: [...thruster.position], rotation: [...thruster.rotation] })),
    features: [...rig.features],
  };
}

export function serializeAssemblyManifest(rig: VesselRig): string {
  return JSON.stringify(createAssemblyManifest(rig), null, 2);
}

export function downloadAssemblyManifest(rig: VesselRig): void {
  const blob = new Blob([serializeAssemblyManifest(rig)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `marina-${rig.spec.id}-assembly.json`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
