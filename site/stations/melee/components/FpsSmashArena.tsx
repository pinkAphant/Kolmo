import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { PointerLockControls, useGLTF } from '@react-three/drei';
import {
  CuboidCollider,
  Physics,
  RigidBody,
  type RapierRigidBody,
} from '@react-three/rapier';
import { Ecctrl, type EcctrlHandle } from '@pinkaphant/ecctrl';
import { easing } from 'maath';
import { Crosshair, RotateCcw, Swords } from 'lucide-react';
import { useMeleeStore } from '../store/useMeleeStore';
import { playBoomSfx, playHitSfx, playSwapSfx, playSwingSfx } from '../physics/smashAudio';

type WeaponStyle = 'crowbar' | 'saber' | 'knucks' | 'sword' | 'axe';

interface FpsWeaponDef {
  id: string;
  key: string;
  label: string;
  url: string;
  style: WeaponStyle;
  scale: number;
  rotOffset: [number, number, number];
  posOffset: [number, number, number];
  reachM: number;
  impulse: number;
  swingDuration: number;
  glowColor?: string;
}

export const FPS_WEAPONS: readonly FpsWeaponDef[] = [
  {
    id: 'crowbar',
    key: '1',
    label: 'Salvage Crowbar',
    url: '/models/KolmoCrowbar.glb',
    style: 'crowbar',
    scale: 0.42,
    rotOffset: [0.15, -0.35, 0.12],
    posOffset: [0.34, -0.34, -0.62],
    reachM: 2.7,
    impulse: 15,
    swingDuration: 0.24,
  },
  {
    id: 'saber',
    key: '2',
    label: 'Bright Saber',
    url: '/models/KolmoBrightSaber.glb',
    style: 'saber',
    scale: 0.48,
    rotOffset: [0.22, -0.25, 0.15],
    posOffset: [0.36, -0.38, -0.68],
    reachM: 3.1,
    impulse: 18,
    swingDuration: 0.22,
    glowColor: '#38e8ff',
  },
  {
    id: 'knucks',
    key: '3',
    label: 'Fight Knucks',
    url: '/models/KolmoFightKnucks.glb',
    style: 'knucks',
    scale: 0.11,
    rotOffset: [0.1, 1.35, 0.1],
    posOffset: [0.26, -0.22, -0.44],
    reachM: 2.15,
    impulse: 14,
    swingDuration: 0.16,
  },
  {
    id: 'scraprune',
    key: '4',
    label: 'Scraprune Sword',
    url: '/models/KolmoScrapruneSword.glb',
    style: 'sword',
    scale: 0.52,
    rotOffset: [0.18, -0.3, 0.12],
    posOffset: [0.38, -0.4, -0.7],
    reachM: 3.2,
    impulse: 21,
    swingDuration: 0.28,
  },
  {
    id: 'cleaver',
    key: '5',
    label: 'Wasteland Axe',
    url: '/models/KolmoWastelandCleaverAxe.glb',
    style: 'axe',
    scale: 0.48,
    rotOffset: [0.16, -0.4, 0.14],
    posOffset: [0.4, -0.38, -0.68],
    reachM: 3.0,
    impulse: 26,
    swingDuration: 0.34,
  },
  {
    id: 'gilded_black',
    key: '6',
    label: 'Gilded Blacksword',
    url: '/models/GildedBlacksword.glb',
    style: 'sword',
    scale: 0.92,
    rotOffset: [0.18, -0.3, Math.PI * 0.5 + 0.12],
    posOffset: [0.36, -0.34, -0.68],
    reachM: 3.1,
    impulse: 19,
    swingDuration: 0.26,
  },
  {
    id: 'gilded_swift',
    key: '7',
    label: 'Gilded Swiftsword',
    url: '/models/GildedSwiftsword.glb',
    style: 'sword',
    scale: 0.85,
    rotOffset: [0.18, -0.3, Math.PI * 0.5 + 0.12],
    posOffset: [0.36, -0.34, -0.68],
    reachM: 2.9,
    impulse: 16,
    swingDuration: 0.2,
  },
  {
    id: 'orthodox',
    key: '8',
    label: 'Orthodox Slayer',
    url: '/models/OrthodoxSlayerblade.glb',
    style: 'sword',
    scale: 0.95,
    rotOffset: [0.18, -0.3, Math.PI * 0.5 + 0.12],
    posOffset: [0.38, -0.36, -0.7],
    reachM: 3.2,
    impulse: 20,
    swingDuration: 0.27,
  },
  {
    id: 'stoned_great',
    key: '9',
    label: 'Stoned Greatsword',
    url: '/models/StonedGreatsword.glb',
    style: 'axe',
    scale: 1.05,
    rotOffset: [0.18, -0.3, Math.PI * 0.5 + 0.12],
    posOffset: [0.4, -0.38, -0.72],
    reachM: 3.4,
    impulse: 28,
    swingDuration: 0.36,
  },
];

