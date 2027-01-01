// World editor model: c12 Street pads joined by @khr3/roads splines through their edge sockets.
// Pure and React-free so the editor UI and the tests share one source of truth.
import {
  c12ToMeters, canPlaceWithIndex, createPlacementIndex, edgeSpan, latticePose, MODULE_STEPS,
  poseFromJSON, poseToJSON, SIDE_METERS, worldSockets, YAW_STEPS,
  type PiecePose, type PiecePoseJSON, type PlacementIndex, type Socket,
} from "@khr3/c12";
import { buildRoadNetwork, ConstraintError, connectRoad, type RoutedRoad, type XZ } from "@khr3/roads";

/** One edge socket of one Street pad. Street pads have four, at local yaws 0, 3, 6 and 9. */
export interface SocketRef { readonly pad: string; readonly socket: number }
export interface WorldPad { readonly id: string; readonly pose: PiecePoseJSON }
/** A road leaves `from` and enters `to`. Both ends are pad sockets, so every road joins c12. */
export interface WorldRoad { readonly id: string; readonly from: SocketRef; readonly to: SocketRef }
/** A vault GLB placed on the ground: its vault key, where it stands and its turn in 30° steps. */
export interface WorldProp { readonly id: string; readonly key: string; readonly at: XZ; readonly turn: number }
export interface WorldDoc {
  readonly pads: readonly WorldPad[]; readonly roads: readonly WorldRoad[]; readonly props: readonly WorldProp[]; readonly next: number;
}
/** Where a road end lands: an existing socket, or open ground where a new pad is planted. */
export type RoadEnd = { readonly socket: SocketRef } | { readonly ground: XZ };
export type Edit = { readonly ok: true; readonly doc: WorldDoc } | { readonly ok: false; readonly reason: string };

export const EMPTY_WORLD: WorldDoc = Object.freeze({ pads: [], roads: [], props: [], next: 1 });
const TURN = (2 * Math.PI) / YAW_STEPS;
const PAD_INSET = 0.05; // pads may touch pavement at their sockets, never overlap it
const END_TRIM = 0.75;   // ignore the last meters of a road where it legitimately meets its pads

const sameSocket = (a: SocketRef, b: SocketRef) => a.pad === b.pad && a.socket === b.socket;
const padPose = (pad: WorldPad): PiecePose => poseFromJSON(pad.pose);

function padOf(doc: WorldDoc, id: string): WorldPad {
  const pad = doc.pads.find(p => p.id === id);
  if (!pad) throw new RangeError(`No pad ${id}`);
  return pad;
}

export function socketOf(doc: WorldDoc, ref: SocketRef): Socket {
  const socket = worldSockets("Street", padPose(padOf(doc, ref.pad)))[ref.socket];
  if (!socket) throw new RangeError(`Pad ${ref.pad} has no socket ${ref.socket}`);
  return socket;
}

/** Socket center in meters, on the pad's edge. */
export function socketPoint(doc: WorldDoc, ref: SocketRef): [number, number, number] {
  return c12ToMeters(socketOf(doc, ref).mid);
}

/** Pad outline in XZ from its own four edge spans, pulled in by `inset` meters. */
export function padPolygon(pose: PiecePose, inset = 0): XZ[] {
  const corners = worldSockets("Street", pose).map(s => edgeSpan(s)[0]);
  const cx = corners.reduce((t, c) => t + c[0], 0) / 4, cz = corners.reduce((t, c) => t + c[2], 0) / 4;
  const k = 1 - (2 * inset) / SIDE_METERS; // moves every edge in by `inset`
  return corners.map(c => [cx + (c[0] - cx) * k, cz + (c[2] - cz) * k] as const);
}

export const usedSockets = (doc: WorldDoc): SocketRef[] => doc.roads.flatMap(r => [r.from, r.to]);
const socketKey = (ref: SocketRef) => `${ref.pad}:${ref.socket}`;
/** Keys of every socket that already has a road, built once per query. */
const usedKeys = (doc: WorldDoc) => new Set(usedSockets(doc).map(socketKey));

/** The free socket closest to (x, z) within `reach` meters. */
export function nearestFreeSocket(doc: WorldDoc, x: number, z: number, reach = 2): SocketRef | null {
  const used = usedKeys(doc);
  let best: SocketRef | null = null, bestD = reach;
  for (const pad of doc.pads) {
    worldSockets("Street", padPose(pad)).forEach((world, socket) => {
      const ref = { pad: pad.id, socket };
      if (used.has(socketKey(ref))) return;
      const [sx, , sz] = c12ToMeters(world.mid);
      const d = Math.hypot(sx - x, sz - z);
      if (d < bestD) { best = ref; bestD = d; }
    });
  }
  return best;
}

