// PO17, milestone M3: the bounded checks of the lemmas of docs/design/po17-lemmas.md (gate G3 of po17-proof.md).
//
// Each check runs a program of one construct (or a few) through the interpreter (`DslComponent.run`) and through the
// code `viz gen` writes for it, loaded with its runtime (`componentImpl(generated).run`), on every input of a small
// domain plus the edge values (0, the ends of a range, ±(2^53 - 1), exact intermediates beyond 2^53, none), and
// compares the observation of po17-proof.md 1.2 strictly:
//   O1 every call of an external (name, arguments, `at`), of `fresh`, of the clock's and each timeline's `make` and
//      `test`, in order;
//   O2 the new variables, the sends, the timer operations;
//   O3 a thrown value: a RuntimeErr by message, `where`, code and values; a value thrown by `choose` must come out as
//      the same object;
//   O4 the variables and the arguments given are the same after the run.
// Numbers are compared with Object.is (-0 is not 0, and NaN and the infinities are not none), a bigint is shown as
// such, undefined is not absent. A check without a case fails.
// The module-level checks (R63 to R69, V2, V3, the shared helpers) compare the module's data with the sources.
// Every rule of po17-proof.md 4.1 must be covered by at least one check; the script fails otherwise.
//
//   tsx test/po17-lemmas.ts            (exit 1 if a check fails)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parse } from "../src/lang/parser.js";
import { buildModel, RComponent, RService, RType, Value } from "../src/lang/typecheck.js";
import * as impl from "../src/check/impl.js";
import * as rt from "../src/runtime/index.js";
import { generateTs } from "../src/gen/ts.js";
import { fromData, serviceFromData, toData } from "../src/gen/model.js";
import { Semantics } from "../src/run/step.js";

const t0 = Date.now();
const RUNTIME = pathToFileURL(fileURLToPath(new URL("../src/runtime/index.ts", import.meta.url))).href;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "po17-lemmas-"));
fs.writeFileSync(path.join(dir, "package.json"), '{"type":"module"}\n');
const MAX = Number.MAX_SAFE_INTEGER;

// ---------------------------------------------------------------- loading a program on both sides
type Run = Pick<impl.ComponentImpl, "init" | "hasHandler" | "run">;
interface Loaded { service: RService; component: RComponent; code: string; interp: impl.DslComponent; gen: Run; g: rt.Generated }
let nFile = 0;
async function load(svc: string, comp: string, edit?: (code: string) => string): Promise<Loaded> {
  const m = buildModel(parse(svc, "service"), parse(comp, "component"));
  const written = generateTs(m.service, m.component!, { runtime: RUNTIME });
  const code = edit ? edit(written) : written;
  if (code === written && edit) throw new Error("the edit of the module changed nothing");
  const file = path.join(dir, `l${nFile++}.ts`);
  fs.writeFileSync(file, code);
  const g = (await import(pathToFileURL(file).href)).generated as rt.Generated;
  return { service: m.service, component: m.component!, code, interp: new impl.DslComponent(m.component!, m.service), gen: rt.componentImpl(g), g };
}

// ---------------------------------------------------------------- the observation
/** strict text of a value: -0, NaN, the infinities, bigint, undefined and Maps shown */
const show = (x: unknown) => JSON.stringify(x, (_k, v) =>
  typeof v === "bigint" ? `${v}n` : Object.is(v, -0) ? "-0" : typeof v === "number" && !Number.isFinite(v) ? `<${v}>` : v === undefined ? "<undefined>" : v instanceof Map ? { Map: [...v] } : v);
/** the value an external named `stop` throws: it must come out of both runs as the same object */
const STOP = { stop: true };
/** a concrete clock (now = `now`) whose calls are logged: O1 */
const clockOf = (name: string, now: number, log: unknown[]): impl.HandlerClock => {
  const val = (r: impl.TimeRef) => (r.base === "now" ? now : r.base) + r.off;
  return {
    make: (off) => { log.push([`${name}.make`, off]); return now + off; },
    test: (a, op, b) => {
      log.push([`${name}.test`, a, op, b]);
      const x = val(a), y = val(b);
      return op === "<" ? x < y : op === "<=" ? x <= y : op === ">" ? x > y : op === ">=" ? x >= y : op === "==" ? x === y : x !== y;
    },
  };
};
interface Case { v?: Record<string, unknown>; a?: unknown[]; key?: Value; inst?: Value; port?: string; msg?: string }
/** what a run shows (compared between the two sides), and whether it changed its inputs (never allowed, O4) */
function observe(c: Run, vars: Record<string, unknown>, k: Case): { obs: string; changed: boolean } {
  const log: unknown[] = [];
  let fresh = 0;
  const ctx: impl.RunContext = {
    ...(k.key !== undefined ? { key: k.key } : {}), ...(k.inst !== undefined ? { inst: k.inst } : {}),
    fresh: (t) => { log.push(["fresh", t]); return `#f${++fresh}`; },
    clock: clockOf("clock", 1000, log),
    lines: { H: clockOf("H", 50, log), L: clockOf("L", 80, log) },
    today: { Day: 3, Half: 7 },
  };
  const args = k.a ?? [];
  const before = show([vars, args]);
  let out: unknown;
  try {
    const r = c.run(vars as impl.Vars, k.port ?? "cli", k.msg ?? "Go", args as Value[], (name, xs, at) => {
      log.push(["call", name, [...xs], at]);
      if (name === "stop") throw STOP;
      // an answer that depends on the name and the arguments, so that a short circuit or a wrong argument shows
      return show([name, xs]).length % 3 !== 0;
    }, ctx);
    out = { ok: r };
  } catch (e) {
    out = e === STOP ? { thrown: "the object choose threw" }
      : { err: [e instanceof impl.RuntimeErr, (e as Error)?.constructor?.name, (e as Error).message, (e as impl.RuntimeErr).where, (e as impl.RuntimeErr).code, (e as impl.RuntimeErr).coded?.values] };
  }
  return { obs: show({ out, log }), changed: show([vars, args]) !== before };
}

// ---------------------------------------------------------------- the checks
interface Result { name: string; rules: string[]; cases: number; bad: string[] }
const results: Result[] = [];
async function check(rules: string[], name: string, svc: string, comp: string, cases: Case[], edit?: (code: string) => string) {
  const r: Result = { name, rules, cases: 0, bad: [] };
  results.push(r);
  let L: Loaded;
  try { L = await load(svc, comp, edit); } catch (e) { r.bad.push(`does not load: ${(e as Error).message}`); return; }
  for (const k of cases) {
    const vars = { ...L.interp.init(), ...(k.v ?? {}) };
    // each side gets its own copy, so that a change by one could not reach the other
    const x = observe(L.interp, structuredClone(vars), k), y = observe(L.gen, structuredClone(vars), k);
    r.cases++;
    // a change of the inputs fails on either side, even when both make the same one
    if (x.changed || y.changed) r.bad.push(`input ${show(k)}\n       changed its inputs:${x.changed ? " interpreter" : ""}${y.changed ? " generated" : ""}`);
    if (x.obs !== y.obs) r.bad.push(`input ${show(k)}\n       interpreter ${x.obs}\n       generated   ${y.obs}`);
  }
}
/** a module-level check: `f` returns its failures */
async function moduleCheck(rules: string[], name: string, f: () => Promise<string[]> | string[], cases = 1) {
  let bad: string[];
  try { bad = await f(); } catch (e) { bad = [`threw: ${(e as Error).stack}`]; }
  results.push({ name, rules, cases, bad });
}
/** every combination of the values of each name */
function grid(spec: Record<string, unknown[]>): Record<string, unknown>[] {
  let out: Record<string, unknown>[] = [{}];
  for (const [k, vs] of Object.entries(spec)) out = out.flatMap((o) => vs.map((v) => ({ ...o, [k]: v })));
  return out;
}
const range = (lo: number, hi: number) => Array.from({ length: hi - lo + 1 }, (_, i) => lo + i);

