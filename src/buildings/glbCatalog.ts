import type { PieceKind } from '@khr3/c12';
import { parseRawGlbJsonDocument } from '@khr3/core/glb';

export type GlbCategoryId =
  | 'living'
  | 'bedroom'
  | 'kitchen'
  | 'dining'
  | 'diner'
  | 'bar'
  | 'arcade'
  | 'office'
  | 'bath'
  | 'alchemy'
  | 'airlock'
  | 'workshop'
  | 'bodega'
  | 'music'
  | 'outdoor'
  | 'c12';

export type GlbPlacementSlot = 'wall' | 'surface' | 'seat' | 'floor' | 'top' | 'mount' | 'c12';

export interface GlbCatalogItem {
  readonly file: string;
  readonly slug: string;
  readonly label: string;
  readonly widthM: number;
  readonly heightM: number;
  readonly depthM: number;
  readonly minYM: number;
  readonly centerXM: number;
  readonly centerZM: number;
  readonly category: GlbCategoryId;
  readonly slot: GlbPlacementSlot;
  readonly jointCount: number;
  readonly dynamicBodyCount: number;
  readonly skinPieceKind: PieceKind | null;
  /** True when smaller tabletop props can be stacked on top of this item (`topY = pos.y + heightM`). */
  readonly isSurfaceHost: boolean;
  readonly searchBlob: string;
}

export const GLB_CATEGORY_LABELS: ReadonlyArray<{ id: 'all' | GlbCategoryId; label: string }> = [
  { id: 'all', label: 'All Assets' },
  { id: 'living', label: 'Living & Lounge' },
  { id: 'bedroom', label: 'Bedroom' },
  { id: 'kitchen', label: 'Kitchen' },
  { id: 'dining', label: 'Dining' },
  { id: 'diner', label: 'Diner' },
  { id: 'bar', label: 'Tavern & Bar' },
  { id: 'arcade', label: 'Arcade & Game' },
  { id: 'office', label: 'Office & Study' },
  { id: 'alchemy', label: 'Alchemy & Arcane' },
  { id: 'airlock', label: 'Airlock & Hab' },
  { id: 'music', label: 'Audio & Stage' },
  { id: 'bodega', label: 'Shop & Bank' },
  { id: 'bath', label: 'Bath & Clinic' },
  { id: 'workshop', label: 'Garage & Workshop' },
  { id: 'outdoor', label: 'Deck & Yard' },
  { id: 'c12', label: 'C12 Architecture' },
];

export const GLB_SLOT_LABELS: ReadonlyArray<{ id: 'all' | GlbPlacementSlot | 'khr'; label: string }> = [
  { id: 'all', label: 'All Roles' },
  { id: 'wall', label: 'Wall Anchors' },
  { id: 'surface', label: 'Tables & Desks' },
  { id: 'seat', label: 'Seating' },
  { id: 'top', label: 'Tabletop Props' },
  { id: 'floor', label: 'Floor & Rugs' },
  { id: 'mount', label: 'Wall Mounts' },
  { id: 'khr', label: 'Articulated Joints' },
  { id: 'c12', label: 'C12 3m Skins' },
];

export type RawCatalogTuple = readonly [
  file: string,
  widthM: number,
  heightM: number,
  depthM: number,
  minYM: number,
  centerXM: number,
  centerZM: number,
  category: GlbCategoryId,
  slot: GlbPlacementSlot,
  jointCount: number,
  dynamicBodyCount: number,
  rawSkin: string,
];

/**
 * Built-in headless SI furniture & C12 architectural skin catalog covering all 16 categories
 * and placement slots (`wall`, `surface`, `seat`, `floor`, `top`, `mount`, `c12`) plus articulated
 * `KHR_physics_rigid_bodies` hinged/prismatic props (`jointCount > 0`).
 */
