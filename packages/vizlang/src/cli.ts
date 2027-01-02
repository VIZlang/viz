#!/usr/bin/env node
// viz check [--max-states N] [--timing] [--engine bdd] [--workers N] [--accelerate] [--brokers MODE] <service.viz> <component.viz>   -> JSON result on stdout
// viz run [--trace FILE] [--seed S] [--steps N] [--max-states N] <service.viz> <component.viz>   -> JSON run on stdout
// viz gen [--out FILE] [--runtime MODULE] <service.viz> <component.viz>   -> TypeScript module
// viz openapi [--adapter NAME] [--out FILE] <service.viz> <component.viz>   -> OpenAPI 3.1 description (JSON)
// viz trace check [--instance NAME] [--witness FILE] [--limit N] <service.viz> <component.viz> <trace>...   -> JSON report on stdout
// Exit codes: 0 proved (check), stopped (run) or accepted (trace check), 1 violation or rejected, 2 error (syntax or type error, unreadable file, bad
// trace, usage), 3 state budget exhausted, 4 internal error (a bug in the checker, or a module viz gen refuses).
import fs from "node:fs";
import path from "node:path";
import { DEFAULT_MAX_STATES } from "./check/explore.js";
import { MAX_WORKERS } from "./check/par.js";
import type { BrokersMode } from "./check/brokers.js";
import { check, generate, runComponent } from "./check/oracle.js";
import { jsonLines, pieces, safe, textLines } from "./text.js";
import { DEFAULT_TRACE_LIMIT } from "./trace/index.js";
import { traceCheck } from "./trace/command.js";
import { VERSION } from "./version.js";

