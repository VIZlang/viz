// The two encoders of an AIG, milestone M0.6 of 0.3: the reference one (src/trusted/tseitin.ts, trusted) and the fast one
// (src/aig/fast.ts). The gates of K3 and K4 in docs/design/0.3-m0-proof.md, 7.2, 7.4 and 7.5, and 4.4 of the design:
//   - the listings: the code is the text that the document proves;
//   - K3 and K4 on small AIGs, by enumeration of the leaves and of all the assignments of the CNF;
//   - larger AIGs, up to 12 inputs and 1,000 ANDs: each model of the solver (src/sat/prove.ts) satisfies the constraint, and
//     each refutation is accepted by the checker. A part of the smaller ones is also given to the stub of sat-lib.ts, which
//     shares nothing with the solver, so that a defect of the solver cannot hide one of an encoder;
//   - the two misuses of 5.3, the inputs refused, one read of each cell, and every mutation found.
//   tsx test/sat-encoders.ts
import path from "node:path";
import * as fast from "../src/aig/fast.js";
import { cone, evaluate, valueOf } from "../src/aig/graph.js";
import { solveWithProof } from "../src/sat/prove.js";
import type { Clauses } from "../src/sat/types.js";
import { checkLrat } from "../src/trusted/lrat-check.js";
import * as tseitin from "../src/trusted/tseitin.js";
import type { Aig } from "../src/trusted/tseitin.js";
import { checks, liveOf, pick, refute, rng, solveOn, stream, upTo, variablesOf, type Step } from "./sat-lib.js";
import { compile, importsOf, listing, read, spy, SRC, twice, withLength, type Edit } from "./sat-mutate.js";

const { line, end } = checks();
const REFERENCE = path.join(SRC, "trusted", "tseitin.ts"), FAST = path.join(SRC, "aig", "fast.ts");
const REFERENCE_SOURCE = read(REFERENCE), FAST_SOURCE = read(FAST);

console.log("[the listings]");
line(listing("### 3.1 The code") === REFERENCE_SOURCE && importsOf(REFERENCE).length === 0, "tseitin.ts is the listing of docs/design/0.3-m0-proof.md, 3.1, and imports nothing");
line(listing("### 5.1 The code").replace('from "./tseitin.js"', 'from "../trusted/tseitin.js"') === FAST_SOURCE, "fast.ts is the listing of 5.1, but for the directory of its import");

type Api = Pick<typeof tseitin, "reference"> & Pick<typeof fast, "encodeFast">;
const real: Api = { reference: tseitin.reference, encodeFast: fast.encodeFast };
const mutant = (file: "tseitin" | "fast", edits: readonly Edit[]): Api => {
  const t = file === "tseitin" ? compile<typeof tseitin>(REFERENCE_SOURCE, edits) : tseitin;
  return { reference: t.reference, encodeFast: compile<typeof fast>(FAST_SOURCE, file === "fast" ? edits : [], { "../trusted/tseitin.js": t }).encodeFast };
};

/** An AIG with any fanins: constant, equal and complementary ones too. */
function randomAig(rnd: (n: number) => number, leaves: number, ands: number): Aig {
  const a: number[] = [];
  for (let k = 0; k < ands; k++) {
    const l = rnd(2 * (1 + leaves + k));
    a.push(l, rnd(6) === 0 ? l ^ rnd(2) : rnd(2 * (1 + leaves + k)));
  }
  return { leaves, ands: Int32Array.from(a) };
}
/** An AIG whose last three nodes read every leaf: a chain through all of them, with other ANDs between. */
function wideAig(rnd: (n: number) => number, leaves: number, ands: number): Aig {
  const a = [...randomAig(rnd, leaves, ands).ands], last = (): number => 2 * (leaves + a.length / 2) + rnd(2);
  let chain = 2 + rnd(2);
  for (let j = 2; j <= leaves; j++) {
    a.push(chain, 2 * j + rnd(2));
    chain = last();
    if (j % 2 === 0) { a.push(chain ^ 1, 2 * (1 + rnd(leaves + a.length / 2 - 1)) + rnd(2)); chain = last(); }
  }
  a.push(chain, 2 * (leaves + 1 + rnd(ands)), chain ^ 1, 2 * (leaves + 1 + rnd(ands)) + 1);
  return { leaves, ands: Int32Array.from(a) };
}
/** whether an assignment, a mask with variable v at bit v - 1, satisfies the clauses */
const holds = (f: Clauses, t: number): boolean => f.every((c) => c.some((l) => ((t >> (Math.abs(l) - 1)) & 1) === (l > 0 ? 1 : 0)));

