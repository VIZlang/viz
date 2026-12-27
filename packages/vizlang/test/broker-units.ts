// What one step sends to a broker goes one message at a time (R14 of docs/design/f9-redelivery-proof.md 9.12; durable-proof.md: decision Q1 as
// amended, Theorem 1' with its conditions (a) and (b), L5). A component sends several messages in one step, on a port with `redeliver`. The run is
// stopped at every point, and the attempts are answered as unknown, on the reference store and on the engine. Asked of each run:
//   - every hand-off has one message, an answer has the names of its delivery, and a message has the same unit in every run;
//   - where the runtime tells nothing, what the broker received, less the answers that it had before, is an order of the model within the
//     `dup` budget: the model itself is searched for it, by the step function of `viz check`;
//   - a copy is told as out of place exactly where a later message of its step waits and the contract keeps an order; and where the broker did get
//     that copy, the model has no run with that order, whatever its `dup`;
//   - the units stay as they were stored where the program gains or loses `redeliver` between two runs.
//   tsx test/broker-units.ts
//   tsx test/broker-units.ts --mutations [name]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { load, loadGenerated } from "../../../test/conformance/harness.js";
import type * as DurT from "../src/runtime/durable/index.js";
import type * as StoreT from "../src/runtime/store/index.js";
import type * as EngT from "../src/runtime/store/engine/index.js";
import type * as RunT from "../src/runtime/index.js";
import { Emu } from "./durable-engine-fs.js";
import { type Mutation, eachMutant } from "./mutant.js";

const MUTATE = process.argv[2] === "--mutations", ONLY = process.argv[3];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-broker-units-"));
interface Mod { D: typeof DurT; S: typeof StoreT; E: typeof EngT; R: typeof RunT }

/** what the step of a Job sends, in order; the faults of the port besides `redeliver`; the contract's order */
interface Case { sends: string[]; dup?: number; reorder?: number; loose?: true; /** the host says that the adapter ignores a message that it took */ ignores?: true; /** no broker on the port */ plain?: true }
const nameOf = (c: Case) => `${c.sends.join(", ")}${c.dup ? `, dup ${c.dup}` : ""}${c.reorder ? `, reorder ${c.reorder}` : ""}${c.loose ? ", order none" : ""}${c.ignores ? ", copies ignored" : ""}${c.plain ? ", no broker" : ""}`;
const pairs = new Map<string, Promise<never>>();
let made = 0;
/** the generated module, whose model is also the one that is searched for the orders */
function generated(c: Case): Promise<never> {
  const faults = [...(c.plain ? [] : ["redeliver on jobs"]), ...(c.dup ? [`dup ${c.dup} on jobs`] : []), ...(c.reorder ? [`reorder ${c.reorder} on jobs`] : [])];
  const svc = `type K = opaque
contract D { key m: K message Job ${["More(n: int[0..3])", "Ack", "Nack"].filter((x) => c.sends.some((y) => y.split("(")[0] === x.split("(")[0])).map((x) => `message ${x}`).join(" ")} queue 9 ${c.loose ? "order none " : ""}protocol { initial I I ? Job -> W0 ${c.sends.map((x, i) => `W${i} ! ${x.split("(")[0]} -> ${i + 1 < c.sends.length ? `W${i + 1}` : "I"}`).join(" ")} } }
service S { provides jobs: D max 2${faults.length ? ` faults { ${faults.join(", ")} }` : ""} }`, comp = `component C for S { on jobs[m]?Job { ${c.sends.map((s) => `send jobs[m]!${s}`).join(" ")} } }`, k = svc + comp;
  if (!pairs.has(k)) pairs.set(k, loadGenerated(load(svc, comp), tmp, `u${made++}`) as Promise<never>);
  return pairs.get(k)!;
}