/** Pad hit test in XZ. */
export function padAt(doc: WorldDoc, x: number, z: number): string | null {
  for (const pad of doc.pads) if (insidePolygon(padPolygon(padPose(pad)), x, z)) return pad.id;
  return null;
}

/**
 * The socket a planted pad joins its road through: local yaw 3 (+X), one end of the Street roadway.
 * Kolmo's Street geometry runs the roadway along local X with curbs on local ±Z, so socket 3 is the other end.
 */
export const ROADWAY_SOCKET = 1;
const ROADWAY_YAW = 3;

const moduleCell = (v: number) => Math.round(v / SIDE_METERS);
/** Snap a ground coordinate in meters to the module grid, as groundPose does. */
export const snapToModule = (v: number) => moduleCell(v) * SIDE_METERS;

/** Snap open ground to the module grid, with the pad's roadway socket turned toward `facing` in 30° steps. */
export function groundPose(x: number, z: number, facing?: XZ): PiecePose {
  let yaw = 0;
  if (facing) {
    // Yaw 0 faces +Z and yaw 3 faces +X; the roadway socket already sits 3 steps round from the pad's yaw.
    const facingYaw = Math.round(Math.atan2(facing[0] - snapToModule(x), facing[1] - snapToModule(z)) / TURN);
    yaw = facingYaw - ROADWAY_YAW;
  }
  return latticePose(moduleCell(x) * MODULE_STEPS, moduleCell(z) * MODULE_STEPS, ((yaw % YAW_STEPS) + YAW_STEPS) % YAW_STEPS);
}

// Routed roads depend only on their two immutable pads, so they are cached per road record.
const routeCache = new WeakMap<WorldRoad, RoutedRoad>();

/** Route a spline from one socket out into another, as c12's README joins two Street pads. */
export function routeBetween(doc: WorldDoc, from: SocketRef, to: SocketRef): RoutedRoad {
  return connectRoad(edgeSpan(socketOf(doc, from)), edgeSpan(socketOf(doc, to), true));
}

export function roadOf(doc: WorldDoc, road: WorldRoad): RoutedRoad {
  let routed = routeCache.get(road);
  if (!routed) { routed = routeBetween(doc, road.from, road.to); routeCache.set(road, routed); }
  return routed;
}

type RoadNetwork = ReturnType<typeof buildRoadNetwork>;
// Road records are immutable, so a roads array always merges into the same network.
const networkCache = new WeakMap<readonly WorldRoad[], RoadNetwork>();

export function worldNetwork(doc: WorldDoc): RoadNetwork {
  let network = networkCache.get(doc.roads);
  if (!network) { network = buildRoadNetwork(doc.roads.map(r => roadOf(doc, r))); networkCache.set(doc.roads, network); }
  return network;
}

/** Pavement outline between stations `a` and `b`, for overlap checks against other roads. */
function roadPolygon(road: RoutedRoad, a: number, b: number): XZ[] {
  const inner = road.samples.filter(s => s.s > a && s.s < b);
  const sections = [road.at(a), ...inner, road.at(b)];
  const right = sections.map(s => [s.edges[0][0], s.edges[0][2]] as const);
  const left = sections.map(s => [s.edges[1][0], s.edges[1][2]] as const).reverse();
  return [...right, ...left];
}

/** Whether a new road's pavement runs into any existing road. */
function crossesRoads(doc: WorldDoc, road: RoutedRoad, from: SocketRef, to: SocketRef): boolean {
  if (!doc.roads.length) return false;
  // Skip the ends, where the road legitimately meets roads on its own pads.
  if (road.length > 2 * END_TRIM) return worldNetwork(doc).intersects(roadPolygon(road, END_TRIM, road.length - END_TRIM));
  // Too short to trim: check the whole outline, but only against roads on other pads.
  const outline = roadPolygon(road, 0, road.length), own = new Set([from.pad, to.pad]);
  return doc.roads.some(r => !own.has(r.from.pad) && !own.has(r.to.pad) && roadOf(doc, r).intersects(outline));
}

/** A plain reason for a route that @khr3/roads could not build. */
function routeFailure(error: unknown): string {
  if (error instanceof RangeError && error.message.startsWith("Coincident span centers")) return "the ends are too close";
  if ((error instanceof RangeError && error.message.startsWith("No viable route")) || error instanceof ConstraintError)
    return "the turn is too tight, move the end further away";
  return "the road can't be routed between those ends";
}

