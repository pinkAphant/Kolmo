import type * as THREE from "three";

export type ScreenDisplayTech = "rgb-crt" | "rgb-lcd" | "vfd" | "led-marquee" | "mono-lcd";

/**
 * Reads `[widthM, heightM]` from a stamped `Socket_Screen` node inside a loaded `KhrAssetBundle` or `THREE.Object3D`.
 */
export function readScreenSocketSizeM(
    scene: THREE.Object3D,
    socketName = "Socket_Screen",
): [number, number] | null {
    const node = scene.getObjectByName(socketName);
    const raw = node?.userData?.screenSizeM;
    if (
        Array.isArray(raw) &&
        raw.length >= 2 &&
        typeof raw[0] === "number" &&
        typeof raw[1] === "number" &&
        raw[0] > 0 &&
        raw[1] > 0
    ) {
        return [raw[0], raw[1]];
    }
    return null;
}

/**
 * Reads the authored `ScreenDisplayTech` hint from a stamped `Socket_Screen` node, if present.
 */
export function readScreenSocketTech(
    scene: THREE.Object3D,
    socketName = "Socket_Screen",
): ScreenDisplayTech | null {
    const node = scene.getObjectByName(socketName);
    const raw = node?.userData?.screenTech;
    if (
        raw === "rgb-crt" ||
        raw === "rgb-lcd" ||
        raw === "vfd" ||
        raw === "led-marquee" ||
        raw === "mono-lcd"
    ) {
        return raw;
    }
    return null;
}