export const BUILTIN_GLB_CATALOG_TUPLES: readonly RawCatalogTuple[] = Object.freeze([
  // Living & Lounge
  ['living_credenza_hinged.glb', 1.52, 0.78, 0.46, 0, 0, 0, 'living', 'wall', 2, 2, ''],
  ['living_bookcase_tall.glb', 1.1, 1.95, 0.38, 0, 0, 0, 'living', 'wall', 0, 0, ''],
  ['living_coffee_table_oak.glb', 1.15, 0.46, 0.65, 0, 0, 0, 'living', 'surface', 0, 0, ''],
  ['armchair_club_leather.glb', 0.82, 0.84, 0.78, 0, 0, 0, 'living', 'seat', 0, 0, ''],
  ['living_woven_area_rug.glb', 1.9, 0.025, 1.4, 0, 0, 0, 'living', 'floor', 0, 0, ''],
  ['living_standing_arc_lamp.glb', 0.44, 1.68, 0.44, 0, 0, 0, 'living', 'floor', 0, 0, ''],
  ['living_ceramic_planter_top.glb', 0.22, 0.28, 0.22, 0, 0, 0, 'living', 'top', 0, 0, ''],
  ['living_wall_sconce_brass.glb', 0.24, 0.36, 0.16, 0, 0, 0, 'living', 'mount', 0, 0, ''],

  // Bedroom
  ['bedroom_wardrobe_double.glb', 1.28, 1.98, 0.56, 0, 0, 0, 'bedroom', 'wall', 2, 2, ''],
  ['bedroom_dresser_low.glb', 1.18, 0.82, 0.48, 0, 0, 0, 'bedroom', 'wall', 1, 1, ''],
  ['bedroom_nightstand_table.glb', 0.54, 0.58, 0.46, 0, 0, 0, 'bedroom', 'surface', 1, 1, ''],
  ['bedroom_boucle_ottoman.glb', 0.62, 0.46, 0.52, 0, 0, 0, 'bedroom', 'seat', 0, 0, ''],
  ['bedroom_wool_runner_rug.glb', 1.8, 0.022, 0.95, 0, 0, 0, 'bedroom', 'floor', 0, 0, ''],
  ['alarm_clock_split_flip.glb', 0.18, 0.12, 0.11, 0, 0, 0, 'bedroom', 'top', 0, 0, ''],
  ['bedroom_framed_landscape.glb', 0.78, 0.54, 0.05, 0, 0, 0, 'bedroom', 'mount', 0, 0, ''],

  // Kitchen
  ['kitchen_fridge_double_door.glb', 0.88, 1.84, 0.74, 0, 0, 0, 'kitchen', 'wall', 2, 2, ''],
  ['kitchen_sink_counter_hinged.glb', 1.48, 0.9, 0.62, 0, 0, 0, 'kitchen', 'wall', 2, 2, ''],
  ['kitchen_butcher_island.glb', 1.24, 0.9, 0.72, 0, 0, 0, 'kitchen', 'surface', 1, 1, ''],
  ['kitchen_counter_stool.glb', 0.44, 0.66, 0.44, 0, 0, 0, 'kitchen', 'seat', 0, 0, ''],
  ['kitchen_runner_mat.glb', 1.5, 0.018, 0.65, 0, 0, 0, 'kitchen', 'floor', 0, 0, ''],
  ['kitchen_espresso_maker.glb', 0.26, 0.34, 0.28, 0, 0, 0, 'kitchen', 'top', 0, 0, ''],
  ['kitchen_kettle_enamel.glb', 0.2, 0.22, 0.2, 0, 0, 0, 'kitchen', 'top', 0, 0, ''],
  ['kitchen_magnetic_knife_rack.glb', 0.58, 0.18, 0.08, 0, 0, 0, 'kitchen', 'mount', 0, 0, ''],

  // Dining
  ['dining_hutch_buffet.glb', 1.4, 0.88, 0.46, 0, 0, 0, 'dining', 'wall', 2, 2, ''],
  ['dining_trestle_table.glb', 1.38, 0.76, 0.84, 0, 0, 0, 'dining', 'surface', 0, 0, ''],
  ['dining_spindle_chair.glb', 0.48, 0.84, 0.5, 0, 0, 0, 'dining', 'seat', 0, 0, ''],
  ['dining_flatweave_rug.glb', 2.0, 0.02, 1.5, 0, 0, 0, 'dining', 'floor', 0, 0, ''],
  ['dining_fruit_bowl_ceramic.glb', 0.28, 0.14, 0.28, 0, 0, 0, 'dining', 'top', 0, 0, ''],
  ['dining_pendulum_wall_clock.glb', 0.34, 0.58, 0.12, 0, 0, 0, 'dining', 'mount', 1, 1, ''],

  // Diner
  ['diner_pie_display_case.glb', 1.22, 0.96, 0.54, 0, 0, 0, 'diner', 'wall', 1, 1, ''],
  ['diner_laminate_table.glb', 1.12, 0.75, 0.76, 0, 0, 0, 'diner', 'surface', 0, 0, ''],
  ['diner_chrome_vinyl_chair.glb', 0.48, 0.82, 0.52, 0, 0, 0, 'diner', 'seat', 0, 0, ''],
  ['diner_checker_floor_mat.glb', 1.7, 0.018, 1.1, 0, 0, 0, 'diner', 'floor', 0, 0, ''],
  ['diner_jukebox_neon.glb', 0.78, 1.48, 0.56, 0, 0, 0, 'diner', 'floor', 0, 0, ''],
  ['diner_condiment_caddy.glb', 0.22, 0.18, 0.16, 0, 0, 0, 'diner', 'top', 0, 0, ''],
  ['diner_neon_open_sign.glb', 0.74, 0.38, 0.09, 0, 0, 0, 'diner', 'mount', 0, 0, ''],

  // Bar
  ['bar_keg_cooler_cabinet.glb', 1.36, 0.94, 0.58, 0, 0, 0, 'bar', 'wall', 2, 2, ''],
  ['bar_high_pub_table.glb', 0.86, 0.98, 0.86, 0, 0, 0, 'bar', 'surface', 0, 0, ''],
  ['bar_swivel_pub_stool.glb', 0.44, 0.74, 0.44, 0, 0, 0, 'bar', 'seat', 1, 1, ''],
  ['bar_bottle_flight_tray.glb', 0.28, 0.26, 0.18, 0, 0, 0, 'bar', 'top', 0, 0, ''],
  ['bar_dartboard_cabinet.glb', 0.62, 0.68, 0.11, 0, 0, 0, 'bar', 'mount', 2, 2, ''],

  // Arcade
  ['arcade_pinball_cabinet.glb', 0.76, 1.82, 1.34, 0, 0, 0, 'arcade', 'wall', 1, 1, ''],
  ['arcade_upright_cabinet.glb', 0.72, 1.78, 0.84, 0, 0, 0, 'arcade', 'wall', 1, 1, ''],
  ['arcade_cocktail_table.glb', 0.88, 0.72, 0.68, 0, 0, 0, 'arcade', 'surface', 0, 0, ''],
  ['arcade_molded_stool.glb', 0.44, 0.56, 0.44, 0, 0, 0, 'arcade', 'seat', 0, 0, ''],
  ['arcade_neon_carpet_rug.glb', 1.85, 0.02, 1.35, 0, 0, 0, 'arcade', 'floor', 0, 0, ''],
  ['arcade_token_hopper_box.glb', 0.24, 0.22, 0.2, 0, 0, 0, 'arcade', 'top', 0, 0, ''],
  ['arcade_highscore_marquee.glb', 0.86, 0.34, 0.08, 0, 0, 0, 'arcade', 'mount', 0, 0, ''],

  // Office
  ['office_filing_cabinet_drawers.glb', 0.52, 1.32, 0.62, 0, 0, 0, 'office', 'wall', 3, 3, ''],
  ['office_drafting_desk.glb', 1.34, 0.76, 0.72, 0, 0, 0, 'office', 'surface', 1, 1, ''],
  ['office_task_chair_swivel.glb', 0.58, 0.92, 0.58, 0, 0, 0, 'office', 'seat', 1, 1, ''],
  ['office_banker_desk_lamp.glb', 0.24, 0.38, 0.2, 0, 0, 0, 'office', 'top', 0, 0, ''],
  ['office_cork_pinboard.glb', 0.92, 0.62, 0.05, 0, 0, 0, 'office', 'mount', 0, 0, ''],

  // Alchemy
  ['alchemy_apothecary_chest.glb', 1.28, 1.05, 0.48, 0, 0, 0, 'alchemy', 'wall', 2, 2, ''],
  ['alchemy_scribing_table.glb', 1.26, 0.78, 0.74, 0, 0, 0, 'alchemy', 'surface', 0, 0, ''],
  ['alchemy_carved_stool.glb', 0.46, 0.54, 0.46, 0, 0, 0, 'alchemy', 'seat', 0, 0, ''],
  ['alchemy_astrolabe_rug.glb', 1.75, 0.02, 1.75, 0, 0, 0, 'alchemy', 'floor', 0, 0, ''],
  ['alchemy_retort_alembic.glb', 0.26, 0.36, 0.22, 0, 0, 0, 'alchemy', 'top', 0, 0, ''],
  ['alchemy_herb_drying_rack.glb', 0.74, 0.48, 0.16, 0, 0, 0, 'alchemy', 'mount', 0, 0, ''],

  // Airlock & Hab
  ['airlock_bulkhead_locker.glb', 1.16, 1.88, 0.54, 0, 0, 0, 'airlock', 'wall', 2, 2, ''],
  ['airlock_telemetry_console.glb', 1.22, 0.88, 0.64, 0, 0, 0, 'airlock', 'surface', 0, 0, ''],
  ['airlock_jump_seat.glb', 0.52, 0.78, 0.48, 0, 0, 0, 'airlock', 'seat', 1, 1, ''],
  ['airlock_sample_canister.glb', 0.22, 0.28, 0.22, 0, 0, 0, 'airlock', 'top', 0, 0, ''],
  ['airlock_pressure_gauge_panel.glb', 0.54, 0.46, 0.1, 0, 0, 0, 'airlock', 'mount', 0, 0, ''],

  // Workshop
  ['workshop_tool_locker_hinged.glb', 1.18, 1.82, 0.54, 0, 0, 0, 'workshop', 'wall', 2, 2, ''],
  ['workshop_heavy_steel_bench.glb', 1.48, 0.88, 0.72, 0, 0, 0, 'workshop', 'surface', 1, 1, ''],
  ['workshop_shop_stool.glb', 0.44, 0.62, 0.44, 0, 0, 0, 'workshop', 'seat', 0, 0, ''],
  ['workshop_rubber_anti_fatigue_mat.glb', 1.6, 0.022, 0.85, 0, 0, 0, 'workshop', 'floor', 0, 0, ''],
  ['workshop_bench_vise_cast.glb', 0.26, 0.22, 0.3, 0, 0, 0, 'workshop', 'top', 1, 1, ''],
  ['workshop_pegboard_tool_rack.glb', 1.1, 0.68, 0.08, 0, 0, 0, 'workshop', 'mount', 0, 0, ''],

  // Bodega
  ['bodega_ice_chest_freezer.glb', 1.32, 0.92, 0.64, 0, 0, 0, 'bodega', 'wall', 2, 2, ''],
  ['bodega_checkout_counter.glb', 1.36, 0.92, 0.66, 0, 0, 0, 'bodega', 'surface', 1, 1, ''],
  ['bodega_cash_register_retro.glb', 0.32, 0.3, 0.28, 0, 0, 0, 'bodega', 'top', 1, 1, ''],
  ['bodega_price_board_sign.glb', 0.82, 0.52, 0.06, 0, 0, 0, 'bodega', 'mount', 0, 0, ''],

  // Bath
  ['bath_vanity_sink_cabinet.glb', 0.98, 0.86, 0.52, 0, 0, 0, 'bath', 'wall', 2, 2, ''],
  ['bath_cotton_bathmat.glb', 0.95, 0.02, 0.6, 0, 0, 0, 'bath', 'floor', 0, 0, ''],
  ['bath_medicine_mirror_cabinet.glb', 0.64, 0.72, 0.16, 0, 0, 0, 'bath', 'mount', 1, 1, ''],

  // Music
  ['music_amp_stack_cabinet.glb', 0.78, 1.42, 0.42, 0, 0, 0, 'music', 'wall', 0, 0, ''],
  ['music_mixing_console_desk.glb', 1.32, 0.82, 0.74, 0, 0, 0, 'music', 'surface', 0, 0, ''],
  ['music_drummer_throne_stool.glb', 0.46, 0.56, 0.46, 0, 0, 0, 'music', 'seat', 0, 0, ''],
  ['music_vinyl_turntable_deck.glb', 0.36, 0.14, 0.3, 0, 0, 0, 'music', 'top', 1, 1, ''],
  ['music_acoustic_foam_panel.glb', 0.64, 0.64, 0.06, 0, 0, 0, 'music', 'mount', 0, 0, ''],

  // Outdoor
  ['outdoor_teak_deck_box.glb', 1.24, 0.64, 0.56, 0, 0, 0, 'outdoor', 'wall', 1, 1, ''],
  ['outdoor_slatted_picnic_table.glb', 1.32, 0.74, 0.82, 0, 0, 0, 'outdoor', 'surface', 0, 0, ''],
  ['outdoor_folding_deck_chair.glb', 0.56, 0.82, 0.62, 0, 0, 0, 'outdoor', 'seat', 0, 0, ''],
  ['outdoor_storm_lantern.glb', 0.18, 0.3, 0.18, 0, 0, 0, 'outdoor', 'top', 0, 0, ''],

  // C12 3m Structural Skins
  ['c12_foundation_square.glb', 3.0, 0.22, 3.0, -0.22, 0, 0, 'c12', 'c12', 0, 0, 'FoundationSquare'],
  ['c12_foundation_triangle.glb', 3.0, 0.22, 2.598, -0.22, 0, 0, 'c12', 'c12', 0, 0, 'FoundationTriangle'],
  ['c12_street_curb_3x3.glb', 3.0, 0.256, 3.0, -0.22, 0, 0, 'c12', 'c12', 0, 0, 'Street'],
  ['c12_wall_timber.glb', 3.0, 3.0, 0.11, 0, 0, 0, 'c12', 'c12', 0, 0, 'Wall'],
  ['c12_doorway_frame.glb', 3.0, 3.0, 0.14, 0, 0, 0, 'c12', 'c12', 0, 0, 'Doorway'],
  ['c12_door_leaf_hinged.glb', 0.97, 2.07, 0.05, 0, 0.485, 0, 'c12', 'c12', 0, 0, 'DoorLeaf'],
  ['c12_floor_square_3x3.glb', 3.0, 0.14, 3.0, -0.14, 0, 0, 'c12', 'c12', 0, 0, 'Floor'],
  ['c12_floor_triangle_3m.glb', 3.0, 0.14, 2.598, -0.14, 0, 0, 'c12', 'c12', 0, 0, 'FloorTriangle'],
  ['c12_roof_gable_3x3.glb', 3.1, 1.68, 3.1, 0, 0, 0, 'c12', 'c12', 0, 0, 'Roof'],
  ['c12_roof_triangle_spire.glb', 3.05, 1.68, 2.64, 0, 0, 0, 'c12', 'c12', 0, 0, 'RoofTriangle'],
  ['c12_stairs_timber.glb', 3.0, 3.86, 3.0, -0.14, 0, 0, 'c12', 'c12', 0, 0, 'Stairs'],
]);

