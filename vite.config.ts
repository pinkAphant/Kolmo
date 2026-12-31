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
// Rapier compat embeds the same binary it ships on disk. Let wasm-bindgen
// fetch the hashed asset on init instead of parsing base64 in the JS bundle.
const rapierWasm: import("vite").Plugin = {
  name: "kolmo:rapier-wasm",
  apply: "build",
  applyToEnvironment: (environment) => environment.name === "client",
  transform(code, id) {
    const cleanId = id.replaceAll("\\", "/");
    if (
      !cleanId.endsWith("/@pinkaphant/rapier3d-simd-compat/dist/rapier.mjs")
    ) {
      return;
    }
    const inline = /[\w$]+\.toByteArray\("AGFzbQ[A-Za-z0-9+/=]+"\)\.buffer/;
    if (!inline.test(code)) this.error("Rapier compat initialization changed. Check the WASM asset import.");
    return `import wasmUrl from "./rapier_wasm3d_bg.wasm?url";\n${code.replace(inline, "wasmUrl")}`;
  },
};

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
        }
      }
      next();
    });
  },
};

export default defineConfig({
  base: "/",
  define: {
    __KOLMO_SOUNDTRACK__: JSON.stringify(existsSync(resolve(sitePublic, "audio/pifreak-1999-stock-photo-type-beat.ogg"))
      ? "/audio/pifreak-1999-stock-photo-type-beat.ogg" : null),
  },
  publicDir: existsSync(sitePublic) ? sitePublic : false,
  plugins: [workerThreeUrlGuard, cadRoutePlugin, rapierWasm, react(), tailwindcss(), ...(hasCloudflareConfig ? [cloudflare()] : [])],
  resolve: {
    alias: {
      "@pinkaphant/kolmo/arcade": resolve(rootDir, "src/arcade/index.ts"),
      "@pinkaphant/kolmo/aircraft": resolve(rootDir, "src/aircraft/index.ts"),
      "@pinkaphant/kolmo/authoring": resolve(rootDir, "src/authoring/index.ts"),
      "@pinkaphant/kolmo/blades": resolve(rootDir, "src/blades/index.ts"),
      "@pinkaphant/kolmo/buildings": resolve(rootDir, "src/buildings/index.ts"),
      "@pinkaphant/kolmo/cad": resolve(rootDir, "src/cad/index.ts"),
      "@pinkaphant/kolmo/cars": resolve(rootDir, "src/cars/index.ts"),
      "@pinkaphant/kolmo/decals": resolve(rootDir, "src/decals.ts"),
      "@pinkaphant/kolmo/ecs/headless": resolve(rootDir, "src/ecs/headless.ts"),
      "@pinkaphant/kolmo/ecs": resolve(rootDir, "src/ecs/index.ts"),
      "@pinkaphant/kolmo/firearms": resolve(rootDir, "src/firearms/index.ts"),
      "@pinkaphant/kolmo/gate": resolve(rootDir, "src/gate.ts"),
      "@pinkaphant/kolmo/net/server": resolve(rootDir, "src/net/roomServer.ts"),
      "@pinkaphant/kolmo/net": resolve(rootDir, "src/net/index.ts"),
      "@pinkaphant/kolmo/people": resolve(rootDir, "src/people/index.ts"),
      "@pinkaphant/kolmo/radar": resolve(rootDir, "src/radar.ts"),
      "@pinkaphant/kolmo/remix": resolve(rootDir, "src/remix.ts"),
      "@pinkaphant/kolmo/replay": resolve(rootDir, "src/replay/index.ts"),
      "@pinkaphant/kolmo/screens": resolve(rootDir, "src/screens/index.ts"),
      "@pinkaphant/kolmo/shatter": resolve(rootDir, "src/shatter.ts"),
      "@pinkaphant/kolmo/suika": resolve(rootDir, "src/Suika.tsx"),
      "@pinkaphant/kolmo/tsl": resolve(rootDir, "src/tsl/index.ts"),
      "@pinkaphant/kolmo/vault": resolve(rootDir, "src/vault/index.ts"),
      "@pinkaphant/kolmo/vite": resolve(rootDir, "src/vite.ts"),
      "@pinkaphant/kolmo/water/react": resolve(rootDir, "src/water/react.ts"),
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
