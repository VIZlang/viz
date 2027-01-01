// The solvers of the harness: the one under test, in this process, and programs of others beside it
// (docs/design/0.3-m0-solver.md, 6.2). A program is untrusted, as ours is: its models and proofs are checked too.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { dimacs } from "../../packages/vizlang/src/sat/dimacs.js";
import { lratText, parseLrat, toChecker } from "../../packages/vizlang/src/sat/lrat.js";
import * as prove from "../../packages/vizlang/src/sat/prove.js";
import * as solver from "../../packages/vizlang/src/sat/solver.js";
import type { Answer, Budget, Clauses, ProofResult, Solver, SolveWithProof } from "../../packages/vizlang/src/sat/types.js";

/** what the harness uses of a solver that takes assumptions */
export type Session = Pick<Solver, "newVar" | "addClause" | "solve" | "value" | "core" | "stats">;
export interface Subject {
  name: string;
  newSolver(): Session;
  /** a new solver on the clauses, with its proof; with a budget it may answer "unknown" */
  prove(clauses: Clauses, budget?: Budget): ProofResult;
  /** false: the solver takes no assumptions, so each query is a new solver with them as clauses, and its core is all of them */
  incremental: boolean;
  /** the module that --solver takes, if it is not src/sat */
  module?: string;
}

/** what a module must export to be tested: `CdclSolver`, and `solveWithProof` */
interface Module { CdclSolver: new (o?: { proof?: boolean }) => Omit<Session, "core"> & Partial<Pick<Session, "core">> & { takeProof(): Int32Array }; solveWithProof: SolveWithProof }
export function subjectOf(module: Module, name: string): Subject {
  const { CdclSolver, solveWithProof } = module, incremental = typeof CdclSolver.prototype.core === "function";
  return { name, incremental,
    prove: (clauses, budget) => {
      if (!budget) return solveWithProof(clauses);
      // the same with a budget, which solveWithProof does not take
      const s = new CdclSolver({ proof: true }), vars = clauses.reduce((n, c) => c.reduce((m, l) => Math.max(m, Math.abs(l)), n), 0);
      for (let v = 0; v < vars; v++) s.newVar();
      for (const c of clauses) s.addClause(c);
      const result = s.solve([], budget);
      return result === "unsat" ? { result, proof: s.takeProof() } : result === "sat" ? { result, model: Int8Array.from({ length: vars }, (_, i) => (s.value(i + 1) ? 1 : -1)) } : { result };
    }, newSolver: () => (incremental ? new CdclSolver() as Session : new Again(CdclSolver)) };
}
export const ours = subjectOf({ ...solver, ...prove } as unknown as Module, "ours");

/** A solver without assumptions, asked as one with them: from the start at each query. */
class Again implements Session {
  private vars = 0;
  private readonly clauses: (readonly number[])[] = [];
  private last: Omit<Session, "core"> | null = null;
  private assumed: number[] = [];
  constructor(private readonly make: Module["CdclSolver"]) {}
  newVar(): number { return ++this.vars; }
  addClause(c: readonly number[]): void { this.clauses.push(c.slice()); }
  solve(assumptions: readonly number[] = [], budget = {}): Answer {
    const s = this.last = new this.make();
    this.assumed = [...new Set(assumptions)];
    for (let v = 0; v < this.vars; v++) s.newVar();
    for (const c of this.clauses) s.addClause(c);
    for (const l of this.assumed) s.addClause([l]);
    return s.solve([], budget);
  }
  value(l: number): boolean | undefined { return this.last!.value(l); }
  core(): number[] { return this.assumed.slice(); }
  stats(): ReturnType<Session["stats"]> { return this.last!.stats(); }
}

// ---- programs ----

/** Runs `f` with an empty folder for the files of the programs, and removes it. WSL holds it for some seconds after a program ends. */
export async function inScratch<T>(f: (dir: string) => Promise<T>): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "viz-sat-"));
  try { return await f(dir); } finally {
    for (let k = 0; ; k++) {
      try { fs.rmSync(dir, { recursive: true, force: true }); break; } catch (e) { if (k === 60) { console.error(`the folder ${dir} is left: ${(e as Error).message}`); break; } }
      await new Promise((r) => setTimeout(r, 500));
    }
  }
}

