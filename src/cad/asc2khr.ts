import type { KhrCadSolid } from "@khr3/cad";
import { createDrawingCompiler } from "@khr3/cad/ascii";

export interface EmojiMacroDef {
  name: string;
  role: "driver" | "rotor" | "prop" | "thruster" | "flora" | "structure";
  /** Pre-made pure-ASCII character sprite so emojis lower cleanly into pure ASCII too. */
  ascii: readonly string[];
  color: string;
  accent: string;
  dark: string;
  /** Semantic builder kind for articulated 3D KhrCadSolid generation. */
  archetype: "critter" | "gear" | "wheel" | "pizza" | "rocket" | "tree" | "castle" | "bomb";
  ears?: "round" | "fluffy" | "point" | "long" | "none";
  face?: "spoon" | "beak" | "snout" | "wide" | "muzzle";
  jointKind?: "revolute" | "fixed";
  driveVel?: number;
}

export const EMOJI_MACROS: Readonly<Record<string, EmojiMacroDef>> = {
  "🐨": {
    name: "koala",
    role: "driver",
    ascii: [" (\\(\\ ", " (='.')", " O(\")(\")"],
    color: "#93a1b5",
    accent: "#eef1f5",
    dark: "#2d3040",
    archetype: "critter",
    ears: "fluffy",
    face: "spoon",
    jointKind: "revolute",
  },
  "🦆": {
    name: "duck",
    role: "driver",
    ascii: ["  __  ", "<(o )_", " (  _)", "  ^^  "],
    color: "#f5d24a",
    accent: "#fff4c4",
    dark: "#f08a24",
    archetype: "critter",
    ears: "none",
    face: "beak",
    jointKind: "revolute",
  },
  "🐸": {
    name: "frog",
    role: "driver",
    ascii: [" (o)(o)", " / -- \\", "(_/  \\_)"],
    color: "#4fbf4a",
    accent: "#e6f7a8",
    dark: "#1f6b34",
    archetype: "critter",
    ears: "round",
    face: "wide",
    jointKind: "revolute",
  },
  "🦝": {
    name: "raccoon",
    role: "driver",
    ascii: [" /\\_/\\", "( o.o )", " > ^ < "],
    color: "#768296",
    accent: "#e5e9f0",
    dark: "#222630",
    archetype: "critter",
    ears: "point",
    face: "muzzle",
    jointKind: "revolute",
  },
  "🦊": {
    name: "fox",
    role: "driver",
    ascii: [" /\\_/\\", "( >.< )", " /   \\ "],
    color: "#e2572b",
    accent: "#fff4e4",
    dark: "#3a2028",
    archetype: "critter",
    ears: "point",
    face: "snout",
    jointKind: "revolute",
  },
  "🐻": {
    name: "bear",
    role: "driver",
    ascii: [" ()__()", " (o  o)", " /(__)\\"],
    color: "#9a5b32",
    accent: "#e8c08c",
    dark: "#4a2815",
    archetype: "critter",
    ears: "round",
    face: "snout",
    jointKind: "revolute",
  },
  "🐱": {
    name: "cat",
    role: "driver",
    ascii: [" /\\_/\\", "(=^.^=)", " (\")(\")"],
    color: "#f28c38",
    accent: "#fff0d8",
    dark: "#a84f17",
    archetype: "critter",
    ears: "point",
    face: "muzzle",
    jointKind: "revolute",
  },
  "🐰": {
    name: "bunny",
    role: "driver",
    ascii: [" (\\(\\ ", " ( -.-)", " o_(\")(\")"],
    color: "#f3e3ea",
    accent: "#ffffff",
    dark: "#f59ab5",
    archetype: "critter",
    ears: "long",
    face: "muzzle",
    jointKind: "revolute",
  },
  "⚙️": {
    name: "gear",
    role: "rotor",
    ascii: [" _*_ ", "(*O*)", " _*_ "],
    color: "#94a3b8",
    accent: "#cbd5e1",
    dark: "#334155",
    archetype: "gear",
    jointKind: "revolute",
    driveVel: 6.0,
  },
  "⚙": {
    name: "gear",
    role: "rotor",
    ascii: [" _*_ ", "(*O*)", " _*_ "],
    color: "#94a3b8",
    accent: "#cbd5e1",
    dark: "#334155",
    archetype: "gear",
    jointKind: "revolute",
    driveVel: 6.0,
  },
  "🛞": {
    name: "wheel",
    role: "rotor",
    ascii: [" .---. ", "/ (O) \\", " '---' "],
    color: "#1e293b",
    accent: "#94a3b8",
    dark: "#0f172a",
    archetype: "wheel",
    jointKind: "revolute",
    driveVel: 8.0,
  },
  "🍕": {
    name: "pizza",
    role: "prop",
    ascii: ["  /\\  ", " /oo\\ ", "/____\\"],
    color: "#f59e0b",
    accent: "#fde68a",
    dark: "#dc2626",
    archetype: "pizza",
    jointKind: "fixed",
  },
  "🚀": {
    name: "rocket",
    role: "thruster",
    ascii: ["  /\\  ", " |()| ", "/_||_\\"],
    color: "#e2e8f0",
    accent: "#ef4444",
    dark: "#38bdf8",
    archetype: "rocket",
    jointKind: "fixed",
  },
  "💣": {
    name: "bomb",
    role: "prop",
    ascii: ["  _~* ", " /   \\", " \\___/"],
    color: "#1e293b",
    accent: "#f97316",
    dark: "#facc15",
    archetype: "bomb",
    jointKind: "fixed",
  },
  "🌳": {
    name: "tree",
    role: "flora",
    ascii: [" .--. ", "(____)", "  ||  "],
    color: "#22c55e",
    accent: "#86efac",
    dark: "#78350f",
    archetype: "tree",
    jointKind: "fixed",
  },
  "🏰": {
    name: "castle",
    role: "structure",
    ascii: ["|_|_|_|", "| [ ] |", "|_____|"],
    color: "#94a3b8",
    accent: "#cbd5e1",
    dark: "#475569",
    archetype: "castle",
    jointKind: "fixed",
  },
};

