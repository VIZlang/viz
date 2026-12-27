// The diagrams of engine E4 (src/check/bdd.ts), against the implementation before it (bdd-reference.ts): every operation must give the same
// number in the same steps, and meet both limits (of nodes and of results) at the same place, with a bounded work inside the tables; and against truth tables,
// which know nothing of diagrams, the function it names. Then what E4 needs of it after an error (no memory, a full stack), the
// stack that it takes, and mutations, each of which must fail the check written beside it.
//   tsx test/bdd.ts
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Bdd, BddLimit } from "../src/check/bdd.js";
import { check } from "../src/check/oracle.js";
import { ReferenceBdd } from "./bdd-reference.js";
import { rng } from "./differential/generate-timed.js";
import { type Mutation, eachMutant } from "./mutant.js";

type Side = "low" | "high";
/** 64 places of 30 bits, 3,840 variables. "low": the deepest program of test/e4.ts; its integers start at 0, and the diagrams are
 *  chains by their low sides. "high": they start with every bit at 1, and the chains are by the high sides. */
const deep = (f: typeof check, side: Side): { result: string } => f(`
type Big = int[0..${side === "low" ? 1_000_000_000 : 2 ** 30 - 1}]
contract Front {
  message Set(n: Big)
  message Ok
  queue 1
  protocol { initial I  I ? Set -> W  W ! Ok -> I }
}
service S { provides cli: Front }
`, `component C for S {
${Array.from({ length: 62 }, (_, i) => `  var v${i}: Big = ${side === "low" ? 0 : 2 ** 30 - 1}\n`).join("")}  on cli?Set(n) { v61 = n  send cli!Ok }
}`, { engine: "bdd" });
/** larger frames: a function between two levels of relprod, whose recursion takes the most stack in both programs, on the side of each */
const LARGER: Record<Side, Mutation> = {
  low: { name: "relprod goes to its low side through another function", file: "check/bdd.ts",
    from: "r = this.rel(this.at0(f, v), this.at0(g, v));", to: "r = ((): Node => this.rel(this.at0(f, v), this.at0(g, v)))();" },
  high: { name: "relprod goes to its high side through another function", file: "check/bdd.ts",
    from: "r = this.join(v, r, this.rel(this.at1(f, v), this.at1(g, v)));", to: "r = this.join(v, r, ((): Node => this.rel(this.at1(f, v), this.at1(g, v)))());" },
};
/** A process of its own, with a stack of the size asked for: `--deep SIDE` checks that program, `--deep SIDE larger` with its LARGER. It tells the options that it has itself, since a program between (the command line of tsx is one) may not pass them on. */
const DEEP = process.argv.indexOf("--deep");
if (DEEP >= 0) {
  const side = process.argv[DEEP + 1] as Side;
  const tell = (f: typeof check): void => console.log(JSON.stringify({ stack: process.execArgv.filter((x) => x.startsWith("--stack-size=")).join(" "), result: deep(f, side).result }));
  if (process.argv[DEEP + 2] !== "larger") tell(check); else await eachMutant([LARGER[side]], (_, mutated) => tell(mutated), true);
  process.exit(0);
}
/** what a deep program gives with `kb` KB of stack; a process that has another stack, or tells nothing, throws */
function deepWith(kb: number, side: Side, larger = false): string {
  const r = spawnSync(process.execPath, [`--stack-size=${kb}`, "--import", import.meta.resolve("tsx"), fileURLToPath(import.meta.url), "--deep", side, ...(larger ? ["larger"] : [])], { encoding: "utf8" });
  let told: { stack?: string; result?: string } = {};
  try { told = JSON.parse(r.stdout) as typeof told; } catch { /* told below */ }
  if (told.stack !== `--stack-size=${kb}` || told.result === undefined) throw new Error(`the process of the deep program was to have ${kb} KB of stack: it has '${told.stack ?? ""}', exit ${r.status}, ${r.stderr.slice(0, 300)}`);
  return told.result;
}

