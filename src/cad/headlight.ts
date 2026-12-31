import * as THREE from "three";
export function makeHeadlight(name: string): THREE.SpotLight {
    const light = new THREE.SpotLight(0xfff6e5, 2400, 75, 0.255, 0.68, 2);
    light.name = name;
    light.userData.kolmoHeadlight = true;
    light.userData.kolmoBeamCandela = light.intensity;
    light.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, -0.035, 1).normalize());
    light.target.name = `${name}_Target`;
    light.target.position.set(0, 0, -1);
    light.add(light.target);
    return light;
}
