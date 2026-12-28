import { Expr, Stmt } from "../lang/ast.js";
import type { RuntimeCode } from "../codes/index.js";
import { DateSpec, InModule, addMonths, dayStart, format, inCalendar, monthStart, weekday } from "../lang/dates.js";
import { compare as ordCompare, isOrdered, shownValue } from "../lang/ordered.js";
import { MapValue, RComponent, RService, RType, SetValue, Value, typeName } from "../lang/typecheck.js";

/** A message a handler sent. `key`: the conversation's key, on a keyed port written `port[key]!Msg`. */
export interface Send { port: string; msg: string; args: Value[]; key?: Value }
/** What a handler run knows besides the variables and the message: the key of the conversation the message came in
 *  (`on port[x]?Msg`), the instance key of a `per` component, and where fresh values (`new`) come from. */
export interface RunContext {
  key?: Value; inst?: Value; fresh?: (type: string) => Value; clock?: HandlerClock;
  /** the unit of the step's instant of each date type with a clock (F5b), by type */
  today?: Record<string, number>;
  /** the order of a `for` or of an aggregate whose body does not commute (F3): of the `n` entries (n >= 2) not visited yet, in the
   *  collection's order, the index of the next one; `left`, their keys; `extra`: the body commutes (asked with `everyOrder` only). Without it, the
   *  collection's order */
  pick?: (n: number, left: readonly Value[], extra: boolean) => number;
  /** ask `pick` also for a body that commutes (the reference explorer explores every order) */
  everyOrder?: boolean;
  /** the counter of each timeline (F6b), by type: `now` in a TimeRef is now(H), and offsets are integers */
  lines?: Record<string, HandlerClock>;
}

/** An instant as a handler computes it (F5): `now` or a stored instant (a handle), plus `off` ms. */
export interface TimeRef { base: number | "now"; off: number }
/** What a handler asks of the clock. A stored instant is a handle: on a concrete clock the instant itself, in the
 *  checker a clock of the zone. */
export interface HandlerClock {
  /** a handle for the instant now + off */
  make(off: number): number;
  /** the comparison `a op b`; a choice in the checker */
  test(a: TimeRef, op: string, b: TimeRef): boolean;
}
/** A timer statement of a handler run, in order: `start T` with its deadline, or `cancel T`. */
export type TimerOp = { timer: string; at: TimeRef } | { timer: string; cancel: true } | { timer: string; date: number; clock: string };
export type Vars = Record<string, unknown>;

export class RuntimeErr extends Error {
  /** `coded` (item 10): the code of the error, and the values of its message */
  constructor(message: string, public where?: string, public coded?: { code: RuntimeCode; values?: Record<string, unknown> }) { super(message); }
  /** the code, for a consumer of the runtime (`RuntimeError.code`) */
  get code(): RuntimeCode | undefined { return this.coded?.code; }
}
/** What a step throws to ask its caller for one more choice, once for each choice of a search. It is an Error to
 *  `instanceof`, as it was, but it does not run Error's constructor, which writes a stack trace that nothing reads. */
export class Asked { constructor(readonly message: string) {} }
Object.setPrototypeOf(Asked.prototype, Error.prototype);
/** Thrown by `choose` when the handler asks for an external result not yet decided. */
export class NeedChoice extends Asked { constructor() { super("need-choice"); } }

/** The result of a call to an external predicate; `at`: the number of sends of the handler before the call (F7: where
 *  its outcome event falls among the sends). */
export type Chooser = (name: string, args: Value[], at?: number) => boolean;

/** Uniform view of a component as the checker sees it (DslComponent below interprets a VIZ component). */
export interface ComponentImpl {
  /** the component's variables, in declaration order, with their types */
  variables(): { name: string; type: RType }[];
  /** the typechecked component, for the analysis of how values flow (see domains.ts) */
  declaration(): RComponent;
  init(): Vars;
  hasHandler(port: string, msg: string): boolean;
  /** Must not mutate `vars`; returns new vars and the sends in order. */
  run(vars: Vars, port: string, msg: string, args: Value[], choose: Chooser, ctx?: RunContext): { vars: Vars; sends: Send[]; timers?: TimerOp[] };
  /** item 9: the value of a read the component defines, a function of `vars` and its arguments (RD1); `inst`: the
   *  instance key of a `per` component. Throws RuntimeErr when it has none. Must not mutate `vars` */
  read?(vars: Vars, name: string, args: Value[], inst?: Value): Value;
}

/** The value `v` of a read (item 9), checked against its type; shared with the generated code */
export function checkRead(t: RType | InModule<RType>, v: unknown, what: string, where: string): Value {
  try {
    const x = checkValue(t, v, what, "returned");
    return x === 0 ? 0 : x;
  } catch (e) { if (e instanceof RuntimeErr) e.where ??= where; throw e; }
}

/** a value as an error's text says it, whatever it is: one of a request may be nested deeper than JSON.stringify goes */
const said = (v: unknown): string => (v === undefined ? "undefined" : shownValue(v));
/** The kind checks below (a bool, an integer, an enum value, …) are guards without a code (item 10): the interpreter
 *  and the generated code only make values of the declared kind, and the runtime refuses a message with a bad value
 *  before it runs a handler (test/codes-coverage.ts, UNREACHABLE). The range, none and opaque checks have codes. `use`:
 *  what is done with the value, for the text of a none. The type may be a module's, whose named zones have no table: a
 *  date is checked by its label alone. */
