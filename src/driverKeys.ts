import type { KolmoDriverKeys } from "./ecs/traits.ts";

export const driverBindings: Record<string, keyof KolmoDriverKeys> = {
    KeyW: "forward", KeyA: "leftward", KeyS: "backward", KeyD: "rightward",
    Space: "jump", ShiftLeft: "run", KeyE: "interact", KeyF: "flip",
    KeyV: "toggleView", KeyL: "toggleLights", ControlLeft: "descend",
    KeyQ: "yawLeft", KeyZ: "yawRight", KeyX: "brake",
};

/** Browser shortcuts must not become movement; the bound Control key itself is an exception. */
export function applyDriverKey(keys: KolmoDriverKeys, event: KeyboardEvent) {
    const action = driverBindings[event.code];
    if (!action) return;
    const down = event.type === "keydown";
    if (down && (event.metaKey || event.altKey || (event.ctrlKey && event.code !== "ControlLeft") ||
        (typeof HTMLElement !== "undefined" && event.target instanceof HTMLElement &&
            event.target.closest("input,textarea,select,[contenteditable]")))) return;
    if (event.code === "Space") event.preventDefault();
    keys[action] = down;
}
