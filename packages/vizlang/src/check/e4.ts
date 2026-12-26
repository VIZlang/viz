// Engine E4 (docs/design/0.1-language.md, "Engines"; step 15): integers as sets, in BDDs, for wide ranges. Opt-in
// (`viz check --engine bdd`), with the semantics of the default engines: it changes no verdict.
//
// A state of the search is a skeleton and a set. The skeleton is a state of the step function (src/run/step.ts) in
// which every integer is a placeholder "$j", one per place (variable, message field), numbered in the order a
// traversal of the state meets them; the set holds the values the places may take together, as a BDD over the bits
// of each place (variable order: bit by bit from the most significant, the places interleaved, each place's bit next
// to its bit in the next state). The step function moves the placeholders like any value; the handlers run in
// `SymComponent`, a twin of the interpreter (impl.ts, DslComponent) whose integers are bit-vectors over those bits:
// + and - are circuits, and every comparison, range check and check of an external's argument (an exact integer) is a
// choice, which the search tries both ways (through the step function's channel for symbolic tests, NeedTest), each
// under its condition. A step from a skeleton and a set gives, per path through the handler, the next skeleton and the
// image of the set.
//
// The search is breadth-first over the sets: a level holds, per skeleton, the values reached there for the first
// time. A failure is found at the first level where it is possible, as in the default engines. Its witness is
// concrete: values picked in the failing set, and a predecessor at each level before (a pre-image), down to the
// initial state; `viz run` replays those actions, so the counterexample is the ordinary trace format.
//
// Opaque values (item 5 of 0.2, docs/design/item5-proof.md, PO7) stay in the skeleton, in canonical form: in each
// opaque type, the first value a fixed traversal of the state meets is "#1", the next new one "#2", and so on (`Places`).
// The environment chooses each opaque field of a message among the values of the state, the fresh ones that earlier
// fields of the message took, and one new fresh value; == and != are decided on the names. The witness gives them back
// the names of a trace: a new value gets a name not used before in it.
//
// Dates (PO8) are integers too: the index of the unit, in the range of the type. `none` and the values of `duration`
// types stay in the skeleton, as an enum's do. A calendar function is a table of affine pieces (calendar-table.ts),
// selected on the bits; the operands outside its domain, and those where it raises an error, are choices.
//
// The clock of dates, in a program without `time` (Lemma 9): one more place, the number of the boundary steps taken from
// the list of them all (clock-list.ts). A run starts at any position where time can pass, a boundary step adds one, any
// other step needs such a position, and now(D) is a table of the position. The witness gives `viz run` the start and the
// time that passes, in the instants the default search writes.
//
// The subset (E4 refuses the rest): the forms of 0.x (integers, enums, bools and opaque values; + and -; plain ports;
// faults; externals that are not pure), dates with their clock but without `time`, values of `duration` types, and
// properties that bind no integer and no date field.
import { errorCode, type RuntimeCode } from "../codes/index.js";
import { Clocks, datesOf, DateSpec, type RunStart, startBefore } from "../lang/dates.js";
import { EventSet, Expr, LangError, Stmt, propEvents, eventText } from "../lang/ast.js";
import { RComponent, RService, RType, Value, newForms, typeName } from "../lang/typecheck.js";
import { Bdd, BddLimit, Node, Vec } from "./bdd.js";
import { CalendarTable, Piece, buildTable, calendarDomain, callsOf } from "./calendar-table.js";
import { ClockList, clockList } from "./clock-list.js";
import { ComponentImpl, DslComponent, NeedChoice, RuntimeErr, Send, Vars, Chooser, checkValue } from "./impl.js";
import { Action, MAX_EXTERNAL_CALLS, Msg, NeedTest, Semantics, State, StepResult, entryTimersOf } from "../run/step.js";
import { Renderer } from "../run/render.js";
import { run as runTrace } from "../run/run.js";
import { TraceFresh } from "./domains.js";
import { CheckOptions, CheckResult, DEFAULT_MAX_STATES, cutResult } from "./explore.js";
import { describeProperty, stretchesLimit } from "./keyed.js";

/** the most integer places of one state: the recursion of the BDD operations goes as deep as their bits (64 places of
 *  32 bits, in this state and the next, are 4,096 variables) */
const MAX_SLOTS = 64;
/** the most BDD nodes before the search stops as inconclusive */
const MAX_NODES = 4_000_000;

/** Why a program is outside E4, or null. */
export function e4Refusal(service: RService, comp: RComponent): string | null {
  if (service.ports.some((p) => p.from || p.contract.requests || p.contract.reads)) return "it uses request clauses, reads or senders";
  // the clock of dates is taken without `time`, which is a form of 0.1 whatever the component reads
  if (newForms(service, comp.clocks?.length ? { ...comp, clocks: [] } : comp, false)) return "it uses forms of 0.1 (keys, time, maps and sets, * / %, dates, ordered values, timelines, brokers, pure externals, outcome events or only if)";
  for (const pr of service.properties) {
    for (const e of propEvents(pr.p)) {
      if (!e.binds || e.dir === "~" || e.dir === "is") continue;
      const fs = service.portByName.get(e.port)!.contract.messages.get(e.msg)!.fields;
      if (e.binds.some((b, i) => b !== null && fs[i]?.type.k === "int")) return `property '${pr.name}' binds an integer field (${eventText(e)})`;
      if (e.binds.some((b, i) => b !== null && fs[i]?.type.k === "date")) return `property '${pr.name}' binds a date field (${eventText(e)})`;
    }
  }
  const okExpr = (e: Expr): boolean => {
    switch (e.k) {
      case "int": case "bool": case "none": case "id": case "dur": case "datelit": case "today": return true;
      case "call": return e.args.every(okExpr);
      case "fn": return !!e.spec && e.args.every(okExpr);
      case "un": return okExpr(e.e);
      case "bin": return ["+", "-", "==", "!=", "<", "<=", ">", ">=", "and", "or"].includes(e.op) && okExpr(e.l) && okExpr(e.r);
      default: return false;
    }
  };
  const okStmt = (s: Stmt): boolean => s.k === "assign" ? okExpr(s.e)
    : s.k === "send" ? !s.key && s.args.every(okExpr)
    : s.k === "if" ? okExpr(s.cond) && s.then.every(okStmt) && s.else.every(okStmt)
    : false;
  for (const h of comp.handlers.values()) if (!h.body.every(okStmt)) return `a handler uses a statement or expression outside E4 (${h.port}?${h.msg})`;
  return null;
}

/** an integer of a handler: a bit-vector and the interval its values lie in */
interface SymInt { v: Vec; lo: bigint; hi: bigint }
/** the largest integer a value outside a handler can be: 2^53 - 1 (F4) */
const EXACT = BigInt(Number.MAX_SAFE_INTEGER);
const isSym = (x: unknown): x is SymInt => typeof x === "object" && x !== null && "v" in x && "lo" in x;
/** the bits of two's complement that hold every value of [lo, hi] */
function widthOf(lo: bigint, hi: bigint): number {
  let w = 1;
  while (lo < -(1n << BigInt(w - 1)) || hi > (1n << BigInt(w - 1)) - 1n) w++;
  return w;
}

/** the values of an integer or date type */
const rangeOf = (t: Extract<RType, { k: "int" | "date" }>): { lo: bigint; hi: bigint } => (t.k === "int" ? { lo: BigInt(t.lo), hi: BigInt(t.hi) } : { lo: 0n, hi: BigInt(t.n - 1) });

/** The calendar tables of a search; their calls are counted, and charged to its budget, before any is made
 *  (docs/design/item5-proof.md 3.3). `made`: the tables of the check, each built once. The search by levels charges its
 *  own budget for one that the first search built, so that its result does not depend on that search.
 *
 *  A table that only a dropped listing read is not charged, but its calls were made: they are counted apart (`idle`), up
 *  to the budget once more. So a search makes at most twice the budget. */
