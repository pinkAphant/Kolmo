import { defineConfig } from "vite";
import * as path from "node:path";

export default defineConfig({
  publicDir: false,
  build: {
    minify: false,
    sourcemap: true,
    target: "es2022",
    emptyOutDir: true,
    lib: {
      formats: ["es"],
      entry: {
        index: "src/index.ts",
        node: "src/node.ts",
        aircraft: "src/aircraft/index.ts",
        authoring: "src/authoring/index.ts",
        blades: "src/blades/index.ts",
        buildings: "src/buildings/index.ts",
        cad: "src/cad/index.ts",
        cars: "src/cars/index.ts",
        decals: "src/decals.ts",
        firearms: "src/firearms/index.ts",
        gate: "src/gate.ts",
        people: "src/people/index.ts",
        remix: "src/remix.ts",
        screens: "src/screens/index.ts",
        vault: "src/vault/index.ts",
        vite: "src/vite.ts",
        water: "src/water/index.ts",
        watercraft: "src/watercraft/index.ts",
      },
      fileName: (_format, entryName) => `${entryName}.js`,
    },
    rollupOptions: {
      external: (id) =>
        !id.startsWith(".") &&
        !path.isAbsolute(id),
    },
  },
});
