// A CDCL SAT solver (docs/design/0.3-m0-solver.md, section 3). It is untrusted: an "unsat" that VIZ relies on is checked
// through its proof, a "sat" by evaluating the clauses.
//
// Between calls the trail is at level 0, and everything learned stays: it follows from the clauses alone, since the
// assumptions are decisions (3.9). They are the first decisions, one level each; one that is true at its turn has a level
// with nothing in it. No clause is ever learned at such a level, nor does a backjump end there: both need a literal of it.
//
// The proof (the option `proof`; 3.8). A step is written where the clause that it adds or deletes changes: a learned
// clause (`logLearned`), a literal of level 0 (`logUnits`), a clause shortened or removed at level 0 or by a reduction
// (`strengthen`, `remove`), and the empty clause (`refute`). Each clause added is numbered with the solver's next id, so
// the ids of the proof have no gaps, as the checker asks. With the option off or on, the search is the same. The proof is
// for one formula without assumptions (decision Q5): with the option on, assumptions and clauses after a call are refused.
//
// Inside, a variable is an index from 0 and a literal is 2v + s (s = 1: negative), so l ^ 1 is the complement.
// A clause is a run of cells of the arena: its size, its flags, its id, the literal where the last search for a new watch
// ended (2 at first), then its literals. Its reference is the offset of the first cell. The clauses given have the ids 1,
// 2, ... in their order; a learned or shortened clause takes the next one. A clause of two literals or more is watched by
// its literals 0 and 1.
//
// The members marked "internal" are not part of the interface. They are visible for the tests, which check the
// invariants between two steps of the search, and for the proof's emission.
import { VarOrder } from "./order.js";
import { Limit, ProofLog } from "./proof.js";
import type { Answer, Budget, Solver, SolverStats } from "./types.js";

export const HEADER = 4;
const FLAGS = 1;
const ID = 2;
const FROM = 3;
/** a cell left over by a clause that was shortened in place; the walk over the arena steps over it */
const PAD = -1;

/** The flags: learned, garbage, how often it was used since the last reduction (0 to 3), and the LBD above them. */
export const LEARNED = 1;
export const GARBAGE = 2;
const USED_ONE = 4;
export const USED = 12;
export const LBD_SHIFT = 4;
const LBD_MAX = 2 ** 26;

const TIER1 = 2;
const TIER2 = 6;
const NO_REASON = -1;
/** the steps of the proof */
const ADD = 1;
const DELETE = 2;
export const MAX_VARS = 2 ** 30 - 1;
const MAX_CELLS = 2 ** 31 - 1;
const MAX_ID = 2 ** 31 - 1;

/** What the analysis of a conflict found out about a variable. KEPT: in the learned clause. RESOLVED: of the last level,
 *  its reason was resolved on. IMPLIED: its reason was used by minimization. ROOT: of level 0, left out. FAILED:
 *  minimization needed it and could not show it; it plays no part. */
export const KEPT = 1;
export const RESOLVED = 2;
export const IMPLIED = 3;
export const ROOT = 4;
export const FAILED = 5;

export interface SolverOptions {
  /** conflicts of the unit of the Luby sequence (100) */
  restartBase?: number;
  /** conflicts before the first reduction (2000), and how much longer each next interval is (300) */
  reduceBase?: number;
  reduceStep?: number;
  /** the most cells of the arena, and of the watch lists; past it the answer is "unknown" */
  maxCells?: number;
  /** the largest clause id (with a proof, literals of level 0 take one too); past it the answer is "unknown" */
  maxId?: number;
  /** writes the proof of an "unsat" */
  proof?: boolean;
  /** the most cells of the formula and its proof together, as the checker counts them (2 ** 31 - 1, its own limit);
   *  past it the answer is "unknown" */
  maxProof?: number;
}

/** The DIMACS literal of an internal one. */
const outside = (l: number): number => ((l & 1) === 0 ? (l >> 1) + 1 : -(l >> 1) - 1);

export class CdclSolver implements Solver {
  // internal: the variables
  vars = 0;
  /** per literal: 1 true, -1 false, 0 not assigned */
  values = new Int8Array(0);
  levels = new Int32Array(0);
  /** the clause that implied the variable, or -1. For a variable of level 0 it is kept until the next simplification. */
  reasons = new Int32Array(0);
  positions = new Int32Array(0);
  /** bit 0: the phase to try, 1 for true; bit 1: it was saved, and is no longer the caller's */
  phases = new Uint8Array(0);
  order = new VarOrder();

  // internal: the trail
  trail = new Int32Array(0);
  trailSize = 0;
  /** the first literal of the trail not propagated yet */
  head = 0;
  level = 0;
  /** the trail's size when each level began: levelStart[0] is that of level 1 */
  levelStart = new Int32Array(0);
  /** the literals of the trail that a simplification has gone through */
  simplifiedTo = 0;

  // internal: the clauses
  arena: Int32Array<ArrayBuffer>;
  arenaUsed = 0;
  /** where the clauses that `solve` has not taken in yet begin */
  loadedTo = 0;
  nextId = 1;
  /** a clause falsified at level 0: the formula has no model; -1: none */
  refuted = -1;

  // internal: the proof, or null. unitIds[v] is the unit clause of a variable of level 0, once the trail is logged up to it
  proof: ProofLog | null = null;
  unitIds = new Int32Array(0);
  private loggedTo = 0;
  /** the cells of the formula in the checker: the literals as given, and one more for each clause */
  private formulaCells = 1;
  private readonly maxProof: number;
  private chain = new Int32Array(0);

