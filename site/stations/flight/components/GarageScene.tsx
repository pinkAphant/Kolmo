import React, { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { Canvas, ThreeEvent, useFrame, useThree } from '@react-three/fiber';
import { Bvh, GizmoHelper, GizmoViewport, Grid, Html, Line, OrbitControls, StatsGl, TransformControls } from '@react-three/drei';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { damp, damp3 } from 'maath/easing';
import type { OrbitControls as OrbitControlsImpl } from 'three-stdlib';
import type { FlightEnvironmentMode, GarageMode } from '../engine/vehicleSpecs';
import type { BuiltVehicleRig } from '../engine/vehicleBuilder';
import {
  appendFilledTriangles, findChassisPartId, findNearestMeshVertex, floodFillPart, isolatePaintPart,
  paintBrushStroke, paintExactFace, paintTopologicalIsland, pushPaintUndo, syncPaintColors,
  type PaintableMeshSession,
} from '../engine/paintSegmenter';
import { cutWheelCylinderAtPoint } from '../engine/paintVehicleRig';
import { PhysicsOverlays } from './PhysicsOverlays';
import { syncRgb555DitherStyle } from '../engine/cad/cadMaterials';
import { FlightRenderDiagnostics } from './FlightRenderDiagnostics';
import { bindWebGLContextLoss } from '../engine/webglContext';
import { TraceSceneLayer } from './TraceSceneLayer';
import type { HighPolyGuideBvh } from '../engine/bvhSurfaceSnap';
import type { TraceShellState } from '../engine/shellTracer';

const LazyTestPadSceneLayer = React.lazy(() => import('./TestPadSceneLayer'));
export type PaintToolMode = 'face' | 'island' | 'brush' | 'fill' | 'wheel' | 'hole' | 'eyedropper';

export interface GarageSceneProps {
  ditherStyle?: boolean;
  mode: GarageMode;
  envMode: FlightEnvironmentMode;
  tailRotorOut: boolean;
  rig: BuiltVehicleRig;
  testRig: BuiltVehicleRig;
  paintSession: PaintableMeshSession | null;
  paintWireframe?: boolean;
  doorsOpen: boolean;
  flipped: boolean;
  xray: boolean;
  showPhysicsOverlays: boolean;
  showIkDots: boolean;
  steerSweep: boolean;
  throttlePulse: boolean;
  fireSlugNonce?: number;
  resetPadNonce?: number;
  testTelemetryRef: React.RefObject<HTMLSpanElement | null>;
  selectedPartName: string | null;
  onSelectPart: (name: string | null) => void;
  onToggleDoors: () => void;
  onPartOffsetCommit: (partName: string, offset: [number, number, number]) => void;
  paintTool: PaintToolMode;
  brushThrough: boolean;
  activePaintPartId: number;
  brushRadiusM: number;
  onPickPaintPartId: (partId: number) => void;
  onPaintMutated: () => void;
  traceGuide: HighPolyGuideBvh | null;
  traceState: TraceShellState;
  onTraceDot: (pt: [number, number, number], normal: [number, number, number]) => void;
}

function detectSoftwareWebGL(): boolean {
  if (typeof document === 'undefined') return false;
  try {
    const probe = document.createElement('canvas');
    const gl = (probe.getContext('webgl2') || probe.getContext('webgl')) as WebGLRenderingContext | null;
    if (!gl) return false;
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : '';
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /swiftshader|llvmpipe|software/i.test(renderer);
  } catch {
    return false;
  }
}

const IS_SOFTWARE_GL = detectSoftwareWebGL();
const SHOW_PERF_STATS =
  typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('stats');

const _tmpVec = new THREE.Vector3();
const _tmpNormal = new THREE.Vector3();
const _invMat = new THREE.Matrix4();
const _hingeAxis = new THREE.Vector3();
const _desiredCamPos = new THREE.Vector3();
const _desiredCamTarget = new THREE.Vector3();
const _frameBox = new THREE.Box3();
const _frameSphere = new THREE.Sphere();

const INTERNAL_NAMES = new Set([
  'engine', 'gearbox', 'fuel_tank', 'dashboard', 'steering_wheel', 'shifter', 'pedals',
  'seat_fl', 'seat_fr', 'seat_bench', 'seat_pilot', 'seat_copilot', 'flight_stick', 'chassis_floorplate',
]);

function applyAxisAngle(node: THREE.Object3D, axis: [number, number, number], angle: number): void {
  _hingeAxis.set(axis[0], axis[1], axis[2]);
  if (_hingeAxis.lengthSq() < 1e-8) {
    _hingeAxis.set(0, 1, 0);
  } else {
    _hingeAxis.normalize();
  }
  node.quaternion.setFromAxisAngle(_hingeAxis, angle);
}

function StudioEnvironmentLifecycle(): null {
  const { gl, scene } = useThree();
  useEffect(() => {
    const pmrem = new THREE.PMREMGenerator(gl);
    const room = new RoomEnvironment();
    const envRT = pmrem.fromScene(room, 0.04);
    const prevEnv = scene.environment;
    scene.environment = envRT.texture;
    room.dispose();
    pmrem.dispose();
    return () => {
      if (scene.environment === envRT.texture) {
        scene.environment = prevEnv;
      }
      envRT.dispose();
    };
  }, [gl, scene]);
  return null;
}

const SceneInner: React.FC<GarageSceneProps> = ({
  ditherStyle = true, mode, envMode, tailRotorOut, rig, testRig, paintSession, paintWireframe = false,
  doorsOpen, flipped, xray, showPhysicsOverlays, showIkDots, steerSweep, throttlePulse,
  fireSlugNonce = 0, resetPadNonce = 0, testTelemetryRef, selectedPartName, onSelectPart,
  onToggleDoors, onPartOffsetCommit, paintTool, brushThrough, activePaintPartId, brushRadiusM,
  onPickPaintPartId, onPaintMutated, traceGuide, traceState, onTraceDot,
}) => {
  const { camera, controls } = useThree();
  const orbit = controls as OrbitControlsImpl | null;
  const craftGroupRef = useRef<THREE.Group | null>(null);
  const doorProgress = useRef(0);
  const flipProgress = useRef(0);
  const wheelSpin = useRef(0);
  const steerPhase = useRef(0);
  const paintingRef = useRef(false);
  const framingActiveRef = useRef(false);
  const mutatedRafRef = useRef<number | null>(null);
  const basePosMapRef = useRef<Map<string, THREE.Vector3>>(new Map());
  const hoverLoopRef = useRef<THREE.LineLoop | null>(null);
  const hoverFillRef = useRef<THREE.Mesh | null>(null);

  const livePropsRef = useRef({ mode, doorsOpen, flipped, steerSweep, throttlePulse });
  livePropsRef.current.mode = mode;
  livePropsRef.current.doorsOpen = doorsOpen;
  livePropsRef.current.flipped = flipped;
  livePropsRef.current.steerSweep = steerSweep;
  livePropsRef.current.throttlePulse = throttlePulse;

  const hoverGeo = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
    return g;
  }, []);

  useEffect(() => () => {
    if (mutatedRafRef.current !== null) cancelAnimationFrame(mutatedRafRef.current);
    hoverGeo.dispose();
  }, [hoverGeo]);

  const [holePts, setHolePts] = useState<[number, number, number][]>([]);
  const [partBubble, setPartBubble] = useState<{ partId: number; pos: [number, number, number] } | null>(null);

  const schedulePaintMutated = () => {
    if (mutatedRafRef.current !== null) return;
    mutatedRafRef.current = requestAnimationFrame(() => {
      mutatedRafRef.current = null;
      onPaintMutated();
    });
  };

  useEffect(() => {
    setHolePts([]);
    if (hoverLoopRef.current) hoverLoopRef.current.visible = false;
    if (hoverFillRef.current) hoverFillRef.current.visible = false;
    setPartBubble(null);
  }, [mode, paintSession, paintTool]);

  useEffect(() => {
    const onUp = () => {
      if (paintingRef.current) {
        paintingRef.current = false;
        if (orbit) orbit.enabled = true;
      }
    };
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      if (paintingRef.current) {
        paintingRef.current = false;
        if (orbit) orbit.enabled = true;
      }
    };
  }, [orbit]);

  useEffect(() => {
    if (!orbit) return;
    const cancelAutoFrame = () => {
      framingActiveRef.current = false;
    };
    orbit.addEventListener('start', cancelAutoFrame);
    return () => {
      orbit.removeEventListener('start', cancelAutoFrame);
    };
  }, [orbit]);

  useEffect(() => {
    const map = new Map<string, THREE.Vector3>();
    for (const [name, obj] of rig.partsByName) map.set(name, obj.position.clone());
    basePosMapRef.current = map;
  }, [rig]);

  useEffect(() => {
    if (mode === 'test') {
      framingActiveRef.current = false;
      return;
    }
    rig.root.updateMatrixWorld(true);
    _frameBox.setFromObject(rig.root);
    if (_frameBox.isEmpty()) {
      _desiredCamTarget.set(0, 0.9, 0);
      _desiredCamPos.set(4.8, 2.6, 5.4);
    } else {
      _frameBox.getBoundingSphere(_frameSphere);
      const cx = _frameSphere.center.x;
      const cy = Math.max(0.55, _frameSphere.center.y * 0.92);
      const cz = _frameSphere.center.z;
      const radius = Math.max(1.35, _frameSphere.radius);
      const halfFovRad = THREE.MathUtils.degToRad(19);
      const fitDist = (radius / Math.sin(halfFovRad)) * 0.66;
      const dist = Math.min(14.5, Math.max(3.4, fitDist));
      _desiredCamTarget.set(cx, cy, cz);
      _desiredCamPos.set(cx + dist * 0.72, cy + Math.max(1.15, dist * 0.34), cz + dist * 0.76);
    }
    framingActiveRef.current = true;
  }, [mode, rig.root.name]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    syncRgb555DitherStyle(rig.root, ditherStyle);
  }, [rig, ditherStyle]);

  useEffect(() => {
    if (mode !== 'build') return;
    rig.root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const mat = obj.material as THREE.MeshStandardMaterial;
      if (!mat || mat.name === 'Mat_Glass' || mat.name === 'Mat_MirrorPlane') return;
      let isInternal = false;
      for (let cur: THREE.Object3D | null = obj; cur; cur = cur.parent) {
        if (INTERNAL_NAMES.has(cur.name) || cur.name.startsWith('wheel_')) { isInternal = true; break; }
      }
      if (!isInternal) {
        mat.transparent = xray;
        mat.opacity = xray ? 0.22 : 1.0;
        mat.depthWrite = !xray;
        mat.needsUpdate = true;
      }
    });
  }, [mode, rig, xray]);

  const steerWheel = useMemo(
    () => rig.partsByName.get('steering_wheel') ?? rig.partsByName.get('flight_stick'),
    [rig]
  );
  const wheelNodes = useMemo(
    () => rig.wheels.map((wheel) => ({ wheel, node: rig.partsByName.get(wheel.name) })),
    [rig]
  );
  const thrusterBlades = useMemo(
    () => rig.thrusters.map((thruster) => ({
      thruster,
      blade: rig.partsByName.get(thruster.name)?.getObjectByName(`${thruster.name}_blade`),
    })),
    [rig]
  );
  const settledMechanismsRef = useRef(false);
  const initializedJointRigRef = useRef<BuiltVehicleRig | null>(null);
  useEffect(() => {
    settledMechanismsRef.current = false;
    initializedJointRigRef.current = null;
  }, [rig]);

  const flipY = Math.max(1.8, rig.chassisBoxSize[1] + 1.2);

  useFrame((_, rawDt) => {
    const dt = Math.min(rawDt, 0.05);
    const live = livePropsRef.current;

    if (framingActiveRef.current && live.mode !== 'test') {
      const movingPos = damp3(camera.position, _desiredCamPos, 0.16, rawDt);
      let movingTarget = false;
      if (orbit) {
        movingTarget = damp3(orbit.target, _desiredCamTarget, 0.16, rawDt);
        orbit.update();
      }
      if (!movingPos && !movingTarget) {
        framingActiveRef.current = false;
      }
    }

    if (live.mode !== 'build') return;

    const prevFlip = flipProgress.current;
    damp(flipProgress, 'current', live.flipped ? 1 : 0, 0.16, rawDt);
    const fp = flipProgress.current;
    if (craftGroupRef.current && fp !== prevFlip) {
      craftGroupRef.current.position.set(0, flipY * fp, 0);
      craftGroupRef.current.rotation.set(0, 0, Math.PI * fp);
    }

    const previousProgress = doorProgress.current;
    damp(doorProgress, 'current', live.doorsOpen ? 1 : 0, 0.14, rawDt);
    const p = doorProgress.current;
    const settled = p === previousProgress && !live.steerSweep && !live.throttlePulse;
    if (settled && settledMechanismsRef.current) return;
    settledMechanismsRef.current = settled;
    if (live.steerSweep) steerPhase.current += dt * 2.4;

    if (p !== previousProgress || initializedJointRigRef.current !== rig) {
      initializedJointRigRef.current = rig;
      for (const j of rig.joints) {
        const node = rig.partsByName.get(j.nodeName);
        if (!node || j.kind === 'fixed') continue;
        if (j.kind === 'revolute') {
          const target =
            j.role === 'door_fl' || j.role === 'door_rl' ? j.limits[0]
            : j.role === 'door_fr' || j.role === 'door_rr' ? j.limits[1]
            : j.role === 'canopy' ? j.limits[0]
            : j.role === 'cargo_ramp' ? j.limits[0]
            : j.role === 'flap_l' || j.role === 'flap_r' ? j.limits[0]
            : j.role === 'trunk' ? j.limits[1] : j.role === 'hood' ? j.limits[0] : j.role === 'tailgate' ? j.limits[0]
            : Math.abs(j.limits[0]) >= Math.abs(j.limits[1]) ? j.limits[0] : j.limits[1];
          applyAxisAngle(node, j.axis, target * p);
        } else {
          const base = basePosMapRef.current.get(j.nodeName);
          if (base) node.position.set(base.x + j.axis[0] * j.limits[1] * p, base.y + j.axis[1] * j.limits[1] * p, base.z + j.axis[2] * j.limits[1] * p);
        }
      }
    }

    if (steerWheel) steerWheel.rotation.z = live.steerSweep ? Math.sin(steerPhase.current) * 0.35 : 0;
    const steerAngle = live.steerSweep ? Math.sin(steerPhase.current) * 0.45 : 0;
    if (live.throttlePulse) wheelSpin.current += dt * 14;
    for (const { wheel, node } of wheelNodes) {
      if (!node) continue;
      if (wheel.steer) node.rotation.y = steerAngle;
      if (live.throttlePulse && wheel.drive) node.rotation.x = wheelSpin.current;
    }
    if (live.throttlePulse) {
      for (const { thruster, blade } of thrusterBlades) {
        if (!thruster.spinVisual || !blade) continue;
        blade.rotation.y += dt * (thruster.invertTorque ? -36 : 36);
      }
    }
  });

  const selectedObj = useMemo(() => (mode === 'build' && selectedPartName ? rig.partsByName.get(selectedPartName) ?? null : null), [mode, rig, selectedPartName]);

  const updateHoverTri = (e: ThreeEvent<PointerEvent>) => {
    const loop = hoverLoopRef.current;
    const fill = hoverFillRef.current;
    if (!loop) return;
    if (mode !== 'paint' || !paintSession || (paintTool !== 'face' && paintTool !== 'island' && paintTool !== 'hole')) {
      loop.visible = false;
      if (fill) fill.visible = false;
      return;
    }
    const fi = e.faceIndex ?? -1;
    if (fi < 0 || fi >= paintSession.triCount) {
      loop.visible = false;
      if (fill) fill.visible = false;
      return;
    }
    const pos = paintSession.geometry.attributes.position.array as Float32Array;
    const dstAttr = hoverGeo.attributes.position as THREE.BufferAttribute;
    const dst = dstAttr.array as Float32Array;
    const b = fi * 9;
    for (let i = 0; i < 9; i++) dst[i] = pos[b + i];
    dstAttr.needsUpdate = true;
    hoverGeo.computeBoundingSphere();
    loop.visible = true;
    if (fill) fill.visible = true;
  };

  const applyPaintAtEvent = (e: ThreeEvent<PointerEvent>, isDown: boolean) => {
    if (mode !== 'paint' || !paintSession) return;
    if (isDown && e.button === 2) {
      e.stopPropagation();
      const fi = e.faceIndex ?? -1;
      if (fi >= 0 && fi < paintSession.triCount) {
        const pid = paintSession.triPartIds[fi];
        onPickPaintPartId(pid);
        setPartBubble({ partId: pid, pos: [e.point.x, e.point.y, e.point.z] });
      }
      return;
    }
    if (isDown && e.button !== 0) return;
    e.stopPropagation();
    const faceIdx = e.faceIndex ?? -1;
    const targetPid = e.altKey ? findChassisPartId(paintSession) : activePaintPartId;

    if (paintTool === 'eyedropper') {
      if (isDown && faceIdx >= 0 && faceIdx < paintSession.triCount) {
        const pid = paintSession.triPartIds[faceIdx];
        onPickPaintPartId(pid);
        setPartBubble({ partId: pid, pos: [e.point.x, e.point.y, e.point.z] });
      }
      return;
    }
    if (paintTool === 'hole') {
      if (isDown) {
        _invMat.copy(paintSession.mesh.matrixWorld).invert();
        _tmpVec.copy(e.point).applyMatrix4(_invMat);
        const snapped = findNearestMeshVertex(paintSession, _tmpVec, faceIdx);
        setHolePts((prev) => [...prev, snapped]);
      }
      return;
    }
    if (paintTool === 'wheel') {
      if (isDown) {
        _invMat.copy(paintSession.mesh.matrixWorld).invert();
        _tmpVec.copy(e.point).applyMatrix4(_invMat);
        if (cutWheelCylinderAtPoint(paintSession, _tmpVec, brushRadiusM) > 0) onPaintMutated();
      }
      return;
    }
    if (paintTool === 'island') {
      if (isDown && faceIdx >= 0) {
        pushPaintUndo(paintSession);
        if (paintTopologicalIsland(paintSession, faceIdx, targetPid) > 0) onPaintMutated();
      }
      return;
    }
    if (paintTool === 'fill') {
      if (isDown && faceIdx >= 0) {
        pushPaintUndo(paintSession);
        if (floodFillPart(paintSession, faceIdx, targetPid) > 0) onPaintMutated();
      }
      return;
    }
    if (isDown) {
      setPartBubble(null);
      pushPaintUndo(paintSession);
      paintingRef.current = true;
      if (orbit) orbit.enabled = false;
    }
    if (!paintingRef.current) return;
    if (paintTool === 'face') {
      if (faceIdx >= 0 && paintExactFace(paintSession, faceIdx, targetPid) > 0) {
        if (isDown) onPaintMutated();
        else schedulePaintMutated();
      }
      return;
    }
    _invMat.copy(paintSession.mesh.matrixWorld).invert();
    _tmpVec.copy(e.point).applyMatrix4(_invMat);
    if (e.face) _tmpNormal.copy(e.face.normal).normalize();
    if (paintBrushStroke(paintSession, _tmpVec, e.face ? _tmpNormal : null, targetPid, brushRadiusM, !brushThrough, faceIdx) > 0) {
      if (isDown) onPaintMutated();
      else schedulePaintMutated();
    }
  };

  const stopPainting = () => { if (paintingRef.current) { paintingRef.current = false; if (orbit) orbit.enabled = true; } };
  const bubblePart = partBubble && paintSession ? paintSession.parts.get(partBubble.partId) ?? null : null;
  const holeCentroid = useMemo<[number, number, number] | null>(() => {
    if (holePts.length === 0) return null;
    let x = 0, y = 0, z = 0;
    for (const p of holePts) { x += p[0]; y += p[1]; z += p[2]; }
    return [x / holePts.length, y / holePts.length, z / holePts.length];
  }, [holePts]);

  const bgHex = ditherStyle ? '#0b0d13' : '#101217';

  return (
    <>
      <color attach="background" args={[bgHex]} />
      <hemisphereLight args={['#cbd5e1', '#1e293b', ditherStyle ? 0.68 : 0.62]} />
      <directionalLight
        position={[11, 18, 12]}
        color="#fff7ed"
        intensity={ditherStyle ? 1.85 : 1.55}
        castShadow={!IS_SOFTWARE_GL}
        shadow-mapSize={[1024, 1024]}
        shadow-bias={-0.0005}
      />
      <directionalLight position={[-10, 6, -10]} color={ditherStyle ? '#bae6fd' : '#e2e8f0'} intensity={ditherStyle ? 0.65 : 0.48} />
      {mode !== 'test' && (
        <Grid args={[24, 24]} cellSize={0.5} cellThickness={0.5} cellColor="#27272a" sectionSize={2} sectionThickness={1} sectionColor="#3f3f46" fadeDistance={22} position={[0, 0.001, 0]} />
      )}

      {mode === 'paint' && (
        <group position={[0, 0.02, 0]}>
          <mesh position={[0, 0, 2.7]} rotation={[Math.PI / 2, 0, 0]}>
            <cylinderGeometry args={[0.025, 0.025, 1.1, 8]} />
            <meshBasicMaterial color="#22d3ee" />
          </mesh>
          <mesh position={[0, 0, 3.35]} rotation={[Math.PI / 2, 0, 0]}>
            <coneGeometry args={[0.11, 0.28, 10]} />
            <meshBasicMaterial color="#22d3ee" />
          </mesh>
        </group>
      )}

      {mode === 'build' && (
        <Bvh firstHitOnly>
          <group
            ref={craftGroupRef}
            onClick={(e) => {
              e.stopPropagation();
              let cur: THREE.Object3D | null = e.object;
              while (cur && !rig.partsByName.has(cur.name)) cur = cur.parent;
              if (cur && rig.partsByName.has(cur.name)) onSelectPart(cur.name);
            }}
            onDoubleClick={(e) => { e.stopPropagation(); onToggleDoors(); }}
          >
            <primitive object={rig.root} />
            <PhysicsOverlays rig={rig} showPhysicsOverlays={showPhysicsOverlays} showIkDots={showIkDots} throttlePulse={throttlePulse} />
            {selectedObj && (
              <TransformControls
                object={selectedObj} mode="translate" size={0.65}
                onMouseUp={() => {
                  const base = basePosMapRef.current.get(selectedPartName!);
                  if (base && selectedPartName) onPartOffsetCommit(selectedPartName, [selectedObj.position.x - base.x, selectedObj.position.y - base.y, selectedObj.position.z - base.z]);
                }}
              />
            )}
          </group>
        </Bvh>
      )}

      {mode === 'trace' && <TraceSceneLayer guide={traceGuide} traceState={traceState} doorsOpen={doorsOpen} onClickSurfaceDot={onTraceDot} />}

      {mode === 'paint' && paintSession && (
        <group>
          <Bvh firstHitOnly>
            <primitive
              object={paintSession.mesh}
              onPointerDown={(e: ThreeEvent<PointerEvent>) => applyPaintAtEvent(e, true)}
              onPointerMove={(e: ThreeEvent<PointerEvent>) => { updateHoverTri(e); applyPaintAtEvent(e, false); }}
              onPointerUp={() => {
                const wasPainting = paintingRef.current;
                stopPainting();
                if (wasPainting) onPaintMutated();
              }}
              onPointerLeave={() => {
                stopPainting();
                if (hoverLoopRef.current) hoverLoopRef.current.visible = false;
                if (hoverFillRef.current) hoverFillRef.current.visible = false;
              }}
            />
          </Bvh>
          {paintWireframe && (
            <mesh geometry={paintSession.geometry} raycast={() => {}} renderOrder={1}>
              <meshBasicMaterial color="#09090b" wireframe transparent opacity={0.42} depthWrite={false} />
            </mesh>
          )}
          <mesh ref={hoverFillRef} geometry={hoverGeo} raycast={() => {}} visible={false} renderOrder={2}>
            <meshBasicMaterial color="#facc15" transparent opacity={0.36} side={THREE.DoubleSide} depthTest={false} depthWrite={false} />
          </mesh>
          <lineLoop ref={hoverLoopRef} geometry={hoverGeo} raycast={() => {}} visible={false} renderOrder={3}>
            <lineBasicMaterial color="#fef08a" depthTest={false} />
          </lineLoop>
          {holePts.length >= 2 && (
            <Line points={holePts.length >= 3 ? [...holePts, holePts[0]] : holePts} color="#4ade80" lineWidth={2.5} />
          )}
          {holePts.map((p, idx) => (
            <mesh key={idx} position={p}>
              <octahedronGeometry args={[0.028, 0]} />
              <meshBasicMaterial color="#4ade80" />
            </mesh>
          ))}
          {holeCentroid && paintTool === 'hole' && (
            <Html position={[holeCentroid[0], holeCentroid[1] + 0.14, holeCentroid[2]]} center>
              <div className="flex items-center gap-1 px-2 py-1 rounded-lg bg-zinc-950/95 border border-emerald-500/60 shadow-xl text-[11px] whitespace-nowrap">
                <button
                  type="button"
                  disabled={holePts.length < 3}
                  onClick={() => {
                    if (appendFilledTriangles(paintSession, holePts, activePaintPartId) > 0) {
                      setHolePts([]);
                      onPaintMutated();
                    }
                  }}
                  className="px-2 py-0.5 rounded bg-emerald-500 hover:bg-emerald-400 disabled:opacity-35 text-zinc-950 font-semibold cursor-pointer"
                >
                  Fill ({holePts.length})
                </button>
                <button type="button" onClick={() => setHolePts((p) => p.slice(0, -1))} className="px-1.5 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer">Pop</button>
                <button type="button" onClick={() => setHolePts([])} className="px-1.5 py-0.5 rounded bg-zinc-900 hover:bg-zinc-800 text-zinc-400 cursor-pointer">Clear</button>
              </div>
            </Html>
          )}
          {partBubble && bubblePart && (
            <Html position={[partBubble.pos[0], partBubble.pos[1] + 0.14, partBubble.pos[2]]} center>
              <div className="flex items-center gap-1 px-2 py-1 rounded-lg bg-zinc-950/95 border border-zinc-700 shadow-2xl text-[11px] whitespace-nowrap">
                <span className="w-2.5 h-2.5 rounded-xs border border-white/25" style={{ backgroundColor: bubblePart.colorHex }} />
                <span className="font-mono text-zinc-100 pr-1">{bubblePart.name}</span>
                <button
                  type="button"
                  onClick={() => { bubblePart.visible = !bubblePart.visible; syncPaintColors(paintSession); onPaintMutated(); setPartBubble(null); }}
                  className="px-1.5 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-zinc-200 cursor-pointer"
                >
                  {bubblePart.visible ? 'Hide' : 'Show'}
                </button>
                <button
                  type="button"
                  onClick={() => { isolatePaintPart(paintSession, bubblePart.id); onPaintMutated(); setPartBubble(null); }}
                  className="px-1.5 py-0.5 rounded bg-indigo-600 hover:bg-indigo-500 text-white cursor-pointer"
                >
                  Isolate
                </button>
                <button
                  type="button"
                  onClick={() => { bubblePart.locked = !bubblePart.locked; onPaintMutated(); setPartBubble(null); }}
                  className="px-1.5 py-0.5 rounded bg-zinc-800 hover:bg-zinc-700 text-amber-200 cursor-pointer"
                >
                  {bubblePart.locked ? 'Unlock' : 'Lock'}
                </button>
                <button type="button" aria-label="Close part menu" onClick={() => setPartBubble(null)} className="px-1 text-zinc-500 hover:text-zinc-200 cursor-pointer">×</button>
              </div>
            </Html>
          )}
        </group>
      )}

      {mode === 'test' && (
        <Suspense
          fallback={
            <Html center>
              <div className="px-3 py-1.5 rounded-lg bg-zinc-950/95 border border-zinc-800 text-zinc-200 text-xs font-mono whitespace-nowrap shadow-xl">
                Loading flight range…
              </div>
            </Html>
          }
        >
          <LazyTestPadSceneLayer rig={testRig} envMode={envMode} ditherStyle={ditherStyle} tailRotorOut={tailRotorOut} doorsOpen={doorsOpen} fireSlugNonce={fireSlugNonce} resetNonce={resetPadNonce} telemetryRef={testTelemetryRef} />
        </Suspense>
      )}

      <OrbitControls makeDefault enableDamping dampingFactor={0.08} maxPolarAngle={Math.PI * 0.92} />
      {mode !== 'test' && (
        <GizmoHelper alignment="top-right" margin={[54, 54]}>
          <GizmoViewport axisColors={['#ef4444', '#22c55e', '#3b82f6']} labelColor="#ffffff" />
        </GizmoHelper>
      )}
    </>
  );
};

