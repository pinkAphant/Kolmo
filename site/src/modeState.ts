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
    label: "Speedway",
    shortLabel: "Speedway",
    badge: "Track",
    tagline: "Oval loop, settlement & parked cars",
    primaryCta: "Play",
    controlsHint: "WASD Move / Drive · Tab Studio · F Board / Exit · Esc Menu",
    cliCmd: "npx create-kolmo@latest my-road -t road",
  },
  {
    id: "longline",
    label: "Longline",
    shortLabel: "Longline",
    badge: "Highway",
    tagline: "Endless desert highway & roadside stops",
    primaryCta: "Play",
    controlsHint: "WASD Drive · Space Brake · F Swap Car · V Camera · Esc Menu",
    cliCmd: "npx create-kolmo@latest my-drive -t longline",
  },
  {
    id: "dust",
    label: "Coastal Island",
    shortLabel: "Island",
    badge: "Ocean",
    tagline: "Ocean surf, outpost & coastal cars",
    primaryCta: "Play",
    controlsHint: "WASD Move / Drive · F Board Car · E Grab · V Camera · Esc Menu",
    cliCmd: "npx create-kolmo@latest my-dust -t dust",
  },
  {
    id: "tugline",
    label: "Marina",
    shortLabel: "Marina",
    badge: "Harbour",
    tagline: "Sea tugboat, tow line & harbour swells",
    primaryCta: "Play",
    controlsHint: "WASD Helm & Throttle · Shift Boost · Space Brake · Esc Menu",
    cliCmd: "npx create-kolmo@latest my-tug -t tugline",
  },
  {
    id: "demolition",
    label: "Derby Bowl",
    shortLabel: "Derby",
    badge: "Arena",
    tagline: "6-car arena, breakaway panels & boosters",
    primaryCta: "Play",
    controlsHint: "WASD Ram & Steer · Shift Booster · R Flip · Esc Menu",
    cliCmd: "npx create-kolmo@latest my-derby -t demolition",
  },
  {
    id: "fps",
    label: "Core Vault",
    shortLabel: "Vault",
    badge: "1P",
    tagline: "First-person shatter vault",
    primaryCta: "Play",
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
