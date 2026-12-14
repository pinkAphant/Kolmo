# Tugline (Marina)

90-second Gerstner ocean tugboat and 8-float tow-line arcade game built on `@pinkaphant/kolmo` (`<Game>`, `<Water>`), `@pinkaphant/kolmo/water`, `@pinkaphant/kolmo/water/react` (`useBuoyancy`, `usePhysicsClock`), React Three Fiber, and Rapier ([`./src/App.tsx`](./src/App.tsx), [`./src/game/simulation.ts`](./src/game/simulation.ts)).

- **WASD** / **Arrows**: Ahead, astern, port, starboard
- **1** / **2** / **3**: Select `Calm`, `Choppy`, or `Rough` sea state
- **Enter**: Launch round (on title screen)
- **Space**: Pause / resume physics
- **R**: Restart round

```bash
npx create-kolmo@latest my-tugline --template tugline
cd my-tugline
npm run dev
```
