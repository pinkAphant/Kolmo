import React, { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { BODY_MOVE_TUNE, BODY_SI, bodyEyeOffsetY, bodyRestCenterY } from "@khr3/body";
import { Ecctrl, type EcctrlHandle } from "@pinkaphant/ecctrl";
import { kolmoActions, usePilotDriver, usePilotSession, useWorld, type KolmoPerspectiveMode } from "./ecs/index.js";
import { assignHandle, usePlay } from "./playContext.js";
import {
    actorHalfHeightForStature,
    createKolmoPilotAvatar,
    loadKolmoCharacter,
    type KolmoCharacterArchetype,
    type LoadedKolmoCharacter,
} from "./character.js";

/** SI 1.75 m standing body dimensions (`@khr3/body` `BODY_SI`: `2*0.50 + 2*0.30 + 0.15 = 1.75 m`, eye `1.62 m`). */
export const ACTOR_HALF_HEIGHT = BODY_SI.capsuleHalfHeight;
export const ACTOR_RADIUS = BODY_SI.capsuleRadius;
export const ACTOR_FLOAT_HEIGHT = BODY_SI.floatHeight;
export const ACTOR_GROUND_CLEARANCE = bodyRestCenterY(BODY_SI);
const BASE_EYE_ABOVE_HALF_HEIGHT = bodyEyeOffsetY(BODY_SI) - ACTOR_HALF_HEIGHT;

export interface ActorProps {
    readonly position?: [number, number, number];
    /** Initial camera perspective (`"fps"` by default; toggle live with `[V]`). */
    readonly view?: KolmoPerspectiveMode;
    /** Optional character `.glb` URL or preset (`"female"` / `"male"` for `kolmo-{female,male}-tpose.glb`). */
    readonly modelUrl?: string;
    readonly characterPreset?: KolmoCharacterArchetype;
    readonly children?: ReactNode;
}

const ACTOR_USER_DATA = Object.freeze({ ecctrl: { excludeVehicleRay: true } });

export const Actor = React.forwardRef<EcctrlHandle, ActorProps>(function Actor(
    { position, view = "fps", modelUrl, characterPreset, children },
    ref,
) {
    const play = usePlay();
    const world = useWorld();
    const session = usePilotSession();
    const ecctrlRef = useRef<EcctrlHandle | null>(null);
    const [loadedChar, setLoadedChar] = useState<LoadedKolmoCharacter | null>(null);
    const fallbackAvatar = useMemo(() => createKolmoPilotAvatar(), []);
    const avatarMountsRef = useRef(0);

    useEffect(() => {
        avatarMountsRef.current += 1;
        return () => {
            avatarMountsRef.current -= 1;
            queueMicrotask(() => {
                if (avatarMountsRef.current === 0) fallbackAvatar.dispose();
            });
        };
    }, [fallbackAvatar]);

    const resolvedModelSrc = modelUrl ?? characterPreset ?? null;
    useEffect(() => {
        if (!resolvedModelSrc) {
            setLoadedChar(null);
            return;
        }
        let cancelled = false;
        loadKolmoCharacter(resolvedModelSrc)
            .then((c) => {
                if (!cancelled) setLoadedChar(c);
            })
            .catch(() => {
                if (!cancelled) setLoadedChar(null);
            });
        return () => {
            cancelled = true;
        };
    }, [resolvedModelSrc]);

    useLayoutEffect(() => {
        kolmoActions(world).setPerspective(view);
    }, [world, view]);

    const activeHalfHeight = loadedChar ? actorHalfHeightForStature(loadedChar.heightM) : ACTOR_HALF_HEIGHT;
    const activeGroundClearance = activeHalfHeight + ACTOR_RADIUS + ACTOR_FLOAT_HEIGHT;
    const activeEyeOffsetY = activeHalfHeight + BASE_EYE_ABOVE_HALF_HEIGHT;

    const actorEnt = usePilotDriver({
        ecctrlRef,
        camCtrlRef: play.camRef,
        getKeys: play.getKeys,
        footEyeOffsetY: activeEyeOffsetY,
    });

    const showAvatar = session.mode === "foot" && session.perspective !== "fps";

    return (
        <Ecctrl
            ref={(handle) => {
                ecctrlRef.current = handle;
                assignHandle(ref, handle);
                return actorEnt.attachRef(handle);
            }}
            position={position}
            capsuleHalfHeight={activeHalfHeight}
            capsuleRadius={ACTOR_RADIUS}
            floatHeight={ACTOR_FLOAT_HEIGHT}
            maxWalkVel={BODY_MOVE_TUNE.maxWalkVel}
            maxRunVel={BODY_MOVE_TUNE.maxRunVel}
            accDeltaTime={BODY_MOVE_TUNE.accDeltaTime}
            decDeltaTime={BODY_MOVE_TUNE.decDeltaTime}
            slideGripFactor={BODY_MOVE_TUNE.slideGripFactor}
            moveImpulsePointOffset={BODY_MOVE_TUNE.moveImpulsePointOffset}
            airDragFactor={BODY_MOVE_TUNE.airDragFactor}
            enableToggleRun={BODY_MOVE_TUNE.enableToggleRun}
            userData={ACTOR_USER_DATA}
        >
            {children ? (
                <group visible={showAvatar}>{children}</group>
            ) : loadedChar ? (
                <group visible={showAvatar} position={[0, -activeGroundClearance + loadedChar.soleOffsetY, 0]}>
                    <primitive object={loadedChar.scene} dispose={null} />
                </group>
            ) : (
                <group visible={showAvatar} position={[0, -activeGroundClearance, 0]}>
                    <primitive object={fallbackAvatar.group} dispose={null} />
                </group>
            )}
        </Ecctrl>
    );
});
