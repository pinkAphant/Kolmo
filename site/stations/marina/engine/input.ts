import { dispatchMarinaCommand } from "./telemetry.js";

export interface DriveInput {
  throttle: number;
  steer: number;
  boost: boolean;
  brake: boolean;
}

export const driveInput: DriveInput = { throttle: 0, steer: 0, boost: false, brake: false };
const held = new Set<string>();
const driveCodes = new Set(["KeyW", "KeyA", "KeyS", "KeyD", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "ShiftLeft", "ShiftRight", "Space"]);

export function readDriveInput(codes: ReadonlySet<string>): DriveInput {
  return {
    throttle: Number(codes.has("KeyW") || codes.has("ArrowUp")) - Number(codes.has("KeyS") || codes.has("ArrowDown")),
    steer: Number(codes.has("KeyA") || codes.has("ArrowLeft")) - Number(codes.has("KeyD") || codes.has("ArrowRight")),
    boost: codes.has("ShiftLeft") || codes.has("ShiftRight"),
    brake: codes.has("Space"),
  };
}

function update(): void {
  Object.assign(driveInput, readDriveInput(held));
}

const editableTags = new Set(["INPUT", "TEXTAREA", "SELECT"]);

export function shouldIgnoreKeyboardEvent(event: Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "altKey" | "target">): boolean {
  if (event.metaKey || event.ctrlKey || event.altKey) return true;
  const target = event.target as { tagName?: string; isContentEditable?: boolean } | null;
  if (!target) return false;
  return Boolean(target.isContentEditable) || (typeof target.tagName === "string" && editableTags.has(target.tagName.toUpperCase()));
}

export function installDriveControls(): () => void {
  const down = (event: KeyboardEvent) => {
    if (shouldIgnoreKeyboardEvent(event)) return;
    if (driveCodes.has(event.code)) {
      event.preventDefault();
      held.add(event.code);
      update();
    }
    if (!event.repeat && event.code === "KeyR") dispatchMarinaCommand("reset");
    if (!event.repeat && event.code === "KeyE") dispatchMarinaCommand("interact");
    if (!event.repeat && event.code === "KeyC") dispatchMarinaCommand("align-camera");
  };
  const up = (event: KeyboardEvent) => {
    if (!held.delete(event.code)) return;
    update();
  };
  const clear = () => {
    if (held.size === 0) return;
    held.clear();
    update();
  };
  const visibility = () => {
    if (document.hidden) clear();
  };
  window.addEventListener("keydown", down);
  window.addEventListener("keyup", up);
  window.addEventListener("blur", clear);
  document.addEventListener("visibilitychange", visibility);
  return () => {
    window.removeEventListener("keydown", down);
    window.removeEventListener("keyup", up);
    window.removeEventListener("blur", clear);
    document.removeEventListener("visibilitychange", visibility);
    held.clear();
    update();
  };
}