const USAGE = `Usage: viz check [--max-states N] [--timing] [--engine bdd] [--workers N] [--accelerate] [--brokers MODE] [--text]
                 <service.viz> <component.viz>
       viz run [--trace FILE] [--seed S] [--steps N] [--max-states N] [--text]
                 <service.viz> <component.viz>
       viz gen [--out FILE] [--runtime MODULE] [--json | --text] <service.viz> <component.viz>
       viz openapi [--adapter serveHttp | serveDurable] [--out FILE] [--json | --text]
                 <service.viz> <component.viz>
       viz trace check [--instance NAME] [--witness FILE] [--limit N] [--text]
                 <service.viz> <component.viz> <trace>...
       viz --help
       viz --version

Checks a component against a service. The checker explores every reachable state
of the component with its environment and prints a JSON result on stdout: a proof
("result": "proved") or a counterexample ("result": "violation", with the steps
that lead to it). Syntax and type errors come back as "result": "error".

Options:
  --max-states N   state budget (default ${DEFAULT_MAX_STATES}). A search that finds more
                   states stops with "result": "inconclusive": the budget was too
                   small for this check, which is not a verdict on the component.
                   It does not count the runs of one step (the orders of the
                   entries of its loops and aggregates, with the results of the
                   calls): past 1000000 of them, or N when it is given and
                   larger, the search stops "inconclusive" too.
  --timing         add "ms", the time the check took. Without it the output is the
                   same, byte for byte, on every run and every machine.
  --engine bdd     check with engine E4: the integers as sets, in BDDs, for wide
                   ranges such as int[0..1000000000]. It gives the verdict of the
                   default engine and adds "engine": "bdd". It takes the forms of
                   0.x, dates (now(D) and windows too, without 'time') and
                   values of duration types, except properties that bind an
                   integer or a date field, and refuses other programs. Its
                   --max-states counts states without their integers (same
                   default), the calls that its tables of the calendar functions
                   take, and the stretches of the dates that a run can start in;
                   beyond it, or beyond 4,000,000 BDD nodes, it ends
                   "inconclusive".
  --workers N      expand the states on N worker threads (a whole number from 1
                   to ${MAX_WORKERS}; 1, the default, is the serial search). The output is
                   the same, byte for byte, as without it: only the time and the
                   memory change (except where an expansion is at the edge of the
                   stack: docs/limitations.md). It applies to the search without time; other
                   checks (with time, the forms of 0.x, --engine bdd) are serial.
  --accelerate     skip whole periods of a timer that re-arms itself (a poll, a
                   heartbeat) while nothing else can happen, and explore the
                   others together from the (period / lag)-th on. The result is the
                   same whenever both searches conclude; the counts differ. With a
                   timer lag of 0, or another deadline soon after (a second
                   periodic timer), a period in which something else can happen (a
                   message, another timer) is not accelerated yet: "acceleration" in
                   the output counts each kind. A counterexample is the one found
                   without the option, which runs the search again without it;
                   if that search stops at a limit, the accelerated one's own,
                   marked in "acceleration". When the accelerated search stops at a
                   limit, the search without it runs too: no verdict is lost.
  --brokers MODE   how the search treats brokers (ports with redeliver or
                   dead_letter): "reference" (the default) or "native". Given, the
                   output has "search": the mode and, for native, each broker port
                   with the reductions made on it ("layers") and the conditions it
                   fails. With a reduction ("B": the order of the port's
                   conversations is not stored) the result is the same with fewer
                   states; which of several violations of one depth is reported may
                   differ.

viz run runs the component, one step at a time, and prints the run in the same
format as a counterexample. It replays the steps of FILE (a counterexample of viz
check, or an earlier output of viz run: each step's "act" and "externals"), then:
  without --seed   stops ("result": "stopped") and lists the actions enabled next;
  --seed S         chooses actions, values and external results pseudo-randomly
                   from S (a whole number), the same ones on every run, for at most
                   --steps N steps (default 100).
A violation stops the run ("result": "violation"). A state with a read of more
combinations of arguments than --max-states N (default ${DEFAULT_MAX_STATES}) ends it with
"result": "inconclusive".

viz gen writes the component as a TypeScript module for the runtime: the message
types, the external predicates to implement, the service's protocol tables and
properties, and one function per handler. It prints the module on stdout, or writes
it to --out FILE. --runtime MODULE is the module it imports the runtime from
(default vizlang/runtime). Syntax and type errors come back as for viz check.
Before it writes the module, viz gen checks it against the component, rule by rule
(the validator of PO17); a module that fails is not written ("result": "refused",
"code": "gen.validation_failed", exit code 4).

viz openapi prints the OpenAPI 3.1 description of the service over HTTP, or writes
it to --out FILE: the messages and reads that a client may send, with the exact
form of each value, and the answers. What OpenAPI has no words for is in it as
data ("x-viz-rules"). --adapter names the adapter that serves it (default
serveDurable for a service declared 'durable', else serveHttp); a service that
the adapter does not start is an error ("code": "gen.openapi_not_served").

viz trace check says whether a trace that a runtime wrote is a run of the model:
whether the component, with peers and a network that keep to the contracts, may do
what each entry says. <trace> is a file, or a folder of them (*.viztrace); all the
files of a store together are its trace, in any order. The result is "accepted";
"rejected", with the first entry of each instance that no run explains; "malformed",
when a line is damaged or an entry is missing; or "inconclusive", when not every entry
was checked: at a breach of the assumptions that the runtime noted, say, the check of
an instance stops, and the report says where.
  --instance NAME  check this instance of the trace alone
  --witness FILE   write the run that explains the instance to FILE, in the form
                   that viz run --trace takes; with --instance when the trace has
                   more than one
  --limit N        how many states of one conversation, or ways to share the
                   faults, may explain the trace at once (default ${DEFAULT_TRACE_LIMIT}). One
                   that needs more is "inconclusive"

Exit codes: 0 proved (check), stopped (run) or accepted (trace check), 1 violation
or rejected, 2 error (syntax or type error, unreadable file, bad or malformed trace,
usage, or an output that could not be written in full, whatever the result: a full
disk, or a reader that closes the pipe before the end, such as "head"), 3
inconclusive (a limit was met: the state budget, the runs of one step, the 12
external results of a run, the states of a trace, or another that "reason" or
"code" names; or a trace that was not checked to its end), 4 internal error (a bug in the checker: "result":
"internal_error" on stdout, details on stderr; or viz gen refusing a module its
validator rejects: "result": "refused", nothing written).
Every JSON output has "version", the version of viz that printed it, and every
error, limit, warning and stop has "code", a stable name (docs/codes.md); only
"internal_error" has none. --text prints the same result as text for people.
viz gen --json prints the module in an object ("result": "generated", "module"), and viz openapi --json the
description, as a string ("result": "described", "document"). A usage error or a file that cannot
be read or written prints "result": "usage_error" or "file_error" on stdout, and
its text on stderr.
Language reference: https://github.com/VIZlang/viz/blob/main/docs/spec.md`;

function version(): string {
  return VERSION;
}

