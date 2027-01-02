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
import { EXACT, INF, Zone, bc, bns, exact, le, lt } from "./dbm.js";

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
    const opts = [...holds.map((p) => ({ p, v: true })), ...fails.map((p) => ({ p, v: false }))].filter((o) => this.zone.meets(o.p));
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
    if (holds.length !== 1 || !this.zone.meets(holds[0])) return false;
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
  eachNode(component, (o) => { if (o.k === "dur" && typeof o.v === "number") see(o.v, "a duration of a handler"); });
}

/** Every statement and expression of the handlers */
function eachNode(component: RComponent, see: (o: Record<string, unknown>) => void): void {
  const walk = (x: unknown) => {
    if (!x || typeof x !== "object") return;
    see(x as Record<string, unknown>);
    for (const y of Object.values(x)) walk(y);
  };
  for (const h of component.handlers.values()) walk(h.body);
}

/** Whether the durations of a program (`eachDuration`) may all be divided by a common factor, with the same result
 *  (docs/design/at14-proof.md, Lemma S): no clock of dates, whose units and range stay as they are, and no duration added to a
 *  date, where it is a number of units. */
export function dividable(component: RComponent): boolean {
  let all = !component.clocks?.length;
  eachNode(component, (o) => { if (o.unit !== undefined) all = false; });
  return all;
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
 *  that compares instants only with `now`. A comparison with a parameter of the handler gives its constants too, and the search would be
 *  exact without them (at14-proof.md, section 6): a window starts at the arrival or later. */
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
      const piece = iv.map(([a, b, bd]) => [zone.pos(a), zone.pos(b), bd] as const);
      if (!zone.meets(piece)) continue;
      const q = zone.copy();
      for (const [i, j, bd] of piece) q.constrain(i, j, bd);
      yield* go(p + 1, q, [...atoms, ...iv]);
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

/** The zone after time passes in state `s`: every clock grows, bounded by the invariants of `s`. It is never empty (at14-proof.md,
 *  Lemma I); were it, every guard would have no side and no action would be enabled, and the search would leave the state in silence. */
export function elapse(sem: Semantics, s: State, z: Zone): Zone {
  const e = z.copy().up();
  for (const x of sem.invariants(s)) e.constrain(e.pos(x.h), 0, le(x.b));
  if (e.empty()) throw new Error("internal error: a state of the search has no instant within the bounds of its timers and timeouts");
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
 *  instant must pass (an alarm: x_h > b). Tries 0 to 6 decimal digits; null if none works (a bug). Throws `BeyondExact`
 *  when an instant, in ticks, is beyond the exact integers: with more digits it is further beyond. */
export function solveTrace(steps: TraceStep[], last: { h: number; b: number; inv: { h: number; b: number }[] } | null):
  { digits: number; scale: number; at: number[]; clock: Map<number, number> } | null {
  for (let digits = 0; digits <= 6; digits++) {
    const r = trySolve(steps, last, 10 ** digits);
    if (r) return { digits, scale: 10 ** digits, ...r };
  }
  return null;
}

/** The least solution of the trace's bounds, each of the form w >= u - c: every instant at the longest path to it from
 *  T_0 = 0, and none before 0. Bounds of differences have one least solution, which gives every instant its earliest value
 *  at once, so it is also the earliest in order. `raised` finds it, or `eliminated` where that would take long
 *  (item7-proof.md, section 8, "The order of the bounds"). */
function trySolve(steps: TraceStep[], last: { h: number; b: number; inv: { h: number; b: number }[] } | null, scale: number):
  { at: number[]; clock: Map<number, number> } | null {
  // variables: 0 = T_0, then T_j and the clocks in the order they appear
  let n = 1;
  const clocks = new Map<number, number>(), made = new Set<number>();
  const c = (h: number) => { let i = clocks.get(h); if (i === undefined) clocks.set(h, i = n++); return i; };
  const from0: number[] = [], to: number[] = [], less: number[] = [];
  let contradiction = false;
  /** u - w <= bound, with the constant in ms, as w >= u - c in whole ticks: a strict bound "< c" is "<= c - 1 tick", so
   *  the earliest value of each instant leaves room for the ones after it */
  const add = (u: number, w: number, bound: number) => {
    if (bound === INF) return;
    const k = bc(bound) * scale - (bns(bound) ? 0 : 1);
    if (u === w) { if (k < 0) contradiction = true; return; }
    // two instants, each below 2^53 in size, are never this far apart: the bound says nothing
    if (k >= 2 * EXACT) return;
    from0.push(u); to.push(w); less.push(exact(k));
  };
  /** the instants to choose, in order: T_1 … T_k and the clocks made in a window */
  const order: number[] = [], at: number[] = [];
  let before = 0;
  /** where the bounds of each step end */
  const ends: number[] = [];
  const instant = (): number => { const T = n++; order.push(T); at.push(T); add(before, T, le(0)); before = T; return T; };
  for (const st of steps) {
    const T = instant();
    for (const x of st.inv) add(T, c(x.h), le(x.b));
    for (const o of st.ops) {
      if (o.k === "make") {
        const x = c(o.h);
        made.add(x);
        add(x, T, le(o.hi));
        add(T, x, le(-o.lo));
        if (o.lo !== o.hi) order.push(x);
      } else if (o.a !== 0 && o.b !== 0) add(c(o.b), c(o.a), o.bound); // x_h = T - t_h: (T - ta) - (T - tb) = tb - ta
      else if (o.a !== 0) add(T, c(o.a), o.bound); // T - ta
      else if (o.b !== 0) add(c(o.b), T, o.bound); // tb - T
    }
    ends.push(to.length);
  }
  if (last) {
    const T = instant();
    for (const x of last.inv) add(T, c(x.h), le(x.b));
    add(c(last.h), T, lt(-last.b));
    ends.push(to.length);
  }
  if (contradiction) return null;
  for (const x of clocks.values()) if (!made.has(x)) return null;
  const bounds: Bounds = { n, order, from: from0, to, less, ends };
  let value = raised(bounds);
  if (value === "long") value = eliminated(bounds);
  if (!value) return null;
  // a value of 0 that no bound asks for is a choice, made in order: an instant that has to wait for a later choice was
  // chosen too early, and there is no solution at this scale
  const out: number[][] = Array.from({ length: n }, () => []);
  for (let e = 0; e < to.length; e++) if (value[to[e]] === value[from0[e]] - less[e]) out[from0[e]].push(to[e]);
  const chosen = new Array<number>(n).fill(-1);
  [0, ...order].forEach((s, rank) => {
    if (value[s] !== 0 || chosen[s] >= 0) return;
    chosen[s] = rank;
    for (const todo = [s]; todo.length;) for (const w of out[todo.pop()!]) if (chosen[w] < 0) { chosen[w] = rank; todo.push(w); }
  });
  if (order.some((x, i) => chosen[x] > i + 1)) return null;
  return { at: at.map((x) => value[x]), clock: new Map([...clocks].map(([h, x]) => [h, value[x]])) };
}

/** The bounds of a trace: value[to] >= value[from] - less, in the order of the steps (`ends`: where those of each
 *  step end). Value 0 is T_0 = 0, and those of `order` are at least 0. */
interface Bounds { n: number; order: number[]; from: number[]; to: number[]; less: number[]; ends: number[] }
/** `raised` stops when it has looked at this many times the bounds and the values */
const WORK = 16;

/** The least solution, null when there is none, or "long" past `WORK`. The bounds of one step are taken at a time,
 *  and every value settled before the next step, so a bound that goes back raises the instants near it and not all of
 *  them again. There is no solution when a value depends on itself (a cycle of `from`) or T_0 would have to rise. */
function raised({ n, order, from: from0, to, less, ends }: Bounds): number[] | null | "long" {
  const edges = to.length, most = WORK * (edges + n);
  const value = new Array<number>(n).fill(-INF), from = new Array<number>(n).fill(0);
  value[0] = 0;
  for (const x of order) value[x] = 0;
  // the bounds taken so far, by the variable that each starts from, and the variables whose value rose
  const next = new Array<number>(edges).fill(-1), first = new Array<number>(n).fill(-1), waits = new Array<boolean>(n).fill(false);
  /** the rises since `from` was last looked at, and the bounds looked at */
  let rises = 0, work = 0;
  for (let e = 0, step = 0; step < ends.length; step++) {
    const todo: number[] = [];
    /** false when T_0 would have to rise */
    const relax = (i: number): boolean => {
      work++;
      const w = to[i], v = value[from0[i]] - less[i];
      if (v <= value[w]) return true;
      if (w === 0) return false;
      value[w] = exact(v);
      from[w] = from0[i];
      rises++;
      if (!waits[w]) { waits[w] = true; todo.push(w); }
      return true;
    };
    for (; e < ends[step]; e++) {
      next[e] = first[from0[e]];
      first[from0[e]] = e;
      if (!relax(e)) return null;
    }
    for (let k = 0; k < todo.length; k++) {
      waits[todo[k]] = false;
      for (let i = first[todo[k]]; i >= 0; i = next[i]) if (!relax(i)) return null;
      if (rises >= n) { if (cyclic(from)) return null; rises = 0; }
      if (work > most) return "long";
    }
  }
  return value;
}

/** The least solution, or null when there is none. The values are eliminated one by one, each once the steps no
 *  longer name it: its bounds become bounds between the values beside it. Then they are read back, the last one
 *  first. Only the clocks that later steps still name are beside a value, so the cost grows with the steps, whatever
 *  the shape of the paths, and with the square of the clocks alive at once. There is no solution when a value has to
 *  be above itself. */
function eliminated({ n, order, from, to, less }: Bounds): number[] | null {
  const edges = to.length;
  // the bounds between the values not eliminated: into each (u: the largest d of w >= u + d), and out of each
  const into = Array.from({ length: n }, () => new Map<number, number>());
  const out = Array.from({ length: n }, () => new Set<number>());
  /** adds the bound w >= u + d; false when w would have to be above itself */
  const bind = (u: number, w: number, d: number): boolean => {
    if (u === w) return d <= 0;
    if (d <= -2 * EXACT) return true; // (as in `add` above)
    exact(d);
    const was = into[w].get(u);
    if (was === undefined) out[u].add(w);
    if (was === undefined || was < d) into[w].set(u, d);
    return true;
  };
  for (const x of order) bind(0, x, 0);
  /** the last bound that names each value: it is eliminated then, T_0 never */
  const last = new Array<number>(n).fill(-1), gone: number[] = [];
  for (let e = 0; e < edges; e++) last[from[e]] = last[to[e]] = e;
  for (let e = 0; e < edges; e++) {
    if (!bind(from[e], to[e], -less[e])) return null;
    for (const x of [from[e], to[e]]) {
      if (x === 0 || last[x] !== e) continue;
      gone.push(x);
      for (const w of out[x]) {
        const d = into[w].get(x)!;
        into[w].delete(x);
        for (const [u, c] of into[x]) if (!bind(u, w, c + d)) return null;
      }
      for (const u of into[x].keys()) out[u].delete(x);
    }
  }
  const value = new Array<number>(n).fill(-INF);
  value[0] = 0;
  for (const x of gone.reverse()) for (const [u, d] of into[x]) if (value[u] + d > value[x]) value[x] = exact(value[u] + d);
  return value;
}

/** Whether following `from` from some variable comes back to it (0 is the end of every path). */
function cyclic(from: number[]): boolean {
  const seen = new Array<number>(from.length).fill(0);
  seen[0] = -1;
  for (let i = 1; i < from.length; i++) {
    let x = i;
    while (seen[x] === 0) { seen[x] = i; x = from[x]; }
    if (seen[x] === i) return true;
    for (x = i; seen[x] === i; x = from[x]) seen[x] = -1;
  }
  return false;
}

export { Disabled };
