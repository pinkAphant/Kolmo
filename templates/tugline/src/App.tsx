import { Component, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { Game as KolmoGame } from "@pinkaphant/kolmo";
import { Hud } from "./components/Hud.js";
import { Scene } from "./components/Scene.js";
import { GRAVITY } from "./game/constants.js";
import { attachKeyboard, type Helm } from "./game/input.js";
import { game as defaultGame, helm as defaultHelm } from "./game/session.js";
import type { Game } from "./game/store.js";
import "./styles.css";

/** The canvas throws when the browser cannot make a WebGL context; say so instead of leaving a blank page. */
class CanvasBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
    override state = { failed: false };

    static getDerivedStateFromError(): { failed: boolean } {
        return { failed: true };
    }

    override render(): ReactNode {
        if (this.state.failed) {
            return (
                <div className="fatal">
                    <h1>Tugline needs WebGL</h1>
                    <p>This browser could not start a WebGL canvas. Try another browser, or turn on hardware acceleration.</p>
                </div>
            );
        }
        return this.props.children;
    }
}

export interface TuglineAppProps {
    readonly game: Game;
    readonly helm: Helm;
    /** Skip the inner Tugline title screen when launched from an outer hub launcher. */
    readonly autoStart?: boolean;
}

export function App({ game, helm, autoStart = false }: TuglineAppProps) {
    const snap = useSyncExternalStore(game.subscribe, game.getSnapshot);
    const [hubMenuOpen, setHubMenuOpen] = useState(
        () => typeof document !== "undefined" && document.documentElement.dataset.kolmoMenuOpen === "true",
    );

    useEffect(() => attachKeyboard(helm), [helm]);

    useEffect(() => {
        if (autoStart && game.phase === "menu") {
            game.start(game.getSnapshot().sea);
        }
    }, [autoStart, game]);

    useEffect(() => {
        const onMenu = (ev: Event) => {
            const open = Boolean((ev as CustomEvent<{ open?: boolean }>).detail?.open);
            setHubMenuOpen(open);
            if (open) helm.releaseAll();
        };
        window.addEventListener("kolmo:menu-state", onMenu);
        return () => window.removeEventListener("kolmo:menu-state", onMenu);
    }, [helm]);

    return (
        <div className="tugline-root">
            <div className="stage">
                <CanvasBoundary>
                    <KolmoGame
                        skybox="day"
                        paused={snap.paused || hubMenuOpen}
                        gravity={[0, -GRAVITY, 0]}
                        cameraRig={false}
                        dropSpawn={false}
                        touchControls={false}
                    >
                        <Scene key={snap.runId} sea={snap.sea} runId={snap.runId} game={game} helm={helm} />
                    </KolmoGame>
                </CanvasBoundary>
            </div>
            <Hud game={game} helm={helm} />
        </div>
    );
}

export default function TuglineDefaultApp({ autoStart = false }: { readonly autoStart?: boolean } = {}) {
    return <App game={defaultGame} helm={defaultHelm} autoStart={autoStart} />;
}
