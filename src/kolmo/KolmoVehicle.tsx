import React, {
  forwardRef,
  useCallback,
  useEffect,
  useMemo,
  useRef,
} from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import {
  useRapier,
  type ContactForcePayload,
} from "@react-three/rapier";
import {
  createPristineVehicleDamage,
  deformMeshPositionsDyadic,
  DETACHED_PART_BIT,
  isLiveRapierBody,
  ratchetVehicleImpact,
  setPartDetachedBit,
  type KhrAssetBundle,
  type KhrBodySpec,
  type VehicleDamageWords,
} from "@khr3/core";
import {
  KhrVehicle,
  type KhrVehicleJointsHandle,
} from "@khr3/core/ecctrl";
import type {
  CarConfigType,
  DroneConfigType,
  EcctrlVehicleHandle,
  WaterConfigType,
} from "@pinkaphant/ecctrl/vehicle";
import {
  useClonedKolmoBundle,
  type DetachedPanelKinematics,
  type QuatTuple,
  type Vec3Tuple,
} from "./sceneLoader";

export interface KolmoPanelDetachedEvent {
  readonly nodeName: string;
  readonly role: string | null;
  readonly impulseNs: number;
  readonly thresholdNs: number;
  readonly kinematics: DetachedPanelKinematics;
}

export interface KolmoVehicleProps {
  /** Validated `[1, 1, 1]` SI `KhrAssetBundle` (cloned per mounted `<KolmoVehicle>`). */
  readonly bundle: KhrAssetBundle;
  readonly position?: Vec3Tuple;
  readonly rotation?: Vec3Tuple;
  readonly quaternion?: QuatTuple;
  readonly enable?: boolean;
  readonly enableCustomGravity?: boolean;
  readonly carConfig?: Partial<CarConfigType>;
  readonly droneConfig?: Partial<DroneConfigType>;
  readonly waterConfig?: Partial<WaterConfigType>;
  /** Multiplier applied to panel `breakaway.breakImpulseNs` (default `1.0`). */
  readonly breakImpulseScale?: number;
  /** Fallback break impulse in N·s if a jointed panel body has no authored `breakaway.breakImpulseNs`. */
  readonly defaultBreakImpulseNs?: number;
  readonly onPanelDetached?: (event: KolmoPanelDetachedEvent) => void;
  /** Invoked whenever the 20-byte (`5 x Uint32`) `@khr3/core` crumple/detachment damage ratchet advances. */
  readonly onDamageChange?: (damage: VehicleDamageWords) => void;
}

interface DeformableMeshEntry {
  readonly mesh: THREE.Mesh;
  readonly restPositions: Float32Array;
  readonly partPivot: readonly [number, number, number];
  ownedGeometry: THREE.BufferGeometry | null;
}

const _invBodyQuat = new THREE.Quaternion();
const _hitLocalVec = new THREE.Vector3();
const _hitNormalVec = new THREE.Vector3();
const _dirLocalVec = new THREE.Vector3();
const _meshWorldPos = new THREE.Vector3();
const _sceneInvMat = new THREE.Matrix4();

function mapNodeNameToDetachedBit(nodeName: string): number | null {
  const n = nodeName.toLowerCase();
  if (n.includes("door_fl") || n.includes("door_l")) return DETACHED_PART_BIT.DoorFL;
  if (n.includes("door_fr") || n.includes("door_r")) return DETACHED_PART_BIT.DoorFR;
  if (n.includes("door_rl")) return DETACHED_PART_BIT.DoorRL;
  if (n.includes("door_rr")) return DETACHED_PART_BIT.DoorRR;
  if (n.includes("window_fl")) return DETACHED_PART_BIT.WindowFL;
  if (n.includes("window_fr")) return DETACHED_PART_BIT.WindowFR;
  if (n.includes("window_rl")) return DETACHED_PART_BIT.WindowRL;
  if (n.includes("window_rr")) return DETACHED_PART_BIT.WindowRR;
  if (n.includes("hood") || n.includes("bonnet")) return DETACHED_PART_BIT.Hood;
  if (n.includes("trunk") || n.includes("tailgate") || n.includes("hatch")) {
    return DETACHED_PART_BIT.Tailgate;
  }
  if (n.includes("bumper_f")) return DETACHED_PART_BIT.BumperFront;
  if (n.includes("bumper_r")) return DETACHED_PART_BIT.BumperRear;
  if (n.includes("fender_fl")) return DETACHED_PART_BIT.FenderFL;
  if (n.includes("fender_fr")) return DETACHED_PART_BIT.FenderFR;
  if (n.includes("mirror_fl") || n.includes("mirror_l")) return DETACHED_PART_BIT.MirrorL;
  if (n.includes("mirror_fr") || n.includes("mirror_r")) return DETACHED_PART_BIT.MirrorR;
  return null;
}

