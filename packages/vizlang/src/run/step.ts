// The step function: the executable semantics of docs/spec.md "Semantics". One case per rule there: an action applied
// to a state gives the next state and the events it produced, or a violation. Every nondeterministic choice is part
// of the action (the message and its values, the queue index of a fault, the conversation's key, the `for each`
// monitors' choices) or of the external results passed with it, so a run is fully determined by its list of actions.
//
// The reference explorer of the differential test (test/differential/reference.ts) is breadth-first search over this
// function, `viz run` drives it from a trace, and the runtime runs each delivery through it. The checker
// (src/check/explore.ts) stays separate and optimized for the 0.x language; the differential test keeps the two in
// agreement. Programs that use the 0.1 forms (keys, `per`, `max`, `dedup`, `new`, `for each`, `first`) are checked by
// search over this function, with values renamed (src/check/keyed.ts).
//
// States are plain JSON data, so a caller can clone, compare and print them.
import { codedOf, errorCode, type RuntimeCode } from "../codes/index.js";
import { Dir, EvDir, EventRef, EventSet, Property, Term, amountsOf, eventText, propEvents } from "../lang/ast.js";
import { BrokerFreedoms, MapValue, RFault, RPort, RReadDef, RService, RType, Value, isFinal, isRR, isTimed, readFields, typeName } from "../lang/typecheck.js";
import { Asked, ComponentImpl, HandlerClock, Int, NeedChoice, RuntimeErr, Send, TimeRef, TimerOp, Vars, iadd, imul, isub, isOwnComponent } from "../check/impl.js";
import { Clocks, type RunStart, format, unitStart } from "../lang/dates.js";
import { compare, gaps, orderedIn, shownValue } from "../lang/ordered.js";

/** A message in flight. `d` marks a copy made by a fault (rules 7 and 8). `id` identifies a message from the client
 *  of a `dedup` port: a copy keeps it. `g`, on a port with `dead_letter`, while an Ack of the broker's message is on its way:
 *  on a Nack, that the broker gives up if it takes this before that Ack; on the message it keeps (`rd`), that the component
 *  took a copy of it after that Ack. */
export interface Msg {
  m: string; a: Value[]; d?: 1; id?: number; g?: 1;
  /** On an `Ack` to a message that the broker keeps, sent in a later step than one that took a delivery of it: the time of
   *  the delivery may end before the broker takes it (f9-redelivery-proof.md, rule 9). Never beside `g`. On the message that the broker
   *  keeps (`rd`): the time of such an `Ack` ended, and the broker may still take it (rule 10); with `g` there, it does not any more
   *  (rule 11) */
  l?: 1;
}

/** A conversation of a keyed port (docs/design/0.1-language.md, F1): the protocol run of one key. `k` is the key
 *  (null for `key exchange`, whose key is hidden). `o` is 1 while the component takes part in it (from the first
 *  message it receives or sends there until its side reaches a final state): those are the conversations that `max`
 *  counts. Each side forgets the conversation when its own protocol state is final, and starts again from the
 *  initial state; the entry goes once the component is out of it and nothing is in flight. */
export interface Conv {
  k: Value; o: 0 | 1; mv: string; ev: string; ci: Msg[]; co: Msg[]; last: Msg | null;
  /** the instant the component's side entered `mv`, while `mv` has a timeout toward the component (F5) */
  te?: number | null;
  /** F9, on a port with a broker's freedom: the last message delivered to the component, until the broker takes the
   *  component's Ack; `d` marks that the component has sent it (kept so only while the broker may miss the Ack) */
  rd?: Msg;
  /** F9, with `dead_letter`: the deliveries of the message `rd`, at most N; there is none without `rd` */
  nk?: number;
  /** F9'-1 (c): the broker gave up on the message while the component is still in the conversation: it sends nothing more there,
   *  and the component's next Ack or Nack ends the mark. The key is absent otherwise. */
  gu?: 1;
}

/** A record of a `dedup` port: the replies (`r`) the handler sent for the message `id` of conversation `k` of port
 *  `p`, and on a port with a broker the `Ack` of a later step after them (rule 12). It is kept while a copy of that message can still arrive. */
export interface Ded { p: number; k: Value; id: number; r: Msg[] }

/** The state of docs/spec.md "The state". Arrays indexed by port follow the service's port order. */
export interface State {
  /** the component's variables */
  v: Vars;
  /** the component's protocol state of each port */
  mv: string[];
  /** the peer's protocol state of each port */
  ev: string[];
  /** each port's queue to the component */
  ci: Msg[][];
  /** each port's queue from the component */
  co: Msg[][];
  /** each provides port's last message from its client */
  last: (Msg | null)[];
  /** what is left of each fault budget of `service.faults.list`, in order (-1: `any`) */
  fb: number[];
  /** one monitor per property */
  mon: (number | Value[])[];
  /** one position per goal */
  goal: number[];
  /** the open conversations of each keyed port, in the order they opened (present only when a port is keyed); the
   *  arrays above keep their initial entries for those ports */
  cv?: Conv[][];
  /** the instance key of a `per` component */
  ik?: Value;
  /** the records of the `dedup` ports (present only when a port has `dedup`) */
  dd?: Ded[];
  /** item 9, RR-K: by port, the keys of the conversations that closed, on a port whose contract has `key fresh` (present
   *  only when there is one); a key leaves when its value is nowhere else in the state (item9-proof.md, 6.12) */
  uk?: Value[][];
  /** by port, the keys of the messages of a broker that the search forgot, while something else in the state has their names (present only
   *  when there is one): a new message with such a key is a return (f9-redelivery-proof.md, R6 and R7) */
  wk?: Value[][];
  /** by port, 1 when the search forgot whole a message whose late `Ack` may still come (present only when there is one, and then for good): a
   *  message that comes back may be that one (f9-redelivery-proof.md, R2) */
  wl?: (0 | 1)[];
  /** the opaque and ordered values forgotten with a used key or a memo entry, the ordered ones without their `~` (present
   *  only with `noteForgotten`, once there is one): no part of what the state is, so `canonical` leaves it out, and no new
   *  value takes a name in it */
  fg?: string[];
  /** the results of the pure externals (F7) seen so far (present only when an external is pure); an entry leaves when
   *  an opaque or ordered argument of it is nowhere else in the state */
  px?: Memo[];
  /** with time (F5): the step's instant, in ticks of the clock (see `SemanticsOptions.scale`); a checker's symbolic
   *  clock keeps it 0 */
  now?: number;
  /** with time: the deadline of each timer of the component, in declaration order, or null when it is not armed */
  tm?: (number | null)[];
  /** with time: the instants each timed property keeps, by property (empty for the others) */
  tc?: (number | null)[][];
  /** the date clocks (F5b), when the component reads one, in the order of `Semantics.dclocks`: `t`, the unit of
   *  each now(D) (-1 before the run starts, in the checker); `h`, the instant each unit ends (a handle; the end of the
   *  range in the last unit); `ta`, for each timer, the clock and the date it waits for, or null */
  dk?: { t: number[]; h: (number | null)[]; ta: ({ c: number; d: number } | null)[] };
  /** the timelines (F6b), in the order of `Semantics.lines`: `h`, each counter; `r`, the moves back left; in the
   *  checker, `z`, the integer zone of each (its counter stays 0, and values are handles of its clocks) */
  tl?: { h: number[]; r: number[]; z?: { m: (number | null)[]; ids: number[] }[] };
}

export type Queue = "to_component" | "from_component";

/** The actions of docs/spec.md "Actions", by rule number. On a keyed port, `key` names the conversation (a port with
 *  `key exchange` has one conversation at a time, and no key). `watch` holds the choices of the `for each` monitors
 *  in the step, in the order they are made (see `introduce`); a choice not listed is false. `order` holds the choices
 *  of the `for` loops whose body does not commute (F3): each the index, among the entries not visited yet in the
 *  collection's order, of the next one; a choice not listed is 0 (the collection's order). */
export type Action = (
  /** rule 1: the peer of `port` sends `msg` with `values`. `from`, in the search only: it has the key of a message that the search
   *  forgot (`State.wk`), so it may be that one coming back, or one that the broker does not send */
  | { type: "env_send"; port: string; msg: string; values: Value[]; from?: -1 }
  /** rule 2: the peer of `port` takes the first message of the queue from the component (message `index`, out of
   *  order: under `order none`, or with a `reorder` budget). `late_ack`, on a port with `redeliver` (f9-redelivery-proof.md, rules 10 and 11): the
   *  broker takes a late `Ack` after the time of its delivery ended ("taken"), or the first message of the queue before it ("passed": a `reorder`) */
  | { type: "env_receive"; port: string; index?: number; late_ack?: "taken" | "passed" }
  /** rules 3, 4 and 5: the first message of the queue to the component (or message `index`, as for env_receive) is
   *  discarded, rejected or received */
  | { type: "deliver"; port: string; index?: number }
  /** rule 6: the network loses message `index` of a queue of `port` */
  | { type: "lose"; port: string; queue: Queue; index: number }
  /** rule 7: the network duplicates message `index` of a queue of `port` */
  | { type: "dup"; port: string; queue: Queue; index: number }
  /** rule 8: the client of `port` resends its last message */
  | { type: "resend"; port: string; key?: Value; from?: number; msg?: string; values?: Value[]; more?: true; nk?: number; start?: true; marked?: true }
  /** item 9: the client of `port` reads `read` with `values`, the read's parameters and on a port with `from` the
   *  sender: the event `port@read(…)`, with the read's value, happens, and nothing else changes */
  | { type: "read"; port: string; read: string; values: Value[] }
  /** F9, `redeliver on p`: the broker delivers again the message whose Ack it has not taken; with `dead_letter N` and N
   *  deliveries behind it, it gives the message up instead (`p~DeadLetter`) */
  /** `from`, in the search only: the message comes from what the broker keeps without its key (`Semantics.kinds`), with the
   *  key `key` and the fields `values`; `more`: others like it are left; `marked`: its late `Ack` may still come */
  | { type: "redeliver"; port: string; key?: Value; from?: number; msg?: string; values?: Value[]; nk?: number; more?: true; marked?: true }
) & {
  key?: Value; watch?: boolean[]; order?: number[];
  /** with time, on a deliver of a message with instants: the offset of each after arrival, in ms (default: the
   *  start of its window); `late`: an instant, or a timeline value (F6b), is outside its window, and the runtime rejects the message */
  times?: number[]; late?: true;
  /** F6b, on a deliver of a message with timeline values: the offset of each from now(H), in its window (default: the
   *  start of the window) */
  lines?: number[];
}
  /** the counter of timeline `line` moves by `delta` (F6b): forward by any whole amount, or back within its budget */
  | { type: "move"; line: string; delta: number; port?: undefined; key?: undefined; watch?: boolean[]; order?: number[]; times?: undefined; late?: undefined; index?: undefined; lines?: undefined }
  /** time passes (F5) */
  | { type: "advance"; ms: number; port?: undefined; key?: undefined; watch?: boolean[]; order?: number[]; times?: undefined; late?: undefined; index?: undefined }
  /** the checker's start of a run with a date clock (F5b): now(D) is `unit`, the unit ends within its length */
  | { type: "begin"; unit: number; port?: undefined; key?: undefined; watch?: boolean[]; order?: number[]; times?: undefined; late?: undefined; index?: undefined }
  /** a unit of the clock of date type `date` ends (F5b): now(date) is the next one; urgent, before any other step at
   *  that instant, and after the units of the clocks before it that end at the same instant */
  | { type: "tick"; date: string; port?: undefined; key?: undefined; watch?: boolean[]; order?: number[]; times?: undefined; late?: undefined; index?: undefined }
  /** a timer fires; the timer of a map entry (F3) is named `m.t`, with the entry's `key` */
  | { type: "timer"; timer: string; port?: undefined; key?: Value; watch?: boolean[]; order?: number[]; times?: undefined; late?: undefined; index?: undefined }
  /** a contract timeout fires on `port`: the runtime delivers `msg` and closes the conversation */
  | { type: "timeout"; port: string; msg: string; key?: Value; watch?: boolean[]; order?: number[]; times?: undefined; late?: undefined; index?: undefined };

/** An event. `key`: the conversation's key, on a keyed port. `dir` "~": the runtime refused an opening (`Refused`). */
export interface Event { port: string; dir: EvDir; msg: string; values: Value[]; key?: Value }

/** What happened to a message, for the actions where that is not obvious from the events. refused: an opening beyond
 *  the port's `max`; replayed: a copy on a `dedup` port, answered with the recorded replies. */
export type Outcome = "received" | "discarded" | "rejected" | "ignored" | "refused" | "replayed";

/** An external call the handler made, with the result it got. */
/** A call of a handler to an external predicate. `memo`: a pure external (F7) answered from the state's memo, so the
 *  call takes no result from the trace and no choice. */
export interface Call { name: string; args: Value[]; result: boolean; memo?: true }
/** An entry of the memo of the pure externals (F7): the external, its arguments, its result */
export interface Memo { n: string; a: Value[]; r: boolean }

export type StepResult =
  | { k: "ok"; state: State; events: Event[]; outcome?: Outcome; calls?: Call[] }
  /** The step stopped at a violation. `state` is the state where it stopped (the handler's sends before the
   *  violating one applied), `events` ends with the event that broke a property, if any, and `attempted` is the
   *  send that was refused (send_outside_protocol, queue_full, too_many_conversations). */
  | {
      k: "violation";
      kind: "property" | "missing_handler" | "runtime_error" | "send_outside_protocol" | "queue_full" | "too_many_conversations";
      property?: string;
      state: State;
      events: Event[];
      calls?: Call[];
      attempted?: Event;
      /** for a runtime_error: the error's message, and where it happened ("line N"), if known */
      message?: string;
      where?: string;
      /** for a runtime_error (item 10): its code and the values of its message */
      code?: RuntimeCode;
      values?: Record<string, unknown>;
    }
  /** the handler called an external predicate beyond the results given: call again with one more result */
  | { k: "need_external"; name: string; args: Value[] }
  /** D6 (PO9): with the results as a list (a search), the handler needs a result beyond the 12th that it counts: the
   *  run is cut, a bound of the search, not a behavior of the program. `calls` are the calls made up to the cut. */
  | { k: "cut"; name: string; args: Value[]; calls: Call[] }
  /** a guard on time does not hold: the action is not enabled at this instant (F5) */
  | { k: "disabled"; why: string }
  /** a symbolic clock needs one more choice: call again with one more (see `StepClock`) */
  | { k: "need_test" }
  /** with `fork`: a `for each` monitor may start watching `value`, and `watch` has no choice left for it: call again
   *  with one more choice */
  | { k: "need_watch"; property: string; value: Value }
  /** with `fork`: a `for` whose body does not commute (F3) chooses the next of `n` entries, and `order` has no choice
   *  left: call again with one more choice, from 0 to n - 1 */
  | { k: "need_order"; n: number };

/** D6 (PO9): the most external results a search lists for one handler run; a run that needs one more is cut (a
 *  bound of the search, not of the semantics: `viz run` and the runtime answer every call). */
export const MAX_EXTERNAL_CALLS = 12;

/** The results of a handler's external calls: a list, in call order (a search, which lists every combination, and
 *  a replay); or a function that answers each call where it is made (`viz run` and the runtime), so a step runs the
 *  handler once whatever its number of calls (PO9, Q2). */
export type Answers = readonly boolean[] | ((name: string, args: Value[]) => boolean);

/** Thrown by an answering function to end the step without a result of the semantics: the step does not catch it,
 *  so the caller gets back exactly what it threw (`cause`): a missing result, an adapter's error. */
export class AnswerStop extends Error { constructor(readonly cause: unknown) { super("answer-stop"); } }

export interface SemanticsOptions {
  /** the instance key's type, for a `per` component */
  per?: RType;
  /** F7: keep every memo entry of the pure externals: `viz run`, whose traces and seeded runs may send a value again
   *  after it left the state, and the reference explorer */
  keepMemo?: boolean;
  /** item 9, RR-K: keep every used key: `viz run`, whose traces name the keys */
  keepUsed?: boolean;
  /** the checker's search over brokers (f9-redelivery-proof.md): it forgets the messages that wait at a broker, and takes first
   *  a settlement that nothing can tell from a later one. `viz run` and the runtime do neither */
  brokerSearch?: boolean;
  /** in such a search, no message that waits at a broker is forgotten */
  keepWaiting?: boolean;
  /** item 9, Lemma K: note in the state (`fg`) each value that it forgets with a used key or a memo entry: the replay of
   *  a counterexample, whose `new` must take the names that `viz run`, which forgets nothing, will give */
  noteForgotten?: boolean;
  /** where `new` takes its values (the runtime: values that the instance never had). Default: the smallest `#n` not present in
   *  the state before the step, nor made before in the same step. `n` counts the `new`s of the step, from 0. */
  fresh?: (type: string, n: number) => Value;
  /** keep the records of `dedup` ports (the runtime prunes them itself) */
  keepRecords?: boolean;
  /** the component's timers, in declaration order (F5) */
  timers?: string[];
  /** the timers of map entries (F3): for each, the map and the timer field. An entry holds the deadline of each of
   *  its timers in the field of that name (a handle, or null when it is not armed) */
  entryTimers?: { map: string; field: string }[];
  /** ticks of the concrete clock per ms (default 1): instants are whole ticks */
  scale?: number;
  /** the date types with a clock (F5b); by default the component's declaration's */
  clocks?: Extract<RType, { k: "date" }>[];
  /** with date clocks, on the runtime's clock (F5b): the state's `now` is ms since 1970-01-01 UTC, now(D) follows it
   *  (`syncDates` before each step), and a timer at a date is armed at the first instant of its unit */
  epoch?: boolean;
  /** with date clocks, on the concrete clock: the run's first instant, after the first instant where the clocks'
   *  ranges overlap (`Clocks.from`), on a tick of the scale. Without it the run starts with the checker's `begin` */
  dateStart?: RunStart;
  /** F6b: the moves of a timeline that `enabled` lists: forward by each of `forward` (default 1), and back by each of
   *  `back` (default 1 and R) while the budget lasts */
  moves?: { forward?: number[]; back?: number[] };
  /** F6b: the timelines the component reads, for a component without a declaration (the generated code) */
  lines?: { name: string; R: number; N: number }[];
}

/** What the step function asks of the clock (F5). A handle is a stored instant: on the concrete clock, the instant in
 *  ticks; in the checker, a clock of the zone. */
export interface StepClock extends HandlerClock {
  /** a handle for an instant chosen at arrival in [now + lo, now + hi] ms; `given`: the offset a trace chose */
  window(lo: number, hi: number, given: number | undefined): number;
  /** a guard the action needs: false, the action is not enabled */
  require(a: TimeRef, op: string, b: TimeRef): boolean;
}
/** A timeline's symbolic counter in the checker (F6b): comparisons, a field's window, and the moves of the zone. */
export interface LineSym extends HandlerClock {
  window(lo: number, hi: number): number;
  forward(): void;
  back(R: number): void;
}
/** Thrown by a symbolic clock that needs one more choice. */
export class NeedTest extends Asked { constructor() { super("need-test"); } }
/** Thrown by a clock when the action is not enabled at this instant. */
export class Disabled extends Error {}
/** Thrown by a symbolic clock that cannot go on (its numbers: `BeyondExact` in check/dbm.ts): it ends the search, and is never
 *  an error of the program, wherever in a step the clock was asked. */
export class ClockStop extends Error {}

/** `ms` in ticks, `scale` per ms, or null when it is between two. A number of ms stands for the decimal it is written as,
 *  the shortest that reads back as it: with a power of 10 ticks per ms, its digits are shifted, which is exact at any
 *  size, and a whole number of ms is a whole number of ticks or it is not. Otherwise the product is taken as whole up to the
 *  error of binary floating point, 2^-50 of its size and a millionth of a tick at most: 0.1 + 0.2 ms, which is written
 *  0.30000000000000004, is 3 ticks of a tenth. */
export function ticksOf(ms: number, scale: number): number | null {
  const k = Math.round(Math.log10(scale)), ten = Number(`1e${k}`) === scale, m = ten ? /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/.exec(String(ms)) : null;
  if (ms === 0) return 0;
  if (m) {
    const digits = m[2] + (m[3] ?? ""), zeros = k - (m[3]?.length ?? 0) + Number(m[4] ?? 0);
    if (zeros >= 0) return Number(`${m[1]}${digits}e${zeros}`);
    if (digits.endsWith("0".repeat(-zeros))) return Number(m[1] + digits.slice(0, zeros));
    if (k < 0 && Number.isInteger(ms)) return null;
  }
  const ticks = Math.round(ms * scale);
  return Math.abs(ms * scale - ticks) > Math.min(1e-6, Math.abs(ticks) * 2 ** -50) ? null : ticks;
}
/** `ticks` in ms: the inverse, with a power of 10 ticks per ms. (3 / 0.1 is 29.999999999999996) */
export const ticksInMs = (ticks: number, scale: number): number => (scale < 1 ? Number(`${ticks}e${-Math.round(Math.log10(scale))}`) : ticks / scale);
/** a duration of the program in ticks. It is a whole number of them (`run` refuses another scale), which the product with
 *  a scale below 1 may miss by the error of floating point (300000 * 0.00001 = 3.0000000000000004) */
export const whole = (ms: number, scale: number): number => Math.round(ms * scale);
/** the ticks to the end of a unit, `ms` away. The ends inside the range of a run are ticks (`run` refuses another scale), and
 *  one after it may be between two: it comes at the later one, so that it is never the end of the range */
const toUnitEnd = (ms: number, scale: number): number => (scale < 1 ? ticksOf(ms, scale) ?? Math.ceil(ms * scale) : whole(ms, scale));
/** whether a refusal says that a number would leave the exact integers: of the clock, or of a timeline's counter */
export const inexact = (why: string): boolean => /2\^53|beyond the exact integers/.test(why);

/** The concrete clock: instants are whole ticks (`scale` per ms), `now` is the state's. */
export class ConcreteClock implements StepClock {
  constructor(private s: State, private scale: number) {}
  private at(r: TimeRef) { return r.base === "now" ? this.s.now! : r.base; }
  make(off: number) { return exact(this.s.now! + whole(off, this.scale)); }
  /** a + d against b + e as a - b against e - d. An instant is an exact integer, so where either side is one the other is
   *  exact too, or rounded to 2^53 or more, which keeps the order; the sums themselves may both round to one number
   *  (item4-proof.md 5.7, Lemma 9) */
  test(a: TimeRef, op: string, b: TimeRef) {
    const x = this.at(a), y = this.at(b), off = whole(b.off - a.off, this.scale);
    if (Number.isSafeInteger(x - y) || Number.isSafeInteger(off)) return cmp(x - y, op, off);
    return cmp(Number(BigInt(x) - BigInt(y) - BigInt(b.off - a.off) * BigInt(this.scale)), op, 0);
  }
  require(a: TimeRef, op: string, b: TimeRef) { return this.test(a, op, b); }
  window(lo: number, hi: number, given: number | undefined) {
    const o = given ?? lo;
    const ticks = ticksOf(o, this.scale);
    if (!(o >= lo && o <= hi) || ticks === null) throw new Disabled(`the offset ${o} ms is outside the window ${lo}..${hi} ms, or between ticks`);
    return exact(this.s.now! + ticks);
  }
}

