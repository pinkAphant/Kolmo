// Browser-native kolmo/v1 YAML/JSON -> KhrCadDocument compiler (ported from CubicWave polyglot_khr3_proto.mjs)
import * as THREE from "three";


function stripYamlComment(line) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle && line[i - 1] !== "\\") inDouble = !inDouble;
    else if (ch === "#" && !inSingle && !inDouble && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i);
    }
  }
  return line;
}

function splitTopLevel(src, sep = ",") {
  const parts = [];
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let start = 0;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle && src[i - 1] !== "\\") inDouble = !inDouble;
    else if (!inSingle && !inDouble) {
      if (ch === "[" || ch === "{" || ch === "(") depth++;
      else if (ch === "]" || ch === "}" || ch === ")") depth--;
      else if (ch === sep && depth === 0) {
        parts.push(src.slice(start, i));
        start = i + 1;
      }
    }
  }
  parts.push(src.slice(start));
  return parts;
}

function findTopLevelColon(src) {
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle && src[i - 1] !== "\\") inDouble = !inDouble;
    else if (!inSingle && !inDouble) {
      if (ch === "[" || ch === "{" || ch === "(") depth++;
      else if (ch === "]" || ch === "}" || ch === ")") depth--;
      else if (ch === ":" && depth === 0 && (i + 1 === src.length || /\s/.test(src[i + 1]))) {
        return i;
      }
    }
  }
  return -1;
}

function parseYamlInline(raw) {
  const s = raw.trim();
  if (!s || s === "~" || s === "null") return null;
  if (s === "true") return true;
  if (s === "false") return false;
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1);
  }
  if (s.startsWith("[") && s.endsWith("]")) {
    const inner = s.slice(1, -1).trim();
    if (!inner) return [];
    return splitTopLevel(inner, ",").filter((p) => p.trim() !== "").map(parseYamlInline);
  }
  if (s.startsWith("{") && s.endsWith("}")) {
    const inner = s.slice(1, -1).trim();
    const obj = {};
    if (!inner) return obj;
    for (const entry of splitTopLevel(inner, ",")) {
      if (!entry.trim()) continue;
      const idx = findTopLevelColon(entry);
      if (idx < 0) throw new SyntaxError(`Invalid flow map entry "${entry}"`);
      const k = String(parseYamlInline(entry.slice(0, idx)));
      obj[k] = parseYamlInline(entry.slice(idx + 1));
    }
    return obj;
  }
  if (/^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(s)) {
    return Number(s);
  }
  return s;
}

/**
 * Parses clean indentation-structured Kolmogorov YAML recipes (supporting block maps,
 * `- ` sequences, flow `[...]` arrays, flow `{...}` maps, scalars, and `#` comments).
 */
export function parseKolmoYaml(yamlText) {
  const lines = [];
  for (const rawLine of yamlText.split(/\r?\n/)) {
    const cleaned = stripYamlComment(rawLine).replace(/\s+$/, "");
    if (!cleaned.trim()) continue;
    const indent = cleaned.match(/^ */)[0].length;
    lines.push({ indent, text: cleaned.slice(indent) });
  }
  let pos = 0;

  function parseBlock(minIndent) {
    if (pos >= lines.length || lines[pos].indent < minIndent) return null;
    const baseIndent = lines[pos].indent;
    const isSeq = lines[pos].text === "-" || lines[pos].text.startsWith("- ");
    if (isSeq) {
      const arr = [];
      while (pos < lines.length && lines[pos].indent === baseIndent) {
        const t = lines[pos].text;
        if (!(t === "-" || t.startsWith("- "))) break;
        const rest = t.slice(1).trim();
        pos++;
        if (!rest) {
          arr.push(parseBlock(baseIndent + 1));
        } else {
          const colonIdx = findTopLevelColon(rest);
          if (colonIdx >= 0 && !(rest.startsWith("{") || rest.startsWith("["))) {
            const itemObj = {};
            const k = String(parseYamlInline(rest.slice(0, colonIdx)));
            const vStr = rest.slice(colonIdx + 1).trim();
            if (vStr) {
              itemObj[k] = parseYamlInline(vStr);
            } else {
              itemObj[k] = parseBlock(baseIndent + 1);
            }
            while (pos < lines.length && lines[pos].indent > baseIndent) {
              const subIndent = lines[pos].indent;
              const subText = lines[pos].text;
              const sc = findTopLevelColon(subText);
              if (sc < 0) throw new SyntaxError(`Expected key: value at "${subText}"`);
              const sk = String(parseYamlInline(subText.slice(0, sc)));
              const sv = subText.slice(sc + 1).trim();
              pos++;
              itemObj[sk] = sv ? parseYamlInline(sv) : parseBlock(subIndent + 1);
            }
            arr.push(itemObj);
          } else {
            arr.push(parseYamlInline(rest));
          }
        }
      }
      return arr;
    }

    const obj = {};
    while (pos < lines.length && lines[pos].indent === baseIndent) {
      const t = lines[pos].text;
      if (t === "-" || t.startsWith("- ")) break;
      const colonIdx = findTopLevelColon(t);
      if (colonIdx < 0) throw new SyntaxError(`Expected key: value in YAML line "${t}"`);
      const k = String(parseYamlInline(t.slice(0, colonIdx)));
      const vStr = t.slice(colonIdx + 1).trim();
      pos++;
      if (vStr) {
        obj[k] = parseYamlInline(vStr);
      } else {
        obj[k] = parseBlock(baseIndent + 1);
      }
    }
    return obj;
  }

  return parseBlock(0) ?? {};
}

