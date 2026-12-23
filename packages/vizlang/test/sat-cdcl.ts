// The gates of the SAT solver's core (M0.3; docs/design/0.3-m0-solver.md, 6.1 without the BMC unrollings, the proofs and the
// incremental sequences, which come with their milestones), and the mutations that each must find.
//   tsx test/sat-cdcl.ts            the gates, and each mutation on the programs that find it
//   tsx test/sat-cdcl.ts --find     each mutation on every program of every gate; prints the gates that find it (minutes;
//                                   --only TEXT: the mutations whose name has it, or one of A|B)
//   tsx test/sat-cdcl.ts --time     the first, with the time of each gate
//   tsx test/sat-cdcl.ts --speed    propagations and conflicts per second on some generated families (not a gate)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CdclSolver } from "../src/sat/solver.js";
import type { SolverOptions } from "../src/sat/solver.js";
import { VarOrder } from "../src/sat/order.js";
import type { SolverStats } from "../src/sat/types.js";
import { eachMutant, foundBy } from "./mutant.js";
import type { FoundBy, Mutation, MutantGate, Program } from "./mutant.js";
import { enumerate, parity, pigeonhole, random, random3, randomCnf, unsatisfied } from "./sat-cnf.js";
import type { Cnf, Known } from "./sat-cnf.js";
import { watch } from "./sat-watch.js";

type Module = { CdclSolver: typeof CdclSolver; VarOrder: typeof VarOrder };
const seeds = (n: number): number[] => Array.from({ length: n }, (_, i) => i);

const FAMILIES: Record<string, () => Known> = {
  "pigeonhole 6 in 6": () => pigeonhole(6, 6),
  "pigeonhole 6 in 5": () => pigeonhole(6, 5),
  "pigeonhole 8 in 7": () => pigeonhole(8, 7),
  "pigeonhole 20 in 20": () => pigeonhole(20, 20),
  "parity 9, differ": () => parity(9, false, 1),
  "parity 13, differ": () => parity(13, false, 2),
  "parity 15, differ": () => parity(15, false, 3),
  "parity 60, equal": () => parity(60, true, 4),
  "planted 3-SAT, 200 variables": () => random3(200, 852, true, 5),
  "planted 3-SAT, 2000 variables": () => random3(2000, 7000, true, 4),
  "3-SAT, 100 variables, ratio 4.3": () => random3(100, 430, false, 6),
  "3-SAT, 150 variables, ratio 4.5": () => random3(150, 675, false, 7),
  "3-SAT, 160 variables, ratio 5": () => random3(160, 800, false, 8),
};
/** small enough to watch each step */
const WATCHED = ["pigeonhole 6 in 6", "pigeonhole 6 in 5", "pigeonhole 8 in 7", "parity 9, differ", "parity 13, differ", "planted 3-SAT, 200 variables",
  "3-SAT, 100 variables, ratio 4.3", "3-SAT, 150 variables, ratio 4.5", "3-SAT, 160 variables, ratio 5"];

/** Short intervals, so that small formulas restart and reduce; a third of the runs have the normal ones. */
function options(x: number): SolverOptions {
  return x % 3 === 0 ? {} : { restartBase: 1 + (x % 4), reduceBase: 1 + (x % 7), reduceStep: x % 2 };
}
const formula = (x: Program): Cnf => (typeof x === "number" ? randomCnf(x) : FAMILIES[x]!());
const optionsOf = (x: Program): SolverOptions => (typeof x === "number" ? options(x) : {});
/** A bound that no formula here comes near, so that a mutant that never ends is found and not waited for. */
const ENOUGH = { conflicts: 20_000, ticks: 12_000_000 };

function build(mod: Module, f: Cnf, o: SolverOptions): CdclSolver {
  const s = new mod.CdclSolver(o);
  for (let v = 0; v < f.vars; v++) s.newVar();
  for (const c of f.clauses) s.addClause(c);
  return s;
}
/** Everything that a run gives. */
function outcome(s: CdclSolver, vars: number, answer: string): string {
  const model = Array.from({ length: vars }, (_, i) => s.value(i + 1));
  return JSON.stringify([answer, model.map((b) => (b === undefined ? "?" : +b)).join(""), s.stats(), Array.from(s.arena.subarray(0, s.arenaUsed))]);
}
function wrongModel(s: CdclSolver, f: Cnf): string | null {
  const c = unsatisfied(f.clauses, (l) => s.value(l));
  return c ? `the model does not satisfy ${JSON.stringify(c)}` : null;
}

