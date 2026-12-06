import { loadKhrGlb, type KhrAssetBundle } from "@khr3/core";
import { compileKolmogorovCarBundle } from "../cars/compiler.js";
import {
    R2_CAR_CATALOG,
    R2_STARTER_VAULT_CARS,
    type R2CarCategory,
    type R2CarDrive,
    type R2CarEntry,
} from "./r2CarsData.js";

export const DEFAULT_R2_VAULT_BASE_URL = "https://khr3.optimuspi.workers.dev";

export const R2_CAR_CATEGORIES: readonly R2CarCategory[] = Object.freeze([
    "90s JDM / Drift",
    "Classic / Vintage",
    "Hypercar / Prototype",
    "Muscle",
    "Open-Wheel / Kart",
    "Rally / Hot Hatch",
    "SUV / Pickup / Off-Road",
    "Sedan / Wagon",
    "Sports Coupe / Roadster",
    "Supercar / Track",
]);

/**
 * Resolves the Cloudflare R2 CDN URL for an entry in the 86-car catalog.
 */
export function resolveR2CarUrl(entry: R2CarEntry, baseUrl = DEFAULT_R2_VAULT_BASE_URL): string {
    const cleanBase = baseUrl.replace(/\/+$/, "");
    const cleanKey = entry.r2Key.replace(/^\/+/, "");
    return `${cleanBase}/assets/${cleanKey}`;
}

/**
 * Finds one of the 86 tagged Cloudflare R2 cars (or uploaded starter vault vehicles)
 * by `key`, `glbId`, `r2Key`, or case-insensitive name/slug substring.
 */
export function findR2Car(query: string): R2CarEntry | undefined {
    const q = query.trim().toLowerCase();
    if (!q) return undefined;
    const keySlug = q.startsWith("cars/") ? q : `cars/${q.replace(/\.glb$/, "")}.glb`;
    const all = [...R2_CAR_CATALOG, ...R2_STARTER_VAULT_CARS];
    return (
        all.find((c) => c.key.toLowerCase() === q || c.glbId.toLowerCase() === q || c.r2Key.toLowerCase() === keySlug) ??
        all.find((c) => c.name.toLowerCase().includes(q) || c.key.toLowerCase().includes(q))
    );
}

export interface FilterR2CarsOptions {
    readonly query?: string;
    readonly category?: R2CarCategory | "All";
    readonly drive?: R2CarDrive | "All";
    readonly minHp?: number;
    readonly maxHp?: number;
}

/**
 * Filters the 86 tagged Cloudflare R2 cars by search query, category, drivetrain, and horsepower range.
 */
export function filterR2Cars(options: FilterR2CarsOptions = {}): readonly R2CarEntry[] {
    const q = options.query?.trim().toLowerCase() ?? "";
    return R2_CAR_CATALOG.filter((car) => {
        if (options.category && options.category !== "All" && car.category !== options.category) return false;
        if (options.drive && options.drive !== "All" && car.drive !== options.drive) return false;
        if (options.minHp !== undefined && car.hp < options.minHp) return false;
        if (options.maxHp !== undefined && car.hp > options.maxHp) return false;
        if (q) {
            const hay = `${car.key} ${car.name} ${car.category} ${car.powertrain} ${car.year}`.toLowerCase();
            if (!hay.includes(q)) return false;
        }
        return true;
    });
}

export interface LoadR2CarOptions {
    readonly baseUrl?: string;
    readonly tuneByteOverride?: number;
    readonly armorScale?: number;
    /** When `true` (default), synthesizes a calibrated procedural KHR bundle if R2 returns 404 or offline. */
    readonly fallbackToProcedural?: boolean;
    /** Request timeout in milliseconds using `AbortSignal.timeout(timeoutMs)` (default: `8000`). */
    readonly timeoutMs?: number;
    /** Optional `fetch` implementation for tests or custom transports. */
    readonly fetch?: typeof globalThis.fetch;
}

export interface LoadR2CarResult {
    readonly entry: R2CarEntry;
    readonly bundle: KhrAssetBundle;
    readonly source: "r2" | "procedural";
    readonly fallbackReason?: string;
}

/**
 * Loads one of the 86 tagged Cloudflare R2 cars as a `@khr3/core` `KhrAssetBundle`.
 * Fetches the remote `.glb` via `loadKhrGlb` first, with optional calibrated procedural fallback
 * preserving the car's exact `massKg`, `ecctrlHp`, `maxRpm`, and 1-byte `CurveLUT` tune.
 */
export async function loadR2CarBundle(
    idOrKey: string | R2CarEntry,
    options: LoadR2CarOptions = {},
): Promise<LoadR2CarResult> {
    const entry = typeof idOrKey === "string" ? findR2Car(idOrKey) : idOrKey;
    if (!entry) {
        throw new RangeError(`@pinkaphant/kolmo/vault: unknown R2 car "${String(idOrKey)}"`);
    }

    const url = resolveR2CarUrl(entry, options.baseUrl ?? DEFAULT_R2_VAULT_BASE_URL);
    const timeoutMs = Math.max(1, options.timeoutMs ?? 8000);
    const fetchFn = options.fetch ?? globalThis.fetch;
    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;

    try {
        const signal =
            typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
                ? AbortSignal.timeout(timeoutMs)
                : undefined;
        const timeoutPromise = new Promise<never>((_, reject) => {
            timeoutHandle = setTimeout(() => {
                reject(new Error(`Timeout after ${timeoutMs}ms fetching ${url}`));
            }, timeoutMs);
        });
        const res = await Promise.race([fetchFn(url, signal ? { signal } : undefined), timeoutPromise]);
        if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
        const bytes = await res.arrayBuffer();
        const bundle = await loadKhrGlb(bytes);
        return { entry, bundle, source: "r2" };
    } catch (err) {
        if (options.fallbackToProcedural === false) {
            throw err;
        }
        const fallbackReason = err instanceof Error ? err.message : String(err);
        const bundle = compileKolmogorovCarBundle(entry.gene, {
            tuneByte: options.tuneByteOverride ?? entry.tuneByte,
            armorScale: options.armorScale,
            massKgOverride: entry.massKg,
            engineHpOverride: entry.ecctrlHp,
            maxRpmOverride: entry.maxRpm,
            label: entry.name,
        });
        return { entry, bundle, source: "procedural", fallbackReason };
    } finally {
        if (timeoutHandle !== undefined) {
            clearTimeout(timeoutHandle);
        }
    }
}