/** A program that reads a DIMACS file, ends with 10 for "sat" and 20 for "unsat", and may write a proof or a model. */
export interface External {
  name: string;
  /** the command, before the arguments below; the files are named relative to the folder it runs in, so that a command
   *  such as `wsl -e PATH` works */
  command: string[];
  args(o: { seconds: number; proof: boolean }): string[];
  proves: boolean;
  /** the line that says "sat" or "unsat", with its end: a line that was cut when the program was stopped is no answer */
  says: RegExp;
  /** how a run ends that the program itself stopped at its time limit; every other run without an answer is a failure */
  gaveUp(code: number | null, output: string): boolean;
  /** false: it has no time limit of its own, so it is stopped from outside, at the same time */
  stops: boolean;
  /** its count of propagations, in what it prints */
  propagations: RegExp;
  /** the seconds that it says it took, reading the file included, without its start */
  own: RegExp;
}
/** a command: words, or, if one has a space in it, a JSON array of them */
export function words(command: string): string[] {
  const list: unknown = command.trim().startsWith("[") ? JSON.parse(command) : command.trim().split(/\s+/);
  if (!Array.isArray(list) || list.length === 0 || !list.every((w) => typeof w === "string") || list[0] === "") throw new Error(`a command is words, or a JSON array of them, not ${command}`);
  return list as string[];
}
/** as the SAT competitions have it */
const SAYS = /^s (SATISFIABLE|UNSATISFIABLE)[ \t]*\r?\n/m;
export const cadical = (command: string): External => ({
  name: "CaDiCaL", command: words(command), proves: true, stops: true, says: SAYS, gaveUp: (code, output) => code === 0 && /^c UNKNOWN\s*$/m.test(output), propagations: /^c propagations:\s+(\d+)/m, own: /^c total process time since initialization:\s+([\d.]+)/m,
  args: ({ seconds, proof }) => ["-t", String(seconds), ...(proof ? ["--lrat", "--binary", "query.cnf", "proof.lrat"] : ["query.cnf"])],
});
export const minisat = (command: string): External => ({
  name: "MiniSat", command: words(command), proves: false, stops: true, says: /^(SATISFIABLE|UNSATISFIABLE)[ \t]*\r?\n/m,
  gaveUp: (code, output) => (code === 0 && /^INDETERMINATE\s*$/m.test(output)) || (code === 1 && /^\*\*\* INTERRUPTED \*\*\*\s*$/m.test(output)), // the second while it reads the file
  propagations: /^propagations\s*:\s+(\d+)/m, own: /^CPU time\s*:\s+([\d.]+)/m,
  args: ({ seconds }) => [`-cpu-lim=${seconds}`, "query.cnf", "model.txt"],
});
/** ours as a program, from the built package (scripts/sat/solve.mjs) */
export const built = (): External => ({
  name: "ours", command: [process.execPath, fileURLToPath(new URL("solve.mjs", import.meta.url))], proves: true, stops: false, says: SAYS, gaveUp: () => false, propagations: /^c propagations:\s+(\d+)/m, own: /^c total seconds: ([\d.e-]+)/m,
  args: ({ proof }) => ["query.cnf", ...(proof ? ["proof.lrat"] : [])],
});

export interface Run {
  answer: Answer;
  /** The program did not end with the exit code of its answer: it was stopped, or failed, after it had printed it. The answer is
   *  compared as any other, but the model and the proof may be cut short, so there are none here. */
  cut: boolean;
  /** why a program that printed its answer then failed, or null: a failure stops the harness, after the answer was compared */
  failed: string | null;
  /** the literals that are true, after "sat" */
  model: number[];
  /** after "unsat", for the checker, when a proof was asked for */
  proof: Int32Array | null;
  /** why the proof that was asked for cannot be read */
  malformed: string | null;
  /** of the whole process */
  seconds: number;
  proofBytes: number;
  propagations: number | null;
  own: number | null;
  output: string;
}
interface Done { /** null: a signal ended it */ code: number | null; /** what it printed, the errors too */ output: string; printed: string; /** until its end, also if another process still holds its output */ seconds: number; /** it was stopped, or it ended while it was to be */ late: boolean }
/** Runs a command in `dir`; after `seconds` and `more` it is stopped. */
export function run(command: string[], dir: string, seconds: number, more = 5): Promise<Done> {
  return new Promise((done, fail) => {
    const ms = 1000 * (seconds + more);
    if (!(ms < 2 ** 31)) throw new RangeError(`${seconds} seconds are more than a timer holds`); // it would end at once
    const start = performance.now(), child = spawn(command[0]!, command.slice(1), { cwd: dir, stdio: ["ignore", "pipe", "pipe"] }), chunks: Buffer[] = [], out: Buffer[] = [];
    let late = false, took: number | null = null, drain: NodeJS.Timeout | undefined;
    const text = (list: Buffer[]): string => Buffer.concat(list).toString("utf8");
    const timer = setTimeout(() => {
      late = true;
      child.kill("SIGKILL");
      // what it printed is still read; a process of its own that lives on may hold the output for ever
      drain = setTimeout(() => { child.stdout.destroy(); child.stderr.destroy(); }, 1000);
    }, ms);
    child.stdout.on("data", (d: Buffer) => { chunks.push(d); out.push(d); });
    child.stderr.on("data", (d: Buffer) => chunks.push(d));
    child.on("error", (e) => { clearTimeout(timer); clearTimeout(drain); fail(e); });
    child.on("exit", () => { took = (performance.now() - start) / 1000; });
    child.on("close", (code) => { clearTimeout(timer); clearTimeout(drain); done({ code, output: text(chunks), printed: text(out), seconds: took ?? (performance.now() - start) / 1000, late }); });
  });
}
/** Solves with a program, in the folder `dir`. An answer that it gave is one whenever it ended: by its exit code, also if it was
 *  late, or on its output, as a whole line, also if it was stopped after it. A run that is no answer and no end of its time is an
 *  exception: the harness must not take a program that does not start, or that fails, for one that agrees or that had too little
 *  time. */
