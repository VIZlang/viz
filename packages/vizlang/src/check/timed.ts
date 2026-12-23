// Time in the checker (F5, docs/design/0.1-language.md "Algorithm and cost"): the symbolic clock that the step
// function runs with during the search, the canonical form of a state with its zone, and the solver that turns a
// symbolic counterexample into concrete instants.
//
// A state's stored instants (time variables, timer deadlines, conversation timeouts, the instants of timed
// properties) are handles of clocks of its zone (src/check/dbm.ts). A guard that the zone does not decide is a
// choice: the search tries each side that the zone allows, and each piece is a separate successor.
import { MapValue, RComponent, RService, RType } from "../lang/typecheck.js";
import { Expr } from "../lang/ast.js";
import { longestUnit } from "../lang/dates.js";
import { TimeRef } from "./impl.js";
import { Disabled, NeedTest, Semantics, State, StepClock } from "../run/step.js";
import { INF, Zone, bc, bns, le, lt } from "./dbm.js";

/** One operation of a step on the clocks, for the solver: a clock made at the step's instant (`off` ms later, or in
 *  a window), or a bound x_a - x_b <= b (handles, 0 for now; x = now - t). */
export type ClockOp =
  | { k: "make"; h: number; lo: number; hi: number; w?: true }
  | { k: "bound"; a: number; b: number; bound: number };

/** The symbolic clock of one step: it changes `zone`, records what it did in `log`, and reads the choices of the
 *  guards the zone does not decide from `choices` (NeedTest when they run out). */
export class ZoneClock implements StepClock {
  readonly log: ClockOp[] = [];
  private k = 0;
  constructor(public zone: Zone, private choices: readonly boolean[], private nextId: () => number) {}

  private fresh(lo: number, hi: number, w: boolean): number {
    const h = this.nextId();
    // x = now - t: an instant `off` ms after now has the clock -off
    this.zone.addClock(h, -hi, -lo);
    this.log.push({ k: "make", h, lo, hi, ...(w ? { w: true as const } : {}) });
    return h;
  }
  make(off: number) { return this.fresh(off, off, false); }
  window(lo: number, hi: number) { return this.fresh(lo, hi, true); }

  /** `a op b` as bounds on x_A - x_B; each element of the result is one convex piece, a list of bounds. */
  private pieces(a: TimeRef, op: string, b: TimeRef): { holds: [number, number, number][][]; fails: [number, number, number][][] } {
    // value(r) = now + off - x_h (x_0 = 0 for now), so `a op b` is x_B - x_A op (offB - offA)
    const A = a.base === "now" ? 0 : this.zone.pos(a.base), B = b.base === "now" ? 0 : this.zone.pos(b.base);
    const c = b.off - a.off;
    const LE: [number, number, number] = [B, A, le(c)], LT: [number, number, number] = [B, A, lt(c)];
    const GE: [number, number, number] = [A, B, le(-c)], GT: [number, number, number] = [A, B, lt(-c)];
    switch (op) {
      case "<=": return { holds: [[LE]], fails: [[GT]] };
      case "<": return { holds: [[LT]], fails: [[GE]] };
      case ">=": return { holds: [[GE]], fails: [[LT]] };
      case ">": return { holds: [[GT]], fails: [[LE]] };
      case "==": return { holds: [[LE, GE]], fails: [[LT], [GT]] };
      case "!=": return { holds: [[LT], [GT]], fails: [[LE, GE]] };
    }
    throw new Error(`operator ${op}`);
  }
  private allows(piece: [number, number, number][]): boolean {
    const z = this.zone.copy();
    for (const [i, j, b] of piece) { z.constrain(i, j, b); if (z.empty()) return false; }
    return true;
  }
  private apply(piece: [number, number, number][]) {
    for (const [i, j, b] of piece) {
      this.zone.constrain(i, j, b);
      this.log.push({ k: "bound", a: this.zone.ids[i], b: this.zone.ids[j], bound: b });
    }
  }
  private choose(): boolean {
    if (this.k >= this.choices.length) throw new NeedTest();
    return this.choices[this.k++];
  }

  test(a: TimeRef, op: string, b: TimeRef): boolean {
    const { holds, fails } = this.pieces(a, op, b);
    const opts = [...holds.map((p) => ({ p, v: true })), ...fails.map((p) => ({ p, v: false }))].filter((o) => this.allows(o.p));
    // the pieces the zone allows, in a fixed order: chosen one bit at a time, true before false
    let lo = 0, hi = opts.length;
    while (hi - lo > 1) {
      const mid = lo + Math.ceil((hi - lo) / 2);
      if (this.choose()) hi = mid; else lo = mid;
    }
    const o = opts[lo];
    this.apply(o.p);
    return o.v;
  }
  require(a: TimeRef, op: string, b: TimeRef): boolean {
    const { holds } = this.pieces(a, op, b);
    if (holds.length !== 1 || !this.allows(holds[0])) return false;
    this.apply(holds[0]);
    return true;
  }
}