function humanizeSlug(slug: string): string {
  const stripped = slug.replace(/^(c12|ev|wf|sd|ss|kit|kcab|inst|ind|sf|rx|tp)_/i, (m) => {
    const pref = m.slice(0, -1).toLowerCase();
    const map: Record<string, string> = {
      c12: 'C12 ',
      ss: 'Hab ',
      kit: 'Kitchen ',
      kcab: 'Cabinet ',
      inst: '',
      ind: 'Industrial ',
      sf: 'Sci-Fi ',
      ev: '',
      wf: '',
      sd: '',
    };
    return map[pref] ?? '';
  });
  return stripped
    .split(/[_-]+/)
    .filter(Boolean)
    .map((w) => (w.length <= 2 && /\d/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ');
}

export function hydrateGlbCatalog(tuples: readonly RawCatalogTuple[]): GlbCatalogItem[] {
  const items: GlbCatalogItem[] = [];
  for (const t of tuples) {
    const [file, widthM, heightM, depthM, minYM, centerXM, centerZM, category, slot, jointCount, dynamicBodyCount, rawSkin] = t;
    const slug = file.replace(/\.glb$/i, '');
    const label = humanizeSlug(slug);
    const isSurfaceHost =
      slot === 'surface' ||
      (slot === 'wall' &&
        heightM >= 0.52 &&
        heightM <= 1.18 &&
        widthM >= 0.36 &&
        depthM >= 0.28 &&
        !/(toilet|shower|sink_tilt|chair|bed_bunk)/i.test(slug));
    const skinPieceKind = rawSkin ? (rawSkin as PieceKind) : null;
    items.push({
      file,
      slug,
      label,
      widthM,
      heightM,
      depthM,
      minYM,
      centerXM,
      centerZM,
      category,
      slot,
      jointCount,
      dynamicBodyCount,
      skinPieceKind,
      isSurfaceHost,
      searchBlob: `${slug.toLowerCase()} ${label.toLowerCase()} ${category} ${slot}`,
    });
  }
  items.sort((a, b) => {
    const aIsC12 = a.slot === 'c12' ? 1 : 0;
    const bIsC12 = b.slot === 'c12' ? 1 : 0;
    if (aIsC12 !== bIsC12) return aIsC12 - bIsC12;
    return a.label.localeCompare(b.label);
  });
  return items;
}

let catalogCache: GlbCatalogItem[] | null = null;
let catalogByFileCache: Map<string, GlbCatalogItem> | null = null;

function ensureBuiltinWarm(): GlbCatalogItem[] {
  if (!catalogCache) {
    const hydrated = hydrateGlbCatalog(BUILTIN_GLB_CATALOG_TUPLES);
    catalogCache = hydrated;
    catalogByFileCache = new Map(hydrated.map((it) => [it.file, it]));
  }
  return catalogCache;
}

/** Built-in recipes stay available when authors register a separate import library. */
export const CONSTRUCTION_STOCK = new Map(
  hydrateGlbCatalog(BUILTIN_GLB_CATALOG_TUPLES).map(item => [item.slug, item]),
);

export function registerGlbCatalog(items: readonly GlbCatalogItem[]): readonly GlbCatalogItem[] {
  const copy = [...items];
  catalogCache = copy;
  catalogByFileCache = new Map(copy.map((it) => [it.file, it]));
  return copy;
}

export function getCachedGlbCatalog(): readonly GlbCatalogItem[] {
  return ensureBuiltinWarm();
}

export function getGlbCatalogItem(file: string): GlbCatalogItem | undefined {
  ensureBuiltinWarm();
  return catalogByFileCache?.get(file);
}

export interface LoadGlbCatalogOptions {
  readonly catalogPath?: string;
  readonly tuples?: readonly RawCatalogTuple[];
  /** Optional async text loader for `catalogPath` (defaults to browser/runtime `fetch`). */
  readonly loadText?: (path: string) => Promise<string>;
}

export async function ensureGlbCatalogLoaded(
  options?: LoadGlbCatalogOptions,
): Promise<readonly GlbCatalogItem[]> {
  if (options?.tuples) {
    return registerGlbCatalog(hydrateGlbCatalog(options.tuples));
  }
  if (options?.catalogPath) {
    let raw: string;
    if (options.loadText) {
      raw = await options.loadText(options.catalogPath);
    } else {
      const res = await fetch(options.catalogPath);
      if (!res.ok) throw new Error(`Failed to fetch GLB catalog (${res.status}): ${options.catalogPath}`);
      raw = await res.text();
    }
    const json = JSON.parse(raw) as { items?: RawCatalogTuple[] };
    return registerGlbCatalog(hydrateGlbCatalog(json.items ?? []));
  }
  return ensureBuiltinWarm();
}

export interface GlbCatalogFilter {
  readonly query?: string;
  readonly category?: 'all' | GlbCategoryId;
  readonly slot?: 'all' | GlbPlacementSlot | 'khr';
  readonly limit?: number;
}

export function queryGlbCatalog(
  catalog: readonly GlbCatalogItem[],
  filter: GlbCatalogFilter,
): { totalMatches: number; results: GlbCatalogItem[] } {
  const qTokens = (filter.query ?? '')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  const cat = filter.category ?? 'all';
  const slot = filter.slot ?? 'all';
  const limit = filter.limit ?? 120;

  const matched: GlbCatalogItem[] = [];
  let totalMatches = 0;

  for (const item of catalog) {
    if (cat !== 'all' && item.category !== cat) continue;
    if (slot === 'khr') {
      if (item.jointCount === 0) continue;
    } else if (slot === 'c12') {
      if (!item.skinPieceKind) continue;
    } else if (slot !== 'all' && item.slot !== slot) {
      continue;
    }
    if (qTokens.length > 0) {
      let ok = true;
      for (const tok of qTokens) {
        if (!item.searchBlob.includes(tok)) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
    }
    totalMatches++;
    if (matched.length < limit) matched.push(item);
  }

  return { totalMatches, results: matched };
}

type Mat4Tuple = [
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
  number, number, number, number,
];

const IDENTITY_MAT4: Mat4Tuple = [
  1, 0, 0, 0,
  0, 1, 0, 0,
  0, 0, 1, 0,
  0, 0, 0, 1,
];

function mulMat4(a: Mat4Tuple, b: Mat4Tuple): Mat4Tuple {
  const out = new Array<number>(16).fill(0) as unknown as Mat4Tuple;
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      out[col * 4 + row] =
        a[0 * 4 + row]! * b[col * 4 + 0]! +
        a[1 * 4 + row]! * b[col * 4 + 1]! +
        a[2 * 4 + row]! * b[col * 4 + 2]! +
        a[3 * 4 + row]! * b[col * 4 + 3]!;
    }
  }
  return out;
}

function trsToMat4(
  t: readonly number[] = [0, 0, 0],
  q: readonly number[] = [0, 0, 0, 1],
  s: readonly number[] = [1, 1, 1],
): Mat4Tuple {
  const x = q[0] ?? 0;
  const y = q[1] ?? 0;
  const z = q[2] ?? 0;
  const w = q[3] ?? 1;
  const x2 = x + x;
  const y2 = y + y;
  const z2 = z + z;
  const xx = x * x2;
  const xy = x * y2;
  const xz = x * z2;
  const yy = y * y2;
  const yz = y * z2;
  const zz = z * z2;
  const wx = w * x2;
  const wy = w * y2;
  const wz = w * z2;
  const sx = s[0] ?? 1;
  const sy = s[1] ?? 1;
  const sz = s[2] ?? 1;

  return [
    (1 - (yy + zz)) * sx, (xy + wz) * sx, (xz - wy) * sx, 0,
    (xy - wz) * sy, (1 - (xx + zz)) * sy, (yz + wx) * sy, 0,
    (xz + wy) * sz, (yz - wx) * sz, (1 - (xx + yy)) * sz, 0,
    t[0] ?? 0, t[1] ?? 0, t[2] ?? 0, 1,
  ];
}

interface RawGltfNode {
  name?: string;
  mesh?: number;
  children?: number[];
  matrix?: number[];
  translation?: number[];
  rotation?: number[];
  scale?: number[];
  extras?: Record<string, unknown>;
  extensions?: {
    KHR_physics_rigid_bodies?: {
      motion?: { isKinematic?: boolean; mass?: number };
      collider?: unknown;
      joint?: unknown;
    };
  };
}

interface RawGltfJson {
  scenes?: Array<{ nodes?: number[] }>;
  scene?: number;
  nodes?: RawGltfNode[];
  meshes?: Array<{ primitives?: Array<{ attributes?: { POSITION?: number } }> }>;
  accessors?: Array<{ min?: number[]; max?: number[] }>;
}

function computeGltfJsonBounds(json: RawGltfJson): {
  minX: number;
  minY: number;
  minZ: number;
  maxX: number;
  maxY: number;
  maxZ: number;
} {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  const nodes = json.nodes ?? [];
  const meshes = json.meshes ?? [];
  const accessors = json.accessors ?? [];

  const visited = new Set<number>();
  const visit = (nodeIdx: number, parentMat: Mat4Tuple): void => {
    if (visited.has(nodeIdx)) return;
    const node = nodes[nodeIdx];
    if (!node) return;
    visited.add(nodeIdx);
    const localMat: Mat4Tuple =
      Array.isArray(node.matrix) && node.matrix.length === 16
        ? (node.matrix as unknown as Mat4Tuple)
        : trsToMat4(node.translation, node.rotation, node.scale);
    const worldMat = mulMat4(parentMat, localMat);

    if (typeof node.mesh === 'number') {
      const mesh = meshes[node.mesh];
      for (const prim of mesh?.primitives ?? []) {
        const posIdx = prim.attributes?.POSITION;
        if (typeof posIdx !== 'number') continue;
        const acc = accessors[posIdx];
        if (!acc?.min || !acc?.max || acc.min.length < 3 || acc.max.length < 3) continue;
        const xs = [acc.min[0]!, acc.max[0]!];
        const ys = [acc.min[1]!, acc.max[1]!];
        const zs = [acc.min[2]!, acc.max[2]!];
        for (const lx of xs) {
          for (const ly of ys) {
            for (const lz of zs) {
              const wx = worldMat[0] * lx + worldMat[4] * ly + worldMat[8] * lz + worldMat[12];
              const wy = worldMat[1] * lx + worldMat[5] * ly + worldMat[9] * lz + worldMat[13];
              const wz = worldMat[2] * lx + worldMat[6] * ly + worldMat[10] * lz + worldMat[14];
              if (wx < minX) minX = wx;
              if (wy < minY) minY = wy;
              if (wz < minZ) minZ = wz;
              if (wx > maxX) maxX = wx;
              if (wy > maxY) maxY = wy;
              if (wz > maxZ) maxZ = wz;
            }
          }
        }
      }
    }

    for (const childIdx of node.children ?? []) {
      visit(childIdx, worldMat);
    }
  };

  const sceneIdx = json.scene ?? 0;
  let rootNodes = json.scenes?.[sceneIdx]?.nodes;
  if (!rootNodes) {
    const childSet = new Set<number>();
    for (const node of nodes) {
      for (const childIdx of node?.children ?? []) {
        childSet.add(childIdx);
      }
    }
    rootNodes = [];
    for (let i = 0; i < nodes.length; i++) {
      if (!childSet.has(i)) rootNodes.push(i);
    }
  }
  for (const idx of rootNodes) {
    visit(idx, IDENTITY_MAT4);
  }

  if (!Number.isFinite(minX)) {
    return { minX: -0.25, minY: 0, minZ: -0.25, maxX: 0.25, maxY: 0.5, maxZ: 0.25 };
  }
  return { minX, minY, minZ, maxX, maxY, maxZ };
}

/** Classifies a GLB slug + SI dimensions + `buildingRole` extras into a catalog category. */
export function classifyGlbCategory(
  slug: string,
  w: number,
  h: number,
  d: number,
  buildingRoles: ReadonlySet<string> = new Set(),
): GlbCategoryId {
  const lower = slug.toLowerCase();
  const prefix = slug.split('_')[0];

  if (
    prefix === 'c12' ||
    prefix === 'R' ||
    prefix === 'S' ||
    prefix === 'L' ||
    buildingRoles.has('road') ||
    buildingRoles.has('sidewalk') ||
    buildingRoles.has('wall') ||
    buildingRoles.has('roof') ||
    buildingRoles.has('foundation') ||
    /^(wall|roof|floor_square|floor_triangle|floor_hatch|foundation|facade|dormer|porch|stair|stairs|door_|window_|awning|bridge|rambler|quay|egress)/.test(lower)
  ) {
    return 'c12';
  }

  if (/^(airlock|ss|cryo|cockpit|fusion|sat|robotics|station|sf|hazmat|geiger|laser)/.test(lower)) return 'airlock';
  if (/^(alchemy|apothecary|arcane|wizard|druid|magic|rune|spell|fae|crystal|crypt|dungeon|rpg|guild|potion)/.test(lower)) return 'alchemy';
  if (/^(arcade|game|pinball|slot|smash|retro|crt|disco|party)/.test(lower)) return 'arcade';
  if (/^(bar|backbar|barstool|tavern|wine|bottle|decanter|shaker|shot|hookah|bong|bubbler|ashtray|cigar|cig|vape|lighter)/.test(lower)) return 'bar';
  if (/^(diner|food|candy|slushy|nacho|ice_cream)/.test(lower)) return 'diner';
  if (/^(bodega|shop|merchant|vending|lottery|barcode|bank)/.test(lower)) return 'bodega';
  if (/^(kcab|kit|kitchen|fridge|stove|oven|range|sink|microwave|dishwasher|bakers|coffee|toaster|blender)/.test(lower)) return 'kitchen';
  if (/^(dining)/.test(lower)) return 'dining';
  if (/^(bed|nightstand|wardrobe|armoire|dresser|pillow|duvet|blanket|sheet|sleeping|alarm|linen)/.test(lower)) return 'bedroom';
  if (/^(bath|bathroom|bathtub|bathmat|shower|toilet|vanity|towel|soap|toothbrush|hairdryer|salon|manicure|nail|shaving|tp|laundry|medicine|pharma|rx|pill|clinic)/.test(lower)) return 'bath';
  if (/^(desk|office|oscilloscope|tech|cable|charger|powerbank|phone|sticky|paperweight|bookshelf|hutch)/.test(lower)) return 'office';
  if (/^(inst|audio|dj|vinyl|headphone|headphones|earbuds|wireless|tape)/.test(lower)) return 'music';
  if (/^(garage|ind|welding|smithy|vice|salvage|scrap|junkyard|recycler|generator|engine|battery|wheel|veh|offroad|moto|kart|trailer|longdrive|roadtrip|pit|utility|container|box|cabletie)/.test(lower)) return 'workshop';
  if (/^(sd|wf|ev|camp|fence|plant|planter|tree|dock|marine|ship|pirate|skate|roadside|urban|wasteland|mailbox|trash|litter|barrier|gate|bench|totem|statue|mon|wild|wind)/.test(lower)) return 'outdoor';

  if (Math.max(w, d) >= 2.85 && h >= 2.5) return 'c12';
  return 'living';
}

/** Classifies a GLB slug + category + SI dimensions into a spatial auto-furnish placement slot. */
export function classifyGlbSlot(
  slug: string,
  cat: GlbCategoryId,
  w: number,
  h: number,
  d: number,
): GlbPlacementSlot {
  const lower = slug.toLowerCase();
  if (cat === 'c12') return 'c12';

  if (
    /^(kcab_upper|blind_|curtain_|awning_|neon|wall_lamp|sconce|mirror_wall)/.test(lower) ||
    /(hanging|wall_mount|wall_rack|wall_shelf|wall_clock|poster|plaque|banner|curtain|window_blind)/.test(lower)
  ) {
    return 'mount';
  }

  if (
    /^(armchair|sofa|loveseat|sectional|recliner|ottoman|beanbag|barstool|bench|chair)_/.test(lower) ||
    /(_chair|_stool|_sofa|_couch|_bench|_seat|_ottoman|_armchair|_rocking)/.test(lower)
  ) {
    return 'seat';
  }

  if (
    /^(desk|table|dining_table|nightstand)_/.test(lower) ||
    /(coffee_table|side_table|end_table|dining_table|bistro_square|cocktail_table|worktable|desk|kotatsu|island|bar_counter|teller_counter|ticket_counter)/.test(lower)
  ) {
    return 'surface';
  }

  const footprintMax = Math.max(w, d);
  const volume = w * h * d;
  if (
    (h <= 0.56 && footprintMax <= 0.72 && volume <= 0.16 && !/(rug|mat|bathmat|cushion|pillow|step|scale_floor)/.test(lower)) ||
    /^(alarm_clock|ashtray|kit_|table_lamp|lamp_|mug_|candy_|lighter_|vape_|incense_|bong_|bubbler_|hookah_|pill_|rx_|pharma_|soap_|toothbrush_|tape_|charger_|powerbank_|phone_|earbuds_|headphone|fidget_|paperweight|bobblehead|match|cigar|cig|mint|gum|wallet|watch|glasses|sunglasses|eyewear|eyeshadow|compact|nail|tweezers|shaker|shot|bottle|decanter)/.test(lower)
  ) {
    return 'top';
  }

  if (
    /^(bed|wardrobe|armoire|dresser|bookshelf|kcab_base|kcab_tall|fridge|stove|oven|range|sink|dishwasher|vanity|shower|bathtub|toilet|fireplace|vending|backbar|bakers_rack|sideboard|hutch|bodega|airlock|arcade_lightgun|arcade_pinball|arcade_claw|arcade_coin|arcade_capsule|arcade_token|arcade_retro_photo|arcade_viewer)_/.test(lower) ||
    /(cabinet|bookshelf|bookcase|shelving|rack|locker|wardrobe|armoire|dresser|credenza|sideboard|fridge|refrigerator|freezer|stove|oven|washer|dryer|sink|vanity|bed_bunk|bed_single|bed_queen|bed_king|bed_double|booth|fireplace|hearth|jukebox|vending|kiosk|arcade_cab|vault|safe)/.test(lower)
  ) {
    return 'wall';
  }

  if (h <= 0.08 || /(rug|carpet|bathmat|floor_lamp|torchiere|plant|planter|tree|statue|totem|air_hockey|alley_roller|pool_table)/.test(lower)) {
    return 'floor';
  }

  if (h >= 1.15 && d <= w * 1.15) return 'wall';
  if (h >= 0.68 && h <= 1.08 && w >= 0.75 && d >= 0.45) return 'surface';
  return 'floor';
}

/** Infers whether a 3m architectural GLB maps cleanly onto a C12 `PieceKind` skin override. */
export function inferC12SkinKind(slug: string, w: number, h: number, d: number): PieceKind | null {
  const lower = slug.toLowerCase();
  if (/^wall_.*_3x3/.test(lower) || /^c12_.*wall.*_3x3/.test(lower)) {
    if (/(doorframe|door_|entry|window|win_)/.test(lower)) return 'Doorway';
    return 'Wall';
  }
  if (lower === 'floor_square_3x3' || /^c12_.*slab_3x3/.test(lower)) return 'Floor';
  if (lower === 'floor_triangle_3m') return 'FloorTriangle';
  if (/^roof_(flat|gable)_3x3/.test(lower) || /^c12_.*roof.*_3x3/.test(lower)) return 'Roof';
  if (lower === 'roof_triangle_3m') return 'RoofTriangle';
  if (/^c12_stair_.*3x3/.test(lower)) return 'Stairs';
  if (w >= 2.8 && w <= 3.2 && d >= 2.8 && d <= 3.2 && h <= 0.45 && /(road|cobble|street|sidewalk|corner_3x3)/.test(lower)) {
    return 'Street';
  }
  return null;
}

/**
 * Parses a binary glTF 2.0 `.glb` buffer's JSON chunk (node TRS bounds + `KHR_physics_rigid_bodies`
 * joint/dynamic counts) into a compact `RawCatalogTuple` headlessly with zero WebGL or filesystem I/O.
 */
export function indexGlbBufferToCatalogTuple(
  fileName: string,
  buffer: ArrayBuffer | Uint8Array,
): RawCatalogTuple | null {
  let json: RawGltfJson;
  try {
    json = parseRawGlbJsonDocument<RawGltfJson>(buffer);
  } catch {
    return null;
  }
  const bounds = computeGltfJsonBounds(json);

  const w = Number(Math.max(0.02, bounds.maxX - bounds.minX).toFixed(3));
  const h = Number(Math.max(0.01, bounds.maxY - bounds.minY).toFixed(3));
  const d = Number(Math.max(0.02, bounds.maxZ - bounds.minZ).toFixed(3));
  const minY = Number(bounds.minY.toFixed(4));
  const cx = Number(((bounds.minX + bounds.maxX) * 0.5).toFixed(3));
  const cz = Number(((bounds.minZ + bounds.maxZ) * 0.5).toFixed(3));

  const roles = new Set<string>();
  let joints = 0;
  let dynBodies = 0;
  for (const n of json.nodes ?? []) {
    const r = n.extras?.buildingRole;
    if (typeof r === 'string') roles.add(r);
    const rb = n.extensions?.KHR_physics_rigid_bodies;
    if (rb?.joint) joints++;
    if (rb?.motion && !rb.motion.isKinematic) dynBodies++;
  }

  const cleanFile = fileName.trim().replace(/^\/?(?:public\/)?(?:glb\/)?/, '');
  const slug = cleanFile.replace(/\.glb$/i, '');
  const cat = classifyGlbCategory(slug, w, h, d, roles);
  const slot = classifyGlbSlot(slug, cat, w, h, d);
  const skinKind = inferC12SkinKind(slug, w, h, d) ?? '';

  return [cleanFile, w, h, d, minY, cx, cz, cat, slot, joints, dynBodies, skinKind];
}
