import { useEffect, useLayoutEffect, useRef } from "react";

export function useStrictModeDispose<T>(
    resource: T | null | undefined,
    dispose: (resource: T) => void,
): void {
    const pending = useRef(new Map<T,ReturnType<typeof setTimeout>>());
    const disposeRef = useRef(dispose);
    useLayoutEffect(() => { disposeRef.current = dispose; }, [dispose]);

    useEffect(() => {
        if (resource == null) return;
        const tasks=pending.current;
        clearTimeout(tasks.get(resource));
        tasks.delete(resource);
        const release=disposeRef.current;
        return () => {
            tasks.set(resource,setTimeout(()=>{
                tasks.delete(resource);
                release(resource);
            },0));
        };
    }, [resource]);
}
