# Kolmo Longline

Endless `+Z` procedural desert highway built on `@pinkaphant/kolmo`, `@khr3/roads`, and `@khr3/c12` ([`./src/highway.ts`](./src/highway.ts), [`./src/App.tsx`](./src/App.tsx)).

Streams `288 m` road splines and Rapier heightfield sectors infinitely along `+Z` with a bounded 9-chunk LRU cache, places periodic `@khr3/c12` roadside diner stations with 4 precompiled procedural swap vehicles (`4-Door Sedan`, `Crew Cab Pickup`, `Trail 4-Door SUV`, `Service Minivan`), starts in the `Group B Rally` driver's seat, and updates a `tabular-nums` top odometer (`000.0 km`) directly via DOM ref.

- **WASD** / **Arrows**: Walk or drive
- **Shift**: Sprint (on foot) / boost (vehicle)
- **Space**: Jump (on foot) / brake (vehicle)
- **C**: Brake
- **E** / **F**: Board or exit any vehicle
- **R**: Recover active vehicle back onto the highway centerline
- **V**: Toggle FPS / TPS camera
- **L**: Toggle vehicle headlights
- **N**: Cycle day / dusk / night sky
- **1** / **2** / **0**: Equip Toolgun / Firearm / Holster
- **Tab**: Open `<ToolgunStudio>` · **O** or **Drag & Drop `.glb`**: Import & spawn `.glb`

```bash
npx create-kolmo@latest my-longline --template longline
```