/** An instant in ticks, which must stay an exact integer (below 2^53): beyond, a small step would be lost. */
function exact(t: number): number {
  if (!Number.isSafeInteger(t)) throw new Disabled(`the instant ${t} ticks is beyond the exact range of the clock (2^53 ticks); use fewer decimals of ms or a shorter run`);
  return t;
}
export function cmp(x: number, op: string, y: number): boolean {
  switch (op) {
    case "<": return x < y;
    case "<=": return x <= y;
    case ">": return x > y;
    case ">=": return x >= y;
    case "==": return x === y;
    case "!=": return x !== y;
  }
  throw new Error(`operator ${op}`);
}
const NOW: TimeRef = { base: "now", off: 0 };

/** How a port carries conversations: one for the whole run (a contract without key), one per key, one per instance
 *  key (a provides port of a `per` component), or one at a time with a hidden key (`key exchange`). */
export type PortKind = "plain" | "keyed" | "inst" | "exchange";

/** A copy equal to JSON.parse(JSON.stringify(x)) on the data a state holds (objects, arrays, strings, numbers,
 *  booleans, null): an undefined property is left out, an undefined or function in an array is null, a number
 *  that is not finite is null and -0 is 0, as JSON writes them. */
export const copyJson = (x: unknown): unknown => {
  if (x === null) return null;
  switch (typeof x) {
    case "number": return Number.isFinite(x) ? (x === 0 ? 0 : x) : null;
    case "string": case "boolean": return x;
    case "object": {
      if (Array.isArray(x)) {
        const n = x.length, a = new Array(n);
        for (let i = 0; i < n; i++) { const y = x[i]; a[i] = y === undefined || typeof y === "function" || typeof y === "symbol" ? null : copyJson(y); }
        return a;
      }
      const o: Record<string, unknown> = {};
      for (const k of Object.keys(x)) {
        const y = (x as Record<string, unknown>)[k];
        if (y === undefined || typeof y === "function" || typeof y === "symbol") continue;
        // an own '__proto__' is data, as JSON.parse makes it: an assignment would call the inherited setter
        if (k === "__proto__") Object.defineProperty(o, k, { value: copyJson(y), writable: true, enumerable: true, configurable: true });
        else o[k] = copyJson(y);
      }
      return o;
    }
    default: throw new Error(`internal error: a state holds a ${typeof x}`);
  }
};
/** The arguments of a new message, in an array of its own, -0 as 0: a message is shared by the states after it
 *  (`share`), so it holds what the copy of the whole state, which JSON made of each state, would hold. Every message
 *  of a state is made with it (the runtime's `receive` normalizes the same way). */
export const zeroed = (xs: readonly Value[]): Value[] => { const n = xs.length, a = new Array<Value>(n); for (let k = 0; k < n; k++) { const y = xs[k]; a[k] = y === 0 ? 0 : y; } return a; };
/** A value JSON writes as itself without calling anything (no toJSON is looked up on a primitive): null, a boolean, a
 *  string, a finite number. Two such values have the same JSON text exactly when they are `===` (-0 and 0 are both
 *  written 0; a string, a number and a literal never share a text). */
const plainPrim = (y: unknown): boolean => y === null || typeof y === "string" || typeof y === "boolean" || (typeof y === "number" && Number.isFinite(y));
/** A value JSON writes without calling anything, and so that equal texts are equal values: a plain primitive, or an
 *  array (as the semantics makes them, data only) whose elements are all plain primitives (a hole is undefined: not). */
const plainValue = (v: unknown): boolean => {
  if (!Array.isArray(v)) return plainPrim(v);
  for (let j = 0; j < v.length; j++) if (!plainPrim(v[j])) return false;
  return true;
};
/** Two plain values (`plainValue`) with the same JSON text. */
const samePlain = (a: unknown, b: unknown): boolean => {
  const aa = Array.isArray(a), ba = Array.isArray(b);
  if (!aa || !ba) return !aa && !ba && a === b;
  const x = a as unknown[], y = b as unknown[];
  if (x.length !== y.length) return false;
  for (let j = 0; j < x.length; j++) if (x[j] !== y[j]) return false;
  return true;
};
/** The keys JSON writes for a message, when every value it holds is plain (`plainValue`): its own keys, in
 *  `Object.keys` order, none left out. Otherwise null. A message of a state is an object the semantics or the decoder
 *  made, with data properties only. */
const plainKeys = (x: Msg): string[] | null => {
  const ks = Object.keys(x);
  for (const k of ks) if (!plainValue((x as unknown as Record<string, unknown>)[k])) return null;
  return ks;
};
/** The longest queue `newTexts` compares pair by pair: measured, a queue of 32 distinct messages takes 0.75 times the
 *  time of the set of texts, and one of 48 takes 1.2 times (docs/design/item11-target.md, 2.2). */
export const NEW_TEXTS_PAIRWISE = 32;
/** Calls `f` on each index from 1 of a message of queue `qu` whose JSON text is not the text of an earlier message
 *  of the queue, in order (item 11, docs/design/item11-target.md, 2.2): what a set of the texts seen so far gives,
 *  with the text of the first message in it at the start. Two messages whose values are all plain (`plainKeys`) have
 *  the same text exactly when they have the same keys in the same order and their values are pairwise
 *  `samePlain`, since each text lists every key with its value. Any other pair is compared by its texts. A queue of
 *  more than `NEW_TEXTS_PAIRWISE` messages is decided by the set of texts itself, as before: the pairs grow as the
 *  square of the length (the same indexes either way). */
export const newTexts = (qu: Msg[], f: (index: number) => void): void => {
  const n = qu.length;
  if (n < 2) return;
  if (n > NEW_TEXTS_PAIRWISE) {
    const seen = new Set([JSON.stringify(qu[0])]);
    for (let j = 1; j < n; j++) { const t = JSON.stringify(qu[j]); if (!seen.has(t)) { seen.add(t); f(j); } }
    return;
  }
  const keys: (string[] | null)[] = new Array(n), texts: (string | undefined)[] = new Array(n);
  for (let i = 0; i < n; i++) keys[i] = plainKeys(qu[i]);
  const text = (i: number): string | undefined => (texts[i] ??= JSON.stringify(qu[i]));
  const same = (i: number, j: number): boolean => {
    const ki = keys[i], kj = keys[j];
    if (!ki || !kj) return text(i) === text(j);
    if (ki.length !== kj.length) return false;
    const x = qu[i] as unknown as Record<string, unknown>, y = qu[j] as unknown as Record<string, unknown>;
    for (let k = 0; k < ki.length; k++) if (ki[k] !== kj[k] || !samePlain(x[ki[k]], y[kj[k]])) return false;
    return true;
  };
  for (let j = 1; j < n; j++) {
    let dup = false;
    for (let i = 0; i < j && !dup; i++) dup = same(i, j);
    if (!dup) f(j);
  }
};
/** Calls `f` on each index from 1 of queue `qu`, in order, but those whose message has the text of the message just before it: taking
 *  either of two such neighbors leaves the same queue. One further back does not do: from M N M N, taking the first N leaves M M N, and
 *  taking the second leaves M N M. Of the messages that begin the queue with the text of the first, taking the first leaves the same queue
 *  too, but costs no `reorder` and is not out of order; `head` lists index 1 also then (docs/design/reorder-takes.md, Lemmas R1 and R2). */
export const apart = (qu: Msg[], head: boolean, f: (index: number) => void): void => {
  let was: string | undefined;
  for (let j = 1; j < qu.length; j++) {
    const text = JSON.stringify(qu[j]);
    if ((j === 1 && head) || text !== (was ?? JSON.stringify(qu[j - 1]))) f(j);
    was = text;
  }
};
/** The messages of a queue, in a new array: the Msg objects are shared (never written in place, see `share`). */
const queue = (q: Msg[]): Msg[] => { const n = q.length, a = new Array<Msg>(n); for (let i = 0; i < n; i++) a[i] = q[i]; return a; };
/** The queues of every port, each in a new array (`queue`). */
const queues = (qs: Msg[][]): Msg[][] => { const n = qs.length, a = new Array<Msg[]>(n); for (let i = 0; i < n; i++) a[i] = queue(qs[i]); return a; };
/** the keys of a plain conversation, and of a plain state (the last one where a port is keyed), in the order of the literals below */
const PLAIN_CONV = ["k", "o", "mv", "ev", "ci", "co", "last"], PLAIN_STATE = ["v", "mv", "ev", "ci", "co", "last", "fb", "mon", "goal", "cv"];
/** whether the keys of `x` are the first `n` of `want`, in that order and no other: a checker may give a state a key of its own
 *  (`pos` of e4.ts), and a stored state has the order of its text */
const keysAre = (x: object, want: readonly string[], n: number): boolean => {
  const ks = Object.keys(x);
  if (ks.length !== n) return false;
  for (let i = 0; i < n; i++) if (ks[i] !== want[i]) return false;
  return true;
};
/** A conversation with new queues; its messages (`last`, `rd` and those of the queues) shared. Its keys in their
 *  order. An undefined one is left out by the copy key by key, as copyJson does; the literals do not look for one, since no
 *  state that the code builds has a key with that value (an optional part is absent, not undefined), and the self-check
 *  stops at one. */
const conv = (c: Conv): Conv => {
  // the plain conversation as one literal, all its keys written in the source: an engine gives it one fixed shape
  // without having to learn it (`shareAny` and `convAny` copy key by key, and the self-check compares the two)
  if (!keysAre(c, PLAIN_CONV, 7)) return convAny(c);
  const o: Conv = { k: c.k, o: c.o, mv: c.mv, ev: c.ev, ci: queue(c.ci), co: queue(c.co), last: c.last };
  if (shareHooks.freeze) sameCopy("conversations", o, convAny(c));
  return o;
};
const convAny = (c: Conv): Conv => {
  const o: Record<string, unknown> = {};
  for (const k of Object.keys(c)) {
    const y = (c as unknown as Record<string, unknown>)[k];
    if (y === undefined) continue;
    o[k] = k === "ci" || k === "co" ? queue(y as Msg[]) : y;
  }
  return o as unknown as Conv;
};
/** The copy of `s` a step writes into (item 11, structural sharing). Every container the semantics writes in
 *  place is new: the state object, `mv`, `ev`, `fb`, `goal`, `mon` (and its arrays), the queues (`ci`, `co`, each
 *  conversation's), `last`, `cv` and its conversations, `dd`, and the parts of time (`tm`, `tc`, `dk`, `tl`, `px`,
 *  copied whole). Shared with `s`, never written in place by any code (the invariant this rests on): the messages
 *  (Msg objects and their `a`), the records of `dd`, a long memo `px` or list `fg`, and with `ownVars` the variables
 *  object `v` and all it holds (the interpreter works on its own copy: `{ ...vars }` and collToRun; the step only replaces
 *  `v`). The keys keep the order of `s` (an undefined one: see `conv`). */
const share = (s: State, ownVars: boolean): State => {
  if (shareHooks.freeze) freezeLeaves(s, ownVars);
  // a state with none of the optional parts but `cv`, as one literal (see `conv`)
  if (keysAre(s, PLAIN_STATE, s.cv === undefined ? 9 : 10)) {
    const v = (ownVars ? s.v : copyJson(s.v)) as State["v"], mv = prims(s.mv) as string[], ev = prims(s.ev) as string[], ci = queues(s.ci), co = queues(s.co);
    const last = queue(s.last as Msg[]), fb = prims(s.fb) as number[], mon = monitors(s.mon), goal = prims(s.goal) as number[];
    const o: State = s.cv === undefined ? { v, mv, ev, ci, co, last, fb, mon, goal } : { v, mv, ev, ci, co, last, fb, mon, goal, cv: s.cv.map((cs) => cs.map(conv)) };
    if (shareHooks.freeze) sameCopy("states", o, shareAny(s, ownVars, convAny));
    return o;
  }
  return shareAny(s, ownVars);
};
/** For tests (`shareHooks.freeze`): the copy made by literals is the one made key by key, the order of the keys included,
 *  and none with the value undefined (which the text would not show). */
const sameCopy = (what: "states" | "conversations", a: object, b: object): void => {
  shareHooks.compared[what]++;
  if (JSON.stringify(a) !== JSON.stringify(b) || Object.keys(a).length !== Object.keys(b).length) throw new Error("internal error: the copy of a state by its literal is not the copy key by key");
};
/** `share` for any state: key by key, in their order, each conversation by `one` (the self-check: also key by key). */
const shareAny = (s: State, ownVars: boolean, one = conv): State => {
  const o: Record<string, unknown> = {};
  // each known key read and assigned by its name, not by `s[k]` and `o[k]` (item 11: the same properties, made
  // faster); a key whose value is undefined is left out
  for (const k of Object.keys(s)) {
    switch (k) {
      case "v": if (s.v !== undefined) o.v = ownVars ? s.v : copyJson(s.v); break;
      case "mv": if (s.mv !== undefined) o.mv = prims(s.mv); break;
      case "ev": if (s.ev !== undefined) o.ev = prims(s.ev); break;
      case "fb": if (s.fb !== undefined) o.fb = prims(s.fb); break;
      case "goal": if (s.goal !== undefined) o.goal = prims(s.goal); break;
      case "mon": if (s.mon !== undefined) o.mon = monitors(s.mon); break;
      case "ci": if (s.ci !== undefined) o.ci = queues(s.ci); break;
      case "co": if (s.co !== undefined) o.co = queues(s.co); break;
      case "last": if (s.last !== undefined) o.last = queue(s.last as Msg[]); break;
      case "cv": if (s.cv !== undefined) o.cv = s.cv.map((cs) => cs.map(one)); break;
      case "dd": if (s.dd !== undefined) o.dd = queue(s.dd as unknown as Msg[]); break;
      case "px": case "fg": if (s[k] !== undefined) o[k] = s[k]!.length < Past.LONG ? copyJson(s[k]) : s[k]; break; // (a step makes another list)
      default: { const y = (s as unknown as Record<string, unknown>)[k]; if (y !== undefined) o[k] = copyJson(y); }
    }
  }
  return o as unknown as State;
};
/** An array as copyJson copies it, without the recursion when an element is not an object or an array. */
const prims = (xs: unknown[]): unknown[] => {
  const n = xs.length, a = new Array(n);
  for (let i = 0; i < n; i++) {
    const y = xs[i];
    a[i] = typeof y === "string" || typeof y === "boolean" ? y : typeof y === "number" && y !== 0 && Number.isFinite(y) ? y : copyJson(y === undefined || typeof y === "function" || typeof y === "symbol" ? null : y);
  }
  return a;
};
const monitors = (ms: (number | Value[])[]): (number | Value[])[] => {
  const n = ms.length, a = new Array(n);
  for (let i = 0; i < n; i++) { const m = ms[i]; a[i] = Array.isArray(m) ? prims(m) : copyJson(m); }
  return a;
};
/** For tests (`freeze`, on with VIZ_SELFCHECK_SHARE=1): the parts a step shares with its input are frozen before the
 *  step, so that a write into one throws (modules are strict) instead of changing another state. */
export const shareHooks = { compared: { states: 0, conversations: 0 }, copy: share, freeze: typeof process !== "undefined" && process.env?.VIZ_SELFCHECK_SHARE === "1" };
const deepFreeze = (x: unknown): void => {
  if (x === null || typeof x !== "object" || Object.isFrozen(x)) return;
  Object.freeze(x);
  for (const y of Object.values(x)) deepFreeze(y);
};
const freezeLeaves = (s: State, ownVars: boolean): void => {
  if (ownVars) deepFreeze(s.v);
  const msgs = (q: (Msg | null)[]) => q.forEach(deepFreeze);
  s.ci.forEach(msgs); s.co.forEach(msgs); msgs(s.last);
  s.cv?.forEach((cs) => cs.forEach((c) => { msgs(c.ci); msgs(c.co); deepFreeze(c.last); deepFreeze(c.rd); }));
  s.dd?.forEach(deepFreeze);
  for (const x of [s.px, s.fg]) if (x && x.length >= Past.LONG) deepFreeze(x);
};
const used = (q: Msg[]) => q.filter((m) => !m.d).length;
// item 9: an event written `from Customer` matches only that sender, the event's last value
const matches = (e: EventRef, port: string, dir: EvDir, msg: string, values: Value[]) => e.port === port && e.dir === dir && e.msg === msg && (e.sender === undefined || values[values.length - 1] === e.sender);
const hit = (set: EventSet, port: string, dir: EvDir, msg: string, values: Value[]) => set.find((e) => matches(e, port, dir, msg, values));
const final = isFinal;

/** The timers of map entries (F3) of a component's variables. */
export function entryTimersOf(vars: { name: string; type: RType }[]): { map: string; field: string }[] {
  return vars.flatMap((v) => (v.type.k === "map" ? (v.type.timers ?? []).map((field) => ({ map: v.name, field })) : []));
}

/** Every opaque value (`#n`) in a JSON value, in the order met. */
export function opaqueIn(x: unknown, out: Set<string> = new Set()): Set<string> {
  if (typeof x === "string") { if (x.startsWith("#")) out.add(x); }
  else if (Array.isArray(x)) for (const y of x) opaqueIn(y, out);
  else if (x && typeof x === "object") for (const y of Object.values(x)) opaqueIn(y, out);
  return out;
}

/** Whether the opaque value `v` is in a part of a state: `opaqueIn(x).has(v)`, with no set made, up to the first place that has it. */
export function holdsOpaque(x: unknown, v: string): boolean {
  if (typeof x === "string") return x === v;
  if (Array.isArray(x)) { for (const y of x) if (holdsOpaque(y, v)) return true; }
  else if (x && typeof x === "object") for (const k in x) if (holdsOpaque((x as Record<string, unknown>)[k], v)) return true;
  return false;
}

/** Every text in a part of a state. */
function textsIn(x: unknown, out: Set<string> = new Set()): Set<string> {
  if (typeof x === "string") out.add(x);
  else if (x && typeof x === "object") for (const y of Object.values(x)) textsIn(y, out);
  return out;
}

export class NeedWatch extends Asked { constructor(public property: string, public value: Value) { super("need-watch"); } }
export class NeedOrder extends Asked { constructor(public n: number) { super("need-order"); } }

export class Semantics {
  readonly ports: RPort[];
  /** for each property, the names its first event binds (respond and precedes each), else [] */
  readonly bindNames: string[][];
  /** F7: whether a property is `B only if C`; per such property, the values bound by each C of the current step */
  private readonly onlyIf: boolean;
  private seenC: Map<string, Value>[][] = [];
  /** `step`'s `passed`, while it runs */
  private passed: ((j: number, key: Value | null) => number) | undefined;
  /** F7: the pure externals; per pure external, the argument positions whose values leave the state (opaque, ordered) */
  readonly pure: Map<string, number[]>;
  /** how each port carries conversations */
  readonly kind: PortKind[];
  /** whether some port is keyed: the state then has `cv` */
  readonly keyed: boolean;
  /** whether some port has `dedup`: the state then has `dd` */
  readonly dedup: boolean;
  /** the fault budgets, with the ports they cover as indices */
  readonly faults: { kind: RFault["kind"]; n: number | "any"; ports: number[] }[];
  /** whether the program uses time (F5): the state then has `now`, `tm` and `tc` */
  readonly timed: boolean;
  /** the date types with a clock (F5b), and the segments of their ranges where a run starts */
  readonly dclocks: Extract<RType, { k: "date" }>[];
  /** the timelines the component reads (F6b): of its variables and of the messages it receives, by name */
  readonly lines: { name: string; R: number; N: number }[];
  readonly clocks: Clocks | null;
  /** the lag of timers and timeouts, in ms */
  readonly lag: number;
  readonly timers: string[];
  /** the timers of map entries (F3) */
  readonly entryTimers: { map: string; field: string }[];
  /** each port's timeouts toward the component (it receives their message), by state */
  readonly cto: Map<string, { d: number; msg: string; to: string }[]>[];
  /** the clock of the current step */
  private ck: StepClock | null = null;
  /** F6b: the checker's symbolic counters of the step, by timeline, or null on the concrete counters */
  private lsym: Record<string, LineSym> | null = null;
  /** the `for` order choices of the current step (F3) */
  private ord: Order | null = null;
  /** D6: the step asks for a 13th result too, and every later one (the rebuild of a counterexample, keyed.ts) */
  private uncut = false;
  /** the state that the current step starts from: every value that a handler holds is there, or the step made it
   *  (docs/design/item5-proof.md, Lemma 11). `handle` reads it before the handler runs, so a step inside this one may change it */
  private before: State | null = null;
  /** item 9: the reads the component defines */
  readonly reads: Map<string, RReadDef>;
  /** item 9: the reads a property or a goal names, by port: the only ones `enabled` lists. A read changes no state, so
   *  leaving out the others changes no verdict */
  readonly readNames: string[][];
  /** item 9: the states of the variables whose reads were all evaluated without an error (see `checkReads`) */
  private readsDone = new Set<string>();
  /** item 9: the reads whose combinations of arguments grow with the values of the state, with those of their other
   *  parameters, the same in every state (see `readsOver`) */
  private growing: { read: string; kinds: ("opaque" | "ordered")[]; fixed: number }[];
  /** the component is the interpreter's own (isOwnComponent), which never writes into the variables it is given:
   *  a step may share them with its input (`share`) */
  private readonly ownVars: boolean;
  /** the types of the component's variables, as far as it declares them */
  private readonly varTypes: Map<string, RType>;

