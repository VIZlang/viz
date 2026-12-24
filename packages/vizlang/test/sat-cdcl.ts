// The gates of the SAT solver and of the proofs it writes (M0.3 to M0.5; docs/design/0.3-m0-solver.md, 6.1 without the BMC
// unrollings, which test/sat-aig.ts has), and the mutations that each must find.
//   tsx test/sat-cdcl.ts            the gates, and each mutation on the programs that find it
//   tsx test/sat-cdcl.ts --find     each mutation on every program of every gate; prints the gates that find it (minutes;
//                                   --only TEXT: the mutations whose name has it, or one of A|B)
//   tsx test/sat-cdcl.ts --time     the first, with the time of each gate
//   tsx test/sat-cdcl.ts --speed    the speed of the search on some generated families, the size of the proofs and the
//                                   time of logging and checking (not a gate)
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ProofLog } from "../src/sat/proof.js";
import { solveWithProof } from "../src/sat/prove.js";
import { CdclSolver, HEADER } from "../src/sat/solver.js";
import type { SolverOptions } from "../src/sat/solver.js";
import { VarOrder } from "../src/sat/order.js";
import { checkLrat } from "../src/trusted/lrat-check.js";
import { foundBy } from "./mutant.js";
import type { FoundBy, MutantGate, Program } from "./mutant.js";
import { enumerate, parity, pigeonhole, random, random3, randomCnf, unsatisfied } from "./sat-cnf.js";
import type { Cnf, Known } from "./sat-cnf.js";
import type { Budget } from "../src/sat/types.js";
import { byDefinition, checks, pick } from "./sat-lib.js";
import { watch } from "./sat-watch.js";

type Module = { CdclSolver: typeof CdclSolver; VarOrder: typeof VarOrder; ProofLog: typeof ProofLog; solveWithProof: typeof solveWithProof };
/** From the review of M0.3: 56 of the 4096 assignments satisfy it. One call said "sat"; a call with a budget of two
 *  conflicts and then one without a budget said "unsat", because the second took the learned clauses for given ones. */
const REVIEWED: Cnf = {
  vars: 12,
  clauses: [
    [6, 1, -5], [-9, -6, -9], [-6, 1, 3], [2, 7, 11], [-4, -11, -8], [-9, -11, 6], [-7, -7, 5], [-12, -2, 4], [10, 8, 2],
    [-12, 10, 11], [-5, 12, -5], [-10, 9, -10], [-8, -1, 2], [7, -5, -10], [9, -4, 8], [-11, 7, -8], [-1, -9, -7], [-6, 9, -6],
  ],
};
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
const WATCHED = ["pigeonhole 6 in 6", "pigeonhole 6 in 5", "parity 9, differ", "3-SAT, 100 variables, ratio 4.3", "3-SAT, 160 variables, ratio 5"];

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
/** What a run gives and does. */
function outcome(s: CdclSolver, vars: number, answer: string): string {
  return JSON.stringify([answer, Array.from({ length: vars }, (_, i) => { const b = s.value(i + 1); return b === undefined ? "?" : +b; }).join(""), s.stats()]);
}
const sameNumbers = (a: Int32Array, b: Int32Array): boolean => Buffer.compare(Buffer.from(a.buffer, a.byteOffset, a.byteLength), Buffer.from(b.buffer, b.byteOffset, b.byteLength)) === 0;

/** The checker's word on a run's proof. After "unsat" the proof must be accepted. After any other answer it must be
 *  refused for one reason only, that it does not end: each step was checked, so each learned clause follows. Then the
 *  clauses that the proof has not deleted must be those that the solver holds, with the units that level 0 names. */
function judge(s: CdclSolver, f: Cnf, answer: string, proof: Int32Array): string | null {
  const r = checkLrat(f.clauses, proof);
  if (r.accepted !== (answer === "unsat") || (!r.accepted && r.reason !== "no_empty_clause")) return `${answer}, and the checker says ${JSON.stringify(r)}`;
  const live = new Map<number, number>(f.clauses.map((c, i) => [i + 1, c.some((l) => c.includes(-l)) ? 0 : new Set(c).size]));
  for (let i = 0; i < proof.length;) {
    if (proof[i] === 2) { live.delete(proof[i + 1]!); i += 3; continue; }
    const c = i + 2, end = proof.indexOf(0, c);
    live.set(proof[i + 1]!, end - c);
    i = proof.indexOf(0, end + 1) + 1;
  }
  const held = new Set<number>();
  for (let ref = 0; ref < s.arenaUsed; ref += HEADER + s.arena[ref]!) if (s.arena[ref]! > 1) held.add(s.arena[ref + 2]!);
  for (const [id, size] of live) if (size > 1 && !held.delete(id)) return `clause ${id} is in the proof, and the solver does not hold it`;
  return held.size > 0 ? `the solver holds clause ${[...held][0]}, and the proof does not` : null;
}
function wrongModel(s: CdclSolver, f: Cnf): string | null {
  const c = unsatisfied(f.clauses, (l) => s.value(l));
  return c ? `the model does not satisfy ${JSON.stringify(c)}` : null;
}

// what the runs of the unmutated solver reached, summed, to show that each part was at work
const reached: Record<string, number> = {};
const reach = (what: Record<string, number>): void => { for (const [k, n] of Object.entries(what)) reached[k] = (reached[k] ?? 0) + n; };

/** the proofs, answers, models and statistics of the families and of some random programs, to compare with those of
 *  another process */
const hash = createHash("sha256");
const HASHED = 200;
const hashRun = (proof: Int32Array, outcome: string): void => { hash.update(new Uint8Array(proof.buffer, proof.byteOffset, proof.byteLength)).update(outcome); };

type GateName = "random" | "families" | "watched" | "budgets" | "bounds" | "limits" | "phases" | "order" | "log" | "edits" | "calls" | "incremental";

/** the pigeons that are assumed to be there, of 7 in 6 holes: pigeon p has a hole, or its literal is false */
const GROUPS = "pigeonhole 7 in 6, a group for each pigeon";
const HARDER = ["3-SAT, 60 variables, ratio 4, growing", "3-SAT, 90 variables, ratio 3.8, growing"];