type PropKind = 'crate' | 'barrel' | 'crystal' | 'pillar' | 'dummy';

interface SmashPropSpec {
  id: string;
  kind: PropKind;
  position: [number, number, number];
  size: [number, number, number];
  color: string;
  mass: number;
  hp: number;
}

interface ShardSpec {
  id: string;
  position: [number, number, number];
  velocity: [number, number, number];
  size: [number, number, number];
  color: string;
}

interface PendingStrike {
  origin: THREE.Vector3;
  forward: THREE.Vector3;
  reachM: number;
  impulse: number;
  heavy: boolean;
}

interface PropEntry {
  spec: SmashPropSpec;
  body: RapierRigidBody;
  hp: number;
  alive: boolean;
}

function buildInitialArenaProps(): SmashPropSpec[] {
  const props: SmashPropSpec[] = [];
  let seq = 0;

  // Front crate pyramid (3-2-1 stack)
  for (let row = 0; row < 3; row++) {
    const count = 3 - row;
    for (let col = 0; col < count; col++) {
      const x = (col - (count - 1) * 0.5) * 0.78;
      props.push({
        id: `crate_${seq++}`,
        kind: 'crate',
        position: [x, 0.36 + row * 0.72, -4.4],
        size: [0.7, 0.7, 0.7],
        color: row === 2 ? '#d97706' : '#b45309',
        mass: 2.2,
        hp: 2,
      });
    }
  }

  // Explosive red fuel barrels flanking the pyramid + right cluster
  const barrelCoords: [number, number, number][] = [
    [-2.4, 0.55, -4.1],
    [2.4, 0.55, -4.1],
    [0, 0.55, -6.2],
    [4.4, 0.55, -1.6],
    [-4.6, 0.55, -1.2],
  ];
  for (const pos of barrelCoords) {
    props.push({
      id: `barrel_${seq++}`,
      kind: 'barrel',
      position: pos,
      size: [0.56, 1.04, 0.56],
      color: '#dc2626',
      mass: 3.4,
      hp: 1,
    });
  }

  // Neon cyan/magenta shatter crystals on left pedestals
  for (let i = 0; i < 5; i++) {
    props.push({
      id: `crystal_${seq++}`,
      kind: 'crystal',
      position: [-4.8 + i * 0.65, 0.45, -5.8 - (i % 2) * 0.7],
      size: [0.36, 0.85, 0.36],
      color: i % 2 === 0 ? '#22d3ee' : '#e879f9',
      mass: 1.2,
      hp: 1,
    });
  }

  // Domino scrap pillars on the right side
  for (let i = 0; i < 6; i++) {
    props.push({
      id: `pillar_${seq++}`,
      kind: 'pillar',
      position: [4.2, 0.85, -3.0 - i * 0.95],
      size: [0.42, 1.65, 0.24],
      color: i % 2 === 0 ? '#475569' : '#64748b',
      mass: 4.5,
      hp: 4,
    });
  }

  // Heavy target dummies in the back
  for (const x of [-2.0, 0, 2.0]) {
    props.push({
      id: `dummy_${seq++}`,
      kind: 'dummy',
      position: [x, 0.9, -8.2],
      size: [0.52, 1.75, 0.34],
      color: '#0d9488',
      mass: 5.0,
      hp: 5,
    });
  }

  // Second crate wall to the left
  for (let row = 0; row < 2; row++) {
    for (let col = 0; col < 3; col++) {
      props.push({
        id: `crate_${seq++}`,
        kind: 'crate',
        position: [-5.6, 0.36 + row * 0.72, 1.0 + col * 0.76],
        size: [0.7, 0.7, 0.7],
        color: '#92400e',
        mass: 2.0,
        hp: 2,
      });
    }
  }

  return props;
}

// Hoisted scratch vectors (zero per-frame allocations)
const _fwd = new THREE.Vector3();
const _toProp = new THREE.Vector3();
const _camPos = new THREE.Vector3();
const _camQuat = new THREE.Quaternion();
const _weaponTargetPos = new THREE.Vector3();
const _weaponTargetEuler = new THREE.Euler();
const _weaponTargetQuat = new THREE.Quaternion();

