import { Dir, EventRef, EventSet, LangError } from "../lang/ast.js";
import { instanceWarnings } from "./instances.js";
import { EVEN, twoLoopsOf } from "./two-loops.js";
import { codedOf, errorCode, type LimitCode, type RuntimeCode, type WarningCode } from "../codes/index.js";
import { RPort, RService, RType, TRUNCATED, Value, answeredName, isFinal, newForms, typeName } from "../lang/typecheck.js";
import { exploreKeyed } from "./keyed.js";
import { exploreBdd } from "./e4.js";
import { OrbitBound } from "./broker-orbit.js";
import { acksLater, answersInStep, type BrokersMode, type SearchInfo, searchInfo } from "./brokers.js";
import { Domains, Fresh, TraceFresh, searchFresh } from "./domains.js";
import { ComponentImpl, NeedChoice, RuntimeErr, Send, Vars } from "./impl.js";
import { Codec, GState, MonitorLayout, Msg, cloneState } from "./state.js";
import { StateStore, Writer } from "./store.js";
import { MAX_EXTERNAL_CALLS, searchHooks, type Action } from "../run/step.js";

const used = (ch: Msg[]) => {
  let n = 0;
  for (const m of ch) if (!m.d) n++;
  return n;
};

export interface Step {
  step: number;
  action: string;
  /** the action as data (src/run/step.ts): `viz run --trace` replays it */
  act?: Action;
  /** with a date clock (F5b), on the first step: the run's first instant */
  start?: string;
  /** with time (F5): the step's instant, and the deadline of each armed timer */
  now?: string;
  /** with date clocks (F5b): now(D) of each, by type */
  today?: Record<string, string>;
  timers?: Record<string, string>;
  events?: string[];
  externals?: { call: string; result: boolean }[];
  variables: Vars;
  protocol: Record<string, string>;
  in_flight?: Record<string, string[]>;
}

/** Item 9 (docs/design/item9-proof.md, 2.6): what a proof says of the ports a frontend talks to, as data: each request
 *  with its replies, the bound and the property that states it; each read; and who may send each message and make
 *  each read. Each key is present only when the service has one. */
export interface FrontendFacts {
  requests?: { port: string; request: string; replies: string[]; else: string; within_ms: number; property: string; serve_within_ms?: number }[];
  reads?: { port: string; read: string; params: { name: string; type: string }[]; type: string }[];
  senders?: { port: string; type: string; allow: { event: string; by: string[] | "any" }[] }[];
}
export function frontendFacts(service: RService): FrontendFacts {
  const ports = service.ports.filter((p) => p.provided);
  const requests = ports.flatMap((p) => (p.contract.requests ?? []).map((q) => ({
    port: p.name, request: q.msg, replies: [...q.replies], else: q.else, within_ms: q.within, property: answeredName(p.name, q.msg), ...(p.serve !== undefined ? { serve_within_ms: p.serve } : {}),
  })));
  const reads = ports.flatMap((p) => (p.contract.reads ?? []).map((r) => ({ port: p.name, read: r.name, params: r.params.map((x) => ({ name: x.name, type: typeName(x.type) })), type: typeName(r.type) })));
  const senders = ports.flatMap((p) => (p.from ? [{ port: p.name, type: typeName(p.from.type), allow: p.from.allow.map((a) => ({ event: `${p.name}${a.ev}`, by: a.by })) }] : []));
  return { ...(requests.length ? { requests } : {}), ...(reads.length ? { reads } : {}), ...(senders.length ? { senders } : {}) };
}

/** A fault budget a proof holds under (docs/spec.md "Faults"): `budget` faults of that kind at most in a run, or
 *  "any", on `ports`; `text` says it in words. */
export interface FaultBudget { fault: "loss" | "dup" | "reorder"; budget: number | "any"; ports: string[]; text: string }

/** The budgets of `service` that allow at least one fault, as a proof states them. */
export function faultBudgets(service: RService): FaultBudget[] {
  const noun = { loss: ["loss", "losses"], dup: ["copy", "copies"], reorder: ["reordering", "reorderings"] } as const;
  return service.faults.list.filter((f) => f.n !== 0 && f.ports.length).map((f) => {
    const what = f.n === "any" ? `any number of ${noun[f.kind][1]}` : `at most ${f.n} ${noun[f.kind][f.n === 1 ? 0 : 1]}`;
    const where = f.ports.length === service.ports.length && f.ports.length > 1 ? "on every port" : `on ${f.ports.join(", ")}`;
    return { fault: f.kind, budget: f.n, ports: [...f.ports], text: `${what} ${where}` };
  });
}

/** What a proof assumes of the parts around the component that the program does not say */
export interface Assumption { assumption: "broker_places" | "one_state_per_key" | "one_request_per_key" | "answer_to_its_delivery" | "one_id_per_message" | "enqueue_identity" | "dead_letter_reported" | "answer_in_time" | "kept_until_answered" | "instances_apart_at_peer" | "log_in_order" | "log_gap_told" | "append_taken"; ports: string[]; text: string }

/** F9' (docs/design/f9-redelivery-proof.md): on a port with a broker the search has no refusal for want of a place of `max` (A1), and
 *  each delivery of a message meets the state that the ones before it left (A5). Its runs have no copy, and no answer to another message,
 *  that the program does not declare: the adapter keeps the requests of a key apart (A7), applies an answer to the delivery that it names (A8), and
 *  gives each message an id of its own (A9), and hands over the broker's identity of each enqueue (A10). With `dead_letter`, `p~DeadLetter` is the report of the
 *  broker's adapter that the message was given up (A6): the broker gives no other sign of it. The `Ack` of the step that takes a delivery
 *  comes in time (A11), with `dead_letter` or without: else the key is free while the component has the job again, or the broker never takes that `Ack`.
 *  And the broker keeps a message that it delivered until it takes the `Ack` or has made the last delivery (A12): one that it removed before then is over in no run,
 *  so none has the next message of its key.
 *
 *  A `per` component is checked as one instance, and the peer of each port that it requires as the peer of that one: what two instances say there, with the same key,
 *  with a hidden one or with none, the peer keeps apart. A component without `per` that runs under several names needs the same, which the program does not show */
export function assumptions(service: RService, impl: ComponentImpl): Assumption[] {
  const has = (name: string) => (service.broker && Object.hasOwn(service.broker, name) ? service.broker[name] : undefined);
  const ports = service.ports.filter((p) => has(p.name)).map((p) => p.name), dead = ports.filter((p) => has(p)!.deadLetter !== undefined);
  const timely = service.ports.filter((p) => has(p.name) && answersInStep(impl, p.name, !!p.dedup)).map((p) => p.name);
  const counted = dead.length === ports.length ? " or has made its last delivery" : dead.length ? `, or on ${dead.join(", ")} has made its last delivery` : "";
  // (a log that the component appends to gives nothing back: what two instances write there is for its readers, "Logs" in docs/spec.md)
  const required = impl.declaration().per ? service.ports.filter((p) => !p.provided && !p.append).map((p) => p.name) : [];
  return [...(ports.length ? [{ assumption: "broker_places" as const, ports, text: `the consumer of ${ports.join(", ")} takes from its broker no more messages than the port has places for (max), so none is refused for want of a place` },
    { assumption: "one_state_per_key" as const, ports, text: `every delivery of a message on ${ports.join(", ")} meets the state that the deliveries before it left: with several instances of the component, they share the state of a key, or a key always goes to the same one` },
    { assumption: "one_request_per_key" as const, ports, text: `while a request of a key on ${ports.join(", ")} has no answer, the broker's adapter sends nothing else of that key, and no request that it gave up arrives later: one that did would be a copy of a message, or a message out of its order, which the program does not declare` },
    { assumption: "answer_to_its_delivery" as const, ports, text: `the broker's adapter on ${ports.join(", ")} applies each answer to exactly the delivery that it names, by the receipt that the broker gave with that delivery, and to no other when the broker does not have that one any more` },
    { assumption: "one_id_per_message" as const, ports, text: `where the messages on ${ports.join(", ")} have ids, no two messages have the same one` },
    { assumption: "enqueue_identity" as const, ports, text: `where the broker behind ${ports.join(", ")} gives each enqueue of a message an identity of its own, the adapter hands it over with each delivery and each report: a message that is sent again under its old id is then known from a late request` },
    ...(dead.length ? [{ assumption: "dead_letter_reported" as const, ports: dead, text: `the broker's adapter on ${dead.join(", ")} reports each message that the broker gave up (${dead.map((p) => `${p}~DeadLetter`).join(", ")}): the runtime learns of it in no other way` }] : []),
    ...(timely.length ? [{ assumption: "answer_in_time" as const, ports: timely, text: `on ${timely.join(", ")}, an Ack sent in the step that takes a delivery reaches the broker before that delivery's time ends, counted from the broker's send: hand-over, deferrals, step, commit, the wait behind an earlier message of its queue that has not settled, transport, retries and restarts; and the answer to one delivery does not end the time of another` }] : []),
    { assumption: "kept_until_answered" as const, ports, text: `the broker behind ${ports.join(", ")} keeps each message that it has delivered until it takes the Ack${counted}: it does not remove one before, for its age, for want of space, by a purge${dead.length < ports.length ? " or after a number of deliveries that the program does not declare" : ""}, unless no other message of its key follows` }] : []),
    ...(required.length ? [{ assumption: "instances_apart_at_peer" as const, ports: required, text: `the peer of ${required.join(", ")} keeps the conversations of two instances of the component apart, also where both use the same key or the port has no key: each instance has its own run of the contract there` }] : []),
    // `log on p`: its own rows, after those of a broker
    ...logAssumptions(service)];
}

