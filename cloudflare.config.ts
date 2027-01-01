import { bindings, defineConfig, exports } from "cf/config";

export default defineConfig({
  worker: {
    name: "kolmo",
    entrypoint: "site/workerEntry.ts",
    compatibilityDate: "2026-03-01",
    observability: {
      enabled: true,
      traces: {
        enabled: true,
      },
    },
    assets: {
      runWorkerFirst: ["/api", "/api/*", "/parties/*", "/assets/*", "/admin/*"],
    },
    exports: {
      WorkshopProject: exports.durableObject({ storage: "sqlite" }),
      KolmoRoom: { type: "durable-object", state: "deleted" },
    },
    env: {
      WorkshopProject: bindings.durableObject({ worker: "kolmo", exportName: "WorkshopProject" }),
      WORKSHOP_FILES: bindings.r2({ name: "kolmo-workshop-private" }),
      ASSETS: bindings.assets(),
      KOLMO_ASSETS: bindings.r2({ name: "kolmo-assets" }),
    },
  },
});
