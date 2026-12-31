// Place only the caption. The projected Drei target and its raycast stay at the CAD point.
type Rect = { x: number; y: number; w: number; h: number };
const intersects = (a: Rect, b: Rect) =>
    Math.abs(a.x - b.x) < (a.w + b.w) / 2 + 3 && Math.abs(a.y - b.y) < (a.h + b.h) / 2 + 3;

function positionLabels(main: HTMLElement) {
    const frame = main.getBoundingClientRect();
    const footer = main.querySelector("footer")?.getBoundingClientRect();
    const top = main.querySelector(".cad-selection")?.getBoundingClientRect().bottom ?? frame.top;
    const bottom = footer?.top ?? frame.bottom;
    const pins = Array.from(main.querySelectorAll<HTMLButtonElement>(".cad-pin"), button => {
        const span = button.querySelector("span")!;
        const box = button.getBoundingClientRect();
        return {
            x: box.x + box.width / 2, y: box.y + box.height / 2,
            w: span.offsetWidth, h: span.offsetHeight, span,
            selected: button.getAttribute("aria-pressed") === "true",
        };
    }).filter(p => p.w && p.h);
    const occupied: Rect[] = pins.map(({ x, y }) => ({ x, y, w: 20, h: 20 }));
    // Give a selected target first choice, then place longer captions before short ones.
    pins.sort((a,b) => Number(b.selected) - Number(a.selected) || b.w - a.w);
    const center = (frame.left + frame.right) / 2;
    for (const { x, y, w, h, span } of pins) {
        const out = x < center ? -1 : 1;
        const up = y < (top + bottom) / 2 ? -1 : 1;
        let placed: Rect | undefined;
        if (x >= frame.left && x <= frame.right && y >= frame.top && y <= frame.bottom) {
            for (let row = 0; row < 6 && !placed; row++) {
                const dy = (14 + h / 2 + row * (h + 4)) * up;
                const dx = (15 + w / 2 + row * 12) * out;
                for (const [u, v] of [[0, dy], [dx, 0], [dx, dy], [0, -dy], [-dx, 0],
                    [dx, -dy], [-dx, dy], [-dx, -dy]]) {
                    const rect = { x: x + u, y: y + v, w, h };
                    if (rect.x - w / 2 < frame.left + 4 || rect.x + w / 2 > frame.right - 4 ||
                        rect.y - h / 2 < top + 4 || rect.y + h / 2 > bottom - 4 ||
                        occupied.some(other => intersects(rect, other))) continue;
                    placed = rect;
                    break;
                }
            }
        }
        span.style.visibility = placed ? "visible" : "hidden";
        if (!placed) continue;
        occupied.push(placed);
        const dx = placed.x - x, dy = placed.y - y;
        span.style.transform = 'translate(calc(-50% + ' + dx + 'px),calc(-50% + ' + dy + 'px))';
        // Stop the leader at the label border so it cannot run behind the lettering.
        const edge = Math.min(w / (2 * Math.abs(dx)), h / (2 * Math.abs(dy)));
        span.style.setProperty("--anchor-x", -dx * edge + "px");
        span.style.setProperty("--anchor-y", -dy * edge + "px");
        span.style.setProperty("--leader", Math.max(0, Math.hypot(dx,dy) * (1 - edge) - 9) + "px");
        span.style.setProperty("--angle", Math.atan2(-dy, -dx) + "rad");
    }
}

export function watchPinLabels(main: HTMLElement) {
    // Drei projects Html into transformed DOM wrappers on orbit, zoom and fit edits.
    // Batch reads across the viewport once per frame. Ignore our own caption writes.
    let pending = 0;
    function schedule() {
        if (!pending) pending = requestAnimationFrame(() => {
            pending = 0;
            positionLabels(main);
        });
    }
    const changes = new MutationObserver(records => {
        if (records.some(record => !(record.target instanceof HTMLSpanElement))) schedule();
    });
    changes.observe(main, { childList: true, subtree: true, attributeFilter: ["style", "aria-pressed"] });
    const resize = new ResizeObserver(schedule);
    resize.observe(main);
    schedule();
    return () => {
        cancelAnimationFrame(pending);
        changes.disconnect();
        resize.disconnect();
    };
}
