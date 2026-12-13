import React, { Suspense, lazy, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

type TemplateId = "fps" | "longline" | "road" | "dust" | "tugline" | "demolition" | "evolution";

const TEMPLATE_APPS: Record<TemplateId, React.LazyExoticComponent<React.ComponentType>> = {
  fps: lazy(() => import("./FpsArena.tsx")),
  longline: lazy(() => import("../../templates/longline/src/App.tsx")),
  road: lazy(() => import("../../templates/road/src/App.tsx")),
  dust: lazy(() => import("../../templates/dust/src/App.tsx")),
  tugline: lazy(() => import("../../templates/tugline/src/App.tsx")),
  demolition: lazy(() => import("../../templates/demolition/src/App.tsx")),
  evolution: lazy(() => import("../../templates/evolution/src/App.tsx")),
};

const TEMPLATES: ReadonlyArray<{
  id: TemplateId;
  title: string;
  spec: string;
  cmd: string;
}> = [
  { id: "fps", title: "CORE VAULT", spec: "First-person crystal arena · shatter all five cores", cmd: "npm run site:dev" },
  {
    id: "longline",
    title: "LONGLINE",
    spec: "Endless +Z desert highway · frame-1 KHR-GT380 · roadside swap cars · C12 stops · Toolgun",
    cmd: "npx create-kolmo@latest my-drive -t longline",
  },
  {
    id: "road",
    title: "ROAD",
    spec: "Mile High Speedway · clean grid · shoot the shoulder junk · C12 paddock · [Tab] ToolgunStudio",
    cmd: "npx create-kolmo@latest my-road -t road",
  },
  {
    id: "dust",
    title: "DUST",
    spec: "Coastal island · buoyant hatchback · Gerstner <Water> · buoyant <BreakableJunk> · C12 outpost",
    cmd: "npx create-kolmo@latest my-dust -t dust",
  },
  {
    id: "tugline",
    title: "TUGLINE",
    spec: "90s Gerstner ocean tugboat · 8-float tow-line · crate combos · Rapier hydrostatics",
    cmd: "npx create-kolmo@latest my-tug -t tugline",
  },
  {
    id: "demolition",
    title: "DEMOLITION",
    spec: "128m concave derby bowl · 6DOF boosters · shearing KHR doors/hoods/bumpers · 5 AI rivals",
    cmd: "npx create-kolmo@latest my-derby -t demolition",
  },
  {
    id: "evolution",
    title: "EVOLUTION",
    spec: "10-identical-cars frozen-mesh Ecctrl curve race · uint32 BoxCar3D breeder · .glb export",
    cmd: "npx create-kolmo@latest my-evo -t evolution",
  },
];

const LIVE_APPS: ReadonlyArray<{
  name: string;
  role: string;
  url: string;
}> = [
  { name: "KOLMOGROVE", role: "Multiplayer sandbox · PartyServer DO · KHR-GT380 · CubicWave jointed props", url: "https://kolmo-grove.optimuspi.workers.dev/" },
  { name: "KHR-WORLD", role: "Pure World · Island / Infinite Highway / FIA Track / Multi-Planet Radial Gravity / Water", url: "https://khr-world.optimuspi.workers.dev/" },
  { name: "KHR-GARAGE", role: "Vehicle Maker · BoxCar3D + 10-car curve evolution -> KHR_physics_rigid_bodies .glb", url: "https://khr-garage.optimuspi.workers.dev/?mode=evolve" },
  { name: "KHR-MARINA", role: "Watercraft Maker · parametric V-hulls + hydrostatics -> .glb", url: "https://khr-marina.optimuspi.workers.dev/" },
  { name: "KHR-FLIGHT", role: "Aircraft / VTOL / Spacecraft Maker · propellers + 6DOF -> .glb", url: "https://khr-flight.optimuspi.workers.dev/" },
  { name: "KHR-HOUSE", role: "C12 Cyclotomic Architecture Maker · snapped buildings + hinged doors -> .glb", url: "https://khr-house.optimuspi.workers.dev/" },
  { name: "KHR-BODY", role: "Avatar Maker · stature-measured rigs + sockets -> .glb", url: "https://khr-body.optimuspi.workers.dev/" },
  { name: "KHR-MELEE", role: "Melee CAD Maker · procedural blades + 1H/2H palm/finger grips -> .glb", url: "https://khr-melee.optimuspi.workers.dev/" },
  { name: "KHR-ARMORY", role: "Firearm Maker · grip_primary + muzzle + prismatic slide -> .glb", url: "https://khr-armory.optimuspi.workers.dev/" },
];

function readActiveTemplate(): TemplateId | null {
  const params = new URLSearchParams(window.location.search);
  const raw = params.get("play");
  if (raw && raw in TEMPLATE_APPS) return raw as TemplateId;
  return null;
}

function SiteIndex({ onPlay }: { onPlay: (id: TemplateId) => void }) {
  return (
    <main
      style={{
        maxWidth: 960,
        margin: "0 auto",
        padding: "max(24px, env(safe-area-inset-top)) 16px max(40px, env(safe-area-inset-bottom))",
      }}
    >
      <header style={{ borderBottom: "1px solid #1e2632", paddingBottom: 16, marginBottom: 24 }}>
        <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "baseline", gap: 12 }}>
          <h1 style={{ margin: 0, fontSize: 18, letterSpacing: "0.04em", color: "#f8fafc" }}>
            KOLMO
          </h1>
          <div style={{ display: "flex", gap: 16, fontSize: 12, color: "#94a3b8" }}>
            <a href="https://github.com/pinkAphant/Kolmo" target="_blank" rel="noreferrer" style={{ color: "#f59e0b" }}>
              GitHub ↗
            </a>
            <a href="https://www.npmjs.com/package/@pinkaphant/kolmo" target="_blank" rel="noreferrer" style={{ color: "#38bdf8" }}>
              npm 0.26.1 ↗
            </a>
          </div>
        </div>
        <p style={{ margin: "10px 0 0", fontSize: 12, lineHeight: 1.5, color: "#94a3b8" }}>
          Open-world 3D driving, building, and physics sandbox engine on Three.js, React Three Fiber, and Rapier.
          Desktop keyboard/mouse and mobile touch controls built into every game template.
        </p>
        <pre
          style={{
            margin: "14px 0 0",
            padding: "10px 12px",
            background: "#0f141c",
            border: "1px solid #1e2632",
            fontSize: 12,
            color: "#f59e0b",
            overflowX: "auto",
          }}
        >
          npx create-kolmo@latest my-game --template longline
        </pre>
      </header>

      <section style={{ marginBottom: 32 }}>
        <div style={{ fontSize: 11, letterSpacing: "0.1em", color: "#64748b", marginBottom: 10 }}>
          THREE LAYERS
        </div>
        <div style={{ borderTop: "1px solid #1e2632", fontSize: 12, lineHeight: 1.5 }}>
          <div style={{ display: "grid", gridTemplateColumns: "140px 1fr", gap: 12, padding: "12px 0", borderBottom: "1px solid #1e2632" }}>
            <div style={{ color: "#f59e0b" }}>ecctrl</div>
            <div style={{ color: "#cbd5e1" }}>
              <code>EcctrlVehicle</code> plus <code>ShapeCastWheel</code>. Wheels cast, spring, and Pacejka-style slip curves.
              Drive demand is <code>forward</code> / <code>backward</code> / <code>brake</code>. Water screws use <code>throttle</code> and <code>boost</code>.
              Pair it with <code>{'<Physics timeStep="vary">'}</code>. Nose is +Z, up is +Y.
            </div>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "140px 1fr", gap: 12, padding: "12px 0", borderBottom: "1px solid #1e2632" }}>
            <div style={{ color: "#38bdf8" }}>khr3</div>
            <div style={{ color: "#cbd5e1" }}>
              The GLB is the car. <code>KhrVehicle</code> reads <code>KHR_physics_rigid_bodies</code> joints.
              Doors, hoods, and bumpers are real revolute joints. A crash impulse shears them. Kolmo deforms the mesh and keeps the decals.
            </div>
          </div>
          <div style={{ display: "grid", gridTemplateColumns: "140px 1fr", gap: 12, padding: "12px 0", borderBottom: "1px solid #1e2632" }}>
            <div style={{ color: "#f8fafc" }}>kolmo</div>
            <div style={{ color: "#cbd5e1" }}>
              The SI gate and WebMCP. An imported mesh that says 1 m is not 1 m. Bake it, then spawn it.
            </div>
          </div>
        </div>
        <pre
          style={{
            margin: "14px 0 0",
            padding: "10px 12px",
            background: "#0f141c",
            border: "1px solid #1e2632",
            fontSize: 12,
            color: "#e2e8f0",
            overflowX: "auto",
            lineHeight: 1.55,
          }}
        >{`import { bakeGateAssetGlb } from "@pinkaphant/kolmo/gate";

// Sand Hypercar. Imported mesh exported ~1 m and faced backwards.
const baked = await bakeGateAssetGlb(bytes, {
  kind: "vehicle",
  sizeAxis: "z",
  targetMetres: 4.21,
  rotDeg: [0, 180, 0],
});
// baked.sizeM is the real box. baked.glb faces +Z and sits on y = 0.`}</pre>
      </section>

      <section style={{ marginBottom: 32 }}>
        <div style={{ fontSize: 11, letterSpacing: "0.1em", color: "#64748b", marginBottom: 10 }}>
          PLAYABLE TEMPLATES
        </div>
        <div style={{ borderTop: "1px solid #1e2632" }}>
          {TEMPLATES.map((t) => (
            <div
              key={t.id}
              style={{
                display: "grid",
                gridTemplateColumns: "minmax(112px, 130px) 1fr auto",
                alignItems: "center",
                gap: 12,
                padding: "12px 0",
                borderBottom: "1px solid #1e2632",
              }}
            >
              <a
                href={`?play=${t.id}`}
                onClick={(e) => {
                  e.preventDefault();
                  onPlay(t.id);
                }}
                style={{ fontSize: 13, fontWeight: 700, color: "#f59e0b" }}
              >
                {t.title}
              </a>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 12, color: "#cbd5e1", lineHeight: 1.4 }}>{t.spec}</div>
                <div style={{ fontSize: 11, color: "#64748b", marginTop: 4, overflowX: "auto" }}>{t.cmd}</div>
              </div>
              <a
                href={`?play=${t.id}`}
                onClick={(e) => {
                  e.preventDefault();
                  onPlay(t.id);
                }}
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  minHeight: 40,
                  padding: "0 14px",
                  border: "1px solid #f59e0b",
                  background: "#161c26",
                  color: "#f8fafc",
                  fontSize: 12,
                  fontWeight: 700,
                  whiteSpace: "nowrap",
                }}
              >
                PLAY →
              </a>
            </div>
          ))}
        </div>
      </section>

      <section>
        <div style={{ fontSize: 11, letterSpacing: "0.1em", color: "#64748b", marginBottom: 10 }}>
          APPS & KHR MAKERS
        </div>
        <div style={{ borderTop: "1px solid #1e2632" }}>
          {LIVE_APPS.map((app) => (
            <a
              key={app.name}
              href={app.url}
              target="_blank"
              rel="noreferrer"
              style={{
                display: "grid",
                gridTemplateColumns: "minmax(112px, 130px) 1fr auto",
                alignItems: "center",
                gap: 12,
                minHeight: 48,
                padding: "10px 0",
                borderBottom: "1px solid #1e2632",
              }}
            >
              <span style={{ fontSize: 13, fontWeight: 700, color: "#38bdf8" }}>{app.name}</span>
              <span style={{ fontSize: 12, color: "#cbd5e1", lineHeight: 1.4 }}>{app.role}</span>
              <span style={{ fontSize: 12, color: "#94a3b8", whiteSpace: "nowrap" }}>OPEN ↗</span>
            </a>
          ))}
        </div>
      </section>
    </main>
  );
}