// ---------------------------------------------------------------- program pieces
const contract = (o: { fields?: string; out?: string; key?: string; extra?: string } = {}) =>
  `contract F { ${o.key ? `key id: ${o.key}` : ""} message Go${o.fields ? `(${o.fields})` : ""}  message Ok${o.out ? `(${o.out})` : ""} ${o.extra ?? ""} queue 1  protocol { initial I  I ? Go -> W  W ! Ok -> I } }`;
const svc = (o: { types?: string; fields?: string; out?: string; key?: string; service?: string } = {}) =>
  `${o.types ?? ""} ${contract(o)} service S { provides cli: F${o.key ? " max 2" : ""} ${o.service ?? ""} }`;
const TIMED = "time { timer lag 1ms }";
const DAY = "type Day = date 1d in @2027-01-01 .. @2027-01-31 zone +00:00";
const TYPES = `type E = enum { a, toString }  type Tok = opaque  type Ord = ordered  ${DAY}  type G = duration { 1s, 5s }`;
const SMALL = range(-3, 3);
const EDGE = [-MAX, -MAX + 1, -2, -1, 0, 1, 2, MAX - 1, MAX];
const WIDE = `int[-${MAX}..${MAX}]`;

// R1 to R5: the literals
await check(["R1", "R2", "R3", "R4", "R5"], "atoms", svc({ types: TYPES }),
  `component C for S { var i: int[-9..${MAX}] = 0  var b: bool = false  var o: Tok  var g: G = 1s  var d: Day  var z: int[0..0] = 0
     on cli?Go { i = 7  b = true  o = none  g = 5s  d = @2027-01-05  i = ${MAX}  z = 0 } }`,
  [{ v: { o: "#1" } }, { v: { o: null, d: 3 } }]);

// R6: an identifier, by the interpreter's order; an enum value named like a member of Object.prototype is a literal
for (const nm of ["toString", "constructor", "valueOf", "hasOwnProperty", "isPrototypeOf", "propertyIsEnumerable", "toLocaleString", "__defineGetter__"]) {
  await check(["R6"], `id.enum.${nm}`, svc({ types: `type E = enum { ${nm}, b }`, fields: "n: int[0..3]" }),
    `component C for S { var x: E = b  var y: bool = false  on cli?Go(n) { x = ${nm}  y = x == ${nm} } }`, [{ a: [0] }]);
}
await check(["R6"], "id.bindings", svc({ types: "type K = opaque  type Tok = opaque", key: "K", fields: "n: int[0..3], t: Tok" }),
  `component C for S { var n2: int[0..3] = 0  var s: set K max 2  var last: K  var who: K  var tok: Tok
     on cli[id]?Go(n, t) { n2 = n  who = id  tok = t  for e in s { last = e }  send cli[id]!Ok } }`,
  grid({ a: [[0, "#t"], [3, "#u"]], key: ["#1", "#2"], s: [[], ["#1"], ["#2", "#1"]] }).map((g) => ({ a: g.a as unknown[], key: g.key as Value, v: { s: g.s } })));
await check(["R6"], "id.per", `type Ord = opaque  contract F { key o: Ord  message Go(n: int[0..3])  message Ok  queue 1  protocol { initial I  I ? Go -> W  W ! Ok -> I } } service S { provides cli: F }`,
  `component C for S per order: Ord { var mine: Ord  var n2: int[0..3] = 0  on cli?Go(n) { mine = order  n2 = n  send cli!Ok } }`,
  [{ a: [1], key: "#i1", inst: "#i1" }, { a: [2], key: "#k" }]);

// R7: new; R8: now(D)
await check(["R7"], "new", svc({ types: "type Tok = opaque" }),
  `component C for S { var o: Tok  var p: Tok  on cli?Go { o = new  p = new  if o == p { o = none } } }`, [{}]);
await check(["R8"], "today", svc({ types: DAY, service: "time { timer lag 0ms }" }),
  `component C for S { var d: Day  var b: bool = false  on cli?Go { d = now(Day)  b = now(Day) > d } }`, [{}, { v: { d: 30 } }]);

// R9 to R14, R19, R20 on integers: each operator on a small grid and on the edges, plain and exact forms
for (const op of ["+", "-", "*", "/", "%", "<", "<=", ">", ">=", "==", "!="]) {
  const cmp = ["<", "<=", ">", ">=", "==", "!="].includes(op);
  const rules = { "+": ["R9"], "-": ["R10"], "*": ["R11"], "/": ["R12"], "%": ["R13"] }[op as "+"] ?? (op === "==" || op === "!=" ? ["R20"] : ["R19"]);
  const out = cmp ? "bool = false" : `${WIDE} = 0`;
  await check(rules, `int.small ${op}`, svc({ fields: "a: int[-3..3], b: int[-3..3]" }),
    `component C for S { var x: ${out}  on cli?Go(a, b) { x = a ${op} b } }`, grid({ a: SMALL, b: SMALL }).map((g) => ({ a: [g.a, g.b] })));
  await check(rules, `int.edge ${op}`, svc({ fields: `a: ${WIDE}, b: ${WIDE}` }),
    `component C for S { var x: ${out}  on cli?Go(a, b) { x = a ${op} b } }`, grid({ a: EDGE, b: EDGE }).map((g) => ({ a: [g.a, g.b] })));
  // an exact intermediate beyond 2^53 as an operand
  await check([...rules, "R11"], `int.exact ${op}`, svc({ fields: `a: ${WIDE}, b: ${WIDE}` }),
    `component C for S { var x: ${out}  on cli?Go(a, b) { x = (a * b) ${op} (b * 2) } }`, grid({ a: [-MAX, -3, 0, 2, MAX], b: [-MAX, -1, 0, 3, MAX] }).map((g) => ({ a: [g.a, g.b] })));
}
// R11 and Q1: a product that may be -0 (zero times a negative) within the safe integers
await check(["R11", "R14"], "int.negative-zero", svc({ fields: "n: int[0..3]", out: "m: int[-9..9]" }),
  `component C for S { var x: int[-3..3] = 0  var y: int[-9..9] = 0  var z: int[-9..9] = 0
     on cli?Go(n) { x = -n  y = x * 3  z = (0 - n) * (n - n)  send cli!Ok(y) } }`, range(0, 3).map((n) => ({ a: [n] })));
await check(["R14"], "int.neg", svc({ fields: `a: ${WIDE}` }),
  `component C for S { var x: ${WIDE} = 0  var y: int[-3..3] = 0  on cli?Go(a) { x = -a  y = -(a * a) } }`, EDGE.map((a) => ({ a: [a] })));
