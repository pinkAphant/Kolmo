import type { ProjectAsset } from "../../src/projectAssets.ts";
import { createActions, Not, trait } from "koota";
import type { KolmoAssetBundle } from "../../src/cad/bundle.ts";
import { AssetGpuCache, type AssetLease } from "./AssetGpuCache.ts";
import { disposeKhrBundle } from "@khr3/core/bundle";
import type { GateAssetKind, GateBakeResult } from "../../src/gate.ts";
import type { CatalogFile } from "../../src/vault/catalog.ts";

import type { Plan } from "../../src/net/workshop.ts";
import type { ArmoryItemId } from "../../src/firearms/weaponSpecs.ts";
import type { IslandPropId } from "../../src/cad/islandProps.ts";
import { compileIslandProp, ISLAND_PROP_SPECS } from "../../src/cad/islandProps.ts";

export interface LibraryItem {
    readonly id: string;
    readonly name: string;
    readonly kind: GateAssetKind;
    readonly bytes: number;
    readonly bundle: KolmoAssetBundle;
    readonly digest: string;
    readonly version?: number;
    readonly issues: readonly string[];
    readonly valid: boolean;
}

export interface Placement {
    instanceId: string;
    assetId: string;
    label: string;
    digest: string;
    version?: number;
    bundle: KolmoAssetBundle;
    position: [number, number, number];
    yawRad?: number;
    fixed: boolean;
}

export type HotbarEntry =
    | { readonly kind: "prop"; readonly propId: IslandPropId; readonly label: string }
    | { readonly kind: "c12"; readonly plan: Plan; readonly label: string }
    | { readonly kind: "armory"; readonly armory: ArmoryItemId; readonly label: string }
    | { readonly kind: "library"; readonly assetId: string; readonly label: string };

export const DEFAULT_HOTBAR_SLOTS: readonly (HotbarEntry | null)[] = [
    { kind: "prop", propId: "round-tree", label: "Round tree" },
    { kind: "prop", propId: "stout-palm", label: "Stout palm" },
    { kind: "prop", propId: "flower-bed", label: "Flower bed" },
    { kind: "prop", propId: "wood-lantern", label: "Wood lantern" },
    { kind: "prop", propId: "park-bench", label: "Park bench" },
    { kind: "prop", propId: "timber-fence", label: "Timber fence" },
    { kind: "c12", plan: "FoundationSquare", label: "C12 Foundation" },
    { kind: "c12", plan: "Wall", label: "C12 Wall" },
    { kind: "armory", armory: "pistol", label: "Pistol" },
];

export const HotbarState = trait({
    /** 0 = Hand (`Walk · pick up`), 1..9 = pinned bar slots. */
    activeSlot: 0,
    /** C12-aligned 30-degree (`pi / 6`) step counter (`0..11`), plus optional 15-degree half-step on free props. */
    yawHalfSteps: 0,
    slots: () => [...DEFAULT_HOTBAR_SLOTS] as (HotbarEntry | null)[],
    hoverLabel: "",
});

// Records are immutable. Replace entities on revision changes so membership
// subscriptions update without copying the bundle or its GPU resources.
export const ProjectFile = trait({ file: () => null! as ProjectAsset });
export const AdmittedAsset = trait({ item: () => null! as LibraryItem });
export const VaultFile = trait({ entry: () => null! as CatalogFile });
export const PlacedProp = trait({ placement: () => null! as Placement });

export const Unreviewed = Not(AdmittedAsset);

const OwnsTemplate = trait({ lease: () => null! as AssetLease });

type Admission =
    | { project: ProjectAsset; fetch: () => Promise<Uint8Array> }
    | { vault: CatalogFile; gate: () => Promise<GateBakeResult> }
    | { starter: true; gate: () => Promise<GateBakeResult> }
    | { localName: string; gate: () => Promise<GateBakeResult> };

