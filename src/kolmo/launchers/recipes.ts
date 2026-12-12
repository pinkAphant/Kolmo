import type { LauncherRecipe } from "./launcherParts.js";
import { DEFAULT_AMMO_CATALOG } from "./schema.js";

function freezeRecipe(recipe: LauncherRecipe): Readonly<LauncherRecipe> {
  for (const pos of Object.values(recipe.spec.sockets)) {
    if (pos) Object.freeze(pos);
  }
  Object.freeze(recipe.spec.sockets);
  Object.freeze(recipe.spec);
  Object.freeze(recipe.dims);
  Object.freeze(recipe.masses);
  return Object.freeze(recipe);
}

export const KOLMOGOROV_PISTOL = freezeRecipe({
  id: "kolmogorov_pistol",
  label: "Kolmogorov 9mm Sidearm",
  r2Key: "weapons/kolmogorov_pistol.glb",
  armoryArchetype: "pistol",
  spec: {
    id: "kolmogorov_pistol",
    ammoId: DEFAULT_AMMO_CATALOG.pistol.id,
    fireRateHz: 6.5,
    magazineCapacity: 15,
    reloadSec: 1.4,
    recoilImpulseNs: 3.4,
    sockets: {
      grip_primary: [0, -0.06, -0.04],
      rail_under: [0, -0.015, 0.08],
      muzzle: [0, 0.0105, 0.19],
      eject_port: [0.016, 0.024, 0.02],
      sight_align: [0, 0.038, -0.06],
    },
  },
  dims: {
    receiverLength: 0.16, receiverWidth: 0.032, receiverHeight: 0.042,
    barrelLength: 0.11, barrelDiameter: 0.018, gripHeight: 0.10,
    magLength: 0.11, boltStroke: 0.042, hasStock: false, hasPump: false,
  },
  masses: { receiver: 0.48, barrel: 0.14, bolt: 0.24, trigger: 0.02, magazine: 0.18, stock: 0, pump: 0 },
});

export const KOLMOGOROV_REVOLVER = freezeRecipe({
  id: "kolmogorov_revolver",
  label: "Kolmogorov .44 Wheelgun",
  armoryArchetype: "revolver",
  spec: {
    id: "kolmogorov_revolver",
    ammoId: DEFAULT_AMMO_CATALOG.magnum_44.id,
    fireRateHz: 4.5,
    magazineCapacity: 8,
    reloadSec: 2.2,
    recoilImpulseNs: 6.2,
    sockets: {
      grip_primary: [0, -0.068, -0.06],
      rail_top: [0, 0.053, 0.062],
      rail_under: [0, 0.0074, 0.168],
      muzzle: [0, 0.0377, 0.252],
      eject_port: [-0.018, 0.028, 0.05],
      sight_align: [0, 0.058, -0.06],
    },
  },
  dims: {
    receiverLength: 0.15, receiverWidth: 0.042, receiverHeight: 0.058,
    barrelLength: 0.165, barrelDiameter: 0.022, gripHeight: 0.105,
    magLength: 0.056, boltStroke: 0.03, hasStock: false, hasPump: false,
  },
  masses: { receiver: 0.68, barrel: 0.28, bolt: 0.42, trigger: 0.024, magazine: 0.12, stock: 0, pump: 0 },
});

export const KOLMOGOROV_SMG = freezeRecipe({
  id: "kolmogorov_smg",
  label: "Kolmogorov 9mm Compact SMG",
  r2Key: "weapons/kolmogorov_smg.glb",
  armoryArchetype: "smg",
  spec: {
    id: "kolmogorov_smg",
    ammoId: DEFAULT_AMMO_CATALOG.pistol.id,
    fireRateHz: 14.0,
    magazineCapacity: 32,
    reloadSec: 1.7,
    recoilImpulseNs: 3.1,
    sockets: {
      grip_primary: [0, -0.07, -0.05],
      grip_secondary: [0, -0.04, 0.18],
      rail_top: [0, 0.038, 0.03],
      rail_under: [0, -0.028, 0.16],
      muzzle: [0, 0.014, 0.34],
      eject_port: [0.02, 0.018, 0.03],
      sight_align: [0, 0.054, -0.06],
    },
  },
  dims: {
    receiverLength: 0.21, receiverWidth: 0.04, receiverHeight: 0.058,
    barrelLength: 0.22, barrelDiameter: 0.02, gripHeight: 0.105,
    magLength: 0.19, boltStroke: 0.06, hasStock: true, hasPump: false,
  },
  masses: { receiver: 0.96, barrel: 0.36, bolt: 0.30, trigger: 0.025, magazine: 0.32, stock: 0.34, pump: 0 },
});

