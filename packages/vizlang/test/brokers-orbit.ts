// Item 3, milestone M2 (docs/design/item3-proof.md, sections 6, 9 and 14): layer B, which stores one state for all the orders
// of a broker port's conversations (src/check/broker-orbit.ts).
//   G3      Theorem B on whole graphs: the map from a state to its representative is a bisimulation from the reference's graph
//           to the native one, which has one node for each orbit
//   G4      Lemma B1 at every state: the conversations reversed, the same futures; by the explorer on those graphs, and by the
//           checker itself (VIZ_SELFCHECK_BROKERS), with time as well
//   G1, G2  the checker in both modes, on the corpus and on random programs: the same result; every counterexample of the native
//           mode replayed by `viz run`; a violation found at the reference's level; no more states when the graph is whole
//   orders  the representative itself: on states made at random, and at max 7 to 12 against the reference; its bound
//   G5      the same output from any order of the conversations, twice, and with two workers
//   builds  the counterexample's rebuild past a cut, by the pairs of 9.1, and in the stored order of 9.2
//   mutations 1, 2, 7, 13 and 15 of section 14, and more, each on the program that shows it (10 is in brokers-native.ts: G0)
//   tsx test/brokers-orbit.ts [--from N] [--count N] [--max-states N] [--nodes N]
import { arranger, orbitHooks, orbitStats } from "../src/check/broker-orbit.js";
import { canonical } from "../src/check/keyed.js";
import type { CheckOptions } from "../src/check/explore.js";
import { check, runComponent } from "../src/check/oracle.js";
import { parStats } from "../src/check/par.js";
import type { SearchInfo } from "../src/check/brokers.js";
import type { Conv, Msg, State } from "../src/run/step.js";
import { type Program, brokerPrograms, corpus, handler, load, sub, worker } from "./broker-corpus.js";
import { Explorer, onGraph } from "./broker-explorer.js";
import { generateBroker } from "./broker-random.js";
import { type Mutation, eachMutant } from "./mutant.js";