  // internal: the watches. watches[watchStart[l] ..] holds watchSize[l] cells, in pairs: the blocker (a literal of the clause;
  // when it is true nothing is to be done) and the clause, or its complement ~ref for a clause of two literals
  watches: Int32Array<ArrayBuffer>;
  watchesUsed = 0;
  watchStart = new Int32Array(0);
  watchSize = new Int32Array(0);
  watchRoom = new Int32Array(0);

  // internal: the last analysis. learnt[0 .. learntSize) is the clause: its first literal is the one it implies after
  // the backjump, the second one is of the level to go back to. marks[v] says what v was, and marked[0 .. markedCount) are
  // the variables with a mark.
  learnt = new Int32Array(0);
  learntSize = 0;
  learntLbd = 0;
  marks = new Uint8Array(0);
  marked = new Int32Array(0);
  markedCount = 0;
  /** the falsified clause it began with */
  falsified = -1;
  private levelStamp = new Float64Array(0);
  private stamp = 0;
  private pathVar = new Int32Array(0);
  private pathCell = new Int32Array(0);

  // internal: the schedule
  lubyU = 1;
  lubyV = 1;
  restartAt: number;
  reduceAt: number;
  private simplifyAt = 0;

  private readonly restartBase: number;
  private readonly reduceBase: number;
  private readonly reduceStep: number;
  private readonly maxCells: number;
  private readonly maxId: number;
  private readonly counts = {
    conflicts: 0, decisions: 0, propagations: 0, ticks: 0, restarts: 0, reductions: 0, reduced: 0, simplifications: 0,
    satisfied: 0, strengthened: 0, learnedLiterals: 0, minimizedLiterals: 0, clauses: 0, learned: 0,
  };
  private model: Int8Array | null = null;
  /** the failed assumptions of the last call, as DIMACS literals; null: it did not end in "unsat", or something changed */
  private failures: Set<number> | null = null;
  /** internal: the assumptions of the call, each once */
  assumed: number[] = [];
  private frozen = new Int32Array(0);
  private solved = false;
  /** a limit was reached: every later answer is "unknown" */
  private limited = false;
  /** a call is running, or ended in an exception: the data may be halfway through a change */
  private broken = false;

  constructor(options: SolverOptions = {}) {
    const whole = (name: Exclude<keyof SolverOptions, "proof">, normal: number, least: number, most: number): number => {
      const n = options[name] ?? normal;
      if (!Number.isInteger(n) || n < least || n > most) throw new RangeError(`${name} must be an integer from ${least} to ${most}`);
      return n;
    };
    this.restartBase = whole("restartBase", 100, 1, MAX_ID);
    this.reduceBase = whole("reduceBase", 2000, 1, MAX_ID);
    this.reduceStep = whole("reduceStep", 300, 0, MAX_ID);
    this.maxCells = whole("maxCells", MAX_CELLS, 0, MAX_CELLS);
    this.maxId = whole("maxId", MAX_ID, 0, MAX_ID);
    this.maxProof = whole("maxProof", MAX_CELLS, 0, MAX_CELLS);
    if (options.proof) this.proof = new ProofLog();
    this.arena = new Int32Array(Math.min(1024, this.maxCells));
    this.watches = new Int32Array(Math.min(1024, this.maxCells));
    this.restartAt = this.restartBase;
    this.reduceAt = this.reduceBase;
  }

  // ---- the interface ----

  newVar(): number {
    this.enter();
    if (this.vars === MAX_VARS) throw new RangeError("too many variables");
    if (this.vars === this.levels.length) {
      this.broken = true;
      this.growVars(Math.min(MAX_VARS, Math.max(16, 2 * this.vars)));
      this.broken = false;
    }
    this.order.insert(this.vars++);
    this.forget();
    return this.vars;
  }

  addClause(lits: readonly number[]): void {
    this.enter();
    if (this.solved && this.proof !== null) throw new Error("with a proof, no clause can be added after a call of solve");
    const given: number[] = [];
    for (const l of lits) given.push(this.inside(l)); // all of them, before anything is changed
    this.forget();
    this.broken = true;
    this.formulaCells += given.length + 1;
    const clause: number[] = [];
    let tautology = false;
    for (const l of given) {
      const mark = 1 + (l & 1), old = this.marks[l >> 1]!;
      if (old === 0) {
        this.marks[l >> 1] = mark;
        clause.push(l);
      } else if (old !== mark) tautology = true;
    }
    for (const l of clause) this.marks[l >> 1] = 0;
    try {
      if (tautology) this.newId(); // it has an id, as every clause given, but there is nothing to keep
      else this.store(clause, clause.length, 0);
    } catch (e) {
      this.reach(e);
    }
    this.broken = false;
  }

