import React, { useEffect, useRef } from "react";
import { SITE_MODES, getSiteModeMeta, type TemplateId } from "./modeState.ts";

export interface KolmoTitleOverlayProps {
  readonly open: boolean;
  readonly isPauseMenu: boolean;
  readonly activeView: TemplateId;
  readonly onSelectView: (view: TemplateId) => void;
  readonly onStart: (view?: TemplateId) => void;
  readonly onOpenStudio: (tab: "catalog" | "import" | "tools" | "person") => void;
}

const INTERACTIVE_TAGS = new Set(["BUTTON", "A", "INPUT", "TEXTAREA", "SELECT"]);

function getFocusableElements(root: HTMLElement): HTMLElement[] {
  const selector =
    'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  return Array.from(root.querySelectorAll<HTMLElement>(selector)).filter(
    (el) => el.offsetParent !== null && !el.hasAttribute("aria-hidden"),
  );
}

/**
 * Minimal sandbox launcher over the live 3D diorama:
 * - Zero marketing copy or CLI clutter.
 * - Accessible modal dialog with initial focus, Tab focus trap, and roving radiogroup arrows.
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
  const dialogRef = useRef<HTMLDivElement>(null);
  const startBtnRef = useRef<HTMLButtonElement>(null);
  const radioRefs = useRef<Array<HTMLButtonElement | null>>([]);

  useEffect(() => {
    if (!open) return;
    startBtnRef.current?.focus();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const dialog = dialogRef.current;
      if (e.key === "Tab" && dialog) {
        const focusables = getFocusableElements(dialog);
        if (focusables.length > 0) {
          const first = focusables[0]!;
          const last = focusables[focusables.length - 1]!;
          const activeEl = document.activeElement as HTMLElement | null;
          if (e.shiftKey) {
            if (!activeEl || !dialog.contains(activeEl) || activeEl === first) {
              e.preventDefault();
              last.focus();
            }
          } else if (!activeEl || !dialog.contains(activeEl) || activeEl === last) {
            e.preventDefault();
            first.focus();
          }
        }
        return;
      }

      if (e.code === "Escape" && isPauseMenu) {
        e.preventDefault();
        onStart(activeView);
        return;
      }

      const activeTag = document.activeElement?.tagName ?? "";
      if (INTERACTIVE_TAGS.has(activeTag)) return;
      if (e.code === "Enter" || e.code === "Space") {
        e.preventDefault();
        onStart(activeView);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, isPauseMenu, activeView, onStart]);

  if (!open) return null;

  const activeMeta = getSiteModeMeta(activeView);

  const handleRadioKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
    let nextIdx: number | null = null;
    if (e.key === "ArrowDown" || e.key === "ArrowRight") {
      nextIdx = (idx + 1) % SITE_MODES.length;
    } else if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
      nextIdx = (idx - 1 + SITE_MODES.length) % SITE_MODES.length;
    } else if (e.key === "Home") {
      nextIdx = 0;
    } else if (e.key === "End") {
      nextIdx = SITE_MODES.length - 1;
    }
    if (nextIdx !== null) {
      e.preventDefault();
      const target = SITE_MODES[nextIdx]!;
      onSelectView(target.id);
      radioRefs.current[nextIdx]?.focus();
    }
  };

  return (
    <div
      ref={dialogRef}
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
          {SITE_MODES.map((m, idx) => {
            const selected = activeView === m.id;
            return (
              <button
                key={m.id}
                ref={(el) => {
                  radioRefs.current[idx] = el;
                }}
                type="button"
                role="radio"
                tabIndex={selected ? 0 : -1}
                aria-checked={selected}
                onClick={() => onSelectView(m.id)}
                onDoubleClick={() => onStart(m.id)}
                onKeyDown={(e) => handleRadioKeyDown(e, idx)}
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
            ref={startBtnRef}
            type="button"
            data-start="true"
            onClick={(e) => {
              if (e.detail !== 0) e.currentTarget.blur();
              onStart(activeView);
            }}
            className="kolmo-primary-cta"
          >
            {isPauseMenu ? `Resume · ${activeMeta.shortLabel}` : `Play · ${activeMeta.shortLabel}`}
          </button>

          {activeMeta.supportsToolgun && (
            <>
              <button
                type="button"
                onClick={(e) => {
                  if (e.detail !== 0) e.currentTarget.blur();
                  onOpenStudio("catalog");
                }}
                className="kolmo-secondary-cta"
              >
                Studio
              </button>

              <button
                type="button"
                onClick={(e) => {
                  if (e.detail !== 0) e.currentTarget.blur();
                  onOpenStudio("import");
                }}
                className="kolmo-secondary-cta kolmo-gate-cta"
              >
                Import .glb
              </button>
            </>
          )}
        </div>
      </div>

      <div className="kolmo-launcher-footer">
        <span className="kolmo-desktop-only">{activeMeta.controlsHint}</span>
        <span className="kolmo-footer-links">
          <a href="/wheel-lab.html">Wheel Lab</a>
          <a href="https://github.com/pinkAphant/Kolmo" target="_blank" rel="noreferrer">
            GitHub ↗
          </a>
        </span>
      </div>
    </div>
  );
}
