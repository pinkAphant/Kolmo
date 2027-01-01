/**
 * `@pinkaphant/kolmo/screens` — Kolmo's eleven display archetypes, compiled from their khr3 CAD schemas.
 *
 * Coordinate & Orientation Law:
 * - Asset root is always `+Y` up, `+Z` forward, `[1, 1, 1]` SI scale.
 * - `Socket_Screen` always defines local `+Z` outward from the glass toward the viewer, `+Y` text-up, `+X` text-right.
 * - The `appliance-vfd` door (`door_fl`) is revolute and the `cash-register` drawer prismatic.
 */
import { ensureHeadlessFileReader } from "@khr3/core/headless";
import { compileKolmoCad } from "../cad/compile.ts";
import { readKolmoBundle } from "../cad/vehicleGlb.ts";
import type { KolmoAssetBundle } from "../cad/bundle.ts";
import { screenProfiles } from "./profiles.ts";
import { SCREEN_DOCUMENTS } from "./screenDocument.ts";
import { SCREEN_ARCHETYPE_IDS, screenMassKg, type ScreenArchetypeId } from "./screenIds.ts";

export { SCREEN_ARCHETYPE_IDS, screenMassKg, type ScreenArchetypeId };
export {
    attachScreenSocketNode,
    readScreenSocketSizeM,
    readScreenSocketTech,
    type ScreenDisplayTech,
    type ScreenSocketMetadata,
} from "./meta.ts";

export interface CompileScreenOptions {
    /** Each dimension as a factor of the archetype's stock width, height and depth. */
    readonly dimensions?: { widthScale?: number; heightScale?: number; depthScale?: number };
}

function compiled(archetype: ScreenArchetypeId, options?: CompileScreenOptions) {
    if (!(SCREEN_ARCHETYPE_IDS as readonly string[]).includes(archetype)) {
        throw new RangeError(`Unknown screen archetype: "${String(archetype)}" (expected one of: ${SCREEN_ARCHETYPE_IDS.join(", ")})`);
    }
    const [w, h, d] = screenProfiles[archetype];
    const { widthScale = 1, heightScale = 1, depthScale = 1 } = options?.dimensions ?? {};
    return compileKolmoCad(SCREEN_DOCUMENTS[archetype], { widthM: w * widthScale, heightM: h * heightScale, depthM: d * depthScale });
}

/** Compiles one screen archetype's schema into a live `KolmoAssetBundle`. */
export function compileScreenBundle(archetype: ScreenArchetypeId = "crt-tv", options?: CompileScreenOptions): KolmoAssetBundle {
    return readKolmoBundle(compiled(archetype, options).toBundle());
}

/** Exports one screen archetype as a KHR physics `.glb` that carries its schema. */
export async function exportScreenKhrGlb(archetype: ScreenArchetypeId = "crt-tv", options?: CompileScreenOptions): Promise<ArrayBuffer> {
    ensureHeadlessFileReader();
    return compiled(archetype, options).toGlb(true);
}