  constructor(readonly service: RService, readonly impl: Pick<ComponentImpl, "init" | "hasHandler" | "run" | "read">, readonly opts: SemanticsOptions = {}) {
    this.ports = service.ports;
    this.ownVars = isOwnComponent(impl as ComponentImpl);
    this.bindNames = service.properties.map((pr) => {
      const p = pr.p;
      if (p.k !== "respond" && !(p.k === "precedes" && p.each)) return [] as string[];
      return (p.a[0].binds ?? []).filter((b): b is string => b !== null);
    });
    this.onlyIf = service.properties.some((pr) => pr.p.k === "only_if");
    this.pure = new Map((service.pure ?? []).map((nm) => [nm, service.externals.get(nm)!.flatMap((t, k) => (t.k === "opaque" || t.k === "ordered" ? [k] : []))]));
    this.kind = this.ports.map((p) => p.contract.exchange ? "exchange" : !p.contract.key ? "plain" : opts.per && p.provided ? "inst" : "keyed");
    this.keyed = this.kind.some((k) => k !== "plain");
    this.dedup = this.ports.some((p) => p.dedup);
    // a service written as data by an older `viz gen` has no list: its 0.x budgets
    const list: RFault[] = service.faults.list ?? [
      ...(service.faults.loss > 0 ? [{ kind: "loss" as const, n: service.faults.loss, ports: this.ports.filter((p) => p.provided).map((p) => p.name) }] : []),
      ...(service.faults.dup > 0 ? [{ kind: "dup" as const, n: service.faults.dup, ports: this.ports.map((p) => p.name) }] : []),
    ];
    this.faults = list.map((f) => ({ kind: f.kind, n: f.n, ports: f.ports.map((n) => this.ports.findIndex((p) => p.name === n)) }));
    const decl = (impl as Partial<Pick<ComponentImpl, "declaration">>).declaration?.();
    this.reads = decl?.reads ?? new Map();
    this.growing = [...this.reads.values()].map((r) => ({
      read: r.name,
      kinds: r.params.flatMap(({ type: t }) => (t.k === "opaque" || t.k === "ordered" ? [t.k] : [])),
      fixed: r.params.reduce((x, { type: t }) => (t.k === "opaque" || t.k === "ordered" ? x : x * domainSize(t)), 1),
    })).filter((r) => r.kinds.length);
    const named = [...service.properties.flatMap((pr) => propEvents(pr.p)), ...service.goals.flatMap((g) => g.seq)].filter((e) => e.dir === "@");
    this.readNames = this.ports.map((p) => (p.contract.reads ?? []).map((r) => r.name).filter((r) => named.some((e) => e.port === p.name && e.msg === r)));
    this.varTypes = new Map((decl?.vars ?? []).map((v) => [v.name, v.type]));
    this.dclocks = opts.clocks ?? decl?.clocks ?? [];
    {
      const seen = new Map<string, { name: string; R: number; N: number }>();
      const note = (t: RType) => { if (t.k === "timeline" && !seen.has(t.name)) seen.set(t.name, { name: t.name, R: t.R, N: t.N }); };
      for (const l of opts.lines ?? decl?.lines ?? []) if (!seen.has(l.name)) seen.set(l.name, l);
      for (const v of decl?.vars ?? []) note(v.type);
      for (const p of service.ports) for (const m of p.contract.messages.values()) for (const f of m.fields) note(f.type);
      this.lines = [...seen.values()];
    }
    this.clocks = this.dclocks.length ? new Clocks(this.dclocks) : null;
    // a date clock is a clock: the program is timed, with the lag 0 unless the service declares one
    this.timed = !!service.time || !!this.clocks;
    this.lag = service.time?.lag ?? 0;
    this.timers = opts.timers ?? [];
    this.entryTimers = opts.entryTimers ?? [];
    this.cto = this.ports.map((p) => {
      const m = new Map<string, { d: number; msg: string; to: string }[]>();
      for (const [st, list] of p.contract.timeouts ?? []) {
        const mine = list.filter((x) => x.dm[0] === Semantics.peerSendDir(p)).map((x) => ({ d: x.d, msg: x.dm.slice(1), to: x.to }));
        if (mine.length) m.set(st, mine);
      }
      return m;
    });
  }

  /** The clock of a step on `n`: the caller's (a checker's symbolic clock) or the concrete one. */
  private clockFor(n: State, make?: (n: State) => StepClock): StepClock {
    return make ? make(n) : new ConcreteClock(n, this.opts.scale ?? 1);
  }
  private get clock(): StepClock {
    if (!this.ck) throw new Error("internal error: time outside a step");
    return this.ck;
  }

  /** Bounds that time cannot pass (F5): an armed timer fires within the lag of its deadline, a timeout within the
   *  lag of its earliest one. Each says now - h <= b ms, with `h` a handle. `id` names the deadline itself (a timeout
   *  of a keyed port: its port and conversation), where `what` is the same for two of them. */
  invariants(s: State): { h: number; b: number; what: string; id?: string; tick?: true; gen?: string }[] {
    if (!this.timed) return [];
    // `gen`: the name the runtime numbers the deadline's armings under (its generations); a date unit has none
    const out: { h: number; b: number; what: string; id?: string; tick?: true; gen?: string }[] = [];
    s.tm!.forEach((h, k) => { if (h !== null) out.push({ h, b: this.lag, what: `timer '${this.timers[k]}'`, gen: this.timers[k] }); });
    // F5b: the end of the unit (in the last one, of the range): time does not pass it
    s.dk?.h.forEach((h, i) => { if (h !== null) out.push({ h, b: 0, what: `the unit of ${this.dclocks[i].name}`, tick: true }); });
    for (const x of this.armedEntries(s)) out.push({ h: x.h, b: this.lag, what: `timer '${x.map}[${JSON.stringify(x.key)}].${x.field}'`, gen: `${x.map}.${x.field}|${JSON.stringify(x.key)}` });
    s.cv?.forEach((cs, i) => cs.forEach((c) => {
      if (c.te === undefined || c.te === null) return;
      const list = this.cto[i].get(c.mv)!;
      out.push({ h: c.te, b: Math.min(...list.map((x) => x.d)) + this.lag, what: `the timeout of '${this.ports[i].name}' in state '${c.mv}'`, id: `timeout ${i}|${JSON.stringify(c.k)}|${c.mv}`,
        gen: `${i}|${JSON.stringify(this.kind[i] === "keyed" ? c.k : null)}|${list[0].msg}` });
    }));
    return out;
  }
  /** The deadlines of the timed properties `after A respond B within D` that are owed: time passing beyond one,
   *  now - h > b ms, is a violation of `property`. */
  alarms(s: State): { h: number; b: number; property: string }[] {
    if (!this.timed) return [];
    const out: { h: number; b: number; property: string }[] = [];
    this.service.properties.forEach((pr, j) => {
      if (pr.p.k !== "respond" || pr.p.within === undefined) return;
      const h = s.tc![j][0];
      if (h !== null && h !== undefined) out.push({ h, b: pr.p.within, property: pr.name });
    });
    return out;
  }
  /** The armed timers of map entries (F3), map by map, entries in their order, timers in declaration order. */
  armedEntries(s: State): { map: string; field: string; key: Value; h: number }[] {
    const out: { map: string; field: string; key: Value; h: number }[] = [];
    for (const t of this.entryTimers) {
      for (const [key, rec] of (s.v[t.map] as MapValue)) {
        const h = rec[t.field];
        if (h !== null && h !== undefined) out.push({ map: t.map, field: t.field, key, h: h as number });
      }
    }
    return out;
  }
  /** Whether a timer or a timeout is armed: something will happen without the environment. */
  armed(s: State): boolean {
    // the units of a date clock end by themselves, but alone they change nothing; a timer waiting for a date fires
    // (or the run stops at the end of the range, which is not a deadlock)
    return this.invariants(s).some((x) => !x.tick) || !!s.dk?.ta.some((x) => x !== null);
  }

  /** The budget of `kind` that covers port `i` and is not spent, or -1. */
  budget(s: State, kind: RFault["kind"], i: number): number {
    return this.faults.findIndex((f, x) => f.kind === kind && f.ports.includes(i) && s.fb[x] !== 0);
  }
  /** Spends one fault of budget `x` (an `any` budget is never spent). */
  private spend(n: State, x: number) { if (n.fb[x] > 0) n.fb[x]--; }
  /** Whether a message of a queue of port `i` may be taken before older ones: always under `order none`; else
   *  with a `reorder` budget. */
  private outOfOrder(s: State, i: number): boolean {
    return !!this.ports[i].contract.orderNone || this.budget(s, "reorder", i) >= 0;
  }
  /** Takes message `index` (default the first) of `qu`, a queue of port `i` in `n`: out of order, it spends a
   *  `reorder` fault unless the contract has `order none`. Throws if that is not enabled. */
  private take(n: State, i: number, qu: Msg[], index: number | undefined, what: string): Msg {
    const k = index ?? 0;
    if (!Number.isInteger(k) || k < 0 || k >= qu.length) throw new Error(`${what} ${this.ports[i].name}: no message ${k} in the queue`);
    if (k > 0) {
      if (!this.outOfOrder(n, i)) throw new Error(`${what} ${this.ports[i].name}: message ${k} is not first, and the port has no 'reorder' budget left`);
      if (!this.ports[i].contract.orderNone) this.spend(n, this.budget(n, "reorder", i));
    }
    const m = qu.splice(k, 1)[0];
    // a copy that overtook its original is the first of the two to arrive: it is the one taken as the message, and
    // the original, still in flight, is the copy now
    if (m.d) {
      const o = original(qu, m);
      if (o >= 0) { qu[o] = { ...qu[o], d: 1 }; const t = { ...m }; delete t.d; return t; }
    }
    return m;
  }

  /** The direction in which the peer of `p` sends, which is the direction the component receives. */
  static peerSendDir(p: RPort): Dir { return p.provided ? "?" : "!"; }
  /** The direction in which the peer of `p` receives, which is the direction the component sends. */
  static peerRecvDir(p: RPort): Dir { return p.provided ? "!" : "?"; }

  /** The most conversations of port `i` the component may take part in at once. */
  max(i: number): number { return this.kind[i] === "keyed" ? this.ports[i].max! : 1; }
  /** The most conversations of port `i` at once, counting those the peer opened and the component has not seen yet:
   *  one beyond `max`, so that an opening the runtime refuses can be in flight. */
  cap(i: number): number { return this.kind[i] === "keyed" ? this.ports[i].max! + 1 : 1; }
  /** The most conversations of port `i` in the search after the client opened one, or a forgotten message came back, those that wait at a broker not counted. (Where the component may speak first its own openings can make more.) On a port with a broker, `max`
   *  and one more for each `dup`: any other answer may as well be taken where the component gives it (f9-redelivery-proof.md, Lemma C); and
   *  one for answers that may find the queue full, which those of `Deliver` cannot. Where
   *  a message of the broker may cross the last answers of a conversation, that is not shown, and there is no bound. */
  private room(i: number): number {
    const p = this.ports[i];
    if (this.kind[i] !== "keyed" || !this.brokerOf(p.name)) return this.cap(i);
    if (!this.opts.brokerSearch || answersCross(p)) return Infinity;
    return searchHooks.room ?? this.faults.reduce((n, f) => n + (f.kind === "dup" && f.ports.includes(i) ? Number(f.n) : 0), this.max(i) + (isDeliver(p) ? 0 : 1));
  }

  /** Whether property `p` (without its `for each`) keeps a monitor array (bound values or a scope) rather than one
   *  number. */
  private static arrayMonitor(p: Property): boolean {
    return p.k === "respond" || p.k === "always" || (p.k === "precedes" && !!p.each) || ((p.k === "never" || p.k === "at_most") && !!p.scope);
  }
  /** Whether property `i` keeps a monitor array rather than one number. A `for each` property keeps
   *  [watching, the watched key, …the monitor of its body]. */
  hasArrayMonitor(i: number): boolean {
    return !!this.service.properties[i].forEach || Semantics.arrayMonitor(this.service.properties[i].p);
  }

  /** The types of the values the monitors hold (the watched key of a `for each`, then the values bound by respond
   *  and precedes each), in monitor order. */
  bindTypes(): RType[] {
    return this.service.properties.flatMap((pr, i) => {
      const p = pr.p;
      const own = pr.forEach ? [pr.forEach.type] : [];
      if (p.k !== "respond" && !(p.k === "precedes" && p.each)) return own;
      const e = p.a[0];
      // F7: the binds of an outcome event are the external's arguments
      const ts = e.dir === "@" ? readFields(this.service.portByName.get(e.port)!, this.service.portByName.get(e.port)!.contract.reads!.find((r) => r.name === e.msg)!).map((f) => f.type)
        : e.dir === "is" ? this.service.externals.get(e.port)! : this.service.portByName.get(e.port)!.contract.messages.get(e.msg)!.fields.map((f) => f.type);
      return [...own, ...this.bindNames[i].map((n) => ts[e.binds!.indexOf(n)])];
    });
  }

  /** Why property `name` fails in state `s` (the state of the failing step), when an amount of an `always` left its
   *  bound (F4): "bound_exceeded: …"; else undefined. */
  violationNote(s: State, name: string): string | undefined {
    const i = this.service.properties.findIndex((x) => x.name === name);
    const pr = this.service.properties[i];
    if (!pr || pr.p.k !== "always") return undefined;
    const m = s.mon[i] as Value[];
    const slots = pr.forEach ? m.slice(2) : m;
    const as = [...amountsOf(pr.p.l), ...amountsOf(pr.p.r)];
    for (let j = 0; j < as.length; j++) {
      const a = as[j], v = slots[j] as number | null;
      if (a.bound === undefined || v === null || (v <= a.bound && v >= -a.bound)) continue;
      return `bound_exceeded: ${amountText(a)} is ${v}, outside -${a.bound}..${a.bound}`;
    }
    return undefined;
  }

  /** The initial monitor of a property without its `for each`. */
  private monitor0(i: number): number | Value[] {
    const p = this.service.properties[i].p;
    if (!Semantics.arrayMonitor(p)) return 0;
    if (p.k === "never" || p.k === "at_most") return [p.scope!.k === "per" ? 1 : 0, 0];
    // `always` (F4): one slot per amount, 0 for count and sum, none for first and last
    if (p.k === "always") return [...amountsOf(p.l), ...amountsOf(p.r)].map((a) => (a.op === "count" || a.op === "sum" ? 0 : null));
    return [0, ...this.bindNames[i].map(() => null)];
  }

  /** The initial state, or a runtime_error while computing the initial values. `key`: the instance key of a `per`
   *  component (default "#1"). */
  initial(opts: { key?: Value } = {}): { k: "ok"; state: State } | { k: "runtime_error" } {
    let v: Vars;
    try { v = this.impl.init(); } catch { return { k: "runtime_error" }; }
    const { service, ports } = this;
    const state: State = {
      v,
      mv: ports.map((p) => p.contract.initial),
      ev: ports.map((p) => p.contract.initial),
      ci: ports.map(() => []),
      co: ports.map(() => []),
      last: ports.map(() => null),
      fb: this.faults.map((f) => (f.n === "any" ? -1 : f.n)),
      mon: service.properties.map((pr, i) => {
        const m = this.monitor0(i);
        return pr.forEach ? [0, null, ...(typeof m === "number" ? [m] : m)] : m;
      }),
      goal: service.goals.map(() => 0),
    };
    if (this.keyed) state.cv = ports.map(() => []);
    if (this.opts.per) state.ik = opts.key ?? "#1";
    if (this.dedup) state.dd = [];
    if (ports.some((p) => p.contract.key?.fresh)) state.uk = ports.map(() => []);
    if (this.pure.size) state.px = [];
    if (this.lines.length) state.tl = { h: this.lines.map(() => 0), r: this.lines.map((l) => l.N) };
    if (this.timed) {
      state.now = 0;
      state.tm = this.timers.map(() => null);
      state.tc = service.properties.map((pr) => {
        const p = pr.p;
        if (!isTimed(p)) return [];
        return p.k === "at_most" && p.within !== undefined ? Array.from({ length: p.n }, () => null) : [null];
      });
    }
    const cl = this.clocks;
    if (cl) {
      state.dk = { t: this.dclocks.map(() => -1), h: this.dclocks.map(() => null), ta: this.timers.map(() => null) };
      if (this.opts.dateStart !== undefined) {
        const scale = this.opts.scale ?? 1, { ms, dec } = this.opts.dateStart;
        if (!(ms >= 0 && ms < cl.span)) throw new Error(`the run's first instant is outside ${cl.text().replace(/^runs inside /, "")}`);
        const { t, end } = cl.at(ms);
        state.dk.t = t;
        // (an end is whole ms: the ticks from the start's whole ms to it, less the start's decimals, are exact below 2^53,
        // item4-proof.md 5.7. The ticks of either from the start of the range may be past it)
        const part = Math.round(Number(`0.${dec}`) * scale);
        state.dk.h = end.map((e) => toUnitEnd(e - ms, scale) - part);
      }
    }
    return { k: "ok", state };
  }

  /** The key of a conversation of port `i` as actions and events show it: only on a keyed port, since a port with
   *  `key exchange` or keyed by the instance key has one conversation at a time. */
  private keyProp(i: number, k: Value): { key?: Value } {
    return this.kind[i] === "keyed" ? { key: k } : {};
  }
  /** The conversation of port `i` with key `key`, or -1. */
  convIndex(s: State, i: number, key: Value | undefined): number {
    const cs = s.cv![i];
    if (this.kind[i] === "exchange") return cs.length ? 0 : -1;
    return cs.findIndex((c) => c.k === key);
  }

  /** Item 9, RR-K: the key `k` of port `i` was used by a conversation that closed, so it opens no other. */
  usedKey(s: State, i: number, k: Value | undefined): boolean {
    return !!s.uk && s.uk[i].includes(k!);
  }

  /** Every action enabled in `s`, in the fixed order of docs/spec.md "Search": ports in declaration order, rules in
   *  rule order, queue indexes in order. `values` gives the values a peer may send for a field of each type, and, on
   *  a keyed port, the keys it may open a conversation with. */
  enabled(s: State, values: (t: RType) => Value[]): Action[] {
    const first = this.settleFirst(s);
    if (first) return first;
    const out: Action[] = [];
    // F5b: a run with a date clock starts in any unit of the range, and nothing happens before
    if (s.dk && s.dk.t[0] < 0) return Array.from({ length: this.clocks!.segments }, (_x, unit) => ({ type: "begin", unit }));
    // F6b: each timeline's counter moves forward, or back while its budget lasts
    if (s.tl) {
      this.lines.forEach((l, i) => {
        for (const d of this.opts.moves?.forward ?? [1]) out.push({ type: "move", line: l.name, delta: d });
        if (s.tl!.r[i] > 0) for (const d of [...new Set(this.opts.moves?.back ?? [1, l.R])]) if (d >= 1 && d <= l.R) out.push({ type: "move", line: l.name, delta: -d });
      });
    }
    this.ports.forEach((p, i) => {
      const port = p.name;
      if (this.kind[i] !== "plain") { this.enabledConv(s, i, values, out); return; }
      if (used(s.ci[i]) < p.contract.queue) {
        for (const [dm] of p.contract.trans.get(s.ev[i])!) {
          if (dm[0] !== Semantics.peerSendDir(p)) continue;
          const msg = dm.slice(1);
          const fields = p.contract.messages.get(msg)!.fields;
          for (const vs of product(this.offered(p, dm, fields, values))) out.push({ type: "env_send", port, msg, values: vs });
        }
      }
      if (s.co[i].length) out.push({ type: "env_receive", port });
      if (s.ci[i].length) this.delivers(i, s.ci[i][0], { type: "deliver", port }, out);
      this.unordered(s, i, s.ci[i], s.co[i], {}, out);
      if (this.budget(s, "loss", i) >= 0) {
        s.ci[i].forEach((_m, index) => out.push({ type: "lose", port, queue: "to_component", index }));
        s.co[i].forEach((_m, index) => out.push({ type: "lose", port, queue: "from_component", index }));
      }
      if (this.budget(s, "dup", i) >= 0) {
        s.ci[i].forEach((m, index) => { if (!m.d) out.push({ type: "dup", port, queue: "to_component", index }); });
        s.co[i].forEach((m, index) => { if (!m.d) out.push({ type: "dup", port, queue: "from_component", index }); });
        if (p.provided && s.last[i]) out.push({ type: "resend", port });
      }
    });
    // item 9: the reads a property names, at any state
    this.ports.forEach((p, i) => {
      for (const read of this.readNames[i]) {
        for (const vs of product(this.offered(p, `@${read}`, this.readSent(p, read), values))) out.push({ type: "read", port: p.name, read, values: vs });
      }
    });
    if (this.timed) {
      this.dclocks.forEach((c, i) => { if (s.dk!.t[i] < this.clocks!.last[i]) out.push({ type: "tick", date: c.name }); });
      this.timers.forEach((timer, k) => { if (s.tm![k] !== null) out.push({ type: "timer", timer }); });
      for (const x of this.armedEntries(s)) out.push({ type: "timer", timer: `${x.map}.${x.field}`, key: x.key });
      s.cv?.forEach((cs, i) => cs.forEach((c) => {
        if (c.te === undefined || c.te === null) return;
        for (const x of this.cto[i].get(c.mv)!) out.push({ type: "timeout", port: this.ports[i].name, ...this.keyProp(i, c.k), msg: x.msg });
      }));
    }
    return out;
  }

  /** item 9: what the environment gives with a read: its parameters, and on a port with `from` the sender */
  readSent(p: RPort, read: string): { name: string; type: RType }[] {
    return readFields(p, p.contract.reads!.find((r) => r.name === read)!).filter((f, k, all) => k !== all.length - (p.from ? 2 : 1));
  }
  /** Item 9: the reads a property or a goal names, when `enabled` would list more than `max` choices of their
   *  arguments and senders together (it lists them at once), or more than LISTED_CHOICES whatever `max` is, with the
   *  number reached, or null. */
  readChoicesOver(values: (t: RType) => Value[], max: number): { read: string; count: number } | null {
    let total = 0;
    const names: string[] = [];
    for (const [i, p] of this.ports.entries()) for (const name of this.readNames[i]) {
      total += this.offered(p, `@${name}`, this.readSent(p, name), values).reduce((x, l) => x * l.length, 1);
      names.push(name);
      if (total > Math.min(max, LISTED_CHOICES)) return { read: names.join("', '"), count: total };
    }
    return null;
  }
  /** Item 9: the first read with more than `max` combinations of the parameters whose values are the same in every
   *  state, which every state evaluates, or, for a search that lists the client's choices (`lists`), more than
   *  LISTED_CHOICES of a read that `enabled` lists, with their number, or null. */
  readsFixedOver(max: number, lists = true): { read: string; count: number } | null {
    const named = new Set(lists ? this.readNames.flat() : []);
    for (const r of this.reads.values()) {
      const count = r.params.reduce((x, { type: t }) => (t.k === "opaque" || t.k === "ordered" ? x : x * domainSize(t)), 1);
      if (count > (named.has(r.name) ? Math.min(max, LISTED_CHOICES) : max)) return { read: r.name, count };
    }
    return null;
  }
  /** The values the environment may give each field of event `ev` (`?Msg`, `@Read`) of port `p`: item 9, SN2, of the
   *  sender (the last field) only those `allow` lists (null: a value the caller chooses later, `viz run`). */
  offered(p: RPort, ev: string, fields: { name: string; type: RType }[], values: (t: RType) => Value[]): Value[][] {
    const by = p.from?.allow.find((a) => a.ev === ev)?.by;
    return fields.map((f, k) => (by && by !== "any" && k === fields.length - 1 ? values(f.type).filter((v) => v === null || by.includes(v as string)) : values(f.type)));
  }
  /** Item 9, SN2: `ev` of port `p` with these values comes from a sender `allow` lists. */
  allowed(p: RPort, ev: string, values: Value[]): boolean {
    if (!p.from) return true;
    // allow lists every message and read the component receives (typecheck.ts); what it does not list, a reply that a peer
    // names all the same, nobody may send
    const by = p.from.allow.find((a) => a.ev === ev)?.by;
    return !!by && (by === "any" || by.includes(values[values.length - 1] as string));
  }