/** `log on p` (docs/spec.md, "Logs"): what it asks beside the rows of a broker. The verdict rests on the first row alone. Without the others every property that is
 *  proved still holds, and a message can be missing, come twice or wait for ever: what a log is used for, which no property of the component can say */
function logAssumptions(service: RService): Assumption[] {
  const read = service.ports.filter((p) => service.broker && Object.hasOwn(service.broker, p.name) && service.broker[p.name].log), names = (ps: RPort[]) => ps.map((p) => p.name);
  const told = names(read.filter((p) => p.contract.messages.has(TRUNCATED))), whole = names(read.filter((p) => !p.contract.messages.has(TRUNCATED))), out = names(service.ports.filter((p) => p.append));
  const own = "VIZ's own log does this by itself; with another log, its adapter has to";
  return [
    ...(read.length ? [{ assumption: "log_in_order" as const, ports: names(read), text: `the reader of the log behind ${names(read).join(", ")} hands over the messages of a key in their order, each one that fits the contract, and the next only after the Ack of the one before. A message that the component has had is kept until its Ack, also when the log removes it, and nothing else of its key comes before: after a Nack, a deferral, a restart, a change of reader, or a time without an Ack, it is that message that comes again. An answer counts only for the last delivery that the component has had: once it has had a message again, an answer to an earlier delivery changes nothing, and settles as lost. A delivery that was rejected or deferred is none. The proof rests on this. ${own}` },
      { assumption: "log_gap_told" as const, ports: names(read), text: `the reader of the log behind ${names(read).join(", ")} passes no message over, takes none as done without its Ack, and lets no key wait for another, except for a place at the port (max) or for room in a log. ${[
        ...(told.length ? [`On ${told.join(", ")}, where messages of a key are missing, or one cannot be taken, it hands over ${TRUNCATED} in their place: one for all that are missing by then, no message in two of them, and only for messages that the component has not had`] : []),
        ...(whole.length ? [`The log behind ${whole.join(", ")}, whose contract has no ${TRUNCATED}, removes no message that the component has not had`] : [])].join(". ")}. No property rests on this; without it a message can be missing, come twice or wait for ever. ${own}` }] : []),
    ...(out.length ? [{ assumption: "append_taken" as const, ports: out, text: `the log behind ${out.join(", ")} takes each message that the component sends there, once, and those of a key in their order; until then there is room for what waits, and the proof looks for no failure that only the wait makes: a full queue there, too many conversations that are over and wait to be taken, and a message that begins a key's next conversation in the step in which the last one ended. ${service.time ? "Only what is proved of a time rests on this: while there is no room the step that appends waits, and a `within` can be broken and a timer be later than its lag, which the runtime tells" : "No property rests on this"}; without it a message can be missing or come twice. VIZ's own log in the same store takes it in the commit of the step; with one in another store, or another log, whoever connects it keeps the message until it is taken` }] : []),
  ];
}

/** Why nothing is proved on port `p` with a broker, or null (docs/design/f9-redelivery-proof.md, 4.3): the step function follows the client's side of a
 *  conversation only where its place is the start whenever the broker keeps no message. That is so when the client speaks at the start alone, the component
 *  never does, and each `Ack` leads to the start or to an end, which nothing leaves: no transition, and no timeout (`isFinal`; `trans` has no timeouts) */
export function clientGoesOn(p: RPort): string | null {
  const { trans, timeouts, initial } = p.contract;
  for (const [st, m] of trans) for (const [dm, to] of m) {
    const t = `'${st} ${dm[0]} ${dm.slice(1)} -> ${to}'`;
    if (dm[0] === "?" && st !== initial) return `the client can send in the state '${st}' (${t})`;
    if (dm[0] === "!" && st === initial) return `the component can send first (${t})`;
    if (dm === "!Ack" && to !== initial && !isFinal(p.contract, to)) {
      const x = trans.get(to)!.size ? undefined : timeouts!.get(to)![0];
      return `the conversation goes on after the Ack (${t})${x ? `, until a timeout ends it ('${to} after ${x.d}ms ${x.dm[0]} ${x.dm.slice(1)} -> ${x.to}')` : ""}`;
    }
  }
  return null;
}

/** A search that found no failure on a program with such a port: no proof, and no violation either */
function withoutProof(service: RService, r: CheckResult, maxStates: number): CheckResult {
  if (r.result !== "proved" || !searchHooks.closed) return r;
  const at = service.ports.filter((p) => service.broker && Object.hasOwn(service.broker, p.name)).flatMap((p) => { const why = clientGoesOn(p); return why ? [`port '${p.name}', contract '${p.contract.name}': ${why}`] : []; });
  if (!at.length) return r;
  const words = [...new Set(Object.values(service.broker!).map((b) => (b.log ? "'log'" : "'redeliver'")))].sort().reverse();
  return {
    result: "inconclusive", states: r.states, max_states: maxStates, ...(r.ms !== undefined ? { ms: r.ms } : {}), code: "limit.broker_client_side", ...(r.acceleration ? { acceleration: r.acceleration } : {}),
    reason: `no failure was found, and nothing is proved: with ${words.join(" and ")}, what a client may still send in a conversation after the broker is done with its message is not followed whole (${at.join("; ")}). A larger budget does not help. For a proof, let the client send only in the initial state, let the component send only after it, and end the conversation with the Ack, sent when the work is done`,
  };
}

/** Item 7: what `accelerate` did, when the search met a periodic timer:
 *  `jumps`, the chains of whole periods it skipped, in which nothing else could happen; `tails`, the firings, with
 *  something else possible in the period, whose later periods it took as one zone from the ceil(P / lag)-th on; `stepped`,
 *  such firings explored one at a time as without the option, since the lag is 0, another deadline comes before enough
 *  later periods, or those start after every duration of the program; `note` says so, and why, when there are any of
 *  these. On a counterexample only when it is the accelerated search's own, since the search without the option stopped at
 *  a limit: `counterexample` and `note` say so. When this search stopped at a limit, the result is that of the search
 *  without the option, and this key is there only if that one stopped too: `note` says so. */
export interface Acceleration { jumps: number; tails: number; stepped: number; counterexample?: "accelerated"; note?: string }

/** `ms` (the time the check took) is only present when the `timing` option is set: without it, the result is the
 *  same, byte for byte, on every run and every machine. */
