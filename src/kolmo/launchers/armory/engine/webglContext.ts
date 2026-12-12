export function bindWebGLContextListeners(
  canvas: HTMLCanvasElement,
  onChange: (lost: boolean) => void
): () => void {
  const onLost = (event: Event): void => {
    event.preventDefault();
    onChange(true);
  };
  const onRestored = (): void => onChange(false);
  canvas.addEventListener('webglcontextlost', onLost, false);
  canvas.addEventListener('webglcontextrestored', onRestored, false);
  return () => {
    canvas.removeEventListener('webglcontextlost', onLost, false);
    canvas.removeEventListener('webglcontextrestored', onRestored, false);
  };
}
