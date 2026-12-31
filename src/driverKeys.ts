/** Control itself is a descent key. Ignore shortcuts without losing key releases. */
export function isDriverShortcut(event: KeyboardEvent): boolean {
    return event.metaKey || event.altKey ||
        (event.ctrlKey && event.code !== "ControlLeft" && event.code !== "ControlRight");
}
