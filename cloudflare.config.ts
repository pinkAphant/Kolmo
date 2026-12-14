import { bindings, defineConfig } from "cf/config";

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
      runWorkerFirst: ["/api/*", "/assets/*", "/manifest.webmanifest", "/icon.svg"],
    },
    env: {
      ASSETS: bindings.assets(),
      KOLMO_ASSETS: bindings.r2({ name: "kolmo-assets" }),
      KHR3_ASSETS: bindings.r2({ name: "khr3-assets" }),
    },
  },
});
