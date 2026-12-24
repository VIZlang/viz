// The speed report of 0.3's solver (docs/design/0.3-m0-solver.md, 6.4): reported, never a gate. `npm run build` first: ours
// runs as the package ships it.
//   tsx scripts/sat/baseline.ts [--files DIR] [--set gate|smoke|baseline] [--models DIR [--depth N] [--ands N]]
//     --cadical COMMAND --minisat COMMAND    the other solvers, built from their pinned commits
//     --seconds N    the time for each run (300)
//     --part K/N     only the problems K, K + N, ...
//     --out FILE     writes FILE.json and FILE.md; without it the table is printed
// Start it when the machine has nothing else to do. It measures the load for two seconds before the first run and after the
// last, and the report says so: with more than a tenth of the processors busy, its figures are marked as taken under load.
// Formulas: each solver's time for the whole process, of 5 runs the median if the first takes under a second. An answer after the
// time counts as none, whoever gives it; ours, which has no limit of its own, is stopped from outside.
// Models (AIGER files): BMC to a depth, all queries on one solver of ours, and each query as a file to the others; each solver has
// the same time for all queries of a model.
// All answers are compared, those after the time too: with two that differ, no speed is reported. It ends with 1 if a solver
// answered nothing in the time, on the formulas or on the models: then the report, which is still written, says nothing of its speed.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { files, part } from "./differential.js";
import { bmc, SETS } from "./families.js";
import { aiger, modelFiles, properties } from "./models.js";
import { leftOut, MOST_SECONDS, values, whole } from "./options.js";
import { asOne, type Problem } from "./problem.js";
import { built, cadical, inScratch, minisat, ours as mine, solveWith, subjectOf, type External, type Run, type Subject } from "./solvers.js";

export interface Time { answer: string; seconds: number; runs: number; propagations: number | null; /** by its own clock */ own: number | null }
export interface Row { name: string; variables: number; clauses: number; known: string | null; times: Record<string, Time>; /** ours, unsatisfiable: the solve without and with the proof, and the check, inside the process */ proof: { off: number; on: number; check: number; bytes: number } | null }
export interface Summary { solver: string; sat: number; unsat: number; unknown: number; par2: number; /** ours by this one, where both answer: the geometric mean */ ratio: number | null; both: number; /** the geometric mean of the rates, by each solver's own clock, on the `rated` formulas where every solver tells its count and took at least a tenth of a second */ propagationsPerSecond: number | null; rated: number }
const mean = (xs: number[]): number | null => (xs.length === 0 ? null : Math.exp(xs.reduce((a, x) => a + Math.log(x), 0) / xs.length));
/** PAR-2: a formula not answered counts twice the time it had. */
export function summarize(rows: readonly Row[], solvers: readonly string[], limit: number): Summary[] {
  const rate = (t: Time): number | null => (t.propagations && t.own !== null && t.own >= 0.1 ? t.propagations / t.own : null), rated = rows.filter((r) => solvers.every((s) => rate(r.times[s]!) !== null));
  return solvers.map((solver) => {
    const mine = rows.map((r) => r.times[solver]!), count = (a: string): number => mine.filter((t) => t.answer === a).length;
    const both = rows.filter((r) => r.times.ours!.answer !== "unknown" && r.times[solver]!.answer !== "unknown");
    return {
      solver, sat: count("sat"), unsat: count("unsat"), unknown: count("unknown"), par2: mine.reduce((n, t) => n + (t.answer === "unknown" ? 2 * limit : t.seconds), 0) / mine.length,
      ratio: solver === "ours" ? null : mean(both.map((r) => r.times.ours!.seconds / r.times[solver]!.seconds)), both: both.length,
      propagationsPerSecond: mean(rated.map((r) => rate(r.times[solver]!)!)), rated: rated.length,
    };
  });
}
const said = (r: Run, what: string): number => Number(new RegExp(`^c ${what} seconds: ([\\d.e+-]+)`, "m").exec(r.output)?.[1] ?? NaN);
/** every answer to a question, whoever gave it and whenever; two that differ stop the report */
class Answers {
  private readonly all: { who: string; answer: string }[] = [];
  constructor(private readonly what: string, known: string | null) { this.add("the known answer", known ?? "unknown"); }
  add(who: string, answer: string): void {
    if (answer === "unknown") return;
    const other = this.all.find((x) => x.answer !== answer);
    if (other) throw new Error(`${this.what}: ${who}: "${answer}", and ${other.who}: "${other.answer}"; run scripts/sat/differential.ts or models.ts on it`);
    this.all.push({ who, answer });
  }
}
/** the run with the median time */
export const middle = (runs: readonly Run[]): Run => [...runs].sort((a, b) => a.seconds - b.seconds)[runs.length >> 1]!;
async function timed(p: External, clauses: number[][], variables: number, dir: string, seconds: number, answers: Answers): Promise<Time> {
  const runs: Run[] = [];
  do { const r = await solveWith(p, clauses, variables, dir, { seconds }); answers.add(p.name, r.answer); if (r.failed) throw new Error(r.failed); runs.push(r); } while (runs[0]!.seconds < 1 && runs.length < 5);
  const m = middle(runs);
  // one that was stopped is over the time, also if it had printed its answer
  return { answer: m.seconds > seconds ? "unknown" : m.answer, seconds: m.seconds, runs: runs.length, propagations: m.propagations, own: m.own };
}
export async function formulas(problems: Iterable<Problem>, solvers: External[], dir: string, seconds: number, log: (line: string) => void): Promise<Row[]> {
  const rows: Row[] = [];
  for (const p of problems) {
    const q = p.queries.at(-1)!, clauses = asOne(p, q), row: Row = { name: p.name, variables: p.variables, clauses: clauses.length, known: q.known, times: {}, proof: null }, answers = new Answers(p.name, q.known);
    for (const s of solvers) row.times[s.name] = await timed(s, clauses, p.variables, dir, seconds, answers);
    if (row.times.ours!.answer === "unsat") {
      const ours = solvers.find((s) => s.name === "ours")!, off = await solveWith(ours, clauses, p.variables, dir, { seconds }), on = await solveWith(ours, clauses, p.variables, dir, { seconds: 2 * seconds, proof: true });
      answers.add("ours", off.answer);
      answers.add("ours, with its proof", on.answer);
      for (const r of [off, on]) if (r.failed) throw new Error(r.failed);
      if (on.malformed !== null) throw new Error(`${p.name}: the proof of ours cannot be read: ${on.malformed}`);
      if (off.answer === "unsat" && on.answer === "unsat" && !off.cut && !on.cut) row.proof = { off: said(off, "solve"), on: said(on, "solve"), check: said(on, "check"), bytes: on.proofBytes };
    }
    rows.push(row);
    log(`${p.name}: ${Object.entries(row.times).map(([k, t]) => `${k} ${t.answer} ${t.seconds.toFixed(2)} s`).join(", ")}`);
  }
  return rows;
}

