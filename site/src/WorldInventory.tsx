import React, { useMemo, useState } from "react";
import { useActions, useQuery, useTrait } from "koota/react";
import { Backpack, Crosshair, Fence, Flower2, Hand, Lamp, Armchair, Package, Trees, X, Building2 } from "lucide-react";
import { kolmoWorld } from "../../src/ecs/index.ts";
import {
    ISLAND_PROP_IDS,
    ISLAND_PROP_SPECS,
    compileIslandProp,
    type IslandPropCategory,
    type IslandPropId,
} from "../../src/cad/islandProps.ts";
import { WEAPON_CATALOG, type ArmoryItemId } from "../../src/firearms/weaponSpecs.ts";
import { getWorkshopArchetype } from "../../src/archetypes.ts";
import type { Plan } from "../../src/net/workshop.ts";
import {
    AdmittedAsset,
    HotbarState,
    VaultFile,
    Unreviewed,
    libraryActions,
    type HotbarEntry,
} from "./libraryState.ts";
import { AssetThumb } from "./AssetThumb.tsx";
import { assetName } from "../../src/assetDomains.ts";
import { placementPreview } from "./placementPreview.ts";
import { admittedPreview, generatedPreview, vaultPreview } from "./assetPreviews.ts";
import type { Thumbnail } from "./ThumbnailCache.ts";
import type { AssetVaultClient } from "../../src/vault/client.ts";
import type { VaultAssetEntry } from "../../src/vault/client.ts";
import "./worldInventory.css";

type CategoryId = IslandPropCategory | "buildings" | "equipment" | "library";

const CATEGORIES: readonly { id: CategoryId; label: string; Icon: React.ComponentType<{ size?: number }> }[] = [
    { id: "trees", label: "Trees", Icon: Trees },
    { id: "plants", label: "Plants & Flowers", Icon: Flower2 },
    { id: "lights", label: "Lights", Icon: Lamp },
    { id: "garden", label: "Garden & Stones", Icon: Flower2 },
    { id: "furniture", label: "Furniture", Icon: Armchair },
    { id: "fences", label: "Fences & Bridges", Icon: Fence },
    { id: "buildings", label: "Architecture (C12)", Icon: Building2 },
    { id: "equipment", label: "Equipment", Icon: Crosshair },
    { id: "library", label: "Vault & Project", Icon: Package },
];

const C12_ITEMS: readonly { plan: Plan; label: string; sizeText: string }[] = [
    { plan: "FoundationSquare", label: "C12 Foundation", sizeText: "3000 × 3000 mm · C12" },
    { plan: "Wall", label: "C12 Wall", sizeText: "3000 × 3000 mm · C12" },
    { plan: "Doorway", label: "C12 Doorway", sizeText: "3000 × 3000 mm · C12" },
    { plan: "Floor", label: "C12 Roof Slab", sizeText: "3000 × 3000 mm · C12" },
    { plan: "Crate", label: "Storage Crate", sizeText: "1100 × 740 × 720 mm" },
];

const ARMORY_ITEMS: readonly { armory: ArmoryItemId; label: string }[] = [
    { armory: "pistol", label: "Pistol" },
    { armory: "revolver", label: "Revolver" },
    { armory: "smg", label: "Submachine Gun" },
    { armory: "shotgun", label: "Pump Shotgun" },
    { armory: "bolt-rifle", label: "Bolt Rifle" },
    { armory: "rotary-gl", label: "Rotary Launcher" },
    { armory: "rpg", label: "Rocket Launcher" },
    ...WEAPON_CATALOG.map(({id,name})=>({armory:id as ArmoryItemId,label:name})),
];

export interface CatalogCardItem {
    readonly key: string;
    readonly category: CategoryId;
    readonly label: string;
    readonly subtitle: string;
    readonly footprintText: string;
    readonly hotbarEntry: HotbarEntry | null;
    readonly vaultEntry?: VaultAssetEntry;
    readonly workshopKey?: string;
    readonly thumbnail: Thumbnail;
}

