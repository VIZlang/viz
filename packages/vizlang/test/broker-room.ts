// The room of a broker's queue for a step that is no delivery on it (docs/design/f9-redelivery-proof.md 9.4, "The room"): a part of
// test/broker-units.ts. Each program is one that the checker proves, with a `dup` or no order on the broker's port, so nothing says which of the
// answers with no word yet the broker has passed. (In order, without a `dup`: broker-small.ts.) A step that finds no room for them is not refused: it waits, `deferred` with the reason
// `receipt`, and is taken once they settle. Asked for each kind of step that can send there, in process and stored.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { load, loadGenerated } from "../../../test/conformance/harness.js";
import { check } from "../src/check/oracle.js";
import type * as DurT from "../src/runtime/durable/index.js";
import type * as RunT from "../src/runtime/index.js";
import type * as HttpT from "../src/runtime/http-store.js";
import type { CrossMod } from "./broker-cross.js";
import { comes } from "./broker-torn.js";

type Mod = CrossMod & { H: typeof HttpT };
/** the kind of the step that sends: a message of a port of its own, one in a unit, a request with its reply, a client's message on a port with a read, a reply to the component, a timer, one of a map's entry, a
 *  contract timeout, a message of another broker */
const KINDS = ["say", "unit", "request", "front", "reply", "timer", "entry", "timeout", "other"] as const;
type Kind = (typeof KINDS)[number];
const DELIVER = (name: string, queue: number) => `contract ${name} { key k: K message Job message Ack message Nack message Part queue ${queue} protocol { initial Ready Ready ? Job -> W W ! Part -> V V ! Ack -> Ready V ! Nack -> Ready } }`;
/** `per`: a component per key; else its ports are keyed */
function texts(kind: Kind, per: boolean, { faults, none, letter, queue, twice }: Way): [string, string] {
  const at = per ? "" : "[k]", w = per ? "w" : "k in w", set = per ? "w = true" : "add k to w", unset = per ? "w = false" : "remove k from w";
  const send = `if ${w} { ${unset} send jobs${at}!Part ${twice ? `send jobs${at}!Part ` : ""}send jobs${at}!Nack }`, once = (s: string) => per ? `if not asked { asked = true ${s} }` : `if not (k in asked) { add k to asked ${s} }`, again = per ? "asked = false" : "remove k from asked";
  const extra: Record<Kind, [contract: string, port: string, onJob: string, on: string, vars?: string]> = {
    say: ["contract Say { key k: K message N queue 1 protocol { initial S S ? N -> S } }", "provides say: Say max 1", "", `on say${at}?N { ${send} }`],
    unit: ["contract Say { key k: K message N queue 2 protocol { initial S S ? N -> S } }", "provides say: Say max 1", "", `on say${at}?N { ${send} }`],
    request: ["contract Say { key k: K message N message Ok message No queue 1 protocol { initial S S ? N -> T T ! Ok -> S T ! No -> S } request N -> Ok within 20ms else No }", "provides say: Say max 1", "", `on say${at}?N { ${send} send say${at}!Ok }`],
    front: ["contract Say { key k: K message N queue 1 protocol { initial S S ? N -> S } read Owes: bool }", "provides say: Say max 1", "", `read Owes = w on say${at}?N { ${send} }`],
    reply: ["contract Ask { key k: K message Q message R queue 1 protocol { initial I I ? Q -> A A ! R -> I } }", "requires ask: Ask max 1", once("send ask[m]!Q"), `on ask[k]?R { ${again} ${send} }`, "asked"],
    timer: ["", "", "start t after 10ms", `on t { ${send} }`, "timer"],
    entry: ["", "", "es[m] = { } start es[m].t after 10ms", `on es[k].t { remove es[k] ${send} }`, "entry"],
    timeout: ["contract Slow { key k: K message Open message Late queue 1 protocol { initial I I ? Open -> O O after 10ms ! Late -> E } }", "requires slow: Slow max 1", once("send slow[m]!Open"), `on slow[k]?Late { ${again} ${send} }`, "asked"],
    other: [DELIVER("Deliver2", 9), "provides jobs2: Deliver2 max 1", "", `on jobs2${at}?Job { send jobs2${at}!Part send jobs2${at}!Ack ${send} }`],
  };
  const [contract, port, onJob, on, vars] = extra[kind], idle = ["timer", "entry", "timeout"].includes(kind), timed = ["request", "timer", "entry", "timeout"].includes(kind);
  const held = `${per ? "var w: bool = false" : "var w: set K max 1"} ${vars === "asked" ? (per ? "var asked: bool = false" : "var asked: set K max 1") : vars === "timer" ? "timer t" : vars === "entry" ? "var es: map K -> { t: timer } max 1" : ""}`;
  const jobs = DELIVER("Deliver", queue).replace("W ! Part -> V", twice ? "W ! Part -> X X ! Part -> V" : "W ! Part -> V");
  return [`type K = opaque ${none ? jobs.replace(` queue ${queue}`, ` queue ${queue} order none`) : jobs} ${contract} ${idle ? "contract Idle { key k: K message Step queue 1 protocol { initial S S ? Step -> S } }" : ""} service S { provides jobs: Deliver max 1 ${port} ${idle ? "provides idle: Idle max 1" : ""} ${timed ? "time { timer lag 1ms }" : ""} faults { redeliver on jobs, dead_letter ${letter} on jobs${faults}${kind === "other" ? ", redeliver on jobs2" : ""} } }`,
    `component C for S ${per ? "per m: K " : ""}{ ${held} on jobs${at}?Job { ${set} ${onJob} } ${on} ${idle ? `on idle${at}?Step { }` : ""} }`];
}
const E = "#k", gens = new Map<string, Promise<never>>();
let made = 0;
/** What takes the order away from the broker's port, with the `dead_letter` and the smallest queue that the checker proves with it. Out of order altogether it proves none: there the queue can
 *  be full, and nobody can say so before what is on its way has settled. The last way takes nothing: what comes from the broker shows what it has passed, and there is room */
