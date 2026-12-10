#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { copyTemplateTree } from "./template-files.mjs";

const CANONICAL_TEMPLATES = ["road", "tugline", "longline", "dust", "demolition", "evolution"];

const TEMPLATE_DIR = {
  road: "road",
  tugline: "tugline",
  longline: "longline",
  lonedrive: "longline",
  dust: "dust",
  demolition: "demolition",
  evolution: "evolution",
};

const rawArgs = process.argv.slice(2);
if (rawArgs[0] === "mcp") {
  const mcpServerPath = path.resolve(import.meta.dirname, "../dist/mcp-server.js");
  if (!fs.existsSync(mcpServerPath)) {
    console.error("MCP server is bundled in @pinkaphant/kolmo — run `npx @pinkaphant/kolmo mcp` or `npm run mcp` inside your scaffolded project.");
    process.exit(1);
  }
  const mod = await import(pathToFileURL(mcpServerPath).href);
  await mod.startKolmoMcpServer();
} else {
  const args = rawArgs[0] === "create" || rawArgs[0] === "init" ? rawArgs.slice(1) : rawArgs;
  let targetArg = "";
  let skipInstall = false;
  let template = "road";

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--no-install" || a === "--skip-install") {
      skipInstall = true;
    } else if (a === "--template" || a === "-t") {
      template = args[++i] || "";
    } else if (a.startsWith("--template=")) {
      template = a.slice("--template=".length);
    } else if (a === "--list") {
      console.log(CANONICAL_TEMPLATES.join("\n"));
      process.exit(0);
    } else if (a === "-h" || a === "--help") {
      console.log(
        `Usage: npx @pinkaphant/kolmo@latest [create] <project-dir> [--template ${CANONICAL_TEMPLATES.join("|")}] [--no-install]\n` +
        `   or: npm create @pinkaphant/kolmo@latest <project-dir> [--template ${CANONICAL_TEMPLATES.join("|")}] [--no-install]\n` +
        `   or: npx @pinkaphant/kolmo@latest mcp`,
      );
      process.exit(0);
    } else if (!a.startsWith("-") && !targetArg) {
      targetArg = a;
    } else {
      console.error(`Error: Unknown argument "${a}".`);
      process.exit(1);
    }
  }

  if (!Object.hasOwn(TEMPLATE_DIR, template)) {
    console.error(
      `Error: Unknown template "${template}". Available templates: ${CANONICAL_TEMPLATES.join(", ")} (alias: lonedrive -> longline).`,
    );
    process.exit(1);
  }

  const resolvedDir = TEMPLATE_DIR[template];
  const dirName = targetArg || "kolmo-game";
  const root = path.resolve(process.cwd(), dirName);
  const pkgName =
    path
      .basename(root)
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "kolmo-game";

  if (fs.existsSync(root) && fs.readdirSync(root).length > 0) {
    console.error(`Error: Target directory "${root}" already exists and is not empty.`);
    process.exit(1);
  }

  const templateRoot = path.resolve(import.meta.dirname, "../templates", resolvedDir);
  copyTemplateTree(templateRoot, root);

  const templatePkgPath = path.join(root, "package.json");
  const templatePkg = JSON.parse(fs.readFileSync(templatePkgPath, "utf8"));
  templatePkg.name = pkgName;
  fs.writeFileSync(templatePkgPath, JSON.stringify(templatePkg, null, 2) + "\n");

  const indexHtmlPath = path.join(root, "index.html");
  if (fs.existsSync(indexHtmlPath)) {
    const html = fs.readFileSync(indexHtmlPath, "utf8").replace(/<title>[^<]*<\/title>/, `<title>${pkgName}</title>`);
    fs.writeFileSync(indexHtmlPath, html);
  }

  fs.writeFileSync(path.join(root, ".gitignore"), "node_modules/\ndist/\n.DS_Store\n*.local\n");

  console.log(`\nScaffolded Kolmo ${resolvedDir} project in ${root}`);

  if (!skipInstall) {
    console.log("Installing dependencies with npm...");
    const res = spawnSync("npm", ["install"], { cwd: root, stdio: "inherit", shell: process.platform === "win32" });
    if (res.status !== 0) {
      console.error("\nnpm install exited with an error. Run `npm install` inside the project directory.");
      process.exit(res.status ?? 1);
    }
  }

  console.log(`\nReady! Next steps:\n  cd ${dirName}\n  npm run dev\n`);
}