export function checkValue(t: RType | InModule<RType>, v: unknown, what: string, use = "sent"): Value {
  switch (t.k) {
    case "bool":
      if (typeof v !== "boolean") throw new RuntimeErr(`${what} should be bool, it is ${said(v)}`);
      return v;
    case "int":
      // an exact integer beyond 2^53 (F4) is outside every range
      if (typeof v === "bigint") throw new RuntimeErr(`${what} = ${v} is outside ${typeName(t)}`, undefined, { code: "runtime.out_of_range" });
      if (typeof v !== "number" || !Number.isInteger(v)) throw new RuntimeErr(`${what} should be an integer, it is ${said(v)}`);
      if (v < t.lo || v > t.hi) throw new RuntimeErr(`${what} = ${v} is outside ${typeName(t)}`, undefined, { code: "runtime.out_of_range" });
      return v;
    case "enum":
      if (typeof v !== "string" || !t.values.includes(v)) throw new RuntimeErr(`${what} should be one of ${t.values.join(", ")}, it is ${said(v)}`);
      return v;
    case "opaque":
      if (v === null || v === undefined) throw new RuntimeErr(`${what} is none (an opaque without a value) and cannot be ${use}`, undefined, { code: "runtime.none_sent" });
      if (typeof v !== "string" || !v.startsWith("#")) throw new RuntimeErr(`${what} should be an opaque value received in a message, it is ${said(v)}`, undefined, { code: "runtime.not_opaque" });
      return v;
    case "ordered":
      // F6: "~" and a canonical decimal (ordered.ts); none is stored, not sent
      if (v === null || v === undefined) throw new RuntimeErr(`${what} is none (an ordered value without a value) and cannot be ${use}`, undefined, { code: "runtime.none_sent" });
      if (!isOrdered(v)) throw new RuntimeErr(`${what} should be a value of ${typeName(t)}, it is ${said(v)}`);
      return v;
    case "time":
      if (v !== null && typeof v !== "number") throw new RuntimeErr(`${what} should be an instant, it is ${said(v)}`);
      return v;
    case "timeline":
      // F6b: an integer on the counter (a handle in the checker), or none
      if (v !== null && !Number.isSafeInteger(v)) throw new RuntimeErr(`${what} should be a value of timeline ${t.name}, an integer, it is ${said(v)}`);
      return v as number | null;
    case "duration":
      if (typeof v !== "number" || !t.values.includes(v)) throw new RuntimeErr(`${what} should be one of the durations of ${t.name}, it is ${said(v)}`);
      return v;
    case "date":
      // a unit index (F5b); none is stored, not sent
      if (v === null || v === undefined) throw new RuntimeErr(`${what} is none (a date without a value) and cannot be ${use}`, undefined, { code: "runtime.none_sent" });
      if (typeof v === "bigint") throw new RuntimeErr(`${what} is a date ${v} units from the first, outside ${typeName(t)} (@${format(0, t)} .. @${format(t.n - 1, t)})`, undefined, { code: "runtime.date_out_of_range" });
      if (typeof v !== "number" || !Number.isInteger(v)) throw new RuntimeErr(`${what} should be a date, it is ${said(v)}`);
      if (v < 0 || v >= t.n) throw new RuntimeErr(`${what} = @${format(v, t)} is outside ${typeName(t)} (@${format(0, t)} .. @${format(t.n - 1, t)})`, undefined, { code: "runtime.date_out_of_range" });
      return v;
    case "map": case "set": throw new Error(`internal error: ${what} is a collection`);
  }
}

/** The text of a key in a runtime error. */
const showKey = (k: Value) => JSON.stringify(k);

/** A key of map `name` or an element of set `name`, checked against the key type (F3). `where`: the line. */
export function checkKey(t: RType | InModule<RType>, v: unknown, name: string, where: string): Value {
  if (v === null || v === undefined) throw new RuntimeErr(`the key of '${name}' is none`, where, { code: "runtime.key_none", values: { collection: name } });
  return checkField(t, v, `the key of '${name}'`, where);
}
/** A value stored in a collection, checked against its type (an opaque field may hold none). */
export function checkField(t: RType | InModule<RType>, v: unknown, what: string, where: string): Value {
  if ((t.k === "opaque" || t.k === "date" || t.k === "ordered") && (v === null || v === undefined)) return null;
  try { return checkValue(t, v, what); } catch (e) { if (e instanceof RuntimeErr) e.where = where; throw e; }
}
/** PO9, Q2: a map or a set while a handler runs, an insertion-ordered map from key (or element) to entry (`null` for
 *  an element of a set). A replacement keeps its place, an insertion goes at the end and a removal closes the gap,
 *  as in the list the state keeps, so the list it converts back to is the one the list operations give; and every
 *  operation is direct instead of a scan of the list. The state keeps the list form. */
