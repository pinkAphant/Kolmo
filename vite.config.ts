import { resolve } from "node:path";
import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { KOLMO_SINGLETON_DEDUPE, kolmoMcpBridgePlugin } from "./src/vite.ts";

const rootDir = import.meta.dirname;

function resolveVendorChunk(id: string): string | undefined {
  if (!id.includes("node_modules")) return undefined;
  if (id.includes("/@dimforge/rapier3d-compat/") || id.includes("/@react-three/rapier/")) {
    return "vendor-rapier";
  }
  if (
    id.includes("/@react-three/uikit/") ||
    id.includes("/@preact/signals-core/") ||
    id.includes("/yoga-layout/")
  ) {
    return "vendor-uikit";
  }
  if (id.includes("/three/") || id.includes("/three-mesh-bvh/") || id.includes("/three-stdlib/")) {
    return "vendor-three";
  }
  if (
    id.includes("/@react-three/") ||
    id.includes("/@pinkaphant/ecctrl/") ||
    id.includes("/@khr3/")
  ) {
    return "vendor-r3f";
  }
  return undefined;
}

export default defineConfig({
  base: "/",
  publicDir: false,
  plugins: [react(), kolmoMcpBridgePlugin(), cloudflare()],
  resolve: {
    alias: {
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
      "@pinkaphant/kolmo/world": resolve(rootDir, "src/world.ts"),
      "@pinkaphant/kolmo": resolve(rootDir, "src/index.ts"),
    },
    dedupe: KOLMO_SINGLETON_DEDUPE,
  },
  environments: {
    client: {
      build: {
        target: "es2022",
        assetsDir: "static",
        chunkSizeWarningLimit: 1000,
        rollupOptions: {
          input: {
            index: resolve(rootDir, "index.html"),
            "wheel-lab": resolve(rootDir, "wheel-lab.html"),
          },
          output: {
            manualChunks: resolveVendorChunk,
          },
        },
      },
    },
  },
});