  solve(assumptions: readonly number[] = [], budget: Budget = {}): Answer {
    this.enter();
    const assumed = new Set<number>();
    for (const l of assumptions) assumed.add(this.inside(l));
    if (assumed.size > 0 && this.proof !== null) throw new Error("with a proof, there are no assumptions");
    const bound = (name: keyof Budget): number => {
      const n = budget[name];
      if (n === undefined) return Infinity;
      if (typeof n !== "number" || !(n >= 0)) throw new RangeError(`the budget of ${name} must be a number from 0`);
      return this.counts[name] + n;
    };
    const conflicts = bound("conflicts"), propagations = bound("propagations"), ticks = bound("ticks");
    this.forget();
    this.solved = true;
    this.assumed = [...assumed];
    // the formula alone can pass the limit, and an answer may need nothing of the proof
    if (this.proof !== null && this.formulaCells > this.maxProof) this.limited = true;
    if (this.refuted >= 0) {
      this.failures = new Set();
      return "unsat";
    }
    if (this.limited) return "unknown";
    this.broken = true;
    if (this.proof !== null) this.proof.limit = this.maxProof - this.formulaCells;
    let answer: Answer;
    try {
      answer = this.load() ? this.search(conflicts, propagations, ticks) : "unsat";
      if (this.refuted >= 0) this.failures = new Set(); // the clauses alone have no model
    } catch (e) {
      this.reach(e);
      answer = "unknown";
    }
    this.broken = false;
    return answer;
  }

  value(lit: number): boolean | undefined {
    const l = this.inside(lit);
    const v = this.model === null ? 0 : this.model[l >> 1]!;
    return v === 0 ? undefined : v > 0 === ((l & 1) === 0);
  }

  core(): number[] {
    return [...this.coreSet()];
  }

  failed(lit: number): boolean {
    this.inside(lit);
    return this.coreSet().has(lit);
  }

  freeze(v: number): void {
    this.frozen[this.variable(v)]!++;
  }

  melt(v: number): void {
    const i = this.variable(v);
    if (this.frozen[i] === 0) throw new Error(`the variable ${v} is not frozen`);
    this.frozen[i]!--;
  }

  /** The phase to try first for a variable that was never assigned. */
  setPhase(lit: number): void {
    const l = this.inside(lit);
    if ((this.phases[l >> 1]! & 2) === 0) this.phases[l >> 1] = (l & 1) ^ 1;
  }

  stats(): SolverStats {
    return { ...this.counts };
  }

  /** The part of the proof written since the last call of takeProof, in the checker's stream. All the parts, joined in
   *  their order, are the proof, a refutation after "unsat"; and all of them count for maxProof. */
  takeProof(): Int32Array {
    if (this.proof === null) throw new Error("the solver was made without the option proof");
    return this.proof.take();
  }

  private coreSet(): Set<number> {
    if (this.failures === null) throw new Error("there is a core only after \"unsat\", until the next call");
    return this.failures;
  }

  /** What the last call found is over. */
  private forget(): void {
    this.model = null;
    this.failures = null;
  }

  private variable(v: number): number {
    if (v < 0) throw new RangeError(`not a variable: ${v}`);
    return this.inside(v) >> 1;
  }

  /** Refuses a call after one that ended in an exception (no memory, for example). */
  private enter(): void {
    if (this.broken) throw new Error("the solver cannot be used after a call that failed");
  }

  /** An exception that is a limit ends in "unknown", from now on; any other goes on to the caller. */
  private reach(e: unknown): void {
    if (!(e instanceof Limit)) throw e;
    this.limited = true;
  }

  /** The internal literal of a DIMACS one. */
  private inside(lit: number): number {
    if (!Number.isInteger(lit) || lit === 0 || Math.abs(lit) > this.vars) throw new RangeError(`not a literal of a declared variable: ${String(lit)}`);
    return lit > 0 ? 2 * (lit - 1) : 2 * (-lit - 1) + 1;
  }

  // ---- the search ----

  private search(conflicts: number, propagations: number, ticks: number): Answer {
    const n = this.counts;
    const over = (): boolean => n.conflicts >= conflicts || n.propagations >= propagations || n.ticks >= ticks;
    for (;;) {
      const conflict = this.propagate();
      if (this.level === 0) this.logUnits();
      if (conflict >= 0) {
        n.conflicts++;
        if (this.level === 0) {
          this.refute(conflict);
          return "unsat";
        }
        this.analyze(conflict);
        this.learn();
        if (over()) break;
        continue;
      }
      if (this.level === 0 && this.trailSize > this.simplifiedTo && n.ticks >= this.simplifyAt) this.simplify();
      // the assumptions whose turn it is: also when every variable has a value, for one may be false
      while (this.level < this.assumed.length && this.values[this.assumed[this.level]!]! > 0) this.levelStart[this.level++] = this.trailSize;
      if (this.level < this.assumed.length && this.values[this.assumed[this.level]!]! < 0) {
        this.fail(this.assumed[this.level]!);
        this.backtrack(0);
        return "unsat";
      }
      if (this.trailSize === this.vars) {
        this.model = new Int8Array(this.vars);
        for (let v = 0; v < this.vars; v++) this.model[v] = this.values[2 * v]!;
        this.backtrack(0);
        return "sat";
      }
      if (over()) break;
      if (n.conflicts >= this.restartAt) {
        this.restart();
        continue;
      }
      if (n.conflicts >= this.reduceAt) this.reduce();
      this.decide();
    }
    this.backtrack(0);
    return "unknown";
  }