export interface Workload { name: string; depth: number; queries: number; /** shown by one of the solvers */ sat: number; clauses: number; /** of each solver, the queries that it answered in the time, and what it took for them and for the one that ended it */ solvers: Record<string, { answered: number; seconds: number }> }
/** the most conflicts of ours on a query of BMC, where nothing can stop it from outside */
const CONFLICTS = 200_000;
export async function unrolled(models: Iterable<{ name: string; bytes: Uint8Array }>, depth: number, most: number, ours: Subject, others: External[], scratch: string, seconds: number, log: (line: string) => void): Promise<{ models: Workload[]; left: { name: string; why: string }[] }> {
  const out: Workload[] = [], left: { name: string; why: string }[] = [];
  for (const file of models) {
    const list = properties(file.name, aiger(file.name, file.bytes).model);
    if (list.length === 0) left.push({ name: file.name, why: "nothing is bad in them" });
    for (const { name, model } of list) {
      if (model.ands.length / 2 > most) { left.push({ name, why: `more than ${most} ANDs` }); continue; }
      const p = bmc({ name, model, badAt: null }, depth), s = ours.newSolver(), w: Workload = { name, depth, queries: p.queries.length, sat: 0, clauses: p.clauses.length, solvers: {} };
      const answers = p.queries.map((q, i) => new Answers(`${name}, step ${i}`, q.known)), sat = new Set<number>();
      // each solver goes through the queries until its time is over
      const go = async (who: string, solve: (i: number, rest: number) => Promise<string> | string): Promise<void> => {
        const t = w.solvers[who] = { answered: 0, seconds: 0 };
        for (let i = 0; i < p.queries.length && t.seconds < seconds; i++) {
          const start = performance.now(), a = await solve(i, seconds - t.seconds);
          t.seconds += (performance.now() - start) / 1000;
          answers[i]!.add(who, a);
          if (a === "sat") sat.add(i);
          if (a !== "unknown" && t.seconds <= seconds) t.answered++;
        }
      };
      let done = 0;
      await go("ours", (i) => {
        if (i === 0) for (let v = 0; v < p.variables; v++) s.newVar();
        for (; done < p.queries[i]!.clauses; done++) s.addClause(p.clauses[done]!);
        return s.solve(p.queries[i]!.assumptions, { conflicts: CONFLICTS });
      });
      // the limits of the others are whole seconds
      let broke: string | null = null;
      for (const x of others) await go(x.name, async (i, rest) => { const r = await solveWith(x, asOne(p, p.queries[i]!), p.variables, scratch, { seconds: Math.max(1, Math.ceil(rest)) }); broke ??= r.failed; return r.answer; });
      if (broke) throw new Error(broke);
      w.sat = sat.size;
      out.push(w);
      log(`${name}: ${w.queries} queries, ${w.sat} sat; ${Object.entries(w.solvers).map(([k, t]) => `${k} ${t.answered} in ${t.seconds.toFixed(2)} s`).join(", ")}`);
    }
  }
  return { models: out, left };
}

