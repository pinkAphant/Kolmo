import { create } from "zustand";

export type TemplateId = "road" | "longline" | "dust" | "tugline" | "demolition" | "fps";
export type StudioTabId = "catalog" | "import" | "tools" | "person";

export interface KolmoSiteModeMeta {
  readonly id: TemplateId;
  readonly label: string;
  readonly shortLabel: string;
  readonly badge: string;
  readonly tagline: string;
  readonly primaryCta: string;
  readonly controlsHint: string;
  readonly cliCmd: string;
  readonly supportsToolgun: boolean;
}

export const SITE_MODES: readonly KolmoSiteModeMeta[] = [
  {
    id: "road",
    label: "Speedway",
    shortLabel: "Speedway",
    badge: "Track",
    tagline: "Drive, crash-test, or wield the Toolgun across the oval loop & settlement",
    primaryCta: "Start Driving",
    controlsHint: "WASD Drive · Space Brake · F Board / Exit · L Headlights · Tab Studio · R Reset · Esc Menu",
    cliCmd: "npx create-kolmo@latest my-road -t road",
    supportsToolgun: true,
  },
  {
    id: "longline",
    label: "Longline",
    shortLabel: "Longline",
    badge: "Highway",
    tagline: "Cruise an endless desert highway past roadside stops & dunes",
    primaryCta: "Drive Highway",
    controlsHint: "WASD Drive · Space Brake · F Board / Exit · L Headlights · V Camera · R Recover · Esc Menu",
    cliCmd: "npx create-kolmo@latest my-drive -t longline",
    supportsToolgun: true,
  },
  {
    id: "dust",
    label: "Coastal Island",
    shortLabel: "Island",
    badge: "Ocean",
    tagline: "Explore live ocean surf, coastal roads, outposts & parked cars",
    primaryCta: "Explore Island",
    controlsHint: "WASD Move / Drive · F Board / Exit · L Headlights · V Camera · Tab Studio · R Reset · Esc Menu",
    cliCmd: "npx create-kolmo@latest my-dust -t dust",
    supportsToolgun: true,
  },
  {
    id: "tugline",
    label: "Marina",
    shortLabel: "Marina",
    badge: "Harbour",
    tagline: "Helm the sea tugboat & tow line over live Gerstner harbour swells",
    primaryCta: "Launch Boat",
    controlsHint: "WASD / Arrows Helm · 1–3 Sea · Space Pause · R Restart · Esc Menu",
    cliCmd: "npx create-kolmo@latest my-tug -t tugline",
    supportsToolgun: false,
  },
  {
    id: "demolition",
    label: "Derby Bowl",
    shortLabel: "Derby",
    badge: "Arena",
    tagline: "Ram 6 procedural cars with breakaway panels & twin rocket boosters",
    primaryCta: "Enter Derby",
    controlsHint: "WASD Ram & Steer · Shift Booster · L Headlights · R Flip / Reset · B New Bout · Esc Menu",
    cliCmd: "npx create-kolmo@latest my-derby -t demolition",
    supportsToolgun: true,
  },
  {
    id: "fps",
    label: "Core Vault",
    shortLabel: "Vault",
    badge: "1P",
    tagline: "Shatter monolithic glass & breach targets in the first-person vault",
    primaryCta: "Enter Vault",
    controlsHint: "WASD Move · Space Jump · Click Fire · Esc Menu",
    cliCmd: "npm run dev",
    supportsToolgun: false,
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

function syncMenuDocumentFlag(open: boolean): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.kolmoMenuOpen = open ? "true" : "false";
  window.dispatchEvent(new CustomEvent("kolmo:menu-state", { detail: { open } }));
}

function syncPlayQuery(id: TemplateId, playing: boolean): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (playing) {
    url.searchParams.set("play", id);
  } else {
    url.searchParams.delete("play");
  }
  window.history.replaceState(null, "", url.toString());
}

export interface SiteLauncherState {
  active: TemplateId;
  menuOpen: boolean;
  hasStarted: boolean;
  selectView: (next: TemplateId) => void;
  start: (target?: TemplateId) => void;
  openStudio: (tab: StudioTabId) => void;
  openMenu: () => void;
  syncFromLocation: (search: string) => void;
}

const initialSearch = typeof window !== "undefined" ? window.location.search : "";
const initialMenuOpen = shouldShowTitleOnBoot(initialSearch);
if (typeof document !== "undefined") {
  document.documentElement.dataset.kolmoMenuOpen = initialMenuOpen ? "true" : "false";
}

export const useSiteLauncherStore = create<SiteLauncherState>((set, get) => ({
  active: resolveInitialSiteMode(initialSearch),
  menuOpen: initialMenuOpen,
  hasStarted: !initialMenuOpen,
  selectView: (next) => {
    const { menuOpen } = get();
    set({ active: next });
    if (!menuOpen) syncPlayQuery(next, true);
  },
  start: (target) => {
    const resolved = target ?? get().active;
    if (typeof window !== "undefined") {
      (window as Window & { __kolmoPendingStudioTab?: StudioTabId | null }).__kolmoPendingStudioTab = null;
    }
    set({ active: resolved, hasStarted: true, menuOpen: false });
    syncMenuDocumentFlag(false);
    syncPlayQuery(resolved, true);
  },
  openStudio: (tab) => {
    const { active } = get();
    if (!getSiteModeMeta(active).supportsToolgun) return;
    if (typeof window !== "undefined") {
      (window as Window & { __kolmoPendingStudioTab?: StudioTabId | null }).__kolmoPendingStudioTab = tab;
    }
    set({ hasStarted: true, menuOpen: false });
    syncMenuDocumentFlag(false);
    syncPlayQuery(active, true);
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("kolmo:toggle-studio", { detail: { tab } }));
    }
  },
  openMenu: () => {
    if (typeof document !== "undefined" && document.pointerLockElement) {
      document.exitPointerLock();
    }
    set({ menuOpen: true });
    syncMenuDocumentFlag(true);
    syncPlayQuery(get().active, false);
  },
  syncFromLocation: (search) => {
    const nextMenuOpen = shouldShowTitleOnBoot(search);
    set({
      active: resolveInitialSiteMode(search),
      menuOpen: nextMenuOpen,
      hasStarted: get().hasStarted || !nextMenuOpen,
    });
    syncMenuDocumentFlag(nextMenuOpen);
  },
}));
