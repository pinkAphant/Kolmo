import * as THREE from 'three';
import {
  BodySocketId,
  RagdollSegmentId,
  RagdollSegmentSpec,
  VrmHumanoidBoneName,
} from '../types/bodySchema';

function buildBoneMappings(
  bones: Partial<Record<VrmHumanoidBoneName, THREE.Bone>>,
  skeleton: THREE.Skeleton | null
): {
  boneIdxToSeg: Map<number, RagdollSegmentId>;
  boneObjToSeg: Map<THREE.Object3D, RagdollSegmentId>;
} {
  const boneIdxToSeg = new Map<number, RagdollSegmentId>();
  const boneObjToSeg = new Map<THREE.Object3D, RagdollSegmentId>();

  const vrmToSeg: Partial<Record<VrmHumanoidBoneName, RagdollSegmentId>> = {
    hips: 'Ragdoll_Pelvis',
    spine: 'Ragdoll_Torso',
    chest: 'Ragdoll_Torso',
    upperChest: 'Ragdoll_Torso',
    neck: 'Ragdoll_Head',
    head: 'Ragdoll_Head',
    leftEye: 'Ragdoll_Head',
    rightEye: 'Ragdoll_Head',
    jaw: 'Ragdoll_Head',
    leftShoulder: 'Ragdoll_UpperArm_L',
    leftUpperArm: 'Ragdoll_UpperArm_L',
    leftLowerArm: 'Ragdoll_Forearm_L',
    leftHand: 'Ragdoll_Forearm_L',
    rightShoulder: 'Ragdoll_UpperArm_R',
    rightUpperArm: 'Ragdoll_UpperArm_R',
    rightLowerArm: 'Ragdoll_Forearm_R',
    rightHand: 'Ragdoll_Forearm_R',
    leftUpperLeg: 'Ragdoll_Thigh_L',
    leftLowerLeg: 'Ragdoll_Shank_L',
    leftFoot: 'Ragdoll_Foot_L',
    leftToes: 'Ragdoll_Foot_L',
    rightUpperLeg: 'Ragdoll_Thigh_R',
    rightLowerLeg: 'Ragdoll_Shank_R',
    rightFoot: 'Ragdoll_Foot_R',
    rightToes: 'Ragdoll_Foot_R',
  };

  for (const [k, seg] of Object.entries(vrmToSeg) as Array<[VrmHumanoidBoneName, RagdollSegmentId]>) {
    const b = bones[k];
    if (b) boneObjToSeg.set(b, seg);
  }

  if (skeleton) {
    skeleton.bones.forEach((b, idx) => {
      let cur: THREE.Object3D | null = b;
      while (cur) {
        const seg = boneObjToSeg.get(cur);
        if (seg) {
          boneIdxToSeg.set(idx, seg);
          boneObjToSeg.set(b, seg);
          return;
        }
        cur = cur.parent;
      }
      boneIdxToSeg.set(idx, 'Ragdoll_Torso');
    });
  }

  return { boneIdxToSeg, boneObjToSeg };
}

function resolveRigidAncestorSegment(
  obj: THREE.Object3D,
  stopAt: THREE.Object3D,
  boneObjToSeg: Map<THREE.Object3D, RagdollSegmentId>
): RagdollSegmentId | null {
  let cur: THREE.Object3D | null = obj;
  while (cur && cur !== stopAt) {
    if (typeof cur.userData?.ragdollSegmentId === 'string') {
      return cur.userData.ragdollSegmentId as RagdollSegmentId;
    }
    const seg = boneObjToSeg.get(cur);
    if (seg) return seg;
    cur = cur.parent;
  }
  return null;
}

