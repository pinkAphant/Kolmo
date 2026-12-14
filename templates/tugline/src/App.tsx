import { Component, useEffect, useSyncExternalStore, type ReactNode } from "react";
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

export function App({ game, helm }: { game: Game; helm: Helm }) {
    const snap = useSyncExternalStore(game.subscribe, game.getSnapshot);
    useEffect(() => attachKeyboard(helm), [helm]);
    return (
        <>
            <div className="stage">
                <CanvasBoundary>
                    <KolmoGame
                        skybox="day"
                        paused={snap.paused}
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
        </>
    );
}

export default function TuglineDefaultApp() {
    return <App game={defaultGame} helm={defaultHelm} />;
}
