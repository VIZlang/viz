// A unit in the runtime in memory (`Runtime.receiveUnit`; docs/design/durable-l0.md, L0-F16 and L0-F27): its messages are taken as one, and one that is refused
// leaves nothing but what was observed of the world. The walks of two services (test/two-services.ts) play it between two ends; here is what they do not
// show: each function of the host that calls back or throws within a unit, the breaches that a refused unit found, against the durable runtime, what the
// runtime of a unit shares with the one it is of, the marks of a unit's own messages, and what a long unit costs.
//
//   npx tsx test/unit-receive.ts   the checks, and then the mutations: each must fail its check
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { load, loadGenerated } from "../../../test/conformance/harness.js";
import type * as RtT from "../src/runtime/index.js";
import type * as DurT from "../src/runtime/durable/index.js";
import type * as StoreT from "../src/runtime/store/index.js";
import { tzRelease } from "../src/lang/zones.js";
import { type Mutation, eachMutant } from "./mutant.js";

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
interface Code { R: typeof RtT; D: typeof DurT; S: typeof StoreT }
/** what a check found: with nothing wrong, `said` is what it counted */
class Fails { readonly bad: string[] = []; said = ""; ok(x: boolean, what: () => string): boolean { if (!x) this.bad.push(what()); return x; } }

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-unit-receive-"));
const gens = new Map<string, Promise<Any>>();
/** the program, generated once for the source and for each mutant of it: it calls the runtime that runs it */
const program = (name: string, service: string, component: string): Promise<Any> => { if (!gens.has(name)) gens.set(name, loadGenerated(load(service, component), tmp, name)); return gens.get(name)!; };
const json = (x: unknown): string => JSON.stringify(x, (_k, v: unknown) => (typeof v === "bigint" ? `${v}n` : v instanceof Set ? [...v] : v instanceof Map ? [...v] : v));
/** `x`, with the ids that the run `rt` made written as those of any run, by their order */
const named = (rt: Any, x: unknown): string => { const ids = new Map<string, string>(); return json(x).replace(/~r[0-9a-f]+-[0-9a-f]+\.\d+/g, "~r").replace(new RegExp(`${rt.run as string}:\\d+`, "g"), (id) => ids.get(id) ?? (ids.set(id, `#${ids.size}`), ids.get(id)!)); };
const quiet = <T>(f: () => T): { got?: T; threw?: Any } => { try { return { got: f() }; } catch (e) { return { threw: e }; } };
const short = (e: Any): string => String(e?.code ?? e?.message ?? e).slice(0, 90);
const say = (d: RtT.Delivery): string => `${d.outcome}${d.reason ? `/${d.reason}` : ""}${d.violation ? ` ${d.violation.kind}` : ""}`;
const sayUnit = (a: RtT.UnitAnswer): string => `${a.outcome}: ${a.deliveries.map(say).join("+")}`;
type M = [msg: string, id: string, values?: unknown[]];
const msgs = (ms: M[]): RtT.UnitMessage[] => ms.map(([msg, id, values = []]) => ({ msg, id, values }));

// ---------------------------------------------------------------- what the runtime of a unit has of its own

/** every field of a `Runtime`, and what the runtime of a unit has of it */
const FIELDS: Record<string, ["own" | "shared" | "passed on", why: string]> = {
  instances: ["own", "the copy of the instance alone, which nobody else finds"],
  holds: ["own", "an entry within the unit holds its copy; the instance is held by the unit"],
  last: ["own", "what the last entry was: of the unit, once it ends"],
  cuts: ["own", "the clock's error, of an entry: the unit takes it over"],
  parts: ["own", "what an entry that threw left half made: of the unit, once it ends"],
  despite: ["own", "the answer of a step that was taken though a hook threw: a step of a unit is not taken before the unit is"],
  giving: ["own", "the timer that the host is given now: none is, within the unit"],
  waits: ["own", "a copy: the timers that wait for a settlement are the unit's to change only when it is taken"],
  left: ["own", "the adapter hears of a message taken off once the unit is taken"],
  handed: ["own", "what the unit itself sent has reached nobody; of the rest it asks the adapter"],
  opts: ["own", "the host of the steps is the unit, which keeps what they give"],
  tap: ["own", "what its steps tell a trace is one line, of the unit, once it is taken"],
  seq: ["passed on", "the number of an id is never given twice, also after a unit that was refused"],
  given: ["passed on", "the same, of a value of `new`"],
  made: ["passed on", "the values of `new` of the step that runs, which the outer runtime's own function makes"],
  current: ["passed on", "the instance of the step that runs, of which that function asks"],
  freshThrew: ["passed on", "what the host's `fresh` threw in the step that runs"],
  native: ["shared", "who serves the ports that read a log: the store of this run, or a broker"],
  generated: ["shared", "the program"], sem: ["shared", "the program's steps"], withCopies: ["shared", "the same, of its contracts and budgets"], unrun: ["shared", "by the error itself"], variables: ["shared", "the program's"], rules: ["shared", "the program's, of its time zones"], view: ["shared", "the program's: how its values are written"],
  run: ["shared", "the name of this run, in every id"], ageFn: ["shared", "the host's `retention`, read once"], newBy: ["shared", "what the host's `fresh` is, read once"],
  owners: ["shared", "the names of each instance key: a claim is seen by every entry from the moment that it is made, and a unit that is refused gives its own back"],
  lines: ["shared", "what writes the trace: no step of a unit does"],
  asked: ["shared", "the key that an adapter asked the host for in this turn: it is used once"],
  identities: ["shared", "by the attempt's own list: of no use after it"], notes: ["shared", "the same"], losses: ["shared", "the same"], unconfirmed: ["shared", "the same"],
  starts: ["shared", "worked out from the contracts, once"], turns: ["shared", "the same"], pumps: ["shared", "the same"],
  noted: ["shared", "how many messages each notice was due for: one that was told is not told again"],
};
async function fields({ R }: Code, f: Fails): Promise<void> {
  const g = await program("fields", "contract C { message Go  message Out  queue 9  protocol { initial I  I ? Go -> I  I ! Out -> I } }\nservice S { provides cli: C }", "component X for S { on cli?Go { send cli!Out } }");
  const rt = new R.Runtime(g, { output: () => {} }) as Any, all = Object.getOwnPropertyNames(rt);
  const gone = Object.keys(FIELDS).filter((k) => !all.includes(k)), more = all.filter((k) => !(k in FIELDS));
  f.ok(!gone.length && !more.length, () => `the fields of a Runtime are not those of the list: ${more.length ? `'${more.join("', '")}' is new: say whether the runtime of a unit has its own` : ""}${gone.length ? `'${gone.join("', '")}' is gone` : ""}`);
  rt.receive("e", "cli", "Go", [], { id: "1" });
  const view = rt.apart("e", rt.instances.get("e"), { off: [], arms: [], sent: [], ids: new Set(), tells: [], found: [], breach: [] }), own = Object.getOwnPropertyNames(view);
  for (const [k, [how]] of Object.entries(FIELDS)) {
    const has = own.includes(k), same = Object.is(view[k], rt[k]);
    f.ok(how === "shared" ? !has && same : has && (how === "passed on" || !same || rt[k] === undefined || rt[k] === null), () => `the runtime of a unit ${how === "shared" ? "has its own" : "does not have its own"} '${k}'`);
    if (how !== "passed on") continue;
    const was = rt[k];
    view[k] = 77;
    f.ok(rt[k] === 77, () => `what the runtime of a unit writes to '${k}' does not reach the one it is of`);
    rt[k] = was;
  }
  // what a unit leaves of its own on the instance: nothing
  const one = new R.Runtime(g, { output: () => {} }) as Any;
  for (const id of ["1", "2", "3"]) one.receive("e", "cli", "Go", [], { id });
  rt.receiveUnit("e", "cli", msgs([["Go", "2"], ["Go", "3"]]));
  f.ok(named(rt, rt.instances.get("e")) === named(one, one.instances.get("e")) && json(Object.keys(rt.instances.get("e")).sort()) === json(Object.keys(one.instances.get("e")).sort()),
    () => `the instance after a unit is not that of its messages one by one: ${named(rt, rt.instances.get("e"))}; ${named(one, one.instances.get("e"))}`);
  f.said = `${all.length} fields: ${["own", "passed on", "shared"].map((h) => `${Object.values(FIELDS).filter(([x]) => x === h).length} ${h}`).join(", ")}`;
}