// R15 to R18: min, max, abs, round_div in each mode
for (const fn of ["min", "max"]) {
  await check([fn === "min" ? "R15" : "R16"], `int.${fn}`, svc({ fields: `a: ${WIDE}, b: ${WIDE}` }),
    `component C for S { var x: ${WIDE} = 0  var y: ${WIDE} = 0  on cli?Go(a, b) { x = ${fn}(a, b)  y = ${fn}(a * b, b) } }`, grid({ a: EDGE, b: [-MAX, -1, 0, 1, MAX] }).map((g) => ({ a: [g.a, g.b] })));
}
await check(["R17"], "int.abs", svc({ fields: `a: ${WIDE}` }),
  `component C for S { var x: ${WIDE} = 0  var y: ${WIDE} = 0  on cli?Go(a) { x = abs(a)  y = abs(a * 2) - a } }`, EDGE.map((a) => ({ a: [a] })));
for (const mode of ["trunc", "floor", "ceil", "half_up", "half_even"]) {
  await check(["R18"], `int.round_div ${mode}`, svc({ fields: `a: int[-7..7], b: int[-3..3]` }),
    `component C for S { var x: ${WIDE} = 0  on cli?Go(a, b) { x = round_div(a, b, ${mode}) } }`, grid({ a: range(-7, 7), b: SMALL }).map((g) => ({ a: [g.a, g.b] })));
  await check(["R18"], `int.round_div.edge ${mode}`, svc({ fields: `a: ${WIDE}, b: ${WIDE}` }),
    `component C for S { var x: ${WIDE} = 0  on cli?Go(a, b) { x = round_div(a * 3, b, ${mode}) } }`, grid({ a: EDGE, b: [-MAX, -2, 0, 2, MAX] }).map((g) => ({ a: [g.a, g.b] })));
}

// R30 to R33: the interval analysis at its edges (a plain form exactly where every value is safe, the helper beyond)
const P = 94906265; // P * P <= 2^53 - 1 < (P + 1)^2
const K = "type K = opaque ";
const svcK = (fields: string) => `${K}${svc({ fields })}`;
async function bounds(name: string, rules: string[], fields: string, body: string, cases: Case[]) {
  const params = fields.split(",").map((d) => d.split(":")[0].trim()).join(", ");
  await check(rules, `bounds.${name}`, svcK(fields), `component C for S { var x: ${WIDE} = 0  var m: map K -> { a: int[0..${MAX}] } max 3  on cli?Go(${params}) { ${body} } }`, cases);
}
await bounds("product at the limit", ["R30", "R33", "R11"], `a: int[-${P}..${P}], b: int[-${P}..${P}]`, "x = a * b",
  grid({ a: [-P, -1, 0, 1, P], b: [-P, 0, P] }).map((g) => ({ a: [g.a, g.b] })));
await bounds("product past the limit", ["R30", "R33", "R11"], `a: int[-${P + 1}..${P + 1}], b: int[-${P + 1}..${P + 1}]`, "x = a * b - a * b + a",
  grid({ a: [-P - 1, 0, P + 1], b: [-P - 1, 0, P + 1] }).map((g) => ({ a: [g.a, g.b] })));
await bounds("sum at the limit", ["R30", "R33", "R9"], `a: int[0..${MAX - 1}], b: int[0..1]`, "x = a + b", [{ a: [MAX - 1, 1] }, { a: [0, 0] }]);
await bounds("sum past the limit (finding F1)", ["R30", "R33", "R9"], `a: int[0..${MAX}], b: int[0..1]`, `x = a + b - 1`, [{ a: [MAX, 1] }, { a: [MAX, 0] }]);
await bounds("difference past the limit (finding F1)", ["R33", "R10"], `a: int[-${MAX}..0], b: int[0..1]`, `x = a - b + 1`, [{ a: [-MAX, 1] }, { a: [0, 0] }]);
await bounds("quotient", ["R33", "R12"], `a: ${WIDE}, b: int[-2..2]`, `x = a / b + a / b`, grid({ a: EDGE, b: [-2, -1, 0, 1, 2] }).map((g) => ({ a: [g.a, g.b] })));
await bounds("remainder", ["R33", "R13"], `a: ${WIDE}, b: ${WIDE}`, `x = a % b + a % b`, grid({ a: EDGE, b: [-MAX, -1, 0, 2, MAX] }).map((g) => ({ a: [g.a, g.b] })));
await bounds("negation, abs, min, max", ["R32"], `a: ${WIDE}, b: int[0..1]`, `x = -a + b  x = abs(a) - b  x = min(a, b) + max(a, b)  x = round_div(a, 2, half_up) + b`,
  grid({ a: EDGE, b: [0, 1] }).map((g) => ({ a: [g.a, g.b] })));
await bounds("size, count and sum", ["R31", "R27", "R28", "R29"], `k: K, n: int[0..${MAX}]`,
  `m[k] = { a: n }  x = (sum h in m: m[h].a) - n  x = size(m) + (count h in m: m[h].a > 0) + m[k].a`,
  grid({ a: [["#1", MAX], ["#2", 0], ["#3", 1]], m: [[], [["#1", { a: MAX }]], [["#2", { a: MAX }], ["#3", { a: MAX }]]] }).map((g) => ({ a: g.a as unknown[], v: { m: g.m } })));
await bounds("loop variable and key", ["R30"], `k: K, n: int[0..3]`, `for h in m { x = x + m[h].a * 2 }`,
  [{ a: ["#1", 0], v: { m: [["#1", { a: MAX }], ["#2", { a: 1 }]] } }, { a: ["#1", 0], v: { m: [] } }]);
// PO17 M3, finding F1: a plain operator whose result is safe but an operand is an exact intermediate beyond 2^53
const Q = 94906266, Q1 = 94906267; // Q * Q > 2^53 - 1
for (const [name, body] of [["difference", "x = k * k - k * k"], ["sum", "x = k * k - k * k + 1"], ["negation", "x = -(k * k - k * k)"], ["comparison", "b = k * k - k * k == 0"], ["argument", "b = f(k * k - k * k)"]]) {
  await check(["R9", "R10", "R11", "R14", "R24", "R33"], `finding F1: exact operands of a plain ${name}`,
    `${svc({ fields: "n: int[0..3]", service: "external f(a: int[-10..10]): bool" })}`,
    `component C for S { var k: int[${Q}..${Q1}] = ${Q}  var x: int[-10..10] = 0  var b: bool = false  on cli?Go(n) { ${body} } }`,
    [{ a: [0] }, { a: [1], v: { k: Q1 } }]);
}

// R21 to R23: not, and, or (short circuit: the calls show it)
await check(["R21", "R22", "R23", "R24"], "bool", svc({ fields: "n: int[0..3]", service: "external f(a: int[0..3]): bool  external g(a: int[0..3]): bool" }),
  `component C for S { var x: bool = false  var y: bool = false  var z: bool = false
     on cli?Go(n) { x = not f(n)  y = f(n) and g(n)  z = g(n) or f(n) } }`, range(0, 3).map((n) => ({ a: [n] })));

