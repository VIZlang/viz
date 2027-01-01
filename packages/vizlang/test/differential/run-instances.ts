// The theorem of docs/design/cutoff-proof.md on every form of the language: the verdict of `viz check`, which explores one
// instance, against the system of one, two and three instances that share all that can be shared (shared.ts). The programs are
// those of the other generators, written as `per` components (perOf), so a form is compared here as soon as one of them has it.
//
// A violation of the checker must be one of those of the first level where the system has any, or be found by a search that looks for it alone. A
// `proved` must be one of every number of instances. The states of N instances are about the N-th power of those of one: two
// and three are searched where that fits (FITS), and the run fails if too few programs of a family, or too few with a form, have two.
//
//   tsx packages/vizlang/test/differential/run-instances.ts [--count N] [--from SEED] [--family F] [--verbose]
//   tsx packages/vizlang/test/differential/run-instances.ts --broken     something more is shared: each must be found
import { check } from "../../src/check/oracle.js";
import { type Mutation, eachMutant } from "../mutant.js";
import { generateBroker } from "../broker-random.js";
import { generate } from "./generate.js";
import { generateClock } from "./generate-clock.js";
import { generateCollections } from "./generate-collections.js";
import { generateFrontend } from "./generate-frontend.js";
import { generateKeyed } from "./generate-keyed.js";
import { generateAsked, generateLines, generateStill } from "./generate-per.js";
import { generateTimed } from "./generate-timed.js";
import { generateTimedReorder } from "./generate-timed-reorder.js";
import { referenceTimed } from "./regions.js";
import { BROKEN, type Broken, type SharedResult, perOf, referenceShared } from "./shared.js";

const args = process.argv.slice(2), opt = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] ?? "" : undefined; };
const count = Number(opt("--count") ?? 40), from = Number(opt("--from") ?? 1), only = opt("--family"), verbose = args.includes("--verbose"), t0 = Date.now();
const refused = (why: string) => { console.log(`instances differential test FAILED: ${why}`); process.exit(1); };
if (!(Number.isSafeInteger(count) && count >= 1 && Number.isSafeInteger(from))) refused(`a run takes at least one program, from a whole seed: --count ${opt("--count") ?? count}, --from ${opt("--from") ?? from}`);