export function thumbDescriptorForHotbarEntry(
    entry: HotbarEntry,
    admitted?: (id: string) => Thumbnail | undefined,
): Thumbnail | undefined {
    switch (entry.kind) {
        case "prop": return generatedPreview("prop:" + entry.propId, () => compileIslandProp(entry.propId));
        case "armory": return generatedPreview("armory:" + entry.armory, () => getWorkshopArchetype("firearms/"+entry.armory).build());
        case "c12": return { key: "c12:" + entry.plan, build: () => placementPreview(entry.plan) };
        case "library": return admitted?.(entry.assetId);
    }
}

function useAdmittedPreviews() {
    const admitted = useQuery(AdmittedAsset);
    const { pin } = useActions(libraryActions);
    return useMemo(() => {
        const map = new Map<string, Thumbnail>();
        for (const entity of admitted) {
            const { item } = entity.get(AdmittedAsset)!;
            map.set(item.id, admittedPreview(item, pin));
        }
        return (id: string) => map.get(id);
    }, [admitted, pin]);
}

function sameHotbarEntry(a: HotbarEntry | null | undefined, b: HotbarEntry | null | undefined): boolean {
    if (!a || !b || a.kind !== b.kind) return false;
    if (a.kind === "prop" && b.kind === "prop") return a.propId === b.propId;
    if (a.kind === "c12" && b.kind === "c12") return a.plan === b.plan;
    if (a.kind === "armory" && b.kind === "armory") return a.armory === b.armory;
    if (a.kind === "library" && b.kind === "library") return a.assetId === b.assetId;
    return false;
}

export function WorldHotbar({
    inventoryOpen,
    onToggleInventory,
    driving = false,
}: {
    inventoryOpen: boolean;
    onToggleInventory: () => void;
    driving?: boolean;
}): React.JSX.Element | null {
    const hotbar = useTrait(kolmoWorld, HotbarState);
    const { selectHotbarSlot, assignHotbarSlot } = useActions(libraryActions);

    const getAdmitted = useAdmittedPreviews();

    const activeSlot = hotbar?.activeSlot ?? 0;
    const slots = hotbar?.slots ?? [];
    const hoverLabel = hotbar?.hoverLabel ?? "";
    const activeEntry = activeSlot > 0 ? slots[activeSlot - 1] ?? null : null;

    if (driving) return null;

    const canRotate = activeEntry?.kind === "prop" || activeEntry?.kind === "c12" || activeEntry?.kind === "library";

    return (
        <>
            {activeEntry && <aside className="kolmo-hud-hints" aria-hidden>
                <div className="kolmo-hud-hint-pill">
                    <span className="kolmo-hud-kbd">LMB</span>
                    <span>
                        {activeSlot === 0
                            ? "Walk · pick up"
                            : activeEntry?.kind === "armory"
                              ? `Fire ${activeEntry.label}`
                              : `Place ${activeEntry?.label ?? "item"}`}
                    </span>
                </div>
                <div className="kolmo-hud-hint-pill">
                    <span className="kolmo-hud-kbd">RMB</span>
                    <span>Pick up</span>
                </div>
                <div className={canRotate ? "kolmo-hud-hint-pill" : "kolmo-hud-hint-pill is-dim"}>
                    <span className="kolmo-hud-kbd">R</span>
                    <span>Rotate 30°</span>
                </div>
                <div className="kolmo-hud-hint-pill">
                    <span className="kolmo-hud-kbd">Tab</span>
                    <span>Inventory</span>
                </div>
            </aside>}

            <div className="kolmo-pickup-pill-wrap" aria-live="polite">
                {hoverLabel ? <div className="kolmo-pickup-pill">{hoverLabel}</div> : null}
            </div>

            <div className="kolmo-hotbar-dock" role="toolbar" aria-label="World hotbar">
                <div className="kolmo-hotbar-tray">
                    <button
                        type="button"
                        className={
                            activeSlot === 0
                                ? "kolmo-hotbar-slot is-hand is-active"
                                : "kolmo-hotbar-slot is-hand"
                        }
                        title="Hand (0 / ~)"
                        aria-label="Hand tool"
                        aria-pressed={activeSlot === 0}
                        onClick={() => selectHotbarSlot(0)}
                    >
                        <Hand size={24} strokeWidth={2.1} />
                    </button>
                    {Array.from({ length: 9 }, (_, i) => {
                        const slotNum = i + 1;
                        const entry = slots[i] ?? null;
                        const desc = entry ? thumbDescriptorForHotbarEntry(entry, getAdmitted) : null;
                        return (
                            <button
                                key={slotNum}
                                type="button"
                                className={
                                    activeSlot === slotNum ? "kolmo-hotbar-slot is-active" : "kolmo-hotbar-slot"
                                }
                                title={entry ? `${slotNum}: ${entry.label}` : `Empty slot ${slotNum}`}
                                aria-label={entry ? `Slot ${slotNum}: ${entry.label}` : `Slot ${slotNum} empty`}
                                aria-pressed={activeSlot === slotNum}
                                onClick={() => selectHotbarSlot(slotNum)}
                                onDragOver={(e) => e.preventDefault()}
                                onDrop={(e) => {
                                    e.preventDefault();
                                    const raw = e.dataTransfer.getData("application/x-kolmo-hotbar");
                                    if (!raw) return;
                                    try {
                                        const parsed = JSON.parse(raw) as HotbarEntry;
                                        assignHotbarSlot(slotNum, parsed, true);
                                    } catch {
                                        /* ignore invalid payload */
                                    }
                                }}
                            >
                                {desc ? <AssetThumb source={desc} alt={entry!.label} /> : null}
                                <span className="kolmo-hotbar-num">{slotNum}</span>
                            </button>
                        );
                    })}
                </div>
                <button
                    type="button"
                    className={inventoryOpen ? "kolmo-hotbar-bag is-open" : "kolmo-hotbar-bag"}
                    aria-label="Toggle inventory (Tab)"
                    aria-expanded={inventoryOpen}
                    onClick={onToggleInventory}
                >
                    <Backpack size={26} strokeWidth={2} />
                    <span className="kolmo-hotbar-bag-tag">Tab</span>
                </button>
            </div>
        </>
    );
}