// R24, R42: externals: the arguments in order, each refused as it is evaluated (A, A'), `at`, a thrown value
const EXT = "external f(a: int[0..9007199254740991], b: int[0..3]): bool  external g(a: int[0..3]): bool  external h(a: int[0..9007199254740991], b: bool): bool  external stop(): bool";
await check(["R24", "R42"], "call.order", svc({ fields: "n: int[0..3], z: int[0..1]", service: EXT }),
  `component C for S { var k: int[0..${MAX}] = ${MAX}  var x: bool = false
     on cli?Go(n, z) { send cli!Ok  x = f(n * k + k, 1 / z)  x = h(k * n, g(n))  x = h(n * k + k, g(n)) } }`, grid({ n: [0, 1, 3], z: [0, 1] }).map((g) => ({ a: [g.n, g.z] })));
await check(["R24", "R42"], "call.beyond", svc({ fields: "n: int[0..3]", service: EXT }),
  `component C for S { var k: int[0..${MAX}] = ${MAX}  on cli?Go(n) { if f(n * k + k, n) { send cli!Ok } else { send cli!Ok } } }`, range(0, 3).map((n) => ({ a: [n] })));
// R24: x.call keeps its own check (#43 (2); po17-proof.md section 2, A): a bigint that reaches it is refused before
// the call, as the interpreter refuses the argument. A validated module never passes it one (x.arg refuses it first,
// R42), so this check runs the module of call.beyond with x.arg taken out: without it, reverting #43's fix in `call`
// would fail no check (G3)
await check(["R24"], "call.helper", svc({ fields: "n: int[0..3]", service: EXT }),
  `component C for S { var k: int[0..${MAX}] = ${MAX}  on cli?Go(n) { if f(n * k + k, n) { send cli!Ok } else { send cli!Ok } } }`, range(0, 3).map((n) => ({ a: [n] })),
  (code) => code.replaceAll(`x.arg("f", `, "("));
await check(["R24"], "call.thrown", svc({ fields: "n: int[0..3]", service: EXT }),
  `component C for S { var x: bool = false  on cli?Go(n) { send cli!Ok  x = g(n)  if stop() { send cli!Ok } } }`, [{ a: [1] }]);

// R25 to R29: collections read
const COLL = `var m: map K -> { a: int[0..3], o: Tok } max 2  var s: set K max 2  var kv: K`;
const MAPS = [[], [["#1", { a: 0, o: null }]], [["#2", { a: 3, o: "#t" }], ["#1", { a: 1, o: null }]]];
const SETS = [[], ["#1"], ["#2", "#1"]];
await check(["R25", "R26", "R27"], "coll.read", svc({ types: "type K = opaque  type Tok = opaque", fields: "k: K" }),
  `component C for S { ${COLL}  var x: int[0..3] = 0  var o: Tok  var b: bool = false  var c: bool = false  var n: int[0..2] = 0
     on cli?Go(k) { n = size(m) + size(s) - size(s)  b = k in m  c = k in s  o = m[k].o  x = m[k].a  b = kv in s } }`,
  grid({ k: ["#1", "#2"], m: MAPS, s: SETS, kv: [null, "#1"] }).map((g) => ({ a: [g.k], v: { m: g.m, s: g.s, kv: g.kv } })));
await check(["R28", "R29"], "coll.aggregates", svc({ types: "type K = opaque  type Tok = opaque", fields: "z: int[0..1]" }),
  `component C for S { ${COLL}  var e: bool = false  var l: bool = false  var c: int[0..2] = 0  var t: int[0..12] = 0
     on cli?Go(z) { e = exists h in m: m[h].a > 0  l = all h in m: m[h].o == none  c = count h in s: h in m  t = (sum h in m: m[h].a where m[h].a > z) + (sum h in m: m[h].a / z) } }`,
  grid({ z: [0, 1], m: MAPS, s: SETS }).map((g) => ({ a: [g.z], v: { m: g.m, s: g.s } })));

// R34: ordered values
for (const op of ["<", "<=", ">", ">=", "==", "!="]) {
  await check([op === "==" || op === "!=" ? "R20" : "R34"], `ordered ${op}`, svc({ types: "type Ord = ordered", fields: "n: int[0..3]" }),
    `component C for S { var p: Ord  var q: Ord  var x: bool = false  on cli?Go(n) { x = p ${op} q } }`,
    grid({ p: [null, "~1", "~-2.5", "~0.5"], q: [null, "~1", "~0.5"] }).map((g) => ({ a: [0], v: g })));
}
// R20 on the other kinds
await check(["R20"], "eq.kinds", svc({ types: TYPES, fields: "n: int[0..3]" }),
  `component C for S { var e: E = a  var o: Tok  var d: Day  var g: G = 1s  var b: bool = false  var r: bool = false
     on cli?Go(n) { r = e == toString  r = o != none  r = o == none  r = d == none  r = d != @2027-01-01  r = g == 5s  r = b == (n > 1) } }`,
  grid({ e: ["a", "toString"], o: [null, "#1"], d: [null, 0, 5], g: [1000, 5000] }).map((g) => ({ a: [2], v: g })));

// R35 to R37, R43, R44: dates
await check(["R35", "R43"], "date.arith", svc({ types: DAY, fields: "n: int[0..3], z: int[0..1]" }),
  `component C for S { var d: Day  var e: Day  var x: Day  var i: int[-40..40] = 0
     on cli?Go(n, z) { x = d + 1d  x = d - n  i = d - e  x = d + 1 / z  x = d + 30 } }`,
  grid({ d: [null, 0, 29], e: [null, 5], n: [0, 3], z: [0, 1] }).map((g) => ({ a: [g.n, g.z], v: { d: g.d, e: g.e } })));
await check(["R36", "R43"], "date.compare", svc({ types: DAY, fields: "z: int[0..1]" }),
  `component C for S { var d: Day  var e: Day  var b: bool = false
     on cli?Go(z) { b = d < e  b = d >= @2027-01-03  b = d < add_months(e, 1 / z)  b = d + 1d <= e } }`,
  grid({ d: [null, 0, 5], e: [null, 0, 5], z: [0, 1] }).map((g) => ({ a: [g.z], v: { d: g.d, e: g.e } })));
await check(["R37", "R44"], "date.calendar", svc({ types: `${DAY}  type Far = date 1d in @9999-11-01 .. @9999-12-31 zone +00:00`, fields: "z: int[0..1]" }),
  `component C for S { var d: Day  var f: Far  var x: Day  var y: Far  var w: int[0..6] = 0
     on cli?Go(z) { x = add_months(d, 1 / z)  x = month_start(d)  x = day_start(d)  w = weekday(d)  y = add_months(f, 1)  y = add_months(f, 2) } }`,
  grid({ d: [null, 0, 30], f: [null, 0, 40], z: [0, 1] }).map((g) => ({ a: [g.z], v: { d: g.d, f: g.f } })));
await check(["R59"], "date.timer", svc({ types: DAY, fields: "n: int[0..3]", service: "time { timer lag 0ms }" }),
  `component C for S { var d: Day  timer T  on cli?Go(n) { start T at d  start T at d + 30 }  on T { } }`, [null, 0, 1, 30].map((d) => ({ a: [0], v: { d } })));

