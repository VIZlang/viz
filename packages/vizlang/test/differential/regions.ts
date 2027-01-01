// The region-graph reference for programs with time (F5, docs/design/0.1-language.md "Tests": "On generated timed
// programs with constants up to 3, the region-graph reference explorer and the zone checker agree on verdicts").
//
// Breadth-first search over the step function, as referenceKeyed (reference.ts) does, with a different abstraction
// of time from the checker's zones: the region of Alur and Dill. Each clock x = now - t, shifted by `shift` so that it
// is never negative, is known by its integer part up to M (above M: "beyond") and the order of the fractional
// parts. Time passes one region at a time. A guard against a constant up to M is decided by the region; an instant
// chosen in a window is tried at every region it can be in. It shares with the checker the parser, the typechecker,
// the handler interpreter, the step function and the order of the state's instants (handlesOf); not the DBMs.
//
// The clocks of dates (F5b, item 4) are its own (reference.ts, `refUnits`): their units, their ends, the start of a run
// and the boundary steps are computed here, never by the step function, so gate G5 of docs/design/item4-proof.md
// compares the checker's boundaries, lengths, skipped units and largest constant with an independent definition. Units
// of hours are beyond a graph whose clocks count ms, and need not be: when every constant is a multiple of q, the graph
// of the constants divided by q is the same one with time read in another unit, so clocks count units of q, the greatest
// common divisor.
import { parse } from "../../src/lang/parser.js";
import { RComponent, RService, RType, Value, buildModel } from "../../src/lang/typecheck.js";
import { Chooser, DslComponent, RunContext, Send, TimeRef, TimerOp, Vars } from "../../src/check/impl.js";
import { Action, NeedTest, Semantics, State, StepClock, StepResult, entryTimersOf } from "../../src/run/step.js";
import { everyTake, notATake } from "./takes.js";
import { handlesOf, renameHandles, timeConstants, timeSlots } from "../../src/check/timed.js";
import type { Beside } from "./beside.js";
import { RefResult, RefUnit, canon, gcd, gridOf, keyedPool, refUnits, timeLiterals } from "./reference.js";

/** A clock's region: integer part `I` and fractional class `c` (0: a whole number; 1, 2, …: increasing fractional
 *  parts), or beyond M (`I` = -1). */
interface Reg { I: number; c: number }
const BEYOND: Reg = { I: -1, c: 0 };

/** With comparisons of two stored instants (D2): the place of x_a - x_b among the constants K of G*, as an
 *  index: 2p for an open interval with p constants below it, 2p + 1 for the p-th constant itself. */
function placeOf(v: number, exact: boolean, K: number[]): number {
  const below = K.filter((k) => k < v).length;
  return exact && K.includes(v) ? 2 * below + 1 : 2 * below;
}

