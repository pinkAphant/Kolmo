import { useEffect, useRef } from "react";
import { Volume2, VolumeX, X } from "lucide-react";
import { createStore, useStore } from "zustand";
import type { Expedition } from "./expedition.ts";

declare const __KOLMO_SOUNDTRACK__: string | null;
const recording = __KOLMO_SOUNDTRACK__;
const levelKey = "kolmo.music.volume";
const defaultLevel = 8;

export function createSoundtrack() {
    let volume = defaultLevel;
    try {
        const stored = localStorage.getItem(levelKey);
        if (stored && /^\d{1,3}$/.test(stored)) volume = Math.min(100, Number(stored));
    } catch { /* The controls also work with session-only storage. */ }
    return createStore(() => ({ file: null as File | null, volume }));
}
type Music = ReturnType<typeof createSoundtrack>;

export function AudioSettings({ music }: { music: Music }) {
    const dialog = useRef<HTMLDialogElement>(null);
    const { volume, file } = useStore(music);
    const lastVolume = useRef(volume || defaultLevel);
    function setVolume(value: number) {
        if (value) lastVolume.current = value;
        music.setState({ volume: value });
        try { localStorage.setItem(levelKey, String(value)); } catch { /* session only */ }
    }
    return <>
        <button type="button" className="kolmo-menu-row" onClick={() => dialog.current?.showModal()}>
            <Volume2 size={18} strokeWidth={1.6} /> Audio settings
        </button>
        <dialog ref={dialog} className="kolmo-audio" aria-label="Audio settings">
            <header>Audio settings<button aria-label="Close settings" onClick={() => dialog.current?.close()}><X size={18} /></button></header>
            <label>Music volume
                <input aria-label="Music volume" type="range" min={0} max={100} value={volume} onChange={e => setVolume(e.target.valueAsNumber)} />
                <output>{volume}%</output>
            </label>
            <button type="button" onClick={() => setVolume(volume ? 0 : lastVolume.current)}>
                {volume ? <Volume2 size={16} /> : <VolumeX size={16} />} {volume ? "Mute music" : "Enable music"}
            </button>
            {file ? <><p>{file.name}</p><button type="button" onClick={() => music.setState({ file: null })}>
                {recording ? "Restore game music" : "Remove local track"}
            </button></> : <label>Use a local audio file for this session
                <input type="file" accept="audio/*" aria-label="Local soundtrack" onChange={e => {
                    const next = e.target.files?.[0];
                    if (next) music.setState({ file: next });
                    e.target.value = "";
                }} />
            </label>}
        </dialog>
    </>;
}

/** Keep one transport across menu transitions. Only switching tracks resets its playhead. */
export function Soundtrack({ music, run, playing }: { music: Music; run: Expedition; playing: boolean }) {
    const player = useRef<HTMLAudioElement>(null);
    const { file, volume } = useStore(music);
    const muted = useStore(run.audio, state => state.muted);
    const enabled = playing && volume > 0 && Boolean(file || recording);

    useEffect(() => {
        const audio = player.current!;
        const url = file ? URL.createObjectURL(file) : recording;
        if (!url) return;
        audio.src = url;
        return () => {
            audio.pause();
            audio.removeAttribute("src");
            audio.load();
            if (file) URL.revokeObjectURL(url);
        };
    }, [file]);

    useEffect(() => { player.current!.volume = volume / 100; }, [volume]);

    useEffect(() => {
        if (!enabled) return;
        const audio = player.current!;
        const controller = new AbortController();
        const { signal } = controller;
        function sync() {
            window.removeEventListener("pointerdown", sync);
            window.removeEventListener("keydown", sync);
            if (document.hidden) {
                audio.pause();
                return;
            }
            void audio.play().catch(error => {
                if (signal.aborted || error.name === "AbortError") return;
                if (error.name === "NotAllowedError") {
                    window.addEventListener("pointerdown", sync, { once: true, signal });
                    window.addEventListener("keydown", sync, { once: true, signal });
                } else run.tell("Could not play the soundtrack");
            });
        }
        document.addEventListener("visibilitychange", sync, { signal });
        sync();
        return () => {
            controller.abort();
            audio.pause();
        };
    }, [enabled, file, run]);

    return <audio ref={player} data-kolmo-soundtrack="" preload="none" muted={muted} loop />;
}
