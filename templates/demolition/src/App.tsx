import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { useRapier } from "@react-three/rapier";
import {
  ACTOR_GROUND_CLEARANCE,
  Actor,
  ActorTrait,
  Game,
  Hud,
  PilotLink,
  Radar,
  Terrain,
  Firearm,
  Toolgun,
  Vehicle,
  VehicleTrait,
  computeBundleLowestTireY,
  computeSurfaceSpawnPose,
  kolmoActions,
  sampleRapierHeightfieldFromFn,
  useStrictModeDispose,
  useWorld,
  type EcctrlHandle,
  type SurfaceSpawnPose,
} from "@pinkaphant/kolmo";
import {
  DERBY_PANEL_ROLES,
  compileKolmogorovCarBundle,
  formatKolmogorovGene,
} from "@pinkaphant/kolmo/cars";
import { disposeKhrBundle, isLiveRapierBody, type KhrAssetBundle } from "@khr3/core";

import type { KhrVehicleJointsHandle } from "@khr3/core/ecctrl";
import type { EcctrlVehicleHandle, VehicleInput } from "@pinkaphant/ecctrl/vehicle";

interface AutopilotDriveCmd {
  forward: boolean;
  backward: boolean;
  steerLeft: boolean;
  steerRight: boolean;
  brake: boolean;
  boost: boolean;
}

interface DerbyAutopilotMemory {
  stuckTimer: number;
  reverseTimer: number;
  targetSlot: number;
}

interface DerbyCarKinematics {
  slot: number;
  alive: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vz: number;
  fwdX: number;
  fwdZ: number;
  upY: number;
  hasBoosters: boolean;
}

function nextDerbyRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function createDerbyAutopilotMemory(): DerbyAutopilotMemory {
  return { stuckTimer: 0, reverseTimer: 0, targetSlot: -1 };
}

function stepDerbyAutopilot(
  self: DerbyCarKinematics,
  all: readonly DerbyCarKinematics[],
  ringRadius: number,
  dt: number,
  mem: DerbyAutopilotMemory,
  out: AutopilotDriveCmd,
): AutopilotDriveCmd {
  const speed = Math.hypot(self.vx, self.vz);
  if (mem.reverseTimer > 0) {
    mem.reverseTimer = Math.max(0, mem.reverseTimer - dt);
    out.forward = false;
    out.backward = true;
    out.steerLeft = (self.slot & 1) === 0;
    out.steerRight = !out.steerLeft;
    out.brake = false;
    out.boost = false;
    return out;
  }
  if (speed < 1.1) {
    mem.stuckTimer += dt;
    if (mem.stuckTimer > 1.2) {
      mem.stuckTimer = 0;
      mem.reverseTimer = 0.75;
    }
  } else {
    mem.stuckTimer = Math.max(0, mem.stuckTimer - dt * 0.5);
  }

  const distFromCenter = Math.hypot(self.x, self.z);
  let targetX = 0;
  let targetZ = 0;
  let bestDist = Infinity;
  if (distFromCenter < ringRadius * 0.78) {
    for (let i = 0; i < all.length; i++) {
      const cand = all[i]!;
      if (cand.slot === self.slot || !cand.alive) continue;
      const d = Math.hypot(cand.x - self.x, cand.z - self.z);
      if (d < bestDist) {
        bestDist = d;
        targetX = cand.x + cand.vx * 0.25;
        targetZ = cand.z + cand.vz * 0.25;
      }
    }
  }

  const toX = targetX - self.x;
  const toZ = targetZ - self.z;
  const toLen = Math.hypot(toX, toZ) || 1;
  const dirX = toX / toLen;
  const dirZ = toZ / toLen;
  const cross = self.fwdX * dirZ - self.fwdZ * dirX;
  const dot = self.fwdX * dirX + self.fwdZ * dirZ;

  out.forward = true;
  out.backward = false;
  out.steerLeft = cross < -0.08;
  out.steerRight = cross > 0.08;
  out.brake = distFromCenter > ringRadius * 0.86 && dot < 0;
  out.boost = self.hasBoosters && dot > 0.82 && bestDist < 18 && distFromCenter < ringRadius * 0.72;
  return out;
}