function gates(mod: Module): Record<GateName, MutantGate> {
  /** a failure is a wrong result, or an exception */
  const gate = (bad: (x: Program) => string | null, programs?: readonly Program[]): MutantGate => ({
    ...(programs ? { programs: () => programs } : {}),
    bad: (x) => { try { return bad(x); } catch (e) { return `${(e as Error).name}: ${(e as Error).message}`; } },
  });
  /** One formula, without logging and with it: the same search. The proof is checked, so an "unsat" is right without a
   *  known answer; and a model is evaluated. `hashed`: another process runs it too. `again`: a second run here gives the
   *  same bytes. */
  const solved = (f: Cnf, o: SolverOptions, want: string | null, hashed: boolean, again: boolean): string | null => {
    const s = build(mod, f, o), got = s.solve([], ENOUGH), first = outcome(s, f.vars, got);
    const t = build(mod, f, { ...o, proof: true }), logged = t.solve([], ENOUGH);
    if (outcome(t, f.vars, logged) !== first) return "another search with the proof than without it";
    const proof = t.takeProof();
    if (mod.CdclSolver === CdclSolver) {
      reach({ ...s.stats(), [got]: 1, "numbers of proofs": proof.length });
      if (hashed) hashRun(proof, first);
    }
    if (got === "unknown" || (want !== null && got !== want)) return `${got}, and the answer is ${want ?? "sat or unsat"}`;
    const bad = (got === "sat" ? wrongModel(s, f) : null) ?? judge(t, f, got, proof);
    if (bad || !again) return bad;
    const u = build(mod, f, { ...o, proof: true });
    if (outcome(u, f.vars, u.solve([], ENOUGH)) !== first || !sameNumbers(u.takeProof(), proof)) return "two runs differ";
    return null;
  };
  /** One solver and the clauses it was given, kept here. `ask` compares an answer with a solver of its own on the clauses
   *  and the assumptions as units, and certifies a core as 0.3-m0-proof.md, K1', says. */
  const incremental = (s: CdclSolver, clauses: number[][], small: boolean) => {
    const refused = (f: () => unknown): boolean => { try { f(); return false; } catch { return true; } };
    let answered = false;
    const none = (): boolean => refused(() => s.core()) && refused(() => s.failed(1)) && s.value(1) === undefined;
    const add = (c: number[]): string | null => {
      clauses.push(c);
      s.addClause(c);
      const first = answered; // after a call
      answered = false;
      return !first || none() ? null : "a core or a model outlives a new clause";
    };
    const ask = (assumptions: number[], budget: Budget = ENOUGH): string | null => {
      const got = s.solve(assumptions, budget), units = assumptions.map((l) => [l]);
      answered = true;
      if (got === "unknown") {
        reach({ "calls with assumptions cut": assumptions.length > 0 ? 1 : 0 });
        return budget === ENOUGH ? got : none() ? null : "a core or a model after unknown";
      }
      const fresh = build(mod, { vars: s.vars, clauses: [...clauses, ...units] }, {}).solve([], ENOUGH);
      if (got !== fresh || (small && s.vars <= 14 && got !== (enumerate({ vars: s.vars, clauses: [...clauses, ...units] }) ? "sat" : "unsat"))) return `${got} with ${assumptions}, and a fresh solver says ${fresh}`;
      if (got === "sat") {
        const c = unsatisfied([...clauses, ...units], (l) => s.value(l));
        if (c) return `the model does not satisfy ${c}`;
        return refused(() => s.core()) ? null : "a core after sat";
      }
      const core = s.core(), at = core.map((l) => assumptions.indexOf(l));
      if (at.includes(-1) || at.some((n, i) => i > 0 && n <= at[i - 1]!)) return `the core ${core} is not some of ${assumptions}, each once and in order`;
      if (s.value(1) !== undefined || assumptions.some((l) => s.failed(l) !== core.includes(l))) return "a model after unsat, or failed is not the core";
      // K1': the clauses kept here, not those of the solver, and the core as units
      const F = [...clauses, ...core.map((l) => [l])], r = solveWithProof(F); // of the real solver, for a mutant too: the core is what is tested
      if (r.result !== "unsat" || !checkLrat(F, r.proof).accepted) return `the core ${core} of ${assumptions} is not certified`;
      reach({ "cores certified": 1, "cores smaller than the assumptions": core.length < new Set(assumptions).size ? 1 : 0, "literals of cores": core.length });
      return null;
    };
    /** the core alone is refuted again */
    const again = (): string | null => {
      const core = s.core();
      return s.solve(core, ENOUGH) === "unsat" && s.core().every((l) => core.includes(l)) ? null : `the core ${core} alone is not unsat`;
    };
    return { add, ask, again, none };
  };
  /** Calls with one budget of `kind` (and, with `both`, the others far away): the answer, and what is wrong with the work
   *  that the call did. */
  const within = (s: CdclSolver, kind: "conflicts" | "propagations" | "ticks", both: boolean) => {
    const propagate = s.propagate.bind(s);
    let bound = 0, late = false, first = true;
    s.propagate = () => {
      // past the bound nothing is propagated but what level 0 holds when the call begins
      if (s.head < s.trailSize) {
        if ((s.level > 0 || !first) && s.stats()[kind] >= bound) late = true;
        first = false;
      }
      return propagate();
    };
    return (assumptions: readonly number[], n: number): [got: string, bad: string | null] => {
      const before = s.stats();
      bound = before[kind] + n;
      first = true;
      const got = s.solve(assumptions, { ...(both ? ENOUGH : {}), [kind]: n }), spent = s.stats()[kind] - before[kind]; // of two budgets the first one reached counts
      if (late) return [got, `the search went on after ${n} ${kind}`];
      if (got === "unknown" && spent < n) return [got, `unknown after ${spent} ${kind} of ${n}`];
      if (got === "unknown" && s.level !== 0) return [got, "unknown, above level 0"];
      // past the bound, a call may still find that level 0 has a conflict
      if (kind === "conflicts" && spent > n + (got === "unsat" || n === 0 ? 1 : 0)) return [got, `${spent} conflicts with a budget of ${n}`];
      return [got, s.stats().conflicts > ENOUGH.conflicts ? "no answer" : null];
    };
  };
  /** Writes down the calls that a new solver gets, and what each one gives; `replay` makes them again on another solver. */
  const recorded = () => {
    const calls: [name: "newVar" | "addClause" | "solve", args: unknown[], gives: string][] = [];
    let options: SolverOptions = {};
    const gives = (s: CdclSolver, r: unknown): string => JSON.stringify([r, r === "unsat" ? s.core() : r === "sat" ? Array.from({ length: s.vars }, (_, i) => s.value(i + 1)) : 0, s.stats()]);
    return {
      begin(o: SolverOptions): CdclSolver {
        const s = new mod.CdclSolver(options = o), inner = s as unknown as Record<string, (...args: unknown[]) => unknown>;
        for (const name of ["newVar", "addClause", "solve"] as const) {
          const original = inner[name]!.bind(s);
          inner[name] = (...args) => { const r = original(...args); calls.push([name, structuredClone(args), gives(s, r)]); return r; };
        }
        return s;
      },
      replay(): string | null {
        const t = new mod.CdclSolver(options), inner = t as unknown as Record<string, (...args: unknown[]) => unknown>;
        reach({ "calls made again": calls.length });
        const at = calls.findIndex(([name, args, was]) => gives(t, inner[name]!(...args)) !== was);
        return at < 0 ? null : `call ${at + 1}, ${calls[at]![0]}, gives something else the second time`;
      },
    };
  };
  return {
    // sequences of new clauses and variables, groups and their retirement, and calls with assumptions and budgets; and
    // the same calls again on another solver, which give the same answers, models, cores and statistics
    incremental: gate((program) => {
      const { begin, replay } = recorded();
      const sequence = (x: Program): string | null => {
        const clauses: number[][] = [];
        if (x === GROUPS) {
          const s = begin({ restartBase: 5, reduceBase: 20, reduceStep: 5 }), f = pigeonhole(7, 6), here = (p: number): number => f.vars + p + 1;
          for (let v = 0; v < f.vars + 7; v++) s.newVar();
          const seen = watch(s, [], 10, { restartBase: 5, reduceBase: 20, reduceStep: 5 }), { add, ask } = incremental(s, clauses, false);
          for (const [i, c] of f.clauses.entries()) add(i < 7 ? [...c, -here(i)] : c);
          const all = seeds(7).map(here);
          const bad = ask(all) ?? (s.core().length === 7 ? null : "a core with too few pigeons") ?? ask(all.slice(1)) ?? ask([...all].reverse())
            ?? add([-here(3)]) ?? ask(all) ?? (s.core().join() === String(here(3)) ? null : "a retired group is not the core") ?? ask(all.filter((l) => l !== here(3)))
            ?? add([here(3), 1]) ?? ask([-1]) ?? ask([]);
          seen.counted();
          return bad;
        }
        if (typeof x === "string") { // conflicts at every length of the assumptions, with clauses added after learned ones
          const vars = x === HARDER[0] ? 60 : 90, f = random3(vars, x === HARDER[0] ? 240 : 342, false, 9), rnd = random(3), o = { restartBase: 4, reduceBase: 15, reduceStep: 3 };
          const s = begin(o);
          for (let v = 0; v < vars; v++) s.newVar();
          const seen = watch(s, [], 20, o), { add, ask } = incremental(s, clauses, false);
          for (const [i, c] of f.clauses.entries()) {
            const bad = add(c) ?? (i > vars && i % 12 === 0 ? ask(Array.from({ length: 1 + rnd(12) }, () => (1 + rnd(vars)) * (rnd(2) ? 1 : -1)), i % 24 === 0 ? { conflicts: 1 + rnd(8) } : ENOUGH) : null);
            if (bad) return bad;
          }
          seen.counted();
          return ask([]);
        }
        const rnd = random(x + 77), o = options(x), s = begin(o), pool = randomCnf(x + 4000), groups: number[] = [];
        const watched = x % 2 === 0 ? watch(s, [], 3, o) : null, { add, ask, again, none } = incremental(s, clauses, true);
        while (s.vars < pool.vars) s.newVar();
        const literal = (): number => (1 + rnd(s.vars)) * (rnd(2) ? 1 : -1);
        for (let step = 0; step < 24; step++) {
          const what = rnd(10);
          let bad: string | null = null;
          if (what < 4) {
            for (let k = 1 + rnd(8); k > 0 && bad === null; k--) bad = add(pool.clauses.pop() ?? [literal(), literal(), literal()]);
          } else if (what === 4 && s.vars < 14) {
            const a = s.newVar();
            if (!none()) return "a core or a model outlives a new variable";
            if (rnd(3) > 0) {
              groups.push(a);
              for (let k = 1 + rnd(3); k > 0; k--) bad ??= add([literal(), literal(), -a].filter((l) => l !== a));
            }
          } else if (what === 5 && groups.length > 0) {
            bad = add([-groups.splice(rnd(groups.length), 1)[0]!]);
            reach({ "groups retired": 1 });
          } else {
            const list = [...groups.filter(() => rnd(3) > 0), ...Array.from({ length: rnd(6) }, literal)];
            if (list.length > 0 && rnd(4) === 0) list.push(pick(rnd, list)); // repeated
            if (list.length > 0 && rnd(12) === 0) list.push(-pick(rnd, list)); // one and its complement
            for (let i = list.length - 1; i > 0; i--) { const j = rnd(i + 1), l = list[i]!; list[i] = list[j]!; list[j] = l; }
            if (rnd(3) === 0) bad = ask(list.map((l) => (rnd(2) ? l : -l)), { [pick(rnd, ["conflicts", "propagations", "ticks"])]: rnd(12) }); // cut, and then others
            bad ??= ask(list);
            if (bad === null && s.value(1) === undefined) bad = again();
          }
          if (bad) return `step ${step}: ${bad}`;
        }
        watched?.counted();
        return null;
      };
      return sequence(program) ?? replay();
    }, [...seeds(600), GROUPS, ...HARDER]),

    random: gate((x) => {
      const f = formula(x);
      return solved(f, optionsOf(x), (x as number) < 500 ? (enumerate(f) ? "sat" : "unsat") : null, (x as number) < HASHED, (x as number) < HASHED);
    }, seeds(1700)),

    families: gate((x) => solved(FAMILIES[x]!(), {}, FAMILIES[x]!().answer, true, false), Object.keys(FAMILIES)),

    watched: gate((x) => {
      const o = { ...optionsOf(x), proof: typeof x === "number" && x % 2 === 0 }, f = formula(x), s = build(mod, f, o);
      const seen = watch(s, f.clauses, typeof x === "number" ? 3 : 100, o);
      let got = "unknown";
      // in short calls, with new variables after the first ones
      if (typeof x === "number" && x % 4 === 1) for (let n = 1; got === "unknown" && n < 200; n++) {
        got = s.solve([], { conflicts: n });
        for (let k = 0; n < 4 && k < 10; k++) s.newVar();
      } else got = s.solve([], ENOUGH);
      seen.counted();
      reach({ "conflicts watched": seen.conflicts, "fixpoints checked": seen.fixpoints });
      return got === "unknown" ? got : null;
    }, [...seeds(130), ...WATCHED]),

    // the same formula in many short calls: "unknown" within the bound, never a wrong answer, and nothing lost between two calls
    budgets: gate((x) => {
      const f = formula(x);
      for (const kind of ["conflicts", "propagations", "ticks"] as const) {
        const s = build(mod, f, { ...optionsOf(x), proof: true }), call = within(s, kind, typeof x === "number" && x % 2 === 0);
        let got = "unknown", wrong: string | null = null;
        for (let n = 0; got === "unknown"; n = kind === "conflicts" ? 1 + (n % 5) : 2 * n + 1) {
          [got, wrong] = call([], n);
          if (wrong) return wrong;
          if (got === "unknown" && n < 4) for (let k = 0; k < 10; k++) s.newVar();
          reach({ "calls cut by a budget": got === "unknown" ? 1 : 0 });
        }
        const bad = (got === "sat" ? wrongModel(s, f) : null) ?? judge(s, f, got, s.takeProof());
        if (bad) return bad;
      }
      return null;
    }, [...seeds(500), "pigeonhole 6 in 5", "parity 9, differ", "planted 3-SAT, 200 variables"]),

    // the same bounds in calls with assumptions: a limit of the ids gives the answers of a run without one up to the call
    // that needs more, and "unknown" from then on; a budget stops the assumptions too; and every answer is that of
    // enumeration
    bounds: gate((x) => {
      const f = randomCnf(x as number + 9000), rnd = random(x as number), o = options(x as number);
      const some = (n: number): number[] => Array.from({ length: n }, () => (1 + rnd(f.vars)) * (rnd(2) ? 1 : -1));
      const answer = (a: number[]): string => (enumerate({ vars: f.vars, clauses: [...f.clauses, ...a.map((l) => [l])] }) ? "sat" : "unsat");
      const asked = seeds(6).map(() => some(rnd(5))), free = build(mod, f, o), ids: number[] = [];
      for (const a of asked) {
        const got = free.solve(a, ENOUGH), want = answer(a);
        if (got !== want) return `${got} with ${a}, and it is ${want}`;
        ids.push(free.nextId - 1);
      }
      const given = f.clauses.length, most = ids[5]!;
      for (const maxId of new Set([given - 1, given, given + 1, given + 3, (given + most) >> 1, most - 1, most].filter((n) => n >= 0))) {
        const s = build(mod, f, { ...o, maxId });
        for (const [i, a] of asked.entries()) {
          const got = s.solve(a, ENOUGH), want = ids[i]! <= maxId ? answer(a) : "unknown";
          if (got !== want) return `call ${i + 1} with ${maxId} ids says ${got}, and not ${want}`;
          if (got !== "unknown") continue;
          reach({ "calls with assumptions past a limit": 1 });
          let core: unknown = null;
          try { core = s.core(); } catch { /* as it should be */ }
          if (core !== null || s.value(1) !== undefined) return "a core or a model after a limit";
        }
      }
      for (const kind of ["conflicts", "propagations", "ticks"] as const) {
        const s = build(mod, f, o), call = within(s, kind, (x as number) % 2 === 0);
        for (const a of [some(f.vars), some(3)]) {
          let got = "unknown", wrong: string | null = null;
          for (let n = 0; got === "unknown"; n = kind === "conflicts" ? 1 + (n % 5) : 2 * n + 1) {
            [got, wrong] = call(a, n);
            if (wrong) return `${wrong}, with ${a}`;
          }
          if (got !== answer(a)) return `${got} in short calls with ${a}`;
        }
      }
      return null;
    }, seeds(300)),

    // a small arena, or few ids: "unknown" from then on, or the right answer; never an exception
    limits: gate((x) => {
      const f = FAMILIES[x]!(), free = build(mod, f, {}), cells = free.arenaUsed, ids = f.clauses.length;
      // the exact numbers that a run without limits needs are enough, and one less is not
      let most = 0;
      for (const name of ["store", "watch", "rebuildWatches"] as const) {
        const inner = free as unknown as Record<typeof name, (...a: unknown[]) => unknown>, original = inner[name].bind(free);
        inner[name] = (...a) => { const r = original(...a); most = Math.max(most, free.arenaUsed, free.watchesUsed); return r; };
      }
      if (free.solve([], ENOUGH) !== f.answer) return "a wrong answer without limits";
      for (const [o, want] of [[{ maxCells: most }, f.answer], [{ maxCells: most - 1 }, "unknown"], [{ maxId: free.nextId - 1 }, f.answer], [{ maxId: free.nextId - 2 }, "unknown"]] as const) {
        const got = build(mod, f, o).solve([], ENOUGH);
        if (got !== want) return `${got} with the limits ${JSON.stringify(o)}, and it should be ${want}`;
      }
      // a clause of 1021 literals needs 1025 cells, one more than the arena begins with
      const long: Cnf = { vars: 1021, clauses: [Array.from({ length: 1021 }, (_, i) => i + 1)] };
      for (const [maxCells, want] of [[1024, "unknown"], [1025, "sat"]] as const) {
        const s = build(mod, long, { maxCells });
        s.setPhase(1); // the first decision is a model, so that no watch moves
        const got = s.solve();
        if (got !== want) return `${got} with ${maxCells} cells for a clause of 1025`;
      }
      // a limit that the clauses given reach already
      for (const o of [{ maxId: 1 }, { maxCells: 6 }] as SolverOptions[]) {
        const s = new mod.CdclSolver(o);
        s.newVar();
        s.newVar();
        for (const c of [[1, 2], [-1, 2], [-2], [1]]) s.addClause(c);
        s.newVar();
        if (s.solve() !== "unknown" || s.solve() !== "unknown" || s.value(1) !== undefined) return `an answer after the clauses given passed ${JSON.stringify(o)}`;
        try { s.addClause([4]); return "a clause with an unknown variable is taken after a limit"; } catch { /* as it should be */ }
      }
      for (const o of [{ maxCells: cells + 300 }, { maxCells: 4 * cells }, { maxId: ids }, { maxId: ids + 40 }, {}] as SolverOptions[]) {
        const s = build(mod, f, o), got = s.solve([], ENOUGH);
        if (got !== "unknown" && got !== f.answer) return `${got} with the limits ${JSON.stringify(o)}, and the answer is ${f.answer}`;
        if (s.arenaUsed > (o.maxCells ?? Infinity) || s.watches.length > (o.maxCells ?? Infinity) || s.nextId - 1 > (o.maxId ?? Infinity)) return `the limits ${JSON.stringify(o)} were passed`;
        if (got === "unknown") {
          reach({ "runs cut by a limit": 1 });
          if (s.solve() !== "unknown" || s.value(1) !== undefined) return "an answer after a limit was reached";
        }
      }
      // the formula and its proof, in the checker's cells: the exact number is enough, and one less is not
      const whole = build(mod, f, { proof: true }), cellsOf = f.clauses.reduce((n, c) => n + c.length + 1, 1);
      if (whole.solve([], ENOUGH) !== "unsat") return "not unsat with a proof";
      const all = cellsOf + whole.takeProof().length;
      for (const [maxProof, want] of [[0, "unknown"], [cellsOf, "unknown"], [cellsOf + 1500, "unknown"], [all - 1, "unknown"], [all, "unsat"]] as const) {
        const s = build(mod, f, { proof: true, maxProof }), got = s.solve([], ENOUGH), size = cellsOf + s.takeProof().length;
        if (got !== want || (got === "unknown" && s.solve() !== got)) return `${got} with room for ${maxProof} of ${all} cells`;
        if (size > Math.max(maxProof, cellsOf)) return `${size} cells with room for ${maxProof}`;
      }
      // the same with parts of the proof taken before the last call, one and then three: joined, they are the proof, and all count
      for (const takes of [1, 3]) {
        const parts = (maxProof: number): [answers: string, proof: Int32Array] => {
          const s = build(mod, f, { proof: true, maxProof }), answers: string[] = [], cells: number[] = [];
          for (let k = 0; k <= takes; k++) { answers.push(s.solve([], k < takes ? { conflicts: 15 } : ENOUGH)); cells.push(...s.takeProof()); }
          return [answers.join(" "), Int32Array.from(cells)];
        };
        const [answers, joined] = parts(2 ** 31 - 1), size = cellsOf + joined.length, before = "unknown ".repeat(takes);
        if (answers !== `${before}unsat` || !checkLrat(f.clauses, joined).accepted) return `the proof in ${takes + 1} parts: ${answers}, ${JSON.stringify(checkLrat(f.clauses, joined))}`;
        for (const [maxProof, want] of [[size - 1, "unknown"], [size, "unsat"]] as const) if (parts(maxProof)[0] !== before + want) return `${parts(maxProof)[0]} with room for ${maxProof} of ${size} cells, the proof taken in ${takes + 1} parts`;
      }
      // the checker counts a repeated literal each time
      for (const [maxProof, want] of [[17, "unknown"], [18, "unsat"]] as const) {
        const got = build(mod, { vars: 1, clauses: [[1, 1, 1, 1, 1, 1, 1, 1], [-1]] }, { proof: true, maxProof }).solve();
        if (got !== want) return `${got} with room for ${maxProof} cells, and 18 are needed`;
      }
      // the formula alone can take the room, also where the answer needs no proof
      for (const [clauses, maxProof, want] of [[[[1]], 0, "unknown"], [[[1]], 2, "unknown"], [[[1]], 3, "sat"], [[], 0, "unknown"], [[], 1, "sat"], [[[]], 1, "unknown"]] as [number[][], number, string][]) {
        const s = build(mod, { vars: 1, clauses }, { proof: true, maxProof }), got = [s.solve(), s.solve()].join(), one = mod.solveWithProof(clauses, { maxProof }).result;
        if (got !== `${want},${want}` || one !== want) return `${got} and ${one} for ${JSON.stringify(clauses)} with room for ${maxProof} cells`;
      }
      // what is final stays so when a limit is reached after it
      const last = build(mod, { vars: 1, clauses: [[1], [-1]] }, { maxId: 2 });
      if (last.solve() !== "unsat") return "two ids are enough";
      last.addClause([1]);
      if (last.solve() !== "unsat" || last.core().length !== 0) return "a limit takes a final unsat back";
      return null;
    }, ["pigeonhole 6 in 5", "parity 13, differ"]),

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

    // the log alone, past its largest block (2 ** 20 numbers): what goes in comes out, twice from one log
    log: gate(() => {
      const log = new mod.ProofLog();
      log.limit = 5_000_000;
      for (const n of [3_300_000, 0, 1, 1024, 1025]) {
        for (let i = 0; i < n; i++) log.push(i ^ 5);
        if (log.length !== n) return `${log.length} numbers of ${n}`;
        const all = log.take();
        if (all.length !== n || log.length !== 0) return `take gives ${all.length} numbers of ${n}`;
        for (let i = 0; i < n; i++) if (all[i] !== (i ^ 5)) return `number ${i} of ${n} is wrong`;
      }
      return null;
    }),

    // edits of the solver's own proofs: the checker and the definitions agree on the verdict and the step (2.7). And edits
    // of the formula: a clause less, and no proof is accepted if the rest has a model
    edits: gate((x) => {
      const f = randomCnf(x as number), rnd = random(x as number), r = mod.solveWithProof(f.clauses, { ...options(x as number), maxProof: 200_000 }); // a mutant may never end
      if (r.result !== "unsat" || f.clauses.some((c) => c.length === 0) || r.proof.length > 1500) return null;
      for (let k = 0; k < 6; k++) {
        const p = Array.from(r.proof), at = rnd(p.length), what = rnd(5);
        if (what === 0) p.splice(at, 1);
        else if (what === 1) p.splice(at, 0, p[rnd(p.length)]!);
        else if (what === 2) p[at] = p[rnd(p.length)]!;
        else if (what === 3) p[at] = p[at] === 0 ? 1 : p[at]! + (rnd(2) ? 1 : -1);
        else p.length = at;
        const got = checkLrat(f.clauses, Int32Array.from(p)), want = byDefinition(f.clauses, p);
        if (got.accepted !== want.accepted || got.step !== want.step) return `the checker says ${JSON.stringify(got)}, and the definitions ${JSON.stringify(want)}`;
        reach({ [got.accepted ? "edited proofs accepted" : "edited proofs refused"]: 1 });
      }
      const gone = rnd(f.clauses.length), rest = f.clauses.map((c, i) => (i === gone ? [1, -1] : c));
      if (!enumerate({ vars: f.vars, clauses: rest })) return null;
      reach({ "edited formulas with a model": 1 });
      return checkLrat(rest, r.proof).accepted ? `accepted without clause ${gone + 1}, and the rest has a model` : null;
    }, seeds(400)),

    calls: gate(() => {
      const refused = (what: string, f: () => unknown): string | null => { try { f(); return `${what} is accepted`; } catch { return null; } };
      const s = new mod.CdclSolver();
      if (s.solve() !== "sat" || s.stats().decisions !== 0) return "a formula without variables";
      // the calls that the review of M0.3 found wrong: a satisfiable formula was "unsat" in the second one, or it never ended
      const reviewed = build(mod, REVIEWED, {}), answers = [reviewed.solve([], { conflicts: 2 }), reviewed.solve(), build(mod, REVIEWED, {}).solve()].join();
      if (answers !== "unknown,sat,sat" || wrongModel(reviewed, REVIEWED)) return `the formula of the review: ${answers}`;
      for (const [x, o] of [[1992, {}], [7128, { restartBase: 1, reduceBase: 3, reduceStep: 0 }]] as [number, SolverOptions][]) {
        const f = randomCnf(x), u = build(mod, f, o);
        let got = "unknown";
        for (let n = 0, k = 0; got === "unknown" && k < 2000; n = 1 + (n % 5), k++) got = u.solve([], { conflicts: n, ticks: ENOUGH.ticks });
        if (got !== (enumerate(f) ? "sat" : "unsat")) return `${got} on the formula ${x} in short calls`;
      }
      // a model ends with the next call, whatever it does
      const over: [string, (m: CdclSolver) => unknown][] = [["solve", (m) => m.solve([], { conflicts: 0 })], ["newVar", (m) => m.newVar()]];
      for (const [what, f] of over) {
        const m = build(mod, FAMILIES["pigeonhole 6 in 6"]!(), {});
        if (m.solve() !== "sat" || m.value(1) === undefined) return "no model";
        f(m);
        if (m.value(1) !== undefined) return `the model outlives a call of ${what}`;
      }
      // conflicts at level 0 count, wherever they are found
      for (const clauses of [[[1, 2], [-1], [-2]], [[-1], [-2], [1, 2]], [[1], [-1]], [[]]]) {
        const u = build(mod, { vars: 2, clauses }, {});
        if (u.solve() !== "unsat" || u.stats().conflicts !== 1) return `${u.stats().conflicts} conflicts in ${JSON.stringify(clauses)}`;
      }
      const t = new mod.CdclSolver();
      if (t.newVar() !== 1 || t.newVar() !== 2 || t.value(1) !== undefined) return "newVar";
      const before = JSON.stringify([t.stats(), t.arenaUsed, t.nextId]);
      const bad = [0, 3, -3, 1.5, NaN, Infinity, "1" as never, undefined as never].map((l) => refused(`the literal ${String(l)}`, () => t.addClause([1, l])) ?? refused(`value(${String(l)})`, () => t.value(l)) ?? refused(`setPhase(${String(l)})`, () => t.setPhase(l)));
      if (JSON.stringify([t.stats(), t.arenaUsed, t.nextId]) !== before) return "a refused clause left something behind";
      t.addClause([1, -1]);
      t.addClause([2, 2, 2]);
      t.addClause([-2, 1, -2]);
      bad.push(refused("a core before any call", () => t.core()), refused("failed before any call", () => t.failed(1)));
      if (t.solve() !== "sat" || t.value(1) !== true || t.value(-2) !== false) return "a unit and its implication";
      // a call that is refused changes nothing: the model, and the core, stay
      const wrongCalls = (): void => {
        for (const l of [0, 3, -3, 1.5, NaN, "1" as never]) bad.push(refused(`the assumption ${String(l)}`, () => t.solve([1, l])));
        bad.push(refused("a negative budget", () => t.solve([], { conflicts: -1 })), refused("a budget that is no number", () => t.solve([], { ticks: NaN })));
        bad.push(refused("a clause with an unknown variable", () => t.addClause([3])));
      };
      wrongCalls();
      if (t.value(1) !== true) return "a refused call took the model";
      if (t.solve([-1, 2, -1]) !== "unsat" || t.core().join() !== "-1" || !t.failed(-1) || t.failed(2) || t.failed(1)) return "the core of an assumption that level 0 falsifies";
      wrongCalls();
      if (t.core().join() !== "-1") return "a refused call took the core";
      if (t.solve([2, -2, 2]) !== "unsat" || !t.core().includes(-2)) return "an assumption and its complement";
      // free variables: neither of the two is implied by a clause
      const w = new mod.CdclSolver();
      for (let v = 0; v < 3; v++) w.newVar();
      if (w.solve([3, 1, 2, -1]) !== "unsat" || w.core().join() !== "1,-1") return "the core of an assumption and its complement";
      if (w.solve([3, 3, -2]) !== "sat" || w.value(3) !== true || w.value(2) !== false) return "assumptions without clauses";
      w.addClause([]);
      if (w.solve([1]) !== "unsat" || w.core().length !== 0 || w.solve() !== "unsat" || w.core().length !== 0) return "the core of a formula without a model";
      w.addClause([1]);
      bad.push(refused("the core after a clause", () => w.core()));
      if (w.solve([2]) !== "unsat" || w.core().length !== 0) return "a clause after the end";
      // the proof is for one formula, without assumptions
      const p = new mod.CdclSolver({ proof: true });
      p.newVar();
      p.addClause([1]);
      bad.push(refused("an assumption with a proof", () => p.solve([1])));
      if (p.solve() !== "sat") return "a refused assumption changed the solver";
      bad.push(refused("a clause after a call, with a proof", () => p.addClause([-1])));
      // freezing counts, and has no other effect yet
      w.freeze(1);
      w.freeze(1);
      w.melt(1);
      for (let k = 0; k < 20; k++) w.newVar(); // the counts are kept when the tables grow
      w.melt(1);
      bad.push(refused("a melt too many", () => w.melt(1)), refused("the variable 24", () => w.freeze(24)), refused("the variable -1", () => w.freeze(-1)), refused("melting the variable 0", () => w.melt(0)));
      // a preferred phase, and freezing, take neither the model nor the core
      const kept = build(mod, { vars: 2, clauses: [[1, 2]] }, {}), touch = (): void => { kept.setPhase(-1); kept.freeze(1); kept.melt(1); };
      if (kept.solve([1]) !== "sat") return "not sat";
      touch();
      if (kept.value(1) !== true) return "setPhase, freeze or melt takes the model";
      if (kept.solve([-1, -2]) !== "unsat") return "not unsat";
      touch();
      if (kept.core().join() !== "-1,-2") return "setPhase, freeze or melt takes the core";
      // 2,000 literals that become false one by one: the search for a new watch does not begin again each time
      const n = 2000, chain: Cnf = { vars: n + 1, clauses: [...seeds(n - 1).map((i) => [-(i + 1), i + 2]), [...seeds(n).map((i) => -(i + 1)), n + 1], [1]] };
      const slow = build(mod, chain, {});
      let reads = 0;
      slow.arena = new Proxy(slow.arena, {
        get(cells, k) { reads++; const v: unknown = Reflect.get(cells, k, cells); return typeof v === "function" ? (v as () => unknown).bind(cells) : v; },
        set(cells, k, v) { return Reflect.set(cells, k, v, cells); },
      });
      if (slow.solve() !== "sat") return "the chain";
      if (reads > 100 * n) return `${reads} reads of the clauses for ${n} literals that become false one by one`;
      const e = new mod.CdclSolver();
      e.newVar();
      e.addClause([]);
      if (e.solve() !== "unsat" || e.value(1) !== undefined) return "the empty clause";
      // after a call that ended in an exception the data may be halfway through a change: nothing is answered any more
      const failed = build(mod, FAMILIES["pigeonhole 6 in 6"]!(), {}), propagate = failed.propagate.bind(failed);
      failed.propagate = () => { throw new RangeError("no memory"); };
      bad.push(refused("a call without memory", () => failed.solve()));
      failed.propagate = propagate;
      bad.push(refused("solve after a call that failed", () => failed.solve()), refused("newVar after it", () => failed.newVar()));
      const lost = new mod.CdclSolver(), cut = lost as unknown as { grown: unknown }, grown = cut.grown;
      for (let v = 0; v < 1100; v++) lost.newVar();
      cut.grown = () => { throw new RangeError("no memory"); };
      bad.push(refused("a clause without memory", () => lost.addClause(seeds(1100).map((v) => v + 1))));
      cut.grown = grown;
      bad.push(refused("solve after a clause that was lost", () => lost.solve()), refused("another clause after it", () => lost.addClause([1])));
      for (const o of [{ restartBase: 0 }, { reduceBase: 0.5 }, { reduceStep: -1 }, { maxCells: 2 ** 31 }, { maxId: NaN }]) bad.push(refused(JSON.stringify(o), () => new mod.CdclSolver(o)));
      bad.push(refused("takeProof without a proof", () => new mod.CdclSolver().takeProof()));
      // the one-shot call: its argument is read only
      const once = (clauses: number[][]): string => {
        for (const c of clauses) Object.freeze(c);
        const r = mod.solveWithProof(Object.freeze(clauses) as number[][]);
        if (r.result === "sat") return `sat ${r.model.join()}`;
        return r.result === "unknown" ? r.result : `unsat ${JSON.stringify(checkLrat(clauses, r.proof))}`;
      };
      for (const [clauses, want] of [
        [[], "sat "], [[[3], [-1, -3]], "sat -1,-1,1"], [[[1, -1], [2, 2], [-2, -2, 3]], "sat -1,1,1"], [[[]], `unsat {"accepted":true,"step":0}`],
        [[[1], [-1]], `unsat {"accepted":true,"step":1}`], [[[1, 1], [-1, 2, -1], [-2, -2], [1, -1]], `unsat {"accepted":true,"step":2}`],
      ] as [number[][], string][]) if (once(clauses) !== want) return `solveWithProof(${JSON.stringify(clauses)}) is ${once(clauses)}`;
      // its options: the limits, and a proof whatever the caller says
      const four = [[1, 2], [-1, 2], [1, -2], [-1, -2]];
      for (const [o, want] of [[{ maxId: 4 }, "unknown"], [{ maxProof: 20 }, "unknown"], [{ proof: false }, "unsat"], [{}, "unsat"]] as [SolverOptions, string][]) {
        const r = mod.solveWithProof(four, o);
        if (r.result !== want || (r.result === "unsat" && !checkLrat(four, r.proof).accepted)) return `solveWithProof with ${JSON.stringify(o)} is ${r.result}`;
      }
      for (const l of [0, 1.5, NaN, Infinity, "1" as never]) bad.push(refused(`solveWithProof with ${String(l)}`, () => mod.solveWithProof([[1, l]])));
      return bad.find((b) => b !== null) ?? null;
    }),
  };
}

