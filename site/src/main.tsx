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

  const handleOpenStudio = useCallback(
    (tab: "catalog" | "import" | "tools" | "person") => {
      const target: TemplateId = active === "tugline" || active === "fps" ? "road" : active;
      const pendingWin = window as Window & {
        __kolmoPendingStudioTab?: "catalog" | "import" | "tools" | "person" | null;
      };
      pendingWin.__kolmoPendingStudioTab = tab;
      setActive(target);
      setHasStarted(true);
      syncMenuDocumentFlag(false);
      setMenuOpen(false);
      syncUrl(target, true);
      if (target === active) {
        window.dispatchEvent(new CustomEvent("kolmo:toggle-studio", { detail: { tab } }));
      }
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
    const onOpenGate = () => {
      if (active === "tugline" || active === "fps") {
        handleOpenStudio("import");
      }
    };
    const onToggleStudio = (ev: Event) => {
      if (active === "tugline" || active === "fps") {
        const tab = (ev as CustomEvent<{ tab?: "catalog" | "import" | "tools" | "person" }>).detail?.tab ?? "catalog";
        handleOpenStudio(tab);
      }
    };
    window.addEventListener("kolmo:open-menu", onOpenEvt);
    window.addEventListener("kolmo:open-gate", onOpenGate);
    window.addEventListener("kolmo:toggle-studio", onToggleStudio);
    return () => {
      window.removeEventListener("kolmo:open-menu", onOpenEvt);
      window.removeEventListener("kolmo:open-gate", onOpenGate);
      window.removeEventListener("kolmo:toggle-studio", onToggleStudio);
    };
  }, [active, handleOpenMenu, handleOpenStudio]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === "Escape" && !menuOpen) {
        if (document.documentElement.dataset.kolmoStudioOpen === "true") return;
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
          onOpenStudio={handleOpenStudio}
        />
      )}

      <KolmoTitleOverlay
        open={menuOpen}
        isPauseMenu={hasStarted}
        activeView={active}
        onSelectView={handleSelectView}
        onStart={handleStart}
        onOpenStudio={handleOpenStudio}
      />
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <RootApp />
  </React.StrictMode>,
);
