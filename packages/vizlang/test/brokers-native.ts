// Item 3 (docs/design/item3-proof.md): the mode `--brokers`, the conditions NB and NC, the explorer that measures the
// layers, and the graph comparison of G3 (milestone M1). Layer B itself (M2) is tested by test/brokers-orbit.ts.
//   G0      a program for each way to fail a condition of section 2.2 and one that meets it: the result names the condition,
//           and what the port is searched by; a mutation for each test of src/check/brokers.ts fails a case
//   modes   every program of the corpus gives the same result, `search` apart, in the reference mode and without the option,
//           and in the native mode when no port has a layer
//   table   the counts of section 1.3, by the explorer (its small rows here, every row by test/broker-measure.ts)
//   G3      `R` against itself: the explorer's graph is compared with the one the checker's own successor lists give;
//           graphs changed in one place are refused
//   tsx test/brokers-native.ts [--all]     (--all: G3 up to 100,000 nodes, as the gate says; by default 3,000)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type * as Brokers from "../src/check/brokers.js";
import { type CheckOptions, type CheckResult, explore } from "../src/check/explore.js";
import { DslComponent } from "../src/check/impl.js";
import { exploreKeyed } from "../src/check/keyed.js";
import { check, key, met as columns } from "./search-alone.js";
import type { ParWorkerApi } from "../src/check/par.js";
import { renderText } from "../src/text.js";
import type { State } from "../src/run/step.js";
import { STD, brokerPrograms, corpus, handler, load, sub, worker, type Program } from "./broker-corpus.js";
import { Explorer, compare, graph, measure, verdictOf, type Graph } from "./broker-explorer.js";
import { eachMutant } from "./mutant.js";
import { checkNames } from "./names.js";


