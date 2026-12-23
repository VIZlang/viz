// An observer of the CDCL solver, for its tests only: it runs beside a search and compares each step with its definition,
// computed again here in the plainest way. No production code calls it. It wraps methods of one solver object:
//   - the clauses: a list of its own, by id, of every clause given, learned or shortened. The arena must agree with it;
//   - each literal of level 0, each learned clause and the final conflict follow from the clauses of that list by unit
//     propagation, with the clauses that the solver names (3.8 of the design). So an "unsat" is refuted here too;
//   - minimization, LBD, the level to go back to, the scores, the decisions and their phases, the restarts, and what
//     a reduction removes;
//   - the invariants of the data at a fixpoint: trail, levels, reasons, watches, heap.
// The first difference is thrown as an error.
import { FAILED, GARBAGE, HEADER, IMPLIED, KEPT, LBD_SHIFT, LEARNED, RESOLVED, ROOT, USED } from "../src/sat/solver.js";
import type { CdclSolver } from "../src/sat/solver.js";
import { random } from "./sat-cnf.js";

/** the methods that are wrapped, the private ones too */
type Inside = {
  propagate(): number; analyze(conflict: number): void; learn(): void; backtrack(to: number): void; decide(): void;
  restart(): void; reduce(): void; compact(): void; strengthen(ref: number): void;
};

/** `what` is a function where the text would cost more than the check. */
function must(ok: boolean, what: string | (() => string)): asserts ok {
  if (!ok) throw new Error(typeof what === "string" ? what : what());
}

/** The i-th term (from 1) of the Luby sequence, by its definition. */
export function luby(i: number): number {
  let k = 1;
  while (2 ** k - 1 < i) k++;
  return i === 2 ** k - 1 ? 2 ** (k - 1) : luby(i - 2 ** (k - 1) + 1);
}

export interface Watched { check: () => void; finish: (answer: string) => void; seen: { chains: number; removed: number; checks: number; deepest: number } }

/** Watches a solver to which `clauses` were added and that has not run yet. The invariants of the data are checked at one
 *  fixpoint of `every`, drawn from a seed, and after every compaction. */