/** Every duration of a program, in ms, with what it is: the lag, the windows of instants, the values of duration types, the
 *  timeouts, the bounds of properties (of the request clauses too) and the durations its handlers write. The units of its
 *  dates are not among them (`longestUnit`, `Clocks.between`) */
export function eachDuration(service: RService, component: RComponent, see: (ms: number, what: string) => void): void {
  if (service.time) see(service.time.lag, "the lag of its timers");
  // the durations a map's fields hold (F3) count as those of a variable
  const type = (t: RType, of: string): void => {
    if (t.k === "time" && t.hi !== undefined) { see(t.lo!, `the window of ${of}`); see(t.hi, `the window of ${of}`); }
    if (t.k === "duration") t.values.forEach((v) => see(v, `a value of ${t.name}`));
    if (t.k === "map") t.fields.forEach((f) => type(f.type, f.name));
  };
  for (const p of service.ports) {
    for (const m of p.contract.messages.values()) m.fields.forEach((f) => type(f.type, `${p.name}.${m.name}.${f.name}`));
    for (const list of p.contract.timeouts?.values() ?? []) list.forEach((x) => see(x.d, `a timeout of ${p.name}`));
  }
  for (const { name, p } of service.properties) {
    if ((p.k === "respond" || p.k === "precedes" || p.k === "at_most") && p.within !== undefined) see(p.within, `the bound of ${name}`);
    if ((p.k === "never" || p.k === "at_most") && p.scope?.k === "for") see(p.scope.d, `the bound of ${name}`);
  }
  component.vars.forEach((v) => type(v.type, v.name));
  const walk = (x: unknown) => {
    if (!x || typeof x !== "object") return;
    const o = x as Record<string, unknown>;
    if (o.k === "dur" && typeof o.v === "number") see(o.v, "a duration of a handler");
    for (const y of Object.values(o)) walk(y);
  };
  for (const h of component.handlers.values()) walk(h.body);
}

/** The constants of time of a program, for the extrapolation: `shift`, the largest offset of an instant in the
 *  future, and `M`, the largest constant of a guard, a bound or a reset once every clock is shifted by it. */
export function timeConstants(service: RService, component: RComponent): { shift: number; M: number; K: number[] } {
  let big = 0;
  const see = (ms: number) => { if (Math.abs(ms) > big) big = Math.abs(ms); };
  eachDuration(service, component, see);
  // F5b: the longest unit of each date clock is its ticker's largest reset (G, or with a named zone the greatest length,
  // item4-proof.md 5.2 (3))
  for (const c of component.clocks ?? []) see(longestUnit(c));
  const lag = service.time?.lag ?? 0;
  const K = diagonalConstants(service, component);
  // a guard compares two offsets, each at most `big`, and a timeout's bound adds the lag. With comparisons of two
  // stored instants (D2), M is at least R + D: R, the largest reset once shifted (2 big), plus D, the largest
  // constant of those comparisons (2 big)
  return { shift: big, M: (K.length ? 4 : 3) * big + lag, K };
}

/** The constants of the comparisons of two stored instants (D2, the set G* of the design): for `t + a op u + b`,
 *  b - a and a - b, every value of a `duration` type taken in turn. Sorted, without repeats; empty for a program
 *  that compares instants only with `now`. */
