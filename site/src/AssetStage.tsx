import { useEffect, useMemo, useState } from "react";
import { Canvas, useThree } from "@react-three/fiber";
import { OrbitControls } from "@pinkaphant/drei/core/OrbitControls.js";
import { Box3, Euler, Group, MathUtils, Mesh, Object3D, Vector3 } from "three";
import { clone } from "three/addons/utils/SkeletonUtils.js";
import { configureSharedKtx2Renderer, disposeKhrBundle } from "@khr3/core/bundle";
import { compileAssetRevision, type AssetRevision } from "../../src/assetRecipe.ts";
import { loadRawGatePreview } from "../../src/gate.ts";
import { disposeObjectTree } from "../../src/cad/presentation.ts";

type Source = Blob | AssetRevision;
export async function previewSource(source: Source) {
    if (source instanceof Blob) {
        const raw = await loadRawGatePreview(await source.arrayBuffer());
        const dispose = () => disposeObjectTree(raw.scene, {disposeTextures:true});
        if (!raw.meshCount) { dispose(); throw Error("No mesh in this model"); }
        return {scene:raw.scene, dispose, wheels:raw.wheelCount, bones:raw.boneCount};
    }
    const {bundle} = compileAssetRevision(source);
    return {scene:bundle.scene, dispose:()=>disposeKhrBundle(bundle), wheels:bundle.wheels.length, bones:0};
}
type Preview = Awaited<ReturnType<typeof previewSource>>;
export function usePreview(source?: Source) {
    const [state,set] = useState<{source:Source; preview?:Preview; error?:string}>();
    useEffect(() => {
        if (!source) return;
        let active = true, owned:Preview | undefined;
        previewSource(source).then(preview => {
            if (!active) { preview.dispose(); return; }
            owned = preview;
            set({source,preview});
        }, error => { if (active) set({source,error:String(error)}); });
        return () => { active = false; owned?.dispose(); };
    },[source]);
    return state?.source === source ? state : undefined;
}

// Explode only the inspection clone. Offsets are computed in the original world
// frame before changing any node, including when meshes have nested parents.
function explode(root:Object3D, amount:number) {
    const center = new Box3().setFromObject(root).getCenter(new Vector3());
    const moves:{node:Mesh; target:Vector3}[]=[];
    root.traverseVisible(node=>{
        if (!(node instanceof Mesh) || "isSkinnedMesh" in node || !node.parent) return;
        const local = node.geometry.boundingBox ?? (node.geometry.computeBoundingBox(),node.geometry.boundingBox!);
        const delta = local.getCenter(new Vector3()).applyMatrix4(node.matrixWorld).sub(center);
        moves.push({node,target:node.getWorldPosition(new Vector3()).addScaledVector(delta,amount)});
    });
    for (const {node,target} of moves) {
        node.position.copy(node.parent!.worldToLocal(target));
        node.updateMatrix();
    }
}

type Subject = {scene:Object3D; rotation?:readonly number[]; scale?:number};
function model({scene,rotation,scale}:Subject, spread=0) {
    const group = new Group();
    group.add(clone(scene));
    if (rotation) group.rotation.copy(new Euler(...rotation.map(MathUtils.degToRad)));
    group.scale.setScalar(scale ?? 1);
    group.updateMatrixWorld(true);
    if (spread) explode(group,spread);
    const box = new Box3().setFromObject(group,true);
    group.position.copy(box.getCenter(new Vector3())).negate();
    group.position.y = -box.min.y;
    return {group,size:box.getSize(new Vector3())};
}

function Frame({extent,height,paired}:{extent:number;height:number;paired:boolean}) {
    const {camera,size,invalidate}=useThree();
    useEffect(()=>{
        const distance = extent*1.6*Math.max(1,size.height/size.width);
        camera.position.set(paired?0:.4,.32,1).normalize().multiplyScalar(distance);
        camera.position.y+=height/2;
        camera.near=extent/1000;
        camera.far=distance*100;
        camera.lookAt(0,height/2,0);
        camera.updateProjectionMatrix();
        invalidate();
    },[extent,height,paired,camera,size.width,size.height,invalidate]);
    return <OrbitControls makeDefault target={[0,height/2,0]} minDistance={.03*extent} maxDistance={16*extent}/>;
}

export function AssetStage({subject, beside, spread, forward=false}:{
    subject:Subject; beside?:Subject; spread?:number; forward?:boolean;
}) {
    const pair = useMemo(()=>{
        const a = model(subject,spread), b = beside && model(beside);
        const world = new Group();
        world.add(a.group);
        if (b) {
            const gap = Math.max(a.size.x,b.size.x)*.1;
            a.group.position.x -= (b.size.x+gap)/2;
            b.group.position.x += (a.size.x+gap)/2;
            world.add(b.group);
        }
        const size = new Box3().setFromObject(world,true).getSize(new Vector3());
        return {world, extent:size.length(), height:size.y};
    }, [subject.scene,subject.rotation,subject.scale,beside?.scene,beside?.scale,beside?.rotation,spread]);
    if (!Number.isFinite(pair.extent) || !pair.extent) return <p role="alert">No measurable geometry</p>;
    const e = pair.extent;
    return <Canvas frameloop="demand" dpr={[1,1.5]} renderer={{antialias:true,alpha:true}}
        onCreated={({renderer})=>configureSharedKtx2Renderer(renderer)}
        camera={{position:[.58*e,pair.height/2+.46*e,1.38*e], fov:43, near:e/1000,far:e*100}}>
        <hemisphereLight args={["#fffdf8","#c8d5e0",1.75]}/>
        <directionalLight position={[4,7,6]} intensity={2.3}/>
        <directionalLight position={[-4,4,-5]} intensity={1.1}/>
        <gridHelper args={[3*e,30,"#658473","#405448"]}/>
        {forward && <arrowHelper args={[new Vector3(0,0,1),new Vector3(0,.002*e,0),.65*e,0xc4f2ad,.075*e,.055*e]}/>}
        <primitive object={pair.world} dispose={null}/>
        <Frame extent={e} height={pair.height} paired={!!beside}/>
    </Canvas>;
}
