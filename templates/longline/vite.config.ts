import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { KOLMO_SINGLETON_DEDUPE, kolmoMcpBridgePlugin } from "@pinkaphant/kolmo/vite";

export default defineConfig({
  plugins: [react(), kolmoMcpBridgePlugin()],
  resolve: {
    dedupe: KOLMO_SINGLETON_DEDUPE,
  },
  build: {
    chunkSizeWarningLimit: 5000,
  },
});
