export type PossessionPhase = "foot" | "opening" | "seated" | "driving" | "exiting";

let phase: PossessionPhase = "foot";
let armed = false;
let prompt = "";

export function possessionPhase(): PossessionPhase {
    return phase;
}

/** Vehicle `setMovement` is live only after the door has latched shut. */
export function vehicleInputArmed(): boolean {
    return armed;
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
