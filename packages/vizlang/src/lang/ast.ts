export interface Loc { line: number; col: number }

export type TypeRef =
  | { k: "bool" }
  | { k: "int"; lo: number; hi: number }
  | { k: "enum"; name: string; values: string[] }
  | { k: "opaque"; name: string }
  | { k: "named"; name: string; loc: Loc }
  /** an instant on the component's clock (F5); a message field gives its window, `time[A..B]`, in ms after arrival */
  | { k: "time"; lo?: number; hi?: number }
  /** a finite set of durations, in ms: `duration { 3d, 7d }` */
  | { k: "duration"; name: string; values: number[] };

export interface Field { name: string; type: TypeRef }
export interface MessageDecl { name: string; fields: Field[]; loc: Loc }
export type Dir = "?" | "!";
/** The direction of an event: a message received ("?") or sent ("!") by the component, or something the runtime did
 *  instead of delivering it ("~": `port~Refused`, an opening beyond the port's `max`). */
export type EvDir = Dir | "~";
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
  /** `key k: K` (a conversation per key value) or `key exchange` (a hidden key, one conversation at a time) */
  key?: { name: string; type: TypeRef; loc: Loc } | { exchange: true; loc: Loc };
  /** `order none`: any message in flight may arrive next (default `order fifo`) */
  order?: { none: boolean; loc: Loc };
  loc: Loc;
}

/** Event seen from the component: "!" = component sends, "?" = component receives, "~" = the runtime refused it.
 *  `binds` names message fields by position (null = `_`), to tie values between events. `key` (`port[k]`) is the
 *  variable of a `for each k:` property: the event matches only in the conversation of that key. */
export interface EventRef { port: string; dir: EvDir; msg: string; loc: Loc; binds?: (string | null)[]; key?: string }
/** Alternatives written `a or b`; a single event is a set of one. */
export type EventSet = EventRef[];

/** Scopes for `never` and `at_most`: `per S:` restarts the count at each S;
 *  `after S until T:` applies between each S and the next T. */
export type Scope = { k: "per"; s: EventSet } | { k: "after_until"; s: EventSet; t: EventSet }
  /** `after S for D:` (F5): while at most `d` ms have passed since the latest S */
  | { k: "for"; s: EventSet; d: number };

export type Property =
  | { k: "never"; e: EventSet; scope?: Scope }
  | { k: "at_most"; n: number; e: EventSet; scope?: Scope; within?: number }
  | { k: "precedes"; a: EventSet; b: EventSet; each?: boolean; first?: boolean; within?: number }
  | { k: "after_never"; a: EventSet; b: EventSet }
  | { k: "respond"; a: EventSet; b: EventSet; within?: number };

export interface PortDecl {
  name: string; contract: string; provided: boolean; loc: Loc;
  /** `max N`: at most N conversations of a keyed port open at once */
  max?: number;
  /** `dedup`: a copy of a message already handled is answered with the replies recorded for it */
  dedup?: boolean;
}
export interface ExternalDecl { name: string; params: Field[]; loc: Loc }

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
  /** `time { timer lag L }` (F5): every timer and timeout fires within `lag` ms of its deadline */
  time?: { lag: number; loc: Loc };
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
  | { k: "bin"; op: string; l: Expr; r: Expr; loc: Loc }
  | { k: "call"; name: string; args: Expr[]; loc: Loc }
  /** `new`: a fresh opaque value. The parser writes an identifier; the typechecker turns `new` into this when no
   *  variable, parameter or enum value has that name, and sets `type`, the opaque type it gets from its place. */
  | { k: "new"; type?: string; loc: Loc }
  /** a duration literal, in ms */
  | { k: "dur"; v: number; loc: Loc }
  /** `now`: the instant of the step. The parser writes an identifier; the typechecker turns it into this, as for `new` */
  | { k: "now"; loc: Loc };

export type Stmt =
  | { k: "assign"; name: string; e: Expr; loc: Loc }
  | { k: "send"; port: string; msg: string; args: Expr[]; loc: Loc; key?: Expr }
  | { k: "if"; cond: Expr; then: Stmt[]; else: Stmt[]; loc: Loc }
  /** `start T after D` or `start T at E` */
  | { k: "start"; timer: string; after?: Expr; at?: Expr; loc: Loc }
  | { k: "cancel"; timer: string; loc: Loc };

export interface VarDecl { name: string; type: TypeRef; init: Expr | null; loc: Loc }
/** `key`: the name that `on port[x]?Msg` binds to the conversation's key */
/** `timer`: the handler of a timer, `on T { … }` (`port` is the timer's name, `msg` is empty) */
export interface Handler { port: string; msg: string; params: string[]; body: Stmt[]; loc: Loc; key?: string; timer?: boolean }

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
  loc: Loc;
}

export interface TypeDecl { kind: "type"; name: string; type: TypeRef; loc: Loc }

export type Decl = TypeDecl | ContractDecl | ServiceDecl | ComponentDecl;
export interface Program { decls: Decl[] }

/** A syntax or type error in a source file, with its position. `file` is "service" or "component". */
export class LangError extends Error {
  constructor(public phase: "syntax" | "type", message: string, public loc: Loc, public file?: string) {
    super(message);
  }
  toJSON() {
    return { phase: this.phase, message: this.message, line: this.loc.line, column: this.loc.col, file: this.file };
  }
}