/**
 * Computes a ground-safe spawn Y coordinate for any `KhrAssetBundle` regardless of whether
 * its local origin sits at the tire contact plane (`y = 0`) or tire crown (`y = -2 * radius`,
 * as authored by `threejs-khr-garage`). Defaults to a 3 cm settle clearance.
 */
export function computeVehicleSpawnY(
  bundle: KhrAssetBundle,
  groundY = 0,
  dropClearanceM = 0.03,
): number {
  if (bundle.wheels.length > 0) {
    let lowestTireY = Infinity;
    for (const w of bundle.wheels) {
      const bottomY = w.position[1] - w.radius;
      if (bottomY < lowestTireY) lowestTireY = bottomY;
    }
    if (Number.isFinite(lowestTireY)) {
      return groundY - lowestTireY + dropClearanceM;
    }
  }
  return groundY + 0.5;
}

/**
 * Thin `@khr3/core/ecctrl` `<KhrVehicle>` adapter with optional 20-byte `@khr3/core` dyadic
 * crumple-zone mesh ratchet and `KhrVehicleJoints` breakaway telemetry.
 *
 * Delegates all rigid-body COM framing, `KhrCollider` mounting, `ShapeCastWheel` load solving,
 * `ThrustPropeller` mounting, and `KhrVehicleJoints` hinged/breakaway panel articulation directly
 * to `@khr3/core/ecctrl` and `@pinkaphant/ecctrl/vehicle`.
 */
