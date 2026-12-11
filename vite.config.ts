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
        autorig: "src/autorig.ts",
        authoring: "src/authoring/index.ts",
        cad: "src/cad/index.ts",
        cars: "src/cars/index.ts",
        decals: "src/decals.ts",
        ecs: "src/ecs/index.ts",
        gate: "src/gate.ts",
        mcp: "src/mcp/index.ts",
        "mcp-server": "src/mcp/server.ts",
        radar: "src/radar.ts",
        replay: "src/replay/index.ts",
        remix: "src/remix.ts",
        shatter: "src/shatter.ts",
        suika: "src/suika.tsx",
        vault: "src/vault/index.ts",
        vite: "src/vite.ts",
        water: "src/water.ts",
        "water-react": "src/water-react.ts",
        world: "src/world.ts",
      },
      fileName: (_format, entryName) => `${entryName}.js`,
    },
    rollupOptions: {
      external: (id) =>
        !id.startsWith(".") &&
        !path.isAbsolute(id) &&
        id !== "maath" &&
        !id.startsWith("maath/"),
    },
  },
});