/** whether the model's broker can take what `steps` steps send in the order `want`, each message by its place: "1.0" is the first one of the second step */
const known = new Map<string, boolean>();
async function possible(mod: Mod, c: Case, steps: number, want: string[]): Promise<boolean> {
  const key = `${nameOf(c)}|${steps}|${want.join()}`;
  if (known.has(key)) return known.get(key)!;
  const sem = new mod.R.Runtime(await generated(c), { output: () => {} }).sem;
  let found = false;
  const seen = new Set<string>();
  // (the messages of the queue by their place, beside the state: a `dup` puts a copy at the end)
  const first = sem.initial();
  if (first.k !== "ok") throw new Error("the program has no first state");
  const todo: { s: typeof first.state; q: string[]; done: number; o: number }[] = [{ s: first.state, q: [], done: 0, o: 0 }];
  while (todo.length && !found) {
    const { s, q, done, o } = todo.pop()!, k = JSON.stringify([s, q, o]);
    if (seen.has(k)) continue;
    seen.add(k);
    if (o === want.length) { found = true; break; }
    // (the model's peer sends the next Job once it is back at the start of its contract)
    const sends = (): boolean => { try { return sem.step(s, { type: "env_send", port: "jobs", key: "#k", msg: "Job", values: [] } as never).k === "ok"; } catch { return false; } };
    if (done < steps && sends()) {
      const a = sem.step(s, { type: "env_send", port: "jobs", key: "#k", msg: "Job", values: [] } as never), b = a.k === "ok" ? sem.step(a.state, { type: "deliver", port: "jobs", key: "#k" } as never, (() => true) as never) : a;
      if (b.k === "ok") todo.push({ s: b.state, q: [...q, ...c.sends.map((_x, i) => `${done}.${i}`)], done: done + 1, o });
    }
    for (const a of sem.enabled(s, () => []) as { type: string; queue?: string; index?: number }[]) {
      if ((a.type !== "env_receive" && a.type !== "dup") || a.queue === "to_component") continue;
      const r = sem.step(s, a as never), at = a.index ?? 0;
      if (r.k !== "ok") continue;
      todo.push(a.type === "dup" ? { s: r.state, q: [...q, q[at]], done, o } : { s: r.state, q: q.filter((_x, i) => i !== at), done, o: q[at] === want[o] ? o + 1 : -1 });
      if (todo[todo.length - 1].o < 0) todo.pop();
    }
  }
  known.set(key, found);
  return found;
}

interface Took { run: number; msg: string; at: string; id: string; unit: string; names: boolean }
interface Seen { took: Took[]; told: string[]; lost: string[]; /** the messages at the head of the queue at a restart */ heads: Set<string>; /** the hand-offs of more than one message */ whole: string[][]; points: number; tomb: number[]; left: number }
class Stop extends Error {}
const stopping = (e: unknown): boolean => { for (let x = e as { cause?: unknown; kept?: unknown } | undefined; x; x = x.cause as never) if (x instanceof Stop) return true; return false; };

/** Two Jobs, the step of each sends `c.sends`. The first run is stopped at its point `stops[0]`, the second at `stops[1]`; the attempts whose numbers are in `unheard` get no word. `then`: the program of the
 *  runs after the first one. `lose`: the operator says that the first run is over, and the answer of a later run to a message of that place is `lost` */