// one check per form, so that an earlier statement's error cannot hide a later form's order of evaluation (B, C, K, L)
async function forms(rules: string[], name: string, service: string, decls: string, params: string, list: string[], cases: Case[]) {
  for (const f of list) await check(rules, `${name}: ${f}`, service, `component C for S { ${decls}  on cli?Go(${params}) { ${f} } }`, cases);
}
await forms(["R35", "R36", "R37", "R43", "R44"], "date.form", svc({ types: DAY, fields: "n: int[0..3], z: int[0..1]" }),
  "var d: Day  var e: Day  var x: Day  var i: int[-40..40] = 0  var b: bool = false  var w: int[0..6] = 0", "n, z",
  ["x = d + 1d", "x = d - n", "i = d - e", "x = d + 1 / z", "x = d + 30", "b = d < e", "b = d >= @2027-01-03", "b = d < add_months(e, 1 / z)",
    "b = d + 1d <= e - z", "x = add_months(d, 1 / z)", "x = add_months(d, n - 1 / z)", "x = month_start(d)", "x = day_start(d)", "w = weekday(d)", "b = d == e", "b = d != none"],
  grid({ d: [null, 0, 29], e: [null, 5], n: [0, 3], z: [0, 1] }).map((g) => ({ a: [g.n, g.z], v: { d: g.d, e: g.e } })));
// O6 (item5-proof.md): a date outside the calendar's domain, after the none test and the second argument
await forms(["R37", "R44"], "date.domain", svc({ types: DAY, fields: "z: int[0..1]" }), "var d: Day  var b: bool = false  var w: int[0..6] = 0", "z",
  ["b = add_months(d + 99979180, -3240000 / z) > d", "b = add_months(d + 9007199254740991 + 1, 1 / z) > d", "b = month_start(d + 99979180) > d", "b = day_start(d + 99979180) > d",
    "w = weekday(d + 99979180)", "b = month_start(d - 100020789) < d", "b = day_start(d - 100020789) < d", "w = weekday(d - 100020789)"],
  grid({ d: [null, 0, 1, 29], z: [0, 1] }).map((g) => ({ a: [g.z], v: { d: g.d } })));
await forms(["R38", "R39", "R45"], "time.form", svc({ types: "type G = duration { 1ms, 5ms }", fields: "n: int[0..3], at: time[1ms..5ms]", service: TIMED }),
  "var t: time  var u: time  var b: bool = false  var g: G = 5ms  var m: map int[0..3] -> { s: time } max 4", "n, at",
  ["b = t == none", "b = none != u", "b = m[n].s == none", "b = t < now", "b = now >= t + 5ms", "b = t - g < u", "b = at > now + 1ms", "b = t <= at", "b = t < m[n].s", "b = m[n].s - 1ms >= t"],
  grid({ t: [null, 990, 1010], u: [null, 1000], n: [0, 1], m: [[], [[1, { s: null }]], [[1, { s: 1001 }]]] }).map((g) => ({ a: [g.n, 1003], v: { t: g.t, u: g.u, m: g.m } })));
await forms(["R40", "R41", "R45"], "timeline.form", svc({ types: "type H = timeline", fields: "n: int[0..3], at: H[1..5]" }),
  "var h: H  var g: H  var b: bool = false  var m: map int[0..3] -> { x: int[0..3] } max 4", "n, at",
  ["b = h == none", "b = none != g", "b = h >= now(H)", "b = h - n >= now(H) + 1", "b = now(H) < g + 2", "b = at > h", "b = h != g", "b = h >= g + m[n].x", "b = h - m[n].x < now(H)"],
  grid({ h: [null, 3, 60], g: [null, 50], n: [0, 1], m: [[], [[1, { x: 2 }]]] }).map((x) => ({ a: [x.n, 52], v: { h: x.h, g: x.g, m: x.m } })));

// R38, R39, R45, R47, R57, R58, R60: instants and timers
const TIME = svc({ types: "type G = duration { 1ms, 5ms }", fields: "n: int[0..3], at: time[1ms..5ms]", service: TIMED });
await check(["R38", "R39", "R45"], "time.compare", TIME,
  `component C for S { var t: time  var u: time  var b: bool = false  var c: bool = false  var g: G = 5ms
     on cli?Go(n, at) { b = t == none  b = none != u  c = t < now  c = now >= t + 5ms  c = t - g < u  c = at > now + 1ms  c = t <= at }  } `,
  grid({ t: [null, 990, 1010], u: [null, 1000], at: [1003] }).map((g) => ({ a: [0, g.at], v: { t: g.t, u: g.u } })));
await check(["R47", "R57", "R58", "R60", "R45"], "time.store and timers", TIME,
  `component C for S { var t: time  var u: time  var g: G = 1ms  timer T  timer U
     on cli?Go(n, at) { u = now + 5ms  u = now - g  u = t  if n == 1 { u = none }  u = at  start T after 3ms  start U after g  cancel T  start T at t  start U at u }
     on T { }  on U { } }`,
  grid({ t: [null, 990, 1010], n: [0, 1] }).map((g) => ({ a: [g.n, 1004], v: { t: g.t } })));

// R40, R41, R45, R48: timelines
const LINE = svc({ types: "type H = timeline", fields: "n: int[0..3], at: H[1..5]" });
await check(["R40", "R41", "R45"], "timeline.compare", LINE,
  `component C for S { var h: H  var g: H  var b: bool = false  var c: bool = false
     on cli?Go(n, at) { b = h == none  b = none != g  c = h >= now(H)  c = h - n >= now(H) + 1  c = now(H) < g + 2  c = at > h  c = h != g } }`,
  grid({ h: [null, 3, 60], g: [null, 50], n: [0, 3] }).map((x) => ({ a: [x.n, 52], v: { h: x.h, g: x.g } })));
await check(["R48"], "timeline.store", LINE,
  `component C for S { var h: H  var g: H  on cli?Go(n, at) { g = now(H) + n  g = now(H) - 2  g = h  if n == 1 { g = none }  g = at } }`,
  grid({ h: [null, 3], n: [0, 1] }).map((x) => ({ a: [x.n, 52], v: { h: x.h } })));

// R40, R41, R45, R48 with two timelines, and R8 with two date clocks: each read and each comparison names its own
// (`c` is between the two clocks, so its comparison tells them apart)
const LINES = svc({ types: "type H = timeline  type L = timeline", fields: "n: int[0..3]" });
await forms(["R40", "R41", "R45", "R48"], "timelines.two", LINES, "var h: H  var l: L  var b: bool = false", "n",
  ["b = now(H) >= h", "b = now(L) >= l", "b = l + n > now(L)", "b = h == none or h < now(H)  b = l == none or l < now(L)", "h = now(H) + n", "l = now(L) + n", "l = now(L) - n  h = now(H) - n"],
  grid({ h: [null, 50, 80], l: [null, 50, 80], n: [0, 3] }).map((x) => ({ a: [x.n], v: { h: x.h, l: x.l } })));
await check(["R8"], "today.two", svc({ types: `${DAY}  type Half = date 12h in @2027-01-01 .. @2027-01-31 zone +00:00`, service: "time { timer lag 0ms }" }),
  `component C for S { var d: Day  var e: Half  var c: Half  var b: bool = false  on cli?Go { e = now(Half)  d = now(Day)  b = now(Half) > c } }`, [{ v: { c: 5 } }, { v: { d: 30, e: 2, c: 5 } }]);

