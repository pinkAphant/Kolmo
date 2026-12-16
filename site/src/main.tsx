import { Component, StrictMode, Suspense, lazy, useEffect, useState, type ComponentType, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { Armchair, Boxes, Car, CircleDot, Earth, FileUp, Gamepad2, House, Monitor, PanelLeft, Plane, Play, Shapes, Ship, Shirt, SlidersHorizontal, User, Wrench } from "lucide-react";
import type { Draft, Station } from "./recipes.ts";
import type { Tab } from "./TestWorld.tsx";
import "./studio.css";

// Each workstation owns its theme for exactly as long as it is mounted.
function workbench(load: () => Promise<[ComponentType, {default:string}]>) {
  return lazy(async () => {
    const [Editor, css] = await load();
    return { default: () => <><style>{css.default}</style><Editor /></> };
  });
}
const editors = {
  garage: workbench(() => Promise.all([import("../stations/garage/App.tsx").then(m => m.default), import("../stations/garage/index.css?inline")])),
  flight: workbench(() => Promise.all([import("../stations/flight/App.tsx").then(m => m.default), import("../stations/flight/index.css?inline")])),
  marina: workbench(() => Promise.all([import("../stations/marina/App.tsx").then(m => m.default), import("../stations/marina/styles.css?inline")])),
  body: workbench(() => Promise.all([import("../stations/body/App.tsx").then(m => m.default), import("../stations/body/index.css?inline")])),
  house: workbench(() => Promise.all([import("../stations/house/App.tsx").then(m => m.default), import("../stations/house/index.css?inline")])),
  world: workbench(() => Promise.all([import("../stations/world/App.tsx").then(m => m.App), import("../stations/world/index.css?inline")])),
  armory: workbench(() => Promise.all([import("../stations/armory/App.tsx").then(m => m.default), import("../stations/armory/index.css?inline")])),
  melee: workbench(() => Promise.all([import("../stations/melee/App.tsx").then(m => m.default), import("../stations/melee/index.css?inline")])),
  wheels: lazy(() => import("./WheelLab.tsx")),
  arcade: lazy(() => import("./ArcadeMaker.tsx")),
};
const CadStudio = lazy(() => import("./CadStudio.tsx"));
const TestWorld = lazy(() => import("./TestWorld.tsx"));
const groups = [
  ["Workstations", [
    ["garage", "Garage", Car], ["wheels", "Wheel Lab", CircleDot], ["flight", "Flight", Plane],
    ["marina", "Marina", Ship], ["house", "House", House], ["body", "Body Lab", User],
    ["armory", "Armory", Boxes], ["melee", "Melee", Shapes],
    ["screens", "Screens", Monitor], ["props", "Furniture", Armchair], ["arcade", "Arcade", Gamepad2],
  ]],
  ["World", [
    ["world","World editor",Earth], ["tools","Build & sculpt", Wrench], ["catalog","Catalog",Boxes],
    ["import","Import GLB", FileUp], ["person","Wardrobe",Shirt], ["test","Playtest",Play],
  ]],
  ["Recipes", [
    ["cars","Cars",Car], ["aircraft","Aircraft",Plane], ["watercraft","Watercraft",Ship],
    ["buildings","Buildings",House], ["people","People",User],
  ]],
] as const;
type Route = keyof typeof editors | Station | Tab | "test";
function currentRoute(): Route {
  const query = new URLSearchParams(location.search);
  const id = query.get("play") ?? query.get("mode") ?? query.get("view");
  for (const [, rows] of groups) for (const [key] of rows) if (key === id) return key;
  return location.pathname.startsWith("/wheel-lab") ? "wheels" : "garage";
}
class StationBoundary extends Component<{children: ReactNode}, {error?: Error}> {
  state: {error?: Error} = {};
  static getDerivedStateFromError(error: Error) { return {error}; }
  render() {
    if (this.state.error) return <div className="km-message" role="alert">
      <strong>Unable to open this station</strong><span>{this.state.error.message}</span>
      <button onClick={() => location.reload()}>Reload</button>
    </div>;
    return this.props.children;
  }
}
function Workspace() {
  const [route, select] = useState(currentRoute);
  const [compact, collapse] = useState(false);
  const [draft, setDraft] = useState<Draft>();
  useEffect(() => {
    const sync = () => select(currentRoute());
    window.addEventListener("popstate", sync);
    return () => window.removeEventListener("popstate", sync);
  }, []);
  function navigate(next: Route) {
    if (route === next) {
      if (isTab(next)) window.dispatchEvent(new CustomEvent("kolmo:toggle-studio", {detail:{tab:next}}));
      return;
    }
    if (document.pointerLockElement) document.exitPointerLock();
    const url = new URL(location.href);
    url.pathname = "/";
    for (const key of ["menu","view","mode"]) url.searchParams.delete(key);
    url.searchParams.set("play", next);
    history.pushState(null, "", url);
    select(next);
  }
  function isTab(id: Route): id is Tab {
    return id === "import" || id === "catalog" || id === "person" || id === "tools";
  }
  const runtime = route === "test" || isTab(route);
  function content() {
    if (route === "test" || isTab(route)) return <TestWorld tab={route === "test" ? undefined : route} draft={draft} />;
    if (route in editors) {
      const Editor = editors[route as keyof typeof editors];
      return <Editor />;
    }
    return <CadStudio key={route} station={route as Station} navigate={navigate} place={value => {setDraft(value); navigate("test");}} />;
  }
  return <div className="km-shell" data-compact={compact}>
    <nav className="km-nav" aria-label="Kolmo stations">
      <button className="km-logo" aria-label="Toggle station labels" onClick={() => collapse(!compact)}>
        <PanelLeft size={17}/><span>KOLMO</span>
      </button>
      {groups.map(([label, rows]) => <div key={label} role="group" aria-label={label}>
        <small>{label}</small>
        {rows.map(([id, name, Icon]) => <a key={id} title={name} aria-label={name} aria-current={id === route ? "page" : undefined}
          href={"/?play=" + id} onClick={e => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
            e.preventDefault(); navigate(id);
          }}><Icon size={16}/><span>{name}</span></a>)}
      </div>)}
    </nav>
    <div className="km-content">
      <StationBoundary key={runtime ? "runtime" : route}>
        <Suspense fallback={<div role="status" className="km-message"><SlidersHorizontal size={20}/>Opening {route}…</div>}>
          {content()}
        </Suspense>
      </StationBoundary>
      {runtime && draft && <button className="km-back" onClick={() => navigate(draft.station)}>Edit recipe</button>}
    </div>
  </div>;
}
createRoot(document.getElementById("root")!).render(<StrictMode><Workspace /></StrictMode>);