type Start = { p: unknown; f: unknown; u: unknown };
const shared = new Map<Mod, Map<string, Start[]>>();
async function play(mod: Mod, c: Case, engine: boolean, stops: number[], unheard: number[] = [], then: Case = c, lose?: string): Promise<Seen> {
  const seen: Seen = { took: [], told: [], lost: [], heads: new Set(), whole: [], points: 0, tomb: [], left: 0 };
  const emu = new Emu(), mem = new mod.S.MemoryStore(), place = new Map<string, string>(), steps = new Map<string, number>();
  let g = 0, tries = 0, store!: StoreT.Store, rt!: DurT.DurableRuntime;
  const unsettled = () => (store.read("e").state?.man.live ?? []).filter((e) => e.kind === "outbox" && e.status === "unsettled")
    .map((e) => store.read("e").records.get(e.key) as StoreT.OutboxEntry).sort((a, b) => a.v - b.v || a.j - b.j);
  const placed = (): void => { for (const e of unsettled()) { const id = (JSON.parse(e.message as string) as { id: string }).id; if (!steps.has(e.c)) steps.set(e.c, steps.size); if (!place.has(id)) place.set(id, `${steps.get(e.c)}.${e.j - 1}`); } };
  const start = async (): Promise<void> => {
    const mine = ++g, of = mine === 1 ? c : then;
    store = engine ? new mod.E.Engine(emu, { nonce: mod.S.newNonce() }) : mem;
    if (lose !== undefined && mine === 2) mod.D.operatorStop(store, [1], { reason: "its process is gone", log: () => {} });
    let n = 0, looked = mine === 1;
    // (the head of the queue as the run found it: before anything is handed, and once the engine is open)
    const look = (): void => {
      if (looked) return;
      try { placed(); } catch { return; }
      looked = true;
      const h = unsettled()[0];
      if (h) seen.heads.add(place.get((JSON.parse(h.message as string) as { id: string }).id)!);
    };
    rt = new mod.D.DurableRuntime(await generated(of), {
      store, generation: mine, outside: () => true, ...(of.ignores ? { copies: () => false } : of.plain ? { copies: () => true } : {}),
      onBreach: (_e: string, b: string[]) => { seen.told.push(...b); }, onUnknown: () => {}, onNotice: (t: string) => { if (/lost/.test(t)) seen.lost.push(t); },
      hook: () => { look(); if (mine === 1) seen.points++; if (++n === stops[mine - 1]) throw new Stop("stopped"); },
      transport: (h: DurT.HandOff) => {
        placed();
        if (h.messages.length > 1) seen.whole.push(h.messages.map((m) => place.get(m.id)!));
        for (const m of h.messages) seen.took.push({ run: mine, msg: m.msg, at: place.get(m.id)!, id: m.id, unit: h.unit, names: m.answers !== undefined });
        const at = place.get(h.messages[0].id)!, how = mine > 1 && at === lose ? "lost" : unheard.includes(tries++) ? "unknown" : "taken";
        h.done(how as never);
      },
    } as never);
    // (where a peer may be when a conversation starts depends on the contract alone, and each runtime computes it once: three quarters of the time of this file. So the
    // runs of one program share it, frozen)
    const inner = rt.inner as unknown as { starts: Start[][]; peerStarts(i: number): Start[] }, tables = shared.get(mod) ?? new Map<string, Start[]>(), of1 = nameOf(of);
    shared.set(mod, tables);
    if (tables.has(of1)) inner.starts[0] = tables.get(of1)!;
    else tables.set(of1, Object.freeze(inner.peerStarts(0).map((x) => { for (const l of [x.p, x.f, x.u]) Object.freeze(l); return Object.freeze(x); })) as Start[]);
    rt.start();
    seen.tomb.push(-1);
  };
  const until = async (f: () => void | Promise<void>): Promise<void> => {
    for (;;) {
      try { await f(); return; } catch (e) {
        if (!stopping(e)) throw e;
        for (;;) try { await start(); break; } catch (x) { if (!stopping(x)) throw x; }
      }
    }
  };
  await until(start);
  for (const [k, id] of ["a", "b"].entries()) {
    // (a Job whose step is stored does not come again: with a `dup` on the port it would run as a copy)
    await until(() => { if (steps.size <= k) rt.receive("e", "jobs", "Job", [], { id, key: "#k", ...(rt.inner.service.broker ? { delivery: 1 } : {}) } as never); });
    seen.tomb[seen.tomb.length - 1] = (store.read("e").state?.man.tomb ?? []).filter((t) => t.queue).length;
    for (let n = 0; n < 12 && (n < 2 || unsettled().length); n++) await until(() => { rt.wake("e"); });
  }
  seen.left = lose === undefined ? unsettled().length : 0;
  return seen;
}

