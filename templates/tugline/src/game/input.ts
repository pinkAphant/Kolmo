import type { DriveInput } from "./boat-control.js";

const AHEAD = new Set(["KeyW", "ArrowUp"]);
const ASTERN = new Set(["KeyS", "ArrowDown"]);
const STARBOARD = new Set(["KeyD", "ArrowRight"]);
const PORT = new Set(["KeyA", "ArrowLeft"]);

/** Which of the helm's controls are held, from the keyboard and from the on-screen buttons. */
export class Helm {
    private readonly keys = new Set<string>();
    private touchThrottle = 0;
    private touchSteer = 0;

    press(code: string): void {
        this.keys.add(code);
    }

    release(code: string): void {
        this.keys.delete(code);
    }

    /** On-screen controls: -1, 0 or +1 on each axis. */
    setTouch(throttle: number, steer: number): void {
        this.touchThrottle = throttle;
        this.touchSteer = steer;
    }

    /** Lets go of everything, e.g. when the window loses focus and the browser will never send the key-up. */
    releaseAll(): void {
        this.keys.clear();
        this.touchThrottle = 0;
        this.touchSteer = 0;
    }

    private axis(positive: ReadonlySet<string>, negative: ReadonlySet<string>): number {
        let v = 0;
        for (const k of this.keys) {
            if (positive.has(k)) v += 1;
            else if (negative.has(k)) v -= 1;
        }
        return v;
    }

    read(out: DriveInput = { throttle: 0, steer: 0 }): DriveInput {
        const clamp = (v: number): number => (v < -1 ? -1 : v > 1 ? 1 : v);
        out.throttle = clamp(this.axis(AHEAD, ASTERN) + this.touchThrottle);
        out.steer = clamp(this.axis(STARBOARD, PORT) + this.touchSteer);
        return out;
    }
}

/** Hooks a helm up to the window's keyboard events. Returns the function that unhooks it. */
export function attachKeyboard(helm: Helm, target: Window = window): () => void {
    const handled = new Set([...AHEAD, ...ASTERN, ...STARBOARD, ...PORT]);
    const down = (e: KeyboardEvent): void => {
        if (e.metaKey || e.ctrlKey || e.altKey) return;
        if (typeof document !== "undefined") {
            if (document.documentElement.dataset.kolmoMenuOpen === "true") return;
            const tag = document.activeElement?.tagName;
            if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
        }
        if (!handled.has(e.code)) return;
        e.preventDefault();
        helm.press(e.code);
    };
    const up = (e: KeyboardEvent): void => {
        if (!handled.has(e.code)) return;
        helm.release(e.code);
    };
    const blur = (): void => helm.releaseAll();
    target.addEventListener("keydown", down);
    target.addEventListener("keyup", up);
    target.addEventListener("blur", blur);
    return () => {
        target.removeEventListener("keydown", down);
        target.removeEventListener("keyup", up);
        target.removeEventListener("blur", blur);
    };
}
