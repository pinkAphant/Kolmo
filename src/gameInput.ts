import { useButtonStore, useJoystickStore } from "@pinkaphant/ecctrl/input";
import { isDriverShortcut } from "./driverKeys.ts";
import type { KolmoDriverKeys } from "./ecs/traits.ts";

const DEFAULT_KEY_BINDINGS: Readonly<Record<string, string>> = {
    "vehicle.throttle": "KeyW",
    "vehicle.reverse": "KeyS",
    "vehicle.steerLeft": "KeyA",
    "vehicle.steerRight": "KeyD",
    "vehicle.windowsDown": "KeyJ",
    "vehicle.windowsUp": "KeyK",
    "vehicle.camera": "KeyV",
    "vehicle.exit": "KeyE",
    "vehicle.reset": "KeyR",
    "foot.board": "KeyE",
    "foot.use": "KeyF",
    "foot.jump": "Space",
    "foot.run": "ShiftLeft",
    "foot.cycleMode": "KeyZ",
    "foot.crouch": "ControlLeft",
    "flight.collectiveDown": "ControlLeft",
};

export function typingTarget(): boolean {
    if (typeof document === "undefined") return false;
    const node = document.activeElement;
    if (!node) return false;
    const tag = node.tagName;
    if (tag === "BUTTON") return !node.closest("[data-kolmo-hud]");
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (node instanceof HTMLElement && node.isContentEditable);
}

const neutral = {
    forward: false, backward: false, leftward: false, rightward: false,
    jump: false, run: false, brake: false, interact: false, flip: false,
    toggleView: false, toggleLights: false, yawLeft: false, yawRight: false, descend: false,
} satisfies KolmoDriverKeys;
const released = { x: 0, y: 0, jump: false, interact: false, brake: false, run: false };

// The keyboard, gamepad and ecctrl stores are physical devices shared by the page.
// Only their owner may sample them. Commands and queued events belong to one Game.
const connected = new Set<GameInput>();
let active: GameInput | undefined;

export class GameInput {
    private host: HTMLElement | null = null;
    private readonly pressed = new Set<string>();
    private readonly taps = new Set<string>();
    private readonly keys: KolmoDriverKeys = { ...neutral };
    private readonly touch = { ...released };
    private readonly look = { x: 0, y: 0 };

    get hasDevices(): boolean {
        return active === this && !typingTarget() && document.documentElement.dataset.kolmoMenuOpen !== "true";
    }

    private readonly reset = () => {
        this.pressed.clear();
        this.taps.clear();
        this.resetTouch();
        this.clearLook();
        if (active === this) {
            const sticks = useJoystickStore.getState();
            for (const id of ["default", "left", "right"]) sticks.resetJoystick(id);
            useButtonStore.getState().resetAllButtons();
        }
    };

    owns(node: Element): boolean {
        return !!this.host?.contains(node);
    }

    bind(host: HTMLElement): () => void {
        this.host = host;
        const activate = () => {
            if (active === this) return;
            active?.reset();
            active = this;
        };
        const down = (event: KeyboardEvent) => {
            if (!this.hasDevices || isDriverShortcut(event)) return;
            const code = event.code;
            if (event.repeat && !this.pressed.has(code)) return;
            const bindings = DEFAULT_KEY_BINDINGS;
            if (!event.repeat && (code === bindings["vehicle.windowsDown"] || code === bindings["vehicle.windowsUp"])) {
                // A press and release can both land between two simulation steps.
                this.taps.delete(bindings["vehicle.windowsDown"]);
                this.taps.delete(bindings["vehicle.windowsUp"]);
                this.taps.add(code);
            }
            const isView = code === bindings["vehicle.camera"] || code === "KeyV";
            const isInteract =
                code === bindings["foot.board"] ||
                code === bindings["foot.use"] ||
                code === bindings["vehicle.exit"] ||
                code === "KeyF" ||
                code === "KeyE";
            if (!event.repeat && (code === "KeyL" || isView || isInteract))
                this.taps.add(code === bindings["vehicle.camera"] ? "KeyV" : isInteract ? "KeyF" : code);
            if (code === "Space" || code === bindings["foot.jump"] || code.startsWith("Arrow"))
                event.preventDefault();
            this.pressed.add(code);
        };
        const up = (event: KeyboardEvent) => this.pressed.delete(event.code);
        connected.add(this);
        active ??= this;
        host.addEventListener("pointerdown", activate, true);
        host.addEventListener("focusin", activate);
        window.addEventListener("keydown", down);
        window.addEventListener("keyup", up);
        window.addEventListener("blur", this.reset);
        return () => {
            host.removeEventListener("pointerdown", activate, true);
            host.removeEventListener("focusin", activate);
            window.removeEventListener("keydown", down);
            window.removeEventListener("keyup", up);
            window.removeEventListener("blur", this.reset);
            this.reset();
            this.host = null;
            connected.delete(this);
            if (active === this) active = connected.values().next().value;
        };
    }