// R46: an assignment, for every kind, with none where the kind has it, outside the range, beyond 2^53
const zoo: [string, string, unknown[]][] = [
  ["bool", "bool", [true, false]], ["int", "int[-3..3]", [-3, 0, 3]], ["enum", "E", ["a", "toString"]],
  ["opaque", "Tok", [null, "#1"]], ["ordered", "Ord", [null, "~1", "~-2.5"]], ["date", "Day", [null, 0, 30]], ["duration", "G", [1000, 5000]],
];
for (const [k, t, vals] of zoo) {
  const init = k === "bool" ? " = false" : k === "int" ? " = 0" : k === "enum" ? " = a" : k === "duration" ? " = 1s" : "";
  await check(["R46"], `assign.${k}`, svc({ types: TYPES, fields: "n: int[0..3]" }),
    `component C for S { var x: ${t}${init}  var y: ${t}${init}  on cli?Go(n) { x = y } }`, vals.map((v) => ({ v: { y: v }, a: [0] })));
}
await check(["R46"], "assign.range", svc({ fields: "n: int[0..3]" }),
  `component C for S { var x: int[0..3] = 0  var k: int[0..${MAX}] = ${MAX}  on cli?Go(n) { x = n + 1  x = k * n + n } }`, range(0, 3).map((n) => ({ a: [n] })));

// R49, R50: sends, the arguments checked in order, the key first
await check(["R49"], "send", svc({ types: TYPES, fields: "n: int[0..3]", out: "o: Tok, i: int[0..3], d: Day, p: Ord" }),
  `component C for S { var o: Tok  var d: Day  var p: Ord  on cli?Go(n) { send cli!Ok(o, 3 / n, d, p)  send cli!Ok(o, n + 1, d, p) } }`,
  grid({ o: [null, "#1"], d: [null, 2], p: [null, "~1"], n: [0, 1, 3] }).map((g) => ({ a: [g.n], v: { o: g.o, d: g.d, p: g.p } })));
await check(["R50"], "send.keyed", svc({ types: "type K = opaque", key: "K", fields: "n: int[0..3]", out: "i: int[0..3]" }),
  `component C for S { var kv: K  on cli[id]?Go(n) { send cli[kv]!Ok(3 / n)  send cli[id]!Ok(n + 1) } }`,
  grid({ kv: [null, "#2"], n: [0, 1, 3] }).map((g) => ({ a: [g.n], key: "#1", v: { kv: g.kv } })));

// R51 to R54: the statements on maps and sets
const MT = "type K = opaque  type Tok = opaque";
const MV = `var m: map K -> { a: int[0..3], o: Tok, since: time, ttl: timer } max 2  var s: set K max 2  var kv: K  var tv: Tok`;
const MSTATE = [[], [["#1", { a: 0, o: null, since: null, ttl: 1005 }]], [["#2", { a: 3, o: "#t", since: 990, ttl: null }], ["#1", { a: 1, o: null, since: null, ttl: null }]]];
await check(["R51", "R47"], "coll.put", svc({ types: MT, fields: "k: K, n: int[0..3]", service: TIMED }),
  `component C for S { ${MV}  on cli?Go(k, n) { m[k] = { a: 3 / n, o: none, since: now + 1ms }  m[k] = { since: m[k].since, o: tv, a: n + 1 }  m[kv] = { a: 0, o: none, since: none } }  on m[h].ttl { } }`,
  grid({ k: ["#1", "#3"], n: [0, 1, 3], m: MSTATE, kv: [null, "#2"] }).map((g) => ({ a: [g.k, g.n], v: { m: g.m, kv: g.kv, tv: "#9" } })));
await check(["R52", "R47"], "coll.setField", svc({ types: MT, fields: "k: K, n: int[0..3]", service: TIMED }),
  `component C for S { ${MV}  on cli?Go(k, n) { m[k].a = 3 / n  m[k].since = now - 1ms  m[k].o = tv  m[kv].a = n + 1 }  on m[h].ttl { } }`,
  grid({ k: ["#1", "#3"], n: [0, 1, 3], m: MSTATE, kv: [null, "#2"] }).map((g) => ({ a: [g.k, g.n], v: { m: g.m, kv: g.kv } })));
await check(["R53", "R54"], "coll.remove and add", svc({ types: MT, fields: "k: K", service: TIMED }),
  `component C for S { ${MV}  on cli?Go(k) { add k to s  remove k from s  add k to s  add kv to s  remove m[k]  remove m[kv] }  on m[h].ttl { } }`,
  grid({ k: ["#1", "#3"], s: SETS, m: MSTATE, kv: [null, "#2"] }).map((g) => ({ a: [g.k], v: { s: g.s, m: g.m, kv: g.kv } })));

// R55, R56: for and if
await check(["R55", "R56"], "for and if", svc({ types: MT, fields: "n: int[0..3]", out: "i: int[0..3]", service: TIMED }),
  `component C for S { ${MV}  var c: int[0..2] = 0
     on cli?Go(n) { for h in m { if m[h].a == n { remove m[h] } else if m[h].a > n { send cli!Ok(m[h].a) } else { m[h].a = 3 / (n - m[h].a) }  c = size(m) }  for e in s { add e to s }  if n == 2 { c = 0 } }
     on m[h].ttl { } }`,
  grid({ n: [0, 1, 3], m: MSTATE, s: SETS }).map((g) => ({ a: [g.n], v: { m: g.m, s: g.s } })));

// R61, R62: the timer of a map entry, and its handler
await check(["R61", "R62", "R45"], "entry timers", svc({ types: MT, fields: "k: K, n: int[0..3]", service: TIMED }),
  `component C for S { ${MV}
     on cli?Go(k, n) { cancel m[kv].ttl  start m[k].ttl after 3ms  start m[k].ttl at m[k].since  cancel m[k].ttl  start m[k].ttl after 2ms  if n == 2 { cancel m[k].ttl } }
     on m[h].ttl { remove m[h] } }`,
  grid({ k: ["#1", "#2", "#3"], n: [0, 2], m: MSTATE, kv: [null, "#2"] }).map((g) => ({ a: [g.k, g.n], v: { m: g.m, kv: g.kv } })));
{
  // the entry timer's handler: port "m.ttl", message "", the entry's key in ctx.key
  const cases: Case[] = MSTATE.flatMap((m) => ["#1", "#2"].map((key) => ({ port: "m.ttl", msg: "", key, v: { m } })));
  await check(["R61", "R68"], "entry timer handler", svc({ types: MT, fields: "k: K", service: TIMED }),
    `component C for S { ${MV}  var last: K  on cli?Go(k) { }  on m[h].ttl { last = h  remove m[h] } }`, cases);
}

