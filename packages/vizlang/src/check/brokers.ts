// Item 3 (docs/design/item3-proof.md): the native search of brokers. This module says, for each broker port of a
// program and before the search, which of the conditions of section 2.2 it meets: NB (layer B, unordered
// conversations) and NC (layer C, the take of a reply in the step that sends it: NB and c1 to c5). A condition is a
// test on the typechecked program, never on a state.
//
// Milestone M2: layer B is built (src/check/broker-orbit.ts, called by src/check/keyed.ts through `layerB`), layer C is
// not. A port under NB is searched with its conversations in one order for all, a port that fails NB by the reference `R`
// (the step function's semantics, src/run/step.ts). A layer is listed in `layers` only when the search performs it.
import type { Expr, Handler } from "../lang/ast.js";
import type { RComponent, RContract, RPort, RService, RType } from "../lang/typecheck.js";
import type { State } from "../run/step.js";
import { type Orbit, arranger } from "./broker-orbit.js";
import { type ComponentImpl, isOwnComponent } from "./impl.js";

/** The mode of the search of brokers: `reference` is `R` (the default), `native` the layers whose conditions hold. */
export type BrokersMode = "native" | "reference";
/** The layers of the native search (section 2.1). A, the compact record, has no condition here: Q7 decides it. */
export type BrokerLayer = "B" | "C";
/** The layers this version performs (C: milestone M3). */
export const BUILT_LAYERS: readonly BrokerLayer[] = ["B"];

/** A condition of section 2.2 that a port fails, and why. */
export interface FailedCondition { condition: "NB" | "bound" | "c1" | "c2" | "c3" | "c4" | "c5"; reason: string }
/** What the native mode says of one broker port. */
export interface BrokerPort {
  port: string;
  /** the search the port gets: the reference while `layers` is empty */
  searched_by: "native" | "reference";
  /** the layers the search performs on the port */
  layers: BrokerLayer[];
  /** the layers whose conditions hold on the port and that this version does not have */
  not_built: BrokerLayer[];
  /** the conditions the port fails: NB keeps layers B and C off, c1 to c5 keep C off; `bound`: the search met a state on which
   *  layer B passed its bound, and was made again without it (src/check/explore.ts) */
  failed: FailedCondition[];
}
/** `search` of a result (an additive key, present when the mode is asked for). */
export interface SearchInfo { brokers: BrokersMode; ports?: BrokerPort[] }

/** What a condition reads: the program, and the broker port. `component`: null when the component is not one of the
 *  language's own, whose handlers cannot be read. */
interface Cx { service: RService; component: RComponent | null; port: RPort; accelerate: boolean }
/** One test of a condition: null when the port meets it, or why it does not. */
export interface ConditionTest { condition: FailedCondition["condition"]; name: string; fails: (x: Cx) => string | null }

const event = (h: Handler): string => (h.timer ? `on ${h.port}${h.field !== undefined ? `[…].${h.field}` : ""}` : `on ${h.port}?${h.msg}`);

/** Whether the contract is `Deliver` of std/broker.viz, up to its own name, its key's, the name and fields of `Job`, the
 *  names of the types and `queue` (c1): null, or the first difference. A broker port has a key and no `idempotent`, and
 *  every message of a contract is in its protocol (the typechecker): with the three messages here and no transition but
 *  Deliver's three, each of them is present. */
function deliverDiff(c: RContract): string | null {
  const jobs = [...c.messages.values()].filter((m) => c.msgDir.get(m.name) === "?");
  if (jobs.length !== 1) return `it has ${jobs.length} messages to the component, not one`;
  for (const m of ["Ack", "Nack"]) {
    const x = c.messages.get(m);
    if (!x || c.msgDir.get(m) !== "!") return `it has no message '${m}' sent by the component`;
    if (x.fields.length) return `its message '${m}' has fields`;
  }
  const want: Record<string, Record<string, string>> = { Ready: { [`?${jobs[0].name}`]: "Working" }, Working: { "!Ack": "Done", "!Nack": "Ready" }, Done: {} };
  if (c.initial !== "Ready") return `its initial state is '${c.initial}', not 'Ready'`;
  for (const [st, tr] of c.trans) {
    if (!Object.hasOwn(want, st)) return `it has the state '${st}'`;
    for (const [dm, to] of tr) if (want[st][dm] !== to) return `it has the transition ${st} ${dm[0]} ${dm.slice(1)} -> ${to}`;
  }
  return null;
}

