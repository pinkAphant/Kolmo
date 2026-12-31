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
            "  kolmo archetypes --all                               List workshop keys and CAD presets",
            "  kolmo inventory [key]                                Inspect stock inputs, components and physics as JSON",
            "  kolmo cad <recipe.yaml|json|glb> <output.glb> [--schema file]           Compile a CAD recipe or document",
            "  kolmo glb <recipe.json> <output.glb>                 Compile a car recipe into a KHR physics GLB",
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

if (cmd === "inventory") {
    const { ARCHETYPE_CATALOG, getArchetype, compileAssetRecipe, workshopParameterSchema, workshopOptions, workshopControls } = await import("../dist/index.js");
    const { disposeSceneResources } = await import("@khr3/core/bundle");
    const entries = args[1] ? [getArchetype(args[1])] : ARCHETYPE_CATALOG;
    const withoutObject = ({object, ...fields}) => fields;
    process.stdout.write("[");
    for (const {key, group} of entries) {
        const result = compileAssetRecipe({archetype: key});
        const {scene, bodies, wheels, propellers, sockets, socketPoses, tune, droneTune, heliTune, flightTune} = result.bundle;
        try {
            const components = [];
            scene.traverse(node => {
                if (!node.isMesh && !node.name) return;
                const materials = [node.material].flat().filter(Boolean).map(m => m.name || m.type);
                components.push({name: node.name, parent: node.parent?.name, materials});
            });
            const stock = {
                key, group,
                inputs: result.kind === "workshop" ? workshopParameterSchema(key).properties : undefined,
                parameters: result.kind === "cad" ? result.document.params : workshopControls(result.schema),
                choices: result.kind === "cad" ? [] : workshopOptions(key),
                components, sockets, socketPoses,
                bodies: bodies.map(({object, colliders, ...body}) => ({
                    ...body, colliders: colliders.map(c => c.shape.type),
                })),
                wheels: wheels.map(withoutObject), propellers: propellers.map(withoutObject),
                tune, droneTune, heliTune, flightTune, controller: scene.userData.ecctrl,
            };
            process.stdout.write((key === entries[0].key ? "" : ",") + JSON.stringify(stock) + "\n");
        } finally {
            disposeSceneResources(scene);
        }
    }
    process.stdout.write("]\n");
} else if (cmd === "archetypes" && args[1] === "--all") {
    const { ARCHETYPE_CATALOG } = await import("../dist/index.js");
    const keys = ARCHETYPE_CATALOG.map(entry => entry.key);
    process.stdout.write(keys.join("\n") + "\n");
} else if (cmd === "archetypes") {
    const { ARCHETYPE_SPECS } = await import("../dist/cars.js");
    process.stdout.write(`${Object.keys(ARCHETYPE_SPECS).join("\n")}\n`);
} else if (cmd === "cad") {
    const [, recipePath, outPath] = args;
    if (!recipePath || !outPath) throw new Error("kolmo cad requires a recipe and an output path");
    const { readAssetInput, exportAssetRevision } = await import("../dist/index.js");
    const schema = args.indexOf("--schema");
    const bytes = Uint8Array.from(readFileSync(resolve(recipePath)));
    const source = readAssetInput(bytes.buffer, schema < 0 ? undefined : readFileSync(resolve(args[schema + 1]), "utf8"));
    if (source.kind === "reference") throw Error("GLB has no editable source");
    writeFileSync(resolve(outPath), await exportAssetRevision(source));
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
    const { disposeKhrBundle } = await import("../dist/cad.js");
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
