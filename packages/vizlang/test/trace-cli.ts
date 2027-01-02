// The command `viz trace check` (docs/spec.md, "Checking a trace"): on traces that the runtime wrote in this process, and on
// changes of them: each result with its code, its exit code and the form of its report; the run that it gives, which `viz run`
// takes; the files and the folders that stand for a trace; and the arguments that are wrong. What the checker says of a trace
// is the matter of test/trace-check.ts.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Runtime } from "../src/runtime/index.js";
import type { TraceEntry } from "../src/trace/form.js";
import { dateBase, load, loadGenerated } from "../../../test/conformance/harness.js";
import { chained, text } from "./trace-writer.js";

const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), root = path.resolve(pkgDir, "..", "..");
let failures = 0;
const line = (ok: boolean, what: string): void => { if (!ok) failures++; console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-trace-cli-"));
const file = (name: string, body: string): string => { const p = path.join(tmp, name); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); return p; };

interface Said { status: number | null; stdout: string; stderr: string; report: Record<string, any> }
function viz(...args: string[]): Said {
  const r = spawnSync(process.execPath, [path.join(root, "node_modules", "tsx", "dist", "cli.mjs"), path.join(pkgDir, "src", "cli.ts"), ...args], { encoding: "utf8", env: { ...process.env, TSX_DISABLE_CACHE: "1" } });
  let report = {};
  try { report = JSON.parse(r.stdout) as Record<string, unknown>; } catch { /* (text, or nothing) */ }
  return { ...r, report };
}
/** the command on these files says so */
function says(what: string, args: string[], status: number, want: Record<string, unknown>, more: (r: Record<string, any>) => boolean = () => true): Said {
  const s = viz("trace", "check", ...args), off = Object.keys(want).filter((k) => JSON.stringify(s.report[k]) !== JSON.stringify(want[k]));
  line(s.status === status && !off.length && more(s.report), `${what}: exit code ${s.status}, ${s.report.result}${s.report.code ? ` (${s.report.code})` : ""}${s.status === status && !off.length && more(s.report) ? "" : `, and not ${status}, ${JSON.stringify(want)}: ${s.stdout.slice(0, 600)}${s.stderr.slice(0, 400)}`}`);
  return s;
}

const SERVICE = `contract Echo {
  message Ping(n: int[0..3])
  message Pong(n: int[0..3])
  protocol { initial I  I ? Ping -> W  W ! Pong -> I }
}
service S { provides cli: Echo }
`;
const COMPONENT = `component C for S {
  var seen: int[0..3] = 0
  on cli?Ping(n) { seen = n  send cli!Pong(n) }
}
`;
const service = file("service.viz", SERVICE), component = file("component.viz", COMPONENT);
const g = await loadGenerated(load(SERVICE, COMPONENT), tmp, "echo");
let out = "";
const rt = new Runtime(g, { trace: (l) => { out += `${l}\n`; } });
for (const [x, n] of [["one", 1], ["one", 2], ["two", 3]] as const) rt.receive(x, "cli", "Ping", [n], { id: `${x}-${n}` });
const whole = file("t/a.1.viztrace", out), lines = out.trimEnd().split("\n"), header = JSON.parse(lines[0]) as object, entries = lines.slice(1).map((l) => JSON.parse(l) as TraceEntry);
const one = entries.filter((e) => e.x === "one");
/** the entries of `one`, changed, as a trace that is whole */
const changed = (name: string, f: (es: TraceEntry[]) => TraceEntry[] | void): string => { const es = structuredClone(one); return file(name, text(chained(f(es) ?? es), header)); };

