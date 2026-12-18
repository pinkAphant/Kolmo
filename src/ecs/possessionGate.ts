export type PossessionPhase = "foot" | "opening" | "seated" | "driving" | "exiting";

let phase: PossessionPhase = "foot";
let armed = false;
let prompt = "";
let handoffs = 0;

export function possessionPhase(): PossessionPhase {
    return phase;
}

/** True while a `SeatHandoff` owns boarding. Without one, `boardVehicle` alone puts the pilot in control. */
export function possessionManaged(): boolean {
    return handoffs > 0;
}

/** Called by `SeatHandoff` on mount. The returned release resets the phase for the next scene. */
export function claimPossession(): () => void {
    handoffs += 1;
    setPossession("foot", false);
    prompt = "";
    return () => {
        handoffs -= 1;
        setPossession("foot", false);
        prompt = "";
    };
}

/** With a handoff mounted, `setMovement` is live only after the door has latched shut. */
export function vehicleInputArmed(): boolean {
    return handoffs === 0 || armed;
}

export function setPossession(next: PossessionPhase, drive: boolean): void {
    phase = next;
    armed = drive;
}

export function footControlsLive(): boolean {
    return phase === "foot" || phase === "opening";
}

export function setEnterPrompt(text: string): void {
    prompt = text;
}

export function enterPrompt(): string {
    return prompt;
}
