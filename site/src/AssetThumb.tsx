import { useEffect, useRef, useState } from "react";
import { thumbnails, type Thumbnail, type Result } from "./ThumbnailCache.ts";

export function AssetThumb({ source, alt, priority = 1 }: { source: Thumbnail; alt: string; priority?: number }) {
    const target = useRef<HTMLSpanElement>(null);
    const [result, setResult] = useState<{ key: string; value: Result }>();
    const value = result?.key === source.key ? result.value : undefined;
    useEffect(() => {
        if (value) return;
        let active = true;
        let stop: (() => void) | undefined;
        const observer = new IntersectionObserver(([entry]) => {
            if (!active) return;
            if (!entry.isIntersecting) {
                stop?.();
                stop = undefined;
                return;
            }
            stop ??= thumbnails.subscribe(source, value => setResult({ key: source.key, value }), priority);
        }, { root: target.current!.closest(".library-scroll, .project-asset-list, .kolmo-inv-grid-wrap"), rootMargin: "100px 0px" });
        observer.observe(target.current!);
        return () => { active = false; observer.disconnect(); stop?.(); };
    }, [source.key, priority, value]);
    return <span ref={target} className="asset-thumb">
        {!value ? <span className="asset-loading" aria-label="Loading preview" /> :
            "url" in value ? <img src={value.url} alt={alt} draggable={false} /> :
            <span title={value.error} role="button" tabIndex={0} onClick={e => {
                e.stopPropagation();
                setResult(undefined);
            }} onKeyDown={e => {
                if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.currentTarget.click(); }
            }}>Retry preview</span>}
    </span>;
}