export interface Report { format: 2; machine: { processor: string; processors: number; memoryGB: number; system: string; node: string; load: string }; seconds: number; solvers: string[]; incremental: boolean; summary: Summary[]; formulas: Row[]; models: Workload[]; /** the models that were not taken */ left: string[] }
const n = (x: number | null, digits = 2): string => (x === null || Number.isNaN(x) ? "-" : x.toFixed(digits));
export function table(r: Report): string {
  const out = ["# The speed of 0.3's solver", "", `${r.machine.processor}, ${r.machine.processors} processors, ${r.machine.memoryGB} GB, ${r.machine.system}, Node ${r.machine.node}; ${r.machine.load}. ${r.seconds} s for each run.`, ""];
  if (r.formulas.length > 0) {
    out.push("| solver | sat | unsat | unknown | PAR-2 (s) | ours / it | on | propagations / s (its clock) | on |", "|---|---|---|---|---|---|---|---|---|", ...r.summary.map((s) => `| ${s.solver} | ${s.sat} | ${s.unsat} | ${s.unknown} | ${n(s.par2)} | ${n(s.ratio)} | ${s.ratio === null ? "-" : s.both} | ${n(s.propagationsPerSecond, 0)} | ${s.rated} |`), "", "The rates are over the formulas where every solver of the table tells its propagations and took at least a tenth of a second, so all of them are of the same formulas.", "");
    out.push(`| formula | variables | clauses | answer | ${r.solvers.map((s) => `${s} (s)`).join(" | ")} | with proof / without | check (s) | proof (bytes) |`, `|---|---|---|---|${r.solvers.map(() => "---|").join("")}---|---|---|`);
    for (const f of r.formulas) out.push(`| ${f.name.replaceAll("|", "/")} | ${f.variables} | ${f.clauses} | ${Object.values(f.times).find((t) => t.answer !== "unknown")?.answer ?? "unknown"} | ${r.solvers.map((s) => (f.times[s]!.answer === "unknown" ? `over ${r.seconds}` : n(f.times[s]!.seconds))).join(" | ")} | ${f.proof ? n(f.proof.on / f.proof.off) : "-"} | ${n(f.proof?.check ?? null)} | ${f.proof?.bytes ?? "-"} |`);
    out.push("");
  }
  if (r.models.length > 0) {
    out.push(`BMC: ${r.incremental ? "all queries of a model on one solver of ours" : "ours takes no assumptions yet, so each query is a new solver"}, which stops at ${CONFLICTS} conflicts too; the others start again for each query, which overstates their time. Each solver has ${r.seconds} s for all queries of a model: times are to be compared only where the numbers of queries answered are the same.`, "", `| model | depth | queries | sat | clauses | ${r.solvers.map((s) => `${s}: answered | ${s} (s) |`).join(" ")}`, `|---|---|---|---|---|${r.solvers.map(() => "---|---|").join("")}`);
    for (const w of r.models) out.push(`| ${w.name} | ${w.depth} | ${w.queries} | ${w.sat} | ${w.clauses} | ${r.solvers.map((s) => `${w.solvers[s]!.answered} | ${n(w.solvers[s]!.seconds)} |`).join(" ")}`);
    out.push("");
  }
  if (r.left.length > 0) out.push(...r.left.map((l) => `Models ${l}.`), "");
  return out.join("\n");
}

