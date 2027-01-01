// A measurement written two ways at once: as a khr3 CAD expression of the document's parameters, and
// as its value at the stock parameters. Solids take the expression. A drawing decides its structure
// (which pieces exist) from the expression too, with `when`, so the schema stays parametric.
import type { KhrCadExpr, KhrCadSolid, KhrCadVec2Expr, KhrCadVec3Expr } from "@khr3/cad";

export class Q {
    private constructor(readonly expr: string, readonly value: number, readonly literal: boolean) {}
    static param(id: string, stock: number) { return new Q(id, stock, false); }
    static of(n: number | Q) { return n instanceof Q ? n : new Q(n < 0 ? `(${n})` : String(n), n, true); }
    /** `name(args)` of a khr3 expression function, folded to a number when every argument is one. */
    static call(name: string, fn: (...n: number[]) => number, args: readonly (number | Q)[]) {
        const all = args.map(Q.of);
        const value = fn(...all.map(q => q.value));
        return all.every(q => q.literal) ? Q.of(value) : new Q(`${name}(${all.map(q => q.expr).join(",")})`, value, false);
    }
    /** The form a khr3 solid takes: a plain number when nothing depends on a parameter. */
    get x(): KhrCadExpr { return this.literal ? this.value : this.expr; }
    private get term() { return this.literal || /^[A-Za-z_]\w*$/.test(this.expr) ? this.expr : `(${this.expr})`; }
    private op(sym: string, other: number | Q, fn: (a: number, b: number) => number) {
        const b = Q.of(other);
        const value = fn(this.value, b.value);
        return this.literal && b.literal ? Q.of(value) : new Q(`${this.term}${sym}${b.term}`, value, false);
    }
    add(b: number | Q) { return this.op("+", b, (x, y) => x + y); }
    sub(b: number | Q) { return this.op("-", b, (x, y) => x - y); }
    mul(b: number | Q) { return this.op("*", b, (x, y) => x * y); }
    div(b: number | Q) { return this.op("/", b, (x, y) => x / y); }
    neg() { return this.literal ? Q.of(-this.value) : new Q(`-${this.term}`, -this.value, false); }
    /** A comparison, as a 0 or 1 expression. Lengths compare with bare literals in the document's length unit. */
    cmp(sym: "<" | "<=" | ">" | ">=", b: number | Q) {
        const fn = { "<": (x: number, y: number) => +(x < y), "<=": (x: number, y: number) => +(x <= y),
            ">": (x: number, y: number) => +(x > y), ">=": (x: number, y: number) => +(x >= y) }[sym];
        return this.op(sym, b, fn);
    }
    and(b: Q) { return this.op("&&", b, (x, y) => +(x && y)); }
    /** `yes` while this 0 or 1 condition holds, otherwise `no`. */
    pick(yes: number | Q, no: number | Q) {
        const a = Q.of(yes), b = Q.of(no);
        if (this.literal) return this.value ? a : b;
        return new Q(`(${this.expr}) ? ${a.term} : ${b.term}`, this.value ? a.value : b.value, false);
    }
    /** A length literal that stays a length where it divides another, as in a count of courses. */
    static m(n: number) { return new Q(`m(${n})`, n, false); }
    /** A drawn expression read back, as when a solid is moved into another frame. Its stock value is unknown. */
    static raw(e: KhrCadExpr): Q {
        if (typeof e === "number") return Q.of(e);
        if (typeof e !== "string") throw new TypeError("Only number and formula expressions can be moved");
        return new Q(e, NaN, false);
    }
}

export const qmin = (...args: (number | Q)[]) => Q.call("min", Math.min, args);
export const qmax = (...args: (number | Q)[]) => Q.call("max", Math.max, args);

export const v3 = (x: number | Q, y: number | Q, z: number | Q): KhrCadVec3Expr => [Q.of(x).x, Q.of(y).x, Q.of(z).x];
export const v2 = (x: number | Q, y: number | Q): KhrCadVec2Expr => [Q.of(x).x, Q.of(y).x];

/** A piece that exists only while `condition` holds. */
export function when(condition: Q, solid: KhrCadSolid): KhrCadSolid | undefined {
    if (condition.literal) return condition.value ? solid : undefined;
    return { kind: "repeat", mode: "linear", count: `${condition.expr} ? 1 : 0`, solid };
}