interface Seen { aigs: number; models: number; unsat: number; folded: number; fastModels: number }
/** K3 and K4 on `count` small AIGs: the first thing that is wrong, or null */
function small(api: Api, seed: number, count: number, seen?: Seen): string | null {
  const rnd = rng(seed);
  for (let i = 0; i < count; i++) {
    const g = randomAig(rnd, 1 + rnd(4), rnd(6)), n = tseitin.nodes(g);
    const literals = (k: number): number[] => Array.from({ length: k }, () => rnd(2 * n));
    const vectors = Array.from({ length: 1 << g.leaves }, (_, x) => evaluate(g, Array.from({ length: g.leaves }, (_, j) => (x >> j) & 1)));
    const masks = vectors.map((v) => v.reduce((m, b, j) => m | (b << j), 0)); // node j is at bit j, so its variable is j + 1
    const text = (): string => JSON.stringify({ leaves: g.leaves, ands: [...g.ands] });
    try {
      // K3: (1) the values of the nodes are a model, for each vector that satisfies R; (2) each model gives them, in the cone
      const R = literals(1 + rnd(3)), f = api.reference(g, R), inCone = cone(g, R).reduce((m, b, j) => m | (b << j), 0);
      const good = vectors.map((v) => R.every((r) => valueOf(v, r) === 1));
      if (masks.some((m, x) => good[x] && !holds(f, m))) return `K3 (1) on ${text()}, ${R}`;
      let found = false;
      for (let t = 0; t < 1 << n; t++) {
        if (!holds(f, t)) continue;
        found = true;
        if (seen) seen.models++;
        const x = (t >> 1) & (vectors.length - 1);
        if (!good[x] || ((masks[x]! ^ t) & inCone) !== 0) return `K3 (2) on ${text()}, ${R}`;
      }
      if (found !== good.includes(true)) return `K3 on ${text()}, ${R}`;
      if (!found) {
        const steps: Step[] = [];
        if (!refute(liveOf(f), f.length + 1, steps, upTo(n)) || !checkLrat(f, Int32Array.from(stream(steps))).accepted) return `no accepted refutation of ${text()}, ${R}`;
      }

      // K4: a CNF over declared uses, satisfiable exactly when it is over the nodes; the leaves of each model satisfy it
      const uses = literals(1 + rnd(4)), phi = Array.from({ length: 1 + rnd(3) }, () => Array.from({ length: 1 + rnd(2) }, () => pick(rnd, uses)));
      const e = api.encodeFast(g, uses), cnf = [...e.clauses];
      // the variables that it says it has are those of its clauses and of the literals it answers for
      const marked = upTo(2 * n).flatMap((l) => { try { const x = e.of(l - 1); return typeof x === "number" ? [Math.abs(x)] : []; } catch { return []; } });
      if (e.variables !== new Set([...marked, ...e.clauses.flat().map(Math.abs)]).size || e.variables !== Math.max(0, ...marked)) return `K4: ${e.variables} variables, on ${text()}, ${uses}`;
      if (e.clauses.some((c) => new Set(c.map(Math.abs)).size < c.length)) return `K4: a clause repeats a variable, on ${text()}, ${uses}`;
      for (const c of phi) {
        const images = c.map(e.of);
        if (!images.includes(true)) cnf.push(images.filter((l) => typeof l === "number"));
      }
      // the variable of each leaf that is marked, in one of its polarities
      const names = upTo(g.leaves).map((leaf) => {
        for (const l of [2 * leaf, 2 * leaf + 1]) { try { return Math.abs(e.of(l) as number); } catch { /* not marked */ } }
        return 0;
      });
      const holdsAt = vectors.map((v) => phi.every((c) => c.some((l) => valueOf(v, l) === 1)));
      let any = false;
      for (let t = 0; t < 1 << e.variables; t++) {
        if (!holds(cnf, t)) continue;
        any = true;
        if (seen) seen.fastModels++;
        if (!holdsAt[names.reduce((x, name, j) => x | (name > 0 ? ((t >> (name - 1)) & 1) << j : 0), 0)]) return `K4: a model whose leaves do not satisfy the CNF, on ${text()}, ${JSON.stringify(phi)}`;
      }
      if (any !== holdsAt.includes(true)) return `K4 on ${text()}, ${JSON.stringify(phi)}`;
      if (seen) { seen.aigs++; if (!found) seen.unsat++; if (uses.some((u) => typeof e.of(u) === "boolean")) seen.folded++; }
    } catch (error) { return `${(error as Error).message}, on ${text()}`; }
  }
  return null;
}