interface Way { name: string; faults: string; none?: true; letter: number; queue: number; /** two messages before the answer, not one */ twice?: true; result: "proved" | "queue_full" }
const WAYS: Way[] = [
  { name: "dup", faults: ", dup 1 on jobs", letter: 2, queue: 5, result: "proved" },
  { name: "reorder", faults: ", reorder 1 on jobs", letter: 1, queue: 6, result: "proved" },
  { name: "order none", faults: "", none: true, letter: 1, queue: 6, result: "queue_full" },
  { name: "in order", faults: "", letter: 2, queue: 3, result: "proved" },
];
function program(kind: Kind, w: Way, tmp: string, per = true): Promise<never> {
  const k = JSON.stringify([kind, w, per]);
  if (!gens.has(k)) {
    const t = texts(kind, per, w), r = check(...t, { maxStates: 100_000 }) as unknown as { result: string; kind?: string };
    if ((r.kind ?? r.result) !== w.result) throw new Error(`the program "${kind}", ${w.name}: the checker says ${r.kind ?? r.result}`);
    gens.set(k, loadGenerated(load(...t), tmp, `room${made++}`) as Promise<never>);
  }
  return gens.get(k)!;
}

interface Out { port: string; msg: string; id: string }
interface Host {
  receive(port: string, msg: string, o: { id: string; delivery?: number }): RunT.Delivery;
  /** two messages of one unit: the delivery of the first where the unit is taken, and what turned it away where it is not */
  unit(port: string, msg: string, id: string): RunT.Delivery;
  fire(t: RunT.Scheduled): RunT.Delivery;
  /** settles the oldest message on its way to the broker of `jobs` */
  settle(how?: "taken" | "lost"): void;
  /** the process ends, and another one starts: only stored */
  restart?(): void;
  wake?(): void;
  /** the next commit fails: only stored */
  fails?(): void;
  /** what the host was asked to fire since the last call */
  armed(): RunT.Scheduled[]; told: string[]; violated: string[]; sent: () => string[]; clock: { now: number };
}
function hosted(mod: Mod, gen: never, durable: boolean): Host {
  const clock = { now: 1_000 }, told: string[] = [], violated: string[] = [], all: string[] = [], waiting: { id: string; done: (how: "taken" | "lost") => void }[] = [];
  let arms: RunT.Scheduled[] = [];
  const hooks = { clock: () => clock.now, schedule: (t: RunT.Scheduled) => { arms.push(t); }, unschedule: () => {}, onBreach: (_e: string, b: string[]) => { told.push(...b); }, onNotice: () => {}, onViolation: (_e: string, v: { kind: string }) => { violated.push(v.kind); }, onUnknown: () => {} };
  const base = { told, violated, clock, armed: () => { const x = arms; arms = []; return x; }, sent: () => all, settle: (how: "taken" | "lost" = "taken") => { waiting.shift()!.done(how); } };
  // (a message that is not the broker's is taken at once)
  if (!durable) {
    const late: Out[] = [], rt = new mod.R.Runtime(gen, { ...hooks, output: (o: Out) => { late.push(o); } } as never);
    const run = (f: () => RunT.Delivery): RunT.Delivery => {
      const d = f();
      for (const o of late.splice(0)) if (o.port === "jobs") { all.push(o.msg); waiting.push({ id: o.id, done: (how) => { rt.settle(E, o.port, o.id, how); } }); } else rt.settle(E, o.port, o.id);
      return d;
    };
    return { ...base, receive: (port, msg, o) => run(() => rt.receive(E, port, msg, [], { ...o, key: E } as never)),
      unit: (port, msg, id) => run(() => { const a = rt.receiveUnit(E, port, [{ msg, values: [], id: `${id}a` }, { msg, values: [], id: `${id}b` }], { key: E }); return a.turned ?? a.deliveries[0]; }),
      fire: (t) => run(() => ("timer" in t ? rt.fire(E, t.timer, t.generation, t.key) : rt.timeout(E, t.port, t.msg, t.generation, t.key))) };
  }
  const store = new mod.S.MemoryStore();
  const fails = () => { store.commit = () => { delete (store as { commit?: unknown }).commit; throw new Error("the disk is full"); }; };
  let g = 0, rt!: DurT.DurableRuntime;
  const start = () => {
    waiting.length = 0;
    const mine = ++g;
    rt = new mod.D.DurableRuntime(gen, { ...hooks, store, generation: mine, outside: () => true, copies: () => false, transport: (h: DurT.HandOff) => {
      if (h.queue.port !== "jobs") { h.done("taken"); return; }
      for (const x of h.messages) if (mine === 1) all.push(x.msg);
      waiting.push({ id: h.messages[0].id, done: (how) => { h.done(how); } });
    } } as never);
    rt.start();
  };
  start();
  return { ...base, receive: (port, msg, o) => rt.receive(E, port, msg, [], { ...o, key: E } as never),
    unit: (port, msg, id) => { const a = rt.receiveUnit(E, port, [{ msg, values: [], id: `${id}a` }, { msg, values: [], id: `${id}b` }], { key: E } as never); return a.outcome === "taken" ? a.deliveries[0] : a.turned!; },
    fire: (t) => ("timer" in t ? rt.fire(E, t.timer, t.generation, t.key) : rt.timeout(E, t.port, t.msg, t.generation, t.key)), fails, wake: () => { rt.wake(E); }, restart: () => { rt.stop(); start(); rt.wake(E); } };
}

/** Four deliveries, each followed by the step that answers it, and no word of the broker. The fourth such step has no room for what it sends, as far as the runtime knows: it waits, and is taken
 *  once enough has settled. What is wrong, or null */
