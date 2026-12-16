export function bindWebGLContextLoss(canvas: HTMLCanvasElement): () => void {
  const onLost = (event: Event): void => event.preventDefault();
  canvas.addEventListener('webglcontextlost', onLost, false);
  return () => canvas.removeEventListener('webglcontextlost', onLost, false);
}