console.log("[K3 and K4 on small AIGs, by enumeration]");
{
  const seen: Seen = { aigs: 0, models: 0, unsat: 0, folded: 0, fastModels: 0 }, wrong = small(real, 5, 1500, seen);
  line(wrong === null && seen.unsat > 200 && seen.folded > 100, `${seen.aigs} AIGs with constraints and with a CNF over declared uses: ${seen.models} models of the reference CNF give the value of every node of the cone, ${seen.unsat} CNFs refuted and accepted, ${seen.fastModels} models of the fast one satisfy the CNF at their leaves, ${seen.folded} with a use that is constant${wrong ? `: ${wrong}` : ""}`);
}

console.log("[larger AIGs, with a solver]");
{
  const rnd = rng(6);
  let sat = 0, unsat = 0, most = 0, ands = 0, stubs = 0;
  const few = { sat: 0, unsat: 0 }; // the solver's answers on the smaller ones
  const widest: Record<string, number> = {}; // the queries of each encoding and answer whose cone has 12 inputs
  const wrong: string[] = [];
  for (let i = 0; i < 100; i++) {
    // two circuits of the same function, the second with every AND written in another way, so that they can only be told
    // apart by their leaves; "they differ" has no solution, and a constraint on one of them may have some
    const large = i >= 60, wide = !large && i % 20 < 2, leaves = wide ? 12 : large ? 7 + rnd(3) : 3 + rnd(6);
    const first = wide ? wideAig(rnd, leaves, 30) : randomAig(rnd, leaves, large ? 150 + rnd(180) : 20 + rnd(60)), n = tseitin.nodes(first);
    const same = [...first.ands], image = Array.from({ length: n }, (_, j) => (j <= leaves ? 2 * j : 0)), of = (l: number): number => image[l >> 1]! ^ (l & 1);
    const and = (a: number, b: number): number => { same.push(a, b); return 2 * (leaves + same.length / 2); };
    for (let k = 0; k < first.ands.length; k += 2) {
      const a = of(first.ands[k]!), b = of(first.ands[k + 1]!); // a b = a and not (a and not b)
      image[1 + leaves + k / 2] = and(a, and(a, b ^ 1) ^ 1);
    }
    const g: Aig = { leaves, ands: Int32Array.from(same) }, r = 2 * (n - 1 - rnd(3)) + rnd(2);
    if (!large && tseitin.nodes(g) > 201 + leaves) continue;
    const R = i % 2 === 0 ? [r, of(r) ^ 1] : [r, 2 * (leaves + 1 + rnd(n - leaves - 1)) + rnd(2)];
    const satisfied = Array.from({ length: 1 << leaves }, (_, x) => x).some((x) => { const v = evaluate(g, upTo(leaves).map((j) => (x >> (j - 1)) & 1)); return R.every((l) => valueOf(v, l) === 1); });
    const e = fast.encodeFast(g, R), units = R.map(e.of), folded = units.includes(false);
    const name = (leaf: number): number => { for (const l of [2 * leaf, 2 * leaf + 1]) { try { return Math.abs(e.of(l) as number); } catch { /* not marked */ } } return 0; };
    const encodings: [string, Clauses, number[]][] = [["reference", tseitin.reference(g, R), upTo(leaves).map((j) => j + 1)]];
    if (!folded) encodings.push(["fast", [...e.clauses, ...units.filter((u) => typeof u === "number").map((u) => [u])], upTo(leaves).map(name)]);
    else if (satisfied) wrong.push(`${i}: a use folded to false`);
    // the stub needs to know which variables are the leaves
    const runs = encodings.flatMap(([which, cnf, names]) => [solveWithProof, ...(wide || (!large && i % 5 === 0) ? [solveOn(names.filter((v) => v > 0))] : [])].map((solve) => [which, cnf, names, solve] as const));
    for (const [which, cnf, names, solve] of runs) {
      const s = solve(cnf);
      const stub = solve !== solveWithProof;
      if (stub) stubs++;
      if (!stub && !large && s.result !== "unknown") few[s.result]++;
      if (s.result === "sat") {
        sat++;
        const v = evaluate(g, names.map((x) => x > 0 && s.model[x - 1]! > 0));
        if (!satisfied || !cnf.every((c) => c.some((l) => s.model[Math.abs(l) - 1] === Math.sign(l))) || !R.every((l) => valueOf(v, l) === 1)) wrong.push(`${i}: a model of the ${which} CNF`);
      } else if (s.result === "unsat") {
        unsat++;
        if (satisfied || !checkLrat(cnf, s.proof).accepted) wrong.push(`${i}: the refutation of the ${which} CNF`);
      } else wrong.push(`${i}: no answer`);
      most = Math.max(most, variablesOf(cnf));
      if (cone(g, R).subarray(1, 1 + leaves).filter((x) => x !== 0).length === 12) { const k = `${which} ${s.result}${stub ? ", by the stub" : ""}`; widest[k] = (widest[k] ?? 0) + 1; }
    }
    ands += g.ands.length / 2;
  }
  line(wrong.length === 0 && sat > 40 && unsat > 100 && stubs > 15 && most > 700 && few.sat > 15 && few.unsat > 50 && ["reference sat", "reference unsat", "fast sat", "fast unsat"].every((k) => widest[k]! > 0 && widest[`${k}, by the stub`]! > 0), `AIGs of up to 12 inputs (${JSON.stringify(widest)} with all 12 in the cone; ${ands} ANDs, CNFs of up to ${most} variables), both encodings: ${sat} models satisfy the constraint, ${unsat} refutations are accepted, each answer is that of the enumeration; ${stubs} of the answers are the stub's${wrong.length ? `: ${wrong.join("; ")}` : ""}`);
}