/** Ends the command with an exit code. The process is never ended with process.exit(): on Node 26, process.exit()
 *  can hang for ever when a V8 background compiler thread is waiting for a garbage collection at that moment (the
 *  exiting main thread waits for that thread, which waits for the main thread). Setting process.exitCode and
 *  letting the process end by itself avoids it, and also lets a large result reach a pipe in full. */
class Exit {
  constructor(readonly code: number) {}
}

/** Whether the output is lost: the reader closed the pipe (`viz run … | head`), or the file takes no write. The exit code
 *  is then 2, as for a file that cannot be written: 0, 1 and 3 would tell a verdict that nobody could read in full. */
let lost = false;
function outputLost(e: unknown): void {
  if (lost) return;
  lost = true;
  process.exitCode = 2; // (for an error that comes after the end of `main`)
  console.error(`viz: cannot write the output: ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}`);
}
// The error of a write to a pipe comes as an event. With no listener here it ends the process with a stack trace and exit code 1,
// the code of a violation. stderr may be the same pipe (`2>&1 | head`): nothing can be told then.
process.stdout.on("error", outputLost);
process.stderr.on("error", () => {});

/** Whether stdout is a file. */
const toFile = ((): boolean => { try { return fs.fstatSync(1).isFile(); } catch { return false; } })();

/** Writes `text` on stdout: all that a command prints there goes through here. To a file, Node's stream makes one write, and does
 *  not look at how much of it was taken: on a disk with room for a part the output was cut, with no error and the code of the
 *  result. `writeFileSync` goes on after such a write until all is taken, or throws. */
function print(text: string): void {
  if (!toFile) { process.stdout.write(text); return; }
  if (lost) return;
  const bytes = Buffer.from(text); // (outside the `try`: only the error of a write is an output that is lost)
  try { fs.writeFileSync(1, bytes); } catch (e) { outputLost(e); }
}

/** `--text` (item 10): the output as text for people, rendered from the same object. */
let textMode = false;

/** Prints one result: the object with `version` after its keys (item 10), as JSON or, with --text, as text. */
function emit(r: object): void {
  const o = { ...r, version: version() } as Record<string, unknown>;
  for (const piece of pieces(textMode ? textLines(o) : jsonLines(o))) print(`${piece}\n`);
}

function read(p: string): string {
  try {
    return fs.readFileSync(p, "utf8");
  } catch (e) {
    const message = `cannot read '${p}': ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}`;
    emit({ result: "file_error", message, file: p, code: "file.unreadable" });
    console.error(`viz: ${safe(message)}`);
    throw new Exit(2);
  }
}

/** A usage error: its object on stdout (item 10), and the same text as before on stderr. */
function usage(problem: string | undefined, code: "usage.unknown_option" | "usage.bad_value" | "usage.arguments" | "usage.unknown_command", values?: Record<string, unknown>): never {
  emit({ result: "usage_error", message: problem ?? "the command and its files are not as the usage says", code, ...(values ? { values } : {}) });
  if (problem) console.error(`viz: ${safe(problem)}`);
  console.error(USAGE);
  throw new Exit(2);
}

/** `check` arguments: options may come before, between or after the two files. */
function checkArgs(args: string[]): { files: string[]; maxStates?: number; timing: boolean; engine?: "bdd"; workers?: number; accelerate: boolean; brokers?: BrokersMode } {
  const files: string[] = [];
  let maxStates: number | undefined, workers: number | undefined;
  let timing = false, accelerate = false;
  let engine: "bdd" | undefined;
  let brokers: BrokersMode | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--timing") timing = true;
    else if (a === "--text") textMode = true;
    else if (a === "--accelerate") accelerate = true;
    else if (a === "--engine" || a.startsWith("--engine=")) {
      const v = a.includes("=") ? a.slice(a.indexOf("=") + 1) : args[++i];
      if (v !== "bdd") usage(`--engine takes 'bdd' (engine E4), got ${v === undefined ? "nothing" : `'${v}'`}`, "usage.bad_value");
      engine = "bdd";
    }
    else if (a === "--brokers" || a.startsWith("--brokers=")) {
      const v = a.includes("=") ? a.slice(a.indexOf("=") + 1) : args[++i];
      if (v !== "native" && v !== "reference") usage(`--brokers takes 'native' or 'reference', got ${v === undefined ? "nothing" : `'${v}'`}`, "usage.bad_value");
      brokers = v;
    }
    else if (a === "--max-states" || a.startsWith("--max-states=")) {
      const v = a.includes("=") ? a.slice(a.indexOf("=") + 1) : args[++i];
      if (v === undefined || !/^[1-9][0-9]*$/.test(v) || !Number.isSafeInteger(Number(v))) {
        usage(`--max-states needs a positive whole number, got ${v === undefined ? "nothing" : `'${v}'`}`, "usage.bad_value");
      }
      maxStates = Number(v);
    } else if (a === "--workers" || a.startsWith("--workers=")) {
      const v = a.includes("=") ? a.slice(a.indexOf("=") + 1) : args[++i];
      if (v === undefined || !/^[1-9][0-9]*$/.test(v) || Number(v) > MAX_WORKERS) {
        usage(`--workers needs a whole number from 1 to ${MAX_WORKERS}, got ${v === undefined ? "nothing" : `'${v}'`}`, "usage.bad_value");
      }
      workers = Number(v);
    } else if (a.startsWith("--")) usage(`unknown option '${a}'`, "usage.unknown_option", { option: a });
    else files.push(a);
  }
  if (files.length !== 2) usage(undefined, "usage.arguments");
  // one thread is the serial search: the option is given only for two or more
  return { files, maxStates, timing, accelerate, ...(engine ? { engine } : {}), ...(workers !== undefined && workers > 1 ? { workers } : {}), ...(brokers ? { brokers } : {}) };
}

