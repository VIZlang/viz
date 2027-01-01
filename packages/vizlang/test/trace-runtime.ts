// The traces that the runtimes write are runs of the model (Corollary 4.1 of docs/design/item2-proof.md, gate G10 (i)), on the corpus:
//   1. the in-process runtime, which writes each entry before any effect of its step;
//   2. the durable runtime, over crashes at its crash points: inside a step, between its commit and its effects, in the restart,
//      and in the export of the trace, between two lines and within one, whose entries are then in two files;
//   3. the two readings of a trace's form, that of the checker (src/trace/form.ts) and that of the runtime's gates
//      (`wellFormed`), say the same of these traces, and of each with a line changed.
//   tsx test/trace-runtime.ts [--long] [--only NAME]
//   tsx test/trace-runtime.ts --mutations     an entry that the runtime writes with less, or with something else, is rejected
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Runtime, type Generated } from "../src/runtime/index.js";
import { DurableRuntime, messageOf, payloadOf, type HandOff } from "../src/runtime/durable/index.js";
import { MemoryStore } from "../src/runtime/store/memory.js";
import { canonical } from "../src/runtime/store/canonical.js";
import { stateHash } from "../src/runtime/store/rule.js";
import { commitKey, type Json, type OutboxEntry } from "../src/runtime/store/types.js";
import { wellFormed } from "../src/runtime/trace.js";
import type { Delivery } from "../src/runtime/index.js";
import { readTrace, type TraceFile } from "../src/trace/form.js";
import { checkTrace, otherProgram, type TraceReport } from "../src/trace/index.js";
import {
  MODEL_OPTIONS, VirtualTime, compare, dateBase, inProcess, load, loadGenerated, observed, scriptedExternals, semantics, traces, watchSends, type Pair, type Trace, type Transport,
} from "../../../test/conformance/harness.js";
import { corpus } from "./broker-corpus.js";
import { eachMutant, type Mutation } from "./mutant.js";
import { programs as directed } from "./trace-programs.js";
import { rng, write } from "./trace-writer.js";

