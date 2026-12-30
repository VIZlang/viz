// PO17, milestone M6 (docs/design/po17-o7.md): the bounded checks of the proof that `viz gen` always writes a module
// its validator accepts (V16, O7). Each check is one the proof leans on, run on every case of a bounded domain:
//   L1  the printing of the generator: every string `js` writes (each UTF-16 code unit, surrogate pairs, the
//       generator's messages), every number it prints, every loop name `l<i>_<name>` and field path it writes for an
//       identifier of up to two characters, read back by the subset parser as the same value;
//   N   source names that mean something in JavaScript or in the templates (v, a, x, k, e, n, any, every, terms,
//       JSON, T0, constructor, toString, …) as variables, parameters, loop variables, enum values and fields;
//   B   the bound agreement (lemma L3): every integer expression of depth one over 19 atoms at the edges of 2^53 (and
//       of depth two over 8), as an assignment, an argument of an external and inside a loop: the generator's choice
//       of plain or exact arithmetic, and of a bare or refused argument, is always one the validator accepts;
//   F   every form of the instant, timeline, date, ordered and collection cases, and every statement form;
//   K   the findings of po17-o7.md section 9 (F2, F3, F4), fixed: their programs are validated with no -0 (F2) or
//       refused by the typechecker (F3, F4), and R65 refuses a module whose service lost a broker entry.
// Every program that typechecks is generated and validated; one with a finding fails the check. A program the
// typechecker refuses is outside O7 and is counted, not checked (O7_DEBUG=1 prints why each was refused).
//   tsx test/po17-o7.ts
import { parse } from "../src/lang/parser.js";
import { buildModel, type RComponent, type RService } from "../src/lang/typecheck.js";
import { generateTs, js } from "../src/gen/ts.js";
import { findingsText, validateModule } from "../src/gen/validate/index.js";
import { parseExpr, parseStmt, type Node } from "../src/gen/validate/parse.js";

const t0 = performance.now();
let failures = 0, passes = 0;
const line = (ok: boolean, what: string) => { if (ok) passes++; else { failures++; console.log(`  FAIL ${what}`); } };
const MAX = "9007199254740991";

/** a program, or null when the parser or the typechecker refuses it (O7 is about well-typed programs only) */
const load = (svc: string, comp: string): { service: RService; component: RComponent } | null => {
  try {
    const m = buildModel(parse(svc, "service"), parse(comp, "component"));
    return m.component ? { service: m.service, component: m.component } : null;
  } catch (e) { if (process.env.O7_DEBUG) console.log("    (not typed) " + (e as Error).message.slice(0, 160) + " :: " + comp.slice(0, 120).replace(/\s+/g, " ")); return null; }
};
const rules = new Map<string, number>();
/** generates and validates; returns the findings' text ("" for none) */
const gv = (p: { service: RService; component: RComponent }): string => {
  const r = validateModule(p.service, p.component, generateTs(p.service, p.component));
  for (const [k, n] of r.rules) rules.set(k, (rules.get(k) ?? 0) + n);
  return findingsText(r.findings);
};
/** a group of programs: each that typechecks must validate with no finding; at least `min` must typecheck */
const group = (what: string, progs: [string, string][], min: number) => {
  let typed = 0, ok = 0;
  const bad: string[] = [];
  for (const [svc, comp] of progs) {
    const p = load(svc, comp);
    if (!p) continue;
    typed++;
    const f = gv(p);
    if (f === "") ok++; else if (bad.length < 3) bad.push(`${comp.slice(0, 300)}\n    ${f.replace(/\n/g, "\n    ")}`);
  }
  for (const b of bad) console.log(`    ${b}`);
  console.log(`  ${what}: ${ok} of ${typed} well-typed programs validated (${progs.length} written)`);
  line(ok === typed && typed >= min, `${what}: ${ok} of ${typed} well-typed programs validated (of ${progs.length} written; at least ${min} must typecheck)`);
  return typed;
};