const args = process.argv.slice(2);
for (const a of args) if (a !== "--all") throw new Error(`brokers-native: unknown option '${a}'`);
const G3_NODES = args.includes("--all") ? 100_000 : 3_000;
let failures = 0, passes = 0;
const line = (ok: boolean, what: string) => { if (ok) passes++; else failures++; console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`); };

// ------------------------------------------------------------------ G0
/** A program, and the conditions its port `jobs` fails, in order. */
interface Case { name: string; svc: string; comp: string; fails: string[] }
const ACK = handler("send jobs[m]!Ack");
const R = "redeliver on jobs";
/** the worker with a changed contract, or another port and its handler */
const contract = (...pairs: [string, string][]) => sub(worker(R), ...pairs);
/** the same with a property that the first reply violates: for the programs whose search does not end (f9-redelivery-proof.md, J2 and J3) */
const violated = (...pairs: [string, string][]) => sub(worker(R, "  property p: never jobs!Ack\n"), ...pairs);
const DELIVER = "contract Deliver {";
const TICK = `contract Tick { message Go  message Ok  queue 1  protocol { initial I  I ? Go -> I  I ! Ok -> I } }\n`;
const beside = (decl: string, port: string, rest = "") => sub(worker(R, "", `  ${port}\n${rest}`), ["service Worker {", `${decl}service Worker {`]);
const CLI = beside(TICK, "provides cli: Tick");
const cases: Case[] = [
  { name: "the std contract, a reply in its handler", svc: worker(R), comp: ACK, fails: [] },
  { name: "dead_letter too, replies nested in an if", svc: worker(`${R}, dead_letter 2 on jobs`), comp: handler("if ok(b) { send jobs[m]!Ack } else { send jobs[m]!Nack }"), fails: [] },
  { name: "other fields of Job, another name for it, queue 2", svc: contract(["message Job(b: Body)", "message Task(b: Body, n: int[0..1])"], ["? Job ", "? Task "], ["queue 1\n  protocol {\n    initial Ready", "queue 2\n  protocol {\n    initial Ready"]), comp: "component W for Worker { on jobs[m]?Task(b, n) { send jobs[m]!Ack } }", fails: [] },
  { name: "a per component", svc: worker(R, "", "", "provides jobs: Deliver"), comp: "component W for Worker per m: MsgKey { on jobs?Job(b) { send jobs!Ack } }", fails: [] },
  // NB, which NC needs: a timeout or an instant is time as well (c4), and a contract with a timeout is not Deliver
  { name: "NB: a timeout in the contract", svc: `${sub(STD, ["Ready   ? Job  -> Working", "Ready   ? Job  -> Working\n    Working after 10ms ! Nack -> Done"])}service Worker { provides jobs: Deliver max 1  time { timer lag 1ms }  faults { ${R} } }`, comp: ACK, fails: ["NB", "c4"] },
  { name: "NB: an instant in a message", svc: violated(["message Job(b: Body)", "message Job(b: Body, t: time[0ms..5ms])"], ["  external", "  time { timer lag 1ms }\n  external"]), comp: "component W for Worker { on jobs[m]?Job(b, t) { send jobs[m]!Ack } }", fails: ["NB", "c4"] },
  { name: "NB: a timeline value in a message", svc: contract(["message Job(b: Body)", "message Job(b: Body, h: H[0..1])"], ["type Body = opaque", "type Body = opaque\ntype H = timeline"]), comp: "component W for Worker { on jobs[m]?Job(b, h) { send jobs[m]!Ack } }", fails: ["NB", "c4"] },
  // c1
  { name: "c1: another state name", svc: contract(["Working", "Busy"]), comp: ACK, fails: ["c1"] },
  { name: "c1: a second Nack", svc: violated(["Working ! Nack -> Ready", "Working ! Nack -> Ready\n    Ready ! Nack -> Ready"]), comp: ACK, fails: ["c1"] },
  { name: "c1: Nack ends the conversation", svc: contract(["Working ! Nack -> Ready", "Working ! Nack -> Done"]), comp: ACK, fails: ["c1"] },
  { name: "c1: no Nack", svc: contract(["  message Ack\n  message Nack\n", "  message Ack\n"], ["\n    Working ! Nack -> Ready", ""]), comp: ACK, fails: ["c1"] },
  { name: "c1: a second message of the broker", svc: contract(["message Ack\n", "message Stop\n  message Ack\n"], ["Ready   ? Job  -> Working", "Ready   ? Job  -> Working\n    Ready   ? Stop -> Done"]), comp: ACK.replace(/\}\n$/, "  on jobs[m]?Stop { }\n}\n"), fails: ["c1"] },
  { name: "c1: Ack carries a value", svc: contract(["message Ack\n", "message Ack(ok: bool)\n"]), comp: handler("send jobs[m]!Ack(true)"), fails: ["c1"] },
  { name: "c1: a state more", svc: contract(["Working ! Nack -> Ready", "Working ! Nack -> Ready\n    Other ! Nack -> Ready"]), comp: ACK, fails: ["c1"] },
  { name: "c1: a conversation that opens again", svc: contract(["Working ! Nack -> Ready", "Working ! Nack -> Ready\n    Done ? Job -> Working"]), comp: ACK, fails: ["c1"] },
  // c2: each fault, a default budget, a budget of 0 and one on another port
  { name: "c2: loss on the port", svc: worker(`${R}, loss 1 on jobs`), comp: ACK, fails: ["c2"] },
  { name: "c2: loss any on the port", svc: sub(worker(`${R}, loss any on jobs`), ["type Body = opaque", "type Body = int[0..0]"]), comp: ACK, fails: ["c2"] },
  { name: "c2: dup on every port", svc: worker(`${R}, dup 1`), comp: ACK, fails: ["c2"] },
  { name: "c2: reorder on the port", svc: worker(`${R}, reorder 1 on jobs`), comp: ACK, fails: ["c2"] },
  { name: "c2: order none", svc: contract(["queue 1\n  protocol {\n    initial Ready", "queue 1\n  order none\n  protocol {\n    initial Ready"]), comp: ACK, fails: ["c2"] },
  { name: "c2 met: loss 0 on the port, loss 1 on another", svc: sub(CLI, [R, `${R}, loss 0 on jobs, dup 1 on cli`]), comp: ACK.replace(/\}\n$/, "  on cli?Go { }\n}\n"), fails: [] },
  // c3: replies only
  { name: "c3: a reply from another port's handler", svc: CLI, comp: "component W for Worker { var k: MsgKey  on jobs[m]?Job(b) { k = m }  on cli?Go { if k != none { send jobs[k]!Nack } } }", fails: ["c3"] },
  { name: "c3: a reply in another conversation", svc: sub(worker(R), ["max 1", "max 2"]), comp: "component W for Worker { var k: MsgKey  on jobs[m]?Job(b) { if k == none { k = m } else { send jobs[k]!Ack } } }", fails: ["c3"] },
  { name: "c3: a reply under a loop and an if, to an entry's key", svc: worker(R), comp: "component W for Worker { var s: set MsgKey max 1  on jobs[m]?Job(b) { for x in s { if ok(b) { send jobs[x]!Ack } } } }", fails: ["c3"] },
  { name: "c3 met: another port's handler sends on its own port", svc: CLI, comp: ACK.replace(/\}\n$/, "  on cli?Go { send cli!Ok }\n}\n"), fails: [] },
  // c4: time anywhere in the program
  { name: "c4: a timer", svc: contract(["  external", "  time { timer lag 1ms }\n  external"]), comp: ACK.replace("  on jobs", "  timer T\n  on T { }\n  on jobs"), fails: ["c4"] },
  { name: "c4: a timer that replies (c3 too)", svc: contract(["  external", "  time { timer lag 1ms }\n  external"]), comp: "component W for Worker { var k: MsgKey  timer T  on jobs[m]?Job(b) { k = m  start T after 5ms }  on T { if k != none { send jobs[k]!Ack } } }", fails: ["c3", "c4"] },
  { name: "c4: a date clock", svc: sub(worker(R), ["type Body = opaque", "type Body = opaque\ntype D = date 1d in @2026-01-01 .. @2026-01-02 zone +00:00"]), comp: "component W for Worker { var d: D  on jobs[m]?Job(b) { d = now(D)  send jobs[m]!Ack } }", fails: ["c4"] },
  { name: "c4: a timeline of the component", svc: sub(worker(R), ["type Body = opaque", "type Body = opaque\ntype H = timeline"]), comp: "component W for Worker { var h: H  on jobs[m]?Job(b) { h = now(H)  send jobs[m]!Ack } }", fails: ["c4"] },
  // c5: the pure externals of the program
  { name: "c5: a pure external over the body", svc: contract(["external ok(b: Body): bool", "external pure ok(b: Body): bool"]), comp: handler("if ok(b) { send jobs[m]!Ack } else { send jobs[m]!Nack }"), fails: ["c5"] },
  { name: "c5: a pure external over an ordered value", svc: contract(["external ok(b: Body): bool", "external pure ok(b: Q): bool"], ["type Body = opaque", "type Body = opaque\ntype Q = ordered"]), comp: ACK, fails: ["c5"] },
  { name: "c5 met: a pure external over an integer", svc: contract(["external ok(b: Body): bool", "external pure ok(b: int[0..3]): bool"]), comp: ACK, fails: [] },
];

console.log("[G0: the conditions NB and NC]");
const said = (B: typeof Brokers, p: Program, opts: { accelerate?: boolean } = {}) => JSON.stringify(B.brokerPorts(p.service, p.component, opts));
const real = await import("../src/check/brokers.js");
const programs: { c: Case; p: Program }[] = [];
const SMALL: CheckOptions = { maxStates: 2_000 };
const without = (r: object) => { const { search: _s, ...rest } = r as { search?: unknown }; return JSON.stringify(rest); };
/** Whether two results have one verdict, each by a search that ended. (That a violation is one of the program, and at one level, is
 *  tested by test/brokers-orbit.ts.) */
const sameResult = (a: CheckResult, b: CheckResult): boolean => verdictOf(a) !== null && verdictOf(a) === verdictOf(b) && (a.result !== "proved" || a.states > 1);
for (const c of cases) {
  let p: Program;
  try { p = load(c.name, c.svc, c.comp); } catch (e) { line(false, `${c.name}: ${(e as Error).message}`); continue; }
  programs.push({ c, p });
  const native = check(c.svc, c.comp, { ...SMALL, brokers: "native" }) as { search?: Brokers.SearchInfo };
  const port = native.search?.ports?.[0];
  const got = [...new Set((port?.failed ?? []).map((f) => f.condition))];
  const not = c.fails.includes("NB") ? "" : c.fails.length ? "B" : "B,C";
  const ok = native.search?.brokers === "native" && native.search.ports?.length === 1 && port!.port === "jobs" && got.join() === c.fails.join() && port!.failed.every((f) => f.reason.length > 0) &&
    sameResult(...(["native", undefined] as const).map((brokers) => check(c.svc, c.comp, { maxStates: 40_000, brokers }) as CheckResult) as [CheckResult, CheckResult]) && port!.searched_by === (not ? "native" : "reference") && port!.layers.join() === (not ? "B" : "") && port!.not_built.join() === (not === "B,C" ? "C" : "") && (not !== "" || without(native) === JSON.stringify(check(c.svc, c.comp, SMALL)));
  line(ok, `${c.name}: ${port ? port.failed.map((f) => `${f.condition}, ${f.reason}`).join("; ") || "meets NB and NC" : "no port"}`);
}
{
  const p = load("", worker(R), ACK);
  const foreign = real.brokerPorts(p.service, null)[0];
  line(foreign.failed.map((f) => f.condition).join() === "NB,c3" && !foreign.layers.length, `a component not written in the language: ${foreign.failed.map((f) => f.reason).join()}`);
  // a host's component in a search: `run` is its own, so nothing of it is read, and the search is the reference's
  const hosted = (search: typeof explore, D: typeof DslComponent): string | null => {
    const impl = () => { class Host extends D { } return new Host(p.component, p.service); };
    const own = search(p.service, new D(p.component, p.service), { ...SMALL, brokers: "native" }) as { search?: Brokers.SearchInfo }, native = search(p.service, impl(), { ...SMALL, brokers: "native" }) as { search?: Brokers.SearchInfo }, port = native.search!.ports![0];
    if (own.search!.ports![0].layers.join() !== "B") return "the language's own component has no layer";
    return port.layers.length || port.failed[0].condition !== "NB" || without(native) !== JSON.stringify(search(p.service, impl(), SMALL)) ? `the search of a host's component: ${JSON.stringify(port)}` : null;
  };
  const h = hosted(explore, DslComponent);
  line(h === null, `a search of a component not written in the language is the reference's${h ? `; ${h}` : ""}`);
  await eachMutant([{ name: "a host's component read as the language's own", file: "check/brokers.ts", from: "(isOwnComponent(impl) ? impl.declaration() : null)", to: "(isOwnComponent(impl) || impl ? impl.declaration() : null)" }], async (m, _run, loadFile) => {
    const w = hosted(((await loadFile("check/explore.ts")) as { explore: typeof explore }).explore, ((await loadFile("check/impl.ts")) as { DslComponent: typeof DslComponent }).DslComponent);
    line(w !== null, `${m.name}: ${w ? `fails: ${w.slice(0, 120)}` : "NOT FOUND"}`);
  }, true);
  const text = renderText(check(worker(`${R}, loss 1 on jobs`), ACK, { brokers: "native" }) as unknown as Record<string, unknown>);
  line(/brokers: native\n {4}jobs: searched by the native search; layers B\n {6}c2 fails: /.test(text), `the text output: ${text.split("\n").filter((l) => /brokers|jobs:|c2/.test(l)).map((l) => l.trim()).join(" / ")}`);
}

