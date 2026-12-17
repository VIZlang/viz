// Milestone M4a of docs/design/durable-proof.md (section 9): the gates of the durable runtime on the reference store,
// src/runtime/durable/ (section 3, with the fencing of docs/design/durable-op6.md R1 to R6 but R3, which is the HTTP
// adapter's, M4b). Each gate runs on the runtime's code as it is, and on each mutation of G6 that M4a's code carries;
// every gate must pass on the code, and every mutation must fail at least one gate.
//
//   scenario  a small component (a provides port that answers with two messages, a requires port that gets two per
//             step), its steps, publishers and settlements on the reference store: the payload, the response index,
//             a retry answered from it with no commit, an `unknown` hand-off kept in flight (never `lost`, Q3);
//   order     every commit and every effect (an acknowledgement, a retry's answer, a hand-off) is followed by a check
//             of its instance before anything else happens on it (STEP lines 8 and 11, PUBLISH line 5, 5.4), on the
//             scenario and on the traces of two examples;
//   publish   PUBLISH (3.5): a unit is every unsettled entry of the oldest commit of its queue (Q1), handed whole; the
//             next unit of a queue is handed only after the settlement of the previous one is committed (Q9);
//   unit      the unit receipt (3.7): one commit for the whole unit, nothing committed if a message of it is refused,
//             a retry of the unit answered from the response index, a unit partly taken before reported and not run;
//   restart   RESTART (3.6, R5): the fence before any read; every instance checked before the runtime acts on any;
//             a breach quarantines its instance, and nothing is done on it;
//   fence     R2, R5: a run started after another fences it; the older run's next check is fenced, it stops as at a
//             crash (no effect), and the newer run's restart finds no breach;
//   r6        R6: two runs, the first paused at its acknowledgement while the second takes over: the second run's
//             first commit leaves a tombstone on the client's input; the first run, resumed, answers, is fenced at its
//             check and writes `STOP-1` after its last effect (Fact S); another of its paused effects is not sent
//             (the stop flag); a commit of the second run whose read came before `STOP-1` keeps the tombstone; the
//             next one lists the stop records before its read and lifts it;
//   clock     Q7 (D-FT-3): without a clock of the host, model time is monotonic within a run and across restarts (from
//             the largest instant the store holds) while the wall clock steps back, which is a notice;
//   f1        F1: the replay of a `dedup` copy sends the replies with the ids they were first sent with, on the traces
//             of the examples and cases that have a `dedup` port;
//   g1        G1 (8.1): every conformance trace of every example and conformance case, run on the durable runtime
//             and compared with `viz run` after every step (the harness of test/conformance: events, variables,
//             protocol, the messages in flight, time, external calls), with no crash, with a crash at every crash
//             point it reaches (single), and with a second crash at each of the next three points after the first
//             (paired; on every trace of a pair with at most 250 traces, on an even sample of 250 of the others); a crashed run restarts on the same store, and the client resends by id until answered
//             (EA3: a retry answered from the response index); at the end every input committed is retried and must
//             get the response the step gave, with no commit. G2's converse: no store breach in any of these runs.
//
//   tsx test/durable-runtime.ts [--quick] [--gate NAME] [--mutant NAME | --no-mutants] [--pair NAME]
// (--pair: g1 on one example or case only, such as examples/payment/component.viz or cases/time.)
// With --quick (part of `npm test`), g1 runs a few examples and cases (at most 12 traces each) and its paired crashes on
// a sample. A mutation stops at the first gate it fails (the gates run in the order above, the cheapest first). The exit
// code is 1 when a gate fails on the code, or a mutation passes every gate (with --gate, a mutation that survives the one
// gate is reported, not failed). An unknown --gate, --mutant or --pair, or --mutant with --no-mutants, is an error.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { generateTs } from "../src/gen/ts.js";
import type * as DurT from "../src/runtime/durable/index.js";
import type * as StoreT from "../src/runtime/store/index.js";
import type * as RtT from "../src/runtime/index.js";
import type { Delivery, Generated, Outbound } from "../src/runtime/index.js";
import type { RecordKey, Txn } from "../src/runtime/store/index.js";
import type { Value } from "../src/lang/typecheck.js";
import {
  MODEL_OPTIONS, VirtualTime, compare, dateBase, load, observed, traces, watchSends,
  type ExtCall, type Pair, type Trace, type Transport,
} from "../../../test/conformance/harness.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, "..", "..", "..");
const srcDir = path.join(here, "..", "src");
const quick = process.argv.includes("--quick");
const argOf = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : undefined; };

// ---------------------------------------------------------------------------------------------------------------
// The mutations of G6 that M4a's code carries (section 9). Each replaces texts of src/ in a copy of the directory.

interface Mutation { name: string; what: string; file: string; edits: [string, string][] }
const DUR = "runtime/durable/index.ts";
const MUTATIONS: Mutation[] = [
  { name: "no-post-ack-check", what: "no check after the acknowledgement (STEP line 11)", file: DUR,
    edits: [["yield \"chi5\";\n          this.checkX(x, this.store.read(x));", "yield \"chi5\";"]] },
  { name: "replay-new-ids", what: "F1 unfixed: a replay sends its copies with new ids", file: "runtime/index.ts",
    edits: [["const given = this.replyIds(inst, i, dedId, fresh);", "const given: string[] | undefined = undefined;"]] },
  { name: "restart-acts-first", what: "the restart acting on an instance before it has checked every instance", file: DUR,
    edits: [["      healthy.push(x);\n", "      healthy.push(x);\n      this.base = Date.now(); this.t0 = performance.now(); yield* this.pumpAll(x);\n"]] },
  { name: "publisher-not-sequential", what: "the publisher not sequential: it hands the next unit of its queue without waiting for the settlement of the one in flight", file: DUR,
    edits: [
      ["private headUnit(D: Snapshot, qk: string): {", "private headUnit(D: Snapshot, qk: string, skip: RecordKey[] = []): {"],
      ["queueKey(r.queue) === qk) es.push(r);", "queueKey(r.queue) === qk && !skip.includes(e.key)) es.push(r);"],
      ["        if (p.unit.some((k) => { const e = live.get(k); return e?.kind === \"outbox\" && e.status === \"unsettled\"; })) return;\n", ""],
      ["const u = this.headUnit(D, qk);", "const u = this.headUnit(D, qk, p.unit);"],
    ] },
  { name: "units-split", what: "with Q1, units split: the publisher hands one message at a time", file: DUR,
    edits: [["const unit = es.filter((e) => e.v === es[0].v && e.c === es[0].c);", "const unit = [es[0]];"]] },
  { name: "unit-per-message", what: "a unit receipt in one commit per message", file: DUR,
    edits: [["    return this.drive(entity, this.unitSteps(entity, port, msgs, o));",
      "    const ds = msgs.map((m) => this.receive(entity, port, m.msg, m.values, { id: m.id, retry: true, ...(o.key !== undefined ? { key: o.key } : {}), ...(o.from !== undefined ? { from: o.from } : {}) }));\n" +
      "    const a: UnitAnswer = { outcome: ds.every((d) => d.outcome !== \"violation\" && d.outcome !== \"deferred\") ? \"taken\" : \"refused\", deliveries: ds };\n" +
      "    o.ack?.(a);\n    return a;"]] },
  { name: "no-R5", what: "R5 removed: the restart reads before it fences", file: DUR,
    edits: [["if (this.store.fence(this.g) !== \"ok\")", "if (false)"]] },
  { name: "no-R2-stop", what: "R2 removed in the runtime: a fenced check does not stop the run", file: DUR,
    edits: [["      this.stopRun(`fenced: the store's generation is ${result.F}`);\n      throw new RunStopped(`fenced at a check of '${x}' (K6)`);", "      return;"]] },
  { name: "no-R6-mark", what: "R6 removed: no tombstones", file: DUR,
    edits: [["firstOfRun: !m.committed, settles: o.settles, settledBy, r6,", "firstOfRun: !m.committed, settles: o.settles, settledBy,"]] },
  { name: "no-R6-flag", what: "R6's stop flag not tested at an effect", file: DUR,
    edits: [["    if (this.stopped) throw new RunStopped(\"an effect after the stop is not sent\");\n", ""]] },
  { name: "no-R6-stop", what: "R6's stop record not written", file: DUR,
    edits: [["    this.store.stop(this.g, { reason, nonce: this.nonce, effects });\n", ""]] },
  { name: "R6-late-listing", what: "R6's listing after the check: the stop records a commit lifts on are listed at the commit", file: DUR,
    edits: [["firstOfRun: !m.committed, settles: o.settles, settledBy, r6,", "firstOfRun: !m.committed, settles: o.settles, settledBy, r6: (this.listStops(), { ...r6, fenced: [...this.fenced], stopped: new Set(this.found) }),"]] },
  { name: "R6-listing-once", what: "R6's listing only before the first read of an instance, not when a tombstone waits", file: DUR,
    edits: [["if (!m.listed || m.waits) this.listStops();", "if (!m.listed) this.listStops();"]] },
];

