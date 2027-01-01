// One solve with proof logging, on a solver of its own (docs/design/0.3-m0-solver.md, 5.3; decision Q5).
import { CdclSolver, MAX_VARS } from "./solver.js";
import type { SolverOptions } from "./solver.js";
import type { Clauses, ProofResult } from "./types.js";

/** Solves the clauses. After "unsat" the proof is the checker's stream, for these clauses in this order; after "sat"
 *  model[v - 1] is 1 or -1, for each variable v up to the largest that occurs. "unknown" only at a limit of the solver.
 *  It does not change its argument. A number that is no literal, or a lack of memory, is an exception. */
export function solveWithProof(clauses: Clauses, options: SolverOptions = {}): ProofResult {
  const solver = new CdclSolver({ ...options, proof: true });
  let vars = 0;
  for (const c of clauses) {
    let top = 0;
    for (const l of c) {
      if (!Number.isInteger(l) || l === 0 || Math.abs(l) > MAX_VARS) throw new RangeError(`not a literal: ${String(l)}`);
      top = Math.max(top, Math.abs(l));
    }
    while (vars < top) vars = solver.newVar();
    solver.addClause(c);
  }
  const result = solver.solve();
  if (result === "unsat") return { result, proof: solver.takeProof() };
  if (result === "sat") return { result, model: Int8Array.from({ length: vars }, (_, i) => (solver.value(i + 1) ? 1 : -1)) };
  return { result };
}