// Placement indexes are queried, never mutated, so one per pads array serves every preview.
const placementCache = new WeakMap<readonly WorldPad[], PlacementIndex>();
function placementIndex(doc: WorldDoc): PlacementIndex {
  let index = placementCache.get(doc.pads);
  if (!index) {
    index = createPlacementIndex(doc.pads.map(pad => ({ id: pad.id, kind: "Street", pose: padPose(pad) })));
    placementCache.set(doc.pads, index);
  }
  return index;
}

function plantPad(doc: WorldDoc, pose: PiecePose): Edit & { id?: string } {
  const id = `pad${doc.next}`;
  const placed = canPlaceWithIndex(placementIndex(doc), "Street", pose);
  if (!placed.ok) return { ok: false, reason: placed.reason };
  if (doc.roads.length && worldNetwork(doc).intersects(padPolygon(pose, PAD_INSET)))
    return { ok: false, reason: "a road already runs there" };
  return { ok: true, id, doc: { ...doc, pads: [...doc.pads, { id, pose: poseToJSON(pose) }], next: doc.next + 1 } };
}

export function addPad(doc: WorldDoc, pose: PiecePose): Edit {
  const planted = plantPad(doc, pose);
  return planted.ok ? { ok: true, doc: planted.doc } : planted;
}

export function addRoad(doc: WorldDoc, from: SocketRef, to: SocketRef): Edit {
  if (sameSocket(from, to)) return { ok: false, reason: "pick a different socket to end the road" };
  const used = usedKeys(doc);
  if (used.has(socketKey(from)) || used.has(socketKey(to))) return { ok: false, reason: "that socket already has a road" };
  let road: RoutedRoad;
  try { road = routeBetween(doc, from, to); }
  catch (error) { return { ok: false, reason: routeFailure(error) }; }
  if (crossesRoads(doc, road, from, to)) return { ok: false, reason: "it crosses another road" };
  const own = buildRoadNetwork([road]);
  for (const pad of doc.pads)
    if (pad.id !== from.pad && pad.id !== to.pad && own.intersects(padPolygon(padPose(pad), PAD_INSET)))
      return { ok: false, reason: "it runs over a Street pad" };
  const record: WorldRoad = { id: `road${doc.next}`, from, to };
  routeCache.set(record, road);
  return { ok: true, doc: { ...doc, roads: [...doc.roads, record], next: doc.next + 1 } };
}

function endPoint(doc: WorldDoc, end: RoadEnd): XZ {
  if ("socket" in end) { const [x, , z] = socketPoint(doc, end.socket); return [x, z]; }
  return end.ground;
}

/**
 * Draw a road SimCity-style: each end either snaps to a free socket or plants a new Street pad on open ground,
 * turned so its roadway socket faces the other end. Nothing changes unless the whole road fits.
 */
export function drawRoad(doc: WorldDoc, start: RoadEnd, end: RoadEnd): Edit {
  let next = doc;
  const resolve = (here: RoadEnd, there: RoadEnd): SocketRef | string => {
    if ("socket" in here) return here.socket;
    const planted = plantPad(next, groundPose(here.ground[0], here.ground[1], endPoint(next, there)));
    if (!planted.ok) return planted.reason;
    next = planted.doc;
    return { pad: planted.id!, socket: ROADWAY_SOCKET };
  };
  const from = resolve(start, end);
  if (typeof from === "string") return { ok: false, reason: from };
  const to = resolve(end, { socket: from });
  if (typeof to === "string") return { ok: false, reason: to };
  return addRoad(next, from, to);
}

/** Bulldoze a road, or a pad together with every road that ends on it. */
/** Place a vault GLB at (x, z). */
export function addProp(doc: WorldDoc, key: string, at: XZ, turn: number): WorldDoc {
  return { ...doc, props: [...doc.props, { id: `prop${doc.next}`, key, at, turn }], next: doc.next + 1 };
}

/** The placed prop nearest (x, z), within `reach` meters. */
export function propAt(doc: WorldDoc, x: number, z: number, reach = 1.5): string | null {
  let best: string | null = null, bestD = reach;
  for (const p of doc.props) {
    const d = Math.hypot(p.at[0] - x, p.at[1] - z);
    if (d <= bestD) { best = p.id; bestD = d; }
  }
  return best;
}

export function bulldoze(
  doc: WorldDoc, target: { readonly road: string } | { readonly pad: string } | { readonly prop: string },
): WorldDoc {
  if ("road" in target) return { ...doc, roads: doc.roads.filter(r => r.id !== target.road) };
  if ("prop" in target) return { ...doc, props: doc.props.filter(p => p.id !== target.prop) };
  return {
    ...doc,
    pads: doc.pads.filter(p => p.id !== target.pad),
    roads: doc.roads.filter(r => r.from.pad !== target.pad && r.to.pad !== target.pad),
  };
}

