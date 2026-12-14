import { CRATE, ROUND, type SeaStateId } from "./constants.js";
import { nextCombo } from "./logic.js";

export type Phase = "menu" | "playing" | "over";

export interface Haul {
    /** Counts up with every haul, so the HUD can tell a new one from the last. */
    id: number;
    points: number;
    combo: number;
}

/** What the HUD draws. A new object whenever any of it changes, which is what `useSyncExternalStore` needs. */
export interface Snapshot {
    phase: Phase;
    paused: boolean;
    sea: SeaStateId;
    /** Counts up with every round, so the scene can start afresh. */
    runId: number;
    secondsLeft: number;
    score: number;
    combo: number;
    hauled: number;
    lost: number;
    /** Best score at this sea state, before this round's if the round is not over. */
    best: number;
    newBest: boolean;
    lastHaul: Haul | null;
}

/** The part of `Storage` the game uses. */
export interface BestStore {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
}

/** localStorage when the browser has one and lets us at it, otherwise nothing: a best score is a convenience. */
export function browserStore(): BestStore | null {
    try {
        const s = globalThis.localStorage;
        return s === undefined ? null : s;
    } catch {
        return null;
    }
}

const keyFor = (sea: SeaStateId): string => `kolmo-tugline:best:${sea}`;

/**
 * The round: a score, a clock and a combo. The clock counts physics steps (`tick` is called once per step), not wall
 * time, so a paused world pauses the round and a run replays the same way.
 */
export class Game {
    private snap: Snapshot;
    private timeLeft: number = ROUND.seconds;
    private sinceHaul = Infinity;
    private readonly listeners = new Set<() => void>();

    constructor(private readonly store: BestStore | null = null) {
        this.snap = {
            phase: "menu",
            paused: false,
            sea: "calm",
            runId: 0,
            secondsLeft: ROUND.seconds,
            score: 0,
            combo: 0,
            hauled: 0,
            lost: 0,
            best: this.readBest("calm"),
            newBest: false,
            lastHaul: null,
        };
    }

    readonly subscribe = (listener: () => void): (() => void) => {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    };

    readonly getSnapshot = (): Snapshot => this.snap;

    get phase(): Phase {
        return this.snap.phase;
    }

    /** Starts a round at the given sea state. A round already on is not restarted, so a double click or a held key does no harm. */
    start(sea: SeaStateId): void {
        if (this.snap.phase === "playing") return;
        this.launch(sea);
    }

    /** Starts a fresh round at the current (or given) sea state even if a round is already running. */
    restart(sea: SeaStateId = this.snap.sea): void {
        this.launch(sea);
    }

    /** Toggles pause while a round is active. */
    togglePause(): void {
        if (this.snap.phase !== "playing") return;
        this.set({ paused: !this.snap.paused });
    }

    /** Back to the title screen. The sea stays the one that was last played. */
    toMenu(): void {
        this.set({ phase: "menu", paused: false, runId: this.snap.runId + 1, best: this.readBest(this.snap.sea) });
    }

    /** Selects a sea state on the title screen. */
    selectSea(sea: SeaStateId): void {
        if (this.snap.phase === "playing") return;
        this.set({ sea, paused: false, best: this.readBest(sea), runId: this.snap.runId + 1 });
    }

    /** One physics step of the round. */
    tick(dt: number): void {
        if (this.snap.phase !== "playing" || this.snap.paused) return;
        this.timeLeft -= dt;
        this.sinceHaul += dt;
        if (this.timeLeft <= 0) {
            this.finish();
            return;
        }
        const secondsLeft = Math.ceil(this.timeLeft);
        const combo = this.sinceHaul > ROUND.comboWindow ? 0 : this.snap.combo;
        if (secondsLeft !== this.snap.secondsLeft || combo !== this.snap.combo) this.set({ secondsLeft, combo });
    }

    /** `count` crates were hauled in this step. Each raises the combo and is worth `CRATE.points` times it. */
    haul(count: number): void {
        if (this.snap.phase !== "playing" || count <= 0) return;
        let combo = this.snap.combo;
        let score = this.snap.score;
        let points = 0;
        let sinceHaul = this.sinceHaul;
        for (let i = 0; i < count; i++) {
            combo = nextCombo(combo, sinceHaul);
            sinceHaul = 0;
            points = CRATE.points * combo;
            score += points;
        }
        this.sinceHaul = 0;
        this.set({
            score,
            combo,
            hauled: this.snap.hauled + count,
            lastHaul: { id: (this.snap.lastHaul?.id ?? 0) + 1, points, combo },
        });
    }

    /** `count` crates drifted out of the arena. */
    lose(count: number): void {
        if (this.snap.phase !== "playing" || count <= 0) return;
        this.set({ lost: this.snap.lost + count });
    }

    private launch(sea: SeaStateId): void {
        this.timeLeft = ROUND.seconds;
        this.sinceHaul = Infinity;
        this.set({
            phase: "playing",
            paused: false,
            sea,
            runId: this.snap.runId + 1,
            secondsLeft: ROUND.seconds,
            score: 0,
            combo: 0,
            hauled: 0,
            lost: 0,
            best: this.readBest(sea),
            newBest: false,
            lastHaul: null,
        });
    }

    private finish(): void {
        this.timeLeft = 0;
        const newBest = this.snap.score > this.snap.best;
        if (newBest) this.writeBest(this.snap.sea, this.snap.score);
        this.set({
            phase: "over",
            paused: false,
            secondsLeft: 0,
            combo: 0,
            best: newBest ? this.snap.score : this.snap.best,
            newBest,
        });
    }

    private readBest(sea: SeaStateId): number {
        try {
            const raw = this.store?.getItem(keyFor(sea));
            const n = raw === null || raw === undefined ? 0 : Number(raw);
            return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
        } catch {
            return 0;
        }
    }

    private writeBest(sea: SeaStateId, score: number): void {
        try {
            this.store?.setItem(keyFor(sea), String(score));
        } catch {
            // storage full or blocked: the score still counts for this visit
        }
    }

    private set(patch: Partial<Snapshot>): void {
        this.snap = { ...this.snap, ...patch };
        for (const listener of [...this.listeners]) listener();
    }
}
