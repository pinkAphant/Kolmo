import { resolve } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  root: resolve(__dirname, "site"),
  base: "./",
  plugins: [react()],
  resolve: {
    alias: {
      "@pinkaphant/kolmo/gate": resolve(__dirname, "src/gate.ts"),
      "@pinkaphant/kolmo/vault": resolve(__dirname, "src/vault.ts"),
      "@pinkaphant/kolmo/mcp": resolve(__dirname, "src/mcp.ts"),
      "@pinkaphant/kolmo/replay": resolve(__dirname, "src/replay.ts"),
      "@pinkaphant/kolmo": resolve(__dirname, "src/index.ts"),
    },
    dedupe: [
      "react",
      "react-dom",
      "three",
      "@react-three/fiber",
      "@react-three/drei",
      "@react-three/rapier",
      "koota",
      "zustand",
    ],
  },
  build: {
    target: "es2022",
    outDir: resolve(__dirname, "dist-site"),
    emptyOutDir: true,
  },
});
