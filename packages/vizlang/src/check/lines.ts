// Timelines in the checker (0.1, F6b, step 12b): integer zones, as proved exact in docs/design/f6b-proof.md.
//
// Each timeline H has its own DBM over the clocks x_e = now(H) - e of its live values, with integer valuations and
// every bound non-strict (dbm.ts encodes `<= c` as 2c + 1). The zones live in the state, in `tl.z`, so that the
// canonical key of a state covers them. A move forward is `up` (Lemma 3: any whole amount), a move back is `back`
// (by 1 to R), a field H[A..B] is a clock in [-B, -A], and `now(H) + n` is the clock -n. After every step, `canonical`
// keeps the clocks of the variables, in the order of the variables, splits the zone on the atoms of G*, extrapolates
// each piece with the cap C(r) = M + r * R and intersects it again with the atoms it satisfies (Lemma 4).
import { Expr, Handler, Stmt } from "../lang/ast.js";
import { RComponent, RService, RType, Value } from "../lang/typecheck.js";
import { HandlerClock, TimeRef } from "./impl.js";
import { NeedTest, State } from "../run/step.js";
import { EXACT, INF, Zone, bc, exact, le } from "./dbm.js";

/** The constants of one timeline (docs/design/f6b-proof.md, "Constants used below"). */
export interface LineConsts {
  name: string; R: number; N: number;
  /** the shift: y = x + S is never negative */
  S: number;
  /** M = max(K, R_w + D) */
  M: number;
  /** the diagonal constants d of G*: an atom is y_i - y_j <= d, for every ordered pair of clocks */
  D: number[];
}
export const capOf = (k: LineConsts, r: number) => k.M + r * k.R;

/** The most diagonal constants a timeline may have: each is an atom of G* for every ordered pair of clocks. */
export const MAX_DIAGONALS = 256;
/** The largest window bound or offset the checker takes (dbm.ts keeps constants below 2^47). */
export const MAX_CONSTANT = 2 ** 47;
/** The largest bound of a zone (Lemma 4: (n + 1)(C + D + 2)), so that a bound 2c + 1, and the sum of two, stay exact
 *  below 2^53. */
export const MAX_BOUND = 2 ** 50;

