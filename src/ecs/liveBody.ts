/** A handle from a prior mount can point to a different rigid body. */
export function isLiveRapierBody(
    world: { getRigidBody(handle: number): unknown },
    body: { readonly handle: number } | null | undefined,
): boolean {
    return !!body && world.getRigidBody(body.handle) === body;
}
