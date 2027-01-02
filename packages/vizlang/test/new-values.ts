// `new` is a value never seen before (docs/design/item5-proof.md, Lemma 11): it differs from every value that the handler holds, also from
// one that left the state when the step began. The message that a handler takes is not in its queue any more, and the conversation whose
// timeout it handles is closed.
//   - each program compares a `new` with one value that a handler may hold, in two forms: in the first "they are equal" breaks the property,
//     which is proved; in the second "they are not", which breaks it. By the rule before this one `viz check` had the one or the other wrong;
//   - each form of the search gives that verdict: the default one, with every order of the loops, `--brokers` native and reference,
//     `--accelerate`, two workers; the engine of `--engine bdd` takes no `new`. The reference whose `new` never repeats gives it too;
//   - `viz run` replays each counterexample, and the runtime with the generated code and random values breaks the property with it, and does
//     what the model does on a trace to every branch of the program (differential/play-new.ts);
//   - a value that left the component comes back from the client when another `new` has its name, in the model and in the runtime (Lemma 12);
//   - a host's own source of values (`fresh`) that gives one that the instance holds, or none that is opaque: the step is refused with a code (NV, 4.3 there), and the trace says that no step of the model gives that. The step
//     of a timer or of a contract's timeout, which has no sender, is then made again by `serveHttp` and by `serveDurable`;
//   - mutations: each part of the rule, and of that check, left out, and the program that finds it.
//   tsx test/new-values.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { compare, inProcess, load, loadGenerated, semantics, traces } from "../../../test/conformance/harness.js";
import type { CheckOptions } from "../src/check/explore.js";
import { check, disposeWorkers, runComponent } from "../src/check/oracle.js";
import { Semantics, opaqueIn, type Action } from "../src/run/step.js";
import { DurableRuntime, StoreBreach } from "../src/runtime/durable/index.js";
import { serveDurable, serveHttp } from "../src/runtime/http-store.js";
import { Runtime, type Delivery, type Generated } from "../src/runtime/index.js";
import { MemoryStore } from "../src/runtime/store/memory.js";
import { wellFormed } from "../src/runtime/trace.js";
import { playNew } from "./differential/play-new.js";
import { referenceKeyed } from "./differential/reference.js";
import { eachMutant, type Mutation } from "./mutant.js";

/** a component that holds the values that it is given, and makes one value or six in a step */
const OWN = [`type T = opaque
contract Give { message A(v: T)  message Put(v: T)  message Six  message Ok  protocol { initial I  I ? A -> B  I ? Put -> B  I ? Six -> B  B ! Ok -> I } }
service S { provides cli: Give }`, `component C for S { var mine: T  var s: set T max 9  var a: T  var b: T  var c: T  var d: T  var e: T  var f: T
  on cli?A(v) { mine = new  send cli!Ok }  on cli?Put(v) { if size(s) < 9 { add v to s }  send cli!Ok }
  on cli?Six { a = new  b = new  c = new  d = new  e = new  f = new  send cli!Ok } }`] as const;
/** one that holds its key */
const KEYED = [`type T = opaque
contract Give { key k: T  message A  message Ok  protocol { initial I  I ? A -> B  B ! Ok -> I } }
service S { provides cli: Give }`, "component C for S per k: T { var mine: T  on cli?A { mine = new  send cli!Ok } }"] as const;
/** What is wrong in each case, or null. `steps`: a message, and the values that the host gives while it is handled. The last step is refused with
 *  `code` and changes nothing, and is taken when it comes again with a value that the instance never had; or, with `taken`, it is taken at once */
function sources(R: typeof Runtime, own: Generated, keyed: Generated): Record<string, string | null> {
  type Steps = [entity: string, msg: string, args: string[], gives: unknown[]][];
  const run = (steps: Steps, taken = false, g = own, code = "runtime.new_not_fresh"): string | null => {
    let gives: unknown[] = [], n = 0, k = 0;
    const told: unknown[] = [], rt = new R(g, { fresh: () => (gives.length ? gives.shift() as string : `#own-${++n}`), output: () => {}, onViolation: (_e, v) => { told.push((v as { code?: string }).code); } });
    for (const [at, [entity, msg, args, its]] of steps.entries()) {
      const before = JSON.stringify(rt.snapshot(entity)), send = (): string => { const d = rt.receive(entity, "cli", msg, args, { id: `m${k}` }); for (const o of d.sent) rt.settle(entity, o.port, o.ref ?? o.id); return d.outcome === "violation" ? `${d.violation!.kind} ${(d.violation as { code?: string }).code}` : d.outcome; };
      k++;
      gives = [...its];
      const got = send(), want = at === steps.length - 1 && !taken ? `runtime_error ${code}` : "received";
      if (got !== want) return `${msg} is ${got}`;
      if (want === "received") continue;
      if (JSON.stringify(rt.snapshot(entity)) !== before) return "the refused step changed the instance";
      gives = [];
      const again = send();
      if (again !== "received" || told.join() !== code) return `the message again is ${again}, and the host was told ${told.join()}`;
    }
    return null;
  };
  return {
    "a field of the message": run([["e", "A", ["#x"], ["#x"]]]),
    "a value of an earlier message, in a set": run([["e", "Put", ["#x"], []], ["e", "A", ["#y"], ["#x"]]]),
    "a value made before": run([["e", "A", ["#x"], ["#k"]], ["e", "A", ["#y"], ["#k"]]]),
    "a value of the same step": run([["e", "Six", [], ["#k", "#k"]]]),
    "the fifth value of a step is the second": run([["e", "Six", [], ["#1", "#2", "#3", "#4", "#2"]]]),
    "the sixth value of a step is the fifth": run([["e", "Six", [], ["#1", "#2", "#3", "#4", "#5", "#5"]]]),
    "the sixth value of a step is in the set": run([["e", "Put", ["#x"], []], ["e", "Six", [], ["#1", "#2", "#3", "#4", "#5", "#x"]]]),
    "the key of the instance, in its first step": run([["e", "A", [], ["#e"]]], false, keyed),
    "the key of the instance, in a later step": run([["e", "A", [], []], ["e", "A", [], ["#e"]]], false, keyed),
    [NOTHING]: run([["e", "A", ["#x"], [null]]], false, own, "runtime.not_opaque"),
    "a text that does not start with `#`": run([["e", "A", ["#x"], ["x"]]], false, own, "runtime.not_opaque"),
    // what the check does not see, and no proof needs (Lemma 12)
    "a value that left the instance is taken": run([["e", "A", ["#x"], []], ["e", "A", ["#y"], []], ["e", "A", ["#z"], ["#x"]]], true),
    "a value of another instance is taken": run([["e", "Put", ["#x"], []], ["f", "A", ["#y"], ["#x"]]], true),
  };
}
/** one that is given jobs by a broker: a job with `now` has its Nack at once, and another one its Ack at the next Go. The Go after that makes a value, and Six makes six. `tail`: after its Ack a conversation goes on.
 *  `per`: the key of the jobs is the one of the instance, so the name of their queue does not have it (`Runtime.qkey`). On a port with no key, or with `key exchange`, the typechecker takes no `redeliver` */
const JOBBED = (letters: string, { tail, per }: { tail?: true; per?: true } = {}) => [`type T = opaque
contract Deliver { key m: T  message Job(b: T, now: bool)  message Ack  message Nack${tail ? "  message Note" : ""}  queue 1  protocol { initial Ready  Ready ? Job -> Working  Working ! Ack -> ${tail ? "Tail  Tail ! Note -> " : ""}Done  Working ! Nack -> Ready } }
contract Ask { ${per ? "key a: T  " : ""}message Go  message Six  message Ok  protocol { initial I  I ? Go -> B  I ? Six -> B  B ! Ok -> I } }
service S { provides jobs: Deliver${per ? "" : " max 2"}  provides cli: Ask  faults { redeliver on jobs${letters} } }`, `component C for S${per ? " per id: T" : ""} { var mine: T  ${per ? "var got: bool" : "var job: T"}  var a: T  var b: T  var c: T  var d: T  var e: T  var f: T
${per ? `  on jobs?Job(x, now) { if now { send jobs!Nack } else { got = true } }
  on cli?Go { if got { send jobs!Ack  got = false } else { mine = new }  send cli!Ok }` : `  on jobs[m]?Job(x, now) { if now { send jobs[m]!Nack } else { job = m } }
  on cli?Go { if job != none { send jobs[job]!Ack  job = none } else { mine = new }  send cli!Ok }`}
  on cli?Six { a = new  b = new  c = new  d = new  e = new  f = new  send cli!Ok } }`] as const;