/** A notice that is told at 1, 2, 4 and 8 messages is told as often for messages in units as for single ones; and what a unit that is refused did count, counts */
async function notices({ R }: Code, f: Fails): Promise<void> {
  const g = await program("notices", `type K = opaque
contract Cli { key k: K  message A  message X  queue 2  protocol { initial I  I ? A -> E  I ! X -> E } }
service S { provides cli: Cli max 2 }`, "component C for S { on cli[k]?A { send cli[new]!X } }");
  const told: Record<string, string[]> = {};
  for (const how of ["one", "unit"]) {
    const its: string[] = told[how] = [], rt = new R.Runtime(g, { output: () => {}, onNotice: (x: string) => { its.push(x); } });
    for (let n = 0; n < 120; n += 6) {
      const ms: M[] = Array.from({ length: 6 }, (_x, k) => ["A", `${n + k}`]);
      if (how === "unit") f.ok(quiet(() => rt.receiveUnit("e", "cli", msgs(ms), { key: "#a" })).threw === undefined, () => "a unit throws");
      else for (const [m, id] of ms) rt.receive("e", "cli", m, [], { key: "#a", id });
    }
  }
  const counts = (x: string[]) => x.map((t) => Number(/; (\d+) such message/.exec(t)?.[1]));
  for (const [how, its] of Object.entries(told)) {
    const kinds = new Set(its.map((t) => t.replace(/ has \d+| \d+ messages/, "").replace(/; \d+ such.*/, "")));
    for (const k of kinds) { const c = counts(its.filter((t) => t.replace(/ has \d+| \d+ messages/, "").replace(/; \d+ such.*/, "") === k)); f.ok(c.length > 1 && c.every((n, i) => n === 2 ** i), () => `${how}: a notice is told at ${c.join()} messages, and not at 1, 2, 4 and so on`); }
    f.ok(kinds.size > 0, () => `${how}: no notice is told`);
  }
  f.said = `told at ${counts(told.unit).join(", ")} messages`;
}

// ---------------------------------------------------------------- the functions of the host

/** one that calls each function of the host: an instance key, a date clock, a counter, an external, `new`, a timer that is asked for and one that is dropped, two breaches, a timed response that is late, messages sent */
const ALL: [string, string] = [`type K = opaque
type L = timeline
type Day = date 1d in @2027-01-01 .. @2027-01-04 zone +00:00
contract Cli { key c: K  message Go  message Set  message Bad  message Out(k: K)  message No  message Off  read Many: int[0..99]  queue 9
  protocol { initial I  I ? Go -> I  I ? Set -> I  I ? Bad -> I  I ! Out -> I  I ? No -> K  K ? No -> K  I ? Off -> I } }
contract B { message Ping(k: K)  queue 9  protocol { initial I  I ? Ping -> I } }
service S { provides cli: Cli  requires b: B  external ok(): bool  time { timer lag 10ms }
  property soon: after cli?Set respond cli?Off within 20ms
  property few: at_most 1 cli?Bad }`,
`component C for S per c: K { var n: int[0..99] = 0  var d: Day  var h: L  var k: K  timer t  timer u  read Many = n
  on cli?Go { if ok() { n = n + 1 }  d = now(Day)  h = now(L)  k = new  start t after 50ms  cancel u  send cli!Out(k)  send b!Ping(k) }
  on cli?Set { start u after 20ms }  on cli?Bad { n = n + 1 }  on cli?No { }  on cli?Off { }  on t { n = 0 }  on u { } }`];
