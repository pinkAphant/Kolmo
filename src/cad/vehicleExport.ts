import * as THREE from "three";
import {
    exportKhrGlb, type KhrAssetBundle, type KhrBodySpec, type KhrColliderSpec, type KhrExportNodeSpec,
} from "@khr3/core";

function prepareExportGeometries(root: THREE.Object3D): {
    restore: () => void;
} {
    const geoCloneMap = new Map<THREE.BufferGeometry, THREE.BufferGeometry>();
    const restoredMeshes: { mesh: THREE.Mesh; origGeo: THREE.BufferGeometry }[] = [];

    root.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh) || !obj.geometry) return;
        const origGeo = obj.geometry;
        const needsClean =
            Boolean(origGeo.getAttribute("_cadBary")) ||
            Boolean(origGeo.getAttribute("_cadEdge")) ||
            !origGeo.getAttribute("normal");
        if (!needsClean) return;

        let cloned = geoCloneMap.get(origGeo);
        if (!cloned) {
            const next: THREE.BufferGeometry = origGeo.clone();
            if (next.getAttribute("_cadBary")) next.deleteAttribute("_cadBary");
            if (next.getAttribute("_cadEdge")) next.deleteAttribute("_cadEdge");
            if (!next.getAttribute("normal")) next.computeVertexNormals();
            geoCloneMap.set(origGeo, next);
            cloned = next;
        }
        restoredMeshes.push({ mesh: obj, origGeo });
        obj.geometry = cloned;
    });

    return {
        restore: () => {
            for (const entry of restoredMeshes) {
                entry.mesh.geometry = entry.origGeo;
            }
            for (const cloned of geoCloneMap.values()) {
                cloned.dispose();
            }
        },
    };
}

function buildColliderMaterialProps(col: KhrColliderSpec): {
    friction?: number;
    staticFriction?: number;
    dynamicFriction?: number;
    restitution?: number;
    frictionCombine?: KhrColliderSpec["frictionCombine"];
    restitutionCombine?: KhrColliderSpec["restitutionCombine"];
} {
    return {
        ...(col.friction !== undefined ? { friction: col.friction } : {}),
        ...(col.staticFriction !== undefined ? { staticFriction: col.staticFriction } : {}),
        ...(col.dynamicFriction !== undefined ? { dynamicFriction: col.dynamicFriction } : {}),
        ...(col.restitution !== undefined ? { restitution: col.restitution } : {}),
        ...(col.frictionCombine !== undefined ? { frictionCombine: col.frictionCombine } : {}),
        ...(col.restitutionCombine !== undefined ? { restitutionCombine: col.restitutionCombine } : {}),
    };
}

/**
 * Exports a normalized vehicle assembly to glTF 2.0
 * carrying `KHR_physics_rigid_bodies`, `KHR_implicit_shapes`, wheel, and thruster metadata.
 * Restores the caller's live `bundle.scene` geometries and child graph in `finally`.
 */
