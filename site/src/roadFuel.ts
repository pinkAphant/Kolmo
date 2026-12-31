/** Track fractional burn by physical tank within this play session, including after a swap. */
export function createFuelMeter() {
    const remainder = new Map<string, number>();
    return (tankId: string, seconds: number, throttle: number): number => {
        if (seconds <= 0 || !Number.isFinite(seconds) || !Number.isFinite(throttle)) return 0;
        const used = (remainder.get(tankId) ?? 0) + seconds * (0.025 + Math.abs(throttle) * 0.3);
        // The room accepts at most five units per versioned update.
        const units = Math.min(5, Math.floor(used));
        remainder.set(tankId, used - units);
        return units;
    };
}

export const LOW_FUEL = 15;

export function drivingHint(hasEngine: boolean, fuel: number | undefined): string {
    if (!hasEngine) return "Engine missing. Remove the hood to fit an engine";
    if (fuel === undefined) return "Tank missing. Fit a tank from a salvage shed";
    if (fuel <= 0) return "Tank empty. Exit and swap it for a full tank";
    if (fuel < LOW_FUEL) return "Low fuel. Follow the road to a salvage shed";
    return "C  Brake     V  View     F  Exit";
}