export type CheckResult =
  | { result: "proved"; states: number; transitions: number; ms?: number; properties: string[]; goals: string[]; faults?: FaultBudget[]; assumes?: Assumption[]; range?: string; tz?: RService["tz"]; acceleration?: Acceleration } & FrontendFacts
  | {
      result: "violation";
      kind: "property" | "send_outside_protocol" | "queue_full" | "missing_handler" | "runtime_error" | "deadlock" | "obligation" | "unreachable_goal" | "too_many_conversations";
      detail: string;
      property?: string;
      steps: Step[];
      states: number;
      ms?: number;
      /** for a runtime_error (item 10): its code, and the values of its message */
      code?: RuntimeCode;
      values?: Record<string, unknown>;
      /** with `accelerate`, for an unreachable_goal, and for a counterexample that is the accelerated search's own */
      acceleration?: Acceleration;
    }
  | { result: "inconclusive"; reason: string; states: number; max_states: number; ms?: number; cut?: string; code?: LimitCode; acceleration?: Acceleration };
/** F10: the profile a `durable` service lacks, and L0-F15: two loops of a contract, as warnings (an additive key of every result; no verdict changes) */
export type Warned = { warnings?: string[]; warning_codes?: { code: WarningCode; values: Record<string, unknown> }[] };
/** item 3: how brokers were searched, when the option `brokers` is given (an additive key; no verdict changes) */
export type Searched = { search?: SearchInfo };

/** The state budget used when `maxStates` is not given. Chosen from measurement: the store takes about 55 to 105 bytes
 *  per state on the measured cases, so a full budget needs 0.55 to 1.05 GB, within a laptop's or a CI runner's
 *  memory (more when the states hold millions of distinct integers, each kept once in the table of values: 1.2 GB
 *  for one field with a range of 10^8). On a component whose state grows without bound, the command reaches it in
 *  about 40 seconds. Time per state depends on the service, so the budget bounds memory, not time. */
export const DEFAULT_MAX_STATES = 10_000_000;

/** D6 (PO9): the result of a search that cut a run (a handler run that needs more than 12 external results) and found
 *  no reportable violation: neither a proof nor an unreachable goal is claimed past a cut. `cut` names the first one. */
export function cutResult(cut: string, states: number, maxStates: number, ms: { ms?: number }): CheckResult {
  return {
    result: "inconclusive",
    reason: `a handler run needs more than 12 external results (${cut}); the search lists at most 12 results of one run and does not follow it further: ` +
      `this is a bound of the search, not a verdict. viz run and the runtime answer every call`,
    states,
    max_states: maxStates, code: "limit.external_calls" as const,
    ...ms,
    cut,
  };
}

/** The most runs of one step (one action in one state) that the search lists, unless `maxStates` is given and larger. A run
 *  is one order of the entries with one result for each call, and a step of n entries can have n! orders: without a
 *  bound the search could stay in one step for hours, where the state budget counts nothing. */
export const MAX_STEP_RUNS = 1_000_000;

export interface CheckOptions {
  /** state budget: the search stops with `inconclusive` once it has found more than this many states */
  maxStates?: number;
  /** add `ms`, the time the check took, to the result */
  timing?: boolean;
  /** filled with internal statistics of the search (for measurements; not part of the result) */
  stats?: { /** `--brokers native`: how many steps of the rebuilt counterexample had to be looked for in the stored order (item3-proof.md, 9.2) */ looks?: number; /** the states of the first search and of the second, where the second ran (f9-redelivery-proof.md, "What the search forgets") */ second?: [number, number]; states?: number; storeBytes?: number; payloadBytes?: number; jumps?: number; tails?: number; stepped?: number; periods?: number; /** item 7: its own counterexample was built by the pairs of Lemma R */ pairs?: boolean; /** item 7: the accelerated search stopped at a limit, and the one without acceleration ran */ again?: boolean; /** and what its tables still held then */ kept?: number; /** item 11, with time: the zones compared to find whether a successor is new */ compared?: number; /** `warning.time_stands_still`: the places whose firings at one instant were looked at, after the search */ still?: number };
  /** E4 (step 15): "bdd" checks with the BDD engine, for wide integer ranges (a subset of the language; see e4.ts) */
  engine?: "bdd";
  /** item 3 (docs/design/item3-proof.md): how the search treats brokers. Given, the result has `search`: the mode and,
   *  for "native", each broker port with the layers performed and the conditions it fails. With layer B
   *  (milestone M2) the native search stores one state for all the orders of a broker port's conversations: the same
   *  result, fewer states, and maybe another violation of the same program. Default: the reference, without `search`. */
  brokers?: BrokersMode;
  /** told at the end of a whole search: the timers and contract timeouts that can fire for ever at one instant (`warning.time_stands_still`), or null. `explore` gives it */
  still?: (due: string[] | null) => void;
  /** for tests of E4: its limit of BDD nodes (default 4,000,000) */
  e4MaxNodes?: number;
  /** for the differential test of E4: filled with every failure of the level where it found the first one */
  e4Failures?: { level: number; kind: string; property?: string }[];
  /** for tests of time (D2): filled with the discrete part of each state the search stores (keyed search only) */
  discrete?: Set<string>;
  /** for tests of time (D2): do not split zones on comparisons of two instants, as classical extrapolation does
   *  (wrong with them: test/extrapolation.ts, "a program that needs the split"); never set outside the tests */
  noSplit?: boolean;
  /** for tests of collections (F3): explore every order of every `for` and every aggregate, also of a body that commutes (keyed search
   *  only) */
  everyOrder?: boolean;
  /** for tests: the runs of one step past which the search stops, in the place of MAX_STEP_RUNS */
  stepRuns?: number;
  /** item 7 (docs/design/item7-proof.md): skip whole periods of a periodic timer in which nothing else can happen (Theorem
   *  B), and with a timer lag take its periods, from one on, as one zone (Theorem A), if no other deadline comes first.
   *  Off by default. The result is the same whenever both searches conclude; the counts differ. A counterexample is the
   *  one of the search without it, which runs again when a violation is found after either, or when the search stops at a
   *  limit after either (a result is never lost to the option). It applies to programs with time. */
  accelerate?: boolean;
  /** for tests of item 7, with `accelerate`: the counterexample is the accelerated search's own, as when the search
   *  without it stops at a limit first */
  ownTrace?: boolean;
  /** PO16: the search without time on this many worker threads besides the caller's (docs/design/item11-parallel.md).
   *  Off by default; it needs `sources`, and is off with time, with a host's own component and with the tests' hooks
   *  of the encoding. The result is the serial one, byte for byte. The caller's thread waits for the workers
   *  synchronously (Atomics.wait), so its event loop does not run until the check returns. */
  workers?: number;
  /** with `workers`: the texts the service and the component were built from (each worker builds the program again,
   *  and refuses texts that give another typechecked program or initial state); `check` always sets them to its own
   *  two texts. A caller of `exploreKeyed` that passes them must pass those texts. */
  sources?: { service: string; component: string };
}

type Kind = Extract<CheckResult, { result: "violation" }>["kind"];
/** how a state was reached from its parent, as shown in a counterexample */
interface Info { action: string; act?: Action; events?: string[]; externals?: { call: string; result: boolean }[] }
/** a violation found while computing the successors of a state; `last` is the state it leads to, if any */
interface Failure { kind: Kind; detail: string; property?: string; last: { state: GState; info: Info } | null; coded?: { code?: RuntimeCode; values?: Record<string, unknown> } }
/** receives the successors of a state, in order; `info` is only built when the caller asks for it */
type Sink = (state: GState, fault: boolean, client: boolean, info: Info | undefined) => void;

// ------------------------------------------------------------------ helpers


