import { create } from "zustand";

export type SiteModeId = "arcade";

export interface KolmoSiteModeMeta {
  readonly id: SiteModeId;
  readonly label: string;
  readonly shortLabel: string;
  readonly tagline: string;
  readonly primaryCta: string;
  readonly controlsHint: string;
}

export const SITE_MODES: readonly KolmoSiteModeMeta[] = [
  {
    id: "arcade",
    label: "Arcade Maker",
    shortLabel: "Arcade",
    tagline: "Lay out the hall and route content to each display",
    primaryCta: "Open Maker",
    controlsHint: "Select a cabinet · Edit its display · Esc Menu",
  },
];

export function getSiteModeMeta(id: SiteModeId): KolmoSiteModeMeta {
  return SITE_MODES.find((m) => m.id === id) ?? SITE_MODES[0]!;
}

function requestedMode(search: string): string {
  const params = new URLSearchParams(search);
  return (params.get("play") ?? params.get("mode") ?? params.get("view") ?? "").toLowerCase();
}

export function resolveInitialSiteMode(search: string): SiteModeId {
  const raw = requestedMode(search);
  return SITE_MODES.find((m) => m.id === raw)?.id ?? "arcade";
}

export function shouldShowTitleOnBoot(search: string): boolean {
  const raw = requestedMode(search);
  return new URLSearchParams(search).get("menu") === "1" || !SITE_MODES.some((m) => m.id === raw);
}

function syncMenuDocumentFlag(open: boolean): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.kolmoMenuOpen = open ? "true" : "false";
  window.dispatchEvent(new CustomEvent("kolmo:menu-state", { detail: { open } }));
}

function syncPlayQuery(id: SiteModeId, playing: boolean): void {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  url.searchParams.delete("mode");
  url.searchParams.delete("view");
  url.searchParams.set("play", id);
  if (playing) url.searchParams.delete("menu");
  else url.searchParams.set("menu", "1");
  window.history.replaceState(null, "", url.toString());
}

export interface SiteLauncherState {
  active: SiteModeId;
  resumeView: SiteModeId | null;
  menuOpen: boolean;
  selectView: (next: SiteModeId) => void;
  start: (target?: SiteModeId) => void;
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
  resumeView: null,
  menuOpen: initialMenuOpen,
  selectView: (next) => {
    const { menuOpen } = get();
    set({ active: next });
    if (!menuOpen) syncPlayQuery(next, true);
  },
  start: (target) => {
    const resolved = target ?? get().active;
    set({ active: resolved, resumeView: null, menuOpen: false });
    syncMenuDocumentFlag(false);
    syncPlayQuery(resolved, true);
  },
  openMenu: () => {
    if (typeof document !== "undefined" && document.pointerLockElement) {
      document.exitPointerLock();
    }
    if (get().menuOpen) return;
    set({ menuOpen: true, resumeView: get().active });
    syncMenuDocumentFlag(true);
    syncPlayQuery(get().active, false);
  },
  syncFromLocation: (search) => {
    const nextMenuOpen = shouldShowTitleOnBoot(search);
    set({
      active: resolveInitialSiteMode(search),
      resumeView: null,
      menuOpen: nextMenuOpen,
    });
    syncMenuDocumentFlag(nextMenuOpen);
  },
}));