/** The sends of a handler's body on port `p`, wherever they are nested. */
function sendsOn(h: Handler, p: string): { key?: Expr; line: number; msg?: string }[] {
  const out: { key?: Expr; line: number; msg?: string }[] = [];
  const walk = (x: unknown): void => {
    if (!x || typeof x !== "object") return;
    if (Array.isArray(x)) { x.forEach(walk); return; }
    const s = x as { k?: string; port?: string; msg?: string; key?: Expr; loc?: { line: number } };
    if (s.k === "send" && s.port === p) out.push({ key: s.key, line: s.loc!.line, msg: s.msg });
    for (const [k, y] of Object.entries(x)) if (k !== "loc") walk(y);
  };
  walk(h.body);
  return out;
}

/** Whether the step that takes a message of port `p` may send an `Ack` there: a handler of one of its messages has such a send, whatever its key.
 *  With `dedup` (`kept`) any handler with one: the record has the `Ack` of a later step, and the step that takes the next delivery sends it again
 *  (rule 12 of f9-redelivery-proof.md). Of a component that is not of the language nothing is known, so it may. */
export function answersInStep(impl: ComponentImpl, p: string, kept: boolean): boolean {
  const component = readable(impl);
  return !component || [...component.handlers.values()].some((h) => (kept || (!h.timer && h.port === p)) && sendsOn(h, p).some((s) => s.msg === "Ack"));
}

/** Whether the `Ack` of a message of `msgs` can come on port `p` in a later step than the one that took it: a handler of one of them can end without an `Ack` in its own conversation, and a handler sends
 *  an `Ack` that is not in the conversation of the message that it took. It reads the statements and not their conditions, so it can be true of a program that never does this. Of a component that is not of
 *  the language nothing is known, so it may. */
export function acksLater(impl: ComponentImpl, p: string, msgs: readonly string[]): boolean {
  const component = readable(impl);
  if (!component) return true;
  const own = (h: Handler, key?: Expr): boolean => !h.timer && h.port === p && (key === undefined ? h.key === undefined : key.k === "id" && key.name === h.key), all = [...component.handlers.values()];
  const always = (h: Handler, b: Handler["body"]): boolean => b.some((s) => (s.k === "send" ? s.port === p && s.msg === "Ack" && own(h, s.key) : s.k === "if" && always(h, s.then) && always(h, s.else)));
  return all.some((h) => !h.timer && h.port === p && msgs.includes(h.msg) && !always(h, h.body)) && all.some((h) => sendsOn(h, p).some((s) => s.msg === "Ack" && !own(h, s.key)));
}

/** (c3) replies only: the first send on `p` that is not a reply in its handler's own conversation, or null. The key
 *  binder of a handler cannot be assigned or hidden (type.assign_fixed, type.name_hidden), so a send whose key is the
 *  binder's name is in the handler's conversation; a port keyed by the instance (`per`) has one conversation, and its
 *  sends no key. */
function notAReply(component: RComponent, p: string): string | null {
  for (const h of component.handlers.values()) {
    for (const s of sendsOn(h, p)) {
      if (h.timer || h.port !== p) return `the handler '${event(h)}' sends on '${p}' (line ${s.line}), and it is not a handler of a message of '${p}'`;
      const own = s.key === undefined ? h.key === undefined : s.key.k === "id" && s.key.name === h.key;
      if (!own) return `the handler '${event(h)}' sends on '${p}' (line ${s.line}) with a key that is not the name it binds to its own conversation`;
    }
  }
  return null;
}

/** (c4): what of time the program has, or null. */
function timeOf(service: RService, component: RComponent | null): string | null {
  if (service.time) return "the service declares 'time'";
  if (component?.timers.length) return `the component has the timer '${component.timers[0]}'`;
  for (const p of service.ports) {
    if (p.contract.timeouts?.size) return `the contract '${p.contract.name}' of port '${p.name}' has a timeout`;
    for (const m of p.contract.messages.values()) for (const f of m.fields) if (f.type.k === "time" || f.type.k === "timeline") return `the message '${m.name}' of port '${p.name}' carries ${f.type.k === "time" ? "an instant" : "a timeline value"}`;
  }
  if (component?.lines?.length) return `the component reads the timeline '${component.lines[0].name}'`;
  if (component?.clocks?.length) return `the component reads the clock of '${component.clocks[0].name}'`;
  return null;
}

/** The tests of the conditions, in the order they are reported. Each `name` is one way to fail (the gate G0 of
 *  test/brokers-native.ts has a program for each, and drops each in turn). */
