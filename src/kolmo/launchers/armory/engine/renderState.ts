import * as THREE from 'three';

export function renderScopeFrame(
  gl: THREE.WebGLRenderer,
  scene: THREE.Scene,
  camera: THREE.Camera,
  target: THREE.WebGLRenderTarget,
  ocular: THREE.Object3D,
  hud: THREE.Object3D | null
): void {
  const previousOcularVisibility = ocular.visible;
  const previousHudVisibility = hud?.visible ?? false;
  const previousTarget = gl.getRenderTarget();
  try {
    ocular.visible = false;
    if (hud) hud.visible = false;
    gl.setRenderTarget(target);
    gl.clear();
    gl.render(scene, camera);
  } finally {
    gl.setRenderTarget(previousTarget);
    ocular.visible = previousOcularVisibility;
    if (hud) hud.visible = previousHudVisibility;
  }
}