  /** A delivery of `m` (the action `a`), and with time, when `m` carries instants, the same message arriving with an
   *  instant outside its window (`late`). A timeline value may be outside at any delivery too (f6b-proof.md, "A rejected
   *  message"): the counter moved while the message was on its way, or the sender read another node. Not for a copy on a `requires` port, which is
   *  discarded; where it comes before its original it is the message, and the original taken late gives as much (docs/design/reorder-takes.md, Lemma R5). */
  private delivers(i: number, m: Msg, a: Action, out: Action[]) {
    out.push(a);
    if (!(m.d && !this.ports[i].provided) && this.ports[i].contract.messages.get(m.m)!.fields.some((f) => (f.type.k === "time" && this.timed) || f.type.k === "timeline")) out.push({ ...a, late: true } as Action);
  }

  /** The out-of-order takes of a queue pair: each message but the first, to the peer and to the component, without those that lead to
   *  nothing new. Under `order none` the order of a queue is read by nothing, so of the messages with one text the first stands for
   *  all (`newTexts`; docs/design/reorder-takes.md, Lemma R3). With a `reorder` budget the order counts: only a message with the text
   *  of the one just before it is left out (`apart`). On a port with a broker index 1 is always listed: what its broker keeps may
   *  depend on whether an answer came in its turn. */
  private unordered(s: State, i: number, toComp: Msg[], fromComp: Msg[], key: { key?: Value }, out: Action[]) {
    if (!this.outOfOrder(s, i)) return;
    const port = this.ports[i].name;
    const takes = this.ports[i].contract.orderNone ? newTexts : (qu: Msg[], f: (index: number) => void) => apart(qu, !!this.brokerOf(port), f);
    takes(fromComp, (index) => out.push({ type: "env_receive", port, ...key, index }));
    takes(toComp, (index) => this.delivers(i, toComp[index], { type: "deliver", port, ...key, index }, out));
  }

  /** The actions of a keyed port: the peer's sends in each open conversation, then its openings (on a keyed port,
   *  with each key that `values` offers and no open conversation has), then per conversation the peer's receive,
   *  the delivery and the faults. */
  private enabledConv(s: State, i: number, values: (t: RType) => Value[], out: Action[]) {
    const p = this.ports[i], port = p.name, kind = this.kind[i];
    const cs = s.cv![i];
    const sends = (st: string, key: { key?: Value; from?: -1 }) => {
      for (const [dm] of p.contract.trans.get(st)!) {
        if (dm[0] !== Semantics.peerSendDir(p)) continue;
        const msg = dm.slice(1);
        const fields = p.contract.messages.get(msg)!.fields;
        for (const vs of product(this.offered(p, dm, fields, values))) out.push({ type: "env_send", port, ...key, msg, values: vs });
      }
    };
    // F9': a conversation kept for a redelivery alone takes no room, and its key may open another
    const open = cs.some(awaits) ? cs.filter((c) => !awaits(c)) : cs;
    for (const c of open) if (this.maySend(s, i, c)) sends(c.ev, this.keyProp(i, c.k));
    if (this.mayOpen(s, i)) {
      const keys = kind === "exchange" ? [null] : kind === "inst" ? [s.ik!] : values(p.contract.key!.type).filter((v) => v !== null && !open.some((c) => c.k === v));
      for (const k of keys) if (this.freeKey(s, i, k)) {
        if (!s.wk?.[i].includes(k)) sends(p.contract.initial, this.keyProp(i, k));
        else if (this.hasKey(s, i, k)) sends(p.contract.initial, { ...this.keyProp(i, k), from: -1 });
      }
    }
    for (const c of cs) if (c.co.length) out.push({ type: "env_receive", port, ...this.keyProp(i, c.k) });
    for (const c of cs) if (c.ci.length && !this.noPlace(s, i, c)) this.delivers(i, c.ci[0], { type: "deliver", port, ...this.keyProp(i, c.k) }, out);
    for (const c of cs) this.unordered(s, i, this.noPlace(s, i, c) ? [] : c.ci, c.co, this.keyProp(i, c.k), out);
    if (this.budget(s, "loss", i) >= 0) {
      for (const c of cs) {
        c.ci.forEach((_m, index) => out.push({ type: "lose", port, ...this.keyProp(i, c.k), queue: "to_component", index }));
        c.co.forEach((_m, index) => out.push({ type: "lose", port, ...this.keyProp(i, c.k), queue: "from_component", index }));
      }
    } else for (const c of cs) c.co.forEach((_m, index) => { if (this.timeEnds(i, c.co, index)) out.push({ type: "lose", port, ...this.keyProp(i, c.k), queue: "from_component", index }); });
    if (this.budget(s, "dup", i) >= 0) {
      for (const c of cs) {
        c.ci.forEach((m, index) => { if (!m.d) out.push({ type: "dup", port, ...this.keyProp(i, c.k), queue: "to_component", index }); });
        c.co.forEach((m, index) => { if (!m.d) out.push({ type: "dup", port, ...this.keyProp(i, c.k), queue: "from_component", index }); });
        if (p.provided && c.last && !this.nameless(i, c)) out.push({ type: "resend", port, ...this.keyProp(i, c.k) });
      }
    }
    for (const c of cs) { // rules 10 and 11 of the broker
      if (this.lateComes(c)) out.push({ type: "env_receive", port, ...this.keyProp(i, c.k), late_ack: "taken" });
      if (this.passesLate(s, i, c)) out.push({ type: "env_receive", port, ...this.keyProp(i, c.k), late_ack: "passed" });
    }
    // F9': a redelivery of the message that the broker keeps, or the end of its deliveries: once nothing of the conversation is on
    // its way, or, at the cost of one `dup`, past what is
    if (this.brokerOf(port)) for (const c of cs) if (!this.nameless(i, c) && this.again(s, i, c)) out.push({ type: "redeliver", port, ...this.keyProp(i, c.k) });
    if (cs.some((c) => this.nameless(i, c))) this.recalls(s, i, open.length, values, out);
    this.backs(s, i, open.length, values, out);
  }

  /** Applies `a` to `s`, which is not changed. `externals` are the results of the handler's external calls, in call
   *  order (only a `deliver` that runs a handler reads them). With `fork`, a `for each` choice beyond `a.watch` gives
   *  need_watch (a search tries both); without, it is false. `follow` chooses the orders in the place of `a.order`.
   *  `passed` (the runtime's alone): how many of the messages waiting on a queue from the component its peer has taken
   *  already, which leaves their room to the handler's sends. Throws if `a` is not enabled in `s`. */
  step(s: State, a: Action, externals: Answers = [], opts: { fork?: boolean; clock?: (n: State) => StepClock; everyOrder?: boolean; lines?: (n: State) => Record<string, LineSym>; follow?: Follow; passed?: (j: number, key: Value | null) => number; uncut?: boolean } = {}): StepResult {
    // the context of an enclosing step, restored at the end: an answering function (PO9) may run another step on this
    // instance, as a runtime adapter that delivers to another entity does
    const outer = { ck: this.ck, lsym: this.lsym, ord: this.ord, seenC: this.seenC, passed: this.passed, uncut: this.uncut };
    const watch = new Watch(a.watch ?? [], !!opts.fork);
    this.ord = new Order(a.order ?? [], !!opts.fork, !!opts.everyOrder, opts.follow);
    // F7: `only if` looks back within the step only
    if (this.onlyIf) this.seenC = this.service.properties.map(() => []);
    this.before = s;
    const n = share(s, this.ownVars);
    this.ck = this.timed ? this.clockFor(n, opts.clock) : null;
    this.lsym = n.tl && opts.lines ? opts.lines(n) : null;
    this.passed = opts.passed;
    this.uncut = !!opts.uncut;
    try {
      let r: StepResult;
      // F5b: the end of a unit comes first: any other step happens before it (u < G); in the last unit, before the end
      // of the range
      const dk = n.dk;
      if (dk && a.type !== "advance" && a.type !== "begin" && a.type !== "tick" && a.type !== "move") {
        if (dk.t[0] < 0) throw new Error(`${a.type}: the run with a date clock has not started`);
        for (let i = 0; i < dk.h.length; i++) {
          if (!this.clock.require(NOW, "<", { base: dk.h[i]!, off: 0 })) {
            // on the concrete clock, a range that ended says so, whichever clock is declared first (the search shows no reason)
            const over = opts.clock ? -1 : this.ended(n), c = this.dclocks[over < 0 ? i : over];
            return { k: "disabled", why: over >= 0 ? `outside_date_range: the range of ${c.name} has ended` : `the unit of ${c.name} ends first` };
          }
        }
      }
      if (a.type === "begin") r = this.begin(n, a.unit);
      else if (a.type === "tick") r = this.tick(n, a.date);
      else if (a.type === "advance") r = this.advance(n, a.ms);
      else if (a.type === "move") r = this.move(n, a.line, a.delta);
      else if (a.type === "timer") r = a.timer.includes(".") ? this.fireEntry(n, a.timer, a.key ?? null, externals, watch) : this.fire(n, a.timer, externals, watch);
      else {
        const i = this.ports.findIndex((p) => p.name === a.port);
        if (i < 0) throw new Error(`no port ${a.port}`);
        if (a.type === "env_send" && !this.allowed(this.ports[i], `?${a.msg}`, a.values)) throw new Error(`env_send ${a.port} ${a.msg}: 'allow' does not list the sender ${JSON.stringify(a.values[a.values.length - 1])}`);
        if (a.type === "read") r = this.read(n, s, i, a, watch);
        else if (a.type === "timeout") r = this.timeout(n, i, a, externals, watch);
        else r = this.kind[i] === "plain" ? this.stepPlain(n, s, i, a, externals, watch) : this.stepConv(n, s, i, a, externals, watch);
      }
      if (r.k === "ok") this.tidy(r.state);
      if (r.k === "ok" && this.service.broker && this.kinds(r.state)) this.tidy(r.state);
      // an amount of an `always` beyond its bound (F4): the message says which
      if (r.k === "violation" && r.kind === "property" && r.message === undefined) {
        const note = this.violationNote(r.state, r.property!);
        if (note) r.message = note;
      }
      return r;
    } catch (e) {
      if (e instanceof NeedWatch) return { k: "need_watch", property: e.property, value: e.value };
      if (e instanceof NeedOrder) return { k: "need_order", n: e.n };
      if (e instanceof NeedTest) return { k: "need_test" };
      if (e instanceof Disabled) return { k: "disabled", why: e.message };
      throw e;
    } finally {
      this.ck = outer.ck;
      this.lsym = outer.lsym;
      this.ord = outer.ord;
      this.seenC = outer.seenC;
      this.passed = outer.passed;
      this.uncut = outer.uncut;
    }
  }

  /** A1 (f9-redelivery-proof.md): the adapter takes from the broker no more messages than the port has places of `max` for, those
   *  on their way counted: the broker sends nothing into `c`, a conversation that the component is not in, while there is none.
   *  (Another delivery of the message that the broker keeps for `c` uses the place of the one before.) */
  private held(s: State, i: number, c: Conv | null): boolean {
    const p = this.ports[i].name;
    return !!this.brokerOf(p) && (!c || (c.o === 0 && !this.spent(p, c))) && s.cv![i].filter((x) => !(x === c && c.rd) && (x.o === 1 || x.ci.length)).length >= this.max(i);
  }
  /** A1: a message for which the port has no place stays with the adapter */
  private noPlace(s: State, i: number, c: Conv): boolean { return c.o === 0 && !!this.brokerOf(this.ports[i].name) && s.cv![i].filter((x) => x.o === 1).length >= this.max(i); }
  /** F9': whether the broker may deliver again, or give up on, the message that it keeps for `c` */
  private again(s: State, i: number, c: Conv): boolean {
    return !!c.rd && ((!c.ci.length && !c.co.length) || this.due(this.ports[i].name, c) || this.budget(s, "dup", i) >= 0) && !this.held(s, i, c);
  }

  /** Rule 9: whether the time of the late `Ack` at `index` of the queue `q` of port `i` may end: the broker took what is before it */
  private timeEnds(i: number, q: Msg[], index: number): boolean { return !!q[index]?.l && (index === 0 || !!this.ports[i].contract.orderNone); }
  /** Rule 10: whether the late `Ack` of the message that the broker keeps for `c` may come after its time ended. (While the message only waits it need
   *  not: Lemma L) */
  private lateComes(c: Conv): boolean { return !!c.rd?.l && !c.rd.g && (c.o === 1 || !!c.ci.length); }
  /** Rule 11: whether the broker may take, at the cost of a `reorder`, the first message from the component before the late `Ack` that was sent before it. (A port with `order none` has no such budget) */
  private passesLate(s: State, i: number, c: Conv): boolean {
    return !!c.rd?.l && !c.rd.g && !!c.co.length && !c.co[0].g && this.budget(s, "reorder", i) >= 0;
  }

  /** The search takes this settlement first, and alone, when nothing can tell when the broker takes it: every other action gives
   *  the same with it before or after (f9-redelivery-proof.md, Lemma T). With a `loss` left, first and alone whether the broker takes the
   *  answer or it is lost: no other action needs to come before. */
  private settleFirst(s: State): Action[] | null {
    if (!this.opts.brokerSearch || !searchHooks.first || this.timed || !this.service.broker) return null;
    for (const [i, p] of this.ports.entries()) {
      if (!this.brokerOf(p.name) || !isDeliver(p) || p.contract.orderNone || this.budget(s, "dup", i) >= 0) continue;
      // (every such conversation: a choice among them by their order would tell two orders apart, which layer B holds for one state)
      const all = s.cv![i].filter((x) => x.o === 0 && !x.ci.length && x.co.length === 1).flatMap((c): Action[] => {
        const at = { port: p.name, ...this.keyProp(i, c.k) }, take: Action = { type: "env_receive", ...at };
        return [take, ...(this.passesLate(s, i, c) ? [{ ...take, late_ack: "passed" as const }] : []),
          ...(c.co[0].l || (c.rd && !c.co[0].g && this.budget(s, "loss", i) >= 0) ? [{ type: "lose" as const, ...at, queue: "from_component" as const, index: 0 }] : [])];
      });
      if (all.length) return all;
    }
    return null;
  }

  // ---- the messages that wait at a broker, in the search (f9-redelivery-proof.md, "What the search forgets")
  /** Whether the peer of keyed port `i` may open a conversation: those that only a broker still has take no room */
  mayOpen(s: State, i: number): boolean { return s.cv![i].filter((c) => !awaits(c)).length < this.room(i) && !this.held(s, i, null); }
  /** Whether a conversation of the key `k`, which no conversation in progress has, may be opened: the broker keeps no message of it, and `key fresh` allows it.
   *  (These three say what a peer may send, for `enabledConv` and for `checkState`: test/broker-ledger.ts compares the two.) */
  private freeKey(s: State, i: number, k: Value): boolean { return !this.usedKey(s, i, k) && !s.cv![i].some((c) => c.k === k && c.rd); }
  /** Whether the peer may send one more message of its own in the conversation `c`, if the contract has one there */
  private maySend(s: State, i: number, c: Conv): boolean { return !c.rd && !this.held(s, i, c) && used(c.ci) < this.ports[i].contract.queue && !this.usedKey(s, i, c.k); }
  /** Whether `c` stands for a waiting message without its key */
  private nameless(i: number, c: Conv): boolean { return this.kind[i] === "keyed" && c.k === null; }
  /** What tells two messages kept without their keys apart */
  private kindText(s: State, i: number, c: Conv): string {
    return JSON.stringify([c.ev, c.rd!.m, c.rd!.a, c.rd!.l ?? 0, c.nk ?? 0, !!c.last, s.dd?.find((r) => r.p === i && r.k === null && r.id === c.rd!.id)?.r.map((m) => m.m) ?? 0]);
  }
  /** Whether a property or a goal has a dead letter of port `port` whose key it does not say. The dead letter of any other key than
   *  the one a `for each` watches is then seen; else nobody sees it. */
  private deadSeen(port: string): boolean {
    const has = (x: unknown): boolean => !!x && typeof x === "object" && (((x as EventRef).msg === "DeadLetter" && (x as EventRef).port === port && (x as EventRef).key === undefined) || Object.values(x).some(has));
    return (this.dead[port] ??= has(this.service.properties.map((q) => q.p)) || has(this.service.goals.map((g) => g.seq)));
  }
  private dead: Record<string, boolean> = Object.create(null);
  /** Whether the search forgets waiting messages of port `i`: of an opaque key, and only where the component never sends first. (A message waits in the
   *  initial state of the protocol, so there the component could send into a conversation that was forgotten: Lemma X.) */
  private forgetsAt(i: number): boolean {
    const p = this.ports[i], bk = this.brokerOf(p.name);
    return !!bk && !!this.opts.brokerSearch && !this.opts.keepWaiting && searchHooks.forget && this.kind[i] === "keyed" && p.contract.key!.type.k === "opaque"
      && ![...p.contract.trans.get(p.contract.initial)!.keys()].some((dm) => dm[0] === Semantics.peerRecvDir(p));
  }
  /** Forgets, after a step, what a waiting message has that nothing else in the state names. When nobody sees its dead letter, the
   *  message itself: it comes back as a new message that has any count of deliveries behind it (`backs`). Else the key and the
   *  opaque and ordered fields: the broker's count stays. Of the messages that are then alike it keeps `many`, and one more for
   *  "more than that". Whether its late `Ack` may still come stays with it, or with the port (`State.wl`). Whether it forgot anything. */
  private kinds(s: State): boolean {
    let any = false;
    this.ports.forEach((p, i) => {
      const cs = s.cv?.[i];
      if (!this.forgetsAt(i) || !cs!.some((c) => awaits(c) && c.k !== null)) return;
      const named = opaqueIn({ ...s, px: null, uk: null, fg: null, dd: null, wk: null, cv: s.cv!.map((x) => x.filter((c) => !awaits(c))) });
      const next = (ev: string, m: string) => p.contract.trans.get(ev)!.get(Semantics.peerSendDir(p) + m);
      const kept: Conv[] = [], kinds: Conv[] = [], count = new Map<string, number>();
      for (const c of cs!) {
        const fields = awaits(c) ? p.contract.messages.get(c.rd!.m)!.fields : [];
        if (!awaits(c) || (c.k !== null && named.has(c.k as string))) { kept.push(c); continue; }
        const rec = s.dd?.find((r) => r.p === i && r.k === c.k && r.id === c.rd!.id);
        if (c.k !== null) {
          any = true;
          if (this.opts.noteForgotten) this.note(s, [c.k, ...c.rd!.a]);
          (s.wk ??= this.ports.map(() => []))[i].push(c.k); // (`tidy` takes it out when nothing has its name)
          if (!this.deadSeen(p.name) && (next(c.ev, c.rd!.m) ?? c.ev) === next(p.contract.initial, c.rd!.m)) {
            if (c.rd!.l && !c.rd!.g) s.wl = this.ports.map((_p, j) => (j === i ? 1 : s.wl?.[j] ?? 0));
            continue;
          }
        }
        const blank = (m: Msg): Msg => ({ ...m, a: m.a.map((v, k) => (named1(fields[k].type) ? null : v)) });
        const d: Conv = c.k === null ? c : { ...c, k: null, rd: blank(c.rd!.g ? body(c.rd!) : c.rd!), last: c.last && blank(c.last) };
        if (rec && c.k !== null) s.dd = s.dd!.map((r) => (r === rec ? { ...r, k: null, r: r.r.map((m) => ({ ...m, a: m.a.map(() => null) })) } : r));
        const id = this.kindText(s, i, d), n = count.get(id) ?? 0;
        if (n > searchHooks.many) continue;
        count.set(id, n + 1);
        kinds.push(d);
      }
      const texts = new Map(kinds.map((c) => [c, this.kindText(s, i, c)]));
      s.cv![i] = [...kept, ...kinds.sort((a, b) => (texts.get(a)! < texts.get(b)! ? -1 : texts.get(a)! > texts.get(b)! ? 1 : 0))];
    });
    return any;
  }
  /** The returns of the messages forgotten whole, each the step of `viz run` with that message. The broker sends it again (`redeliver`; `nk` counts that
   *  delivery, so it is from 2 to `dead_letter N`; without `dead_letter` nothing tells it from a new message). Or, with a `dup`
   *  left, a late copy of it comes (`resend`), also while the port has no place: `nk` is then the count that it waited with, and one more than `N` when its last `Nack` was
   *  taken; `start`: the peer's side was back at the start of the protocol, as after a `Nack`. Each of them also `marked`, when the late `Ack` of a message
   *  forgotten may still come. */
  private backs(s: State, i: number, open: number, values: (t: RType) => Value[], out: Action[]): void {
    const p = this.ports[i], n = this.brokerOf(p.name)?.deadLetter;
    if (!this.forgetsAt(i) || this.deadSeen(p.name) || open >= this.room(i)) return;
    const dup = this.budget(s, "dup", i) >= 0, to = (k: number) => Array.from({ length: k }, (_x, x) => ({ nk: x + 1 })), ways: { type: "redeliver" | "resend"; nk?: number; start?: true; marked?: true }[] = [];
    if (!this.held(s, i, null)) ways.push(...to(n ?? 0).slice(1).map((x) => ({ type: "redeliver" as const, ...x })));
    if (dup) for (const x of n !== undefined ? to(n + 1) : [{}]) {
      if (n === undefined || (x as { nk: number }).nk <= n) ways.push({ type: "resend", ...x });
      if (!isDeliver(p) || (n !== undefined && (x as { nk: number }).nk > n)) ways.push({ type: "resend", ...x, start: true });
    }
    if (s.wl?.[i]) ways.push(...ways.map((w) => ({ ...w, marked: true as const })), ...(n === undefined && !this.held(s, i, null) ? [{ type: "redeliver" as const, marked: true as const }] : []));
    if (!ways.length) return;
    for (const dm of p.contract.trans.get(p.contract.initial)!.keys()) {
      if (dm[0] !== Semantics.peerSendDir(p)) continue;
      const fields = p.contract.messages.get(dm.slice(1))!.fields;
      const bodies = product(this.offered(p, `?${dm.slice(1)}`, fields, values));
      for (const key of this.unwatched(s, i, values)) for (const vs of bodies) for (const way of ways) out.push({ ...way, port: p.name, key, from: -1, msg: dm.slice(1), values: vs });
    }
  }
  /** The keys that a message kept or forgotten may have: a new one, or one in the state that no property watches and no conversation
   *  of the port has. (A property that watches a key names it, and no message with a named key is forgotten.) */
  private unwatched(s: State, i: number, values: (t: RType) => Value[]): Value[] {
    const watched = new Set(s.mon.flatMap((m, j) => (Array.isArray(m) && this.service.properties[j].forEach && m[0] === 1 ? [m[1]] : [])));
    const present = opaqueIn(s), all = values(this.ports[i].contract.key!.type), fresh = all.find((v) => !present.has(v as string));
    return all.filter((v) => v === fresh || (present.has(v as string) && !watched.has(v) && !s.cv![i].some((c) => c.k === v) && (!s.wk?.[i].includes(v) || this.hasKey(s, i, v))));
  }
  /** Whether a place of the type of the keys of port `i` may have the name `k`: false when only places of other types have it. (The
   *  search has one list of names for all the opaque types: f9-redelivery-proof.md, Lemma U.) */
  private hasKey(s: State, i: number, k: Value): boolean {
    const key = this.ports[i].contract.key!.type, mine = (t: RType) => t.k === "opaque" && t.name === (key as { name: string }).name;
    const inMsg = (j: number, m: Msg | null | undefined) => !!m && m.a.some((v, x) => v === k && mine(this.ports[j].contract.messages.get(m.m)!.fields[x].type));
    const has = (x: unknown) => opaqueIn(x).has(k as string);
    if (Object.entries(s.v).some(([name, v]) => has(v) && (typeof v !== "string" || mine(this.varTypes.get(name) ?? key)))) return true;
    if (s.cv!.some((cs, j) => cs.some((c) => (c.k === k && mine(this.ports[j].contract.key?.type ?? key)) || [...c.ci, ...c.co, c.last, c.rd].some((m) => inMsg(j, m))))) return true;
    if ([s.ci, s.co].some((qs) => qs.some((q, j) => q.some((m) => inMsg(j, m)))) || s.last.some((m, j) => inMsg(j, m))) return true;
    return has([s.mon, s.ik, s.dd, s.px]); // (their types are not looked at: a name there is taken for a key's, and the return is then checked)
  }
  /** The returns of the messages kept without their keys. The opaque and ordered fields are any. */
  private recalls(s: State, i: number, open: number, values: (t: RType) => Value[], out: Action[]): void {
    const p = this.ports[i], cs = s.cv![i], seen = new Map<string, number>(), dup = this.budget(s, "dup", i) >= 0;
    cs.forEach((c) => { if (this.nameless(i, c)) { const id = this.kindText(s, i, c); seen.set(id, (seen.get(id) ?? 0) + 1); } });
    const keys = this.unwatched(s, i, values);
    cs.forEach((c, from) => {
      if (!this.nameless(i, c)) return;
      const id = this.kindText(s, i, c), n = seen.get(id);
      if (n === undefined) return;
      seen.delete(id);
      const fields = p.contract.messages.get(c.rd!.m)!.fields, room = open < this.room(i);
      const types = [...((room || this.spent(p.name, c)) && this.again(s, i, c) ? ["redeliver" as const] : []), ...(room && dup && c.last ? ["resend" as const] : [])];
      if (!types.length) return;
      const bodies = product(this.offered(p, `?${c.rd!.m}`, fields, values).map((vs, k) => (named1(fields[k].type) ? vs : [c.rd!.a[k]])));
      for (const type of types) for (const key of keys) for (const vs of bodies) for (const more of n > searchHooks.many ? [false, true] : [false]) out.push({ type, port: p.name, key, from, msg: c.rd!.m, values: vs, ...(more ? { more: true as const } : {}) });
    });
  }
  /** A message kept without its key has its conversation again, with the key `key` and the fields `values`; one forgotten whole has it
   *  with its `nk`-th delivery on the way, or as it waited, before a late copy comes (`backs`). */
  private recall(n: State, i: number, { type, key: k, from, msg, values: vs, nk, more, start, marked }: Omit<Extract<Action, { type: "resend" }>, "type"> & { type: "redeliver" | "resend" }): void {
    const key = k!, values = zeroed(vs!), p = this.ports[i];
    if (this.opts.noteForgotten) this.note(n, [key, ...values]); // (its name is that of a message sent before: no other gets it)
    if (from! < 0) {
      const m: Msg = { m: msg!, a: values, ...(p.dedup ? { id: this.freshId(n) } : {}) };
      const due = type === "resend" && nk !== undefined && nk > this.brokerOf(p.name)!.deadLetter!;
      n.cv![i].push({ k: key, o: 0, mv: p.contract.initial, ev: start ? p.contract.initial : p.contract.trans.get(p.contract.initial)!.get(Semantics.peerSendDir(p) + msg!)!, ci: type === "redeliver" ? [copyOf(m)] : [], co: [], last: { ...m, a: [...m.a], ...(due ? { g: 1 as const } : {}) }, rd: { ...body(m), ...(marked ? { l: 1 as const } : {}) }, ...(nk ? { nk } : {}) });
      return;
    }
    const cs = n.cv![i], f = cs[from!], rec = n.dd?.find((r) => r.p === i && r.k === null && r.id === f.rd!.id);
    const own = more && f.rd!.id !== undefined ? { id: this.freshId(n) } : {}, whole = (m: Msg): Msg => ({ ...m, a: [...values], ...own });
    const c: Conv = { ...f, k: key, ci: [], co: [], rd: whole(f.rd!), last: f.last && whole(f.last) };
    if (more) cs.push(c); else cs[from!] = c;
    if (rec) n.dd = [...n.dd!.filter((r) => more || r !== rec), { ...rec, ...own, k: key }];
  }

