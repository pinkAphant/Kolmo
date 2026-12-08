import { useEffect, useState } from "react";
import { Actor, BreakableJunk, Firearm, Game } from "@pinkaphant/kolmo";
import { RigidBody } from "@react-three/rapier";

type Vec3 = [number, number, number];
const cores: Vec3[] = [[0, 1.5, -5], [-5, 2.8, -11], [5, 2, -14], [-3, 1.7, -22], [5, 3.8, -25]];

function Block({ at, size, color }: { at: Vec3; size: Vec3; color: string }) {
  return <RigidBody type="fixed" colliders="cuboid" position={at}>
    <mesh receiveShadow castShadow><boxGeometry args={size} /><meshStandardMaterial color={color} /></mesh>
  </RigidBody>;
}

export default function FpsArena() {
  const [round, setRound] = useState(0);
  const [hits, setHits] = useState(0);
  const won = hits === cores.length;
  useEffect(() => {
    if (won && document.pointerLockElement) document.exitPointerLock();
  }, [won]);
  return <main style={{ height: "100dvh", position: "relative", background: "#09202d" }}>
    <Game skybox="dusk" dropSpawn={false} webMcp={false} touchControls={false} disabledKeys={{toggleView: true}}>
      <Actor position={[0, 1.3, 3]} view="fps" />
      <Firearm onFoot enabled={!won} />
      <Block at={[0,-0.5,-12]} size={[20,1,38]} color="#38545b" />
      <Block at={[0,4,-31]} size={[20,8,1]} color="#263b49" />
      <Block at={[0,4,7]} size={[20,8,1]} color="#263b49" />
      {[-1,1].map(side => <Block key={side} at={[side*10,3,-12]} size={[1,6,38]} color="#294752" />)}
      {[-6,-17,-28].map(z => <group key={z}>
        {[-1,1].map(side => <Block key={side} at={[side*8.9,3,z]} size={[1.1,6,1.5]} color="#d37751" />)}
        <Block at={[0,6.3,z]} size={[19,0.65,1.5]} color="#475f64" />
      </group>)}
      <group key={round}>{cores.map((pos,i) => <BreakableJunk key={i} position={pos} radiusM={0.85}
        color="#35ffb1" fixed seed={i+1} breakSpeed={Infinity} onBreak={() => setHits(n => n+1)} />)}</group>
    </Game>
    <aside style={{position:"absolute",left:24,bottom:24,pointerEvents:"none",background:"#0a1b22e8",borderLeft:"3px solid #35ffb1",padding:"12px 18px",color:"white"}}>
      <strong>CORE VAULT · {hits} / {cores.length}</strong><br />
      <small>Shatter the green cores · WASD move · Space jump · Click to aim and fire · Esc releases mouse</small>
    </aside>
    <span aria-hidden style={{position:"absolute",top:"50%",left:"50%",transform:"translate(-50%,-50%)",width:5,height:5,borderRadius:"50%",background:"white",boxShadow:"0 0 0 1px #122",pointerEvents:"none"}} />
    {won && <button autoFocus style={{position:"absolute",top:"56%",left:"50%",transform:"translateX(-50%)",padding:16}}
      onClick={() => {setHits(0);setRound(n => n+1)}}>Vault clear · Play again</button>}
  </main>;
}