/** The exit code of each result. */
const EXIT = { proved: 0, stopped: 0, accepted: 0, violation: 1, rejected: 1, error: 2, malformed: 2, inconclusive: 3 } as const;

/** `run` arguments: options may come before, between or after the two files. */
function runArgs(args: string[]): { files: string[]; trace?: string; seed?: number; steps?: number; maxStates?: number } {
  const files: string[] = [];
  let trace: string | undefined, seed: number | undefined, steps: number | undefined, maxStates: number | undefined;
  const whole = (name: string, v: string | undefined, min: number) => {
    if (v === undefined || !/^[0-9]+$/.test(v) || !Number.isSafeInteger(Number(v)) || Number(v) < min) {
      usage(`${name} needs a whole number${min ? " above 0" : ""}, got ${v === undefined ? "nothing" : `'${v}'`}`, "usage.bad_value");
    }
    return Number(v);
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const opt = (name: string) => (a === name ? args[++i] : a.startsWith(name + "=") ? a.slice(name.length + 1) : null);
    let v: string | null | undefined;
    if (a === "--text") textMode = true;
    else if ((v = opt("--trace")) !== null) { if (v === undefined || v === "") usage("--trace needs a file", "usage.bad_value"); trace = v; }
    else if ((v = opt("--seed")) !== null) seed = whole("--seed", v, 0);
    else if ((v = opt("--steps")) !== null) steps = whole("--steps", v, 1);
    else if ((v = opt("--max-states")) !== null) maxStates = whole("--max-states", v, 1);
    else if (a.startsWith("--")) usage(`unknown option '${a}'`, "usage.unknown_option", { option: a });
    else files.push(a);
  }
  if (files.length !== 2) usage(undefined, "usage.arguments");
  if (steps !== undefined && seed === undefined) usage("--steps needs --seed", "usage.bad_value");
  return { files, trace, seed, steps, maxStates };
}

/** The steps of a trace file: a result with "steps" (viz check or viz run), or a list of steps. */
function traceSteps(file: string): unknown[] {
  const text = read(file);
  let x: unknown;
  try { x = JSON.parse(text); } catch (e) {
    // the parser's message may quote the trace: it goes to stderr only, the result says what is wrong
    const message = `'${file}' is not JSON`;
    emit({ result: "error", message, code: "trace.invalid" });
    console.error(`viz: ${safe(`${message}: ${(e as Error).message}`)}`);
    throw new Exit(2);
  }
  const steps = Array.isArray(x) ? x : x && typeof x === "object" ? (x as { steps?: unknown }).steps : undefined;
  if (!Array.isArray(steps)) {
    const message = `'${file}' has no steps: give a result of viz check or viz run, or a list of steps`;
    emit({ result: "error", message, code: "trace.invalid" });
    console.error(`viz: ${safe(message)}`);
    throw new Exit(2);
  }
  return steps;
}

/** The options that take their value as the next argument (`--out FILE`): that value is never a flag. */
const TAKES_VALUE = new Set(["--max-states", "--engine", "--workers", "--brokers", "--trace", "--seed", "--steps", "--out", "--runtime", "--adapter", "--instance", "--witness", "--limit"]);

