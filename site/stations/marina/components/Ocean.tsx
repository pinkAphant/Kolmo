import { useEffect, useMemo, useRef, type MutableRefObject } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import type { RapierRigidBody } from "@react-three/rapier";
import type { PhysicsClock } from "@pinkaphant/kolmo/water/react";
import type { WaveField } from "@pinkaphant/kolmo/water";

export const OCEAN_PATCH_SIZE = 230;
// +67% linear segment count (2.78x triangle density) + radial concentration -> ~3.8x finer near the vessel
export const OCEAN_PATCH_SEGMENTS = 320;
const OCEAN_ORIGIN_SNAP = 12;

export function snapOceanOrigin(x: number, z: number, step = OCEAN_ORIGIN_SNAP): [number, number] {
  return [Math.round(x / step) * step, Math.round(z / step) * step];
}

/**
 * Builds a radially concentrated plane so vertex resolution is ultra-fine (~0.34 m) around the
 * vessel while seamlessly spanning the full 230 m horizon patch.
 */
function createConcentratedOceanGeometry(size: number, segments: number): THREE.BufferGeometry {
  const geo = new THREE.PlaneGeometry(size, size, segments, segments).rotateX(-Math.PI / 2);
  const pos = geo.getAttribute("position") as THREE.BufferAttribute;
  const half = size * 0.5;
  for (let i = 0; i < pos.count; i += 1) {
    const ux = pos.getX(i) / half;
    const uz = pos.getZ(i) / half;
    const wx = ux * (0.48 + 0.52 * Math.abs(ux)) * half;
    const wz = uz * (0.48 + 0.52 * Math.abs(uz)) * half;
    pos.setX(i, wx);
    pos.setZ(i, wz);
  }
  pos.needsUpdate = true;
  geo.computeBoundingSphere();
  return geo;
}

const vertex = /* glsl */ `
uniform float uTime;
uniform vec4 uDirKW[WAVE_COUNT];
uniform vec4 uAmp[WAVE_COUNT];
uniform float uLevel;
varying vec3 vWorld;
varying vec3 vNormalW;
varying float vCrest;

void main() {
  vec2 rest = position.xz + modelMatrix[3].xz;
  vec3 p = vec3(position.x, uLevel, position.z);
  // Exact analytical Gerstner Jacobian tangents for silky, artifact-free high-res normals
  vec3 dPdX = vec3(1.0, 0.0, 0.0);
  vec3 dPdZ = vec3(0.0, 0.0, 1.0);
  float crestAccum = 0.0;

  for (int i = 0; i < WAVE_COUNT; i++) {
    if (i >= ACTIVE_WAVES) break;
    vec4 d = uDirKW[i]; // (Dx, Dz, k, omega)
    vec4 w = uAmp[i];   // (A, s, phi, q = s / k)
    float theta = d.z * dot(d.xy, rest) - d.w * uTime + w.z;
    float sT = sin(theta);
    float cT = cos(theta);

    p.x += w.w * d.x * cT;
    p.z += w.w * d.y * cT;
    p.y += w.x * sT;

    float kq = w.y; // k * q = s
    float kA = d.z * w.x;
    dPdX.x -= kq * d.x * d.x * sT;
    dPdX.y += kA * d.x * cT;
    dPdX.z -= kq * d.x * d.y * sT;

    dPdZ.x -= kq * d.x * d.y * sT;
    dPdZ.y += kA * d.y * cT;
    dPdZ.z -= kq * d.y * d.y * sT;

    crestAccum += w.y * max(0.0, sT);
  }

  vec3 nrm = normalize(cross(dPdZ, dPdX));
  if (nrm.y < 0.0) nrm = -nrm;

  vWorld = (modelMatrix * vec4(p, 1.0)).xyz;
  vNormalW = nrm;
  vCrest = crestAccum;
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
}`;

