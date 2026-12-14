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
      notFoundHandling: "single-page-application",
      runWorkerFirst: [
        "/api/*",
        "/parties/*",
        "/assets/*",
        "/manifest.webmanifest",
        "/icon.svg",
        "/icon-180.png",
        "/icon-192.png",
        "/icon-512.png",
        "/wheel-lab",
      ],
    },
    exports: {
      KolmoRoom: exports.durableObject({ storage: "sqlite" }),
    },
    env: {
      ASSETS: bindings.assets(),
      KOLMO_ASSETS: bindings.r2({ name: "kolmo-assets" }),
      KolmoRoom: bindings.durableObject({ worker: "kolmo", exportName: "KolmoRoom" }),
    },
  },
});
