import React, { useCallback, useEffect, useRef, useState } from "react";
import { SITE_MODES, getSiteModeMeta, type KolmoSiteModeMeta, type TemplateId } from "./modeState.ts";
import { playPanelClack } from "./menuClack.ts";

export interface KolmoTitleOverlayProps {
  readonly open: boolean;
  readonly isPauseMenu: boolean;
  readonly activeView: TemplateId;
  readonly onSelectView: (view: TemplateId) => void;
  readonly onStart: (view?: TemplateId) => void;
  readonly onOpenStudio: (tab: "catalog" | "import" | "tools" | "person") => void;
}

const INTERACTIVE_TAGS = new Set(["BUTTON", "A", "INPUT", "TEXTAREA", "SELECT"]);
const BREACH_ZOOM_MS = 230;

export type PanelMechanismKind = "door" | "panel";

export interface BreachTransitionState {
  readonly kind: PanelMechanismKind;
  readonly targetView: TemplateId;
  readonly slotKey: string;
  /** Viewport normalized focal point (`0%..100%`) of the opened door or busted panel aperture */
  readonly originXPct: number;
  readonly originYPct: number;
}

/**
 * Classifies each world slot on the interlocking Rust left-rail as either a hinged Door
 * (swings open `rotateY(-84deg)` around its left hinge pin) or a riveted CAD Hull Panel
 * (shears its pins and busts outward in 3D space), exposing a clear aperture straight into
 * the live 3D diorama before the camera zooms through that exact spot.
 */
export function getModeMechanism(id: TemplateId): PanelMechanismKind {
  switch (id) {
    case "road":
    case "tugline":
    case "fps":
      return "door";
    case "longline":
    case "dust":
    case "demolition":
      return "panel";
  }
}

function getFocusableElements(root: HTMLElement): HTMLElement[] {
  const selector =
    'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
  return Array.from(root.querySelectorAll<HTMLElement>(selector)).filter(
    (el) => el.offsetParent !== null && !el.hasAttribute("aria-hidden"),
  );
}

