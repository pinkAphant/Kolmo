import React, { useEffect } from "react";
import { SITE_MODES, getSiteModeMeta, type TemplateId } from "./modeState.ts";

export interface KolmoModeHeaderProps {
  readonly activeView: TemplateId;
  readonly onSelectView: (view: TemplateId) => void;
  readonly onOpenMenu: () => void;
  readonly onOpenStudio: (tab: "catalog" | "import" | "tools" | "person") => void;
}

/**
 * Gameplay menu trigger & desktop world switcher.
 * On mobile/touch viewports, collapses to a single compact top-left corner pill (`☰ Kolmo`)
 * so top-right utility squircles have full clearance.
 */
export function KolmoModeHeader({
  activeView,
  onSelectView,
  onOpenMenu,
  onOpenStudio,
}: KolmoModeHeaderProps): React.JSX.Element {
  useEffect(() => {
    document.documentElement.style.setProperty("--kolmo-header-offset", "44px");
    return () => {
      document.documentElement.style.setProperty("--kolmo-header-offset", "0px");
    };
  }, []);

  const supportsToolgun = getSiteModeMeta(activeView).supportsToolgun;

  return (
    <div className="kolmo-mode-header">
      <nav aria-label="Kolmo modes" className="kolmo-mode-pill">
        <button
          type="button"
          onClick={(e) => {
            if (e.detail !== 0) e.currentTarget.blur();
            onOpenMenu();
          }}
          aria-label="Open Kolmo Menu"
          className="kolmo-pill-brand"
        >
          <svg width="15" height="15" viewBox="0 0 20 20" fill="none" aria-hidden="true">
            <path
              d="M3 5.25h14M3 10h10M3 14.75h14"
              stroke="currentColor"
              strokeWidth="1.9"
              strokeLinecap="round"
            />
          </svg>
          <span>Kolmo</span>
        </button>

        <span aria-hidden="true" className="kolmo-pill-sep kolmo-header-tabs-desktop" />

        <div className="kolmo-header-tabs-desktop">
          {SITE_MODES.map((m) => {
            const active = activeView === m.id;
            return (
              <button
                key={m.id}
                type="button"
                aria-current={active ? "page" : undefined}
                onClick={(e) => {
                  if (e.detail !== 0) e.currentTarget.blur();
                  if (!active) onSelectView(m.id);
                }}
                className="kolmo-pill-tab"
              >
                {m.shortLabel}
              </button>
            );
          })}
        </div>

        {supportsToolgun && (
          <>
            <span aria-hidden="true" className="kolmo-pill-sep kolmo-header-tabs-desktop" />

            <button
              type="button"
              onClick={(e) => {
                if (e.detail !== 0) e.currentTarget.blur();
                onOpenStudio("catalog");
              }}
              aria-label="Open Studio"
              className="kolmo-pill-tab kolmo-header-tabs-desktop"
            >
              Studio
            </button>

            <button
              type="button"
              onClick={(e) => {
                if (e.detail !== 0) e.currentTarget.blur();
                onOpenStudio("import");
              }}
              aria-label="Open Asset Gate"
              className="kolmo-pill-tab kolmo-pill-gate kolmo-header-tabs-desktop"
            >
              Import .glb
            </button>
          </>
        )}
      </nav>
    </div>
  );
}