console.log("[G0: mutations of src/check/brokers.ts]");
{
  const file = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src/check/brokers.ts");
  const src = fs.readFileSync(file, "utf8");
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "viz-brokers-"));
  /** the program that must show a mutation: another one that does does not count */
  const by = (name: string): Program => { const x = programs.find(({ c }) => c.name === name); if (!x) throw new Error(`no program is named '${name}'`); return x.p; };
  const HOST: Program = { ...by("the std contract, a reply in its handler"), component: null as never }, TIMED = by("c4: a timer");
  const DROPPED: Record<string, string> = { "NB timeout": "NB: a timeout in the contract", "NB instant": "NB: an instant in a message", "c1 deliver": "c1: another state name", "c2 budget": "c2: loss on the port",
    "c2 order": "c2: order none", "c3 replies": "c3: a reply from another port's handler", "c4 time": "c4: a timer", "c5 pure": "c5: a pure external over the body" };
  // each condition's test dropped (NB's timeout is mutation 10 of section 14, c3 is 5, c5 is 14), then the parts of each
  for (const t of real.CONDITIONS) {
    const rest = real.CONDITIONS.filter((x) => x !== t);
    // (the last two are on no program of its own: a component not written in the language, and --accelerate)
    const [name, p, opts] = t.name === "host" ? ["a component not written in the language", HOST, {}] as const : t.name === "accelerate" ? ["c4: a timer, with --accelerate", TIMED, { accelerate: true }] as const
      : [DROPPED[`${t.condition} ${t.name}`], by(DROPPED[`${t.condition} ${t.name}`]), {}] as const;
    const hit = JSON.stringify(real.brokerPorts(p.service, p.component, opts, rest)) !== said(real, p, opts);
    line(hit, `${t.condition} (${t.name}) not tested: ${hit ? "fails" : "does not fail"} '${name}'`);
  }
  const MUTATIONS: [name: string, from: string, to: string, by: string][] = [
    ["c1: the states' names not read", "if (!Object.hasOwn(want, st)) return `it has the state '${st}'`;", "if (!Object.hasOwn(want, st)) return null;", "c1: a state more"],
    ["c1: a transition's target not read", "if (want[st][dm] !== to)", "if (want[st][dm] === undefined)", "c1: another state name"],
    ["c1: a transition too many", "if (want[st][dm] !== to)", "if (want[st][dm] !== undefined && want[st][dm] !== to)", "c1: a second Nack"],
    ["c1: a second message of the broker not read", "if (jobs.length !== 1)", "if (jobs.length < 1)", "c1: a second message of the broker"],
    ["c1: Nack not asked for", "for (const m of [\"Ack\", \"Nack\"])", "for (const m of [\"Ack\"])", "c1: no Nack"],
    ["c1: the replies' fields not read", "if (x.fields.length)", "if (x.fields.length > 9)", "c1: Ack carries a value"],
    ["c2: loss only", "x.n !== 0 && x.ports", "x.n !== 0 && x.kind === \"loss\" && x.ports", "c2: dup on every port"],
    ["c2: a budget of 0 counted", "x.n !== 0 && x.ports", "x.ports", "c2 met: loss 0 on the port, loss 1 on another"],
    ["c2: a budget of another port counted", "x.n !== 0 && x.ports.includes(p.name)", "x.n !== 0", "c2 met: loss 0 on the port, loss 1 on another"],
    ["c3: the handler's port not read", "if (h.timer || h.port !== p)", "if (h.timer)", "c3: a reply from another port's handler"],
    ["c3: the key not read", "s.key.k === \"id\" && s.key.name === h.key", "s.key.k === \"id\"", "c3: a reply in another conversation"],
    ["c3: nested statements not read", "for (const [k, y] of Object.entries(x)) if (k !== \"loc\") walk(y);", "", "c3: a reply under a loop and an if, to an entry's key"],
    ["c4: the service's time not read", "if (service.time) return", "if (service.time && !service.time) return", "c4: a timer"],
    ["c4: the date clocks not read", "if (component?.clocks?.length)", "if (component?.clocks?.length === 99)", "c4: a date clock"],
    ["c4: the timelines not read", "if (component?.lines?.length)", "if (component?.lines?.length === 99)", "c4: a timeline of the component"],
    ["c5: the ordered arguments not read", "t.k === \"opaque\" || t.k === \"ordered\"", "t.k === \"opaque\"", "c5: a pure external over an ordered value"],
    ["NB not needed by B", "failed.some((f) => f.condition === \"NB\") ? []", "failed.some((f) => f.condition === \"NB\") ? [\"B\"]", "NB: a timeout in the contract"],
    ["a layer claimed that the search does not perform", "BUILT_LAYERS: readonly BrokerLayer[] = [\"B\"]", "BUILT_LAYERS: readonly BrokerLayer[] = [\"B\", \"C\"]", "the std contract, a reply in its handler"],
  ];
  for (const [n, [name, from, to, shown]] of MUTATIONS.entries()) {
    if (src.split(from).length !== 2) { line(false, `${name}: the text to replace occurs ${src.split(from).length - 1} times`); continue; }
    const f = path.join(tmp, `m${n}.ts`), text = src.replace(from, () => to);
    checkNames(name, "brokers.ts", src, text);
    // (the modules beside it are those of the source)
    fs.writeFileSync(f, text.replace(/from "\.\/([\w-]+)\.js"/g, (_m, x: string) => `from "${pathToFileURL(path.join(path.dirname(file), `${x}.ts`)).href}"`));
    let caught = false;
    try {
      const M = await import(pathToFileURL(f).href) as typeof Brokers;
      const p = by(shown), had = said(real, p);
      caught = said(M, p) !== had;
    } catch (e) { line(false, `${name}: the mutant does not run (${(e as Error).message})`); continue; }
    line(caught, `${name}: ${caught ? "fails" : "does not fail"} '${shown}'`);
  }
  fs.rmSync(tmp, { recursive: true, force: true });
}

