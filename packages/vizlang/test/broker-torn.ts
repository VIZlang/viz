// A step that an error of the runtime itself cuts while it writes the instance (docs/design/f9-redelivery-proof.md 9.4, "A step that is cut"): a part of test/broker-units.ts.
// The error is thrown at each internal call in turn, once, in the step of a broker's second delivery, in the one of a timer, in a settlement and in the operator's own; then the host goes on: the same delivery again, and another message.
// Whatever the call was, everything that the second delivery makes is handed over, and nothing stays stuck.
import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import http from "node:http";
import ts from "typescript";
import { load, loadGenerated } from "../../../test/conformance/harness.js";
import { generateTs } from "../src/gen/ts.js";
import type * as DurT from "../src/runtime/durable/index.js";
import type { CrossMod } from "./broker-cross.js";

const SVC = "type K = opaque contract D { key m: K message Job message More message Ack message Nack queue 2 protocol { initial R R ? Job -> W W ! More -> W W ! Ack -> E W ! Nack -> R } } contract O { message Out queue 9 protocol { initial I I ? Out -> I } } service S { provides a: D max 1 requires o: O external ok(): bool time { timer lag 1ms } faults { redeliver on a, dead_letter 2 on a } }";
const COMP = "component C for S per m: K { timer T on a?Job { send o!Out send a!More if ok() { send a!Ack } else { send a!Nack } start T after 5ms } on T { send o!Out } }";
type Cutting = "delivery" | "timer" | "settlement" | "operator";
class Cut extends RangeError {}

/** Waits for `is`, and says whether it came. How long a machine takes is no fault: the wait ends once nothing that the test counts (`moves`) has
 *  moved for longer than the adapter's own deadline of a try (10 s: a connection may hang that long, and the unit is handed again then), and at two minutes, for what moves for ever */
export const comes = async (is: () => boolean, moves: () => number = () => 0): Promise<boolean> => {
  const from = performance.now();
  for (let at = from, seen = moves(), turns = 0; !is(); turns++) {
    const now = performance.now(), n = moves();
    if (n !== seen) { seen = n; at = now; turns = 0; }
    if ((turns > 200 && now - at > 12_000) || now - from > 120_000) return false;
    await new Promise((go) => { setTimeout(go, 5); });
  }
  return true;
};

export async function brokerTorn(mod: CrossMod, tmp: string, every: number): Promise<{ bad: string | null; runs: number }> {
  const gen = await loadGenerated(load(SVC, COMP), tmp, "torn") as never;
  let armed = false, count = 0, at = 0, where = "";
  // each function of the two runtimes counts its calls while a step is armed
  const undo: (() => void)[] = [];
  for (const [C, name] of [[mod.D.DurableRuntime, "DurableRuntime"], [mod.R.Runtime, "Runtime"]] as const) {
    const on = C.prototype as unknown as Record<string, unknown>;
    for (const k of Object.getOwnPropertyNames(on)) {
      const d = Object.getOwnPropertyDescriptor(on, k)!, f = d.value as unknown;
      if (k === "constructor" || typeof f !== "function") continue;
      undo.push(() => { Object.defineProperty(on, k, d); });
      on[k] = function (this: unknown, ...a: unknown[]) { if (armed && ++count === at) { where = `${name}.${k}`; throw new Cut(FULL); } return (f as (...x: unknown[]) => unknown).apply(this, a); };
    }
  }
  /** the error at call `n` of the step `cut`: how many calls the step makes, and what is wrong after it */
  const run = (n: number, cut: Cutting): { calls: number; bad: string | null } => {
    count = 0; at = n; where = "";
    let now = 1_000, ok = false;
    const hs: DurT.HandOff[] = [], timers: Parameters<NonNullable<DurT.DurableOptions["schedule"]>>[0][] = [], had: string[] = [], refused: string[] = [];
    const rt = new mod.D.DurableRuntime(gen, { store: new mod.S.MemoryStore(), generation: 1, outside: () => true, copies: () => false, onUnknown: () => {}, externals: { ok: () => ok }, clock: () => now, schedule: (t: (typeof timers)[number]) => { timers.push(t); },
      unschedule: () => {}, onBreach: () => {}, onNotice: () => {}, onViolation: (_e: string, v: { kind: string }) => { refused.push(v.kind); }, onError: () => {}, transport: (h: DurT.HandOff) => { hs.push(h); } } as never);
    // (the host sees each error, and goes on)
    const quiet = (f: () => void) => { try { f(); } catch { /* told, and not the end of it */ } };
    const named = (m: DurT.HandOff["messages"][number]) => `${m.port}!${m.msg}${m.answers?.receipt ? ` ${m.answers.receipt}` : ""}`;
    const flush = () => { for (let h = hs.shift(), k = 0; h && k < 60; h = hs.shift(), k++) { const x = h; quiet(() => { x.done("taken"); }); for (const m of x.messages) had.push(named(m)); } };
    const job = (id: string, delivery: number) => rt.receive("#k", "a", "Job", [], { id, key: "#k", delivery, receipt: `${id}.${delivery}`, retry: true } as never);
    const step = (is: Cutting, f: () => void) => { armed = is === cut; quiet(f); armed = false; };
    rt.start();
    job("j", 1); flush(); ok = true;
    step("delivery", () => { job("j", 2); });
    // (the message at the head of the queue settles, by the answer of its receiver or by the operator's word: one that is cut is handed again)
    if (cut === "settlement") { const h = hs.shift()!; let done = false; step(cut, () => { h.done("taken"); done = true; }); for (const m of h.messages) if (done) had.push(named(m)); }
    if (cut === "operator") { const h = hs[0]; let done = false; step(cut, () => { rt.settleUnit("#k", { unit: h.unit, as: "taken", reason: "seen there", log: () => {} }); done = true; }); if (done) { hs.shift(); for (const m of h.messages) had.push(named(m)); } }
    now = 1_005;
    const fire = () => { const t = timers.at(-1); if (t && "timer" in t) rt.fire("#k", t.timer, t.generation, t.key); };
    step("timer", fire);
    const calls = count;
    // (the host fires again what it could not: a timer that has fired is discarded)
    quiet(fire);
    for (let k = 0; k < 4; k++) { quiet(() => { rt.wake("#k"); }); quiet(() => { rt.tick("#k"); }); flush(); }
    quiet(() => { job("j", 2); }); flush();
    now = 2_000;
    let next = "threw";
    quiet(() => { next = job("l", 1).outcome; });
    for (let k = 0; k < 4; k++) { quiet(() => { rt.wake("#k"); }); flush(); }
    const outs = had.filter((x) => x === "o!Out").length, is = next !== "received" ? `the next message is ${next}` : refused.length ? `the host is told ${refused.join()}` : !had.includes("a!Ack j.2") ? "the Ack of the second delivery is never handed over" : outs < 4 ? `${outs} messages of 4 are handed over on the other port` : null;
    return { calls, bad: is && `a step cut at call ${n} of its ${cut}, ${where}: ${is}` };
  };
  let runs = 0;
  try {
    for (const cut of ["delivery", "timer", "settlement", "operator"] as const) {
      const whole = run(Infinity, cut);
      if (whole.bad || whole.calls < 100) return { bad: whole.bad ?? `the ${cut} makes ${whole.calls} calls`, runs };
      for (let n = 1; n <= whole.calls; n += every) { runs++; const { bad } = run(n, cut); if (bad) return { bad, runs }; }
    }
  } finally { for (const f of undo) f(); }
  return { bad: null, runs };
}

// In process, without a store: the same for `Runtime` alone, at each entry that writes an instance. A step that was cut before the host had anything of it leaves the instance as it was, to the last field and in its exported form, and the same entry then
// makes the same answer, messages, ids and timers. One that was cut after that is done: the error has its answer (`takenDespite`), and nothing of it is missing.
const PER_BROKER = [SVC, COMP] as const;
const KEYED_BROKER = ["type K = opaque contract D { key m: K message Job message More message Ack message Nack queue 2 protocol { initial R R ? Job -> W W ! More -> W W ! Ack -> E W ! Nack -> R } } contract O { message Out queue 9 protocol { initial I I ? Out -> I } } service S { provides a: D max 2 requires o: O external ok(): bool time { timer lag 1ms } faults { redeliver on a, dead_letter 2 on a } }",
  "component C for S { timer T on a[k]?Job { send o!Out send a[k]!More if ok() { send a[k]!Ack } else { send a[k]!Nack } start T after 5ms } on T { send o!Out } }"] as const;
const CLAUSES = ["type Id = opaque contract Desk { key id: Id message Ask message Stop message Yes message Late message Bye protocol { initial I I ? Ask -> W W ! Yes -> I W ! Late -> I I ? Stop -> S S ! Bye -> E S ! Late -> E } request Ask -> Yes within 10ms else Late request Stop -> Bye within 5ms else Late } contract Bank { key exchange message Put message Ok message Slow queue 3 protocol { initial I I ? Put -> W W ! Ok -> E W after 6ms ! Slow -> E } } service S { provides cli: Desk max 2 requires bank: Bank time { timer lag 1ms } property soon: after cli?Ask respond cli!Yes within 20ms }",
  "component C for S { var who: Id var n: int[0..9] = 0 var busy: bool = false timer T on cli[k]?Ask { n = min(n + 1, 9) if busy { send cli[k]!Late } else { busy = true who = k send bank!Put start T after 8ms } } on cli[k]?Stop { send cli[k]!Bye } on bank?Ok { cancel T if busy { busy = false send cli[who]!Yes } } on bank?Slow { } on T { if busy { busy = false send cli[who]!Late } } }"] as const;
const PLAIN = ["contract D { message Inc(n: int[0..9]) message Done queue 2 protocol { initial I I ? Inc -> W W ! Done -> I } } contract P { key k: Id message Q message R queue 1 protocol { initial I I ? Q -> A A ! R -> E } } type Id = opaque service S { provides a: D dedup provides p: P max 2 time { timer lag 1ms } }",
  "component C for S { var x: int[0..9] = 0 timer T timer U on a?Inc(n) { x = n send a!Done start T after 5ms cancel U } on p[k]?Q { send p[k]!R cancel T start U after 7ms } on T { x = 0 } on U { x = 1 } }"] as const;
const FRESH = [CLAUSES[0].replace("key id: Id", "key fresh id: Id"), CLAUSES[1]] as const;
type Host = { rt: Any; name: (t: Any) => string; sent: Any[]; asked: Map<string, Any>; at: (now: number) => void; ok: (is: boolean) => void; /** the retention, which the host may lower */ keep?: { ids: number; records: number }; /** a message comes to another instance in the entry, and takes ids of its own where it is taken */ beside: boolean; /** the other instance, once its message is taken */ other?: string; notes: string[] };
type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
interface Local { name: string; src: readonly [string, string]; before: (h: Host) => void; cut: (h: Host) => unknown; /** the entry does not say whether its step was made: it is asked for again in any case */ mute?: true; /** while its component asks an external, a message comes to another instance */ beside?: true; /** the step makes a dead letter first, which is one of its own */ letter?: true; keep?: { ids: number; records: number } }
const get = (h: Host, port: string, msg: string, id: string, o: Any = {}, vals: unknown[] = []) => h.rt.receive("e", port, msg, vals, { id, ...o });
const settle = (h: Host, how = "taken", n = 0) => { const m = h.sent[n]; h.rt.settle("e", m.port, m.ref ?? m.id, how); };
const settled = (h: Host, how = "taken") => { while (h.sent.length) { settle(h, how); h.sent.shift(); } };
const fire = (h: Host) => { const t = [...h.asked.values()].at(-1); return h.rt.fire("e", t.timer, t.generation, t.key); };
const jobs = (name: string, src: readonly [string, string], key: string): Local[] => {
  const job = (h: Host, id: string, delivery: number, k = key) => get(h, "a", "Job", id, { key: k, delivery, receipt: `${id}.${delivery}` });
  const twice = (h: Host) => { job(h, "j", 1); settled(h); job(h, "j", 2); settled(h); };
  return [
    { name: `${name}: a first delivery`, src, before: () => {}, cut: (h) => job(h, "j", 1) },
    { name: `${name}: a second delivery`, src, before: (h) => { job(h, "j", 1); settled(h); h.ok(true); }, cut: (h) => job(h, "j", 2) },
    { name: `${name}: a delivery beside answers in flight`, src, before: (h) => { job(h, "j", 1); }, cut: (h) => job(h, "j", 2) },
    { name: `${name}: a delivery, and one of another instance beside it`, src, before: (h) => { job(h, "j", 1); settled(h); h.ok(true); }, cut: (h) => job(h, "j", 2), beside: true },
    { name: `${name}: a settlement while a timer waits for one`, src, before: (h) => { job(h, "j", 1); h.rt.waits.set("e", new Set(["T"])); }, cut: (h) => settle(h), mute: true },
    { name: `${name}: a delivery that shows a dead letter`, src, before: (h) => { twice(h); h.ok(true); }, cut: (h) => job(h, "l", 1), letter: true },
    { name: `${name}: a timer`, src, before: (h) => { job(h, "j", 1); settled(h); h.at(1_005); }, cut: fire },
    ...(["taken", "lost", "unknown"] as const).flatMap((how): Local[] => [0, 2].map((n) => ({ name: `${name}: a settlement, ${how}, of message ${n}`, src, before: (h) => { job(h, "j", 1); }, cut: (h) => settle(h, how, n), mute: true }))),
    ...(["taken", "lost", "unknown"] as const).flatMap((how): Local[] => [2, 5].map((n) => ({ name: `${name}: a settlement, ${how}, of message ${n} of two deliveries`, src, before: (h) => { job(h, "j", 1); job(h, "j", 2); }, cut: (h) => settle(h, how, n), mute: true }))),
    { name: `${name}: a report that asks for a timer again`, src, before: (h) => { twice(h); h.rt.instances.get("e").unasked = new Set(["T"]); h.asked.clear(); }, cut: (h) => h.rt.deadLetter("e", "a", "Job", [], { id: "j", key, delivery: 2 }) },
    { name: `${name}: a report of a dead letter`, src, before: twice, cut: (h) => h.rt.deadLetter("e", "a", "Job", [], { id: "j", key, delivery: 2 }) },
    { name: `${name}: a report of a message that never came`, src, before: () => {}, cut: (h) => h.rt.deadLetter("e", "a", "Job", [], { id: "z", key, delivery: 2 }) },
  ];
};
/** more messages of a broker than the port has conversations, each at rest after its Nack */
const RESTING: Local = { name: "keyed: a second delivery, of a message at rest between two others", src: KEYED_BROKER, before: (h) => { for (const k of ["1", "2", "3"]) { get(h, "a", "Job", `j${k}`, { key: `#${k}`, delivery: 1 }); settled(h); } }, cut: (h) => get(h, "a", "Job", "j2", { key: "#2", delivery: 2 }) };
const ask = (h: Host, id = "1", key = "#1", msg = "Ask") => get(h, "cli", msg, id, { key });
const LOCAL: Local[] = [
  ...jobs("per key", PER_BROKER, "#k"), ...jobs("keyed", KEYED_BROKER, "#k"), RESTING,
  { name: "a request", src: CLAUSES, before: () => {}, cut: (h) => ask(h) },
  { name: "a second request, of another client", src: CLAUSES, before: (h) => { ask(h); }, cut: (h) => ask(h, "2", "#2") },
  { name: "a request under an id used again", src: CLAUSES, before: (h) => { ask(h); }, cut: (h) => ask(h, "1", "#2") },
  { name: "a request answered at once", src: CLAUSES, before: () => {}, cut: (h) => ask(h, "s", "#1", "Stop") },
  { name: "a reply that answers a request", src: CLAUSES, before: (h) => { ask(h); settled(h); }, cut: (h) => get(h, "bank", "Ok", "b1", { key: KEYS.get(h) }) },
  { name: "a reply that comes before its request has settled", src: CLAUSES, before: (h) => { ask(h); }, cut: (h) => get(h, "bank", "Ok", "b1", { key: KEYS.get(h) }) },
  { name: "a timer that answers a request", src: CLAUSES, before: (h) => { ask(h); settled(h); h.at(1_008); }, cut: (h) => { const t = [...h.asked.values()].find((x) => x.timer === "T"); return h.rt.fire("e", "T", t.generation, t.key); } },
  { name: "a contract timeout", src: CLAUSES, before: (h) => { ask(h); settled(h); h.at(1_006); }, cut: (h) => { const t = [...h.asked.values()].find((x) => !("timer" in x)); return h.rt.timeout("e", t.port, t.msg, t.generation, t.key); } },
  { name: "a tick", src: CLAUSES, before: (h) => { ask(h); h.at(1_030); }, cut: (h) => h.rt.tick("e"), mute: true },
  { name: "a settlement of an exchange", src: CLAUSES, before: (h) => { ask(h); }, cut: (h) => settle(h), mute: true },
  { name: "a message on a dedup port", src: PLAIN, before: () => {}, cut: (h) => get(h, "a", "Inc", "1", {}, [3]) },
  { name: "a copy on a dedup port", src: PLAIN, before: (h) => { get(h, "a", "Inc", "1", {}, [3]); settled(h); }, cut: (h) => get(h, "a", "Inc", "1", {}, [3]) },
  { name: "a message where the ids kept are full", src: PLAIN, keep: { ids: 2, records: 2 }, before: (h) => { for (const k of ["1", "2", "3"]) { get(h, "a", "Inc", k, {}, [3]); settled(h); } }, cut: (h) => get(h, "a", "Inc", "4", {}, [4]) },
  { name: "a request with a used key, where the host keeps fewer records than before", src: FRESH, keep: { ids: 9, records: 9 }, before: (h) => { for (const k of ["1", "2", "3"]) ask(h, k, `#${k}`, "Stop"); h.keep!.records = 1; }, cut: (h) => ask(h, "4", "#1", "Stop"), mute: true },
  { name: "a message that shows the receipt of the reply before it", src: PLAIN, before: (h) => { get(h, "a", "Inc", "1", {}, [3]); }, cut: (h) => get(h, "a", "Inc", "2", {}, [4]) },
  { name: "a step that drops a timer and arms another", src: PLAIN, before: (h) => { get(h, "a", "Inc", "1", {}, [3]); settled(h); }, cut: (h) => get(h, "p", "Q", "q", { key: "#1" }) },
  { name: "a settlement on a keyed port", src: PLAIN, before: (h) => { get(h, "p", "Q", "q", { key: "#1" }); }, cut: (h) => settle(h), mute: true },
];
/** the messages of which one is taken after any entry of `LOCAL` */
const nextOf = ({ src }: Local): ((h: Host) => Any)[] => {
  if (src === PLAIN) return [(h) => get(h, "p", "Q", "next", { key: "#n" }), (h) => get(h, "a", "Inc", "next", {}, [5])];
  if (src === CLAUSES || src === FRESH) return ["#n", "#1"].map((key) => (h) => ask(h, "next", key));
  return [1, 2, 3].flatMap((delivery) => ["next", "j", "l"].map((id) => (h: Host) => get(h, "a", "Job", id, { key: src === KEYED_BROKER && id === "next" ? "#n" : "#k", delivery })));
};
/** the key of the exchange that a host's last message to the bank opened */
const KEYS = new WeakMap<Host, string>();

