// The interface of the SAT solver (docs/design/0.3-m0-solver.md, 5.3). Literals are DIMACS integers.

export type Answer = "sat" | "unsat" | "unknown";

/** Bounds of one call of `solve`, in the solver's own work and never in time, so that a hit is the same everywhere. */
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
  addClause(lits: readonly number[]): void;
  solve(assumptions?: readonly number[], budget?: Budget): Answer;
  /** after "sat": the model (undefined: not assigned) */
  value(lit: number): boolean | undefined;
  /** after "unsat" under assumptions: the failed assumptions */
  core(): number[];
  /** whether an assumption is in the core */
  failed(lit: number): boolean;
  /** a preferred phase */
  setPhase(lit: number): void;
  /** kept for later inprocessing (3.7) */
  freeze(v: number): void;
  melt(v: number): void;
  stats(): SolverStats;
}