// ------------------------------------------------------------------ the modes
console.log("[both modes over the corpus]");
const others = brokerPrograms();
{
  const all = [...corpus(), ...others];
  let same = 0, ports = 0, layered = 0;
  for (const p of all) {
    const opts: CheckOptions = { maxStates: 2_000 };
    const base = JSON.stringify(check(p.svc, p.comp, opts));
    const native = check(p.svc, p.comp, { ...opts, brokers: "native" }) as { search?: Brokers.SearchInfo };
    const reference = check(p.svc, p.comp, { ...opts, brokers: "reference" }) as { search?: Brokers.SearchInfo };
    const n = p.service.ports.filter((x) => p.service.broker?.[x.name]).length;
    const b = native.search!.ports!.some((x) => x.layers.length);
    if (b) layered++;
    const ok = !base.includes('"search"') && (b || without(native) === base) && without(reference) === base && JSON.stringify(reference.search) === '{"brokers":"reference"}' &&
      native.search?.brokers === "native" && native.search.ports!.length === n && native.search.ports!.every((x) => x.searched_by === (x.layers.length ? "native" : "reference"));
    if (ok) { same++; ports += n; } else line(false, `${p.name}: the modes differ`);
  }
  line(same === all.length && ports > 30, `${same} of ${all.length} programs (${ports} broker ports): one result in the reference mode and without the option, 'search' apart, and in the native mode for all but the ${layered} with layer B`);
  const p = others[0];
  line(JSON.stringify(check(p.svc, p.comp, { brokers: "native", workers: 2 })) === JSON.stringify(check(p.svc, p.comp, { brokers: "native" })), "the same with two workers");
}

