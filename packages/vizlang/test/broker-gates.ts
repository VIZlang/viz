// The programs and the gates of test/broker-ledger.ts (docs/design/f9-redelivery-proof.md, section 8), for it and for the sweep of its rules
// (test/differential/sweep-broker.ts). Each gate takes one program: null, or what is wrong.
import type { CheckOptions } from "../src/check/explore.js";
import { DslComponent } from "../src/check/impl.js";
import { runComponent, type OracleResult } from "../src/check/oracle.js";
import { check } from "./search-alone.js";
import { parStats } from "../src/check/par.js";
import { orderedIn } from "../src/lang/ordered.js";
import { comesBack } from "../src/check/waiting.js";
import { Renderer } from "../src/run/render.js";
import type { RService, RType, Value } from "../src/lang/typecheck.js";
import { type Action, type Conv, isFault, opaqueIn, Semantics, searchHooks, type State, type StepResult } from "../src/run/step.js";
import { load } from "./broker-corpus.js";
import { Explorer } from "./broker-explorer.js";
import { BELL, CLOCK, component, deliver, ledgerPrograms, service, type LedgerProgram } from "./broker-ledger-programs.js";
import { Broker, compare, source, Steps, type Setup, type Transition } from "./broker-model.js";
import { generateFrontend } from "./differential/generate-frontend.js";

export const random = (n: number) => { let x = (n * 7919 + 1) >>> 0; const rnd = (k: number): number => { x = (x + 0x6d2b79f5) >>> 0; let t = Math.imul(x ^ (x >>> 15), 1 | x); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) % k; }; return { rnd, pick: <T>(xs: readonly T[]): T => xs[rnd(xs.length)] }; };
export type Check = typeof check;
export type Stats = NonNullable<CheckOptions["stats"]>;
export const MODES = [undefined, "native"] as const, LIMIT = 20_000;
export const kind = (r: OracleResult): string => (r.result === "violation" ? r.kind : r.result === "inconclusive" ? "limit" : r.result === "error" ? `error: ${r.errors[0].message}` : r.result);
/** Runs `f` with the hooks of the search set. */
export function hooked<T>(h: Partial<typeof searchHooks>, f: () => T): T { const was = { room: undefined, ...searchHooks }; Object.assign(searchHooks, h); try { return f(); } finally { Object.assign(searchHooks, was); } }
/** The search that forgets nothing, takes nothing first, and has no bound of conversations. */
export const WHOLE = { forget: false, first: false, room: Infinity };

