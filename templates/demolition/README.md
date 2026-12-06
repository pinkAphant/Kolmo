# Kolmo Demolition Derby

Full-contact `128 m` sunken concave KHR demolition derby bowl powered by `@pinkaphant/kolmo` and `@pinkaphant/kolmo/cars` ([`./src/App.tsx`](./src/App.tsx)).

Compiles 6 `uint32` Kolmogorov car genomes (`compileKolmogorovCarBundle`) with `6DOF` twin rocket boosters and 6 `KHR_physics_rigid_bodies` breakaway panels (`door_fl`, `door_fr`, `hood`, `rear_gate`, `bumper_front`, `bumper_rear`). Steps 5 deterministic AI brawlers (`stepDerbyAutopilot`) inside `useFrame (world.timestep)` and routes collision impulses into `applyImpactImpulse` so panels unlatch, swing, and shear off into arena debris.

- **WASD** / **Arrows**: Drive
- **Shift**: Fire `6DOF` rocket boosters
- **C** / **Space**: Brake
- **E** / **F**: Exit or board any vehicle in the bowl
- **R**: Flip piloted car upright (or deals a fresh bout when on foot)
- **B** / **NEW BOUT**: Deal a new seeded 6-car bout
- **V**: Toggle FPS / TPS camera · **L**: Toggle headlights · **N**: Cycle sky

```bash
npm create @pinkaphant/kolmo@latest my-derby -- --template demolition
```
