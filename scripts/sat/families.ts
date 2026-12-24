// The generated instances of the solver's gates (docs/design/0.3-m0-solver.md, 6.1, 6.2 and 6.4): structured formulas and
// BMC unrollings of small models. All come from a seed or a size. Each has an answer that no solver gave, by
// construction or by an explicit search of the model's states, but for the random 3-SAT formulas that are not planted (20
// problems of `smoke`, 5 of `baseline`): those have no known answer, and only a model or a proof, and other solvers, judge ours.
import { evaluate, Graph, not, valueOf } from "../../packages/vizlang/src/aig/graph.js";
import { aigOf, unroll, type Sequential } from "../../packages/vizlang/src/aig/model.js";
import { reference } from "../../packages/vizlang/src/trusted/tseitin.js";
import { parity, pigeonhole, random, random3, type Known } from "../../packages/vizlang/test/sat-cnf.js";
import { plain, type Answer, type Problem } from "./problem.js";

type Rnd = (n: number) => number;
const upTo = (n: number): number[] => Array.from({ length: n }, (_, i) => i);

// ---- formulas ----

/** An order of n elements in which each has a smaller one: none exists. Without that clause for the last element, one
 *  does. Short refutations exist, which need clauses learned in the right order. */
export function ordering(n: number, sat: boolean): Known {
  // the variable of i < j, for i < j as numbers; its complement is j < i
  const less = (i: number, j: number): number => (i < j ? (j * (j - 1)) / 2 + i + 1 : -((i * (i - 1)) / 2 + j + 1));
  const clauses: number[][] = [];
  for (const i of upTo(n)) if (!sat || i < n - 1) clauses.push(upTo(n).filter((j) => j !== i).map((j) => less(j, i)));
  for (const i of upTo(n)) for (const j of upTo(n)) for (const k of upTo(n)) if (i !== j && j !== k && i !== k && i < k) clauses.push([-less(i, j), -less(j, k), less(i, k)]);
  return { vars: (n * (n - 1)) / 2, clauses, answer: sat ? "sat" : "unsat" };
}

/** A parity constraint on each vertex of a connected graph of degree 3, a variable for each edge: the sum of the vertices'
 *  parities is 0 in every assignment, so the formula is satisfiable exactly when the charges sum to 0. */
export function tseitinGraph(half: number, sat: boolean, seed: number): Known {
  const rnd = random(seed), n = 2 * half, edges: [number, number][] = upTo(n).map((v) => [v, (v + 1) % n]);
  const order = upTo(n);
  for (let i = n - 1; i > 0; i--) { const j = rnd(i + 1), t = order[i]!; order[i] = order[j]!; order[j] = t; }
  for (let i = 0; i < n; i += 2) edges.push([order[i]!, order[i + 1]!]);
  const charge = upTo(n).map(() => rnd(2));
  if ((charge.reduce((a, b) => a + b, 0) % 2 === 0) !== sat) charge[0]! ^= 1;
  const clauses = upTo(n).flatMap((v) => {
    const at = edges.flatMap(([a, b], e) => (a === v || b === v ? [e + 1] : []));
    // leaves out each assignment of the three edges whose parity is not the charge
    return upTo(8).filter((x) => ((x ^ (x >> 1) ^ (x >> 2)) & 1) !== charge[v]).map((x) => at.map((e, i) => ((x >> i) & 1 ? -e : e)));
  });
  return { vars: edges.length, clauses, answer: sat ? "sat" : "unsat" };
}