export const KolmoVehicle = forwardRef<EcctrlVehicleHandle, KolmoVehicleProps>(
  function KolmoVehicle(
    {
      bundle: rawBundle,
      position = [0, 0.5, 0],
      rotation,
      quaternion,
      enable = true,
      enableCustomGravity = false,
      carConfig,
      droneConfig,
      waterConfig,
      breakImpulseScale = 1.0,
      defaultBreakImpulseNs,
      onPanelDetached,
      onDamageChange,
    },
    forwardedRef,
  ): React.JSX.Element {
    const { world: rapierWorld } = useRapier();
    const clonedBundle = useClonedKolmoBundle(rawBundle);

    const bundle = useMemo<KhrAssetBundle>(() => {
      if (breakImpulseScale === 1.0 && defaultBreakImpulseNs === undefined) {
        return clonedBundle;
      }
      let changed = false;
      const bodies: KhrBodySpec[] = clonedBundle.bodies.map((b) => {
        if (b.isKinematic || b.joint === null) return b;
        const baseBreak = b.breakaway?.breakImpulseNs ?? defaultBreakImpulseNs;
        if (baseBreak === undefined) return b;
        const scaledBreak = Math.max(1, baseBreak * breakImpulseScale);
        const scaledLatch =
          b.breakaway?.latchImpulseNs !== undefined
            ? Math.max(1, b.breakaway.latchImpulseNs * breakImpulseScale)
            : undefined;
        if (
          b.breakaway?.breakImpulseNs === scaledBreak &&
          b.breakaway?.latchImpulseNs === scaledLatch
        ) {
          return b;
        }
        changed = true;
        return {
          ...b,
          breakaway: {
            breakImpulseNs: scaledBreak,
            ...(scaledLatch !== undefined ? { latchImpulseNs: scaledLatch } : {}),
          },
        };
      });
      return changed ? { ...clonedBundle, bodies } : clonedBundle;
    }, [clonedBundle, breakImpulseScale, defaultBreakImpulseNs]);

    const innerVehicleRef = useRef<EcctrlVehicleHandle | null>(null);
    const jointsRef = useRef<KhrVehicleJointsHandle | null>(null);
    const reportedDetachedRef = useRef<Set<string>>(new Set());

    // 20-byte (5 x Uint32 = 160 bits) @khr3/core dyadic crumple-damage ratchet state
    const damageRef = useRef<VehicleDamageWords>(createPristineVehicleDamage(0x2a));
    const damageDirtyRef = useRef<boolean>(false);
    const onDamageChangeRef = useRef(onDamageChange);
    onDamageChangeRef.current = onDamageChange;
    const onPanelDetachedRef = useRef(onPanelDetached);
    onPanelDetachedRef.current = onPanelDetached;

    const prevBundleRef = useRef(bundle);
    if (prevBundleRef.current !== bundle) {
      prevBundleRef.current = bundle;
      reportedDetachedRef.current = new Set();
      damageRef.current = createPristineVehicleDamage(0x2a);
      damageDirtyRef.current = false;
    }

    const bodyByName = useMemo(() => {
      const map = new Map<string, KhrBodySpec>();
      for (const b of bundle.bodies) map.set(b.nodeName, b);
      return map;
    }, [bundle.bodies]);

    // Snapshot rest-pose vertex coordinates without cloning GPU geometry until an impact actually deforms the car
    const deformableMeshes = useMemo<readonly DeformableMeshEntry[]>(() => {
      const entries: DeformableMeshEntry[] = [];
      const excludedRoots = new Set<THREE.Object3D>();
      for (const w of bundle.wheels) excludedRoots.add(w.object);
      for (const p of bundle.propellers) excludedRoots.add(p.object);

      bundle.scene.updateMatrixWorld(true);
      _sceneInvMat.copy(bundle.scene.matrixWorld).invert();

      const isExcluded = (obj: THREE.Object3D): boolean => {
        let cur: THREE.Object3D | null = obj;
        while (cur) {
          if (excludedRoots.has(cur)) return true;
          cur = cur.parent;
        }
        return false;
      };

      bundle.scene.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh) || isExcluded(obj)) return;
        const posAttr = obj.geometry.getAttribute("position");
        if (
          !(posAttr instanceof THREE.BufferAttribute) ||
          !(posAttr.array instanceof Float32Array) ||
          posAttr.count < 3
        ) {
          return;
        }
        _meshWorldPos.setFromMatrixPosition(obj.matrixWorld).applyMatrix4(_sceneInvMat);
        entries.push({
          mesh: obj,
          restPositions: new Float32Array(posAttr.array),
          partPivot: [_meshWorldPos.x, _meshWorldPos.y, _meshWorldPos.z],
          ownedGeometry: null,
        });
      });
      return entries;
    }, [bundle]);

    useEffect(() => {
      return () => {
        for (const entry of deformableMeshes) {
          entry.ownedGeometry?.dispose();
          entry.ownedGeometry = null;
        }
      };
    }, [deformableMeshes]);

    const handleChassisContactForce = useCallback(
      (payload: ContactForcePayload) => {
        const rb = innerVehicleRef.current?.body;
        const dt = rapierWorld.timestep;
        if (!rb || !(dt > 0) || !isLiveRapierBody(rapierWorld, rb)) return;
        const impulseNs = payload.totalForceMagnitude * dt;
        if (impulseNs < 450) return;

        const rot = rb.rotation();
        _invBodyQuat.set(rot.x, rot.y, rot.z, rot.w).normalize().invert();

        const fDir = payload.maxForceDirection;
        _hitNormalVec.set(fDir.x, fDir.y, fDir.z).applyQuaternion(_invBodyQuat);
        if (_hitNormalVec.lengthSq() > 1e-6) {
          _hitNormalVec.normalize();
        } else {
          _hitNormalVec.set(0, 0, -1);
        }

        const t = rb.translation();
        _hitLocalVec.set(bundle.centerOfMass[0], Math.max(0.45, bundle.centerOfMass[1]), bundle.centerOfMass[2]);
        if (payload.other.rigidBody) {
          const otherT = payload.other.rigidBody.translation();
          _dirLocalVec
            .set(otherT.x - t.x, otherT.y - t.y, otherT.z - t.z)
            .applyQuaternion(_invBodyQuat);
          if (_dirLocalVec.lengthSq() > 1e-4) {
            _dirLocalVec.normalize();
            _hitLocalVec.set(
              _dirLocalVec.x * 0.9,
              Math.max(0.35, 0.55 + _dirLocalVec.y * 0.3),
              _dirLocalVec.z * 1.85,
            );
          }
        }

        const prev = damageRef.current;
        const next = ratchetVehicleImpact(
          prev,
          [_hitLocalVec.x, _hitLocalVec.y, _hitLocalVec.z],
          [_hitNormalVec.x, _hitNormalVec.y, _hitNormalVec.z],
          impulseNs,
        );
        if (next !== prev) {
          damageRef.current = next;
          damageDirtyRef.current = true;
        }
      },
      [rapierWorld, bundle.centerOfMass],
    );

    useFrame(() => {
      // Observe @khr3/core/ecctrl KhrVehicleJoints breakaway runtime transitions
      const jh = jointsRef.current;
      if (jh && jh.hasJoints) {
        const names = jh.jointNames;
        for (let i = 0; i < names.length; i += 1) {
          const name = names[i]!;
          if (reportedDetachedRef.current.has(name)) continue;
          const rt = jh.getJointRuntime(name);
          if (!rt || !rt.detached) continue;

          reportedDetachedRef.current.add(name);
          const spec = bodyByName.get(name);
          const thresholdNs = spec?.breakaway?.breakImpulseNs ?? defaultBreakImpulseNs ?? 1600;

          const partBit = mapNodeNameToDetachedBit(name);
          if (partBit !== null) {
            const nextDmg = setPartDetachedBit(damageRef.current, partBit, true);
            if (nextDmg !== damageRef.current) {
              damageRef.current = nextDmg;
              damageDirtyRef.current = true;
            }
          }

          if (spec) {
            const inward: Vec3Tuple = [
              -Math.sign(spec.localPosition[0]) * 0.4,
              0,
              -Math.sign(spec.localPosition[2] || 1) * 0.9,
            ];
            const nextCrush = ratchetVehicleImpact(
              damageRef.current,
              spec.localPosition,
              inward,
              thresholdNs,
            );
            if (nextCrush !== damageRef.current) {
              damageRef.current = nextCrush;
              damageDirtyRef.current = true;
            }
          }

          const partRb = jh.getBody(name);
          const pt = partRb?.translation() ?? { x: position[0], y: position[1], z: position[2] };
          const pr = partRb?.rotation() ?? { x: 0, y: 0, z: 0, w: 1 };
          const lv = partRb?.linvel() ?? { x: 0, y: 0, z: 0 };
          const av = partRb?.angvel() ?? { x: 0, y: 0, z: 0 };

          onPanelDetachedRef.current?.({
            nodeName: name,
            role: spec?.role ?? rt.role ?? null,
            impulseNs: thresholdNs,
            thresholdNs,
            kinematics: {
              position: [pt.x, pt.y, pt.z],
              quaternion: [pr.x, pr.y, pr.z, pr.w],
              linearVelocity: [lv.x, lv.y, lv.z],
              angularVelocity: [av.x, av.y, av.z],
            },
          });
        }
      }

      if (damageDirtyRef.current) {
        damageDirtyRef.current = false;
        const damage = damageRef.current;
        for (let i = 0; i < deformableMeshes.length; i += 1) {
          const entry = deformableMeshes[i]!;
          if (!entry.ownedGeometry) {
            entry.ownedGeometry = entry.mesh.geometry.clone();
            entry.mesh.geometry = entry.ownedGeometry;
          }
          const posAttr = entry.ownedGeometry.getAttribute("position");
          if (!(posAttr instanceof THREE.BufferAttribute) || !(posAttr.array instanceof Float32Array)) {
            continue;
          }
          deformMeshPositionsDyadic(entry.restPositions, posAttr.array, damage, {
            partPivotInVehicle: entry.partPivot,
          });
          posAttr.needsUpdate = true;
          entry.ownedGeometry.computeVertexNormals();
        }
        onDamageChangeRef.current?.(damage);
      }
    });

    const handleVehicleRef = useCallback(
      (handle: EcctrlVehicleHandle | null) => {
        innerVehicleRef.current = handle;
        if (typeof forwardedRef === "function") {
          forwardedRef(handle);
        } else if (forwardedRef) {
          forwardedRef.current = handle;
        }
      },
      [forwardedRef],
    );

    return (
      <KhrVehicle
        vehicleRef={handleVehicleRef}
        jointsRef={jointsRef}
        bundle={bundle}
        position={position}
        {...(rotation ? { rotation } : {})}
        {...(quaternion ? { quaternion } : {})}
        enable={enable}
        enableCustomGravity={enableCustomGravity}
        {...(carConfig ? { carConfig } : {})}
        {...(droneConfig ? { droneConfig } : {})}
        {...(waterConfig ? { waterConfig } : {})}
        onContactForce={handleChassisContactForce}
        ccd
      />
    );
  },
);
