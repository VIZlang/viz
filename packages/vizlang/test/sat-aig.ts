// The and-inverter graphs of 0.3's solver, milestone M0.6 (docs/design/0.3-m0-solver.md, 4.1, 4.2 and 4.5): the graph with
// structural hashing (src/aig/graph.ts), sequential models, their cone of influence and their unrolling
// (src/aig/model.ts), and AIGER files (src/aig/aiger.ts). None of it is trusted. Each is compared with a computation that
// uses none of it: truth tables, and a simulation of the model state by state.
//   tsx test/sat-aig.ts
import { parseAiger, Unsupported, writeAiger, type AigerFile } from "../src/aig/aiger.js";
import { encodeFast } from "../src/aig/fast.js";
import * as graph from "../src/aig/graph.js";
import { evaluate, Graph, not, slot, valueOf } from "../src/aig/graph.js";
import { aigOf, coneOfInfluence, unroll, type Sequential } from "../src/aig/model.js";
import * as bytesModule from "../src/sat/bytes.js";
import { FormatError } from "../src/sat/bytes.js";
import { solveWithProof } from "../src/sat/prove.js";
import { checkLrat } from "../src/trusted/lrat-check.js";
import { wellFormed, type Aig } from "../src/trusted/tseitin.js";
import { checks, pick, rng, solveOn, upTo } from "./sat-lib.js";
import { compile, read as source, SRC } from "./sat-mutate.js";

const { line, end } = checks();
type Rnd = (n: number) => number;
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const bitsOf = (x: number, n: number): number[] => Array.from({ length: n }, (_, i) => (x >> i) & 1);
const message = (f: () => unknown): string => { try { f(); return "accepted"; } catch (e) { return e instanceof FormatError || e instanceof RangeError ? `${e.name}: ${e.message}` : `another error: ${String(e)}`; } };

console.log("[the graph]");
{
  const rnd = rng(7);
  // the truth table of each literal over five leaves is a 32-bit integer
  const LEAVES = [0xaaaaaaaa | 0, 0xcccccccc | 0, 0xf0f0f0f0 | 0, 0xff00ff00 | 0, 0xffff0000 | 0];
  const wrong: string[] = [];
  let ands = 0, shared = 0;
  for (let i = 0; i < 40; i++) {
    const g = new Graph(), pool: [literal: number, table: number][] = [[0, 0], [1, -1]];
    const add = (l: number, t: number): void => { pool.push([l, t]); };
    for (const [k, t] of LEAVES.entries()) { add(g.leaf(), t); if (k === 2) for (let j = 0; j < 4; j++) step(); } // a leaf may come after an AND
    function step(): void {
      const [[a, ta], [b, tb], [c, tc]] = [pick(rnd, pool), pick(rnd, pool), pick(rnd, pool)];
      const before = g.nodes;
      switch (rnd(5)) {
        case 0: add(not(a), ~ta); break;
        case 1: add(g.or(a, b), ta | tb); break;
        case 2: add(g.xor(a, b), ta ^ tb); break;
        case 3: add(g.mux(c, a, b), (tc & ta) | (~tc & tb)); break;
        default: {
          const l = g.and(a, b);
          add(l, ta & tb);
          if (g.and(b, a) !== l) wrong.push("AND is not commutative");
          if (g.nodes === before && a > 1 && b > 1 && a >> 1 !== b >> 1) shared++;
        }
      }
    }
    for (let k = 0; k < (i < 5 ? 600 : 60); k++) step();
    const { aig, roots } = g.compact(pool.map(([l]) => l));
    ands += aig.ands.length / 2;
    if (!wellFormed(aig) || aig.leaves !== 5) wrong.push("the compact form is not well formed");
    const pairs = new Set<string>();
    for (let k = 0; k < aig.ands.length; k += 2) {
      const a = aig.ands[k]!, b = aig.ands[k + 1]!;
      if (b < 2 || a >> 1 === b >> 1 || a < b) wrong.push(`an AND of ${a} and ${b}`);
      pairs.add(`${a} ${b}`);
    }
    if (pairs.size !== aig.ands.length / 2) wrong.push("two ANDs with the same fanins");
    for (let x = 0; x < 32; x++) {
      const v = evaluate(aig, bitsOf(x, 5));
      if (roots.some((r, j) => valueOf(v, r) !== ((pool[j]![1] >>> x) & 1))) { wrong.push("a value is not that of the truth table"); break; }
    }
    // a copy, with literals in place of the leaves: the composition
    const h = new Graph(), leaves = upTo(3).map(() => h.leaf()), map = Array.from({ length: 5 }, () => pick(rnd, [0, 1, ...leaves, ...leaves.map(not), h.and(leaves[0]!, leaves[1]!)]));
    const some = Array.from({ length: 4 }, () => rnd(roots.length)), size = h.nodes, copied = h.copy(aig, map, some.map((j) => roots[j]!)), c = h.compact([...copied, ...map]);
    if (h.nodes - size > aig.ands.length / 2) wrong.push("a copy larger than the graph");
    for (let x = 0; x < 8; x++) {
      const v = evaluate(c.aig, bitsOf(x, 3)), y = map.reduce((m, _, j) => m | (valueOf(v, c.roots[4 + j]!) << j), 0);
      if (some.some((j, k) => valueOf(v, c.roots[k]!) !== ((pool[j]![1] >>> y) & 1))) { wrong.push("a copy is not the composition"); break; }
    }
  }
  line(wrong.length === 0 && ands > 1000 && shared > 20, `40 random graphs (${ands} ANDs): each literal has its truth table, no two ANDs have the same fanins and none is trivial (${shared} found again), and a copy is the composition${wrong.length ? `: ${wrong[0]}` : ""}`);
  const g = new Graph(), a = g.leaf(), cases: [number, number][] = [[a, 4], [-1, a], [a, 1.5], [NaN, a]];
  const NOT = "is not a literal of the graph", strange: number[] = [6, -1, 1.5, NaN, 2 ** 32 + 2, undefined as never];
  const calls: [string, (g: Graph, a: number, b: number, x: number) => unknown][] = [
    ["and", (g, a, _, x) => g.and(a, x)], ["and, the first", (g, a, _, x) => g.and(x, a)], ["or", (g, a, _, x) => g.or(a, x)], ["or, the first", (g, a, _, x) => g.or(x, a)], ["xor", (g, a, _, x) => g.xor(a, x)], ["xor, the first", (g, a, _, x) => g.xor(x, a)],
    ["mux, the condition", (g, a, b, x) => g.mux(x, a, b)], ["mux, then", (g, a, b, x) => g.mux(a, x, b)], ["mux, else", (g, a, b, x) => g.mux(a, b, x)], ["compact", (g, a, _, x) => g.compact([a, x])],
    ["copy, a leaf", (g, a, _, x) => g.copy({ leaves: 2, ands: Int32Array.of(4, 2) }, [a, x], [6])],
  ];
  const got = calls.flatMap(([name, f]) => strange.map((x) => { const h = new Graph(), a = h.leaf(), b = h.leaf(); return `${name} of ${x}: ${message(() => f(h, a, b, x))}`; })), taken = got.filter((m) => !m.endsWith(NOT));
  line(cases.every(([x, y]) => message(() => g.and(x, y)).endsWith(NOT)) && taken.length === 0, `a value that is not a literal of the graph is refused, by ${calls.length} ways in${taken.length ? `: ${taken.join("; ")}` : ""}`);
  const b = g.leaf(), two: Aig = { leaves: 2, ands: Int32Array.of(4, 2) };
  const roots = strange.map((x) => message(() => g.copy(two, [a, b], [x === 6 ? 8 : x])));
  line([[a], [a, b, a]].every((leaves) => message(() => g.copy(two, leaves, [6])) === `RangeError: the AIG has 2 leaves, and ${leaves.length} literals are given`) && roots.every((m) => m.endsWith("is not a literal of the AIG")), `a copy takes one literal for each leaf, and roots that the AIG has${roots.find((m) => !m.endsWith("AIG")) ?? ""}`);
}
{
  // the table of a large graph, without the graph: its cells for the fanins that a graph of 2^26 nodes may have
  const rnd = rng(3), wrong: string[] = [];
  for (const bits of [16, 24, 28, 31]) {
    const mask = 2 ** bits - 1, N = 20_000, cells = Array.from({ length: N }, (_, k) => slot(2 * (2 ** 25 + k) + rnd(2), 2 * (2 ** 25 + k - 1 - rnd(3)) + rnd(2), mask));
    const parts = Array.from({ length: 64 }, () => 0);
    for (const c of cells) parts[Math.floor((c / (mask + 1)) * 64)]!++;
    // at random, a part has 312 with a deviation of 18, and at 2^16 cells about 17,200 of them are met
    if (cells.some((c) => c < 0 || c > mask) || parts.some((p) => p < 312 - 5 * 18 || p > 312 + 5 * 18) || new Set(cells).size < (bits === 16 ? 16_500 : 19_900)) wrong.push(`${bits} bits: ${new Set(cells).size} cells, parts from ${Math.min(...parts)} to ${Math.max(...parts)}`);
  }
  line(wrong.length === 0, `the hash of the graph uses all the cells of a table of up to 2^31${wrong.length ? `: ${wrong.join("; ")}` : ""}`);
}