  /** The core, at the turn of an assumption that is false. Every decision so far is an assumption; those that the false one
   *  rests on, by the reasons, are in it. */
  private fail(l: number): void {
    const { arena, levels, marks, trail } = this;
    this.mark(l >> 1, KEPT);
    const found = new Set([l]), first = this.level === 0 ? this.trailSize : this.levelStart[0]!;
    for (let i = this.trailSize - 1; i >= first; i--) {
      const x = trail[i]!, ref = this.reasons[x >> 1]!;
      if (marks[x >> 1] === 0) continue;
      if (ref === NO_REASON) {
        found.add(x);
        continue;
      }
      const end = ref + HEADER + arena[ref]!;
      for (let at = ref + HEADER; at < end; at++) {
        const v = arena[at]! >> 1;
        if (marks[v] === 0 && levels[v]! > 0) this.mark(v, KEPT);
      }
    }
    this.unmark();
    this.failures = new Set(this.assumed.filter((x) => found.has(x)).map(outside));
  }

  /** Takes in the clauses given since the last call. False: one is falsified at level 0. */
  private load(): boolean {
    if (this.loadedTo === this.arenaUsed) return true;
    const arena = this.arena, values = this.values;
    let untidy = this.counts.simplifications === 0;
    for (let ref = this.loadedTo; ref < this.arenaUsed; ref += HEADER + arena[ref]!) {
      const base = ref + HEADER, end = base + arena[ref]!;
      let open = 0, satisfied = false;
      for (let at = base; at < end; at++) {
        const l = arena[at]!;
        if (values[l]! > 0) satisfied = true;
        if (values[l]! !== 0) untidy = true;
        if (values[l]! >= 0 && open < 2) { // the first two that are not false go to the cells that are watched
          arena[at] = arena[base + open]!;
          arena[base + open++] = l;
        }
      }
      if (satisfied) continue; // the simplification below removes it
      if (open === 0) {
        this.counts.conflicts++;
        this.logUnits();
        this.refute(ref);
        return false;
      }
      if (open === 1) this.assign(arena[base]!, ref);
      else this.attach(ref);
    }
    this.loadedTo = this.arenaUsed;
    const conflict = this.propagate();
    this.logUnits();
    if (conflict >= 0) {
      this.counts.conflicts++;
      this.refute(conflict);
      return false;
    }
    // a pass over all the clauses: not for a call that only adds clauses without a literal of level 0
    if (untidy || this.trailSize > this.simplifiedTo) this.simplify();
    return true;
  }

  private assign(l: number, reason: number): void {
    const v = l >> 1;
    this.values[l] = 1;
    this.values[l ^ 1] = -1;
    this.levels[v] = this.level;
    this.reasons[v] = reason;
    this.positions[v] = this.trailSize;
    this.trail[this.trailSize++] = l;
  }

  /** The next assumption, or the first variable of the order in its phase. */
  private decide(): void {
    let l = this.assumed[this.level];
    if (l === undefined) {
      let v: number;
      do v = this.order.pop(); while (this.values[2 * v] !== 0);
      l = 2 * v + ((this.phases[v]! & 1) ^ 1);
    }
    this.counts.decisions++;
    this.levelStart[this.level++] = this.trailSize;
    this.assign(l, NO_REASON);
  }

  /** Undoes every level above `to`. */
  backtrack(to: number): void {
    if (this.level <= to) return;
    const start = this.levelStart[to]!;
    for (let i = this.trailSize - 1; i >= start; i--) {
      const l = this.trail[i]!, v = l >> 1;
      this.values[l] = 0;
      this.values[l ^ 1] = 0;
      this.phases[v] = 2 | ((l & 1) ^ 1);
      this.order.insert(v);
    }
    this.trailSize = start;
    this.head = start;
    this.level = to;
  }

  /** Starts again from level 0, and sets the next restart by the Luby sequence 1 1 2 1 1 2 4 ... (Knuth's rule). */
  private restart(): void {
    this.backtrack(0);
    this.counts.restarts++;
    if ((this.lubyU & -this.lubyU) === this.lubyV) {
      this.lubyU++;
      this.lubyV = 1;
    } else this.lubyV *= 2;
    this.restartAt = this.counts.conflicts + this.lubyV * this.restartBase;
  }

  /** Follows every implication of the literals on the trail. Returns a falsified clause, or -1. */
  propagate(): number {
    const values = this.values, trail = this.trail, arena = this.arena, levels = this.levels, reasons = this.reasons;
    const positions = this.positions, level = this.level;
    let watches = this.watches, head = this.head, size = this.trailSize, conflict = -1, ticks = 0;
    const first = head;
    while (head < size && conflict < 0) {
      const gone = trail[head++]! ^ 1; // the literal that became false
      const start = this.watchStart[gone]!, end = start + this.watchSize[gone]!;
      let from = start, to = start;
      while (from < end) {
        const blocker = watches[from]!, ref = watches[from + 1]!;
        from += 2;
        const known = values[blocker]!;
        let implied = blocker, clause = ref;
        if (known > 0) {
          watches[to] = blocker;
          watches[to + 1] = ref;
          to += 2;
          continue;
        }
        if (ref < 0) clause = ~ref; // two literals: the blocker is the other one
        else {
          const base = ref + HEADER;
          implied = arena[base]! ^ arena[base + 1]! ^ gone; // the other watched literal
          if (values[implied]! <= 0) {
            // from where the last search ended, and round: while literals only become false, all the searches of a clause
            // together go over it once or twice (Gent, "Optimal Implementation of Watched Literals and More General
            // Techniques", JAIR 2013)
            const stop = base + arena[ref]!, last = base + arena[ref + FROM]!;
            let at = last;
            while (at < stop && values[arena[at]!]! < 0) at++;
            if (at === stop) {
              at = base + 2;
              while (at < last && values[arena[at]!]! < 0) at++;
              if (at === last) at = stop;
            }
            if (at < stop) {
              const next = arena[at]!;
              arena[ref + FROM] = at - base;
              arena[base] = implied;
              arena[base + 1] = next;
              arena[at] = gone;
              this.watch(next, implied, ref);
              watches = this.watches;
              continue;
            }
          }
        }
        watches[to] = implied;
        watches[to + 1] = ref;
        to += 2;
        const now = values[implied]!;
        if (now > 0) continue;
        if (now < 0) {
          conflict = clause;
          break;
        }
        const v = implied >> 1;
        values[implied] = 1;
        values[implied ^ 1] = -1;
        levels[v] = level;
        reasons[v] = clause;
        positions[v] = size;
        trail[size++] = implied;
      }
      ticks += (from - start) >> 1;
      if (to < from) {
        while (from < end) watches[to++] = watches[from++]!;
        this.watchSize[gone] = to - start;
      }
    }
    this.head = head;
    this.trailSize = size;
    this.counts.propagations += head - first;
    this.counts.ticks += ticks;
    return conflict;
  }

