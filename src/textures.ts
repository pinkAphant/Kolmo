import * as THREE from "three";

const BAYER_4X4 = new Uint8Array([
    0, 8, 2, 10,
    12, 4, 14, 6,
    3, 11, 1, 9,
    15, 7, 13, 5,
]);

function hash2D(x: number, y: number): number {
    let h = (Math.imul(x, 374761393) ^ Math.imul(y, 668265263)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * Ordered 4x4 Bayer RGB555 quantizer producing crisp Kolmo HD pixel-snap dither.
 */
export function writeDitheredPixel(
    data: Uint8Array,
    idx: number,
    x: number,
    y: number,
    r: number,
    g: number,
    b: number,
): void {
    const threshold = (BAYER_4X4[((y & 3) << 2) | (x & 3)]! / 16 - 0.5) * 8.0;
    const qr = Math.max(0, Math.min(255, Math.round((r + threshold) / 8) * 8));
    const qg = Math.max(0, Math.min(255, Math.round((g + threshold) / 8) * 8));
    const qb = Math.max(0, Math.min(255, Math.round((b + threshold) / 8) * 8));
    data[idx] = qr;
    data[idx + 1] = qg;
    data[idx + 2] = qb;
    data[idx + 3] = 255;
}

function finalizeNearestTexture(
    data: Uint8Array,
    size: number,
    wrapS: THREE.Wrapping,
    wrapT: THREE.Wrapping,
): THREE.DataTexture {
    const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
    tex.wrapS = wrapS;
    tex.wrapT = wrapT;
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
}

/**
 * 512x512 HD nearest-filtered ordered-RGB-dithered carriageway + gravel shoulder texture.
 */
export function createKolmoRoadTexture(markings: boolean): THREE.DataTexture {
    const S = 512;
    const data = new Uint8Array(S * S * 4);
    const asphaltL = 59;
    const asphaltR = 453;

    for (let y = 0; y < S; y++) {
        const dashOn = markings && (y & 127) >= 18 && (y & 127) < 92;
        for (let x = 0; x < S; x++) {
            const idx = (y * S + x) * 4;
            const g1 = hash2D(x, y);
            const g2 = hash2D(x >> 1, y >> 1);
            const grain = (g1 * 0.72 + g2 * 0.28 - 0.5) * 18;

            if (x < asphaltL || x > asphaltR) {
                const edgeT = x < asphaltL ? 1 - x / asphaltL : (x - asphaltR) / (S - 1 - asphaltR);
                const coarse = (hash2D(x >> 1, y >> 1) - 0.5) * 26;
                writeDitheredPixel(
                    data,
                    idx,
                    x,
                    y,
                    104 + edgeT * 28 + coarse,
                    96 + edgeT * 22 + coarse * 0.94,
                    84 + edgeT * 14 + coarse * 0.86,
                );
            } else if (markings && ((x >= asphaltL + 10 && x < asphaltL + 17) || (x >= asphaltR - 17 && x < asphaltR - 10))) {
                writeDitheredPixel(data, idx, x, y, 232 + grain * 0.4, 238 + grain * 0.4, 245 + grain * 0.4);
            } else if (dashOn && x >= 252 && x < 260) {
                writeDitheredPixel(data, idx, x, y, 244 + grain * 0.35, 162 + grain * 0.35, 24 + grain * 0.25);
            } else {
                const u = (x - asphaltL) / (asphaltR - asphaltL);
                const wear =
                    Math.exp(-Math.pow((u - 0.27) / 0.085, 2)) +
                    Math.exp(-Math.pow((u - 0.73) / 0.085, 2));
                const seam = Math.abs(x - 256) < 2 ? -5 : 0;
                const base = 40 + wear * 7 + seam + grain;
                writeDitheredPixel(data, idx, x, y, base, base + 2, base + 5);
            }
        }
    }
    return finalizeNearestTexture(data, S, THREE.ClampToEdgeWrapping, THREE.RepeatWrapping);
}

/**
 * 512x512 HD nearest-filtered ordered-RGB-dithered architectural C12 facade texture
 * with precast concrete coursing reveals and plaster micro-grain (zero painted fake 2D windows).
 */
export function createKolmoFacadeTexture(): THREE.DataTexture {
    const S = 512;
    const data = new Uint8Array(S * S * 4);

    for (let y = 0; y < S; y++) {
        const wy = S - 1 - y; // top-down pixel coordinate
        const courseSeam = (wy & 63) === 0 || (wy & 63) === 1;
        const courseBevel = (wy & 63) === 2;

        for (let x = 0; x < S; x++) {
            const idx = (y * S + x) * 4;
            const grain = (hash2D(x, y) - 0.5) * 10;
            const med = (hash2D(x >> 2, y >> 2) - 0.5) * 6;
            const vertSeam = x === 0 || x === 256;
            const vertBevel = x === 1 || x === 257;

            if (courseSeam || vertSeam) {
                writeDitheredPixel(data, idx, x, y, 188 + grain, 183 + grain, 175 + grain);
            } else if (courseBevel || vertBevel) {
                writeDitheredPixel(data, idx, x, y, 244 + grain * 0.8, 240 + grain * 0.8, 232 + grain * 0.8);
            } else {
                const lum = grain + med;
                writeDitheredPixel(data, idx, x, y, 236 + lum, 232 + lum, 224 + lum);
            }
        }
    }
    return finalizeNearestTexture(data, S, THREE.RepeatWrapping, THREE.ClampToEdgeWrapping);
}

/**
 * 512x512 HD nearest-filtered ordered-RGB-dithered structural stone/concrete paver atlas.
 */
export function createKolmoPaverTexture(): THREE.DataTexture {
    const S = 512;
    const data = new Uint8Array(S * S * 4);

    for (let y = 0; y < S; y++) {
        const ty = y & 63;
        const tileRow = y >> 6;
        for (let x = 0; x < S; x++) {
            const idx = (y * S + x) * 4;
            const shiftedX = (x + ((tileRow & 1) === 1 ? 32 : 0)) & 511;
            const tx = shiftedX & 63;
            const tileTone = (hash2D(shiftedX >> 6, tileRow) - 0.5) * 10;
            const grain = (hash2D(x, y) - 0.5) * 11;
            const isGroove = tx === 0 || ty === 0;
            const isBevel = tx === 1 || ty === 1;
            const delta = isGroove ? -28 : isBevel ? 9 : tileTone;
            writeDitheredPixel(data, idx, x, y, 196 + delta + grain, 191 + delta + grain, 182 + delta + grain);
        }
    }
    return finalizeNearestTexture(data, S, THREE.RepeatWrapping, THREE.RepeatWrapping);
}

/**
 * 512x512 HD nearest-filtered neutral surface micro-detail map multiplied by `<Terrain color>`.
 */
export function createKolmoTerrainTexture(): THREE.DataTexture {
    const S = 512;
    const data = new Uint8Array(S * S * 4);

    for (let y = 0; y < S; y++) {
        for (let x = 0; x < S; x++) {
            const idx = (y * S + x) * 4;
            const fine = hash2D(x, y) - 0.5;
            const med = hash2D(x >> 2, y >> 2) - 0.5;
            const strata = Math.sin((x * 0.05 + y * 0.03)) * 3;
            const lum = 238 + fine * 16 + med * 12 + strata;
            writeDitheredPixel(data, idx, x, y, lum, lum, lum - 2);
        }
    }
    return finalizeNearestTexture(data, S, THREE.RepeatWrapping, THREE.RepeatWrapping);
}

/**
 * Preserves nearest-neighbor pixel/ordered-RGB-dithered textures (`THREE.NearestFilter`) on loaded `.glb` hierarchies.
 */
export function preserveNearestTextures(root: THREE.Object3D, forceNearest = false): number {
    let updated = 0;
    const seen = new Set<THREE.Texture>();
    const texFields = ["map", "emissiveMap", "roughnessMap", "metalnessMap", "normalMap", "aoMap"] as const;

    root.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh || !mesh.material) return;
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const mat of mats) {
            const rec = mat as unknown as Record<string, unknown>;
            for (const key of texFields) {
                const tex = rec[key] as THREE.Texture | undefined;
                if (!tex || !tex.isTexture || seen.has(tex)) continue;
                seen.add(tex);
                const alreadyNearest =
                    tex.magFilter === THREE.NearestFilter ||
                    tex.minFilter === THREE.NearestFilter ||
                    tex.minFilter === THREE.NearestMipmapNearestFilter;
                if (forceNearest || alreadyNearest) {
                    tex.magFilter = THREE.NearestFilter;
                    tex.minFilter = THREE.NearestFilter;
                    tex.generateMipmaps = false;
                    tex.anisotropy = 1;
                    tex.needsUpdate = true;
                    updated += 1;
                }
            }
        }
    });
    return updated;
}