export class Region {
  /** `df`: for a pair "a|b" with one clock beyond M, the place of x_a - x_b, kept from the moment it went beyond: a
   *  difference does not change as time passes, so this is the relation ≈ of the design ("Why exact" in D2) */
  constructor(public cl: Map<number, Reg> = new Map(), public df: Map<string, number> = new Map()) {}
  copy() { return new Region(new Map([...this.cl].map(([h, r]) => [h, { ...r }])), new Map(this.df)); }
  /** The place of x_a - x_b among K: from the regions when both are at most M, else as kept. */
  place(a: number, b: number, K: number[]): number {
    // a copy shares its clock: the difference is 0
    if (a === b) return placeOf(0, true, K);
    const ra = this.cl.get(a)!, rb = this.cl.get(b)!;
    if (ra.I < 0 || rb.I < 0) {
      const kept = this.df.get(`${a}|${b}`);
      if (kept !== undefined) return kept;
      const back = this.df.get(`${b}|${a}`);
      if (back === undefined) throw new Error(`reference: no kept difference of ${a} and ${b}`);
      // x_a - x_b is the opposite of x_b - x_a: mirror its place among the (symmetric) constants
      return 2 * K.length - back;
    }
    const d = ra.I - rb.I;
    if (ra.c === rb.c) return placeOf(d, true, K);
    // (d, d + 1) or (d - 1, d): a value strictly inside, which no whole constant equals
    return placeOf(ra.c > rb.c ? d + 0.5 : d - 0.5, false, K);
  }
  /** the number of fractional classes in use */
  classes(): number { return Math.max(0, ...[...this.cl.values()].map((r) => r.c)); }
  /** renumbers the classes 1, 2, … in order, without gaps */
  compact(): this {
    const used = [...new Set([...this.cl.values()].filter((r) => r.I >= 0 && r.c > 0).map((r) => r.c))].sort((a, b) => a - b);
    for (const r of this.cl.values()) if (r.c > 0) r.c = used.indexOf(r.c) + 1;
    return this;
  }
  /** Whether x_h op k (shifted k, whole) holds. */
  holds(h: number, op: string, k: number, M: number): boolean {
    const r = this.cl.get(h)!;
    if (k > M || k < 0) throw new Error(`reference: constant ${k} outside 0..${M}`);
    if (r.I < 0) return op === ">" || op === ">=" || op === "!=";
    if (r.c === 0) {
      switch (op) { case "<": return r.I < k; case "<=": return r.I <= k; case ">": return r.I > k; case ">=": return r.I >= k; case "==": return r.I === k; case "!=": return r.I !== k; }
    }
    // I < x < I + 1
    switch (op) { case "<": case "<=": return r.I + 1 <= k; case ">": case ">=": return r.I >= k; case "==": return false; case "!=": return true; }
    throw new Error(op);
  }
  /** The next region as time passes, or null when time passing changes nothing. */
  delay(M: number, K: number[] = []): Region | null {
    const n = this.copy();
    const live = [...n.cl.values()].filter((r) => r.I >= 0);
    if (!live.length) return null;
    if (live.some((r) => r.c === 0)) {
      // the whole clocks become the smallest fractional class
      for (const r of live) if (r.c > 0) r.c++;
      for (const r of live) if (r.c === 0) r.c = 1;
      return n.compact();
    }
    const top = n.classes();
    const crossing: number[] = [];
    for (const [h, r] of n.cl) {
      if (r.I < 0 || r.c !== top) continue;
      r.I++; r.c = 0;
      if (r.I > M) crossing.push(h);
    }
    // a clock going beyond M keeps the place of its difference with every other clock (D2)
    if (K.length) {
      for (const h of crossing) {
        for (const g of n.cl.keys()) {
          if (g === h || n.df.has(`${h}|${g}`) || n.df.has(`${g}|${h}`)) continue;
          n.df.set(`${h}|${g}`, n.place(h, g, K));
        }
      }
    }
    for (const h of crossing) n.cl.get(h)!.I = -1;
    return n.compact();
  }
  encode(order: number[], K: number[] = []): string {
    const cls = order.map((h) => { const r = this.cl.get(h)!; return r.I < 0 ? "b" : `${r.I}.${r.c}`; }).join(",");
    if (!K.length) return cls;
    // the kept places of the pairs with a clock beyond M, in order
    const kept: string[] = [];
    for (let x = 0; x < order.length; x++) for (let y = x + 1; y < order.length; y++) {
      const a = order[x], b = order[y];
      if (this.cl.get(a)!.I < 0 || this.cl.get(b)!.I < 0) kept.push(String(this.place(a, b, K)));
    }
    return `${cls};${kept.join(",")}`;
  }
}