function WeaponGlbModel({ weapon }: { weapon: FpsWeaponDef }) {
  const gltf = useGLTF(weapon.url);
  const cloned = useMemo(() => {
    const copy = gltf.scene.clone(true);
    copy.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.castShadow = true;
        obj.receiveShadow = false;
      }
    });
    return copy;
  }, [gltf.scene]);

  return (
    <group scale={weapon.scale} rotation={weapon.rotOffset}>
      <primitive object={cloned} />
      {weapon.glowColor && (
        <pointLight color={weapon.glowColor} intensity={2.4} distance={5} decay={2} position={[0, 0.9, 0]} />
      )}
    </group>
  );
}

function SmashPropMesh({
  spec,
  onRegister,
}: {
  spec: SmashPropSpec;
  onRegister: (id: string, body: RapierRigidBody | null) => void;
}) {
  const [sx, sy, sz] = spec.size;
  const handleBodyRef = useCallback(
    (body: RapierRigidBody | null) => onRegister(spec.id, body),
    [onRegister, spec.id],
  );
  return (
    <RigidBody
      ref={handleBodyRef}
      position={spec.position}
      mass={spec.mass}
      restitution={spec.kind === 'barrel' ? 0.35 : 0.18}
      friction={0.65}
      linearDamping={0.25}
      angularDamping={0.3}
    >
      {spec.kind === 'barrel' ? (
        <mesh castShadow receiveShadow>
          <cylinderGeometry args={[sx * 0.5, sx * 0.5, sy, 12]} />
          <meshStandardMaterial color={spec.color} metalness={0.45} roughness={0.4} flatShading />
        </mesh>
      ) : spec.kind === 'crystal' ? (
        <mesh castShadow receiveShadow>
          <octahedronGeometry args={[sx * 0.72, 0]} />
          <meshStandardMaterial
            color={spec.color}
            emissive={spec.color}
            emissiveIntensity={0.45}
            metalness={0.2}
            roughness={0.18}
            flatShading
          />
        </mesh>
      ) : (
        <mesh castShadow receiveShadow>
          <boxGeometry args={[sx, sy, sz]} />
          <meshStandardMaterial
            color={spec.color}
            metalness={spec.kind === 'pillar' ? 0.5 : 0.12}
            roughness={spec.kind === 'crate' ? 0.85 : 0.5}
            flatShading
          />
        </mesh>
      )}
    </RigidBody>
  );
}

function DebrisShard({ shard }: { shard: ShardSpec }) {
  return (
    <RigidBody
      position={shard.position}
      linearVelocity={shard.velocity}
      angularVelocity={[
        (Math.random() - 0.5) * 14,
        (Math.random() - 0.5) * 14,
        (Math.random() - 0.5) * 14,
      ]}
      restitution={0.35}
      friction={0.6}
      mass={0.35}
    >
      <mesh castShadow>
        <boxGeometry args={shard.size} />
        <meshStandardMaterial color={shard.color} roughness={0.65} flatShading />
      </mesh>
    </RigidBody>
  );
}

interface ArenaRuntimeProps {
  weapon: FpsWeaponDef;
  props: SmashPropSpec[];
  shards: ShardSpec[];
  onDestroyProp: (id: string, spawnShards: ShardSpec[]) => void;
  hudDomRef: React.RefObject<HTMLDivElement | null>;
  crosshairDomRef: React.RefObject<HTMLDivElement | null>;
  lockedRef: React.RefObject<boolean>;
}