type Code = { Runtime: typeof Runtime; DurableRuntime: typeof DurableRuntime };
type Handed = { queue: { port: string }; done(how: "taken" | "absent"): void };
/** (to the durable runtime, a broker that does not know a message says that it is `absent`) */
const answered = (handed: Handed[], how: "taken" | "unknown"): void => { for (const h of handed.splice(0)) h.done(h.queue.port === "jobs" && how === "unknown" ? "absent" : "taken"); };
/** The same of what the instance holds of a broker's jobs, where no step reads it and the model's state has it. `host`: the runtime in process, the same stored and read again after
 *  each move, the durable one, and that one started again. In each case a job comes (`now`: see above), its answer settles as `how`, `after` comes, and the next step gets `gives`. It is refused or, with
 *  `taken`, it is not. `away`: the host has the option `fresh` as a runtime is made, and takes it away then. (In each case it is read once for each runtime.) `per`: as in `JOBBED` */
function waiting({ Runtime: R, DurableRuntime: D }: Code, lettered: Generated, plain: Generated, per?: true): Record<string, string | null> {
  const KEY = per ? "#e" : "#key", at = per ? {} : { key: KEY };
  type Host = "in process" | "stored" | "durable" | "durable, started again";
  const run = (host: Host, now: boolean, how: "taken" | "unknown", gives: string[], o: { msg?: string; taken?: true; unit?: true; away?: true; after?: [b: string, now: boolean]; g?: Generated } = {}): string | null => {
    const g = o.g ?? lettered, store = new MemoryStore(), handed: Handed[] = [], durable = host.startsWith("durable");
    let its: string[] = [], n = 0, k = 0, generation = 0, there = true, made = 0, reads = 0;
    const source = () => its.shift() ?? `#own-${++n}`, over = <T extends object>(opts: T): T => Object.defineProperty({ ...opts, output: () => {}, onViolation: () => {}, onNotice: () => {} }, "fresh", { get: () => { reads++; return there ? source : undefined; } });
    const begun = (): Runtime => { if (!durable) return new R(g, over({})); const d = new D(g, over({ store, generation: ++generation, transport: (h: Handed) => { handed.push(h); }, onUnknown: () => {}, onOwed: () => {} })); d.start(); return d as unknown as Runtime; };
    const start = (): Runtime => { there = true; made++; const rt = begun(); there = !o.away; return rt; };
    let rt = start();
    const send = (port: string, msg: string, values: unknown[] = [], at: { key?: string; delivery?: number } = {}): Delivery => {
      const d = o.unit ? rt.receiveUnit("e", port, [{ msg, values, id: `m${++k}`, ...at }], at) as unknown as Delivery & { deliveries: Delivery[] } : rt.receive("e", port, msg, values, { id: `m${++k}`, ...at, ...(durable ? { ack: () => {} } : {}) } as never);
      const sent = "deliveries" in d ? (d as { deliveries: Delivery[] }).deliveries.flatMap((x) => x.sent) : d.sent;
      if (durable) answered(handed, how); else for (const x of sent) rt.settle("e", x.port, x.ref ?? x.id, x.port === "jobs" ? how : "taken");
      if (host === "stored") { const data = JSON.parse(JSON.stringify(rt.exportInstance("e"))); rt = start(); rt.importInstance("e", data); }
      if (host === "durable, started again") rt = start();
      return d;
    };
    const job = (b: string, now: boolean): Delivery => send("jobs", "Job", [b, now], { ...at, delivery: 1 });
    for (const d of [job("#body", now), ...(now ? [] : [send("cli", "Go")]), ...(o.after ? [job(...o.after)] : [])]) if (!["received", "taken"].includes(d.outcome)) return `before it, a message is ${d.outcome}`;
    its = gives;
    const d = send("cli", o.msg ?? "Go"), v = ("deliveries" in d ? (d as unknown as { deliveries: Delivery[] }).deliveries[0]! : d).violation as { kind: string; code?: string } | undefined, got = v ? `${v.kind} ${v.code}` : d.outcome;
    its = [];
    if (got !== (o.taken ? "received" : "runtime_error runtime.new_not_fresh")) return `${o.msg ?? "Go"} is ${got}`;
    const next = send("cli", "Go");
    if (reads !== made) return `\`fresh\` is read ${reads} times, by ${made} runtimes`;
    return ["received", "taken"].includes(next.outcome) ? null : `the message again is ${next.outcome}`;
  };
  const hosts: Host[] = ["in process", "stored", "durable", "durable, started again"], on = (f: (h: Host) => string | null): string | null => hosts.map((h) => { const went = f(h); return went && `${h}: ${went}`; }).filter((x) => x !== null).join("; ") || null;
  return {
    "a field of a job that waits at its broker": on((h) => run(h, true, "taken", ["#body"])),
    "the key of a job that waits at its broker": on((h) => run(h, true, "taken", [KEY])),
    "the sixth value of a step is a field of a job that waits at its broker": on((h) => run(h, true, "taken", ["#1", "#2", "#3", "#4", "#5", "#body"], { msg: "Six" })),
    "a field of a job that waits at its broker, in a unit": run("in process", true, "taken", ["#body"], { unit: true }),
    "a value that nothing has is taken, beside a job whose Ack the broker does not know": on((h) => run(h, false, "unknown", ["#new"], { taken: true })),
    "a field of a job whose Ack the broker does not know": on((h) => run(h, false, "unknown", ["#body"])),
    "the key of a job whose Ack the broker does not know": on((h) => run(h, false, "unknown", [KEY])),
    [AWAY]: on((h) => run(h, false, "unknown", ["#body"], { away: true })),
    // what the model's state has no longer
    "a field of a job whose Ack the broker took is taken": on((h) => run(h, false, "taken", ["#body"], { taken: true })),
    "a field of a job whose Ack the broker does not know is taken, once another of its key came": on((h) => run(h, false, "unknown", ["#body"], { after: ["#other", true], taken: true })),
    // (the state has the key of the instance itself)
    ...(per ? {} : { "the key of a job whose Ack the broker does not know is taken, where it never gives a job up": on((h) => run(h, false, "unknown", [KEY], { g: plain, taken: true })) }),
  };
}
/** What is on record of a job whose Ack the broker does not know, and what comes of it. Its fields are there where the next job of its key may make its dead letter (f9-redelivery-proof.md, 9.4, L3), also on a
 *  port with no `dead_letter`, as the next version of the program may have it; and for the host's own source of values, where the broker may still give it up. Else they are not: each commit writes them */
