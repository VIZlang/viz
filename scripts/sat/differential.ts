// The differential check of 0.3's solver (docs/design/0.3-m0-solver.md, 6.2): the solver on generated problems and on files,
// against known answers, the checker of its proofs, and, when they are given, another solver and a verified checker.
//   tsx scripts/sat/differential.ts [--set gate|smoke|baseline] [--files DIR]
//     --cadical COMMAND, --minisat COMMAND    other solvers, built from their pinned commits (bench/sat/README.md)
//                          (a command is words, or a JSON array of them if one has a space)
//     --verified COMMAND   a verified LRAT checker with the arguments of cake_lpr; --edits N: with N edits of each proof
//     --solver MODULE      another module with CdclSolver and solveWithProof in place of src/sat
//     --part K/N          only the problems K, K + N, ... of the set or the folder
//     --conflicts N, --propagations N    the most work on a query (files: 200000 and 300000000 if not given); past it the
//                          answer is "unknown". A formula can need a million propagations for a conflict
//     --seconds N          the time of the other solver for a query (300)
//     --out DIR            where the findings are written (sat-findings)
//     --replay FILE        one problem: query.icnf of a finding, or a DIMACS file
// It ends with 1 if there is a finding. Each finding is a folder with the problem as it was, the smallest one that still
// shows it, the failing query as a DIMACS file, and finding.json with what was seen and how to run it again.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { examine, noCounts, reducible, type Counts, type Finding, type Options } from "./check.js";
import { SETS } from "./families.js";
import { queryFile, readProblem, writeProblem, type Problem } from "./problem.js";
import { reduce } from "./reduce.js";
import { cadical, inScratch, minisat, ours, subjectOf, words, works, type Subject } from "./solvers.js";
import { instances } from "./instances.js";

export interface Report { counts: Counts; findings: { name: string; finding: Finding; folder: string }[] }
/** Problems are taken one by one, so that large files are not all in memory. After `reductions` findings the others are
 *  written as they are. */
export async function differential(problems: Iterable<Problem>, s: Subject, out: string, o: Options, { reductions = 5, tests = 20_000, extra = "", each = (_line: string): void => {}, log = console.log as (line: string) => void } = {}): Promise<Report> {
  const counts = noCounts(), findings: Report["findings"] = [], running = path.join(out, "running.icnf");
  await inScratch(async (dir) => {
    o = { ...o, dir };
    if (o.verified) await works(o.verified, dir);
    for (const p of problems) {
      // a solver that never ends leaves the problem here
      fs.mkdirSync(out, { recursive: true });
      fs.writeFileSync(running, writeProblem(p));
      const start = performance.now(), unknown = counts.unknown, unproved = counts.unproved, finding = await examine(p, s, o, counts);
      each(`${p.name}: ${finding ? finding.kind : counts.unknown > unknown ? "unknown" : counts.unproved > unproved ? "not all proved" : "right"}, ${((performance.now() - start) / 1000).toFixed(1)} s`);
      if (!finding) continue;
      const small = reducible(finding.kind) && findings.length < reductions ? await reduce(p, finding.query, async (x) => (await examine(x, s, o))?.kind === finding.kind, tests) : null;
      const shown = small?.problem ?? p, now = small ? (await examine(shown, s, o))! : finding;
      const folder = path.join(out, `${findings.length + 1}-${finding.kind.replace(" ", "-")}`), sizes = (x: Problem): object => ({ variables: x.variables, clauses: x.clauses.length, queries: x.queries.length });
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, "original.icnf"), writeProblem(p));
      fs.writeFileSync(path.join(folder, "query.icnf"), writeProblem(shown));
      fs.writeFileSync(path.join(folder, "query.cnf"), queryFile(shown, shown.queries[now.query]!));
      fs.writeFileSync(path.join(folder, "finding.json"), `${JSON.stringify({
        format: 1, problem: p.name, solver: s.name, assumptions: s.incremental ? "given to the solver" : "given as clauses to a new solver", references: (o.references ?? []).map((r) => r.name), kind: finding.kind, first: { query: finding.query, detail: finding.detail, ...sizes(p) },
        reduced: small && { query: now.query, detail: now.detail, ...sizes(shown), tests: small.tests, least: small.least }, again: `npx tsx scripts/sat/differential.ts --replay query.icnf${extra}`,
      }, null, 2)}\n`);
      findings.push({ name: p.name, finding, folder });
      log(`FINDING ${finding.kind}: ${p.name}, query ${finding.query + 1}: ${finding.detail}; ${small ? `reduced to ${shown.clauses.length} clauses and ${shown.queries.length} queries` : "not reduced"}: ${folder}`);
    }
    fs.rmSync(running, { force: true });
  });
  return { counts, findings };
}