// ---------------------------------------------------------------------------------------------------------------
// The code under test: the sources, or a copy of src/ with a mutation applied. Each has its own generated modules,
// which import its runtime (one copy of the runtime per module: `instanceof` must see one class).

interface Mod { name: string; src: string; D: typeof DurT; S: typeof StoreT; R: typeof RtT; gens: Map<string, Generated> }
let tmpRoot: string | null = null; // removed in main's finally
const tmp = () => (tmpRoot ??= fs.mkdtempSync(path.join(os.tmpdir(), "viz-durable-runtime-")));

async function loadMod(mu?: Mutation): Promise<Mod> {
  let src = srcDir;
  if (mu) {
    src = path.join(tmp(), "src", mu.name);
    fs.cpSync(srcDir, src, { recursive: true });
    const f = path.join(src, mu.file);
    let text = fs.readFileSync(f, "utf8");
    for (const [from, to] of mu.edits) {
      const n = text.split(from).length - 1;
      if (n !== 1) throw new Error(`mutation ${mu.name}: the text to replace occurs ${n} times in ${mu.file}`);
      text = text.replace(from, () => to);
    }
    fs.writeFileSync(f, text);
  }
  const url = (p: string) => pathToFileURL(path.join(src, ...p.split("/"))).href;
  return {
    name: mu?.name ?? "code", src,
    D: await import(url("runtime/durable/index.ts")), S: await import(url("runtime/store/index.ts")), R: await import(url("runtime/index.ts")),
    gens: new Map(),
  };
}

let genCount = 0;
async function generatedFor(mod: Mod, pair: Pair, name: string): Promise<Generated> {
  const k = `${name}`;
  const have = mod.gens.get(k);
  if (have) return have;
  const runtime = pathToFileURL(path.join(mod.src, "runtime", "index.ts")).href;
  const code = generateTs(pair.service, pair.component, { runtime, sources: { service: pair.serviceSrc, component: pair.componentSrc } });
  const dir = path.join(tmp(), "gen", mod.name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), '{"type":"module"}\n');
  const file = path.join(dir, `m${++genCount}.ts`);
  fs.writeFileSync(file, code);
  const g = ((await import(pathToFileURL(file).href)) as { generated: Generated }).generated;
  mod.gens.set(k, g);
  return g;
}

/** a gate collects its failures; it stops at the first few */
class Fails {
  list: string[] = [];
  ok(cond: boolean, what: string) { if (!cond && this.list.length < 5) this.list.push(what); return cond; }
  get full() { return this.list.length >= 5; }
}

// ---------------------------------------------------------------------------------------------------------------
// The pairs: the examples and the conformance cases.

interface Named { name: string; pair: Pair }
function allPairs(): Named[] {
  const read = (p: string) => fs.readFileSync(p, "utf8");
  const out: Named[] = [];
  const ex = path.join(ROOT, "examples");
  for (const d of fs.readdirSync(ex).sort()) {
    const dir = path.join(ex, d);
    if (!fs.existsSync(path.join(dir, "service.viz"))) continue;
    for (const f of fs.readdirSync(dir).sort()) {
      if (!f.endsWith(".viz") || f === "service.viz") continue;
      out.push({ name: `examples/${d}/${f}`, pair: load(read(path.join(dir, "service.viz")), read(path.join(dir, f))) });
    }
  }
  const cases = path.join(ROOT, "test", "conformance", "cases");
  for (const d of fs.readdirSync(cases).sort()) {
    out.push({ name: `cases/${d}`, pair: load(read(path.join(cases, d, "service.viz")), read(path.join(cases, d, "component.viz"))) });
  }
  // and one of this file, for F1: a `dedup` port whose handler answers on it
  out.push({ name: "dedup-reply", pair: load(DEDUP_SVC, DEDUP_COMP) });
  return out;
}
let pairsCache: Named[] | null = null;
const pairs = () => (pairsCache ??= allPairs());
const tracesCache = new Map<string, Trace[]>();
const tracesOf = (n: Named) => { let t = tracesCache.get(n.name); if (!t) tracesCache.set(n.name, (t = traces(n.pair).traces)); return t; };

/** the crash point that may come between a commit or an effect and the check after it (3.8): χ3 after a commit, χ5
 *  after an acknowledgement, π2 after a hand-off; no other point, and nothing else on the instance */
const ALLOWED: Record<string, DurT.Point[]> = { commit: ["chi3"], ack: ["chi5"], handoff: ["pi2"], retry: [] };

// ---------------------------------------------------------------------------------------------------------------
// The durable runtime as a transport of the conformance harness, with crashes.

class Crash extends Error { constructor() { super("crash"); } }
/** a run G1 counts as not comparable step by step, rather than failing (a choice where the design is silent): a unit
 *  settled part taken and part lost, settled out of order, or lost while a later run holds it, and a copy answered
 *  from the response index after a crash */
class Inapplicable extends Error {}

/** External predicates that answer from a list, as the harness's `scriptedExternals`, with the memo of the pure ones
 *  saved and restored around an attempt that a crash cut (the retry asks again). */