const ARENA_SIZE = 128;
const ARENA_SEGMENTS = 128;
const RING_RADIUS = 46;
const PIT_DROP_Y = -2.2;
const RIVAL_COUNT = 5;
const TOTAL_CARS = 1 + RIVAL_COUNT;

/**
 * Sunken concave `128 m` demolition derby bowl:
 * - Central spine mound (`+1.65 m` ridge along X) for launches
 * - Concave combat dish rising cleanly to a `+3.2 m` rim lip at `r = 46 m`
 * - Steep outer ring-out trench (`-6.5 m`) beyond `r = 50 m`
 */
function derbyBowlHeight(x: number, z: number): number {
  const r = Math.hypot(x, z);
  const spine = 1.65 * Math.exp(-(z * z) / 56) * Math.exp(-(x * x) / 680);
  if (r <= RING_RADIUS) {
    const u = r / RING_RADIUS;
    const dish = -1.8 + 4.9 * Math.pow(u, 2.3);
    return dish + spine;
  }
  const over = Math.min(1, (r - RING_RADIUS) / 8.5);
  const smooth = over * over * (3 - 2 * over);
  const lipY = 3.1 + spine;
  return lipY * (1 - smooth) + -6.5 * smooth;
}

interface BoutSlotSpec {
  readonly slot: number;
  readonly id: string;
  readonly gene: number;
  readonly hex: string;
  readonly label: string;
  readonly bundle: KhrAssetBundle;
  readonly pose: SurfaceSpawnPose;
  readonly isPlayerStart: boolean;
}

function createBoutLineup(boutId: number): BoutSlotSpec[] {
  const rng = nextDerbyRng(0xde4b1000 ^ Math.imul(boutId + 1, 0x9e3779b9));
  const spawnRingR = 30;
  const slots: BoutSlotSpec[] = [];

  for (let i = 0; i < TOTAL_CARS; i++) {
    const hi = (Math.floor(rng() * 0x10000) & 0xffff) >>> 0;
    const lo = (Math.floor(rng() * 0x10000) & 0xffff) >>> 0;
    // Guarantee bit 31 (`6DOF` twin rocket boosters) on all derby brawlers
    const gene = (((hi << 16) | lo) | 0x80000000) >>> 0;
    const hex = formatKolmogorovGene(gene);
    const bundle = compileKolmogorovCarBundle(gene, { armorScale: 0.62 });

    const angle = (i / TOTAL_CARS) * Math.PI * 2;
    const sx = Math.sin(angle) * spawnRingR;
    const sz = Math.cos(angle) * spawnRingR;
    const inwardHeading = Math.atan2(-sx, -sz);
    const contactPlaneY = computeBundleLowestTireY(bundle);
    const pose = computeSurfaceSpawnPose(derbyBowlHeight, sx, sz, inwardHeading, contactPlaneY, 0.06);

    slots.push({
      slot: i,
      id: i === 0 ? "player_brawler" : `rival_${i}`,
      gene,
      hex,
      label: i === 0 ? `Brawler ${hex}` : `Rival ${i} (${hex})`,
      bundle,
      pose,
      isPlayerStart: i === 0,
    });
  }

  return slots;
}

interface SlotRuntimeStats {
  alive: boolean;
  flippedTimer: number;
  eliminationOrder: number;
  offensiveImpulseNs: number;
  knockouts: number;
  panelsSevered: number;
  lastAttackerSlot: number;
  passiveSpinRad: number;
  perimeterCampSeconds: number;
  prevVx: number;
  prevVy: number;
  prevVz: number;
  detachedMask: number;
}

