import React, { useEffect } from "react";
import { SITE_MODES, getSiteModeMeta, type TemplateId } from "./modeState.ts";

export interface KolmoTitleOverlayProps {
  readonly open: boolean;
  readonly isPauseMenu: boolean;
  readonly activeView: TemplateId;
  readonly onSelectView: (view: TemplateId) => void;
  readonly onStart: (view?: TemplateId) => void;
  readonly onOpenStudio: (tab: "catalog" | "import" | "tools" | "person") => void;
}

/**
 * Minimal sandbox launcher over the live 3D diorama:
 * - Zero marketing copy or CLI clutter.
 * - Clean map picker ("Map") where every map opens the same unified sandbox with live Toolgun & Studio.
 * - Fits 100dvh in both portrait and landscape with zero vertical scroll.
 */
export function KolmoTitleOverlay({
  open,
  isPauseMenu,
  activeView,
  onSelectView,
  onStart,
  onOpenStudio,
}: KolmoTitleOverlayProps): React.JSX.Element | null {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = document.activeElement?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.code === "Enter" || e.code === "Space") {
        e.preventDefault();
        onStart(activeView);
      } else if (e.code === "Escape" && isPauseMenu) {
        e.preventDefault();
        onStart(activeView);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, isPauseMenu, activeView, onStart]);

  if (!open) return null;

  const activeMeta = getSiteModeMeta(activeView);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Kolmo Main Menu"
      className="kolmo-launcher-scrim"
    >
      <div className="kolmo-launcher-topbar">
        <span className="kolmo-launcher-kicker">3D Physics Sandbox</span>
        {isPauseMenu && (
          <button
            type="button"
            onClick={() => onStart(activeView)}
            className="kolmo-resume-btn"
          >
            Resume
          </button>
        )}
      </div>

      <div className="kolmo-launcher-column">
        <div className="kolmo-launcher-lockup">
          <svg
            viewBox="0 0 360 72"
            className="kolmo-launcher-logo"
            role="img"
            aria-label="Kolmo"
          >
            <polygon
              points="4,10 48,10 60,36 48,62 4,62 16,36"
              fill="#f59e0b"
              stroke="#0b0f17"
              strokeWidth="2.5"
            />
            <polygon points="18,22 42,22 48,36 42,50 18,50 24,36" fill="#0b0f17" />
            <polygon points="27,29 38,29 41,36 38,43 27,43 30,36" fill="#38bdf8" />
            <text
              x="76"
              y="54"
              fill="#f8fafc"
              stroke="#0b0f17"
              strokeWidth="6"
              paintOrder="stroke fill"
              fontFamily="system-ui, -apple-system, sans-serif"
              fontWeight="800"
              fontSize="52"
              letterSpacing="5"
            >
              KOLMO
            </text>
          </svg>
        </div>

        <div className="kolmo-section-label">Map</div>

        <div
          role="radiogroup"
          aria-label="Select map"
          className="kolmo-mode-rail"
        >
          {SITE_MODES.map((m) => {
            const selected = activeView === m.id;
            return (
              <button
                key={m.id}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => onSelectView(m.id)}
                onDoubleClick={() => onStart(m.id)}
                className="kolmo-rail-item"
              >
                <span className="kolmo-rail-label">{m.label}</span>
                <span className="kolmo-rail-badge">{m.badge}</span>
              </button>
            );
          })}
        </div>

        <div className="kolmo-cta-row">
          <button
            type="button"
            data-start="true"
            onClick={(e) => {
              e.currentTarget.blur();
              onStart(activeView);
            }}
            className="kolmo-primary-cta"
          >
            {isPauseMenu ? `Resume · ${activeMeta.shortLabel}` : `Play · ${activeMeta.shortLabel}`}
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.currentTarget.blur();
              onOpenStudio("catalog");
            }}
            className="kolmo-secondary-cta"
          >
            Studio
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.currentTarget.blur();
              onOpenStudio("import");
            }}
            className="kolmo-secondary-cta kolmo-gate-cta"
          >
            Import .glb
          </button>
        </div>
      </div>

      <div className="kolmo-launcher-footer">
        <span className="kolmo-desktop-only">{activeMeta.controlsHint}</span>
        <span className="kolmo-footer-links">
          <a href="./wheel-lab.html">Wheel Lab</a>
          <a href="https://github.com/pinkAphant/Kolmo" target="_blank" rel="noreferrer">
            GitHub ↗
          </a>
        </span>
      </div>
    </div>
  );
}
