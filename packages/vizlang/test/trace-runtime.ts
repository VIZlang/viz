// The traces that the runtimes write are runs of the model (Corollary 4.1 of docs/design/item2-proof.md, gate G10 (i)), on the corpus:
//   1. the in-process runtime, which writes each entry before any effect of its step;
//   2. the durable runtime, over crashes at its crash points: inside a step, between its commit and its effects, in the restart,
//      and in the export of the trace, between two lines and within one, whose entries are then in two files;
//   3. the two readings of a trace's form, that of the checker (src/trace/form.ts) and that of the runtime's gates
//      (`wellFormed`), say the same of these traces, and of each with a line changed.
//   tsx test/trace-runtime.ts [--only NAME]   the shortest runs to a few steps of each program, two random ones, and some seeds that a fault was found with
//   tsx test/trace-runtime.ts --long          40 and 60 of each program: to look for a fault, and not part of what is run for a change
//   tsx test/trace-runtime.ts --mutations     an entry that the runtime writes with less, or with something else, is rejected
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Runtime } from "../src/runtime/index.js";
import { DurableRuntime } from "../src/runtime/durable/index.js";
import { MemoryStore } from "../src/runtime/store/memory.js";
import { canonical } from "../src/runtime/store/canonical.js";
import { stateHash } from "../src/runtime/store/rule.js";
import type { Json } from "../src/runtime/store/types.js";
import { wellFormed } from "../src/runtime/trace.js";
import { readTrace, type TraceEntry, type TraceFile } from "../src/trace/form.js";
import { alone, checkTrace, otherProgram, type TraceReport } from "../src/trace/index.js";
import { load, loadGenerated, semantics, type Pair, type Trace } from "../../../test/conformance/harness.js";
import { eachMutant, type Mutation } from "./mutant.js";
import { THREE, inMemory, inStore, programs, runsOf, usual } from "./trace-runs.js";
import { rng, write } from "./trace-writer.js";