function scripted(service: Pair["service"], at: () => number) {
  const answers: boolean[] = [];
  const calls: ExtCall[] = [];
  let known = new Map<string, boolean>();
  const pure = new Set(service.pure ?? []);
  const externals: Record<string, (...a: Value[]) => boolean> = {};
  for (const name of service.externals.keys()) {
    externals[name] = (...a: Value[]) => {
      const key = JSON.stringify([name, a]);
      let r: boolean;
      if (pure.has(name) && known.has(key)) r = known.get(key)!;
      else {
        if (!answers.length) throw new Error(`the runtime called '${name}' more often than the trace`);
        r = answers.shift()!;
        if (pure.has(name)) known.set(key, r);
      }
      calls.push({ name, args: [...a], at: at(), result: r });
      return r;
    };
  }
  return { answers, calls, externals, save: () => new Map(known), restore: (k: Map<string, boolean>) => { known = new Map(k); } };
}

interface RunLog {
  /** store breaches (G2's converse: none on the honest store) */
  breaches: string[];
  /** a commit or an effect not followed by a check of its instance */
  order: string[];
  /** F1: a replay whose copies do not have the ids of the replies they repeat */
  f1: string[];
  replays: number;
  /** the replies the replays repeated */
  replayedIds: number;
  /** a retry of a committed input at the end that did not get the step's response, or committed */
  retry: string[];
  crashes: number;
  hooks: number;
}

/**
 * The transport: the durable runtime on a reference store, crashed at the hook calls numbered in `crashAt` (counted
 * over the whole run, restarts included). The network of the harness is the model's: the messages it holds are the
 * store's outbox entries, in commit order; the publisher's hand-offs are answered once the harness has settled every
 * message of the unit (taken or lost: a unit settled part taken, part lost is outside Q1, and the trace is
 * inapplicable); a settlement the harness makes before the unit's is committed is applied to the snapshot, as the
 * 0.1 runtime would have applied it at once.
 */
