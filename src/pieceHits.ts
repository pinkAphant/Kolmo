// Key by collider object, never a recycled numeric handle or a scene-global body ID.
const handlers = new WeakMap<object, () => void>();
export function bindPieceHit(id: string | undefined, remove?: (id: string) => void) {
    if (!id || !remove) return undefined;
    return (collider: object | null) => {
        if (collider) handlers.set(collider, () => remove(id));
    };
}
export function strikePiece(collider: object) {
    const handle = handlers.get(collider);
    if (!handle) return false;
    handle();
    return true;
}