function RootApp() {
  const [active, setActive] = useState<TemplateId | null>(readActiveTemplate);

  useEffect(() => {
    const onPop = () => setActive(readActiveTemplate());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const navigate = (id: TemplateId | null) => {
    const url = new URL(window.location.href);
    if (id) url.searchParams.set("play", id);
    else url.searchParams.delete("play");
    window.history.pushState(null, "", url.toString());
    setActive(id);
  };

  if (!active) {
    return <SiteIndex onPlay={(id) => navigate(id)} />;
  }

  const ActiveApp = TEMPLATE_APPS[active];
  return (
    <div style={{ position: "relative", width: "100%", height: "100%", overflow: "hidden" }}>
      <Suspense
        fallback={
          <div style={{ width: "100%", height: "100%", display: "grid", placeItems: "center", fontSize: 12, color: "#94a3b8" }}>
            LOADING {active.toUpperCase()}...
          </div>
        }
      >
        <ActiveApp />
      </Suspense>
      <a
        href="./"
        onClick={(e) => {
          e.preventDefault();
          navigate(null);
        }}
        style={{
          position: "fixed",
          bottom: "max(12px, env(safe-area-inset-bottom))",
          left: "50%",
          transform: "translateX(-50%)",
          zIndex: 140,
          padding: "5px 10px",
          background: "rgba(9, 11, 15, 0.86)",
          border: "1px solid rgba(148, 163, 184, 0.35)",
          color: "#cbd5e1",
          fontSize: 10,
          letterSpacing: "0.08em",
        }}
      >
        ← KOLMO INDEX
      </a>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <RootApp />
  </React.StrictMode>,
);