  /** Item 9: the client reads the component's state (2.3). The event moves the monitors and the goals; nothing else
   *  changes. */
  private read(n: State, s: State, i: number, a: Extract<Action, { type: "read" }>, watch: Watch): StepResult {
    const p = this.ports[i];
    const r = p.contract.reads?.find((x) => x.name === a.read);
    if (!r || !p.provided) throw new Error(`read ${a.port} ${a.read}: the contract declares no such read`);
    if (!this.allowed(p, `@${a.read}`, a.values)) throw new Error(`read ${a.port} ${a.read}: 'allow' does not list the sender ${JSON.stringify(a.values[a.values.length - 1])}`);
    const args = zeroed(a.values.slice(0, r.params.length));
    let v: Value;
    try { v = this.impl.read!(n.v, a.read, args, n.ik); } catch (e) {
      if (!(e instanceof RuntimeErr)) throw e;
      return { k: "violation", kind: "runtime_error", state: n, events: [], ...readError(this.reads.get(a.read)!, args, e) };
    }
    this.introduce(s, n, i, a, watch);
    const ev: Event = { port: p.name, dir: "@", msg: a.read, values: [...args, v, ...a.values.slice(r.params.length)] };
    const bad = this.observe(n, ev);
    if (bad) return { k: "violation", kind: "property", property: bad, state: n, events: [ev] };
    return { k: "ok", state: n, events: [ev] };
  }

  /** Item 9: the first read that `checkReads` would evaluate in `s` for more than `max` combinations of arguments, with
   *  their number, or null. Only the reads with an opaque or ordered parameter: the combinations of the others are the
   *  same in every state, and are counted once, before the search. With d values to choose from, an opaque parameter
   *  takes one of the d or one new value, and an ordered one of the d or one in each of the d + 1 gaps; a new value is
   *  one more to choose from for the later parameters of its kind. */
  readsOver(s: State, max: number): { read: string; count: number } | null {
    if (!this.growing.length) return null;
    const own = [s.v, s.ik ?? null];
    const present = { opaque: opaqueIn(own).size, ordered: orderedIn(own).length };
    for (const r of this.growing) {
      let count = r.fixed;
      const ways = { opaque: new Map([[present.opaque, 1]]), ordered: new Map([[present.ordered, 1]]) };
      for (const kind of r.kinds) {
        const next = new Map<number, number>();
        for (const [d, n] of ways[kind]) {
          if (d) next.set(d, (next.get(d) ?? 0) + n * d);
          next.set(d + 1, (next.get(d + 1) ?? 0) + n * (kind === "opaque" ? 1 : d + 1));
        }
        ways[kind] = next;
      }
      for (const w of [ways.opaque, ways.ordered]) count *= [...w.values()].reduce((a, b) => a + b, 0);
      if (count > max) return { read: r.read, count };
    }
    return null;
  }

  /** Item 9, 2.3, "Checks on a state": the first read that has no value in `s`, for some value of its parameters, or
   *  null. A read is a function of the variables and the instance key, so its opaque and ordered arguments are chosen
   *  against the values there: each of those, each new value an earlier parameter took, and one more new value (an
   *  ordered one in each gap), which gives every pattern of equality and order. */
  private checkReads(s: State): ({ kind: "runtime_error" } & ReadError) | null {
    if (!this.reads.size) return null;
    const at = JSON.stringify([s.v, s.ik ?? null]);
    if (this.readsDone.has(at)) return null;
    const own = [s.v, s.ik ?? null];
    const opaques = [...opaqueIn(own)], ordereds = orderedIn(own);
    for (const r of this.reads.values()) {
      const args: Value[] = [];
      const go = (k: number): ({ kind: "runtime_error" } & ReadError) | null => {
        if (k === r.params.length) {
          try { this.impl.read!(s.v, r.name, [...args], s.ik); } catch (e) {
            if (!(e instanceof RuntimeErr)) throw e;
            return { kind: "runtime_error", ...readError(r, args, e) };
          }
          return null;
        }
        const t = r.params[k].type;
        const before = (kind: RType["k"]) => args.filter((_a, j) => r.params[j].type.k === kind) as string[];
        let vs: Iterable<Value>;
        if (t.k === "opaque") {
          const present = [...new Set([...opaques, ...before("opaque")])];
          let m = 1;
          while (present.includes(`#${m}`)) m++;
          vs = [...present, `#${m}`];
        } else if (t.k === "ordered") {
          const present = [...new Set([...ordereds, ...before("ordered")])].sort(compare);
          vs = [...present, ...gaps(present, 1).flat()];
        } else vs = everyValue(t);
        for (const v of vs) {
          args.push(v);
          const f = go(k + 1);
          if (f) return f;
          args.pop();
        }
        return null;
      };
      const f = go(0);
      if (f) return f;
    }
    if (this.readsDone.size >= 100_000) this.readsDone.clear();
    this.readsDone.add(at);
    return null;
  }

  /** Time passes by `ms` (concrete clock only). It cannot pass a deadline that must fire first; passing the bound of
   *  an owed `respond … within` is a violation. */
  /** F6b: the counter of a timeline moves forward by any whole amount, or back by at most R, at most N times */
  private move(n: State, line: string, delta: number): StepResult {
    const i = this.lines.findIndex((l) => l.name === line);
    if (i < 0 || !n.tl) throw new Error(`move: the component reads no timeline ${line}`);
    if (!Number.isSafeInteger(delta)) throw new Error(`move ${line}: ${delta} is not a whole amount`);
    if (delta < 0) {
      const l = this.lines[i];
      if (n.tl.r[i] <= 0) return { k: "disabled", why: `${line} has no move back left (back ${l.R} max ${l.N})` };
      if (-delta > l.R) return { k: "disabled", why: `${line} moves back by at most ${l.R}` };
      n.tl.r[i]--;
    }
    // the checker: a move forward by any whole amount, or back by 1 to R, on the zone (its counter stays 0)
    if (this.lsym) {
      if (delta < 0) this.lsym[line].back(this.lines[i].R); else this.lsym[line].forward();
      return { k: "ok", state: n, events: [] };
    }
    const h = n.tl.h[i] + delta;
    if (!Number.isSafeInteger(h)) return { k: "disabled", why: `the counter of ${line} is beyond the exact integers` };
    n.tl.h[i] = h;
    return { k: "ok", state: n, events: [] };
  }
  /** F6b: the counter of each timeline as a handler sees it: a value is an integer, and offsets are integers */
  private lineClocks(n: State): Record<string, HandlerClock> | undefined {
    if (!n.tl) return undefined;
    if (this.lsym) return this.lsym;
    return Object.fromEntries(this.lines.map((l, i) => {
      // exact: a value plus its offset may pass 2^53, so the comparison is on big integers
      const at = (r: TimeRef) => BigInt(r.base === "now" ? n.tl!.h[i] : r.base) + BigInt(r.off);
      const c: HandlerClock = {
        make: (off) => { const v = n.tl!.h[i] + off; if (!Number.isSafeInteger(v) || BigInt(n.tl!.h[i]) + BigInt(off) !== BigInt(v)) throw new Disabled(`now(${l.name}) + ${off} is beyond the exact integers`); return v; },
        test: (a, op, b) => {
          const x = at(a), y = at(b);
          return op === "<" ? x < y : op === "<=" ? x <= y : op === ">" ? x > y : op === ">=" ? x >= y : op === "==" ? x === y : x !== y;
        },
      };
      return [l.name, c];
    }));
  }

  /** On the concrete clock, the first clock of dates whose range has ended at the state's instant, or -1: every step
   *  but the move of a timeline is refused then, and no time is left (0 ms may still pass) */
  ended(s: State): number {
    const dk = s.dk;
    return !dk || dk.t[0] < 0 ? -1 : dk.h.findIndex((h, i) => h! <= s.now! && dk.t[i] >= this.clocks!.last[i]);
  }

  private advance(n: State, ms: number): StepResult {
    const scale = this.opts.scale ?? 1;
    if (!this.timed) throw new Error("advance: the program does not use time");
    const ticks = ticksOf(ms, scale);
    if (!(ms >= 0) || ticks === null) throw new Error(`advance: ${ms} ms is not a whole number of ticks (${scale} per ms)`);
    const target = n.now! + ticks;
    // F5b: the units that end on the way, each at its instant (at one instant, in the clocks' order); time stops at
    // the end of the first range that ends. A boundary that starts no timer and ends no range only moves its clock
    // on, so those are passed at once (`Clocks.pass`): each clock stops short of the boundary that starts a timer or
    // ends its range, which the loop below takes at its instant
    const cl = this.clocks!;
    if (n.dk && n.dk.t[0] >= 0) {
      const dk = n.dk;
      // no boundary step is taken at the end of the first range that ends, nor passed at once (item4-proof.md O4): every
      // clock still shows there the unit that ends, as in the checker, whether a timer waits for the next one or not
      const over = Math.min(...dk.h.map((h, i) => h! + whole(cl.toEnd(i, dk.t[i]), scale))), till = Math.min(target, over - 1);
      this.dclocks.forEach((_c, i) => {
        const h = dk.h[i]!;
        if (h > till) return;
        const to = cl.pass(i, dk.t[i], Math.floor(ticksInMs(till - h, scale)), dk.ta.flatMap((x) => (x !== null && x.c === i ? [x.d] : [])));
        if (to) { dk.t[i] = to.unit; dk.h[i] = h + toUnitEnd(to.ms, scale); }
      });
    }
    while (n.dk && n.dk.t[0] >= 0) {
      const dk = n.dk;
      const at = Math.min(...(dk.h as number[]));
      if (at > target) break;
      const due = this.dclocks.map((_c, i) => i).filter((i) => dk.h[i] === at);
      const last = due.find((i) => dk.t[i] >= cl.last[i]);
      if (last !== undefined) {
        const c = this.dclocks[last];
        if (at < target) throw new Error(`advance ${ms} ms: time cannot pass beyond the end of the range of ${c.name}, @${format(c.n - 1, c)} (outside_date_range)`);
        break;
      }
      n.now = at;
      const to = cl.next(due[0], dk.t[due[0]]);
      this.boundary(n, due[0], to.unit, at + toUnitEnd(to.ms, scale), at);
    }
    n.now = target;
    if (!Number.isSafeInteger(n.now!)) throw new Error(`advance ${ms} ms: the clock would pass 2^53 ticks, beyond which a small step is lost; use fewer decimals of ms or a shorter run`);
    for (const x of this.invariants(n)) {
      if (n.now! - x.h > whole(x.b, scale)) throw new Error(`advance ${ms} ms: time cannot pass beyond the deadline of ${x.what} plus the lag; it must fire first`);
    }
    for (const x of this.alarms(n)) {
      if (n.now! - x.h > whole(x.b, scale)) return { k: "violation", kind: "property", property: x.property, state: n, events: [] };
    }
    return { k: "ok", state: n, events: [] };
  }

  /** F5b: the first date field of message `m` of port `i` outside its window (`D[lo..hi]`, units after now(D) in
   *  `s`), as "field = @date, outside @from .. @to"; null when every date is inside its window, or none */
  outOfWindow(s: State, i: number, m: Msg): string | null {
    const fields = this.ports[i].contract.messages.get(m.m)!.fields;
    for (let k = 0; k < fields.length; k++) {
      const t = fields[k].type;
      if (t.k !== "date" || !t.win || m.a[k] === null) continue;
      const c = this.dclocks.findIndex((x) => x.name === t.name);
      const today = s.dk!.t[c];
      const d = m.a[k] as number;
      if (d < today + t.win.lo || d > today + t.win.hi) {
        const at = (u: number) => (u >= 0 && u < t.n ? `@${format(u, t)}` : `${u - today} units from now(${t.name})`);
        return `${fields[k].name} = @${format(d, t)}, outside ${t.name}[${t.win.lo}..${t.win.hi}] (${at(today + t.win.lo)} .. ${at(today + t.win.hi)})`;
      }
    }
    return null;
  }

  /** On the runtime's clock (F5b): now(D) of every clock, and the end of its unit, from the state's instant. False
   *  when the instant is outside the clocks' ranges (outside_date_range): the step is refused. */
  syncDates(s: State): boolean {
    const cl = this.clocks;
    if (!cl || !s.dk) return true;
    const rel = s.now! - cl.from;
    if (!(rel >= 0 && rel < cl.span)) return false;
    const { t, end } = cl.at(rel);
    s.dk.t = t;
    s.dk.h = end.map((e) => e + cl.from);
    return true;
  }

  /** The checker's start (F5b): the run's first instant is in segment `seg` of the clocks' ranges, which fixes every
   *  now(D); x, the time left in the segment, is any of [0, its length], and each unit ends a constant after it. */
  private begin(n: State, seg: number): StepResult {
    const cl = this.clocks!;
    if (!n.dk || n.dk.t[0] >= 0) throw new Error(`begin: the run has started`);
    if (!(seg >= 0 && seg < cl.segments)) throw new Error(`begin: no segment ${seg}`);
    const { lo, hi, t, end } = cl.segment(seg);
    const x = this.clock.window(0, hi - lo, undefined);
    n.dk.t = t;
    n.dk.h = end.map((e) => {
      const h = this.clock.window(e - hi, e - lo, undefined);
      if (!this.clock.require({ base: h, off: 0 }, "==", { base: x, off: e - hi })) throw new Error(`internal error: begin: the end of a unit is not fixed by the start`);
      return h;
    });
    return { k: "ok", state: n, events: [] };
  }
  /** A unit of clock `date` ends (F5b): urgent, it is due at its instant, after the units of the clocks before it that
   *  end at the same instant; at the end of a range, nothing more happens. */
  private tick(n: State, date: string): StepResult {
    const i = this.dclocks.findIndex((c) => c.name === date);
    const c = this.dclocks[i];
    if (!c || !n.dk || n.dk.t[0] < 0 || n.dk.t[i] >= this.clocks!.last[i]) throw new Error(`tick: no unit of ${date} ends`);
    if (!this.clock.require(NOW, ">=", { base: n.dk.h[i]!, off: 0 })) return { k: "disabled", why: `the unit of ${c.name} has not ended` };
    for (let k = 0; k < this.dclocks.length; k++) {
      if (k === i || (k > i && n.dk.t[k] < this.clocks!.last[k])) continue;
      if (!this.clock.require(NOW, "<", { base: n.dk.h[k]!, off: 0 })) return { k: "disabled", why: k < i ? `the unit of ${this.dclocks[k].name} ends first` : `outside_date_range: the range of ${this.dclocks[k].name} has ended` };
    }
    const to = this.clocks!.next(i, n.dk.t[i]);
    this.boundary(n, i, to.unit, this.clock.make(to.ms), this.clock.make(0));
    return { k: "ok", state: n, events: [] };
  }
  /** Unit `unit` of clock `i`, the next one that is not empty, begins at instant `now` (a handle) and ends at `end`: the
   *  timers waiting for it, or for an empty unit before it, start, due now (item4-proof.md 5.2 (1)). */
  private boundary(n: State, i: number, unit: number, end: number, now: number) {
    const dk = n.dk!;
    dk.t[i] = unit;
    dk.h[i] = end;
    dk.ta.forEach((x, k) => { if (x !== null && x.c === i && x.d <= dk.t[i]) { n.tm![k] = now; dk.ta[k] = null; } });
  }

  /** The timer `m.t` of the entry of `key` fires (F3): it is disarmed and `on m[k].t` runs with `k` = key. */
  private fireEntry(n: State, timer: string, key: Value, externals: Answers, watch: Watch): StepResult {
    const [map, field] = timer.split(".");
    if (!this.entryTimers.some((t) => t.map === map && t.field === field)) throw new Error(`no timer ${timer}`);
    const e = (n.v[map] as MapValue).find((x) => x[0] === key);
    const h = e ? e[1][field] : null;
    if (h === null || h === undefined) throw new Error(`timer ${map}[${shownValue(key)}].${field} is not armed`);
    if (!this.clock.require(NOW, ">=", { base: h as number, off: 0 })) return { k: "disabled", why: `timer ${map}[${shownValue(key)}].${field} is not due` };
    // the variables may be shared with the step's input (share): the entry is written in a copy
    if (this.ownVars) {
      n.v = copyJson(n.v) as Vars;
      (n.v[map] as MapValue).find((x) => x[0] === key)![1][field] = null;
    } else e![1][field] = null;
    return this.handle(n, [], { timer, key }, null, externals, watch);
  }

  /** Timer `timer` fires: its handler runs (F5). */
  private fire(n: State, timer: string, externals: Answers, watch: Watch): StepResult {
    const k = this.timers.indexOf(timer);
    if (k < 0 || n.tm![k] === null) throw new Error(`timer ${timer} is not armed`);
    if (!this.clock.require(NOW, ">=", { base: n.tm![k]!, off: 0 })) return { k: "disabled", why: `timer ${timer} is not due` };
    n.tm![k] = null;
    return this.handle(n, [], { timer }, null, externals, watch);
  }

  /** A contract timeout of port `i` fires (F5): the conversation closes on the component's side, and what is still in
   *  flight on it is discarded; the runtime delivers the timeout's message to the handler. */
  private timeout(n: State, i: number, a: Extract<Action, { type: "timeout" }>, externals: Answers, watch: Watch): StepResult {
    const p = this.ports[i];
    if (this.kind[i] === "plain") throw new Error(`timeout ${a.port}: the port has no conversations, and no timeouts`);
    const key = this.kind[i] === "exchange" ? null : this.kind[i] === "inst" ? n.ik! : a.key;
    const ci = n.cv![i].findIndex((c) => c.te !== undefined && c.te !== null && (this.kind[i] === "exchange" || c.k === key));
    if (ci < 0) throw new Error(`timeout ${a.port}: no conversation waits for a timeout`);
    const c = n.cv![i][ci];
    const x = this.cto[i].get(c.mv)?.find((t) => t.msg === a.msg);
    if (!x) throw new Error(`timeout ${a.port} ${a.msg}: state '${c.mv}' has no such timeout`);
    if (!this.clock.require(NOW, ">=", { base: c.te!, off: x.d })) return { k: "disabled", why: `the timeout is not due` };
    if (this.brokerOf(p.name)) { c.o = 0; c.mv = p.contract.initial; delete c.te; delete c.gu; } else n.cv![i].splice(ci, 1);
    const recv: Event = { port: p.name, dir: "?", msg: a.msg, values: [], ...this.keyProp(i, c.k) };
    const vprop = this.observe(n, recv);
    if (vprop) return { k: "violation", kind: "property", property: vprop, state: n, events: [recv] };
    if (!this.impl.hasHandler(p.name, a.msg)) return { k: "violation", kind: "missing_handler", state: n, events: [recv] };
    return this.handle(n, [recv], { port: p.name, msg: a.msg, args: [], i, key: this.kind[i] !== "exchange" ? c.k : undefined }, null, externals, watch);
  }

