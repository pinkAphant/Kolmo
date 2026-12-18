import * as THREE from 'three';
import {
  cadChamferBox,
  cadCylinder,
  cadLathe,
  cadRing,
  cadStrut,
  mergeCadParts,
} from './c12MeshOps.ts';
import type { C12SkinPalette } from './c12Themes.ts';
import { createC12SinglePieceGeometry } from './c12Geometries.ts';
import type { GlbCatalogItem } from './glbCatalog.ts';

function clampMin(val: number, min: number): number {
  return val > min ? val : min;
}

function stripCadCreaseAttributes(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  geo.deleteAttribute('_cadBary');
  geo.deleteAttribute('_cadEdge');
  return geo;
}

/**
 * Synthesizes a watertight, multi-part, chamfered/lathed/strut CAD carcass for any catalog prop
 * within its exact SI `[widthM, heightM, depthM]` envelope and ground datum `minYM`, replacing
 * single-box placeholders with distinct silhouettes across all placement slots (`surface`, `seat`,
 * `wall`, `floor`, `top`, `mount`, `c12`).
 */
export function buildCatalogPropCarcassGeometry(
  meta: GlbCatalogItem | undefined,
  file: string,
  w: number,
  h: number,
  d: number,
  minY: number,
  cx: number,
  cz: number,
  jointCount: number,
  pal: C12SkinPalette,
): THREE.BufferGeometry {
  if (meta?.skinPieceKind) {
    return stripCadCreaseAttributes(createC12SinglePieceGeometry(meta.skinPieceKind, undefined, pal.id));
  }

  const slug = (meta?.slug ?? file.replace(/\.glb$/i, '')).toLowerCase();
  const slot = meta?.slot ?? (h <= 0.08 ? 'floor' : h <= 0.45 && Math.max(w, d) <= 0.55 ? 'top' : 'wall');
  const y0 = minY;
  const yTop = minY + h;
  const parts: THREE.BufferGeometry[] = [];
  const carcassD = jointCount > 0 ? Math.max(0.05, d - 0.044) : d;
  const carcassZ = jointCount > 0 ? cz - 0.022 : cz;

  if (slot === 'surface') {
    const isIslandOrCounter = /(island|counter|checkout|console|bar_counter)/.test(slug);
    const isPedestalTable = /(pub|cocktail|bistro)/.test(slug) && Math.abs(w - d) < 0.25;
    const topT = Math.min(0.068, Math.max(0.026, h * 0.085));
    const topCy = yTop - topT * 0.5;
    parts.push(cadChamferBox(w, topT, d, cx, topCy, cz, pal.stairTread, Math.min(0.012, topT * 0.26)));

    if (isIslandOrCounter) {
      const plinthH = Math.min(0.09, h * 0.12);
      const bodyH = clampMin(h - topT - plinthH, 0.08);
      const bodyW = clampMin(w - 0.06, 0.08);
      const bodyD = clampMin(carcassD - 0.05, 0.06);
      parts.push(cadChamferBox(bodyW - 0.04, plinthH, bodyD - 0.04, cx, y0 + plinthH * 0.5, carcassZ, pal.plinthBase, 0.006));
      parts.push(cadChamferBox(bodyW, bodyH, bodyD, cx, y0 + plinthH + bodyH * 0.5, carcassZ, pal.doorFrame, 0.008));
      // Decorative side trim stiles
      for (const sx of [-1, 1]) {
        parts.push(
          cadChamferBox(
            0.036,
            bodyH * 0.88,
            clampMin(bodyD * 0.86, 0.04),
            cx + sx * (bodyW * 0.5 - 0.02),
            y0 + plinthH + bodyH * 0.5,
            carcassZ,
            pal.wallTrim,
            0.004,
          ),
        );
      }
    } else if (isPedestalTable) {
      const baseR = Math.min(w, d) * 0.34;
      const baseH = Math.min(0.048, h * 0.08);
      const colH = clampMin(h - topT - baseH, 0.12);
      const colR = Math.min(0.065, baseR * 0.28);
      parts.push(
        cadLathe(
          [
            [0, 0],
            [baseR, 0],
            [baseR * 0.94, baseH * 0.45],
            [colR * 1.4, baseH],
            [colR, baseH + colH * 0.12],
            [colR * 0.92, baseH + colH],
            [0, baseH + colH],
          ],
          12,
          cx,
          y0,
          cz,
          pal.hardwareMetal,
        ),
      );
      parts.push(cadChamferBox(w * 0.56, Math.min(0.05, colH * 0.2), d * 0.56, cx, yTop - topT - 0.025, cz, pal.doorFrame, 0.006));
    } else {
      const apronH = Math.min(0.085, Math.max(0.035, h * 0.11));
      const legH = clampMin(h - topT, 0.08);
      const legInsetX = Math.min(0.075, w * 0.14);
      const legInsetZ = Math.min(0.075, d * 0.14);
      const legRTop = Math.min(0.032, Math.min(w, d) * 0.065);
      const legRBot = legRTop * 0.72;
      parts.push(
        cadChamferBox(
          clampMin(w - legInsetX * 1.4, 0.06),
          apronH,
          clampMin(carcassD - legInsetZ * 1.4, 0.06),
          cx,
          yTop - topT - apronH * 0.5,
          carcassZ,
          pal.doorFrame,
          0.006,
        ),
      );
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const lx = cx + sx * (w * 0.5 - legInsetX);
          const lz = cz + sz * (d * 0.5 - legInsetZ);
          parts.push(cadStrut([lx, y0, lz], [lx, y0 + legH, lz], legRBot, legRTop, 8, pal.doorFrame));
        }
      }
      // Lower stretcher bar for larger benches / trestle tables
      if (w >= 0.95 && h >= 0.65) {
        parts.push(
          cadChamferBox(
            clampMin(w - legInsetX * 2.2, 0.1),
            0.036,
            0.044,
            cx,
            y0 + Math.min(0.2, legH * 0.28),
            cz,
            pal.roofSeam,
            0.005,
          ),
        );
      }
    }
    return stripCadCreaseAttributes(mergeCadParts(parts));
  }

  if (slot === 'seat') {
    const isStool = /(stool|throne)/.test(slug);
    const isOttoman = /(ottoman|beanbag)/.test(slug);
    const isArmchair = /(armchair|sofa|loveseat|recliner|club)/.test(slug);

    if (isStool) {
      const seatH = Math.min(0.095, Math.max(0.045, h * 0.14));
      const seatR = Math.min(w, d) * 0.46;
      const baseR = seatR * 0.92;
      const stemH = clampMin(h - seatH, 0.12);
      parts.push(
        cadLathe(
          [
            [0, 0],
            [baseR, 0],
            [baseR * 0.9, 0.03],
            [0.038, 0.065],
            [0.032, stemH],
            [0, stemH],
          ],
          12,
          cx,
          y0,
          cz,
          pal.hardwareMetal,
        ),
      );
      if (stemH > 0.34) {
        parts.push(
          cadRing(
            baseR * 0.82,
            baseR * 0.68,
            0.02,
            14,
            cx,
            y0 + stemH * 0.34,
            cz,
            pal.roofSeam,
            { rx: Math.PI * 0.5 },
          ),
        );
      }
      parts.push(
        cadLathe(
          [
            [0, 0],
            [seatR * 0.88, 0],
            [seatR, seatH * 0.35],
            [seatR * 0.96, seatH * 0.82],
            [seatR * 0.72, seatH],
            [0, seatH],
          ],
          14,
          cx,
          yTop - seatH,
          cz,
          pal.doorPanel,
        ),
      );
      return stripCadCreaseAttributes(mergeCadParts(parts));
    }

    if (isOttoman) {
      const footH = Math.min(0.08, h * 0.2);
      const cushionH = clampMin(h - footH, 0.12);
      parts.push(cadChamferBox(w, cushionH, d, cx, y0 + footH + cushionH * 0.5, cz, pal.doorPanel, Math.min(0.045, cushionH * 0.22)));
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          parts.push(
            cadStrut(
              [cx + sx * (w * 0.38), y0, cz + sz * (d * 0.38)],
              [cx + sx * (w * 0.38), y0 + footH, cz + sz * (d * 0.38)],
              0.022,
              0.03,
              8,
              pal.doorFrame,
            ),
          );
        }
      }
      return stripCadCreaseAttributes(mergeCadParts(parts));
    }

    const seatY = y0 + Math.min(0.46, Math.max(0.28, h * 0.48));
    const seatT = Math.min(0.11, Math.max(0.055, h * 0.12));
    const backT = Math.min(0.11, Math.max(0.055, d * 0.14));
    const backH = clampMin(yTop - seatY, 0.18);
    const armW = isArmchair ? Math.min(0.12, w * 0.16) : 0;

    // 4 tapered legs
    const lxOff = Math.max(0.04, w * 0.5 - 0.055);
    const lzOff = Math.max(0.04, d * 0.5 - 0.055);
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        parts.push(
          cadStrut(
            [cx + sx * lxOff, y0, cz + sz * lzOff],
            [cx + sx * lxOff, seatY - seatT * 0.4, cz + sz * lzOff],
            0.02,
            0.028,
            8,
            pal.doorFrame,
          ),
        );
      }
    }
    // Chamfered seat deck & cushion
    parts.push(
      cadChamferBox(
        clampMin(w - armW * 1.4, 0.2),
        seatT,
        d * 0.92,
        cx,
        seatY,
        cz + d * 0.02,
        pal.doorPanel,
        Math.min(0.028, seatT * 0.28),
      ),
    );
    // Chamfered backrest along -Z rear
    parts.push(
      cadChamferBox(
        w * 0.94,
        backH,
        backT,
        cx,
        seatY + backH * 0.5,
        cz - d * 0.5 + backT * 0.5,
        pal.wallExteriorAccent,
        Math.min(0.028, backT * 0.28),
      ),
    );
    if (isArmchair && armW > 0.03) {
      const armH = Math.min(0.24, backH * 0.55);
      for (const sx of [-1, 1]) {
        parts.push(
          cadChamferBox(
            armW,
            armH,
            d * 0.86,
            cx + sx * (w * 0.5 - armW * 0.5),
            seatY + armH * 0.5,
            cz + d * 0.04,
            pal.doorFrame,
            0.018,
          ),
        );
      }
    }
    return stripCadCreaseAttributes(mergeCadParts(parts));
  }

  if (slot === 'floor') {
    if (h <= 0.08) {
      // Flat woven rug / mat with inset contrasting border trim
      const baseH = h * 0.65;
      const trimH = h - baseH;
      parts.push(cadChamferBox(w, baseH, d, cx, y0 + baseH * 0.5, cz, pal.wallExteriorAccent, Math.min(0.004, baseH * 0.2)));
      const border = Math.min(0.14, Math.min(w, d) * 0.14);
      parts.push(
        cadChamferBox(
          clampMin(w - border * 2, 0.08),
          trimH,
          clampMin(d - border * 2, 0.08),
          cx,
          y0 + baseH + trimH * 0.5,
          cz,
          pal.deckPrimary,
          Math.min(0.003, trimH * 0.2),
        ),
      );
      return stripCadCreaseAttributes(mergeCadParts(parts));
    }

    if (/(lamp|torchiere)/.test(slug)) {
      const baseR = Math.min(w, d) * 0.44;
      const shadeR = Math.min(w, d) * 0.46;
      const shadeH = Math.min(0.38, h * 0.24);
      const poleH = clampMin(h - shadeH, 0.4);
      parts.push(
        cadLathe(
          [
            [0, 0],
            [baseR, 0],
            [baseR * 0.9, 0.04],
            [0.032, 0.085],
            [0.022, poleH],
            [0, poleH],
          ],
          12,
          cx,
          y0,
          cz,
          pal.hardwareMetal,
        ),
      );
      parts.push(
        cadLathe(
          [
            [0, 0],
            [shadeR, 0],
            [shadeR * 0.72, shadeH],
            [0, shadeH],
          ],
          14,
          cx,
          yTop - shadeH,
          cz,
          pal.wallTrim,
        ),
      );
      return stripCadCreaseAttributes(mergeCadParts(parts));
    }

    // Tall freestanding floor fixture (e.g. jukebox / display kiosk)
    const plinthH = Math.min(0.12, h * 0.1);
    const crownH = Math.min(0.24, h * 0.18);
    const bodyH = clampMin(h - plinthH - crownH, 0.2);
    parts.push(cadChamferBox(w, plinthH, d, cx, y0 + plinthH * 0.5, cz, pal.plinthBase, 0.01));
    parts.push(cadChamferBox(w * 0.94, bodyH, d * 0.92, cx, y0 + plinthH + bodyH * 0.5, cz, pal.doorPanel, 0.024));
    parts.push(cadChamferBox(w * 0.86, crownH, d * 0.82, cx, yTop - crownH * 0.5, cz, pal.hardwareMetal, Math.min(0.06, crownH * 0.3)));
    parts.push(cadChamferBox(w * 0.64, bodyH * 0.34, 0.03, cx, y0 + plinthH + bodyH * 0.65, cz + d * 0.46, pal.glassTint, 0.006));
    return stripCadCreaseAttributes(mergeCadParts(parts));
  }

  if (slot === 'top') {
    const isVessel = /(kettle|bowl|planter|alembic|canister|lantern|bottle|mug)/.test(slug);
    const isLamp = /lamp/.test(slug);

    if (isVessel) {
      const rMax = Math.min(w, d) * 0.46;
      const isBowl = /bowl/.test(slug);
      const profile = isBowl
        ? ([
            [0, 0],
            [rMax * 0.48, 0],
            [rMax * 0.84, h * 0.38],
            [rMax, h * 0.86],
            [rMax * 0.92, h],
            [0, h],
          ] as const)
        : ([
            [0, 0],
            [rMax * 0.76, 0],
            [rMax, h * 0.32],
            [rMax * 0.86, h * 0.72],
            [rMax * 0.48, h * 0.88],
            [rMax * 0.56, h],
            [0, h],
          ] as const);
      parts.push(cadLathe(profile, 12, cx, y0, cz, pal.wallExteriorAccent));
      return stripCadCreaseAttributes(mergeCadParts(parts));
    }

    if (isLamp) {
      const baseR = Math.min(w, d) * 0.42;
      const shadeH = h * 0.38;
      parts.push(
        cadLathe(
          [
            [0, 0],
            [baseR, 0],
            [baseR * 0.85, h * 0.09],
            [0.02, h * 0.14],
            [0.016, h - shadeH],
            [0, h - shadeH],
          ],
          10,
          cx,
          y0,
          cz,
          pal.hardwareMetal,
        ),
      );
      parts.push(
        cadChamferBox(w * 0.88, shadeH, d * 0.78, cx, yTop - shadeH * 0.5, cz, pal.wallExteriorAccent, Math.min(0.025, shadeH * 0.25)),
      );
      return stripCadCreaseAttributes(mergeCadParts(parts));
    }

    // Stepped desktop appliance / instrument (clock, turntable, register, espresso, vise, hopper)
    const baseH = Math.max(0.024, h * 0.32);
    const topH = clampMin(h - baseH, 0.024);
    parts.push(cadChamferBox(w, baseH, carcassD, cx, y0 + baseH * 0.5, carcassZ, pal.plinthBase, Math.min(0.012, baseH * 0.24)));
    parts.push(
      cadChamferBox(
        w * 0.84,
        topH,
        clampMin(carcassD * 0.78, 0.03),
        cx,
        y0 + baseH + topH * 0.5,
        carcassZ - carcassD * 0.06,
        pal.doorFrame,
        Math.min(0.015, topH * 0.22),
      ),
    );
    const dialR = Math.min(w, topH) * 0.22;
    if (dialR >= 0.012) {
      parts.push(
        cadCylinder(
          dialR,
          dialR,
          0.024,
          10,
          cx,
          y0 + baseH + topH * 0.52,
          carcassZ + carcassD * 0.36,
          pal.hardwareMetal,
          { rx: Math.PI * 0.5 },
        ),
      );
    }
    return stripCadCreaseAttributes(mergeCadParts(parts));
  }

  if (slot === 'mount') {
    // Framed architectural wall mount (clock, sconce, framed landscape, sign, rack, dartboard cabinet)
    const frameW = Math.min(0.055, Math.min(w, h) * 0.14);
    const backingD = Math.max(0.018, carcassD * 0.45);
    const rimD = Math.max(0.018, carcassD - backingD);
    parts.push(cadChamferBox(w, h, backingD, cx, y0 + h * 0.5, carcassZ - rimD * 0.5, pal.doorFrame, Math.min(0.008, backingD * 0.25)));
    if (w > frameW * 2.4 && h > frameW * 2.4) {
      const innerW = w - frameW * 2;
      const innerH = h - frameW * 2;
      parts.push(cadChamferBox(w, frameW, rimD, cx, yTop - frameW * 0.5, carcassZ + backingD * 0.5, pal.stairTread, 0.005));
      parts.push(cadChamferBox(w, frameW, rimD, cx, y0 + frameW * 0.5, carcassZ + backingD * 0.5, pal.stairTread, 0.005));
      parts.push(cadChamferBox(frameW, innerH, rimD, cx - w * 0.5 + frameW * 0.5, y0 + h * 0.5, carcassZ + backingD * 0.5, pal.stairTread, 0.005));
      parts.push(cadChamferBox(frameW, innerH, rimD, cx + w * 0.5 - frameW * 0.5, y0 + h * 0.5, carcassZ + backingD * 0.5, pal.stairTread, 0.005));
      parts.push(
        cadChamferBox(innerW * 0.92, innerH * 0.92, 0.012, cx, y0 + h * 0.5, carcassZ + backingD * 0.15, pal.glassTint, 0.002),
      );
    }
    return stripCadCreaseAttributes(mergeCadParts(parts));
  }

  // Default: slot === 'wall' (cabinets, credenzas, bookcases, fridges, lockers, arcade/pinball cabs, amp stacks)
  if (/pinball|arcade/.test(slug)) {
    const isPinball = /pinball/.test(slug);
    const legH = isPinball ? h * 0.42 : h * 0.08;
    const bodyH = isPinball ? h * 0.26 : h * 0.62;
    const headH = clampMin(h - legH - bodyH, 0.2);

    if (isPinball) {
      for (const sx of [-1, 1]) {
        for (const sz of [-1, 1]) {
          const lx = cx + sx * (w * 0.42);
          const lz = cz + sz * (carcassD * 0.42);
          parts.push(cadStrut([lx, y0, lz], [lx, y0 + legH, lz], 0.022, 0.028, 8, pal.hardwareMetal));
        }
      }
      parts.push(cadChamferBox(w, bodyH, carcassD, cx, y0 + legH + bodyH * 0.5, carcassZ, pal.doorPanel, 0.018));
      parts.push(
        cadChamferBox(
          w * 0.94,
          headH,
          clampMin(carcassD * 0.26, 0.18),
          cx,
          yTop - headH * 0.5,
          carcassZ - carcassD * 0.34,
          pal.wallExteriorAccent,
          0.018,
        ),
      );
      parts.push(
        cadChamferBox(
          w * 0.84,
          0.024,
          carcassD * 0.72,
          cx,
          y0 + legH + bodyH + 0.012,
          carcassZ + carcassD * 0.08,
          pal.glassTint,
          0.004,
        ),
      );
    } else {
      parts.push(cadChamferBox(w, legH, carcassD, cx, y0 + legH * 0.5, carcassZ, pal.plinthBase, 0.01));
      parts.push(cadChamferBox(w * 0.96, bodyH, carcassD * 0.94, cx, y0 + legH + bodyH * 0.5, carcassZ, pal.doorPanel, 0.018));
      parts.push(cadChamferBox(w, headH, carcassD * 0.76, cx, yTop - headH * 0.5, carcassZ - carcassD * 0.08, pal.wallExteriorAccent, 0.018));
      // Angled CRT screen bezel & control deck
      parts.push(cadChamferBox(w * 0.8, bodyH * 0.36, 0.04, cx, y0 + legH + bodyH * 0.76, carcassZ + carcassD * 0.44, pal.glassTint, 0.008, { rx: -0.22 }));
      parts.push(cadChamferBox(w * 0.92, 0.07, 0.22, cx, y0 + legH + bodyH * 0.5, carcassZ + carcassD * 0.42, pal.hardwareMetal, 0.01));
    }
    return stripCadCreaseAttributes(mergeCadParts(parts));
  }

  if (/(bookcase|bookshelf|rack|shelving)/.test(slug)) {
    const plinthH = Math.min(0.1, h * 0.08);
    const capH = Math.min(0.06, h * 0.05);
    const sideT = Math.min(0.048, w * 0.06);
    const backT = Math.min(0.032, carcassD * 0.14);
    const midH = clampMin(h - plinthH - capH, 0.15);
    parts.push(cadChamferBox(w, plinthH, carcassD, cx, y0 + plinthH * 0.5, carcassZ, pal.plinthBase, 0.006));
    parts.push(cadChamferBox(w, capH, carcassD + 0.02, cx, yTop - capH * 0.5, carcassZ, pal.stairTread, 0.008));
    parts.push(
      cadChamferBox(
        w - sideT * 2,
        midH,
        backT,
        cx,
        y0 + plinthH + midH * 0.5,
        carcassZ - carcassD * 0.5 + backT * 0.5,
        pal.plinthTrim,
        Math.min(0.004, backT * 0.18),
      ),
    );
    for (const sx of [-1, 1]) {
      parts.push(
        cadChamferBox(sideT, midH, carcassD, cx + sx * (w * 0.5 - sideT * 0.5), y0 + plinthH + midH * 0.5, carcassZ, pal.doorFrame, 0.005),
      );
    }
    const shelfCount = Math.max(2, Math.min(5, Math.round(midH / 0.36)));
    for (let s = 1; s < shelfCount; s++) {
      const sy = y0 + plinthH + (midH * s) / shelfCount;
      parts.push(cadChamferBox(w - sideT * 2, 0.028, carcassD - backT, cx, sy, carcassZ + backT * 0.5, pal.stairTread, 0.004));
    }
    return stripCadCreaseAttributes(mergeCadParts(parts));
  }

  // Architectural casework carcass (credenza, wardrobe, dresser, fridge, sink counter, locker, vanity, amp stack)
  const plinthH = Math.min(0.1, Math.max(0.045, h * 0.08));
  const capH = Math.min(0.065, Math.max(0.032, h * 0.055));
  const bodyH = clampMin(h - plinthH - capH, 0.12);
  parts.push(
    cadChamferBox(
      clampMin(w - 0.04, 0.06),
      plinthH,
      clampMin(carcassD - 0.04, 0.04),
      cx,
      y0 + plinthH * 0.5,
      carcassZ - 0.01,
      pal.plinthBase,
      0.006,
    ),
  );
  parts.push(
    cadChamferBox(
      w,
      bodyH,
      carcassD,
      cx,
      y0 + plinthH + bodyH * 0.5,
      carcassZ,
      pal.doorFrame,
      Math.min(0.014, Math.min(w, bodyH, carcassD) * 0.08),
    ),
  );
  parts.push(
    cadChamferBox(
      w + 0.02,
      capH,
      carcassD + 0.02,
      cx,
      yTop - capH * 0.5,
      carcassZ,
      pal.stairTread,
      Math.min(0.01, capH * 0.25),
    ),
  );

  // Subtle domain detail on top/front (amp cones or backsplash)
  if (/amp/.test(slug)) {
    const rOuter = Math.min(w, bodyH * 0.45) * 0.36;
    if (rOuter > 0.05) {
      for (const frac of [0.3, 0.72]) {
        parts.push(
          cadRing(
            rOuter,
            rOuter * 0.74,
            0.024,
            14,
            cx,
            y0 + plinthH + bodyH * frac,
            carcassZ + carcassD * 0.5 + 0.01,
            pal.hardwareMetal,
          ),
        );
      }
    }
  } else if (/(sink|vanity)/.test(slug)) {
    parts.push(cadCylinder(0.018, 0.022, 0.18, 8, cx, yTop + 0.06, carcassZ - carcassD * 0.28, pal.hardwareMetal));
    parts.push(cadChamferBox(0.028, 0.028, 0.12, cx, yTop + 0.14, carcassZ - carcassD * 0.18, pal.hardwareMetal, 0.004));
  }

  return stripCadCreaseAttributes(mergeCadParts(parts));
}

