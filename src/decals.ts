import * as THREE from "three";
import { DecalGeometry } from "three/examples/jsm/geometries/DecalGeometry.js";
import { writeDitheredPixel } from "./textures.js";

const NOOP_RAYCAST = (): null => null;

/**
 * Generates a crisp `32x32` `THREE.NearestFilter` ordered-RGB-dithered scorch/bolt impact decal texture.
 */
export function createKolmoImpactDecalTexture(accentHex = "#38bdf8"): THREE.DataTexture {
    const S = 32;
    const data = new Uint8Array(S * S * 4);
    const accent = new THREE.Color(accentHex);
    const ar = Math.round(accent.r * 255);
    const ag = Math.round(accent.g * 255);
    const ab = Math.round(accent.b * 255);
    const half = (S - 1) * 0.5;

    for (let y = 0; y < S; y++) {
        for (let x = 0; x < S; x++) {
            const dx = (x - half) / half;
            const dy = (y - half) / half;
            const r = Math.hypot(dx, dy);
            const idx = (y * S + x) * 4;
            if (r > 0.92) {
                data[idx + 3] = 0;
                continue;
            }
            if (r < 0.28) {
                writeDitheredPixel(data, x, y, S, ar, ag, ab);
                data[idx + 3] = 245;
            } else if (r < 0.62) {
                writeDitheredPixel(data, x, y, S, 20, 24, 31);
                data[idx + 3] = 225;
            } else {
                writeDitheredPixel(data, x, y, S, 42, 48, 58);
                data[idx + 3] = Math.round((1 - (r - 0.62) / 0.30) * 190);
            }
        }
    }

    const tex = new THREE.DataTexture(data, S, S, THREE.RGBAFormat);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    return tex;
}

export interface StampDecalOptions {
    readonly sizeM?: number;
    readonly depthM?: number;
    readonly rollRad?: number;
    readonly material?: THREE.Material;
}

const _up = new THREE.Vector3(0, 0, 1);
const _nrm = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _rollQuat = new THREE.Quaternion();
const _euler = new THREE.Euler();
const _size = new THREE.Vector3();
const _invTargetWorld = new THREE.Matrix4();

/**
 * Ring-buffered surface decal projector (`DecalGeometry`) that transforms projected geometry into the hit
 * `targetMesh`'s local frame and parents the decal mesh directly to `targetMesh`, so decals ride moving
 * doors, vehicles, and dynamic physics bodies without drifting.
 */
export class KolmoDecalPool {
    readonly maxDecals: number;
    private readonly ring: Array<THREE.Mesh | null>;
    private cursor = 0;
    private activeCount = 0;
    private readonly defaultTexture: THREE.DataTexture;
    private readonly defaultMaterial: THREE.MeshStandardMaterial;

    constructor(maxDecals = 48, accentHex = "#38bdf8") {
        this.maxDecals = Math.max(1, Math.floor(maxDecals));
        this.ring = new Array<THREE.Mesh | null>(this.maxDecals).fill(null);
        this.defaultTexture = createKolmoImpactDecalTexture(accentHex);
        this.defaultMaterial = new THREE.MeshStandardMaterial({
            map: this.defaultTexture,
            transparent: true,
            depthTest: true,
            depthWrite: false,
            polygonOffset: true,
            polygonOffsetFactor: -4,
            roughness: 0.65,
            metalness: 0.1,
        });
    }

    get count(): number {
        return this.activeCount;
    }

    stamp(
        targetMesh: THREE.Mesh,
        worldPoint: THREE.Vector3,
        worldNormal: THREE.Vector3,
        options: StampDecalOptions = {},
    ): THREE.Mesh | null {
        if (!targetMesh.isMesh || !targetMesh.geometry || !targetMesh.geometry.getAttribute("position")) {
            return null;
        }

        const sizeM = Math.max(0.06, options.sizeM ?? 0.34);
        const depthM = Math.max(0.04, options.depthM ?? sizeM * 0.75);
        _nrm.copy(worldNormal);
        if (_nrm.lengthSq() < 1e-8) _nrm.set(0, 1, 0);
        else _nrm.normalize();

        _quat.setFromUnitVectors(_up, _nrm);
        if (options.rollRad) {
            _rollQuat.setFromAxisAngle(_nrm, options.rollRad);
            _quat.premultiply(_rollQuat);
        }
        _euler.setFromQuaternion(_quat);
        _size.set(sizeM, sizeM, depthM);

        targetMesh.updateMatrixWorld(true);
        const decalGeo = new DecalGeometry(targetMesh, worldPoint, _euler, _size);
        const posAttr = decalGeo.getAttribute("position");
        if (!posAttr || posAttr.count < 3) {
            decalGeo.dispose();
            return null;
        }

        // Transform world-projected DecalGeometry vertices & normals into targetMesh local space
        _invTargetWorld.copy(targetMesh.matrixWorld).invert();
        decalGeo.applyMatrix4(_invTargetWorld);
        decalGeo.computeBoundingBox();
        decalGeo.computeBoundingSphere();

        const evicted = this.ring[this.cursor];
        if (evicted) {
            evicted.parent?.remove(evicted);
            evicted.geometry.dispose();
        } else {
            this.activeCount += 1;
        }

        const decalMesh = new THREE.Mesh(decalGeo, options.material ?? this.defaultMaterial);
        decalMesh.name = `Kolmo_Decal_${this.cursor}`;
        decalMesh.raycast = NOOP_RAYCAST;
        decalMesh.receiveShadow = true;
        targetMesh.add(decalMesh);

        this.ring[this.cursor] = decalMesh;
        this.cursor = (this.cursor + 1) % this.maxDecals;
        return decalMesh;
    }

    clear(): void {
        for (let i = 0; i < this.ring.length; i++) {
            const m = this.ring[i];
            if (m) {
                m.parent?.remove(m);
                m.geometry.dispose();
                this.ring[i] = null;
            }
        }
        this.cursor = 0;
        this.activeCount = 0;
    }

    dispose(): void {
        this.clear();
        this.defaultMaterial.dispose();
        this.defaultTexture.dispose();
    }
}
