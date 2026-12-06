import assert from "node:assert/strict";
import test from "node:test";
import { Helm, attachKeyboard } from "./input.js";

test("W and S are throttle, D and A are the rudder, and the arrow keys do the same", () => {
    const h = new Helm();
    assert.deepEqual(h.read(), { throttle: 0, steer: 0 });
    h.press("KeyW");
    h.press("KeyD");
    assert.deepEqual(h.read(), { throttle: 1, steer: 1 });
    h.release("KeyW");
    h.release("KeyD");
    h.press("ArrowDown");
    h.press("ArrowLeft");
    assert.deepEqual(h.read(), { throttle: -1, steer: -1 });
});

test("opposite keys cancel, and holding both ways of one axis through two keys does not exceed 1", () => {
    const h = new Helm();
    h.press("KeyW");
    h.press("KeyS");
    assert.equal(h.read().throttle, 0);
    h.release("KeyS");
    h.press("ArrowUp");
    assert.equal(h.read().throttle, 1, "W and the up arrow together are still full ahead");
});

test("the on-screen buttons add to the keys, within -1 and 1, and letting go clears them", () => {
    const h = new Helm();
    h.setTouch(1, -1);
    assert.deepEqual(h.read(), { throttle: 1, steer: -1 });
    h.press("KeyW");
    assert.equal(h.read().throttle, 1);
    h.setTouch(0, 0);
    h.release("KeyW");
    assert.deepEqual(h.read(), { throttle: 0, steer: 0 });
});

test("releaseAll lets go of keys and buttons both", () => {
    const h = new Helm();
    h.press("KeyW");
    h.press("KeyA");
    h.setTouch(-1, 1);
    h.releaseAll();
    assert.deepEqual(h.read(), { throttle: 0, steer: 0 });
});

test("keys the helm does not use are not held", () => {
    const h = new Helm();
    h.press("KeyQ");
    h.press("Space");
    assert.deepEqual(h.read(), { throttle: 0, steer: 0 });
});

test("read fills the object it is given, so a caller can reuse one", () => {
    const h = new Helm();
    const out = { throttle: 9, steer: 9 };
    h.press("KeyS");
    assert.equal(h.read(out), out);
    assert.deepEqual(out, { throttle: -1, steer: 0 });
});

test("attachKeyboard follows key events, swallows the ones it uses, loses them on blur and unhooks cleanly", () => {
    const target = new EventTarget();
    const h = new Helm();
    const off = attachKeyboard(h, target as unknown as Window);
    const key = (type: string, code: string) => {
        const e = Object.assign(new Event(type, { cancelable: true }), { code });
        target.dispatchEvent(e);
        return e;
    };
    assert.equal(key("keydown", "KeyW").defaultPrevented, true, "the page must not scroll");
    assert.equal(key("keydown", "KeyD").defaultPrevented, true);
    assert.deepEqual(h.read(), { throttle: 1, steer: 1 });
    assert.equal(key("keydown", "KeyP").defaultPrevented, false, "other keys are left alone");
    key("keyup", "KeyD");
    assert.equal(h.read().steer, 0);
    target.dispatchEvent(new Event("blur"));
    assert.deepEqual(h.read(), { throttle: 0, steer: 0 }, "a key-up lost to another window");
    off();
    key("keydown", "KeyW");
    assert.equal(h.read().throttle, 0, "no longer listening");
});