export type CollRun = Map<Value, Record<string, Value> | null>;
const isRun = (c: unknown): c is CollRun => c instanceof Map;
/** A collection of the state, as a handler works on it: its own copy (the entries are flat records). */
export function collToRun(c: MapValue | SetValue, map: boolean): CollRun {
  return map ? new Map((c as MapValue).map(([k, rec]) => [k, { ...rec }])) : new Map((c as SetValue).map((v) => [v, null]));
}
/** The list form of a collection, for the state, in its order. */
export function collFromRun(r: CollRun, map: boolean): MapValue | SetValue {
  return map ? [...r].map(([k, rec]) => [k, rec!] as [Value, Record<string, Value>]) : [...r.keys()];
}
/** The entry of `key` in map `m`, if present. */
export function entryIf(m: MapValue | CollRun, key: Value): Record<string, Value> | undefined {
  if (isRun(m)) return m.get(key) ?? undefined;
  return m.find((x) => x[0] === key)?.[1];
}
/** The entry of `key` in map `m`, or a runtime error (F3). */
export function entryOf(m: MapValue | CollRun, key: Value, name: string, where: string): Record<string, Value> {
  const e = entryIf(m, key);
  if (!e) throw new RuntimeErr(`'${name}' has no entry for key ${showKey(key)}`, where, { code: "runtime.missing_entry", values: { collection: name, key } });
  return e;
}
/** `k in c` (F3). */
export function collHas(c: MapValue | SetValue | CollRun, key: Value, map: boolean): boolean {
  if (isRun(c)) return c.has(key);
  return map ? (c as MapValue).some((x) => x[0] === key) : (c as SetValue).includes(key);
}
/** `size(c)` (F3). */
export function collSize(c: MapValue | SetValue | CollRun): number {
  return isRun(c) ? c.size : c.length;
}
/** Inserting into a full collection (F3): the runtime error capacity_exceeded. */
export function capacityExceeded(name: string, max: number, where: string): RuntimeErr {
  return new RuntimeErr(`capacity_exceeded: '${name}' is full (max ${max})`, where, { code: "runtime.capacity_exceeded", values: { collection: name, max } });
}
/** `m[k] = { … }` (F3): replaces the entry of `key` in place, or inserts one at the end if the map is not full. */
export function mapPut(m: MapValue | CollRun, key: Value, rec: Record<string, Value>, name: string, max: number, where: string): void {
  if (isRun(m)) {
    if (!m.has(key) && m.size >= max) throw capacityExceeded(name, max, where);
    m.set(key, rec);
    return;
  }
  const e = m.find((x) => x[0] === key);
  if (e) { e[1] = rec; return; }
  if (m.length >= max) throw capacityExceeded(name, max, where);
  m.push([key, rec]);
}
/** `add v to s` (F3): at the end, if absent and the set is not full. */
export function setAdd(set: SetValue | CollRun, v: Value, name: string, max: number, where: string): void {
  if (isRun(set)) {
    if (set.has(v)) return;
    if (set.size >= max) throw capacityExceeded(name, max, where);
    set.set(v, null);
    return;
  }
  if (set.includes(v)) return;
  if (set.length >= max) throw capacityExceeded(name, max, where);
  set.push(v);
}
/** `remove m[k]` or `remove v from s` (F3): nothing if absent. */
export function collRemove(c: MapValue | SetValue | CollRun, key: Value, map: boolean): MapValue | SetValue | CollRun {
  if (isRun(c)) { c.delete(key); return c; }
  return map ? (c as MapValue).filter((x) => x[0] !== key) : (c as SetValue).filter((x) => x !== key);
}
/** The sum of `sum … where` (F3): exact, whatever the order of the terms (whole numbers, added as BigInt), rounded
 *  once at the end, so that it does not depend on the order of the collection's entries, which the checker's
 *  canonical form does not keep. */
export function sumOf(terms: readonly Int[]): Int {
  let n = BigInt(0);
  for (const x of terms) n += BigInt(x);
  return normInt(n);
}

/** The deadline handle of a timer started at `at` (F3, the timer of a map entry, as `start T` in the step function):
 *  `now + D` is a new instant D later (at once for a negative D); a stored instant already past fires at once. */
/** `start T at d`, d a date of type `spec` (F5b): at the first instant of unit d; a date outside the range is not
 *  stored. Shared by the interpreter and the generated code. */
export function dateTimer(timer: string, v: Value | Int, spec: DateSpec & { name: string }, where: string): TimerOp {
  const d = dateArg(v, `start ${timer} at`, where);
  if (typeof d !== "number") throw new RuntimeErr(`'start ${timer} at' a date ${d} units from the first, outside ${spec.name}`, where, { code: "runtime.date_out_of_range" });
  if (d < 0 || d >= spec.n) throw new RuntimeErr(`'start ${timer} at' @${format(d, spec)} is outside ${spec.name} (@${format(0, spec)} .. @${format(spec.n - 1, spec)})`, where, { code: "runtime.date_out_of_range" });
  return { timer, date: d, clock: spec.name };
}

/** `a op b` on two ordered values (F6), in their order; none is a runtime error. Shared by the interpreter and the
 *  generated code. */
export function ordLess(a: Value, op: string, b: Value, where: string): boolean {
  if (a === null || b === null) throw new RuntimeErr(`'${op}' on an ordered value that is none: compare it with none first`, where, { code: "runtime.ordered_none" });
  const c = ordCompare(a as string, b as string);
  return op === "<" ? c < 0 : op === "<=" ? c <= 0 : op === ">" ? c > 0 : c >= 0;
}

export function armAt(clock: HandlerClock, at: TimeRef): number {
  if (at.base === "now") return clock.make(Math.max(at.off, 0));
  return clock.test(at, "<=", { base: "now", off: 0 }) ? clock.make(0) : at.base;
}

// ---------------------------------------------------------------- exact integers (F4)
// Arithmetic is on mathematical integers. A value is a number while it is a safe integer (|x| <= 2^53 - 1) and a
// bigint beyond, so that intermediate values are exact; every declared range lies within the safe integers, so a
// bigint never reaches a variable, a field or a message (the range check refuses it). Division is done in BigInt,
// never in floating point. The interpreter and the generated code share these functions.