// ------------------------------------------------------------------ the programs
/** The result of one program in both modes, and the counterexample as the user has it, run by `viz run`: null, or what is wrong. */
export function programs(run: Check, p: LedgerProgram): string | null {
  for (const brokers of MODES) {
    const stats: Stats = {}, r = run(p.svc, p.comp, { maxStates: LIMIT, brokers, stats }) as OracleResult, at = `${brokers ?? "reference"}: `;
    if (!(p.want as string[]).includes(kind(r))) return `${at}${kind(r)}${r.result === "inconclusive" ? ` (${r.code})` : ""}, not ${p.want.join(" or ")}`;
    // (a step of the source is found at once; one that treats alike conversations differently was told by this before the rebuild had a second look: item3-proof.md, 9.2)
    if (stats.looks) return `${at}${stats.looks} steps of a counterexample are found in the stored order of the conversations only`;
    if (!!stats.second !== !!p.second) return `${at}${p.second ? "no" : "a"} second search`;
    if (r.result !== "violation" || r.kind === "unreachable_goal") continue;
    if (r.steps.some((x) => (x.act as { from?: number } | undefined)?.from !== undefined)) return `${at}a step that is only the search's`;
    const w = runComponent(p.svc, p.comp, { trace: JSON.parse(JSON.stringify(r.steps)) }) as OracleResult;
    if (w.result !== "violation" || w.kind !== r.kind || w.property !== r.property) return `${at}viz run on the steps: ${w.result}`;
  }
  return null;
}
/** The number of states told, as the limit, gives the same result, and one less does not end. */
export function told(run: Check, p: LedgerProgram): string | null {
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
export function texts(p: LedgerProgram, Show: typeof Renderer = Renderer): string | null {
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
export function parallel(run: Check, p: LedgerProgram, stats = parStats): string | null {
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
export function twoPorts(n: number): { name: string; svc: string; comp: string } {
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
export const frontend = (n: number) => { const x = generateFrontend(n); return { name: `a frontend's program ${n}`, svc: x.service, comp: x.component }; };
/** `checkState` says from the state whether anything is still to come, and `enabled` lists it: the two on each state of the search of `p`. `n` counts the states, and
 *  those with nothing to come. Null, or a state in which they differ. */
export function coming(run: Check, Sem: typeof Semantics, p: { svc: string; comp: string }, n = { states: 0, rest: 0, stuck: 0, refused: 0 }, maxStates = 400, brokers?: "native"): string | null {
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
      } else if (isFault(a) || lateAck(a)) continue; // (a late Ack need not come)
      free = true;
      if (a.type !== "env_send" || !this.ports.find((x) => x.name === a.port)!.provided) quiet = true;
    }
    // a broker that never takes a late Ack sends the message again and again: whether anything happens, by the steps (a delivery that is rejected, or answered by a record, has no event)
    for (const [i, cs] of s.cv?.entries() ?? []) for (const [from, c] of cs.entries()) if (!free && c.rd?.l) for (let t = s, n = 0; n < 9; n++) {
      const port = this.ports[i].name, its = (x: Action) => x.type === "redeliver" && x.port === port && (x.from === undefined ? this.kind[i] !== "keyed" || x.key === c.k : x.from === from), again = this.enabled(t, values).find(its);
      if (!again) break;
      const sent = this.step(t, again);
      if (sent.k !== "ok" || sent.events.length) { free = true; break; }
      const got = this.step(sent.state, { type: "deliver", port, ...(this.kind[i] === "keyed" ? { key: c.k } : {}) });
      // (a record that has the Ack gives it again, and the broker takes it: rule 12)
      if (got.k !== "ok" || got.events.length || got.state.cv![i].some((x) => x.k === c.k && x.co.some((m) => m.m === "Ack" && !m.g))) { free = true; break; }
      t = got.state;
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
export function named(n: number): { name: string; svc: string; comp: string } {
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
/** Programs whose answers come in a later step: rules 9 to 11, with what a broker may do with the job before it takes the `Ack`, or takes it after all */
export function tardy(n: number): LedgerProgram {
  const { rnd, pick } = random(n), dead = pick([0, 2, 3, 3]), note = rnd(3) === 0, fin = rnd(4) === 0, none = rnd(5) === 0, held = () => pick(["x = m", "x = m", "send jobs[m]!Nack", "send jobs[m]!Ack"]), to = () => rnd(3);
  const job = `if n == 0 { n = ${1 + rnd(2)}  x = m } else if n == 1 { n = ${to()}  ${held()} } else { n = ${to()}  ${held()} }`, ack = `${fin ? "send jobs[x]!Fin  " : ""}send jobs[x]!Ack`;
  const faults = ["redeliver on jobs", ...(dead ? [`dead_letter ${dead} on jobs`] : []), ...(rnd(4) ? [] : ["loss 1 on jobs"]), ...(rnd(4) ? [] : ["dup 1 on jobs"]), ...(none || rnd(4) ? [] : ["reorder 1 on jobs"])];
  const asks = pick(["property p: for each k: after jobs[k]!Nack never jobs[k]!Ack", "property p: for each k: after jobs[k]!Ack never jobs[k]!Nack", "property p: at_most 2 jobs!Ack", "property p: at_most 3 jobs?Job", "goal g: reach jobs!Ack, jobs!Nack",
    ...(dead ? ["property p: for each k: after jobs[k]!Ack never jobs[k]~DeadLetter", "property p: at_most 1 jobs~DeadLetter"] : []), ...(note ? ["property p: for each k: after jobs[k]!Nack never jobs[k]?Note"] : [])]);
  return { name: `late answers, ${n}`, want: [], svc: `type K = opaque\n${deliver({ queue: fin ? 2 : 1, none, messages: `${note ? "message Note  " : ""}${fin ? "message Fin" : ""}`, more: `${note ? "Ready ? Note -> Working  " : ""}${fin ? "Working ! Fin -> Told  Told ! Ack -> Done" : ""}` })}contract Adm { message Go  queue 1  protocol { initial I  I ? Go -> I } }
service W { provides jobs: Deliver max ${1 + rnd(2)}${rnd(5) ? "" : " dedup"}  provides adm: Adm  faults { ${faults.join(", ")} }  ${asks} }`,
    comp: `component C for W { var n: int[0..2] = 0  var x: K  on jobs[m]?Job { ${job} }${note ? "  on jobs[m]?Note { send jobs[m]!Ack }" : ""}  on adm?Go { if x != none { ${rnd(4) ? ack : `if n == 1 { ${ack} } else { send jobs[x]!Nack }`}  x = none } } }` };
}
/** The programs of `tardy` in the settings that they do not have: a timeline value or an instant in each job, a component `per` key, or two more ports with a broker, of which one answers late too */
export function apart(n: number): LedgerProgram {
  const p = tardy(n), way = n % 4, name = `late answers apart, ${n}`;
  if (way < 2) return { name, want: [], svc: `${way ? "type H = timeline back 1 max 1\n" : ""}${p.svc.replace("message Job", `message Job(t: ${way ? "H[0..2]" : "time[0s .. 2s]"})`).replace("faults {", way ? "faults {" : "time { timer lag 1s }  faults {")}`, comp: p.comp.replace("?Job {", "?Job(t) {") };
  if (way === 2) return { name, want: [], svc: p.svc.replace("contract Adm {", "contract Adm { key m: K ").replace(/Deliver max \d/, "Deliver").replaceAll("for each k: ", "").replaceAll("[k]", ""),
    comp: p.comp.replace("for W {", "for W per m: K {").replace("var x: K", "var x: bool = false").replaceAll("x = m", "x = true").replaceAll("x = none", "x = false").replaceAll("if x != none", "if x").replace(/\[[mx]\]/g, "") };
  const late = p.svc.includes("message Fin") ? "send late[y]!Fin  send late[y]!Ack" : "send late[y]!Ack";
  return { name, want: [], svc: p.svc.replace("provides adm:", "provides late: Deliver max 1  provides soon: Deliver max 1  provides adm:").replace("faults {", `faults { redeliver on late, redeliver on soon, dead_letter 2 on ${n % 8 === 3 ? "late" : "soon"}, `),
    comp: p.comp.replace("var x: K", "var x: K  var y: K").replace("on adm?Go {", `${p.svc.includes("message Note") ? "on late[m]?Note { send late[m]!Ack }  on soon[m]?Note { send soon[m]!Ack }  " : ""}on late[m]?Job { if y == none { y = m } else { send late[m]!Nack } }  on soon[m]?Job { if n == 0 { send soon[m]!Nack } else { send soon[m]!Ack } }  on adm?Go { if y != none { ${late}  y = none }  `) };
}
/** The program `named(n)` with an instant (n even) or a value of a timeline in each job, which the component keeps: rule R0 */
export function dated(n: number): LedgerProgram {
  const p = named(n), at = n % 2 ? "H[0..2]" : "time[0s .. 2s]", type = n % 2 ? "H" : "time";
  return { name: `a dated job, ${n}`, want: [], svc: `${n % 2 ? "type H = timeline back 1 max 1\n" : ""}${p.svc.replace(/message Job\(([^)]*)\)/, `message Job($1, t: ${at})`).replace("faults {", n % 2 ? "faults {" : "time { timer lag 1s }  faults {")}`,
    comp: p.comp.replace(/^([^{]*)\{/, `$1{ var at: ${type} `).replace(/\?Job\(b\) \{/, "?Job(b, t) { at = t ") };
}
/** `act` with a value for each timeline field and each instant of the message that it delivers: the start of the window, its end, or between */
export function placed(service: RService, s: State, act: Action, rnd: (n: number) => number): Action {
  if (act.type !== "deliver" || act.late) return act;
  const i = service.ports.findIndex((x) => x.name === act.port), q = act.key === undefined ? s.ci[i] : s.cv![i].find((x) => x.k === act.key)?.ci, m = q?.[act.index ?? 0];
  const types = m ? service.ports[i].contract.messages.get(m.m)!.fields.map((f) => f.type) : [];
  const lines = types.flatMap((t) => (t.k === "timeline" && t.win ? [t.win.lo + rnd(t.win.hi - t.win.lo + 1)] : [])), times = types.flatMap((t) => (t.k === "time" ? [t.lo! + rnd(2) * (t.hi! - t.lo!)] : []));
  return { ...act, ...(lines.length ? { lines } : {}), ...(times.length ? { times } : {}) } as Action;
}
export const lateAck = (x: Action): boolean => x.type === "env_receive" && x.late_ack === "taken";
/** An action as the lists of steps here have it */
export const step = (x: Action): string => [x.type, x.port, x.key, ...("values" in x ? x.values ?? [] : []), ...((x as { index?: number }).index ? [`at ${(x as { index?: number }).index}`] : []), ...("late_ack" in x ? [x.late_ack === "taken" ? "late Ack" : "past the late Ack"] : [])].filter((v) => v !== undefined && v !== null).join(" ");
/** A walk of the search (`A`) in which nothing returns, each step made by the step function of `viz run` too (`E`): it has the step, with the same events, and the
 *  component is in the same state. Null, or the step that is the search's alone. `n` counts the steps, and those that a return was left out of. */
export function walk(Sem: typeof Semantics, p: { name: string; svc: string; comp: string }, seed0: number, n = { steps: 0, kept: 0 }, length = 24, script?: readonly string[]): string | null {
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
 *  that the search has not. Each name is of one type (Lemma U).
 *  `alone`: `E` is `viz run` as the user has it, which shares none of the search's shortcuts: no bound of the conversations, and no answer taken first. The answers stay
 *  on their way longer there, and the search may take or lose one at any place between two other steps (Lemmas C and T: neither has an event); and at rest in `E` the search is at rest.
 *  A run where the search has more than SETTLED states is left there: `n.left` counts them. */
export const SETTLED = 600;
export function follow(Sem: typeof Semantics, p: { name: string; svc: string; comp: string }, seed0: number, n: { steps: number; kept: number; left?: number } = { steps: 0, kept: 0 }, length = 30, alone = false): string | null {
  const { service, component: c } = load(p.name, p.svc, p.comp), { rnd } = random(seed0), impl = new DslComponent(c, service);
  const a = new Sem(service, impl, { brokerSearch: true }), e = new Sem(service, impl, alone ? {} : { brokerSearch: true, keepWaiting: true });
  if (c.per || /ordered/.test(p.svc)) return null;
  const s0 = a.initial(), t0 = e.initial();
  if (s0.k !== "ok" || t0.k !== "ok") return null;
  let set = [s0.state], t = t0.state, top = 0;
  const type = new Map<string, string>(), says = new Map<string, boolean>(), said: string[] = [], name = (x: RType) => (x as { name: string }).name;
  const told = (r: StepResult): string => JSON.stringify([r.k, "events" in r ? r.events.filter((x) => x.msg !== "DeadLetter" || p.svc.includes(`${x.port}~DeadLetter`)) : 0]);
  const own = (s: State) => JSON.stringify([s.v, s.mon, s.goal]);
  const settles = (x: Action): boolean => (x.type === "env_receive" || (x.type === "lose" && x.queue === "from_component")) && !!service.broker?.[x.port];
  /** the states and those after the broker took, or lost, some of the answers on their way in them */
  const settled = (from: State[]): State[] => {
    const all = new Map(from.map((s) => [JSON.stringify(s), s])), todo = [...all.values()];
    for (let s = todo.pop(); s && all.size <= SETTLED; s = todo.pop()) for (const x of a.enabled(s, () => [])) {
      if (!settles(x)) continue;
      const r = a.step(s, { ...x, watch: [], order: [] } as Action, []);
      if (r.k !== "ok" || r.events.length) throw new Error(`${p.name}: an answer taken with ${r.k}`);
      const id = JSON.stringify(r.state);
      if (!all.has(id)) { all.set(id, r.state); todo.push(r.state); }
    }
    return [...all.values()];
  };
  for (let k = 0; k < length; k++) {
    const has = [...new Set(JSON.stringify(t).match(/#\d+/g) ?? [])], fresh = new Map<string, string>();
    const only = (names: readonly string[]) => (x: RType): Value[] => (x.k !== "opaque" ? (x.k === "enum" ? x.values : x.k === "bool" ? [false, true] : x.k === "int" ? [x.lo, x.hi] : [null]) : names.filter((v) => type.get(v) === name(x)));
    const values = (x: RType): Value[] => { if (x.k === "opaque" && !fresh.has(name(x))) { const v = `#${++top}`; fresh.set(name(x), v); type.set(v, name(x)); } return only([...has, ...fresh.values()])(x); };
    const all = e.enabled(t, values), takes = all.filter((x) => x.type === "env_receive" && !lateAck(x)), lates = all.filter(lateAck), own1 = all.filter((x) => x.type === "env_send" && has.includes(x.key as string)), rest = all.filter((x) => x.type !== "env_send");
    // (an answer is taken first, as the search does it: Lemma T)
    const others = all.filter((x) => !settles(x)), from = lates.length && !rnd(4) ? lates : alone ? (others.length && (takes.length ? rnd(8) : 1) ? (rest.some((x) => !settles(x)) && rnd(5) < 3 ? rest.filter((x) => !settles(x)) : own1.length && rnd(2) ? own1 : others) : all) : takes.length ? takes : rest.length && rnd(5) < 3 ? rest : own1.length && rnd(2) ? own1 : all;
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
    if (alone) {
      set = settled(set);
      if (set.length > SETTLED) { n.left = (n.left ?? 0) + 1; return null; }
    }
    for (const s of set) {
      if (alone && settles(act)) { next.set(JSON.stringify(s), s); continue; }
      const back = !!service.broker?.[act.port!] && (act.type === "redeliver" || act.type === "resend") && !s.cv?.[j].some((x) => x.k === act.key);
      // (a step with a message that the search forgot, which nobody sees, may be none of it: also a redelivery that the `dedup` record answers,
      // and the copy of it that is still on its way before a new message of the key)
      if (act.type !== "env_send" && act.key !== undefined && (replay || !s.cv?.[j].some((x) => x.k === act.key)) && r.k === "ok" && told(r) === told({ k: "ok", state: s, events: [] }) && own(r.state) === own(s)) next.set(JSON.stringify(s), s);
      for (const x of a.enabled(s, only(names))) {
        if (x.port !== act.port || x.key !== act.key) continue;
        if (back) { if (!was?.rd || !(x.type === "env_send" || comesBack(x)) || JSON.stringify((x as { values?: Value[] }).values) !== JSON.stringify(was.rd.a)) continue; } else if (JSON.stringify(place(s, x)) !== JSON.stringify(place(t, act))) continue;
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
    set = alone ? [...next.values()] : [...next.values()].slice(0, 200); t = r.state;
    if (alone) {
      const rests = e.checkState(t)?.kind;
      if (rests && !settled(set).some((s) => a.checkState(s)?.kind === rests)) return `${p.name}, run ${seed0}: a ${rests} that the search has not: ${said.join(" ")}`;
    }
  }
  return null;
}
/** A counterexample of property `property` that another search gave, in the search `Sem`: a run of it with the same events that ends in the same violation. Its steps may have another order where they
 *  have no event (Lemmas C and T: the search takes an answer where it is given, so the steps cannot be compared one by one as in `follow`). Every run with those events is looked at. Null, or what the search has not. */
export function retrace(Sem: typeof Semantics, p: { name: string; svc: string; comp: string }, given: Extract<OracleResult, { result: "violation" }>): string | null {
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
export const PROPERTY = / property p: [^\n]*(?= \}\s*$)/;
/** The search `run` of `p` and the one with the hooks `hooks`: what both say, or how they differ. A program may have two violations, and each search gives the one with the fewest steps in it; with the
 *  bound the property may need more. Then, without the property, both must have the other violation; and where it is this search that does not give the property, it must have the counterexample of the other. */
export function twice(run: Check, Sem: typeof Semantics, p: { name: string; svc: string; comp: string }, hooks: Partial<typeof searchHooks>, max: number, brokers?: "native"): { k: string; a: string; wrong: string | null } {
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
export const SPOKEN = ["env_send jobs #1 #2", "deliver jobs #1", "env_receive jobs #1", "env_send jobs #3 #1", "deliver jobs #3", "env_receive jobs #3", "redeliver jobs #3", "deliver jobs #3", "env_receive jobs #3",
  "env_send more", "deliver more", "env_receive jobs #1", "env_receive jobs #1", "env_send jobs #1 #4", "deliver jobs #1"];
export const spoken = (Sem: typeof Semantics, n?: { steps: number; kept: number }): string | null => walk(Sem, ledgerPrograms.find((x) => x.name === "a component that speaks first to a key that the broker keeps")!, 0, n, SPOKEN.length, SPOKEN);
export const WALKS = 12;
export const follows = (Sem: typeof Semantics, p: { name: string; svc: string; comp: string }, n?: { steps: number; kept: number; left?: number }, alone = false): string | null => { for (let k = 1; k <= WALKS; k++) { const w = follow(Sem, p, k, n, 30, alone); if (w) return w; } return null; };
export const walks = (Sem: typeof Semantics, p: { name: string; svc: string; comp: string }, n?: { steps: number; kept: number }, times = WALKS): string | null => { for (let k = 1; k <= times; k++) { const w = walk(Sem, p, k, n); if (w) return w; } return null; };

/** With an `Ack` on its way, the search takes it first and alone (Lemma T); `viz run` has every other action too, the next job of another key among them */
export function unhurried(Sem: typeof Semantics): string | null {
  const p = ledgerPrograms.find((x) => x.name === "one lost Ack, at most one dead letter")!, { service, component: c } = load(p.name, p.svc, p.comp), impl = new DslComponent(c, service);
  const list = (o: { brokerSearch?: boolean }): string => {
    const sem = new Sem(service, impl, o), s0 = sem.initial();
    if (s0.k !== "ok") return "no first state";
    let s = s0.state;
    for (const x of [{ type: "env_send", port: "jobs", key: "#1", msg: "Job", values: [] }, { type: "deliver", port: "jobs", key: "#1" }] as Action[]) { const r = sem.step(s, x, []); if (r.k !== "ok") return `${step(x)} gives ${r.k}`; s = r.state; }
    return sem.enabled(s, () => ["#1", "#2"]).map(step).join(", ");
  };
  const want = ["env_send jobs #2, env_receive jobs #1, lose jobs #1", "env_receive jobs #1, lose jobs #1"], got = [list({}), list({ brokerSearch: true })];
  return got.every((x, k) => x === want[k]) ? null : `viz run and the search list '${got.join("' and '")}', not '${want.join("' and '")}'`;
}

/** A job that comes again after its window, and has a record, is answered by the record (rule 3 before the check of an instant): no property tells that
 *  from a rejection, since the first delivery may be rejected too */
export function replayed(Sem: typeof Semantics): string | null {
  const p = ledgerPrograms.find((x) => x.name === "an answered job with an instant, whose Ack is lost")!, { service, component: c } = load(p.name, p.svc, p.comp), sem = new Sem(service, new DslComponent(c, service), {}), s0 = sem.initial();
  if (s0.k !== "ok") return "no first state";
  let s = s0.state, last = "";
  const at = { port: "jobs", key: "#1" };
  for (const x of [{ type: "env_send", ...at, msg: "Job", values: [null] }, { type: "deliver", ...at }, { type: "lose", ...at, queue: "from_component", index: 0 }, { type: "redeliver", ...at }, { type: "deliver", ...at, late: true }] as Action[]) { const r = sem.step(s, x, []); if (r.k !== "ok") return `${step(x)} gives ${r.k}`; s = r.state; last = `${r.outcome}, ${s.cv![0][0]?.co.map((m) => m.m).join(" ")}`; }
  return last === "replayed, Ack" ? null : `a late copy of an answered job: '${last}', not 'replayed, Ack'`;
}

/** Rule 9, by runs: after `run` (each step as `step` writes it; a lost message is at "lose jobs #1"), the messages that may be lost are those of `lost`, with
 *  their number in the queue, and the late `Ack`s that may still come are those of `comes` (rules 10 and 11; "past": a message may be taken before it; "waits": it need not come while the message only waits; "refused": it does not come, and is no reason for a deadlock; "deadlock": nothing is to come), in `viz run`, and in the search where
 *  no message is lost before (it forgets a message that waits, and has its return under another name: "follows" is the gate of that) */
export const ANSWERS: readonly { by: string; run: string; lost: string; comes: string }[] = ([
  ["a later step", "send #1, deliver #1, go", "#1"],
  ["a later step", "send #1, deliver #1, go, lose #1", "", "waits #1"], // (it waits: the late Ack need not come before the job is given up, Lemma L)
  ["a later step", "send #1, deliver #1, go, lose #1, redeliver #1, send #1", ""], // (and then the job is given up, and the key is free)
  ["of two deliveries", "send #1, deliver #1, go", "#1"],
  ["of two deliveries", "send #1, deliver #1, go, lose #1, redeliver #1", "", "late #1"],
  ["of two deliveries", "send #1, deliver #1, go, lose #1, redeliver #1, late #1", ""],
  ["of two deliveries", "send #1, deliver #1, go, lose #1, redeliver #1, deliver #1", "", "late #1"],
  ["of two deliveries", "send #1, deliver #1, go, lose #1, redeliver #1, deliver #1, go", "#1", "waits #1"], // (only an answer is left of it: Lemma L)
  ["of two deliveries", "send #1, deliver #1, go, lose #1, redeliver #1, deliver #1, late #1, go", ""], // (the second Ack is of a job that is over)
  ["no dead letter", "send #1, deliver #1, go, lose #1, redeliver #1, deliver #1, go", "#1", "waits #1"],
  ["no dead letter", "send #1, deliver #1, go, lose #1, redeliver #1, deliver #1", "", "late #1"],
  ["no dead letter", "send #1, deliver #1, go, lose #1, redeliver #1, deliver #1, late #1, send #1", ""], // (the key is free while the component has the job)
  ["no broker", "send #1, deliver #1, go", ""],
  ["then refused", "send #1, deliver #1, go, lose #1, redeliver #1", "", "late #1"],
  ["then refused", "send #1, deliver #1, go, lose #1, redeliver #1, deliver #1, env_receive #1, redeliver #1", ""], // in order: the Nack that the broker took was sent after the Ack
  ["then refused, order none", "send #1, deliver #1, go, lose #1, redeliver #1, deliver #1, env_receive #1, redeliver #1", "", "late #1"],
  ["then refused, order none", "send #1, deliver #1, go, lose #1, redeliver #1, deliver #1, env_receive #1, redeliver #1, deliver #1, env_receive #1", ""], // after the last Nack (Lemma N)
  ["then refused, a reorder", "send #1, deliver #1, go", "#1"], // (the reorder is for a mark)
  ["then refused, a reorder", "send #1, deliver #1, go, lose #1, redeliver #1, deliver #1", "", "past #1, waits #1"],
  ["then refused, a reorder", "send #1, deliver #1, go, lose #1, redeliver #1, deliver #1, past #1, redeliver #1", "", "late #1"],
  ["then refused, a reorder", "send #1, deliver #1, go, lose #1, redeliver #1, deliver #1, past #1, redeliver #1, deliver #1", "", "waits #1"], // (it was the only one)
  ["then refused, a reorder", "send #1, deliver #1, go, lose #1, redeliver #1, deliver #1, env_receive #1, redeliver #1", ""],
  ["beside a dup, with a delivery left", "send #1, deliver #1, go, redeliver #1", "#1"], // the job sent again does not take the mark away
  ["beside a dup, with a delivery left", "send #1, deliver #1, go, dup #1, lose #1", "", "waits #1"], // the copy has no mark
  // in order, behind a copy of the Nack that was sent after the Ack: the broker had refused the Ack, and says so until the component handles the next delivery
  ["then refused by a copy", "send #1, deliver #1, go, redeliver #1, deliver #1, dup #1 at 1, lose #1, lose #1", "", "waits #1"],
  ["then refused by a copy", "send #1, deliver #1, go, redeliver #1, deliver #1, dup #1 at 1, lose #1, lose #1, env_receive #1", "", "refused #1"],
  ["then refused by a copy", "send #1, deliver #1, go, redeliver #1, deliver #1, dup #1 at 1, lose #1, lose #1, env_receive #1, redeliver #1", "", "refused #1"],
  ["then refused by a copy", "send #1, deliver #1, go, redeliver #1, deliver #1, dup #1 at 1, lose #1, lose #1, env_receive #1, redeliver #1, deliver #1", ""],
  ["then refused after another message, a reorder", "send #1, deliver #1, go, lose #1, redeliver #1, deliver #1, env_receive #1 at 1", "", "waits #1"], // (a message that passes others of its queue passes the late Ack too)
  ["then refused by a copy, a reorder", "send #1, deliver #1, go, redeliver #1, deliver #1, dup #1 at 1, dup #1 at 1, lose #1, lose #1, env_receive #1", "", "refused #1"], // (and no reorder brings it back)
  ["of two deliveries", "send #1, deliver #1, redeliver #1, deliver #1, go", "#1"],
  ["none, the step of the delivery answers", "send #1, deliver #1", ""],
  ["the step of another job", "send #1, deliver #1, send #2, deliver #2", "#1"],
  ["another port with the key of the job", "send #1, deliver #1, env_receive ask #1, env_send ask #1, deliver ask #1", "#1"],
  ["a Nack is none", "send #1, deliver #1, go", ""],
  ["a later step", "send #1, deliver #1, redeliver #1, go", ""], // the Ack of a job that was given up settles nothing
  ["a later step", "send #1, deliver #1, redeliver #1, send #1, go", ""],
  ["beside a loss", "send #1, deliver #1, go, lose #1, redeliver #1, send #1, deliver #1", "#1"], // the loss is still there
  ["beside a loss", "send #1, deliver #1, go, lose #1, redeliver #1, send #1, deliver #1, lose #1, redeliver #1, send #1, deliver #1", ""],
  ["behind another message", "send #1, deliver #1, go", ""], // (the broker takes what is before it first)
  ["behind another message", "send #1, deliver #1, go, env_receive #1", "#1"],
  ["behind another message", "send #1, deliver #1, go, env_receive #1, lose #1, redeliver #1, deliver #1, go, env_receive #1", "#1", "refused #1"], // the broker took Fin, which was sent after the Ack
  ["behind another message, order none", "send #1, deliver #1, go", "#1 at 1"], // (what is before it does not hold it back)
  ["behind another message, order none", "send #1, deliver #1, go, lose #1 at 1", "", "waits #1"],
  // the broker sends the job again, or gives it up; but it does not send one that finds no place
  ["beside a job that is held for good", "send #1, deliver #1, go, lose #1", "", "waits #1"],
  ["beside a job that is held for good", "send #1, deliver #1, go, lose #1, send #2, deliver #2", "", "waits #1, deadlock"],
  ["beside a job that is held for good", "send #1, deliver #1, go, lose #1, redeliver #1, deliver #1", "", "late #1"],
  ["the component still owes a message after it", "send #1, deliver #1, go, lose #1", "", "late #1"], // (the next send is the last, or the broker gives the job up)
  // without `dead_letter`, beside a job that the component holds for good: the broker sends the job again, and that does something, or nothing, for ever
  ["it waits for another message", "send #2, deliver #2, send #1, deliver #1, go, lose #1", "", "late #1, deadlock"],
  ["it handles the job again", "send #2, deliver #2, send #1, deliver #1, go, lose #1", "", "late #1"],
  ["it handles the job again, beside a port with records", "env_send other #1, deliver other #1, send #2, deliver #2, send #1, deliver #1, go, lose #1", "", "late #1"], // (a record of another port's job)
  ["the component may speak first", "send #1, deliver #1, go, lose #1", "", "waits #1"],
  ["it has a record of the job", "send #2, deliver #2, send #1, deliver #1, go, lose #1", "", "late #1"], // (the record has the Ack)
  ["refused, and it handles the job again", "send #2, deliver #2, send #1, deliver #1, go, lose #1, env_receive #1", "", "refused #1"],
  ["beside a dup", "send #1, deliver #1, go, redeliver #1", ""], // the give-up takes the mark away
  ["the record of dedup answers", "send #1, deliver #1, lose #1, redeliver #1, deliver #1", ""],
] as const).map(([by, run, lost, comes]) => ({ by: `late Ack: ${by}`, run, lost, comes: comes ?? "" }));
/** An action of `ANSWERS`, short: the port `jobs` is not named */
const short = (x: Action): string => (x.port === "adm" ? (x.type === "deliver" ? "go" : "ask to go") : step(x).replace(" jobs", "").replace("env_send #", "send #").replace(/env_receive (#\d+) past the late Ack/, "past $1").replace(/env_receive (#\d+) late Ack/, "late $1"));
/** `only`: the runs of one program */
export function answers(Sem: typeof Semantics, run: typeof runComponent, only?: string): string | null {
  const quiet = (p: LedgerProgram) => p.svc.replace(/property p: never jobs~DeadLetter/, "");
  for (const { by, run: script, lost, comes } of ANSWERS.filter((x) => only === undefined || x.by === only)) for (const brokerSearch of script.includes("lose") ? [false] : [false, true]) {
    const p = ledgerPrograms.find((x) => x.name === by)!, { service, component: c } = load(by, quiet(p), p.comp), sem = new Sem(service, new DslComponent(c, service), { brokerSearch }), s0 = sem.initial(), at = `${by}, ${brokerSearch ? "the search" : "viz run"}, '${script}'`;
    if (s0.k !== "ok") return `${at}: no first state`;
    let s = s0.state;
    const list = () => sem.enabled(s, (t) => (t.k === "opaque" ? ["#1", "#2"] : [null]));
    for (const x of script.split(", ").flatMap((w) => (w === "go" ? ["ask to go", "go"] : [w]))) {
      const act = list().find((a) => short(a) === x), r = act && sem.step(s, { ...act, watch: [false] }, []);
      if (r?.k !== "ok") return `${at}: '${x}' ${r ? `gives ${r.k}` : `is not one of '${list().map(short).join(", ")}'`}`;
      s = r.state;
    }
    const got = list().filter((a) => a.type === "lose").map((a) => short(a).replace("lose ", "")).join(", ");
    if (got !== lost) return `${at}: '${got}' may be lost, not '${lost}'`;
    const may = [...list().filter((a) => "late_ack" in a).map(short), ...s.cv![0].filter((x) => x.rd?.l && (x.rd.g || (!x.o && !x.ci.length))).map((x) => `${x.rd!.g === 1 ? "refused" : x.rd!.g ? "?" : "waits"} ${x.k}`), ...(sem.checkState(s)?.kind === "deadlock" ? ["deadlock"] : [])].join(", ");
    if (may !== comes) return `${at}: '${may}' may still come, not '${comes}'`;
    // (the step takes what the list has, and no more)
    for (const k of ["#1", "#2"]) if (s.cv![0].some((x) => x.k === k && x.co.length)) {
      let k2 = "ok"; try { k2 = sem.step(s, { type: "lose", port: "jobs", key: k, queue: "from_component", index: 0 }, []).k; } catch { k2 = "refused"; }
      if ((k2 === "ok") !== lost.split(", ").includes(k)) return `${at}: a lost answer of ${k} is ${k2}`;
    }
    for (const [word, late_ack] of [["late", "taken"], ["past", "passed"]] as const) for (const k of ["#1", "#2"]) if (s.cv![0].some((x) => x.k === k)) {
      let k2 = "ok"; try { k2 = sem.step(s, { type: "env_receive", port: "jobs", key: k, late_ack }, []).k; } catch (e) { k2 = "refused"; if (word === "past" && !s.cv![0].find((x) => x.k === k)!.co.length && !(e as Error).message.includes("the queue from the component is empty")) return `${at}: '${word} ${k}' of an empty queue says ${(e as Error).message}`; }
      if ((k2 === "ok") !== comes.split(", ").includes(`${word} ${k}`)) return `${at}: '${word} ${k}' is ${k2}`;
    }
  }
  const t = ledgerPrograms.find((x) => x.name === "late Ack: a timer")!, at = { port: "jobs", key: "#1" };
  if (only !== undefined && only !== t.name) return null;
  const r = run(quiet(t), t.comp, { trace: [{ type: "env_send", ...at, msg: "Job", values: [] }, { type: "deliver", ...at }, { type: "advance", ms: 1000 }, { type: "timer", timer: "t" }, { type: "lose", ...at, queue: "from_component", index: 0 }].map((act) => ({ act })) as never }) as OracleResult;
  // what a trace may say of a late `Ack`, and what it may not
  const first = [{ type: "env_send", ...at, msg: "Job", values: [] }, { type: "deliver", ...at }, { type: "advance", ms: 1000 }, { type: "timer", timer: "t" }], take = { type: "env_receive", ...at };
  for (const [last, want] of [[take, "stopped"], [{ ...take, late_ack: "taken" }, "error"], [{ ...take, late_ack: "passed" }, "error"], [{ ...take, late_ack: "no" }, "error"], [{ ...take, late_ack: "taken", index: 1 }, "error"], [{ type: "redeliver", ...at, late_ack: "taken" }, "error"]] as const) {
    const { result } = run(quiet(t), t.comp, { trace: [...first, last].map((act) => ({ act })) as never });
    if ((result as string) !== want) return `${t.name}: a trace that ends with ${JSON.stringify(last)} gives ${result}, not ${want}`;
  }
  return (r.result as string) === "stopped" ? null : `${t.name}: ${r.result}${r.result === "error" ? `, ${(r as { message?: string }).message ?? r.errors?.[0]?.message}` : ""}`;
}

/** What each step of a run says became of the message (`outcome`; "-": the step says nothing), and what is left after it: the messages on their way, with their
 *  ids and marks. The runtime and the texts of `viz run` read the first, and the step that follows the second. Each action that is then listed is one
 *  that a step takes. `search`: the step is that of the search, and
 *  what is left is the places of the peer's side in the messages that the broker keeps */
export const WORDS: readonly { by: string; run: string; words: string; left: string; search?: true }[] = [
  { by: "late Ack: a later step", run: "send #1, deliver #1, go, env_receive #1", words: "- received - received received", left: "" },
  { by: "late Ack: a later step", run: "send #1, deliver #1, redeliver #1, go, env_receive #1", words: "- received - - received ignored", left: "" }, // the Ack of a job that was given up
  { by: "late Ack: of two deliveries", run: "send #1, deliver #1, redeliver #1, deliver #1", words: "- received - rejected", left: "" },
  { by: "late Ack: of two deliveries", run: "send #1, deliver #1, go, lose #1, redeliver #1, late #1", words: "- received - received - - received", left: "Job copy stale" }, // (the late Ack is received after all)
  { by: "late Ack: beside a loss", run: "send #1, lose #1", words: "- -", left: "" },
  { by: "late Ack: beside a dup", run: "send #1, dup #1", words: "- -", left: "Job, Job copy" }, // (the broker's port without `dedup`: no id)
  { by: "the redelivery overtakes the job", run: "send #1, redeliver #1", words: "- -", left: "Job, Job copy" }, // (it uses the place of the message on its way: A1)
  { by: "late Ack: beside a dup", run: "send #1, redeliver #1", words: "- -", left: "Job stale" }, // (the end of its deliveries, and not one more)
  { by: "late Ack: beside a dup", run: "send #1, resend #1", words: "- -", left: "Job, Job copy" },
  { by: "late Ack: beside a dup", run: "send #1, deliver #1, redeliver #1, go, dup #1", words: "- received - - received -", left: "Ack stale, Ack copy stale" },
  // a resend of a job that is over is of that job, also behind an older copy: else its answer would be one to the next job of the key
  { by: "the redelivery overtakes the job", run: "send #1, resend #1, deliver #1, env_receive #1, resend #1", words: "- - received received -", left: "Job copy stale, Job copy stale" },
  { by: "late Ack: the record of dedup answers", run: "send #1", words: "-", left: "Job1" }, // (ids start at 1)
  { by: "a note at the last delivery, then the Nack: the dead letter is owed", run: "send #1, deliver #1, env_receive #1, env_receive #1", words: "- received received received", left: "" },
  { by: "R0: a timeline value, outside its window at its one delivery", run: "send #1, deliver #1 late", words: "- rejected", left: "" },
  { by: "dedup: a record has the answers of its port, and not those of another port with the same key", run: "send #1, deliver #1, lose #1, redeliver #1, deliver #1", words: "- received - - replayed", left: "Ack copy" },
  { by: "rule 12: a record has a note, and the Ack of a later step behind it", run: "send #1, deliver #1, env_receive #1, redeliver #1, go, deliver #1, lose #1", words: "- received received - - received replayed -", left: "Note copy, Ack1 copy" }, // (the Ack given again has the name of the one that is lost, and the note has none)
  { by: "rule 12: a record has a note, and the Ack of a later step behind it", run: "send #1, deliver #1, env_receive #1, redeliver #1, go, deliver #1, env_receive #1", words: "- received received - - received replayed received", left: "Note copy stale, Ack copy stale" }, // (the job is over, so no answer of it needs the name)
  { by: "rule 12: a record has a note, and the Ack of a later step behind it", run: "send #1, deliver #1, env_receive #1, go, lose #1, redeliver #1, deliver #1", words: "- received received - received - - replayed", left: "Note copy, Ack copy" }, // (the Ack is not on its way any more: the one given again has no name to share)
  { by: "rule 12: a second Ack of a later step", run: "send #1, deliver #1, go, go", words: "- received - received - received", left: "Ack1 late, Ack late" }, // (the record has the first one alone, and the second is no copy of it)
  { by: "rule 12: the next job of a key, while a copy of the one before is on its way", run: "send #1, dup #1, deliver #1, env_receive #1, redeliver #1, send #1, dup #1 at 1, deliver #1 at 1, go, deliver #1 at 1", words: "- - received received - - - received - received replayed", left: "Job1 copy stale, Ack2 late, Ack2 copy" }, // (two records of the key: the Ack is of the job that was sent later)
  { by: "rule 12: a copy of the Ack that the network makes", run: "send #1, deliver #1, go, dup #1", words: "- received - received -", left: "Ack1 late, Ack copy" }, // (nothing tells the broker that copy from the Ack: it has no id)
  { by: "rule 12: the component speaks first, while the broker keeps a job that it refused", run: "send #1, deliver #1, env_receive #1, redeliver #1, go, deliver #1", words: "- received received - - received replayed", left: "Hello stale, Ack stale, Nack copy" }, // (that Ack is of no job, so the record of the job does not take it)
  { by: "the peer's side is where no Ack is taken: with the Ack the message is settled, and it is back at the start", run: "send #1, deliver #1, env_receive #1, lose #1, redeliver #1, deliver #1, env_receive #1", words: "- received received - - received ignored", left: "Ready", search: true },
  { by: "the component speaks first, and a dup is left: the client has nothing to send again", run: "go", words: "- received", left: "Hello stale, Ack stale" },
  // the message is not forgotten there: one that is new would find the peer's side elsewhere
  { by: "a note, then a Nack that is lost: the peer's side stays at the note", run: "send #1, deliver #1, env_receive #1, lose #1", words: "- received received -", left: "Noted", search: true },
  { by: "a note, then a Nack that is lost: the peer's side stays at the note", run: "send #1, deliver #1, env_receive #1, env_receive #1", words: "- received received received", left: "", search: true },
  { by: "late Ack: the record of dedup answers", run: "send #1, lose #1, redeliver #1", words: "- - -", left: "Working", search: true }, // (forgotten whole, and back)
];
/** `only`: the runs of one program */
export function words(Sem: typeof Semantics, only?: string): string | null {
  for (const { by, run, words: want, left, search } of WORDS.filter((x) => only === undefined || x.by === only)) {
    const p = ledgerPrograms.find((x) => x.name === by)!, { service, component: c } = load(by, p.svc.replace(/property p: never jobs~DeadLetter/, ""), p.comp), sem = new Sem(service, new DslComponent(c, service), { brokerSearch: !!search }), s0 = sem.initial();
    if (s0.k !== "ok") return `${by}: no first state`;
    let s = s0.state; const got: string[] = [], name = (a: Action) => short(a) + ((a as { late?: true }).late ? " late" : "");
    for (const x of run.split(", ").flatMap((w) => (w === "go" ? ["ask to go", "go"] : [w]))) {
      const list = sem.enabled(s, (t) => (t.k === "opaque" ? ["#1", "#2"] : [0])), act = list.find((a) => name(a) === x || name(a) === `${x} 0`), r = act && sem.step(s, { ...act, watch: [false] }, []);
      if (r?.k !== "ok") return `${by}, '${run}': '${x}' ${r ? `gives ${r.k}` : `is not one of '${list.map(name).join(", ")}'`}`;
      got.push(r.outcome ?? "-"); s = r.state;
      for (const a of sem.enabled(s, (t) => (t.k === "opaque" ? ["#1", "#2"] : [0]))) try { sem.step(s, { ...a, watch: [false] }, []); } catch (e) { return `${by}, '${run}': after '${x}' '${name(a)}' is in the list, and is no step: ${(e as Error).message}`; }
    }
    const q = search ? s.cv![0].map((x) => x.ev).join(", ") : s.cv![0].flatMap((x) => [...x.ci, ...x.co]).map((m) => m.m + (m.id ?? "") + (m.d ? " copy" : "") + (m.g ? " stale" : "") + (m.l ? " late" : "")).join(", ");
    if (got.join(" ") !== want || q !== left) return `${by}, '${run}': '${got.join(" ")}' and '${q}', not '${want}' and '${left}'`;
  }
  const names = [...opaqueIn({ a: ["#1", "Red", ["#2"], { b: "#1", c: 3 }], d: null })].join();
  return names === "#1,#2" ? null : `the opaque values of a part of a state: '${names}', not '#1,#2'`;
}

/** What the search has of the messages it forgot, in each state of `p` as a step gives it: the key of one is noted only while no conversation of the port has it, and of
 *  the messages kept without their keys that are alike there are at most `many` and one more. `need`: which of the two is to be met */
/** the programs of `notes`, each with its `need` */
export const NOTES = [["a key that the body of a waiting message names comes back before that message", "key"], ["late Ack: a later step", "alike"]] as const;
export function notes(p: LedgerProgram, need: "key" | "alike"): string | null {
  const x = new Explorer(load(p.name, p.svc, p.comp)), seen = new Set<string>(), todo = [x.initial()];
  let met = false;
  while (todo.length && seen.size < 3_000) {
    const s = x.form(todo.shift()!);
    if (seen.has(s.key)) continue;
    seen.add(s.key);
    for (const { a, out } of x.successors(JSON.parse(s.key) as State)) {
      if (out.k !== "edge") continue;
      const to = out.to;
      for (const [i, cs] of (to.cv ?? []).entries()) {
        if (need === "key" && to.wk?.[i].length) met = true;
        const alike = new Map<string, number>();
        for (const c of cs) {
          if (c.k !== null && to.wk?.[i].includes(c.k)) return `after ${step(a)}: the key ${c.k} has a conversation, and is noted as forgotten`;
          if (c.k !== null || !c.rd) continue;
          const kind = JSON.stringify([c.ev, c.rd.m, c.rd.a, c.nk]), n = (alike.get(kind) ?? 0) + 1;
          alike.set(kind, n);
          if (need === "alike" && n > searchHooks.many) met = true;
          if (n > searchHooks.many + 1) return `after ${step(a)}: ${n} messages alike are kept`;
        }
      }
      todo.push(out.to);
    }
  }
  return met ? null : `no state has ${need === "key" ? "the key of a forgotten message" : "enough messages alike"}`;
}

/** The bound of Lemma C, for each contract of a small family: none where the peer may send in a state from which answers alone lead to an end or back to the
 *  start; else `max`, the `dup` of the port, and one more where the protocol is not that of `Deliver`. The paths are walked here one by one. No program
 *  is known whose result needs the first case: the proof asks for it */
export function bounds(Sem: typeof Semantics, n = { none: 0, some: 0 }): string | null {
  const ends = ["Ready", "Done", "After"], after = ["", "After ? Job -> Working", "After ? More -> Late", "After ? More -> Done"], answers = ["", "After ! Nack -> Done", "After ! Nack -> Ready", "After ! Nack -> Late"], late = ["", "Late ! Ack -> Done", "Late ! Nack -> After"];
  for (const ack of ends) for (const nack of ends) for (const x of after) for (const y of answers) for (const z of late) for (const dup of [0, 2]) {
    const edges = ["Ready ? Job -> Working", `Working ! Ack -> ${ack}`, `Working ! Nack -> ${nack}`, x, y, z].filter((e) => e).map((e) => e.split(" ") as [string, string, string, string, string]);
    const from = (st: string) => edges.filter((e) => e[0] === st), reached = new Set(["Ready"]);
    for (const st of reached) for (const e of from(st)) reached.add(e[4]);
    if (edges.some((e) => !reached.has(e[0]))) continue; // (not a contract)
    const over = (st: string, seen: string[]): boolean => from(st).some((e) => e[1] === "!" && (e[4] === "Ready" || !from(e[4]).length || (!seen.includes(e[4]) && over(e[4], [...seen, e[4]]))));
    const crossed = [...reached].some((st) => from(st).some((e) => e[1] === "?") && over(st, [st])), plain = nack === "Ready" && ack !== "Ready" && !from(ack).length;
    const more = [x, y, z].filter((e) => e).join("  "), svc = `type K = opaque\n${deliver({ ack, nack, messages: more.includes("More") ? "message More" : "", more })}${service(`redeliver on jobs${dup ? `, dup ${dup} on jobs` : ""}`, "", { max: 2 })}`;
    const { service: sv, component: c } = load(more, svc, component("", "send jobs[m]!Ack", more.includes("More") ? "on jobs[m]?More { }" : "")), got = (new Sem(sv, new DslComponent(c, sv), { brokerSearch: true }) as unknown as { room(i: number): number }).room(0);
    const want = crossed ? Infinity : 2 + dup + (plain ? 0 : 1);
    n[crossed ? "none" : "some"]++;
    if (got !== want) return `Ack -> ${ack}, Nack -> ${nack}, ${more}, dup ${dup}: at most ${got} conversations, not ${want}`;
  }
  return null;
}

/** Of `n` jobs alike that wait without their keys, the search lets `n` come back, and then none waits (rule 3: it counts `many`, and "more than that"), for each `n` up to 5 */
export function alike(Sem: typeof Semantics): string | null {
  const p = ledgerPrograms.find((x) => x.name === "2 jobs refused, at most 1 dead letters")!, svc = p.svc.replace("at_most 1", "at_most 9"), { service } = load(p.name, svc, p.comp);
  const { component: c } = load("a worker that refuses each job", svc, "component C for W { on jobs[m]?Job { send jobs[m]!Nack } }"), sem = new Sem(service, new DslComponent(c, service), { brokerSearch: true }), s0 = sem.initial();
  if (s0.k !== "ok") return "no first state";
  const waits = (s: State) => s.cv![0].filter((x) => x.k === null).length, went = (s: State, x: Action): State[] => { const r = sem.step(s, x, []); return r.k === "ok" ? [r.state] : []; };
  let all = [s0.state];
  for (let n = 1; n <= 5; n++) {
    const at = { port: "jobs", key: `#${n}` };
    for (const x of [{ type: "env_send", ...at, msg: "Job", values: [] }, { type: "deliver", ...at }, { type: "env_receive", ...at }] as Action[]) all = all.flatMap((s) => went(s, x));
    let set = all;
    for (let j = 1; j <= n; j++) {
      const met = new Map<string, State>(), key = `#${n + j}`;
      // (one comes back, and goes on its way: with its last Nack taken it is another kind, so it is taken out here)
      for (const s of set) for (const x of sem.enabled(s, () => [key])) if (x.type === "redeliver" && x.key === key) for (const y of went(s, x)) { const z = { ...y, cv: y.cv!.map((cs) => cs.filter((v) => v.k !== key)) }; met.set(JSON.stringify(z), z); }
      set = [...met.values()];
      if (!set.length) return `${n} jobs alike wait, and ${j} of them do not come back`;
    }
    if (!set.some((s) => !waits(s))) return `${n} jobs alike wait, ${n} came back, and there is always one more`;
  }
  return null;
}
/** A message kept without its key comes back with a record of its own, if it had one, and with an id that nothing else has; and the others that wait stay as they were, each with its id and its
 *  record: every return in the states of the search on a `dedup` port. (Without its record a job that waits is given to the handler again, as a new job would be: only more states. With one id for two jobs the records grow with no end, so a search ends at its limit.) */
function beside(Sem: typeof Semantics): string | null {
  const p = ledgerPrograms.find((x) => x.name === "dedup: three refused jobs are given up, and no more")!, x = new Explorer(load(p.name, p.svc, p.comp), Sem), first = x.form(x.initial()).key, seen = new Set([first]);
  const texts = (xs: readonly unknown[]) => xs.map((y) => JSON.stringify(y)).sort().join(" ");
  let more = 0, all = 0;
  for (const text of seen) {
    const s = JSON.parse(text) as State;
    for (const { a, out: o } of x.successors(s)) {
      if (o.k !== "edge") continue;
      if (seen.size < 1_000) seen.add(x.form(o.to).key);
      const back = a as { from?: number; more?: true; key?: Value };
      if (a.type !== "redeliver" || (back.from ?? -1) < 0) continue;
      const f = s.cv![0][back.from!], rec = s.dd!.find((r) => r.k === null && r.id === f.rd!.id), c = o.to.cv![0].find((y) => y.k === back.key), own = o.to.dd!.filter((r) => r.k === back.key);
      const wrong = (why: string) => `'${step(a)}'${back.more ? ", with others like it" : ""}: ${why} in ${text}`;
      const stay = [s.cv![0].filter((y) => back.more || y !== f), s.dd!.filter((r) => back.more || r !== rec)], left = [o.to.cv![0].filter((y) => y !== c), o.to.dd!.filter((r) => r.k !== back.key)];
      if (stay.some((y, i) => texts(y) !== texts(left[i]))) return wrong(`beside it stay ${JSON.stringify(left)}, not ${JSON.stringify(stay)}`);
      if (c && (own.length !== (rec ? 1 : 0) || own.some((r) => r.id !== c.rd!.id || r.r.length !== rec!.r.length))) return wrong(`its records are ${JSON.stringify(own)}`);
      if (c && [...left[0] as { rd?: { id?: number } }[]].some((y) => y.rd?.id === c.rd!.id)) return wrong("its id is that of another message");
      if (c) { all++; if (back.more && rec) more++; }
    }
  }
  return more ? null : `${all} returns, none of them of a job with a record and with others like it`;
}
/** A message forgotten whole comes back only where there is room (Lemma C): with `max 1` and `dup` copies left at the start, while fewer than `1 + dup` conversations are in progress, and by the broker only
 *  while the place is free (A1). Each state of the search on a worker that refuses each job */
export function returns(Sem: typeof Semantics): string | null {
  for (const dup of [0, 1]) {
    const { service, component: c } = load("a worker that refuses each job", `type K = opaque\n${deliver()}${service_(dup)}`, "component C for W { on jobs[m]?Job { send jobs[m]!Nack } }"), sem = new Sem(service, new DslComponent(c, service), { brokerSearch: true }), s0 = sem.initial();
    if (s0.k !== "ok") return "no first state";
    const seen = new Set([JSON.stringify(s0.state)]);
    let back = 0, full = 0;
    for (const text of seen) {
      const s = JSON.parse(text) as State, open = s.cv![0].filter((x) => x.o === 1 || x.ci.length || x.co.length), held = open.some((x) => x.o === 1 || x.ci.length), list = sem.enabled(s, () => ["#1", "#2", "#3"]);
      const from = list.filter((a) => ((a as { from?: number }).from ?? 0) < 0 && (a.type === "redeliver" || a.type === "resend"));
      if (open.length > dup) full++;
      if (from.length) back++;
      const bad = open.length > dup ? from[0] : held ? from.find((a) => a.type === "redeliver") : undefined;
      if (bad) return `dup ${dup}: '${step(bad)}' with ${open.length} conversations in progress${held ? ", and the place taken" : ""}`;
      if (seen.size < 300) for (const a of list) { const r = sem.step(s, { ...a, watch: [] }, []); if (r.k === "ok") seen.add(JSON.stringify(r.state)); }
    }
    if (!back || !full) return `dup ${dup}: ${back} states with a return, ${full} with no room`;
  }
  for (const [by, script] of BACK) {
    const p = ledgerPrograms.find((x) => x.name === by)!, { service, component: c } = load(by, p.svc, p.comp), sem = new Sem(service, new DslComponent(c, service), { brokerSearch: true }), s0 = sem.initial();
    if (s0.k !== "ok") return `${by}: no first state`;
    let s = s0.state;
    const list = () => sem.enabled(s, (t) => (t.k === "opaque" ? ["#1", "#2"] : [0]));
    for (const x of script.split(", ")) {
      const act = list().find((a) => step(a).replace(" jobs", "").replace("env_send #", "send #") === x), r = act && sem.step(s, { ...act, watch: [false] }, []);
      if (r?.k !== "ok") return `${by}: '${x}' ${r ? `gives ${r.k}` : "is not listed"}`;
      s = r.state;
    }
    const jobs = list().filter((a) => a.type === "env_send" && a.port === "jobs" && a.key === "#1") as { from?: number }[];
    if (!jobs.length || jobs.some((a) => (a.from ?? 0) >= 0)) return `${by}: the job of the forgotten key is ${jobs.length ? "not a return" : "not offered"}`;
  }
  const other = beside(Sem);
  if (other) return other;
  // (a copy on a port that the component provides has no id: the client's messages have none)
  const t = ledgerPrograms.find((x) => x.name === BACK[2][0])!, { service, component: c } = load(t.name, t.svc, t.comp), sem = new Sem(service, new DslComponent(c, service), {}), s0 = sem.initial();
  let s = (s0 as { state: State }).state;
  for (const a of [{ type: "env_send", port: "jobs", key: "#1", msg: "Job", values: ["#2"] }, { type: "deliver", port: "jobs", key: "#1" }, { type: "env_receive", port: "jobs", key: "#1" }, { type: "env_send", port: "jobs", key: "#2", msg: "Job", values: ["#1"] }, { type: "deliver", port: "jobs", key: "#2" }, { type: "dup", port: "adm", queue: "from_component", index: 0 }] as Action[]) { const r = sem.step(s, a, []); if (r.k !== "ok") return `a copy of Ask: ${a.type} gives ${r.k}`; s = r.state; }
  if (s.co[1].length !== 2 || s.co[1].some((m) => m.id !== undefined)) return `a copy of Ask: ${JSON.stringify(s.co[1])}`;
  return null;
}
/** Runs of the search after which jobs wait, one of them with a late `Ack` that may still come: how they come back, each as its action, the count that it has then and whether it has the mark; the markers of the ports; and whether nothing is to come. (Forgotten whole, the job
 *  comes back both ways; without `dead_letter` the way without the mark is a new job. Kept without its key, each comes back as it was.) */
export const MARKS: readonly { by: string; run: string; back: string; seen?: true }[] = [
  { by: "late Ack: then refused", run: "send #1, deliver #1, go, lose #1", back: "redeliver 2, redeliver 2 late, redeliver 3, redeliver 3 late [1,0]" },
  { by: "late Ack: beside a dup, with a delivery left", run: "send #1, deliver #1, go, lose #1", back: "redeliver 2, redeliver 2 late, resend 1, resend 1 late, resend 2, resend 2 late, resend 3, resend 3 late [1,0]" },
  { by: "late Ack: then refused, a reorder", run: "send #1, deliver #1, go, lose #1, redeliver #1 late, deliver #1, past #1", back: "redeliver 2, redeliver 2 late, redeliver 3, redeliver 3 late [1,0]" }, // (the first step of the search: the Nack, and before the late Ack at the cost of a reorder)
  { by: "late Ack: no dead letter", run: "send #1, deliver #1, go, lose #1", back: "redeliver - late [1,0]" },
  { by: "late Ack: no dead letter", run: "send #1, deliver #1, go, env_receive #1", back: "" },
  { by: "late Ack: no dead letter", run: "send #1, deliver #1, go, lose #1, send #2", back: " [1,0]" }, // (A1: the port has no place)
  { by: "the same, of a job that the search forgot", run: "send #1, deliver #1, go, lose #1, send #2", back: " [1,0,0]" }, // (the same, where the search has room for one more conversation)
  { by: "late Ack: then refused by a copy", run: "send #1, lose #1", back: "redeliver 2, redeliver 3, resend 1, resend 2, resend 3, resend 4" }, // (a job that was lost has no Ack)
  { by: "late Ack: then refused by a copy", run: "send #1, deliver #1, go, redeliver #1, deliver #1, dup #1 at 1, lose #1, lose #1, env_receive #1", back: "redeliver 2, redeliver 3" }, // (the broker had refused the Ack)
  { by: "late Ack: then refused by a copy", run: "send #1, deliver #1, go, redeliver #1, deliver #1, dup #1 at 1, lose #1, lose #1, env_receive #1", back: "redeliver 3", seen: true }, // (the same in a kind)
  { by: "the same, beside a job that waits alike and has no late Ack", run: "send #1 1, deliver #1, go, lose #1, send #2 1, deliver #2, lose #2", back: "redeliver 2, redeliver 2 late" },
  { by: "the same, beside a job that waits alike and has no late Ack", run: "send #1 1, deliver #1, go, env_receive #1, send #2 1, deliver #2, lose #2", back: "redeliver 2" },
];
export function marks(Sem: typeof Semantics): string | null {
  for (const { by, run, back, seen } of MARKS) {
    const p = ledgerPrograms.find((x) => x.name === by)!, { service, component: c } = load(by, seen ? p.svc : p.svc.replace(/property p: never jobs~DeadLetter/, ""), p.comp), sem = new Sem(service, new DslComponent(c, service), { brokerSearch: true }), s0 = sem.initial();
    if (s0.k !== "ok") return `${by}: no first state`;
    let s = s0.state;
    const list = () => sem.enabled(s, (t) => (t.k === "opaque" ? ["#1", "#2"] : [1]));
    for (const x of run.split(", ").flatMap((w) => (w === "go" ? ["ask to go", "go"] : [w]))) {
      const act = list().find((a) => short(a) + ("marked" in a ? " late" : "") === x), r = act && sem.step(s, { ...act, watch: [false] }, []);
      if (r?.k !== "ok") return `${by}, '${run}': '${x}' ${r ? `gives ${r.k}` : `is not one of '${list().map(short).join(", ")}'`}`;
      s = r.state;
    }
    const got = [...new Set(list().filter((a) => (a.type === "redeliver" || a.type === "resend") && a.from !== undefined).map((a) => { const r = sem.step(s, a, []), x = r.k === "ok" && r.state.cv![0].find((y) => y.k === a.key); return x ? `${a.type} ${x.nk ?? "-"}${x.rd?.g ? " refused" : x.rd?.l === 1 ? " late" : x.rd?.l ? " ?" : ""}` : `${a.type}: ${r.k}`; }))].sort().join(", ") + (s.wl ? ` [${s.wl}]` : "") + (sem.checkState(s)?.kind === "deadlock" ? " deadlock" : "");
    if (got !== back) return `${by}, '${run}': '${got}' come back, not '${back}'`;
  }
  return null;
}
/** Runs of the search in which only one place has the key #1 of a job that is forgotten whole: its new job is then a return (`from`), and is offered with that mark alone */
const BACK = [
  ["a new job of a key that only a body names, after a give-up that nobody saw", "send #1, deliver #1, env_receive #1, env_send more #2 #1, deliver more #2, env_receive more #2"], // (a variable)
  ["a key that only a set names", "send #1, deliver #1, env_receive #1, env_send more #2 #1, deliver more #2, env_receive more #2, redeliver more #2, deliver more #2, env_receive more #2"],
  ["a key that only a message on its way to another port names", "send #1 #2, deliver #1, env_receive #1, send #2 #1, deliver #2, env_receive #2, redeliver #2, env_receive adm, env_send adm #1, deliver #2, env_receive #2, env_send adm"],
] as const;
/** What a run with a date clock has from its start on, in `viz run`: the unit, and the end of the last one, after which there is no step and time does not pass. And a job that is sent again and again does something on its day, and nothing after it */
export function days(run: typeof runComponent): string | null {
  const p = ledgerPrograms.find((x) => x.name === "a message that comes back has a date")!, at = { port: "jobs", key: "#1" }, send = (day: string) => ({ act: { type: "env_send", ...at, msg: "Job", values: [true, day] } }), deliver = { act: { type: "deliver", ...at } };
  const go = (start: string, ...steps: object[]) => { const r = run(p.svc, p.comp, { trace: [{ step: 0, action: "initial state", start: `${start}T23:59:59.999` }, ...steps] as never }) as { result: string; message?: string }; return r.result === "error" ? `${r.message}` : r.result; };
  const q = ledgerPrograms.find((x) => x.name === "the same, of a job whose date has gone by")!, ask = { port: "ask", key: "#1" };
  const again = (...more: object[]) => (run(q.svc, q.comp, { trace: [{ step: 0, action: "initial state", start: "@2027-01-01T23:59:59.999" }, ...[{ type: "env_send", ...at, msg: "Job", values: ["@2027-01-01"] }, { type: "deliver", ...at }, { type: "env_send", port: "cli", msg: "Want", values: [] }, { type: "deliver", port: "cli" },
    { type: "env_receive", ...ask }, { type: "env_send", ...ask, msg: "R", values: [] }, { type: "deliver", ...ask }, { type: "lose", ...at, queue: "from_component", index: 0 }, ...more].map((act) => ({ act }))] as never }) as { result: string; kind?: string }), its = again(), next = again({ type: "advance", ms: 1 });
  if (its.result !== "stopped" || next.kind !== "deadlock") return `${q.name}: ${its.kind ?? its.result} on its day, and ${next.kind ?? next.result} after it`;
  const day = go("@2027-01-01", send("@2027-01-01"), deliver), over = go("@2027-01-04", send("@2027-01-04"), { act: { type: "advance", ms: 1 } }, deliver), beyond = go("@2027-01-04", { act: { type: "advance", ms: 1 } }, { act: { type: "advance", ms: 1 } });
  return day !== "stopped" ? `in the first unit: ${day}` : !over.includes("outside_date_range") ? `a delivery after the last unit: ${over}` : !beyond.includes("time cannot pass beyond the end of the range of Day") ? `time after the last unit: ${beyond}` : null;
}
const service_ = (dup: number) => service(`redeliver on jobs, dead_letter 3 on jobs${dup ? `, dup ${dup} on jobs` : ""}`, "");
/** Programs for `letters` with two properties that a dead letter breaks, one of each kind whose monitor is not a number: with a clock, with 'only if', and with an amount that has a bound */
export const LETTERS: { name: string; svc: string; comp: string }[] = ([
  ["a time", "property a: after jobs~DeadLetter for 2s: never jobs~DeadLetter  property b: at_most 1 jobs~DeadLetter", "provides clk: Clk", "time { timer lag 50ms }", "on clk?Tick(t) { }"],
  ["'only if'", "property a: jobs~DeadLetter only if jobs!Nack  property b: at_most 1 jobs~DeadLetter", "", "", ""],
  ["an amount", "property a: always count(jobs~DeadLetter) bound 1 <= 9  property b: at_most 1 jobs~DeadLetter", "", "", ""],
] as const).map(([what, rule, ports, time, rest]) => ({ name: `two properties: ${what}`, svc: `type K = opaque\n${deliver()}${time ? CLOCK : ""}${service("redeliver on jobs, dead_letter 1 on jobs", rule, { ports, time, max: 2 })}`, comp: component("", "send jobs[m]!Nack", rest) }));
/** The runtime's `letter` against the step in which the search has the broker give up: the same event, and the same state after it (but for the `dup` that the search pays where something is on its way: a letter is a fact). Where a property fails, it is the first
 *  that `letter` names, whose monitor stays, and the monitors of those not named are the step's; and a message that the state does not have moves the monitors alike. `n` counts the letters, and those that broke a property. */
export function letters(Sem: typeof Semantics, p: { name: string; svc: string; comp: string }, n = { all: 0, broke: 0 }, length = 300): string | null {
  const { service, component: c } = load(p.name, p.svc, p.comp), sem = new Sem(service, new DslComponent(c, service), {}), s0 = sem.initial(), { rnd } = random(length);
  if (c.per || s0.k !== "ok") return null;
  let s = s0.state;
  for (let k = 0; k < length; k++) {
    const all = sem.enabled(s, (x) => (x.k === "opaque" ? ["#1", "#2"] : x.k === "enum" ? x.values : x.k === "bool" ? [false, true] : x.k === "int" ? [x.lo, x.hi] : [null])), ends = all.filter((x) => x.type === "redeliver");
    if (!all.length) { s = s0.state; continue; }
    const act = placed(service, s, (ends.length && rnd(2) ? ends : all)[rnd(ends.length && rnd(1) ? ends.length : 1e6) % (ends.length || all.length)] ?? all[rnd(all.length)], rnd), ext = Array.from({ length: 8 }, () => rnd(2) === 0), watch = Array.from({ length: 8 }, () => rnd(2) === 0);
    const i = service.ports.findIndex((x) => x.name === act.port), was = s.cv?.[i]?.find((x) => x.k === act.key || service.ports[i].name !== act.port), before = JSON.stringify(s), r = sem.step(s, { ...act, watch }, ext, { fork: true });
    const dead = "events" in r ? r.events.find((x) => x.msg === "DeadLetter") : undefined;
    if (dead && was?.rd && (r.k === "ok" || r.k === "violation")) {
      const l = sem.letter(s, i, was.k), m = sem.letter({ ...s, cv: s.cv!.map((cs, j) => (j === i ? cs.filter((x) => x !== was) : cs)) }, i, was.k, was.rd.a), wrong = (why: string) => `${p.name}, step ${k}: ${why}, in ${before}`;
      n.all++;
      if (JSON.stringify(s) !== before) return wrong("the state given is changed");
      if (JSON.stringify(l.event) !== JSON.stringify(dead) || JSON.stringify(m.event) !== JSON.stringify(dead)) return wrong(`the event ${JSON.stringify(l.event)}, not ${JSON.stringify(dead)}`);
      if (JSON.stringify([m.violated, m.state.mon, m.state.goal, m.state.tc]) !== JSON.stringify([l.violated, l.state.mon, l.state.goal, l.state.tc])) return wrong("a message that is not in the state moves the monitors in another way");
      if (r.k === "ok" ? l.violated.length || l.note !== undefined || JSON.stringify(l.state) !== JSON.stringify({ ...r.state, fb: s.fb }) : r.kind !== "property" || l.violated[0] !== r.property || l.note !== r.message) return wrong(`violated ${JSON.stringify(l.violated)}, note ${l.note}, and the step has ${r.k === "ok" ? "the state" : r.message} ${JSON.stringify(r.state)}, not ${JSON.stringify(l.state)}`);
      if (r.k === "violation") {
        n.broke++;
        for (const [j, q] of service.properties.entries()) if (JSON.stringify(l.state.mon[j]) !== JSON.stringify((l.violated.includes(q.name) ? s : r.state).mon[j]) || JSON.stringify(l.state.tc?.[j]) !== JSON.stringify((l.violated.includes(q.name) ? s : r.state).tc?.[j])) return wrong(`the monitor of ${q.name}`);
      }
    }
    s = r.k === "ok" ? r.state : s0.state;
  }
  return null;
}

// ------------------------------------------------------------------ the bound
/** How many dead letters can come after a bell that the component rings once, when it has `given` jobs: at most `most`? */
export function belled(n: number): LedgerProgram & { more: string } {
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
export const RULES = ["never jobs~DeadLetter", "at_most 1 jobs~DeadLetter", "at_most 2 jobs~DeadLetter", "for each k: jobs[k]?Job precedes each jobs[k]~DeadLetter", "for each k: jobs[k]!Nack precedes each jobs[k]~DeadLetter", "for each k: after jobs[k]~DeadLetter never jobs[k]!Ack",
  "for each k: after jobs[k]!Nack never jobs[k]!Ack", "for each k: at_most 2 jobs[k]!Nack", "jobs!Ack precedes each jobs~DeadLetter", "after jobs!Ack never jobs~DeadLetter", "for each k: at_most 1 jobs[k]~DeadLetter", "after jobs~DeadLetter never jobs!Ack", "for each k: after jobs[k]!Ack never jobs[k]~DeadLetter",
  "for each k: after jobs[k]!Nack until jobs[k]?Job: never jobs[k]~DeadLetter", "jobs~DeadLetter precedes bell!Gone", "after jobs!Ack until jobs!Nack: at_most 1 jobs~DeadLetter", "after adm?Go respond jobs!Ack", "after jobs!Nack respond jobs!Ack", "for each k: after jobs[k]!Nack respond jobs[k]!Ack",
  "for each k: after jobs[k]!Nack respond jobs[k]~DeadLetter", "after jobs?Job respond bell!Gone", "jobs?Job(b) precedes each jobs~DeadLetter(b)"];
export function program(n: number): LedgerProgram & { shape: string } {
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
export const contractOf = (more: string): Transition[] => `Ready ? Job Working, ${more}`.split(", ").map((x) => x.split(" ") as Transition);
export const CONTRACTS = { Deliver: "Working ! Ack Done, Working ! Nack Ready", "Nack ends": "Working ! Ack Done, Working ! Nack Done", loop: "Working ! Ack Ready, Working ! Nack Ready", "Ack then Nack": "Working ! Ack After, Working ! Nack Ready, After ! Nack Done",
  "Nack then either": "Working ! Ack Done, Working ! Nack W2, W2 ! Nack Ready, W2 ! Ack Done", "Nack stays": "Working ! Ack Done, Working ! Nack Working" };
export function setup(n: number): { p: Setup; contract: string } {
  const { rnd, pick } = random(n), contract = pick(Object.keys(CONTRACTS) as (keyof typeof CONTRACTS)[]), bell = rnd(3) === 0;
  const says = (): Setup["table"][number]["says"] => { const k = rnd(10), r: Setup["table"][number]["says"] = k < 4 ? ["Ack"] : k < 7 ? ["Nack"] : k < 8 ? (contract === "Ack then Nack" ? ["Ack", "Nack"] : contract === "Nack then either" ? ["Nack", "Nack"] : ["Nack"]) : []; return bell && rnd(2) ? (rnd(2) ? ["Bell", ...r] : [...r, "Bell"]) : r; };
  return { contract, p: { contract: contractOf(CONTRACTS[contract]), ...(rnd(4) ? { limit: 1 + rnd(3) } : {}), loss: rnd(3), dup: rnd(2), orderNone: rnd(5) === 0, dedup: rnd(5) === 0, queue: 1 + rnd(2), max: rnd(4) ? 1 : 2, keys: 1 + rnd(2), bodies: rnd(4) ? 1 : 2, table: [0, 1, 2].map(() => ({ says: says(), next: rnd(3) })), go: rnd(2) ? [pick(["Ack", "Nack"])] : null, bell } };
}
/** The model of a broker and the step function on one program: the first sequence of events of one that the other has not. */
export function model(n: number, Sem: typeof Semantics = Semantics, hooks = searchHooks): string | null {
  const { p, contract } = setup(n), s = source(p), was = hooks.forget;
  hooks.forget = false; // (a message that comes back has another name)
  try { const d = compare(new Broker(p), new Steps(p, new Explorer(load("a setup", s.svc, s.comp), Sem)), 8, 150, 4_000); return d === null || d === "a limit" ? null : `${contract}, ${n}: '${d.trace}' of the ${d.only === "first" ? "model" : "step function"} only`; } finally { hooks.forget = was; }
}
/** The same with programs that can come to rest beside a late `Ack` whose time ended: `Go` comes once, and jobs are kept for good. In some contracts the component, once it said its `Ack`, waits for
 *  another message of the client, and refuses the job when it comes again; in others it handles it. The model plays the broker that never takes the `Ack`, and looks whether anything happens. */
export const RESTS = { "then More": "Working ! Ack After, Working ! Nack Ready, After ? More Done", "then Job": "Working ! Ack After, Working ! Nack Ready, After ? Job Working", "then either": "Working ! Ack After, Working ! Nack Ready, After ? More Done, After ? Job Working", "then its own": "Working ! Ack After, Working ! Nack Ready, After ! Nack Done", Deliver: CONTRACTS.Deliver };
export function rest(n: number): { p: Setup; contract: string } {
  const { rnd, pick } = random(n + 555), bell = n % 5 === 0, contract = pick(Object.keys(RESTS) as (keyof typeof RESTS)[]), says = (): Setup["table"][number]["says"] => { const k = rnd(8); return k < 5 ? [] : k < 7 ? ["Nack"] : ["Ack"]; };
  return { contract, p: { contract: contractOf(RESTS[contract]), ...(rnd(3) ? {} : { limit: 2 + rnd(2) }), loss: bell ? 1 : 0, dup: rnd(4) ? 0 : 1, orderNone: rnd(5) === 0, dedup: rnd(4) === 0, queue: 1 + rnd(2), max: rnd(3) && !bell ? 2 : 1, keys: 2, bodies: 1, table: [{ says: [], next: rnd(3) }, { says: says(), next: rnd(3) }, { says: says(), next: rnd(3) }], go: ["Ack"], once: true, bell } }; // (nobody rings that bell, and only the component can send there, so to come to rest beside it is a deadlock, also where the component waits for the broker)
}
export function rests(n: number, Sem: typeof Semantics = Semantics, hooks = searchHooks): string | null {
  const { p, contract } = rest(n), s = source(p), was = hooks.forget;
  hooks.forget = false;
  try { const d = compare(new Broker(p), new Steps(p, new Explorer(load("a setup", s.svc, s.comp), Sem)), 8, 150, 4_000); return d === null || d === "a limit" ? null : `${contract}, at rest ${n}: '${d.trace}' of the ${d.only === "first" ? "model" : "step function"} only`; } finally { hooks.forget = was; }
}
/** The same with setups of four kinds that `setup` seldom gives: more keys than places, messages out of order in a queue, a copy out of order that leaves a queue of one place free, and a `reorder` with a copy left. Rest is no
 *  event here: the search takes an answer first (Lemma T), so it is at rest, and says a deadlock, where in `viz run` that answer is still on its way (`follow` compares the rest). */
export function wide(n: number, Sem: typeof Semantics = Semantics, hooks = searchHooks): string | null {
  const { p: q, contract } = setup(n + 10_000), { rnd } = random(n + 77), kind = n % 4;
  const p: Setup = kind === 0 ? { ...q, keys: 2 + rnd(2), max: 1, bodies: 1, dup: rnd(2), loss: rnd(2), orderNone: false, queue: 1, dedup: false } : kind === 3 ? { ...q, limit: 1 + rnd(2), orderNone: false, reorder: 1, dup: 1, loss: 0, queue: 2, keys: 1, bodies: 1, dedup: false } : { ...q, orderNone: true, bodies: 2, keys: 1, loss: 0, ...(kind === 1 ? { queue: 2, dup: rnd(2), dedup: rnd(4) === 0 } : { queue: 1, dup: 1, dedup: true }) };
  return traces(p, `${contract}, wide ${n}`, Sem, hooks);
}
/** The same with a `reorder` of one, a queue of four places and jobs of two texts: the search leaves out a take whose message has the text of the one
 *  just before it (`apart`), but never the second of the queue, which shows the broker whether an answer came in its turn. */
export function ordered(n: number, Sem: typeof Semantics = Semantics, hooks = searchHooks): string | null {
  const { p: q, contract } = setup(n + 20_000), { rnd } = random(n + 99);
  return traces({ ...q, orderNone: false, reorder: 1, queue: 4, bodies: 2, keys: 1, dup: rnd(2), loss: 0, dedup: rnd(3) === 0 }, `${contract}, ordered ${n}`, Sem, hooks);
}
/** In those setups, wherever the first two messages of a queue have the same text, the first may be taken and a `reorder` is left, the second is listed too; but not where the search takes only the answers that come first (Lemma T). */
export function seconds(n: number, Sem: typeof Semantics = Semantics, met = { n: 0 }): string | null {
  const s = source({ ...setup(n + 20_000).p, orderNone: false, reorder: 1, queue: 4, bodies: 1, keys: 1, dup: 1, loss: 0, dedup: false }), x = new Explorer(load("a setup", s.svc, s.comp), Sem), seen = new Set<string>(), todo = [x.initial()];
  while (todo.length && seen.size < 1_500) {
    const f = x.form(todo.shift()!), at = JSON.parse(f.key) as State;
    if (seen.has(f.key)) continue;
    seen.add(f.key);
    const next = x.successors(at), i = x.sem.ports.findIndex((q) => q.name === "jobs");
    if (next.every(({ a }) => a.type === "env_receive" && a.port === "jobs" && !a.index)) { for (const { out } of next) if (out.k === "edge") todo.push(out.to); continue; }
    for (const c of (x.sem as unknown as { budget(s: State, n: string, i: number): number }).budget(at, "reorder", i) >= 0 ? at.cv![i] : []) for (const [type, q] of [["env_receive", c.co], ["deliver", c.ci]] as const) if (q.length > 1 && JSON.stringify(q[0]) === JSON.stringify(q[1])) {
      const of = next.filter(({ a }) => a.type === type && a.port === "jobs" && a.key === c.k).map(({ a }) => (a as { index?: number }).index ?? 0);
      if (!of.includes(0)) continue;
      met.n++;
      if (!of.includes(1)) return `seconds ${n}: ${type} of the second of ${JSON.stringify(q)} is not listed`;
    }
    for (const { out } of next) if (out.k === "edge") todo.push(out.to);
  }
  return null;
}
/** A setup of `keptAcks` */
export function keptSetup(n: number): { p: Setup; contract: string; all: boolean } {
  const { rnd, pick } = random(n + 30_000), all = n % 4 === 3, contracts = { Deliver: CONTRACTS.Deliver, loop: CONTRACTS.loop, "Ack twice": "Working ! Ack After, Working ! Nack Ready, After ! Ack Done", "then More": RESTS["then More"], "then its own": RESTS["then its own"] };
  const contract = all ? "Ack twice" : pick(Object.keys(contracts) as (keyof typeof contracts)[]), orderNone = rnd(4) === 0, bell = rnd(4) === 0;
  const says = (first: boolean): Setup["table"][number]["says"] => (first ? (all ? ["Ack"] : []) : pick<Setup["table"][number]["says"]>([[], all ? ["Ack"] : [], ["Nack"], bell ? ["Bell"] : []]));
  const p: Setup = { contract: contractOf(contracts[contract]), ...(rnd(2) ? { limit: 2 + rnd(2) } : {}), loss: rnd(2), dup: rnd(4) ? 0 : 1, orderNone, ...(!orderNone && rnd(4) === 0 ? { reorder: 1 } : {}), dedup: true, queue: 1 + rnd(2), max: 1 + rnd(2), keys: 1 + rnd(2), bodies: 1,
    table: [0, 1, 2].map((k) => ({ says: says(k === 0), next: rnd(3) })), go: ["Ack"], ...(rnd(2) ? { once: true as const } : {}), bell, ...(all ? { all } : {}) };
  return { p, contract, all };
}
/** The same on ports with `dedup`, whose component answers in a later step (rule 12), and in one setup of four in the first step and in a later one too. A record that answers a delivery gives no event, and what follows is mostly what follows without it: so an answer
 *  with an `Ack` is an event here, with how many it has, on both sides. `met`: the setups in which an `Ack` that only a later step sent is given again, and those in which a delivery comes after a second `Ack`, sent while the broker had the message and the record had the first */
export function keptAcks(n: number, Sem: typeof Semantics = Semantics, hooks = searchHooks, met = { again: 0, second: [] as number[] }): string | null {
  const { p, contract, all } = keptSetup(n);
  const s = source(p), was = hooks.forget, x = new Explorer(load("a setup", s.svc, s.comp), Sem), a = new Broker(p), b = new Steps(p, x);
  let again = false, second = false;
  /** the steps of a side, whose conversations have `jobs` on their way and `acks` among the answers */
  const seen = <S>(m: { initial(): S; key(s: S): string; steps(s: S): { to: S | null; events: string[] }[] }, jobs: (s: S) => number[], acks: (s: S) => number[], told: (s: S, k: number) => void) => ({ initial: () => m.initial(), key: (s: S) => m.key(s), steps: (s: S) => m.steps(s).map((y) => {
    if (!y.to || y.events.length) return y;
    const [j0, j1, a0, a1] = [jobs(s), jobs(y.to), acks(s), acks(y.to)], k = j0.findIndex((v, i) => j1[i] === v - 1 && a1[i] > a0[i]);
    if (k < 0) return y;
    told(s, k);
    return { ...y, events: [`${a1[k] - a0[k]} again ${k}`] };
  }) });
  const by = (f: (c: Conv) => number) => (s: State) => Array.from({ length: p.keys }, (_x, k) => { const c = s.cv![0].find((y) => y.k === `#${k + 1}`); return c ? f(c) : 0; });
  hooks.forget = false; // (a message that comes back has another name)
  try {
    const d = compare(seen(a, (w) => w.keys.map((c) => c.jobs.length), (w) => w.keys.map((c) => c.replies.filter((m) => m.says === "Ack").length), () => {}), seen(b, by((c) => c.ci.length), by((c) => c.co.filter((m) => m.m === "Ack").length), (s, k) => { again = true; const c = s.cv![0].find((y) => y.k === `#${k + 1}`)!; if (all && c.rd && c.o === 0) second = true; }), 8, 120, 3_000);
    if (again && !p.table.some((t) => t.says.includes("Ack"))) met.again++;
    if (second) met.second.push(n); // (only the second `Ack` ends the component's part there)
    return d === null || d === "a limit" ? null : `${contract}, a record ${n}: '${d.trace}' of the ${d.only === "first" ? "model" : "step function"} only`;
  } finally { hooks.forget = was; }
}
function traces(p: Setup, name: string, Sem: typeof Semantics, hooks: typeof searchHooks): string | null {
  const s = source(p), was = hooks.forget;
  hooks.forget = false;
  try {
    const a = new Broker(p), b = new Steps(p, new Explorer(load("a setup", s.svc, s.comp), Sem)), quiet = <S>(xs: { to: S | null; events: string[] }[]) => xs.filter((x) => !x.events.includes("deadlock"));
    const d = compare({ initial: () => a.initial(), key: (x) => a.key(x), steps: (x) => quiet(a.steps(x)) }, { initial: () => b.initial(), key: (x) => b.key(x), steps: (x) => quiet(b.steps(x)) }, 9, 250, 8_000);
    return d === null || d === "a limit" ? null : `${name}: '${d.trace}' of the ${d.only === "first" ? "model" : "step function"} only`;
  } finally { hooks.forget = was; }
}

// ------------------------------------------------------------------ Lemma C, played
const initially = (sem: Semantics): State => (sem.initial() as { state: State }).state;
const MOVES = { ...CONTRACTS, "then More": RESTS["then More"], "Ack twice": "Working ! Ack After, Working ! Nack Ready, After ! Ack Done", "Ack thrice": "Working ! Ack A, Working ! Nack Ready, A ! Ack B, B ! Ack Done" };
/** What the runs of `settled` met. `later`: a later answer taken first; `many`: three answers or more that move to one step; `dups`: a `dup` spent, and an end that moves; `above`: more conversations in progress than the bound, before the ends
 *  move; `held`: a later answer taken first, which the component gave after it handled the redelivery and held it; `never`: the redelivery that was on its way beside an answer is lost; `marks`: a `loss` saved, and a mark on the message at the end; `first`: an opening by the client on a port whose component may speak first; `more`: more
 *  conversations in progress than the bound there, after the ends moved; `full`: a `queue_full` that needs the conversation whose queue is full to stay as it is */
export interface Moved { runs: number; later: number; many: number; dups: number; above: number; held: number; never: number; marks: number; first: number; more: number; full: number }
export const moved = (): Moved => ({ runs: 0, later: 0, many: 0, dups: 0, above: 0, held: 0, never: 0, marks: 0, first: 0, more: 0, full: 0 });
/** Random runs of the broker of the proof, with nothing that the search leaves out, and each run again as Lemma C makes it: as soon as a conversation holds no place (the component is out of it, and nothing is on its way to it), all its answers still on their way are settled (taken, lost, or their time ends), in the order
 *  in which the run settles them, and those that it never settles are taken last. Only a conversation for which a `dup` is spent before it waits again stays as it is. Each step must be possible there, with the same events and the same end, and no more conversations be in progress than the
 *  bound; on a port whose component may speak first (one setup in eight), right after each opening by the client. Where the end is a `queue_full`, one conversation may stay as it is (the `+ 1`). Two things may differ: a budget may have more left, and with a `loss` saved a message may have a mark. `wrong` plays other readings, and each must fail: "at every moment", the bound where the component may speak first; "before the arrival", the end
 *  moves also over a message on its way to the component; "from the dup", a conversation is excepted only from the step that spends the `dup` */
export function settled(n: number, Sem: typeof Semantics = Semantics, met: Moved = moved(), wrong: "" | "before the arrival" | "from the dup" | "at every moment" = "", walks = 25): string | null {
  const { rnd, pick } = random(n + 500_000), speaks = n % 8 === 0, drawn = pick(Object.keys(MOVES) as (keyof typeof MOVES)[]), contract = speaks ? "speaks first" : drawn, thrice = contract === "Ack thrice", orderNone = rnd(3) === 0, says = () => pick([[], [], ["Ack"], ["Nack"]]) as Setup["table"][number]["says"];
  const p: Setup = { contract: contractOf(speaks ? "Working ! Ack Done, Working ! Nack Ready, Ready ! Hi Said, Said ? Job Working" : MOVES[drawn]), ...(rnd(4) ? { limit: 2 + rnd(2) } : {}), loss: rnd(3), dup: rnd(3), orderNone, ...(orderNone || rnd(3) === 0 ? {} : { reorder: 1 + rnd(2) }), dedup: rnd(3) === 0, queue: thrice || speaks ? 3 : 1 + rnd(3), max: 1 + rnd(2) + (speaks ? 1 : 0), keys: 5, bodies: 1,
    table: [{ says: [], next: rnd(3) }, { says: says(), next: rnd(3) }, { says: says(), next: rnd(3) }], go: thrice ? pick([["Ack"], ["Ack", "Ack"], ["Ack", "Ack", "Ack"]]) as Setup["go"] : [pick(["Ack", "Nack"] as const)], bell: false };
  // (there a `Go` of a key that is not held opens its conversation and another one)
  const s = source(p), hi = (x: string, from: string, to: string) => { if (speaks && !x.includes(from)) throw new Error(from); return speaks ? x.replace(from, to) : x; };
  const { service: sv, component: c } = load("a setup", hi(hi(s.svc, "message Nack", "message Nack  message Hi"), "Go(k: K)", "Go(k: K, j: K)"), hi(hi(s.comp, "Go(k)", "Go(k, j)"), "} } }", "} else { send jobs[k]!Hi  if j != k { send jobs[j]!Hi } } } }")), sem = new Sem(sv, new DslComponent(c, sv), {}), keys = ["#1", "#2", "#3", "#4", "#5"];
  const bound = (new Sem(sv, new DslComponent(c, sv), { brokerSearch: true }) as unknown as { room(i: number): number }).room(0), budgets = (sem as unknown as { faults: { kind: string }[] }).faults, dup = budgets.findIndex((f) => f.kind === "dup"), loss = budgets.findIndex((f) => f.kind === "loss");
  type Key = { key: string; index?: number; late_ack?: string; queue?: string };
  interface Step { a: Action; ev: string; at: number; bad?: string; x?: number; late?: boolean; moved?: boolean }
  const conv = (st: State, k: string) => st.cv![0].find((y) => y.k === k), waits = (y: Conv | undefined) => !y || (y.o === 0 && !!y.rd && !y.ci.length && !y.co.length), over = (y: Conv | undefined) => !y || (y.o === 0 && !y.ci.length);
  const busy = (st: State) => st.cv![0].filter((y) => !waits(y)).length, lengths = (st: State) => new Map(keys.map((k) => [k, conv(st, k)?.co.length ?? 0]));
  const settles = (a: Action): a is Action & Key => "port" in a && a.port === "jobs" && ((a.type === "env_receive" && (a as Key).late_ack !== "taken") || (a.type === "lose" && a.queue === "from_component"));
  const step = (st: State, a: Action): StepResult => sem.step(st, { ...a, watch: [], order: [] } as Action, []), events = (r: StepResult) => JSON.stringify("events" in r ? r.events : []);
  for (let walk = 0; walk < walks; walk++) {
    // 1. a run. `info`: of each answer, in the order they are sent, the key, the stretch from one wait of its conversation to the next, the step after which it may be settled, and the step that did
    let st = initially(sem), ids = 0, ended = false, most = 0;
    const steps: Step[] = [], queue = new Map<string, number[]>(keys.map((k) => [k, []])), stretch = new Map(keys.map((k) => [k, 0])), excepted = new Set<string>(), held = new Set<string>(), never = new Set<string>(), info = new Map<number, { k: string; in: string; free: number | null; end?: Step }>();
    for (let at = 0; at < 45 && !ended; at++) {
      let as = sem.enabled(st, (t) => ((t as { name?: string }).name === "Body" ? ["#8"] : keys));
      if (!as.length) break;
      const slow = as.filter((a) => !settles(a)); if (slow.length && rnd(5)) as = slow;
      const again = as.filter((a) => a.type === "redeliver"), go = as.filter((a) => "port" in a && a.port === "adm"), rest = as.filter((a) => !go.includes(a));
      if (again.length && rnd(2)) as = again; else if (go.length && rest.length) as = rnd(3) ? rest : go;
      // (one walk in four keeps the `loss` for a late answer behind a stale one)
      if (walk % 4 === 3) { const kept = as.filter((a) => a.type !== "lose"), late = as.filter((a) => a.type === "lose" && a.queue === "from_component" && a.index > 0 && !!conv(st, a.key as string)?.co[a.index].l && !!conv(st, a.key as string)?.co[0].g); if (late.length) as = late; else if (kept.length) as = kept; }
      const a = as[rnd(as.length)], before = lengths(st), r = step(st, a), one: Step = { a, ev: events(r), at };
      if (r.k !== "ok" && r.k !== "violation") return `${contract}, settled ${n}: ${r.k}`;
      if (settles(a)) { [one.x] = queue.get(a.key)!.splice(a.index ?? 0, 1); before.set(a.key, before.get(a.key)! - 1); info.get(one.x)!.end = one; if (a.type === "lose" && r.k === "ok" && conv(r.state, a.key)?.rd?.l && conv(st, a.key)!.co[a.index!].l) one.late = true; }
      if (dup >= 0 && r.state.fb[dup] !== st.fb[dup]) { const k = (a as Key).key, id = `${k} ${stretch.get(k)}`; if (wrong !== "from the dup" || ![...info.values()].some((i) => i.in === id && i.free !== null)) excepted.add(id); }
      if ("key" in a && a.port === "jobs" && r.k === "ok") {
        const k = a.key as string, was = conv(st, k), id = `${k} ${stretch.get(k)}`;
        if (was && was.o === 0 && was.co.length && was.ci.length) { if (a.type === "deliver" && conv(r.state, k)?.o === 1) held.add(id); if (a.type === "lose" && a.queue === "to_component") never.add(id); }
      }
      steps.push(one);
      if (r.k === "violation") { ended = true; one.bad = r.kind; break; }
      st = r.state; most = Math.max(most, busy(st));
      for (const k of keys) {
        const y = conv(st, k), q = queue.get(k)!;
        for (let j = before.get(k)!; j < (y?.co.length ?? 0); j++) { q.push(++ids); info.set(ids, { k, in: `${k} ${stretch.get(k)}`, free: null }); }
        if (q.length !== (y?.co.length ?? 0)) return `${contract}, settled ${n}: the answers of ${k} are not followed`;
        if (over(y) || (wrong === "before the arrival" && y!.o === 0)) for (const x of q) info.get(x)!.free ??= at;
        if (waits(y)) stretch.set(k, stretch.get(k)! + 1);
      }
    }
    // 2. the ends moved, in their order. An answer that the run leaves on its way is taken. `stays`: the conversation whose queue is full at the end, which stays as it is (the `+ 1`)
    const play = (stays: string | null): string | null => {
    const to = new Map<number, number[]>(), gone = new Set<Step>(), open = new Set<string>(), end = (x: number) => info.get(x)!.end?.at ?? 1e6 + x;
    for (const [x, i] of info) { if (!i.end) open.add(i.k); if (i.free !== null && !excepted.has(i.in) && i.k !== stays && !(ended && i.free === steps.length - 1)) { if (i.end) gone.add(i.end); to.set(i.free, [...(to.get(i.free) ?? []), x]); } }
    for (const xs of to.values()) xs.sort((x, y) => end(x) - end(y));
    // (point 4: a late `Ack` that comes after all, while such an answer is on its way, comes before the step that this answer waited for; or the broker takes it from the queue in the place of ending its time, where that is moved too)
    const sooner = new Map<number, Step[]>(), taken = new Set<number>();
    for (const one of steps) if ((one.a as Key).late_ack === "taken") {
      const k = (one.a as Key).key, marked = steps.filter((x) => x.late && (x.a as Key).key === k && x.at < one.at).at(-1)!, at = Math.min(...[...to].filter(([f, xs]) => f < one.at && xs.some((x) => info.get(x)!.k === k && x !== marked.x && end(x) > one.at)).map(([f]) => f));
      if (at === Infinity) continue;
      gone.add(one); if ((gone.has(marked) ? info.get(marked.x!)!.free! : marked.at) >= at) taken.add(marked.x!); else sooner.set(at, [...(sooner.get(at) ?? []), one]);
    }
    const list = steps.flatMap((x, at): Step[] => [...(sooner.get(at) ?? []), ...(gone.has(x) ? [] : [x.x !== undefined && taken.has(x.x) ? { ...x, a: { type: "env_receive", port: "jobs", key: info.get(x.x)!.k } as Action } : x]), ...(to.get(at) ?? []).map((y) => ({ ...((!taken.has(y) && info.get(y)!.end) || { a: { type: "env_receive", port: "jobs", key: info.get(y)!.k } as Action, ev: "[]", at }), x: y, bad: undefined, moved: true }))]);
    const all = [...to.values()], moves = all.flat().some((x) => { const i = info.get(x)!; return i.end && i.free! < i.end.at; });
    if (stays === null) { met.runs++; if (all.some((xs) => xs.some((x, j) => j && x < xs[j - 1]))) met.later++; if (all.some((xs) => xs.length > 2)) met.many++; if (all.some((xs) => xs.some((x, j) => j && x < xs[j - 1] && held.has(info.get(x)!.in)))) met.held++; if (all.flat().some((x) => never.has(info.get(x)!.in))) met.never++; if (excepted.size && moves) met.dups++; if (most > bound) met.above++; }
    // 3. the new run
    let u = initially(sem), bad: string | null = null, done = false; ids = 0; const q2 = new Map<string, number[]>(keys.map((k) => [k, []]));
    for (const [j, x] of list.entries()) {
      const a = { ...x.a } as Action & Key, before = lengths(u);
      if (settles(a)) {
        const q = q2.get(a.key)!, at = q.indexOf(x.x!);
        if (at < 0) { bad = "an answer that is not there"; break; }
        if (at || a.type === "lose") a.index = at; else delete a.index;
        if (!at && a.late_ack === "passed" && !conv(u, a.key)?.rd?.l) delete a.late_ack;
        q.splice(at, 1); before.set(a.key, before.get(a.key)! - 1);
      }
      const opens = a.type === "env_send" && a.port === "jobs" && !conv(u, a.key); // (a message into a conversation that is there opens none, and the search does not limit it)
      let r: StepResult; try { r = step(u, a); } catch (e) { bad = (e as Error).message; break; }
      if (r.k !== "ok" && r.k !== "violation") { bad = r.k; break; }
      if (events(r) !== x.ev || (r.k === "violation" ? r.kind : undefined) !== x.bad) { bad = `${events(r)} ${r.k === "violation" ? r.kind : ""}, not ${x.ev} ${x.bad ?? ""}`; break; }
      if (r.k === "violation") { done = true; break; }
      u = r.state;
      for (const k of keys) for (let y = before.get(k)!; y < (conv(u, k)?.co.length ?? 0); y++) q2.get(k)!.push(++ids);
      const looks = !speaks || opens || wrong === "at every moment";
      if (speaks && opens) met.first++; if (speaks && busy(u) > bound) met.more++;
      if (looks && !list[j + 1]?.moved && busy(u) > bound) { bad = `${busy(u)} conversations in progress, the bound is ${bound}`; break; }
    }
    if (!bad && !done && !ended) {
      const less = u.fb.some((b, i) => b < st.fb[i]), text = (y: State, marks: boolean) => JSON.stringify([y.v, y.mv, y.ev, y.ci, y.co, y.cv![0].filter((z) => !open.has(z.k as string) && (z.rd || z.o || z.ci.length)).map((z) => [z.k, z.o, z.mv, z.ci.length, z.nk, z.rd && [z.rd.m, z.rd.a, marks ? z.rd.l ?? 0 : 0]]).sort()]);
      if (text(u, false) !== text(st, false) || less) bad = `another end: ${text(u, true)} ${u.fb}, not ${text(st, true)} ${st.fb}`;
      else if (text(u, true) !== text(st, true)) { if (u.fb[loss] > st.fb[loss]) met.marks++; else bad = "a mark, and no loss saved"; }
    }
    return bad;
    };
    const full = steps.at(-1)?.bad === "queue_full", tries = full ? keys.filter((k) => conv(st, k)?.co.length) : [];
    let bad = play(null); for (const k of tries) if (bad) { bad = play(k); if (!bad) met.full++; }
    if (bad) return `${contract}, settled ${n}, run ${walk}: ${bad}`;
  }
  return null;
}

const SAVES = { "then Job": "Working ! Ack -> After  After ? Job -> Working", "then either": "Working ! Ack -> After  After ? Job -> Working  After ? More -> Done", "then More": "Working ! Ack -> After  After ? More -> Done", "then its own": "Working ! Ack -> After  After ! Nack -> Done", "More, then Job": "Working ! Ack -> After  After ? More -> Late  Late ! Ack -> B  B ? Job -> Working", "from the start": "Working ! Ack -> Ready", Deliver: "Working ! Ack -> Done" };
/** "One `loss` less" (Lemma C): programs in order whose every `Ack` comes in a later step. `sem.enabled` gives all the steps of the broker of the proof, for one key (in one program of eight for two), and each state is looked at: whether a run has a violation must be what
 *  the search `run` says, that has these runs in another form. `met.lost`: the programs in which a late `Ack` is lost behind a stale answer; `met.dead`: those with a deadlock once the broker took what was before it; `met.other`: those where the message that then waits is not one that the client may send there; `met.per`: those of `met.lost` whose component is `per` key */
export function saved(n: number, run: Check = check, met = { lost: [] as number[], dead: [] as number[], other: [] as number[], per: [] as number[], limit: 0 }, limit = 30_000, maxStates = 300_000): string | null {
  const { rnd, pick } = random(n + 900_000), name = pick(Object.keys(SAVES) as (keyof typeof SAVES)[]), gos = 2 + rnd(2), limitN = pick([0, 0, 2, 3]), two = n % 8 === 7, inst = !two && rnd(3) === 0, bell = !inst && rnd(4) > 0, dedup = rnd(4) === 0, reorder = rnd(3) === 0, dup = !two && rnd(3) === 0, more = SAVES[name].includes("More"), keeps = SAVES[name].includes("Late");
  const svc = `type K = opaque
contract Adm { ${inst ? "key m: K  message Go" : "message Go(k: K)"}  queue 1  protocol { initial G0  ${Array.from({ length: gos }, (_x, i) => `G${i} ? Go -> G${i + 1}`).join("  ")} } }
contract Bell { message Gone  queue 1  protocol { initial I  I ! Gone -> I } }
contract D { key m: K  message Job  ${more ? "message More  " : ""}message Ack  message Nack  queue 3  protocol { initial Ready  Ready ? Job -> Working  Working ! Nack -> Ready  ${SAVES[name]} } }
service W { provides jobs: D${inst ? "" : ` max ${two ? 1 + rnd(2) : 1}`}${dedup ? " dedup" : ""}  provides adm: Adm${bell ? "  provides bell: Bell" : ""}  faults { redeliver on jobs, loss 1 on jobs${limitN ? `, dead_letter ${limitN} on jobs` : ""}${reorder ? ", reorder 1 on jobs" : ""}${dup ? ", dup 1 on jobs" : ""} } }`;
  const comp = inst ? `component C for W per k: K { var w: bool = false  on jobs?Job { w = true }${more ? `  on jobs?More { ${keeps ? "w = true" : ""} }` : ""}  on adm?Go { if w { w = false  send jobs!Ack } } }`
    : `component C for W { var w: set K max 2  on jobs[m]?Job { add m to w }${more ? `  on jobs[m]?More { ${keeps ? "add m to w" : ""} }` : ""}  on adm?Go(k) { if k in w { remove k from w  send jobs[k]!Ack } } }`;
  const { service: sv, component: c } = load("a setup", svc, comp), sem = new Semantics(sv, new DslComponent(c, sv), c.per ? { per: c.per.type } : {}), first = initially(sem), seen = new Set([JSON.stringify(first)]), found = new Set<string>(), keys = two ? ["#1", "#2"] : ["#1"];
  // (an action of a component `per` key names no key: it is the instance's)
  const of = (s: State, a: Action) => s.cv![0].find((y) => y.k === ("key" in a && a.key !== undefined ? a.key : s.ik))!;
  let next: State[] = [first], lost = false, dead = false, other = false, full = false;
  while (next.length && !full) {
    const now = next; next = [];
    for (const s of now) {
      const v = sem.checkState(s); if (v) found.add(v.kind);
      if (seen.size > limit) { full = true; break; }
      for (const a of sem.enabled(s, () => keys)) {
        const r = sem.step(s, { ...a, watch: [], order: [] } as Action, []);
        if (r.k === "violation") found.add(r.kind); if (r.k !== "ok") continue;
        const q = a.type === "lose" && a.queue === "from_component" && a.index > 0 ? of(s, a).co : null;
        if (q?.[(a as { index: number }).index].l && q[0].g) {
          lost = true; let u = r.state;
          for (let j = 0; j < 4; j++) { if (sem.checkState(u)?.kind === "deadlock") { dead = true; const y = of(u, a); if (y.rd?.m === "More" && y.mv === "B") other = true; } const take = sem.enabled(u, () => keys).find((y) => y.type === "env_receive" && y.port === "jobs" && !y.index && !y.late_ack); if (!take) break; const t = sem.step(u, { ...take, watch: [], order: [] } as Action, []); if (t.k !== "ok") break; u = t.state; }
        }
        const text = JSON.stringify(r.state); if (!seen.has(text)) { seen.add(text); next.push(r.state); }
      }
    }
  }
  if (lost) met.lost.push(n); if (lost && inst) met.per.push(n); if (dead) met.dead.push(n); if (other) met.other.push(n); if (full) met.limit++;
  const w = kind(run(svc, comp, { brokers: "native", maxStates }) as OracleResult);
  if (full ? (w === "proved" && found.size) : w === "proved" ? found.size : !found.has(w)) return `${name}, saved ${n}: ${w} by the search, ${[...found].join(" or ") || "no violation"} in the states`;
  return dead && w === "proved" ? `${name}, saved ${n}: proved, and a deadlock after the loss` : null;
}

/** The same on two ports, each with a message that waits: a `loss` for each, of two that the ports share or of one for each port. The run with two losses that leave no mark ends in a deadlock; so does the run of the proof, in which the broker
 *  takes both answers and the two losses are of the client's next messages, in the same place of the protocol; and the search finds a deadlock */
export function savedTwice(run: Check = check): string | null {
  for (const losses of ["loss 2 on jobs, others", "loss 1 on jobs, loss 1 on others"]) {
    const svc = `type K = opaque
contract Adm { message Go(k: K)  queue 1  protocol { initial G0  G0 ? Go -> G1  G1 ? Go -> G2 } }
contract Bell { message Gone  queue 1  protocol { initial I  I ! Gone -> I } }
contract D { key m: K  message Job  message Ack  message Nack  queue 3  protocol { initial Ready  Ready ? Job -> Working  Working ! Nack -> Ready  ${SAVES["then Job"]} } }
service W { provides jobs: D max 1  provides others: D max 1  provides adm: Adm  provides bell: Bell  faults { redeliver on jobs, others, dead_letter 2 on jobs, others, ${losses} } }`;
    const comp = `component C for W { var a: set K max 1  var b: set K max 1  on jobs[m]?Job { add m to a }  on others[m]?Job { add m to b }
  on adm?Go(k) { if k in a { remove k from a  send jobs[k]!Ack }  if k in b { remove k from b  send others[k]!Ack } } }`;
    const { service: sv, component: c } = load("two ports", svc, comp), sem = new Semantics(sv, new DslComponent(c, sv), {}), both = (type: string, x: object = {}) => ["jobs", "others"].map((port) => ({ type, port, key: "#1", ...x })), go = [{ type: "env_send", port: "adm" }, { type: "deliver", port: "adm" }];
    // (the first message of each port is given up while the component has it, so its `Ack` is stale; the second is answered behind it)
    const start = [...both("env_send"), ...both("deliver"), ...both("redeliver"), ...both("deliver"), ...both("redeliver"), ...go, ...both("env_send"), ...both("deliver"), ...go];
    const ends = [[...both("lose", { queue: "from_component", index: 1 }), ...both("env_receive")], [...both("env_receive"), ...both("env_receive"), ...both("env_send"), ...both("lose", { queue: "to_component", index: 0 })]].map((end) => {
      let s = initially(sem);
      for (const want of [...start, ...end]) {
        const a = sem.enabled(s, () => ["#1"]).find((x) => Object.entries(want).every(([k, v]) => (x as unknown as Record<string, unknown>)[k] === v)); if (!a) return `${JSON.stringify(want)} is not possible`;
        const r = sem.step(s, { ...a, watch: [], order: [] } as Action, []); if (r.k !== "ok") return r.k; s = r.state;
      }
      return `${sem.checkState(s)?.kind} ${JSON.stringify([s.v, s.mv, s.fb, s.cv!.map((x) => x.map((y) => [y.k, y.o, y.mv, y.ev, y.rd]))])}`;
    });
    if (!ends[0].startsWith("deadlock") || ends[0].replace(/"id":\d+/g, "") !== ends[1].replace(/"id":\d+/g, "")) return `${losses}: ${ends.join(", and ")}`;
    const w = kind(run(svc, comp, { brokers: "native" }) as OracleResult); if (w !== "deadlock") return `${losses}: ${w} by the search`;
  }
  return null;
}

/** Lemma C, where the component may speak first: of four jobs one is lost and waits, the component opens three conversations, and a late copy of the lost job comes for a `dup`: the seventh in progress, where the bound is six. The search has that step
 *  as the broker of the proof does, and neither lets the client open one more, before the copy or after it */
export function speaksFirst(Sem: typeof Semantics = Semantics): string | null {
  const svc = `type K = opaque
contract D { key k: K  message Job  message Ack  message Nack  message Hi  queue 3  protocol { initial R  R ? Job -> W  W ! Ack -> D  W ! Nack -> R  R ! Hi -> S  S ? Job -> W } }
contract Say { message A(a: K, b: K, c: K)  queue 1  protocol { initial S  S ? A -> T } }
service S { provides jobs: D max 4  provides say: Say  faults { redeliver on jobs, dead_letter 2 on jobs, dup 1 on jobs, loss 1 on jobs } }`;
  const { service: sv, component: c } = load("speaks first", svc, "component C for S { on jobs[k]?Job { } on say?A(a, b, c) { send jobs[a]!Hi  send jobs[b]!Hi  send jobs[c]!Hi } }"), keys = Array.from({ length: 8 }, (_x, i) => `#${i + 1}`);
  for (const brokerSearch of [false, true]) {
    const sem = new Sem(sv, new DslComponent(c, sv), { brokerSearch }), counts: number[] = [];
    let s = initially(sem as Semantics);
    const opens = () => sem.enabled(s, () => keys).some((a) => a.type === "env_send" && a.port === "jobs" && !s.cv![0].some((y) => y.k === a.key));
    for (const want of [...keys.slice(0, 4).map((key) => ({ type: "env_send", port: "jobs", key })), { type: "lose", port: "jobs", key: "#4" }, { type: "env_send", port: "say", values: ["#5", "#6", "#7"] }, { type: "deliver", port: "say" }, { type: "resend", port: "jobs", key: "#4" }]) {
      if (want.type === "resend" && opens()) return "the client opens a conversation above the bound";
      const a = sem.enabled(s, () => keys).find((x) => Object.entries(want).every(([k, v]) => JSON.stringify((x as unknown as Record<string, unknown>)[k]) === JSON.stringify(v))); if (!a) return `${brokerSearch ? "the search" : "the broker"} has no ${want.type} of ${want.port}`;
      const r = sem.step(s, { ...a, watch: [], order: [] } as Action, []); if (r.k !== "ok") return r.k; s = r.state; counts.push(s.cv![0].filter((y) => y.o === 1 || y.ci.length || y.co.length).length);
    }
    const got = `${counts.join()} ${opens()}`, bound = (new Sem(sv, new DslComponent(c, sv), { brokerSearch: true }) as unknown as { room(i: number): number }).room(0);
    if (got !== "1,2,3,4,3,3,6,7 false" || bound !== 6) return `in progress ${got}, the bound is ${bound}`;
  }
  return null;
}
