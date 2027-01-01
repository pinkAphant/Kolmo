import type { CatalogFile } from "./vault/catalog.ts";
import type { GateAssetKind } from "./gate.ts";

/** Where an asset belongs, whichever editor owns it. */
export const DOMAIN_NAMES = {
    garage: "Automotive", aviation: "Aerial", marine: "Marina", architecture: "Architecture",
    equipment: "Equipment", props: "Props", screens: "Screens", people: "People",
} as const;
export type AssetDomain = keyof typeof DOMAIN_NAMES | "character" | "unknown";
const aliases: Record<string, AssetDomain> = {
    garage: "garage", automotive: "garage", vehicles: "garage", vehicle: "garage", cars: "garage", chassis: "garage",
    character: "character", characters: "character", clothing: "character", wardrobe: "character", avatars: "character",
    aviation: "aviation", aircraft: "aviation", aerial: "aviation", space: "aviation",
    marine: "marine", marina: "marine", watercraft: "marine", boats: "marine",
    architecture: "architecture", buildings: "architecture", building: "architecture",
    props: "props", furniture: "props", screens: "screens", people: "people", equipment: "equipment",
    firearms: "equipment", blades: "equipment", weapons: "equipment",
};

const families = new Map<string, AssetDomain>();
function assign(domain: AssetDomain, names: string) {
    for (const name of names.split(/\s+/)) families.set(name, domain);
}
assign("garage", "veh offroad part wheel engine moto kart trailer cockpit");
assign("marine", "marine marine_docks");
assign("architecture", `roads sand3d station_rooms station_structure station_doors station_conduits
    wall floor stair post fence porch awning barrier dormer door egress residential_skins rci_residential
    rci_industrial rci_scene rci_commercial c12 c12_bridge c12_bridge_creek c12_bridge_river c12_skatepark
    c12_struct c12_hotel_shell c12_bleachers c12_tower_structure c12_igloo c12_treefort c12_beach_stairs
    c12_roof_urban c12_tower_interior rambler ss c12_toll c12_hill_roads cobble c12_escalator c12_drawbridge c12_elevator c12_court`);
assign("screens", "crt flatscreen oscilloscope");
assign("equipment", "weapon armor station_equipment welding smithy geiger hazmat c12_launchers airlock generator wind");
// Reviewed decorative collections include misleading nouns such as
// “gravy boat” and “monitor speaker”. Leave new, ambiguous families unclassified.
assign("props", `alarm alchemy apothecary arcade arcane armchair armoire ashtray audio backbar bakers bank bar barcode
    barstool bath bathmat bathroom bathtub battery beanbag beard bed bench blanket blind bluetooth bobblehead
    bodega bong bookshelf bottle box breath brick bubbler butane c12_forest c12_gadgets c12_obstacles cable
    caddy camp candy card carriage cart charger chest cig cigar clinic club coat codelock coffee compact
    console container correction cough cozy cryo crypt crystal curling curtain decanter decor desk diffuser
    diner dining disco dishwasher dj drawer dreamcast_tower dresser druid duck dugout dungeon duvet earbuds
    easter embroidery end ev eyeshadow eyewear fae fae_prop fest fidget filter fire fireplace flat food fortune
    fridge fusion fx game glass glasses grinder guild gum hairdryer hall hallow hand headphone headphones hf
    hobby hol hole hookah house_props hutch ice incense ind industrial_street inst interior jellyfish junkyard
    kcab key kit kitchen lamp laser laundry lighter linen lip litter longdrive lottery lounge loveseat magic
    mailbox manicure massager match matchbox media medicine merchant metric_prop microwave mint mirror mod mon
    monster mouthguard mug mushroom nacho nail nano neon newtons nightstand office otg ottoman oven panel
    paperweight participation party pet pharma phone pill pillow pirate pit plant planter plush pocket pool
    popit powerbank precision prop qi quay range recliner recycler retro ring roadside robotics rolling rpg rug
    rune rx safety salon salt salvage sat scrap sd seam sectional security serum shaker shaving sheet
    shinobi_edo ship shoe shop shot shower sideboard sink sleeping slot slushy smash smoke snap soap sofa spell
    sports_props stash station station_cargo station_props statue sticky stove sunglasses sunset surge table
    tailor tape tavern thread thx tiki toilet toner toothbrush toothpick tortoiseshell totem towel tp training
    trash travel treasure trophy tv tweezers urban_props usb uv val valet vanity vape vending vice_pack video
    vinyl vip wallet wardrobe wasteland watch water weighted wf whoopee wild windup wine wizard xmas ziptie`);
