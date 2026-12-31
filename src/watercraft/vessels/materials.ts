import * as THREE from "three";
import { createCadMaterial, type CadMaterialConfig } from "../../cad/presentation.ts";
import type { PartRole, VesselFinishMode, VesselRig, VesselSpec } from "./types.ts";

export type VesselMaterialSlot =
  | "hull"
  | "hullSecondary"
  | "lower"
  | "bootstripe"
  | "deck"
  | "teak"
  | "trim"
  | "rubber"
  | "metal"
  | "brass"
  | "anodized"
  | "accent"
  | "fabric"
  | "cushion"
  | "wood"
  | "sail"
  | "glass"
  | "lampPort"
  | "lampStarboard"
  | "lampMast";

export type VesselMaterials = Record<VesselMaterialSlot, THREE.MeshPhysicalMaterial> &
  Record<string, THREE.MeshPhysicalMaterial>;

export const DEFAULT_PALETTE: Record<VesselMaterialSlot, string> = {
  hull: "#eae7da",
  hullSecondary: "#d2cec0",
  lower: "#173c47",
  bootstripe: "#c84b31",
  deck: "#c7b189",
  teak: "#a97e51",
  trim: "#18282d",
  rubber: "#141d20",
  metal: "#c4cfd1",
  brass: "#c69c4e",
  anodized: "#38525c",
  accent: "#e85d38",
  fabric: "#274347",
  cushion: "#d8d1c0",
  wood: "#7b4e30",
  sail: "#efe9d3",
  glass: "#7ec4d4",
  lampPort: "#ef4444",
  lampStarboard: "#22c55e",
  lampMast: "#fef08a",
};

/**
 * Distinct high-contrast Harlequin kit-authoring palette for instant modular part boundary
 * and archetype socket identification in 3D CAD & mesh segmentation views.
 */
export const HARLEQUIN_KIT_SWATCHES: Record<string, string> = {
  keel_bottom: "#1d4ed8",
  port_bootstripe: "#f97316",
  stbd_bootstripe: "#a855f7",
  port_topside: "#dc2626",
  stbd_topside: "#eab308",
  transom: "#0891b2",
  bow_stem: "#10b981",
  deck: "#16a34a",
  sole: "#65a30d",
  ballast: "#312e81",
  cabin_wall: "#2563eb",
  cabin_roof: "#38bdf8",
  door: "#f43f5e",
  stair: "#fb923c",
  seat: "#ec4899",
  cushion: "#f472b6",
  console: "#7c3aed",
  steering: "#facc15",
  rudder: "#ef4444",
  propeller: "#f59e0b",
  outboard: "#06b6d4",
  thruster_nozzle: "#14b8a6",
  mast: "#d97706",
  sail: "#fde047",
  fender: "#fb7185",
  winch: "#8b5cf6",
  cleat: "#2dd4bf",
  rail: "#a3e635",
  glazing: "#7dd3fc",
};

const HARLEQUIN_FALLBACK_CYCLE = [
  "#dc2626",
  "#eab308",
  "#16a34a",
  "#2563eb",
  "#ec4899",
  "#06b6d4",
  "#f97316",
  "#8b5cf6",
  "#10b981",
  "#f43f5e",
  "#a3e635",
  "#38bdf8",
] as const;