class CalendarTables {
  /** the tables charged, with their calls */
  private own = new Map<string, bigint>();
  private calls = 0n;
  /** the tables that a dropped listing built, and their calls */
  private idle = new Set<string>();
  private idleCalls = 0n;
  /** while the first listing of an action runs, which may be dropped: the calls of the tables it built */
  private tried: bigint | null = null;
  constructor(private budget: number, private made: Map<string, CalendarTable>) {}
  get(name: string, spec: DateSpec, lo: bigint, hi: bigint, nlo: bigint, nhi: bigint): CalendarTable {
    const key = [name, spec.g, spec.a, lo, hi, nlo, nhi].join(" ");
    if (!this.own.has(key)) {
      const its = callsOf(lo, hi, nlo, nhi), calls = this.calls + its;
      if (calls > BigInt(this.budget)) throw new E4Limit(`the table of '${name}' over ${hi - lo + 1n} dates${nhi > nlo ? ` and ${nhi - nlo + 1n} numbers of months` : ""} takes the calls of the calendar to ${calls}, more than the state budget of ${this.budget}`, "limit.e4_calendar_calls");
      if (this.tried !== null && !this.idle.has(key)) {
        if (this.idleCalls + this.tried + its > BigInt(this.budget)) throw new GivenUp();
        this.tried += its;
      }
      this.calls = calls;
      this.own.set(key, its);
      if (!this.made.has(key)) this.made.set(key, buildTable(name, spec, Number(lo), Number(hi), nlo, nhi));
    }
    return this.made.get(key)!;
  }
  /** The first listing of an action, `list`: what it gives, or the error it threw, and what drops it: the charges it
   *  made are taken back, and the tables it built are idle. */
  first<T>(list: () => T): { got: T | null; error: unknown; drop: () => void } {
    const own = new Map(this.own), calls = this.calls;
    const drop = () => {
      for (const [key, its] of this.own) if (!own.has(key) && !this.idle.has(key)) { this.idle.add(key); this.idleCalls += its; }
      this.own = own;
      this.calls = calls;
    };
    this.tried = 0n;
    try { return { got: list(), error: null, drop }; } catch (error) { return { got: null, error, drop }; } finally { this.tried = null; }
  }
}
/** a first listing stops: a table more, and the calls of those that dropped listings built could pass the budget */
class GivenUp extends Error {}

/** The interpreter of the handlers over symbolic integers (the subset of e4Refusal), the twin of DslComponent. */
class SymComponent implements ComponentImpl {
  private varType: Map<string, RType>;
  /** the values of the current path: the set the step starts from, less those that a check took off */
  path: Node = 1;
  /** at a NeedTest, the path on each side of the choice: false, then true. The step is taken again from each, and makes
   *  no choice up to there, since one side of each is empty */
  sides: [Node, Node] = [0, 0];
  /** the integers the handler made, by placeholder */
  made = new Map<string, SymInt>();
  /** an error of E4 itself during the handler (a limit, or a bug): the step function would report any error of a
   *  handler as a runtime_error, so the search rethrows this one instead */
  internal: unknown = null;
  /** the interval of each place the handler reads, by placeholder: the range of its type, which the range checks keep */
  private ranges = new Map<string, { lo: bigint; hi: bigint }>();
  /** the results of the calendar tables, by table and operand (a node keeps its meaning for the whole search) */
  private looked = new Map<CalendarTable, Map<string, { errors: [RuntimeCode, Node][]; x: SymInt }>>();
  /** now(D) of the state the step starts from, by the name of the type */
  private now: (type: string) => SymInt = () => { throw new Error("internal error: E4: now(…) without a clock"); };
  constructor(private c: RComponent, private s: RService, private bdd: Bdd, private slotSym: (j: number) => SymInt, private tables: CalendarTables) {
    this.varType = new Map(c.vars.map((v) => [v.name, v.type]));
  }
  variables() { return this.c.vars.map((v) => ({ name: v.name, type: v.type })); }
  declaration() { return this.c; }
  init(): Vars {
    const o: Vars = {};
    for (const v of this.c.vars) o[v.name] = v.type.k === "int" || (v.type.k === "date" && typeof v.init === "number") ? `$c${v.init}` : v.init;
    return o;
  }
  hasHandler(port: string, msg: string) { return this.c.handlers.has(`${port}?${msg}`); }
  begin(set: Node, now?: (type: string) => SymInt) { this.path = set; this.made = new Map(); this.internal = null; if (now) this.now = now; }
  /** whether the date `d` of a message is inside its window, `D[lo..hi]` units after now(D): a choice */
  inWindow(d: Value, t: Extract<RType, { k: "date" }>): boolean {
    if (typeof d === "string") this.ranges.set(d, rangeOf(t));
    const x = this.int(d), now = this.now(t.name), w = t.win!;
    return this.branch(this.bdd.and(this.cmp(x, ">=", this.add(now, this.cst(BigInt(w.lo)), false)), this.cmp(x, "<=", this.add(now, this.cst(BigInt(w.hi)), false))));
  }

  // ---- integers
  private cst(c: bigint): SymInt { const w = widthOf(c, c); return { v: this.bdd.constVec(c, w), lo: c, hi: c }; }
  private int(x: Value | SymInt): SymInt {
    if (isSym(x)) return x;
    if (typeof x === "string" && x.startsWith("$")) {
      const m = this.made.get(x);
      if (m) return m;
      if (x.startsWith("$c")) return this.cst(BigInt(x.slice(2)));
      return { ...this.slotSym(Number(x.slice(1))), ...this.ranges.get(x) };
    }
    if (typeof x === "number") return this.cst(BigInt(x));
    throw new Error(`internal error: E4: ${JSON.stringify(x)} is not an integer`);
  }
  private add(a: SymInt, b: SymInt, sub: boolean): SymInt {
    const w = Math.max(a.v.length, b.v.length) + 1;
    const x = this.bdd.sext(a.v, w), y = this.bdd.sext(b.v, w);
    return sub ? { v: this.bdd.add(x, this.bdd.neg(y)), lo: a.lo - b.hi, hi: a.hi - b.lo }
      : { v: this.bdd.add(x, y), lo: a.lo + b.lo, hi: a.hi + b.hi };
  }
  private cmp(a: SymInt, op: string, b: SymInt): Node {
    const w = Math.max(a.v.length, b.v.length) + 1;
    const x = this.bdd.sext(a.v, w), y = this.bdd.sext(b.v, w);
    switch (op) {
      case "==": return this.bdd.eq(x, y);
      case "!=": return this.bdd.not(this.bdd.eq(x, y));
      case "<": return this.bdd.lt(x, y);
      case ">": return this.bdd.lt(y, x);
      case "<=": return this.bdd.not(this.bdd.lt(y, x));
      default: return this.bdd.not(this.bdd.lt(x, y));
    }
  }
  /** a choice on `cond` within the current path: no choice when one side is empty */
  private branch(cond: Node): boolean {
    const t = this.bdd.and(this.path, cond);
    if (t === 0) { this.path = this.bdd.and(this.path, this.bdd.not(cond)); return false; }
    const f = this.bdd.and(this.path, this.bdd.not(cond));
    if (f === 0) { this.path = t; return true; }
    this.sides = [f, t];
    throw new NeedTest();
  }
  /** a placeholder for an integer the handler made */
  private place(x: SymInt): string {
    const p = `$n${this.made.size}`;
    this.made.set(p, x);
    return p;
  }
  /** the placeholder of a computed argument of external `name`, checked as DslComponent checks it: an integer beyond
   *  2^53 - 1 never leaves the handler. No choice for an expression whose interval lies within */
  private exact(x: SymInt, name: string): string {
    if (x.lo < -EXACT || x.hi > EXACT) {
      const ok = this.bdd.and(this.cmp(x, ">=", this.cst(-EXACT)), this.cmp(x, "<=", this.cst(EXACT)));
      if (!this.branch(ok)) throw new RuntimeErr(`argument of '${name}' is beyond the exact integers`, undefined, { code: "runtime.beyond_exact" });
    }
    return this.place(x);
  }
  /** the value of type t, checked as DslComponent checks it; an integer or a date within its range on this path (a
   *  none is checked below, as any value that is not a set) */
  private checked(t: RType, v: Value | SymInt, what: string, where: string): Value {
    if (t.k === "int" || (t.k === "date" && v !== null && v !== undefined)) {
      const x = this.int(v), { lo, hi } = rangeOf(t);
      const ok = this.bdd.and(this.cmp(x, ">=", this.cst(lo)), this.cmp(x, "<=", this.cst(hi)));
      if (!this.branch(ok)) throw new RuntimeErr(`${what} is outside ${typeName(t)}`, where, { code: t.k === "int" ? "runtime.out_of_range" : "runtime.date_out_of_range" });
      // a place copied as it is keeps its placeholder: the next state takes it by the cheap relation of a copy
      return typeof v === "string" ? v : this.place({ v: x.v, lo: x.lo > lo ? x.lo : lo, hi: x.hi < hi ? x.hi : hi });
    }
    try { return checkValue(t, v, what); } catch (e) { if (e instanceof RuntimeErr) e.where = where; throw e; }
  }

