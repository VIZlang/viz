// Time that stands still (`warning.time_stands_still`; src/check/standing.ts): with a lag of 0, timers that are due again at the instant where they
// fire can fire for ever there, and what would come later in such a run is not in the search. The proof: docs/design/at14-proof.md, 5.1.
//   1. programs written for it, with the names that the warning has, and programs that are near to one and have none;
//   2. random programs, each against a search of its own over concrete instants: the warning comes for each program with a state from which timers alone can fire
//      for ever at one instant, and for no other. Each state from which time never passes, whatever happens, is among them or leads to one;
//      and a program without the warning costs next to nothing: what is looked at after the search is counted;
//   3. the runtime, whose clock goes on: the property that was proved fails there;
//   4. mutations.
//   npx tsx test/standing.ts [--count N] [--from SEED]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { check } from "../src/check/oracle.js";
import { DslComponent } from "../src/check/impl.js";
import { explore } from "../src/check/explore.js";
import { rounds } from "../src/check/standing.js";
import { handlesOf, renameHandles, timeSlots } from "../src/check/timed.js";
import { parse } from "../src/lang/parser.js";
import { buildModel, type Value } from "../src/lang/typecheck.js";
import { Runtime } from "../src/runtime/index.js";
import { type Action, Semantics, type State, entryTimersOf } from "../src/run/step.js";
import { load, loadGenerated } from "../../../test/conformance/harness.js";
import { corpus } from "./broker-corpus.js";
import { rng } from "./differential/generate-timed.js";
import { eachMutant, type Mutation } from "./mutant.js";

let failures = 0, passes = 0;
const line = (ok: boolean, msg: string) => { if (ok) passes++; else failures++; console.log(`${ok ? "  ok  " : "  FAIL"} ${msg}`); };
const t0 = Date.now(), opt = (name: string, or: number) => { const i = process.argv.indexOf(name); return i < 0 ? or : Number(process.argv[i + 1]); };
const COUNT = opt("--count", 400), FROM = opt("--from", 1), CODE = "warning.time_stands_still";
type R = { result: string; kind?: string; property?: string; code?: string; warnings?: string[]; warning_codes?: { code: string; values: { timers?: string[] } }[]; errors?: { message: string }[] };
const run = (chk: typeof check, svc: string, comp: string, opts = {}): R => {
  const r = chk(svc, comp, opts) as R;
  if (r.result === "error") throw new Error(`a program of this test is refused: ${r.errors?.map((e) => e.message).join("; ")}\n${svc}\n${comp}`);
  return r;
};
const timersOf = (r: R): string[] | null => r.warning_codes?.find((w) => w.code === CODE)?.values.timers ?? null;

// ---------------------------------------------------------------- programs written for it
const svc = (o: { lag?: string; decl?: string; ports?: string; go?: string; items?: string } = {}) => `${o.decl ?? ""}contract C { message Go${o.go ?? ""}  message Ok  queue 1  protocol { initial I  I ? Go -> I  I ! Ok -> I } }
service S { provides cli: C  ${o.ports ?? ""}time { timer lag ${o.lag ?? "0ms"} }  external ok(): bool  ${o.items ?? "property p: never cli!Ok"} }`;
/** `t` starts at the first Go, and `u`, which answers, 5 ms after it */
const comp = (onT: string, o: { vars?: string; go?: string; start?: string; more?: string } = {}) => `component X for S { ${o.vars ?? ""}var went: bool  timer t  timer u
  on cli?Go${o.go ?? ""} { if not went { went = true  ${o.start ?? "start t at now"}  start u after 5ms } }  on t { ${onT} }  on u { send cli!Ok }  ${o.more ?? ""} }`;