// what the runs of the unmutated solver reached, summed, to show that each part was at work
const reached: Record<string, number> = {};
const reach = (what: Record<string, number>): void => { for (const [k, n] of Object.entries(what)) reached[k] = (reached[k] ?? 0) + n; };
const reachStats = (s: SolverStats): void => reach({ ...s });

type GateName = "enumeration" | "families" | "watched" | "twice" | "budgets" | "limits" | "phases" | "order" | "calls";

function gates(mod: Module): Record<GateName, MutantGate> {
  /** a failure is a wrong result, or an exception */
  const gate = (bad: (x: Program) => string | null, programs?: readonly Program[]): MutantGate => ({
    ...(programs ? { programs: () => programs } : {}),
    bad: (x) => { try { return bad(x); } catch (e) { return `${(e as Error).name}: ${(e as Error).message}`; } },
  });
  return {
    enumeration: gate((x) => {
      const f = formula(x), want = enumerate(f) ? "sat" : "unsat", s = build(mod, f, optionsOf(x)), got = s.solve([], ENOUGH);
      reachStats(s.stats());
      reach({ [got]: 1 });
      return got !== want ? `${got}, and enumeration says ${want}` : got === "sat" ? wrongModel(s, f) : s.solve() !== "unsat" ? "unsat does not last" : null;
    }, seeds(2500)),

    families: gate((x) => {
      const f = FAMILIES[x]!(), s = build(mod, f, {}), got = s.solve([], ENOUGH);
      reachStats(s.stats());
      if (got === "unknown" || (f.answer !== null && got !== f.answer)) return `${got}, and the answer is ${f.answer ?? "sat or unsat"}`;
      return got === "sat" ? wrongModel(s, f) : null;
    }, Object.keys(FAMILIES)),

    watched: gate((x) => {
      const f = formula(x), o = optionsOf(x), s = build(mod, f, o), w = watch(s, f.clauses, typeof x === "number" ? 3 : 100, o.restartBase ?? 100), got = s.solve([], ENOUGH);
      w.finish(got);
      reach({ "learned clauses shown": w.seen.chains, "fixpoints checked": w.seen.checks });
      if (got === "unknown") return "unknown";
      return got === "sat" ? wrongModel(s, f) : null;
    }, [...seeds(300), ...WATCHED]),

    twice: gate((x) => {
      const f = formula(x), run = (): string => { const s = build(mod, f, optionsOf(x)); return outcome(s, f.vars, s.solve([], ENOUGH)); };
      const a = run(), b = run();
      return a === b ? null : "two runs differ";
    }, [...seeds(300), ...Object.keys(FAMILIES)]),

    // the same formula in many short calls: "unknown" within the bound, never a wrong answer, and nothing lost between two calls
    budgets: gate((x) => {
      const f = formula(x), want = typeof x === "number" ? (enumerate(f) ? "sat" : "unsat") : FAMILIES[x]!().answer;
      for (const kind of ["conflicts", "propagations", "ticks"] as const) {
        const s = build(mod, f, optionsOf(x));
        const propagate = s.propagate.bind(s);
        let got = "unknown", bound = 0, late = false;
        s.propagate = () => { if (s.level > 0 && s.stats()[kind] >= bound) late = true; return propagate(); };
        for (let n = 0; got === "unknown"; n = kind === "conflicts" ? 1 + (n % 5) : 2 * n + 1) {
          const before = s.stats();
          bound = before[kind] + n;
          got = s.solve([], { [kind]: n });
          if (late) return `the search went on after ${n} ${kind}`;
          const spent = s.stats()[kind] - before[kind];
          reach({ "calls cut by a budget": got === "unknown" ? 1 : 0 });
          if (got === "unknown" && spent < n) return `unknown after ${spent} ${kind} of ${n}`;
          if (got === "unknown" && (s.value(1) !== undefined || s.level !== 0)) return "unknown, with a model or above level 0";
          // past the bound, a call may still find that level 0 has a conflict
          if (kind === "conflicts" && spent > n + (got === "unsat" ? 1 : n === 0 ? 1 : 0)) return `${spent} conflicts with a budget of ${n}`;
          if (s.stats().conflicts > ENOUGH.conflicts) return "no answer";
        }
        if (got !== want) return `${got} in short calls (${kind}), and the answer is ${want}`;
        const bad = got === "sat" ? wrongModel(s, f) : null;
        if (bad) return bad;
      }
      return null;
    }, [...seeds(600), "pigeonhole 6 in 5", "parity 9, differ", "parity 13, differ", "planted 3-SAT, 200 variables"]),

    // a small arena, or few ids: "unknown" from then on, or the right answer; never an exception
    limits: gate((x) => {
      const f = FAMILIES[x]!(), free = build(mod, f, {}), cells = free.arenaUsed, ids = f.clauses.length;
      for (const o of [{ maxCells: cells + 300 }, { maxCells: 4 * cells }, { maxId: ids }, { maxId: ids + 40 }, {}] as SolverOptions[]) {
        const s = build(mod, f, o), got = s.solve([], ENOUGH);
        if (got !== "unknown" && got !== f.answer) return `${got} with the limits ${JSON.stringify(o)}, and the answer is ${f.answer}`;
        if (s.arenaUsed > (o.maxCells ?? Infinity) || s.watches.length > (o.maxCells ?? Infinity) || s.nextId - 1 > (o.maxId ?? Infinity)) return `the limits ${JSON.stringify(o)} were passed`;
        if (got === "unknown") {
          reach({ "runs cut by a limit": 1 });
          if (s.solve() !== "unknown" || s.value(1) !== undefined) return "an answer after a limit was reached";
        }
      }
      return null;
    }, ["pigeonhole 6 in 5", "pigeonhole 8 in 7", "parity 13, differ"]),

    // the caller's phases: with every phase set to a model, no conflict; and a saved phase is not the caller's any more
    phases: gate((x) => {
      const f = FAMILIES[x]!(), s = build(mod, f, {});
      if (s.solve([], ENOUGH) !== "sat") return "not sat";
      const model = Array.from({ length: f.vars }, (_, i) => (s.value(i + 1) ? i + 1 : -(i + 1)));
      const t = build(mod, f, {});
      for (const l of model) t.setPhase(l);
      if (t.solve() !== "sat" || t.stats().conflicts !== 0) return `${t.stats().conflicts} conflicts with the phases of a model`;
      if (model.some((l) => t.value(l) !== true)) return "another model than the phases say";
      for (const l of model) t.setPhase(-l);
      if (t.solve() !== "sat" || model.some((l) => t.value(l) !== true)) return "a phase was not saved";
      return null;
    }, ["pigeonhole 6 in 6", "planted 3-SAT, 200 variables", "parity 60, equal"]),

    // the heap against a list, on random operations; the scores grow fast enough to be scaled down
    order: gate((x) => {
      const rnd = random(x as number), n = 1 + rnd(40), o = new mod.VarOrder(), scores = new Map<number, number>(), inside = new Set<number>();
      let increment = 1;
      o.grow(n);
      for (let step = 0; step < 3000; step++) {
        const v = rnd(n), what = rnd(8);
        if (what === 0) { o.insert(v); inside.add(v); }
        else if (what === 1 && inside.size > 0) {
          const best = [...inside].sort((a, b) => (scores.get(b) ?? 0) - (scores.get(a) ?? 0) || a - b)[0]!, got = o.pop();
          if (got !== best) return `step ${step}: ${got} comes out, and ${best} is first`;
          inside.delete(best);
        } else if (what < 4) {
          const s = (scores.get(v) ?? 0) + increment;
          o.bump(v);
          scores.set(v, s);
          if (s > 1e100) {
            reach({ "scores scaled down": 1 });
            for (const [w, y] of scores) scores.set(w, y * 1e-100);
            increment *= 1e-100;
          }
        } else { o.decay(); increment *= 1 / 0.95; if (rnd(400) === 0) { o.increment *= 1e30; increment *= 1e30; } }
      }
      return null;
    }, seeds(60)),

    calls: gate(() => {
      const refused = (what: string, f: () => unknown): string | null => { try { f(); return `${what} is accepted`; } catch { return null; } };
      const s = new mod.CdclSolver();
      if (s.solve() !== "sat" || s.stats().decisions !== 0) return "a formula without variables";
      const t = new mod.CdclSolver();
      if (t.newVar() !== 1 || t.newVar() !== 2 || t.value(1) !== undefined) return "newVar";
      const before = JSON.stringify([t.stats(), t.arenaUsed, t.nextId]);
      const bad = [0, 3, -3, 1.5, NaN, Infinity, "1" as never, undefined as never].map((l) => refused(`the literal ${String(l)}`, () => t.addClause([1, l])) ?? refused(`value(${String(l)})`, () => t.value(l)) ?? refused(`setPhase(${String(l)})`, () => t.setPhase(l)));
      if (JSON.stringify([t.stats(), t.arenaUsed, t.nextId]) !== before) return "a refused clause left something behind";
      t.addClause([1, -1]);
      t.addClause([2, 2, 2]);
      t.addClause([-2, 1, -2]);
      bad.push(refused("an assumption", () => t.solve([1])), refused("a negative budget", () => t.solve([], { conflicts: -1 })), refused("a budget that is no number", () => t.solve([], { ticks: NaN })));
      if (t.solve() !== "sat" || t.value(1) !== true || t.value(-2) !== false) return "a unit and its implication";
      bad.push(refused("a clause after a call", () => t.addClause([1])));
      const e = new mod.CdclSolver();
      e.newVar();
      e.addClause([]);
      if (e.solve() !== "unsat" || e.value(1) !== undefined) return "the empty clause";
      for (const o of [{ restartBase: 0 }, { reduceBase: 0.5 }, { reduceStep: -1 }, { maxCells: 2 ** 31 }, { maxId: NaN }]) bad.push(refused(JSON.stringify(o), () => new mod.CdclSolver(o)));
      return bad.find((b) => b !== null) ?? null;
    }),
  };
}

