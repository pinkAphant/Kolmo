# Tugline

90-second Gerstner ocean tugboat and tow-line arcade game built on `@pinkaphant/kolmo/water`, `@khr3/core` `<PhysicsWorld>`, React Three Fiber, and Rapier ([`./src/App.tsx`](./src/App.tsx), [`./src/game/simulation.ts`](./src/game/simulation.ts)).

- **WASD** / **Arrows**: Ahead, astern, port, starboard
- **1** / **2** / **3**: Select `Calm`, `Choppy`, or `Rough` sea state
- **Enter**: Launch round
- **Space**: Pause / resume physics
- **R**: Restart round

```bash
npm create @pinkaphant/kolmo@latest my-tugline -- --template tugline
cd my-tugline
npm test
npm run dev
```