export function explore(service: RService, impl: ComponentImpl, opts: CheckOptions = {}): CheckResult {
  // F6b: timelines and time in one program are not in 0.1 yet (their zones would share the choices of the guards)
  if (impl.declaration().lines?.length && (service.time || impl.declaration().clocks?.length)) {
    throw new LangError("type", "viz check: a timeline and time or a date clock in one program are not in 0.1 yet; check them in separate programs", { line: 1, col: 1 }, "component", { code: "type.timeline_with_time" });
  }
  const t0 = opts.timing && opts.brokers !== undefined ? Date.now() : 0;
  let gaveUp: string | null = null, r: CheckResult, due: string[] | null = null;
  opts = { ...opts, still: (x) => { due = x; } };
  try { r = opts.engine === "bdd" ? exploreBdd(service, impl, opts) : search(service, impl, opts); } catch (e) {
    // item 3, layer B: a state passed the bound of its representative, so the reference searches, from the start
    if (!(e instanceof OrbitBound)) throw e;
    gaveUp = e.message;
    opts.discrete?.clear();
    r = search(service, impl, { ...opts, brokers: undefined });
    // (the check took both searches)
    if (r.ms !== undefined) r.ms = Date.now() - t0;
  }
  r = withoutProof(service, r, opts.maxStates ?? DEFAULT_MAX_STATES);
  // a proof holds for the fault budgets declared: the result says which (an additive key)
  const budgets = faultBudgets(service), assumes = assumptions(service, impl);
  const out: CheckResult & Warned & Searched = r.result === "proved" ? { ...r, ...(budgets.length ? { faults: budgets } : {}), ...(assumes.length ? { assumes } : {}), ...(service.tz ? { tz: service.tz } : {}), ...frontendFacts(service) } : r;
  // (the check took the search of the warnings too, where there is one: a contract with a timeout)
  const timed = out.ms !== undefined && service.ports.some((p) => p.contract.timeouts?.size), t1 = timed ? Date.now() : 0, warnings = [...durableWarnings(service), ...instanceWarnings(service, impl.declaration()), ...windowWarnings(service), ...lateAckWarnings(service, impl), ...loopWarnings(service)];
  if (due) warnings.push(standingWarning(due));
  if (timed) out.ms! += Date.now() - t1;
  // item 10: the code of each warning, in the same order (`warnings` stays a list of texts)
  if (warnings.length) { out.warnings = warnings.map((w) => w.text); out.warning_codes = warnings.map(({ code, values }) => ({ code, values })); }
  if (opts.brokers !== undefined) out.search = searchInfo(opts.brokers, service, impl, opts, gaveUp);
  return out;
}

/** What fires for ever at one instant (src/check/standing.ts): each name once, in the order of the firings. Other runs can go past that instant, with what comes later in the search:
 *  the text says what is not checked of such a run alone */
function standingWarning(due: string[]): { text: string; code: WarningCode; values: Record<string, unknown> } {
  const all = [...new Set(due)], named = all.map((x) => (x.includes("?") ? `the contract timeout '${x}'` : `timer '${x}'`));
  const again = all.length > 1 ? `${named.slice(0, -1).join(", ")} and ${named[named.length - 1]} can fire one after the other for ever at one instant` : `${named[0]} can fire again and again at one instant, each time due at once`;
  const outs = all.filter((x) => x.includes("?")).length, ways = !outs ? `or start ${all.length > 1 ? "one of the timers" : "the timer"} at a later instant`
    : outs === all.length ? `or give ${outs > 1 ? "one of the timeouts" : "the timeout"} a longer time` : "start a timer at a later instant, or give a timeout a longer time";
  return { code: "warning.time_stands_still", values: { timers: all },
    text: `from some instant on, ${again}, with a lag of 0: while it goes on so, no time passes, and what would come later in such a run is not checked. Set 'timer lag' to 1ms or more, ${ways}` };
}

/** F10: what a `durable` service lacks of the profile for durable backends: `dup` on every port (a crash after the
 *  commit publishes the outbox again), `dedup` on every `provides` port (the input comes again, and the inbox answers
 *  it), and `idempotent` messages on every `requires` contract (whose provider must guarantee them). */
export function durableWarnings(service: RService): { text: string; code: WarningCode; values: Record<string, unknown> }[] {
  if (!service.durable) return [];
  const out: { text: string; code: WarningCode; values: Record<string, unknown> }[] = [];
  const dup = (name: string) => service.faults.list.some((f) => f.kind === "dup" && f.n !== 0 && f.ports.includes(name));
  for (const p of service.ports) {
    // (a log: what the component appends is in it once, and an `Ack` is of the message that it names, `append_taken` and `answer_to_its_delivery`; and the log is no port for any of the three words)
    if (p.append || (service.broker && Object.hasOwn(service.broker, p.name) && service.broker[p.name].log)) continue;
    if (!dup(p.name)) out.push({ text: `durable service '${service.name}': port '${p.name}' has no 'dup' budget; a crash after the commit sends the outputs again (faults { dup N on ${p.name} })`, code: "warning.durable_no_dup", values: { port: p.name } });
    if (p.provided && !p.dedup) out.push({ text: `durable service '${service.name}': 'provides' port '${p.name}' has no 'dedup'; after a crash the input comes again, and the inbox answers it (provides ${p.name}: … dedup)`, code: "warning.durable_no_dedup", values: { port: p.name } });
    // a provider with request clauses answers each request once by definition, and takes no 'idempotent' (item 9, RR4)
    if (!p.provided && !p.contract.requests && !p.contract.idempotent.size) out.push({ text: `durable service '${service.name}': contract '${p.contract.name}' of 'requires' port '${p.name}' declares no 'idempotent' message; declare the ones its provider processes once per message`, code: "warning.durable_no_idempotent", values: { port: p.name, contract: p.contract.name } });
  }
  return out;
}

/** the fields of the client's messages whose value can have passed its window when the message comes again; `back`: those with a window that reaches back too */
function passing(ct: RPort["contract"], back: boolean): { msg: string; field: string; instant: boolean }[] {
  const sent = new Set([...ct.trans.values()].flatMap((m) => [...m.keys()]).filter((k) => k.startsWith("?")).map((k) => k.slice(1)));
  return [...ct.messages].filter(([m]) => sent.has(m)).flatMap(([m, { fields }]) => fields.flatMap(({ name: f, type: t }) => (t.k === "time" || ((t.k === "date" || t.k === "timeline") && t.win && (back || t.win.lo >= 0)) ? [{ msg: m, field: `${m}.${f}`, instant: t.k === "time" }] : [])));
}

/** J13 (docs/design/f9-redelivery-proof.md): the ports whose broker sends a message again without end, though the runtime rejects it each time, once a value
 *  that it carries has passed its window. A date or a value of a timeline whose window reaches back is left out: its author chose how old a message may be. Not with
 *  `log`: there such a message has its `Ack` as the only end (`type.log_window`), and one that is too old before the component has it is a gap. */
export function windowWarnings(service: RService): { text: string; code: WarningCode; values: Record<string, unknown> }[] {
  return service.ports.flatMap(({ name, contract: ct }) => {
    const b = service.broker && Object.hasOwn(service.broker, name) ? service.broker[name] : undefined;
    if (b?.log) return [];
    if (!b?.redeliver || b.deadLetter !== undefined) return [];
    const all = passing(ct, false);
    if (!all.length) return [];
    // (no window of an instant reaches back, so where there is one only `dead_letter` ends the message)
    const back = all.every((x) => !x.instant) ? `, or give ${all.length > 1 ? "each of them" : "it"} a window that reaches back as far as the broker keeps a message` : "";
    return [{ code: "warning.window_redelivered" as const, values: { port: name, fields: all.map((x) => x.field) },
      text: `port '${name}': a message that comes again keeps its value of ${all.map((x) => `'${x.field}'`).join(", ")}. Once that has passed its window each delivery is rejected, without end, and the later messages of its key wait (faults { dead_letter N on ${name} }${back})` }];
  });
}

/** `log on p`: the ports where the `Ack` of a message with a window can come in a later step, one that reaches back too: also that ends while the component works. A reader of a log of somebody else may have sent the message again by then. Each delivery is rejected once the value has passed its window, and
 *  the `Ack` ends the message only if that reader counts no delivery that was rejected (docs/spec.md, "Logs"). VIZ's own log has nothing to send while the component has the message (`next` in docs/design/log-proof.md, 1.4). */
