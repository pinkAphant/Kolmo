import React, { useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { useThree } from "@react-three/fiber";
import { CuboidCollider, RigidBody } from "@react-three/rapier";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import {
  buildRciZonePreviewLayout,
  type PlannedRciNetwork,
  type RciGlbPlacement,
  type RciLotOverlayDecal,
  type SnappedRciZoneBox,
} from "../core/rciZoning";
import type { RciArchetype } from "../types/protocol";
import {
  hasKolmoRemoteAssets,
  isKolmoAssetFailed,
  logMissingKolmoAssetsOnce,
  markKolmoAssetFailed,
  resolveKolmoGlbUrl,
} from "../kolmo/assetUrl";

const NOOP_RAYCAST = () => null;
const GLB_MAGIC_LE = 0x46546c67; // "glTF"
const _dummy = new THREE.Object3D();
const _color = new THREE.Color();

export const RCI_ARCHETYPE_HEX: Record<RciArchetype, string> = {
  residential: "#22c55e",
  commercial: "#3b82f6",
  industrial: "#eab308",
};

export interface BakedRciGlbTemplate {
  readonly asset: string;
  readonly opaqueGeo: THREE.BufferGeometry | null;
  readonly opaqueMat: THREE.MeshStandardMaterial | null;
  readonly emissiveGeo: THREE.BufferGeometry | null;
  readonly emissiveMat: THREE.MeshStandardMaterial | null;
  readonly glassGeo: THREE.BufferGeometry | null;
  readonly glassMat: THREE.MeshStandardMaterial | null;
}

const _glbLoader = new GLTFLoader();
const _templateCache = new Map<string, BakedRciGlbTemplate>();
const _inflightPromises = new Map<string, Promise<BakedRciGlbTemplate | null>>();

export function getCachedRciGlbTemplate(asset: string): BakedRciGlbTemplate | undefined {
  return _templateCache.get(asset);
}

function sanitizeAndBakeChildGeometry(
  mesh: THREE.Mesh,
  r: number,
  g: number,
  b: number,
): THREE.BufferGeometry | null {
  const src = mesh.geometry;
  if (!src || !src.getAttribute("position")) return null;

  const baked = src.index ? src.toNonIndexed() : src.clone();
  baked.applyMatrix4(mesh.matrixWorld);
  if (!baked.getAttribute("normal")) {
    baked.computeVertexNormals();
  }

  // Strip optional UV/tangent attributes so all sub-meshes in the GLB merge cleanly
  for (const attrName of Object.keys(baked.attributes)) {
    if (attrName !== "position" && attrName !== "normal") {
      baked.deleteAttribute(attrName);
    }
  }
  baked.morphAttributes = {};

  const count = baked.getAttribute("position").count;
  const colors = new Float32Array(count * 3);
  const existingColor = src.getAttribute("color");
  for (let i = 0; i < count; i++) {
    const vr = existingColor ? existingColor.getX(i) * r : r;
    const vg = existingColor ? existingColor.getY(i) * g : g;
    const vb = existingColor ? existingColor.getZ(i) * b : b;
    colors[i * 3] = vr;
    colors[i * 3 + 1] = vg;
    colors[i * 3 + 2] = vb;
  }
  baked.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  return baked;
}

function bakeParsedGltfTemplate(asset: string, root: THREE.Object3D): BakedRciGlbTemplate {
  root.updateMatrixWorld(true);

  const opaqueParts: THREE.BufferGeometry[] = [];
  const emissiveParts: THREE.BufferGeometry[] = [];
  const glassParts: THREE.BufferGeometry[] = [];

  let roughSum = 0;
  let metalSum = 0;
  let opaqueCount = 0;

  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    const rawMat = Array.isArray(mesh.material) ? mesh.material[0] : mesh.material;
    const stdMat = rawMat as THREE.MeshStandardMaterial | undefined;

    const baseCol = stdMat?.color ?? _color.setRGB(0.75, 0.75, 0.75);
    const emCol = stdMat?.emissive;
    const emInt = stdMat?.emissiveIntensity ?? 1.0;
    const isTransparent = Boolean(stdMat?.transparent && (stdMat.opacity ?? 1) < 0.96);
    const hasEmissive = Boolean(
      emCol && (emCol.r * emInt + emCol.g * emInt + emCol.b * emInt > 0.03),
    );

    if (isTransparent) {
      const part = sanitizeAndBakeChildGeometry(mesh, baseCol.r, baseCol.g, baseCol.b);
      if (part) glassParts.push(part);
    } else if (hasEmissive && emCol) {
      const er = Math.min(1.5, baseCol.r * 0.35 + emCol.r * emInt);
      const eg = Math.min(1.5, baseCol.g * 0.35 + emCol.g * emInt);
      const eb = Math.min(1.5, baseCol.b * 0.35 + emCol.b * emInt);
      const part = sanitizeAndBakeChildGeometry(mesh, er, eg, eb);
      if (part) emissiveParts.push(part);
    } else {
      const part = sanitizeAndBakeChildGeometry(mesh, baseCol.r, baseCol.g, baseCol.b);
      if (part) {
        opaqueParts.push(part);
        roughSum += stdMat?.roughness ?? 0.78;
        metalSum += stdMat?.metalness ?? 0.12;
        opaqueCount++;
      }
    }
  });

  const mergeAndDispose = (parts: THREE.BufferGeometry[]): THREE.BufferGeometry | null => {
    if (parts.length === 0) return null;
    const merged = parts.length === 1 ? parts[0]!.clone() : mergeGeometries(parts, false);
    for (const p of parts) p.dispose();
    merged?.computeBoundingSphere();
    return merged ?? null;
  };

  const opaqueGeo = mergeAndDispose(opaqueParts);
  const emissiveGeo = mergeAndDispose(emissiveParts);
  const glassGeo = mergeAndDispose(glassParts);

  const avgRough = opaqueCount > 0 ? roughSum / opaqueCount : 0.78;
  const avgMetal = opaqueCount > 0 ? Math.min(0.65, metalSum / opaqueCount) : 0.12;

  return {
    asset,
    opaqueGeo,
    opaqueMat: opaqueGeo
      ? new THREE.MeshStandardMaterial({
          vertexColors: true,
          roughness: avgRough,
          metalness: avgMetal,
        })
      : null,
    emissiveGeo,
    emissiveMat: emissiveGeo
      ? new THREE.MeshStandardMaterial({
          vertexColors: true,
          emissive: new THREE.Color("#ffffff"),
          emissiveIntensity: 0.45,
          roughness: 0.32,
          metalness: 0.1,
        })
      : null,
    glassGeo,
    glassMat: glassGeo
      ? new THREE.MeshStandardMaterial({
          vertexColors: true,
          transparent: true,
          opacity: 0.46,
          roughness: 0.14,
          metalness: 0.28,
          depthWrite: false,
        })
      : null,
  };
}