// ---------------------------------------------------------------- the module (R63 to R69), V2, V3, the shared helpers
const MODULES: [string, string][] = [
  [svc({ types: TYPES, fields: "n: int[0..3]", out: "o: Tok, i: int[0..3], d: Day, p: Ord", service: `${TIMED}  external f(a: int[0..3]): bool` }),
    `component C for S { var e: E = toString  var o: Tok  var d: Day  var p: Ord  var g: G = 5s  var t: time  timer T  on cli?Go(n) { if f(n) { send cli!Ok(o, n, d, p) } }  on T { } }`],
  [svc({ types: MT, key: "K", fields: "n: int[0..3]", service: TIMED }), `component C for S { ${MV}  on cli[id]?Go(n) { add id to s  send cli[id]!Ok }  on m[h].ttl { } }`],
  [svc({ types: "type H = timeline back 2 max 1", fields: "n: int[0..3]" }), `component C for S { var h: H  on cli?Go(n) { h = now(H) + n } }`],
  [svc({ types: DAY, fields: "n: int[0..3]", service: "time { timer lag 0ms }" }), `component C for S { var d: Day  timer T  on cli?Go(n) { d = now(Day)  start T at d }  on T { } }`],
  // item 9: a `per` component with senders and reads of every kind of value, one of which fails on some variables
  [`type K = opaque  type O = ordered  type E = enum { low, toString }  ${DAY}
    contract F { key k: K  message Go(n: int[0..3])  message Ok  queue 1  protocol { initial I  I ? Go -> W  W ! Ok -> I }
      read Sub(a: int[0..3], b: int[0..3]): int[-3..2]  read Mine(i: K): bool  read Ord(p: O): O  read Eno(e: E): bool  read When(d: Day): Day  read Tot(b: int[0..3]): int[0..9] }
    service S { provides cli: F from E  allow { cli?Go by low  cli@Sub by any  cli@Mine by any  cli@Ord by any  cli@Eno by any  cli@When by any  cli@Tot by any } }`,
    `component C for S per q: K { var m: map int[0..3] -> { n: int[0..3] } max 2  var e: E = low  var o: O  read Sub(a, b) = a - b  read Mine(i) = i == q  read Ord(p) = o  read Eno(x) = x == e  read When(d) = d  read Tot(b) = sum k in m: m[k].n + m[b].n  on cli?Go(n) from w { e = w  m[n] = { n: n }  send cli!Ok } }`],
];
const strip = (s: RService) => show(toData({ ...s, portByName: undefined }));
let mods: Loaded[] = [];
await moduleCheck(["R63", "V4"], "module.imports", async () => {
  mods = [];
  for (const [s, c] of MODULES) mods.push(await load(s, c));
  const exported = new Set(Object.keys(rt));
  const bad: string[] = [];
  for (const L of mods) {
    const imports = L.code.split("\n").filter((l) => /^\s*import\b/.test(l));
    if (imports.length !== 1) bad.push(`${imports.length} imports`);
    const m = /^import \{ (.*) \} from (".*");$/.exec(imports[0] ?? "");
    if (!m || JSON.parse(m[2]) !== RUNTIME) { bad.push(`import of another module: ${imports[0]}`); continue; }
    for (const n of m[1].split(", ")) {
      const name = n.replace(/^type /, "");
      if (!n.startsWith("type ") && !exported.has(name)) bad.push(`'${name}' is not a name of the runtime`);
    }
    if (/\b(eval|Function|globalThis|require|process)\b/.test(L.code.replace(/"(?:[^"\\]|\\.)*"/g, '""'))) bad.push("a global outside the subset");
  }
  return bad;
}, MODULES.length);
await moduleCheck(["R64", "V3"], "module.type data", () => {
  const bad: string[] = [];
  for (const L of mods) for (const line of L.code.split("\n")) {
    const m = /^const T\d+: RType = (.*);$/.exec(line);
    if (!m) continue;
    const lit = new Function(`return (${m[1]});`)();
    if (show(lit) !== show(JSON.parse(m[1]))) bad.push(`${line}: the literal is not its JSON`);
  }
  return bad;
}, MODULES.length);
await moduleCheck(["R65", "V3"], "module.service data", () => {
  const bad: string[] = [];
  for (const L of mods) {
    const back = serviceFromData(L.g.service);
    if (strip(back) !== strip(L.service)) bad.push(`service ${L.service.name}: the data is not the service`);
    for (const p of back.ports) if (back.portByName.get(p.name) !== p) bad.push(`portByName of ${p.name}`);
    if ([...back.portByName.keys()].join() !== [...L.service.portByName.keys()].join()) bad.push("portByName keys");
  }
  // fromData(toData(x)) = x on the values a service holds
  const zoo: unknown[] = [null, true, 0, -1, MAX, "", "a <b>", [1, [2]], { k: "int", lo: 0, hi: 3 }, new Map<unknown, unknown>([["a", 1], [2, new Set(["x"])]]), new Set([1, "1"]), { a: { b: [new Map()] } }];
  for (const x of zoo) if (show(toData(fromData(toData(x)))) !== show(toData(x)) || !sameData(fromData(toData(x)), x)) bad.push(`round trip of ${show(toData(x))}`);
  return bad;
}, MODULES.length + 12);
function sameData(a: unknown, b: unknown): boolean {
  if (a instanceof Map && b instanceof Map) return a.size === b.size && [...a].every(([k, v], i) => { const [k2, v2] = [...b][i]; return sameData(k, k2) && sameData(v, v2); });
  if (a instanceof Set && b instanceof Set) return a.size === b.size && [...a].every((v, i) => sameData(v, [...b][i]));
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => sameData(v, b[i]));
  if (a && b && typeof a === "object" && typeof b === "object") { const ka = Object.keys(a), kb = Object.keys(b); return ka.join() === kb.join() && ka.every((k) => sameData((a as never)[k], (b as never)[k])); }
  return Object.is(a, b);
}
await moduleCheck(["R66"], "module.component data", () => {
  const bad: string[] = [];
  for (const L of mods) {
    const g = L.g.component, c = L.component;
    if (g.name !== c.name) bad.push("name");
    if (show(g.variables) !== show(c.vars.map((v) => ({ name: v.name, type: v.type })))) bad.push("variables");
    if (show(g.per ?? null) !== show(c.per ?? null)) bad.push("per");
    if (show(g.timers ?? []) !== show(c.timers)) bad.push("timers");
    if (show(g.clocks ?? []) !== show(c.clocks ?? [])) bad.push("clocks");
    if (show(g.lines ?? []) !== show((c.lines ?? []).map((l) => ({ name: l.name, R: l.R, N: l.N })))) bad.push("lines");
    if ((g.collections === "map") !== c.vars.some((v) => v.type.k === "map" || v.type.k === "set")) bad.push("collections");
  }
  return bad;
}, MODULES.length);
await moduleCheck(["R67", "V11"], "module.init", () => {
  const bad: string[] = [];
  for (const L of mods) {
    const a = L.gen.init(), b = L.gen.init();
    if (show(a) !== show(L.interp.init())) bad.push(`init ${show(a)} / interpreter ${show(L.interp.init())}`);
    if (a === b) bad.push("init gives the same object twice");
    for (const k of Object.keys(a)) if (typeof a[k] === "object" && a[k] !== null && a[k] === b[k]) bad.push(`init shares '${k}'`);
  }
  return bad;
}, MODULES.length);
await moduleCheck(["R68", "V11"], "module.handlers", () => {
  const bad: string[] = [];
  for (const L of mods) {
    const probes = [...L.component.handlers.keys(), "toString?", "constructor?", "__proto__?", "cli?Nope", "cli?", "?", "hasOwnProperty?"];
    for (const key of probes) {
      const i = key.indexOf("?"), [p, m] = [key.slice(0, i), key.slice(i + 1)];
      if (L.gen.hasHandler(p, m) !== L.interp.hasHandler(p, m)) bad.push(`hasHandler(${p}, ${m})`);
    }
    if (Object.keys(L.g.component.handlers).join() !== [...L.component.handlers.keys()].join()) bad.push("handler keys");
  }
  return bad;
}, MODULES.length * 8);
await moduleCheck(["R69"], "module.reads", () => {
  const bad: string[] = [];
  let compared = 0;
  for (const L of mods) {
    const reads = [...(L.component.reads ?? [])];
    if (Object.keys(L.g.component.reads ?? {}).join() !== reads.map(([n]) => n).join() || ("reads" in L.g.component) !== reads.length > 0) bad.push("read keys");
    const of = (t: impl.Vars[string]): unknown[] => { const x = t as { k: string; lo: number; hi: number; values: string[] };
      return x.k === "int" ? range(x.lo, x.hi) : x.k === "enum" ? x.values : x.k === "ordered" ? ["~1", "~0.5"] : x.k === "date" ? [0, 1] : ["#1", "#2"]; };
    for (const vars of [L.interp.init(), { m: [[1, { n: 3 }], [2, { n: 0 }]], e: "toString", o: "~0.5" }]) for (const [name, r] of reads) {
      for (const a of grid(Object.fromEntries(r.params.map((p) => [p.name, of(p.type)])))) {
        const args = r.params.map((p) => a[p.name]) as never[], was = show(vars);
        const run = (c: unknown) => { try { return show((c as Pick<impl.ComponentImpl, "read">).read!(vars, name, args, "#1")); } catch (e) { const x = e as impl.RuntimeErr; return `error ${show([x.message, x.code, x.where])}`; } };
        const g = run(L.gen), i = run(L.interp);
        compared++;
        if (g !== i) bad.push(`${name}(${show(args)}) on ${was}: ${g} / interpreter ${i}`);
        if (show(vars) !== was) bad.push(`${name} changed the variables`);
      }
    }
  }
  return compared > 50 ? bad : [`${compared} reads compared`, ...bad];
}, 60);
await moduleCheck(["G3"], "shared helpers", () => {
  const shared = ["checkField", "checkKey", "collHas", "collKeys", "collRemove", "collSize", "entryIf", "entryOf", "mapPut", "setAdd", "sumOf", "checkRead", "iabs", "iadd", "idiv", "imax", "imin", "imod", "imul", "ineg", "isub", "roundDiv", "calendar", "dateArg", "dateBin", "ordLess"];
  const r = rt as unknown as Record<string, unknown>, i = impl as unknown as Record<string, unknown>;
  return shared.filter((h) => typeof r[h] !== "function" || r[h] !== i[h]).map((h) => `${h} is not the interpreter's function`);
}, 26);
// V2: a step reaches the component only through init, hasHandler, run (and declaration, which the generated one
// lacks); every step of a small search gives the same result through either component
await moduleCheck(["V2", "V11"], "V2.reduction", () => {
  const bad: string[] = [];
  const s1 = svc({ types: "type E = enum { a, toString }", fields: "n: int[0..2], e: E", out: "i: int[0..2]", service: "external f(a: int[0..2]): bool" });
  const c1 = `component C for S { var x: int[0..2] = 0  var y: E = a  on cli?Go(n, e) { if f(n) { x = n }  y = e  send cli!Ok(x) } }`;
  const m = buildModel(parse(s1, "service"), parse(c1, "component"));
  const code = generateTs(m.service, m.component!, { runtime: RUNTIME });
  const file = path.join(dir, `v2.ts`);
  fs.writeFileSync(file, code);
  return import(pathToFileURL(file).href).then((mod) => {
    const read = new Set<string>();
    const inner = rt.componentImpl(mod.generated as rt.Generated);
    const proxy = new Proxy(inner, { get: (t, k) => { read.add(String(k)); return (t as never)[k]; } });
    const A = new Semantics(serviceFromData((mod.generated as rt.Generated).service), proxy);
    const B = new Semantics(m.service, new impl.DslComponent(m.component!, m.service));
    const values = (t: RType): Value[] => t.k === "int" ? range(t.lo, Math.min(t.hi, t.lo + 2)) : t.k === "bool" ? [false, true] : t.k === "enum" ? t.values : [];
    const ia = A.initial(), ib = B.initial();
    if (show(ia) !== show(ib)) bad.push("initial");
    if (ia.k !== "ok" || ib.k !== "ok") { bad.push(`no step was taken: the initial states are ${ia.k} and ${ib.k}`); return bad; }
    let frontier = [[ia.state, ib.state]], steps = 0;
    for (let depth = 0; depth < 3; depth++) {
      const next: typeof frontier = [];
      for (const [sa, sb] of frontier) {
        const aa = A.enabled(sa, values), ab = B.enabled(sb, values);
        if (show(aa) !== show(ab)) { bad.push(`enabled at depth ${depth}`); continue; }
        for (let j = 0; j < aa.length; j++) for (const ans of [() => true, () => false]) {
          const ra = A.step(structuredClone(sa), aa[j], ans), rb = B.step(structuredClone(sb), ab[j], ans);
          steps++;
          if (show(ra) !== show(rb)) bad.push(`step ${show(aa[j])}: ${show(ra).slice(0, 200)} / ${show(rb).slice(0, 200)}`);
          if (ra.k === "ok" && rb.k === "ok" && next.length < 40) next.push([ra.state, rb.state] as never);
        }
      }
      frontier = next as never;
    }
    const allowed = new Set(["init", "hasHandler", "run", "declaration"]);
    for (const k of read) if (!allowed.has(k)) bad.push(`the step read '${k}' of the component`);
    if (steps === 0) bad.push("no step was taken");
    return bad;
  });
});

