import React, { useEffect, useMemo, useRef, useState } from "react";
import { type World } from "koota";
import { kolmoWorld } from "./ecs/index.ts";
import {
    KolmoRadar,
    RADAR_BLIP_PROP_DYNAMIC,
    RADAR_BLIP_SELF,
    RADAR_BLIP_VEHICLE,
    type RadarSpec,
} from "./radar.ts";

export interface RadarProps {
    readonly spec?: RadarSpec;
    readonly world?: World;
    readonly size?: number;
    readonly defaultCollapsed?: boolean;
}

function detectCompactMobileScreen(): boolean {
    if (typeof window === "undefined") return false;
    try {
        const q = new URLSearchParams(window.location.search).get("touch");
        if (q === "1" || q === "true") return true;
    } catch {
        // ignore URL parse issues
    }
    if (typeof navigator !== "undefined" && navigator.maxTouchPoints > 0) return true;
    if (typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches) return true;
    return window.innerWidth < 768;
}

function readOverlayBlocked(): boolean {
    if (typeof document === "undefined") return false;
    return (
        document.documentElement.dataset.kolmoMenuOpen === "true" ||
        document.documentElement.dataset.kolmoStudioOpen === "true"
    );
}

export function Radar({ spec, world = kolmoWorld, size = 136, defaultCollapsed }: RadarProps = {}): React.JSX.Element | null {
    const [collapsed, setCollapsed] = useState<boolean>(() => defaultCollapsed ?? detectCompactMobileScreen());
    const [compact, setCompact] = useState<boolean>(detectCompactMobileScreen);
    const [hudHidden, setHudHidden] = useState<boolean>(false);
    const [menuOpen, setMenuOpen] = useState<boolean>(readOverlayBlocked);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const labelRef = useRef<HTMLDivElement | null>(null);
    const radar = useMemo(() => new KolmoRadar(spec), []);
    const activeSize = compact ? Math.min(size, 96) : size;

    useEffect(() => {
        if (typeof window === "undefined") return;
        const onResize = (): void => setCompact(detectCompactMobileScreen());
        const onToggleHud = (): void => setHudHidden((h) => !h);
        const onMenuState = (): void => setMenuOpen(readOverlayBlocked());
        onMenuState();
        window.addEventListener("resize", onResize);
        window.addEventListener("kolmo:toggle-hud", onToggleHud);
        window.addEventListener("kolmo:menu-state", onMenuState);
        return () => {
            window.removeEventListener("resize", onResize);
            window.removeEventListener("kolmo:toggle-hud", onToggleHud);
            window.removeEventListener("kolmo:menu-state", onMenuState);
        };
    }, []);

    useEffect(() => {
        if (spec) radar.setSpec(spec);
    }, [radar, spec]);

    useEffect(() => {
        if (collapsed || hudHidden || menuOpen) return;
        let frame = 0;
        const paint = (): void => {
            const canvas = canvasRef.current;
            const ctx = canvas?.getContext("2d");
            if (canvas && ctx) {
                const dpr = Math.min(2, window.devicePixelRatio || 1);
                const w = Math.round(activeSize * dpr);
                if (canvas.width !== w || canvas.height !== w) {
                    canvas.width = w;
                    canvas.height = w;
                }
                radar.sample(world);

                const half = w * 0.5;
                const pad = 6 * dpr;
                const rad = half - pad;

                ctx.clearRect(0, 0, w, w);
                ctx.save();
                ctx.beginPath();
                ctx.arc(half, half, rad, 0, Math.PI * 2);
                ctx.fillStyle = "rgba(16, 20, 26, 0.9)";
                ctx.fill();
                ctx.clip();

                ctx.strokeStyle = "rgba(148, 163, 184, 0.14)";
                ctx.lineWidth = Math.max(1, dpr);
                ctx.beginPath();
                ctx.arc(half, half, rad * 0.5, 0, Math.PI * 2);
                ctx.moveTo(half - rad, half);
                ctx.lineTo(half + rad, half);
                ctx.moveTo(half, half - rad);
                ctx.lineTo(half, half + rad);
                ctx.stroke();

                if (radar.roadSegmentCount > 0) {
                    const segs = radar.roadSegments;
                    ctx.lineCap = "round";
                    for (let i = 0; i < radar.roadSegmentCount; i++) {
                        const o = i * 5;
                        ctx.strokeStyle = "rgba(148, 163, 184, 0.42)";
                        ctx.lineWidth = Math.max(2.5 * dpr, segs[o + 4]! * 2 * rad);
                        ctx.beginPath();
                        ctx.moveTo(half + segs[o]! * rad, half - segs[o + 1]! * rad);
                        ctx.lineTo(half + segs[o + 2]! * rad, half - segs[o + 3]! * rad);
                        ctx.stroke();
                    }
                }

                if (radar.footprintCount > 0) {
                    const fps = radar.footprintQuads;
                    ctx.fillStyle = "rgba(226, 214, 195, 0.55)";
                    for (let i = 0; i < radar.footprintCount; i++) {
                        const o = i * 5;
                        const rw = Math.max(2 * dpr, fps[o + 2]! * 2 * rad);
                        const rh = Math.max(2 * dpr, fps[o + 3]! * 2 * rad);
                        ctx.save();
                        ctx.translate(half + fps[o]! * rad, half - fps[o + 1]! * rad);
                        ctx.rotate(-fps[o + 4]!);
                        ctx.fillRect(-rw * 0.5, -rh * 0.5, rw, rh);
                        ctx.restore();
                    }
                }

                for (let i = radar.blipCount - 1; i >= 0; i--) {
                    const kind = radar.blipKinds[i]!;
                    const bx = half + radar.blipU[i]! * rad;
                    const by = half - radar.blipV[i]! * rad;
                    const yaw = radar.blipYaw[i]!;
                    if (kind === RADAR_BLIP_SELF) {
                        ctx.save();
                        ctx.translate(bx, by);
                        ctx.rotate(-yaw);
                        ctx.fillStyle = "#38bdf8";
                        ctx.beginPath();
                        ctx.moveTo(0, -6 * dpr);
                        ctx.lineTo(4.5 * dpr, 4.5 * dpr);
                        ctx.lineTo(0, 2 * dpr);
                        ctx.lineTo(-4.5 * dpr, 4.5 * dpr);
                        ctx.closePath();
                        ctx.fill();
                        ctx.restore();
                    } else if (kind === RADAR_BLIP_VEHICLE) {
                        ctx.save();
                        ctx.translate(bx, by);
                        ctx.rotate(-yaw);
                        ctx.fillStyle = "#f59e0b";
                        ctx.fillRect(-3 * dpr, -4.5 * dpr, 6 * dpr, 9 * dpr);
                        ctx.restore();
                    } else {
                        ctx.fillStyle = kind === RADAR_BLIP_PROP_DYNAMIC ? "#a7f3d0" : "#94a3b8";
                        ctx.beginPath();
                        ctx.arc(bx, by, 2.4 * dpr, 0, Math.PI * 2);
                        ctx.fill();
                    }
                }

                ctx.restore();

                ctx.strokeStyle = "rgba(148, 163, 184, 0.34)";
                ctx.lineWidth = Math.max(1, dpr);
                ctx.beginPath();
                ctx.arc(half, half, rad, 0, Math.PI * 2);
                ctx.stroke();

                if (labelRef.current) {
                    const hdg = ((Math.round(((-radar.headingRad * 180) / Math.PI) % 360) + 360) % 360)
                        .toString()
                        .padStart(3, "0");
                    labelRef.current.textContent = `${Math.round(radar.range)}m · ${hdg}°`;
                }
            }
            frame = window.requestAnimationFrame(paint);
        };
        frame = window.requestAnimationFrame(paint);
        return () => window.cancelAnimationFrame(frame);
    }, [radar, activeSize, world, collapsed, hudHidden, menuOpen]);

    if (hudHidden || menuOpen) return null;

    return (
        <div
            data-kolmo-hud="true"
            aria-label="Radar"
            role="group"
            style={{
                position: "fixed",
                right: compact ? "auto" : "max(12px, env(safe-area-inset-right))",
                left: compact ? "max(12px, env(safe-area-inset-left))" : "auto",
                top: compact
                    ? "calc(max(10px, env(safe-area-inset-top)) + var(--kolmo-header-offset, 0px) + 4px)"
                    : "auto",
                bottom: compact ? "auto" : "max(12px, env(safe-area-inset-bottom))",
                zIndex: 125,
                display: "flex",
                flexDirection: "column",
                alignItems: compact ? "flex-start" : "center",
                gap: 4,
                pointerEvents: "auto",
                touchAction: "manipulation",
            }}
        >
            {collapsed ? (
                <button
                    type="button"
                    onClick={() => setCollapsed(false)}
                    style={{
                        minHeight: 36,
                        minWidth: 56,
                        padding: "6px 12px",
                        borderRadius: 8,
                        border: "1px solid rgba(148, 163, 184, 0.35)",
                        background: "rgba(10, 14, 20, 0.78)",
                        color: "#38bdf8",
                        font: "650 11px/1.2 system-ui, -apple-system, sans-serif",
                        cursor: "pointer",
                    }}
                >
                    Map ▾
                </button>
            ) : (
                <>
                    <div style={{ position: "relative" }}>
                        <canvas
                            ref={canvasRef}
                            aria-hidden="true"
                            style={{ width: activeSize, height: activeSize, display: "block" }}
                        />
                        <button
                            type="button"
                            aria-label="Hide radar"
                            onClick={() => setCollapsed(true)}
                            style={{
                                position: "absolute",
                                top: -6,
                                right: -6,
                                width: 36,
                                height: 36,
                                display: "grid",
                                placeItems: "center",
                                borderRadius: "50%",
                                border: "1px solid rgba(148, 163, 184, 0.38)",
                                background: "rgba(10, 14, 20, 0.88)",
                                color: "#cbd5e1",
                                font: "700 13px/1 ui-monospace, monospace",
                                cursor: "pointer",
                                padding: 0,
                            }}
                        >
                            ✕
                        </button>
                    </div>
                    <div
                        ref={labelRef}
                        style={{
                            padding: "2px 7px",
                            borderRadius: 2,
                            border: "1px solid oklch(27% 0.010 265)",
                            background: "oklch(16.5% 0.008 265 / 0.92)",
                            color: "oklch(94% 0.008 85)",
                            font: "600 10px/1.3 ui-monospace, SFMono-Regular, Menlo, monospace",
                            fontVariantNumeric: "tabular-nums",
                            pointerEvents: "none",
                        }}
                    />
                </>
            )}
        </div>
    );
}