/** `--text` anywhere among the options, found before any of them is read, so that an error about an earlier
 *  argument is printed in the mode asked for; with `--json` too (viz gen), the mode stays JSON. */
function textAsked(args: string[]): boolean {
  let text = false, json = false;
  for (let i = 0; i < args.length; i++) {
    if (TAKES_VALUE.has(args[i])) i++;
    else if (args[i] === "--text") text = true;
    else if (args[i] === "--json") json = true;
  }
  return text && !json;
}

/** The arguments of a command that writes a text (`gen`, `openapi`); `own`: its options of its own, each with a value */
function writeArgs(args: string[], own: string[]): { files: string[]; json: boolean; out?: string; more: Record<string, string | undefined> } {
  const files: string[] = [], more: Record<string, string | undefined> = {};
  let json = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i], name = ["--out", ...own].find((n) => a === n || a.startsWith(`${n}=`));
    if (name !== undefined) {
      const v = a.includes("=") ? a.slice(a.indexOf("=") + 1) : args[++i];
      if (v === undefined || v === "") usage(`${name} needs a value`, "usage.bad_value");
      more[name] = v;
    } else if (a === "--json") json = true;
    else if (a === "--text") textMode = true;
    else if (a.startsWith("--")) usage(`unknown option '${a}'`, "usage.unknown_option", { option: a });
    else files.push(a);
  }
  if (files.length !== 2) usage(undefined, "usage.arguments");
  // the two modes exclude each other: the error itself in the default, JSON
  if (json && textMode) { textMode = false; usage("--json and --text exclude each other", "usage.bad_value"); }
  return { files, json, out: more["--out"], more };
}

/** Writes a file that an option names */
function writeFile(out: string, text: string): void {
  try { fs.writeFileSync(out, text); } catch (e) {
    const message = `cannot write '${out}': ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}`;
    emit({ result: "file_error", message, file: out, code: "file.unwritable" });
    console.error(`viz: ${safe(message)}`);
    throw new Exit(2);
  }
}

/** Writes the text of such a command to the file `out`, or prints it; with --json or --text, prints the result that `result` makes (design
 *  2.1), given the file when there is one */
function written(text: string, out: string | undefined, json: boolean, result: (given?: { file: string }) => object): void {
  if (out !== undefined) writeFile(out, text);
  if (json || textMode) emit(result(out === undefined ? undefined : { file: out }));
  else if (out === undefined) print(text);
}

/** `trace check` arguments: options may come before, between or after the files */
function traceArgs(args: string[]): { files: string[]; instance?: string; witness?: string; limit?: number } {
  const files: string[] = [], got: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i], name = ["--instance", "--witness", "--limit"].find((n) => a === n || a.startsWith(`${n}=`));
    if (name !== undefined) {
      const v = a === name ? args[++i] : a.slice(name.length + 1);
      // (the name of an instance is any text that its host gave, and may be empty)
      if (v === undefined || (v === "" && name !== "--instance")) usage(`${name} needs a value`, "usage.bad_value");
      got[name] = v;
    } else if (a === "--text") textMode = true;
    else if (a.startsWith("--")) usage(`unknown option '${a}'`, "usage.unknown_option", { option: a });
    else files.push(a);
  }
  const limit = got["--limit"];
  if (limit !== undefined && (!/^[1-9][0-9]*$/.test(limit) || !Number.isSafeInteger(Number(limit)))) usage(`--limit needs a positive whole number, got '${limit}'`, "usage.bad_value");
  if (files.length < 3) usage(undefined, "usage.arguments");
  return { files, instance: got["--instance"], witness: got["--witness"], ...(limit !== undefined ? { limit: Number(limit) } : {}) };
}
/** The files of a trace: a folder stands for those in it that a runtime names (`traceFiles`) */
function traceFilesAt(p: string): string[] {
  let names: string[] = [];
  try { if (!fs.statSync(p).isDirectory()) return [p]; names = fs.readdirSync(p).filter((n) => n.endsWith(".viztrace")).sort(); } catch { return [p]; } // (`read` says why)
  if (!names.length) usage(`the folder '${p}' has no file whose name ends in .viztrace`, "usage.bad_value");
  return names.map((n) => path.join(p, n));
}