// ============================================================================
// 3. Tiny 20-Line Fluent Builder DSL (`K3`) — Identical to Python `k3.py`
// ============================================================================

export const K3 = {
  asset: (name, opts = {}) => ({ kolmo: 1, name, mats: {}, bodies: [], ...opts }),
  mat: (doc, id, color, roughness = 0.55, metalness = 0.1, opacity = 1) => (
    (doc.mats[id] = [color, roughness, metalness, opacity]), doc
  ),
  body: (doc, id, opts = {}, solids = []) => (
    doc.bodies.push({ id, ...opts, solids }), doc
  ),
  box: (name, size, opts = {}) => ({ name, box: size, ...opts }),
  sphere: (name, radius, opts = {}) => ({ name, sphere: radius, ...opts }),
  cyl: (name, rOrTuple, opts = {}) => ({ name, cyl: rOrTuple, ...opts }),
  cap: (name, rOrTuple, opts = {}) => ({ name, cap: rOrTuple, ...opts }),
  tub: (name, sizeWall, open = "+y", opts = {}) => ({ name, tub: sizeWall, open, ...opts }),
  annulus: (name, diamBoreDepth, opts = {}) => ({ name, annulus: diamBoreDepth, ...opts }),
  poly: (name, outline, depth, opts = {}) => ({ name, poly: outline, depth, ...opts }),
  sidePoly: (name, pts, width, opts = {}) => ({ name, sidePoly: pts, width, ...opts }),
  revolve: (name, profile, segs = 12, opts = {}) => ({ name, revolve: profile, segs, ...opts }),
  sweep: (name, sec, path, opts = {}) => ({ name, sweep: { sec, path }, ...opts }),
  repeat: (mode, count, solid, opts = {}) => ({ repeat: { mode, count, ...opts }, solid }),
};

// ============================================================================
// 4. Kolmogorov Shorthand -> `@khr3/cad@0.30.0` `KhrCadDocument` Lowering
// ============================================================================

const BUILTIN_MATS = {
  steel: ["#434b56", 0.42, 0.82],
  chrome: ["#dce3ec", 0.18, 0.94],
  brass: ["#d8a93e", 0.28, 0.88],
  rubber: ["#1b1e23", 0.88, 0.04],
  glass: ["#24384d", 0.14, 0.1, 0.78],
  bark: ["#6b4226", 0.88, 0.02],
  pine: ["#2d6e3e", 0.8, 0.02],
  pineBright: ["#3d884f", 0.78, 0.02],
  rust: ["#7d4329", 0.84, 0.35],
  dark: ["#20252c", 0.76, 0.12],
};

const DEG2RAD = Math.PI / 180;

/** Converts integer `mm` literal or `mm`-space expression into SI `m` `KhrCadExpr`. */
function mmExpr(val, scale = 0.001) {
  if (val === undefined || val === null) return undefined;
  if (scale === 1) return val;
  if (typeof val === "number") return Number((val * scale).toFixed(7));
  if (typeof val === "string") {
    const t = val.trim();
    if (/^\$[A-Za-z_][A-Za-z0-9_]*$/.test(t)) {
      return { param: t.slice(1), scale };
    }
    return { expr: `(${t}) * ${scale}` };
  }
  if (typeof val === "object") {
    if ("expr" in val) return { expr: `(${val.expr}) * ${scale}` };
    if ("param" in val) {
      return {
        ...val,
        scale: (val.scale ?? 1) * scale,
        ...(val.offset !== undefined ? { offset: val.offset * scale } : {}),
      };
    }
  }
  return val;
}

function addHalfExpr(y0, h, extra = 0) {
  if (typeof y0 === "number" && typeof h === "number" && typeof extra === "number") {
    return y0 + h * 0.5 + extra;
  }
  const eStr = extra ? ` + (${String(extra).replace(/^\$/, "")})` : "";
  return `(${String(y0).replace(/^\$/, "")}) + (${String(h).replace(/^\$/, "")}) * 0.5${eStr}`;
}

function vec2Mm(v, scale) {
  return [mmExpr(v[0], scale), mmExpr(v[1], scale)];
}

function vec3Mm(v, scale) {
  if (!v) return undefined;
  return [mmExpr(v[0], scale), mmExpr(v[1], scale), mmExpr(v[2], scale)];
}