/** The constants of every timeline the component reads, from its handlers; or why there are too many to search. */
export function lineConstants(service: RService, comp: RComponent): { K: Map<string, LineConsts>; tooMany?: string } {
  const out = new Map<string, LineConsts>();
  const info = new Map<string, { resets: number[]; guards: number[]; diags: Set<number>; big: number; wide?: string }>();
  for (const l of comp.lines ?? []) info.set(l.name, { resets: [], guards: [], diags: new Set(), big: 0 });
  if (!info.size) return { K: out };
  const varType = new Map(comp.vars.map((v) => [v.name, v.type]));
  const fieldsOf = (h: Handler) => service.ports.find((p) => p.name === h.port)?.contract.messages.get(h.msg)?.fields ?? [];
  /** the values of an int, as a range (from its endpoints; a range is never listed) */
  const rangeOf = (t: RType | undefined): [number, number] => (t?.k === "int" ? [t.lo, t.hi] : [0, 0]);
  /** the key type of a map or set: the type of a `for` or aggregate binder over it */
  const keyOf = (t: RType | undefined): RType | undefined => (t?.k === "map" || t?.k === "set" ? t.key : undefined);
  for (const h of comp.handlers.values()) {
    const base = new Map<string, RType>(varType);
    fieldsOf(h).forEach((f, i) => { if (h.params[i]) base.set(h.params[i], f.type); });
    // a field H[A..B] is a reset of a clock into [-B, -A] when the message arrives
    for (const f of fieldsOf(h)) if (f.type.k === "timeline" && f.type.win) info.get(f.type.name)?.resets.push(-f.type.win.hi, -f.type.win.lo);
    /** the range of an offset: a literal, or an int variable, parameter, binder or field */
    const offs = (e: Expr, scope: Map<string, RType>): [number, number] => {
      if (e.k === "int") return [e.v, e.v];
      if (e.k === "un" && e.op === "-") { const [a, b] = offs(e.e, scope); return [-b, -a]; }
      if (e.k === "id") return rangeOf(scope.get(e.name));
      if (e.k === "field") {
        const m = varType.get(e.map);
        return rangeOf(m?.k === "map" ? m.fields.find((f) => f.name === e.field)?.type : undefined);
      }
      return [0, 0];
    };
    /** a side of a comparison: now(H) or a stored value, and the range of its offset */
    const side = (e: Expr, scope: Map<string, RType>): { now: boolean; off: [number, number] } => {
      if (e.k === "linenow") return { now: true, off: [0, 0] };
      if (e.k === "bin" && (e.op === "+" || e.op === "-")) {
        const b = side(e.l, scope), [lo, hi] = offs(e.r, scope);
        return { now: b.now, off: e.op === "+" ? [b.off[0] + lo, b.off[1] + hi] : [b.off[0] - hi, b.off[1] - lo] };
      }
      return { now: false, off: [0, 0] };
    };
    const visit = (x: unknown, scope: Map<string, RType>) => {
      if (!x || typeof x !== "object") return;
      if (Array.isArray(x)) { for (const y of x) visit(y, scope); return; }
      const o = x as Record<string, unknown>;
      // a `for` or an aggregate binds its key for its body
      if ((o.k === "for" || o.k === "agg") && typeof o.x === "string" && typeof o.coll === "string") {
        const inner = new Map(scope);
        const kt = keyOf(scope.get(o.coll));
        if (kt) inner.set(o.x, kt); else inner.delete(o.x);
        for (const [k, v] of Object.entries(o)) if (k !== "x" && k !== "coll") visit(v, inner);
        return;
      }
      if (o.k === "bin" && typeof o.line === "string" && o.l && o.r) {
        const e = o as unknown as Extract<Expr, { k: "bin" }>;
        if (e.l.k !== "none" && e.r.k !== "none") {
          const I = info.get(o.line as string)!;
          const a = side(e.l, scope), b = side(e.r, scope);
          // value = now + off - x: a op b is x_B - x_A op offB - offA, for c in [lo, hi]
          const lo = b.off[0] - a.off[1], hi = b.off[1] - a.off[0];
          I.big = Math.max(I.big, Math.abs(lo), Math.abs(hi));
          // beyond the exact range, nothing below is computed (a loop over c would not end past 2^53)
          if (Math.abs(lo) > MAX_CONSTANT || Math.abs(hi) > MAX_CONSTANT) { /* refused below, from I.big */ }
          else if (a.now && b.now) { /* no clock */ }
          else if (a.now || b.now) I.guards.push(Math.max(Math.abs(lo), Math.abs(hi)) + 1);
          // the atoms y_i - y_j <= d of G*, for every c and both orders of the pair: d in [-hi - 1, hi + 1] and its mirror
          else if (hi - lo + 3 > MAX_DIAGONALS) I.wide ??= `a comparison of two ${o.line} values takes ${hi - lo + 1} offsets`;
          else for (let c = lo; c <= hi; c++) for (const d of [c - 1, c, c + 1, -c - 1, -c, -c + 1]) I.diags.add(d);
        }
      }
      if (o.k === "assign" && typeof o.name === "string") {
        const t = varType.get(o.name);
        if (t?.k === "timeline") {
          const s = side(o.e as Expr, scope);
          // now(H) + n is the clock -n; a copy resets nothing
          if (s.now) info.get(t.name)!.resets.push(-s.off[1], -s.off[0]);
        }
      }
      for (const v of Object.values(o)) visit(v, scope);
    };
    visit(h.body as Stmt[], base);
  }
  for (const l of comp.lines ?? []) {
    const I = info.get(l.name)!;
    if (I.wide) return { K: out, tooMany: I.wide };
    if (I.diags.size > MAX_DIAGONALS) return { K: out, tooMany: `the comparisons of two ${l.name} values take ${I.diags.size} constants` };
    const minX = I.resets.length ? Math.min(...I.resets) : 0, maxX = I.resets.length ? Math.max(...I.resets) : 0;
    const W = Math.max(0, -minX);
    const S = W + l.N * l.R;
    const K = Math.max(0, ...I.guards.map((c) => c + S));
    const Rw = S + Math.max(0, maxX);
    const D = [...I.diags].sort((a, b) => a - b);
    const Dmax = Math.max(0, ...D.map(Math.abs));
    const M = Math.max(K, Rw + Dmax);
    // every bound of a zone stays within the cap and the shift: beyond the exact range, the search is not exact
    const big = Math.max(I.big, ...I.resets.map(Math.abs));
    if (big > MAX_CONSTANT) return { K: out, tooMany: `a window bound or offset of ${l.name} is ${big}, beyond the 2^47 that the checker takes` };
    const n = comp.vars.filter((v) => v.type.k === "timeline" && v.type.name === l.name).length;
    const bound = (n + 1) * (M + l.N * l.R + Dmax + 2) + S;
    if (bound > MAX_BOUND) return { K: out, tooMany: `the zones of ${l.name} would hold bounds up to ${bound}, beyond the 2^50 they hold exactly` };
    out.set(l.name, { name: l.name, R: l.R, N: l.N, S, M, D });
  }
  return { K: out };
}