export function WorldInventory({
    onClose,
    onEditInWorkshop,
    vault,
    onSelectVaultEntry,
}: {
    onClose: () => void;
    onEditInWorkshop?: (archetypeKey: string) => void;
    vault: AssetVaultClient;
    onSelectVaultEntry?: (entry: VaultAssetEntry) => void;
}): React.JSX.Element {
    const [category, setCategory] = useState<CategoryId>("trees");
    const hotbar = useTrait(kolmoWorld, HotbarState);
    const admitted = useQuery(AdmittedAsset);
    const vaultFiles = useQuery(VaultFile, Unreviewed);
    const { assignHotbarSlot, selectHotbarSlot } = useActions(libraryActions);

    const slots = hotbar?.slots ?? [];
    const activeSlot = hotbar?.activeSlot ?? 0;

    const getAdmitted = useAdmittedPreviews();

    const catalogItems = useMemo<CatalogCardItem[]>(() => {
        const list: CatalogCardItem[] = [];
        for (const id of ISLAND_PROP_IDS) {
            const spec = ISLAND_PROP_SPECS[id];
            const dims = spec.dimsMm.map((d) => `${d.stockMm}`).join(" × ") + " mm";
            const entry: HotbarEntry = { kind: "prop", propId: id as IslandPropId, label: spec.label };
            const desc = thumbDescriptorForHotbarEntry(entry);
            list.push({
                key: `prop:${id}`,
                category: spec.category,
                label: spec.label,
                subtitle: dims,
                footprintText: `${dims} · @khr3/cad`,
                hotbarEntry: entry,
                workshopKey: `props/${id}`,
                thumbnail: desc!,
            });
        }
        for (const c of C12_ITEMS) {
            const entry: HotbarEntry = { kind: "c12", plan: c.plan, label: c.label };
            const desc = thumbDescriptorForHotbarEntry(entry);
            list.push({
                key: `c12:${c.plan}`,
                category: "buildings",
                label: c.label,
                subtitle: "30° C12 snap",
                footprintText: c.sizeText,
                hotbarEntry: entry,
                thumbnail: desc!,
            });
        }
        for (const a of ARMORY_ITEMS) {
            const entry: HotbarEntry = { kind: "armory", armory: a.armory, label: a.label };
            const desc = thumbDescriptorForHotbarEntry(entry);
            list.push({
                key: `armory:${a.armory}`,
                category: "equipment",
                label: a.label,
                subtitle: "Handheld rig",
                footprintText: `Equipment · ${a.armory}`,
                hotbarEntry: entry,
                workshopKey: `firearms/${a.armory}`,
                thumbnail: desc!,
            });
        }
        for (const entity of admitted) {
            const item = entity.get(AdmittedAsset)!.item;
            if (item.id === "local:tris" || item.kind === "character" || item.kind === "vehicle") continue;
            const name = assetName(item.name, entity.get(VaultFile)?.entry.piece?.family);
            const clean = item.version ? name + " · v" + item.version : name;
            const entry: HotbarEntry = { kind: "library", assetId: item.id, label: clean };
            const desc = thumbDescriptorForHotbarEntry(entry, getAdmitted);
            list.push({
                key: `lib:${item.id}`,
                category: "library",
                label: clean,
                subtitle: `${Math.max(1, Math.round(item.bytes / 1024))} KB · Gated`,
                footprintText: `Admitted GLB · ${Math.max(1, Math.round(item.bytes / 1024))} KB`,
                hotbarEntry: entry,
                thumbnail: desc!,
            });
        }
        for (const entity of vaultFiles) {
            const entry = entity.get(VaultFile)!.entry;
            const clean = assetName(entry.key, entry.piece?.family);
            list.push({
                key: `r2:${entry.key}`,
                category: "library",
                label: clean,
                subtitle: `${Math.max(1, Math.round((entry.size ?? 0) / 1024))} KB · R2 Vault`,
                footprintText: `Vault GLB · Admit through Gate to place`,
                hotbarEntry: null,
                vaultEntry: entry,
                thumbnail: vaultPreview(vault, entry),
            });
        }
        return list;
    }, [admitted, vaultFiles, getAdmitted, vault]);

    const visible = useMemo(
        () => catalogItems.filter((item) => item.category === category),
        [catalogItems, category],
    );

    const [limit, setLimit] = useState(60);
    const [selectedKey, setSelectedKey] = useState<string>("");
    const inspected = useMemo(
        () => visible.find((i) => i.key === selectedKey) ?? visible[0] ?? null,
        [visible, selectedKey],
    );

    function slotFor(entry: HotbarEntry | null): number {
        if (!entry) return 0;
        const idx = slots.findIndex((s) => sameHotbarEntry(s, entry));
        return idx >= 0 ? idx + 1 : 0;
    }

    function activateOrPin(item: CatalogCardItem): void {
        if (item.vaultEntry && onSelectVaultEntry) {
            onSelectVaultEntry(item.vaultEntry);
            return;
        }
        if (!item.hotbarEntry) return;
        const existing = slotFor(item.hotbarEntry);
        if (existing > 0) {
            selectHotbarSlot(existing);
            onClose();
            return;
        }
        const emptyIdx = slots.findIndex((s) => s === null);
        const targetSlot = emptyIdx >= 0 ? emptyIdx + 1 : activeSlot >= 1 && activeSlot <= 9 ? activeSlot : 1;
        assignHotbarSlot(targetSlot, item.hotbarEntry, true);
        onClose();
    }

    const inspectedSlot = inspected ? slotFor(inspected.hotbarEntry) : 0;

    return (
        <div
            className="kolmo-inv-backdrop"
            onClick={(e) => {
                if (e.target === e.currentTarget) onClose();
            }}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
                const fromSlot = Number(e.dataTransfer.getData("application/x-kolmo-clear-slot"));
                if (fromSlot >= 1 && fromSlot <= 9) assignHotbarSlot(fromSlot, null, false);
            }}
        >
            <section className="kolmo-inv-card" role="dialog" aria-label="Inventory">
                <header className="kolmo-inv-header">
                    <h2>Inventory</h2>
                    <button type="button" className="kolmo-inv-close" aria-label="Close inventory" onClick={onClose}>
                        <X size={18} />
                    </button>
                </header>

                <div className="kolmo-inv-tabs" role="tablist">
                    {CATEGORIES.map(({ id, label, Icon }) => (
                        <button
                            key={id}
                            type="button"
                            role="tab"
                            aria-selected={category === id}
                            className={category === id ? "kolmo-inv-tab is-active" : "kolmo-inv-tab"}
                            onClick={() => { setCategory(id); setLimit(60); setSelectedKey(""); }}
                        >
                            <Icon size={15} />
                            <span>{label}</span>
                        </button>
                    ))}
                </div>

                <div className="kolmo-inv-body">
                    <div className="kolmo-inv-grid-wrap">
                        {visible.length === 0 ? (
                            <p style={{ margin: 12, color: "#746450", fontSize: 13 }}>
                                No items in this tab yet. Upload or admit a GLB to use custom Vault props here.
                            </p>
                        ) : (
                            <div className="kolmo-inv-grid">
                                {visible.slice(0, limit).map((item) => {
                                    const pinnedSlot = slotFor(item.hotbarEntry);
                                    const selected = inspected?.key === item.key;
                                    return (
                                        <button
                                            key={item.key}
                                            type="button"
                                            className={selected ? "kolmo-inv-tile is-selected" : "kolmo-inv-tile"}
                                            draggable={!!item.hotbarEntry}
                                            onDragStart={(e) => {
                                                if (item.hotbarEntry) {
                                                    e.dataTransfer.setData(
                                                        "application/x-kolmo-hotbar",
                                                        JSON.stringify(item.hotbarEntry),
                                                    );
                                                }
                                            }}
                                            onMouseEnter={() => setSelectedKey(item.key)}
                                            onFocus={() => setSelectedKey(item.key)}
                                            onClick={() => activateOrPin(item)}
                                        >
                                            {pinnedSlot > 0 ? (
                                                <span className="kolmo-inv-tile-badge">{pinnedSlot}</span>
                                            ) : null}
                                            <div className="kolmo-inv-thumb">
                                                <AssetThumb
                                                    source={item.thumbnail}
                                                    alt={item.label}
                                                />
                                            </div>
                                            <span className="kolmo-inv-tile-name">{item.label}</span>
                                            <span className="kolmo-inv-tile-sub">{item.subtitle}</span>
                                        </button>
                                    );
                                })}
                                {visible.length > limit && <button onClick={() => setLimit(n => n + 60)}>Show more</button>}
                            </div>
                        )}
                    </div>

                    <aside className="kolmo-inv-inspector">
                        {inspected ? (
                            <>
                                <div className="kolmo-inv-preview-lg">
                                    <AssetThumb
                                        source={inspected.thumbnail} priority={2}
                                        alt={inspected.label}
                                    />
                                </div>
                                <h3>{inspected.label}</h3>
                                <div className="kolmo-inv-meta">{inspected.footprintText}</div>
                                <div className="kolmo-inv-bar-status">
                                    {inspectedSlot > 0 ? `In your bar · slot ${inspectedSlot}` : "Not in bar yet"}
                                </div>
                                <div className="kolmo-inv-cta-row">
                                    <button
                                        type="button"
                                        className="kolmo-inv-cta is-primary"
                                        onClick={() => activateOrPin(inspected)}
                                    >
                                        {inspected.vaultEntry
                                            ? "Admit in Gate"
                                            : inspectedSlot > 0
                                              ? "Select it"
                                              : "Add to bar"}
                                    </button>
                                    {inspected.workshopKey && onEditInWorkshop ? (
                                        <button
                                            type="button"
                                            className="kolmo-inv-cta"
                                            onClick={() => onEditInWorkshop(inspected.workshopKey!)}
                                        >
                                            Edit CAD
                                        </button>
                                    ) : null}
                                </div>
                            </>
                        ) : null}
                    </aside>
                </div>

                <footer className="kolmo-inv-footer">
                    Hover an item to inspect · click or “Add to bar” to equip · drag onto any slot 1–9 below · press Tab
                    to return to world
                </footer>
            </section>
        </div>
    );
}
