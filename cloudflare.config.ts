import { bindings, defineConfig, exports } from "cf/config";

export default defineConfig({
  worker: {
    name: "kolmo",
    entrypoint: "site/worker.ts",
    compatibilityDate: "2026-03-01",
    observability: {
      enabled: true,
      traces: {
        enabled: true,
      },
    },
    assets: {
      notFoundHandling: "single-page-application",
      runWorkerFirst: ["/api/*", "/assets/*", "/parties/*", "/manifest.webmanifest", "/icon.svg"],
    },
    exports: {
      KolmoRoom: exports.durableObject({ storage: "sqlite" }),
    },
    env: {
      ASSETS: bindings.assets(),
      KOLMO_ASSETS: bindings.r2({ name: "kolmo-assets" }),
      KHR3_ASSETS: bindings.r2({ name: "khr3-assets" }),
      KolmoRoom: bindings.durableObject({ worker: "kolmo", exportName: "KolmoRoom" }),
    },
  },
});
