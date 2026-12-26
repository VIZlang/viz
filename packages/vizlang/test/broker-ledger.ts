// The ledger of a broker (docs/design/f9-redelivery-proof.md): the step function against a model written apart from it, the search
// against the one that forgets nothing, the bound of the conversations against no bound, and mutations of each rule.
//   --count N, --seed S   random programs for each part (default 40), and the first seed
//   --find                every mutation on every program: the list of what finds it
import fs from "node:fs";
import { parseArgs } from "node:util";
import type { CheckOptions } from "../src/check/explore.js";
import { DslComponent } from "../src/check/impl.js";
import { check, runComponent, type OracleResult } from "../src/check/oracle.js";
import { disposePools, parStats } from "../src/check/par.js";
import { orderedIn } from "../src/lang/ordered.js";
import { comesBack } from "../src/check/waiting.js";
import { Renderer } from "../src/run/render.js";
import type { RService, RType, Value } from "../src/lang/typecheck.js";
import { type Action, isFault, Semantics, searchHooks, type State, type StepResult } from "../src/run/step.js";
import { corpus, load } from "./broker-corpus.js";
import { Explorer } from "./broker-explorer.js";
import { BELL, CLOCK, component, deliver, ledgerPrograms, service, type LedgerProgram } from "./broker-ledger-programs.js";
import { Broker, compare, source, Steps, type Setup, type Transition } from "./broker-model.js";
import { generateBroker, generateReplies } from "./broker-random.js";
import { generateFrontend } from "./differential/generate-frontend.js";
import { eachMutant, type Mutation } from "./mutant.js";

const { values: args } = parseArgs({ options: { count: { type: "string", default: "40" }, seed: { type: "string", default: "1" }, find: { type: "boolean", default: false } } });
const count = Number(args.count), seed = Number(args.seed);
let passes = 0, failures = 0;
const line = (ok: boolean, what: string): void => { if (ok) passes++; else failures++; console.log(`  ${ok ? "ok  " : "FAIL"} ${what}`); };
const random = (n: number) => { let x = (n * 7919 + 1) >>> 0; const rnd = (k: number): number => { x = (x + 0x6d2b79f5) >>> 0; let t = Math.imul(x ^ (x >>> 15), 1 | x); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % k; }; return { rnd, pick: <T>(xs: readonly T[]): T => xs[rnd(xs.length)] }; };
type Check = typeof check;
type Stats = NonNullable<CheckOptions["stats"]>;
const MODES = [undefined, "native"] as const, LIMIT = 20_000;
const kind = (r: OracleResult): string => (r.result === "violation" ? r.kind : r.result === "inconclusive" ? "limit" : r.result === "error" ? `error: ${r.errors[0].message}` : r.result);
/** Runs `f` with the hooks of the search set. */
function hooked<T>(h: Partial<typeof searchHooks>, f: () => T): T { const was = { room: undefined, ...searchHooks }; Object.assign(searchHooks, h); try { return f(); } finally { Object.assign(searchHooks, was); } }
/** The search that forgets nothing, takes nothing first, and has no bound of conversations. */
const WHOLE = { forget: false, first: false, room: Infinity };

// ------------------------------------------------------------------ the programs
/** The result of one program in both modes, and the counterexample as the user has it, run by `viz run`: null, or what is wrong. */
function programs(run: Check, p: LedgerProgram): string | null {
  for (const brokers of MODES) {
    const stats: Stats = {}, r = run(p.svc, p.comp, { maxStates: LIMIT, brokers, stats }) as OracleResult, at = `${brokers ?? "reference"}: `;
    if (!(p.want as string[]).includes(kind(r))) return `${at}${kind(r)}, not ${p.want.join(" or ")}`;
    if (!!stats.second !== !!p.second) return `${at}${p.second ? "no" : "a"} second search`;
    if (r.result !== "violation" || r.kind === "unreachable_goal") continue;
    if (r.steps.some((x) => (x.act as { from?: number } | undefined)?.from !== undefined)) return `${at}a step that is only the search's`;
    const w = runComponent(p.svc, p.comp, { trace: JSON.parse(JSON.stringify(r.steps)) }) as OracleResult;
    if (w.result !== "violation" || w.kind !== r.kind || w.property !== r.property) return `${at}viz run on the steps: ${w.result}`;
  }
  return null;
}
/** The number of states told, as the limit, gives the same result, and one less does not end. */
function told(run: Check, p: LedgerProgram): string | null {
  for (const brokers of MODES) {
    const f = (maxStates: number) => run(p.svc, p.comp, { maxStates, brokers }) as OracleResult & { states: number }, a = f(LIMIT);
    if (a.result === "inconclusive" || a.states < 2) continue;
    if (JSON.stringify(f(a.states)) !== JSON.stringify(a)) return `${brokers ?? "reference"}: another result with ${a.states} states as the limit`;
    if (f(a.states - 1).result !== "inconclusive") return `${brokers ?? "reference"}: a result with ${a.states - 1} states, where ${a.states} are told`;
  }
  return null;
}
/** Each step in which a message comes back that the search kept without its key has a text of its own: no counterexample need show one of `dup`'s, so the
 *  states of the search are walked. The two kinds must be met. */
function texts(p: LedgerProgram, Show: typeof Renderer = Renderer): string | null {
  const x = new Explorer(load(p.name, p.svc, p.comp)), show = new Show(x.sem, []), seen = new Set<string>(), met = new Set<string>(), todo = [x.initial()];
  while (todo.length && seen.size < 3_000 && met.size < 2) {
    const s = x.form(todo.shift()!), at = JSON.parse(s.key) as State;
    if (seen.has(s.key)) continue;
    seen.add(s.key);
    for (const { a, out } of x.successors(at)) {
      if ((a.type === "redeliver" || a.type === "resend") && a.from !== undefined) {
        met.add(a.type);
        const t = show.actionText(at, a, { k: "ok", state: at, events: [] });
        if (!/ (kept|delivers again a message that it kept)$/.test(t)) return `${a.type}: '${t}'`;
      }
      if (out.k === "edge") todo.push(out.to);
    }
  }
  return met.size === 2 ? null : `only ${[...met].join() || "none"} met`;
}
/** With two workers, the same output. `X`: ports beside the broker's, so that the states are enough to send to a worker. */
function parallel(run: Check, p: LedgerProgram, stats = parStats): string | null {
  const names = ["x", "y"], svc = `contract Xt { message Xm  queue 2  protocol { initial I  I ? Xm -> I } }\n${p.svc.replace("provides jobs:", `${names.map((x) => `provides ${x}: Xt`).join("  ")}  provides jobs:`)}`;
  const comp = p.comp.replace(/\}\s*$/, `${names.map((x) => `on ${x}?Xm { }`).join("  ")} }`), chunks = stats.chunks, back = stats.fallbacks;
  for (const brokers of MODES) {
    const [a, b] = [undefined, 2].map((workers) => JSON.stringify(run(svc, comp, { maxStates: LIMIT, brokers, workers })));
    if (a !== b) return `${brokers ?? "reference"}: with two workers ${b.slice(0, 90)}, without ${a.slice(0, 90)}`;
  }
  return stats.fallbacks !== back ? "the search fell back to one thread" : stats.chunks === chunks ? "no state was sent to a worker" : null;
}

// ------------------------------------------------------------------ what is still to come
/** Two ports of one component, one of them or both with a broker, for all the keys or one `per` key, with reads or time or none: what `checkState` says
 *  of a state depends on the places, the keys and the queues of both. */
function twoPorts(n: number): { name: string; svc: string; comp: string } {
  const { rnd, pick } = random(n), per = rnd(2) === 0, at = per ? "" : "[m]", time = rnd(4) === 0, read = rnd(4) === 0, both = rnd(3) === 0, max = () => (per ? "" : ` max ${1 + rnd(2)}`);
  const contract = (name: string, broker: boolean) => {
    const after = pick(["D", "D", "R", "X"]), last = broker ? "Nack" : "Bye", wants = after === "X"; // (a second answer after the Ack)
    return `contract ${name} { key m: K  message Job  message Ack  message Nack${wants && !broker ? "  message Bye" : ""}${read ? "  read N: int[0..1]" : ""}  queue ${1 + rnd(2)}
  protocol { initial R  R ? Job -> W  W ! Ack -> ${after}  W ! Nack -> ${pick(["R", "D"])}${wants ? `  X ! ${last} -> D` : ""} } }`;
  };
  const freedom = (p: string) => [`redeliver on ${p}`, ...(rnd(3) ? [`dead_letter ${1 + rnd(2)} on ${p}`] : []), ...(rnd(3) ? [] : [`loss 1 on ${p}`]), ...(rnd(3) ? [] : [`dup 1 on ${p}`])].join(", ");
  const says = (p: string) => pick(["", "", `send ${p}${at}!Ack`, `send ${p}${at}!Nack`, `if n == 0 { n = 1  send ${p}${at}!Ack }`, `if n == 0 { n = 1 } else { send ${p}${at}!Nack }`]);
  return { name: `two ports, ${n}`, svc: `type K = opaque\n${contract("A", true)}\n${contract("B", both)}
service W { provides a: A${max()}  provides b: B${max()}  faults { ${freedom("a")}${both ? `, ${freedom("b")}` : ""} }  ${time ? "time { timer lag 1ms }" : ""}  ${pick(["", "property p: after b?Job respond b!Ack", "property p: after a?Job respond a!Ack or a!Nack", read ? "property p: never b@N" : ""])} }`,
    comp: `component C for W ${per ? "per m: K " : ""}{ var n: int[0..1] = 0  ${read ? "read N = n  " : ""}${time ? "timer T  on T { }  " : ""}on a${at}?Job { ${says("a")}${time ? "  start T after 5ms" : ""} }  on b${at}?Job { ${says("b")} } }` };
}
const frontend = (n: number) => { const x = generateFrontend(n); return { name: `a frontend's program ${n}`, svc: x.service, comp: x.component }; };
/** `checkState` says from the state whether anything is still to come, and `enabled` lists it: the two on each state of the search of `p`. `n` counts the states, and
 *  those with nothing to come. Null, or a state in which they differ. */
