/**
 * Turns a parametric drawing into one khr3 CAD schema.
 *
 * `draw(values)` writes a complete numeric document for one set of dimensions. Each parameter is
 * sampled at its stock value, halfway to each end of its range and at each end, and each pair of
 * parameters at the four corners of their ranges. Every number that moves becomes a polynomial of
 * the parameters, up to the fourth power of each and the square of each in a pair, with only the
 * terms it needs: most stay linear. Three further samples inside the range must land where the expressions
 * predict, so a drawing whose structure changes across the range (a count that steps, a clamp
 * that engages, a rotation that follows a size) fails instead of drifting.
 */
import type { KhrCadDocument, KhrCadParam } from "@khr3/cad";
import { fix } from "./solidRecorder.ts";

export interface FitParam {
    readonly id: string;
    readonly label: string;
    readonly default: number;
    readonly min: number;
    readonly max: number;
    readonly step?: number;
    /** Where the pin sits at the stock value, and how far it moves per metre of the parameter. */
    readonly handle?: { readonly position: readonly [number, number, number]; readonly tangent: readonly [number, number, number] };
}

export interface FitOptions {
    /**
     * The unit of each number in `extras` that moves with the dimensions, by its key. Such a number
     * becomes a `{ $cad, unit }` measurement, which khr3 resolves when it compiles the document.
     */
    readonly extraUnits?: Readonly<Record<string, ExtraUnit>>;
    /** Largest miss, in metres, between the expressions and a check sample. */
    readonly tolerance?: number;
}

/** khr3 CAD units an extra can be measured in. */
export type ExtraUnit = "m" | "kg" | "ratio";
const UNIT_FACTOR: Record<ExtraUnit, string> = { m: "m(1)*", kg: "kg(1)*", ratio: "" };

/** Smallest change, in the field's unit across a parameter's range, that a term must make. */
const SIGNIFICANT = 1e-6;

/** Higher powers carry small coefficients: keep their significant digits. */
const coefFix = (v: number) => Number(v.toPrecision(9));

/** Fields measured in kilograms. */
const MASS = /(^|\.)mass$/;
/** Fields measured in kilogram square metres. */
const INERTIA = /(^|\.)inertiaDiagonal\.\d+$/;

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/** Numbers that name a count, an axis or a rotation, which a linear expression cannot carry. */
const FIXED = /(^|\.)(quat|segments|radial|count|tangent|worldAxis|inertiaOrientation|triangles|minCos|capSegments)(\.|$)|faceTags/;