function durableNet(mod: Mod, generated: Generated, pair: Pair, entity: string, crashAt: Set<number>) {
  const store = new mod.S.MemoryStore();
  const w = watchSends(generated);
  const ext = scripted(pair.service, w.sends);
  const vt = new VirtualTime();
  vt.now = dateBase(generated.component.clocks);
  const log: RunLog = { breaches: [], order: [], f1: [], replays: 0, replayedIds: 0, retry: [], crashes: 0, hooks: 0 };
  let g = 0;
  let dr!: DurT.DurableRuntime;
  let handoffs: DurT.HandOff[] = [];
  const pending: { key: RecordKey; port: string; id: string; how: "taken" | "lost" }[] = [];
  const drained = new Set<RecordKey>();
  let callsOut: ExtCall[] = [];
  // the order of a run's events: after a commit or an effect on x, the next event on x is a check
  let owed = new Map<string, { what: string; kind: string }>();
  let opCommits: Txn[] = [];
  let retried = false;
  let ending = false;
  const observe = (e: DurT.RunEvent) => {
    if (e.t === "stop") return;
    if (e.t === "check") { owed.delete(e.x); return; }
    if (e.t === "effect" && e.kind === "refusal") return;
    const was = owed.get(e.x);
    const what = e.t === "commit" ? `a commit (${e.T.commit.step})` : `an effect (${e.kind})`;
    if (was) log.order.push(`${was.what}, then ${what}, with no check of '${e.x}' between`);
    owed.set(e.x, { what, kind: e.t === "commit" ? "commit" : e.kind });
    if (e.t === "commit" && e.result === "ok") opCommits.push(e.T);
    if (e.t === "effect" && e.kind === "retry") retried = true;
  };
  const hook = (p: DurT.Point) => {
    for (const [x, was] of owed) if (!ALLOWED[was.kind]?.includes(p)) log.order.push(`${was.what}, then the point ${p}, with no check of '${x}' between`);
    if (ending) return;
    log.hooks++;
    if (crashAt.has(log.hooks)) { log.crashes++; throw new Crash(); }
  };
  const settledOrHeld = () => {
    const D = store.read(entity);
    return new Map((D.state?.man.live ?? []).map((e) => [e.key, e] as const));
  };
  const answer = () => {
    for (const h of [...handoffs]) {
      if (!handoffs.includes(h)) continue;
      const ps = h.keys.map((k) => pending.find((p) => p.key === k));
      if (ps.some((p) => !p)) continue;
      const hows = new Set(ps.map((p) => p!.how));
      if (hows.size > 1) throw new Inapplicable("a unit settled part taken, part lost (Q1 takes a unit whole)");
      const how = [...hows][0];
      const live = settledOrHeld();
      if (how === "lost" && h.keys.some((k) => live.get(k)?.held !== undefined)) throw new Inapplicable("a unit lost that a later run holds (R4: handed again, beyond the trace)");
      handoffs.splice(handoffs.indexOf(h), 1);
      h.done(how);
    }
  };
  const prune = () => {
    const live = settledOrHeld();
    const open = (k: RecordKey) => { const e = live.get(k); return e?.kind === "outbox" && e.status === "unsettled"; };
    for (let i = pending.length - 1; i >= 0; i--) if (!open(pending[i].key)) pending.splice(i, 1);
    handoffs = handoffs.filter((h) => h.keys.every(open));
  };
  const boot = () => {
    for (;;) {
      g++;
      handoffs = [];
      owed = new Map();
      dr = new mod.D.DurableRuntime(w.generated, {
        store, generation: g, externals: ext.externals, ...MODEL_OPTIONS, ...vt.options, counters: vt.counters(generated),
        transport: (h) => { handoffs.push(h); answer(); },
        hook, observe,
        onStoreBreach: (x, b) => { log.breaches.push(`${x}: ${b.failed.join("; ")}`); },
      });
      try { dr.start(); return; } catch (e) { if (!(e instanceof Crash)) throw e; }
    }
  };
  /** the step of an entry, retried after each crash: `f(attempt)` runs it; `after(crashed)` gives the answer a
   *  crashed attempt already has (an acknowledgement, or a committed step), if any */
  const step = (externals: boolean[], f: (attempt: number) => Delivery, after: () => Delivery | undefined): Delivery => {
    const known = ext.save();
    let calls: ExtCall[] = [];
    for (let attempt = 0; ; attempt++) {
      ext.restore(known);
      ext.answers.splice(0, ext.answers.length, ...externals);
      const c0 = ext.calls.length;
      opCommits = [];
      retried = false;
      try {
        const d = f(attempt);
        const mine = ext.calls.slice(c0);
        if (!retried) {
          calls = mine;
          if (ext.answers.length) throw new Error("the runtime made fewer external calls than the trace");
        }
        callsOut = calls;
        for (const [x, was] of owed) log.order.push(`${was.what}, with no check of '${x}' after it`);
        owed = new Map();
        return d;
      } catch (e) {
        if (!(e instanceof Crash)) throw e;
        const mine = ext.calls.slice(c0);
        if (mine.length) calls = mine;
        const got = after();
        boot();
        if (got) { callsOut = calls; return got; }
      }
    }
  };
  const firstSent = new Map<string, string[]>();
  // the last commit of each input id (a copy's commit answers for it after it)
  const committedInputs = new Map<string, { port: string; msg: string; values: Value[]; id: string; key?: string; got: ReturnType<typeof observed> }>();
  boot();
  const net: Transport = {
    async deliver(port, msg, values, id, externals, key) {
      let acked: Delivery | undefined;
      const k = typeof key === "string" ? { key } : {};
      let mine = false;
      const d = step(externals, (attempt) => {
        acked = undefined;
        return dr.receive(entity, port, msg, values, { id, ...k, retry: attempt > 0, ack: (a) => { acked = a; } });
      }, () => { mine ||= opCommits.some((T) => T.commit.input?.ids.includes(id)); return acked; });
      mine ||= opCommits.some((T) => T.commit.input?.ids.includes(id));
      // a copy of a message taken before (the same id), whose own step a crash cut before its commit: the retry is
      // answered from the response index with the first one's response, and the copy is not run. That is the model's
      // run without the copy (its replay or discard is an invisible step, 8.1), not this trace
      if (retried && !mine && committedInputs.has(`${port}|${id}|${key ?? ""}`)) throw new Inapplicable("a copy answered from the response index after a crash (the model's run without the copy)");
      // F1: a replay's copies have the ids of the replies they repeat
      const sentOn = (x: Delivery) => x.sent.filter((s) => s.port === port).map((s) => s.id);
      if (d.outcome === "received" && !firstSent.has(`${port}|${id}`)) firstSent.set(`${port}|${id}`, sentOn(d));
      if (d.outcome === "replayed") {
        log.replays++;
        log.replayedIds += sentOn(d).length;
        const want = firstSent.get(`${port}|${id}`);
        if (want && JSON.stringify(want) !== JSON.stringify(sentOn(d))) log.f1.push(`the replay of '${id}' on '${port}' sent ${JSON.stringify(sentOn(d))}, the replies it repeats were ${JSON.stringify(want)}`);
      }
      if (d.outcome !== "violation" && d.outcome !== "deferred") committedInputs.set(`${port}|${id}|${key ?? ""}`, { port, msg, values, id, ...k, got: observed(d) });
      return observed(d);
    },
    async settle(port, id, how) {
      callsOut = [];
      const D = store.read(entity);
      const live = new Map((D.state?.man.live ?? []).map((e) => [e.key, e] as const));
      const uns = [...D.records.entries()].flatMap(([k, r]) => (r.kind === "outbox" && live.get(k)?.kind === "outbox" && (live.get(k) as { status: string }).status === "unsettled" ? [[k, r] as const] : []))
        .sort(([, a], [, b]) => a.v - b.v || a.j - b.j);
      const free = uns.filter(([k]) => !pending.some((p) => p.key === k));
      const cand = free.find(([, r]) => { const o = mod.D.messageOf(r); return o.port === port && o.id === id; });
      if (!cand) return; // settled already: the step took it (a lazy receipt), as the 0.1 runtime's settle changes nothing
      const q = mod.S.canonical(cand[1].queue as unknown as StoreT.Json);
      const head = free.find(([, r]) => mod.S.canonical(r.queue as unknown as StoreT.Json) === q);
      if (head![0] !== cand[0]) throw new Inapplicable("a message settled before an earlier one of its queue (the sequential publisher hands the head first)");
      pending.push({ key: cand[0], port, id, how });
      try { answer(); } catch (e) { if (!(e instanceof Crash)) throw e; boot(); }
      prune();
    },
    async snapshot() {
      const S = store.read(entity).state;
      const P = mod.D.payloadOf(S);
      const view = new mod.R.Runtime(w.generated, { ...MODEL_OPTIONS, externals: ext.externals, clock: () => vt.now, counters: vt.counters(generated) });
      view.importInstance(entity, P?.inst ?? null);
      for (const p of pending) view.settle(entity, p.port, p.id, p.how);
      view.tick(entity);
      return view.snapshot(entity);
    },
    async drain() {
      const D = store.read(entity);
      const fresh = [...D.records.entries()].filter(([k, r]) => r.kind === "outbox" && !drained.has(k)).sort(([, a], [, b]) => a.v - b.v || (a.kind === "outbox" && b.kind === "outbox" ? a.j - b.j : 0));
      for (const [k] of fresh) drained.add(k);
      return fresh.map(([, r]) => mod.D.messageOf(r as StoreT.OutboxEntry));
    },
    async advance(ms) {
      vt.now += ms;
      callsOut = [];
      for (;;) {
        try { return { late: dr.tick(entity).late }; } catch (e) { if (!(e instanceof Crash)) throw e; boot(); }
      }
    },
    async fire(timer, externals, key) {
      const gen = vt.timerGen(entity, timer, key);
      return observed(step(externals, () => dr.fire(entity, timer, gen, key), () => { const T = opCommits.find((x) => x.commit.step === "timer"); return T ? mod.D.responseOf(T.commit) as Delivery : undefined; }));
    },
    async timeout(port, msg, externals, key) {
      const gen = vt.timeoutGen(entity, port, msg, key);
      return observed(step(externals, () => dr.timeout(entity, port, msg, gen, key), () => { const T = opCommits.find((x) => x.commit.step === "timer"); return T ? mod.D.responseOf(T.commit) as Delivery : undefined; }));
    },
    base: () => dateBase(generated.component.clocks),
    async move(line, delta) { callsOut = []; vt.line.set(line, (vt.line.get(line) ?? 0) + delta); },
    async calls() { return callsOut.splice(0); },
  };
  /** the end of a run: every input committed, retried, gets the response the step gave, with no commit */
  const finish = () => {
    ending = true;
    for (const c of committedInputs.values()) {
      let got: Delivery | undefined;
      opCommits = [];
      try {
        dr.receive(entity, c.port, c.msg, c.values, { id: c.id, ...(c.key !== undefined ? { key: c.key } : {}), retry: true, ack: (a) => { got = a; } });
      } catch (e) { log.retry.push(`the retry of '${c.id}' throws: ${(e as Error).message}`); continue; }
      if (!got || JSON.stringify(observed(got)) !== JSON.stringify(c.got)) log.retry.push(`the retry of '${c.id}' on '${c.port}' got ${JSON.stringify(got && observed(got))}, the step gave ${JSON.stringify(c.got)}`);
      if (opCommits.length) log.retry.push(`the retry of '${c.id}' committed`);
    }
  };
  return { net, log, finish, store };
}

/** one run of a trace on the durable runtime: the first difference with viz run (null: none), or `inapplicable` */
async function runTrace(mod: Mod, generated: Generated, pair: Pair, trace: Trace, crashAt: number[], entity: string): Promise<{ diff: string | null; inapplicable?: string; log: RunLog }> {
  const d = durableNet(mod, generated, pair, entity, new Set(crashAt));
  let diff: string | null;
  try {
    diff = await compare(pair, trace, d.net);
    if (!diff) d.finish();
  } catch (e) {
    if (e instanceof Inapplicable) return { diff: null, inapplicable: e.message, log: d.log };
    diff = `throws: ${(e as Error).stack?.split("\n").slice(0, 3).join(" | ")}`;
  }
  return { diff, log: d.log };
}

// ---------------------------------------------------------------------------------------------------------------
// gate g1 (with G2's converse), and its parts for order and f1

interface G1Tally { runs: number; traces: number; single: number; paired: number; inapplicable: number; inapplicableCrash: number; replays: number; reasons: Map<string, number> }

