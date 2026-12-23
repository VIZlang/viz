// PO17 (docs/design/po17-proof.md, G1 and G4): the programs of the gates. The corpus (the examples' components, the
// conformance cases, the exactness cases), the gate's own programs, written for rule coverage (G4: each makes a choice
// of the generator depend on a bound, a branch of a side condition or a type that the corpus and the random programs
// do not reach), and the random programs of the six differential generators at fixed seeds.
// Used by test/po17-validate.ts (the validator, M4) and test/po17-gates.ts (the gates G1 to G4, M5).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "../src/lang/parser.js";
import { buildModel, type RComponent, type RService } from "../src/lang/typecheck.js";
import { generate } from "./differential/generate.js";
import { generateCollections } from "./differential/generate-collections.js";
import { generateInts } from "./differential/generate-ints.js";
import { generateKeyed } from "./differential/generate-keyed.js";
import { generateTimed } from "./differential/generate-timed.js";
import { generateEntryTime } from "./differential/generate-entry-time.js";

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = path.resolve(pkgDir, "../..");
const read = (p: string) => fs.readFileSync(p, "utf8");

export interface Program { name: string; svc: string; comp: string; service: RService; component: RComponent }
export const loadProgram = (name: string, svc: string, comp: string): Program => {
  const m = buildModel(parse(svc, "service"), parse(comp, "component"));
  if (!m.component) throw new Error(`${name}: no component`);
  return { name, svc, comp, service: m.service, component: m.component };
};

/** The corpus: every component of the examples, the conformance cases, the exactness cases. */
export function corpusPrograms(): Program[] {
  const out: Program[] = [];
  for (const d of fs.readdirSync(path.join(root, "examples")).sort()) {
    const dir = path.join(root, "examples", d);
    if (!fs.existsSync(path.join(dir, "service.viz"))) continue;
    for (const f of fs.readdirSync(dir).sort()) if (f.endsWith(".viz") && f !== "service.viz") out.push(loadProgram(`examples/${d}/${f}`, read(path.join(dir, "service.viz")), read(path.join(dir, f))));
  }
  const cases = path.join(root, "test", "conformance", "cases");
  for (const d of fs.readdirSync(cases).sort()) out.push(loadProgram(`cases/${d}`, read(path.join(cases, d, "service.viz")), read(path.join(cases, d, "component.viz"))));
  const exact = path.join(root, "test", "exactness");
  for (const d of fs.readdirSync(exact).sort()) {
    if (fs.existsSync(path.join(exact, d, "service.viz"))) out.push(loadProgram(`exactness/${d}`, read(path.join(exact, d, "service.viz")), read(path.join(exact, d, "component.viz"))));
  }
  return out;
}

const MAX = "9007199254740991";
const F = "contract F { message Go(n: int[0..3])  message Ok  queue 1  protocol { initial I  I ? Go -> W  W ! Ok -> I } }";
const S = `${F} service S { provides cli: F }`;
/** The gate's own programs (G4). Each reaches a rule, a branch of a bound (R30 to R33) or of a side condition at a
 *  point where the generator's choice depends on it: an expression whose exact bound touches 2^53 - 1 on one side,
 *  so that a bound shrunk on that side (a mutation, G2) makes the generator write plain arithmetic that the validator
 *  refuses. The first three are the prototype's (po17-proof.md 3.4). */