const lookup = (value: unknown) => typeof value === "string" && Object.hasOwn(aliases, value.toLowerCase())
    ? aliases[value.toLowerCase()] : undefined;

export function assetName(key: string, family = "") {
    let name = key.split("/").pop()!.replace(/\.[a-z0-9]+$/i, "");
    if (family && name.startsWith(family + "_") && name.length > family.length + 1) name = name.slice(family.length + 1);
    return name.replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[-_]+/g, " ")
        .replace(/\b[a-z]/g, c => c.toUpperCase()).replace(/(\d)door\b/gi, "$1-Door")
        .replace(/\b(crt|suv|tv|pwc|lcd|led|vrm|vfd)\b/gi, code => code.toUpperCase());
}

/** Prefer the author's domain, then exact families. Token rules are scoped to mixed collections. */
export function assetDomain(entry: CatalogFile, kind?: GateAssetKind): AssetDomain {
    const { key, piece } = entry;
    const explicit = lookup(entry.domain) ?? lookup(piece?.domain) ?? lookup(entry.category)
        ?? (key.includes("/") ? lookup(key.split("/")[0]) : undefined);
    if (explicit) return explicit;
    if (kind === "character" || /\.vrm$/i.test(key)) return "character";
    const family = piece?.family.toLowerCase() ?? "";
    const name = key.split("/").pop()!.toLowerCase().replace(/\.[^.]*$/, "").replace(/[^a-z0-9]+/g, " ");
    if (family === "station_equipment" && /\bjetpack\b/.test(name)) return "aviation";
    if (family === "engine" && /\baircraft\b/.test(name)) return "aviation";
    if (family === "geiger" && /\bdrone\b/.test(name)) return "aviation";
    if (family === "c12_hotel_guest") return /\broom\b/.test(name) ? "architecture" : "props";
    if (family === "sf") {
        if (/\b(door|hangar|landing)\b/.test(name)) return "architecture";
        return /\bhull\b/.test(name) ? "aviation" : "props";
    }
    const exact = families.get(family);
    if (exact) return exact;
    if (family === "roadtrip") return /\b(interceptor|taxi|hauler|car|coupe|truck|lowrider|van|pumper|sedan)\b/.test(name) ? "garage" : "props";
    if (family === "garage") return /\b(car|bumper|truck|wheel|tire|engine|hood|axle|radiator)\b/.test(name) ? "garage" : "equipment";
    if (family === "tech") return /\bmonitor\b/.test(name) ? "screens" : "props";
    if (family === "c12_derby") return /^veh /.test(name) ? "garage" : "architecture";
    if (family === "utility") return /\b(tug|tractor|truck|bobcat|mower|zamboni|sweeper)\b/.test(name) ? "garage" : "equipment";
    if (kind === "vehicle") return "garage";
    if (kind === "building") return "architecture";
    if (kind === "handheld") return "equipment";
    if (/\b(arcade|rack|chair|bench|cabinet|carpet|cargo box|table|shelf|lamp|sofa|wardrobe|crate|furniture|stand)\b/.test(name)) return "props";
    if (/\b(shirt|jacket|vest|pants|jeans|skirt|shoes|boots|hat|hoodie|avatar|vrm)\b/.test(name)) return "character";
    if (/\b(human|person|people)\b/.test(name)) return "people";
    if (/\b(car|sedan|coupe|truck|van|suv|chassis|automobile)\b/.test(name)) return "garage";
    if (/\b(plane|aircraft|drone|helicopter|spacecraft)\b/.test(name)) return "aviation";
    if (/\b(boat|yacht|kayak|pwc|tug|sailboat)\b/.test(name)) return "marine";
    if (/\b(building|wall|house|bridge|roof|cabin|stairs)\b/.test(name)) return "architecture";
    if (/\b(tv|crt|monitor|display|screen)\b/.test(name)) return "screens";
    return kind === "prop" || kind === "junk" ? "props" : "unknown";
}
