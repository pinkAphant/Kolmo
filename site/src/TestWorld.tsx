import { useEffect, useMemo, useSyncExternalStore } from "react";
import { Box3, Vector3 } from "three";
import { disposeKhrBundle } from "@khr3/core";
import { Actor, Game, Prop, Terrain, Toolgun, Vehicle, Water, useStrictModeDispose, type ToolgunStudioProps } from "@pinkaphant/kolmo";
import { kolmoWorld } from "@pinkaphant/kolmo/ecs";
import { createWorldEdits } from "../../src/worldEdits.ts";
import { compile, type Draft } from "./recipes.ts";

export type Tab = NonNullable<ToolgunStudioProps["initialTab"]>;
const ground = {
  id: "yard", position: [0,0,0] as [number,number,number], size: [256,256] as [number,number],
  segments: 128, heights: new Float32Array(129 * 129),
};
const edits = createWorldEdits("yard");
const revision = () => edits.terrainRevision(ground);

function Yard() {
  const version = useSyncExternalStore(edits.subscribe, revision);
  const heights = useMemo(() => edits.heights(ground), [version]);
  return <Terrain size={ground.size} segments={ground.segments} heights={heights} color="#59636a" />;
}

function OpenPanel({ tab }: { tab?: Tab }) {
  useEffect(() => {
    if (tab) window.dispatchEvent(new CustomEvent("kolmo:toggle-studio", {detail: { tab }}));
  }, [tab]);
  return null;
}

export default function TestWorld({ draft, tab }: { draft?: Draft; tab?: Tab }) {
  const bundle = useMemo(() => draft && compile(draft), [draft]);
  useStrictModeDispose(bundle, b => disposeKhrBundle(b, { disposeTemplate: true }));
  const size = useMemo(() => bundle && new Box3().setFromObject(bundle.scene), [bundle]);
  const boat = draft?.station === "watercraft";
  const vehicle = boat || draft?.station === "cars" || draft?.station === "aircraft";
  const person = draft?.station === "people";
  const offset = size ? size.getSize(new Vector3()).z * 0.5 + 4 : 4;
  return <Game world={kolmoWorld}>
    <color attach="background" args={["#b2d1ec"]} />
    <hemisphereLight intensity={1.7} />
    <directionalLight position={[18,24,-8]} intensity={2.4} />
    {boat ? <Water /> : <Yard />}
    <Actor position={[0, 2, 0]} bundle={person ? bundle : undefined} />
    {bundle && !person && (vehicle
      ? <Vehicle bundle={bundle} position={[0, 0.65, boat ? 0 : offset]} buoyant={boat} defaultPiloted={boat} />
      : <Prop bundle={bundle} fixed={draft?.station === "buildings"} position={[0, -(size?.min.y ?? 0) + 0.01, offset]} />)}
    <Toolgun worldEdits={edits} />
    <OpenPanel tab={tab} />
  </Game>;
}
