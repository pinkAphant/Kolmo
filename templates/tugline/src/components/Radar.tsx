import { useEffect, useRef } from "react";
import { ARENA, CRATE } from "../game/constants.js";
import { radar } from "../game/radar.js";

const SIZE = 148;
const RANGE = ARENA.radius + 12;

/**
 * A heading-up radar of the arena: the boat in the middle pointing up, the crates around it, the edge as a ring.
 * Reads `radar` in its own animation frame loop so it costs React zero re-renders.
 */
export function Radar() {
    const canvas = useRef<HTMLCanvasElement>(null);
    const warning = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const el = canvas.current;
        const ctx = el?.getContext("2d") ?? null;
        if (el === null || ctx === null) return;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        el.width = SIZE * dpr;
        el.height = SIZE * dpr;
        ctx.scale(dpr, dpr);
        const half = SIZE / 2;
        const scale = (half - 4) / RANGE;
        let frame = 0;
        let outside = false;

        const draw = (): void => {
            frame = requestAnimationFrame(draw);
            if (document.documentElement.dataset.kolmoMenuOpen === "true") return;
            ctx.clearRect(0, 0, SIZE, SIZE);
            ctx.save();
            ctx.beginPath();
            ctx.arc(half, half, half - 1, 0, Math.PI * 2);
            ctx.fillStyle = "rgba(18, 20, 26, 0.9)";
            ctx.fill();
            ctx.clip();
            if (radar.ready) {
                const sin = Math.sin(radar.heading);
                const cos = Math.cos(radar.heading);
                const ox = half + (-radar.boatX * cos - radar.boatZ * sin) * scale;
                const oy = half - (-radar.boatX * sin + radar.boatZ * cos) * scale;
                ctx.beginPath();
                ctx.arc(ox, oy, ARENA.radius * scale, 0, Math.PI * 2);
                ctx.strokeStyle = "rgba(245, 158, 11, 0.72)";
                ctx.lineWidth = 1;
                ctx.stroke();
                ctx.fillStyle = "#f59e0b";
                for (let i = 0; i < CRATE.count; i++) {
                    const dx = radar.crates[i * 2]! - radar.boatX;
                    const dz = radar.crates[i * 2 + 1]! - radar.boatZ;
                    const cx = half + (dx * cos + dz * sin) * scale;
                    const cy = half - (dx * sin - dz * cos) * scale;
                    ctx.fillRect(cx - 2.5, cy - 2.5, 5, 5);
                }
                const isOut = Math.hypot(radar.boatX, radar.boatZ) > ARENA.radius;
                if (isOut !== outside) {
                    outside = isOut;
                    if (warning.current !== null) warning.current.style.opacity = isOut ? "1" : "0";
                }
            }
            ctx.restore();
            ctx.beginPath();
            ctx.moveTo(half, half - 6);
            ctx.lineTo(half + 4.5, half + 5);
            ctx.lineTo(half, half + 2.5);
            ctx.lineTo(half - 4.5, half + 5);
            ctx.closePath();
            ctx.fillStyle = "#38bdf8";
            ctx.fill();
            ctx.beginPath();
            ctx.arc(half, half, half - 1, 0, Math.PI * 2);
            ctx.strokeStyle = "rgba(148, 163, 184, 0.28)";
            ctx.lineWidth = 1;
            ctx.stroke();
        };
        frame = requestAnimationFrame(draw);
        return () => cancelAnimationFrame(frame);
    }, []);

    return (
        <div className="radar-wrap">
            <div className="warning" ref={warning} aria-live="polite">
                BOUNDARY ALERT · TURN ASTERN
            </div>
            <canvas className="radar" ref={canvas} aria-label="Radar of the crates around the boat" />
        </div>
    );
}