//   --find   the mutations only, each on every program: prints the programs that show it
const find = process.argv.includes("--find"), args = process.argv.slice(2).filter((a) => a !== "--find"), opt = { from: 300_000, count: 110, "max-states": 2_000, nodes: 700 };
for (let i = 0; i < args.length; i += 2) {
  const k = args[i].slice(2) as keyof typeof opt, n = Number(args[i + 1]);
  if (!args[i].startsWith("--") || !Object.hasOwn(opt, k) || !Number.isSafeInteger(n) || n < 1) throw new Error(`brokers-orbit: unknown option '${args[i]} ${args[i + 1]}'`);
  opt[k] = n;
}
let failures = 0, passes = 0;
const line = (ok: boolean, what: string) => { if (ok) passes++; else failures++; console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`); };
type Check = typeof check;
type Result = ReturnType<Check> & { search?: SearchInfo };

const R = "redeliver on jobs", MAX2 = "provides jobs: Deliver max 2", THIRTEEN = Array.from({ length: 13 }, (_x, i) => `ok(${i})`).join(" or ");
/** `p` with a port whose client may send at any time: a component that keeps its jobs without an answer is then in no deadlock, and the search goes on */
const alive = (p: Program, name = p.name): Program => load(name, sub(p.svc, ["service Worker {", "contract Adm { message Go  queue 1  protocol { initial I  I ? Go -> I } }\nservice Worker {\n  provides adm: Adm"]), p.comp.replace(/\}\n?$/, "  on adm?Go { }\n}\n"));
/** two first violations at one level, a state's (its read has no value) and a step's (a read action), met in another order */
const level = (p: number, q: number) => alive(load(`a state's violation and a step's at one level (${p} then ${q})`,
  sub(worker(R, "  property c: after jobs!Nack never jobs@Inv\n", "", MAX2), ["type Body = opaque", "type Body = int[9..10]"], ["  message Job(b: Body)", "  read Inv: int[0..9]\n  message Job(b: Body)"]),
  handler(`if c == 0 { c = 1  f = b } else { if c == 1 { c = 2  if f == ${p} and b == ${q} { send jobs[m]!Nack }  if f == ${q} and b == ${p} { n = 0 } } }`, "  var n: int[0..1] = 1\n  var c: int[0..2] = 0\n  var f: Body = 9\n  read Inv = 1 / n\n")));
const REFUSES = "  protocol { initial Ready  Ready ? Job -> Working  Working ! Ack -> Done  Working ! Nack -> Ready } }\ncontract Adm { message Go  queue 1  protocol { initial I  I ? Go -> I } }\n";
/** jobs refused one by one, each with the body that `w` says (`t` or `f`), and then a message that a property forbids */
const records = (w: string): Program => load(`records: jobs refused in the order ${w}`, `type K = opaque\ncontract Deliver { key m: K  message Job(b: bool)  message Ack  message Nack  queue 1${REFUSES}contract Bell { message Gone  queue 1  protocol { initial I  I ! Gone -> E } }
service W { provides jobs: Deliver max 2 dedup  provides bell: Bell  provides adm: Adm  faults { redeliver on jobs, dead_letter 2 on jobs }  property p: never bell!Gone  property z: at_most 9 jobs~DeadLetter }`,
  `component C for W { var n: int[0..${w.length}] = 0  on jobs[m]?Job(b) { ${[...w].map((c, i) => `if n == ${i} { if ${c === "t" ? "b" : "not b"} { n = ${i + 1}  send jobs[m]!Nack } } else {`).join(" ")} ${"}".repeat(w.length)} }  on adm?Go { if n == ${w.length} { send bell!Gone } } }`);
/** a job refused, delivered again and kept without an answer; then five refused, all alike but the second; then the message that a property forbids */
const keptFirst = load("records: a job kept, and five refused in the order ftfff", `type K = opaque\ncontract Deliver { key m: K  message Job(b: bool)  message Ack  message Nack  queue 1${REFUSES}contract Bell { message Gone  queue 1  protocol { initial I  I ! Gone -> E } }
service W { provides jobs: Deliver max 3 dedup  provides bell: Bell  faults { redeliver on jobs, dead_letter 2 on jobs }  property p: never bell!Gone  property z: at_most 9 jobs~DeadLetter }`,
  `component C for W { var n: int[0..8] = 0  var held: K  on jobs[m]?Job(b) { ${[..."rRftfff"].map((c, i) => `if n == ${i} { if ${c === "t" ? "b" : "not b"}${c === "R" ? " and m == held" : ""} { n = ${i + 1}  ${c === "r" ? "held = m  " : ""}${c === "R" ? "" : "send jobs[m]!Nack "}} else { n = 8  send jobs[m]!Ack } } else {`).join(" ")} if n == 7 { n = 8  send bell!Gone } else { send jobs[m]!Ack } ${"}".repeat(7)} } }`);
const answersTwo = load("Ack and Nack: one step answers two jobs", `type K = opaque\ncontract Deliver { key m: K  message Job  message Ack  message Nack  queue 1${REFUSES}service W { provides jobs: Deliver max 2  provides adm: Adm  faults { redeliver on jobs }  goal g: reach jobs!Ack }`,
  "component C for W { var n: int[0..2] = 0  var held: K  on jobs[m]?Job { if n < 2 { n = n + 1  if held == none { held = m } else { send jobs[held]!Ack  send jobs[m]!Nack  held = none } } }  on adm?Go { } }");
const directed: Program[] = [
  load("two entries of a set with no name", worker(R, "", "", MAX2), handler("if size(held) == 0 { add m to held  last = m } else { if size(held) == 1 { if m in held { } else { add m to held  last = m  send jobs[m]!Nack } } else { if last != none { last = none  send jobs[m]!Nack } else { send jobs[m]!Nack  send jobs[m]!Nack } } }", "  var last: MsgKey\n  var held: set MsgKey max 2\n")),
  load("a run cut in one order of a set", sub(worker(R, "", "", MAX2), ["type Body = opaque", "type Body = int[2..5]"], ["external ok(b: Body): bool", "external ok(n: int[0..12]): bool"]),
    handler(`if size(s) == 0 { if b == 5 { add b to s }  send jobs[m]!Nack } else { if size(s) == 1 { if b == 2 { add b to s }  send jobs[m]!Nack } else { seen = false  for x in s { if not seen { first = x  seen = true } }  if first == 5 { if ${THIRTEEN} { seen = true } }  send jobs[m]!Nack  send jobs[m]!Nack } }`, "  var s: set int[2..5] max 2\n  var seen: bool\n  var first: int[0..5] = 0\n")),
  level(9, 10), level(10, 9),
  load("ordered bodies", sub(worker(R), ["type Body = opaque", "type Body = ordered"]), handler("send jobs[m]!Ack")),
  load("two ordered bodies held", sub(worker(R, "", "", MAX2), ["type Body = opaque", "type Body = ordered"]), handler("")),
  alive(load("two ordered bodies held", sub(worker(R, "", "", MAX2), ["type Body = opaque", "type Body = ordered"]), handler("")), "two ordered bodies held, and another client"),
  load("the older conversation's Nack fails", worker(R, "  property p: at_most 1 jobs!Nack\n", "", MAX2), handler("if last == none { last = m } else { if last == m { send jobs[m]!Nack  send jobs[m]!Nack } else { send jobs[m]!Nack } }", "  var last: MsgKey\n")),
  load("dedup, two Nacks", worker(`${R}, dead_letter 2 on jobs`, "", "", "provides jobs: Deliver max 1 dedup"), handler("send jobs[m]!Nack")),
  load("one body, max 1", sub(worker(R), ["type Body = opaque", "type Body = int[0..0]"]), handler("send jobs[m]!Ack")),
  load("a timer beside the port", sub(worker(R, "", "", MAX2), ["type Body = opaque", "type Body = int[0..0]"], ["  external", "  time { timer lag 1ms }\n  external"]), "component W for Worker { timer T  on T { }  on jobs[m]?Job(b) { start T after 5ms  send jobs[m]!Ack } }"),
  load("a run cut at its 13th result", sub(worker(R, "", "", MAX2), ["type Body = opaque", "type Body = int[0..0]"], ["external ok(b: Body): bool", "external ok(n: int[0..12]): bool"]), handler(`if ${THIRTEEN} { send jobs[m]!Ack } else { send jobs[m]!Nack }`)),
  load("no reply, max 2", worker(`${R}, dead_letter 1 on jobs`, "", "", MAX2), handler("")),
  load("no reply, max 3", worker(R, "", "", "provides jobs: Deliver max 3"), handler("")),
  alive(load("no reply, max 3", worker(R, "", "", "provides jobs: Deliver max 3"), handler("")), "no reply, max 3, and another client"),
  load("two goals never reached", worker(R, "  goal g1: reach jobs!Nack, jobs!Ack\n  goal g2: reach jobs!Nack\n"), handler("send jobs[m]!Ack")),
  // goals that no run reaches: the whole search is made, and it is wide
  alive(load("a goal never reached, no answer, max 3", worker(`${R}`, "  goal g: reach jobs!Nack\n", "", "provides jobs: Deliver max 3"), handler(""))),
  alive(load("a goal never reached, no answer, dead_letter 2, max 2", worker(`${R}, dead_letter 2 on jobs`, "  goal g: reach jobs~DeadLetter, jobs!Ack\n", "", MAX2), handler(""))),
  load("a goal never reached, the first two jobs kept", worker(R, "  goal g: reach jobs!Ack, jobs!Nack\n", "", "provides jobs: Deliver max 3"), handler("if size(held) < 2 or m in held { add m to held } else { send jobs[m]!Ack }", "  var held: set MsgKey max 2\n")),
  load("a goal never reached, bodies of integers", sub(worker(`${R}, loss 1 on jobs`, "  goal g: reach jobs!Ack\n", "", MAX2), ["type Body = opaque", "type Body = int[0..1]"]), handler("send jobs[m]!Nack")),
  load("a timeline of the component", sub(worker(R, "", "", MAX2), ["type Body = opaque", "type Body = int[0..0]\ntype H = timeline"]), "component W for Worker { var h: H  on jobs[m]?Job(b) { h = now(H)  send jobs[m]!Ack } }"),
  load("a timeline, two Nacks", sub(worker(R, "  property p: at_most 1 jobs!Nack\n", "", MAX2), ["type Body = opaque", "type Body = int[0..0]\ntype H = timeline"]), "component W for Worker { var h: H  on jobs[m]?Job(b) { h = now(H)  send jobs[m]!Nack } }"),
  load("a date clock", sub(worker(R, "", "", MAX2), ["type Body = opaque", "type Body = int[0..0]\ntype D = date 1d in @2026-01-01 .. @2026-01-02 zone +00:00"]), "component W for Worker { var d: D  on jobs[m]?Job(b) { d = now(D)  send jobs[m]!Ack } }"),
  load("a date clock, two Nacks", sub(worker(R, "  property p: at_most 1 jobs!Nack\n", "", MAX2), ["type Body = opaque", "type Body = int[0..0]\ntype D = date 1d in @2026-01-01 .. @2026-01-02 zone +00:00"]), "component W for Worker { var d: D  on jobs[m]?Job(b) { d = now(D)  send jobs[m]!Nack } }"),
  load("a loop whose order does not matter", sub(worker(R, "", "", MAX2), ["type Body = opaque", "type Body = int[0..0]"]), handler("if size(held) < 2 or m in held { held[m] = { n: 0 } }  for x in held { held[x].n = 1 }  send jobs[m]!Ack", "  var held: map MsgKey -> { n: int[0..1] } max 2\n")),
  load("no reply, max 3, with a timer", sub(worker(R, "", "", "provides jobs: Deliver max 3"), ["  external", "  time { timer lag 1ms }\n  external"]), "component W for Worker { timer T  on T { }  on jobs[m]?Job(b) { start T after 5ms } }"),
  alive(load("no reply, max 2, with a timer", sub(worker(R, "", "", "provides jobs: Deliver max 2"), ["  external", "  time { timer lag 1ms }\n  external"]), "component W for Worker { timer T  on T { }  on jobs[m]?Job(b) { start T after 5ms } }"), "no reply, max 2, with a timer, and another client"),
  // the order of the conversations decides which one of four alike messages stays, and so the order of the `dedup` records (item3-proof.md, 9.2)
  ...["ffftf", "fftff", "ftfff"].map((w) => records(w)),
  // ... and the steps after that one show the conversations in the order in which they came
  keptFirst,
  // one step answers two conversations: the search takes first the answer of each, and not only of one
  answersTwo,
  load("a timeout in the contract", sub(worker(R, "", "", MAX2), ["type Body = opaque", "type Body = int[0..0]"], ["Ready   ? Job  -> Working", "Ready   ? Job  -> Working\n    Working after 10ms ! Nack -> Done"], ["  external", "  time { timer lag 1ms }\n  external"]), handler("")),
];
const extra: Program[] = []; // the programs of the sections below
const by = (name: string): Program => { const p = [...directed, ...programs, ...extra].find((x) => x.name === name); if (!p) throw new Error(`no program is named '${name}'`); return p; };
const programs = [...corpus().filter((p) => p.service.broker), ...brokerPrograms()];
const random = Array.from({ length: opt.count }, (_x, i) => generateBroker(opt.from + i)).map((g, i) => {
  // (every fifth has a goal that a program may never reach, and one that none does)
  const svc = i % 5 ? g.svc : g.svc.replace(/\}\n$/, `  goal y: reach jobs!${g.svc.includes("message Nack") ? "Nack" : "Ack"}, jobs?Job, jobs!Ack\n  goal z: reach jobs!Ack, jobs!Ack, jobs!Ack, jobs!Ack, jobs!Ack, jobs!Ack, jobs!Ack, jobs!Ack, jobs!Ack\n}\n`);
  return { g, p: load(`random program ${g.seed}`, svc, g.comp) };
});
const timed = (p: Program) => !!p.service.time || !!p.component.clocks?.length, lined = (p: Program) => !!p.component.lines?.length;
/** What the random programs `gs` have (broker-random.ts, `has`), with how many have it; and what fewer than `least` have. */
const FEATURES = ["body opaque", "body ordered", "body int[0..1]", "contract deliver", "contract loop", "contract stop", "contract names", "max 1", "max 2", "dedup", "redeliver", "dead_letter", "loss", "dup", "second port plain", "second port broker", "second port keyed", "pure", "no reply", "a reply in another conversation"];
const features = (gs: readonly { has: string[] }[], want: readonly string[], least: number): { text: string; few: string[] } => {
  const n = (f: string) => gs.filter((g) => g.has.includes(f)).length;
  return { text: want.map((f) => `${f} ${n(f)}`).join(", "), few: want.filter((f) => n(f) < least) };
};

// ------------------------------------------------------------------ G3, G4, G5 on the graphs
console.log(`[G3, G4 and G5 on whole graphs up to ${opt.nodes} nodes]`);
if (!find) {
  const whole = new Set<Program>();
  const sum = (ps: readonly Program[], what: string, least: number, most = opt.nodes) => {
    let graphs = 0, nodes = 0, native = 0;
    const wrong: string[] = [];
    for (const p of ps) {
      if (timed(p) || lined(p) || !new Explorer(p).hasB) continue;
      const r = onGraph(p, most);
      if (!r) continue;
      whole.add(p);
      graphs++; nodes += r.nodes; native += r.native;
      if (r.bad) wrong.push(`${p.name}: ${r.bad}`);
    }
    line(!wrong.length && graphs >= least && native < nodes, `${what}: ${graphs} graphs, ${nodes} nodes and ${native} in the native ones${wrong.length ? `; ${wrong[0].slice(0, 400)}` : ""}`);
  };
  sum([...directed, ...programs], "the corpus", 14);
  sum([by("no reply, max 3")], "more conversations", 1, 2_500);
  sum(random.map((x) => x.p), "random programs", Math.floor(opt.count / 10));
  // (the small ones, for what the others have only in graphs that are too large)
  const small = Array.from({ length: Math.ceil(opt.count / 2) }, (_x, i) => generateBroker(opt.from + 20_000 + i, { time: 0, small: true })).map((g) => ({ g, p: load(`random program ${g.seed}`, g.svc, g.comp) }));
  sum(small.map((x) => x.p), "small random programs", Math.floor(opt.count / 10));
  const f = features([...random, ...small].filter((x) => whole.has(x.p)).map((x) => x.g), FEATURES, 1);
  line(!f.few.length, `what those random programs have: ${f.text}${f.few.length ? `; none has ${f.few.join(", ")}` : ""}`);
  line(orbitStats.tried > 10 && orbitStats.most > 2, `the representative: ${orbitStats.tied} states with two conversations of one signature, ${orbitStats.tried} where orders were tried, ${orbitStats.most} at most`);
  sum(Array.from({ length: Math.ceil(opt.count / 2) }, (_x, i) => generateBroker(opt.from + 50_000 + i, { time: 0, loss: 0.8, small: true })).map((g) => load(`random program ${g.seed}`, g.svc, g.comp)), "random programs, most with a `loss` budget", Math.floor(opt.count / 10));
}

// ------------------------------------------------------------------ G1, G2: the checker in both modes
const isBudget = (r: Result) => r.result === "inconclusive" && r.cut === undefined, isGoal = (r: Result) => r.result === "violation" && r.kind === "unreachable_goal";
/** The level of the node where a violation without time was found (3.1): that of the state that fails, or of the state before the
 *  step that does. */
const levelOf = (r: Extract<Result, { result: "violation" }>) => r.steps.length - 1 - (r.kind === "obligation" || r.kind === "deadlock" || (r.kind === "runtime_error" && r.detail.startsWith("in this state")) ? 0 : 1);
/** A budget at which a search that spent the smaller one is compared again. */
const MORE = 8;
/** The external at whose call a run was cut. (The conversation may be another one: the modes meet the cuts in their own orders.) */
const cutAt = (x: string | undefined): string => { const m = /the call (\w+)\(/.exec(x ?? ""); if (!m) throw new Error(`a cut that names no call: ${x}`); return m[1]; };
/** The steps of the native counterexample that are found in the stored order of the conversations only (item3-proof.md, 9.2): one in each program of that section, and none in
 *  any other. Another number fails: the second look would also hide a step function that treats alike conversations differently */
const LOOKS = new Map(["records: jobs refused in the order ffftf", "records: jobs refused in the order fftff", "records: jobs refused in the order ftfff", "records: a job kept, and five refused in the order ftfff"].map((name) => [name, 1]));
/** What differs between the modes that must not, or null; and what was met. "compared": both searches ended by themselves. */
function modes(run: Check, p: Program, opts: CheckOptions, met?: (what: string) => void): string | null {
  let stats: NonNullable<CheckOptions["stats"]> = {};
  const both = (o: CheckOptions) => [o, { ...o, brokers: "native" as const, stats: (stats = {}) }].map((x) => run(p.svc, p.comp, x) as Result);
  let max = opts.maxStates, [r, b] = both(opts);
  if (r.result === "error" || b.result === "error") return `an error: ${JSON.stringify(r.result === "error" ? r.errors : b)}`;
  if (!b.search!.ports!.some((x) => x.layers.includes("B"))) { met?.("no layer"); return JSON.stringify({ ...b, search: undefined }) === JSON.stringify(r) ? null : "no layer, and another output"; }
  /** a search that passed its budget says so, and one that did not has another result */
  const over = (x: Result) => max !== undefined && (x as { states: number }).states > max;
  for (let again = false; ; again = true) {
    for (const [x, mode] of [[r, "the reference"], [b, "the native search"]] as const) if (isBudget(x) !== over(x) && x.result !== "violation") return `${mode} has ${(x as { states: number }).states} states, a budget of ${max}, and is ${x.result}`;
    if ((!isBudget(r) && !isBudget(b)) || again || max === undefined) break;
    max *= MORE;
    [r, b] = both({ ...opts, maxStates: max });
  }
  const looks = b.result === "violation" ? LOOKS.get(p.name) ?? 0 : 0;
  if ((stats.looks ?? 0) !== looks) return `${stats.looks ?? 0} steps of the native counterexample are found in the stored order only, not ${looks}`;
  if (b.result === "violation" && !isGoal(b)) {
    const w = runComponent(p.svc, p.comp, { trace: b.steps }) as Result;
    if (w.result !== "violation" || w.kind !== b.kind || w.property !== b.property) return `viz run does not replay the native counterexample of ${b.kind} (${w.result})`;
  }
  if (isBudget(r)) { met?.(isBudget(b) ? "a budget spent by both" : "a budget spent by the reference only"); return null; }
  if (isBudget(b)) return "a budget spent by the native search only";
  if (r.result !== b.result || isGoal(r) !== isGoal(b)) return `${r.result}, and natively ${b.result}`;
  met?.("compared");
  if (timed(p)) met?.("with time");
  if (lined(p)) met?.("with a timeline");
  met?.(isGoal(r) ? "unreachable goal" : r.result === "inconclusive" ? "a cut" : r.result);
  if (r.result === "violation" && b.result === "violation" && !isGoal(r)) {
    if (r.kind !== b.kind || r.property !== b.property) met?.("another violation of the same level");
    return levelOf(r) === levelOf(b) ? null : `a violation at level ${levelOf(r)}, and natively at ${levelOf(b)}`;
  }
  if (isGoal(r) && r.result === "violation" && b.result === "violation" && r.detail !== b.detail) return `'${r.detail}', and natively '${b.detail}'`;
  // (no program here has two externals that a run can be cut at)
  if (r.result === "inconclusive" && b.result === "inconclusive" && cutAt(r.cut) !== cutAt(b.cut)) return `a cut at ${JSON.stringify(r.cut)}, and natively at ${JSON.stringify(b.cut)}`;
  const n = (x: Result) => (x as { states: number }).states;
  if (n(b) > n(r)) return `${n(r)} states, and natively ${n(b)}`;
  if (n(b) < n(r)) met?.("fewer states");
  return null;
}
/** Whether `everyOrder` has an effect on the search of `p` in each mode: its transitions, with the option and without. */
const orderly = (run: Check, p: Program, max: number): [reference: boolean, native: boolean] => [undefined, "native" as const].map((brokers) => {
  const [a, b] = [false, true].map((everyOrder) => { const stats: NonNullable<CheckOptions["stats"]> = {}, r = run(p.svc, p.comp, { maxStates: max, brokers, everyOrder, stats }) as Result; return JSON.stringify([r.result, (r as { states?: number }).states, (r as { transitions?: number }).transitions]); });
  return a !== b;
}) as [boolean, boolean];
console.log(`[G1 and G2: the checker in both modes, up to ${opt["max-states"]} states, and ${MORE} times that when it is not enough]`);
if (!find) {
  const over = (ps: readonly Program[], what: string, want: Record<string, number>, opts: CheckOptions = {}): Set<Program> => {
    const seen = new Map<string, number>(), wrong: string[] = [], compared = new Set<Program>();
    for (const p of ps) { const d = modes(check, p, { maxStates: opt["max-states"], ...opts }, (w) => { if (w === "compared") compared.add(p); seen.set(w, (seen.get(w) ?? 0) + 1); }); if (d) wrong.push(`${p.name}: ${d}`); }
    const few = Object.entries(want).filter(([w, n]) => (seen.get(w) ?? 0) < n).map(([w, n]) => `${w}: fewer than ${n}`);
    line(!wrong.length && !few.length, `${what}: ${ps.length} programs (${[...seen].map(([k, n]) => `${k} ${n}`).join(", ")})${[...few, ...wrong].length ? `; ${[...few, ...wrong].slice(0, 3).join("; ").slice(0, 500)}` : ""}`);
    return compared;
  };
  const part = (n: number) => Math.floor(opt.count * n);
  over([...directed, ...programs], "the corpus", { compared: 36, proved: 20, violation: 13, "unreachable goal": 5, "with time": 3, "a cut": 1, "with a timeline": 2, "fewer states": 8 });
  const done = over(random.map((x) => x.p), "random programs", { compared: part(0.65), proved: part(0.15), violation: part(0.3), "a cut": 1, "unreachable goal": part(0.03), "with time": part(0.05), "fewer states": part(0.18) });
  const f = features(random.filter((x) => done.has(x.p)).map((x) => x.g), [...FEATURES, "time", "a long run", "a loop whose order matters"], 1);
  line(!f.few.length, `what those compared have: ${f.text}${f.few.length ? `; none has ${f.few.join(", ")}` : ""}`);
  // (a generator that stopped making one of them)
  const gone = ["dedup", "body ordered", "time"].filter((x) => features(random.filter((y) => done.has(y.p)).map((y) => ({ has: y.g.has.filter((z) => z !== x) })), [...FEATURES, "time"], 1).few.join() === x);
  line(gone.length === 3, `a generator without ${gone.join(", or without ")} is found`);
  const loops = [...directed, ...random.map((x) => x.p)].filter((p) => /\bfor \w+ in/.test(p.comp)).slice(0, 14), every = loops.map((p) => ({ p, e: orderly(check, p, opt["max-states"]) })), wrong = every.filter(({ e }) => e[0] !== e[1]);
  over(loops, "with everyOrder, the programs with a loop", { compared: 4 }, { everyOrder: true });
  line(!wrong.length && every.some(({ e }) => e[0]), `everyOrder changes the search in both modes or in neither: ${loops.length} programs, ${every.filter(({ e }) => e[0]).length} changed${wrong.length ? `; ${wrong[0].p.name}` : ""}`);
  const steps = [level(9, 10), level(10, 9)].map((p) => [undefined, "native" as const].map((brokers) => { const r = check(p.svc, p.comp, { brokers }) as Result; return r.result === "violation" ? `${r.kind} ${r.steps.length - 1}` : r.result; }).join(" / "));
  line(steps.every((x) => /^((property 5|runtime_error 4) \/ (property 5|runtime_error 4))$/.test(x)), `two violations at one level, whose counterexamples differ by one step: each mode reports one of them: ${steps.join("; ")}`);
}

// ------------------------------------------------------------------ the options that touch the layer
/** A timer that starts itself again: `--accelerate` takes its periods as one zone, and a violation, or a budget, makes the search
 *  run again without it. */
const again = (props: string) => load(`a timer that starts itself again${props && ", violated"}`, sub(worker(R, props, "", MAX2), ["type Body = opaque", "type Body = int[0..0]"], ["  external", "  time { timer lag 1ms }\n  external"]),
  "component W for Worker { var busy: bool  timer T  timer D  on T { start T after 5ms }  on D { cancel T }  on jobs[m]?Job(b) { if not busy { busy = true  start T after 5ms  start D after 100ms } send jobs[m]!Ack } }");
/** With `--accelerate` on a program with time no port has a layer, and the output is the one without `--brokers`: null, or what differs.
 *  `reran`: whether the search ran again. */
function accelerated(run: Check, p: Program, max: number): { bad: string | null; reran: boolean } {
  const stats: NonNullable<CheckOptions["stats"]> = {}, a = run(p.svc, p.comp, { accelerate: true, maxStates: max, stats }) as Result, b = run(p.svc, p.comp, { accelerate: true, maxStates: max, brokers: "native" }) as Result, port = b.search!.ports![0];
  const no = port.searched_by === "reference" && !port.layers.length && port.failed[0]?.condition === "NB" && port.failed[0].reason.includes("--accelerate");
  return { bad: !no ? "the port has a layer" : JSON.stringify({ ...b, search: undefined }) !== JSON.stringify(a) ? "another output than without --brokers" : null, reran: !!stats.again || (!!stats.tails && a.result === "violation") };
}
/** A program with a timeline is not accelerated, so `--accelerate` changes nothing of its native search, with workers and without. */
function timeline(run: Check, p: Program, stats: typeof parStats): string | null {
  const back = stats.fallbacks, chunks = stats.chunks, [a, b, c] = [{}, { accelerate: true }, { accelerate: true, workers: 2 }].map((o) => run(p.svc, p.comp, { ...o, brokers: "native", maxStates: 3_000 }) as Result);
  if (!a.search!.ports![0].layers.includes("B")) return "no layer without --accelerate";
  if (stats.fallbacks !== back) return `the search fell back to one thread: ${stats.lastFallback.split("\n")[0].slice(0, 120)}`;
  return JSON.stringify(a) !== JSON.stringify(b) ? "another output with --accelerate" : JSON.stringify(a) !== JSON.stringify(c) ? "another output with --accelerate and workers" : stats.chunks === chunks ? "no state was sent to a worker" : null;
}
const WIDE = load("a timeline, opaque bodies", sub(worker(R, "", "", "provides jobs: Deliver max 3"), ["type Body = opaque", "type Body = opaque\ntype H = timeline"]), "component W for Worker { var h: H  on jobs[m]?Job(b) { h = now(H) } }");
extra.push(WIDE, again(""), again("  property q: at_most 2 jobs!Ack\n"));
console.log("[layer B and --accelerate]");
if (!find) {
  for (const [p, max, reran] of [[by("a timer beside the port"), 1_500, false], [again(""), 1_500, false], [again(""), 60, true], [again("  property q: at_most 2 jobs!Ack\n"), 1_500, true]] as const) {
    const a = accelerated(check, p, max);
    line(a.bad === null && a.reran === reran, `${p.name}, up to ${max} states: no layer is on${reran ? ", nor in the search that ran again" : ""}${a.bad ? `; ${a.bad}` : ""}`);
  }
  const w = timeline(check, WIDE, parStats);
  line(w === null, `a timeline is not accelerated: the layer stays on, with two workers as well${w ? `; ${w}` : ""}`);
}

// ------------------------------------------------------------------ the representative (3.2, Lemmas B2 and B3)
/** A state with `n` conversations of one shape on a broker port and up to two on a second port whose conversations are `free` too or
 *  keep their order. Their keys, bodies and message ids name each other, the variables, the `dedup` records, the used keys and
 *  the memo at random. */
function synthetic(seed: number, make: typeof arranger): string | null {
  let a = seed >>> 0;
  const rnd = (n: number) => { a = (Math.imul(a ^ (a >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0; const t = Math.imul(a ^ (a >>> 13), 0x297a2d39); return ((t ^ (t >>> 16)) >>> 0) % n; };
  const shuffled = <T>(xs: readonly T[]): T[] => { const y = [...xs]; for (let i = y.length - 1; i > 0; i--) { const j = rnd(i + 1); [y[i], y[j]] = [y[j], y[i]]; } return y; };
  const n = 2 + rnd(3), keys = Array.from({ length: n + 2 }, (_x, i) => `#${i + 1}`), other = `#${n + 3}`, kind = rnd(4), ids = rnd(3) === 0;
  const turn = shuffled(keys.slice(0, n)); // a body is a key: of any conversation, of the next in a turn, one for all, or its own value
  const msg = (i: number): Msg => ({ m: "Job", a: [[turn[i], keys[rnd(n)], other, `#${20 + i}`][kind]], ...(ids ? { id: 1 + i } : {}) });
  const conv = (i: number, k: string): Conv => ({ k, o: 1, mv: "Working", ev: "Working", ci: [], co: [], last: msg(i), rd: msg(i) });
  const few = <T>(xs: readonly T[], p: number) => xs.filter(() => rnd(p) === 0);
  const s = {
    v: { x: rnd(4) ? null : keys[rnd(n)] }, mv: ["Ready", "Ready"], ev: ["Ready", "Ready"], ci: [[], []], co: [[], []], last: [null, null], fb: [], mon: rnd(5) ? [0] : [[keys[rnd(n)]]], goal: [],
    cv: [keys.slice(0, n).map((k, i) => conv(i, k)), few(keys.slice(n), 2).map((k, i): Conv => ({ ...conv(i, k), last: { m: "Job", a: [keys[rnd(n)]] }, rd: undefined }))],
    ...(ids && rnd(2) ? { dd: shuffled(few([...Array(n).keys()], 2)).map((i) => ({ p: 0, k: keys[i], id: 1 + i, r: [] })) } : {}),
    ...(rnd(4) ? {} : { uk: [few(keys, 3), []] }),
    ...(rnd(4) ? {} : { px: few(keys.slice(0, n).flatMap((x) => keys.slice(0, n).map((y) => [x, y])), 3).map((xs) => ({ n: "ok", a: xs, r: rnd(2) === 0 })) }),
  } as unknown as State;
  if (seed % 4 === 0) s.cv![0].forEach((c, i) => { if (i % 2) c.gu = 1; }); // (given up, and alike in all else)
  const form = (t: State) => canonical(t), ports = rnd(2) ? [0] : [0, 1], rho = make(ports, form);
  const first = form(rho(s)).key;
  for (let i = 0; i < 6; i++) {
    const names = shuffled(Array.from({ length: 30 }, (_x, k) => k + 1)), t = JSON.parse(JSON.stringify(s).replace(/#(\d+)/g, (_m, x: string) => `#${names[Number(x) - 1]}`)) as State;
    ports.forEach((p) => { t.cv![p] = shuffled(t.cv![p]); });
    const got = rho(t);
    if (form(got).key !== first) return `two representatives for one orbit: ${first} and ${form(got).key}`;
    if (got.cv!.some((cs, p) => cs.length !== t.cv![p].length || new Set(cs).size !== cs.length || cs.some((c) => !t.cv![p].includes(c)) || (!ports.includes(p) && cs !== t.cv![p]))) return "the representative is not an order of the state's conversations";
  }
  return null;
}
const SYNTHETIC = 6_000;
/** 48 pairs of conversations, those of a pair alike but for a key that nothing else holds: each tie is split in its turn. A
 *  color past the exact integers would leave a pair tied for ever, so the sorts are counted, and stop a run that does not end. */
function pairs(make: typeof arranger): string | null {
  const N = 96, conv = (i: number): Conv => { const m: Msg = { m: "Job", a: [i >> 1] }; return { k: `#${i + 1}`, o: 1, mv: "Working", ev: "Working", ci: [], co: [], last: m, rd: m }; };
  const s = (turn: (i: number) => number) => ({ v: {}, mv: ["Ready"], ev: ["Ready"], ci: [[]], co: [[]], last: [null], fb: [], mon: [0], goal: [], cv: [Array.from({ length: N }, (_x, i) => conv(turn(i)))] }) as unknown as State;
  const sort = Array.prototype.sort;
  let sorts = 0;
  Array.prototype.sort = function (this: unknown[], f?: (a: unknown, b: unknown) => number) { if (++sorts > 100_000) throw new Error("the ties of 48 pairs never end"); return sort.call(this, f); } as typeof sort;
  try {
    const rho = make([0], (t) => canonical(t)), a = rho(s((i) => i)), b = rho(s((i) => (i * 37) % N));
    return canonical(a).key === canonical(b).key ? null : "two representatives for one orbit of 48 pairs";
  } catch (e) { return (e as Error).message; } finally { Array.prototype.sort = sort; }
}
/** Up to `max` conversations that are alike, each on its way or with the component, which never answers. The reference has a state for each
 *  arrangement of them (3 choices for each: a redelivery may be on its way too), the native search one for each count: `n + 3` over 3; and three times
 *  as many of both, with no message of the other port yet, one on its way, and one taken. */
const wide = (max: number, dedup = false, props = "") => alive(load(`max ${max}${dedup ? " dedup" : ""}${props && ", violated"}`, sub(worker(R, props, "", `provides jobs: Deliver max ${max}${dedup ? " dedup" : ""}`), ["type Body = opaque", "type Body = int[0..0]"]), handler("")));
/** The search made again without the layer, for a program with a state that passes the bound: null, or what is wrong. */
function bounded(run: Check, p: Program, opts: CheckOptions = {}): string | null {
  const a = run(p.svc, p.comp, opts) as Result, b = run(p.svc, p.comp, { ...opts, brokers: "native" }) as Result, port = b.search!.ports![0];
  if (port.searched_by !== "reference" || port.layers.length || port.failed[0]?.condition !== "bound" || !port.failed[0].reason.includes("orders of its conversations")) return `the port says ${JSON.stringify(port)}`;
  if (JSON.stringify({ ...b, search: undefined }) !== JSON.stringify(a)) return "another output than the reference's";
  // the states of the search that stopped are not left among those given to the tests
  const parts = (brokers?: "native"): string => { const discrete = new Set<string>(); run(p.svc, p.comp, { ...opts, workers: undefined, discrete, ...(brokers ? { brokers } : {}) }); return [...discrete].join("\n"); };
  if (parts("native") !== parts()) return "other states than the reference's";
  if (opts.workers) return null;
  // `--timing` counts the search that stopped too: with a clock that moves by 1 at each reading, more than the reference's
  const now = Date.now, ms = (brokers?: "native"): number => { let t = 0; Date.now = () => t++; try { return (run(p.svc, p.comp, { ...opts, timing: true, ...(brokers ? { brokers } : {}) }) as { ms?: number }).ms ?? -1; } finally { Date.now = now; } };
  const one = ms(), both = ms("native");
  return one > 0 && both > one ? null : `the time is that of one search (${both}, the reference's ${one})`;
}
console.log("[the representative]");
if (!find) {
  { const w = pairs(arranger); line(!w, `96 conversations in 48 ties of two: one representative${w ? `; ${w}` : ""}`); }
  Object.assign(orbitStats, { tied: 0, tried: 0, most: 0 });
  let bad: string | null = null;
  for (let i = 0; i < SYNTHETIC && !bad; i++) { bad = synthetic(i, arranger); if (bad) bad = `state ${i}: ${bad}`; }
  line(!bad && orbitStats.tried > 1_000, `${SYNTHETIC} states made at random, each in 6 orders and names: one representative (${orbitStats.tied} with a tie, ${orbitStats.tried} where orders were tried, ${orbitStats.most} at most)${bad ? `; ${bad.slice(0, 400)}` : ""}`);
  for (const [max, dedup, props] of [[5, false, ""], [7, false, ""], [8, false, ""], [12, false, ""], [4, true, ""], [7, false, "  property p: at_most 6 jobs?Job\n"]] as const) {
    const p = wide(max, dedup, props), t = Date.now(), b = check(p.svc, p.comp, { brokers: "native" }) as Result & { states: number }, ms = Date.now() - t, count = ((max + 3) * (max + 2) * (max + 1)) / 2;
    if (max > 10) { line(b.result === "proved" && b.states === count, `${p.name}: natively ${b.result}, ${b.states} states (the reference has 3 * (3^${max + 1} - 1) / 2)`); continue; }
    const r = check(p.svc, p.comp) as Result & { states: number }, alike = r.result === b.result && (r.result !== "violation" || (b.result === "violation" && levelOf(r) === levelOf(b) && r.property === b.property));
    line(alike && (props !== "" || dedup ? b.states < r.states : b.states === count && r.states === (3 * (3 ** (max + 1) - 1)) / 2), `${p.name}: ${r.result}, ${r.states} states, and natively ${b.states}`);
    if (ms > 20_000) line(false, `${p.name}: the native search took ${ms} ms`);
  }
  const limit = orbitHooks.limit;
  try {
    orbitHooks.limit = 1;
    const wrong = ["no reply, max 3", "no reply, max 3, with a timer"].flatMap((n) => { const w = bounded(check, by(n)) ?? bounded(check, by(n), { maxStates: 200 }); return w ? [`${n}: ${w}`] : []; });
    line(!wrong.length, `a state past the bound: the reference searches, and the result says so${wrong.length ? `; ${wrong[0].slice(0, 300)}` : ""}`);
  } finally { orbitHooks.limit = limit; }
}

console.log("[the builds of a counterexample, with layer B]");
if (!find) for (const [name, pairs] of [["two entries of a set with no name", true], ["a run cut in one order of a set", false]] as const) {
  const p = by(name), stats: CheckOptions["stats"] = {}, r = check(p.svc, p.comp, { brokers: "native", stats }) as Result;
  line(r.result === "violation" && stats.pairs === pairs && modes(check, p, {}) === null, `${name}: ${pairs ? "by the pairs of 9.1" : "every run past a cut listed"} (${r.result})`);
}

// ------------------------------------------------------------------ G4 by the checker
/** The checker's own test of Lemma B1 at every state it expands: null, or what it says. `encoding`: with the self-check of the
 *  encoding of states at once (item11-timed.md), and the output, with the states given to the tests, is the one without either. */
function selfChecked(run: Check, p: Program, max: number, workers?: number, encoding = false): string | null {
  const out = () => { const discrete = new Set<string>(), r = run(p.svc, p.comp, { brokers: "native", maxStates: max, discrete, ...(workers ? { workers } : {}) }); return JSON.stringify([r, [...discrete]]); };
  try {
    const plain = encoding ? out() : null;
    process.env.VIZ_SELFCHECK_BROKERS = "1";
    if (encoding) process.env.VIZ_SELFCHECK_ENCODING = "1";
    const got = out();
    return plain === null || got === plain ? null : "another output than without the self-checks";
  } catch (e) { return (e as Error).message; } finally { delete process.env.VIZ_SELFCHECK_BROKERS; delete process.env.VIZ_SELFCHECK_ENCODING; }
}
console.log("[G4: the checker's self-check of Lemma B1]");
if (!find) {
  const ps = [...directed, ...programs, ...random.map((x) => x.p)], wrong = ps.flatMap((p) => { const e = selfChecked(check, p, 250); return e ? [`${p.name}: ${e.slice(0, 300)}`] : []; });
  line(!wrong.length, `${ps.length} programs, ${ps.filter(timed).length} with time${wrong.length ? `; ${wrong[0]}` : ""}`);
  // (every program with time, and one of four of the others)
  const some = ps.filter((p, i) => timed(p) || i % 4 === 0), both = some.flatMap((p) => { const e = selfChecked(check, p, 150, undefined, true); return e ? [`${p.name}: ${e.slice(0, 300)}`] : []; });
  line(!both.length, `with the self-check of the encoding at once, the same output: ${some.length} programs${both.length ? `; ${both[0]}` : ""}`);
}

{
  // a step past the limit of runs: the self-check lists each state before the search does, and the search gives the limit
  const two = load("two conversations, an aggregate with two calls", sub(worker(R, "  property p: at_most 9 ok(_) is true\n", "", MAX2), ["type Body = opaque", "type Body = int[0..0]"], ["external ok(b: Body): bool", "external ok(k: MsgKey): bool"]),
    handler("if size(held) < 2 or m in held { held[m] = { n: 0 } }  if exists x in held: (ok(x) and false) { }", "  var held: map MsgKey -> { n: int[0..1] } max 2\n"));
  const got = (["0", "1"] as const).map((self) => {
    if (self === "1") process.env.VIZ_SELFCHECK_BROKERS = "1";
    try { const r = check(two.svc, two.comp, { brokers: "native", stepRuns: 3 }); return JSON.stringify(r); } catch (e) { return (e as Error).message; } finally { delete process.env.VIZ_SELFCHECK_BROKERS; }
  });
  line(got[0] === got[1] && got[0].includes('"limit.step_runs"'), `a step past the limit of runs, with the self-check and without: ${got[0] === got[1] ? "one result" : got[1].slice(0, 160)}`);
}

// ------------------------------------------------------------------ G5
/** The native output with two workers and without, or null when it is one and the workers did expand states. */
function byWorkers(run: Check, p: Program, stats: typeof parStats): string | null {
  const chunks = stats.chunks, back = stats.fallbacks, a = JSON.stringify(run(p.svc, p.comp, { brokers: "native" })), b = JSON.stringify(run(p.svc, p.comp, { brokers: "native", workers: 2 }));
  if (stats.fallbacks !== back) return `the search fell back to one thread: ${stats.lastFallback.split("\n")[0].slice(0, 100)}`;
  if (stats.chunks === chunks) return "no state was sent to a worker";
  return a === b ? null : `with two workers ${b.slice(0, 90)}, without ${a.slice(0, 90)}`;
}
console.log("[G5: one output]");
if (!find) {
  const some = ["no reply, max 3", "table: always-nack worker, dead_letter 3, max 2", "two entries of a set with no name", "table: case broker, max 2"].map(by);
  const wrong = some.flatMap((p) => { const w = byWorkers(check, p, parStats); return w ? [`${p.name}: ${w}`] : []; });
  line(!wrong.length, `${some.length} programs: the same output twice, and with two workers${wrong.length ? `; ${wrong[0]}` : ""}`);
}

// ------------------------------------------------------------------ mutations
console.log("[mutations; each must fail on the program that it names]");
{
  const O = "check/broker-orbit.ts" as const, K = "check/keyed.ts" as const, B = "check/brokers.ts" as const, P = "check/par.ts" as const, S = "run/step.ts" as const;
  type Gate = "graph" | "pairs" | "modes" | "self" | "self, with workers" | "workers" | "accelerate" | "timeline" | "synthetic" | "bound" | "bound, with workers" | "everyOrder";
  const KEY = "JSON.stringify([service, component, ...layers],", OPTS = "noSplit: opts.noSplit, brokers: opts.brokers }";
  const FIND = "          if (!got && (mine || colls.size || orbit) && is(x)) got = x;";
  /** the workers have the search from its first states on, where the orders are tried */
  const SMALL: [string, string, typeof P] = ["serialBelow: 64, minChunk: 16", "serialBelow: 1, minChunk: 1", P];
  const M: (Mutation & { gate: Gate; by: string; max?: number })[] = [
    { name: "none (the control)", file: K, from: FIND, to: FIND, gate: "graph", by: "two ordered bodies held" },
    { name: "1: the first order, not the least", file: O, from: "if (k < least)", to: "if (k < least && !least)", gate: "graph", by: "no reply, max 3" },
    { name: "1: the first order, not the least, on the states made at random", file: O, from: "if (k < least)", to: "if (k < least && !least)", gate: "synthetic", by: "no reply, max 2" },
    { name: "an exchange that moves a name held elsewhere", file: O, from: "else if (this.fixed.has(x)) return false;", to: "", gate: "synthetic", by: "no reply, max 2" },
    { name: "an exchange that does not read the other conversations", file: O, from: "return same(all, (e) => e.names, (e, f) => [e.color, e.names.map(f)])\n      &&", to: "return", gate: "synthetic", by: "no reply, max 2" },
    { name: "an exchange that moves the others of the tie taken for one of two only", file: O, from: "rest.swaps(cell[i - 1], e, xs, true)", to: "rest.swaps(cell[i - 1], e, xs)", gate: "synthetic", by: "no reply, max 2" },
    { name: "an exchange that does not read the memo", file: O, from: "same(this.s.px ?? [],", to: "same([] as NonNullable<State[\"px\"]>,", gate: "synthetic", by: "no reply, max 2" },
    { name: "an exchange that does not read the used keys", file: O, from: "(this.s.uk ?? []).every(", to: "([] as NonNullable<State[\"uk\"]>).every(", gate: "synthetic", by: "no reply, max 2" },
    { name: "two places of one name exchanged with two names", file: O, from: "if ((to.has(x) && to.get(x) !== y) || (to.has(y) && to.get(y) !== x)) return false;", to: "", gate: "synthetic", by: "no reply, max 2" },
    { name: "the first conversation of a tie only is tried", file: O, from: "if (tries.some((x) => rest.swaps(x, e, xs))) continue;", to: "if (tries.length) continue;", gate: "synthetic", by: "no reply, max 2" },
    { name: "the names told apart by their number", file: O, from: "`${typeof x} ${known.get(x) ?? \"\"}`", to: "`${x}`", gate: "synthetic", by: "no reply, max 2" },
    { name: "the colors are not numbered again after a split", file: O, from: "  recolor(es, () => \"\");\n", to: "", gate: "pairs", by: "no reply, max 2" },
    { name: "the bound is not kept", file: O, from: "if (++tried > orbitHooks.limit)", to: "if (++tried > orbitHooks.limit && !tried)", also: [["limit: 120", "limit: 1"]], gate: "bound", by: "no reply, max 3" },
    { name: "the result does not say that the bound was passed", file: "check/explore.ts", from: "service, impl, opts, gaveUp);", to: "service, impl, opts);", also: [["limit: 120", "limit: 1", O]], gate: "bound", by: "no reply, max 3" },
    { name: "the search that runs again after a violation has the layer", file: K, from: "accelerate: false, brokers: undefined, discrete", to: "accelerate: false, discrete", gate: "accelerate", by: "a timer that starts itself again, violated" },
    { name: "the search that runs again after a budget has the layer", file: K, from: "accelerate: false, brokers: undefined, stats", to: "accelerate: false, stats", gate: "accelerate", by: "a timer that starts itself again, violated" },
    { name: "a timeline taken as accelerated", file: B, from: "(service.time || component?.clocks?.length) ?", to: "timeOf(service, component) ?", workers: true, gate: "timeline", by: "a timeline, opaque bodies" },
    { name: "natively, a spent budget is a proof", file: K, from: "    if (over) return stopped(budgetResult());\n    return null;\n  };", to: "    if (over) return orbit ? { result: \"proved\", states: count(), transitions } as never : stopped(budgetResult());\n    return null;\n  };", gate: "modes", max: 100, by: "brokers.ts: a broker port and a plain one" },
    { name: "natively, a goal never reached is a proof", file: K, from: "if (missing.length) {", to: "if (missing.length && !orbit) {", gate: "modes", by: "two goals never reached" },
    { name: "natively, the last goal never reached is named", file: K, from: "const g = missing[0]", to: "const g = missing[orbit ? missing.length - 1 : 0]", gate: "modes", by: "two goals never reached" },
    { name: "natively, a cut names another external", file: K, from: "if (firstCut) return { ...cutResult(firstCut,", to: "if (firstCut) return { ...cutResult(orbit ? firstCut.replace(\"the call \", \"the call x\") : firstCut,", gate: "modes", by: "a run cut at its 13th result" },
    { name: "natively, a program with a timeline is proved at once", file: K, from: "  if (!timed) internState(stands(init), -1, 0);\n", to: "  if (orbit && lined) return { result: \"proved\", states: 0, transitions: 0 } as never;\n  if (!timed) internState(stands(init), -1, 0);\n", gate: "modes", by: "a timeline, two Nacks" },
    { name: "natively, a program with a date clock is proved at once", file: K, from: "  if (!timed) internState(stands(init), -1, 0);\n", to: "  if (orbit && sem.clocks) return { result: \"proved\", states: 0, transitions: 0 } as never;\n  if (!timed) internState(stands(init), -1, 0);\n", gate: "modes", by: "a date clock, two Nacks" },
    { name: "natively, a program with time stops at once", file: K, from: "  if (!timed) internState(stands(init), -1, 0);\n", to: "  if (orbit && timed) return budgetResult();\n  if (!timed) internState(stands(init), -1, 0);\n", gate: "modes", by: "a timer beside the port" },
    { name: "natively, everyOrder is not read", file: K, from: "let everyOrder = !!opts.everyOrder;", to: "let everyOrder = !!opts.everyOrder && !opts.brokers;", gate: "everyOrder", by: "a loop whose order does not matter" },
    { name: "a rule that reads the place of a conversation, with workers", file: S, from: "for (const c of cs) if (!this.nameless(i, c) && this.again(", to: "for (const c of cs.slice(0, 1)) if (!this.nameless(i, c) && this.again(", workers: true, gate: "self, with workers", by: "table: case broker, max 2" },
    { name: "2: the signature names the values as the stored order does", file: O, from: 'x[0] === "#" ? "#"', to: 'x[0] === "#" ? x', also: [["return JSON.stringify([c.mv,", "return JSON.stringify([c.k, c.mv,"]], gate: "graph", by: "no reply, max 2" },
    { name: "the signature without the mark of a message given up", file: O, from: ", c.gu ?? 0]", to: "]", gate: "synthetic", by: "no reply, max 2" },
    { name: "7: the rebuild takes any edge", file: K, from: FIND, to: "          if (!got && mine) got = x;", gate: "modes", by: "a state's violation and a step's at one level (9 then 10)" },
    { name: "the rebuild compares the state, and not the one of its orbit", file: K, from: "return sameAs(stands(x.n), id);", to: "return sameAs(x.n, id);", gate: "modes", by: "two entries of a set with no name" },
    { name: "with time, the state stored is not the one of its orbit", file: K, from: "return orbit ? { ...c, state: orbit(c.state) } : c;", to: "return c;", gate: "self", by: "a timer beside the port" },
    { name: "the states of the search that stopped at the bound are left", file: "check/explore.ts", from: "    opts.discrete?.clear();\n", to: "", also: [["limit: 120", "limit: 1", O]], gate: "bound", by: "no reply, max 3, with a timer" },
    { name: "the rebuild takes the edge of the same number only", file: K, from: FIND, to: "          if (!got && (mine || colls.size) && is(x)) got = x;", gate: "modes", by: "a state's violation and a step's at one level (10 then 9)" },
    { name: "the time of the search that stopped is left out", file: "check/explore.ts", from: "if (r.ms !== undefined) r.ms = Date.now() - t0;", to: "", also: [["limit: 120", "limit: 1", O]], gate: "bound", by: "no reply, max 3" },
    { name: "none (the bound at 2, met by a worker)", file: O, from: "limit: 120", to: "limit: 2", also: [SMALL], workers: true, gate: "bound, with workers", by: "no reply, max 3" },
    { name: "a worker passes the bound without a word", file: O, from: "if (++tried > orbitHooks.limit)", to: "if (++tried > orbitHooks.limit && isMainThread)", also: [SMALL, ["limit: 120", "limit: 2"], ["export class OrbitBound", "import { isMainThread } from \"node:worker_threads\";\nexport class OrbitBound"]], workers: true, gate: "bound, with workers", by: "no reply, max 3" },
    { name: "none (the control, with workers)", file: P, from: KEY, to: KEY, workers: true, gate: "workers", by: "table: case broker, max 2" },
    { name: "13: the workers' key and options without the mode", file: P, from: KEY, to: "JSON.stringify([service, component],", also: [[OPTS, "noSplit: opts.noSplit }"]], workers: true, gate: "workers", by: "table: case broker, max 2" },
    { name: "the workers' options without the mode, which the key refuses", file: P, from: OPTS, to: "noSplit: opts.noSplit }", workers: true, gate: "workers", by: "table: case broker, max 2" },
    { name: "only the first of the answers taken first is offered", file: S, from: "if (all.length) return all;", to: "if (all.length) return all.filter((x) => (x as { key?: unknown }).key === (all[0] as { key?: unknown }).key);", gate: "self", by: "Ack and Nack: one step answers two jobs" },
    { name: "the rebuild does not look again in the stored order", file: K, from: "if (r.got || !orbit || !cur.dd?.length) return r;", to: "return r;", gate: "modes", max: 20_000, by: "records: jobs refused in the order ftfff" },
    { name: "the rebuild leaves the conversations in the stored order", file: K, from: "return { ...s, got: { ...s.got, n: inOrderOf(s.got.n, ran) } };", to: "return s;", also: [["cur = inOrderOf(cur, ran);", ""], ["raw = inOrderOf(raw, ran);", ""]], gate: "modes", max: 20_000, by: "records: a job kept, and five refused in the order ftfff" },
    { name: "the self-check reads the order of the records", file: K, from: "canonical(recordsInOrder(n, colls, owidth), colls, owidth).key", to: "canonical(n, colls, owidth).key", gate: "self", by: "records: jobs refused in the order ffftf" },
    { name: "15: raw ordered values in the signature", file: O, from: '? `~${rank(x)}`', to: "? x", gate: "graph", by: "two ordered bodies held" },
    { name: "a rule that reads the place of a conversation", file: S, from: "for (const c of cs) if (!this.nameless(i, c) && this.again(", to: "for (const c of cs.slice(0, 1)) if (!this.nameless(i, c) && this.again(", gate: "self", by: "table: case broker, max 2" },
  ];
  const fails = (gate: Gate, p: Program, run: Check, make?: typeof arranger, stats = parStats, max = 2_000): string | null => {
    switch (gate) {
      case "graph": { const r = onGraph(p, find ? 250 : 3_000, make); return r ? r.bad : find ? null : "too many nodes"; }
      case "modes": return modes(run, p, { maxStates: find ? 1_200 : max });
      case "self": return selfChecked(run, p, find ? 120 : 400);
      // (a self-check that the workers' states escape finds nothing here)
      case "self, with workers": return selfChecked(run, p, 3_000, 2);
      case "workers": return byWorkers(run, p, stats);
      case "accelerate": { for (const max of [1_500, ...Array.from({ length: 50 }, (_x, i) => 10 + i)]) { const w = accelerated(run, p, max).bad; if (w) return `up to ${max} states: ${w}`; } return null; }
      case "timeline": return timeline(run, p, stats);
      case "pairs": return pairs(make ?? arranger);
      case "synthetic": { for (let i = 0; i < SYNTHETIC; i++) { const w = synthetic(i, make ?? arranger); if (w) return `state ${i}: ${w}`; } return null; }
      case "bound": { if (run !== check) return bounded(run, p); const was = orbitHooks.limit; orbitHooks.limit = 1; try { return bounded(run, p); } finally { orbitHooks.limit = was; } }
      // (the hook of this process is not the workers': only a copy with another limit shows it)
      case "bound, with workers": { if (run === check) return null; const redone = stats.redone, w = bounded(run, p, { workers: 2 }); return w ?? (stats.redone === redone ? "no worker met the bound" : null); }
      case "everyOrder": { const e = orderly(run, p, 3_000); return e[0] === e[1] && e[0] ? null : `the option changes the reference: ${e[0]}, the native search: ${e[1]}`; }
    }
  };
  const gates = [...new Map(M.map((m) => [`${m.gate} ${m.by} ${m.max}`, m])).values()];
  const sound = find ? [] : gates.flatMap((m) => { const t = Date.now(), w = fails(m.gate, by(m.by), check, undefined, parStats, m.max); if (Date.now() - t > 5_000) console.log(`       (${m.gate}, ${m.by}: ${Math.round((Date.now() - t) / 1000)} s)`); return w ? [`${m.by}: ${w}`] : []; });
  line(!sound.length && gates.length > 20, `the code as it is passes the gate of every mutation${sound.length ? `; ${sound[0].slice(0, 300)}` : ""}`);
  await eachMutant(M.filter((m) => !find || !/^(none|2:|a rule|an exchange|two places|the first conv|the names|1: the first order, not the least, on)/.test(m.name)), async (m, run, loadFile) => {
    const { gate, by: name, max } = m as (typeof M)[number], par = (await loadFile(P)) as { parStats: typeof parStats; disposePools(): void }, stats = par.parStats, make = ((await loadFile(O)) as { arranger: typeof arranger }).arranger;
    if (find) {
      const hits = [...directed, ...programs, ...random.map((x) => x.p)].filter((p) => { if ((gate === "graph" && timed(p)) || (gate === "workers" && !/two entries|case broker, max 2|past the Ack/.test(p.name))) return false; try { return fails(gate, p, run, make, stats) !== null && fails(gate, p, check) === null; } catch { return true; } }).map((p) => p.name);
      par.disposePools();
      console.log(`  FIND ${m.name} (${gate}): ${hits.length} programs: ${hits.slice(0, 12).join("; ")}`);
      return;
    }
    let bad: string | null;
    try { bad = fails(gate, by(name), run, make, stats, max); } catch (e) { bad = (e as Error).message; }
    par.disposePools(); // (its workers hold the copy's files)
    const control = m.name.startsWith("none");
    line((bad === null) === control, `${m.name}: ${control ? "passes" : bad === null ? "NOT FOUND" : `fails '${name}' (${gate}): ${bad.slice(0, 130)}`}`);
  }, true);
}
console.log(failures ? `${failures} FAILED, ${passes} passed` : `all ${passes} checks passed`);
process.exitCode = failures ? 1 : 0;
