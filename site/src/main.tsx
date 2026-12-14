import React, { Suspense, lazy, useEffect } from "react";
import { createRoot } from "react-dom/client";
import "./launcher.css";
import { KolmoModeHeader } from "./KolmoModeHeader.tsx";
import { KolmoTitleOverlay } from "./KolmoTitleOverlay.tsx";
import { useSiteLauncherStore } from "./modeState.ts";

const FpsArenaApp = lazy(() => import("./FpsArena.tsx"));
const LonglineApp = lazy(() => import("../../templates/longline/src/App.tsx"));
const RoadApp = lazy(() => import("../../templates/road/src/App.tsx"));
const DustApp = lazy(() => import("../../templates/dust/src/App.tsx"));
const TuglineApp = lazy(() => import("../../templates/tugline/src/App.tsx"));
const DemolitionApp = lazy(() => import("../../templates/demolition/src/App.tsx"));

function RootApp() {
  const active = useSiteLauncherStore((s) => s.active);
  const menuOpen = useSiteLauncherStore((s) => s.menuOpen);
  const hasStarted = useSiteLauncherStore((s) => s.hasStarted);
  const selectView = useSiteLauncherStore((s) => s.selectView);
  const start = useSiteLauncherStore((s) => s.start);
  const openStudio = useSiteLauncherStore((s) => s.openStudio);
  const openMenu = useSiteLauncherStore((s) => s.openMenu);

  useEffect(() => {
    const onPop = () => useSiteLauncherStore.getState().syncFromLocation(window.location.search);
    const onOpenEvt = () => useSiteLauncherStore.getState().openMenu();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== "Escape" || useSiteLauncherStore.getState().menuOpen) return;
      if (document.documentElement.dataset.kolmoStudioOpen === "true") return;
      const tag = document.activeElement?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      useSiteLauncherStore.getState().openMenu();
    };
    window.addEventListener("popstate", onPop);
    window.addEventListener("kolmo:open-menu", onOpenEvt);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("popstate", onPop);
      window.removeEventListener("kolmo:open-menu", onOpenEvt);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  const renderActiveStage = () => {
    switch (active) {
      case "fps":
        return <FpsArenaApp />;
      case "longline":
        return <LonglineApp />;
      case "road":
        return <RoadApp />;
      case "dust":
        return <DustApp />;
      case "tugline":
        return <TuglineApp autoStart={!menuOpen} />;
      case "demolition":
        return <DemolitionApp />;
    }
  };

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
          {renderActiveStage()}
        </Suspense>
      </div>

      {!menuOpen && (
        <KolmoModeHeader
          activeView={active}
          onSelectView={selectView}
          onOpenMenu={openMenu}
          onOpenStudio={openStudio}
        />
      )}

      <KolmoTitleOverlay
        open={menuOpen}
        isPauseMenu={hasStarted}
        activeView={active}
        onSelectView={selectView}
        onStart={start}
        onOpenStudio={openStudio}
      />
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <RootApp />
  </React.StrictMode>,
);