const LONG = process.argv.includes("--long"), at = process.argv.indexOf("--only"), ONLY = at > 0 ? process.argv[at + 1] : undefined, MUTATE = process.argv.includes("--mutations");
let failures = 0;
const line = (ok: boolean, what: string): void => { if (!ok) failures++; console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-trace-"));

const why = (r: TraceReport): string => `${r.result} ${JSON.stringify(r.rejected?.[0] ?? r.inconclusive?.[0] ?? r.malformed)}`;
/** a run that makes a copy, with a crash after which the runtime hands a message again: two copies, where one is declared */
const COPIES: [k: number, seed: number][] = [[11, 206]];
/** runs in which the runtime hands an answer once more that a record had given again, which has the id of the first one and a key of its own (W6): after the breach of the copies, and with three copies before any */
const RESENT: [k: number, seed: number][] = [[31, 31]], RESENT_BEFORE: [k: number, seed: number][] = [[1, 1], [13, 13], [17, 17]];
const MORE = new Map([["the component asks a peer", COPIES], ["answers from a record", RESENT], [THREE, RESENT_BEFORE]]);
/** how many entries of a trace count a copy of an answer given again, in all and before the first breach */
function resent(es: readonly TraceEntry[]): [all: number, before: number] {
  const again = new Set(es.flatMap((e) => (e.steps ?? []).flatMap((st) => st.sent).flatMap((m, n) => (m.copy ? [`O:${e.v}:${e.c}:${n + 1}`] : [])))), b = es.findIndex((e) => e.breach), at = [...es.keys()].filter((k) => es[k].counted?.some((c) => again.has(c.key ?? "")));
  return [at.length, at.filter((k) => b < 0 || k < b).length];
}

/** What the two readings of the form say of these lines, where it is of the rules that both have: what W5 and W7 say of a step is compared with the run here, and a trace
 *  that breaks them is rejected; W4 is a rule of what the runtime writes, which the checker does not ask (docs/design/item2-proof.md 2.4). A settlement of a message that its own entry sends is told by W6
 *  there, and by the form here: an entry that settles has no steps */
const BOTH = new Set<string>(["form", "W1", "W2", "W3", "W6", "W8"]);
function readings(pair: Pair, files: TraceFile[], store: MemoryStore | undefined): [string, string] {
  const heads = store && new Map(store.list().map((x) => [x, store.read(x).state] as const));
  const mine = readTrace(files, alone(pair.service), heads && new Map([...heads].map(([x, s]) => [x, s && { v: s.v, hstate: stateHash(s) }] as const)));
  const theirs = wellFormed(files.map((f) => f.text.split("\n")), { sem: semantics(pair), ...(heads ? { heads } : {}) });
  return [mine.k === "malformed" && BOTH.has(mine.rule) ? mine.rule : "ok", theirs.ok || !BOTH.has(theirs.rule) ? "ok" : theirs.rule];
}
/** one line of a file changed as a fault of a disk or of a writer would change it */
function damage(files: TraceFile[], rnd: (n: number) => number): TraceFile[] | null {
  const out = files.map((f) => ({ ...f })), f = out[rnd(out.length)], all = f.text.split("\n"), rest = all.pop()!, lines = all, at = 1 + rnd(Math.max(1, lines.length - 1));
  if (lines.length < 2) return null;
  const e = JSON.parse(lines[at]) as Record<string, unknown>, put = (x: object) => canonical(x as Json);
  switch (rnd(8)) {
    case 0: lines.splice(at, 1); break;
    case 1: lines.splice(at, 0, put({ ...e, c: `${String(e.c)}x` })); break;
    case 2: lines.splice(at, 0, put({ ...e, notes: ["x"] })); break;
    case 3: lines[at] = put({ ...e, hprev: "0" }); break;
    case 4: lines[at] = put({ ...e, g: Number(e.g) + 9 }); break;
    case 5: lines[at] = put({ ...e, v: Number(e.v) + 1 }); break;
    case 6: lines.splice(at, 0, lines[at].slice(0, -1 - rnd(20))); break; // (a cut line that is not the last one of its file)
    default: lines[at] = "{}";
  }
  f.text = lines.map((l) => `${l}\n`).join("") + rest;
  return out;
}

/** Whether the network made more copies in a run than the service declares: those of the model's run, and those that the runtime counted, of what it handed again after a crash. Such a run is outside the
 *  assumption EA6, and its trace may be none of the model before the runtime has a breach to write: a message that settled `lost` and that is answered all the same had a copy, which the runtime does not see (3.8) */
function moreCopies(pair: Pair, t: Trace, files: TraceFile[]): boolean {
  const sem = semantics(pair), r = readTrace(files, alone(pair.service)), counted = r.k === "malformed" ? [] : [...r.instances.values()].flat().flatMap((e) => e.counted ?? []);
  return sem.faults.some((f) => f.kind === "dup" && f.n !== "any" && t.steps.filter((s) => s.act?.type === "dup" && f.ports.includes(sem.ports.findIndex((p) => p.name === (s.act as { port: string }).port))).length + counted.length > f.n);
}

if (!MUTATE) {
  const none = { runs: 0, entries: 0, unknown: 0, apart: 0, stopped: 0, beyond: 0, silent: 0, crashes: 0, files: 0, cut: 0, refused: 0, resent: 0, resentBefore: 0, random: 0, randomApart: 0 }, sums = { "in process": { ...none }, durable: { ...none } };
  const bad: Record<keyof typeof sums | "forms", string[]> = { "in process": [], durable: [], forms: [] };
  let read = 0, damaged = 0, after = 0;
  for await (const [name, pair, g] of programs(tmp, ONLY)) for (const [k, t] of [...runsOf(pair, ...usual(name, LONG)).entries(), ...(MORE.get(name) ?? []).map(([n, seed]): [number, Trace] => [n, { target: `random ${seed}`, steps: write(pair, seed, { steps: 60 }).run }])]) for (const how of ["in process", "durable"] as const) {
    // (the durable runtime takes no service with request clauses)
    if (how === "durable" && pair.service.ports.some((q) => q.contract.requests)) continue;
    const sum = sums[how], rnd = rng(k + 1);
    let files: TraceFile[], diff: string | null, store: MemoryStore | undefined;
    if (how === "in process") ({ files, diff } = await inMemory(g, pair, t, Runtime)); else {
      const d = await inStore(g, pair, t, k, rnd);
      ({ files, diff, store } = d);
      sum.crashes += d.crashes;
      sum.cut += d.cut;
    }
    const r = checkTrace(pair.service, pair.component, files), own = readTrace(files, alone(pair.service)), other = r.entries ? otherProgram(pair.service, pair.component, own as never) : null;
    sum.runs++; sum.entries += r.entries; sum.files += files.length; if (diff) sum.apart++; if (t.target.startsWith("random")) { sum.random++; if (diff) sum.randomApart++; } if (r.stopped) sum.stopped++; for (const x of r.stopped ?? []) after += x.unchecked; if (!r.entries) sum.silent++;
    for (const es of own.k === "malformed" ? [] : own.instances.values()) { const [all, before] = resent(es); sum.resent += all; sum.resentBefore += before; }
    sum.unknown += files.reduce((n, f) => n + f.text.split('"how":"unknown"').length - 1, 0);
    if (name.startsWith("openings past max") && files.some((f) => /"mon":\[[1-9]/.test(f.text) && f.text.includes('"outcome":"refused"'))) sum.refused++;
    if (how === "durable" && r.rejected?.[0].code === "trace.copies" && moreCopies(pair, t, files)) sum.beyond++;
    // (a run of which the component does nothing has no entry, and nothing is said of it)
    else if (r.result !== (r.entries ? "accepted" : "inconclusive") || other) bad[how].push(`${name}, run ${k + 1}${diff ? ` (${diff})` : ""}: ${other ?? why(r)}`);
    // (as they are, those with a whole line put together as one file, and with a line changed)
    if (r.entries) for (let n = -2; n < 4; n++) {
      const fs = n < -1 ? [{ name: "all", text: files.filter((f) => f.text.includes("\n")).map((f, i, all) => (f.text.endsWith("\n") || i === all.length - 1 ? f.text : `${f.text}\n`)).join("") }] : n < 0 ? files : damage(files, rnd);
      if (!fs) continue;
      const [mine, theirs] = readings(pair, fs, store);
      read++; if (mine !== "ok") damaged++;
      if (mine !== theirs || (n < 0 && mine !== "ok")) bad.forms.push(`${name}, run ${k + 1}, ${how}${n < -1 ? ", as one file" : n < 0 ? "" : `, change ${n + 1}`}: ${mine}, and the runtime's reading says ${theirs}`);
    }
  }
  // (a port whose key is the instance's: neither runtime reads the key that a message has, and its entry has it)
  if (!ONLY) {
    const pair = load("type K = opaque\ncontract A { key m: K  message P  message Q  queue 1  protocol { initial I  I ? P -> J  J ! Q -> I } }\nservice S { provides a: A max 1 }", "component C for S per m: K { on a?P { send a!Q } }"), g = await loadGenerated(pair, tmp, "another-key"), got: string[] = [];
    for (const how of ["in process", "durable"]) {
      let text = "";
      const write = (l: string): void => { text += `${l}\n`; }, said = { instanceKey: () => "#1", onBreach: () => { got.push("a breach"); }, onNotice: () => {}, onViolation: () => {}, onUnknown: () => {} }, m: Parameters<Runtime["receive"]> = ["one", "a", "P", [], { id: "m1", key: "#19" }];
      if (how === "durable") {
        const dr = new DurableRuntime(g, { ...said, store: new MemoryStore(), generation: 1, transport: (h) => { h.done("taken"); }, trace: () => ({ write, sync: () => {} }) });
        dr.start(); got.push(dr.receive(...m).outcome); dr.exportTrace();
      } else got.push(new Runtime(g, { ...said, trace: write }).receive(...m).outcome);
      got.push(JSON.parse(text.split("\n")[1]).steps[0].message.key, checkTrace(pair.service, pair.component, [{ name: "t", text }]).result);
    }
    line(got.join() === "received,#19,accepted,received,#19,accepted", `a message that names another conversation than its instance's is taken by both, with no breach, and the traces are accepted (${got.join()})`);
  }
  const tell = (xs: string[]) => (xs.length ? `; ${xs.length} are not:\n       ${xs.slice(0, 5).map((x) => x.slice(0, 900)).join("\n       ")}` : "");
  for (const how of ["in process", "durable"] as const) {
    const s = sums[how];
    line(!bad[how].length, `${how}: the traces of ${s.runs - s.beyond - s.silent} runs are accepted, ${s.entries} entries in ${s.files} files${how === "durable" ? `, over ${s.crashes} crashes, ${s.cut} within a line of the trace` : ""} (${s.stopped} of them up to a breach of the assumptions, or to a dead letter that breaks a property), and ${s.silent} more have no entry${tell(bad[how])}`);
    if (ONLY) continue; // (these are of all the programs together)
    line(s.refused > 0 && (how !== "durable" || s.cut > 0), `${how}: ${s.refused} of them have openings that were refused and that a property counts`);
    if (how === "durable") line(s.beyond > 0, `${how}: ${s.beyond} of them have more copies than the service declares, after a crash, and are rejected for that`);
    if (how === "durable") line(s.resentBefore > 0 && s.resent > s.resentBefore, `${how}: ${s.resent} entries count an answer given again from a record that was handed once more, ${s.resentBefore} of them before any breach`);
    line(s.unknown > 0, `${how}: ${s.unknown} settlements say that a broker does not have the message that an answer is of`);
    // (a crash may take a run where the model's did not go: a pure external is asked once more, or a unit that the run before handed over cannot be lost. A random run is long, and meets more of them: one in seven leaves, and of the others about one in thirty)
    line(s.runs - s.stopped > s.runs / 2 && s.apart - s.randomApart < (s.runs - s.random) / 10 && s.randomApart < s.random / 5, `${how}: most are checked whole, and ${s.apart} of the runs leave the model's run that they are played from, ${s.randomApart} of the ${s.random} random ones`);
  }
  line(!bad.forms.length && damaged > read / 4 && (!!ONLY || after > 100), `the two readings of the form agree on ${read} traces, of which ${damaged} are malformed, also on the ${after} entries that are after a breach${tell(bad.forms)}`);
} else {
  const T = "runtime/trace.ts";
  /** `on`: the program that shows it, with all its runs */
  const MUTATIONS: (Mutation & { on?: string })[] = [
    { name: "an entry has no answers of its externals", file: T, from: "st.act.type, steps: [st], ...leftOf(left) }", to: "st.act.type, steps: [{ ...st, externals: [] }], ...leftOf(left) }" },
    { name: "an entry names the answers given again as new ones", on: "answers from a record", file: T, from: "st.act.type, steps: [st], ...leftOf(left) }", to: "st.act.type, steps: [{ ...st, sent: st.sent.map((m) => (m.ref ? { ...m, id: m.ref } : m)) }], ...leftOf(left) }" },
    { name: "an entry has no instant", file: T, from: "st.act.type, steps: [st], ...leftOf(left) }", to: "st.act.type, steps: [{ ...st, now: undefined }], ...leftOf(left) }" },
    { name: "what was taken is written as lost", file: T, from: "settles: { queue: { port }, ids: [id], how }", to: 'settles: { queue: { port }, ids: [id], how: how === "taken" ? "lost" : how }' },
    { name: "a step that is refused is written as one that is made", file: T, from: 'if (st.outcome === "violation") this.refused(x, [st], st.violation!, seen);\n    else', to: 'if (st.outcome === "violation") st = { ...st, outcome: "received", after: {} };' },
  ];
  await eachMutant(MUTATIONS, async (m, _c, from) => {
    const { Runtime: R } = (await from("runtime/index.ts")) as { Runtime: typeof Runtime };
    let first: string | null = null;
    const on = (m as { on?: string }).on;
    for await (const [name, pair, g] of programs(tmp, on)) {
      for (const [k, t] of (on ? runsOf(pair, 1000, 0) : runsOf(pair, 4, 1)).entries()) { const r = checkTrace(pair.service, pair.component, (await inMemory(g, pair, t, R)).files); if (r.result === "rejected" || r.result === "malformed") { first = `${name}, run ${k + 1}: ${why(r).slice(0, 300)}`; break; } }
      if (first) break;
    }
    line(!!first, `the runtime's mutation "${m.name}" is found: ${first ?? "NOT FOUND"}`);
  }, true, false);
}
fs.rmSync(tmp, { recursive: true, force: true });
if (failures) { console.error(`${failures} failures`); process.exit(1); }
console.log("trace-runtime: all as expected");
