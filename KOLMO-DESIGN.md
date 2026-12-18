# KOLMO
## Engine design specification & engineering handoff
Revision 1 • 17 December 2026

### 1. Mission
Kolmo is a browser-native, data-driven game engine and live authoring environment built on PMNDRS. Its motivating experience combines Rust's small-community survival sandbox, Vice City's urban geography, Garry's Mod's composability, SimCity's zoning and The Long Drive's expeditions. It is not a hardcoded game. The author supplies content; the engine supplies reusable capabilities. Adding a car, character or building must be a data operation, not a source-code operation.

**Status:** The author reports existing parametric makers, 3D vehicle evolution, terrain, roads, zoning, C12 construction and approximately 3,000 CubicWave assets. Deployed integration is reportedly unstable. This document defines intended behavior, not verified repository status. Inspect actual code before claiming any feature works. Preserve existing implementations where correct.

### 2. Ownership and stack
| System | Responsibility |
|---|---|
| Three.js | Rendering, scene objects, GLB loading/export |
| React Three Fiber | React integration and scene lifecycle |
| Rapier / @react-three/rapier | Rigid bodies, colliders, joints, simulation |
| ecctrl2 | Character locomotion and shape-cast wheel vehicle control |
| KHR3 | glTF KHR physics ingestion and runtime integration |
| Koota ECS | Runtime entities, traits, queries and gameplay systems |
| Kolmo | World generation, authoring, gameplay, possession, persistence and integration |
| CubicWave | External asset manufacturing, not a runtime dependency |
| PartyServer / PartySocket | Multiplayer coordination and transport |
| Durable Objects / SQLite / R2 | Durable world metadata, edits and binary assets |

Use the selected stack directly. No replacement physics engine, competing transform writer, redundant wrapper, per-asset React implementation, or gratuitous repository restructuring. One physical body has one authoritative simulation owner. Preserve Git history and published package compatibility where practical; do not rewrite history to repair implementation errors.

### 3. Product shell
The main menu overlays a fullscreen live R3F scene, inspired by Rust's environmental presentation. A compact left navigation on desktop and safe-area-aware mobile layout expose two primary modes: **World** and **Workshop**. World offers Continue, New World, Join Friends and Saved Worlds. Workshop offers Library, Import and Create, with the existing specialist makers accessible from Create. Settings are shared. Keep the current world and unfinished authoring state when switching modes; suspend unnecessary simulation and rendering work. Workshop is a workspace, not a separate engine.

### 4. Asset lifecycle and gate
Source GLB (local file, cloud or CubicWave) OR native maker output → Asset Gate → personal Workshop Library → world instance → playable runtime.

Every admitted asset passes the applicable gate checks. Arbitrary unvalidated GLBs do not enter gameplay directly. The gate inspects hierarchy, geometry, materials, dimensions, finite transforms, asset category, units and Z+ forward orientation; offers preview and correction, including 0°/180° orientation correction when appropriate; validates physics extensions, skeletons, animations, controller configuration and attachment bindings according to category. Preserve skinning, animations and unknown supported metadata during round trips. Report invalid or unsupported data explicitly; do not silently substitute primitive geometry. The library may legitimately be empty. No mandatory sample assets or external asset searches are needed to implement the importer.

Use SI units at runtime; CAD may expose millimeters. Normalize transforms consistently across render meshes, colliders, joints and attachment anchors. Do not blindly bake skinned transforms. Asset gate output is a real exportable GLB plus library metadata. Reimport must recover its functional properties.

### 5. Asset and world data contracts
GLB carries geometry, materials, standard glTF skeletons/animation, KHR physics extensions and controller configuration. Proposed convention: root-node `extras.ecctrl`, exposed by Three.js as `userData.ecctrl`. ecctrl2 owns its versioned serializable schema and exports the types; verify actual API before defining fields. KHR3 remains independent of ecctrl-specific tuning. Do not invent a KHR extension or duplicate standard physics metadata. The library owns stable asset IDs, revisions, category, thumbnails and storage references. World instances reference a specific asset revision and carry placement, assembly relationships, inventory, damage and other mutable instance state. Saving a modified instance to Library creates or updates an asset explicitly, without silently changing every existing instance. R2 stores GLBs and large binary snapshots; cache by revision/hash.