export function inferHarlequinSlotKey(partId: string, role: PartRole, kitTag?: string): string {
  if (kitTag && kitTag in HARLEQUIN_KIT_SWATCHES) return kitTag;
  const id = partId.toLowerCase();
  if (role === "glazing" || id.includes("glass") || id.includes("windscreen") || id.includes("lamp")) return "glazing";
  if (id.includes("rudder") || id.includes("skeg") || id.includes("fin")) return "rudder";
  if (id.includes("prop") || id.includes("screw") || id.includes("impeller")) return "propeller";
  if (id.includes("nozzle") || id.includes("kort") || id.includes("pump")) return "thruster_nozzle";
  if (id.includes("outboard") || id.includes("cowl") || id.includes("gearcase")) return "outboard";
  if (id.includes("wheel") || id.includes("handlebar") || id.includes("tiller") || id.includes("grip")) return "steering";
  if (id.includes("console") || id.includes("dash") || id.includes("telegraph") || id.includes("visor")) return "console";
  if (id.includes("cushion") || id.includes("mattress") || id.includes("sunpad") || id.includes("bolster")) return "cushion";
  if (id.includes("seat") || id.includes("saddle") || id.includes("chair") || id.includes("bench")) return "seat";
  if (id.includes("door")) return "door";
  if (id.includes("stair") || id.includes("stringer")) return "stair";
  if (id.includes("winch") || id.includes("capstan")) return "winch";
  if (id.includes("cleat") || id.includes("bitt")) return "cleat";
  if (id.includes("rail") || id.includes("pulpit") || id.includes("stanchion") || id.includes("arch")) return "rail";
  if (id.includes("ballast") || id.includes("engine-block")) return "ballast";
  if (id.includes("keel-bottom") || id.includes("slick-bottom")) return "keel_bottom";
  if (id.includes("port-bootstripe")) return "port_bootstripe";
  if (id.includes("stbd-bootstripe")) return "stbd_bootstripe";
  if (id.includes("port-topside") || id.includes("core-port")) return "port_topside";
  if (id.includes("stbd-topside") || id.includes("core-stbd")) return "stbd_topside";
  if (id.includes("transom")) return "transom";
  if (id.includes("bow-stem") || id.includes("hood")) return "bow_stem";
  if (id.includes("roof")) return "cabin_roof";
  if (id.includes("wall") || id.includes("cabin") || id.includes("bulkhead")) return "cabin_wall";
  if (id.includes("sole") || id.includes("footwell")) return "sole";
  if (role === "sail") return "sail";
  if (role === "rigging") return "mast";
  if (role === "fender") return "fender";
  if (role === "deck") return "deck";
  if (role === "propulsion") return "outboard";
  if (role === "furniture") return "seat";

  let hash = 0;
  for (let i = 0; i < id.length; i += 1) hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  return `cycle_${hash % HARLEQUIN_FALLBACK_CYCLE.length}`;
}

export function createHarlequinMaterialCache(
  vesselId: string,
): (partId: string, role: PartRole, kitTag?: string) => THREE.MeshPhysicalMaterial {
  const cache = new Map<string, THREE.MeshPhysicalMaterial>();
  return (partId: string, role: PartRole, kitTag?: string): THREE.MeshPhysicalMaterial => {
    const slotKey = inferHarlequinSlotKey(partId, role, kitTag);
    const existing = cache.get(slotKey);
    if (existing) return existing;

    let color: string;
    if (slotKey.startsWith("cycle_")) {
      const idx = Number(slotKey.slice(6)) || 0;
      color = HARLEQUIN_FALLBACK_CYCLE[idx % HARLEQUIN_FALLBACK_CYCLE.length]!;
    } else {
      color = HARLEQUIN_KIT_SWATCHES[slotKey] ?? "#38bdf8";
    }

    const isGlass = slotKey === "glazing";
    const mat = createCadMaterial(
      `${vesselId}-hq-${slotKey}`,
      color,
      isGlass
        ? { roughness: 0.14, metalness: 0.1, transparent: true, opacity: 0.52, flatShading: true }
        : {
            roughness: 0.42,
            metalness: slotKey === "propeller" || slotKey === "cleat" ? 0.45 : 0.08,
            clearcoat: 0.34,
            clearcoatRoughness: 0.2,
            flatShading: true,
            side: role === "sail" ? THREE.DoubleSide : THREE.FrontSide,
          },
    );
    cache.set(slotKey, mat);
    return mat;
  };
}

export function applyVesselFinishMode(rig: VesselRig, mode: VesselFinishMode): void {
  const harlequin = mode === "harlequin";
  for (let i = 0; i < rig.parts.length; i += 1) {
    const part = rig.parts[i]!;
    part.mesh.material = harlequin ? part.harlequinMaterial : part.marineMaterial;
  }
}

function shiftHexColor(hex: string, hShift: number, sDelta: number, lDelta: number): string {
  const c = new THREE.Color(hex);
  const hsl = { h: 0, s: 0, l: 0 };
  c.getHSL(hsl);
  c.setHSL(
    (hsl.h + hShift + 1) % 1,
    THREE.MathUtils.clamp(hsl.s + sDelta, 0, 1),
    THREE.MathUtils.clamp(hsl.l + lDelta, 0.04, 0.96),
  );
  return `#${c.getHexString()}`;
}