/** The road whose pavement covers (x, z). */
export function roadAt(doc: WorldDoc, x: number, z: number): string | null {
  return doc.roads.find(r => roadOf(doc, r).contains(x, z))?.id ?? null;
}

/**
 * Parse a saved world and check it in depth: unique ids, valid c12 poses, roads between existing pads on
 * distinct sockets 0–3 that still route, and a `next` counter past every numbered id. Throws TypeError otherwise.
 */
export function parseWorld(json: string): WorldDoc {
  let raw: unknown;
  try { raw = JSON.parse(json); } catch { bad("not JSON"); }
  if (typeof raw !== "object" || raw === null) bad("expected an object");
  const { pads, roads, props = [], next } = raw as Record<string, unknown>;
  if (!Array.isArray(pads) || !Array.isArray(roads) || !Array.isArray(props)) bad("expected pads, roads and props arrays");
  if (typeof next !== "number" || !Number.isSafeInteger(next)) bad("next must be a safe integer");
  let highest = 0;
  const numbered = (id: string) => { const n = /(\d+)$/.exec(id); if (n) highest = Math.max(highest, Number(n[1])); };
  const ids = new Set<string>();
  const uniqueId = (id: unknown, what: string): string => {
    if (typeof id !== "string" || !id) bad(`${what} needs a string id`);
    if (ids.has(id)) bad(`duplicate id ${id}`);
    ids.add(id); numbered(id);
    return id;
  };
  const doc: { pads: WorldPad[]; roads: WorldRoad[]; props: WorldProp[]; next: number } = { pads: [], roads: [], props: [], next };
  for (const pad of pads as unknown[]) {
    const id = uniqueId((pad as WorldPad | null)?.id, "a pad");
    let pose: PiecePose;
    try { pose = poseFromJSON((pad as WorldPad).pose); } catch { bad(`pad ${id} has an invalid pose`); }
    doc.pads.push({ id, pose: poseToJSON(pose) });
  }
  const padIds = new Set(doc.pads.map(p => p.id)), sockets = new Set<string>();
  const end = (ref: unknown, id: string): SocketRef => {
    const { pad, socket } = (ref ?? {}) as Partial<SocketRef>;
    if (typeof pad !== "string" || !padIds.has(pad)) bad(`road ${id} ends on a missing pad`);
    if (typeof socket !== "number" || !Number.isInteger(socket) || socket < 0 || socket > 3)
      bad(`road ${id} needs sockets 0 to 3`);
    const key = `${pad}:${socket}`;
    if (sockets.has(key)) bad(`socket ${key} has two roads`);
    sockets.add(key);
    return { pad, socket };
  };
  for (const road of roads as unknown[]) {
    const id = uniqueId((road as WorldRoad | null)?.id, "a road");
    const record: WorldRoad = { id, from: end((road as WorldRoad).from, id), to: end((road as WorldRoad).to, id) };
    try { routeCache.set(record, routeBetween(doc, record.from, record.to)); }
    catch { bad(`road ${id} can't be routed`); }
    doc.roads.push(record);
  }
  for (const prop of props as unknown[]) {
    const id = uniqueId((prop as WorldProp | null)?.id, "a prop");
    const { key, at, turn } = prop as Partial<WorldProp>;
    if (typeof key !== "string" || !key) bad(`prop ${id} needs a vault key`);
    if (!Array.isArray(at) || at.length !== 2 || !at.every(Number.isFinite)) bad(`prop ${id} needs a ground point`);
    if (typeof turn !== "number" || !Number.isInteger(turn)) bad(`prop ${id} needs a whole turn`);
    doc.props.push({ id, key, at: [at[0]!, at[1]!], turn });
  }
  if (next <= highest) bad(`next must be greater than ${highest}`);
  return doc;
}

export interface History { readonly past: readonly WorldDoc[]; readonly doc: WorldDoc; readonly future: readonly WorldDoc[] }
export const startHistory = (doc: WorldDoc = EMPTY_WORLD): History => ({ past: [], doc, future: [] });
export const commit = (h: History, doc: WorldDoc): History => ({ past: [...h.past, h.doc], doc, future: [] });
export const undo = (h: History): History =>
  h.past.length ? { past: h.past.slice(0, -1), doc: h.past[h.past.length - 1]!, future: [h.doc, ...h.future] } : h;
export const redo = (h: History): History =>
  h.future.length ? { past: [...h.past, h.doc], doc: h.future[0]!, future: h.future.slice(1) } : h;

function bad(why: string): never {
  throw new TypeError(`Not a Kolmo world document: ${why}`);
}

function insidePolygon(poly: readonly XZ[], x: number, z: number): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, zi] = poly[i]!, [xj, zj] = poly[j]!;
    if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) inside = !inside;
  }
  return inside;
}
