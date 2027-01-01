import * as THREE from "three";
import { SolidGeometry } from "../../cad/solidRecorder.ts";

export type WheelPresetId = "steelie" | "rally" | "five-spoke" | "turbofan" | "beadlock" | "lunar-mesh";

export interface WheelPuckSpec {
    preset?: WheelPresetId;
    sides: number;
    radius: number;
    width: number;
    rimRatio: number;
    cullInnerBackface: boolean;
}

export const WHEEL_LIBRARY_PRESETS: { id: WheelPresetId; label: string }[] = [
    { id: "steelie", label: "Truck Steelie" },
    { id: "rally", label: "Rally Gravel" },
    { id: "five-spoke", label: "5-Spoke Alloy" },
    { id: "turbofan", label: "Aero Turbofan" },
    { id: "beadlock", label: "4x4 Beadlock" },
    { id: "lunar-mesh", label: "Woven Wire Mesh" },
];

export const DEFAULT_WHEEL_PUCK: WheelPuckSpec = {
    preset: "steelie",
    sides: 12,
    radius: 0.36,
    width: 0.24,
    rimRatio: 0.58,
    cullInnerBackface: false,
};

/**
 * A wheel as CAD solids: a tyre cylinder and the rim face inside it, axle along X. Ecctrl's wheel
 * is a ray or shape cast, so neither solid collides. The printed rim pattern is a texture, which a
 * CAD solid does not carry.
 */
export function buildWheelPuckSolids(spec: WheelPuckSpec, name: string): THREE.Group {
    const sides = Math.max(5, Math.min(24, Math.round(spec.sides)));
    const R = Math.max(0.05, spec.radius), W = Math.max(0.03, spec.width);
    const group = new THREE.Group();
    group.name = name;
    const solid = (label: string, radius: number, height: number, material: THREE.Material) => {
        const geometry = SolidGeometry.of({ kind: "cylinder", radiusTop: radius, radiusBottom: radius, height, segments: sides });
        geometry.rotateZ(Math.PI / 2);
        const mesh = new THREE.Mesh(geometry, material);
        mesh.name = `${name}_${label}`;
        mesh.userData.collider = false;
        return mesh;
    };
    group.add(solid("Tyre", R, W, new THREE.MeshStandardMaterial({ color: 0x1b1d21, roughness: 0.88, metalness: 0.05 })),
        solid("Rim", R * Math.min(0.92, Math.max(0.3, spec.rimRatio)), W + 0.004, new THREE.MeshStandardMaterial({ color: 0xaeb4bc, roughness: 0.45, metalness: 0.3 })));
    return group;
}
