// PO9, Q2: the static bound B on the external calls of one handler run. A handler has no `while` and no recursion;
// its only loops are `for x in c` and the aggregates over a collection `c`, which run at most `max N` times, the
// capacity that is part of the program's meaning. So no run of a handler makes more calls than the sum, over its call
// sites, of the product of the capacities of the loops and aggregates around the site (an `if` counts its condition
// and the larger of its branches). `viz check` reports B for each handler that calls an external predicate, so the
// owner sees how many calls one run can make; `viz run` and the runtime need no limit of their own. The arithmetic
// is exact (a capacity may be up to 2^53 - 1, and loops nest): a bound above 2^53 - 1 is reported as a decimal string.
import type { Expr, Stmt } from "../lang/ast.js";
import type { RComponent } from "../lang/typecheck.js";

/** `log on p`: the most messages that one step of `comp` can send on `port`, for the binding of a log, which refuses one whose room is less. It is never too low, and can be too high.
 *  A step runs one handler, once, and every send is a statement of it. On the path that a run takes, of an `if` one branch sends: no more than the larger of the two, whatever the
 *  condition is. A `for` takes each entry that is there when it starts, once: no more than `max N`, and no round sends more than the body can. So by induction over the statements the sum
 *  below is a bound, and a handler is the path through it. A bound above 2^53 - 1 is given as that number: a step keeps its sends in an array, which has fewer. */
export function mostSends(comp: Pick<RComponent, "vars" | "handlers">, port: string): number {
  const cap = new Map(comp.vars.flatMap((v) => (v.type.k === "map" || v.type.k === "set" ? [[v.name, BigInt(v.type.max)] as const] : [])));
  const most = (b: Stmt[]): bigint => b.reduce((n, s) => {
    if (s.k === "send") return s.port === port ? n + 1n : n;
    if (s.k === "for") return n + cap.get(s.coll)! * most(s.body);
    if (s.k !== "if") return n;
    const t = most(s.then), f = most(s.else);
    return n + (t > f ? t : f);
  }, 0n);
  const top = [...comp.handlers.values()].map((h) => most(h.body)).reduce((a, b) => (b > a ? b : a), 0n);
  return top <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(top) : Number.MAX_SAFE_INTEGER;
}

/** B for each handler of `comp` that can call an external predicate, keyed as the handlers are ("port?msg", or the
 *  timer's name with "?"), in declaration order. */
export function externalCallBound(comp: RComponent): Record<string, number | string> {
  const cap = new Map<string, bigint>();
  for (const v of comp.vars) if (v.type.k === "map" || v.type.k === "set") cap.set(v.name, BigInt(v.type.max));
  const capOf = (c: string) => cap.get(c) ?? 0n;
  const expr = (e: unknown): bigint => {
    if (!e || typeof e !== "object") return 0n;
    if (Array.isArray(e)) return e.reduce((a: bigint, x) => a + expr(x), 0n);
    const n = e as Expr & Record<string, unknown>;
    if (n.k === "call") return 1n + expr(n.args);
    if (n.k === "agg") return capOf(n.coll) * (expr(n.e) + expr(n.where));
    let total = 0n;
    for (const [key, x] of Object.entries(n)) if (key !== "loc" && x && typeof x === "object") total += expr(x);
    return total;
  };
  const stmts = (b: Stmt[]): bigint => b.reduce((a, s) => a + stmt(s), 0n);
  const stmt = (s: Stmt): bigint => {
    if (s.k === "if") { const t = stmts(s.then), f = stmts(s.else); return expr(s.cond) + (t > f ? t : f); }
    if (s.k === "for") return capOf(s.coll) * stmts(s.body);
    let total = 0n;
    for (const [key, x] of Object.entries(s)) if (key !== "loc" && x && typeof x === "object") total += expr(x);
    return total;
  };
  const out: Record<string, number | string> = {};
  for (const [name, h] of comp.handlers) {
    const b = stmts(h.body);
    if (b > 0n) out[name] = b <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(b) : b.toString();
  }
  return out;
}