  private stepPlain(n: State, s: State, i: number, a: Exclude<Action, { type: "advance" | "timer" | "timeout" | "begin" | "tick" | "move" | "read" }>, externals: Answers, watch: Watch): StepResult {
    const p = this.ports[i];
    const q = (queue: Queue) => (queue === "to_component" ? n.ci[i] : n.co[i]);
    switch (a.type) {
      case "env_send": { // rule 1
        const to = p.contract.trans.get(n.ev[i])!.get(Semantics.peerSendDir(p) + a.msg);
        if (!to || used(n.ci[i]) >= p.contract.queue) throw new Error(`env_send ${a.port} ${a.msg} is not enabled`);
        const m: Msg = { m: a.msg, a: zeroed(a.values) };
        if (p.dedup) m.id = this.freshId(n);
        n.ci[i].push(m);
        n.ev[i] = to;
        if (p.provided) n.last[i] = { ...m, a: [...m.a] };
        this.introduce(s, n, i, a, watch);
        return { k: "ok", state: n, events: [] };
      }
      case "env_receive": { // rule 2
        if (!n.co[i].length) throw new Error(`env_receive ${a.port}: the queue from the component is empty`);
        const m = this.take(n, i, n.co[i], a.index, "env_receive");
        if (m.d && !p.provided && p.contract.idempotent.has(m.m)) return { k: "ok", state: n, events: [], outcome: "discarded" };
        const to = p.contract.trans.get(n.ev[i])!.get(Semantics.peerRecvDir(p) + m.m);
        if (!to) return { k: "ok", state: n, events: [], outcome: "ignored" };
        n.ev[i] = to;
        return { k: "ok", state: n, events: [], outcome: "received" };
      }
      case "deliver": return this.deliver(n, i, null, a, externals, watch);
      case "lose": { // rule 6
        const qu = q(a.queue);
        const b = this.budget(n, "loss", i);
        if (b < 0 || a.index < 0 || a.index >= qu.length) throw new Error(`lose ${a.port} is not enabled`);
        orphan(qu, qu.splice(a.index, 1)[0], p.provided);
        this.spend(n, b);
        return { k: "ok", state: n, events: [] };
      }
      case "dup": { // rule 7
        const qu = q(a.queue);
        const m = qu[a.index];
        const b = this.budget(n, "dup", i);
        if (b < 0 || !m || m.d) throw new Error(`dup ${a.port} is not enabled`);
        // on a requires port a copy is told apart from its original by id: the first copy gives the message one
        if (!p.provided && m.id === undefined) qu[a.index] = { ...m, id: this.freshId(n) };
        qu.push(copyOf(qu[a.index]));
        this.spend(n, b);
        return { k: "ok", state: n, events: [] };
      }
      case "resend": { // rule 8
        const lm = n.last[i];
        const b = this.budget(n, "dup", i);
        if (b < 0 || !p.provided || !lm) throw new Error(`resend ${a.port} is not enabled`);
        n.ci[i].push(copyOf(lm));
        this.spend(n, b);
        return { k: "ok", state: n, events: [] };
      }
      case "redeliver": throw new Error(`redeliver ${a.port}: the broker's freedoms are on keyed ports only`);
    }
  }

  /** The rules on a keyed port: the same as on a plain one, within the conversation the action names. A peer's
   *  message with a key no conversation has opens one. */
  private stepConv(n: State, s: State, i: number, a: Exclude<Action, { type: "advance" | "timer" | "timeout" | "begin" | "tick" | "move" | "read" }>, externals: Answers, watch: Watch): StepResult {
    const p = this.ports[i], kind = this.kind[i];
    const key = kind === "exchange" ? null : kind === "inst" ? n.ik! : a.key;
    if (kind === "keyed" && (key === undefined || key === null)) throw new Error(`${a.type} ${a.port}: a keyed port needs 'key'`);
    if (kind === "inst" && a.key !== undefined && a.key !== n.ik) throw new Error(`${a.type} ${a.port}: the key of this instance is ${JSON.stringify(n.ik)}`);
    const cs = n.cv![i];
    let ci = this.convIndex(n, i, key);
    if ((a.type === "redeliver" || a.type === "resend") && a.from !== undefined) { // a message kept without its key comes back
      this.recall(n, i, a);
      if (a.from < 0 && a.type === "redeliver") return { k: "ok", state: n, events: [] };
      return this.stepConv(n, s, i, { type: a.type, port: a.port, key: a.key }, externals, watch);
    }
    if (a.type === "env_send" && this.usedKey(n, i, key)) throw new Error(`env_send ${a.port}: a conversation of the key ${shownValue(key)} closed, and 'key fresh' opens no other with it`);
    if (a.type === "env_send" && ci < 0) { // a new conversation
      if (n.wk?.[i].includes(key!) && a.from === undefined) throw new Error(`internal error: env_send ${a.port}: the search forgot a message of the key ${shownValue(key)}`);
      if (cs.filter((c) => !awaits(c)).length >= this.room(i)) throw new Error(`env_send ${a.port}: no room for another conversation`);
      cs.push({ k: key!, o: 0, mv: p.contract.initial, ev: p.contract.initial, ci: [], co: [], last: null });
      ci = cs.length - 1;
    }
    if (ci < 0) throw new Error(`${a.type} ${a.port}: no conversation ${shownValue(key)}`);
    const c = cs[ci];
    const q = (queue: Queue) => (queue === "to_component" ? c.ci : c.co);
    switch (a.type) {
      case "env_send": { // rule 1
        const to = p.contract.trans.get(c.ev)!.get(Semantics.peerSendDir(p) + a.msg);
        if (!to || c.rd || used(c.ci) >= p.contract.queue || this.held(n, i, c)) throw new Error(`env_send ${a.port} ${a.msg} is not enabled`);
        const m: Msg = { m: a.msg, a: zeroed(a.values) };
        if (p.dedup) m.id = this.freshId(n);
        c.ci.push(m);
        c.ev = to;
        if (this.brokerOf(p.name)) { c.rd = body(m); if (this.brokerOf(p.name)!.deadLetter !== undefined) c.nk = 1; }
        if (p.provided) c.last = { ...m, a: [...m.a] };
        this.introduce(s, n, i, a, watch);
        return { k: "ok", state: n, events: [] };
      }
      case "env_receive": { // rule 2
        if (a.late_ack === "taken") { // rule 10 of the broker
          if (!this.lateComes(c)) throw new Error(`env_receive ${a.port}: no late Ack may come`);
          gone(c);
          c.ev = p.contract.trans.get(c.ev)!.get(Semantics.peerRecvDir(p) + "Ack") ?? p.contract.initial;
          return { k: "ok", state: n, events: [], outcome: "received" };
        }
        if (!c.co.length) throw new Error(`env_receive ${a.port}: the queue from the component is empty`);
        const past = a.late_ack === "passed";
        if (past) {
          if (!this.passesLate(n, i, c)) throw new Error(`env_receive ${a.port}: no late Ack is before the message`);
          this.spend(n, this.budget(n, "reorder", i));
        }
        const m = this.take(n, i, c.co, a.index, "env_receive");
        if (m.g) return { k: "ok", state: n, events: [], outcome: "ignored" };
        // rule 11 of the broker: in order, the late Ack before this message does not come any more
        if (c.rd?.l && !past && !a.index && !p.contract.orderNone) c.rd = settles(m.m) && !m.d ? body(c.rd) : { ...c.rd, g: 1 };
        if (c.rd && this.brokerOf(p.name)) {
          const nx = p.contract.trans.get(c.ev)!.get(Semantics.peerRecvDir(p) + m.m);
          if (m.m === "Ack") { gone(c); if (!nx) c.ev = p.contract.initial; }
          else if (m.m === "Nack" && this.spent(p.name, c)) { // F9': the last one: the broker gives up on the message, at any later time (`redeliver`)
            const { rd, nk } = c;
            gone(c);
            Object.assign(c, { rd: body(rd), nk: nk! + 1, ev: p.contract.initial });
            return { k: "ok", state: n, events: [], outcome: "received" };
          }
        }
        if (m.d && !p.provided && p.contract.idempotent.has(m.m)) return { k: "ok", state: n, events: [], outcome: "discarded" };
        const to = p.contract.trans.get(c.ev)!.get(Semantics.peerRecvDir(p) + m.m);
        if (!to) return { k: "ok", state: n, events: [], outcome: "ignored" };
        c.ev = to;
        return { k: "ok", state: n, events: [], outcome: "received" };
      }
      case "deliver": return this.deliver(n, i, ci, a, externals, watch);
      case "lose": { // rule 6
        const qu = q(a.queue);
        const late = this.timeEnds(i, qu, a.index); // rule 9 of the broker: it costs no `loss` (no message to the component has the mark)
        if (late && c.rd) c.rd = { ...body(c.rd), l: 1 };
        const b = late ? -1 : this.budget(n, "loss", i);
        if ((b < 0 && !late) || a.index < 0 || a.index >= qu.length) throw new Error(`lose ${a.port} is not enabled`);
        orphan(qu, qu.splice(a.index, 1)[0], p.provided);
        this.spend(n, b);
        return { k: "ok", state: n, events: [] };
      }
      case "dup": { // rule 7
        const qu = q(a.queue);
        const m = qu[a.index];
        const b = this.budget(n, "dup", i);
        if (b < 0 || !m || m.d) throw new Error(`dup ${a.port} is not enabled`);
        // on a requires port a copy is told apart from its original by id: the first copy gives the message one
        if (!p.provided && m.id === undefined) qu[a.index] = { ...m, id: this.freshId(n) };
        // (nothing tells the broker a copy that the network made of an answer from the answer: it has no id)
        qu.push(copyOf(p.provided && a.queue === "from_component" ? { m: m.m, a: m.a } : qu[a.index]));
        if (qu[a.index].g) qu.at(-1)!.g = 1;
        this.spend(n, b);
        return { k: "ok", state: n, events: [] };
      }
      case "resend": { // rule 8
        const b = this.budget(n, "dup", i);
        if (b < 0 || !p.provided || !c.last) throw new Error(`resend ${a.port} is not enabled`);
        c.ci.push(copyOf(c.last));
        if (c.last.g) c.ci.at(-1)!.g = 1;
        this.spend(n, b);
        return { k: "ok", state: n, events: [] };
      }
      case "redeliver": { // F9: a copy of the unacknowledged message; outside the protocol, it is rejected (rule 4)
        if (!this.brokerOf(p.name) || !this.again(n, i, c)) throw new Error(`redeliver ${a.port} is not enabled`);
        if ((c.ci.length || c.co.length) && !this.due(p.name, c)) this.spend(n, this.budget(n, "dup", i));
        if (this.spent(p.name, c)) { // F9': the N deliveries are used, and the broker saw no Ack of any
          const dead = this.giveUp(i, c, this.keyProp(i, c.k));
          const vd = this.observe(n, dead);
          return vd ? { k: "violation", kind: "property", property: vd, state: n, events: [dead] } : { k: "ok", state: n, events: [dead] };
        }
        if (c.nk !== undefined) c.nk++;
        c.ci.push(copyOf(c.rd!));
        // the broker sent it again: its side of the protocol moves as for a send, if it can (after a Nack it is back
        // where the message may be sent), so that it does not also send the message anew
        const to = p.contract.trans.get(c.ev)!.get(Semantics.peerSendDir(p) + c.rd!.m);
        if (to) c.ev = to;
        return { k: "ok", state: n, events: [] };
      }
    }
  }

  /** Rules 3, 4 and 5 on port `i` of `n`, a copy of the state that this changes; `ci` is the conversation, on a keyed
   *  port. On a keyed port, a conversation the component has not taken part in yet opens here, unless the port has
   *  `max` conversations open: the message is then refused, and the event is `port~Refused`. On a `dedup` port, a
   *  copy of a message already handled is answered with the replies recorded for it. */
  private deliver(n: State, i: number, ci: number | null, a: Extract<Action, { type: "deliver" }>, externals: Answers, watch: Watch): StepResult {
    const p = this.ports[i];
    const conv = ci === null ? null : n.cv![i][ci];
    const queue = conv ? conv.ci : n.ci[i];
    const key = conv ? this.keyProp(i, conv.k) : {};
    if (!queue.length) throw new Error(`deliver ${p.name}: the queue to the component is empty`);
    const m = this.take(n, i, queue, a.index, "deliver");
    const head = m;
    if (head.d && !p.provided) { // rule 3
      return { k: "ok", state: n, events: [], outcome: "discarded" };
    }
    const bk = conv && this.brokerOf(p.name);
    const fields = p.contract.messages.get(m.m)!.fields, lineFields = fields.some((f) => f.type.k === "timeline");
    // F6b: the runtime checks a timeline value before it looks for a record; the record of a request (item 9) comes first
    if (a.late && lineFields && !isRR(p)) return { k: "ok", state: n, events: [], outcome: "rejected" };
    if (p.dedup && head.id !== undefined) {
      const rec = n.dd!.find((r) => r.p === i && r.k === (conv ? conv.k : null) && r.id === head.id);
      if (rec) {
        // item 9: a copy of a request changes nothing: the peer took the reply when it was sent (RR-S), or was
        // returned to its state when the request was refused (RR-R)
        if (isRR(p)) return { k: "ok", state: n, events: [], outcome: "replayed" };
        for (const x of rec.r) {
          // (the `Ack` of a later step that is still on its way and this one are one answer: rule 12 of the broker)
          (conv ? conv.co : n.co[i]).push(copyOf(bk && x.m === "Ack" && conv.co.some((y) => y.id === rec.id) ? { ...x, id: rec.id } : x));
          if (m.g) conv!.co.at(-1)!.g = 1;
        }
        return { k: "ok", state: n, events: [], outcome: "replayed" };
      }
    }
    /** item 9, RR-R: a request of a request/response port that is refused returns the peer to the state the component
     *  is in, and its record answers a copy with the same refusal */
    const refused = () => {
      if (!isRR(p) || !p.provided) return;
      if (conv) conv.ev = conv.mv; else n.ev[i] = n.mv[i];
      n.dd!.push({ p: i, k: conv ? conv.k : null, id: head.id!, r: [] });
    };
    // with time: the runtime checks each instant against its window after arrival, and rejects the message otherwise
    const timeFields = this.timed && fields.some((f) => f.type.k === "time");
    if (a.late) {
      if (!timeFields && !lineFields) throw new Error(`deliver ${p.name} late: ${m.m} has no instant and no timeline value`);
      refused();
      return { k: "ok", state: n, events: [], outcome: "rejected" };
    }
    // F5b: the runtime checks each date against its window when the message arrives, and rejects the message otherwise
    if (this.outOfWindow(n, i, m)) { refused(); return { k: "ok", state: n, events: [], outcome: "rejected" }; }
    const to = p.contract.trans.get(conv ? conv.mv : n.mv[i])!.get(Semantics.peerSendDir(p) + m.m);
    if (!to) { refused(); return { k: "ok", state: n, events: [], outcome: "rejected" }; } // rule 4
    // the arguments in this step's own array: the message is shared with the step's input (`share`), and the array
    // goes to the handler (a host's `run` may write into its `args`) and into the receive event the step returns.
    // -0 is 0 there, as the copy of the whole state made it before (a caller of Runtime.receive may pass -0).
    let args: Value[] = m.a.map((y) => (y === 0 ? 0 : y));
    if (timeFields) {
      let t = 0;
      args = fields.map((f, k) => f.type.k === "time" ? this.clock.window(f.type.lo!, f.type.hi!, a.times?.[t++]) : args[k]);
    }
    if (n.tl && fields.some((f) => f.type.k === "timeline")) {
      // F6b: a timeline value takes its value in its window from now(H) when the message arrives
      let t = 0;
      args = fields.map((f, k) => {
        if (f.type.k !== "timeline") return args[k];
        const w = f.type.win!;
        if (this.lsym) return this.lsym[(f.type as { name: string }).name].window(w.lo, w.hi);
        const o = a.lines?.[t++] ?? w.lo;
        if (!Number.isSafeInteger(o) || o < w.lo || o > w.hi) throw new Disabled(`the offset ${o} of field '${f.name}' is outside its window ${f.type.name}[${w.lo}..${w.hi}]`);
        const h = n.tl!.h[this.lines.findIndex((l) => l.name === (f.type as { name: string }).name)];
        if (BigInt(h) + BigInt(o) > BigInt(Number.MAX_SAFE_INTEGER) || BigInt(h) + BigInt(o) < BigInt(Number.MIN_SAFE_INTEGER)) throw new Disabled(`field '${f.name}' would be now(${(f.type as { name: string }).name}) + ${o}, beyond the exact integers`);
        return h + o;
      });
    }
    const events: Event[] = [];
    if (conv && conv.o === 0 && n.cv![i].filter((c) => c.o === 1).length >= this.max(i)) {
      const ev: Event = { port: p.name, dir: "~", msg: "Refused", values: [], ...key };
      events.push(ev);
      const vprop = this.observe(n, ev);
      if (vprop) return { k: "violation", kind: "property", property: vprop, state: n, events };
      refused();
      return { k: "ok", state: n, events, outcome: "refused" };
    }
    // rule 5
    if (conv) { conv.o = 1; this.enter(conv, i, to); } else n.mv[i] = to;
    // F9: the broker keeps the message until the component acknowledges it
    if (conv && bk) {
      if (m.g) conv.gu = 1; else { delete conv.gu; if (conv.rd?.g) conv.rd = body(conv.rd); }
    }
    const recv: Event = { port: p.name, dir: "?", msg: m.m, values: args, ...key };
    events.push(recv);
    const vprop = this.observe(n, recv);
    if (vprop) return { k: "violation", kind: "property", property: vprop, state: n, events };
    if (!this.impl.hasHandler(p.name, m.m)) return { k: "violation", kind: "missing_handler", state: n, events };
    return this.handle(n, events, { port: p.name, msg: m.m, args, i, key: conv && this.kind[i] !== "exchange" ? conv.k : undefined }, p.dedup && m.id !== undefined ? { id: m.id, k: conv ? conv.k : null, conv } : null, externals, watch);
  }

  /** The component's side of conversation `c` of port `i` enters state `to`: with time, a timeout toward the
   *  component from `to` is armed from now (F5). */
  private enter(c: Conv, i: number, to: string) {
    c.mv = to;
    if (!this.timed) return;
    if (this.cto[i].has(to)) c.te = this.clock.make(0);
    else delete c.te;
  }

  /** Runs a handler (rule 5.3 to 5.5) on `n`, after its receive event (in `events`): a message's, with its port,
   *  arguments and conversation key, or a timer's. `rec`: the record to keep on a `dedup` port. */
  private handle(n: State, events: Event[], what: { port: string; msg: string; args: Value[]; i: number; key?: Value } | { timer: string; key?: Value },
    rec: { id: number; k: Value; conv: Conv | null } | null, externals: Answers, watch: Watch): StepResult {
    const timer = "timer" in what;
    const i = timer ? -1 : what.i;
    let idx = 0;
    const calls: Call[] = [];
    // F7: where each call falls among the sends (the number of sends before it)
    const callAt: number[] = [];
    // F7: the memo of the pure externals, and the results this handler adds
    const memo: readonly Memo[] = n.px ?? [], added: Memo[] = [];
    // PO9, Q2: an index of the memo by external and arguments, made at the first pure call; the list keeps its order. A run
    // that keeps the whole memo has the index of a long one from step to step
    const past = this.pastOf(n);
    let index: Map<string, boolean> | null = null;
    const remember = (name: string, args: Value[], r: boolean) => {
      added.push({ n: name, a: [...args], r });
      index!.set(memoKey(name, args), r);
    };
    let need = null as { name: string; args: Value[] } | null;
    let cut = false;
    let out: { vars: Vars; sends: Send[]; timers?: TimerOp[] };
    const ord = this.ord;
    // the values `new` made, and the `for each` monitors that start watching one of them. `new` avoids the values of the
    // state before the step, not of `n`: the message has left its queue in `n`, and the conversation of a timeout is gone,
    // and the handler holds their values
    const made = new Set<string>(), before = this.before!;
    const watched: { i: number; v: Value }[] = [];
    const fresh = (type: string): Value => {
      const v = this.opts.fresh ? this.opts.fresh(type, made.size) : this.freshValue(before, made);
      made.add(String(v));
      ord?.follow?.made(v);
      this.service.properties.forEach((pr, j) => {
        if (!pr.forEach || pr.forEach.type.k !== "opaque" || pr.forEach.type.name !== type) return;
        if ((n.mon[j] as Value[])[0] === 1 || watched.some((w) => w.i === j)) return;
        if (watch.next(pr.name, v)) watched.push({ i: j, v });
      });
      return v;
    };
    try {
      const ctx = { ...(what.key !== undefined ? { key: what.key } : {}), ...(n.ik !== undefined ? { inst: n.ik } : {}), fresh, ...(this.ck ? { clock: this.ck } : {}), ...(ord && ord.chooses ? { pick: (k: number, left: readonly Value[]) => ord.next(k, left), everyOrder: ord.every } : {}), ...(n.dk ? { today: Object.fromEntries(this.dclocks.map((c, i) => [c.name, n.dk!.t[i]])) } : {}), ...(n.tl ? { lines: this.lineClocks(n) } : {}) };
      out = this.impl.run(n.v, timer ? what.timer : what.port, timer ? "" : what.msg, timer ? [] : what.args, (name, args, at) => {
        const pure = this.pure.has(name);
        if (pure && !index) {
          index = new Map();
          if (!past) for (const m of memo) { const k = memoKey(m.n, m.a); if (!index.has(k)) index.set(k, m.r); }
        }
        const called = pure ? memoKey(name, args) : "", hit = pure ? index!.get(called) ?? past?.index.get(called) : undefined;
        if (hit !== undefined) { calls.push({ name, args: [...args], result: hit, memo: true }); callAt.push(at ?? 0); return hit; }
        if (typeof externals === "function") {
          // `viz run` and the runtime: the call is answered where it is made, with no bound (PO9, Q2)
          // a host's answer of -0 is 0 before it is returned, recorded or memoized, as in a message (`zeroed`, PO17 V6)
          const r0 = externals(name, [...args]);
          const r = ((r0 as unknown) === 0 ? 0 : r0) as boolean;
          calls.push({ name, args: [...args], result: r });
          callAt.push(at ?? 0);
          if (pure) remember(name, args, r);
          return r;
        }
        if (idx < externals.length) {
          const r0 = externals[idx++];
          const r = ((r0 as unknown) === 0 ? 0 : r0) as boolean;
          calls.push({ name, args: [...args], result: r });
          callAt.push(at ?? 0);
          if (pure) remember(name, args, r);
          return r;
        }
        need = { name, args };
        // D6 (PO9): a search lists at most 12 results of one run; the run that needs a 13th is cut
        if (externals.length >= MAX_EXTERNAL_CALLS && !this.uncut) cut = true;
        throw new NeedChoice();
      }, ctx);
    } catch (e) {
      if (e instanceof NeedWatch || e instanceof NeedOrder || e instanceof NeedTest || e instanceof Disabled || e instanceof ClockStop || e instanceof AnswerStop) throw e;
      if (e instanceof NeedChoice && need) return cut ? { k: "cut", name: need.name, args: need.args, calls } : { k: "need_external", name: need.name, args: need.args };
      return { k: "violation", kind: "runtime_error", state: n, events, calls, message: (e as Error).message, ...(e instanceof RuntimeErr && e.where ? { where: e.where } : {}), ...errorCode(codedOf(e)) };
    }
    // `n` is this step's own copy (share), and nothing reads it after the handler but through `done` (every caller
    // returns the result of `handle` as it is)
    const done = n;
    done.v = out.vars;
    if (done.px && added.length) done.px = this.opts.keepMemo ? Past.extend(memo, added) : memo.concat(added);
    for (const w of watched) { const mon = done.mon[w.i] as Value[]; mon[0] = 1; mon[1] = w.v; }
    // the timer statements, in order: a deadline already past fires at once, within the lag
    for (const op of out.timers ?? []) {
      const k = this.timers.indexOf(op.timer);
      if (done.dk) done.dk.ta[k] = null;
      if ("cancel" in op) { done.tm![k] = null; continue; }
      if ("date" in op) {
        // F5b: a date not after now(D) is due now; a later one waits for its unit
        const c = this.dclocks.findIndex((x) => x.name === op.clock);
        if (op.date <= done.dk!.t[c]) done.tm![k] = this.clock.make(0);
        else if (this.opts.epoch) done.tm![k] = this.clock.make(unitStart(op.date, this.dclocks[c]) - done.now!);
        else { done.tm![k] = null; done.dk!.ta[k] = { c, d: op.date }; }
        continue;
      }
      const at = op.at;
      if (at.base === "now") done.tm![k] = this.clock.make(Math.max(at.off, 0));
      else {
        // `start T at t` takes a stored instant without a duration (the typechecker refuses `t + D` there)
        if (at.off !== 0) throw new Error(`internal error: 'start ${op.timer} at' a stored instant plus ${at.off} ms`);
        done.tm![k] = this.clock.test(at, "<=", NOW) ? this.clock.make(0) : at.base;
      }
    }
    const replies: Msg[] = [];
    // F7: the outcome events of the calls, in order with the sends: a call before send k is observed before it
    let nextCall = 0;
    const outcomes = (upTo: number): string | null => {
      for (; nextCall < calls.length && callAt[nextCall] <= upTo; nextCall++) {
        const c = calls[nextCall];
        const vp = this.observe(done, { port: c.name, dir: "is", msg: String(c.result), values: c.args });
        if (vp) { nextCall++; return vp; }
      }
      return null;
    };
    for (const [k, snd] of out.sends.entries()) {
      const vo = outcomes(k);
      if (vo) return { k: "violation", kind: "property", property: vo, state: done, events, calls };
      const j = this.ports.findIndex((x) => x.name === snd.port);
      const r = this.kind[j] === "plain" ? this.sendPlain(done, j, snd) : this.sendConv(done, j, snd, timer ? null : what);
      if (r.k !== "ok") return { k: "violation", kind: r.k, state: done, events, calls, attempted: r.ev };
      events.push(r.ev);
      if (rec && j === i && (this.kind[i] !== "keyed" || r.ev.key === rec.conv!.k)) if (!isRR(this.ports[i])) replies.push({ m: snd.msg, a: zeroed(snd.args) });
      const vp = this.observe(done, r.ev);
      if (vp) return { k: "violation", kind: "property", property: vp, state: done, events, calls };
    }
    const vo = outcomes(Infinity);
    if (vo) return { k: "violation", kind: "property", property: vo, state: done, events, calls };
    if (rec) done.dd!.push({ p: i, k: rec.k, id: rec.id, r: replies });
    return { k: "ok", state: done, events, outcome: "received", calls };
  }