let most = 0;
async function oneKind(mod: Mod, kind: Kind, way: Way, how: "process" | "durable" | "restarted", tmp: string): Promise<string | null> {
  const h = hosted(mod, await program(kind, way, tmp), how !== "process"), at = `the room of a broker, ${kind}, ${way.name}, ${how}: `, timed = kind === "timer" || kind === "entry" || kind === "timeout";
  let n = 0, due: RunT.Scheduled | undefined;
  const lag = () => { const l = h.told.filter((x) => !/lag/.test(x)); return l.length || h.violated.length ? `${at}the host is told ${[...h.violated, ...l].join(" | ")}` : null; };
  /** the step that sends; `again`: the one that was deferred, by the rules of whoever sent it */
  const step = (again = false): RunT.Delivery => {
    if (timed) { h.clock.now = Math.max(h.clock.now, due!.at); return h.fire(due!); }
    if (!again) n++;
    return kind === "unit" ? h.unit("say", "N", `n${n}`) : ["say", "request", "front"].includes(kind) ? h.receive("say", "N", { id: `n${n}` }) : kind === "reply" ? h.receive("ask", "R", { id: `r${n}` }) : h.receive("jobs2", "Job", { id: `x${n}`, delivery: 1 });
  };
  // (the deliveries of three jobs, or of two: the step after the fourth has no room)
  for (let j = 0; j < 4; j++) {
    const id = `j${Math.floor(j / way.letter)}`, d = h.receive("jobs", "Job", { id, delivery: 1 + (j % way.letter) });
    if (d.outcome !== "received") return `${at}delivery ${j + 1} is ${d.outcome} ${d.violation?.kind ?? ""}`;
    due = h.armed().at(-1);
    if (timed && !due) return `${at}no timer is asked for`;
    if (j === 3) break;
    const x = step();
    if (x.outcome !== "received") return `${at}step ${j + 1} is ${x.outcome} ${x.reason ?? x.violation?.kind ?? ""}`;
  }
  const x = step(), waits = (d: RunT.Delivery) => d.outcome === "deferred" && d.reason === "receipt" && !d.events.length && !d.sent.length, said = (d: RunT.Delivery) => `${d.outcome} ${d.reason ?? d.violation?.kind ?? ""}`;
  // (what comes from the broker in order shows what it has passed)
  if (way.name === "in order") return x.outcome === "received" ? lag() : `${at}step 4 is ${said(x)}`;
  if (!waits(x)) return `${at}step 4 is ${said(x)}`;
  if (h.armed().length) return `${at}the timer is asked for before anything settles: it would fire and wait without end`;
  if (timed) {
    // (any step of the instance asks for it too, since what comes can show what the broker has passed)
    const old = due!, i = h.receive("idle", "Step", { id: "i" }), a = h.armed();
    if (i.outcome !== "received" || a.length !== 1) return `${at}another step of the instance is ${said(i)}, and asks for ${a.length} timers`;
    due = a[0];
    const s = h.fire(old), y = step(true);
    if (s.outcome !== "discarded" || !waits(y) || h.armed().length) return `${at}then the firing of before is ${said(s)}, and the new one ${said(y)}`;
  }
  if (how === "restarted") {
    h.restart!();
    if (timed) {
      const a = h.armed();
      if (a.length !== 1) return `${at}after the restart ${a.length} timers are asked for`;
      due = a[0];
    }
    const y = step(true);
    if (!waits(y)) return `${at}after the restart the step is ${said(y)}`;
    if (h.armed().length) return `${at}after the restart the timer is asked for before anything settles`;
  }
  // (each settlement asks for the timer once, and the step waits until there is room)
  h.clock.now += 1_000;
  for (let n = 1; ; n++) {
    h.settle();
    if (timed) {
      const a = h.armed();
      if (a.length !== 1) return `${at}settlement ${n} asks for ${a.length} timers`;
      due = a[0];
    }
    const z = step(true);
    if (z.outcome === "received") { most = Math.max(most, n); break; }
    if (!waits(z) || n === 6) return `${at}after settlement ${n} the step is ${said(z)}`;
  }
  h.settle();
  if (h.armed().length) return `${at}the timer has fired, and is asked for again`;
  return lag();
}
/** The commit of the settlement that asks for the timer again fails, or the one of another step that does, or the runtime itself throws in that step: the timer is asked for by the next one all the same */
async function notStored(mod: Mod, by: "settlement" | "step" | "error", tmp: string): Promise<string | null> {
  const h = hosted(mod, await program("timer", WAYS[0], tmp), true), at = `the room of a broker, timer, ${by === "error" ? "a step is cut" : `the commit of a ${by} fails`}: `, quiet = (f: () => void) => { try { f(); return "taken"; } catch { return "threw"; } };
  let due: RunT.Scheduled | undefined, last = "";
  for (let j = 0; j < 4; j++) {
    h.receive("jobs", "Job", { id: `j${j >> 1}`, delivery: 1 + (j % 2) });
    due = h.armed().at(-1)!;
    h.clock.now = Math.max(h.clock.now, due.at);
    last = h.fire(due).outcome;
  }
  if (last !== "deferred") return `${at}the fourth step is ${last}`;
  // (once its timers were asked for)
  const on = mod.R.Runtime.prototype as unknown as { absEvents: unknown }, was = on.absEvents;
  if (by === "error") on.absEvents = () => { on.absEvents = was; throw new RangeError("Maximum call stack size exceeded"); }; else h.fails!();
  const cut = quiet(() => { if (by === "settlement") h.settle(); else h.receive("idle", "Step", { id: "i" }); });
  on.absEvents = was;
  if (cut !== "threw" && by !== "settlement") return `${at}it did not fail`;
  h.armed();
  quiet(() => { h.wake!(); });
  for (let n = 0; n < 8; n++) {
    quiet(() => { h.settle(); });
    const a = h.armed().at(-1);
    if (a && h.fire(a).outcome === "received") return null;
  }
  return `${at}and the timer never fires`;
}
/** A function of the host fails, or a step is not kept, while the timer waits: the log of the operator's settlement throws, a unit is refused whole at its second message, an error of the runtime cuts a settlement, and the host's `schedule` throws where a
 *  settlement asks for the timer again. No process ends and nothing is handed again: the next settlement asks for it */
