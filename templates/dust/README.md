# Dust (Coastal Island)

Coastal island sandbox mounting `@pinkaphant/kolmo`'s `<Water />` Gerstner ocean, a `@khr3/c12` marine coastal outpost (`<Settlement skinTheme="marine">`) + `@khr3/roads` spur registered in `<Radar>`, buoyant surf and trail `<BreakableJunk>` salvage targets, a surface-tangent (`computeSurfaceSpawnPose`) buoyant `Baja Trophy 4x4` (`defaultPiloted`), `<Toolgun>`, `<Firearm>`, and `<Game dropSpawn>` ([`./src/App.tsx`](./src/App.tsx)).

- **WASD** / **Arrows**: Walk or drive
- **Shift**: Sprint (on foot) / boost (vehicle)
- **Space**: Jump (on foot) / brake (vehicle)
- **C**: Brake
- **E** / **F**: Board or exit the Baja Trophy 4x4
- **R**: Reset vehicle back to the coastal spur
- **V**: Toggle FPS / TPS camera
- **L**: Toggle vehicle headlights
- **N**: Cycle day / dusk / night sky
- **1** / **2** / **0**: Equip Toolgun / Firearm / Holster
- **Tab**: Open `<ToolgunStudio>` · **O** or **Drag & Drop `.glb`**: Import & spawn `.glb`

```bash
npx create-kolmo@latest my-dust --template dust
```