function loadBakedRciGlbTemplate(asset: string): Promise<BakedRciGlbTemplate | null> {
  const cached = _templateCache.get(asset);
  if (cached) return Promise.resolve(cached);

  if (!hasKolmoRemoteAssets()) {
    logMissingKolmoAssetsOnce("RciZoneRenderer");
    return Promise.resolve(null);
  }

  const url = resolveKolmoGlbUrl(asset);
  if (isKolmoAssetFailed(asset) || isKolmoAssetFailed(url)) {
    return Promise.resolve(null);
  }

  const existing = _inflightPromises.get(asset);
  if (existing) return existing;

  const promise = (async (): Promise<BakedRciGlbTemplate | null> => {
    try {
      const res = await fetch(url);
      if (!res.ok) {
        markKolmoAssetFailed(asset);
        markKolmoAssetFailed(url);
        return null;
      }
      const bytes = await res.arrayBuffer();
      if (bytes.byteLength < 12 || new DataView(bytes).getUint32(0, true) !== GLB_MAGIC_LE) {
        markKolmoAssetFailed(asset);
        markKolmoAssetFailed(url);
        return null;
      }
      const gltf = await _glbLoader.parseAsync(bytes, "");
      const template = bakeParsedGltfTemplate(asset, gltf.scene);
      _templateCache.set(asset, template);
      return template;
    } catch {
      markKolmoAssetFailed(asset);
      markKolmoAssetFailed(url);
      return null;
    } finally {
      _inflightPromises.delete(asset);
    }
  })();

  _inflightPromises.set(asset, promise);
  return promise;
}