### 6. Workshop and CAD makers
Retain specialist makers in one cohesive application, with domain boundaries intact. Garage, aircraft, helicopters, drones, jetpacks, marine, characters/clothing, equipment, architecture and other existing makers produce compatible assets. Do not collapse all domain logic into one file or split repositories merely for aesthetic reasons. Each maker has a shared viewport-first shell: Back, asset name, undo/redo, Save GLB; compact select/move/rotate/scale/edit tools; contextual inspector; layers/snap/measure controls; test action. Keep positions consistent. Show meaningful labels and units, hide unrelated controls, expose advanced properties on demand. Desktop inspector docks right; mobile inspector collapses into a bottom sheet. Direct manipulation plus precise numerical entry. CAD touch: select/orbit by context, two-finger pan/pinch, explicit manipulation handles; no conflict with gameplay touch.

### 7. Tool Gun and live editing
Tool Gun is the in-world entry point to the same authoring operations and editor chrome used by Workshop. Quick actions (pick up, attach, detach, move, snap) do not require fullscreen UI. Expanded Tool Gun releases mouse capture or opens fullscreen touch editor and selects the actual world instance. Closing restores gameplay controls. Workshop edits a library draft; Tool Gun edits a world instance. Both share selection, constraints, undoable commands and validation. Save to Library is explicit. Edits must be transactional and preserve ownership/permissions in multiplayer. Editing a physical assembly can temporarily constrain or suspend its dynamics; committing changes rebuilds affected physical data safely before resuming. Do not leave duplicate colliders or competing controllers.

### 8. Garage: parametric coachbuilding
Existing archetypes reported: regular and extended-cab pickups, two-/four-door cars, hatchbacks, trunk sedans, sliding-door minivans and SUVs. These are geometry generators, not vehicle runtimes. Model a continuous body envelope, like a clear sheet over the vehicle, partitioned into individually removable shell panels. Shared mathematical boundaries ensure seams align. Use exact millimeter parameters, planar panels where intended, coherent shared topology and explicit attachment transforms. Changes to wheelbase, roof height or body dimensions regenerate dependent patches coherently.

Components: chassis plate; structural/A-frame supports and pillars; roof and optional moonroof; windshield and rear glass; front and rear doors or sliding doors; movable door windows; front and rear quarter panels; hood; front/rear bumpers; headlights/taillights; trunk or tailgate; seats, dashboard and steering wheel; simplified engine block and wheels. Each applicable panel has geometry, attachment anchors and opening articulation. The engine block is a gameplay component, not a detailed piston simulation. Chassis is a plate, not an elaborate mechanical CAD model. Use meaningful mass, colliders and joints; do not simulate irrelevant mechanical detail. Parts can be carried, attached, detached, replaced, opened and damaged according to authored capabilities.

### 9. One vehicle runtime
All cars use the same reusable vehicle runtime. No Rover.tsx, Sedan.tsx or MattressCar.tsx. CAD, imported GLB, CubicWave and evolution all converge at the gate. Wheel mesh names are not the gameplay API; gate binds explicit wheel transforms/roles. KHR3 supplies the physical representation, ecctrl2 supplies shape-cast wheel behavior, Kolmo supplies controls, possession, camera and persistence. Ensure one chassis body, consistent local/world transforms, correct wheel radius/travel, mass distribution and collision filtering. Use existing ecctrl2 functionality rather than recreating suspension. Preserve the author's step-cast wake-up fix where relevant. Inspect API and actual source before wiring it.

