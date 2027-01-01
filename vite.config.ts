import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { KOLMO_SINGLETON_DEDUPE } from "./src/vite.ts";

const rootDir = import.meta.dirname;
const sitePublic = resolve(rootDir, "site/public");
const hasCloudflareConfig = !process.env.KOLMO_CAD_ONLY && existsSync(resolve(rootDir, "cloudflare.config.ts"));
const workerThreeUrlGuard: import("vite").Plugin = {
  name: "kolmo:worker-three-url-guard",
  applyToEnvironment: (environment) => environment.name !== "client",
  transform(code, id) {
    const cleanId = id.replaceAll("\\", "/");
    if (
      !cleanId.endsWith("/three/examples/jsm/loaders/DRACOLoader.js") &&
      !cleanId.endsWith("/three/examples/jsm/loaders/KTX2Loader.js")
    ) {
      return;
    }
    return code.replaceAll("import.meta.url", '(import.meta.url || "https://kolmo.local/")');
  },
};

const cadRoutePlugin: import("vite").Plugin = {
  name: "kolmo:cad-route",
  configureServer(server) {
    server.middlewares.use((req, _res, next) => {
      if (req.url) {
        const [pathname, query] = req.url.split("?");
        if (pathname === "/cad" || pathname === "/cad/") {
          req.url = `/cad.html${query ? `?${query}` : ""}`;
        } else if (pathname === "/world" || pathname === "/world/") {
          req.url = `/world.html${query ? `?${query}` : ""}`;
        }
      }
      next();
    });
  },
  configurePreviewServer(server) {
    server.middlewares.use((req, _res, next) => {
      if (req.url) {
        const [pathname, query] = req.url.split("?");
        if (pathname === "/cad" || pathname === "/cad/") {
          req.url = `/cad.html${query ? `?${query}` : ""}`;
        } else if (pathname === "/world" || pathname === "/world/") {
          req.url = `/world.html${query ? `?${query}` : ""}`;
        }
      }
      next();
    });
  },
};

export default defineConfig({
  base: "/",
  publicDir: existsSync(sitePublic) ? sitePublic : false,
  plugins: [workerThreeUrlGuard, cadRoutePlugin, react(), tailwindcss(), ...(hasCloudflareConfig ? [cloudflare()] : [])],
  resolve: {
    alias: {
      "@pinkaphant/kolmo/aircraft": resolve(rootDir, "src/aircraft/index.ts"),
      "@pinkaphant/kolmo/authoring": resolve(rootDir, "src/authoring/index.ts"),
      "@pinkaphant/kolmo/blades": resolve(rootDir, "src/blades/index.ts"),
      "@pinkaphant/kolmo/buildings": resolve(rootDir, "src/buildings/index.ts"),
      "@pinkaphant/kolmo/cad": resolve(rootDir, "src/cad/index.ts"),
      "@pinkaphant/kolmo/cars": resolve(rootDir, "src/cars/index.ts"),
      "@pinkaphant/kolmo/decals": resolve(rootDir, "src/decals.ts"),
      "@pinkaphant/kolmo/firearms": resolve(rootDir, "src/firearms/index.ts"),
      "@pinkaphant/kolmo/gate": resolve(rootDir, "src/gate.ts"),
      "@pinkaphant/kolmo/people": resolve(rootDir, "src/people/index.ts"),
      "@pinkaphant/kolmo/remix": resolve(rootDir, "src/remix.ts"),
      "@pinkaphant/kolmo/screens": resolve(rootDir, "src/screens/index.ts"),
      "@pinkaphant/kolmo/vault": resolve(rootDir, "src/vault/index.ts"),
      "@pinkaphant/kolmo/vite": resolve(rootDir, "src/vite.ts"),
      "@pinkaphant/kolmo/water": resolve(rootDir, "src/water/index.ts"),
      "@pinkaphant/kolmo/watercraft": resolve(rootDir, "src/watercraft/index.ts"),
      "@pinkaphant/kolmo": resolve(rootDir, "src/index.ts"),
    },
    dedupe: KOLMO_SINGLETON_DEDUPE,
  },
  environments: {
    client: {
      build: {
        target: "es2022",
        assetsDir: "static",
        rolldownOptions: {
          input: {
            index: resolve(rootDir, "index.html"),
            cad: resolve(rootDir, "cad.html"),
            world: resolve(rootDir, "world.html"),
          },
          output: {
            // UI Kit registers R3F elements by constructor name in the station HUDs.
            keepNames: true,
          },
        },
      },
    },
  },
});