function buildEmojiMacroSolids(
  def: EmojiMacroDef,
  scaleM: number,
): KhrCadSolid[] {
  const s = scaleM;
  switch (def.archetype) {
    case "gear":
      return [
        {
          kind: "profile",
          name: `${def.name}_gear`,
          depth: s * 0.55,
          color: def.color,
          metalness: 0.7,
          roughness: 0.3,
          profile: {
            kind: "gear",
            teeth: 10,
            moduleM: s * 0.14,
            boreM: s * 0.32,
          },
        },
      ];
    case "wheel":
      return [
        {
          kind: "cylinder",
          name: `${def.name}_tire`,
          height: s * 0.6,
          radiusBottom: s * 0.9,
          radiusTop: s * 0.9,
          quat: [Math.SQRT1_2, 0, 0, Math.SQRT1_2],
          color: def.color,
          roughness: 0.85,
        },
        {
          kind: "cylinder",
          name: `${def.name}_rim`,
          height: s * 0.64,
          radiusBottom: s * 0.48,
          radiusTop: s * 0.48,
          quat: [Math.SQRT1_2, 0, 0, Math.SQRT1_2],
          color: def.accent,
          metalness: 0.65,
        },
      ];
    case "pizza":
      return [
        {
          kind: "profile",
          name: "pizza_slice",
          depth: s * 0.25,
          color: def.color,
          profile: {
            kind: "polygon",
            outline: [
              [-s * 0.7, -s * 0.5],
              [s * 0.7, -s * 0.5],
              [0, s * 0.95],
            ],
          },
        },
        {
          kind: "cylinder",
          name: "pepperoni",
          height: s * 0.3,
          radiusBottom: s * 0.18,
          at: [0, 0, 0],
          quat: [Math.SQRT1_2, 0, 0, Math.SQRT1_2],
          color: def.dark,
        },
      ];
    case "rocket":
      return [
        {
          kind: "revolve",
          name: "fuselage",
          segments: 20,
          color: def.color,
          metalness: 0.4,
          profile: [
            [0, s * 1.3],
            [s * 0.42, s * 0.45],
            [s * 0.48, -s * 0.7],
            [s * 0.3, -s * 0.95],
            [0, -s * 0.95],
          ],
        },
        {
          kind: "repeat",
          mode: "radial",
          count: 3,
          radius: s * 0.52,
          at: [0, -s * 0.6, 0],
          solid: {
            kind: "box",
            size: [s * 0.45, s * 0.55, s * 0.09],
            color: def.accent,
          },
        },
      ];
    case "bomb":
      return [
        { kind: "sphere", name: "shell", radius: s * 0.78, color: def.color, metalness: 0.5 },
        { kind: "cylinder", name: "fuse_collar", height: s * 0.3, radiusBottom: s * 0.22, at: [0, s * 0.8, 0], color: def.accent },
      ];
    case "tree":
      return [
        { kind: "cylinder", name: "trunk", height: s * 0.9, radiusBottom: s * 0.22, radiusTop: s * 0.16, at: [0, -s * 0.3, 0], color: def.dark },
        { kind: "sphere", name: "canopy", radius: s * 0.75, at: [0, s * 0.45, 0], color: def.color },
      ];
    case "castle":
      return [
        { kind: "hollowBox", name: "keep", size: [s * 1.6, s * 1.5, s * 1.4], thickness: s * 0.22, open: "+y", color: def.color },
      ];
    case "critter":
    default: {
      // MangosteenTV critters.ts-inspired multi-part 3D character!
      const solids: KhrCadSolid[] = [
        {
          kind: "capsule",
          name: `${def.name}_torso`,
          height: s * 0.62,
          radiusBottom: s * 0.52,
          radiusTop: s * 0.44,
          at: [0, -s * 0.22, 0],
          color: def.color,
          roughness: 0.75,
        },
        {
          kind: "sphere",
          name: `${def.name}_head`,
          radius: s * 0.56,
          at: [0, s * 0.48, 0],
          color: def.color,
          roughness: 0.7,
        },
        {
          kind: "mirror",
          axis: "x",
          keepOriginal: true,
          solid: {
            kind: "sphere",
            name: `${def.name}_eye`,
            radius: s * 0.1,
            at: [s * 0.2, s * 0.55, s * 0.49],
            color: def.dark,
            roughness: 0.2,
          },
        },
      ];
      if (def.ears && def.ears !== "none") {
        const earY = def.ears === "long" ? s * 1.15 : s * 0.88;
        const earH = def.ears === "long" ? s * 0.62 : s * 0.24;
        const earR = def.ears === "fluffy" ? s * 0.28 : s * 0.18;
        solids.push({
          kind: "mirror",
          axis: "x",
          keepOriginal: true,
          solid: {
            kind: "capsule",
            name: `${def.name}_ear`,
            height: earH,
            radiusBottom: earR,
            radiusTop: earR * 0.8,
            at: [s * 0.44, earY, 0],
            color: def.accent,
          },
        });
      }
      if (def.face === "beak") {
        solids.push({
          kind: "profile",
          name: `${def.name}_beak`,
          depth: s * 0.28,
          at: [0, s * 0.42, s * 0.56],
          color: def.dark,
          profile: { kind: "polygon", outline: [[-s * 0.2, 0], [s * 0.2, 0], [0, -s * 0.24]] },
        });
      } else {
        solids.push({
          kind: "sphere",
          name: `${def.name}_nose`,
          radius: def.face === "spoon" ? s * 0.18 : s * 0.14,
          at: [0, s * 0.43, s * 0.54],
          color: def.dark,
        });
      }
      return solids;
    }
  }
}