function coming(run: Check, Sem: typeof Semantics, p: { svc: string; comp: string }, n = { states: 0, rest: 0, stuck: 0, refused: 0 }, maxStates = 400, brokers?: "native"): string | null {
  const proto = Sem.prototype, was = proto.toCome;
  let bad: string | null = null;
  const values = (t: RType): Value[] => (t.k === "opaque" ? [null, "#new"] : t.k === "enum" ? t.values : t.k === "bool" ? [false] : [0]);
  proto.toCome = function (this: Semantics, s: State) {
    const r = was.call(this, s);
    if (s.dk && s.dk.t[0] < 0) return r; // (a run with a date clock has not started)
    let free = false, quiet = false;
    for (const a of this.enabled(s, values)) {
      if (a.type === "read" || a.type === "move" || (a.type === "tick" && !s.dk!.ta?.some((x) => x !== null))) continue; // (a unit that ends is something where a timer waits for a date)
      if (a.type === "redeliver") { // the end of a message, after its last delivery
        const i = this.ports.findIndex((x) => x.name === a.port), c = a.from === undefined ? s.cv![i].find((x) => a.key === undefined || x.k === a.key) : s.cv![i][a.from], most = this.service.broker![a.port].deadLetter;
        if (!c || most === undefined || !(c.nk! > most || (c.nk! === most && !c.ci.length && !c.co.length))) continue;
      } else if (isFault(a)) continue;
      free = true;
      if (a.type !== "env_send" || !this.ports.find((x) => x.name === a.port)!.provided) quiet = true;
    }
    // the one difference: a message with no place is not delivered, and `checkState` counts it as to come (f9-redelivery-proof.md, "What is still to come" has why)
    if (s.cv?.some((cs, i) => cs.some((c) => c.ci.length && (this as unknown as { noPlace(s: State, i: number, c: unknown): boolean }).noPlace(s, i, c)))) { n.stuck++; free = quiet = true; }
    n.states++;
    if (!free) n.rest++;
    if (free !== r.free || quiet !== r.quiet) bad ??= `to come: ${JSON.stringify(r)}, and by the actions ${JSON.stringify({ free, quiet })}, in ${JSON.stringify(s.cv)}`;
    return r;
  };
  try { const r = run(p.svc, p.comp, { maxStates, brokers }) as OracleResult; if (r.result === "error") n.refused++; } finally { proto.toCome = was; }
  return bad;
}

