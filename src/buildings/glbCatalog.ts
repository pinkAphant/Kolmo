import type { PieceKind } from '@khr3/c12';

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
  ['diner_formica_table.glb', 1.12, 0.75, 0.76, 0, 0, 0, 'diner', 'surface', 0, 0, ''],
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
  const stripped = slug.replace(/^(c12|ev|wf|sd|ss|kit|kcab|inst|ind|sf|rx|tp|qi)_/i, (m) => {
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
}

export async function ensureGlbCatalogLoaded(
  options?: LoadGlbCatalogOptions,
): Promise<readonly GlbCatalogItem[]> {
  if (options?.tuples) {
    return registerGlbCatalog(hydrateGlbCatalog(options.tuples));
  }
  if (options?.catalogPath) {
    let raw: string;
    if (/^https?:\/\//i.test(options.catalogPath) || typeof process === 'undefined' || !process.versions?.node) {
      const res = await fetch(options.catalogPath);
      if (!res.ok) throw new Error(`Failed to fetch GLB catalog (${res.status}): ${options.catalogPath}`);
      raw = await res.text();
    } else {
      const fsMod = 'node:fs/promises';
      const fs = (await import(/* @vite-ignore */ fsMod)) as { readFile(p: string, enc: BufferEncoding): Promise<string> };
      raw = await fs.readFile(options.catalogPath, 'utf8');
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