function ArenaWorld({
  weapon,
  props,
  shards,
  onDestroyProp,
  hudDomRef,
  crosshairDomRef,
  lockedRef,
}: ArenaRuntimeProps) {
  const { camera } = useThree();
  const ecctrlRef = useRef<EcctrlHandle | null>(null);
  const viewmodelRef = useRef<THREE.Group | null>(null);

  // Plain mutable registries — zero React state inside physics/render ticks
  const propMapRef = useRef<Map<string, PropEntry>>(new Map());
  const keysRef = useRef<Set<string>>(new Set());
  const pendingStrikeRef = useRef<PendingStrike | null>(null);
  const swingStateRef = useRef({
    active: false,
    heavy: false,
    elapsed: 0,
    duration: 0.25,
    comboSide: 1,
    strikeFired: false,
  });
  const juiceRef = useRef({
    shake: 0,
    hitstop: 0,
    bobPhase: 0,
    smashed: 0,
    combo: 0,
    comboTimer: 0,
  });

  // Keep prop spec entries synced in a ref so registerProp has stable identity across prop destruction
  const specByIdRef = useRef<Map<string, SmashPropSpec>>(new Map());
  specByIdRef.current.clear();
  for (const p of props) {
    specByIdRef.current.set(p.id, p);
  }

  const registerProp = useCallback((id: string, body: RapierRigidBody | null) => {
    if (!body) {
      propMapRef.current.delete(id);
      return;
    }
    const spec = specByIdRef.current.get(id);
    if (!spec) return;
    const existing = propMapRef.current.get(id);
    propMapRef.current.set(id, {
      spec,
      body,
      hp: existing ? existing.hp : spec.hp,
      alive: true,
    });
  }, []);

  // Keyboard & mouse listeners for WASD + Jump + LMB/RMB swing
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      keysRef.current.add(e.code);
      if (e.code === 'KeyF' && lockedRef.current) {
        triggerAttack(true);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => keysRef.current.delete(e.code);
    const onMouseDown = (e: MouseEvent) => {
      if (!lockedRef.current) return;
      if (e.button === 0) triggerAttack(false);
      else if (e.button === 2) triggerAttack(true);
    };
    const onContextMenu = (e: MouseEvent) => {
      if (lockedRef.current) e.preventDefault();
    };

    const triggerAttack = (heavy: boolean) => {
      const s = swingStateRef.current;
      if (s.active && s.elapsed < s.duration * 0.55) return;
      s.active = true;
      s.heavy = heavy;
      s.elapsed = 0;
      s.duration = heavy ? weapon.swingDuration * 1.45 : weapon.swingDuration;
      s.comboSide = heavy ? 0 : -s.comboSide || 1;
      s.strikeFired = false;
      playSwingSfx(weapon.style, heavy);
    };

    const onBlur = () => keysRef.current.clear();
    const onPointerLockChange = () => {
      if (!document.pointerLockElement) keysRef.current.clear();
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('contextmenu', onContextMenu);
    window.addEventListener('blur', onBlur);
    document.addEventListener('pointerlockchange', onPointerLockChange);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('contextmenu', onContextMenu);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('pointerlockchange', onPointerLockChange);
    };
  }, [weapon, lockedRef]);

  // Drive stock <Ecctrl>, camera sync, viewmodel swing, and melee strike impulses in useFrame
  useFrame((_, rawDelta) => {
    const dt = Math.min(rawDelta, 0.05);
    const j = juiceRef.current;

    const ecctrl = ecctrlRef.current;
    if (ecctrl) {
      const keys = keysRef.current;
      ecctrl.setMovement({
        forward: keys.has('KeyW') || keys.has('ArrowUp'),
        backward: keys.has('KeyS') || keys.has('ArrowDown'),
        rightward: keys.has('KeyD') || keys.has('ArrowRight'),
        leftward: keys.has('KeyA') || keys.has('ArrowLeft'),
        jump: keys.has('Space'),
        run: keys.has('ShiftLeft') || keys.has('ShiftRight'),
      });
    }

    if (j.hitstop > 0) {
      j.hitstop = Math.max(0, j.hitstop - dt);
    }
    if (j.comboTimer > 0) {
      j.comboTimer = Math.max(0, j.comboTimer - dt);
      if (j.comboTimer === 0 && j.combo > 0) {
        j.combo = 0;
        if (hudDomRef.current) {
          hudDomRef.current.textContent = `SMASHED ${j.smashed} · COMBO ×0`;
        }
      }
    }
    easing.damp(j, 'shake', 0, 0.08, dt);

    // Sync FPS camera to stock <Ecctrl> character capsule
    if (ecctrl) {
      const p = ecctrl.currPos;
      const v = ecctrl.currLinVel;
      const horizSpeed = Math.hypot(v.x, v.z);
      if (horizSpeed > 0.3 && ecctrl.isOnGround) {
        j.bobPhase += dt * (horizSpeed * 1.75);
      }
      const bobY = Math.sin(j.bobPhase) * 0.035;
      const shakeX = (Math.random() - 0.5) * j.shake;
      const shakeY = (Math.random() - 0.5) * j.shake;
      camera.position.set(p.x + shakeX, p.y + 0.62 + bobY + shakeY, p.z);
    }

    // Advance swing animation & queue physics strike at peak impact frame
    const s = swingStateRef.current;
    let swingPosX = 0;
    let swingPosY = 0;
    let swingPosZ = 0;
    let swingRotX = 0;
    let swingRotY = 0;
    let swingRotZ = 0;

    if (s.active) {
      if (j.hitstop <= 0) s.elapsed += dt;
      const t = Math.min(s.elapsed / s.duration, 1);

      if (!s.strikeFired && t >= 0.34) {
        s.strikeFired = true;
        camera.getWorldPosition(_camPos);
        camera.getWorldDirection(_fwd);
        pendingStrikeRef.current = {
          origin: _camPos.clone(),
          forward: _fwd.clone().normalize(),
          reachM: weapon.reachM,
          impulse: weapon.impulse,
          heavy: s.heavy,
        };
      }

      if (weapon.style === 'knucks') {
        const punch = Math.sin(t * Math.PI);
        swingPosZ = -punch * (s.heavy ? 0.58 : 0.42);
        swingPosY = s.heavy ? punch * 0.24 : 0;
        swingRotX = s.heavy ? 0.45 * punch : -0.25 * punch;
      } else if (s.heavy) {
        // Overhead smash arc
        if (t < 0.32) {
          const w = t / 0.32;
          swingPosY = w * 0.28;
          swingRotX = w * 0.95;
        } else {
          const f = (t - 0.32) / 0.68;
          const easeOut = 1 - Math.pow(1 - f, 3);
          swingPosY = 0.28 - easeOut * 0.52;
          swingPosZ = -Math.sin(f * Math.PI) * 0.32;
          swingRotX = 0.95 - easeOut * 2.15;
        }
      } else {
        // Snappy diagonal combo slash
        const arc = Math.sin(t * Math.PI);
        const sweep = (t * 2 - 1) * s.comboSide;
        swingPosX = -sweep * 0.32;
        swingPosY = -arc * 0.14;
        swingPosZ = -arc * 0.28;
        swingRotX = -arc * 1.15;
        swingRotY = sweep * 0.95;
        swingRotZ = sweep * 0.55;
      }

      if (t >= 1) {
        s.active = false;
        if (crosshairDomRef.current) {
          crosshairDomRef.current.style.transform = 'translate(-50%, -50%) scale(1)';
          crosshairDomRef.current.style.color = '#e2e8f0';
        }
      }
    }

    // Resolve queued melee strike impulses
    const strike = pendingStrikeRef.current;
    if (strike) {
      pendingStrikeRef.current = null;

      let hitCount = 0;
      const detonations: THREE.Vector3[] = [];
      const destroyedBatch: { id: string; shards: ShardSpec[] }[] = [];

      for (const [id, entry] of propMapRef.current.entries()) {
        if (!entry.alive) continue;
        const p = entry.body.translation();
        _toProp.set(p.x - strike.origin.x, p.y - strike.origin.y, p.z - strike.origin.z);
        const dist = _toProp.length();
        if (dist > strike.reachM + 0.45 || dist < 1e-4) continue;
        const dirDot = _toProp.dot(strike.forward) / dist;
        if (dirDot < 0.35 && dist > 1.2) continue;

        hitCount++;
        const mult = strike.heavy ? 1.85 : 1.0;
        const pushMag = strike.impulse * mult;
        const dirX = _toProp.x / dist;
        const dirZ = _toProp.z / dist;
        entry.body.applyImpulse(
          {
            x: (strike.forward.x * 0.65 + dirX * 0.35) * pushMag,
            y: (strike.heavy ? 0.55 : 0.32) * pushMag,
            z: (strike.forward.z * 0.65 + dirZ * 0.35) * pushMag,
          },
          true,
        );
        entry.body.applyTorqueImpulse(
          {
            x: (Math.random() - 0.5) * pushMag * 0.45,
            y: (Math.random() - 0.5) * pushMag * 0.45,
            z: (Math.random() - 0.5) * pushMag * 0.45,
          },
          true,
        );

        entry.hp -= strike.heavy ? 2 : 1;
        playHitSfx(entry.spec.kind, strike.heavy);

        if (entry.hp <= 0) {
          entry.alive = false;
          if (entry.spec.kind === 'barrel') {
            detonations.push(new THREE.Vector3(p.x, p.y, p.z));
          }
          const shardsOut: ShardSpec[] = [];
          const shardCount = entry.spec.kind === 'crystal' ? 5 : 4;
          for (let i = 0; i < shardCount; i++) {
            shardsOut.push({
              id: `${id}_sh_${Date.now()}_${i}`,
              position: [
                p.x + (Math.random() - 0.5) * 0.35,
                p.y + Math.random() * 0.3,
                p.z + (Math.random() - 0.5) * 0.35,
              ],
              velocity: [
                strike.forward.x * 6 + (Math.random() - 0.5) * 8,
                3.5 + Math.random() * 5.5,
                strike.forward.z * 6 + (Math.random() - 0.5) * 8,
              ],
              size: [
                entry.spec.size[0] * 0.38,
                entry.spec.size[1] * 0.32,
                entry.spec.size[2] * 0.38,
              ],
              color: entry.spec.kind === 'barrel' ? '#f97316' : entry.spec.color,
            });
          }
          destroyedBatch.push({ id, shards: shardsOut });
        }
      }

      // Apply explosive barrel radial blast wave
      for (const blastCenter of detonations) {
        playBoomSfx();
        juiceRef.current.shake = Math.max(juiceRef.current.shake, 0.24);
        for (const [, other] of propMapRef.current.entries()) {
          if (!other.alive) continue;
          const op = other.body.translation();
          _toProp.set(op.x - blastCenter.x, op.y - blastCenter.y + 0.5, op.z - blastCenter.z);
          const d = _toProp.length();
          if (d > 5.5 || d < 1e-4) continue;
          const falloff = (1 - d / 5.5) * 42;
          other.body.applyImpulse(
            {
              x: (_toProp.x / d) * falloff,
              y: Math.max(0.45, _toProp.y / d) * falloff,
              z: (_toProp.z / d) * falloff,
            },
            true,
          );
        }
      }

      if (hitCount > 0) {
        juiceRef.current.shake = Math.max(juiceRef.current.shake, strike.heavy ? 0.14 : 0.065);
        juiceRef.current.hitstop = strike.heavy ? 0.05 : 0.025;
        juiceRef.current.combo += hitCount;
        juiceRef.current.comboTimer = 2.4;
        juiceRef.current.smashed += destroyedBatch.length;
        if (hudDomRef.current) {
          hudDomRef.current.textContent = `SMASHED ${juiceRef.current.smashed} · COMBO ×${juiceRef.current.combo}`;
        }
        if (crosshairDomRef.current) {
          crosshairDomRef.current.style.transform = 'translate(-50%, -50%) scale(1.65)';
          crosshairDomRef.current.style.color = strike.heavy ? '#fbbf24' : '#22d3ee';
        }
      }

      for (const item of destroyedBatch) {
        onDestroyProp(item.id, item.shards);
      }
    }

    // Position viewmodel rig locked to camera frame
    if (viewmodelRef.current) {
      camera.getWorldPosition(_camPos);
      camera.getWorldQuaternion(_camQuat);
      viewmodelRef.current.position.copy(_camPos);
      viewmodelRef.current.quaternion.copy(_camQuat);

      const child = viewmodelRef.current.children[0];
      if (child) {
        const idleBobX = Math.cos(j.bobPhase * 0.5) * 0.014;
        const idleBobY = Math.abs(Math.sin(j.bobPhase)) * 0.016;
        _weaponTargetPos.set(
          weapon.posOffset[0] + swingPosX + idleBobX,
          weapon.posOffset[1] + swingPosY - idleBobY,
          weapon.posOffset[2] + swingPosZ,
        );
        _weaponTargetEuler.set(swingRotX, swingRotY, swingRotZ);
        _weaponTargetQuat.setFromEuler(_weaponTargetEuler);

        if (s.active) {
          child.position.copy(_weaponTargetPos);
          child.quaternion.copy(_weaponTargetQuat);
        } else {
          easing.damp3(child.position, _weaponTargetPos, 0.06, dt);
          easing.dampQ(child.quaternion, _weaponTargetQuat, 0.06, dt);
        }
      }
    }
  });

  return (
    <>
      {/* Stock @pinkaphant/ecctrl player capsule */}
      <Ecctrl
        ref={ecctrlRef}
        position={[0, 1.1, 3.2]}
        capsuleHalfHeight={0.55}
        capsuleRadius={0.35}
        floatHeight={0.15}
        maxWalkVel={5.6}
        maxRunVel={8.8}
        jumpVel={6.2}
        enableToggleRun={false}
        userData={{ ecctrl: { excludeRay: true, excludeVehicleRay: true } }}
      />

      {/* Camera-locked FPS viewmodel */}
      <group ref={viewmodelRef}>
        <group position={weapon.posOffset}>
          <Suspense fallback={null}>
            <WeaponGlbModel weapon={weapon} />
          </Suspense>
        </group>
      </group>

      {/* Arena Floor & Boundary Walls */}
      <RigidBody type="fixed" restitution={0.15} friction={0.85}>
        <mesh position={[0, -0.25, -2]} receiveShadow>
          <boxGeometry args={[24, 0.5, 24]} />
          <meshStandardMaterial color="#162033" roughness={0.88} flatShading />
        </mesh>
        {/* Crisp teal accent floor stripes */}
        <mesh position={[0, 0.005, -4.4]} rotation={[-Math.PI / 2, 0, 0]} receiveShadow>
          <ringGeometry args={[2.1, 2.32, 32]} />
          <meshStandardMaterial color="#0d9488" emissive="#0d9488" emissiveIntensity={0.25} roughness={0.6} />
        </mesh>
        <CuboidCollider args={[12, 2.5, 0.4]} position={[0, 2.5, -14]} />
        <CuboidCollider args={[12, 2.5, 0.4]} position={[0, 2.5, 10]} />
        <CuboidCollider args={[0.4, 2.5, 12]} position={[-12, 2.5, -2]} />
        <CuboidCollider args={[0.4, 2.5, 12]} position={[12, 2.5, -2]} />
      </RigidBody>

      {/* Visual arena perimeter walls */}
      <group>
        {[
          { pos: [0, 1.4, -13.8] as [number, number, number], size: [24, 2.8, 0.4] as [number, number, number] },
          { pos: [0, 1.4, 9.8] as [number, number, number], size: [24, 2.8, 0.4] as [number, number, number] },
          { pos: [-11.8, 1.4, -2] as [number, number, number], size: [0.4, 2.8, 24] as [number, number, number] },
          { pos: [11.8, 1.4, -2] as [number, number, number], size: [0.4, 2.8, 24] as [number, number, number] },
        ].map((w, i) => (
          <mesh key={i} position={w.pos} receiveShadow>
            <boxGeometry args={w.size} />
            <meshStandardMaterial color="#0f172a" roughness={0.9} flatShading />
          </mesh>
        ))}
      </group>

      {/* Destructible Smash Props */}
      {props.map((spec) => (
        <SmashPropMesh key={spec.id} spec={spec} onRegister={registerProp} />
      ))}

      {/* Flying Debris Shards */}
      {shards.map((shard) => (
        <DebrisShard key={shard.id} shard={shard} />
      ))}
    </>
  );
}