    setTouchAxes = (patch: Partial<typeof released>): void => {
        Object.assign(this.touch, patch);
    };

    resetTouch = (): void => {
        Object.assign(this.touch, released);
    };

    pushLook = (dx: number, dy: number): void => {
        this.look.x += dx;
        this.look.y += dy;
    };

    clearLook(): void {
        this.look.x = this.look.y = 0;
    }

    get touchAxes(): Readonly<{ x: number; y: number }> {
        return this.touch;
    }

    get pendingLook(): Readonly<typeof this.look> {
        return this.look;
    }

    consumeWindowTarget(): 0 | 1 | undefined {
        if (this.taps.delete(DEFAULT_KEY_BINDINGS["vehicle.windowsDown"])) return 1;
        if (this.taps.delete(DEFAULT_KEY_BINDINGS["vehicle.windowsUp"])) return 0;
    }

    consumeTap(action: "interact" | "view" | "lights"): boolean {
        if (action === "view") return this.taps.delete("KeyV");
        if (action === "lights") return this.taps.delete("KeyL");
        const e = this.taps.delete("KeyE");
        return this.taps.delete("KeyF") || e;
    }

    readKeys = (): KolmoDriverKeys => {
        if (!this.hasDevices && this !== standalone) {
            this.taps.clear();
            return Object.assign(this.keys, neutral);
        }
        const { keys, pressed, touch } = this;
        const buttons = useButtonStore.getState().buttons;
        const bound = (actionId: string, fallback: string) => pressed.has(DEFAULT_KEY_BINDINGS[actionId] ?? fallback);
        // Keep ecctrl touch joysticks strictly on the analog joystickL/joystickR path (RT-05 / RT-06).
        keys.forward = bound("vehicle.throttle", "KeyW") || pressed.has("ArrowUp") || !!buttons.forward;
        keys.backward = bound("vehicle.reverse", "KeyS") || pressed.has("ArrowDown") || !!buttons.backward;
        keys.leftward = bound("vehicle.steerLeft", "KeyA") || pressed.has("ArrowLeft");
        keys.rightward = bound("vehicle.steerRight", "KeyD") || pressed.has("ArrowRight");
        keys.jump = bound("foot.jump", "Space") || touch.jump || !!buttons.jump;
        keys.run = bound("foot.run", "ShiftLeft") || pressed.has("ShiftRight") || touch.run || !!buttons.run;
        keys.brake = pressed.has("KeyC") || touch.brake || !!buttons.brake;
        keys.interact =
            bound("foot.board", "KeyE") ||
            bound("foot.use", "KeyF") ||
            bound("vehicle.exit", "KeyE") ||
            touch.interact ||
            !!buttons.interact;
        keys.flip = bound("vehicle.reset", "KeyR") || !!buttons.flip;
        keys.toggleView = bound("vehicle.camera", "KeyV") || !!buttons.view;
        keys.toggleLights = pressed.has("KeyL") || !!buttons.lights;
        keys.yawLeft = pressed.has("KeyQ");
        keys.yawRight = bound("foot.cycleMode", "KeyZ") || pressed.has("KeyZ");
        keys.descend = bound("foot.crouch", "ControlLeft") || bound("flight.collectiveDown", "ControlLeft") || pressed.has("ControlRight");
        return keys;
    };
}

// Keep the public readKeys() API usable outside a Canvas, including headless tests.
const standalone = new GameInput();
export function readKeys(): KolmoDriverKeys {
    return (active ?? standalone).readKeys();
}