function classifyStaticCentroid(x: number, y: number, heightM: number): RagdollSegmentId {
  const yn = y / Math.max(heightM, 1e-4);
  if (yn >= 0.84) return 'Ragdoll_Head';
  if (yn >= 0.54) {
    if (x > 0.16 * (heightM / 1.75)) return yn > 0.68 ? 'Ragdoll_UpperArm_L' : 'Ragdoll_Forearm_L';
    if (x < -0.16 * (heightM / 1.75)) return yn > 0.68 ? 'Ragdoll_UpperArm_R' : 'Ragdoll_Forearm_R';
    return 'Ragdoll_Torso';
  }
  if (yn >= 0.46) return 'Ragdoll_Pelvis';
  const left = x >= 0;
  if (yn >= 0.27) return left ? 'Ragdoll_Thigh_L' : 'Ragdoll_Thigh_R';
  if (yn >= 0.06) return left ? 'Ragdoll_Shank_L' : 'Ragdoll_Shank_R';
  return left ? 'Ragdoll_Foot_L' : 'Ragdoll_Foot_R';
}

interface CpuReadableImage {
  data: ArrayLike<number>;
  width: number;
  height: number;
}

function getCpuImage(mat: THREE.Material | undefined): CpuReadableImage | null {
  const std = mat as THREE.MeshStandardMaterial | undefined;
  const img = std?.map?.image as Partial<CpuReadableImage> | undefined;
  if (
    img &&
    img.data &&
    typeof img.width === 'number' &&
    typeof img.height === 'number' &&
    img.width > 0 &&
    img.height > 0
  ) {
    return img as CpuReadableImage;
  }
  return null;
}

const _sampleColor = new THREE.Color();
const _texColor = new THREE.Color();
const _vtxColor = new THREE.Color();

function sampleLinearVertexColor(
  mat: THREE.Material | undefined,
  cpuImg: CpuReadableImage | null,
  colAttr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined,
  uvAttr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined,
  vi: number
): [number, number, number] {
  const std = mat as THREE.MeshStandardMaterial | undefined;
  if (std?.color instanceof THREE.Color) {
    _sampleColor.copy(std.color);
  } else {
    _sampleColor.setRGB(0.76, 0.78, 0.82);
  }

  if (colAttr) {
    _vtxColor.setRGB(colAttr.getX(vi), colAttr.getY(vi), colAttr.getZ(vi));
    _sampleColor.multiply(_vtxColor);
  }

  if (cpuImg && uvAttr) {
    let u = uvAttr.getX(vi);
    let v = uvAttr.getY(vi);
    u = u - Math.floor(u);
    v = Math.max(0, Math.min(1, v));
    const px = Math.min(cpuImg.width - 1, Math.max(0, Math.floor(u * cpuImg.width)));
    const py = Math.min(cpuImg.height - 1, Math.max(0, Math.floor(v * cpuImg.height)));
    const stride = cpuImg.data.length >= cpuImg.width * cpuImg.height * 4 ? 4 : 3;
    const base = (py * cpuImg.width + px) * stride;
    _texColor.setRGB(
      (cpuImg.data[base] ?? 255) / 255,
      (cpuImg.data[base + 1] ?? 255) / 255,
      (cpuImg.data[base + 2] ?? 255) / 255,
      THREE.SRGBColorSpace
    );
    _sampleColor.multiply(_texColor);
  }

  return [_sampleColor.r, _sampleColor.g, _sampleColor.b];
}

/**
 * Partitions any `SkinnedMesh` (by dominant `skinWeight` bone index), rigid bone-attached child mesh
 * (head, hair, eyes, teeth, prosthetics), or unrigged static mesh (by anatomical Y/X watershed bands)
 * into a strict 13-body parent->child rigid hierarchy with baked `[1, 1, 1]` scale and preserved
 * per-vertex skin/outfit/prosthetic diffuse colors (`COLOR_0`), ready for `@khr3/core` `exportKhrGlb`.
 */