const DAY = "type Day = date 1h in @2027-01-05T00:00 .. @2027-01-05T02:00 zone +00:00\n", KEYS = "type K = opaque\n", ASK = "contract R { key exchange  message Ask  message Late  queue 1  protocol { initial I  I ? Ask -> W  W after 0ms ! Late -> E } }\n";
const AGAIN = "start t at now", INSTANTS = { vars: "var x: time  var y: time  ", go: "(a, b)", start: "x = a  y = b  start t at now" };
const USED = (or: string): string => `if y != none { if now < y { x = y  y = now  start t at now }${or} }`;
const PROGRAMS: [what: string, service: string, component: string, want: string[] | null, result?: string][] = [
  ["a timer that starts itself now", svc(), comp(AGAIN), ["t"]],
  ["the same after 0 ms", svc(), comp("start t after 0ms"), ["t"]],
  ["the same at an instant that is past", svc(), comp("start t at x", { vars: "var x: time  ", start: "x = now  start t at x" }), ["t"]],
  ["the same at an instant that comes", svc({ go: "(at: time[1ms..3ms])" }), comp("start t at x", { vars: "var x: time  ", go: "(at)", start: "x = at  start t at x" }), ["t"]],
  ["two timers that start each other", svc(), comp("start w at now", { more: "on w { start t at now }" }).replace("timer u\n", "timer u  timer w\n"), ["t", "w"]],
  ["once a second message came, before it is due or then", svc({ go: "(at: time[0ms..3ms])" }), "component X for S { var went: bool  var two: bool  timer t  on cli?Go(at) { if went { two = true } else { went = true  start t at at } }  on t { if two { start t at now } } }", ["t"]],
  ["a timer that starts the one that goes on", svc(), comp(AGAIN, { start: "start w at now", more: "on w { start t at now }" }).replace("timer u\n", "timer u  timer w\n"), ["t"]],
  ["twice round to the same state", svc(), comp(`odd = not odd  ${AGAIN}`, { vars: "var odd: bool  " }), ["t"]],
  // `w` starts nothing, and `t` goes on only after it: both fire for ever
  ["a timer that waits for one that it starts", svc(), comp(`if odd { odd = false  ${AGAIN}  start w at now }`, { vars: "var odd: bool = true  ", more: "on w { odd = true }" }).replace("timer u\n", "timer u  timer w\n"), ["t", "w"], "violation"],
  ["in a loop over the entries of a map", svc({ decl: KEYS, go: "(k: K)" }), "component X for S { var m: map K -> { t: timer } max 1  var went: bool  timer u  on cli?Go(k) { if not went { went = true  m[k] = { }  start m[k].t at now  start u after 5ms } }  on m[k].t { for j in m { start m[j].t at now } }  on u { send cli!Ok } }", ["m.t"]],
  ["a timer, and a contract timeout of 0 ms", svc({ decl: ASK, ports: "requires risk: R  " }), comp("send risk!Ask", { more: "on risk?Late { start t at now }" }), ["t", "risk?Late"]],
  ["in one branch", svc(), comp(`if went { ${AGAIN} } else { cancel u }`), ["t"]],
  ["in the other branch", svc(), comp(`if not went { cancel u } else { ${AGAIN} }`), ["t"]],
  ["a timer of the entries of a map", svc({ decl: KEYS, go: "(k: K)" }), "component X for S { var m: map K -> { t: timer } max 1  var went: bool  timer u  on cli?Go(k) { if not went { went = true  m[k] = { }  start m[k].t at now  start u after 5ms } }  on m[k].t { start m[k].t at now }  on u { send cli!Ok } }", ["m.t"]],
  ["a timer at a date that is not to come", svc({ decl: DAY }), comp("start t at d", { vars: "var d: Day  ", start: "d = now(Day)  start t at d" }), ["t"]],
  ["a contract timeout of 0 ms, whose handler asks again", svc({ decl: ASK, ports: "requires risk: R  " }), comp("send risk!Ask", { more: "on risk?Late { send risk!Ask }" }), ["risk?Late"]],
  ["as long as an external says no", svc(), comp(`if not ok() { ${AGAIN} }`), ["t"], "violation"],
  ["the same, and the other timer stops with the answer", svc(), comp(`if not ok() { ${AGAIN} } else { cancel u }`), ["t"]],
  ["beside a port with a broker", svc({ decl: "type J = opaque\ncontract W { key j: J  message Do  message Ack  queue 1  protocol { initial I  I ? Do -> B  B ! Ack -> I } }\n", ports: "provides jobs: W max 1  faults { redeliver on jobs }  " }), comp(AGAIN, { more: "on jobs[j]?Do { send jobs[j]!Ack }" }), ["t"]],
  ["an unreachable goal", svc({ items: "goal g: reach cli!Ok" }), comp(AGAIN), ["t"], "violation"],
  ["a lag of 1 ms", svc({ lag: "1ms" }), comp(AGAIN), null, "violation"],
  ["after 1 ms", svc(), comp("start t after 1ms"), null, "violation"],
  ["at now + 1 ms", svc(), comp("start t at now + 1ms"), null, "violation"],
  ["three times at most", svc(), comp(`if n < 3 { n = n + 1  ${AGAIN} }`, { vars: "var n: int[0..3] = 0  " }), null, "violation"],
  ["until an instant comes, and it fires there", svc(), comp("if now < x { start t at x }", { vars: "var x: time  ", start: "x = now + 2ms  start t at now" }), null, "violation"],
  ["a timer that nothing starts", svc(), comp(AGAIN, { start: "" }), null, "violation"],
  ["one timer starts the other, which starts none", svc(), comp("start u at now"), null, "violation"],
  // the state after it is the state before, with fewer instants: no run fires there a second time
  ["an instant to come that is used up", svc({ go: "(a: time[0ms..3ms], b: time[0ms..3ms])" }), comp(USED(""), INSTANTS), null, "violation"],
  ["the same, and 1 ms later again", svc({ go: "(a: time[0ms..3ms], b: time[0ms..3ms])" }), comp(USED(" else { start t after 1ms }"), INSTANTS).replace("  start u after 5ms", ""), null],
  ["the same, and then a timer that goes on", svc({ go: "(a: time[0ms..3ms], b: time[0ms..3ms])" }), comp(USED(" else { start w at now }"), { ...INSTANTS, more: "on w { start w at now }" }).replace("timer u\n", "timer u  timer w\n"), ["w"]],
  ["the end of a range of dates, before the answer is due", svc({ decl: DAY }), comp("if now(Day) < d { start t at d }", { vars: "var d: Day  ", start: "d = @2027-01-05T01:00  start t at d" }).replace("after 5ms", "after 5h"), null],
];
const textOf = (due: string[]): string => {
  const n = due.map((x) => (x.includes("?") ? `the contract timeout '${x}'` : `timer '${x}'`));
  const outs = due.filter((x) => x.includes("?")).length, one = due.length === 1;
  const ways = outs && outs < due.length ? "start a timer at a later instant, or give a timeout a longer time" : outs ? `or give ${one ? "the timeout" : "one of the timeouts"} a longer time` : `or start ${one ? "the timer" : "one of the timers"} at a later instant`;
  return `from some instant on, ${n.length > 1 ? `${n.join(" and ")} can fire one after the other for ever at one instant` : `${n[0]} can fire again and again at one instant, each time due at once`}, with a lag of 0: while it goes on so, no time passes, and what would come later in such a run is not checked. Set 'timer lag' to 1ms or more, ${ways}`;
};
const programsWrong = (chk: typeof check): string | null => {
  for (const [what, s, c, want, result = "proved"] of PROGRAMS) for (const opts of [{}, { accelerate: true }, { brokers: "native" }]) {
    const r = run(chk, s, c, opts), got = timersOf(r), goal = r.result === "violation" && r.kind !== "unreachable_goal";
    if (r.result !== result) return `${what}: ${JSON.stringify(r).slice(0, 300)}`;
    // (a search that ends at a violation has not looked)
    if (JSON.stringify(got) !== JSON.stringify(goal ? null : want)) return `${what}: ${JSON.stringify(got)}`;
    if (got && !r.warnings!.includes(textOf(got))) return `${what}: ${r.warnings!.join(" | ")}`;
    // without the property, the search ends in every program
    const all = timersOf(run(chk, s.replace(/property p: never cli!Ok|goal g: reach cli!Ok/, ""), c, opts));
    if (JSON.stringify(all) !== JSON.stringify(want)) return `${what}, with no property: ${JSON.stringify(all)}`;
  }
  return null;
};
/** Programs with no such run, whose timers lead back to a discrete state beside another that is due: what the search found is enough, and nothing is looked at after it. And
 *  the timers that can go on for ever by the text (`rounds`) */