/** A shared cursor over the choices of the guards the zones do not decide (NeedTest when they run out). */
export class Choices {
  k = 0;
  /** the window fields of a delivery, in the order of the message's fields, across timelines */
  windows = 0;
  constructor(private list: readonly boolean[]) {}
  next(): boolean {
    if (this.k >= this.list.length) throw new NeedTest();
    return this.list[this.k++];
  }
}

/** What one step did to a timeline, by handle (0: now(H)), for the concrete counterexample (`solveLines`). */
export type LineOp =
  | { k: "make"; h: number; off: number }
  | { k: "window"; h: number; lo: number; hi: number; at: number }
  /** x_a - x_b <= c: the value of handle b minus that of handle a is at most c */
  | { k: "bound"; a: number; b: number; c: number }
  | { k: "forward" }
  | { k: "back"; R: number };

/** The symbolic counter of one timeline for one step: its zone is the state's, changed in place; `log` records the
 *  operations. */
export class LineZoneClock implements HandlerClock {
  log: LineOp[] = [];
  constructor(public zone: Zone, private choices: Choices) {}
  private pos(r: TimeRef) { return r.base === "now" ? 0 : this.zone.pos(r.base); }
  private fresh(lo: number, hi: number): number {
    const h = this.zone.freshId();
    this.zone.addClock(h, lo, hi);
    return h;
  }
  /** now(H) + off: the clock -off */
  make(off: number) { const h = this.fresh(-off, -off); this.log.push({ k: "make", h, off }); return h; }
  /** a field in [now + lo, now + hi]: a clock in [-hi, -lo] */
  window(lo: number, hi: number) { const h = this.fresh(-hi, -lo); this.log.push({ k: "window", h, lo, hi, at: this.choices.windows++ }); return h; }
  /** `a op b` as non-strict bounds on integers: x_B - x_A op c, with c = offB - offA */
  private pieces(a: TimeRef, op: string, b: TimeRef): { holds: [number, number, number][][]; fails: [number, number, number][][] } {
    const A = this.pos(a), B = this.pos(b), c = b.off - a.off;
    const LE = (d: number): [number, number, number] => [B, A, le(d)]; // x_B - x_A <= d
    const GE = (d: number): [number, number, number] => [A, B, le(-d)]; // x_B - x_A >= d
    switch (op) {
      case "<=": return { holds: [[LE(c)]], fails: [[GE(c + 1)]] };
      case "<": return { holds: [[LE(c - 1)]], fails: [[GE(c)]] };
      case ">=": return { holds: [[GE(c)]], fails: [[LE(c - 1)]] };
      case ">": return { holds: [[GE(c + 1)]], fails: [[LE(c)]] };
      case "==": return { holds: [[LE(c), GE(c)]], fails: [[LE(c - 1)], [GE(c + 1)]] };
      case "!=": return { holds: [[LE(c - 1)], [GE(c + 1)]], fails: [[LE(c), GE(c)]] };
    }
    throw new Error(`operator ${op}`);
  }
  test(a: TimeRef, op: string, b: TimeRef): boolean {
    const { holds, fails } = this.pieces(a, op, b);
    const opts = [...holds.map((p) => ({ p, v: true })), ...fails.map((p) => ({ p, v: false }))].filter((o) => this.zone.meets(o.p));
    // the pieces the zone allows, in a fixed order: chosen one bit at a time, true before false
    let lo = 0, hi = opts.length;
    while (hi - lo > 1) {
      const mid = lo + Math.ceil((hi - lo) / 2);
      if (this.choices.next()) hi = mid; else lo = mid;
    }
    const o = opts[lo];
    for (const [i, j, bd] of o.p) {
      this.log.push({ k: "bound", a: this.zone.ids[i], b: this.zone.ids[j], c: bc(bd) });
      this.zone.constrain(i, j, bd);
    }
    return o.v;
  }
  /** a move forward by any whole amount (Lemma 3: `up` is exact on integer points) */
  forward() { this.zone.up(); this.log.push({ k: "forward" }); }
  /** a move back by 1 to R: every upper bound down by 1, every lower bound down by R (Lemma 3). It comes first in its step, on a
   *  stored zone: its bounds are at most `MAX_BOUND` in size, and R less than that, so these sums are exact */
  back(R: number) {
    this.log.push({ k: "back", R });
    const n = this.zone.n;
    const m = this.zone.m;
    for (let i = 1; i < n; i++) {
      m[i * n] -= 2; // x_i - x_0 <= c becomes <= c - 1
      m[i] += 2 * R; // x_0 - x_i <= c becomes <= c + R
    }
    this.zone.close();
  }
}

