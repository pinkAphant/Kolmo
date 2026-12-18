import { useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { Game } from "../Game.tsx";
import { SandboxWorld } from "./world.tsx";
import { enterPrompt } from "../ecs/possessionGate.ts";

function Chrome(): React.JSX.Element {
    const prompt = useRef<HTMLDivElement>(null);
    useEffect(() => {
        let frame = 0;
        const tick = (): void => {
            frame = requestAnimationFrame(tick);
            const node = prompt.current;
            if (!node) return;
            const text = enterPrompt();
            node.textContent = text || (document.pointerLockElement ? "" : "Click to look");
        };
        frame = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(frame);
    }, []);
    return (
        <>
            <div
                ref={prompt}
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
            />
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
    <>
        <Game>
            <SandboxWorld />
        </Game>
        <Chrome />
    </>,
);
