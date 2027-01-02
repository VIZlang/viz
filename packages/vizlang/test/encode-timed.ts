// Item 11, the search with time (docs/design/item11-timed.md): a state is a record of the store, for its discrete part,
// and a zone. On random programs with time, of each generator, the search runs as it is, with the self-check
// (VIZ_SELFCHECK_ENCODING=1: the search keeps beside the store what it kept before, the text of each discrete part, of
// each state and the states of each text, and stops at the first decision that differs), and, with a budget of 300 states
// at most, with the self-check and every hash the same, so that each look-up compares bytes with every stored record; each
// with the default options, a small budget, every order of every `for`, accelerated, and with the counterexample of the
// accelerated search itself, which is replayed through the periods it skipped. The runs of one budget give the same
// result, byte for byte, and the same discrete parts. The same for some programs written by hand, and for programs run as
// a host's own component. The corpus runs in encode-corpus.ts, and the states of its programs with time in encode.ts.
// Then the counterexamples where the memo of the pure externals alone holds two values; what a step throws to ask for a
// choice; and the mutations, each of which must fail.
//
//   tsx test/encode-timed.ts [--count N] [--find [NAME]]     --find: the first program that finds each mutation (whose name has NAME)
import { check } from "../src/check/oracle.js";
import type { CheckOptions } from "../src/check/explore.js";
import { generateCollections } from "./differential/generate-collections.js";
import { generateEntryTime } from "./differential/generate-entry-time.js";
import { generateForgotten, generateFrontend } from "./differential/generate-frontend.js";
import { generatePeriodic } from "./differential/generate-periodic.js";
import { generateTimed, rng } from "./differential/generate-timed.js";
import { generateZones } from "./differential/generate-zones.js";
import { type Mutation, eachMutant } from "./mutant.js";

let failed = 0, passed = 0;
const line = (ok: boolean, what: string) => { if (ok) passed++; else failed++; if (!ok) console.log(`  FAIL ${what}`); };
const args = process.argv.slice(2), at = args.indexOf("--count");
const COUNT = at >= 0 ? Number(args[at + 1]) : 25;
if (!Number.isInteger(COUNT) || COUNT < 1) throw new Error("--count takes a whole number of programs of each generator, 1 or more");

type Program = { service: string; component: string };
const generators: Record<string, (seed: number) => Program> = {
  timed: generateTimed, entries: generateEntryTime, periodic: (s) => generatePeriodic(s, true), frontend: generateFrontend, forgotten: generateForgotten, zones: generateZones,
};
/** the budget of the runs with every hash the same: each look-up compares every record, so the time grows with its square */
const FEW = 300;
/** the programs of each generator with which every result is met, and a counterexample after a jump and after a tail */
const ENOUGH = 10;
/** the programs run as a host's own component */
const HOSTS: Record<string, number[]> = { timed: [1, 2, 3], entries: [1, 2], periodic: [1, 4, 6, 7, 17], forgotten: [1, 2], pieces: [1], memo: [1], "memo closed": [1] };
const OPTIONS: [string, CheckOptions][] = [["", { maxStates: 3000 }], ["a small budget", { maxStates: 37 }], ["every order", { maxStates: 1000, everyOrder: true }], ["accelerated", { maxStates: 3000, accelerate: true }],
  ["the accelerated search's own counterexample", { maxStates: 3000, accelerate: true, ownTrace: true }]];
/** the last of them with a larger budget, for the programs whose counterexample skips periods, and how many of those at random */
const OWN: CheckOptions = { maxStates: 20_000, accelerate: true, ownTrace: true }, SKIPPING = 12;

/** A checker, the one of the sources or a mutant's: `check`; `host`, the same with the component given as a host's own (a
 *  subclass of the language's); its hooks for tests; and what is wrong with the errors that its steps throw to ask for a choice */
interface Checker { check: typeof check; host: typeof check; hooks: { constantHash: boolean }; signals: () => string }
const checkerOf = async (load: (file: string) => Promise<unknown>): Promise<Checker> => {
  const c = (await load("check/oracle.ts")) as { check: typeof check }, { exploreKeyed } = (await load("check/keyed.ts")) as typeof import("../src/check/keyed.js");
  const { parse } = (await load("lang/parser.ts")) as typeof import("../src/lang/parser.js"), { buildModel } = (await load("lang/typecheck.ts")) as typeof import("../src/lang/typecheck.js");
  const { DslComponent, NeedChoice } = (await load("check/impl.ts")) as typeof import("../src/check/impl.js"), { encodingHooks: hooks } = (await load("check/encode.ts")) as typeof import("../src/check/encode.js");
  const { NeedTest, NeedWatch, NeedOrder } = (await load("run/step.ts")) as typeof import("../src/run/step.js");
  class Sub extends DslComponent {}
  const host = ((service: string, component: string, opts: CheckOptions) => {
    const m = buildModel(parse(service, "service"), parse(component, "component"));
    return exploreKeyed(m.service, new Sub(m.component!, m.service), opts);
  }) as typeof check;
  // an Error to who tests it, with its message, and with no stack trace, which would cost more than the step
  const signals = () => ([new NeedTest(), new NeedChoice(), new NeedWatch("p", "#1"), new NeedOrder(2)] as unknown[] as Error[])
    .filter((e) => !(e instanceof Error) || String(e) !== `Error: ${e.message}` || !e.message.startsWith("need-") || e.stack !== undefined).map((e) => `${String(e)}${e.stack === undefined ? "" : ", with a stack trace"}`).join("; ");
  return { check: c.check, host, hooks, signals };
};
const sources = await checkerOf((file) => import(new URL(`../src/${file}`, import.meta.url).href));