  /** F9': the broker gives up on the message of conversation `c` of port `j`: the event, which the caller observes */
  private giveUp(j: number, c: Conv, key: { key?: Value }): Event {
    const dead: Event = { port: this.ports[j].name, dir: "~", msg: "DeadLetter", values: [...c.rd!.a], ...key };
    gone(c);
    c.ev = this.ports[j].contract.initial;
    return dead;
  }

  /** F9: the broker's freedoms on a port, by its own name only (never an inherited property) */
  private brokerOf(port: string): BrokerFreedoms | undefined {
    const b = this.service.broker;
    return b && Object.hasOwn(b, port) ? b[port] : undefined;
  }

  /** F9': the message of `c` had the N deliveries of `dead_letter N` */
  private spent(port: string, c: Conv): boolean {
    const n = this.brokerOf(port)?.deadLetter;
    return n !== undefined && (c.nk ?? 0) >= n;
  }
  /** F9': the broker took the Nack of the last delivery: only the end of the message is left, and nothing on its way is of it */
  private due(port: string, c: Conv): boolean { const n = this.brokerOf(port)?.deadLetter; return n !== undefined && !!c.rd && c.nk! > n; }
  /** F9': whether the broker, with no fault, is to give the message of `c` up: its last Nack is taken, or the last delivery had no answer and
   *  nothing of it is on its way (rule 7) */
  private ends(i: number, c: Conv): boolean { const p = this.ports[i].name; return this.due(p, c) || (!!c.rd && this.spent(p, c) && !c.ci.length && !c.co.length); }
  /** The end of a message that waits at the broker after its last delivery, or null when there is none in `s`. It needs no fault left, and
   *  it takes away a conversation that waits: after it the others of `s` are as they were. */
  lastEnd(s: State): Action | null {
    for (const [i, p] of this.ports.entries()) {
      const c = this.brokerOf(p.name) && s.cv?.[i].find((x) => x.k !== null && (this.due(p.name, x) || (awaits(x) && this.ends(i, x))));
      if (c) return { type: "redeliver", port: p.name, ...this.keyProp(i, c.k) };
    }
    return null;
  }
  /** Item 9, RR-S: the peer of request/response port `pj`, in state `ev`, takes the component's reply `msg` in the step
   *  that sends it: its protocol state moves by the same transition as the component's, and no queue holds the
   *  reply. The two sides are in one state whenever the component owes a reply (Lemma ET of
   *  docs/design/item9-proof.md). */
  private taken(pj: RPort, ev: string, mv: string, msg: string): string {
    const to = pj.contract.trans.get(ev)!.get(`!${msg}`);
    if (ev !== mv || !to) throw new Error(`internal error: the reply ${pj.name}!${msg} is sent in state '${mv}' while the peer is in '${ev}'`);
    return to;
  }

  /** A send of the handler on plain port `j` (rule 5.4). */
  private sendPlain(done: State, j: number, snd: Send): { k: "ok" | "send_outside_protocol" | "queue_full"; ev: Event } {
    const pj = this.ports[j];
    // the event and the message each have their own array, -0 as 0 in both (`zeroed`)
    const ev: Event = { port: snd.port, dir: "!", msg: snd.msg, values: zeroed(snd.args) };
    const tj = pj.contract.trans.get(done.mv[j])!.get(Semantics.peerRecvDir(pj) + snd.msg);
    if (!tj) return { k: "send_outside_protocol", ev };
    if (isRR(pj) && pj.provided) { done.ev[j] = this.taken(pj, done.ev[j], done.mv[j], snd.msg); done.mv[j] = tj; return { k: "ok", ev }; }
    done.mv[j] = tj;
    if (used(done.co[j]) - (this.passed?.(j, null) ?? 0) >= pj.contract.queue) return { k: "queue_full", ev };
    done.co[j].push({ m: snd.msg, a: zeroed(snd.args) });
    return { k: "ok", ev };
  }

  /** A send of the handler on keyed port `j`: in the conversation of its key, which it opens if there is none. The
   *  component opening a conversation beyond the port's `max` is a violation. `by`: the port and the conversation of the message that this step
   *  delivers, or null when a timer runs. */
  private sendConv(done: State, j: number, snd: Send, by: { i: number; key?: Value } | null): { k: "ok" | "send_outside_protocol" | "queue_full" | "too_many_conversations"; ev: Event } {
    const pj = this.ports[j], kind = this.kind[j];
    const key = kind === "exchange" ? null : kind === "inst" ? done.ik! : snd.key!;
    const ev: Event = { port: snd.port, dir: "!", msg: snd.msg, values: zeroed(snd.args), ...this.keyProp(j, key) };
    const cs = done.cv![j];
    let c: Conv | undefined = cs[this.convIndex(done, j, key)];
    const tj = pj.contract.trans.get(c ? c.mv : pj.contract.initial)!.get(Semantics.peerRecvDir(pj) + snd.msg);
    if (!tj) return { k: "send_outside_protocol", ev };
    if (pj.append) { // `log on p`, W1: the log takes the message in this step, so no queue has it; and a conversation that is over takes no place
      const over = tj === pj.contract.initial || final(pj.contract, tj);
      if (!c && !over) {
        if (cs.length >= this.max(j)) return { k: "too_many_conversations", ev };
        cs.push(c = { k: key, o: 1, mv: tj, ev: tj, ci: [], co: [], last: null });
      }
      if (c) { if (over) cs.splice(cs.indexOf(c), 1); else c.mv = c.ev = tj; }
      return { k: "ok", ev };
    }
    if (!c || c.o === 0) {
      if (cs.filter((x) => x.o === 1).length >= this.max(j)) return { k: "too_many_conversations", ev };
      if (!c) { c = { k: key, o: 1, mv: pj.contract.initial, ev: pj.contract.initial, ci: [], co: [], last: null }; cs.push(c); }
      c.o = 1;
      if (this.brokerOf(pj.name)) c.gu = 1;
    }
    if (isRR(pj) && pj.provided) { c.ev = this.taken(pj, c.ev, c.mv, snd.msg); c.mv = tj; return { k: "ok", ev }; }
    this.enter(c, j, tj);
    if (used(c.co) - (this.passed?.(j, key) ?? 0) >= pj.contract.queue && !(this.brokerOf(pj.name) && settles(snd.msg) && ![...pj.contract.trans.get(tj)!.keys()].some((m) => m[0] === "!"))) return { k: "queue_full", ev };
    const late = snd.msg === "Ack" && !!c.rd && !(by && by.i === j && (kind === "exchange" || by.key === key));
    // rule 12 of the broker: the record of the message has that `Ack` from now on, and the `Ack` has the message's id, so one given again is known to be a copy of it
    const kept = late && !c.gu && pj.dedup ? withAck(done.dd!, j, c.k, c.rd!.id!, snd.args) : done.dd;
    c.co.push({ m: snd.msg, a: zeroed(snd.args), ...(kept !== done.dd ? { id: c.rd!.id } : {}), ...(c.gu ? { g: 1 as const } : late ? { l: 1 as const } : {}) });
    if (kept !== done.dd) done.dd = kept; // (a state without records gets no key `dd`)
    return { k: "ok", ev };
  }

  /** After a step: a conversation closes when it reaches a final state, and is forgotten. Each side forgets it when
   *  its own protocol state is final: the component's side then takes part in no conversation of that key, the
   *  peer's starts again from the initial state. What is still in flight stays, and belongs to the next
   *  conversation of that key: a late copy of an opening opens a new one, unless a `dedup` record answers it. The
   *  entry goes once the component is out of it and nothing is in flight (an opening that was lost or refused
   *  leaves nothing either). A record of a `dedup` port goes once no copy of its message can arrive, even after its
   *  conversation closed. With `key fresh`, the key of a conversation that closes is a used one (item 9, RR-K). */
  tidy(s: State): void {
    if (s.px?.length && !this.opts.keepMemo) this.forget(s);
    if (s.cv) {
      s.cv.forEach((cs, i) => {
        if (this.kind[i] === "plain") return;
        const c = this.ports[i].contract;
        for (const x of cs) {
          if (x.o === 1 && final(c, x.mv)) {
            x.o = 0;
            x.mv = c.initial;
            delete x.gu;
            if (c.key?.fresh) s.uk![i].push(x.k);
            delete x.te;
          }
          // F9': back where a conversation starts, the component owes nothing: its side is over, and takes no place of `max`
          if (x.o === 1 && x.mv === c.initial && this.brokerOf(this.ports[i].name)) { x.o = 0; delete x.gu; delete x.te; }
          if (x.ev !== c.initial && final(c, x.ev)) x.ev = c.initial;
        }
        const bk = this.brokerOf(this.ports[i].name);
        if (bk && this.opts.brokerSearch && this.budget(s, "dup", i) < 0) for (const x of cs) x.last = null;
        s.cv![i] = cs.filter((x) => x.o === 1 || x.ci.length || x.co.length || (!!bk && !!x.rd));
      });
    }
    if (s.dd && !this.opts.keepRecords) {
      s.dd = s.dd.filter((r) => {
        if (this.kind[r.p] === "plain") return s.ci[r.p].some((m) => m.id === r.id) || s.last[r.p]?.id === r.id;
        // F9: also while a broker may still redeliver the message (`rd`, until the component's Ack)
        return s.cv![r.p].some((c) => c.k === r.k && (c.ci.some((m) => m.id === r.id) || c.last?.id === r.id || c.rd?.id === r.id));
      });
    }
    // item 9: a used key whose value nothing else holds is forgotten (item9-proof.md, Lemma K)
    if (s.uk && !this.opts.keepUsed) {
      const present = textsIn({ ...s, uk: null, wk: null, fg: null });
      if (this.opts.noteForgotten) this.note(s, s.uk.flat().filter((k) => !present.has(k as string)));
      s.uk = s.uk.map((ks) => ks.filter((k) => present.has(k as string)));
    }
    // F9', R6: the key of a forgotten message goes when nothing else has its name, or with a conversation of that key
    if (s.wk) {
      const present = opaqueIn({ ...s, uk: null, wk: null, fg: null });
      const left = s.wk.map((ks, i) => [...new Set(ks)].filter((k) => present.has(k as string) && !s.cv![i].some((c) => c.k === k)));
      if (left.some((ks) => ks.length)) s.wk = left; else delete s.wk;
    }
  }

  /** What a long memo holds, in a run that keeps it whole; null when the memo is to be read */
  private pastOf(s: State): Past | null { return this.opts.keepMemo && s.px && s.px.length >= Past.LONG ? Past.at(s.px) : null; }
  /** Notes in `s` the opaque and ordered values among `vs` as forgotten (`noteForgotten`). */
  private note(s: State, vs: Value[]): void {
    const own = [...opaqueIn(vs), ...orderedIn(vs).map((v) => v.slice(1))];
    const long = s.fg && s.fg.length >= Past.LONG ? Past.at(s.fg).names : null;
    if (own.length) s.fg = long ? Past.extend(s.fg!, [...new Set(own)].filter((v) => !long.has(v))) : [...new Set([...(s.fg ?? []), ...own])];
  }

  /** The smallest message id not used in `s`. */
  private freshId(s: State): number {
    const ids = new Set<number>();
    const add = (m: Msg | null) => { if (m?.id !== undefined) ids.add(m.id); };
    s.ci.forEach((q) => q.forEach(add));
    s.co.forEach((q) => q.forEach(add));
    s.last.forEach(add);
    s.cv?.forEach((cs) => cs.forEach((c) => { c.ci.forEach(add); c.co.forEach(add); add(c.last); add(c.rd ?? null); }));
    s.dd?.forEach((r) => ids.add(r.id));
    let k = 1;
    while (ids.has(k)) k++;
    return k;
  }

  /** The smallest `#n` that is not in `s` and not in `made`. */
  freshValue(s: State, made: Set<string> = new Set()): Value {
    const past = this.pastOf(s), noted = s.fg && s.fg.length >= Past.LONG ? Past.at(s.fg) : null;
    const taken = opaqueIn(past || noted ? { ...s, ...(past ? { px: null } : {}), ...(noted ? { fg: null } : {}) } : s);
    for (let k = Math.max(past?.low ?? 1, noted?.low ?? 1); ; k++) if (!taken.has(`#${k}`) && !made.has(`#${k}`) && !past?.names.has(`#${k}`) && !noted?.names.has(`#${k}`)) return `#${k}`;
  }

  /** The `for each` choices of a peer's message: each value of a watched key's type that the message brings into the
   *  state (its key, then its fields in order; a value not present in `before`) is a point where a monitor that is
   *  not watching yet may start watching it. */
  private introduce(before: State, n: State, i: number, a: Action, watch: Watch) {
    if ((a.type !== "env_send" && a.type !== "read") || !this.service.properties.some((pr) => pr.forEach)) return;
    const p = this.ports[i];
    const items: { v: Value; t: RType }[] = [];
    if (this.kind[i] === "keyed" && a.type === "env_send") items.push({ v: a.key!, t: p.contract.key!.type });
    (a.type === "read" ? this.readSent(p, a.read) : p.contract.messages.get(a.msg)!.fields).forEach((f, k) => items.push({ v: a.values[k], t: f.type }));
    const present = opaqueIn(before);
    const seen = new Set<Value>();
    for (const { v, t } of items) {
      if (t.k !== "opaque" || v === null || present.has(String(v)) || seen.has(v)) continue;
      seen.add(v);
      this.service.properties.forEach((pr, j) => {
        const fe = pr.forEach;
        if (!fe || fe.type.k !== "opaque" || fe.type.name !== t.name) return;
        const mon = n.mon[j] as Value[];
        if (mon[0] === 1) return;
        if (watch.next(pr.name, v)) { mon[0] = 1; mon[1] = v; }
      });
    }
  }

  /** Whether something is to come of the message that the broker keeps for `c`, a conversation of port `i`, once the time of its late `Ack` ended: a broker that does not take that `Ack` sends the message
   *  again and again, and then the component handles it, or the broker gives it up in the end. If it takes the `Ack`, another run has that state (f9-redelivery-proof.md, "Is anything to come?").
   *  (With `dedup` the record of a message whose late `Ack` was sent has that `Ack`, rule 12, and the next delivery brings it.) */
  private againDoes(s: State, i: number, c: Conv): boolean {
    const p = this.ports[i], m = c.rd;
    if (!m?.l || this.held(s, i, c)) return false;
    if (this.brokerOf(p.name)!.deadLetter !== undefined || p.dedup) return true;
    return p.contract.trans.get(c.mv)!.has(Semantics.peerSendDir(p) + m.m) && !this.outOfWindow(s, i, m);
  }

  /** What is still to come in `s`. `free`: an action that is not a fault. `quiet`: one of those that is not a client's new message either (rule 1 on a
   *  `provides` port). A read changes no state, and a clock that moves is nothing by itself. */
  toCome(s: State): { free: boolean; quiet: boolean } {
    let free = false, quiet = false;
    const peerSends = (p: RPort, st: string) => [...p.contract.trans.get(st)!.keys()].some((dm) => dm[0] === Semantics.peerSendDir(p));
    this.ports.forEach((p, i) => {
      if (this.kind[i] !== "plain") {
        const cs = s.cv![i].filter((c) => !awaits(c));
        // (a keyed port has always a new key, which is free)
        const can = (this.mayOpen(s, i) && (this.kind[i] === "keyed" || this.freeKey(s, i, this.kind[i] === "inst" ? s.ik! : null)) && peerSends(p, p.contract.initial)) || cs.some((c) => this.maySend(s, i, c) && peerSends(p, c.ev));
        if (can) { free = true; if (!p.provided) quiet = true; }
        // (F9': the end of a message that had its last delivery is still to come, as a message in flight. A message with no place, `noPlace`, counts too: f9-redelivery-proof.md, "What is still to come")
        if (s.cv![i].some((c) => this.againDoes(s, i, c))) free = true;
        if (cs.some((c) => c.ci.length || c.co.length) || s.cv![i].some((c) => this.ends(i, c))) free = quiet = true;
        return;
      }
      if (used(s.ci[i]) < p.contract.queue && peerSends(p, s.ev[i])) { free = true; if (!p.provided) quiet = true; }
      if (s.co[i].length || s.ci[i].length) free = quiet = true;
    });
    if (this.timed && this.armed(s)) free = quiet = true;
    return { free, quiet };
  }

  /** docs/spec.md "Checks on a state": the reads (item 9), then obligation, then deadlock (goals are checked over the
   *  whole graph). A read action is neither of the actions these look for: it changes no state. */
  checkState(s: State): { kind: "obligation"; property: string } | { kind: "deadlock" } | ({ kind: "runtime_error" } & ReadError) | null {
    const rd = this.checkReads(s);
    if (rd) return rd;
    const { free, quiet } = this.toCome(s);
    if (!quiet) {
      const open = this.service.properties.findIndex((pr, i) => pr.p.k === "respond" && pr.p.within === undefined && (s.mon[i] as Value[])[pr.forEach ? 2 : 0] === 1);
      if (open >= 0) return { kind: "obligation", property: this.service.properties[open].name };
    }
    if (!free) {
      const owes = (p: RPort, st: string) => {
        const outs = [...p.contract.trans.get(st)!.keys()];
        return outs.length > 0 && outs.every((k) => k[0] === "!");
      };
      if (this.ports.some((p, i) => p.provided && (this.kind[i] === "plain" ? owes(p, s.mv[i]) : s.cv![i].some((c) => c.o === 1 && owes(p, c.mv))))) {
        return { kind: "deadlock" };
      }
    }
    return null;
  }

  /** docs/spec.md "Events": every property monitor and every goal moves, in declaration order. Changes `s`; returns
   *  the name of the first property that fails, or null. A `for each` property's events written port[k] match only
   *  in the conversation of the key it watches. `all` (the runtime's, for an event that is a fact: `letter`): takes the name of
   *  each property that fails, whose monitor stays as it was before the event. */
  private observe(s: State, e: Event, all?: string[]): string | null {
    const { port, dir, msg } = e;
    let violated: string | null = null;
    this.service.properties.forEach((pr, i) => {
      if (all) {
        const mon = structuredClone(s.mon[i]), tc = structuredClone(s.tc?.[i]);
        if (this.observeOne(s, e, i)) { all.push(pr.name); s.mon[i] = mon; if (s.tc) s.tc[i] = tc!; }
      } else if (this.observeOne(s, e, i)) violated ??= pr.name;
    });
    this.service.goals.forEach((g, i) => {
      if (s.goal[i] < g.seq.length && matches(g.seq[s.goal[i]], port, dir, msg, e.values)) s.goal[i]++;
    });
    return violated;
  }
  /** The monitor of property `i` moves on `e`: whether it fails */
  private observeOne(s: State, e: Event, i: number): boolean {
    const { port, dir, msg } = e, pr = this.service.properties[i];
    if (pr.p.k === "only_if") {
      const m = s.mon[i];
      const hitAll = (set: EventSet) => set.filter((r) => matches(r, port, dir, msg, e.values) && (r.key === undefined || (!!pr.forEach && (m as Value[])[0] === 1 && e.key === (m as Value[])[1])));
      return this.judgeOnlyIf(i, pr.p, hitAll, e.values);
    }
    if (!pr.forEach) {
      const hitF = (set: EventSet) => hit(set, port, dir, msg, e.values);
      const r = this.timed && isTimed(pr.p) ? this.judgeTimed(s, i, s.mon[i], hitF, e.values) : judge(pr.p, s.mon[i], hitF, this.bindNames[i], e.values);
      s.mon[i] = r.mon;
      return !!r.bad;
    }
    const m = s.mon[i] as Value[];
    const watching = m[0] === 1, key = m[1];
    const hitK = (set: EventSet) => set.find((r) => matches(r, port, dir, msg, e.values) && (r.key === undefined || (watching && e.key === key)));
    const inner = Semantics.arrayMonitor(pr.p) ? m.slice(2) : (m[2] as number);
    const r = this.timed && isTimed(pr.p) ? this.judgeTimed(s, i, inner, hitK, e.values) : judge(pr.p, inner, hitK, this.bindNames[i], e.values);
    if (typeof r.mon === "number") m[2] = r.mon; else m.splice(2, r.mon.length, ...r.mon);
    return !!r.bad;
  }

