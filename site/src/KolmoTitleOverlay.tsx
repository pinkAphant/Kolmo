import React, { useCallback, useEffect, useRef, useState } from "react";
import { SITE_MODES, getSiteModeMeta, type KolmoSiteModeMeta, type SiteModeId } from "./modeState.ts";
import { playPanelClack } from "./menuClack.ts";


export interface KolmoTitleOverlayProps {
  readonly open: boolean;
  readonly resumeView: SiteModeId | null;
  readonly activeView: SiteModeId;
  readonly onSelectView: (view: SiteModeId) => void;
  readonly onStart: (view?: SiteModeId) => void;
}

const INTERACTIVE_TAGS = new Set(["SUMMARY", "BUTTON", "A", "INPUT", "TEXTAREA", "SELECT"]);
const BREACH_ZOOM_MS = 230;

export type PanelMechanismKind = "door" | "panel";

export interface BreachTransitionState {
  readonly kind: PanelMechanismKind;
  readonly targetView: SiteModeId;
  readonly slotKey: string;
  /** Viewport normalized focal point (`0%..100%`) of the opened door or busted panel aperture */
  readonly originXPct: number;
  readonly originYPct: number;
}

export function getModeMechanism(id: SiteModeId): PanelMechanismKind {
  return id === "arcade" ? "door" : "panel";
}

function getFocusableElements(root: HTMLElement): HTMLElement[] {
  const selector =
    'summary, a[href], button:not([disabled]):not([tabindex="-1"]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  return Array.from(root.querySelectorAll<HTMLElement>(selector)).filter(
    (el) => el.offsetParent !== null && !el.hasAttribute("aria-hidden"),
  );
}

function formatPrimaryDoorLabel(meta: KolmoSiteModeMeta, resumeView: SiteModeId | null): string {
  return meta.id === resumeView ? "Resume" : meta.primaryCta;
}

function computeElementAperturePct(el: HTMLElement | null): { x: number; y: number } {
  if (!el || typeof window === "undefined") {
    return { x: 22, y: 52 };
  }
  const rect = el.getBoundingClientRect();
  const vw = Math.max(1, window.innerWidth);
  const vh = Math.max(1, window.innerHeight);
  if (rect.width <= 0 || rect.height <= 0) {
    return { x: 22, y: 52 };
  }
  const cx = Math.max(4, Math.min(96, ((rect.left + rect.width * 0.5) / vw) * 100));
  const cy = Math.max(4, Math.min(96, ((rect.top + rect.height * 0.5) / vh) * 100));
  return { x: Number(cx.toFixed(2)), y: Number(cy.toFixed(2)) };
}

function BaySchematicGlyph({ id }: { readonly id: SiteModeId }): React.JSX.Element {
  switch (id) {
    case "arcade":
      return (
        <svg viewBox="0 0 24 16" className="kolmo-rail-glyph" aria-hidden="true">
          <path d="M3 3l4-2 5 4 5-4 4 2-5 5 5 5-4 2-5-4-5 4-4-2 5-5Z" fill="none" stroke="currentColor" strokeWidth="1.4" />
        </svg>
      );
  }
}

