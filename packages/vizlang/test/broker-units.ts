// What one step sends to a broker goes one message at a time (B14 of docs/design/f9-redelivery-proof.md 9.12; durable-proof.md: decision Q1 as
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
//   - and test/broker-cross.ts: the sending of a step crossed with all that a broker, its adapter and the host do meanwhile, judged by five laws.
//   - and test/broker-room.ts: a step of any kind that finds no room on the broker's queue, for all that the runtime knows, waits.
//   - and test/broker-torn.ts: a step that an error of the runtime cuts while it is written loses nothing, and leaves nothing stuck.
//   tsx test/broker-units.ts --mutations [name]
//   --shard K/N    with --mutations: the K-th of N parts of them; without: all of the test is in the first part, and the others have nothing
//   tsx test/broker-units.ts --long [seed]  every program on the engine too, two stops, queues of 1,000 and 2,000 messages, and many more crossed runs (an hour)
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { load, loadGenerated } from "../../../test/conformance/harness.js";
import type * as DurT from "../src/runtime/durable/index.js";
import type * as StoreT from "../src/runtime/store/index.js";
import type * as EngT from "../src/runtime/store/engine/index.js";
import type * as RunT from "../src/runtime/index.js";
import type * as HttpT from "../src/runtime/http-store.js";
import { Emu } from "./durable-engine-fs.js";
import { partOf } from "./durable-args.js";
import { type Mutation, eachMutant } from "./mutant.js";
import { ledgerSource } from "./ledger-source.js";
import { MOVES, draw, modelHas, play as crossRun, proved, sayRun, semOf, rooms, singles, stopped, unlike, type Ev, type Run } from "./broker-cross.js";
import { brokerRoom } from "./broker-room.js";
import { answerTorn, brokerTorn, comes, dueTorn, httpTorn, leftTorn, owedTorn, settleTorn, stackTorn, stepTorn, strayTorn, toldTorn, waitTorn, walkTorn } from "./broker-torn.js";

const args = process.argv.slice(2), sharded = args.indexOf("--shard"), SHARD = sharded < 0 ? null : args.splice(sharded, 2)[1] ?? "";
const MUTATE = args.includes("--mutations"), LONG = args.includes("--long"), ONLY = args.find((x) => !x.startsWith("--")), SEED = LONG ? Number(ONLY ?? 1) : 1;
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
const room = async (mod: Mod): Promise<string | null> => { const { bad, runs } = await brokerRoom(mod, tmp); checks += runs; return bad; };
/** a step that an error of the runtime cuts, at each call: stored, in process, and with `serveHttp` */
const torn = async (mod: Mod): Promise<string | null> => { const { bad, runs } = await brokerTorn(mod, tmp, 1); checks += runs; return bad; };
const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
/** `serveDurable` on the memory store at each call, and on the engine at every third, which has the same code before it */
const owed = (engine: boolean) => (mod: Mod, dir: string) => owedTorn(mod, dir, engine ? "the engine" : "the memory store", () => (engine ? new mod.E.Engine(new Emu(), { nonce: mod.S.newNonce() }) : new mod.S.MemoryStore()), engine ? 3 : 1);
const tornAlone = async (mod: Mod): Promise<string | null> => { for (const part of [stepTorn, toldTorn, httpTorn, dueTorn, waitTorn, answerTorn, owed(false), owed(true), settleTorn, strayTorn, leftTorn, walkTorn, () => ledgerSource(SRC), () => stackTorn(SRC, tmp)]) { const { bad, runs } = await part(mod, tmp); checks += runs; if (bad) return bad; } return null; };
async function all(mod: Mod, deep: boolean): Promise<string | null> {
  // (the shortest parts first: a mutation that one of them finds needs no more)
  for (const part of [laterStep, byOperator, crossed, behind, early, longQueue, overHttp, restarted, unsent, room, torn, crossedRuns]) { const w = await part(mod); if (w) return w; }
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
  return tornAlone(mod);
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
  // an error is thrown at each call that the runtime makes of a method of its own while an answer settles and the rest of the queue is handed, one run for each call: a full stack can throw at any of
  // them, and this finds them on every machine. The queue goes on at the next wakes, and the next job is taken. Both places that mark the publisher (`cut`) have to be seen
  const seen = new Set<string>();
  for (let n = 1; ; n++) {
    checks++;
    let open = false, calls = 0, on = false, where = "", cut: true | undefined;
    const hands: DurT.HandOff[] = [], x = await run(4, (h) => { if (open) h.done("taken"); else hands.push(h); });
    x.job();
    const inner = x.rt as unknown as Record<string, unknown> & { mems: Map<string, { pubs: Map<string, { cut?: true; handing: boolean }> }> }, [pub] = [...inner.mems.values()].flatMap((m) => [...m.pubs.values()]), own = Object.getPrototypeOf(x.rt) as object;
    Object.defineProperty(pub, "cut", { get: () => cut, set: (y: true | undefined) => { if (y) seen.add(pub.handing ? "a hand-off" : "an answer"); cut = y; } });
    for (const [f, { value }] of Object.entries(Object.getOwnPropertyDescriptors(own))) if (f !== "constructor" && typeof value === "function")
      inner[f] = function (this: unknown, ...a: unknown[]) { if (on && ++calls === n) { on = false; where = f; throw new RangeError("here"); } return (value as (...a: unknown[]) => unknown).apply(this, a); };
    open = on = true;
    let told = false;
    try { hands[0].done("taken"); } catch { told = true; }
    if (on) { if (n < 100) return `only ${n} calls are made while a queue is handed`; break; }
    const at = `an error at call ${n} of the runtime while a queue is handed, ${where}`;
    if (!told) return `${at}: nobody is told of it`;
    try {
      for (let i = 0; i < 8; i++) x.rt.wake("e");
      if (x.left()) return `${at}: ${x.left()} messages of the queue are never handed again; ${x.told.join(" | ")}`;
      const next = x.rt.receive("e", "jobs", "Job", [], { id: "j2", key: "#k", delivery: 1, ack: () => {} } as never).outcome;
      if (next !== "received" || x.left()) return `${at}: the next job is ${next}, and ${x.left()} of its messages are left`;
    } catch (e) { return `${at}: the next entry throws ${String(e)}`; }
  }
  if (seen.size < 2) return `the publisher was marked as cut in ${[...seen].join() || "no place"} only`;
  // the same in a turn of a queue whose first message settles, so that the queue is empty and its publisher is let go, and that has a message again before the turn is over: another publisher hands
  // that one, and is the one to mark. (While the first is settled, `aux` is handed again and its answer comes at once: the host takes a step from `onUnknown`, whose message goes to `log`)
  if (!pairs.has("refilled")) pairs.set("refilled", loadGenerated(load(`contract Cli { message Go queue 2 protocol { initial I I ? Go -> I } }
contract Log { message Put queue 6 protocol { initial I I ? Put -> I } }
service S { provides cli: Cli requires log: Log requires aux: Log external ready(): bool }`, "component C for S { on cli?Go { if ready() { send log!Put } else { send aux!Put } } }"), tmp, `u${made++}`) as Promise<never>);
  for (let n = 1; ; n++) {
    checks++;
    let on = false, armed = false, calls = 0, where = "", id = 0, nested = false, ready = () => false;
    const store = new mod.S.MemoryStore(), hands: DurT.HandOff[] = [], answers: DurT.Answer[] = [], go = () => rt.receive("e", "cli", "Go", [], { id: `g${++id}`, ack: () => {} }).outcome;
    const rt: DurT.DurableRuntime = new mod.D.DurableRuntime(await pairs.get("refilled")!, { store, generation: 1, externals: { ready: () => ready() }, copies: () => false, onNotice: () => {},
      transport: (h: DurT.HandOff) => { hands.push(h); const a = answers.shift(); if (a) h.done(a); if (armed) on = false; },
      onUnknown: (_x: string, h: DurT.HandOff) => { if (!nested || h.queue.port !== "aux") return; nested = false; rt.wake("e"); answers.push("unknown"); go(); on = armed = true; } } as never);
    const inner = rt as unknown as Record<string, unknown>, left = () => (store.read("e").state?.man.live ?? []).filter((e) => e.kind === "outbox" && e.status === "unsettled" && (store.read("e").records.get(e.key) as StoreT.OutboxEntry).queue.port === "log").length;
    const wake = () => { for (let i = 0; i < 6; i++) { try { rt.wake("e"); } catch { /* (what was owed is told) */ } const h = hands.at(-1)!; if (h.queue.port === "log") h.done("taken"); } };
    rt.start(); go();
    for (const [f, { value }] of Object.entries(Object.getOwnPropertyDescriptors(Object.getPrototypeOf(rt) as object))) if (f !== "constructor" && typeof value === "function")
      inner[f] = function (this: unknown, ...a: unknown[]) { if (on && ++calls === n) { on = false; where = f; throw new RangeError("here"); } return (value as (...a: unknown[]) => unknown).apply(this, a); };
    nested = true;
    ready = () => { ready = () => true; hands[0].done("unknown"); return true; };
    answers.push("taken");
    try { go(); } catch { /* (it is thrown to the step, where one is) */ }
    if (!where) { if (n < 20 || !armed) return `only ${n} calls are made in the turn of a queue that empties and has a message again`; break; }
    wake();
    const first = left(), next = go();
    wake();
    if (first || left() || next !== "received") return `an error at call ${n} of the runtime in the turn of a queue that empties and has a message again, ${where}: ${first} of its messages are not settled after six wakes, each hand-off answered 'taken'; then a step is ${next}, and ${left()} are left`;
  }
  // more places: the stack is full somewhere in an answer or in the next hand-off. Which ones it finds depends on the machine, so nothing rests on it but that no queue stops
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
    try { from(most - 40 - (LONG ? k * 6 : k * 40), () => { done("taken"); }); } catch { lost = !came; }
    if (lost) continue;
    for (let i = 0; i < 8; i++) x.rt.wake("e");
    if (x.left()) return `a full stack in the settlement of a message: ${x.left()} of its queue are never handed again; ${x.told.join(" | ")}`;
  }
  return null;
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
      if (how !== "long" && !(await comes(() => !left(), () => got.length))) return `over HTTP, ${how}: ${left()} messages are left`;
      for (const t = Date.now(); left(); await new Promise((done) => { setTimeout(done, 10); })) if (Date.now() - t > 600_000) return `over HTTP, ${how}: ${left()} messages are left`;
    } finally { await srv.close(); broker.closeAllConnections(); await new Promise((done) => { broker.close(done); }); }
    const kinds = told.map((t) => (t.includes("a copy out of place") ? "out of place" : /is settled lost/.test(t) ? "lost" : t.split(":")[0])), want = how === "cut" ? ["out of place"] : how === "refuses" ? ["lost", "message_lost", "lost", "lost", "ack_refused"] : [];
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

