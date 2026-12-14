import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import * as THREE from "three";
import { SVGLoader } from "three/examples/jsm/loaders/SVGLoader.js";
import {
    buildVfd14SegmentSvg,
    buildVolumeArcWedgeSvg,
} from "../src/index.ts";
import {
    compileScreenBundle,
    readScreenSocketSizeM,
    readScreenSocketTech,
} from "../src/screens/index.ts";

interface MinimalXmlNode {
    nodeType: number;
    nodeName: string;
    attributes: Array<{ name: string; value: string }>;
    childNodes: MinimalXmlNode[];
    getAttribute(name: string): string | null;
    hasAttribute(name: string): boolean;
}

function makeXmlNode(nodeName: string, attrs: Record<string, string>): MinimalXmlNode {
    const attributes = Object.entries(attrs).map(([name, value]) => ({ name, value }));
    return {
        nodeType: 1,
        nodeName,
        attributes,
        childNodes: [],
        getAttribute(name: string) {
            return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name]! : null;
        },
        hasAttribute(name: string) {
            return Object.prototype.hasOwnProperty.call(attrs, name);
        },
    };
}

/**
 * Minimal XML parser for `<svg>` + `<path .../>` so Three.js's real `SVGLoader.parse()` and
 * `SVGLoader.createShapes()` execute identically to `@pmndrs/uikit/dist/components/svg.js` under Node.
 */
function parseMinimalSvgDom(xmlText: string): { documentElement: MinimalXmlNode } {
    const rootMatch = /<svg\b([^>]*)>([\s\S]*?)<\/svg>/i.exec(xmlText);
    assert.ok(rootMatch, "expected valid <svg>...</svg> root element");
    const parseAttrs = (raw: string): Record<string, string> => {
        const out: Record<string, string> = {};
        const re = /([a-zA-Z_:][\w:.-]*)\s*=\s*"([^"]*)"/g;
        let m: RegExpExecArray | null;
        while ((m = re.exec(raw)) !== null) {
            out[m[1]!] = m[2]!;
        }
        return out;
    };
    const root = makeXmlNode("svg", parseAttrs(rootMatch[1]!));
    const childRe = /<([a-zA-Z]+)\b([^>]*)\/>/g;
    let m: RegExpExecArray | null;
    while ((m = childRe.exec(rootMatch[2]!)) !== null) {
        root.childNodes.push(makeXmlNode(m[1]!, parseAttrs(m[2]!)));
    }
    return { documentElement: root };
}

function triangulateWithUikitSvgLoader(svgMarkup: string): {
    pathCount: number;
    shapeCount: number;
    triangleCount: number;
    colors: string[];
    fills: string[];
} {
    const prev = (globalThis as { DOMParser?: unknown }).DOMParser;
    (globalThis as { DOMParser?: unknown }).DOMParser = class {
        parseFromString(text: string) {
            return parseMinimalSvgDom(text);
        }
    };
    try {
        const loader = new SVGLoader();
        const parsed = loader.parse(svgMarkup);
        let shapeCount = 0;
        let triangleCount = 0;
        const colors: string[] = [];
        const fills: string[] = [];
        for (const p of parsed.paths) {
            colors.push(p.color.getHexString());
            fills.push(String(p.userData?.style?.fill ?? ""));
            const shapes = SVGLoader.createShapes(p);
            shapeCount += shapes.length;
            for (const s of shapes) {
                const geo = new THREE.ShapeGeometry(s);
                const idx = geo.getIndex();
                triangleCount += idx ? idx.count / 3 : (geo.getAttribute("position")?.count ?? 0) / 3;
                geo.dispose();
            }
        }
        return { pathCount: parsed.paths.length, shapeCount, triangleCount, colors, fills };
    } finally {
        if (prev === undefined) {
            delete (globalThis as { DOMParser?: unknown }).DOMParser;
        } else {
            (globalThis as { DOMParser?: unknown }).DOMParser = prev;
        }
    }
}

