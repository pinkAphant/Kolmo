import { useMemo, type ReactNode } from "react";
import { createPortal, useFrame, type ThreeEvent } from "@react-three/fiber";
import { RigidBody, TrimeshCollider } from "@pinkaphant/react-three-rapier";
import { KhrCollider } from "@khr3/r3f/assembly";
import * as THREE from "three";
import type { ArcadeLayout, ArcadeStation } from "./arcade/index.ts";
import { readScreenSocketSizeM, readScreenSocketTech } from "./screens/meta.ts";
import { useStrictModeDispose } from "./playContext.ts";

export interface ArcadeProps {
  layout: ArcadeLayout;
  /** Enable when mounted inside a physics world. */
  physics?: boolean;
  onSelect?: (station: ArcadeStation) => void;
}

function ArcadeCollision({ layout }: Pick<ArcadeProps, "layout">) {
  const shell = useMemo(() => [layout.floor, layout.walls].map(({ geometry }) => {
    const positions = geometry.getAttribute("position");
    return [positions.array, geometry.index?.array ?? Uint32Array.from({ length: positions.count }, (_, i) => i)] as const;
  }), [layout]);
  return (
    <RigidBody type="fixed" colliders={false}>
      {shell.map(([vertices, indices], i) => <TrimeshCollider key={i} args={[vertices, indices]} />)}
      {layout.stations.map(({ id, mount }) => (
        <group key={id} position={mount.parent!.position} quaternion={mount.parent!.quaternion}>
          <group position={mount.position} quaternion={mount.quaternion}>
            {layout.cabinetColliders.map((spec, i) => <KhrCollider key={i} c={spec} />)}
          </group>
        </group>
      ))}
    </RigidBody>
  );
}

/** The caller owns the compiled layout. The editor and physics runtime share the same instance order. */
export function Arcade({ layout, physics, onSelect }: ArcadeProps) {
  return <>
    <primitive object={layout.scene} dispose={null} onClick={onSelect && ((event: ThreeEvent<MouseEvent>) => {
      if (event.instanceId === undefined) return;
      event.stopPropagation();
      onSelect(layout.stations[event.instanceId]);
    })} />
    {physics && <ArcadeCollision layout={layout} />}
  </>;
}

export type ArcadeScreenProps = { socket: THREE.Object3D } & (
  | { texture: THREE.Texture; children?: never; camera?: never }
  | { camera: THREE.PerspectiveCamera | THREE.OrthographicCamera; children: ReactNode; texture?: never }
);

function ScreenPass({ target }: { target: THREE.WebGLRenderTarget }) {
  useFrame(({ gl, camera, scene }) => {
    const previous = gl.getRenderTarget();
    const xr = gl.xr.enabled, autoClear = gl.autoClear;
    try {
      gl.xr.enabled = false;
      gl.autoClear = true;
      gl.setRenderTarget(target);
      gl.render(scene, camera);
    } finally {
      gl.setRenderTarget(previous);
      gl.autoClear = autoClear;
      gl.xr.enabled = xr;
    }
  });
  return null;
}

/** Mount a borrowed texture or an independent R3F scene on any stamped TV, cabinet or marquee. */
export function ArcadeScreen({ socket, texture, children, camera }: ArcadeScreenProps) {
  const size = readScreenSocketSizeM(socket, socket.name);
  if (!size) throw new Error("Missing screenSizeM on " + socket.name);
  const [w, h] = size;
  const crt = readScreenSocketTech(socket, socket.name) === "rgb-crt";
  const scene = useMemo(() => new THREE.Scene(), []);
  const target = useMemo(() => {
    if (!camera) return null;
    const scale = 640 / Math.max(w, h);
    return new THREE.WebGLRenderTarget(Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)));
  }, [camera, w, h]);
  useStrictModeDispose(target, value => value.dispose());

  const surface = useMemo(() => {
    const geo = new THREE.PlaneGeometry(w, h, crt ? 32 : 1, crt ? 24 : 1);
    if (crt) {
      const { position, uv } = geo.attributes;
      for (let i = 0; i < position.count; i++) {
        const u = uv.getX(i) * 2 - 1, v = uv.getY(i) * 2 - 1;
        position.setZ(i, Math.min(w, h) * 0.035 * (1 - u * u) * (1 - v * v));
      }
      geo.computeVertexNormals();
    }
    return geo;
  }, [w, h, crt]);
  useStrictModeDispose(surface, value => value.dispose());

  return <>
    {createPortal(
      <mesh position-z={0.0015} geometry={surface}>
        <meshBasicMaterial map={texture ?? target!.texture} toneMapped={false} />
      </mesh>, socket)}
    {target && camera && createPortal(<>{children}<ScreenPass target={target} /></>, scene, { camera })}
  </>;
}
