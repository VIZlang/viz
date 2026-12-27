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
//   - a message that no attempt handed is taken for none that the peer has, a long queue needs no more of the stack than a short one, and a hand-off that made no connection is no attempt.
//   tsx test/broker-units.ts --mutations [name]
//   tsx test/broker-units.ts --long        every program on the engine too, two stops, and queues of 1,000 and 2,000 messages (minutes)
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { load, loadGenerated } from "../../../test/conformance/harness.js";
import type * as DurT from "../src/runtime/durable/index.js";
import type * as StoreT from "../src/runtime/store/index.js";
import type * as EngT from "../src/runtime/store/engine/index.js";
import type * as RunT from "../src/runtime/index.js";
import type * as HttpT from "../src/runtime/http.js";
import { Emu } from "./durable-engine-fs.js";
import { type Mutation, eachMutant } from "./mutant.js";

const MUTATE = process.argv.includes("--mutations"), LONG = process.argv.includes("--long"), ONLY = process.argv.slice(2).find((x) => !x.startsWith("--"));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-broker-units-"));
interface Mod { D: typeof DurT; S: typeof StoreT; E: typeof EngT; R: typeof RunT; H: typeof HttpT }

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
  const outOf = c.ignores || c.loose ? [] : [...doubted].filter((at) => !last(at)), told = s.told.filter((b) => b.includes("a copy out of place")), unitsTold = new Set(told.map((b) => /the unit ([^ ,]+)/.exec(b)![1]));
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
/** the program that goes on the engine without `--long`: a message and an answer, with a copy out of place and one in it */
const ON_ENGINE = CASES[1];
/** what is wrong, or null */
async function all(mod: Mod, deep: boolean): Promise<string | null> {
  // (the shortest parts first: a mutation that one of them finds needs no more)
  for (const part of [laterStep, byOperator, crossed, behind, early, longQueue, overHttp]) { const w = await part(mod); if (w) return w; }
  // the units of a stored commit are the same under a version that has no broker there, and under one that gains it
  for (const engine of LONG ? [false, true] : [false]) for (const [from, to] of [[{ sends: ["Nack", "Ack"], dup: 3 }, { sends: ["Nack", "Ack"], dup: 3, plain: true }], [{ sends: ["Nack", "Ack"], dup: 3, plain: true }, { sends: ["Nack", "Ack"], dup: 3 }]] as [Case, Case][]) {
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
  for (const c of CASES) for (const engine of LONG || c === ON_ENGINE ? [false, true] : [false]) {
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

// ---- another message of the key while messages of the step before wait (9.4, L3)

/** What the step of a Job sends, and then that of `Go`; `letter`: the port's `dead_letter` */
interface Cross { sends: string[]; go?: string[]; letter?: number; /** the contract keeps no order */ loose?: true }
const CROSS: Cross[] = [["More(0)", "More(1)", "Ack"], ["More(0)", "Ack", "More(1)"], ["Ack", "More(0)"]].flatMap((sends) => [undefined, 1, 2].map((letter): Cross => ({ sends, letter }))).concat([undefined, 2].flatMap((letter): Cross[] => [{ sends: ["More(0)"], go: ["More(1)", "Ack"], letter }, { sends: ["More(0)", "Ack"], letter, loose: true }, { sends: ["Ack", "More(0)"], letter, loose: true }]));
function crossing(c: Cross): Promise<never> {
  const k = JSON.stringify(c), end = c.sends.at(-1) === "Ack" || c.go ? "" : "V ! More -> I", send = (l: string[]) => l.map((s) => `send jobs[m]!${s}`).join(" ");
  if (!pairs.has(k)) pairs.set(k, loadGenerated(load(`type K = opaque
contract D { key m: K message Job message More(n: int[0..3]) message Ack message Nack queue 9 ${c.loose ? "order none " : ""}protocol { initial I I ? Job -> W W ! More -> W W ! Nack -> I W ! Ack -> ${end ? "V" : "I"} ${end} } }
contract Ctl { message Go(m: K) queue 2 protocol { initial I I ? Go -> I } }
service S { provides jobs: D max 4 provides ctl: Ctl faults { redeliver on jobs${c.letter ? `, dead_letter ${c.letter} on jobs` : ""} } }`, `component C for S { on jobs[m]?Job { ${send(c.sends)} } on ctl?Go(m) { ${send(c.go ?? [])} } }`), tmp, `u${made++}`) as Promise<never>);
  return pairs.get(k)!;
}
/** The job j, of which `settled` hand-offs settle as taken and the next one gets no word (`unheard`: it settles as unknown), and then the job k of the same key. A message that no attempt handed was
 *  taken by nobody: it is still handed, and the `Ack` among them is no sign that the broker is done with j. What is wrong, or null */
async function crossed(mod: Mod): Promise<string | null> {
  for (const c of CROSS) for (let settled = 0; settled < c.sends.length + (c.go?.length ?? 0); settled++) for (const unheard of [false, true]) for (const report of [false, true]) {
    checks++;
    const hands: DurT.HandOff[] = [], got: string[] = [], told: string[] = [], notes: string[] = [], store = new mod.S.MemoryStore(), sent = new Map<string, string>();
    let job = "j";
    // (each message by its place in the store, as soon as it is there)
    const note = () => { for (const e of store.read("e").state?.man.live ?? []) if (e.kind === "outbox") { const o = JSON.parse((store.read("e").records.get(e.key) as StoreT.OutboxEntry).message as string) as { id: string; msg: string; values: number[] }; if (!sent.has(o.id)) sent.set(o.id, `${job}.${o.msg}${o.values[0] ?? ""}`); } };
    const rt = new mod.D.DurableRuntime(await crossing(c), { store, generation: 1, outside: () => true, onUnknown: () => {}, onBreach: (_e: string, b: string[]) => { told.push(...b); }, onNotice: (t: string) => { notes.push(t); },
      transport: (h: DurT.HandOff) => { note(); hands.push(h); got.push(...h.messages.map((x) => sent.get(x.id)!)); } } as never);
    rt.start();
    const job1 = (id: string) => { job = id; return rt.receive("e", "jobs", "Job", [], { id, key: "#k", delivery: 1, retry: true, ack: () => {} } as never); };
    job1("j");
    if (c.go) rt.receive("e", "ctl", "Go", ["#k"], {});
    for (let i = 0; i < settled; i++) hands.shift()!.done("taken");
    if (unheard) hands.shift()!.done("unknown");
    const had = got.includes("j.Ack"), over = settled > [...c.sends, ...(c.go ?? [])].indexOf("Ack");
    const at = `[${c.sends.join(", ")}${c.go ? `; then ${c.go.join(", ")}` : ""}${c.letter ? `; dead_letter ${c.letter}` : ""}${c.loose ? "; order none" : ""}] ${settled} settled, the next ${unheard ? "unknown" : "on its way"}, then another job: `;
    let d = job1("k");
    const ends = () => told.filter((b) => /^(message_replaced|answer_in_time):/.test(b)), waited = d.outcome === "deferred";
    // (the Ack may have ended it, or the time: the new job waits, L3's first row)
    if (waited !== (c.letter === 1 && had && !over && ends().length === 0)) return `${at}it is ${d.outcome}`;
    if (waited) { for (let n = 0; n < 9; n++) { while (hands.length) hands.shift()!.done("taken"); rt.wake("e"); } d = job1("k"); }
    if (d.outcome !== "received") return `${at}it is ${d.outcome}`;
    if ((ends().length > 0) === had) return `${at}${had ? "an Ack that the broker may have is taken for none" : "nothing says that the broker ended the job whose Ack nobody has"}: ${told.join(" | ") || "nothing is told"}`;
    if (told.some((b) => b.includes("was not handed over yet") !== !had && /^(message_replaced|answer_in_time):/.test(b))) return `${at}the breach does not say that the Ack waits: ${told.join(" | ")}`;
    // (a report of it that comes then is one of a job that the broker gave up, and not of one that had its Ack)
    if (report && c.letter && !had) { const r = rt.deadLetter("e", "jobs", "Job", [], { id: "j", key: "#k", delivery: c.letter } as never); if (r.reason === "acknowledged" || notes.some((t) => t.includes("dead_letter_after_ack"))) return `${at}its report is taken for one after its Ack`; }
    for (let n = 0; n < 12; n++) { while (hands.length) hands.shift()!.done("taken"); rt.wake("e"); }
    const never = [...sent.values()].filter((x) => !got.includes(x));
    // (the broker ended j without its Ack, so nothing says that it took the one with no word)
    const again = unheard && !had ? got[settled] : undefined;
    if (again !== undefined && got.filter((x) => x === again).length < 2) return `${at}${again} got no word, and is not handed again; the broker got ${got.join(" ")}`;
    // (one of j that was taken off with an Ack that the broker had was taken: it was handed)
    if (never.length) return `${at}${never.join(" and ")} came to nobody; the broker got ${got.join(" ")}`;
    if ((store.read("e").state?.man.live ?? []).some((e) => e.kind === "outbox" && e.status === "unsettled")) return `${at}messages are left; the broker got ${got.join(" ")}`;
  }
  return null;
}

/** An `Ack` that waits, and what else reads it: a contract timeout, which takes it off for good, and a `Nack` that the broker does not know (L5) */
async function behind(mod: Mod): Promise<string | null> {
  let now = 1000;
  const start = async (k: string, contract: string, step: string, rest: string) => {
    if (!pairs.has(k)) pairs.set(k, loadGenerated(load(`type K = opaque
contract D { key m: K message Job message Ack message Nack ${contract} }
service S { provides jobs: D max 2 faults { redeliver on jobs, dead_letter 3 on jobs }${rest ? " time { timer lag 50ms }" : ""} }`, `component C for S { on jobs[m]?Job { ${step} } ${rest} }`), tmp, `u${made++}`) as Promise<never>);
    const hands: DurT.HandOff[] = [], told: string[] = [], rt = new mod.D.DurableRuntime(await pairs.get(k)!, { store: new mod.S.MemoryStore(), generation: 1, clock: () => now, schedule: () => {}, outside: () => true, onUnknown: () => {}, onBreach: (_e: string, b: string[]) => { told.push(...b); }, onNotice: () => {}, transport: (h: DurT.HandOff) => { hands.push(h); } } as never);
    rt.start();
    return { rt, hands, told, job: (id: string, n: number) => { const d = rt.receive("e", "jobs", "Job", [], { id, key: "#k", delivery: n, retry: true, ack: () => {} } as never); return `${d.outcome} ${d.reason ?? ""}`.trim(); } };
  };
  checks++;
  const t = await start("behind timeout", "message More message Late queue 4 protocol { initial I I ? Job -> W W ! More -> W W ! Nack -> I W ! Ack -> P P ? Job -> W P after 5s ? Late -> G }", "send jobs[m]!More send jobs[m]!Ack", "on jobs[m]?Late { }");
  t.job("j", 3);
  const late = (t.rt as unknown as { inner: RunT.Runtime }).inner.exportInstance("e")!.due.map(([, x]) => x).find((x) => "msg" in x) as { port: string; msg: string; generation: number; key?: never };
  now += 60_000;
  t.rt.timeout("e", late.port, late.msg, late.generation, late.key);
  const k = t.job("k", 1);
  if (k !== "received" || !t.told.some((b) => b.startsWith("answer_in_time:"))) return `a contract timeout takes off an Ack that waits, and then another job: it is ${k}, and the host is told ${t.told.join(" | ") || "nothing"}`;
  checks++;
  const n = await start("behind Nack", "queue 4 order none protocol { initial I I ? Job -> W W ! Nack -> P P ! Ack -> I P ? Job -> W }", "send jobs[m]!Nack send jobs[m]!Ack", "");
  n.job("j", 1);
  n.hands.shift()!.done("absent");
  const again = n.job("j", 2);
  return again === "received" ? null : `the broker does not know a Nack, and an Ack behind it was not handed by then: the next delivery is ${again}`;
}

/** The same on a port with no broker: a peer that answers a message before anybody handed it to the peer broke its contract, and that is no receipt: the message is still handed */
async function early(mod: Mod): Promise<string | null> {
  for (const none of [false, true]) {
    checks++;
    const got: string[] = [], hands: DurT.HandOff[] = [], store = new mod.S.MemoryStore(), k = `early ${none}`;
    if (!pairs.has(k)) pairs.set(k, loadGenerated(load(`type K = opaque
contract D { key m: K message Ask message One message Two message Then queue 4 ${none ? "order none " : ""}protocol { initial I I ? Ask -> W W ! One -> X X ! Two -> Y Y ? Then -> Z } }
contract Ctl { message Go(m: K) queue 2 protocol { initial I I ? Go -> I } }
service S { provides jobs: D max 2 provides ctl: Ctl }`, `component C for S { on jobs[m]?Ask { send jobs[m]!One } on jobs[m]?Then { } on ctl?Go(m) { send jobs[m]!Two } }`), tmp, `u${made++}`) as Promise<never>);
    const rt = new mod.D.DurableRuntime(await pairs.get(k)!, { store, generation: 1, outside: () => true, onUnknown: () => {}, onBreach: () => {}, onNotice: () => {}, transport: (h: DurT.HandOff) => { hands.push(h); got.push(...h.messages.map((x) => x.msg)); } } as never);
    rt.start();
    rt.receive("e", "jobs", "Ask", [], { key: "#k" });
    rt.receive("e", "ctl", "Go", ["#k"], {});
    const d = rt.receive("e", "jobs", "Then", [], { key: "#k" });
    if (d.outcome !== "received") return `a peer that answers a message that waits: its message is ${d.outcome}`;
    // (it says that it had both: the one that was handed is off the queue, and the other one goes)
    if (got.join() !== "One,Two") return `a peer that answers a message that waits${none ? ", with order none" : ""}: then the peer has ${got.join()}, and not One,Two`;
    for (let n = 0; n < 4; n++) { while (hands.length) hands.shift()!.done("taken"); rt.wake("e"); }
    if (got.join() !== "One,Two") return `a peer that answers a message that waits${none ? ", with order none" : ""}: the peer got ${got.join()}, and not One,Two`;
  }
  return null;
}

// ---- a long queue whose transport answers at once, and an attempt that something throws out of

async function longQueue(mod: Mod): Promise<string | null> {
  const run = async (n: number, hand: (h: DurT.HandOff) => void) => {
    const k = `long ${n}`, store = new mod.S.MemoryStore(), told: string[] = [];
    if (!pairs.has(k)) pairs.set(k, loadGenerated(load(`type K = opaque
contract D { key m: K message Job message More message Ack queue ${n} protocol { initial I I ? Job -> W W ! More -> W W ! Ack -> I } }
service S { provides jobs: D max 2 faults { redeliver on jobs } }`, `component C for S { on jobs[m]?Job { ${"send jobs[m]!More ".repeat(n - 1)} send jobs[m]!Ack } }`), tmp, `u${made++}`) as Promise<never>);
    const rt = new mod.D.DurableRuntime(await pairs.get(k)!, { store, generation: 1, outside: () => true, onUnknown: () => {}, onBreach: (_e: string, b: string[]) => { told.push(...b); }, onNotice: (t: string) => { told.push(t); }, transport: hand } as never);
    rt.start();
    return { rt, told, left: () => (store.read("e").state?.man.live ?? []).filter((e) => e.kind === "outbox" && e.status === "unsettled").length, job: () => rt.receive("e", "jobs", "Job", [], { id: "j", key: "#k", delivery: 1, ack: () => {} } as never) };
  };
  // the calls that are open at each hand-off: as many at the last as at the second
  for (const n of LONG ? [40, 2000] : [40]) {
    checks++;
    const deep: number[] = [], was = Error.stackTraceLimit, x = await run(n, (h) => { deep.push(new Error("here").stack!.split("\n").length); h.done("taken"); });
    Error.stackTraceLimit = 1e5;
    try { x.job(); } finally { Error.stackTraceLimit = was; }
    if (deep.length !== n || x.left() || x.told.length) return `a step of ${n} messages whose transport answers at once: ${deep.length} were handed, ${x.left()} are left; ${x.told.join(" | ")}`;
    if (Math.max(...deep) > deep[1] + 2) return `a step of ${n} messages whose transport answers at once: ${deep[1]} calls are open at the second hand-off, and ${Math.max(...deep)} at a later one`;
  }
  // the stack is full somewhere in an answer or in the next hand-off: the queue goes on at the next wakes
  let cut = 0;
  for (let k = 0; k < (LONG ? 400 : 60); k++) {
    checks++;
    let open = false, lost = false;
    const hands: DurT.HandOff[] = [], x = await run(4, (h) => { if (open) h.done("taken"); else hands.push(h); });
    x.job();
    open = true;
    let most = 0;
    const down = (d: number): void => { most = d; down(d + 1); }, from = (d: number, f: () => void): void => { if (d > 0) from(d - 1, f); else f(); };
    try { down(0); } catch { /* the end of the stack */ }
    // (an answer that does not come as far as the runtime is the transport's to give again)
    let came = false;
    const { done } = hands[0], inner = x.rt as unknown as { answered(...a: unknown[]): void }, real = inner.answered.bind(x.rt);
    inner.answered = (...a) => { came = true; real(...a); };
    try { from(most - 40 - (LONG ? k * 6 : k * 40), () => { done("taken"); }); } catch { cut++; lost = !came; }
    if (lost) continue;
    for (let i = 0; i < 8; i++) x.rt.wake("e");
    if (x.left()) return `a full stack in the settlement of a message: ${x.left()} of its queue are never handed again; ${x.told.join(" | ")}`;
  }
  return cut ? null : "no stack was full";
}

// ---- over HTTP: a broker that is down for a while, an answer that is cut, and a unit that the operator settles

async function overHttp(mod: Mod): Promise<string | null> {
  const sends = ["More(1)", "Nack", "Ack"];
  for (const how of ["down", "cut", "refuses", ...(LONG ? ["long"] : [])]) {
    checks++;
    const n = how === "long" ? 1000 : sends.length, all = how === "long" ? [...Array<string>(n - 1).fill("More(1)"), "Ack"] : sends, got: string[] = [], told: string[] = [], store = new mod.S.MemoryStore();
    const broker = http.createServer((q, r) => { q.resume(); q.on("end", () => { got.push(q.url!.split("/").pop()!); if (how === "cut" && got.length === 1) q.socket.destroy(); else r.writeHead(how === "refuses" ? 404 : 200).end("{}"); }); });
    const listen = (port: number) => new Promise<void>((done) => { broker.listen(port, "127.0.0.1", done); });
    await listen(0);
    const { port } = broker.address() as AddressInfo;
    if (how === "down") await new Promise((done) => { broker.close(done); });
    const srv = await mod.H.serveDurable(how === "long" ? await longPair(n) : await generated({ sends }), { store, generation: 1, peerAuth: "none", peers: { jobs: `http://127.0.0.1:${port}` }, retryDelay: 15, attempts: how === "refuses" ? 1 : 3,
      onBreach: (_e: string, b: string[]) => { told.push(...b); }, onNotice: (t: string) => { if (!t.includes("peerAuth")) told.push(t); } } as never);
    const left = () => (store.read("e").state?.man.live ?? []).filter((e) => e.kind === "outbox" && e.status === "unsettled").length;
    try {
      const res = await fetch(`${srv.url}/v0/e/jobs/Job`, { method: "POST", headers: { "content-type": "application/json", "message-id": "j", "conversation-key": "#k", "delivery-count": "1" }, body: "{}" });
      if (res.status !== 200) return `over HTTP, ${how}: the job is answered ${res.status}`;
      // (more refused connections than there are `attempts`: an outage loses nothing)
      if (how === "down") { await new Promise((done) => { setTimeout(done, 250); }); if (left() !== n) return `a broker that is down: ${n - left()} messages left the queue`; await listen(port); }
      for (const t = Date.now(); left(); await new Promise((done) => { setTimeout(done, 10); })) if (Date.now() - t > (LONG ? 600_000 : 10_000)) return `over HTTP, ${how}: ${left()} messages are left`;
    } finally { await srv.close(); broker.closeAllConnections(); await new Promise((done) => { broker.close(done); }); }
    const kinds = told.map((t) => (t.includes("a copy out of place") ? "out of place" : /is settled lost/.test(t) ? "lost" : t.split(":")[0])), want = how === "cut" ? ["out of place"] : how === "refuses" ? ["lost", "lost", "lost", "ack_refused"] : [];
    if (kinds.join() !== want.join()) return `over HTTP, ${how}: the host is told ${told.join(" | ") || "nothing"}`;
    if (got.join() !== [...(how === "cut" ? ["More"] : []), ...all.map((x) => x.split("(")[0])].join()) return `over HTTP, ${how}: the broker got ${got.join()}`;
  }
  return null;
}
const longPair = (n: number): Promise<never> => loadGenerated(load(`type K = opaque
contract D { key m: K message Job message More(n: int[0..3]) message Ack queue ${n} protocol { initial I I ? Job -> W W ! More -> W W ! Ack -> I } }
service S { provides jobs: D max 2 faults { redeliver on jobs } }`, `component C for S { on jobs[m]?Job { ${"send jobs[m]!More(1) ".repeat(n - 1)} send jobs[m]!Ack } }`), tmp, `u${made++}`) as Promise<never>;

/** The operator settles a message that goes alone, by its unit's name: that one, and no other of its step (durable-op6.md 11.5) */
async function byOperator(mod: Mod): Promise<string | null> {
  for (const as of ["taken", "lost"] as const) for (const flying of [false, true]) {
    checks++;
    const hands: DurT.HandOff[] = [], told: string[] = [], store = new mod.S.MemoryStore(), at = `the operator settles ${flying ? "a message on its way" : "a message with no word"} as ${as}: `;
    const rt = new mod.D.DurableRuntime(await generated({ sends: ["Nack", "More(1)", "Ack"] }), { store, generation: 1, outside: () => true, onUnknown: () => {}, onBreach: (_e: string, b: string[]) => { told.push(...b); }, onNotice: () => {}, transport: (h: DurT.HandOff) => { hands.push(h); } } as never);
    rt.start();
    rt.receive("e", "jobs", "Job", [], { id: "j", key: "#k", delivery: 1 } as never);
    const first = hands[0];
    if (!flying) first.done("unknown");
    const settle = (unit: string) => { rt.settleUnit("e", { unit, as, reason: "it was looked up", log: () => {} } as never); };
    // (the next one of the step has a name of its own, and is not at the head)
    const next = first.unit.replace(/:(\d+)$/, (_x, j: string) => `:${Number(j) + 1}`);
    try { settle(next); return `${at}the message behind it is settled too`; } catch (e) { if (!String(e).includes("is not the unit at the head")) return `${at}${String(e)}`; }
    settle(first.unit);
    first.done("unknown");
    if (hands.length !== 2 || hands[1].unit !== next || hands[1].messages.map((x) => x.msg).join() !== "More") return `${at}then ${hands.slice(1).map((h) => h.messages.map((x) => x.msg).join("+")).join()} is handed`;
    hands[1].done("taken");
    hands[2]?.done("taken");
    if ((hands as unknown[]).length !== 3 || told.length) return `${at}${hands.length} hand-offs, and the host is told ${told.join(" | ") || "nothing"}`;
    if ((store.read("e").state?.man.live ?? []).some((e) => e.kind === "outbox" && e.status === "unsettled")) return `${at}messages are left`;
  }
  return null;
}

const DU = "runtime/durable/index.ts" as Mutation["file"], RU = "runtime/store/rule.ts" as Mutation["file"], IX = "runtime/index.ts" as Mutation["file"], HT = "runtime/http.ts" as Mutation["file"];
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
  m("a message that waits behind another counts as one that its peer may have", "this.handed = handedOf.get(opts) ?? (() => true);", "this.handed = () => true;", IX),
  m("each message of a queue counts as its first unit", "firstUnit(es).map((e) => { const o = messageOf(e)", "es.map((e) => { const o = messageOf(e)"),
  m("the peer's side takes off a message that nobody has", "const real = !waits.length ? after", "const real = waits.length >= 0 ? after", IX),
  m("the same, on a queue with no order", ": !has(c.f, x.m))));", ": false)));", IX),
  m("a peer that broke its contract takes off what nobody has", "cutBy(after).filter((k) => co[k].d || handed(ids[k])) : []", "cutBy(after) : []", IX),
  m("a peer that broke its contract takes off nothing", "after.length && !again ? cutBy", "after.length < 0 ? cutBy", IX),
  m("an Ack that nobody has says that the broker is done with the message", '"Ack" && !x.g && this.handed(entity, its[n]))', '"Ack" && !x.g)', IX),
  m("a contract timeout leaves an Ack that nobody has on its way", "if (a && this.handed(entity, id)) a.off = qk;", "if (a) a.off = qk;", IX),
  m("an Ack that nobody has can be why the broker does not know a Nack", "(y.off !== undefined || this.handed(entity, x))", "true", IX),
  m("answer_in_time does not say that the Ack waits", "a.off === undefined && !this.handed(entity, y))", "false)", IX),
  m("the breach does not say that the Ack waits", 'c.co.some((x) => x.m === "Ack" && !x.g) ? " that anybody', 'c.co.some((x) => x.m === "" && !x.g) ? " that anybody', IX),
  m("each hand-off is made inside the settlement of the one before", "else if (on) on.more = {};", "else if (on) yield* this.publishSteps(x, qk);"),
  m("a publisher that something was thrown out of stays taken", "      if (p.cut) {\n", "      if (p.cut && p.unit.length < 0) {\n"),
  m("a hand-off that made no connection counts as an attempt", 'end(gone ? null : "unsent")', "end(null)", HT),
  m("one that made no connection counts as a refusal", 'if (r === "unsent") { done("unsent"); return; }', 'if (r === "unsent") continue;', HT),
  m("one that may have been written counts as none", 'end(gone ? null : "unsent")', 'end("unsent")', HT),
  m("the runtime takes a hand-off that sent nothing for an attempt", "if (p.first) { p.unit = []; p.heard = undefined; }", "if (p.first) p.heard = undefined;"),
];
let failures = 0;
try {
  const ours: Mod = { D: await import("../src/runtime/durable/index.js"), S: await import("../src/runtime/store/index.js"), E: await import("../src/runtime/store/engine/index.js"), R: await import("../src/runtime/index.js"), H: await import("../src/runtime/http.js") };
  if (!MUTATE) {
    const w = await all(ours, LONG);
    if (w) { failures++; console.log(`  FAIL ${w}`); }
  } else await eachMutant(MUTATIONS.filter((x) => !ONLY || x.name.includes(ONLY)), async (x, _c, from) => {
    const w = await all({ D: await from("runtime/durable/index.ts"), S: await from("runtime/store/index.ts"), E: await from("runtime/store/engine/index.ts"), R: await from("runtime/index.ts"), H: await from("runtime/http.ts") } as Mod, false);
    if (!w) failures++;
    console.log(`  ${w ? "ok  " : "FAIL"} mutation "${x.name}": ${w?.slice(0, 330) ?? "every run passes"}`);
  }, false, false);
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
console.log(failures ? `\n${failures} FAILED` : MUTATE ? "\neach mutation fails" : `\nwhat a step sends to a broker goes one by one: ${CASES.length} programs, ${checks} runs`);
process.exit(failures ? 1 : 0);