Garage Edit/Drive uses the same scene and actual vehicle; no unrelated fake test-drive tab. Editing can hold the body; Drive resumes real gravity, collision and controller behavior. A Workshop proving ground is acceptable, but uses the identical runtime as World. Test stable rest, acceleration, steering, braking, ramps, uneven ground, rollover behavior and repeated possession. Visual wheel meshes follow controller state without writing conflicting physics transforms.

### 10. 3D evolution
The existing BoxCar2D-inspired 3D evolver is another vehicle authoring method. Genomes encode parametric hull, wheel placement, suspension, drivetrain and mass properties. Evaluate with the real Rapier/ecctrl2 runtime, select/mutate and repeat. Fitness may include completion, distance, stability, centered tracking and efficiency. Record seed, genome, evaluation conditions and results. Export selected individuals through the gate into the ordinary library. The player can edit and drive an evolved vehicle without a special runtime. Use actual simulation measurements, not fabricated scores or animated demos.

### 11. Characters and clothing
Import actual rigged GLBs/VRM-compatible skeletons, including fingers and eyes where provided; preserve animation clips, skin weights and bone hierarchy. Character authoring supports garment shrink-wrap/conforming and automatic binding to the existing skeleton, with correct deformation under animation. Export usable GLB without Blender dependency. Validate skeleton compatibility, weights and garment fit. Do not replace anatomical meshes with blocks or pretend static clothing is skinned. ecctrl2 owns locomotion; Kolmo owns possession, camera, equipment and character state. Target Dreamcast++/PS2 clarity: economical geometry, coherent anatomy, crisp air, hard edges, controlled ordered dithering, no fog blanket or affine wobble. Visual style is not an excuse for placeholders.

### 12. World topology
Home Island is bounded and recognizable, with seeded variation constrained by a ring road, mountain, desert, other biomes, settlements, coastline and a long bridge to mainland. Resources are locally limited. The Wilderness is effectively unbounded procedural mainland, potentially flat near the coast before terrain evolves inland. Roads, settlements, geology, rivers/lakes and resources continue through streamed chunks. Ocean also extends beyond Home Island; generated islands support boat and aircraft expeditions. One continuous world coordinate system, no mandatory scene transition at the bridge. Use stable chunk coordinates, deterministic seeds and generator versions; address large-coordinate precision with a consistent local origin strategy when needed. Preserve authored modifications independently of procedural base generation.

The gameplay is small-group exploration: establish a home, build and repair vehicles, drive an hour into the Wilderness for resources and face an hour's return journey. Fuel, cargo, spare parts, transport and preparation matter. Players can establish distant bases. No default fast travel is a proposed game rule, not an engine limitation. The world is fully playable alone.

### 13. Terrain, roads, zoning and C12
Integrate existing terrain editing, hydrology, road splines, SimCity-style zoning and C12 Cyclomatic Snap architecture. Roads and bridges provide traversable geometry and matching colliders. Zoning guides procedural development and editable placement. C12 supplies modular structural constraints and snap points for buildings, interiors and assemblies. Generate settlements quickly without hardcoding each building. Preserve modifications across streaming, save/reload and multiplayer. Construction and destruction are real entity/geometry/physics changes, not visual-only effects. Reuse existing C12 implementation and terminology; inspect its actual contract rather than inventing a substitute.

### 14. Gameplay and input
Shared semantic input feeds the possessed character, vehicle or other controller. Keyboard/mouse, gamepad and touch are adapters to the same gameplay intent. Possession transfers input and camera correctly; entering/exiting vehicles does not require a specific avatar or asset name. Mobile landscape HUD: floating joystick appears at touch origin in left region; right region is relative camera/aim drag, no visible look joystick; action buttons cluster bottom-right; hotbar bottom center; safe areas respected. Pointer IDs retain ownership until release/cancel, even crossing midpoint. Support simultaneous movement/look/action, configurable dead zone/sensitivity/button size and HUD layout. Clear input on interruption. Avoid React rerenders per movement event. Context changes controls for walking, driving, building and Tool Gun while preserving predictable positions. CAD has separate gesture context. Verify on real touch devices.