/** Deduplicates overlapping lot overlays (keeping the newest zoned parcel) so coplanar quads never Z-fight. */
function deduplicateLotOverlays(
  overlays: readonly RciLotOverlayDecal[],
): readonly RciLotOverlayDecal[] {
  if (overlays.length <= 1) return overlays;
  const byCellKey = new Map<string, RciLotOverlayDecal>();
  for (let i = 0; i < overlays.length; i++) {
    const ov = overlays[i]!;
    const key = `${Math.round(ov.x * 2)}:${Math.round(ov.z * 2)}`;
    byCellKey.set(key, ov);
  }
  return Array.from(byCellKey.values());
}

function InstancedAssetLayer({
  geometry,
  material,
  placements,
  castShadow,
  receiveShadow,
  renderOrder = 0,
}: {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  placements: readonly RciGlbPlacement[];
  castShadow: boolean;
  receiveShadow: boolean;
  renderOrder?: number;
}) {
  const meshRef = useRef<THREE.InstancedMesh>(null);
  const { invalidate } = useThree();

  useEffect(() => {
    const mesh = meshRef.current;
    if (!mesh || placements.length === 0) return;
    mesh.count = placements.length;
    for (let i = 0; i < placements.length; i++) {
      const p = placements[i]!;
      _dummy.position.set(p.x, p.y, p.z);
      _dummy.rotation.set(0, p.rotY, 0);
      _dummy.scale.set(1, 1, 1);
      _dummy.updateMatrix();
      mesh.setMatrixAt(i, _dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    invalidate();
  }, [placements, invalidate]);

  if (placements.length === 0) return null;

  return (
    <instancedMesh
      ref={meshRef}
      args={[geometry, material, Math.max(1, placements.length)]}
      castShadow={castShadow}
      receiveShadow={receiveShadow}
      raycast={NOOP_RAYCAST}
      renderOrder={renderOrder}
    />
  );
}

/**
 * Deterministic flat ground parcel pad fills lifted +0.03m above graded `groundY`
 * with calibrated `polygonOffset` so zoned districts never Z-fight at any camera distance.
 */
function RciLotGroundPads({ overlays }: { overlays: readonly RciLotOverlayDecal[] }) {
  const meshRef = useRef<THREE.InstancedMesh>(null);
  const { invalidate } = useThree();
  const unitPlane = useMemo(() => {
    const g = new THREE.PlaneGeometry(1, 1);
    g.rotateX(-Math.PI * 0.5);
    return g;
  }, []);

  useEffect(() => {
    return () => unitPlane.dispose();
  }, [unitPlane]);

  useEffect(() => {
    const mesh = meshRef.current;
    if (!mesh || overlays.length === 0) return;
    mesh.count = overlays.length;
    const colors = new Float32Array(overlays.length * 3);

    for (let i = 0; i < overlays.length; i++) {
      const ov = overlays[i]!;
      // ov.y is already groundY + 0.03m; keep lifted cleanly above graded terrain
      _dummy.position.set(ov.x, ov.y, ov.z);
      _dummy.rotation.set(0, ov.rotY, 0);
      _dummy.scale.set(Math.max(0.5, ov.widthM), 1, Math.max(0.5, ov.depthM));
      _dummy.updateMatrix();
      mesh.setMatrixAt(i, _dummy.matrix);

      _color.set(RCI_ARCHETYPE_HEX[ov.archetype]);
      colors[i * 3] = _color.r;
      colors[i * 3 + 1] = _color.g;
      colors[i * 3 + 2] = _color.b;
    }

    mesh.instanceMatrix.needsUpdate = true;
    mesh.instanceColor = new THREE.InstancedBufferAttribute(colors, 3);
    mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
    invalidate();
  }, [overlays, invalidate]);

  if (overlays.length === 0) return null;

  return (
    <instancedMesh
      ref={meshRef}
      args={[unitPlane, undefined, Math.max(1, overlays.length)]}
      raycast={NOOP_RAYCAST}
      receiveShadow
      renderOrder={3}
    >
      <meshStandardMaterial
        color="#ffffff"
        roughness={0.92}
        metalness={0.02}
        transparent
        opacity={0.32}
        depthWrite={false}
        polygonOffset
        polygonOffsetFactor={-4}
        polygonOffsetUnits={-6}
      />
    </instancedMesh>
  );
}

/**
 * Deterministic flat ground parcel & street curb footprint outlines (`THREE.LineSegments`).
 * Renders crisp R/C/I parcel boundaries and 6m C12 street footprints when `VITE_KOLMO_ASSETS_BASE_URL`
 * is unset or `.glb` assets 404 — zero fake grey box buildings, zero flashing retry loops.
 */
function RciParcelFootprintOutlines({
  overlays,
  instances,
  showStreetFootprints,
}: {
  overlays: readonly RciLotOverlayDecal[];
  instances: readonly RciGlbPlacement[];
  showStreetFootprints: boolean;
}) {
  const streetTiles = useMemo(() => {
    if (!showStreetFootprints) return [];
    const byKey = new Map<string, RciGlbPlacement>();
    for (let i = 0; i < instances.length; i++) {
      const inst = instances[i]!;
      if (inst.subStyle === "street") {
        byKey.set(`${Math.round(inst.x)}:${Math.round(inst.z)}`, inst);
      }
    }
    return Array.from(byKey.values());
  }, [instances, showStreetFootprints]);

  const lineObj = useMemo(() => {
    // 4 edges (8 vertices) per lot rectangle + 1 frontage tick (2 vertices) = 10 vertices per lot;
    // 4 edges (8 vertices) per 6m street tile
    const totalVerts = overlays.length * 10 + streetTiles.length * 8;
    if (totalVerts === 0) return null;

    const positions = new Float32Array(totalVerts * 3);
    const colors = new Float32Array(totalVerts * 3);
    let ptr = 0;

    const pushSeg = (
      ax: number,
      ay: number,
      az: number,
      bx: number,
      by: number,
      bz: number,
      r: number,
      g: number,
      b: number,
    ) => {
      positions[ptr * 3] = ax;
      positions[ptr * 3 + 1] = ay;
      positions[ptr * 3 + 2] = az;
      colors[ptr * 3] = r;
      colors[ptr * 3 + 1] = g;
      colors[ptr * 3 + 2] = b;
      ptr++;

      positions[ptr * 3] = bx;
      positions[ptr * 3 + 1] = by;
      positions[ptr * 3 + 2] = bz;
      colors[ptr * 3] = r;
      colors[ptr * 3 + 1] = g;
      colors[ptr * 3 + 2] = b;
      ptr++;
    };

    for (let i = 0; i < overlays.length; i++) {
      const ov = overlays[i]!;
      const hw = Math.max(0.4, ov.widthM * 0.5);
      const hd = Math.max(0.4, ov.depthM * 0.5);
      const y = ov.y + 0.015;
      const c = Math.cos(ov.rotY);
      const s = Math.sin(ov.rotY);

      const toWorld = (lx: number, lz: number): [number, number] => [
        ov.x + lx * c + lz * s,
        ov.z - lx * s + lz * c,
      ];

      const [x0, z0] = toWorld(-hw, -hd);
      const [x1, z1] = toWorld(hw, -hd);
      const [x2, z2] = toWorld(hw, hd);
      const [x3, z3] = toWorld(-hw, hd);
      // Frontage curb-cut tick along +Z local parcel face
      const [fx0, fz0] = toWorld(-Math.min(1.1, hw * 0.45), hd - 0.25);
      const [fx1, fz1] = toWorld(Math.min(1.1, hw * 0.45), hd - 0.25);

      _color.set(RCI_ARCHETYPE_HEX[ov.archetype]).lerp(new THREE.Color("#ffffff"), 0.22);
      const r = _color.r;
      const g = _color.g;
      const b = _color.b;

      pushSeg(x0, y, z0, x1, y, z1, r, g, b);
      pushSeg(x1, y, z1, x2, y, z2, r, g, b);
      pushSeg(x2, y, z2, x3, y, z3, r, g, b);
      pushSeg(x3, y, z3, x0, y, z0, r, g, b);
      pushSeg(fx0, y, fz0, fx1, y, fz1, r, g, b);
    }

    const sr = 0.56;
    const sg = 0.74;
    const sb = 0.88;
    for (let i = 0; i < streetTiles.length; i++) {
      const st = streetTiles[i]!;
      const h = 2.92;
      const y = st.y + 0.018;
      const c = Math.cos(st.rotY);
      const s = Math.sin(st.rotY);
      const toWorld = (lx: number, lz: number): [number, number] => [
        st.x + lx * c + lz * s,
        st.z - lx * s + lz * c,
      ];
      const [x0, z0] = toWorld(-h, -h);
      const [x1, z1] = toWorld(h, -h);
      const [x2, z2] = toWorld(h, h);
      const [x3, z3] = toWorld(-h, h);
      pushSeg(x0, y, z0, x1, y, z1, sr, sg, sb);
      pushSeg(x1, y, z1, x2, y, z2, sr, sg, sb);
      pushSeg(x2, y, z2, x3, y, z3, sr, sg, sb);
      pushSeg(x3, y, z3, x0, y, z0, sr, sg, sb);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(positions.subarray(0, ptr * 3), 3));
    geo.setAttribute("color", new THREE.BufferAttribute(colors.subarray(0, ptr * 3), 3));
    geo.computeBoundingSphere();

    const mat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.88,
      depthWrite: false,
    });
    const lines = new THREE.LineSegments(geo, mat);
    lines.raycast = NOOP_RAYCAST;
    lines.renderOrder = 5;
    return { lines, geo, mat };
  }, [overlays, streetTiles]);

  useEffect(() => {
    return () => {
      lineObj?.geo.dispose();
      lineObj?.mat.dispose();
    };
  }, [lineObj]);

  if (!lineObj) return null;
  return <primitive object={lineObj.lines} />;
}

