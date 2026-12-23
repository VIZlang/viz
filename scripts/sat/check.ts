// Whether a solver answers a problem rightly (docs/design/0.3-m0-solver.md, 6.2). No answer is taken on trust, the
// reference's neither: a "sat" needs a model that satisfies the clauses and the assumptions, and an "unsat" a core among
// the assumptions, and a proof of the clauses with that core which the checker of VIZ accepts.
import { lratText } from "../../packages/vizlang/src/sat/lrat.js";
import type { Budget, Clauses, SolverStats } from "../../packages/vizlang/src/sat/types.js";
import { checkLrat } from "../../packages/vizlang/src/trusted/lrat-check.js";
import { random } from "../../packages/vizlang/test/sat-cnf.js";
import { asOne, clausesOf, type Answer, type Problem } from "./problem.js";
import { solveWith, verify, type External, type Subject, type Verified } from "./solvers.js";

/** What can be wrong. The first five are defects of the solver, shown by the clauses alone.
 *  - throws: an exception, or an answer that is none of the three;
 *  - model: "sat" without a model of the clauses and the assumptions;
 *  - core: "unsat" with a core that is not among the assumptions, or that the clauses do not contradict (a model shows it);
 *  - proof: "unsat" with a proof that the checker refuses;
 *  - repeat: other answers, models, cores or statistics on a second run;
 *  - known: an answer that is shown, but is not the one that the generator or the published list gives: that list, the
 *    generator or the checker is wrong;
 *  - reference: the same against another solver;
 *  - reference proof: the checker refuses the other solver's proof, or its model is none;
 *  - verified: the verified checker refuses a proof that ours accepts. */
export type Kind = "throws" | "model" | "core" | "proof" | "repeat" | "known" | "reference" | "reference proof" | "verified";
export interface Finding { kind: Kind; /** the index of the query */ query: number; detail: string }

export interface Counts { problems: number; queries: number; sat: number; unsat: number; unknown: number; /** "unsat", and the budget was not enough to prove it again */ unproved: number; proofs: number; proofCells: number; compared: number; referenceUnknown: number; referenceProofs: number; verified: number; edited: number; editedAccepted: number; stricter: Record<string, number> }
export const noCounts = (): Counts => ({ problems: 0, queries: 0, sat: 0, unsat: 0, unknown: 0, unproved: 0, proofs: 0, proofCells: 0, compared: 0, referenceUnknown: 0, referenceProofs: 0, verified: 0, edited: 0, editedAccepted: 0, stricter: {} });

export interface Options {
  /** the most work on a query; past it its answer is "unknown", which is counted and is no finding */
  budget?: Budget;
  references?: External[];
  /** of a reference, for each query */
  seconds?: number;
  verified?: Verified | null;
  /** how many edits of each proof go to both checkers */
  edits?: number;
  /** a folder for the files of the programs; needed with one */
  dir?: string;
}

/** A new solver may need more than one that has learned from earlier queries. */
const more = (b: Budget): Budget => Object.fromEntries(Object.entries(b).map(([k, v]) => [k, 10 * (v as number)]));
const models = (clauses: Clauses, holds: (l: number) => boolean): boolean => clauses.every((c) => c.some(holds));
interface Said { answer: string; model?: number[]; core?: number[]; stats?: SolverStats }
/** one pass over the queries; `each` looks at an answer while the solver still has it */
function pass(p: Problem, s: Subject, budget: Budget | undefined, each?: (q: number, said: Said) => Finding | null): { said: Said[]; finding: Finding | null } {
  const solver = s.newSolver(), all: Said[] = [];
  let done = 0, q = 0;
  try {
    for (let v = 0; v < p.variables; v++) solver.newVar();
    for (; q < p.queries.length; q++) {
      const query = p.queries[q]!;
      for (; done < query.clauses; done++) solver.addClause(p.clauses[done]!);
      const answer = solver.solve(query.assumptions, budget ?? {}), said: Said = { answer };
      if (answer === "sat") said.model = Array.from({ length: p.variables }, (_, i) => { const v = solver.value(i + 1); return v === undefined ? 0 : v ? i + 1 : -i - 1; });
      if (answer === "unsat") said.core = [...solver.core()];
      said.stats = { ...solver.stats() };
      all.push(said);
      const finding = each?.(q, said) ?? null;
      if (finding) return { said: all, finding };
    }
    return { said: all, finding: null };
  } catch (e) { return { said: all, finding: { kind: "throws", query: Math.min(q, p.queries.length - 1), detail: e instanceof Error ? `${e.name}: ${e.message}` : String(e) } }; }
}