export function gatePrograms(): Program[] {
  const own = (name: string, svc: string, comp: string) => loadProgram(`own/${name}`, svc, comp);
  return [
    own("product-negative-end", S, `component C for S { var a: int[-${MAX}..0] = 0  var r: int[-${MAX}..0] = 0
      on cli?Go(n) { r = max(a * n, -${MAX})  send cli!Ok } }`),
    own("product-corners", S, `component C for S { var a: int[-100000000..-1] = -1  var b: int[1..100000000] = 1  var r: int[-100..-1] = -1
      on cli?Go(n) { r = max(a * b, -100)  send cli!Ok } }`),
    own("sum-capacity", S, `component C for S { var m: map int[0..3] -> { x: int[0..4503599627370496] } max 4  var r: int[0..1] = 0
      on cli?Go(n) { if (sum k in m: m[k].x) + 1 > 4503599627370497 { r = 1 }  send cli!Ok } }`),
    own("instant-fields", `${F} service S { provides cli: F  time { timer lag 1ms } }`, `component C for S { var m: map int[0..3] -> { a: time, b: time } max 2  var r: int[0..1] = 0
      on cli?Go(n) { m[n] = { a: now, b: now + 1ms }  if m[n].a < m[n].b { r = 1 }  send cli!Ok } }`),
    own("negation-wide", `${F} service S { provides cli: F  external f(a: int[-${MAX}..${MAX}]): bool }`, `component C for S { var a: int[0..${MAX}] = 0  var r: int[-${MAX}..0] = 0
      on cli?Go(n) { r = -(a * n)  if f(a * n - a) { r = 0 }  send cli!Ok } }`),
    own("per-timers", "type Q = opaque  contract F { key k: Q  message Go(n: int[0..3])  message Ok  queue 1  protocol { initial I  I ? Go -> W  W ! Ok -> I } } service S { provides cli: F  time { timer lag 1ms } }",
      "component C for S per q: Q { var w: Q  timer T  on cli?Go(n) { w = q  start T after 5ms  send cli!Ok }  on T { cancel T } }"),
    // PO17 M5 (G4): each branch of the bounds (R30 to R33) at an edge. Every comparison's left side has an exact bound
    // that passes 2^53 - 1 on one side only by the last operation, so the bound of the inner expression shrunk on that
    // side (the mutations r30-* to r33-*) makes the generator write a plain form the validator refuses; and the two
    // branches of SC-F1 where the node is safe but an operand is not
    own("bound-edges", S, `component C for S {
      var x: int[0..${MAX}] = 0  var y: int[-${MAX}..0] = 0  var w: int[1..${MAX}] = 1  var z: int[0..0] = 0  var neg: int[-1..-1] = -1
      var r: int[-${MAX}..${MAX}] = 0  var b: bool = false
      var m: map int[0..${MAX}] -> { a: int[0..${MAX}] } max 2  var s: set int[0..3] max 3
      on cli?Go(n) {
        b = x + n > 0  b = y - n < 0  b = x / w - 1 < 0  b = x % w - 1 < 0
        b = -x - 1 < 0  b = abs(y) + 1 > 0  b = min(y, 0) - 1 < 0  b = max(x, 0) + 1 > 0  b = round_div(x, w, half_up) + z > 0
        b = size(s) + x > 0  b = (count k in m: m[k].a > 0) + x > 0  b = m[n].a + 1 > 0
        for k in m { b = k + n > 0 }
        b = (sum k in m: k) + 1 > 0
        r = (x + 1) + neg  r = (x + 1) * z
        send cli!Ok
      } }`),
    // item 9 (R69): a read of two parameters, whose places a mutation may swap, on a port with senders
    own("two-parameters", "type R = enum { A, B }  contract F { message Go(n: int[0..3])  message Ok  queue 1  protocol { initial I  I ? Go -> W  W ! Ok -> I }  read Sub(a: int[0..3], b: int[0..3]): int[-3..3] } service S { provides cli: F from R  allow { cli?Go by A  cli@Sub by any } }",
      "component C for S { var r: R = A  read Sub(a, b) = a - b  on cli?Go(n) from w { r = w  send cli!Ok } }"),
    // the branches of R38 (an instant field compared with none), R47 and R48 (none stored), R58 and R61 (at now)
    own("none-and-now", `type Height = timeline back 2 max 1 ${F} service S { provides cli: F  time { timer lag 1ms } }`, `component C for S {
      var t: time  var h: Height  var m: map int[0..3] -> { a: time, t: timer } max 2  var r: int[0..1] = 0  timer T
      on cli?Go(n) { t = none  h = none  m[n] = { a: none }  if m[n].a == none { r = 1 }  start T at now  start m[n].t at now  send cli!Ok }
      on T { }
      on m[k].t { } }`),
  ];
}

/** The six differential generators (test/differential), as G1 runs them. */
export const RANDOM: [string, (seed: number) => { service: string; component: string }][] = [
  ["generate", generate], ["generate-collections", generateCollections], ["generate-ints", generateInts],
  ["generate-keyed", generateKeyed], ["generate-timed", generateTimed], ["generate-entry-time", generateEntryTime],
];
/** The random programs of seeds 1 to `seeds` of each generator. A seed whose program does not typecheck is the
 *  generator's to skip (the differential tests skip it too); the count of each is returned so a gate can see it. */
export function randomPrograms(seeds: number): { programs: Program[]; skipped: string[] } {
  const programs: Program[] = [], skipped: string[] = [];
  for (const [name, gen] of RANDOM) {
    for (let seed = 1; seed <= seeds; seed++) {
      try { const g = gen(seed); programs.push(loadProgram(`${name} seed ${seed}`, g.service, g.component)); } catch { skipped.push(`${name} seed ${seed}`); }
    }
  }
  return { programs, skipped };
}
