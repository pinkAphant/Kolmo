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

export interface TabularSpeedDigits {
    readonly speedInt: number;
    readonly hundreds: string;
    readonly tens: string;
    readonly ones: string;
}

/**
 * Quantizes smoothed `km/h` into an integer with a `±0.65 km/h` Schmitt-trigger deadband
 * (snapping `< 0.4 km/h` cleanly to `0`) and decomposes it into 3 fixed-slot digit strings
 * so proportional MSDF glyphs in `@react-three/uikit` exhibit `0.000 px` horizontal jitter.
 */
export function quantizeTabularSpeedDigits(
    smoothSpeedKmh: number,
    prevSpeedInt: number,
): TabularSpeedDigits {
    const clamped = Number.isFinite(smoothSpeedKmh) ? Math.max(0, Math.min(999, smoothSpeedKmh)) : 0;
    let speedInt: number;
    if (clamped < 0.4) {
        speedInt = 0;
    } else if (prevSpeedInt >= 0 && Math.abs(clamped - prevSpeedInt) < 0.65) {
        speedInt = prevSpeedInt;
    } else {
        speedInt = Math.round(clamped);
    }
    const hundreds = speedInt >= 100 ? String(Math.floor(speedInt / 100) % 10) : "";
    const tens = speedInt >= 10 ? String(Math.floor(speedInt / 10) % 10) : "";
    const ones = String(speedInt % 10);
    return { speedInt, hundreds, tens, ones };
}

export function formatVehicleGearBadge(gear: number): string {
    if (!Number.isFinite(gear) || gear === 0) return "N";
    if (gear < 0) return "R";
    return `G${Math.round(gear)}`;
}

function readOverlayHidden(): boolean {
    if (typeof document === "undefined") return false;
    return (
        document.documentElement.dataset.kolmoMenuOpen === "true" ||
        document.documentElement.dataset.kolmoStudioOpen === "true"
    );
}

function readViewportTopClearancePx(): number {
    if (typeof window === "undefined" || typeof document === "undefined") return 0;
    const style = window.getComputedStyle(document.documentElement);
    const headerOffset = Number.parseFloat(style.getPropertyValue("--kolmo-header-offset")) || 0;
    const explicitSafeTop = Number.parseFloat(style.getPropertyValue("--kolmo-safe-top")) || 0;
    let measuredSafeTop = explicitSafeTop;
    if (measuredSafeTop <= 0 && document.body) {
        const probe = document.createElement("div");
        probe.style.cssText =
            "position:fixed;top:0;left:0;height:env(safe-area-inset-top,0px);width:0;visibility:hidden;pointer-events:none;";
        document.body.appendChild(probe);
        measuredSafeTop = probe.getBoundingClientRect().height || 0;
        probe.remove();
    }
    return Math.max(0, Math.round(headerOffset + measuredSafeTop));
}

/**
 * Inside `<Game>` (`<Canvas>`): `@react-three/uikit` `<Fullscreen>` HUD driven directly by
 * `@preact/signals-core` `signal(...)` + `computed(...)` + `batch(...)`, explicit outer `<Container width>`,
 * and 3 fixed-width centered digit cells so proportional MSDF glyphs never shift adjacent telemetry columns.
 */