export async function exportVehicleAssembly(
    bundle: KhrAssetBundle,
    extraNodes: readonly KhrExportNodeSpec[] = [],
): Promise<ArrayBuffer> {
    const geoSwap = prepareExportGeometries(bundle.scene);
    const tempColNodes: THREE.Object3D[] = [];

    try {
        const usedNames = new Set<string>();
        bundle.scene.traverse((obj) => {
            if (obj.name) usedNames.add(obj.name);
        });
        const allocUniqueName = (base: string): string => {
            let candidate = base;
            let suffix = 1;
            while (usedNames.has(candidate)) {
                candidate = `${base}_${suffix++}`;
            }
            usedNames.add(candidate);
            return candidate;
        };

        const exportNodes: KhrExportNodeSpec[] = [...extraNodes];

        const pushColliderNode = (
            body: KhrBodySpec,
            col: KhrColliderSpec,
            idx: number,
        ): void => {
            const matProps = buildColliderMaterialProps(col);
            if (col.shape.type === "convexHull" || col.shape.type === "trimesh") {
                exportNodes.push({
                    nodeName: col.shape.meshNodeName,
                    collider: {
                        meshNodeName: col.shape.meshNodeName,
                        convexHull: col.shape.type === "convexHull",
                        ...matProps,
                    },
                });
                return;
            }
            const colName = allocUniqueName(`${body.nodeName}_Col_${idx}`);
            const colNode = new THREE.Object3D();
            colNode.name = colName;
            colNode.position.fromArray(col.localPosition);
            colNode.quaternion.fromArray(col.localQuaternion);
            body.object.add(colNode);
            tempColNodes.push(colNode);
            exportNodes.push({
                nodeName: colName,
                collider: {
                    shape: col.shape,
                    ...matProps,
                },
            });
        };

        for (const b of bundle.bodies) {
            if (b.joint === null) {
                b.colliders.forEach((col, idx) => pushColliderNode(b, col, idx));
                exportNodes.push({
                    nodeName: b.nodeName,
                    motion: {
                        isKinematic: b.isKinematic,
                        mass: b.mass,
                        gravityFactor: b.gravityFactor,
                        linearVelocity: b.linearVelocity,
                        angularVelocity: b.angularVelocity,
                    },
                    extras: { role: b.role ?? "chassis" },
                });
            } else {
                const firstCol = b.colliders[0];
                const isFirstImplicit =
                    Boolean(firstCol) &&
                    firstCol!.shape.type !== "convexHull" &&
                    firstCol!.shape.type !== "trimesh";
                const hasColOffset =
                    Boolean(firstCol) &&
                    Math.hypot(firstCol!.localPosition[0], firstCol!.localPosition[1], firstCol!.localPosition[2]) > 1e-5;
                const hasColQuat =
                    Boolean(firstCol) &&
                    1 - Math.abs(firstCol!.localQuaternion[3]) > 1e-5;
                const inlineFirstCollider = isFirstImplicit && !hasColOffset && !hasColQuat;

                const isFixed = b.joint.kind === "fixed";
                exportNodes.push({
                    nodeName: b.nodeName,
                    motion: {
                        isKinematic: b.isKinematic,
                        mass: b.mass,
                        gravityFactor: b.gravityFactor,
                        linearVelocity: b.linearVelocity,
                        angularVelocity: b.angularVelocity,
                    },
                    ...(inlineFirstCollider && firstCol && firstCol.shape.type !== "convexHull" && firstCol.shape.type !== "trimesh"
                        ? {
                              collider: {
                                  shape: firstCol.shape,
                                  ...buildColliderMaterialProps(firstCol),
                              },
                          }
                        : {}),
                    joint: {
                        connectedNodeName: b.joint.connectedNodeName,
                        kind: b.joint.kind,
                        axis: b.joint.axis,
                        limits: b.joint.limits,
                        enableCollision: b.joint.enableCollision,
                        limitDamping: b.joint.limitDamping,
                        limitStiffness: b.joint.limitStiffness,
                        drive: isFixed ? null : b.joint.drive,
                    },
                    extras: {
                        role: b.role,
                        ...(b.breakaway ? { breakaway: b.breakaway } : {}),
                    },
                });
                b.colliders.forEach((col, idx) => {
                    if (idx === 0 && inlineFirstCollider) return;
                    pushColliderNode(b, col, idx);
                });
            }
        }

        for (const sensor of bundle.triggers ?? []) {
            const { shape } = sensor;
            exportNodes.push({
                nodeName: sensor.nodeName,
                trigger: shape.type === "trimesh" || shape.type === "convexHull"
                    ? { meshNodeName: shape.meshNodeName, convexHull: shape.type === "convexHull" }
                    : { shape },
            });
        }

        for (const w of bundle.wheels) {
            exportNodes.push({
                nodeName: w.nodeName,
                wheel: {
                    radius: w.radius,
                    width: w.width,
                    steering: w.steer,
                    propulsion: w.drive,
                    ...(w.steer && w.steerInvert ? { currentSteeringRatio: -1 } : {}),
                    maxSteeringAngle: w.maxSteeringAngle,
                    suspensionStiffness: w.springK,
                    suspensionDampingCompression: w.dampingC,
                    suspensionDampingRebound: w.dampingC,
                    suspensionTravel: w.travel,
                    ...(w.brake && w.maxBrakeTorque !== undefined && w.radius > 0
                        ? { maxForce: Math.round((w.maxBrakeTorque / w.radius) * 100) / 100 }
                        : {}),
                },
            });
        }

        for (const p of bundle.propellers) {
            const thrusterExtras: Record<string, unknown> = {
                ...(p.torqueRatio !== undefined ? { torqueRatio: p.torqueRatio } : {}),
                ...(p.invertThrust !== undefined ? { invertThrust: p.invertThrust } : {}),
                ...(p.invertTorque !== undefined ? { invertTorque: p.invertTorque } : {}),
                ...(p.spinVisual !== undefined ? { spinVisual: p.spinVisual } : {}),
                ...(p.boostMultiplier !== undefined ? { boostMultiplier: p.boostMultiplier } : {}),
                ...(p.idleSpin !== undefined ? { idleSpin: p.idleSpin } : {}),
            };
            exportNodes.push({
                nodeName: p.nodeName,
                thruster: { maxForce: p.maxThrust, ...(p.maxGimbalAngle !== undefined ? { maxGimbalAngle: p.maxGimbalAngle } : {}) },
                ...(Object.keys(thrusterExtras).length > 0 ? { extras: thrusterExtras } : {}),
            });
        }

        bundle.scene.updateMatrixWorld(true);

        const sceneExtras: Record<string, unknown> = {
            ...(bundle.tune ? { tune: bundle.tune } : {}),
            ...(bundle.scene.userData.kolmogorovGene !== undefined
                ? { kolmogorovGene: bundle.scene.userData.kolmogorovGene }
                : {}),
            ...(bundle.scene.userData.kolmogorovArchetype !== undefined
                ? { kolmogorovArchetype: bundle.scene.userData.kolmogorovArchetype }
                : {}),
            ...(Object.keys(bundle.sockets).length > 0 ? { ikSockets: bundle.sockets } : {}),
            ...(bundle.droneTune ? { droneTune: bundle.droneTune } : {}),
            ...(bundle.flightTune ? { flightTune: bundle.flightTune } : {}),
        };

        const bytes = await exportKhrGlb(
            bundle.scene,
            exportNodes,
            Object.keys(sceneExtras).length > 0 ? sceneExtras : undefined,
        );
        return bytes;
    } finally {
        for (const node of tempColNodes) {
            node.removeFromParent();
        }
        geoSwap.restore();
        bundle.scene.updateMatrixWorld(true);
    }
}


export async function exportKhrBundleToGlb(bundle: KhrAssetBundle): Promise<Uint8Array> {
    return new Uint8Array(await exportVehicleAssembly(bundle));
}