/** An integer value: a number while it is safe, else a bigint */
export type Int = number | bigint;
const MAXB = BigInt(Number.MAX_SAFE_INTEGER);
const bigOf = (x: Int): bigint => (typeof x === "bigint" ? x : BigInt(x));
/** A bigint as an Int: a number when it is safe */
export function normInt(x: bigint): Int { return x >= -MAXB && x <= MAXB ? Number(x) : x; }
export function iadd(a: Int, b: Int): Int {
  if (typeof a === "number" && typeof b === "number") { const r = a + b; if (Number.isSafeInteger(r)) return r; }
  return normInt(bigOf(a) + bigOf(b));
}
export function isub(a: Int, b: Int): Int {
  if (typeof a === "number" && typeof b === "number") { const r = a - b; if (Number.isSafeInteger(r)) return r; }
  return normInt(bigOf(a) - bigOf(b));
}
export function imul(a: Int, b: Int): Int {
  if (typeof a === "number" && typeof b === "number") { const r = a * b; if (Number.isSafeInteger(r)) return r === 0 ? 0 : r; }
  return normInt(bigOf(a) * bigOf(b));
}
export function ineg(a: Int): Int { return typeof a === "number" ? 0 - a : normInt(-a); }
export function iabs(a: Int): Int { return a < 0 ? ineg(a) : a; }
export function imin(a: Int, b: Int): Int { return b < a ? b : a; }
export function imax(a: Int, b: Int): Int { return b > a ? b : a; }
/** `where`: the line of the division, for the runtime error */
const nonzero = (b: Int, where?: string) => { if (b === 0 || b === BigInt(0)) throw new RuntimeErr("division by zero", where, { code: "runtime.division_by_zero" }); };
/** `a / b`: the quotient truncated toward zero */
export function idiv(a: Int, b: Int, where?: string): Int { nonzero(b, where); return normInt(bigOf(a) / bigOf(b)); }
/** `a % b`: the remainder, with the sign of the dividend */
export function imod(a: Int, b: Int, where?: string): Int { nonzero(b, where); return normInt(bigOf(a) % bigOf(b)); }
/** `round_div(a, b, mode)`: a / b rounded by the mode (half_up: halves away from zero; half_even: to the even one) */
export function roundDiv(a: Int, b: Int, mode: string, where?: string): Int {
  nonzero(b, where);
  const A = bigOf(a), B = bigOf(b), zero = BigInt(0), one = BigInt(1);
  const q = A / B, r = A % B;
  if (r === zero || mode === "trunc") return normInt(q);
  // the exact quotient is q + r/b; its sign is the sign of a*b
  const up = (A < zero) === (B < zero) ? one : -one;
  const r2 = (r < zero ? -r : r) * BigInt(2), bb = B < zero ? -B : B;
  switch (mode) {
    case "floor": return normInt(up > zero ? q : q - one);
    case "ceil": return normInt(up > zero ? q + one : q);
    case "half_up": return normInt(r2 >= bb ? q + up : q);
    case "half_even": return normInt(r2 > bb || (r2 === bb && q % BigInt(2) !== zero) ? q + up : q);
  }
  throw new Error(`round_div: mode ${mode}`);
}

/** An operand of a date operation other than == and != (F5b): none is a runtime error */
export function dateArg(v: unknown, op: string, where?: string): number {
  if (v === null || v === undefined) throw new RuntimeErr(/^[a-z]/.test(op) ? `'${op}' of a date that is none` : `a date in '${op}' is none; test it with '== none' first`, where, { code: "runtime.date_none" });
  return v as number;
}
/** A date operation other than == and != (F5b), once both operands are evaluated, as the interpreter does it: none
 *  in either is a runtime error, a duration counts units (`unit`, 0 for none), then the operation. The generated code
 *  calls it, so that a failure in the right operand comes before a none on the left (PO17). */
export function dateBin(op: string, l: unknown, r: unknown, unit: number, where: string): Int | boolean {
  if (l === null || l === undefined || r === null || r === undefined) throw new RuntimeErr(`a date in '${op}' is none; test it with '== none' first`, where, { code: "runtime.date_none" });
  const a = l as Int, b = (unit ? (r as number) / unit : r) as Int;
  switch (op) {
    case "+": return iadd(a, b);
    case "-": return isub(a, b);
    case "<": return a < b;
    case "<=": return a <= b;
    case ">": return a > b;
    case ">=": return a >= b;
  }
  throw new Error(`dateBin: operator ${op}`);
}
/** A calendar function of a date (F5b), on unit indices. `i` is the date as evaluated: none is a runtime error, after
 *  every argument is evaluated, as in the interpreter (PO17); then a date outside the calendar's domain, before
 *  add_months looks at its months */
export function calendar(name: string, i: unknown, n: number, spec: DateSpec, where?: string): number {
  const d = dateArg(i, name, where);
  if (!inCalendar(d, spec)) throw new RuntimeErr(`'${name}' of a date ${d} units from the first, beyond the dates the calendar covers`, where, { code: "runtime.calendar_out_of_range" });
  switch (name) {
    case "add_months":
      try { return addMonths(d, n, spec); } catch { throw new RuntimeErr(`add_months(…, ${n}) is beyond the years 0001 to 9999`, where, { code: "runtime.months_out_of_range" }); }
    case "month_start": return monthStart(d, spec);
    case "day_start": return dayStart(d, spec);
    case "weekday": return weekday(d, spec);
  }
  throw new Error(`calendar: ${name}`);
}

/** The keys of a map or the elements of a set, in its order (a copy). */
export function collKeys(c: MapValue | SetValue | CollRun, map: boolean): Value[] {
  if (isRun(c)) return [...c.keys()];
  return map ? (c as MapValue).map((x) => x[0]) : [...(c as SetValue)];
}

// ---------------------------------------------------------------- DSL interpreter

/** The components the interpreter constructed itself, as `new DslComponent(…)` (not a subclass): their states hold JSON
 *  values only, so the search may encode them in one walk (keyed.ts, item 11). */
