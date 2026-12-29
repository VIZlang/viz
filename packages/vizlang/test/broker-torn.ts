// A step that an error of the runtime itself cuts while it writes the instance (docs/design/f9-redelivery-proof.md 9.4, "A step that is cut"): a part of test/broker-units.ts.
// The error is thrown at each internal call in turn, once, in the step of a broker's second delivery, in the one of a timer, in a settlement and in the operator's own; then the host goes on: the same delivery again, and another message.
// Whatever the call was, everything that the second delivery makes is handed over, and nothing stays stuck.
import { load, loadGenerated } from "../../../test/conformance/harness.js";
import type * as DurT from "../src/runtime/durable/index.js";
import type { CrossMod } from "./broker-cross.js";

const SVC = "type K = opaque contract D { key m: K message Job message More message Ack message Nack queue 2 protocol { initial R R ? Job -> W W ! More -> W W ! Ack -> E W ! Nack -> R } } contract O { message Out queue 9 protocol { initial I I ? Out -> I } } service S { provides a: D max 1 requires o: O external ok(): bool time { timer lag 1ms } faults { redeliver on a, dead_letter 2 on a } }";
const COMP = "component C for S per m: K { timer T on a?Job { send o!Out send a!More if ok() { send a!Ack } else { send a!Nack } start T after 5ms } on T { send o!Out } }";
type Cutting = "delivery" | "timer" | "settlement" | "operator";
class Cut extends RangeError {}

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
type Host = { rt: Any; sent: Any[]; asked: Map<string, Any>; at: (now: number) => void; ok: (is: boolean) => void; /** the retention, which the host may lower */ keep?: { ids: number; records: number }; /** a message comes to another instance in the entry, and takes ids of its own where it is taken */ beside: boolean; /** the other instance, once its message is taken */ other?: string };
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
    // (these two run right after the runtime has found the room for them)
    for (const k of Object.getOwnPropertyNames(on)) if (k !== "arms" && k !== "hand") wrap(on, "Runtime", k, true);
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
    const keep = c.keep && { ...c.keep }, h: Host = { keep, beside: !!c.beside, sent, asked, at: (x) => { now = x; }, ok: (x) => { ok = x; }, rt: new mod.R.Runtime(gens.get(c.src)!, { externals: { ok: () => { if (c.beside && ok) { ok = false; try { other(); } finally { ok = true; } } return ok; } }, clock: () => now, ...(keep ? { retention: keep } : {}), output: (m: Any) => { if (m.entity !== "e") return; sent.push(m); if (m.port === "bank") KEYS.set(h, m.key); }, onBreach: () => {}, onNotice: () => {}, onViolation: () => {},
      schedule: (t: Any) => { if (t.entity === "e") asked.set(name(t), t); }, unschedule: (t: Any) => { asked.delete(name(t)); } } as never) };
    const again = () => {
      Object.assign(keep ?? {}, c.keep);
      for (const x of ["e", "f"]) h.rt.importInstance(x, null); h.other = undefined; h.rt.seq = 0; h.rt.waits.clear();
      now = 1_000; ok = false; sent.length = 0; asked.clear();
      c.before(h);
      return h;
    };
    hosts.set(c, again);
    again(); c.cut(h);
    return again();
  };
  const text = (h: Host, x: unknown) => JSON.stringify(x)?.split(h.rt.run as string).join("RUN").replace(h.beside ? /RUN:\d+/g : /$^/, "RUN") ?? "nothing";
  const full = (h: Host) => text(h, [dump(h.rt.instances.get("e")), h.rt.exportInstance("e"), [...h.rt.waits]]), held = (h: Host) => text(h, [h.sent, [...h.asked]]);
  let runs = 0;
  /** what the entry gives that nothing cuts */
  const wholes = new Map<Local, { answer: string; done: string; made: string }>();
  const whole = (c: Local) => {
    let x = wholes.get(c);
    if (!x) { const h = open(c), answer = text(h, c.cut(h)); wholes.set(c, x = { answer, done: full(h), made: held(h) }); }
    return x;
  };
  /** `run` calls the entry, which may be cut */
  const judge = (c: Local, how: string, run: (f: () => unknown) => unknown): string | null => {
    runs++;
    const { answer, done, made } = whole(c), h = open(c), had = full(h), hands = held(h);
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
      if (!c.mute && held(h) !== hands) return `${at}the host has ${held(h)} of a step that was undone`;
      try { got = c.cut(h); } catch (x) { return `${at}the same entry again throws ${String(x)}`; }
      if (c.letter) { const { inferred: _i, breach: _b, ...rest } = got as Any, { inferred: _j, breach: _c, ...want } = JSON.parse(answer); const same = (x: Any) => text(h, { ...x, events: undefined }); if (same(rest) !== same(want)) return `${at}the same entry again answers ${text(h, got)}, not ${answer}`; }
    }
    if (!c.letter && !c.mute && told(text(h, its ?? got)) !== told(answer)) return `${at}the answer is not the same: ${apart(text(h, its ?? got), answer)}`;
    // (a timer that the host was not asked for is asked for by the next step)
    if (h.rt.instances.get("e").unasked?.size) h.rt.instances.get("e").unasked.clear();
    else if (held(h) !== made) return `${at}the host has ${held(h)}, not ${made}`;
    const is = full(h);
    return is === done ? null : `${at}the instance is not as after the step: ${apart(is, done)}`;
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
  return { bad: null, runs };
}

/** `serveHttp`, whose timers and settlements nobody else asks for again: one that an error of the runtime cuts is made after it */
export async function httpTorn(mod: Pick<CrossMod, "R"> & { H: Any }, tmp: string): Promise<{ bad: string | null; runs: number }> {
  const gen = await loadGenerated(load(...PLAIN), tmp, "http"), on = mod.R.Runtime.prototype as Any, errors: unknown[] = [];
  let now = 1_000;
  const did: string[] = [];
  /** `method` throws at its next call, once */
  const cut = (method: string) => { const was = on[method]; on[method] = function () { on[method] = was; did.push(method); throw new Cut(FULL); }; };
  const s = await mod.H.serveHttp(gen, { onNotice: () => {}, clock: () => now }, { peers: {}, retryDelay: 10, onError: (e: unknown) => { errors.push(e); } });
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
  } finally { await s.close(); }
  return { bad: null, runs: 2 };
}