const LONG = process.argv.includes("--long"), at = process.argv.indexOf("--only"), ONLY = at > 0 ? process.argv[at + 1] : undefined, MUTATE = process.argv.includes("--mutations");
let failures = 0;
const line = (ok: boolean, what: string): void => { if (!ok) failures++; console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-trace-"));

class Crash extends Error {}
/** the run of the model goes where this transport does not: what came before is in the trace */
class Outside extends Error {}

/** The durable runtime as a transport of the conformance harness, over one store: `crash` says at which of the crash points that it passes it ends, and a run
 *  of the next generation goes on from the store. `counts`: it takes a peer for one that acts on a copy, so a unit that it hands again is counted */
function durable(g: Generated, pair: Pair, crash: (n: number) => boolean, counts: boolean): { net: Transport; end(): void; files: TraceFile[]; store: MemoryStore; crashes(): number; cut(): number } {
  const store = new MemoryStore(), vt = new VirtualTime(), w = watchSends(g), ext = scriptedExternals(pair.service, w.sends), files: TraceFile[] = [], x = "one";
  vt.now = dateBase(g.component.clocks);
  let dr!: DurableRuntime, generation = 0, hands: HandOff[] = [], points = 0, crashes = 0, cut = 0, over = false;
  const pending: { key: string; port: string; id: string; how: "taken" | "lost" | "unknown" }[] = [], drained = new Set<string>();
  const point = (): void => { if (!over && crash(++points)) { crashes++; throw new Crash(); } };
  /** a run that ends as it writes a line: a part of it is in the file, or nothing, or all but its end */
  const lineOf = (f: TraceFile, l: string): void => {
    if (over || !crash(++points)) { f.text += `${l}\n`; return; }
    const part = l.slice(0, (points * 31) % (l.length + 1));
    f.text += part;
    crashes++;
    if (part && part !== l) cut++;
    throw new Crash();
  };
  const live = () => new Map((store.read(x).state?.man.live ?? []).map((e) => [e.key as string, e] as const));
  const open = (key: string): boolean => { const e = live().get(key); return e?.kind === "outbox" && e.status === "unsettled"; };
  const answer = (): void => {
    for (const h of [...hands]) {
      const ps = h.keys.map((k) => pending.find((p) => p.key === k));
      if (!hands.includes(h) || ps.some((p) => !p)) continue;
      const how = ps[0]!.how;
      if (ps.some((p) => p!.how !== how)) throw new Outside("a unit of which one message is taken and another is lost");
      // (an attempt of an earlier run may have arrived: such a unit is handed again, and not lost)
      const D = store.read(x), head = D.state && D.records.get(commitKey(D.state.v, D.state.c));
      if (how === "lost" && (h.keys.some((k) => (live().get(k as string) as { held?: unknown } | undefined)?.held !== undefined) || (generation > 1 && (head as { gen?: number } | undefined)?.gen !== generation))) throw new Outside("a unit lost that an earlier run may have handed");
      hands.splice(hands.indexOf(h), 1);
      // (the runtime's word `unknown`, that the broker does not have the message that is answered, is `absent` of a transport: its own `unknown` leaves the message on its way)
      h.done(how === "unknown" ? "absent" : how);
    }
  };
  const boot = (): void => {
    for (;;) {
      generation++;
      hands = [];
      dr = new DurableRuntime(w.generated, {
        store, generation, externals: ext.externals, ...MODEL_OPTIONS, ...vt.options, counters: vt.counters(g), ...(counts ? {} : { copies: () => false }),
        transport: (h) => { hands.push(h); answer(); }, hook: point, onBreach: () => {}, onUnknown: () => {}, onNotice: () => {}, onViolation: () => {},
        trace: (id) => { const f = { name: `${id}.${generation}.viztrace`, text: "" }; files.push(f); return { write: (l) => lineOf(f, l), sync: point }; },
      });
      try { dr.start(); return; } catch (e) { if (!(e instanceof Crash)) throw e; }
    }
  };
  /** what an input gives, asked again after each crash as a client does: its commit answers, where it was made */
  const ask = (externals: boolean[], f: (again: boolean, ack: (d: Delivery) => void) => Delivery): Delivery => {
    for (let again = false; ; again = true) {
      let said: Delivery | undefined;
      const calls = ext.calls.length;
      ext.answers.splice(0, ext.answers.length, ...externals);
      try { return f(again, (d) => { said = d; }); } catch (e) {
        if (!(e instanceof Crash)) throw e;
        boot();
        if (said) return said;
        if (ext.answers.length) ext.calls.splice(calls);
      }
    }
  };
  const quiet = <T>(f: () => T): T | undefined => { try { return f(); } catch (e) { if (!(e instanceof Crash)) throw e; boot(); return undefined; } };
  boot();
  const keyOf = (key: unknown) => (typeof key === "string" ? { key } : {});
  const net: Transport = {
    async deliver(port, msg, values, id, externals, key, sender, delivery) {
      return observed(ask(externals, (again, ack) => dr.receive(x, port, msg, values, { id, ...keyOf(key), ...(sender === undefined ? {} : { sender }), ...(delivery === undefined ? {} : { delivery }), retry: again, ack })));
    },
    async dead(port, msg, values, id, delivery, key, sender) { return observed(ask([], (_again, ack) => dr.deadLetter(x, port, msg, values, { id, delivery, ...keyOf(key), ...(sender === undefined ? {} : { sender }), ack }))); },
    async settle(port, id, how) {
      const D = store.read(x), all = [...D.records].flatMap(([k, r]) => (r.kind === "outbox" && open(k) && !pending.some((p) => p.key === k) ? [[k as string, r] as const] : [])).sort(([, a], [, b]) => a.v - b.v || a.j - b.j);
      const of = all.find(([, r]) => { const o = messageOf(r); return o.port === port && (o.ref ?? o.id) === id; });
      if (!of) return; // (a step settled it: a later message of the peer shows that it had it)
      if (all.find(([, r]) => canonical(r.queue as unknown as Json) === canonical(of[1].queue as unknown as Json))![0] !== of[0]) throw new Outside("a message settled before an earlier one of its queue");
      pending.push({ key: of[0], port, id, how });
      quiet(answer);
      for (let k = pending.length - 1; k >= 0; k--) if (!open(pending[k].key)) pending.splice(k, 1);
      hands = hands.filter((h) => h.keys.every((k) => open(k as string)));
    },
    async snapshot() {
      const view = new Runtime(w.generated, { ...MODEL_OPTIONS, externals: ext.externals, clock: () => vt.now, counters: vt.counters(g) });
      view.importInstance(x, payloadOf(store.read(x).state)?.inst ?? null);
      for (const p of pending) view.settle(x, p.port, p.id, p.how);
      view.tick(x);
      return view.snapshot(x);
    },
    async drain() {
      const fresh = [...store.read(x).records].flatMap(([k, r]) => (r.kind === "outbox" && !drained.has(k) ? [[k as string, r as OutboxEntry] as const] : [])).sort(([, a], [, b]) => a.v - b.v || a.j - b.j);
      for (const [k] of fresh) drained.add(k);
      return fresh.map(([, r]) => messageOf(r));
    },
    async advance(ms) { vt.now += ms; for (;;) { const r = quiet(() => dr.tick(x)); if (r) return { late: r.late }; } },
    async fire(timer, externals, key) { const n = vt.timerGen(x, timer, key); over = true; try { return observed(ask(externals, () => dr.fire(x, timer, n, key))); } finally { over = false; } },
    async timeout(port, msg, externals, key) { const n = vt.timeoutGen(x, port, msg, key); over = true; try { return observed(ask(externals, () => dr.timeout(x, port, msg, n, key))); } finally { over = false; } },
    base: () => dateBase(g.component.clocks),
    async move(name, delta) { vt.line.set(name, (vt.line.get(name) ?? 0) + delta); },
    async calls() { return ext.calls.splice(0); },
    step(k) { if (k % 4 === 3) quiet(() => dr.exportTrace()); },
  };
  return { net, end: () => { over = true; if (dr.exportTrace().entries > 0) dr.exportTrace(); }, files, store, crashes: () => crashes, cut: () => cut };
}

/** some runs of the model: the shortest to some of its steps, and random ones */
function runsOf(pair: Pair, targets: number, seeds: number): Trace[] {
  const all = traces(pair, 2000).traces, every = Math.max(1, Math.floor(all.length / targets)), out = all.filter((_t, k) => k % every === 0).slice(0, targets);
  // (one with dates starts at an instant that the writer does not know)
  if (!pair.component.clocks?.length) for (let seed = 1; seed <= seeds; seed++) out.push({ target: `random ${seed}`, steps: write(pair, seed, { steps: 60 }).run });
  return out;
}

/** the trace that a run of the in-process runtime `R` writes, and where the run went another way than the model's */
async function inMemory(g: Generated, pair: Pair, t: Trace, R: typeof Runtime): Promise<{ files: TraceFile[]; diff: string | null }> {
  const f = { name: "t", text: "" };
  class Traced extends R { constructor(x: Generated, o: object) { super(x, { ...o, trace: (l: string) => { f.text += `${l}\n`; } } as never); } }
  let diff: string | null;
  try { diff = await compare(pair, t, inProcess(g, pair.service, "one", Traced)); } catch (e) { diff = (e as Error).message; }
  return { files: [f], diff };
}
const why = (r: TraceReport): string => `${r.result} ${JSON.stringify(r.rejected?.[0] ?? r.inconclusive?.[0] ?? r.malformed)}`;
async function* programs(only = ONLY): AsyncGenerator<[string, Pair, Generated]> {
  // (the module of a program is loaded once, by the number of the program, which is the same whatever is chosen)
  let n = 0, chosen = 0;
  for (const p of [...corpus(), ...directed.map((d) => ({ name: d.name, svc: d.svc, comp: d.comp }))]) {
    n++;
    if (only && !p.name.includes(only)) continue;
    chosen++;
    let pair: Pair;
    try { pair = load(p.svc, p.comp); } catch { continue; }
    yield [p.name, pair, await loadGenerated(pair, tmp, `${n}`)];
  }
  if (!chosen) throw new Error(`no program has the name '${only}'`);
}

/** What the two readings of the form say of these lines, where it is of the rules that both have: the rules on ids and on what a step changed (W4 to W7) are the
 *  search's here, which rejects what breaks them */
const BOTH = new Set(["form", "W1", "W2", "W3", "W8"]);
function readings(pair: Pair, files: TraceFile[], store: MemoryStore | undefined): [string, string] {
  const heads = store && new Map(store.list().map((x) => [x, store.read(x).state] as const));
  const mine = readTrace(files, heads && new Map([...heads].map(([x, s]) => [x, s && { v: s.v, hstate: stateHash(s) }] as const)));
  const theirs = wellFormed(files.map((f) => f.text.split("\n")), { sem: semantics(pair), ...(heads ? { heads } : {}) });
  return [mine.k === "malformed" ? mine.rule : "ok", theirs.ok || !BOTH.has(theirs.rule) ? "ok" : theirs.rule];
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

if (!MUTATE) {
  const none = { runs: 0, entries: 0, unknown: 0, apart: 0, stopped: 0, crashes: 0, files: 0, cut: 0, refused: 0 }, sums = { "in process": { ...none }, durable: { ...none } };
  const bad: Record<keyof typeof sums | "forms", string[]> = { "in process": [], durable: [], forms: [] };
  let read = 0, damaged = 0;
  for await (const [name, pair, g] of programs()) for (const [k, t] of runsOf(pair, LONG || /dead letter/.test(name) ? 40 : 6, LONG ? 10 : /dead letter/.test(name) ? 4 : 2).entries()) for (const how of ["in process", "durable"] as const) {
    // (the durable runtime takes no service with request clauses)
    if (how === "durable" && pair.service.ports.some((q) => q.contract.requests)) continue;
    const sum = sums[how], rnd = rng(k + 1);
    let files: TraceFile[], diff: string | null, store: MemoryStore | undefined;
    if (how === "in process") ({ files, diff } = await inMemory(g, pair, t, Runtime)); else {
      const every = [0, 7, 15, 40][k % 4], d = durable(g, pair, () => every > 0 && rnd(every) === 0, k % 2 === 1);
      try { diff = await compare(pair, t, d.net); } catch (e) { if (!(e instanceof Outside)) throw e; diff = e.message; }
      d.end();
      ({ files, store } = d);
      sum.crashes += d.crashes();
      sum.cut += d.cut();
    }
    const r = checkTrace(pair.service, pair.component, files), other = r.entries ? otherProgram(pair.service, pair.component, readTrace(files) as never) : null;
    sum.runs++; sum.entries += r.entries; sum.files += files.length; if (diff) sum.apart++; if (r.stopped) sum.stopped++;
    sum.unknown += files.reduce((n, f) => n + f.text.split('"how":"unknown"').length - 1, 0);
    if (name.startsWith("openings past max") && files.some((f) => /"mon":\[[1-9]/.test(f.text) && f.text.includes('"outcome":"refused"'))) sum.refused++;
    if (r.result !== "accepted" || other) bad[how].push(`${name}, run ${k + 1}${diff ? ` (${diff})` : ""}: ${other ?? why(r)}`);
    // (as they are, those with a whole line put together as one file, and with a line changed)
    if (r.entries) for (let n = -2; n < 4; n++) {
      const fs = n < -1 ? [{ name: "all", text: files.filter((f) => f.text.includes("\n")).map((f, i, all) => (f.text.endsWith("\n") || i === all.length - 1 ? f.text : `${f.text}\n`)).join("") }] : n < 0 ? files : damage(files, rnd);
      if (!fs) continue;
      const [mine, theirs] = readings(pair, fs, store);
      read++; if (mine !== "ok") damaged++;
      if (mine !== theirs || (n < 0 && mine !== "ok")) bad.forms.push(`${name}, run ${k + 1}, ${how}${n < -1 ? ", as one file" : n < 0 ? "" : `, change ${n + 1}`}: ${mine}, and the runtime's reading says ${theirs}`);
    }
  }
  const tell = (xs: string[]) => (xs.length ? `; ${xs.length} are not:\n       ${xs.slice(0, 5).map((x) => x.slice(0, 900)).join("\n       ")}` : "");
  for (const how of ["in process", "durable"] as const) {
    const s = sums[how];
    line(!bad[how].length, `${how}: the traces of ${s.runs} runs are accepted, ${s.entries} entries in ${s.files} files${how === "durable" ? `, over ${s.crashes} crashes, ${s.cut} within a line of the trace` : ""} (${s.stopped} of them up to a breach of the assumptions, or to a dead letter that breaks a property)${tell(bad[how])}`);
    if (ONLY) continue; // (these are of all the programs together)
    line(s.refused > 0 && (how !== "durable" || s.cut > 0), `${how}: ${s.refused} of them have openings that were refused and that a property counts`);
    line(s.unknown > 0, `${how}: ${s.unknown} settlements say that a broker does not have the message that an answer is of`);
    line(s.runs - s.stopped > s.runs / 2 && s.apart < s.runs / 10, `${how}: most are checked whole, and ${s.apart} of the runs leave the model's run that they are played from`);
  }
  line(!bad.forms.length && damaged > read / 4, `the two readings of the form agree on ${read} traces, of which ${damaged} are malformed${tell(bad.forms)}`);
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
    for await (const [name, pair, g] of programs(on)) {
      for (const [k, t] of (on ? runsOf(pair, 1000, 0) : runsOf(pair, 4, 1)).entries()) { const r = checkTrace(pair.service, pair.component, (await inMemory(g, pair, t, R)).files); if (r.result !== "accepted") { first = `${name}, run ${k + 1}: ${why(r).slice(0, 300)}`; break; } }
      if (first) break;
    }
    line(!!first, `the runtime's mutation "${m.name}" is found: ${first ?? "NOT FOUND"}`);
  }, true, false);
}
fs.rmSync(tmp, { recursive: true, force: true });
if (failures) { console.error(`${failures} failures`); process.exit(1); }
console.log("trace-runtime: all as expected");