/** The zone of timeline `i` of a state, as a Zone (the state holds its arrays; a stored one, as JSON, has null for no
 *  bound). */
export const zoneOf = (s: State, i: number): Zone => {
  // a stored state is JSON: no bound is null there
  const z = s.tl!.z![i];
  return new Zone(z.m.map((b) => (b === null ? INF : b)), [...z.ids]);
};
const store = (z: Zone) => ({ m: [...z.m], ids: [...z.ids] });

/** Extra_C on the shifted clocks y = x + S (docs/design/f6b-proof.md, Lemma 4, step 2): a bound on y_i - y_j above C
 *  is forgotten (i != 0); one below -(C + 1) becomes -(C + 1) (j != 0). */
function extrapolate(z: Zone, C: number, S: number): Zone {
  const n = z.n, m = z.m;
  const sh = (i: number, j: number) => (i === 0 ? 0 : S) - (j === 0 ? 0 : S);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (i === j || m[i * n + j] === INF) continue;
      const c = bc(m[i * n + j]) + sh(i, j);
      if (i !== 0 && c > C) m[i * n + j] = INF;
      else if (j !== 0 && c < -(C + 1)) m[i * n + j] = le(-(C + 1) - sh(i, j));
    }
  }
  return z.close();
}

/** The canonical forms of a state after a step: in each timeline's zone, the clocks of the variables only, renamed
 *  1, 2, … in the order of the variables, split on the atoms of G* and extrapolated (Lemma 4). Each element is one
 *  piece; a piece with no integer point is dropped. */
