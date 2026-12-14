#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { copyTemplateTree } from "./template-files.mjs";

const templatesDir = path.resolve(import.meta.dirname, "../templates");
const templates = fs
  .readdirSync(templatesDir, { withFileTypes: true })
  .filter((d) => d.isDirectory() && fs.existsSync(path.join(templatesDir, d.name, "package.json")))
  .map((d) => d.name)
  .sort();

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
  const cliArgs = rawArgs[0] === "create" || rawArgs[0] === "init" ? rawArgs.slice(1) : rawArgs;
  let parsed;
  try {
    parsed = parseArgs({
      args: cliArgs,
      allowPositionals: true,
      options: {
        template: { type: "string", short: "t", default: "road" },
        list: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
        "no-install": { type: "boolean", default: false },
        "skip-install": { type: "boolean", default: false },
      },
    });
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }

  const { values, positionals } = parsed;
  if (values.list) {
    console.log(templates.join("\n"));
    process.exit(0);
  }
  if (values.help) {
    console.log(
      `Usage: npx @pinkaphant/kolmo@latest [create] <project-dir> [--template ${templates.join("|")}] [--no-install]\n` +
      `   or: npm create @pinkaphant/kolmo@latest <project-dir> [--template ${templates.join("|")}] [--no-install]\n` +
      `   or: npx @pinkaphant/kolmo@latest mcp`,
    );
    process.exit(0);
  }

  const TEMPLATE_ALIASES = {
    lonedrive: "longline",
    marina: "tugline",
    island: "dust",
    speedway: "road",
    derby: "demolition",
  };
  const requested = TEMPLATE_ALIASES[values.template] ?? values.template;
  if (!templates.includes(requested)) {
    console.error(`Error: Unknown template "${values.template}". Available templates: ${templates.join(", ")}.`);
    process.exit(1);
  }

  const dirName = positionals[0] || "kolmo-game";
  const root = path.resolve(process.cwd(), dirName);
  const pkgName =
    path
      .basename(root)
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "kolmo-game";

  if (fs.existsSync(root)) {
    if (!fs.statSync(root).isDirectory()) {
      console.error(`Error: Target path "${root}" already exists and is not a directory.`);
      process.exit(1);
    }
    if (fs.readdirSync(root).length > 0) {
      console.error(`Error: Target directory "${root}" already exists and is not empty.`);
      process.exit(1);
    }
  }

  copyTemplateTree(path.join(templatesDir, requested), root);

  const cliPkg = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, "../package.json"), "utf8"));
  const cliVersion = typeof cliPkg.version === "string" && cliPkg.version.trim() ? cliPkg.version.trim() : undefined;

  const templatePkgPath = path.join(root, "package.json");
  const templatePkg = JSON.parse(fs.readFileSync(templatePkgPath, "utf8"));
  templatePkg.name = pkgName;
  if (cliVersion && templatePkg.dependencies && "@pinkaphant/kolmo" in templatePkg.dependencies) {
    templatePkg.dependencies["@pinkaphant/kolmo"] = `^${cliVersion}`;
  }
  fs.writeFileSync(templatePkgPath, JSON.stringify(templatePkg, null, 2) + "\n");

  const indexHtmlPath = path.join(root, "index.html");
  if (fs.existsSync(indexHtmlPath)) {
    const safeTitle = pkgName.replace(/[&<>]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[ch] ?? ch));
    const html = fs.readFileSync(indexHtmlPath, "utf8").replace(/<title>[^<]*<\/title>/, () => `<title>${safeTitle}</title>`);
    fs.writeFileSync(indexHtmlPath, html);
  }

  fs.writeFileSync(path.join(root, ".gitignore"), "node_modules/\ndist/\n.DS_Store\n*.local\n");
  console.log(`\nScaffolded Kolmo ${requested} project in ${root}`);

  if (!values["no-install"] && !values["skip-install"]) {
    console.log("Installing dependencies with npm...");
    const res = spawnSync("npm", ["install"], { cwd: root, stdio: "inherit", shell: process.platform === "win32" });
    if (res.status !== 0) {
      console.error("\nnpm install exited with an error. Run `npm install` inside the project directory.");
      process.exit(res.status ?? 1);
    }
  }

  console.log(`\nReady! Next steps:\n  cd ${dirName}\n  npm run dev\n`);
}