function records({ Runtime: R, DurableRuntime: D }: Code, p: { lettered: Generated; plain: Generated; goesOn: Generated; goesOnPlain: Generated }, per?: true): Record<string, string | null> {
  const KEY = per ? "#e" : "#key", at = per ? {} : { key: KEY };
  type Source = "default" | "own";
  const play = (durable: boolean, from: [Generated, Source], to: [Generated, Source], then: "job" | "#body" | "its key" | "nothing"): string => {
    const store = new MemoryStore(), handed: Handed[] = [];
    let n = 0, k = 0, generation = 0;
    const start = ([g, source]: [Generated, Source]): Runtime => {
      const opts = { output: () => {}, onViolation: () => {}, onNotice: () => {}, ...(source === "own" ? { fresh: () => (n++ ? `#own-${n}` : then === "its key" ? KEY : then) } : {}) };
      if (!durable) return new R(g, opts);
      const d = new D(g, { ...opts, store, generation: ++generation, transport: (h) => { handed.push(h); }, onUnknown: () => {}, onOwed: () => {} });
      d.start();
      return d as unknown as Runtime;
    };
    let rt = start(from);
    const send = (port: string, msg: string, values: unknown[] = [], at: { key?: string; delivery?: number } = {}): string => {
      let d: Delivery;
      try { d = rt.receive("e", port, msg, values, { id: `m${++k}`, ...at, ...(durable ? { ack: () => {} } : {}) } as never); } catch (e) { return `it throws: ${(e as Error).message}`; }
      if (durable) answered(handed, "unknown"); else for (const x of d.sent) rt.settle("e", x.port, x.ref ?? x.id, x.port === "jobs" ? "unknown" : "taken");
      const v = d.violation as { code?: string } | undefined, its = (d as { inferred?: { event: { port: string; msg: string; key?: string; values: unknown[] } } }).inferred?.event;
      return `${v ? v.code : d.outcome}${its ? `, ${its.port}~${its.msg}(${[its.key, ...its.values].filter((y) => y !== undefined).join()})` : ""}`;
    };
    const job = (b: string): string => send("jobs", "Job", [b, false], { ...at, delivery: 1 }), was = [job("#body"), send("cli", "Go")].filter((x) => x !== "received");
    if (was.length) return `before it, a message is ${was.join()}`;
    const data = JSON.parse(JSON.stringify((durable ? (rt as unknown as { inner: Runtime }).inner : rt).exportInstance("e"))) as { broker: { dead: [string, { how: string; body?: unknown }][] } };
    if (then === "nothing") return data.broker.dead.map(([, x]) => `${x.how}: ${JSON.stringify(x.body ?? "no fields")}`).join();
    rt = start(to);
    if (!durable) rt.importInstance("e", data as never);
    return then === "job" ? job("#other") : send("cli", "Go");
  };
  const is = (want: string, f: (durable: boolean) => string): string | null => [false, true].map((durable) => { const went = f(durable); return went === want ? "" : `${durable ? "durable" : "in process"}: ${went}`; }).filter((x) => x).join("; ") || null;
  // (an event on a port with the key of the instance names none)
  const letter = `rejected, jobs~DeadLetter(${per ? "" : "#key,"}#body,false)`, here = 'presumed: {"m":"Job","a":["#body",false]}', none = 'presumed: "no fields"', same = (g: Generated, source: Source) => (durable: boolean) => play(durable, [g, source], [g, source], "nothing");
  return {
    "the next version of a program gives up a job that this one never does: the next job of its key makes its dead letter": is(letter, (d) => play(d, [p.goesOnPlain, "default"], [p.goesOn, "default"], "job")),
    "the next job of the key makes the dead letter, with the default source of values": is(letter, (d) => play(d, [p.goesOn, "default"], [p.goesOn, "default"], "job")),
    "the record of a job whose Ack the broker does not know has its fields": is(here, same(p.lettered, "own")),
    "the record of such a job has no fields with the default source": is(none, same(p.lettered, "default")),
    "the record of such a job has no fields where the broker never gives a job up": is(none, same(p.plain, "own")),
    // (the one thing of the model's state that a change of the host leaves unseen: B19 of f9-redelivery-proof.md)
    "a field of such a job is taken, where its record was made with the default source": is("received", (d) => play(d, [p.lettered, "default"], [p.lettered, "own"], "#body")),
    "the key of such a job is not taken, where its record was made with the default source": is("runtime.new_not_fresh", (d) => play(d, [p.lettered, "default"], [p.lettered, "own"], "its key")),
  };
}
/** The model's names, where the host takes the option away once the runtime is made: a job that waits at its broker stays in the state, by which the next value has its name */
function named({ Runtime: R, DurableRuntime: D }: Code, g: Generated): string | null {
  return [false, true].map((durable) => {
    const handed: Handed[] = [], opts = { fresh: "model" as "model" | undefined, output: () => {}, onViolation: () => {}, onNotice: () => {} }, own = { ...opts, store: new MemoryStore(), generation: 1, transport: (h: Handed) => { handed.push(h); }, onUnknown: () => {}, onOwed: () => {} };
    const d = durable ? new D(g, own) : null, rt = (d ?? new R(g, opts)) as Runtime;
    d?.start();
    delete own.fresh;
    delete opts.fresh;
    const send = (port: string, msg: string, values: unknown[], at: object): void => { const { sent } = rt.receive("e", port, msg, values, { ...at, ...(durable ? { ack: () => {} } : {}) } as never); if (durable) answered(handed, "taken"); else for (const x of sent) rt.settle("e", x.port, x.ref ?? x.id, "taken"); };
    send("jobs", "Job", ["#1", true], { id: "a", key: "#2", delivery: 1 });
    send("cli", "Go", [], { id: "b" });
    const { mine } = (durable ? (rt as unknown as { inner: Runtime }).inner : rt).exportInstance("e")!.state.v as { mine?: unknown };
    return mine === "#3" ? "" : `${durable ? "durable" : "in process"}: the job has #1 and #2, and \`new\` is ${String(mine)}`;
  }).filter((x) => x).join("; ") || null;
}
/** one whose timer and contract timeout make a value, 20 ms after a message; another message sets the one or the other anew, and one cancels it. An external may refuse the step otherwise */
const TIMED = [`type T = opaque
contract Ask { message Go(v: T)  message Stop  protocol { initial I  I ? Go -> I  I ? Stop -> I } }
contract Key { key k: T  message Go(v: T)  message Stop  message Late  protocol { initial I  I ? Go -> W  W ? Stop -> E  W ? Go -> V  V ? Go -> W  W after 20ms ? Late -> E  V after 20ms ? Late -> E } }
service S { provides timer: Ask  provides timeout: Key max 2  external fine(v: T): bool  time { timer lag 60s } }`, `component C for S { var mine: T  var x: T  timer t
  on timer?Go(v) { x = v  start t after 20ms }  on timer?Stop { cancel t }  on t { if fine(x) { mine = new } }
  on timeout[k]?Go(v) { x = v }  on timeout[k]?Stop { mine = none }  on timeout[k]?Late { if fine(x) { mine = new } } }`] as const;
type Served = { serveHttp: typeof serveHttp; serveDurable: typeof serveDurable; StoreBreach: typeof StoreBreach };
/** The step of a timer and of a contract's timeout for which the host's source gives a value that the instance has, over both adapters, in a time of the test's own: what the adapter does then, as the
 *  entries that it makes, each with the instant and the generation, and what the host is told. Each `retryDelay` is 100 ms */