type File = "solver.ts" | "order.ts" | "proof.ts" | "prove.ts";
type Case = { part: string; name: string; file: File; from: string; to: string; by: FoundBy<GateName> };
const S = "solver.ts", O = "order.ts", P = "proof.ts", V = "prove.ts";
const MUTATIONS: Case[] = [
  { part: "arena", name: "growing the arena loses the clauses", file: S, from: "larger.set(cells.subarray(0, used));", to: "", by: { random: [11], phases: ["parity 60, equal"] } },
  { part: "arena", name: "a compaction does not move the reasons", file: S, from: "reasons[l >> 1] = to;", to: "{}", by: { random: [55], watched: [38], budgets: [95] } },
  { part: "arena", name: "a compaction moves one cell too few", file: S, from: "for (let at = ref; at < next; at++) arena[to + at - ref]", to: "for (let at = ref; at < next - 1; at++) arena[to + at - ref]", by: { random: [3], watched: [6], budgets: [24] } },
  { part: "arena", name: "the limit of the arena is not checked", file: S, from: `if (need > this.maxCells) throw new Limit("too many cells");`, to: "", by: { limits: ["pigeonhole 6 in 5"] } },
  { part: "arena", name: "the limit of the ids is not checked", file: S, from: `if (this.nextId > this.maxId) throw new Limit("too many clause ids");`, to: "", by: { limits: ["pigeonhole 6 in 5"] } },
  { part: "watches", name: "a moved watch is not added to the new list", file: S, from: "this.watch(next, implied, ref);", to: "", by: { random: [18], watched: [8], phases: ["planted 3-SAT, 200 variables"] } },
  { part: "watches", name: "a moved watch also stays in the old list", file: S, from: "watches = this.watches;\n              continue;", to: "watches = this.watches;", by: { random: [8], watched: [1], phases: ["pigeonhole 6 in 6"] } },
  { part: "watches", name: "a list that moves leaves its last watch behind", file: S, from: "this.watches.copyWithin(to, from, from + size);", to: "this.watches.copyWithin(to, from, from + size - 2);", by: { random: [24], watched: [20], phases: ["planted 3-SAT, 200 variables"] } },
  { part: "watches", name: "after a conflict the rest of the list is dropped", file: S, from: "while (from < end) watches[to++] = watches[from++]!;", to: "", by: { random: [450], watched: [11], phases: ["planted 3-SAT, 200 variables"] } },
  { part: "propagation", name: "the search for a new watch skips a literal", file: S, from: "let at = last;", to: "let at = last + 1;", by: { random: [1], watched: [8], calls: [] } },
  { part: "propagation", name: "a falsified clause of two literals is no conflict", file: S, from: "if (now < 0) {", to: "if (now < 0 && ref < 0) continue;\n        if (now < 0) {", by: { random: [13], watched: [1], limits: ["pigeonhole 6 in 5"] } },
  { part: "propagation", name: "a backjump leaves the head of the trail", file: S, from: "this.head = start;", to: "", by: { random: [20], watched: [3], phases: ["planted 3-SAT, 200 variables"] } },
  { part: "analysis", name: "the analysis stops one literal early", file: S, from: "if (--open === 0) break;", to: "if (--open <= 1) break;", by: { random: [21], watched: [2], phases: ["planted 3-SAT, 200 variables"] } },
  { part: "analysis", name: "the level to go back to is that of any literal", file: S, from: "if (levels[learnt[i]! >> 1]! > levels[learnt[1]! >> 1]!) {", to: "if (false) {", by: { random: [11], watched: [20], phases: ["planted 3-SAT, 200 variables"] } },
  { part: "analysis", name: "a literal of level 1 is left out as if of level 0", file: S, from: "if (levels[v] === 0) {", to: "if (levels[v]! <= 1 && this.level > 1) {", by: { random: [8], watched: [15], budgets: [8] } },
  { part: "minimization", name: "a decision counts as implied", file: S, from: "if (mark === FAILED || reasons[w] === NO_REASON || levelStamp", to: "if (reasons[w] === NO_REASON) continue;\n        if (mark === FAILED || levelStamp", by: { random: [40], watched: [40], limits: ["pigeonhole 6 in 5"] } },
  { part: "minimization", name: "what failed counts as implied", file: S, from: "mark === KEPT || mark === IMPLIED || mark === ROOT", to: "mark !== 0", by: { random: [95], watched: [40], limits: ["pigeonhole 6 in 5"] } },
  { part: "minimization", name: "nothing is removed (slower)", file: S, from: "this.reasons[v] !== NO_REASON && this.impliedByOthers(v)", to: "false", by: { watched: [24] } },
  { part: "EVSIDS", name: "a variable is not put back in the heap", file: S, from: "this.order.insert(v);", to: "", by: { random: [26], watched: [20], phases: ["pigeonhole 6 in 6"] } },
  { part: "EVSIDS", name: "a bumped variable stays where it was in the heap (slower)", file: O, from: "else if (this.place[v]! >= 0) this.up(this.place[v]!, v);", to: "", by: { watched: [64], order: [0] } },
  { part: "EVSIDS", name: "the heap is not built again after scaling (slower)", file: O, from: "for (let i = (this.size >> 1) - 1; i >= 0; i--) this.down(i, this.heap[i]!);", to: "", by: { order: [30] } },
  { part: "EVSIDS", name: "the increment does not grow (slower)", file: S, from: "this.order.decay();", to: "", by: { watched: [2] } },
  { part: "phases", name: "the complement of the phase is saved (slower)", file: S, from: "this.phases[v] = 2 | ((l & 1) ^ 1);", to: "this.phases[v] = 2 | (l & 1);", by: { watched: [20], phases: ["pigeonhole 6 in 6"] } },
  { part: "phases", name: "the caller's phase replaces a saved one", file: S, from: "if ((this.phases[l >> 1]! & 2) === 0) ", to: "", by: { phases: ["pigeonhole 6 in 6"] } },
  { part: "phases", name: "a random first phase", file: S, from: "this.order.insert(this.vars++);", to: "this.phases[this.vars] = Math.random() < 0.5 ? 1 : 0;\n    this.order.insert(this.vars++);", by: { families: ["parity 60, equal"] } },
  { part: "restarts", name: "the intervals double without end (slower)", file: S, from: "if ((this.lubyU & -this.lubyU) === this.lubyV) {", to: "if (false) {", by: { watched: [8] } },
  { part: "restarts", name: "a restart keeps the assigned variables", file: S, from: "private restart(): void {\n    this.backtrack(0);", to: "private restart(): void {\n    this.level = 0;", by: { random: [20], watched: [26], phases: ["planted 3-SAT, 200 variables"] } },
  { part: "reduction", name: "a reason is removed", file: S, from: "if (this.isReason(ref) || (lbd", to: "if ((lbd", by: { random: [797], budgets: [308] } },
  { part: "reduction", name: "only the first literal is looked at to know a reason", file: S, from: " || (this.values[b]! > 0 && this.reasons[b >> 1] === ref);", to: ";", by: { random: [928], watched: [82] } },
  { part: "reduction", name: "a clause given is removed", file: S, from: "if ((flags & LEARNED) === 0 || lbd <= TIER1) continue;", to: "if ((flags & LEARNED) !== 0 && lbd <= TIER1) continue;", by: { random: [8], watched: [8], budgets: [8] } },
  { part: "reduction", name: "the first tier is not kept (slower)", file: S, from: "const TIER1 = 2;", to: "const TIER1 = 1;", by: { watched: [28] } },
  { part: "reduction", name: "the second tier is not kept (slower)", file: S, from: "const TIER2 = 6;", to: "const TIER2 = 2;", by: { watched: [28] } },
  { part: "reduction", name: "the stronger half goes (slower)", file: S, from: "if (i < half) this.remove(weak[i]!);", to: "if (i >= weak.length - half) this.remove(weak[i]!);", by: { watched: [38] } },
  { part: "root", name: "a shortened clause loses the literals not assigned", file: S, from: "if (this.values[l]! >= 0) arena[to++] = l;", to: "if (this.values[l]! > 0 || to < ref + HEADER + 2) arena[to++] = l;", by: { random: [24], watched: [27], budgets: [24] } },
  { part: "root", name: "a clause with a false literal is removed", file: S, from: "else if (value < 0) shorter = true;", to: "else if (value < 0) satisfied = true;", by: { random: [24], watched: [3], limits: ["pigeonhole 6 in 5"] } },
  { part: "root", name: "the reasons of level 0 are kept after their clauses", file: S, from: "for (let i = this.simplifiedTo; i < this.trailSize; i++) this.reasons[this.trail[i]! >> 1] = NO_REASON;", to: "", by: { watched: [6] } },
  { part: "root", name: "a shortened clause keeps its id", file: S, from: "arena[ref] = size;\n    arena[ref + ID] = id;", to: "arena[ref] = size;", by: { random: [27], watched: [27], budgets: [3] } },
  { part: "root", name: "a clause that units falsify is ignored", file: S, from: "this.logUnits();\n        this.refute(ref);\n        return false;", to: "continue;", by: { random: [12], watched: [12], budgets: [16] } },
  { part: "budgets", name: "a budget ends in unsat", file: S, from: `this.backtrack(0);\n    return "unknown";`, to: `this.backtrack(0);\n    return "unsat";`, by: { budgets: [3] } },
  { part: "budgets", name: "the ticks are not counted against the budget", file: S, from: " || n.ticks >= ticks;", to: ";", by: { budgets: [4] } },
  { part: "budgets", name: "a call that is cut stays above level 0", file: S, from: `this.backtrack(0);\n    return "unknown";`, to: `return "unknown";`, by: { budgets: [4] } },
  { part: "budgets", name: "the budget counts from the first call", file: S, from: "return this.counts[name] + n;", to: "return n;", by: { budgets: [3] } },
  { part: "budgets", name: "the next call takes the learned clauses in again", file: S, from: "this.loadedTo = this.arenaUsed; //", to: "//", by: { budgets: [5], watched: [20], incremental: [24], calls: [] } },
  { part: "log: learned", name: "a learned clause does not name the units of level 0", file: S, from: "if (mark === ROOT) proof.push(this.unitIds[v]!);", to: "if (mark === ROOT) continue;", by: { random: [42], budgets: [8], families: ["parity 9, differ"] } },
  { part: "log: learned", name: "the reasons that minimization used are not named", file: S, from: "mark === RESOLVED || mark === IMPLIED) chain", to: "mark === RESOLVED) chain", by: { random: [24], budgets: [24], families: ["parity 9, differ"] } },
  { part: "log: learned", name: "the reasons are not in the order of the trail", file: S, from: "chain.subarray(0, n).sort();", to: "", by: { random: [26], budgets: [3], families: ["parity 9, differ"] } },
  { part: "log: learned", name: "the falsified clause is not named", file: S, from: "proof.push(arena[this.falsified + ID]!);", to: "", by: { random: [15], budgets: [8], families: ["parity 9, differ"] } },
  { part: "log: learned", name: "a learned clause is not written", file: S, from: "if (this.proof !== null) this.logLearned(this.proof);", to: "", by: { random: [15], limits: ["pigeonhole 6 in 5"], budgets: [15] } },
  { part: "log: learned", name: "a literal of a learned clause has the wrong sign", file: S, from: "proof.push(outside(this.learnt[i]!));", to: "proof.push(outside(this.learnt[i]! ^ (i === 1 ? 1 : 0)));", by: { random: [15], budgets: [8], families: ["parity 9, differ"] } },
  { part: "log: learned", name: "the id of a learned unit is not kept", file: S, from: "if (this.proof !== null) this.unitIds[this.learnt[0]! >> 1] = id;", to: "", by: { random: [8], budgets: [8], families: ["parity 9, differ"] } },
  { part: "log: learned", name: "logging counts as work", file: S, from: "let n = 0;\n    for (let i = 0; i < this.markedCount", to: "let n = 0;\n    this.counts.ticks++;\n    for (let i = 0; i < this.markedCount", by: { random: [8], families: ["parity 9, differ"] } },
  { part: "log: level 0", name: "the literals of level 0 are not written during the search", file: S, from: "if (this.level === 0) this.logUnits();", to: "", by: { random: [8], budgets: [2], families: ["parity 9, differ"] } },
  { part: "log: level 0", name: "the literals of level 0 are not written when the clauses are taken in", file: S, from: "const conflict = this.propagate();\n    this.logUnits();", to: "const conflict = this.propagate();", by: { random: [13], budgets: [0] } },
  { part: "log: level 0", name: "they are not written before a clause that units falsify", file: S, from: "this.logUnits();\n        this.refute(ref);", to: "this.refute(ref);", by: { random: [10], budgets: [10] } },
  { part: "log: level 0", name: "the id of a unit clause given is not kept", file: S, from: "this.unitIds[l >> 1] = this.arena[ref + ID]!;", to: "", by: { random: [6], budgets: [1] } },
  { part: "log: level 0", name: "the id of an implied unit is not kept", file: S, from: "this.unitIds[l >> 1] = id;", to: "", by: { random: [6], budgets: [0], families: ["parity 9, differ"] } },
  { part: "log: level 0", name: "a step of level 0 does not name the units it needs", file: S, from: "if (l !== but && this.values[l]! < 0) proof.push(this.unitIds[l >> 1]!);", to: "", by: { random: [6], budgets: [1], families: ["parity 9, differ"] } },
  { part: "log: level 0", name: "a step of level 0 does not name its clause", file: S, from: "proof.push(arena[ref + ID]!);\n    proof.push(0);\n  }\n\n  /** Level 0", to: "proof.push(0);\n  }\n\n  /** Level 0", by: { random: [6], budgets: [0], families: ["parity 9, differ"] } },
  { part: "log: strengthen", name: "a shortened clause is written with its old literals", file: S, from: "if (this.values[arena[at]!]! >= 0) this.proof.push(outside(arena[at]!));", to: "this.proof.push(outside(arena[at]!));", by: { random: [24], budgets: [3], families: ["parity 9, differ"] } },
  { part: "log: strengthen", name: "the longer clause is deleted before the shorter one is shown", file: S, from: "this.proof.push(ADD);\n      this.proof.push(id);\n      for (let at = to;", to: "this.logDeletion(this.proof, arena[ref + ID]!);\n      this.proof.push(ADD);\n      this.proof.push(id);\n      for (let at = to;", by: { random: [24], budgets: [3], families: ["parity 9, differ"] } },
  { part: "log: strengthen", name: "the longer clause is not deleted", file: S, from: "this.logDeletion(this.proof, arena[ref + ID]!);\n    }", to: "}", by: { random: [24], budgets: [3], families: ["parity 9, differ"] } },
  { part: "log: remove", name: "a removed clause is not deleted", file: S, from: "if (this.proof !== null && this.arena[ref] !== 1) this.logDeletion", to: "if (false) this.logDeletion", by: { random: [27], budgets: [6], families: ["parity 9, differ"] } },
  { part: "log: remove", name: "a unit clause given is deleted", file: S, from: "this.proof !== null && this.arena[ref] !== 1", to: "this.proof !== null", by: { random: [27], budgets: [3] } },
  { part: "log: remove", name: "another clause is deleted", file: S, from: "this.logDeletion(this.proof, this.arena[ref + ID]!);\n  }", to: "this.logDeletion(this.proof!, this.arena[ref + ID]! + 1);\n  }", by: { random: [24], budgets: [3], families: ["parity 9, differ"] } },
  { part: "log: last step", name: "the empty clause is not written", file: S, from: "if (this.proof !== null) {\n      const id = this.newId();", to: "if (false) {\n      const id = this.newId();", by: { random: [8], budgets: [0], families: ["parity 9, differ"] } },
  { part: "log: last step", name: "a proof cut at its last step counts as given", file: S, from: "private refute(ref: number): void {", to: "private refute(ref: number): void {\n    this.refuted = ref;", by: { limits: ["pigeonhole 6 in 5"] } },
  { part: "log: last step", name: "the empty clause has the id of the last one", file: S, from: "this.proof.push(id);\n      this.logRootHints(this.proof, ref, -1);\n    }\n    this.refuted", to: "this.proof.push(id - 1);\n      this.logRootHints(this.proof, ref, -1);\n    }\n    this.refuted", by: { random: [8], budgets: [1], families: ["parity 9, differ"] } },
  { part: "log: blocks", name: "a full block is lost", file: P, from: "if (this.at > 0) this.blocks.push(this.block);", to: "", by: { random: [223], log: [], budgets: [95] } },
  { part: "log: blocks", name: "the last block is not joined", file: P, from: "all.set(last, to);", to: "", by: { random: [8], log: [], budgets: [0] } },
  { part: "log: blocks", name: "the limit of the proof is not checked", file: P, from: "Math.min(room, ", to: "Math.min(", by: { limits: ["pigeonhole 6 in 5"] } },
  { part: "log: blocks", name: "the formula is not counted in the limit", file: S, from: "this.formulaCells += given.length + 1;", to: "", by: { limits: ["pigeonhole 6 in 5"] } },
  { part: "limits", name: "a limit reached by a clause given is thrown", file: S, from: "this.reach(e);\n    }", to: "throw e;\n    }", by: { limits: ["pigeonhole 6 in 5"] } },
  { part: "limits", name: "a limit ends in one unknown only", file: S, from: "\n    this.limited = true;", to: "", by: { limits: ["pigeonhole 6 in 5"] } },
  { part: "limits", name: "any exception ends in unknown", file: S, from: "if (!(e instanceof Limit)) throw e;", to: "", by: { calls: [] } },
  { part: "limits", name: "the limit of the cells comes too early", file: S, from: "if (need > this.maxCells)", to: "if (need + 1 > this.maxCells)", by: { limits: ["pigeonhole 6 in 5"] } },
  { part: "limits", name: "the limit of the ids comes too early", file: S, from: "if (this.nextId > this.maxId)", to: "if (this.nextId >= this.maxId)", by: { limits: ["pigeonhole 6 in 5"] } },
  { part: "calls", name: "a variable added after a call loses the watches", file: S, from: "this.watchStart = larger(this.watchStart, 2 * n);", to: "this.watchStart = new Int32Array(2 * n);", by: { watched: [69], budgets: [2] } },
  { part: "calls", name: "a solver whose call failed is used on", file: S, from: `if (this.broken) throw new Error("the solver cannot be used after a call that failed");`, to: "", by: { calls: [] } },
  { part: "calls", name: "a model outlives the next call of solve", file: S, from: "this.forget();\n    this.solved = true;", to: "this.solved = true;", by: { incremental: [5], calls: [] } },
  { part: "calls", name: "a model outlives a new variable", file: S, from: "this.forget();\n    return this.vars;", to: "return this.vars;", by: { incremental: [2], calls: [] } },
  { part: "budgets", name: "only one budget of a call counts", file: S, from: "n.conflicts >= conflicts || n.propagations >= propagations || n.ticks >= ticks;", to: "n.conflicts >= conflicts || (conflicts === Infinity && (n.propagations >= propagations || n.ticks >= ticks));", by: { budgets: [6] } },
  { part: "budgets", name: "a learned unit is propagated past the budget", file: S, from: "if (over()) break;\n        continue;", to: "if (over() && this.level > 0) break;\n        continue;", by: { budgets: [2] } },
  { part: "statistics", name: "a propagation counts once for all its literals", file: S, from: "this.counts.propagations += head - first;", to: "this.counts.propagations += 1;", by: { watched: [2] } },
  { part: "statistics", name: "a quarter of the ticks is counted", file: S, from: "ticks += (from - start) >> 1;", to: "ticks += (from - start) >> 3;", by: { watched: [1] } },
  { part: "statistics", name: "the ticks count the rest of the list after a conflict", file: S, from: "ticks += (from - start) >> 1;", to: "ticks += (end - start) >> 1;", by: { watched: [1] } },
  { part: "statistics", name: "a decision counts twice", file: S, from: "this.counts.decisions++;", to: "this.counts.decisions += 2;", by: { watched: [4] } },
  { part: "statistics", name: "a satisfied clause counts three times", file: S, from: "this.counts.satisfied++;", to: "this.counts.satisfied += 3;", by: { watched: [7] } },
  { part: "statistics", name: "the literals are counted before minimization", file: S, from: "this.counts.learnedLiterals += kept;", to: "this.counts.learnedLiterals += size;", by: { watched: [24] } },
  { part: "statistics", name: "a conflict in a clause given is not counted", file: S, from: "this.counts.conflicts++;\n        this.logUnits();", to: "this.logUnits();", by: { watched: [10], calls: [] } },
  { part: "reduction", name: "no use of a clause is counted (slower)", file: S, from: "if ((flags & LEARNED) === 0) return;", to: "return;", by: { watched: [8] } },
  { part: "reduction", name: "the LBD of a clause never falls (slower)", file: S, from: "if (now < lbd) flags", to: "if (false) flags", by: { watched: [26] } },
  { part: "reduction", name: "a shortened clause keeps an LBD above its size (slower)", file: S, from: "if (flags >> LBD_SHIFT > size)", to: "if (false)", by: { watched: ["3-SAT, 100 variables, ratio 4.3"] } },
  { part: "reduction", name: "the intervals between reductions do not grow (slower)", file: S, from: " + this.counts.reductions * this.reduceStep;", to: ";", by: { watched: [67] } },
  { part: "restarts", name: "a restart comes too late (slower)", file: S, from: "if (n.conflicts >= this.restartAt) {", to: "if (n.conflicts >= 2 * this.restartAt) {", by: { watched: [20] } },
  { part: "root", name: "nothing is simplified during the search (slower)", file: S, from: "n.ticks >= this.simplifyAt) this.simplify();", to: "n.ticks >= this.simplifyAt) {}", by: { watched: ["pigeonhole 6 in 5"] } },
  { part: "watches", name: "the clauses of two literals come last in the lists (slower)", file: S, from: "for (const two of [true, false])", to: "for (const two of [false, true])", by: { watched: [3] } },
  { part: "reduction", name: "the first reduction comes too late (slower)", file: S, from: "this.reduceAt = this.reduceBase;", to: "this.reduceAt = 2 * this.reduceBase;", by: { watched: [0] } },
  { part: "calls", name: "value takes no notice of the sign", file: S, from: "v > 0 === ((l & 1) === 0)", to: "v > 0", by: { calls: [] } },
  { part: "statistics", name: "the caller gets the solver's own counts", file: S, from: "return { ...this.counts };", to: "return this.counts;", by: { budgets: [3] } },
  { part: "calls", name: "the proof is lost when it is taken", file: S, from: "return this.proof.take();", to: "this.proof.take();\n    return this.proof.take();", by: { random: [8] } },
  { part: "calls", name: "a variable that is not declared is taken", file: S, from: "Math.abs(lit) > this.vars", to: "Math.abs(lit) > this.vars + 1", by: { calls: [] } },
  { part: "propagation", name: "a decision keeps the level it had before", file: S, from: "this.levels[v] = this.level;", to: "", by: { random: [15], watched: [3] } },
  { part: "analysis", name: "the mark of a variable of level 0 stays", file: S, from: "this.marked[this.markedCount++] = v;", to: "if (mark !== ROOT) this.marked[this.markedCount++] = v;", by: { random: [42], watched: [64], budgets: [8] } },
  { part: "analysis", name: "each level counts twice in the LBD (slower)", file: S, from: "stamps[level] = stamp;\n        n++;", to: "stamps[level] = stamp;\n        n += 2;", by: { watched: [15] } },
  { part: "statistics", name: "the clauses given are not counted", file: S, from: "else this.counts.clauses++;", to: "", by: { watched: [3] } },
  { part: "watches", name: "a clause is watched by its first literal only", file: S, from: "this.watch(b, a, clause);", to: "", by: { random: [49], watched: [4], budgets: [34] } },
  { part: "log: remove", name: "every second deletion is not written", file: S, from: "proof.push(DELETE);", to: "if (id % 2 === 0) return;\n    proof.push(DELETE);", by: { random: [24], budgets: [3] } },
  { part: "EVSIDS", name: "new variables count as already in the heap", file: O, from: "new Int32Array(n).fill(-1)", to: "new Int32Array(n)", by: { order: [1], watched: [4] } },
  { part: "EVSIDS", name: "equal scores have no order", file: O, from: " || (a === b && v < w)", to: "", by: { order: [0], watched: [9] } },
  { part: "EVSIDS", name: "a variable is in the heap twice", file: O, from: "if (this.place[v]! >= 0) return;", to: "", by: { order: [0], watched: [3] } },
  { part: "EVSIDS", name: "the variable that comes out still counts as in the heap", file: O, from: "this.place[first] = -1;", to: "", by: { order: [0], watched: [6] } },
  { part: "EVSIDS", name: "the increment is constant (slower)", file: O, from: "this.increment *= GROWTH;", to: "", by: { order: [0], watched: [15] } },
  { part: "EVSIDS", name: "going up, the wrong parent", file: O, from: "const parent = (i - 1) >> 1", to: "const parent = i >> 1", by: { order: [1], watched: [64] } },
  { part: "EVSIDS", name: "going down, always the left child", file: O, from: "if (child + 1 < size && this.before(heap[child + 1]!, heap[child]!)) child++;", to: "", by: { order: [0], watched: [6] } },
  { part: "log: blocks", name: "the length leaves the last block out", file: P, from: "return this.before + this.at;", to: "return this.before;", by: { random: [6], log: [] } },
  { part: "log: blocks", name: "a number is written past its block", file: P, from: "if (this.at === this.block.length) this.next();", to: "if (this.at > this.block.length) this.next();", by: { random: [10], log: [] } },
  { part: "assumptions", name: "the core is every assumption before the false one", file: S, from: "if (marks[x >> 1] === 0) continue;", to: "if (ref !== NO_REASON && marks[x >> 1] === 0) continue;", by: { incremental: [8], calls: [] } },
  { part: "assumptions", name: "the core leaves out the assumption that is false", file: S, from: "const found = new Set([l]), first", to: "const found = new Set<number>(), first", by: { incremental: [9], calls: [] } },
  { part: "assumptions", name: "the core stops at the first reason", file: S, from: "if (marks[v] === 0 && levels[v]! > 0) this.mark(v, KEPT);", to: "if (this.reasons[v]! === NO_REASON && marks[v] === 0 && levels[v]! > 0) this.mark(v, KEPT);", by: { incremental: [17] } },
  { part: "assumptions", name: "the walk of the core leaves out the assumptions of the first level", file: S, from: "this.trailSize : this.levelStart[0]!;", to: "this.trailSize : this.levelStart[1] ?? 0;", by: { incremental: [6] } },
  { part: "analysis", name: "the list of the marks is not emptied (slower)", file: S, from: "this.markedCount = 0;\n  }", to: "}", by: { watched: [3], incremental: [6] } },
  { part: "assumptions", name: "a learned clause does not name the assumptions it rests on", file: S, from: "if (levels[v] === 0) {", to: "if (levels[v]! <= this.assumed.length && levels[v]! < this.level) {", by: { incremental: [17] } },
  { part: "assumptions", name: "the marks of the core stay", file: S, from: "this.unmark();\n    this.failures", to: "this.failures", by: { incremental: [8] } },
  { part: "assumptions", name: "the core has the complements", file: S, from: "found.has(x)).map(outside));", to: "found.has(x)).map((x) => outside(x ^ 1)));", by: { incremental: [6], calls: [] } },
  { part: "assumptions", name: "a false assumption ends the solver for good", file: S, from: "this.fail(this.assumed[this.level]!);", to: "this.fail(this.assumed[this.level]!);\n        this.refuted = 0;", by: { incremental: [3], calls: [] } },
  { part: "assumptions", name: "a full trail is a model before the last assumptions are looked at", file: S, from: "while (this.level < this.assumed.length && this", to: "while (this.trailSize < this.vars && this.level < this.assumed.length && this", by: { incremental: [23], calls: [] } },
  { part: "assumptions", name: "a true assumption has no level, and the next one is skipped", file: S, from: "> 0) this.levelStart[this.level++] = this.trailSize;\n      if (this.level < this.assumed.length && ", to: "> 0) { this.levelStart[this.level++] = this.trailSize; if (this.level < this.assumed.length) this.levelStart[this.level++] = this.trailSize; }\n      if (this.level < this.assumed.length && ", by: { incremental: [24], calls: [] } },
  { part: "assumptions", name: "a false assumption is no obstacle", file: S, from: "this.values[this.assumed[this.level]!]! < 0) {", to: "false) {", by: { incremental: [3], calls: [] } },
  { part: "assumptions", name: "the assumptions are decided in the saved phase", file: S, from: "let l = this.assumed[this.level];", to: "let l = this.assumed[this.level] as number | undefined;\n    if (l !== undefined) l = (l & ~1) | ((this.phases[l >> 1]! & 1) ^ 1);", by: { incremental: [5], calls: [] } },
  { part: "assumptions", name: "a repeated assumption is not one", file: S, from: "this.assumed = [...assumed];", to: "this.assumed = assumptions.map((l) => this.inside(l));", by: { incremental: [6] } },
  { part: "assumptions", name: "the assumptions of the last call stay", file: S, from: "this.assumed = [...assumed];", to: "if (assumed.size > 0) this.assumed = [...assumed];", by: { incremental: [7] } },
  { part: "assumptions", name: "assumptions are taken with a proof", file: S, from: "if (assumed.size > 0 && this.proof !== null) throw", to: "if (false) throw", by: { calls: [] } },
  { part: "assumptions", name: "a call that ends at an assumption stays above level 0", file: S, from: "this.fail(this.assumed[this.level]!);\n        this.backtrack(0);", to: "this.fail(this.assumed[this.level]!);", by: { incremental: [3], calls: [] } },
  { part: "calls", name: "the core is not in the order given", file: S, from: "return [...this.coreSet()];", to: "return [...this.coreSet()].reverse();", by: { incremental: [3], calls: [] } },
  { part: "calls", name: "failed says yes to every assumption", file: S, from: "return this.coreSet().has(lit);", to: "return this.coreSet().size > 0;", by: { incremental: [3], calls: [] } },
  { part: "calls", name: "a model outlives a new clause", file: S, from: "this.forget();\n    this.broken = true;", to: "this.broken = true;", by: { incremental: [1], calls: [] } },
  { part: "calls", name: "a core outlives what comes after", file: S, from: "this.model = null;\n    this.failures = null;", to: "this.model = null;", by: { incremental: [2], calls: [] } },
  { part: "calls", name: "without a core, the empty one is given", file: S, from: `if (this.failures === null) throw new Error("there is a core only after \\"unsat\\", until the next call");\n    return this.failures;`, to: "return this.failures ?? new Set();", by: { incremental: [3], calls: [] } },
  { part: "calls", name: "a formula without a model gives no core", file: S, from: "if (this.refuted >= 0) this.failures = new Set();", to: "", by: { incremental: [2], calls: [] } },
  { part: "calls", name: "a formula without a model gives no core the second time", file: S, from: "this.failures = new Set();\n      return \"unsat\";", to: "return \"unsat\";", by: { incremental: [2], calls: [] } },
  { part: "calls", name: "the clauses added after a call are not taken in", file: S, from: "if (this.loadedTo === this.arenaUsed) return true;", to: "if (this.counts.simplifications > 0 || this.loadedTo === this.arenaUsed) return true;", by: { incremental: [5] } },
  { part: "calls", name: "a satisfied clause that is added stays, without a watch", file: S, from: "if (values[l]! !== 0) untidy = true;", to: "", by: { incremental: [38] } },
  { part: "calls", name: "each clause added costs a pass over all of them (slower)", file: S, from: "let untidy = this.counts.simplifications === 0;", to: "let untidy = true;", by: { incremental: [6] } },
  { part: "calls", name: "a clause added after a call is taken with a proof", file: S, from: "if (this.solved && this.proof !== null) throw", to: "if (false) throw", by: { calls: [] } },
  { part: "calls", name: "freezing twice counts once", file: S, from: "this.frozen[this.variable(v)]!++;", to: "this.frozen[this.variable(v)] = 1;", by: { calls: [] } },
  { part: "calls", name: "melting has no end", file: S, from: "if (this.frozen[i] === 0) throw", to: "if (false) throw", by: { calls: [] } },
  { part: "calls", name: "a negative number is a variable", file: S, from: "if (v < 0) throw", to: "if (false) throw", by: { calls: [] } },
  { part: "propagation", name: "the search for a new watch does not go round", file: S, from: "at = base + 2;\n              while", to: "at = last;\n              while", by: { random: [11], watched: [11], calls: [] } },
  { part: "propagation", name: "each search for a new watch begins again (slower)", file: S, from: "arena[ref + FROM] = at - base;", to: "", by: { calls: [] } },
  { part: "root", name: "a shortened clause keeps the place of the last search", file: S, from: "arena[ref + FROM] = 2;\n    if (flags", to: "if (flags", by: { random: [473], budgets: [295], bounds: [240] } },
  { part: "arena", name: "a new clause has no place for the first search", file: S, from: "arena[ref + FROM] = 2;\n    for", to: "for", by: { random: [8], watched: [0], calls: [] } },
  { part: "log: blocks", name: "the numbers already taken do not count for the limit", file: P, from: "this.taken += all.length;", to: "", by: { limits: ["pigeonhole 6 in 5"] } },
  { part: "log: blocks", name: "only the part taken last counts for the limit", file: P, from: "this.taken += all.length;", to: "this.taken = all.length;", by: { limits: ["pigeonhole 6 in 5"] } },
  { part: "log: blocks", name: "a repeated literal does not count for the limit", file: S, from: "this.formulaCells += given.length + 1;", to: "this.formulaCells += new Set(given).size + 1;", by: { limits: ["pigeonhole 6 in 5"] } },
  { part: "limits", name: "a limit in a call with assumptions is forgotten", file: S, from: "\n    this.limited = true;", to: "\n    this.limited = this.assumed.length === 0;", by: { bounds: [6] } },
  { part: "limits", name: "a limit takes a final unsat back", file: S, from: "if (this.refuted >= 0) {\n      this.failures = new Set();\n      return", to: "if (this.refuted >= 0 && !this.limited) {\n      this.failures = new Set();\n      return", by: { limits: ["pigeonhole 6 in 5"] } },
  { part: "budgets", name: "a budget waits for the last assumption", file: S, from: "if (over()) break;\n      if", to: "if (over() && this.level >= this.assumed.length) break;\n      if", by: { bounds: [6] } },
  { part: "log: blocks", name: "the formula alone is not compared with the limit", file: S, from: "if (this.proof !== null && this.formulaCells > this.maxProof) this.limited = true;", to: "", by: { limits: ["pigeonhole 6 in 5"] } },
  { part: "log: blocks", name: "a formula that takes all the room is refused", file: S, from: "this.formulaCells > this.maxProof", to: "this.formulaCells >= this.maxProof", by: { limits: ["pigeonhole 6 in 5"] } },
  { part: "calls", name: "a clause that was lost for lack of memory is forgotten", file: S, from: "this.broken = true;\n    this.formulaCells", to: "this.formulaCells", by: { calls: [] } },
  { part: "calls", name: "a search depends on what other solvers did", file: S, from: "if (untidy || this.trailSize > this.simplifiedTo) this.simplify();", to: "if (untidy || this.trailSize > this.simplifiedTo) this.simplify();\n    const all = globalThis as unknown as { loads?: number };\n    all.loads = (all.loads ?? 0) + 1;\n    if (this.counts.simplifications > 1) this.phases[all.loads % this.vars]! ^= 1;", by: { incremental: [GROUPS] } },
  { part: "calls", name: "the counts of the frozen variables are lost when the tables grow", file: S, from: "this.frozen = larger(this.frozen, n);", to: "this.frozen = new Int32Array(n);", by: { calls: [] } },
  { part: "calls", name: "setPhase takes the model", file: S, from: "if ((this.phases[l >> 1]! & 2) === 0) this", to: "this.forget();\n    if ((this.phases[l >> 1]! & 2) === 0) this", by: { calls: [] } },
  { part: "calls", name: "freeze takes the model", file: S, from: "this.frozen[this.variable(v)]!++;", to: "this.frozen[this.variable(v)]!++;\n    this.forget();", by: { calls: [] } },
  { part: "calls", name: "melt takes the model", file: S, from: "this.frozen[i]!--;", to: "this.frozen[i]!--;\n    this.forget();", by: { calls: [] } },
  { part: "one shot", name: "solveWithProof ignores its options", file: V, from: "{ ...options, proof: true }", to: "{ proof: true }", by: { calls: [] } },
  { part: "one shot", name: "the options can turn the proof off", file: V, from: "{ ...options, proof: true }", to: "{ proof: true, ...options }", by: { calls: [] } },
];

