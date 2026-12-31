// Key by collider object, never a recycled numeric handle or a scene-global body ID.
const handlers = new WeakMap<object, (impulse:number) => void>();
export function bindPieceHit(id: string | undefined, remove?: (id: string,impulse:number) => void) {
    if (!id || !remove) return undefined;
    return (collider: object | null) => {
        if (collider) handlers.set(collider, (impulse) => remove(id,impulse));
    };
}
export function strikePiece(collider: object,impulse=0) {
    const handle = handlers.get(collider);
    if (!handle) return false;
    handle(impulse);
    return true;
}
