import type { Entity } from "koota";
import { KOLMO_ARCHETYPES, getArchetype } from "../../src/archetypes.ts";
import { WORKSTATIONS, buildWorkshop, newWorkshop, type WorkshopId } from "../../src/workstation.ts";
import { assetDomain, assetName, type AssetDomain } from "../../src/assetDomains.ts";
import { vaultRevision, type CatalogFile } from "../../src/vault/catalog.ts";
import type { AssetVaultClient } from "../../src/vault/client.ts";
import type { ProjectAsset } from "../../src/projectAssets.ts";
import { AdmittedAsset, VaultFile, type LibraryItem } from "./libraryState.ts";
import { admittedPreview, generatedPreview, vaultPreview, type Pin } from "./assetPreviews.ts";
import type { Thumbnail } from "./ThumbnailCache.ts";
import { projectPreview } from "./ProjectAssets.tsx";
import type { OpenProject } from "./workshopCloud.ts";

export type Source = "Workshop" | "Vault" | "Project" | "Session";
type Details = {
    id: string; name: string; key: string; domain: AssetDomain; family: string;
    revision: string; thumbnail?: Thumbnail; search: string; vaultFile?: CatalogFile;
};
export type Entry = Details & (
    | { source: "Workshop"; domain: WorkshopId; schema: typeof WORKSTATIONS[string]; action: "Edit in Workshop" }
    | { source: "Vault"; file: CatalogFile; action: "Review in Gate" }
    | { source: "Project"; file: ProjectAsset; action: "Open project assets" }
    | { source: "Session" | "Vault" | "Project"; item: LibraryItem; action: "Drive" | "Play character" | "Spawn in world" }
);

export const domainName = (id: AssetDomain) => id === "character" ? "Character" :
    id === "unknown" ? "Uncategorized" : WORKSTATIONS[id].domain;
function describe(id: string, key: string, domain: AssetDomain, family: string, revision: string, thumbnail?: Thumbnail): Details {
    const name = assetName(key, family);
    const search = [key, name, domain, domainName(domain), family, id.startsWith("recipe:") ? "" : revision].join(" ").toLowerCase();
    return { id, name, key, domain, family, revision, thumbnail, search };
}

// Lead with each station's starting model. The stable sort preserves the
// editor's order when filtering down to a single domain.
export const recipes = Object.entries(WORKSTATIONS).flatMap(([id, schema]) => schema.archetypes.map((key, index) => {
    const domain = id as WorkshopId;
    const doc = newWorkshop(schema, key);
    const revision = JSON.stringify(doc);
    const thumbnail = generatedPreview("recipe/" + revision, () => buildWorkshop(doc).bundle);
    return { ...describe("recipe:" + key, key, domain, getArchetype(key).group, revision, thumbnail),
        domain, schema, index, source: "Workshop", action: "Edit in Workshop" } as const;
})).sort((a, b) => a.index - b.index);
if (new Set(recipes.map(r => r.key)).size !== KOLMO_ARCHETYPES.length || recipes.length !== KOLMO_ARCHETYPES.length)
    throw Error("Every archetype must belong to exactly one Workshop domain");

export function catalog(vault: AssetVaultClient, files: readonly Entity[], admitted: readonly Entity[], pin: Pin,
    project?: { project: OpenProject; files: Map<string, ProjectAsset> }): Entry[] {
    const items = new Map<string, Entry>();
    for (const recipe of recipes) items.set(recipe.id, recipe);
    if (project) for (const file of project.files.values()) {
        const id = "project:" + file.id;
        const model = /\.(glb|vrm)$/i.test(file.path);
        const domain = assetDomain({ key: file.path }, file.admission?.kind);
        const family = file.path.split("/").slice(-2, -1)[0] || file.path.split(".").pop()!;
        const revision = "v" + file.version;
        items.set(id, { ...describe(id, file.path, domain, family, revision, model ? projectPreview(project.project, file) : undefined),
            source: "Project", file, action: "Open project assets" });
    }
    for (const entity of files) {
        const file = entity.get(VaultFile)!.entry;
        const id = "r2:" + file.key;
        items.set(id, { ...describe(id, file.key, assetDomain(file), file.piece?.family || "Other",
            vaultRevision(file), vaultPreview(vault, file)), source: "Vault", file, vaultFile: file, action: "Review in Gate" });
    }
    for (const entity of admitted) {
        const { item } = entity.get(AdmittedAsset)!;
        const previous = items.get(item.id);
        if (!previous && item.id.startsWith("project:")) continue;
        const domain = previous?.domain ?? assetDomain({ key: item.name }, item.kind);
        const source = previous?.source === "Project" || previous?.source === "Vault" ? previous.source : "Session";
        items.set(item.id, { ...describe(item.id, item.name, domain, previous?.family ?? item.kind,
            item.digest, admittedPreview(item, pin)), source, item, vaultFile: previous?.vaultFile,
            action: item.kind === "vehicle" ? "Drive" : item.kind === "character" ? "Play character" : "Spawn in world" });
    }
    return [...items.values()];
}
