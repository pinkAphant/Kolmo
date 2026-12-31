import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { WorldProvider, useTrait } from "koota/react";
import { Game } from "../Game.tsx";
import { SandboxWorld } from "./world.tsx";
import { WorldSessionTrait, kolmoWorld } from "../ecs/index.ts";

function Chrome(): React.JSX.Element {
    const session = useTrait(kolmoWorld, WorldSessionTrait);
    const [locked, setLocked] = useState(() => Boolean(typeof document !== "undefined" && document.pointerLockElement));
    useEffect(() => {
        const sync = (): void => setLocked(Boolean(document.pointerLockElement));
        document.addEventListener("pointerlockchange", sync);
        return () => document.removeEventListener("pointerlockchange", sync);
    }, []);
    const promptText = session?.pilotedVehicleId
        ? "[E] Exit"
        : session?.nearVehicleLabel
            ? `[E] Enter ${session.nearVehicleLabel}`
            : locked
                ? ""
                : "Click to look";
    return (
        <>
            <div
                style={{
                    position: "fixed",
                    left: "50%",
                    bottom: "11%",
                    transform: "translateX(-50%)",
                    color: "#f8fafc",
                    font: "600 15px/1.2 system-ui, sans-serif",
                    letterSpacing: "0.02em",
                    textShadow: "0 1px 2px rgba(0,0,0,0.65)",
                    pointerEvents: "none",
                    zIndex: 4,
                }}
            >
                {promptText}
            </div>
            <div
                style={{
                    position: "fixed",
                    left: "50%",
                    top: "50%",
                    width: 8,
                    height: 8,
                    margin: "-4px 0 0 -4px",
                    border: "1.5px solid rgba(248,250,252,0.9)",
                    borderRadius: "50%",
                    pointerEvents: "none",
                    zIndex: 4,
                }}
            />
        </>
    );
}

const root = document.getElementById("root");
if (!root) throw new Error("Missing #root");
createRoot(root).render(
    <WorldProvider world={kolmoWorld}>
        <Game>
            <SandboxWorld />
        </Game>
        <Chrome />
    </WorldProvider>,
);
