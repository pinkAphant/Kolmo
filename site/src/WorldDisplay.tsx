import { PerspectiveCamera } from "three";
import { useMemo } from "react";
import { useFrame } from "@react-three/fiber";
import { useStrictModeDispose } from "../../src/playContext.ts";
import { createRasterPass, type RasterMode } from "../../src/raster.ts";

export const displays: Record<RasterMode, string> = {
    auto: "Snap + ink · Auto",
    native: "Native",
    ink: "Ink · 1 px",
    snap: "Snap · 2×",
    "snap-ink": "Snap + ink · 2×",
};

export function initialDisplay(): RasterMode {
    const query = new URLSearchParams(location.search).get("display");
    if (query && Object.hasOwn(displays, query)) return query as RasterMode;
    try {
        const saved = localStorage.getItem("kolmo.display");
        if (saved && Object.hasOwn(displays, saved)) return saved as RasterMode;
    } catch { /* Preferences can be disabled. */ }
    return "auto";
}

export function WorldDisplay({ mode }: { mode: RasterMode }) {
    const pass = useMemo(() => createRasterPass(), []);
    useStrictModeDispose(pass, p => p.dispose());
    useFrame(({ gl, scene, camera }) => {
        if (camera instanceof PerspectiveCamera) pass.render(gl, scene, camera, mode);
        else gl.render(scene, camera);
    }, 1);
    return null;
}