  // ---- the analysis of a conflict ----

  /** Finds the clause to learn from a falsified one, at a level above 0. Every other literal on the trail was
   *  propagated without a conflict before this level began, so the clause has two false literals of this level or more.
   *  The marks stay until `learn`: the clauses that show the learned one are the units of the ROOT variables, the
   *  reasons of the RESOLVED and IMPLIED ones by their place on the trail, then the falsified clause (3.8). */
  analyze(conflict: number): void {
    const { arena, marks, levels, trail, learnt } = this;
    this.falsified = conflict;
    let ref = conflict, at = this.trailSize, open = 0, size = 1, uip: number;
    for (;;) {
      this.use(ref);
      const end = ref + HEADER + arena[ref]!;
      for (let i = ref + HEADER; i < end; i++) {
        const l = arena[i]!, v = l >> 1;
        if (marks[v] !== 0) continue; // also the variable that this clause implied
        if (levels[v] === 0) {
          this.mark(v, ROOT);
          continue;
        }
        this.order.bump(v);
        if (levels[v] === this.level) {
          this.mark(v, RESOLVED);
          open++;
        } else {
          this.mark(v, KEPT);
          learnt[size++] = l;
        }
      }
      do uip = trail[--at]!; while (marks[uip >> 1] !== RESOLVED);
      if (--open === 0) break;
      ref = this.reasons[uip >> 1]!;
    }
    learnt[0] = uip ^ 1;
    marks[uip >> 1] = KEPT;
    this.order.decay();

    // minimization: a literal goes when the others imply it. No level leaves the clause this way (the last literal that
    // a walk through one level reaches is a kept one), so the LBD is the same before and after
    this.learntLbd = this.countLevels(learnt, 0, size);
    let kept = 1;
    for (let i = 1; i < size; i++) {
      const l = learnt[i]!, v = l >> 1;
      if (this.reasons[v] !== NO_REASON && this.impliedByOthers(v)) marks[v] = IMPLIED;
      else learnt[kept++] = l;
    }
    this.learntSize = kept;
    this.counts.learnedLiterals += kept;
    this.counts.minimizedLiterals += size - kept;

    // the second literal: one of the highest level, which is the level to go back to
    for (let i = 2; i < kept; i++) {
      if (levels[learnt[i]! >> 1]! > levels[learnt[1]! >> 1]!) {
        const l = learnt[1]!;
        learnt[1] = learnt[i]!;
        learnt[i] = l;
      }
    }
  }

  private mark(v: number, mark: number): void {
    this.marks[v] = mark;
    this.marked[this.markedCount++] = v;
  }

  private unmark(): void {
    for (let i = 0; i < this.markedCount; i++) this.marks[this.marked[i]!] = 0;
    this.markedCount = 0;
  }

  /** The number of levels of some literals. The levels keep the stamp of the last count. */
  private countLevels(cells: Int32Array, from: number, to: number): number {
    const stamp = ++this.stamp, stamps = this.levelStamp, levels = this.levels;
    let n = 0;
    for (let i = from; i < to; i++) {
      const level = levels[cells[i]! >> 1]!;
      if (stamps[level] !== stamp) {
        stamps[level] = stamp;
        n++;
      }
    }
    return n;
  }

  /** A learned clause took part in a conflict: that counts for the next reduction, and its LBD may be lower now. */
  private use(ref: number): void {
    const arena = this.arena;
    let flags = arena[ref + FLAGS]!;
    if ((flags & LEARNED) === 0) return;
    if ((flags & USED) !== USED) flags += USED_ONE;
    const lbd = flags >> LBD_SHIFT;
    if (lbd > TIER1) {
      const now = this.countLevels(arena, ref + HEADER, ref + HEADER + arena[ref]!);
      if (now < lbd) flags = (flags & (LEARNED | USED)) | (now << LBD_SHIFT);
    }
    arena[ref + FLAGS] = flags;
  }

