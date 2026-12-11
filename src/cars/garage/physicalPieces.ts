import * as THREE from 'three'

/** Meshes a body owns, stopping at nested bodies. Hull panels win, so cab trim stays non-solid. */
export function ownedPieceMeshes(body: THREE.Object3D, isOtherBody: (o: THREE.Object3D) => boolean) {
  const owned: THREE.Mesh[] = []
  const walk = (o: THREE.Object3D) => {
    if (o !== body && isOtherBody(o)) return
    if (o instanceof THREE.Mesh) owned.push(o)
    o.children.forEach(walk)
  }
  walk(body)
  const panels = owned.filter((m) => m.userData.hullPanel !== undefined)
  return panels.length ? panels : owned
}