/** a model with any fanins, next states, constraints and bad literals */
function randomModel(rnd: Rnd, most = { inputs: 2, latches: 3, ands: 10 }): Sequential {
  const inputs = rnd(most.inputs + 1), latches = rnd(most.latches + 1), leaves = inputs + latches, count = rnd(most.ands + 1), ands: number[] = [];
  for (let k = 0; k < count; k++) { const a = rnd(2 * (1 + leaves + k)), b = rnd(2 * (1 + leaves + k)); ands.push(Math.max(a, b), Math.min(a, b)); }
  const literals = (n: number): Int32Array => Int32Array.from({ length: n }, () => rnd(2 * (1 + leaves + count)));
  return { inputs, next: literals(latches), init: Int32Array.from({ length: latches }, () => rnd(3) - 1), ands: Int32Array.from(ands), outputs: literals(rnd(3)), bad: literals(rnd(3)), constraints: literals(rnd(3) === 0 ? 1 + rnd(3) : 0) };
}
const at = (v: Uint8Array, list: Int32Array): number[] => Array.from(list, (l) => valueOf(v, l));
/** the values of a run, step by step, from its first state */
function simulate(m: Sequential, state: readonly number[], inputs: readonly (readonly number[])[]): { latches: readonly number[]; bad: number[]; constraints: number[] }[] {
  return inputs.map((x) => {
    const v = evaluate(aigOf(m), [...x, ...state]), step = { latches: state, bad: at(v, m.bad), constraints: at(v, m.constraints) };
    state = at(v, m.next);
    return step;
  });
}

