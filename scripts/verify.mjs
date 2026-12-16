import { spawnSync } from "node:child_process";

const results = new Map();
for (const check of ["typecheck", "build", "test", "pack:check", "site:build"]) {
  if ((check === "test" || check === "pack:check") && results.get("build") !== "PASS") {
    results.set(check, "SKIP (build failed)");
    continue;
  }
  const result = spawnSync(process.execPath, [process.env.npm_execpath, "run", check], {
    stdio: "inherit",
  });
  if (result.error) throw result.error;
  results.set(check, result.status === 0 ? "PASS" : "FAIL");
  if (result.status !== 0) process.exitCode = 1;
  if (result.signal) break;
}
for (const [check, status] of results) console.log(`${check}  ${status}`);