export function diagonalConstants(service: RService, component: RComponent): number[] {
  const out = new Set<number>();
  const varType = new Map(component.vars.map((v) => [v.name, v.type]));
  for (const h of component.handlers.values()) {
    const fields = h.timer ? [] : service.portByName.get(h.port)!.contract.messages.get(h.msg)!.fields;
    const params = new Map(h.params.map((p, i) => [p, fields[i].type]));
    const typeOf = (name: string) => params.get(name) ?? varType.get(name);
    /** the offsets an expression may have from a stored instant, or null if it is not one (`now`, not time) */
    const stored = (e: Expr): number[] | null => {
      if (e.k === "id") return typeOf(e.name)?.k === "time" ? [0] : null;
      if (e.k === "field") {
        const t = varType.get(e.map);
        return t?.k === "map" && t.fields.find((f) => f.name === e.field)?.type.k === "time" ? [0] : null;
      }
      if (e.k === "bin" && (e.op === "+" || e.op === "-")) {
        const base = stored(e.l);
        if (!base) return null;
        // the offset: a literal, or a value of a duration type (a variable, a parameter, or a map's field, F3)
        const fieldType = (x: Expr) => {
          if (x.k !== "field") return undefined;
          const t = varType.get(x.map);
          return t?.k === "map" ? t.fields.find((f) => f.name === x.field)?.type : undefined;
        };
        const dt = e.r.k === "id" ? typeOf(e.r.name) : fieldType(e.r);
        const d: number[] = e.r.k === "dur" ? [e.r.v] : dt?.k === "duration" ? dt.values : [];
        return base.flatMap((b) => d.map((x) => b + (e.op === "+" ? x : -x)));
      }
      return null;
    };
    const walk = (x: unknown) => {
      if (!x || typeof x !== "object") return;
      const o = x as Record<string, unknown>;
      if (o.k === "bin" && ["==", "!=", "<", "<=", ">", ">="].includes(o.op as string)) {
        const a = stored(o.l as Expr), b = stored(o.r as Expr);
        if (a && b) for (const x1 of a) for (const x2 of b) { out.add(x2 - x1); out.add(x1 - x2); }
      }
      for (const y of Object.values(o)) walk(y);
    };
    walk(h.body);
  }
  return [...out].sort((a, b) => a - b);
}

/** A bound x_a - x_b <= b of a zone (a bound in the encoding of dbm.ts), by handles. */
export type Atom = [number, number, number];

/** Splits a zone on the atoms of G* (D2, "Comparing two instants: splitting zones"): for each pair of the clocks
 *  `hs` (the instants of the time variables, in order), the difference x_i - x_j is below each constant of K, equal
 *  to it, or between two, so that every atom of K holds or fails on each piece as a whole. Pieces one at a time, in
 *  a fixed order (pairs in order, intervals ascending); empty ones dropped. Each comes with the bounds that define
 *  it. */
export function* splitDiagonal(z: Zone, hs: number[], K: number[]): Generator<{ zone: Zone; atoms: Atom[] }> {
  if (!K.length) { yield { zone: z, atoms: [] }; return; }
  const pairs: [number, number][] = [];
  for (let x = 0; x < hs.length; x++) for (let y = x + 1; y < hs.length; y++) pairs.push([hs[x], hs[y]]);
  /** the intervals of x_i - x_j: (-inf, k1), [k1, k1], (k1, k2), …, [kn, kn], (kn, inf) */
  const intervals = (hi: number, hj: number): Atom[][] => {
    const out: Atom[][] = [];
    for (let k = 0; k <= K.length; k++) {
      const lo = k === 0 ? null : K[k - 1], up = k === K.length ? null : K[k];
      out.push([...(lo !== null ? [[hj, hi, lt(-lo)] as Atom] : []), ...(up !== null ? [[hi, hj, lt(up)] as Atom] : [])]);
      if (up !== null) out.push([[hi, hj, le(up)], [hj, hi, le(-up)]]);
    }
    return out;
  };
  // depth first, one piece at a time, so that a caller can stop (the state budget) without the others being made
  function* go(p: number, zone: Zone, atoms: Atom[]): Generator<{ zone: Zone; atoms: Atom[] }> {
    if (p === pairs.length) { yield { zone, atoms }; return; }
    for (const iv of intervals(...pairs[p])) {
      const q = zone.copy();
      let ok = true;
      for (const [a, b, bd] of iv) { q.constrain(q.pos(a), q.pos(b), bd); if (q.empty()) { ok = false; break; } }
      if (ok) yield* go(p + 1, q, [...atoms, ...iv]);
    }
  }
  yield* go(0, z, []);
}

/** Where a component's variables hold instants: its time variables, and in each map (F3) the instant fields and the
 *  timers of every entry (`fields`: the instants; `timers`: the timer deadlines). */
export interface TimeSlots { vars: string[]; maps: { name: string; fields: string[]; timers: string[] }[] }

export function timeSlots(vars: { name: string; type: RType }[]): TimeSlots {
  return {
    vars: vars.filter((v) => v.type.k === "time").map((v) => v.name),
    maps: vars.flatMap((v) => v.type.k === "map" && (v.type.fields.some((f) => f.type.k === "time") || v.type.timers?.length)
      ? [{ name: v.name, fields: v.type.fields.filter((f) => f.type.k === "time").map((f) => f.name), timers: v.type.timers ?? [] }] : []),
  };
}

