// Item 3, milestone M2 (docs/design/item3-proof.md, sections 6, 9 and 14): layer B, which stores one state for all the orders
// of a broker port's conversations (src/check/broker-orbit.ts).
//   G3      Theorem B on whole graphs: the map from a state to its representative is a bisimulation from the reference's graph
//           to the native one, which has one node for each orbit, in F9 and in F9'
//   G4      Lemma B1 at every state: the conversations reversed, the same futures; by the explorer on those graphs, and by the
//           checker itself (VIZ_SELFCHECK_BROKERS), with time as well
//   G1, G2  the checker in both modes, on the corpus and on random programs: the same result; every counterexample of the native
//           mode replayed by `viz run`; a violation found at the reference's level; no more states when the graph is whole
//   G5      the same output from any order of the conversations, twice, and with two workers
//   builds  the counterexample's rebuild past a cut and by the pairs of 9.1
//   mutations 1, 2, 7, 13 and 15 of section 14, and more, each on the program that shows it (10 is in brokers-native.ts: G0)
//   tsx test/brokers-orbit.ts [--from N] [--count N] [--max-states N] [--nodes N]
import { arranger } from "../src/check/broker-orbit.js";
import type { CheckOptions } from "../src/check/explore.js";
import { check, runComponent } from "../src/check/oracle.js";
import { parStats } from "../src/check/par.js";
import type { SearchInfo } from "../src/check/brokers.js";
import type { State } from "../src/run/step.js";
import { type Program, brokerPrograms, corpus, handler, load, sub, withF9Prime, worker } from "./broker-corpus.js";
import { Explorer, compare, graph, listOf } from "./broker-explorer.js";
import { generateBroker } from "./broker-random.js";
import { type Mutation, eachMutant } from "./mutant.js";

//   --find   the mutations only, each on every program: prints the programs that show it
const find = process.argv.includes("--find"), args = process.argv.slice(2).filter((a) => a !== "--find"), opt = { from: 300_000, count: 110, "max-states": 1_500, nodes: 700 };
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
/** two first violations at one level, a state's (its read has no value) and a step's (a read action), met in another order */
const level = (p: number, q: number) => load(`a state's violation and a step's at one level (${p} then ${q})`,
  sub(worker(R, "  property c: after jobs!Nack never jobs@Inv\n", "", MAX2), ["type Body = opaque", "type Body = int[9..10]"], ["  message Job(b: Body)", "  read Inv: int[0..9]\n  message Job(b: Body)"]),
  handler(`if c == 0 { c = 1  f = b } else { if c == 1 { c = 2  if f == ${p} and b == ${q} { send jobs[m]!Nack }  if f == ${q} and b == ${p} { n = 0 } } }`, "  var n: int[0..1] = 1\n  var c: int[0..2] = 0\n  var f: Body = 9\n  read Inv = 1 / n\n"));