export function fitDocument(params: readonly FitParam[], draw: (values: Record<string, number>) => KhrCadDocument, options: FitOptions = {}): KhrCadDocument {
    const tolerance = options.tolerance ?? 1e-3;
    const n = params.length;
    const h = params.map(p => Math.min(p.max - p.default, p.default - p.min) || (p.max - p.min) / 2);
    const at = (x: readonly number[]) => draw(Object.fromEntries(params.map((p, i) => [p.id, p.default + x[i]!]))) as unknown as Json;
    const unit = (i: number, scale: number) => params.map((_, k) => k === i ? scale * h[i]! : 0);
    const base = at(params.map(() => 0));
    const OFFSETS = [-1, -0.5, 0.5, 1] as const;
    const axes = params.map((_, i) => OFFSETS.map(o => at(unit(i, o))));
    const CORNERS = [[1, 1], [1, -1], [-1, 1], [-1, -1]] as const;
    const pairs: { i: number; j: number; docs: Json[] }[] = [];
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
        pairs.push({ i, j, docs: CORNERS.map(([si, sj]) => at(params.map((_, k) => k === i ? si * h[i]! : k === j ? sj * h[j]! : 0))) });
    }
    const probes = [
        params.map((_, i) => (i % 2 ? -0.6 : 0.6) * h[i]!),
        params.map((_, i) => (i % 2 ? 0.6 : -0.6) * h[i]!),
        params.map((_, i) => 0.45 * h[i]!),
    ];
    const checks = probes.map(at);
    const samples = [...axes.flat(), ...pairs.flatMap(pair => pair.docs), ...checks];
    const misses: string[] = [];

    // Powers 1 to 4 of each parameter through its five samples, with the stock value shared.
    const solve = (a: number, f: readonly number[], hi: number) => {
        const rows = OFFSETS.map(o => [1, 2, 3, 4].map(k => (o * hi) ** k));
        const rhs = f.map(v => v - a);
        for (let c = 0; c < 4; c++) {
            const pivot = rows[c]![c]!;
            for (let r = 0; r < 4; r++) {
                if (r === c) continue;
                const f2 = rows[r]![c]! / pivot;
                for (let k = 0; k < 4; k++) rows[r]![k]! -= f2 * rows[c]![k]!;
                rhs[r]! -= f2 * rhs[c]!;
            }
        }
        return rhs.map((v, k) => v / rows[k]![k]!);
    };
    // Each pair's corners give the products x·y, x²·y, x·y² and x²·y² beyond what each adds alone.
    const MIXED = [[1, 1], [2, 1], [1, 2], [2, 2]] as const;
    interface Model { a: number; p: number[][]; d: number[][] }
    const single = (m: Model, i: number, xi: number) => m.p[i]!.reduce((sum, c, k) => sum + c * xi ** (k + 1), 0);
    const mixed = (d: readonly number[], x: number, y: number) => MIXED.reduce((sum, [u, w], k) => sum + d[k]! * x ** u * y ** w, 0);
    const predict = (m: Model, x: readonly number[]) =>
        m.a + x.reduce((sum, xi, i) => sum + single(m, i, xi), 0) + pairs.reduce((sum, { i, j }, k) => sum + mixed(m.d[k]!, x[i]!, x[j]!), 0);

    // Bare literals are lengths in sums, so a mass carries its unit on each term.
    const expr = (m: Model, path: string) => {
        const kg = MASS.test(path);
        const x = (i: number) => `(${params[i]!.id}-${fix(params[i]!.default)})`;
        // A term of power k carries k metres: divide by k-1 metres to keep the field's length.
        const per = (k: number) => Array.from({ length: k - 1 }, () => "m(1)").join("*");
        const coef = (v: number, k: number) => {
            const n = `${kg ? `kg(${coefFix(v)})` : coefFix(v)}`;
            const d = kg ? [per(k + 1)].filter(Boolean).join("") : per(k);
            return d ? `${n}/(${d})` : n;
        };
        const terms = [
            ...m.p.flatMap((cs, i) => cs.flatMap((v, k) => v === 0 ? []
                : [`${Array.from({ length: k + 1 }, () => x(i)).join("*")}*${coef(v, k + 1)}`])),
            ...m.d.flatMap((ds, k) => ds.flatMap((v, t) => {
                const { i, j } = pairs[k]!, [u, w] = MIXED[t]!;
                if (v === 0) return [];
                return [`${[...Array(u).fill(x(i)), ...Array(w).fill(x(j))].join("*")}*${coef(v, u + w)}`];
            })),
        ];
        return terms.length ? `${kg ? `kg(${fix(m.a)})` : fix(m.a)}+${terms.join("+")}` : fix(m.a);
    };

    // An extra's measurement in its own unit: the polynomial in pure numbers, times the unit.
    const measurement = (m: Model, unit: ExtraUnit) => {
        const x = (i: number) => `((${params[i]!.id}-${fix(params[i]!.default)})/m(1))`;
        const terms = [
            ...m.p.flatMap((cs, i) => cs.flatMap((v, k) => v === 0 ? [] : [`${Array.from({ length: k + 1 }, () => x(i)).join("*")}*${coefFix(v)}`])),
            ...m.d.flatMap((ds, k) => ds.flatMap((v, t) => {
                if (v === 0) return [];
                const { i, j } = pairs[k]!, [u, w] = MIXED[t]!;
                return [`${[...Array(u).fill(x(i)), ...Array(w).fill(x(j))].join("*")}*${coefFix(v)}`];
            })),
        ];
        return `${UNIT_FACTOR[unit]}(${[fix(m.a), ...terms].join("+")})`;
    };

    const walk = (a: Json, others: Json[], path: string): Json => {
        if (typeof a === "number") {
            if (!others.every(o => typeof o === "number")) throw new Error(`The drawing changed the kind of ${path}`);
            const v = others as number[];
            const w = OFFSETS.length;
            const c = CORNERS.length, r = v.slice(n * w, n * w + pairs.length * c), probe = v.slice(n * w + pairs.length * c);
            const m: Model = { a, p: params.map((_, i) => solve(a, v.slice(i * w, i * w + w), h[i]!)), d: [] };
            // At the corners (±h, ±h) the four products separate by their signs.
            m.d = pairs.map(({ i, j }, k) => {
                const rest = CORNERS.map(([si, sj], q) => r[k * c + q]! - a - single(m, i, si * h[i]!) - single(m, j, sj * h[j]!));
                const [pp, pm, mp, mm] = rest as [number, number, number, number];
                const hi = h[i]!, hj = h[j]!;
                return [(pp - pm - mp + mm) / (4 * hi * hj), (pp - pm + mp - mm) / (4 * hi * hi * hj), (pp + pm - mp - mm) / (4 * hi * hj * hj), (pp + pm + mp + mm) / (4 * hi * hi * hj * hj)];
            });
            // Samples are rounded to 0.1 µm: a term that moves its field by under a micrometre
            // across the whole range is rounding, not drawing.
            m.p = m.p.map((cs, i) => cs.map((v, k) => Math.abs(v * h[i]! ** (k + 1)) < SIGNIFICANT ? 0 : v));
            m.d = m.d.map((ds, k) => ds.map((v, t) => Math.abs(v * h[pairs[k]!.i]! ** MIXED[t]![0] * h[pairs[k]!.j]! ** MIXED[t]![1]) < SIGNIFICANT ? 0 : v));
            probes.forEach((x, k) => {
                const predicted = predict(m, x);
                if (Math.abs(predicted - probe[k]!) > tolerance) misses.push(`${path}: predicted ${predicted.toFixed(5)}, drawn ${probe[k]!.toFixed(5)}`);
            });
            if (m.p.every(cs => cs.every(c => c === 0)) && m.d.every(ds => ds.every(c => c === 0))) return a;
            if (FIXED.test(path)) { misses.push(`${path} moves with a dimension, but it must stay fixed`); return a; }
            if (/(^|\.)extras\./.test(path)) {
                const key = path.split(".").reverse().find(part => !/^\d+$/.test(part))!;
                const unit = options.extraUnits?.[key];
                if (!unit) { misses.push(`${path} is an extra with no unit, so it carries no expression`); return a; }
                return { $cad: measurement(m, unit), unit } as unknown as Json;
            }
            // An inertia is kg·m²: the fitted length polynomial times a kilogram metre.
            if (INERTIA.test(path)) return `kg(1)*m(1)*(${expr(m, path)})`;
            return expr(m, path);
        }
        if (Array.isArray(a)) {
            if (!others.every(o => Array.isArray(o) && o.length === a.length)) throw new Error(`The drawing changed the structure at ${path}`);
            return a.map((v, i) => walk(v, others.map(o => (o as Json[])[i]!), `${path}.${i}`));
        }
        if (a && typeof a === "object") {
            const keys = Object.keys(a);
            const same = (o: Json) => o && typeof o === "object" && !Array.isArray(o) && Object.keys(o).length === keys.length && keys.every(k => k in o);
            if (!others.every(same)) throw new Error(`The drawing changed the structure at ${path}`);
            return Object.fromEntries(keys.map(k => [k, walk(a[k]!, others.map(o => (o as Record<string, Json>)[k]!), path ? `${path}.${k}` : k)]));
        }
        if (!others.every(o => o === a)) throw new Error(`The drawing changed ${path} from ${JSON.stringify(a)}`);
        return a;
    };

    const fitted = walk(base, samples, "") as unknown as KhrCadDocument;
    if (misses.length) {
        // Name the solid each miss belongs to.
        const named = misses.map(miss => miss.replace(/^bodies\.(\d+)\.solids\.(\d+)/, (path, b, k) =>
            `${path} (${(base as { bodies: { solids: { name?: string }[] }[] }).bodies[+b]!.solids[+k]!.name ?? "unnamed"})`));
        throw new Error(`"${fitted.name}" does not follow its dimensions smoothly:\n  ${named.slice(0, 12).join("\n  ")}${named.length > 12 ? `\n  … ${named.length - 12} more` : ""}`);
    }

    const schemaParams: KhrCadParam[] = params.map(p => ({
        id: p.id, label: p.label, unit: "m", default: fix(p.default), min: fix(p.min), max: fix(p.max), step: p.step ?? 0.001,
        ...(p.handle && { handle: {
            position: p.handle.position.map((v, k) => Math.abs(p.handle!.tangent[k]!) < 1e-12 ? fix(v)
                : `${fix(v)}+(${p.id}-${fix(p.default)})*${fix(p.handle!.tangent[k]!)}`) as [string | number, string | number, string | number],
            tangent: p.handle.tangent.map(fix) as [number, number, number],
        } }),
    }));
    return { ...fitted, params: [...schemaParams, ...(fitted.params ?? [])] };
}
