import { useEffect } from "react";
import { RigidBody } from "@react-three/rapier";
import { applyBodyMotion, KhrCollider, KhrJoint, type KhrParsedAsset } from "@khr3/r3f";

export interface ParsedMountProps {
    readonly asset: KhrParsedAsset;
    readonly position?: [number, number, number];
    readonly rotation?: [number, number, number];
    readonly quaternion?: [number, number, number, number];
    readonly fixed?: boolean;
}

/** Mounts a `readScene` asset with `@khr3/r3f` colliders, joints and mass. */
export function ParsedMount({ asset, position, rotation, quaternion, fixed = false }: ParsedMountProps): React.JSX.Element {
    useEffect(() => {
        for (const body of asset.bodies) {
            const live = body.ref.current;
            if (!body.motion || !live) continue;
            applyBodyMotion(live, body.motion, body.scale);
        }
    }, [asset]);
    return (
        <group position={position} rotation={rotation} quaternion={quaternion}>
            <primitive object={asset.scene} dispose={null} />
            {asset.bodies.map((body) => (
                <RigidBody
                    key={body.object.uuid}
                    ref={body.ref}
                    name={body.object.name}
                    colliders={false}
                    type={!body.motion || fixed ? "fixed" : body.motion.isKinematic ? "kinematicVelocity" : "dynamic"}
                    position={body.position.toArray()}
                    quaternion={body.rotation.toArray()}
                    gravityScale={body.motion?.gravityFactor ?? 1}
                    userData={body.object.userData}
                >
                    {body.motion ? <primitive object={body.object} dispose={null} /> : null}
                    {body.colliders.map((item, index) => (
                        <KhrCollider key={`${item.name}:${index}`} item={item} asset={asset} />
                    ))}
                </RigidBody>
            ))}
            {asset.joints.map((link) => (
                <KhrJoint key={`${asset.scene.uuid}:${link.index}`} link={link} />
            ))}
        </group>
    );
}