console.log("[the two misuses of 5.3]");
{
  const g: Aig = { leaves: 2, ands: Int32Array.of(2, 4) }, e = fast.encodeFast(g, [6]), x = e.of(6) as number;
  let refused = "";
  try { e.of(7); } catch (error) { refused = (error as Error).message; }
  // a = b = 1 and g = 0: a model of the clauses with -g, and at its leaves g is true
  const t = (1 << (Math.abs(e.of(2) as number) - 1)) | (1 << (Math.abs(e.of(4) as number) - 1));
  line(holds([...e.clauses, [-x]], t) && valueOf(evaluate(g, [1, 1]), 6) === 1 && refused.includes("not marked"), "a AND b used positively only: its complement has a model that is wrong at the leaves, and `of` refuses it; the variable of an inner node is not its value");
}

// ---- 7.4: the inputs ----

const i32 = (...a: number[]): Int32Array => Int32Array.from(a);
const and = (): Aig => ({ leaves: 2, ands: i32(2, 4) });
interface Case { name: string; run: (api: Api) => unknown; want: string }
const cases: Case[] = [];
for (const fn of ["reference", "encodeFast"] as const) {
  const refuse = (name: string, aig: () => unknown, roots: () => unknown, want: string): void => { cases.push({ name: `${fn}: ${name}`, run: (api) => (api[fn] as (a: unknown, r: unknown) => unknown)(aig(), roots()), want }); };
  const NOT_ARRAY = "not an array of 32-bit integers", SHAPE = "the AIG is not well formed", ROOT = fn === "reference" ? "a root is not a literal" : "a use is not a literal";
  for (const [name, r] of [["too large by one", 8], ["far too large", 9999], ["negative", -1]] as const) refuse(`a root that is ${name}`, and, () => [r], ROOT);
  const ARRAYS: [string, () => unknown][] = [
    ["missing", () => undefined], ["null", () => null], ["a string", () => "22"], ["with 2^32 + 2", () => [2 ** 32 + 2, 2]], ["with NaN", () => [NaN, 2]], ["with 1.5", () => [1.5, 2]], ["with a string", () => ["2", 2]],
    ["with a bigint", () => [2n, 2]], ["with a hole", () => new Array(2)], ["of length -1", () => withLength([2, 2], -1)], ["of length 0.5", () => withLength([2, 2], 0.5)], ["of length NaN", () => withLength([2, 2], NaN)], ["of length 2^31", () => withLength([2, 2], 2 ** 31)],
  ];
  for (const [name, a] of ARRAYS) {
    refuse(`roots ${name}`, and, a, NOT_ARRAY);
    refuse(`ANDs ${name}`, () => ({ leaves: 1, ands: a() }), () => [2], NOT_ARRAY);
  }
  for (const [name, leaves, ands] of [["negative leaves", -1, []], ["half a leaf", 0.5, []], ["leaves that are a string", "1", []], ["2^30 leaves", 2 ** 30, []], ["2^30 - 1 leaves", 2 ** 30 - 1, []], ["an odd number of fanins", 1, [2]], ["a negative fanin", 1, [-2, 1]], ["a fanin that is the node itself", 1, [4, 1]], ["a node that is the AND of its complement and true", 1, [5, 1]], ["a second fanin that comes later", 2, [2, 8, 2, 4]]] as [string, unknown, number[]][]) {
    refuse(name, () => ({ leaves, ands: Int32Array.from(ands) }), () => [], SHAPE);
  }
}
for (const [name, l, want] of [["too large", 8, "not a literal"], ["negative", -1, "not a literal"], ["2^32 + 6", 2 ** 32 + 6, "not a literal"], ["a fraction", 6.5, "not a literal"], ["not marked", 7, "not marked"], ["a marked fanin", 2, "1"], ["constant", 1, "true"]] as const) {
  cases.push({ name: `of: a literal that is ${name}`, run: (api) => api.encodeFast(and(), [6]).of(l), want });
}
cases.push({ name: "of: a use that is folded", run: (api) => api.encodeFast({ leaves: 1, ands: i32(2, 3) }, [4]).of(4), want: "false" });
const show = (f: () => unknown): string => { try { return JSON.stringify(f()); } catch (e) { return (e as Error).message; } };
const answers = (api: Api): string[] => cases.map((c) => show(() => c.run(api)));