  /** Whether the other literals of the learned clause (and level 0) imply that this one is false: every path back from
   *  it through the reasons ends in one of them. A walk with its own stack, as deep as the trail is long. Only
   *  levels of the clause can lead there: the stamp of `countLevels` tells them. */
  private impliedByOthers(start: number): boolean {
    const { arena, marks, levels, reasons, pathVar, pathCell, levelStamp, stamp } = this;
    let depth = 0;
    pathVar[0] = start;
    pathCell[0] = reasons[start]! + HEADER;
    for (;;) {
      const v = pathVar[depth]!, ref = reasons[v]!, end = ref + HEADER + arena[ref]!;
      let at = pathCell[depth]!, next = -1;
      while (at < end && next < 0) {
        const w = arena[at++]! >> 1, mark = marks[w]!;
        if (w === v || mark === KEPT || mark === IMPLIED || mark === ROOT) continue;
        if (levels[w] === 0) {
          this.mark(w, ROOT);
          continue;
        }
        if (mark === FAILED || reasons[w] === NO_REASON || levelStamp[levels[w]!] !== stamp) {
          if (mark === 0) this.mark(w, FAILED);
          for (let i = 1; i <= depth; i++) this.mark(pathVar[i]!, FAILED);
          return false;
        }
        next = w;
      }
      if (next >= 0) {
        pathCell[depth++] = at;
        pathVar[depth] = next;
        pathCell[depth] = reasons[next]! + HEADER;
        continue;
      }
      if (depth === 0) return true;
      this.mark(v, IMPLIED);
      depth--;
    }
  }

  /** Takes the analyzed clause in: back to the level where it implies its first literal, and that literal. */
  learn(): void {
    if (this.proof !== null) this.logLearned(this.proof);
    this.unmark();
    if (this.learntSize === 1) {
      const id = this.newId(); // of the unit clause, which level 0 holds
      if (this.proof !== null) this.unitIds[this.learnt[0]! >> 1] = id;
      this.backtrack(0);
      this.assign(this.learnt[0]!, NO_REASON);
      return;
    }
    const ref = this.store(this.learnt, this.learntSize, LEARNED | USED_ONE | (Math.min(this.learntLbd, LBD_MAX) << LBD_SHIFT));
    this.loadedTo = this.arenaUsed; // it is watched below: the next call must not take it in as a clause given
    this.backtrack(this.levels[this.learnt[1]! >> 1]!);
    this.attach(ref);
    this.assign(this.learnt[0]!, ref);
  }

  // ---- the proof ----

  /** The learned clause, with the id that `learn` gives it. Under its complement the units of level 0 hold, then each
   *  reason implies its literal, in the order of the trail, and the falsified clause is falsified. */
  private logLearned(proof: ProofLog): void {
    const { arena, marks, positions, trail, chain } = this;
    proof.push(ADD);
    proof.push(this.nextId);
    for (let i = 0; i < this.learntSize; i++) proof.push(outside(this.learnt[i]!));
    proof.push(0);
    let n = 0;
    for (let i = 0; i < this.markedCount; i++) {
      const v = this.marked[i]!, mark = marks[v]!;
      if (mark === ROOT) proof.push(this.unitIds[v]!);
      else if (mark === RESOLVED || mark === IMPLIED) chain[n++] = positions[v]!;
    }
    chain.subarray(0, n).sort(); // of a typed array: by value
    for (let i = 0; i < n; i++) proof.push(arena[this.reasons[trail[chain[i]!]! >> 1]! + ID]!);
    proof.push(arena[this.falsified + ID]!);
    proof.push(0);
  }

  /** A unit clause for each new literal of level 0, so that a later step names it and not the clauses that imply it. A
   *  learned unit has its clause already, and a clause given that has one literal is one. */
  private logUnits(): void {
    const proof = this.proof;
    if (proof === null) return;
    for (; this.loggedTo < this.trailSize; this.loggedTo++) {
      const l = this.trail[this.loggedTo]!, ref = this.reasons[l >> 1]!;
      if (ref === NO_REASON) continue;
      if (this.arena[ref] === 1) {
        this.unitIds[l >> 1] = this.arena[ref + ID]!;
        continue;
      }
      const id = this.newId();
      proof.push(ADD);
      proof.push(id);
      proof.push(outside(l));
      this.logRootHints(proof, ref, l);
      this.unitIds[l >> 1] = id;
    }
  }

  /** The end of a step whose clause follows at level 0 from the clause `ref`: the units that make its literals false,
   *  `but` one and those not assigned, then the clause itself. */
  private logRootHints(proof: ProofLog, ref: number, but: number): void {
    const arena = this.arena, end = ref + HEADER + arena[ref]!;
    proof.push(0);
    for (let at = ref + HEADER; at < end; at++) {
      const l = arena[at]!;
      if (l !== but && this.values[l]! < 0) proof.push(this.unitIds[l >> 1]!);
    }
    proof.push(arena[ref + ID]!);
    proof.push(0);
  }

  /** Level 0 falsifies the clause: the formula has no model. The proof ends with the empty clause. */
  private refute(ref: number): void {
    if (this.proof !== null) {
      const id = this.newId();
      this.proof.push(ADD);
      this.proof.push(id);
      this.logRootHints(this.proof, ref, -1);
    }
    this.refuted = ref; // last: with a proof cut by a limit the answer is, and stays, "unknown"
  }

  // ---- the clause database ----

  private newId(): number {
    if (this.nextId > this.maxId) throw new Limit("too many clause ids");
    return this.nextId++;
  }

