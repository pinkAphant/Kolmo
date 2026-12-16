import { useEffect, useMemo } from 'react';
import * as THREE from 'three';
import { useMeleeStore } from '../store/useMeleeStore';
import { buildMeleeWeapon, countObjectTriangles } from '../../../../src/blades/buildMeleeWeapon.ts';
import { disposeObjectTree } from '../../../../src/blades/geometryUtils.ts';
import { validateMeleeSiBounds } from '../import/assetTools';

export function KolmoWeaponMesh() {
  const params = useMeleeStore((state) => state.params);
  const primaryHand = useMeleeStore((state) => state.primaryHand);
  const offHand = useMeleeStore((state) => state.offHand);
  const showWireframe = useMeleeStore((state) => state.showWireframe);
  const setTriangleCount = useMeleeStore((state) => state.setTriangleCount);
  const setSiBoundsMessage = useMeleeStore((state) => state.setSiBoundsMessage);
  const weapon = useMemo(() => buildMeleeWeapon(params, primaryHand, offHand), [params]);

  useEffect(() => {
    setTriangleCount(countObjectTriangles(weapon));
    setSiBoundsMessage(validateMeleeSiBounds(weapon, 0.15, 2.2).message);
    return () => disposeObjectTree(weapon);
  }, [weapon, setTriangleCount, setSiBoundsMessage]);

  useEffect(() => {
    weapon.getObjectByName('Socket_Grip_R')?.position.set(...primaryHand.palm);
    weapon.getObjectByName('Socket_Grip_Offhand_L')?.position.set(...offHand.palm);
    for (const [label, hand] of [['Primary', primaryHand], ['Secondary', offHand]] as const) {
      weapon.getObjectByName(`IK_Palm_${label}`)?.position.set(...hand.palm);
      for (const [finger, position] of Object.entries(hand.fingers)) {
        const name = finger[0].toUpperCase() + finger.slice(1);
        weapon.getObjectByName(`IK_${name}_${label}`)?.position.set(...position as [number, number, number]);
      }
    }
  }, [weapon, primaryHand, offHand]);

  useEffect(() => {
    weapon.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      materials.forEach((material) => {
        if ('wireframe' in material) (material as THREE.MeshStandardMaterial).wireframe = showWireframe;
      });
    });
  }, [weapon, showWireframe]);

  return <primitive object={weapon} />;
}