/** `inst` with all that it holds, in order, but for what is computed again and what is written as none in two ways */
function dump(x: unknown): unknown {
  if (x instanceof Map) return [...x].map(([k, v]) => [k, dump(v)]);
  if (x instanceof Set) return [...x];
  if (Array.isArray(x)) return x.map(dump);
  if (typeof x !== "object" || x === null) return x;
  return Object.fromEntries(Object.entries(x).filter(([k, v]) => v !== undefined && k !== "taken" && !(k === "unasked" && (v as Set<string>).size === 0)).sort(([k], [l]) => (k < l ? -1 : 1)).map(([k, v]) => [k, dump(v)]));
}

const FULL = "Maximum call stack size exceeded";
/** a dump without what the monitors saw, which stays where the step is undone */
const unseen = (x: string) => JSON.stringify(JSON.parse(x), (k, v: unknown) => (["late", "lagged", "told", "reused"].includes(k) ? undefined : v));
/** an answer, without its breaches: what an error leaves of their texts is in the notices */
const told = (x: string) => (x.startsWith("{") ? JSON.stringify({ ...(JSON.parse(x) as object), breach: undefined }) : x);
/** where two texts part */
const apart = (x: string, y: string) => { let n = 0; while (x[n] === y[n] && n < x.length) n++; return `${x.slice(Math.max(0, n - 90), n + 90)}, and not ${y.slice(Math.max(0, n - 90), n + 90)}`; };

/** what is wrong, or null. Each entry is cut at each call of a method of the runtime, at each use of a map, a set, an array or JSON until its step is done or undone, and by a stack that is full at each depth */
export async function stepTorn(mod: Pick<CrossMod, "R">, tmp: string, only = ""): Promise<{ bad: string | null; runs: number }> {
  const gens = new Map<readonly [string, string], never>();
  for (const [k, src] of [PER_BROKER, KEYED_BROKER, CLAUSES, FRESH, PLAIN].entries()) gens.set(src, await loadGenerated(load(src[0], src[1]), tmp, `local${k}`) as never);
  let armed = false, count = 0, at = 0, where = "", inside = false, over = false;
  const undo: (() => void)[] = [];
  const wrap = (on: Any, name: string, k: string, own: boolean) => {
    const d = Object.getOwnPropertyDescriptor(on, k)!, f = d.value as Any;
    if (k === "constructor" || typeof f !== "function") return;
    undo.push(() => { Object.defineProperty(on, k, d); });
    Object.defineProperty(on, k, { ...d, value: function (this: unknown, ...a: unknown[]) {
      if (armed && !inside && (own || !over)) {
        inside = true;
        try { if (++count === at) { where = `${name}.${k}`; throw new Cut(FULL); } } finally { inside = false; }
        // (these two find the room for what comes after them, or are what has it)
        if (own && k === "undone") over = true;
        if (own && k === "begins") over = false;
      }
      let ok = false;
      try { const r: unknown = Reflect.apply(f, this, a); ok = true; return r; } finally { if (armed && own && (k === "attempt" || (ok && k === "handsOver"))) over = true; }
    } });
  };
  const cutting = () => {
    const on = mod.R.Runtime.prototype;
    for (const k of Object.getOwnPropertyNames(on)) wrap(on, "Runtime", k, true);
    for (const k of ["set", "get", "has", "delete"]) wrap(Map.prototype, "Map", k, false);
    for (const k of ["add", "has"]) wrap(Set.prototype, "Set", k, false);
    for (const k of ["push", "map", "filter", "some", "find", "splice"]) wrap(Array.prototype, "Array", k, false);
    for (const k of ["parse", "stringify"]) wrap(JSON, "JSON", k, false);
  };
  const hosts = new Map<Local, () => Host>();
  /** a host at the entry of `c`: one runtime for all, since what it computes once, of the contracts of its peers, takes long. Its instance is a new one, and so are the ids that it gives */
  const open = (c: Local): Host => {
    if (hosts.has(c)) return hosts.get(c)!();
    let now = 1_000, ok = false;
    const sent: Any[] = [], asked = new Map<string, Any>();
    const name = (t: Any) => `${t.timer ?? `after ${t.port}`} ${t.key ?? ""}`;
    const other = () => {
      if (h.other) return;
      h.rt.receive("f", "a", "Job", [], { id: "f", key: "#f", delivery: 1 });
      const on = armed;
      armed = false;
      h.other = text(h, h.rt.exportInstance("f"));
      armed = on;
    };
    const keep = c.keep && { ...c.keep }, h: Host = { keep, name, notes: [], beside: !!c.beside, sent, asked, at: (x) => { now = x; }, ok: (x) => { ok = x; }, rt: new mod.R.Runtime(gens.get(c.src)!, { externals: { ok: () => { if (c.beside && ok) { ok = false; try { other(); } finally { ok = true; } } return ok; } }, clock: () => now, ...(keep ? { retention: keep } : {}), output: (m: Any) => { if (m.entity !== "e") return; sent.push(m); if (m.port === "bank") KEYS.set(h, m.key); }, onBreach: () => {}, onNotice: (x: string) => { h.notes.push(x); }, onViolation: () => {},
      schedule: (t: Any) => { if (t.entity === "e") asked.set(name(t), t); }, unschedule: (t: Any) => { asked.delete(name(t)); } } as never) };
    const again = () => {
      Object.assign(keep ?? {}, c.keep);
      for (const x of ["e", "f"]) h.rt.importInstance(x, null); h.other = undefined; h.rt.seq = h.rt.given = 0; h.rt.waits.clear();
      now = 1_000; ok = false; sent.length = h.notes.length = 0; asked.clear();
      c.before(h);
      return h;
    };
    hosts.set(c, again);
    again(); c.cut(h);
    return again();
  };
  const text = (h: Host, x: unknown) => JSON.stringify(x)?.split(h.rt.run as string).join("RUN").replace(h.beside ? /RUN:\d+/g : /$^/, "RUN") ?? "nothing";
  const full = (h: Host) => text(h, [dump(h.rt.instances.get("e")), h.rt.exportInstance("e"), [...h.rt.waits]]), held = (h: Host) => text(h, [h.sent, [...h.asked]]);
  let runs = 0, asksAgain = 0;
  /** what the entry gives that nothing cuts */
  const wholes = new Map<Local, { answer: string; done: string; made: string; sent: string }>();
  const whole = (c: Local) => {
    let x = wholes.get(c);
    if (!x) { const h = open(c), answer = text(h, c.cut(h)); wholes.set(c, x = { answer, done: full(h), made: held(h), sent: text(h, h.sent) }); }
    return x;
  };
  /** `run` calls the entry, which may be cut */
  const judge = (c: Local, how: string, run: (f: () => unknown) => unknown): string | null => {
    runs++;
    const { answer, done, made, sent } = whole(c), h = open(c), had = full(h), hands = held(h);
    let e: unknown, threw = false, got: unknown;
    try { got = run(() => c.cut(h)); } catch (x) { threw = true; e = x; }
    const at = `${c.name}, ${how}: `;
    if (threw && !(e instanceof RangeError) && !(e as { cause?: unknown }).cause) return `${at}the error is ${String(e)}`;
    if (h.other && text(h, h.rt.exportInstance("f")) !== h.other) return `${at}the other instance is not as its own step left it`;
    const its = threw ? h.rt.takenDespite("e", e) : undefined;
    // (an error in the code of the component is an answer: it refuses the step, which writes nothing)
    const refused = !threw && (got as Any)?.violation?.message === FULL;
    if (refused) got = c.cut(h);
    else if (threw && !its) {
      const is = full(h);
      if (c.mute ? unseen(is) !== unseen(had) && is !== done : !c.letter && had !== "[null,null,[]]" && unseen(is) !== unseen(had)) return `${at}the instance is not as it was: ${apart(unseen(is), unseen(had))}`;
      if (c.letter && (JSON.parse(is) as Any)[0].broker?.dead.length > (JSON.parse(had) as Any)[0].broker.dead.length && !h.notes.some((x) => x.includes("dead_letter_inferred"))) return `${at}no notice has the dead letter that was made: ${h.notes.join()}`;
      if (!c.mute && held(h) !== hands) return `${at}the host has ${held(h)} of a step that was undone`;
      try { got = c.cut(h); } catch (x) { return `${at}the same entry again throws ${String(x)}`; }
      if (c.letter) { const { inferred: _i, breach: _b, ...rest } = got as Any, { inferred: _j, breach: _c, ...want } = JSON.parse(answer); const same = (x: Any) => text(h, { ...x, events: undefined }); if (same(rest) !== same(want)) return `${at}the same entry again answers ${text(h, got)}, not ${answer}`; }
    }
    if (!c.letter && !c.mute && told(text(h, its ?? got)) !== told(answer)) return `${at}the answer is not the same: ${apart(text(h, its ?? got), answer)}`;
    if (text(h, h.sent) !== sent) return `${at}the host has the messages ${text(h, h.sent)}, not ${sent}`;
    const inst = h.rt.instances.get("e"), due = [...inst.due.values()] as Any[], unasked = [...inst.unasked ?? []].map((n: Any) => h.name(inst.due.get(n)));
    // (where all that asks for the timers is cut, the host may keep one that was dropped: it is discarded when it fires)
    if (where === "Runtime.arms") for (const [n, t] of h.asked) if (!due.some((x) => x.generation === t.generation && x.at === t.at)) h.asked.delete(n);
    const but = (x: Any) => JSON.stringify([x[0], x[1].filter(([n]: Any) => !unasked.includes(n))]);
    if (but(JSON.parse(held(h))) !== but(JSON.parse(made))) return `${at}the host has ${held(h)}, not ${made}, and is not asked for ${unasked.join()}`;
    inst.unasked?.clear();
    const is = full(h);
    if (is !== done) return `${at}the instance is not as after the step: ${apart(is, done)}`;
    if (!unasked.length) return null;
    // a timer that the host was not asked for is asked for by the next step
    inst.unasked = new Set([...inst.due].filter(([, t]: Any) => unasked.includes(h.name(t))).map(([n]: Any) => n));
    settled(h);
    for (const n of unasked) h.asked.delete(n);
    const next = nextOf(c).some((f) => { try { return ["received", "replayed"].includes(f(h)?.outcome); } catch { return false; } });
    if (!next) return `${at}no step follows, so nothing shows that ${unasked.join()} is asked for`;
    for (const t of h.rt.instances.get("e").due.values()) if (unasked.includes(h.name(t)) && h.asked.get(h.name(t))?.generation !== t.generation) return `${at}the next step does not ask for ${h.name(t)}`;
    if (unasked.some((n) => h.asked.has(n))) asksAgain++;
    return null;
  };
  let bad: string | null = null;
  const cases = LOCAL.filter((c) => c.name.includes(only));
  try {
    cutting();
    for (const c of cases) {
      let calls = 0;
      whole(c);
      const cut = (n: number) => judge(c, `cut at use ${n}`, (f) => { count = 0; at = n; where = ""; over = false; armed = true; try { return f(); } finally { armed = false; calls = count; } });
      bad = cut(Infinity);
      const all = calls;
      if (!bad && all < 20) bad = `${c.name} makes ${all} calls`;
      for (let n = 1; !bad && n <= all; n++) { bad = cut(n); if (bad) bad = `${bad} (${where})`; }
      if (bad) return { bad, runs };
    }
  } finally { armed = false; for (const f of undo.reverse()) f(); }
  // a stack that is full, for real: the entry is called with ever more of it left, until it has enough
  const deep = (n: number, f: () => unknown): unknown => (n === 0 ? f() : deep(n - 1, f));
  for (const c of cases) {
    judge(c, "", (f) => f());
    const fits = (n: number) => { try { deep(n, () => 0); return true; } catch { return false; } };
    let top = 1_000;
    while (fits(top + 100)) top += 100;
    let enough = 0;
    for (let n = top; n > 0 && enough < 3 && !bad; n -= 2) {
      let reached = false, threw = true;
      bad = judge(c, `with a stack that is full after ${n} calls`, (f) => { const r = deep(n, () => { reached = true; return f(); }); threw = false; return r; });
      if (reached && !threw) enough++;
    }
    if (bad) return { bad, runs };
  }
  if (!only && !asksAgain) return { bad: "no cut left a timer for the next step to ask for", runs };
  return { bad: null, runs };
}

// A walk of many entries, each cut once at the last moment before its step is done, when all that it writes is written. What it wrote is put back, each breach is told once, and the runtime goes on as another one, `whole`, that nothing cuts.
const later = (faults: string, o: { loose?: true; more?: true; undo?: true; dedup?: true; /** after its Ack the component waits for a last message, 1 s at most */ last?: true } = {}) => [`type K = opaque type B = opaque contract D { key m: K message Job(b: B) message Ack message Nack message More${o.last ? " message Fin message Late" : ""} queue 6${o.loose ? " order none" : ""} protocol { initial R R ? Job -> W W ! More -> W W ! Ack -> ${o.undo ? "U U ! Nack -> R" : o.last ? "F F ? Fin -> E F after 1s ? Late -> E" : "E"} W ! Nack -> R } } contract Ctl { message Go(m: K) message Ok protocol { initial I I ? Go -> A A ! Ok -> I } } service S { provides jobs: D${o.dedup ? " dedup" : ""} max 3 provides ctl: Ctl external ack(m: K): bool external nack(m: K): bool ${o.last ? "time { timer lag 1ms } " : ""}faults { ${faults} } }`,
  `component C for S { on jobs[m]?Job(b) { ${o.more ? "send jobs[m]!More " : ""}if ack(m) { send jobs[m]!Ack${o.undo ? " if nack(m) { send jobs[m]!Nack }" : ""} } else { if nack(m) { send jobs[m]!Nack } } } on ctl?Go(m) { if ack(m) { send jobs[m]!Ack } else { send jobs[m]!Nack } send ctl!Ok }${o.last ? " on jobs[m]?Fin { } on jobs[m]?Late { }" : ""} }`] as const;
