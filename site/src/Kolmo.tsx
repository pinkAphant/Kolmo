// Kolmo's one page. The Workstation, the CAD editor, the Workshop and the world editor all render
// into the single Canvas that StageCanvas mounts here.
import { lazy, Suspense, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { CadStudio } from "./CadStudio.tsx";
import { readAssets } from "./carLineup.ts";
import { readSession } from "./lineupStorage.ts";
import { StageCanvas } from "./stage.tsx";
import { linkProject, projectLink } from "./workshopCloud.ts";
import { WORKSTATIONS } from "../../src/workstation.ts";
import { initRapier } from "../../src/cad/compile.ts";

const WorkshopStation = lazy(() => import("./WorkshopStation.tsx").then(m => ({ default: m.WorkshopStation })));

// Rapier computes the mass of every CAD body that mixes materials, so it loads before any asset compiles.
await initRapier();
const root = createRoot(document.getElementById("root")!);
const render = (app: ReactNode) => root.render(<><StageCanvas />{app}</>);

if (projectLink()) {
    const showAssets = new URLSearchParams(location.hash.slice(1)).has("assets");
    render(<Suspense fallback={<div className="kolmo-modal-overlay">Opening Workshop…</div>}>
        <WorkshopStation schema={WORKSTATIONS.people!} showAssets={showAssets} returnLabel="CAD"
            onClose={() => { linkProject(""); location.reload(); }} />
    </Suspense>);
} else {
    // Reopen the author's session. A fresh browser starts on a real catalog assembly.
    void readSession().catch(error => { console.error(error); return undefined; }).then(async session => {
        if (session?.items.length) return render(<CadStudio initial={session} />);
        const [row] = await readAssets(new File([JSON.stringify({ archetype: "screens/flat-monitor" })], "flat-monitor.json"));
        render(<CadStudio initial={{ items: [row], selected: row.id, compared: [] }} />);
    });
}