export function partitionSkinnedMeshToRagdoll(
  sourceRoot: THREE.Object3D,
  skinnedMesh: THREE.SkinnedMesh | null,
  bones: Partial<Record<VrmHumanoidBoneName, THREE.Bone>>,
  ragdollSpecs: readonly RagdollSegmentSpec[],
  sockets: Record<BodySocketId, THREE.Object3D>
): {
  ragdollRoot: THREE.Group;
  ragdollNodes: Map<RagdollSegmentId, THREE.Group>;
} {
  sourceRoot.updateMatrixWorld(true);
  const fullBox = new THREE.Box3().setFromObject(sourceRoot);
  const heightM = Math.max(fullBox.max.y - fullBox.min.y, 0.5);

  const ragdollRoot = new THREE.Group();
  ragdollRoot.name = 'RagdollRoot_Partitioned';
  const ragdollNodes = new Map<RagdollSegmentId, THREE.Group>();
  const worldPosBySeg = new Map<RagdollSegmentId, THREE.Vector3>();

  // Default fallback anatomical positions if a bone is missing (e.g. unrigged static GLB)
  const s = heightM / 1.75;
  const fallbackPos: Record<RagdollSegmentId, [number, number, number]> = {
    Ragdoll_Pelvis: [0, 0.93 * s, 0],
    Ragdoll_Torso: [0, 1.05 * s, 0],
    Ragdoll_Head: [0, 1.54 * s, 0],
    Ragdoll_UpperArm_L: [0.21 * s, 1.42 * s, 0],
    Ragdoll_Forearm_L: [0.21 * s, 1.12 * s, 0],
    Ragdoll_UpperArm_R: [-0.21 * s, 1.42 * s, 0],
    Ragdoll_Forearm_R: [-0.21 * s, 1.12 * s, 0],
    Ragdoll_Thigh_L: [0.105 * s, 0.93 * s, 0],
    Ragdoll_Shank_L: [0.105 * s, 0.50 * s, 0],
    Ragdoll_Foot_L: [0.105 * s, 0.072 * s, 0],
    Ragdoll_Thigh_R: [-0.105 * s, 0.93 * s, 0],
    Ragdoll_Shank_R: [-0.105 * s, 0.50 * s, 0],
    Ragdoll_Foot_R: [-0.105 * s, 0.072 * s, 0],
  };

  for (const seg of ragdollSpecs) {
    const wp = new THREE.Vector3(...fallbackPos[seg.id]);
    const bone = bones[seg.vrmBone];
    if (bone) bone.getWorldPosition(wp);
    worldPosBySeg.set(seg.id, wp);

    const grp = new THREE.Group();
    grp.name = seg.id;
    grp.userData.ragdollSegmentId = seg.id;
    grp.userData.damageMultiplier = seg.damageMultiplier;
    if (seg.parentId) {
      const pGrp = ragdollNodes.get(seg.parentId)!;
      const pWp = worldPosBySeg.get(seg.parentId)!;
      grp.position.copy(wp).sub(pWp);
      pGrp.add(grp);
    } else {
      grp.position.copy(wp);
      ragdollRoot.add(grp);
    }
    ragdollNodes.set(seg.id, grp);
  }
  ragdollRoot.updateMatrixWorld(true);

  const { boneIdxToSeg, boneObjToSeg } = buildBoneMappings(bones, skinnedMesh?.skeleton ?? null);
  const posBuckets = new Map<RagdollSegmentId, number[]>();
  const colBuckets = new Map<RagdollSegmentId, number[]>();
  const wardrobeBuckets = new Map<
    string,
    { baseName: string; segId: RagdollSegmentId; pos: number[]; col: number[] }
  >();
  for (const seg of ragdollSpecs) {
    posBuckets.set(seg.id, []);
    colBuckets.set(seg.id, []);
  }

  const vA = new THREE.Vector3();
  const vB = new THREE.Vector3();
  const vC = new THREE.Vector3();

  sourceRoot.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry || mesh.visible === false) return;
    const isWardrobeMesh = mesh.name.startsWith('Wardrobe_') || mesh.parent?.name === 'EquippedWardrobe';
    const wardrobeBaseName = isWardrobeMesh
      ? (mesh.name.startsWith('Wardrobe_') ? mesh.name : `Wardrobe_${mesh.name}`).replace(/[^a-zA-Z0-9_-]/g, '_')
      : null;
    const pos = mesh.geometry.getAttribute('position');
    if (!pos || pos.count < 3) return;
    const idxAttr = mesh.geometry.index;
    const uvAttr = mesh.geometry.getAttribute('uv');
    const colAttr = mesh.geometry.getAttribute('color');
    const skinIdx = mesh.geometry.getAttribute('skinIndex');
    const skinWgt = mesh.geometry.getAttribute('skinWeight');
    const triCount = idxAttr ? Math.floor(idxAttr.count / 3) : Math.floor(pos.count / 3);
    const rigidAncestorSeg = resolveRigidAncestorSegment(mesh, sourceRoot, boneObjToSeg);

    const matList = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const cpuImgs = matList.map((m) => getCpuImage(m));
    const groups = mesh.geometry.groups;

    const resolveMatSlot = (vertOffset: number): number => {
      if (matList.length <= 1 || groups.length === 0) return 0;
      for (let gi = 0; gi < groups.length; gi++) {
        const g = groups[gi];
        if (vertOffset >= g.start && vertOffset < g.start + g.count) {
          return Math.min(matList.length - 1, Math.max(0, g.materialIndex ?? 0));
        }
      }
      return 0;
    };

    for (let t = 0; t < triCount; t++) {
      const i0 = idxAttr ? idxAttr.getX(t * 3) : t * 3;
      const i1 = idxAttr ? idxAttr.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = idxAttr ? idxAttr.getX(t * 3 + 2) : t * 3 + 2;

      vA.fromBufferAttribute(pos, i0).applyMatrix4(mesh.matrixWorld);
      vB.fromBufferAttribute(pos, i1).applyMatrix4(mesh.matrixWorld);
      vC.fromBufferAttribute(pos, i2).applyMatrix4(mesh.matrixWorld);

      let segId: RagdollSegmentId;
      if (skinIdx && skinWgt && boneIdxToSeg.size > 0) {
        let bestSlot = 0;
        let bestW = -1;
        for (let k = 0; k < 4; k++) {
          const w = k === 0 ? skinWgt.getX(i0) : k === 1 ? skinWgt.getY(i0) : k === 2 ? skinWgt.getZ(i0) : skinWgt.getW(i0);
          if (w > bestW) {
            bestW = w;
            bestSlot = k;
          }
        }
        const bIdx =
          bestSlot === 0
            ? skinIdx.getX(i0)
            : bestSlot === 1
              ? skinIdx.getY(i0)
              : bestSlot === 2
                ? skinIdx.getZ(i0)
                : skinIdx.getW(i0);
        segId = boneIdxToSeg.get(Math.round(bIdx)) ?? 'Ragdoll_Torso';
      } else if (rigidAncestorSeg) {
        segId = rigidAncestorSeg;
      } else {
        const cx = (vA.x + vB.x + vC.x) / 3;
        const cy = (vA.y + vB.y + vC.y) / 3;
        segId = classifyStaticCentroid(cx, cy - fullBox.min.y, heightM);
      }

      const mSlot = resolveMatSlot(t * 3);
      const activeMat = matList[mSlot];
      const activeImg = cpuImgs[mSlot];
      const c0 = sampleLinearVertexColor(activeMat, activeImg, colAttr, uvAttr, i0);
      const c1 = sampleLinearVertexColor(activeMat, activeImg, colAttr, uvAttr, i1);
      const c2 = sampleLinearVertexColor(activeMat, activeImg, colAttr, uvAttr, i2);

      if (wardrobeBaseName) {
        const wKey = `${wardrobeBaseName}::${segId}`;
        let bucket = wardrobeBuckets.get(wKey);
        if (!bucket) {
          bucket = { baseName: wardrobeBaseName, segId, pos: [], col: [] };
          wardrobeBuckets.set(wKey, bucket);
        }
        bucket.pos.push(vA.x, vA.y, vA.z, vB.x, vB.y, vB.z, vC.x, vC.y, vC.z);
        bucket.col.push(
          c0[0], c0[1], c0[2],
          c1[0], c1[1], c1[2],
          c2[0], c2[1], c2[2]
        );
      } else {
        posBuckets.get(segId)!.push(vA.x, vA.y, vA.z, vB.x, vB.y, vB.z, vC.x, vC.y, vC.z);
        colBuckets.get(segId)!.push(
          c0[0], c0[1], c0[2],
          c1[0], c1[1], c1[2],
          c2[0], c2[1], c2[2]
        );
      }
    }
  });

  const sharedMat = new THREE.MeshStandardMaterial({
    name: 'Mat_PartitionedRagdoll',
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.72,
    metalness: 0.08,
    flatShading: true,
  });

  const inv = new THREE.Matrix4();
  for (const seg of ragdollSpecs) {
    const grp = ragdollNodes.get(seg.id)!;
    inv.copy(grp.matrixWorld).invert();
    const coords = posBuckets.get(seg.id) ?? [];
    const cols = colBuckets.get(seg.id) ?? [];

    let geo: THREE.BufferGeometry;
    if (coords.length >= 9) {
      geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(coords), 3));
      geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(cols), 3));
      geo.applyMatrix4(inv);
      geo.computeVertexNormals();
    } else {
      // Fallback proxy mesh matching the collider so every rigid segment has visible geometry
      const c = seg.collider;
      geo =
        c.kind === 'box' && c.size
          ? new THREE.BoxGeometry(c.size[0], c.size[1], c.size[2])
          : new THREE.CapsuleGeometry(c.radius ?? 0.05, c.height ?? 0.12, 4, 8);
      geo.translate(c.offset[0], c.offset[1], c.offset[2]);
      const vCount = geo.getAttribute('position').count;
      const fallbackColors = new Float32Array(vCount * 3);
      for (let i = 0; i < vCount; i++) {
        fallbackColors[i * 3] = 0.52;
        fallbackColors[i * 3 + 1] = 0.56;
        fallbackColors[i * 3 + 2] = 0.62;
      }
      geo.setAttribute('color', new THREE.BufferAttribute(fallbackColors, 3));
    }

    const segMesh = new THREE.Mesh(geo, sharedMat);
    segMesh.name = `${seg.id}_Mesh`;
    segMesh.castShadow = true;
    segMesh.receiveShadow = true;
    grp.add(segMesh);
  }

  for (const bucket of wardrobeBuckets.values()) {
    if (bucket.pos.length < 9) continue;
    const grp = ragdollNodes.get(bucket.segId);
    if (!grp) continue;
    inv.copy(grp.matrixWorld).invert();
    const wGeo = new THREE.BufferGeometry();
    wGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(bucket.pos), 3));
    wGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(bucket.col), 3));
    wGeo.applyMatrix4(inv);
    wGeo.computeVertexNormals();
    const wMesh = new THREE.Mesh(wGeo, sharedMat);
    wMesh.name = `${bucket.baseName}_${bucket.segId}`;
    wMesh.castShadow = true;
    wMesh.receiveShadow = true;
    grp.add(wMesh);
  }

  // Mirror BODY_SOCKET_IDS onto ragdoll segments
  const socketTarget: Record<BodySocketId, RagdollSegmentId> = {
    Socket_Hand_R: 'Ragdoll_Forearm_R',
    Socket_Hand_L: 'Ragdoll_Forearm_L',
    Socket_Head: 'Ragdoll_Head',
    Socket_Back: 'Ragdoll_Torso',
    Socket_Grip_R: 'Ragdoll_Forearm_R',
    Socket_Grip_L: 'Ragdoll_Forearm_L',
    Socket_Holster_Hip: 'Ragdoll_Pelvis',
    Socket_Back_Sling: 'Ragdoll_Torso',
  };
  for (const [sid, segId] of Object.entries(socketTarget) as Array<[BodySocketId, RagdollSegmentId]>) {
    const grp = ragdollNodes.get(segId);
    const src = sockets[sid];
    if (!grp || !src) continue;
    const wp = new THREE.Vector3();
    src.getWorldPosition(wp);
    grp.worldToLocal(wp);
    const n = new THREE.Object3D();
    n.name = sid;
    n.position.copy(wp);
    n.userData.socketId = sid;
    grp.add(n);
  }

  return { ragdollRoot, ragdollNodes };
}
