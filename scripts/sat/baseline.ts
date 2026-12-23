// The speed report of 0.3's solver (docs/design/0.3-m0-solver.md, 6.4): reported, never a gate. `npm run build` first: ours
// runs as the package ships it.
//   tsx scripts/sat/baseline.ts [--files DIR] [--set gate|smoke|baseline] [--models DIR [--depth N] [--ands N]]
//     --cadical COMMAND --minisat COMMAND    the other solvers, built from their pinned commits
//     --seconds N    the time for each run (300)
//     --part K/N     only the problems K, K + N, ...
//     --out FILE     writes FILE.json and FILE.md; without it the table is printed
// Start it when the machine has nothing else to do. It measures the load for two seconds before the first run and after the
// last, and the report says so: with more than a tenth of the processors busy, its figures are marked as taken under load.
// Formulas: each solver's time for the whole process, of 5 runs the median if the first takes under a second.
// Models (AIGER files): BMC to a depth, all queries on one solver of ours, and each query as a file to the others.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { parseAiger } from "../../packages/vizlang/src/aig/aiger.js";
import { files, part } from "./differential.js";
import { bmc, SETS } from "./families.js";
import { modelFiles, oneBad } from "./models.js";
import { asOne, type Problem } from "./problem.js";
import { built, cadical, inScratch, minisat, ours as mine, solveWith, subjectOf, type External, type Run } from "./solvers.js";

export interface Time { answer: string; seconds: number; runs: number; propagations: number | null; /** by its own clock */ own: number | null }
export interface Row { name: string; variables: number; clauses: number; known: string | null; times: Record<string, Time>; /** ours, unsatisfiable: the solve without and with the proof, and the check, inside the process */ proof: { off: number; on: number; check: number; bytes: number } | null }
export interface Summary { solver: string; sat: number; unsat: number; unknown: number; par2: number; /** ours by this one, where both answer: the geometric mean */ ratio: number | null; both: number; /** the geometric mean of the rates, by each solver's own clock, where that is at least a tenth of a second */ propagationsPerSecond: number | null }
const mean = (xs: number[]): number | null => (xs.length === 0 ? null : Math.exp(xs.reduce((a, x) => a + Math.log(x), 0) / xs.length));
/** PAR-2: a formula not answered counts twice the time it had. */
export function summarize(rows: readonly Row[], solvers: readonly string[], limit: number): Summary[] {
  return solvers.map((solver) => {
    const mine = rows.map((r) => r.times[solver]!), count = (a: string): number => mine.filter((t) => t.answer === a).length;
    const both = rows.filter((r) => r.times.ours!.answer !== "unknown" && r.times[solver]!.answer !== "unknown");
    return {
      solver, sat: count("sat"), unsat: count("unsat"), unknown: count("unknown"), par2: mine.reduce((n, t) => n + (t.answer === "unknown" ? 2 * limit : t.seconds), 0) / mine.length,
      ratio: solver === "ours" ? null : mean(both.map((r) => r.times.ours!.seconds / r.times[solver]!.seconds)), both: both.length,
      propagationsPerSecond: mean(mine.flatMap((t) => (t.propagations && t.own !== null && t.own >= 0.1 ? [t.propagations / t.own] : []))),
    };
  });
}
const said = (r: Run, what: string): number => Number(new RegExp(`^c ${what} seconds: ([\\d.e+-]+)`, "m").exec(r.output)?.[1] ?? NaN);
async function timed(p: External, clauses: number[][], variables: number, dir: string, seconds: number): Promise<Time> {
  const runs = [await solveWith(p, clauses, variables, dir, { seconds })];
  while (runs[0]!.seconds < 1 && runs.length < 5) runs.push(await solveWith(p, clauses, variables, dir, { seconds }));
  const middle = [...runs].sort((a, b) => a.seconds - b.seconds)[runs.length >> 1]!;
  return { answer: runs[0]!.answer, seconds: middle.seconds, runs: runs.length, propagations: middle.propagations, own: middle.own };
}
export async function formulas(problems: Iterable<Problem>, solvers: External[], dir: string, seconds: number, log: (line: string) => void): Promise<Row[]> {
  const rows: Row[] = [];
  for (const p of problems) {
    const q = p.queries.at(-1)!, clauses = asOne(p, q), row: Row = { name: p.name, variables: p.variables, clauses: clauses.length, known: q.known, times: {}, proof: null };
    for (const s of solvers) row.times[s.name] = await timed(s, clauses, p.variables, dir, seconds);
    const answers = new Set([...Object.values(row.times).map((t) => t.answer), ...(q.known ? [q.known] : [])].filter((a) => a !== "unknown"));
    if (answers.size > 1) throw new Error(`${p.name}: the solvers disagree; run scripts/sat/differential.ts on it`); // no speed is reported of a wrong answer
    if (row.times.ours!.answer === "unsat") {
      const ours = solvers.find((s) => s.name === "ours")!, off = await solveWith(ours, clauses, p.variables, dir, { seconds }), on = await solveWith(ours, clauses, p.variables, dir, { seconds: 2 * seconds, proof: true });
      if (off.answer === "unsat" && on.answer === "unsat") row.proof = { off: said(off, "solve"), on: said(on, "solve"), check: said(on, "check"), bytes: on.proofBytes };
    }
    rows.push(row);
    log(`${p.name}: ${Object.entries(row.times).map(([k, t]) => `${k} ${t.answer} ${t.seconds.toFixed(2)} s`).join(", ")}`);
  }
  return rows;
}

