import { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import {
  assertSceneIdentityWorldScale,
  cloneKhrBundle,
  disposeKhrBundle,
  loadKhrGlb,
  type KhrAssetBundle,
  type KhrBodySpec,
} from "@khr3/core";

export type Vec3Tuple = [number, number, number];
export type QuatTuple = [number, number, number, number];

export interface DetachedPanelKinematics {
  readonly position: Vec3Tuple;
  readonly quaternion: QuatTuple;
  readonly linearVelocity: Vec3Tuple;
  readonly angularVelocity: Vec3Tuple;
}

const _bodyPos = new THREE.Vector3();
const _bodyQuat = new THREE.Quaternion();
const _localPos = new THREE.Vector3();
const _localQuat = new THREE.Quaternion();
const _worldPos = new THREE.Vector3();
const _worldQuat = new THREE.Quaternion();
const _linVel = new THREE.Vector3();
const _angVel = new THREE.Vector3();
const _r = new THREE.Vector3();
const _omegaCrossR = new THREE.Vector3();

import {
  isKolmoAssetFailed,
  markKolmoAssetFailed,
} from "./assetUrl";

const GLB_MAGIC_LE = 0x46546c67; // "glTF"

function assertValidGlbBytes(bytes: ArrayBuffer, label: string): void {
  if (bytes.byteLength < 12) {
    throw new Error(`loadKolmoGlb: "${label}" is too small (${bytes.byteLength} bytes)`);
  }
  const magic = new DataView(bytes).getUint32(0, true);
  if (magic !== GLB_MAGIC_LE) {
    throw new Error(`loadKolmoGlb: "${label}" is not a binary .glb payload`);
  }
}

/**
 * Loads a Khronos `KHR_physics_rigid_bodies` `.glb` from a URL, `ArrayBuffer`, or `Uint8Array`
 * and enforces strict `[1, 1, 1]` SI unit scale on every node in the loaded scene.
 */
export async function loadKolmoGlb(
  source: string | ArrayBuffer | Uint8Array,
): Promise<KhrAssetBundle> {
  let bytes: ArrayBuffer;
  if (typeof source === "string") {
    const cacheable = !source.startsWith("blob:");
    if (cacheable && isKolmoAssetFailed(source)) {
      throw new Error(`loadKolmoGlb: "${source}" previously failed and is cached offline`);
    }
    let res: Response;
    try {
      res = await fetch(source);
    } catch (err) {
      if (cacheable) markKolmoAssetFailed(source);
      throw err;
    }
    if (!res.ok) {
      if (cacheable) markKolmoAssetFailed(source);
      throw new Error(`loadKolmoGlb: failed to fetch "${source}" (${res.status} ${res.statusText})`);
    }
    bytes = await res.arrayBuffer();
    try {
      assertValidGlbBytes(bytes, source);
    } catch (err) {
      if (cacheable) markKolmoAssetFailed(source);
      throw err;
    }
  } else if (source instanceof Uint8Array) {
    const copy = new Uint8Array(source.byteLength);
    copy.set(source);
    bytes = copy.buffer;
  } else {
    bytes = source;
  }

  const bundle = await loadKhrGlb(bytes);
  bundle.scene.updateMatrixWorld(true);
  assertSceneIdentityWorldScale(bundle.scene);
  return bundle;
}

/**
 * React hook that loads a `.glb` URL into a validated `[1, 1, 1]` SI `KhrAssetBundle`
 * with StrictMode-safe microtask disposal.
 */
export function useKolmoGlb(url: string | null | undefined): {
  readonly bundle: KhrAssetBundle | null;
  readonly error: Error | null;
  readonly loading: boolean;
} {
  const [bundle, setBundle] = useState<KhrAssetBundle | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [loading, setLoading] = useState(Boolean(url));

  useEffect(() => {
    if (!url) {
      setBundle(null);
      setError(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);

    loadKolmoGlb(url)
      .then((loaded) => {
        if (cancelled) {
          disposeKhrBundle(loaded, { disposeTemplate: true });
          return;
        }
        setBundle(loaded);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof Error ? err : new Error(String(err)));
        setBundle(null);
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [url]);

  const activeBundleRef = useRef<KhrAssetBundle | null>(null);
  useEffect(() => {
    activeBundleRef.current = bundle;
    return () => {
      if (!bundle) return;
      if (activeBundleRef.current === bundle) {
        activeBundleRef.current = null;
      }
      queueMicrotask(() => {
        if (activeBundleRef.current !== bundle) {
          disposeKhrBundle(bundle, { disposeTemplate: true });
        }
      });
    };
  }, [bundle]);

  return { bundle, error, loading };
}

/**
 * StrictMode-safe `cloneKhrBundle` wrapper: shares GPU buffers from `template`,
 * never disposes a live clone during React StrictMode double-effects, and disposes
 * replaced clones cleanly when `template` changes.
 */
export function useClonedKolmoBundle(template: KhrAssetBundle): KhrAssetBundle {
  const bundle = useMemo(() => {
    const cloned = cloneKhrBundle(template);
    cloned.scene.updateMatrixWorld(true);
    assertSceneIdentityWorldScale(cloned.scene);
    return cloned;
  }, [template]);

  const activeBundleRef = useRef<KhrAssetBundle | null>(null);
  useEffect(() => {
    activeBundleRef.current = bundle;
    return () => {
      if (activeBundleRef.current === bundle) {
        activeBundleRef.current = null;
      }
      queueMicrotask(() => {
        if (activeBundleRef.current !== bundle) {
          disposeKhrBundle(bundle);
        }
      });
    };
  }, [bundle]);

  return bundle;
}

/**
 * Composes a vehicle rigid body's world pose with a child panel's local pose
 * in vehicle-root coordinates into world position + quaternion tuples.
 */
export function composePanelWorldTransform(
  bodyPosition: { readonly x: number; readonly y: number; readonly z: number },
  bodyRotation: { readonly x: number; readonly y: number; readonly z: number; readonly w: number },
  localPosition: readonly [number, number, number],
  localQuaternion: readonly [number, number, number, number] = [0, 0, 0, 1],
): { readonly position: Vec3Tuple; readonly quaternion: QuatTuple } {
  _bodyPos.set(bodyPosition.x, bodyPosition.y, bodyPosition.z);
  _bodyQuat.set(bodyRotation.x, bodyRotation.y, bodyRotation.z, bodyRotation.w).normalize();
  _localPos.set(localPosition[0], localPosition[1], localPosition[2]);
  _localQuat.set(localQuaternion[0], localQuaternion[1], localQuaternion[2], localQuaternion[3]).normalize();

  _worldPos.copy(_localPos).applyQuaternion(_bodyQuat).add(_bodyPos);
  _worldQuat.copy(_bodyQuat).multiply(_localQuat).normalize();

  return {
    position: [_worldPos.x, _worldPos.y, _worldPos.z],
    quaternion: [_worldQuat.x, _worldQuat.y, _worldQuat.z, _worldQuat.w],
  };
}

/**
 * Exact rigid-body release kinematics for a detaching panel:
 * `v_panel = v + ω × (p - worldCom)`, `ω_panel = ω`.
 */
export function computeDetachedPanelVelocity(
  bodyLinVel: { readonly x: number; readonly y: number; readonly z: number },
  bodyAngVel: { readonly x: number; readonly y: number; readonly z: number },
  worldCom: { readonly x: number; readonly y: number; readonly z: number },
  panelWorldPoint: readonly [number, number, number],
): { readonly linearVelocity: Vec3Tuple; readonly angularVelocity: Vec3Tuple } {
  _linVel.set(bodyLinVel.x, bodyLinVel.y, bodyLinVel.z);
  _angVel.set(bodyAngVel.x, bodyAngVel.y, bodyAngVel.z);
  _r.set(
    panelWorldPoint[0] - worldCom.x,
    panelWorldPoint[1] - worldCom.y,
    panelWorldPoint[2] - worldCom.z,
  );
  _omegaCrossR.crossVectors(_angVel, _r);
  _linVel.add(_omegaCrossR);

  return {
    linearVelocity: [_linVel.x, _linVel.y, _linVel.z],
    angularVelocity: [_angVel.x, _angVel.y, _angVel.z],
  };
}

/**
 * Computes both world pose and release velocity for a detaching `KhrBodySpec` panel
 * from the parent `<EcctrlVehicle>` Rapier rigid body state.
 */
export function computeDetachedPanelKinematics(
  bodyPosition: { readonly x: number; readonly y: number; readonly z: number },
  bodyRotation: { readonly x: number; readonly y: number; readonly z: number; readonly w: number },
  bodyLinVel: { readonly x: number; readonly y: number; readonly z: number },
  bodyAngVel: { readonly x: number; readonly y: number; readonly z: number },
  worldCom: { readonly x: number; readonly y: number; readonly z: number },
  panel: Pick<KhrBodySpec, "localPosition" | "localQuaternion" | "centerOfMass">,
): DetachedPanelKinematics {
  const pose = composePanelWorldTransform(
    bodyPosition,
    bodyRotation,
    panel.localPosition,
    panel.localQuaternion,
  );
  const comLocal: Vec3Tuple = [
    panel.localPosition[0] + panel.centerOfMass[0],
    panel.localPosition[1] + panel.centerOfMass[1],
    panel.localPosition[2] + panel.centerOfMass[2],
  ];
  const comWorld = composePanelWorldTransform(
    bodyPosition,
    bodyRotation,
    comLocal,
    panel.localQuaternion,
  ).position;

  const vel = computeDetachedPanelVelocity(bodyLinVel, bodyAngVel, worldCom, comWorld);
  return {
    position: pose.position,
    quaternion: pose.quaternion,
    linearVelocity: vel.linearVelocity,
    angularVelocity: vel.angularVelocity,
  };
}

/**
 * Evaluates whether a Rapier `onContactForce` event meets or exceeds a panel's break impulse threshold:
 * `impulseNs = totalForceMagnitude * dt >= breakImpulseNs`.
 */
export function exceedsBreakImpulse(
  totalForceMagnitude: number,
  timestepSeconds: number,
  breakImpulseNs: number,
): boolean {
  if (
    !Number.isFinite(totalForceMagnitude) ||
    !Number.isFinite(timestepSeconds) ||
    !Number.isFinite(breakImpulseNs)
  ) {
    return false;
  }
  if (totalForceMagnitude <= 0 || timestepSeconds <= 0 || breakImpulseNs <= 0) {
    return false;
  }
  return totalForceMagnitude * timestepSeconds >= breakImpulseNs;
}