const DAY = Date.parse("2027-01-02T23:59:59.000Z");
/** the functions that the steps ask, and those that are given what was made */
const ASKS = ["clock", "counters", "externals", "fresh", "instanceKey"], GIVEN = ["schedule", "unschedule", "output", "onOccurrences", "onBreach", "onViolation"];
interface Host { rt: Any; calls: { hook: string; args: string }[]; at: { now: number; high: number }; on: (f: ((hook: string, n: number) => void) | null) => void }
function hosted({ R }: Code, g: Any): Host {
  const h: Host = { rt: null, calls: [], at: { now: DAY, high: 20 }, on: (x) => { then = x; } };
  let then: ((hook: string, n: number) => void) | null = null, keys = 0;
  const c = <T>(hook: string, x: T, ...args: unknown[]): T => { h.calls.push({ hook, args: json(args) }); then?.(hook, h.calls.length - 1); return x; };
  h.rt = new R.Runtime(g, { clock: () => c("clock", h.at.now), counters: { L: () => c("counters", h.at.high) }, externals: { ok: () => c("externals", true) }, fresh: () => c("fresh", `#new${++keys}`), instanceKey: (e: string) => c("instanceKey", `#${e}`),
    schedule: (t: unknown) => { c("schedule", 0, t); }, unschedule: (t: unknown) => { c("unschedule", 0, t); }, output: (o: unknown) => { c("output", 0, o); }, onOccurrences: (e: string, ids: unknown) => { c("onOccurrences", 0, e, ids); }, onBreach: (e: string, b: unknown, d: unknown) => { c("onBreach", 0, e, b, d && 1); }, onViolation: (e: string, v: unknown) => { c("onViolation", 0, e, v); } });
  return h;
}
/** the entry `Set` first, with the response that it owes late and the deadline past its lag; then the unit: a step that has all, and one more (`last`) */
const LAST: Record<string, M> = { taken: ["Go", "u2"], refused: ["Bad", "u2"] };
function before(h: Host): void {
  h.rt.receive("e", "cli", "Bad", [], { id: "b0" });
  h.rt.receive("e", "cli", "Set", [], { id: "s0" });
  h.at.now += 1_500; h.at.high = 10;
}
/** what an entry on the instance says within a function of the host, or after it */
const ENTRIES: Record<string, (rt: Any) => unknown> = {
  receive: (rt) => say(rt.receive("e", "cli", "Go", [], { id: "in" })), receiveUnit: (rt) => sayUnit(rt.receiveUnit("e", "cli", msgs([["Go", "in1"], ["Go", "in2"]]))),
  fire: (rt) => say(rt.fire("e", "u", 1)), tick: (rt) => json(rt.tick("e")), settle: (rt) => { rt.settle("e", "b", rt.snapshot("e").in_flight.b?.[0] ?? "none"); return "settled"; },
  read: (rt) => json(rt.read("e", "cli", "Many")),
};
/** what a reader finds of the instance */
const READS: Record<string, (rt: Any) => unknown> = { snapshot: (rt) => rt.snapshot("e"), exportInstance: (rt) => rt.exportInstance("e"), version: (rt) => rt.version("e") };
const reads = (rt: Any): string => named(rt, Object.values(READS).map((r) => r(rt)));
async function hooks(code: Code, f: Fails): Promise<void> {
  const g = await program("hooks", ...ALL), met = new Set<string>();
  let runs = 0;
  for (const [how, last] of Object.entries(LAST)) {
    // the unit with nothing in its way: the calls that it makes, and what it leaves
    const unit = (h: Host) => h.rt.receiveUnit("e", "cli", msgs([["Go", "u1"], ["Go", "u3"], last]));
    const plain = hosted(code, g);
    before(plain);
    const was = reads(plain.rt), first = plain.calls.length;
    const a = unit(plain) as RtT.UnitAnswer, calls = plain.calls.slice(first), after = reads(plain.rt), gives = calls.findIndex((c) => GIVEN.includes(c.hook));
    f.ok(a.outcome === how && a.deliveries.length === 3 && (how === "taken") === (a.turned === undefined), () => `the unit is ${sayUnit(a)}`);
    f.ok(calls.slice(gives).every((c) => GIVEN.includes(c.hook)) && calls.slice(0, gives).every((c) => ASKS.includes(c.hook)), () => `${how}: something leaves before the last step is made: ${calls.map((c) => c.hook).join()}`);
    f.ok(how === "taken" ? after !== was : !calls.some((c) => ["schedule", "unschedule", "output"].includes(c.hook)), () => `${how}: it gives ${calls.map((c) => c.hook).join()}`);
    for (const c of calls) met.add(c.hook);
    for (let at = 0; at < calls.length; at++) {
      const { hook } = calls[at], step = at < gives;
      // a reader within the function: the instance before the unit, until the whole of it is taken. (What the unit observed is on it once it is refused)
      { const h = hosted(code, g); let got: { got?: string; threw?: Any } = {};
        before(h); const from = h.calls.length;
        h.on((_x, n) => { if (n === from + at) { h.on(null); got = quiet(() => reads(h.rt)); } });
        const d = quiet(() => unit(h));
        runs++;
        f.ok(got.got === (step ? was : after) && sayUnit(d.got!) === sayUnit(a) && reads(h.rt) === after, () => `${how}: a reader within ${hook} (call ${at + 1}) finds ${got.got === undefined ? short(got.threw) : got.got === was ? "the instance before the unit" : got.got === after ? "the instance after the unit" : `a part of the unit: ${got.got.slice(0, 300)}`}`); }
      // an entry within the function: what it says within the same function of a single message, and nothing of the unit changes by one that is refused
      for (const [entry, make] of Object.entries(ENTRIES)) {
        const h = hosted(code, g); let said = "";
        before(h); const from = h.calls.length;
        h.on((_x, n) => { if (n === from + at) { h.on(null); const r = quiet(() => make(h.rt)); said = r.threw ? `threw ${short(r.threw)}` : String(r.got); } });
        const d = quiet(() => unit(h));
        runs++;
        const refused = said.startsWith("threw runtime.reentrant"), may = step ? [] : hook === "schedule" || hook === "unschedule" ? [] : hook === "output" ? ["tick", "settle"] : Object.keys(ENTRIES);
        // (a timer that is not armed any more is discarded, whoever fires it)
        f.ok(refused !== may.includes(entry) || (entry === "fire" && said === "discarded"), () => `${how}: ${entry} within ${hook} (call ${at + 1}): ${said}`);
        f.ok(d.got !== undefined && sayUnit(d.got) === sayUnit(a) && ((!refused && said !== "discarded") || reads(h.rt) === after), () => `${how}: after ${entry} within ${hook} (call ${at + 1}), the unit is ${d.got ? sayUnit(d.got) : short(d.threw)}`);
      }
      // the function throws: before the unit is taken nothing is left of it, and it is taken again whole; after that, what was made is given all the same, and its answer is told
      { const h = hosted(code, g), down = new Error("the host is down");
        before(h); const from = h.calls.length;
        h.on((_x, n) => { if (n === from + at) { h.on(null); throw down; } });
        const d = quiet(() => unit(h)), threw = d.threw as Any, its = h.calls.slice(from), left = its.filter((c) => ["schedule", "unschedule", "output"].includes(c.hook)).length;
        runs++;
        // (what `fresh` throws is a violation of the step that asks for the value, as of a single message)
        f.ok(threw === down || threw?.cause === down || threw?.hookError === down || (hook === "fresh" && d.got?.turned?.violation?.kind === "runtime_error"), () => `${how}: ${hook} (call ${at + 1}) throws, and the unit ${threw === undefined ? "does not" : `throws ${short(threw)}`}`);
        const despite = h.rt.unitDespite("e", threw) as RtT.UnitAnswer | undefined;
        if (step) {
          f.ok(despite === undefined && !left, () => `${how}: ${hook} (call ${at + 1}) throws in a step: ${left} given, ${despite ? sayUnit(despite) : "no answer"}`);
          if (threw) f.ok(h.rt.cutByClock("e", threw?.cause ?? threw) === (hook === "clock"), () => `${how}: whether it was the clock, where ${hook} (call ${at + 1}) throws: ${h.rt.cutByClock("e", threw?.cause ?? threw) as boolean}`);
          const again = quiet(() => unit(h));
          f.ok(again.got !== undefined && sayUnit(again.got) === sayUnit(a) && named(h.rt, h.rt.snapshot("e")).replace(/#new\d+/g, "#new") === named(plain.rt, plain.rt.snapshot("e")).replace(/#new\d+/g, "#new"), () => `${how}: after ${hook} (call ${at + 1}) threw, the unit again is ${again.got ? sayUnit(again.got) : short(again.threw)}, and leaves ${named(h.rt, h.rt.snapshot("e"))}`);
        } else {
          f.ok(json(its.map((c) => c.hook)) === json(calls.map((c) => c.hook)) && reads(h.rt) === after, () => `${how}: ${hook} (call ${at + 1}) throws, and the host is called for ${its.map((c) => c.hook).join()}, and not for ${calls.map((c) => c.hook).join()}`);
          f.ok(how === "taken" ? despite !== undefined && sayUnit(despite) === sayUnit(a) && h.rt.takenDespite("e", threw) === undefined : despite === undefined, () => `${how}: ${hook} (call ${at + 1}) throws, and the unit's answer is ${despite ? sayUnit(despite) : "none"}`);
        } }
    }
  }
  // (the key of an instance is asked for before there is one: what is called back there, or thrown, comes to the same in a unit of one message as for the message alone)
  for (const [entry, make] of [...Object.entries(ENTRIES), ...Object.entries(READS), ["nothing", () => 0], ["throws", () => { throw new Error("the host is down"); }]] as [string, (rt: Any) => unknown][]) {
    const got = [false, true].map((unit) => {
      const h = hosted(code, g), said: string[] = [];
      h.on((hook) => { if (hook !== "instanceKey") return; h.on(null); met.add(hook); if (entry === "throws") make(h.rt); const r = quiet(() => make(h.rt)); said.push(r.threw ? short(r.threw) : named(h.rt, r.got)); });
      const d = quiet(() => (unit ? (h.rt.receiveUnit("e", "cli", msgs([["Go", "u1"]])) as RtT.UnitAnswer).deliveries[0] : h.rt.receive("e", "cli", "Go", [], { id: "u1" }) as RtT.Delivery));
      runs++;
      return named(h.rt, [said, d.threw ? short(d.threw) : say(d.got!), h.calls.map((c) => c.hook), h.rt.instances.has("e"), h.rt.owners.has("#e"), h.rt.snapshot("e")]);
    });
    f.ok(got[0] === got[1], () => `${entry} within instanceKey: of a message ${got[0]}; of a unit ${got[1]}`);
  }
  const none = [...ASKS, ...GIVEN].filter((x) => !met.has(x));
  f.ok(!none.length, () => `no unit calls ${none.join()}`);
  f.said = `${runs} runs, in each call of ${met.size} functions`;
}

// ---------------------------------------------------------------- what is observed of the world

/** a day by a named zone, a counter, and a timer, of each of which a monitor watches; `Over` breaks the protocol, so its unit is refused whole */
const WATCHED: [string, string] = [`type Day = date 1d in @2027-01-01 .. @2027-01-04 zone Europe/Rome
type H = timeline
contract Front { message Ping  message Arm  message Nope  message Over  message Zed
  protocol { initial I  I ? Ping -> I  I ? Arm -> I  I ? Over -> I  I ? Nope -> K  K ? Nope -> K  K ! Zed -> I } }
service S { tz ${tzRelease()}  provides cli: Front  time { timer lag 10ms } }`,
`component C for S { var d: Day  var h: H  timer t
  on cli?Ping { d = now(Day)  h = now(H) }  on cli?Arm { start t after 50ms }  on cli?Nope { }  on cli?Over { send cli!Zed }  on t { } }`];
const HOUR = 3_600_000, ZONED = Date.parse("2027-01-02T00:00:00.000Z"), END = Date.parse("2027-01-04T23:00:00.000Z");
/** `f` on a host whose own tz data gives one hour more, in two hours that are not one after the other */
function skewed<T>(f: () => T): T {
  const on = Intl.DateTimeFormat.prototype, real = on.formatToParts;
  on.formatToParts = function (this: Intl.DateTimeFormat, d?: Date | number) { const t = Number(d); return real.call(this, t + ((t >= ZONED && t < ZONED + HOUR) || (t >= ZONED + 2 * HOUR && t < ZONED + 3 * HOUR) ? HOUR : 0)); } as typeof real;
  try { return f(); } finally { on.formatToParts = real; }
}
/** an entry: a unit, one message or a tick, each reading of the clock and of the counter in it, and the messages */
type Op = { op: "unit" | "one" | "tick"; ms: string[]; now: number[]; high: number[] };
/** What two runtimes make of the same entries: each answer, each breach that the host is told, with its occurrence, and what they leave. The durable one keeps
 *  a refused unit's findings in a commit of their own (docs/design/durable-proof.md), so it says which are to be told */
async function seen({ R, D, S }: Code, f: Fails): Promise<void> {
  const g = await program("watched", ...WATCHED);
  let n = 0, found = 0, refused = 0;
  const kinds = new Map<string, number>();
  const play = (ops: Op[], what: string, want?: number): void => {
    let now: number[] = [0], high: number[] = [0], id = 0;
    const read = (l: () => number[]) => () => (l().length > 1 ? l().shift()! : l()[0]);
    const told: Record<string, string[]> = { memory: [], durable: [] }, occ: string[] = [], said: Record<string, string[]> = { memory: [], durable: [] };
    const host = (to: string) => ({ clock: read(() => now), counters: { H: read(() => high) }, schedule: () => {}, unschedule: () => {}, onBreach: (_x: string, bs: string[]) => { told[to].push(...bs); } });
    const m: Any = new R.Runtime(g, { ...host("memory"), output: () => {}, onOccurrences: (_x: string, ids: (string | null)[]) => { occ.push(...ids.map(String)); } });
    const d: Any = new D.DurableRuntime(g, { ...host("durable"), store: new S.MemoryStore(), generation: 1, transport: () => {} } as never);
    d.start();
    for (const o of ops) {
      const ids = o.ms.map(() => `m${++id}`), one = (rt: Any, ack: object): string => {
        now = [...o.now]; high = [...o.high];
        const r = quiet(() => (o.op === "tick" ? json(rt.tick("e")) : o.op === "one" ? say(rt.receive("e", "cli", o.ms[0], [], { id: ids[0], ...ack })) : sayUnit(rt.receiveUnit("e", "cli", msgs(o.ms.map((x, k) => [x, ids[k]])), ack))));
        return r.threw ? `threw ${short(r.threw)}` : r.got!;
      };
      said.memory.push(one(m, {})); said.durable.push(one(d, { ack: () => {} }));
      if (o.op === "unit" && said.memory.at(-1)!.startsWith("refused")) refused++;
      const a = m.exportInstance("e"), b = d.payload("e")?.inst ?? null, of = (x: Any) => x && json([{ ...x.state, now: 0, dk: 0 }, x.origin, x.tz, x.outside, x.late, x.due, x.gen]);
      // (but for the instant, which a tick of the durable one that finds nothing does not store, for the number of the observation, and for the list of the deadlines told, which it keeps beside the instance: what is told says that they come to the same)
      if (o.op !== "tick" && !f.ok(of(a) === of(b), () => `${what}: after ${json(o)} the instance is ${of(a)}, and the durable one ${of(b)}`)) return;
    }
    n++; found += told.memory.length;
    for (const t of told.memory) { const k = t.startsWith("tz_rules") ? "tz_rules_differ" : t.startsWith("outside") ? "outside_date_range" : /moved back/.test(t) ? "a counter back" : /deadline/.test(t) ? "a deadline" : t; kinds.set(k, (kinds.get(k) ?? 0) + 1); }
    f.ok(json(said.memory) === json(said.durable), () => `${what}: ${said.memory.join("; ")}, and the durable one ${said.durable.join("; ")}`);
    f.ok(json(told.memory) === json(told.durable), () => `${what}: the host is told ${json(told.memory)}, and by the durable one ${json(told.durable)}`);
    f.ok(new Set(occ).size === occ.length && occ.length === told.memory.length, () => `${what}: an occurrence is told twice: ${json(occ)}`);
    if (want !== undefined) f.ok(told.memory.length === want, () => `${what}: ${told.memory.length} breaches are told, and not ${want}: ${json(told.memory)}`);
  };
  const u = (now: number[], high: number[], ...ms: string[]): Op => ({ op: "unit", ms: ms.length ? ms : ["Ping", "Over"], now, high }), s = (now: number, high: number, m = "Ping"): Op => ({ op: "one", ms: [m], now: [now], high: [high] }), t = (now: number): Op => ({ op: "tick", ms: [], now: [now], high: [0] });
  const day = ZONED - 5 * HOUR;
  skewed(() => {
    play([s(day, 20), u([day], [20, 15]), s(day, 15), s(day, 15)], "a counter back at a unit's second message, then steps at it", 1);
    play([s(day, 20), u([day], [20, 15]), u([day], [15]), u([day], [15])], "the same unit again, and again", 1);
    play([s(day, 20), u([day], [20, 15]), s(day, 20), s(day, 15)], "a counter back in a refused unit, up again, and back again in a step", 2);
    play([s(day, 20), u([day], [30]), s(day, 25)], "a counter that only a refused unit read, then a lower one", 1);
    play([u([day], [20]), s(day, 15)], "a counter that a refused unit read first, then a lower one", 1);
    play([s(ZONED - 1, 1), u([ZONED - 1, ZONED], [1]), s(ZONED, 1), t(ZONED), u([ZONED], [1])], "an offset that differs from a unit's second message on", 1);
    play([u([ZONED], [1]), s(ZONED + HOUR, 1), s(ZONED + 2 * HOUR, 1)], "an offset that differs in a unit, one that agrees, and one that differs", 2);
    play([s(ZONED, 1), u([ZONED + HOUR, ZONED + 2 * HOUR], [1]), s(ZONED + 2 * HOUR, 1)], "an offset that agrees and then differs within a unit", 2);
    play([u([END - 1, END], [1]), s(END, 1), t(END)], "a day outside the range from a unit's second message on", 1);
    play([s(day, 1, "Arm"), u([day + 100], [1]), s(day + 100, 1), t(day + 200)], "a deadline past its lag that a refused unit found", 1);
    play([s(day, 1, "Arm"), u([day + 100], [1]), s(day + 100, 1, "Arm"), s(day + 300, 1)], "the same, the timer started again, and past its lag again", 2);
    play([s(day, 1), u([day, day + 100], [1], "Arm", "Ping", "Over"), s(day + 100, 1), s(day + 200, 1)], "a deadline of a timer that the refused unit itself started", 1);
    // at random, by a list of numbers: the clock never goes back
    let x = 20_260_101;
    const r = (k: number): number => { x = (Math.imul(x, 1_103_515_245) + 12_345) & 0x7fffffff; return (x >> 12) % k; };
    for (let w = 0; w < 400 && !f.bad.length; w++) {
      let at = [day, ZONED - 40, END - 40][r(3)], high = 20;
      const ops: Op[] = [s(at, high)], clock = () => { at += [0, 0, 5, 30, 100, HOUR][r(6)]; return at; }, count = () => { high += [0, 0, 5, -5, -1][r(5)]; return high; };
      for (let k = 0; k < 8; k++) {
        const op = (["unit", "unit", "unit", "one", "tick"] as const)[r(5)], ms = op === "tick" ? [] : Array.from({ length: op === "one" ? 1 : 1 + r(4) }, () => ["Ping", "Ping", "Arm", "Nope"][r(4)]);
        if (op === "unit" && r(2)) ms.push("Over");
        ops.push({ op, ms, now: Array.from({ length: Math.max(1, ms.length) }, clock), high: Array.from({ length: Math.max(1, ms.length) }, count) });
      }
      play(ops, `at random, ${w}: ${json(ops)}`);
    }
  });
  f.ok(kinds.size === 4, () => `only ${[...kinds.keys()].join()} are found`);
  f.said = `${n} plays, ${refused} units refused, ${found} breaches told: ${[...kinds].map(([k, c]) => `${c} ${k}`).join(", ")}`;
}

// ---------------------------------------------------------------- names that are given once

/** Values of `new` and ids: none is given twice, whatever becomes of its unit; and the claim on an instance key is given back by a unit that is refused and leaves no instance */
async function names({ R }: Code, f: Fails): Promise<void> {
  const g = await program("names", `type K = opaque
contract Cli { key c: K  message Go  message Bad  message Out(k: K)  queue 9  protocol { initial I  I ? Go -> I  I ? Bad -> I  I ! Out -> I } }
service S { provides cli: Cli  property few: never cli?Bad }`, "component C for S per c: K { var k: K  on cli?Go { k = new  send cli!Out(k) }  on cli?Bad { } }");
  const sent: { id: string; values: unknown[] }[] = [], rt: Any = new R.Runtime(g, { output: (o) => { sent.push(o); }, instanceKey: (e) => `#${e[0]}` }), tried: string[] = [];
  const unit = (e: string, id: string, last: string) => { const a = rt.receiveUnit(e, "cli", msgs([["Go", `${id}1`], ["Go", `${id}2`], [last, `${id}3`]])) as RtT.UnitAnswer; tried.push(...a.deliveries.flatMap((d) => d.sent.flatMap((o) => [o.id.replace(e, ""), json(o.values)]))); return sayUnit(a); };
  // `a1` and `a2` have one key: that of an instance that a refused unit did not make is free
  const got = [unit("a1", "x", "Bad"), unit("a2", "y", "Bad"), unit("a2", "y", "Go"), short(quiet(() => unit("a1", "z", "Go")).threw), unit("a2", "w", "Bad"), short(quiet(() => unit("a1", "z", "Go")).threw)];
  const no = "refused: received+received+violation property", yes = "taken: received+received+received", other = "runtime.instance_key_taken";
  f.ok(json(got) === json([no, no, yes, other, no, other]), () => `units on two names of one key: ${json(got)}`);
  f.ok(new Set(tried).size === tried.length && tried.length === 18, () => `an id or a value of 'new' is given twice: ${json(tried)}`);
  // (a step of another instance, cut by the runtime's own error after a unit was given its ids within it, gives the number back that it had: not those of the unit)
  const on = R.Runtime.prototype as Any, was = on.absEvents;
  on.absEvents = () => { on.absEvents = was; unit("c", "v", "Go"); throw new RangeError("Maximum call stack size exceeded"); };
  const cut = quiet(() => rt.receive("b", "cli", "Go", [], { id: "q" }));
  on.absEvents = was;
  unit("b", "t", "Go");
  f.ok(cut.threw instanceof RangeError && new Set(tried).size === tried.length && tried.length === 30, () => `an id is given twice, after a step was cut: ${json(tried)}`);
  f.ok(sent.length === 9 && sent.every((o) => tried.includes(o.id.slice(o.id.indexOf(":")))), () => `${sent.length} messages are sent: ${json(sent)}`);
}

/** A function of the host that is called within the first entry on an instance may ask for that instance (`snapshot`), which is then made there, with a key that `instanceKey` may give otherwise at each call; it may ask for
 *  another one of the same key; and it may throw. Whatever comes of the entry, each key that is taken is that of an instance that is there, and each instance has its own */
async function claims({ R }: Code, f: Fails): Promise<void> {
  const g = await program("claims", `type Id = opaque
contract C { key k: Id  message A  message B  queue 2  protocol { initial I  I ? A -> I  I ? B -> I } }
service S { provides c: C  external look(): bool  time { timer lag 1000ms } }`, "component X for S per k: Id { var bad: int[0..1] = 0  timer t  on c?A { if look() { bad = 0 }  start t after 5ms }  on c?B { bad = bad + 1  if bad > 0 { bad = bad + 1 } }  on t { } }");
  let runs = 0;
  const met = new Set<string>();
  const KEYS: Record<string, (e: string, n: number) => string> = { "one key for each name": (e) => `#${e}`, "another key at each call": (_e, n) => `#${n}`, "one key for all": () => "#s" };
  const FROM: Record<string, [good: unknown, wrong: unknown]> = { look: [true, 7], clock: [1_000, NaN], instanceKey: ["", 7] };
  const ASKS: Record<string, (rt: Any) => unknown> = { "asks for the instance": (rt) => rt.snapshot("e"), "asks for another": (rt) => rt.snapshot("f"), "gives another a message": (rt) => rt.receive("f", "c", "A", [], { id: "f" }), "gives another a unit": (rt) => rt.receiveUnit("f", "c", msgs([["A", "f1"], ["A", "f2"]])), "asks nothing": () => 0 };
  for (const [keys, key] of Object.entries(KEYS)) for (const from of Object.keys(FROM)) for (const at of [1, 2, 3]) for (const then of ["", "throws", "gives what is wrong"]) for (const [asks, ask] of Object.entries(ASKS)) for (const what of ["A", "AA", "AB", "B", "one A", "one B"]) {
    let n = 0, calls = 0, on = true;
    const call = (place: string, good: unknown): Any => {
      if (!on || from !== place || ++calls !== at) return good;
      on = false;
      met.add(`${place} ${at}`);
      quiet(() => ask(rt));
      if (then === "throws") throw new Error("the host is down");
      return then ? FROM[place][1] : good;
    };
    const none = () => {}, rt: Any = new R.Runtime(g, { output: none, schedule: none, unschedule: none, onViolation: none, onBreach: none, onNotice: none, clock: () => call("clock", 1_000), externals: { look: () => call("look", true) }, instanceKey: (e: string) => call("instanceKey", key(e, ++n)) } as Any);
    const d = quiet(() => (what.startsWith("one ") ? say(rt.receive("e", "c", what[4], [], { id: "0" })) : sayUnit(rt.receiveUnit("e", "c", msgs([...what].map((m, k): M => [m, `${k}`]))))));
    runs++;
    const taken = [...rt.owners].flatMap(([k, es]: [string, string[]]) => es.map((e) => `${e} ${k}`)).sort().join(), are = [...rt.instances].map(([e, i]: [string, Any]) => `${e} ${i.state.ik as string}`).sort().join();
    f.ok(taken === are, () => `${keys}: ${from}, at its call ${at}, ${asks}${then ? ` and ${then}` : ""}, within ${what.startsWith("one ") ? `the message ${what[4]}` : `a unit of ${[...what].join()}`} (${d.got ?? `it throws ${short(d.threw)}`}): the instances are ${are || "none"}, and the keys that are taken ${taken || "none"}`);
  }
  f.ok(met.size >= 5, () => `the host is asked at ${[...met].join()} alone`);
  f.said = `${runs} runs, at ${met.size} places`;
}

// ---------------------------------------------------------------- the messages of a unit, and those before it

/** What a unit's own messages send, and the conversations that they leave, hold back none of it, and what comes after it waits: by the messages in flight (rule 3 of L0-F13), and by the conversations (rule 4) */
async function marks({ R, D, S }: Code, f: Fails): Promise<void> {
  const far = await program("far", `type K = opaque
contract Back { key k: K  message H  message P  message R  message Late  queue 2
  protocol { initial I  I ! H -> T  T after 5ms ? Late -> E  I ! P -> U1  U1 ! P -> U2  U2 ? R -> U0  U0 ! P -> U1
    T ! P -> V0  V0 ? R -> V1  V1 ? R -> V2  V2 ! P -> V0 } }
service S { requires be: Back max 1  time { timer lag 1ms } }`, "component C for S { on be[k]?H { }  on be[k]?P { send be[k]!R  send be[k]!R } }");
  const many = await program("many", `type K = opaque
contract Cli { key k: K  message A  message X  queue 2  protocol { initial I  I ? A -> E  I ! X -> E } }
service S { provides cli: Cli max 2 }`, "component C for S { on cli[k]?A { send cli[new]!X } }");
  for (const [what, g, port, m, first, count, waits] of [["messages in flight", far, "be", "P", "H", 60, "deferred/receipt"], ["conversations", many, "cli", "A", "", 80, "deferred"]] as const) {
    const got: string[] = [];
    for (const durable of [false, true]) {
      const rt: Any = durable ? new D.DurableRuntime(g, { store: new S.MemoryStore(), generation: 1, clock: () => 1_000, copies: () => false, transport: () => {}, onNotice: () => {}, onUnknown: () => {} } as never) : new R.Runtime(g, { clock: () => 1_000, output: () => {}, onNotice: () => {} });
      if (durable) rt.start();
      const unit = (n: number, id: string): string => { const a = rt.receiveUnit("e", port, msgs(Array.from({ length: n }, (_x, k): M => [m, `${id}${k}`])), { key: "#a", ...(durable ? { ack: () => {} } : {}) }) as RtT.UnitAnswer; return `${a.outcome} ${a.deliveries.filter((d) => d.outcome === "received").length} ${say(a.deliveries.at(-1)!)}`; };
      if (first) rt.receive("e", port, first, [], { id: "h", key: "#a", ...(durable ? { ack: () => {} } : {}) });
      const long = unit(count, "p"), next = unit(1, "q"), single = say(rt.receive("e", port, m, [], { id: "s", key: "#a", ...(durable ? { ack: () => {} } : {}) }));
      for (const ids of Object.values(rt.snapshot("e").in_flight as Record<string, string[]>)) for (const id of [...ids]) if (!durable) rt.settle("e", port, id, "taken");
      got.push(json([long, next, single, ...(durable ? [] : [unit(1, "q")])]));
    }
    const want = [`taken ${count} received`, `refused 0 ${waits}`, waits];
    f.ok(got[0] === json([...want, "taken 1 received"]) && got[1] === json(want), () => `by the ${what} of a unit of ${count}: in memory ${got[0]}, durable ${got[1]}`);
  }
}

/** What a message of a unit answers to, another of the same unit has not brought about: the component's answer to the first has reached nobody, so the runtime takes the second as one that no peer sends that keeps its units. The two runtimes say the same */
async function ownAnswer({ R, D, S }: Code, f: Fails): Promise<void> {
  // (at the broker's end: a `Nack` that the unit itself sent, which has reached no broker, is no reason to take the next delivery as one that follows it)
  const g = await program("own-answer", `type K = opaque
contract Deliver { key m: K  message Job  message Ack  message Nack  queue 4  protocol { initial R  R ? Job -> W  W ! Ack -> D  W ! Nack -> R } }
service S { provides jobs: Deliver max 2  external ack(m: K): bool  faults { redeliver on jobs, dead_letter 2 on jobs } }`, "component X for S { on jobs[m]?Job { if ack(m) { send jobs[m]!Ack } else { send jobs[m]!Nack } } }");
  const got: string[] = [];
  for (const [what, ack] of [["Nack", false], ["Ack", true]] as const) for (const how of ["a unit", "one by one"]) for (const durable of how === "a unit" ? [false, true] : [false]) {
    const told: string[] = [], host = { clock: () => 1_000, externals: { ack: () => ack }, onBreach: (_x: string, b: string[]) => { told.push(...b.map((x) => x.slice(0, 40))); }, onNotice: (x: string) => { told.push(x.slice(0, 40)); } };
    const rt: Any = durable ? new D.DurableRuntime(g, { ...host, store: new S.MemoryStore(), generation: 1, copies: () => false, transport: () => {}, onUnknown: () => {} } as never) : new R.Runtime(g, { ...host, output: () => {} });
    if (durable) rt.start();
    const a = durable ? { ack: () => {} } : {}, ms = [1, 2, 3].map((delivery) => ({ msg: "Job", values: [], id: "j", delivery })), its = ms.map((m, k) => ({ ...m, id: `j${k}` }));
    const r = quiet(() => (how === "a unit" ? sayUnit(rt.receiveUnit("e", "jobs", its, { key: "#k", ...a })) : its.map((m) => say(rt.receive("e", "jobs", m.msg, [], { ...m, key: "#k", ...a }))).join()));
    got.push(`${what}, ${how}: ${r.threw ? `threw ${short(r.threw)}` : r.got!}; ${told.join(" | ") || "nothing"} told`);
  }
  for (const k of [0, 3]) f.ok(got[k] === got[k + 1], () => `in memory ${got[k]}; durable ${got[k + 1]}`);
  // (one by one the host had each answer before the next message: an `Ack` that reached the broker makes the next delivery wait)
  f.ok(got[3].includes("received+received+received") && got[5].includes("deferred/acknowledgement"), () => got.join("; "));
}

/** What a delivery of a unit shows of the broker, that it gave up on the message before, and the property that this breaks: told once the unit is taken, once, and never of a unit that is refused */
async function shown({ R }: Code, f: Fails): Promise<void> {
  const g = await program("shown", `type K = opaque
contract Deliver { key m: K  message Job  message Ack  message Nack  queue 4  protocol { initial R  R ? Job -> W  W ! Ack -> R  W ! Nack -> R } }
service S { provides jobs: Deliver max 2  external ok(): bool  faults { redeliver on jobs, dead_letter 1 on jobs, loss 9 on jobs }  property no_dead: never jobs~DeadLetter }`, "component X for S { on jobs[m]?Job { if ok() { send jobs[m]!Nack } } }");
  const got: string[] = [];
  for (const own of [true, false]) for (const how of ["a unit", "one by one"]) {
    const told: string[] = [], tell = (what: string) => (_x: unknown, y?: Any) => { told.push(`${what} ${String(y?.property ?? y ?? _x).split(":").at(y === undefined ? 1 : 0)!.trim().slice(0, 24)}`); };
    let down = false, asked = 0;
    const rt: Any = new R.Runtime(g, { hidesInferred: true, clock: () => 1_000, output: (o) => { rt.settle("e", o.port, o.id, "taken"); }, externals: { ok: () => { if (++asked > 2 && down) throw new Error("the host is down"); return true; } }, onNotice: tell("notice"), onViolation: tell("violation"), ...(own ? { onNoted: tell("noted"), onBroken: tell("broken") } : {}) });
    const ms = [["Job", "b"], ["Job", "c"]].map(([msg, id]) => ({ msg, id, values: [], delivery: 1 })), unit = () => (how === "a unit" ? sayUnit(rt.receiveUnit("e", "jobs", ms, { key: "#k" })) : `taken: ${ms.map((m) => say(rt.receive("e", "jobs", m.msg, [], { ...m, key: "#k" }))).join("+")}`);
    rt.receive("e", "jobs", "Job", [], { id: "a", delivery: 1, key: "#k" });
    if (how === "a unit") { down = true; const { threw } = quiet(unit); f.ok(short(threw) === "the host is down" && !told.length, () => `a unit that is refused tells ${told.join(" | ")}; it throws ${short(threw)}`); down = false; }
    got.push(`${unit()}; ${told.join(" | ")}`);
  }
  f.ok(got[0] === got[1] && got[2] === got[3] && new Set(got).size === 2 && got.every((x) => x.includes("no_dead") && x.includes("dead_letter_inferred")), () => got.join("; and "));
  f.said = `${got[0]}, and with no hook of their own ${got[2]}`;
}

// ---------------------------------------------------------------- a unit is its messages, one by one

/** On each kind of port, every list of up to four messages, its end given as a unit after the first ones alone: the answers, and the instance, are those of the messages one by one, but where one of them ends the unit */
async function asOne({ R }: Code, f: Fails): Promise<void> {
  const loop = "protocol { initial I  I ? A -> O  O ? B -> I  O ! X -> O }", body = "component C for S { var n: int[0..3] = 0  on cli?A { if n < 3 { n = n + 1  send cli!X } }  on cli?B { n = 0 } }";
  let n = 0, refused = 0;
  for (const [what, svc, comp] of [
    ["a provides port", `contract C { message A  message B  message X  queue 1  ${loop} }\nservice S { provides cli: C }`, body],
    ["a dedup port", `contract C { message A  message B  message X  queue 1  ${loop} }\nservice S { provides cli: C dedup }`, body],
    ["a requires port", `contract C { message A  message B  message X  queue 1  ${loop.replace(/ (\?|!) /g, (_x, d: string) => (d === "?" ? " ! " : " ? "))} }\nservice S { requires cli: C }`, body],
  ] as const) {
    const g = await program(`as-one-${what.split(" ")[1]}`, svc, comp), words = (k: number): string[][] => (k ? words(k - 1).flatMap((w) => ["A1", "A2", "B1", "B2"].map((x) => [...w, x])) : [[]]);
    for (let len = 1; len <= 4; len++) for (const w of words(len)) for (let cut = 0; cut < len; cut++) {
      const its = w.slice(cut);
      if (new Set(its).size !== its.length) continue;
      const made = (unit: boolean) => {
        const out: string[] = [], rt: Any = new R.Runtime(g, { output: (o) => { out.push(o.id); }, onBreach: (_e, b) => { out.push(...b); } }), one = (x: string) => rt.receive("e", "cli", x[0], [], { id: x }) as RtT.Delivery;
        const ds = w.slice(0, unit ? cut : len).map(one);
        let whole = true;
        if (unit) { const was = reads(rt), a = rt.receiveUnit("e", "cli", msgs(its.map((x) => [x[0], x]))) as RtT.UnitAnswer; ds.push(...a.deliveries); if (a.outcome === "refused") { whole = false; f.ok(reads(rt).replace(/"tz".*/, "") === was.replace(/"tz".*/, ""), () => `${what}: ${w.join()}, the last ${its.length} as a unit: refused, it leaves ${reads(rt)}, and not ${was}`); } }
        return { ds, whole, all: named(rt, [ds, out, rt.exportInstance("e")]) };
      };
      const a = made(false), b = made(true);
      n++;
      if (!b.whole) { refused++; f.ok(["deferred", "violation"].includes(b.ds.at(-1)!.outcome) && json(a.ds.slice(0, b.ds.length).map(say)) === json(b.ds.map(say)), () => `${what}: ${w.join()}, the last ${its.length} as a unit: ${b.ds.map(say).join()}, and one by one ${a.ds.map(say).join()}`); continue; }
      f.ok(a.all === b.all, () => `${what}: ${w.join()}, the last ${its.length} as a unit: ${b.all}, and one by one ${a.all}`);
    }
  }
  f.said = `${n} lists, ${refused} units refused`;
}

/** What is no unit is refused before anything runs, and a `receive` that the host put in the place of the runtime's own is called for no message of a unit */
async function formed({ R }: Code, f: Fails): Promise<void> {
  const g = await program("formed", `type Role = enum { A, B }
contract C { message A(n: int[0..3])  protocol { initial I  I ? A -> I } }
contract Q { message Ask  message Yes  message No  protocol { initial I  I ? Ask -> W  W ! Yes -> I  W ! No -> I }  request Ask -> Yes within 1s else No }
service S { provides cli: C  provides who: C from Role  provides ask: Q  allow { who?A by A }  time { timer lag 1ms } }`, "component X for S { on cli?A(n) { }  on who?A(n) from r { }  on ask?Ask { send ask!Yes } }");
  const rt: Any = new R.Runtime(g, {}), a = (id: unknown, n: unknown = 1) => ({ msg: "A", values: [n], id }), of = (e: Any) => `${e?.constructor?.name as string}`;
  const got = ([["cli", []], ["cli", [a("")]], ["cli", [a(1)]], ["cli", [a("x"), a("x")]], ["cli", [a("x"), { ...a("y"), msg: "Z" }]], ["cli", [a("x"), a("y"), { ...a("z"), values: [] }]], ["cli", [a("x")], { sender: "A" }], ["who", [a("x")], { sender: "B" }], ["ask", [{ msg: "Ask", values: [], id: "x" }]], ["none", [a("x")]]] as [string, unknown[], object?][])
    .map(([port, ms, o]) => { const { threw } = quiet(() => rt.receiveUnit("e", port, ms, o)); return `${of(threw)}${threw?.code ? ` ${threw.code as string}` : ""}`; });
  const bad = "BadMessage";
  f.ok(got.slice(0, 7).every((x) => x.startsWith(bad)) && got[7] === "RuntimeErr runtime.sender_refused" && got[8].startsWith(bad) && got[9] !== "undefined", () => `refused as ${got.join(", ")}`);
  f.ok(!rt.instances.size, () => "a unit that is refused for its form makes an instance");
  const receive = rt.receive.bind(rt); let calls = 0;
  rt.receive = (...x: unknown[]) => { calls++; return receive(...x); };
  const listed = quiet(() => sayUnit(rt.receiveUnit("e", "who", [a("x"), a("y")], { sender: "A" })));
  f.ok(listed.got === "taken: received+received" && !calls, () => `a unit of a sender that 'allow' lists: ${listed.got ?? short(listed.threw)}, with ${calls} calls of a 'receive' of the host's`);
}

/** A step of a unit makes no copy of the instance: 1,000 messages in one unit cost about what they cost one by one, on an instance that has seen many ids */
async function cost({ R }: Code, f: Fails): Promise<void> {
  const g = await program("cost", "contract C { message A  protocol { initial I  I ? A -> I } }\nservice S { provides cli: C dedup }", "component X for S { var n: int[0..9] = 0  on cli?A { if n < 9 { n = n + 1 } else { n = 0 } } }");
  const rt: Any = new R.Runtime(g, {}), N = 1_000, SEEN = 20_000, best: Record<string, number> = { one: Infinity, unit: Infinity };
  let id = 0, copies = 0;
  for (; id < SEEN; id++) rt.receive("e", "cli", "A", [], { id: `i${id}` });
  const twin = rt.twin;
  Object.getPrototypeOf(rt).twin = function (this: unknown, i: unknown) { copies++; return twin.call(this, i); };
  for (let k = 0; k < 5; k++) for (const how of ["one", "unit"]) {
    const ms = Array.from({ length: N }, (): M => ["A", `i${id++}`]), t = performance.now();
    if (how === "one") for (const [m, x] of ms) rt.receive("e", "cli", m, [], { id: x }); else rt.receiveUnit("e", "cli", msgs(ms));
    best[how] = Math.min(best[how], performance.now() - t);
  }
  Object.getPrototypeOf(rt).twin = twin;
  f.ok(copies === 5, () => `5 units of ${N} messages make ${copies} copies of the instance`);
  f.ok(best.unit < 5 * best.one + 100, () => `${N} messages in a unit take ${best.unit.toFixed(0)} ms, and one by one ${best.one.toFixed(0)} ms`);
  f.said = `${N} messages, on an instance that has seen ${SEEN} ids: ${best.unit.toFixed(1)} ms in a unit, ${best.one.toFixed(1)} ms one by one`;
}

const GATES = { fields, notices, hooks, seen, names, claims, marks, ownAnswer, shown, asOne, formed, cost };
type Gate = keyof typeof GATES;
const WHAT: Record<Gate, string> = {
  fields: "each field of a Runtime is on the list, and the runtime of a unit has of its own what the list says", notices: "a notice is told as often for units as for single messages",
  hooks: "a unit in the hands of its host: nothing leaves, and nobody sees a part of it, before all of it is taken", seen: "what a refused unit observed stays observed: what the host is told, and what is left, are those of the durable runtime",
  names: "ids, values of 'new' and instance keys", claims: "a key is taken as long as an instance has it, whatever a function of the host asks for within an entry",
  marks: "what a unit's own messages leave holds back none of it, and holds back what comes next", ownAnswer: "a unit's own answers have reached nobody",
  shown: "what a unit shows of the broker is told once, and only when it is taken", asOne: "a unit is its messages one by one", formed: "what is no unit is refused before anything runs", cost: "a unit makes one copy of its instance",
};

// ---------------------------------------------------------------- the mutations

type Mu = Mutation & { by: Gate };
const mu = (by: Gate, name: string, from: string, to: string, also?: [string, string][]): Mu => ({ by, name, file: "runtime/index.ts", from, to, ...(also ? { also } : {}) });
const MUTATIONS: Mu[] = [
  mu("fields", "a new field of the runtime is on no list", "  private readonly despite = new Map<string, Despite>();", "  private readonly despite = new Map<string, Despite>();\n  private readonly more = new Map<string, number>();"),
  mu("fields", "the runtime of a unit has the hold of the one it is of", "holds: new Map(), last: undefined", "last: undefined"),
  mu("fields", "the mark of a unit stays on its instance", "    delete inst.unit;\n", ""),
  mu("fields", "what a unit keeps for a refusal stays on its instance", "else delete inst.past;", ""),
  mu("notices", "a unit counts its notices from the start", "holds: new Map(), last: undefined", "noted: new Map(), holds: new Map(), last: undefined"),
  mu("hooks", "a message leaves as soon as its step is made", "made.ids.add(o.ref ?? o.id); made.sent.push(o); }", "made.ids.add(o.ref ?? o.id); host.output?.(o); }"),
  mu("hooks", "a timer is asked for as soon as its step is made", "made.arms.push({ t, waited: view.waited(t) }); }", "host.schedule?.(t); }"),
  mu("hooks", "a breach is told before the unit is taken", "made.breach.push(...breach); lists.push(breach); tells(", "made.breach.push(...breach); lists.push(breach); host.onBreach?.(x, breach, d); tells("),
  mu("hooks", "the steps of a unit are made on the instance itself", "[[entity, this.twin(had)]]", "[[entity, had]]"),
  mu("hooks", "the host's functions enter the instance while they are given a unit's messages", "    hold.p = \"out\";\n    for (const o of made.sent) {", "    hold.p = null;\n    for (const o of made.sent) {"),
  mu("hooks", "a function that throws after a unit was taken leaves no answer", "    hold.taken = { e, unit: answer };\n", ""),
  mu("hooks", "an 'output' that throws ends the hand-over", "catch (e) { met.push({ hook: \"output\", args: [o], e }); }\n    }\n    hold.p = null;\n    for (const t of made.tells)", "catch (e) { met.push({ hook: \"output\", args: [o], e }); break; }\n    }\n    hold.p = null;\n    for (const t of made.tells)"),
  mu("hooks", "a 'schedule' that throws is not told", "catch (e) { met.push({ hook: \"schedule\", args: [t], e }); }\n    }\n    // (as in", "catch { /* - */ }\n    }\n    // (as in"),
  mu("hooks", "an error of the clock in a unit is no error of the clock", "      if (view.last?.cut) hold.cut = view.last.cut;\n", ""),
  mu("seen", "a refused unit leaves nothing of what it observed", "      this.keepsOf(view, entity, i, opts.key, its, had, made.found, threw ? undefined : turned);\n", ""),
  mu("seen", "a deadline that a refused unit found is found again", "for (const o of lags) inst!.lagged.add(", "for (const o of [] as string[]) inst!.lagged.add("),
  mu("seen", "the host is not told what a refused unit found", "      for (const t of made.tells) if (!t.step && !(threw && violation && t.refused === violation)) t.tell(met);\n", ""),
  mu("names", "an id is given again after a unit that was refused", "[\"seq\", \"given\",", "[\"given\","),
  mu("names", "an id of a unit is given again after another step was cut", "[\"seq\", \"given\",", "[\"seq\","),
  mu("names", "the values of 'new' of a unit's steps are those of another step", "\"given\", \"made\", \"current\"", "\"given\", \"current\""),
  mu("names", "a refused unit keeps the key of an instance that it did not make", "    this.freeKey(entity, tried.state.ik);\n", ""),
  mu("claims", "a refused unit keeps the key of its own instance where another one is there", "    this.freeKey(entity, tried.state.ik);\n", "    if (!this.instances.has(entity)) this.freeKey(entity, tried.state.ik);\n"),
  mu("claims", "the key of an instance that a unit put another in the place of stays taken", "    this.freeKey(entity, there);\n", ""),
  mu("claims", "a unit that made no instance frees the key of the one that is there", "[this, this.self()].some(", "[this].some("),
  mu("claims", "a key that is no text stays taken", "if (key === undefined || [this", "if (typeof key !== \"string\" || [this"),
  mu("marks", "the messages of a unit are not marked as its own", "{ ...m, ...opts, unit: true }", "{ ...m, ...opts }"),
  mu("marks", "the mark of a unit stays after it", "    delete inst.unit;\n", ""),
  mu("ownAnswer", "a unit's own answer has reached the peer", "!made.ids.has(id) && this.handed(x, id)", "this.handed(x, id)"),
  mu("shown", "what a refused unit showed of the broker is told", "if (!t.step && !(threw && violation && t.refused === violation)) t.tell(met);", "t.tell(met);"),
  mu("asOne", "a unit ends at a message that is rejected", "if (d.outcome === \"deferred\" || d.outcome === \"violation\") break;", "if (d.outcome === \"deferred\" || d.outcome === \"violation\" || d.outcome === \"rejected\") break;"),
  mu("asOne", "a unit does not know the ids seen before it", "const to = new Map(m), top = tops.get(m)", "const to = new Map(), top = tops.get(m)"),
  mu("formed", "two messages of a unit have one id", "    if (new Set(its.map((m) => m.id)).size !== its.length) throw new BadMessage(\"the messages of a unit have different ids\");\n", ""),
  mu("formed", "a unit is taken on a port with request clauses", "    if (pairsReplies(p)) throw new BadMessage(`port '${port}' has request clauses: each request comes alone, and its reply is the answer to it`);\n", ""),
  mu("formed", "the messages of a unit go through a function that the host put in the place of 'receive'", "Runtime.prototype.receive.call(view, entity,", "view.receive(entity,"),
  mu("cost", "each step of a unit makes a copy of the instance", "        deliveries.push(d);\n        if (d.outcome", "        deliveries.push(d);\n        view.instances.set(entity, view.twin(view.instances.get(entity)!));\n        if (d.outcome"),
];

const only = process.argv.indexOf("--only") >= 0 ? process.argv[process.argv.indexOf("--only") + 1] : undefined;
let failures = 0, passes = 0;
const line = (ok: boolean, what: string): void => { if (ok) passes++; else failures++; console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`); };
const run = async (gate: Gate, code: Code): Promise<Fails> => { const f = new Fails(); try { await GATES[gate](code, f); } catch (e) { f.bad.push(`threw ${String((e as Error)?.stack ?? e).slice(0, 400)}`); } return f; };
const t0 = performance.now();
const source: Code = { R: await import("../src/runtime/index.js"), D: await import("../src/runtime/durable/index.js"), S: await import("../src/runtime/store/index.js") };
console.log("[a unit in the runtime in memory]");
for (const gate of Object.keys(GATES) as Gate[]) {
  if (only && only !== gate) continue;
  const t = performance.now(), f = await run(gate, source);
  line(!f.bad.length, `${WHAT[gate]}${f.bad.length ? ` (${f.bad.length} wrong): ${f.bad.slice(0, 3).join("\n       ").slice(0, 3_000)}` : `${f.said ? `: ${f.said}` : ""} (${((performance.now() - t) / 1000).toFixed(1)} s)`}`);
}
const its = MUTATIONS.filter((m) => !only || m.by === only);
console.log(`[the mutations: each must fail its check (${its.length})]`);
await eachMutant([{ name: "none", file: "runtime/index.ts", from: "  receiveUnit(entity: string", to: "  receiveUnit(entity: string", by: "fields" } as Mu, ...its], async (m, _check, loadFile) => {
  const code: Code = { R: await loadFile("runtime/index.ts") as never, D: await loadFile("runtime/durable/index.ts") as never, S: await loadFile("runtime/store/index.ts") as never };
  // (a copy with nothing changed passes them all: what fails a mutation is the mutation)
  if (m.name === "none") { const bad: string[] = []; for (const g of new Set(its.map((x) => x.by))) bad.push(...(await run(g, code)).bad.map((x) => `${g}: ${x}`)); line(!bad.length, `a copy with nothing changed passes${bad.length ? `, but: ${bad[0].slice(0, 600)}` : ""}`); return; }
  const f = await run((m as Mu).by, code);
  line(f.bad.length > 0, `${m.name}: ${f.bad.length ? `found (${(m as Mu).by}: ${f.bad[0].replace(/\s+/g, " ").slice(0, 200)})` : `NOT FOUND by ${(m as Mu).by}`}`);
}, true, false);
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* it is of the system's temporary folder */ }
console.log(failures ? `\n${failures} FAILED, ${passes} passed` : `\nall ${passes} checks passed (${((performance.now() - t0) / 1000).toFixed(0)} s)`);
process.exit(failures ? 1 : 0);