/** the result of a check and the discrete parts it met, as text; the environment is that of before at the end */
const outcome = (by: Checker, p: Program, opts: CheckOptions, selfCheck: boolean, constantHash = false, how: "check" | "host" = "check"): string => {
  const env = process.env.VIZ_SELFCHECK_ENCODING;
  if (selfCheck) process.env.VIZ_SELFCHECK_ENCODING = "1"; else delete process.env.VIZ_SELFCHECK_ENCODING;
  by.hooks.constantHash = constantHash;
  const discrete = new Set<string>();
  try { return JSON.stringify([by[how](p.service, p.component, { ...opts, discrete }), [...discrete]]); } catch (e) { return `threw: ${(e as Error).message}`; } finally {
    by.hooks.constantHash = false;
    if (env === undefined) delete process.env.VIZ_SELFCHECK_ENCODING; else process.env.VIZ_SELFCHECK_ENCODING = env;
  }
};

// one action gives two successors with one discrete part and two zones, after and before 2 ms, and only the second one fails
// at the next step, where the timer due at once lets no time pass; with a map, the replay takes the first that is the state
const PIECES: Program = {
  service: `type K = opaque
contract C { message Put(k: K)  message Ask(k: K)  message Ok  message Bad
  protocol { initial A  A ? Put -> B  B ! Ok -> E  E ? Ask -> F  F ! Ok -> A  F ! Bad -> A } }
service S { provides cli: C  time { timer lag 0ms }  property p: never cli!Bad }`,
  component: `component X for S {
  var m: map K -> { since: time } max 1
  var x: K
  timer t
  on cli?Put(k) { if size(m) == 0 { m[k] = { since: now } }  send cli!Ok }
  on cli?Ask(k) { x = k  if k in m { if now < m[k].since + 2ms { x = k } else { x = k } }  start t after 0ms }
  on t { if x in m { if now < m[x].since + 2ms { send cli!Bad } else { send cli!Ok } } else { send cli!Ok }  x = none }
}`,
};
// a set of ordered values, whose names in the state (~2, ~10) are in another order as texts than by rank
const ordered = (timed: boolean): Program => ({
  service: `type T = ordered
contract C { message Put(a: T)  message Ok  protocol { initial A  A ? Put -> B  B ! Ok -> A } }
service S { provides cli: C${timed ? "  time { timer lag 0ms }" : ""} }`,
  component: `component X for S {
  var m: set T max 7
${timed ? "  timer w  on w { }\n" : ""}  on cli?Put(a) { if size(m) < 7 { add a to m }${timed ? "  start w after 2ms" : ""}  send cli!Ok }
}`,
});
// the reply that closes a conversation leaves its key and its value in the memo alone, zz of the one and aa of the other; the
// violation needs the next message, whose value is one of the two. With `set`, a variable that nothing uses: the replay of a
// program with a map or a set takes a successor by its stored form, and not by its number
const memo = (go: string, set = false): Program => ({
  service: `type K = opaque
contract C { key k: K  message Use(l: K)  message Yes  message Late
  protocol { initial I  I ? Use -> U  U ! Yes -> E  U ! Late -> E }  request Use -> Yes within 1ms else Late }
contract D { message Start  message Started  message Go(m: K)  message Done  message Bad
  protocol { initial I  I ? Start -> W  W ! Started -> J  W ! Bad -> F  J ? Go -> V  V ! Done -> F  V ! Bad -> F }
  request Start -> Started within 1ms else Bad  request Go -> Done within 1ms else Bad }
service S { provides cli: C max 1  provides web: D  external pure aa(l: K): bool  external pure zz(l: K): bool
  property p: never web!Done  time { timer lag 0ms } }`,
  component: `component X for S {
  var w: bool = false
${set ? "  var q: set K max 1\n" : ""}  timer t
  on web?Start { w = true  start t after 1ms }
  on t { if w { w = false  send web!Bad } }
  on cli[c]?Use(l) { if w and l != c { if zz(l) { if aa(c) { w = false  send web!Started } } }  send cli[c]!Yes }
  on web?Go(m) { ${go} }
}`,
});
// without time: the peer takes the reply, and the memo alone holds the two values of the message, called in another order than
// that of the stored form; the violation needs a second conversation of the same key, so the first one is over
const MEMO_CLOSED: Program = {
  service: `type K = opaque
contract C { key k: K  message Use(l: K, m: K)  message Yes  message Late
  protocol { initial I  I ? Use -> U  U ! Yes -> E  U ! Late -> E } }
service S { provides cli: C max 1  external pure aa(l: K): bool  external pure zz(l: K): bool  property p: never cli!Late }`,
  component: `component X for S {
  var n: bool = false
  var was: K
  on cli[c]?Use(l, m) {
    if n and c == was { send cli[c]!Late }
    else { if not n and l != c and m != c and l != m { if zz(l) { if aa(m) { n = true  was = c } } }  send cli[c]!Yes }
  }
}`,
};
// a map or a set with two entries that nothing tells apart (`tied`), each of them in a call with one of two values that then
// the memo alone holds: the run has the two entries in the order they came in, the search in the order of its stored form
// (`field`: each entry of the map also has an instant, or a timer, that one step sets in both: only the numbers of their clocks
// then tell the two texts apart, and the run numbers them in the order the step made them, the search in that of the entries)
// (`ten`: eight variables have a clock too, so the clocks of the entries are 9 and 10, and the text of the second is the first of the two:
// the stored form exchanges them, and would exchange them again if it were sorted a second time)
const T8 = [1, 2, 3, 4, 5, 6, 7, 8].map((i) => `t${i}`);
const FIELD = {
  instant: { type: ", at: time", start: ", at: none", handler: "", vars: "", before: "", set: (e: string) => `q[${e}].at = now  ` },
  timer: { type: ", x: timer", start: "", handler: "  on q[k].x { }\n", vars: "", before: "", set: (e: string) => `start q[${e}].x after 5ms  ` },
  ten: { type: ", at: time", start: ", at: none", handler: "", vars: T8.map((t) => `  var ${t}: time\n`).join(""), before: T8.map((t) => `${t} = now  `).join(""), set: (e: string) => `q[${e}].at = now  ` },
};
const tied = (calls: string, map: boolean, timed: boolean, field?: { of: keyof typeof FIELD; first: "one" | "two" }): Program => tiedWith(calls, map, timed, field && FIELD[field.of], field?.first === "two" ? ["two", "one"] : ["one", "two"]);
const tiedWith = (calls: string, map: boolean, timed: boolean, f: (typeof FIELD)[keyof typeof FIELD] | undefined, both: string[]): Program => ({
  service: `type K = opaque
contract C { key k: K  message Put(a: K)  message Ok  message Go  message Use(l: K, m: K)  message Yes  message Late
  protocol { initial A  A ? Put -> B  B ! Late -> E  B ! Ok -> D  D ? Put -> F  F ! Late -> E  F ! Ok -> G  G ? Go -> H  H ! Ok -> U  U ? Use -> V  V ! Yes -> E } }
service S { provides cli: C max 1  external pure ff(a: K, l: K): bool  property p: never cli!Late${timed ? "  time { timer lag 0ms }" : ""} }`,
  component: `component X for S {
  var q: ${map ? `map K -> { c: int[0..1]${f?.type ?? ""} }` : "set K"} max 2
  var one: K
  var two: K
  var was: K
  var done: bool = false
  var ph: int[0..2] = 0
${f?.vars ?? ""}${timed ? "  timer t  on t { }\n" : ""}${f?.handler ?? ""}  on cli[c]?Put(k) {
    if done and c == was { send cli[c]!Late }
    else {
      if size(q) == 0 { ${map ? `q[k] = { c: 1${f?.start ?? ""} }` : "add k to q"}  one = k }
      else { if size(q) == 1 and not (k in q) { ${map ? `q[k] = { c: 0${f?.start ?? ""} }` : "add k to q"}  two = k  ph = 1 } }
      send cli[c]!Ok } }
  on cli[c]?Go { if ph == 1 { ${map ? `q[two] = { c: 1${f?.start ?? ""} }  ` : ""}ph = 2 }  send cli[c]!Ok }
  on cli[c]?Use(l, m) {
    if ph == 2 and l != c and m != c and l != m and not (l in q) and not (m in q) and not (c in q) { ${f ? calls.replace("done = true", `${f.before}${both.map(f.set).join("")}done = true`) : calls} }
    send cli[c]!Yes }
}`,
});
const ONE_FIRST = "if ff(one, l) { if ff(two, m) { done = true  was = c } }", TWO_FIRST = "if ff(two, m) { if ff(one, l) { done = true  was = c } }";
// each period of a timer keeps new answers of pure externals and drops the old ones, so their order in the run is that of the calls;
// after the periods that the accelerated search skips, the last message closes its conversation and leaves two values, its key and
// its value, in the answers alone, whose names follow the order of the answers in the state before
interface Skipping { calls: string[]; wait?: number; lag?: number; more?: { vars: string; put: string; drop: string }; fresh?: string; then?: string }
const skipping = ({ calls, wait = 55, lag = 5, more = { vars: "", put: "", drop: "" }, fresh = "", then = "" }: Skipping): Program => {
  const dead = `ph = 3  x = none  y = none  l = none  m = none  s = none  cancel t  ${more.drop}`;
  return {
    service: `type K = opaque
contract C { key k: K  message Ask(b: K)  message End(b: K)  queue 1  protocol { initial A  A ? Ask -> B  B ? End -> E } }
contract G { message Go  message Bad  message Fin  protocol { initial A  A ? Go -> F  F ! Bad -> E  F ! Fin -> E } }
service S { provides cli: C max 1  provides g: G  external pure ff(a: K, b: K): bool  external pure gg(a: K, b: K): bool  external pure hh(a: K, b: K): bool
  time { timer lag ${lag}ms }  property p: never g!Bad }`,
    component: `component X for S {
  var x: K
  var y: K
  var l: K
  var m: K
  var s: time
${more.vars}  var ph: int[0..3] = 0
  timer t
  on cli[c]?Ask(b) { if ph == 0 and b != c { l = c  m = b  s = now  ph = 1  ${more.put}start t after 10ms } else { if ph != 2 { ${dead} } } }
  on g?Go { if ph == 2${then} { send g!Bad } else { ${dead}  send g!Fin } }
  on t { x = new  ${fresh}${calls.reduceRight((body, call) => `if ${call} { ${body} } else { ${dead} }`, "start t after 10ms")} }
  on cli[c]?End(b) { if ph == 1 and c == l and b == m and x != none and now >= s + ${wait}ms { ph = 2  cancel t  l = none  m = none  s = none  ${more.drop}} else { ${dead} } }
}`,
  };
};
/** the same at random: the calls and their order, a second value that each period makes, a map or a set beside them */
const skippingOf = (seed: number): Program => {
  const r = rng(seed * 7919 + 5), of = <T,>(xs: T[]): T => xs[Math.floor(r() * xs.length)], fresh = r() < 0.2 ? "y = new  " : "";
  const call = (a: string, b: string) => `${of(["ff", "gg", "hh"])}(${r() < 0.7 ? `${a}, ${b}` : `${b}, ${a}`})`;
  const calls = [call("x", "m"), call("x", "l")];
  if (r() < 0.4) calls.splice(Math.floor(r() * 3), 0, call(of(fresh ? ["y"] : ["x", "l", "m"]), of(["l", "m"])));
  const more = of([undefined, undefined, undefined, { vars: "  var q: set K max 1\n", put: "add c to q  ", drop: "for z in q { remove z from q }  " },
    { vars: "  var q: map K -> { at: time } max 1\n", put: "q[c] = { at: now }  ", drop: "for z in q { remove q[z] }  " }]);
  return skipping({ calls: [...new Set(calls)], wait: of([55, 75]), lag: of([3, 5]), more, fresh, then: r() < 0.3 ? " and not gg(x, x)" : "" });
};
// two timers whose periods drift apart: one discrete part has hundreds of zones, and most successors are states already stored
const MANY_ZONES: Program = {
  service: `contract G { message Go  protocol { initial A  A ? Go -> E } }
contract C { message M0  message M1  message M2  message Bad  queue 1  protocol { initial A  A ? M0 -> A  A ? M1 -> A  A ? M2 -> A  A ! Bad -> A } }
service S { provides c: C  provides g: G  time { timer lag 1ms }  property p: never c!Bad }`,
  component: `component X for S {
  timer a
  timer b
  var on1: bool = false
  on g?Go { if not on1 { on1 = true  start a after 300ms  start b after 10ms } }
  on a { start a after 300ms }
  on b { start b after 10ms }
  on c?M0 { on1 = on1 }
  on c?M1 { on1 = on1 }
  on c?M2 { on1 = on1 }
}`,
};
/** a broker port beside a timer (docs/design/f9-redelivery-proof.md): the message kept, its deliveries and marks are in the record */
const brokerPort = (faults: string, after: string, handlers: string): Program => ({
  service: `type K = opaque
type B = int[0..1]
contract J { key k: K  message Job(b: B)  message Ack  message Nack  queue 2
  protocol { initial R  R ? Job -> W  ${after} } }
service S { provides jobs: J max 1  faults { ${faults} }  time { timer lag 0ms } }`,
  component: `component X for S {\n  var last: K\n  timer t\n${handlers}\n}`,
});
const DONE = "send web!Done", DONE_UNLESS_ZZ = "if zz(m) { send web!Bad } else { send web!Done }", DONE_UNLESS_AA = "if aa(m) { send web!Bad } else { send web!Done }";
const DIRECTED: Record<string, Program> = {
  pieces: PIECES, ordered: ordered(true), "ordered, no time": ordered(false), memo: memo(DONE), "memo, a set": memo(DONE, true), "memo closed": MEMO_CLOSED,
  tied: tied(ONE_FIRST, true, false), "tied, with time": tied(ONE_FIRST, true, true), "tied, with an instant": tied(ONE_FIRST, true, true, { of: "instant", first: "one" }), "tied, with a timer": tied(ONE_FIRST, true, true, { of: "timer", first: "one" }), "tied, with ten clocks": tied(TWO_FIRST, true, true, { of: "ten", first: "two" }), "many zones": MANY_ZONES,
  "answers after a skip": skipping({ calls: ["gg(x, m)", "ff(x, l)"] }),
  // the worker answers 2 ms later: the broker may have given the job up by then (F9'-1)
  "given up": brokerPort("redeliver on jobs, dead_letter 1 on jobs", "W ! Ack -> D  W ! Nack -> R", "  on jobs[k]?Job(b) { last = k  start t after 2ms }\n  on t { if last != none { send jobs[last]!Ack  last = none } }"),
  // an Ack and a Nack of one delivery: the Ack may be lost, and the Nack is then the dead letter
  "two answers": brokerPort("redeliver on jobs, dead_letter 1 on jobs, loss 1 on jobs", "W ! Ack -> A  A ! Nack -> D", "  on jobs[k]?Job(b) { send jobs[k]!Ack  send jobs[k]!Nack  start t after 2ms }\n  on t { }"),
  "a copy": brokerPort("redeliver on jobs, dup 1 on jobs", "W ! Ack -> D  W ! Nack -> R", "  on jobs[k]?Job(b) { send jobs[k]!Ack  start t after 2ms }\n  on t { }"),
};