/** The instants held in variables (time variables, then the instant fields of map entries, entries in order), the
 *  instants that a comparison of two stored instants (D2) can read; timer deadlines are not among them. */
export function storedInstants(s: State, slots: TimeSlots): number[] {
  const out: number[] = [];
  const see = (h: unknown) => { if (typeof h === "number" && !out.includes(h)) out.push(h); };
  for (const v of slots.vars) see(s.v[v]);
  for (const m of slots.maps) for (const [, rec] of s.v[m.name] as MapValue) for (const f of m.fields) see(rec[f]);
  return out;
}

/** The handles of a state's instants, in canonical order: time variables in declaration order, the instants and
 *  timers of map entries (maps in declaration order, entries in order), timers, the timeouts of conversations (ports,
 *  then conversations, in order), then the instants of properties. */
export function handlesOf(s: State, slots: TimeSlots): number[] {
  const out: number[] = [];
  const see = (h: number | null | undefined) => { if (h !== null && h !== undefined && !out.includes(h)) out.push(h); };
  for (const v of slots.vars) see(s.v[v] as number | null);
  for (const m of slots.maps) for (const [, rec] of s.v[m.name] as MapValue) for (const f of [...m.fields, ...m.timers]) see(rec[f] as number | null);
  s.tm?.forEach(see);
  s.cv?.forEach((cs) => cs.forEach((c) => see(c.te)));
  s.tc?.forEach((xs) => xs.forEach(see));
  s.dk?.h.forEach(see);
  return out;
}

/** The state with its handles renamed by `map`. */
export function renameHandles(s: State, slots: TimeSlots, map: Map<number, number>): State {
  const r = (h: number | null | undefined) => (h === null || h === undefined ? h : map.get(h)!);
  const n: State = { ...s, v: { ...s.v } };
  for (const v of slots.vars) n.v[v] = r(s.v[v] as number | null) as number | null;
  for (const m of slots.maps) {
    n.v[m.name] = (s.v[m.name] as MapValue).map(([k, rec]) => {
      const o = { ...rec };
      for (const f of [...m.fields, ...m.timers]) o[f] = r(rec[f] as number | null) as number | null;
      return [k, o];
    });
  }
  if (s.tm) n.tm = s.tm.map((h) => r(h) as number | null);
  if (s.cv) n.cv = s.cv.map((cs) => cs.map((c) => (c.te === undefined ? c : { ...c, te: r(c.te) as number | null })));
  if (s.tc) n.tc = s.tc.map((xs) => xs.map((h) => r(h) as number | null));
  if (s.dk) n.dk = { ...s.dk, h: s.dk.h.map((h) => r(h) as number | null) };
  return n;
}

/** A successor in normal form: the zone restricted to the clocks the state refers to, extrapolated. With `canon`,
 *  the handles are renamed 1, 2, … in canonical order (the search's stored form). */
export function normalize(s: State, zone: Zone, slots: TimeSlots, k: { shift: number; M: number }, canon: boolean, atoms: Atom[] = []): { state: State; zone: Zone } {
  const live = handlesOf(s, slots);
  const z = zone.restrict(live).extrapolate(k.M, k.shift);
  // the atoms the piece satisfies hold again after the extrapolation (D2)
  for (const [a, b, bd] of atoms) if (live.includes(a) && live.includes(b)) z.constrain(z.pos(a), z.pos(b), bd);
  if (!canon) return { state: s, zone: z };
  const map = new Map(live.map((h, i) => [h, i + 1]));
  z.ids = [0, ...live.map((h) => map.get(h)!)];
  return { state: renameHandles(s, slots, map), zone: z };
}

/** The zone after time passes in state `s`: every clock grows, bounded by the invariants of `s`. */
export function elapse(sem: Semantics, s: State, z: Zone): Zone {
  const e = z.copy().up();
  for (const x of sem.invariants(s)) e.constrain(e.pos(x.h), 0, le(x.b));
  return e;
}

/** The bound of an alarm: time can pass beyond it in `z` (x_h > b). */
export function alarmAllowed(z: Zone, h: number, b: number): boolean {
  return z.allows(0, z.pos(h), lt(-b));
}

// ---------------------------------------------------------------- concrete instants for a counterexample

/** One step of a symbolic trace, for the solver: the invariants that bound the time passing before it, and its
 *  clock operations, all at the step's instant. */
export interface TraceStep { inv: { h: number; b: number }[]; ops: ClockOp[] }

/** Solves a symbolic trace: an instant for each step (T_1 … T_k after T_0 = 0) and for each clock made in a window,
 *  as whole ticks of 10^-digits ms, each the earliest in order (a strict bound is one tick inside). `last`, if given, is a bound that the final
 *  instant must pass (an alarm: x_h > b). Tries 0 to 6 decimal digits; null if none works (a bug). */
