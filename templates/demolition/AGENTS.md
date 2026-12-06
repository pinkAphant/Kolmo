# Kolmo — Agent Quickstart (`@pinkaphant/kolmo` `0.23.0+`)

## Core Rules
- **`[1, 1, 1]` SI Metres (`+Y` up, `+Z` forward):** Pass real `.glb` URLs or `KhrAssetBundle`s to `<Actor>`, `<Vehicle>`, `<Prop>`, and `<Toolgun>`, or normalize raw `.glb`s via `[Tab]` `<ToolgunStudio>` (`@pinkaphant/kolmo/gate`) and live R2 vaults (`@pinkaphant/kolmo/vault` / `@khr3/assets`). Never hardcode fake asset catalogs or non-unit `scale` props.
- **Frame Loop:** Zero `useState` in `useFrame`, zero `useBeforePhysicsStep` / `useAfterPhysicsStep` (read `world.timestep` inside `useFrame`), zero scene `<fog>`, and zero console brand names.
- **Verification:** Prove changes with `tsc --noEmit`, `vite build`, and live Rapier/glTF assertions rather than synthetic mock padding.