// ------------------------------------------------------------------ the explorer
console.log("[the table of section 1.3, rows up to 3,000 states]");
for (const p of others) {
  if (!p.paper || p.paper[0] > 3_000) continue;
  const x = new Explorer(p);
  const got = [[false, false], [true, false], [false, true], [true, true]].map(([b, c]) => measure(x, { b, c }, 100_000)!);
  const want = verdictOf(check(p.svc, p.comp, { maxStates: 100_000 }));
  line(got.map((g) => g.states).join() === p.paper.join() && want !== null && got.every((g) => g.result === want), `${p.name}: ${got.map((g) => g.states).join(", ")} states, ${got[0].result} (levels ${got.map((g) => g.level ?? "-").join(", ")})`);
}

console.log("[the explorer's verdicts are the checker's, with and without the layers]");
{
  const met = new Map<string, number>();
  let differ = "";
  for (const p of [...corpus().filter((x) => x.service.broker), ...others]) {
    const want = verdictOf(check(p.svc, p.comp, { maxStates: 1_000 }));
    if (want === null) continue;
    const x = new Explorer(p);
    for (const [b, c] of [[false, false], [x.hasB, x.hasC]]) {
      const got = measure(x, { b, c }, 5_000);
      if (got && got.result !== want) differ ||= `${p.name}: ${got.result}, not ${want}`;
      if (got) met.set(want.split(" of ")[0], (met.get(want.split(" of ")[0]) ?? 0) + 1);
    }
  }
  line(!differ && met.has("proved") && [...met.keys()].some((k) => k.startsWith("violation")), `${[...met].map(([k, v]) => `${k} ${v}`).join(", ")}${differ && `; ${differ}`}`);
}