/** the counterexamples of the accelerated search itself, after a jump and after a tail */
const own = { jumps: 0, tails: 0 };
const met = new Map<string, number>(), FIND = args.includes("--find");
/** a program with every option, as it is, with the self-check and with every hash the same; and as a host's component */
const compare = (name: string, p: Program, how: "check" | "host" = "check"): void => {
  for (const [option, opts] of OPTIONS) {
    const what = `${name}${option ? `, ${option}` : ""}`, plain = outcome(sources, p, opts, false, false, how);
    if (plain.startsWith("threw")) { line(false, `${what}: ${plain}`); continue; }
    const [r, parts] = JSON.parse(plain) as [{ result: string; acceleration?: { jumps: number; tails: number; counterexample?: string } }, string[]];
    if (r.acceleration?.counterexample) { if (r.acceleration.jumps) own.jumps++; if (r.acceleration.tails) own.tails++; }
    met.set(`${r.result}${parts.length ? "" : ", no state with time"}`, (met.get(`${r.result}${parts.length ? "" : ", no state with time"}`) ?? 0) + 1);
    const checked = outcome(sources, p, opts, true, false, how);
    line(checked === plain, `${what}: with the self-check, ${checked.slice(0, 300)}`);
    const few = { ...opts, maxStates: Math.min(opts.maxStates!, FEW) };
    line(outcome(sources, p, few, true, true, how) === (few.maxStates === opts.maxStates ? plain : outcome(sources, p, few, false, false, how)), `${what}: ${few.maxStates} states, with every hash the same`);
  }
};
if (!FIND) {
  for (const [name, generate] of Object.entries(generators)) {
    for (let seed = 1; seed <= COUNT; seed++) compare(`${name} ${seed}`, generate(seed));
    console.log(`  ${name}: ${COUNT} programs`);
  }
  // (a program of few seeds may meet none of them)
  console.log(`  results: ${[...met].map(([k, n]) => `${n} ${k}`).join(", ")}; the accelerated search's own counterexamples: ${own.jumps} after a jump, ${own.tails} after a tail`);
  if (COUNT >= ENOUGH) {
    for (const r of ["proved", "violation", "inconclusive"]) line((met.get(r) ?? 0) > 0, `no program with time is ${r}`);
    line(own.jumps > 0 && own.tails > 0, `the accelerated search gives no counterexample of its own after a jump (${own.jumps}) or a tail (${own.tails})`);
  } else console.log(`  (fewer than ${ENOUGH} programs of each generator: not held to meet each result)`);
  for (const [name, p] of Object.entries(DIRECTED)) compare(name, p);
}