type Word = number[];
const leavesOf = (g: Graph, n: number): Word => upTo(n).map(() => g.leaf());
/** x + y, carry by carry; the carry into bit `stuck` is 0 */
function ripple(g: Graph, x: Word, y: Word, stuck = -1): Word {
  let c = 0;
  return x.map((a, i) => {
    if (i === stuck) c = 0;
    const b = y[i]!, half = g.xor(a, b), sum = g.xor(half, c);
    c = g.or(g.and(a, b), g.and(half, c));
    return sum;
  });
}
/** x + y, where each half is computed for both carries into it and then chosen */
function select(g: Graph, x: Word, y: Word): Word {
  const add = (from: number, to: number, carry: number): { sum: Word; carry: number } => {
    if (to - from === 1) {
      const a = x[from]!, b = y[from]!, half = g.xor(a, b);
      return { sum: [g.xor(half, carry)], carry: g.or(g.and(a, b), g.and(half, carry)) };
    }
    const mid = (from + to) >> 1, low = add(from, mid, carry), zero = add(mid, to, 0), one = add(mid, to, 1);
    return { sum: [...low.sum, ...zero.sum.map((s, i) => g.mux(low.carry, one.sum[i]!, s))], carry: g.mux(low.carry, one.carry, zero.carry) };
  };
  return add(0, x.length, 0).sum;
}
/** the product of x and y, a row for each bit of x; `fault`: without the lowest product of bits */
function multiply(g: Graph, x: Word, y: Word, fault = false): Word {
  const width = x.length + y.length;
  return x.reduce((sum: Word, a, i) => ripple(g, sum, upTo(width).map((k) => (y[k - i] === undefined || (fault && k === 0) ? 0 : g.and(a, y[k - i]!)))), upTo(width).map(() => 0));
}
/** whether two circuits with the same inputs can differ */
function miter(g: Graph, a: Word, b: Word, answer: Answer): Known {
  const { aig, roots } = g.compact([a.reduce((any, l, i) => g.or(any, g.xor(l, b[i]!)), 0)]);
  const clauses = reference(aig, roots);
  return { vars: 1 + aig.leaves + aig.ands.length / 2, clauses, answer };
}
/** Two adders of n bits. With the carry into bit `stuck` >= 1 lost in one of them, both inputs 2^(stuck - 1) show it. */
export function adders(n: number, stuck = -1): Known {
  const g = new Graph(), x = leavesOf(g, n), y = leavesOf(g, n);
  return miter(g, ripple(g, x, y, stuck), select(g, x, y), stuck < 1 ? "unsat" : "sat");
}
/** x y and y x, of n bits each; with a fault, 1 times 1 shows it. */
export function multipliers(n: number, fault: boolean): Known {
  const g = new Graph(), x = leavesOf(g, n), y = leavesOf(g, n);
  return miter(g, multiply(g, x, y), multiply(g, y, x, fault), fault ? "sat" : "unsat");
}

// ---- models ----

/** A model with one bad literal, and the steps at which a run can be in it. */
export interface KnownModel { name: string; model: Sequential; badAt: (step: number) => boolean }

/** Builds a model: `body` gives, from the literals of the inputs and the latches, those of the next state and of bad. */
function sequential(inputs: number, init: number[], body: (g: Graph, x: Word, s: Word) => { next: Word; bad: number }): Sequential {
  const g = new Graph(), x = leavesOf(g, inputs), s = leavesOf(g, init.length), { next, bad } = body(g, x, s);
  const { aig, roots } = g.compact([...next, bad]);
  return { inputs, next: Int32Array.from(roots.slice(0, -1)), init: Int32Array.from(init), ands: aig.ands, outputs: new Int32Array(0), bad: Int32Array.of(roots.at(-1)!), constraints: new Int32Array(0) };
}
const zeros = (n: number): number[] => upTo(n).map(() => 0);
const equals = (g: Graph, s: Word, value: number): number => s.reduce((all, l, i) => g.and(all, (value >> i) & 1 ? l : not(l)), 1);
const plusOne = (g: Graph, s: Word, when: number): Word => { let c = when; return s.map((l) => { const sum = g.xor(l, c); c = g.and(l, c); return sum; }); };
const minusOne = (g: Graph, s: Word, when: number): Word => { let c = when; return s.map((l) => { const d = g.xor(l, c); c = g.and(not(l), c); return d; }); };

/** A counter that an input lets go on; bad when it is `target`: at step `target` for the first time, and then for ever. */
export const counter = (bits: number, target: number): KnownModel => ({
  name: `counter of ${bits} bits to ${target}`, badAt: (k) => k >= target,
  model: sequential(1, zeros(bits), (g, [go], s) => ({ next: plusOne(g, s, go!), bad: equals(g, s, target) })),
});
/** Two shift registers with the same input; bad when their last bits differ. `fault`: a second input flips what the second
 *  register reads. */
export const shiftPair = (n: number, fault: boolean): KnownModel => ({
  name: `two shift registers of ${n}${fault ? ", one with a fault" : ""}`, badAt: (k) => fault && k >= n,
  model: sequential(2, zeros(2 * n), (g, [x, flip], s) => ({
    next: [x!, ...s.slice(0, n - 1), fault ? g.xor(x!, flip!) : x!, ...s.slice(n, 2 * n - 1)], bad: g.xor(s[n - 1]!, s[2 * n - 1]!),
  })),
});
/** A ring where one station has the token and passes it on when an input says so; bad when two neighbours have one. */
export const ring = (n: number, copies: boolean): KnownModel => ({
  name: `a ring of ${n}${copies ? ", which copies the token" : ""}`, badAt: (k) => copies && k >= 1,
  model: sequential(1, [1, ...zeros(n - 1)], (g, [go], s) => ({
    next: s.map((l, i) => { const before = s[(i + n - 1) % n]!; return copies ? g.or(l, g.and(go!, before)) : g.mux(go!, before, l); }),
    bad: s.reduce((any, l, i) => g.or(any, g.and(l, s[(i + 1) % n]!)), 0),
  })),
});
/** A queue of 2^bits places: a count that a write raises and a read lowers. Bad when it is over the places. A write to a
 *  full queue is refused, unless `unguarded`. */