const ownComponents = new WeakSet<object>();
/** Whether `impl` is a component the interpreter constructed, its `init` and `run` its own: a WeakSet lookup, which no
 *  Proxy can intercept, then own properties of that very object. */
export function isOwnComponent(impl: ComponentImpl): boolean {
  return ownComponents.has(impl) && !Object.prototype.hasOwnProperty.call(impl, "init") && !Object.prototype.hasOwnProperty.call(impl, "run");
}

export class DslComponent implements ComponentImpl {
  private varType: Map<string, RType>;
  /** the types of the current handler's parameters */
  private paramType = new Map<string, RType>();
  private timerOps: TimerOp[] = [];
  constructor(private c: RComponent, private s: RService) {
    this.varType = new Map(c.vars.map((v) => [v.name, v.type]));
    if (new.target === DslComponent) ownComponents.add(this);
  }
  variables() { return this.c.vars.map((v) => ({ name: v.name, type: v.type })); }
  declaration() { return this.c; }
  init(): Vars {
    const o: Vars = {};
    for (const v of this.c.vars) o[v.name] = v.init;
    return o;
  }
  hasHandler(port: string, msg: string) { return this.c.handlers.has(`${port}?${msg}`); }

  private ctx: RunContext = {};
  /** the sends of the running handler, so far */
  private sent: Send[] = [];
  run(vars: Vars, port: string, msg: string, args: Value[], choose: Chooser, ctx: RunContext = {}) {
    const h = this.c.handlers.get(`${port}?${msg}`)!;
    const env = new Map<string, Value>();
    this.ctx = ctx;
    this.timerOps = [];
    const fields = h.timer ? [] : this.s.portByName.get(port)!.contract.messages.get(msg)!.fields;
    this.paramType = new Map(h.params.map((p, i) => [p, fields[i].type]));
    if (this.c.per) env.set(this.c.per.name, ctx.inst ?? null);
    if (h.key !== undefined) env.set(h.key, ctx.key ?? null);
    h.params.forEach((p, i) => env.set(p, args[i]));
    const st: Vars = { ...vars };
    // a collection is changed in place: the handler works on its own copy, in the run form (PO9, Q2)
    const colls = this.c.vars.filter((v) => v.type.k === "map" || v.type.k === "set");
    for (const v of colls) (st as Record<string, unknown>)[v.name] = collToRun(vars[v.name] as MapValue | SetValue, v.type.k === "map");
    const sends: Send[] = [];
    this.sent = sends;
    this.exec(h.body, st, env, sends, choose);
    for (const v of colls) st[v.name] = collFromRun((st as Record<string, unknown>)[v.name] as CollRun, v.type.k === "map") as never;
    return this.timerOps.length ? { vars: st, sends, timers: this.timerOps } : { vars: st, sends };
  }

  read(vars: Vars, name: string, args: Value[], inst?: Value): Value {
    const r = this.c.reads!.get(name)!;
    const env = new Map<string, Value>();
    if (this.c.per) env.set(this.c.per.name, inst ?? null);
    r.params.forEach((p, i) => env.set(p.name, args[i]));
    // no clock and no source of values: the typechecker refused every form that would ask for one
    this.ctx = {};
    this.paramType = new Map(r.params.map((p) => [p.name, p.type]));
    const v = this.eval(r.e, vars, env, () => { throw new Error(`internal error: the read '${name}' calls an external`); });
    return checkRead(r.type, v, `the read '${name}'`, `line ${r.line}`);
  }

  private get clock(): HandlerClock {
    if (!this.ctx.clock) throw new Error("internal error: time without a clock");
    return this.ctx.clock;
  }
  /** Whether `e` is an instant: `now`, a variable, parameter or map field (F3) of type time, or one of those plus or
   *  minus a duration. */
  private isTime(e: Expr, env: Map<string, Value>): boolean {
    if (e.k === "now") return true;
    if (e.k === "field") return (this.varType.get(e.map) as Extract<RType, { k: "map" }>).fields.find((f) => f.name === e.field)?.type.k === "time";
    if (e.k === "id") return (env.has(e.name) ? this.paramType.get(e.name) : this.varType.get(e.name))?.k === "time";
    return e.k === "bin" && (e.op === "+" || e.op === "-") && this.isTime(e.l, env);
  }
  /** An instant as `now` or a handle, plus an offset in ms; null when the stored instant is none. */
  private timeOf(e: Expr, st: Vars, env: Map<string, Value>, choose: Chooser): TimeRef | null {
    if (e.k === "now") return { base: "now", off: 0 };
    if (e.k === "bin") {
      const t = this.timeOf(e.l, st, env, choose);
      const d = this.eval(e.r, st, env, choose) as number;
      return t && { base: t.base, off: t.off + (e.op === "+" ? d : -d) };
    }
    const v = this.eval(e, st, env, choose);
    return v === null ? null : { base: v as number, off: 0 };
  }
  /** F6b: the timeline of a timeline expression (`now(H)`, a stored value, either plus or minus an offset), or null */
  private lineName(e: Expr, env: Map<string, Value>): string | null {
    if (e.k === "linenow") return e.type;
    if (e.k === "id") {
      const t = env.has(e.name) ? this.paramType.get(e.name) : this.varType.get(e.name);
      return t?.k === "timeline" ? t.name : null;
    }
    return e.k === "bin" && (e.op === "+" || e.op === "-") ? this.lineName(e.l, env) : null;
  }
  private line(name: string): HandlerClock {
    const c = this.ctx.lines?.[name];
    if (!c) throw new Error(`internal error: timeline ${name} without its counter`);
    return c;
  }
  /** A timeline value as now(H) or a handle, plus an integer offset; null when the stored value is none. */
  private lineOf(e: Expr, st: Vars, env: Map<string, Value>, choose: Chooser): TimeRef | null {
    if (e.k === "linenow") return { base: "now", off: 0 };
    if (e.k === "bin") {
      const t = this.lineOf(e.l, st, env, choose);
      const d = this.eval(e.r, st, env, choose) as number;
      return t && { base: t.base, off: t.off + (e.op === "+" ? d : -d) };
    }
    const v = this.eval(e, st, env, choose);
    return v === null ? null : { base: v as number, off: 0 };
  }
  /** The handle a timeline expression stores: a new one for `now(H) ± n`, else the same handle (T2: no `e ± n`). */
  private lineHandleOf(name: string, e: Expr, st: Vars, env: Map<string, Value>, choose: Chooser): Value {
    if (e.k === "none") return null;
    const t = this.lineOf(e, st, env, choose);
    if (!t) return null;
    return t.base === "now" ? this.line(name).make(t.off) : t.base;
  }
  /** The handle an instant expression stores: a new one for `now ± D`, else the same handle. */
  private handleOf(e: Expr, st: Vars, env: Map<string, Value>, choose: Chooser): Value {
    if (e.k === "none") return null;
    const t = this.timeOf(e, st, env, choose);
    if (!t) return null;
    return t.base === "now" ? this.clock.make(t.off) : t.base;
  }