export const KOLMOGOROV_CARBINE = freezeRecipe({
  id: "kolmogorov_carbine",
  label: "Kolmogorov 5.56 Modular Carbine",
  armoryArchetype: "bolt-rifle",
  spec: {
    id: "kolmogorov_carbine",
    ammoId: DEFAULT_AMMO_CATALOG.rifle.id,
    fireRateHz: 11.5,
    magazineCapacity: 30,
    reloadSec: 1.9,
    recoilImpulseNs: 4.8,
    sockets: {
      grip_primary: [0, -0.08, -0.07],
      grip_secondary: [0, -0.03, 0.28],
      rail_top: [0, 0.042, 0.04],
      rail_under: [0, -0.032, 0.24],
      muzzle: [0, 0.017, 0.5],
      eject_port: [0.024, 0.018, 0.04],
      sight_align: [0, 0.062, -0.08],
    },
  },
  dims: {
    receiverLength: 0.26, receiverWidth: 0.046, receiverHeight: 0.068,
    barrelLength: 0.37, barrelDiameter: 0.024, gripHeight: 0.11,
    magLength: 0.18, boltStroke: 0.075, hasStock: true, hasPump: false,
  },
  masses: { receiver: 1.35, barrel: 0.68, bolt: 0.38, trigger: 0.03, magazine: 0.36, stock: 0.45, pump: 0 },
});

export const KOLMOGOROV_BOLT_RIFLE = freezeRecipe({
  id: "kolmogorov_bolt_rifle",
  label: "Kolmogorov 7.62 Marksman Bolt Rifle",
  armoryArchetype: "bolt-rifle",
  spec: {
    id: "kolmogorov_bolt_rifle",
    ammoId: DEFAULT_AMMO_CATALOG.rifle.id,
    fireRateHz: 1.25,
    magazineCapacity: 5,
    reloadSec: 2.3,
    recoilImpulseNs: 11.2,
    sockets: {
      grip_primary: [0, -0.062, -0.065],
      grip_secondary: [0, -0.024, 0.32],
      rail_top: [0, 0.046, 0.04],
      rail_under: [0, -0.028, 0.28],
      muzzle: [0, 0.024, 0.68],
      eject_port: [0.022, 0.026, 0.03],
      sight_align: [0, 0.066, -0.08],
    },
  },
  dims: {
    receiverLength: 0.24, receiverWidth: 0.044, receiverHeight: 0.056,
    barrelLength: 0.56, barrelDiameter: 0.022, gripHeight: 0.105,
    magLength: 0.095, boltStroke: 0.095, hasStock: true, hasPump: false,
  },
  masses: { receiver: 1.48, barrel: 0.92, bolt: 0.34, trigger: 0.028, magazine: 0.22, stock: 0.68, pump: 0 },
});

export const KOLMOGOROV_SHOTGUN = freezeRecipe({
  id: "kolmogorov_shotgun",
  label: "Kolmogorov 12G Pump Breacher",
  r2Key: "weapons/kolmogorov_shotgun.glb",
  armoryArchetype: "shotgun",
  spec: {
    id: "kolmogorov_shotgun",
    ammoId: DEFAULT_AMMO_CATALOG.shells_12g.id,
    fireRateHz: 1.4,
    magazineCapacity: 8,
    reloadSec: 2.6,
    recoilImpulseNs: 14.5,
    sockets: {
      grip_primary: [0, -0.07, -0.08],
      grip_secondary: [0, -0.02, 0.34],
      rail_top: [0, 0.04, 0.02],
      muzzle: [0, 0.016, 0.58],
      eject_port: [0.025, 0.018, 0.05],
      sight_align: [0, 0.052, -0.09],
    },
  },
  dims: {
    receiverLength: 0.24, receiverWidth: 0.048, receiverHeight: 0.064,
    barrelLength: 0.46, barrelDiameter: 0.028, gripHeight: 0.10,
    magLength: 0.08, boltStroke: 0.085, hasStock: true, hasPump: true,
  },
  masses: { receiver: 1.45, barrel: 0.85, bolt: 0.32, trigger: 0.03, magazine: 0.22, stock: 0.52, pump: 0.28 },
});

export const KOLMOGOROV_ROTARY_GL = freezeRecipe({
  id: "kolmogorov_rotary_gl",
  label: "Kolmogorov 40mm 6-Shot Rotary Launcher",
  armoryArchetype: "rotary-gl",
  spec: {
    id: "kolmogorov_rotary_gl",
    ammoId: DEFAULT_AMMO_CATALOG.grenade_40mm.id,
    fireRateHz: 2.2,
    magazineCapacity: 6,
    reloadSec: 3.4,
    recoilImpulseNs: 18.5,
    sockets: {
      grip_primary: [0, -0.075, -0.055],
      grip_secondary: [0, -0.045, 0.24],
      rail_top: [0, 0.078, 0.08],
      rail_under: [0, -0.02, 0.22],
      muzzle: [0, 0.032, 0.44],
      sight_align: [0, 0.092, -0.05],
    },
  },
  dims: {
    receiverLength: 0.26, receiverWidth: 0.135, receiverHeight: 0.135,
    barrelLength: 0.26, barrelDiameter: 0.048, gripHeight: 0.11,
    magLength: 0.14, boltStroke: 0.04, hasStock: true, hasPump: false,
  },
  masses: { receiver: 2.25, barrel: 0.88, bolt: 1.35, trigger: 0.035, magazine: 0.65, stock: 0.55, pump: 0 },
});