function eulerDegToQuat(rx = 0, ry = 0, rz = 0) {
  if (!rx && !ry && !rz) return undefined;
  const e = new THREE.Euler(rx * DEG2RAD, ry * DEG2RAD, rz * DEG2RAD, "XYZ");
  const q = new THREE.Quaternion().setFromEuler(e).normalize();
  return [
    Number(q.x.toFixed(7)),
    Number(q.y.toFixed(7)),
    Number(q.z.toFixed(7)),
    Number(q.w.toFixed(7)),
  ];
}

function resolveQuat(item, extraRyDeg = 0) {
  if (item.quat) return item.quat;
  const deg = item.deg ?? [item.rx ?? 0, (item.ry ?? 0) + extraRyDeg, item.rz ?? 0];
  return eulerDegToQuat(deg[0] ?? 0, deg[1] ?? 0, deg[2] ?? 0);
}

function resolveStyle(item, matsMap) {
  const out = {};
  const mKey = item.mat;
  if (typeof mKey === "string") {
    if (mKey.startsWith("#")) {
      out.color = mKey;
    } else {
      const def = matsMap[mKey] ?? BUILTIN_MATS[mKey];
      if (!def) throw new RangeError(`Unknown material "${mKey}"`);
      if (Array.isArray(def)) {
        out.color = def[0];
        if (def[1] !== undefined) out.roughness = def[1];
        if (def[2] !== undefined) out.metalness = def[2];
        if (def[3] !== undefined && def[3] < 1) out.opacity = def[3];
      } else {
        Object.assign(out, def);
      }
    }
  }
  if (item.color !== undefined) out.color = item.color;
  if (item.roughness !== undefined) out.roughness = item.roughness;
  if (item.metalness !== undefined) out.metalness = item.metalness;
  if (item.opacity !== undefined) out.opacity = item.opacity;
  return out;
}

function resolveColliderMaterial(item) {
  if (item.colliderMaterial) return item.colliderMaterial;
  if (item.friction !== undefined || item.restitution !== undefined) {
    return {
      ...(item.friction !== undefined ? { friction: item.friction } : {}),
      ...(item.restitution !== undefined ? { restitution: item.restitution } : {}),
    };
  }
  return undefined;
}

function resolveAtWithY0(item, heightExpr, scale, extraRadiusExpr = 0) {
  const rawAt = item.at ? [...item.at] : [0, 0, 0];
  if (item.y0 !== undefined) {
    rawAt[1] = addHalfExpr(item.y0, heightExpr, extraRadiusExpr);
  }
  const isZero = rawAt[0] === 0 && rawAt[1] === 0 && rawAt[2] === 0 && !item.at && item.y0 === undefined;
  return isZero ? undefined : vec3Mm(rawAt, scale);
}

function lowerDeform(d, scale) {
  if (!d) return undefined;
  return {
    ...(d.twistDeg !== undefined ? { twistDeg: d.twistDeg } : {}),
    ...(d.twistAxis !== undefined ? { twistAxis: d.twistAxis } : {}),
    ...(d.displace
      ? {
          displace: {
            amount: mmExpr(d.displace.amount, scale),
            ...(d.displace.frequency !== undefined ? { frequency: d.displace.frequency } : {}),
            ...(d.displace.octaves !== undefined ? { octaves: d.displace.octaves } : {}),
            ...(d.displace.seed !== undefined ? { seed: d.displace.seed } : {}),
          },
        }
      : {}),
  };
}

function lowerSweepSection(sec, scale) {
  if (Array.isArray(sec)) {
    const [kind, a, b, c, d] = sec;
    if (kind === "circle") return { kind: "circle", radius: mmExpr(a, scale), ...(b !== undefined ? { segments: b } : {}) };
    if (kind === "rect") {
      return {
        kind: "rect",
        width: mmExpr(a, scale),
        height: mmExpr(b, scale),
        ...(c !== undefined ? { cornerRadius: mmExpr(c, scale) } : {}),
        ...(d !== undefined ? { cornerSegments: d } : {}),
      };
    }
    if (kind === "super" || kind === "superellipse") {
      return {
        kind: "superellipse",
        width: mmExpr(a, scale),
        height: mmExpr(b, scale),
        ...(c !== undefined ? { exponent: c } : {}),
        ...(d !== undefined ? { segments: d } : {}),
      };
    }
  }
  if (sec.kind === "circle") {
    return { kind: "circle", radius: mmExpr(sec.radius ?? sec.r, scale), ...(sec.segments ?? sec.segs ? { segments: sec.segments ?? sec.segs } : {}) };
  }
  if (sec.kind === "rect") {
    return {
      kind: "rect",
      width: mmExpr(sec.width ?? sec.w, scale),
      height: mmExpr(sec.height ?? sec.h, scale),
      ...(sec.cornerRadius !== undefined ? { cornerRadius: mmExpr(sec.cornerRadius, scale) } : {}),
    };
  }
  if (sec.kind === "polygon") {
    return { kind: "polygon", points: sec.points.map((pt) => vec2Mm(pt, scale)) };
  }
  return sec;
}

