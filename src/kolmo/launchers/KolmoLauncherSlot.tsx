import React, { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { useFrame } from "@react-three/fiber";
import { buildArmoryWeaponRig, type BuiltStandaloneArmoryRig } from "./three";
import { DEFAULT_LOADOUT, DEFAULT_TUNING } from "./armory/engine/weaponSpecs";
import {
  advanceFixedSimulation,
  createEmptySimEvents,
  createInitialSimState,
  triggerSimFire,
  triggerSimRack,
  triggerSimReload,
  type FixedArmorySimState,
  type ShotSpawnOrigin,
  type SimStepEvents,
} from "./armory/engine/simSolver";
import { audioSynth } from "./armory/engine/audioSynth";
import type { ModularLoadout, WeaponArchetypeId } from "./armory/types/physicsSchema";

export interface KolmoLauncherSlotProps {
  readonly archetypeId: WeaponArchetypeId;
  readonly loadout?: Partial<ModularLoadout>;
  /** Local attachment position relative to the player controller root (SI metres, right-hand slot). */
  readonly position?: readonly [number, number, number];
}

const DEFAULT_SLOT_POSITION: readonly [number, number, number] = [0.27, 0.22, 0.36];

/**
 * Mounts a procedural `khr3-launchers` rig directly into `<KolmoPlayer>`'s right-hand tool slot
 * (`+Z` muzzle forward, SI `[1, 1, 1]` scale) and steps its fixed 240 Hz mechanism solver inside `useFrame`.
 *
 * Controls (on foot):
 * - `F` — fire (single / full-auto while held for SMG)
 * - `Q` — reload
 * - `T` — manual pump / bolt rack
 */
export function KolmoLauncherSlot({
  archetypeId,
  loadout: loadoutOverride,
  position = DEFAULT_SLOT_POSITION,
}: KolmoLauncherSlotProps): React.JSX.Element {
  const holderRef = useRef<THREE.Group | null>(null);
  const flashMeshRef = useRef<THREE.Mesh | null>(null);

  const mergedLoadout = useMemo<ModularLoadout>(
    () => ({ ...DEFAULT_LOADOUT, ...loadoutOverride }),
    [loadoutOverride],
  );

  const built = useMemo<BuiltStandaloneArmoryRig>(
    () => buildArmoryWeaponRig(archetypeId, { loadout: mergedLoadout }),
    [archetypeId, mergedLoadout],
  );

  // StrictMode-safe disposal of replaced launcher rigs
  const builtRef = useRef<BuiltStandaloneArmoryRig | null>(null);
  useEffect(() => {
    builtRef.current = built;
    built.root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.castShadow = true;
        obj.receiveShadow = true;
      }
    });
    return () => {
      if (builtRef.current === built) builtRef.current = null;
      queueMicrotask(() => {
        if (builtRef.current !== built) {
          built.dispose();
        }
      });
    };
  }, [built]);

  const simRef = useRef<FixedArmorySimState>(createInitialSimState(archetypeId, mergedLoadout));
  const eventsScratchRef = useRef<SimStepEvents>(createEmptySimEvents());
  const recoilRef = useRef({ pitch: 0, kickZ: 0 });
  const shotOriginRef = useRef<ShotSpawnOrigin>({
    muzzlePos: [...built.archetype.muzzlePos],
    muzzleDir: [0, 0, 1],
  });

  useEffect(() => {
    simRef.current = createInitialSimState(archetypeId, mergedLoadout);
    recoilRef.current.pitch = 0;
    recoilRef.current.kickZ = 0;
    shotOriginRef.current.muzzlePos = [...built.archetype.muzzlePos];
  }, [archetypeId, mergedLoadout, built.archetype.muzzlePos]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = document.activeElement?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      const sim = simRef.current;

      if (e.code === "KeyF") {
        if (archetypeId === "smg") {
          sim.fullAutoHeld = true;
        }
        if (!e.repeat) {
          const ev = eventsScratchRef.current;
          const fired = triggerSimFire(sim, DEFAULT_TUNING, shotOriginRef.current, ev, mergedLoadout);
          if (fired) {
            audioSynth.playFire(archetypeId, DEFAULT_TUNING.timeScale);
            recoilRef.current.pitch = Math.min(0.24, recoilRef.current.pitch + 0.085);
            recoilRef.current.kickZ = Math.min(0.06, recoilRef.current.kickZ + 0.025);
          } else {
            audioSynth.playDryClick();
          }
        }
      } else if (e.code === "KeyQ" && !e.repeat) {
        if (triggerSimReload(sim)) {
          audioSynth.playMagAction(false);
        }
      } else if (e.code === "KeyT" && !e.repeat) {
        triggerSimRack(sim, eventsScratchRef.current);
        audioSynth.playMechanicalRack(archetypeId === "shotgun");
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "KeyF") {
        simRef.current.fullAutoHeld = false;
      }
    };

    const onBlur = () => {
      simRef.current.fullAutoHeld = false;
    };

    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [archetypeId, mergedLoadout]);

  useFrame((_, rawDelta) => {
    const dt = Math.min(Math.max(rawDelta, 1 / 240), 0.05);
    const sim = simRef.current;
    const events = advanceFixedSimulation(
      sim,
      dt,
      DEFAULT_TUNING,
      mergedLoadout,
      shotOriginRef.current,
      eventsScratchRef.current,
    );

    if (events.shotsFired > 0) {
      audioSynth.playFire(archetypeId, DEFAULT_TUNING.timeScale);
      recoilRef.current.pitch = Math.min(0.24, recoilRef.current.pitch + 0.07);
      recoilRef.current.kickZ = Math.min(0.06, recoilRef.current.kickZ + 0.022);
    }

    // Drive articulated CAD sub-nodes from the fixed-step solver
    const rig = built.rig;
    const base = rig.basePositions;

    if (rig.slideNode) {
      if (sim.isRotary) {
        rig.slideNode.rotation.z = sim.cylinderAngle;
      } else if (base.slide) {
        rig.slideNode.position.set(base.slide.x, base.slide.y, base.slide.z + sim.joints.slide_blowback.pos);
      }
    }
    if (rig.pumpNode && base.pump) {
      rig.pumpNode.position.set(base.pump.x, base.pump.y, base.pump.z + sim.joints.pump_action.pos);
    }
    if (rig.hammerNode) {
      rig.hammerNode.rotation.x = -sim.joints.hammer.pos;
    }
    rig.triggerNode.rotation.x = sim.joints.trigger.pos;
    if (rig.magNode && base.mag) {
      rig.magNode.position.set(base.mag.x, base.mag.y + sim.joints.magazine_well.pos, base.mag.z);
    }
    if (rig.chamberNode) {
      rig.chamberNode.rotation.z = sim.joints.chamber_breech.pos;
    }

    // Damped recoil recovery on the held rig mount
    const decay = Math.exp(-16 * dt);
    recoilRef.current.pitch *= decay;
    recoilRef.current.kickZ *= decay;
    if (holderRef.current) {
      holderRef.current.position.set(
        position[0],
        position[1],
        position[2] - recoilRef.current.kickZ,
      );
      holderRef.current.rotation.set(-recoilRef.current.pitch, 0, 0);
    }

    if (flashMeshRef.current) {
      const active = sim.muzzleFlashTimer > 0;
      flashMeshRef.current.visible = active;
      if (active) {
        const s = 0.75 + sim.muzzleFlashTimer * 18;
        flashMeshRef.current.scale.set(s, s, s * 1.6);
      }
    }
  });

  const muzzlePos = built.archetype.muzzlePos;

  return (
    <group ref={holderRef} name="kolmo_launcher_slot" position={[position[0], position[1], position[2]]}>
      <primitive object={built.root} dispose={null} />
      <mesh
        ref={flashMeshRef}
        visible={false}
        position={[muzzlePos[0], muzzlePos[1], muzzlePos[2] + 0.04]}
      >
        <octahedronGeometry args={[0.045, 0]} />
        <meshBasicMaterial color="#fde047" transparent opacity={0.92} depthWrite={false} />
      </mesh>
    </group>
  );
}
