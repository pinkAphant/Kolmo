import { AnthropometricSpec, BuiltBodyRig, WearableAttachmentTag } from '../types/bodySchema';
import { importBodyAsset } from './bodyImporter';
import { ParsedWearableAsset, parseWearableGlb } from './wearableImporter';
import {
  buildKolmoHomologousTemplate,
  type KolmoHomologousTemplate,
} from './people/kolmoBodyCompiler';

export const DEFAULT_SAMPLE_BASEMESH_URL = '/samples/tripo_basemesh.glb';
export const DEFAULT_SAMPLE_BASEMESH_NAME = 'tripo_basemesh.glb';

export interface KolmoCharacterPreset {
  readonly id: 'kolmo-female' | 'kolmo-male';
  readonly label: string;
  readonly fileName: string;
  readonly url: string;
  readonly heightM: number;
}

export const KOLMO_CHARACTER_PRESETS: readonly KolmoCharacterPreset[] = [
  {
    id: 'kolmo-female',
    label: 'Kolmo Female (1.704m)',
    fileName: 'kolmo-female-tpose.glb',
    url: '/models/kolmo/kolmo-female-tpose.glb',
    heightM: 1.704,
  },
  {
    id: 'kolmo-male',
    label: 'Kolmo Male (1.826m)',
    fileName: 'kolmo-male-tpose.glb',
    url: '/models/kolmo/kolmo-male-tpose.glb',
    heightM: 1.826,
  },
] as const;

export interface SampleWearablePreset {
  id: string;
  label: string;
  fileName: string;
  url: string;
  defaultStarter?: boolean;
  tag: Partial<WearableAttachmentTag>;
}

export const SAMPLE_WEARABLE_PRESETS: readonly SampleWearablePreset[] = [
  {
    id: 'sample-tank-top',
    label: 'Tank Top',
    fileName: 'wearable_tank_top.glb',
    url: '/samples/wearable_tank_top.glb',
    defaultStarter: true,
    tag: {
      bindingMode: 'shrinkwrap-skin',
      targetBone: 'chest',
      offset: [0, 0, 0],
      rotationDeg: [0, 0, 0],
      scale: 1,
      clearanceMm: 3,
      khrPhysics: { kind: 'none', massKg: 0.25 },
      khrFx: { kind: 'none', localOrigin: [0, 0, 0], rate: 1 },
    },
  },
  {
    id: 'sample-jeans',
    label: 'Jeans',
    fileName: 'wearable_jeans.glb',
    url: '/samples/wearable_jeans.glb',
    defaultStarter: true,
    tag: {
      bindingMode: 'weight-transfer',
      targetBone: 'hips',
      offset: [0, 0, 0],
      rotationDeg: [0, 0, 0],
      scale: 1,
      clearanceMm: 4,
      khrPhysics: { kind: 'none', massKg: 0.65 },
      khrFx: { kind: 'none', localOrigin: [0, 0, 0], rate: 1 },
    },
  },
  {
    id: 'sample-belt',
    label: 'Holster Belt',
    fileName: 'wearable_belt.glb',
    url: '/samples/wearable_belt.glb',
    defaultStarter: true,
    tag: {
      bindingMode: 'socket-rigid',
      targetBone: 'hips',
      offset: [0, 0.04, 0.009],
      rotationDeg: [0, 0, 0],
      scale: 1,
      clearanceMm: 4,
      khrPhysics: { kind: 'holster-snap', massKg: 0.55, snapStiffness: 1400 },
      khrFx: { kind: 'none', localOrigin: [0, 0, 0], rate: 1 },
    },
  },
  {
    id: 'sample-pendant',
    label: 'Hinged Pendant',
    fileName: 'wearable_pendant.glb',
    url: '/samples/wearable_pendant.glb',
    defaultStarter: true,
    tag: {
      bindingMode: 'socket-rigid',
      targetBone: 'chest',
      offset: [0, 0.015, 0.134],
      rotationDeg: [0, 0, 0],
      scale: 1,
      clearanceMm: 2,
      khrPhysics: {
        kind: 'hinge-open-close',
        massKg: 0.12,
        hingeAxis: [1, 0, 0],
        hingeLimitsDeg: [-15, 65],
      },
      khrFx: { kind: 'sparkles', localOrigin: [0, 0, 0.015], rate: 1.0 },
    },
  },
  {
    id: 'sample-earrings',
    label: 'Ear Piercings',
    fileName: 'wearable_earrings.glb',
    url: '/samples/wearable_earrings.glb',
    defaultStarter: false,
    tag: {
      bindingMode: 'surface-pin',
      targetBone: 'head',
      offset: [0, 0.009, 0.008],
      rotationDeg: [0, 0, 0],
      scale: 1,
      clearanceMm: 1,
      khrPhysics: { kind: 'none', massKg: 0.04 },
      khrFx: { kind: 'none', localOrigin: [0, 0, 0], rate: 1 },
    },
  },
  {
    id: 'sample-shoes',
    label: 'Boots',
    fileName: 'wearable_shoes.glb',
    url: '/samples/wearable_shoes.glb',
    defaultStarter: true,
    tag: {
      bindingMode: 'weight-transfer',
      targetBone: 'leftFoot',
      offset: [0, 0, 0],
      rotationDeg: [0, 0, 0],
      scale: 1,
      clearanceMm: 3,
      khrPhysics: { kind: 'armor-collider', massKg: 0.9 },
      khrFx: { kind: 'none', localOrigin: [0, 0, 0], rate: 1 },
    },
  },
];

