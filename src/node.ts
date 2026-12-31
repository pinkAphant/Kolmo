// Preserve existing Node configuration imports without pulling Vite helpers into browser builds.
export * from "./index.ts";
export { KOLMO_SINGLETON_DEDUPE } from "./vite.ts";