async function notLost(mod: Mod, by: "log" | "unit" | "cut" | "schedule", durable: boolean, tmp: string): Promise<string | null> {
  const at = `the room of a broker, timer, ${durable ? "durable" : "process"}, ${by}: `, clock = { now: 1_000 }, arms: RunT.Scheduled[] = [], hands: { unit: string; done: () => void }[] = [];
  let refuses = false;
  const gen = await program("timer", WAYS[0], tmp), hooks = { clock: () => clock.now, unschedule: () => {}, onBreach: () => {}, onNotice: () => {}, onViolation: () => {}, onUnknown: () => {},
    schedule: (t: RunT.Scheduled) => { if (refuses) { refuses = false; throw new Error("no timer is free"); } arms.push(t); } };
  const D = durable ? new mod.D.DurableRuntime(gen, { ...hooks, store: new mod.S.MemoryStore(), generation: 1, outside: () => true, copies: () => false, transport: (h: DurT.HandOff) => { if (h.queue.port === "jobs") hands.push({ unit: h.unit, done: () => { h.done("taken"); } }); else h.done("taken"); } } as never) : null;
  const R: RunT.Runtime | null = D ? null : new mod.R.Runtime(gen, { ...hooks, output: (o: Out) => { hands.push({ unit: "", done: () => { R!.settle(E, o.port, o.id); } }); } } as never), rt = (D ?? R)!;
  D?.start();
  const fire = () => { const t = arms.pop() as RunT.Scheduled & { timer: string }; clock.now = Math.max(clock.now, t.at); return rt.fire(E, t.timer, t.generation, t.key).outcome; };
  let last = "";
  for (let j = 0; j < 4; j++) { rt.receive(E, "jobs", "Job", [], { id: `j${j >> 1}`, delivery: 1 + (j % 2), key: E } as never); last = fire(); }
  if (last !== "deferred" || arms.length) return `${at}the fourth step is ${last}`;
  let threw = "";
  try {
    if (by === "log") D!.settleUnit(E, { unit: hands[0].unit, as: "taken", reason: "seen at the broker", log: () => { throw new Error("the disk is full"); } });
    // (the first makes a step, the second is no message of the port: nothing of the unit is kept)
    else if (by === "unit") { const a = rt.receiveUnit(E, "idle", [{ msg: "Step", values: [], id: "a" }, { msg: "Step", values: [1], id: "b" }] as never, { key: E } as never); threw = a.outcome; }
    else if (by === "cut") {
      // (in process: as the timer is to be given to the host, which does not get it)
      const f = durable ? "exportInstance" : "hand", on = mod.R.Runtime.prototype as unknown as Record<string, unknown>, was = on[f];
      on[f] = () => { on[f] = was; throw new RangeError("Maximum call stack size exceeded"); };
      try { hands.shift()!.done(); } finally { on[f] = was; D?.wake(E); }
    }
    else { refuses = true; hands.shift()!.done(); }
  } catch (e) { threw = (e as Error).message; }
  if (!threw || threw === "taken" || refuses) return `${at}it did not fail: ${threw}`;
  if (arms.length) return `${at}the timer is asked for by what failed`;
  for (let n = 0; n < 8 && hands.length; n++) {
    hands.shift()!.done();
    // (the host has it now: the settlement after that does not ask again)
    if (arms.length && hands.length) hands.shift()!.done();
    if (arms.length > 1) return `${at}the timer is asked for ${arms.length} times`;
    if (arms.length && fire() === "received") return null;
  }
  return `${at}and the timer never fires (${threw})`;
}
/** The host's `schedule` throws once where the timer that waits is asked for again, by a settlement or by a step of another port, in each of the four hosts: it waits still, and the next settlement asks */
const HOSTS = ["process", "durable", "serveHttp", "serveDurable"] as const;
async function refusedTimer(mod: Mod, host: (typeof HOSTS)[number], by: "settlement" | "step", tmp: string): Promise<string | null> {
  const at = `the room of a broker, timer, ${host}, schedule throws at a ${by}: `, clock = { now: 1_000 }, arms: (RunT.Scheduled & { timer: string })[] = [], hands: (() => void)[] = [], wait = (ms: number) => new Promise((done) => { setTimeout(done, ms); });
  let refuses = false, refused = 0, said = 0;
  const gen = await program("timer", WAYS[0], tmp), hooks = { clock: () => clock.now, unschedule: () => {}, onBreach: () => {}, onNotice: () => {}, onViolation: () => {}, onUnknown: () => {}, onError: () => { said++; },
    schedule: (t: RunT.Scheduled) => { if (refuses) { refuses = false; refused++; throw new Error("no timer is free"); } arms.push(t as never); } };
  const broker = host.startsWith("serve") ? http.createServer((q, r) => { q.resume(); q.on("end", () => { hands.push(() => { r.writeHead(200).end("{}"); }); }); }) : null;
  if (broker) await new Promise<void>((done) => { broker.listen(0, "127.0.0.1", done); });
  const over = broker && { peers: { jobs: `http://127.0.0.1:${(broker.address() as AddressInfo).port}` }, retryDelay: 15 };
  const srv = host === "serveHttp" ? await mod.H.serveHttp(gen, hooks as never, { ...over, onError: hooks.onError } as never) : host === "serveDurable" ? await mod.H.serveDurable(gen, { ...hooks, ...over, store: new mod.S.MemoryStore(), generation: 1, peerAuth: "none" } as never) : null;
  const D = host === "durable" ? new mod.D.DurableRuntime(gen, { ...hooks, store: new mod.S.MemoryStore(), generation: 1, outside: () => true, copies: () => false, transport: (h: DurT.HandOff) => { hands.push(() => { h.done("taken"); }); } } as never) : null;
  const R: RunT.Runtime | null = host === "process" ? new mod.R.Runtime(gen, { ...hooks, output: (o: Out) => { hands.push(() => { R!.settle(E, o.port, o.id); }); } } as never) : null;
  D?.start();
  const rt = (srv?.runtime ?? D ?? R)!, quiet = (f: () => void) => { try { f(); } catch { said++; } };
  const fire = () => { const t = arms.shift()!; clock.now = Math.max(clock.now, t.at); return rt.fire(E, t.timer, t.generation, t.key).outcome; };
  const settle = async (until: () => boolean) => { await comes(() => hands.length > 0); const h = hands.shift(); if (!h) return; quiet(h); if (srv) await comes(until); };
  try {
    let last = "";
    for (let j = 0; j < 4; j++) { rt.receive(E, "jobs", "Job", [], { id: `j${j >> 1}`, delivery: 1 + (j % 2), key: E } as never); last = fire(); }
    if (last !== "deferred" || arms.length) return `${at}the fourth step is ${last}`;
    refuses = true;
    if (by === "step") quiet(() => { rt.receive(E, "idle", "Step", [], { id: "i", key: E } as never); }); else await settle(() => refused > 0);
    if (srv) await wait(20);
    if (refused !== 1 || arms.length || !said) return `${at}it is asked for ${refused + arms.length} times, and the host is told ${said} errors`;
    await settle(() => arms.length > 0);
    if (arms.length !== 1) return `${at}the next settlement asks for ${arms.length} timers`;
    // (the host has it now: the settlement after that does not ask again)
    await settle(() => arms.length > 1 || hands.length > 0);
    if (arms.length !== 1) return `${at}one more settlement, and ${arms.length} timers were asked for`;
    for (let n = 0; n < 6; n++) { if (arms.length && fire() === "received") return null; await settle(() => arms.length > 0); }
    return `${at}and the timer never fires`;
  } finally { await srv?.close(); if (broker) { broker.closeAllConnections(); await new Promise((done) => { broker.close(done); }); } }
}
/** Two timers wait for a settlement, in process, and the host's `schedule` throws at the first of them: the next settlement asks for that one, and not for the other, which the host has */
async function oneRefused(mod: Mod, by: "settlement" | "step", tmp: string): Promise<string | null> {
  const at = `two timers that wait, schedule throws at the first, at a ${by}: `, w = WAYS[0], k = "two timers";
  if (!gens.has(k)) {
    const [svc, comp] = texts("timer", true, w), swap = (s: string, a: string, b: string) => { if (s.split(a).length !== 2) throw new Error(`${at}${a}`); return s.replace(a, () => b); };
    gens.set(k, loadGenerated(load(svc, swap(swap(comp, "timer t ", "timer t timer u "), "start t after 10ms", "start t after 10ms start u after 10ms").replace(/on t (\{.*?\} \})/, "on t $1 on u $1")), tmp, `room${made++}`) as Promise<never>);
  }
  let now = 1_000, refuses = false; const arms: (RunT.Scheduled & { timer: string })[] = [], hands: Out[] = [], asked: string[] = [];
  const rt: RunT.Runtime = new mod.R.Runtime(await gens.get(k)!, { clock: () => now, unschedule: () => {}, onBreach: () => {}, onNotice: () => {}, onViolation: () => {}, output: (o: Out) => { hands.push(o); },
    schedule: (t: RunT.Scheduled & { timer: string }) => { asked.push(t.timer); if (refuses) { refuses = false; throw new Error("no timer is free"); } arms.push(t); } } as never);
  const job = (j: number) => rt.receive(E, "jobs", "Job", [], { id: `j${j >> 1}`, delivery: 1 + (j % 2), key: E } as never).outcome;
  const fire = () => arms.splice(0).map((t) => { now = Math.max(now, t.at); return rt.fire(E, t.timer, t.generation, t.key).outcome; }).join();
  // (each job arms both, and the one that fires first answers it: until neither finds room)
  let last = "";
  for (let j = 0; j < 4; j++) { job(j); last = fire(); }
  if (last !== "deferred,deferred") return `${at}the timers of the fourth job are ${last}`;
  asked.length = 0; refuses = true;
  const settle = () => { const o = hands.shift()!; rt.settle(E, o.port, o.id); };
  let threw = "";
  try { if (by === "step") rt.receive(E, "idle", "Step", [], { id: "i", key: E } as never); else settle(); } catch (e) { threw = (e as Error).message; }
  const first = asked.splice(0).join();
  settle();
  return threw === "no timer is free" && first === "t,u" && asked.join() === "t" ? null : `${at}it asks for ${first} (${threw || "nothing thrown"}), and the next settlement for ${asked.join() || "none"}, and not for t`;
}
/** An error of the runtime itself (a full stack, say) at the end of an entry's window, in the durable runtime, while a timer waits for a settlement: it waits still, and the next settlement asks for it */
async function cutEnd(mod: Mod, by: "settlement" | "operator" | "step" | "kept step", tmp: string): Promise<string | null> {
  const at = `a timer that waits, the end of the window throws at a ${by}: `, arms: (RunT.Scheduled & { timer: string })[] = [], hands: DurT.HandOff[] = [];
  let now = 1_000, cut = false, cuts = 0;
  const rt = new mod.D.DurableRuntime(await program("timer", WAYS[0], tmp), { clock: () => now, unschedule: () => {}, onBreach: () => {}, onNotice: () => {}, onViolation: () => {}, onUnknown: () => {}, onError: () => {}, schedule: (t: never) => { arms.push(t); }, store: new mod.S.MemoryStore(), generation: 1, outside: () => true, copies: () => false, transport: (h: DurT.HandOff) => { hands.push(h); } } as never);
  const own = rt as unknown as { endKey(x: string): void }, end = own.endKey.bind(rt), quiet = (f: () => void) => { try { f(); } catch { /* the host is told */ } };
  own.endKey = (x) => { if (cut) { cut = false; cuts++; throw new RangeError("Maximum call stack size exceeded"); } end(x); };
  rt.start();
  const fire = () => { const t = arms.shift()!; now = Math.max(now, t.at); return rt.fire(E, t.timer, t.generation, t.key).outcome; };
  let last = "";
  for (let j = 0; j < 4; j++) { rt.receive(E, "jobs", "Job", [], { id: `j${j >> 1}`, delivery: 1 + (j % 2), key: E } as never); last = fire(); }
  if (last !== "deferred" || arms.length) return `${at}the fourth step is ${last}`;
  cut = true;
  if (by === "settlement") { const h = hands.shift()!; quiet(() => { h.done("taken"); }); }
  else if (by === "operator") { const h = hands.shift()!; quiet(() => { rt.settleUnit(E, { unit: h.unit, as: "taken", reason: "seen there", log: () => {} }); }); }
  // (the step is committed, and the end of its window throws before the host is asked for the timer)
  else if (by === "kept step") quiet(() => { rt.receive(E, "idle", "Step", [], { id: "i", key: E } as never); });
  // (the step is cut once it has asked for the timer, so nothing of it is kept)
  else { const on = rt.inner as unknown as { sayNoted: unknown }; on.sayNoted = () => { delete on.sayNoted; throw new RangeError("Maximum call stack size exceeded"); }; quiet(() => { rt.receive(E, "idle", "Step", [], { id: "i", key: E } as never); }); }
  if (cuts !== 1) return `${at}${cuts} errors`;
  cut = false;
  for (let n = 0; n < 6 && !arms.length; n++) { quiet(() => { rt.wake(E); }); const h = hands.shift(); if (h) quiet(() => { h.done("taken"); }); }
  return arms.length === 1 ? null : `${at}${arms.length} timers are asked for by the settlements that come`;
}
/** A client gives up its message B, which waited for room at the broker, and goes on with C (L0-F11 of durable-l0.md): it has sent both, so C does not say that it took the component's `More` */
async function gaveUp(mod: Mod, durable: boolean, tmp: string): Promise<string | null> {
  const svc = `type K = opaque ${DELIVER("Deliver", 5)}
contract Go { message G(k: K) queue 1 protocol { initial S S ? G -> S } } contract Adm { message Tell queue 1 protocol { initial I I ? Tell -> I } }
contract Cli { message A message B(k: K) message C message Item message More queue 2 protocol { initial S S ? A -> L L ! Item -> I I ! More -> M L ? B -> W M ? B -> Q M ? C -> Z W ? C -> Z } }
service S { provides jobs: Deliver max 1 provides go: Go provides adm: Adm provides cli: Cli faults { redeliver on jobs, dead_letter 2 on jobs, dup 1 on jobs } }`;
  const send = "if k in w { remove k from w send jobs[k]!Part send jobs[k]!Nack }", comp = `component C for S { var w: set K max 1 var up: bool = false on jobs[k]?Job { add k to w } on go?G(k) { ${send} } on cli?A { up = true send cli!Item } on adm?Tell { if up { up = false send cli!More } } on cli?B(k) { ${send} } on cli?C { } }`;
  if (!gens.has("gaveUp")) gens.set("gaveUp", loadGenerated(load(svc, comp), tmp, `room${made++}`) as Promise<never>);
  const out: Out[] = [], hands: DurT.HandOff[] = [], opts = { onNotice: () => {}, onBreach: () => {}, onUnknown: () => {} }, gen = await gens.get("gaveUp")!;
  const own = durable ? null : new mod.R.Runtime(gen, { ...opts, output: (o: Out) => { out.push(o); } } as never), rt = own ?? new mod.D.DurableRuntime(gen, { ...opts, store: new mod.S.MemoryStore(), generation: 1, outside: () => true, transport: (h: DurT.HandOff) => { hands.push(h); } } as never);
  if ("start" in rt) rt.start();
  const say = (port: string, msg: string, id: string, delivery?: number) => rt.receive("e", port, msg, msg === "G" || msg === "B" ? [E] : [], { id, ...(port === "jobs" ? { key: E, delivery } : {}) } as never).outcome, got: string[] = [];
  for (let j = 0; j < 4; j++) { got.push(say("jobs", "Job", `j${j >> 1}`, 1 + (j % 2))); if (j < 3) got.push(say("go", "G", `g${j}`)); }
  got.push(say("cli", "A", "a"), say("adm", "Tell", "t"));
  if (own) own.settle("e", "cli", out.find((o) => o.msg === "Item")!.id); else hands.find((h) => h.queue.port === "cli")!.done("taken");
  const B = [say("cli", "B", "b"), say("cli", "B", "b")].join(), C = say("cli", "C", "c"), left = (rt.snapshot("e") as unknown as { in_flight: Record<string, string[]> }).in_flight.cli?.length ?? 0;
  return got.every((x) => x === "received") && B === "deferred,deferred" && C === "received" && left === 1 ? null
    : `a client that gives up what waited for room at the broker, ${durable ? "durable" : "process"}: ${got.join()}, B is ${B}, C is ${C}, and More ${left ? "is on its way" : "is settled, which the client never took"}`;
}
/** Out of order, two alike answers of one message are on their way, and what comes next shows that the broker took one of them. The second one settles: the first is still on its way, and a queue of one has no room */
async function oneOfTwo(mod: Mod, x: "Ack" | "Nack", way: Way, durable: boolean, tmp: string): Promise<string | null> {
  const k = `two ${x} ${way.name}`;
  if (!gens.has(k)) gens.set(k, loadGenerated(load(`type K = opaque contract Two { key k: K message Job message Ack message Nack queue 1 ${way.none ? "order none" : ""} protocol { initial R R ? Job -> W W ! ${x} -> V V ! ${x} -> R W ! ${x === "Ack" ? "Nack" : "Ack"} -> R } }
contract Adm { message T(k: K) queue 9 protocol { initial I I ? T -> I } } service S { provides jobs: Two max 1 provides adm: Adm faults { redeliver on jobs${x === "Nack" ? ", dead_letter 1 on jobs" : ""}${way.faults} } }`, `component C for S { on jobs[k]?Job { } on adm?T(k) { send jobs[k]!${x} } }`), tmp, `room${made++}`) as Promise<never>);
  const out: Out[] = [], hands = new Map<string, DurT.HandOff>(), opts = { onNotice: () => {}, onBreach: () => {}, onUnknown: () => {} }, gen = await gens.get(k)!, at = `two alike answers on their way, ${x}, ${way.name}, ${durable ? "durable" : "process"}: `;
  const own = durable ? null : new mod.R.Runtime(gen, { ...opts, output: (o: Out) => { out.push(o); } } as never);
  // (the stored messages go one by one, so there the second one is not at the broker before the first has its word: the run of before may have handed it, for all that the runtime knows)
  const rt = own ?? new mod.D.DurableRuntime(gen, { ...opts, store: new mod.S.MemoryStore(), generation: 1, outside: () => true, transport: (h: DurT.HandOff) => { out.push({ port: "jobs", msg: x, id: h.messages[0].id }); hands.set(h.messages[0].id, h); } } as never);
  if ("start" in rt) rt.start();
  const settle = (n: number) => { if (own) own.settle("e", "jobs", out[n].id); else hands.get(out[n].id)!.done("taken"); };
  let n = 0;
  const say = (d: RunT.Delivery) => `${d.outcome}${d.reason ? ` ${d.reason}` : ""}`, job = (id: string) => say(rt.receive("e", "jobs", "Job", [], { id, key: E, delivery: 1 } as never)), send = () => say(rt.receive("e", "adm", "T", [E], { id: `t${n++}` } as never));
  const got = [job("j"), send(), send()];
  if (x === "Nack") got.push(say(rt.deadLetter("e", "jobs", "Job", [], { id: "j", key: E, delivery: 1 } as never)));
  got.push(job("k"));
  settle(own ? 1 : 0);
  got.push(send());
  settle(own ? 0 : 1);
  got.push(send());
  const want = ["received", "received", "received", ...(x === "Nack" ? ["dead_letter"] : []), "received", "deferred receipt", "received"];
  return got.join() === want.join() ? null : `${at}${got.join()}, and not ${want.join()}`;
}
/** A step that sends more than the queue holds is refused where nothing waits, and only there */
async function tooMany(mod: Mod, kind: "say" | "timer", durable: boolean, tmp: string): Promise<string | null> {
  const h = hosted(mod, await program(kind, { ...WAYS[0], queue: 1, twice: true, result: "queue_full" }, tmp), durable), at = `the room of a broker, ${kind}, ${durable ? "durable" : "process"}: `;
  h.receive("jobs", "Job", { id: "j", delivery: 1 });
  const t = h.armed().at(-1);
  if (t) h.clock.now = t.at;
  const d = kind === "say" ? h.receive("say", "N", { id: "n" }) : h.fire(t!);
  return d.outcome === "violation" && d.violation?.kind === "queue_full" && h.violated.join() === "queue_full" ? null : `${at}a step that sends two messages on a queue of one, with nothing on its way, is ${d.outcome} ${d.reason ?? ""}`;
}
/** The same over HTTP, with a broker that takes its time: the client of another port gets a 503, and its message is taken once there is room; a timer fires by itself then */
async function overHttp(mod: Mod, kind: "say" | "front" | "timer", durable: boolean, tmp: string): Promise<string | null> {
  const at = `the room of a broker over HTTP, ${kind}, ${durable ? "durable" : "process"}: `, got: string[] = [], told: string[] = [], held: http.ServerResponse[] = [];
  let open = false;
  const broker = http.createServer((q, r) => { q.resume(); q.on("end", () => { got.push(q.url!.split("/").pop()!); if (open) r.writeHead(200).end("{}"); else held.push(r); }); });
  await new Promise<void>((done) => { broker.listen(0, "127.0.0.1", done); });
  const opts = { peers: { jobs: `http://127.0.0.1:${(broker.address() as AddressInfo).port}` }, retryDelay: 15, attempts: 3, onBreach: (_e: string, b: string[]) => { told.push(...b.filter((x) => !/lag/.test(x))); }, onViolation: (_e: string, v: { kind: string }) => { told.push(v.kind); }, onNotice: () => {}, onLost: () => {} };
  const gen = await program(kind, WAYS[0], tmp), srv = durable ? await mod.H.serveDurable(gen, { ...opts, store: new mod.S.MemoryStore(), generation: 1, peerAuth: "none" } as never) : await mod.H.serveHttp(gen, { onBreach: opts.onBreach, onViolation: opts.onViolation, onNotice: opts.onNotice } as never, opts as never);
  const post = async (port: string, msg: string, id: string, more: Record<string, string> = {}) => {
    const res = await fetch(`${srv.url}/v0/${encodeURIComponent(E)}/${port}/${msg}`, { method: "POST", headers: { "content-type": "application/json", "message-id": id, "conversation-key": E, ...more }, body: "{}" });
    return { status: res.status, after: res.headers.get("retry-after"), body: await res.json() as { reason?: string; error?: string } };
  };
  const wait = (ms: number) => new Promise((done) => { setTimeout(done, ms); }), until = async (n: number) => { await comes(() => got.length >= n, () => got.length); return got.length === n; };
  try {
    let n = 0;
    for (const [id, d] of [["j", 1], ["j", 2], ["k", 1], ["k", 2]] as const) {
      const r = await post("jobs", "Job", id, { "delivery-count": String(d) });
      if (r.status !== 200) return `${at}the job ${id} is answered ${r.status} ${r.body.error ?? ""}`;
      if (kind === "timer") { await wait(60); continue; }
      const s = await post("say", "N", `n${++n}`);
      if (n < 4 ? s.status !== 200 : s.status !== 503 || s.after !== "1" || s.body.reason !== "receipt" || (kind === "say" && !s.body.error?.includes("not settled yet"))) return `${at}message ${n} is answered ${s.status}, retry-after ${s.after}, ${JSON.stringify(s.body)}`;
    }
    if (told.length) return `${at}the host is told ${told.join(" | ")}`;
    if (got.length !== 1) return `${at}the broker has ${got.length} messages, with no answer to the first`;
    // (one answer after another, until there is room)
    for (let i = 0; ; i++) {
      held[i].writeHead(200).end("{}");
      if (!(await until(i + 2))) return `${at}message ${i + 2} is not handed`;
      if (kind === "timer") break;
      const s = await post("say", "N", "n4");
      if (s.status === 200) break;
      if (s.status !== 503 || i === 5) return `${at}${i + 1} messages have settled, and the same is answered ${s.status} ${s.body.error ?? ""}`;
    }
    open = true;
    held.at(-1)!.writeHead(200).end("{}");
    if (!(await until(8))) return `${at}${got.length} of 8 messages came to the broker: ${got.join()}`;
    await wait(40);
    if (got.join() !== "Part,Nack,Part,Nack,Part,Nack,Part,Nack" || told.length) return `${at}the broker got ${got.join()}, and the host is told ${told.join(" | ") || "nothing"}`;
    return null;
  } finally { await srv.close(); broker.closeAllConnections(); await new Promise((done) => { broker.close(done); }); }
}
/** Out of order, with `dedup`: what a message of the broker shows settles nothing (durable-l0.md, L0-F25), and takes no room all the same: `Pay` needs the `Ack` and the `Bill` of the message before it.
 *  The k-th list of `settled` has the places, of all that was sent, that settle after the k-th message; `want`, what each one is answered. Stored and read again after each move */
