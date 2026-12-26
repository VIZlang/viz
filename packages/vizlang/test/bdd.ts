// The diagrams of engine E4 (src/check/bdd.ts), whose cache forgets: against the implementation before it, which forgot nothing
// (bdd-reference.ts), every operation must give the same number and meet the limit at the same node, whatever the size
// of the cache; and against truth tables, which know nothing of diagrams, the function it names. Then what E4 needs
// of it after an error (no memory, a full stack), the stack the deepest program takes, whole checks with a tiny cache,
// and mutations, each of which must fail the check written beside it.
//   tsx test/bdd.ts
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Bdd, BddLimit } from "../src/check/bdd.js";
import { check } from "../src/check/oracle.js";
import { ReferenceBdd } from "./bdd-reference.js";
import { generateClock } from "./differential/generate-clock.js";
import { generateDates } from "./differential/generate-dates.js";
import { generateInts } from "./differential/generate-ints.js";
import { generateOpaque } from "./differential/generate-opaque.js";
import { rng } from "./differential/generate-timed.js";
import { type Mutation, eachMutant } from "./mutant.js";

/** the deepest program of test/e4.ts: 64 places of 30 bits, 3,840 variables */
const deep = (f: typeof check): { result: string } => f(`
type Big = int[0..1000000000]
contract Front {
  message Set(n: Big)
  message Ok
  queue 1
  protocol { initial I  I ? Set -> W  W ! Ok -> I }
}
service S { provides cli: Front }
`, `component C for S {
${Array.from({ length: 62 }, (_, i) => `  var v${i}: Big = 0\n`).join("")}  on cli?Set(n) { v61 = n  send cli!Ok }
}`, { engine: "bdd" });
/** larger frames: a function between two levels of relprod, whose recursion takes the most stack in the deepest program */
const LARGER: Mutation = { name: "relprod calls itself through another function", file: "check/bdd.ts",
  from: "r = this.rel(this.at0(f, v), this.at0(g, v));", to: "r = ((): Node => this.rel(this.at0(f, v), this.at0(g, v)))();" };
/** A process of its own, with a stack of the size asked for: `--deep` checks the deepest program, `--deep larger` with LARGER. It tells the options that it has itself, since a program between (the command line of tsx is one) may not pass them on. */
const DEEP = process.argv.indexOf("--deep");
if (DEEP >= 0) {
  const tell = (f: typeof check): void => console.log(JSON.stringify({ stack: process.execArgv.filter((x) => x.startsWith("--stack-size=")).join(" "), result: deep(f).result }));
  if (process.argv[DEEP + 1] !== "larger") tell(check); else await eachMutant([LARGER], (_, mutated) => tell(mutated), true);
  process.exit(0);
}
/** what the deepest program gives with `kb` KB of stack; a process that has another stack, or tells nothing, throws */
function deepWith(kb: number, larger = false): string {
  const r = spawnSync(process.execPath, [`--stack-size=${kb}`, "--import", import.meta.resolve("tsx"), fileURLToPath(import.meta.url), "--deep", ...(larger ? ["larger"] : [])], { encoding: "utf8" });
  let told: { stack?: string; result?: string } = {};
  try { told = JSON.parse(r.stdout) as typeof told; } catch { /* told below */ }
  if (told.stack !== `--stack-size=${kb}` || told.result === undefined) throw new Error(`the process of the deepest program was to have ${kb} KB of stack: it has '${told.stack ?? ""}', exit ${r.status}, ${r.stderr.slice(0, 300)}`);
  return told.result;
}

