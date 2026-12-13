import type { VesselRig } from "./vessels/types.ts";

export function createAssemblyManifest(rig: VesselRig) {
  return {
    format: "marina.assembly.v1",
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
    sockets: rig.sockets.map((socket) => ({
      ...socket,
      position: [...socket.position],
      normal: [...socket.normal],
    })),
    anchors: { ...rig.anchors },
    thrusters: rig.thrusters.map((thruster) => ({
      ...thruster,
      position: [...thruster.position],
      rotation: [...thruster.rotation],
    })),
    features: [...rig.features],
  };
}

export function serializeAssemblyManifest(rig: VesselRig): string {
  return JSON.stringify(createAssemblyManifest(rig), null, 2);
}