### 15. MCP live world authoring
Expose actual shared engine commands to MCP: query world and selection, search library, place, modify, remove, undo, configure procedural C12 building and relevant terrain/zoning operations. Example: player asks for a mansion at their current location, assistant resolves placement and asset or generator parameters, invokes real command, returns entity ID and actual result; subsequent request replaces that entity. No generated TSX, no fake success. Tool Gun, editor and MCP use the same validation and mutation path. Authenticate and authorize world edits; return structured errors and affected IDs. Persist successful mutations. Respect existing WORLD_EDIT_TOKEN or other actual authorization contracts; never expose secrets in clients.

### 16. Multiplayer: 1–8 friends
Initial target approximately eight concurrent players, not a hard cap or MMO. Join via random invite/lobby code resolving to persistent world ID. Membership/auth separate from invite code; revocable invites. PartySocket handles transport/reconnection; PartyServer coordinates one Durable Object per world initially. SQLite stores durable world mutations and metadata; R2 stores assets and large snapshots. Koota holds runtime entities/traits. Stable network IDs are distinct from local ECS IDs, Rapier handles and Three.js objects. Replicate serializable traits only. Trust friends rather than build competitive anti-cheat; protect persistence and protocol integrity.

### 17. Chunk-based regional physics authority
Use the same spatial partition as world streaming. Chunk is generation/persistence unit; simulation region is one or more active chunks sharing a physics owner. First eligible player entering an inactive region receives authority. Additional players join that owner. When owner leaves and another remains, PartyServer assigns the remaining eligible player authority. When everyone leaves, persist and deactivate. When groups separate, split regions; when interaction neighborhoods overlap, merge under one owner before shared dynamic interaction. Use hysteresis and sticky ownership, not nearest-player elections every frame. A truck/trailer or jointed assembly never splits authority across chunk seams. Include neighboring collision geometry and enough active margin for fast vehicles. Static colliders can exist on all clients; dynamic interacting bodies have one authoritative solver.

PartyServer stores owner, occupants, region/chunk membership and monotonically increasing authority epoch. On transfer, freeze old authority at an agreed boundary, capture latest accepted pose, rotation, linear/angular velocity and relevant controller/assembly state, increment epoch, initialize new owner, then resume. Reject stale snapshots from prior epochs. On abrupt disconnect use last accepted snapshot and timeout/reassign; avoid duplicate spawning. If a lagging owner remains eligible, use measured health and hysteresis before transfer. A player's local movement may be predicted for responsiveness; authoritative collision outcomes come from region owner. Drivers send input to region owner when not owner themselves. Remote dynamic objects interpolate replicated state using kinematic/visual representations, not competing independent dynamics. Region merge/split and cross-boundary collisions require actual tests; this is a proposed protocol, not a verified implementation of Valheim.

Initial tuning candidates: 128 m chunks, 3×3 active neighborhood, 60 Hz local physics, 15–20 Hz batched snapshots, 100–150 ms interpolation. Measure and adjust for speed, terrain, device and network. Interest management subscribes to relevant chunks. Reliable world mutations (construction, inventory, destruction, ownership) are separate from transient snapshots. Use sequence numbers, revisions and idempotent mutation IDs; reconnect obtains snapshot plus subsequent edits. WebSocket is ordered/reliable; coalesce stale motion updates and manage backpressure rather than queueing every frame.

### 18. Durable persistence and hosting
Persist world seed/version, asset revisions, entity state, authored chunk deltas, inventories and committed mutations. Periodically checkpoint dynamic state and flush on controlled deactivation; abrupt disconnect may lose changes since last accepted checkpoint, so define recovery semantics. Durable Object hibernation discards in-memory state: restore from durable records and connection metadata. No permanent 60 Hz physics loop in Cloudflare Worker/DO. Clients simulate active regions; backend coordinates and persists. Empty world sleeps. Optional future headless Rapier simulation host can use the same protocol for unattended simulation or stronger consistency; not a prerequisite. Verify actual Cloudflare limits, PartyServer APIs and cost under load before deployment. World size should not determine resident RAM; active regions do.

