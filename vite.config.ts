import { resolve } from "node:path";
import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const rootDir = import.meta.dirname;

export default defineConfig({
  base: "./",
  publicDir: false,
  plugins: [react(), cloudflare()],
  resolve: {
    alias: {
      "@pinkaphant/kolmo/aircraft": resolve(rootDir, "src/aircraft/index.ts"),
      "@pinkaphant/kolmo/blades": resolve(rootDir, "src/blades/index.ts"),
      "@pinkaphant/kolmo/buildings": resolve(rootDir, "src/buildings/index.ts"),
      "@pinkaphant/kolmo/cad": resolve(rootDir, "src/cad/index.ts"),
      "@pinkaphant/kolmo/cars": resolve(rootDir, "src/cars/index.ts"),
      "@pinkaphant/kolmo/decals": resolve(rootDir, "src/decals.ts"),
      "@pinkaphant/kolmo/ecs": resolve(rootDir, "src/ecs/index.ts"),
      "@pinkaphant/kolmo/firearms": resolve(rootDir, "src/firearms/index.ts"),
      "@pinkaphant/kolmo/gate": resolve(rootDir, "src/gate.ts"),
      "@pinkaphant/kolmo/mcp": resolve(rootDir, "src/mcp/index.ts"),
      "@pinkaphant/kolmo/people": resolve(rootDir, "src/people/index.ts"),
      "@pinkaphant/kolmo/radar": resolve(rootDir, "src/radar.ts"),
      "@pinkaphant/kolmo/replay": resolve(rootDir, "src/replay/index.ts"),
      "@pinkaphant/kolmo/screens": resolve(rootDir, "src/screens/index.ts"),
      "@pinkaphant/kolmo/shatter": resolve(rootDir, "src/shatter.ts"),
      "@pinkaphant/kolmo/suika": resolve(rootDir, "src/Suika.tsx"),
      "@pinkaphant/kolmo/tsl": resolve(rootDir, "src/tsl/index.ts"),
      "@pinkaphant/kolmo/vault": resolve(rootDir, "src/vault/index.ts"),
      "@pinkaphant/kolmo/vehicle-damage": resolve(rootDir, "src/vehicleDamage.ts"),
      "@pinkaphant/kolmo/water/react": resolve(rootDir, "src/water/react.ts"),
      "@pinkaphant/kolmo/water": resolve(rootDir, "src/water/index.ts"),
      "@pinkaphant/kolmo/watercraft": resolve(rootDir, "src/watercraft/index.ts"),
      "@pinkaphant/kolmo/world": resolve(rootDir, "src/world.ts"),
      "@pinkaphant/kolmo": resolve(rootDir, "src/index.ts"),
    },
    dedupe: [
      "react",
      "react-dom",
      "three",
      "@react-three/fiber",
      "@react-three/drei",
      "@react-three/rapier",
      "@dimforge/rapier3d-compat",
      "@pinkaphant/ecctrl",
      "@khr3/core",
      "koota",
      "zustand",
    ],
  },
  environments: {
    client: {
      build: {
        target: "es2022",
        chunkSizeWarningLimit: 5000,
        rollupOptions: {
          input: {
            index: resolve(rootDir, "index.html"),
            "wheel-lab": resolve(rootDir, "wheel-lab.html"),
          },
        },
      },
    },
  },
});