const TRIES = (x: string, later: string): string => `on ${x} { if n${x} < 2 { n${x} = n${x} + 1  start ${x} at now } else { n${x} = 0  start ${x} after ${later} } }`;
const QUIET: [what: string, service: string, component: string, names: string[] | null][] = [
  ["a periodic timer beside one that tries again three times", svc(), `component X for S { var nt: int[0..2] = 0  timer t  timer hb\n on cli?Go { start t at now  start hb at now }  ${TRIES("t", "3ms")}  on hb { start hb after 1ms } }`, ["t"]],
  ["two that try again three times, and then wait", svc({ go: "(at: time[0ms..3ms])" }), `component X for S { var nt: int[0..2] = 0  var nu: int[0..2] = 0  timer t  timer u\n on cli?Go(at) { start t at now  start u at at }  ${TRIES("t", "3ms")}  ${TRIES("u", "2ms")} }`, ["t", "u"]],
  // (one stored state has `u` due and `u` with 2 ms to wait, so its firings lead back there with `t` due)
  ["the same, where a message starts the first while the other waits", svc(), `component X for S { var went: bool  var nt: int[0..2] = 0  var nu: int[0..2] = 0  timer t  timer u\n on cli?Go { if went { start t at now } else { went = true  start u after 2ms } }  ${TRIES("t", "3ms")}  ${TRIES("u", "2ms")} }`, ["t", "u"]],
  ["periodic timers alone", svc(), "component X for S { timer t  timer u\n on cli?Go { start t at now  start u at now }  on t { start t after 2ms }  on u { start u after 3ms } }", null],
];
const quietWrong = (chk: typeof check, by: typeof rounds): string | null => {
  for (const [what, s, c, names] of QUIET) for (const opts of [{}, { accelerate: true }]) {
    const stats: { still?: number } = {}, r = run(chk, s, c, { ...opts, stats }), m = buildModel(parse(s, "service"), parse(c, "component")), got = by(m.service, m.component!)?.names ?? null;
    if (r.result !== "proved" || timersOf(r) || stats.still) return `${what}: ${stats.still ?? 0} places looked at, ${r.result}, ${JSON.stringify(timersOf(r))}`;
    if (JSON.stringify(got) !== JSON.stringify(names)) return `${what}: by the text, ${JSON.stringify(got)}`;
  }
  return null;
};
/** a host's own component, whose text says that `t` starts nothing, and which starts it at once */
const hostWrong = (own: typeof explore): string | null => {
  const m = buildModel(parse(svc(), "service"), parse(comp(""), "component"));
  class Own extends DslComponent {
    override run(...a: Parameters<DslComponent["run"]>): ReturnType<DslComponent["run"]> { const r = super.run(...a); return a[1] === "t" ? { ...r, timers: [...(r.timers ?? []), { timer: "t", at: { base: "now", off: 0 } }] } : r; }
  }
  const r = own(m.service, new Own(m.component!, m.service)) as unknown as R;
  return r.result === "proved" && timersOf(r)?.join() === "t" ? null : `${r.result}, ${JSON.stringify(timersOf(r))}`;
};
console.log("[programs written for it]");
{ const bad = programsWrong(check); line(bad === null, `${PROGRAMS.length} programs, each with --accelerate and with --brokers native too: ${bad ?? `${PROGRAMS.filter((p) => p[3]).length} with the warning, and its timers`}`); }