async function timed({ serveHttp: overHttp, serveDurable: overStore, StoreBreach: Breach }: Served, g: Generated, sem: Semantics): Promise<Record<string, string | null>> {
  type Sends = (msg: "Go" | "Stop") => void;
  /** `bad`: how many of the first values the instance has; `until`: how long the time goes on; `then`: what the host does once the step was refused, and `told` as it is told of it; `late`: the step comes after the
   *  lag, and `breaks`, an `onBreach` that throws; `hears`: it has `onViolation`; `own`: and a `schedule`; `again`: the service is started again; `want`: what comes of it (`durable`: over `serveDurable`) */
  interface Case { bad?: number; options?: object; until?: number; then?: (s: { send: Sends; close(): Promise<void>; fire(): void }) => void | Promise<void>; told?: (send: Sends) => void; late?: true; breaks?: true; hears?: true; own?: true; again?: true; want: string; durable?: string }
  const real = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout }, due = new Map<unknown, { at: number; go(): void }>();
  let now = 0;
  const aTurn = () => new Promise<void>((go) => { setImmediate(go); });
  /** the time goes on to the instant `until`, by 500 callbacks at the most (a wait of 0 ms for ever) */
  const goesTo = async (until: number): Promise<void> => {
    for (let n = 0; n < 500; n++) {
      const next = [...due].sort(([, a], [, b]) => a.at - b.at)[0];
      if (!next || next[1].at > until) break;
      due.delete(next[0]);
      now = Math.max(now, next[1].at);
      next[1].go();
      await aTurn();
    }
    now = Math.max(now, until);
  };
  const play = async (port: "timer" | "timeout", durable: boolean, c: Case): Promise<string> => {
    now = 0;
    due.clear();
    let k = 0, generation = 0, armed: { timer: string; port: string; msg: string; generation: number; key?: string } | undefined;
    // (`lines`: the trace of each start. The runs of one store are one trace)
    const store = new MemoryStore(), calls: [at: number, what: string][] = [], told: string[] = [], lines: string[][] = [];
    const host = {
      clock: () => now + (c.late && now >= 20 ? 120_000 : 0), retryDelay: 100, peers: {}, onNotice: () => {}, fresh: () => (k++ < (c.bad ?? 1) ? "#x" : `#own-${k}`), externals: { fine: () => true }, onError: (e: Error) => { told.push(e.name); c.told?.(send); },
      ...(c.hears ? { onViolation: () => { told.push("onViolation"); } } : {}), ...(c.own ? { schedule: (t: typeof armed) => { armed = t; } } : {}), ...(c.breaks ? { onBreach: () => { throw new Breach("another", { verdict: "breach", failed: ["of another instance"] } as never); } } : {}), ...c.options,
    };
    const start = async () => {
      const its: string[] = [], write = (line: string): void => { its.push(line); }, traced = { ...host, trace: durable ? () => ({ write, sync: () => {} }) : write };
      lines.push(its);
      const s = await (durable ? overStore(g, { ...traced, store, generation: ++generation, peerAuth: "none" } as never) : overHttp(g, traced as never, traced as never)), rt = s.runtime as unknown as Record<"fire" | "timeout", (...a: unknown[]) => Delivery>;
      for (const how of ["fire", "timeout"] as const) {
        const f = rt[how].bind(rt);
        rt[how] = (...a) => {
          const at = now, n = calls.push([at, ""]) - 1, own = String(a[how === "fire" ? 2 : 3]);
          try { const d = f(...a), v = d.violation as { kind: string; code?: string } | undefined; calls[n] = [at, `${own} ${v ? v.code ?? v.kind : d.outcome}`]; return d; } catch (e) { calls[n] = [at, `${own} throws ${(e as Error).name}`]; throw e; }
        };
      }
      return s;
    };
    let s = await start(), m = 0, over = false;
    const close = async (): Promise<void> => { if (durable && !over) (s.runtime as unknown as { exportTrace(): unknown }).exportTrace(); over = true; await s.close(); };
    const send = (msg: "Go" | "Stop"): void => { s.runtime.receive("e", port, msg, msg === "Go" ? ["#x"] : [], { id: `m${++m}`, ...(port === "timeout" ? { key: "#k" } : {}) }); };
    send("Go");
    await goesTo(20);
    await c.then?.({ send, close, fire: () => { const t = armed!; if (port === "timer") s.runtime.fire("e", t.timer, t.generation); else s.runtime.timeout("e", t.port, t.msg, t.generation, t.key); } });
    if (c.again) { await close(); calls.push([now, "started again"]); s = await start(); over = false; }
    await goesTo(c.until ?? 1000);
    await close();
    // (each try that was refused is in the trace, with its cause. A start that makes no step writes nothing, and the next run of a store may export an entry again, as the same line)
    for (const part of durable ? [lines] : lines.filter((l) => l.length).map((l) => [l])) { const w = wellFormed(part, { sem }); if (!w.ok) return `the trace breaks ${w.rule}: ${w.why}`; }
    // (and each of these causes is the host's: the entry says that no step of the model gives it, item2-proof.md 3.2)
    const its = (l: string) => (JSON.parse(l) as { refusal?: { violation: { code?: string; host?: true } } }).refusal?.violation, cause = (l: string) => its(l)?.code, unsaid = lines.flat().find((l) => its(l) && !its(l)!.host);
    if (unsaid) return `the trace has ${cause(unsaid) ?? "what `fresh` threw"} as a violation that a step of the model can give`;
    const refused = [...new Set(lines.flat())].filter((l) => cause(l) === "runtime.new_not_fresh").length, tried = calls.filter(([, x]) => /new_not_fresh|throws StoreBreach/.test(x)).length;
    if (refused !== tried) return `${tried} tries were refused, and the trace has ${refused}`;
    const gaps = [...new Set(calls.slice(1).map(([at], i) => at - calls[i]![0]))];
    return `${calls.length > 5 ? `${calls.length} times, each ${gaps.join(" or ")} ms after the last: ${[...new Set(calls.map(([, x]) => x))].join()}` : calls.map(([at, x]) => `${at}: ${x}`).join(", ")}; told ${told.length > 5 ? `${told.length} times` : told.join() || "nothing"}`;
  };
  const no = "20: 1 runtime.new_not_fresh", CASES: Record<string, Case> = {
    [AGAIN]: { want: `${no}, 120: 1 received; told RefusedStep` },
    [EVER]: { bad: Infinity, until: 4000, want: "40 times, each 100 ms after the last: 1 runtime.new_not_fresh; told RefusedStep,RefusedStep" },
    "for ever, and `onViolation` hears of each": { bad: Infinity, until: 1000, hears: true, want: "10 times, each 100 ms after the last: 1 runtime.new_not_fresh; told 10 times" },
    "the timer is cancelled meanwhile": { then: ({ send }) => { send("Stop"); }, want: `${no}; told RefusedStep` },
    "the timer is set anew meanwhile": { then: ({ send }) => { send("Go"); }, want: `${no}, 40: 2 received; told RefusedStep` },
    [TOLD]: { told: (send) => { send("Stop"); }, want: `${no}; told RefusedStep` },
    "the adapter is closed meanwhile": { then: ({ close }) => close(), want: `${no}; told RefusedStep` },
    "the service is started again meanwhile": { again: true, want: `${no}, 20: started again; told RefusedStep`, durable: `${no}, 20: started again, 20: 1 received; told RefusedStep` },
    [LATE]: { late: true, breaks: true, want: `${no}, 120: 1 received; told RefusedStep,HookError`, durable: "20: 1 throws StoreBreach, 120: 1 received; told StoreBreach,RefusedStep" },
    // (the host has what the call gives, and may make the same call again)
    "the host arms its timers itself": { own: true, then: async ({ fire }) => { fire(); await goesTo(500); fire(); fire(); }, want: `${no}, 500: 1 received, 500: 1 discarded; told nothing` },
    // what the next try would refuse again, and what stays open (B24 of docs/design/f9-redelivery-proof.md)
    [OTHER]: { options: { externals: { fine: () => "yes" } }, want: "20: 1 runtime.adapter_not_boolean; told RefusedStep" },
    "`fresh` throws": { options: { fresh: () => { throw new Error("no value"); } }, want: "20: 1 runtime_error; told RefusedStep" },
    [PLAIN]: { options: { fresh: () => "x" }, want: "20: 1 runtime.not_opaque; told RefusedStep" },
  };
  try {
    Object.assign(globalThis, { setTimeout: (go: () => void, ms = 0) => { const h = {}; due.set(h, { at: now + ms, go }); return h; }, clearTimeout: (h: unknown) => { if (!due.delete(h)) real.clearTimeout(h as never); } });
    Object.defineProperty(performance, "now", { value: () => now, configurable: true });
    const all: Record<string, string | null> = {};
    for (const [name, c] of Object.entries(CASES)) {
      const bad: string[] = [];
      for (const port of ["timer", "timeout"] as const) for (const durable of [false, true]) {
        const got = await play(port, durable, c), want = (durable && c.durable) || c.want;
        if (got !== want) bad.push(`${durable ? "serveDurable" : "serveHttp"}, a ${port}: ${got}`);
      }
      all[name] = bad.join("; ") || null;
    }
    return all;
  } finally { Object.assign(globalThis, real); delete (performance as { now?: unknown }).now; }
}
/** (the cases on a port with the key of the instance) */
const PER = ", its key the instance's";
const AWAY = "a field of a job whose Ack the broker does not know, where the host took `fresh` away once the runtime was made", AGAIN = "the step is made again after `retryDelay`, and is taken once", EVER = "a source that gives no other value: each `retryDelay`, and `onError` is told of the first and of every 32nd",
  TOLD = "the timer is cancelled as the host is told", LATE = "the step is late, and `onBreach` throws", OTHER = "a step refused for another cause is not made again", PLAIN = "`fresh` gives a text that is no opaque value", NOTHING = "no value, which the component would store as `none`", NAMED = "the model's names, where the host took `fresh` away once the runtime was made";