async function g1Pairs(mod: Mod, f: Fails, list: Named[], o: { crashes: boolean; pairedK: number; pairedEvery: number; traceEvery?: number; traceCap?: number; pairedTraces?: number; check: (log: RunLog, what: string) => void; progress?: (line: string) => void }): Promise<G1Tally> {
  const t: G1Tally = { runs: 0, traces: 0, single: 0, paired: 0, inapplicable: 0, inapplicableCrash: 0, replays: 0, reasons: new Map() };
  const why = (r: string) => t.reasons.set(r, (t.reasons.get(r) ?? 0) + 1);
  let e = 0;
  for (const n of list) {
    const gen = await generatedFor(mod, n.pair, n.name);
    const t0 = performance.now(), r0 = t.runs;
    // the paired crashes on every trace, or on an even sample of `pairedTraces` of them
    const pairedStep = o.pairedTraces ? Math.max(1, Math.ceil(tracesOf(n).length / o.pairedTraces)) : 1;
    for (const [ti, tr] of tracesOf(n).entries()) {
      if (ti % Math.max(o.traceEvery ?? 1, o.traceCap ? Math.ceil(tracesOf(n).length / o.traceCap) : 1)) continue;
      if (f.full) return t;
      t.traces++;
      const what = (c: number[]) => `${n.name} "${tr.target}"${c.length ? ` crashed at ${c.join(", ")}` : ""}`;
      const base = await runTrace(mod, gen, n.pair, tr, [], `t${++e}`);
      t.runs++;
      t.replays += base.log.replays;
      if (base.inapplicable) { t.inapplicable++; why(base.inapplicable); continue; }
      f.ok(base.diff === null, `${what([])}: ${base.diff}`);
      o.check(base.log, what([]));
      if (base.diff || !o.crashes) continue;
      const N = base.log.hooks;
      for (let i = 1; i <= N && !f.full; i++) {
        const plans = [[i]];
        if (i % o.pairedEvery === 0 && ti % pairedStep === 0) for (let k = 1; k <= o.pairedK; k++) plans.push([i, i + k]);
        for (const c of plans) {
          const r = await runTrace(mod, gen, n.pair, tr, c, `t${++e}`);
          t.runs++;
          if (c.length === 1) t.single++; else t.paired++;
          if (r.inapplicable) { t.inapplicableCrash++; why(r.inapplicable); continue; }
          f.ok(r.diff === null, `${what(c)}: ${r.diff}`);
          o.check(r.log, what(c));
        }
      }
    }
    o.progress?.(`${n.name}: ${tracesOf(n).length} traces, ${t.runs - r0} runs (${((performance.now() - t0) / 1000).toFixed(1)} s)`);
  }
  return t;
}

const checkAll = (f: Fails, t: { breaches: number }) => (log: RunLog, what: string) => {
  t.breaches += log.breaches.length;
  f.ok(!log.breaches.length, `${what}: a store breach on the honest store (G2's converse): ${log.breaches[0]}`);
  f.ok(!log.order.length, `${what}: ${log.order[0]}`);
  f.ok(!log.f1.length, `${what}: ${log.f1[0]}`);
  f.ok(!log.retry.length, `${what}: ${log.retry[0]}`);
};

const QUICK_G1 = ["examples/charge-timeout/component.viz", "examples/order-lease/component.viz", "examples/queue-worker/component.viz", "cases/keyed-per", "cases/externals", "cases/always", "dedup-reply"];
let g1Report = "";
/** the bound of the paired crashes: the second crash at each of the next PAIRED_K points after the first (the restart's
 *  two, then the retried entry's) */
const PAIRED_K = 3;
/** the paired crashes run on every trace of a pair with at most PAIRED_TRACES traces, and on an even sample of that
 *  many of the others (an example has up to about 11,000 traces; every one of them gets its single crashes) */
const PAIRED_TRACES = 250;
async function gateG1(mod: Mod, f: Fails): Promise<void> {
  const only = argOf("pair");
  const list = only ? pairs().filter((n) => n.name === only) : quick ? pairs().filter((n) => QUICK_G1.includes(n.name)) : pairs();
  const tally = { breaches: 0 };
  const t = await g1Pairs(mod, f, list, { crashes: true, pairedK: quick ? 2 : PAIRED_K, pairedEvery: quick ? 5 : 1, traceEvery: quick ? 6 : 1, ...(quick ? { traceCap: 12 } : {}), pairedTraces: quick ? undefined : PAIRED_TRACES, check: checkAll(f, tally),
    ...(quick || mod.name !== "code" ? {} : { progress: (l: string) => console.log(`         ${l}`) }) });
  g1Report = `${list.length} pairs, ${t.traces} traces (${t.inapplicable} not comparable with no crash), ${t.runs} runs: ${t.single} single crashes, ${t.paired} paired; ` +
    `${t.inapplicableCrash} crashed runs not comparable step by step${t.reasons.size ? ` (${[...t.reasons].map(([r, k]) => `${k}: ${r}`).join("; ")})` : ""}; store breaches ${tally.breaches}`;
}

async function gateOrder(mod: Mod, f: Fails): Promise<void> {
  const list = pairs().filter((n) => ["examples/charge-timeout/component.viz", "examples/queue-worker/component.viz"].includes(n.name));
  await g1Pairs(mod, f, list, { crashes: false, pairedK: 0, pairedEvery: 1, check: (log, what) => { f.ok(!log.order.length, `${what}: ${log.order[0]}`); } });
  // and the scenario's entries, with publishers and settlements
  const s = await scenario(mod);
  for (const x of ["x", "y"]) s.dr.receive(x, "cli", "Go", [1], { id: `${x}1`, ack: () => {} });
  s.dr.receive("x", "cli", "Go", [2], { id: "x2", ack: () => {} });
  s.dr.receive("x", "cli", "Go", [2], { id: "x2", retry: true, ack: () => {} });
  for (const h of [...s.handed]) h.done("taken");
  s.dr.receiveUnit("y", "cli", [{ msg: "Go", values: [2], id: "y2" }, { msg: "Go", values: [3], id: "y3" }], { ack: () => {} });
  f.ok(!s.order.length, `the scenario: ${s.order[0]}`);
}

/** a `dedup` port whose handler answers on it: a copy replays the reply (order-lease's handler answers on another port) */
const DEDUP_SVC = `
type V = int[0..1]
contract Api {
  message Req(v: V)
  message Ok(v: V)
  queue 2
  protocol {
    initial Idle
    Idle ? Req -> Busy
    Busy ! Ok -> Idle
  }
}
service Echo {
  provides cli: Api dedup
  faults { dup 1 }
}
`;
const DEDUP_COMP = `
component Echoing for Echo {
  var n: V = 0
  on cli?Req(v) { n = v  send cli!Ok(v) }
}
`;
async function gateF1(mod: Mod, f: Fails): Promise<void> {
  const list = pairs().filter((n) => ["dedup-reply", "examples/order-lease/component.viz", "cases/keyed-per"].includes(n.name));
  let replays = 0, replayed = 0;
  await g1Pairs(mod, f, list, { crashes: false, pairedK: 0, pairedEvery: 1, check: (log, what) => { replays += log.replays; replayed += log.replayedIds; f.ok(!log.f1.length, `${what}: ${log.f1[0]}`); } });
  f.ok(replays > 0 && replayed > 0, "no trace replays a dedup copy with its replies: the gate checks nothing");
}