export function solveTrace(steps: TraceStep[], last: { h: number; b: number; inv: { h: number; b: number }[] } | null):
  { digits: number; scale: number; at: number[]; clock: Map<number, number> } | null {
  for (let digits = 0; digits <= 6; digits++) {
    const r = trySolve(steps, last, 10 ** digits);
    if (r) return { digits, scale: 10 ** digits, ...r };
  }
  return null;
}

function trySolve(steps: TraceStep[], last: { h: number; b: number; inv: { h: number; b: number }[] } | null, scale: number):
  { at: number[]; clock: Map<number, number> } | null {
  // variables: 0 = T_0, then T_j and the clocks in the order they appear
  const vars: string[] = ["T0"];
  const idx = new Map<string, number>([["T0", 0]]);
  const v = (name: string) => { if (!idx.has(name)) { idx.set(name, vars.length); vars.push(name); } return idx.get(name)!; };
  const cons: [number, number, number][] = [];
  // every value is a whole tick: a strict bound "< c" is "<= c - 1 tick", so the closed system has whole bounds
  // and the earliest value of each instant leaves room for the ones after it
  const S = (b: number) => (b === INF ? INF : le(bc(b) * scale - (bns(b) ? 0 : 1)));
  /** u - w <= bound, with the constant in ms */
  const add = (u: number, w: number, bound: number) => cons.push([u, w, S(bound)]);
  const order: number[] = [];
  const stepAt = (j: number, inv: { h: number; b: number }[], ops: ClockOp[]) => {
    const T = v(`T${j}`);
    order.push(T);
    if (j > 0) add(v(`T${j - 1}`), T, le(0));
    for (const x of inv) add(T, v(`c${x.h}`), le(x.b));
    for (const o of ops) {
      if (o.k === "make") {
        const c = v(`c${o.h}`);
        add(c, T, le(o.hi));
        add(T, c, le(-o.lo));
        if (o.lo !== o.hi) order.push(c);
      } else {
        // x_h = T - t_h; x_0 = 0
        const X = (h: number) => (h === 0 ? null : v(`c${h}`));
        const a = X(o.a), b = X(o.b);
        if (a !== null && b !== null) add(b, a, o.bound); // (T - ta) - (T - tb) = tb - ta
        else if (a !== null) add(T, a, o.bound); // T - ta
        else if (b !== null) add(b, T, o.bound); // tb - T
      }
    }
  };
  steps.forEach((st, j) => stepAt(j + 1, st.inv, st.ops));
  if (last) {
    const j = steps.length + 1;
    const T = v(`T${j}`);
    order.push(T);
    add(v(`T${j - 1}`), T, le(0));
    for (const x of last.inv) add(T, v(`c${x.h}`), le(x.b));
    add(v(`c${last.h}`), T, lt(-last.b));
  }
  const z = new Zone(new Array(vars.length * vars.length).fill(INF), vars.map((_x, i) => i));
  for (let i = 0; i < vars.length; i++) z.m[i * vars.length + i] = 1;
  for (const [u, w, b] of cons) z.m[u * vars.length + w] = Math.min(z.m[u * vars.length + w], b);
  z.close();
  if (z.empty()) return null;
  const value = new Map<number, number>([[0, 0]]);
  for (const x of order) {
    if (value.has(x)) continue;
    // x - T0 <= hi; T0 - x <= -lo
    const up = z.at(x, 0), down = z.at(0, x);
    // the earliest value (all bounds are whole ticks and non-strict)
    let g = down === INF ? 0 : -bc(down);
    if (g < 0) g = 0;
    if (up !== INF && (g > bc(up) || (g === bc(up) && !bns(up)))) return null;
    z.constrain(x, 0, le(g)).constrain(0, x, le(-g));
    if (z.empty()) return null;
    value.set(x, g);
  }
  // the clocks made at an exact offset follow from their step's instant
  for (let i = 0; i < vars.length; i++) {
    if (value.has(i)) continue;
    const up = z.at(i, 0), down = z.at(0, i);
    if (up === INF || down === INF || bc(up) !== -bc(down)) return null;
    value.set(i, bc(up));
  }
  const at = order.filter((x) => vars[x].startsWith("T")).map((x) => value.get(x)!);
  const clock = new Map<number, number>();
  vars.forEach((name, i) => { if (name.startsWith("c")) clock.set(Number(name.slice(1)), value.get(i)!); });
  return { at, clock };
}

export { Disabled };
