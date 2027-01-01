import { KOLMO_ARCHETYPES, getArchetype } from "../../src/archetypes.ts";
import { WORKSTATIONS, buildWorkshop, newWorkshop, type WorkshopId } from "../../src/workstation.ts";
import { assetName, DOMAIN_NAMES, type AssetDomain } from "../../src/assetDomains.ts";
import { generatedPreview } from "./assetPreviews.ts";
import type { Thumbnail } from "./ThumbnailCache.ts";

export const domainName = (id: AssetDomain) => id === "character" ? "Character" :
    id === "unknown" ? "Uncategorized" : DOMAIN_NAMES[id];
function describe(id: string, key: string, domain: AssetDomain, family: string, revision: string, thumbnail?: Thumbnail) {
    const name = assetName(key, family);
    const search = [key, name, domain, domainName(domain), family, id.startsWith("recipe:") ? "" : revision].join(" ").toLowerCase();
    return { id, name, key, domain, family, revision, thumbnail, search };
}

// Lead with each station's starting model. The stable sort preserves the
// editor's order when filtering down to a single domain.
export const recipes = Object.entries(WORKSTATIONS).flatMap(([id, schema]) => schema!.archetypes.map((key, index) => {
    const domain = id as WorkshopId;
    const doc = newWorkshop(schema, key);
    const revision = JSON.stringify(doc);
    const thumbnail = generatedPreview("recipe/" + revision, () => buildWorkshop(doc).bundle);
    return { ...describe("recipe:" + key, key, domain, getArchetype(key).group, revision, thumbnail),
        domain, schema, index, source: "Workshop", action: "Edit in Workshop" } as const;
})).sort((a, b) => a.index - b.index);
if (new Set(recipes.map(r => r.key)).size !== KOLMO_ARCHETYPES.length || recipes.length !== KOLMO_ARCHETYPES.length)
    throw Error("Every archetype must belong to exactly one Workshop domain");