// ---- the results
says("a trace that the runtime wrote", [service, component, whole], 0, { format: "viz-trace-check/1", result: "accepted", files: 1, instances: 2, entries: 3, accepted: 2 });
says("its folder", [service, component, path.join(tmp, "t")], 0, { result: "accepted" });
says("one instance of it", ["--instance", "two", service, component, whole], 0, { result: "accepted" });
says("an instance that it does not have", ["--instance=three", service, component, whole], 2, { result: "error", code: "trace.no_instance" });
// (a name is any text that the host gives)
let unnamed = "";
const other = new Runtime(g, { trace: (l) => { unnamed += `${l}\n`; } });
for (const x of ["", "one"]) other.receive(x, "cli", "Ping", [1], { id: "m1" });
const nameless = file("nameless.viztrace", unnamed);
says("an instance whose name is the empty text", ["--instance=", service, component, nameless], 0, { result: "accepted", instances: 1, accepted: 1 });
says("the same, as an argument of its own", ["--instance", "", service, component, nameless], 0, { result: "accepted", instances: 1, accepted: 1 });
says("the same, of a trace that has no such instance", ["--instance=", service, component, whole], 2, { result: "error", code: "trace.no_instance" });
const wrong = changed("wrong.viztrace", (es) => { const s = es[1].steps![0]; s.sent[0].values = [3]; s.events[1].values = [3]; });
says("a step that sends another value", [service, component, wrong], 1, { result: "rejected" }, (r) => JSON.stringify(r).includes("trace.step"));
says("a trace with an entry left out", [service, component, file("gap.viztrace", [lines[0], ...lines.slice(2)].map((l) => `${l}\n`).join(""))], 2, { result: "malformed", code: "trace.malformed" }, (r) => r.malformed?.rule === "W2");
says("a line cut in the middle of the file", [service, component, file("cut.viztrace", `${[lines[0], lines[1].slice(0, 80), ...lines.slice(2)].join("\n")}\n`)], 2, { result: "malformed", code: "trace.malformed" });
says("a last line cut, by a run that was killed", [service, component, file("killed.viztrace", out.slice(0, -40))], 0, { result: "accepted" });
says("two files, one of them cut so", [service, component, file("u/a.1.viztrace", [lines[0], lines[1], lines[2].slice(0, 50)].join("\n")), file("u/a.2.viztrace", `${[lines[0], ...lines.slice(2)].join("\n")}\n`)], 0, { result: "accepted" });
says("an entry of a later form", [service, component, changed("later.viztrace", (es) => { (es[1] as { form: number }).form = 2; })], 3, { result: "inconclusive" }, (r) => JSON.stringify(r).includes("trace.newer_form"));
// (what comes before a breach is checked, so an instance that begins with one, and a file with no entry, are no answer)
const nothing = file("nothing.viztrace", `${lines[0]}\n`);
says("a trace with no entry", [service, component, nothing], 3, { result: "inconclusive", instances: 0, entries: 0, accepted: 0 }, (r) => r.inconclusive?.[0].code === "trace.nothing_checked" && r.inconclusive[0].instance === undefined);
says("a breach in the first entry", [service, component, changed("breach.viztrace", (es) => { es[0].breach = [{ id: "b1", breach: ["the clock went back"] }]; })], 3, { result: "inconclusive", accepted: 0 }, (r) => r.inconclusive?.[0].code === "trace.nothing_checked" && r.inconclusive[0].entry === 1 && r.inconclusive[0].message.endsWith("The breach: the clock went back"));
// (two exports may have one entry, also where nothing crashed between them)
says("an entry that is there twice", [service, component, file("v/a.1.viztrace", `${lines.slice(0, 3).join("\n")}\n`), file("v/a.2.viztrace", `${[lines[0], ...lines.slice(1)].join("\n")}\n`)], 0, { result: "accepted", entries: 3 });
says("room for one state", ["--limit", "1", service, component, whole], 3, { result: "inconclusive", accepted: 0 }, (r) => r.inconclusive?.every((x: { code: string }) => x.code === "limit.trace_states"));
says("room for a hundred", ["--limit=100", service, component, whole], 0, { result: "accepted" });
says("the files of another component", [service, file("other.viz", COMPONENT.replace("seen: int[0..3]", "seen: int[0..4]")), whole], 2, { result: "error", code: "trace.other_program" });
// (the header has the variables of the component, and not what its handlers do)
says("the files of a component with another handler", [service, file("body.viz", COMPONENT.replace("Pong(n)", "Pong(0)")), whole], 1, { result: "rejected" }, (r) => r.rejected?.[0].code === "trace.step" && r.rejected[0].entry === 1);
says("a component with an error", [service, file("broken.viz", COMPONENT.replace("seen = n", "seen = ")), whole], 2, { result: "error" }, (r) => Array.isArray(r.errors));