  /** A calendar function of a date (Lemma 8): the choice on the calendar's domain, then one on each error the function
   *  raises there, then its value, read from its table. `d` and `n` as evaluated; `n` 0 for a function of the date
   *  alone. */
  private calendar(name: string, d: Value | SymInt, n: SymInt, spec: DateSpec, where: string): SymInt {
    if (d === null || d === undefined) throw new RuntimeErr(`'${name}' of a date that is none`, where, { code: "runtime.date_none" });
    const x = this.int(d), D = calendarDomain(spec);
    if (x.lo < D.lo || x.hi > D.hi) {
      const inside = this.bdd.and(this.cmp(x, ">=", this.cst(D.lo)), this.cmp(x, "<=", this.cst(D.hi)));
      if (!this.branch(inside)) throw new RuntimeErr(`'${name}' of a date beyond the dates the calendar covers`, where, { code: "runtime.calendar_out_of_range" });
    }
    const t = this.tables.get(name, spec, x.lo > D.lo ? x.lo : D.lo, x.hi < D.hi ? x.hi : D.hi, n.lo, n.hi);
    const r = this.look(t, x, n);
    for (const [code, at] of r.errors) if (this.branch(at)) throw new RuntimeErr(`'${name}' raises an error`, where, { code });
    return r.x;
  }
  /** the table as a function of the bits: where each error is raised, and the value elsewhere */
  private look(t: CalendarTable, x: SymInt, n: SymInt): { errors: [RuntimeCode, Node][]; x: SymInt } {
    let of = this.looked.get(t);
    if (!of) this.looked.set(t, of = new Map());
    const key = `${x.v.join(" ")}/${n.v.join(" ")}`;
    const had = of.get(key);
    if (had) return had;
    // consecutive numbers of months with one row (the errors beyond the years) are one entry
    const rows: { hi: number; row: Piece[] }[] = [];
    t.rows.forEach((row, i) => { const l = rows[rows.length - 1]; if (l && l.row === row) l.hi = i; else rows.push({ hi: i, row }); });
    const b = this.bdd, all = rows.flatMap((x) => x.row), good = all.filter((p) => !p.code);
    const codes = [...new Set(all.flatMap((p) => (p.code ? [p.code] : [])))];
    const least = (xs: number[]) => BigInt(xs.reduce((a, c) => Math.min(a, c), 0)), most = (xs: number[]) => BigInt(xs.reduce((a, c) => Math.max(a, c), 0));
    // what the table says at (x, n): whether x is added, each code, then the bits of c
    const cw = widthOf(least(good.map((p) => p.c)), most(good.map((p) => p.c)));
    const says = (p: Piece): Vec => [p.add ? 1 : 0, ...codes.map((c): Node => (p.code === c ? 1 : 0)), ...b.constVec(BigInt(p.c), cw)];
    /** the leaf of the first index i of [from, to] whose guard holds, the last one if none before it does */
    const first = (from: number, to: number, guard: (i: number) => Node, leaf: (i: number) => Vec): Vec => {
      if (from === to) return leaf(from);
      const mid = (from + to) >> 1, g = guard(mid);
      if (g === 1) return first(from, mid, guard, leaf);
      if (g === 0) return first(mid + 1, to, guard, leaf);
      const l = first(from, mid, guard, leaf), r = first(mid + 1, to, guard, leaf);
      return l.map((y, i) => b.ite(g, y, r[i]));
    };
    const at = first(0, rows.length - 1, (i) => this.cmp(n, "<=", this.cst(t.nlo + BigInt(rows[i].hi))),
      (i) => first(0, rows[i].row.length - 1, (k) => this.cmp(x, "<=", this.cst(BigInt(rows[i].row[k].hi))), (k) => says(rows[i].row[k])));
    // the values lie in [lo, hi]: the sum, exact on its width, is cut to theirs
    let lo: bigint | null = null, hi: bigint | null = null;
    for (const { row } of rows) row.forEach((p, k) => {
      if (p.code) return;
      const a = BigInt(p.add ? (k ? row[k - 1].hi + 1 : t.lo) + p.c : p.c), z = BigInt(p.add ? p.hi + p.c : p.c);
      if (lo === null || a < lo) lo = a;
      if (hi === null || z > hi) hi = z;
    });
    const w = Math.max(x.v.length, cw) + 1;
    const sum = b.add(b.sext(x.v, w).map((y) => b.and(y, at[0])), b.sext(at.slice(1 + codes.length), w));
    const res = { errors: codes.map((c, i): [RuntimeCode, Node] => [c, at[1 + i]]), x: { v: sum.slice(0, widthOf(lo ?? 0n, hi ?? 0n)), lo: lo ?? 0n, hi: hi ?? 0n } };
    of.set(key, res);
    return res;
  }

  run(vars: Vars, port: string, msg: string, args: Value[], choose: Chooser) {
    const h = this.c.handlers.get(`${port}?${msg}`)!;
    const place = (t: RType, v: Value) => { if ((t.k === "int" || t.k === "date") && typeof v === "string") this.ranges.set(v, rangeOf(t)); };
    this.ranges.clear();
    for (const v of this.c.vars) place(v.type, vars[v.name] as Value);
    this.s.portByName.get(port)!.contract.messages.get(msg)!.fields.forEach((f, i) => place(f.type, args[i]));
    const env = new Map<string, Value | SymInt>();
    h.params.forEach((p, i) => env.set(p, args[i]));
    const st: Record<string, Value | SymInt> = { ...(vars as Record<string, Value>) };
    const sends: Send[] = [];
    try {
      this.exec(h.body, st, env, sends, choose);
    } catch (e) {
      if (e instanceof RuntimeErr || e instanceof NeedTest || e instanceof NeedChoice) throw e;
      this.internal = e;
      throw new RuntimeErr("internal error of engine E4");
    }
    return { vars: st as Vars, sends };
  }

  private exec(stmts: Stmt[], st: Record<string, Value | SymInt>, env: Map<string, Value | SymInt>, sends: Send[], choose: Chooser) {
    for (const s of stmts) {
      const where = `line ${s.loc.line}`;
      if (s.k === "assign") {
        const v = this.eval(s.e, st, env, sends, choose);
        const t = this.varType.get(s.name)!;
        // an opaque or date variable may hold none, as in impl.ts; only sending none is an error
        st[s.name] = (t.k === "opaque" || t.k === "date") && (v === null || v === undefined) ? null : this.checked(t, v, `'${s.name}'`, where);
      } else if (s.k === "send") {
        const msg = this.s.portByName.get(s.port)!.contract.messages.get(s.msg)!;
        const args = s.args.map((a, i) => this.checked(msg.fields[i].type, this.eval(a, st, env, sends, choose), `field '${msg.fields[i].name}' of ${s.port}!${s.msg}`, where));
        sends.push({ port: s.port, msg: s.msg, args });
      } else if (s.k === "if") {
        const c = this.eval(s.cond, st, env, sends, choose);
        this.exec(c ? s.then : s.else, st, env, sends, choose);
      } else throw new Error(`internal error: E4: statement ${s.k}`);
    }
  }