// a host's own component with time: its record is the text of its discrete part, and its instants are in the zone all the same.
// The same options, among them a violation, which is replayed, and one after a skip of periods
if (!FIND) {
  own.jumps = own.tails = 0;
  met.clear();
  for (const [name, seeds] of Object.entries(HOSTS)) for (const seed of seeds) compare(`a host's component, ${name} ${seed}`, (generators[name] ?? (() => DIRECTED[name]))(seed), "host");
  console.log(`  a host's component: ${[...met].map(([k, n]) => `${n} ${k}`).join(", ")}; the accelerated search's own counterexamples: ${own.jumps} after a jump, ${own.tails} after a tail`);
  line((met.get("violation") ?? 0) > 0 && own.jumps > 0 && own.tails > 0, "a host's component with time: a violation, and one after a jump and after a tail");
}

// two values that the memo alone holds (docs/design/item11-timed.md, 3.3 and 3.4): the counterexample, its states and the value of
// the message that breaks the property. Before, the first and the last ended in an internal error; the others gave this
if (!FIND) for (const [what, p, states, value] of [
  ["a program that ended in an internal error", memo(DONE), 1528, "#1"], ["without time", MEMO_CLOSED, 11630, "#1,#1"],
  ["with a set", memo(DONE, true), 1528, "#1"], ["with a set, by zz", memo(DONE_UNLESS_ZZ, true), 1528, "#1"], ["with a set, by aa", memo(DONE_UNLESS_AA, true), 1530, "#2"],
  // (entries that tie: the first and the third ended in the internal error; the others gave this)
  ["entries that tie", tied(ONE_FIRST, true, false), 8657, "#3"], ["entries that tie, the calls exchanged", tied(TWO_FIRST, true, false), 8657, "#3"],
  ["entries that tie, with time", tied(ONE_FIRST, true, true), 8657, "#3"], ["entries that tie, with time, the calls exchanged", tied(TWO_FIRST, true, true), 8657, "#3"],
  ["the entries of a set that tie, with time", tied(ONE_FIRST, false, true), 8657, "#2"],
  // (the clocks of the two entries, made in the one order and in the other: one of each four ended in the internal error)
  ...(["instant", "timer", "ten"] as const).flatMap((of) => (["one", "two"] as const).flatMap((first) => ([ONE_FIRST, TWO_FIRST].map((calls, i) =>
    [`entries that tie, each with ${of === "timer" ? "a timer" : of === "ten" ? "an instant after eight others" : "an instant"}, '${first}' first${i ? ", the calls exchanged" : ""}`, tied(calls, true, true, { of, first }), { instant: 8688, timer: 9188, ten: 9948 }[of], "#3"] as const)))),
] as const) {
  let got = "";
  try {
    // (with the self-check, which also compares the places of the entries and of the answers at each state of the replay)
    const text = outcome(sources, p, { maxStates: 20_000 }, true);
    if (text.startsWith("threw")) throw new Error(text);
    const [r] = JSON.parse(text) as [ReturnType<typeof check>];
    got = r.result === "violation" ? `${r.states} states, ${r.steps.map((x) => x.act).filter((a) => a?.type === "env_send").pop()?.values}` : r.result;
  } catch (e) { got = (e as Error).message; }
  line(got === `${states} states, ${value}`, `two values in the memo alone, ${what}: ${got}`);
}