/** Two loops of the solver end because its data are right. In a mutant they must end too: these edits make them throw. */
const ENDS: [from: string, to: string, file: File][] = [
  ["do uip = trail[--at]!; while (marks[uip >> 1] !== RESOLVED);", `do { if (at === 0) throw new Error("no implication point"); uip = trail[--at]!; } while (marks[uip >> 1] !== RESOLVED);`, S],
  ["const heap = this.heap, first = heap[0]!", `if (this.size === 0) throw new Error("the heap is empty");\n    const heap = this.heap, first = heap[0]!`, O],
];

const here = path.dirname(fileURLToPath(import.meta.url)), sat = path.join(here, "..", "src", "sat");
/** The files of src/sat that a mutant is made of, with its edit. */
function sources(c: Case): Map<File, string> {
  return new Map(([O, P, S, "prove.ts"] as File[]).map((file) => {
    let text = fs.readFileSync(path.join(sat, file), "utf8").replace(/\r\n/g, "\n");
    for (const [from, to] of [...(c.file === file ? [[c.from, c.to]] : []), ...ENDS.filter((e) => e[2] === file)] as [string, string][]) {
      const n = text.split(from).length - 1;
      if (n !== 1) throw new Error(`mutation ${c.name}: the text to replace occurs ${n} times in ${file}`);
      text = text.replace(from, () => to);
    }
    return [file, text];
  }));
}
/** Compiles each different text once, with the compiler that runs this test (esbuild, a part of tsx). */
async function compile(texts: Iterable<string>): Promise<Map<string, string>> {
  const tsx = createRequire(createRequire(import.meta.url).resolve("tsx/package.json"));
  const { transform } = tsx("esbuild") as { transform: (text: string, options: object) => Promise<{ code: string }> };
  return new Map(await Promise.all([...new Set(texts)].map(async (t) => [t, (await transform(t, { loader: "ts", format: "cjs", target: "es2022" })).code] as const)));
}
/** The mutant, run in this process. */
function mutant(files: Map<File, string>, compiled: Map<string, string>): Module {
  const loaded = new Map<File, { exports: object }>();
  const load = (name: string): object => {
    const file = `${path.basename(name).replace(/\.[jt]s$/, "")}.ts` as File;
    let m = loaded.get(file);
    if (!m) {
      loaded.set(file, m = { exports: {} });
      new Function("module", "exports", "require", compiled.get(files.get(file)!)!)(m, m.exports, load);
    }
    return m.exports;
  };
  return { ...load(O), ...load(P), ...load(S), ...load("prove.ts") } as Module;
}
const began = Date.now();
const find = process.argv.includes("--find"), only = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1]! : "";
const { line, end } = checks();

