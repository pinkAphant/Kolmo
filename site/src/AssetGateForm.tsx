import { useMemo, useState } from "react";
import { Box3, Euler, MathUtils, Matrix4, Vector3 } from "three";
import { DEFAULT_GATE_TARGETS, gateDimensions, gateRotation, type GateAssetKind, type GateBakeConfig, type GateDirection, type GateSizeAxis } from "../../src/gate.ts";
import { AssetStage, usePreview } from "./AssetStage.tsx";
import "./gate.css";

const axes:GateDirection[] = ["+X","-X","+Y","-Y","+Z","-Z"];
export function meters(size:Vector3) {
    return size.toArray().map(n=>Number(n.toPrecision(5))).join(" × ")+" m";
}

export function AssetGateForm({ original, authored, admit, label="Create playable copy" }: {
    original:Blob; authored:boolean; admit:(target:GateBakeConfig)=>void; label?:string;
}) {
    const state = usePreview(original);
    const [kind,choose] = useState<GateAssetKind>();
    const [up,setUp] = useState<GateDirection>("+Y");
    const [front,setFront] = useState<GateDirection>("+Z");
    const [axis,setAxis] = useState<GateSizeAxis>("span");
    const [length,setLength] = useState("");
    const [compare,toggle] = useState(false);
    const rotation = useMemo(()=>gateRotation(up,front),[up,front]);
    const raw = useMemo(()=>state?.preview && new Box3().setFromObject(state.preview.scene,true),[state]);
    if (!state?.preview || !raw) return <p role="status">{state?.error ?? "Reading geometry…"}</p>;
    const {scene,wheels,bones} = state.preview;
    const type = kind ?? (wheels ? "vehicle" : bones>=12 ? "character" : "prop");
    const sizeAxis = type === "vehicle" && !authored ? "z" : axis;
    const matrix = new Matrix4().makeRotationFromEuler(new Euler(...rotation.map(MathUtils.degToRad)));
    const bounds = raw.clone().applyMatrix4(matrix).getSize(new Vector3());
    let measured:ReturnType<typeof gateDimensions> | undefined, issue:string | undefined;
    try {
        const {span} = gateDimensions(bounds,sizeAxis);
        measured = gateDimensions(bounds,sizeAxis,length === "" ? span : Number(length));
    } catch (error) { issue = (error as Error).message; }
    return <form className="asset-gate" onSubmit={event=>{
        event.preventDefault();
        if (measured) admit({kind:type,rotDeg:rotation,sizeAxis,targetMeters:length ? +length : measured.span});
    }}>
        <div className="gate-view">
            <AssetStage subject={{scene,rotation,scale:measured?.scale}} beside={compare?{scene}:undefined} forward={!compare}/>
            <button type="button" aria-pressed={compare} onClick={()=>toggle(!compare)}>{compare?"Proposed / Original":"Compare original"}</button>
        </div>
        <div className="gate-controls">
            {!authored && <label>Type<select value={type} onChange={e=>{
                const k=e.target.value as GateAssetKind;
                choose(k);setAxis(DEFAULT_GATE_TARGETS[k].sizeAxis);setLength("");
            }}>{Object.keys(DEFAULT_GATE_TARGETS).map(k=><option key={k}>{k}</option>)}</select></label>}
            <label>Source up<select value={up} onChange={e=>{
                const v=e.target.value as GateDirection;
                if (v[1]===front[1]) setFront(up);
                setUp(v);
            }}>{axes.map(a=><option key={a}>{a}</option>)}</select></label>
            <label>Source front<select value={front} onChange={e=>setFront(e.target.value as GateDirection)}>
                {axes.filter(a=>a[1]!==up[1]).map(a=><option key={a}>{a}</option>)}
            </select></label>
            <label>Measure<select value={sizeAxis} disabled={type==="vehicle" && !authored}
                onChange={e=>{setAxis(e.target.value as GateSizeAxis);setLength("");}}>
                <option value="span">Longest</option><option value="x">Width X</option><option value="y">Height Y</option><option value="z">Length Z</option>
            </select></label>
            <label>Target (m)<input type="number" step="any" min=".02" max="2000" value={length}
                placeholder={measured?.span.toPrecision(5)} onChange={e=>setLength(e.target.value)}/></label>
        </div>
        <output>{issue ?? (measured && meters(measured.dimensions))}</output>
        <button className="primary" disabled={!measured}>{label}</button>
    </form>;
}