/** a request port with a fresh key beside a dedup port: a refusal, which makes no step, drops the records past the retention that the host has lowered */
const BESIDE = [`contract Note { message Inc message Done protocol { initial I I ? Inc -> W W ! Done -> I } } ${FRESH[0].replace("provides cli", "provides a: Note dedup provides cli")}`, FRESH[1].replace("var who", "var n2: bool = false var who").replace("on cli[k]?Stop", "on a?Inc { n2 = true send a!Done } on cli[k]?Stop")] as const;
const DATED = ["type Day = date 1d in @2026-01-01 .. @2026-01-02 zone +00:00 contract Desk { message Ask message Yes message Late protocol { initial I I ? Ask -> W W ! Yes -> I W ! Late -> I } request Ask -> Yes within 1d else Late } contract Tick { message Go protocol { initial I I ? Go -> I } } service S { provides cli: Desk provides tick: Tick time { timer lag 1ms } }",
  "component C for S { var d: Day on cli?Ask { d = now(Day) send cli!Yes } on tick?Go { d = now(Day) } }"] as const;
interface Walk { name: string; src: readonly [string, string]; keep?: { ids: number; records: number }; /** the host sets another retention at times */ keeps?: true; from?: number; /** its first moves, before the random ones */ first?: ((h: Walker) => () => unknown)[]; moves: (h: Walker, pick: (n: number) => number) => () => unknown }
interface Walker { /** the last delivery of a job */ last?: { id: string; enq: { enqueued?: string }; at: { delivery?: number } }; keep?: { ids: number; records: number }; rt: Any; sent: Any[]; asked: Map<string, Any>; says: { ack: unknown; nack: unknown }; now: number; told: string[] }
/** the settlement of a message that is in flight, and a timer: what any host has */
const common = (h: Walker, pick: (n: number) => number): (() => unknown) => {
  const t = [...h.asked.values()], n = pick(h.sent.length + t.length);
  if (n < h.sent.length) { const m = h.sent[n], how = ["taken", "taken", "lost", "unknown"][pick(4)]; h.sent.splice(n, 1); return () => h.rt.settle("e", m.port, m.ref ?? m.id, how); }
  const x = t[n - h.sent.length];
  if (!x) return () => null;
  h.now = Math.max(h.now, x.at);
  return () => ("timer" in x ? h.rt.fire("e", x.timer, x.generation, x.key) : h.rt.timeout("e", x.port, x.msg, x.generation, x.key));
};
const broker = (name: string, faults: string, o: Parameters<typeof later>[1] = {}, keep?: Walk["keep"]): Walk => ({ name: `a broker with ${name}`, src: later(faults, o), ...(keep ? { keep } : {}), moves: (h, pick) => {
  const does = pick(10);
  let id = `j${pick(3)}`, enq = pick(3) ? { enqueued: `e${id}${pick(2)}` } : {}, at: { delivery?: number } = pick(5) || faults.includes("dead_letter") ? { delivery: 1 + pick(3) } : {};
  const key = pick(5) ? "#k" : "#l", body = [pick(6) ? "#b" : "#c"];
  // (a broker sends again, with the next count, more often than it does anything else)
  if (h.last && pick(3)) { ({ id, enq } = h.last); at = { delivery: (h.last.at.delivery ?? 0) + 1 }; }
  if (does < 4) h.last = { id, enq, at };
  Object.assign(h.says, { ack: pick(12) ? pick(3) === 0 : 7, nack: pick(2) === 0 });
  return does < 4 ? () => h.rt.receive("e", "jobs", "Job", body, { id, key, ...at, ...enq }) : does < 5 && faults.includes("dead_letter") ? () => h.rt.deadLetter("e", "jobs", "Job", body, { id, key, delivery: 2, ...enq }) : o.last && does < 6 ? () => h.rt.receive("e", "jobs", "Fin", [], { id: `f${id}`, key }) : does < 7 ? () => h.rt.receive("e", "ctl", "Go", [key], {}) : common(h, pick);
} });
/** the Ack of a job is settled with no word of what became of it, and then the wait after it ends the conversation */
const UNTOLD: Walk["first"] = [
  (h) => { h.says.ack = true; return () => h.rt.receive("e", "jobs", "Job", ["#b"], { id: "j", key: "#k", delivery: 1 }); },
  (h) => { const m = h.sent.shift(); return () => h.rt.settle("e", "jobs", m.id, "unknown"); },
  (h) => { const [t] = h.asked.values(); h.now = t.at; return () => h.rt.timeout("e", t.port, t.msg, t.generation, t.key); },
];
/** the `Ack` of a delivery is refused once another one of the message made a step that sent none, and which the broker gave no name: nobody can say then that it is of the same enqueue, so the message still has the mark of that `Ack` */
const UNNAMED: Walk["first"] = [
  (h) => { h.says.ack = true; return () => h.rt.receive("e", "jobs", "Job", ["#b"], { id: "j", key: "#k", delivery: 1 }); },
  (h) => { const m = h.sent.shift(); return () => h.rt.settle("e", "jobs", m.id, "lost"); },
  (h) => () => h.rt.deadLetter("e", "jobs", "Job", ["#b"], { id: "j", key: "#k", reason: "purged" }),
  (h) => { h.says.ack = true; return () => h.rt.receive("e", "jobs", "Job", ["#b"], { id: "j", key: "#k", delivery: 1, enqueued: "e" }); },
  (h) => { h.says.ack = h.says.nack = false; return () => h.rt.receive("e", "jobs", "Job", ["#b"], { id: "j", key: "#k", delivery: 2 }); },
  (h) => { const m = h.sent.shift(); return () => h.rt.settle("e", "jobs", m.id, "lost"); },
  (h) => () => h.rt.deadLetter("e", "jobs", "Job", ["#b"], { id: "j", key: "#k", delivery: 2, enqueued: "e" }),
];
const WALKS: Walk[] = [
  broker("a limit", "redeliver on jobs, dead_letter 2 on jobs"), broker("no limit", "redeliver on jobs"), broker("loss", "redeliver on jobs, dead_letter 2 on jobs, loss 1 on jobs"), broker("dup", "redeliver on jobs, dead_letter 2 on jobs, dup 1 on jobs"),
  { ...broker("loss, and a delivery that has no name", "redeliver on jobs, dead_letter 2 on jobs, loss 1 on jobs"), first: UNNAMED },
  broker("no order", "redeliver on jobs, dead_letter 2 on jobs", { loose: true }), broker("a More before each answer", "redeliver on jobs, dead_letter 2 on jobs", { more: true }), broker("a Nack after each Ack", "redeliver on jobs, dead_letter 2 on jobs", { undo: true }), broker("no order and a Nack after each Ack", "redeliver on jobs, dead_letter 2 on jobs", { undo: true, loose: true }), { ...broker("a wait after the Ack", "redeliver on jobs, dead_letter 2 on jobs", { last: true }), first: UNTOLD },
  broker("dedup", "redeliver on jobs, dead_letter 2 on jobs", { dedup: true }, { ids: 3, records: 1 }),
  { name: "ports without a broker", src: PLAIN, keep: { ids: 4, records: 1 }, moves: (h, pick) => { const n = pick(8), does = pick(5); return does < 2 ? () => h.rt.receive("e", "a", "Inc", [n], { id: `i${n}` }) : does < 3 ? () => h.rt.receive("e", "p", "Q", [], { id: `q${n}`, key: `#${n}` }) : common(h, pick); } },
  ...[["requests", CLAUSES], ["requests with a fresh key", FRESH]].map(([name, src]): Walk => ({ name: name as string, src: src as typeof CLAUSES, keep: { ids: 6, records: 6 }, moves: (h, pick) => {
    const n = pick(9), does = pick(8), key = `#${pick(6) ? n : 1}`, bank = [...h.sent].reverse().find((m) => m.port === "bank");
    return does < 4 ? () => h.rt.receive("e", "cli", does < 2 ? "Ask" : "Stop", [], { id: `r${n}`, key }) : does < 5 && bank ? () => h.rt.receive("e", "bank", "Ok", [], { id: `b${bank.key}`, key: bank.key }) : common(h, pick);
  } })),
  { name: "requests beside a dedup port", src: BESIDE, keep: { ids: 6, records: 6 }, keeps: true, moves: (h, pick) => { const n = pick(9), does = pick(8); return does < 3 ? () => h.rt.receive("e", "a", "Inc", [], { id: `i${n}` }) : does < 6 ? () => h.rt.receive("e", "cli", "Stop", [], { id: `r${n}`, key: `#${n % 3}` }) : common(h, pick); } },
  ...["2026-01-01T23:59:58Z", "2026-01-02"].map((from): Walk => ({ name: `requests at the end of the dates, from ${from}`, src: DATED, from: Date.parse(from), moves: (h, pick) => { h.now += pick(8) ? 0 : 1_000; const id = `d${pick(9)}`; return pick(4) ? () => h.rt.receive("e", "cli", "Ask", [], { id }) : pick(2) ? () => h.rt.receive("e", "tick", "Go", [], {}) : common(h, pick); } })),
];
/** what an entry observed, which stays where its step is undone: fields of the instance, and of what it holds */
const OBSERVED = Object.fromEntries(["late", "lagged", "made", "past", "origin", "outside", "tz", "obs", "rules"].map((f) => [f, undefined])), SEEN = new Set(["told", "reused", "end"]);
export async function walkTorn(mod: Pick<CrossMod, "R">, tmp: string, seeds = 10, moves = 120): Promise<{ bad: string | null; runs: number; did: Map<string, number> }> {
  const on = mod.R.Runtime.prototype as Any, was = on.handsOver, did = new Map<string, number>();
  let armed = false, runs = 0;
  on.handsOver = function (this: unknown, hold: Any) { if (armed && hold.undo) { armed = false; throw new Cut(FULL); } return was.call(this, hold); };
  try {
    for (const [k, w] of WALKS.entries()) {
      const gen = await loadGenerated(load(w.src[0], w.src[1]), tmp, `walk${k}`) as never;
      for (let seed = 1; seed <= seeds; seed++) {
        const host = (): Walker => {
          const h: Walker = { ...(w.keep ? { keep: { ...w.keep } } : {}), rt: null, sent: [], asked: new Map(), says: { ack: false, nack: false }, now: w.from ?? 1_000, told: [] }, name = (t: Any) => `${t.timer ?? `after ${t.port}`} ${t.key ?? ""}`;
          h.rt = new mod.R.Runtime(gen, { externals: { ack: () => h.says.ack, nack: () => h.says.nack }, clock: () => h.now, ...(h.keep ? { retention: h.keep } : {}), output: (m: Any) => { h.sent.push(m); }, schedule: (t: Any) => { h.asked.set(name(t), t); }, unschedule: (t: Any) => { h.asked.delete(name(t)); }, onBreach: (_e: string, b: string[]) => { h.told.push(...b); }, onNotice: () => {}, onViolation: () => {} } as never);
          return h;
        };
        const cut = host(), whole = host(), text = (h: Walker, x: unknown) => JSON.stringify(x, (f, v: Any) => (SEEN.has(f) || (f === "rr" && !v?.x.length && !v?.pend.length) ? undefined : v))?.split(h.rt.run as string).join("RUN") ?? "nothing";
        const full = (h: Walker) => text(h, [{ ...(dump(h.rt.instances.get("e")) as object | undefined), ...OBSERVED }, [...h.rt.waits], h.rt.seq]);
        let state = seed * 7919 + k;
        const from = (at: { x: number }) => (n: number) => { at.x = (Math.imul(at.x, 1103515245) + 12345) & 0x7fffffff; return n ? (at.x >>> 8) % n : 0; };
        const made = (f: () => unknown) => { try { return { got: f(), e: undefined }; } catch (e) { return { got: undefined, e }; } };
        for (let n = 1; n <= moves; n++) {
          const one = { x: state }, two = { x: state }, fixed = w.first?.[n - 1], move = fixed ? fixed(cut) : w.moves(cut, from(one)), same = fixed ? fixed(whole) : w.moves(whole, from(two)), at = `a walk, ${w.name}, ${seed}, move ${n}: `;
          state = one.x + n;
          if (w.keeps) for (const h of [cut, whole]) h.keep!.records = 1 + (n % 5);
          const had = cut.rt.instances.has("e") ? full(cut) : null, sent = cut.sent.length;
          cut.told.length = whole.told.length = 0;
          armed = true;
          const first = made(move), was = !armed;
          armed = false;
          let got = first;
          if (was) {
            runs++;
            if (!first.e) return { bad: `${at}the cut gives ${text(cut, first.got)}`, runs, did };
            if (had !== null && full(cut) !== had) return { bad: `${at}the instance is not as it was: ${apart(full(cut), had)}`, runs, did };
            if (cut.sent.length !== sent) return { bad: `${at}the host has something of a step that was undone`, runs, did };
            got = made(move);
          }
          const want = made(same), of = (h: Walker, x: typeof got) => (x.e ? String(x.e) : text(h, { ...(x.got as object), breach: undefined }));
          if (of(cut, got) !== of(whole, want)) return { bad: `${at}the answer is not the same: ${apart(of(cut, got), of(whole, want))}`, runs, did };
          if (full(cut) !== full(whole)) return { bad: `${at}the instance is not as after the step: ${apart(full(cut), full(whole))}`, runs, did };
          const told = (h: Walker) => text(h, [...h.told].sort());
          if (told(cut) !== told(whole)) return { bad: `${at}the breaches are ${told(cut)}, and not ${told(whole)}`, runs, did };
          const what = `${w.name}: ${want.e ? String(want.e).slice(0, 60) : String((want.got as Any)?.outcome ?? "none")}`;
          did.set(what, (did.get(what) ?? 0) + 1);
        }
      }
    }
  } finally { on.handsOver = was; }
  return { bad: null, runs, did };
}

const ENDS = ["type K = opaque contract D { key m: K message Job message Ack message Nack queue 2 protocol { initial R R ? Job -> W W ! Ack -> E W ! Nack -> R } } service S { provides jobs: D max 1 time { timer lag 1ms } external ok(): bool faults { redeliver on jobs } }",
  "component C for S per m: K { var n: bool = false var last: bool = false timer T on jobs?Job { n = true start T after 5ms } on T { if n { n = false last = ok() send jobs!Ack } } }"] as const;