const CHECK = "made.includes(v) || holdsOpaque(state, v)", KEPT = "all = opaqueIn(made, opaqueIn(state));", WAITS = "a field of a job that waits at its broker", ASKED = "a field of a job whose Ack the broker does not know", NEXT = "the next version of a program gives up a job that this one never does: the next job of its key makes its dead letter", LETTER = "the next job of the key makes the dead letter, with the default source of values";
const CHECKS: (Mutation & { finds: string[] })[] = [
  { name: "the host's value is not looked for", file: "runtime/index.ts", from: "if (held(v, made, current!))", to: "if (false as boolean)", finds: ["a field of the message", "a value of the same step", "the sixth value of a step is the fifth"] },
  { name: "it is taken whatever it is", file: "runtime/index.ts", from: 'if (typeof v !== "string" || !v.startsWith("#"))', to: "if (false as boolean)", finds: [NOTHING] },
  { name: "it is not looked for in the state", file: "runtime/index.ts", from: CHECK, to: "made.includes(v)", finds: ["a field of the message", "a value of an earlier message, in a set", "a value made before", "the key of the instance, in its first step", "the key of the instance, in a later step"] },
  { name: "it is not looked for among the first values of the step", file: "runtime/index.ts", from: CHECK, to: "holdsOpaque(state, v)", finds: ["a value of the same step"] },
  { name: "the set has not the values of the state", file: "runtime/index.ts", from: KEPT, to: "all = opaqueIn(made);", finds: ["the sixth value of a step is in the set"] },
  { name: "the set has not the values of the step before it was made", file: "runtime/index.ts", from: KEPT, to: "all = opaqueIn(state);", finds: ["the fifth value of a step is the second"] },
  { name: "the set gets no later value of the step", file: "runtime/index.ts", from: " else all.add(made[made.length - 1] as string);", to: "", finds: ["the sixth value of a step is the fifth"] },
  { name: "what waits at a broker is not looked for", file: "runtime/index.ts", from: "if (ledger) for (const x of this.beside(state, ledger)) if (holdsOpaque(x, v)) return true;", to: "", finds: [WAITS, `${WAITS}, in a unit`, ASKED] },
  { name: "the set has not what waits at a broker", file: "runtime/index.ts", from: "if (ledger) for (const x of this.beside(state, ledger)) opaqueIn(x, all);", to: "", finds: ["the sixth value of a step is a field of a job that waits at its broker"] },
  { name: "the conversations at rest are left out", file: "runtime/index.ts", from: "    yield* L.rest.values();\n", to: "", finds: [WAITS, "the key of a job that waits at its broker"] },
  { name: "the messages whose Ack the broker does not know are left out", file: "runtime/index.ts", from: 'if (x.how === "presumed" && x.q !== undefined) {', to: "if (false as boolean && x.q !== undefined) {", finds: [ASKED, "the key of a job whose Ack the broker does not know"] },
  { name: "of such a message the fields alone count", file: "runtime/index.ts", from: "yield [this.keyIn(s, i, x.q), x.body?.a];", to: "yield x.body?.a;", finds: ["the key of a job whose Ack the broker does not know"] },
  { name: "its key is read from the name of its queue, which has none where it is the key of the instance", file: "runtime/index.ts", from: "yield [this.keyIn(s, i, x.q), x.body?.a];", to: 'yield [JSON.parse(x.q.slice(x.q.indexOf("|") + 1)), x.body?.a];', finds: [`a value that nothing has is taken, beside a job whose Ack the broker does not know${PER}`, `${ASKED}${PER}`] },
  { name: "its fields are not kept", file: "runtime/index.ts", from: "...(placed || this.keepsFields(i) ? { body: { m: c.rd.m, a: c.rd.a } } : {}), ", to: "", finds: [ASKED, NEXT, LETTER] },
  { name: "they are kept for `new` alone", file: "runtime/index.ts", from: "placed || this.keepsFields(i) ?", to: "this.keepsFields(i) ?", finds: [NEXT, LETTER] },
  { name: "they are kept where the broker may give the job up by this version of the program", file: "runtime/index.ts", from: "placed || this.keepsFields(i) ?", to: "N !== undefined ?", finds: [NEXT] },
  { name: "they are kept for the dead letter that the next job makes, and not for `new`", file: "runtime/index.ts", from: "placed || this.keepsFields(i) ?", to: "placed ?", also: [["if (x.body && !this.keepsFields(Number(x.q!.slice(0, x.q!.indexOf(\"|\"))))) delete x.body;", "delete x.body;"]], finds: [ASKED] },
  { name: "they are kept as the option `fresh` is now, which was read as the runtime was made", file: "runtime/index.ts", from: 'this.newBy === "host" && this.brokerOf(i)', to: 'typeof this.opts.fresh === "function" && this.brokerOf(i)', finds: [AWAY, ASKED] },
  { name: "a conversation is at rest as the option `fresh` is now", file: "runtime/index.ts", from: 'this.newBy === "model") return;', to: '(this.opts.fresh !== undefined && typeof this.opts.fresh !== "function")) return;', finds: [NAMED, WAITS] },
  { name: "the model's names are given while a conversation is at rest", file: "runtime/index.ts", from: ' || this.newBy === "model") return;', to: ") return;", finds: [NAMED] },
  { name: "they are kept for a source that is not looked for", file: "runtime/index.ts", from: 'this.newBy === "host" && this.brokerOf(i)', to: "this.brokerOf(i)", finds: ["the record of such a job has no fields with the default source"] },
  { name: "they are kept where the broker never gives one up", file: "runtime/index.ts", from: 'return this.newBy === "host" && this.brokerOf(i)?.deadLetter !== undefined;', to: 'return this.newBy === "host";', finds: ["the record of such a job has no fields where the broker never gives a job up"] },
  { name: "they stay when it is not known where the broker can be", file: "runtime/index.ts", from: "if (x.body && !this.keepsFields(Number(x.q!.slice(0, x.q!.indexOf(\"|\"))))) delete x.body;", to: "", finds: ["the record of such a job has no fields with the default source"] },
  { name: "its fields go when it is not known where the broker can be", file: "runtime/index.ts", from: "if (x.body && !this.keepsFields(Number(x.q!.slice(0, x.q!.indexOf(\"|\"))))) delete x.body;", to: "delete x.body;", finds: [ASKED] },
  { name: "such a message counts where the broker never gives one up", file: "runtime/index.ts", from: "if (this.brokerOf(i)?.deadLetter !== undefined) yield", to: "yield", finds: ["the key of a job whose Ack the broker does not know is taken, where it never gives a job up"] },
  { name: "a step of a unit has a state of its own, which the source of values does not see", file: "runtime/index.ts", from: '"made", "current"', to: '"made"', finds: [`${WAITS}, in a unit`] },
];
/** (of the adapters' timers, and what the trace says of them) `on`: the one that the case finds, for a timer and for a contract's timeout */
const ADAPTERS: (Mutation & { finds: string[]; on: "serveHttp" | "serveDurable" })[] = [
  { name: "serveHttp does not make the step of a timer again", on: "serveHttp", file: "runtime/http.ts", from: "if (again) hold(t, pause, a); else cutsEnd(opts, t);", to: "if (!again) cutsEnd(opts, t);", finds: [AGAIN, EVER, LATE] },
  { name: "serveDurable does not", on: "serveDurable", file: "runtime/http.ts", from: "if (notFresh(d)) again(); else cutsEnd(opts, t);", to: "if (!notFresh(d)) cutsEnd(opts, t);", finds: [AGAIN, EVER] },
  { name: "serveDurable does not where an error comes with the refusal", on: "serveDurable", file: "runtime/http.ts", from: "        if (notFresh(its)) again();\n", to: "", finds: [LATE] },
  { name: "serveHttp makes it again at once", on: "serveHttp", file: "runtime/http.ts", from: "if (again) hold(t, pause, a);", to: "if (again) hold(t, 0, a);", finds: [AGAIN] },
  { name: "serveDurable makes it again at once", on: "serveDurable", file: "runtime/http.ts", from: "hold(t, Math.max(1, retryDelay), armedNow());", to: "hold(t, 0, armedNow());", finds: [AGAIN] },
  { name: "serveDurable waits longer each time", on: "serveDurable", file: "runtime/http.ts", from: "hold(t, Math.max(1, retryDelay), armedNow());", to: "hold(t, Math.max(1, retryDelay), a);", finds: [EVER] },
  ...(["serveHttp", "serveDurable"] as const).map((on) => ({ name: `a step refused for any cause is made again, over ${on}`, on, file: "runtime/http.ts" as const, from: 'd?.outcome === "violation" && d.violation?.code === "runtime.new_not_fresh";', to: 'd?.outcome === "violation";', finds: [OTHER] })),
  { name: "serveHttp tells of it first, and holds the timer then", on: "serveHttp", file: "runtime/http.ts", from: "if (again) hold(t, pause, a); else cutsEnd(opts, t);", to: "if (!again) cutsEnd(opts, t);", also: [["undefined, again);\n", "undefined, again);\n        if (again) hold(t, pause, a);\n"]], finds: [TOLD] },
  { name: "serveDurable tells of it first, and holds the timer then", on: "serveDurable", file: "runtime/http.ts", from: "if (notFresh(d)) again(); else cutsEnd(opts, t);", to: "if (!notFresh(d)) cutsEnd(opts, t);", also: [["        refusal(d);\n", "        refusal(d);\n        if (notFresh(d)) again();\n"]], finds: [TOLD] },
  { name: "serveHttp tells of each", on: "serveHttp", file: "runtime/http.ts", from: "new RefusedStep(d.violation), undefined, again);", to: "new RefusedStep(d.violation));", finds: [EVER] },
  { name: "serveDurable tells of each", on: "serveDurable", file: "runtime/http.ts", from: "report(new RefusedStep(d.violation), t, undefined, notFresh(d));", to: "report(new RefusedStep(d.violation), t);", finds: [EVER] },
  { name: "serveHttp counts each as the first", on: "serveHttp", file: "runtime/http.ts", from: "if (again) hold(t, pause, a); else cutsEnd(opts, t);", to: "if (again) hold(t, pause, a);\n        cutsEnd(opts, t);", finds: [EVER] },
  { name: "the trace has the refusal for a value that the instance has as one that the model can give", on: "serveHttp", file: "runtime/trace.ts", from: ', "runtime.new_not_fresh"', to: "", finds: [AGAIN, EVER] },
  { name: "and so that for a value that is not opaque", on: "serveDurable", file: "runtime/trace.ts", from: ', "runtime.not_opaque"', to: "", finds: [PLAIN] },
  { name: "serveDurable counts each as the first", on: "serveDurable", file: "runtime/http.ts", from: "if (notFresh(d)) again(); else cutsEnd(opts, t);", to: "if (notFresh(d)) again();\n        cutsEnd(opts, t);", finds: [EVER] },
];

