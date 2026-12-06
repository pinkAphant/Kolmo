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
        cars: "src/cars/index.ts",
        ecs: "src/ecs/index.ts",
        mcp: "src/mcp/index.ts",
        "mcp-server": "src/mcp/server.ts",
        radar: "src/radar.ts",
        replay: "src/replay/index.ts",
        vault: "src/vault/index.ts",
        vite: "src/vite.ts",
        water: "src/water.ts",
        "water-gpu": "src/water-gpu.ts",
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