function formatPrimaryDoorLabel(meta: KolmoSiteModeMeta, isPauseMenu: boolean): string {
  return isPauseMenu ? `Continue · ${meta.shortLabel}` : meta.primaryCta;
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

/**
 * CAD wireframe schematic glyphs matching `threejs-khr-garage` & `threejs-khr-flight`
 * technical elevation silhouettes — crisp 1.5px vector strokes, zero bloat.
 */
function BaySchematicGlyph({ id }: { readonly id: TemplateId }): React.JSX.Element {
  switch (id) {
    case "road":
      return (
        <svg viewBox="0 0 24 16" className="kolmo-rail-glyph" aria-hidden="true">
          <rect x="2" y="3" width="20" height="10" rx="5" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <rect x="5.5" y="5.8" width="13" height="4.4" rx="2.2" fill="none" stroke="currentColor" strokeWidth="1" opacity="0.55" />
          <circle cx="17.5" cy="3" r="1.6" fill="currentColor" />
        </svg>
      );
    case "longline":
      return (
        <svg viewBox="0 0 24 16" className="kolmo-rail-glyph" aria-hidden="true">
          <line x1="1.5" y1="5" x2="22.5" y2="5" stroke="currentColor" strokeWidth="1" opacity="0.5" />
          <path d="M3 14 L9.8 5 M21 14 L14.2 5" fill="none" stroke="currentColor" strokeWidth="1.5" />
          <line x1="12" y1="6.5" x2="12" y2="14" stroke="currentColor" strokeWidth="1.3" strokeDasharray="2 1.6" />
        </svg>
      );
    case "dust":
      return (
        <svg viewBox="0 0 24 16" className="kolmo-rail-glyph" aria-hidden="true">
          <path d="M3 10.5 L8.5 4.2 L13.5 7.8 L17 5.4 L21 10.5 Z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="miter" />
          <path d="M1.5 13.2 Q5 11.6 8.5 13.2 T15.5 13.2 T22.5 13.2" fill="none" stroke="currentColor" strokeWidth="1.3" />
        </svg>
      );
    case "tugline":
      return (
        <svg viewBox="0 0 24 16" className="kolmo-rail-glyph" aria-hidden="true">
          <path d="M3 10 L21 10 L18.5 13.5 L5 13.5 Z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="miter" />
          <path d="M8 10 L8 5.5 L14.5 5.5 L15.8 10" fill="none" stroke="currentColor" strokeWidth="1.4" />
          <line x1="11" y1="3" x2="11" y2="5.5" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      );
    case "demolition":
      return (
        <svg viewBox="0 0 24 16" className="kolmo-rail-glyph" aria-hidden="true">
          <path d="M3.5 11 L5.5 6 L14.5 6 L18.5 8.5 L20.5 11 Z" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="miter" />
          <circle cx="7.5" cy="12" r="2" fill="none" stroke="currentColor" strokeWidth="1.4" />
          <circle cx="16.8" cy="12" r="2" fill="none" stroke="currentColor" strokeWidth="1.4" />
          <line x1="1.2" y1="8.2" x2="4" y2="8.2" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      );
    case "fps":
      return (
        <svg viewBox="0 0 24 16" className="kolmo-rail-glyph" aria-hidden="true">
          <polygon points="7,2.5 17,2.5 21,8 17,13.5 7,13.5 3,8" fill="none" stroke="currentColor" strokeWidth="1.4" />
          <line x1="12" y1="4.5" x2="12" y2="11.5" stroke="currentColor" strokeWidth="1.2" />
          <line x1="8.5" y1="8" x2="15.5" y2="8" stroke="currentColor" strokeWidth="1.2" />
        </svg>
      );
  }
}

/**
 * Rust / Facepunch-inspired Asymmetric Left-Rail Main Menu with Interlocking CAD Panels & Doors:
 *
 * 1. Classic Left-Hand Vertical Stack (`kolmo-launcher-column`, `max-width: 416px`): leaves the entire
 *    center & right 70% of the live 3D WebGL diorama unobstructed.
 * 2. Click-Clack Interlocked Manifold: every world plate and action door shares flush 1px machined
 *    seams with zero gap between buttons. Clicking an unarmed plate latches it with a 2-stage
 *    click-clack detent; clicking an already-latched plate (or the primary Hangar Door / Studio /
 *    Gate panel) swings the hinged door open or busts the riveted panel right off its pins and
 *    zooms the camera straight through that open aperture into the 3D world!
 * 3. `0.000 px` Text Reflow Shift: single-cell CSS Grid overlay stacks (`kolmo-text-stack`) lock
 *    every dynamic string (tagline, primary door CTA, bottom controls strip) to the exact maximum
 *    bounding box across all 6 modes permanently.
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
  const studioBtnRef = useRef<HTMLButtonElement>(null);
  const gateBtnRef = useRef<HTMLButtonElement>(null);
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
      targetView: TemplateId,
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

      if (e.code === "Escape" && isPauseMenu) {
        e.preventDefault();
        playPanelClack("latch");
        onStart(activeView);
        return;
      }

      if (!e.metaKey && !e.ctrlKey && !e.altKey && e.code.startsWith("Digit")) {
        const digit = Number(e.code.slice(5));
        if (digit >= 1 && digit <= SITE_MODES.length) {
          const target = SITE_MODES[digit - 1]!;
          e.preventDefault();
          playPanelClack("clack", digit - 1);
          onSelectView(target.id);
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
  }, [open, isPauseMenu, activeView, onSelectView, onStart, launchThroughAperture]);

  if (!open) return null;

  const activeIdx = Math.max(
    0,
    SITE_MODES.findIndex((m) => m.id === activeView),
  );
  const activeMeta = getSiteModeMeta(activeView);
  const studioArmed = activeMeta.supportsToolgun;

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
      {/* Top Minimal Telemetry Strip */}
      <header className="kolmo-launcher-topbar">
        <span className="kolmo-launcher-kicker">
          <span className="kolmo-kicker-led" aria-hidden="true" />
          <span>KHR-3 · PHYSICS SANDBOX · C12 WORLDS</span>
        </span>
        {isPauseMenu && (
          <button
            type="button"
            onClick={() => {
              playPanelClack("latch");
              onStart(activeView);
            }}
            className="kolmo-resume-btn"
          >
            <span className="kolmo-latch-pip" aria-hidden="true" />
            <span>Resume [Esc]</span>
          </button>
        )}
      </header>

      {/* Rust Facepunch-Inspired Asymmetric Left-Rail Stack: All Panels & Doors Click-Clacked Together */}
      <div className="kolmo-launcher-column">
        <div className="kolmo-chassis-manifold">
          {/* Top Stamped Nameplate: KOLMO Lockup + Zero-Reflow Tagline Stack */}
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
              <span className="kolmo-bay-readout" aria-hidden="true">
                0{activeIdx + 1}/06
              </span>
            </div>

            {/* Single-Cell CSS Grid Stack: reserves exact max bounding box across all 6 taglines -> 0.000px shift */}
            <div className="kolmo-text-stack kolmo-tagline-stack">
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

          {/* Rust Vertical World Rail: 6 Flush-Seamed Doors & Breakaway Hull Panels */}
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
                    onPointerEnter={(e) => {
                      if (e.pointerType === "mouse" && !selected && !breach) {
                        playPanelClack("tick", idx);
                      }
                    }}
                    onClick={(e) => {
                      const btn = e.currentTarget;
                      if (e.detail !== 0) btn.blur();
                      if (!selected) {
                        // First click latches this plate flush with a crisp 2-stage click-clack
                        playPanelClack("clack", idx);
                        onSelectView(m.id);
                      } else {
                        // Clicking an already-latched plate swings its door open or busts its shear-pins off & zooms through!
                        launchThroughAperture(btn, slotKey, mech, m.id, idx, () => onStart(m.id));
                      }
                    }}
                    onDoubleClick={(e) => {
                      const btn = e.currentTarget;
                      onSelectView(m.id);
                      launchThroughAperture(btn, slotKey, mech, m.id, idx, () => onStart(m.id));
                    }}
                    onKeyDown={(e) => handleRadioKeyDown(e, idx)}
                    className="kolmo-rail-plate"
                  >
                    <span className="kolmo-plate-hardware" aria-hidden="true" />
                    <span className="kolmo-rail-code" aria-hidden="true">
                      0{idx + 1}
                    </span>
                    <span className="kolmo-rail-title">{m.label}</span>
                    <span className="kolmo-rail-right">
                      <BaySchematicGlyph id={m.id} />
                      <span className="kolmo-rail-badge">{m.badge}</span>
                      <span className="kolmo-rail-mech-tag" aria-hidden="true">
                        {selected ? (mech === "door" ? "OPEN ▸" : "BUST ▸") : mech === "door" ? "DOOR" : "PANEL"}
                      </span>
                    </span>
                  </button>
                </div>
              );
            })}
          </div>

          {/* Bottom Interlocked Action Doors & Breakaway Utility Panels (shared 1px seams, zero layout shift) */}
          <div className="kolmo-action-manifold">
            {/* Primary Hangar Door: swings open on left hinge pin and zooms through */}
            <div
              data-slot-open={breach?.slotKey === "primary-door" ? "door" : undefined}
              className="kolmo-action-aperture kolmo-action-aperture-primary"
            >
              <button
                ref={startBtnRef}
                type="button"
                data-start="true"
                data-breach-piece={breach?.slotKey === "primary-door" ? "door" : undefined}
                aria-label={formatPrimaryDoorLabel(activeMeta, isPauseMenu)}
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
                      {formatPrimaryDoorLabel(m, isPauseMenu)}
                    </span>
                  ))}
                </span>
                <span className="kolmo-door-handle" aria-hidden="true">
                  ▸
                </span>
              </button>
            </div>

            {/* CAD Studio Panel: busts off its 4 corner rivets and zooms straight into Studio */}
            <div
              data-slot-open={breach?.slotKey === "aux-studio" ? "panel" : undefined}
              className="kolmo-action-aperture"
            >
              <button
                ref={studioBtnRef}
                type="button"
                disabled={!studioArmed}
                data-breach-piece={breach?.slotKey === "aux-studio" ? "panel" : undefined}
                onClick={(e) => {
                  const btn = e.currentTarget;
                  if (e.detail !== 0) btn.blur();
                  if (!studioArmed) return;
                  launchThroughAperture(
                    btn,
                    "aux-studio",
                    "panel",
                    activeView,
                    activeIdx,
                    () => onOpenStudio("catalog"),
                  );
                }}
                title={studioArmed ? "Pop CAD Studio hatch [Tab]" : "Toolgun Studio locked in fixed-rig world"}
                className="kolmo-panel-aux"
              >
                <span className="kolmo-panel-rivets" aria-hidden="true" />
                <span className="kolmo-aux-kicker" aria-hidden="true">CAD</span>
                <span>Studio</span>
              </button>
            </div>

            {/* SI .glb Gate Panel: busts off its 4 corner rivets and zooms into Asset Gate */}
            <div
              data-slot-open={breach?.slotKey === "aux-gate" ? "panel" : undefined}
              className="kolmo-action-aperture"
            >
              <button
                ref={gateBtnRef}
                type="button"
                disabled={!studioArmed}
                data-breach-piece={breach?.slotKey === "aux-gate" ? "panel" : undefined}
                onClick={(e) => {
                  const btn = e.currentTarget;
                  if (e.detail !== 0) btn.blur();
                  if (!studioArmed) return;
                  launchThroughAperture(
                    btn,
                    "aux-gate",
                    "panel",
                    activeView,
                    activeIdx,
                    () => onOpenStudio("import"),
                  );
                }}
                title={studioArmed ? "Pop [1,1,1] SI .glb Asset Gate hatch" : "SI .glb Gate locked in fixed-rig world"}
                className="kolmo-panel-aux kolmo-panel-gate"
              >
                <span className="kolmo-panel-rivets" aria-hidden="true" />
                <span className="kolmo-aux-kicker" aria-hidden="true">SI</span>
                <span>.glb Gate</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Zero-Reflow Stacked Control Strip + Utility Links along Bottom Safe Margin */}
      <footer className="kolmo-launcher-footer">
        <div className="kolmo-text-stack kolmo-hint-stack kolmo-desktop-only">
          {SITE_MODES.map((m) => {
            const isCurrent = m.id === activeView;
            return (
              <span
                key={m.id}
                data-active={isCurrent ? "true" : "false"}
                aria-hidden={isCurrent ? undefined : true}
              >
                {m.controlsHint}
              </span>
            );
          })}
        </div>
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
