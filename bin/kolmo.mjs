#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

function printHelp() {
    process.stdout.write(
        [
            `@pinkaphant/kolmo v${pkg.version}`,
            "",
            "Usage:",
            "  kolmo archetypes                                     List vehicle archetypes",
            "  kolmo glb <recipe.json> <output.glb>                 Compile a car recipe into a KHR physics GLB",
            "  kolmo mcp [workshop-url] [--token <72-char-token>]   Start Workshop stdio MCP server",
            "  kolmo gate <input.glb> [--kind <kind>] [--out <glb>] Validate and bake a [1, 1, 1] SI asset",
            "  kolmo --version                                      Print package version",
            "  kolmo --help                                         Show this help message",
            "",
        ].join("\n"),
    );
}

const args = process.argv.slice(2);
const cmd = args[0];

if (!cmd || cmd === "--help" || cmd === "-h" || cmd === "help") {
    printHelp();
    process.exit(0);
}

if (cmd === "--version" || cmd === "-v" || cmd === "version") {
    process.stdout.write(`${pkg.version}\n`);
    process.exit(0);
}

if (cmd === "mcp") {
    const { runKolmoMcpServer } = await import("./kolmo-mcp.mjs");
    await runKolmoMcpServer(args.slice(1));
} else if (cmd === "archetypes") {
    const { ARCHETYPE_SPECS } = await import("../dist/cars.js");
    process.stdout.write(`${Object.keys(ARCHETYPE_SPECS).join("\n")}\n`);
} else if (cmd === "glb") {
    const [recipePath, outPath] = args.slice(1);
    if (!recipePath || !outPath) {
        process.stderr.write("kolmo glb requires <recipe.json> and <output.glb> paths\n");
        process.exit(1);
    }
    const { exportKolmogorovCarGlb } = await import("../dist/cars.js");
    const recipe = JSON.parse(readFileSync(resolve(recipePath), "utf8"));
    writeFileSync(resolve(outPath), await exportKolmogorovCarGlb(recipe));
} else if (cmd === "gate") {
    const rest = args.slice(1);
    let inputPath = "";
    let outPath = "";
    let kind;
    for (let i = 0; i < rest.length; i++) {
        const a = rest[i];
        if ((a === "--out" || a === "-o") && rest[i + 1]) outPath = rest[++i];
        else if ((a === "--kind" || a === "-k") && rest[i + 1]) kind = rest[++i];
        else if (!a.startsWith("-") && !inputPath) inputPath = a;
    }
    if (!inputPath) {
        process.stderr.write("kolmo gate requires an <input.glb> path\n");
        process.exit(1);
    }
    const { admitGameAsset } = await import("../dist/gate.js");
    const { disposeKhrBundle } = await import("@khr3/core");
    const bytes = new Uint8Array(readFileSync(resolve(inputPath)));
    const result = await admitGameAsset(bytes, kind ? { kind } : undefined);
    try {
        if (outPath) {
            writeFileSync(resolve(outPath), new Uint8Array(result.glb));
        }
        process.stdout.write(
            `${JSON.stringify({
                kind: result.kind,
                sizeM: result.sizeM.map((v) => Math.round(v * 1000) / 1000),
                scaleApplied: result.scaleApplied,
                bytes: result.glb.byteLength,
                ...(outPath ? { out: resolve(outPath) } : {}),
            })}\n`,
        );
    } finally {
        disposeKhrBundle(result.bundle);
    }
} else {
    process.stderr.write(`Unknown command "${cmd}". Run "kolmo --help" for usage.\n`);
    process.exit(1);
}