async function shownOutOfOrder(mod: Mod, order: "order none" | "reorder", queue: number, settled: number[][], want: string, tmp: string): Promise<string | null> {
  const k = `shown ${order} ${queue}`;
  if (!gens.has(k)) gens.set(k, loadGenerated(load(`type K = opaque contract D { key m: K message Job message Pay message Ack message Bill ${order === "reorder" ? "" : order} queue ${queue} protocol { initial R R ? Job -> W W ! Ack -> F F ! Bill -> H H ? Pay -> P P ! Ack -> F } }
service S { provides a: D max 1 dedup faults { redeliver on a ${order === "reorder" ? ", reorder 1 on a" : ""} } }`, "component C for S { on a[k]?Job { send a[k]!Ack send a[k]!Bill } on a[k]?Pay { send a[k]!Ack send a[k]!Bill } }"), tmp, `room${made++}`) as Promise<never>);
  const sent: string[] = [], told: string[] = [], got: string[] = [], gen = await gens.get(k)!;
  const open = () => new mod.R.Runtime(gen, { output: (o: { id: string }) => { sent.push(o.id); }, onBreach: (_e: string, b: string[]) => { told.push(...b); }, onViolation: (_e: string, v: { kind: string }) => { told.push(v.kind); }, onNotice: () => {} } as never);
  let rt = open();
  for (const [n, list] of settled.entries()) {
    const d = rt.receive(E, "a", n ? "Pay" : "Job", [], { id: `m${n}`, key: E, delivery: 1, receipt: `m${n}` });
    got.push(d.outcome === "deferred" ? `${d.outcome} ${d.reason}` : d.outcome);
    for (const x of list) rt.settle(E, "a", sent[x]);
    const stored = JSON.parse(JSON.stringify(rt.exportInstance(E)));
    rt = open();
    rt.importInstance(E, stored);
  }
  return got.join() === want && !told.length ? null : `the room on a port with dedup, ${order}, queue ${queue}, settled ${JSON.stringify(settled)}: ${got.join()}, and not ${want}; told ${told.join(" | ") || "nothing"}`;
}
/** every program, in each way to run it. What is wrong, or null, and how many were run */
export async function brokerRoom(mod: Mod, tmp: string): Promise<{ bad: string | null; runs: number }> {
  let runs = 0;
  for (const kind of KINDS) for (const way of WAYS) for (const how of ["process", "durable", "restarted"] as const) {
    if ((how === "restarted" && way.name === "in order") || (kind === "request" && how !== "process")) continue;
    runs++;
    const bad = await oneKind(mod, kind, way, how, tmp);
    if (bad) return { bad, runs };
  }
  for (const x of ["Ack", "Nack"] as const) for (const way of WAYS.slice(1, 3)) for (const durable of [false, true]) { runs++; const bad = await oneOfTwo(mod, x, way, durable, tmp); if (bad) return { bad, runs }; }
  // (the answers to the message before take no room; those to the message before that may be the ones that were passed again, so they do)
  for (const order of ["order none", "reorder"] as const) for (const [queue, settled, want] of [
    [2, [[], []], "received,received"], [2, [[], [], []], "received,received,deferred receipt"], [2, [[], [0, 1], []], "received,received,deferred receipt"], [2, [[], [0, 1, 2, 3], []], "received,received,received"], [3, [[], []], "received,received"], [4, [[], [], []], "received,received,received"],
    // (what settles can be what was passed, and then what is left was not)
    [4, [[], [], [5, 4], []], "received,received,received,deferred receipt"], [4, [[], [], [0, 1], []], "received,received,received,deferred receipt"], [4, [[], [], [0, 1, 2, 3], []], "received,received,received,received"],
  ] as [number, number[][], string][]) { runs++; const bad = await shownOutOfOrder(mod, order, queue, settled, want, tmp); if (bad) return { bad, runs }; }
  for (const by of ["settlement", "step", "error"] as const) { runs++; const bad = await notStored(mod, by, tmp); if (bad) return { bad, runs }; }
  for (const [by, durable] of [["log", true], ["unit", true], ["unit", false], ["cut", true], ["cut", false], ["schedule", true], ["schedule", false]] as const) { runs++; const bad = await notLost(mod, by, durable, tmp); if (bad) return { bad, runs }; }
  for (const host of HOSTS) for (const by of ["settlement", "step"] as const) { runs++; const bad = await refusedTimer(mod, host, by, tmp); if (bad) return { bad, runs }; }
  for (const by of ["settlement", "step"] as const) { runs++; const bad = await oneRefused(mod, by, tmp); if (bad) return { bad, runs }; }
  for (const by of ["settlement", "operator", "step", "kept step"] as const) { runs++; const bad = await cutEnd(mod, by, tmp); if (bad) return { bad, runs }; }
  for (const durable of [false, true]) { runs++; const bad = await gaveUp(mod, durable, tmp); if (bad) return { bad, runs }; }
  for (const kind of ["say", "front", "timer"] as const) for (const durable of [false, true]) {
    runs += 2;
    const bad = (kind === "front" ? null : await tooMany(mod, kind, durable, tmp)) ?? await overHttp(mod, kind, durable, tmp);
    if (bad) return { bad, runs };
  }
  // (else no step here waits for more than one settlement)
  return { bad: most > 1 ? null : "the room of a broker: the first settlement gives room to every step", runs };
}