export const queue = (bits: number, unguarded: boolean): KnownModel => ({
  name: `a queue of ${2 ** bits}${unguarded ? ", unguarded" : ""}`, badAt: (k) => unguarded && k >= 2 ** bits + 1,
  model: sequential(2, zeros(bits + 2), (g, [write, read], s) => {
    const full = equals(g, s, 2 ** bits), empty = equals(g, s, 0);
    const up = g.and(write!, unguarded ? not(equals(g, s, 2 ** (bits + 2) - 1)) : not(full)), down = g.and(read!, not(empty));
    return { next: minusOne(g, plusOne(g, s, g.and(up, not(down))), g.and(down, not(up))), bad: g.and(not(full), g.or(s[bits]!, s[bits + 1]!)) };
  }),
});
/** The steps up to `depth` at which some run of the model is in its first bad literal, with the constraints true so far:
 *  by going through every state and every input. */
export function explicit(m: Sequential, depth: number): boolean[] {
  const aig = aigOf(m), latches = m.next.length, bits = (x: number, n: number): number[] => upTo(n).map((i) => (x >> i) & 1);
  let at = new Set(upTo(1 << latches).filter((s) => m.init.every((v, i) => v === -1 || v === ((s >> i) & 1))));
  return upTo(depth + 1).map(() => {
    const next = new Set<number>();
    let bad = false;
    for (const s of at) for (const x of upTo(1 << m.inputs)) {
      const v = evaluate(aig, [...bits(x, m.inputs), ...bits(s, latches)]);
      if (m.constraints.some((l) => valueOf(v, l) === 0)) continue;
      if (valueOf(v, m.bad[0]!) === 1) bad = true;
      next.add(m.next.reduce((t, l, i) => t | (valueOf(v, l) << i), 0));
    }
    at = next;
    return bad;
  });
}
/** A model drawn at random, with free latches and constraints. */
export function randomModel(rnd: Rnd, seed: string, depth: number): KnownModel {
  const latches = 2 + rnd(4), inputs = 1 + rnd(2), leaves = latches + inputs, count = 4 + rnd(14), ands: number[] = [];
  for (const k of upTo(count)) ands.push(...[rnd(2 * (1 + leaves + k)), rnd(2 * (1 + leaves + k))].sort((a, b) => b - a));
  const literals = (n: number): Int32Array => Int32Array.from({ length: n }, () => rnd(2 * (1 + leaves + count)));
  const model: Sequential = { inputs, next: literals(latches), init: Int32Array.from({ length: latches }, () => [0, 0, 1, -1][rnd(4)]!), ands: Int32Array.from(ands), outputs: new Int32Array(0), bad: literals(1), constraints: literals(rnd(3)) };
  const answers = explicit(model, depth);
  return { name: `random model ${seed}`, model, badAt: (k) => answers[k]! };
}

/** BMC as M1 will do it: the clauses of step k and its constraints, then the query that assumes bad at step k. Node n of
 *  the unrolling is the variable n + 1, as in the reference encoding. */
export function bmc({ name, model, badAt }: { name: string; model: Sequential; badAt: ((step: number) => boolean) | null }, depth: number): Problem {
  const g = new Graph(), frames = unroll(model, depth, g), roots = frames.flatMap((f) => [f.bad[0]!, ...f.constraints, ...f.latches]);
  const { aig, roots: to } = g.compact(roots), problem: Problem = { name: `${name}, to step ${depth}`, variables: 1 + aig.leaves + aig.ands.length / 2, clauses: [[-1]], queries: [] };
  const cnf = (l: number): number => (l & 1 ? -1 : 1) * ((l >> 1) + 1);
  let at = 0, done = 1 + aig.leaves; // the nodes whose clauses are in
  for (const [k, f] of frames.entries()) {
    const [bad, ...rest] = to.slice(at, (at += 1 + f.constraints.length + f.latches.length)), constraints = rest.slice(0, f.constraints.length);
    // the cone of a root has no node after the root; there can be more roots than a call takes arguments
    for (const last = rest.reduce((a, b) => Math.max(a, b), bad!) >> 1; done <= last; done++) {
      const i = 2 * (done - 1 - aig.leaves), x = done + 1, a = cnf(aig.ands[i]!), b = cnf(aig.ands[i + 1]!);
      problem.clauses.push([-x, a], [-x, b], [x, -a, -b]);
    }
    for (const c of constraints) problem.clauses.push([cnf(c)]);
    problem.queries.push({ clauses: problem.clauses.length, assumptions: [cnf(bad!)], known: badAt ? (badAt(k) ? "sat" : "unsat") : null });
  }
  return problem;
}

