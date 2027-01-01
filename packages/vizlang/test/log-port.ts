// `log on p` (docs/spec.md "Logs"): the peer of a port is a log.
//   rules     each rule of the word has a program that only it refuses, with its code, values and position; a mutation of each rule
//             lets that program through
//   reads     on a port that the component provides, the model is that of `redeliver on p`: of every broker program of the corpus and of
//             random ones, both give the same result, counts and counterexample included, in each form of the search and in `viz run`
//   appends   on a port that it requires (W1): the whole graph against a reference that does not know the word. It is today's
//             port with room for all, whose peer takes what is there at the end of each step, and forgets what is over
//   runtime   the generated service and the in-process runtime: every transition of the programs that append, each step compared with the
//             model, what goes out to the log with its values included; `most`, the bound of a step's appends, is never below what a step
//             of the graph has; and the runtimes without a log refuse a program that needs one
//   copy      consume, transform and produce in one step: proved, and its mutants not
//   rows      what a proof assumes of a log, and what the rows mean: a reader that breaks the first one breaks a proved property, and a
//             reader that keeps it does not
//   later     the warning of an `Ack` that can come in a later step than a message with a window: which programs have it, and that it is all
//             that it changes
//   host      what the spec says of the host of an append in process: no room, two writers of one key, an `output` that throws, and an
//             instance of a program without the word
//   tsx test/log-port.ts [--mutations] [--count N]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type CheckOptions, lateAckWarnings } from "../src/check/explore.js";
import { DslComponent } from "../src/check/impl.js";
import { type OracleResult, check as plain, disposeWorkers, runComponent } from "../src/check/oracle.js";
import { parse } from "../src/lang/parser.js";
import { Semantics, type State } from "../src/run/step.js";
import { buildModel } from "../src/lang/typecheck.js";
import { describe } from "../src/openapi/index.js";
import { generateTs } from "../src/gen/ts.js";
import { validateModule } from "../src/gen/validate/index.js";
import { DurableRuntime } from "../src/runtime/durable/index.js";
import { serveHttp } from "../src/runtime/http.js";
import { Runtime, type RuntimeError } from "../src/runtime/index.js";
import { compareAppends, inProcess, load as loadFiles, loadGenerated, traces } from "../../../test/conformance/harness.js";
import { brokerPrograms, corpus, load, type Program } from "./broker-corpus.js";
import { Explorer, graph, type Graph } from "./broker-explorer.js";
import { generateBroker } from "./broker-random.js";
import { eachMutant, type Mutation } from "./mutant.js";

