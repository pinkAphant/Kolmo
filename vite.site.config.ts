import { resolve } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  root: resolve(__dirname, "site"),
  base: "./",
  plugins: [react()],
  resolve: {
    alias: {
      "@pinkaphant/kolmo/aircraft": resolve(__dirname, "src/aircraft/index.ts"),
      "@pinkaphant/kolmo/blades": resolve(__dirname, "src/melee/index.ts"),
      "@pinkaphant/kolmo/buildings": resolve(__dirname, "src/buildings/index.ts"),
      "@pinkaphant/kolmo/cad": resolve(__dirname, "src/cad/index.ts"),
      "@pinkaphant/kolmo/cars": resolve(__dirname, "src/cars/index.ts"),
      "@pinkaphant/kolmo/decals": resolve(__dirname, "src/decals.ts"),
      "@pinkaphant/kolmo/ecs": resolve(__dirname, "src/ecs/index.ts"),
      "@pinkaphant/kolmo/firearms": resolve(__dirname, "src/armory/index.ts"),
      "@pinkaphant/kolmo/gate": resolve(__dirname, "src/gate.ts"),
      "@pinkaphant/kolmo/mcp": resolve(__dirname, "src/mcp/index.ts"),
      "@pinkaphant/kolmo/people": resolve(__dirname, "src/people/index.ts"),
      "@pinkaphant/kolmo/radar": resolve(__dirname, "src/radar.ts"),
      "@pinkaphant/kolmo/replay": resolve(__dirname, "src/replay/index.ts"),
      "@pinkaphant/kolmo/screens": resolve(__dirname, "src/screens/index.ts"),
      "@pinkaphant/kolmo/shatter": resolve(__dirname, "src/shatter.ts"),
      "@pinkaphant/kolmo/suika": resolve(__dirname, "src/suika.tsx"),
      "@pinkaphant/kolmo/tsl": resolve(__dirname, "src/tsl/index.ts"),
      "@pinkaphant/kolmo/vault": resolve(__dirname, "src/vault/index.ts"),
      "@pinkaphant/kolmo/vehicle-damage": resolve(__dirname, "src/vehicleDamage.ts"),
      "@pinkaphant/kolmo/water/react": resolve(__dirname, "src/water-react.ts"),
      "@pinkaphant/kolmo/water": resolve(__dirname, "src/water/index.ts"),
      "@pinkaphant/kolmo/watercraft": resolve(__dirname, "src/watercraft/index.ts"),
      "@pinkaphant/kolmo/world": resolve(__dirname, "src/world.ts"),
      "@pinkaphant/kolmo": resolve(__dirname, "src/index.ts"),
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
  build: {
    target: "es2022",
    outDir: resolve(__dirname, "dist-site"),
    emptyOutDir: true,
    chunkSizeWarningLimit: 5000,
    rollupOptions: {
      input: {
        main: resolve(__dirname, "site/index.html"),
        wheelLab: resolve(__dirname, "site/wheel-lab.html"),
      },
    },
  },
});