// the same after the periods that the accelerated search skips (3.4): its own counterexample, at random
if (!FIND) {
  let skipped = 0;
  for (let seed = 1; seed <= SKIPPING; seed++) {
    const p = skippingOf(seed), plain = outcome(sources, p, OWN, false), r = plain.startsWith("threw") ? null : (JSON.parse(plain) as [ReturnType<typeof check>])[0];
    line(r?.result === "violation", `answers after a skip ${seed}: ${plain.slice(0, 200)}`);
    if (r && "acceleration" in r && r.acceleration?.counterexample) skipped++;
    line(outcome(sources, p, OWN, true) === plain, `answers after a skip ${seed}: another result with the self-check`);
  }
  line(skipped === SKIPPING, `answers after a skip: ${skipped} of ${SKIPPING} counterexamples are the accelerated search's own`);
}

// what the search with time costs: the zones it compares, for a program with many of them for one discrete part (1,132 states
// and 3,549 successors). A successor that is a state already stored is found by its record and its zone, not by a scan
const zonesOf = (c: Checker): string => { const stats: NonNullable<CheckOptions["stats"]> = {}, r = c.check(MANY_ZONES.service, MANY_ZONES.component, { stats }); return r.result === "proved" && r.states === 1132 && stats.compared! > 0 && stats.compared! <= 100_000 ? "" : `${r.result}, ${stats.compared} zones compared`; };
line(zonesOf(sources) === "", `the zones compared for many of one discrete part: ${zonesOf(sources)}`);