export interface Workload { name: string; depth: number; queries: number; sat: number; unknown: number; clauses: number; ours: number; others: Record<string, number> }
async function unrolled(dir: string, depth: number, most: number, others: External[], scratch: string, seconds: number, log: (line: string) => void): Promise<Workload[]> {
  const dist = (f: string): Promise<unknown> => import(pathToFileURL(fileURLToPath(new URL(`../../packages/vizlang/dist/sat/${f}`, import.meta.url))).href);
  const ours = subjectOf({ ...(await dist("solver.js") as object), ...(await dist("prove.js") as object) } as Parameters<typeof subjectOf>[0], "ours"), out: Workload[] = [];
  for (const { name, bytes } of modelFiles(dir)) {
    const m = oneBad(parseAiger(bytes).model);
    if (!m || m.ands.length / 2 > most) continue;
    const p = bmc({ name, model: m, badAt: null }, depth), s = ours.newSolver(), w: Workload = { name, depth, queries: 0, sat: 0, unknown: 0, clauses: p.clauses.length, ours: 0, others: {} };
    const answers: string[] = [], start = performance.now();
    let done = 0;
    for (let v = 0; v < p.variables; v++) s.newVar();
    for (const q of p.queries) {
      for (; done < q.clauses; done++) s.addClause(p.clauses[done]!);
      const a = s.solve(q.assumptions, { conflicts: 200_000 });
      answers.push(a); w.queries++; if (a === "sat") w.sat++; if (a === "unknown") w.unknown++;
      if ((performance.now() - start) / 1000 > seconds) break;
    }
    w.ours = (performance.now() - start) / 1000;
    for (const x of others) {
      w.others[x.name] = 0;
      for (const [i, q] of p.queries.slice(0, answers.length).entries()) {
        const r = await solveWith(x, asOne(p, q), p.variables, scratch, { seconds });
        w.others[x.name]! += r.seconds;
        if (r.answer !== "unknown" && answers[i] !== "unknown" && r.answer !== answers[i]) throw new Error(`${name}, step ${i}: "${answers[i]}", and ${x.name} says "${r.answer}"`);
      }
    }
    out.push(w);
    log(`${name}: ${w.queries} queries, ${w.sat} sat, ours ${w.ours.toFixed(2)} s${Object.entries(w.others).map(([k, t]) => `, ${k} ${t.toFixed(2)} s`).join("")}`);
  }
  return out;
}

