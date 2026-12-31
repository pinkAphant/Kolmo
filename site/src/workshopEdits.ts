import { trait, type World } from "koota";
import type { CadParamDescriptor } from "../../src/cad/workshopSchema.ts";
import type { FitPoint, WorkshopDocument } from "../../src/workstation.ts";

export type Pin = CadParamDescriptor | FitPoint;

// Koota tracks the session. Its generic changes have no Workshop gesture or document undo policy.
export const WorkshopEdits = trait(() => ({
    selected: "",
    start: null as WorkshopDocument | null,
    drag: null as Pin | null,
    past: [] as WorkshopDocument[],
    future: [] as WorkshopDocument[],
}));

export function workshopEdits(world: World) {
    const read = () => world.get(WorkshopEdits)!;
    return {
        read,
        focus(pin: Pin) {
            world.set(WorkshopEdits, { ...read(), selected: pin.id });
        },
        begin(start: WorkshopDocument, pin?: Pin) {
            const state = read();
            world.set(WorkshopEdits, { ...state, selected: pin?.id ?? state.selected, start, drag: pin ?? null });
        },
        end() {
            if (world.has(WorkshopEdits)) world.set(WorkshopEdits, { ...read(), start: null, drag: null });
        },
        remember(previous: WorkshopDocument, next: WorkshopDocument) {
            const state = read();
            if (state.start && state.start !== previous) return;
            const selection = previous.key === next.key ? state.selected : "";
            world.set(WorkshopEdits, {
                ...state, selected: selection, past: [...state.past.slice(-79), previous], future: [],
            });
        },
        step(redo: boolean, current: WorkshopDocument, apply: (doc: WorkshopDocument) => boolean) {
            const state = read();
            const { past, future } = state;
            const next = (redo ? future : past).at(-1);
            if (!next || !apply(next)) return;
            world.set(WorkshopEdits, {
                ...state, start: null, drag: null, selected: next.key === current.key ? state.selected : "",
                past: redo ? [...past, current] : past.slice(0, -1),
                future: redo ? future.slice(0, -1) : [...future, current],
            });
        },
    };
}