/**
 * Synthesizes a beveled, paneled articulated door/drawer leaf with pull hardware in local joint space
 * (`x ∈ [0, leafW]`, `y ∈ [0, leafH]`, `z ∈ [-leafT/2, +leafT/2]`).
 */
export function buildCatalogPropLeafGeometry(
  leafW: number,
  leafH: number,
  leafT: number,
  pal: C12SkinPalette,
): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const w = Math.max(0.06, leafW * 0.96);
  const h = Math.max(0.06, leafH);
  const t = Math.max(0.024, leafT);

  parts.push(cadChamferBox(w, h, t, w * 0.5, h * 0.5, 0, pal.doorPanel, Math.min(0.008, t * 0.22)));
  if (w > 0.14 && h > 0.14) {
    parts.push(
      cadChamferBox(
        w - 0.07,
        h - 0.08,
        0.012,
        w * 0.5,
        h * 0.5,
        t * 0.5 + 0.004,
        pal.doorAccent,
        0.003,
      ),
    );
  }
  const handleH = Math.min(0.14, Math.max(0.04, h * 0.22));
  parts.push(
    cadChamferBox(
      0.018,
      handleH,
      0.028,
      Math.max(0.02, w - 0.042),
      h * 0.52,
      t * 0.5 + 0.016,
      pal.hardwareMetal,
      0.003,
    ),
  );
  return stripCadCreaseAttributes(mergeCadParts(parts));
}
