import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { SEA_STATES, SEA_STATE_IDS, type SeaStateId } from "../game/constants.js";
import type { Helm } from "../game/input.js";
import type { Game, Snapshot } from "../game/store.js";
import { isMuted, playEnd, playHaul, setMuted, unlockAudio } from "../sfx.js";
import { Radar } from "./Radar.js";

export function formatClock(seconds: number): string {
    const s = Math.max(0, Math.ceil(seconds));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function useSnapshot(game: Game): Snapshot {
    return useSyncExternalStore(game.subscribe, game.getSnapshot);
}

/** Sounds for the round's events: a chime on each haul, a tone when time runs out. */
function useSounds(snap: Snapshot): void {
    const haul = useRef(snap.lastHaul?.id ?? 0);
    const phase = useRef(snap.phase);
    useEffect(() => {
        const id = snap.lastHaul?.id ?? 0;
        if (snap.lastHaul !== null && id !== haul.current) playHaul(snap.lastHaul.combo);
        haul.current = id;
        if (phase.current === "playing" && snap.phase === "over") playEnd();
        phase.current = snap.phase;
    }, [snap]);
}

function TouchControls({ helm }: { helm: Helm }) {
    const axes = useRef({ throttle: 0, steer: 0 });
    const set = (axis: "throttle" | "steer", value: number) => ({
        onPointerDown: (e: React.PointerEvent) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            axes.current[axis] = value;
            helm.setTouch(axes.current.throttle, axes.current.steer);
        },
        onPointerUp: () => {
            axes.current[axis] = 0;
            helm.setTouch(axes.current.throttle, axes.current.steer);
        },
        onPointerCancel: () => {
            axes.current[axis] = 0;
            helm.setTouch(axes.current.throttle, axes.current.steer);
        },
        onLostPointerCapture: () => {
            axes.current[axis] = 0;
            helm.setTouch(axes.current.throttle, axes.current.steer);
        },
    });
    return (
        <div className="touch">
            <div className="touch-side">
                <button type="button" aria-label="Steer to port" {...set("steer", -1)}>
                    Port
                </button>
                <button type="button" aria-label="Steer to starboard" {...set("steer", 1)}>
                    Stbd
                </button>
            </div>
            <div className="touch-side">
                <button type="button" aria-label="Astern" {...set("throttle", -1)}>
                    Astern
                </button>
                <button type="button" aria-label="Ahead" {...set("throttle", 1)}>
                    Ahead
                </button>
            </div>
        </div>
    );
}

function SeaPicker({ game, snap }: { game: Game; snap: Snapshot }) {
    return (
        <div className="seas" role="radiogroup" aria-label="Sea state">
            {SEA_STATE_IDS.map((id: SeaStateId, idx: number) => (
                <button
                    key={id}
                    type="button"
                    role="radio"
                    aria-checked={snap.sea === id}
                    className={snap.sea === id ? "sea selected" : "sea"}
                    onClick={() => game.selectSea(id)}
                >
                    <span className="sea-head">
                        <span className="sea-idx">0{idx + 1}</span>
                        <strong>{SEA_STATES[id].label}</strong>
                    </span>
                    <span className="sea-meta">Drift {SEA_STATES[id].current.toFixed(2)} m/s</span>
                </button>
            ))}
        </div>
    );
}

function Title({ game, snap }: { game: Game; snap: Snapshot }) {
    const start = useCallback((): void => {
        unlockAudio();
        game.start(snap.sea);
    }, [game, snap.sea]);

    return (
        <div className="panel title">
            <div className="panel-header">
                <span className="spec-tag">01 // Gerstner Tow Line</span>
                <span className="spec-tag">{SEA_STATES[snap.sea].label}</span>
            </div>
            <h1>Tugline</h1>
            <p className="tag">Sweep the 8-float tow line across drifting cargo crates before the 90 s clock expires.</p>
            <SeaPicker game={game} snap={snap} />
            <div className="best-row">
                <span className="best-label">Best ({SEA_STATES[snap.sea].label})</span>
                <span className="best-val">{snap.best > 0 ? snap.best : "—"}</span>
            </div>
            <button type="button" className="go" onClick={start}>
                Launch round
            </button>
            <p className="keys">
                <kbd>WASD</kbd> / <kbd>Arrows</kbd> helm · <kbd>1–3</kbd> sea · <kbd>Space</kbd> pause · <kbd>R</kbd> restart
            </p>
        </div>
    );
}

function Result({ game, snap }: { game: Game; snap: Snapshot }) {
    const again = useCallback((): void => {
        unlockAudio();
        game.restart(snap.sea);
    }, [game, snap.sea]);

    return (
        <div className="panel result">
            <div className="panel-header">
                <span className="spec-tag">Round complete</span>
                <span className="spec-tag">{SEA_STATES[snap.sea].label}</span>
            </div>
            <h2>Final tally</h2>
            <div className="big">{snap.score}</div>
            {snap.newBest ? <p className="newbest">New sea record</p> : <p className="best">Best: {snap.best}</p>}
            <p className="stats">
                {snap.hauled} hauled · {snap.lost} drifted out
            </p>
            <div className="row">
                <button type="button" className="go" onClick={again}>
                    Sail again
                </button>
                <button type="button" className="secondary" onClick={() => game.toMenu()}>
                    Sea select
                </button>
            </div>
        </div>
    );
}

