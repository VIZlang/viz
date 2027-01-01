import { Coded, codedJSON } from "../codes/index.js";

export interface Loc { line: number; col: number }

export type TypeRef =
  | { k: "bool" }
  | { k: "int"; lo: number; hi: number }
  | { k: "enum"; name: string; values: string[] }
  | { k: "opaque"; name: string }
  /** `ordered` (F6): values of an infinite total order, compared only */
  | { k: "ordered"; name: string }
  | { k: "named"; name: string; loc: Loc }
  /** an instant on the component's clock (F5); a message field gives its window, `time[A..B]`, in ms after arrival */
  | { k: "time"; lo?: number; hi?: number }
  /** a finite set of durations, in ms: `duration { 3d, 7d }` */
  | { k: "duration"; name: string; values: number[] }
  /** `date G in A .. B zone O` (F5b): units of `g` ms from A to B, inclusive (local ms in the offset `off`, minutes, or
   *  in the named zone `zone`, item 4: one of the two) */
  | { k: "date"; name: string; g: number; a: number; b: number; off?: number; zone?: { name: string; loc: Loc }; loc: Loc }
  /** `timeline [back R max N]` (F6b): an integer counter outside the service; it may move back by at most R, at most
   *  N times per run (R = N = 0 without `back`) */
  | { k: "timeline"; name: string; R: number; N: number; loc: Loc }
  /** `D[lo..hi]` (F5b): a date field of type D, from lo to hi units after now(D); for a timeline H (F6b), `H[A..B]`, a
   *  value from now(H) + A to now(H) + B */
  | { k: "window"; name: string; lo: number; hi: number; loc: Loc }
  /** `map K -> { f: T, … } max N` (F3): at most `max` entries, each a record of scalar fields, by key */
  | { k: "map"; key: TypeRef; fields: Field[]; max: number }
  /** `set K max N` (F3) */
  | { k: "set"; key: TypeRef; max: number };

export interface Field { name: string; type: TypeRef }
export interface MessageDecl { name: string; fields: Field[]; loc: Loc }
export type Dir = "?" | "!";
/** The direction of an event: a message received ("?") or sent ("!") by the component, something the runtime did
 *  instead of delivering it ("~": `port~Refused`, an opening beyond the port's `max`), or the outcome of a call to an
 *  external predicate ("is", F7: `p(args) is true`, with the external's name in `port` and "true" or "false" in
 *  `msg`), or a read the client made ("@", item 9: `cli@Total(v)`, the read's parameters and then its value). */
export type EvDir = Dir | "~" | "is" | "@";
/** `after`: a timeout, `S after D ! M -> F` (F5): when the conversation has stayed `after` ms in `from`, the runtime of
 *  the side that receives M delivers it and closes the conversation in `to` */
export interface Transition { from: string; dir: Dir; msg: string; to: string; loc: Loc; after?: number }

export interface ContractDecl {
  kind: "contract";
  name: string;
  messages: MessageDecl[];
  queue: number;
  initial: string;
  transitions: Transition[];
  /** messages the provider promises to process once per message: network copies are discarded */
  idempotent: { name: string; loc: Loc }[];
  /** `key k: K` (a conversation per key value), `key fresh k: K` (and no closed conversation's key opens another) or `key
   *  exchange` (a hidden key, one conversation at a time) */
  key?: { name: string; type: TypeRef; loc: Loc; fresh?: true } | { exchange: true; loc: Loc };
  /** `order none`: any message in flight may arrive next (default `order fifo`) */
  order?: { none: boolean; loc: Loc };
  /** item 9: `request Req -> R1, R2 within D else T`: each `Req` is answered by exactly one of the replies, at most
   *  `within` ms after the component receives it; `else` is the reply the component sends when it can give no other
   *  in time. Absent when the contract has no clause */
  requests?: RequestDecl[];
  /** item 9: `read Name(p: T, …): R`: what the client may read of the provider's state */
  reads?: ReadDecl[];
  loc: Loc;
}
export interface RequestDecl { msg: string; replies: { name: string; loc: Loc }[]; within: number; else: { name: string; loc: Loc }; loc: Loc }
export interface ReadDecl { name: string; params: Field[]; type: TypeRef; loc: Loc }

/** Event seen from the component: "!" = component sends, "?" = component receives, "~" = the runtime refused it.
 *  `binds` names message fields by position (null = `_`), to tie values between events. `key` (`port[k]`) is the
 *  variable of a `for each k:` property: the event matches only in the conversation of that key. */