export const libraryActions = createActions((world) => {
    const cache = new AssetGpuCache();
    const pendingLoads = new Map<string, symbol>();
    const proceduralBundles = new Map<IslandPropId, KolmoAssetBundle>();
    let serial = 0;
    world.onRemove(OwnsTemplate, (entity) => entity.get(OwnsTemplate)!.lease.release());

    function ensureHotbar() {
        if (!world.has(HotbarState)) world.add(HotbarState());
        return world.get(HotbarState)!;
    }

    function getProceduralBundle(propId: IslandPropId): KolmoAssetBundle {
        let hit = proceduralBundles.get(propId);
        if (!hit) {
            hit = compileIslandProp(propId);
            proceduralBundles.set(propId, hit);
        }
        return hit;
    }

    function current(item: LibraryItem) {
        return world.query(AdmittedAsset).find((entity) => entity.get(AdmittedAsset)!.item === item);
    }

    function evict(id: string) {
        pendingLoads.delete(id);
        const entity = world.query(AdmittedAsset).find((e) => e.get(AdmittedAsset)!.item.id === id);
        if (!entity) return;
        if (entity.has(VaultFile)) entity.remove(AdmittedAsset, OwnsTemplate);
        else entity.destroy();
    }

    // Reserve before the network request. Only the latest attempt for this revision
    // can publish, including when an older response finishes after reset or removal.
    async function register(source: Admission): Promise<LibraryItem> {
        const file = "project" in source ? source.project : undefined;
        const vault = "vault" in source ? source.vault : undefined;
        const localName = "localName" in source ? source.localName : undefined;
        const name = file?.path ?? vault?.key ?? localName ?? "tris";
        const id = file ? "project:" + file.id : vault ? "r2:" + name : localName ? "local:" + localName : "local:tris";
        const listing = file
            ? world.query(ProjectFile).find((e) => e.get(ProjectFile)!.file === file)
            : vault
              ? world.query(VaultFile).find((e) => e.get(VaultFile)!.entry === vault)
              : undefined;
        const admission = file?.admission;
        const expected = admission?.digest;
        if ((file || vault) && listing === undefined) throw Error("Asset revision changed");
        const ticket = Symbol();
        pendingLoads.set(id, ticket);
        let prepared: KolmoAssetBundle | undefined;
        let lease: AssetLease | undefined;
        try {
            let kind: GateAssetKind;
            if ("gate" in source) {
                const baked = await source.gate();
                prepared = baked.bundle;
                kind = baked.kind;
                lease = await cache.acquire(baked.glb, undefined, prepared);
            } else {
                if (!admission || !expected || !/^[a-f0-9]{64}$/.test(expected)) throw Error("Unfinished revision");
                kind = admission.kind;
                lease = await cache.acquire(await source.fetch(), expected);
            }
            if (prepared === lease.bundle) prepared = undefined;
            if (
                !world.isInitialized ||
                libraryActions(world).register !== register ||
                ticket !== pendingLoads.get(id) ||
                (listing !== undefined && !world.has(listing))
            )
                throw Error("Asset revision changed");
            const item: LibraryItem = Object.freeze({
                id,
                name,
                kind,
                bytes: lease.byteLength,
                bundle: lease.bundle,
                issues: [],
                valid: true,
                digest: lease.digest,
                version: file?.version,
            });
            // Acquire first, then retire the previous revision, even for identical bytes.
            evict(id);
            const traits = [AdmittedAsset({ item }), OwnsTemplate({ lease })] as const;
            if (vault && listing !== undefined) listing.add(...traits);
            else world.spawn(...traits);
            lease = undefined;
            return item;
        } finally {
            if (ticket === pendingLoads.get(id)) pendingLoads.delete(id);
            lease?.release();
            if (prepared) disposeKhrBundle(prepared, { disposeTemplate: true });
        }
    }

    return {
        register,
        evict,
        pin(item: LibraryItem) {
            return current(item)?.get(OwnsTemplate)?.lease.retain();
        },
        isCurrent(item: LibraryItem) {
            return current(item) !== undefined;
        },
        closeProjectFiles() {
            for (const entity of [...world.query(ProjectFile)]) entity.destroy();
        },
        syncProjectFiles(files: ReadonlyMap<string, ProjectAsset>) {
            const pending = new Map(files);
            for (const entity of [...world.query(ProjectFile)]) {
                const { file } = entity.get(ProjectFile)!;
                const next = pending.get(file.id);
                if (
                    next &&
                    next.version === file.version &&
                    next.issue === file.issue &&
                    next.admission?.digest === file.admission?.digest
                ) {
                    pending.delete(file.id);
                } else entity.destroy();
            }
            for (const file of pending.values()) world.spawn(ProjectFile({ file }));
            for (const entity of [...world.query(AdmittedAsset)]) {
                const { item } = entity.get(AdmittedAsset)!;
                if (!item.id.startsWith("project:")) continue;
                const file = files.get(item.id.slice("project:".length));
                if (file?.admission?.digest !== item.digest || file.version !== item.version) evict(item.id);
            }
        },
        syncVault(entries: readonly CatalogFile[]) {
            const pending = new Map(entries.filter((e) => /\.(glb|vrm)$/i.test(e.key)).map((e) => [e.key, e]));
            for (const entity of [...world.query(VaultFile)]) {
                const { entry } = entity.get(VaultFile)!;
                const next = pending.get(entry.key);
                if (next && next.etag === entry.etag && next.size === entry.size && next.uploaded === entry.uploaded) {
                    pending.delete(entry.key);
                    if (next.domain === entry.domain && next.category === entry.category &&
                        (next.piece === entry.piece || JSON.stringify(next.piece) === JSON.stringify(entry.piece))) continue;
                    // A repaired metadata listing can reclassify the same immutable model.
                    const replacement = world.spawn(VaultFile({ entry: next }));
                    const admitted = entity.get(AdmittedAsset);
                    if (admitted) replacement.add(AdmittedAsset({ item: admitted.item }),
                        OwnsTemplate({ lease: entity.get(OwnsTemplate)!.lease.retain() }));
                }
                entity.destroy();
            }
            for (const entry of pending.values()) world.spawn(VaultFile({ entry }));
        },
        place(item: LibraryItem, locate: (index: number) => Placement["position"], yawRad = 0, fixed = false) {
            if (!item.bundle || item.kind === "character" || item.kind === "vehicle") return false;
            const owner = current(item)?.get(OwnsTemplate)?.lease;
            if (!owner) return false;
            const position = locate(world.query(PlacedProp).length);
            world.spawn(
                PlacedProp({
                    placement: {
                        instanceId: `${item.id}-${++serial}`,
                        assetId: item.id,
                        label: item.name.split("/").pop()?.replace(/\.(glb|vrm)$/i, "") ?? item.name,
                        digest: item.digest,
                        version: item.version,
                        bundle: owner.bundle,
                        position: [...position],
                        yawRad,
                        fixed,
                    },
                }),
                OwnsTemplate({ lease: owner.retain() }),
            );
            return true;
        },
        placeProceduralProp(propId: IslandPropId, position: [number, number, number], yawRad = 0) {
            const bundle = getProceduralBundle(propId);
            const spec = ISLAND_PROP_SPECS[propId];
            world.spawn(
                PlacedProp({
                    placement: {
                        instanceId: `props/${propId}-${++serial}`,
                        assetId: `props/${propId}`,
                        label: spec.label,
                        digest: `procedural:${propId}`,
                        bundle,
                        position: [...position],
                        yawRad,
                        fixed: true,
                    },
                }),
            );
            return true;
        },
        pickupPlacement(instanceId: string): Placement | null {
            for (const entity of world.query(PlacedProp)) {
                const { placement } = entity.get(PlacedProp)!;
                if (placement.instanceId === instanceId) {
                    entity.destroy();
                    return placement;
                }
            }
            return null;
        },
        selectHotbarSlot(slotIndex: number) {
            const state = ensureHotbar();
            const clamped = Math.max(0, Math.min(9, Math.trunc(slotIndex)));
            world.set(HotbarState, { ...state, activeSlot: clamped });
        },
        rotateHotbar(fineHalfStep = false) {
            const state = ensureHotbar();
            const active = state.activeSlot > 0 ? state.slots[state.activeSlot - 1] : null;
            // C12 pieces strictly step in 30-degree (pi / 6 = 2 half-steps) increments in Z[1/2, sqrt(3)].
            const step = active?.kind === "c12" || !fineHalfStep ? 2 : 1;
            const aligned = step === 2 ? Math.round(state.yawHalfSteps / 2) * 2 : state.yawHalfSteps;
            world.set(HotbarState, { ...state, yawHalfSteps: (aligned + step) % 24 });
        },
        assignHotbarSlot(slot1To9: number, entry: HotbarEntry | null, activate = true) {
            const state = ensureHotbar();
            const idx = Math.max(0, Math.min(8, Math.trunc(slot1To9) - 1));
            const nextSlots = [...state.slots];
            if (entry) {
                const dup = nextSlots.findIndex(
                    (s, i) =>
                        i !== idx &&
                        s &&
                        s.kind === entry.kind &&
                        ((s.kind === "prop" && entry.kind === "prop" && s.propId === entry.propId) ||
                            (s.kind === "c12" && entry.kind === "c12" && s.plan === entry.plan) ||
                            (s.kind === "armory" && entry.kind === "armory" && s.armory === entry.armory) ||
                            (s.kind === "library" && entry.kind === "library" && s.assetId === entry.assetId)),
                );
                if (dup >= 0) nextSlots[dup] = null;
            }
            nextSlots[idx] = entry;
            world.set(HotbarState, {
                ...state,
                slots: nextSlots,
                activeSlot: activate && entry ? idx + 1 : state.activeSlot,
            });
        },
        proceduralBundle: getProceduralBundle,
        clearPlacements() {
            // The built-in avatar loads independently of the current play session.
            for (const id of pendingLoads.keys()) if (id !== "local:tris") pendingLoads.delete(id);
            for (const entity of [...world.query(PlacedProp)]) entity.destroy();
        },
    };
});