// ---- L1: the printing
console.log("[L1: the generator's printing, read back by the subset parser]");
{
  const str = (s: string) => { const n = parseExpr(js(s)); return n.t === "str" && n.v === s; };
  let bad = 0, n = 0;
  for (let c = 0; c <= 0xffff; c++) { n++; if (!str(`a${String.fromCharCode(c)}b`)) bad++; }
  for (let c = 0; c < 1024; c++) {
    n += 2;
    if (!str(String.fromCharCode(0xd800 + c, 0xdc00))) bad++;
    if (!str(String.fromCharCode(0xdbff, 0xdc00 + c))) bad++;
  }
  for (const s of ["line 1", "'x'", "field 'f' of p!m", "the key of p!m", "'start m[…].t at': the instant is none", "</script>", "  ", "\\\"`${}", ""]) { n++; if (!str(s)) bad++; }
  line(bad === 0, `strings: ${n} written with js and read back as the same string (${bad} not)`);

  const nums: number[] = [];
  for (let i = 0; i <= 2000; i++) nums.push(i);
  for (let k = 0; k <= 53; k++) nums.push(2 ** k, 2 ** k - 1, 2 ** k + 1);
  for (let k = 0; k <= 22; k++) nums.push(10 ** k);
  nums.push(Number(MAX), 94906265, 94906266, 86_400_000, 1e21, 5e-7, 0.5);
  let seed = 7; // (`Math.imul`: the product is past 2^53, where a number is rounded, and the rounded generator soon repeats some 10,000 values for ever)
  for (let i = 0; i < 5000; i++) { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; nums.push(Math.floor((seed / 2 ** 31) * Number(MAX))); }
  let nb = 0;
  for (const v of nums) {
    const p = parseExpr(String(v)), m = parseExpr(String(-v));
    if (!(p.t === "num" && p.v === v)) nb++;
    if (v !== 0 && !(m.t === "un" && m.op === "-" && m.e.t === "num" && m.e.v === v)) nb++;
  }
  line(nb === 0, `numbers: ${nums.length} printed with String (and their negatives) read back as the same value (${nb} not)`);

  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_", B = A + "0123456789";
  const names: string[] = [];
  for (const a of A) { names.push(a); for (const b of B) names.push(a + b); }
  let ni = 0;
  for (const nm of names) {
    const id = parseExpr(`l12_${nm}`);
    if (!(id.t === "id" && id.v === `l12_${nm}`)) ni++;
    const loop = parseStmt(`for (const l3_${nm} of collKeys(v["${nm}"], true)) { }`);
    if (!(loop.t === "forof" && loop.x.t === "id" && loop.x.v === `l3_${nm}`)) ni++;
    const t: Node = parseExpr(`\`'${nm}[\${JSON.stringify(k)}].${nm}'\``);
    if (!(t.t === "tmpl" && t.parts.length === 2 && t.parts[0] === `'${nm}[` && t.parts[1] === `].${nm}'` && t.subs.length === 1)) ni++;
  }
  line(ni === 0, `names: ${names.length} identifiers as loop names, loop bindings and field paths read back unchanged (${ni} not)`);
}

// ---- N: names that mean something in JavaScript or in the templates
console.log("[N: source names that are names of the templates or of JavaScript]");
{
  const F = (f: string) => `contract F { message Go(${f}: int[0..3])  message Ok  queue 1  protocol { initial I  I ? Go -> W  W ! Ok -> I } } service S { provides cli: F }`;
  const NAMES = ["v", "a", "x", "k", "e", "n", "any", "every", "terms", "JSON", "T0", "T1", "l0_y", "constructor", "toString", "hasOwnProperty", "valueOf", "prototype",
    "undefined", "NaN", "Infinity", "eval", "arguments", "this", "return", "const", "let", "var", "function", "typeof", "delete", "void", "class", "null", "as", "of",
    "checkAssign", "iadd", "sumOf", "collKeys", "Generated", "RType", "service", "component", "version", "generated"];
  const progs: [string, string][] = [];
  for (const nm of NAMES) {
    progs.push([F("p"), `component C for S { var ${nm}: int[0..3] = 0  on cli?Go(p) { ${nm} = p + ${nm}  send cli!Ok } }`]);
    progs.push([F(nm), `component C for S { var r: int[0..3] = 0  on cli?Go(${nm}) { r = ${nm}  send cli!Ok } }`]);
    progs.push([F("p"), `component C for S { var m: map int[0..3] -> { ${nm}: int[0..3] } max 2  var r: int[0..9] = 0
      on cli?Go(p) { m[p] = { ${nm}: p }  m[p].${nm} = 1  for ${nm === "k" ? "j" : "k"} in m { r = m[${nm === "k" ? "j" : "k"}].${nm} }  send cli!Ok } }`]);
    progs.push([F("p"), `component C for S { var s: set int[0..3] max 2  var r: int[0..9] = 0
      on cli?Go(p) { add p to s  for ${nm} in s { r = ${nm} }  r = sum ${nm} in s: ${nm}  send cli!Ok } }`]);
    progs.push([`type E = enum { ${nm}, zz } ${F("p")}`, `component C for S { var c: E = ${nm}  on cli?Go(p) { if c == ${nm} { c = zz } else { c = ${nm} }  send cli!Ok } }`]);
  }
  group("names", progs, 100);
}