  /** F9', the runtime's: the broker gave up on a message of port `i`, in the conversation of key `k`: it is the one that the broker
   *  keeps there, or `values` are its fields. The event is a fact, so a property that it breaks refuses nothing: `violated` names
   *  each, and its monitor is as before the event; the others move. `s` is not changed. */
  letter(s: State, i: number, k: Value | null, values?: Value[]): { state: State; event: Event; violated: string[]; note?: string } {
    const n = share(s, this.ownVars), outer = { ck: this.ck, seenC: this.seenC };
    if (this.onlyIf) this.seenC = this.service.properties.map(() => []);
    this.ck = this.timed ? this.clockFor(n) : null;
    try {
      const at = this.convIndex(n, i, k), key = this.keyProp(i, k as string);
      const event: Event = values ? { port: this.ports[i].name, dir: "~", msg: "DeadLetter", values: [...values], ...key } : this.giveUp(i, n.cv![i][at], key);
      const violated: string[] = [], bad = structuredClone(n);
      this.observe(n, event, violated);
      this.tidy(n);
      const note = violated.length ? (this.observe(bad, event), this.violationNote(bad, violated[0])) : null;
      return { state: n, event, violated, ...(note ? { note } : {}) };
    } finally {
      this.ck = outer.ck;
      this.seenC = outer.seenC;
    }
  }

  /** F7: drops each memo entry with an opaque or ordered argument that is nowhere else in the state. Such a value
   *  never comes back (the environment sends values of the state or new ones), so the entry would never be read. An
   *  entry with only enum, bool and int arguments stays, and `none` drops none: a variable that is not set gives it again. */
  private forget(s: State): void {
    const px = s.px!;
    delete s.px;
    // (a used key is no place of its value: it is forgotten itself when no other holds it)
    const present = textsIn({ ...s, uk: null, wk: null, fg: null });
    s.px = px.filter((m) => this.pure.get(m.n)!.every((k) => m.a[k] === null || present.has(m.a[k] as string)));
    if (this.opts.noteForgotten) this.note(s, px.filter((m) => !s.px!.includes(m)).flatMap((m) => m.a));
  }

  /** `B only if C` (F7) on one event: a B fails unless a C of the same step came before it with the same values for
   *  the names both bind; a C is remembered until the step ends. With alternatives, (B1 or B2) implies C for every
   *  value of the names: each alternative of B that the event matches must find a C, and a C is remembered with the
   *  values of each alternative it matches. */
  private judgeOnlyIf(i: number, p: Extract<Property, { k: "only_if" }>, hitAll: (set: EventSet) => EventRef[], args: Value[]): boolean {
    const valuesOf = (ref: EventRef) => {
      const out = new Map<string, Value>();
      (ref.binds ?? []).forEach((b, k) => { if (b !== null) out.set(b, args[k]); });
      return out;
    };
    const bad = hitAll(p.b).some((b) => {
      const want = valuesOf(b);
      return !this.seenC[i].some((got) => [...want].every(([nm, v]) => !got.has(nm) || got.get(nm) === v));
    });
    for (const c of hitAll(p.c)) this.seenC[i].push(valuesOf(c));
    return bad;
  }

  /** A timed property's monitor on one event (F5). Its instants are in `s.tc[j]`:
   *  - `after A respond B within D`: the oldest A without a B; time passing beyond it is checked by `alarms`.
   *  - `A precedes each B within D`: the latest A; a B more than D after it fails.
   *  - `after S for D: never E` (or at_most): the latest S; an E counts while at most D has passed.
   *  - `at_most N E within D`: the last N E; an E at most D after the oldest of them fails. */
  private judgeTimed(s: State, j: number, mon: number | Value[], hitF: (set: EventSet) => EventRef | undefined, args: Value[]): TimedJudge {
    const p = this.service.properties[j].p;
    const tc = s.tc![j];
    const NOWR = NOW;
    if (p.k === "respond") {
      const m = mon as Value[];
      const was = m[0] === 1;
      const b = !!hitF(p.b);
      const r = judge(p, mon, hitF, this.bindNames[j], args);
      const open = (r.mon as Value[])[0] === 1;
      if (open && (!was || b)) tc[0] = this.clock.make(0);
      else if (!open) tc[0] = null;
      return r;
    }
    if (p.k === "precedes") {
      const m = mon as Value[];
      let late = false;
      if (hitF(p.b) && m[0] === 1 && !this.clock.test(NOWR, "<=", { base: tc[0]!, off: p.within! })) late = true;
      const r = judge(p, mon, hitF, this.bindNames[j], args);
      if (hitF(p.a)) tc[0] = this.clock.make(0);
      else if ((r.mon as Value[])[0] === 0) tc[0] = null;
      return { mon: r.mon, bad: r.bad || late };
    }
    if (p.k === "at_most" && p.within !== undefined) {
      if (!hitF(p.e)) return { mon, bad: false };
      const full = tc.every((x) => x !== null);
      if (full && this.clock.test(NOWR, "<=", { base: tc[0]!, off: p.within })) return { mon, bad: true };
      if (full) tc.shift(); else tc.splice(tc.indexOf(null), 1);
      tc.push(this.clock.make(0));
      // the empty slots first, so that the oldest instant comes before the newer ones
      tc.sort((x, y) => (x === null ? -1 : y === null ? 1 : 0));
      return { mon, bad: false };
    }
    // `after S for D:` never / at_most
    const sc = (p as { scope: { k: "for"; s: EventSet; d: number } }).scope;
    const m = mon as Value[];
    if (hitF(sc.s)) { m[0] = 1; m[1] = 0; tc[0] = this.clock.make(0); }
    if (m[0] === 1 && hitF((p as { e: EventSet }).e)) {
      if (!this.clock.test(NOWR, "<=", { base: tc[0]!, off: sc.d })) { m[0] = 0; tc[0] = null; return { mon: m, bad: false }; }
      if (p.k === "never") return { mon: m, bad: true };
      m[1] = (m[1] as number) + 1;
      if ((m[1] as number) > (p as { n: number }).n) return { mon: m, bad: true };
    }
    return { mon: m, bad: false };
  }
}

export interface TimedJudge { mon: number | Value[]; bad: boolean }

/** An amount of `always` as written (F4) */
export function amountText(a: import("../lang/ast.js").Amount): string {
  return `${a.op}(${a.e.map(eventText).join(" or ")}${a.x !== undefined ? `: ${a.x}` : ""})${a.bound !== undefined ? ` bound ${a.bound}` : ""}`;
}
/** A term of `always` as written (F4) */
export function termText(t: Term): string {
  switch (t.k) {
    case "int": return String(t.v);
    case "add": return `${termText(t.l)} ${t.op} ${termText(t.r)}`;
    case "mul": return `${t.c} * ${termText(t.t)}`;
    case "amount": return amountText(t);
  }
}

/** One property monitor on one event: the new monitor (an array monitor is changed in place) and whether the event
 *  breaks the property. `hitF` finds the event among the property's events. */
function judge(p: Property, mon: number | Value[], hitF: (set: EventSet) => EventRef | undefined, names: string[], args: Value[]): { mon: number | Value[]; bad: boolean } {
  let bad = false;
  if (typeof mon === "number") {
    let n = mon;
    if (p.k === "never") { if (hitF(p.e)) bad = true; }
    else if (p.k === "at_most") { if (hitF(p.e)) { n++; if (n > p.n) bad = true; } }
    else if (p.k === "precedes") {
      if (hitF(p.b) && n === 0) bad = true;
      if (hitF(p.a)) n = 1;
    } else if (p.k === "after_never") {
      if (hitF(p.b) && n === 1) bad = true;
      if (hitF(p.a)) n = 1;
    }
    return { mon: n, bad };
  }
  const m = mon;
  const valuesOf = (ref: EventRef) => {
    const out = new Map<string, Value>();
    (ref.binds ?? []).forEach((b, k) => { if (b !== null) out.set(b, args[k]); });
    return out;
  };
  if (p.k === "always") {
    // F4: every amount takes the event; one that leaves its bound breaks the property; then the comparison, unless
    // it reads a first or last that is still none
    const as = [...amountsOf(p.l), ...amountsOf(p.r)];
    let over = false;
    as.forEach((a, j) => {
      const ref = hitF(a.e);
      if (!ref) return;
      const v = a.x === undefined ? null : valuesOf(ref).get(a.x) as number;
      let x: Int | null;
      if (a.op === "count") x = iadd(m[j] as number, 1);
      else if (a.op === "sum") x = iadd(m[j] as number, v!);
      else if (a.op === "first") x = m[j] === null ? v : m[j] as number;
      else x = v;
      // a bound is at most 2^53 - 1, so a value beyond it fails here; kept as a number for the state
      m[j] = x === null ? null : Number(x);
      if (a.bound !== undefined && x !== null && (x > a.bound || x < -a.bound)) over = true;
    });
    if (over) return { mon: m, bad: true };
    let j = 0;
    const val = (t: Term): Int | null => {
      switch (t.k) {
        case "int": return t.v;
        case "amount": return m[j++] as number | null;
        case "mul": { const x = val(t.t); return x === null ? null : imul(t.c, x); }
        case "add": { const a = val(t.l), b = val(t.r); return a === null || b === null ? null : t.op === "+" ? iadd(a, b) : isub(a, b); }
      }
    };
    const l = val(p.l), r = val(p.r);
    if (l === null || r === null) return { mon: m, bad: false };
    const holds = p.cmp === "==" ? l == r : p.cmp === "!=" ? l != r : p.cmp === "<" ? l < r : p.cmp === "<=" ? l <= r : p.cmp === ">" ? l > r : l >= r;
    return { mon: m, bad: !holds };
  }
  if (p.k === "never" || p.k === "at_most") {
    const sc = p.scope!;
    if (sc.k === "per") { if (hitF(sc.s)) m[1] = 0; }
    else if (sc.k === "after_until") {
      if (hitF(sc.s)) { m[0] = 1; m[1] = 0; }
      if (hitF(sc.t)) m[0] = 0;
    }
    if (m[0] === 1 && hitF(p.e)) {
      if (p.k === "never") bad = true;
      else { m[1] = (m[1] as number) + 1; if ((m[1] as number) > p.n) bad = true; }
    }
    return { mon: m, bad };
  }
  if (p.k === "precedes" || p.k === "respond") {
    // `first … precedes each`: the first A's values stay, and every B is judged against them
    const first = p.k === "precedes" && !!p.first;
    const b = hitF(p.b);
    if (b) {
      if (m[0] === 1) {
        for (const [nm, v] of valuesOf(b)) if (v !== m[1 + names.indexOf(nm)]) bad = true;
        if (!first) m[0] = 0;
      } else if (p.k === "precedes") bad = true;
    }
    const a = hitF(p.a);
    if (a && !(first && m[0] === 1)) {
      const got = valuesOf(a);
      m[0] = 1;
      names.forEach((nm, j) => { m[1 + j] = got.get(nm) ?? null; });
    }
  }
  return { mon: m, bad };
}

/** What a long list of a run holds: the memo that keeps every answer (`keepMemo`), or the values noted (`noteForgotten`).
 *  Both only grow, one step after the other. `index`: the answer of each call; `names`: the values noted, or the opaque
 *  ones of the arguments, with every `#k` for k below `low` among them. It passes from a list to the one that extends it, so a step does
 *  not read again what all the steps before added; a list that has none is read whole. (The lists themselves are data, as all
 *  of a state) */
class Past {
  readonly index = new Map<string, boolean>();
  readonly names = new Set<string>();
  low = 1;
  private static readonly of = new WeakMap<readonly (Memo | string)[], Past>();
  /** a list shorter than this is read whole */
  static readonly LONG = 64;
  static at(list: readonly (Memo | string)[]): Past {
    let p = Past.of.get(list);
    if (!p) Past.of.set(list, (p = new Past().add(list)));
    return p;
  }
  /** `list` with `more` after it */
  static extend<T extends Memo | string>(list: readonly T[], more: readonly T[]): T[] {
    const next = list.concat(more);
    if (list.length >= Past.LONG) {
      const p = Past.at(list);
      Past.of.delete(list);
      Past.of.set(next, p.add(more));
    }
    return next;
  }
  private add(list: readonly (Memo | string)[]): this {
    for (const x of list) {
      if (typeof x === "string") { this.names.add(x); continue; }
      const k = memoKey(x.n, x.a);
      if (!this.index.has(k)) this.index.set(k, x.r);
      opaqueIn(x.a, this.names);
    }
    while (this.names.has(`#${this.low}`)) this.low++;
    return this;
  }
}
const memoKey = (name: string, args: readonly Value[]) => `${name}\u0000${JSON.stringify(args)}`;

/** The `for each` choices of one step: read in order from the action's list; past its end, false, or with `fork`
 *  a NeedWatch for the caller to try both. */
class Watch {
  private k = 0;
  constructor(private list: readonly boolean[], private fork: boolean) {}
  next(property: string, value: Value): boolean {
    if (this.k < this.list.length) return this.list[this.k++];
    if (this.fork) throw new NeedWatch(property, value);
    this.k++;
    return false;
  }
}

/** What a step asks and tells while it runs again as another state's step did (item 7, item7-proof.md, section 8): the
 *  index of the next entry of a loop (a `for` or an aggregate) among the keys of those left, and each value that `new` made. */
export interface Follow { order(left: readonly Value[]): number; made(v: Value): void }

/** The order choices of one step (F3), of its `for` loops and of its aggregates: read in order from the action's list; past its end, 0 (the collection's
 *  order), or with `fork` a NeedOrder for the caller to try each. */
class Order {
  private k = 0;
  /** `every`: every order, also of a body that commutes (the reference explorer); `follow`: it chooses, and not the list */
  constructor(private list: readonly number[], private fork: boolean, readonly every = false, readonly follow?: Follow) {}
  /** PO9, Q2: whether there is an order to follow (a list) or to choose (a search); without, every loop takes the
   *  collection's order, which the run walks forward */
  get chooses(): boolean { return this.list.length > 0 || this.fork || !!this.follow; }
  next(n: number, left: readonly Value[]): number {
    if (this.follow) return this.follow.order(left);
    if (this.k < this.list.length) {
      const i = this.list[this.k++];
      // an action of the input (viz run): it is not enabled, as any other action that cannot happen
      if (!Number.isInteger(i) || i < 0 || i >= n) throw new Disabled(`order: choice ${JSON.stringify(i)} is not an index among the ${n} entries left`);
      return i;
    }
    if (this.fork) throw new NeedOrder(n);
    this.k++;
    return 0;
  }
}

/** The position in `qu` of the original of copy `m` (the message with its id that is not a copy), or -1. A message
 *  without an id has no copy that is told apart from it. */
function original(qu: Msg[], m: Msg): number {
  return m.id === undefined ? -1 : qu.findIndex((x) => !x.d && x.id === m.id);
}

/** After the network lost `m` from `qu`: on a requires port, where a copy is discarded at delivery, a copy of a lost
 *  original is the first to arrive, so it is the message now. (On a provides port nothing tells a copy apart.) */
function orphan(qu: Msg[], m: Msg, provided: boolean) {
  if (provided || m.d) return;
  if (m.id === undefined) return;
  const c = qu.findIndex((x) => x.d && x.id === m.id);
  if (c >= 0) { const t = { ...qu[c] }; delete t.d; qu[c] = t; }
}

/** Whether the protocol of the contract is that of `Deliver` in std/broker.viz, whatever its names: one message in, then `Ack`, which ends
 *  the conversation, or `Nack`, after which it may come again */
const isDeliver = (p: RPort): boolean => {
  const { trans, initial } = p.contract, first = [...trans.get(initial)!], [dm, work] = first[0] ?? ["", ""], then = trans.get(work);
  return first.length === 1 && dm[0] === "?" && !!then && then.size === 2 && then.get("!Nack") === initial && then.has("!Ack") && !trans.get(then.get("!Ack")!)!.size;
};
/** Whether a message of the peer may cross the answers that end a conversation: the peer sends in a state from which answers alone lead to
 *  a final state or back to the start */
const answersCross = (p: RPort): boolean => {
  const { trans, initial } = p.contract, ends = new Set<string>(), send = Semantics.peerSendDir(p);
  for (let n = -1; n < ends.size;) {
    n = ends.size;
    for (const [st, to] of trans) for (const [dm, t] of to) if (dm[0] !== send && (t === initial || ends.has(t) || !trans.get(t)!.size)) ends.add(st);
  }
  return [...ends].some((st) => [...trans.get(st)!.keys()].some((dm) => dm[0] === send));
};
const settles = (msg: string): boolean => msg === "Ack" || msg === "Nack";
/** The `dedup` records `dd`, once the component sent the `Ack` of the message `id` of port `p` in a later step than the one that took it: its record has that `Ack` too, so a
 *  redelivery is answered with it (f9-redelivery-proof.md, rule 12). The first `Ack` alone: where there is none to change, `dd` itself */
export const withAck = (dd: Ded[], p: number, k: Value | null, id: number, args: readonly Value[]): Ded[] => {
  const x = dd.findIndex((r) => r.p === p && r.k === k && r.id === id && !r.r.some((m) => m.m === "Ack"));
  return x < 0 ? dd : dd.map((r, y) => (y === x ? { ...r, r: [...r.r, { m: "Ack", a: zeroed(args) }] } : r));
};
const named1 = (t: RType): boolean => t.k === "opaque" || t.k === "ordered";
/** For the tests of the search over brokers: what `brokerSearch` does, how many messages alike, kept without their keys, it counts, and
 *  another bound of the conversations; and, with `closed` false, `proved` on every contract (f9-redelivery-proof.md, 4.3), which says what the search found */
export const searchHooks: { first: boolean; forget: boolean; many: number; room?: number; closed: boolean } = { first: true, forget: true, many: 2, closed: true };
export const body = (m: Msg): Msg => (m.id === undefined ? { m: m.m, a: [...m.a] } : { m: m.m, a: [...m.a], id: m.id });
/** F9': the broker keeps the message no more: what is in flight, and the conversation the component is in, are not of the message it
 *  may keep next (`g`, `gu`) */
export const gone = (c: Conv): void => {
  delete c.rd; delete c.nk;
  for (const q of [c.ci, c.co]) q.forEach((m, k) => { if (!m.g) { const { l: _l, ...x } = m; q[k] = { ...x, g: 1 }; } });
  // (an answer to a message that is over is ignored, whichever of its copies comes first: it needs no id, rule 12)
  c.co.forEach((m, k) => { if (m.id !== undefined) { const { id: _id, ...x } = m; c.co[k] = x; } });
  if (c.last && !c.last.g) c.last = { ...c.last, g: 1 };
  if (c.o === 1) c.gu = 1;
};
/** F9': only the broker has the message of the conversation: the component is out of it, and nothing is in flight */
export const awaits = (c: Conv): boolean => c.o === 0 && !!c.rd && !c.ci.length && !c.co.length;
/** A copy of message `m` made by the network: it keeps the message's identity. */
const copyOf = (m: Msg): Msg => (m.id === undefined ? { m: m.m, a: [...m.a], d: 1 } : { m: m.m, a: [...m.a], d: 1, id: m.id });

/** Item 9: a read without a value: its name, the arguments, and the error, as a runtime_error of a step has it. */
export interface ReadError { read: string; args: Value[]; message: string; where?: string; code?: RuntimeCode; values?: Record<string, unknown> }
function readError(r: RReadDef, args: Value[], e: RuntimeErr): ReadError {
  const read = r.name;
  const arg = (x: Value, t: RType) => (t.k === "date" ? `@${format(x as number, t)}` : t.k === "ordered" ? (x as string).slice(1) : String(x));
  const shown = args.length ? `${read}(${args.map((x, k) => arg(x, r.params[k].type)).join(", ")})` : read;
  return { read, args: [...args], message: `the read ${shown}: ${e.message}`, ...(e.where ? { where: e.where } : {}), ...errorCode(codedOf(e)) };
}
/** Item 9: why a state whose reads take more combinations than the state budget is not evaluated, or its reads not listed */
export function readLimitText(over: { read: string; count: number }, maxStates: number): string {
  const many = over.read.includes("', '");
  const takes = `the read${many ? "s" : ""} '${over.read}' ${many ? "take together" : "takes"} ${over.count} combinations of arguments in a state`;
  if (over.count <= maxStates) {
    return `${takes}, more than the ${LISTED_CHOICES} choices of a client that a search lists, whatever its budget; this is a resource limit, not a verdict: ` +
      `narrow the types of the parameters or give fewer of them, or name fewer reads in the properties and goals`;
  }
  return `${takes}, more than the state budget of ${maxStates} states; ` +
    `this is a resource limit, not a verdict: narrow the types of the parameters or give fewer of them, or raise it with --max-states <N> (command line) or the maxStates option (API)`;
}
/** the most choices of a client's reads the search lists, whatever its budget: a longer list may not fit in memory */
export const LISTED_CHOICES = 2 ** 26;
/** how many values `everyValue` gives, without going through them */
export function domainSize(t: RType): number {
  switch (t.k) {
    case "bool": return 2;
    case "int": return t.hi - t.lo + 1;
    case "enum": case "duration": return t.values.length;
    case "date": return t.n;
  }
  throw new Error(`internal error: the values of ${typeName(t)}`);
}
/** the values of `t` one at a time: a domain within a large budget may be longer than any list */
function* everyValue(t: RType): Generator<Value> {
  switch (t.k) {
    case "bool": yield false; yield true; return;
    case "int": for (let v = t.lo; v <= t.hi; v++) yield v; return;
    case "enum": case "duration": yield* t.values; return;
    case "date": for (let k = 0; k < t.n; k++) yield k; return;
  }
  throw new Error(`internal error: the values of ${typeName(t)}`);
}

/** Every combination of one value from each list, in order. */
export function product(lists: Value[][]): Value[][] {
  return lists.reduce<Value[][]>((acc, l) => acc.flatMap((a) => l.map((v) => [...a, v])), [[]]);
}

/** Whether an action is a fault (rules 6 to 8). */
export const isFault = (a: Action) => a.type === "lose" || a.type === "dup" || a.type === "resend" || a.type === "redeliver";