  private exec(stmts: Stmt[], st: Vars, env: Map<string, Value>, sends: Send[], choose: Chooser) {
    for (const s of stmts) {
      const where = `line ${s.loc.line}`;
      if ((s.k === "start" || s.k === "cancel") && s.field !== undefined) {
        this.entryTimer(s, st, env, choose, where);
        continue;
      }
      if (s.k === "start" && s.date) {
        this.timerOps.push(dateTimer(s.timer, this.eval(s.at!, st, env, choose), s.date, where));
        continue;
      }
      if (s.k === "start") {
        const at = s.after ? { base: "now" as const, off: this.eval(s.after, st, env, choose) as number } : this.timeOf(s.at!, st, env, choose);
        if (!at) throw new RuntimeErr(`'start ${s.timer} at': the instant is none`, where, { code: "runtime.instant_none" });
        this.timerOps.push({ timer: s.timer, at });
        continue;
      }
      if (s.k === "cancel") { this.timerOps.push({ timer: s.timer, cancel: true }); continue; }
      if (s.k === "assign" && this.varType.get(s.name)!.k === "time") {
        st[s.name] = this.handleOf(s.e, st, env, choose);
        continue;
      }
      if (s.k === "assign" && this.varType.get(s.name)!.k === "timeline") {
        st[s.name] = this.lineHandleOf((this.varType.get(s.name) as { name: string }).name, s.e, st, env, choose);
        continue;
      }
      if (s.k === "assign") {
        const v = this.eval(s.e, st, env, choose);
        const t = this.varType.get(s.name)!;
        // an opaque variable may hold none (it starts there, see docs/spec.md); only sending none is an error
        try { st[s.name] = (t.k === "opaque" || t.k === "date" || t.k === "ordered") && (v === null || v === undefined) ? null : checkValue(t, v, `'${s.name}'`); }
        catch (e) { if (e instanceof RuntimeErr) e.where = where; throw e; }
      } else if (s.k === "send") {
        const contract = this.s.portByName.get(s.port)!.contract;
        const msg = contract.messages.get(s.msg)!;
        let key: Value | undefined;
        if (s.key) {
          const kv = this.eval(s.key, st, env, choose);
          try { key = checkValue(contract.key!.type, kv, `the key of ${s.port}!${s.msg}`); }
          catch (e) { if (e instanceof RuntimeErr) e.where = where; throw e; }
        }
        const args = s.args.map((a, i) => {
          const v = this.eval(a, st, env, choose);
          try { return checkValue(msg.fields[i].type, v, `field '${msg.fields[i].name}' of ${s.port}!${s.msg}`); }
          catch (e) { if (e instanceof RuntimeErr) e.where = where; throw e; }
        });
        sends.push(key === undefined ? { port: s.port, msg: s.msg, args } : { port: s.port, msg: s.msg, args, key });
      } else if (s.k === "if") {
        const c = this.eval(s.cond, st, env, choose);
        this.exec(c ? s.then : s.else, st, env, sends, choose);
      } else this.collection(s, st, env, sends, choose);
    }
  }