test("DiegeticScreen VFD 14-segment & concentric volume arc SVGs triangulate to real filled ShapeGeometry through SVGLoader", () => {
    // Regression proof: open fill="none" stroke paths drop their phosphor color (fallback #ffffff) and ignore stroke-width
    const brokenOpenArc =
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><path d="M 10 26 A 6 6 0 0 1 10 14" fill="none" stroke="#2ef2d6" stroke-width="3"/></svg>';
    const brokenRes = triangulateWithUikitSvgLoader(brokenOpenArc);
    assert.equal(brokenRes.fills[0], "none");
    assert.notEqual(brokenRes.colors[0], "2ef2d6");

    // Every concentric volume bar wedge must preserve phosphor color and triangulate to a closed annular ribbon
    for (let bar = 0; bar < 4; bar++) {
        const svg = buildVolumeArcWedgeSvg(bar, "#2ef2d6");
        assert.equal(svg.includes('fill="none"'), false, `volume bar ${bar} must not use fill="none"`);
        const res = triangulateWithUikitSvgLoader(svg);
        assert.equal(res.colors[0], "2ef2d6", `volume bar ${bar} lost phosphor fill color`);
        assert.equal(res.fills[0], "#2ef2d6");
        assert.ok(res.shapeCount >= 1, `volume bar ${bar} expected >= 1 shape, got ${res.shapeCount}`);
        assert.ok(res.triangleCount >= 14, `volume bar ${bar} expected >= 14 triangles, got ${res.triangleCount}`);
    }

    // Ghost layer: 8 slots × 14 segments = 112 closed filled polygonal segments
    const ghostSvg = buildVfd14SegmentSvg("", "#2ef2d6", 8, true);
    const ghostRes = triangulateWithUikitSvgLoader(ghostSvg);
    assert.equal(ghostRes.pathCount, 8 * 14);
    assert.equal(ghostRes.shapeCount, 8 * 14);
    assert.ok(ghostRes.triangleCount >= 8 * 14 * 2, `ghost layer triangle count too low: ${ghostRes.triangleCount}`);

    // Active alphanumerics + clock colon + FM decimal
    for (const sample of ["12:45", "FM 104.3", "KOLMO-99", "01234567", "ABCDEFGH", "IJKLMNOP", "QRSTUVWX", "YZ+-/*_"]) {
        const svg = buildVfd14SegmentSvg(sample, "#2ef2d6", sample.length, false);
        assert.equal(svg.includes('fill="none"'), false);
        const res = triangulateWithUikitSvgLoader(svg);
        assert.ok(res.shapeCount > 0, `sample "${sample}" produced 0 shapes`);
        assert.ok(res.triangleCount > 0, `sample "${sample}" produced 0 triangles`);
    }
});

test("DiegeticScreen.tsx never passes inline SVG markup to <Svg src={...}> or emits fill=\"none\" paths", () => {
    const srcPath = path.resolve(import.meta.dirname, "../src/DiegeticScreen.tsx");
    const raw = fs.readFileSync(srcPath, "utf8");
    const codeOnly = raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    assert.equal(/<Svg[^>]*\bsrc=/.test(codeOnly), false, "DiegeticScreen.tsx must pass inline SVG via <Svg content={...}>, not src");
    assert.equal(codeOnly.includes('fill="none"'), false, "DiegeticScreen.tsx must emit filled polygons, never fill=\"none\"");
});

test("DiegeticScreen socket metadata resolves cleanly on compiled CRT, LCD, VFD, LED marquee, and handheld bundles", () => {
    const cases = [
        { id: "crt-tv", expectedTech: "rgb-crt" },
        { id: "flat-monitor", expectedTech: "rgb-lcd" },
        { id: "appliance-vfd", expectedTech: "vfd" },
        { id: "led-marquee", expectedTech: "led-marquee" },
        { id: "y2k-phone", expectedTech: "mono-lcd" },
    ] as const;

    for (const c of cases) {
        const bundle = compileScreenBundle(c.id);
        const sizeM = readScreenSocketSizeM(bundle.scene, "Socket_Screen");
        const tech = readScreenSocketTech(bundle.scene, "Socket_Screen");
        assert.ok(bundle.socketPoses.Socket_Screen, `${c.id} missing Socket_Screen pose`);
        assert.ok(sizeM && sizeM[0] > 0 && sizeM[1] > 0, `${c.id} missing positive screenSizeM`);
        assert.equal(tech, c.expectedTech, `${c.id} tech mismatch`);
    }
});