{
  const bad = quietWrong(check, rounds), host = hostWrong(explore);
  line(bad === null, `${QUIET.length} programs in which timers lead back to a state and none goes on for ever: no warning, and nothing is looked at after the search${bad ? `: ${bad}` : ""}`);
  line(host === null, `a host's own component that starts a timer at once, which its text does not say: the warning${host ? `: ${host}` : ""}`);
  // another run goes past that instant, and the text does not deny it
  const r = run(check, svc({ items: "goal later: reach cli!Ok  property p: at_most 1 cli!Ok" }), comp(`if not ok() { ${AGAIN} }`)) as R & { goals?: string[] }, text = r.warnings?.[0] ?? "";
  line(r.result === "proved" && r.goals?.join() === "later" && timersOf(r)?.join() === "t" && text.includes("what would come later in such a run is not checked") && !text.includes("nothing"), `a goal that is reached 5 ms later, beside the warning: ${text}`);
}

// ---------------------------------------------------------------- random programs, against a search over concrete instants
/** Programs of two timers, an instant, a number and an external, with a lag of 0 in most. Nothing of them breaks a rule, so each search ends */
function random(seed: number): [string, string] {
  const rnd = rng(seed * 11 + 5), one = <T>(xs: T[]): T => xs[Math.floor(rnd() * xs.length)];
  const field = rnd() < 0.4, lag = rnd() < 0.85 ? 0 : 1;
  const act = (): string => one([() => `start ${one(["t", "u"])} at now`, () => `start ${one(["t", "u"])} at now`, () => `if x != none { start ${one(["t", "u"])} at x }`, () => `start ${one(["t", "u"])} after ${one([0, 1, 1, 2])}ms`,
    () => `cancel ${one(["t", "u"])}`, () => one(["x = now", "x = now + 1ms", "x = now - 1ms", "x = now + 2ms"]), () => "if n < 2 { n = n + 1 } else { n = 0 }"])();
  const body = (k: number): string => Array.from({ length: k }, () => {
    const a = act(), g = rnd();
    return g < 0.4 ? a : g < 0.55 ? `if ok() { ${a} }${rnd() < 0.5 ? ` else { ${act()} }` : ""}` : g < 0.7 ? `if n ${one(["<", "=="])} ${one([1, 2])} { n = ${one([0, 1, 2])}  ${a} }` : `if x != none { if now ${one(["<", ">=", "==", ">"])} x${one(["", "", " + 1ms"])} { ${a} } }`;
  }).join("  ");
  return [`contract C { message Go${field ? `(at: time[${one([0, 1])}ms..${one([1, 2])}ms])` : ""}  message Stop  queue 1  protocol { initial I  I ? Go -> I  I ? Stop -> I } }
service S { provides cli: C  time { timer lag ${lag}ms }  external ok(): bool }`,
  `component X for S { var x: time  var n: int[0..2] = 0  timer t  timer u
  on cli?Go${field ? "(at)" : ""} { ${field && rnd() < 0.7 ? "x = at  " : ""}${body(one([1, 2]))} }  on cli?Stop { ${rnd() < 0.5 ? body(1) : one(["cancel t", "cancel u", "cancel t  cancel u"])} }
  on t { ${body(one([1, 1, 2]))} }  on u { ${body(one([0, 1, 1]))} } }`];
}
/** The states that the program reaches at instants on a grid of `SCALE` for each ms, each with its instants counted from now: `loop`, whether timers alone can fire for ever in one of them, and `stuck`, whether there is one
 *  from which time never passes. A program has three instants at most, and compares each with now, so a grid of four has every order of them and of the whole ms */
