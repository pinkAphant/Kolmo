import { useShallow } from "zustand/react/shallow";
import { useStore } from "zustand";
import { Volume2, VolumeX, Apple, Droplets, Mountain, Trees, Package, Navigation } from "lucide-react";
import type { Expedition } from "./expedition.ts";

function press(code: string) {
    window.dispatchEvent(new KeyboardEvent("keydown", { code }));
    window.dispatchEvent(new KeyboardEvent("keyup", { code }));
}

type Props = { run: Expedition };

function Route({ run }: Props) {
    const s = useStore(run.display, useShallow(({ zone, next, meters }) => ({ zone, next, meters })));
    return <div className="trail-route">
        <strong><Navigation size={15} />{s.zone}</strong>
        <span>{s.next} · {s.meters} m</span>
    </div>;
}

function SoundControl({ run }: Props) {
    const muted = useStore(run.audio, s => s.muted);
    return <button type="button" aria-label={muted ? "Enable sound" : "Mute sound"} title={muted ? "Enable sound" : "Mute sound"}
        onClick={() => run.audio.setState({ muted: !muted })}>
        {muted ? <VolumeX /> : <Volume2 />}
    </button>;
}

function Pack({ run }: Props) {
    const s = useStore(run.display, useShallow(({ food, water, wood, stone, meals }) => ({ food, water, wood, stone, meals })));
    return <div className="trail-pack">
        <span className={s.food < 25 ? "low" : ""} title="Food"><Apple />{s.food}</span>
        <span className={s.water < 25 ? "low" : ""} title="Water"><Droplets />{s.water}</span>
        <span title="Wood"><Trees />{s.wood}</span>
        <span title="Stone"><Mountain />{s.stone}</span>
        <button type="button" onClick={() => press("KeyN")} aria-label="Use ration" title="Use ration (N)"><Package />{s.meals} <kbd>N</kbd></button>
        <SoundControl run={run} />
    </div>;
}

function Action({ run }: Props) {
    const s = useStore(run.display, useShallow(({ action, notice }) => ({ action, notice })));
    return <div className="trail-action" role="status">
            {s.notice ? <span>{s.notice}</span> : s.action && <button type="button"
                onClick={() => press("Key" + s.action[0])}><kbd>{s.action[0]}</kbd>{s.action.slice(3)}</button>}
    </div>;
}

export function TrailHud({ run }: Props) {
    const ready = useStore(run.display, s => s.ready);
    if (!ready) return <div className="trail-loading">Arriving on Kolmo Island…</div>;
    return <div className="trail" data-kolmo-hud="">
        <Route run={run} />
        <Pack run={run} />
        <Action run={run} />
    </div>;
}