  private eval(e: Expr, st: Record<string, Value | SymInt>, env: Map<string, Value | SymInt>, sends: Send[], choose: Chooser): Value | SymInt {
    switch (e.k) {
      case "int": return this.cst(BigInt(e.v));
      case "bool": return e.v;
      case "none": return null;
      case "dur": return e.v;
      case "datelit": return this.cst(BigInt(e.idx!));
      case "today": return this.now(e.type);
      case "fn": {
        // the calendar functions: every argument is evaluated before the date is found to be none, as in impl.ts
        const [d, n] = e.args.map((a) => this.eval(a, st, env, sends, choose));
        return this.calendar(e.name, d, n === undefined ? this.cst(0n) : this.int(n), e.spec!, `line ${e.loc.line}`);
      }
      case "id":
        if (env.has(e.name)) return env.get(e.name)!;
        if (Object.prototype.hasOwnProperty.call(st, e.name)) return st[e.name]; // own properties only, as in impl.ts
        return e.name; // enum literal
      case "call": {
        const args = e.args.map((a) => {
          const v = this.eval(a, st, env, sends, choose);
          if (!isSym(v)) return v;
          return this.exact(v, e.name);
        });
        return choose(e.name, args as Value[], sends.length);
      }
      case "un": {
        const v = this.eval(e.e, st, env, sends, choose);
        if (e.op === "not") return !v;
        return this.add(this.cst(0n), this.int(v), true);
      }
      case "bin": {
        if (e.op === "and") return (this.eval(e.l, st, env, sends, choose) as boolean) && (this.eval(e.r, st, env, sends, choose) as boolean);
        if (e.op === "or") return (this.eval(e.l, st, env, sends, choose) as boolean) || (this.eval(e.r, st, env, sends, choose) as boolean);
        const l = this.eval(e.l, st, env, sends, choose);
        let r = this.eval(e.r, st, env, sends, choose);
        if (e.date) {
          // none only in == and !=, which decide it on the skeleton below; a duration counts units
          if ((l === null || r === null) && e.op !== "==" && e.op !== "!=") throw new RuntimeErr(`a date in '${e.op}' is none; test it with '== none' first`, `line ${e.loc.line}`, { code: "runtime.date_none" });
          if (e.unit) r = (r as number) / e.unit;
        }
        const num = (x: unknown) => isSym(x) || typeof x === "number" || (typeof x === "string" && x.startsWith("$"));
        if (e.op === "+" || e.op === "-") return this.add(this.int(l), this.int(r), e.op === "-");
        if ((e.op === "==" || e.op === "!=") && !(num(l) && num(r))) return e.op === "==" ? l === r : l !== r;
        return this.branch(this.cmp(this.int(l), e.op, this.int(r)));
      }
      default: throw new Error(`internal error: E4: expression ${e.k}`);
    }
  }
}

/** a skeleton: the state with its integers numbered "$0", "$1", …, and where each of them came from */
interface Canon { key: string; state: State; src: string[] }
function canon(s: State): Canon {
  const src: string[] = [];
  const walk = (x: unknown): unknown => {
    if (typeof x === "string" && x.startsWith("$")) { src.push(x); return `$${src.length - 1}`; }
    if (Array.isArray(x)) return x.map(walk);
    if (x && typeof x === "object") return Object.fromEntries(Object.entries(x).map(([k, y]) => [k, walk(y)]));
    return x;
  };
  const state = walk(s) as State;
  return { key: JSON.stringify(state), state, src };
}

/** The places of a state that hold a value, with their types, in a fixed order that depends on the shape of the state
 *  only: the variables in declaration order, the messages in flight to the component and from it and the clients' last
 *  messages, port by port, then the values the monitors bind (Lemma 3 of docs/design/item5-proof.md). */
class Places {
  /** per port, per message: the types of its fields */
  private fields: Map<string, RType[]>[];
  /** per property: the types of its monitor's entries, null for a flag or a count; null for a monitor without values */
  private monitors: ((RType | null)[] | null)[];
  /** the opaque types of the program: their index is the class of TraceFresh */
  readonly opaque: string[];
  constructor(service: RService, private comp: RComponent) {
    this.fields = service.ports.map((p) => new Map([...p.contract.messages.values()].map((m) => [m.name, m.fields.map((f) => f.type)])));
    this.monitors = service.properties.map((pr) => {
      const p = pr.p;
      if (p.k !== "respond" && !(p.k === "precedes" && p.each)) return null;
      // the values bound by the first event of the trigger, as Semantics keeps them: [open, value…]
      const e = p.a[0];
      const i = service.ports.findIndex((x) => x.name === e.port);
      const ts = this.fields[i].get(e.msg)!;
      return [null, ...(e.binds ?? []).flatMap((b, k) => (b === null ? [] : [ts[k]]))];
    });
    const types = [...comp.vars.map((v) => v.type), ...this.fields.flatMap((m) => [...m.values()].flat())];
    this.opaque = [...new Set(types.flatMap((t) => (t.k === "opaque" ? [t.name] : [])))];
  }
  /** the state with `f` applied to each value, in the order of the places */
  map(s: State, f: (t: RType, v: Value) => Value): State {
    const v: Vars = { ...s.v };
    for (const x of this.comp.vars) v[x.name] = f(x.type, v[x.name] as Value);
    const msg = <M extends { m: string; a: Value[] }>(i: number, m: M): M => { const ts = this.fields[i].get(m.m)!; return { ...m, a: m.a.map((x, k) => f(ts[k], x)) }; };
    const ci = s.ci.map((q, i) => q.map((m) => msg(i, m)));
    const co = s.co.map((q, i) => q.map((m) => msg(i, m)));
    const last = s.last.map((m, i) => m && msg(i, m));
    const mon = s.mon.map((m, j) => { const ts = this.monitors[j]; return ts ? (m as Value[]).map((x, k) => (ts[k] ? f(ts[k]!, x) : x)) : m; });
    return { ...s, v, ci, co, last, mon };
  }
  /** the state with its opaque values in canonical form, and the new name of each value, per opaque type */
  rename(s: State): { state: State; names: Map<Value, Value>[] } {
    const names = this.opaque.map(() => new Map<Value, Value>());
    const state = this.map(s, (t, v) => {
      if (t.k !== "opaque" || v === null || v === undefined) return v;
      const m = names[this.opaque.indexOf(t.name)];
      if (!m.has(v)) m.set(v, `#${m.size + 1}`);
      return m.get(v)!;
    });
    return { state, names };
  }
  /** the types of the fields of message `msg` of port `i` */
  of(i: number, msg: string): RType[] { return this.fields[i].get(msg)!; }
}

/** an action of the search: one of the step function, the start of a run with clocks of dates, or its next boundary */
type Act = Action | { type: "start" } | { type: "boundary" };
/** The state with the position of the run in the events of the clock of dates, null before the run starts: E4's own
 *  part of a state, which the step function copies. */
type Placed = State & { pos?: string | null };

/** The step function on E4's states: the program has no clock for it, and a window is a choice on the position. */
class SymSemantics extends Semantics {
  constructor(service: RService, private sym: SymComponent, opts: ConstructorParameters<typeof Semantics>[2]) { super(service, sym, opts); }
  override outOfWindow(_s: State, i: number, m: Msg): string | null {
    for (const [k, f] of this.ports[i].contract.messages.get(m.m)!.fields.entries()) {
      if (f.type.k === "date" && f.type.win && m.a[k] !== null && !this.sym.inWindow(m.a[k], f.type)) return f.name;
    }
    return null;
  }
}

interface Failure { level: number; kind: string; property?: string; key: string; set: Node; step?: { a: Act; ext: boolean[] } }

/** A resource limit of E4 (BDD nodes, integer places, calls of the calendar): the search ends `inconclusive`, never with
 *  a verdict. */
class E4Limit extends Error {
  constructor(message: string, readonly code: "limit.e4_resources" | "limit.e4_calendar_calls" = "limit.e4_resources") { super(message); }
}

/** a run of an action at a skeleton: the results of its external calls, the values of the state that it stands for, what
 *  the step gave and the integers it made */
interface Run { a: Act; ext: boolean[]; G: Node; r: StepResult; made: Map<string, SymInt> }
/** The limit of E4 that an error thrown by its search stands for (a stack overflow in the integer sets, or a table of the
 *  engine that outgrows it, is one), or null for an error that is none. */
const limitOf = (e: unknown): BddLimit | E4Limit | null => e instanceof BddLimit || e instanceof E4Limit ? e
  : e instanceof RangeError && /call stack|maximum size|array length|allocation/i.test(e.message) ? new E4Limit(`the integer sets are too deep for engine E4 (${e.message})`) : null;