/** The clock of a step over regions. */
export class RegionClock implements StepClock {
  private k = 0;
  /** the windows asked for, in ms, each with the instant chosen */
  windows: { lo: number; hi: number; h: number }[] = [];
  /** `q`: the ms of one unit of the clocks (1 without dates); shift, M and K are in those units */
  constructor(public reg: Region, private choices: readonly boolean[], private ids: () => number, private shift: number, private M: number, private K: number[] = [], private q = 1) {}
  private inQ(ms: number): number {
    if (ms % this.q !== 0) throw new Error(`reference: ${ms} ms is not a multiple of ${this.q}`);
    return ms / this.q + 0;
  }
  private choose(n: number): number {
    let lo = 0, hi = n;
    while (hi - lo > 1) {
      if (this.k >= this.choices.length) throw new NeedTest();
      const mid = lo + Math.ceil((hi - lo) / 2);
      if (this.choices[this.k++]) hi = mid; else lo = mid;
    }
    return lo;
  }
  private put(v: number): number {
    const h = this.ids();
    this.reg.cl.set(h, v > this.M ? { ...BEYOND } : { I: v, c: 0 });
    this.beside(h);
    return h;
  }
  /** A new clock h (at most R once shifted) beside a clock g beyond M: x_h - x_g < R - M <= -D, below every constant
   *  of G* (this is why M >= R + D) */
  private beside(h: number) {
    if (!this.K.length) return;
    for (const [g, r] of this.reg.cl) if (g !== h && r.I < 0) this.reg.df.set(`${h}|${g}`, 0);
  }
  make(off: number) { return this.put(this.shift - this.inQ(off)); }
  window(loMs: number, hiMs: number) {
    const lo = this.inQ(loMs), hi = this.inQ(hiMs);
    // shifted: x in [shift - hi, shift - lo]
    const a = this.shift - hi, b = this.shift - lo;
    const opts: Reg[] = [];
    const top = this.reg.classes();
    for (let v = a; v <= b; v++) {
      opts.push({ I: v, c: 0 });
      if (v < b) for (let p = 1; p <= 2 * top + 1; p++) opts.push({ I: v, c: p / 2 });
    }
    const pick = opts[this.choose(opts.length)];
    const h = this.ids();
    // a half class sits between two classes (or before the first, after the last); compact renumbers them in order
    this.reg.cl.set(h, { I: pick.I, c: pick.c });
    this.reg.compact();
    this.beside(h);
    this.windows.push({ lo: loMs, hi: hiMs, h });
    return h;
  }
  /** a op b, with x = now - t: x_B - x_A op (offB - offA); one side is now */
  private decide(a: TimeRef, op: string, b: TimeRef): boolean {
    const c = this.inQ(b.off - a.off);
    if (a.base === "now" && b.base === "now") return op === "<" ? 0 < c : op === "<=" ? 0 <= c : op === ">" ? 0 > c : op === ">=" ? 0 >= c : op === "==" ? c === 0 : c !== 0;
    if (a.base !== "now" && b.base !== "now") {
      // two stored instants: x_B - x_A op c, decided by the place of the difference among K (c is one of them)
      if (!this.K.includes(c)) throw new Error(`reference: constant ${c} of a comparison of two instants is not in G*`);
      const place = this.reg.place(b.base, a.base, this.K);
      const v = place % 2 === 1 ? this.K[(place - 1) / 2] : null;
      // an open interval: compare a point strictly inside it with c
      const lo = place === 0 ? -Infinity : this.K[place / 2 - 1], hi = place / 2 >= this.K.length ? Infinity : this.K[place / 2];
      const x = v !== null ? v : lo === -Infinity ? hi - 0.5 : hi === Infinity ? lo + 0.5 : (lo + hi) / 2;
      return op === "<" ? x < c : op === "<=" ? x <= c : op === ">" ? x > c : op === ">=" ? x >= c : op === "==" ? x === c : x !== c;
    }
    // x_B op c (a is now), or -x_A op c, that is x_A op' -c
    if (a.base === "now") return this.reg.holds(b.base as number, op, c + this.shift, this.M);
    const flip: Record<string, string> = { "<": ">", "<=": ">=", ">": "<", ">=": "<=", "==": "==", "!=": "!=" };
    return this.reg.holds(a.base, flip[op], -c + this.shift, this.M);
  }
  test(a: TimeRef, op: string, b: TimeRef) { return this.decide(a, op, b); }
  require(a: TimeRef, op: string, b: TimeRef) { return this.decide(a, op, b); }
}

/** One run of the component's interpreter in a step: of a handler (its port or timer, and its message) or of a read, with
 *  what it was given, and what it returned (nothing: an error of the program, or a choice not made yet). `fresh`: it made a
 *  new value, and `error` is what it threw */
