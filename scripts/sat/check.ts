// Whether a solver answers a problem rightly (docs/design/0.3-m0-solver.md, 6.2). No answer is taken on trust, the
// reference's neither: a "sat" needs a model that satisfies the clauses and the assumptions, and an "unsat" a core among
// the assumptions, and a proof of the clauses with that core which the checker of VIZ accepts.
import { lratText } from "../../packages/vizlang/src/sat/lrat.js";
import type { Budget, Clauses, SolverStats } from "../../packages/vizlang/src/sat/types.js";
import { checkLrat } from "../../packages/vizlang/src/trusted/lrat-check.js";
import { random } from "../../packages/vizlang/test/sat-cnf.js";
import { asOne, clausesOf, type Answer, type Problem } from "./problem.js";
import { solveWith, verify, type External, type Run, type Subject, type Verified } from "./solvers.js";

/** What can be wrong. The first six are defects of the solver, shown by the clauses alone.
 *  - throws: an exception, or an answer that is none of the three;
 *  - model: "sat" without a model of the clauses and the assumptions;
 *  - core: "unsat" with a core that is not among the assumptions, or that the clauses do not contradict (a model shows it);
 *  - proof: "unsat" with a proof that the checker refuses;
 *  - repeat: other answers, models, cores or statistics on a second run;
 *  - unknown: no answer, though no limit was set;
 *  - known: an answer, of ours or of another solver, is not the one that the generator or the published list gives: if it is
 *    shown, that list, the generator or the checker is wrong; if it is not proved, which the finding says, the solver may be;
 *  - reference: ours and another solver's answers differ;
 *  - others: those of two other solvers differ;
 *  - reference proof: the checker refuses the other solver's proof, or its model is none, or has a literal and its complement;
 *  - verified: the verified checker refuses a proof that ours accepts. */
export type Kind = "throws" | "model" | "core" | "proof" | "repeat" | "unknown" | "known" | "reference" | "others" | "reference proof" | "verified";
export interface Finding { kind: Kind; /** the index of the query */ query: number; detail: string }

export interface Counts { problems: number; queries: number; sat: number; unsat: number; unknown: number; /** "unsat", and the budget was not enough to prove it again */ unproved: number; /** answers of ours with evidence that was accepted, or that were compared with another */ shown: number; /** problems that ask nothing */ silent: number; proofs: number; proofCells: number; /** answers of ours compared with another solver's, and with whose */ compared: number; comparedWith: Record<string, number>; /** answers of other solvers compared with the known one, or with each other's */ comparedOthers: number; /** not given by another solver in its time */ referenceUnknown: number; referenceProofs: number; verified: number; edited: number; editedAccepted: number; /** edits that no LRAT file can hold, which the verified checker was not asked about, and those of them that ours accepts */ unwritten: number; unwrittenAccepted: number; stricter: Record<string, number> }
export const noCounts = (): Counts => ({ problems: 0, queries: 0, sat: 0, unsat: 0, unknown: 0, unproved: 0, shown: 0, silent: 0, proofs: 0, proofCells: 0, compared: 0, comparedWith: {}, comparedOthers: 0, referenceUnknown: 0, referenceProofs: 0, verified: 0, edited: 0, editedAccepted: 0, unwritten: 0, unwrittenAccepted: 0, stricter: {} });