console.log("[7.4: the inputs]");
{
  const got = answers(mutant("tseitin", [])), wrong = cases.filter((c, i) => (c.want.includes(" ") ? !got[i]!.includes(c.want) : got[i] !== c.want));
  line(wrong.length === 0, `${cases.length} inputs, each with its refusal${wrong.map((c) => `; ${c.name}: ${got[cases.indexOf(c)]}`).join("")}`);
  for (const fn of ["reference", "encodeFast"] as const) {
    const reads: string[] = [];
    real[fn](spy(reads, { leaves: 2, ands: i32(2, 4, 6, 3) }, "aig"), spy(reads, [8, 5], "roots"));
    line(reads.length > 8 && twice(reads).length === 0, `${fn}: ${reads.length} reads of the arguments, none twice${twice(reads).length ? `: ${twice(reads).join(", ")}` : ""}`);
  }
}

console.log("[the mutations]");
{
  const wrongCode: [string, "tseitin" | "fast", Edit][] = [
    ["reference: the first clause missing", "tseitin", ["[-x, lit(name, a)], ", ""]],
    ["reference: the second clause missing", "tseitin", [", [-x, lit(name, b)]", ""]],
    ["reference: the third clause missing", "tseitin", [", [x, -lit(name, a), -lit(name, b)]", ""]],
    ["reference: a sign of the first clause", "tseitin", ["[-x, lit(name, a)]", "[-x, -lit(name, a)]"]],
    ["reference: a sign of the second clause", "tseitin", ["[-x, lit(name, b)]", "[-x, -lit(name, b)]"]],
    ["reference: a sign of the third clause", "tseitin", ["[x, -lit(name, a),", "[x, lit(name, a),"]],
    ["reference: the name of the node in the third clause", "tseitin", ["[x, -lit(name, a),", "[-x, -lit(name, a),"]],
    ["reference: the complement of a literal lost", "tseitin", ["(l & 1 ? -name[l >> 1]! : name[l >> 1]!)", "name[l >> 1]!"]],
    ["reference: the constant is not false", "tseitin", ["[[-1]]", "[]"]],
    ["reference: no unit for the roots", "tseitin", ["for (const r of roots) out.push([lit(name, r)]);", ""]],
    ["reference: the cone stops at the first fanin", "tseitin", ["    need[b >> 1] = 1;\n", ""]],
    ["fast: the marks of a negative use not complemented", "fast", ["use(fanin(n, k) ^ 1)", "use(fanin(n, k))"]],
    ["fast: the polarity of a complemented literal lost", "fast", ["|= l & 1 ? 2 : 1; };", "|= 1; };"]],
    ["fast: a AND a is false", "fast", ["a === (b ^ 1)", "a === b"]],
    ["fast: a AND NOT a not folded", "fast", [" || a === (b ^ 1)", ""]],
    ["fast: 0 AND b not folded", "fast", ["a === 0 || ", ""]],
    ["fast: a AND 0 not folded", "fast", ["|| b === 0 ", ""]],
    ["fast: 1 AND b is 1", "fast", ["if (a === 1 || a === b) rep[n] = b;", "if (a === 1 || a === b) rep[n] = a;"]],
    ["fast: a AND 1 is 1", "fast", ["if (b === 1) rep[n] = a;", "if (b === 1) rep[n] = b;"]],
    ["fast: a positive clause missing", "fast", ["[-x, a], [-x, b]", "[-x, a]"]],
    ["fast: a sign of a positive clause", "fast", ["[-x, a], [-x, b]", "[x, a], [-x, b]"]],
    ["fast: a sign of the negative clause", "fast", ["[x, -a, -b]", "[x, -a, b]"]],
    ["fast: the clauses of the two polarities exchanged", "fast", ["if (mark[n]! & 2) clauses.push", "if (mark[n]! & 1) clauses.push"]],
    ["fast: a complemented constant loses its sign", "fast", ["return r === 1;", "return false;"]],
  ];
  const missed: string[] = [];
  for (const [name, file, edit] of wrongCode) if (small(mutant(file, [edit]), 5, 1500) === null) missed.push(name);
  line(missed.length === 0, `${wrongCode.length} mutations of the encodings, each found on the small AIGs${missed.length ? `; not found: ${missed.join("; ")}` : ""}`);

  // without the order rule, the node 2 = NOT 2 AND true is taken, and both it and its complement are refuted
  const cyclic: Aig = { leaves: 1, ands: i32(5, 1) }, unordered = mutant("tseitin", [[" || g.ands[k]! >= 2 * own", ""]]);
  const refuted = [4, 5].filter((r) => { const f = unordered.reference(cyclic, [r]), s = solveOn([1, 2, 3])(f); return s.result === "unsat" && checkLrat(f, s.proof).accepted; });
  line(refuted.length === 2, "without the order rule of `wellFormed`, the cyclic node of 3.1 is taken, and it and its complement are both refuted");

  const S = "tseitin", F = "fast";
  const inputs: ["tseitin" | "fast", Edit][] = [
    [S, ['typeof a !== "object" || ', ""]], [S, [" || a === null", ""]], [S, ["!Number.isInteger(n) || ", ""]], [S, ["n < 0 || ", ""]], [S, [" || n >= 2 ** 31", ""]],
    [S, ['typeof v !== "number" || ', ""]], [S, [" || (v | 0) !== v", ""]], [S, ["!Number.isInteger(g.leaves) || ", ""]], [S, ["g.leaves < 0 || ", ""]], [S, [" || g.ands.length % 2 !== 0", ""]],
    [S, ["  if (nodes(g) > 2 ** 30 - 1) return false;\n", ""]], [S, ["nodes(g) > 2 ** 30 - 1", "nodes(g) > 2 ** 30"]], [S, ["g.ands[k]! < 0 || ", ""]], [S, [" || g.ands[k]! >= 2 * own", ""]], [S, [">= 2 * own", "> 2 * own"]],
    [S, ["Number.isInteger(l) && ", ""]], [S, ["l >= 0 && ", ""]], [S, [" && l < 2 * nodes(g)", ""]], [S, ["l < 2 * nodes(g)", "l <= 2 * nodes(g)"]],
    [S, ["ands === undefined || ", ""]], [S, [" || roots === undefined", ""]], [S, ["if (!wellFormed(g)) throw", "if (false) throw"]], [S, ["if (!roots.every((r) => isLiteral(g, r))) throw", "if (false) throw"]],
    [F, ["ands === undefined || ", ""]], [F, [" || uses === undefined", ""]], [F, ["if (!wellFormed(g)) throw", "if (false) throw"]], [F, ["if (!uses.every((u) => isLiteral(g, u))) throw", "if (false) throw"]],
    [F, ["if (!isLiteral(g, l)) throw", "if (false) throw"]], [F, ["if ((mark[r >> 1]! & (r & 1 ? 2 : 1)) === 0) throw", "if (false) throw"]],
  ];
  const base = answers(mutant("tseitin", []));
  const alive = inputs.filter(([file, edit]) => { const got = answers(mutant(file, [edit])); return got.every((x, i) => x === base[i]); });
  line(alive.length === 0, `${inputs.length} mutations of the input checks: each changes the answer to an input${alive.length ? `; not found: ${alive.map(([, [from]]) => from).join("; ")}` : ""}`);
}
end();