let failures = 0;
const line = (ok: boolean, what: string): void => { if (!ok) failures++; console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`); };

/** `component`: with the message that the client gets when the two values are equal, and the one when they are not. `broker`, `timed`: what the
 *  reference, or the player with random values, does not take */
interface Case { name: string; service: string; component(equal: string, not: string): string; broker?: true; timed?: true; orders?: true }
const GO = "contract Ask { message Go  message Ok  message Bad  protocol { initial I  I ? Go -> B  B ! Ok -> I  B ! Bad -> I } }";
const OUT = "contract Out { message Ok  message Bad  queue 2  protocol { initial I  I ? Ok -> I  I ? Bad -> I } }";
const TWO = "message B  message Ok  message Bad  queue 2  protocol { initial I  I ? A -> J  J ? B -> K  K ! Ok -> I  K ! Bad -> I }";
const JOBS = `type T = opaque  type K = opaque
contract Deliver { key m: K  message Job(b: T)  message Ack  message Nack  queue 1  protocol { initial Ready  Ready ? Job -> Working  Working ! Ack -> Done  Working ! Nack -> Ready } }
${OUT}`;
const asked = (up: string, rest = "", port = ""): string => `type T = opaque
${GO}
contract Up { ${up} }
service S { provides cli: Ask  requires up: Up${port}  ${rest}  property p: never cli!Bad }`;
const CASES: Case[] = [
  { name: "a field, on a port that the component requires",
    service: asked("message Q  message A(v: T)  protocol { initial I  I ? Q -> W  W ! A -> I }"),
    component: (x, y) => `component C for S { var mine: T  on cli?Go { send up!Q }  on up?A(v) { mine = new  if mine == v { send cli!${x} } else { send cli!${y} } } }` },
  { name: "a field, in a `key exchange`",
    service: asked("key exchange  message Q  message A(v: T)  protocol { initial I  I ? Q -> W  W ! A -> D }"),
    component: (x, y) => `component C for S { var mine: T  on cli?Go { send up!Q }  on up?A(v) { mine = new  if mine == v { send cli!${x} } else { send cli!${y} } } }` },
  { name: "a field, on a keyed port",
    service: asked("key k: T  message Q  message A(v: T)  protocol { initial I  I ? Q -> W  W ! A -> D }", "", " max 1"),
    component: (x, y) => `component C for S { var mine: T  on cli?Go { mine = new  send up[mine]!Q }
  on up[k]?A(v) { mine = new  if v == k { send cli!Ok } else { if mine == v { send cli!${x} } else { send cli!${y} } } } }` },
  { name: "the key of a conversation that this message ends",
    service: asked("key k: T  message Q  message A  protocol { initial I  I ? Q -> W  W ! A -> D }", "", " max 1"),
    component: (x, y) => `component C for S { var mine: T  on cli?Go { mine = new  send up[mine]!Q  mine = none }  on up[k]?A { mine = new  if mine == k { send cli!${x} } else { send cli!${y} } } }` },
  { name: "the key of a conversation closed by its timeout", timed: true,
    service: asked("key k: T  message Q  message A  message Late  protocol { initial I  I ? Q -> W  W ! A -> D  W after 5s ! Late -> D }", "time { timer lag 0ms }", " max 1"),
    component: (x, y) => `component C for S { var mine: T  on cli?Go { mine = new  send up[mine]!Q  mine = none }  on up[k]?A { send cli!Ok }
  on up[k]?Late { mine = new  if mine == k { send cli!${x} } else { send cli!${y} } } }` },
  { name: "a field, on a port that the component provides, with the client's next message on its way",
    service: `type T = opaque\ncontract Give { message A(v: T)  ${TWO} }\nservice S { provides cli: Give  property p: never cli!Bad }`,
    component: (x, y) => `component C for S { var mine: T  var same: bool  on cli?A(v) { mine = new  same = mine == v }  on cli?B { if same { send cli!${x} } else { send cli!${y} } } }` },
  { name: "the sender of a message, with the client's next one on its way",
    service: `type T = opaque\ncontract Give { message A  ${TWO} }\nservice S { provides cli: Give from T  allow { cli?A by any  cli?B by any }  property p: never cli!Bad }`,
    component: (x, y) => `component C for S { var mine: T  var same: bool  on cli?A from who { mine = new  same = mine == who }  on cli?B { if same { send cli!${x} } else { send cli!${y} } } }` },
  { name: "a field, on a port with `dedup` and a copy left",
    service: `type T = opaque\ncontract Give { message A(v: T)  ${TWO} }\nservice S { provides cli: Give dedup  property p: never cli!Bad  faults { dup 1 } }`,
    component: (x, y) => `component C for S { var mine: T  var same: bool  on cli?A(v) { mine = new  same = mine == v }  on cli?B { if same { send cli!${x} } else { send cli!${y} } } }` },
  { name: "a field of an answer that comes twice or late",
    service: asked("message Q  message A(v: T)  queue 2  protocol { initial I  I ? Q -> W  W ! A -> I }", "faults { dup 1 on up, reorder 1 on up }"),
    component: (x, y) => `component C for S { var mine: T  on cli?Go { send up!Q }  on up?A(v) { mine = new  if mine == v { send cli!${x} } else { send cli!${y} } } }` },
  // (by the rule before, the counterexample of the search was none when it was played again, and `viz check` ended with an internal error)
  { name: "a field of a job that the broker may send again", broker: true,
    service: `${JOBS}\nservice S { provides jobs: Deliver max 1  requires out: Out  faults { redeliver on jobs, dead_letter 2 on jobs, dup 1 on jobs }  property p: never out!Bad }`,
    component: (x, y) => `component C for S { var mine: T  var once: bool  on jobs[m]?Job(b) { send jobs[m]!Ack  if not once { once = true  mine = new  if mine == b { send out!${x} } else { send out!${y} } } } }` },
  { name: "a field of a job on a port with `redeliver` and `dedup`", broker: true,
    service: `${JOBS}\nservice S { provides jobs: Deliver max 1 dedup  requires out: Out  faults { redeliver on jobs }  property p: never out!Bad }`,
    component: (x, y) => `component C for S { var mine: T  var once: bool  on jobs[m]?Job(b) { send jobs[m]!Ack  if not once { once = true  mine = new  if mine == b { send out!${x} } else { send out!${y} } } } }` },
  { name: "the argument of a `pure` external, and its answer",
    service: asked("message Q  message A(v: T)  protocol { initial I  I ? Q -> W  W ! A -> I }", "external pure f(x: T): bool"),
    component: (x, y) => x === "Bad" ? `component C for S { var mine: T  var a: bool  on cli?Go { send up!Q }  on up?A(v) { a = f(v)  mine = new  if mine == v { send cli!Bad } else { send cli!Ok } } }`
      : `component C for S { var mine: T  var a: bool  var b: bool  on cli?Go { send up!Q }  on up?A(v) { a = f(v)  mine = new  b = f(mine)  if a == b { send cli!${x} } else { send cli!${y} } } }` },
  { name: "an element that the handler takes out of a set first", orders: true,
    service: `type T = opaque\ncontract Give { message A(v: T)  message Ok  message Bad  protocol { initial I  I ? A -> B  B ! Ok -> I  B ! Bad -> I } }
contract Up { message Q  message A  protocol { initial I  I ? Q -> W  W ! A -> I } }\nservice S { provides cli: Give  requires up: Up  property p: never cli!Bad }`,
    component: (x, y) => `component C for S { var mine: T  var s: set T max 1  var same: bool  on cli?A(v) { if size(s) == 0 { add v to s }  send up!Q }
  on up?A { same = false  for x in s { remove x from s  mine = new  if mine == x { same = true } }  if same { send cli!${x} } else { send cli!${y} } } }` },
  { name: "the key and a field of an entry that the handler removes first", orders: true,
    service: `type T = opaque\ncontract Give { message A(v: T, w: T)  message Ok  message Bad  protocol { initial I  I ? A -> B  B ! Ok -> I  B ! Bad -> I } }
contract Up { message Q  message A  protocol { initial I  I ? Q -> W  W ! A -> I } }\nservice S { provides cli: Give  requires up: Up  property p: never cli!Bad }`,
    component: (x, y) => `component C for S { var mine: T  var old: T  var m: map T -> { f: T } max 1  var same: bool  on cli?A(v, w) { if size(m) == 0 { m[v] = { f: w } }  send up!Q }
  on up?A { same = false  for x in m { old = m[x].f  remove m[x]  mine = new  if mine == x or mine == old { same = true }  old = none }  if same { send cli!${x} } else { send cli!${y} } } }` },
  { name: "the key of an entry whose timer fires, removed first", timed: true,
    service: `type T = opaque\ncontract Give { message A(v: T)  message Ok  message Bad  protocol { initial I  I ? A -> B  B ! Ok -> I  B ! Bad -> I } }\nservice S { provides cli: Give  time { timer lag 0ms }  property p: never cli!Bad }`,
    component: (x, y) => `component C for S { var mine: T  var m: map T -> { t: timer } max 1  on cli?A(v) { if size(m) == 0 { m[v] = { }  start m[v].t after 5s } else { send cli!Ok } }
  on m[j].t { remove m[j]  mine = new  if mine == j { send cli!${x} } else { send cli!${y} } } }` },
  { name: "the key of the instance, in a `per` component",
    service: `type T = opaque\ncontract Give { key k: T  message A  message Ok  message Bad  protocol { initial I  I ? A -> B  B ! Ok -> I  B ! Bad -> I } }\nservice S { provides cli: Give  property p: never cli!Bad }`,
    component: (x, y) => `component C for S per k: T { var mine: T  on cli?A { mine = new  if mine == k { send cli!${x} } else { send cli!${y} } } }` },
  { name: "a value that `new` made in the same step, kept by a loop alone", orders: true,
    service: `type T = opaque\n${GO}\nservice S { provides cli: Ask  property p: never cli!Bad }`,
    component: (x, y) => `component C for S { var mine: T  var s: set T max 1  var same: bool  on cli?Go { mine = new  add mine to s  mine = none  same = false
    for x in s { remove x from s  mine = new  if mine == x { same = true } }  mine = none  if same { send cli!${x} } else { send cli!${y} } } }` },
  { name: "the value of an event of the same step, in `only if`",
    service: `type T = opaque\ncontract Ask { message Go  message R(v: T)  protocol { initial I  I ? Go -> B  B ! R -> I } }
contract Up { message Q  message A(v: T)  protocol { initial I  I ? Q -> W  W ! A -> I } }\nservice S { provides cli: Ask  requires up: Up  property p: cli!R(x) only if up?A(x) }`,
    component: (x) => `component C for S { var mine: T  on cli?Go { send up!Q }  on up?A(v) { mine = new  ${x === "Bad" ? "send cli!R(v)" : "send cli!R(mine)"}  mine = none } }` },
];
const FORMS: [name: string, opts: CheckOptions][] = [["default", {}], ["every order", { everyOrder: true }], ["--brokers native", { brokers: "native" }], ["--brokers reference", { brokers: "reference" }],
  ["--accelerate", { accelerate: true }], ["--workers 2", { workers: 2 }]];
const say = (r: ReturnType<typeof check>): string => (r.result === "violation" ? `violation ${r.kind} ${r.property ?? ""}` : r.result === "error" ? `error ${r.errors[0]!.code}` : r.result);
/** what a check says, an internal error too: by the rule before, one program ended with "the replay does not reproduce the violation" */
const said = (by: typeof check, ...x: Parameters<typeof check>): string => { try { return say(by(...x)); } catch (e) { return `throws "${(e as Error).message}"`; } };
const WANT = ["proved", "violation property p"] as const;
const text = (c: Case, form: 0 | 1): string => (form === 0 ? c.component("Bad", "Ok") : c.component("Ok", "Bad"));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-new-"));
try {
  let n = 0;
  for (const c of CASES) for (const form of [0, 1] as const) {
    const component = text(c, form), bad: string[] = [];
    for (const [name, opts] of FORMS) { const got = said(check, c.service, component, opts); if (got !== WANT[form]) bad.push(`${name}: ${got}`); }
    const name = `${c.name}, ${form === 0 ? "equal is bad: proved" : "not equal is bad: violated"}`;
    if (bad.some((x) => x.includes("throws"))) { line(false, `${name}: ${bad.join("; ")}`); continue; }
    const e4 = say(check(c.service, component, { engine: "bdd" }));
    if (e4 !== "error type.outside_e4") bad.push(`--engine bdd: ${e4}`);
    const r = check(c.service, component), pair = load(c.service, component), generated = await loadGenerated(pair, tmp, `m${n++}`);
    if (!c.timed && !c.broker) {
      const ref = referenceKeyed(c.service, component, { everNew: true, maxStates: 50_000 });
      const ok = form === 0 ? ref.result === "proved" : ref.result === "violation" && r.result === "violation" && ref.level === r.steps.length - 2 && ref.failures.some((f) => f.kind === "property" && f.property === "p");
      if (!ok) bad.push(`the reference: ${JSON.stringify(ref)}`);
    }
    let played = 0;
    const play = (on: Parameters<typeof playNew>[2], ends?: string): string | null =>
      playNew(pair, generated, on, { ends }) ?? (c.service.includes("external pure") ? null : playNew(pair, generated, on, { ends, remembered: { sent: 0, renamed: 0 } }));
    const plays = async (steps: { act: unknown; externals?: readonly { result: boolean }[] }[] | null, all: ReturnType<typeof traces>["traces"]): Promise<void> => {
      for (const t of [...(steps ? [{ target: "counterexample", steps: steps.map((s) => ({ act: s.act as never, externals: (s.externals ?? []).map((x) => x.result) })) }] : []), ...all]) {
        const diff = c.broker ? await compare(pair, t, inProcess(generated, pair.service, `e${++played}`)) : (played++, play(t.steps, steps && t.target === "counterexample" ? "property p" : undefined));
        if (diff) { bad.push(`the runtime, on the trace to "${t.target}": ${diff}`); break; }
      }
    };
    let cx: { act: unknown; externals?: readonly { result: boolean }[] }[] | null = null;
    if (r.result === "violation") {
      const again = runComponent(c.service, component, { trace: r.steps });
      if (again.result !== "violation" || JSON.stringify(again.steps) !== JSON.stringify(r.steps)) bad.push(`viz run does not replay the counterexample (${again.result})`);
      cx = r.steps.filter((s) => s.act) as never;
    }
    await plays(cx, traces(pair, 300).traces);
    line(bad.length === 0, `${name} (${played} traces on the runtime)${bad.length ? `: ${bad.slice(0, 3).join("; ")}` : ""}`);
  }

  // ---- a value that left the component and comes back: the client gets three tokens, the component keeps the last one, and the client sends the
  // first one. In the model the third `new` has the name that the first one had, and the value that comes back is a new one: two values, as in the runtime
  const service = `type T = opaque\ncontract Give { message Go  message Token(v: T)  message Back(v: T)  message Ok  message Bad
  protocol { initial I  I ? Go -> B  B ! Token -> I  I ? Back -> C  C ! Ok -> I  C ! Bad -> I } }\nservice S { provides cli: Give  property p: never cli!Bad }`;
  const component = `component C for S { var mine: T  on cli?Go { mine = new  send cli!Token(mine) }  on cli?Back(v) { if mine == v { send cli!Ok } else { send cli!Bad } } }`;
  const pair = load(service, component), generated = await loadGenerated(pair, tmp, "back"), sem = semantics(pair, undefined, true), steps: { act: Action }[] = [], names: unknown[] = [];
  const first = sem.initial();
  let s = first.k === "ok" ? first.state : null;
  const go = (act: Action): void => { const r = sem.step(s!, act); steps.push({ act }); if (r.k === "ok") s = r.state; };
  for (let k = 0; k < 3; k++) { go({ type: "env_send", port: "cli", msg: "Go", values: [] }); go({ type: "deliver", port: "cli" }); go({ type: "env_receive", port: "cli" }); names.push(s!.v.mine); }
  const back = sem.enabled(s!, () => [...opaqueIn(s), sem.freshValue(s!)]).filter((a): a is Action & { type: "env_send" } => a.type === "env_send" && a.msg === "Back" && a.values[0] !== s!.v.mine);
  for (const act of back) { go(act); go({ type: "deliver", port: "cli" }); }
  const count = { sent: 0, renamed: 0 }, diff = playNew(pair, generated, steps, { ends: "property p", remembered: count });
  line(diff === null && back.length === 1 && names[0] === names[2] && names[0] !== names[1] && count.renamed === 1,
    `a value that left comes back when another has its name (the tokens are ${names.join(", ")}, the value that comes back is ${back.map((a) => a.values[0]).join(" or ")}): two values in the model and in the runtime${diff ? `: ${diff}` : ""}`);

  // ---- the host's own source of values
  const own = await loadGenerated(load(OWN[0], OWN[1]), tmp, "own"), keyed = await loadGenerated(load(KEYED[0], KEYED[1]), tmp, "keyed");
  const jobbed = async (per?: true) => {
    const of = async (name: string, letters: string, tail?: true) => loadGenerated(load(...JOBBED(letters, { tail, per })), tmp, `${name}${per ? "-per" : ""}`);
    return { lettered: await of("lettered", ", dead_letter 3 on jobs"), plain: await of("plain", ""), goesOn: await of("goes-on", ", dead_letter 1 on jobs", true), goesOnPlain: await of("goes-on-plain", "", true) };
  };
  const keyedJobs = await jobbed(), perJobs = await jobbed(true);
  const all = (code: Code): Record<string, string | null> => ({
    ...sources(code.Runtime, own, keyed), ...waiting(code, keyedJobs.lettered, keyedJobs.plain), ...records(code, keyedJobs), [NAMED]: named(code, keyedJobs.lettered),
    ...Object.fromEntries(Object.entries({ ...waiting(code, perJobs.lettered, perJobs.plain, true), ...records(code, perJobs, true) }).map(([name, went]) => [`${name}${PER}`, went])),
  });
  for (const [name, went] of Object.entries(all({ Runtime, DurableRuntime }))) line(went === null, `the host's own source of values: ${name}${went === null ? "" : `: ${went}`}`);
  await eachMutant(CHECKS, async (m, _check, from) => {
    const went = all({ ...((await from("runtime/index.ts")) as object), ...((await from("runtime/durable/index.ts")) as object) } as Code), missed = (m as (typeof CHECKS)[number]).finds.filter((name) => went[name] === null);
    line(missed.length === 0, `mutation: ${m.name}${missed.length ? `: not seen by ${missed.join("; ")}` : ""}`);
  }, false, false);
  const timing = load(...TIMED), timers = await loadGenerated(timing, tmp, "timed"), timersSem = semantics(timing, undefined, true);
  for (const [name, went] of Object.entries(await timed({ serveHttp, serveDurable, StoreBreach }, timers, timersSem))) line(went === null, `the step of a timer that \`fresh\` has refused: ${name}${went === null ? "" : `: ${went}`}`);
  await eachMutant(ADAPTERS, async (m, _check, from) => {
    const went = await timed({ ...((await from("runtime/http-store.ts")) as object), ...((await from("runtime/durable/index.ts")) as object) } as Served, timers, timersSem), { finds, on } = m as (typeof ADAPTERS)[number], missed = finds.filter((name) => !went[name]?.includes(`${on}, a timer`) || !went[name].includes(`${on}, a timeout`));
    line(missed.length === 0, `mutation: ${m.name}${missed.length ? `: not seen by ${missed.join("; ")}` : ""}`);
  }, false, false);
} finally { fs.rmSync(tmp, { recursive: true, force: true }); disposeWorkers(); }