// ---- B: the bound agreement, on integer expressions
console.log("[B: plain or exact arithmetic, bare or refused arguments: the generator's choice accepted]");
{
  const svc = `contract F { message Go(n: int[0..94906265])  message Ok  queue 1  protocol { initial I  I ? Go -> W  W ! Ok -> I } }
    service S { provides cli: F  external f(a: int[-${MAX}..${MAX}]): bool }`;
  const vars = `var z: int[0..0] = 0  var u: int[-1..1] = 0  var s: int[-94906265..94906265] = 0  var t: int[-94906266..94906266] = 0
    var p: int[0..${MAX}] = 0  var q: int[-${MAX}..0] = 0  var w: int[-${MAX}..${MAX}] = 0  var h: int[4503599627370496..${MAX}] = 4503599627370496
    var r: int[-${MAX}..${MAX}] = 0  var m: map int[-3..${MAX}] -> { f: int[-${MAX}..${MAX}], g: int[0..3] } max 3  var m2: map int[0..3] -> { g: int[0..3] } max 3`;
  const atoms = ["0", "1", MAX, "z", "u", "s", "t", "p", "q", "w", "h", "n", "size(m)", "(count k in m: m[k].g > 0)", "(sum k in m: k)", "(sum k in m: m[k].g)", "(sum k in m: m[k].f)", "m[1].f", "(sum k in m2: k)"];
  const small = ["1", MAX, "u", "s", "t", "w", "(sum k in m: k)", "(sum k in m2: k)"];
  const ops = ["+", "-", "*", "/", "%"];
  const exprs: string[] = [];
  for (const a of atoms) exprs.push(a, `-${a}`, `abs(${a})`);
  for (const a of atoms) for (const b of atoms) {
    for (const o of ops) exprs.push(`${a} ${o} ${b}`);
    exprs.push(`min(${a}, ${b})`, `max(${a}, ${b})`, `round_div(${a}, ${b}, half_even)`);
  }
  for (const a of small) for (const b of small) for (const c of small) for (const o1 of ["+", "-", "*"]) for (const o2 of ["+", "-", "*"]) exprs.push(`(${a} ${o1} ${b}) ${o2} ${c}`);
  for (const a of small) for (const b of small) for (const o of ["+", "-", "*"]) exprs.push(`-(${a} ${o} ${b})`, `abs(${a} ${o} ${b})`);
  const loopExprs: string[] = [];
  for (const a of ["j", ...atoms]) for (const o of ops) loopExprs.push(`j ${o} ${a}`, `${a} ${o} j`);
  const progs: [string, string][] = [];
  const CH = 250;
  for (let i = 0; i < exprs.length; i += CH) {
    const body = exprs.slice(i, i + CH).map((e) => `r = ${e}`).join("\n      ");
    progs.push([svc, `component C for S { ${vars}\n    on cli?Go(n) {\n      ${body}\n      send cli!Ok } }`]);
  }
  for (let i = 0; i < exprs.length; i += CH) {
    const body = exprs.slice(i, i + CH).map((e) => `if f(${e}) { r = 0 }`).join("\n      ");
    progs.push([svc, `component C for S { ${vars}\n    on cli?Go(n) {\n      ${body}\n      send cli!Ok } }`]);
  }
  progs.push([svc, `component C for S { ${vars}\n    on cli?Go(n) { for j in m {\n      ${loopExprs.map((e) => `r = ${e}  if f(${e}) { r = 0 }`).join("\n      ")} }\n      send cli!Ok } }`]);
  progs.push([svc, `component C for S { ${vars}\n    on cli?Go(n) {\n      ${loopExprs.map((e) => `r = sum j in m: ${e}\n      r = sum j in m: m[j].f where ${e} > 0`).join("\n      ")}\n      send cli!Ok } }`]);
  group(`integer expressions (${exprs.length} at depth one and two, ${loopExprs.length} over a loop variable)`, progs, progs.length);
  const plain = ["R9.plain", "R10.plain", "R11.plain", "R14.plain"].map((k) => rules.get(k) ?? 0).reduce((a, b) => a + b, 0);
  const exact = ["R9.exact", "R10.exact", "R11.exact", "R14.exact"].map((k) => rules.get(k) ?? 0).reduce((a, b) => a + b, 0);
  const sc = ["R9.sc.node", "R9.sc.operand", "R10.sc.node", "R10.sc.operand", "R11.sc.node", "R11.sc.operand", "R11.sc.negzero", "R14.sc.node"].filter((k) => (rules.get(k) ?? 0) > 0);
  console.log(`  ${plain} plain and ${exact} exact nodes (R9 to R11, R14)`);
  line(plain > 1000 && exact > 1000 && sc.length === 8, `both forms chosen: ${plain} plain, ${exact} exact nodes; every branch of SC-F1 reached (${sc.join(", ")})`);
  const args = ["R24.arg.stored", "R24.arg.safe", "R24.arg.big", "R42"].map((k) => `${k} ${rules.get(k) ?? 0}`);
  console.log(`  arguments of an external: ${args.join(", ")}`);
  // the known point of M5 (po17-o7.md, L3): the generator's bound of a term over its aggregate's own variable is null, so
  // it writes the exact form where the validator's bounds would allow the plain one; counted from the validator's
  // branches (an exact node without the branch that makes it necessary, an x.arg on an argument that is never beyond)
  const n = (k: string) => rules.get(k) ?? 0;
  const own = n("R9.exact") - n("R9.sc.node") - n("R9.sc.operand") + n("R10.exact") - n("R10.sc.node") - n("R10.sc.operand")
    + n("R11.exact") - n("R11.sc.node") - n("R11.sc.operand") - n("R11.sc.negzero") + n("R14.exact") - n("R14.sc.node") + n("R42") - n("R24.arg.big");
  console.log(`  the known point (L3): ${own} exact forms where the validator would also take the plain one`);
  line(own > 0, `the known point reached: ${own} exact forms (helpers and x.arg) where the validator's own bounds allow the plain form, each accepted`);
  line(["R24.arg.stored", "R24.arg.safe", "R24.arg.big", "R42"].every((k) => (rules.get(k) ?? 0) > 0), `arguments of an external: ${args.join(", ")}`);
}

