import React, { Suspense, lazy, useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "./launcher.css";
import { KolmoModeHeader } from "./KolmoModeHeader.tsx";
import { KolmoTitleOverlay } from "./KolmoTitleOverlay.tsx";
import {
  resolveInitialSiteMode,
  shouldShowTitleOnBoot,
  type TemplateId,
} from "./modeState.ts";

const TEMPLATE_APPS: Record<TemplateId, React.LazyExoticComponent<React.ComponentType>> = {
  fps: lazy(() => import("./FpsArena.tsx")),
  longline: lazy(() => import("../../templates/longline/src/App.tsx")),
  road: lazy(() => import("../../templates/road/src/App.tsx")),
  dust: lazy(() => import("../../templates/dust/src/App.tsx")),
  tugline: lazy(() => import("../../templates/tugline/src/App.tsx")),
  demolition: lazy(() => import("../../templates/demolition/src/App.tsx")),
};

function syncMenuDocumentFlag(open: boolean): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.kolmoMenuOpen = open ? "true" : "false";
  window.dispatchEvent(new CustomEvent("kolmo:menu-state", { detail: { open } }));
}

function RootApp() {
  const [active, setActive] = useState<TemplateId>(() =>
    resolveInitialSiteMode(window.location.search),
  );
  const [menuOpen, setMenuOpen] = useState<boolean>(() => {
    const initial = shouldShowTitleOnBoot(window.location.search);
    if (typeof document !== "undefined") {
      document.documentElement.dataset.kolmoMenuOpen = initial ? "true" : "false";
    }
    return initial;
  });
  const [hasStarted, setHasStarted] = useState<boolean>(
    () => !shouldShowTitleOnBoot(window.location.search),
  );

  useEffect(() => {
    syncMenuDocumentFlag(menuOpen);
  }, [menuOpen]);

  useEffect(() => {
    const onPop = () => {
      setActive(resolveInitialSiteMode(window.location.search));
      setMenuOpen(shouldShowTitleOnBoot(window.location.search));
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const syncUrl = useCallback((id: TemplateId, playing: boolean) => {
    const url = new URL(window.location.href);
    if (playing) {
      url.searchParams.set("play", id);
    } else {
      url.searchParams.delete("play");
    }
    window.history.replaceState(null, "", url.toString());
  }, []);

  const handleSelectView = useCallback(
    (next: TemplateId) => {
      setActive(next);
      if (!menuOpen) {
        syncUrl(next, true);
      }
    },
    [menuOpen, syncUrl],
  );

  const handleStart = useCallback(
    (target?: TemplateId) => {
      const resolved = target ?? active;
      setActive(resolved);
      setHasStarted(true);
      syncMenuDocumentFlag(false);
      setMenuOpen(false);
      syncUrl(resolved, true);
    },
    [active, syncUrl],
  );

  const handleOpenMenu = useCallback(() => {
    if (document.pointerLockElement) {
      document.exitPointerLock();
    }
    syncMenuDocumentFlag(true);
    setMenuOpen(true);
  }, []);

  useEffect(() => {
    const onOpenEvt = () => handleOpenMenu();
    window.addEventListener("kolmo:open-menu", onOpenEvt);
    return () => window.removeEventListener("kolmo:open-menu", onOpenEvt);
  }, [handleOpenMenu]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === "Escape" && !menuOpen) {
        const tag = document.activeElement?.tagName;
        if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
        syncMenuDocumentFlag(true);
        setMenuOpen(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [menuOpen]);

  const ActiveApp = TEMPLATE_APPS[active];

  return (
    <div style={{ position: "relative", width: "100%", height: "100%", overflow: "hidden" }}>
      <div
        className="kolmo-stage-host"
        data-menu-open={menuOpen ? "true" : "false"}
      >
        <Suspense
          fallback={
            <div
              style={{
                width: "100%",
                height: "100%",
                display: "grid",
                placeItems: "center",
                fontSize: 13,
                letterSpacing: "0.04em",
                color: "#94a3b8",
              }}
            >
              Loading {active}…
            </div>
          }
        >
          <ActiveApp />
        </Suspense>
      </div>

      {!menuOpen && (
        <KolmoModeHeader
          activeView={active}
          onSelectView={handleSelectView}
          onOpenMenu={handleOpenMenu}
        />
      )}

      <KolmoTitleOverlay
        open={menuOpen}
        isPauseMenu={hasStarted}
        activeView={active}
        onSelectView={handleSelectView}
        onStart={handleStart}
      />
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <RootApp />
  </React.StrictMode>,
);
