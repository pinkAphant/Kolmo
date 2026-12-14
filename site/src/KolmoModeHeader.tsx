import React, { useEffect } from "react";
import { SITE_MODES, getSiteModeMeta, type TemplateId } from "./modeState.ts";
import { playPanelClack } from "./menuClack.ts";

export interface KolmoModeHeaderProps {
  readonly activeView: TemplateId;
  readonly onSelectView: (view: TemplateId) => void;
  readonly onOpenMenu: () => void;
  readonly onOpenStudio: (tab: "catalog" | "import" | "tools" | "person") => void;
}

/**
 * Interlocked CAD Header Strip (`KolmoModeHeader`) shared across all live experiences.
 * - Zero font-weight width jitter: every bay tab keeps fixed `font-weight: 600` + shared 1px seams.
 * - Fixed right-side utility footprint so toggling modes never nudges the centered strip.
 */
export function KolmoModeHeader({
  activeView,
  onSelectView,
  onOpenMenu,
  onOpenStudio,
}: KolmoModeHeaderProps): React.JSX.Element {
  useEffect(() => {
    document.documentElement.style.setProperty("--kolmo-header-offset", "48px");
    return () => {
      document.documentElement.style.setProperty("--kolmo-header-offset", "0px");
    };
  }, []);

  const supportsToolgun = getSiteModeMeta(activeView).supportsToolgun;

  return (
    <div className="kolmo-mode-header">
      <div className="kolmo-header-spacer" aria-hidden="true" />

      <nav aria-label="Kolmo modes" className="kolmo-mode-pill">
        <button
          type="button"
          onClick={(e) => {
            if (e.detail !== 0) e.currentTarget.blur();
            playPanelClack("latch");
            onOpenMenu();
          }}
          aria-label="Open Kolmo Menu"
          className="kolmo-pill-brand"
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <path
              d="M4 5h4v5.5L13.5 5H19l-6.4 6.7L19.5 19h-5.3l-4.7-5.3L8 15.2V19H4V5Z"
              fill="currentColor"
            />
          </svg>
          <span className="kolmo-pill-brand-text">KOLMO</span>
        </button>

        <span aria-hidden="true" className="kolmo-pill-sep" />

        <div className="kolmo-header-tabs">
          {SITE_MODES.map((m, idx) => {
            const active = activeView === m.id;
            return (
              <button
                key={m.id}
                type="button"
                tabIndex={-1}
                aria-current={active ? "page" : undefined}
                onClick={(e) => {
                  if (e.detail !== 0) e.currentTarget.blur();
                  playPanelClack("clack", idx);
                  if (!active) onSelectView(m.id);
                }}
                className="kolmo-pill-tab"
              >
                {m.shortLabel}
              </button>
            );
          })}
        </div>
      </nav>

      <div className="kolmo-header-right">
        <button
          type="button"
          disabled={!supportsToolgun}
          onClick={(e) => {
            if (e.detail !== 0) e.currentTarget.blur();
            if (!supportsToolgun) return;
            playPanelClack("latch");
            onOpenStudio("catalog");
          }}
          aria-label="Open Studio"
          className="kolmo-header-util-btn"
        >
          Studio
        </button>
        <button
          type="button"
          disabled={!supportsToolgun}
          onClick={(e) => {
            if (e.detail !== 0) e.currentTarget.blur();
            if (!supportsToolgun) return;
            playPanelClack("latch");
            onOpenStudio("import");
          }}
          aria-label="Open Asset Gate"
          className="kolmo-header-util-btn kolmo-header-util-gate"
        >
          .glb Gate
        </button>
      </div>
    </div>
  );
}
