export type TemplateId = "road" | "longline" | "dust" | "tugline" | "demolition" | "fps";

export interface KolmoSiteModeMeta {
  readonly id: TemplateId;
  readonly label: string;
  readonly shortLabel: string;
  readonly badge: string;
  readonly tagline: string;
  readonly primaryCta: string;
  readonly controlsHint: string;
  readonly cliCmd: string;
}

export const SITE_MODES: readonly KolmoSiteModeMeta[] = [
  {
    id: "road",
    label: "Proving Ground",
    shortLabel: "Sandbox",
    badge: "Sandbox",
    tagline: "Open C12 settlement, Mile High Speedway loop, parked vehicles & live Wheel Toolgun",
    primaryCta: "Enter Sandbox",
    controlsHint: "WASD Move / Drive · Tab Studio · Click Toolgun · F Board / Exit · Esc Menu",
    cliCmd: "npx create-kolmo@latest my-road -t road",
  },
  {
    id: "longline",
    label: "Longline Highway",
    shortLabel: "Longline",
    badge: "Highway",
    tagline: "Endless +Z desert corridor, roadside C12 fuel stops, vehicle swaps & horizon streaming",
    primaryCta: "Hit Highway",
    controlsHint: "WASD Drive · Space Brake · F Swap Car · V Toggle 1P/3P · Esc Menu",
    cliCmd: "npx create-kolmo@latest my-drive -t longline",
  },
  {
    id: "dust",
    label: "Coastal Island",
    shortLabel: "Island",
    badge: "Island",
    tagline: "Gerstner ocean waves, buoyant coastal hatchback, C12 outpost & surf salvage physics",
    primaryCta: "Enter Island",
    controlsHint: "WASD Move / Drive · F Board Car · E Grab / Salvage · V Camera · Esc Menu",
    cliCmd: "npx create-kolmo@latest my-dust -t dust",
  },
  {
    id: "tugline",
    label: "Marina & Tugline",
    shortLabel: "Marina",
    badge: "Maritime",
    tagline: "Offshore Gerstner sea tugboat, 8-float tow-line hydrostatics & harbour crate runs",
    primaryCta: "Launch Boat",
    controlsHint: "WASD Helm & Throttle · Shift Boost · Space Brake · Esc Menu",
    cliCmd: "npx create-kolmo@latest my-tug -t tugline",
  },
  {
    id: "demolition",
    label: "Derby Bowl",
    shortLabel: "Derby",
    badge: "Derby",
    tagline: "128 m concave arena, hinged KHR doors/hoods/bumpers, dyadic sheet-metal crumple & 5 rivals",
    primaryCta: "Enter Derby",
    controlsHint: "WASD Ram & Steer · Shift Booster · R Flip · Esc Menu",
    cliCmd: "npx create-kolmo@latest my-derby -t demolition",
  },
  {
    id: "fps",
    label: "Core Vault",
    shortLabel: "Core Vault",
    badge: "Arena",
    tagline: "First-person shatter arena with articulated humanoid rig, sidearm & crystalline cores",
    primaryCta: "Enter Vault",
    controlsHint: "WASD Move · Space Jump · Click Fire · Esc Menu",
    cliCmd: "npm run dev",
  },
];

export function getSiteModeMeta(id: TemplateId): KolmoSiteModeMeta {
  return SITE_MODES.find((m) => m.id === id) ?? SITE_MODES[0]!;
}

export function resolveInitialSiteMode(search: string): TemplateId {
  const params = new URLSearchParams(search);
  const raw = (params.get("play") ?? params.get("mode") ?? params.get("view") ?? "").toLowerCase();
  if (raw === "sandbox" || raw === "proving-ground") return "road";
  if (raw === "marina") return "tugline";
  if (raw === "editor" || raw === "world" || raw === "island") return "dust";
  const match = SITE_MODES.find((m) => m.id === raw);
  return match ? match.id : "road";
}

export function shouldShowTitleOnBoot(search: string): boolean {
  const params = new URLSearchParams(search);
  if (
    params.get("autostart") === "1" ||
    params.has("play") ||
    params.has("mode") ||
    params.has("view")
  ) {
    return false;
  }
  return true;
}