// ---- F: the forms of each case
console.log("[F: the forms of the instant, timeline, date, ordered and collection cases, and the statements]");
{
  const C = (fields: string, extra = "") => `contract F { message Go(${fields})  message Ok  queue 1  protocol { initial I  I ? Go -> W  W ! Ok -> I } } service S { provides cli: F  time { timer lag 1ms }${extra} }`;
  const DUR = "type Dur = duration { 5s, 1min } ";
  const CMP = ["==", "!=", "<", "<=", ">", ">="];
  // instants: every pair of operand forms, every comparison; none with each stored form
  {
    const forms = ["now", "now + 5s", "now - 5s", "t", "t + 5s", "t - d", "a", "a + d", "m[1].a", "m[1].a + 5s", "m[1].a - m[1].d"];
    const progs: [string, string][] = [];
    const comp = (body: string) => `component C for S { var t: time  var d: Dur = 5s  var b: bool = false
      var m: map int[0..3] -> { a: time, d: Dur } max 2  timer T
      on cli?Go(a, n) { ${body}  send cli!Ok }  on T { } }`;
    for (const l of forms) for (const r of forms) progs.push([DUR + C("a: time[0ms..10s], n: int[0..3]"), comp(CMP.map((o) => `b = ${l} ${o} ${r}`).join("  "))]);
    for (const l of [...forms, "none"]) for (const o of ["==", "!="]) progs.push([DUR + C("a: time[0ms..10s], n: int[0..3]"), comp(`b = ${l} ${o} none  b = none ${o} ${l}`)]);
    for (const v of forms) progs.push([DUR + C("a: time[0ms..10s], n: int[0..3]"), comp(`t = ${v}  m[n] = { a: ${v}, d: d }  m[n].a = ${v}  start T at ${v}  start T after d  cancel T`)]);
    group("instants", progs, 60);
  }
  // timelines: every operand form, offsets literal, variable, parameter, field
  {
    const forms = ["now(H)", "now(H) + 3", "now(H) - 3", "now(H) + n", "now(H) - o", "now(H) + m[1].g", "h", "h + 3", "h - n", "g", "g + o"];
    const progs: [string, string][] = [];
    const comp = (body: string) => `component C for S { var h: H  var o: int[0..9] = 0  var b: bool = false  var m: map int[0..3] -> { g: int[0..3] } max 2
      on cli?Go(g, n) { ${body}  send cli!Ok } }`;
    const svc = `type H = timeline back 2 max 1 ${C("g: H[0..5], n: int[0..3]")}`;
    for (const l of forms) for (const r of forms) progs.push([svc, comp(CMP.map((o) => `b = ${l} ${o} ${r}`).join("  "))]);
    for (const l of ["h", "g"]) progs.push([svc, comp(`b = ${l} == none  b = none != ${l}`)]);
    for (const v of ["now(H)", "now(H) + 3", "now(H) - 3", "now(H) + n", "now(H) - o", "now(H) + m[1].g", "h", "g", "none"]) progs.push([svc, comp(`h = ${v}`)]);
    group("timeline values", progs, 100);
  }
  // dates: arithmetic, comparisons, calendar, literals, timers at a date
  {
    const svc = `type Day = date 1d in @2027-01-28 .. @2027-03-03 zone -03:00 ${C("e: Day, n: int[0..3]", "  external f(x: Day, y: int[0..3]): bool")}`;
    const forms = ["d", "e", "d + 1", "d - n", "d + 1d", "now(Day)", "add_months(d, n)", "month_start(e)", "day_start(d)", "m[1].x", "m[1].x + 2"];
    const progs: [string, string][] = [];
    const comp = (body: string) => `component C for S { var d: Day  var b: bool = false  var i: int[-999..999] = 0  var m: map int[0..3] -> { x: Day } max 2  timer T
      on cli?Go(e, n) { ${body}  send cli!Ok }  on T { } }`;
    for (const l of forms) for (const r of [...forms, "@2027-02-01", "@2020-01-01"]) progs.push([svc, comp(CMP.map((o) => `b = ${l} ${o} ${r}`).join("  "))]);
    for (const l of forms) progs.push([svc, comp(`d = ${l}  i = ${l} - d  i = weekday(${l})  i = ${l} - @2027-02-01  b = ${l} == none  m[n] = { x: ${l} }  m[n].x = ${l}  if f(${l}, n) { start T at ${l} }`)]);
    group("dates", progs, 120);
  }
  // ordered values, opaque values, enums, durations, booleans
  {
    const svc = `type Stamp = ordered  type Id = opaque  type Col = enum { red, blue } ${DUR}${C("s: Stamp, i: Id, c: Col, n: int[0..3]", "  external f(x: Stamp, y: Id, z: Col): bool")}`;
    const progs: [string, string][] = [];
    const comp = (body: string) => `component C for S { var t: Stamp  var j: Id  var k: Col = red  var d: Dur = 5s  var b: bool = false
      on cli?Go(s, i, c, n) { ${body}  send cli!Ok } }`;
    for (const o of CMP) progs.push([svc, comp(`b = s ${o} t`)]);
    progs.push([svc, comp(`t = s  t = none  j = i  j = new  j = none  k = c  k = blue  b = t == none  b = j != i  b = k == red  b = d == 5s  b = d != 1min  d = 1min  b = not (b and f(s, i, c) or b)`)]);
    group("ordered, opaque, enum, duration, bool", progs, 7);
  }
  // collections and statements: sends (keyed and not), put, field writes, remove, add, aggregates, for, if, entry timers
  {
    const svc = `type K = opaque  contract Q { key q: K  message Ask(n: int[0..3])  message Ans(n: int[0..3])  queue 1  protocol { initial I  I ? Ask -> W  W ! Ans -> I } }
      ${C("n: int[0..3]").replace("service S { provides cli: F", "service S { provides cli: F  requires be: Q max 2")}`;
    const comp = `component C for S { var j: K  var r: int[0..99] = 0  var b: bool = false
      var m: map int[0..3] -> { f: int[0..3], a: time, ttl: timer } max 2  var s: set int[0..3] max 2
      on cli?Go(n) {
        m[n] = { f: n, a: now }  m[n].f = 1  m[n].a = now + 5s  add n to s  remove n from s  remove m[n]
        start m[n].ttl after 5s  start m[n].ttl at m[n].a  cancel m[n].ttl
        b = n in m  b = n in s  r = size(m) + size(s)  b = exists k in m: m[k].f > 0  b = all k in s: k > 1  r = count k in m: k > 1
        r = sum k in m: m[k].f where m[k].a < now
        for k in m { m[k].f = 0  if m[k].f > 0 { r = k } else { for e in s { r = e + k } } }
        j = new  send be[j]!Ask(n)  send cli!Ok }
      on be[q]?Ans(n) { r = n }
      on m[k].ttl { remove m[k] } }`;
    group("collections and statements", [[svc, comp]], 1);
  }
}

