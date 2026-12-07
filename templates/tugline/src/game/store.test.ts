import assert from "node:assert/strict";
import test from "node:test";
import { CRATE, FIXED_DT, ROUND } from "./constants.js";
import { Game, browserStore, type BestStore } from "./store.js";

function memoryStore(initial: Record<string, string> = {}): BestStore & { data: Record<string, string> } {
    const data = { ...initial };
    return {
        data,
        getItem: (k) => data[k] ?? null,
        setItem: (k, v) => {
            data[k] = v;
        },
    };
}

/** `seconds` of round, one physics step at a time. */
function run(game: Game, seconds: number): void {
    const n = Math.round(seconds / FIXED_DT);
    for (let i = 0; i < n; i++) game.tick(FIXED_DT);
}

test("a new game is on the title screen with a full clock and no score", () => {
    const g = new Game();
    const s = g.getSnapshot();
    assert.equal(s.phase, "menu");
    assert.equal(s.secondsLeft, ROUND.seconds);
    assert.equal(s.score, 0);
    assert.equal(s.best, 0);
});

test("the clock counts physics steps, shows whole seconds and notifies only when something changed", () => {
    const g = new Game();
    g.start("calm");
    let notified = 0;
    g.subscribe(() => notified++);
    run(g, 0.5);
    assert.equal(notified, 0, "half a second inside the first second changes nothing on screen");
    assert.equal(g.getSnapshot().secondsLeft, ROUND.seconds);
    run(g, 0.6);
    assert.equal(g.getSnapshot().secondsLeft, ROUND.seconds - 1);
    assert.equal(notified, 1);
});

test("the round ends when the clock runs out, once, and stops counting", () => {
    const g = new Game();
    g.start("choppy");
    run(g, ROUND.seconds + 1);
    const s = g.getSnapshot();
    assert.equal(s.phase, "over");
    assert.equal(s.secondsLeft, 0);
    let notified = 0;
    g.subscribe(() => notified++);
    run(g, 5);
    assert.equal(notified, 0);
});

test("hauls score the crate's points times the combo, and the combo lapses after the window", () => {
    const g = new Game();
    g.start("calm");
    g.haul(1);
    assert.equal(g.getSnapshot().score, CRATE.points);
    assert.equal(g.getSnapshot().combo, 1);
    run(g, 1);
    g.haul(1);
    assert.equal(g.getSnapshot().score, CRATE.points + 2 * CRATE.points);
    assert.equal(g.getSnapshot().combo, 2);
    run(g, 1);
    g.haul(1);
    assert.equal(g.getSnapshot().score, CRATE.points * (1 + 2 + 3));
    assert.equal(g.getSnapshot().lastHaul?.points, 3 * CRATE.points);
    // a gap longer than the window: the badge goes away and the next haul is worth the base again
    run(g, ROUND.comboWindow + 0.5);
    assert.equal(g.getSnapshot().combo, 0);
    g.haul(1);
    assert.equal(g.getSnapshot().combo, 1);
    assert.equal(g.getSnapshot().lastHaul?.points, CRATE.points);
    assert.equal(g.getSnapshot().hauled, 4);
});

test("several crates in one step chain the combo among themselves", () => {
    const g = new Game();
    g.start("calm");
    g.haul(3);
    assert.equal(g.getSnapshot().score, CRATE.points * (1 + 2 + 3));
    assert.equal(g.getSnapshot().hauled, 3);
    assert.equal(g.getSnapshot().combo, 3);
});

test("the combo stops at the cap", () => {
    const g = new Game();
    g.start("calm");
    g.haul(ROUND.maxCombo + 3);
    assert.equal(g.getSnapshot().combo, ROUND.maxCombo);
});

test("each haul has its own id, so the HUD can tell a new one from the last", () => {
    const g = new Game();
    g.start("calm");
    g.haul(1);
    const a = g.getSnapshot().lastHaul!.id;
    g.haul(1);
    assert.equal(g.getSnapshot().lastHaul!.id, a + 1);
});