console.log("[models: the cone of influence and the unrolling]");
{
  const rnd = rng(8), wrong: string[] = [];
  let reached = 0, unreached = 0, dropped = 0, several = 0, stubs = 0, deep = 0, empty = 0, most = 0;
  const few = { reached: 0, unreached: 0 }; // on the small models
  for (let i = 0; i < 280; i++) {
    const large = i >= 250, DEPTH = large ? 10 : 3; // the large ones are the BMC family of 6.1: up to 64 states
    const m = randomModel(rnd, large ? { inputs: 3, latches: 6, ands: 200 } : undefined), latches = m.next.length, graph = new Graph(), frames = unroll(m, DEPTH, graph);
    // the unrolling and the part, against a run
    const all = graph.compact(frames.flatMap((f) => [...f.inputs, ...f.latches, ...f.bad, ...f.constraints]));
    if (!large && m.constraints.length > 1) several++;
    const part = coneOfInfluence(m), again = coneOfInfluence(part.model);
    if (!wellFormed(aigOf(part.model)) || !same(again.model, part.model)) wrong.push("the cone of a cone is another model");
    // what the bad literals and the constraints read, found from the definition: node by node, a latch by its next state
    const reads = new Set<number>(), look = (l: number): void => {
      const n = l >> 1, k = 2 * (n - 1 - m.inputs - latches);
      if (n === 0 || reads.has(n)) return;
      reads.add(n);
      if (k >= 0) { look(m.ands[k]!); look(m.ands[k + 1]!); } else if (n > m.inputs) look(m.next[n - 1 - m.inputs]!);
    };
    [...m.bad, ...m.constraints].forEach(look);
    const kept = [upTo(m.inputs).filter((n) => reads.has(n)).map((n) => n - 1), upTo(latches).filter((n) => reads.has(m.inputs + n)).map((n) => n - 1)];
    if (!same([part.inputs, part.latches], kept) || part.model.inputs !== kept[0]!.length || part.model.next.length !== kept[1]!.length || part.model.outputs.length > 0 || part.model.ands.length / 2 !== [...reads].filter((n) => n > m.inputs + latches).length) wrong.push("the cone of influence is not what the definition reads");
    if (part.latches.some((j, k) => part.model.init[k] !== m.init[j])) wrong.push("the cone of influence has other initial values");
    if (part.model.ands.length < m.ands.length || part.latches.length < latches) dropped++;
    for (let k = 0; k < 12; k++) {
      const first = Array.from(m.init, (v) => (v < 0 ? rnd(2) : v)), inputs = Array.from({ length: DEPTH + 1 }, () => bitsOf(rnd(8), m.inputs)), run = simulate(m, first, inputs);
      const v = evaluate(all.aig, [...first.filter((_, j) => m.init[j]! < 0), ...inputs.flat()]);
      if (!same(all.roots.map((r) => valueOf(v, r)), run.flatMap((s, j) => [...inputs[j]!, ...s.latches, ...s.bad, ...s.constraints]))) { wrong.push("the unrolling is not the run"); break; }
      const small = simulate(part.model, part.latches.map((j) => first[j]!), inputs.map((x) => part.inputs.map((j) => x[j]!)));
      if (!same(small.map((s) => [s.bad, s.constraints]), run.map((s) => [s.bad, s.constraints]))) { wrong.push("the cone of influence has another run"); break; }
    }
    // the states reached after k steps under the constraints, one by one, against a solver on the unrolling
    let states = new Set(Array.from({ length: 1 << latches }, (_, s) => s).filter((s) => bitsOf(s, latches).every((b, j) => m.init[j]! < 0 || m.init[j] === b)));
    for (let k = 0; k <= DEPTH; k++) {
      const next = new Set<number>(), bad = m.bad.length > 0 ? Array.from(m.bad, () => false) : [];
      for (const s of states) for (let x = 0; x < 1 << m.inputs; x++) {
        const v = evaluate(aigOf(m), [...bitsOf(x, m.inputs), ...bitsOf(s, latches)]);
        if (at(v, m.constraints).includes(0)) continue;
        at(v, m.bad).forEach((b, j) => { if (b === 1) bad[j] = true; });
        next.add(at(v, m.next).reduce((y, b, j) => y | (b << j), 0));
      }
      states = next;
      if (i >= 100 && !large) continue;
      for (const [j, can] of bad.entries()) {
        const query = graph.compact([frames[k]!.bad[j]!, ...frames.slice(0, k + 1).flatMap((f) => f.constraints)]), e = encodeFast(query.aig, query.roots), units = query.roots.map(e.of);
        const cnf = [...e.clauses, ...units.filter((u) => u !== true).map((u) => (u === false ? [] : [u as number]))];
        const names = upTo(query.aig.leaves).flatMap((n) => [2 * n, 2 * n + 1]).flatMap((l) => { try { return [Math.abs(e.of(l) as number)]; } catch { return []; } });
        const stub = !large && i % 5 === 0; // the stub of sat-lib.ts shares nothing with the solver
        for (const solve of [solveWithProof, ...(stub ? [solveOn([...new Set(names)])] : [])]) {
          const r = solve(cnf);
          if (r.result === "unsat" ? can || !checkLrat(cnf, r.proof).accepted : r.result !== "sat" || !can || !cnf.every((c) => c.some((l) => r.model[Math.abs(l) - 1] === Math.sign(l)))) wrong.push(`bad literal ${j} at step ${k}: ${r.result}, and it is ${can ? "" : "not "}reached`);
        }
        // a query with an empty clause is answered by that clause, and tells nothing about a solver
        if (cnf.some((c) => c.length === 0)) empty++; else {
          if (stub) stubs++;
          if (large) deep++;
        }
        most = Math.max(most, query.aig.ands.length / 2);
        if (can) reached++; else unreached++;
        if (!large) few[can ? "reached" : "unreached"]++;
      }
    }
  }
  line(wrong.length === 0 && dropped > 50 && several > 30 && few.reached > 50 && few.unreached > 50 && reached > 100 && unreached > 100 && stubs > 20 && deep > 100 && most > 150, `280 random models, to depth 3, or to 10 with up to 64 states: the unrolling and the cone of influence (smaller in ${dropped}) have the values of 3,360 runs, and the cone has what the definition reads (${several} of the small models have more than one constraint); on 130 of them, the solver on the unrolling reaches the ${reached} bad literals that a search by states reaches, and refutes the ${unreached} others (${few.reached} and ${few.unreached} on the small ones; up to ${most} ANDs; ${empty} of all these queries have an empty clause, which leaves a solver nothing to do; of the others, ${deep} are on the large models, and the stub agrees on ${stubs})${wrong.length ? `: ${wrong[0]}` : ""}`);
}

{
  // a chain of latches, the bad one last: each is read only by the next, so a pass over the model for each takes minutes
  const n = 50_000, chain: Sequential = { inputs: 1, next: Int32Array.from({ length: n }, (_, i) => 2 * (1 + i)), init: new Int32Array(n), ands: new Int32Array(0), outputs: new Int32Array(0), bad: Int32Array.of(2 * (1 + n)), constraints: new Int32Array(0) };
  const start = performance.now(), part = coneOfInfluence(chain), ms = performance.now() - start;
  line(part.latches.length === n && part.inputs.length === 1 && ms < 5000, `the cone of influence of a chain of ${n} latches is all of it, in time that grows with its size${ms < 5000 ? "" : `: ${Math.round(ms)} ms`}`);
}