/** What a run before may have handed, asked before this run has handed it: the runs hand the queue of #a first, and the next job of #b comes inside that hand-off. What is wrong, or null */
async function restarted(mod: Mod): Promise<string | null> {
  checks++;
  const store = new mod.S.MemoryStore(), gen = await crossing({ sends: ["Ack"], letter: 1 }), job = (rt: DurT.DurableRuntime, id: string, key: string) => rt.receive("e", "jobs", "Job", [], { id, key, delivery: 1, ack: () => {} } as never).outcome;
  let got = "", inside: (() => void) | undefined;
  const run = (generation: number) => { const rt = new mod.D.DurableRuntime(gen, { store, generation, outside: () => true, onUnknown: () => {}, onBreach: () => {}, onNotice: () => {}, transport: () => { const f = inside; inside = undefined; f?.(); } } as never); return rt; };
  const one = run(1);
  one.start();
  job(one, "j1", "#a"); job(one, "j2", "#b");
  const two = run(2);
  inside = () => { got = job(two, "k", "#b"); };
  two.start();
  two.wake("e");
  return got === "deferred" ? null : `the Ack of a run before may be at the broker, and the next job comes before this run has handed it: it is ${got || "not taken"}, and it has to wait`;
}
/** An `Ack` whose tries make no connection, over HTTP: nobody has it, so the next job shows that the broker gave up the one before, and the `Ack` still goes. With one that was cut nobody knows, and the next job waits */
async function unsent(mod: Mod): Promise<string | null> {
  for (const durable of [false, true]) for (const how of ["down", "cut"]) {
    checks++;
    const got: string[] = [], told: string[] = [], at = `over HTTP${durable ? ", durable" : ""}, a broker that ${how === "down" ? "is down" : "takes the Ack and gives no word"}: `;
    const broker = http.createServer((q, r) => { q.resume(); q.on("end", () => { got.push(q.url!.split("/").pop()!); if (how === "cut") q.socket.destroy(); else r.writeHead(200).end("{}"); }); });
    const listen = (port: number) => new Promise<void>((done) => { broker.listen(port, "127.0.0.1", done); });
    await listen(0);
    const { port } = broker.address() as AddressInfo;
    if (how === "down") await new Promise((done) => { broker.close(done); });
    const gen = await crossing({ sends: ["Ack"], letter: 1 }), opts = { peers: { jobs: `http://127.0.0.1:${port}` }, retryDelay: 400, attempts: 9, onBreach: (_e: string, b: string[]) => { told.push(...b); }, onNotice: (t: string) => { told.push(t); }, onLost: () => {} };
    const srv = durable ? await mod.H.serveDurable(gen, { ...opts, store: new mod.S.MemoryStore(), generation: 1, peerAuth: "none" } as never) : await mod.H.serveHttp(gen, { onBreach: opts.onBreach, onNotice: opts.onNotice } as never, opts as never);
    const job = async (id: string) => { const res = await fetch(`${srv.url}/v0/e/jobs/Job`, { method: "POST", headers: { "content-type": "application/json", "message-id": id, "conversation-key": "#k", "delivery-count": "1" }, body: "{}" }); await res.text(); return res.status; };
    try {
      if ((await job("j")) !== 200) return `${at}the job is not taken`;
      // (one cut has come to the broker by then, and the job waits on; of one that is down, the job comes again, as a broker sends it, until a
      // try has ended: 12 s at most, since a connection may hang for the 10 of a try)
      if (how === "cut") { await comes(() => got.length > 0); await new Promise((done) => { setTimeout(done, 150); }); }
      let status = await job("k");
      for (const t = performance.now(); how === "down" && status === 503 && performance.now() - t < 12_000; status = await job("k")) await new Promise((done) => { setTimeout(done, 10); });
      if (status !== (how === "down" ? 200 : 503)) return `${at}the next job is answered ${status}`;
      if (how === "cut") continue;
      if (!told.some((x) => x.startsWith("answer_in_time:") && x.includes("not handed over yet"))) return `${at}the host is told ${told.join(" | ") || "nothing"}`;
      await listen(port);
      if (!(await comes(() => got.length >= 2, () => got.length))) return `${at}of the two Acks the broker got ${got.length}`;
    } finally { await srv.close(); broker.closeAllConnections(); await new Promise((done) => { broker.close(done); }); }
  }
  return null;
}

/** 9.4, L3, the fourth row, on a component `per` key as on a keyed port: the broker gives j0 up, the Ack of a later step is not known there, and j1, which the contract does not have after that Ack, comes before the report. It
 *  shows the dead letter of j0. (The contract has a message after the Ack that the component does not send here: no contract of the crossing has one) */
async function shownPer(mod: Mod): Promise<string | null> {
  for (const per of [false, true]) for (const host of ["process", "durable"]) {
    const at = per ? "" : "[m]", gen = await loadGenerated(load(`type K = opaque
contract D { key m: K message Job message Ack message Nack message Bye queue 5 protocol { initial I I ? Job -> W W ! Ack -> X W ! Nack -> I X ! Bye -> E } }
contract C { key m: K message Go queue 2 protocol { initial I I ? Go -> I } }
service S { provides a: D max 2 provides c: C max 2 faults { redeliver on a, dead_letter 1 on a } }`, `component C for S ${per ? "per m: K " : ""}{ on a${at}?Job { } on c${at}?Go { send a${at}!Ack } }`), tmp, `shown${made++}`) as never;
    const opts = { clock: () => 1, instanceKey: () => "#k", onBreach: () => {}, onNotice: () => {} }, unknown: (() => void)[] = [];
    let rt: { receive(...a: unknown[]): RunT.Delivery; deadLetter(...a: unknown[]): RunT.Delivery };
    if (host === "process") { const R = new mod.R.Runtime(gen, { ...opts, output: (o: RunT.Outbound) => { unknown.push(() => { R.settle("e", "a", o.id, "unknown"); }); } } as never); rt = R as never; }
    else { const D = new mod.D.DurableRuntime(gen, { ...opts, schedule: () => {}, store: new mod.S.MemoryStore(), generation: 1, outside: () => true, copies: () => false, onUnknown: () => {}, transport: (h: DurT.HandOff) => { unknown.push(() => { h.done("absent"); }); } } as never); D.start(); rt = D as never; }
    const job = (id: string) => rt.receive("e", "a", "Job", [], { id, key: "#k", delivery: 1, receipt: id, ack: () => {} });
    job("j0");
    rt.receive("e", "c", "Go", [], { key: "#k", ack: () => {} });
    if (unknown.length !== 1) return `L3 of j1${per ? ", per component" : ""}, ${host}: ${unknown.length} answers were handed over`;
    unknown[0]();
    const j1 = job("j1"), report = rt.deadLetter("e", "a", "Job", [], { id: "j0", key: "#k", delivery: 1, ack: () => {} });
    checks++;
    if (j1.inferred?.event.msg !== "DeadLetter" || report.reason !== "told") return `L3 of j1${per ? ", per component" : ""}, ${host}: j1 is ${j1.outcome} ${j1.inferred ? "with" : "without"} the dead letter of j0, whose report is ${report.outcome} ${report.reason ?? ""}`;
  }
  return null;
}