const args = process.argv.slice(2), mutations = args.includes("--mutations"), n = args.indexOf("--count"), COUNT = n >= 0 ? Number(args[n + 1]) : 150;
let failures = 0, passes = 0;
const line = (ok: boolean, what: string) => { if (ok) passes++; else failures++; console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`); };
const pkgDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STD = fs.readFileSync(path.join(pkgDir, "std", "log.viz"), "utf8").replace(/\r\n/g, "\n");
type Obj = Record<string, unknown>;
type Check = typeof plain;

// ------------------------------------------------------------------ the rules
const ENTRIES = `contract Entries {
  key m: MsgKey
  message Entry(b: Body)
  message Truncated
  message Ack
  message Nack
  queue 1
  protocol { initial Ready  Ready ? Entry -> Working  Ready ? Truncated -> Working  Working ! Ack -> Done  Working ! Nack -> Ready }
}`;
const APPEND = `contract Append {
  key m: MsgKey
  message Put(b: Body)
  queue 1
  protocol { initial Open  Open ? Put -> Open }
}`;
const service = (faults: string, { entries = ENTRIES, append = APPEND, jobs = "provides jobs: Entries", out = /log on (§?jobs, )?(log on )?§?out/.test(faults) ? "requires out: Append" : "requires out: Append max 1", items = "" } = {}) => `type MsgKey = opaque
type Body = opaque
type Day = date 1d in @2026-01-01 .. @2026-12-31 zone +00:00
type H = timeline
${entries}
${append}
service Copy {
  ${jobs}
  ${out}
${items}  faults { ${faults} }
}
`;
const swap = (text: string, ...pairs: [string, string][]) => pairs.reduce((t, [a, b]) => { if (t.split(a).length !== 2) throw new Error(`log-port: '${a}' occurs ${t.split(a).length - 1} times`); return t.replace(a, () => b); }, text);
const COPY = `component Map for Copy per m: MsgKey {
  on jobs?Entry(b) { send out[m]!Put(b)  send jobs!Ack }
  on jobs?Truncated { send jobs!Ack }
}
`;
/** The program of a rule: `§` in its service is the place that the error names */
interface Rule { name: string; code: string; values: Obj | undefined; svc: string }
const BOTH = "log on jobs, log on out", entries = (...p: [string, string][]) => ({ entries: swap(ENTRIES, ...p) }), append = (...p: [string, string][]) => ({ append: swap(APPEND, ...p) });
const LOOSE: [string, string] = ["  Working ! Nack -> Ready", ""], DATED = (field: string): [string, string] => ["message Entry(b: Body)", `message Entry(b: Body, ${field})`];
const ONE = { out: "requires out: Append max 1" }, TIMER = { items: "  time { timer lag 1s }\n" };
const rules: Rule[] = [
  { name: "redeliver beside it", code: "type.log_excludes", values: { port: "jobs", with: "redeliver" }, svc: service("log on jobs, redeliver on §jobs") },
  { name: "redeliver before it", code: "type.log_excludes", values: { port: "jobs", with: "redeliver" }, svc: service("redeliver on §jobs, log on jobs") },
  { name: "G3: dead_letter", code: "type.log_excludes", values: { port: "jobs", with: "dead_letter" }, svc: service("log on jobs, dead_letter 2 on §jobs") },
  { name: "G3: order none, where it reads", code: "type.log_excludes", values: { port: "jobs", with: "order none" }, svc: service("log on §jobs", entries(["  queue 1", "  queue 1\n  order none"])) },
  { name: "G4: dedup", code: "type.log_excludes", values: { port: "jobs", with: "dedup" }, svc: service("log on §jobs", { jobs: "provides jobs: Entries dedup" }) },
  { name: "G5: Truncated with a field", code: "type.log_truncated", values: { port: "jobs", contract: "Entries" }, svc: service("log on jobs", entries(["message Truncated", "§message Truncated(n: int[0..3])"])) },
  { name: "G5: Truncated from the component", code: "type.log_truncated", values: { port: "jobs", contract: "Entries" }, svc: service("log on jobs", entries(["Ready ? Truncated -> Working", "§Working ! Truncated -> Done"])) },
  { name: "G5: Truncated not in the initial state", code: "type.log_truncated", values: { port: "jobs", contract: "Entries" }, svc: service("log on jobs", entries(["message Truncated", "§message Truncated"], ["Ready ? Truncated -> Working", "Other ? Truncated -> Working"])) },
  { name: "G6: an instant, and no Truncated", code: "type.log_window", values: { port: "jobs", contract: "Entries", message: "Entry", field: "by" }, svc: service("log on §jobs", { ...entries(DATED("by: time[0s..1h]"), ["  message Truncated\n", ""], ["  Ready ? Truncated -> Working", ""], ["  message Nack\n", ""], LOOSE), ...TIMER }) },
  { name: "G6: an instant, and a Nack", code: "type.log_window", values: { port: "jobs", contract: "Entries", message: "Entry", field: "by" }, svc: service("log on jobs", { ...entries(DATED("by: time[0s..1h]"), ["Working ! Nack -> Ready", "§Working ! Nack -> Ready"]), ...TIMER }) },
  { name: "G6: a date with a window, and a Nack", code: "type.log_window", values: { port: "jobs", contract: "Entries", message: "Entry", field: "d" }, svc: service("log on jobs", { ...entries(DATED("d: Day[0..3]"), ["Working ! Nack -> Ready", "§Working ! Nack -> Ready"]), ...TIMER }) },
  { name: "G6: a timeline value, and a Nack", code: "type.log_window", values: { port: "jobs", contract: "Entries", message: "Entry", field: "h" }, svc: service("log on jobs", entries(DATED("h: H[0..3]"), ["Working ! Nack -> Ready", "§Working ! Nack -> Ready"])) },
  { name: "G6: an instant, and a timeout that ends the conversation", code: "type.log_window", values: { port: "jobs", contract: "Entries", message: "Entry", field: "by" }, svc: service("log on jobs", { ...entries(DATED("by: time[0s..1h]"), ["  Working ! Nack -> Ready", "  §Working after 2h ! Nack -> Done"]), ...TIMER }) },
  { name: "G6: an instant, and a message that the client ends it with", code: "type.log_window", values: { port: "jobs", contract: "Entries", message: "Entry", field: "by" }, svc: service("log on jobs", { ...entries(DATED("by: time[0s..1h]"), ["  message Nack\n", "  message Stop\n"], ["  Working ! Nack -> Ready", "  §Ready ? Stop -> Done"]), ...TIMER }) },
  { name: "W2: loss where it appends", code: "type.log_excludes", values: { port: "out", with: "loss" }, svc: service("log on out, loss 1 on jobs, §out") },
  { name: "W2: dup where it appends", code: "type.log_excludes", values: { port: "out", with: "dup" }, svc: service("dup 1 on §out, log on out") },
  { name: "W2: reorder where it appends", code: "type.log_excludes", values: { port: "out", with: "reorder" }, svc: service("log on out, reorder 1 on jobs, §out") },
  { name: "W2: redeliver where it appends", code: "type.broker_port_not_provided", values: { port: "out" }, svc: service("log on out, redeliver on §out") },
  { name: "order none where it appends", code: "type.log_excludes", values: { port: "out", with: "order none" }, svc: service("log on §out", append(["  queue 1", "  queue 1\n  order none"])) },
  { name: "an append that is answered", code: "type.log_append_contract", values: { port: "out", contract: "Append", message: "Taken" }, svc: service("log on out", { ...append(["message Put(b: Body)", "message Put(b: Body)\n  message Taken"], ["Open ? Put -> Open", "Open ? Put -> Sent  §Sent ! Taken -> Open"]), ...ONE }) },
  { name: "an append with a timeout", code: "type.log_append_contract", values: { port: "out", contract: "Append", message: "Late" }, svc: service("log on out", { ...append(["message Put(b: Body)", "message Put(b: Body)\n  message Late"], ["Open ? Put -> Open", "Open ? Put -> Sent  §Sent after 1min ? Late -> Done"]), ...TIMER, ...ONE }) },
  { name: "an append with a request clause", code: "type.log_append_contract", values: { port: "out", contract: "Append", message: "Put" }, svc: service("log on §out", { ...append(["message Put(b: Body)", "message Put(b: Body)\n  message Taken\n  message Late"], ["  queue 1", "  request Put -> Taken within 1s else Late\n  queue 1"], ["Open ? Put -> Open", "Open ? Put -> Sent  Sent ! Taken -> Open  Sent ! Late -> Open"]), ...TIMER }) },
  { name: "an append with a read", code: "type.log_append_contract", values: { port: "out", contract: "Append", message: "Size" }, svc: service("log on §out", append(["message Put(b: Body)", "message Put(b: Body)\n  read Size: int[0..3]"])) },
  { name: "an append of Truncated", code: "type.log_append_contract", values: { port: "out", contract: "Append", message: "Truncated" }, svc: service("log on out", append(["message Put(b: Body)", "message Put(b: Body)\n  §message Truncated"], ["Open ? Put -> Open", "Open ? Put -> Open  Open ? Truncated -> Open"])) },
  { name: "no key where it appends", code: "type.broker_port_needs_key", values: { port: "out", contract: "Append" }, svc: service("log on §out", append(["  key m: MsgKey\n", ""])) },
  { name: "a hidden key where it appends", code: "type.broker_port_needs_key", values: { port: "out", contract: "Append" }, svc: service("log on §out", append(["key m: MsgKey", "key exchange"])) },
  { name: "no key where it reads", code: "type.broker_port_needs_key", values: { port: "jobs", contract: "Entries" }, svc: service("log on §jobs", entries(["  key m: MsgKey\n", ""])) },
  { name: "no Ack where it reads", code: "type.broker_port_needs_message", values: { port: "jobs", contract: "Entries", message: "Ack" }, svc: service("log on §jobs", entries(["  message Ack\n", "  message Done\n"], ["Working ! Ack -> Done", "Working ! Done -> End"])) },
  { name: "a second message before the Ack", code: "type.broker_second_message", values: { port: "jobs", contract: "Entries", state: "Working", message: "Entry", first: "Entry" }, svc: service("log on jobs", entries(["Working ! Nack -> Ready", "Working ! Nack -> Ready  §Working ? Entry -> Working"])) },
  { name: "twice where it reads", code: "type.duplicate_broker_fault", values: { port: "jobs" }, svc: service("log on jobs, log on §jobs") },
  { name: "twice where it appends", code: "type.duplicate_broker_fault", values: { port: "out" }, svc: service("log on out, §out") },
  { name: "no such port", code: "type.unknown_port", values: { port: "other" }, svc: service("log on §other") },
  { name: "no port", code: "syntax.broker_needs_ports", values: undefined, svc: service("log §on") },
  { name: "max where an append can stay open", code: "type.keyed_port_needs_max", values: { port: "out" }, svc: service(BOTH, { ...append(["Open ? Put -> Open", "Open ? Put -> More  More ? Put -> Open"]), out: "§requires out: Append" }) },
];
/** A component for any of those services: it takes each message that it can be sent, and answers what it reads */
function takes(svc: string): string {
  const { decls } = parse(svc, "service"), ports = decls.find((d) => d.kind === "service")!.ports;
  return `component Any for Copy per m: MsgKey {\n${ports.flatMap((p) => {
    const c = decls.find((d) => d.kind === "contract" && d.name === p.contract), dir = p.provided ? "?" : "!";
    if (c?.kind !== "contract") return [];
    const read = (c.reads ?? []).filter(() => p.provided).map((x) => `  read ${x.name} = 0\n`);
    return [...read, ...c.messages.filter((m) => c.transitions.some((x) => x.msg === m.name && x.dir === dir)).map((m) => `  on ${p.name}?${m.name}${m.fields.length ? `(${m.fields.map((_f, k) => `f${k}`).join(", ")})` : ""} { ${p.provided && c.messages.some((x) => x.name === "Ack") ? `send ${p.name}!Ack ` : ""}}\n`)];
  }).join("")}}\n`;
}
/** What is wrong with the answer to the program of `r`, or null. `met` is told whether there was an error at all */
function ruleBad(r: Rule, check: Check = plain, met?: (error: boolean) => void): string | null {
  const at = r.svc.indexOf("§"), svc = r.svc.replace("§", ""), before = r.svc.slice(0, at).split("\n");
  if (at < 0 || svc.includes("§")) throw new Error(`log-port: one § in '${r.name}'`);
  let comp = COPY; try { comp = takes(svc); } catch { /* (a syntax error, which is what the rule is about) */ }
  const v = check(svc, comp, { maxStates: 2000 });
  met?.(v.result === "error");
  if (v.result !== "error") return `no error: ${v.result}`;
  const e = v.errors[0] as unknown as Obj;
  const want = { code: r.code, values: r.values, line: before.length, column: before.at(-1)!.length + 1 }, got = { code: e.code, values: e.values, line: e.line, column: e.column };
  return JSON.stringify(want) === JSON.stringify(got) ? null : `${JSON.stringify(got)} ${String(e.message)}, and not ${JSON.stringify(want)}`;
}
/** Programs beside the rules, that none of them refuses */
const TWO = COPY.replace("Entry(b)", "Entry(b, _)");
const fine: [name: string, svc: string, comp?: string][] = [
  ["a log on both sides", service(BOTH)],
  ["named in one fault", service("log on jobs, out")],
  ["faults on each port, which leave the append out", service(`${BOTH}, loss 0, dup 0, reorder 0`)],
  ["loss, dup and reorder where it reads", service(`${BOTH}, loss 0 on jobs, dup 0 on jobs, reorder 0 on jobs`)],
  ["an instant, Truncated and no Nack", service(BOTH, { ...entries(DATED("by: time[0s..1h]"), ["  message Nack\n", ""], LOOSE), ...TIMER }), TWO],
  ["a timeline value, Truncated and no Nack", service(BOTH, entries(DATED("h: H[0..3]"), ["  message Nack\n", ""], LOOSE)), TWO],
  ["a date without a window, and a Nack", service(BOTH, entries(DATED("d: Day"))), TWO],
  ["a port and a contract named log", swap(service(BOTH), ["log on jobs, log on out", "log on log, log on out"], ["provides jobs: Entries", "provides log: Entries"]), COPY.replaceAll("jobs", "log")],
  ["max, where nothing stays open", service(BOTH, { out: "requires out: Append max 1" })],
];

// ------------------------------------------------------------------ reads: the model of `redeliver`
/** The program without what a log excludes, and without the properties of a message that is given up */
const without = (svc: string) => svc.replace(/^ *(property|goal) .*~DeadLetter.*$/gm, "").replace(/,\s*dead_letter \d+ on \w+(, \w+)*(?=\s*[,}])/g, "").replace(/dead_letter \d+ on \w+(, \w+)*\s*,\s*/g, "").replace(/\bdedup\b/g, "").replace(/^\s*order none\s*$/gm, "").replace(/\border none\b/g, "");
const withLog = (svc: string) => svc.replace(/\bredeliver on\b/g, "log on");
/** A result without the rows of a log, and without the advice that it has to have `dup` and `dead_letter` */
const LOG_ROWS = ["log_in_order", "log_gap_told", "append_taken"];
function bare(r: OracleResult): string {
  const o = JSON.parse(JSON.stringify(r)) as Obj;
  if (Array.isArray(o.assumes)) o.assumes = (o.assumes as Obj[]).filter((a) => !LOG_ROWS.includes(String(a.assumption)));
  delete o.warnings; delete o.warning_codes;
  // (the word is in the text of one result)
  if (typeof o.reason === "string") o.reason = o.reason.replace("with 'log'", "with 'redeliver'");
  return JSON.stringify(o);
}
/** The texts of a run with a log in the words of one with a broker: who keeps the message, and that it gives it again. A run with a log that names a broker is left as it is, and is found */
const inBrokerWords = (text: string) => (/\bthe broker of '|\bits broker kept|\bbefore the broker takes |\bdelivers again /.test(text) ? `a broker is named: ${text}` : text.replace(/\bthe log of ('[^']*') gives ((?:(?! again).)*) again, not acknowledged \(log\)/g, "the broker of $1 delivers again $2, not acknowledged (redeliver)")
  .replace(/\bthe log of '/g, "the broker of '").replace(/\bits log kept/g, "its broker kept").replace(/\bbefore the log takes/g, "before the broker takes"));
type Form = [name: string, opts: CheckOptions];
const FORMS: Form[] = [["the search", {}], ["every order", { everyOrder: true }], ["--brokers reference", { brokers: "reference" }], ["--brokers native", { brokers: "native" }], ["--accelerate", { accelerate: true }], ["--engine bdd", { engine: "bdd" }]];
const MAX = 3000;
interface Read { name: string; svc: string; comp: string }
function readPrograms(count: number): Read[] {
  const all = [...corpus().filter((p) => p.service.broker), ...brokerPrograms()].map(({ name, svc, comp }) => ({ name, svc, comp }));
  for (let s = 1; s <= count; s++) { const g = generateBroker(s, { time: 0.2 }); all.push({ name: `random ${s}`, svc: g.svc, comp: g.comp }); }
  const seen = new Set<string>();
  return all.flatMap((p) => { const svc = without(p.svc), k = `${svc}\n---\n${p.comp}`; if (seen.has(k) || !/\bredeliver on\b/.test(svc)) return []; seen.add(k); return [{ ...p, svc }]; });
}
/** What differs between `redeliver` and `log` in the forms given, or null; `met` counts */
function readBad(p: Read, check: Check, forms: Form[], met?: Record<string, number>): string | null {
  const count = (k: string) => { if (met) met[k] = (met[k] ?? 0) + 1; };
  for (const [form, opts] of forms) {
    const a = check(p.svc, p.comp, { maxStates: MAX, ...opts }), b = check(withLog(p.svc), p.comp, { maxStates: MAX, ...opts });
    if (b.result === "error" && a.result !== "error" && b.errors[0].code === "type.log_window") { count("with a window, refused"); return null; }
    if (a.result === "error") { count(`refused alike: ${a.errors[0].code}`); if (b.result !== "error" || a.errors[0].code !== b.errors[0].code) return `${form}: ${JSON.stringify(a).slice(0, 200)} and ${JSON.stringify(b).slice(0, 200)}`; if (!a.errors[0].code?.startsWith("limit") && opts.engine === undefined) return null; continue; }
    if (bare(a) !== inBrokerWords(bare(b))) return `${form}: ${bare(a).slice(0, 300)} and ${bare(b).slice(0, 300)}`;
    count(`${form}: ${a.result}`);
    if (form === "the search" && a.result === "violation") {
      const ra = runComponent(p.svc, p.comp, { trace: JSON.parse(JSON.stringify(a.steps)) }), rb = runComponent(withLog(p.svc), p.comp, { trace: JSON.parse(JSON.stringify(a.steps)) });
      if (JSON.stringify(ra) !== inBrokerWords(JSON.stringify(rb))) return `viz run: ${JSON.stringify(ra).slice(0, 300)} and ${JSON.stringify(rb).slice(0, 300)}`;
      count("viz run, the counterexample");
    }
    if (form === "the search") {
      const [ra, rb] = [p.svc, withLog(p.svc)].map((s) => JSON.stringify(runComponent(s, p.comp, { seed: 7, steps: 25 })));
      if (ra !== inBrokerWords(rb)) return `viz run by chance: ${ra.slice(0, 300)} and ${rb.slice(0, 300)}`;
      count("viz run, by chance");
    }
  }
  return null;
}

// ------------------------------------------------------------------ appends: W1 against a reference
/** Small programs that append: one or two messages or parts of one, to their own key and to others, from each handler; `per` the key or not */
export function generateAppend(seed: number): { svc: string; comp: string } {
  let a = (seed * 7919 + 13) >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), a | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)], chance = (p: number) => next() < p;
  const body = pick(["opaque", "int[0..1]", "int[0..0]"]), per = chance(0.5), plainIn = !per && chance(0.3), two = chance(0.5), max = pick([1, 1, 2]);
  const protocol = two ? pick(["Open ? Head -> In  In ? Put -> In  In ? End -> Open", "Open ? Head -> In  In ? Put -> Open  In ? End -> Done", "Open ? Put -> Open  Open ? Head -> In  In ? End -> Open", "Open ? Head -> In  In ? End -> In  In ? Put -> Done"])
    : pick(["Open ? Put -> Open", "Open ? Put -> Done", "Open ? Put -> Mid  Mid ? Put -> Open"]);
  const held = /In|Mid/.test(protocol), read = plainIn ? "" : pick(["log on jobs, ", "log on jobs, ", "redeliver on jobs, ", ""]);
  const sends = () => Array.from({ length: pick([0, 1, 1, 2]) }, () => `send out[${per ? "m" : plainIn ? "x" : pick(["m", "m", "x"])}]!${two ? pick(["Head", "Put(b)", "End"]) : "Put(b)"}`).map((s) => (plainIn || s.includes("[x]") ? `if x != none { ${s} }` : s)).join("  ");
  const props = ["property once: jobs?Entry(_) precedes each out!Put(_)", "property few: per jobs!Ack: at_most 1 out!Put", "property same: jobs?Entry(b) precedes each out!Put(b)", ...(two ? ["property parts: out!Head precedes each out!End"] : [])].filter(() => chance(0.4));
  const svc = `type MsgKey = opaque\ntype Body = ${body}
contract Entries { ${plainIn ? "" : "key m: MsgKey  "}message Entry(b: Body)  message Ack  message Nack  queue 1  protocol { initial Ready  Ready ? Entry -> Working  Working ! Ack -> ${plainIn ? "Ready" : pick(["Done", "Ready"])}  Working ! Nack -> Ready } }
contract Append { key m: MsgKey  message Put(b: Body)  ${two ? "message Head  message End  " : ""}queue 1  protocol { initial Open  ${protocol} } }
${plainIn ? "contract Name { message Is(k: MsgKey)  queue 1  protocol { initial I  I ? Is -> I } }\n" : ""}service Copy {
  provides jobs: Entries${plainIn || per ? "" : ` max ${pick([1, 2])}`}
  ${plainIn ? "provides name: Name\n  " : ""}requires out: Append${held ? ` max ${max}` : ""}
  external ok(b: Body): bool
  ${props.join("\n  ")}
  faults { ${read}log on out${chance(0.2) && !plainIn ? ", dup 1" : ""} }
}
`;
  const key = per || plainIn ? "" : "[m]", step = () => pick([sends(), `if ok(b) { ${sends()} } else { ${sends()} }`]), answer = () => pick([`send jobs${key}!Ack`, `send jobs${key}!Ack`, `send jobs${key}!Nack`, `if ok(b) { send jobs${key}!Ack } else { send jobs${key}!Nack }`]);
  const comp = `component Map for Copy${per ? " per m: MsgKey" : ""} {
  ${per ? "" : "var x: MsgKey\n  "}on jobs${key}?Entry(b) { ${step()}  ${answer()}${per || plainIn ? "" : pick(["", "  x = m"])} }
  ${plainIn ? "on name?Is(k) { x = k }\n" : ""}}
`;
  return { svc, comp };
}
/** Programs of the same kind, each for what chance does not meet: an append that is over at once beside one that is open, and a conversation of three messages */
const append3 = (protocol: string, max: number, steps: string) => ({ svc: `type MsgKey = opaque\ntype Body = int[0..0]
contract Entries { key m: MsgKey  message Entry(b: Body)  message Ack  message Nack  queue 1  protocol { initial Ready  Ready ? Entry -> Working  Working ! Ack -> Ready  Working ! Nack -> Ready } }
contract Append { key m: MsgKey  message Put(b: Body)  message Head  message End  queue 1  protocol { initial Open  ${protocol} } }
service Copy {
  provides jobs: Entries max 1
  requires out: Append max ${max}
  faults { redeliver on jobs, log on out }
}
`, comp: `component Map for Copy {\n  var x: MsgKey\n  var n: int[0..3] = 0\n  on jobs[m]?Entry(b) { ${steps}  send jobs[m]!Ack }\n}\n` });
const DIRECTED: [string, { svc: string; comp: string }, string][] = [
  ["one that is over at once takes no place beside one that is open", append3("Open ? Put -> Open  Open ? Head -> In  In ? End -> Open", 1, "if n == 0 { n = 1  x = m  send out[m]!Head } else if m != x { send out[m]!Put(b) }"), "proved"],
  ["a second one that stays open has no place", append3("Open ? Put -> Open  Open ? Head -> In  In ? End -> Open", 1, "if n == 0 { n = 1  x = m  send out[m]!Head } else if m != x { send out[m]!Head }"), "too_many_conversations"],
  ["three messages, one in each step", append3("Open ? Head -> In  In ? Put -> Out  Out ? End -> Open", 1, "if n == 0 { n = 1  x = m  send out[m]!Head } else if n == 1 { n = 2  send out[x]!Put(b) } else if n == 2 { n = 0  send out[x]!End }"), "proved"],
  ["three messages, two in one step", append3("Open ? Head -> In  In ? Put -> Out  Out ? End -> Open", 1, "if n == 0 { n = 1  x = m  send out[m]!Head  send out[m]!Put(b) } else if n == 1 { n = 0  send out[x]!End  send out[m]!Head  send out[m]!Put(b)  send out[m]!End }"), "proved"],
];
/** What the word hides of today's port (docs/design/log-proof.md, 8.1), and nothing else: a program for each of the three, whose failure is only that what it sends waits to be taken */
const waits = (out: string, steps: string) => ({ svc: `type MsgKey = opaque\ntype Body = opaque
contract Entries { key m: MsgKey  message Entry(b: Body)  message Ack  queue 1  protocol { initial Ready  Ready ? Entry -> Working  Working ! Ack -> Done } }
contract Append { key m: MsgKey  message Put(b: Body)  ${out} }
service Copy {
  provides jobs: Entries max 1
  requires out: Append max 1
  faults { redeliver on jobs, log on out }
}
`, comp: `component Map for Copy {\n  on jobs[m]?Entry(b) { ${steps}  send jobs[m]!Ack }\n}\n` });
const HIDDEN: [failure: string, { svc: string; comp: string }][] = [
  ["queue_full", waits("queue 1  protocol { initial Open  Open ? Put -> Open }", "send out[m]!Put(b)  send out[m]!Put(b)")],
  ["too_many_conversations", waits("queue 9  protocol { initial Open  Open ? Put -> Open }", "send out[m]!Put(b)")],
  ["send_outside_protocol", waits("queue 9  protocol { initial Open  Open ? Put -> Done }", "send out[m]!Put(b)  send out[m]!Put(b)")],
];
const hiddenBad = (check: Check) => (i: number): string | null => { const [want, g] = HIDDEN[i], a = check(g.svc, g.comp, {}), b = check(g.svc.replace(", log on out", ""), g.comp, {}) as unknown as Obj; return a.result === "proved" && b.kind === want ? null : `with the word ${a.result}, without it ${String(b.kind ?? b.result)}`; };
/** The reference: `p` is the program without the word on `out`, with room for all. At the end of each step the peer takes what is on its way, and a conversation at the start of the
 *  contract is not there. An end is the start, in its contract: a second message of the step opens the conversation again. `max` is asked of the events, one by one, by what the contract says */
class AtOnce extends Explorer {
  private readonly out: number;
  constructor(p: Program, private readonly max: number) { super(p); this.out = p.service.ports.findIndex((x) => x.name === "out"); }
  override successors(s: State) {
    const ct = this.p.service.ports[this.out].contract, over = (st: string) => st === ct.initial || !ct.trans.get(st)!.size;
    return super.successors(s).map((x): ReturnType<Explorer["successors"]>[number] => {
      const at = new Map(s.cv![this.out].map((c) => [c.k, c.mv]));
      for (const e of x.events) if (e.port === "out" && e.dir === "!") {
        const k = this.sem.kind[this.out] === "keyed" ? e.key! : s.ik!, to = ct.trans.get(at.get(k) ?? ct.initial)!.get(`?${e.msg}`);
        if (to === undefined) break; // (outside the protocol: the step says so)
        if (!at.has(k) && !over(to) && at.size >= this.max) return { ...x, out: { k: "violation" as const, what: "too_many_conversations" } };
        if (over(to)) at.delete(k); else at.set(k, to);
      }
      if (x.out.k !== "edge") return x;
      // (in the order in which they were opened)
      const t = x.out.to, order = [...at.keys()], cv = t.cv!.map((cs, i) => (i !== this.out ? cs : cs.flatMap((c) => (over(c.mv) ? [] : [{ ...c, ev: c.mv, co: [] }])).sort((c, d) => order.indexOf(c.k) - order.indexOf(d.k))));
      // (what the conversations just forgotten had the only name of goes too, as at the end of any step)
      const to: State = structuredClone({ ...t, cv }), sem = this.sem as unknown as { kinds(s: State): boolean };
      if (this.p.service.broker && sem.kinds(to)) this.sem.tidy(to);
      return { ...x, out: { k: "edge" as const, to } };
    });
  }
}
/** The explorer, and the most messages that one step of the graph sends on each port */
class Counted extends Explorer {
  readonly top = new Map<string, number>();
  override successors(s: State) {
    const l = super.successors(s);
    for (const x of l) { const n = new Map<string, number>(); for (const e of x.events) if (e.dir === "!") n.set(e.port, (n.get(e.port) ?? 0) + 1); for (const [p, k] of n) this.top.set(p, Math.max(k, this.top.get(p) ?? 0)); }
    return l;
  }
}
/** Each port that appends has a bound, which no step of the graph is above; `met`: how near it is */
function mostBad(x: Counted, met?: (most: number, seen: number) => void): string | null {
  for (const p of x.p.service.ports) {
    const seen = x.top.get(p.name) ?? 0;
    if (!p.append) { if (p.most !== undefined) return `port '${p.name}', which does not append, has most ${p.most}`; continue; }
    if (p.most === undefined || p.most < seen) return `most on '${p.name}' is ${p.most}, and a step sends ${seen}`;
    met?.(p.most, seen);
  }
  return null;
}
const edges = (g: Graph) => JSON.stringify(g.nodes.map((x, i) => [g.keys[i], x.check, x.goals, x.outs]));
interface Appends { nodes: number; result: string; most: [number, number][] }
/** What differs between W1 and the reference on the graph of a program, or null; and between that graph and what `check` counts */
function appendBad(svc: string, comp: string, check: Check, Sem: typeof Semantics, met?: (x: Appends) => void): string | null {
  const max = Number(/requires out: Append max (\d+)/.exec(svc)?.[1] ?? 1), roomy = (s: string) => s.replace(/requires out: Append( max \d+)?/, "requires out: Append max 9").replace(/(contract Append .*?)queue 1(.*)/, (_m, x: string, y: string) => `${x}queue 9${y.replaceAll("-> Done", "-> Open")}`).replace(/faults \{ (.*) \}/, (_m, x: string) => { const fs = x.split(", ").filter((y) => y !== "log on out"); return fs.length ? `faults { ${fs.join(", ")} }` : ""; });
  const dup = /, dup 1/.test(svc), ref = dup ? roomy(svc).replace("dup 1", "dup 1 on jobs") : roomy(svc);
  const x = new Counted(load("with the word", svc, comp), Sem), a = graph(x, 4000), b = graph(new AtOnce(load("without it", ref, comp), max), 4000);
  if (!a || !b) return a === b ? null : "one of the two graphs is larger than 4000 states";
  if (edges(a) !== edges(b)) { const i = a.nodes.findIndex((_x, k) => JSON.stringify([a.keys[k], a.nodes[k]]) !== JSON.stringify([b.keys[k], b.nodes[k]])); return `the graphs have ${a.keys.length} and ${b.keys.length} states; state ${i}: ${JSON.stringify([a.keys[i], a.nodes[i]]).slice(0, 500)} and ${JSON.stringify([b.keys[i], b.nodes[i]]).slice(0, 500)}`; }
  const near: [number, number][] = [], low = mostBad(x, (...y) => { near.push(y); });
  if (low) return low;
  const bad = a.nodes.some((x) => x.check || x.outs.some((o) => o.to < 0)), sound = [...new Set(a.nodes.flatMap((x) => [x.check, ...x.outs.filter((o) => o.to < 0).map((o) => o.obs)]).filter(Boolean))];
  for (const [form, opts] of FORMS) {
    if (opts.engine) continue;
    const v = check(svc, comp, { maxStates: 20000, ...opts });
    const got = v.result === "violation" ? `${v.kind}${v.property !== undefined ? ` of ${v.property}` : ""}` : v.result === "error" ? v.errors[0].message : v.result;
    if (bad ? !sound.includes(got) : got !== "proved" || (form !== "--brokers native" && (v as { states: number }).states !== a.keys.length)) return `${form}: ${got}, ${(v as { states?: number }).states} states; the graph has ${a.keys.length} states and ${sound.join(", ") || "nothing wrong"}`;
    if (v.result === "violation") { const w = runComponent(svc, comp, { trace: JSON.parse(JSON.stringify(v.steps)) }) as Obj; if (w.result !== "violation" || w.kind !== v.kind || w.property !== v.property) return `viz run: ${JSON.stringify(w).slice(0, 300)}, and not ${got}`; }
    if (form === "the search") met?.({ nodes: a.keys.length, result: got, most: near });
  }
  return null;
}

// ------------------------------------------------------------------ the generated service, and the runtimes
/** `most` of the ports `out` and `log`, where a step is a loop, a branch or a timer. `seen`: the most that a step of the graph sends on them, where the graph is small */
const LOOPS: [name: string, body: string, most: [number, number], seen?: [number, number]][] = [
  ["nothing", "", [0, 0], [0, 0]],
  ["the longer of two branches", "if ok(b) { send out[m]!Put(b) } else { send out[m]!Put(b)  send out[m]!Put(b)  send log[m]!Put(b) }", [2, 1], [2, 1]],
  ["each port by itself", "if ok(b) { send out[m]!Put(b) } else { send log[m]!Put(b)  send log[m]!Put(b) }", [1, 2], [1, 2]],
  ["a loop over a set, and one after it", "add m to held  for k in held { send out[k]!Put(b) }  send out[m]!Put(b)", [3, 0], [3, 0]],
  ["a branch in a loop", "add m to held  for k in held { if ok(b) { send out[k]!Put(b) } else { send log[k]!Put(b)  send log[k]!Put(b) } }", [2, 4], [2, 4]],
  ["a loop in a loop", "add m to held  many[m] = { n: 0 }  for k in held { for j in many { send out[j]!Put(b) }  send log[k]!Put(b) }", [6, 2]],
  ["guards that exclude each other are not seen", "if m in held { send out[m]!Put(b) }  if not (m in held) { send out[m]!Put(b) }", [2, 0], [1, 0]],
];
const loop = (body: string) => ({ svc: `type MsgKey = opaque\ntype Body = int[0..0]
contract Entries { key m: MsgKey  message Entry(b: Body)  message Ack  queue 1  protocol { initial Ready  Ready ? Entry -> Working  Working ! Ack -> Ready } }
contract Append { key m: MsgKey  message Put(b: Body)  queue 1  protocol { initial Open  Open ? Put -> Open } }
service Copy {
  provides jobs: Entries max 1
  requires out: Append
  requires log: Append
  external ok(b: Body): bool
  faults { log on jobs, log on out, log on log }
}
`, comp: `component Map for Copy {\n  var held: set MsgKey max 2\n  var many: map MsgKey -> { n: int[0..1] } max 3\n  on jobs[m]?Entry(b) { ${body}  send jobs[m]!Ack }\n}\n` });
const loopBad = (build: typeof buildModel, Sem: typeof Semantics) => (i: number): string | null => {
  const [, body, want, seen] = LOOPS[i], g = loop(body), ps = build(parse(g.svc, "service"), parse(g.comp, "component")).service.ports, got = ["out", "log"].map((p) => ps.find((x) => x.name === p)!.most);
  if (JSON.stringify(got) !== JSON.stringify(want)) return `most ${JSON.stringify(got)}, and not ${JSON.stringify(want)}`;
  if (!seen) return null;
  const x = new Counted(load("a loop", g.svc, g.comp), Sem);
  if (!graph(x, 4000)) return "more than 4000 states";
  const top = ["out", "log"].map((p) => x.top.get(p) ?? 0);
  return mostBad(x) ?? (JSON.stringify(top) === JSON.stringify(seen) ? null : `a step sends ${JSON.stringify(top)}, and not ${JSON.stringify(seen)}`);
};
/** Two handlers: the bound is that of the one that sends more, whichever comes first */
const twoBad = (build: typeof buildModel): string | null => { const { svc, comp } = loop("send out[m]!Put(b)"), got = build(parse(svc.replace("message Ack  queue", "message Other  message Ack  queue").replace("-> Working  Working", "-> Working  Ready ? Other -> Working  Working"), "service"), parse(comp.replace(/\}\n$/, "  on jobs[m]?Other { send out[m]!Put(0)  send out[m]!Put(0)  send jobs[m]!Ack }\n}\n"), "component")).service.ports.find((p) => p.name === "out")!.most; return got === 2 ? null : `most ${got}, and not 2`; };
/** Every transition of a program in the runtime, each step as the model has it */
async function playBad(svc: string, comp: string, dir: string, name: string, R: typeof Runtime, met?: (traces: number) => void): Promise<string | null> {
  const pair = loadFiles(svc, comp), gen = await loadGenerated(pair, dir, name), all = traces(pair, 2000);
  for (const t of all.traces) { const bad = await compareAppends(pair, t, inProcess(gen, pair.service, "e", R)); if (bad) return `${t.target}: ${bad}`; }
  met?.(all.traces.length);
  return null;
}
/** The code and the port of the refusal of a program by a runtime that has no log, or "it runs" */
async function refusal(f: () => unknown): Promise<string> {
  try { const x = await f(); await (x as { close?: () => Promise<void> }).close?.(); return "it runs"; } catch (e) { const x = e as RuntimeError; return `${x.code} ${JSON.stringify(x.coded?.values ?? null)}`; }
}
async function refusals(dir: string, make: { serve: typeof serveHttp; Durable: typeof DurableRuntime; describe: typeof describe }): Promise<[string, string, string][]> {
  const { serve, Durable } = make, both = await loadGenerated(loadFiles(service(BOTH), COPY), dir, "both"), reads = await loadGenerated(loadFiles(service("log on jobs"), COPY), dir, "reads"), none = await loadGenerated(loadFiles(service("redeliver on jobs"), COPY), dir, "none"), appends = await loadGenerated(loadFiles(service("redeliver on jobs, log on out"), COPY), dir, "appends");
  const ask = { port: 0, peers: {} }, durable = (g: unknown) => refusal(() => { new Durable(g as never, { store: {} as never, generation: 1 } as never); return {}; }), no = (port: string) => `runtime.log_unsupported {"port":"${port}"}`;
  return [
    ["serveHttp, of a program that appends", await refusal(() => serve(both, {} as never, ask)), no("out")], ["serveHttp, of one that only reads", await refusal(() => serve(reads, { externals: {} } as never, ask)), "it runs"],
    ["the durable runtime, of a program that appends and reads", await durable(both), no("jobs")], ["the durable runtime, of one that only reads", await durable(reads), no("jobs")], ["the durable runtime, of one without a log", await durable(none), "it runs"],
    ["the durable runtime, of one that only appends", await durable(appends), no("out")],
    ...([["serveHttp", "log on jobs, log on out", "out"], ["serveHttp", "log on jobs", ""], ["serveDurable", "log on jobs", "jobs"], ["serveDurable", "redeliver on jobs, log on out", "out"], ["serveDurable", "redeliver on jobs", ""]] as const).map(([adapter, faults, port]): [string, string, string] => {
      const d = make.describe(service(faults), COPY, adapter), e = d.result === "error" ? d.errors[0] : undefined;
      return [`viz openapi for ${adapter}, of one with '${faults}'`, e ? `${e.code} ${JSON.stringify(e.values)} ${e.line === service(faults).split("\n").findIndex((l) => l.includes(`${port}: `)) + 1}` : d.result, port ? `gen.openapi_not_served {"port":"${port}","adapter":"${adapter}"} true` : "described"];
    }),
  ];
}

// ------------------------------------------------------------------ the copy
const KEEP = `component Map for Copy per m: MsgKey {
  on jobs?Entry(b) { if keep(b) { send out[m]!Entry(b) }  send jobs!Ack }
  on jobs?Truncated { send jobs!Ack }
}
`;
const copyService = `${STD}
service Copy {
  provides jobs: Entries
  requires out: Append
  external keep(b: Body): bool
  property once: jobs?Entry(_) precedes each out!Entry(_)
  property once_for_an_ack: per jobs!Ack: at_most 1 out!Entry
  property from_the_input: jobs?Entry(b) precedes each out!Entry(b)
  faults { log on jobs, log on out }
}
`;
const copies: [name: string, comp: string, want: string][] = [
  ["as it is", KEEP, "proved"],
  ["what is appended is not of the input", swap(KEEP, ["send out[m]!Entry(b)", "send out[m]!Entry(new)"]), "from_the_input"],
  ["the input is refused after the append", swap(KEEP, ["!Entry(b) }  send jobs!Ack }", "!Entry(b) }  if keep(b) { send jobs!Ack } else { send jobs!Nack } }"]), "once_for_an_ack"],
  ["two for one", swap(KEEP, ["send out[m]!Entry(b) }", "send out[m]!Entry(b)  send out[m]!Entry(b) }"]), "once"],
  ["a gap is copied as an entry", swap(KEEP, ["jobs?Truncated { send jobs!Ack", "jobs?Truncated { send out[m]!Entry(new)  send jobs!Ack"]), "once"],
];
/** What the spec and the tour say of the copy: with the `Ack` in the step of the append, a second append needs a second message; with the `Ack` in a later step it does not, and no rule about the `Ack` tells. Of the counterexample to "one
 *  append at most": how many messages the log has had by then, and the result of the rule about the `Ack` */
function appendsOf(later: boolean): string {
  const s = (property: string) => `${STD}
contract Tick { key m: MsgKey  message Go  queue 1  protocol { initial I  I ? Go -> I } }
service Copy {
  provides jobs: Entries
  ${later ? "provides tick: Tick" : ""}
  requires out: Append
  property p: ${property}
  faults { log on jobs, log on out }
}
`, c = later ? `component Map for Copy per m: MsgKey {
  var busy: bool = false
  on jobs?Entry(b) { send out[m]!Entry(b)  busy = true }
  on jobs?Truncated { send jobs!Ack }
  on tick?Go { if busy { busy = false  send jobs!Ack } }
}
` : swap(KEEP, ["if keep(b) { send out[m]!Entry(b) }", "send out[m]!Entry(b)"]);
  const one = plain(s("at_most 1 out!Entry"), c, {}) as unknown as Obj, acks = plain(s("per jobs!Ack: at_most 1 out!Entry"), c, {}) as unknown as Obj;
  const sent = ((one.steps ?? []) as { action?: string }[]).filter((x) => /^client of 'jobs' sends Entry/.test(x.action ?? "")).length;
  return `${String(one.result)} after ${sent} sent, ${String(acks.result)}`;
}
const copyBad = (check: Check) => (i: number): string | null => { const [, comp, want] = copies[i], v = check(copyService, comp, {}) as unknown as Obj, got = v.result === "violation" ? v.property : v.result; return got === want ? null : `${String(got)} ${String((v as { errors?: Obj[] }).errors?.[0]?.message ?? "")}, and not ${want}`; };

// ------------------------------------------------------------------ the rows
/** A component that is right only if nothing of a key comes between a message that it refused and the same message again */
const BELL = service("log on jobs", { out: "requires bell: Bell\n  external pay(b: Body): bool\n  property never_lost: never bell!Lost", append: "contract Bell { message Lost  queue 1  protocol { initial I  I ? Lost -> I } }" });
const PAY = `component Pay for Copy per m: MsgKey {
  var half: bool = false
  on jobs?Entry(b) { if pay(b) { half = false  send jobs!Ack } else { half = true  send jobs!Nack } }
  on jobs?Truncated { if half { send bell!Lost }  send jobs!Ack }
}
`;
/** What the component sends, and what the host is told, when a reader hands over these messages of one key, in this order, each after the answer to the one before; `pays`: the answers of `pay` */
async function read(dir: string, name: string, say: [id: string, msg: string, values: unknown[]][], pays: boolean[]): Promise<{ sent: string; told: string }> {
  const gen = await loadGenerated(loadFiles(BELL, PAY), dir, name), sent: string[] = [], told: string[] = [];
  let out: { port: string; msg: string; id: string }[] = [];
  const rt = new Runtime(gen as never, {
    externals: { pay: () => pays.shift()! }, output: (o) => { out.push(o); },
    onBreach: (_e, b) => { told.push(...b.map((x) => x.split(":")[0].split(" ")[0])); }, onViolation: (_e, v) => { told.push(`${v.kind} ${v.property ?? ""}`.trim()); },
  });
  for (const [id, msg, values] of say) {
    const d = rt.receive("#k", "jobs", msg, values, { id, key: "#k" });
    if (d.outcome !== "received") told.push(d.outcome);
    for (const o of out) { sent.push(`${o.port}!${o.msg}`); rt.settle("#k", o.port, o.id); }
    out = [];
  }
  return { sent: sent.join(" "), told: told.join(" ") };
}
const readers: [name: string, say: [string, string, unknown[]][], sent: string, told: string][] = [
  ["it keeps the message that was refused, also when the log removes it, and tells the gap after it", [["0", "Entry", ["#a"]], ["0", "Entry", ["#a"]], ["3", "Truncated", []]], "jobs!Nack jobs!Ack jobs!Ack", ""],
  ["it tells a gap in the place of a message that the component has had and refused", [["0", "Entry", ["#a"]], ["3", "Truncated", []]], "jobs!Nack", "property never_lost message_replaced violation"],
];

/** The rows that a program has for a log, each with its ports, and what each has to say */
const ROWS: [name: string, svc: string, comp: string, rows: [string, string[], RegExp[]][]][] = [
  ["a log on both sides", service(BOTH), COPY, [["log_in_order", ["jobs"], [/behind jobs /, /kept until its Ack, also when the log removes it/, /answer to an earlier delivery changes nothing/, /A delivery that was rejected or deferred is none/, /The proof rests on this/]], ["log_gap_told", ["jobs"], [/On jobs, .* it hands over Truncated/, /one for all that are missing by then, no message in two of them/, /only for messages that the component has not had/, /No property rests on this/]], ["append_taken", ["out"], [/behind out /, /no failure that only the wait makes: a full queue there, too many conversations that are over .*, and a message that begins a key's next conversation/, /No property rests on this/]]]],
  ["it only appends", service("log on out"), COPY, [["append_taken", ["out"], []]]],
  ["it only reads", service("log on jobs"), COPY.replace("send out[m]!Put(b)  ", ""), [["log_in_order", ["jobs"], []], ["log_gap_told", ["jobs"], []]]],
  ["a contract without Truncated", service(BOTH, entries(["  message Truncated\n", ""], ["  Ready ? Truncated -> Working", ""])), COPY.replace(/ {2}on jobs\?Truncated.*\n/, ""), [["log_in_order", ["jobs"], []], ["log_gap_told", ["jobs"], [/wait for another, except for a place at the port \(max\) or for room in a log\. The log behind jobs, whose contract has no Truncated, removes no message that the component has not had/]], ["append_taken", ["out"], []]]],
  ["no log", service("redeliver on jobs"), COPY.replace("send out[m]!Put(b)  ", ""), []],
  ["with a clock", service(BOTH, { ...entries(DATED("by: time[0s..1h]"), ["  message Nack\n", ""], LOOSE), ...TIMER }), TWO, [["log_in_order", ["jobs"], []], ["log_gap_told", ["jobs"], [/No property rests on this/]], ["append_taken", ["out"], [/^(?!.*No property rests)/, /Only what is proved of a time rests on this: .* a `within` can be broken and a timer be later than its lag/]]]],
];
const rowsBad = (check: Check) => (i: number): string | null => {
  const [, svc, comp, want] = ROWS[i], v = check(svc, comp, {}) as unknown as Obj;
  if (v.result !== "proved") return `${String(v.result)} ${String((v.errors as Obj[] | undefined)?.[0]?.message ?? v.kind)}`;
  const all = (v.assumes ?? []) as { assumption: string; ports: string[]; text: string }[], got = all.filter((a) => LOG_ROWS.includes(a.assumption));
  if (all.slice(-got.length || all.length).some((a, k) => got.length && a !== got[k])) return "the rows of a log are not at the end";
  if (JSON.stringify(got.map((a) => [a.assumption, a.ports])) !== JSON.stringify(want.map(([a, p]) => [a, p]))) return JSON.stringify(got.map((a) => [a.assumption, a.ports]));
  return want.flatMap(([a, , says], k) => says.filter((x) => !x.test(got[k].text)).map((x) => `${a} does not say ${String(x)}: ${got[k].text}`))[0] ?? null;
};
/** What is said beside the verdict: a fault without `on` is not of a port that appends, and no advice is given that a log refuses */
const DURABLE = (faults: string) => service(faults, { ...entries(DATED("by: time[0s..1h]"), ["  message Nack\n", ""], LOOSE), ...TIMER }).replace("\nservice Copy {", "\nservice Copy durable {");
const ASIDE: [name: string, svc: string, want: string][] = [
  ["a fault of every port", service(`${BOTH}, dup 1`), '[["dup",["jobs"]]] []'],
  ["a durable service with a window", DURABLE(BOTH), "[] []"],
  ["the same without the word", DURABLE("redeliver on jobs"), '[] ["warning.durable_no_dup","warning.durable_no_dedup","warning.durable_no_dup","warning.durable_no_idempotent","warning.window_redelivered"]'],
];
const asideBad = (check: Check) => (i: number): string | null => {
  const [, svc, want] = ASIDE[i], comp = svc.includes("by: time") ? TWO : COPY, v = check(svc, want.includes("durable_no") ? comp.replace("send out[m]!Put(b)  ", "") : comp, {}) as unknown as Obj;
  const got = `${JSON.stringify(((v.faults ?? []) as Obj[]).map((f) => [f.fault, f.ports]))} ${JSON.stringify(((v.warning_codes ?? []) as Obj[]).map((w) => w.code))}`;
  return v.result === "proved" && got === want ? null : `${String(v.result)} ${String((v.errors as Obj[] | undefined)?.[0]?.message ?? v.detail ?? "")} ${got}, and not ${want}`;
};

// ------------------------------------------------------------------ an `Ack` in a later step
const TIMED = (field: string) => entries(DATED(field), ["  message Nack\n", ""], LOOSE), SOON = "  timer work\n", DONE = "  on jobs?Truncated { send jobs!Ack }\n", WORKS = "  on work { send jobs!Ack }\n";
const per = (body: string) => `component Map for Copy per m: MsgKey {\n${body}}\n`, AFTER = per(`${SOON}  on jobs?Entry(b, _) { start work after 50min }\n${DONE}${WORKS}`), keyed = (body: string) => `component Map for Copy {\n${body}}\n`;
const LATER = (field: string, word = "log on jobs", items = "") => service(word, { ...TIMED(field), items: TIMER.items + items }), HOUR = "by: time[0s..1h]";
const CHOICE = (a: string, b: string) => per(`${SOON}  on jobs?Entry(b, _) { if keep(b) { ${a} } else { ${b} } }\n${DONE}${WORKS}`), KEEPS = "  external keep(b: Body): bool\n";
const TICKED = (field: string, clock: string) => service("log on jobs", { ...TIMED(field), items: `  provides tick: Tick\n${clock}`, append: `${APPEND}\ncontract Tick { key m: MsgKey  message Go  queue 1  protocol { initial I  I ? Go -> I } }` });
const TICKS = per(`  var busy: bool = false\n  on jobs?Entry(b, _) { busy = true }\n${DONE}  on tick?Go { if busy { busy = false  send jobs!Ack } }\n`), MAX2 = (svc: string) => swap(svc, ["provides jobs: Entries", "provides jobs: Entries max 2"]);
/** Each with the fields of its warning, or null: it has none */
const LATE: [name: string, svc: string, comp: string, fields: string[] | null][] = [
  ["a timer sends it", LATER(HOUR), AFTER, ["Entry.by"]],
  ["a handler of another port sends it", TICKED(HOUR, TIMER.items), TICKS, ["Entry.by"]],
  ["one branch of the handler starts a timer", LATER(HOUR, undefined, KEEPS), CHOICE("send jobs!Ack", "start work after 50min"), ["Entry.by"]],
  ["each branch has it", LATER(HOUR, undefined, KEEPS), CHOICE("send jobs!Ack", "send jobs!Ack"), null],
  ["the step has it", LATER(HOUR), per(`  on jobs?Entry(b, _) { send jobs!Ack }\n${DONE}`), null],
  ["the step has it, and a timer that the component never starts has one too", LATER(HOUR), per(`${SOON}  on jobs?Entry(b, _) { send jobs!Ack }\n${DONE}${WORKS}`), null],
  ["it never comes", LATER(HOUR, undefined, KEEPS), CHOICE("send jobs!Ack", "").replace(WORKS, "  on work { }\n"), null],
  ["only Truncated has it later, which has no window", LATER(HOUR), per(`${SOON}  on jobs?Entry(b, _) { send jobs!Ack }\n  on jobs?Truncated { start work after 50min }\n${WORKS}`), null],
  ["the key of the message", MAX2(LATER(HOUR)), keyed("  on jobs[k]?Entry(b, _) { send jobs[k]!Ack }\n  on jobs[k]?Truncated { send jobs[k]!Ack }\n"), null],
  ["another key", MAX2(LATER(HOUR)), keyed("  var last: MsgKey\n  on jobs[k]?Entry(b, _) { if last != none { send jobs[last]!Ack }  last = k }\n  on jobs[k]?Truncated { send jobs[k]!Ack }\n"), ["Entry.by"]],
  ["a date", LATER("d: Day[0..1]"), AFTER, ["Entry.d"]],
  ["a date whose window reaches back", LATER("d: Day[-1..0]"), AFTER, ["Entry.d"]],
  ["a timeline value", TICKED("h: H[0..3]", ""), TICKS, ["Entry.h"]],
  ["a date without a window", LATER("d: Day"), AFTER, null],
  ["two values", LATER("by: time[0s..1h], d: Day[0..1]"), AFTER.replace("(b, _)", "(b, by, d)"), ["Entry.by", "Entry.d"]],
  ["no value that is right for a time", LATER("c: Body"), AFTER, null],
  ["redeliver in its place", LATER(HOUR, "redeliver on jobs"), AFTER, null],
];
/** Nothing is known of when a component that is not of the language sends its `Ack`: so it is warned of, where there is a window. The fields for one of the language and for a host's, with a window and without */
const hosted = (warn: typeof lateAckWarnings, D: typeof DslComponent, build: typeof buildModel): string => [HOUR, "c: Body"].map((field) => {
  const { service: s, component: c } = build(parse(LATER(field), "service"), parse(per(`  on jobs?Entry(b, _) { send jobs!Ack }\n${DONE}`), "component"));
  class Host extends D { }
  return [D, Host].map((K) => warn(s, new K(c!, s)).map((w) => String(w.values.fields) || "nothing").join() || "none").join(" and ");
}).join("; "), HOSTED = "none and Entry.by; none and none";
const lateBad = (check: Check) => (i: number): string | null => {
  const [, svc, comp, want] = LATE[i], v = check(svc, comp, { maxStates: 300 }) as unknown as Obj;
  if (v.result === "error") return `${String((v.errors as Obj[])[0].message)}`;
  const all = ((v.warning_codes ?? []) as { code: string; values: Obj }[]).map((w, k) => ({ ...w, text: (v.warnings as string[])[k] })), got = all.filter((w) => w.code === "warning.window_ack_later");
  if (JSON.stringify(got.map((w) => w.values)) !== JSON.stringify(want ? [{ port: "jobs", fields: want }] : [])) return `${JSON.stringify(got.map((w) => w.values))}, and not ${JSON.stringify(want)}`;
  const broker = check(svc.replace("log on", "redeliver on"), comp, { maxStates: 300 });
  if (bare(broker) !== inBrokerWords(bare(v as unknown as OracleResult))) return `another result than with redeliver: ${bare(v as unknown as OracleResult).slice(0, 200)} and ${bare(broker).slice(0, 200)}`;
  if (all.length !== got.length + (svc.includes("redeliver") ? 1 : 0)) return `other warnings: ${all.map((w) => w.code).join()}`;
  return got.every((w) => want!.every((f) => w.text.includes(`'${f}'`)) && /^port 'jobs': .* a log of somebody else .* count no delivery that was rejected, or .* in the step that takes the message\. VIZ's own log does not/.test(w.text)) ? null : got[0].text;
};

// ------------------------------------------------------------------ the host of an append
const APPENDED = "contract Lines { key m: MsgKey  message Head  message End  message Put  queue 9  protocol { initial Open  Open ? Put -> Open  Open ? Head -> In  In ? End -> Open } }";
const HOST = (word: boolean, more = "", max = 1, cmds = "") => `type MsgKey = opaque
contract Cmd { key m: MsgKey  message Go(to: MsgKey)  message Ok  queue 1  protocol { initial I  I ? Go -> W  W ! Ok -> I } }
${APPENDED}
service Host { provides c: Cmd${cmds}  requires out: Lines max ${max}  ${more}${word ? "  faults { log on out }" : ""} }
`;
type Sent = { port: string; msg: string; key?: string; id: string; ref?: string };
/** What the spec says of the host of an append: [what, got, want] */
async function hosts(dir: string, Run: typeof Runtime): Promise<[string, string, string][]> {
  const module = (name: string, svc: string, comp: string) => loadGenerated(loadFiles(svc, comp), dir, name), out: [string, string, string][] = [];
  const proved = (svc: string, comp: string) => String(plain(svc, comp, {}).result), host = (body: string) => `component X for Host per m: MsgKey {\n${body}}\n`;
  {
    const svc = HOST(true, "time { timer lag 100ms }  property soon: after c?Go respond out!Put within 2s"), comp = host("  timer t\n  on c?Go(_) { start t after 1s }\n  on t { send out[m]!Put  send c!Ok }\n");
    for (const room of [1000, 9000]) {
      let now = 0; const told: string[] = [], due: { timer: string; generation: number }[] = [];
      const rt = new Run(await module(`room${room}`, svc, comp) as never, { clock: () => now, schedule: (t) => { due.push(t as never); }, onViolation: (_e, v) => { told.push(`${v.kind} ${v.property ?? ""}`); }, onBreach: (_e, b) => { told.push(...b.map((x) => (/past its deadline/.test(x) ? "a timer past its deadline" : x))); } });
      rt.receive("#k", "c", "Go", ["#z"], { id: "1", key: "#k" }); now = room; rt.fire("#k", due[0].timer, due[0].generation);
      out.push([`a \`within\` that is proved, and a log with room after ${room / 1000} s`, `${proved(svc, comp)}, ${told.sort().join(" and ") || "nothing told"}`, `proved, ${room === 1000 ? "nothing told" : "a timer past its deadline and property soon"}`]);
    }
  }
  for (const own of [false, true]) {
    const svc = HOST(true, "property pairs: out!Head precedes each out!End"), at = own ? "m" : "x", comp = host(`  var x: MsgKey\n  on c?Go(to) { if x == none { x = to  send out[${at}]!Head } else { send out[${at}]!End  x = none }  send c!Ok }\n`), log = new Map<string, string[]>();
    const sent: Sent[] = [], rt = new Run(await module(`writers${own}`, svc, comp) as never, { output: (o) => { sent.push(o as Sent); } });
    for (const [i, e] of ["#a", "#b", "#a", "#b"].entries()) { rt.receive(e, "c", "Go", ["#z"], { id: `${i}`, key: e }); for (const o of sent.splice(0)) if (o.port === "c") rt.settle(e, "c", o.ref ?? o.id); else log.set(o.key!, [...(log.get(o.key!) ?? []), o.msg]); }
    out.push([`two instances that append under ${own ? "their own key" : "one key"}`, `${proved(svc, comp)}, ${[...log].map(([k, l]) => `${k}: ${l.join(" ")}`).join("; ")}`, own ? "proved, #a: Head End; #b: Head End" : "proved, #z: Head Head End End"]);
  }
  {
    let out0 = "no message"; const svc = HOST(true), comp = host("  on c?Go(_) { send out[m]!Put  send out[m]!Put  send c!Ok }\n"), seen: string[] = [], lines: string[] = [], rt = new Run(await module("throws", svc, comp) as never, { output: (o) => { seen.push(o.msg); if (o.port === "out") { out0 = o.id; throw new Error("the log is full"); } } });
    const told = console.error; let threw: unknown;
    console.error = (...x: unknown[]) => { lines.push(x.join(" ")); };
    try { rt.receive("#k", "c", "Go", ["#z"], { id: "1", key: "#k" }); } catch (e) { threw = e; } finally { console.error = told; }
    out.push(["an output that throws on each append", `the call throws '${(threw as Error | undefined)?.message}', ${rt.takenDespite("#k", threw)?.outcome}; output had ${seen.join(" ")}; standard error names ${lines.length}${lines[0]?.includes(`'${out0}'`) ? ", the second one" : `: ${lines.join()}`}`, "the call throws 'the log is full', received; output had Put Put Ok; standard error names 1, the second one"]);
  }
  {
    const comp = `component X for Host {\n  on c[k]?Go(to) { if to == none { send out[k]!Put } else { send out[k]!Head }  send c[k]!Ok }\n}\n`, old = await module("before", HOST(false, "", 2, " max 2"), comp), now = await module("after", HOST(true, "", 2, " max 2"), comp);
    const from = (g: unknown, settle: boolean) => { const sent: Sent[] = [], rt = new Run(g as never, { output: (o) => { sent.push(o as Sent); } }); rt.receive("e", "c", "Go", ["#z"], { id: "1", key: "#a" }); for (const o of sent) if (o.port === "c" || settle) rt.settle("e", o.port, o.ref ?? o.id); return JSON.parse(JSON.stringify(rt.exportInstance("e"))) as never; };
    const take = (g: unknown, d: never) => { const rt = new Run(g as never, { output: () => {} }); try { rt.importInstance("e", d); } catch (e) { const x = e as RuntimeError; return `${x.code} ${JSON.stringify(x.coded?.values)}, ${rt.exportInstance("e") === null || rt.exportInstance("e") === undefined ? "and nothing is kept" : "and it is kept"}`; } return `taken, and then ${rt.receive("e", "c", "Go", ["#z"], { id: "2", key: "#b" }).outcome}`; };
    const no = 'runtime.log_unsettled {"entity":"e","port":"out"}, and nothing is kept';
    out.push(["an instance of a program without the word, with a message on its way", take(now, from(old, false)), no], ["the same once it is settled", take(now, from(old, true)), "taken, and then received"], ["the same, in a program without the word", take(old, from(old, false)), "taken, and then received"], ["an instance of a program with the word, with a conversation open at the log", take(now, from(now, false)), "taken, and then received"]);
  }
  return out;
}