/**
 * High-Performance Instanced SimCity RCI District Renderer + Fixed Rapier Physics Colliders.
 * Batches every unique `/assets/glb/*.glb` across all zoned Residential, Commercial, and Industrial
 * neighborhoods into 1-3 instanced draw calls regardless of district count, and falls back
 * deterministically to flat ground parcel footprints when `VITE_KOLMO_ASSETS_BASE_URL` is unset.
 */
export function RciZoneRenderer({
  network,
  exportGroupRef,
}: {
  network: PlannedRciNetwork;
  exportGroupRef?: React.RefObject<THREE.Group | null>;
}) {
  const [loadRevision, setLoadRevision] = useState(0);
  const { invalidate } = useThree();

  const dedupedOverlays = useMemo(
    () => deduplicateLotOverlays(network.lotOverlays),
    [network.lotOverlays],
  );

  const groupedByAsset = useMemo(() => {
    const groups = new Map<string, RciGlbPlacement[]>();
    for (let i = 0; i < network.instances.length; i++) {
      const inst = network.instances[i]!;
      let arr = groups.get(inst.asset);
      if (!arr) {
        arr = [];
        groups.set(inst.asset, arr);
      }
      arr.push(inst);
    }
    return groups;
  }, [network.instances]);

  useEffect(() => {
    if (groupedByAsset.size === 0) return;
    if (!hasKolmoRemoteAssets()) {
      logMissingKolmoAssetsOnce("RciZoneRenderer");
      return;
    }

    let cancelled = false;
    const pendingAssets: string[] = [];
    groupedByAsset.forEach((_list, asset) => {
      if (!_templateCache.has(asset) && !isKolmoAssetFailed(asset)) {
        pendingAssets.push(asset);
      }
    });
    if (pendingAssets.length === 0) return;

    void Promise.all(pendingAssets.map((asset) => loadBakedRciGlbTemplate(asset))).then(
      (loaded) => {
        if (!cancelled && loaded.some((tpl) => tpl !== null)) {
          setLoadRevision((v) => v + 1);
          invalidate();
        }
      },
    );

    return () => {
      cancelled = true;
    };
  }, [groupedByAsset, invalidate]);

  const activeBatches = useMemo(() => {
    const list: Array<{
      asset: string;
      template: BakedRciGlbTemplate;
      placements: RciGlbPlacement[];
      isGroundSlab: boolean;
    }> = [];
    groupedByAsset.forEach((placements, asset) => {
      const template = _templateCache.get(asset);
      if (template && placements.length > 0) {
        const isGroundSlab = asset.startsWith("R_") || asset.startsWith("S_");
        list.push({ asset, template, placements, isGroundSlab });
      }
    });
    return list;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [groupedByAsset, loadRevision]);

  const hasStreetMeshes = useMemo(
    () => activeBatches.some((b) => b.asset.startsWith("R_")),
    [activeBatches],
  );

  // Only mount vertical building box colliders when remote building GLBs actually loaded;
  // always keep planar avenue slabs (`isGroundSlab`) active so vehicles drive smoothly across flat parcels.
  const activeColliders = useMemo(() => {
    if (activeBatches.length > 0) return network.colliders;
    return network.colliders.filter((c) => c.isGroundSlab);
  }, [activeBatches.length, network.colliders]);

  if (
    network.instances.length === 0 &&
    network.colliders.length === 0 &&
    dedupedOverlays.length === 0
  ) {
    return null;
  }

  return (
    <group ref={exportGroupRef} name="SimCityRciDistricts">
      <RciLotGroundPads overlays={dedupedOverlays} />
      <RciParcelFootprintOutlines
        overlays={dedupedOverlays}
        instances={network.instances}
        showStreetFootprints={!hasStreetMeshes}
      />

      {activeBatches.map(({ asset, template, placements, isGroundSlab }) => (
        <React.Fragment key={`${asset}-${placements.length}`}>
          {template.opaqueGeo && template.opaqueMat && (
            <InstancedAssetLayer
              geometry={template.opaqueGeo}
              material={template.opaqueMat}
              placements={placements}
              castShadow={!isGroundSlab}
              receiveShadow
            />
          )}
          {template.emissiveGeo && template.emissiveMat && (
            <InstancedAssetLayer
              geometry={template.emissiveGeo}
              material={template.emissiveMat}
              placements={placements}
              castShadow={false}
              receiveShadow={false}
            />
          )}
          {template.glassGeo && template.glassMat && (
            <InstancedAssetLayer
              geometry={template.glassGeo}
              material={template.glassMat}
              placements={placements}
              castShadow={false}
              receiveShadow={false}
              renderOrder={4}
            />
          )}
        </React.Fragment>
      ))}

      {activeColliders.length > 0 && (
        <RigidBody type="fixed" colliders={false} friction={0.88}>
          {activeColliders.map((col, idx) => (
            <CuboidCollider
              key={`${col.zoneId}-${idx}`}
              args={[col.hx, col.hy, col.hz]}
              position={[col.x, col.y, col.z]}
              rotation={[0, col.rotY, 0]}
            />
          ))}
        </RigidBody>
      )}
    </group>
  );
}

/**
 * Live SimCity C12 Cyclotomic Snap Drag-Box Preview:
 * Visualizes the exact 6m C12 street lanes, 3m sidewalks, and color-coded R/C/I buildable lots
 * snapped to the active 30° `SO(3)` cyclotomic lattice while hovering or dragging the mouse.
 */
export function RciZoneDragPreview({
  box,
  archetype,
  groundY,
}: {
  box: SnappedRciZoneBox;
  archetype: RciArchetype;
  groundY: number;
}) {
  const meshRef = useRef<THREE.InstancedMesh>(null);
  const { invalidate } = useThree();

  const cells = useMemo(() => buildRciZonePreviewLayout(box), [box]);

  const tileGeo = useMemo(() => {
    const g = new THREE.PlaneGeometry(5.65, 5.65);
    g.rotateX(-Math.PI * 0.5);
    return g;
  }, []);

  const borderGeo = useMemo(() => {
    const hw = box.widthM * 0.5;
    const hd = box.depthM * 0.5;
    const pts = [
      new THREE.Vector3(-hw, 0, -hd),
      new THREE.Vector3(hw, 0, -hd),
      new THREE.Vector3(hw, 0, hd),
      new THREE.Vector3(-hw, 0, hd),
      new THREE.Vector3(-hw, 0, -hd),
    ];
    return new THREE.BufferGeometry().setFromPoints(pts);
  }, [box.widthM, box.depthM]);

  useEffect(() => {
    return () => {
      tileGeo.dispose();
    };
  }, [tileGeo]);

  useEffect(() => {
    return () => {
      borderGeo.dispose();
    };
  }, [borderGeo]);

  useEffect(() => {
    const mesh = meshRef.current;
    if (!mesh || cells.length === 0) return;
    mesh.count = cells.length;
    const colors = new Float32Array(cells.length * 3);
    const lotHex = RCI_ARCHETYPE_HEX[archetype];

    for (let i = 0; i < cells.length; i++) {
      const cell = cells[i]!;
      _dummy.position.set(cell.x, groundY + 0.24, cell.z);
      _dummy.rotation.set(0, cell.rotY, 0);
      _dummy.scale.set(1, 1, 1);
      _dummy.updateMatrix();
      mesh.setMatrixAt(i, _dummy.matrix);

      if (cell.role === "street") {
        _color.set("#38bdf8");
      } else if (cell.role === "sidewalk") {
        _color.set("#e2e8f0");
      } else {
        _color.set(lotHex);
      }
      colors[i * 3] = _color.r;
      colors[i * 3 + 1] = _color.g;
      colors[i * 3 + 2] = _color.b;
    }

    mesh.instanceMatrix.needsUpdate = true;
    mesh.instanceColor = new THREE.InstancedBufferAttribute(colors, 3);
    mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
    invalidate();
  }, [cells, archetype, groundY, invalidate]);

  const borderColor = RCI_ARCHETYPE_HEX[archetype];

  const borderMat = useMemo(
    () => new THREE.LineBasicMaterial({ color: borderColor, depthWrite: false }),
    [borderColor],
  );

  useEffect(() => {
    return () => {
      borderMat.dispose();
    };
  }, [borderMat]);

  const borderLine = useMemo(() => {
    const ln = new THREE.Line(borderGeo, borderMat);
    ln.raycast = NOOP_RAYCAST;
    ln.renderOrder = 7;
    return ln;
  }, [borderGeo, borderMat]);

  return (
    <group name="RciZoneDragPreview">
      <instancedMesh
        ref={meshRef}
        args={[tileGeo, undefined, Math.max(1, cells.length)]}
        raycast={NOOP_RAYCAST}
        renderOrder={6}
      >
        <meshBasicMaterial
          color="#ffffff"
          transparent
          opacity={0.48}
          depthWrite={false}
          polygonOffset
          polygonOffsetFactor={-6}
          polygonOffsetUnits={-8}
        />
      </instancedMesh>

      <primitive
        object={borderLine}
        position={[box.cx, groundY + 0.35, box.cz]}
        rotation={[0, box.yawRad, 0]}
      />
    </group>
  );
}