type Case = Mutation & { part: string; by: FoundBy<GateName> };
const S = "sat/solver.ts", O = "sat/order.ts";
const MUTATIONS: Case[] = [
  { part: "arena", name: "growing the arena loses the clauses", file: S, from: "larger.set(cells.subarray(0, used));", to: "", by: { enumeration: [80], watched: [28], phases: ["parity 60, equal"] } },
  { part: "arena", name: "a compaction does not move the reasons", file: S, from: "reasons[l >> 1] = to;", to: "{}", by: { enumeration: [967], watched: [38], twice: [25] } },
  { part: "arena", name: "a compaction moves one cell too few", file: S, from: "for (let at = ref; at < next; at++) arena[to + at - ref]", to: "for (let at = ref; at < next - 1; at++) arena[to + at - ref]", by: { enumeration: [24], watched: [3], phases: ["planted 3-SAT, 200 variables"] } },
  { part: "arena", name: "the limit of the arena is not checked", file: S, from: `if (need > this.maxCells) throw new Limit("too many cells");`, to: "", by: { limits: ["pigeonhole 6 in 5"] } },
  { part: "arena", name: "the limit of the ids is not checked", file: S, from: `if (this.nextId > this.maxId) throw new Limit("too many clause ids");`, to: "", by: { limits: ["pigeonhole 6 in 5"] } },
  { part: "watches", name: "a moved watch is not added to the new list", file: S, from: "this.watch(next, implied, ref);", to: "", by: { enumeration: [18], watched: [15], phases: ["planted 3-SAT, 200 variables"] } },
  { part: "watches", name: "a moved watch also stays in the old list", file: S, from: "watches = this.watches;\n              continue;", to: "watches = this.watches;", by: { enumeration: [6], watched: [0], phases: ["parity 60, equal"] } },
  { part: "watches", name: "a list that moves leaves its last watch behind", file: S, from: "this.watches.copyWithin(to, from, from + size);", to: "this.watches.copyWithin(to, from, from + size - 2);", by: { enumeration: [34], watched: [24], phases: ["planted 3-SAT, 200 variables"] } },
  { part: "watches", name: "after a conflict the rest of the list is dropped", file: S, from: "while (from < end) watches[to++] = watches[from++]!;", to: "", by: { enumeration: [450], watched: [26], phases: ["planted 3-SAT, 200 variables"] } },
  { part: "propagation", name: "the search for a new watch skips a literal", file: S, from: "let at = base + 2;\n", to: "let at = base + 3;\n", by: { enumeration: [18], watched: [1], phases: ["pigeonhole 6 in 6"] } },
  { part: "propagation", name: "a falsified clause of two literals is no conflict", file: S, from: "if (now < 0) {", to: "if (now < 0 && ref < 0) continue;\n        if (now < 0) {", by: { enumeration: [13], watched: [1], limits: ["pigeonhole 6 in 5"] } },
  { part: "propagation", name: "a backjump leaves the head of the trail", file: S, from: "this.head = start;", to: "", by: { enumeration: [20], watched: [3], phases: ["planted 3-SAT, 200 variables"] } },
  { part: "analysis", name: "the analysis stops one literal early", file: S, from: "if (--open === 0) break;", to: "if (--open <= 1) break;", by: { enumeration: [51], watched: [21], phases: ["planted 3-SAT, 200 variables"] } },
  { part: "analysis", name: "the level to go back to is that of any literal", file: S, from: "if (levels[learnt[i]! >> 1]! > levels[learnt[1]! >> 1]!) {", to: "if (false) {", by: { enumeration: [54], watched: [11], phases: ["planted 3-SAT, 200 variables"] } },
  { part: "analysis", name: "a literal of level 1 is left out as if of level 0", file: S, from: "if (levels[v] === 0) {", to: "if (levels[v]! <= 1 && this.level > 1) {", by: { enumeration: [117], watched: [20], budgets: [84] } },
  { part: "minimization", name: "a decision counts as implied", file: S, from: "if (mark === FAILED || reasons[w] === NO_REASON || levelStamp", to: "if (reasons[w] === NO_REASON) continue;\n        if (mark === FAILED || levelStamp", by: { enumeration: [521], watched: [41], budgets: [521] } },
  { part: "minimization", name: "what failed counts as implied", file: S, from: "mark === KEPT || mark === IMPLIED || mark === ROOT", to: "mark !== 0", by: { enumeration: [914], watched: [40] } },
  { part: "minimization", name: "nothing is removed (slower)", file: S, from: "this.reasons[v] !== NO_REASON && this.impliedByOthers(v)", to: "false", by: { watched: [24], budgets: [41] } },
  { part: "EVSIDS", name: "a variable is not put back in the heap", file: S, from: "this.order.insert(v);", to: "", by: { enumeration: [11], watched: [8], phases: ["pigeonhole 6 in 6"] } },
  { part: "EVSIDS", name: "a bumped variable stays where it was in the heap (slower)", file: O, from: "else if (this.place[v]! >= 0) this.up(this.place[v]!, v);", to: "", by: { watched: [3], order: [0], families: ["planted 3-SAT, 2000 variables"] } },
  { part: "EVSIDS", name: "the heap is not built again after scaling (slower)", file: O, from: "for (let i = (this.size >> 1) - 1; i >= 0; i--) this.down(i, this.heap[i]!);", to: "", by: { order: [29] } },
  { part: "EVSIDS", name: "the increment does not grow (slower)", file: S, from: "this.order.decay();", to: "", by: { watched: [2], families: ["planted 3-SAT, 2000 variables"] } },
  { part: "phases", name: "the complement of the phase is saved (slower)", file: S, from: "this.phases[v] = 2 | ((l & 1) ^ 1);", to: "this.phases[v] = 2 | (l & 1);", by: { watched: [3], phases: ["pigeonhole 6 in 6"] } },
  { part: "phases", name: "the caller's phase replaces a saved one", file: S, from: "if ((this.phases[l >> 1]! & 2) === 0) ", to: "", by: { phases: ["parity 60, equal"] } },
  { part: "phases", name: "a random first phase", file: S, from: "this.order.insert(this.vars++);", to: "this.phases[this.vars] = Math.random() < 0.5 ? 1 : 0;\n    this.order.insert(this.vars++);", by: { twice: [3] } },
  { part: "restarts", name: "the intervals double without end (slower)", file: S, from: "if ((this.lubyU & -this.lubyU) === this.lubyV) {", to: "if (false) {", by: { watched: [8] } },
  { part: "restarts", name: "a restart keeps the assigned variables", file: S, from: "private restart(): void {\n    this.backtrack(0);", to: "private restart(): void {\n    this.level = 0;", by: { enumeration: [41], watched: [20], phases: ["planted 3-SAT, 200 variables"] } },
  { part: "reduction", name: "a reason is removed", file: S, from: "if (this.isReason(ref) || (lbd", to: "if ((lbd", by: { enumeration: [308], watched: [260], budgets: [472] } },
  { part: "reduction", name: "only the first literal is looked at to know a reason", file: S, from: " || (this.values[b]! > 0 && this.reasons[b >> 1] === ref);", to: ";", by: { enumeration: [1678], budgets: [472] } },
  { part: "reduction", name: "a clause given is removed", file: S, from: "if ((flags & LEARNED) === 0 || lbd <= TIER1) continue;", to: "if ((flags & LEARNED) !== 0 && lbd <= TIER1) continue;", by: { enumeration: [8], watched: [8], phases: ["planted 3-SAT, 200 variables"] } },
  { part: "reduction", name: "the first tier is not kept (slower)", file: S, from: "const TIER1 = 2;", to: "const TIER1 = 1;", by: { watched: [28] } },
  { part: "reduction", name: "the second tier is not kept (slower)", file: S, from: "const TIER2 = 6;", to: "const TIER2 = 2;", by: { watched: [28] } },
  { part: "reduction", name: "the stronger half goes (slower)", file: S, from: "if (i < half) this.remove(weak[i]!);", to: "if (i >= weak.length - half) this.remove(weak[i]!);", by: { watched: [38] } },
  { part: "root", name: "a shortened clause loses the literals not assigned", file: S, from: "if (this.values[l]! >= 0) arena[to++] = l;", to: "if (this.values[l]! > 0 || to < ref + HEADER + 2) arena[to++] = l;", by: { enumeration: [24], watched: [24], budgets: [24] } },
  { part: "root", name: "a clause with a false literal is removed", file: S, from: "else if (value < 0) shorter = true;", to: "else if (value < 0) satisfied = true;", by: { enumeration: [24], watched: [3], limits: ["pigeonhole 6 in 5"] } },
  { part: "root", name: "the reasons of level 0 are kept after their clauses", file: S, from: "for (let i = this.simplifiedTo; i < this.trailSize; i++) this.reasons[this.trail[i]! >> 1] = NO_REASON;", to: "", by: { watched: [3] } },
  { part: "root", name: "a shortened clause keeps its id", file: S, from: "arena[ref + ID] = this.newId();", to: "", by: { watched: [3] } },
  { part: "root", name: "a clause that units falsify is ignored", file: S, from: "this.refuted = ref;\n        return false;", to: "continue;", by: { enumeration: [12], watched: [12], twice: [62] } },
  { part: "budgets", name: "a budget ends in unsat", file: S, from: `this.backtrack(0);\n    return "unknown";`, to: `this.backtrack(0);\n    return "unsat";`, by: { budgets: [4] } },
  { part: "budgets", name: "the ticks are not counted against the budget", file: S, from: " || n.ticks >= ticks;", to: ";", by: { budgets: [2] } },
  { part: "budgets", name: "a call that is cut stays above level 0", file: S, from: `this.backtrack(0);\n    return "unknown";`, to: `return "unknown";`, by: { budgets: [3] } },
  { part: "budgets", name: "the budget counts from the first call", file: S, from: "return this.counts[name] + n;", to: "return n;", by: { budgets: [3] } },
];