const directed: Program[] = [
  load("two entries of a set with no name", worker(R, "", "", MAX2), handler("if size(held) == 0 { add m to held  last = m } else { if size(held) == 1 { if m in held { } else { add m to held  last = m  send jobs[m]!Nack } } else { if last != none { last = none  send jobs[m]!Nack } else { send jobs[m]!Nack  send jobs[m]!Nack } } }", "  var last: MsgKey\n  var held: set MsgKey max 2\n")),
  load("a run cut in one order of a set", sub(worker(R, "", "", MAX2), ["type Body = opaque", "type Body = int[2..5]"], ["external ok(b: Body): bool", "external ok(n: int[0..12]): bool"]),
    handler(`if size(s) == 0 { if b == 5 { add b to s }  send jobs[m]!Nack } else { if size(s) == 1 { if b == 2 { add b to s }  send jobs[m]!Nack } else { seen = false  for x in s { if not seen { first = x  seen = true } }  if first == 5 { if ${THIRTEEN} { seen = true } }  send jobs[m]!Nack  send jobs[m]!Nack } }`, "  var s: set int[2..5] max 2\n  var seen: bool\n  var first: int[0..5] = 0\n")),
  level(9, 10), level(10, 9),
  load("ordered bodies", sub(worker(R), ["type Body = opaque", "type Body = ordered"]), handler("send jobs[m]!Ack")),
  load("two ordered bodies held", sub(worker(R, "", "", MAX2), ["type Body = opaque", "type Body = ordered"]), handler("")),
  load("the older conversation's Nack fails", worker(R, "  property p: at_most 1 jobs!Nack\n", "", MAX2), handler("if last == none { last = m } else { if last == m { send jobs[m]!Nack  send jobs[m]!Nack } else { send jobs[m]!Nack } }", "  var last: MsgKey\n")),
  load("dedup, two Nacks", worker(`${R}, dead_letter 2 on jobs`, "", "", "provides jobs: Deliver max 1 dedup"), handler("send jobs[m]!Nack")),
  load("one body, max 1", sub(worker(R), ["type Body = opaque", "type Body = int[0..0]"]), handler("send jobs[m]!Ack")),
  load("a timer beside the port", sub(worker(R, "", "", MAX2), ["type Body = opaque", "type Body = int[0..0]"], ["  external", "  time { timer lag 1ms }\n  external"]), "component W for Worker { timer T  on T { }  on jobs[m]?Job(b) { start T after 5ms  send jobs[m]!Ack } }"),
  load("a timeout in the contract", sub(worker(R, "", "", MAX2), ["type Body = opaque", "type Body = int[0..0]"], ["Ready   ? Job  -> Working", "Ready   ? Job  -> Working\n    Working after 10ms ! Nack -> Done"], ["  external", "  time { timer lag 1ms }\n  external"]), handler("")),
];
const by = (name: string): Program => { const p = [...directed, ...programs].find((x) => x.name === name); if (!p) throw new Error(`no program is named '${name}'`); return p; };
const programs = [...corpus().filter((p) => p.service.broker), ...brokerPrograms()];
const random = Array.from({ length: opt.count }, (_x, i) => generateBroker(opt.from + i)).map((g) => ({ g, p: load(`random program ${g.seed}`, g.svc, g.comp) }));
const timed = (p: Program) => !!p.service.time;

// ------------------------------------------------------------------ G3, G4, G5 on the graphs
/** Other orders of the conversations of the ports `on`, one port at a time: reversed, and turned by one. */
const turned = (s: State, on: readonly number[]): State[] => s.cv!.flatMap((cs, i) => (cs.length < 2 || !on.includes(i) ? [] : [[...cs].reverse(), [...cs.slice(1), cs[0]]].map((row) => ({ ...s, cv: s.cv!.map((y, j) => (j === i ? row : y)) }))));
/** `s` with other names: the opaque values in reverse, and the ordered ones moved up by 1 to 9, which keeps their order and not
 *  that of their texts ("~10" is before "~8"). */
