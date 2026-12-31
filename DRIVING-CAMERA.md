# Fix Kolmo’s driving camera

Work directly in Kolmo. Preserve local edits. Keep everything local. Use the existing PMNDRS, Rapier and ecctrl stack. Read the camera and handoff sections in ../ecctrl/docs/api-reference.md and the vehicle follow loop in ../ecctrl/example/EcctrlWrapper.tsx. Inspect src/Actor.tsx and src/ecs/{traits,pilotInput,actions}.ts before editing. Keep working changes that already satisfy the requirements.

In the existing useFrame callback, update the seated transform, animation and IK before sampling the eye socket. Ensure steering cannot skip the camera update. Use current refs, ecctrl upAxis and EcctrlCameraControls. Preserve manual look and the cockpit eye lock. Clear the lock when returning to chase. Keep the camera in sync with the current chassis pose without a second simulation loop, a new timer or extra frame of React state.

Save each actor’s walking view when boarding a car, start in chase view, preserve V toggling through ordinary updates and controller rebinds, and restore the saved view on exit. Leave flight and walking controls intact.

Run npm run typecheck. In the existing local app, wait for the Drive action, board, move and turn, toggle V both ways, and exit. Confirm actual camera motion and viewpoint, including cockpit alignment to the current driver pose. Distinguish verified behavior from unobserved flicker. Report the changed files and actual results. Do not publish or deploy.