// ------------------------------------------------------------------ the run
const T = "lang/typecheck.ts", S = "run/step.ts", X = "check/explore.ts", A = "check/brokers.ts", B = "check/bound.ts", R = "runtime/index.ts";
/** Each with the gate that finds it, and the programs of that gate by name or number. A mutant of a rule takes the program, so nothing else refuses it; but for `told`: a later rule
 *  does, and the mutated one is there to say what is wrong */
const MUTATIONS: (Mutation & { told?: true; by: [gate: "rules" | "fine" | "reads" | "appends" | "copy" | "rows" | "aside" | "model" | "loops" | "plays" | "refusals" | "later" | "host", on: (string | number)[]] })[] = [
  { name: "redeliver beside log is taken", file: T, from: "    if (broker![o.name].log) {", to: '    if (broker![o.name].log && b.kind === "dead_letter") {', by: ["rules", ["redeliver beside it", "redeliver before it"]] },
  { name: "G3: dead_letter beside log is taken", file: T, from: "    if (broker![o.name].log) {", to: '    if (broker![o.name].log && b.kind === "redeliver") {', by: ["rules", ["G3: dead_letter"]] },
  { name: "G3: order none is taken where it reads", file: T, from: "    if (p.contract.orderNone) err(\"type.log_excludes\", `'log on ${p.name}': contract '${d.name}' has 'order none', and a log hands", to: "    if (p.append) err(\"type.log_excludes\", `'log on ${p.name}': contract '${d.name}' has 'order none', and a log hands", by: ["rules", ["G3: order none, where it reads"]] },
  { name: "G4: dedup is taken", file: T, from: "    if (p.dedup) err(\"type.log_excludes\"", to: "    if (p.append) err(\"type.log_excludes\"", by: ["rules", ["G4: dedup"]] },
  { name: "G5: Truncated may have fields", file: T, from: "      if (gap.fields.length) bad(", to: "      if (gap.fields.length > 9) bad(", by: ["rules", ["G5: Truncated with a field"]] },
  { name: "G5: the component may send Truncated", file: T, from: 'if (p.contract.msgDir.get(TRUNCATED) !== "?") bad(', to: 'if (p.contract.msgDir.get(TRUNCATED) === "") bad(', told: true, by: ["rules", ["G5: Truncated from the component"]] },
  { name: "G5: Truncated may come later only", file: T, from: "      if (!p.contract.trans.get(d.initial)!.has(`?${TRUNCATED}`)) bad(", to: "      if (!p.contract.messages.has(TRUNCATED)) bad(", by: ["rules", ["G5: Truncated not in the initial state"]] },
  { name: "G6: an instant has no window", file: T, from: 'f.type.k === "time" || ((f.type.k === "date"', to: '((f.type.k === "date"', by: ["rules", ["G6: an instant, and no Truncated", "G6: an instant, and a Nack"]] },
  { name: "G6: a date has no window", file: T, from: '((f.type.k === "date" || f.type.k === "timeline") && f.type.win)).map(', to: '(f.type.k === "timeline" && f.type.win)).map(', by: ["rules", ["G6: a date with a window, and a Nack"]] },
  { name: "G6: a timeline value has no window", file: T, from: '((f.type.k === "date" || f.type.k === "timeline") && f.type.win)).map(', to: '(f.type.k === "date" && f.type.win)).map(', by: ["rules", ["G6: a timeline value, and a Nack"]] },
  { name: "G6: a date without a window has one", file: T, from: '((f.type.k === "date" || f.type.k === "timeline") && f.type.win)).map(', to: '(f.type.k === "date" || f.type.k === "timeline")).map(', by: ["fine", ["a date without a window, and a Nack"]] },
  { name: "G6: Truncated is not asked for", file: T, from: '    if (!gap) err("type.log_window"', to: '    if (p.append) err("type.log_window"', by: ["rules", ["G6: an instant, and no Truncated"]] },
  { name: "G6: the conversation may end as it likes", file: T, from: '    if (ends) err("type.log_window"', to: '    if (ends && p.append) err("type.log_window"', by: ["rules", ["G6: an instant, and a Nack"]] },
  { name: "G6: a Nack that ends the conversation is an end, one that starts it again is none", file: T, from: "over = (to: string) => to === d.initial || isFinal(p.contract, to);", to: "over = (to: string) => isFinal(p.contract, to);", by: ["rules", ["G6: an instant, and a Nack"]] },
  { name: "G6: an end is no end", file: T, from: "over = (to: string) => to === d.initial || isFinal(p.contract, to);", to: "over = (to: string) => to === d.initial;", by: ["rules", ["G6: an instant, and a timeout that ends the conversation", "G6: an instant, and a message that the client ends it with"]] },
  { name: "G6: a timeout is no end", file: T, from: "const ends = d.transitions.find((t) => over(t.to)", to: "const ends = d.transitions.find((t) => t.after === undefined && over(t.to)", by: ["rules", ["G6: an instant, and a timeout that ends the conversation"]] },
  { name: "G6: what the client sends is no end", file: T, from: "const ends = d.transitions.find((t) => over(t.to)", to: 'const ends = d.transitions.find((t) => t.dir === "!" && over(t.to)', by: ["rules", ["G6: an instant, and a message that the client ends it with"]] },
  { name: "W2: a fault may name the port that appends", file: T, from: "        if (p.append) err(\"type.log_excludes\", `'${f.kind} … on", to: "        if (p.append && p.provided) err(\"type.log_excludes\", `'${f.kind} … on", by: ["rules", ["W2: loss where it appends", "W2: dup where it appends", "W2: reorder where it appends"]] },
  { name: "W2: a fault of every port has the one that appends", file: T, from: "names = ports.filter((p) => !p.append && (", to: "names = ports.filter((p) => (", by: ["aside", [0]] },
  { name: "redeliver is taken on a port that the component requires", file: T, from: '      if (!p.provided && b.kind !== "log") err(', to: "      if (!p.provided && p.contract.orderNone) err(", told: true, by: ["rules", ["W2: redeliver where it appends"]] },
  { name: "an append may have order none", file: T, from: "    if (p.contract.orderNone) err(\"type.log_excludes\", `'log on ${p.name}': contract '${d.name}' has 'order none', and a log takes", to: "    if (p.append) err(\"type.log_excludes\", `'log on ${p.name}': contract '${d.name}' has 'order none', and a log takes", by: ["rules", ["order none where it appends"]] },
  { name: "an append may be answered", file: T, from: 'const more = d.transitions.find((x) => x.dir === "!" || x.after !== undefined);', to: "const more = d.transitions.find((x) => x.after !== undefined);", by: ["rules", ["an append that is answered"]] },
  { name: "an append may have a timeout", file: T, from: 'const more = d.transitions.find((x) => x.dir === "!" || x.after !== undefined);', to: 'const more = d.transitions.find((x) => x.dir === "!");', by: ["rules", ["an append with a timeout"]] },
  { name: "an append may have a read", file: T, from: "    if (asked !== undefined) bad(asked,", to: "    if (asked !== undefined && p.append) bad(asked,", by: ["rules", ["an append with a read"]] },
  { name: "an append may have a request clause", file: T, from: "    if (asked !== undefined) bad(asked,", to: "    if (asked !== undefined && p.append) bad(asked,", told: true, by: ["rules", ["an append with a request clause"]] },
  { name: "the component may append Truncated", file: T, from: "    if (gap) bad(TRUNCATED,", to: "    if (gap && p.append) bad(TRUNCATED,", by: ["rules", ["an append of Truncated"]] },
  { name: "log twice where it reads", file: T, from: '      if (b.kind === "log") { if (x.log) err(', to: '      if (b.kind === "log") { if (p.append) err(', by: ["rules", ["twice where it reads"]] },
  { name: "log twice where it appends", file: T, from: '        if (p.append) err("type.duplicate_broker_fault"', to: '        if (p.append && p.provided) err("type.duplicate_broker_fault"', by: ["rules", ["twice where it appends"]] },
  { name: "max is not asked for where an append can stay open", file: T, from: "    if (p.max === undefined && d.transitions.every((x) =>", to: "    if (p.max === undefined && d.transitions.some((x) =>", by: ["rules", ["max where an append can stay open"]] },
  { name: "max is asked for where nothing stays open", file: T, from: "isFinal(p.contract, x.to))) p.max = 1;", to: "isFinal(p.contract, x.to))) p.max = undefined;", by: ["fine", ["a log on both sides"]] },
  { name: "a log that reads does not hand over again", file: T, from: "readsLog(p, o.loc); broker![o.name].redeliver = true;", to: "readsLog(p, o.loc);", by: ["model", []] },
  { name: "a port that appends has no mark", file: T, from: "        p.append = true;\n", to: "", by: ["model", []] },
  { name: "a log is no broker in the steps", file: S, from: "    const b = this.service.broker;", to: '    const b = this.service.broker?.[port]?.log ? undefined : this.service.broker;', by: ["reads", [0, 1, 2, 3]] },
  { name: "W1: what is appended waits in the queue", file: S, from: "    if (pj.append) { // `log on p`, W1", to: "    if (pj.append && pj.provided) { // `log on p`, W1", by: ["copy", [0]] },
  { name: "a conversation that is over stays open", file: S, from: "      if (c) { if (over) cs.splice(cs.indexOf(c), 1); else c.mv = c.ev = tj; }", to: "      if (c) c.mv = c.ev = tj;", by: ["appends", []] },
  { name: "a conversation back at the start is not over", file: S, from: "      const over = tj === pj.contract.initial || final(pj.contract, tj);", to: "      const over = final(pj.contract, tj);", by: ["appends", []] },
  { name: "a conversation at an end is not over", file: S, from: "      const over = tj === pj.contract.initial || final(pj.contract, tj);", to: "      const over = tj === pj.contract.initial;", by: ["appends", []] },
  { name: "an append asks for no place", file: S, from: '        if (cs.length >= this.max(j)) return { k: "too_many_conversations", ev };\n        cs.push(c', to: "        cs.push(c", by: ["appends", []] },
  { name: "an append that is over at once asks for a place", file: S, from: "      if (!c && !over) {\n        if (cs.length >= this.max(j))", to: "      if (!c) {\n        if (cs.length >= this.max(j))", by: ["appends", []] },
  { name: "the place of an append is one more", file: S, from: "        if (cs.length >= this.max(j)) return", to: "        if (cs.length > this.max(j)) return", by: ["appends", []] },
  { name: "the next append starts at the start", file: S, from: "      if (c) { if (over) cs.splice(cs.indexOf(c), 1); else c.mv = c.ev = tj; }", to: "      if (c && over) cs.splice(cs.indexOf(c), 1);", by: ["appends", []] },
  { name: "the rows of a log are not there", file: X, from: "    ...logAssumptions(service)];", to: "    ];", by: ["rows", [0]] },
  { name: "a program that only appends has no row", file: X, from: "    ...logAssumptions(service)];", to: "    ...(ports.length ? logAssumptions(service) : [])];", by: ["rows", [1]] },
  { name: "every port that the component requires appends", file: X, from: "service.ports.filter((p) => p.append));", to: "service.ports.filter((p) => !p.provided));", by: ["rows", [2, 4]] },
  { name: "every broker is a log", file: X, from: "Object.hasOwn(service.broker, p.name) && service.broker[p.name].log), names", to: "Object.hasOwn(service.broker, p.name)), names", by: ["rows", [4]] },
  { name: "the gap is told where the contract has no Truncated", file: X, from: "names(read.filter((p) => p.contract.messages.has(TRUNCATED)))", to: "names(read)", by: ["rows", [3]] },
  { name: "no property rests on an append, with a clock too", file: X, from: '${service.time ? "Only', to: '${service.time && !out.length ? "Only', by: ["rows", [5]] },
  { name: "what is proved of a time rests on an append, without a clock too", file: X, from: '${service.time ? "Only', to: '${out.length ? "Only', by: ["rows", [0]] },
  { name: "an Ack in a later step is not warned of", file: X, from: ", ...lateAckWarnings(service, impl)", to: "", by: ["later", ["a timer sends it"]] },
  { name: "with redeliver an Ack in a later step is warned of", file: X, from: " || !service.broker[name].log) return [];\n    const all = passing(ct, true)", to: ") return [];\n    const all = passing(ct, true)", by: ["later", ["redeliver in its place"]] },
  { name: "a window that reaches back does not end", file: X, from: "passing(ct, true)", to: "passing(ct, false)", by: ["later", ["a date whose window reaches back"]] },
  { name: "a host's component is warned of without a window", file: X, from: "if (!all.length || !acksLater(", to: "if (!acksLater(", by: ["later", ["hosted"]] },
  { name: "a host's component sends its Ack in the step", file: A, from: "  if (!component) return true;\n  const own", to: "  if (!component) return false;\n  const own", by: ["later", ["hosted"]] },
  { name: "a message without a window counts", file: A, from: "h.port === p && msgs.includes(h.msg) && ", to: "h.port === p && ", by: ["later", ["only Truncated has it later, which has no window"]] },
  { name: "the Ack in one branch is enough", file: A, from: "always(h, s.then) && always(h, s.else)", to: "(always(h, s.then) || always(h, s.else))", by: ["later", ["one branch of the handler starts a timer"]] },
  { name: "the Ack in each branch is not enough", file: A, from: ' : s.k === "if" && always(h, s.then) && always(h, s.else)', to: " : false", by: ["later", ["each branch has it"]] },
  { name: "the Ack of another key is one of this", file: A, from: 'key.k === "id" && key.name === h.key), all', to: 'key.k === "id"), all', by: ["later", ["another key"]] },
  { name: "the Ack from a handler of another port is in the step", file: A, from: "!h.timer && h.port === p && (key === undefined", to: "!h.timer && (key === undefined", by: ["later", ["a handler of another port sends it"]] },
  { name: "the Ack from a timer is in the step", file: A, from: "!h.timer && h.port === p && (key === undefined", to: "(h.timer || h.port === p) && (key === undefined", by: ["later", ["a timer sends it"]] },
  { name: "an Ack that never comes is a later one", file: A, from: ' && all.some((h) => sendsOn(h, p).some((s) => s.msg === "Ack" && !own(h, s.key)));', to: ";", by: ["later", ["it never comes"]] },
  { name: "an Ack in the step is a later one", file: A, from: 's.msg === "Ack" && !own(h, s.key)', to: 's.msg === "Ack"', by: ["later", ["it never comes"]] },
  { name: "an instance of a program without the word is taken", file: R, from: "const at = settling ? undefined", to: "const at = d ? undefined", by: ["host", ["an instance of a program without the word, with a message on its way"]] },
  { name: "a message on any queue keeps the instance out", file: R, from: ".find((p) => p.append)?.name;", to: ".find((p) => p)?.name;", by: ["host", ["the same, in a program without the word"]] },
  { name: "most: the shorter of two branches", file: B, from: "return n + (t > f ? t : f);", to: "return n + (t > f ? f : t);", by: ["loops", [1]] },
  { name: "most: both branches", file: B, from: "return n + (t > f ? t : f);", to: "return n + t + f;", by: ["loops", [1]] },
  { name: "most: a loop is one round", file: B, from: "return n + cap.get(s.coll)! * most(s.body);", to: "return n + most(s.body);", by: ["loops", [3]] },
  { name: "most: a loop sends nothing", file: B, from: '    if (s.k === "for") return n + cap.get(s.coll)! * most(s.body);\n', to: "", by: ["loops", [3]] },
  { name: "most: every port together", file: B, from: "return s.port === port ? n + 1n : n;", to: "return n + 1n;", by: ["loops", [1]] },
  { name: "most: the first handler alone", file: B, from: "(b > a ? b : a), 0n);\n  return top", to: "(a > 0n ? a : b), 0n);\n  return top", by: ["plays", [-1]] },
  { name: "what a step appends is not handed over", file: R, from: "          emitted.push({ j, k: e.key, id: o.id });\n          trace?.sent.push({ port: o.port, key: e.key!, msg: e.msg, values: e.values, id: o.id });\n          sent.push(o);\n        } else", to: "        } else", by: ["plays", [0]] },
  { name: "it goes out without its key", file: R, from: "${++this.seq}`, key: e.key! };", to: "${++this.seq}` };", by: ["plays", [0]] },
  { name: "it goes out as on a queue", file: R, from: "if (this.sem.ports[j].append) { // `log on p`", to: "if (false) { // `log on p`", by: ["plays", [0]] },
  { name: "serveHttp takes a program that appends", file: "runtime/http-frontend.ts", from: "log = logPort(s, false), p", to: "log = undefined as RPort | undefined, p", by: ["refusals", [0]] },
  { name: "the durable runtime takes one that reads", file: "runtime/frontend.ts", from: "p.append || (reads && !!broker && Object.hasOwn(broker, p.name) && !!broker[p.name].log)", to: "p.append", by: ["refusals", [3]] },
  { name: "the durable runtime takes one that appends", file: "runtime/frontend.ts", from: "p.append || (reads &&", to: "(reads &&", by: ["refusals", [5]] },
  { name: "the durable runtime takes no broker's port", file: "runtime/frontend.ts", from: "!!broker[p.name].log)", to: "true)", by: ["refusals", [4]] },
  { name: "viz openapi describes what serveHttp does not start", file: "openapi/index.ts", from: "at = not ?? log;", to: "at = not ?? (adapter === \"serveHttp\" ? undefined : log);", by: ["refusals", [6]] },
  { name: "viz openapi describes what serveDurable does not start", file: "openapi/index.ts", from: 'logPort(service, adapter === "serveDurable")', to: "logPort(service, false)", by: ["refusals", [8]] },
  { name: "viz openapi refuses a reader for serveHttp", file: "openapi/index.ts", from: 'logPort(service, adapter === "serveDurable")', to: "logPort(service, true)", by: ["refusals", [7]] },
  { name: "a run of a log tells of a broker", file: "run/render.ts", from: 'b[p.name].log ? "log" : "broker"', to: 'b[p.name].log ? "broker" : "broker"', by: ["reads", [15]] },
  { name: "a log is advised to have dead_letter", file: X, from: "    if (b?.log) return [];\n", to: "", by: ["aside", [1]] },
  { name: "a log is advised to have dup and dedup", file: X, from: "    if (p.append || (service.broker && Object.hasOwn(service.broker, p.name) && service.broker[p.name].log)) continue;\n", to: "", by: ["aside", [1]] },
];