const SCALE = 4, OLD = 4 * SCALE;
function concrete(s: string, c: string): { loop: boolean; stuck: boolean; states: number } {
  const m = buildModel(parse(s, "service"), parse(c, "component")), dsl = new DslComponent(m.component!, m.service);
  const sem = new Semantics(m.service, dsl, { timers: m.component!.timers, entryTimers: entryTimersOf(dsl.variables()), scale: SCALE }), slots = timeSlots(dsl.variables());
  const field = [...m.service.ports[0].contract.messages.get("Go")!.fields].map((f) => f.type as { lo: number; hi: number })[0];
  const offsets = field ? Array.from({ length: (field.hi - field.lo) * SCALE + 1 }, (_x, k) => [field.lo + k / SCALE]) : [undefined];
  const start = sem.initial();
  if (start.k !== "ok") throw new Error("no initial state");
  const states: State[] = [], ids = new Map<string, number>();
  // (an instant long past is as good as one a little later: every comparison of the programs says the same of both)
  const idOf = (n: State): number => {
    const r = renameHandles(n, slots, new Map(handlesOf(n, slots).map((h) => [h, Math.max(h - n.now!, -OLD)])));
    r.now = 0;
    const key = JSON.stringify(r);
    let id = ids.get(key);
    if (id === undefined) { ids.set(key, (id = states.length)); states.push(r); }
    return id;
  };
  const after = (n: State, a: Action): number[] => {
    const out: number[] = [], stack: boolean[][] = [[]];
    while (stack.length) {
      const ext = stack.pop()!, r = sem.step(n, a, ext, { fork: true });
      if (r.k === "need_external") stack.push([...ext, true], [...ext, false]);
      else if (r.k === "ok") out.push(idOf(r.state));
      else if (r.k !== "disabled") throw new Error(`a program of this test fails: ${JSON.stringify(r).slice(0, 200)}`);
    }
    return out;
  };
  /** of each state: what the timers that hold time there (at their deadline plus the lag) lead to, what all else does, and the state one tick later */
  const byTimers: number[][] = [], byOthers: number[][] = [], later: (number | null)[] = [];
  idOf(start.state);
  for (let i = 0; i < states.length; i++) {
    const n = states[i], timers: number[] = [], others: number[] = [], holding = sem.invariants(n).filter((x) => -x.h >= x.b * SCALE).map((x) => x.gen);
    for (const a of sem.enabled(n, () => [])) {
      if (a.type === "timer" && holding.includes(a.timer)) timers.push(...after(n, a));
      else if (a.type === "deliver" && n.ci[0][0].m === "Go") for (const times of offsets) others.push(...after(n, { ...a, ...(times ? { times } : {}) } as Action));
      else others.push(...after(n, a));
    }
    for (const msg of ["Go", "Stop"]) if (!n.ci[0].length) others.push(...after(n, { type: "env_send", port: "cli", msg, values: msg === "Go" && field ? [null] : [] }));
    byTimers.push(timers); byOthers.push(others);
    later.push(holding.length ? null : after(n, { type: "advance", ms: 1 / SCALE } as never)[0]);
    if (states.length > 60_000) throw new Error("too many states");
  }
  // for ever: what is left when the states from which those firings end are taken away, one after the other; stuck: what is left without those that lead to one where time passes
  const all = states.map((_x, i) => i), forever = new Set(all);
  for (let more = true; more;) { more = false; for (const i of forever) if (!byTimers[i].some((j) => forever.has(j))) { forever.delete(i); more = true; } }
  const still = new Set(all.filter((i) => later[i] === null));
  for (let more = true; more;) { more = false; for (const i of still) if ([...byTimers[i], ...byOthers[i]].some((j) => !still.has(j))) { still.delete(i); more = true; } }
  if ([...still].length && !forever.size) throw new Error("time never passes from a state, and no timers fire for ever");
  return { loop: forever.size > 0, stuck: still.size > 0, states: states.length };
}
/** what the checker says of a program, and whether it can have said so by its text alone */
const said = (s: string, c: string, chk = check): { due: string[] | null; may: boolean; same: boolean } => {
  const m = buildModel(parse(s, "service"), parse(c, "component")), due = timersOf(run(chk, s, c)), quick = timersOf(run(chk, s, c, { accelerate: true }));
  return { due, may: rounds(m.service, m.component!) !== null, same: (due === null) === (quick === null) };
};
console.log("[random programs, against a search over concrete instants]");
/** the first programs of each kind, for the mutations */
const some: [string, string, loop: boolean][] = [];
{
  let loops = 0, stuck = 0, may = 0, states = 0;
  const bad: string[] = [];
  for (let seed = FROM; seed < FROM + COUNT; seed++) {
    const [s, c] = random(seed), own = concrete(s, c), got = said(s, c);
    states += own.states;
    if (own.loop) loops++;
    if (some.filter((x) => x[2] === own.loop).length < 25 && (own.loop || got.may || s.includes("lag 1ms"))) some.push([s, c, own.loop]);
    if (own.stuck) stuck++;
    if (got.may) may++;
    if ((got.due !== null) !== own.loop || (own.loop && !got.may) || !got.same) bad.push(`seed ${seed}: ${JSON.stringify(got)}, and the instants say ${JSON.stringify(own)}\n${s}\n${c}`);
  }
  line(!bad.length, `${COUNT} programs, each with --accelerate too, and ${states} states at their instants: ${loops} have the warning, and timers that can fire for ever at one instant; in ${stuck} of those time never passes from some state, whatever happens${bad.length ? `: ${bad.length} differ\n${bad.slice(0, 2).join("\n")}` : ""}`);
  line(COUNT < 200 || (stuck > 10 && loops > stuck + 10 && may > loops + 10 && may < COUNT - 10), `the programs have each case: ${may} may stand still by their text`);
}