const module: Module = { CdclSolver, VarOrder, ProofLog, solveWithProof };
if (process.argv.includes("--speed")) {
  const middle = (xs: number[]): number => xs.sort((a, b) => a - b)[xs.length >> 1]!;
  for (const [name, f] of [
    ["pigeonhole 8 in 7", pigeonhole(8, 7)], ["pigeonhole 9 in 8", pigeonhole(9, 8)], ["parity 15, differ", parity(15, false, 3)], ["parity 17, differ", parity(17, false, 1)],
    ["3-SAT, 200 variables, ratio 4.5", random3(200, 900, false, 3)], ["3-SAT, 250 variables, ratio 5", random3(250, 1250, false, 3)], ["planted 3-SAT, 20000 variables, ratio 3.5", random3(20000, 70000, true, 4)],
  ] as [string, Known][]) {
    const off: number[] = [], on: number[] = [], check: number[] = [];
    let got = "", said = "", size = 0, n = new CdclSolver().stats();
    for (let k = 0; k < 6; k++) {
      for (const proof of [false, true]) {
        const s = build(module, f, { proof }), t = performance.now();
        got = s.solve([], { conflicts: f.vars > 1000 ? 5_000 : 30_000 });
        const p = proof ? s.takeProof() : null, end = performance.now();
        n = s.stats();
        if (k > 0) (proof ? on : off).push(end - t); // the first round warms the engine up
        if (!p) continue;
        const r = checkLrat(f.clauses, p);
        if (k > 0) check.push(performance.now() - end);
        size = p.length;
        said = r.accepted ? "accepted" : r.reason;
      }
    }
    const ms = middle(off), per = (x: number): string => `${Math.round(x / ms)}`;
    console.log(`${name}: ${got}, ${n.conflicts} conflicts; ${ms.toFixed(0)} ms, with the proof ${middle(on).toFixed(0)} ms, the check ${middle(check).toFixed(0)} ms (${said}); ${(4 * size / 1e6).toFixed(1)} MB, ${Math.round(size / n.conflicts)} numbers per conflict; per ms ${per(n.propagations)} propagations, ${per(n.conflicts)} conflicts, ${per(n.ticks)} ticks`);
  }
  process.exit(0);
}
if (process.argv.includes("--hash")) { // the other process of the gate below
  for (const x of [...seeds(HASHED), ...Object.keys(FAMILIES)]) {
    const f = formula(x), s = build(module, f, { ...optionsOf(x), proof: true }), got = s.solve([], ENOUGH);
    hashRun(s.takeProof(), outcome(s, f.vars, got));
  }
  console.log(hash.digest("hex"));
  process.exit(0);
}
const other = new Promise<string>((done) => {
  const child = spawn(process.execPath, [...process.execArgv, fileURLToPath(import.meta.url), "--hash"], { stdio: ["ignore", "pipe", "inherit"] });
  let text = "";
  child.stdout.on("data", (d) => { text += String(d); });
  child.on("close", () => done(text.trim()));
  child.on("error", (e) => done(String(e)));
});