const _binaryCache = new Map<string, Promise<ArrayBuffer>>();

export async function fetchSampleGlbBuffer(urlPath: string): Promise<ArrayBuffer> {
  const hit = _binaryCache.get(urlPath);
  if (hit) return (await hit).slice(0);

  const loadPromise = (async () => {
    const res = await fetch(urlPath);
    if (!res.ok) {
      throw new Error(`Failed to load ${urlPath} (HTTP ${res.status})`);
    }
    return await res.arrayBuffer();
  })();

  _binaryCache.set(urlPath, loadPromise);
  try {
    const buf = await loadPromise;
    return buf.slice(0);
  } catch (err) {
    _binaryCache.delete(urlPath);
    throw err;
  }
}

export async function loadSampleBasemeshRig(
  anthropometrics: AnthropometricSpec
): Promise<BuiltBodyRig> {
  const buf = await fetchSampleGlbBuffer(DEFAULT_SAMPLE_BASEMESH_URL);
  return importBodyAsset(DEFAULT_SAMPLE_BASEMESH_NAME, buf, anthropometrics);
}

export async function loadKolmoCharacterBuffer(preset: KolmoCharacterPreset): Promise<ArrayBuffer> {
  return fetchSampleGlbBuffer(preset.url);
}

export async function loadSampleKolmoRig(
  preset: KolmoCharacterPreset,
  anthropometrics: AnthropometricSpec
): Promise<BuiltBodyRig> {
  const buf = await loadKolmoCharacterBuffer(preset);
  return importBodyAsset(preset.fileName, buf, anthropometrics);
}

export async function loadSampleWearablePreset(
  preset: SampleWearablePreset
): Promise<ParsedWearableAsset> {
  const buf = await fetchSampleGlbBuffer(preset.url);
  return parseWearableGlb(preset.fileName, buf, preset.tag);
}

let _homologousTemplatePromise: Promise<KolmoHomologousTemplate> | null = null;

export function loadKolmoHomologousTemplate(): Promise<KolmoHomologousTemplate> {
  if (!_homologousTemplatePromise) {
    _homologousTemplatePromise = Promise.all([
      fetchSampleGlbBuffer('/models/kolmo/kolmo-female-tpose.glb'),
      fetchSampleGlbBuffer('/models/kolmo/kolmo-male-tpose.glb'),
    ])
      .then(([femaleGlb, maleGlb]) => buildKolmoHomologousTemplate({ femaleGlb, maleGlb }))
      .catch((err) => {
        _homologousTemplatePromise = null;
        throw err;
      });
  }
  return _homologousTemplatePromise;
}