// ---------------------------------------------------------------- report
fs.rmSync(dir, { recursive: true, force: true });
let failed = 0, cases = 0;
for (const r of results) {
  cases += r.cases;
  if (r.cases === 0 && !r.bad.length) r.bad.push("no case was run");
  if (r.bad.length) failed++;
  console.log(`${r.bad.length ? "FAIL" : "ok  "} ${r.name} (${r.cases} cases; ${r.rules.join(" ")})${r.bad.length ? `\n     ${r.bad.slice(0, 2).join("\n     ")}${r.bad.length > 2 ? `\n     … and ${r.bad.length - 2} more` : ""}` : ""}`);
}
// coverage: every rule of po17-proof.md 4.1, and V2, V3, V11
const want = [...range(1, 69).map((i) => `R${i}`), "V2", "V3", "V11", "G3"];
const covered = new Set(results.flatMap((r) => r.rules));
const missing = want.filter((r) => !covered.has(r));
if (missing.length) { failed++; console.log(`FAIL coverage: no check for ${missing.join(", ")}`); }
console.log(`\npo17 lemmas: ${results.length} checks, ${cases} cases, ${failed} failed; rules covered ${want.length - missing.length} of ${want.length}; ~${((Date.now() - t0) / 1000).toFixed(1)} s`);
process.exit(failed ? 1 : 0);
