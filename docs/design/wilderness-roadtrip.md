# Wilderness Roadtrip — game design draft

## Pitch

Players share a quiet, persistent world. They begin at a player-built gathering place, cross a bridge out of the settled area, and drive into the wilderness together. Along the way they stop at strange places, collect useful materials, repair their ride and build new places to meet. Home can become a bug disco.

The reference points are [Rust by Facepunch](https://facepunch.com/games/rust) for shared survival, building and a living server, and [The Long Drive](https://store.steampowered.com/app/1017180/The_Long_Drive/) for the open road, vehicle upkeep and unhurried discovery. This draft proposes cooperative play with PvP disabled. The references inform the experience, without requiring their full feature sets.

## First playable journey

1. Players arrive at a settlement. They can walk around, meet at the disco, choose supplies and board a vehicle.
2. The group drives across a visible, traversable bridge. The bridge marks the transition from settlement to wilderness.
3. A continuous road leads through changing terrain to a roadside stop. Players can leave the car, inspect the area and carry supplies back.
4. A vehicle needs fuel or a simple repair. Players cooperate to get moving again. Offer clear feedback and accessible interactions.
5. The group reaches a clearing, places lights and insect-themed decorations, and starts a shared music/light sequence.
6. Players leave and rejoin. Their placed objects, vehicle condition and journey progress remain.

The first route should be short enough to play in one sitting. No countdown is required. A player can wander, build or ride along. Insect theming is an initial interpretation of “bug disco”; the theme can change without changing the systems.

## Design pillars

- **The journey matters.** A road is a connected route through recognizable landmarks. The bridge is a physical crossing with collision and vehicle clearance.
- **People make the world.** Building and decorating produce persistent shared objects. Players can contribute simultaneously.
- **Vehicles are tangible.** Board, drive, stop and exit with existing vehicle physics. Fuel and repair are proposed gameplay state.
- **Cooperation by default.** No player damage or hostile player interactions. Keep building permissions explicit and allow owners to share editing rights.
- **Discovery has texture.** Roadside structures, odd lights, insects and ambient sound give places identity. Seeded placement keeps a world reproducible.

## Technology and ownership

Use the repository's current implementations and installed package versions as the baseline. The following is a proposed integration plan.

| Owner | Responsibility |
| --- | --- |
| Koota ECS | Gameplay entities, stable IDs, player sessions, possession, inventory, fuel, repair state, shared disco state and journey progress. Use traits and queries for systems. |
| Rapier | Rigid bodies, contacts, colliders and joints. Read physical state after stepping. Collider density determines mass. |
| ecctrl | Character movement, vehicle controls, camera and input. Bind existing controls directly. |
| React Three Fiber / pmndrs | Scene lifecycle, rendering, frame subscriptions and presentation. Keep high-frequency updates in refs and systems. |
| Kolmo | World composition, asset bundles, interactions, persistence integration and gameplay rules. |
| PartyServer / Durable Objects | Shared room authority and durable command storage. Extend the existing room protocol for game commands as needed. |

Existing starting points include `src/worldRecipe.ts`, `src/worldEdits.ts`, `src/Terrain.tsx`, `src/Actor.tsx`, `src/Vehicle.tsx`, `src/ecs/`, `src/net/` and the CAD domain compilers. The current game document schema references a scene and spawn plus behavior configuration. A host must supply the play context. The exact runtime composition and world-generation entry points need verification against the current checkout and installed dependencies.

## Proposed state and flow

Use existing actor, vehicle, transform, velocity and session traits where applicable. Add narrowly scoped traits for inventory, fuel, repairable condition, build ownership and disco playback. Assign stable IDs to persistent entities. Keep render objects and Rapier handles out of serialized snapshots.

Input flows through ecctrl to Rapier. A single physics owner steps the world. Post-step systems synchronize transforms and telemetry into Koota. Interaction systems validate requests against distance, permissions and current state. Presentation reads the resulting state and updates meshes, sound and HUD. Pause and slow motion must use the same clock.

For multiplayer, send intent with an operation ID and target ID. The room validates permissions and preconditions, commits accepted durable changes and broadcasts the result. Clients deduplicate operations and reconcile on reconnect. Define ownership for live vehicle simulation explicitly before enabling shared driving. Start with one pilot per vehicle and server-validated possession. Persist durable state and restore it by stable ID.

## World generation

Use the existing highway/coastal recipe vocabulary. The installed @khr3/world exposes makeTerrain, height and sampleRapierHeightfield. @khr3/roads exposes connectRoad, branchSpan and connectBranch. These provide terrain and road primitives; the checkout’s WorldRecipeSchema defines configuration. Verify orchestration before claiming a complete world generator. Derive settlement, bridge, road and wilderness placements from the seed and stable coordinates. Use the existing terrain, road and building facilities where supported. Sample terrain for placement, test bridge approaches and avoid overlapping structures. Stream nearby regions and retain edits by ID when regions unload.

An initial test route can include a settlement, bridge, continuous road, roadside stops and a buildable clearing. These are examples of a larger generated world. Landmarks are authored templates with seeded variation. Save the recipe and edits separately.

## Implementation sequence

### 1. Establish the playable host
Compose the current play context, R3F canvas, one physics owner, Koota world, actor, vehicle and input. Verify installed declarations and current exports. Run typecheck, library build and site build. Demonstrate walking, boarding, driving and exiting in the actual browser.

### 2. Generate the route
Connect the verified world generator to the scene. Build the bridge and approaches with colliders, then add road and landmarks. Test the same seed twice and compare IDs and placement. Drive the entire route without falling through or getting stuck.

### 3. Add cooperative interactions
Implement pickup, inventory, fuel and repair as Koota systems. Expose interaction prompts and clear rejection feedback. Verify two players cannot collect the same item twice and only the pilot controls the vehicle.

### 4. Build the disco
Use existing building and prop bundles. Add placement preview, valid placement checks, ownership and shared light/music state. Save placed entities. Verify two clients see the same layout and playback state after reconnect.

### 5. Persist and test the room
Extend the room command schema and storage for the new durable state. Restore world recipe, edits, placed objects and vehicle condition. Test duplicate commands, disconnect during placement, reconnect and server restart.

### 6. Profile shared sessions
Test concurrent clients across the same route, including the five-online example and higher loads. Measure frame time, memory, network traffic and streaming stalls on documented hardware. Tune based on measurements. Confirm keyboard, gamepad and touch interaction where supported. Check audio controls and reduced flashing options for the disco.

## Acceptance criteria

- A reproducible seed produces a navigable bridge-to-wilderness route.
- Clients can meet, travel and build without enabling PvP. Five online is one example of a quiet server, with no fixed design cap.
- A real vehicle can be boarded, driven across the bridge, stopped, repaired and exited.
- Shared placement and disco state converge across clients after reconnect.
- Unloading and revisiting a region preserves its edits.
- A saved room restores durable state after restart.
- Browser playtesting covers the actual journey in addition to automated checks.

## Scope and open decisions

Use an initial route as an integration test. Preserve the full range of supported vehicles, world features and building tools in the design. Set capacity through measurement and deployment constraints. The proposed fuel economy, shared building permissions, world size and vehicle authority model require implementation decisions. Validate world kernel capabilities and multiplayer persistence against the current checkout before claiming support. No complete playtest has been performed for this draft.

## Research and implementation notes

- [Facepunch’s Rust overview](https://facepunch.com/games/rust) identifies building and resource gathering as core activities. The proposed design draws on those activities while keeping player conflict disabled.
- [The Long Drive’s store description](https://store.steampowered.com/app/1017180/The_Long_Drive/) describes a generated desert road trip with vehicle maintenance and survival elements. The proposed bridge provides a deliberate starting landmark before the open journey.
- [Koota](https://github.com/pmndrs/koota) provides worlds, traits and queries for real-time state. Use the existing Kolmo ECS traits and actions first, and add gameplay traits only where needed.
- [R3F performance guidance](https://r3f.docs.pmnd.rs/advanced/pitfalls) recommends reusing assets and mutating frame-driven values. Keep high-frequency simulation out of React state updates.

The earlier conversations “Kolmo implementation plan” and “Review Kolmo generation handoff” emphasize direct integration with the selected stack and testing the actual playable application. The active build-check conversation reports work on vehicle input and collider density. Its edits may still be in progress, so recheck the installed APIs and current diff before implementing. The conversation review used available excerpts and does not establish that every historical change remains in the checkout.

## First implementation task

Build a single end-to-end route in the existing host. Start by locating the installed world-generation entry points and verifying the current vehicle and play-context integration. Reuse the existing code wherever it already satisfies the journey. Add only the missing bridge placement, route validation and gameplay state. Demonstrate a player crossing the bridge in a real vehicle, stopping at a roadside location and placing a light. Then extend that slice to shared room state and the disco. Record actual browser results alongside automated checks.

## Building design research

Facepunch’s [Building Plan](https://wiki.facepunch.com/rust/item/building.planner) exposes a selection of building options through the held tool. Its [building privilege and upkeep](https://wiki.facepunch.com/rust/The_Tool_Cupboard) system combines local authorization with maintenance. For this PvE world, propose explicit shared building permissions and optional upkeep rules, with permissions visible before placement. The choice of whether to enable upkeep belongs to the room configuration.

[Valheim’s building documentation](https://valheim.weirdgloop.org/w/Building) describes structural support and visible support feedback. Kolmo already has an exact placement and support kernel in @khr3/c12. Surface its actual rejection reason in the preview. A support visualization can show the connected foundation and dependent pieces. Any additional load or material simulation needs its own specification and tests.

[Satisfactory’s Build Gun](https://satisfactory.wiki.gg/wiki/Build_Gun) supports multi-placement and dismantling. Its [controls](https://satisfactory.wiki.gg/wiki/Keybindings) include copying a targeted building. These are useful directions for making long bridges, roadside shelters and large gathering spaces practical. Preview each batch, validate every piece in sequence and commit the batch atomically. Copy a piece’s kind and orientation while checking placement at the new location.

Facepunch’s [electrical switch](https://wiki.facepunch.com/rust/item/electric.switch) documents separate power and control connections. Use that distinction when designing the disco’s lights, speakers and switches. Kolmo’s existing wire rules already represent switch events, power actions and zone entry. A full electrical network with power budgets is a separate proposed system.

### Mapping to the checkout

| Player action | Existing code | Integration work |
| --- | --- | --- |
| Choose a structural piece | @khr3/c12 PIECE_KINDS; Toolgun C12 mode | Expose foundations, streets, walls, doorways, leaves, floors, roofs and stairs in the building UI. |
| Aim and rotate | snapToolgunC12Placement in src/buildings/placement.ts | Display the exact candidate and rejection reason from canPlaceWithIndex. Toolgun already computes snapped placement. |
| Place a piece | createPlacementIndex, addPieceToPlacementIndex, canPlaceWithIndex | Validate against the current room state before committing. Check reach and permission on the server. |
| Render and walk on it | C12SinglePiece and Settlement in src/Settlement.tsx | Restore pieces from room snapshots and batch static geometry. Preserve physical hinged doors. |
| Remove a piece | C12 support functions and room c12:remove | Resolve dependent support before removal and show affected pieces. Validate permissions on the room server. |
| Share a structure | src/net/protocol.ts, roomClient.ts and roomServer.ts | Existing c12:place/remove commands persist and broadcast. Add authoritative placement validation and ownership checks. |
| Connect a disco | WireRuleSchema and evaluateWireRules in src/authoring/index.ts | Bind switch events and set_power actions to lights and playback. Persist rules and current power state. |
| Build repeatedly | Existing exact placement index | Add a batch preview and transactional batch command with deterministic ordering and a clear rejection result. |

### Persistence details

The current room protocol stores C12 piece positions as floating-point metres and yaw as integer steps. C12 also supplies poseToJSON and poseFromJSON for exact coordinates. For structures using 30-degree rotations, preserve exact poses in the durable representation. Define a migration and round-trip test before changing the existing protocol. Rebuild the placement index from authoritative pieces on join. Verify adjacent clients proposing the same occupied socket cannot both succeed.

### Building playtest

Build a multi-storey gathering hall with stairs, a doorway and a roof. Walk through the door, climb the stairs, place lights and connect a switch. Extend a platform with batch placement. Attempt an unsupported placement and inspect the reason. Remove a supporting piece and verify the dependency result. Rejoin from another client and restart the room. Check geometry, permissions, power state and collision against the saved structure.