// ---------------------------------------------------------------- in the runtime, and the rest of the results
console.log("[in the runtime, and the other programs]");
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-standing-"));
  try {
    // 5 ms pass on the clock of a host while `t` starts itself again, and `u` answers
    const [, s, c] = PROGRAMS[0], g = (await loadGenerated(load(s, c), tmp, "again")) as ConstructorParameters<typeof Runtime>[0];
    const due = new Map<string, number>(), told: string[] = [];
    let now = 0;
    const rt = new Runtime(g, { clock: () => now, externals: { ok: () => true }, output: () => {}, schedule: (x: { timer?: string; generation: number }) => { if (x.timer) due.set(x.timer, x.generation); }, onViolation: (_e: string, v: { property?: string }) => { told.push(`${v.property} at ${now} ms`); } } as never);
    rt.receive("e", "cli", "Go", []);
    for (; now < 5; now++) rt.fire("e", "t", due.get("t")!);
    try { rt.fire("e", "u", due.get("u")!); } catch { /* told */ }
    const r = run(check, s, c);
    line(r.result === "proved" && told.join() === "p at 5 ms", `'never cli!Ok' is proved, and a clock that goes on breaks it: ${told.join(", ") || "nothing"}`);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  const all = corpus(), timed = all.filter((p) => p.service.time), had = timed.filter((p) => timersOf(run(check, p.svc, p.comp)));
  line(timed.length > 20 && !had.length, `none of the ${timed.length} programs with time of the examples and of the conformance and exactness cases has the warning, and ${timed.filter((p) => rounds(p.service, p.component)).length} may have it by their text${had.length ? `: ${had.map((p) => p.name).join(", ")}` : ""}`);
}