const SLOT_CONFIGS: Record<VesselMaterialSlot, CadMaterialConfig> = {
  hull: { roughness: 0.36, metalness: 0.06, clearcoat: 0.42, clearcoatRoughness: 0.18, flatShading: true },
  hullSecondary: { roughness: 0.42, metalness: 0.08, clearcoat: 0.34, clearcoatRoughness: 0.22, flatShading: true },
  lower: { roughness: 0.72, metalness: 0.05, flatShading: true },
  bootstripe: { roughness: 0.34, metalness: 0.08, clearcoat: 0.38, clearcoatRoughness: 0.18, flatShading: true },
  deck: { roughness: 0.78, metalness: 0.04, flatShading: true },
  teak: { roughness: 0.64, metalness: 0.03, usePlankMap: true, flatShading: true },
  trim: { roughness: 0.58, metalness: 0.22, flatShading: true },
  rubber: { roughness: 0.88, metalness: 0.02, flatShading: true },
  metal: { roughness: 0.24, metalness: 0.85, flatShading: true },
  brass: { roughness: 0.27, metalness: 0.86, flatShading: true },
  anodized: { roughness: 0.34, metalness: 0.68, flatShading: true },
  accent: { roughness: 0.38, metalness: 0.08, clearcoat: 0.32, clearcoatRoughness: 0.2, flatShading: true },
  fabric: { roughness: 0.72, metalness: 0.02, sheen: 0.45, sheenRoughness: 0.55, flatShading: true },
  cushion: { roughness: 0.66, metalness: 0.02, sheen: 0.5, sheenRoughness: 0.5, flatShading: true },
  wood: { roughness: 0.34, metalness: 0.04, clearcoat: 0.52, clearcoatRoughness: 0.16, usePlankMap: true, flatShading: true },
  sail: { roughness: 0.74, metalness: 0.02, sheen: 0.35, side: THREE.DoubleSide, flatShading: true },
  glass: { roughness: 0.1, metalness: 0.12, transparent: true, opacity: 0.44, flatShading: true },
  lampPort: { roughness: 0.22, metalness: 0.05, emissive: "#dc2626", emissiveIntensity: 0.9, noCadShader: true, flatShading: true },
  lampStarboard: { roughness: 0.22, metalness: 0.05, emissive: "#16a34a", emissiveIntensity: 0.9, noCadShader: true, flatShading: true },
  lampMast: { roughness: 0.2, metalness: 0.05, emissive: "#fde047", emissiveIntensity: 0.85, noCadShader: true, flatShading: true },
};

const ALLOCATED_BY_PALETTE = new WeakMap<VesselMaterials, Set<THREE.Material>>();
const ALLOCATED_BY_SPEC = new WeakMap<VesselSpec, Set<THREE.Material>>();

export function getAllocatedVesselMaterials(source: VesselMaterials | VesselSpec): readonly THREE.Material[] {
  const fromPalette = ALLOCATED_BY_PALETTE.get(source as VesselMaterials);
  if (fromPalette) return [...fromPalette];
  const fromSpec = ALLOCATED_BY_SPEC.get(source as VesselSpec);
  return fromSpec ? [...fromSpec] : [];
}

export function vesselMaterials(spec: VesselSpec): VesselMaterials {
  const hullBase = spec.palette.hull ?? DEFAULT_PALETTE.hull;
  const deckBase = spec.palette.deck ?? DEFAULT_PALETTE.deck;
  const fabricBase = spec.palette.fabric ?? DEFAULT_PALETTE.fabric;
  const accentBase = spec.palette.accent ?? DEFAULT_PALETTE.accent;

  const resolvedPalette: Record<string, string> = {
    ...DEFAULT_PALETTE,
    hullSecondary: shiftHexColor(hullBase, 0.005, 0.03, -0.09),
    bootstripe: accentBase,
    teak: shiftHexColor(deckBase, -0.01, 0.08, -0.08),
    cushion: shiftHexColor(fabricBase, 0, -0.06, 0.18),
    ...spec.palette,
  };

  const cache = new Map<string, THREE.MeshPhysicalMaterial>();
  const paletteAllocated = new Set<THREE.Material>();
  let specAllocated = ALLOCATED_BY_SPEC.get(spec);
  if (!specAllocated) {
    specAllocated = new Set<THREE.Material>();
    ALLOCATED_BY_SPEC.set(spec, specAllocated);
  }

  const materials = {} as VesselMaterials;
  ALLOCATED_BY_PALETTE.set(materials, paletteAllocated);

  for (const [slot, color] of Object.entries(resolvedPalette)) {
    const cfg = (SLOT_CONFIGS as Record<string, CadMaterialConfig | undefined>)[slot] ?? {
      roughness: 0.56,
      metalness: 0.08,
      flatShading: true,
    };
    Object.defineProperty(materials, slot, {
      enumerable: true,
      configurable: true,
      get(): THREE.MeshPhysicalMaterial {
        let mat = cache.get(slot);
        if (!mat) {
          mat = createCadMaterial(`${spec.id}-${slot}`, color, cfg);
          cache.set(slot, mat);
          paletteAllocated.add(mat);
          specAllocated.add(mat);
        }
        return mat;
      },
    });
  }

  return materials;
}