class CanvasErrorBoundary extends React.Component<
  { children: React.ReactNode; onReset: () => void },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (this.state.error) {
      return (
        <div className="w-full h-full flex items-center justify-center p-4 bg-[#09090b]">
          <div className="max-w-sm w-full rounded-xl border border-rose-500/40 bg-zinc-950 p-4 text-center space-y-2.5 shadow-2xl">
            <div className="text-xs font-semibold text-rose-300">3D Viewport Recovery</div>
            <p className="text-[11px] font-mono text-zinc-400 break-words">{this.state.error.message}</p>
            <button
              type="button"
              onClick={() => { this.setState({ error: null }); this.props.onReset(); }}
              className="touch-target px-3 py-1.5 rounded-md bg-zinc-100 hover:bg-white text-zinc-950 text-xs font-semibold cursor-pointer"
            >
              Reload 3D Viewport
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function WebGLContextLossLifecycle(): null {
  const gl = useThree((state) => state.gl);
  useEffect(() => bindWebGLContextLoss(gl.domElement), [gl]);
  return null;
}

export const GarageScene: React.FC<GarageSceneProps> = (props) => {
  const [canvasKey, setCanvasKey] = useState(0);
  return (
    <div
      className="relative flex-1 w-full h-full"
      data-testid="garage-viewport"
      data-mode={props.mode}
      data-craft={props.rig.root.name}
      onContextMenu={(e) => { if (props.mode === 'paint') e.preventDefault(); }}
    >
      <CanvasErrorBoundary onReset={() => setCanvasKey((k) => k + 1)}>
        <Canvas
          key={canvasKey}
          dpr={IS_SOFTWARE_GL ? 1 : [1, 2]}
          shadows={!IS_SOFTWARE_GL}
          gl={{
            antialias: !IS_SOFTWARE_GL,
            powerPreference: 'high-performance',
            toneMapping: THREE.ACESFilmicToneMapping,
            toneMappingExposure: 1.08,
          }}
          style={{ touchAction: 'none' }}
          onCreated={({ gl }) => {
            gl.domElement.style.touchAction = 'none';
          }}
          camera={{ position: [8.5, 4.2, 9.2], fov: 38, near: 0.06, far: 340 }}
          onPointerMissed={() => { if (props.mode === 'build') props.onSelectPart(null); }}
        >
          <WebGLContextLossLifecycle />
          <StudioEnvironmentLifecycle />
          <SceneInner {...props} />
          {SHOW_PERF_STATS && <StatsGl className="flight-stats" />}
          {import.meta.env.DEV && <FlightRenderDiagnostics />}
        </Canvas>
      </CanvasErrorBoundary>
    </div>
  );
};