export function lateAckWarnings(service: RService, impl: ComponentImpl): { text: string; code: WarningCode; values: Record<string, unknown> }[] {
  return service.ports.flatMap(({ name, contract: ct }) => {
    if (!service.broker || !Object.hasOwn(service.broker, name) || !service.broker[name].log) return [];
    const all = passing(ct, true), fields = all.map((x) => x.field);
    if (!all.length || !acksLater(impl, name, all.map((x) => x.msg))) return [];
    return [{ code: "warning.window_ack_later" as const, values: { port: name, fields },
      text: `port '${name}': the Ack of a message with ${fields.map((x) => `'${x}'`).join(", ")} can come in a later step than the one that took the message. The reader of a log of somebody else can have sent the message again by then, and each delivery is rejected once that value has passed its window. If the reader takes the Ack for one to an earlier delivery, it settles it as lost, and the key stops for ever. Let such a reader count no delivery that was rejected, or let the component send the Ack in the step that takes the message. VIZ's own log does not send a message again while the component has it` }];
  });
}

/** L0-F15 (docs/design/durable-l0.md): the ports on which this service and its peer can come to wait for each other for ever, once a timeout of the contract
 *  parted them. Only where the runtime holds back a message of its peer: on a queue kept in order, with no `dup` budget; and not on the port of a broker,
 *  which a timeout does not part from its component. */
export function loopWarnings(service: RService, meter?: { work: number }): { text: string; code: WarningCode; values: Record<string, unknown> }[] {
  const has = (kind: "loss" | "dup" | "reorder", port: string) => service.faults.list.some((f) => f.kind === kind && f.n !== 0 && f.ports.includes(port));
  // (one search for a contract, on however many ports)
  const ports = service.ports.filter(({ name, contract: ct }) => !(ct.orderNone || has("reorder", name) || has("dup", name) || (service.broker && Object.hasOwn(service.broker, name)))).map((p) => ({ ...p, id: `${p.contract.name}|${has("loss", p.name)}` }));
  const ids = [...new Set(ports.map((p) => p.id))], found = twoLoopsOf(ids.map((id) => { const p = ports.find((x) => x.id === id)!; return { ct: p.contract, loss: has("loss", p.name) }; }), meter);
  return ports.flatMap(({ name, contract: ct, id }) => {
    const x = found[ids.indexOf(id)];
    if (!x) return [];
    const [provides, requires] = x.loops, states = x.ends?.states.map((s) => `'${s}'`) ?? [];
    // (each only where it is so, and the one that holds after any number of timeouts where it can be given: durable-l0.md, "What the author can do")
    const advice = x.ends ? `give the end that ${x.ends.at} it a contract timeout in ${states.length > 1 ? `each of the states ${states.join(", ")}` : `the state ${states[0]}`}, where it can wait and has none`
      : x.even ? `give every loop of the contract, a conversation that ends and opens again among them, the same proportion of messages each way: no such wait then comes after one timeout, for a contract of at most ${EVEN} states`
        : "do without the timeouts of the contract, for it is one of them that parts the two";
    return [{ code: "warning.two_loops" as const, values: { port: name, contract: ct.name, timeout: x.timeout, at: x.at, provides, requires, add_timeouts: x.ends },
      text: `port '${name}': two VIZ services on contract '${ct.name}' can come to wait for each other for ever, each proved. After '${x.timeout}' at the end that ${x.at} the port, the one that provides it can go on in the loop '${provides.join(", ")}', and the one that requires it in '${requires.join(", ")}': each sends more than the other takes, until each holds back the other's next message. To prevent it, ${advice}` }];
  });
}