function lowerSweepPath(p, scale) {
  if (Array.isArray(p)) {
    return { kind: "points", points: p.map((pt) => vec3Mm(pt, scale)) };
  }
  if (p.spline) {
    return {
      kind: "spline",
      controlPoints: p.spline.map((pt) => vec3Mm(pt, scale)),
      segments: p.segs ?? p.segments ?? 16,
      ...(p.closed !== undefined ? { closed: p.closed } : {}),
    };
  }
  if (p.kind === "points") {
    return { kind: "points", points: p.points.map((pt) => vec3Mm(pt, scale)), ...(p.closed !== undefined ? { closed: p.closed } : {}) };
  }
  if (p.kind === "spline") {
    return {
      kind: "spline",
      controlPoints: p.controlPoints.map((pt) => vec3Mm(pt, scale)),
      ...(p.segments !== undefined ? { segments: p.segments } : {}),
      ...(p.closed !== undefined ? { closed: p.closed } : {}),
    };
  }
  if (p.kind === "circle") {
    return {
      kind: "circle",
      radius: mmExpr(p.radius ?? p.r, scale),
      ...(p.segments !== undefined ? { segments: p.segments } : {}),
      ...(p.axis !== undefined ? { axis: p.axis } : {}),
    };
  }
  return p;
}

