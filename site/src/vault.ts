// Kolmo's asset vault: the kolmo-assets R2 bucket the Worker serves at /assets, or VITE_KOLMO_VAULT_URL.
// One client and one index for the whole page, so the editor and the world share the listing.
import { createAssetVault } from "../../src/vault/client.ts";
import { vaultIndex } from "../../src/vault/catalog.ts";

export const vault = createAssetVault();
export const readVault = vaultIndex(vault);
