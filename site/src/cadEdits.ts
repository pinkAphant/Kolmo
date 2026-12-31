import {convertCadValue, type CadParamUnit, type KhrCadDocument, type KhrCadParam} from "@khr3/cad";
import {VERTEX_LATTICE_QUANTUM_M, snapVertexScalar} from "@khr3/cad/mesh";

function vertexStep(unit: CadParamUnit) {
    try {
        return convertCadValue(VERTEX_LATTICE_QUANTUM_M, "m", unit);
    } catch (error) {
        if (!(error instanceof RangeError)) throw error;
        return undefined;
    }
}

export function editStep(p: KhrCadParam) {
    return p.step ?? vertexStep(p.unit) ?? (p.unit === "count" ? 1 : .01);
}

// Apply the same zero-based lattice to typed edits, sliders and 3D handles.
// Loading a document and evaluating authored expressions never pass through here.
export function snapEdits<T>(doc: KhrCadDocument, patch: Record<string,T>): Record<string,T> {
    const edits = {...patch};
    for (const p of doc.params ?? []) {
        if (!Object.hasOwn(patch,p.id)) continue;
        const step = vertexStep(p.unit);
        if (step === undefined || (p.step !== undefined && p.step !== step)) continue;
        const input: unknown = patch[p.id];
        const tagged = typeof input === "object" && input && "value" in input && "unit" in input ? input : null;
        const unit = tagged ? tagged.unit as CadParamUnit : p.unit;
        const value = tagged ? tagged.value : input;
        if (typeof value !== "number") continue;
        const metres = convertCadValue(value,unit,"m");
        const snap = convertCadValue(snapVertexScalar(metres),"m",p.unit);
        const authored = convertCadValue(value,unit,p.unit);
        // Preserve the editor's out-of-range diagnostics. For in-range input
        // prefer a valid tick even when a limit is between two ticks.
        const lo = Math.ceil(p.min/step)*step, hi = Math.floor(p.max/step)*step;
        if (authored < p.min || authored > p.max || lo > hi) continue;
        const next = Math.max(lo, Math.min(hi,snap));
        edits[p.id] = (tagged ? {...tagged,value:convertCadValue(next,p.unit,unit)} : next) as T;
    }
    return edits;
}
