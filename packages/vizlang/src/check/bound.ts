// PO9, Q2: the static bound B on the external calls of one handler run. A handler has no `while` and no recursion;
// its only loops are `for x in c` and the aggregates over a collection `c`, which run at most `max N` times, the
// capacity that is part of the program's meaning. So no run of a handler makes more calls than the sum, over its call
// sites, of the product of the capacities of the loops and aggregates around the site (an `if` counts its condition
// and the larger of its branches). `viz check` reports B for each handler that calls an external predicate, so the
// owner sees how many calls one run can make; `viz run` and the runtime need no limit of their own.
import type { Expr, Stmt } from "../lang/ast.js";
import type { RComponent } from "../lang/typecheck.js";

/** B for each handler of `comp` that can call an external predicate, keyed as the handlers are ("port?msg", or the
 *  timer's name with "?"), in declaration order. */
export function externalCallBound(comp: RComponent): Record<string, number> {
  const cap = new Map<string, number>();
  for (const v of comp.vars) if (v.type.k === "map" || v.type.k === "set") cap.set(v.name, v.type.max);
  const capOf = (c: string) => cap.get(c) ?? 0;
  const expr = (e: unknown): number => {
    if (!e || typeof e !== "object") return 0;
    if (Array.isArray(e)) return e.reduce((a: number, x) => a + expr(x), 0);
    const n = e as Expr & Record<string, unknown>;
    if (n.k === "call") return 1 + expr(n.args);
    if (n.k === "agg") return capOf(n.coll) * (expr(n.e) + expr(n.where));
    let total = 0;
    for (const [key, x] of Object.entries(n)) if (key !== "loc" && x && typeof x === "object") total += expr(x);
    return total;
  };
  const stmts = (b: Stmt[]): number => b.reduce((a, s) => a + stmt(s), 0);
  const stmt = (s: Stmt): number => {
    if (s.k === "if") return expr(s.cond) + Math.max(stmts(s.then), stmts(s.else));
    if (s.k === "for") return capOf(s.coll) * stmts(s.body);
    let total = 0;
    for (const [key, x] of Object.entries(s)) if (key !== "loc" && x && typeof x === "object") total += expr(x);
    return total;
  };
  const out: Record<string, number> = {};
  for (const [name, h] of comp.handlers) {
    const b = stmts(h.body);
    if (b > 0) out[name] = b;
  }
  return out;
}
