import 'three-mesh-bvh'

declare module 'three-mesh-bvh' {
  /** 0.8.3 reads `options.indirect` at runtime (keeps the index buffer order) but omits it from its typings. */
  interface MeshBVHOptions {
    indirect?: boolean
  }
}
