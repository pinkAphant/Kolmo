import { useEffect, useMemo } from 'react';
import { useFrame, useThree } from '@react-three/fiber';

const SAMPLE_CAPACITY = 240;

type FlightRenderWindow = Window & {
  __khrFlightRenderTest?: {
    reset: () => void;
    snapshot: () => {
      samples: number;
      frameMs: { mean: number; p50: number; p95: number; max: number };
      drawCalls: { min: number; max: number; mean: number };
      triangles: { min: number; max: number; mean: number };
    };
  };
};

/** Development-only, allocation-free frame sampler. Statistics are computed on demand. */
export function FlightRenderDiagnostics() {
  const { gl } = useThree();
  const samples = useMemo(() => ({
    frameMs: new Float64Array(SAMPLE_CAPACITY),
    drawCalls: new Uint32Array(SAMPLE_CAPACITY),
    triangles: new Uint32Array(SAMPLE_CAPACITY),
    cursor: 0,
    count: 0,
  }), []);

  useFrame((_, deltaSeconds) => {
    const index = samples.cursor;
    samples.frameMs[index] = deltaSeconds * 1000;
    samples.drawCalls[index] = gl.info.render.calls;
    samples.triangles[index] = gl.info.render.triangles;
    samples.cursor = (index + 1) % SAMPLE_CAPACITY;
    samples.count = Math.min(samples.count + 1, SAMPLE_CAPACITY);
  });

  useEffect(() => {
    const testWindow = window as FlightRenderWindow;
    const api: NonNullable<FlightRenderWindow['__khrFlightRenderTest']> = {
      reset: () => {
        samples.cursor = 0;
        samples.count = 0;
      },
      snapshot: () => {
        const count = samples.count;
        if (count === 0) {
          return {
            samples: 0,
            frameMs: { mean: 0, p50: 0, p95: 0, max: 0 },
            drawCalls: { min: 0, max: 0, mean: 0 },
            triangles: { min: 0, max: 0, mean: 0 },
          };
        }
        const times = Array.from(samples.frameMs.subarray(0, count)).sort((a, b) => a - b);
        let frameTotal = 0, drawTotal = 0, triangleTotal = 0;
        let minDrawCalls = Infinity, maxDrawCalls = 0, minTriangles = Infinity, maxTriangles = 0;
        for (let index = 0; index < count; index++) {
          const draws = samples.drawCalls[index];
          const triangles = samples.triangles[index];
          frameTotal += samples.frameMs[index];
          drawTotal += draws;
          triangleTotal += triangles;
          minDrawCalls = Math.min(minDrawCalls, draws);
          maxDrawCalls = Math.max(maxDrawCalls, draws);
          minTriangles = Math.min(minTriangles, triangles);
          maxTriangles = Math.max(maxTriangles, triangles);
        }
        return {
          samples: count,
          frameMs: {
            mean: frameTotal / count,
            p50: times[Math.floor((count - 1) * 0.5)],
            p95: times[Math.floor((count - 1) * 0.95)],
            max: times[count - 1],
          },
          drawCalls: { min: minDrawCalls, max: maxDrawCalls, mean: drawTotal / count },
          triangles: { min: minTriangles, max: maxTriangles, mean: triangleTotal / count },
        };
      },
    };
    testWindow.__khrFlightRenderTest = api;
    return () => {
      if (testWindow.__khrFlightRenderTest === api) delete testWindow.__khrFlightRenderTest;
    };
  }, [samples]);

  return null;
}