// ---- the run that explains it
const taken = (what: string, svc: string, comp: string, trace: string, more: string[], first: (s: Record<string, unknown>) => boolean, [exit, result] = [0, "accepted"] as [number, string]): void => {
  const w = path.join(tmp, "witness.json");
  fs.rmSync(w, { force: true });
  says(`${what}, and its run`, ["--witness", w, ...more, svc, comp, trace], exit, { result });
  const run = viz("run", "--trace", w, svc, comp), steps = (JSON.parse(fs.readFileSync(w, "utf8")) as { steps: Record<string, unknown>[] }).steps;
  line(run.status === 0 && first(steps[0]), `viz run takes the run of ${what}: exit code ${run.status}, ${steps.length} steps${run.status === 0 && first(steps[0]) ? "" : `: ${JSON.stringify(steps[0])} ${run.stdout.slice(0, 400)}`}`);
};
taken("one instance", service, component, whole, ["--instance", "one"], (s) => "act" in s);
const late = changed("late-breach.viztrace", (es) => { es[1].breach = [{ id: "b1", breach: ["the clock went back"] }]; });
taken("the entries before a breach", service, component, late, [], (s) => "act" in s, [3, "inconclusive"]);
{
  const acts = (JSON.parse(fs.readFileSync(path.join(tmp, "witness.json"), "utf8")) as { steps: { act: { type: string; values?: unknown[] } }[] }).steps.map(({ act }) => `${act.type}${act.values ? ` ${act.values.join()}` : ""}`).join("; ");
  line(acts === "env_send 1; deliver", `that run is of the first message alone: ${acts}`);
}
says("the run of a trace with two instances", ["--witness", path.join(tmp, "no.json"), service, component, whole], 2, { result: "error", code: "trace.no_instance" });
line(!fs.existsSync(path.join(tmp, "no.json")), "no file is written where there is no run to give");
{
  const dir = path.join(root, "test", "conformance", "cases", "date-clock"), [svc, comp] = ["service.viz", "component.viz"].map((n) => path.join(dir, n));
  const d = await loadGenerated(load(fs.readFileSync(svc, "utf8"), fs.readFileSync(comp, "utf8")), tmp, "dates");
  let dates = "", now = dateBase(d.component.clocks);
  const r = new Runtime(d, { clock: () => now, trace: (l) => { dates += `${l}\n`; } });
  now += 3_600_000;
  r.receive("one", "cli", "Hold", ["2027-01-02"], { id: "h1" });
  taken("a program with dates", svc, comp, file("dates.viztrace", dates), [], (s) => s.step === 0 && typeof s.start === "string");
}

