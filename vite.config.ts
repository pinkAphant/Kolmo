import { verifiedCatalog, copyStarterAssets } from "./scripts/houseCatalog.ts";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { KOLMO_SINGLETON_DEDUPE, kolmoMcpBridgePlugin } from "./src/vite.ts";

const rootDir = import.meta.dirname;
const sitePublic = resolve(rootDir, "site/public");
const hasWrangler = ["wrangler.toml", "wrangler.json", "wrangler.jsonc"].some((name) => existsSync(resolve(rootDir, name)));

// Keep cf dev self-contained. Only a verified production catalog can
// replace public/house with the curated starter models and R2 URLs.
const houseAssets: import("vite").Plugin = {
  name: "kolmo:house-assets",
  apply: "build",
  applyToEnvironment: env => env.name === "client",
  config() {
    const remote = verifiedCatalog();
    if (!remote) return;
    return {
      environments: { client: { build: { copyPublicDir: false } } },
      define: { "import.meta.env.KOLMO_HOUSE_DIGESTS": JSON.stringify(JSON.stringify(remote)) },
    };
  },
  writeBundle(options) {
    if (!this.environment.config.build.copyPublicDir && options.dir) copyStarterAssets(options.dir);
  },
};

// Rapier compat embeds the same binary it ships on disk. Let wasm-bindgen
// fetch the hashed asset on init instead of parsing base64 in the JS bundle.
const rapierWasm: import("vite").Plugin = {
  name: "kolmo:rapier-wasm",
  apply: "build",
  applyToEnvironment: (environment) => environment.name === "client",
  transform(code, id) {
    if (!id.endsWith("/@dimforge/rapier3d-compat/rapier.mjs")) return;
    const inline = /[\w$]+\.toByteArray\("AGFzbQ[A-Za-z0-9+/=]+"\)\.buffer/;
    if (!inline.test(code)) this.error("Rapier compat initialization changed. Check the WASM asset import.");
    return `import wasmUrl from "./rapier_wasm3d_bg.wasm?url";\n${code.replace(inline, "{module_or_path: wasmUrl}")}`;
  },
};

export default defineConfig({
  base: "/",
  publicDir: existsSync(sitePublic) ? sitePublic : false,
  plugins: [houseAssets, rapierWasm, react(), tailwindcss(), kolmoMcpBridgePlugin(), ...(hasWrangler ? [cloudflare()] : [])],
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
      "@pinkaphant/kolmo/mcp-server": resolve(rootDir, "src/mcp/server.ts"),
      "@pinkaphant/kolmo/mcp": resolve(rootDir, "src/mcp/index.ts"),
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
      "@pinkaphant/kolmo/vehicle-damage": resolve(rootDir, "src/vehicleDamage.ts"),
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
            ...(existsSync(resolve(rootDir, "wheel-lab.html"))
              ? { "wheel-lab": resolve(rootDir, "wheel-lab.html") }
              : {}),
          },
          output: {
            // UI Kit registers R3F elements by constructor name in the station HUDs.
            keepNames: true,
            codeSplitting: {
              includeDependenciesRecursively: false,
              groups: [
                { name: "vendor-rapier", test: /node_modules\/(@dimforge\/rapier3d-compat|@react-three\/rapier)\// },
                { name: "vendor-three-core", test: /node_modules\/three\/build\/three\.core\.js$/ },
                { name: "vendor-three", test: /node_modules\/three\/build\/three\.module\.js$/ },
                { name: "vendor-r3f", test: /node_modules\/@react-three\/fiber\// },
              ],
            },
          },
        },
      },
    },
  },
});
