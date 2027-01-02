// Runs of the two runtimes that write a trace, over the transport of the conformance harness: what test/trace-runtime.ts checks as it is, and test/trace-witness.ts
// with each place of it changed.
import { Runtime, type Delivery, type Generated } from "../src/runtime/index.js";
import { DurableRuntime, messageOf, payloadOf, type HandOff } from "../src/runtime/durable/index.js";
import { MemoryStore } from "../src/runtime/store/memory.js";
import { canonical } from "../src/runtime/store/canonical.js";
import { commitKey, type Json, type OutboxEntry } from "../src/runtime/store/types.js";
import type { TraceFile } from "../src/trace/form.js";
import {
  MODEL_OPTIONS, VirtualTime, compare, dateBase, inProcess, load, loadGenerated, observed, scriptedExternals, traces, watchSends, type Pair, type Trace, type Transport,
} from "../../../test/conformance/harness.js";
import { corpus } from "./broker-corpus.js";
import { programs as directed } from "./trace-programs.js";
import { write } from "./trace-writer.js";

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
export function runsOf(pair: Pair, targets: number, seeds: number): Trace[] {
  const all = traces(pair, 2000).traces, every = Math.max(1, Math.floor(all.length / targets)), out = all.filter((_t, k) => k % every === 0).slice(0, targets);
  // (one with dates starts at an instant that the writer does not know)
  if (!pair.component.clocks?.length) for (let seed = 1; seed <= seeds; seed++) out.push({ target: `random ${seed}`, steps: write(pair, seed, { steps: 60 }).run });
  return out;
}

/** those that are checked of a program: more of one with dead letters, which few of its runs have; and of every program with `long` */
export const usual = (name: string, long = false): [targets: number, seeds: number] => [long || /dead letter/.test(name) ? 40 : 6, long ? 60 : /dead letter/.test(name) ? 4 : 2];

/** the trace that run `k` of a program writes in the durable runtime, over some crashes that `rnd` chooses, and where it went another way than the model's */
export async function inStore(g: Generated, pair: Pair, t: Trace, k: number, rnd: (n: number) => number): Promise<{ files: TraceFile[]; diff: string | null; store: MemoryStore; crashes: number; cut: number }> {
  const every = [0, 7, 15, 40][k % 4], d = durable(g, pair, () => every > 0 && rnd(every) === 0, k % 2 === 1);
  let diff: string | null;
  try { diff = await compare(pair, t, d.net); } catch (e) { if (!(e instanceof Outside)) throw e; diff = e.message; }
  d.end();
  return { files: d.files, diff, store: d.store, crashes: d.crashes(), cut: d.cut() };
}
/** the trace that a run of the in-process runtime `R` writes, and where the run went another way than the model's */
export async function inMemory(g: Generated, pair: Pair, t: Trace, R: typeof Runtime): Promise<{ files: TraceFile[]; diff: string | null }> {
  const f = { name: "t", text: "" };
  class Traced extends R { constructor(x: Generated, o: object) { super(x, { ...o, trace: (l: string) => { f.text += `${l}\n`; } } as never); } }
  let diff: string | null;
  try { diff = await compare(pair, t, inProcess(g, pair.service, "one", Traced)); } catch (e) { diff = (e as Error).message; }
  return { files: [f], diff };
}
/** the program whose answers are given again from a record, where the network may make three copies of a message: what the runtime hands once more after a crash is then within the assumptions */
export const THREE = "answers from a record, and three copies";
/** the programs of the corpus and those of the broker, or those whose names have `only` in them, each with its module, which is put into the folder `tmp` */
export async function* programs(tmp: string, only?: string | ((name: string) => boolean)): AsyncGenerator<[string, Pair, Generated]> {
  // (the module of a program is loaded once, by the number of the program, which is the same whatever is chosen)
  let n = 0, chosen = 0;
  for (const p of [...corpus(), ...directed.map((d) => ({ name: d.name, svc: d.svc, comp: d.comp })), ...directed.filter((d) => d.name === "answers from a record").map((d) => ({ name: THREE, svc: d.svc.replace("dup 1", "dup 3"), comp: d.comp }))]) {
    n++;
    if (only && !(typeof only === "string" ? p.name.includes(only) : only(p.name))) continue;
    chosen++;
    let pair: Pair;
    try { pair = load(p.svc, p.comp); } catch { continue; }
    yield [p.name, pair, await loadGenerated(pair, tmp, `${n}`)];
  }
  if (!chosen) throw new Error(`no program has the name '${only}'`);
}
