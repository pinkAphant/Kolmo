import React, { Suspense, lazy, useEffect } from "react";
import { createRoot } from "react-dom/client";
import "./launcher.css";
import { KolmoModeHeader } from "./KolmoModeHeader.tsx";
import { KolmoTitleOverlay } from "./KolmoTitleOverlay.tsx";
import { useSiteLauncherStore } from "./modeState.ts";

const params = new URLSearchParams(location.search);
const FpsArenaApp = lazy(() => import("./FpsArena.tsx"));
const LonglineApp = lazy(() => import("../../templates/longline/src/App.tsx"));
const RoadApp = lazy(() => import("../../templates/road/src/App.tsx"));
const DustApp = lazy(async () => {
  const { default: Dust } = await import("../../templates/dust/src/App.tsx");
  if (!params.has("world")) return { default: Dust };
  const { WorldRecipeSchema, planWorldRules, createWorldEdits } = await import("@pinkaphant/kolmo/world");
  try {
    const recipe = WorldRecipeSchema.parse(JSON.parse(params.get("world")!));
    if (recipe.layout !== "coastal") throw new Error("Dust requires a coastal recipe");
    const saved = params.get("restore");
    if (saved && saved !== planWorldRules(recipe).key) throw new Error("World recipe mismatch");
    const changes = saved ? JSON.parse(sessionStorage.getItem(saved) ?? "null") : undefined;
    if (saved && (!changes || changes.world !== saved)) throw new Error("Missing world edits");
    if (saved) createWorldEdits(saved, changes);
    return { default: () => <Dust recipe={recipe} changes={changes} /> };
  } catch {
    return { default: () => <a href="/">Invalid world or missing edits. Return to launcher.</a> };
  }
});
const TuglineApp = lazy(() => import("../../templates/tugline/src/App.tsx"));
const DemolitionApp = lazy(() => import("../../templates/demolition/src/App.tsx"));

function RootApp() {
  const active = useSiteLauncherStore((s) => s.active);
  const menuOpen = useSiteLauncherStore((s) => s.menuOpen);
  const resumeView = useSiteLauncherStore((s) => s.resumeView);
  const selectView = useSiteLauncherStore((s) => s.selectView);
  const start = useSiteLauncherStore((s) => s.start);
  const openStudio = useSiteLauncherStore((s) => s.openStudio);
  const openMenu = useSiteLauncherStore((s) => s.openMenu);

  useEffect(() => {
    const onPop = () => useSiteLauncherStore.getState().syncFromLocation(window.location.search);
    const onOpenEvt = () => useSiteLauncherStore.getState().openMenu();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.repeat || e.code !== "Escape" || useSiteLauncherStore.getState().menuOpen) return;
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
    switch (resumeView ?? active) {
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
        inert={menuOpen}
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
              Loading {resumeView ?? active}…
            </div>
          }
        >
          {renderActiveStage()}
        </Suspense>
      </div>

      {!menuOpen && (
        <KolmoModeHeader
          activeView={active}
          onOpenMenu={openMenu}
          onOpenStudio={openStudio}
        />
      )}

      <KolmoTitleOverlay
        open={menuOpen}
        resumeView={resumeView}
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
