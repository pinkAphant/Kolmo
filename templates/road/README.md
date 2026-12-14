# Kolmo Driving Sandbox (Mile High Speedway + 86 R2 Cars + BoxCar 3D Evolution)

Closed `@khr3/roads` Mile High Speedway loop (`<RoadRibbon>`), cyclotomic `@khr3/c12` paddock village (`<Settlement>`), 86 tagged Cloudflare R2 cars (`@pinkaphant/kolmo/vault`), 4-byte BoxCar 3D Evolution + 1-byte `CurveLUT` tuner (`@pinkaphant/kolmo/cars`), UIKit + `@preact/signals-core` `<Hud>`, W3C WebMCP (`navigator.modelContext`), and MCP App studio (`ui://kolmo/studio.html` via `.mcp.json` / `npm run mcp`) ([`./src/App.tsx`](./src/App.tsx)).

- **WASD** / **Arrows**: Move or drive
- **Space**: Jump (on foot) / brake (vehicle)
- **C**: Brake
- **Shift**: Sprint (on foot) / boost (vehicle)
- **E** / **F**: Board or exit vehicle
- **R**: Flip vehicle upright
- **V**: Toggle FPS / TPS camera
- **L**: Toggle vehicle headlights
- **N**: Cycle day / dusk / night sky
- **T** / **Right-Click**: Spawn armed vehicle
- **Left click** (pointer locked, while driving) / **FIRE**: Shoot shoulder junk. Cars stay clean until a real crash.

```bash
npm run dev
# In another terminal (or via .mcp.json):
npm run mcp
```