function lowerSolid(s, scale, matsMap) {
  let out;
  const style = resolveStyle(s, matsMap);
  const colMat = resolveColliderMaterial(s);
  const common = {
    ...(s.name ? { name: s.name } : {}),
    ...style,
    ...(colMat ? { colliderMaterial: colMat } : {}),
  };

  if (s.repeat || s.kind === "repeat") {
    const r = s.repeat ?? s;
    out = {
      kind: "repeat",
      ...(s.name ? { name: s.name } : {}),
      mode: r.mode,
      count: r.count,
      ...(r.step ? { step: vec3Mm(r.step, scale) } : {}),
      ...(r.start ? { start: vec3Mm(r.start, scale) } : {}),
      ...(r.rotateStepDeg ? { rotateStepDeg: r.rotateStepDeg } : {}),
      ...(r.radius !== undefined || r.r !== undefined ? { radius: mmExpr(r.radius ?? r.r, scale) } : {}),
      ...(r.axis ? { axis: r.axis } : {}),
      ...(r.at ? { at: vec3Mm(r.at, scale) } : s.at ? { at: vec3Mm(s.at, scale) } : {}),
      ...(r.startAngleDeg !== undefined ? { startAngleDeg: r.startAngleDeg } : {}),
      ...(r.sweepAngleDeg !== undefined ? { sweepAngleDeg: r.sweepAngleDeg } : {}),
      ...(r.alignToAngle !== undefined ? { alignToAngle: r.alignToAngle } : {}),
      ...(r.angleDeg !== undefined ? { angleDeg: r.angleDeg } : {}),
      solid: lowerSolid(s.solid ?? r.solid, scale, matsMap),
    };
  } else if (s.kind === "mirror") {
    return {
      kind: "mirror",
      ...(s.name ? { name: s.name } : {}),
      axis: s.axis,
      ...(s.keepOriginal !== undefined ? { keepOriginal: s.keepOriginal } : {}),
      solid: lowerSolid(s.solid, scale, matsMap),
    };
  } else if (s.box || s.kind === "box") {
    const sz = s.box ?? s.size;
    const at = resolveAtWithY0(s, sz[1], scale);
    const quat = resolveQuat(s);
    out = {
      kind: "box",
      ...common,
      size: vec3Mm(sz, scale),
      ...(at ? { at } : {}),
      ...(quat ? { quat } : {}),
      ...(s.collider !== undefined ? { collider: s.collider } : {}),
    };
  } else if (s.sphere !== undefined || s.kind === "sphere") {
    const r = s.sphere ?? s.radius;
    const at = resolveAtWithY0(s, typeof r === "number" ? r * 2 : `(${r}) * 2`, scale);
    const quat = resolveQuat(s);
    out = {
      kind: "sphere",
      ...common,
      radius: mmExpr(r, scale),
      ...(at ? { at } : {}),
      ...(quat ? { quat } : {}),
      ...(s.collider !== undefined ? { collider: s.collider } : {}),
    };
  } else if (s.cyl || s.kind === "cylinder") {
    // cyl: [r, h] OR [rb, rt, h] (native KHR_implicit_shapes TaperedCylinder!)
    const tup = s.cyl;
    const rb = tup ? tup[0] : s.radiusBottom ?? s.r;
    const rt = tup ? (tup.length === 3 ? tup[1] : tup[0]) : (s.radiusTop ?? rb);
    const h = tup ? (tup.length === 3 ? tup[2] : tup[1]) : s.height;
    const at = resolveAtWithY0(s, h, scale);
    const quat = resolveQuat(s);
    out = {
      kind: "cylinder",
      ...common,
      radiusBottom: mmExpr(rb, scale),
      radiusTop: mmExpr(rt, scale),
      height: mmExpr(h, scale),
      ...(at ? { at } : {}),
      ...(quat ? { quat } : {}),
      ...(s.collider !== undefined ? { collider: s.collider } : {}),
    };
  } else if (s.cap || s.kind === "capsule") {
    // cap: [r, h] OR [rb, rt, h] (native KHR_implicit_shapes TaperedCapsule!)
    const tup = s.cap;
    const rb = tup ? tup[0] : s.radiusBottom ?? s.r;
    const rt = tup ? (tup.length === 3 ? tup[1] : tup[0]) : (s.radiusTop ?? rb);
    const h = tup ? (tup.length === 3 ? tup[2] : tup[1]) : s.height;
    const at = resolveAtWithY0(s, h, scale, rb);
    const quat = resolveQuat(s);
    out = {
      kind: "capsule",
      ...common,
      radiusBottom: mmExpr(rb, scale),
      radiusTop: mmExpr(rt, scale),
      height: mmExpr(h, scale),
      ...(at ? { at } : {}),
      ...(quat ? { quat } : {}),
      ...(s.collider !== undefined ? { collider: s.collider } : {}),
    };
  } else if (s.tub || s.kind === "hollowBox") {
    // tub: [w, h, d, wall]
    const tup = s.tub;
    const sz = tup ? [tup[0], tup[1], tup[2]] : s.size;
    const wall = tup ? tup[3] : s.thickness;
    const at = resolveAtWithY0(s, sz[1], scale);
    const quat = resolveQuat(s);
    out = {
      kind: "hollowBox",
      ...common,
      size: vec3Mm(sz, scale),
      thickness: mmExpr(wall, scale),
      open: s.open ?? "+y",
      ...(at ? { at } : {}),
      ...(quat ? { quat } : {}),
      ...(s.density !== undefined ? { density: s.density } : {}),
    };
  } else if (s.annulus || s.arch || s.gear || s.poly || s.sidePoly || s.kind === "profile") {
    const deform = lowerDeform(s.deform, scale);
    if (s.annulus) {
      const [diam, bore, depth, segs = 12] = s.annulus;
      const at = resolveAtWithY0(s, depth, scale);
      const quat = resolveQuat(s);
      out = {
        kind: "profile",
        ...common,
        depth: mmExpr(depth, scale),
        profile: { kind: "annulus", diameterM: mmExpr(diam, scale), boreM: mmExpr(bore, scale), segments: segs },
        ...(at ? { at } : {}),
        ...(quat ? { quat } : {}),
        ...(deform ? { deform } : {}),
      };
    } else if (s.arch) {
      const [diam, bore, depth, segs = 12] = s.arch;
      const quat = resolveQuat(s);
      out = {
        kind: "profile",
        ...common,
        depth: mmExpr(depth, scale),
        profile: { kind: "arch", diameterM: mmExpr(diam, scale), boreM: mmExpr(bore, scale), segments: segs },
        ...(s.at ? { at: vec3Mm(s.at, scale) } : {}),
        ...(quat ? { quat } : {}),
        ...(deform ? { deform } : {}),
      };
    } else if (s.gear) {
      const [teeth, modMm, depth, boreMm = 0] = s.gear;
      const quat = resolveQuat(s);
      out = {
        kind: "profile",
        ...common,
        depth: mmExpr(depth, scale),
        profile: { kind: "gear", teeth, moduleM: mmExpr(modMm, scale), boreM: mmExpr(boreMm, scale) },
        ...(s.at ? { at: vec3Mm(s.at, scale) } : {}),
        ...(quat ? { quat } : {}),
        ...(deform ? { deform } : {}),
      };
    } else if (s.sidePoly) {
      // 2D [z, y] silhouette extruded symmetrically across X width (`ry = -90°` maps +x_prof -> +Z, +y_prof -> +Y)
      const quat = resolveQuat(s, -90);
      out = {
        kind: "profile",
        ...common,
        depth: mmExpr(s.width, scale),
        profile: { kind: "polygon", outline: s.sidePoly.map((pt) => vec2Mm(pt, scale)) },
        ...(s.at ? { at: vec3Mm(s.at, scale) } : {}),
        ...(quat ? { quat } : {}),
        ...(deform ? { deform } : {}),
      };
    } else if (s.poly) {
      const quat = resolveQuat(s);
      out = {
        kind: "profile",
        ...common,
        depth: mmExpr(s.depth, scale),
        profile: { kind: "polygon", outline: s.poly.map((pt) => vec2Mm(pt, scale)) },
        ...(s.at ? { at: vec3Mm(s.at, scale) } : {}),
        ...(quat ? { quat } : {}),
        ...(deform ? { deform } : {}),
      };
    } else {
      const quat = resolveQuat(s);
      out = {
        kind: "profile",
        ...common,
        depth: mmExpr(s.depth, scale),
        profile: s.profile,
        ...(s.at ? { at: vec3Mm(s.at, scale) } : {}),
        ...(quat ? { quat } : {}),
        ...(deform ? { deform } : {}),
      };
    }
  } else if (s.revolve || s.kind === "revolve") {
    const pts = s.revolve ?? s.profile;
    const quat = resolveQuat(s);
    const deform = lowerDeform(s.deform, scale);
    out = {
      kind: "revolve",
      ...common,
      profile: pts.map((pt) => vec2Mm(pt, scale)),
      segments: s.segs ?? s.segments ?? 12,
      ...(s.angleDeg !== undefined ? { angleDeg: s.angleDeg } : {}),
      ...(s.at ? { at: vec3Mm(s.at, scale) } : {}),
      ...(quat ? { quat } : {}),
      ...(deform ? { deform } : {}),
      ...(s.colliderMode ? { colliderMode: s.colliderMode } : {}),
    };
  } else if (s.sweep || s.kind === "sweep") {
    const sw = s.sweep ?? s;
    const quat = resolveQuat(s);
    const deform = lowerDeform(s.deform, scale);
    out = {
      kind: "sweep",
      ...common,
      section: lowerSweepSection(sw.sec ?? sw.section, scale),
      path: lowerSweepPath(sw.path, scale),
      ...(sw.frame ?? s.frame ? { frame: sw.frame ?? s.frame } : {}),
      ...(sw.twistDeg ?? s.twistDeg ? { twistDeg: sw.twistDeg ?? s.twistDeg } : {}),
      ...(sw.closed !== undefined ? { closed: sw.closed } : {}),
      ...(s.at ? { at: vec3Mm(s.at, scale) } : {}),
      ...(quat ? { quat } : {}),
      ...(deform ? { deform } : {}),
      ...(s.colliderMode ? { colliderMode: s.colliderMode } : {}),
    };
  } else {
    throw new RangeError(`Unsupported Kolmogorov solid shorthand: ${JSON.stringify(s)}`);
  }

  // Inline symmetry modifier (`mirror: "x"` or `mirror: ["x", "z"]`)
  if (s.mirror) {
    const axes = Array.isArray(s.mirror) ? s.mirror : [s.mirror];
    for (const ax of axes) {
      out = { kind: "mirror", axis: ax, keepOriginal: true, solid: out };
    }
  }
  return out;
}

