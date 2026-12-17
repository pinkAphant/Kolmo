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
        arcade: "src/arcade/index.ts",
        aircraft: "src/aircraft/index.ts",
        authoring: "src/authoring/index.ts",
        blades: "src/blades/index.ts",
        buildings: "src/buildings/index.ts",
        cad: "src/cad/index.ts",
        cars: "src/cars/index.ts",
        decals: "src/decals.ts",
        ecs: "src/ecs/index.ts",
        "ecs-headless": "src/ecs/headless.ts",
        firearms: "src/firearms/index.ts",
        gate: "src/gate.ts",
        mcp: "src/mcp/index.ts",
        "mcp-server": "src/mcp/server.ts",
        net: "src/net/index.ts",
        "net-server": "src/net/roomServer.ts",
        people: "src/people/index.ts",
        radar: "src/radar.ts",
        replay: "src/replay/index.ts",
        remix: "src/remix.ts",
        screens: "src/screens/index.ts",
        shatter: "src/shatter.ts",
        suika: "src/Suika.tsx",
        tsl: "src/tsl/index.ts",
        vault: "src/vault/index.ts",
        vehicleDamage: "src/vehicleDamage.ts",
        vite: "src/vite.ts",
        water: "src/water/index.ts",
        "water-react": "src/water/react.ts",
        watercraft: "src/watercraft/index.ts",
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
