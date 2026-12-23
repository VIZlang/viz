// The types that the parts of the solver share (docs/design/0.3-m0-solver.md, section 5.3). Types only: no code.

/** A literal is a DIMACS integer: a variable from 1, negative for its complement; never 0. */
export type Literal = number;
/** The clauses of a formula, in order. The checker's id of a clause is its index plus 1. */
export type Clauses = readonly (readonly Literal[])[];

export type Answer = "sat" | "unsat" | "unknown";

/** A budget counts work, never time, so that a budget hit is the same on every machine. The answer is "unknown" once one
 *  of its counts is reached. It is looked at after each conflict and before each decision, so a call can pass it by the
 *  propagation of one level; and what level 0 holds when a call begins is propagated, and simplified, whatever the budget:
 *  that work is at most linear in the literals of the clauses held. */
export interface Budget { conflicts?: number; propagations?: number; ticks?: number }

export interface SolverStats {
  /** conflicts found, those at level 0 included */
  conflicts: number;
  decisions: number;
  /** literals taken from the trail and propagated */
  propagations: number;
  /** watches visited: the solver's measure of work */
  ticks: number;
  restarts: number;
  /** passes over the learned clauses, and how many clauses they removed */
  reductions: number;
  reduced: number;
  /** passes at level 0, the clauses they removed (satisfied) and those they shortened */
  simplifications: number;
  satisfied: number;
  strengthened: number;
  /** literals of the learned clauses, and those that minimization removed from them */
  learnedLiterals: number;
  minimizedLiterals: number;
  /** clauses held now: given (a tautology is not held) and learned (a learned unit is a level-0 literal, not a clause) */
  clauses: number;
  learned: number;
}

export interface Solver {
  /** the next variable, from 1 */
  newVar(): number;
  /** between calls; the clause's input id is its order */
  addClause(lits: readonly Literal[]): void;
  solve(assumptions?: readonly Literal[], budget?: Budget): Answer;
  /** after "sat": the model (undefined: not assigned) */
  value(lit: Literal): boolean | undefined;
  /** after "unsat" under assumptions: the failed assumptions */
  core(): number[];
  /** whether an assumption is in the core */
  failed(lit: Literal): boolean;
  /** a preferred phase */
  setPhase(lit: Literal): void;
  /** kept for later inprocessing (section 3.7) */
  freeze(v: number): void;
  melt(v: number): void;
  stats(): SolverStats;
}

/** The answer of a one-shot solve with proof logging. The proof is the checker's stream (section 2.3). */
export type ProofResult = { result: "sat"; model: Int8Array } | { result: "unsat"; proof: Int32Array } | { result: "unknown" };
export type SolveWithProof = (clauses: Clauses) => ProofResult;