function lowerJoint(j, scale) {
  if (!j) return undefined;
  let anchor;
  if (j.seam) {
    const [body, part, edge, towards] = j.seam;
    anchor = {
      on: { body, ...(part ? { part } : {}), edge },
      ...(towards ? { towards } : {}),
    };
  } else if (j.pivot) {
    anchor = {
      worldPivot: vec3Mm(j.pivot, scale),
      worldAxis: j.axis ?? [1, 0, 0],
    };
  } else if (j.anchor) {
    anchor = j.anchor;
  }

  let drive;
  if (j.drive) {
    const d = j.drive;
    drive = {
      mode: d.mode ?? "acceleration",
      ...(d.posDeg !== undefined ? { positionTargetDeg: d.posDeg } : {}),
      ...(d.posMm !== undefined ? { positionTarget: mmExpr(d.posMm, scale) } : {}),
      ...(d.positionTarget !== undefined ? { positionTarget: d.positionTarget } : {}),
      ...(d.vel !== undefined
        ? { velocityTarget: j.kind === "prismatic" ? mmExpr(d.vel, scale) : d.vel }
        : {}),
      ...(d.velocityTarget !== undefined ? { velocityTarget: d.velocityTarget } : {}),
      ...(d.k !== undefined ? { stiffness: d.k } : d.stiffness !== undefined ? { stiffness: d.stiffness } : {}),
      ...(d.c !== undefined ? { damping: d.c } : d.damping !== undefined ? { damping: d.damping } : {}),
      ...(d.maxF !== undefined ? { maxForce: d.maxF } : d.maxForce !== undefined ? { maxForce: d.maxForce } : {}),
    };
  }

  const breakaway = j.breakaway
    ? {
        ...(j.breakaway.forceN !== undefined || j.breakaway.maxForceN !== undefined
          ? { maxForceN: j.breakaway.forceN ?? j.breakaway.maxForceN }
          : {}),
        ...(j.breakaway.torqueNm !== undefined || j.breakaway.maxTorqueNm !== undefined
          ? { maxTorqueNm: j.breakaway.torqueNm ?? j.breakaway.maxTorqueNm }
          : {}),
      }
    : undefined;

  return {
    parent: j.parent,
    kind: j.kind ?? "revolute",
    ...(anchor ? { anchor } : {}),
    ...(j.rangeDeg !== undefined ? { rangeDeg: j.rangeDeg } : {}),
    ...(j.rangeMm !== undefined
      ? { range: j.rangeMm === null ? null : [mmExpr(j.rangeMm[0], scale), mmExpr(j.rangeMm[1], scale)] }
      : j.range !== undefined
        ? { range: j.range }
        : {}),
    ...(j.collide !== undefined ? { enableCollision: j.collide } : j.enableCollision !== undefined ? { enableCollision: j.enableCollision } : {}),
    ...(j.latchNm !== undefined ? { latchTorqueNm: j.latchNm } : j.latchTorqueNm !== undefined ? { latchTorqueNm: j.latchTorqueNm } : {}),
    ...(j.latchN !== undefined ? { latchForceN: j.latchN } : j.latchForceN !== undefined ? { latchForceN: j.latchForceN } : {}),
    ...(j.damping !== undefined ? { damping: j.damping } : {}),
    ...(drive ? { drive } : {}),
    ...(breakaway ? { breakaway } : {}),
  };
}