/** a step of a witness: the action, and the results of its external calls */
interface Step { act: Act; externals: { result: boolean }[] }

/** The search of E4. Throws a LangError for a program outside it; every result has `"engine": "bdd"`. */
export function exploreBdd(service: RService, impl: ComponentImpl, opts: CheckOptions = {}): CheckResult & { engine: "bdd" } {
  const t0 = Date.now();
  const maxStates = opts.maxStates ?? DEFAULT_MAX_STATES;
  const progress = { states: 0 };
  try {
    return { ...searchBdd(service, impl, opts, t0, maxStates, progress)!, engine: "bdd" };
  } catch (error) {
    const e = limitOf(error);
    if (!e) throw error;
    const why = e instanceof BddLimit ? `the integer sets grew beyond ${e.limit} BDD nodes` : e.message;
    return {
      result: "inconclusive", reason: `${why}; this is a resource limit of engine E4, not a verdict: check without --engine`,
      states: progress.states, max_states: maxStates, code: e instanceof E4Limit ? e.code : "limit.e4_resources" as const, ...(opts.timing ? { ms: Date.now() - t0 } : {}), engine: "bdd",
    };
  }
}

/** With `timeless`, the list of the clock of dates: the first search of a program with one, which takes any number of
 *  boundary steps at once. It reaches the same states, in fewer rounds than the units a clock passes, but not at their
 *  levels: so it decides only that nothing fails, and gives null when something does, when a limit stops it, and when the
 *  cuts it meets are told in two ways, since the first one is the result (docs/design/item5-proof.md, Lemma 10).
 *  Without, the search by levels. `tables`: those of the check. */
