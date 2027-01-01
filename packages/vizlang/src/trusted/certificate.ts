import { checkLrat, type LratReason } from "./lrat-check.js";
import { gates, isLiteral, lit, nodes, read, wellFormed, type Aig } from "./tseitin.js";

// The leaves of the model are its inputs, then its latches. next[i] is a literal; init[i] is 0, 1 or -1 (free).
export interface Model {
  inputs: number;
  next: Int32Array;
  init: Int32Array;
  ands: Int32Array;
  constraints: Int32Array;
  bad: number;
}
// The leaves of the invariant are the model's latches, in order.
export interface Invariant { leaves: number; ands: Int32Array; output: number }
export type Refute = (clauses: number[][]) => Int32Array | undefined;
export type Certificate =
  | { accepted: true }
  | { accepted: false; reason: "bad_input" }
  | { accepted: false; reason: "no_proof" | LratReason; query: "init" | "step" | "bad" };

export function certify(model: Model, invariant: Invariant, refute: Refute): Certificate {
  // A. The snapshot: each part of the model is read once, then each part of the invariant, before any check. From
  // here on only private values are used, and code that is not trusted runs only inside `refute` and while its proof
  // is read.
  const inputs = model.inputs, next = read(model.next), init = read(model.init), modelAnds = read(model.ands);
  const constraints = read(model.constraints), bad = model.bad;
  const leaves = invariant.leaves, invariantAnds = read(invariant.ands), output = invariant.output;
  if (!next || !init || !modelAnds || !constraints || !invariantAnds) return { accepted: false, reason: "bad_input" };
  if (!Number.isInteger(inputs) || inputs < 0) return { accepted: false, reason: "bad_input" };
  const latches = next.length;
  const M: Aig = { leaves: inputs + latches, ands: modelAnds };
  const I: Aig = { leaves, ands: invariantAnds };
  if (
    !wellFormed(M) || !wellFormed(I) || leaves !== latches || init.length !== latches ||
    !init.every((v) => v === 0 || v === 1 || v === -1) || !next.every((l) => isLiteral(M, l)) ||
    !constraints.every((l) => isLiteral(M, l)) || !isLiteral(M, bad) || !isLiteral(I, output) ||
    nodes(M) + invariantAnds.length > 2 ** 30 - 1 // twice the number of AND nodes: the two copies of the invariant
  ) return { accepted: false, reason: "bad_input" };

  // B. The names: node n of M is variable n + 1; the AND nodes of the two copies of I are fresh variables.
  const size = nodes(M);
  const own = Int32Array.from({ length: size }, (_, n) => n + 1);
  const latch = (i: number): number => own[1 + inputs + i]!;
  const count = I.ands.length / 2;
  const names = (leaf: (i: number) => number, base: number): Int32Array =>
    Int32Array.from({ length: nodes(I) }, (_, n) =>
      n === 0 ? 1 : n <= latches ? leaf(n - 1) : base + (n - latches));
  const here = names(latch, size);
  const there = names((i) => lit(own, next[i]!), size + count);

  // C. The three queries.
  const step = new Int32Array([...constraints, ...next]), last = new Int32Array([...constraints, bad]);
  const root = new Int32Array([output]);
  const q1: number[][] = [[-1]];
  for (let i = 0; i < latches; i++) if (init[i] !== -1) q1.push([init[i] === 1 ? latch(i) : -latch(i)]);
  gates(I, here, root, q1);
  q1.push([-lit(here, output)]);

  const q2: number[][] = [[-1]];
  gates(M, own, step, q2);
  gates(I, here, root, q2);
  gates(I, there, root, q2);
  for (const c of constraints) q2.push([lit(own, c)]);
  q2.push([lit(here, output)], [-lit(there, output)]);

  const q3: number[][] = [[-1]];
  gates(M, own, last, q3);
  gates(I, here, root, q3);
  for (const c of last) q3.push([lit(own, c)]);
  q3.push([lit(here, output)]);

  // D. Each query is refuted by a proof that the checker accepts, for the clauses kept here.
  for (const [query, clauses] of [["init", q1], ["step", q2], ["bad", q3]] as const) {
    const proof = refute(clauses.map((c) => [...c]));
    if (!(proof instanceof Int32Array)) return { accepted: false, reason: "no_proof", query };
    const r = checkLrat(clauses, proof);
    if (!r.accepted) return { accepted: false, reason: r.reason, query };
  }
  return { accepted: true };
}
