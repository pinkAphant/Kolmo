import { disposeRigBundle } from "./cars/index.ts";
import { exportVehicleAssembly } from "./cad/vehicleExport.ts";
import { getWorkshopArchetype } from "./archetypes.ts";
import { buildWorkshop, type WorkshopDocument } from "./workstation.ts";

/** Rebuild from the editable document so preview transforms and shading cannot leak. */
export async function exportWorkshopGlb(document: WorkshopDocument): Promise<Uint8Array> {
    const { bundle } = buildWorkshop(document);
    try {
        const {group} = getWorkshopArchetype(document.key);
        const metadata = group === "people" ? {kolmoPersonVersion:1} : {};
        return new Uint8Array(await exportVehicleAssembly(bundle, [], metadata));
    } finally {
        disposeRigBundle(bundle);
    }
}
