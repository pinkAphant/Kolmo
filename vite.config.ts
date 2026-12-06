import { resolve } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const EXTERNAL_PACKAGES = [
  "react",
  "react-dom",
  "react/jsx-runtime",
  "three",
  "@react-three/fiber",
  "@react-three/drei",
  "@react-three/rapier",
  "@react-three/uikit",
  "@preact/signals-core",
  "@pinkaphant/ecctrl",
  "@khr3/core",
  "@khr3/body",
  "@khr3/c12",
  "@khr3/roads",
  "@khr3/assets",
  "@modelcontextprotocol/sdk",
  "@modelcontextprotocol/ext-apps",
  "koota",
  "maath",
  "zod",
  "zustand",
  "node:fs",
  "node:path",
  "node:url",
  "node:process",
  "node:http",
];

function isExternal(id: string): boolean {
  if (id.startsWith("node:")) return true;
  return EXTERNAL_PACKAGES.some((pkg) => id === pkg || id.startsWith(`${pkg}/`));
}

export default defineConfig({
  plugins: [react()],
  build: {
    target: "es2022",
    outDir: "dist",
    emptyOutDir: false,
    sourcemap: false,
    lib: {
      entry: {
        index: resolve(__dirname, "src/index.ts"),
        gate: resolve(__dirname, "src/gate.ts"),
        vault: resolve(__dirname, "src/vault.ts"),
        mcp: resolve(__dirname, "src/mcp.ts"),
        "mcp-server": resolve(__dirname, "src/mcp-server.ts"),
        replay: resolve(__dirname, "src/replay.ts"),
      },
      formats: ["es"],
    },
    rollupOptions: {
      external: isExternal,
      output: {
        entryFileNames: "[name].js",
        chunkFileNames: "chunks/[name]-[hash].js",
      },
    },
  },
});