const renamed = (s: State): State[] => {
  const t = JSON.stringify(s), top = Math.max(0, ...[...t.matchAll(/#(\d+)/g)].map((m) => Number(m[1])));
  const back = t.replace(/#(\d+)/g, (_m, x: string) => `#${top + 1 - Number(x)}`);
  return [back, ...(new Set(t.match(/~\d+/g)).size > 1 ? Array.from({ length: 9 }, (_x, k) => t.replace(/~(\d+)/g, (_m, x: string) => `~${Number(x) + k + 1}`)) : [])].map((x) => JSON.parse(x) as State);
};
/** What is wrong with layer B on the graph of `p`, or null; the graph's size and the native one's. `make`: the arranger. */
function onGraph(p: Program, max: number, make = arranger): { nodes: number; native: number; bad: string | null } | null {
  const x = new Explorer(p), a = graph(x, max);
  if (!a) return null;
  const rho = (s: State) => x.rho(s, make), at = (k: string) => JSON.parse(k) as State;
  const b = graph(x, max, (_k, s) => listOf(x, s, rho));
  const all = { nodes: a.keys.length, native: b?.keys.length ?? 0 };
  if (!b) return { ...all, bad: "the native graph is the larger" };
  let bad = compare(a, b, (k) => rho(at(k)));
  if (!bad && b.keys.length !== new Set(a.keys.map((k) => x.orbit(at(k)))).size) bad = `${b.keys.length} nodes, not one for each orbit`;
  for (const k of a.keys) {
    if (bad) break;
    const s = at(k), e = x.equivariant(s), own = rho(s), t = [...turned(s, x.nb), ...renamed(s)].find((u) => rho(u) !== own);
    bad = e ? `Lemma B1 at ${k}: ${e}` : t ? `Lemma B2: another representative for ${JSON.stringify(t)}, of the orbit of ${k}` : null;
  }
  return { ...all, bad };
}
console.log(`[G3, G4 and G5 on whole graphs up to ${opt.nodes} nodes]`);
if (!find) {
  const sum = (ps: readonly Program[], what: string, least: number) => {
    let graphs = 0, nodes = 0, native = 0;
    const wrong: string[] = [];
    for (const p of ps) {
      if (timed(p) || !new Explorer(p).hasB) continue;
      const r = onGraph(p, opt.nodes);
      if (!r) continue;
      graphs++; nodes += r.nodes; native += r.native;
      if (r.bad) wrong.push(`${p.name}: ${r.bad}`);
    }
    line(!wrong.length && graphs >= least && native < nodes, `${what}: ${graphs} graphs, ${nodes} nodes and ${native} in the native ones${wrong.length ? `; ${wrong[0].slice(0, 400)}` : ""}`);
  };
  sum([...directed, ...programs], "the corpus", 14);
  sum(random.map((x) => x.p), "random programs", Math.floor(opt.count / 10));
  const parts = { acked: "taken", counts: "deliveries" } as const;
  sum(Array.from({ length: Math.ceil(opt.count / 2) }, (_x, i) => generateBroker(opt.from + 50_000 + i, { time: 0, loss: 0.8, small: true })).map((g) => withF9Prime(load(`random program ${g.seed}`, g.svc, g.comp), parts)), "random programs with F9'", Math.floor(opt.count / 10));
}

// ------------------------------------------------------------------ G1, G2: the checker in both modes
const isBudget = (r: Result) => r.result === "inconclusive" && r.cut === undefined, isGoal = (r: Result) => r.result === "violation" && r.kind === "unreachable_goal";
/** The level of the node where a violation without time was found (3.1): that of the state that fails, or of the state before the
 *  step that does. */
const levelOf = (r: Extract<Result, { result: "violation" }>) => r.steps.length - 1 - (r.kind === "obligation" || r.kind === "deadlock" || (r.kind === "runtime_error" && r.detail.startsWith("in this state")) ? 0 : 1);
/** What differs between the modes that must not, or null; and what was met. */
function modes(run: Check, p: Program, opts: CheckOptions, met?: (what: string) => void): string | null {
  const r = run(p.svc, p.comp, opts) as Result, b = run(p.svc, p.comp, { ...opts, brokers: "native" }) as Result;
  if (r.result === "error" || b.result === "error") return `an error: ${JSON.stringify(r.result === "error" ? r.errors : b)}`;
  if (!b.search!.ports!.some((x) => x.layers.includes("B"))) { met?.("no layer"); return JSON.stringify({ ...b, search: undefined }) === JSON.stringify(r) ? null : "no layer, and another output"; }
  if (b.result === "violation" && !isGoal(b)) {
    const w = runComponent(p.svc, p.comp, { trace: b.steps }) as Result;
    if (w.result !== "violation" || w.kind !== b.kind || w.property !== b.property) return `viz run does not replay the native counterexample of ${b.kind} (${w.result})`;
  }
  if (isBudget(r)) { met?.("a budget spent by the reference"); return null; }
  if (isBudget(b)) return timed(p) ? null : "a budget spent by the native search only";
  if (r.result !== b.result || isGoal(r) !== isGoal(b)) return `${r.result}, and natively ${b.result}`;
  met?.(isGoal(r) ? "unreachable goal" : r.result === "inconclusive" ? "a cut" : r.result);
  if (r.result === "violation" && b.result === "violation" && !isGoal(r)) {
    if (r.kind !== b.kind || r.property !== b.property) met?.("another violation of the same level");
    return timed(p) || levelOf(r) === levelOf(b) ? null : `a violation at level ${levelOf(r)}, and natively at ${levelOf(b)}`;
  }
  // (with time a zone inside a stored one is not stored, so the count depends on the order of the search: section 6)
  if (b.states > r.states && !timed(p)) return `${r.states} states, and natively ${b.states}`;
  if (b.states < r.states) met?.("fewer states");
  return null;
}
console.log(`[G1 and G2: the checker in both modes, up to ${opt["max-states"]} states]`);
if (!find) {
  const over = (ps: readonly Program[], what: string, want: string[]) => {
    const seen = new Map<string, number>(), wrong: string[] = [];
    for (const p of ps) { const d = modes(check, p, { maxStates: opt["max-states"] }, (w) => seen.set(w, (seen.get(w) ?? 0) + 1)); if (d) wrong.push(`${p.name}: ${d}`); }
    line(!wrong.length && want.every((w) => seen.has(w)), `${what}: ${ps.length} programs (${[...seen].map(([k, n]) => `${k} ${n}`).join(", ")})${wrong.length ? `; ${wrong.slice(0, 3).join("; ").slice(0, 500)}` : ""}`);
  };
  over([...directed, ...programs], "the corpus", ["proved", "violation", "fewer states", "another violation of the same level"]);
  over(random.map((x) => x.p), "random programs", ["proved", "violation", "a cut", "fewer states"]);
  const steps = [level(9, 10), level(10, 9)].map((p) => [undefined, "native" as const].map((brokers) => { const r = check(p.svc, p.comp, { brokers }) as Result; return r.result === "violation" ? `${r.kind} ${r.steps.length - 1}` : r.result; }).join(" / "));
  line(steps.join("; ") === "property 5 / runtime_error 4; runtime_error 4 / property 5", `at one level, the reported violation and the length of its counterexample may differ by one step: ${steps.join("; ")}`);
  const T = by("a timer beside the port"), a = check(T.svc, T.comp, { accelerate: true }) as Result, b = check(T.svc, T.comp, { accelerate: true, brokers: "native" }) as Result;
  line(JSON.stringify({ ...b, search: undefined }) === JSON.stringify(a) && b.search!.ports![0].failed[0].condition === "NB" && b.search!.ports![0].failed[0].reason.includes("--accelerate"), `with --accelerate no layer is on (${b.search!.ports![0].failed[0].reason})`);
}
console.log("[the builds of a counterexample, with layer B]");
if (!find) for (const [name, pairs] of [["two entries of a set with no name", true], ["a run cut in one order of a set", false]] as const) {
  const p = by(name), stats: CheckOptions["stats"] = {}, r = check(p.svc, p.comp, { brokers: "native", stats }) as Result;
  line(r.result === "violation" && stats.pairs === pairs && modes(check, p, {}) === null, `${name}: ${pairs ? "by the pairs of 9.1" : "every run past a cut listed"} (${r.result})`);
}

// ------------------------------------------------------------------ G4 by the checker
/** The checker's own test of Lemma B1 at every state it expands: null, or what it says. */
function selfChecked(run: Check, p: Program, max: number): string | null {
  process.env.VIZ_SELFCHECK_BROKERS = "1";
  try { run(p.svc, p.comp, { brokers: "native", maxStates: max }); return null; } catch (e) { return (e as Error).message; } finally { delete process.env.VIZ_SELFCHECK_BROKERS; }
}
console.log("[G4: the checker's self-check of Lemma B1]");
if (!find) {
  const ps = [...directed, ...programs, ...random.map((x) => x.p)], wrong = ps.flatMap((p) => { const e = selfChecked(check, p, 250); return e ? [`${p.name}: ${e.slice(0, 300)}`] : []; });
  line(!wrong.length, `${ps.length} programs, ${ps.filter(timed).length} with time${wrong.length ? `; ${wrong[0]}` : ""}`);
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
  const some = ["examples/queue-worker/component.viz", "brokers.ts: a redelivery past the Ack", "two entries of a set with no name", "table: case broker, max 2"].map(by);
  const wrong = some.flatMap((p) => { const w = byWorkers(check, p, parStats); return w ? [`${p.name}: ${w}`] : []; });
  line(!wrong.length, `${some.length} programs: the same output twice, and with two workers${wrong.length ? `; ${wrong[0]}` : ""}`);
}

// ------------------------------------------------------------------ mutations
console.log("[mutations; each must fail on the program that it names]");
{
  const O = "check/broker-orbit.ts" as const, K = "check/keyed.ts" as const, B = "check/brokers.ts" as const, P = "check/par.ts" as const, S = "run/step.ts" as const;
  type Gate = "graph" | "modes" | "self" | "workers";
  const KEY = "JSON.stringify([service, component, ...layers],", OPTS = "noSplit: opts.noSplit, brokers: opts.brokers }";
  const FIND = "          if (!got && (mine || colls.size || orbit) && is(x)) got = x;";
  const M: (Mutation & { gate: Gate; by: string })[] = [
    { name: "none (the control)", file: K, from: FIND, to: FIND, gate: "graph", by: "two ordered bodies held" },
    { name: "1: the first order, not the least", file: O, from: "if (t < least)", to: "if (t < least && !least)", gate: "graph", by: "brokers.ts: always Ack" },
    { name: "2: the signature names the values as the stored order does", file: O, from: 'x[0] === "#" ? "#"', to: 'x[0] === "#" ? x', also: [["return JSON.stringify([c.mv,", "return JSON.stringify([c.k, c.mv,"]], gate: "graph", by: "examples/queue-worker/component-always-nack.viz" },
    { name: "7: the rebuild takes any edge", file: K, from: FIND, to: "          if (!got && mine) got = x;", gate: "modes", by: "a state's violation and a step's at one level (9 then 10)" },
    { name: "the rebuild takes the edge of the same number only", file: K, from: FIND, to: "          if (!got && (mine || colls.size) && is(x)) got = x;", gate: "modes", by: "a state's violation and a step's at one level (10 then 9)" },
    { name: "none (the control, with workers)", file: P, from: KEY, to: KEY, workers: true, gate: "workers", by: "table: case broker, max 2" },
    { name: "13: the workers' key and options without the mode", file: P, from: KEY, to: "JSON.stringify([service, component],", also: [[OPTS, "noSplit: opts.noSplit }"]], workers: true, gate: "workers", by: "table: case broker, max 2" },
    { name: "the workers' options without the mode, which the key refuses", file: P, from: OPTS, to: "noSplit: opts.noSplit }", workers: true, gate: "workers", by: "table: case broker, max 2" },
    { name: "15: raw ordered values in the signature", file: O, from: '? `~${rank(x)}`', to: "? x", gate: "graph", by: "two ordered bodies held" },
    { name: "a rule that reads the place of a conversation", file: S, from: "for (const c of cs) if (c.rd && !c.ci.length", to: "for (const c of cs.slice(0, 1)) if (c.rd && !c.ci.length", gate: "self", by: "table: case broker, max 2" },
  ];
  const fails = (gate: Gate, p: Program, run: Check, make?: typeof arranger, stats = parStats): string | null => {
    switch (gate) {
      case "graph": { const r = onGraph(p, find ? 250 : 3_000, make); return r ? r.bad : find ? null : "too many nodes"; }
      case "modes": return modes(run, p, { maxStates: find ? 1_200 : 20_000 });
      case "self": return selfChecked(run, p, find ? 120 : 400);
      case "workers": return byWorkers(run, p, stats);
    }
  };
  const sound = find ? [] : M.flatMap((m) => { const w = fails(m.gate, by(m.by), check); return w ? [`${m.by}: ${w}`] : []; });
  line(!sound.length, `the code as it is passes the gate of every mutation${sound.length ? `; ${sound[0].slice(0, 300)}` : ""}`);
  await eachMutant(M.filter((m) => !find || !/^(none|2:|a rule)/.test(m.name)), async (m, run, loadFile) => {
    const { gate, by: name } = m as (typeof M)[number], par = (await loadFile(P)) as { parStats: typeof parStats; disposePools(): void }, stats = par.parStats, make = ((await loadFile(O)) as { arranger: typeof arranger }).arranger;
    if (find) {
      const hits = [...directed, ...programs, ...random.map((x) => x.p)].filter((p) => { if ((gate === "graph" && timed(p)) || (gate === "workers" && !/two entries|case broker, max 2|past the Ack/.test(p.name))) return false; try { return fails(gate, p, run, make, stats) !== null && fails(gate, p, check) === null; } catch { return true; } }).map((p) => p.name);
      par.disposePools();
      console.log(`  FIND ${m.name} (${gate}): ${hits.length} programs: ${hits.slice(0, 12).join("; ")}`);
      return;
    }
    let bad: string | null;
    try { bad = fails(gate, by(name), run, make, stats); } catch (e) { bad = (e as Error).message; }
    par.disposePools(); // (its workers hold the copy's files)
    const control = m.name.startsWith("none");
    line((bad === null) === control, `${m.name}: ${control ? "passes" : bad === null ? "NOT FOUND" : `fails '${name}' (${gate}): ${bad.slice(0, 130)}`}`);
  }, true);
}
console.log(failures ? `${failures} FAILED, ${passes} passed` : `all ${passes} checks passed`);
process.exitCode = failures ? 1 : 0;
