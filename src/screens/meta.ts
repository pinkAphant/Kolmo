import * as THREE from "three";
import type { KolmoSocketPose } from "../cad/bundle.ts";

export type ScreenDisplayTech = "rgb-crt" | "rgb-lcd" | "vfd" | "led-marquee" | "mono-lcd";

export interface ScreenSocketMetadata {
    readonly socketId: string;
    readonly screenSizeM: readonly [number, number];
    readonly screenAspect: number;
    readonly screenTech?: ScreenDisplayTech;
}

/**
 * Stamps a canonical `[1, 1, 1]` `Socket_Screen` (or indexed `Socket_Screen_0`, etc.) node onto `parent`
 * with `userData.screenSizeM = [widthM, heightM]`, `userData.screenAspect`, and optional `userData.screenTech`.
 */
export function attachScreenSocketNode(
    parent: THREE.Object3D,
    position: readonly [number, number, number],
    quaternion: readonly [number, number, number, number],
    screenSizeM: readonly [number, number],
    socketName = "Socket_Screen",
    screenTech?: ScreenDisplayTech,
): { node: THREE.Object3D; pose: KolmoSocketPose; metadata: ScreenSocketMetadata } {
    const existing = parent.getObjectByName(socketName);
    if (existing && existing.parent) {
        existing.parent.remove(existing);
    }

    const w = Math.max(0.004, Math.round(screenSizeM[0] * 10000) / 10000);
    const h = Math.max(0.004, Math.round(screenSizeM[1] * 10000) / 10000);
    const aspect = Math.round((w / h) * 10000) / 10000;

    const node = new THREE.Object3D();
    node.name = socketName;
    node.position.set(position[0], position[1], position[2]);
    node.quaternion.set(quaternion[0], quaternion[1], quaternion[2], quaternion[3]).normalize();
    node.scale.set(1, 1, 1);

    const metadata: ScreenSocketMetadata = {
        socketId: socketName,
        screenSizeM: [w, h],
        screenAspect: aspect,
        ...(screenTech ? { screenTech } : {}),
    };
    node.userData = {
        ...node.userData,
        socketId: socketName,
        screenSizeM: [w, h],
        screenAspect: aspect,
        ...(screenTech ? { screenTech } : {}),
    };
    parent.add(node);

    const pose: KolmoSocketPose = {
        name: socketName,
        parentPartName: parent.name || null,
        position: [node.position.x, node.position.y, node.position.z],
        quaternion: [node.quaternion.x, node.quaternion.y, node.quaternion.z, node.quaternion.w],
    };
    return { node, pose, metadata };
}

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