// ---- the sets ----

const known = (name: string, f: Known): Problem => plain(name, f.vars, f.clauses, f.answer);

/** Small ones, for npm test. */
export function gate(): Problem[] {
  const rnd = random(21);
  return [
    known("pigeonhole 4 in 4", pigeonhole(4, 4)), known("pigeonhole 5 in 4", pigeonhole(5, 4)),
    known("parity 7, equal", parity(7, true, 1)), known("parity 7, differ", parity(7, false, 1)),
    known("ordering 5", ordering(5, false)), known("ordering 5, one free", ordering(5, true)),
    known("parities of a graph of 8, even", tseitinGraph(4, true, 3)), known("parities of a graph of 8, odd", tseitinGraph(4, false, 3)),
    known("adders of 3", adders(3)), known("adders of 4, a fault", adders(4, 2)),
    known("multipliers of 2", multipliers(2, false)), known("multipliers of 3, a fault", multipliers(3, true)),
    known("planted 3-SAT, 30 variables", random3(30, 126, true, 5)),
    bmc(counter(3, 5), 7), bmc(shiftPair(3, false), 5), bmc(shiftPair(3, true), 5), bmc(ring(4, false), 5), bmc(ring(4, true), 3), bmc(queue(1, false), 5), bmc(queue(1, true), 5),
    ...upTo(40).map((i) => bmc(randomModel(rnd, `${i}`, 4), 4)),
  ];
}
/** For the differential check in CI: seconds for a C solver. */
export function smoke(): Problem[] {
  const rnd = random(22);
  return [
    known("pigeonhole 8 in 7", pigeonhole(8, 7)), known("pigeonhole 20 in 20", pigeonhole(20, 20)),
    known("parity 13, differ", parity(13, false, 2)), known("parity 60, equal", parity(60, true, 4)),
    known("ordering 20", ordering(20, false)), known("ordering 40, one free", ordering(40, true)),
    known("parities of a graph of 24, odd", tseitinGraph(12, false, 1)), known("parities of a graph of 200, even", tseitinGraph(100, true, 2)),
    known("adders of 16", adders(16)), known("adders of 32, a fault", adders(32, 20)),
    known("multipliers of 5", multipliers(5, false)), known("multipliers of 12, a fault", multipliers(12, true)),
    known("planted 3-SAT, 500 variables", random3(500, 2000, true, 5)),
    ...upTo(20).map((i) => known(`3-SAT ${i}, 120 variables`, random3(120, 511, false, 100 + i))),
    bmc(counter(6, 30), 34), bmc(shiftPair(16, false), 24), bmc(shiftPair(16, true), 24), bmc(ring(12, false), 24), bmc(queue(3, false), 20), bmc(queue(3, true), 14),
    ...upTo(100).map((i) => bmc(randomModel(rnd, `${i}`, 12), 12)),
  ];
}
/** For the speed report beside the published instances: growing sizes of the same families. */
export function baseline(): Problem[] {
  return [
    ...[8, 9, 10].map((n) => known(`pigeonhole ${n} in ${n - 1}`, pigeonhole(n, n - 1))),
    ...[20, 40, 60].map((n) => known(`ordering ${n}`, ordering(n, false))),
    ...[12, 16, 20].map((n) => known(`parities of a graph of ${2 * n}, odd`, tseitinGraph(n, false, n))),
    ...[16, 32, 64].map((n) => known(`adders of ${n}`, adders(n))),
    ...[5, 6, 7].map((n) => known(`multipliers of ${n}`, multipliers(n, false))),
    ...upTo(5).map((i) => known(`3-SAT ${i}, 200 variables`, random3(200, 852, false, 200 + i))),
    ...upTo(3).map((i) => known(`planted 3-SAT ${i}, 5000 variables`, random3(5000, 19500, true, 300 + i))),
    bmc(counter(8, 60), 64), bmc(shiftPair(40, false), 60), bmc(ring(30, false), 60), bmc(queue(5, false), 60),
  ];
}
export const SETS: Record<string, () => Problem[]> = { gate, smoke, baseline };