export interface Piece {
  state: State;
  /** per timeline: the handle of each kept clock before the step's renaming, to its handle after */
  ren: Map<number, number>[];
  /** per timeline: the atoms of G* the piece decided, x_a - x_b <= c on the handles after the renaming */
  atoms: { a: number; b: number; c: number }[][];
}
export function* canonical(s: State, comp: RComponent, lines: { name: string }[], K: Map<string, LineConsts>, split = true): Generator<Piece> {
  if (!s.tl?.z) { yield { state: s, ren: [], atoms: [] }; return; }
  // depth first, one piece at a time, so that the caller's state budget stops the split; the order is that of
  // deciding each atom true, then false, for each timeline in turn
  function* line(pp: Piece, i: number): Generator<Piece> {
    if (i === lines.length) { yield pp; return; }
    const l = lines[i], k = K.get(l.name)!;
    const st = JSON.parse(JSON.stringify(pp.state)) as State;
    // the live clocks, in the order of the variables; a copy shares its handle
    const vars = comp.vars.filter((v) => v.type.k === "timeline" && v.type.name === l.name).map((v) => v.name);
    const keep: number[] = [];
    for (const v of vars) { const h = st.v[v]; if (typeof h === "number" && !keep.includes(h)) keep.push(h); }
    const z = zoneOf(st, i).restrict(keep);
    const ren = new Map(keep.map((h, j) => [h, j + 1]));
    for (const v of vars) { const h = st.v[v]; if (typeof h === "number") st.v[v] = ren.get(h)! as Value; }
    const zr = new Zone(z.m, [0, ...keep.map((_h, j) => j + 1)]);
    const C = capOf(k, st.tl!.r[i]);
    // the atoms y_p - y_q <= d (differences: the same on x), each decided for the whole piece
    const atoms: [number, number, number][] = [];
    if (split) for (let p = 1; p < zr.n; p++) for (let q = 1; q < zr.n; q++) if (p !== q) for (const d of k.D) atoms.push([p, q, d]);
    // an iterative depth-first search with backtracking (no recursion per atom): `path[k]` is the side taken for
    // atom k; a frame is a zone with the atoms before `at` decided, the last one by `pick`
    if (zr.empty()) return;
    const path: [number, number, number][] = [];
    const stack: { z: Zone; at: number; pick?: [number, number, number] }[] = [{ z: zr, at: 0 }];
    while (stack.length) {
      const f = stack.pop()!;
      path.length = Math.max(0, f.at - 1);
      if (f.pick) path.push(f.pick);
      if (f.at === atoms.length) {
        const e = extrapolate(f.z.copy(), C, k.S);
        for (const [a, b, bd] of path) e.constrain(a, b, bd);
        if (e.empty()) continue;
        const c = JSON.parse(JSON.stringify(st)) as State;
        c.tl!.z![i] = store(e);
        yield* line({ state: c, ren: [...pp.ren, ren], atoms: [...pp.atoms, path.map(([a, b, bd]) => ({ a: zr.ids[a], b: zr.ids[b], c: bc(bd) }))] }, i + 1);
        continue;
      }
      const [p, q, d] = atoms[f.at];
      // pushed false first, so that true comes out first
      if (f.z.allows(q, p, le(-d - 1))) stack.push({ z: f.z.copy().constrain(q, p, le(-d - 1)), at: f.at + 1, pick: [q, p, le(-d - 1)] });
      if (f.z.allows(p, q, le(d))) stack.push({ z: f.z.copy().constrain(p, q, le(d)), at: f.at + 1, pick: [p, q, le(d)] });
    }
  }
  yield* line({ state: s, ren: [], atoms: [] }, 0);
}

/** The zones of a fresh run: no clock in any timeline. */
export const emptyZones = (n: number) => Array.from({ length: n }, () => store(new Zone()));
export { store as storeZone };

/** One step of a symbolic path, for `solveLines`: per timeline, its operations, and the renaming and atoms of the
 *  piece the path took (none for the violating step). */