function lowerSockets(sockets, scale) {
  if (!sockets) return undefined;
  if (Array.isArray(sockets)) {
    return sockets.map((sk) => ({
      id: sk.id,
      ...(sk.at ? { at: vec3Mm(sk.at, scale) } : {}),
      ...(resolveQuat(sk) ? { quat: resolveQuat(sk) } : {}),
      ...(sk.extras ? { extras: sk.extras } : {}),
    }));
  }
  return Object.entries(sockets).map(([id, val]) => {
    if (Array.isArray(val)) return { id, at: vec3Mm(val, scale) };
    return {
      id,
      ...(val.at ? { at: vec3Mm(val.at, scale) } : {}),
      ...(resolveQuat(val) ? { quat: resolveQuat(val) } : {}),
      ...(val.extras ? { extras: val.extras } : {}),
    };
  });
}

/**
 * Lowers a Kolmogorov Polyglot Recipe (parsed from YAML, JSON, or Python/JS `K3` builder)
 * 1:1 into a pure JSON-serializable `@khr3/cad@0.30.0` `KhrCadDocument`.
 */
export function lowerKolmoRecipe(recipe) {
  // Pass-through if already a canonical SI-meter KhrCadDocument without `kolmo` / `mats` / `units: "mm"`
  if (!recipe.kolmo && !recipe.mats && recipe.units === "m") {
    return recipe;
  }
  const units = recipe.units ?? "mm";
  const scale = units === "mm" ? 0.001 : 1;
  const matsMap = recipe.mats ?? {};

  let params;
  if (recipe.params) {
    if (Array.isArray(recipe.params)) {
      params = recipe.params;
    } else {
      params = Object.entries(recipe.params).map(([id, spec]) => {
        if (Array.isArray(spec)) {
          const [def, min, max, step = 10, unit = units] = spec;
          return { id, label: id, unit, default: def, min, max, step };
        }
        return {
          id,
          label: spec.label ?? id,
          unit: spec.unit ?? units,
          default: spec.default,
          min: spec.min,
          max: spec.max,
          ...(spec.step !== undefined ? { step: spec.step } : {}),
        };
      });
    }
  }

  const rawBodies = Array.isArray(recipe.bodies)
    ? recipe.bodies
    : Object.entries(recipe.bodies ?? {}).map(([id, b]) => ({ id, ...b }));

  const bodies = rawBodies.map((b) => {
    const style = resolveStyle(b, matsMap);
    const colMat = resolveColliderMaterial(b);
    const quat = resolveQuat(b);
    let motion = b.motion;
    if (b.mass !== undefined) {
      motion = { ...(typeof b.motion === "object" ? b.motion : {}), mass: b.mass };
    }
    return {
      id: b.id,
      ...(b.at ? { at: vec3Mm(b.at, scale) } : {}),
      ...(quat ? { quat } : {}),
      ...(motion !== undefined ? { motion } : {}),
      ...(b.density !== undefined ? { density: b.density } : {}),
      ...style,
      ...(colMat ? { colliderMaterial: colMat } : {}),
      solids: (b.solids ?? []).map((s) => lowerSolid(s, scale, matsMap)),
      ...(b.sockets ? { sockets: lowerSockets(b.sockets, scale) } : {}),
      ...(b.joint ? { joint: lowerJoint(b.joint, scale) } : {}),
      ...(b.extras ? { extras: b.extras } : {}),
    };
  });

  return {
    name: recipe.name,
    ...(params && params.length > 0 ? { params } : {}),
    bodies,
    ...(recipe.sockets ? { sockets: lowerSockets(recipe.sockets, scale) } : {}),
    ...(recipe.extras ? { extras: recipe.extras } : {}),
  };
}

export function parseKolmoRecipe(input) {
  if (typeof input === "string") {
    const trimmed = input.trim();
    if (trimmed.startsWith("{")) return JSON.parse(trimmed);
    return parseKolmoYaml(trimmed);
  }
  return input;
}


