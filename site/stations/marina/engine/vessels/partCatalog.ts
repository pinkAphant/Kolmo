import type { VesselId } from "./types.js";

export interface PartVariantOption {
  id: string;
  label: string;
}

export interface SocketPartCatalog {
  id: string;
  label: string;
  defaultVariantId: string;
  variants: readonly PartVariantOption[];
}

export const VESSEL_PART_CATALOG = {
  jetski: [
    {
      id: "rider-seat",
      label: "Saddle",
      defaultVariantId: "touring-saddle",
      variants: [
        { id: "touring-saddle", label: "Touring / supported" },
        { id: "sport-saddle", label: "Sport / low profile" },
      ],
    },
    {
      id: "waterjet",
      label: "Steering nozzle",
      defaultVariantId: "standard-nozzle",
      variants: [
        { id: "standard-nozzle", label: "Standard / 7.2 kN" },
        { id: "high-flow-nozzle", label: "High-flow / 8.4 kN" },
      ],
    },
  ],
} as const satisfies Partial<Record<VesselId, readonly SocketPartCatalog[]>>;