console.log("[the same with reads and senders on the broker port (item 9)]");
{
  const reads = (s: string) => sub(s, ["  message Job(b: Body)", "  read Any: bool\n  message Job(b: Body)"]);
  const senders = (props = "") => `type Who = enum { WA, WB }\n${worker("redeliver on jobs, dead_letter 2 on jobs", props, "  allow { jobs?Job by any }\n", "provides jobs: Deliver max 1 from Who")}`;
  const reply = (r: string, vars = "") => handler(`send jobs[m]!${r}`, vars);
  const byWho = (vars = "") => sub(handler("if who == WA { send jobs[m]!Ack } else { send jobs[m]!Nack }", vars), ["?Job(b)", "?Job(b) from who"]);
  const F = "redeliver on jobs, dead_letter 2 on jobs", busy = "  var n: int[0..1] = 0\n  read Any = n == 1\n";
  const programs: [string, string, string][] = [
    ["a read", reads(worker(F)), sub(reply("Ack", busy), ["{ send", "{ n = 1 - n  send"])],
    ["a read a property observes, violated", reads(worker(F, "  property p: never jobs!Nack\n  property q: jobs?Job precedes jobs@Any\n")), reply("Ack", busy)],
    ["a read after a reply", reads(worker(F, "  property p: after jobs!Ack never jobs@Any\n")), reply("Ack", busy)],
    ["senders", senders(), byWho()],
    ["senders in a property, violated", senders("  property p: never jobs?Job from WB\n"), reply("Ack")],
    ["senders in a property that holds", senders("  property p: for each m: jobs[m]?Job from WA or jobs[m]?Job from WB precedes jobs[m]!Ack\n"), byWho()],
  ];
  for (const [name, svc, comp] of programs) {
    const r = check(svc, comp, { maxStates: 50_000 });
    if (r.result === "error") { line(false, `${name}: ${r.errors[0].message}`); continue; }
    const want = verdictOf(r), x = new Explorer(load(name, svc, comp));
    const got = [[false, false], [true, false], [true, true]].map(([b, c]) => measure(x, { b, c }, 200_000));
    line(want !== null && x.hasB && x.hasC && got.every((g) => g?.result === want), `${name}: ${got.map((g) => (g ? `${g.states} ${g.result}` : "too many states")).join(", ")}; the checker: ${want}`);
  }
}

