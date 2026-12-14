import fs from "node:fs";
import path from "node:path";

const EXCLUDED_DIRECTORIES = new Set([
  "node_modules",
  ".git",
  ".github",
  ".cache",
  ".vite",
  ".cloudflare",
  ".wrangler",
  "coverage",
  "dist",
]);
const EXCLUDED_FILES = new Set([".DS_Store", ".env", "package-lock.json"]);

export function shouldCopyTemplateFile(templateRoot, sourcePath) {
  const relative = path.relative(templateRoot, sourcePath);
  if (!relative) return true;
  const segments = relative.split(path.sep);
  if (segments.some((segment) => EXCLUDED_DIRECTORIES.has(segment))) return false;
  const basename = segments.at(-1);
  if (EXCLUDED_FILES.has(basename) || basename.startsWith(".env.")) return false;
  if (basename.endsWith(".test.ts") || basename.endsWith(".test.tsx")) return false;
  return !basename.endsWith(".log") && !basename.endsWith(".local");
}

export function copyTemplateTree(templateRoot, destination) {
  fs.cpSync(templateRoot, destination, {
    recursive: true,
    filter: (sourcePath) => shouldCopyTemplateFile(templateRoot, sourcePath),
  });
}