/** The crossing of test/broker-cross.ts: every single move on the contracts of one message (of two with `--long`), and drawn runs of the larger ones. What is wrong with one, or null */
async function crossedRuns(mod: Mod): Promise<string | null> {
  const seen = new Map<string, number>(), n = { runs: 0, judged: 0, events: 0, told: 0 };
  const one = async (run: Run): Promise<string | null> => {
    const o = await crossRun(mod, run, tmp);
    checks++; n.runs++;
    if (o.kept) n.judged++;
    if (o.trace.some((x) => x.by === "letter")) n.events++;
    if (o.log.some((x) => x.startsWith("told "))) n.told++;
    for (const [, m] of run.at) seen.set(m, (seen.get(m) ?? 0) + 1);
    const apart = o.bad ? null : await unlike(mod, run, o, tmp);
    if (apart) return `crossed, ${apart}`;
    const waits = waited(run, o);
    if (waits) return `crossed, ${sayRun(run)}: ${waits}`;
    return o.bad && `crossed, ${sayRun(run)}: law ${o.law}: ${o.bad}\n    ${o.log.join("\n    ")}\n    ${JSON.stringify(run)}`;
  };
  // (the search for a run of the model refuses what no run has)
  const sem = await semOf(mod, { now: ["Ack"], later: [], letter: 1 }, tmp), job: Ev = { by: "job", n: 1, sends: ["Ack"] }, dead: Ev = { by: "letter", n: 1, sends: [] };
  for (const [trace, want] of [[[job], true], [[dead], false], [[job, dead, dead], false], [[{ ...job, sends: ["Nack"] }], false]] as [Ev[], boolean][])
    if (modelHas(sem, { now: ["Ack"], later: [], letter: 1 }, trace) !== want) return `crossed: the search says that ${want ? "no" : "a"} run of the model has ${JSON.stringify(trace)}`;
  // (rule 9: a message is given up over an Ack of a later step that came too late, with the sends that are left. Over one of the step itself it is not: A11)
  for (const letter of [1, 3]) for (const late of [true, false]) {
    const shape = { now: late ? [] : ["Ack" as const], later: late ? ["Ack" as const] : [], letter }, step = (n: number): Ev[] => [{ by: "job", n, sends: late ? [] : ["Ack"] }, ...(late ? [{ by: "go" as const, sends: ["Ack"] }] : [])];
    if (modelHas(await semOf(mod, shape, tmp), shape, [...step(1), ...(letter > 1 ? step(1) : []), ...(letter > 2 ? step(1) : []), dead, ...step(2)]) !== late) return `crossed: the model ${late ? "has no run" : "has a run"} in which the message is given up over the Ack of ${late ? "a later step" : "its own step"}, dead_letter ${letter}`;
  }
  const shown = await shownPer(mod);
  if (shown) return shown;
  for (const { run } of CROSSED) { const w = await one(run); if (w) return w; }
  for (const run of stopped(LONG ? 2 : 1)) { const w = await one(run); if (w) return w; }
  for (const run of singles(LONG ? 2 : 1)) { const w = await one(run); if (w) return w; }
  let small = 0;
  for (const run of rooms(LONG ? 3 : 2)) { small++; const w = await one(run); if (w) return w; }
  // (and with a queue that is full in each run of the model the step waits: behind the last Nack one message is left, which the broker need not have taken)
  for (const now of [["Nack", "More"], ["Nack", "More", "More"]] as Run["shape"]["now"][]) {
    const full: Run = { shape: { now, later: [], letter: 1, queue: now.length }, host: "process", at: [[0, "slow"], [1, "report"], [1, "next"]] }, o = await crossRun(mod, full, tmp);
    if (proved(full.shape) || !o.log.some((x) => / deferred receipt/.test(x))) return `crossed, ${sayRun(full)}: a step with no room is taken: ${o.log.join("; ")}`;
  }
  if (small < 1_400) return `crossed: only ${small} runs have a queue that a step can fill`;
  let a = SEED;
  const rnd = () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  // (most of the time of a run goes into its program: without `--long` four runs share one)
  let of: Run["shape"] | undefined;
  for (let i = 0; i < (LONG ? 60_000 : 500); i++) { const run = draw(rnd, LONG || i % 4 === 0 ? undefined : of); of = run.shape; const w = await one(run); if (w) return `seed ${SEED}: ${w}`; }
  const never = MOVES.filter((m) => (seen.get(m) ?? 0) < 20);
  if (never.length || n.judged < n.runs / 10 || n.events < n.runs / 10 || n.told < n.runs / 10) return `crossed: of ${n.runs} runs ${n.judged} were compared with the model, ${n.events} had a dead letter and ${n.told} a word${never.length ? `, and hardly any had ${never.join(", ")}` : ""}`;
  console.log(`  crossed: ${n.runs} runs, ${n.judged} compared with the model, ${n.events} with a dead letter, ${n.told} with a word`);
  return null;
}