console.log("[AIGER]");
const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const dec = (b: Uint8Array): string => new TextDecoder().decode(b);
const plain = (f: AigerFile): unknown => ({ ...Object.fromEntries(Object.entries(f.model).map(([k, v]) => [k, typeof v === "number" ? v : Array.from(v as Int32Array)])), text: dec(f.text) });
{
  // a half adder, and a toggle with an enable and a reset, as the format's description has them
  const adder = "aag 7 2 0 2 3\n2\n4\n6\n12\n6 13 15\n12 2 4\n14 3 5\ni0 x\ni1 y\no0 s\no1 c\nc\nhalf adder\n";
  line(same(plain(parseAiger(enc(adder))), { inputs: 2, next: [], init: [], ands: [4, 2, 5, 3, 9, 7], outputs: [10, 6], bad: [], constraints: [], text: "i0 x\ni1 y\no0 s\no1 c\nc\nhalf adder\n" }), "a text whose ANDs come before their fanins: put in order, the symbols and the comment as they were");
  const toggle = "aag 7 2 1 2 4\n2\n4\n6 8\n6\n7\n8 4 10\n10 13 15\n12 2 6\n14 3 7\n";
  const binary = [...enc("aig 7 2 1 2 4\n14\n6\n7\n"), 2, 4, 3, 4, 1, 2, 2, 8];
  const read = parseAiger(enc(toggle)), ordered = parseAiger(Uint8Array.from(binary));
  line(same([...writeAiger(ordered)], binary) && ordered.model.next[0] === 14 && [0, 1, 2, 3, 4, 5, 6, 7].every((x) => same(at(evaluate(aigOf(read.model), bitsOf(x, 3)), read.model.next), at(evaluate(aigOf(ordered.model), bitsOf(x, 3)), ordered.model.next))), "the binary file of the format's description, byte for byte, and the same function as its text");
  const extended = "aag 3 1 2 0 0 1 1\n2\n4 2 1\n6 4 6\n5\n7\nb0 wrong\nc0 always\nc\n";
  const full = parseAiger(enc(extended));
  line(same(plain(full), { inputs: 1, next: [2, 4], init: [1, -1], ands: [], outputs: [], bad: [5], constraints: [7], text: "b0 wrong\nc0 always\nc\n" }) && dec(writeAiger(full, "text")) === extended, "version 1.9: initial values 1 and free, a bad state, a constraint, and their symbols");
  line(same(plain(parseAiger(enc("aig 0 0 0 1 0\n1\n"))), { inputs: 0, next: [], init: [], ands: [], outputs: [1], bad: [], constraints: [], text: "" }) && parseAiger(enc("aig 0 0 0 0 0 0 0 0 0\n")).model.inputs === 0, "no variable, and a header with no justice and no fairness");
  // compiled apart, so that no array of over 10^7 cells can be made, and with a Map that holds 1,000 entries (that of the
  // engine holds 2^24, and a text of so many variables has 145 MB)
  class SmallMap<K, V> extends Map<K, V> { override set(k: K, v: V): this { if (this.size >= 1000) throw new RangeError("Map maximum size exceeded"); return super.set(k, v); } }
  const code = source(`${SRC}/aig/aiger.ts`), imports = code.match(/^import .*$/gm)!.join("\n"), body = code.replace(/^import .*$/gm, "").replace(/^export /gm, "");
  const tight = compile<{ within: (map: unknown, cells?: unknown) => { parseAiger: typeof parseAiger } }>(`${imports}\nexport const within = (Map: any, Int32Array: any = globalThis.Int32Array) => {\n${body}\nreturn { parseAiger };\n};\n`, [], { "../sat/bytes.js": bytesModule, "./graph.js": graph });
  const small = tight.within(SmallMap).parseAiger, most = `aig ${2 ** 30 - 2} ${2 ** 30 - 2} 0 0 0\n`, inputs = upTo(3000).map((n) => 2 * n);
  line(most.length === 32 && message(() => small(enc(most))) === "accepted" && small(enc(most)).model.inputs === 2 ** 30 - 2, "2^30 - 2 inputs, in 32 bytes and with no large array");
  const many = `aag ${2 ** 30 - 2} 3000 0 1 1\n${inputs.join("\n")}\n${2 ** 31 - 4}\n${2 ** 31 - 4} 6000 5999\n`;
  // The table of 3,000 variables is at least half free: a full one is searched for ever. That is bound by its size, before
  // any search; every other array of this file is shorter than 16 cells.
  class Table extends Int32Array { constructor(n: number) { if (typeof n === "number" && n >= 16 && n < 6000) throw new Error(`a table of ${n} cells`); super(n); } }
  const table = message(() => tight.within(SmallMap, Table).parseAiger(enc(many)));
  line(table === "accepted", `the table of the variables of a text has twice as many cells${table === "accepted" ? "" : `: ${table}`}`);
  if (table !== "accepted") process.exit(1); // the files below would not end
  line(message(() => small(enc(many))) === "accepted" && same(plain(small(enc(many))), { inputs: 3000, next: [], init: [], ands: [6000, 5999], outputs: [6002], bad: [], constraints: [], text: "" }), `a text with more variables than a Map would hold, and the largest one there is${message(() => small(enc(many))) === "accepted" ? "" : `: ${message(() => small(enc(many)))}`}`);
  // differences of 1 to 5 bytes: the one input that the AND reads is the first
  const far = [2 ** 6, 2 ** 13, 2 ** 20, 2 ** 27, 2 ** 28].map((n) => {
    const m: Sequential = { inputs: n - 1, next: new Int32Array(0), init: new Int32Array(0), ands: Int32Array.of(3, 2), outputs: new Int32Array(0), bad: new Int32Array(0), constraints: new Int32Array(0) };
    const bytes = writeAiger({ model: m, text: new Uint8Array(0) }), d = 2 * n - 3, groups: number[] = [];
    for (let x = d; ; x = Math.floor(x / 128)) { groups.push((x % 128) + (x > 127 ? 128 : 0)); if (x <= 127) break; }
    return same([...bytes], [...enc(`aig ${n} ${n - 1} 0 0 1\n`), ...groups, 1]) && same([...parseAiger(bytes).model.ands], [3, 2]) ? groups.length : 0;
  });
  line(same(far, [1, 2, 3, 4, 5]), `differences of 1 to 5 bytes, written and read${same(far, [1, 2, 3, 4, 5]) ? "" : `: ${far.join()}`}`);
}
{
  const rnd = rng(9), wrong: string[] = [];
  let wide = 0, mutants = 0, refused = 0;
  for (let i = 0; i < 150; i++) {
    const m = randomModel(rnd, i % 20 === 0 ? { inputs: 9000, latches: 40, ands: 200 } : { inputs: 5, latches: 5, ands: 20 });
    if (m.inputs > 100) wide++; // differences of more than one byte
    const file: AigerFile = { model: m, text: enc(pick(rnd, ["", "c\nany bytes: \u00e9\n", m.inputs > 0 ? "i0 a name\n" : ""])) };
    const b = writeAiger(file), t = writeAiger(file, "text");
    for (const [how, bytes] of [["binary", b], ["text", t]] as const) {
      const back = parseAiger(bytes);
      if (!same(plain(back), plain(file))) wrong.push(`the ${how} form gives another model`);
      if (!same([...writeAiger(back)], [...b]) || !same([...writeAiger(back, "text")], [...t])) wrong.push(`the ${how} form is written in another way the second time`);
    }
    const turned = m.ands.map((_, k) => m.ands[k ^ 1]!); // the smaller fanin first
    for (const [how, bytes] of [["binary", b], ["text", t]] as const) if (!same([...writeAiger({ model: { ...m, ands: turned }, text: file.text }, how)], [...bytes])) wrong.push(`the ${how} form depends on the order of the fanins`);
    if (m.inputs > 100) continue;
    // the same model as another program may write it: any variables, the ANDs in any order, the fanins in any order
    const nodes = 1 + m.inputs + m.next.length + m.ands.length / 2, names = upTo(nodes - 1 + rnd(5)).map((v) => [v, rnd(1e6)] as const).sort((x, y) => x[1] - y[1]).map(([v]) => v), M = names.length;
    const lit = (l: number): number => (l < 2 ? l : 2 * names[(l >> 1) - 1]! + (l & 1)), leaves = m.inputs + m.next.length;
    const lines = Array.from({ length: m.ands.length / 2 }, (_, k) => { const f = [lit(m.ands[2 * k]!), lit(m.ands[2 * k + 1]!)]; if (rnd(2)) f.reverse(); return `${lit(2 * (1 + leaves + k))} ${f.join(" ")}`; }).sort(() => rnd(3) - 1);
    const other = [`aag ${M} ${m.inputs} ${m.next.length} ${m.outputs.length} ${lines.length} ${m.bad.length} ${m.constraints.length}`,
      ...upTo(m.inputs).map((n) => lit(2 * n)), ...Array.from(m.next, (l, k) => { const own = lit(2 * (1 + m.inputs + k)); return `${own} ${lit(l)} ${m.init[k]! < 0 ? own : m.init[k]}`; }),
      ...[...m.outputs, ...m.bad, ...m.constraints].map(lit), ...lines, ""].join("\n");
    const read = parseAiger(enc(other)).model;
    if (!wellFormed(aigOf(read)) || read.ands.length !== m.ands.length) wrong.push("a text in another order is not well formed");
    for (let k = 0; k < 8; k++) {
      const x = Array.from({ length: leaves }, () => rnd(2)), v = evaluate(aigOf(m), x), w = evaluate(aigOf(read), x);
      for (const f of ["next", "outputs", "bad", "constraints"] as const) if (!same(at(v, m[f]), at(w, read[f]))) wrong.push(`a text in another order has another ${f}`);
    }
    if (!same([...read.init], [...m.init])) wrong.push("a text in another order has other initial values");
    // a damaged file: refused with its place, or a model that is well formed; never another error
    for (let k = 0; k < 20; k++) {
      const bytes = [...(k < 10 ? b : t)], j = rnd(bytes.length);
      if (k % 3 === 0) bytes.splice(j, 1); else if (k % 3 === 1) bytes[j] = rnd(2) ? rnd(256) : 48 + rnd(10); else bytes.length = j;
      mutants++;
      try {
        const got = parseAiger(Uint8Array.from(bytes)).model, n = 2 * (1 + got.inputs + got.next.length + got.ands.length / 2);
        if (!wellFormed(aigOf(got)) || [got.next, got.outputs, got.bad, got.constraints].some((list) => list.some((l) => l < 0 || l >= n))) wrong.push("a damaged file gives a malformed model");
      } catch (e) { refused++; if (!(e instanceof FormatError)) wrong.push(`a damaged file: ${String(e)}`); }
    }
  }
  line(wrong.length === 0 && wide > 5 && refused > 1000, `150 random models: both forms, read and written again, give the same model and the same bytes; a text with other variables and another order, the same functions; ${mutants} damaged files, ${refused} refused, the others well formed${wrong.length ? `: ${wrong[0]}` : ""}`);
}
// A file read as another model gives a right answer about the wrong thing. So the reader is held to a second one, written
// from the rules of 4.5 of the design, on every file that is one byte or one token away from a valid one.
const N = "(0|[1-9][0-9]*)", NUMBER = new RegExp(`^${N}$`), HEADER = new RegExp(`^(aag|aig) ${N} ${N} ${N} ${N} ${N}(?: ${N})?(?: ${N})?(?: ${N})?(?: ${N})?\\n`);
/** What a file says by those rules, as a truth table of all it names over its leaves; null if it breaks one. */
function byRules(file: string): string | null {
  const header = HEADER.exec(file);
  if (!header) return null;
  const [M, I, L, O, A, B, C, J, F] = header.slice(2).map((n) => Number(n ?? 0)) as [number, number, number, number, number, number, number, number, number];
  const text = header[1] === "aag";
  if (J + F > 0 || M >= 2 ** 30 - 1 || (text ? I + L + A > M : I + L + A !== M)) return null;
  let rest = file.slice(header[0].length);
  if (O + B + C + L + A > rest.length) return null;
  const lineOf = (...counts: number[]): number[] | null => { // a line of so many numbers
    const m = /^([^\n]*)\n/.exec(rest), parts = m?.[1]!.split(" ") ?? [];
    if (!m || !counts.includes(parts.length) || !parts.every((x) => NUMBER.test(x)) || parts.some((x) => Number(x) > 2 * M + 1)) return null;
    rest = rest.slice(m[0].length);
    return parts.map(Number);
  };
  const leaves: number[] = [], next: number[] = [], init: number[] = [], named: number[] = [], ands = new Map<number, [number, number]>();
  for (let i = 0; i < I; i++) { const l = text ? lineOf(1) : [2 * (i + 1)]; if (!l) return null; leaves.push(l[0]!); }
  for (let i = 0; i < L; i++) {
    const l = text ? lineOf(2, 3) : lineOf(1, 2);
    if (!l) return null;
    if (!text) l.unshift(2 * (I + i + 1));
    if (l[2] !== undefined && l[2] > 1 && l[2] !== l[0]) return null;
    leaves.push(l[0]!); next.push(l[1]!); init.push(l[2] === undefined ? 0 : l[2] === l[0] ? -1 : l[2]);
  }
  for (let i = 0; i < O + B + C; i++) { const l = lineOf(1); if (!l) return null; named.push(l[0]!); }
  const own: number[] = [...leaves];
  for (let i = 0; i < A; i++) {
    if (text) { const l = lineOf(3); if (!l) return null; own.push(l[0]!); ands.set(l[0]!, [l[1]!, l[2]!]); continue; }
    const lhs = 2 * (I + L + i + 1), two = [0, 0].map(() => { const m = /^[\x80-\xff]{0,4}[\0-\x7f]/.exec(rest); if (!m) return NaN; rest = rest.slice(m[0].length); return [...m[0]].reduce((n, c, k) => n + (c.charCodeAt(0) % 128) * 128 ** k, 0); });
    const a = lhs - two[0]!, b = a - two[1]!;
    if (!(a < lhs && a >= 0 && b >= 0)) return null;
    ands.set(lhs, [a, b]); own.push(lhs);
  }
  if (own.some((l) => l < 2 || l % 2 === 1) || new Set(own).size !== own.length) return null;
  for (const [, kind, i] of (/^((?:[ilobc](?:0|[1-9][0-9]*) [^\n]*\n)*)(?:c\n(?:[^]*\n)?)?$/.exec(rest)?.[1]?.matchAll(/^(.)([0-9]+) .*$/gm) ?? [["", "!", "0"]])) if (!(Number(i) < ({ i: I, l: L, o: O, b: B, c: C }[kind!] ?? 0))) return null;
  // the values, by recursion on the definitions: a node that is met again below itself, or not defined, breaks a rule
  const table: number[][] = [];
  for (let x = 0; x < 1 << leaves.length; x++) {
    const known = new Map<number, number | null>([[0, 0], ...leaves.map((l, i) => [l, (x >> i) & 1] as const)]);
    const value = (l: number): number => {
      const n = l - (l % 2);
      let v = known.get(n);
      if (v === undefined) {
        const f = ands.get(n);
        if (!f) return NaN;
        known.set(n, null); // open
        known.set(n, v = value(f[0]) * value(f[1]));
      }
      return v === null ? NaN : Math.abs(v - (l % 2));
    };
    table.push([...next, ...named].map(value));
    if ([...ands.keys(), ...next, ...named].some((l) => Number.isNaN(value(l)))) return null;
  }
  return JSON.stringify([I, init, O, B, C, A, table]);
}
{
  const latin = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0));
  const VALID = ["aag 5 1 1 1 2 1 1\n2\n4 10 1\n8\n5\n11\n10 8 3\n8 2 5\ni0 x y\nc0 z\nc\nany\n", "aag 3 1 2 0 0 1\n2\n4 2 4\n6 5\n7\n", "aig 4 1 1 1 2 0 1\n8 4\n6\n5\n\x02\x01\x02\x03l0 s\nc\n", "aig 2 2 0 1 0\n4\n"];
  const files = new Set<string>();
  for (const f of VALID) {
    for (let i = 0; i <= f.length; i++) {
      files.add(f.slice(0, i)).add(f.slice(0, i) + f.slice(i + 1));
      for (let b = 0; b < 256; b++) { const c = String.fromCharCode(b); files.add(f.slice(0, i) + c + f.slice(i)).add(f.slice(0, i) + c + f.slice(i + 1)); }
    }
    const parts = f.split(/([ \n])/);
    for (let i = 0; i < parts.length; i++) for (const t of ["", " ", "\n", "0", "00", "02", "4", "6", "11", "+2", "-2", "c", "aig", "1 0", "4294967298", parts[(i + 2) % parts.length]!]) files.add([...parts.slice(0, i), t, ...parts.slice(i + 1)].join(""));
  }
  let refused = 0, wrong = "";
  const { stackTraceLimit } = Error;
  Error.stackTraceLimit = 0; // most of the time of 70,000 refusals
  for (const f of files) {
    let got: string | null = null;
    try {
      const m = parseAiger(latin(f)).model, leaves = m.inputs + m.next.length;
      got = JSON.stringify([m.inputs, [...m.init], m.outputs.length, m.bad.length, m.constraints.length, m.ands.length / 2, leaves > 12 ? "large" : Array.from({ length: 1 << leaves }, (_, x) => { const v = evaluate(aigOf(m), bitsOf(x, leaves)); return [...at(v, m.next), ...at(v, m.outputs), ...at(v, m.bad), ...at(v, m.constraints)]; })]);
    } catch (e) { refused++; if (!(e instanceof FormatError)) got = String(e); }
    const want = got?.endsWith('"large"]') ? got : byRules(f);
    if (got !== want && wrong === "") wrong = `${JSON.stringify(f)} is read as ${got}, and it is ${want}`;
  }
  Error.stackTraceLimit = stackTraceLimit;
  line(wrong === "" && refused > 2000 && files.size - refused > 300, `${files.size} files, from ${VALID.length} valid ones: every one a byte away, and with a token replaced by one of 16: ${refused} refused, and the ${files.size - refused} others read as the rules say${wrong ? `: ${wrong}` : ""}`);
}
/** the byte of each refusal below, in order: read once against the files */
const PLACES = [0, 0, 0, 11, 4, 6, 21, 14, 22, 13, 13, 32, 14, 14, 14, 14, 16, 16, 18, 15, 18, 16, 16, 16, 18, 26, 20, 24, 34, 14, 14, 20, 19, 18, 13, 14, 14, 15, 14, 16, 20, 17, 18, 15, 18, 16];
{
  const cases: [string, string | number[], string][] = [
    ["an empty file", "", "line 1: the header is not 'aag' or 'aig' with M I L O A"],
    ["another format", "p cnf 1 1\n", "line 1: the header is not 'aag' or 'aig' with M I L O A"],
    ["no space after the header's word", "aig\n0 0 0 0 0\n", "line 1: the header is not 'aag' or 'aig' with M I L O A"],
    ["a header cut", "aag 1 1 0 0\n2\n", "line 1: a space is expected"],
    ["two spaces", "aag  1 1 0 0 0\n2\n", "line 1: the number M of the header is expected"],
    ["a negative number", "aag 1 -1 0 0 0\n2\n", "line 1: the number I of the header is expected"],
    ["a tenth number", "aag 0 0 0 0 0 0 0 0 0 0\n", "line 1: a new line is expected"],
    ["a number over 2^31", "aag 2147483648 0 0 0 0\n", "line 1: the number M of the header is too large"],
    ["2^30 nodes and the constant", "aag 1073741823 0 0 0 0\n", "line 1: an AIG has at most 1073741823 nodes"],
    ["more variables than M", "aag 1 1 1 0 0\n2\n4 2\n", "line 1: M is 1, and I + L + A is 2"],
    ["a binary file whose M is not the sum", "aig 3 2 0 0 0\n", "line 1: M is 3, and I + L + A is 2"],
    ["counts over the size of the file", "aig 1000000000 0 0 0 1000000000\n", "line 2: the file is shorter than its header says"],
    ["an output that is missing", "aag 1 1 0 1 0\n2\n", "line 2: the file is shorter than its header says"],
    ["an input that is the constant", "aag 1 1 0 0 0\n0\n", "line 2: an input is a positive literal, not 0"],
    ["an input that is complemented", "aag 1 1 0 0 0\n3\n", "line 2: an input is a positive literal, not 3"],
    ["an input over M", "aag 1 1 0 0 0\n4\n", "line 2: the literal 4 is over 2M + 1"],
    ["an input twice", "aag 2 2 0 0 0\n2\n2\n", "line 3: the literal 2 is defined twice"],
    ["a latch that is an input", "aag 2 1 1 0 0\n2\n2 2\n", "line 3: the literal 2 is defined twice"],
    ["an AND that is a latch", "aag 2 0 1 0 1\n2 2\n2 2 2\n", "line 3: the literal 2 is defined twice"],
    ["a latch with no next state", "aag 1 0 1 0 0\n2\n   ", "line 2: a space is expected"],
    ["an initial value that is another literal", "aag 2 0 2 0 0\n2 2 4\n4 2\n", "line 2: an initial value is 0, 1 or the latch 2, not 4"],
    ["the same in binary", "aig 2 1 1 0 0\n2 2\n", "line 2: an initial value is 0, 1 or the latch 4, not 2"],
    ["an output over M", "aag 1 1 0 1 0\n2\n4\n", "line 3: the literal 4 is over 2M + 1"],
    ["a literal that nothing defines", "aag 2 1 0 1 0\n2\n4\n", "line 3: the literal 4 is used and not defined"],
    ["a next state that nothing defines", "aag 3 1 1 0 0\n2\n4 6\n", "line 3: the literal 6 is used and not defined"],
    ["a constraint that nothing defines", "aag 6 1 0 1 1 1 2\n2\n4\n2\n4\n13\n4 2 2\n", "line 6: the literal 13 is used and not defined"],
    ["a fanin that nothing defines", "aag 3 1 0 0 1\n2\n6 2 4\n", "line 3: the literal 4 is used and not defined"],
    ["the second fanin of the first of three ANDs", "aag 6 1 0 1 3\n2\n12\n12 2 8\n6 2 2\n10 2 2\nc\n", "line 4: the literal 8 is used and not defined"],
    ["a fanin after a line of each other kind", "aag 8 1 1 1 1 1 1\n2\n4 2\n2\n2\n2\n6 2 16\n", "line 7: the literal 16 is used and not defined"],
    ["an AND of itself", "aag 1 0 0 0 1\n2 3 1\n", "line 2: the AND 2 depends on itself"],
    ["a cycle of two ANDs", "aag 2 0 0 0 2\n2 4 1\n4 2 1\n", "line 2: the AND 2 depends on itself"],
    ["a cycle that the first AND leads to", "aag 3 0 0 0 3\n2 4 1\n4 6 1\n6 5 1\n", "line 3: the AND 4 depends on itself"],
    ["an AND with one fanin", "aag 2 1 0 0 1\n2\n4 2\n", "line 3: a space is expected"],
    ["a last line that does not end", "aag 5 1 0 1 0\n2\n11", "line 3: a new line is expected"],
    ["a Windows line end", "aag 1 1 0 0 0\r\n2\r\n", "line 1: a new line is expected"],
    ["a binary AND that is its own fanin", [...enc("aig 2 1 0 0 1\n"), 0, 1], "line 2: the AND 4 is a fanin of itself"],
    ["a binary AND below 0", [...enc("aig 2 1 0 0 1\n"), 5, 0], "line 2: the difference of an AND is over 4"],
    ["a second fanin below 0", [...enc("aig 2 1 0 0 1\n"), 2, 3], "line 2: the difference of an AND is over 2"],
    ["a difference of six bytes", [...enc("aig 2 1 0 0 1\n"), 130, 128, 128, 128, 128, 0, 0], "line 2: the difference of an AND is over 4"],
    ["a binary file that ends inside an AND", [...enc("aig 2 1 0 0 1\n"), 2, 128], "line 2: the file ends inside an AND"],
    ["more lines than the header says", "aag 2 2 0 1 0\n2\n4\n2\n4\n", "line 5: a symbol or a comment is expected"],
    ["a symbol of an input that is not there", "aag 1 1 0 0 0\n2\ni1 x\n", "line 3: there is no 'i1'"],
    ["a symbol with no name", "aag 1 1 0 0 0\n2\ni0\n", "line 3: a space is expected"],
    ["a comment line with no line end", "aag 0 0 0 0 0\nc", "line 2: a new line is expected"],
    ["a comment that does not end", "aag 0 0 0 0 0\nc\nab", "line 3: a new line is expected"],
    ["a symbol of a justice property", "aag 1 1 0 0 0\n2\nj0 x\n", "line 3: a symbol or a comment is expected"],
  ];
  const wrong = cases.map(([name, input, want]) => [name, want, message(() => parseAiger(typeof input === "string" ? enc(input) : Uint8Array.from(input)))]).filter(([, want, got]) => got !== `FormatError: ${want}`);
  line(wrong.length === 0, `${cases.length} malformed files, each refused with its place${wrong.map(([name, want, got]) => `; ${name}: ${got}, not ${want}`).join("")}`);
  // the byte of the error is on the line that the message names, and it is where the reader stopped
  const places = cases.map(([, input]) => { const b = typeof input === "string" ? enc(input) : Uint8Array.from(input); try { parseAiger(b); } catch (e) { if (e instanceof FormatError) return e.at; } return -1; });
  const away = cases.flatMap(([name, input, want], i) => {
    const before = typeof input === "string" ? enc(input).subarray(0, places[i]) : Uint8Array.from(input).subarray(0, places[i]);
    return places[i]! >= 0 && places[i]! <= input.length && 1 + before.filter((x) => x === 10).length === Number(/^line (\d+)/.exec(want)![1]) ? [] : [`${name}: byte ${places[i]}`];
  });
  line(away.length === 0 && same(places, PLACES), `and with its byte, which is on that line${away.length ? `; not so: ${away.join("; ")}` : same(places, PLACES) ? "" : `: ${JSON.stringify(places)}`}`);
  const live = ["aag 1 1 0 0 0 0 0 1 0\n2\n1\n2\n", "aag 1 1 0 0 0 0 0 0 1\n2\n2\n"].map((f) => { try { parseAiger(enc(f)); return false; } catch (e) { return e instanceof Unsupported && e.message === "line 1: unsupported: justice and fairness"; } });
  line(live.every(Boolean), "justice and fairness are refused as unsupported");
  const bare = (o: object, text = ""): AigerFile => ({ model: { inputs: 1, next: Int32Array.of(4), init: Int32Array.of(0), ands: Int32Array.of(4, 2), outputs: new Int32Array(0), bad: new Int32Array(0), constraints: new Int32Array(0), ...o }, text: enc(text) });
  // refused from the numbers alone, before anything of such a size is read: the writer would go through 2^30 inputs
  class Unread extends Int32Array { override [Symbol.iterator](): never { throw new Error("read on"); } }
  const malformed: [string, AigerFile, string][] = [
    ["an AND after its fanin", bare({ ands: Int32Array.of(8, 2, 2, 2) }), "the AND 6 does not come after its fanins"], ["an AND of itself", bare({ ands: Int32Array.of(6, 2) }), "the AND 6 does not come after its fanins"], ["the second fanin", bare({ ands: Int32Array.of(2, 7) }), "the AND 6 does not come after its fanins"],
    ["a fanin below 0", bare({ ands: Int32Array.of(2, -2) }), "the AND 6 does not come after its fanins"], ["half an AND", bare({ ands: Int32Array.of(2) }), "the last AND has one fanin"], ["fewer initial values", bare({ init: new Int32Array(0) }), "1 latches have 0 initial values"],
    ["an initial value 2", bare({ init: Int32Array.of(2) }), "an initial value is 0, 1 or -1, not 2"], ["an initial value -2", bare({ init: Int32Array.of(-2) }), "an initial value is 0, 1 or -1, not -2"], ["inputs -1", bare({ inputs: -1 }), "-1 is not a number of inputs"], ["half an input", bare({ inputs: 1.5 }), "1.5 is not a number of inputs"],
    ["too many inputs", bare({ inputs: 2 ** 30 - 3, init: Unread.of(0) }), "an AIG has at most 1073741823 nodes"],
    ...(["next", "outputs", "bad", "constraints"] as const).flatMap((k): [string, AigerFile, string][] => [8, -1].map((l) => [`${k} ${l}`, bare({ [k]: Int32Array.of(l) }), `${l} is not a literal of the model`])),
    ["a symbol that is not there", bare({}, "i5 x\n"), "the text after the model: line 1: there is no 'i5'"], ["text that is no symbol", bare({}, "i0 x\nhello\n"), "the text after the model: line 2: a symbol or a comment is expected"], ["a symbol with no line end", bare({}, "i0 x"), "the text after the model: line 1: a new line is expected"], ["a comment with no line end", bare({}, "c\nx"), "the text after the model: line 2: a new line is expected"],
  ];
  malformed.push(["as many nodes as there may be", bare({ inputs: 2 ** 30 - 4, init: Unread.of(0) }), "read on"]);
  const written = malformed.flatMap(([name, file, want]) => (["binary", "text"] as const).map((how) => message(() => writeAiger(file, how))).filter((got) => got !== (want === "read on" ? "another error: Error: read on" : `RangeError: ${want}`)).map((got) => `${name}: ${got}`));
  line(message(() => writeAiger(bare({}, "i0 x\nl0 y\nc\nz\n"))) === "accepted" && written.length === 0, `${malformed.length - 1} models that are malformed, or whose symbols are: the writer refuses each${written.length ? `: ${written.join("; ")}` : ""}`);
}

end();
