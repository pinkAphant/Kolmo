// Preserve existing Node configuration imports without pulling the Vite bridge into browser builds.
export * from "./index.ts";
export { KOLMO_SINGLETON_DEDUPE, kolmoMcpBridgePlugin } from "./vite.ts";