/** The first thing wrong with the solver's answers to a problem, or null. */
export async function examine(p: Problem, s: Subject, o: Options = {}, counts: Counts = noCounts()): Promise<Finding | null> {
  const proofs: { query: number; clauses: Clauses; proof: Int32Array }[] = [];
  counts.problems++;
  const first = pass(p, s, o.budget, (q, said) => {
    const query = p.queries[q]!, clauses = clausesOf(p, query), wrong = (kind: Kind, detail: string): Finding => ({ kind, query: q, detail });
    counts.queries++;
    if (said.answer === "unknown") { counts.unknown++; return null; }
    if (said.answer === "sat") {
      const yes = new Set(said.model), holds = (l: number): boolean => yes.has(l);
      if (!models(clauses, holds)) return wrong("model", `clause ${clauses.findIndex((c) => !c.some(holds)) + 1} is not satisfied`);
      const not = query.assumptions.find((l) => !holds(l));
      if (not !== undefined) return wrong("model", `the assumption ${not} is not true`);
      counts.sat++;
    } else if (said.answer === "unsat") {
      const core = said.core!, strange = core.find((l) => !query.assumptions.includes(l));
      if (strange !== undefined) return wrong("core", `${strange} is in the core and is no assumption`);
      if (new Set(core).size < core.length) return wrong("core", "a literal is twice in the core");
      const refuted = [...clauses, ...core.map((l) => [l])], r = s.prove(refuted, o.budget && more(o.budget));
      if (r.result === "sat") {
        const right = models(refuted, (l) => r.model[Math.abs(l) - 1] === Math.sign(l));
        return right ? wrong("core", `"unsat", and the clauses with the core have a model`) : wrong("model", "a new solver on the clauses with the core says \"sat\", with no model");
      }
      if (r.result === "unsat") {
        const checked = checkLrat(refuted, r.proof);
        if (!checked.accepted) return wrong("proof", `refused at step ${checked.step}: ${checked.reason}`);
        counts.proofs++;
        counts.proofCells += r.proof.length;
        proofs.push({ query: q, clauses: refuted, proof: r.proof });
      } else if (o.budget) { counts.unproved++; } else return wrong("proof", "a new solver gives no answer on the clauses with the core");
      counts.unsat++;
    } else return wrong("throws", `the answer is ${String(said.answer)}`);
    if (query.known && query.known !== said.answer) return wrong("known", `"${said.answer}" is shown, and the known answer is "${query.known}"`);
    return null;
  });
  if (first.finding) return first.finding;
  const second = pass(p, s, o.budget), at = first.said.findIndex((x, i) => JSON.stringify(x) !== JSON.stringify(second.said[i]));
  if (second.finding) return { ...second.finding, kind: "repeat", detail: `the second run ${second.finding.detail}` };
  if (at >= 0) return { kind: "repeat", query: at, detail: `${short(first.said[at]!)}, then ${short(second.said[at]!)}` };
  return (await against(p, first.said, o, counts)) ?? (o.verified ? await twoCheckers(proofs, o.verified, o, counts) : null);
}
const short = (s: Said): string => { const t = JSON.stringify(s); return t.length > 300 ? `${t.slice(0, 300)}...` : t; };

/** Each query as one formula, to the other solvers. */
async function against(p: Problem, said: Said[], o: Options, counts: Counts): Promise<Finding | null> {
  for (const [q, query] of p.queries.entries()) for (const reference of o.references ?? []) {
    const clauses = asOne(p, query), r = await solveWith(reference, clauses, p.variables, o.dir!, { seconds: o.seconds ?? 300, proof: true });
    if (r.answer === "unknown") { counts.referenceUnknown++; continue; }
    if (r.answer === "sat") {
      const yes = new Set(r.model);
      if (!models(clauses, (l) => yes.has(l))) return { kind: "reference proof", query: q, detail: `the model of ${reference.name} is none` };
    } else if (r.proof) {
      const checked = checkLrat(clauses, r.proof);
      if (!checked.accepted) return { kind: "reference proof", query: q, detail: `the proof of ${reference.name} is refused at step ${checked.step}: ${checked.reason}` };
      counts.referenceProofs++;
    }
    if (said[q]!.answer === "unknown") continue;
    counts.compared++;
    if (r.answer !== said[q]!.answer) return { kind: "reference", query: q, detail: `"${said[q]!.answer}", and ${reference.name} says "${r.answer}"` };
  }
  return null;
}

/** The two checkers on the solver's proofs and on edits of them. Where only ours refuses, it is stricter (2.4 of the
 *  design): counted by its reason. The other way round is a finding. */
async function twoCheckers(proofs: { query: number; clauses: Clauses; proof: Int32Array }[], v: Verified, o: Options, counts: Counts): Promise<Finding | null> {
  const rnd = random(5);
  for (const { query, clauses, proof } of proofs) {
    for (let k = 0; k <= (o.edits ?? 0); k++) {
      const edited = k === 0 ? proof : edit(proof, rnd), mine = checkLrat(clauses, edited);
      try { lratText(edited, clauses.length); } catch { continue; } // an edit that no file can hold
      const theirs = await verify(v, clauses, edited, o.dir!);
      if (k === 0) counts.verified++; else counts.edited++;
      if (k > 0 && mine.accepted) counts.editedAccepted++;
      if (mine.accepted && !theirs) return { kind: "verified", query, detail: k === 0 ? "the verified checker refuses the proof" : `the verified checker refuses an edited proof that ours accepts: ${lratTextOf(edited, clauses)}` };
      if (!mine.accepted && theirs) counts.stricter[mine.reason] = (counts.stricter[mine.reason] ?? 0) + 1;
    }
  }
  return null;
}
const lratTextOf = (proof: Int32Array, clauses: Clauses): string => new TextDecoder().decode(lratText(proof, clauses.length)).slice(0, 2000);
/** a proof with one number changed, taken away or repeated */
export function edit(proof: Int32Array, rnd: (n: number) => number): Int32Array {
  if (proof.length === 0) return proof;
  const cells = Array.from(proof), at = rnd(cells.length), how = rnd(4);
  if (how === 0) cells[at] = -cells[at]!;
  else if (how === 1) cells[at] = cells[at]! + (rnd(2) === 0 ? 1 : -1);
  else if (how === 2) cells.splice(at, 1);
  else cells.splice(at, 0, cells[at]!);
  return Int32Array.from(cells);
}

/** whether an answer of this kind is wrong whatever the names and the known answers are, so that a smaller problem shows it too */
export const reducible = (kind: Kind): boolean => kind !== "known" && kind !== "verified";
export type { Answer };