console.log("[the sources]");
{
  // 7.1: src/sat imports nothing outside itself; 3.10: no clock and no randomness
  const dir = sat, files = fs.readdirSync(dir).filter((f) => f.endsWith(".ts"));
  // of `**` only a power of two with a whole exponent: an engine may choose the result of others, as of Math.pow
  const uses = (text: string): string[] => text.replace(/\/\/.*|\/\*[^]*?\*\//g, "").match(/\b(?:Math\.(?!(?:min|max|abs|floor)\b)\w+|Date|performance|process|globalThis|crypto|setTimeout)\b|(?<!\b2 )\*\*|\*\*(?! \d+\b(?!\.))/g) ?? [];
  const bad = files.flatMap((f) => {
    const text = fs.readFileSync(path.join(dir, f), "utf8");
    const imports = [...text.matchAll(/(?:from|import)\s*\(?\s*["']([^"']+)["']/g)].map((m) => m[1]!).filter((m) => !/^\.\/[\w-]+\.js$/.test(m));
    return [...imports, ...uses(text)].map((x) => `${f}: ${x}`);
  });
  const missed = ["0.95 ** -1", "x ** 2", "2 ** 0.5", "2 ** n", "Math.exp(1)", "Date.now()"].filter((x) => uses(x).length === 0);
  line(files.length >= 3 && bad.length === 0 && missed.length === 0 && uses("2 ** 31 - 1").length === 0, `src/sat imports only itself, and uses no clock, no randomness and no inexact function (${files.length} files)${bad.length ? `: ${bad.join(", ")}` : ""}`);
}

console.log("[the gates]");
for (const [name, g] of Object.entries(gates(module))) {
  const programs = g.programs?.() ?? [""], started = Date.now();
  const bad = programs.map((x) => [x, g.bad(x)] as const).filter(([, b]) => b !== null);
  line(bad.length === 0, `${name}: ${programs.length} programs${bad.length ? `; ${bad.length} fail, the first is ${bad[0]![0]}: ${bad[0]![1]}` : ""}${process.argv.includes("--time") ? ` (${Date.now() - started} ms)` : ""}`);
}
const idle = ["sat", "unsat", "restarts", "reduced", "satisfied", "strengthened", "minimizedLiterals", "numbers of proofs", "conflicts watched", "fixpoints checked", "edited proofs accepted", "edited proofs refused", "edited formulas with a model", "scores scaled down", "cores certified", "cores smaller than the assumptions", "groups retired", "calls with assumptions cut", "calls with assumptions past a limit", "calls made again", "calls cut by a budget", "runs cut by a limit"].filter((k) => !((reached[k] ?? 0) >= 5));
line(idle.length === 0, `every part was at work: ${idle.length ? `too few of ${idle.join(", ")}; ` : ""}${JSON.stringify(reached)}`);

{
  const mine = hash.digest("hex"), theirs = await other;
  line(mine === theirs, `another process gives the same proofs, models and statistics, byte for byte (${HASHED} random formulas and the families)${mine === theirs ? "" : `: ${theirs}`}`);
}

console.log("[each mutation fails a gate]");
const gatesDone = Date.now();
const chosen = MUTATIONS.filter((m) => only.split("|").some((x) => m.name.includes(x) || m.part.includes(x))).map((c) => ({ c, files: sources(c) }));
if (chosen.length === 0) line(false, `no mutation has "${only}" in its name`);
const compiled = await compile(chosen.flatMap(({ files }) => [...files.values()]));
for (const { c, files } of chosen) {
  const all = gates(mutant(files, compiled)), by = find ? Object.fromEntries(Object.keys(all).map((g) => [g, []])) as FoundBy<GateName> : c.by;
  const r = foundBy(c.name, by, all, find);
  if (find) line(Object.values(r.text.match(/: \[/g) ?? []).length > 0, r.text);
  else line(r.ok, `${c.part}: ${r.text}`);
}
{
  // read from the sources: a new method without a mutation fails here
  const methods = ([S, O, P, V] as File[]).flatMap((file) => {
    const text = fs.readFileSync(path.join(sat, file), "utf8").replace(/\r\n/g, "\n");
    const places = MUTATIONS.filter((c) => c.file === file).map((c) => text.indexOf(c.from));
    return [...text.matchAll(/^  (?:private |get )?(\w+)\(.*\{\n[^]*?^  \}$|^export function (\w+)\(.*\{\n[^]*?^\}$/gm)].map((m) => ({ name: `${file} ${m[1] ?? m[2]!}`, from: m.index, to: m.index + m[0].length, places }));
  });
  const without = methods.filter((m) => !m.places.some((at) => at >= m.from && at < m.to)).map((m) => m.name);
  line(methods.length > 40 && without.length === 0, `each of the ${methods.length} methods and functions has a mutation (${MUTATIONS.length} mutations)${without.length ? `; without: ${without.join(", ")}` : ""}`);
}

if (process.argv.includes("--time")) console.log(`  gates ${gatesDone - began} ms, mutations ${Date.now() - gatesDone} ms`);
end();