/** a step inside a step, as a host's answer that delivers to another entity makes it: the `new` after it avoids the values of the outer step's
 *  state. Null, or what is wrong */
function nested(make: typeof Semantics): string | null {
  const { service, impl, opts } = semantics(load("type T = opaque\ncontract Give { message A(v: T)  message Ok  protocol { initial I  I ? A -> B  B ! Ok -> I } }\nservice S { provides cli: Give  external f(x: T): bool }",
    "component C for S { var mine: T  var a: bool  on cli?A(v) { a = f(v)  mine = new  send cli!Ok } }")), sem = new make(service, impl, opts);
  const first = sem.initial();
  if (first.k !== "ok") return first.k;
  const given = sem.step(first.state, { type: "env_send", port: "cli", msg: "A", values: ["#1"] });
  if (given.k !== "ok") return given.k;
  const r = sem.step(given.state, { type: "deliver", port: "cli" }, () => { sem.step(first.state, { type: "env_send", port: "cli", msg: "A", values: ["#7"] }); return true; });
  return r.k === "ok" && r.state.v.mine === "#2" ? null : `the value is ${r.k === "ok" ? r.state.v.mine : r.k}, and the handler holds #1`;
}
{ const bad = nested(Semantics); line(bad === null, `a step inside a step: \`new\` is no value of the outer one${bad ? `: ${bad}` : ""}`); }