export interface PathStep { ops: LineOp[][]; ren?: Map<number, number>[]; atoms?: { a: number; b: number; c: number }[][] }

/** The concrete counterexample on the timelines (docs/design/f6b-proof.md, Lemma 2): every operation of the path is a
 *  difference constraint between the counter after each step and the values the steps made, so that the integer
 *  solutions are the concrete runs along the same steps and the same sides of each comparison; Bellman-Ford finds one
 *  (difference constraints with integer constants have integer solutions). The extrapolation adds no constraint:
 *  it only joins classes of ≈, which take the same steps. Returns, per step, the amount of each move and the offsets
 *  of the window fields; null if the constraints have no solution. Throws `BeyondExact` when every such run has a counter
 *  or a value beyond the exact integers, or a move that is. */
export function solveLines(path: PathStep[], nLines: number): { delta: (number | null)[]; lines: number[] }[] | null {
  const res = path.map(() => ({ delta: [] as (number | null)[], lines: [] as { at: number; v: number }[] }));
  for (let li = 0; li < nLines; li++) {
    // variables: T_j, the counter before step j (j = 0 … path.length), then the values made by the steps
    let nv = path.length + 1;
    const edges: [number, number, number][] = []; // u - v <= c, as [v, u, c]
    const le = (u: number, v: number, c: number) => edges.push([v, u, c]);
    let cur = new Map<number, number>();
    const made: { j: number; at: number; g: number }[] = [];
    path.forEach((p, j) => {
      const T = j, T1 = j + 1;
      const local = new Map(cur);
      const g = (h: number) => {
        if (h === 0) return T;
        let x = local.get(h);
        if (x === undefined) { x = nv++; local.set(h, x); }
        return x;
      };
      let moved = false;
      for (const o of p.ops[li] ?? []) {
        if (o.k === "forward") { moved = true; le(T, T1, 0); }
        else if (o.k === "back") { moved = true; le(T1, T, -1); le(T, T1, o.R); }
        else if (o.k === "make") { const e = g(o.h); le(e, T, o.off); le(T, e, -o.off); }
        else if (o.k === "window") { const e = g(o.h); le(e, T, o.hi); le(T, e, -o.lo); made.push({ j, at: o.at, g: e }); }
        // x_a - x_b <= c, with x = T - e: e_b - e_a <= c
        else le(g(o.b), g(o.a), o.c);
      }
      if (!moved) { le(T1, T, 0); le(T, T1, 0); }
      const next = new Map<number, number>();
      for (const [pre, post] of p.ren?.[li] ?? []) next.set(post, g(pre));
      const gp = (h: number) => (h === 0 ? T1 : next.get(h)!);
      for (const a of p.atoms?.[li] ?? []) le(gp(a.b), gp(a.a), a.c);
      cur = next;
    });
    // Bellman-Ford from a virtual source to every variable. The distances go down from the source, and span the least that
    // the counters and the values of a run span: up to twice the size of the largest. So the source is at the largest exact
    // integer, not at 0, and a distance below -2^53 is one of no run whose numbers are exact
    const d = new Array<number>(nv).fill(EXACT - 1);
    let changed = true;
    for (let it = 0; it <= nv && changed; it++) {
      changed = false;
      for (const [v, u, c] of edges) if (d[v] + c < d[u]) { d[u] = exact(d[v] + c); changed = true; }
    }
    if (changed) return null;
    path.forEach((p, j) => {
      const moved = (p.ops[li] ?? []).some((o) => o.k === "forward" || o.k === "back");
      res[j].delta[li] = moved ? exact(d[j + 1] - d[j]) : null;
    });
    for (const m of made) res[m.j].lines.push({ at: m.at, v: d[m.g] - d[m.j] });
  }
  return res.map((r) => ({ delta: r.delta, lines: r.lines.sort((a, b) => a.at - b.at).map((x) => x.v) }));
}