export function watch(s: CdclSolver, clauses: number[][], every: number, restartBase: number): Watched {
  const inner = s as unknown as Inside, rnd = random(7);
  const inside = (l: number): number => 2 * (Math.abs(l) - 1) + (l < 0 ? 1 : 0);
  const known = new Map<number, Set<number>>(); // the clauses, by id
  const due = new Set<number>(); // the clauses given that must be there, unless level 0 satisfies them
  clauses.forEach((c, i) => {
    const lits = new Set(c.map(inside));
    known.set(i + 1, lits);
    if (![...lits].some((l) => lits.has(l ^ 1))) due.add(i + 1);
  });
  const units = new Set<number>(); // the literals shown at level 0
  let unitsTo = 0;
  const learnedUnits = new Set<number>();
  const phase = new Map<number, number>();
  const seen = { chains: 0, removed: 0, checks: 0, deepest: 0 };

  const cells = (ref: number): number[] => Array.from(s.arena.subarray(ref + HEADER, ref + HEADER + s.arena[ref]!));
  const id = (ref: number): number => s.arena[ref + 2]!;
  const clauseOf = (ref: number): Set<number> => {
    const c = known.get(id(ref));
    must(c !== undefined, () => `clause ${id(ref)} is not known`);
    return c;
  };
  const live = (): number[] => {
    const refs: number[] = [];
    for (let ref = 0; ref < s.arenaUsed; ref += HEADER + s.arena[ref]!) if ((s.arena[ref + 1]! & GARBAGE) === 0) refs.push(ref);
    return refs;
  };

  /** The new literals of level 0, each implied by its reason and the ones before it. */
  const showUnits = (): void => {
    const end = s.level > 0 ? s.levelStart[0]! : s.trailSize;
    for (; unitsTo < end; unitsTo++) {
      const l = s.trail[unitsTo]!, reason = s.reasons[l >> 1]!;
      if (reason < 0) must(learnedUnits.has(l), () => `level 0: literal ${l} has no reason`);
      else {
        const c = clauseOf(reason);
        must(c.has(l) && [...c].every((x) => x === l || units.has(x ^ 1)), () => `level 0: clause ${id(reason)} does not imply literal ${l}`);
      }
      units.add(l);
    }
  };

  const invariants = (): void => {
    seen.checks++;
    // the trail, the levels and the values
    must(s.head === s.trailSize, "a literal of the trail was not propagated");
    let assigned = 0;
    for (let v = 0; v < s.vars; v++) {
      must(s.values[2 * v]! === -s.values[2 * v + 1]!, () => `variable ${v}: its two literals disagree`);
      if (s.values[2 * v] !== 0) assigned++;
      must(s.marks[v] === 0, () => `variable ${v} is still marked`);
    }
    must(assigned === s.trailSize && s.markedCount === 0, "the trail does not hold the assigned variables");
    const refs = live(), alive = new Set(refs);
    for (let i = 0, level = 0; i < s.trailSize; i++) {
      const l = s.trail[i]!, v = l >> 1;
      const decision = level < s.level && s.levelStart[level] === i;
      if (decision) level++;
      must(s.values[l] === 1 && s.positions[v] === i && s.levels[v] === level, () => `the trail is wrong at ${i}`);
      const reason = s.reasons[v]!;
      if (level === 0 && i < s.simplifiedTo) must(reason === -1, () => `level 0: a reason outlived the simplification at ${i}`);
      else if (reason === -1) must(decision || (level === 0 && learnedUnits.has(l)), () => `literal ${l} has no reason`);
      else {
        must(!decision && alive.has(reason), () => `the reason of literal ${l} is not a clause`);
        const c = cells(reason);
        must(c[0] === l || c[1] === l, () => `literal ${l} is not watched in its reason`);
        for (const x of c) must(x === l || (s.values[x] === -1 && s.positions[x >> 1]! < i), () => `the reason of literal ${l} does not imply it`);
        must(Math.max(0, ...c.map((x) => (x === l ? 0 : s.levels[x >> 1]!))) === level, () => `literal ${l} has the wrong level`);
      }
    }
    // the clauses
    const ids = new Set(refs.map(id));
    must(ids.size === refs.length, "two clauses have one id");
    for (const ref of refs) {
      const c = clauseOf(ref), cs = cells(ref);
      must(cs.length >= 2 && cs.length === c.size && cs.every((l) => c.has(l)), () => `clause ${id(ref)} changed`);
    }
    for (const i of due) must(ids.has(i) || [...known.get(i)!].some((l) => units.has(l)), () => `clause ${i} was lost`);
    const learned = refs.filter((ref) => s.arena[ref + 1]! & LEARNED).length, stats = s.stats();
    must(stats.learned === learned && stats.clauses === refs.length - learned, "the number of clauses is wrong");
    // the watches
    const watched = new Map<number, number[]>(refs.map((ref) => [ref, []]));
    const segments: [number, number][] = [];
    for (let l = 0; l < 2 * s.vars; l++) {
      const start = s.watchStart[l]!, size = s.watchSize[l]!;
      must(size <= s.watchRoom[l]! && start + s.watchRoom[l]! <= s.watchesUsed, () => `the watch list of ${l} is out of its room`);
      if (s.watchRoom[l]! > 0) segments.push([start, start + s.watchRoom[l]!]);
      for (let at = start; at < start + size; at += 2) {
        const blocker = s.watches[at]!, tagged = s.watches[at + 1]!, ref = tagged < 0 ? ~tagged : tagged, of = watched.get(ref);
        must(of !== undefined, () => `a watch of literal ${l} has no clause`);
        const c = cells(ref);
        must((c.length === 2) === tagged < 0, () => `clause ${id(ref)}: the watch has the wrong kind`);
        must(blocker !== l && c.includes(blocker), () => `clause ${id(ref)}: the blocker is not another literal of it`);
        of.push(l);
      }
    }
    segments.sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < segments.length; i++) must(segments[i - 1]![1] <= segments[i]![0], "two watch lists overlap");
    for (const [ref, of] of watched) {
      const c = cells(ref);
      must(of.length === 2 && of.includes(c[0]!) && of.includes(c[1]!), () => `clause ${id(ref)} is not watched by its first two literals`);
      for (const l of of) {
        if (s.values[l] === -1) must(c.some((x) => s.values[x] === 1 && s.levels[x >> 1]! <= s.levels[l >> 1]!), () => `clause ${id(ref)}: false watch ${l}, and no literal that was true by then`);
      }
    }
    // the heap
    const o = s.order;
    for (let i = 0; i < o.size; i++) {
      must(o.place[o.heap[i]!] === i, () => `the heap's cell ${i} is wrong`);
      if (i > 0) must(!o.before(o.heap[i]!, o.heap[(i - 1) >> 1]!), () => `the heap is out of order at ${i}`);
    }
    let there = 0;
    for (let v = 0; v < s.vars; v++) {
      if (o.place[v]! >= 0) there++;
      else must(s.values[2 * v] !== 0, () => `variable ${v} is not assigned and not in the heap`);
      must(Number.isFinite(o.score[v]!), () => `the score of variable ${v} is not a number`);
    }
    must(there === o.size, "the heap's size is wrong");
  };

  const wrap = <K extends keyof Inside>(name: K, f: (original: Inside[K]) => Inside[K]): void => {
    must(typeof inner[name] === "function", () => `no method ${name}`);
    inner[name] = f((inner[name] as (...a: never[]) => unknown).bind(s) as Inside[K]);
  };

  wrap("propagate", (original) => () => {
    const conflict = original();
    showUnits();
    if (conflict >= 0) must([...clauseOf(conflict)].every((l) => s.values[l] === -1), () => `clause ${id(conflict)} is not falsified`);
    else if (s.stats().simplifications > 0 && rnd(every) === 0) invariants();
    return conflict;
  });

  let analyzed: number[] = [];
  wrap("analyze", (original) => (conflict) => {
    const scores = s.order.score.slice(), increment = s.order.increment;
    original(conflict);
    seen.chains++;
    seen.deepest = Math.max(seen.deepest, s.level);
    analyzed = Array.from(s.learnt.subarray(0, s.learntSize));
    const marked = Array.from(s.marked.subarray(0, s.markedCount)), level = (l: number): number => s.levels[l >> 1]!;
    must(new Set(marked).size === marked.length, "a variable was marked twice");
    must(analyzed.every((l) => s.values[l] === -1 && level(l) > 0), "a learned literal is not false, or is of level 0");
    must(analyzed.filter((l) => level(l) === s.level).length === 1 && level(analyzed[0]!) === s.level, "the learned clause does not have one literal of the last level, in front");
    must(analyzed.length === 1 || level(analyzed[1]!) === Math.max(...analyzed.slice(1).map(level)), "the second literal is not of the level to go back to");
    must(s.learntLbd === new Set(analyzed.map(level)).size, "the LBD is wrong");

    // the clauses that show it: the units, the reasons in the order of the trail, the conflict (3.8)
    const truths = new Set(analyzed.map((l) => l ^ 1));
    for (const v of marked) {
      if (s.marks[v] !== ROOT) continue;
      const l = units.has(2 * v) ? 2 * v : 2 * v + 1;
      must(units.has(l), () => `variable ${v} is not of level 0`);
      truths.add(l);
    }
    const used = marked.filter((v) => s.marks[v] === RESOLVED || s.marks[v] === IMPLIED).sort((a, b) => s.positions[a]! - s.positions[b]!);
    for (const v of used) {
      const reason = s.reasons[v]!;
      must(reason >= 0, () => `variable ${v} has no reason and was left out of the learned clause`);
      const open = [...clauseOf(reason)].filter((l) => !truths.has(l ^ 1));
      must(open.length === 1 && open[0]! >> 1 === v && !truths.has(open[0]!), () => `clause ${id(reason)} is not unit in the chain of a learned clause`);
      truths.add(open[0]!);
    }
    must([...clauseOf(conflict)].every((l) => truths.has(l ^ 1)), "the chain of a learned clause does not end in a conflict");

    // what the resolution gives without minimization, and what may leave it: every path back ends in the clause or at level 0
    const met = new Set<number>();
    for (const c of [conflict, ...marked.filter((v) => s.marks[v] === RESOLVED).map((v) => s.reasons[v]!)]) for (const l of clauseOf(c)) if (level(l) > 0) met.add(l >> 1);
    const kept = new Set([analyzed[0]! >> 1, ...[...met].filter((v) => s.levels[v] !== s.level)]), memo = new Map<number, boolean>();
    const fromOthers = (v: number, top: boolean): boolean => {
      if (!top && (s.levels[v] === 0 || kept.has(v))) return true;
      let r = memo.get(v);
      if (r === undefined) {
        r = s.reasons[v]! >= 0 && [...clauseOf(s.reasons[v]!)].every((l) => l >> 1 === v || fromOthers(l >> 1, false));
        memo.set(v, r);
      }
      return r;
    };
    const minimal = [...kept].filter((v) => v === analyzed[0]! >> 1 || !fromOthers(v, true));
    must(minimal.length === analyzed.length && analyzed.every((l) => minimal.includes(l >> 1)), "minimization did not remove exactly what the others imply");
    for (const v of marked) must([KEPT, RESOLVED, IMPLIED, ROOT, FAILED].includes(s.marks[v]!), "an unknown mark");
    seen.removed += kept.size - minimal.length;

    // the scores: every variable met gets the increment, and the next increment is larger
    if (s.order.increment > increment) {
      for (let v = 0; v < s.vars; v++) must(s.order.score[v] === (met.has(v) ? scores[v]! + increment : scores[v]), () => `the score of variable ${v} is wrong`);
    } else must(s.order.increment < increment && Math.max(...s.order.score) <= 1e100, "the increment did not grow, and the scores were not scaled down");
  });

  wrap("learn", (original) => () => {
    const next = s.nextId, to = analyzed.length === 1 ? 0 : s.levels[analyzed[1]! >> 1]!, lbd = s.learntLbd;
    known.set(next, new Set(analyzed));
    if (analyzed.length === 1) learnedUnits.add(analyzed[0]!);
    original();
    const l = analyzed[0]!, reason = s.reasons[l >> 1]!;
    must(s.nextId === next + 1 && s.level === to && s.levels[l >> 1] === to && s.values[l] === 1, "the learned clause does not imply its first literal at the right level");
    must(analyzed.length === 1 ? reason === -1 : id(reason) === next && s.arena[reason + 1]! >> LBD_SHIFT === lbd, "the learned clause is not the reason");
  });

  wrap("strengthen", (original) => (ref) => {
    const old = id(ref), before = clauseOf(ref), next = s.nextId, after = new Set([...before].filter((l) => !units.has(l ^ 1)));
    must(s.level === 0 && ![...before].some((l) => units.has(l)), () => `clause ${old} is shortened, but it is satisfied or this is not level 0`);
    known.set(next, after);
    if (due.delete(old)) due.add(next);
    original(ref);
    must(id(ref) === next && s.nextId === next + 1 && after.size < before.size, () => `clause ${old} was not shortened`);
  });

  wrap("backtrack", (original) => (to) => {
    for (let i = s.level > to ? s.levelStart[to]! : s.trailSize; i < s.trailSize; i++) phase.set(s.trail[i]! >> 1, s.trail[i]!);
    original(to);
  });

  wrap("decide", (original) => () => {
    let best = -1;
    for (let v = 0; v < s.vars; v++) if (s.values[2 * v] === 0 && (best < 0 || s.order.score[v]! > s.order.score[best]!)) best = v;
    const expected = phase.get(best) ?? 2 * best + (s.phases[best]! ^ 1);
    original();
    must(s.trail[s.trailSize - 1] === expected, () => `the decision is ${s.trail[s.trailSize - 1]}, not ${expected}: the highest score, with the phase it had last`);
  });

  let restarts = 0;
  wrap("restart", (original) => () => {
    must(s.stats().conflicts >= s.restartAt, "a restart came too early");
    original();
    restarts++;
    must(s.level === 0 && s.restartAt - s.stats().conflicts === luby(restarts + 1) * restartBase, () => `restart ${restarts} is not followed by the Luby interval`);
  });

  wrap("reduce", (original) => () => {
    const reasons = new Set(Array.from(s.trail.subarray(0, s.trailSize), (l) => s.reasons[l >> 1]!));
    const rows = live().filter((ref) => s.arena[ref + 1]! & LEARNED).map((ref) => ({
      id: id(ref), size: s.arena[ref]!, lbd: s.arena[ref + 1]! >> LBD_SHIFT, used: (s.arena[ref + 1]! & USED) / 4,
      reason: reasons.has(ref),
    }));
    const weak = rows.filter((r) => !r.reason && r.lbd > 2 && !(r.lbd <= 6 && r.used > 0));
    weak.sort((a, b) => a.used - b.used || b.lbd - a.lbd || b.size - a.size || a.id - b.id);
    const gone = new Set(weak.slice(0, Math.floor(weak.length / 2)).map((r) => r.id));
    original();
    const left = live().filter((ref) => s.arena[ref + 1]! & LEARNED);
    must(left.map(id).join() === rows.filter((r) => !gone.has(r.id)).map((r) => r.id).join(), "a reduction removed other clauses than the weaker half");
    must(left.every((ref) => s.arena[ref + 1]! >> LBD_SHIFT <= 2 || (s.arena[ref + 1]! & USED) === 0), "a reduction kept the count of uses");
  });

  wrap("compact", (original) => () => {
    original();
    invariants();
  });

  return {
    check: invariants,
    /** After the answer: an "unsat" must have a clause that level 0 falsifies. */
    finish: (answer) => {
      showUnits();
      must(s.level === 0, "the solver did not go back to level 0");
      if (answer === "unsat") must(s.refuted >= 0 && [...clauseOf(s.refuted)].every((l) => units.has(l ^ 1)), "unsat, and no clause is falsified at level 0");
      else must(s.refuted < 0, "a clause is falsified at level 0, and the answer is not unsat");
    },
    seen,
  };
}