function searchBdd(service: RService, impl: ComponentImpl, opts: CheckOptions, t0: number, maxStates: number, progress: { states: number }, timeless?: ClockList, tables = new Map<string, CalendarTable>()): CheckResult | null {
  const comp = impl.declaration();
  const why = e4Refusal(service, comp);
  if (why) throw new LangError("type", `viz check --engine bdd: the program is outside engine E4 in 0.1: ${why}; check it without --engine`, { line: 1, col: 1 }, "component", { code: "type.outside_e4" });
  const ms = (): { ms?: number } => (opts.timing ? { ms: Date.now() - t0 } : {});
  const clocks = comp.clocks?.length ? new Clocks(comp.clocks) : null;
  const long = clocks && stretchesLimit(clocks, maxStates);
  if (long) return { ...long, ...ms() };
  const list = timeless ?? (clocks && clockList(clocks));
  if (list && !timeless) {
    try {
      const r = searchBdd(service, impl, opts, t0, maxStates, { states: 0 }, list, tables);
      if (r) return r;
    } catch (e) {
      // a limit says nothing of a failure at a small level, which the search below may find
      if (!limitOf(e)) throw e;
    }
  }

  // ---- the encoding: every integer or date place as an offset from the smallest bound of the program, on W bits
  const ints = [
    ...comp.vars.map((v) => v.type),
    ...service.ports.flatMap((p) => [...p.contract.messages.values()].flatMap((m) => m.fields.map((f) => f.type))),
  ].flatMap((t) => (t.k === "int" || t.k === "date" ? [rangeOf(t)] : [])).concat(list ? [{ lo: 0n, hi: BigInt(list.count) }] : []);
  const L = ints.length ? ints.reduce((a, t) => (t.lo < a ? t.lo : a), ints[0].lo) : 0n;
  const H = ints.length ? ints.reduce((a, t) => (t.hi > a ? t.hi : a), ints[0].hi) : 0n;
  let W = 1;
  while ((1n << BigInt(W)) <= H - L) W++;
  const bdd = new Bdd(opts.e4MaxNodes ?? MAX_NODES);
  /** the variable of bit b (0: least significant) of place j, in this state or the next */
  const vi = (j: number, b: number, next: boolean) => (W - 1 - b) * (2 * MAX_SLOTS) + 2 * j + (next ? 1 : 0);
  const isCur = (v: number) => v % 2 === 0;
  const bitsOf = (j: number, next: boolean): Vec => Array.from({ length: W }, (_, b) => bdd.v(vi(j, b, next)));
  /** place j as an integer: its offset plus L */
  const placeSym = (j: number, next = false): SymInt => {
    const w = Math.max(W + 1, widthOf(L, H)) + 1;
    const u = bdd.sext([...bitsOf(j, next), 0], w);
    return { v: bdd.add(u, bdd.constVec(L, w)), lo: L, hi: H };
  };
  /** a function of the value of place `j`, given on the values up to each `hi` (from the entry before), as bits: made
   *  from the most significant bit, so that a block of values with one entry is no node */
  const byPieces = (j: number, next: boolean, pieces: readonly { hi: number }[], of: (i: number) => Vec, beyond: Vec): Vec => {
    const last = pieces[pieces.length - 1].hi;
    const block = (b: number, lo: bigint): Vec => {
      const hi = lo + (1n << BigInt(b)) - 1n;
      if (hi < 0n || lo > last) return beyond;
      if (lo >= 0n) {
        let k = 0, z = pieces.length - 1;
        while (k < z) { const m = (k + z) >> 1; if (BigInt(pieces[m].hi) >= lo) z = m; else k = m + 1; }
        if (hi <= pieces[k].hi) return of(k);
      }
      const l = block(b - 1, lo), h = block(b - 1, lo + (1n << BigInt(b - 1))), v = bdd.v(vi(j, b - 1, next));
      return l.map((y, i) => bdd.ite(v, h[i], y));
    };
    return block(W, L);
  };
  /** whether place `j`, a position, is one where a run may start and time can pass */
  const isStart = (j: number, next: boolean): Node => byPieces(j, next, list!.starts, (i) => [list!.starts[i].is ? 1 : 0], [0])[0];
  /** now(D) of clock `c` at the position in place `j` */
  const nowAt = (c: number, j: number): SymInt => {
    const row = list!.now[c].rows[0], us = list!.units[c], cs = row.map((p) => BigInt(p.c));
    const lo = BigInt(us[0]), hi = BigInt(us[us.length - 1]), cw = cs.reduce((w, x) => Math.max(w, widthOf(x, x)), 1);
    const at = byPieces(j, false, row, (i) => [row[i].add ? 1 : 0, ...bdd.constVec(cs[i], cw)], new Array(cw + 1).fill(0));
    const x = placeSym(j).v, w = Math.max(x.length, cw) + 1;
    return { v: bdd.add(bdd.sext(x.map((y) => bdd.and(y, at[0])), w), bdd.sext(at.slice(1), w)).slice(0, widthOf(lo, hi)), lo, hi };
  };
  const shown = new Map<string, SymInt>(), started = new Map<number, Node>();
  const kept = <K, T>(m: Map<K, T>, k: K, f: () => T): T => { let x = m.get(k); if (x === undefined) m.set(k, x = f()); return x; };
  /** the place of a state's position */
  const posOf = (s: Placed): number => Number(s.pos!.slice(1));
  // the step function has no clock of dates: its state is the position, and the search takes the clock's steps itself
  const bare = clocks ? { ...comp, clocks: [] } : comp;
  const calendar = new CalendarTables(maxStates, tables);
  const sym = new SymComponent(bare, service, bdd, (j) => placeSym(j), calendar);
  const places = new Places(service, comp);
  /** the skeleton of a state: its opaque values in canonical form, then its integers numbered */
  const skeleton = (s: State): Canon => canon(places.opaque.length ? places.rename(s).state : s);
  const sem = new SymSemantics(service, sym, { timers: comp.timers ?? [], entryTimers: entryTimersOf(sym.variables()) });
  let fresh = 0;
  const domain = (t: RType): Value[] => {
    switch (t.k) {
      case "bool": return [false, true];
      case "enum": return t.values;
      case "duration": return t.values;
      case "int": case "date": { const { lo, hi } = rangeOf(t); return [`$f${lo}:${hi}:${fresh++}`]; }
      case "opaque": return ["#"]; // filled in by `choices`
      default: throw new Error(`internal error: E4: a field of type ${typeName(t)}`);
    }
  };
  /** The actions of a skeleton. A peer's message takes its opaque fields one after the other, as the default search
   *  does (`forEachChoice`, domains.ts): each is a value of the state (`#1` … `#n`), one of the fresh values that an
   *  earlier field took (`#(n + 1)` … `#(n + j)`), or the next one, `#(n + j + 1)`. */
  function* choices(state: State): Generator<Action> {
    const present = places.opaque.length ? places.rename(state).names.map((m) => m.size) : [];
    for (const a of sem.enabled(state, domain)) {
      if (a.type !== "env_send" || !present.length) { yield a; continue; }
      const types = places.of(service.ports.findIndex((p) => p.name === a.port), a.msg);
      const known = present.slice();
      const values: Value[] = [];
      const fill = function* (k: number): Generator<Value[]> {
        if (k === types.length) { yield values.slice(); return; }
        const t = types[k];
        if (t.k !== "opaque") { values[k] = a.values[k]; yield* fill(k + 1); return; }
        const c = places.opaque.indexOf(t.name);
        for (let j = 1; j <= known[c]; j++) { values[k] = `#${j}`; yield* fill(k + 1); }
        values[k] = `#${++known[c]}`;
        yield* fill(k + 1);
        known[c]--;
      };
      for (const vs of fill(0)) yield { ...a, values: vs };
    }
  }
  const cstVec = (c: bigint, w: number) => bdd.constVec(c, w);
  /** x == the next value of place j (x within [L, H] on the path that made it) */
  const setTo = (j: number, x: SymInt): Node => {
    // wide enough for x - L and for every bit of the place: a bit the value does not name would be left free
    const w = Math.max(x.v.length, widthOf(L, L), W) + 1;
    const d = bdd.add(bdd.sext(x.v, w), bdd.neg(cstVec(L, w)));
    const out: Node[] = [];
    for (let b = 0; b < w; b++) out.push(b < W ? bdd.iff(bdd.v(vi(j, b, true)), d[b]) : bdd.not(d[b]));
    return bdd.andAll(out);
  };
  /** the relation of a step: each place of the next skeleton from where it came */
  const relation = (c: Canon, made: Map<string, SymInt>): Node => bdd.andAll(c.src.map((p, j) => {
    // a value of the environment in two places (the message in the queue and the client's last message) is one value
    const first = c.src.indexOf(p);
    if (p.startsWith("$f") && first < j) {
      return bdd.andAll(Array.from({ length: W }, (_, b) => bdd.iff(bdd.v(vi(j, b, true)), bdd.v(vi(first, b, true)))));
    }
    if (/^\$\d+$/.test(p)) {
      const k = Number(p.slice(1));
      return bdd.andAll(Array.from({ length: W }, (_, b) => bdd.iff(bdd.v(vi(j, b, true)), bdd.v(vi(k, b, false)))));
    }
    if (p.startsWith("$n")) return setTo(j, made.get(p)!);
    if (p === "$s") return isStart(j, true);
    // "$><k>": any later position than that of place k
    if (p.startsWith("$>")) {
      const x = placeSym(j, true).v;
      return bdd.and(bdd.lt(placeSym(Number(p.slice(2))).v, x), bdd.not(bdd.lt(cstVec(BigInt(list!.count), x.length), x)));
    }
    if (p.startsWith("$c")) { const c = BigInt(p.slice(2)); return setTo(j, { v: cstVec(c, widthOf(c, c)), lo: c, hi: c }); }
    // "$f<lo>:<hi>:<n>": a value of the environment, any in its range
    const [lo, hi] = p.slice(2).split(":").map((x) => BigInt(x));
    const x = placeSym(j, true);
    const w = Math.max(x.v.length, widthOf(lo, hi)) + 1;
    const xv = bdd.sext(x.v, w);
    return bdd.and(bdd.not(bdd.lt(xv, cstVec(lo, w))), bdd.not(bdd.lt(cstVec(hi, w), xv)));
  }));
  const image = (set: Node, rel: Node): Node => bdd.rename(bdd.relprod(set, rel, isCur, "c"), (v) => v - 1, "n");

  /** D6 (PO9): the cuts of the search, as they are told, each once and the first one first */
  const cutRuns = new Set<string>();
  /** whether the last listing of an action met a cut */
  let cutMet = false;
  /** the first limit of the calendar's budget that it met, with `cuts` */
  let over: E4Limit | null = null;
  /** the runs of action `a` from the values `set` of a skeleton. With `cuts` false, null when one of them is cut. With
   *  `cuts`, the runs that the default search lists: at each state, false before true for each result, those before the
   *  first that needs a 13th result, which cuts the action at that state and not at the others of the skeleton (D6, PO9).
   *  Past the budget of the calendar, that listing goes on without the run it stopped, only to see whether one is cut, and
   *  then throws that limit */
  function runsOf(state: Placed, a: Action, set: Node, now: ((type: string) => SymInt) | undefined, cuts: boolean): Run[] | null {
    const runs: Run[] = [];
    /** the values at which the action is cut */
    let cut: Node = 0;
    cutMet = false;
    over = null;
    /** the runs to list: the results given so far, and the values that take them */
    const stack: { ext: boolean[]; from: Node }[] = [{ ext: [], from: set }];
    while (stack.length) {
      const { ext, from } = stack.pop()!;
      // a run that is listed at no state is not taken: it could meet a limit, such as the calls of a calendar table
      const G0 = cut === 0 ? from : bdd.and(from, bdd.not(cut));
      if (G0 === 0) continue;
      sym.begin(G0, now);
      const r = sem.step(state, a, ext);
      if (sym.internal) {
        const e = limitOf(sym.internal);
        if (cuts && e instanceof E4Limit && e.code === "limit.e4_calendar_calls") { over ??= e; continue; }
        throw e ?? sym.internal;
      }
      if (r.k === "disabled") continue;
      const G = sym.path;
      if (G === 0) continue;
      if (r.k === "need_external") {
        const [no, yes] = [false, true].map((x) => ({ ext: [...ext, x], from: G }));
        stack.push(...(cuts ? [yes, no] : [no, yes]));
        continue;
      }
      if (r.k === "cut") {
        cutMet = true;
        if (!cuts) return null;
        cutRuns.add(`${a.type === "timer" ? `timer '${a.timer}' fires` : `${a.type} on '${(a as { port: string }).port}'`}: a call to ${r.name} needs a result beyond the ${MAX_EXTERNAL_CALLS}th of the run`); // E4's integers are symbolic: no arguments
        cut = bdd.or(cut, G);
        continue;
      }
      if (r.k === "need_test") { stack.push(...sym.sides.map((x) => ({ ext, from: x }))); continue; }
      if (r.k !== "ok" && r.k !== "violation") throw new Error(`internal error: E4: a step gave ${r.k}`);
      runs.push({ a, ext, G, r, made: sym.made });
    }
    if (over) throw over;
    return runs;
  }
  /** the successors of a skeleton and its set, per action and per path through the handler */
  function* successors(state: Placed, set: Node): Generator<Run> {
    let now: ((type: string) => SymInt) | undefined;
    if (list) {
      const own = (a: Act, pos: string, G: Node, made: Map<string, SymInt>) => ({ a, ext: [], G, r: { k: "ok" as const, state: { ...state, pos } as State, events: [] }, made });
      // a run starts at any position where time can pass, and nothing happens before
      if (state.pos === null) { yield own({ type: "start" }, "$s", set, new Map()); return; }
      const j = posOf(state), x: SymInt = { ...placeSym(j), lo: 0n, hi: BigInt(list.count) };
      const more = bdd.and(set, bdd.not(bdd.eq(x.v, cstVec(BigInt(list.count), x.v.length))));
      if (more !== 0 && timeless) yield own({ type: "boundary" }, `$>${j}`, more, new Map());
      else if (more !== 0) yield own({ type: "boundary" }, "$n0", more, new Map([["$n0", { v: bdd.add(x.v, cstVec(1n, x.v.length)), lo: 1n, hi: x.hi }]]));
      // any other step comes before the next event, so not between two events of one instant
      set = bdd.and(set, kept(started, j, () => isStart(j, false)));
      if (set === 0) return;
      now = (type) => { const c = comp.clocks!.findIndex((y) => y.name === type); return kept(shown, `${c} ${j}`, () => nowAt(c, j)); };
    }
    // the order of the runs of an action is seen only at a cut; elsewhere it is true before false
    for (const a of choices(state)) {
      const first = calendar.first(() => runsOf(state, a, set, now, false));
      const givenUp = first.error instanceof GivenUp, limit = givenUp ? null : first.error;
      if (limit && !limitOf(limit)) throw limit;
      let runs = first.got;
      if (!runs) {
        // a limit met by a run after a cut is none of the search: this listing does not take that run. Where no run is
        // cut, the limit is the result, as the first listing met it
        first.drop();
        try { runs = runsOf(state, a, set, now, true)!; } catch (e) { throw !limitOf(e) ? e : limit && !cutMet ? limit : over ?? e; }
        if (limit && !cutMet) throw limit;
        // the first listing given up, and no run cut: every run is listed and its tables are built, so it can be taken
        if (givenUp && !cutMet) runs = runsOf(state, a, set, now, false)!;
      }
      yield* runs;
    }
  }

  // ---- the initial state
  sym.begin(1);
  const init = sem.initial();
  if (init.k !== "ok") return { result: "violation", kind: "runtime_error", detail: "error creating the initial state", steps: [], states: 0, ...ms() };
  const c0 = skeleton(list ? { ...init.state, pos: null } as State : init.state);
  if (c0.src.length > MAX_SLOTS) throw new E4Limit(`a state has more than ${MAX_SLOTS} integer places`);
  const skeletons = new Map<string, State>([[c0.key, c0.state]]);
  const reached = new Map<string, Node>([[c0.key, image(1, relation(c0, new Map()))]]);
  const levels: Map<string, Node>[] = [new Map(reached)];
  const goalReached = service.goals.map(() => false);
  let transitions = 0;

  const inconclusive = (reason: string) => ({ result: "inconclusive" as const, reason, states: skeletons.size, max_states: maxStates, code: "limit.state_budget" as const, ...ms() });
  for (let level = 0; levels[level].size; level++) {
    const frontier = levels[level];
    const next = new Map<string, Node>();
    const failures: Failure[] = [];
    for (const [key, set] of frontier) {
      const state = skeletons.get(key)!;
      service.goals.forEach((g, i) => { if (state.goal[i] >= g.seq.length) goalReached[i] = true; });
      const c = sem.checkState(state);
      if (c) failures.push({ level, kind: c.kind, ...(c.kind === "obligation" ? { property: c.property } : {}), key, set });
      for (const t of successors(state, set)) {
        if (t.r.k === "violation") {
          failures.push({ level, kind: t.r.kind, ...(t.r.property !== undefined ? { property: t.r.property } : {}), key, set: t.G, step: { a: t.a, ext: t.ext } });
          continue;
        }
        if (t.r.k !== "ok") continue;
        transitions++;
        const cn = skeleton(t.r.state);
        if (cn.src.length > MAX_SLOTS) throw new E4Limit(`a state has more than ${MAX_SLOTS} integer places`);
        if (!skeletons.has(cn.key)) { skeletons.set(cn.key, cn.state); progress.states = skeletons.size; }
        const img = image(t.G, relation(cn, t.made));
        const had = reached.get(cn.key) ?? 0;
        const fresh2 = bdd.and(img, bdd.not(had));
        if (fresh2 === 0) continue;
        reached.set(cn.key, bdd.or(had, fresh2));
        next.set(cn.key, bdd.or(next.get(cn.key) ?? 0, fresh2));
        if (skeletons.size > maxStates) return timeless ? null : inconclusive(`the search found more than ${maxStates} skeletons (states without their integers); this is a resource limit, not a verdict: raise it with --max-states <N>`);
      }
    }
    // two cuts told apart: which is the first depends on the levels
    if (timeless && (failures.length || cutRuns.size > 1)) return null;
    opts.e4Failures?.push(...failures.map((f) => ({ level: f.level, kind: f.kind, ...(f.property !== undefined ? { property: f.property } : {}) })));
    // at one level, a check on a state has the shorter counterexample (no step after the state): it comes first
    if (failures.length) return violation(failures.find((f) => !f.step) ?? failures[0]);
    levels.push(next);
    bdd.clearMemo();
  }

  // D6 (PO9): past a cut, neither a proof nor an unreachable goal is claimed
  if (cutRuns.size) return { ...cutResult([...cutRuns][0], skeletons.size, maxStates, ms()), engine: "bdd" } as CheckResult & { engine: "bdd" };
  const missing = service.goals.filter((_, i) => !goalReached[i]);
  if (missing.length) {
    const g = missing[0];
    return {
      result: "violation", kind: "unreachable_goal",
      detail: `no trace reaches the goal '${g.name}' (reach ${g.seq.map((e) => `${e.port}${e.dir}${e.msg}`).join(", ")})`,
      steps: [], states: skeletons.size, ...ms(),
    };
  }
  return {
    result: "proved", states: skeletons.size, transitions, ...ms(),
    properties: service.properties.map((p) => `${p.name}: ${describeProperty(p)}`),
    goals: service.goals.map((g) => g.name),
    // as the default search says: runs stop at the end of the first range that ends
    ...(clocks ? { range: clocks.proofText() } : {}),
  };

  // ---- the witness: values in the failing set, then a predecessor at each level, then viz run
  function valuesOf(set: Node, slots: number): bigint[] {
    const asg = bdd.pick(set)!;
    return Array.from({ length: slots }, (_, j) => {
      let u = 0n;
      for (let b = 0; b < W; b++) if (asg.get(vi(j, b, false))) u |= 1n << BigInt(b);
      return u + L;
    });
  }
  /** the action with the environment's values of the next state (`src` and `vals`: its places and their values) */
  function concrete(a: Act, src: string[], vals: bigint[]): Act {
    const fix = (x: unknown): unknown => {
      if (typeof x === "string" && x.startsWith("$f")) {
        const j = src.indexOf(x);
        return j >= 0 ? Number(vals[j]) : Number(x.slice(2).split(":")[0]);
      }
      if (Array.isArray(x)) return x.map(fix);
      if (x && typeof x === "object") return Object.fromEntries(Object.entries(x).map(([k, y]) => [k, fix(y)]));
      return x;
    };
    return fix(a) as Act;
  }
  /** The actions of `viz run` that are step k of the witness, for each k, and the run's start: the start of the run is no
   *  action, and a boundary step is the time that passes up to its instant, if any does. The default search writes one ms
   *  before the end of the start's segment when a step follows there (the least time that is left), and then the earliest
   *  instant of each step; so does E4 (docs/design/item5-proof.md, Theorem 2). */
  function timing(steps: { act: Act }[], posAt: number[]): { start: RunStart; passes: (number | null)[] } {
    // a failure of the state before the start: the first instant a run can have, as the default search writes
    if (!steps.length) return { start: { ms: 0, dec: "" }, passes: [] };
    const { at } = list!, end = at[posAt[0]], before = steps.length > 1 && steps[1].act.type !== "boundary" ? 1 : 0;
    // the one place that writes the start: the end of its segment less whole ticks of 1 ms
    const start = startBefore(end, before, 0);
    let now = end, left = before;
    const passes = steps.map((s, k) => {
      if (s.act.type !== "boundary") return null;
      const to = at[posAt[k] - 1], ms = to - now + left;
      now = to;
      left = 0;
      return ms;
    });
    return { start, passes };
  }
  function violation(f: Failure): CheckResult {
    const steps: Step[] = [];
    /** the state each step of the search leads to (none for the failing step): its skeleton and its integers */
    const reach: { key: string; vals: bigint[] }[] = [];
    let key = f.key;
    let vals = valuesOf(f.set, canonSlots(key));
    if (f.step) steps.push({ act: concrete(f.step.a, [], []), externals: f.step.ext.map((x) => ({ result: x })) });
    for (let lv = f.level; lv > 0; lv--) {
      let found = false;
      const fixNext = new Map<number, boolean>();
      vals.forEach((x, j) => { const u = x - L; for (let b = 0; b < W; b++) fixNext.set(vi(j, b, true), ((u >> BigInt(b)) & 1n) === 1n); });
      for (const [pk, pset] of levels[lv - 1]) {
        for (const t of successors(skeletons.get(pk)!, pset)) {
          if (t.r.k !== "ok") continue;
          const cn = skeleton(t.r.state);
          if (cn.key !== key) continue;
          const pre = bdd.and(t.G, bdd.restrict(relation(cn, t.made), fixNext, `w${lv}:${steps.length}`));
          if (pre === 0) continue;
          steps.unshift({ act: concrete(t.a, cn.src, vals), externals: t.ext.map((x) => ({ result: x })) });
          reach.unshift({ key, vals });
          vals = valuesOf(pre, canonSlots(pk));
          key = pk;
          found = true;
          break;
        }
        if (found) break;
      }
      if (!found) throw new Error(`internal error: E4: no predecessor at level ${lv - 1}`);
    }
    // the concrete run: viz run's trace format, and the detail from the concrete step function
    const dsl = new DslComponent(comp, service);
    const posAt = reach.map((x) => (list ? Number(x.vals[posOf(skeletons.get(x.key)!)]) : 0));
    const time = list ? timing(steps, posAt) : null;
    /** the actions of the concrete step function that are step k */
    const runs = (k: number): (Step & { act: Action })[] => {
      const s = steps[k], act = s.act;
      if (act.type === "start") return [];
      if (act.type === "boundary") { const ms = time!.passes[k]!; return ms > 0 ? [{ act: { type: "advance", ms }, externals: [] }] : []; }
      return [{ ...s, act }];
    };
    /** the concrete step function, at the initial state of the witness's run */
    const semantics = () => new Semantics(service, dsl, { timers: comp.timers ?? [], entryTimers: entryTimersOf(dsl.variables()), ...(time ? { dateStart: time.start } : {}) });
    if (places.opaque.length || list) nameValues(semantics(), steps, reach, runs, posAt);
    // a date in a message as viz run reads it
    const trace = steps.flatMap((_s, k) => runs(k)).map((s) => (s.act.type === "env_send" ? { ...s, act: { ...s.act, values: datesOf(service.portByName.get(s.act.port)!.contract.messages.get(s.act.msg)!.fields, s.act.values, "out") as Value[] } } : s));
    const r = runTrace(service, dsl, { trace, maxStates: opts.maxStates, ...(time ? { start: time.start.ms, scale: 1 } : {}) });
    const kindOk = f.kind === "deadlock" || f.kind === "obligation"
      ? r.result !== "error"
      : r.result === "violation" && r.kind === f.kind && (f.property === undefined || r.property === f.property);
    if (!kindOk) throw new Error(`internal error: E4: the witness of ${f.kind} does not replay (${JSON.stringify(r).slice(0, 400)})`);
    return { result: "violation", kind: f.kind as never, detail: detailOf(semantics(), dsl, steps.flatMap((_s, k) => runs(k)), f), ...(f.property !== undefined ? { property: f.property } : {}), steps: (r as unknown as { steps: never[] }).steps, states: skeletons.size, ...ms(), ...errorCode(r.result === "violation" ? r : undefined) };
  }
  /** Gives the opaque values of the witness the names of a trace, in place: the steps name them as the skeleton they
   *  start from does. The concrete step function runs from the initial state; at each step, a value of the skeleton is
   *  the value of the concrete state that has its canonical name, and a fresh one gets a name not used before in the
   *  trace. Each state must have the skeleton and the integers of the state the search found; with clocks of dates, whose
   *  concrete step function keeps units and instants, not a position, their units where time can pass. */
  function nameValues(cs: Semantics, steps: Step[], reach: { key: string; vals: bigint[] }[], runs: (k: number) => (Step & { act: Action })[], posAt: number[]) {
    const names = new TraceFresh();
    let s = (cs.initial() as { state: State }).state;
    steps.forEach((st, k) => {
      const now = places.rename(s).names;
      names.saw(now.map((m) => [...m.keys()]));
      const a = st.act;
      if (a.type === "env_send") {
        const back = now.map((m) => new Map([...m].map(([v, c]) => [c, v])));
        const types = places.of(service.ports.findIndex((p) => p.name === a.port), a.msg);
        const values = a.values.map((v, j) => {
          const t = types[j];
          if (t.k !== "opaque") return v;
          const c = places.opaque.indexOf(t.name);
          if (!back[c].has(v)) back[c].set(v, names.opaque(c, new Set(back[c].values())));
          return back[c].get(v)!;
        });
        st.act = { ...a, values };
      }
      if (k >= reach.length) return; // the failing step, which viz run checks
      for (const x of runs(k)) {
        const r = cs.step(s, x.act, x.externals.map((y) => y.result));
        if (r.k !== "ok") throw new Error(`internal error: E4: step ${k + 1} of the witness gave ${r.k}`);
        s = r.state;
      }
      let own: State = s;
      if (list) {
        const { now: _now, tm: _tm, tc: _tc, dk, ...rest } = s, p = posAt[k];
        if ((p === 0 || list.at[p - 1] < list.at[p]) && dk!.t.some((u, i) => u !== list.units[i][p])) throw new Error(`internal error: E4: step ${k + 1} of the witness leads to other units than the search's`);
        own = { ...rest, pos: `$=${p}` } as State;
      }
      const c = canon(places.map(places.rename(own).state, (t, v) => (t.k === "int" || (t.k === "date" && v !== null) ? `$=${v}` : v)));
      const want = reach[k];
      if (c.key !== want.key || c.src.some((x, j) => BigInt(x.slice(2)) !== want.vals[j])) throw new Error(`internal error: E4: step ${k + 1} of the witness leads to another state than the search's`);
    });
  }
  function canonSlots(key: string): number { return (key.match(/"\$\d+"/g) ?? []).length; }

  /** the detail of the failure, as the 0.1 search writes it, from the concrete steps */
  function detailOf(cs: Semantics, dsl: DslComponent, steps: (Step & { act: Action })[], f: Failure): string {
    const view = new Renderer(cs, dsl.variables());
    const describe = (name: string) => describeProperty(service.properties.find((x) => x.name === name)!);
    let s = (cs.initial() as { state: State }).state;
    let last: StepResult | null = null;
    for (const st of steps) {
      last = cs.step(s, st.act, st.externals.map((x) => x.result));
      if (last.k === "ok") s = last.state;
    }
    if (f.kind === "obligation") {
      const pr = service.properties.find((x) => x.name === f.property)!;
      return `property '${f.property}' (${describe(f.property!)}) is still owed: with all clients quiet, nothing else can happen and the component has not done ${(pr.p as { b: EventSet }).b.map(eventText).join(" or ")}`;
    }
    if (f.kind === "deadlock") {
      const owed = service.ports.flatMap((p, i) => {
        if (!p.provided) return [];
        const st = s.mv[i];
        const outs = [...p.contract.trans.get(st)!.keys()];
        return outs.length && outs.every((k) => k[0] === "!") ? [`'${p.name}' (state '${st}')`] : [];
      });
      return `nothing else can happen and the component still owes a response on ${owed.join(", ")}`;
    }
    const r = last as Extract<StepResult, { k: "violation" }>;
    const a = steps[steps.length - 1].act;
    const recv = r.events.find((e) => e.dir === "?");
    switch (r.kind) {
      case "property": return `property '${r.property}' (${describe(r.property!)}) was violated${r.message ? `: ${r.message}` : ""}`;
      case "missing_handler": return recv ? `the component received ${view.eventName(recv)}, which the protocol allows, and has no handler for it` : `the component has no handler for ${a.type}`;
      case "runtime_error": return `runtime error in handler ${recv ? `${recv.port}?${recv.msg}` : a.type}${r.where ? ` (${r.where})` : ""}: ${r.message}`;
      case "send_outside_protocol": return `the component sent ${view.eventName(r.attempted!)}, which the protocol of '${r.attempted!.port}' does not allow in its state`;
      case "queue_full": return `the component sent ${view.eventName(r.attempted!)} with the outgoing queue of '${r.attempted!.port}' full (queue ${service.portByName.get(r.attempted!.port)!.contract.queue})`;
    }
    return r.kind;
  }
}
