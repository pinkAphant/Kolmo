import { createHash } from "node:crypto";
import { cpSync, existsSync, readFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

export const houseOrigin = "https://kolmo.optimuspi.workers.dev";
export const receipt = resolve(".cache/house-r2.json");
export const starter = new Set([
  "armchair_club_leather", "sofa_2seat_fabric", "coffee_table_drawer_farmhouse",
  "rug_living_large_rect", "lamp_origami_paper", "bookshelf_cube_2x2_birch",
  "tv_stand_low_oak_doors", "plant_aloe_vera_ceramic", "dining_table_round_oak_4seat",
  "dining_chair_windsor_oak", "kitchen_island_rolling_cart", "kitchen_sink_single_prep_faucet",
  "stove_electric_smooth_home", "fridge_french_door_steel", "bed_queen_walnut_midcentury",
  "bed_twin_pine_slat", "nightstand_1drawer_shelf_oak", "dresser_4drawer_tallboy_oak",
  "wardrobe_double_drawers", "alarm_clock_split_flip", "sink_pedestal_classic_ceramic",
  "toilet_one_piece_modern", "bathtub_alcove_1500", "rug_hallway_runner",
].map(id => id + ".glb"));

export const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
export const publicRoot = resolve("site/public");
export const modelFile = (name: string) => join(publicRoot, "house", name);

export function housePlan() {
  const catalog = JSON.parse(readFileSync("site/stations/house/engine/glb-catalog.json", "utf8"));
  const names = new Set<string>(catalog.items.map(([name]: [string]) => name));
  if (!names.size || names.size !== catalog.count) throw Error("Invalid House catalog");
  for (const name of starter) if (!names.has(name)) throw Error("Missing starter model " + name);
  const remote: Record<string, string> = {};
  let localBytes = 0, remoteBytes = 0;
  for (const name of names) {
    if (!/^[\w.-]+\.glb$/i.test(name)) throw Error("Invalid House filename " + name);
    const bytes = readFileSync(modelFile(name));
    if (starter.has(name)) localBytes += bytes.length;
    else {
      remote[name] = digest(bytes);
      remoteBytes += bytes.length;
    }
  }
  return { remote, remoteBytes, localBytes };
}

// Only a completed read-back of this exact set enables a split production build.
export function verifiedCatalog(): Record<string, string> | undefined {
  if (process.env.KOLMO_HOUSE_LOCAL === "1" || !existsSync(receipt)) return;
  const saved = JSON.parse(readFileSync(receipt, "utf8"));
  const { remote } = housePlan();
  if (saved.origin !== houseOrigin || JSON.stringify(saved.remote) !== JSON.stringify(remote)) {
    throw Error("House catalog changed. Verify R2 again or use KOLMO_HOUSE_LOCAL=1 for a full static build.");
  }
  return remote;
}

export function copyStarterAssets(outDir: string) {
  cpSync(publicRoot, outDir, {
    recursive: true,
    filter: source => dirname(source) !== join(publicRoot, "house") || starter.has(basename(source)),
  });
}