// ---- the mutations: each gives another verdict on the program named, in one of its two forms or in both
const S = "run/step.ts" as const, RULE = "this.freshValue(before, made)";
const MUTATIONS: (Mutation & { finds: string[] | "nested" })[] = [
  { name: "`new` avoids the state without the message and the conversation that the step takes out of it", file: S, from: RULE, to: "this.freshValue(n, made)",
    finds: ["a field, on a port that the component requires", "a field, in a `key exchange`", "a field, on a keyed port", "the key of a conversation closed by its timeout", "the value of an event of the same step, in `only if`",
      "a field, on a port that the component provides, with the client's next message on its way", "the sender of a message, with the client's next one on its way", "a field of a job that the broker may send again"] },
  { name: "the fields of the message alone are avoided", file: S, from: RULE, to: 'this.freshValue({ ...n, last: [...n.last, { m: "", a: "args" in what ? what.args : [] }] }, made)', finds: ["the key of a conversation closed by its timeout"] },
  { name: "the key of the conversation alone is avoided", file: S, from: RULE, to: "this.freshValue({ ...n, uk: [[what.key ?? null]] }, made)", finds: ["a field, on a port that the component requires"] },
  { name: "a value made before in the step is not avoided", file: S, from: RULE, to: "this.freshValue(before)", finds: ["a value that `new` made in the same step, kept by a loop alone"] },
  { name: "the state is the one of a step that the handler's external made", file: S, from: RULE, to: "this.freshValue(this.before!, made)", finds: "nested" },
];
await eachMutant(MUTATIONS, async (m, mutated, from) => {
  const finds = (m as (typeof MUTATIONS)[number]).finds;
  const missed = finds === "nested" ? (nested(((await from("run/step.ts")) as { Semantics: typeof Semantics }).Semantics) ? [] : ["the step inside a step"]) : finds.filter((name) => {
    const c = CASES.find((x) => x.name === name);
    if (!c) throw new Error(`no program "${name}"`);
    return ([0, 1] as const).every((form) => said(mutated, c.service, text(c, form)) === WANT[form]);
  });
  line(missed.length === 0, `mutation: ${m.name}${missed.length ? `: not seen by ${missed.join("; ")}` : ""}`);
});
console.log(failures ? `new values FAILED: ${failures}` : "new values PASSED: `new` is none of the values that a handler holds, in every form of the search, in viz run and in the runtime");
process.exit(failures ? 1 : 0);
