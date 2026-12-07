import { Helm } from "./input.js";
import { Game, browserStore } from "./store.js";

/** The one round and the one helm of the page. The tests make their own. */
export const game = new Game(browserStore());
export const helm = new Helm();