export function Hud({ game, helm }: { game: Game; helm: Helm }) {
    const snap = useSnapshot(game);
    useSounds(snap);
    const [muted, setMutedState] = useState(isMuted());
    const [coarse, setCoarse] = useState(
        () =>
            typeof window !== "undefined" &&
            ((typeof navigator !== "undefined" && navigator.maxTouchPoints > 0) ||
                window.matchMedia?.("(pointer: coarse)").matches === true ||
                window.matchMedia?.("(hover: none)").matches === true),
    );

    useEffect(() => {
        if (coarse || typeof window === "undefined") return;
        const onTouch = () => setCoarse(true);
        window.addEventListener("touchstart", onTouch, { once: true, passive: true });
        return () => window.removeEventListener("touchstart", onTouch);
    }, [coarse]);

    useEffect(() => {
        const onKey = (e: KeyboardEvent): void => {
            if (e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
            if (document.documentElement.dataset.kolmoMenuOpen === "true") return;
            const active = document.activeElement?.tagName;
            const onButton = active === "BUTTON" || active === "INPUT" || active === "TEXTAREA" || active === "SELECT";
            if (snap.phase === "menu") {
                if (e.code === "Digit1") game.selectSea("calm");
                else if (e.code === "Digit2") game.selectSea("choppy");
                else if (e.code === "Digit3") game.selectSea("rough");
                else if ((e.code === "Enter" || e.code === "Space") && !onButton) {
                    e.preventDefault();
                    unlockAudio();
                    game.start(snap.sea);
                }
            } else if (snap.phase === "playing") {
                if (e.code === "Space" && !onButton) {
                    e.preventDefault();
                    game.togglePause();
                } else if (e.code === "KeyR") {
                    e.preventDefault();
                    helm.releaseAll();
                    unlockAudio();
                    game.restart(snap.sea);
                } else if (e.code === "Digit1") {
                    helm.releaseAll();
                    game.restart("calm");
                } else if (e.code === "Digit2") {
                    helm.releaseAll();
                    game.restart("choppy");
                } else if (e.code === "Digit3") {
                    helm.releaseAll();
                    game.restart("rough");
                }
            } else if (snap.phase === "over") {
                if ((e.code === "Enter" || e.code === "KeyR") && !onButton) {
                    e.preventDefault();
                    unlockAudio();
                    game.restart(snap.sea);
                } else if (e.code === "Digit1") {
                    game.selectSea("calm");
                    game.toMenu();
                } else if (e.code === "Digit2") {
                    game.selectSea("choppy");
                    game.toMenu();
                } else if (e.code === "Digit3") {
                    game.selectSea("rough");
                    game.toMenu();
                }
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [game, helm, snap.phase, snap.sea]);

    const playing = snap.phase === "playing";
    return (
        <div className="hud" data-kolmo-hud="true">
            <div className="topbar">
                <div className="topbar-group">
                    <span className="cell-label">Tugline</span>
                    <span className="divider" />
                    <span className="cell-meta">{SEA_STATES[snap.sea].label}</span>
                    {playing ? (
                        <>
                            <span className="divider" />
                            <span className="cell-label">Score</span>
                            <span className="cell-value">{String(snap.score).padStart(4, "0")}</span>
                            {snap.combo > 1 ? <span className="combo">×{snap.combo}</span> : null}
                            <span className="divider" />
                            <span className={snap.secondsLeft <= 10 ? "clock low" : "clock"}>{formatClock(snap.secondsLeft)}</span>
                            <span className="divider" />
                            <span className="cell-meta">
                                Hauled {snap.hauled} · Lost {snap.lost}
                            </span>
                        </>
                    ) : null}
                </div>
                <div className="topbar-actions">
                    {playing ? (
                        <>
                            <button type="button" className="dock-btn" onClick={() => game.togglePause()}>
                                {snap.paused ? "Resume" : "Pause"}
                            </button>
                            <button
                                type="button"
                                className="dock-btn"
                                onClick={() => {
                                    helm.releaseAll();
                                    game.restart(snap.sea);
                                }}
                            >
                                Restart
                            </button>
                        </>
                    ) : null}
                    <button
                        type="button"
                        className="dock-btn"
                        aria-pressed={!muted}
                        onClick={() => {
                            setMuted(!muted);
                            setMutedState(!muted);
                        }}
                    >
                        {muted ? "Sound off" : "Sound on"}
                    </button>
                </div>
            </div>

            <div className="hud-stage">
                <div className="hud-upper-row">
                    <div className="hud-status-slot">
                        {playing && snap.paused ? <div className="paused-banner">Paused</div> : null}
                    </div>
                    {playing ? <Radar /> : null}
                </div>

                <div className="hud-center-slot">
                    {playing && snap.lastHaul !== null ? (
                        <div className="toast" key={snap.lastHaul.id}>
                            +{snap.lastHaul.points}
                            {snap.lastHaul.combo > 1 ? ` ×${snap.lastHaul.combo}` : ""}
                        </div>
                    ) : null}
                    {snap.phase === "menu" ? <Title game={game} snap={snap} /> : null}
                    {snap.phase === "over" ? <Result game={game} snap={snap} /> : null}
                </div>

                {playing && coarse ? <TouchControls helm={helm} /> : null}
            </div>
        </div>
    );
}