const fragment = /* glsl */ `
uniform float uTime;
uniform float uLevel;
uniform float uCrest;
varying vec3 vWorld;
varying vec3 vNormalW;
varying float vCrest;

// Crisp 4x4 ordered Bayer matrix in [0, 1)
float oceanBayer4x4(vec2 coord) {
  ivec2 p = ivec2(mod(floor(coord), 4.0));
  int idx = p.y * 4 + p.x;
  if (idx == 0) return 0.0 / 16.0;
  if (idx == 1) return 8.0 / 16.0;
  if (idx == 2) return 2.0 / 16.0;
  if (idx == 3) return 10.0 / 16.0;
  if (idx == 4) return 12.0 / 16.0;
  if (idx == 5) return 4.0 / 16.0;
  if (idx == 6) return 14.0 / 16.0;
  if (idx == 7) return 6.0 / 16.0;
  if (idx == 8) return 3.0 / 16.0;
  if (idx == 9) return 11.0 / 16.0;
  if (idx == 10) return 1.0 / 16.0;
  if (idx == 11) return 9.0 / 16.0;
  if (idx == 12) return 15.0 / 16.0;
  if (idx == 13) return 7.0 / 16.0;
  if (idx == 14) return 13.0 / 16.0;
  return 5.0 / 16.0;
}

// Dual-layer procedural sunlit coastal caustics interference web
float causticNet(vec2 p, float t) {
  vec2 a = p * 0.92 + vec2(t * 0.22, -t * 0.16);
  vec2 b = mat2(0.82, -0.57, 0.57, 0.82) * (p * 1.38) + vec2(-t * 0.18, t * 0.24);
  float w1 = abs(sin(a.x + sin(a.y * 1.15 + t * 0.28)) + cos(a.y + cos(a.x * 0.95 - t * 0.22)));
  float w2 = abs(sin(b.x + cos(b.y * 1.1 - t * 0.24)) + cos(b.y + sin(b.x * 1.05 + t * 0.2)));
  float ridge1 = 1.0 - smoothstep(0.0, 0.42, w1);
  float ridge2 = 1.0 - smoothstep(0.0, 0.46, w2);
  return clamp(max(ridge1, ridge2 * 0.85) + ridge1 * ridge2 * 0.45, 0.0, 1.0);
}

// Fine capillary micro-ripple normal perturbation for crisp high-res surface sparkle
vec3 microRippleNormal(vec2 xz, float t) {
  float r1 = sin(xz.x * 2.4 + xz.y * 1.6 - t * 0.85) * cos(xz.x * 1.3 - xz.y * 2.1 + t * 0.62);
  float r2 = sin(xz.x * 4.1 - xz.y * 3.3 + t * 1.05) * 0.5;
  return normalize(vec3((r1 + r2) * 0.055, 1.0, (r1 - r2) * 0.055));
}

void main() {
  // 2x2 CSS-pixel retro Bayer lattice so dithering crosshatch is bold, graphic, and crisp
  float bayer = oceanBayer4x4(gl_FragCoord.xy * 0.5);
  float bayerSigned = bayer - 0.5;

  // Analytical wave normal blended with gentle capillary ripple normal
  vec3 rip = microRippleNormal(vWorld.xz, uTime);
  vec3 n = normalize(vec3(vNormalW.x + rip.x, vNormalW.y, vNormalW.z + rip.z));

  vec3 viewVec = cameraPosition - vWorld;
  float dist = length(viewVec);
  vec3 viewDir = viewVec / max(dist, 0.001);
  float ndotv = max(dot(n, viewDir), 0.0);

  // Schlick Fresnel reflection & Beer-Lambert optical viewing-angle transmission
  float fresnel = pow(1.0 - ndotv, 2.8);
  float opticalPath = 1.0 - ndotv;
  float clarity = exp(-opticalPath * 2.35) * exp(-dist * 0.011);

  vec3 sunDir = normalize(vec3(-0.46, 0.80, -0.34));
  float light = max(dot(n, sunDir), 0.0);
  vec3 halfVec = normalize(sunDir + viewDir);
  float glint = pow(max(dot(n, halfVec), 0.0), 64.0);

  float lift = clamp((vWorld.y - uLevel) / max(uCrest, 0.05) * 0.5 + 0.5, 0.0, 1.0);

  // Crystal-clear coastal turquoise-to-deep-cerulean palette
  vec3 deepOcean = vec3(0.035, 0.25, 0.36);
  vec3 midTurquoise = vec3(0.06, 0.52, 0.58);
  vec3 crystalAqua = vec3(0.24, 0.82, 0.78);
  vec3 skyReflect = vec3(0.72, 0.89, 0.90);
  vec3 foamMint = vec3(0.92, 0.99, 0.97);

  // Beer-Lambert shallow crystal aqua when looking down -> rich marine teal toward grazing angles
  float tone = clamp(clarity * 0.58 + lift * 0.28 + light * 0.16, 0.0, 1.0);
  vec3 color = tone < 0.48
    ? mix(deepOcean, midTurquoise, tone / 0.48)
    : mix(midTurquoise, crystalAqua, (tone - 0.48) / 0.52);

  // Sunlit dual-layer coastal caustics shimmering in clear water, fading cleanly with distance
  float causticFade = smoothstep(58.0, 6.0, dist) * clamp(clarity * 1.25 + 0.18, 0.0, 1.0);
  float caustics = causticNet(vWorld.xz, uTime) * causticFade;
  float ditheredCaustic = step(bayer, caustics * 0.88);
  color = mix(color, vec3(0.68, 0.98, 0.93), ditheredCaustic * 0.32);

  // Ordered Bayer dithered Fresnel sky sheen
  float fresnelDither = clamp(fresnel * 0.72 + bayerSigned * 0.18, 0.0, 0.78);
  color = mix(color, skyReflect, floor(fresnelDither * 5.0 + 0.5) / 5.0);

  // Bold dithered wave-crest foam & sparkling solar glints
  float crestEnergy = clamp(lift * 0.78 + vCrest * 0.52, 0.0, 1.0);
  float foamMask = step(0.84, crestEnergy + bayerSigned * 0.22) * step(0.26, light);
  float glintMask = step(0.42, glint + bayerSigned * 0.28);
  color = mix(color, foamMint, clamp(foamMask * 0.88 + glintMask * 0.78, 0.0, 1.0));

  // Horizon atmospheric fog match
  float fogAmt = smoothstep(48.0, 118.0, dist);
  color = mix(color, vec3(0.824, 0.878, 0.875), fogAmt);

  // Bold 10-level per-channel ordered Bayer 4x4 color quantization (unmistakable stylized dither)
  vec3 srgb = pow(clamp(color, 0.0, 1.0), vec3(1.0 / 2.2));
  const float LEVELS = 10.0;
  srgb = clamp(floor(srgb * LEVELS + bayer) / LEVELS, 0.0, 1.0);
  color = pow(srgb, vec3(2.2));

  // Crystal-clear alpha looking down (sees keels, props, rudders, seabed) -> solid at horizon/foam
  float baseAlpha = mix(0.46, 0.92, clamp(fresnel * 1.15 + (1.0 - clarity) * 0.35, 0.0, 1.0));
  baseAlpha = max(baseAlpha, max(foamMask * 0.95, max(glintMask * 0.9, fogAmt)));
  // Subtle Bayer alpha dither makes the clear-to-reflective gradient crisp and tactile
  float alpha = clamp(baseAlpha + bayerSigned * 0.09, 0.38, 1.0);

  gl_FragColor = vec4(color, alpha);
  #include <colorspace_fragment>
}`;