const DU = "runtime/durable/index.ts" as Mutation["file"], RU = "runtime/store/rule.ts" as Mutation["file"], IX = "runtime/index.ts" as Mutation["file"], HT = "runtime/http.ts" as Mutation["file"], BR = "runtime/broker.ts" as Mutation["file"];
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
  m("the peer's side takes off a message that nobody has", "=> (!waits.length ? cs : cs.filter(", "=> (waits.length >= 0 ? cs : cs.filter(", IX),
  m("the same, on a queue with no order", ": !has(c.f, x.m)))));", ": false))));", IX),
  m("a peer that broke its contract takes off what nobody has", "cutBy(after).filter((k) => co[k].d || handed(ids[k])) : []", "cutBy(after) : []", IX),
  m("a peer that broke its contract takes off nothing", "after.length && !again ? cutBy", "after.length < 0 ? cutBy", IX),
  m("an Ack that nobody has says that the broker is done with the message", '"Ack" && !x.g && this.handed(entity, its[n]))', '"Ack" && !x.g)', IX),
  m("a contract timeout leaves an Ack that nobody has on its way", "if (a && this.handed(entity, id)) saved(a).off = qk;", "if (a) saved(a).off = qk;", IX),
  m("an Ack that nobody has can be why the broker does not know a Nack", "(y.off !== undefined || this.handed(entity, x))", "true", IX),
  m("answer_in_time does not say that the Ack waits", "a.off === undefined && !this.handed(entity, y))", "false)", IX),
  m("the breach does not say that the Ack waits", 'c.co.some((x) => x.m === "Ack" && !x.g) ? " that anybody', 'c.co.some((x) => x.m === "" && !x.g) ? " that anybody', IX),
  m("each hand-off is made inside the settlement of the one before", "else if (on) on.more = {};", "else if (on) yield* this.publishSteps(x, p.qk);"),
  m("a publisher that something was thrown out of stays taken", "      if (p.cut) {\n", "      if (p.cut && p.unit.length < 0) {\n"),
  m("an answer that something was thrown out of does not mark the publisher", "if (!p.handing) { if (p.busy && p.token === token) p.cut = true; ", "if (!p.handing) { "),
  m("a hand-off that something was thrown out of does not mark the publisher", "          else { if (p.busy) p.cut = true; this.cutAnswer(x, p, p.token, e); }\n", ""),
  m("a hand-off is marked only until the transport was called", "if (s.given && p.got !== p.token) p.handing", "if (s.given) p.handing"),
  { ...m("a hand-off that something was thrown out of marks the publisher of the first round of its turn", "        const p = s.by;\n", "        const p = its;\n"), also: [["    // (one unit after the other in a loop: a transport", "    const its = this.pub(x, qk);\n    // (one unit after the other in a loop: a transport"]] },
  m("a hand-off cut before the transport is called waits for its answer", "      if (!s.given && !this.stopped && !m.quarantined) threw = true;\n", ""),
  m("an error between the window and what it tells keeps the window", "return [release, this.capture(x), waited]; } catch (e) { release(); throw e; }", "return [release, this.capture(x), waited]; } catch (e) { throw e; }"),
  m("a hand-off that made no connection counts as an attempt", 'end(gone ? null : "unsent")', "end(null)", HT),
  m("one that made no connection counts as a refusal", 'if (r === "unsent") { done("unsent"); return; }', 'if (r === "unsent") continue;', HT),
  m("one that may have been written counts as none", 'end(gone ? null : "unsent")', 'end("unsent")', HT),
  m("what a run before may have handed counts as handed to nobody", "(this.mem(x).unknown.has(h.key) || ", "("),
  m("a try that made no connection counts as one that may have reached the broker", "if (neverLeft(e)) flight.begun = had; else open = true;", "if (!neverLeft(e)) open = true;", HT),
  m("a try with no word counts as one that reached nobody", "if (neverLeft(e)) flight.begun = had; else open = true;", "flight.begun = had; if (!neverLeft(e)) open = true;", HT),
  m("the place of the broker is not kept on the port of a component per key", "att.arrival, r.outcome === \"received\" || r.outcome === \"replayed\", this.convOn(r.state, i, key)?.rd?.m,", "att.arrival, r.outcome === \"received\" || r.outcome === \"replayed\", this.sem.kind[i] === \"inst\" ? undefined : this.convOn(r.state, i, key)?.rd?.m,", IX),
  m("on the port of a component per key a step has the conversation of the key that its action names, which is none", 'this.sem.convIndex(s, i, this.sem.kind[i] === "inst" ? s.ik : key)]; }', "this.sem.convIndex(s, i, key)]; }", IX),
  m("the end of a message shows that the broker passed what comes after its last answer too", "(n < 0 ? [] : ids.slice(0, n + 1))", "(n < 0 ? [] : ids)", IX),
  m("the runtime takes a hand-off that sent nothing for an attempt", "p.unit = []; p.heard = undefined; } else p.counted", "p.heard = undefined; } else p.counted"),
];
/** In order, with no `dup`, what comes from the broker shows what it has passed, and in the runs here that is room enough: a step that waits is one too many. What is wrong, or null */
function waited(run: Run, o: { bad: string | null; kept: boolean; log: string[] }): string | null {
  return !o.bad && o.kept && run.shape.queue && !run.shape.loose && (run.shape.fault ?? "loss") === "loss" && o.log.some((x) => / deferred receipt/.test(x)) ? `a step waits for room that the broker has shown: ${o.log.join("; ")}` : null;
}
/** the faults that reviews found one by one, each with a run of the crossing that finds it: a mutant is judged by that run alone, and the runtime passes it */
const CROSSED: { mutation: Mutation; run: Run }[] = ([
  ["a message that waits behind another counts as handed", "this.handed = handedOf.get(opts) ?? (() => true);", "this.handed = () => true;", { shape: { now: ["Nack", "Ack"], later: [], letter: 2 }, host: "durable", at: [[0, "next"]] }],
  ["an Ack that nobody has ended the message", '"Ack" && !x.g && this.handed(entity, its[n]))', '"Ack" && !x.g)', { shape: { now: ["Nack", "Ack"], later: [], letter: 2 }, host: "durable", at: [[0, "next"]] }],
  ["an attempt that made no connection counts as one", "return !heads || (!!h && (this.mem(x)", "return !heads || !!h || (!!h && (this.mem(x)", { shape: { now: [], later: ["Ack"], letter: 2 }, host: "durable", named: true, at: [[1, "unsent"], [1, "op"]] }, DU],
  ["the Ack is said to be sent, after a stop that leaves it unknown", "whose Ack the component had made, and which may have taken that Ack, and", "whose Ack the component had sent, and", { shape: { now: [], later: ["Ack"], letter: 2 }, host: "durable", at: [[1, "unsent"], [2, "stop"], [2, "unsent"], [2, "ends"], [2, "next"], [2, "report"]] }],
  ["the broker is said to hold a later message", "while another message of the same key has not ended for the runtime.", "while it holds a later message of the same key.", { shape: { now: ["Ack"], later: [], letter: 2 }, host: "process", at: [[0, "slow"], [0, "nextFails"], [0, "next"]] }],
  ["the sends that a report after an Ack shows as missing take nothing off the loss", "      this.losesSends(inst, fresh, i, key, { id }, lost);\n      if (!this.tellLate(", "      this.tellHoles(inst, fresh, i, key, { id }, lost);\n      if (!this.tellLate(", { shape: { now: [], later: ["Ack"], letter: 2, fault: "loss" }, host: "process", at: [[1, "next"], [3, "ends"]] }],
  ["a loss is told as past the budget once it is used up", "if (this.spends(inst, fresh, i, key, of.d === undefined ? of.id : who, 1)) this.found(", "if (this.spends(inst, fresh, i, key, of.d === undefined ? of.id : who, 1) || this.holes(inst, i, 1, false)) this.found(", { shape: { now: ["Ack"], later: [], letter: 2, fault: "loss" }, host: "process", named: true, at: [[0, "expired"], [1, "next"]] }],
  ["with a dup and no order, a send that the port's dup explains no more is told to nobody", "const from = last - dup;", "const from = last - dup - 1;", { shape: { now: ["More"], later: ["Ack"], fault: "dup", loose: true }, host: "process", named: true, takes: true, at: [[2, "report"], [3, "nextFails"], [4, "again"]] }, BR],
  ["with a dup and no order, a send that the port's dup still explains is called lost", "const from = last - dup;", "const from = last - dup + 1;", { shape: { now: ["More"], later: ["Ack"], fault: "dup", loose: true }, host: "process", named: true, at: [[2, "report"], [3, "nextFails"]] }, BR],
  ["with a dup and no order, a send that was lost is told at the next one and again at the report", "[Math.max(a, from), b]", "[a, b]", { shape: { now: ["Nack"], later: [], letter: 4, fault: "dup", loose: true }, host: "process", named: true, at: [[1, "againFails"], [1, "again"], [2, "again"], [3, "report"]] }, BR],
  ["with a dup, no order and no dead_letter, the sends that are missing are not kept", "const x = d !== undefined && (arrival.is", "const x = d !== undefined && N !== undefined && (arrival.is", { shape: { now: ["More"], later: ["Ack"], fault: "dup", loose: true }, host: "process", named: true, takes: true, at: [[2, "report"], [3, "nextFails"], [4, "again"]] }],
  ["with a dup and no order the report tells no send that was lost, of a message that is held", "const n = kept?.d === undefined ? 0 : notCome(kept, N!);", "const n = kept?.d === undefined || this.sendsPass(i) ? 0 : notCome(kept, N!);", { shape: { now: ["Nack"], later: [], letter: 2, fault: "dup", loose: true }, host: "process", named: true, at: [[1, "againFails"], [1, "report"]] }],
  ["the same, of a message whose end the next one showed", "const n = was.inferred === 2 && reason === \"limit\" ? notCome(was, N!) : 0;", "const n = 0;", { shape: { now: ["Nack"], later: [], letter: 2, fault: "dup", loose: true }, host: "process", named: true, at: [[1, "next"]] }],
  ["the same, of a message whose Ack was not known", "was.how === \"presumed\" ? notCome(was, N!) : 0;", "was.how === \"presumed\" && !this.sendsPass(i) ? notCome(was, N!) : 0;", { shape: { now: [], later: ["Ack"], letter: 2, fault: "dup", loose: true }, host: "process", named: true, at: [[1, "ends"], [2, "report"]] }],
  ["a held message sent again is told only where the sends that made no step fit the loss", "(enq === undefined || kept!.enq === undefined)) this.note", "(enq === undefined || kept!.enq === undefined) && !this.holes(inst, i, Math.max(0, N - kept!.d!) + d! - 2, false)) this.note", { shape: { now: [], later: ["Ack", "Nack"], letter: 2 }, host: "process", at: [[1, "againFails"], [1, "ends"], [1, "slow"], [3, "op"], [3, "again"]] }],
  ["the same, for one whose Ack was not known", 'N !== undefined ? "maybe"', 'N !== undefined && !this.holes([...this.instances.values()].find((y) => y.broker === L)!, i, Math.max(0, N - x.d) + d - 1 - (x.d < d ? 1 : 0), false) ? "maybe"', { shape: { now: [], later: ["Ack", "Nack"], letter: 2 }, host: "process", at: [[1, "againFails"], [1, "ends"], [1, "slow"], [3, "op"]] }],
  ["a notice is told once", "    this.adds(fresh, this.textOf(kind, i, key, { id: of.id }, what));\n", "    const seen = ((this as { seen?: Set<string> }).seen ??= new Set<string>()), text = this.textOf(kind, i, key, { id: of.id }, what);\n    if (seen.has(text)) return;\n    seen.add(text);\n    this.adds(fresh, text);\n", { shape: { now: [], later: ["Nack"], letter: 1 }, host: "process", at: [[1, "report"], [1, "reportTwice"], [1, "opFails"]] }],
  ["a send after an Ack that may have been taken is no breach, by the count", "this.holes(inst, i, d - dead!.d - 1, false)) this.tell(", "this.holes(inst, i, d - dead!.d - 1, false) < 0) this.tell(", { shape: { now: ["Ack"], later: [], letter: 5 }, host: "process", at: [[0, "cut"], [2, "back"]] }],
  ["the same, for the message that is held", "this.holes(inst, i, d - kept!.d - 1, false)) this.tell(", "this.holes(inst, i, d - kept!.d - 1, false) < 0) this.tell(", { shape: { now: ["Ack", "Nack"], later: [], letter: 5 }, host: "process", at: [[0, "slow"], [2, "back"]] }],
  ["a breach that was told before says nothing", "      if (!own) this.adds(fresh, this.textOf(kind", "      if (!own && !of) this.adds(fresh, this.textOf(kind", { shape: { now: ["Nack"], later: [], letter: 2 }, host: "process", named: true, at: [[1, "purge"], [1, "opFails"], [1, "purge"]] }],
  ["what the broker sent or reported since says nothing of its room", "    if (past.size && ordered) return this.peerPast(", "    if (past.size < 0 && ordered) return this.peerPast(", { shape: { now: ["More", "Nack"], later: [], letter: 1, queue: 1 }, host: "process", at: [[1, "slow"], [2, "report"], [2, "next"]] }],
  ["a dead letter does not say that the last Nack was taken", "nack.length && nack.length < upto.length ? nack : upto", "nack.length < 0 ? nack : []", { shape: { now: ["More", "Nack"], later: [], letter: 1, queue: 1 }, host: "process", at: [[1, "slow"], [2, "report"], [2, "next"]] }],
  ["a delivery that comes again does not say that the queue was empty", 'if (is === "again") return upto;', 'if (is === "again") return [];', { shape: { now: ["More", "Nack"], later: [], letter: 2, queue: 1 }, host: "durable", at: [[0, "slow"], [1, "again"], [1, "next"], [1, "again"]] }],
  ["a message given up with no answer to it does not say that the queue was empty", "nack.length && nack.length < upto.length ? nack : upto", "nack", { shape: { now: ["More", "Nack"], later: [], letter: 2, fault: "loss", queue: 1 }, host: "process", at: [[0, "slow"], [1, "report"], [1, "next"]] }],
  ["the store does not keep what the broker has passed", "...(l.past.size ? { past: [...l.past] } : {}), ", "", { shape: { now: ["More", "Nack"], later: [], letter: 1, queue: 1 }, host: "durable", at: [[1, "slow"], [2, "report"], [2, "stop"], [2, "next"]] }, BR],
  ["out of order a step with no room is refused", "if (!this.redelivers(j)) return false;", "if (!this.redelivers(j) || this.sem) return false;", { shape: { now: ["Ack"], later: ["Ack"], loose: true, queue: 1 }, host: "process", at: [[1, "slow"], [2, "next"]] }],
  ["a dead letter that was inferred is not told where the step threw", 'if (ended) this.note(fresh, "dead_letter_inferred"', 'if (ended && !how) this.note(fresh, "dead_letter_inferred"', { shape: { now: ["Nack"], later: [], letter: 1, fault: "loss" }, host: "process", at: [[1, "nextFails"]] }],
] as [string, string, string, Run, Mutation["file"]?][]).map(([name, from, to, run, file = IX]) => ({ mutation: m(`crossed: ${name}`, from, to, file), run }));
/** the steps that wait for room at a broker, one for each kind: judged by test/broker-room.ts alone */
/** (rule O holds these too: an error of the runtime itself that cuts the end of the window leaves the instance owed, by the one mark at the end of an entry or by the one of a transport's answer, and the next entry asks for its timers) */
const UNOWED: Mutation["also"] = [["(frame.torn || [e, ...frame.kept].some((k) => ownError(causeOf(k))))", "frame.torn"], ["    if (ownError(e) && !this.owing(x)) this.owe(x);\n", ""]];
const FULL = "this.mayHaveRoom(inst, r.attempted!, peer, passed)", ROOM: Mutation[] = ([
  ["a message of another port is refused", FULL, `(act.type !== "deliver" || !!att?.arrival) && ${FULL}`],
  ["a reply to the component is refused", FULL, `(act.type !== "deliver" || this.sem.ports[i].provided) && ${FULL}`],
  ["a request is refused", FULL, `!att?.request && ${FULL}`],
  ["a unit is refused", FULL, `!inst.unit && ${FULL}`],
  ["a timer is refused", FULL, `(act.type !== "timer" || act.key !== undefined) && ${FULL}`],
  ["the timer of an entry is refused", FULL, `(act.type !== "timer" || act.key === undefined) && ${FULL}`],
  ["a contract timeout is refused", FULL, `act.type !== "timeout" && ${FULL}`],
  ["a delivery of another broker is refused", FULL, `(!att?.arrival || r.attempted!.port === this.sem.ports[i].name) && ${FULL}`],
  ["the port of the last event is taken for the one with no room", FULL, FULL.replace("r.attempted!", "r.events.at(-1) ?? r.attempted!")],
  ["a step with no room waits where nothing is on its way", "? now.cut.length : 0) - passed(j, k) > 0;", "? now.cut.length : 0) - passed(j, k) >= 0;"],
  ["out of order, what a log's message shows takes room till it settles", "const past = owed && !marked && !ordered ?", "const past = !this.sem ?"],
  ["out of order, an answer that settles leaves the others counted as passed", "{ this.leaves(inst, j, qk, q, ids, ids[x]); q.splice", "{ q.splice"],
  ["out of order, all that is on its way counts as passed", "Math.max(0, its.length - times(c.f, m))", "(c.f, its.length)"],
  ["a client that gives up a message which waited for room has not sent it", "if (m && !att?.arrival) this.turnAway(", "if (m && !this.sem) this.turnAway("],
  ["a timer that waits is asked for by no settlement", "its(fresh); if (this.brokered) this.askAgain(entity, hold);", "its(fresh);"],
  ["a timer that waits is asked for at once", "if (name !== null) this.toWaiting(entity, [name]);", "if (name !== null) { this.toWaiting(entity, [name]); this.askAgain(entity, hold); }"],
  ["a timer that waits is forgotten where the operator's settlement is not kept", "try { failed = release(); } finally { this.inner.toWaiting(x, waited); }", "failed = release();", DU],
  ["a timer that waits is forgotten where an error cuts the settlement", "try { release(); } finally { this.inner.toWaiting(x, waited); }", "release();", DU],
  ["a timer that waits is forgotten where a unit is refused whole", "try { failed = release(); ended = true; } finally { if (!ended || !committed || thrown !== undefined || refused(answer)) this.inner.toWaiting(x, waited); }", "failed = release(); ended = true;", DU],
  ["a timer that waits is forgotten where the host's schedule throws", "    if (this.stillWaits(t)) return;\n", ""],
  ["a timer that waits is forgotten where the host's schedule throws at a step, stored", "this.inner.hand(s.t, !!s.waited,", "this.inner.hand(s.t, false,", DU],
  ["a timer that waits is forgotten where the host's schedule throws at a step", "waited: waits.has(name) && name !== fired }", "waited: false }"],
  ["a timer that waits is forgotten where the adapter of the durable runtime keeps the error of schedule", "runtime.notTaken(t); throw e;", "throw e;", HT],
  ["a timer that the host has is asked for by the next settlement too", "had = !!w?.delete(this.nameOf(t));", "had = !!w?.has(this.nameOf(t));"],
  ["a timer that waits is forgotten where the step that asked for it is cut", "      if (!ended) this.toWaiting(entity, waits.filter((name) => !hold.handed?.has(name)));\n", ""],
  ["a timer that the host took is asked for again where another one was refused", "waits.filter((name) => !hold.handed?.has(name))", "waits"],
  ["a timer that waits is forgotten where the end of the window of a settlement throws, but for rule O", "try { release(); } finally { this.inner.toWaiting(x, waited); }", "release(); this.inner.toWaiting(x, waited);", DU, UNOWED],
  ["a timer that waits is forgotten where the end of the window of the operator's settlement throws, but for rule O", "try { failed = release(); } finally { this.inner.toWaiting(x, waited); }", "failed = release(); this.inner.toWaiting(x, waited);", DU, UNOWED],
  ["a timer that waits is forgotten where the end of the window of a step that is not kept throws", "try { failed = release(); ended = true; } finally { if (!ended ||", "failed = release(); ended = true; { if (!ended ||", DU],
  ["a timer that waits is forgotten where the end of the window of a step that is kept throws, but for rule O", "finally { if (!ended || !committed ||", "finally { if (!committed ||", DU, UNOWED],
  ["a timer that waits is asked for by no other step", " && !waits.has(name)) continue;", ") continue;"],
  ["out of order the first of two answers is taken for the one that the broker took", "    if (!this.inOrder(i)) return [];\n    const L", "    const L"],
  ["the client of a port with reads is not told to come again", 'd.outcome === "deferred" ? { "retry-after": "1" }', 'd.outcome === "deferred" ? {}', "runtime/http-frontend.ts" as Mutation["file"]],
  ["a client is not told to come again", '? String(Math.floor((d.retryIn ?? 0) / 1000)) : "1" };', '? String(Math.floor((d.retryIn ?? 0) / 1000)) : "" };', HT],
] as [string, string, string, Mutation["file"]?, Mutation["also"]?][]).map(([name, from, to, file = IX, also]) => ({ ...m(`room: ${name}`, from, to, file), ...(also ? { also } : {}) }));
/** judged by test/broker-torn.ts alone */
const TORN: Mutation[] = [
  m("torn: an error between the window of an entry and its end leaves the instance locked", "const waited = this.inner.waiting(x), release = this.enter(x);", "const release = this.enter(x), waited = this.inner.waiting(x);"),
  m("torn: an error before the release leaves the instance locked", "      try { release(); } finally {", "      this.inner.waiting(x);\n      try { release(); } finally {"),
  m("torn: the same, in process and stored, for the hold of an instance", "    // (what an entry on another entity writes,", "    this.waiting(entity);\n    // (what an entry on another entity writes,", IX),
];
/** judged by its part for a runtime without a store, `stepTorn`, on the entries whose name has `on` */
const UN = "runtime/undo.ts" as Mutation["file"];
const ALONE: (Mutation & { on: string })[] = ([
  ["a step that is cut is not undone", "    undo(hold.undo);\n", "", "per key: a first"],
  ["a step is undone once the host has something of it", "    this.handsOver(hold);\n    // the step is done", "    // the step is done", "per key: a second"],
  ["a report is undone once the host has something of it", "    this.handsOver(hold);\n    if (of) hold.ended = ", "    if (of) hold.ended = ", "asks for a timer again"],
  ["the ids of a step that is undone are not given again", "    if (hold.seq !== undefined) this.seq = Math.max(hold.seq, this.given);\n", "", "a second request"],
  ["an undone step gives back an id that a step of another instance has", "Math.max(hold.seq, this.given)", "hold.seq", "left"],
  ["what a done step takes away stays in memory", "    hold.undo.log.length = 0;\n", "", "left"],
  ["the highest generation let go by a step that is undone is kept", "exch: [...exch], gen, genTop, due,", "exch: [...exch], gen, due,", "a contract timeout"],
  ["the number of the newest id seen outlives the step that gave it", "  for (const seen of inst.seen) tops.delete(seen);\n", "", "a message on a dedup"],
  ["the ledger of a broker is not put back", "  if (ledger) back(", "  if (false) back(", "per key: a second"],
  ["the copies of the maps are not put in their place", "inst.seen = was.seen.map(asWas)", "inst.seen = was.seen", "ids kept are full"],
  ["what a step takes off its queue is taken off the list itself", "const ids = [...inst.inflight.get(peer.qk) ?? []];", "const ids = inst.inflight.get(peer.qk) ?? [];", "shows the receipt"],
  ["the same, for a settlement", "      const ids = [...had];\n", "      const ids = had;\n", "of message 2"],
  ["what an entry writes to the state that it does not replace stays", "  inst.state = { ...state, ", "  if (!state) inst.state = { ...(state as State), ", "walk"],
  ["the same, for its conversations", "...(state.cv ? { cv: [...state.cv] } : {}), ", "", "walk"],
  ["the same, for its records", "...(state.dd ? { dd: [...state.dd] } : {})", "", "walk"],
  ["the exchange that a step opened stays", "exch: [...exch]", "exch", "walk"],
  ["the records that a step drops stay named", "...(dropped ? [dropped] : []), ", "", "walk"],
  ["a key that an undone step took counts as used", ", taken: undefined }", " }", "walk"],
  ["a request that a date refused is told again after the step is undone", "  else if (end?.length) inst.rr = { ...noExchanges(), end };\n", "", "walk"],
  ["the breach of a refusal that is undone is told twice", "        this.unmade(fresh);\n", "", "walk"],
  ["the dead letter that a delivery showed is told by nothing where its step is cut", "        hold.alone?.();\n", "", "shows a dead letter"],
  ["the messages of a step are not handed over where all that asks for its timers is cut", "    try { this.arms(entity, inst, armed, met); } catch (e) { (hold.own ??= []).push({ hook: \"the runtime\", args: [], e }); }\n", "    this.arms(entity, inst, armed, met);\n", "per key: a first"],
  ["the timers of a step are asked for by nobody where all that asks for them is cut", "[...(inst.unasked ?? []), ...asks.map((x) => x.name)]", "[...(inst.unasked ?? [])]", "per key: a first"],
  ["a timer is asked for by nobody where the call that gives it to the host is cut", "      try { this.hand(t, waited, () => { inst.unasked!.delete(name); this", "      inst.unasked!.delete(name);\n      try { this.hand(t, waited, () => { this", "per key: a first"],
  ["an entry has too little of the stack for the undo, which the engine compiles then", "new Array<number>(8192)", "new Array<number>(2048)", "stack", UN],
  ["an entry on another instance ends the log of the step that it came in", "      logsTo(log);\n", "", "beside"],
  ["a timer that a cut left with nobody to ask for it is not asked for by the next step", "name !== fired && !inst.unasked?.has(name) && ", "name !== fired && ", "per key: a first"],
  ["a timer of serveHttp whose step was cut before it wrote anything never fires again", "hold.undo ? hold.half || ownError(e) :", "hold.undo ? hold.half :", "due"],
  ["a timer of serveHttp that was cut before its step began never fires again", " : !hold.begun && !hold.done && ownError(e)) hold.cut", " : false) hold.cut", "due"],
  ["a timer of serveHttp is fired again after an error of the host", "isA(e, RangeError) && !threw.has(e);", "isA(e, RangeError);", "due", "runtime/hooks.ts"],
  ["a breach that a cut left without its mark is told again", "catch (e) { fresh.length = n; ids.length = k; throw e; }", "catch (e) { throw e; }", "told"],
  ["a breach of a refused request that a cut left without its identity is told again", "catch (e) { fresh.length = n; ids.length = k;", "catch (e) { if (mark) fresh.length = n; ids.length = k;", "told"],
  ["a line whose text cannot be made is lost", "try { return make(); } catch { return or; }", "void or; return make();", "settle", "runtime/hooks.ts"],
  ["a breach is told by nobody where the call to onBreach is cut", "(work || (hook?.hook === \"onBreach\" && ownError(hook.e)))", "work", "told"],
  ["a breach that is marked before it is found is never told", "try { fresh.push(text); ids.push(identity); mark?.(); }", "try { mark?.(); fresh.push(text); ids.push(identity); }", "told"],
  ["each error of the runtime at a timer of serveHttp is told", "if ((comes || ownError(e)) && !tellsCut(opts, t, e)) return;", "", "due", HT],
  ["a timer of serveDurable that an error of the runtime cut is lost", "=== marks) this.owe(x);", "=== marks) void x;", "owed", "runtime/durable/index.ts"],
  ["what a step owes is lost where an error of the runtime cut it after its commit", "    if (this.frame) this.frame.due = true;\n", "", "owed", "runtime/durable/index.ts"],
  ["an answer that is cut once its publisher is let go leaves its unit to nobody", "|| !p.busy && p.asked === token) return;", "|| !p.busy) return;", "waits", "runtime/durable/index.ts"],
  ["the same, of a hand-off that made no connection", "if (!p.handing) { if (p.busy &&", "if (!p.handing && (p.busy || how !== \"unsent\")) { if (p.busy &&", "waits", "runtime/durable/index.ts"],
  ["the same, of one whose outcome is unknown", "if (!p.handing) { if (p.busy &&", "if (!p.handing && (p.busy || how !== \"unknown\")) { if (p.busy &&", "waits", "runtime/durable/index.ts"],
  ["the same, of one that its receiver deferred", "if (!p.handing) { if (p.busy &&", "if (!p.handing && (p.busy || how !== \"deferred\")) { if (p.busy &&", "waits", "runtime/durable/index.ts"],
  ["the same, of a refusal after an attempt that may have arrived", "if (!p.handing) { if (p.busy &&", "if (!p.handing && (p.busy || how !== \"lost\")) { if (p.busy &&", "waits", "runtime/durable/index.ts"],
  ["a unit that the transport has, and a step that is cut then, has it handed again beside that attempt", "          if (s.given && p.got !== p.token) p.handing = false;\n          else { if (p.busy) p.cut = true; this.cutAnswer(x, p, p.token, e); }\n", "          { if (p.busy) p.cut = true; this.cutAnswer(x, p, p.token, e); }\n", "answers", "runtime/durable/index.ts"],
  ["the answer to an attempt whose step was cut after its hand-off is not heard", "          if (s.given && p.got !== p.token) p.handing = false;\n", "          if (s.given && p.got !== p.token) void p;\n", "answers", "runtime/durable/index.ts"],
  ["an answer that was cut before it was kept, and whose transport kept the error, is waited for", "(threw || p.got === token ? \"unknown\"", "(threw ? \"unknown\"", "answers", "runtime/durable/index.ts"],
  ["the same, where the store cannot be read after the hand-off", "open() && (p.got === token || threw)", "open() && (p.answer !== undefined || threw)", "answers", "runtime/durable/index.ts"],
  ["an answer that waited for the window is left where its entry was cut", " || !this.holding(x) && !!this.waiting.get(x)?.length) &&", ") &&", "answers", "runtime/durable/index.ts"],
  ["a publisher is marked after what its answer owes, which a second error may cut", "if (!p.handing) { if (p.busy && p.token === token) p.cut = true; this.cutAnswer(x, p, token, e); }", "if (!p.handing) { this.cutAnswer(x, p, token, e); if (p.busy && p.token === token) p.cut = true; }", "answers", "runtime/durable/index.ts"],
  ["the same, of an answer within the hand-off", "          else { if (p.busy) p.cut = true; this.cutAnswer(x, p, p.token, e); }\n", "          else { this.cutAnswer(x, p, p.token, e); if (p.busy) p.cut = true; }\n", "answers", "runtime/durable/index.ts"],
  ["the same, of an answer that waited for the window", "if (p.busy && p.token === token) p.cut = true; this.cutAnswer(x, p, token, e); this.keep(", "this.cutAnswer(x, p, token, e); if (p.busy && p.token === token) p.cut = true; this.keep(", "answers", "runtime/durable/index.ts"],
  ["an answer that waited for the window, and was cut then, is left", "catch (e) { if (p.busy && p.token === token) p.cut = true; this.cutAnswer(x, p, token, e); this.keep(errs, e); }", "catch (e) { this.keep(errs, e); }", "answers", "runtime/durable/index.ts"],
  ["a unit that the host was asked to hand again is owed too", "    this.opts.onUnknown?.(x, h);\n    p.asked = token;\n", "    this.opts.onUnknown?.(x, h);\n", "waits", "runtime/durable/index.ts"],
  ["a unit that its receiver deferred, and the host was told so, is owed too", "        p.asked = token;\n      }\n", "      }\n", "waits", "runtime/durable/index.ts"],
  ["the tries of a hand-off begin before all else is done", "    sending.add(run);\n    begins = true;\n", "    begins = true;\n    sending.add(run);\n", "waits", HT],
  ["a wake is planned before it is kept", "    wakes.add(its);\n    part(ms);\n", "    part(ms);\n    wakes.add(its);\n", "waits", HT],
  ["an instance whose wake could not be planned is woken no more", "    wake(entity, retryDelay, () => { again.delete(entity); });\n    again.add(entity);", "    again.add(entity);\n    wake(entity, retryDelay, () => { again.delete(entity); });", "waits", HT],
  ["an error of the runtime as the next try is asked for is not looked for, where the host cut the settlement before", "catch (o) { this.cutAnswer(x, p, token, o); this.keep(errs, o); }", "catch (o) { this.keep(errs, o); }", "answers", "runtime/durable/index.ts"],
  ["such an error lets go a unit that its transport holds", "    if (ownError(e) && !this.owing(x)) this.owe(x);\n", "    if (ownError(e)) p.hold = undefined;\n    if (ownError(e) && !this.owing(x)) this.owe(x);\n", "answers", "runtime/durable/index.ts"],
  ["a unit whose next try is not planned is held for ever", "      release();\n      throw e;\n", "      throw e;\n", "waits", HT],
  ["a timer of serveDurable is owed twice for one error", " && (this.mems.get(x)?.marks ?? 0) === marks) this.owe(x)", ") this.owe(x)", "owed", "runtime/durable/index.ts"],
  ["a timer of serveDurable that was cut before its entry had begun is lost", "&& !runtime.owing(entity)) runtime.owe(entity); };", "&& !runtime.owing(entity)) void entity; };", "owed", HT],
  ["an error of the host at a timer of serveDurable is the runtime's", "isA(e, RangeError) && !threw.has(e);", "isA(e, RangeError);", "owed", "runtime/hooks.ts"],
  ["an error in the runtime's own function among the options is the host's", "if (!layers.has(host) && typeof e", "if (typeof e", "owed", "runtime/hooks.ts"],
  ["an instance that an earlier version left with a message in no entry takes no step again", "for (const id of ids) if (!has.has(id)) strays.set(id, q);", "void ids;", "stray", "runtime/durable/index.ts"],
  ["an instance with a message in no entry may have others", "if (lost !== undefined) throw", "if (lost !== undefined && !strays.size) throw", "stray", "runtime/durable/index.ts"],
  ["a commit looks through all its messages for each queue", "its = fresh.get(q);", "its = new Set(sent.filter((s) => this.innerQueue(s) === q).map((s) => s.ref ?? s.id));", "stray", "runtime/durable/index.ts"],
  ["a message in no entry is told at each commit", "(m.strays ??= new Set()).add(id);", "m.strays ??= new Set();", "stray", "runtime/durable/index.ts"],
  ["a breach whose report an error of the runtime cut is kept as told", "hold.untold = own;", "hold.untold = false;", "stray"],
  ["a breach of a step that is taken is told twice where the report of its identity is cut", "args: [entity], e }); hold.untold ||= ownError(e); }", "args: [entity], e }); }", "stray"],
  ["a breach that is found once is never told where the call of its report is cut, the step not having thrown", "met.push(m); hook ??= m; hold.untold ||= ownError(e); }", "met.push(m); hook ??= m; }", "stray"],
  ["an error of the runtime that cuts an entry outside the writing of its step leaves nothing owed", "(frame.torn || [e, ...frame.kept].some((k) => ownError(causeOf(k))))", "frame.torn", "stray", "runtime/durable/index.ts"],
  ["an error of the runtime that is not of the stack, as it writes a step, leaves nothing owed", "if (this.inner.cutByClock(x, c) && !isA(c, ClockWentBack) && this.owedOf(c) === undefined) this.frame!.torn = true;", "", "stray", "runtime/durable/index.ts"],
  ["a message in no entry that fills its queue is settled by nobody", "strays.get(id);\n    if (on === undefined) return undefined;", "strays.get(id);\n    if (on === undefined || on) return undefined;", "stray", "runtime/durable/index.ts"],
  ["the operator's command on a message in no entry is refused once the host wakes the instance in it", "if (this.holding(x) || pubs.get(p.qk) !== p) return;", "if (pubs.get(p.qk) !== p) return;", "stray", "runtime/durable/index.ts"],
  ["a message in no entry is settled as taken", "if (stray && as === \"taken\") throw", "if (stray && !as) throw", "stray", "runtime/durable/index.ts"],
  ["an error of the host that comes again with one of the engine is told each time", "if ((comes || ownError(e)) && !tellsCut", "if (ownError(e) && !tellsCut", "stray", HT],
  ["a breach whose telling an error of the runtime cuts is never told", "if (ownError(e)) m.reported.delete(b.id); throw e;", "throw e;", "stray", "runtime/durable/index.ts"],
  ["a breach is lost where the undoing of its step is cut", "hold.untold = !hold.done;", "", "stray"],
  ["a hand-off that ends after the operator settled its unit forgets what the next one threw", " && threw.get(queueOf(h))?.unit === h.unit) threw.delete", ") threw.delete", "stray", HT],
  ["an error of a hook that comes again with one of the engine is told each time", "hooks(comes);", "hooks();", "stray", HT],
  ["each try of a hand-off that throws is told", "if (tellsNth(threw.get(q)!.n, e)) failed(e);", "failed(e);", "stray", HT],
  ["the whole text of an error is kept to count it by", "text.length > 64 ? createHash(\"sha256\").update(text).digest(\"base64\") : text", "text", "stray", HT],
  ["errors that begin alike are counted as one", "text.length > 64 ? createHash(\"sha256\").update(text).digest(\"base64\") : text", "text.slice(0, 64)", "stray", HT],
  ["what a step had written when it threw is committed", "const whole = (unit && !still) || half || untold;", "const whole = (unit && !still) || untold;", "owed", "runtime/durable/index.ts"],
  ["a step whose messages are not in the outbox is committed", "if (lost !== undefined) throw", "if (lost !== undefined && !ids.length) throw", "owed", "runtime/durable/index.ts"],
  ["a commit is known once more than one thing is written of it", "    if (res === \"ok\") m.expect = c; // (first: were it cut before this, the check after it would take the commit for a stranger's)\n    if (part) this.ofStore(x, () => this.reader!.after(x, res, part, did));\n    if (res === \"full\") throw noRoom();\n    if (res === \"ok\") {\n      if (inst) m.none = false;\n      this.unsure.delete(x);\n", "    if (part) this.ofStore(x, () => this.reader!.after(x, res, part, did));\n    if (res === \"full\") throw noRoom();\n    if (res === \"ok\") {\n      this.unsure.delete(x);\n      m.expect = c;\n      if (inst) m.none = false;\n", "owed", "runtime/durable/index.ts"],
  ["an answer that was cut before its entry had begun leaves its unit in flight", "    if (ownError(e) && !this.owing(x)) this.owe(x);\n", "", "owed", "runtime/durable/index.ts"],
  ["a try of a hand-off that an error cuts leaves its unit in flight", "      if (!closed) done(\"unknown\");\n    }).finally(", "    }).finally(", "owed", HT],
  ["an error as a request to a peer connects is heard by nobody", "try { on = !closed && h.live(); } catch { req.destroy(); end(\"unsent\"); return; }", "on = !closed && h.live();", "owed", HT],
  ["an error of a request to a peer that is not made whole is heard by nobody", "    req.on(\"error\", () => end(gone ? null : \"unsent\"));\n", "    setTimeout(() => { req.on(\"error\", () => end(gone ? null : \"unsent\")); }, 0);\n", "owed", HT],
  ["another error at a timer that was cut is told nowhere", "text = plain(say(e)), key = ", "text = String(!e), key = ", "owed", HT],
  ["an entry whose end is cut keeps the instance", "      hold.over = true;\n", "", "owed"],
  ["a window whose release is cut keeps the instance", "      own.over = true;\n", "", "owed", "runtime/durable/index.ts"],
  ["each error of the runtime at a timer of serveDurable is told", "if ((comes || ownError(e)) && !tellsCut(opts, t, e)) return;", "", "owed", HT],
  ["a settlement of serveHttp that was cut is not made again", "const cut = [e, causeOf(e)].some((x) => runtime.cutByClock(o.entity, x));", "const cut = false as boolean;", "http", HT],
  ["an error of a settlement of serveHttp is a promise that nobody catches", "if (ends) break;", "if (ends) throw e;", "settle", HT],
  ["a settlement of serveHttp that was cut twice is not made again", "if (ends) break;", "if (ends || cuts > 1) break;", "settle", HT],
  ["a StepError of the host that cuts a settlement is taken for an error after it", "[e, causeOf(e)].some(", "[causeOf(e)].some(", "settle", HT],
  ["a StepError of the host that cuts the step of a timer is taken for the step's", "if (isA(e, StepError) && !runtime.cutByClock(t.entity, e)) {", "if (isA(e, StepError)) {", "http", HT],
  ["a message of serveHttp that a state put back has in flight is dropped after its settlement threw", "          const its = settledBy(flight);\n          notAgain(flight);\n", "          notAgain(flight);\n          const its = settledBy(flight);\n", "settle", HT],
  ["what the host settles before the second settlement is told as lost", "          flights.set(own, flight);\n", "          if (cuts > 1) flights.set(own, flight);\n", "settle", HT],
  ["a line that cannot be written ends what it is about", "try { console.error(made(make, `viz runtime: ${UNWRITTEN}`)); } catch { /* there is nowhere to tell it */ }", "console.error(made(make, UNWRITTEN));", "settle", "runtime/hooks.ts"],
  ["a line that cannot be made ends what it is about", "{ toStderr(() => plain(make())); }", "{ const text = plain(make()); toStderr(() => text); }", "settle", "runtime/hooks.ts"],
  ["what the host settles as it is told of the settlement is told as lost", "          flights.set(own, flight);\n          unmade", "          if (!(ends || cuts % TELL_EVERY === 2)) flights.set(own, flight);\n          unmade", "settle", HT],
  ["the first turn after a settlement that was cut is told as a wait behind another message", "          unmadeSettles.set(", "          if (cuts > 1) unmadeSettles.set(", "settle", HT],
  ["the breaches of a StepError of the host are in no line", "threw ${written(e)}", "threw ${say(e)}", "settle", HT],
  ["each settlement of serveHttp that throws is told", "cuts % TELL_EVERY === 2", "cuts > 1", "settle", HT],
  ["one that goes on for long is told once", "cuts % TELL_EVERY === 2", "cuts === 2", "settle", HT],
  ["a settlement of serveHttp that was cut is made again with no pause", " : pauses.of(pause));", " : aTurn());", "settle", HT],
  ["the host is told of a message of serveHttp that it settled itself", "          if (its) return;\n", "", "settle", HT],
  ["a lost message whose settlement is not made is a breach at each try", "/^AL\\||^A6\\|", "/^A6\\|", "settle"],
  ["the host is not told that a settlement of serveHttp threw", "TELL_EVERY === 2) line(", "TELL_EVERY === 2) String(", "settle", HT],
  ["a settlement of serveHttp that found too little of the stack is not made again", "if (ownError(e)) this.cuts.set(entity, { e }); throw e;", "throw e;", "stack"],
  ["a message is not handed over where what the adapter asks of it is cut", "      try { if (this.left && !inst.inflight.get(queues[x])?.includes(o.ref ?? o.id)) offEarly.add(o); } catch (e) { (hold.own ??= []).push({ hook: \"the runtime\", args: [], e }); }\n", "      if (this.left && !inst.inflight.get(queues[x])?.includes(o.ref ?? o.id)) offEarly.add(o);\n", "http"],
  ["of two errors of the runtime in one hand-over, the later one alone is told", "offEarly.add(o); } catch (e) { (hold.own ??= []).push({ hook: \"the runtime\", args: [], e });", "offEarly.add(o); } catch (e) { (hold.own = [] as Met[]).push({ hook: \"the runtime\", args: [], e });", "http"],
  ["a timer of serveHttp whose step was cut never fires again", "ownError(e)) hold.cut = { e };\n", "ownError(e)) void e;\n", "http"],
  ["a key that a step wrote again keeps its value", 'how: this.has(k) ? "set" : "new"', 'how: "new"', "per key: a second", UN],
  ["the oldest id comes back as the newest", "x.m.was = new Map([[x.k, x.v], ...at]);", "at.set(x.k, x.v);", "ids kept are full", UN],
  ["what a step writes to a record of the instance stays", "if (open) open.push({ o: x", "if (!open) (open as unknown as Log).push({ o: x", "", UN],
  ["a field that a step added to a record stays", "for (const f of Object.keys(x.o)) delete x.o[f]; ", "", "", UN],
  ["the writes are taken back from the first one on", "for (let n = log.length - 1; n >= 0; n--) {", "for (let n = 0; n < log.length; n++) {", "", UN],
  ["a key that goes from the middle comes back at the end", "else { open.push({ m, k, v, how: \"gone\", keys: [...this.keys()] });", "else { open.push({ m, k, v, how: \"set\" });", "at rest between", UN],
  ["the value of a key that went from the middle is not kept", "k === x.k ? x.v : at.get(k)", "at.get(k)", "at rest between", UN],
  ["a place of the ledger writes to a record that nothing kept", "        if (kept.on === a.d) { saved(kept); delete", "        if (kept.on === a.d) { delete", "source"],
  ["a place takes a loss off the budget, and does not look whether it is past it", "if (!this.spends(inst, fresh, i, key, acks[0]?.[0] ?? id, 1)) return false;", "this.spends(inst, fresh, i, key, acks[0]?.[0] ?? id, 1);", "source"],
  ["a place tells of sends that were lost, and counts them nowhere", "        this.losesSends(inst, fresh, i, key, { id }, n);\n        delete saved(was).inferred;", "        this.tellHoles(inst, fresh, i, key, { id }, n);\n        delete saved(was).inferred;", "source"],
] as [string, string, string, string, Mutation["file"]?][]).map(([name, from, to, on, file = IX]) => ({ ...m(`torn alone: ${name}`, from, to, file), on }));
{
  const spent = "    this.spends(inst, fresh, i, this.keyIn(inst.state, i, qk) ?? undefined, name.id, a.holes);\n", past = "    if (a.past) this.nowPast(L, qk, a.past);\n";
  ALONE.push({ ...m("torn alone: the sends before a delivery are taken off the budget after what it shows besides", `${spent}    // (L3: it took`, "    // (L3: it took", IX), also: [[past, `${past}${spent}`, IX]], on: "source" });
}
// each place where a step writes to a record of the instance, and each map that the instance holds, without what keeps the value from before
{
  const text = fs.readFileSync(path.join(SRC, IX), "utf8").replace(/\r\n/g, "\n"), parts = text.split("saved("), held = /for \(const m of (\[.*\])\) heldMap/.exec(text)![1];
  for (let k = 1; k < parts.length; k++) {
    const before = parts[k - 1].slice(-60);
    let n = 60;
    while (text.split(`${before}saved(${parts[k].slice(0, n)}`).length !== 2) n += 20;
    ALONE.push({ ...m(`torn alone: what a step writes to a record stays, place ${k}`, `${before}saved(${parts[k].slice(0, n)}`, `${before}(${parts[k].slice(0, n)}`, IX), on: "walk" });
  }
  for (const f of held.match(/(?:\.\.\.seen|\b(?:L|rr)\.\w+|\b(?:inflight|gen|due|peer|replies)\b)(?=[,\]])/g)!) ALONE.push({ ...m(`torn alone: what a step writes to a map stays, ${f}`, `of ${held}) heldMap`, `of ${held.replace(f, f.startsWith("...") ? "...[]" : "new Map()")}) heldMap`, IX), on: "walk" });
}
/** `serveDurable` with a call as each function of its own begins, at which `waitTorn` cuts it: they are no methods, and nothing else reaches them */
const CUTS = (() => {
  const text = fs.readFileSync(path.join(SRC, HT), "utf8").replace(/\r\n/g, "\n"), from = text.indexOf("export async function serveDurable(");
  return [...text.slice(from).matchAll(/^ {2,8}const (\w+) = \([^\n]*\)(?:: [^=\n]+)? => \{\n/gm)].map(({ 0: { length }, 1: name, index }): [string, string, Mutation["file"]] => {
    const head = from + index!, body = head + length;
    let end = body;
    while (text.split(text.slice(head, end)).length !== 2) end++;
    return [text.slice(head, end), `${text.slice(head, body)}(globalThis as any).vizCut?.("${name}");\n${text.slice(body, end)}`, HT];
  });
})();
if (!CUTS.some(([head]) => head.includes("const wait = "))) throw new Error("the functions of serveDurable are not found");
ALONE.push({ ...m("torn alone: a unit is held before what lets it go is there", "wait(h, retryDelay, () => h.hold(true));", "{ const go = h.hold(true); wait(h, retryDelay, () => go); }", HT), also: CUTS, on: "waits" });
/** `waitTorn` on a build that has those calls */
const cutInside = async (): Promise<string | null> => {
  let found: string | null = "no run";
  const [[from, to], ...also] = CUTS;
  await eachMutant([{ ...m("none, with a place to cut in each function of the adapter", from, to, HT), also }], async (_x, _c, get) => { const { bad, runs } = await waitTorn({ D: await get("runtime/durable/index.ts"), S: await get("runtime/store/index.ts"), R: await get("runtime/index.ts"), H: await get("runtime/http-store.ts") } as Mod, tmp); checks += runs; found = bad; }, false, false);
  return found;
};
const EVERY = [...MUTATIONS, ...CROSSED.map((x) => x.mutation), ...ROOM, ...TORN, ...ALONE];
if (SHARD !== null && (ONLY || LONG)) throw new Error("--shard takes a part of the test or of all the mutations, with no name and no --long");
// (a part that is none is refused with either)
const mine = SHARD === null ? EVERY.filter((x) => !ONLY || x.name.includes(ONLY)) : partOf(EVERY, SHARD).list, first = SHARD === null || SHARD.startsWith("1/");
if (MUTATE && !mine.length) throw new Error(`no mutation has the name ${ONLY}`);
let failures = 0;
try {
  const ours: Mod = { D: await import("../src/runtime/durable/index.js"), S: await import("../src/runtime/store/index.js"), E: await import("../src/runtime/store/engine/index.js"), R: await import("../src/runtime/index.js"), H: await import("../src/runtime/http-store.js") };
  if (!MUTATE) {
    const w = first ? (await all(ours, LONG)) ?? (await cutInside()) : null;
    if (w) { failures++; console.log(`  FAIL ${w}`); }
  } else await eachMutant(mine, async (x, _c, from, dir) => {
    const alone = CROSSED.find((y) => y.mutation === x)?.run, mod = { D: await from("runtime/durable/index.ts"), S: await from("runtime/store/index.ts"), E: await from("runtime/store/engine/index.ts"), R: await from("runtime/index.ts"), H: await from("runtime/http-store.ts") } as Mod;
    const w = alone ? await crossRun(mod, alone, tmp).then((o) => o.bad ?? waited(alone, o)) : ROOM.includes(x) ? (await brokerRoom(mod, tmp)).bad : TORN.includes(x) ? (await brokerTorn(mod, tmp, 1)).bad : ALONE.includes(x as never) ? ((x as (typeof ALONE)[number]).on === "http" ? await httpTorn(mod, tmp) : (x as (typeof ALONE)[number]).on === "due" ? await dueTorn(mod, tmp) : (x as (typeof ALONE)[number]).on === "told" ? await toldTorn(mod, tmp) : (x as (typeof ALONE)[number]).on === "owed" ? await owed(false)(mod, tmp) : (x as (typeof ALONE)[number]).on === "stray" ? await strayTorn(mod, tmp) : (x as (typeof ALONE)[number]).on === "left" ? await leftTorn(mod, tmp) : (x as (typeof ALONE)[number]).on === "waits" ? await waitTorn(mod, tmp) : (x as (typeof ALONE)[number]).on === "answers" ? await answerTorn(mod, tmp) : (x as (typeof ALONE)[number]).on === "settle" ? await settleTorn(mod, tmp) : (x as (typeof ALONE)[number]).on === "walk" ? await walkTorn(mod, tmp) : (x as (typeof ALONE)[number]).on === "source" ? ledgerSource(dir) : (x as (typeof ALONE)[number]).on === "stack" ? await stackTorn(dir, tmp) : await stepTorn(mod, tmp, (x as (typeof ALONE)[number]).on)).bad : await all(mod, false);
    if (!w) failures++;
    console.log(`  ${w ? "ok  " : "FAIL"} mutation "${x.name}": ${w?.slice(0, 330) ?? "every run passes"}`);
  }, false, false);
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
console.log(failures ? `\n${failures} FAILED` : MUTATE ? `\neach mutation fails: ${mine.length}${SHARD === null ? "" : `, part ${SHARD} of ${EVERY.length}`}` : !first ? "\nnothing here: the test without mutations is in the first part" : `\nwhat a step sends to a broker goes one by one: ${CASES.length} programs, ${checks} runs`);
process.exit(failures ? 1 : 0);