export const { compileAsc2Khr, compileAsc2KhrWithReport, expandEmojiMacrosToAscii } = createDrawingCompiler(
  Object.fromEntries(Object.entries(EMOJI_MACROS).map(([glyph, design]) => [
    glyph,
    { ...design, solids: (scale: number) => buildEmojiMacroSolids(design, scale) },
  ])),
);

// ============================================================================
// 7. Built-In Esoteric Showcase Blueprints
// ============================================================================

export const ASC2KHR_PRESETS: readonly { id: string; label: string; source: string }[] = [
  {
    id: "koala_dragster",
    label: "Koala Dragster (|o_🐨_0|)",
    source: [
      "|o_🐨_0|      WHEEL_R: 0.12m",
      "              DRIVE: 8.0",
      "==========",
    ].join("\n"),
  },
  {
    id: "quack_mcsafety",
    label: "Quack McSafety (OSHA Duck)",
    source: [
      "                 .-\"\"\"-.     ",
      "                /  OSHA \\    ",
      "               |_________|   ",
      "                 __          ",
      "               <(O )___      ",
      "                ( ._> /      ",
      "                 `---'       ",
      "                             ",
      "    =========================",
      "    || CAUTION: DUCK       ||",
      "    =========================",
    ].join("\n"),
  },
  {
    id: "truss_rocket_rig",
    label: "Perforated Truss + ⚙️ + 🚀",
    source: [
      " +----+----+   🚀  ",
      " |    |    |       ",
      " +----+----+       ",
      "   @______0    DRIVE: 6.0",
      "===================",
    ].join("\n"),
  },
  {
    id: "mangosteen_party_cart",
    label: "MangosteenTV Party Cart (🦆🍕⚙️)",
    source: [
      "   🦆   🍕   ",
      " +--------+  ",
      " |  ⚙️    |  ",
      " +--------+  ",
      "  @______0   DRIVE: 7.5",
      "=============",
    ].join("\n"),
  },
];