function search(service: RService, impl: ComponentImpl, opts: CheckOptions): CheckResult {
  // a program with keys, `per`, `max`, `dedup`, `new`, `for each` or `first` is checked by search over the step
  // function; every other program by this checker, unchanged
  if (newForms(service, impl.declaration())) return exploreKeyed(service, impl, opts);
  const maxStates = opts.maxStates ?? DEFAULT_MAX_STATES;
  const t0 = Date.now();
  /** the elapsed time, only when asked for: it is the one part of a result that depends on the machine */
  const ms = (): { ms?: number } => (opts.timing ? { ms: Date.now() - t0 } : {});
  const ports = service.ports;

  const showMsg = (port: RPort, m: Msg) => {
    const f = port.contract.messages.get(m.m)!.fields;
    return f.length ? `${m.m}(${f.map((x, i) => `${x.name}=${JSON.stringify(m.a[i])}`).join(", ")})` : m.m;
  };
  // env-send direction (contract view): client of a provided port sends "?", server of a required port sends "!"
  const envSendDir = (p: RPort): Dir => (p.provided ? "?" : "!");
  const envRecvDir = (p: RPort): Dir => (p.provided ? "!" : "?");
  const compRecvDir = envSendDir;
  const compSendDir = envRecvDir;
  const envName = (p: RPort) => (p.provided ? `client of '${p.name}'` : `provider of '${p.name}'`);

  // ---- properties & goals
  const matches = (e: EventRef, port: string, dir: Dir, msg: string) => e.port === port && e.dir === dir && e.msg === msg;
  const hit = (set: EventSet, port: string, dir: Dir, msg: string) => set.find((e) => matches(e, port, dir, msg));
  /** the scoped, per-occurrence ('each') and obligation forms keep an array monitor; the other forms keep a number,
   *  so a service that only uses those forms has no extra monitor state */
  const hasArrayMonitor = (pr: RService["properties"][number]) => {
    const p = pr.p;
    return p.k === "respond" || (p.k === "precedes" && !!p.each) || ((p.k === "never" || p.k === "at_most") && !!p.scope);
  };
  /** names bound by the trigger set, in a fixed order */
  const bindNames = service.properties.map((pr) => {
    const p = pr.p;
    if (p.k !== "respond" && !(p.k === "precedes" && p.each)) return [] as string[];
    return (p.a[0].binds ?? []).filter((b): b is string => b !== null);
  });
  /** the type of the field that a name binds in an event */
  const bindType = (e: EventRef, name: string): RType =>
    service.portByName.get(e.port)!.contract.messages.get(e.msg)!.fields[e.binds!.indexOf(name)].type;
  const monitorLayout: MonitorLayout[] = service.properties.map((pr, i) => {
    const p = pr.p;
    if (!hasArrayMonitor(pr)) return { kind: "number" };
    if (p.k === "never" || p.k === "at_most") return { kind: "array", types: [null, null] };
    const a0 = (p as { a: EventSet }).a[0];
    return { kind: "array", types: [null, ...bindNames[i].map((n) => bindType(a0, n))] };
  });
  /** the value classes, and the codec that writes states with their values in canonical form */
  const variables = impl.variables();
  const domains = new Domains(service, impl.declaration(), monitorLayout.map((l) => (l.kind === "array" ? l.types : [])));
  const codec = new Codec(service, variables, monitorLayout, service.goals.length, domains);
  const valuesOf = (e: EventRef, args: Value[]) => {
    const m = new Map<string, Value>();
    (e.binds ?? []).forEach((b, i) => { if (b !== null) m.set(b, args[i]); });
    return m;
  };
  /** Applies one component event; returns [property violated, detail] if any. */
  const observe = (s: GState, port: string, dir: Dir, msg: string, args: Value[]): [string, string] | null => {
    let violated: [string, string] | null = null;
    const viol = (name: string, why = "") => { violated ??= [name, why]; };
    service.properties.forEach((pr, i) => {
      const p = pr.p;
      if (!hasArrayMonitor(pr)) {
        if (p.k === "never") { if (hit(p.e, port, dir, msg)) viol(pr.name); }
        else if (p.k === "at_most") {
          if (hit(p.e, port, dir, msg)) { (s.mon[i] as number)++; if ((s.mon[i] as number) > p.n) viol(pr.name); }
        } else if (p.k === "precedes") {
          if (hit(p.b, port, dir, msg) && s.mon[i] === 0) viol(pr.name);
          if (hit(p.a, port, dir, msg)) s.mon[i] = 1;
        } else if (p.k === "after_never") {
          if (hit(p.b, port, dir, msg) && s.mon[i] === 1) viol(pr.name);
          if (hit(p.a, port, dir, msg)) s.mon[i] = 1;
        }
        return;
      }
      const m = s.mon[i] as Value[];
      if (p.k === "never" || p.k === "at_most") {
        // m = [open, count]; the scope moves first, then the body is judged
        const sc = p.scope!;
        if (sc.k === "per") { if (hit(sc.s, port, dir, msg)) m[1] = 0; }
        else if (sc.k === "after_until") {
          if (hit(sc.s, port, dir, msg)) { m[0] = 1; m[1] = 0; }
          if (hit(sc.t, port, dir, msg)) m[0] = 0;
        }
        if (m[0] === 1 && hit(p.e, port, dir, msg)) {
          if (p.k === "never") viol(pr.name);
          else { m[1] = (m[1] as number) + 1; if ((m[1] as number) > p.n) viol(pr.name); }
        }
        return;
      }
      if (p.k === "precedes" || p.k === "respond") {
        // m = [open, values bound by the last trigger…]
        const names = bindNames[i];
        const b = hit(p.b, port, dir, msg);
        if (b) {
          if (m[0] === 1) {
            const got = valuesOf(b, args);
            for (const [n, v] of got) {
              const want = m[1 + names.indexOf(n)];
              if (v !== want) viol(pr.name, `the field bound to '${n}' was ${JSON.stringify(v)}, and the event that bound it carried ${JSON.stringify(want)}`);
            }
            m[0] = 0;
          } else if (p.k === "precedes") viol(pr.name, `there was no ${p.a.map(evName).join(" nor ")} since the previous ${msg}`);
        }
        const a = hit(p.a, port, dir, msg);
        if (a) {
          const got = valuesOf(a, args);
          m[0] = 1;
          names.forEach((n, j) => { m[1 + j] = got.get(n) ?? null; });
        }
      }
    });
    service.goals.forEach((g, i) => {
      if (s.goal[i] < g.seq.length && matches(g.seq[s.goal[i]], port, dir, msg)) s.goal[i]++;
    });
    return violated;
  };
  const evName = (e: EventRef) => `${e.port}${e.dir}${e.msg}${e.binds ? `(${e.binds.map((b) => b ?? "_").join(", ")})` : ""}`;
  const setName = (set: EventSet) => set.map(evName).join(" or ");
  const describeProp = (name: string) => {
    const p = service.properties.find((x) => x.name === name)!.p;
    const scope = (p.k === "never" || p.k === "at_most") && p.scope
      ? (p.scope.k === "per" ? `per ${setName(p.scope.s)}: ` : p.scope.k === "after_until" ? `after ${setName(p.scope.s)} until ${setName(p.scope.t)}: ` : `after ${setName(p.scope.s)} for ${p.scope.d}ms: `)
      : "";
    switch (p.k) {
      case "never": return `${scope}never ${setName(p.e)}`;
      case "at_most": return `${scope}at_most ${p.n} ${setName(p.e)}`;
      case "precedes": return `${setName(p.a)} precedes ${p.each ? "each " : ""}${setName(p.b)}`;
      case "after_never": return `after ${setName(p.a)} never ${setName(p.b)}`;
      case "respond": return `after ${setName(p.a)} respond ${setName(p.b)}`;
    }
  };
  const propMsg = (v: [string, string]) => `property '${v[0]}' (${describeProp(v[0])}) was violated${v[1] ? `: ${v[1]}` : ""}`;

  // ---- the successors of a state, in a fixed order; or the violation found while computing them
  /** `enough` (the search past its budget) cuts each message of the environment to its first argument list: the
   *  successors are no longer kept, and one per message is enough to tell an obligation or a deadlock */
  /** D6 (PO9): the first cut of the search, and the cut met while expanding the current state */
  let firstCut: string | null = null;
  let cutHere: string | null = null;
  const expand = (s: GState, wantInfo: boolean, sink: Sink, fresh: Fresh, enough: () => boolean = () => false): Failure | null => {
    cutHere = null;
    /** successors that are not faults; of those, the ones that are not a new message from a client */
    let free = 0, quiet = 0;
    /** the values present in the state, per renamed class: the environment may send these or fresh ones */
    let present: Value[][] | null = null;
    const emit: Sink = (state, fault, client, info) => {
      if (!fault) { free++; if (!client) quiet++; }
      sink(state, fault, client, info);
    };
    for (let i = 0; i < ports.length; i++) {
      const p = ports[i];
      const tmap = p.contract.trans.get(s.ev[i])!;
      // A. environment sends
      if (used(s.ci[i]) < p.contract.queue) {
        for (const [dm, to] of tmap) {
          if (dm[0] !== envSendDir(p)) continue;
          const mname = dm.slice(1);
          present ??= codec.present(s);
          domains.forEachChoice(domains.fieldSlots[i].get(mname)!, present, fresh, (args) => {
            const n = cloneState(s);
            const m: Msg = { m: mname, a: args };
            n.ci[i].push(m);
            n.ev[i] = to;
            if (p.provided) n.last[i] = m;
            emit(n, false, p.provided, wantInfo ? { action: `${envName(p)} sends ${showMsg(p, m)}`, act: { type: "env_send", port: p.name, msg: mname, values: [...args] } } : undefined);
            return !enough();
          });
        }
      }
      // B. environment receives
      if (s.co[i].length) {
        const n = cloneState(s);
        const m = n.co[i].shift()!;
        if (m.d && !p.provided && p.contract.idempotent.has(m.m)) {
          // the provider promised to process each message once: the network copy is discarded, no transition
          emit(n, false, false, wantInfo ? { action: `${envName(p)} discards the copy of ${showMsg(p, m)} (${m.m} is idempotent)`, act: { type: "env_receive", port: p.name } } : undefined);
        } else {
          const to = p.contract.trans.get(n.ev[i])!.get(envRecvDir(p) + m.m);
          if (to) n.ev[i] = to;
          emit(n, false, false, wantInfo ? { action: `${envName(p)} receives ${showMsg(p, m)}${to ? "" : " (outside its protocol; ignored)"}`, act: { type: "env_receive", port: p.name } } : undefined);
        }
      }
      // C. delivery to the component
      if (s.ci[i].length && s.ci[i][0].d && !p.provided) {
        // the component's runtime discards the network copy of a provider message (a 'requires' port);
        // on 'provides' ports a copy and a client resend are the same message and still arrive
        const n = cloneState(s);
        const m = n.ci[i].shift()!;
        emit(n, false, false, wantInfo ? { action: `runtime discards the copy of ${p.name}?${showMsg(p, m)}`, act: { type: "deliver", port: p.name } } : undefined);
      } else if (s.ci[i].length) {
        const base = cloneState(s);
        const m = base.ci[i].shift()!;
        const to = p.contract.trans.get(base.mv[i])!.get(compRecvDir(p) + m.m);
        if (!to) {
          emit(base, false, false, wantInfo ? { action: `runtime rejects ${p.name}?${showMsg(p, m)}: outside the protocol in state '${base.mv[i]}' (explicit error to the sender)`, act: { type: "deliver", port: p.name } } : undefined);
        } else {
          base.mv[i] = to;
          const action = wantInfo ? `delivers ${p.name}?${showMsg(p, m)} to the component` : "";
          const act: Action = { type: "deliver", port: p.name };
          const ev0 = `${p.name}?${m.m}`;
          const vprop = observe(base, p.name, "?", m.m, m.a);
          if (vprop) return { kind: "property", detail: propMsg(vprop), property: vprop[0], last: { state: base, info: { action, act, events: [ev0] } } };
          if (!impl.hasHandler(p.name, m.m)) {
            return {
              kind: "missing_handler",
              detail: `the component received ${p.name}?${m.m}, which the protocol allows in state '${s.mv[i]}', and has no handler for it`,
              last: { state: base, info: { action, act, events: [ev0] } },
            };
          }
          // fork over external predicate results
          const stack: boolean[][] = [[]];
          while (stack.length) {
            const choices = stack.pop()!;
            let idx = 0;
            const rec: { call: string; result: boolean }[] = [];
            let out: { vars: Vars; sends: Send[] } | null = null;
            let rerr: Error | null = null;
            try {
              out = impl.run(base.v, p.name, m.m, m.a, (name, args) => {
                if (idx < choices.length) {
                  const r = choices[idx++];
                  if (wantInfo) rec.push({ call: `${name}(${args.map((a) => JSON.stringify(a)).join(", ")})`, result: r });
                  return r;
                }
                throw new NeedChoice();
              });
            } catch (e) {
              if (e instanceof NeedChoice) {
                if (choices.length >= MAX_EXTERNAL_CALLS) {
                  // D6 (PO9): the run that needs a 13th result is cut: it counts as a successor (an enabled action of
                  // the component), and no other run of this delivery at this state is listed
                  free++; quiet++;
                  cutHere ??= `delivers ${p.name}?${showMsg(p, m)} to the component: the handler needs a result beyond the ${MAX_EXTERNAL_CALLS}th of the run`;
                  break;
                }
                stack.push([...choices, true], [...choices, false]); continue;
              } else rerr = e as Error;
            }
            const n = cloneState(base);
            const info: Info = { action, act, events: [ev0], externals: rec };
            if (rerr || !out) {
              const where = rerr instanceof RuntimeErr && rerr.where ? ` (${rerr.where})` : "";
              return { kind: "runtime_error", detail: `runtime error in handler ${p.name}?${m.m}${where}: ${rerr?.message}`, last: { state: n, info }, ...(rerr instanceof RuntimeErr ? { coded: codedOf(rerr) } : {}) };
            }
            n.v = out.vars;
            for (const snd of out.sends) {
              const j = ports.findIndex((x) => x.name === snd.port);
              const pj = ports[j];
              const sm: Msg = { m: snd.msg, a: snd.args };
              info.events!.push(`${snd.port}!${snd.msg}`);
              const tj = pj.contract.trans.get(n.mv[j])!.get(compSendDir(pj) + snd.msg);
              if (!tj) {
                const allowed = [...pj.contract.trans.get(n.mv[j])!.keys()].filter((k) => k[0] === compSendDir(pj)).map((k) => k.slice(1));
                return {
                  kind: "send_outside_protocol",
                  detail: `the component sent ${snd.port}!${showMsg(pj, sm)} with the protocol of '${snd.port}' in state '${n.mv[j]}', where ${allowed.length ? `it can only send ${allowed.join(", ")}` : "it cannot send anything"}`,
                  last: { state: n, info },
                };
              }
              n.mv[j] = tj;
              if (used(n.co[j]) >= pj.contract.queue) {
                return { kind: "queue_full", detail: `the component sent ${snd.port}!${snd.msg} with the outgoing queue of '${snd.port}' full (queue ${pj.contract.queue})`, last: { state: n, info } };
              }
              n.co[j].push(sm);
              const vp = observe(n, snd.port, "!", snd.msg, snd.args);
              if (vp) return { kind: "property", detail: propMsg(vp), property: vp[0], last: { state: n, info } };
            }
            emit(n, false, false, wantInfo ? info : undefined);
          }
        }
      }
      // D. faults
      if (s.loss > 0 && p.provided) {
        for (const [chan, label] of [["ci", "to the component"], ["co", "from the component"]] as const) {
          s[chan][i].forEach((m, k) => {
            const n = cloneState(s);
            n[chan][i].splice(k, 1);
            n.loss--;
            emit(n, true, false, wantInfo ? { action: `FAULT: the network loses ${showMsg(p, m)} (${label} on '${p.name}')`, act: { type: "lose", port: p.name, queue: chan === "ci" ? "to_component" : "from_component", index: k } } : undefined);
          });
        }
      }
      if (s.dup > 0) {
        for (const [chan, label] of [["ci", "to the component"], ["co", "from the component"]] as const) {
          s[chan][i].forEach((m, k) => {
            if (m.d) return;
            const n = cloneState(s);
            n[chan][i].push({ m: m.m, a: [...m.a], d: 1 });
            n.dup--;
            emit(n, true, false, wantInfo ? { action: `FAULT: the network duplicates ${showMsg(p, m)} (${label} on '${p.name}')`, act: { type: "dup", port: p.name, queue: chan === "ci" ? "to_component" : "from_component", index: k } } : undefined);
          });
        }
        const lm = s.last[i];
        if (p.provided && lm) {
          const n = cloneState(s);
          n.ci[i].push({ m: lm.m, a: [...lm.a], d: 1 });
          n.dup--;
          emit(n, true, false, wantInfo ? { action: `FAULT: the client of '${p.name}' resends ${showMsg(p, lm)}`, act: { type: "resend", port: p.name } } : undefined);
        }
      }
    }

    // obligation: with every client quiet (no new message on a provided port), nothing else can happen
    // and an 'after A respond B' is still open
    if (quiet === 0) {
      const open = service.properties.findIndex((pr, i) => pr.p.k === "respond" && (s.mon[i] as Value[])[0] === 1);
      if (open >= 0) {
        const pr = service.properties[open];
        const pb = pr.p as Extract<typeof pr.p, { k: "respond" }>;
        return {
          kind: "obligation",
          detail: `property '${pr.name}' (${describeProp(pr.name)}) is still owed: with all clients quiet, nothing else can happen and the component has not done ${setName(pb.b)}`,
          property: pr.name,
          last: null,
        };
      }
    }

    // deadlock: nothing (other than faults) can happen and the component owes a message on a provided port
    if (free === 0) {
      for (let i = 0; i < ports.length; i++) {
        const p = ports[i];
        if (!p.provided) continue;
        const outs = [...p.contract.trans.get(s.mv[i])!.keys()];
        if (outs.length && outs.every((k) => k[0] === "!")) {
          return {
            kind: "deadlock",
            detail: `nothing else can happen and the component still owes a response on '${p.name}' (state '${s.mv[i]}' only allows sending ${outs.map((k) => k.slice(1)).join(" or ")})`,
            last: null,
          };
        }
      }
    }
    return null;
  };

  // ---- initial state
  let initVars: Vars;
  try { initVars = impl.init(); } catch (e) {
    return { result: "violation", kind: "runtime_error", detail: `error creating the initial state: ${(e as Error).message}`, steps: [], states: 0, ...ms() };
  }
  const init: GState = {
    v: initVars,
    mv: ports.map((p) => p.contract.initial),
    ev: ports.map((p) => p.contract.initial),
    ci: ports.map(() => []),
    co: ports.map(() => []),
    last: ports.map(() => null),
    loss: service.faults.loss,
    dup: service.faults.dup,
    mon: service.properties.map((pr, i) => {
      if (!hasArrayMonitor(pr)) return 0;
      const p = pr.p;
      if (p.k === "never" || p.k === "at_most") return [p.scope!.k === "per" ? 1 : 0, 0];
      return [0, ...bindNames[i].map(() => null)];
    }),
    goal: service.goals.map(() => 0),
  };

  // ---- the search: breadth-first; states are numbered in the order they are found
  const store = new StateStore();
  const scratch = new Writer();
  codec.encode(init, scratch);
  store.add(scratch.buf, 0, scratch.pos, -1, 0);
  const decode = (id: number) => { const [buf, from] = store.view(id); return codec.decode(buf, from); };
  let transitions = 0;
  const goalReached = service.goals.map(() => false);

  /** every step lists the variables in declaration order */
  const inDeclarationOrder = (v: Vars): Vars => {
    const o: Vars = {};
    for (const x of variables) if (Object.prototype.hasOwnProperty.call(v, x.name)) o[x.name] = v[x.name];
    // an own key '__proto__' (only from a host's own component: the language refuses the name) is defined as data,
    // as in keyed.ts; an assignment would set the prototype and drop the variable from the trace
    for (const k of Object.keys(v)) {
      if (Object.prototype.hasOwnProperty.call(o, k)) continue;
      if (k === "__proto__") Object.defineProperty(o, k, { value: v[k], writable: true, enumerable: true, configurable: true });
      else o[k] = v[k];
    }
    return o;
  };
  const render = (s: GState, n: number, info: Info): Step => {
    const step: Step = {
      step: n,
      action: info.action,
      ...(info.act ? { act: info.act } : {}),
      variables: inDeclarationOrder(s.v),
      protocol: Object.fromEntries(ports.map((p, i) => [p.name, s.mv[i]])),
    };
    if (info.events?.length) step.events = info.events;
    if (info.externals?.length) step.externals = info.externals;
    const tr: Record<string, string[]> = {};
    ports.forEach((p, i) => {
      if (s.ci[i].length) tr[`to the component on '${p.name}'`] = s.ci[i].map((m) => showMsg(p, m));
      if (s.co[i].length) tr[`from the component on '${p.name}'`] = s.co[i].map((m) => showMsg(p, m));
    });
    if (Object.keys(tr).length) step.in_flight = tr;
    return step;
  };
  /** The trace to state `id`: from the initial state, replay the successor that led to each state of the chain.
   *  The search keeps states with their values renamed; the replay keeps the values the trace really carries, and
   *  gives each new opaque value a name not used before in the trace. Every replayed state must encode to the
   *  stored one. */
  const replay = (id: number): { state: GState; steps: Step[]; fresh: TraceFresh } => {
    const chain: number[] = [];
    for (let k = id; k >= 0; k = store.parent[k]) chain.push(k);
    chain.reverse();
    let cur = cloneState(init);
    const fresh = new TraceFresh();
    fresh.saw(codec.present(cur));
    const steps: Step[] = [render(cur, 0, { action: "initial state" })];
    const w = new Writer();
    for (let j = 1; j < chain.length; j++) {
      const want = store.how[chain[j]];
      const pick: { state?: GState; info?: Info } = {};
      let k = 0;
      const f = expand(cur, true, (state, _fault, _client, info) => { if (k++ === want) { pick.state = state; pick.info = info; } }, fresh);
      if (f || !pick.state) throw new Error(`internal error: the counterexample cannot be replayed at step ${j}`);
      w.pos = 0;
      codec.encode(pick.state, w);
      const [buf, from, to] = store.view(chain[j]);
      if (to - from !== w.pos || buf.subarray(from, to).some((b, x) => b !== w.buf[x])) {
        throw new Error(`internal error: the replayed state at step ${j} differs from the state found by the search`);
      }
      cur = pick.state;
      fresh.saw(codec.present(cur));
      steps.push(render(cur, j, pick.info!));
    }
    return { state: cur, steps, fresh };
  };
  /** A violation found while expanding state `id`: replay the trace to it, then expand it again to rebuild the
   *  violating step with its text. The environment's sends never show a violation, so that expansion lists one
   *  argument list per message. */
  const violation = (id: number, f: Failure, states: number): CheckResult => {
    const { state, steps, fresh } = replay(id);
    const g = expand(state, true, () => {}, fresh, () => true);
    if (!g || g.kind !== f.kind || g.property !== f.property) throw new Error("internal error: the replay does not reproduce the violation");
    if (g.last) steps.push(render(g.last.state, steps.length, g.last.info));
    return { result: "violation", kind: g.kind, detail: g.detail, property: g.property, steps, states, ...ms(), ...errorCode(g.coded) };
  };

  /** When the budget is exhausted, say which variables keep growing. The search is breadth-first, so a value that grows
   *  with depth has a larger maximum among the last states found than among the first ones. */
  const growth = () => {
    const total = store.count;
    const k = Math.min(5_000, Math.floor(total / 2));
    if (k < 10) return "";
    const names = variables.map((x) => x.name).sort();
    const stats = (from: number, to: number) => {
      const m = new Map<string, { d: Set<string>; max: number }>();
      for (let id = from; id < to; id++) {
        const v = decode(id).v;
        for (const name of names) {
          const val = v[name];
          if (!m.has(name)) m.set(name, { d: new Set(), max: -Infinity });
          const e = m.get(name)!;
          e.d.add(JSON.stringify(val ?? null));
          if (typeof val === "number") e.max = Math.max(e.max, val);
        }
      }
      return m;
    };
    const early = stats(0, k), late = stats(total - k, total);
    const top = [...late].map(([name, e]) => [name, e.d.size] as const).sort((a, b) => b[1] - a[1]).slice(0, 3);
    if (!top.length) return "";
    const grows = [...late]
      .filter(([name, e]) => Number.isFinite(e.max) && e.max > (early.get(name)?.max ?? Infinity))
      .map(([n, e]) => `${n} (from at most ${early.get(n)!.max} in the first states to at most ${e.max} in the last ones)`);
    return `; among the last ${k} states found, the variables with the most distinct values are ${top.map(([x, c]) => `${x} (${c})`).join(", ")}` +
      (grows.length ? `. Grows at every level of the search: ${grows.join(", ")}; a value without a bound makes the state space infinite` : "");
  };
  /** The int fields whose every value the environment sends, because the component orders them or computes with them. */
  const listed = () => (domains.listedInFull.length
    ? `. The environment sends every value of these int fields, because the component compares them with < <= > >= or computes with + and -: ${domains.listedInFull.join(", ")}`
    : "");
  const report = () => {
    if (!opts.stats) return;
    opts.stats.states = store.count;
    opts.stats.storeBytes = store.bytes();
    opts.stats.payloadBytes = store.payload;
  };

  /** Each successor goes into the store as soon as it is found. Once the store holds more states than the budget,
   *  even in the middle of the successors of one state (a message with wide int fields can have millions), the
   *  search keeps no more states: it finishes that state, to report a violation it shows, without listing the rest
   *  of each environment message's arguments, and ends. A violation reports the states found before the state
   *  that shows it, so the result does not depend on where in that state the budget ran out. */
  let id = -1, k = 0, over = false;
  const add: Sink = (state) => {
    if (over) return;
    scratch.pos = 0;
    codec.encode(state, scratch);
    transitions++;
    store.add(scratch.buf, 0, scratch.pos, id, k++);
    if (store.count > maxStates) over = true;
  };
  const enough = () => over;
  let qi = 0;
  while (qi < store.count) {
    id = qi++;
    k = 0;
    const s = decode(id);
    service.goals.forEach((g, i) => { if (s.goal[i] >= g.seq.length) goalReached[i] = true; });
    const before = store.count;
    const f = expand(s, false, add, searchFresh, enough);
    firstCut ??= cutHere;
    if (f) { report(); return violation(id, f, before); }
    if (over) {
      report();
      return {
        result: "inconclusive",
        reason: `state budget of ${maxStates} states exhausted before the search ended; this is a resource limit, not a verdict: ` +
          `raise it with --max-states <N> (command line) or the maxStates option (API)${growth()}${listed()}`,
        states: store.count,
        max_states: maxStates, code: "limit.state_budget" as const,
        ...ms(),
      };
    }
  }
  report();

  // D6 (PO9): past a cut, neither a proof nor an unreachable goal is claimed
  if (firstCut) return cutResult(firstCut, store.count, maxStates, ms());
  const missing = service.goals.filter((_, i) => !goalReached[i]);
  if (missing.length) {
    const g = missing[0];
    return {
      result: "violation",
      kind: "unreachable_goal",
      detail: `no trace reaches the goal '${g.name}' (reach ${g.seq.map((e) => `${e.port}${e.dir}${e.msg}`).join(", ")})`,
      steps: [],
      states: store.count,
      ...ms(),
    };
  }
  return {
    result: "proved",
    states: store.count,
    transitions: transitions,
    ...ms(),
    properties: service.properties.map((p) => `${p.name}: ${describeProp(p.name)}`),
    goals: service.goals.map((g) => g.name),
  };
}