export interface Report { format: 1; machine: { processor: string; processors: number; memoryGB: number; system: string; node: string; load: string }; seconds: number; solvers: string[]; incremental: boolean; summary: Summary[]; formulas: Row[]; models: Workload[] }
const n = (x: number | null, digits = 2): string => (x === null || Number.isNaN(x) ? "-" : x.toFixed(digits));
export function table(r: Report): string {
  const out = ["# The speed of 0.3's solver", "", `${r.machine.processor}, ${r.machine.processors} processors, ${r.machine.memoryGB} GB, ${r.machine.system}, Node ${r.machine.node}; ${r.machine.load}. ${r.seconds} s for each run.`, ""];
  if (r.formulas.length > 0) {
    out.push("| solver | sat | unsat | unknown | PAR-2 (s) | ours / it | on | propagations / s (its clock) |", "|---|---|---|---|---|---|---|---|", ...r.summary.map((s) => `| ${s.solver} | ${s.sat} | ${s.unsat} | ${s.unknown} | ${n(s.par2)} | ${n(s.ratio)} | ${s.ratio === null ? "-" : s.both} | ${n(s.propagationsPerSecond, 0)} |`), "");
    out.push(`| formula | variables | clauses | answer | ${r.solvers.map((s) => `${s} (s)`).join(" | ")} | with proof / without | check (s) | proof (bytes) |`, `|---|---|---|---|${r.solvers.map(() => "---|").join("")}---|---|---|`);
    for (const f of r.formulas) out.push(`| ${f.name.replaceAll("|", "/")} | ${f.variables} | ${f.clauses} | ${Object.values(f.times).find((t) => t.answer !== "unknown")?.answer ?? "unknown"} | ${r.solvers.map((s) => (f.times[s]!.answer === "unknown" ? `over ${r.seconds}` : n(f.times[s]!.seconds))).join(" | ")} | ${f.proof ? n(f.proof.on / f.proof.off) : "-"} | ${n(f.proof?.check ?? null)} | ${f.proof?.bytes ?? "-"} |`);
    out.push("");
  }
  if (r.models.length > 0) {
    const others = Object.keys(r.models[0]!.others);
    out.push(`BMC: ${r.incremental ? "all queries of a model on one solver of ours" : "ours takes no assumptions yet, so each query is a new solver"}; the others start again for each query, which overstates their time.`, "", `| model | depth | queries | sat | unknown | clauses | ours (s) | ${others.map((o) => `${o} (s) |`).join(" ")}`, `|---|---|---|---|---|---|---|${others.map(() => "---|").join("")}`);
    for (const w of r.models) out.push(`| ${w.name} | ${w.depth} | ${w.queries} | ${w.sat} | ${w.unknown} | ${w.clauses} | ${n(w.ours)} | ${others.map((o) => `${n(w.others[o]!)} |`).join(" ")}`);
    out.push("");
  }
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

async function main(): Promise<void> {
  const { values: v } = parseArgs({ options: Object.fromEntries(["files", "set", "models", "depth", "ands", "cadical", "minisat", "seconds", "out", "part"].map((k) => [k, { type: "string" as const }])) }) as { values: Record<string, string | undefined> };
  const seconds = Number(v.seconds ?? 300), solvers = [built(), ...(v.minisat ? [minisat(v.minisat)] : []), ...(v.cadical ? [cadical(v.cadical)] : [])], log = (line: string): void => console.error(line);
  if (!(seconds > 0)) throw new Error("--seconds takes a number");
  const before = await busy();
  log(loadText(before, before));
  await inScratch(async (dir) => {
    const all = v.files ? files(v.files) : SETS[v.set ?? "baseline"]!(), rows = v.files || v.set || !v.models ? await formulas(v.part ? part(all, v.part) : all, solvers, dir, seconds, log) : [], work = v.models ? await unrolled(v.models, Number(v.depth ?? 10), Number(v.ands ?? 20_000), solvers.slice(1), dir, seconds, log) : [];
    const cpus = os.cpus(), after = await busy(), load = loadText(before, after);
    const report: Report = { format: 1, machine: { processor: cpus[0]!.model.trim(), processors: cpus.length, memoryGB: Math.round(os.totalmem() / 2 ** 30), system: `${os.type()} ${os.release()}`, node: process.version, load }, seconds, solvers: solvers.map((s) => s.name), incremental: mine.incremental, summary: rows.length > 0 ? summarize(rows, solvers.map((s) => s.name), seconds) : [], formulas: rows, models: work };
    if (v.out) { fs.writeFileSync(`${v.out}.json`, `${JSON.stringify(report, null, 1)}\n`); fs.writeFileSync(`${v.out}.md`, table(report)); } else console.log(table(report));
  });
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
