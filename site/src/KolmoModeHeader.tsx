import React, { useEffect } from "react";
import { getSiteModeMeta, type TemplateId } from "./modeState.ts";
import { playPanelClack } from "./menuClack.ts";

export interface KolmoModeHeaderProps {
  readonly activeView: TemplateId;
  readonly onOpenMenu: () => void;
  readonly onOpenStudio: (tab: "catalog" | "import" | "tools" | "person") => void;
}

export function KolmoModeHeader({
  activeView,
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
      <nav aria-label="Scene controls" className="kolmo-mode-pill">
        <button
          type="button"
          onClick={(e) => {
            if (e.detail !== 0) e.currentTarget.blur();
            playPanelClack("latch");
            onOpenMenu();
          }}
          aria-label="Open Kolmo Menu"
          title="Scenes and controls (Esc)"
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
      </nav>

      <div className="kolmo-header-right">
        <button
          type="button"
          disabled={!supportsToolgun}
          onClick={(e) => {
            if (e.detail !== 0) e.currentTarget.blur();
            playPanelClack("latch");
            onOpenStudio("person");
          }}
          aria-label="Edit avatar"
          className="kolmo-header-util-btn"
        >
          Avatar
        </button>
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
