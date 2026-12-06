# Kolmo Longline

Endless `+Z` procedural desert highway inspired by *The Long Drive*, built on `@pinkaphant/kolmo` and `@khr3/roads` ([`./src/highway.ts`](./src/highway.ts), [`./src/App.tsx`](./src/App.tsx)).

Streams `288 m` road splines and Rapier heightfield sectors infinitely along `+Z` with a bounded 9-chunk LRU cache, places periodic roadside gas stations (`gas-canopy-roof.glb`, `gas-pump-twin.glb`, `neon-petro-sign.glb`) with swap vehicles, and updates a `tabular-nums` top odometer (`000.0 km`) directly via DOM ref.

- **WASD** / **Arrows**: Walk or drive
- **Shift**: Sprint (on foot) / boost (vehicle)
- **Space**: Jump (on foot) / brake (vehicle)
- **C**: Brake
- **E** / **F**: Board or exit any vehicle
- **R**: Flip vehicle upright
- **V**: Toggle FPS / TPS camera
- **L**: Toggle vehicle headlights
- **N**: Cycle day / dusk / night sky
- **O** or **Drag & Drop `.glb`**: Auto-rig, spawn, and board any car `.glb`
- **T** / **Right-Click**: Spawn armed vehicle

```bash
npm create @pinkaphant/kolmo@latest my-longline -- --template longline
```