function UiKitHud({ world, actorId }: { readonly world: World; readonly actorId?: string }): React.JSX.Element {
    const scratch = useMemo(createHudScratch, []);
    const smoothState = useRef({ speed: 0, rpm: 0, throttlePct: 0 });
    const prevKeyRef = useRef({
        speedInt: -1,
        qRpm: -1,
        qBar: -1,
        mode: "",
        persp: "",
        sky: "",
        armed: "",
        nearVeh: "",
        pilotedVeh: "",
        gear: -99,
        lights: -1,
    });
    const signals = useMemo(() => {
        const isCompact = signal<boolean>(
            typeof window !== "undefined"
                ? window.innerWidth < 768 || (navigator.maxTouchPoints > 0 && window.innerWidth < 1024)
                : false,
        );
        const isNarrowPortrait = signal<boolean>(
            typeof window !== "undefined"
                ? window.innerWidth < 560 && window.innerHeight > window.innerWidth
                : false,
        );
        const topClearancePx = signal<number>(readViewportTopClearancePx());
        return {
            isCompact,
            isNarrowPortrait,
            topClearancePx,
            fullscreenJustifySig: computed<"flex-start" | "flex-end">(() =>
                isNarrowPortrait.value ? "flex-start" : "flex-end",
            ),
            fullscreenPadTopSig: computed(() =>
                isNarrowPortrait.value
                    ? Math.max(152, topClearancePx.value + 148)
                    : Math.max(12, topClearancePx.value + 12),
            ),
            fullscreenPadBottomSig: computed(() => (isNarrowPortrait.value ? 12 : isCompact.value ? 12 : 18)),
            cardWidthSig: computed(() => (isCompact.value ? 220 : 324)),
            cardGapSig: computed(() => (isCompact.value ? 4 : 5)),
            cardPadXSig: computed(() => (isCompact.value ? 10 : 14)),
            cardPadYSig: computed(() => (isCompact.value ? 6 : 8)),
            titleMaxWSig: computed(() => (isCompact.value ? 104 : 180)),
            titleFontSig: computed(() => (isCompact.value ? 11 : 12.5)),
            gearWSig: computed(() => (isCompact.value ? 23 : 26)),
            gearHSig: computed(() => (isCompact.value ? 16 : 18)),
            gearFontSig: computed(() => (isCompact.value ? 9.5 : 10.5)),
            speedColWSig: computed(() => (isCompact.value ? 58 : 68)),
            digitCellWSig: computed(() => (isCompact.value ? 8.5 : 10)),
            digitFontSig: computed(() => (isCompact.value ? 13 : 15)),
            unitWSig: computed(() => (isCompact.value ? 26 : 30)),
            unitFontSig: computed(() => (isCompact.value ? 9.5 : 10.5)),
            desktopOnlyDisplaySig: computed<"flex" | "none">(() => (isCompact.value ? "none" : "flex")),
            vehicleNameSig: signal("Vehicle"),
            gearBadgeSig: signal("G1"),
            d2Sig: signal(""),
            d1Sig: signal(""),
            d0Sig: signal("0"),
            controlsSig: signal("V view · N day · L lights on"),
            barWidthSig: signal<`${number}%`>("0%"),
            crosshairOpacitySig: signal(1),
            hudDisplaySig: signal<"flex" | "none">("flex"),
            speedCardDisplaySig: signal<"flex" | "none">("none"),
        };
    }, []);

    const flushHudSignals = (rawDelta: number): void => {
        const dt = Math.min(Math.max(rawDelta, 0), 0.1);
        const live = readPilotTelemetry(world, scratch, actorId);
        damp(smoothState.current, "speed", live.speedKmh, 0.1, dt);
        damp(smoothState.current, "rpm", live.rpm, 0.1, dt);
        damp(smoothState.current, "throttlePct", Math.abs(live.throttle) * 100, 0.08, dt);

        const prev = prevKeyRef.current;
        const tab = quantizeTabularSpeedDigits(smoothState.current.speed, prev.speedInt);
        const qRpm = Math.max(0, Math.round(smoothState.current.rpm / 25) * 25);
        const qBar = Math.round(Math.max(0, Math.min(100, smoothState.current.throttlePct)));

        const actorEnt = actorId ? findActorById(world, actorId) : world.queryFirst(ActorTrait);
        const actorSession = actorId && actorEnt?.isAlive() ? actorEnt.get(ActorSessionTrait) : undefined;
        const session = actorSession ?? world.get(WorldSessionTrait);
        const persp = session?.perspective ?? "fps";
        const armed = world.has(ToolgunTrait) ? world.get(ToolgunTrait)?.armedName ?? "" : "";
        const sky = world.has(SkyTrait) ? world.get(SkyTrait)?.sky ?? "day" : "day";
        const nearVeh = session?.nearVehicleLabel ?? "";
        const pilotedVeh = (live.vehicleLabel || session?.pilotedVehicleLabel || "Vehicle").trim();
        let lights = -1;
        if (live.mode !== "foot") {
            const vEnt = actorEnt && actorEnt.isAlive() ? actorEnt.targetFor(PilotLink) : undefined;
            lights = vEnt && vEnt.isAlive() ? (vEnt.get(VehicleTrait)?.headlightsOn ?? true ? 1 : 0) : 1;
        }

        if (
            prev.speedInt === tab.speedInt &&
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
        prev.speedInt = tab.speedInt;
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

        const effectiveMode = actorId ? live.mode : (session?.mode ?? "foot");
        const showCrosshair = effectiveMode === "foot" && persp === "fps";
        const nextGear = formatVehicleGearBadge(live.gear);
        const nextControls =
            lights >= 0
                ? `V view · N ${sky} · L lights ${lights ? "on" : "off"}`
                : `V view · N ${sky}`;
        const nextBar: `${number}%` = `${qBar}%`;
        const nextOpacity = showCrosshair ? 0.92 : 0;
        const nextCardDisplay: "flex" | "none" = live.mode === "foot" ? "none" : "flex";

        batch(() => {
            if (signals.speedCardDisplaySig.value !== nextCardDisplay) signals.speedCardDisplaySig.value = nextCardDisplay;
            if (signals.vehicleNameSig.value !== pilotedVeh) signals.vehicleNameSig.value = pilotedVeh;
            if (signals.gearBadgeSig.value !== nextGear) signals.gearBadgeSig.value = nextGear;
            if (signals.d2Sig.value !== tab.hundreds) signals.d2Sig.value = tab.hundreds;
            if (signals.d1Sig.value !== tab.tens) signals.d1Sig.value = tab.tens;
            if (signals.d0Sig.value !== tab.ones) signals.d0Sig.value = tab.ones;
            if (signals.controlsSig.value !== nextControls) signals.controlsSig.value = nextControls;
            if (signals.barWidthSig.value !== nextBar) signals.barWidthSig.value = nextBar;
            if (signals.crosshairOpacitySig.value !== nextOpacity) signals.crosshairOpacitySig.value = nextOpacity;
        });
    };

    const flushRef = useRef(flushHudSignals);
    flushRef.current = flushHudSignals;

    useEffect(() => {
        let userHidden = false;
        const applyVisibility = (): void => {
            signals.hudDisplaySig.value = userHidden || readOverlayHidden() ? "none" : "flex";
        };
        applyVisibility();
        const onToggleHud = (): void => {
            userHidden = !userHidden;
            applyVisibility();
        };
        const onMenuState = (): void => applyVisibility();
        const onKey = (e: KeyboardEvent): void => {
            if (e.metaKey || e.ctrlKey || e.altKey) return;
            if (readOverlayHidden()) return;
            if (e.code === "KeyH" && !e.repeat && !typingTarget()) {
                window.dispatchEvent(new CustomEvent("kolmo:toggle-hud"));
            }
        };
        window.addEventListener("keydown", onKey);
        window.addEventListener("kolmo:toggle-hud", onToggleHud);
        window.addEventListener("kolmo:menu-state", onMenuState);
        return () => {
            window.removeEventListener("keydown", onKey);
            window.removeEventListener("kolmo:toggle-hud", onToggleHud);
            window.removeEventListener("kolmo:menu-state", onMenuState);
        };
    }, [signals]);

    useEffect(() => {
        if (typeof window === "undefined") return;
        const syncCompact = (): void => {
            const nextCompact =
                window.innerWidth < 768 || (navigator.maxTouchPoints > 0 && window.innerWidth < 1024);
            const nextNarrow = window.innerWidth < 560 && window.innerHeight > window.innerWidth;
            const nextClearance = readViewportTopClearancePx();
            batch(() => {
                if (signals.isCompact.value !== nextCompact) signals.isCompact.value = nextCompact;
                if (signals.isNarrowPortrait.value !== nextNarrow) signals.isNarrowPortrait.value = nextNarrow;
                if (signals.topClearancePx.value !== nextClearance) signals.topClearancePx.value = nextClearance;
            });
        };
        syncCompact();
        window.addEventListener("resize", syncCompact);
        return () => window.removeEventListener("resize", syncCompact);
    }, [signals]);

    // Flush signals at priority -1 (strictly BEFORE @react-three/uikit's priority 0 root.update())
    // so UIKit lays out and batches the current frame's values before KolmoPostPhysicsStage renders at priority 1.
    useFrame((_, rawDelta) => {
        flushRef.current(rawDelta);
    }, -1);

    return (
        <group name="Kolmo_UiKitHud" userData={ECCTRL_EXCLUDE_RAY_USERDATA}>
            <Fullscreen
                display={signals.hudDisplaySig}
                flexDirection="column"
                justifyContent={signals.fullscreenJustifySig}
                alignItems="center"
                paddingLeft={12}
                paddingRight={12}
                paddingBottom={signals.fullscreenPadBottomSig}
                paddingTop={signals.fullscreenPadTopSig}
                pointerEvents="none"
            >
            <Container
                display={signals.speedCardDisplaySig}
                width={signals.cardWidthSig}
                alignSelf="center"
                flexDirection="column"
                alignItems="stretch"
                gap={signals.cardGapSig}
                paddingX={signals.cardPadXSig}
                paddingY={signals.cardPadYSig}
                borderRadius={9}
                borderWidth={1}
                borderColor="rgba(255, 255, 255, 0.16)"
                backgroundColor="rgba(10, 15, 23, 0.50)"
                pointerEvents="none"
            >
                <Container width="100%" flexDirection="row" justifyContent="space-between" alignItems="center" gap={6}>
                    <Container flexDirection="row" alignItems="center" gap={6} flexShrink={1} overflow="hidden">
                        <Container maxWidth={signals.titleMaxWSig} overflow="hidden">
                            <Text fontSize={signals.titleFontSig} fontWeight="bold" color="#f8fafc">
                                {signals.vehicleNameSig}
                            </Text>
                        </Container>
                        <Container
                            width={signals.gearWSig}
                            height={signals.gearHSig}
                            justifyContent="center"
                            alignItems="center"
                            borderRadius={4}
                            backgroundColor="rgba(245, 158, 11, 0.20)"
                            flexShrink={0}
                        >
                            <Text fontSize={signals.gearFontSig} fontWeight="bold" color="#fbbf24">
                                {signals.gearBadgeSig}
                            </Text>
                        </Container>
                    </Container>
                    <Container
                        width={signals.speedColWSig}
                        flexDirection="row"
                        justifyContent="flex-end"
                        alignItems="baseline"
                        flexShrink={0}
                    >
                        <Container width={signals.digitCellWSig} justifyContent="center" alignItems="center">
                            <Text fontSize={signals.digitFontSig} fontWeight="bold" color="#ffffff">
                                {signals.d2Sig}
                            </Text>
                        </Container>
                        <Container width={signals.digitCellWSig} justifyContent="center" alignItems="center">
                            <Text fontSize={signals.digitFontSig} fontWeight="bold" color="#ffffff">
                                {signals.d1Sig}
                            </Text>
                        </Container>
                        <Container width={signals.digitCellWSig} justifyContent="center" alignItems="center">
                            <Text fontSize={signals.digitFontSig} fontWeight="bold" color="#ffffff">
                                {signals.d0Sig}
                            </Text>
                        </Container>
                        <Container marginLeft={3} width={signals.unitWSig} justifyContent="flex-start">
                            <Text fontSize={signals.unitFontSig} color="#94a3b8">
                                km/h
                            </Text>
                        </Container>
                    </Container>
                </Container>
                <Container width="100%" height={3} backgroundColor="rgba(255, 255, 255, 0.12)" borderRadius={1.5}>
                    <Container width={signals.barWidthSig} height={3} backgroundColor="#f59e0b" borderRadius={1.5} />
                </Container>
                <Container display={signals.desktopOnlyDisplaySig}>
                    <Text fontSize={10} color="#94a3b8">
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
        let userHidden = false;
        let frame = 0;
        let lastTs = performance.now();

        const isHidden = (): boolean => userHidden || readOverlayHidden();

        const stopLoop = (): void => {
            if (frame !== 0) {
                window.cancelAnimationFrame(frame);
                frame = 0;
            }
        };

        const paint = (now: number): void => {
            frame = 0;
            if (isHidden()) return;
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

        const syncVisibility = (): void => {
            const hidden = isHidden();
            if (nodeRef.current) nodeRef.current.style.display = hidden ? "none" : "block";
            if (xhairRef.current && hidden) xhairRef.current.style.display = "none";
            if (hidden) {
                stopLoop();
            } else if (frame === 0) {
                lastTs = performance.now();
                frame = window.requestAnimationFrame(paint);
            }
        };

        const onToggleHud = (): void => {
            userHidden = !userHidden;
            syncVisibility();
        };
        const onMenuState = (): void => syncVisibility();
        const onKey = (e: KeyboardEvent): void => {
            if (e.metaKey || e.ctrlKey || e.altKey) return;
            if (readOverlayHidden()) return;
            if (e.code === "KeyH" && !e.repeat && !typingTarget()) {
                window.dispatchEvent(new CustomEvent("kolmo:toggle-hud"));
            }
        };

        syncVisibility();
        window.addEventListener("keydown", onKey);
        window.addEventListener("kolmo:toggle-hud", onToggleHud);
        window.addEventListener("kolmo:menu-state", onMenuState);
        return () => {
            stopLoop();
            window.removeEventListener("keydown", onKey);
            window.removeEventListener("kolmo:toggle-hud", onToggleHud);
            window.removeEventListener("kolmo:menu-state", onMenuState);
        };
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