let failures = 0, passes = 0;
const line = (ok: boolean, what: string) => { if (ok) passes++; else failures++; console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`); };

type Manager = Pick<Bdd, "size" | "clearMemo" | "varOf" | "lo" | "hi" | "v" | "ite" | "exists" | "relprod" | "rename" | "restrict">;
type Make = (limit?: number, cache?: number) => Manager;
const real: Make = (limit, cache) => new Bdd(limit, cache);

/** The truth table of a node over variables 0..n-1: bit i is its value where variable k is bit k of i. */
function tables(b: Manager, n: number): (x: number) => bigint {
  const all = (1n << BigInt(2 ** n)) - 1n, known = new Map<number, bigint>([[0, 0n], [1, all]]);
  const t = (x: number): bigint => {
    let r = known.get(x);
    if (r === undefined) { const v = variable(b.varOf(x), n); known.set(x, r = (v & t(b.hi(x))) | (all & ~v & t(b.lo(x)))); }
    return r;
  };
  return t;
}
const variables = new Map<string, bigint>();
function variable(k: number, n: number): bigint {
  const key = `${k},${n}`;
  let r = variables.get(key);
  if (r === undefined) { r = 0n; for (let i = 0; i < 2 ** n; i++) if ((i >> k) & 1) r |= 1n << BigInt(i); variables.set(key, r); }
  return r;
}
/** the table where variable k is `to`, whatever it is */
const fixed = (t: bigint, k: number, to: boolean, n: number): bigint => {
  const v = variable(k, n), by = BigInt(2 ** k), side = to ? t & v : t & ~v;
  return side | (to ? side >> by : side << by);
};
/** the table of a function that does not use the last variable, with each variable one later */
const later = (t: bigint, n: number): bigint => {
  let r = 0n;
  for (let i = 0; i < 2 ** n; i++) if ((t >> BigInt(i >> 1)) & 1n) r |= 1n << BigInt(i);
  return r;
};

/** One random run: the same operations on the manager and on the reference, over variables 0..n-1 (even ones "now", odd ones "next",
 *  as in E4). What is wrong, or null. With `limit`, both must stop at the same operation, and go on after it. */
function wrong(make: Make, seed: number, n: number, ops: number, o: { cache?: number; limit?: number; tables?: boolean; least?: number } = {}): string | null {
  const rnd = rng(seed), int = (k: number) => Math.floor(rnd() * k);
  const b = make(o.limit, o.cache), ref = new ReferenceBdd(o.limit), t = tables(b, n);
  const xs: number[] = [0, 1];
  let fix = new Map<number, boolean>(), sets = 0, stops = 0;
  // q: what "c" and "s" stand for, changed only with clearMemo
  let parity = 0;
  const q = (v: number) => v % 2 === parity;
  for (let i = 0; i < ops; i++) {
    // (recent results more often, so that the functions grow)
    const pick = () => xs[int(3) ? Math.max(0, xs.length - 1 - int(12)) : int(xs.length)];
    const f = pick(), g = pick(), h = pick(), k = int(n), kind = int(20);
    let what: string, op: (m: Manager) => number, want: (() => bigint) | null = null;
    if (kind < 5) { what = `variable ${k}`; op = (m) => m.v(k); want = () => variable(k, n); }
    else if (kind < 14) { what = `ite(${f}, ${g}, ${h})`; op = (m) => m.ite(f, g, h); want = () => (t(f) & t(g)) | (t(h) & ~t(f)); }
    else if (kind < 15) { what = `exists(${f})`; op = (m) => m.exists(f, q, "s"); want = () => gone(t(f)); }
    else if (kind < 17) { what = `relprod(${f}, ${g})`; op = (m) => m.relprod(f, g, q, "s"); want = () => gone(t(f) & t(g)); }
    // (the shift keeps the order; the last variable goes first, so that the names stay below n)
    else if (kind < 18) { what = `rename(${f})`; op = (m) => m.rename(m.restrict(f, new Map([[n - 1, false]]), "last"), (v) => v + 1, "s"); want = () => later(fixed(t(f), n - 1, false, n), n); }
    else if (kind < 19) { what = `restrict(${f})`; if (!sets || !int(3)) { fix = new Map([[k, !int(2)], [(k + 1) % n, !int(2)]]); sets++; } const now = fix, tag = sets; op = (m) => m.restrict(f, now, `${tag}`); want = () => [...now].reduce((x, [v, to]) => fixed(x, v, to, n), t(f)); }
    else { b.clearMemo(); ref.clearMemo(); parity = int(2); continue; }
    const got = [b, ref as Manager].map((m) => { try { return op(m); } catch (e) { if (e instanceof Error && e.constructor.name === "BddLimit") return `the limit ${(e as BddLimit).limit}`; throw e; } });
    if (got[0] !== got[1] || b.size !== ref.size) return `seed ${seed}, operation ${i}, ${what}: ${got[0]} with ${b.size} nodes; the reference: ${got[1]} with ${ref.size}`;
    if (typeof got[0] === "string") { stops++; continue; }
    if (o.tables && want && t(got[0]) !== want()) return `seed ${seed}, operation ${i}, ${what}: node ${got[0]} is another function`;
    xs.push(got[0]);
  }
  for (let x = 2; x < b.size; x++) if (b.varOf(x) !== ref.varOf(x) || b.lo(x) !== ref.lo(x) || b.hi(x) !== ref.hi(x)) return `seed ${seed}: node ${x} is another one`;
  if (o.least !== undefined && b.size < o.least) return `seed ${seed}: only ${b.size} nodes, which is no test of growth`;
  if (o.limit !== undefined && !stops && o.least === undefined && b.size > o.limit) return `seed ${seed}: ${b.size} nodes, over the limit ${o.limit}`;
  return null;
  function gone(x: bigint): bigint { for (let v = 0; v < n; v++) if (q(v)) x = fixed(x, v, false, n) | fixed(x, v, true, n); return x; }
}
const firstOf = <T>(xs: readonly T[], f: (x: T) => string | null): string | null => { for (const x of xs) { const w = f(x); if (w) return w; } return null; };
const upTo = (n: number, from = 1): number[] => Array.from({ length: n }, (_, i) => from + i);

/** The errors E4 goes on after. `Int32Array` fails on its k-th use while a manager grows, and a stack is full at some depth. */
function afterErrors(make: Make): string | null {
  const Real = globalThis.Int32Array;
  for (const k of upTo(6)) {
    const b = make(), ref = new ReferenceBdd();
    let left = -1, threw = 0;
    globalThis.Int32Array = new Proxy(Real, { construct(c, args) { if (left > 0 && --left === 0) { threw++; throw new RangeError("Array buffer allocation failed"); } return Reflect.construct(c, args) as object; } });
    try {
      // sums of three variables far apart: thousands of nodes
      const rnd = rng(k), xs = [0, 1];
      left = k;
      for (let i = 0; i < 1500; i++) {
        const p = () => xs[Math.max(0, xs.length - 1 - Math.floor(rnd() * 30))], f = p(), g = p(), h = p(), v = Math.floor(rnd() * 40);
        const op = i % 3 ? (m: Manager) => m.ite(f, g, h) : (m: Manager) => m.v(v);
        let r: number;
        try { r = op(b); } catch (e) { if (!(e instanceof RangeError)) throw e; left = -1; r = op(b); }
        if (r !== op(ref)) return `after an allocation that failed (number ${k}), operation ${i} gives ${r}`;
        xs.push(r);
        if (b.size > 5000) break;
      }
      if (b.size !== ref.size) return `after an allocation that failed (number ${k}): ${b.size} nodes, and the reference ${ref.size}`;
      if (b.size <= 2048 || (k <= 5 && !threw)) return `allocation ${k}: ${b.size} nodes, ${threw} failures: no test of growth`;
    } finally { globalThis.Int32Array = Real; }
  }
  // a chain as deep as the stack takes, and the operation again from less and less of it left
  const b = make(), deepest = 60_000;
  let chain = 1;
  for (let v = deepest; v >= 0; v--) chain = b.ite(b.v(v), chain, 0);
  let full = 0;
  for (const top of [0, 7000, 14_000, 21_000, 28_000]) {
    // (the operands of each start lower, so what is left undone is at other nodes)
    let x = chain;
    for (let i = 0; i < top; i++) x = b.hi(x);
    try { b.rename(x, (v) => v + 1, "up"); } catch (e) { if (!(e instanceof RangeError)) throw e; full++; }
  }
  if (!full) return `a chain of ${deepest} variables does not fill the stack: no test of it`;
  const seen = new Set<string>();
  for (let x = 2; x < b.size; x++) {
    const key = `${b.varOf(x)},${b.lo(x)},${b.hi(x)}`;
    if (seen.has(key) || b.lo(x) === b.hi(x) || b.lo(x) >= x || b.hi(x) >= x) return `after a full stack, node ${x} (${key}) is there twice or is none`;
    seen.add(key);
  }
  let low = chain;
  for (let i = 0; i <= deepest - 200; i++) low = b.hi(low);
  const up = b.rename(low, (v) => v + 1, "up");
  let want = 1;
  for (let v = deepest; v > deepest - 200; v--) want = b.ite(b.v(v + 1), want, 0);
  return up === want ? null : `after a full stack, a rename gives ${up}, not ${want}`;
}

const GATES = {
  "truth tables": (make: Make) => firstOf(upTo(30), (s) => wrong(make, s, 6, 300, { tables: true })),
  "a tiny cache": (make: Make) => firstOf(upTo(10), (s) => firstOf([1, 2, 16], (cache) => wrong(make, s, 6, 300, { tables: true, cache }))),
  growth: (make: Make) => firstOf(upTo(4), (s) => firstOf([undefined, 64], (cache) => wrong(make, s, 14, 900, { cache, least: 4500 }))),
  "the limit": (make: Make) => firstOf([...upTo(60, 2), 1023, 1024, 1025, 2047, 2048, 2049], (limit) => limit > 100 ? wrong(make, 1, 14, 500, { limit, least: limit }) : wrong(make, limit, 6, 120, { limit, tables: true })),
  // (as many as 64 places of 32 bits have: nodes that differ in their variable alone)
  "many variables": (make: Make) => { const b = make(), ref = new ReferenceBdd(); return firstOf(upTo(4096, 0), (v) => { const r = b.v(v); return r === ref.v(v) ? null : `variable ${v} is node ${r}`; }); },
  "after an error": afterErrors,
} as const;
type Gate = keyof typeof GATES;

console.log("[against the implementation before it, and truth tables]");
for (const [name, bad] of Object.entries(GATES)) { const w = bad(real); line(!w, w ? `${name}: ${w}` : `${name}: the same nodes, with the same numbers`); }

console.log("[the stack of the deepest program]");
{
  // The least that proves it: 640 KB on Windows (Node 20) and 685 on Linux (Node 22), where the implementation before took 836 and
  // 881. So that one would fail here, and so must LARGER; and with too little stack for any the program is not proved, which
  // shows that the size asked for is the size the process has. The other operations need less here: larger frames of `ite` alone
  // would not show.
  const KB = 800, LITTLE = 400, enough = deepWith(KB), little = deepWith(LITTLE), larger = deepWith(KB, true);
  line(enough === "proved", `64 places of 30 bits with ${KB} KB of stack: ${enough}`);
  line(little === "inconclusive", `with ${LITTLE} KB: ${little}`);
  line(larger === "inconclusive", `mutation "${LARGER.name}", with ${KB} KB: ${larger}`);
}

console.log("[whole checks with a cache of 16 entries]");
const corpus = upTo(25).flatMap((s) => [generateInts(s, false), generateOpaque(s), generateDates(s), generateClock(s)]);
const results = (f: typeof check) => corpus.map((p) => JSON.stringify(f(p.service, p.component, { engine: "bdd" })));
{
  const was = results(check);
  await eachMutant([{ name: "a cache of 16 entries", file: "check/bdd.ts", from: "const MAX_CACHE = 1 << 18;", to: "const MAX_CACHE = 1 << 4;" }], (_, tiny) => { // (no mutation: it must change nothing)
    const now = results(tiny), k = now.findIndex((r, i) => r !== was[i]);
    line(k < 0, k < 0 ? `${was.length} random programs: the same results, byte for byte` : `program ${k}: ${now[k]!.slice(0, 200)}, not ${was[k]!.slice(0, 200)}`);
  }, true);
}

console.log("[mutations: each fails the check beside it]");
const MUTATIONS: (Mutation & { by: Gate })[] = ([
  ["the unique table does not compare the variable", "this.vars[n] === v && this.los[n] === lo", "this.los[n] === lo", "many variables"],
  ["the unique table does not compare the high side", " && this.his[n] === hi) return s;", ") return s;", "truth tables"],
  ["a hit that does not compare the first operand", "m[i] === a && m[i + 1] === b", "m[i] !== 0 && m[i + 1] === b", "a tiny cache"],
  ["a hit that does not compare the second operand", " && m[i + 1] === b", "", "a tiny cache"],
  ["a hit that does not compare the third operand or the tag", " && m[i + 2] === c", "", "a tiny cache"],
  ["two operations with one key", "RENAME = 3 << 27", "RENAME = 1 << 27", "truth tables"],
  ["a node written to its slot of before the growth", "this.grow(); s = this.slot(v, lo, hi); }", "this.grow(); }", "growth"],
  ["the nodes not put again in the wider table", "const t = new Int32Array(2 * room), mask = t.length - 1;", "const t = new Int32Array(2 * room), mask = room - 1;", "growth"],
  ["an entry moved without its third operand", "m[j + 2] = old[i + 2];", "m[j + 2] = 0;", "growth"],
  ["the room told before there is any", "    const room = 2 * this.room;\n", "    const room = 2 * this.room; this.room = room;\n", "after an error"],
  ["the constant conditions exchanged", "    if (f === 1) return g;\n    if (f === 0) return h;", "    if (f === 0) return g;\n    if (f === 1) return h;", "truth tables"],
  ["ite(f, 0, 1) taken for f", "if (g === 1 && h === 0) return f;", "if (g + h === 1) return f;", "truth tables"],
  ["one node more than the limit", "if (this.count >= this.limit)", "if (this.count > this.limit)", "the limit"],
  ["one node less than the limit", "if (this.count >= this.limit)", "if (this.count >= this.limit - 1)", "the limit"],
  ["the limit met by a node that exists", "    if (n !== 0) return n;\n    if (this.count >= this.limit) throw new BddLimit(this.limit);", "    if (this.count >= this.limit) throw new BddLimit(this.limit);\n    if (n !== 0) return n;", "the limit"],
  ["clearMemo keeps the tags", "clearMemo(): void { this.tags.clear(); }", "clearMemo(): void { }", "truth tables"],
  ["a tag's number used again", "clearMemo(): void { this.tags.clear(); }", "clearMemo(): void { this.tags.clear(); this.tagged = 0; }", "truth tables"],
  ["relprod stops at a true low side of any variable", "if (r === 1 && this.q(v))", "if (r === 1)", "truth tables"],
  ["exists keeps the variables", "return this.q(v) ? this.or(lo, hi) : this.mk(v, lo, hi);", "return this.mk(v, lo, hi);", "truth tables"],
] as const).map(([name, from, to, by]) => ({ name, file: "check/bdd.ts", from, to, by }));
await eachMutant(MUTATIONS, async (m, _, load) => {
  const { Bdd: Mutant } = (await load("check/bdd.ts")) as { Bdd: typeof Bdd }, by = (m as (typeof MUTATIONS)[number]).by;
  // (a mutant may never end or fill the stack: an error of its own is found too)
  let w: string | null;
  try { w = GATES[by]((limit, cache) => new Mutant(limit, cache)); } catch (e) { w = `${(e as Error).name}: ${(e as Error).message}`; }
  line(w !== null, `mutation "${m.name}" fails ${by}: ${w ?? "NOT FOUND"}`);
}, false, false, "check");

console.log("");
if (failures) { console.log(`${failures} of ${failures + passes} checks FAILED`); process.exit(1); }
console.log(`all ${passes} checks passed`);