let checks = 0;
const isAnswer = (m: string) => m === "Ack" || m === "Nack";
/** what is wrong with one run, or null */
async function judge(mod: Mod, c: Case, s: Seen, quiet: boolean): Promise<string | null> {
  checks++;
  const said = `the broker got ${s.took.map((t) => `${t.msg}(${t.at})`).join(" ")}, and the host was told ${s.told.join(" | ") || "nothing"}`;
  if (s.left) return `${s.left} messages were never settled; ${said}`;
  if (s.whole.length) return `one hand-off has ${s.whole[0].join(" and ")}`;
  const units = new Map<string, string>();
  for (const t of s.took) {
    if (isAnswer(t.msg) !== t.names) return `${t.msg} goes ${t.names ? "with" : "without"} the names of a delivery`;
    if ((units.get(t.at) ?? t.unit) !== t.unit || [...units].some(([at, u]) => u === t.unit && at !== t.at)) return `the message ${t.at} is in the unit ${t.unit}, and ${[...units].map(([a, u]) => `${a} in ${u}`).join(", ")}`;
    units.set(t.at, t.unit);
  }
  if (quiet && s.told.length) return `no attempt was made again; ${said}`;
  // what the broker acts on: each message, less an answer that it had
  const had = new Set<string>(), took = s.took.filter((t) => { const again = had.has(t.at); had.add(t.at); return !(again && isAnswer(t.msg)); });
  const order = took.map((t) => t.at), twice = took.filter((t, k) => took.findIndex((x) => x.at === t.at) < k);
  const last = (at: string) => Number(at.split(".")[1]) === c.sends.length - 1;
  // the attempts that the runtime cannot say are the first: made before, or at the head when a run began
  const doubted = new Set<string>(), before = new Set<string>();
  for (const t of s.took) { if ((before.has(t.at) || (t.run > 1 && s.heads.has(t.at))) && !isAnswer(t.msg)) doubted.add(t.at); before.add(t.at); }
  const outOf = c.ignores || c.loose ? [] : [...doubted].filter((at) => !last(at)), told = s.told.filter((b) => b.includes("a copy out of place")), unitsTold = new Set(told.map((b) => /the unit (\S+) /.exec(b)![1]));
  for (const at of outOf) if (!unitsTold.has(units.get(at)!)) return `the copy of ${at} came before a later message of its step, and nothing says so; ${said}`;
  for (const u of unitsTold) if (!outOf.some((at) => units.get(at) === u)) return `${u} is told as out of place; ${said}`;
  if (c.ignores) return s.told.length ? `the adapter ignores what it took; ${said}` : null;
  if (!s.told.length && !(await possible(mod, c, 2, order))) return `nothing was told, and the model has no such order; ${said}`;
  if (twice.length > (c.dup ?? 0) && !s.told.some((b) => /beyond the port's dup budget/.test(b))) return `${twice.length} copies, and none is told as beyond the budget; ${said}`;
  if (s.told.length && !doubted.size) return `there was no copy; ${said}`;
  // (what was told is right: with one copy more in the budget than there were, the model has no such order still)
  if (!c.reorder && twice.some((t) => !last(t.at)) && !c.loose && (await possible(mod, { ...c, dup: twice.length + 1 }, 2, order))) return `it is told as out of place, and the model has that order; ${said}`;
  if (told.length && !told.every((b) => b.includes("option 'copies'"))) return `the breach does not name the option; ${told[0]}`;
  return null;
}

const M = ["More(1)", "More(2)"];
const CASES: Case[] = [
  { sends: ["Nack", "Ack"] }, { sends: [M[0], "Ack"] }, { sends: ["Ack", M[0]] }, { sends: ["Ack", M[0]], dup: 1 }, { sends: [...M, "Ack"], dup: 2 }, { sends: [M[0], "Ack", M[1]], dup: 2 }, { sends: [M[0], "Ack", M[1]], dup: 2, loose: true },
  { sends: [...M, "Ack"], dup: 1, reorder: 1 }, { sends: [M[0], "Ack"], loose: true }, { sends: [M[0], "Ack", M[1]], ignores: true }, { sends: ["Ack"] },
];
/** what is wrong, or null */
async function all(mod: Mod, deep: boolean): Promise<string | null> {
  // (the shortest parts first: a mutation that one of them finds needs no more)
  const later = await laterStep(mod);
  if (later) return later;
  // the units of a stored commit are the same under a version that has no broker there, and under one that gains it
  for (const engine of [false, true]) for (const [from, to] of [[{ sends: ["Nack", "Ack"], dup: 3 }, { sends: ["Nack", "Ack"], dup: 3, plain: true }], [{ sends: ["Nack", "Ack"], dup: 3, plain: true }, { sends: ["Nack", "Ack"], dup: 3 }]] as [Case, Case][]) {
    const { points } = await play(mod, from, engine, []), at = `${from.plain ? "the port gains" : "the port loses"} its broker, on ${engine ? "the engine" : "the reference store"}, a stop at the point `;
    let shared = 0;
    for (let k = 1; k <= points; k++) {
      const s = await play(mod, from, engine, [k], [], to), units = new Map<string, Set<string>>();
      checks++;
      for (const t of s.took) units.set(t.at, (units.get(t.at) ?? new Set()).add(t.unit));
      for (const [m, us] of units) if (us.size > 1) return `${at}${k}: the message ${m} is in ${[...us].join(" and in ")}`;
      // (an answer that came again to a peer that is no broker, or as one of a unit without its names, is a copy that the peer may act on)
      const again = s.took.filter((t, n) => t.run > 1 && s.took.findIndex((x) => x.at === t.at) < n);
      shared += again.length;
      const n = s.took.filter((t) => t.run === 1).at(-1), first = again[0];
      if (first && !from.plain && first.at.endsWith(".0") && n && !s.told.some((b) => b.includes("out of place"))) return `${at}${k}: the copy of ${first.at} to a peer that is no broker is told by nothing (${s.took.map((t) => t.at).join(" ")})`;
      if (first && from.plain && again.length < 2) return `${at}${k}: a part of a unit came again (${s.took.map((t) => `${t.run}:${t.at}`).join(" ")})`;
    }
    if (!shared) return `${at}: no message came again`;
  }
  // Lemma U: the message that an earlier run may have handed is not settled as lost, and the next one of its step, which none handed, is
  for (const [lose, want] of [["0.0", 0], ["0.1", 1]] as const) {
    const c: Case = { sends: [...M, "Ack"], dup: 3, ignores: true }, { points } = await play(mod, c, false, []);
    let found = 0;
    for (let k = 1; k <= points; k++) {
      const s = await play(mod, c, false, [k], [], c, lose), first = s.took.filter((t) => t.run === 1).map((t) => t.at), later = s.took.filter((t) => t.run > 1).map((t) => t.at);
      checks++;
      // (stopped after the first message was handed, and before the second)
      if (first.join() !== "0.0" || later[0] !== "0.0") continue;
      found++;
      if ((s.lost.length > 0) !== (want === 1)) return `a stop at the point ${k}, and ${lose} is answered as lost: the host is told ${s.lost.length} times that a message is lost, and not ${want}`;
    }
    if (!found) return `no stop is between the two messages of a step`;
  }
  for (const c of CASES) for (const engine of [false, true]) {
    const at = (how: string) => `${nameOf(c)}, on ${engine ? "the engine" : "the reference store"}, ${how}: `;
    const one = async (how: string, stops: number[], unheard: number[] = [], quiet = false) => { const s = await play(mod, c, engine, stops, unheard), w = await judge(mod, c, s, quiet); return { s, w: w && at(how) + w }; };
    const { s: whole, w } = await one("no stop", [], [], true);
    if (w) return w;
    if (whole.took.map((t) => t.at).join() !== [0, 1].flatMap((j) => c.sends.map((_x, i) => `${j}.${i}`)).join()) return `${at("no stop")}the order is ${whole.took.map((t) => t.at).join()}`;
    for (let k = 1; k <= whole.points; k++) {
      const { s, w: x } = await one(`a stop at the point ${k}`, [k]);
      if (x) return x;
      // (R6, durable-op6.md 6.2: the message that the stopped run may still hand, and no other of its queue)
      if (s.tomb[1] > 1) return `${at(`a stop at the point ${k}`)}${s.tomb[1]} messages of the queue are marked as those that the stopped run may hand`;
      if (deep && !engine && c.sends.length === 2) for (let j = 1; j <= whole.points; j += 4 + (k % 3)) { const { w: y } = await one(`a stop at the point ${k}, and one at the point ${j} of the next run`, [k, j]); if (y) return y; }
    }
    for (let a = 0; a < whole.took.length; a++) for (const more of [[], [a + 1]]) { const { w: x } = await one(`no word of the attempt${more.length ? "s" : ""} ${[a, ...more].join(" and ")}`, [], [a, ...more]); if (x) return x; }
  }
  return null;
}

/** A copy of a message while one waits that a later step sent: the model's copy goes between the two, so it is in its place. What is wrong, or null */
async function laterStep(mod: Mod): Promise<string | null> {
  if (!pairs.has("later")) pairs.set("later", loadGenerated(load(`type K = opaque
contract D { key m: K message Job message More message Ack queue 9 protocol { initial I I ? Job -> W W ! More -> V V ! Ack -> I } }
contract Ctl { message Go(m: K) queue 2 protocol { initial I I ? Go -> I } }
service S { provides jobs: D max 2 provides ctl: Ctl faults { redeliver on jobs, dup 2 on jobs } }`, "component C for S { on jobs[m]?Job { send jobs[m]!More } on ctl?Go(m) { send jobs[m]!Ack } }"), tmp, "later") as Promise<never>);
  const told: string[] = [], got: string[] = [], hands: DurT.HandOff[] = [], store = new mod.S.MemoryStore();
  const rt = new mod.D.DurableRuntime(await pairs.get("later")!, { store, generation: 1, outside: () => true, onBreach: (_e: string, b: string[]) => { told.push(...b); }, onUnknown: () => {}, onNotice: () => {}, transport: (h: DurT.HandOff) => { hands.push(h); got.push(...h.messages.map((x) => x.msg)); } } as never);
  rt.start();
  rt.receive("e", "jobs", "Job", [], { id: "a", key: "#k", delivery: 1 } as never);
  rt.receive("e", "ctl", "Go", ["#k"], {});
  hands.shift()!.done("unknown");
  rt.wake("e");
  for (let k = 0; hands.length && k < 5; k++) hands.shift()!.done("taken");
  checks++;
  return got.join() !== "More,More,Ack" || told.length ? `the Ack is of a later step than the More: the broker got ${got.join()}, and the host was told ${told.join(" | ") || "nothing"}` : null;
}

const DU = "runtime/durable/index.ts" as Mutation["file"], RU = "runtime/store/rule.ts" as Mutation["file"];
const m = (name: string, from: string, to: string, file = DU): Mutation => ({ name, file, from, to });
const MUTATIONS: Mutation[] = [
  m("the mark is not written", "...(this.fromBroker(s.port) ? { alone: true as const } : {}) })),", "})),"),
  m("the mark is not in the record", ", ...(o.alone ? { alone: true as const } : {}) }));", " }));", RU),
  m("the mark is not read: the messages of a step are one unit", "h.alone ? [h] : [h,", "[h,", RU),
  m("the mark is read from the contract, and not from the entry", "    const unit = firstUnit(es);\n", "    const unit = firstUnit(es.map(({ alone: _a, ...e }) => ({ ...e, ...(this.fromBroker(e.queue.port) ? { alone: true as const } : {}) })));\n"),
  m("an answer is counted", "return (o.msg === \"Ack\" || o.msg === \"Nack\") && o.answers !== undefined;", "return o.msg === \"\";"),
  m("another message to a broker is not counted", "return (o.msg === \"Ack\" || o.msg === \"Nack\") && o.answers !== undefined;", "return o.msg !== \"\";"),
  m("an answer is absorbed by its name alone, whoever the receiver is", "if (u.entries.length > 1 || !this.fromBroker(e.queue.port)) return false;", "if (u.entries.length > 1) return false;"),
  m("the place of a copy is not looked at", "const out = this.waitsBehind(D, u) &&", "const out = !this.waitsBehind(D, u) && ids.length < 0 &&"),
  m("the place is looked at only after a restart", "const out = this.waitsBehind(D, u) &&", "const out = p.heard.unit !== u.keys.join() && this.waitsBehind(D, u) &&"),
  m("`order none` is not looked at", " && !this.inner.sem.ports.find((p) => p.name === port)!.contract.orderNone;", ";"),
  m("`reorder` covers a copy out of place", " && !this.inner.sem.ports.find((p) => p.name === port)!.contract.orderNone;", " && this.inner.inOrder(this.inner.sem.ports.findIndex((p) => p.name === port));"),
  m("a later message of any step counts as one of this step", "r.v === l.v && r.c === l.c && r.j > l.j", "(r.v > l.v || r.j > l.j)"),
  m("the name of a unit is without its number", "${e!.alone ? `:${e!.j}` : \"\"}`;", "`;"),
  m("the breach does not name the option", "const cure = broker ?", "const cure = !port ?"),
  m("a restart marks every message of the step", "for (const k of this.headUnit(D, q)!.keys) m.unknown.add(k);", "for (const e of D.state!.man.live) if (e.kind === \"outbox\" && e.status === \"unsettled\") m.unknown.add(e.key);"),
  m("a restart marks nothing", "for (const k of this.headUnit(D, q)!.keys) m.unknown.add(k);", "void q;"),
  m("R6 marks every message of the step", "firstUnit(es).map((r) => outboxKey(r.v, r.c, r.j))", "es.filter((r) => r.c === firstUnit(es)[0].c).map((r) => outboxKey(r.v, r.c, r.j))", RU),
];
let failures = 0;
try {
  const ours: Mod = { D: await import("../src/runtime/durable/index.js"), S: await import("../src/runtime/store/index.js"), E: await import("../src/runtime/store/engine/index.js"), R: await import("../src/runtime/index.js") };
  if (!MUTATE) {
    const w = await all(ours, true);
    if (w) { failures++; console.log(`  FAIL ${w}`); }
  } else await eachMutant(MUTATIONS.filter((x) => !ONLY || x.name.includes(ONLY)), async (x, _c, from) => {
    const w = await all({ D: await from("runtime/durable/index.ts"), S: await from("runtime/store/index.ts"), E: await from("runtime/store/engine/index.ts"), R: await from("runtime/index.ts") } as Mod, false);
    if (!w) failures++;
    console.log(`  ${w ? "ok  " : "FAIL"} mutation "${x.name}": ${w?.slice(0, 330) ?? "every run passes"}`);
  }, false, false);
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
console.log(failures ? `\n${failures} FAILED` : MUTATE ? "\neach mutation fails" : `\nwhat a step sends to a broker goes one by one: ${CASES.length} programs, ${checks} runs`);
process.exit(failures ? 1 : 0);