// ---------------------------------------------------------------- mutations
{
  // the look comes after the search: where it meets a number that is not exact, the result is the one without it
  const look = "expand(stored(p.d), p.zone, () => [],", guard = "if (e instanceof BeyondExact || e instanceof StepRuns) return null;";
  await eachMutant([{ name: "the look stops", file: "check/keyed.ts", from: look, to: `if (p) throw new BeyondExact();\n      ${look}` },
    { name: "the look stops, and nothing takes it", file: "check/keyed.ts", from: look, to: `if (p) throw new BeyondExact();\n      ${look}`, also: [[guard, ""]] }], (m, mutated) => {
    const plain = (r: R): string => { const { warnings: _w, warning_codes: _c, ...x } = r; return JSON.stringify(x); };
    const [, s, c] = PROGRAMS[0];
    let got: string;
    try { const r = run(mutated, s, c); got = plain(r) === plain(run(check, s, c)) && !timersOf(r) ? "the same result, and no warning" : "another result"; } catch { got = "no result"; }
    line(got === (m.also ? "no result" : "the same result, and no warning"), `${m.name}: ${got}`);
  });
}
{
  const T = "check/standing.ts" as const, Y = "check/keyed.ts" as const, E = "check/explore.ts" as const;
  const MUTATIONS: Mutation[] = [
    { name: "with any lag", file: T, from: "if (!service.time || service.time.lag > 0) return null;", to: "if (!service.time) return null;" },
    { name: "no timeout of 0 ms", file: T, from: "list.filter((x) => x.d === 0)", to: "list.filter((x) => x.d < 0)" },
    { name: "a message starts no timeout", file: T, from: "s.k === \"send\" ? outs.get(s.port)!", to: "s.k === \"send\" ? []" },
    { name: "after 0 ms is later", file: T, from: "e.k === \"dur\" && e.v > 0", to: "e.k === \"dur\" && e.v >= 0" },
    { name: "after 1 ms is now", file: T, from: "e.k === \"dur\" && e.v > 0", to: "e.k === \"dur\" && e.v > 9" },
    { name: "a timer starts itself only", file: T, from: "if (!seen.has(x)) from(x, seen.add(x));", to: "seen.add(x);" },
    { name: "each timer, where one goes on", file: T, from: "names = all.filter((t) => kept.has(t))", to: "names = kept.size ? all : []" },
    { name: "only those on the way round", file: T, from: ".flatMap((t) => [...from(t)])), names", to: "), names", also: [["starts: names.map((t) => [...new Set(known ? starts.get(t) ?? [] : all)].map((x) => names.indexOf(x)))", "starts: names.map((t) => [...new Set(known ? starts.get(t) ?? [] : all)].map((x) => names.indexOf(x)).filter((k) => k >= 0))"]] },
    { name: "nothing in the first branch", file: T, from: "[...of(s.then), ...of(s.else)]", to: "of(s.else)" },
    { name: "nothing in the other branch", file: T, from: "[...of(s.then), ...of(s.else)]", to: "of(s.then)" },
    { name: "nothing in a loop over entries", file: T, from: "s.k === \"for\" ? of(s.body)", to: "s.k === \"for\" ? []" },
    { name: "a host's component does what its text says", file: Y, from: "rounds(service, decl, !host)", to: "rounds(service, decl)" },
    { name: "the chain ends when another fires", file: T, from: "if (due.includes(next)) this.to", to: "if (!due.length) this.to" },
    { name: "each firing is one of the chain", file: T, from: "if (due.includes(next)) this.to[this.node(from, next)].push(b);", to: "if (due.includes(next)) { this.to[this.node(from, next)].push(b); this.marked.push([this.node(from, next), b]); }" },
    { name: "a loop has two states at least", file: T, from: "part[a] === part[b]).map", to: "part[a] === part[b] && this.of[a] !== this.of[b]).map" },
    { name: "a step between two parts is enough", file: T, from: "this.marked.filter(([a, b]) => part[a] === part[b])", to: "this.marked" },
    { name: "each deadline is due after a firing", file: Y, from: "after = due.includes(name) ? dueNow(x.n, x.zone!) : []", to: "after = due.includes(name) ? atOnce!.names.map((_x, k) => k) : []" },
    { name: "a place inside one on the way is that one", file: T, from: "p.zone.within(x.zone) && x.zone.within(p.zone)", to: "p.zone.within(x.zone)" },
    { name: "a place on the way is done", file: T, from: "if (!x.open) {", to: "if (x) {" },
    { name: "the timers that lead to the way too", file: T, from: "way.slice(way.findIndex((l) => l.at === x))", to: "way" },
    { name: "due only where it is due in the whole zone", file: Y, from: "z.allows(0, z.pos(h), le(0))", to: "z.allows(0, z.pos(h), le(0)) && !z.allows(z.pos(h), 0, le(-1))" },
    { name: "time passes between", file: Y, from: "    if (still) ze = z;\n    else if (timed) {", to: "    if (timed) {" },
    { name: "messages too", file: Y, from: "if (still && nameOf(a) < 0) continue;", to: "if (still && nameOf(a) < 0 && a.type === \"timer\") continue;", also: [["atOnce!.names[nameOf(x.a)], to", "atOnce!.names[nameOf(x.a)] ?? \"cli?Go\", to"]] },
    { name: "a loop of the graph is enough", file: Y, from: "try { return wayBack(", to: "if (ids.length) return [atOnce!.names[0]];\n    try { return wayBack(" },
    { name: "from every state of the graph", file: T, from: "on.has(part[n])", to: "part[n] >= 0" },
    { name: "the state is the one before", file: Y, from: "    if (known) return at;\n", to: "    if (known) return from;\n" },
    { name: "only with a proof", file: E, from: "if (due) warnings.push(", to: "if (due && r.result === \"proved\") warnings.push(" },
    { name: "a timer is named each time it fires", file: E, from: "const all = [...new Set(due)]", to: "const all = due" },
    { name: "a timeout is called a timer", file: E, from: "x.includes(\"?\") ? `the contract timeout", to: "x === \"\" ? `the contract timeout" },
    { name: "a timeout is told to start later", file: E, from: "ways = !outs ?", to: "ways = true ?" },
  ];
  console.log("[mutations]");
  await eachMutant(MUTATIONS, async (m, mutated, loaded) => {
    let why: string | null;
    const by = ((await loaded("check/standing.ts")) as { rounds: typeof rounds }).rounds, own = ((await loaded("check/explore.ts")) as { explore: typeof explore }).explore;
    try { why = programsWrong(mutated) ?? quietWrong(mutated, by) ?? hostWrong(own) ?? some.filter(([s, c, loop]) => (timersOf(run(mutated, s, c)) !== null) !== loop).map(([s, c]) => `${s}\n${c}`)[0] ?? null; } catch (e) { why = (e as Error).message; }
    line(why !== null, `mutation '${m.name}': ${why?.replace(/\s+/g, " ").slice(0, 160) ?? "NOT NOTICED"}`);
  });
}

console.log(`\n${passes} passed, ${failures} failed (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
process.exit(failures ? 1 : 0);