// ---------------------------------------------------------------------------------------------------------------
// The scenario: a small component, on the durable runtime and the reference store

const SVC = `
type N = int[0..3]
contract Api {
  message Go(n: N)
  message One(n: N)
  message Two(n: N)
  queue 2
  protocol {
    initial Idle
    Idle ? Go -> A
    A ! One -> B
    B ! Two -> Idle
  }
}
contract Log {
  message Put(n: N)
  queue 12
  protocol {
    initial Idle
    Idle ? Put -> Idle
  }
}
service Svc {
  provides cli: Api
  requires log: Log
}
`;
const COMP = `
component Impl for Svc {
  var last: N = 0
  on cli?Go(n) { last = n  send cli!One(n)  send cli!Two(n)  send log!Put(n)  send log!Put(n) }
}
`;
let scenarioPair: Pair | null = null;

interface Scenario {
  store: StoreT.MemoryStore; dr: DurT.DurableRuntime; handed: DurT.HandOff[]; events: DurT.RunEvent[]; order: string[];
  breaches: string[]; unknown: DurT.HandOff[]; mod: Mod; gen: Generated;
  run(g: number, o?: Partial<DurT.DurableOptions>): { dr: DurT.DurableRuntime; handed: DurT.HandOff[]; events: DurT.RunEvent[]; breaches: string[] };
}
async function scenario(mod: Mod, store?: StoreT.MemoryStore): Promise<Scenario> {
  scenarioPair ??= load(SVC, COMP);
  const gen = await generatedFor(mod, scenarioPair, "scenario");
  const st = store ?? new mod.S.MemoryStore();
  const order: string[] = [];
  const unknown: DurT.HandOff[] = [];
  const run = (g: number, o: Partial<DurT.DurableOptions> = {}) => {
    const handed: DurT.HandOff[] = [], events: DurT.RunEvent[] = [], breaches: string[] = [];
    const owed = new Map<string, { what: string; kind: string }>();
    const dr = new mod.D.DurableRuntime(gen, {
      store: st, generation: g, clock: () => 1000,
      transport: (h) => { handed.push(h); },
      hook: (p) => { for (const [x, was] of owed) if (!ALLOWED[was.kind]?.includes(p)) order.push(`${was.what}, then the point ${p}, with no check of '${x}' between`); },
      observe: (e) => {
        events.push(e);
        if (e.t === "check") { owed.delete(e.x); return; }
        if (e.t === "stop" || (e.t === "effect" && e.kind === "refusal")) return;
        const what = e.t === "commit" ? `a commit (${e.T.commit.step})` : `an effect (${e.kind})`;
        if (owed.has(e.x)) order.push(`${owed.get(e.x)!.what}, then ${what}, with no check of '${e.x}' between`);
        owed.set(e.x, { what, kind: e.t === "commit" ? "commit" : e.kind });
      },
      onStoreBreach: (x, b) => { breaches.push(`${x}: ${b.failed.join("; ")}`); },
      onUnknown: (_x, h) => { unknown.push(h); },
      ...o,
    });
    return { dr, handed, events, breaches };
  };
  const first = run(1);
  first.dr.start();
  return { store: st, dr: first.dr, handed: first.handed, events: first.events, order, breaches: first.breaches, unknown, mod, gen, run };
}
const live = (store: StoreT.MemoryStore, x: string) => store.read(x).state?.man.live ?? [];
const unsettled = (store: StoreT.MemoryStore, x: string) => live(store, x).filter((e) => e.kind === "outbox" && e.status === "unsettled").map((e) => e.key);
const commitsOf = (events: DurT.RunEvent[]) => events.filter((e): e is Extract<DurT.RunEvent, { t: "commit" }> => e.t === "commit" && e.result === "ok");

async function gateScenario(mod: Mod, f: Fails): Promise<void> {
  const s = await scenario(mod);
  let acked: Delivery | undefined;
  const d = s.dr.receive("x", "cli", "Go", [2], { id: "a1", ack: (a) => { acked = a; } });
  f.ok(d.outcome === "received" && acked?.outcome === "received" && d.sent.length === 4, "a delivery is received, acknowledged, and sends its four messages");
  const P = s.dr.payload("x");
  f.ok(P?.inst?.state !== undefined && (P.index.cli ?? []).length === 1 && P.index.cli[0].ids.join() === "a1", "the payload holds the instance and the response index (3.2)");
  f.ok(unsettled(s.store, "x").length === 4, "the four messages are unsettled outbox entries");
  f.ok(s.handed.length === 2 && s.handed.every((h) => h.messages.length === 2), "each queue's unit is handed (two messages each)");
  const before = s.events.length;
  let again: Delivery | undefined;
  const r = s.dr.receive("x", "cli", "Go", [2], { id: "a1", retry: true, ack: (a) => { again = a; } });
  const same = (a: unknown, b: unknown) => mod.S.canonical(JSON.parse(JSON.stringify(a ?? null))) === mod.S.canonical(JSON.parse(JSON.stringify(b ?? null)));
  f.ok(same(r, d) && same(again, d), "a retry is answered with the step's response");
  f.ok(commitsOf(s.events.slice(before)).length === 0, "a retry commits nothing");
  // the transport cannot tell: the unit stays in flight (Q3), reported unknown, handed again at the next wake
  const log = s.handed.find((h) => h.queue.port === "log")!;
  log.done("unknown");
  f.ok(s.unknown.length === 1 && unsettled(s.store, "x").length === 4, "a unit whose outcome is unknown is reported so and stays unsettled (never lost)");
  s.dr.wake("x");
  const re = s.handed.filter((h) => h.queue.port === "log");
  f.ok(re.length === 2 && re[1].again && re[1].keys.join() === log.keys.join(), "woken, the publisher hands the unit again, marked as possibly handed before");
  re[1].done("lost");
  f.ok(unsettled(s.store, "x").length === 2, "a unit lost (never written) is settled");
  f.ok(JSON.stringify(s.dr.snapshot("x").in_flight.log) === "[]", "and is no longer in flight");
  f.ok(!s.breaches.length, `no store breach: ${s.breaches[0]}`);
}

async function gatePublish(mod: Mod, f: Fails): Promise<void> {
  const s = await scenario(mod);
  const d1 = s.dr.receive("x", "cli", "Go", [1], { id: "p1", ack: () => {} });
  const logs = () => s.handed.filter((h) => h.queue.port === "log");
  const ids1 = d1.sent.filter((o) => o.port === "log").map((o) => o.id);
  f.ok(logs().length === 1 && logs()[0].messages.map((m) => m.id).join() === ids1.join(), `the first unit of a queue is every message of its commit, handed whole (Q1): handed ${JSON.stringify(logs().map((h) => h.messages.map((m) => m.id)))}, sent ${JSON.stringify(ids1)}`);
  const d2 = s.dr.receive("x", "cli", "Go", [2], { id: "p2", ack: () => {} });
  const ids2 = d2.sent.filter((o) => o.port === "log").map((o) => o.id);
  f.ok(logs().length === 1, "the next unit of the queue is not handed while the first is unsettled (Q9)");
  const mark = s.events.length;
  logs()[0].done("taken");
  const after = s.events.slice(mark);
  const settle = after.findIndex((e) => e.t === "commit" && e.result === "ok" && e.T.commit.step === "settlement");
  const hand = after.findIndex((e) => e.t === "effect" && e.kind === "handoff");
  f.ok(settle >= 0 && hand > settle, "the next unit is handed after the settlement of the first is committed");
  f.ok(logs().length === 2 && logs()[1].messages.map((m) => m.id).join() === ids2.join(), `the second unit is the second commit's messages: handed ${JSON.stringify(logs().map((h) => h.messages.map((m) => m.id)))}`);
  f.ok(!s.breaches.length, `no store breach: ${s.breaches[0]}`);
}

