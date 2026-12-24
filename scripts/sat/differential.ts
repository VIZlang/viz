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
//     --replay FILE        one problem: an .icnf file of a finding, or a DIMACS file
// It ends with 1 if there is a finding, and if the run does not show what it was asked to: no problem, or one without a query; no
// answer of ours with evidence that was accepted or that was compared with another; nothing compared with a solver, or given to
// the verified checker, that was named. An option that the run would not use is refused. Each finding is a folder of its own, also when runs share DIR. It is written as soon as it is seen: original.icnf,
// the problem as it was; query.cnf, the failing query; finding.json, what was seen and how to run it again. The reduction then
// adds reduced.icnf and reduced.cnf, a problem from which nothing more can go, and how it ended, whatever that was.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { examine, noCounts, reducible, shownNothing, type Counts, type Finding, type Options } from "./check.js";
import { SETS } from "./families.js";
import { queryFile, readProblem, writeProblem, type Problem } from "./problem.js";
import { reduce } from "./reduce.js";
import { differs, instances, type Pinned } from "./instances.js";
import { MOST_SECONDS, values, whole } from "./options.js";
import { cadical, inScratch, minisat, ours, subjectOf, words, works, type Subject } from "./solvers.js";

/** the commands of the findings are run from here */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export interface Report { counts: Counts; findings: { name: string; finding: Finding; folder: string }[] }