  /** Writes a clause at the end of the arena, without watching it. */
  private store(lits: ArrayLike<number>, size: number, flags: number): number {
    const ref = this.arenaUsed, need = ref + HEADER + size;
    if (need > this.arena.length) this.arena = this.grown(this.arena, ref, need);
    const id = this.newId(), arena = this.arena;
    arena[ref] = size;
    arena[ref + FLAGS] = flags;
    arena[ref + ID] = id;
    arena[ref + FROM] = 2;
    for (let i = 0; i < size; i++) arena[ref + HEADER + i] = lits[i]!;
    this.arenaUsed = need;
    if (flags & LEARNED) this.counts.learned++;
    else this.counts.clauses++;
    return ref;
  }

  /** A copy of the first `used` cells with room for `need`. */
  private grown(cells: Int32Array, used: number, need: number): Int32Array<ArrayBuffer> {
    if (need > this.maxCells) throw new Limit("too many cells");
    const larger = new Int32Array(Math.min(this.maxCells, Math.max(need, 2 * cells.length)));
    larger.set(cells.subarray(0, used));
    return larger;
  }

  private attach(ref: number): void {
    const a = this.arena[ref + HEADER]!, b = this.arena[ref + HEADER + 1]!, clause = this.arena[ref] === 2 ? ~ref : ref;
    this.watch(a, b, clause);
    this.watch(b, a, clause);
  }

  /** Adds a watch to the list of `l`. A full list moves to the end with twice the room; `rebuildWatches` takes the
   *  cells it left. */
  private watch(l: number, blocker: number, clause: number): void {
    const size = this.watchSize[l]!;
    if (size === this.watchRoom[l]!) {
      const room = Math.max(4, 2 * size), to = this.watchesUsed, from = this.watchStart[l]!;
      if (to + room > this.watches.length) this.watches = this.grown(this.watches, to, to + room);
      this.watches.copyWithin(to, from, from + size);
      this.watchStart[l] = to;
      this.watchRoom[l] = room;
      this.watchesUsed = to + room;
    }
    const at = this.watchStart[l]! + size;
    this.watches[at] = blocker;
    this.watches[at + 1] = clause;
    this.watchSize[l] = size + 2;
  }

  /** Whether a variable's value rests on the clause. The implied literal is always one of the two watched ones. */
  private isReason(ref: number): boolean {
    const a = this.arena[ref + HEADER]!, b = this.arena[ref + HEADER + 1]!;
    return (this.values[a]! > 0 && this.reasons[a >> 1] === ref) || (this.values[b]! > 0 && this.reasons[b >> 1] === ref);
  }

  private remove(ref: number): void {
    const flags = this.arena[ref + FLAGS]!;
    this.arena[ref + FLAGS] = flags | GARBAGE;
    if (flags & LEARNED) this.counts.learned--;
    else this.counts.clauses--;
    // a unit clause given stays in the proof: it is the one that level 0 names
    if (this.proof !== null && this.arena[ref] !== 1) this.logDeletion(this.proof, this.arena[ref + ID]!);
  }

  private logDeletion(proof: ProofLog, id: number): void {
    proof.push(DELETE);
    proof.push(id);
    proof.push(0);
  }

  /** Removes learned clauses, at a fixpoint of propagation. An LBD of 2 or less stays for good; one of 6 or less stays if
   *  it was used since the last reduction; of the others, the half that was used less and has the higher LBD goes.
   *  A reason always stays. */
  private reduce(): void {
    const arena = this.arena, weak: number[] = [];
    this.counts.reductions++;
    for (let ref = 0; ref < this.arenaUsed; ref += HEADER + arena[ref]!) {
      const flags = arena[ref + FLAGS]!, lbd = flags >> LBD_SHIFT;
      if ((flags & LEARNED) === 0 || lbd <= TIER1) continue;
      if (this.isReason(ref) || (lbd <= TIER2 && (flags & USED) !== 0)) arena[ref + FLAGS] = flags & ~USED;
      else weak.push(ref);
    }
    // a total order (the ids differ), so the result does not depend on the sorting algorithm
    weak.sort((a, b) => {
      const f = arena[a + FLAGS]!, g = arena[b + FLAGS]!;
      return (f & USED) - (g & USED) || (g >> LBD_SHIFT) - (f >> LBD_SHIFT) || arena[b]! - arena[a]! || arena[a + ID]! - arena[b + ID]!;
    });
    const half = weak.length >> 1;
    for (let i = 0; i < weak.length; i++) {
      if (i < half) this.remove(weak[i]!);
      else arena[weak[i]! + FLAGS] = arena[weak[i]! + FLAGS]! & ~USED;
    }
    this.counts.reduced += half;
    this.reduceAt = this.counts.conflicts + this.reduceBase + this.counts.reductions * this.reduceStep;
    this.compact();
  }

  /** At level 0, at a fixpoint of propagation: removes the satisfied clauses and the false literals of the others. */
  private simplify(): void {
    const arena = this.arena, values = this.values;
    this.counts.simplifications++;
    // the reasons of level 0 are not needed again (an analysis stops there), and their clauses are satisfied
    for (let i = this.simplifiedTo; i < this.trailSize; i++) this.reasons[this.trail[i]! >> 1] = NO_REASON;
    this.simplifiedTo = this.trailSize;
    let next = 0;
    for (let ref = 0; ref < this.arenaUsed; ref = next) {
      const end = ref + HEADER + arena[ref]!;
      next = end;
      let satisfied = false, shorter = false;
      for (let at = ref + HEADER; at < end; at++) {
        const value = values[arena[at]!]!;
        if (value > 0) satisfied = true;
        else if (value < 0) shorter = true;
      }
      if (satisfied) {
        this.remove(ref);
        this.counts.satisfied++;
      } else if (shorter) this.strengthen(ref);
    }
    this.compact();
    this.simplifyAt = this.counts.ticks + this.arenaUsed;
  }