function DerbyReferee({
  boutId,
  lineup,
  vehicleRefs,
  jointsRefs,
  telemetryRef,
  onNewBout,
}: {
  boutId: number;
  lineup: readonly BoutSlotSpec[];
  vehicleRefs: React.RefObject<Array<EcctrlVehicleHandle | null>>;
  jointsRefs: React.RefObject<Array<KhrVehicleJointsHandle | null>>;
  telemetryRef: React.RefObject<HTMLSpanElement | null>;
  onNewBout: () => void;
}) {
  const world = useWorld();
  const { world: rapierWorld } = useRapier();
  const autoBoardedBoutRef = useRef(-1);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (document.documentElement.dataset.kolmoMenuOpen === "true") return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const tag = document.activeElement?.tagName;
      if (tag === "INPUT" || tag === "BUTTON" || tag === "TEXTAREA" || tag === "SELECT") return;
      if ((e.code === "KeyB" || (e.code === "KeyR" && e.shiftKey)) && !e.repeat) {
        onNewBout();
        return;
      }
      if (e.code === "KeyR" && !e.repeat) {
        const actorEnt = world.queryFirst(ActorTrait);
        const piloted = actorEnt && world.has(actorEnt) ? actorEnt.targetFor(PilotLink) : undefined;
        if (!piloted) {
          onNewBout();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [world, onNewBout]);

  const simRef = useRef<{
    boutId: number;
    eliminations: number;
    memories: DerbyAutopilotMemory[];
    kinematics: DerbyCarKinematics[];
    stats: SlotRuntimeStats[];
    aiCmd: AutopilotDriveCmd;
    vehCmd: VehicleInput;
    quat: THREE.Quaternion;
    fwd: THREE.Vector3;
    up: THREE.Vector3;
    lastHudText: string;
  } | null>(null);

  if (simRef.current === null || simRef.current.boutId !== boutId) {
    simRef.current = {
      boutId,
      eliminations: 0,
      memories: Array.from({ length: TOTAL_CARS }, () => createDerbyAutopilotMemory()),
      kinematics: Array.from({ length: TOTAL_CARS }, (_, slot) => ({
        slot,
        alive: true,
        x: lineup[slot]?.pose.position[0] ?? 0,
        y: lineup[slot]?.pose.position[1] ?? 0,
        z: lineup[slot]?.pose.position[2] ?? 0,
        vx: 0,
        vz: 0,
        fwdX: 0,
        fwdZ: 1,
        upY: 1,
        hasBoosters: true,
      })),
      stats: Array.from({ length: TOTAL_CARS }, () => ({
        alive: true,
        flippedTimer: 0,
        eliminationOrder: TOTAL_CARS - 1,
        offensiveImpulseNs: 0,
        knockouts: 0,
        panelsSevered: 0,
        lastAttackerSlot: -1,
        passiveSpinRad: 0,
        perimeterCampSeconds: 0,
        prevVx: 0,
        prevVy: 0,
        prevVz: 0,
        detachedMask: 0,
      })),
      aiCmd: {
        forward: false,
        backward: false,
        steerLeft: false,
        steerRight: false,
        brake: false,
        boost: false,
      },
      vehCmd: {} as Parameters<import("@pinkaphant/ecctrl/vehicle").EcctrlVehicleHandle["setMovement"]>[0],
      quat: new THREE.Quaternion(),
      fwd: new THREE.Vector3(),
      up: new THREE.Vector3(),
      lastHudText: "",
    };
  }

  useFrame(() => {
    const steppingWorld = rapierWorld;
    const sim = simRef.current;
    if (!sim) return;
    const dt = steppingWorld.timestep > 0 ? steppingWorld.timestep : 0.016;

    // Auto-board the player into slot 0 once mounted at the start of each bout
    const actorEnt = world.queryFirst(ActorTrait);
    const pilotedEnt = actorEnt && world.has(actorEnt) ? actorEnt.targetFor(PilotLink) : undefined;
    const pilotedId = pilotedEnt && world.has(pilotedEnt) ? (pilotedEnt.get(VehicleTrait)?.id ?? "") : "";

    if (autoBoardedBoutRef.current !== boutId && actorEnt && world.has(actorEnt)) {
      const playerHandle = vehicleRefs.current[0];
      if (playerHandle?.body && isLiveRapierBody(rapierWorld, playerHandle.body)) {
        for (const vEnt of world.query(VehicleTrait)) {
          if (vEnt.get(VehicleTrait)?.id === lineup[0]?.id) {
            if (kolmoActions(world).boardVehicle(rapierWorld, actorEnt, vEnt)) {
              autoBoardedBoutRef.current = boutId;
            }
            break;
          }
        }
      }
    }

    // 1. Sample live Rapier kinematics and detect chassis collision impulses -> breakaway panels
    for (let i = 0; i < TOTAL_CARS; i++) {
      const vh = vehicleRefs.current[i];
      const jh = jointsRefs.current[i];
      const st = sim.stats[i]!;
      const body = vh?.body;
      if (!vh || !body || !isLiveRapierBody(steppingWorld, body)) continue;

      const hasCurrPose =
        vh.currQuat.lengthSq() > 0.5 && (vh.currPos.x !== 0 || vh.currPos.y !== 0 || vh.currPos.z !== 0);
      const pos = hasCurrPose ? vh.currPos : body.translation();
      const rot = hasCurrPose ? vh.currQuat : body.rotation();
      const lv = body.linvel();
      const av = body.angvel();

      sim.quat.set(rot.x, rot.y, rot.z, rot.w);
      sim.fwd.set(0, 0, 1).applyQuaternion(sim.quat);
      sim.up.set(0, 1, 0).applyQuaternion(sim.quat);
      const fLen = Math.hypot(sim.fwd.x, sim.fwd.z) || 1;
      const fwdX = sim.fwd.x / fLen;
      const fwdZ = sim.fwd.z / fLen;

      // Delta-V impulse detection on chassis collisions
      const dvx = lv.x - st.prevVx;
      const dvy = lv.y - st.prevVy;
      const dvz = lv.z - st.prevVz;
      st.prevVx = lv.x;
      st.prevVy = lv.y;
      st.prevVz = lv.z;

      const dvHoriz = Math.hypot(dvx, dvz);
      const dvTotal = Math.hypot(dvHoriz, Math.max(0, Math.abs(dvy) - 9.81 * dt * 2));
      const mass = Math.max(600, body.mass());
      const chassisImpulseNs = dvTotal * mass;

      // Check nearby opponent within 5.6 m for collision attribution & directional panel shearing
      if (chassisImpulseNs > 210 && jh) {
        let nearestOpp = -1;
        let nearestDist = 5.6;
        let oppDx = 0;
        let oppDz = 0;
        for (let j = 0; j < TOTAL_CARS; j++) {
          if (j === i) continue;
          const ob = vehicleRefs.current[j]?.body;
          if (!ob || !isLiveRapierBody(steppingWorld, ob)) continue;
          const op = ob.translation();
          const dx = op.x - pos.x;
          const dz = op.z - pos.z;
          const d = Math.hypot(dx, dz);
          if (d < nearestDist) {
            nearestDist = d;
            nearestOpp = j;
            oppDx = dx;
            oppDz = dz;
          }
        }

        if (nearestOpp >= 0) {
          st.lastAttackerSlot = nearestOpp;
          const attackerStats = sim.stats[nearestOpp]!;
          attackerStats.offensiveImpulseNs += chassisImpulseNs;

          const invD = 1 / Math.max(0.05, nearestDist);
          const nx = oppDx * invD;
          const nz = oppDz * invD;
          const longDot = fwdX * nx + fwdZ * nz;
          const leftDot = sim.fwd.z * nx - sim.fwd.x * nz;

          for (let rIdx = 0; rIdx < DERBY_PANEL_ROLES.length; rIdx++) {
            const role = DERBY_PANEL_ROLES[rIdx]!;
            let directionalWeight = 0.28;
            if ((role === "hood" || role === "bumper_front") && longDot > 0.35) directionalWeight = 0.95;
            else if ((role === "rear_gate" || role === "bumper_rear") && longDot < -0.35) directionalWeight = 0.95;
            else if (role === "door_fl" && leftDot > 0.3) directionalWeight = 1.05;
            else if (role === "door_fr" && leftDot < -0.3) directionalWeight = 1.05;

            const rt = jh.getJointRuntime(role);
            if (rt && !rt.detached) {
              const outcome = rt.applyImpactImpulse(chassisImpulseNs * directionalWeight);
              if (outcome === "detached") {
                const bit = 1 << rIdx;
                if ((st.detachedMask & bit) === 0) {
                  st.detachedMask |= bit;
                  attackerStats.panelsSevered += 1;
                }
              }
            }
          }
        } else if (chassisImpulseNs > 520) {
          // Hard ground/wall slam
          for (let rIdx = 0; rIdx < DERBY_PANEL_ROLES.length; rIdx++) {
            const role = DERBY_PANEL_ROLES[rIdx]!;
            const rt = jh.getJointRuntime(role);
            if (rt && !rt.detached) {
              const outcome = rt.applyImpactImpulse(chassisImpulseNs * 0.42);
              if (outcome === "detached") st.detachedMask |= 1 << rIdx;
            }
          }
        }
      }

      // Sync any panels detached directly via Rapier contact force callbacks
      if (jh) {
        for (let rIdx = 0; rIdx < DERBY_PANEL_ROLES.length; rIdx++) {
          const role = DERBY_PANEL_ROLES[rIdx]!;
          if (jh.getJointRuntime(role)?.detached) {
            st.detachedMask |= 1 << rIdx;
          }
        }
      }

      // Track ring-out or sustained turtle KO for AI cars (and track player ring-out)
      const radialDist = Math.hypot(pos.x, pos.z);
      const speedXZ = Math.hypot(lv.x, lv.z);
      if (speedXZ < 1.2) st.passiveSpinRad += Math.abs(av.y) * dt;
      if (radialDist > RING_RADIUS * 0.84) st.perimeterCampSeconds += dt;

      if (st.alive) {
        if (sim.up.y < 0.15 && speedXZ < 1.5) st.flippedTimer += dt;
        else st.flippedTimer = Math.max(0, st.flippedTimer - dt * 2);

        const isRingOut = pos.y < PIT_DROP_Y || radialDist > RING_RADIUS + 4.5;
        const isTurtledOut = lineup[i]?.id !== pilotedId && st.flippedTimer > 4.0;
        if (isRingOut || isTurtledOut) {
          st.alive = false;
          st.eliminationOrder = sim.eliminations++;
          if (st.lastAttackerSlot >= 0 && st.lastAttackerSlot !== i) {
            sim.stats[st.lastAttackerSlot]!.knockouts += 1;
          }
        }
      }

      const kin = sim.kinematics[i]!;
      kin.slot = i;
      kin.alive = st.alive;
      kin.x = pos.x;
      kin.y = pos.y;
      kin.z = pos.z;
      kin.vx = lv.x;
      kin.vz = lv.z;
      kin.fwdX = fwdX;
      kin.fwdZ = fwdZ;
      kin.upY = sim.up.y;
      kin.hasBoosters = true;
    }

    // 2. Step deterministic AI autopilot for every non-piloted vehicle
    for (let i = 0; i < TOTAL_CARS; i++) {
      const spec = lineup[i]!;
      if (spec.id === pilotedId) continue;
      const vh = vehicleRefs.current[i];
      if (!vh) continue;
      const selfKin = sim.kinematics[i]!;
      const cmd = sim.vehCmd;

      if (!selfKin.alive) {
        cmd.forward = false;
        cmd.backward = false;
        cmd.steerLeft = false;
        cmd.steerRight = false;
        cmd.brake = true;
        cmd.throttle = 0;
        cmd.throttleUp = false;
        cmd.boost = false;
        if (cmd.joystickL) {
          cmd.joystickL.x = 0;
          cmd.joystickL.y = 0;
        }
        if (cmd.joystickR) {
          cmd.joystickR.x = 0;
          cmd.joystickR.y = 0;
        }
        vh.setMovement(cmd);
        continue;
      }

      const ai = stepDerbyAutopilot(selfKin, sim.kinematics, RING_RADIUS, dt, sim.memories[i]!, sim.aiCmd);
      cmd.forward = ai.forward;
      cmd.backward = ai.backward;
      cmd.steerLeft = ai.steerLeft;
      cmd.steerRight = ai.steerRight;
      cmd.brake = ai.brake;
      cmd.throttle = ai.boost ? 1 : 0;
      cmd.throttleUp = ai.boost;
      cmd.boost = ai.boost;
      if (cmd.joystickL) {
        cmd.joystickL.x = 0;
        cmd.joystickL.y = 0;
      }
      if (cmd.joystickR) {
        cmd.joystickR.x = 0;
        cmd.joystickR.y = 0;
      }
      vh.setMovement(cmd);
    }

    // 3. Update top DOM telemetry readout directly (zero React state!)
    const hudNode = telemetryRef.current;
    if (hudNode !== null) {
      let focusSlot = 0;
      for (let i = 0; i < TOTAL_CARS; i++) {
        if (lineup[i]?.id === pilotedId) {
          focusSlot = i;
          break;
        }
      }
      const focusJoints = jointsRefs.current[focusSlot];
      let intactPanels: number = DERBY_PANEL_ROLES.length;
      if (focusJoints) {
        intactPanels = 0;
        for (let r = 0; r < DERBY_PANEL_ROLES.length; r++) {
          if (!focusJoints.getJointRuntime(DERBY_PANEL_ROLES[r]!)?.detached) {
            intactPanels += 1;
          }
        }
      }
      let rivalKos = 0;
      for (let i = 1; i < TOTAL_CARS; i++) {
        if (!sim.stats[i]!.alive) rivalKos += 1;
      }
      const focusStats = sim.stats[focusSlot]!;
      const score = Math.round(focusStats.knockouts * 100 + focusStats.panelsSevered * 25 + focusStats.offensiveImpulseNs * 0.01);

      const statusTag = rivalKos === RIVAL_COUNT ? " · Champion" : !sim.stats[0]!.alive ? " · Ringed out" : "";
      const nextText = `Panels ${intactPanels}/${DERBY_PANEL_ROLES.length} · KOs ${rivalKos}/${RIVAL_COUNT} · Pts ${score}${statusTag}`;
      if (nextText !== sim.lastHudText) {
        sim.lastHudText = nextText;
        hudNode.textContent = nextText;
      }
    }
  });

  return null;
}

export default function App() {
  const actorRef = useRef<EcctrlHandle>(null);
  const telemetryRef = useRef<HTMLSpanElement>(null);
  const [boutId, setBoutId] = useState(0);
  const [stripHidden, setStripHidden] = useState(false);

  const vehicleRefs = useRef<Array<EcctrlVehicleHandle | null>>(Array.from({ length: TOTAL_CARS }, () => null));
  const jointsRefs = useRef<Array<KhrVehicleJointsHandle | null>>(Array.from({ length: TOTAL_CARS }, () => null));

  const arena = useMemo(() => {
    const heights = sampleRapierHeightfieldFromFn(
      derbyBowlHeight,
      -ARENA_SIZE * 0.5,
      -ARENA_SIZE * 0.5,
      ARENA_SIZE,
      ARENA_SIZE,
      ARENA_SEGMENTS,
    );
    const rimPoints: number[] = [];
    const segs = 48;
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2;
      rimPoints.push(Math.cos(a) * RING_RADIUS, Math.sin(a) * RING_RADIUS);
    }
    const radarSpec = {
      range: 64,
      headingUp: true,
      roads: [{ id: "derby-rim", halfWidth: 1.2, points: rimPoints, closed: true }],
    };
    return { heights, radarSpec };
  }, []);

  const lineup = useMemo(() => createBoutLineup(boutId), [boutId]);
  useStrictModeDispose(lineup, (staleLineup) => {
    for (const slot of staleLineup) {
      disposeKhrBundle(slot.bundle, { disposeTemplate: true });
    }
  });

  const startNewBout = useCallback(() => {
    setBoutId((b) => b + 1);
  }, []);

  const actorStart = useMemo<[number, number, number]>(() => {
    const playerSpawn = lineup[0]!.pose.position;
    return [
      playerSpawn[0] - 2.6,
      derbyBowlHeight(playerSpawn[0] - 2.6, playerSpawn[2]) + ACTOR_GROUND_CLEARANCE,
      playerSpawn[2],
    ];
  }, [lineup]);

  return (
    <>
      <Game skybox="dusk" dropSpawn>
        <Terrain heights={arena.heights} segments={ARENA_SEGMENTS} size={[ARENA_SIZE, ARENA_SIZE]} color="#54473b" />
        <DerbyReferee
          key={`referee-${boutId}`}
          boutId={boutId}
          lineup={lineup}
          vehicleRefs={vehicleRefs}
          jointsRefs={jointsRefs}
          telemetryRef={telemetryRef}
          onNewBout={startNewBout}
        />
        {lineup.map((car, idx) => (
          <Vehicle
            key={`${boutId}-${car.id}`}
            id={car.id}
            label={car.label}
            bundle={car.bundle}
            position={car.pose.position}
            quaternion={car.pose.quaternion}
            damageGraceS={0}
            vehicleRef={(h) => {
              vehicleRefs.current[idx] = h;
            }}
            jointsRef={(jh) => {
              jointsRefs.current[idx] = jh;
            }}
          />
        ))}
        <Actor key={`actor-${boutId}`} ref={actorRef} view="tps" position={actorStart} />
        <Firearm />
        <Toolgun actorRef={actorRef} />
        <Hud />
      </Game>

      <div
        data-kolmo-hud="true"
        style={{
          position: "fixed",
          top: "calc(max(10px, env(safe-area-inset-top)) + 48px)",
          right: "max(10px, env(safe-area-inset-right))",
          maxWidth: "calc(100vw - 124px)",
          zIndex: 110,
          display: "flex",
          alignItems: "center",
          gap: 6,
          padding: "4px 8px",
          borderRadius: 6,
          border: "1px solid oklch(27% 0.010 265)",
          background: "oklch(16.5% 0.008 265 / 0.9)",
          color: "oklch(94% 0.008 85)",
          font: "600 11px/1.3 ui-monospace, SFMono-Regular, Menlo, monospace",
          fontVariantNumeric: "tabular-nums",
          whiteSpace: "nowrap",
        }}
      >
        <span
          ref={telemetryRef}
          style={{
            display: stripHidden ? "none" : undefined,
            color: "oklch(80% 0.165 78)",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          {`Panels 6/6 · KOs 0/${RIVAL_COUNT}`}
        </span>
        <button
          type="button"
          onClick={(e) => {
            if (e.detail !== 0) e.currentTarget.blur();
            startNewBout();
          }}
          style={{
            display: stripHidden ? "none" : undefined,
            minHeight: 24,
            padding: "2px 8px",
            borderRadius: 4,
            border: "1px solid oklch(27% 0.010 265)",
            background: "oklch(21% 0.009 265)",
            color: "oklch(94% 0.008 85)",
            font: "600 10.5px/1.2 ui-monospace, monospace",
            fontVariantNumeric: "tabular-nums",
            cursor: "pointer",
          }}
        >
          New bout
        </button>
        <button
          type="button"
          onClick={(e) => {
            if (e.detail !== 0) e.currentTarget.blur();
            setStripHidden((h) => !h);
          }}
          style={{
            minHeight: 24,
            padding: "2px 6px",
            borderRadius: 4,
            border: "1px solid oklch(27% 0.010 265)",
            background: "transparent",
            color: "#94a3b8",
            font: "700 10.5px/1.2 ui-monospace, monospace",
            cursor: "pointer",
          }}
        >
          {stripHidden ? "Bout ▾" : "✕"}
        </button>
      </div>

      <Radar spec={arena.radarSpec} />
    </>
  );
}