export interface Ran { what: "run" | "read"; name: string; msg: string; vars: Vars; args: Value[]; key?: Value; inst?: Value; out?: { vars: Vars; sends: Send[]; timers?: TimerOp[] }; value?: Value; failed: boolean; error?: unknown; fresh?: true }
/** a copy of what the interpreter was given or gave, which no later write of the step function changes */
const asWas = <T>(x: T): T => (x === null || typeof x !== "object" ? x : Array.isArray(x) ? x.map(asWas) as T : Object.fromEntries(Object.entries(x).map(([k, y]) => [k, asWas(y)])) as T);
/** The interpreter, which keeps its runs in `ran`, and with `beside` compares each with the generated module's */
export const recorded = (Own: typeof DslComponent) => class extends Own {
  ran: Ran[] = [];
  beside?: Beside;
  override run(vars: Vars, port: string, msg: string, args: Value[], choose: Chooser, ctx: RunContext = {}) {
    const x: Ran = { what: "run", name: port, msg, vars: asWas(vars), args: [...args], key: ctx.key, inst: ctx.inst, failed: true };
    this.ran.push(x);
    const given = ctx.fresh ? { ...ctx, fresh: (t: string) => { x.fresh = true; return ctx.fresh!(t); } } : ctx;
    const own = (ch: Chooser, cx: RunContext) => super.run(vars, port, msg, args, ch, cx);
    let out: ReturnType<typeof own>;
    try { out = this.beside ? this.beside.run(own, vars, port, msg, args, choose, given) : own(choose, given); } catch (e) { x.error = e; throw e; }
    x.out = asWas(out);
    x.failed = false;
    return out;
  }
  override read(vars: Vars, name: string, args: Value[], inst?: Value): Value {
    const x: Ran = { what: "read", name, msg: "", vars: asWas(vars), args: [...args], inst, failed: true };
    this.ran.push(x);
    const own = () => super.read(vars, name, args, inst);
    const value = this.beside ? this.beside.read(own, vars, name, args, inst) : own();
    x.value = asWas(value);
    x.failed = false;
    return value;
  }
};
const Recorded = recorded(DslComponent);

/** Rules of a test's own (frontend-rules.ts), given the values the client chooses from and the interpreter, and then the
 *  actions the step function lists in each state, what it says of the state (its checks, the bounds of time, the answers
 *  overdue), and each action the search tries from it, also one that the step function calls not possible (`Within`:
 *  whether at most so many ms passed since an instant of the state, or fewer, with `strict`): what they return, unless it
 *  is "", ends the search with an error */
export type Inspect = (service: RService, first: State, domain: (t: RType) => Value[], component: RComponent, impl: DslComponent) => {
  /** `types`: those of the values that the properties keep, by which the reference takes enough opaque values */
  named: (types: RType[]) => string;
  checked: (s: State, said: ReturnType<Semantics["checkState"]>) => string;
  bounds: (s: State, invariants: ReturnType<Semantics["invariants"]>, alarms: ReturnType<Semantics["alarms"]>) => string;
  listed: (s: State, actions: Action[]) => string;
  stepped: (s: State, a: Action, r: StepResult, taken: Taken) => string;
  /** `said`: the properties whose answer the step function says is owed beyond its bound */
  overdue: (s: State, within: Within, said: string[]) => string;
};
type Within = (handle: number, ms: number, strict?: boolean) => boolean;
/** What a step was given beside its action: the clock of the state before (`within`), whether an instant of the state
 *  after is so many ms after the step's own (`fresh`), the runs of the interpreter, the keys that the `for each`
 *  properties were asked to watch, each with the choice made, and the windows its instants were chosen in */
export interface Taken { within: Within; fresh: (handle: number, after?: number) => boolean; ran: Ran[]; watch?: { property: string; value: Value; on: boolean }[]; windows?: { lo: number; hi: number; h: number }[] }

/** With `target`, only that violation counts: a state or step with another one is a dead end, and the search goes on
 *  until it finds the target or ends. With `narrow`, the search is no reference: it keeps at most `width` states of each
 *  level, down to `depth`, and gives `inspect` the steps of a graph too large to search. With `module`, the module of the
 *  program runs beside the interpreter (beside.ts), and a difference ends the search with an error; it is given the
 *  comparison, whose `differs` the caller reads at the end. */