// 5.1 CAR — Authored in Kolmogorov YAML (`01_fastback_coupe_car.glb`)
export const CAR_YAML_RECIPE = `
kolmo: 1
name: FastbackSportCoupe
units: mm
params:
  wheelR: [320, 280, 380, 5]
  trackHalf: [780, 700, 880, 10]
mats:
  paint: ["#e59a18", 0.30, 0.28]
  trim: ["#1c2026", 0.80, 0.08]
  glass: ["#22364a", 0.14, 0.12]
  headlamp: ["#f2f7ff", 0.12, 0.05]
  taillamp: ["#d92020", 0.20, 0.05]
extras:
  domain: garage
  tune: { engineHp: 310, maxRpm: 7200, drivetrain: RWD }
bodies:
  - id: Chassis
    motion: fixed
    friction: 0.72
    sockets:
      Socket_DriverSeat: [360, 480, -80]
      Socket_DriverExit: [1120, 320, -80]
      wheel_fl: { at: ["$trackHalf", "$wheelR", 1320], extras: { ecctrl: { steer: true, drive: false, radius: 0.32, travel: 0.18, springK: 26000, dampingC: 3200 } } }
      wheel_fr: { at: ["-$trackHalf", "$wheelR", 1320], extras: { ecctrl: { steer: true, drive: false, radius: 0.32, travel: 0.18, springK: 26000, dampingC: 3200 } } }
      wheel_rl: { at: ["$trackHalf", "$wheelR", -1320], extras: { ecctrl: { steer: false, drive: true, radius: 0.32, travel: 0.18, springK: 28000, dampingC: 3400 } } }
      wheel_rr: { at: ["-$trackHalf", "$wheelR", -1320], extras: { ecctrl: { steer: false, drive: true, radius: 0.32, travel: 0.18, springK: 28000, dampingC: 3400 } } }
    solids:
      - { name: FloorPan, box: [1460, 130, 3960], y0: 230, mat: trim }
      - { name: FrontClip, box: [1720, 390, 1280], at: [0, 555, 1340], mat: paint }
      - { name: RearClip, box: [1740, 420, 1320], at: [0, 570, -1340], mat: paint }
      - { name: CenterTub, box: [1380, 390, 1320], at: [0, 555, 0], mat: trim }
      - name: FastbackCabin
        width: 1420
        mat: paint
        sidePoly: [[-1360, 780], [660, 780], [220, 1290], [-680, 1290]]
      - name: CabinGlass
        width: 1436
        mat: glass
        sidePoly: [[-1220, 810], [580, 810], [190, 1255], [-640, 1255]]
      - { name: FrontBumper, box: [1680, 150, 140], at: [0, 390, 2036], mat: trim }
      - { name: RearBumper, box: [1700, 160, 140], at: [0, 400, -2056], mat: trim }
      - { name: DucktailSpoiler, box: [1520, 64, 150], at: [0, 796, -1930], rx: -18, mat: paint }
      - { name: GrilleBar, box: [780, 90, 32], at: [0, 490, 1986], mat: chrome }
      - { name: Headlamp, box: [260, 88, 36], at: [560, 540, 1986], mat: headlamp, mirror: x }
      - { name: Taillamp, box: [340, 96, 36], at: [560, 620, -2006], mat: taillamp, mirror: x }
      - { name: AeroMirror, box: [190, 68, 86], at: [795, 825, 480], mat: paint, mirror: x }
      - { name: ExhaustTip, cyl: [38, 160], at: [480, 355, -2030], rx: 90, mat: chrome, mirror: x }
      - { name: AxleFront, cyl: [44, 1560], at: [0, "$wheelR", 1320], rz: 90, mat: steel }
      - { name: AxleRear, cyl: [44, 1560], at: [0, "$wheelR", -1320], rz: 90, mat: steel }
      - { name: TireF, cyl: ["$wheelR", 230], at: ["$trackHalf", "$wheelR", 1320], rz: 90, mat: rubber, mirror: x }
      - { name: TireR, cyl: ["$wheelR", 240], at: ["$trackHalf", "$wheelR", -1320], rz: 90, mat: rubber, mirror: x }
      - { name: RimF, annulus: [430, 150, 242, 12], at: ["$trackHalf", "$wheelR", 1320], rz: 90, mat: chrome, mirror: x }
      - { name: RimR, annulus: [430, 150, 252, 12], at: ["$trackHalf", "$wheelR", -1320], rz: 90, mat: chrome, mirror: x }
  - id: Hood
    mass: 18
    solids:
      - { name: HoodPanel, box: [1480, 36, 1180], at: [0, 770, 1300], mat: paint }
    joint:
      parent: Chassis
      kind: revolute
      seam: [Hood, HoodPanel, ["-z", "-y"], "+y"]
      rangeDeg: [0, 65]
      latchNm: 18
      damping: 2.5
      breakaway: { forceN: 3800, torqueNm: 850 }
  - id: DoorL
    mass: 24
    solids:
      - { name: DoorSlabL, box: [130, 380, 1240], at: [754, 560, -10], mat: paint }
    joint:
      parent: Chassis
      kind: revolute
      seam: [DoorL, DoorSlabL, ["+z", "-x"], "+x"]
      rangeDeg: [0, 68]
      latchNm: 14
      damping: 2.0
      breakaway: { forceN: 3400, torqueNm: 760 }
  - id: DoorR
    mass: 24
    solids:
      - { name: DoorSlabR, box: [130, 380, 1240], at: [-754, 560, -10], mat: paint }
    joint:
      parent: Chassis
      kind: revolute
      seam: [DoorR, DoorSlabR, ["+z", "+x"], "-x"]
      rangeDeg: [0, 68]
      latchNm: 14
      damping: 2.0
      breakaway: { forceN: 3400, torqueNm: 760 }
`;

