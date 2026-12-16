/**
 * Detects software WebGL rasterizers (SwiftShader, llvmpipe, softpipe, WARP) once per session
 * from the unmasked WebGL2 renderer string so rendering cost (pixel ratio, antialiasing, shadow maps)
 * adapts automatically without changing scene content, layout, or physics.
 */
export const IS_SOFTWARE_GL: boolean = (() => {
  if (typeof document === 'undefined') return false;
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return false;
  }
})();
