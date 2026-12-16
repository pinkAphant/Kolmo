import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { useMeleeStore } from '../store/useMeleeStore';
import { buildAttachmentSockets, buildReplacementGrip, countObjectTriangles } from '../../../../src/blades/buildMeleeWeapon.ts';
import { disposeObjectTree } from '../../../../src/blades/geometryUtils.ts';

function setWireframe(root: THREE.Object3D, enabled: boolean): void {
  root.traverse((object) => {
    if (!(object instanceof THREE.Mesh)) return;
    const materials = Array.isArray(object.material) ? object.material : [object.material];
    materials.forEach((material) => {
      if ('wireframe' in material) (material as THREE.MeshStandardMaterial).wireframe = enabled;
    });
  });
}

export function GlbWeaponMesh() {
  const glb = useMeleeStore((state) => state.glb);
  const scene = useMeleeStore((state) => state.glbScene);
  const params = useMeleeStore((state) => state.params);
  const primaryHand = useMeleeStore((state) => state.primaryHand);
  const offHand = useMeleeStore((state) => state.offHand);
  const showWireframe = useMeleeStore((state) => state.showWireframe);
  const setTriangleCount = useMeleeStore((state) => state.setTriangleCount);
  const hasReplacementGrip = glb.replaceHilt || glb.parts.some((part) => part.isGrip);
  const replacement = useMemo(
    () => (hasReplacementGrip ? buildReplacementGrip(params, glb.includeGuard) : null),
    [hasReplacementGrip, params, glb.includeGuard],
  );
  const sockets = useMemo(() => buildAttachmentSockets(primaryHand, offHand), [primaryHand, offHand]);

  useEffect(() => {
    if (!scene) return;
    let visible = 0;
    scene.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      let current: THREE.Object3D | null = object;
      while (current) {
        if (!current.visible) return;
        current = current.parent;
      }
      visible += countObjectTriangles(object);
    });
    setTriangleCount(visible + (replacement ? countObjectTriangles(replacement) : 0));
  }, [scene, glb.parts, replacement, setTriangleCount]);

  useEffect(() => {
    if (!replacement) return;
    return () => disposeObjectTree(replacement);
  }, [replacement]);

  useEffect(() => {
    if (scene) setWireframe(scene, showWireframe);
    if (replacement) setWireframe(replacement, showWireframe);
  }, [scene, replacement, showWireframe]);

  if (!scene) return null;
  const rotation: [number, number, number] = [
    THREE.MathUtils.degToRad(glb.rotationDeg[0]),
    THREE.MathUtils.degToRad(glb.rotationDeg[1]),
    THREE.MathUtils.degToRad(glb.rotationDeg[2]),
  ];

  return (
    <>
      <group name="imported_glb_root" position={glb.offset} rotation={rotation} scale={glb.scale}>
        <primitive object={scene} />
      </group>
      {replacement && <primitive object={replacement} />}
      <primitive object={sockets} />
    </>
  );
}
