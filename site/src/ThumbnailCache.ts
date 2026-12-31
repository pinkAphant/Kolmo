import type { Object3D } from "three";
import { renderThumbnail } from "./thumbnailStudio.ts";

export type Preview = { scene: Object3D; dispose: () => void };
export interface Thumbnail {
    key: string;
    // Decode at most three files concurrently. Defer synchronous CAD to the render frame.
    load?: (signal: AbortSignal) => Promise<Preview>;
    build?: () => Preview;
}
export type Result = { url: string } | { error: string };
type Listener = (result: Result) => void;
type Job = {
    id: string;
    source: Thumbnail;
    listeners: Map<Listener, number>;
    controller: AbortController;
    loading?: boolean;
    preview?: Preview;
};
const version = "studio-1/";

export function createThumbnailCache(render = renderThumbnail, capacity = 192) {
    const jobs = new Map<string, Job>();
    const images = new Map<string, string>();
    let active = 0;
    let frame = false;

    function finish(job: Job, result: Result) {
        if (jobs.get(job.id) !== job) return;
        jobs.delete(job.id);
        if ("url" in result) {
            images.set(job.id, result.url);
            if (images.size > capacity) images.delete(images.keys().next().value!);
        }
        for (const fn of job.listeners.keys()) fn(result);
        job.listeners.clear();
    }

    function next(download: boolean) {
        let best: Job | undefined;
        let score = -Infinity;
        for (const job of jobs.values()) {
            if (job.loading || Boolean(job.source.load && !job.preview) !== download) continue;
            const priority = Math.max(...job.listeners.values());
            if (priority > score) { score = priority; best = job; }
        }
        return best;
    }

    async function load(job: Job) {
        job.loading = true;
        active++;
        try {
            const preview = await job.source.load!(job.controller.signal);
            if (job.controller.signal.aborted) preview.dispose();
            else job.preview = preview;
        } catch (error) {
            finish(job, { error: String(error) });
        } finally {
            job.loading = false;
            active--;
            pump();
        }
    }

    function draw() {
        frame = false;
        const job = next(false);
        if (!job) return;
        try {
            const preview = job.preview ?? job.source.build!();
            try { finish(job, { url: render(preview.scene) }); }
            finally { preview.dispose(); }
        } catch (error) {
            finish(job, { error: String(error) });
        } finally { pump(); }
    }

    function pump() {
        // Decoded scenes count toward the limit until drawn, even in a background tab.
        let free = 3 - active;
        for (const job of jobs.values()) if (job.preview) free--;
        while (free-- > 0) {
            const job = next(true);
            if (!job) break;
            void load(job);
        }
        if (!frame && next(false)) {
            frame = true;
            requestAnimationFrame(draw);
        }
    }

    function subscribe(source: Thumbnail, fn: Listener, priority = 1): () => void {
        const id = version + source.key;
        const hit = images.get(id);
        if (hit) {
            images.delete(id);
            images.set(id, hit);
            fn({ url: hit });
            return () => {};
        }
        let job = jobs.get(id);
        if (!job) {
            job = { id, source, controller: new AbortController(), listeners: new Map() };
            jobs.set(id, job);
        }
        job.listeners.set(fn, priority);
        queueMicrotask(pump);
        return () => {
            job.listeners.delete(fn);
            if (job.listeners.size || jobs.get(id) !== job) return;
            jobs.delete(id);
            job.controller.abort();
            job.preview?.dispose();
            pump();
        };
    }
    return { subscribe, stats: () => ({ active, pending: jobs.size, cached: images.size }) };
}
export const thumbnails = createThumbnailCache();
