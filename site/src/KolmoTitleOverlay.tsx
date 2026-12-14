import React, { useEffect, useState } from "react";
import { SITE_MODES, getSiteModeMeta, type TemplateId } from "./modeState.ts";

export interface KolmoTitleOverlayProps {
  readonly open: boolean;
  readonly isPauseMenu: boolean;
  readonly activeView: TemplateId;
  readonly onSelectView: (view: TemplateId) => void;
  readonly onStart: (view?: TemplateId) => void;
}

/**
 * Asymmetric left-third Title & Mode Launcher overlay positioned over calm negative space
 * above the live 3D showcase. Uses a crisp dark gradient scrim (zero backdrop-blur)
 * so WebGL frames stay crisp and responsive.
 */
export function KolmoTitleOverlay({
  open,
  isPauseMenu,
  activeView,
  onSelectView,
  onStart,
}: KolmoTitleOverlayProps): React.JSX.Element | null {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setCopied(false);
  }, [activeView]);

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
      aria-label="Kolmo Launcher"
      className="kolmo-launcher-scrim"
    >
      <div className="kolmo-launcher-topbar">
        <span className="kolmo-launcher-kicker">
          3D Physics Engine · Vehicles · C12 Architecture · Worlds
        </span>
        {isPauseMenu && (
          <button
            type="button"
            onClick={() => onStart(activeView)}
            className="kolmo-resume-btn"
          >
            Resume [Esc]
          </button>
        )}
      </div>

      <div className="kolmo-launcher-column">
        <div className="kolmo-launcher-lockup">
          <svg
            viewBox="0 0 360 72"
            className="kolmo-launcher-logo"
            role="img"
            aria-label="KOLMO"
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
          <p className="kolmo-launcher-tagline">{activeMeta.tagline}.</p>
        </div>

        <div
          role="radiogroup"
          aria-label="Choose experience"
          className="kolmo-mode-grid"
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
                className="kolmo-mode-card"
              >
                <span className="kolmo-mode-card-title">
                  <span>{m.label}</span>
                  {selected && (
                    <span className="kolmo-mode-selected-tag">Active</span>
                  )}
                </span>
                <span className="kolmo-mode-card-desc">{m.tagline}</span>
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
            {isPauseMenu ? `Continue · ${activeMeta.label}` : activeMeta.primaryCta}
          </button>

          <a href="./wheel-lab.html" className="kolmo-secondary-cta">
            Open Wheel Lab
          </a>
        </div>

        <div className="kolmo-cli-strip">
          <code>{activeMeta.cliCmd}</code>
          <button
            type="button"
            className="kolmo-cli-copy"
            onClick={() => {
              void navigator.clipboard?.writeText(activeMeta.cliCmd);
              setCopied(true);
            }}
          >
            {copied ? "Copied" : "Copy"}
          </button>
        </div>
      </div>

      <div className="kolmo-launcher-footer">
        <span>{activeMeta.controlsHint}</span>
        <span className="kolmo-footer-links">
          <a href="https://github.com/pinkAphant/Kolmo" target="_blank" rel="noreferrer">
            GitHub ↗
          </a>
          <a href="https://www.npmjs.com/package/@pinkaphant/kolmo" target="_blank" rel="noreferrer">
            @pinkaphant/kolmo ↗
          </a>
        </span>
      </div>
    </div>
  );
}