// ---- K: the findings of po17-o7.md section 9, fixed: their programs are now validated (F2) or refused by the
// typechecker (F3, F4), and R65 compares every own key of the service, so a lost broker entry is refused
console.log("[K: the findings of po17-o7.md section 9, fixed]");
{
  const F = (f: string, extra = "") => `contract F { message Go(n: ${f})  message Ok  queue 1  protocol { initial I  I ? Go -> W  W ! Ok -> I } } service S { provides cli: F${extra} }`;
  /** whether `x` holds a -0 anywhere (in a record, an array, a map or a set) */
  const negZero = (x: unknown): boolean =>
    x instanceof Map ? [...x].some(([k, v]) => negZero(k) || negZero(v)) : x instanceof Set ? [...x].some(negZero)
      : Array.isArray(x) ? x.some(negZero) : x !== null && typeof x === "object" ? Object.values(x).some(negZero) : Object.is(x, -0);
  const validated = (what: string, svc: string, comp: string, more?: (p: { service: RService; component: RComponent }) => boolean) => {
    const p = load(svc, comp);
    const f = p ? gv(p) : "(does not typecheck)";
    line(!!p && f === "" && !negZero(p.service) && !negZero(p.component.vars) && (!more || more(p)), `${what}: well-typed, no -0 in the service or the variables, validated (${f.split("\n")[0]})`);
  };
  validated("F2 a variable of int[-0..3] (its initial value 0)", F("int[0..3]"), `component C for S { var x: int[-0..3]  on cli?Go(n) { x = n  send cli!Ok } }`,
    (p) => Object.is(p.component.vars[0].init, 0) && Object.is((p.component.vars[0].type as { lo: number }).lo, 0));
  validated("F2 a message field of int[-0..3]", F("int[-0..3]"), `component C for S { var x: int[0..3] = 0  on cli?Go(n) { x = n  send cli!Ok } }`);
  validated("F2 a date type at zone -00:00 in the service", `type D = date 1d in @2026-01-01 .. @2026-12-31 zone -00:00 ${F("D")}`, `component C for S { var x: D  on cli?Go(n) { x = n  send cli!Ok } }`);
  validated("F2 at_most -0", F("int[0..3]", "  property p: at_most -0 cli!Ok"), `component C for S { on cli?Go(n) { send cli!Ok } }`);
  /** refused by the typechecker with `code` */
  const typeRefused = (what: string, svc: string, comp: string, code: string) => {
    let got = "(accepted)";
    try { buildModel(parse(svc, "service"), parse(comp, "component")); } catch (e) { got = (e as { coded?: { code: string } }).coded?.code ?? (e as Error).message; }
    line(got === code, `${what}: refused by the typechecker with ${code} (${got})`);
  };
  typeRefused("F3 a timeline offset negated (comparison)", `type H = timeline ${F("int[0..3]")}`, `component C for S { var h: H  var b: bool = false  on cli?Go(n) { b = h >= now(H) + -n  send cli!Ok } }`, "type.timeline_offset_form");
  typeRefused("F3 a timeline offset negated (store)", `type H = timeline ${F("int[0..3]")}`, `component C for S { var h: H  on cli?Go(n) { h = now(H) - -1  send cli!Ok } }`, "type.timeline_offset_form");
  validated("F3 the offset written without the negation", `type H = timeline ${F("int[0..3]")}`, `component C for S { var h: H  var b: bool = false  on cli?Go(n) { h = now(H) + 1  b = h >= now(H) - n  send cli!Ok } }`);
  const broker = (port: string) => [
    `type K = opaque  type B = opaque  contract D { key m: K  message Job(b: B)  message Ack  message Nack  queue 1  protocol { initial R  R ? Job -> W  W ! Ack -> X  W ! Nack -> R } }
     service S { provides ${port}: D max 1  faults { redeliver on ${port}, dead_letter 3 on ${port} } }`,
    `component C for S { on ${port}[m]?Job(b) { send ${port}[m]!Ack } }`] as const;
  for (const port of ["__proto__", "loc", "portByName"]) typeRefused(`F4 a port named ${port}`, ...broker(port), "type.reserved_name");
  validated("F4 a broker on a port named jobs", ...broker("jobs"));
  // R65 against a module whose service lost a broker entry. The typechecker no longer builds a broker keyed `loc` or
  // `__proto__`, so the service is set by hand here: the generator writes the entry, the module validates, and the
  // same module with the entry removed is refused by R65 (the old `plain` dropped every `loc` key and set `__proto__`
  // as a prototype, so it compared two services without the entry and accepted).
  {
    const p = load(...broker("jobs"))!;
    const entry = p.service.broker!.jobs;
    for (const key of ["jobs", "loc", "__proto__", "portByName"]) {
      const b = Object.create(null) as NonNullable<RService["broker"]>;
      Object.defineProperty(b, key, { value: entry, enumerable: true, writable: true, configurable: true });
      const service = { ...p.service, broker: b };
      const code = generateTs(service, p.component);
      const data = /export const service = (.*) as const;/.exec(code)![1];
      const kept = data.includes(`"broker":{${JSON.stringify(key)}:{`);
      const ok = findingsText(validateModule(service, p.component, code).findings);
      const lost = code.replace(/"broker":\{.*?\}\}/, `"broker":{}`);
      const f = findingsText(validateModule(service, p.component, lost).findings);
      // a `__proto__` key is written, and the validator reads no record with that key as data (V3): R65 refuses both
      const wantOk = key === "__proto__" ? ok.startsWith("R65") : ok === "";
      line(kept && lost !== code && wantOk && f.startsWith("R65"), `F4 a broker entry keyed ${key}: written in the module (${kept}), the module ${key === "__proto__" ? "refused by R65" : "validated"} (${ok.split("\n")[0] || "no finding"}), and with the entry removed refused by R65 (${f.split("\n")[0]})`);
    }
  }
}

console.log(`  rules and branches the programs reached: ${rules.size}`);
console.log(`\npo17-o7: ${passes} passed, ${failures} failed; ~${((performance.now() - t0) / 1000).toFixed(1)} s`);
process.exitCode = failures ? 1 : 0;