/** Two loops of the solver end because its data are right. In a mutant they must end too: these edits make them throw. */
const ENDS: [string, string, "sat/solver.ts" | "sat/order.ts"][] = [
  ["do uip = trail[--at]!; while (marks[uip >> 1] !== RESOLVED);", `do { if (at === 0) throw new Error("no implication point"); uip = trail[--at]!; } while (marks[uip >> 1] !== RESOLVED);`, S],
  ["const heap = this.heap, first = heap[0]!", `if (this.size === 0) throw new Error("the heap is empty");\n    const heap = this.heap, first = heap[0]!`, O],
];

const here = path.dirname(fileURLToPath(import.meta.url));
const began = Date.now();
const find = process.argv.includes("--find"), only = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1]! : "";
let failures = 0;
const line = (ok: boolean, what: string): void => {
  if (!ok) failures++;
  console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`);
};

if (process.argv.includes("--speed")) {
  for (const [name, f] of [
    ["pigeonhole 9 in 8", pigeonhole(9, 8)], ["parity 17, differ", parity(17, false, 1)], ["3-SAT, 200 variables, ratio 4.5", random3(200, 900, false, 3)],
    ["planted 3-SAT, 20000 variables, ratio 3.5", random3(20000, 70000, true, 4)],
  ] as [string, Known][]) {
    const s = build({ CdclSolver, VarOrder }, f, {}), t = performance.now(), got = s.solve([], { conflicts: 20_000 }), seconds = (performance.now() - t) / 1000, n = s.stats();
    console.log(`${name}: ${got}, ${seconds.toFixed(2)} s, ${n.conflicts} conflicts; per second: ${Math.round(n.propagations / seconds)} propagations, ${Math.round(n.conflicts / seconds)} conflicts, ${Math.round(n.ticks / seconds)} ticks`);
  }
  process.exit(0);
}

console.log("[the sources]");
{
  // 7.1: src/sat imports nothing outside itself; 3.10: no clock and no randomness
  const dir = path.join(here, "..", "src", "sat"), files = fs.readdirSync(dir).filter((f) => f.endsWith(".ts"));
  const bad = files.flatMap((f) => {
    const text = fs.readFileSync(path.join(dir, f), "utf8");
    const imports = [...text.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)].map((m) => m[1]!).filter((m) => !/^\.\/[\w-]+\.js$/.test(m));
    const uses = text.replace(/\/\/.*|\/\*[^]*?\*\//g, "").match(/\b(?:Math\.(?!(?:min|max|abs|floor)\b)\w+|Date|performance|process|globalThis|crypto|setTimeout)\b/g) ?? [];
    return [...imports, ...uses].map((x) => `${f}: ${x}`);
  });
  line(files.length >= 3 && bad.length === 0, `src/sat imports only itself, and uses no clock, no randomness and no inexact function (${files.length} files)${bad.length ? `: ${bad.join(", ")}` : ""}`);
}

console.log("[the gates]");
for (const [name, g] of Object.entries(gates({ CdclSolver, VarOrder }))) {
  const programs = g.programs?.() ?? [""], started = Date.now();
  const bad = programs.map((x) => [x, g.bad(x)] as const).filter(([, b]) => b !== null);
  line(bad.length === 0, `${name}: ${programs.length} programs${bad.length ? `; ${bad.length} fail, the first is ${bad[0]![0]}: ${bad[0]![1]}` : ""}${process.argv.includes("--time") ? ` (${Date.now() - started} ms)` : ""}`);
}
const idle = ["sat", "unsat", "restarts", "reduced", "satisfied", "strengthened", "minimizedLiterals", "learned clauses shown", "fixpoints checked", "scores scaled down", "calls cut by a budget", "runs cut by a limit"].filter((k) => !((reached[k] ?? 0) >= 5));
line(idle.length === 0, `every part was at work: ${idle.length ? `too few of ${idle.join(", ")}; ` : ""}${JSON.stringify(reached)}`);

console.log("[each mutation fails a gate]");
const gatesDone = Date.now();
await eachMutant(MUTATIONS.filter((m) => only.split("|").some((x) => m.name.includes(x))).map((m) => ({ ...m, also: ENDS })), async (m, _check, load) => {
  const c = m as Case, mod = { ...(await load(S) as object), ...(await load(O) as object) } as Module, all = gates(mod);
  const by = find ? Object.fromEntries(Object.keys(all).map((g) => [g, []])) as FoundBy<GateName> : c.by;
  const r = foundBy(m.name, by, all, find);
  if (find) console.log(`  ${r.text}`);
  else line(r.ok, `${c.part}: ${r.text}`);
}, false, false, "sat");
{
  const parts = ["arena", "watches", "propagation", "analysis", "minimization", "EVSIDS", "phases", "restarts", "reduction", "root", "budgets"];
  line(parts.every((p) => MUTATIONS.some((m) => m.part === p)), `every part has a mutation (${MUTATIONS.length} mutations, ${parts.length} parts)`);
}

if (process.argv.includes("--time")) console.log(`  gates ${gatesDone - began} ms, mutations ${Date.now() - gatesDone} ms`);
console.log(failures ? `sat-cdcl: ${failures} FAILED` : "sat-cdcl: all passed");
process.exit(failures ? 1 : 0);