export interface Options {
  /** the most work on a query; past it its answer is "unknown", which is counted. Without one it is a finding */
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

const limited = (b: Budget | undefined): b is Budget => b !== undefined && Object.values(b).some((v) => v !== undefined);

/** The first thing wrong with the answers to a problem, or null. It returns at once with what it saw: nothing that is run after
 *  that can lose it. */
export async function examine(p: Problem, s: Subject, o: Options = {}, counts: Counts = noCounts()): Promise<Finding | null> {
  const proofs: { query: number; clauses: Clauses; proof: Int32Array }[] = [], shown = new Set<number>(), show = (q: number): void => { if (!shown.has(q)) { shown.add(q); counts.shown++; } };
  counts.problems++;
  if (p.queries.length === 0) counts.silent++;
  const first = pass(p, s, o.budget, (q, said) => {
    const query = p.queries[q]!, clauses = clausesOf(p, query), wrong = (kind: Kind, detail: string): Finding => ({ kind, query: q, detail });
    counts.queries++;
    if (said.answer === "unknown") { counts.unknown++; return limited(o.budget) ? null : wrong("unknown", "no answer, and no limit was set"); }
    if (said.answer === "sat") {
      const yes = new Set(said.model), holds = (l: number): boolean => yes.has(l);
      if (!models(clauses, holds)) return wrong("model", `clause ${clauses.findIndex((c) => !c.some(holds)) + 1} is not satisfied`);
      const not = query.assumptions.find((l) => !holds(l));
      if (not !== undefined) return wrong("model", `the assumption ${not} is not true`);
      counts.sat++;
      show(q);
    } else if (said.answer === "unsat") {
      const core = said.core!, strange = core.find((l) => !query.assumptions.includes(l));
      if (strange !== undefined) return wrong("core", `${strange} is in the core and is no assumption`);
      if (new Set(core).size < core.length) return wrong("core", "a literal is twice in the core");
      const refuted = [...clauses, ...core.map((l) => [l])], r = s.prove(refuted, limited(o.budget) ? more(o.budget) : undefined);
      if (r.result === "sat") {
        const right = models(refuted, (l) => r.model[Math.abs(l) - 1] === Math.sign(l));
        return right ? wrong("core", `"unsat", and the clauses with the core have a model`) : wrong("model", "a new solver on the clauses with the core says \"sat\", with no model");
      }
      if (r.result === "unsat") {
        const checked = checkLrat(refuted, r.proof);
        if (!checked.accepted) return wrong("proof", `refused at step ${checked.step}: ${checked.reason}`);
        counts.proofs++;
        show(q);
        counts.proofCells += r.proof.length;
        proofs.push({ query: q, clauses: refuted, proof: r.proof });
      } else if (limited(o.budget)) { counts.unproved++; } else return wrong("proof", "a new solver gives no answer on the clauses with the core");
      counts.unsat++;
    } else return wrong("throws", `the answer is ${String(said.answer)}`);
    if (query.known && query.known !== said.answer) return wrong("known", `"${said.answer}" is ${shown.has(q) ? "shown" : "not proved in the budget"}, and the known answer is "${query.known}"`);
    if (query.known) show(q);
    return null;
  });
  if (first.finding) return first.finding;
  const second = pass(p, s, o.budget), at = first.said.findIndex((x, i) => JSON.stringify(x) !== JSON.stringify(second.said[i]));
  if (second.finding) return { ...second.finding, kind: "repeat", detail: `the second run ${second.finding.detail}` };
  if (at >= 0) return { kind: "repeat", query: at, detail: `${short(first.said[at]!)}, then ${short(second.said[at]!)}` };
  return (await against(p, first.said, o, counts, show)) ?? (o.verified ? await twoCheckers(proofs, o.verified, o, counts) : null);
}
const short = (s: Said): string => { const t = JSON.stringify(s); return t.length > 300 ? `${t.slice(0, 300)}...` : t; };

/** what is wrong with the model or the proof of another solver, or null */
function evidence(clauses: Clauses, r: Run): string | null {
  if (r.answer === "sat") {
    const yes = new Set(r.model), both = r.model.find((l) => yes.has(-l));
    return both !== undefined ? `the model has ${both} and ${-both}` : models(clauses, (l) => yes.has(l)) ? null : "the model is none";
  }
  if (r.malformed !== null) return `the proof cannot be read: ${r.malformed}`;
  const checked = r.proof && checkLrat(clauses, r.proof);
  return checked && !checked.accepted ? `the proof is refused at step ${checked.step}: ${checked.reason}` : null;
}

/** Each query as one formula, to the other solvers. Each answer is compared, as soon as it is there, with every other: ours if we
 *  have one, the known one, and those of the solvers asked before. A finding tells all of them. */
async function against(p: Problem, said: Said[], o: Options, counts: Counts, show: (q: number) => void): Promise<Finding | null> {
  for (const [q, query] of p.queries.entries()) {
    const clauses = asOne(p, query), mine = said[q]!.answer, given: { who: string; answer: string; kind: Kind }[] = [];
    if (mine !== "unknown") given.push({ who: "ours", answer: mine, kind: "reference" });
    if (query.known) given.push({ who: "the known answer", answer: query.known, kind: "known" });
    for (const reference of o.references ?? []) {
      const r = await solveWith(reference, clauses, p.variables, o.dir!, { seconds: o.seconds ?? 300, proof: true });
      if (r.answer === "unknown") { counts.referenceUnknown++; continue; }
      for (const g of given) if (g.kind === "reference") { counts.compared++; counts.comparedWith[reference.name] = (counts.comparedWith[reference.name] ?? 0) + 1; show(q); } else counts.comparedOthers++;
      const answers = `${reference.name} says "${r.answer}"; ${given.map((x) => `${x.who}: "${x.answer}"`).join(", ")}${mine === "unknown" ? "; ours gave no answer in the budget" : ""}`, differs = given.find((g) => g.answer !== r.answer);
      const why = r.cut ? null : evidence(clauses, r);
      if (why) return { kind: "reference proof", query: q, detail: `${reference.name}: ${why}; ${answers}` };
      if (differs) return { kind: differs.kind, query: q, detail: answers };
      if (r.failed) throw new Error(r.failed);
      if (r.proof) counts.referenceProofs++;
      given.push({ who: reference.name, answer: r.answer, kind: "others" });
    }
  }
  return null;
}

/** Why a run without a finding does not show what it was asked to, or null. Such a run must not pass. One rule: an answer is shown
 *  if evidence for it was accepted, or if it was compared with another; and what is given to a run is used in it. */
export function shownNothing(c: Counts, o: Options): string | null {
  if (c.problems === 0) return "there was no problem";
  if (c.queries === 0) return "no problem had a query";
  if (c.silent > 0) return `problems without a query: ${c.silent}`;
  if (c.sat + c.unsat === 0) return "no query was answered";
  if (c.shown === 0) return "no answer has evidence or was compared with another";
  for (const r of o.references ?? []) if (!c.comparedWith[r.name]) return `no answer was compared with ${r.name}'s`;
  if (o.verified && c.verified === 0) return "no proof went to the verified checker";
  if (o.verified && o.edits && c.edited === 0) return "no edited proof went to the verified checker";
  return null;
}

/** The two checkers on the solver's proofs and on edits of them. Where only ours refuses, it is stricter (2.4 of the
 *  design): counted by its reason. The other way round is a finding. */
async function twoCheckers(proofs: { query: number; clauses: Clauses; proof: Int32Array }[], v: Verified, o: Options, counts: Counts): Promise<Finding | null> {
  const rnd = random(5);
  for (const { query, clauses, proof } of proofs) {
    for (let k = 0; k <= (proof.length === 0 ? 0 : o.edits ?? 0); k++) {
      const edited = k === 0 ? proof : edit(proof, rnd), mine = checkLrat(clauses, edited);
      try { lratText(edited, clauses.length); } catch (e) { // no file can hold it, so the other checker cannot be asked
        if (k === 0) return { kind: "proof", query, detail: `accepted, and it cannot be written as LRAT: ${(e as Error).message}` };
        counts.unwritten++;
        if (mine.accepted) counts.unwrittenAccepted++;
        continue;
      }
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
/** Another proof: with one number changed, taken away or repeated. The proof has at least one. */
export function edit(proof: Int32Array, rnd: (n: number) => number): Int32Array {
  for (;;) {
    const cells = Array.from(proof), at = rnd(cells.length), how = rnd(4);
    if (how === 0) cells[at] = -cells[at]!;
    else if (how === 1) cells[at] = cells[at]! + (rnd(2) === 0 ? 1 : -1);
    else if (how === 2) cells.splice(at, 1);
    else cells.splice(at, 0, cells[at]!);
    const edited = Int32Array.from(cells);
    if (edited.length !== proof.length || edited.some((x, i) => x !== proof[i])) return edited; // the sign of a 0 changes nothing
  }
}

/** whether an answer of this kind is wrong whatever the names and the known answers are, so that a smaller problem shows it too */
export const reducible = (kind: Kind): boolean => kind !== "known" && kind !== "verified";
export type { Answer };