// what a step throws to ask for a choice
line(sources.signals() === "", `what asks for a choice is an Error with its message and no stack trace: ${sources.signals()}`);

/** how a mutation is seen: the program as it is, or as a host's own component, or with every hash the same; or by what asks for
 *  a choice, with no program */
type Way = "check" | "host" | "constant hash" | "signals" | "zones compared";
/** (`options`: a place in OPTIONS, or one past its end for the default options with a larger budget, or two for OWN) */
type Found = [generator: string, seed: number, options: number, way?: Way];
/** what is wrong with a checker on one program: the self-check stops it, or its result is not the one of the sources */
const wrong = (c: Checker, [name, seed, option, way = "check"]: Found): string => {
  if (way === "signals") return c.signals();
  if (way === "zones compared") return zonesOf(c);
  const p = all[name](seed), hash = way === "constant hash", how = way === "host" ? way : "check";
  const own = option < OPTIONS.length ? OPTIONS[option][1] : option > OPTIONS.length ? OWN : { maxStates: 20_000 }, opts = hash ? { ...own, maxStates: FEW } : own;
  const got = outcome(c, p, opts, true, hash, how);
  if (got.startsWith("threw")) return got.slice(0, 160);
  return outcome(c, p, opts, false, hash, how) === outcome(sources, p, opts, false, false, how) ? "" : "another result";
};
/** the generators of the mutations: also one without time, whose maps and sets have more entries */
const all: typeof generators = { ...generators, collections: generateCollections, ...Object.fromEntries(Object.entries(DIRECTED).map(([name, p]) => [name, () => p])) };
const K = "check/keyed.ts" as const, D = "check/dbm.ts" as const;
type Seen = Mutation & { by: Found };
const MUTATIONS: Seen[] = [
  // the encoder leaves out a part of time, or orders it otherwise
  { name: "the deadlines of the timers are not in the record", by: ["timed", 1, 0], file: K, from: "if (!omitted(s.tm)) { a = w.mark(); w.json(s.tm);", to: "if (!omitted(s.tm)) { a = w.mark(); w.json(s.tm!.map(() => null));" },
  { name: "the instants of the properties are not in the record", by: ["timed", 1, 0], file: K, from: "if (!omitted(s.tc)) { a = w.mark(); w.json(s.tc);", to: "if (!omitted(s.tc)) { a = w.mark(); w.json(s.tc!.map(() => []));" },
  { name: "the units of the dates are not in the record", by: ["zones", 1, 0], file: K, from: "{ a = w.mark(); w.json(s.dk); w.field(14, a); }", to: "{ a = w.mark(); w.json({ ...s.dk, t: [] }); w.field(14, a); }" },
  { name: "the timeout of a conversation is not in the record", by: ["periodic", 1, 0], file: K, from: "(!omitted(c.te) ? 128 : 0)", to: "0", also: [["if (!omitted(c.te)) w.json(c.te);", ""]] },
  { name: "the used keys are not sorted", by: ["forgotten", 1, 0], file: K, from: "w.json(s.uk.map((ks) => (ks.map(rv) as Value[]).sort()));", to: "w.json(s.uk.map((ks) => (ks.map(rv) as Value[]).reverse()));" },
  { name: "an entry with no name yet is sorted by its own name", by: ["collections", 40, 0], file: K, from: "return `\"${vmap.get(x) ?? \"#?\"}\"`;", to: "return `\"${vmap.get(x) ?? x}\"`;" },
  // the states of a record
  { name: "the zones are compared the other way round", by: ["timed", 1, 0], file: K, from: "if (k.zone.within(zones[same[i]])) at = same[i];", to: "if (zones[same[i]].within(k.zone)) at = same[i];" },
  { name: "only the first zone of a record is compared", by: ["periodic", 1, 0], file: K, from: "i < same.length && at < 0; i++", to: "i < 1 && i < same.length && at < 0; i++" },
  { name: "a state is found by its zone alone", by: ["timed", 1, 0], file: K, from: "const same = (byRecord[k.d] ??= [])", to: "const same = (byRecord[0] ??= [])" },
  { name: "the state expanded is the record of its own number", by: ["periodic", 1, 0], file: K, from: "const recordOf = (id: number) => (timed ? disc[id] : id);", to: "const recordOf = (id: number) => id;" },
  { name: "one value too many is present", by: ["timed", 1, 0], file: K, from: "host ? 0 : store.count(r)", to: "host ? 0 : store.count(r) + (timed ? 1 : 0)" },
  { name: "the replay takes any zone of the discrete part", by: ["pieces", 1, 0], file: K, from: "sameAs(c.state, disc[id]) && c.zone.encode() === zones[id].encode();", to: "sameAs(c.state, disc[id]);" },
  { name: "only the first discrete part is given to the tests", by: ["timed", 1, 0], file: K, from: "if (opts.discrete && !same", to: "if (opts.discrete && !id && !same" },
  // a key that a checker adds to the state, and one that it adds to a conversation (the encoder and `canonical` leave both out)
  { name: "a new key of the state is lost", by: ["timed", 1, 0], file: "run/step.ts", from: "    if (this.timed) {\n      state.now = 0;", to: "    if (this.timed) {\n      (state as unknown as Record<string, unknown>).pos = 0;\n      state.now = 0;" },
  { name: "a new key of a conversation is lost", by: ["periodic", 1, 0], file: "run/step.ts", from: "  private enter(c: Conv, i: number, to: string) {\n", to: "  private enter(c: Conv, i: number, to: string) {\n    (c as unknown as Record<string, unknown>).pos = 0;\n" },
  { name: "a new key of a message is lost", by: ["timed", 1, 0], file: "run/step.ts", from: "a[i] = q[i]; return a; };", to: "a[i] = { ...q[i], pos: 0 } as Msg; return a; };" },
  { name: "a new key of a record of a dedup port is lost", by: ["memo", 1, 0], file: "run/step.ts", from: "id: rec.id, r: replies });", to: "id: rec.id, r: replies, pos: 0 } as Ded);" },
  { name: "a new key of an entry of the memo is lost", by: ["memo", 1, 0], file: "run/step.ts", from: "added.push({ n: name, a: [...args], r });", to: "added.push({ n: name, a: [...args], r, pos: 0 } as Memo);" },
  // the message a broker keeps
  { name: "a message given up is not in the record", by: ["given up", 1, 0], file: K, from: " | (c.gu ? 1024 : 0)", to: "", also: [["          if (c.gu) w.num(1);\n", ""]] },
  { name: "the deliveries of a message are not in the record", by: ["given up", 1, 0], file: K, from: "(!omitted(c.nk) ? 512 : 0)", to: "0", also: [["          if (!omitted(c.nk)) w.json(c.nk);\n", ""]] },
  { name: "the mark of a copy is not in the record", by: ["a copy", 1, 0], file: K, from: "(m.d ? 4 : 0)", to: "0", also: [["    if (m.d) w.num(1);\n", ""]] },
  { name: "the mark of a Nack behind an Ack is not in the record", by: ["two answers", 1, 0], file: K, from: "(m.g ? 16 : 0)", to: "0", also: [["    if (m.g) w.num(1);\n", ""]] },
  { name: "the mark of a late Ack is not in the record", by: ["given up", 1, 0], file: K, from: "(m.l ? 32 : 0)", to: "0", also: [["    if (m.l) w.num(1);\n", ""]] },
  // the order of the entries, by the rank of an ordered value
  { name: "an ordered value is sorted by its own text", by: ["ordered", 1, 0], file: K, from: "const y = c === 126 /* ~ */ ? ord(x) : x;", to: "const y = x;" },
  { name: "an ordered value is sorted by its own text, without time", by: ["ordered, no time", 1, 0], file: K, from: "const y = c === 126 /* ~ */ ? ord(x) : x;", to: "const y = x;" },
  // two values that the memo alone holds
  { name: "the values present are always in the order of their names", by: ["memo, a set", 1, 0], file: K, from: "host || (timed && n > 1", to: "host || (timed && n < 1" },
  { name: "a replay that takes another successor is not tried in the stored order", by: ["memo", 1, 0], file: K, from: "if (!(e instanceof ReplayMiss) || !sem.pure.size) throw e;", to: "throw e;" },
  { name: "the replay keeps the memo in the order of its calls", by: ["memo closed", 1, OPTIONS.length], file: K, from: "...(memoAsStored && n.px ?", to: "...(!memoAsStored && n.px ?" },
  { name: "the replay by pairs keeps the memo in the order of the run's calls", by: ["tied", 1, OPTIONS.length], file: K, from: "    if (!memoAsStored) return { ...s, v", to: "    if (s) return { ...s, v" },
  { name: "the replay by pairs keeps the memo in the order of the run's calls, with time", by: ["tied, with time", 1, OPTIONS.length], file: K, from: "    if (!memoAsStored) return { ...s, v", to: "    if (s) return { ...s, v" },
  // the order of two entries whose texts differ by the numbers of their clocks alone
  ...["instant", "timer"].flatMap((of): Seen[] => { const by: Found = [`tied, with a${of === "timer" ? "" : "n"} ${of}`, 1, OPTIONS.length]; return [
    { name: `the replay sorts the entries by the run's own clocks: ${of}`, by, file: K, from: "(timed ? formOf(n, x.zone!, x.atoms).state : stands(n));", to: "stands(n);" },
    { name: `the replay sorts the memo by the names of the entries as the run has them: ${of}`, by, file: K, from: "    canonical(form, colls, owidth, order);", to: "    canonical(form, colls, owidth, order);\n    if (n.px) { const o: ListOrder = { entries: {}, memo: [] }; canonical(stands(n), colls, owidth, o); order.memo = o.memo; }" },
  ]; }),
  { name: "the replay sorts the entries a second time", by: ["tied, with ten clocks", 1, OPTIONS.length], file: K, from: "      const from = mate, to = find(", to: "      if (timed && memoAsStored) mate = asStored(mate, normalize(mate, zone!, slots, K, true).state, true);\n      const from = mate, to = find(" },
  // the state that the replay goes on from after a skip, as it is and without the check of its places
  { name: "the replay goes on from a skip with the memo in the order of the calls", by: ["answers after a skip", 1, OPTIONS.length + 1], file: K, from: "cur = memoAsStored ? asStored(", to: "cur = memoAsStored && \"n\" in x ? asStored(" },
  { name: "the replay goes on from a skip with the memo in the order of the calls, and nothing compares it", by: ["answers after a skip", 1, OPTIONS.length + 1], file: K, from: "cur = memoAsStored ? asStored(", to: "cur = memoAsStored && \"n\" in x ? asStored(",
    also: [["if (selfCheck && !inPlaces(", "if (selfCheck && !id && !inPlaces("]] },
  // the look-up of a state by its record and zone
  { name: "a state already stored is looked for among all the zones of its record", by: ["many zones", 1, 0, "zones compared"], file: K, from: "let at = same.length > ZoneTable.FEW ? exact.find(k.d, k.zone) : -1;", to: "let at = -1;" },
  { name: "the table of zones loses its states when it grows", by: ["many zones", 1, 0, "zones compared"], file: D, from: "if (ids[i] !== 0) this.put(", to: "if (ids[i] < 0) this.put(" },
  { name: "the table of zones finds a state by its hash alone", by: ["many zones", 1, 0, "constant hash"], file: D, from: "      if (k >= 0) return id;", to: "      return id;" },
  { name: "the table of zones does not compare the record", by: ["many zones", 1, 0, "constant hash"], file: D, from: "this.disc[id] === d && o.length", to: "o.length" },
  // a host's own component with time
  { name: "a host's state is any state in the replay", by: ["memo", 1, 0, "host"], file: K, from: "    const same = store.equals(r);", to: "    const same = host && timed ? true : store.equals(r);", also: [["if (selfCheck && same !== ((host", "if (selfCheck && !(host && timed) && same !== ((host"]] },
  { name: "a host's component is accelerated where its discrete part changes", by: ["periodic", 4, 3, "host"], file: K, from: "if (!c || disc[id] !== k.d) return [k];", to: "if (!c || (!host && disc[id] !== k.d)) return [k];" },
  // the look-ups of a search of more than the small budget, and what asks for a choice
  { name: "a record past the first ones is found by its hash alone", by: ["forgotten", 1, 0, "constant hash"], file: "check/encode.ts", from: "=== h && this.equals(id, b, a, e)", to: "=== h && (id > 60 || this.equals(id, b, a, e))" },
  { name: "what asks for a choice writes a stack trace", by: ["", 0, 0, "signals"], file: "check/impl.ts", from: "export class Asked { constructor(readonly message: string) {} }", to: "export class Asked extends Error {}" },
];
if (FIND) {
  const text = args[args.indexOf("--find") + 1] ?? "";
  await eachMutant(MUTATIONS.filter((m) => m.name.includes(text)), async (m, _mutated, load) => {
    const c = await checkerOf(load), way = (m as Seen).by[3];
    for (let seed = 1; seed <= COUNT; seed++) for (const name of Object.keys(all)) for (const how of [0, 3, 4]) {
      if (seed > 1 && name in DIRECTED) continue;
      const by: Found = way ? [name, seed, how, way] : [name, seed, how], why = wrong(c, by);
      if (why) { console.log(`FOUND ${JSON.stringify(by)} ${m.name}: ${why}`); return; }
    }
    console.log(`NOT FOUND ${m.name}`);
  }, true);
} else {
  for (const m of MUTATIONS) line(wrong(sources, m.by) === "", `the sources as they are, on ${m.by.join(" ")}`);
  await eachMutant(MUTATIONS, async (m, _mutated, load) => {
    const why = wrong(await checkerOf(load), (m as Seen).by);
    line(!!why, `mutation "${m.name}": not caught`);
    if (why) console.log(`  ok   mutation "${m.name}": ${why}`);
  }, true);
}
console.log(failed ? `${failed} FAILED, ${passed} passed` : `all ${passed} checks passed`);
process.exitCode = failed ? 1 : 0;