// ------------------------------------------------------------------ G3
console.log(`[G3: R against itself, graphs up to ${G3_NODES} nodes]`);
/** The checker's own expansion of a state (keyed.ts, as a worker of the parallel search runs it): the edges it lists
 *  before the first violation, that violation or the check that fails, and whether it met a cut. */
function checkerLists(x: Explorer): (key: string) => { edges: string[]; failure: string | null; cut: boolean } {
  let api: ParWorkerApi | null = null;
  exploreKeyed(x.p.service, new DslComponent(x.p.component, x.p.service), {}, (a) => { api = a; });
  const w = api as unknown as ParWorkerApi;
  return (key) => {
    const s = JSON.parse(key) as State, edges: string[] = [];
    const o = w.expandOne(s, x.values(s), () => { edges.push(JSON.stringify(w.store.decodeRecord(w.store.written()))); });
    return { edges, failure: o.failure ? `${o.failure.kind}${o.failure.property !== undefined ? ` of ${o.failure.property}` : ""}` : null, cut: o.cut !== null };
  };
}
// programs for what the corpus does not observe: a cut, an obligation, a deadlock, goals, `for each`, a loop whose order
// matters, ordered values, replies replayed from a record
const own: Program[] = [
  load("own: a cut", sub(worker(R), ["external ok(b: Body): bool", "external ok(b: Body, n: int[0..12]): bool"]), handler(`if ${Array.from({ length: 13 }, (_x, i) => `ok(b, ${i})`).join(" or ")} { send jobs[m]!Ack } else { send jobs[m]!Nack }`)),
  load("own: an obligation", worker(R, "  property answered: after jobs?Job respond jobs!Ack\n"), handler("if ok(b) { send jobs[m]!Ack }")),
  load("own: a deadlock", worker(`${R}, dead_letter 2 on jobs`, "", "", "provides jobs: Deliver"), "component W for Worker per m: MsgKey { on jobs?Job(b) { if ok(b) { send jobs!Ack } } }"),
  load("own: goals", worker(`${R}, dead_letter 2 on jobs`, "  goal done: reach jobs!Ack\n  goal dead: reach jobs!Nack, jobs~DeadLetter\n"), handler("if ok(b) { send jobs[m]!Ack } else { send jobs[m]!Nack }")),
  load("own: for each", worker(R, "  property once: for each k: at_most 1 jobs[k]?Job\n"), ACK),
  load("own: a loop whose order matters", worker(R), handler("add m to s  for x in s { last = x }  if size(s) == 2 { remove last from s }  send jobs[m]!Ack", "  var s: set MsgKey max 2\n  var last: MsgKey\n")),
  load("own: an ordered body", sub(worker(R), ["type Body = opaque", "type Body = ordered"]), ACK),
  load("own: dedup and dead_letter", worker(`${R}, dead_letter 2 on jobs`, "", "", "provides jobs: Deliver max 1 dedup"), handler("send jobs[m]!Nack")),
];
const seen = { cut: 0, violation: 0, obligation: 0, deadlock: 0, goal: 0 };
let compared = 0, nodes = 0, past = 0, sample: Graph | null = null;
for (const p of [...own, ...corpus().filter((x) => x.service.broker), ...others]) {
  const x = new Explorer(p);
  const a = graph(x, G3_NODES);
  if (!a) { past++; console.log(`       ${p.name}: more than ${G3_NODES} nodes`); continue; }
  const lists = checkerLists(x);
  let diff: string | null = null;
  const b = graph(x, G3_NODES, (key, s) => {
    const mine = x.successors(s).map(({ out }) => (out.k === "edge" ? { obs: "", to: x.key(out.to) as string | null } : { obs: out.k === "cut" ? "cut" : out.what, to: null }));
    // the checker stops at the first violation, and says that it met a cut, not where
    const at = mine.findIndex((o) => o.obs !== "" && o.obs !== "cut"), upTo = at < 0 ? mine : mine.slice(0, at);
    const c = lists(key);
    const edges = upTo.filter((o) => o.to !== null).map((o) => o.to);
    if (JSON.stringify(edges) !== JSON.stringify(c.edges)) diff ??= `the edges of ${key}`;
    if ((at >= 0 ? mine[at].obs : x.observe(s) || null) !== c.failure) diff ??= `the failure of ${key}: ${c.failure}`;
    if (upTo.some((o) => o.obs === "cut") !== c.cut) diff ??= `the cut of ${key}`;
    return [...c.edges.map((to) => ({ obs: "", to })), ...upTo.filter((o) => o.obs === "cut"), ...(at < 0 ? [] : mine.slice(at))];
  })!;
  diff ??= compare(a, b, (k) => k);
  if (diff) line(false, `${p.name}: ${diff}`);
  compared++; nodes += a.keys.length;
  for (const n of a.nodes) {
    if (n.check.startsWith("obligation")) seen.obligation++;
    if (n.check === "deadlock") seen.deadlock++;
    if (n.goals.includes("done")) seen.goal++;
    for (const o of n.outs) if (o.obs === "cut") seen.cut++; else if (o.obs) seen.violation++;
  }
  if (p.name === "own: goals") sample = a;
}
line(compared >= 20, `${compared} graphs, ${nodes} nodes: the explorer's successor lists are the checker's, and the identity is a bisimulation (${past} programs past the bound)`);
line(Object.values(seen).every((n) => n > 0), `every observation is met: ${Object.entries(seen).map(([k, n]) => `${k} ${n}`).join(", ")}`);