let failures = 0, passes = 0;
const line = (ok: boolean, what: string) => { if (ok) passes++; else failures++; console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`); };

type Manager = Pick<Bdd, "size" | "clearMemo" | "varOf" | "lo" | "hi" | "v" | "ite" | "exists" | "relprod" | "rename" | "restrict">;
type Make = (limit?: number, results?: number) => Manager;
const real: Make = (limit, results) => new Bdd(limit, results);
/** the results a manager keeps at the moment: one for each step taken since the last `clearMemo` */
const keptBy = (b: Manager | ReferenceBdd): number => (b instanceof ReferenceBdd ? b["memo"].size : (b as Bdd)["kept"]);
/** the reference with a memo that is full at `most` entries, as a Map is at 2^24 */
function reference(limit?: number, most = Infinity): ReferenceBdd {
  const ref = new ReferenceBdd(limit), set = ref["memo"].set.bind(ref["memo"]);
  ref["memo"].set = (k, v) => { if (ref["memo"].size >= most) throw new RangeError("Map maximum size exceeded"); return set(k, v); };
  return ref;
}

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
function wrong(make: Make, seed: number, n: number, ops: number, o: { results?: number; limit?: number; tables?: boolean; least?: number } = {}): string | null {
  const rnd = rng(seed), int = (k: number) => Math.floor(rnd() * k);
  const b = make(o.limit, o.results), ref = reference(o.limit, o.results), t = tables(b, n);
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
    const got = [b, ref as Manager].map((m) => { try { return op(m); } catch (e) { if (e instanceof Error && e.constructor.name === "BddLimit") return `the limit ${(e as BddLimit).limit}`; if (e instanceof RangeError && /^Map/.test(e.message)) return e.message; throw e; } });
    if (got[0] !== got[1] || b.size !== ref.size || keptBy(b) !== keptBy(ref)) return `seed ${seed}, operation ${i}, ${what}: ${got[0]} with ${b.size} nodes and ${keptBy(b)} results; the reference: ${got[1]} with ${ref.size} and ${keptBy(ref)}`;
    if (typeof got[0] === "string") { stops++; continue; }
    if (o.tables && want && t(got[0]) !== want()) return `seed ${seed}, operation ${i}, ${what}: node ${got[0]} is another function`;
    xs.push(got[0]);
  }
  for (let x = 2; x < b.size; x++) if (b.varOf(x) !== ref.varOf(x) || b.lo(x) !== ref.lo(x) || b.hi(x) !== ref.hi(x)) return `seed ${seed}: node ${x} is another one`;
  if (o.least !== undefined && b.size < o.least) return `seed ${seed}: only ${b.size} nodes, which is no test of growth`;
  if (o.results !== undefined && !stops) return `seed ${seed}: the bound of ${o.results} results is not met: no test of it`;
  if (o.limit !== undefined && !stops && o.least === undefined && b.size > o.limit) return `seed ${seed}: ${b.size} nodes, over the limit ${o.limit}`;
  return null;
  function gone(x: bigint): bigint { for (let v = 0; v < n; v++) if (q(v)) x = fixed(x, v, false, n) | fixed(x, v, true, n); return x; }
}
const firstOf = <T>(xs: readonly T[], f: (x: T) => string | null): string | null => { for (const x of xs) { const w = f(x); if (w) return w; } return null; };
const upTo = (n: number, from = 1): number[] => Array.from({ length: n }, (_, i) => from + i);

/** The errors E4 goes on after. `Int32Array` fails on its k-th use while a manager grows, and a stack is full at some depth. */
function afterErrors(make: Make): string | null {
  const Real = globalThis.Int32Array;
  for (const k of upTo(12)) {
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
      if (b.size <= 2048 || !threw) return `allocation ${k}: ${b.size} nodes, ${threw} failures: no test of growth`;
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

/** A full stack can throw at any call. The place where a real one ends cannot be put at a given call, so here the calls themselves
 *  throw: each method of the manager, and Math.imul, which `hash` calls. Each operation is tried with an error at its first
 *  call, at its second, and so on (in larger steps after the 60th) until it ends; the manager must then be as the
 *  reference, which had no error: the same number, the same nodes, the same results. */
function anyCall(make: Make): string | null {
  const imul = Math.imul;
  let left = Infinity, threw = 0, most = 0;
  const tick = (): void => { if (--left < 0) throw new RangeError("Maximum call stack size exceeded"); };
  try {
    Math.imul = (x, y) => { tick(); return imul(x, y); };
    for (const seed of upTo(3)) {
      const b = make(), ref = new ReferenceBdd(), rnd = rng(seed), int = (n: number) => Math.floor(rnd() * n), xs = [0, 1];
      const own = b as unknown as Record<string, (...a: unknown[]) => unknown>, methods = Object.getPrototypeOf(b) as object;
      for (const [name, d] of Object.entries(Object.getOwnPropertyDescriptors(methods))) {
        if (name === "constructor" || typeof d.value !== "function") continue;
        const f = d.value as (...a: unknown[]) => unknown;
        own[name] = function (this: unknown, ...a: unknown[]) { tick(); return f.apply(this, a); };
      }
      for (let i = 0; i < 260; i++) {
        const pick = () => xs[int(3) ? Math.max(0, xs.length - 1 - int(12)) : int(xs.length)]!;
        const f = pick(), g = pick(), h = pick(), v = int(14), kind = int(10), q = (y: number) => y % 3 === 0;
        const op = (m: Manager | ReferenceBdd): number => kind < 3 ? m.v(v) : kind < 7 ? m.ite(f, g, h) : kind < 8 ? m.relprod(f, g, q, "q") : kind < 9 ? m.exists(f, q, "q") : m.restrict(f, new Map([[1, true]]), "r");
        let got: number | null = null;
        for (let n = 0; got === null; n += n < 60 ? 1 : n >> 2) {
          left = n;
          try { got = op(b); } catch (e) { if (!(e instanceof RangeError)) throw e; threw++; } finally { left = Infinity; }
        }
        const want = op(ref);
        if (got !== want || b.size !== ref.size || keptBy(b) !== keptBy(ref)) return `seed ${seed}, operation ${i}, tried again after an error at its calls: ${got} with ${b.size} nodes and ${keptBy(b)} results; the reference: ${want} with ${ref.size} and ${keptBy(ref)}`;
        xs.push(got);
      }
      for (let x = 2; x < b.size; x++) if (b.varOf(x) !== ref.varOf(x) || b.lo(x) !== ref.lo(x) || b.hi(x) !== ref.hi(x)) return `seed ${seed}: node ${x} is not that of the reference`;
      most = Math.max(most, b.size);
    }
  } finally { Math.imul = imul; }
  return threw > 5000 && most > 1024 ? null : `${threw} errors and ${most} nodes, too few to grow: no test of it`;
}

const WEIGHTS = ((rnd) => upTo(32).map(() => Math.floor(rnd() * 2 ** 20)))(rng(7));
/** the function "the sum of 32 variables with these weights is `want` mod m" */
function sum(b: Manager | ReferenceBdd, m: number, want: number): number {
  let next: number[] = upTo(m, 0).map((x) => (x === want ? 1 : 0));
  for (let v = WEIGHTS.length - 1; v >= 0; v--) { const x = b.v(v); next = next.map((_, k) => b.ite(x, next[(k + WEIGHTS[v]!) % m]!, next[k]!)); }
  return next[0]!;
}

/** f: a sum of 32 variables with weights is 0 mod 60; g: it is 1 mod 58. The two have 2,000 nodes, their conjunction none (the sum is even
 *  and odd), and it takes a step for each pair of residues at each variable. An operation that computes a result again
 *  does so at every level. It is stopped at the first step more than the reference takes. */
function steps(make: Make): string | null {
  const count = (b: Manager | ReferenceBdd, most: number): number => {
    const f = sum(b, 60, 0), g = sum(b, 58, 1);
    b.clearMemo();
    // (each step keeps its result, by `keep` here and `memo.set` there)
    let n = 0;
    const tell = (): void => { if (++n > most) throw new Error(`more than ${most} steps, those of the reference`); };
    if (b instanceof ReferenceBdd) { const m = b["memo"], set = m.set.bind(m); m.set = (k, v) => { tell(); return set(k, v); }; }
    else { const own = b as unknown as { keep: (...a: number[]) => number }, keep = own.keep; own.keep = function (...a) { tell(); return keep.apply(this, a); }; }
    if (b.ite(f, g, 0) !== 0) throw new Error("the sum is even and odd");
    return n;
  };
  const want = count(new ReferenceBdd(), Infinity);
  if (want < 20_000) return `the reference takes ${want} steps only: no test of it`;
  try { const got = count(make(), want); return got === want ? null : `${got} steps, and the reference ${want}`; } catch (e) { return (e as Error).message; }
}

/** Edits that count the work inside the tables: the slots visited, by a search or to put an entry in a wider table, and the slots
 *  of every array made or cleared, whoever does it (a wider table, a copy, a new one). An entry of `memo` is four numbers, and
 *  so is a slot here. */
const COUNT: [string, string][] = [
  ["export class Bdd {\n", `const WORK = { visited: 0, written: 0 };
class Int32Array extends globalThis.Int32Array {
  constructor(...a) { super(...a); WORK.written += this.length / 4; }
  fill(...a) { WORK.written += this.length / 4; return super.fill(...a); }
}
export class Bdd {
  readonly work = WORK;
`],
  ["const t = this.unique, mask = t.length - 1;", "const t = this.unique, mask = t.length - 1; WORK.visited++;"],
  ["      s = (s + 1) & mask;\n    }", "      s = (s + 1) & mask; WORK.visited++;\n    }"],
  ["const m = this.memo, mask = m.length - 1;", "const m = this.memo, mask = m.length - 1; WORK.visited++;"],
  [" i = (i + 4) & mask;\n    return i;", " { i = (i + 4) & mask; WORK.visited++; }\n    return i;"],
  ["while (t[s] !== 0) s = (s + 1) & mask;", "while (t[s] !== 0) { s = (s + 1) & mask; WORK.visited++; }"],
  ["while (m[i] !== 0) i = (i + 4) & mask;", "while (m[i] !== 0) { i = (i + 4) & mask; WORK.visited++; }"],
];
const MOST_WORK = 8;
/** The work inside the tables, on a manager with COUNT, for each node made and each result kept: a program that takes the steps of the
 *  reference could still take a time that grows with their square. The run has one large operation, one function under
 *  many tags, and then many levels of a thousand results, each after a `clearMemo`. */
function work(make: Make): string | null {
  const b = make(), w = (b as unknown as { work?: { visited: number; written: number } }).work;
  if (!w) return "the work is not counted: no test of it";
  w.visited = w.written = 0;
  let before = 0;
  const clear = (): void => { before += keptBy(b); b.clearMemo(); };
  // (the counts are the same on every machine: at most 5.3 visited and 4.7 written, after any of the four parts)
  const over = (part: string): string | null => {
    const all = b.size + before + keptBy(b), visited = w.visited / all, written = w.written / all;
    return visited <= MOST_WORK && written <= MOST_WORK ? null : `${part}: ${visited.toFixed(1)} slots visited and ${written.toFixed(1)} written for each node and result, more than ${MOST_WORK}`;
  };
  const f = sum(b, 60, 0), g = sum(b, 58, 1), small = sum(b, 12, 0), other = sum(b, 10, 1);
  let bad = over("the functions");
  if (bad) return bad;
  clear();
  b.ite(f, g, 0);
  if ((bad = over("one large operation"))) return bad;
  for (const k of upTo(100)) b.exists(small, (v) => v % 32 === k % 32, `t${k}`);
  if ((bad = over("a hundred tags"))) return bad;
  for (const _ of upTo(100)) { clear(); b.ite(small, other, 0); }
  return over("a hundred levels");
}

const GATES = {
  "truth tables": (make: Make) => firstOf(upTo(30), (s) => wrong(make, s, 6, 300, { tables: true })),
  growth: (make: Make) => firstOf(upTo(4), (s) => wrong(make, s, 14, 900, { least: 4500 })),
  "the limit": (make: Make) => firstOf([...upTo(60, 2), 1023, 1024, 1025, 2047, 2048, 2049], (limit) => limit > 100 ? wrong(make, 1, 14, 500, { limit, least: limit }) : wrong(make, limit, 6, 120, { limit, tables: true })),
  "the bound of results": (make: Make) => firstOf([...upTo(12), 511, 512, 513, 1024], (results) => results > 100 ? wrong(make, 1, 14, 500, { results }) : wrong(make, results, 6, 120, { results, tables: true })),
  // (as many as 64 places of 32 bits have: nodes that differ in their variable alone)
  "many variables": (make: Make) => { const b = make(), ref = new ReferenceBdd(); return firstOf(upTo(4096, 0), (v) => { const r = b.v(v); return r === ref.v(v) ? null : `variable ${v} is node ${r}`; }); },
  steps,
  work,
  "after an error": afterErrors,
  "an error at any call": anyCall,
} as const;
type Gate = keyof typeof GATES;

console.log("[against the implementation before it, and truth tables]");
let counted = real;
await eachMutant([{ name: "the work counted", file: "check/bdd.ts", from: COUNT[0]![0], to: COUNT[0]![1], also: COUNT.slice(1) }], async (_, _check, load) => {
  const { Bdd: Counted } = (await load("check/bdd.ts")) as { Bdd: typeof Bdd };
  counted = (limit, results) => new Counted(limit, results);
}, false, false, "check");
for (const [name, bad] of Object.entries(GATES)) { const w = bad(name === "work" ? counted : real); line(!w, w ? `${name}: ${w}` : `${name}: ${name.includes("error") ? "what is left is whole" : name === "work" ? `at most ${MOST_WORK} slots visited, and written, for each node and result` : "as the implementation before"}`); }
line(new Bdd()["results"] === 2 ** 24, "the most results are those a Map holds");
await eachMutant([{ name: "room for 16 results", file: "check/bdd.ts", from: "MAX_RESULTS = 1 << 24", to: "MAX_RESULTS = 1 << 4" }], (_, mutated) => {
  const r = deep(mutated, "low") as { result: string; reason?: string };
  line(r.result === "inconclusive" && /^the integer sets are too deep for engine E4 \(Map maximum size exceeded\)/.test(r.reason ?? ""), `a check that meets their bound: ${r.result}, ${r.reason}`);
}, true);

console.log("[the stack of the deepest programs]");
{
  // The least that proves it: 640 KB on Windows (Node 20) and 685 on Linux (Node 22), where the implementation before took 836 and
  // 881. So that one would fail here, and so must LARGER; and with too little stack for any the program is not proved, which
  // shows that the size asked for is the size the process has. The other operations need less here: larger frames of `ite` alone
  // would not show.
  const KB = 800, LITTLE = 400;
  for (const side of ["low", "high"] as const) {
    const enough = deepWith(KB, side), little = deepWith(LITTLE, side), larger = deepWith(KB, side, true);
    line(enough === "proved", `64 places of 30 bits, chains by the ${side} side, with ${KB} KB of stack: ${enough}`);
    line(little === "inconclusive", `with ${LITTLE} KB: ${little}`);
    line(larger === "inconclusive", `mutation "${LARGER[side].name}", with ${KB} KB: ${larger}`);
  }
}

console.log("[mutations: each fails the check beside it]");
/** a table without a free slot would be searched for ever: a mutant that can come to it has the search end where it began */
const BOUND: [string, string][] = [
  ["      s = (s + 1) & mask;\n    }\n    return s;", "      s = (s + 1) & mask;\n      if (s === (hash(v, lo, hi) & mask)) throw new Error(\"no free slot for a node\");\n    }\n    return s;"],
  [" i = (i + 4) & mask;\n    return i;", " { i = (i + 4) & mask; if (i === ((hash(a, b, c) << 2) & mask)) throw new Error(\"no free slot for a result\"); }\n    return i;"],
];
const MUTATIONS: (Mutation & { by: Gate })[] = ([
  ["the unique table does not compare the variable", "this.vars[n] === v && this.los[n] === lo", "this.los[n] === lo", "many variables"],
  ["the unique table does not compare the high side", " && this.his[n] === hi) return s;", ") return s;", "truth tables"],
  ["a hit that does not compare the first operand", "(m[i] !== a || m[i + 1] !== b", "(m[i + 1] !== b", "truth tables"],
  ["a hit that does not compare the second operand", " || m[i + 1] !== b", "", "truth tables"],
  ["a hit that does not compare the third operand or the tag", " || m[i + 2] !== c)", ")", "truth tables"],
  ["two operations with one key", "RENAME = 2", "RENAME = 0", "truth tables"],
  ["a node written to its slot of before the growth", "this.grow(); s = this.slot(v, lo, hi); }", "this.grow(); }", "growth"],
  ["the nodes not put again in the wider table", "const t = new Int32Array(2 * room), mask = t.length - 1;", "const t = new Int32Array(2 * room), mask = room - 1;", "growth"],
  ["the old table of nodes kept", "    this.unique = t;\n", "", "growth"],
  ["the old table of results kept", "    this.memo = m;\n", "", "growth"],
  ["an entry moved without its third operand", "m[i + 2] = old[k + 2];", "m[i + 2] = 0;", "growth"],
  ["the results not put again in the wider table", "m = new Int32Array(2 * old.length), mask = m.length - 1;", "m = new Int32Array(2 * old.length), mask = old.length - 1;", "growth"],
  ["the table forgets when it is half full", "this.widen();", "{ this.memo.fill(0); this.kept = 0; }", "steps"],
  ["a result takes the place of another", "    let i = (hash(a, b, c) << 2) & mask;\n    while (m[i] !== 0 && (m[i] !== a || m[i + 1] !== b || m[i + 2] !== c)) i = (i + 4) & mask;\n    return i;", "    return (hash(a, b, c) << 2) & mask;", "truth tables"],
  ["the room told before there is any", "    const room = 2 * this.room;\n", "    const room = 2 * this.room; this.room = room;\n", "after an error"],
  ["a call between the count of a node and its numbers", "    const made = this.count++;\n", "    const made = this.count++; this.slot(v, lo, hi);\n", "an error at any call"],
  ["a call between the key of a result and the result", "m[i + 2] = c; m[i + 3] = r;", "m[i + 2] = c; this.entry(a, b, c); m[i + 3] = r;", "an error at any call"],
  ["a hash of the first number alone", "  return h ^ (h >>> 13);", "  return a;", "work"],
  ["a hash without the third number", " ^ Math.imul(c, 0xc2b2ae3d)", "", "work"],
  ["the table copied at each result past 512", "this.widen();", "this.widen(); else if (this.kept > 512) this.memo = this.memo.slice();", "work"],
  ["clearMemo leaves the wide table", "this.memo = new Int32Array(8 * FIRST); else this.memo.fill(0);", "this.memo = new Int32Array(this.memo.length); else this.memo.fill(0);", "work"],
  ["the constant conditions exchanged", "    if (f === 1) return g;\n    if (f === 0) return h;", "    if (f === 0) return g;\n    if (f === 1) return h;", "truth tables"],
  ["ite(f, 0, 1) taken for f", "if (g === 1 && h === 0) return f;", "if (g + h === 1) return f;", "truth tables"],
  ["one node more than the limit", "if (this.count >= this.limit)", "if (this.count > this.limit)", "the limit"],
  ["one node less than the limit", "if (this.count >= this.limit)", "if (this.count >= this.limit - 1)", "the limit"],
  ["the limit met by a node that exists", "    if (n !== 0) return n;\n    if (this.count >= this.limit) throw new BddLimit(this.limit);", "    if (this.count >= this.limit) throw new BddLimit(this.limit);\n    if (n !== 0) return n;", "the limit"],
  ["one result more than the bound", "if (this.kept >= this.results)", "if (this.kept > this.results)", "the bound of results"],
  ["one result less than the bound", "if (this.kept >= this.results)", "if (this.kept >= this.results - 1)", "the bound of results"],
  ["clearMemo keeps the results", "else this.memo.fill(0);\n    this.kept = 0;\n", "\n", "truth tables"],
  ["relprod stops at a true low side of any variable", "if (r === 1 && this.q(v))", "if (r === 1)", "truth tables"],
  ["exists keeps the variables", "return this.q(v) ? this.or(lo, hi) : this.mk(v, lo, hi);", "return this.mk(v, lo, hi);", "truth tables"],
] as const).map(([name, from, to, by]) => ({ name, file: "check/bdd.ts", from, to, by, ...(name.startsWith("the old table") ? { also: BOUND } : by === "work" ? { also: COUNT } : {}) }));
await eachMutant(MUTATIONS, async (m, _, load) => {
  const { Bdd: Mutant } = (await load("check/bdd.ts")) as { Bdd: typeof Bdd }, by = (m as (typeof MUTATIONS)[number]).by;
  // (a mutant may never end or fill the stack: an error of its own is found too)
  let w: string | null;
  try { w = GATES[by]((limit, results) => new Mutant(limit, results)); } catch (e) { w = `${(e as Error).name}: ${(e as Error).message}`; }
  // (a gate that says it has tested nothing has not found it)
  if (w !== null && /no test of/.test(w)) w = null;
  line(w !== null, `mutation "${m.name}" fails ${by}: ${w ?? "NOT FOUND"}`);
}, false, false, "check");

console.log("");
if (failures) { console.log(`${failures} of ${failures + passes} checks FAILED`); process.exit(1); }
console.log(`all ${passes} checks passed`);