export function shaderWaveConfig(field: WaveField) {
  const uniforms = field.toUniforms();
  const slots = Math.max(1, uniforms.count);
  const pad = (source: Float32Array) => {
    const result = new Float32Array(slots * 4);
    result.set(source);
    return result;
  };
  return {
    uniforms: { ...uniforms, dirKW: pad(uniforms.dirKW), ampSteepPhase: pad(uniforms.ampSteepPhase) },
    defines: { WAVE_COUNT: slots, ACTIVE_WAVES: uniforms.count },
  };
}

export function Ocean({ field, clock, follow }: { field: WaveField; clock: PhysicsClock; follow: MutableRefObject<RapierRigidBody | null> }) {
  const mesh = useRef<THREE.Mesh>(null);
  const geometry = useMemo(
    () => createConcentratedOceanGeometry(OCEAN_PATCH_SIZE, OCEAN_PATCH_SEGMENTS),
    [],
  );
  const material = useMemo(() => {
    const config = shaderWaveConfig(field);
    return new THREE.ShaderMaterial({
      vertexShader: vertex,
      fragmentShader: fragment,
      uniforms: {
        uTime: { value: 0 },
        uDirKW: { value: config.uniforms.dirKW },
        uAmp: { value: config.uniforms.ampSteepPhase },
        uLevel: { value: config.uniforms.level },
        uCrest: { value: field.maxCrest },
      },
      defines: config.defines,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
  }, [field]);
  useEffect(
    () => () => {
      geometry.dispose();
      material.dispose();
    },
    [geometry, material],
  );
  useFrame(() => {
    material.uniforms.uTime!.value = clock.time;
    const position = follow.current?.translation();
    const [x, z] = snapOceanOrigin(position?.x ?? 0, position?.z ?? 0);
    mesh.current?.position.set(x, 0, z);
  });
  return <mesh ref={mesh} geometry={geometry} material={material} renderOrder={3} receiveShadow />;
}
