# Kolmo Evolution Gauntlet

4-byte `uint32` BoxCar3D KHR evolutionary gauntlet built on `@pinkaphant/kolmo/cars`, `@khr3/core`, and `@khr3/roads` ([`./src/App.tsx`](./src/App.tsx)).

Compiles 8 simultaneous `0xXXXXXXXX` car genomes (`compileKolmogorovCarBundle`) with full-contact chassis/panel physics, steps deterministic spline-tracking pilots inside `useFrame (world.timestep)`, breeds elites + tournament crossovers (`breedNextGeneration`, `computeGauntletFitness`), tracks the leader or selected car with `maath/easing` `damp3`, and exports any genome directly to a Khronos glTF 2.0 `.glb` (`exportKolmogorovCarGlb`).

- **Space**: Pause / resume simulation
- **1** / **2** / **4**: Set `1x`, `2x`, or `4x` physics time scale
- **Click any `#1..#8` genome row**: Lock camera & inspect `describeKolmogorovGene` spec
- **INJECT HEX**: Splice any `0x00000000..0xFFFFFFFF` gene into the active slot
- **EXPORT .GLB**: Download a spec-valid `KHR_physics_rigid_bodies` + `OMI_vehicle_*` `.glb`

```bash
npm create @pinkaphant/kolmo@latest my-evolution -- --template evolution
```