### 19. Integration and release work
Start with actual repository inventory, dependency versions, entry points, build/test baseline and deployed revision. Identify existing implementations and trace their contracts. Do not restart the engine or discard makers. Complete the full scope; minimal complexity is not minimal ambition. Resolve real integration failures at their owning layer. For vehicle instability inspect duplicate bodies, transform writers, coordinate spaces, collider dimensions, mass, timestep, suspension, sleeping/wake-up, input and camera ownership. These are hypotheses until verified. Build and run the actual package, not a substitute demo. Inspect npm publishing workflow and package exports against real installed consumer imports. Preserve intended package names and releases; verify registry publication separately from local build. Deployment must serve actual GLBs and correct assets, with required configuration and authorization.

### 20. Release acceptance matrix
| Capability | Required observable result |
|---|---|
| Gate | Import real external GLB, correct orientation/scale, validate, export, reimport |
| Library | Asset appears across worlds, retains revision and tuning |
| Garage | Generate each existing archetype; panels align and articulate |
| Vehicle | Drive two distinct imported cars and CAD car through same runtime; stable rest/steering/braking |
| Evolution | Evaluate real 3D physics; export winner and drive it |
| Character | Real rig, locomotion, animation and correctly deforming clothing |
| Tool Gun | Attach tire, edit chassis in shared editor, resume play, save asset |
| World | Ring road, bridge, terrain collision and continuous mainland exploration |
| Construction | Place and remove C12 building, enter interior, persist changes |
| MCP | Place mansion via real command, replace it by entity ID, undo |
| Mobile | Simultaneous movement/look/actions; vehicle possession and CAD touch |
| Multiplayer | Two players share region; owner leaves; remaining player inherits without duplication |
| Physics boundaries | Vehicles collide consistently; truck/trailer crosses chunk seam intact |
| Recovery | Lag, abrupt disconnect, reconnect, hibernation and restart restore accepted state |
| Scale | Eight players together and separated; measure CPU/RAM/network and frame rate |
| Deployment | Published packages and deployed app pass real consumer and end-to-end tests |

**The MattressCar Test:** Import a mattress, configure it as a chassis, attach four compatible wheels, simplified engine and seat, tune ecctrl2, drive it across the bridge, save it to library, reload world and drive again. No MattressCar.tsx. No special-case vehicle code. Repeat with a friend and transfer authority. This is the signature proof that Kolmo is an engine rather than a collection of demos.

### 21. Instructions to implementing agents
Treat this specification as the target contract. Inspect the actual code and report what exists, what is broken and what is absent. Implement missing behavior in the selected stack. Use real commands, tests, diffs and runtime observations; distinguish executed work from proposals. Do not invent successful tests, asset paths, API fields or deployment results. Do not demand the author's production GLB collection to implement generic ingestion. Use available legitimate fixtures for verification and label them as fixtures, never as finished content. Keep the user's architecture and artistic intent intact. Do not replace functional systems to avoid learning their APIs. Report blockers precisely, including commands, errors and remaining work. A screenshot or compilation is not proof of gameplay. Deliver integrated behavior, not endless plans.

### 22. Decisions and open verification
Confirmed design intent: World/Workshop, personal validated asset library, Tool Gun shared editor, parametric shell cars, reusable runtime, Home Island and endless Wilderness/ocean, small cooperative multiplayer, mobile controls, C12 and live MCP editing. Proposed implementation choices requiring validation: exact ecctrl schema, asset revision format, editor physics suspension semantics, regional handoff protocol, chunk dimensions, tick rates, lobby code format, persistence cadence and optional headless host. No repository audit or runtime benchmark was performed for this document. Existing capabilities are author-reported, not certified. Do not confuse this specification with a completed implementation.