export function FpsSmashArena() {
  const setWorkspaceMode = useMeleeStore((s) => s.setWorkspaceMode);
  const [weaponIdx, setWeaponIdx] = useState(0);
  const [arenaKey, setArenaKey] = useState(0);
  const [props, setProps] = useState<SmashPropSpec[]>(() => buildInitialArenaProps());
  const [shards, setShards] = useState<ShardSpec[]>([]);
  const [isLocked, setIsLocked] = useState(false);

  const lockedRef = useRef(false);
  const hudDomRef = useRef<HTMLDivElement>(null);
  const crosshairDomRef = useRef<HTMLDivElement>(null);

  const weapon = FPS_WEAPONS[weaponIdx];

  const resetArena = useCallback(() => {
    setProps(buildInitialArenaProps());
    setShards([]);
    setArenaKey((k) => k + 1);
    if (hudDomRef.current) hudDomRef.current.textContent = 'SMASHED 0 · COMBO ×0';
  }, []);

  const handleDestroyProp = useCallback((id: string, spawnShards: ShardSpec[]) => {
    setProps((prev) => prev.filter((p) => p.id !== id));
    setShards((prev) => [...prev.slice(-40), ...spawnShards]);
  }, []);

  // Weapon 1-9 hotkeys, scroll-wheel swap, and R respawn
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code.startsWith('Digit')) {
        const num = Number(e.code.replace('Digit', ''));
        if (num >= 1 && num <= FPS_WEAPONS.length) {
          setWeaponIdx(num - 1);
          playSwapSfx();
        }
      } else if (e.code === 'KeyR') {
        resetArena();
      }
    };
    const onWheel = (e: WheelEvent) => {
      if (!lockedRef.current) return;
      setWeaponIdx((prev) => (prev + (e.deltaY > 0 ? 1 : -1) + FPS_WEAPONS.length) % FPS_WEAPONS.length);
      playSwapSfx();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('wheel', onWheel, { passive: true });
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('wheel', onWheel);
    };
  }, [resetArena]);

  return (
    <div className="relative h-screen w-screen overflow-hidden bg-[#060b16] text-slate-100 select-none">
      <Canvas shadows dpr={[1, 2]} camera={{ fov: 72, near: 0.04, far: 120 }}>
        <color attach="background" args={['#0b1324']} />
        <ambientLight intensity={0.95} />
        <hemisphereLight args={['#e0f2fe', '#1e293b', 0.85]} />
        <directionalLight
          position={[8, 14, 6]}
          intensity={2.1}
          castShadow
          shadow-mapSize-width={1024}
          shadow-mapSize-height={1024}
        />
        <directionalLight position={[-8, 6, -10]} intensity={0.7} color="#38bdf8" />

        <PointerLockControls
          onLock={() => {
            lockedRef.current = true;
            setIsLocked(true);
          }}
          onUnlock={() => {
            lockedRef.current = false;
            setIsLocked(false);
          }}
        />

        <Physics key={arenaKey} timeStep="vary" gravity={[0, -14, 0]}>
          <ArenaWorld
            weapon={weapon}
            props={props}
            shards={shards}
            onDestroyProp={handleDestroyProp}
            hudDomRef={hudDomRef}
            crosshairDomRef={crosshairDomRef}
            lockedRef={lockedRef}
          />
        </Physics>
      </Canvas>

      {/* Center FPS Crosshair */}
      <div
        ref={crosshairDomRef}
        className="pointer-events-none absolute left-1/2 top-1/2 z-10 -translate-x-1/2 -translate-y-1/2 text-slate-200 transition-transform duration-75"
      >
        <Crosshair className="h-5 w-5 opacity-80" />
      </div>

      {/* Top HUD Bar */}
      <div className="pointer-events-none absolute left-3 right-3 top-3 z-20 flex items-center justify-between gap-3">
        <div className="pointer-events-auto flex items-center gap-2 rounded border border-slate-700/80 bg-[#0c1220]/90 px-3 py-1.5 backdrop-blur-md">
          <Swords className="h-4 w-4 text-amber-400" />
          <span className="font-mono text-[11px] font-bold uppercase tracking-[0.16em] text-amber-300">
            FPS Smash Yard
          </span>
          <span className="font-mono text-[11px] text-slate-300">· {weapon.label}</span>
        </div>

        <div
          ref={hudDomRef}
          className="rounded border border-cyan-400/40 bg-[#0c1220]/90 px-3 py-1.5 font-mono text-[11px] font-bold tracking-wider text-cyan-300 backdrop-blur-md"
        >
          SMASHED 0 · COMBO ×0
        </div>

        <div className="pointer-events-auto flex items-center gap-1.5">
          <button
            onClick={resetArena}
            className="flex items-center gap-1.5 rounded border border-slate-700 bg-[#0c1220]/90 px-3 py-1.5 font-mono text-[11px] font-bold text-slate-200 hover:border-cyan-300 hover:text-cyan-200"
          >
            <RotateCcw className="h-3.5 w-3.5" /> Respawn (R)
          </button>
          <button
            onClick={() => setWorkspaceMode('cad')}
            className="rounded bg-amber-400 px-3 py-1.5 font-mono text-[11px] font-bold text-slate-950 hover:bg-amber-300"
          >
            Back to CAD
          </button>
        </div>
      </div>

      {/* Click-to-Play Overlay when unlocked */}
      {!isLocked && (
        <div className="pointer-events-none absolute inset-x-0 top-16 z-20 flex justify-center">
          <div className="rounded border border-amber-400/50 bg-[#0c1220]/90 px-4 py-2 text-center font-mono text-[11px] text-amber-200 shadow-2xl backdrop-blur-md">
            <strong>Click anywhere in the arena</strong> to lock mouse ·{' '}
            <span className="text-slate-300">WASD Move · Space Jump · Shift Sprint · LMB Slash · RMB / F Heavy Smash · 1–9 Weapons · R Respawn · Esc Unlock</span>
          </div>
        </div>
      )}

      {/* Bottom 1-9 Weapon Hotbar */}
      <div className="pointer-events-auto absolute bottom-3 left-1/2 z-20 flex max-w-[96vw] -translate-x-1/2 gap-1 overflow-x-auto rounded border border-slate-800/90 bg-[#0c1220]/90 p-1.5 backdrop-blur-md">
        {FPS_WEAPONS.map((item, idx) => (
          <button
            key={item.id}
            onClick={() => {
              setWeaponIdx(idx);
              playSwapSfx();
            }}
            className={`flex shrink-0 items-center gap-1.5 rounded border px-2 py-1 font-mono text-[10px] transition-colors ${
              idx === weaponIdx
                ? 'border-amber-400 bg-amber-400/20 font-bold text-amber-200'
                : 'border-slate-800 bg-slate-900/70 text-slate-400 hover:border-slate-600 hover:text-slate-200'
            }`}
          >
            <span className="text-cyan-300">{item.key}</span>
            <span>{item.label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
