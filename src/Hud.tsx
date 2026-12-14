import React, { useContext, useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { Container, Fullscreen, Text } from "@react-three/uikit";
import { batch, computed, signal } from "@preact/signals-core";
import { damp } from "maath/easing";
import { type World } from "koota";
import {
    ActorSessionTrait,
    ActorTrait,
    PilotLink,
    VehicleTrait,
    WorldSessionTrait,
    findActorById,
    kolmoWorld,
    readPilotTelemetry,
    type PilotLiveTelemetry,
} from "./ecs/index.ts";
import { PlayContext, SkyTrait, ToolgunTrait, typingTarget } from "./playContext.ts";
import { ECCTRL_EXCLUDE_RAY_USERDATA } from "./shatter.ts";

export interface HudProps {
    readonly world?: World;
    readonly actorId?: string;
}

function createHudScratch(): PilotLiveTelemetry {
    return {
        mode: "foot",
        vehicleLabel: "",
        speedKmh: 0,
        rpm: 0,
        gear: 1,
        throttle: 0,
        slip: 0,
        position: [0, 0, 0],
        quaternion: [0, 0, 0, 1],
        linearVelocity: [0, 0, 0],
    };
}

interface FormattedHudStrings {
    modeLabel: string;
    speedText: string;
    rpmGearText: string;
    controlsText: string;
    showCrosshair: boolean;
}

function createFormattedHudStrings(): FormattedHudStrings {
    return {
        modeLabel: "FPS FOOT",
        speedText: "0.0 KM/H",
        rpmGearText: "ON FOOT",
        controlsText: "[V] View / [N] day",
        showCrosshair: true,
    };
}

export function formatHudStrings(
    world: World,
    live: PilotLiveTelemetry,
    smoothSpeed: number,
    smoothRpm: number,
    out: FormattedHudStrings,
    actorId?: string,
): FormattedHudStrings {
    const actorEnt = actorId ? findActorById(world, actorId) : world.queryFirst(ActorTrait);
    const actorSession = actorId && actorEnt?.isAlive() ? actorEnt.get(ActorSessionTrait) : undefined;
    const session = actorSession ?? world.get(WorldSessionTrait);
    const persp = (session?.perspective ?? "fps").toUpperCase();
    const armed = world.has(ToolgunTrait) ? world.get(ToolgunTrait)?.armedName ?? "" : "";
    const sky = world.has(SkyTrait) ? world.get(SkyTrait)?.sky ?? "day" : "day";

    let lightsTag = "";
    if (live.mode !== "foot") {
        const vEnt = actorEnt && actorEnt.isAlive() ? actorEnt.targetFor(PilotLink) : undefined;
        const hlOn = vEnt && vEnt.isAlive() ? vEnt.get(VehicleTrait)?.headlightsOn ?? true : true;
        lightsTag = ` / [L] Lights:${hlOn ? "ON" : "OFF"}`;
    }

    const modeLabel =
        live.mode === "foot"
            ? session?.nearVehicleLabel
                ? `${persp} FOOT / [F] ${session.nearVehicleLabel}`
                : `${persp} FOOT`
            : `${persp} ${(live.vehicleLabel || session?.pilotedVehicleLabel || live.mode).toUpperCase()}`;

    const speedText = `${Math.max(0, smoothSpeed).toFixed(1)} KM/H`;
    const rpmGearText =
        live.mode === "foot"
            ? `ON FOOT`
            : `${Math.max(0, Math.round(smoothRpm))} RPM / G${live.gear}`;
    const gun = armed && live.mode === "foot" ? ` / [T/RMB] ${armed}` : "";
    const controlsText = `[V] View / [N] ${sky}${lightsTag}${gun}`;
    const effectiveMode = actorId ? live.mode : (session?.mode ?? "foot");
    const showCrosshair = effectiveMode === "foot" && (session?.perspective ?? "fps") === "fps";

    out.modeLabel = modeLabel;
    out.speedText = speedText;
    out.rpmGearText = rpmGearText;
    out.controlsText = controlsText;
    out.showCrosshair = showCrosshair;
    return out;
}

/**
 * Inside `<Game>` (`<Canvas>`): `@react-three/uikit` `<Fullscreen>` HUD driven directly by
 * `@preact/signals-core` `signal(...)` + `batch(...)` and fixed-width containers so proportional
 * digit widths never shift adjacent telemetry columns horizontally.
 */
function UiKitHud({ world, actorId }: { readonly world: World; readonly actorId?: string }): React.JSX.Element {
    const scratch = useMemo(createHudScratch, []);
    const formatted = useMemo(createFormattedHudStrings, []);
    const smoothState = useRef({ speed: 0, rpm: 0, throttlePct: 0 });
    const prevKeyRef = useRef({
        qSpeedTenths: -1,
        qRpm: -1,
        qBar: -1,
        mode: "",
        persp: "",
        sky: "",
        armed: "",
        nearVeh: "",
        pilotedVeh: "",
        gear: -1,
        lights: -1,
    });
    const signals = useMemo(() => {
        const isCompact = signal<boolean>(
            typeof window !== "undefined"
                ? window.innerWidth < 768 || (navigator.maxTouchPoints > 0 && window.innerWidth < 1024)
                : false,
        );
        return {
            isCompact,
            cardGapSig: computed(() => (isCompact.value ? 3 : 4)),
            cardPadXSig: computed(() => (isCompact.value ? 10 : 14)),
            cardPadYSig: computed(() => (isCompact.value ? 5 : 8)),
            rowGapSig: computed(() => (isCompact.value ? 6 : 10)),
            modeMinWSig: computed(() => (isCompact.value ? 72 : 112)),
            modeFontSig: computed(() => (isCompact.value ? 10 : 12)),
            speedMinWSig: computed(() => (isCompact.value ? 68 : 88)),
            speedFontSig: computed(() => (isCompact.value ? 11 : 13)),
            barTrackWSig: computed(() => (isCompact.value ? 156 : 328)),
            desktopOnlyDisplaySig: computed<"flex" | "none">(() => (isCompact.value ? "none" : "flex")),
            modeSig: signal("FPS FOOT"),
            speedKmhSig: signal("0.0 KM/H"),
            rpmGearSig: signal("ON FOOT"),
            controlsSig: signal("[V] View / [N] day"),
            barWidthSig: signal<`${number}%`>("0%"),
            crosshairOpacitySig: signal(1),
            hudDisplaySig: signal<"flex" | "none">("flex"),
            speedCardDisplaySig: signal<"flex" | "none">("none"),
        };
    }, []);

    const play = useContext(PlayContext);

    const flushHudSignals = (rawDelta: number): void => {
        const dt = Math.min(Math.max(rawDelta, 0), 0.1);
        const live = readPilotTelemetry(world, scratch, actorId);
        damp(smoothState.current, "speed", live.speedKmh, 0.08, dt);
        damp(smoothState.current, "rpm", live.rpm, 0.08, dt);
        damp(smoothState.current, "throttlePct", Math.abs(live.throttle) * 100, 0.06, dt);

        const qSpeedTenths = Math.max(0, Math.round(smoothState.current.speed * 10));
        const qRpm = Math.max(0, Math.round(smoothState.current.rpm / 5) * 5);
        const qBar = Math.round(Math.max(0, Math.min(100, smoothState.current.throttlePct)));

        const actorEnt = actorId ? findActorById(world, actorId) : world.queryFirst(ActorTrait);
        const actorSession = actorId && actorEnt?.isAlive() ? actorEnt.get(ActorSessionTrait) : undefined;
        const session = actorSession ?? world.get(WorldSessionTrait);
        const persp = session?.perspective ?? "fps";
        const armed = world.has(ToolgunTrait) ? world.get(ToolgunTrait)?.armedName ?? "" : "";
        const sky = world.has(SkyTrait) ? world.get(SkyTrait)?.sky ?? "day" : "day";
        const nearVeh = session?.nearVehicleLabel ?? "";
        const pilotedVeh = live.vehicleLabel || session?.pilotedVehicleLabel || "";
        let lights = -1;
        if (live.mode !== "foot") {
            const vEnt = actorEnt && actorEnt.isAlive() ? actorEnt.targetFor(PilotLink) : undefined;
            lights = vEnt && vEnt.isAlive() ? (vEnt.get(VehicleTrait)?.headlightsOn ?? true ? 1 : 0) : 1;
        }

        const prev = prevKeyRef.current;
        if (
            prev.qSpeedTenths === qSpeedTenths &&
            prev.qRpm === qRpm &&
            prev.qBar === qBar &&
            prev.mode === live.mode &&
            prev.persp === persp &&
            prev.sky === sky &&
            prev.armed === armed &&
            prev.nearVeh === nearVeh &&
            prev.pilotedVeh === pilotedVeh &&
            prev.gear === live.gear &&
            prev.lights === lights
        ) {
            return;
        }
        prev.qSpeedTenths = qSpeedTenths;
        prev.qRpm = qRpm;
        prev.qBar = qBar;
        prev.mode = live.mode;
        prev.persp = persp;
        prev.sky = sky;
        prev.armed = armed;
        prev.nearVeh = nearVeh;
        prev.pilotedVeh = pilotedVeh;
        prev.gear = live.gear;
        prev.lights = lights;

        const next = formatHudStrings(world, live, qSpeedTenths * 0.1, qRpm, formatted, actorId);
        const nextBar: `${number}%` = `${qBar}%`;
        const nextOpacity = next.showCrosshair ? 0.92 : 0;
        const nextCardDisplay: "flex" | "none" = live.mode === "foot" ? "none" : "flex";

        batch(() => {
            if (signals.speedCardDisplaySig.value !== nextCardDisplay) signals.speedCardDisplaySig.value = nextCardDisplay;
            if (signals.modeSig.value !== next.modeLabel) signals.modeSig.value = next.modeLabel;
            if (signals.speedKmhSig.value !== next.speedText) signals.speedKmhSig.value = next.speedText;
            if (signals.rpmGearSig.value !== next.rpmGearText) signals.rpmGearSig.value = next.rpmGearText;
            if (signals.controlsSig.value !== next.controlsText) signals.controlsSig.value = next.controlsText;
            if (signals.barWidthSig.value !== nextBar) signals.barWidthSig.value = nextBar;
            if (signals.crosshairOpacitySig.value !== nextOpacity) signals.crosshairOpacitySig.value = nextOpacity;
        });
    };

    const flushRef = useRef(flushHudSignals);
    flushRef.current = flushHudSignals;
    const lastDeltaRef = useRef(1 / 60);

    useEffect(() => {
        const callbacks = play?.afterCameraRef?.current;
        if (!callbacks) return;
        const onPostStep = (): void => {
            flushRef.current(lastDeltaRef.current);
        };
        callbacks.add(onPostStep);
        return () => {
            callbacks.delete(onPostStep);
        };
    }, [play?.afterCameraRef]);

    useEffect(() => {
        let userHidden = false;
        const applyVisibility = (): void => {
            const menuOpen =
                typeof document !== "undefined" && document.documentElement.dataset.kolmoMenuOpen === "true";
            signals.hudDisplaySig.value = userHidden || menuOpen ? "none" : "flex";
        };
        applyVisibility();
        const toggleHud = (): void => {
            userHidden = !userHidden;
            applyVisibility();
        };
        const onMenuState = (): void => applyVisibility();
        const onKey = (e: KeyboardEvent): void => {
            if (e.metaKey || e.ctrlKey || e.altKey) return;
            if (e.code === "KeyH" && !e.repeat && !typingTarget()) {
                toggleHud();
            }
        };
        window.addEventListener("keydown", onKey);
        window.addEventListener("kolmo:toggle-hud", toggleHud);
        window.addEventListener("kolmo:menu-state", onMenuState);
        return () => {
            window.removeEventListener("keydown", onKey);
            window.removeEventListener("kolmo:toggle-hud", toggleHud);
            window.removeEventListener("kolmo:menu-state", onMenuState);
        };
    }, [signals]);

    useEffect(() => {
        if (typeof window === "undefined") return;
        const syncCompact = (): void => {
            const next =
                window.innerWidth < 768 || (navigator.maxTouchPoints > 0 && window.innerWidth < 1024);
            if (signals.isCompact.value !== next) {
                signals.isCompact.value = next;
            }
        };
        syncCompact();
        window.addEventListener("resize", syncCompact);
        return () => window.removeEventListener("resize", syncCompact);
    }, [signals]);

    // Flush signals at priority -1 (strictly BEFORE @react-three/uikit's priority 0 root.update())
    // so UIKit lays out and batches the current frame's values before KolmoPostPhysicsStage renders at priority 1.
    useFrame((_, rawDelta) => {
        lastDeltaRef.current = rawDelta;
        flushRef.current(rawDelta);
    }, -1);

    return (
        <group name="Kolmo_UiKitHud" userData={ECCTRL_EXCLUDE_RAY_USERDATA}>
            <Fullscreen
                display={signals.hudDisplaySig}
                flexDirection="column"
                justifyContent="flex-end"
                alignItems="center"
                paddingLeft={12}
                paddingRight={12}
                paddingBottom={16}
                paddingTop={12}
                pointerEvents="none"
            >
            <Container
                display={signals.speedCardDisplaySig}
                alignSelf="center"
                flexDirection="column"
                alignItems="center"
                gap={signals.cardGapSig}
                paddingX={signals.cardPadXSig}
                paddingY={signals.cardPadYSig}
                borderRadius={8}
                borderWidth={1}
                borderColor="rgba(255, 255, 255, 0.18)"
                backgroundColor="rgba(11, 15, 23, 0.52)"
                pointerEvents="none"
            >
                <Container flexDirection="row" alignItems="center" gap={signals.rowGapSig}>
                    <Container minWidth={signals.modeMinWSig}>
                        <Text fontSize={signals.modeFontSig} fontWeight="bold" color="#f59e0b">
                            {signals.modeSig}
                        </Text>
                    </Container>
                    <Container minWidth={signals.speedMinWSig}>
                        <Text fontSize={signals.speedFontSig} fontWeight="bold" color="#f3f4f6">
                            {signals.speedKmhSig}
                        </Text>
                    </Container>
                    <Container display={signals.desktopOnlyDisplaySig} minWidth={108}>
                        <Text fontSize={11} color="#38bdf8">
                            {signals.rpmGearSig}
                        </Text>
                    </Container>
                </Container>
                <Container width={signals.barTrackWSig} height={3} backgroundColor="rgba(255, 255, 255, 0.10)" borderRadius={1}>
                    <Container width={signals.barWidthSig} height={3} backgroundColor="#f59e0b" borderRadius={1} />
                </Container>
                <Container display={signals.desktopOnlyDisplaySig}>
                    <Text fontSize={10} color="#9ca3af">
                        {signals.controlsSig}
                    </Text>
                </Container>
            </Container>

            <Container
                positionType="absolute"
                positionLeft="50%"
                positionTop="50%"
                transformTranslateX={-3}
                transformTranslateY={-3}
                width={6}
                height={6}
                borderRadius={3}
                borderWidth={1.5}
                borderColor="#f8fafc"
                opacity={signals.crosshairOpacitySig}
                pointerEvents="none"
            />
            </Fullscreen>
        </group>
    );
}

/**
 * Fallback DOM HUD when `<Hud />` is mounted outside `<Game>` (`<Canvas>`).
 */
function DomSignalHud({ world, actorId }: { readonly world: World; readonly actorId?: string }): React.JSX.Element {
    const nodeRef = useRef<HTMLDivElement | null>(null);
    const xhairRef = useRef<HTMLDivElement | null>(null);
    const scratch = useMemo(createHudScratch, []);
    const formatted = useMemo(createFormattedHudStrings, []);
    const smoothState = useRef({ speed: 0, rpm: 0 });
    const speedSig = useMemo(() => signal("0.0 KM/H"), []);

    useEffect(() => {
        let frame = 0;
        let lastTs = performance.now();
        const paint = (now: number): void => {
            const dt = Math.min(Math.max((now - lastTs) * 0.001, 0), 0.1);
            lastTs = now;
            const live = readPilotTelemetry(world, scratch, actorId);
            damp(smoothState.current, "speed", live.speedKmh, 0.08, dt);
            damp(smoothState.current, "rpm", live.rpm, 0.08, dt);
            const next = formatHudStrings(world, live, smoothState.current.speed, smoothState.current.rpm, formatted, actorId);
            speedSig.value = next.speedText;
            if (nodeRef.current) {
                nodeRef.current.textContent = `${next.modeLabel} · ${speedSig.value} · ${next.rpmGearText} · ${next.controlsText}`;
            }
            if (xhairRef.current) {
                xhairRef.current.style.display = next.showCrosshair ? "block" : "none";
            }
            frame = window.requestAnimationFrame(paint);
        };
        frame = window.requestAnimationFrame(paint);
        return () => window.cancelAnimationFrame(frame);
    }, [world, actorId, scratch, formatted, speedSig]);

    return (
        <>
            <div
                ref={nodeRef}
                data-kolmo-hud="true"
                style={{
                    position: "fixed",
                    top: "calc(max(12px, env(safe-area-inset-top)) + var(--kolmo-header-offset, 0px))",
                    left: "max(12px, env(safe-area-inset-left))",
                    zIndex: 10,
                    padding: "7px 11px",
                    borderRadius: 4,
                    border: "1px solid rgba(148, 163, 184, 0.22)",
                    background: "rgba(16, 20, 26, 0.88)",
                    color: "#e6eaf0",
                    font: "600 12px/1.35 ui-monospace, SFMono-Regular, Menlo, monospace",
                    fontVariantNumeric: "tabular-nums",
                    letterSpacing: "-0.01em",
                    pointerEvents: "none",
                }}
            />
            <div
                ref={xhairRef}
                data-kolmo-hud="true"
                style={{
                    position: "fixed",
                    left: "50%",
                    top: "50%",
                    width: 6,
                    height: 6,
                    marginLeft: -3,
                    marginTop: -3,
                    borderRadius: "50%",
                    border: "1.5px solid rgba(248, 250, 252, 0.9)",
                    boxShadow: "0 0 0 1px rgba(15, 23, 42, 0.65)",
                    pointerEvents: "none",
                    zIndex: 10,
                }}
            />
        </>
    );
}

export function Hud({ world = kolmoWorld, actorId }: HudProps = {}): React.JSX.Element {
    const insideGame = useContext(PlayContext) !== null;
    return insideGame ? <UiKitHud world={world} actorId={actorId} /> : <DomSignalHud world={world} actorId={actorId} />;
}
