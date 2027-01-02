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
import { Runtime, RuntimeError, type Generated } from "../src/runtime/index.js";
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
const HAS = ["form", "x", "v", "c", "g", "hprev", "hstate", "kind"];
/** one line of a file changed as a fault of a disk or of a writer would change it */
function damage(files: TraceFile[], rnd: (n: number) => number): TraceFile[] | null {
  const out = files.map((f) => ({ ...f })), f = out[rnd(out.length)], all = f.text.split("\n"), rest = all.pop()!, lines = all, at = 1 + rnd(Math.max(1, lines.length - 1));
  if (lines.length < 2) return null;
  const e = JSON.parse(lines[at]) as Record<string, unknown>, put = (x: object) => canonical(x as Json);
  switch (rnd(10)) {
    case 0: lines.splice(at, 1); break;
    case 1: lines.splice(at, 0, put({ ...e, c: `${String(e.c)}x` })); break;
    case 2: lines.splice(at, 0, put({ ...e, notes: ["x"] })); break;
    case 3: lines[at] = put({ ...e, hprev: "0" }); break;
    case 4: lines[at] = put({ ...e, g: Number(e.g) + 9 }); break;
    case 5: lines[at] = put({ ...e, v: Number(e.v) + 1 }); break;
    case 6: lines.splice(at, 0, lines[at].slice(0, -1 - rnd(20))); break; // (a cut line that is not the last one of its file)
    // (what each entry has, taken out or as another kind of value)
    case 7: case 8: { const { [HAS[rnd(HAS.length)]]: _, ...more } = e, k = Object.keys(e).find((x) => !(x in more))!; lines[at] = put(rnd(2) ? more : { ...more, [k]: [{}, null, true][rnd(3)] }); break; }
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

/** A host whose `fresh` gives a text that is no opaque value, and then one that is; and one whose `fresh` gives nothing at first, to a program that keeps the value */
const NO_OPAQUE = { svc: "type T = opaque\ncontract A { message Ask  message Give(t: T)  queue 1  protocol { initial I  I ? Ask -> W  W ! Give -> I } }\nservice S { provides c: A }", comp: "component C for S { on c?Ask { send c!Give(new) } }",
  messages: ["m1", "m2"].map((id): Parameters<Runtime["receive"]> => ["one", "c", "Ask", [], { id }]), more: (_E?: typeof RuntimeError) => { let n = 0; return { fresh: () => (n++ ? "#a" : "tok") }; } };
const NOTHING = { ...NO_OPAQUE, svc: NO_OPAQUE.svc.replace("message Give(t: T)", "message Give(t: T)  message Kept").replace("W ! Give -> I", "W ! Give -> I  W ! Kept -> I"), comp: "component C for S { var v: T  on c?Ask { if v == none { v = new  send c!Kept } else { send c!Give(v) } } }",
  more: (_E?: typeof RuntimeError) => { let n = 0; return { fresh: () => (n++ ? "#a" : null) as string }; } };
/** what a host without types may give for an opaque value, and how the text of the refusal has it: also what JSON has no form for, and what throws when it is read */
const itself: { self?: unknown } = {}; itself.self = itself;
const ODD: [name: string, v: unknown, said: string][] = [["undefined", undefined, "undefined"], ["null", null, "null"], ["a number", 7, "7"], ["a bigint", 7n, "7n"], ["a symbol", Symbol("x"), "a symbol"], ["a function", () => "#a", "a function"], ["a text that a terminal acts on", "x\u009b\u202e", '"x\\u009b\\u202e"'], ["an object that has itself in it", itself, "a object"],
  ["a proxy whose traps throw", new Proxy({}, new Proxy({}, { get: () => () => { throw new Error("a trap"); } })), "a object"]];
const gives = (v: unknown) => ({ ...NO_OPAQUE, more: (_E?: typeof RuntimeError) => { let n = 0; return { fresh: () => (n++ ? "#a" : v) as string }; } }), ITSELF = gives(itself);
const deep = (n: number): unknown => { let v: unknown = 1; for (let k = 0; k < n; k++) v = [v]; return v; };
/** hosts that give what no line can hold: an error of an external with a number that is not whole, a `retention` with no end, and one with more than its two numbers */
const ASKS = { svc: "contract A { message Ask  message Give  queue 1  protocol { initial I  I ? Ask -> W  W ! Give -> I } }\nservice S { provides c: A  external ok(): bool }", comp: "component C for S { on c?Ask { if ok() { send c!Give } } }", messages: NO_OPAQUE.messages };
const HALF = { ...ASKS, more: (E = RuntimeError) => ({ externals: { ok: () => { throw new E("no", undefined, { code: "runtime.capacity_exceeded", values: { collection: "x", max: 0.5, more: deep(200) } }); } } }) };
const ENDLESS = { ...ASKS, more: (_E?: typeof RuntimeError) => ({ externals: { ok: () => true }, retention: { ids: Infinity, records: 9 } }) }, NOTED = { ...ASKS, more: (_E?: typeof RuntimeError) => ({ externals: { ok: () => true }, retention: { ids: 9, records: 9, note: deep(200) } }) };
/** how many lists and objects a value has, one in another */
const depth = (v: unknown): number => (typeof v === "object" && v !== null ? 1 + Object.values(v).reduce((n: number, x) => Math.max(n, depth(x)), 0) : 0);
/** what the in-process runtime `R` says of these messages of one instance, and its trace */
function inProcessOf(g: Generated, messages: Parameters<Runtime["receive"]>[], more: object, R = Runtime): { outcomes: string[]; text: string } {
  let text = "";
  const rt = new R(g, { ...more, trace: (l: string) => { text += `${l}\n`; } });
  return { outcomes: messages.map((m) => rt.receive(...m).outcome), text };
}

if (!MUTATE) {
  const none = { runs: 0, entries: 0, unknown: 0, apart: 0, stopped: 0, beyond: 0, silent: 0, crashes: 0, files: 0, cut: 0, refused: 0, resent: 0, resentBefore: 0, random: 0, randomApart: 0 }, sums = { "in process": { ...none }, durable: { ...none } };
  const bad: Record<keyof typeof sums | "forms", string[]> = { "in process": [], durable: [], forms: [] };
  let read = 0, damaged = 0, after = 0, deepest = 0;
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
    for (const f of files) for (const l of f.text.split("\n")) try { deepest = Math.max(deepest, depth(JSON.parse(l))); } catch { /* the line that a crash cut */ }
    for (const es of own.k === "malformed" ? [] : own.instances.values()) { const [all, before] = resent(es); sum.resent += all; sum.resentBefore += before; }
    sum.unknown += files.reduce((n, f) => n + f.text.split('"how":"unknown"').length - 1, 0);
    if (name.startsWith("openings past max") && files.some((f) => /"mon":\[[1-9]/.test(f.text) && f.text.includes('"outcome":"refused"'))) sum.refused++;
    const over = own.k !== "malformed" && [...own.instances.values()].some((es) => es.some((e) => e.breach || e.steps?.some((st) => st.violated)));
    if (how === "durable" && r.rejected?.[0].code === "trace.copies" && moreCopies(pair, t, files)) sum.beyond++;
    // (a run of which the component does nothing has no entry, and nothing is said of it; and of one with a breach, or with a dead letter that breaks a property, only what comes before)
    else if (r.result !== (r.entries && !over ? "accepted" : "inconclusive") || (r.inconclusive && r.entries) || (over && !r.stopped) || other) bad[how].push(`${name}, run ${k + 1}${diff ? ` (${diff})` : ""}: ${other ?? why(r)}`);
    // (as they are, those with a whole line put together as one file, and with a line changed)
    if (r.entries) for (let n = -2; n < 4; n++) {
      const fs = n < -1 ? [{ name: "all", text: files.filter((f) => f.text.includes("\n")).map((f, i, all) => (f.text.endsWith("\n") || i === all.length - 1 ? f.text : `${f.text}\n`)).join("") }] : n < 0 ? files : damage(files, rnd);
      if (!fs) continue;
      const [mine, theirs] = readings(pair, fs, store);
      read++; if (mine !== "ok") damaged++;
      if (mine !== theirs || (n < 0 && mine !== "ok")) bad.forms.push(`${name}, run ${k + 1}, ${how}${n < -1 ? ", as one file" : n < 0 ? "" : `, change ${n + 1}`}: ${mine}, and the runtime's reading says ${theirs}`);
    }
  }
  if (!ONLY) {
    // (what a runtime throws is no other way than the model's: the test ends with it)
    class Throws extends Runtime { override receive(): never { throw new Error("a fault of the runtime"); } }
    for await (const [, pair, g] of programs(tmp, (n) => n === "a late Ack")) {
      const t = runsOf(pair, 1, 0)[0], why = await inMemory(g, pair, t, Throws).then(() => "nothing", (e: Error) => e.message);
      line(why === "a fault of the runtime", `a runtime that throws fails the test: ${why}`);
    }
    /** what each runtime says of these messages of one instance, what `also` reads in the entries, and what the checker says of the trace */
    const both = async (name: string, svc: string, comp: string, messages: Parameters<Runtime["receive"]>[], more: () => object, also: (entries: TraceEntry[]) => unknown, want: string): Promise<void> => {
      const pair = load(svc, comp), g = await loadGenerated(pair, tmp, name.replace(/\W+/g, "-")), got: string[] = [];
      for (const how of ["in process", "durable"]) {
        let text = "";
        const write = (l: string): void => { text += `${l}\n`; }, said = { onBreach: () => { got.push("a breach"); }, onNotice: () => {}, onViolation: () => {}, onUnknown: () => {}, ...more() };
        if (how === "durable") {
          const dr = new DurableRuntime(g, { ...said, store: new MemoryStore(), generation: 1, transport: (h) => { h.done("taken"); }, trace: () => ({ write, sync: () => {} }) });
          dr.start(); for (const m of messages) got.push(dr.receive(...m).outcome); dr.exportTrace();
        } else { const r = inProcessOf(g, messages, said); got.push(...r.outcomes); text = r.text; }
        got.push(JSON.stringify(also(text.split("\n").slice(1, -1).map((l) => JSON.parse(l) as TraceEntry))), checkTrace(pair.service, pair.component, [{ name: "t", text }]).result);
      }
      line(got.join() === `${want},${want}`, `${name}: both runtimes say so, with no breach, and the traces are accepted (${got.join()})`);
    };
    // (a port whose key is the instance's: neither runtime reads the key that a message has, and its entry has it)
    await both("a message that names another conversation than its instance's is taken", "type K = opaque\ncontract A { key m: K  message P  message Q  queue 1  protocol { initial I  I ? P -> J  J ! Q -> I } }\nservice S { provides a: A max 1 }", "component C for S per m: K { on a?P { send a!Q } }",
      [["one", "a", "P", [], { id: "m1", key: "#19" }]], () => ({ instanceKey: () => "#1" }), ([e]) => e.steps![0].message!.key, 'received,"#19",accepted');
    // (a value of `new` is the host's where it gives `fresh`: one that is no opaque value is an error of its own, and no step of the model has it)
    await both("a value that the host gave for 'new', which is no opaque value, is refused", NO_OPAQUE.svc, NO_OPAQUE.comp, NO_OPAQUE.messages, NO_OPAQUE.more, ([e]) => [e.refusal!.violation.code, e.refusal!.violation.host], 'violation,received,["runtime.not_opaque",true],accepted');
    await both("nothing that the host gave for 'new', which the program keeps, is refused", NOTHING.svc, NOTHING.comp, NOTHING.messages, NOTHING.more, ([e, f]) => [e.refusal!.violation.code, e.refusal!.violation.host, f.steps![0].sent[0].msg], 'violation,received,["runtime.not_opaque",true,"Kept"],accepted');
    for (const [what, v, said] of ODD) { const h = gives(v); await both(`${what}, which the host gave for 'new', is refused`, h.svc, h.comp, h.messages, h.more, ([e]) => [e.refusal!.violation.code, e.refusal!.violation.host, /gave (.*) for a value of/.exec(e.refusal!.violation.message ?? "")?.[1]], `violation,received,["runtime.not_opaque",true,${JSON.stringify(said)}],accepted`); }
    // (what a host gives may be anything, and a line holds whole numbers, and no more lists and objects than the checker reads)
    await both("an error of a host's external with a number that is not whole is written, and exported", HALF.svc, HALF.comp, HALF.messages, HALF.more, ([e]) => e.refusal!.violation.values, 'violation,violation,{"collection":"x","max":"0.5"},accepted');
    for (const [name, h, want] of [["with no end", ENDLESS, '{"records":9}'], ["with a part of the host's own", NOTED, '{"ids":9,"records":9}']] as const) {
      const pair = load(h.svc, h.comp), { outcomes, text } = inProcessOf(await loadGenerated(pair, tmp, `retention-${want.length}`), h.messages, h.more()), got = `${outcomes.join()}, ${JSON.stringify((JSON.parse(text.split("\n")[0]) as { options: { retention: unknown } }).options.retention)}, ${checkTrace(pair.service, pair.component, [{ name: "t", text }]).result}`;
      line(got === `received,received, ${want}, accepted`, `a retention ${name}: ${got}`);
    }
  }
  const tell = (xs: string[]) => (xs.length ? `; ${xs.length} are not:\n       ${xs.slice(0, 5).map((x) => x.slice(0, 900)).join("\n       ")}` : "");
  for (const how of ["in process", "durable"] as const) {
    const s = sums[how];
    line(!bad[how].length, `${how}: the traces of ${s.runs - s.beyond - s.silent} runs are accepted, ${s.entries} entries in ${s.files} files${how === "durable" ? `, over ${s.crashes} crashes, ${s.cut} within a line of the trace` : ""} (of ${s.stopped} of them what comes before a breach of the assumptions, or up to a dead letter that breaks a property, and the answer is "inconclusive"), and ${s.silent} more have no entry${tell(bad[how])}`);
    if (ONLY) continue; // (these are of all the programs together)
    line(s.refused > 0 && (how !== "durable" || s.cut > 0), `${how}: ${s.refused} of them have openings that were refused and that a property counts`);
    if (how === "durable") line(s.beyond > 0, `${how}: ${s.beyond} of them have more copies than the service declares, after a crash, and are rejected for that`);
    if (how === "durable") line(s.resentBefore > 0 && s.resent > s.resentBefore, `${how}: ${s.resent} entries count an answer given again from a record that was handed once more, ${s.resentBefore} of them before any breach`);
    line(s.unknown > 0, `${how}: ${s.unknown} settlements say that a broker does not have the message that an answer is of`);
    // (a crash may take a run where the model's did not go: a pure external is asked once more, or a unit that the run before handed over cannot be lost. A random run is long, and meets more of them: one in seven leaves, and of the others about one in thirty)
    line(s.runs - s.stopped > s.runs / 2 && s.apart - s.randomApart < (s.runs - s.random) / 10 && s.randomApart < s.random / 5, `${how}: most are checked whole, and ${s.apart} of the runs leave the model's run that they are played from, ${s.randomApart} of the ${s.random} random ones`);
  }
  line(deepest > 4 && deepest <= 9, `no line of either runtime has more than 9 lists and objects, one in another: ${deepest}`);
  line(!bad.forms.length && damaged > read / 4 && (!!ONLY || after > 100), `the two readings of the form agree on ${read} traces, of which ${damaged} are malformed, also on the ${after} entries that are after a breach${tell(bad.forms)}`);
} else {
  const T = "runtime/trace.ts";
  /** `on`: the program that shows it, with all its runs; `host`: the host that shows it, whose trace is then not accepted, or not written */
  const MUTATIONS: (Mutation & { on?: string; host?: typeof NO_OPAQUE | typeof NOTHING | typeof ITSELF | typeof HALF | typeof ENDLESS | typeof NOTED })[] = [
    { name: "a number that is not whole is written as it is", host: HALF, file: T, from: 'typeof x === "number" && !Number.isSafeInteger(x)', to: "false" },
    { name: "a retention with no end is written as it is", host: ENDLESS, file: T, from: "return Number.isSafeInteger(n) ?", to: "return true ?" },
    { name: "a retention is written with all that the host gave", host: NOTED, file: T, from: "=> r ? Object.fromEntries(", to: "=> r ? r as unknown as Json : r ? Object.fromEntries(" },
    { name: "a value of the host's that is no opaque one is said to be the program's", host: NO_OPAQUE, file: T, from: ', "runtime.not_opaque"]', to: "]" },
    { name: "nothing that the host gave is the value of 'new'", host: NOTHING, file: "runtime/index.ts", from: 'if (typeof v !== "string" || !v.startsWith("#")) throw', to: 'if (v != null && (typeof v !== "string" || !v.startsWith("#"))) throw' },
    { name: "what the host gave is said by its JSON form alone", host: ITSELF, file: "runtime/index.ts", from: "'fresh' gave ${shownValue(v)} for", to: "'fresh' gave ${JSON.stringify(v)} for" },
    { name: "an entry has no answers of its externals", file: T, from: "st.act.type, steps: [st], ...leftOf(left) }", to: "st.act.type, steps: [{ ...st, externals: [] }], ...leftOf(left) }" },
    { name: "an entry names the answers given again as new ones", on: "answers from a record", file: T, from: "st.act.type, steps: [st], ...leftOf(left) }", to: "st.act.type, steps: [{ ...st, sent: st.sent.map((m) => (m.ref ? { ...m, id: m.ref } : m)) }], ...leftOf(left) }" },
    { name: "an entry has no instant", file: T, from: "st.act.type, steps: [st], ...leftOf(left) }", to: "st.act.type, steps: [{ ...st, now: undefined }], ...leftOf(left) }" },
    { name: "what was taken is written as lost", file: T, from: "settles: { queue: { port }, ids: [id], how }", to: 'settles: { queue: { port }, ids: [id], how: how === "taken" ? "lost" : how }' },
    { name: "a step that is refused is written as one that is made", file: T, from: 'if (st.outcome === "violation") this.refused(x, [st], st.violation!, seen);\n    else', to: 'if (st.outcome === "violation") st = { ...st, outcome: "received", after: {} };' },
  ];
  await eachMutant(MUTATIONS, async (m, _c, from) => {
    const { Runtime: R, RuntimeError: E } = (await from("runtime/index.ts")) as { Runtime: typeof Runtime; RuntimeError: typeof RuntimeError };
    let first: string | null = null;
    const { on, host } = m as typeof MUTATIONS[number];
    if (host) {
      // (an error of the host's is of the runtime that it is thrown in)
      const pair = load(host.svc, host.comp), g = await loadGenerated(pair, tmp, `host-${MUTATIONS.indexOf(m as typeof MUTATIONS[number])}`);
      const wrong = (R1: typeof Runtime, E1: typeof RuntimeError): string | null => {
        try { const r = checkTrace(pair.service, pair.component, [{ name: "t", text: inProcessOf(g, host.messages, host.more(E1), R1).text }]); return r.result === "accepted" ? null : why(r).slice(0, 300); } catch (e) { return String(e).slice(0, 300); }
      };
      const before = wrong(Runtime, RuntimeError);
      if (before) line(false, `the host of "${m.name}", with no mutation: ${before}`);
      first = wrong(R, E);
    }
    else for await (const [name, pair, g] of programs(tmp, on)) {
      for (const [k, t] of (on ? runsOf(pair, 1000, 0) : runsOf(pair, 4, 1)).entries()) { const r = checkTrace(pair.service, pair.component, (await inMemory(g, pair, t, R)).files); if (r.result === "rejected" || r.result === "malformed") { first = `${name}, run ${k + 1}: ${why(r).slice(0, 300)}`; break; } }
      if (first) break;
    }
    line(!!first, `the runtime's mutation "${m.name}" is found: ${first ?? "NOT FOUND"}`);
  }, true, false);
}
fs.rmSync(tmp, { recursive: true, force: true });
if (failures) { console.error(`${failures} failures`); process.exit(1); }
console.log("trace-runtime: all as expected");