async function gateUnit(mod: Mod, f: Fails): Promise<void> {
  const s = await scenario(mod);
  let ans: DurT.UnitAnswer | undefined;
  const m0 = s.events.length;
  const a = s.dr.receiveUnit("x", "cli", [{ msg: "Go", values: [1], id: "u1" }, { msg: "Go", values: [2], id: "u2" }], { ack: (x) => { ans = x; } });
  const cs = commitsOf(s.events.slice(m0)).filter((e) => e.T.commit.input);
  f.ok(a.outcome === "taken" && a.deliveries.length === 2 && ans?.outcome === "taken", "a unit is taken, and answered");
  f.ok(cs.length === 1 && JSON.stringify(cs[0].T.commit.input?.ids) === '["u1","u2"]', `a unit is taken in one commit, with every id (${cs.length} commits)`);
  const m1 = s.events.length;
  const r = s.dr.receiveUnit("x", "cli", [{ msg: "Go", values: [1], id: "u1" }, { msg: "Go", values: [2], id: "u2" }], { ack: () => {} });
  f.ok(mod.S.canonical(JSON.parse(JSON.stringify(r))) === mod.S.canonical(JSON.parse(JSON.stringify(a))) && commitsOf(s.events.slice(m1)).length === 0, "the unit handed again is answered from the response index, with no commit");
  const v = s.store.read("x").state?.v;
  // a message outside its type throws: the unit is not answered with success, and nothing of it is committed
  let answered: DurT.UnitAnswer | undefined, failed = false;
  try { s.dr.receiveUnit("x", "cli", [{ msg: "Go", values: [3], id: "u3" }, { msg: "Go", values: [7], id: "u4" }], { ack: (x) => { answered = x; } }); } catch { failed = true; }
  f.ok(failed && answered?.outcome !== "taken", "a unit with a message that throws is not answered with success");
  f.ok(s.store.read("x").state?.v === v, "nothing of a refused unit is committed (whole or not at all)");
  let threw = false;
  const m2 = s.events.length;
  try { s.dr.receiveUnit("x", "cli", [{ msg: "Go", values: [1], id: "u2" }, { msg: "Go", values: [1], id: "u5" }], { ack: () => {} }); } catch { threw = true; }
  f.ok(threw && commitsOf(s.events.slice(m2)).length === 0, "a unit partly taken before is reported, and not run");
  f.ok(!s.breaches.length, `no store breach: ${s.breaches[0]}`);
}

async function gateRestart(mod: Mod, f: Fails): Promise<void> {
  const s = await scenario(mod);
  for (const x of ["x", "y", "z"]) s.dr.receive(x, "cli", "Go", [1], { id: `${x}1`, ack: () => {} });
  const S0 = s.store.read("z").state!;
  s.dr.receive("z", "cli", "Go", [2], { id: "z2", ack: () => {} });
  s.store.write("z", S0); // a rollback: z's last commit's records are extra (K2)
  const b = s.run(2);
  b.dr.start();
  const ev = b.events;
  const firstAct = ev.findIndex((e) => e.t === "effect" || e.t === "commit");
  const checked = new Set(ev.slice(0, firstAct < 0 ? ev.length : firstAct).flatMap((e) => (e.t === "check" ? [e.x] : [])));
  f.ok(["x", "y", "z"].every((x) => checked.has(x)), `the restart checks every instance before it acts on any (checked before the first action: ${[...checked].join(", ")})`);
  f.ok(b.dr.quarantined("z") && b.breaches.some((m) => m.startsWith("z:")), "a breach found by the restart quarantines its instance, and is reported");
  f.ok(!b.handed.some((h) => h.entity === "z") && !ev.some((e) => (e.t === "effect" || e.t === "commit") && e.x === "z"), "nothing is done on a quarantined instance");
  f.ok(["x", "y"].every((x) => b.handed.some((h) => h.entity === x && h.again)), "the restart hands the head units again, as possibly handed before");
  f.ok(!b.dr.quarantined("x") && !b.dr.quarantined("y"), "the healthy instances are not quarantined");
}

async function gateFence(mod: Mod, f: Fails): Promise<void> {
  const s = await scenario(mod);
  s.dr.receive("x", "cli", "Go", [1], { id: "e1", ack: () => {} });
  const b = s.run(2);
  b.dr.start();
  f.ok(!b.breaches.length && !b.dr.quarantined("x"), `the restart of a newer run fences first (R5) and finds no breach: ${b.breaches[0]}`);
  let acked = false, stopped = false;
  try { s.dr.receive("x", "cli", "Go", [1], { id: "e1", retry: true, ack: () => { acked = true; } }); } catch (e) { stopped = e instanceof mod.D.RunStopped; }
  f.ok(stopped && !acked && s.dr.isStopped, "the older run's next check is fenced (K6): it stops, as at a crash, and answers nothing (R2)");
  f.ok(s.store.stops().stopped.includes(1), "the stopped run writes its stop record (R6)");
  const later = s.run(1);
  let refused = false;
  try { later.dr.start(); } catch (e) { refused = e instanceof mod.D.RunStopped; }
  f.ok(refused, "a run whose generation is not above the store's is refused at its fence (R5)");
  let ok = true;
  try { b.dr.receive("x", "cli", "Go", [2], { id: "e2", ack: () => {} }); } catch { ok = false; }
  f.ok(ok && !b.breaches.length, "the newer run steps on");
}

