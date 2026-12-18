/** Contact-force events report newtons. Crumple thresholds are newton-seconds. */
export function contactImpulseNs(forceN: number, timestepS: number): number {
    if (!(timestepS > 0) || !Number.isFinite(forceN)) return 0;
    return forceN * timestepS;
}