/** every n-th problem, from the k-th on */
export function* part(problems: Iterable<Problem>, which: string): Iterable<Problem> {
  const [, k, n] = /^([1-9]\d*)\/([1-9]\d*)$/.exec(which)?.map(Number) ?? [];
  if (!k || !n || k > n) throw new Error("--part is K/N, with K up to N");
  let i = 0;
  for (const p of problems) if (i++ % n === k - 1) yield p;
}

/** The formulas of a folder: .cnf, .icnf, and .cnf.xz read through the system's xz; with the answers of the pinned list. */
export function* files(dir: string): Iterable<Problem> {
  const list = new Map(instances().map((x) => [x.hash, x]));
  for (const f of fs.readdirSync(dir).filter((x) => /\.(i?cnf|cnf\.xz)$/.test(x)).sort()) {
    const at = path.join(dir, f), hash = f.replace(/\..*/, ""), entry = list.get(hash);
    const bytes = f.endsWith(".xz") ? execFileSync("xz", ["-dc"], { input: fs.readFileSync(at), maxBuffer: 2 ** 30 }) : fs.readFileSync(at), p = readProblem(bytes, entry ? `${entry.family}, ${entry.name} (${hash})` : f);
    if (entry && entry.answer !== "unknown") for (const q of p.queries) q.known = entry.answer;
    yield p;
  }
}

async function main(): Promise<void> {
  const { values: v } = parseArgs({ options: Object.fromEntries(["set", "files", "cadical", "minisat", "verified", "edits", "solver", "conflicts", "propagations", "seconds", "out", "replay", "part"].map((k) => [k, { type: "string" as const }])) });
  const number = (k: string, otherwise?: number): number | undefined => { if (v[k] === undefined) return otherwise; const n = Number(v[k]); if (!Number.isInteger(n) || n < 0) throw new Error(`--${k} takes a whole number`); return n; };
  if (v.set !== undefined && !Object.hasOwn(SETS, v.set as string)) throw new Error(`--set is one of ${Object.keys(SETS).join(", ")}`);
  const s = v.solver ? subjectOf((await import(pathToFileURL(path.resolve(v.solver as string)).href)) as Parameters<typeof subjectOf>[0], v.solver as string) : ours;
  const conflicts = number("conflicts", v.files ? 200_000 : undefined), propagations = number("propagations", v.files ? 300_000_000 : undefined);
  const o: Options = { ...(conflicts === undefined && propagations === undefined ? {} : { budget: { ...(conflicts === undefined ? {} : { conflicts }), ...(propagations === undefined ? {} : { propagations }) } }), seconds: number("seconds", 300)!, edits: number("edits", 0)!, references: [...(v.cadical ? [cadical(v.cadical as string)] : []), ...(v.minisat ? [minisat(v.minisat as string)] : [])], verified: v.verified ? { command: words(v.verified as string) } : null };
  const out = path.resolve((v.out as string | undefined) ?? "sat-findings");
  const problems: Iterable<Problem> = v.replay ? [readProblem(fs.readFileSync(v.replay as string), path.basename(v.replay as string))] : v.files ? files(v.files as string) : SETS[(v.set as string | undefined) ?? "smoke"]!();
  const extra = ["solver", "cadical", "minisat", "verified", "edits", "conflicts", "propagations", "seconds"].filter((k) => v[k] !== undefined).map((k) => ` --${k} ${JSON.stringify(v[k])}`).join(""), start = performance.now();
  const { counts: c, findings } = await differential(v.part ? part(problems, v.part as string) : problems, s, v.replay ? path.join(out, "replay") : out, o, { extra, each: (line) => console.error(line) });
  console.log(JSON.stringify(c));
  console.log(`${c.problems} problems, ${c.queries} queries in ${((performance.now() - start) / 1000).toFixed(1)} s${s.incremental ? "" : " (each query a new solver: this one takes no assumptions)"}: ${c.sat} sat with a model, ${c.unsat} unsat, ${c.proofs} of them with a proof and ${c.unproved} not proved again in the budget, ${c.unknown} unknown; ${o.references!.length ? `${c.compared} answers compared with ${o.references!.map((r) => r.name).join(" and ")}, ${c.referenceUnknown} not given in time, ${c.referenceProofs} of their proofs accepted` : "no other solver"}; ${o.verified ? `${c.verified} proofs and ${c.edited} edits to the verified checker` : "no verified checker: our checker has no second opinion here"}; ${findings.length} findings`);
  if (findings.length > 0) process.exitCode = 1;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