  /** The statements on maps and sets (F3). */
  private collection(s: Extract<Stmt, { k: "put" | "setField" | "remove" | "add" | "for" }>, st: Vars, env: Map<string, Value>, sends: Send[], choose: Chooser) {
    const where = `line ${s.loc.line}`;
    if (s.k === "put") {
      const t = this.varType.get(s.map) as Extract<RType, { k: "map" }>;
      const key = checkKey(t.key, this.eval(s.key, st, env, choose), s.map, where);
      const rec: Record<string, Value> = {};
      for (const f of s.fields) {
        const ft = t.fields.find((x) => x.name === f.name)!.type;
        rec[f.name] = ft.k === "time" ? this.handleOf(f.e, st, env, choose) : checkField(ft, this.eval(f.e, st, env, choose), `'${s.map}[${showKey(key)}].${f.name}'`, where);
      }
      // a new or replaced entry has its timers disarmed
      for (const x of t.timers ?? []) rec[x] = null;
      mapPut(st[s.map] as unknown as CollRun, key, rec, s.map, t.max, where);
    } else if (s.k === "setField") {
      const t = this.varType.get(s.map) as Extract<RType, { k: "map" }>;
      const key = checkKey(t.key, this.eval(s.key, st, env, choose), s.map, where);
      const rec = entryOf(st[s.map] as unknown as CollRun, key, s.map, where);
      const ft = t.fields.find((x) => x.name === s.field)!.type;
      rec[s.field] = ft.k === "time" ? this.handleOf(s.e, st, env, choose) : checkField(ft, this.eval(s.e, st, env, choose), `'${s.map}[${showKey(key)}].${s.field}'`, where);
    } else if (s.k === "remove") {
      const t = this.varType.get(s.coll) as Extract<RType, { k: "map" | "set" }>;
      const key = checkKey(t.key, this.eval(s.key, st, env, choose), s.coll, where);
      collRemove(st[s.coll] as unknown as CollRun, key, t.k === "map");
    } else if (s.k === "add") {
      const t = this.varType.get(s.set) as Extract<RType, { k: "set" }>;
      const v = checkKey(t.key, this.eval(s.e, st, env, choose), s.set, where);
      setAdd(st[s.set] as unknown as CollRun, v, s.set, t.max, where);
    } else {
      // once per entry present at the start, in the collection's order when the body commutes, else in the order
      // the run chooses
      const t = this.varType.get(s.coll)!;
      const left = collKeys(st[s.coll] as unknown as CollRun, t.k === "map");
      // PO9, Q2: in the normal order (no order to follow or choose), a forward walk; any other order picks each entry
      // among the ones not visited yet, as before
      if (!this.ctx.pick || (s.commutes && !this.ctx.everyOrder)) {
        for (const k of left) {
          env.set(s.x, k);
          this.exec(s.body, st, env, sends, choose);
        }
      } else {
        while (left.length) {
          const i = left.length > 1 ? this.ctx.pick(left.length, left, !!s.commutes) : 0;
          const [k] = left.splice(i, 1);
          env.set(s.x, k);
          this.exec(s.body, st, env, sends, choose);
        }
      }
      env.delete(s.x);
    }
  }

  /** `start m[k].t …` or `cancel m[k].t` (F3): the deadline is kept in the entry, as a handle; a deadline already
   *  past fires at once, within the lag (as `start T`). Cancelling the timer of an absent entry does nothing. */
  private entryTimer(s: Extract<Stmt, { k: "start" | "cancel" }>, st: Vars, env: Map<string, Value>, choose: Chooser, where: string) {
    const t = this.varType.get(s.timer) as Extract<RType, { k: "map" }>;
    const key = checkKey(t.key, this.eval(s.key!, st, env, choose), s.timer, where);
    if (s.k === "cancel") {
      const e = entryIf(st[s.timer] as unknown as CollRun, key);
      if (e) e[s.field!] = null;
      return;
    }
    const rec = entryOf(st[s.timer] as unknown as CollRun, key, s.timer, where);
    const at = s.after ? { base: "now" as const, off: this.eval(s.after, st, env, choose) as number } : this.timeOf(s.at!, st, env, choose);
    if (!at) throw new RuntimeErr(`'start ${s.timer}[…].${s.field} at': the instant is none`, where, { code: "runtime.instant_none" });
    rec[s.field!] = armAt(this.clock, at);
  }

  /** The keys of a collection, in its order. */
  private keys(name: string, st: Vars): Value[] {
    return collKeys(st[name] as unknown as CollRun, this.varType.get(name)!.k === "map");
  }

