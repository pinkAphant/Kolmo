import test from "node:test";
import assert from "node:assert/strict";
import {editStep, snapEdits} from "../site/src/cadEdits.ts";
import {compileCadDocument} from "@khr3/cad";
import {Box3} from "three";
import { initRapier } from "@pinkaphant/kolmo";

// Bodies that mix materials take their mass from Rapier.
await initRapier();

const width={id:"width",label:"Width",unit:"mm",default:1200,min:600,max:2400};
const doc={name:"Join",units:"mm",params:[width],bodies:[
    {id:"left",solids:[{kind:"box",size:["width/2",5,5],at:["width/4",0,0]}]},
    {id:"right",solids:[{kind:"box",size:["width/2",5,5],at:["width*3/4",0,0]}]},
]};

test("edited dimensions share a zero-based vertex grid across input units",()=>{
    assert.equal(editStep(width),1000/1024);
    const value=snapEdits(doc,{width:1242.12}).width;
    assert.equal(value,Math.round(1242.12*1.024)*1000/1024);
    assert.equal(snapEdits(doc,{width:{value:1.24212,unit:"m"}}).width.value,value/1000);
    const {scene}=compileCadDocument(doc,{width:value});
    const [left,right]=scene.children.map(c=>new Box3().setFromObject(c,true));
    assert.equal(left.max.x,right.min.x);
    assert.equal(width.default,1200);
});

test("leave formulas, non-length parameters and authored custom steps alone",()=>{
    const params=[width,{...width,id:"angle",unit:"deg"},{...width,id:"pitch",step:5}];
    const edits={width:"pitch * 2",angle:77.7,pitch:605};
    assert.deepEqual(snapEdits({...doc,params},edits),edits);
    assert.deepEqual(snapEdits(doc,{width:599}),{width:599});
    assert.equal(snapEdits(doc,{width:600}).width,Math.ceil(600*1.024)*1000/1024);
});