export interface EventRef {
  port: string; dir: EvDir; msg: string; loc: Loc; binds?: (string | null)[]; key?: string;
  /** item 9: `… from X`, the sender of the message or read, as written. The typechecker resolves it: a value of the
   *  port's sender type sets `sender`, which the event's sender must equal; any other name is bound to the sender, the
   *  event's last value, and `fromAt` is its place in `binds` */
  from?: { name: string; loc: Loc };
  sender?: string;
  fromAt?: number;
}
/** Alternatives written `a or b`; a single event is a set of one. */
export type EventSet = EventRef[];

/** Scopes for `never` and `at_most`: `per S:` restarts the count at each S;
 *  `after S until T:` applies between each S and the next T. */
export type Scope = { k: "per"; s: EventSet } | { k: "after_until"; s: EventSet; t: EventSet }
  /** `after S for D:` (F5): while at most `d` ms have passed since the latest S */
  | { k: "for"; s: EventSet; d: number };

/** The rounding of `round_div` (F4) */
export type RoundMode = "trunc" | "floor" | "ceil" | "half_up" | "half_even";
export const ROUND_MODES: readonly RoundMode[] = ["trunc", "floor", "ceil", "half_up", "half_even"];

export type Property =
  | { k: "never"; e: EventSet; scope?: Scope }
  | { k: "at_most"; n: number; e: EventSet; scope?: Scope; within?: number }
  | { k: "precedes"; a: EventSet; b: EventSet; each?: boolean; first?: boolean; within?: number }
  | { k: "after_never"; a: EventSet; b: EventSet }
  | { k: "respond"; a: EventSet; b: EventSet; within?: number }
  /** `B only if C` (F7): in every step where B happens, C happened earlier in the same step, with the same values for
   *  the names both bind */
  | { k: "only_if"; b: EventSet; c: EventSet }
  /** `always T1 cmp T2` (F4): a comparison of amounts that holds after every event */
  | { k: "always"; l: Term; cmp: "==" | "!=" | "<" | "<=" | ">" | ">="; r: Term };

/** A term of `always` (F4): integers, `+`, `-`, a constant times a term, and the amounts of events */
export type Term =
  | { k: "int"; v: number }
  | { k: "add"; op: "+" | "-"; l: Term; r: Term }
  | { k: "mul"; c: number; t: Term }
  | Amount;
/** `count(E) bound N`, `sum(E: x) bound N`, `first(E: x)`, `last(E: x)`: what the property keeps of event E */
export interface Amount { k: "amount"; op: "count" | "sum" | "first" | "last"; e: EventSet; x?: string; bound?: number; loc: Loc }

/** The amounts of a term, left to right: the slots of an `always` monitor */
export function amountsOf(t: Term): Amount[] {
  switch (t.k) {
    case "int": return [];
    case "add": return [...amountsOf(t.l), ...amountsOf(t.r)];
    case "mul": return amountsOf(t.t);
    case "amount": return [t];
  }
}

/** An event as written: `port?Msg(x, _)`, `port[k]!Msg`, or an outcome `p(x, _) is true` (F7) */
export function eventText(e: EventRef): string {
  // the name bound to the sender is written after `from`
  const own = e.fromAt === undefined ? e.binds : e.fromAt > 0 ? e.binds!.slice(0, e.fromAt) : undefined;
  const binds = own ? `(${own.map((b) => b ?? "_").join(", ")})` : "";
  if (e.dir === "is") return `${e.port}${binds || "()"} is ${e.msg}`;
  return `${e.port}${e.key !== undefined ? `[${e.key}]` : ""}${e.dir}${e.msg}${binds}${e.from ? ` from ${e.from.name}` : ""}`;
}

/** Every event a property names */
export function propEvents(p: Property): EventRef[] {
  switch (p.k) {
    case "never": case "at_most": return [...p.e, ...(p.scope ? [...p.scope.s, ...(p.scope.k === "after_until" ? p.scope.t : [])] : [])];
    case "always": return [...amountsOf(p.l), ...amountsOf(p.r)].flatMap((a) => a.e);
    case "only_if": return [...p.b, ...p.c];
    default: return [...p.a, ...p.b];
  }
}

export interface PortDecl {
  name: string; contract: string; provided: boolean; loc: Loc;
  /** `max N`: at most N conversations of a keyed port open at once */
  max?: number;
  /** `dedup`: a copy of a message already handled is answered with the replies recorded for it */
  dedup?: boolean;
  /** item 9: `serve within S`: the most real time, in ms, the server takes to answer a request (request/response ports) */
  serve?: number;
  /** item 9: `from T`: every message and read of the port carries a sender of type T */
  from?: { type: TypeRef; loc: Loc };
}
/** item 9: one line of `allow { … }`: `port?Msg by A or B`, `port@Read by any` */
export interface AllowDecl { event: EventRef; by: { name: string; loc: Loc }[] | "any"; loc: Loc }
/** `pure` (F7): one fixed function for the whole run; two calls with equal arguments return the same result */
export interface ExternalDecl { name: string; params: Field[]; loc: Loc; pure?: boolean }

