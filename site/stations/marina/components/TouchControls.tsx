import { useEffect, useState, type CSSProperties } from "react";
import { Camera, DoorOpen, RotateCcw } from "lucide-react";
import { Joystick, VirtualButton } from "@pinkaphant/ecctrl/input";
import { dispatchMarinaCommand, type ControlMode } from "../engine/telemetry.js";

const JOYSTICK_WRAPPER_STYLE: CSSProperties = {
  position: "fixed",
  left: "max(14px, env(safe-area-inset-left))",
  bottom: "max(16px, env(safe-area-inset-bottom))",
  width: 112,
  height: 112,
  zIndex: 24,
  touchAction: "none",
  userSelect: "none",
};

const JOYSTICK_BASE_STYLE: CSSProperties = {
  width: 112,
  height: 112,
  borderRadius: "50%",
  background: "rgba(11, 21, 24, 0.88)",
  border: "1.5px solid rgba(114, 227, 230, 0.45)",
  boxShadow: "0 10px 26px rgba(3, 10, 12, 0.38)",
};

const JOYSTICK_KNOB_STYLE: CSSProperties = {
  width: 48,
  height: 48,
  borderRadius: "50%",
  background: "rgba(114, 227, 230, 0.3)",
  border: "1.5px solid #72e3e6",
};

const BOOST_WRAPPER_STYLE: CSSProperties = {
  position: "fixed",
  right: "max(14px, env(safe-area-inset-right))",
  bottom: "calc(max(16px, env(safe-area-inset-bottom)) + 64px)",
  width: 56,
  height: 56,
  zIndex: 24,
  touchAction: "none",
  userSelect: "none",
};

const BRAKE_WRAPPER_STYLE: CSSProperties = {
  position: "fixed",
  right: "max(14px, env(safe-area-inset-right))",
  bottom: "max(16px, env(safe-area-inset-bottom))",
  width: 56,
  height: 56,
  zIndex: 24,
  touchAction: "none",
  userSelect: "none",
};

const CAP_BOOST_STYLE: CSSProperties = {
  width: 56,
  height: 56,
  borderRadius: "50%",
  background: "rgba(11, 21, 24, 0.9)",
  border: "1.5px solid rgba(114, 227, 230, 0.62)",
  color: "#72e3e6",
  font: '700 9.5px/1 "JetBrains Mono", Consolas, monospace',
  letterSpacing: "0.06em",
};

const CAP_BRAKE_STYLE: CSSProperties = {
  width: 56,
  height: 56,
  borderRadius: "50%",
  background: "rgba(11, 21, 24, 0.9)",
  border: "1.5px solid rgba(240, 104, 62, 0.62)",
  color: "#f58c6c",
  font: '700 9.5px/1 "JetBrains Mono", Consolas, monospace',
  letterSpacing: "0.06em",
};

function isMobileOrTouch(): boolean {
  if (typeof window === "undefined") return false;
  return (
    window.matchMedia("(pointer: coarse)").matches ||
    window.matchMedia("(max-width: 768px)").matches ||
    navigator.maxTouchPoints > 0
  );
}

export function TouchControls({ mode, boardable }: { mode: ControlMode; boardable: boolean }) {
  const [visible, setVisible] = useState(isMobileOrTouch);

  useEffect(() => {
    const coarseMq = window.matchMedia("(pointer: coarse)");
    const narrowMq = window.matchMedia("(max-width: 768px)");
    const sync = () => setVisible(coarseMq.matches || narrowMq.matches || navigator.maxTouchPoints > 0);
    sync();
    coarseMq.addEventListener("change", sync);
    narrowMq.addEventListener("change", sync);
    return () => {
      coarseMq.removeEventListener("change", sync);
      narrowMq.removeEventListener("change", sync);
    };
  }, []);

  if (!visible) return null;

  const canInteract = boardable || mode !== "drive";
  const interactLabel = mode === "helm" ? "DECK" : mode === "deck" ? "HELM" : "BOARD";

  return (
    <div className="touch-controls-layer" role="group" aria-label="Mobile vessel controls">
      <Joystick
        id="default"
        joystickMaxRadius={42}
        joystickWrapperStyle={JOYSTICK_WRAPPER_STYLE}
        joystickBaseStyle={JOYSTICK_BASE_STYLE}
        joystickKnobStyle={JOYSTICK_KNOB_STYLE}
      />

      <div className="touch-action-rack">
        {canInteract && (
          <button
            type="button"
            className="touch-action-btn interact"
            aria-label={interactLabel === "BOARD" ? "Board vessel" : interactLabel === "HELM" ? "Take helm or exit" : "Leave helm to deck"}
            onClick={() => dispatchMarinaCommand("interact")}
          >
            <DoorOpen size={15} />
            <span>{interactLabel}</span>
          </button>
        )}
        <button
          type="button"
          className="touch-action-btn"
          aria-label="Align camera astern"
          onClick={() => dispatchMarinaCommand("align-camera")}
        >
          <Camera size={15} />
          <span>CAM</span>
        </button>
        <button
          type="button"
          className="touch-action-btn"
          aria-label="Reset vessel"
          onClick={() => dispatchMarinaCommand("reset")}
        >
          <RotateCcw size={15} />
          <span>RST</span>
        </button>
      </div>

      <VirtualButton
        id="boost"
        label={mode === "deck" ? "RUN" : "BOOST"}
        buttonWrapperStyle={BOOST_WRAPPER_STYLE}
        buttonCapStyle={CAP_BOOST_STYLE}
      />
      <VirtualButton
        id="brake"
        label={mode === "deck" ? "JUMP" : "BRAKE"}
        buttonWrapperStyle={BRAKE_WRAPPER_STYLE}
        buttonCapStyle={CAP_BRAKE_STYLE}
      />
    </div>
  );
}
