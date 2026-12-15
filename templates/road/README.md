# Kolmo Road (Mile High Speedway)

Closed `@khr3/roads` Mile High Speedway loop (`<RoadRibbon>`), cyclotomic `@khr3/c12` paddock village (`<Settlement>`), 4 procedural Kolmogorov vehicles (`Group B Rally`, `Drift Coupe`, `4-Door Sedan`, `Baja Trophy Pickup`), optional AI race pursuit, `<Toolgun>` + `<Firearm>`, `@react-three/uikit` + `@preact/signals-core` `<Hud>`, `<Radar>`, W3C WebMCP (`navigator.modelContext`), and MCP App studio (`ui://kolmo/studio.html` via `.mcp.json` / `npm run mcp`) ([`./src/App.tsx`](./src/App.tsx)).

- **WASD** / **Arrows**: Move or drive
- **Space**: Jump (on foot) / brake (vehicle)
- **C**: Brake
- **Shift**: Sprint (on foot) / boost (vehicle)
- **E** / **F**: Board or exit vehicle
- **R**: Reset active car back to its starting grid slot
- **V**: Toggle FPS / TPS camera
- **L**: Toggle vehicle headlights
- **N**: Cycle day / dusk / night sky
- **1** / **2** / **0**: Equip Toolgun / Firearm / Holster
- **Tab**: Open `<ToolgunStudio>` (catalog, wheel tool, `.glb` Asset Gate)
- **O** or **Drag & Drop `.glb`**: Auto-rig and spawn any `.glb` asset

## Share a building layout

In Studio, open **Build & World → Shared C12 Layout** to add, move, rotate, or remove building modules in the running game. Download the layout as JSON to hand it off, or choose **Replace Layout from JSON** to load a collaborator's layout. The layout covers the modules listed in this editor.

Agents can call `place_c12_module`, `get_c12_layout`, and `load_c12_layout` while the game is open. Pass the document from `get_c12_layout` as the `layout` argument to `load_c12_layout`. Scripts can validate the same JSON with `C12LayoutSchema` from `@pinkaphant/kolmo/authoring`.

```bash
npm run dev
# In another terminal (or via .mcp.json):
npm run mcp
```