export function referenceTimed(serviceSrc: string, componentSrc: string, opts: { maxStates?: number; target?: { kind: string; property?: string }; discrete?: Set<string>; inspect?: Inspect; narrow?: { width: number; depth: number }; module?: (service: RService, component: RComponent) => Beside } = {}): RefResult {
  const maxStates = opts.maxStates ?? 200_000;
  let service: RService, component: RComponent, impl: InstanceType<typeof Recorded>, sem: Semantics, vars: { name: string; type: RType }[], K: { shift: number; M: number; K: number[] };
  // the clocks of dates: the units that have instants, of each clock, and its name; q ms are one unit of the clocks
  let units: RefUnit[][] = [], dates: string[] = [], q = 1;
  try {
    const model = buildModel(parse(serviceSrc, "service"), parse(componentSrc, "component"));
    service = model.service;
    const c = component = model.component!;
    sem = new Semantics(service, (impl = new Recorded(c, service)), { ...(c.per ? { per: c.per.type } : {}), timers: c.timers, entryTimers: entryTimersOf(c.vars) });
    impl.beside = opts.module?.(service, c);
    vars = c.vars;
    K = timeConstants(service, c);
    if (c.clocks?.length) {
      // the constants, with the longest unit of its own, in units of their greatest common divisor
      const lits = timeLiterals(service, c), grid = c.clocks.map(gridOf);
      const step = grid.reduce(gcd);
      units = c.clocks.map((d) => refUnits(d, step));
      dates = c.clocks.map((d) => d.name);
      q = [...lits, ...K.K, step].reduce(gcd);
      const lens = units.flat().map((x) => x.to - x.from);
      const big = Math.max(...lits.map(Math.abs), ...lens) / q, lag = (service.time?.lag ?? 0) / q;
      K = { shift: big, M: (K.K.length ? 4 : 3) * big + lag, K: K.K.map((k) => k / q) };
    }
  } catch (e) {
    return { result: "error", message: (e as Error).message };
  }
  const slots = timeSlots(vars);
  const pool = keyedPool(service, vars, sem.bindTypes(), sem);
  const domain = (t: RType): Value[] => {
    switch (t.k) {
      case "bool": return [false, true];
      case "enum": return t.values;
      case "int": return Array.from({ length: t.hi - t.lo + 1 }, (_, i) => t.lo + i);
      case "opaque": return Array.from({ length: pool.get(t.name) ?? 1 }, (_, i) => `#${i + 1}`);
      case "duration": return t.values;
      case "time": return [null];
      // a timeline field (F6b) takes its value in its window when the message arrives
      case "timeline": return [null];
      case "date": return Array.from({ length: t.n }, (_, i) => i); // every unit (F5b)
      case "ordered": throw new Error("the reference explorer takes no ordered values (F6: test/ordered.ts has its own)");
      case "map": case "set": return []; // a variable only: no message carries one
    }
  };
  /** the stored form: instants renamed in order, the region restricted to them */
  const norm = (s: State, reg: Region): { s: State; reg: Region; key: string } => {
    const live = handlesOf(s, slots);
    const map = new Map(live.map((h, i) => [h, i + 1]));
    const df = new Map<string, number>();
    for (const [k, v] of reg.df) {
      const [a, b] = k.split("|").map(Number);
      if (map.has(a) && map.has(b)) df.set(`${map.get(a)}|${map.get(b)}`, v);
    }
    const r = new Region(new Map(live.map((h) => [map.get(h)!, { ...reg.cl.get(h)! }])), df).compact();
    const n = renameHandles(s, slots, map);
    return { s: n, reg: r, key: `${JSON.stringify(n)}|${r.encode(live.map((h) => map.get(h)!), K.K)}` };
  };
  const st = sem.initial();
  if (opts.inspect && st.k !== "ok") { impl!.init(); throw new Error("a rule of the design is broken: the program has a first state, and the step function gives none"); }
  if (st.k !== "ok") return { result: "violation", kind: "runtime_error", failures: [{ kind: "runtime_error" }], level: 0, states: 0 };
  const rules = opts.inspect?.(service, st.state, domain, component, impl);
  const obeyed = (why: string | undefined) => { if (why) throw new Error(`a rule of the design is broken: ${why}`); };
  obeyed(rules?.named(sem.bindTypes()));
  const first = norm(st.state, new Region());
  const seen = new Set<string>([first.key]);
  opts.discrete?.add(canon(first.s));
  let level = [first];
  const goalReached = service.goals.map(() => false);
  const failures: { kind: string; property?: string }[] = [];
  const holds = (reg: Region, h: number, op: string, b: number) => reg.holds(h, op, b / q + K.shift, K.M);
  /** the place among its units of the current unit of clock i */
  const placeIn = (s: State, i: number) => units[i].findIndex((x) => x.unit === s.dk!.t[i]);
  /** a run starts at any instant that is in a unit of every clock: every whole one, and one between each two */
  const starts = (s: State, reg: Region): { s: State; reg: Region }[] => {
    const from = Math.max(...units.map((us) => us[0].from)), to = Math.min(...units.map((us) => us[us.length - 1].to));
    const out: { s: State; reg: Region }[] = [];
    for (let at = from; at < to; at += q) for (const open of [false, true]) {
      const now = units.map((us) => us.find((x) => x.from <= at && at < x.to)!);
      const r = reg.copy(), n = structuredClone(s);
      let h = Math.max(0, ...reg.cl.keys());
      n.dk!.t = now.map((x) => x.unit);
      n.dk!.h = now.map((x) => {
        // the unit ends `left` after `at`, or a fraction less after an instant between `at` and the next whole one
        const left = (x.to - at) / q;
        r.cl.set(++h, { I: K.shift - left, c: open ? 1 : 0 });
        return h;
      });
      out.push({ s: n, reg: r });
    }
    return out;
  };
  /** the ends of units due now: at one instant in the order of the clocks, and none once a range has ended */
  const boundaries = (s: State, reg: Region): { s: State; reg: Region }[] => {
    const due = dates.map((_d, i) => i).filter((i) => holds(reg, s.dk!.h[i]!, ">=", 0));
    if (!due.length || due.some((i) => placeIn(s, i) === units[i].length - 1)) return [];
    const i = due[0], x = units[i][placeIn(s, i) + 1];
    const n = structuredClone(s), r = reg.copy();
    let h = Math.max(0, ...reg.cl.keys());
    r.cl.set(++h, { I: K.shift - (x.to - x.from) / q, c: 0 });
    n.dk!.t[i] = x.unit;
    n.dk!.h[i] = h;
    // the timers of every date reached now are due now
    const now = ++h;
    r.cl.set(now, { I: K.shift, c: 0 });
    n.dk!.ta.forEach((w, k) => { if (w && w.c === i && w.d <= x.unit) { n.tm![k] = now; n.dk!.ta[k] = null; } });
    return [{ s: n, reg: r }];
  };
  const { width, depth: deepest } = opts.narrow ?? { width: Infinity, depth: Infinity };
  let left = 0;
  for (let depth = 0; level.length; depth++) {
    if (depth === deepest) return { result: "inconclusive", states: seen.size };
    // the states kept, spread over the level by a fixed step that is prime to most lengths
    if (level.length > width) level = Array.from({ length: width }, (_, j) => level[(j * 7919) % level.length]);
    const next: typeof level = [];
    for (const { s, reg, key } of level) {
      if (seen.size > maxStates) return { result: "inconclusive", states: seen.size };
      service.goals.forEach((g, i) => { if (s.goal[i] >= g.seq.length) goalReached[i] = true; });
      let dead = false;
      const fail = (kind: string, property?: string) => {
        const t = opts.target;
        if (t && (t.kind !== kind || t.property !== property)) { dead = true; return; }
        failures.push(property === undefined ? { kind } : { kind, property });
      };
      const before = failures.length;
      const sc = sem.checkState(s);
      obeyed(rules?.checked(s, sc));
      if (sc) { fail(sc.kind, sc.kind === "obligation" ? sc.property : undefined); continue; }
      // a timed response owed beyond its bound
      const alarms = sem.alarms(s), invariants = sem.invariants(s);
      obeyed(rules?.bounds(s, invariants, alarms));
      const late = alarms.filter((x) => holds(reg, x.h, ">", x.b)).map((x) => x.property);
      obeyed(rules?.overdue(s, (h, ms) => holds(reg, h, "<=", ms), late));
      for (const x of late) fail("property", x);
      if (failures.length > before || dead) continue;
      const succ: { s: State; reg: Region }[] = [];
      // time passes by one region, within the invariants
      const d = reg.delay(K.M, K.K);
      if (d && invariants.every((x) => holds(d, x.h, "<=", x.b))) succ.push({ s, reg: d });
      let top = Math.max(0, ...reg.cl.keys());
      const ids = () => ++top;
      if (s.dk) succ.push(...(s.dk.t[0] < 0 ? starts(s, reg) : boundaries(s, reg)));
      // the step function lists its own starts and boundary steps: not taken
      const offered = s.dk && s.dk.t[0] < 0 ? [] : sem.enabled(s, domain).filter((x) => x.type !== "tick"), actions = s.dk && s.dk.t[0] < 0 ? [] : everyTake(sem, s, offered);
      // (the rules read the list with every take, so what the step function itself offers out of order is held against it here)
      obeyed(rules && notATake(offered, actions));
      obeyed(rules?.listed(s, actions));
      outer: for (const a of actions) {
        const stack: { ext: boolean[]; watch: NonNullable<Taken["watch"]>; tests: boolean[]; order: number[] }[] = [{ ext: [], watch: [], tests: [], order: [] }];
        while (stack.length) {
          const { ext, watch, tests, order } = stack.pop()!;
          let clk: RegionClock | null = null;
          impl.ran = [];
          const r = sem.step(s, { ...a, watch: watch.map((x) => x.on), order }, ext, { fork: true, everyOrder: true, clock: () => (clk = new RegionClock(reg.copy(), tests, ids, K.shift, K.M, K.K, q)) });
          // the programs the rules read have no external and no collection
          if (rules && (r.k === "need_external" || r.k === "cut" || r.k === "need_order")) obeyed(`${a.type} gives ${r.k}`);
          if (r.k === "need_external") { stack.push({ ext: [...ext, true], watch, tests, order }, { ext: [...ext, false], watch, tests, order }); continue; }
          if (r.k === "cut") throw new Error("internal error: a run with more than 12 external results, which this reference explorer does not model (D6)");
          if (r.k === "need_watch") { const w = { property: r.property, value: r.value }; stack.push({ ext, watch: [...watch, { ...w, on: true }], tests, order }, { ext, watch: [...watch, { ...w, on: false }], tests, order }); continue; }
          if (r.k === "need_test") { stack.push({ ext, watch, tests: [...tests, true], order }, { ext, watch, tests: [...tests, false], order }); continue; }
          if (r.k === "need_order") { for (let i = r.n - 1; i >= 0; i--) stack.push({ ext, watch, tests, order: [...order, i] }); continue; }
          const then = clk as RegionClock | null;
          obeyed(impl.beside?.differs);
          obeyed(rules?.stepped(s, a, r, { within: (h, ms, strict) => holds(reg, h, strict ? "<" : "<=", ms), fresh: (h, after = 0) => holds(then?.reg ?? reg, h, "==", -after), ran: impl.ran, watch, windows: then?.windows ?? [] }));
          if (r.k === "disabled") continue;
          if (r.k === "violation") { fail(r.kind, r.property); if (opts.target) continue; break outer; }
          succ.push({ s: r.state, reg: then?.reg ?? reg });
        }
      }
      // a step shares with its state what it does not change, and changes nothing of it (looked at in one state of four)
      if (rules && ++left % 4 === 0 && !key.startsWith(`${JSON.stringify(s)}|`)) obeyed("a step changes the state it is taken from");
      if (failures.length) continue; // the level of the first violation: finish it, add nothing new (so no budget ends the search with a violation found and not told)
      for (const x of succ) {
        const nx = norm(x.s, x.reg);
        if (seen.has(nx.key)) continue;
        seen.add(nx.key);
        opts.discrete?.add(canon(nx.s));
        next.push(nx);
      }
    }
    if (failures.length) return { result: "violation", kind: failures[0].kind, failures, level: depth, states: seen.size };
    level = next;
  }
  if (service.goals.some((_, i) => !goalReached[i])) return { result: "unreachable_goal", states: seen.size };
  return { result: "proved", states: seen.size };
}