/** Makes a file or a folder that was not there, the first one free of NAME(1), NAME(2), ...: runs may share the folder. */
function fresh(name: (n: number) => string, make: (at: string) => void): string {
  for (let n = 1; ; n++) try { make(name(n)); return name(n); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
}
/** Writes the whole file or leaves the one that was there. */
function write(at: string, text: string | Uint8Array): void {
  fs.writeFileSync(`${at}.new`, text);
  fs.renameSync(`${at}.new`, at);
}
/** the words of the command that examines a file in the same way, from the root of the repository wherever this runs: the solver,
 *  the others, and every limit */
function command(file: string, s: Subject, o: Options): string[] {
  const at = (f: string): string => path.relative(ROOT, path.resolve(f)).replaceAll("\\", "/"), out = ["npx", "tsx", "scripts/sat/differential.ts", "--replay", at(file)], add = (k: string, x: string | number | undefined): void => { if (x !== undefined) out.push(`--${k}`, String(x)); };
  add("solver", s.module && at(s.module));
  for (const r of o.references ?? []) add(r.name.toLowerCase(), JSON.stringify(r.command));
  if (o.references?.length) add("seconds", o.seconds);
  if (o.verified) { add("verified", JSON.stringify(o.verified.command)); add("edits", o.edits); }
  add("conflicts", o.budget?.conflicts);
  add("propagations", o.budget?.propagations);
  return out;
}
/** for a POSIX shell */
const quoted = (list: string[]): string => list.map((w) => (/^[\w./:=@-]+$/.test(w) ? w : `'${w.replaceAll("'", "'\\''")}'`)).join(" ");
const sizes = (p: Problem): object => ({ variables: p.variables, clauses: p.clauses.length, queries: p.queries.length });

/** Writes the finding, whole and as it was seen, before anything else is tried; then reduces it, if `tests` is not 0. What the
 *  reduction finds is added, and whatever happens in it is told in the finding. */
async function keep(p: Problem, finding: Finding, s: Subject, out: string, o: Options, tests: number, log: (line: string) => void): Promise<string> {
  log(`FINDING ${finding.kind}: ${p.name}, query ${finding.query + 1}: ${finding.detail}`);
  const folder = fresh((n) => path.join(out, `${n}-${finding.kind.replace(" ", "-")}`), (at) => fs.mkdirSync(at)), file = (f: string): string => path.join(folder, f);
  const files = (name: string, query: string, x: Problem, at: number): void => {
    write(file(name), writeProblem(x));
    const q = x.queries[at];
    if (q) write(file(query), queryFile(x, q));
  };
  const again = (f: string): object => { const c = command(file(f), s, o); return { again: quoted(c), arguments: c }; };
  const record = {
    format: 3, from: "the root of the repository", problem: p.name, solver: s.name, assumptions: s.incremental ? "given to the solver" : "given as clauses to a new solver", references: (o.references ?? []).map((r) => r.name), kind: finding.kind,
    seen: { query: finding.query, detail: finding.detail, ...sizes(p), ...again("original.icnf") }, reduction: "not ended", reduced: null as object | null,
  };
  const save = (reduction: string, reduced: object | null = null): void => write(file("finding.json"), `${JSON.stringify({ ...record, reduction, reduced }, null, 2)}\n`);
  files("original.icnf", "query.cnf", p, finding.query);
  save(record.reduction);
  log(`  written to ${folder}`);
  if (tests === 0 || !reducible(finding.kind)) { save(tests === 0 ? "none: enough others were reduced" : finding.kind === "known" ? "none: the known answer is that of the whole problem" : "none: a smaller problem would not show it"); return folder; }

  let small: { problem: Problem; finding: Finding } | null = null, done = 0, end: string;
  try {
    const least = await reduce(p, finding.query, async (x) => {
      done++;
      const f = await examine(x, s, o);
      if (f?.kind !== finding.kind) return false;
      small = { problem: x, finding: f };
      return true;
    }, tests);
    if (!small) end = "none: it was not seen again when the problem was examined once more";
    else {
      const f = await examine((small as { problem: Problem }).problem, s, o);
      end = `${least ? "nothing more can go" : `stopped after ${done} tests`}${f?.kind === finding.kind ? "" : `; examined once more, it shows ${f ? `another finding, ${f.kind}` : "nothing"}`}`;
    }
  } catch (e) { end = `stopped by an exception: ${e instanceof Error ? e.message : String(e)}`; }
  const r = small as { problem: Problem; finding: Finding } | null;
  if (r) files("reduced.icnf", "reduced.cnf", r.problem, r.finding.query);
  save(end, r && { query: r.finding.query, detail: r.finding.detail, ...sizes(r.problem), tests: done, ...again("reduced.icnf") });
  log(`  the reduction: ${r ? `${r.problem.clauses.length} clauses and ${r.problem.queries.length} queries; ` : ""}${end}`);
  return folder;
}

/** Problems are taken one by one, so that large files are not all in memory. The first `reductions` findings are reduced. */
export async function differential(problems: Iterable<Problem>, s: Subject, out: string, o: Options, { reductions = 5, tests = 20_000, each = (_line: string): void => {}, log = console.log as (line: string) => void } = {}): Promise<Report> {
  const counts = noCounts(), findings: Report["findings"] = [];
  fs.mkdirSync(out, { recursive: true });
  await inScratch(async (dir) => {
    o = { ...o, dir, verified: o.verified ? await works(o.verified, dir) : null };
    // a solver that never ends, or a program that fails, leaves the problem here
    let running: string | null = null;
    const source = problems[Symbol.iterator]();
    for (;;) {
      let next: IteratorResult<Problem>;
      // where the next problem cannot be read, the one before it is not the one that is running
      try { next = source.next(); } catch (e) { if (running) fs.rmSync(running, { force: true }); throw e; }
      if (next.done) break;
      const p = next.value, text = writeProblem(p);
      if (running) fs.writeFileSync(running, text); else running = fresh((n) => path.join(out, `running-${n}.icnf`), (at) => fs.writeFileSync(at, text, { flag: "wx" }));
      const start = performance.now(), unknown = counts.unknown, unproved = counts.unproved, finding = await examine(p, s, o, counts);
      if (p.queries.length === 0) log(`${p.name}: it has no query`);
      each(`${p.name}: ${finding ? finding.kind : p.queries.length === 0 ? "nothing asked" : counts.unknown > unknown ? "unknown" : counts.unproved > unproved ? "not all proved" : "right"}, ${((performance.now() - start) / 1000).toFixed(1)} s`);
      if (finding) findings.push({ name: p.name, finding, folder: await keep(p, finding, s, out, o, findings.length < reductions ? tests : 0, log) });
    }
    if (running) fs.rmSync(running, { force: true });
  });
  return { counts, findings };
}
/** what a run saw, for people */
export function told(c: Counts, o: Options): string {
  const others = (o.references ?? []).map((r) => r.name);
  return `${c.queries} queries: ${c.sat} sat with a model, ${c.unsat} unsat, ${c.proofs} of them with a proof and ${c.unproved} not proved again in the budget, ${c.unknown} unknown; ${c.shown} with evidence or compared with another; ${others.length ? `${c.compared} answers compared with ${others.join(" and ")}, ${c.comparedOthers} of their answers with a known one or with each other, ${c.referenceUnknown} not given in time, ${c.referenceProofs} of their proofs accepted` : "no other solver"}; ${o.verified ? `${c.verified} proofs and ${c.edited} edits to the verified checker, ${c.unwritten} edits (${c.unwrittenAccepted} that ours accepts) that no file can hold` : "no verified checker: our checker has no second opinion here"}`;
}

/** every n-th problem, from the k-th on */
export function* part(problems: Iterable<Problem>, which: string): Iterable<Problem> {
  const [, k, n] = /^([1-9]\d*)\/([1-9]\d*)$/.exec(which)?.map(Number) ?? [];
  if (!k || !n || k > n) throw new Error("--part is K/N, with K up to N");
  let i = 0;
  for (const p of problems) if (i++ % n === k - 1) yield p;
}

/** The bytes of a file, and the pinned file that they are, if any. One that is named as a pinned file, by hash or by name, and is
 *  not that file is refused. */
function pinnedAs(file: string, pinned: readonly Pinned[]): { bytes: Buffer; entry: Pinned | undefined } {
  const f = path.basename(file), bytes = fs.readFileSync(file), entry = pinned.find((x) => differs(bytes, x) === null), stem = (x: string): string => x.replace(/\.(i?cnf|cnf\.xz)$/, "");
  const named = pinned.filter((x) => stem(f) === x.hash || stem(f) === stem(x.name));
  if (named.length > 0 && !named.some((x) => x === entry)) throw new Error(`${f} has the name of a pinned file, ${named[0]!.file}, and is not that file: ${differs(bytes, named[0]!)}`);
  return { bytes, entry };
}
/** A formula or a problem: .cnf, .icnf, or .cnf.xz, which `unpack`, the system's xz, turns into the first. One of the pinned files,
 *  whatever its name, gets its published name and answer. */
export function open(file: string, pinned: readonly Pinned[] = instances(), unpack: readonly string[] = ["xz", "-dc"]): Problem {
  const { bytes, entry } = pinnedAs(file, pinned), f = path.basename(file);
  let plain: Uint8Array = bytes;
  if (f.endsWith(".xz")) try { plain = execFileSync(unpack[0]!, unpack.slice(1), { input: bytes, maxBuffer: 2 ** 30, stdio: "pipe" }); } catch (e) { throw new Error(`${f} cannot be unpacked: ${(e as Error).message}`); }
  const p = readProblem(plain, entry ? `${entry.family}, ${entry.name} (${entry.hash})` : f);
  if (entry && entry.answer !== "unknown") for (const q of p.queries) q.known = entry.answer;
  return p;
}
/** The formulas of a folder. The names are compared with the pinned list before any is read. */
export function* files(dir: string, pinned: readonly Pinned[] = instances(), unpack?: readonly string[]): Iterable<Problem> {
  const names = fs.readdirSync(dir).filter((x) => /\.(i?cnf|cnf\.xz)$/.test(x)).sort().map((f) => path.join(dir, f));
  for (const f of names) pinnedAs(f, pinned);
  for (const f of names) yield open(f, pinned, unpack);
}

/** Returns the exit code. */
export async function main(args: string[], log = console.log as (line: string) => void, each = console.error as (line: string) => void): Promise<number> {
  const v = values(args, ["set", "files", "cadical", "minisat", "verified", "edits", "solver", "conflicts", "propagations", "seconds", "out", "replay", "part"],
    { apart: [["set", "files", "replay"]], needs: { edits: ["verified"], seconds: ["cadical", "minisat"] } });
  if (v.set !== undefined && !Object.hasOwn(SETS, v.set)) throw new Error(`--set is one of ${Object.keys(SETS).join(", ")}`);
  const s: Subject = v.solver ? { ...subjectOf((await import(pathToFileURL(path.resolve(v.solver)).href)) as Parameters<typeof subjectOf>[0], v.solver), module: path.resolve(v.solver) } : ours;
  const conflicts = whole(v, "conflicts", v.files ? 200_000 : undefined), propagations = whole(v, "propagations", v.files ? 300_000_000 : undefined);
  const o: Options = { budget: { ...(conflicts === undefined ? {} : { conflicts }), ...(propagations === undefined ? {} : { propagations }) }, seconds: whole(v, "seconds", 300, 1, MOST_SECONDS), edits: whole(v, "edits", 0), references: [...(v.cadical ? [cadical(v.cadical)] : []), ...(v.minisat ? [minisat(v.minisat)] : [])], verified: v.verified ? { command: words(v.verified) } : null };
  const out = path.resolve(v.out ?? "sat-findings"), start = performance.now();
  const problems: Iterable<Problem> = v.replay ? [open(v.replay)] : v.files ? files(v.files) : SETS[v.set ?? "smoke"]!();
  const { counts: c, findings } = await differential(v.part ? part(problems, v.part) : problems, s, v.replay ? path.join(out, "replay") : out, o, { log, each });
  log(JSON.stringify(c));
  log(`${c.problems} problems in ${((performance.now() - start) / 1000).toFixed(1)} s${s.incremental ? "" : " (each query a new solver: this one takes no assumptions)"}, ${told(c, o)}; ${findings.length} findings`);
  const nothing = findings.length > 0 ? null : shownNothing(c, o);
  if (nothing) log(`FAILED: the run shows nothing: ${nothing}`);
  return findings.length > 0 || nothing ? 1 : 0;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