async function gateR6(mod: Mod, f: Fails): Promise<void> {
  const s = await scenario(mod);
  const A = s.dr;
  A.receive("y", "cli", "Go", [1], { id: "y1", ack: () => {} });
  const pause = (it: Generator<DurT.Point, unknown, void>, at: DurT.Point) => { for (let r = it.next(); !r.done; r = it.next()) if (r.value === at) return; throw new Error(`the run did not reach ${at}`); };
  let ackX = false, ackY = false;
  const ax = A.steps.receive("x", "cli", "Go", [1], { id: "e1", ack: () => { ackX = true; } });
  pause(ax, "chi4");
  const ay = A.steps.receive("y", "cli", "Go", [2], { id: "y2", ack: () => { ackY = true; } });
  pause(ay, "chi4");
  const e1 = mod.S.commitKey(1, (s.store.read("x").state!).c);
  const B = s.run(2);
  B.dr.start();
  B.dr.receive("x", "cli", "Go", [2], { id: "e3", ack: () => {} });
  const tomb = () => s.store.read("x").state?.man.tomb?.find((t) => t.key === e1);
  f.ok(JSON.stringify(tomb()?.gens) === "[1]", `the first commit of the newer run tombstones the client's input the older run may still answer, with generation 1 (R6): ${JSON.stringify(s.store.read("x").state?.man.tomb)}`);
  const bx = B.dr.steps.receive("x", "cli", "Go", [3], { id: "e4", ack: () => {} });
  pause(bx, "chi0");
  // the older run, resumed: it answers, then its check is fenced, and it stops
  let stopped = false;
  try { for (let r = ax.next(); !r.done; r = ax.next()); } catch (e) { stopped = e instanceof mod.D.RunStopped; }
  f.ok(ackX && stopped && A.isStopped, "the older run, resumed, answers, is fenced at its check and stops");
  f.ok(s.store.stops().stopped.includes(1), "it writes its stop record");
  const ev = s.events;
  const stopAt = ev.findIndex((e) => e.t === "stop");
  f.ok(stopAt >= 0 && !ev.slice(stopAt).some((e) => e.t === "effect"), "every effect of the run precedes its stop record (Fact S)");
  let refused = false;
  try { for (let r = ay.next(); !r.done; r = ay.next()); } catch (e) { refused = e instanceof mod.D.RunStopped; }
  f.ok(!ackY && refused, "an effect after the stop is not sent: the stop flag is tested at the effect");
  // the newer run's commit whose read came before STOP-1 keeps the tombstone
  for (let r = bx.next(); !r.done; r = bx.next());
  f.ok(JSON.stringify(tomb()?.gens) === "[1]", "a commit whose read came before the stop record keeps the tombstone (the lift is on a listing before the read)");
  B.dr.receive("x", "cli", "Go", [0], { id: "e5", ack: () => {} });
  f.ok(tomb() === undefined, "the next commit lists the stop records before its read, and lifts the tombstone");
  f.ok(!B.breaches.length, `no store breach: ${B.breaches[0]}`);
}

async function gateClock(mod: Mod, f: Fails): Promise<void> {
  // Q7 (D-FT-3): without a clock of the host, model time is monotonic within a run and across restarts (from the
  // largest instant the store holds), whatever the wall clock does; a wall clock that goes back is a notice
  const n = pairs().find((p) => p.name === "examples/charge-timeout/component.viz")!;
  const gen = await generatedFor(mod, n.pair, n.name);
  const store = new mod.S.MemoryStore();
  const real = Date.now;
  const notices: string[] = [];
  const now = (x: string) => mod.D.payloadOf(store.read(x).state)?.inst?.state.now as number | undefined;
  try {
    const a = new mod.D.DurableRuntime(gen, { store, generation: 1, transport: () => {} });
    a.start();
    a.receive("e1", "cli", "Charge", [], { id: "c1" });
    const t1 = now("e1");
    // the wall clock steps back by an hour: the next run starts from the store's largest instant
    Date.now = () => real() - 3_600_000;
    const b = new mod.D.DurableRuntime(gen, { store, generation: 2, transport: () => {}, onNotice: (m) => notices.push(m) });
    b.start();
    b.receive("e2", "cli", "Charge", [], { id: "c2" });
    const t2 = now("e2");
    f.ok(typeof t1 === "number" && typeof t2 === "number" && t2 >= t1, `model time does not go back across a restart when the wall clock does (${t1}, then ${t2})`);
    Date.now = () => real() - 7_200_000;
    b.receive("e3", "cli", "Charge", [], { id: "c3" });
    const t3 = now("e3");
    f.ok(typeof t3 === "number" && t3 >= t2!, "nor within a run");
    f.ok(notices.length > 0, "a wall clock that goes back within a run is a notice");
  } finally {
    Date.now = real;
  }
}

// ---------------------------------------------------------------------------------------------------------------

type Gate = (mod: Mod, f: Fails) => Promise<void>;
const GATES: [string, Gate][] = [
  ["scenario", gateScenario], ["publish", gatePublish], ["unit", gateUnit], ["restart", gateRestart], ["fence", gateFence], ["r6", gateR6], ["clock", gateClock],
  ["order", gateOrder], ["f1", gateF1], ["g1", gateG1],
];

async function main(): Promise<number> {
  const only = argOf("gate"), onlyMutant = argOf("mutant");
  const noMutants = process.argv.includes("--no-mutants");
  // a selection that runs nothing is an error, never an empty pass
  if (only && !GATES.some(([n]) => n === only)) throw new Error(`unknown gate ${only}; the gates: ${GATES.map(([n]) => n).join(", ")}`);
  if (onlyMutant && !MUTATIONS.some((m) => m.name === onlyMutant)) throw new Error(`unknown mutation ${onlyMutant}; the mutations: ${MUTATIONS.map((m) => m.name).join(", ")}`);
  if (onlyMutant && noMutants) throw new Error("--mutant and --no-mutants exclude each other");
  const pair = argOf("pair");
  if (pair && !pairs().some((n) => n.name === pair)) throw new Error(`unknown pair ${pair}; the pairs: ${pairs().map((n) => n.name).join(", ")}`);
  const gates = GATES.filter(([n]) => !only || n === only);
  let failed = 0;
  const t0 = performance.now();
  const attempt = async (mod: Mod, g: Gate) => { const f = new Fails(); try { await g(mod, f); } catch (e) { f.list.push(`throws: ${(e as Error).stack?.split("\n").slice(0, 4).join(" | ")}`); } return f.list; };
  if (!onlyMutant) {
    console.log("the durable runtime's code:");
    const mod = await loadMod();
    for (const [n, g] of gates) {
      const t = performance.now();
      const fails = await attempt(mod, g);
      console.log(`  ${fails.length ? "FAIL" : "ok  "} ${n} (${((performance.now() - t) / 1000).toFixed(1)} s)${n === "g1" && g1Report ? `: ${g1Report}` : ""}${fails.map((x) => `\n         ${x}`).join("")}`);
      if (fails.length) failed++;
    }
  }
  if (!noMutants) {
    console.log("the mutations of G6 that M4a carries; each must fail a gate (a mutation stops at the first gate it fails):");
    for (const mu of MUTATIONS.filter((m) => !onlyMutant || m.name === onlyMutant)) {
      const mod = await loadMod(mu);
      let res: { n: string; fails: string[] } | null = null;
      for (const [n, g] of gates) { const fails = await attempt(mod, g); if (fails.length) { res = { n, fails }; break; } }
      console.log(`  ${res ? "ok  " : only ? "--  " : "FAIL"} ${mu.name}: ${mu.what}: ${res ? `fails ${res.n}` : only ? `survives gate ${only}` : "passes every gate"}`);
      if (res) console.log(`         ${res.fails[0]}`);
      // a mutation must fail a gate of the full suite; with --gate, surviving the one gate is reported, not failed
      else if (!only) failed++;
    }
  }
  console.log(failed ? `durable-runtime: ${failed} FAILED` : `durable-runtime: ${only ? `gate ${only} passes` : "every gate passes, every mutation fails one"} (${((performance.now() - t0) / 1000).toFixed(1)} s)`);
  return failed ? 1 : 0;
}
let code = 1;
try { code = await main(); } finally { if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true }); }
process.exit(code);