  private eval(e: Expr, st: Vars, env: Map<string, Value>, choose: Chooser): Value {
    switch (e.k) {
      case "int": return e.v;
      case "bool": return e.v;
      case "none": return null;
      case "id":
        if (env.has(e.name)) return env.get(e.name)!;
        // a variable is an own property of the state: an enum value named like a member of Object.prototype
        // (`toString`, `constructor`) is not a variable
        if (Object.prototype.hasOwnProperty.call(st, e.name)) return st[e.name] as Value;
        return e.name; // enum literal
      case "call": return choose(e.name, e.args.map((a) => {
        const v = this.eval(a, st, env, choose);
        // an exact integer beyond 2^53 (F4) never leaves the handler
        if (typeof v === "bigint") throw new RuntimeErr(`argument of '${e.name}' = ${v} is beyond the exact integers`, undefined, { code: "runtime.beyond_exact" });
        return v;
      }), this.sent.length);
      case "datelit": return e.idx!;
      case "linenow": throw new Error("internal error: now(H) outside a comparison or an assignment");
      // F5b: the unit of the step's instant, from the step function
      case "today": {
        const t = this.ctx.today?.[e.type];
        if (t === undefined) throw new Error(`internal error: now(${e.type}) without its date clock`);
        return t;
      }
      case "fn": {
        const [a, b] = e.args.map((x) => this.eval(x, st, env, choose) as Int);
        if (e.spec) {
          // the calendar (F5b)
          if (a === null) throw new RuntimeErr(`'${e.name}' of a date that is none`, `line ${e.loc.line}`, { code: "runtime.date_none" });
          return calendar(e.name, a as number, b as number, e.spec, `line ${e.loc.line}`);
        }
        switch (e.name) {
          case "min": return imin(a, b) as Value;
          case "max": return imax(a, b) as Value;
          case "abs": return iabs(a) as Value;
          case "round_div": return roundDiv(a, b, e.mode!, `line ${e.loc.line}`) as Value;
        }
        throw new Error(`fn ${(e as { name: string }).name}`);
      }
      case "new":
        if (!this.ctx.fresh) throw new Error("internal error: 'new' without a source of fresh values");
        return this.ctx.fresh(e.type!);
      case "dur": return e.v;
      case "now": throw new Error("internal error: 'now' outside a comparison or an assignment");
      case "field": {
        const t = this.varType.get(e.map) as Extract<RType, { k: "map" }>;
        const where = `line ${e.loc.line}`;
        const key = checkKey(t.key, this.eval(e.key, st, env, choose), e.map, where);
        return entryOf(st[e.map] as unknown as CollRun, key, e.map, where)[e.field];
      }
      case "in": {
        const t = this.varType.get(e.coll) as Extract<RType, { k: "map" | "set" }>;
        const key = checkKey(t.key, this.eval(e.e, st, env, choose), e.coll, `line ${e.loc.line}`);
        return collHas(st[e.coll] as unknown as CollRun, key, t.k === "map");
      }
      case "size": return collSize(st[e.coll] as unknown as CollRun);
      case "agg": {
        // every entry is evaluated, so the result does not depend on the order. The calls to an external that a property names
        // are events, and their order is seen: the entries then come in the order the run chooses, as those of a `for` whose
        // body does not commute
        const had = env.has(e.x), old = env.get(e.x);
        let n = 0, any = false, every = true;
        const terms: Int[] = [];
        const left = this.keys(e.coll, st), pick = e.commutes && !this.ctx.everyOrder ? undefined : this.ctx.pick;
        for (let j = 0, m = left.length; j < m; j++) {
          const k = pick ? left.splice(left.length > 1 ? pick(left.length, left, !!e.commutes) : 0, 1)[0] : left[j];
          env.set(e.x, k);
          if (e.op === "sum") {
            if (e.where && !this.eval(e.where, st, env, choose)) continue;
            terms.push(this.eval(e.e, st, env, choose) as Int);
            continue;
          }
          const b = this.eval(e.e, st, env, choose) as boolean;
          if (b) { any = true; n++; } else every = false;
        }
        if (had) env.set(e.x, old!); else env.delete(e.x);
        return e.op === "sum" ? sumOf(terms) as Value : e.op === "exists" ? any : e.op === "all" ? every : n;
      }
      case "un": {
        const v = this.eval(e.e, st, env, choose);
        return e.op === "not" ? !v : ineg(v as Int) as Value;
      }
      case "bin": {
        if (e.op === "and") return (this.eval(e.l, st, env, choose) as boolean) && (this.eval(e.r, st, env, choose) as boolean);
        if (e.op === "or") return (this.eval(e.l, st, env, choose) as boolean) || (this.eval(e.r, st, env, choose) as boolean);
        if (["==", "!=", "<", "<=", ">", ">="].includes(e.op) && (this.lineName(e.l, env) || this.lineName(e.r, env))) {
          // F6b: a stored timeline value compared with none, or two values of one timeline
          if (e.l.k === "none" || e.r.k === "none") {
            const t = this.lineOf(e.l.k === "none" ? e.r : e.l, st, env, choose);
            return e.op === "==" ? t === null : t !== null;
          }
          const a = this.lineOf(e.l, st, env, choose), b = this.lineOf(e.r, st, env, choose);
          if (!a || !b) throw new RuntimeErr(`a timeline value compared with '${e.op}' is none; test it with '== none' first`, `line ${e.loc.line}`, { code: "runtime.timeline_none" });
          return this.line((this.lineName(e.l, env) ?? this.lineName(e.r, env))!).test(a, e.op, b);
        }
        if (["==", "!=", "<", "<=", ">", ">="].includes(e.op) && (this.isTime(e.l, env) || this.isTime(e.r, env))) {
          // an instant compared with none, or two instants (one of them `now`, F5)
          if (e.l.k === "none" || e.r.k === "none") {
            const t = this.timeOf(e.l.k === "none" ? e.r : e.l, st, env, choose);
            return e.op === "==" ? t === null : t !== null;
          }
          const a = this.timeOf(e.l, st, env, choose), b = this.timeOf(e.r, st, env, choose);
          if (!a || !b) throw new RuntimeErr(`an instant compared with '${e.op}' is none; test it with '== none' first`, undefined, { code: "runtime.instant_none" });
          return this.clock.test(a, e.op, b);
        }
        let l = this.eval(e.l, st, env, choose), r = this.eval(e.r, st, env, choose);
        if (e.date) {
          // a date (F5b): none only in == and !=; a duration counts units
          if ((l === null || r === null) && e.op !== "==" && e.op !== "!=") throw new RuntimeErr(`a date in '${e.op}' is none; test it with '== none' first`, `line ${e.loc.line}`, { code: "runtime.date_none" });
          if (e.unit) r = (r as number) / e.unit;
        }
        switch (e.op) {
          case "+": return iadd(l as Int, r as Int) as Value;
          case "-": return isub(l as Int, r as Int) as Value;
          case "*": return imul(l as Int, r as Int) as Value;
          case "/": return idiv(l as Int, r as Int, `line ${e.loc.line}`) as Value;
          case "%": return imod(l as Int, r as Int, `line ${e.loc.line}`) as Value;
          case "==": return l === r;
          case "!=": return l !== r;
        }
        // F6: two ordered values, in their order; none has no place in it
        if (e.ord) return ordLess(l, e.op, r, `line ${e.loc.line}`);
        switch (e.op) {
          case "<": return (l as number) < (r as number);
          case "<=": return (l as number) <= (r as number);
          case ">": return (l as number) > (r as number);
          case ">=": return (l as number) >= (r as number);
        }
        throw new Error(`operator ${e.op}`);
      }
    }
  }
}