export function KolmoTitleOverlay({
  open,
  resumeView,
  activeView,
  onSelectView,
  onStart,
}: KolmoTitleOverlayProps): React.JSX.Element | null {
  const dialogRef = useRef<HTMLDivElement>(null);
  const startBtnRef = useRef<HTMLButtonElement>(null);
  const radioRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const breachTimerRef = useRef<number | null>(null);
  const [breach, setBreach] = useState<BreachTransitionState | null>(null);

  useEffect(() => {
    if (!open) {
      if (breachTimerRef.current !== null) {
        window.clearTimeout(breachTimerRef.current);
        breachTimerRef.current = null;
      }
      setBreach(null);
      return;
    }
    startBtnRef.current?.focus();
  }, [open]);

  useEffect(() => {
    return () => {
      if (breachTimerRef.current !== null) {
        window.clearTimeout(breachTimerRef.current);
        breachTimerRef.current = null;
      }
    };
  }, []);

  const launchThroughAperture = useCallback(
    (
      sourceEl: HTMLElement | null,
      slotKey: string,
      kind: PanelMechanismKind,
      targetView: SiteModeId,
      index: number,
      commit: () => void,
    ) => {
      if (breachTimerRef.current !== null) return;
      playPanelClack(kind === "door" ? "door" : "bust", index);

      const prefersInstant =
        typeof window === "undefined" ||
        typeof window.matchMedia === "function" &&
          window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
        Boolean(typeof navigator !== "undefined" && navigator.webdriver);

      if (prefersInstant) {
        commit();
        return;
      }

      const { x, y } = computeElementAperturePct(sourceEl);
      setBreach({
        kind,
        targetView,
        slotKey,
        originXPct: x,
        originYPct: y,
      });

      breachTimerRef.current = window.setTimeout(() => {
        breachTimerRef.current = null;
        setBreach(null);
        commit();
      }, BREACH_ZOOM_MS);
    },
    [],
  );

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (breachTimerRef.current !== null) return;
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

      if (e.code === "Escape" && resumeView && !e.repeat) {
        e.preventDefault();
        playPanelClack("latch");
        onStart(resumeView);
        return;
      }

      if (!e.metaKey && !e.ctrlKey && !e.altKey && e.code.startsWith("Digit")) {
        const digit = Number(e.code.slice(5));
        if (digit >= 1 && digit <= SITE_MODES.length) {
          const target = SITE_MODES[digit - 1]!;
          e.preventDefault();
          playPanelClack("clack", digit - 1);
          onSelectView(target.id);
          radioRefs.current[digit - 1]?.focus();
          return;
        }
      }

      const activeTag = document.activeElement?.tagName ?? "";
      if (INTERACTIVE_TAGS.has(activeTag)) return;
      if (e.code === "Enter" || e.code === "Space") {
        e.preventDefault();
        const activeIdx = Math.max(0, SITE_MODES.findIndex((m) => m.id === activeView));
        launchThroughAperture(
          startBtnRef.current,
          "primary-door",
          "door",
          activeView,
          activeIdx,
          () => onStart(activeView),
        );
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, resumeView, activeView, onSelectView, onStart, launchThroughAperture]);

  if (!open) return null;

  const activeIdx = Math.max(
    0,
    SITE_MODES.findIndex((m) => m.id === activeView),
  );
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
      playPanelClack("clack", nextIdx);
      onSelectView(target.id);
      radioRefs.current[nextIdx]?.focus();
    }
  };

  const breachStyle = breach
    ? ({
        "--kolmo-breach-x": `${breach.originXPct}%`,
        "--kolmo-breach-y": `${breach.originYPct}%`,
      } as React.CSSProperties)
    : undefined;

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label="Kolmo Main Menu"
      data-breaching={breach ? breach.kind : undefined}
      style={breachStyle}
      className="kolmo-launcher-scrim"
    >
      <div className="kolmo-launcher-column">
        <div className="kolmo-chassis-manifold">
          <div className="kolmo-nameplate">
            <div className="kolmo-nameplate-top">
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
                  fontFamily="'Plus Jakarta Sans', system-ui, sans-serif"
                  fontWeight="800"
                  fontSize="52"
                  letterSpacing="5"
                >
                  KOLMO
                </text>
              </svg>
              {resumeView && resumeView !== activeView && (
                <button type="button" className="kolmo-resume-btn" onClick={() => onStart(resumeView)}>
                  Resume {getSiteModeMeta(resumeView).shortLabel}
                </button>
              )}
            </div>

            <div className="kolmo-text-stack kolmo-tagline-stack" aria-live="polite">
              {SITE_MODES.map((m) => {
                const isCurrent = m.id === activeView;
                return (
                  <p
                    key={m.id}
                    data-active={isCurrent ? "true" : "false"}
                    aria-hidden={isCurrent ? undefined : true}
                    className="kolmo-launcher-tagline"
                  >
                    {m.tagline}.
                  </p>
                );
              })}
            </div>
          </div>

          <div
            role="radiogroup"
            aria-label="Select world"
            className="kolmo-rail-stack"
          >
            {SITE_MODES.map((m, idx) => {
              const selected = activeView === m.id;
              const mech = getModeMechanism(m.id);
              const slotKey = `rail-${m.id}`;
              const isSlotBreaching = breach?.slotKey === slotKey;
              return (
                <div
                  key={m.id}
                  data-slot-open={isSlotBreaching ? mech : undefined}
                  className="kolmo-rail-aperture"
                >
                  <button
                    ref={(el) => {
                      radioRefs.current[idx] = el;
                    }}
                    type="button"
                    role="radio"
                    tabIndex={selected ? 0 : -1}
                    aria-checked={selected}
                    data-mech={mech}
                    data-breach-piece={isSlotBreaching ? mech : undefined}
                    onClick={(e) => {
                      const btn = e.currentTarget;
                      if (e.detail !== 0) btn.blur();
                      if (!selected) {
                        playPanelClack("clack", idx);
                        onSelectView(m.id);
                      } else {
                        launchThroughAperture(btn, slotKey, mech, m.id, idx, () => onStart(m.id));
                      }
                    }}
                    onKeyDown={(e) => handleRadioKeyDown(e, idx)}
                    className="kolmo-rail-plate"
                  >
                    <span className="kolmo-plate-hardware" aria-hidden="true" />
                    <BaySchematicGlyph id={m.id} />
                    <span className="kolmo-rail-title">{m.label}</span>
                  </button>
                </div>
              );
            })}
          </div>

          <div className="kolmo-action-manifold">
            <div
              data-slot-open={breach?.slotKey === "primary-door" ? "door" : undefined}
              className="kolmo-action-aperture kolmo-action-aperture-primary"
            >
              <button
                ref={startBtnRef}
                type="button"
                data-start="true"
                data-breach-piece={breach?.slotKey === "primary-door" ? "door" : undefined}
                aria-label={formatPrimaryDoorLabel(activeMeta, resumeView)}
                onClick={(e) => {
                  const btn = e.currentTarget;
                  if (e.detail !== 0) btn.blur();
                  launchThroughAperture(
                    btn,
                    "primary-door",
                    "door",
                    activeView,
                    activeIdx,
                    () => onStart(activeView),
                  );
                }}
                className="kolmo-door-primary"
              >
                <span className="kolmo-door-hinge-pins" aria-hidden="true" />
                <span className="kolmo-text-stack kolmo-cta-label-stack" aria-hidden="true">
                  {SITE_MODES.map((m) => (
                    <span
                      key={m.id}
                      data-active={m.id === activeView ? "true" : "false"}
                    >
                      {formatPrimaryDoorLabel(m, resumeView)}
                    </span>
                  ))}
                </span>
                <span className="kolmo-door-handle" aria-hidden="true">
                  ▸
                </span>
              </button>
            </div>
          </div>
        </div>
      </div>

      <footer className="kolmo-launcher-footer">
        <details className="kolmo-controls">
          <summary>Controls</summary>
          <div className="kolmo-text-stack">
            {SITE_MODES.map((m) => (
              <span key={m.id} data-active={m.id === activeView} aria-hidden={m.id !== activeView}>
                {m.controlsHint}
              </span>
            ))}
          </div>
        </details>
        <span className="kolmo-footer-links">
          <a href="/wheel-lab.html">Wheel Lab</a>
          <a href="https://github.com/pinkAphant/Kolmo" target="_blank" rel="noreferrer">
            GitHub ↗
          </a>
        </span>
      </footer>
    </div>
  );
}