async function main(cmd: string | undefined, args: string[]): Promise<number> {
  if (cmd === "check" || cmd === "run" || cmd === "gen" || cmd === "openapi" || cmd === "trace") textMode = textAsked(args);
  if (cmd === "check") {
    const { files: [svc, comp], maxStates, timing, engine, workers, accelerate, brokers } = checkArgs(args);
    // with --workers, `check` gives the workers the two texts read here
    const r = check(read(svc), read(comp), { maxStates, timing, ...(engine ? { engine } : {}), ...(workers ? { workers } : {}), ...(accelerate ? { accelerate } : {}), ...(brokers ? { brokers } : {}) });
    emit(r);
    return EXIT[r.result];
  }
  if (cmd === "run") {
    const { files: [svc, comp], trace, seed, steps, maxStates } = runArgs(args);
    const r = runComponent(read(svc), read(comp), { trace: trace === undefined ? undefined : traceSteps(trace), seed, steps, maxStates });
    emit(r);
    return EXIT[r.result];
  }
  if (cmd === "gen") {
    const { files, json, out, more: { "--runtime": runtime } } = writeArgs(args, ["--runtime"]);
    const r = generate(read(files[0]), read(files[1]), { runtime, version: version() });
    // PO17 (Q5): a module the validator rejects is not written; a bug of viz gen, with the exit code of one
    if (r.result === "refused") {
      emit(r);
      console.error(`viz: ${safe(r.message)}`);
      return 4;
    }
    if (r.result !== "generated") {
      emit(r);
      return EXIT[r.result];
    }
    written(r.code, out, json, (given) => ({ result: "generated", code: "gen.generated", ...(given === undefined ? { module: r.code } : given) }));
    return 0;
  }
  if (cmd === "openapi") {
    const { files, json, out, more: { "--adapter": adapter } } = writeArgs(args, ["--adapter"]);
    if (adapter !== undefined && adapter !== "serveHttp" && adapter !== "serveDurable") usage(`--adapter takes 'serveHttp' or 'serveDurable', got '${adapter}'`, "usage.bad_value");
    // (loaded here: it has the runtime with it, which no other command needs)
    const { describe } = await import("./openapi/index.js"), r = describe(read(files[0]), read(files[1]), adapter);
    if (r.result !== "described") {
      emit(r);
      return EXIT[r.result];
    }
    written(r.document, out, json, (given) => ({ result: "described", code: "gen.described", adapter: r.adapter, ...(given === undefined ? { document: r.document } : given) }));
    return 0;
  }
  if (cmd === "trace") {
    const [what, ...rest] = args;
    if (what !== "check") usage(what === undefined ? "viz trace needs a command: check" : `unknown command 'trace ${what}'`, "usage.unknown_command", { command: what === undefined ? "trace" : `trace ${what}` });
    const { files: [svc, comp, ...given], instance, witness: out, limit } = traceArgs(rest);
    const { report, witness } = traceCheck(read(svc), read(comp), given.flatMap(traceFilesAt).map((name) => ({ name, text: read(name) })), { instance, limit, witness: out !== undefined });
    if (out !== undefined && witness) writeFile(out, `${JSON.stringify(witness)}\n`);
    emit(report);
    return EXIT[report.result];
  }
  if ((cmd === "--help" || cmd === "-h" || cmd === "help") && args.length === 0) {
    print(`${USAGE}\n`);
    return 0;
  }
  if ((cmd === "--version" || cmd === "-v") && args.length === 0) {
    print(`${version()}\n`);
    return 0;
  }
  // no command, or --help and --version given arguments: the arguments are wrong; any other word is not a command
  // (the stderr stays as before: the usage alone)
  if (cmd === undefined || ["--help", "-h", "help", "--version", "-v"].includes(cmd)) return usage(undefined, "usage.arguments");
  return usage(`unknown command '${cmd}'`, "usage.unknown_command", { command: cmd });
}

/** A failure of the checker itself, never a verdict on the component: its own exit code, and a result a caller
 *  can read. Out of memory, Node ends the process before this runs. */
function internalError(e: unknown): number {
  const message = e instanceof Error ? e.message : String(e);
  try { emit({ result: "internal_error", message }); } catch { /* stdout is gone */ }
  console.error(`viz: internal error, a bug in the checker; please report it with the two files.\n${e instanceof Error && e.stack ? e.stack : message}`);
  return 4;
}

const [cmd, ...args] = process.argv.slice(2);
// (without a top-level `await`, which a copy of the sources that is no ES module cannot have)
main(cmd, args).catch((e: unknown) => (e instanceof Exit ? e.code : internalError(e))).then((code) => { process.exitCode = lost ? 2 : code; });