export interface ServiceDecl {
  kind: "service";
  name: string;
  ports: PortDecl[];
  externals: ExternalDecl[];
  properties: { name: string; p: Property; loc: Loc; forEach?: { name: string; loc: Loc } }[];
  goals: { name: string; seq: EventRef[]; loc: Loc }[];
  /** `loss N` and `dup N` as in 0.x (the last one written counts); `faults.list` holds every fault in order, with the
   *  0.1 forms: `loss any`, `reorder N` and `on p, q` */
  faults: { loss: number; dup: number; list: FaultDecl[] };
  /** `tz 2026f` (item 4, Q3): the release of the tz database the service's named zones are written against */
  tz?: { release: string; loc: Loc };
  /** `time { timer lag L }` (F5): every timer and timeout fires within `lag` ms of its deadline */
  time?: { lag: number; loc: Loc };
  /** the broker's freedoms (F9), in `faults { … }`: `redeliver on p` and `dead_letter N on p`; and `log on p`, the peer of p is a log */
  broker?: { kind: "redeliver" | "dead_letter" | "log"; n?: number; on: { name: string; loc: Loc }[]; loc: Loc }[];
  /** `service S durable { … }` (F10): the profile for durable backends, checked by a warning only */
  durable?: boolean;
  /** item 9: who may send each message and make each read of the ports with `from`, in order */
  allow?: AllowDecl[];
  loc: Loc;
}

/** One fault of `faults { … }`: a budget (`any` only for loss) on the ports named after `on`, or by default on the
 *  `provides` ports (loss) or on every port (dup, reorder). */
export interface FaultDecl { kind: "loss" | "dup" | "reorder"; n: number | "any"; on?: { name: string; loc: Loc }[]; loc: Loc }

export type Expr =
  | { k: "int"; v: number; loc: Loc }
  | { k: "bool"; v: boolean; loc: Loc }
  | { k: "none"; loc: Loc }
  | { k: "id"; name: string; loc: Loc }
  | { k: "un"; op: "not" | "-"; e: Expr; loc: Loc }
  | { k: "bin"; op: string; l: Expr; r: Expr; loc: Loc;
      /** set by the typechecker on an operation on dates (F5b): `date`, a none operand is a runtime error; `unit`,
       *  the right operand is a duration, divided by the granularity into units */
      date?: true; unit?: number;
      /** set by the typechecker on a comparison of ordered values (F6) */
      ord?: true;
      /** set by the typechecker on a comparison of values of timeline `line` (F6b) */
      line?: string }
  | { k: "call"; name: string; args: Expr[]; loc: Loc }
  /** F4: `min(a, b)`, `max(a, b)`, `abs(a)`, `round_div(a, b, mode)` (the parser writes a call; the typechecker
   *  turns it into this) */
  | { k: "fn"; name: "min" | "max" | "abs" | "round_div" | "add_months" | "month_start" | "day_start" | "weekday"; args: Expr[]; mode?: RoundMode; spec?: import("./dates.js").DateSpec; loc: Loc }
  /** a date literal `@2026-01-31` (F5b), in local ms; the typechecker sets `idx`, its unit index in the date type it
   *  meets */
  | { k: "datelit"; v: number; text: string; idx?: number; loc: Loc }
  /** F6b: now(H), the counter of timeline H at the step (the parser writes a call) */
  | { k: "linenow"; type: string; loc: Loc }
  /** F5b: now(D), the unit of date type D that holds the step's instant (the parser writes a call) */
  | { k: "today"; type: string; loc: Loc }
  /** `new`: a fresh opaque value. The parser writes an identifier; the typechecker turns `new` into this when no
   *  variable, parameter or enum value has that name, and sets `type`, the opaque type it gets from its place. */
  | { k: "new"; type?: string; loc: Loc }
  /** a duration literal, in ms */
  | { k: "dur"; v: number; loc: Loc }
  /** `now`: the instant of the step. The parser writes an identifier; the typechecker turns it into this, as for `new` */
  | { k: "now"; loc: Loc }
  /** `m[k].f` (F3): a field of an entry of map `m` */
  | { k: "field"; map: string; key: Expr; field: string; loc: Loc }
  /** `e in c` (F3): whether a map has the key, or a set the value */
  | { k: "in"; e: Expr; coll: string; loc: Loc }
  /** `size(c)` (F3). The parser writes a call; the typechecker turns it into this when `c` is a collection */
  | { k: "size"; coll: string; loc: Loc }
  /** `exists x in c: e`, `all x in c: e`, `count x in c: e`, `sum x in c: e [where w]` (F3): every entry, in any order.
   *  `commutes`, set by the typechecker: the body calls no external that a property names and makes no fresh value, so one order is explored */
  | { k: "agg"; op: "exists" | "all" | "count" | "sum"; x: string; coll: string; e: Expr; where?: Expr; loc: Loc; commutes?: boolean };