  /** Takes the false literals of level 0 out of a clause, in place. This makes another clause, with an id of its own.
   *  At least the two watched literals stay: nothing else is left to propagate. */
  strengthen(ref: number): void {
    const arena = this.arena, end = ref + HEADER + arena[ref]!, id = this.newId();
    let to = ref + HEADER;
    if (this.proof !== null) {
      this.proof.push(ADD);
      this.proof.push(id);
      for (let at = to; at < end; at++) if (this.values[arena[at]!]! >= 0) this.proof.push(outside(arena[at]!));
      this.logRootHints(this.proof, ref, -1);
      this.logDeletion(this.proof, arena[ref + ID]!);
    }
    for (let at = to; at < end; at++) {
      const l = arena[at]!;
      if (this.values[l]! >= 0) arena[to++] = l;
    }
    arena.fill(PAD, to, end);
    const size = to - ref - HEADER, flags = arena[ref + FLAGS]!;
    arena[ref] = size;
    arena[ref + ID] = id;
    arena[ref + FROM] = 2;
    if (flags >> LBD_SHIFT > size) arena[ref + FLAGS] = (flags & (LEARNED | USED)) | (size << LBD_SHIFT);
    this.counts.strengthened++;
  }

  /** Slides the clauses that stay over the garbage, and builds the watches again. */
  private compact(): void {
    const arena = this.arena, reasons = this.reasons;
    let to = 0, next = 0;
    for (let ref = 0; ref < this.arenaUsed; ref = next) {
      if (arena[ref] === PAD) {
        next = ref + 1;
        continue;
      }
      next = ref + HEADER + arena[ref]!;
      if ((arena[ref + FLAGS]! & GARBAGE) !== 0) continue;
      if (to < ref) {
        // `to` is below every reference not reached yet, so a rewritten reason is not taken for another clause's
        for (let i = 0; i < 2; i++) {
          const l = arena[ref + HEADER + i]!;
          if (this.values[l]! > 0 && reasons[l >> 1] === ref) reasons[l >> 1] = to;
        }
        for (let at = ref; at < next; at++) arena[to + at - ref] = arena[at]!;
      }
      to += next - ref;
    }
    this.arenaUsed = to;
    this.loadedTo = to;
    this.rebuildWatches();
  }

  /** Lays the watch lists out again from the clauses' first two cells, the clauses of two literals first in each list.
   *  At a fixpoint this is allowed at any level: a false watched literal then has a true one in its clause, of its own
   *  level or a lower one, so it is unassigned no later than that one. */
  private rebuildWatches(): void {
    const arena = this.arena, start = this.watchStart, size = this.watchSize, room = this.watchRoom;
    size.fill(0);
    for (let ref = 0; ref < this.arenaUsed; ref += HEADER + arena[ref]!) {
      size[arena[ref + HEADER]!]! += 2;
      size[arena[ref + HEADER + 1]!]! += 2;
    }
    let used = 0;
    for (let l = 0; l < 2 * this.vars; l++) {
      start[l] = used;
      room[l] = size[l] === 0 ? 0 : size[l]! + 4 + ((size[l]! >> 3) << 1);
      used += room[l]!;
      size[l] = 0;
    }
    if (used > this.watches.length) this.watches = this.grown(this.watches, 0, used);
    this.watchesUsed = used;
    for (const two of [true, false]) {
      for (let ref = 0; ref < this.arenaUsed; ref += HEADER + arena[ref]!) if ((arena[ref] === 2) === two) this.attach(ref);
    }
  }

  private growVars(n: number): void {
    const larger = <T extends Int8Array | Uint8Array | Int32Array>(old: T, size: number): T => {
      const cells = new (old.constructor as new (size: number) => T)(size);
      cells.set(old);
      return cells;
    };
    this.values = larger(this.values, 2 * n);
    this.levels = larger(this.levels, n);
    this.reasons = larger(this.reasons, n);
    this.positions = larger(this.positions, n);
    this.phases = larger(this.phases, n);
    this.frozen = larger(this.frozen, n);
    this.trail = larger(this.trail, n);
    this.levelStart = larger(this.levelStart, n);
    this.watchStart = larger(this.watchStart, 2 * n);
    this.watchSize = larger(this.watchSize, 2 * n);
    this.watchRoom = larger(this.watchRoom, 2 * n);
    this.learnt = larger(this.learnt, n + 1);
    if (this.proof !== null) {
      this.unitIds = larger(this.unitIds, n);
      this.chain = larger(this.chain, n);
    }
    this.marks = larger(this.marks, n);
    this.marked = larger(this.marked, n);
    this.levelStamp = new Float64Array(n + 1); // `stamp` only grows, so an old one never matters
    this.pathVar = larger(this.pathVar, n);
    this.pathCell = larger(this.pathCell, n);
    this.order.grow(n);
  }
}
