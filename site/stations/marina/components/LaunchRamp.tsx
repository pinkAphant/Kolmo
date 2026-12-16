import { useEffect, useMemo } from "react";
import { Bvh } from "@react-three/drei";
import { ConvexHullCollider, RigidBody } from "@react-three/rapier";
import { createCadMaterial, finalizeCadGeometry, makeTaperedStrut, type Vec3 } from "../engine/cad/index.js";
import { convexGeometry } from "../engine/vessels/primitives.js";

// Physical launch ramp along +Z: submerged approach apron rising at ~15° to a +3.0 m lip.
const RAMP_Z0 = 20;
const RAMP_Z1 = 38;
const RAMP_HALF_W = 6;
const RAMP_BASE_Y = -2.2;
const RAMP_ENTRY_Y = -1.6;
const RAMP_LIP_Y = 3.0;

export const LAUNCH_RAMP_VERTICES: readonly Vec3[] = [
  [-RAMP_HALF_W, RAMP_BASE_Y, RAMP_Z0],
  [RAMP_HALF_W, RAMP_BASE_Y, RAMP_Z0],
  [-RAMP_HALF_W, RAMP_ENTRY_Y, RAMP_Z0],
  [RAMP_HALF_W, RAMP_ENTRY_Y, RAMP_Z0],
  [-RAMP_HALF_W, RAMP_BASE_Y, RAMP_Z1],
  [RAMP_HALF_W, RAMP_BASE_Y, RAMP_Z1],
  [-RAMP_HALF_W, RAMP_LIP_Y, RAMP_Z1],
  [RAMP_HALF_W, RAMP_LIP_Y, RAMP_Z1],
];

export function LaunchRamp() {
  const assets = useMemo(() => {
    const deckGeo = finalizeCadGeometry(convexGeometry(LAUNCH_RAMP_VERTICES));
    const portCurb = makeTaperedStrut(
      [-RAMP_HALF_W + 0.14, RAMP_ENTRY_Y + 0.12, RAMP_Z0],
      [-RAMP_HALF_W + 0.14, RAMP_LIP_Y + 0.12, RAMP_Z1],
      0.13,
      0.13,
      8,
    );
    const stbdCurb = makeTaperedStrut(
      [RAMP_HALF_W - 0.14, RAMP_ENTRY_Y + 0.12, RAMP_Z0],
      [RAMP_HALF_W - 0.14, RAMP_LIP_Y + 0.12, RAMP_Z1],
      0.13,
      0.13,
      8,
    );
    const deckMat = createCadMaterial("ramp-deck", "#325158", { roughness: 0.72, metalness: 0.18 });
    const curbMat = createCadMaterial("ramp-curb", "#e59a38", { roughness: 0.48, metalness: 0.14 });
    return {
      deckGeo,
      portCurb,
      stbdCurb,
      deckMat,
      curbMat,
      colliderVertices: new Float32Array(LAUNCH_RAMP_VERTICES.flat()),
    };
  }, []);

  useEffect(
    () => () => {
      assets.deckGeo.dispose();
      assets.portCurb.dispose();
      assets.stbdCurb.dispose();
      assets.deckMat.dispose();
      assets.curbMat.dispose();
    },
    [assets],
  );

  return (
    <RigidBody type="fixed" colliders={false} name="launch-ramp">
      <ConvexHullCollider args={[assets.colliderVertices]} friction={0.08} restitution={0.05} />
      <Bvh firstHitOnly>
        <group>
          <mesh geometry={assets.deckGeo} material={assets.deckMat} castShadow receiveShadow />
          <mesh geometry={assets.portCurb} material={assets.curbMat} castShadow receiveShadow />
          <mesh geometry={assets.stbdCurb} material={assets.curbMat} castShadow receiveShadow />
        </group>
      </Bvh>
    </RigidBody>
  );
}