test("hauls, losses and the clock are ignored outside a round", () => {
    const g = new Game();
    g.haul(2);
    g.lose(1);
    g.tick(1);
    const s = g.getSnapshot();
    assert.deepEqual([s.score, s.hauled, s.lost, s.secondsLeft], [0, 0, 0, ROUND.seconds]);
    g.start("calm");
    run(g, ROUND.seconds + 1);
    const over = g.getSnapshot();
    g.haul(5);
    g.lose(5);
    assert.equal(g.getSnapshot(), over, "the snapshot did not change: no notification either");
});

test("start while a round is on does nothing, so a double click does not restart it", () => {
    const g = new Game();
    g.start("rough");
    g.haul(1);
    const id = g.getSnapshot().runId;
    g.start("calm");
    assert.equal(g.getSnapshot().runId, id);
    assert.equal(g.getSnapshot().sea, "rough");
    assert.equal(g.getSnapshot().score, CRATE.points);
});

test("a new round gets a new run id, a fresh clock and a clean score", () => {
    const g = new Game();
    g.start("calm");
    g.haul(2);
    run(g, ROUND.seconds + 1);
    const before = g.getSnapshot().runId;
    g.start("calm");
    const s = g.getSnapshot();
    assert.equal(s.runId, before + 1);
    assert.deepEqual([s.phase, s.score, s.hauled, s.lost, s.secondsLeft, s.combo, s.newBest], ["playing", 0, 0, 0, ROUND.seconds, 0, false]);
});

test("the best score is kept per sea state, and a round that beats it says so", () => {
    const store = memoryStore();
    const g = new Game(store);
    g.start("calm");
    g.haul(2); // 100 + 200
    run(g, ROUND.seconds + 1);
    let s = g.getSnapshot();
    assert.equal(s.score, 300);
    assert.equal(s.newBest, true);
    assert.equal(s.best, 300);
    assert.equal(store.data["kolmo-tugline:best:calm"], "300");

    // a worse round keeps the best
    g.start("calm");
    g.haul(1);
    run(g, ROUND.seconds + 1);
    s = g.getSnapshot();
    assert.equal(s.newBest, false);
    assert.equal(s.best, 300);

    // another sea has its own best
    g.start("rough");
    assert.equal(g.getSnapshot().best, 0);
    run(g, ROUND.seconds + 1);
    assert.equal(g.getSnapshot().newBest, false, "a score of 0 is no record");
});

test("a best score saved by an earlier visit is read back; junk in storage is ignored", () => {
    const g = new Game(memoryStore({ "kolmo-tugline:best:rough": "1250", "kolmo-tugline:best:choppy": "banana" }));
    g.selectSea("rough");
    assert.equal(g.getSnapshot().best, 1250);
    g.selectSea("choppy");
    assert.equal(g.getSnapshot().best, 0);
});

test("a storage that throws does not take the game down", () => {
    const broken: BestStore = {
        getItem() {
            throw new Error("blocked");
        },
        setItem() {
            throw new Error("full");
        },
    };
    const g = new Game(broken);
    g.start("calm");
    g.haul(1);
    run(g, ROUND.seconds + 1);
    assert.equal(g.getSnapshot().phase, "over");
    assert.equal(g.getSnapshot().score, CRATE.points);
});

test("selectSea changes the title screen's sea but not a round that is on", () => {
    const g = new Game();
    g.selectSea("rough");
    assert.equal(g.getSnapshot().sea, "rough");
    g.start("rough");
    g.selectSea("calm");
    assert.equal(g.getSnapshot().sea, "rough");
    run(g, ROUND.seconds + 1);
    g.toMenu();
    assert.equal(g.getSnapshot().phase, "menu");
    assert.equal(g.getSnapshot().sea, "rough", "the menu offers the sea that was last played");
});

test("subscribers hear about changes until they unsubscribe", () => {
    const g = new Game();
    let n = 0;
    const off = g.subscribe(() => n++);
    g.start("calm");
    assert.equal(n, 1);
    off();
    g.haul(1);
    assert.equal(n, 1);
});

test("browserStore is null where there is no localStorage, as under Node", () => {
    assert.equal(browserStore(), null);
});