console.log("[G3: graphs changed in one place are refused]");
{
  const a = sample!;
  const copy = (): Graph => JSON.parse(JSON.stringify(a)) as Graph;
  const last = a.nodes.length - 1, n = a.nodes.findIndex((x) => x.outs.filter((o) => o.to >= 0).length > 1);
  const target = a.nodes[n].outs.find((o) => o.to >= 0)!.to;
  const changes: [string, (g: Graph) => void, ((k: string) => string)?][] = [
    ["an edge lost", (g) => { g.nodes[n].outs = g.nodes[n].outs.filter((o) => o.to !== target); }],
    ["an edge added", (g) => { g.nodes[last].outs.push({ obs: "", to: 0 }); }],
    ["an edge to another node", (g) => { for (const o of g.nodes[n].outs) if (o.to === target) o.to = last; }],
    ["an edge that is a violation", (g) => { g.nodes[n].outs.push({ obs: "property of p", to: -1 }); }],
    ["a cut", (g) => { g.nodes[n].outs.push({ obs: "cut", to: -1 }); }],
    ["a state that owes a response", (g) => { g.nodes[n].check = "deadlock"; }],
    ["a goal's position", (g) => { g.nodes[n].goals = "[\"done\",\"done\"]"; }],
    ["a node that is no image", (g) => { g.keys.push("x"); g.nodes.push({ check: "", goals: a.nodes[0].goals, outs: [] }); }],
    ["a node lost", (g) => { g.keys[last] = "x"; }],
    ["two nodes with one image", () => {}, (k) => (k === a.keys[last] ? a.keys[1] : k)],
    ["another initial node", () => {}, (k) => (k === a.keys[0] ? a.keys[1] : k === a.keys[1] ? a.keys[0] : k)],
  ];
  line(compare(a, copy(), (k) => k) === null, "the same graph is accepted");
  for (const [what, change, image] of changes) {
    const g = copy();
    change(g);
    const d = compare(a, g, image ?? ((k) => k));
    line(d !== null, `${what}: ${d ?? "accepted"}`);
  }
}

if (!process.argv.includes("--mutations")) { const l = cases.filter((c) => columns.notProved.has(key(c.svc, c.comp))).map((c) => c.name); line(l.join() === "c1: a conversation that opens again", `viz check says inconclusive, limit.broker_client_side, on ${l.join("; ")}`); }
console.log(failures ? `${failures} FAILED, ${passes} passed` : `all ${passes} checks passed`);
process.exitCode = failures ? 1 : 0;