async function inTemp<T>(f: (dir: string) => Promise<T>): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "viz-log-port-"));
  try { return await f(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const modelBad = (build: typeof buildModel): string | null => { const { service: s } = build(parse(service(BOTH), "service"), parse(COPY, "component")), got = JSON.stringify([Object.entries(s.broker ?? {}).map(([p, b]) => [p, b.redeliver, b.log, b.deadLetter]), s.ports.map((p) => [p.name, p.append ?? null, p.max ?? null])]), want = '[[["jobs",true,true,null]],[["jobs",null,null],["out",true,1]]]'; return got === want ? null : `${got}, and not ${want}`; };
const ruleOf = (name: string) => { const r = rules.find((x) => x.name === name); if (!r) throw new Error(`log-port: no rule '${name}'`); return r; };
const fineBad = (check: Check) => (i: number): string | null => { const [, svc, comp = COPY] = fine[i], v = check(svc, comp, { maxStates: 2000 }); return v.result === "error" ? v.errors[0].message : null; };
if (mutations) {
  const reads = readPrograms(0), appends = Array.from({ length: 120 }, (_x, i) => i + 1);
  await eachMutant(MUTATIONS, async (m, mutated, imports) => {
    const { by: [gate, on], told } = m as (typeof MUTATIONS)[number], c = mutated as Check;
    let bad: string | null = null;
    // (the mutant takes the program: nothing else refuses it)
    if (gate === "rules") { const l = on.map((x) => { let error = true; const b = ruleBad(ruleOf(String(x)), c, (e) => { error = e; }); return error && !told ? null : b; }); bad = l.includes(null) ? null : l[0]; }
    else if (gate === "model") bad = modelBad(((await imports("lang/typecheck.ts")) as { buildModel: typeof buildModel }).buildModel);
    else if (gate === "loops") { const { buildModel: build } = (await imports("lang/typecheck.ts")) as { buildModel: typeof buildModel }; bad = on.map((x) => loopBad(build, Semantics)(Number(x))).find((x) => x !== null) ?? null; }
    else if (gate === "plays") bad = await inTemp(async (dir) => on[0] === -1 ? twoBad(((await imports("lang/typecheck.ts")) as { buildModel: typeof buildModel }).buildModel) : playBad(DIRECTED[Number(on[0])][1].svc, DIRECTED[Number(on[0])][1].comp, dir, "m", ((await imports("runtime/index.ts")) as { Runtime: typeof Runtime }).Runtime).catch((e: unknown) => String(e)));
    else if (gate === "refusals") bad = await inTemp(async (dir) => { const l = await refusals(dir, { serve: ((await imports("runtime/http.ts")) as { serveHttp: typeof serveHttp }).serveHttp, Durable: ((await imports("runtime/durable/index.ts")) as { DurableRuntime: typeof DurableRuntime }).DurableRuntime, describe: ((await imports("openapi/index.ts")) as { describe: typeof describe }).describe }); const [what, got, want] = l[Number(on[0])]; return got === want ? null : `${what}: ${got}`; });
    else if (gate === "later" && on[0] === "hosted") { const got = hosted(((await imports("check/explore.ts")) as { lateAckWarnings: typeof lateAckWarnings }).lateAckWarnings, ((await imports("check/impl.ts")) as { DslComponent: typeof DslComponent }).DslComponent, ((await imports("lang/typecheck.ts")) as { buildModel: typeof buildModel }).buildModel); bad = got === HOSTED ? null : got; }
    else if (gate === "later") bad = on.map((x) => lateBad(c)(LATE.findIndex(([y]) => y === x))).find((x) => x !== null) ?? null;
    else if (gate === "host") bad = await inTemp(async (dir) => (await hosts(dir, ((await imports("runtime/index.ts")) as { Runtime: typeof Runtime }).Runtime)).filter(([what, got, want]) => what === on[0] && got !== want).map(([, got]) => got)[0] ?? null);
    else if (gate === "fine") bad = fineBad(c)(fine.findIndex(([x]) => x === on[0]));
    else if (gate === "copy") bad = copyBad(c)(Number(on[0]));
    else if (gate === "rows") bad = on.map((x) => rowsBad(c)(Number(x))).find((x) => x !== null) ?? null;
    else if (gate === "aside") bad = asideBad(c)(Number(on[0]));
    else if (gate === "reads") bad = on.map((x) => { try { return readBad(reads[Number(x)], c, [["the search", {}]]); } catch (e) { return String(e); } }).find((x) => x !== null) ?? null;
    else { const { Semantics: Sem } = (await imports("run/step.ts")) as { Semantics: typeof Semantics }; for (const [name, g] of DIRECTED) { bad = appendBad(g.svc, g.comp, c, Sem); if (bad) { bad = `${name}: ${bad}`; break; } } if (!bad) for (const s of appends) { const g = generateAppend(s); bad = appendBad(g.svc, g.comp, c, Sem); if (bad) { bad = `append ${s}: ${bad}`; break; } } }
    line(bad !== null, `${m.name}: ${bad === null ? "NOT FOUND" : bad.slice(0, 130)}`);
  });
} else {
  console.log("rules");
  for (const r of rules) { const bad = ruleBad(r); line(bad === null, `${r.name}: ${bad ?? r.code}`); }
  fine.forEach(([name], i) => { const bad = fineBad(plain)(i); line(bad === null, `allowed: ${name}${bad ? `: ${bad}` : ""}`); });
  console.log("reads");
  {
    const ps = readPrograms(Math.ceil(COUNT / 4)), met: Record<string, number> = {}, bad = ps.flatMap((p, i) => { const b = readBad(p, plain, i % 6 ? FORMS : [...FORMS, ["--workers 2", { workers: 2 }]], met); return b ? [`${p.name}: ${b}`] : []; });
    line(!bad.length, `${ps.length} programs with redeliver and with log in its place: ${bad.slice(0, 3).join("\n       ") || "the same results"}`);
    for (const k of Object.keys(met).sort()) console.log(`         ${k}: ${met[k]}`);
    for (const k of ["proved", "violation", "inconclusive"]) line(!!met[`the search: ${k}`], `some are ${k}`);
  }
  console.log("appends");
  HIDDEN.forEach(([failure], i) => { const bad = hiddenBad(plain)(i); line(bad === null, `${failure} of a port of today, where only what waits is in the way: ${bad ?? "with the word, proved"}`); });
  const met: Record<string, number> = {};
  for (const [name, g, want] of DIRECTED) { let got = ""; const b = appendBad(g.svc, g.comp, plain, Semantics, (x) => { got = x.result; met[got] = (met[got] ?? 0) + 1; }); line(!b && got === want, `${name}: ${b ?? got}`); }
  {
    let most = 0, all = 0, wrong = 0, exact = 0, above = 0;
    for (let s = 1; s <= COUNT; s++) {
      const g = generateAppend(s), b = appendBad(g.svc, g.comp, plain, Semantics, (x) => { met[x.result] = (met[x.result] ?? 0) + 1; most = Math.max(most, x.nodes); all += x.nodes; for (const [m, seen] of x.most) if (m === seen) exact++; else above++; });
      if (b && wrong++ < 3) line(false, `append ${s}: ${b}`);
    }
    line(!wrong, `${COUNT} programs that append: ${wrong} differ; ${all} states, at most ${most}: ${Object.keys(met).sort().map((k) => `${k} ${met[k]}`).join(", ")}`);
    line(exact > above, `most: the bound of a step's appends is what a step of the graph has in ${exact}, and higher in ${above}; never lower`);
    for (const k of ["proved", "too_many_conversations", "send_outside_protocol"]) line(!!met[k], `some are ${k}`);
  }
  console.log("runtime");
  LOOPS.forEach(([name, , most], i) => { const bad = loopBad(buildModel, Semantics)(i); line(bad === null, `most: ${name}: ${bad ?? JSON.stringify(most)}`); });
  {
    const { service: s, component: c } = buildModel(parse(copyService, "service"), parse(KEEP, "component")), code = generateTs(s, c!), of = (x: string) => validateModule(s, c!, x).findings.map((f) => f.rule).join() || "taken";
    line(/"append":true,"most":1\b/.test(code) && of(code) === "taken" && of(code.replace('"most":1', '"most":0')) === "R65" && of(code.replace('"append":true,', "")) === "R65", `the module has the bound, and viz gen's check refuses it with another one or without the mark: ${of(code)}, ${of(code.replace('"most":1', '"most":0'))}, ${of(code.replace('"append":true,', ""))}`);
  }
  { const bad = twoBad(buildModel); line(bad === null, `most: the longer of two handlers: ${bad ?? 2}`); }
  await inTemp(async (dir) => {
    let all = 0, wrong = 0;
    const programs = [...DIRECTED.map(([name, g]) => ({ name, ...g })), ...LOOPS.slice(1).map(([name, body]) => ({ name, ...loop(body) })), { name: "the copy", svc: copyService, comp: KEEP }, ...Array.from({ length: Math.ceil(COUNT / 8) }, (_x, i) => ({ name: `append ${i + 1}`, ...generateAppend(i + 1) }))];
    for (const [i, p] of programs.entries()) { const bad = await playBad(p.svc, p.comp, dir, `p${i}`, Runtime, (k) => { all += k; }); if (bad && wrong++ < 3) line(false, `${p.name}: ${bad}`); }
    line(!wrong && all >= 5 * programs.length, `${programs.length} programs in the runtime, ${all} traces, each step as the model has it, and what it appends`);
    for (const [what, got, want] of await refusals(dir, { serve: serveHttp, Durable: DurableRuntime, describe })) line(got === want, `${what}: ${got}`);
  });
  console.log("copy");
  for (const [later, want] of [[false, "violation after 2 sent, proved"], [true, "violation after 1 sent, proved"]] as const) { const got = appendsOf(later); line(got === want, `the Ack in ${later ? "a later step: one message is appended twice" : "the step of the append: each append has a message of its own"}: ${got}`); }
  { const v = plain(copyService, KEEP, { engine: "bdd" }) as unknown as Obj, got = `${String(v.result)} ${String((v.errors as Obj[] | undefined)?.[0]?.code)}`; line(got === "error type.outside_e4", `--engine bdd refuses a program that appends: ${got}`); }
  copies.forEach(([name], i) => { const bad = copyBad(plain)(i); line(bad === null, `${name}: ${bad ?? copies[i][2]}`); });
  console.log("rows");
  { const bad = modelBad(buildModel); line(bad === null, `the model of a log: ${bad ?? "that of redeliver, and the mark of an append"}`); }
  ROWS.forEach(([name], i) => { const bad = rowsBad(plain)(i); line(bad === null, `${name}${bad ? `: ${bad}` : ""}`); });
  ASIDE.forEach(([name], i) => { const bad = asideBad(plain)(i); line(bad === null, `${name}${bad ? `: ${bad}` : ""}`); });
  {
    const v = plain(BELL, PAY, {}); line(v.result === "proved", `nothing of a key comes between a message that was refused and the same again: ${v.result}`);
    await inTemp(async (dir) => { for (const [i, [name, say, sent, told]] of readers.entries()) { const r = await read(dir, `r${i}`, say, [false, true]); line(r.sent === sent && r.told === told, `a reader: ${name}: it sends ${r.sent}; told: ${r.told || "nothing"}`); } });
  }
}
if (!mutations) {
  console.log("later");
  LATE.forEach(([name, , , want], i) => { const bad = lateBad(plain)(i); line(bad === null, `${name}: ${bad ?? (want ? `warned of ${want.join(", ")}` : "no warning")}`); });
  { const got = hosted(lateAckWarnings, DslComponent, buildModel); line(got === HOSTED, `a component of the language and a host's: ${got}`); }
  console.log("host");
  await inTemp(async (dir) => { for (const [what, got, want] of await hosts(dir, Runtime)) line(got === want, `${what}: ${got}${got === want ? "" : `, and not ${want}`}`); });
}
disposeWorkers();
console.log(`log-port: ${passes} passed, ${failures} failed`);
if (failures) process.exitCode = 1;