/** the part of the processors that is busy, over two seconds in which this process waits */
async function busy(): Promise<number> {
  const sum = (): [number, number] => os.cpus().reduce(([idle, all], c) => [idle + c.times.idle, all + Object.values(c.times).reduce((a, b) => a + b, 0)], [0, 0]), [i, a] = sum();
  await new Promise((r) => setTimeout(r, 2000));
  const [j, b] = sum();
  return 1 - (j - i) / (b - a);
}
export const loadText = (before: number, after: number): string => `${Math.max(before, after) > 0.1 ? "**TAKEN UNDER LOAD, not to be compared**: " : ""}the processors were ${Math.round(100 * before)}% busy before the runs and ${Math.round(100 * after)}% after`;

/** what the report runs and measures: ours from the built package, and the load of the machine */
export interface Parts { program: () => External; subject: () => Promise<Subject>; busy: () => Promise<number> }
const PARTS: Parts = {
  program: built, busy,
  subject: async () => {
    const dist = (f: string): Promise<object> => import(pathToFileURL(fileURLToPath(new URL(`../../packages/vizlang/dist/sat/${f}`, import.meta.url))).href) as Promise<object>;
    return subjectOf({ ...await dist("solver.js"), ...await dist("prove.js") } as Parameters<typeof subjectOf>[0], "ours");
  },
};
/** Returns the exit code. */
export async function main(args: string[], print = console.log as (line: string) => void, log = console.error as (line: string) => void, { program, subject, busy } = PARTS): Promise<number> {
  const v = values(args, ["files", "set", "models", "depth", "ands", "cadical", "minisat", "seconds", "out", "part"], { apart: [["set", "files"]], needs: { depth: ["models"], ands: ["models"] } });
  const asked = v.files !== undefined || v.set !== undefined || v.models === undefined;
  if (v.part && !asked) throw new Error("--part is for the formulas, and none are asked for: --files or --set");
  const seconds = whole(v, "seconds", 300, 1, MOST_SECONDS), depth = whole(v, "depth", 10), ands = whole(v, "ands", 20_000), solvers = [program(), ...(v.minisat ? [minisat(v.minisat)] : []), ...(v.cadical ? [cadical(v.cadical)] : [])];
  if (v.set !== undefined && !Object.hasOwn(SETS, v.set)) throw new Error(`--set is one of ${Object.keys(SETS).join(", ")}`);
  const before = await busy();
  log(loadText(before, before));
  return inScratch(async (dir) => {
    const all = v.files ? files(v.files) : SETS[v.set ?? "baseline"]!();
    const rows = asked ? await formulas(v.part ? part(all, v.part) : all, solvers, dir, seconds, log) : [];
    const work = v.models ? await unrolled(modelFiles(v.models), depth, ands, await subject(), solvers.slice(1), dir, seconds, log) : { models: [], left: [] };
    const cpus = os.cpus(), after = await busy(), load = loadText(before, after);
    const report: Report = { format: 2, machine: { processor: cpus[0]!.model.trim(), processors: cpus.length, memoryGB: Math.round(os.totalmem() / 2 ** 30), system: `${os.type()} ${os.release()}`, node: process.version, load }, seconds, solvers: solvers.map((s) => s.name), incremental: mine.incremental, summary: rows.length > 0 ? summarize(rows, solvers.map((s) => s.name), seconds) : [], formulas: rows, models: work.models, left: leftOut(work.left) };
    if (v.out) { fs.writeFileSync(`${v.out}.json`, `${JSON.stringify(report, null, 1)}\n`); fs.writeFileSync(`${v.out}.md`, table(report)); } else print(table(report));
    const none = (answered: (who: string) => boolean): string | undefined => solvers.map((s) => s.name).find((who) => !answered(who));
    const formulasBy = none((who) => rows.some((r) => r.times[who]!.answer !== "unknown")), modelsBy = none((who) => work.models.some((w) => w.solvers[who]!.answered > 0));
    const nothing = asked && rows.length === 0 ? "no formula was run" : v.models !== undefined && work.models.length === 0 ? "no model was run"
      : asked && formulasBy ? `${formulasBy} answered no formula in the time` : v.models !== undefined && modelsBy ? `${modelsBy} answered no query of the models in the time` : null;
    if (nothing) print(`FAILED: the report shows nothing: ${nothing}${work.left.length ? `; ${leftOut(work.left).join("; ")}` : ""}`);
    return nothing ? 1 : 0;
  });
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