const AT_ONCE = [ENDS[0], "component C for S per m: K { var n: bool = false timer T on jobs?Job { n = ok() start T after 5ms send jobs!Ack } on T { n = false } }"] as const;
const js = (text: string) => ts.transpileModule(text, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
/** The JavaScript of `src`, a copy of the sources, in `out`: a process that runs it starts in a moment */
function compiled(src: string, out: string): void {
  for (const f of fs.readdirSync(src, { recursive: true, encoding: "utf8" })) if (f.endsWith(".ts") && !f.endsWith(".d.ts")) {
    const to = path.join(out, `${f.slice(0, -3)}.js`);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.writeFileSync(to, js(fs.readFileSync(path.join(src, f), "utf8")));
  }
}
/** the KB of stack that are left: fewer than an entry asks for, as many, and more */
const DEPTHS = [8, 16, 18, 24, 32, 41, 48, 56, 63.5, 64.5, 65, 65.5, 66, 66.5, 67, 70, 80];
/** A stack that is full for real, with `kb` KB left where the host calls the runtime: an entry that throws has made nothing, or says what it made (`takenDespite`), and the `Ack` goes out once. Each depth has a process of its own */
export async function stackTorn(src: string, tmp: string, depths = DEPTHS): Promise<{ bad: string | null; runs: number }> {
  const dir = fs.mkdtempSync(path.join(tmp, "stack-")), out = path.join(dir, "js"), url = (f: string) => pathToFileURL(f).href;
  fs.writeFileSync(path.join(dir, "package.json"), '{ "type": "module" }');
  compiled(src, out);
  const gens = new Map<string, string>();
  for (const [name, x] of [["fire", ENDS], ["deliver", AT_ONCE]] as const) { const f = path.join(dir, `${name}.js`), { service, component, serviceSrc, componentSrc } = load(x[0], x[1]); fs.writeFileSync(f, js(generateTs(service, component, { runtime: url(path.join(out, "runtime", "index.js")), sources: { service: serviceSrc, component: componentSrc } }))); gens.set(name, url(f)); }
  const all = depths.flatMap((kb) => ["fire", "deliver"].flatMap((entry) => [["process"], ["process", "cut"], ["stored"], ...(entry === "deliver" ? [["http"]] : [])].map((how) => [String(kb), entry, ...how]))), bads: string[] = [];
  let runs = 0;
  const one = async ([kb, entry, ...how]: string[]) => {
    const said = await new Promise<string>((go) => { execFile(process.execPath, [path.join(path.dirname(fileURLToPath(import.meta.url)), "full-stack.mjs"), url(out + path.sep), gens.get(entry)!, kb, entry, ...how], (e, stdout, stderr) => { go(stdout || `${String(e)} ${stderr}`); }); });
    runs++;
    const x = said.startsWith("{") ? JSON.parse(said) as { first: string; taken?: string; again?: string; torn: boolean; sent: string[]; flying: number } : null;
    const acks = x?.sent.filter((m) => m === "Ack").length;
    if (!x || x.torn || x.flying || acks !== 1 || (x.again ?? x.taken ?? x.first) !== "received") bads.push(`${entry}, ${how.join()}, with ${kb} KB of stack left: ${said.trim().slice(0, 400)}`);
  };
  const queue = [...all];
  await Promise.all([1, 2, 3, 4].map(async () => { for (let x = queue.shift(); x; x = queue.shift()) await one(x); }));
  return { bad: bads.length ? `${bads.length} of ${runs}: ${bads.sort()[0]}` : null, runs };
}

const WAITS = ["contract D { message Go queue 2 protocol { initial I I ? Go -> I } } contract N { message Did queue 9 protocol { initial I I ? Did -> I } } service S { provides a: D requires n: N }", "component C for S { on a?Go { send n!Did } }"] as const;
/** `serveDurable`: an answer that settles nothing and leaves its unit to a later try: no connection (`unsent`), no answer (`unknown`), a deferral, and a refusal after an attempt that may have arrived (`lost`). An error of the runtime itself comes at each
 *  internal call of such an answer, and at the one after it too (`row`): while the publisher is let go, while the unit is held, and while the next try is planned. No other entry comes, and each unit is taken, once. Where the next try was asked for before the error, nothing is owed.
 *  A receiver that asks for a long wait (`held`): no timer is left but those of the units that wait still. A receiver that is slow (`handed`), and the error at each call of the step from its hand-off on: no unit is on its way twice at one time.
 *  And an error at each call of the mark itself: the next mark has the instance woken */
export async function waitTorn(mod: Pick<CrossMod, "R" | "D"> & { H: Any; S: Any }, tmp: string): Promise<{ bad: string | null; runs: number }> {
  const gen = await loadGenerated(load(...WAITS), tmp, "waits"), back: (() => void)[] = [], tell = console.error, seen = new Map<string, number>(), got = new Map<string, number>(), owed = new Map<string, number>(), asked = new Set<string>(), flying = new Map<string, number>(), twice = new Set<string>(), long = new Set<unknown>(), own: Record<string, () => void> = {}, timers = { set: globalThis.setTimeout, clear: globalThis.clearTimeout };
  let armed = false, inside = false, count = 0, at = 0, row = 1, where = "", its = "", after = false, moves = 0, runs = 0;
  const apart = <T>(f: () => T): T => { const was = inside; inside = true; try { return f(); } finally { inside = was; } };
  const wrap = (x: Any, name: string, k: string) => {
    const d = Object.getOwnPropertyDescriptor(x, k)!, f = d.value as Any;
    if (k === "constructor" || typeof f !== "function") return;
    back.push(() => { Object.defineProperty(x, k, d); });
    Object.defineProperty(x, k, { ...d, value: function (this: unknown, ...a: unknown[]) {
      if (armed && !inside) { inside = true; const hit = ++count >= at; if (hit) { if (!where) after = asked.has(its); where ||= `${name}.${k}`; armed = count < at + row - 1; } inside = false; if (hit) throw new Cut(FULL); }
      return Reflect.apply(f, this, a) as unknown;
    } });
  };
  const kept = new mod.S.MemoryStore(), store = new Proxy(kept, { get: (_o, k) => { const f = kept[k]; return typeof f !== "function" ? f : (...a: unknown[]) => { const was = inside; inside = true; try { return f.apply(kept, a); } finally { inside = was; } }; } });
  // (the peer hangs up on the first try of an instance, or defers it, as its name says; for `unsent` it is not there)
  let peer: http.Server, port = 0;
  const up = async () => {
    peer = http.createServer((q, r) => { q.resume(); q.on("end", () => {
      const e = q.url!.split("/")[2], n = (seen.get(e) ?? 0) + 1;
      moves++; seen.set(e, n);
      if (e.startsWith("handed")) {
        const now = (flying.get(e) ?? 0) + 1;
        flying.set(e, now);
        if (now > 1) twice.add(e);
        timers.set(() => { flying.set(e, flying.get(e)! - 1); moves++; got.set(e, (got.get(e) ?? 0) + 1); r.writeHead(200, { "content-type": "application/json" }).end("{\"outcome\":\"received\"}"); }, 60);
        return;
      }
      if (n === 1 && /^(unknown|lost)/.test(e)) { q.socket.destroy(); return; }
      if (n === 2 && e.startsWith("lost")) { r.writeHead(404).end("no"); return; }
      if (n === 1 && /^(deferred|held)/.test(e)) { r.writeHead(503, { "content-type": "application/json", "viz-store": "other", "viz-generation": "1", "retry-after": e.startsWith("held") ? "600" : "0" }).end("{\"outcome\":\"deferred\"}"); return; }
      got.set(e, (got.get(e) ?? 0) + 1); r.writeHead(200, { "content-type": "application/json" }).end("{\"outcome\":\"received\"}");
    }); });
    await new Promise<void>((go) => { peer.listen(port, "127.0.0.1", go); });
    port = (peer.address() as { port: number }).port;
  }, down = () => new Promise<void>((go) => { peer.closeAllConnections(); peer.close(() => { setTimeout(go, 50); }); });
  await up();
  const s = await mod.H.serveDurable(gen, { store, generation: 1, peerAuth: "none", peers: { n: `http://127.0.0.1:${port}` }, retryDelay: 5, attempts: 1, onNotice: () => {}, onError: () => {}, onBreach: () => {}, onUnknown: (x: string) => { apart(() => asked.add(x)); }, onDeferred: (x: string) => { apart(() => asked.add(x)); }, onOwed: (x: string) => { apart(() => owed.set(x, (owed.get(x) ?? 0) + 1)); } }), rt = s.runtime;
  console.error = () => {};
  try {
    const names = new Map<string, { kind: string; n: number; how?: string; calls?: number; where?: string; after?: boolean }>(), { answered } = rt;
    rt.answered = function (...a: unknown[]) {
      const mine = names.get(String(a[0]));
      // (the first attempt of `lost` is the one that may have arrived)
      if (!mine || mine.calls !== undefined || (mine.kind === "lost" && a[3] === "unknown")) return answered.apply(rt, a);
      its = String(a[0]); asked.delete(its); count = 0; at = mine.n; where = ""; after = false; armed = true;
      try { return answered.apply(rt, a); } finally { armed = false; mine.calls = count; mine.where = where; mine.after = after; mine.how = String(a[3]); moves++; }
    };
    const play = async (kind: string, es: string[]) => {
      if (kind === "unsent") await down();
      for (const e of es) rt.receive(e, "a", "Go", [], { id: e });
      await comes(() => es.every((e) => names.get(e)?.calls !== undefined), () => moves);
      if (kind === "unsent") await up();
      await comes(() => es.filter((e) => got.get(e)).length + (kind === "held" ? long.size : 0) >= es.length, () => moves);
      await new Promise((go) => { setTimeout(go, 30); });
      // (one that is held waits still: its timer is there, below)
      return es.filter((e) => (got.get(e) !== 1 && !(kind === "held" && !got.has(e))) || (owed.get(e) ?? 0) > (names.get(e)!.after ? 0 : 1));
    };
    for (const [C, name] of [[mod.D.DurableRuntime, "DurableRuntime"], [mod.R.Runtime, "Runtime"]] as const) for (const k of Object.getOwnPropertyNames(C.prototype)) wrap(C.prototype, name, k);
    for (const k of ["get", "set", "delete", "has"]) wrap(Map.prototype, "Map", k);
    for (const k of ["add", "delete", "has"]) wrap(Set.prototype, "Set", k);
    wrap(JSON, "JSON", "parse"); wrap(JSON, "JSON", "stringify");
    for (const k of ["then", "catch", "finally"]) wrap(Promise.prototype, "Promise", k);
    // (and, in a build that calls `vizCut` as each function of the adapter begins, there too: `CUTS` of test/broker-units.ts)
    (globalThis as Any).vizCut = (k: string) => { if (!armed || inside) return; if (!own[k]) { own[k] = () => {}; wrap(own, "serveDurable", k); } own[k]!(); };
    // (the timers of a long wait, from the time that they are planned until they are taken back)
    globalThis.setTimeout = Object.assign((f: () => void, ms?: number, ...a: unknown[]) => { const h = timers.set(f, ms, ...a); if (ms !== undefined && ms > 500_000 && ms < 700_000) long.add(h); return h; }, timers.set) as typeof setTimeout;
    globalThis.clearTimeout = ((h: Any) => { long.delete(h); timers.clear(h); }) as typeof clearTimeout;
    for (const kind of ["unsent", "unknown", "deferred", "lost", "held"]) for (row = 1; row <= (kind === "held" ? 1 : 2); row++) {
      const of = (n: number) => `${kind}${n}x${row}`;
      names.set(of(0), { kind, n: Infinity });
      const no = await play(kind, [of(0)]), calls = names.get(of(0))!.calls!, es = Array.from({ length: calls }, (_x, n) => of(n + 1)), what = kind === "held" ? "deferred" : kind;
      if (no.length || calls < 20) return { bad: `serveDurable, an answer '${kind}' with no cut: ${calls} calls, and its unit is taken ${got.get(of(0)) ?? 0} times`, runs };
      es.forEach((e, n) => names.set(e, { kind, n: n + 1 }));
      const left = await play(kind, es), not = [of(0), ...es].filter((e) => names.get(e)!.how !== what);
      runs += es.length;
      if (not.length) return { bad: `serveDurable, an answer '${kind}': ${not.length} are '${names.get(not[0])!.how}'`, runs };
      if (left.length) return { bad: `serveDurable, an answer '${kind}' cut at each of ${calls} internal calls, ${row} in a row: ${left.length} units are not handed again, or are owed for nothing, cut at ${left.map((e) => `${names.get(e)!.where} (${e}: taken ${got.get(e) ?? 0}, owed ${owed.get(e) ?? 0})`).join(", ")}`, runs };
      const wait = [of(0), ...es].filter((e) => !got.has(e)).length;
      // (a unit that was cut, and is taken since, has its timer until that answer is settled: the peer has counted it before)
      if (kind === "held") await comes(() => long.size === wait, () => moves);
      if (kind === "held" && (long.size !== wait || !wait || wait > es.length / 2)) return { bad: `serveDurable, a receiver that asks for a long wait: ${long.size} timers for ${wait} units that wait`, runs };
    }
    // a step cut from its hand-off on
    const { effect } = rt;
    rt.effect = function (...a: unknown[]) {
      const mine = names.get(String(a[0]));
      if (!mine || mine.kind !== "handed" || a[1] !== "handoff" || mine.calls !== undefined) return effect.apply(rt, a);
      count = 0; at = mine.n; row = 1; where = ""; armed = true; mine.calls = 0;
      return effect.apply(rt, a);
    };
    const step = (e: string, n: number) => { const mine = { kind: "handed", n } as { kind: string; n: number; calls?: number; where?: string }; names.set(e, mine); try { rt.receive(e, "a", "Go", [], { id: e }); } catch { /* the step's own error */ } armed = false; mine.calls = count; mine.where = where; };
    step("handed0", Infinity);
    const steps = Array.from({ length: names.get("handed0")!.calls! }, (_x, n) => `handed${n + 1}`);
    steps.forEach((e, n) => { step(e, n + 1); });
    runs += steps.length;
    await comes(() => ["handed0", ...steps].every((e) => got.get(e)), () => moves);
    const wrong = ["handed0", ...steps].filter((e) => got.get(e) !== 1);
    if (steps.length < 50 || twice.size || wrong.length) return { bad: `serveDurable, a step cut at each of ${steps.length} internal calls from its hand-off on: ${twice.size} units are on their way twice at one time, ${wrong.length} are not taken once, cut at ${[...twice, ...wrong].map((e) => `${names.get(e)!.where} (${e}: taken ${got.get(e) ?? 0})`).join(", ")}`, runs };
    if (!await Promise.race([s.idle().then(() => true), new Promise((go) => { timers.set(go, 20_000, false); })])) return { bad: "serveDurable, steps cut from their hand-off on: a hand-off that was not made is waited for", runs };
    // the mark itself, cut, and then the next one
    const { wake } = rt, woken = new Set<string>();
    rt.wake = function (e: string) { woken.add(e); moves++; return wake.call(rt, e); };
    const mark = (e: string, n: number) => { count = 0; at = n; row = 1; where = ""; armed = true; try { rt.owe(e); } catch { /* its host goes on */ } armed = false; return count; };
    const marks = Array.from({ length: mark("mark0", Infinity) }, (_x, n) => `mark${n + 1}`);
    for (const [n, e] of marks.entries()) { mark(e, n + 1); rt.owe(e); }
    runs += marks.length;
    if (marks.length < 5 || !await comes(() => marks.every((e) => woken.has(e)), () => moves)) return { bad: `serveDurable, a mark cut at each of ${marks.length} internal calls, and then another: ${marks.filter((e) => !woken.has(e)).join(", ")} not woken`, runs };
    await s.close();
    if (long.size) return { bad: `serveDurable, closed: ${long.size} timers live`, runs };
  } finally { armed = false; for (const f of back.reverse()) f(); delete (globalThis as Any).vizCut; globalThis.setTimeout = timers.set; globalThis.clearTimeout = timers.clear; console.error = tell; await s.close(); await down(); }
  return { bad: null, runs };
}

const ANSWERS = ["contract D { message Go message Both message Ext queue 9 protocol { initial I I ? Go -> I I ? Both -> I I ? Ext -> I } } contract N { message Did queue 9 protocol { initial I I ? Did -> I } } service S { provides a: D requires n: N requires m: N external ok(): bool }", "component C for S { on a?Go { send n!Did } on a?Both { send n!Did send m!Did } on a?Ext { if ok() { send m!Did } } }"] as const;
/** The durable runtime alone, with a host that wakes an instance for each `onUnknown`, `onDeferred` and `onOwed`. An error of the runtime itself comes at each internal call from the moment the transport has a unit, or answers, until the entry ends:
 *  a step hands a unit, and no answer comes yet; the transport answers within the hand-off, and keeps the error that it gets, and the store may fail at the read after it; and an answer, or two, come while a message has the window, whose external then throws, so that the message commits nothing;
 *  and an answer comes in a turn of its own: also one whose settlement a function of the host cuts first, and one whose unit the transport holds, which no wake hands until it lets go.
 *  Each unit that is not settled has then an attempt with no answer, or its next try was asked for, or the instance is owed; no unit is handed while an attempt of it has no answer; and in the end each is settled. With a second error at the next internal call the instance may be owed nothing: then its next wake hands the unit again */
export async function answerTorn(mod: Pick<CrossMod, "R" | "D"> & { S: Any }, tmp: string): Promise<{ bad: string | null; runs: number }> {
  const gen = await loadGenerated(load(...ANSWERS), tmp, "answers") as never, back: (() => void)[] = [], tell = console.error;
  let armed = false, inside = false, count = 0, at = 0, row = 1, where = "", runs = 0;
  const apart = <T>(f: () => T): T => { const was = inside; inside = true; try { return f(); } finally { inside = was; } };
  const wrap = (x: Any, name: string, k: string) => {
    const d = Object.getOwnPropertyDescriptor(x, k)!, f = d.value as Any;
    if (k === "constructor" || typeof f !== "function") return;
    back.push(() => { Object.defineProperty(x, k, d); });
    Object.defineProperty(x, k, { ...d, value: function (this: unknown, ...a: unknown[]) { if (armed && !inside && ++count >= at && count < at + row) { where ||= `${name}.${k}`; throw new Cut(FULL); } return Reflect.apply(f, this, a) as unknown; } });
  };
  const arm = () => { count = 0; armed = true; }, quiet = (f: () => void) => { try { f(); } catch { /* told, and not the end of it */ } };
  interface Attempt { h: DurT.HandOff; unit: string; said: boolean }
  /** one run: what its stage does, with the error at call `n`. How many calls there are, and what is wrong after it */
  const run = (stage: string, how: string, n: number): { calls: number; bad: string | null } => {
    const tries: Attempt[] = [], asked = new Set<string>(), twice: string[] = [], breaches: string[] = [], kept = new mod.S.MemoryStore();
    let owed = 0, id = 0, fails = false, throws = false, letGo: (() => void) | undefined, within: ((a: Attempt) => void) | undefined, ok: (() => boolean) | undefined;
    at = n; where = "";
    const unitOf = (h: DurT.HandOff) => h.keys.join(), out = () => tries.filter((a) => !a.said);
    const store = new Proxy(kept, { get: (_o, k) => { const f = kept[k]; return typeof f !== "function" ? f : (...a: unknown[]) => apart(() => { if (fails && k === "read") { fails = false; throw new Error("the store cannot be read"); } return f.apply(kept, a); }); } });
    const rt = new mod.D.DurableRuntime(gen, { store, generation: 1, clock: () => 0, externals: { ok: () => ok!() }, onNotice: () => {}, onViolation: () => {}, onLost: () => {}, onBreach: (_x: string, b: string[]) => { breaches.push(...b); }, onOwed: () => { owed++; },
      binds: () => { if (throws) { throws = false; throw new Error("the host's binds"); } return false; },
      onUnknown: (_x: string, h: DurT.HandOff) => { apart(() => asked.add(unitOf(h))); }, onDeferred: (_x: string, h: DurT.HandOff, release: () => void) => { apart(() => { asked.add(unitOf(h)); release(); }); },
      transport: (h: DurT.HandOff) => { const a = apart(() => { const unit = unitOf(h), b = { h, unit, said: false }; if (out().some((o) => o.unit === unit)) twice.push(unit); tries.push(b); return b; }), f = within; within = undefined; f?.(a); } } as never);
    // (as `serveDurable` does: the error of an answer is told, and kept from the runtime)
    const say = (a: Attempt, what: string) => { a.said = true; quiet(() => { a.h.done(what as never); }); };
    const go = (m: string) => { quiet(() => { rt.receive("e", "a", m, [], { id: `i${++id}`, ack: () => {} } as never); }); };
    const left = (): string[] => ((rt as Any).readOf("e").state?.man.live ?? []).filter((e: Any) => e.kind === "outbox" && e.status === "unsettled").map((e: Any) => e.key as string);
    rt.start();
    if (stage === "a step hands it, with no answer yet") { within = arm; go("Go"); }
    else if (stage.startsWith("its hand-off answers it")) { within = (a) => { arm(); say(a, how); fails = stage.endsWith("fails"); }; go("Go"); fails = false; }
    else if (stage.startsWith("an answer in a turn of its own")) { go("Go"); const a = out()[0]!; throws = stage.endsWith("throws first"); arm(); say(a, how); throws = false; }
    else if (stage === "one whose unit the transport holds") { go("Go"); const a = out()[0]!; letGo = a.h.hold(); arm(); say(a, how); }
    else {
      go(stage === "two that wait for the window" ? "Both" : "Go");
      const all = out();
      ok = () => { arm(); for (const a of all) say(a, how); throw new Error("the host's external"); };
      go("Ext");
    }
    armed = false;
    const calls = count, on = `${stage}, '${how}', cut at ${where || "nothing"} (${n}${row > 1 ? ", and at the next call" : ""})`;
    const nobody = left().filter((u) => !owed && !asked.has(u) && !out().some((a) => a.unit === u));
    if (nobody.length && row === 1) return { calls, bad: `${on}: a unit is left with no attempt, no next try and nothing owed` };
    if (owed > 1) return { calls, bad: `${on}: the instance is owed ${owed} times` };
    if (nobody.length) owed = 1; // (the next wake, whoever asks for it)
    if (letGo) { // (no wake hands it)
      for (let k = 0; k < 2; k++) quiet(() => { rt.wake("e"); });
      if (tries.length > 1) return { calls, bad: `${on}: a unit is handed again while its transport holds it` };
      letGo();
    }
    // the host goes on: a wake for what was asked for and owed, and each attempt is taken. (First the wake: the attempt with no answer yet is on its way then)
    for (let k = 0; k < 12 && (owed || asked.size || out().length); k++) {
      if (owed || asked.size) { owed = 0; asked.clear(); quiet(() => { rt.wake("e"); }); } else say(out()[0]!, "taken");
    }
    if (twice.length) return { calls, bad: `${on}: a unit is handed while an attempt of it is on its way` };
    if (stage.startsWith("a step") && breaches.length) return { calls, bad: `${on}: the host is told of a copy, and there is none: ${breaches[0]}` };
    if (left().length) return { calls, bad: `${on}: a unit is never settled` };
    return { calls, bad: null };
  };
  for (const [C, name] of [[mod.D.DurableRuntime, "DurableRuntime"], [mod.R.Runtime, "Runtime"]] as const) for (const k of Object.getOwnPropertyNames(C.prototype)) wrap(C.prototype, name, k);
  for (const k of ["get", "set", "delete", "has"]) wrap(Map.prototype, "Map", k);
  for (const k of ["add", "delete", "has"]) wrap(Set.prototype, "Set", k);
  for (const k of ["push", "shift"]) wrap(Array.prototype, "Array", k);
  wrap(JSON, "JSON", "parse"); wrap(JSON, "JSON", "stringify");
  console.error = () => {};
  try {
    // (two that settle their units make thousands of calls: each third)
    for (const [stage, how, every, errors] of [["a step hands it, with no answer yet", "taken", 1], ["its hand-off answers it", "unsent", 1], ["its hand-off answers it", "unknown", 1], ["its hand-off answers it", "deferred", 1], ["its hand-off answers it, and a read fails", "taken", 1], ["one that waits for the window", "unsent", 1], ["two that wait for the window", "unknown", 1], ["two that wait for the window", "taken", 3],
      ["an answer in a turn of its own, and the host throws first", "taken", 1], ["one whose unit the transport holds", "unknown", 1], ["an answer in a turn of its own", "unknown", 1, 2], ["an answer in a turn of its own", "unsent", 1, 2], ["its hand-off answers it", "unknown", 1, 2], ["one that waits for the window", "unsent", 1, 2]] as [string, string, number, number?][]) {
      row = errors ?? 1;
      const { calls, bad } = run(stage, how, Infinity);
      if (bad || calls < 20) return { bad: `${stage}, '${how}', with no cut: ${calls} calls, ${bad ?? "too few"}`, runs };
      for (let n = 1; n <= calls; n += every) { runs++; const r = run(stage, how, n); if (r.bad) return { bad: r.bad, runs }; }
    }
  } finally { armed = false; for (const f of back.reverse()) f(); console.error = tell; }
  return { bad: null, runs };
}

const PEERS = ["type Id = opaque contract D { message Inc message Done queue 2 protocol { initial I I ? Inc -> W W ! Done -> I } } contract P { key k: Id message Q message R queue 1 protocol { initial I I ? Q -> A A ! R -> E } } contract O { key exchange message Out message Late queue 9 protocol { initial I I ? Out -> A A ? Out -> A A after 5ms ! Late -> E } } service S { provides a: D dedup provides p: P max 3 requires o: O time { timer lag 1ms } }",
  "component C for S { on a?Inc { send a!Done send o!Out send o!Out } on p[k]?Q { send p[k]!R } on o?Late { } }"] as const;
/** What a step leaves behind. A getter of the host's options, read while a step is written, delivers to another instance and then throws: no id is given twice. And what a step takes away is held by nothing of the instance, whether the step was done or undone */
export async function leftTorn(mod: Pick<CrossMod, "R">, tmp: string): Promise<{ bad: string | null; runs: number }> {
  const gen = await loadGenerated(load(...PEERS), tmp, "left") as never;
  let runs = 0;
  for (const how of ["retention", "ids", "records"]) {
    runs++;
    let act: (() => void) | undefined;
    const sent: Any[] = [], fire = (at: string) => { const f = at === how ? act : undefined; if (f) { act = undefined; f(); } };
    const keep = { get ids() { fire("ids"); return 9; }, get records() { fire("records"); return 0; } };
    const rt: Any = new mod.R.Runtime(gen, { get retention() { fire("retention"); return keep; }, clock: () => 1_000, schedule: () => {}, unschedule: () => {}, output: (m: Any) => { sent.push(m); } } as never);
    const ask = (k: string) => rt.receive("f", "p", "Q", [], { key: k, id: `q${k}` }), inc = (id: string) => rt.receive("e", "a", "Inc", [], { id });
    inc("1"); inc("2");
    let e: unknown, before = 0;
    act = () => { before = sent.length; ask("#1"); throw new Cut("the getter"); };
    try { inc("3"); } catch (x) { e = x; }
    if (String(e) !== "RangeError: the getter" || sent.length !== before + 1) return { bad: `a getter, ${how}, that throws after a step of another instance: ${String(e)}, ${sent.length - before} sent`, runs };
    // (more ids than the step that was undone gave; the message of the other step is still in flight)
    for (const k of ["#2", "#3", "#4", "#5", "#6"]) { ask(k); rt.settle("f", "p", sent.at(-1).id, "taken"); }
    inc("3");
    const ids = sent.map((m) => m.id as string), twice = ids.find((x, k) => ids.indexOf(x) !== k);
    const flying = [...rt.instances.get("f").inflight].filter(([, x]: Any) => x.length).map(([k]: Any) => k).join();
    if (twice || flying !== '1|"#1"') return { bad: `a getter, ${how}, that throws after a step of another instance: the id ${twice ?? "of none"} is given twice, and ${flying} is in flight`, runs };
  }
  /** whether something of `x` names `id`, by the entries of a map, the items of a set or any own field */
  const names = (x: unknown, id: string, seen = new Set<unknown>()): boolean => {
    if (typeof x === "string") return x.includes(id);
    if (typeof x !== "object" || x === null || seen.has(x)) return false;
    seen.add(x);
    return [...(x instanceof Map || x instanceof Set ? [...x].flat() : []), ...Reflect.ownKeys(x).map((k) => (x as Any)[k])].some((y) => names(y, id, seen));
  };
  let now = 1_000;
  const sent: Any[] = [], timers: Any[] = [], opts = { keep: { ids: 2, records: 0 } };
  const rt: Any = new mod.R.Runtime(gen, { get retention() { return opts.keep; }, clock: () => now, schedule: (t: Any) => { timers.push(t); }, unschedule: () => {}, output: (m: Any) => { sent.push(m); } } as never);
  const inc = (id: string) => rt.receive("e", "a", "Inc", [], { id }), holds = (what: string, id: string) => { runs++; return names(rt.instances.get("e"), id) ? { bad: `${what}: the instance still holds ${id}, which left it`, runs } : null; };
  for (const k of [1, 2, 3, 4]) inc(`in-${k}`);
  const first = holds("an id beyond the retention", "in-1");
  if (first) return first;
  const t = timers.at(-1), out = sent.filter((m) => m.port === "o")[0].id;
  now = t.at;
  rt.timeout("e", t.port, t.msg, t.generation, t.key);
  for (const m of sent.filter((x) => x.port === "a").slice(-1)) rt.settle("e", m.port, m.ref ?? m.id, "taken");
  const queue = holds("a queue that a contract timeout discarded", out);
  if (queue) return queue;
  // (the step that takes "in-3" away is undone once, at the last moment: "new" came with it alone)
  const on = mod.R.Runtime.prototype as Any, was = on.handsOver;
  on.handsOver = () => { on.handsOver = was; throw new Cut(FULL); };
  try { inc("new"); } catch { /* the cut */ } finally { on.handsOver = was; }
  return holds("a step that was undone", "new") ?? { bad: null, runs };
}

/** `serveHttp`, whose timers and settlements nobody else asks for again: one that an error of the runtime cuts is made after it */
export async function httpTorn(mod: Pick<CrossMod, "R"> & { H: Any }, tmp: string): Promise<{ bad: string | null; runs: number }> {
  const gen = await loadGenerated(load(...PLAIN), tmp, "http"), on = mod.R.Runtime.prototype as Any, errors: unknown[] = [], lost: string[] = [];
  let now = 1_000;
  const did: string[] = [];
  /** `method` throws at its next call, once */
  const cut = (method: string, e: unknown = new Cut(FULL)) => { const was = on[method]; on[method] = function () { on[method] = was; did.push(method); throw e; }; };
  const s = await mod.H.serveHttp(gen, { onNotice: () => {}, onBreach: () => {}, clock: () => now }, { peers: {}, retryDelay: 10, onError: (e: unknown) => { errors.push(e); }, onLost: (m: Any) => { lost.push(m.msg); } });
  try {
    const rt = s.runtime, inst = () => rt.instances.get("e");
    // the settlement of the reply, with no peer to send it to, is lost inside the step; then the timer's step
    const inner = rt.settle;
    rt.settle = function (...a: unknown[]) { rt.settle = inner; cut("prune"); return inner.apply(rt, a); };
    rt.receive("e", "a", "Inc", [3], { id: "1" });
    await s.idle();
    if (did.join() !== "prune" || inst().state.co[0].length || [...inst().inflight.values()].some((x: string[]) => x.length)) return { bad: `serveHttp, told ${errors.map(String).join()}: after a settlement that was cut (${did.join()}), ${JSON.stringify([inst().state.co, [...inst().inflight]])} is in flight`, runs: 1 };
    errors.length = 0;
    cut("reschedule");
    now = 1_005;
    for (let k = 0; k < 200 && inst().state.v.x !== 0; k++) await new Promise((go) => { setTimeout(go, 10); });
    if (did.join() !== "prune,reschedule" || inst().state.v.x !== 0 || errors.length !== 1) return { bad: `serveHttp: after a timer's step that was cut (${did.join()}), x is ${inst().state.v.x}, and onError was called ${errors.length} times`, runs: 2 };
    // the same, by a StepError that is not the runtime's (a getter of the host threw it): it is told as it is, and the timer fires again
    const theirs = new mod.R.StepError(["a breach"], new Error("the inner one"));
    errors.length = 0;
    rt.receive("e", "a", "Inc", [4], { id: "1b" });
    cut("reschedule", theirs);
    now = 1_010;
    for (let k = 0; k < 100 && inst().state.v.x !== 0; k++) await new Promise((go) => { setTimeout(go, 10); });
    if (inst().state.v.x !== 0 || errors.length !== 1 || errors[0] !== theirs) return { bad: `serveHttp: after a timer's step that a StepError of the host cut, x is ${inst().state.v.x}, and onError was told ${errors.map(String).join()}`, runs: 3 };
    // the step is done, and what the adapter asks of a message before it is handed over throws: it is handed over all the same
    lost.length = 0;
    const over = on.handsOver;
    on.handsOver = function (...a: unknown[]) { on.handsOver = over; over.apply(this, a); const q = inst().inflight; q.get = () => { delete q.get; did.push("get"); throw new Cut(FULL); }; };
    let e: unknown, taken: unknown;
    try { rt.receive("e", "a", "Inc", [3], { id: "2" }); } catch (x) { e = x; taken = rt.takenDespite("e", x)?.outcome; }
    await s.idle();
    if (did.at(-1) !== "get" || taken !== "received" || lost.join() !== "Done" || [...inst().inflight.values()].some((x: string[]) => x.length)) return { bad: `serveHttp: after a cut between two messages (${did.join()}: ${String(e)}, ${String(taken)}), onLost was told ${lost.join()}, and ${JSON.stringify([...inst().inflight])} is in flight`, runs: 3 };
    // the same, where all that asks for the timers threw before it: the first error is thrown, and the other one is told
    const said: string[] = [], tell = console.error, arms = on.arms;
    on.handsOver = function (...a: unknown[]) { on.handsOver = over; over.apply(this, a); const q = inst().inflight; q.get = () => { delete q.get; throw new Cut("the second"); }; };
    on.arms = () => { on.arms = arms; throw new Cut("the first"); };
    e = undefined; lost.length = 0;
    console.error = (...a: unknown[]) => { said.push(a.join(" ")); };
    try { rt.receive("e", "a", "Inc", [3], { id: "3" }); } catch (x) { e = x; } finally { console.error = tell; }
    await s.idle();
    if ((e as Error)?.message !== "the first" || said.filter((x) => x.includes("the second")).length !== 1 || lost.join() !== "Done") return { bad: `serveHttp: of two errors of the runtime in one hand-over, ${String(e)} is thrown, and "${said.join()}" told; onLost was told ${lost.join()}`, runs: 4 };
  } finally { await s.close(); }
  return { bad: null, runs: 4 };
}

/** `serveHttp` with no peer URL, whose settlement throws each time (a getter of the host's `retention`), or once it is done (a hook): no promise is left to end the process, the host is told, and the message is settled once that can be.
 *  The port has no `loss`, so a message that is lost is a breach, told once however often its settlement threw */
export async function settleTorn(mod: Pick<CrossMod, "R"> & { H: Any }, tmp: string): Promise<{ bad: string | null; runs: number }> {
  const gen = await loadGenerated(load(PEERS[0], PEERS[1].replace(" send o!Out send o!Out", "")), tmp, "settle"), loose: unknown[] = [], said: string[] = [], tell = console.error, on = (e: unknown) => { loose.push(e); };
  const wait = (ms: number) => new Promise<void>((go) => { setTimeout(go, ms); }), ends = (p: Promise<void>) => { let over = false; return Promise.race([p.then(() => (over = true)), comes(() => over)]); };
  process.on("unhandledRejection", on);
  const test = RegExp.prototype.test;
  let runs = 0, broken = false, heard: (() => void) | undefined;
  console.error = (...a: unknown[]) => { said.push(a.join(" ")); const f = heard; heard = undefined; f?.(); if (broken) throw new Error("no standard error"); };
  try {
    for (const how of ["the getter recovers", "it goes on for long", "the getter throws a StepError", "the standard error cannot be written", "the line cannot be made", "the adapter closes", "the host settles it", "the host settles it at once", "the host settles it as it is told", "the host settles it and puts back a state that has it", "a hook throws after it"]) {
      runs++;
      loose.length = said.length = 0;
      let down = true, within = false, tries = 0;
      broken = how.includes("standard error");
      RegExp.prototype.test = how.includes("cannot be made") ? function (this: RegExp, x: string) { if (String(x).startsWith("viz runtime: the settlement")) throw new Cut(FULL); return test.call(this, x); } : test;
      const lost: string[] = [], beyond: string[] = [], s = await mod.H.serveHttp(gen, { onBreach: (_e: string, b: string[]) => { beyond.push(...b); }, get retention() { if (within && down) throw how.includes("StepError") ? new mod.R.StepError(["a breach"], new Error("no retention")) : new Error("no retention"); return undefined; }, clock: () => 1_000 }, { peers: {}, retryDelay: how.includes("long") ? 1 : 40, onLost: (m: Any) => { lost.push(m.id); } });
      const rt = s.runtime, inner = rt.settle, late = how.startsWith("a hook");
      rt.settle = function (...a: unknown[]) { tries++; within = !late; let r: unknown; try { r = inner.apply(rt, a); } finally { within = false; } if (late) throw new Error("the hook"); return r; };
      const flying = () => [...rt.instances.get("f").inflight.values()].flat() as string[], at = `serveHttp, a settlement that throws, ${how}: `;
      try {
        rt.receive("f", "a", "Inc", [], { id: "1" });
        const [id] = flying(), atOnce = how.endsWith("at once"), asTold = how.endsWith("as it is told");
        if (atOnce) { const why = await s.settleMessage(id, "taken", "it was looked up").then(() => "nothing", String); if (!why.includes("made again in the next turn")) return { bad: `${at}settleMessage says ${why}`, runs }; }
        if (asTold) { heard = () => { down = within = false; inner.call(rt, "f", "a", id, "taken"); }; await wait(100); }
        else if (atOnce) { down = false; inner.call(rt, "f", "a", id, "taken"); }
        else if (!late) {
          // (200 ms, and up to the third try on a machine that stood still: no more tries than the pauses of 40 ms that have gone by have room for)
          const from = performance.now();
          await wait(200);
          if (!how.includes("long")) await comes(() => tries >= 3, () => tries);
          const most = 3 + Math.ceil((performance.now() - from) / 40);
          // (a timer of 1 ms may take 15)
          for (let k = 0; how.includes("long") && tries < 36 && k < 200; k++) await wait(20);
          // (at once, in the next turn, and then once in each pause; told at the second, and at each 32nd after it)
          const at2 = 1 + Math.floor((tries - 2) / 32), few = how.includes("long") ? tries < 36 : tries < 3 || tries > most;
          if (loose.length || lost.length || flying().join() !== id || few || said.filter((x) => x.includes(id) && x.includes("no retention")).length !== (how.includes("cannot be made") ? 0 : at2) || (how.includes("cannot be made") && !said[0]?.includes("an error that could not be written")) || (how.includes("StepError") && !said[0].includes("a breach"))) return { bad: `${at}after 200 ms ${tries} tries, ${loose.length} promises that nobody caught, ${lost.length} lost, ${flying().join()} in flight, told ${said.join("; ")}`, runs };
          const why = await s.settleMessage(id, "taken", "it was looked up").then(() => "nothing", String);
          if (!why.includes("its tries are over, and its settlement threw")) return { bad: `${at}settleMessage says ${why}`, runs };
          if (how.startsWith("the host")) { const had = JSON.parse(JSON.stringify(rt.exportInstance("f"))); down = false; inner.call(rt, "f", "a", id, "taken"); if (how.includes("puts back")) rt.importInstance("f", had); }
          if (!how.startsWith("the adapter")) down = false;
        }
        if (!(await ends(how.startsWith("the adapter") ? s.close() : s.idle()))) return { bad: `${at}${how.startsWith("the adapter") ? "close" : "idle"} does not end`, runs };
        await wait(1);
        const [left, losses, told] = how.startsWith("the adapter") ? [1, 1, "stays in flight"] : atOnce || how.includes("cannot be made") ? [0, atOnce ? 0 : 1, ""] : how.startsWith("the host") && !how.includes("puts back") ? [0, 0, "tried again"] : late ? [0, 1, "the hook"] : [0, 1, "tried again"];
        if (loose.length || flying().length !== left || lost.length !== losses || beyond.filter((b) => b.startsWith("message_lost: ")).length !== (left ? 0 : losses) || beyond.length > 1 || !(said.at(-1) ?? "").includes(told as string) || (atOnce && said.length > 0) || (late && tries !== 1)) return { bad: `${at}${tries} tries, ${loose.length} promises that nobody caught, ${lost.length} lost, ${beyond.length} breaches, ${flying().join()} in flight, told ${said.join("; ")}`, runs };
      } finally { down = false; await ends(s.close()); }
    }
  } finally { console.error = tell; RegExp.prototype.test = test; process.off("unhandledRejection", on); }
  return { bad: null, runs };
}

const ASKED = ["type Id = opaque contract Desk { key fresh id: Id message Ask message Yes message Late protocol { initial I I ? Ask -> W W ! Yes -> I W ! Late -> I } request Ask -> Yes within 10ms else Late } service S { provides cli: Desk max 3 time { timer lag 1ms } }", "component C for S { on cli[k]?Ask { } }"] as const;
/** `Runtime` alone: a breach is told once, wherever the attempt that found it was cut: a deadline past its lag, at a timer, a message that its broker sent too often, and a request that is refused */
export async function toldTorn(mod: Pick<CrossMod, "R">, tmp: string): Promise<{ bad: string | null; runs: number }> {
  const own = [await loadGenerated(load(PLAIN[0], PLAIN[1]), tmp, "told0"), await loadGenerated(load(...KEYED_BROKER), tmp, "told1"), await loadGenerated(load(...ASKED), tmp, "told2")];
  let armed = false, inside = false, count = 0, at = 0, where = "", runs = 0;
  const back: (() => void)[] = [];
  const wrap = (x: Any, name: string, k: string) => {
    const d = Object.getOwnPropertyDescriptor(x, k)!, f = d.value as Any;
    if (k === "constructor" || typeof f !== "function") return;
    back.push(() => { Object.defineProperty(x, k, d); });
    Object.defineProperty(x, k, { ...d, value: function (this: unknown, ...a: unknown[]) {
      if (armed && !inside) { inside = true; const hit = ++count === at; if (hit) { where = `${name}.${k}`; armed = false; } inside = false; if (hit) throw new Cut(FULL); }
      return Reflect.apply(f, this, a) as unknown;
    } });
  };
  const run = (what: number, n: number): string[] => {
    let now = 1_000;
    const told: string[] = [], timers: Any[] = [], rt: Any = new mod.R.Runtime(own[what] as never, { clock: () => now, externals: { ok: () => false }, schedule: (t: Any) => { timers.push(t); }, unschedule: () => {}, output: () => {}, onNoted: () => {}, onViolation: () => {}, onBreach: (_e: string, l: string[]) => { for (const x of l) told[told.length] = x; } } as never);
    // (a request outside the protocol: it is refused, and its breach is known by its own identity)
    const entry = what === 2 ? () => rt.receive("e", "cli", "Ask", [], { id: "2", key: "#1" }) : what ? () => rt.receive("e", "a", "Job", [], { id: "j", key: "#k", delivery: 9 }) : () => rt.fire("e", timers[0].timer, timers[0].generation);
    if (what === 2) rt.receive("e", "cli", "Ask", [], { id: "1", key: "#1" }); else if (what) rt.receive("e", "a", "Job", [], { id: "j", key: "#k", delivery: 1 }); else rt.receive("e", "a", "Inc", [3], { id: "1" });
    now += 1_000; count = 0; at = n; armed = true;
    // (a cut of the call to `onBreach` itself: the error has the breaches, rule H)
    try { entry(); } catch (e) { if (!told.length) told.push(...(e as { breach?: string[] }).breach ?? []); } finally { armed = false; }
    const all = count;
    try { entry(); } catch { /* it had its step: the delivery is a copy, or the timer is discarded */ }
    count = all;
    return told;
  };
  try {
    for (const what of [0, 1, 2]) run(what, Infinity);
    for (const k of Object.getOwnPropertyNames(mod.R.Runtime.prototype)) wrap(mod.R.Runtime.prototype, "Runtime", k);
    for (const k of ["get", "set", "has"]) wrap(Map.prototype, "Map", k);
    for (const k of ["add", "has"]) wrap(Set.prototype, "Set", k);
    for (const k of ["push", "map", "filter"]) wrap(Array.prototype, "Array", k);
    for (const what of [0, 1, 2]) {
      const whole = run(what, Infinity), calls = count;
      if (!whole.length || calls < 50) return { bad: `the entry ${what} finds ${whole.length} breaches in ${calls} calls`, runs };
      for (let n = 1; n <= calls; n++) { runs++; const told = run(what, n); if (told.join() !== whole.join()) return { bad: `cut at call ${n} of ${calls}, ${where}, and made again: told ${JSON.stringify(told)}, and not ${JSON.stringify(whole)}`, runs }; }
    }
  } finally { armed = false; for (const f of back.reverse()) f(); }
  return { bad: null, runs };
}

const STRAY = ["contract In { message Go message Tick queue 2 protocol { initial I I ? Go -> I I ? Tick -> I } } contract Ev { message Did queue 9 protocol { initial I I ! Did -> I } } service S { provides i: In provides ev: Ev external ok(): bool time { timer lag 1ms } }",
  "component C for S { var a: int[0..9] = 0 timer T on i?Go { start T after 5ms send ev!Did } on i?Tick { a = min(a + 1, 9) } on T { if ok() { a = min(a + 1, 9) } send ev!Did } }"] as const;
/** What a store of an earlier version may have, and what is told of errors that come again. A message in flight with no entry in the outbox, which that version committed: the instance goes on, the host is told of it once, the messages behind it are handed, and
 *  another one with no entry is refused still. A timer that is late, whose step throws by the host, cut at each internal call by an error of the engine: its breach is told, by `onBreach` or by the error thrown, at that firing or at the next. And a try of a
 *  hand-off that throws each time is told at the first and at every 32nd, each error by its whole text, with no long text kept */
export async function strayTorn(mod: Pick<CrossMod, "D" | "S"> & { H: Any }, tmp: string): Promise<{ bad: string | null; runs: number }> {
  const gen = await loadGenerated(load(...STRAY), tmp, "stray"), back: (() => void)[] = [], tell = console.error, said: string[] = [];
  let runs = 0;
  console.error = (...x: unknown[]) => { said.push(x.join(" ")); };
  back.push(() => { console.error = tell; });
  try {
    for (const followed of [false, true]) {
      runs++;
      const store = new mod.S.MemoryStore(), notices: string[] = [];
      let units: Any[] = [];
      const open = (generation: number): Any => { units = []; const rt: Any = new mod.D.DurableRuntime(gen, { store, generation, clock: () => 0, externals: { ok: () => true }, schedule: () => {}, transport: (h: Any) => { units.push(h); }, onNotice: (n: string) => { notices.push(n); } } as never); rt.start(); return rt; };
      // the step as the earlier version committed it: its message is in flight, and in no entry
      const damage = (rt: Any, id: string) => { const { inner } = rt, take = inner.receive, check = rt.settledBy; inner.receive = (...a: unknown[]) => ({ ...take.apply(inner, a), sent: [] }); if (id === "1") rt.settledBy = () => []; try { return rt.receive("e", "i", "Go", [], { id }).outcome as string; } catch (e) { return (e as Error).message; } finally { inner.receive = take; rt.settledBy = check; } };
      const inFlight = (rt: Any): number => rt.payload("e").inst.inflight.flatMap((q: Any) => q[1]).length;
      let rt = open(1);
      damage(rt, "1");
      if (inFlight(rt) !== 1 || store.outbox("e").length) return { bad: `the store is not as the earlier version left it: ${inFlight(rt)} in flight, ${store.outbox("e").length} entries`, runs };
      if (followed) rt.receive("e", "i", "Go", [], { id: "2" });
      rt.stop();
      notices.length = 0;
      rt = open(2);
      const did: string[] = [], take = (run: () => unknown) => { try { did.push(String(run())); } catch (e) { did.push(`threw ${(e as Error).message}`); } };
      const send = (msg: string, id: string) => { take(() => rt.receive("e", "i", msg, [], { id }).outcome); };
      const settle = () => { take(() => { let n = 0; while (units.length) { units.shift().done("taken"); n++; } return n; }); };
      const at = `a store with a message in flight and no entry${followed ? ", and one behind it" : ""}`;
      send("Tick", "3"); send("Tick", "4");
      const another = damage(rt, "5");
      if (!another.includes(followed ? "are not the unsettled entries of the store in order" : "has no entry in the outbox")) return { bad: `${at}: another such message is not refused: ${another}`, runs };
      take(() => rt.wake("e")); send("Go", "6"); settle(); send("Tick", "7");
      const told = notices.filter((n) => n.includes("no entry in the outbox"));
      if (did.join() !== `received,received,undefined,received,${followed ? 2 : 1},received` || inFlight(rt) !== 0 || told.length !== 1 || !told[0].includes("of 'e' on 'ev'")) return { bad: `${at}: the entries answer ${did.join(", ")}, ${inFlight(rt)} are in flight, and the host is told ${JSON.stringify(told)}`, runs };
      rt.stop();
    }
    // where they fill the queue nothing is sent behind them, so the host settles each: as lost alone, for no run handed it (it may wake the instance as it writes the line of it)
    {
      runs++;
      const full = await loadGenerated(load(STRAY[0].replace("queue 9", "queue 1"), STRAY[1]), tmp, "stray1"), store = new mod.S.MemoryStore(), notices: string[] = [], logs: string[] = [], units: Any[] = [];
      const open = (generation: number): Any => { const rt: Any = new mod.D.DurableRuntime(full, { store, generation, clock: () => 0, externals: { ok: () => true }, schedule: () => {}, transport: (h: Any) => { units.push(h); }, onNotice: (n: string) => { notices.push(n); } } as never); rt.start(); return rt; };
      let rt = open(1);
      const { inner } = rt, take = inner.receive;
      inner.receive = (...a: unknown[]) => ({ ...take.apply(inner, a), sent: [] }); rt.settledBy = () => [];
      rt.receive("e", "i", "Go", [], { id: "1" }); rt.stop(); rt = open(2);
      const [id] = rt.payload("e").inst.inflight[0][1] as string[], did: string[] = [];
      const send = (k: string) => { try { did.push(rt.receive("e", "i", "Go", [], { id: k }).outcome); } catch (e) { did.push(`threw ${(e as Error).message}`); } }, settle = (as: string, unit = id) => { try { rt.settleUnit("e", { unit, as, reason: "r", log: (l: string) => { logs.push(l); rt.wake("e"); } }); did.push("settled"); } catch (e) { did.push((e as Error).message.includes("it is settled as 'lost'") ? "lost alone" : "not a unit"); } };
      send("2"); rt.receive("e", "i", "Tick", [], { id: "3" }); settle("taken"); settle("lost", "e:other:1"); settle("lost"); settle("lost"); send("4");
      if (did.join() !== "violation,lost alone,not a unit,settled,not a unit,received" || units.length !== 1 || logs.length !== 1 || !logs[0].includes(id) || notices.filter((n) => n.includes(`settleUnit('e', { unit: '${id}', as: 'lost'`)).length !== 1) return { bad: `a queue of one that a message in no entry fills: ${did.join(", ")}; ${units.length} units handed, logged ${JSON.stringify(logs)}, told ${JSON.stringify(notices)}`, runs };
      rt.stop();
    }
    // an error of the runtime itself that is no error of the stack, while it writes the step of a timer: the instance is owed, and the timer is fired again
    {
      runs++;
      const owed: string[] = [], arms: Any[] = [], rt: Any = new mod.D.DurableRuntime(gen, { store: new mod.S.MemoryStore(), generation: 1, clock: () => 0, externals: { ok: () => true }, schedule: (t: Any) => { arms.push(t); }, transport: () => {}, onNotice: () => {}, onOwed: (x: string) => { owed.push(x); } } as never), { inner } = rt, own = inner.reschedule;
      rt.start(); rt.receive("e", "i", "Go", [], { id: "1" });
      const t = arms.shift(); let said = "";
      inner.opts.clock = () => t.at; rt.opts.clock = () => t.at;
      inner.reschedule = () => { inner.reschedule = own; throw new TypeError("the runtime's own"); };
      try { rt.fire("e", "T", t.generation); } catch (e) { said = (e as Error).message; }
      rt.wake("e");
      const again = arms.length === 1 && rt.fire("e", "T", arms[0].generation).outcome;
      if (said !== "the runtime's own" || owed.join() !== "e" || again !== "received") return { bad: `a timer whose step an error of the runtime cuts as it is written: ${said}, owed ${owed.join() || "nothing"}, armed ${arms.length} times, and then ${again}`, runs };
    }
    // a breach that is found once (the instance notes that it left the range of its dates), an error of the runtime cutting its report before the durable runtime has it: the next attempt finds it again
    {
      runs++;
      const dated = await loadGenerated(load("type D = date 1d in @2027-01-01 .. @2027-01-02 zone +00:00 contract In { message Go queue 2 protocol { initial I I ? Go -> I } } service S { provides i: In }", "component C for S { var d: D on i?Go { d = now(D) } }"), tmp, "stray2"), told: string[] = [];
      const rt: Any = new mod.D.DurableRuntime(dated, { store: new mod.S.MemoryStore(), generation: 1, clock: () => Date.UTC(2030, 0, 1), schedule: () => {}, transport: () => {}, onNotice: () => {}, onOwed: () => {}, onBreach: (_x: string, b: string[]) => { told.push(...b); } } as never), { opts } = rt.inner, own = opts.onBreach;
      rt.start();
      opts.onBreach = () => { opts.onBreach = own; throw new Cut(FULL); };
      let cut = false;
      for (let k = 0; k < 3; k++) try { rt.receive("e", "i", "Go", [], { id: "1" }); } catch { cut = true; }
      if (!cut || told.length !== 1 || !told[0].startsWith("outside_date_range")) return { bad: `a breach found once, whose report is cut: cut ${cut}, told ${JSON.stringify(told)}`, runs };
    }
    // a step that sends one message on each of many queues asks for the queue of each a few times, however many there are
    {
      const rt: Any = new mod.D.DurableRuntime(gen, { store: new mod.S.MemoryStore(), generation: 1 } as never), sent = Array.from({ length: 200 }, (_x, k) => ({ id: `m${k}`, q: `0|${k}` }));
      let asked = 0;
      rt.innerQueue = (o: { q: string }) => { asked++; return o.q; };
      const gone = rt.settledBy({ state: null, records: new Map() }, null, { inflight: sent.map((o) => [o.q, [o.id]]) }, sent, new Map());
      runs++;
      if (gone.length || asked > 5 * sent.length) return { bad: `a commit with ${sent.length} messages on as many queues asks ${asked} times for the queue of one`, runs };
    }
    // a late timer
    let armed = false, inside = false, count = 0, at = 0, where = "";
    const undo: (() => void)[] = [], wrap = (x: Any, name: string, k: string) => {
      const d = Object.getOwnPropertyDescriptor(x, k)!, f = d.value as Any;
      undo.push(() => { Object.defineProperty(x, k, d); });
      Object.defineProperty(x, k, { ...d, value: function (this: unknown, ...a: unknown[]) {
        if (armed && !inside) { inside = true; const hit = ++count === at; if (hit) { where = `${name}.${k}`; armed = false; } inside = false; if (hit) throw new Cut(FULL); }
        return Reflect.apply(f, this, a) as unknown;
      } });
    };
    const apart = <T,>(run: () => T): T => { const was = inside; inside = true; try { return run(); } finally { inside = was; } };
    const late = (n: number, throws: boolean): { told: number; a: number; calls: number } => {
      const its = new mod.S.MemoryStore() as Any, store = new Proxy(its, { get: (_o, k) => { const f = its[k]; return typeof f !== "function" ? f : (...a: unknown[]) => apart(() => f.apply(its, a)); } });
      let now = 0, fails = throws;
      const ids = new Set<string>();
      const rt: Any = new mod.D.DurableRuntime(gen, { store, generation: 1, clock: () => now, externals: { ok: () => apart(() => { if (fails) { fails = false; throw new Error("the host's own"); } return true; }) }, schedule: () => {}, transport: () => {}, onNotice: () => {}, onOwed: () => {}, onBreach: (_e: string, _b: string[], _d: unknown, id: string) => { apart(() => { ids.add(id); }); } } as never);
      rt.start(); rt.receive("e", "i", "Go", [], { id: "1" });
      now = 1_000;
      const fire = () => { const t = rt.payload("e").inst.due[0]?.[1]; if (t) try { rt.fire("e", "T", t.generation); } catch (e) { armed = false; const { id } = e as { id?: string }; if (id) ids.add(id); } };
      const t = rt.payload("e").inst.due[0][1];
      count = 0; at = n; where = ""; armed = true;
      try { rt.fire("e", "T", t.generation); } catch (e) { armed = false; const { id } = e as { id?: string }; if (id) ids.add(id); } finally { armed = false; }
      const calls = count;
      fire(); fire();
      // (what a cut after the commit left: the wake that `onOwed` asks for)
      rt.wake("e");
      return { told: ids.size, a: rt.payload("e").inst.state.v.a, calls };
    };
    back.push(() => { armed = false; for (const f of undo.reverse()) f(); });
    late(Infinity, true);
    for (const k of ["get", "set", "has", "delete"]) wrap(Map.prototype, "Map", k);
    for (const k of ["add", "has", "delete"]) wrap(Set.prototype, "Set", k);
    for (const k of ["push", "map", "filter", "slice"]) wrap(Array.prototype, "Array", k);
    for (const throws of [true, false]) {
    const whole = late(Infinity, throws);
    if (whole.told !== 1 || whole.a !== 1 || whole.calls < 300) return { bad: `a late timer, with no cut: ${JSON.stringify(whole)}`, runs };
    for (let n = 1; n <= whole.calls; n++) { runs++; const { told, a } = late(n, throws); if (told !== 1 || a !== 1) return { bad: `a late timer whose step ${throws ? "throws" : "is taken"}, cut at call ${n} of ${whole.calls}, ${where}: its breach is told ${told} times, and it has ${a} steps`, runs }; }
    }
    // (and so is the error of a hook of the host, `onViolation`, which each firing calls for a response that is late)
    // a late timer whose step throws by the host each time, and whose breach an error of the engine keeps from being told each time: it is fired again for the second, and both are told at the first and at every 32nd
    {
      runs++;
      let off = 0, fires = 0;
      const owes = await loadGenerated(load(STRAY[0].replace("timer lag 1ms }", "timer lag 1ms } property p: after i?Go respond ev!Did within 1ms"), STRAY[1].replace("after 5ms send ev!Did", "after 5ms")), tmp, "stray3");
      const told: string[] = [], s = await mod.H.serveDurable(owes, { store: new mod.S.MemoryStore(), generation: 1, peerAuth: "none", peers: {}, retryDelay: 1, onViolation: () => { throw new Error("the hook's own"); }, clock: () => Date.now() + off, externals: { ok: () => { fires++; throw new Error("the host's own"); } }, onNotice: () => {}, onBreach: () => {}, onError: (e: Error) => { told.push(e.message); } }), { inner } = s.runtime;
      inner.identify = () => { throw new Cut(FULL); };
      s.runtime.receive("e", "i", "Go", [], { id: "1" }); off = 1_000;
      for (let k = 0; k < 1000 && fires < 40; k++) await new Promise((go) => { setTimeout(go, 5); });
      await s.close();
      for (const its of ["the host's own", "the hook's own"]) {
        const n = told.filter((m) => m.includes(its)).length;
        if (fires < 40 || n < 2 || n > Math.ceil(fires / 32)) return { bad: `a late timer whose step throws by the host, and whose report is cut: ${fires} firings, and the error '${its}' is told ${n} times`, runs };
      }
    }
    // a hand-off under way whose unit the operator settles, and whose answer comes while each try of the next unit throws: that error is told once in the tries before the 33rd
    {
      runs++;
      let answer: (() => void) | undefined, tries = 0;
      const peer = http.createServer((q, r) => { q.resume(); answer = () => { r.end("{}"); }; });
      await new Promise<void>((go) => { peer.listen(0, "127.0.0.1", () => { go(); }); });
      const to = http.ClientRequest.prototype as Any, { getHeaders: heads } = to, until = (is: () => boolean) => comes(is, () => tries);
      back.push(() => { to.getHeaders = heads; peer.closeAllConnections(); peer.close(); });
      const s = await mod.H.serveDurable(gen, { store: new mod.S.MemoryStore(), generation: 1, peerAuth: "none", peers: { ev: `http://127.0.0.1:${(peer.address() as Any).port}/after` }, retryDelay: 5, externals: { ok: () => true }, onNotice: () => {}, onError: () => {}, onBreach: () => {} }), rt = s.runtime;
      const lines = () => said.filter((l) => l.includes("the next unit's")).length, settle = (unit: string) => { rt.settleUnit("e", { unit, as: "taken", reason: "r", log: () => {} }); };
      rt.receive("e", "i", "Go", [], { id: "1" });
      await until(() => answer !== undefined);
      rt.receive("e", "i", "Go", [], { id: "2" });
      to.getHeaders = function () { if (this.path.includes("/after/")) { tries++; throw new Error("the next unit's"); } return heads.call(this); };
      try { settle("?"); } catch (e) { settle(/U:\S+/.exec((e as Error).message)![0]); }
      await until(() => lines() > 0);
      const first = tries;
      answer?.();
      await until(() => tries >= first + 6);
      await s.close();
      to.getHeaders = heads;
      if (!answer || !first || tries < first + 6 || tries > 32 || lines() !== 1) return { bad: `a hand-off that ends after its unit was settled: the next unit's ${tries} tries throw, and it is told ${lines()} times`, runs };
    }
    // a hand-off whose every try throws one of two long errors, which differ at their end alone
    const P = http.ClientRequest.prototype as Any, { getHeaders } = P, { set } = Map.prototype, LONG = "x".repeat(100_000);
    let tries = 0, kept = 0;
    P.getHeaders = function () { if (this.path.includes("/torn/")) throw new Error(LONG + String(tries++ % 2)); return getHeaders.call(this); };
    Map.prototype.set = function (this: Map<unknown, unknown>, k: unknown, v: unknown) { if (typeof k === "string" && k.length >= LONG.length) kept++; return set.call(this, k, v); } as never;
    back.push(() => { P.getHeaders = getHeaders; Map.prototype.set = set; });
    said.length = 0;
    const s = await mod.H.serveDurable(gen, { store: new mod.S.MemoryStore(), generation: 1, peerAuth: "none", peers: { ev: "http://127.0.0.1:9/torn" }, retryDelay: 1, externals: { ok: () => true }, onNotice: () => {}, onError: () => {} });
    s.runtime.receive("e", "i", "Go", [], { id: "1" });
    for (let k = 0; k < 1000 && tries < 80; k++) await new Promise((go) => { setTimeout(go, 5); });
    await s.close();
    const lines = said.filter((l) => l.includes("a hand-off of 'e'") && l.includes("xxx")).length, most = 2 * Math.ceil(tries / 64);
    runs++;
    if (tries < 80 || lines < 4 || lines > most || kept) return { bad: `a hand-off whose tries throw: ${tries} tries, ${lines} lines, from 4 to ${most} are due, and ${kept} long texts are kept`, runs };
  } finally { for (const f of back.reverse()) f(); }
  return { bad: null, runs };
}

const DUE = ["contract D { message Inc message Done queue 2 protocol { initial I I ? Inc -> W W ! Done -> I } } contract O { key exchange message Out message Late queue 9 protocol { initial I I ? Out -> A A after 5ms ! Late -> E } } service S { provides a: D requires o: O external ok(): bool time { timer lag 1h } }",
  "component C for S { var t: bool = false var l: bool = false timer T on a?Inc { send a!Done send o!Out start T after 5ms } on T { t = ok() } on o?Late { l = true } }"] as const;
/** `serveHttp`: an error of the runtime itself at each internal call of the entries that it alone makes, a timer's, a contract timeout's and a settlement's, from the first call of `exclusive` on, one instance for each. Each timer has its step in the end, and each message is settled. One of the host's own (`ok` throws) is told once, and the timer is not fired again */
export async function dueTorn(mod: Pick<CrossMod, "R"> & { H: Any }, tmp: string): Promise<{ bad: string | null; runs: number }> {
  const gen = await loadGenerated(load(...DUE), tmp, "due"), on = mod.R.Runtime.prototype as Any, back: (() => void)[] = [], errors: string[] = [], tell = console.error;
  let armed = false, inside = false, count = 0, at = 0, where = "", throws = false, asked = 0, entered = false;
  const wrap = (x: Any, name: string, k: string) => {
    const d = Object.getOwnPropertyDescriptor(x, k)!, f = d.value as Any;
    if (k === "constructor" || typeof f !== "function") return;
    back.push(() => { Object.defineProperty(x, k, d); });
    Object.defineProperty(x, k, { ...d, value: function (this: unknown, ...a: unknown[]) {
      if (armed && !inside) { inside = true; const hit = entered && ++count === at; if (name === "Runtime" && k === "exclusive") entered = true; if (hit) { where = `${name}.${k}`; armed = false; } inside = false; if (hit) throw new Cut(FULL); }
      return Reflect.apply(f, this, a) as unknown;
    } });
  };
  const s = await mod.H.serveHttp(gen, { externals: { ok: () => { asked++; if (throws) throw new RangeError("the host's own"); return true; } }, onNotice: () => {} }, { peers: {}, retryDelay: 5, onError: (e: Any) => { errors.push(String(e?.message)); }, onLost: () => {} });
  console.error = () => {};
  let runs = 0;
  try {
    const rt = s.runtime, names = new Map<string, { n: number; where?: string; calls?: number; refused?: boolean }>();
    for (const k of ["fire", "timeout", "settle"]) {
      const f = rt[k];
      rt[k] = function (...a: unknown[]) {
        const mine = names.get(`${k} ${String(a[0])}`);
        if (!mine || mine.calls !== undefined) return f.apply(rt, a);
        count = 0; at = mine.n; where = ""; entered = false; armed = true;
        try { const d = f.apply(rt, a); mine.refused = d?.violation?.kind === "runtime_error"; return d; } finally { armed = false; mine.calls = count; mine.where = where; }
      };
    }
    const done = (e: string) => { const i = rt.instances.get(e); return i.state.v.t === true && i.state.v.l === true && [...i.inflight.values()].every((x: Any) => !x.length); };
    const play = async (es: string[]) => { for (const e of es) rt.receive(e, "a", "Inc", [], { id: e }); for (let k = 0; k < 150 && !es.every(done); k++) await new Promise((go) => { setTimeout(go, 10); }); return es.filter((e) => !done(e)); };
    await play(["warm"]);
    for (const k of Object.getOwnPropertyNames(on)) wrap(on, "Runtime", k);
    for (const k of ["get", "set", "delete", "has"]) wrap(Map.prototype, "Map", k);
    wrap(JSON, "JSON", "parse"); wrap(JSON, "JSON", "stringify");
    for (const k of ["fire", "timeout", "settle"]) {
      names.set(`${k} ${k}0`, { n: Infinity });
      if ((await play([`${k}0`])).length) return { bad: `${k}: with no cut, a timer has no step`, runs };
      const calls = names.get(`${k} ${k}0`)!.calls!, es = Array.from({ length: calls }, (_x, n) => `${k}${n + 1}`);
      es.forEach((e, n) => names.set(`${k} ${e}`, { n: n + 1 }));
      // (one in the code of the component is an answer: the step is refused, and is not made again)
      const left = (await play(es)).filter((e) => !names.get(`${k} ${e}`)!.refused);
      runs += calls;
      if (calls < 20 || left.length) return { bad: `serveHttp, ${k}, cut at each of ${calls} internal calls: ${left.length} are never made, cut at ${left.map((e) => `${names.get(`${k} ${e}`)!.where} (${e})`).join(", ")}`, runs };
    }
    // one that goes on for long is told at the first, and at every 32nd after it; then the timer has its step
    const P = on, fireIn = P.fireIn;
    let tries = 0;
    errors.length = 0;
    P.fireIn = function (...a: unknown[]) { if (tries < 40) { tries++; throw new Cut(FULL); } return fireIn.apply(this, a); };
    const slow = await play(["long"]);
    P.fireIn = fireIn;
    if (slow.length || tries !== 40 || errors.length !== 2) return { bad: `serveHttp, a timer cut ${tries} times: told ${errors.length}, never made: ${slow.join()}`, runs };
    throws = true; errors.length = asked = 0;
    rt.receive("host", "a", "Inc", [], { id: "host" });
    await new Promise((go) => { setTimeout(go, 150); });
    if (asked !== 1 || errors.join() !== "the host's own") return { bad: `serveHttp, an external that throws in a timer's step: it is asked ${asked} times, and onError told ${errors.join()}`, runs };
  } finally { armed = false; console.error = tell; for (const f of back.reverse()) f(); await s.close(); }
  return { bad: null, runs };
}

const OWED = [DUE[0].replace("service S { provides a: D requires o: O", "contract N { message Did queue 9 protocol { initial I I ? Did -> I } } service S { provides a: D requires o: O requires n: N"), "component C for S { var n: int[0..5] = 0 var l: int[0..5] = 0 var y: bool = false timer T on a?Inc { send a!Done send o!Out start T after 5ms } on T { n = min(n + 1, 5) y = ok() send n!Did } on o?Late { l = min(l + 1, 5) send n!Did } }"] as const;
/** `serveDurable`, on the store that `open` gives: the same at each internal call of the two runtimes, and of an answer that leaves the outcome unknown, says that nothing was sent or defers the unit, at each one until the adapter's pause has begun; and of an answer that is cut twice, as it is settled and as the pause begins (what the store itself does is its own: rule O of durable-proof.md 3.9, `owes` of test/durable-runtime.ts). A firing that was cut is made once in the end, whatever the commit
 *  had done, and `onError` and `onOwed` hear of the cut once; a message that was cut is sent again by its sender, and the timers of its step fire. Then what goes on for long, what the host threw, a wake of the host's, a close and a restart */
export async function owedTorn(mod: Pick<CrossMod, "R" | "D"> & { H: Any }, tmp: string, on: string, open: () => Any, every = 1): Promise<{ bad: string | null; runs: number }> {
  const gen = await loadGenerated(load(...OWED), tmp, "owed"), back: (() => void)[] = [], tell = console.error, errors = new Map<string, string[]>(), owed = new Map<string, number>();
  let armed = false, again = false, inside = false, count = 0, at = 0, where = "", throws = false, asked = 0, runs = 0, moves = 0;
  const wrap = (x: Any, name: string, k: string) => {
    const d = Object.getOwnPropertyDescriptor(x, k)!, f = d.value as Any;
    if (k === "constructor" || typeof f !== "function") return;
    back.push(() => { Object.defineProperty(x, k, d); });
    Object.defineProperty(x, k, { ...d, value: function (this: unknown, ...a: unknown[]) {
      if (armed && !inside) { inside = true; const hit = ++count === at || (again && count > at && k === "holdUnit"); if (hit) { where ||= `${name}.${k}`; armed = again && count === at; } inside = false; if (hit) throw new Cut(FULL); }
      return Reflect.apply(f, this, a) as unknown;
    } });
  };
  const its = open(), store = new Proxy(its, { get: (_o, k) => { const f = its[k]; return typeof f !== "function" ? f : (...a: unknown[]) => { const was = inside; inside = true; if (k === "commit") moves++; try { return f.apply(its, a); } finally { inside = was; } }; } });
  const serve = (generation: number, more: object = {}) => mod.H.serveDurable(gen, { store, generation, peerAuth: "none", peers: { a: url, o: url, n: url }, retryDelay: 5, externals: { ok: () => { asked++; if (throws) throw new RangeError("the host's own"); return true; } }, onNotice: () => {},
    onError: (e: Any, t: Any) => { errors.set(t.entity, [...errors.get(t.entity) ?? [], String(e?.message)]); }, onOwed: (x: string) => { owed.set(x, (owed.get(x) ?? 0) + 1); }, ...more });
  const wait = (ms: number) => new Promise((go) => { setTimeout(go, ms); });
  // the peer of each port, which takes each message: that of each step reaches it on `n`, whatever cut the step
  // (while `held` is a list, its answers wait in it: an answer is an entry on the instance, which gives what that is owed)
  let held: (() => void)[] | undefined;
  const answers = () => { const all = held ?? []; held = undefined; for (const go of all) go(); };
  const got = new Map<string, Set<string>>(), peer = http.createServer((q, r) => { q.resume(); q.on("end", () => { moves++; const [, , e, port] = q.url!.split("/"); if (port === "n" && !got.has(e)) got.set(e, new Set()); if (port === "n") got.get(e)!.add(String(q.headers["message-id"])); const go = () => { r.writeHead(200, { "content-type": "application/json" }).end("{\"outcome\":\"received\"}"); }; if (held) held.push(go); else go(); }); });
  await new Promise<void>((go) => { peer.listen(0, "127.0.0.1", go); });
  const url = `http://127.0.0.1:${(peer.address() as { port: number }).port}`, loose: unknown[] = [], falls = (e: unknown) => { loose.push(e); };
  process.on("uncaughtException", falls); process.on("unhandledRejection", falls);
  let s = await serve(1);
  const said: string[] = [];
  console.error = (...x: unknown[]) => { said.push(x.join(" ")); };
  try {
    const ENTRIES = ["fire", "timeout", "receive", "answered", "goesOn"], UNHEARD = ["unknown", "unsent", "deferred", "twice"];
    const names = new Map<string, { n: number; where?: string; calls?: number; refused?: boolean }>();
    const cutting = (rt: Any) => {
      for (const k of ENTRIES) {
        const f = rt[k];
        rt[k] = function (...a: unknown[]) {
          const as = k === "answered" ? UNHEARD.find((w) => String(a[0]).startsWith(w)) ?? k : k, mine = names.get(`${as} ${String(a[0])}`);
          if (!mine || mine.calls !== undefined) return f.apply(rt, a);
          if (as !== k && as !== "twice") a[3] = as;
          again = as === "twice";
          count = 0; at = mine.n; where = ""; armed = true;
          try { const d = f.apply(rt, a); mine.refused = d?.violation?.kind === "runtime_error"; return d; } finally { armed = false; mine.calls = count; mine.where = where; }
        };
      }
    };
    cutting(s.runtime);
    const vars = (e: string) => its.read(e).state && s.runtime.payload(e).inst.state.v, done = (e: string) => { const v = vars(e); return v?.n >= 1 && v.l >= 1 && (got.get(e)?.size ?? 0) >= 2 && !s.runtime.payload(e).inst.inflight.some((x: Any) => x[1].length); };
    const send = (e: string) => { for (let k = 0; k < 2; k++) try { s.runtime.receive(e, "a", "Inc", [], { id: e, retry: k > 0 }); return; } catch { /* its sender sends it again */ } };
    const until = (is: () => boolean) => comes(is, () => moves);
    // (one in the code of the component is an answer: the step is refused, and is not made again)
    const refused = (e: string) => [...ENTRIES, ...UNHEARD].some((k) => names.get(`${k} ${e}`)?.refused);
    const play = async (es: string[]) => { for (const e of es) send(e); await until(() => es.every((e) => refused(e) || done(e))); await wait(30); return es.filter((e) => { const v = vars(e); return !(v?.n === 1 && v.l === 1 && done(e) && got.get(e)!.size === 2); }); };
    await play(["warm"]);
    for (const [C, name] of [[mod.D.DurableRuntime, "DurableRuntime"], [mod.R.Runtime, "Runtime"]] as const) for (const k of Object.getOwnPropertyNames(C.prototype)) wrap(C.prototype, name, k);
    for (const k of ["get", "set", "delete", "has"]) wrap(Map.prototype, "Map", k);
    for (const k of ["add", "delete", "has"]) wrap(Set.prototype, "Set", k);
    wrap(JSON, "JSON", "parse"); wrap(JSON, "JSON", "stringify");
    for (const k of [...ENTRIES, ...UNHEARD]) {
      names.set(`${k} ${k}0`, { n: Infinity });
      if ((await play([`${k}0`])).length) return { bad: `serveDurable, ${on}, ${k}: with no cut, a timer has no step`, runs };
      const calls = names.get(`${k} ${k}0`)!.calls!, by = k === "answered" || k === "twice" ? 3 * every : every, all = Array.from({ length: Math.ceil(calls / by) }, (_x, n) => `${k}${n * by + 1}`);
      if (calls < (k === "goesOn" ? 1 : UNHEARD.includes(k) ? 20 : 100)) return { bad: `serveDurable, ${on}, ${k} makes ${calls} calls`, runs };
      for (const e of all) names.set(`${k} ${e}`, { n: Number(e.slice(k.length)) });
      const of = (e: string) => names.get(`${k} ${e}`)!, says = (e: string) => { const v = vars(e); return `${of(e).where} (${e}: ${v?.n}, ${v?.l}, sent ${got.get(e)?.size ?? 0}, told ${errors.get(e)?.length ?? 0}, owed ${owed.get(e) ?? 0})`; };
      for (let n = 0; n < all.length; n += 100) {
        const es = all.slice(n, n + 100), left = (await play(es)).filter((e) => !of(e).refused);
        runs += es.length;
        if (left.length) return { bad: `serveDurable, ${on}, ${k}, cut at each of ${calls} internal calls: ${left.length} are not made once, cut at ${left.map(says).join(", ")}`, runs };
        // (a cut as an entry gives its instance back changes nothing, and nobody is told: the entry is over. One within a try of a hand-off is on standard error, with it, and the unit is handed again)
        const loud = es.filter((e) => {
          const n = errors.get(e)?.length ?? 0, m = owed.get(e) ?? 0, { where, refused } = of(e);
          if (!where || refused || (n === 1 && m === 1)) return false;
          return m > 1 || ((k === "fire" || k === "timeout") && !(m === 0 && (where === "Map.delete" ? n < 2 : n === 0 && said.some((l) => l.includes(`a hand-off of '${e}'`)))));
        });
        if (loud.length) return { bad: `serveDurable, ${on}, ${k}: ${loud.length} cuts are not told once, cut at ${loud.map(says).join(", ")}`, runs };
      }
    }
    // one that goes on for long is told at the first, and at every 32nd after it; then the timer has its step
    const P = mod.R.Runtime.prototype as Any, { fireIn, timeoutIn } = P;
    let tries = 0, stop = 40, both = false;
    P.fireIn = function (e: string, ...a: unknown[]) { if (e.startsWith("long") && tries < stop) { tries++; throw new Cut(FULL); } return fireIn.call(this, e, ...a); };
    P.timeoutIn = function (e: string, ...a: unknown[]) { if (both && e.startsWith("long") && tries < stop) { tries++; throw new Cut(FULL); } return timeoutIn.call(this, e, ...a); };
    back.push(() => { Object.assign(P, { fireIn, timeoutIn }); });
    if ((await play(["long"])).length || errors.get("long")?.length !== 2 || owed.get("long") !== 40) return { bad: `serveDurable, ${on}, a timer cut 40 times: told ${errors.get("long")?.length}, owed ${owed.get("long")}, ${JSON.stringify(vars("long"))}`, runs };
    // (another error at the same timer is told, and the first is not told again as it comes back)
    const texts = [FULL, "Invalid string length", FULL, "Invalid string length"]; let nth = 0;
    P.fireIn = function (e: string, ...a: unknown[]) { if (e === "mixed" && nth < texts.length) throw new Cut(texts[nth++]); return fireIn.call(this, e, ...a); };
    if ((await play(["mixed"])).length || errors.get("mixed")?.join() !== [FULL, "Invalid string length"].join()) return { bad: `serveDurable, ${on}, a timer cut by two errors, twice each: told ${errors.get("mixed")?.join()}, ${JSON.stringify(vars("mixed"))}`, runs };
    P.fireIn = function (e: string, ...a: unknown[]) { if (e.startsWith("long") && tries < stop) { tries++; throw new Cut(FULL); } return fireIn.call(this, e, ...a); };
    // no step is committed with a message in flight that has no entry in the outbox, on a queue with none before it too
    const { inner } = s.runtime; let refusal = "";
    inner.receive = (...a: unknown[]) => ({ ...(mod.R.Runtime.prototype as Any).receive.apply(inner, a), sent: [] });
    try { s.runtime.receive("dropped", "a", "Inc", [], { id: "d" }); } catch (e) { refusal = String((e as Error).message); }
    delete inner.receive;
    if (!refusal.includes("has no entry in the outbox") || its.read("dropped").state) return { bad: `serveDurable, ${on}: a step whose messages are not in the outbox is ${its.read("dropped").state ? "committed" : "not committed"}: ${refusal || "nothing is thrown"}`, runs };
    // an error as a request to a peer is made, before its bytes left: it is made again, and no error of the request itself is left with nobody to hear it
    const G = http.ClientRequest.prototype as Any, { getHeaders } = G; let cuts = 0;
    G.getHeaders = function () { if (this.path.includes("/torn/") && cuts < 2) { cuts++; this.destroy(new Error("the connection failed")); throw new Cut(FULL); } return getHeaders.call(this); };
    back.push(() => { G.getHeaders = getHeaders; });
    const madeAgain = !(await play(["torn"])).length;
    if (!madeAgain || cuts !== 2 || loose.length) return { bad: `serveDurable, ${on}, an error as a request to a peer is made: ${cuts} times, ${got.get("torn")?.size ?? 0} messages sent, ${loose.length} errors that nobody heard (${String(loose[0])})`, runs };
    // (the same as its connection is made, in an event of Node's own)
    const goes = s.runtime.goesOn, asks = new Map<unknown, number>(); let looks = 0, hit = false;
    s.runtime.goesOn = function (e: string, p: unknown, token: unknown) {
      // (each attempt is asked for as its try begins, and again as its connection is there)
      if (e === "event") { looks++; asks.set(token, (asks.get(token) ?? 0) + 1); if (!hit && asks.get(token) === 2) { hit = true; throw new Cut(FULL); } }
      return goes.call(this, e, p, token);
    };
    if ((await play(["event"])).length || !hit || loose.length) return { bad: `serveDurable, ${on}, an error as a request to a peer connects: ${looks} looks, ${got.get("event")?.size ?? 0} messages sent, ${loose.length} errors that nobody heard`, runs };
    throws = true; asked = 0;
    send("host");
    await wait(150);
    throws = false;
    if (asked !== 1 || errors.get("host")?.join() !== "the host's own" || owed.has("host")) return { bad: `serveDurable, ${on}, an external that throws in a timer's step: it is asked ${asked} times, onError told ${errors.get("host")?.join()}, and it is owed ${owed.get("host")}`, runs };
    // a wake of the host's comes before the adapter's own; and after a close nothing comes, until the next run
    await s.close(); s = await serve(2, { retryDelay: 60_000 });
    // (its contract timeout is cut too: any other entry on the instance gives what it is owed)
    tries = 0; stop = 2; both = true; held = [];
    send("longWake"); await until(() => tries === 2); await wait(20);
    if (done("longWake")) return { bad: `serveDurable, ${on}: a timer that was cut fires before retryDelay`, runs };
    s.runtime.wake("longWake");
    answers();
    if (!await until(() => done("longWake"))) return { bad: `serveDurable, ${on}: a wake of the host's does not arm a timer that was cut`, runs };
    tries = 0; held = []; send("longStop"); await until(() => tries === 2); send("dueAtClose");
    await s.close(); await wait(50);
    if (vars("longStop").n !== 0 || vars("dueAtClose").n !== 0) return { bad: `serveDurable, ${on}: a timer fires after the close`, runs };
    answers();
    s = await serve(3);
    const left = await until(() => done("longStop") && done("dueAtClose")) && vars("longStop").n === 1 && vars("dueAtClose").n === 1;
    if (!left) return { bad: `serveDurable, ${on}: a timer that was cut before a close, or due at it, does not fire once after the restart: ${JSON.stringify([vars("longStop"), vars("dueAtClose")])}`, runs };
  } finally { armed = false; console.error = tell; for (const f of back.reverse()) f(); await s.close(); peer.close(); peer.closeAllConnections(); process.off("uncaughtException", falls); process.off("unhandledRejection", falls); }
  return { bad: null, runs };
}
