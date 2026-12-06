import { Canvas } from "@react-three/fiber";
import { Component, Suspense, useEffect, useSyncExternalStore, type ReactNode } from "react";
import { Hud } from "./components/Hud.js";
import { PALETTE } from "./components/ocean-material.js";
import { Scene } from "./components/Scene.js";
import { attachKeyboard, type Helm } from "./game/input.js";
import type { Game } from "./game/store.js";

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
                    <Canvas flat dpr={[1, 2]} camera={{ fov: 58, near: 0.1, far: 600, position: [0, 8, 16] }}>
                        <color attach="background" args={[PALETTE.horizon]} />
                        <Suspense fallback={null}>
                            <Scene key={snap.runId} sea={snap.sea} runId={snap.runId} paused={snap.paused} game={game} helm={helm} />
                        </Suspense>
                    </Canvas>
                </CanvasBoundary>
            </div>
            <Hud game={game} helm={helm} />
        </>
    );
}