export const KOLMOGOROV_RPG = freezeRecipe({
  id: "kolmogorov_rpg",
  label: "Kolmogorov Anti-Armor Launcher",
  r2Key: "weapons/kolmogorov_rpg.glb",
  armoryArchetype: "rpg",
  spec: {
    id: "kolmogorov_rpg",
    ammoId: DEFAULT_AMMO_CATALOG.rocket.id,
    fireRateHz: 0.5,
    magazineCapacity: 1,
    reloadSec: 3.2,
    recoilImpulseNs: 28.0,
    sockets: {
      grip_primary: [0, -0.09, 0.06],
      grip_secondary: [0, -0.08, -0.18],
      rail_top: [0, 0.055, 0.05],
      muzzle: [0, 0.017, 0.73],
      sight_align: [-0.035, 0.075, 0.08],
    },
  },
  dims: {
    receiverLength: 0.42, receiverWidth: 0.068, receiverHeight: 0.068,
    barrelLength: 0.52, barrelDiameter: 0.058, gripHeight: 0.11,
    magLength: 0.28, boltStroke: 0.03, hasStock: true, hasPump: false,
  },
  masses: { receiver: 2.6, barrel: 1.9, bolt: 0.18, trigger: 0.04, magazine: 1.4, stock: 0.75, pump: 0 },
});

export const PISTOL_9MM = KOLMOGOROV_PISTOL;
export const REVOLVER_44 = KOLMOGOROV_REVOLVER;
export const SMG_9MM = KOLMOGOROV_SMG;
export const CARBINE_556 = KOLMOGOROV_CARBINE;
export const BOLT_RIFLE_762 = KOLMOGOROV_BOLT_RIFLE;
export const SHOTGUN_12G = KOLMOGOROV_SHOTGUN;
export const ROTARY_GL_40MM = KOLMOGOROV_ROTARY_GL;
export const RPG_LAUNCHER = KOLMOGOROV_RPG;

export const LAUNCHER_RECIPES = Object.freeze([
  KOLMOGOROV_PISTOL,
  KOLMOGOROV_REVOLVER,
  KOLMOGOROV_SMG,
  KOLMOGOROV_CARBINE,
  KOLMOGOROV_BOLT_RIFLE,
  KOLMOGOROV_SHOTGUN,
  KOLMOGOROV_ROTARY_GL,
  KOLMOGOROV_RPG,
]);

const RECIPE_ALIASES: Readonly<Record<string, LauncherRecipe>> = Object.freeze({
  pistol: KOLMOGOROV_PISTOL,
  pistol_9mm: KOLMOGOROV_PISTOL,
  revolver: KOLMOGOROV_REVOLVER,
  revolver_44: KOLMOGOROV_REVOLVER,
  smg: KOLMOGOROV_SMG,
  smg_9mm: KOLMOGOROV_SMG,
  carbine: KOLMOGOROV_CARBINE,
  carbine_556: KOLMOGOROV_CARBINE,
  "bolt-rifle": KOLMOGOROV_BOLT_RIFLE,
  bolt_rifle: KOLMOGOROV_BOLT_RIFLE,
  bolt_rifle_762: KOLMOGOROV_BOLT_RIFLE,
  rifle: KOLMOGOROV_BOLT_RIFLE,
  shotgun: KOLMOGOROV_SHOTGUN,
  shotgun_12g: KOLMOGOROV_SHOTGUN,
  "rotary-gl": KOLMOGOROV_ROTARY_GL,
  rotary_gl: KOLMOGOROV_ROTARY_GL,
  rotary_gl_40mm: KOLMOGOROV_ROTARY_GL,
  rpg: KOLMOGOROV_RPG,
  rpg_launcher: KOLMOGOROV_RPG,
});

export function findLauncherRecipe(id: string): LauncherRecipe {
  const alias = Object.prototype.hasOwnProperty.call(RECIPE_ALIASES, id) ? RECIPE_ALIASES[id] : undefined;
  const hit = LAUNCHER_RECIPES.find((r) => r.id === id) ?? alias;
  if (!hit) throw new RangeError(`@khr3/launchers: unknown recipe "${id}"`);
  return hit;
}