export async function solveWith(p: External, clauses: Clauses, variables: number, dir: string, o: { seconds: number; proof?: boolean }): Promise<Run> {
  const at = (f: string): string => path.join(dir, f), proof = o.proof === true && p.proves;
  for (const f of ["proof.lrat", "model.txt"]) fs.rmSync(at(f), { force: true });
  fs.writeFileSync(at("query.cnf"), dimacs(clauses, { variables }));
  const r = await run([...p.command, ...p.args({ seconds: o.seconds, proof })], dir, o.seconds, p.stops ? 5 : 0);
  const byCode = r.code === 10 ? "sat" : r.code === 20 ? "unsat" : null, line = p.says.exec(r.printed)?.[1], byLine = line === "SATISFIABLE" ? "sat" : line === "UNSATISFIABLE" ? "unsat" : null;
  if (byCode && byLine && byCode !== byLine) throw new Error(`${p.name} says ${line} and ends with ${r.code}`);
  const answer: Answer = byCode ?? byLine ?? "unknown", cut = byCode === null && byLine !== null, end = `(exit code ${r.code} after ${r.seconds.toFixed(1)} s of ${o.seconds}): ${r.output.trim().slice(-300)}`;
  const stopped = r.late && r.code === null, over = stopped || (p.gaveUp(r.code, r.output) && r.seconds >= o.seconds * 0.9);
  if (answer === "unknown" && !over) throw new Error(`${p.name} gave no answer ${end}`);
  const text = fs.existsSync(at("model.txt")) ? fs.readFileSync(at("model.txt"), "utf8") : [...r.output.matchAll(/^v (.*)$/gm)].map((m) => m[1]).join(" ");
  const bytes = proof && byCode === "unsat" && fs.existsSync(at("proof.lrat")) ? fs.readFileSync(at("proof.lrat")) : null;
  let checkable: Int32Array | null = null, malformed = proof && byCode === "unsat" && !bytes ? "there is none" : null;
  if (bytes) try { checkable = toChecker(clauses, parseLrat(bytes)); } catch (e) { malformed = (e as Error).message; }
  const count = p.propagations.exec(r.output)?.[1], own = p.own.exec(r.output)?.[1];
  return {
    answer, cut, failed: cut && !stopped ? `${p.name} said "${answer}" and then failed ${end}` : null, model: byCode === "sat" ? (text.match(/-?\d+/g) ?? []).map(Number).filter((l) => l !== 0) : [], seconds: r.seconds, output: r.output,
    proof: checkable, malformed, proofBytes: bytes?.length ?? 0, propagations: count === undefined ? null : Number(count), own: own === undefined ? null : Number(own),
  };
}

/** A verified LRAT checker with the arguments of cake_lpr: the formula and the proof, both as text. `ends`: its exit codes when it
 *  accepts and when it refuses, which `works` finds out; a run that ends in another way is a failure and no refusal. */
export interface Verified { command: string[]; ends?: { accepts: number; refuses: number } }
async function ask(v: Verified, clauses: Clauses, stream: Int32Array, dir: string): Promise<{ accepts: boolean; code: number }> {
  fs.writeFileSync(path.join(dir, "query.cnf"), dimacs(clauses));
  fs.writeFileSync(path.join(dir, "proof.lrat"), lratText(stream, clauses.length));
  const r = await run([...v.command, "query.cnf", "proof.lrat"], dir, 300), said = r.output.trim();
  if (r.late || r.code === null || said === "") throw new Error(`the verified checker did not run (exit code ${r.code}): ${said.slice(-300)}`);
  return { accepts: /^s VERIFIED UNSAT\s*$/m.test(r.output), code: r.code };
}
export async function verify(v: Verified, clauses: Clauses, stream: Int32Array, dir: string): Promise<boolean> {
  const { accepts, code } = await ask(v, clauses, stream, dir), want = v.ends ?? { accepts: 0, refuses: 0 };
  if (code !== (accepts ? want.accepts : want.refuses)) throw new Error(`the verified checker ${accepts ? "accepts" : "does not accept"} a proof and ends with ${code}, not ${accepts ? want.accepts : want.refuses}: it did not run to its end`);
  return accepts;
}
/** The checker with its exit codes. Throws unless it accepts a right proof and refuses a wrong one: one that does not run would
 *  refuse all. */
export async function works(v: Verified, dir: string): Promise<Verified> {
  const clauses = [[1], [-1]], right = await ask(v, clauses, Int32Array.of(1, 3, 0, 1, 2, 0), dir), wrong = await ask(v, clauses, Int32Array.of(1, 3, 0, 1, 0), dir);
  if (!right.accepts) throw new Error("the verified checker does not accept a right proof");
  if (wrong.accepts) throw new Error("the verified checker accepts a wrong proof");
  return { ...v, ends: { accepts: right.code, refuses: wrong.code } };
}