interface Prog { service: string; component: string }
const FAMILIES: Record<string, (seed: number) => Prog | null> = {
  plain: (s) => perOf(generate(s)),
  keyed: (s) => { const g = generateKeyed(s); return g.per ? g : perOf(g); },
  collections: (s) => perOf(generateCollections(s)),
  broker: (s) => { const g = generateBroker(s, { small: true }); return perOf({ service: g.svc, component: g.comp }); },
  timed: (s) => perOf(generateTimed(s)),
  reorder: (s) => perOf(generateTimedReorder(s)),
  clock: (s) => perOf(generateClock(s)),
  asked: generateAsked,
  lines: generateLines,
  still: generateStill,
  frontend: (s) => { const g = generateFrontend(s); return perOf(g) ?? (/ per \w+: /.test(g.component) ? g : null); },
};
// (a family that there is not would compare nothing, and pass)
if (only !== undefined && !Object.hasOwn(FAMILIES, only)) refused(`no family '${only}': there are ${Object.keys(FAMILIES).join(", ")}`);
const CHECKER = 30_000, REFERENCE = 20_000, FITS = [Infinity, 130, 24];
/** the forms, each of which enough programs compared with two instances must have */
const FORMS: [string, RegExp][] = [
  ["a timer", /^  timer |\btimer tm\b/m], ["a timer due again as it fires, with a lag of 0", /timer lag 0ms[^]*\n  on t \{[^\n]* start [tv] at now/], ["an instant in a message", /time\[/], ["a timed property", /within \d+ms|for \d+ms:/], ["a contract timeout", /after \d+ms !/], ["a clock of dates", /= date /], ["a timeline", /= timeline/],
  ["a timeline that moves back", /= timeline back/], ["a pure external", /external pure/], ["an external that is not pure", /external (?!pure)/], ["only if", /only if/], ["redeliver", /redeliver on/], ["dead_letter", /dead_letter \d/],
  ["dedup", /\bdedup\b/], ["loss", /loss 1/], ["dup", /dup 1/], ["reorder", /reorder 1/], ["order none", /order none/], ["a request clause", /  request /], ["a read", /^  read /m], ["a sender", /provides \w+: \w+ from/], ["key fresh", /key fresh/],
  ["key exchange", /key exchange/], ["a required port with max", /requires \w+: \w+ max/], ["new", /= new\b/], ["a map", /: map /], ["a set", /: set /], ["a goal", /  goal /], ["always", /: always /],
];
const tally = new Map<string, number>(), bump = (k: string) => tally.set(k, (tally.get(k) ?? 0) + 1);
let bad = 0;
const said = (r: { result: string; kind?: string; property?: string }) => (r.result === "violation" ? `${r.kind}${r.property ? `/${r.property}` : ""}` : r.result);

/** why the verdict of the checker is not that of `n` instances, or "", or null when the search of these is over its budget; and the states of that search */
function against(g: Prog, main: ReturnType<typeof check>, n: number, broken?: Broken): { why: string | null; states: number } {
  const o = { instances: n, maxStates: REFERENCE, ...(broken ? { broken } : {}) }, r: SharedResult = referenceShared(g.service, g.component, o);
  if (r.result === "error") return { why: `the system of ${n}: ${r.message}`, states: 0 };
  if (r.result === "inconclusive") return { why: null, states: r.states };
  const mine = said(main as { result: string }), theirs = said(r.result === "violation" ? { result: "violation", ...r.failures![0] } : r);
  if (main.result === "proved" ? r.result === "proved" : main.result === "violation" && main.kind === "unreachable_goal" ? r.result === "unreachable_goal"
    : r.result === "violation" && r.failures.some((f) => main.result === "violation" && f.kind === main.kind && f.property === main.property)) return { why: "", states: r.states };
  // a checker that found no violation: one of the system is against it, however little of the system was searched, and so is a goal reached that it has as unreachable
  const none = main.result === "proved" || (main.result === "violation" && main.kind === "unreachable_goal");
  if (none && (r.result === "violation" || r.result === "proved")) return { why: `viz check says ${mine}, the system of ${n} ${theirs}`, states: r.states };
  let bounded = r.bounded;
  // (the two searches may meet another violation first: the system looks for that of the checker alone)
  if (main.result === "violation" && r.result === "violation") {
    const alone: SharedResult = referenceShared(g.service, g.component, { ...o, maxStates: 3 * REFERENCE, target: { kind: main.kind, ...(main.property !== undefined ? { property: main.property } : {}) } });
    if (alone.result === "violation") return { why: "", states: r.states };
    if (alone.result === "inconclusive") return { why: null, states: r.states };
    bounded ||= "bounded" in alone && alone.bounded;
  }
  if (bounded) return { why: null, states: r.states };
  return { why: `viz check says ${mine}, the system of ${n} ${theirs}`, states: r.states };
}

// what a broken system shares besides, each with a program that shows it: two instances are then not as one, and one is
const LATE: Prog = {
  service: "type K = opaque\ncontract C { key k: K  message Req  message Ok  message Late  queue 1  protocol { initial I  I ? Req -> W  W ! Ok -> I  W ! Late -> I } }\nservice S { provides cli: C  time { timer lag 0ms }  property p: never cli!Late }\n",
  component: "component X for S per id: K { var t: time  on cli?Req { if t != none and now > t + 1ms { send cli!Late } else { t = now  send cli!Ok } } }\n",
};
const LAG: Prog = {
  service: "type K = opaque\ncontract C { key k: K  message Req  message Ok  message Late  queue 1  protocol { initial I  I ? Req -> W  W ! Ok -> I  W ! Late -> I } }\nservice S { provides cli: C  time { timer lag 1ms }  property p: never cli!Late }\n",
  component: "component X for S per id: K { var t: time  timer tm  on cli?Req { t = now  start tm after 1ms }  on tm { if now > t + 1ms { send cli!Late } else { send cli!Ok } } }\n",
};
// what comes only after the counter moved by 3: the search of the system holds the counter at a highest value before it finds that
const line = (end: string): Prog => ({
  service: `type K = opaque\ntype H = timeline\ncontract C { key k: K  message Set(x: H[0..0])  message Ask  message Ok  message Bad  queue 1  protocol { initial I  I ? Set -> I  I ? Ask -> W  W ! Ok -> I  W ! Bad -> I } }\nservice S { provides cli: C  ${end} }\n`,
  component: "component X for S per id: K { var a: H  on cli?Set(x) { a = x }  on cli?Ask { if a != none and now(H) >= a + 3 { send cli!Bad } else { send cli!Ok } } }\n",
});
const prog = (per: string, service: string, component: string): Prog => ({ service: `type K = opaque\ntype D = opaque\n${service}\n`, component: `component X for S per id: ${per} { ${component} }\n` });
const CLI = (fields = "") => `contract Cli { key k: K  message Go${fields}  message Done  queue 1  protocol { initial I  I ? Go -> W  W ! Done -> I } }\n`;
const JOBS = "contract Jobs { key m: K  message Job  message Ack  message Nack  queue 1  protocol { initial I  I ? Job -> W  W ! Ack -> E  W ! Nack -> I } }\n";
const SHOWN: Record<Broken, () => Prog> = {
  variables: () => FAMILIES.keyed!(19)!, max: () => FAMILIES.keyed!(9)!, queue: () => FAMILIES.keyed!(9)!, monitors: () => FAMILIES.keyed!(9)!, idle: () => LATE,
  // an instance says A or B, and then that one for good: none says both
  goals: () => prog("K", "contract C { key k: K  message Req(a: bool)  message A  message B  queue 1  protocol { initial I  I ? Req -> W  W ! A -> I  W ! B -> I } }\nservice S { provides cli: C  goal both: reach cli!A, cli!B }",
    "var as: bool  var bs: bool  on cli?Req(a) { if as or (a and not bs) { as = true  send cli!A } else { bs = true  send cli!B } }"),
  // the timer fires in an instance that nobody asked
  timers: () => prog("K", `${CLI()}service S { provides cli: Cli  time { timer lag 0ms } }`, "timer tm  on cli?Go { start tm after 1ms }  on tm { send cli!Done }"),
  // a record that one instance drops is gone for the other, which takes the second delivery of its message for a new message
  records: () => prog("K", `${JOBS}service S { provides jobs: Jobs dedup  property p: at_most 1 jobs?Job  faults { redeliver on jobs } }`, "on jobs?Job { send jobs!Nack }"),
  sessions: () => prog("K", `${CLI()}contract Pay { message Ask  message Is  queue 1  protocol { initial I  I ? Ask -> W  W ! Is -> I } }\nservice S { provides cli: Cli  requires pay: Pay }`, "on cli?Go { send pay!Ask }  on pay?Is { send cli!Done }"),
  conversations: () => prog("K", `${CLI("(d: D)")}contract Pay { key d: D  message Ask  message Is  queue 1  protocol { initial I  I ? Ask -> W  W ! Is -> E } }\nservice S { provides cli: Cli  requires pay: Pay max 1 }`, "on cli?Go(d) { send pay[d]!Ask }  on pay[d]?Is { send cli!Done }"),
  // the second instance to ask puts off the timeout of the first
  timeouts: () => prog("K", `${CLI("(d: D)")}contract Pay { key d: D  message Ask  message Late  queue 1  protocol { initial I  I ? Ask -> W  W after 2ms ! Late -> E } }\nservice S { provides cli: Cli  requires pay: Pay max 1  time { timer lag 0ms }  property soon: after cli?Go respond cli!Done within 2ms }`,
    "on cli?Go(d) { send pay[d]!Ask }  on pay[d]?Late { send cli!Done }"),
  // the broker gives up on a message that it sent once, since it sent another instance's too
  sends: () => prog("K", `${JOBS}contract Log { message Twice  queue 1  protocol { initial I  I ? Twice -> E } }\nservice S { provides jobs: Jobs  requires log: Log  property p: log!Twice precedes jobs~DeadLetter  faults { redeliver on jobs, dead_letter 2 on jobs } }`,
    "var n: int[0..2]  on jobs?Job { if n == 1 { n = 2  send log!Twice } else { if n == 0 { n = 1 } }  send jobs!Nack }"),
};
if (args.includes("--broken")) {
  for (const b of BROKEN) {
    const g = SHOWN[b](), main = check(g.service, g.component), whole = [1, 2].map((n) => against(g, main, n).why), one = against(g, main, 1, b).why, two = against(g, main, 2, b).why;
    const ok = whole.every((w) => w === "") && one === "" && !!two;
    if (!ok) bad++;
    console.log(`  ${ok ? "ok  " : "FAIL"} two instances that share ${b === "idle" ? "time, which one with nothing due holds back" : b}: ${two || "NOT FOUND"}${ok ? "" : ` (${JSON.stringify([whole, one])})`}`);
  }
  // a checker whose time does not pass the deadline of a timer, whatever the lag: it proves what no number of instances has. And one whose counters never move forward: it misses a violation
  // and a goal, and the search of the system that has them is bounded. (Two instances that reach the goal are over the budget)
  const missed: [Prog, number[]][][] = [[[LAG, [1, 2]]], [[line("property p: never cli!Bad"), [1, 2]], [line("goal g: reach cli!Bad"), [1]]]];
  const CHECKERS: Mutation[] = [
    { name: "the checker gives a timer no lag", file: "run/step.ts", from: "out.push({ h, b: this.lag, what: `timer '${this.timers[k]}'`", to: "out.push({ h, b: 0, what: `timer '${this.timers[k]}'`" },
    { name: "the checker's counters do not move forward", file: "check/lines.ts", from: "forward() { this.zone.up(); this.log.push({ k: \"forward\" }); }", to: "forward() { }" },
  ];
  await eachMutant(CHECKERS, (m, mutated) => {
    for (const [g, ns] of missed[CHECKERS.indexOf(m)]) {
      const [was, now] = [check, mutated].map((run) => { const main = run(g.service, g.component); return ns.map((n) => against(g, main, n).why); });
      const ok = was!.every((w) => w === "") && now!.every((w) => !!w);
      if (!ok) bad++;
      console.log(`  ${ok ? "ok  " : "FAIL"} ${m.name}: ${now!.at(-1) || "NOT FOUND"}`);
    }
  });
  // a violation that was found is told, also where the budget ends in its level: the search adds no state after it, so the least budget that gives the verdict is the number of states told with it
  for (const [what, search] of [["several instances", (maxStates: number) => referenceShared(LAG.service, LAG.component, { instances: 2, maxStates })], ["run-timed.ts", (maxStates: number) => referenceTimed(LAG.service, LAG.component, { maxStates })]] as const) {
    const r = search(REFERENCE), n = r.result === "violation" ? r.states : 0, ok = n > 0 && search(n).result === "violation" && search(n - 1).result === "inconclusive";
    if (!ok) bad++;
    console.log(`  ${ok ? "ok  " : "FAIL"} the search of ${what} adds no state after a violation (${r.result}, ${n} states)`);
  }
  // and where a run of the same level has more external results than are listed
  for (const ms of [["Bad", "Long"], ["Long", "Bad"]]) {
    const g = prog("K", `contract C { key k: K  ${ms.map((m) => `message ${m}`).join("  ")}  queue 1  protocol { initial I  ${ms.map((m) => `I ? ${m} -> I`).join("  ")} } }\nservice S { provides cli: C  external f(n: int[0..12]): bool  property p: never cli?Bad }`,
      `var b: bool  on cli?Bad { }  on cli?Long { if ${Array.from({ length: 13 }, (_x, i) => `f(${i})`).join(" or ")} { b = true } }`);
    const r = against(g, check(g.service, g.component), 1), ok = r.why === "";
    if (!ok) bad++;
    console.log(`  ${ok ? "ok  " : "FAIL"} a violation beside a run that is cut (${ms.join(" before ")}): ${r.why === null ? "nothing was compared" : r.why || "the checker's"}`);
  }
  console.log(`instances differential test ${bad ? `FAILED: ${bad}` : `PASSED: each of the ${BROKEN.length} broken systems is found, and each of the ${CHECKERS.length} broken checkers`} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  process.exit(bad ? 1 : 0);
}

for (const [family, make] of Object.entries(FAMILIES)) {
  if (only !== undefined && only !== family) continue;
  const t1 = Date.now();
  for (let seed = from; seed < from + count; seed++) {
    const g = make(seed);
    if (!g) { bump(`${family}: no such program`); continue; }
    const fail = (why: string) => { bad++; console.log(`DISAGREE ${family} ${seed}: ${why}`); if (verbose) console.log(`--- service\n${g.service}--- component\n${g.component}`); };
    const main = check(g.service, g.component, { maxStates: CHECKER });
    if (main.result === "error") { bump(`${family}: does not typecheck`); if (verbose) console.log(`${family} ${seed}: ${JSON.stringify(main.errors).slice(0, 300)}`); continue; }
    if (main.result === "inconclusive") { bump(`${family}: checker over its budget`); continue; }
    let one = 0;
    for (const n of [1, 2, 3]) {
      if (one > FITS[n - 1]) { bump(`${family}: ${n} not run, one has too many states`); break; }
      const r = against(g, main, n);
      if (r.why === null) { bump(`${family}: ${n} over the budget`); break; }
      if (r.why) { fail(r.why); break; }
      if (n === 1) one = r.states;
      if (n === 2) for (const [what, has] of FORMS) if (has.test(g.service + g.component)) bump(`with two instances, ${what}`);
      bump(`${family}: agree with ${n} (${main.result === "proved" ? "proved" : "violation"})`);
    }
  }
  console.log(`  ${family}: ${((Date.now() - t1) / 1000).toFixed(1)} s`);
}
if (verbose) for (const [k, v] of [...tally].sort()) if (!k.startsWith("with two")) console.log(`  ${k}: ${v}`);
// what is not compared, by why, over the families; and by the number of instances, at the count of `npm test` no more than is today
const why = new Map<string, number>(), programs = (only !== undefined ? 1 : Object.keys(FAMILIES).length) * count;
for (const [k, v] of tally) if (!/^with two|: agree with/.test(k)) { const w = k.slice(k.indexOf(": ") + 2); why.set(w, (why.get(w) ?? 0) + v); }
console.log(`  not compared: ${[...why].sort().map(([k, v]) => `${k}: ${v}`).join("; ") || "none"}`);
const all = (n: number, what: string) => [...tally].filter(([k]) => k.endsWith(`agree with ${n} (${what})`)).reduce((a, [, v]) => a + v, 0);
for (const n of [1, 2, 3]) {
  const left = programs - all(n, "proved") - all(n, "violation"), most = only === undefined && from === 1 && count === 20 ? [26, 89, 129][n - 1] : Infinity;
  console.log(`  the verdict of viz check is that of ${n} instance(s): ${all(n, "proved")} proofs, ${all(n, "violation")} violations; ${left} of ${programs} programs are not compared`);
  if (left > most) { bad++; console.log(`  FAIL ${left} programs are not compared with ${n} instance(s), and ${most} are recorded`); }
}
for (const [what] of FORMS) console.log(`    with two instances, ${what}: ${tally.get(`with two instances, ${what}`) ?? 0}`);
if (only === undefined && count >= 20) {
  const none = FORMS.filter(([what]) => !tally.get(`with two instances, ${what}`)).map(([what]) => what);
  if (none.length) { bad++; console.log(`  FAIL no program with two instances has: ${none.join(", ")}`); }
  if (all(2, "proved") < count / 2 || all(3, "proved") < count / 8 || all(2, "violation") < count) { bad++; console.log("  FAIL too few programs are compared with two or three instances"); }
}
console.log(`instances differential test ${bad ? `FAILED: ${bad}` : "PASSED: one instance has the verdict of several"} (${only ?? `${Object.keys(FAMILIES).length} families`} of ${count} programs, seeds ${from}..${from + count - 1}, ${((Date.now() - t0) / 1000).toFixed(1)} s)`);
if (bad) process.exit(1);