// ------------------------------------------------------------------ a trace without a return is a run (Lemma X)
/** Programs whose messages have keys in their bodies, and whose component compares and keeps both: what still names a forgotten message then decides. */
function named(n: number): { name: string; svc: string; comp: string } {
  const { rnd, pick } = random(n), two = rnd(4) === 0, body = rnd(5) ? "K" : "Body", dead = rnd(3), same = body === "K", first = same && rnd(4) === 0;
  const test = () => pick(["last == m", "last == none", "st == 0", "st == 1", "st == 2", ...(same ? ["b == last", "m == other", "b == m", "b == other"] : ["b == other"])]);
  const change = () => pick(["", "last = m", "last = none", "st = 0", "st = 1", "st = 2", "other = b", "other = none", ...(same ? ["last = b", "other = m"] : [])]);
  const answer = () => pick(["send jobs[m]!Nack", "send jobs[m]!Nack", "send jobs[m]!Nack", "send jobs[m]!Ack"]);
  const block = (d: number): string => (d && rnd(5) ? `if ${test()} { ${change()}  ${block(d - 1)} } else { ${change()}  ${block(d - 1)} }` : `${change()}  ${answer()}`);
  const to = pick(["b", "b", "other"]), hello = first ? `  if ${pick(["st == 1", "st == 2", "b == last"])} and ${to} != none and ${to} != m { send jobs[${to}]!Hello  send jobs[${to}]!${pick(["Ack", "Nack"])}  ${pick(["", "other = none"])} }` : ""; // (the component speaks first)
  const faults = ["redeliver on jobs", ...(dead ? [`dead_letter ${dead} on jobs`] : []), ...(rnd(5) ? [] : ["loss 1 on jobs"]), ...(rnd(3) ? [] : ["dup 1 on jobs"]), ...(two ? ["redeliver on more"] : [])];
  const asks = pick(["goal g: reach jobs!Ack", "goal g: reach jobs!Nack, jobs!Ack, jobs!Nack", "goal g: reach jobs!Ack, jobs!Ack", "property p: never jobs!Ack", "property p: at_most 2 jobs!Nack", "property p: for each k: at_most 1 jobs[k]!Nack", ...(dead ? ["goal g: reach jobs~DeadLetter", "property p: at_most 1 jobs~DeadLetter"] : [])]);
  return { name: `keys in bodies, ${n}`, svc: `type K = opaque\ntype Body = opaque\n${deliver({ body: `b: ${body}`, ...(first ? { queue: 3, messages: "message Hello", more: "Ready ! Hello -> Said  Said ! Ack -> Done  Said ! Nack -> Ready" } : {}) })}${two ? "contract More { key m: K  message Go(b: K)  message Ack  message Nack  queue 1  protocol { initial R  R ? Go -> W  W ! Ack -> D  W ! Nack -> R } }\n" : ""}
service W { provides jobs: Deliver max ${1 + rnd(2)}${rnd(4) ? "" : " dedup"}  ${two ? "provides more: More max 1" : ""}  faults { ${faults.join(", ")} }  ${asks} }`,
    comp: `component C for W { var st: int[0..2] = 0  var last: K  var other: ${body}  on jobs[m]?Job(b) { ${block(3)}${hello} }  ${two ? `on more[m]?Go(b) { ${pick(["", "last = b", "last = m"])}  send more[m]!${pick(["Ack", "Nack"])} }` : ""} }` };
}
/** The program `named(n)` with an instant (n even) or a value of a timeline in each job, which the component keeps: rule R0 */
function dated(n: number): LedgerProgram {
  const p = named(n), at = n % 2 ? "H[0..2]" : "time[0s .. 2s]", type = n % 2 ? "H" : "time";
  return { name: `a dated job, ${n}`, want: [], svc: `${n % 2 ? "type H = timeline back 1 max 1\n" : ""}${p.svc.replace(/message Job\(([^)]*)\)/, `message Job($1, t: ${at})`).replace("faults {", n % 2 ? "faults {" : "time { timer lag 1s }  faults {")}`,
    comp: p.comp.replace(/\{/, `{ var at: ${type} `).replace(/\?Job\(b\) \{/, "?Job(b, t) { at = t ") };
}
/** `act` with a value for each timeline field and each instant of the message that it delivers: the start of the window, its end, or between */
function placed(service: RService, s: State, act: Action, rnd: (n: number) => number): Action {
  if (act.type !== "deliver" || act.late) return act;
  const i = service.ports.findIndex((x) => x.name === act.port), q = act.key === undefined ? s.ci[i] : s.cv![i].find((x) => x.k === act.key)?.ci, m = q?.[act.index ?? 0];
  const types = m ? service.ports[i].contract.messages.get(m.m)!.fields.map((f) => f.type) : [];
  const lines = types.flatMap((t) => (t.k === "timeline" && t.win ? [t.win.lo + rnd(t.win.hi - t.win.lo + 1)] : [])), times = types.flatMap((t) => (t.k === "time" ? [t.lo! + rnd(2) * (t.hi! - t.lo!)] : []));
  return { ...act, ...(lines.length ? { lines } : {}), ...(times.length ? { times } : {}) } as Action;
}
/** An action as the lists of steps here have it */
const step = (x: Action): string => [x.type, x.port, x.key, ...("values" in x ? x.values ?? [] : []), ...((x as { index?: number }).index ? [`at ${(x as { index?: number }).index}`] : [])].filter((v) => v !== undefined && v !== null).join(" ");
/** A walk of the search (`A`) in which nothing returns, each step made by the step function of `viz run` too (`E`): it has the step, with the same events, and the
 *  component is in the same state. Null, or the step that is the search's alone. `n` counts the steps, and those that a return was left out of. */
function walk(Sem: typeof Semantics, p: { name: string; svc: string; comp: string }, seed0: number, n = { steps: 0, kept: 0 }, length = 24, script?: readonly string[]): string | null {
  const { service, component: c } = load(p.name, p.svc, p.comp), { rnd } = random(seed0), impl = new DslComponent(c, service);
  const a = new Sem(service, impl, { brokerSearch: true, noteForgotten: true }), e = new Sem(service, impl, {});
  if (c.per) return null;
  const s0 = a.initial(), t0 = e.initial();
  if (s0.k !== "ok" || t0.k !== "ok") return null;
  let s = s0.state, t = t0.state, top = 0, high = 0; // (a value that left the state is not named again: `viz run` still knows what an external said of it)
  const said: string[] = [];
  for (let k = 0; k < length; k++) {
    const own = [...new Set(JSON.stringify({ ...s, fg: null }).match(/#\d+/g) ?? [])], fresh = [`#${top + 1}`, `#${top + 2}`], dates = [...orderedIn(s), `~${high + 1}`];
    const values = (x: RType): Value[] => (x.k === "opaque" ? [...own, ...fresh] : x.k === "enum" ? x.values : x.k === "bool" ? [false, true] : x.k === "int" ? [x.lo, x.hi] : x.k === "ordered" ? dates : [null]);
    const all = a.enabled(s, values), may = all.filter((x) => !comesBack(x));
    if (all.length > may.length && s.wk) n.kept++;
    if (!may.length) break;
    // (half of the time a message with a name that the state has: what a forgotten key can break)
    const sends = may.filter((x) => x.type === "env_send" && own.includes(x.key as string)), from = sends.length && rnd(2) ? sends : may, chosen = script ? may.find((x) => step(x) === script[k]) : from[rnd(from.length)];
    if (!chosen) break;
    const act = placed(service, s, chosen, rnd);
    const watch: boolean[] = [], ext: boolean[] = [], order: number[] = [];
    let r = a.step(s, act, ext, { fork: true });
    while (r.k === "need_external" || r.k === "need_watch" || r.k === "need_order") {
      if (r.k === "need_external") ext.push(rnd(2) === 0); else if (r.k === "need_watch") watch.push(rnd(2) === 0); else order.push(rnd(r.n));
      r = a.step(s, { ...act, watch, order }, ext, { fork: true });
    }
    said.push(JSON.stringify({ ...act, ...(watch.length ? { watch } : {}) }));
    if (r.k !== "ok" && r.k !== "violation") break;
    const wrong = (why: string) => `${p.name}, walk ${seed0}: ${why}: ${said.join(" ")}`;
    let q: typeof r;
    try { q = e.step(t, { ...act, watch, order }, ext) as typeof r; } catch (x) { return wrong(`viz run has no such step (${(x as Error).message})`); }
    if (q.k !== r.k || JSON.stringify(q.events) !== JSON.stringify(r.events)) return wrong(`${r.k} ${JSON.stringify(r.events)} of the search, ${q.k} ${JSON.stringify(q.events)} of viz run`);
    n.steps++;
    if (r.k === "violation" || q.k === "violation") break;
    s = r.state; t = q.state;
    if (JSON.stringify([s.v, s.mon, s.goal]) !== JSON.stringify([t.v, t.mon, t.goal])) return wrong("another state of the component");
    for (const x of said.at(-1)!.match(/#\d+/g) ?? []) top = Math.max(top, Number(x.slice(1)));
    for (const x of said.at(-1)!.match(/~\d+/g) ?? []) high = Math.max(high, Number(x.slice(1)));
  }
  return null;
}
/** The other way (Lemma S): a run of `viz run` (`E`, with the search's bound of the conversations), and all the states of the search that go with it. For each step of
 *  `E` the search has one with the same events and the same state of the component; the end of a message that nobody sees is no step there. Null, or the step
 *  that the search has not. Each name is of one type (Lemma U). */
function follow(Sem: typeof Semantics, p: { name: string; svc: string; comp: string }, seed0: number, n = { steps: 0, kept: 0 }, length = 30): string | null {
  const { service, component: c } = load(p.name, p.svc, p.comp), { rnd } = random(seed0), impl = new DslComponent(c, service);
  const a = new Sem(service, impl, { brokerSearch: true }), e = new Sem(service, impl, { brokerSearch: true, keepWaiting: true });
  if (c.per || /ordered/.test(p.svc)) return null;
  const s0 = a.initial(), t0 = e.initial();
  if (s0.k !== "ok" || t0.k !== "ok") return null;
  let set = [s0.state], t = t0.state, top = 0;
  const type = new Map<string, string>(), says = new Map<string, boolean>(), said: string[] = [], name = (x: RType) => (x as { name: string }).name;
  const told = (r: StepResult): string => JSON.stringify([r.k, "events" in r ? r.events.filter((x) => x.msg !== "DeadLetter" || p.svc.includes(`${x.port}~DeadLetter`)) : 0]);
  const own = (s: State) => JSON.stringify([s.v, s.mon, s.goal]);
  for (let k = 0; k < length; k++) {
    const has = [...new Set(JSON.stringify(t).match(/#\d+/g) ?? [])], fresh = new Map<string, string>();
    const only = (names: readonly string[]) => (x: RType): Value[] => (x.k !== "opaque" ? (x.k === "enum" ? x.values : x.k === "bool" ? [false, true] : x.k === "int" ? [x.lo, x.hi] : [null]) : names.filter((v) => type.get(v) === name(x)));
    const values = (x: RType): Value[] => { if (x.k === "opaque" && !fresh.has(name(x))) { const v = `#${++top}`; fresh.set(name(x), v); type.set(v, name(x)); } return only([...has, ...fresh.values()])(x); };
    const all = e.enabled(t, values), takes = all.filter((x) => x.type === "env_receive"), own1 = all.filter((x) => x.type === "env_send" && has.includes(x.key as string)), rest = all.filter((x) => x.type !== "env_send");
    // (an answer is taken first, as the search does it: Lemma T)
    const from = takes.length ? takes : rest.length && rnd(5) < 3 ? rest : own1.length && rnd(2) ? own1 : all;
    if (!from.length) break;
    const act = placed(service, t, from[rnd(from.length)], rnd), j = service.ports.findIndex((x) => x.name === act.port), was = t.cv?.[j]?.find((x) => x.k === act.key), picks = new Map<string, boolean>();
    const run = (sem: Semantics, s: State, x: Action): StepResult => { // the choices of a `for each` are those of the run
      for (const watch: boolean[] = [], order: number[] = [], ext: boolean[] = []; ;) {
        const r = sem.step(s, { ...x, watch, order }, ext, { fork: true });
        if (r.k === "need_order") order.push(0);
        else if (r.k === "need_external") { const id = JSON.stringify([service.pure?.includes(r.name) ? "" : k, r.name, r.args]); if (!says.has(id)) says.set(id, rnd(2) === 0); ext.push(says.get(id)!); }
        else if (r.k === "need_watch") { const id = `${r.property} ${r.value}`; if (!picks.has(id)) picks.set(id, sem === e && rnd(3) === 0); watch.push(picks.get(id)!); } else return r;
      }
    };
    const r = run(e, t, act), next = new Map<string, State>();
    said.push(JSON.stringify(act));
    if (r.k !== "ok" && r.k !== "violation") break;
    const names = [act.key, ...(act.type === "env_send" ? act.values : was?.rd?.a ?? [])].filter((v): v is string => typeof v === "string"), count = r.k === "ok" ? r.state.cv?.[j]?.find((x) => x.k === act.key)?.nk : undefined;
    const on = act.type === "deliver" ? was?.ci : act.type === "env_receive" ? was?.co : act.type === "lose" ? (act.queue === "to_component" ? was?.ci : was?.co) : undefined, replay = service.ports[j]?.dedup && !!on?.[(act as { index?: number }).index ?? 0]?.d;
    // (without that copy the others have another place in their queue: what an action takes is then its message)
    const place = (z: State, x: Action): unknown => {
      const { index, from: _f, lines: _l, times: _t, ...rest } = x as Action & { index?: number; from?: number; lines?: number[]; times?: number[] }, c1 = z.cv?.[j]?.find((y) => y.k === x.key), m = service.ports[j]?.dedup && index !== undefined && (x.type === "env_receive" || (x as { queue?: string }).queue === "from_component" ? c1?.co : c1?.ci)?.[index];
      return m ? { ...rest, m: [m.m, m.a] } : { ...rest, index };
    };
    let ended = false;
    for (const s of set) {
      const back = (act.type === "redeliver" || act.type === "resend") && !s.cv?.[j].some((x) => x.k === act.key);
      // (a step with a message that the search forgot, which nobody sees, may be none of it: also a redelivery that the `dedup` record answers,
      // and the copy of it that is still on its way before a new message of the key)
      if (act.type !== "env_send" && act.key !== undefined && (replay || !s.cv?.[j].some((x) => x.k === act.key)) && r.k === "ok" && told(r) === told({ k: "ok", state: s, events: [] }) && own(r.state) === own(s)) next.set(JSON.stringify(s), s);
      for (const x of a.enabled(s, only(names))) {
        if (x.port !== act.port || x.key !== act.key) continue;
        if (back) { if (!(x.type === "env_send" || comesBack(x)) || JSON.stringify((x as { values?: Value[] }).values) !== JSON.stringify(was!.rd!.a)) continue; } else if (JSON.stringify(place(s, x)) !== JSON.stringify(place(t, act))) continue;
        const { lines, times } = act as { lines?: number[]; times?: number[] }, q = run(a, s, { ...x, ...(lines && { lines }), ...(times && { times }) } as Action);
        if (told(q) !== told(r)) continue;
        if (q.k !== "ok" || r.k !== "ok") { ended = true; continue; }
        const nk = q.state.cv?.[j]?.find((y) => y.k === act.key)?.nk;
        if (own(q.state) === own(r.state) && (!back || nk === count || nk === undefined || (count ?? 0) > (service.broker?.[act.port!]?.deadLetter ?? 0))) { next.set(JSON.stringify(q.state), q.state); if (comesBack(x)) n.kept++; }
      }
    }
    if (ended) break;
    if (!next.size) return `${p.name}, run ${seed0}: the search has no such step, with ${told(r)}: ${said.join(" ")}`;
    n.steps++;
    if (r.k !== "ok") break;
    set = [...next.values()].slice(0, 200); t = r.state;
  }
  return null;
}
/** A counterexample of property `property` that another search gave, in the search `Sem`: a run of it with the same events that ends in the same violation. Its steps may have another order where they
 *  have no event (Lemmas C and T: the search takes an answer where it is given, so the steps cannot be compared one by one as in `follow`). Every run with those events is looked at. Null, or what the search has not. */
function retrace(Sem: typeof Semantics, p: { name: string; svc: string; comp: string }, given: Extract<OracleResult, { result: "violation" }>): string | null {
  const { service, component: c } = load(p.name, p.svc, p.comp), impl = new DslComponent(c, service), a = new Sem(service, impl, { brokerSearch: true }), e = new Semantics(service, impl, {});
  if (a.timed || a.lines.length) return "a run with time is not followed here";
  const seen = (r: StepResult): string[] => ("events" in r ? r.events : []).filter((x) => x.msg !== "DeadLetter" || p.svc.includes(`${x.port}~DeadLetter`)).map((x) => JSON.stringify(x));
  const ends = (r: StepResult): boolean => r.k === "violation" && r.kind === "property" && r.property === given.property;
  const names = new Map<string, Set<string>>(), want: string[] = [], use = (x: RType, v: Value) => { if (x.k === "opaque" || x.k === "ordered") { const n = x.k === "opaque" ? x.name : "ordered"; names.set(n, (names.get(n) ?? new Set()).add(v as string)); } };
  const t0 = e.initial(), s0 = a.initial();
  if (t0.k !== "ok" || s0.k !== "ok") return "no first state";
  let t = t0.state, over = false;
  for (const x of given.steps.slice(1)) {
    const act = x.act as Action, port = service.ports.find((y) => y.name === act.port);
    if (act.type === "env_send" && port) { if (act.key !== undefined && port.contract.key) use(port.contract.key.type, act.key); port.contract.messages.get(act.msg)!.fields.forEach((f, k) => use(f.type, act.values[k])); }
    const r = e.step(t, act, ((x.externals ?? []) as { result: boolean; memo?: boolean }[]).filter((y) => !y.memo).map((y) => y.result));
    want.push(...seen(r));
    if (r.k === "ok") t = r.state; else { over = ends(r); break; }
  }
  if (!over) return "viz run does not have the counterexample";
  const values = (x: RType): Value[] => (x.k === "opaque" ? [...(names.get(x.name) ?? [])] : x.k === "ordered" ? [...(names.get("ordered") ?? [])] : x.k === "enum" ? x.values : x.k === "bool" ? [false, true] : x.k === "int" ? Array.from({ length: x.hi - x.lo + 1 }, (_x, k) => x.lo + k) : [null]);
  const at: State[][] = [[s0.state]], met = new Set<string>();
  let top = 0;
  for (;;) { // (the run that has the most of the events first)
    let i = at.length - 1;
    while (i >= 0 && !at[i]?.length) i--;
    if (i < 0) return `the search has no run with the events ${want.slice(0, top + 1).join(" ")}`;
    if (met.size > 50_000) return "50,000 states, and no such run";
    top = Math.max(top, i);
    const s = at[i].pop()!;
    for (const x of a.enabled(s, values)) {
      const todo: [boolean[], boolean[], number[]][] = [[[], [], []]];
      for (let g = todo.pop(); g; g = todo.pop()) {
        const [ext, watch, order] = g, r = a.step(s, { ...x, watch, order }, ext, { fork: true });
        if (r.k === "need_external") todo.push([[...ext, false], watch, order], [[...ext, true], watch, order]);
        else if (r.k === "need_watch") todo.push([ext, [...watch, false], order], [ext, [...watch, true], order]);
        else if (r.k === "need_order") todo.push(...Array.from({ length: r.n }, (_x, k): [boolean[], boolean[], number[]] => [ext, watch, [...order, k]]));
        else {
          const evs = seen(r), n = i + evs.length;
          if (evs.some((v, k) => want[i + k] !== v)) continue;
          if (ends(r) && n === want.length) return null;
          if (r.k !== "ok") continue;
          const id = `${n} ${JSON.stringify(r.state)}`;
          if (!met.has(id)) { met.add(id); (at[n] ??= []).push(r.state); }
        }
      }
    }
  }
}
const PROPERTY = / property p: [^\n]*(?= \}\s*$)/;
/** The search `run` of `p` and the one with the hooks `hooks`: what both say, or how they differ. A program may have two violations, and each search gives the one with the fewest steps in it; with the
 *  bound the property may need more. Then, without the property, both must have the other violation; and where it is this search that does not give the property, it must have the counterexample of the other. */
function twice(run: Check, Sem: typeof Semantics, p: { name: string; svc: string; comp: string }, hooks: Partial<typeof searchHooks>, max: number, brokers?: "native"): { k: string; a: string; wrong: string | null } {
  const of = (c: Check, svc = p.svc) => c(svc, p.comp, { maxStates: max, brokers }) as OracleResult, whole = (svc?: string) => hooked(hooks, () => of(check, svc));
  const ra = of(run), rb = whole(), a = kind(ra), b = kind(rb);
  if (a === b) return { k: a, a, wrong: null };
  if (b === "limit") return { k: `${a} (the other: no result)`, a, wrong: null };
  if (a === "limit") return { k: "no result (the other has one)", a, wrong: null };
  const other = a === "property" ? b : a, plain = p.svc.replace(PROPERTY, ""), pair = [a, b].includes("property") && ["deadlock", "queue_full"].includes(other) && plain !== p.svc && kind(of(run, plain)) === other && kind(whole(plain)) === other;
  const lacks = pair && a !== "property" && rb.result === "violation" ? retrace(Sem, p, rb) : null;
  return pair && !lacks ? { k: "two violations", a, wrong: null } : { k: "different", a, wrong: `${a}, and ${b}${lacks ? `; ${lacks}` : ""}` };
}
/** The component speaks first, to #1, which the body of #3 names while the broker keeps a job of it, and ends that conversation; then another job of #1 comes, which the
 *  broker does not send. (That contract has no bound of the conversations, so no search of it ends: the steps are given.) */
const SPOKEN = ["env_send jobs #1 #2", "deliver jobs #1", "env_receive jobs #1", "env_send jobs #3 #1", "deliver jobs #3", "env_receive jobs #3", "redeliver jobs #3", "deliver jobs #3", "env_receive jobs #3",
  "env_send more", "deliver more", "env_receive jobs #1", "env_receive jobs #1", "env_send jobs #1 #4", "deliver jobs #1"];
const spoken = (Sem: typeof Semantics, n?: { steps: number; kept: number }): string | null => walk(Sem, ledgerPrograms.find((x) => x.name === "a component that speaks first to a key that the broker keeps")!, 0, n, SPOKEN.length, SPOKEN);
const WALKS = 12;
const follows = (Sem: typeof Semantics, p: { name: string; svc: string; comp: string }, n?: { steps: number; kept: number }): string | null => { for (let k = 1; k <= WALKS; k++) { const w = follow(Sem, p, k, n); if (w) return w; } return null; };
const walks = (Sem: typeof Semantics, p: { name: string; svc: string; comp: string }, n?: { steps: number; kept: number }, times = WALKS): string | null => { for (let k = 1; k <= times; k++) { const w = walk(Sem, p, k, n); if (w) return w; } return null; };

// ------------------------------------------------------------------ the bound
/** How many dead letters can come after a bell that the component rings once, when it has `given` jobs: at most `most`? */
function belled(n: number): LedgerProgram & { more: string } {
  const { rnd, pick } = random(n), shape = pick(["Deliver", "Note", "Ack then Nack", "loop"] as const), more = pick(["", "loss", "reorder", "none", "time", "late"] as const);
  const max = 1 + rnd(2), dup = rnd(3), given = 2 + rnd(2), most = Math.max(0, given - rnd(3)), ans = pick(["Ack", "Nack"] as const);
  const send = (m: string) => (shape === "Ack then Nack" && ans === "Ack" ? `send jobs[${m}]!Ack  send jobs[${m}]!Nack` : `send jobs[${m}]!${ans}`);
  const contract = deliver({ queue: 2, none: more === "none", ...(shape === "Note" ? { messages: "message Note", more: "Working ! Note -> Working" } : shape === "loop" ? { ack: "Ready" } : shape === "Ack then Nack" ? { ack: "After", more: "After ! Nack -> Done" } : {}) });
  const faults = ["redeliver on jobs", `dead_letter ${1 + rnd(2)} on jobs`, ...(dup ? [`dup ${dup} on jobs`] : []), ...(more === "loss" || more === "reorder" ? [`${more} 1 on jobs`] : [])].join(", ");
  const adm = "contract Adm { message Go  queue 1  protocol { initial I  I ? Go -> I } }\n", vars = `var g: int[0..${given + 1}] = 0`, ring = `g = ${given + 1}  send bell!Gone`;
  return { name: `${shape}, ${more || "plain"}, max ${max}, dup ${dup}, ${given} jobs, ${ans}, at most ${most} (${n})`, more, want: [],
    svc: `type K = opaque\n${contract}${BELL}${more === "late" ? adm : more === "time" ? CLOCK : ""}${service(faults, `property p: after bell!Gone until jobs~Refused: at_most ${most} jobs~DeadLetter`, { max, ports: `provides bell: Bell${more === "late" ? "  provides adm: Adm" : more === "time" ? "  provides clk: Clk" : ""}`, time: more === "time" ? "time { timer lag 50ms }" : "" })}`,
    comp: more === "late" ? component(`${vars}  var h: set K max 1`, `if g < ${given} { if size(h) == 0 { g = g + 1  add m to h } } else if g == ${given} { ${ring} }`, `on adm?Go { for z in h { remove z from h  ${send("z")} } }`)
      : component(vars, `if g < ${given} { g = g + 1  ${send("m")} } else if g == ${given} { ${ring} }`, more === "time" ? "on clk?Tick(t) { }" : "") };
}

// ------------------------------------------------------------------ random programs
const RULES = ["never jobs~DeadLetter", "at_most 1 jobs~DeadLetter", "at_most 2 jobs~DeadLetter", "for each k: jobs[k]?Job precedes each jobs[k]~DeadLetter", "for each k: jobs[k]!Nack precedes each jobs[k]~DeadLetter", "for each k: after jobs[k]~DeadLetter never jobs[k]!Ack",
  "for each k: after jobs[k]!Nack never jobs[k]!Ack", "for each k: at_most 2 jobs[k]!Nack", "jobs!Ack precedes each jobs~DeadLetter", "after jobs!Ack never jobs~DeadLetter", "for each k: at_most 1 jobs[k]~DeadLetter", "after jobs~DeadLetter never jobs!Ack", "for each k: after jobs[k]!Ack never jobs[k]~DeadLetter",
  "for each k: after jobs[k]!Nack until jobs[k]?Job: never jobs[k]~DeadLetter", "jobs~DeadLetter precedes bell!Gone", "after jobs!Ack until jobs!Nack: at_most 1 jobs~DeadLetter", "after adm?Go respond jobs!Ack", "after jobs!Nack respond jobs!Ack", "for each k: after jobs[k]!Nack respond jobs[k]!Ack",
  "for each k: after jobs[k]!Nack respond jobs[k]~DeadLetter", "after jobs?Job respond bell!Gone", "jobs?Job(b) precedes each jobs~DeadLetter(b)"];
function program(n: number): LedgerProgram & { shape: string } {
  const { rnd, pick } = random(n), body = pick(["", "b: bool", "b: K", "b: Body"]), arg = body && "(b)", key = rnd(2) === 0, shape = pick(["Deliver", "Deliver", "loop", "Nack ends", "Ack then Nack", "late", "time"]);
  const rule = pick(RULES.filter((x) => body || !x.includes("(b)"))), bell = "send bell!Gone";
  const answer = () => { const x = pick(["Ack", "Nack", "Nack"]); return x === "Ack" ? `send jobs[m]!Ack${shape === "Ack then Nack" ? "  send jobs[m]!Nack" : ""}${rnd(4) ? "" : `  ${bell}`}` : "send jobs[m]!Nack"; };
  const change = () => pick(["", "if n < 2 { n = n + 1 }", "n = 0", "n = 1", "if not (m in s) and size(s) < 2 { add m to s }", "remove m from s", ...(body === "b: K" ? ["if not (b in s) and size(s) < 2 { add b to s }"] : [])]);
  const test = () => pick(["m in s", "size(s) == 0", "n == 1", "n == 2", ...(body === "b: bool" ? ["b"] : body === "b: K" ? ["b in s"] : [])]);
  const block = (d: number): string => (d && rnd(4) ? `if ${test()} { ${change()}  ${block(d - 1)} } else { ${change()}  ${block(d - 1)} }` : answer());
  let job = block(2);
  if (shape === "late") job = `if size(late) < 1 { add m to late } else { ${job} }`;
  const contract = deliver({ body, ...(shape === "loop" ? { ack: "Ready" } : shape === "Nack ends" ? { nack: "Done" } : shape === "Ack then Nack" ? { ack: "After", more: "After ! Nack -> Done" } : {}) });
  const faults = ["redeliver on jobs", `dead_letter ${1 + rnd(2)} on jobs`, ...(rnd(4) ? [] : ["loss 1 on jobs"]), ...(rnd(4) ? [] : ["dup 1 on jobs"])].join(", ");
  const go = `${pick(["", "n = 0", key ? "if not (k in s) and size(s) < 2 { add k to s }" : "n = 2", key ? "remove k from s" : ""])}${shape === "late" ? `  for z in late { remove z from late  send jobs[z]!${pick(["Ack", "Nack"])} }` : ""}`;
  return { name: `random program ${n}`, shape, want: [],
    svc: `type K = opaque\ntype Body = opaque\n${contract}contract Bell { message Gone  queue 3  protocol { initial I  I ! Gone -> I } }\ncontract Adm { message Go${key ? "(k: K)" : ""}  queue 1  protocol { initial I  I ? Go -> I } }\n${shape === "time" ? CLOCK : ""}${service(faults, rnd(8) ? `property p: ${rule}` : "goal p: reach jobs!Nack, jobs~DeadLetter, jobs!Ack", { max: 1 + (rnd(5) ? 0 : 1), dedup: rnd(4) === 0, ports: `provides bell: Bell  provides adm: Adm${shape === "time" ? "  provides clk: Clk" : ""}`, time: shape === "time" ? "time { timer lag 50ms }" : "" })}`,
    comp: component(`var n: int[0..2] = 0  var s: set K max 2${shape === "late" ? "  var late: set K max 1" : ""}`, job, `on adm?Go${key ? "(k)" : ""} { ${go} }${shape === "time" ? `  on clk?Tick(t) { n = ${rnd(3)} }` : ""}`, `on jobs[m]?Job${arg}`) };
}

// ------------------------------------------------------------------ the model
const contractOf = (more: string): Transition[] => `Ready ? Job Working, ${more}`.split(", ").map((x) => x.split(" ") as Transition);
const CONTRACTS = { Deliver: "Working ! Ack Done, Working ! Nack Ready", "Nack ends": "Working ! Ack Done, Working ! Nack Done", loop: "Working ! Ack Ready, Working ! Nack Ready", "Ack then Nack": "Working ! Ack After, Working ! Nack Ready, After ! Nack Done",
  "Nack then either": "Working ! Ack Done, Working ! Nack W2, W2 ! Nack Ready, W2 ! Ack Done", "Nack stays": "Working ! Ack Done, Working ! Nack Working" };
function setup(n: number): { p: Setup; contract: string } {
  const { rnd, pick } = random(n), contract = pick(Object.keys(CONTRACTS) as (keyof typeof CONTRACTS)[]), bell = rnd(3) === 0;
  const says = (): Setup["table"][number]["says"] => { const k = rnd(10), r: Setup["table"][number]["says"] = k < 4 ? ["Ack"] : k < 7 ? ["Nack"] : k < 8 ? (contract === "Ack then Nack" ? ["Ack", "Nack"] : contract === "Nack then either" ? ["Nack", "Nack"] : ["Nack"]) : []; return bell && rnd(2) ? (rnd(2) ? ["Bell", ...r] : [...r, "Bell"]) : r; };
  return { contract, p: { contract: contractOf(CONTRACTS[contract]), ...(rnd(4) ? { limit: 1 + rnd(3) } : {}), loss: rnd(3), dup: rnd(2), orderNone: rnd(5) === 0, dedup: rnd(5) === 0, queue: 1 + rnd(2), max: rnd(4) ? 1 : 2, keys: 1 + rnd(2), bodies: rnd(4) ? 1 : 2, table: [0, 1, 2].map(() => ({ says: says(), next: rnd(3) })), go: rnd(2) ? [pick(["Ack", "Nack"])] : null, bell } };
}
/** The model of a broker and the step function on one program: the first sequence of events of one that the other has not. */
function model(n: number, Sem: typeof Semantics = Semantics, hooks = searchHooks): string | null {
  const { p, contract } = setup(n), s = source(p), was = hooks.forget;
  hooks.forget = false; // (a message that comes back has another name)
  try { const d = compare(new Broker(p), new Steps(p, new Explorer(load("a setup", s.svc, s.comp), Sem)), 8, 150, 4_000); return d === null || d === "a limit" ? null : `${contract}, ${n}: '${d.trace}' of the ${d.only === "first" ? "model" : "step function"} only`; } finally { hooks.forget = was; }
}

// ------------------------------------------------------------------ the parts
const seeds = Array.from({ length: count }, (_x, i) => seed + i), first = <T>(xs: readonly T[], f: (x: T) => string | null): string | null => { for (const x of xs) { const w = f(x); if (w) return w; } return null; };
const RETURNS = ledgerPrograms.filter((p) => p.second), SOME = RETURNS.filter((p) => !p.name.startsWith("four")), WIDE = SOME.filter((p) => !p.svc.includes("time {")).slice(0, args.find ? undefined : 3); // (with time the search uses no worker here)
const timed = <T>(what: string, f: () => T): T => { const t = Date.now(), r = f(); console.log(`       (${what}: ${((Date.now() - t) / 1000).toFixed(1)} s)`); return r; };
if (!args.find) {
  console.log("[the programs of the proof, in both modes, their counterexamples by viz run]");
  timed("programs", () => { for (const p of ledgerPrograms) { const w = programs(check, p); line(!w, `${p.name}: ${w ?? p.want.join(" or ")}`); } });
  { const w = timed("states", () => first([...SOME, ...ledgerPrograms.filter((p, i) => !p.second && i % 8 === 0)], (p) => { const e = told(check, p); return e && `${p.name}: ${e}`; })); line(!w, `the number of states told is the least limit with that result${w ? `; ${w}` : ""}`); }
  { const w = timed("workers", () => first(WIDE, (p) => { const e = parallel(check, p); return e && `${p.name}: ${e}`; })); line(!w, `${WIDE.length} programs with a second search: the same output with two workers${w ? `; ${w}` : ""}`); }
  { const w = texts(ledgerPrograms.find((p) => p.name === "a kept message is sent again")!); line(!w, `the texts of a message that comes back without its key${w ? `; ${w}` : ""}`); }
  console.log("[the model written apart, and the step function]");
  { const w = timed("model", () => first(seeds, (n) => model(n))); line(!w, `${count} random programs: the same sequences of events${w ? `; ${w}` : ""}`); }
  console.log("[what is still to come: checkState, and the actions enabled]");
  for (const [what, ps, least] of [
    ["the examples, the cases and the programs of the proof", [...corpus(), ...ledgerPrograms], 100],
    ["the programs of the table", fs.readFileSync(new URL("./broker-table.jsonl", import.meta.url), "utf8").trim().split("\n").map((x) => JSON.parse(x) as { name: string; svc: string; comp: string }).filter((_x, i) => i % 4 === seed % 4), 15],
    ["random programs of two ports", Array.from({ length: count * 6 }, (_x, i) => twoPorts(seed + i)), count],
    ["random programs of other generators", seeds.flatMap((n) => [{ name: `a broker's program ${n}`, ...generateBroker(n) }, frontend(n)]), count / 4],
  ] as const) {
    const n = { states: 0, rest: 0, stuck: 0, refused: 0 }, w = timed("to come", () => first([...ps.entries()], ([i, p]) => { const e = coming(check, Semantics, p, n, 400, MODES[i % 2]); return e && `${p.name}: ${e}`; }));
    line(!w && n.rest >= least && n.refused < ps.length / 4, `${ps.length} ${what}, ${n.refused} refused by the types: the same in ${n.states} states, ${n.rest} of them with nothing to come, ${n.stuck} with a message that has no place${w ? `; ${w.slice(0, 700)}` : ""}`);
  }
  console.log("[a trace of the search in which nothing returns is one of viz run]");
  { const n = { steps: 0, kept: 0 }, w = spoken(Semantics, n); line(!w && n.steps === SPOKEN.length - 2, `a component that speaks first to a key that the broker keeps: ${n.steps} steps, and no other job of that key${w ? `; ${w}` : ""}`); }
  for (const [what, ps] of [
    ["the programs of the proof", ledgerPrograms], ["random programs with keys in their bodies", Array.from({ length: count * 5 }, (_x, i) => named(seed + i))],
    ["random programs with an instant or a value of a timeline in each job", Array.from({ length: count * 4 }, (_x, i) => dated(seed + i))],
    ["random programs", seeds.map(program)], ["programs of a broker's generators", Array.from({ length: count * 2 }, (_x, i) => ({ name: `a broker's program ${seed + i}`, ...(i % 2 ? generateReplies : generateBroker)(seed + i) }))],
  ] as const) {
    const n = { steps: 0, kept: 0 }, w = timed("walks", () => first(ps as readonly { name: string; svc: string; comp: string }[], (p) => walks(Semantics, p, n)));
    line(!w && n.steps > ps.length * 20 && (ps.length < count * 5 || n.kept > count), `${ps.length} ${what}: ${n.steps} steps, ${n.kept} with a key alone, whose return was left out${w ? `; ${w.slice(0, 900)}` : ""}`);
    const m = { steps: 0, kept: 0 }, v = timed("runs", () => first(ps as readonly { name: string; svc: string; comp: string }[], (p) => follows(Semantics, p, m)));
    line(!v && m.steps > ps.length * 20 && m.kept > ps.length, `the other way, runs of viz run: ${m.steps} steps, each one of the search too, ${m.kept} of them a return${v ? `; ${v.slice(0, 900)}` : ""}`);
  }
  console.log("[the search, and one that forgets nothing, takes nothing first and has no bound]");
  // (the search that forgets nothing often has no end: then a proof is compared with the states it had, and a violation there is the failure)
  const both = (ps: LedgerProgram[], what: string, hooks: Partial<typeof searchHooks>, least: number, max: number): void => timed(what, () => {
    const met = new Map<string, number>(), wrong: string[] = [];
    for (const [i, p] of ps.entries()) {
      const { k, a, wrong: w } = twice(check, Semantics, p, hooks, max, MODES[i % 2]);
      met.set(k, (met.get(k) ?? 0) + 1);
      if (w || a.startsWith("error")) wrong.push(`${p.name}: ${w ?? a}`);
    }
    const ended = [...met].filter(([k]) => !/^(limit|no result|different|two violations)/.test(k)).reduce((n, [, x]) => n + x, 0);
    line(!wrong.length && ended >= least, `${ps.length} ${what}: ${[...met].map(([k, n]) => `${k} ${n}`).join(", ")}${wrong.length ? `; ${wrong[0]}` : ""}`);
  });
  both(seeds.map(program), "random programs", WHOLE, Math.floor(count * 0.4), 2_500);
  both(Array.from({ length: count * 2 }, (_x, i) => ({ ...named(seed + i), want: [] })), "random programs with keys in their bodies", WHOLE, Math.floor(count * 0.6), 2_500);
  both(Array.from({ length: count }, (_x, i) => dated(seed + i)), "random programs with an instant or a value of a timeline in each job", WHOLE, Math.floor(count * 0.2), 2_500);
  both(seeds.map(belled), "programs with a bell, with the bound and without", { room: Infinity }, Math.floor(count * 0.5), 2_500);
}

// ------------------------------------------------------------------ mutations
{
  const S = "run/step.ts" as const, K = "check/keyed.ts" as const;
  type Gate = "walk" | "follow" | "coming" | "programs" | "bound" | "told" | "parallel" | "model" | "texts" | "twice";
  const M: (Mutation & { gate?: Gate; by: string | number })[] = [
    { name: "rule 0: a message with an instant is kept whole", file: S, from: "if (!awaits(c) || (c.k !== null && named.has(c.k as string)))", to: "if (!awaits(c) || (c.k !== null && (named.has(c.k as string) || fields.some((f) => f.type.k === \"time\"))))", by: "R0: an instant, always Ack" },
    { name: "rule 0: a message with a timeline value does not come back", file: S, from: "      const bodies = product(this.offered(p, `?${dm.slice(1)}`, fields, values));\n      for (const key of this.unwatched", to: "      if (fields.some((f) => f.type.k === \"timeline\")) continue;\n      const bodies = product(this.offered(p, `?${dm.slice(1)}`, fields, values));\n      for (const key of this.unwatched", gate: "follow", by: "a dated job, 7" },
    { name: "rule 0: a message with an instant does not come back", file: S, from: "      const bodies = product(this.offered(p, `?${dm.slice(1)}`, fields, values));\n      for (const key of this.unwatched", to: "      if (fields.some((f) => f.type.k === \"time\")) continue;\n      const bodies = product(this.offered(p, `?${dm.slice(1)}`, fields, values));\n      for (const key of this.unwatched", gate: "follow", by: "a dated job, 14" },
    { name: "rule 1: a key in the state is forgotten too", file: S, from: "(c.k !== null && named.has(c.k as string))", to: "false", by: "dedup: each refusal once" },
    { name: "rule 2: always forgotten whole (dead letters seen)", file: S, from: "if (!this.deadSeen(p.name) && (next", to: "if ((next", by: "2 jobs refused, at most 1 dead letters" },
    { name: "rule 2: comes back only with the first delivery", file: S, from: "to(n ?? 0).slice(1)", to: "to(n ?? 0).slice(9)", by: "a new body after a dead letter that nobody saw" },
    { name: "the same, by the search that forgets nothing", file: S, from: "to(n ?? 0).slice(1)", to: "to(n ?? 0).slice(9)", gate: "twice", by: "the same, and a queue that is full after more steps" },
    { name: "rule 3: no 'more than many'", file: S, from: "of n > searchHooks.many ? [false, true] : [false]", to: "of [false]", by: "four messages alike wait at once" },
    { name: "rule 3: the count of deliveries is not kept", file: S, from: "d: Conv = c.k === null ? c : { ...c, k: null,", to: "d: Conv = c.k === null ? c : { ...c, k: null, nk: c.nk && 1,", by: "the count of the waiting messages, one refusal more" },
    { name: "rule 3: the bool fields are not kept", file: S, from: "named1(fields[k].type) ? null : v", to: "named1(fields[k].type) ? null : fields[k].type.k === \"bool\" ? true : v", by: "a bool comes back as it was, refused twice" },
    { name: "rule 3: the record of dedup is not kept", file: S, from: "r === rec ? { ...r, k: null,", to: "r === rec ? { ...r, k: \"gone\",", by: "dedup: a redelivery answered from the record, with a body" },
    { name: "rule 6: the key of a forgotten message is not kept", file: S, from: "(s.wk ??= this.ports.map(() => []))[i].push(c.k);", to: "", by: "a key that only a body names: another job of it is no run" },
    { name: "the same, by the walks", file: S, from: "(s.wk ??= this.ports.map(() => []))[i].push(c.k);", to: "", gate: "walk", by: 2 },
    { name: "rule 6: only a key that no waiting message has in its body is kept", file: S, from: "const present = opaqueIn({ ...s, uk: null, wk: null, fg: null });", to: "const present = opaqueIn({ ...s, uk: null, wk: null, fg: null, cv: s.cv!.map((cs) => cs.filter((c) => !awaits(c))) });", gate: "walk", by: 2 },
    { name: "rule 6: the key goes from every port with a conversation of it on one", file: S, from: "present.has(k as string) && !s.cv![i].some((c) => c.k === k)", to: "present.has(k as string) && !s.cv!.some((cs) => cs.some((c) => c.k === k))", gate: "walk", by: 62 },
    { name: "rule 7: the key of a forgotten message is not offered", file: S, from: "else if (this.hasKey(s, i, k)) sends(", to: "else if (false) sends(", by: "a key that only a body names: its own job comes back" },
    { name: "rule 7: the new message is no return", file: S, from: "{ ...this.keyProp(i, k), from: -1 }", to: "this.keyProp(i, k)", also: [["if (n.wk?.[i].includes(key!) && a.from === undefined) throw", "if (false) throw"]], by: "a key that only a body names: another job of it is no run" },
    { name: "rule 7: a name in the body of a waiting message is no key", file: S, from: "[...c.ci, ...c.co, c.last, c.rd].some((m) => inMsg(j, m))", to: "[...c.ci, ...c.co].some((m) => inMsg(j, m))", by: "a key that the body of a waiting message names comes back before that message" },
    { name: "rule 7: a goal reached by a return needs no run without dead_letter", file: K, from: "some((b) => b.redeliver || b.deadLetter !== undefined)", to: "some((b) => b.deadLetter !== undefined)", by: "a key that only a body names: another job of it is no run" },
    { name: "Lemma X: also where the component speaks first", file: S, from: "&& ![...p.contract.trans.get(p.contract.initial)!.keys()].some((dm) => dm[0] === Semantics.peerRecvDir(p))", to: "", gate: "walk", by: SPOKEN[0] },
    { name: "Lemma S: a late copy of a forgotten message asks for a place", file: S, from: "if (dup) for (const x of n", to: "if (dup && !this.held(s, i, null)) for (const x of n", gate: "follow", by: "a late copy needs no place" },
    { name: "Lemma S: no late copy of a message whose last Nack was taken", file: S, from: "for (const x of n !== undefined ? to(n + 1) : [{}])", to: "for (const x of n !== undefined ? to(n) : [{}])", gate: "follow", by: 45 },
    { name: "Lemma S: a delivery that came back is no copy", file: S, from: "ci: type === \"redeliver\" ? [copyOf(m)] : []", to: "ci: type === \"redeliver\" ? [m] : []", gate: "follow", by: 751 },
    { name: "Lemma S: the peer's side is never back at the start", file: S, from: "ways.push({ type: \"resend\", ...x, start: true });", to: "void 0;", gate: "follow", by: 45 },
    { name: "Lemma R: no new message after a give-up that nobody saw", file: "check/waiting.ts", from: "if (plain) return plain;", to: "return plain;", by: "a new job of a key that only a body names, after a give-up that nobody saw" },
    { name: "rule 4: the key is always a new one", file: S, from: "v === fresh || (present.has(v as string)", to: "v === fresh || (false && present.has(v as string)", by: "a violation that only a wrong name gives: the second search proves" },
    { name: "rule 4: also a key that a property watches", file: S, from: "&& !watched.has(v) &&", to: "&&", by: "a watched key is not the key of a forgotten one" },
    { name: "rule 4: also a key of an open conversation", file: S, from: "&& !s.cv![i].some((c) => c.k === v)", to: "", by: "a new body after a dead letter that nobody saw" },
    { name: "c: only when nothing is on its way", file: S, from: "((!c.ci.length && !c.co.length) || this.due(this.ports[i].name, c) || this.budget(s, \"dup\", i) >= 0)", to: "(!c.ci.length && !c.co.length)", by: "the give-up overtakes the job" },
    { name: "c: past what is on its way, without a dup", file: S, from: "((!c.ci.length && !c.co.length) || this.due(this.ports[i].name, c) || this.budget(s, \"dup\", i) >= 0)", to: "true", by: "a violation that only a wrong name gives: the second search proves" },
    { name: "c: the dup is not spent", file: S, from: "if ((c.ci.length || c.co.length) && !this.due(p.name, c)) this.spend(n, this.budget(n, \"dup\", i));", to: "", by: "one dup is one overtaking" },
    { name: "A1: the message on its way holds the place of its own redelivery", file: S, from: "!(x === c && c.rd) && ", to: "", by: "the redelivery overtakes the job" },
    { name: "the last Nack: the give-up at the take", file: S, from: "rd, nk: nk! + 1, ev: p.contract.initial });", to: "rd, nk: nk! + 1, ev: p.contract.initial }); { const d = this.giveUp(i, c, this.keyProp(i, c.k)), v = this.observe(n, d); return v ? { k: \"violation\", kind: \"property\", property: v, state: n, events: [d] } : { k: \"ok\", state: n, events: [d], outcome: \"received\" }; }", by: "2 jobs refused, at most 1 dead letters" },
    { name: "the last Nack: what is on its way is not made stale", file: S, from: "            gone(c);\n            Object.assign", to: "            Object.assign", by: "an Ack after the last Nack says nothing" },
    { name: "no message of a key while the component works on the one given up", file: S, from: "if (this.maySend(s, i, c)) sends", to: "if (this.maySend(s, i, c) && !(this.brokerOf(port) && c.gu && c.o === 1)) sends", by: "a dead letter of a job that was never received" },
    { name: "the end of a job with no answer is not to come", file: S, from: "return this.due(p, c) || (!!c.rd && this.spent(p, c) &&", to: "return this.due(p, c) || (false && this.spent(p, c) &&", by: "the end of a job with no answer is still to come: its dead letter is owed" },
    { name: "the end of a job is to come with a delivery left", file: S, from: "return this.due(p, c) || (!!c.rd && this.spent(p, c) &&", to: "return this.due(p, c) || (!!c.rd &&", by: "with a delivery left, the broker may never send again" },
    { name: "with reads a state is not checked on arrival", file: K, from: "const c = stateFailure(s);\n      if (c) return c;", to: "const c = stateFailure(s);\n      if (c?.kind === \"runtime_error\") return c;", by: "a read in a state where an answer is owed" },
    { name: "a new message is to come also where the port has no place", file: S, from: "const can = (this.mayOpen(s, i) && (", to: "const can = (cs.length < this.cap(i) && (", by: "a silent component of all the keys: its place is taken, so nothing comes" },
    { name: "the same, by the model", file: S, from: "const can = (this.mayOpen(s, i) && (", to: "const can = (cs.length < this.cap(i) && (", gate: "model", by: 6 },
    { name: "a new message is to come under the key of one that the broker keeps, on an instance's port", file: S, from: "this.freeKey(s, i, this.kind[i] === \"inst\" ? s.ik! : null)", to: "!(this.kind[i] === \"inst\" && this.usedKey(s, i, s.ik))", by: "a client that waits, and a broker that need not send again" },
    { name: "the same, by the actions", file: S, from: "this.freeKey(s, i, this.kind[i] === \"inst\" ? s.ik! : null)", to: "!(this.kind[i] === \"inst\" && this.usedKey(s, i, s.ik))", gate: "coming", by: "a client that waits, and a broker that need not send again" },
    { name: "a used key is free, by the actions", file: S, from: "return !this.usedKey(s, i, k) && !s.cv![i].some((c) => c.k === k && c.rd); }", to: "return !s.cv![i].some((c) => c.k === k && c.rd); }", gate: "coming", by: "a frontend's program 19" },
    { name: "the last Nack: its end is not to come (obligation)", file: S, from: " || s.cv![i].some((c) => this.ends(i, c))) free", to: " ) free", by: "the end is still to come: an obligation" },
    { name: "the end of a message needs a place", file: S, from: "(c.o === 0 && !this.spent(p, c))", to: "c.o === 0", by: "an answered job given up at the cost of a dup, while another has the place" },
    { name: "the bound: max + 1 also with dup", file: S, from: "(n, f) => n + (f.kind === \"dup\"", to: "(n, f) => n + (false && f.kind === \"dup\"", by: "an answered job given up at the cost of a dup, while another has the place" },
    { name: "first: the settlement alone, with a loss left", file: S, from: "return c.rd && !c.co[0].g && this.budget(s, \"loss\", i) >= 0 ?", to: "return false ?", by: "a lost Ack after a refusal" },
    { name: "first: only the loss of the answer", file: S, from: "? [take, {", to: "? [{", by: "a lost Ack after a refusal" },
    { name: "first: also with a dup left", file: S, from: " || this.budget(s, \"dup\", i) >= 0) continue;", to: ") continue;", by: "an answered job given up at the cost of a dup, while another has the place" },
    { name: "a violation with a message that comes back is given as the search has it", file: K, from: "if (r.steps.some((x) => comesBack(x.act))) return real(", to: "if (false) return real(", by: "2 jobs refused, at most 1 dead letters" },
    { name: "a message that comes back is the last one sent, and no other", file: "check/waiting.ts", from: "  const go = (list", to: "  left = 3; const go = (list", by: "2 jobs refused, at most 1 dead letters" },
    { name: "a violation that no run gives ends the search", file: K, from: "if (unsures === known) return r;", to: "return r;", by: "a violation that only a wrong name gives: the second search proves" },
    { name: "no second search, and a proof is claimed", file: K, from: "  if (unsures) return again();\n", to: "", also: [["      if (unsures >= MISSES) return again();\n", ""]], by: "the key named after it was forgotten" },
    { name: "no second search for a goal", file: K, from: "    if (!sure) return again();\n", to: "", by: "a goal that only a wrong name reaches" },
    { name: "no second search for a goal, with time", file: K, from: "if (goalAt[i].every((id) => byReturn.has(id))) return again();", to: "", by: "the same with time" },
    { name: "the second search forgets too", file: K, from: "workers: undefined }, undefined, true);", to: "workers: undefined }, undefined, false);", by: "the same with time" },
    { name: "the text of a kept message that is sent again", file: "run/render.ts", from: "if (a.from !== undefined) return `FAULT", to: "if (false) return `FAULT", gate: "texts", by: "a kept message is sent again" },
    { name: "names of forgotten messages are used again", file: S, from: "    if (this.opts.noteForgotten) this.note(n, [key, ...values]);", to: "    ", by: "2 lost answers, at most 1 dead letters" },
    { name: "the ends of unseen messages are not added", file: "run/run.ts", from: "opts.ends && (a", to: "false && (a", by: "the ends of unseen messages: one message" },
    { name: "only one end is added", file: "run/run.ts", from: "{ const end = apply(a, []); if (end) return end; }\n    opts.atEnd", to: "{ const end = apply(a, []); if (end) return end; break; }\n    opts.atEnd", by: "the ends of unseen messages: two messages" },
    { name: "no ends in a plain counterexample", file: K, from: "{ trace: r.steps, maxStates, ends: atRest(r) }", to: "{ trace: r.steps, maxStates }", by: "the ends of unseen messages: one message" },
    { name: "no ends after a return", file: K, from: "{ ...how, maxStates, ends: atRest(f) }, (x)", to: "{ ...how, maxStates }, (x)", by: "the ends of unseen messages: after a message of another port came back" },
    { name: "no ends with time", file: K, from: "{ trace: acts, maxStates, ...how, ends: atRest(f) }", to: "{ trace: acts, maxStates, ...how }", by: "the ends of unseen messages: with time" },
    { name: "no ends with a timeline", file: K, from: "{ trace: acts, maxStates, ends: atRest(f) }", to: "{ trace: acts, maxStates }", by: "the ends of unseen messages: with a timeline" },
    { name: "a date of a message that comes back is written as the search has it", file: K, from: "a.type === \"env_send\" || comesBack(a) ?", to: "a.type === \"env_send\" ?", by: "a message that comes back has a date" },
    { name: "the ends are given to viz run and not shown", file: K, from: "return { ...r, steps: ran.steps };", to: "return r;", by: "the ends of unseen messages: one message" },
    { name: "the bound: one less", file: S, from: "this.max(i) + (isDeliver(p) ? 0 : 1)", to: "this.max(i) + (isDeliver(p) ? 0 : 1) - 1", gate: "bound", by: 33 },
    { name: "parallel: a violation of a worker is not looked at again", file: K, from: "redo: store.inlined !== inl || (!!f && !!service.broker),", to: "redo: store.inlined !== inl,", gate: "parallel", workers: true, by: "a violation that only a wrong name gives: the second search proves" },
    { name: "the states told are those of the second search alone", file: K, from: "{ states: spent + r.states }", to: "{ states: r.states }", gate: "told", by: "the key named after it was forgotten" },
  ];
  const fails = (gate: Gate, by: string | number, run: Check, Sem?: typeof Semantics, hooks?: typeof searchHooks, stats?: typeof parStats, Show?: typeof Renderer): string | null => {
    const p = typeof by === "string" && by.startsWith("a dated job") ? dated(Number(/\d+$/.exec(by)![0])) : ledgerPrograms.find((x) => x.name === by);
    if (gate === "follow") { if (typeof by === "number") return follows(Sem!, named(by)); for (let k = 1; k <= 200; k++) { const w = follow(Sem!, p!, k); if (w) return w; } return null; }
    if (gate === "walk") return by === SPOKEN[0] ? spoken(Sem!) : walks(Sem!, typeof by === "number" ? named(by) : p!);
    if (gate === "coming") return coming(run, Sem!, typeof by === "number" ? twoPorts(by) : p ?? frontend(Number(/\d+$/.exec(by)![0])));
    if (gate === "model") return model(by as number, Sem, hooks);
    if (gate === "bound") { const b = belled(by as number), f = () => kind(run(b.svc, b.comp, { maxStates: 2_500 }) as OracleResult), w = hooked({ room: Infinity }, () => kind(check(b.svc, b.comp, { maxStates: 2_500 }) as OracleResult)), a = f(); return a === w || [a, w].includes("limit") ? null : `${a}, and ${w} with no bound`; }
    if (!p) throw new Error(`no program named ${by}`);
    if (gate === "twice") return twice(run, Sem!, p, WHOLE, 2_500).wrong;
    return gate === "programs" ? programs(run, p) : gate === "told" ? told(run, p) : gate === "texts" ? texts(p, Show) : parallel(run, p, stats);
  };
  console.log("[mutations; each must fail on the program that it names]");
  await eachMutant(M, async (m, run, loadFile) => {
    const { gate = "programs", by } = m as (typeof M)[number], step = (await loadFile(S)) as { Semantics: typeof Semantics; searchHooks: typeof searchHooks }, { Renderer: Show } = (await loadFile("run/render.ts")) as { Renderer: typeof Renderer }, par = (await loadFile("check/par.ts")) as { parStats: typeof parStats; disposePools(): void };
    const bad = (x: string | number) => { try { return fails(gate, x, run, step.Semantics, step.searchHooks, par.parStats, Show); } catch (e) { return (e as Error).message.slice(0, 150); } };
    if (args.find) {
      const hits: [number, string | number][] = [];
      for (const x of gate === "model" || gate === "bound" ? seeds : gate === "coming" || gate === "walk" || gate === "follow" ? Array.from({ length: count * 6 }, (_x, i) => seed + i) : (gate === "parallel" ? WIDE : ledgerPrograms).map((p) => p.name)) { const t = Date.now(); if (hits.length < 5 && bad(x)) hits.push([Date.now() - t, x]); }
      par.disposePools();
      console.log(`FIND ${m.name}\t${JSON.stringify(hits.sort((x, y) => x[0] - y[0])[0]?.[1] ?? null)}\t${JSON.stringify(hits)}`);
      return;
    }
    const t = Date.now(), w = bad(by), s = Math.round((Date.now() - t) / 1000);
    par.disposePools(); // (its workers hold the copy's files)
    line(w !== null, `${m.name}: ${w === null ? "NOT FOUND" : `fails '${by}': ${w.slice(0, 130)}`}${s > 4 ? ` (${s} s)` : ""}`);
  }, true);
}
disposePools();
console.log(failures ? `${failures} FAILED, ${passes} passed` : `all ${passes} checks passed`);
process.exitCode = failures ? 1 : 0;