export const CONDITIONS: readonly ConditionTest[] = [
  { condition: "NB", name: "timeout", fails: ({ port: p }) => (p.contract.timeouts?.size ? `the contract '${p.contract.name}' has a timeout` : null) },
  { condition: "NB", name: "instant", fails: ({ port: p }) => {
    for (const m of p.contract.messages.values()) for (const f of m.fields) if (f.type.k === "time" || f.type.k === "timeline") return `the field '${f.name}' of '${m.name}' is ${f.type.k === "time" ? "an instant" : "a timeline value"}`;
    return null;
  } },
  // Lemma B1 is an audit of what a handler of the language can do; a host's own code is outside it
  { condition: "NB", name: "host", fails: ({ component }) => (component ? null : "the component is not written in the language: that it treats its values alike cannot be read") },
  // Theorem B of item 7 repeats a step that leads back to its state: with layer B, back to the state of its orbit (OI-9). The
  // test is that of the search (`accelerate` in keyed.ts): the clocks, and not a timeline, which it does not accelerate
  { condition: "NB", name: "accelerate", fails: ({ service, component, accelerate }) => (accelerate && (service.time || component?.clocks?.length) ? "the search accelerates periodic timers (--accelerate), which is not proved together with layer B" : null) },
  { condition: "c1", name: "deliver", fails: ({ port: p }) => { const d = deliverDiff(p.contract); return d && `the contract '${p.contract.name}' is not Deliver of std/broker.viz: ${d}`; } },
  { condition: "c2", name: "budget", fails: ({ service, port: p }) => {
    const f = service.faults.list.find((x) => x.n !== 0 && x.ports.includes(p.name));
    return f ? `the budget '${f.kind} ${f.n}' covers the port` : null;
  } },
  { condition: "c2", name: "order", fails: ({ port: p }) => (p.contract.orderNone ? `the contract '${p.contract.name}' is 'order none'` : null) },
  { condition: "c3", name: "replies", fails: ({ component, port: p }) => (component ? notAReply(component, p.name) : "the component is not written in the language: its sends cannot be read") },
  { condition: "c4", name: "time", fails: ({ service, component }) => { const t = timeOf(service, component); return t && `the program has time: ${t}`; } },
  { condition: "c5", name: "pure", fails: ({ service }) => {
    const named = (t: RType) => t.k === "opaque" || t.k === "ordered";
    const e = (service.pure ?? []).find((n) => service.externals.get(n)!.some(named));
    return e === undefined ? null : `the pure external '${e}' has an argument of an opaque or ordered type`;
  } },
];

/** The conditions of each broker port of the program, in the order of the ports. `tests`: for the gate's mutations. */
export function brokerPorts(service: RService, component: RComponent | null, opts: { accelerate?: boolean } = {}, tests: readonly ConditionTest[] = CONDITIONS): BrokerPort[] {
  const broker = service.broker;
  if (!broker) return [];
  return service.ports.filter((p) => Object.hasOwn(broker, p.name)).map((port) => {
    const failed = tests.flatMap((t): FailedCondition[] => { const reason = t.fails({ service, component, port, accelerate: !!opts.accelerate }); return reason === null ? [] : [{ condition: t.condition, reason }]; });
    const holds: BrokerLayer[] = failed.some((f) => f.condition === "NB") ? [] : failed.length ? ["B"] : ["B", "C"];
    const layers = holds.filter((l) => BUILT_LAYERS.includes(l));
    return { port: port.name, searched_by: layers.length ? "native" : "reference", layers, not_built: holds.filter((l) => !BUILT_LAYERS.includes(l)), failed };
  });
}

/** What the conditions read of a component: its declaration, when it is one of the language's own. */
const readable = (impl: ComponentImpl): RComponent | null => (isOwnComponent(impl) ? impl.declaration() : null);

/** `search` of the result, for the mode asked. `gaveUp`: why the search was made again without layer B, or null. */
export function searchInfo(mode: BrokersMode, service: RService, impl: ComponentImpl, opts: { accelerate?: boolean } = {}, gaveUp: string | null = null): SearchInfo {
  if (mode === "reference") return { brokers: mode };
  const ports = brokerPorts(service, readable(impl), opts);
  return { brokers: mode, ports: gaveUp === null ? ports : ports.map((p) => (p.layers.length ? { ...p, searched_by: "reference", layers: [], failed: [{ condition: "bound", reason: gaveUp }, ...p.failed] } : p)) };
}

/** Layer B for a search with these options: the state of its orbit that the search stores in the place of a state, for the
 *  ports whose `layers` have B; null when none has. `form`: the canonical form κ. */
export function layerB(service: RService, impl: ComponentImpl, opts: { brokers?: BrokersMode; accelerate?: boolean }, form: (s: State) => { key: string; values: string[] }): Orbit | null {
  if (opts.brokers !== "native") return null;
  const on = new Set(brokerPorts(service, readable(impl), opts).filter((p) => p.layers.includes("B")).map((p) => p.port));
  return on.size ? arranger(service.ports.flatMap((p, i) => (on.has(p.name) ? [i] : [])), form) : null;
}