export type Stmt =
  | { k: "assign"; name: string; e: Expr; loc: Loc }
  | { k: "send"; port: string; msg: string; args: Expr[]; loc: Loc; key?: Expr }
  | { k: "if"; cond: Expr; then: Stmt[]; else: Stmt[]; loc: Loc }
  /** `start T after D` or `start T at E`; for the timer of a map entry (F3), `start m[k].t …`: `timer` is the map,
   *  `key` the entry's key and `field` the timer */
  | { k: "start"; timer: string; after?: Expr; at?: Expr; loc: Loc; key?: Expr; field?: string; /** F5b: `at` is a date of this type */ date?: import("./dates.js").DateSpec & { name: string } }
  | { k: "cancel"; timer: string; loc: Loc; key?: Expr; field?: string }
  /** `m[k] = { f: e, … }` (F3): inserts or replaces an entry */
  | { k: "put"; map: string; key: Expr; fields: { name: string; e: Expr }[]; loc: Loc }
  /** `m[k].f = e` (F3) */
  | { k: "setField"; map: string; key: Expr; field: string; e: Expr; loc: Loc }
  /** `remove m[k]` (a map) or `remove e from s` (a set) (F3) */
  | { k: "remove"; coll: string; key: Expr; loc: Loc }
  /** `add e to s` (F3) */
  | { k: "add"; set: string; e: Expr; loc: Loc }
  /** `for x in c { … }` (F3): once per entry present at the start, in any order. `commutes`, set by the typechecker:
   *  the body gives the same result in every order, so one order is explored */
  | { k: "for"; x: string; coll: string; body: Stmt[]; loc: Loc; commutes?: boolean };

export interface VarDecl { name: string; type: TypeRef; init: Expr | null; loc: Loc }
/** `key`: the name that `on port[x]?Msg` binds to the conversation's key */
/** `timer`: the handler of a timer, `on T { … }` (`port` is the timer's name, `msg` is empty) */
/** A handler: of a message (`on port?Msg(…)`, `on port[k]?Msg(…)`), of a timer (`on T`, `timer` set), or of the timer
 *  of a map entry (`on m[k].t`, F3: `port` is the map, `key` names the entry's key, `field` the timer) */
export interface Handler { port: string; msg: string; params: string[]; body: Stmt[]; loc: Loc; key?: string; timer?: boolean; field?: string;
  /** item 9: `on cli?Pay from who`: the name bound to the message's sender. The typechecker adds it to `params` */
  from?: string;
  /** set by the typechecker once the sender is in `params`, so that checking the handler again takes it out first */
  fromAdded?: boolean }
/** item 9: `read Total = e`, `read Line(i) = e`: the component's definition of a read of its contracts */
export interface ReadDef { name: string; params: string[]; e: Expr; loc: Loc }

export interface ComponentDecl {
  kind: "component";
  name: string;
  service: string;
  /** `per k: K`: one instance per value of K, and `k` its key */
  per?: { name: string; type: TypeRef; loc: Loc };
  vars: VarDecl[];
  /** `timer T` (F5) */
  timers: { name: string; loc: Loc }[];
  handlers: Handler[];
  /** item 9; absent when the component defines no read */
  reads?: ReadDef[];
  loc: Loc;
}

export interface TypeDecl { kind: "type"; name: string; type: TypeRef; loc: Loc }

export type Decl = TypeDecl | ContractDecl | ServiceDecl | ComponentDecl;
export interface Program { decls: Decl[] }

/** A syntax or type error in a source file, with its position. `file` is "service" or "component". */
export class LangError extends Error {
  /** `code` and the rest (item 10): the code from the registry, the values of the message and the fix */
  constructor(public phase: "syntax" | "type", message: string, public loc: Loc, public file?: string, public coded?: Coded) {
    super(message);
  }
  toJSON() {
    return { phase: this.phase, message: this.message, line: this.loc.line, column: this.loc.col, file: this.file, ...(this.coded ? codedJSON(this.coded) : {}) };
  }
}