// ---- in lines, and what is wrong in the arguments
const lineText = viz("trace", "check", "--text", service, component, wrong);
line(lineText.status === 1 && /rejected/.test(lineText.stdout) && /trace\.step/.test(lineText.stdout) && !lineText.stdout.startsWith("{"), `--text: ${lineText.stdout.split("\n")[0]}`);
const noText = viz("trace", "check", "--text", service, component, nothing);
line(noText.status === 3 && /inconclusive/.test(noText.stdout) && /the trace \[trace\.nothing_checked\]/.test(noText.stdout) && !/undefined/.test(noText.stdout), `--text, of a trace with no entry: ${noText.stdout.split("\n").slice(0, 2).join(" / ")}`);
// (a trace is accepted where each entry of it is explained, and the exit code is 0 for nothing else)
says("a breach in the last entry", [service, component, late], 3, { result: "inconclusive", entries: 2, accepted: 0, unchecked: 1 }, (r) => r.inconclusive === undefined && r.stopped?.length === 1 && r.stopped[0].code === "trace.partly_checked" && r.stopped[0].entry === 2 && r.stopped[0].unchecked === 1);
/** the instances `xs`, each with a change of its entries `es`, as one trace */
const several = (name: string, ...xs: [x: string, es: TraceEntry[], f: (es: TraceEntry[]) => void][]): string => file(name, text(xs.flatMap(([x, es, f]) => { const mine = structuredClone(es).map((e) => ({ ...e, x })); f(mine); return chained(mine); }), header));
const broken = (es: TraceEntry[]): void => { es[1].breach = [{ id: "b1", breach: ["the clock went back"] }]; }, same = (): void => {}, another = (es: TraceEntry[]): void => { es[0].steps![0].sent[0].values = [3]; };
const both = several("both.viztrace", ["a", one, same], ["b", one, broken], ["c", one, broken]), worse = several("worse.viztrace", ["a", one, another], ["b", one, broken]);
says("one instance explained as a whole, and two up to a breach", [service, component, both], 3, { result: "inconclusive", instances: 3, accepted: 1, unchecked: 2 });
says("one instance up to a breach, and one that no run explains", [service, component, worse], 1, { result: "rejected", accepted: 0, unchecked: 1 }, (r) => r.rejected?.[0].instance === "a" && r.stopped?.[0].instance === "b");
says("the one of them that is explained as a whole", ["--instance", "a", service, component, both], 0, { result: "accepted", accepted: 1 });
says("a trace with nothing that is not checked", [service, component, whole], 0, { result: "accepted", entries: 3 }, (r) => r.unchecked === undefined && r.stopped === undefined);
for (const [what, path, want] of [["a breach", late, /^inconclusive: 0 of 1 instance explained as a whole, 2 entries in 1 file, of which 1 was not checked; one is explained up to the breach of entry 2 \(the clock went back\)\n  one, entry 2 \[trace\.partly_checked\]: .*the clock went back.*from there on 1 entry is not checked/],
  ["two breaches", both, /^inconclusive: 1 of 3 instances explained as a whole, 6 entries in 1 file, of which 2 were not checked; b is explained up to the breach of entry 2 \(the clock went back\), and 1 more up to such an entry\n  b, entry 2 .*\n  c, entry 2 /], ["a breach, and an instance that no run explains", worse, /^rejected: 0 of 2 instances explained as a whole, .*; b is explained up to the breach of entry 2 /],
  ["a name that is empty", changed("bad.viztrace", (es) => { for (const e of es) e.x = ""; es[0].steps![0].sent[0].values = [3]; }), /\n  "", entry 1 /]] as const) {
  const { stdout } = viz("trace", "check", "--text", service, component, path);
  line(want.test(stdout), `--text, of a trace with ${what}: ${stdout.split("\n").slice(0, 2).join(" / ")}`);
}
for (const [what, args, code] of [
  ["no command", ["trace"], "usage.unknown_command"],
  ["another command", ["trace", "see", service, component, whole], "usage.unknown_command"],
  ["no trace", ["trace", "check", service, component], "usage.arguments"],
  ["a limit that is none", ["trace", "check", "--limit", "0", service, component, whole], "usage.bad_value"],
  ["an option that is none", ["trace", "check", "--all", service, component, whole], "usage.unknown_option"],
  ["an option with no value", ["trace", "check", service, component, whole, "--instance"], "usage.bad_value"],
  ["a file to write with no name", ["trace", "check", "--witness=", service, component, whole], "usage.bad_value"],
  ["a limit that is the empty text", ["trace", "check", "--limit", "", service, component, whole], "usage.bad_value"],
  ["a folder with no trace", ["trace", "check", service, component, path.dirname(file("none/readme.txt", ""))], "usage.bad_value"],
] as const) {
  const s = viz(...args);
  line(s.status === 2 && s.report.result === "usage_error" && s.report.code === code, `${what}: exit code ${s.status}, ${s.report.code}`);
}
const gone = viz("trace", "check", service, component, path.join(tmp, "no.viztrace"));
line(gone.status === 2 && gone.report.result === "file_error", `a file that is not there: exit code ${gone.status}, ${gone.report.result}${gone.report.code ? ` (${gone.report.code})` : ""}`);

fs.rmSync(tmp, { recursive: true, force: true });
if (failures) { console.error(`${failures} failures`); process.exit(1); }
console.log("trace-cli: all as expected");
