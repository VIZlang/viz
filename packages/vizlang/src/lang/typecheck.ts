import {
  AllowDecl, ComponentDecl, ContractDecl, Dir, EventRef, Expr, Handler, LangError, Loc, Program, Property,
  ROUND_MODES, RoundMode, ServiceDecl, Stmt, Transition, TypeRef, amountsOf, propEvents,
} from "./ast.js";
import { DateSpec, InModule, absEnd, absStart, format, indexOf, onBoundary } from "./dates.js";
import { namedZone, tzRelease, zoneNames } from "./zones.js";
import type { Coded, TypeCode } from "../codes/index.js";
import { mostSends } from "../check/bound.js";

export type RType =
  | { k: "bool" }
  | { k: "int"; lo: number; hi: number }
  | { k: "enum"; name: string; values: string[] }
  | { k: "opaque"; name: string }
  /** an ordered value (F6): "~" and a decimal (see ordered.ts), or none; compared only */
  | { k: "ordered"; name: string }
  /** an instant (F5): a number on the component's clock, or none. A message field has a window `lo..hi`, in ms after
   *  arrival */
  | { k: "time"; lo?: number; hi?: number }
  /** a finite set of durations, in ms */
  | { k: "duration"; name: string; values: number[] }
  /** a value of a timeline (F6b): an integer on its counter, or none; `back R max N` (R = N = 0 without it). A message
   *  field has a window `lo..hi` from now(H) */
  | { k: "timeline"; name: string; R: number; N: number; win?: { lo: number; hi: number } }
  /** a date (F5b): a unit index 0..n-1 of `date g in a .. zone off`, or of a named zone (see dates.ts), or none */
  | ({ k: "date"; name: string; /** a message field's window (F5b): from lo to hi units after now(D) */ win?: { lo: number; hi: number } } & DateSpec)
  /** `map K -> { f: T, … } max N` (F3): a variable only. Its value is a list of entries [key, { field: value }], in
   *  insertion order (a replaced entry keeps its place) */
  | { k: "map"; key: RType; fields: { name: string; type: RType }[]; max: number; timers?: string[] }
  /** `set K max N` (F3): a variable only. Its value is the list of its elements, in insertion order */
  | { k: "set"; key: RType; max: number };

/** A collection's value, as the variables hold it (F3). */
export type MapValue = [Value, Record<string, Value>][];
export type SetValue = Value[];

/** A contract timeout `S after D ! M -> F` (F5), by its state S: `dm` is the direction and message, as in `trans` */
export interface RTimeout { d: number; dm: string; to: string }

/** The broker's freedoms on a port (F9; the rules, F9', are proved in docs/design/f9-redelivery-proof.md): `redeliver`, a
 *  message may come again until the broker takes its Ack; `dead_letter N`, a message has at most N deliveries. `log`, with `redeliver`: the
 *  port has `log on p` in its place. The model is the same, and what the program may have beside it, and what a proof assumes, is not. */
export interface BrokerFreedoms {
  redeliver?: true;
  deadLetter?: number;
  log?: true;
}

export interface RMessage { name: string; fields: { name: string; type: RType }[] }
export interface RContract {
  name: string;
  messages: Map<string, RMessage>;
  msgDir: Map<string, Dir>; // provider view
  queue: number;
  initial: string;
  /** state -> (dir+msg) -> next state, provider view */
  trans: Map<string, Map<string, string>>;
  /** messages the provider receives and promises to process once: a network copy is discarded */
  idempotent: Set<string>;
  /** `key k: K`: the protocol runs once per key value, a conversation per key. `fresh` (item 9, RR-K): the key of a
   *  conversation that closed opens no other */
  key?: { name: string; type: RType; fresh?: true };
  /** `key exchange`: a hidden key, fresh at each opening; one conversation at a time */
  exchange?: boolean;
  /** `order none`: any message in flight may arrive next */
  orderNone?: boolean;
  /** the timeouts of each state that has one (F5); they are not in `trans` */
  timeouts?: Map<string, RTimeout[]>;
  /** item 9: the request clauses, when the contract is a request/response one (an rr contract): every state then
   *  either waits for a request or owes the reply of one (rules RR1 to RR4) */
  requests?: RRequest[];
  /** item 9: the reads the contract declares */
  reads?: RRead[];
}
export interface RRequest { msg: string; replies: string[]; else: string; within: number }
export interface RRead { name: string; params: { name: string; type: RType }[]; type: RType }
/** item 9: the senders `allow` gives an event of a port: `ev` is `?Msg` or `@Read`; `by`, the values of the sender
 *  type, or every one */
export interface RAllow { ev: string; by: string[] | "any" }
/** A fault budget: `n` faults of `kind` in a run (`any`: no limit), on the ports named. `named`: written with `on`. */
export interface RFault { kind: "loss" | "dup" | "reorder"; n: number | "any"; ports: string[]; named?: boolean }
export interface RPort {
  name: string;
  provided: boolean;
  contract: RContract;
  /** the most conversations of a keyed port open at once */
  max?: number;
  /** a copy of a message already handled is not delivered; the replies recorded for it are sent again */
  dedup?: boolean;
  /** `log on p` on a port that the component requires: what it sends there is taken in the step that sends it, and no queue has it (W1) */
  append?: true;
  /** with `append`, where the component is known: the most messages that one step of it can send there, or more (check/bound.ts) */
  most?: number;
  /** item 9: the service budget of a request/response port, in ms */
  serve?: number;
  /** item 9: the port's senders. The messages the component receives on the port, and its reads, then have the sender
   *  as one more value, the last (`SENDER`): the environment chooses it as it chooses a field, among those allowed */
  from?: { type: RType; allow: RAllow[] };
}
/** The name the sender has as the last field of a message (item 9): `from`, a word no field can be confused with
 *  in a trace, where it is written `from=…` */
export const SENDER = "from";
/** Whether the contract of `port` pairs each request with one reply (item 9) */
export const isRR = (p: RPort): boolean => !!p.contract.requests;
/** The values of a read's event (item 9): its parameters, its value, and on a port with `from` its sender */
export function readFields(p: RPort, r: RRead): { name: string; type: RType }[] {
  return [...r.params, { name: "value", type: r.type }, ...(p.from ? [{ name: SENDER, type: p.from.type }] : [])];
}
/** The first port with a form of item 9 (request clauses, reads, senders), or null. The runtime runs
 *  their rules on the ports a component provides; until item 9's M3, `viz gen` and the runtime refuse a component that is
 *  the client of one, and the durable runtime refuses them all, rather than run without the rules (`serveHttp` refuses
 *  request clauses alone: runtime/http-frontend.ts). */
export const frontendPort = (s: { ports: RPort[] }): RPort | null => s.ports.find((p) => p.contract.requests || p.contract.reads || p.from) ?? null;
export interface RService {
  name: string;
  ports: RPort[];
  portByName: Map<string, RPort>;
  externals: Map<string, RType[]>;
  /** the externals declared `pure` (F7), when there is one */
  pure?: string[];
  /** `forEach`: a `for each k:` property, with the type of the keys it ranges over */
  properties: { name: string; p: Property; forEach?: { name: string; type: RType } }[];
  goals: { name: string; seq: EventRef[] }[];
  /** `loss` and `dup`: the 0.x budgets, which the 0.x checker reads; `list`: every budget, the 0.x ones included
   *  (loss on the `provides` ports, dup on every port), which the step function reads */
  faults: { loss: number; dup: number; list: RFault[] };
  /** item 4: the release and the names of the zones that the program's date types name, in the order of the types;
   *  present when one does */
  tz?: { release: string; zones: string[] };
  /** `time { timer lag L }` (F5), in ms; present when the service or its component uses time */
  time?: { lag: number };
  /** the broker's freedoms (F9), by port: `redeliver` and the `dead_letter` count; present when one is declared */
  broker?: Record<string, BrokerFreedoms>;
  /** `durable` (F10): the profile is checked by a warning */
  durable?: true;
}
export interface RVar { name: string; type: RType; init: Value }
export interface RComponent {
  name: string;
  vars: RVar[];
  handlers: Map<string, Handler>; // key "port?msg"
  /** type of every identifier in each handler, resolved */
  enumLits: Map<string, RType>;
  /** `per k: K`: one instance per key value */
  per?: { name: string; type: RType };
  /** the timers, in declaration order (F5); the handler of timer T is `handlers.get("T?")` */
  timers: string[];
  /** the date types whose clock the component reads, with `now(D)` or a timer at a date (F5b), in declaration
   *  order: one ticker each, all reading the same instant */
  clocks?: Extract<RType, { k: "date" }>[];
  /** the timelines the component reads (F6b): of its variables, of the messages of its ports and of its now(H), in
   *  the order of their declarations */
  lines?: { name: string; R: number; N: number }[];
  /** item 9: the reads the component defines, by name, with their parameters and result as the contract types them */
  reads?: Map<string, RReadDef>;
}
export interface RReadDef { name: string; params: { name: string; type: RType }[]; type: RType; e: Expr; line: number }

export type Value = number | boolean | string | null; // enum literal = string name, opaque = "#n", none = null

/** Component-view direction for a message on a port. */
export function compDir(port: RPort, msg: string): Dir | undefined {
  const d = port.contract.msgDir.get(msg);
  if (!d) return undefined;
  return port.provided ? d : d === "?" ? "!" : "?";
}
/** Contract (provider-view) direction that corresponds to a component-view direction. */
export function contractDir(port: RPort, cd: Dir): Dir {
  return port.provided ? cd : cd === "?" ? "!" : "?";
}

export function typeName(t: RType | InModule<RType>): string {
  switch (t.k) {
    case "bool": return "bool";
    case "int": return `int[${t.lo}..${t.hi}]`;
    case "enum": return t.name.startsWith("enum#") ? `enum {${t.values.join(", ")}}` : t.name;
    case "opaque": return t.name;
    case "ordered": return t.name.startsWith("ordered#") ? "ordered" : t.name;
    case "time": return t.lo !== undefined ? `time[${t.lo}ms..${t.hi}ms]` : "time";
    case "duration": return t.name;
    case "timeline": return `${t.name.startsWith("timeline#") ? "timeline" : t.name}${t.win ? `[${t.win.lo}..${t.win.hi}]` : ""}`;
    case "date": return t.name.startsWith("date#") ? `date ${dur(t.g)} in @${format(0, t)} .. @${format(t.n - 1, t)} zone ${t.zone ? t.zone.name : zoneText(t.off!)}` : t.name;
    case "map": return `map ${typeName(t.key)} -> { ${[...t.fields.map((f) => `${f.name}: ${typeName(f.type)}`), ...(t.timers ?? []).map((x) => `${x}: timer`)].join(", ")} } max ${t.max}`;
    case "set": return `set ${typeName(t.key)} max ${t.max}`;
  }
}

/** Whether a contract's state is final: no transition and no timeout leaves it. */
export function isFinal(c: RContract, st: string): boolean {
  return c.trans.get(st)!.size === 0 && !c.timeouts?.get(st)?.length;
}

/** The type of an expression. An instant (`time`) records its form: `now` is `now`, possibly plus or minus a duration
 *  (`off`); otherwise a stored instant. A duration is of a named set, or a literal. */
type ET = { k: "int" } | { k: "bool" } | { k: "enum"; name: string; values?: string[] } | { k: "opaque"; name: string } | { k: "ordered"; name: string } | { k: "none" } | { k: "new" }
  | { k: "time"; now?: boolean; off?: boolean } | { k: "dur"; name?: string; lit?: number; values?: number[] }
  /** a date of type `t`, or a date literal (F5b) that takes the type of the date it meets */
  | { k: "date"; t: Extract<RType, { k: "date" }> } | { k: "datelit"; v: number; text: string }
  /** a value of timeline `name` (F6b): `now(H)` is `now`, possibly plus or minus an integer offset (`off`); otherwise
   *  a stored value */
  | { k: "line"; name: string; now?: boolean; off?: boolean };
function etName(t: ET) {
  if (t.k === "new") return "a new value";
  if (t.k === "time") return "an instant";
  if (t.k === "dur") return t.name ?? "a duration";
  if (t.k === "date") return typeName(t.t);
  if (t.k === "datelit") return `the date @${t.text}`;
  if (t.k === "line") return `a value of ${t.name}`;
  if (t.k === "enum" && t.name.startsWith("enum#")) return t.values ? `enum {${t.values.join(", ")}}` : "anonymous enum";
  return t.k === "enum" || t.k === "opaque" || t.k === "ordered" ? t.name : t.k;
}
function toET(t: RType): ET {
  if (t.k === "map" || t.k === "set") throw new Error("internal error: a collection as a value");
  if (t.k === "int") return { k: "int" };
  if (t.k === "bool") return { k: "bool" };
  if (t.k === "enum") return { k: "enum", name: t.name, values: t.values };
  if (t.k === "time") return { k: "time" };
  if (t.k === "duration") return { k: "dur", name: t.name, values: t.values };
  if (t.k === "date") return { k: "date", t };
  if (t.k === "timeline") return { k: "line", name: t.name };
  return { k: t.k, name: t.name };
}
function assignable(target: RType, src: ET): boolean {
  switch (target.k) {
    case "int": return src.k === "int";
    case "bool": return src.k === "bool";
    case "enum": return src.k === "enum" && src.name === target.name;
    case "opaque": return (src.k === "opaque" && src.name === target.name) || src.k === "none" || src.k === "new";
    case "ordered": return (src.k === "ordered" && src.name === target.name) || src.k === "none";
    case "time": return src.k === "time" || src.k === "none";
    case "timeline": return (src.k === "line" && src.name === target.name) || src.k === "none";
    case "duration": return src.k === "dur" && (src.name !== undefined ? src.name === target.name : target.values.includes(src.lit!));
    case "date": return (src.k === "date" && src.t.name === target.name) || src.k === "none" || src.k === "datelit";
    case "map": case "set": return false;
  }
}
/** `new` takes the opaque type of the place it is written in. */
function annotate(e: Expr, t: RType, cx: { err: CtxErr }) {
  if (e.k === "new" && t.k === "opaque") e.type = t.name;
  // a date literal stored, sent or passed (F5b): on a boundary and inside the range
  if (t.k === "date") { const m = dateLitIn(e, t, true); if (m) cx.err(m.code, m.msg, e.loc, { values: m.values }); }
}
/** A date literal met by date type `t` (F5b): its unit index, which must be on a unit boundary; `inRange`: and inside
 *  the range (where it is stored or sent). Returns an error message, or null. */
function dateLitIn(e: Expr, t: Extract<RType, { k: "date" }>, inRange: boolean): { code: TypeCode; msg: string; values: { date: string; type: string } } | null {
  if (e.k !== "datelit") return null;
  if (!onBoundary(e.v, t)) return { code: "type.date_not_on_boundary", msg: `@${e.text} is not on a unit boundary of ${typeName(t)} (units of ${dur(t.g)} from @${format(0, t)})`, values: { date: e.text, type: typeName(t) } };
  const i = indexOf(e.v, t);
  if (inRange && (i < 0 || i >= t.n)) return { code: "type.date_out_of_range", msg: `@${e.text} is outside ${typeName(t)} (@${format(0, t)} .. @${format(t.n - 1, t)})`, values: { date: e.text, type: typeName(t) } };
  e.idx = i;
  return null;
}
/** an offset in minutes as written: +00:00, -03:00 */
export function zoneText(off: number): string {
  const a = Math.abs(off);
  return `${off < 0 ? "-" : "+"}${String(Math.floor(a / 60)).padStart(2, "0")}:${String(a % 60).padStart(2, "0")}`;
}
/** a duration in its largest whole unit, as written in the language */
function dur(ms: number): string {
  for (const [u, k] of [["d", 86_400_000], ["h", 3_600_000], ["min", 60_000], ["s", 1000]] as const) if (ms % k === 0) return `${ms / k}${u}`;
  return `${ms}ms`;
}

/** Whether a service and component use a form that 0.x does not have: keys, `per`, `max`, `dedup`, `new`, `~`
 *  events, `for each`, `first`, `order none`, `loss any`, `reorder` or a fault with `on`. Those programs are checked by the search over the step function (check/keyed.ts);
 *  every other program keeps the 0.x checker, byte for byte. `dates` false: date values (variables, fields and the
 *  calendar functions) do not count, only what else the program uses, their clock included. */
export function newForms(service: RService, component: RComponent | null, dates = true): boolean {
  if (service.time) return true;
  // item 9: request/response contracts, reads and senders
  if (service.ports.some((p) => p.from || p.contract.requests || p.contract.reads)) return true;
  if (service.ports.some((p) => p.contract.key || p.contract.exchange || p.max !== undefined || p.dedup || p.contract.orderNone)) return true;
  if (service.faults.list.some((f) => f.named || f.n === "any" || f.kind === "reorder")) return true;
  if (service.properties.some((pr) => pr.forEach || pr.p.k === "always" || (pr.p.k === "precedes" && pr.p.first) || propEvents(pr.p).some((e) => e.dir === "~"))) return true;
  // F9: the broker's freedoms
  if (service.broker) return true;
  // F7: pure externals, whose results the state keeps
  if (service.pure?.length) return true;
  // F7: outcome events and `only if`
  if (service.properties.some((pr) => pr.p.k === "only_if" || propEvents(pr.p).some((e) => e.dir === "is"))) return true;
  if (service.goals.some((g) => g.seq.some((e) => e.dir === "~"))) return true;
  if (!component) return false;
  if (component.per) return true;
  // timelines (F6b): their zones are in the 0.1 search
  if (component.lines?.length) return true;
  if (component.vars.some((v) => v.type.k === "map" || v.type.k === "set")) return true;
  // dates (F5b), in a variable, an entry or a message
  const hasDate = (t: RType): boolean => (dates && t.k === "date") || (t.k === "map" && (t.key.k === "date" || t.fields.some((f) => f.type.k === "date"))) || (t.k === "set" && t.key.k === "date");
  if (component.vars.some((v) => hasDate(v.type))) return true;
  // a date clock (F5b): now(D) read, a timer at a date or a window of a received field, also with no date place;
  // the 0.x checker has no date clock
  if (component.clocks?.length) return true;
  // ordered values (F6)
  const hasOrd = (t: RType): boolean => t.k === "ordered" || (t.k === "map" && (t.key.k === "ordered" || t.fields.some((f) => f.type.k === "ordered"))) || (t.k === "set" && t.key.k === "ordered");
  if (component.vars.some((v) => hasOrd(v.type))) return true;
  if (service.ports.some((p) => [...p.contract.messages.values()].some((m) => m.fields.some((f) => hasOrd(f.type))))) return true;
  if (service.ports.some((p) => [...p.contract.messages.values()].some((m) => m.fields.some((f) => hasDate(f.type))))) return true;
  const expr = (e: Expr): boolean => e.k === "new" || (e.k === "un" && expr(e.e)) || (e.k === "bin" && (["*", "/", "%"].includes(e.op) || expr(e.l) || expr(e.r))) || (e.k === "call" && e.args.some(expr))
    || e.k === "field" || e.k === "in" || e.k === "size" || e.k === "agg" || (e.k === "fn" && (dates || !e.spec || e.args.some(expr)));
  const stmt = (x: Stmt): boolean => x.k === "assign" ? expr(x.e)
    : x.k === "send" ? !!x.key || x.args.some(expr)
    : x.k === "if" ? expr(x.cond) || x.then.some(stmt) || x.else.some(stmt)
    : true;
  return [...component.handlers.values()].some((h) => h.key !== undefined || h.body.some(stmt));
}

export interface Model { service: RService; component: RComponent | null }

/** The type of a binary operation with a date (F5b): `d + n` and `d - n` (n units, or a duration that is a whole
 *  number of units), `d1 - d2` (an int), and comparisons of dates of one type, with literals, or with none. */
function dateOp(e: Extract<Expr, { k: "bin" }>, l: ET, r: ET, cx: Ctx): ET {
  e.date = true;
  if (e.op === "and" || e.op === "or") cx.err("type.needs_bool", `'${e.op}' needs bool on both sides`, e.loc, { values: { op: e.op } });
  if (l.k === "datelit" && r.k !== "date") cx.err("type.date_literal_needs_date", `a date literal takes the type of the date it meets: write d ${e.op} @${(l as { text: string }).text}, with d a date`, e.loc);
  if (e.op === "+" || e.op === "-") {
    if (l.k !== "date") cx.err("type.date_comes_first", `a date is added to with 'd ${e.op} n': the date comes first`, e.loc, { values: { op: e.op } });
    if (e.op === "-" && (r.k === "date" || r.k === "datelit")) {
      if (r.k === "date" && r.t.name !== l.t.name) cx.err("type.date_types_differ", `cannot subtract dates of two types (${typeName(l.t)} and ${typeName(r.t)})`, e.loc, { values: { left: typeName(l.t), right: typeName(r.t) } });
      if (r.k === "datelit") { const m = dateLitIn(e.r, l.t, false); if (m) cx.err(m.code, m.msg, e.r.loc, { values: m.values }); }
      return { k: "int" };
    }
    if (r.k === "dur") {
      const vs = r.values ?? [r.lit!];
      const bad = vs.find((v) => v % l.t.g !== 0);
      if (bad !== undefined) cx.err("type.duration_not_whole_units", `${dur(bad)} is not a whole number of units of ${typeName(l.t)} (${dur(l.t.g)})`, e.r.loc, { values: { duration: dur(bad), type: typeName(l.t) } });
      e.unit = l.t.g;
      return { k: "date", t: l.t };
    }
    if (r.k !== "int") cx.err("type.date_offset_type", `'${e.op}' after a date takes a number of units or a duration, got ${etName(r)}`, e.loc, { values: { op: e.op, found: etName(r) } });
    return { k: "date", t: l.t };
  }
  if (["==", "!=", "<", "<=", ">", ">="].includes(e.op)) {
    if (l.k !== "date" && r.k !== "date") cx.err("type.date_literal_needs_date", `a date literal is compared with a date: write d == ${l.k === "datelit" ? l.text : r.k === "datelit" ? r.text : "@2027-01-01"}, with d a date`, e.loc);
    const d = (l.k === "date" ? l : r) as { k: "date"; t: Extract<RType, { k: "date" }> };
    const other = l.k === "date" ? r : l, oe = l.k === "date" ? e.r : e.l;
    if (other.k === "none") {
      if (e.op !== "==" && e.op !== "!=") cx.err("type.date_none_equality_only", `a date is compared with none by == and != only`, e.loc);
      return { k: "bool" };
    }
    if (other.k === "datelit") { const m = dateLitIn(oe, d.t, false); if (m) cx.err(m.code, m.msg, oe.loc, { values: m.values }); return { k: "bool" }; }
    if (other.k !== "date" || other.t.name !== d.t.name) cx.err("type.cannot_compare", `cannot compare ${etName(l)} with ${etName(r)}`, e.loc, { values: { left: etName(l), right: etName(r) } });
    return { k: "bool" };
  }
  cx.err("type.date_operator", `dates take no '${e.op}'`, e.loc, { values: { op: e.op } });
}

/** Names a port cannot take: the service's data keys records by port name, where `loc` is a source position,
 *  `portByName` the derived map, and '__proto__' a prototype (F4 of docs/design/po17-o7.md) */
const RESERVED_PORT_NAMES: ReadonlySet<string> = new Set(["loc", "portByName", "__proto__"]);

export function buildModel(specProgram: Program, componentProgram: Program | null, componentFile = "component"): Model {
  // ---- types (shared namespace) ----
  const types = new Map<string, RType>();
  const enumLits = new Map<string, RType>();
  /** item 4: whether the service states a release, and the zones the date types name */
  let stated = false;
  const zones = new Set<string>();
  // `code` null: a guard no program reaches (item 10, test/codes-coverage.ts UNREACHABLE), an error without a code
  const err: (code: TypeCode | null, msg: string, loc: Loc, file?: string, more?: Omit<Coded, "code">) => never = (code, msg, loc, file, more = {}) => { throw new LangError("type", msg, loc, file, code === null ? undefined : { code, ...more }); };

  const registerEnum = (t: RType, loc: Loc, file?: string) => {
    if (t.k !== "enum") return;
    const seen = new Set<string>();
    for (const v of t.values) {
      // an enum value is a key of plain objects in the checker; '__proto__' would set a prototype instead
      if (v === "__proto__") err("type.reserved_name", `'__proto__' cannot name an enum value; use another name`, loc, file, { values: { name: v } });
      if (seen.has(v)) err("type.duplicate_enum_value", `value '${v}' repeated in the enum`, loc, file, { values: { value: v } });
      seen.add(v);
      if (enumLits.has(v)) err("type.enum_value_not_unique", `the enum value '${v}' already exists in another enum; value names must be unique in the file`, loc, file, { values: { value: v } });
      enumLits.set(v, t);
    }
  };
  const resolve = (t: TypeRef, loc: Loc, file?: string, field = false): RType => {
    if (t.k === "map" || t.k === "set") err("type.collection_not_variable", `a ${t.k} is the type of a component variable only`, loc, file, { values: { kind: t.k } });
    if (t.k === "timeline") return { k: "timeline", name: t.name, R: t.R, N: t.N };
    if (t.k === "window") {
      // F5b: a window of a date type, on a message field only; F6b: of a timeline, `H[A..B]` from now(H)
      const r = types.get(t.name);
      if (r?.k === "timeline") {
        if (!field) err("type.window_not_field", `'${t.name}[${t.lo}..${t.hi}]': a window applies to a message field, checked when the message arrives`, t.loc, file, { values: { type: t.name } });
        return { ...r, win: { lo: t.lo, hi: t.hi } };
      }
      if (!r || r.k !== "date") err("type.window_needs_date_or_timeline", `'${t.name}[${t.lo}..${t.hi}]': a window applies to a date or timeline type, and '${t.name}' is not one`, t.loc, file, { values: { type: t.name } });
      if (!field) err("type.window_not_field", `'${t.name}[${t.lo}..${t.hi}]': a window applies to a message field, checked when the message arrives`, t.loc, file, { values: { type: t.name } });
      return { ...r, win: { lo: t.lo, hi: t.hi } };
    }
    if (t.k === "named") {
      const r = types.get(t.name);
      if (!r && t.name === "time") return { k: "time" };
      if (!r) err("type.unknown_type", `unknown type '${t.name}'`, t.loc, file, { values: { type: t.name } });
      return r;
    }
    if (t.k === "date") {
      // F5b: the range and its alignment (a day's boundary is a unit boundary when the unit divides a day)
      const DAY = 86_400_000;
      const text = (x: number) => `@${format(0, { g: t.g, a: x })}`;
      if (t.b < t.a) err("type.empty_date_range", `an empty date range: ${text(t.a)} .. ${text(t.b)}`, t.loc, file);
      if ((t.b - t.a) % t.g !== 0) err("type.date_range_not_whole_units", `the last unit ${text(t.b)} is not a whole number of ${dur(t.g)} after the first, ${text(t.a)}`, t.loc, file);
      const tod = ((t.a % DAY) + DAY) % DAY;
      if (DAY % t.g === 0 && tod % t.g !== 0) err("type.date_first_not_on_boundary", `the first unit ${text(t.a)} is not on a boundary of ${dur(t.g)} in its day`, t.loc, file);
      if (t.g % DAY === 0 && tod !== 0) err("type.date_first_not_midnight", `with units of ${dur(t.g)}, the first unit starts at midnight: write ${text(t.a - tod)}`, t.loc, file);
      const n = (t.b - t.a) / t.g + 1;
      if (!Number.isSafeInteger(n)) err(null, `the date range has more units than an exact integer counts`, t.loc, file);
      if (!t.zone) return { k: "date", name: t.name, g: t.g, a: t.a, n, off: t.off };
      // item 4: the release is the program's (Q3), then the zone is one of its names, then some unit has an instant
      const { name: zn, loc: zl } = t.zone;
      if (!stated) err("type.zone_needs_tz", `'zone ${zn}' needs the release of the tz database it is written against: write 'tz ${tzRelease()}' in the service`, zl, file, { values: { zone: zn, release: tzRelease() } });
      const zone = namedZone(zn, { g: t.g, a: t.a, n });
      if (!zone) {
        const near = zoneNames().find((z) => z.toLowerCase() === zn.toLowerCase());
        err("type.unknown_zone", `tz ${tzRelease()} has no zone '${zn}'${near ? `: write ${near}` : " (a name that only links to another zone is not taken: write the zone it links to)"}`, zl, file, { values: { zone: zn, release: tzRelease() } });
      }
      const r: Extract<RType, { k: "date" }> = { k: "date", name: t.name, g: t.g, a: t.a, n, zone };
      if (absStart(r) === absEnd(r)) err("type.date_range_empty", `the clock of ${zn} jumps over every unit of ${text(t.a)} .. ${text(t.b)}: no instant has a date of this type`, t.loc, file, { values: { zone: zn } });
      zones.add(zn);
      return r;
    }
    if (t.k === "duration") {
      if (new Set(t.values).size !== t.values.length) err("type.duplicate_duration", `a duration repeated in 'duration { … }'`, loc, file);
      return { k: "duration", name: t.name, values: [...t.values] };
    }
    if (t.k === "enum") {
      // an anonymous enum with exactly the values of an existing enum is that same type
      if (t.name.startsWith("enum#")) {
        const prev = enumLits.get(t.values[0]);
        if (prev && prev.k === "enum" && prev.values.length === t.values.length && t.values.every((v, i) => v === prev.values[i])) return prev;
      }
      const r: RType = { k: "enum", name: t.name, values: t.values };
      registerEnum(r, loc, file);
      return r;
    }
    return t;
  };

  const allDecls = [
    ...specProgram.decls.map((d) => ({ d, file: "service" as string | undefined })),
    ...(componentProgram?.decls ?? []).map((d) => ({ d, file: componentFile as string | undefined })),
  ];
  if (componentProgram) {
    for (const d of componentProgram.decls) {
      if (d.kind !== "component" && d.kind !== "type") {
        err("type.component_file_declaration", `the component file can only declare 'type' and 'component'; '${d.kind} ${d.name}' belongs to the service, which is read-only`, d.loc, componentFile, { values: { kind: d.kind, name: d.name } });
      }
    }
  }
  // item 4, Q3: the release the service states is the one this package has, whether or not a type names a zone
  for (const { d } of allDecls) {
    if (d.kind !== "service" || !d.tz) continue;
    if (d.tz.release !== tzRelease()) err("type.tz_release", `the service is written against tz ${d.tz.release}, and this version of viz has tz ${tzRelease()}: use a version of viz with that release, or write 'tz ${tzRelease()}' and check the program again under its rules`, d.tz.loc, undefined, { values: { stated: d.tz.release, release: tzRelease() } });
    stated = true;
  }
  for (const { d, file } of allDecls) {
    if (d.kind !== "type") continue;
    if (types.has(d.name)) {
      // repeating the service's own definition in the component file is accepted
      const prev = types.get(d.name)!;
      const t = d.type;
      const same =
        (t.k === "bool" && prev.k === "bool") ||
        (t.k === "int" && prev.k === "int" && t.lo === prev.lo && t.hi === prev.hi) ||
        (t.k === "opaque" && prev.k === "opaque") ||
        (t.k === "ordered" && prev.k === "ordered") ||
        (t.k === "timeline" && prev.k === "timeline" && t.R === prev.R && t.N === prev.N) ||
        (t.k === "enum" && prev.k === "enum" && t.values.length === prev.values.length && t.values.every((v, i) => v === prev.values[i])) ||
        (t.k === "duration" && prev.k === "duration" && t.values.length === prev.values.length && t.values.every((v, i) => v === prev.values[i])) ||
        (t.k === "date" && prev.k === "date" && t.g === prev.g && t.a === prev.a && (t.b - t.a) / t.g + 1 === prev.n && t.off === prev.off && t.zone?.name === prev.zone?.name);
      if (same) continue;
      err("type.duplicate_type", `type '${d.name}' declared twice, with different definitions${file === componentFile ? "; the service already declares this type, use it without redeclaring it" : ""}`, d.loc, file, { values: { type: d.name } });
    }
    if (d.type.k === "named") err("type.type_alias", `type '${d.name}' cannot be an alias of another type`, d.loc, file);
    // F6: `ordered` is the ordered type wherever a type is written, so no type takes that name
    if (d.name === "ordered") err("type.reserved_type_name", `'ordered' is a type of its own (type T = ordered): give this type another name`, d.loc, file, { values: { type: d.name } });
    if (d.name === "timeline") err("type.reserved_type_name", `'timeline' is a type of its own (type H = timeline): give this type another name`, d.loc, file, { values: { type: d.name } });
    types.set(d.name, resolve(d.type, d.loc, file));
  }

  // ---- contracts ----
  const contracts = new Map<string, RContract>();
  for (const { d } of allDecls) {
    if (d.kind !== "contract") continue;
    if (contracts.has(d.name)) err("type.duplicate_contract", `contract '${d.name}' declared twice`, d.loc, undefined, { values: { contract: d.name } });
    contracts.set(d.name, buildContract(d, (t, l) => resolve(t, l, undefined, true), (code, m, l, more) => err(code, m, l, undefined, more)));
  }

  // ---- service ----
  const services = allDecls.filter((x) => x.d.kind === "service").map((x) => x.d as ServiceDecl);
  if (services.length !== 1) err("type.service_count", `expected exactly one 'service', found ${services.length}`, { line: 1, col: 1 }, undefined, { values: { found: services.length } });
  const s = services[0];
  const ports: RPort[] = [];
  const portByName = new Map<string, RPort>();
  for (const p of s.ports) {
    const c = contracts.get(p.contract);
    if (!c) err("type.unknown_contract", `unknown contract '${p.contract}'`, p.loc, undefined, { values: { contract: p.contract } });
    if (portByName.has(p.name)) err("type.duplicate_port", `port '${p.name}' declared twice`, p.loc, undefined, { values: { port: p.name } });
    // a port name keys the service's records (the broker's freedoms); in the data `loc` is a source position, and
    // `portByName` the derived map, and '__proto__' would set a prototype instead of a key (F4 of po17-o7.md)
    if (RESERVED_PORT_NAMES.has(p.name)) err("type.reserved_name", `'${p.name}' cannot name a port: the service's data reserves it; use another name`, p.loc, undefined, { values: { name: p.name } });
    if (p.provided && c.idempotent.size) {
      // On a provided port the component is the provider, and in the model a network copy and a client
      // resend are the same message: keeping the promise there is a separate decision (component-side dedup).
      err("type.idempotent_on_provides", `contract '${c.name}' declares 'idempotent', which only applies on a 'requires' port; '${p.name}' is 'provides'`, p.loc, undefined, { values: { contract: c.name, port: p.name } });
    }
    if (p.max !== undefined && !c.key) {
      err("type.max_needs_key", c.exchange
        ? `contract '${c.name}' declares 'key exchange', which has one conversation at a time; remove 'max' from port '${p.name}'`
        : `'max' limits the conversations of a keyed port; contract '${c.name}' of port '${p.name}' declares no 'key'`, p.loc, undefined, { values: { contract: c.name, port: p.name } });
    }
    if (p.dedup && !p.provided) err("type.dedup_on_requires", `'dedup' applies to a 'provides' port; on '${p.name}', a 'requires' port, the runtime already discards copies by message id`, p.loc, undefined, { values: { port: p.name } });
    // F5b: a window is checked when the message arrives at the component: not on a message the component sends
    for (const m of c.messages.values()) {
      const sends = c.msgDir.get(m.name) === (p.provided ? "!" : "?");
      const f = m.fields.find((x) => x.type.k === "date" && x.type.win);
      if (sends && f) err("type.window_on_sent_field", `field '${f.name}' of '${m.name}' has a window, checked when a message arrives; on port '${p.name}' the component sends '${m.name}': use the date type without a window`, p.loc, undefined, { values: { field: f.name, message: m.name, port: p.name } });
      // F6b: the component reads timeline values from messages it receives; it sends none in 0.1
      const l = m.fields.find((x) => x.type.k === "timeline");
      if (sends && l) err("type.timeline_on_sent_field", `field '${l.name}' of '${m.name}' is a value of timeline ${(l.type as { name: string }).name}; on port '${p.name}' the component sends '${m.name}', and it cannot send a timeline value in 0.1`, p.loc, undefined, { values: { field: l.name, message: m.name, port: p.name } });
    }
    // item 9, RR5: an rr contract on a provides port is `dedup` whether or not it says so
    const rr = !!c.requests;
    if (p.serve !== undefined && !(rr && p.provided)) err("type.rr_port_side", `'serve within' is the time the server takes to answer a request, on a 'provides' port whose contract has request clauses; ${p.provided ? `contract '${c.name}' has none` : `'${p.name}' is a 'requires' port`}`, p.loc, undefined, { values: { port: p.name, contract: c.name } });
    if (c.key?.fresh && !p.provided) err("type.rr_port_side", `contract '${c.name}' has 'key fresh', which binds the client of a 'provides' port; on '${p.name}', a 'requires' port, the component is the client: use a contract with 'key ${c.key.name}'`, p.loc, undefined, { values: { port: p.name, contract: c.name } });
    const bk = rr && p.provided ? s.broker?.find((b) => b.on.some((o) => o.name === p.name)) : undefined;
    if (bk) err("type.rr_port_side", `'${bk.kind} on ${p.name}': the peer of a request/response port waits for the reply to its request, and a broker does not; contract '${c.name}' has request clauses`, bk.loc, undefined, { values: { port: p.name, contract: c.name } });
    const from = p.from ? senderOf(p, c) : undefined;
    // the sender is one more value of what the component receives on this port, so the port has its own copy of the
    // contract's messages
    const own: RContract = from ? { ...c, messages: new Map([...c.messages].map(([n, m]) => [n, c.msgDir.get(n) === "?" ? { name: n, fields: [...m.fields, { name: SENDER, type: from.type }] } : m])) } : c;
    const rp: RPort = { name: p.name, provided: p.provided, contract: own, ...(p.max !== undefined ? { max: p.max } : {}), ...(p.dedup || (rr && p.provided) ? { dedup: true } : {}),
      ...(p.serve !== undefined ? { serve: p.serve } : {}), ...(from ? { from } : {}) };
    ports.push(rp);
    portByName.set(p.name, rp);
  }
  const externals = new Map<string, RType[]>();
  for (const e of s.externals) {
    if (externals.has(e.name)) err("type.duplicate_external", `external '${e.name}' declared twice`, e.loc, undefined, { values: { external: e.name } });
    externals.set(e.name, e.params.map((f) => {
      const t = resolve(f.type, e.loc);
      if (t.k === "time") err("type.external_instant_param", `external '${e.name}': an instant cannot be passed to an external in 0.1; compare it with 'now' in the handler instead`, e.loc, undefined, { values: { external: e.name } });
      if (t.k === "timeline") err("type.external_timeline_param", `external '${e.name}': a timeline value cannot be passed to an external in 0.1; compare it in the handler instead`, e.loc, undefined, { values: { external: e.name } });
      return t;
    }));
    e.params.forEach((f, i) => {
      if (e.params.findIndex((g) => g.name === f.name) < i) err("type.duplicate_param", `external '${e.name}' has two parameters named '${f.name}'; give each its own name`, e.loc, undefined, { values: { name: f.name } });
    });
  }
  /** item 9, SN1 and SN2: the port's sender type, and who may send each message and make each read of the port */
  function senderOf(p: ServiceDecl["ports"][number], c: RContract): NonNullable<RPort["from"]> {
    const type = resolve(p.from!.type, p.from!.loc);
    if (!p.provided || (type.k !== "enum" && type.k !== "opaque")) {
      err("type.sender_type", p.provided ? `the sender type of port '${p.name}' is an enum (roles) or an opaque type (an identity); ${typeName(type)} is neither`
        : `'from' says who sends to the component on a 'provides' port; '${p.name}' is a 'requires' port, whose one peer is its provider`, p.from!.loc, undefined, { values: { port: p.name, type: typeName(type) } });
    }
    if (type.k === "enum" && type.values.includes("any")) err("type.sender_type", `${typeName(type)} has a value named 'any', which 'allow' reads as every sender: rename the value`, p.from!.loc, undefined, { values: { port: p.name, type: typeName(type) } });
    // the sender is one more value of each message and read, named `from`
    for (const m of [...[...c.messages.values()].filter((m) => c.msgDir.get(m.name) === "?").map((m) => ({ name: m.name, fields: m.fields })), ...(c.reads ?? []).map((r) => ({ name: r.name, fields: r.params }))]) {
      if (m.fields.some((f) => f.name === SENDER)) err("type.name_hidden", `'${m.name}' of contract '${c.name}' has a field named '${SENDER}', the name of the sender in a trace of port '${p.name}', which has senders: rename the field`, p.from!.loc, undefined, { values: { name: SENDER } });
    }
    const allow: RAllow[] = [];
    for (const a of (s.allow ?? []).filter((x) => x.event.port === p.name)) {
      const ev = `${a.event.dir}${a.event.msg}`;
      if (allow.some((x) => x.ev === ev)) err("type.sender_unlisted", `'${p.name}${ev}' appears twice in 'allow': list each message and read once, with all its senders`, a.loc, undefined, { values: { port: p.name, event: ev } });
      if (a.by === "any") { allow.push({ ev, by: "any" }); continue; }
      const by: string[] = [];
      for (const b of a.by) {
        if (type.k !== "enum" || !type.values.includes(b.name)) {
          err("type.sender_value", type.k === "enum" ? `'${b.name}' is not a value of ${typeName(type)}, the sender type of port '${p.name}' (${type.values.join(", ")})`
            : `the senders of port '${p.name}' are identities of the opaque type ${typeName(type)}, which have no names: write 'by any', and decide in the handler with 'from who'`, b.loc, undefined, { values: { port: p.name, value: b.name } });
        }
        if (!by.includes(b.name)) by.push(b.name);
      }
      allow.push({ ev, by });
    }
    for (const ev of [...[...c.messages.keys()].filter((m) => c.msgDir.get(m) === "?").map((m) => `?${m}`), ...(c.reads ?? []).map((r) => `@${r.name}`)]) {
      if (!allow.some((x) => x.ev === ev)) err("type.sender_unlisted", `port '${p.name}' has senders ('from ${typeName(type)}') and 'allow' does not list '${p.name}${ev}': nobody may send it unless you say who; write allow { ${p.name}${ev} by … }, or by any`, p.loc, undefined, { values: { port: p.name, event: ev } });
    }
    return { type, allow };
  }
  /** item 9, SN3: the sender an event names. A value of the port's sender type must equal the event's sender; any
   *  other name is bound to it, as one more field. `n`: the values of the event before the sender. */
  const resolveFrom = (e: EventRef, port: RPort, n: number) => {
    // an event read before (the declarations are checked once per component)
    if (e.fromAt !== undefined) { if (e.fromAt > 0) e.binds = e.binds!.slice(0, e.fromAt); else delete e.binds; delete e.fromAt; }
    delete e.sender;
    if (e.binds && e.binds.length > n) err("type.event_bind_count", `'${e.msg}' has ${n} field(s) to bind; the event binds ${e.binds.length}`, e.loc, undefined, { values: { message: e.msg, expected: n, found: e.binds.length } });
    if (!e.from) return;
    if (!port.from || e.dir === "!") err("type.sender_value", !port.from ? `port '${e.port}' declares no senders: write 'from T' after its contract, or remove 'from ${e.from.name}'` : `'${e.port}!${e.msg}' is sent by the component; only what it receives has a sender`, e.from.loc, undefined, { values: { port: e.port, value: e.from.name } });
    const t = port.from.type;
    if (t.k === "enum" && t.values.includes(e.from.name)) { e.sender = e.from.name; return; }
    if (enumLits.has(e.from.name)) err("type.sender_value", `'${e.from.name}' is not a value of ${typeName(t)}, the sender type of port '${e.port}'`, e.from.loc, undefined, { values: { port: e.port, value: e.from.name } });
    if (e.from.name === "_") return;
    e.fromAt = e.binds?.length ?? 0;
    e.binds = [...(e.binds ?? []), ...Array.from({ length: n - e.fromAt }, () => null), e.from.name];
  };
  const checkEvent = (e: EventRef) => {
    if (e.dir === "is") {
      // F7: the outcome of a call to an external predicate
      const ps = externals.get(e.port);
      if (!ps) err("type.unknown_external", `unknown external '${e.port}'${portByName.has(e.port) ? `; '${e.port}' is a port: write ${e.port}?M or ${e.port}!M` : ""}`, e.loc, undefined, { values: { external: e.port } });
      if ((e.binds ?? []).length !== ps.length) err("type.outcome_bind_count", `external '${e.port}' takes ${ps.length} argument(s); the event binds ${(e.binds ?? []).length}: write one name or '_' for each`, e.loc, undefined, { values: { external: e.port, expected: ps.length, found: (e.binds ?? []).length } });
      return;
    }
    const port = portByName.get(e.port);
    if (!port) err("type.unknown_port", `unknown port '${e.port}'`, e.loc, undefined, { values: { port: e.port } });
    // item 9, SN3: a runtime event is the broker's or the port's, and nobody sends it
    if (e.dir === "~" && e.from) err("type.sender_value", `'${e.port}~${e.msg}' is an event of the runtime, which no client sends; only what the component receives has a sender: remove 'from ${e.from.name}'`, e.from.loc, undefined, { values: { port: e.port, value: e.from.name } });
    if (e.dir === "~" && e.msg === "DeadLetter") {
      // F9: the broker gave up on a message after the N deliveries of `dead_letter N`
      if (!s.broker?.some((b) => b.kind === "dead_letter" && b.on.some((o) => o.name === e.port))) err("type.dead_letter_event_needs_fault", `'${e.port}~DeadLetter' needs 'dead_letter N on ${e.port}' in the faults: only a broker that gives up on a message emits it`, e.loc, undefined, { values: { port: e.port } });
      // item 9, SN3: the sender is no field of the message, and is not bound by its position
      if (port.from && e.binds) {
        const n = Math.max(0, deadFields(port).length - 1);
        if (e.binds.length > n) err("type.event_bind_count", `'${e.port}~DeadLetter' has ${n} field(s) to bind; the event binds ${e.binds.length}`, e.loc, undefined, { values: { message: e.msg, expected: n, found: e.binds.length } });
      }
      return;
    }
    if (e.dir === "~") {
      if (e.msg !== "Refused") err("type.unknown_runtime_event", `there is no runtime event '${e.port}~${e.msg}'; the '~' events are '${e.port}~Refused', an opening beyond the port's 'max', and '${e.port}~DeadLetter' (F9)`, e.loc, undefined, { values: { port: e.port, event: e.msg } });
      if (port.max === undefined) err("type.refused_needs_max", `'${e.port}~Refused' needs 'max' on port '${e.port}': only a port with a limit refuses an opening`, e.loc, undefined, { values: { port: e.port } });
      if (e.binds) err("type.refused_has_no_fields", `'${e.port}~Refused' has no fields to bind`, e.loc, undefined, { values: { port: e.port } });
      return;
    }
    if (e.dir === "@") {
      // item 9: a read the client makes of the component's state
      const r = port.contract.reads?.find((x) => x.name === e.msg);
      if (!r) err("type.message_not_in_contract", `contract '${port.contract.name}' declares no read '${e.msg}'${port.contract.messages.has(e.msg) ? `; '${e.msg}' is a message: write ${e.port}?${e.msg} or ${e.port}!${e.msg}` : ""}`, e.loc, undefined, { values: { message: e.msg, contract: port.contract.name } });
      if (!port.provided) err("type.event_direction", `'${e.port}@${e.msg}' is a read of the port's provider; on '${e.port}', a 'requires' port, the component is the client, and its reads are not events`, e.loc, undefined, { values: { port: e.port, message: e.msg } });
      if (e.key !== undefined) err("type.read_key", `a read is of the component's whole state, not of a conversation: write '${e.port}@${e.msg}' without '[${e.key}]', and give the key as a parameter of the read`, e.loc, undefined, { values: { port: e.port, read: e.msg } });
      resolveFrom(e, port, r.params.length + 1);
      return;
    }
    const cd = compDir(port, e.msg);
    if (!cd) err("type.message_not_in_contract", `message '${e.msg}' does not exist in contract '${port.contract.name}'`, e.loc, undefined, { values: { message: e.msg, contract: port.contract.name } });
    if (cd !== e.dir) {
      err("type.event_direction", `on port '${e.port}' the component ${cd === "!" ? "sends" : "receives"} '${e.msg}'; write '${e.port}${cd}${e.msg}'`, e.loc, undefined, { values: { port: e.port, message: e.msg } });
    }
    if (port.from || e.from) resolveFrom(e, port, port.contract.messages.get(e.msg)!.fields.length - (port.from && e.dir === "?" ? 1 : 0));
  };
  const fieldsOf = (e: EventRef) => e.dir === "is"
    ? externals.get(e.port)!.map((type, i) => ({ name: `argument ${i + 1}`, type }))
    : e.dir === "~" && e.msg === "DeadLetter" ? deadFields(portByName.get(e.port)!)
    : e.dir === "@" ? readFields(portByName.get(e.port)!, portByName.get(e.port)!.contract.reads!.find((r) => r.name === e.msg)!)
    : portByName.get(e.port)!.contract.messages.get(e.msg)!.fields;
  /** names bound by an event, with the field type of each */
  const bindsOf = (e: EventRef) => {
    const out = new Map<string, RType>();
    if (!e.binds) return out;
    const fs = fieldsOf(e);
    if (e.binds.length > fs.length) {
      err("type.event_bind_count", `'${e.msg}' has ${fs.length} field(s) (${fs.map((f) => f.name).join(", ") || "none"}); the event binds ${e.binds.length}`, e.loc, undefined, { values: { message: e.msg, expected: fs.length, found: e.binds.length } });
    }
    e.binds.forEach((b, i) => {
      if (b === null) return;
      if (e.dir === "is" && (fs[i].type.k === "date" || fs[i].type.k === "ordered")) err("type.outcome_bind_type", `${fs[i].name} of '${e.port}' is ${fs[i].type.k === "date" ? "a date" : "an ordered value"}, and a property cannot bind it in 0.1; write '_' in its place`, e.loc, undefined, { values: { external: e.port } });
      if (fs[i].type.k === "time") err("type.bind_instant", `field '${fs[i].name}' of '${e.msg}' is an instant, and a property cannot bind it in 0.1; write '_' in its place`, e.loc, undefined, { values: { field: fs[i].name, message: e.msg } });
      if (fs[i].type.k === "timeline") err("type.bind_timeline", `field '${fs[i].name}' of '${e.msg}' is a timeline value, and a property cannot bind it (docs/design/f6b-proof.md, T3); write '_' in its place`, e.loc, undefined, { values: { field: fs[i].name, message: e.msg } });
      if (out.has(b)) err("type.duplicate_bind", `the name '${b}' appears twice in the same event`, e.loc, undefined, { values: { name: b } });
      out.set(b, fs[i].type);
    });
    return out;
  };
  /** One type, as in a handler: a kind and a name, also the hidden name of a type written in place (two `ordered` fields
   *  are two types); every integer is one type, whatever its range. The text of `typeName` does not tell them apart. */
  const sameType = (a: RType, b: RType) => a.k === b.k && (a as { name?: string }).name === (b as { name?: string }).name;
  const inPlace = (a: RType, b: RType) => (typeName(a) === typeName(b) ? "; each type written in place is its own: declare it once with 'type T = …' and give both the type T" : "");
  /** the names of an event that no rule reads (a `count`, a goal), each once as in every other event */
  const noRepeat = (e: EventRef) => {
    const b = e.binds?.find((x, i) => x !== null && e.binds!.indexOf(x) < i);
    if (typeof b === "string") err("type.duplicate_bind", `the name '${b}' appears twice in the same event`, e.loc, undefined, { values: { name: b } });
  };
  const checkSet = (set: EventRef[], bindsAllowed: boolean, what: string) => {
    for (const e of set) {
      checkEvent(e);
      if (e.dir === "is") {
        // the rules on what an outcome event may bind hold in every position (a `count` reads no field)
        bindsOf(e);
        if (!bindsAllowed && e.binds!.some((b) => b !== null)) err("type.binding_not_allowed", `binding values between events only works in 'precedes each', 'respond' and 'only if'; write '_' for each argument of ${e.port} in ${what}`, e.loc);
      } else if (e.fromAt !== undefined && !bindsAllowed) {
        // item 9: a name that is no sender's value would be bound, which this form does not take
        const p = portByName.get(e.port)!, t = p.from!.type;
        err("type.sender_value", `'${e.from!.name}' is not a sender of port '${p.name}'${t.k === "enum" ? ` (${t.values.join(", ")})` : `, whose identities have no names`}, and ${what} binds no name; ${t.k === "enum" ? "write one of them, or " : ""}remove 'from ${e.from!.name}'`, e.from!.loc, undefined, { values: { port: p.name, value: e.from!.name } });
      } else if (e.binds && !bindsAllowed) err("type.binding_not_allowed", `binding values between events only works in 'precedes each' and 'respond'; remove the '(…)' from ${what}`, e.loc);
    }
  };
  /** A binds names (every alternative binds the same names); B may use any of them, with the same type */
  const checkBinding = (a: EventRef[], b: EventRef[]) => {
    const per = a.map(bindsOf);
    const names = [...per[0].keys()];
    per.forEach((m, i) => {
      const ns = [...m.keys()];
      if (ns.length !== names.length || ns.some((n) => !names.includes(n))) {
        err("type.alternatives_bind_differ", `the alternatives of '… or …' must bind the same names (${names.join(", ") || "none"})`, a[i].loc);
      }
      for (const n of ns) if (!sameType(m.get(n)!, per[0].get(n)!)) err("type.bind_types_differ", `'${n}' binds fields of different types${inPlace(m.get(n)!, per[0].get(n)!)}`, a[i].loc, undefined, { values: { name: n } });
    });
    for (const e of b) {
      for (const [n, t] of bindsOf(e)) {
        if (!names.includes(n)) err("type.name_not_bound", `'${n}' is not bound in the first event; bind it there, for example ${a[0].port}${a[0].dir}${a[0].msg}(${n})`, e.loc, undefined, { values: { name: n } });
        if (!sameType(t, per[0].get(n)!)) err("type.bind_types_differ", `'${n}' binds fields of different types (${typeName(per[0].get(n)!)} and ${typeName(t)})${inPlace(per[0].get(n)!, t)}`, e.loc, undefined, { values: { name: n } });
      }
    }
  };
  /** Item 9, SN3: a name after `from` that is no value of the sender type is bound to the sender, and a name that no
   *  other event compares would match every sender: a misspelt sender would pass for any. `others`: the events
   *  whose names it is compared with. */
  const senderCompared = (set: EventRef[], others: EventRef[]) => {
    for (const e of set) {
      if (e.fromAt === undefined || others.some((o) => o.binds?.includes(e.from!.name))) continue;
      const p = portByName.get(e.port)!, t = p.from!.type;
      err("type.sender_value", `'${e.from!.name}' is ${t.k === "enum" ? `not a sender of port '${p.name}' (${t.values.join(", ")})` : `bound to the sender of port '${p.name}'`}, and no event it would be compared with uses the name, so it would match every sender: ${t.k === "enum" ? "write one of them, or " : ""}remove 'from ${e.from!.name}'`, e.from!.loc, undefined, { values: { port: p.name, value: e.from!.name } });
    }
  };
  const setText = (set: EventRef[]) => set.map((e) => `${e.port}${e.dir}${e.msg}`).join(" or ");
  const propNames = new Set<string>();
  const forEachTypes = new Map<string, { name: string; type: RType }>();
  for (const pr of s.properties) {
    if (propNames.has(pr.name)) err("type.duplicate_property", `property '${pr.name}' declared twice`, pr.loc, undefined, { values: { property: pr.name } });
    propNames.add(pr.name);
    const p = pr.p;
    if (p.k === "precedes" && p.within !== undefined && !p.each) err("type.within_needs_each", `'within' applies to 'precedes each': write ${setText(p.a)} precedes each ${setText(p.b)} within …`, pr.loc);
    if (p.k === "precedes" && p.within !== undefined && p.first) err("type.first_within", `'first … precedes each' does not take 'within' in 0.1`, pr.loc);
    if (p.k === "at_most" && p.within !== undefined && p.scope) err(null, `'at_most … within' counts in every window of its length, and takes no scope`, pr.loc);
    if (p.k === "at_most" && p.within !== undefined && p.n < 1) err("type.at_most_zero_within", `'at_most 0 … within' is 'never': write never …`, pr.loc);
    if (p.k === "always") {
      // F4: what each amount takes, and the bounds of count and sum
      for (const a of [...amountsOf(p.l), ...amountsOf(p.r)]) {
        checkSet(a.e, true, "");
        senderCompared(a.e, []);
        const ev = (e: EventRef) => `${e.port}${e.key !== undefined ? `[${e.key}]` : ""}${e.dir}${e.msg}`;
        if (a.op === "count") {
          if (a.x !== undefined) err("type.count_takes_no_value", `'count' counts events and takes no value: write count(${a.e.map(ev).join(" or ")}) bound N`, a.loc);
          a.e.forEach(noRepeat);
        } else {
          if (a.x === undefined) err("type.amount_needs_value", `'${a.op}' takes the value of a field: write ${a.op}(${ev(a.e[0])}(x): x)`, a.loc, undefined, { values: { op: a.op } });
          for (const e of a.e) {
            const t = bindsOf(e).get(a.x);
            if (!t) err("type.amount_value_not_bound", `'${a.x}' is not bound by ${ev(e)}; bind it, for example ${ev(e)}(${a.x})`, e.loc, undefined, { values: { name: a.x } });
            if (t.k !== "int") err("type.amount_needs_integer", `'${a.op}' takes an integer field; '${a.x}' is ${typeName(t)}`, e.loc, undefined, { values: { op: a.op, name: a.x, type: typeName(t) } });
          }
        }
        if ((a.op === "count" || a.op === "sum") && a.bound === undefined) err("type.amount_needs_bound", `'${a.op}' needs a bound: write ${a.op}(…) bound N; leaving -N..N is the violation bound_exceeded`, a.loc, undefined, { values: { op: a.op } });
        if (a.bound !== undefined && a.bound < 0) err("type.negative_bound", `a bound is at least 0: bound N means -N..N`, a.loc);
      }
    } else if (p.k === "never" || p.k === "at_most") {
      checkSet(p.e, false, "never/at_most");
      if (p.scope) { checkSet(p.scope.s, false, "the scope"); if (p.scope.k === "after_until") checkSet(p.scope.t, false, "the scope"); }
    } else if (p.k === "only_if") {
      // F7: the names that B and C both bind are compared; the others match anything
      checkSet(p.b, true, ""); checkSet(p.c, true, "");
      senderCompared(p.b, p.c); senderCompared(p.c, p.b);
      const seen = new Map<string, RType>();
      for (const e of [...p.b, ...p.c]) {
        for (const [n, t] of bindsOf(e)) {
          const was = seen.get(n);
          if (was && !sameType(was, t)) err("type.bind_types_differ", `'${n}' binds values of different types (${typeName(was)} and ${typeName(t)})${inPlace(was, t)}`, e.loc, undefined, { values: { name: n } });
          seen.set(n, t);
        }
      }
    } else if ((p.k === "precedes" && p.each) || p.k === "respond") {
      checkSet(p.a, true, ""); checkSet(p.b, true, "");
      checkBinding(p.a, p.b);
      senderCompared(p.a, p.b);
    } else {
      checkSet(p.a, false, p.k === "precedes" ? "'precedes' without 'each'" : "'after … never'");
      checkSet(p.b, false, p.k === "precedes" ? "'precedes' without 'each'" : "'after … never'");
    }
    // `for each k:` and the events written port[k]
    const refs = propEvents(p);
    let ft: RType | undefined;
    for (const e of refs) {
      if (e.key === undefined) continue;
      if (!pr.forEach || e.key !== pr.forEach.name) {
        err(pr.forEach ? "type.for_each_key_name" : "type.key_needs_for_each", pr.forEach ? `'${e.port}[${e.key}]': the key of this property is named '${pr.forEach.name}'` : `'${e.port}[${e.key}]' in a property needs 'for each ${e.key}:' before it`, e.loc, undefined, { values: { port: e.port, key: e.key } });
      }
      const c = portByName.get(e.port)!.contract;
      if (!c.key) err(c.exchange ? "type.key_hidden" : "type.contract_has_no_key", c.exchange ? `the key of port '${e.port}' is hidden ('key exchange'); write '${e.port}${e.dir}${e.msg}'` : `contract '${c.name}' of port '${e.port}' declares no 'key'; write '${e.port}${e.dir}${e.msg}'`, e.loc, undefined, { values: { port: e.port, contract: c.name } });
      if (ft && typeName(ft) !== typeName(c.key.type)) err("type.for_each_key_types", `'${pr.forEach.name}' would be a key of two types (${typeName(ft)} and ${typeName(c.key.type)})`, e.loc, undefined, { values: { name: pr.forEach.name } });
      ft = c.key.type;
    }
    if (pr.forEach && !ft) err("type.for_each_unused", `'for each ${pr.forEach.name}:' needs at least one event written port[${pr.forEach.name}], on a port whose contract declares 'key'`, pr.forEach.loc, undefined, { values: { name: pr.forEach.name } });
    if (ft) forEachTypes.set(pr.name, { name: pr.forEach!.name, type: ft });
  }
  for (const g of s.goals) {
    for (const e of g.seq) {
      if (e.dir === "is") err("type.goal_outcome", `a goal reaches messages; the outcome of '${e.port}' cannot be a step of a goal in 0.1`, e.loc, undefined, { values: { external: e.port } });
      checkEvent(e);
      noRepeat(e);
      senderCompared([e], []);
      if (e.key !== undefined) err("type.goal_key", `a goal is reached in any conversation; write '${e.port}${e.dir}${e.msg}' without '[${e.key}]'`, e.loc, undefined, { values: { port: e.port } });
    }
  }
  // ---- item 9: `allow` names events of the ports with senders, each a message the component receives or a read
  for (const a of s.allow ?? []) {
    // an outcome names an external, not a port
    if (a.event.dir === "is") err("type.sender_value", `an entry of 'allow' names a message the component receives or a read, not the outcome of the external '${a.event.port}': write port?Msg by … or port@Read by …`, a.loc, undefined, { values: { port: a.event.port, value: a.by === "any" ? "any" : a.by[0].name } });
    checkEvent(a.event);
    const port = portByName.get(a.event.port)!;
    if (!port.from) err("type.sender_value", `port '${port.name}' declares no senders: write 'from T' after its contract, or remove it from 'allow'`, a.loc, undefined, { values: { port: port.name, value: a.by === "any" ? "any" : a.by[0].name } });
    if (a.event.binds || a.event.key !== undefined || a.event.from || (a.event.dir !== "?" && a.event.dir !== "@")) err("type.sender_value", `an entry of 'allow' names a message the component receives or a read, alone: write ${port.name}?Msg by … or ${port.name}@Read by …`, a.loc, undefined, { values: { port: port.name, value: a.by === "any" ? "any" : a.by[0].name } });
  }
  // ---- the broker's freedoms (F9): on a keyed provides port whose contract has Ack (and Nack, for dead_letter),
  // sent by the component. And a log: on such a port it is a broker, and on a requires port what the component sends is appended
  let broker: RService["broker"];
  const declOf = (p: RPort) => allDecls.find((x) => x.d.kind === "contract" && x.d.name === p.contract.name)!.d as ContractDecl;
  for (const b of s.broker ?? []) {
    if (b.kind === "dead_letter" && b.n! < 1) err("type.dead_letter_below_one", `'dead_letter ${b.n}': the broker gives up after N deliveries, so N is at least 1`, b.loc, undefined, { values: { n: b.n } });
    for (const o of b.on) {
      const p = portByName.get(o.name);
      if (!p) err("type.unknown_port", `'${b.kind} … on ${o.name}': there is no port '${o.name}'`, o.loc, undefined, { values: { port: o.name } });
      if (!p.provided && b.kind !== "log") err("type.broker_port_not_provided", `'${b.kind} on ${o.name}': the broker delivers to the component, so the port is one it provides`, o.loc, undefined, { values: { port: o.name } });
      if (!p.contract.key) err("type.broker_port_needs_key", `'${b.kind} on ${o.name}': contract '${p.contract.name}' needs 'key k: K', ${b.kind === "log" ? "since a log keeps the order of the messages of one key" : "one conversation per message"}`, o.loc, undefined, { values: { port: o.name, contract: p.contract.name } });
      if (!p.provided) {
        if (p.append) err("type.duplicate_broker_fault", `'log' on port '${o.name}' twice`, o.loc, undefined, { values: { port: o.name } });
        appendsTo(p, o.loc);
        p.append = true;
        continue;
      }
      for (const m of b.kind === "dead_letter" ? ["Ack", "Nack"] : ["Ack"]) {
        if (compDir(p, m) !== "!") err("type.broker_port_needs_message", `'${b.kind} on ${o.name}': contract '${p.contract.name}' needs the message '${m}', sent by the component`, o.loc, undefined, { values: { port: o.name, contract: p.contract.name, message: m } });
      }
      const second = secondMessage(declOf(p));
      if (second) err("type.broker_second_message", `state '${second.from}' takes '${second.msg}' while '${second.first}' can still have no 'Ack' or 'Nack': with '${b.kind}' on '${o.name}' the broker keeps one message of a conversation at a time. Answer '${second.first}' before this transition, or remove it: a message delivered again needs no transition here. Messages that the component works on together need a key each`, second.loc, undefined, { values: { port: o.name, contract: p.contract.name, state: second.from, message: second.msg, first: second.first } });
      // no prototype: a port may be named __proto__ or constructor
      broker ??= Object.create(null) as NonNullable<RService["broker"]>;
      const x = (Object.hasOwn(broker, o.name) ? broker[o.name] : (broker[o.name] = {}));
      if (b.kind === "log") { if (x.log) err("type.duplicate_broker_fault", `'log' on port '${o.name}' twice`, o.loc, undefined, { values: { port: o.name } }); x.log = true; }
      else if (b.kind === "redeliver") { if (x.redeliver) err("type.duplicate_broker_fault", `'redeliver' on port '${o.name}' twice`, o.loc, undefined, { values: { port: o.name } }); x.redeliver = true; }
      else { if (x.deadLetter !== undefined) err("type.duplicate_broker_fault", `'dead_letter' on port '${o.name}' twice`, o.loc, undefined, { values: { port: o.name } }); x.deadLetter = b.n!; }
    }
  }
  for (const b of s.broker ?? []) for (const o of b.on) {
    const p = portByName.get(o.name)!;
    if (b.kind === "log") { if (p.provided) { readsLog(p, o.loc); broker![o.name].redeliver = true; } continue; }
    if (broker![o.name].log) {
      err("type.log_excludes", b.kind === "redeliver" ? `'redeliver on ${o.name}' beside 'log on ${o.name}', which has all that it says: remove 'redeliver on ${o.name}'`
        : `'dead_letter ${b.n} on ${o.name}' beside 'log on ${o.name}': a log counts no deliveries and gives no message up. Remove 'dead_letter ${b.n} on ${o.name}'; for a message that fails each time, send 'Ack' and append it to a log of its own`, o.loc, undefined, { values: { port: o.name, with: b.kind } });
    }
    if (b.kind === "dead_letter" && !broker![o.name].redeliver) err("type.dead_letter_needs_redeliver", `'dead_letter ${b.n} on ${o.name}' without 'redeliver on ${o.name}': a broker counts the deliveries of a message that it delivers again. Add 'redeliver on ${o.name}'`, o.loc, undefined, { values: { port: o.name, n: b.n } });
  }
  /** `log on p` where the component reads (docs/design/0.4-log.md, 2.1, G3 to G6): the model is that of `redeliver on p`, and these are the
   *  rules under which each run with a log is one of it. */
  function readsLog(p: RPort, at: Loc) {
    const d = declOf(p), values = { port: p.name, contract: d.name }, over = (to: string) => to === d.initial || isFinal(p.contract, to);
    if (p.dedup) err("type.log_excludes", `'log on ${p.name}' on a port with 'dedup': the log knows which message of a key had its 'Ack' last, so none comes again after it, and the record of a 'Nack' would refuse the same message for ever. Remove 'dedup' from port '${p.name}'`, at, undefined, { values: { port: p.name, with: "dedup" } });
    if (p.contract.orderNone) err("type.log_excludes", `'log on ${p.name}': contract '${d.name}' has 'order none', and a log hands over the messages of a key in their order. Remove 'order none' from the contract`, at, undefined, { values: { port: p.name, with: "order none" } });
    const gap = d.messages.find((m) => m.name === TRUNCATED);
    if (gap) {
      const bad = (why: string, loc: Loc) => err("type.log_truncated", `with 'log on ${p.name}', '${TRUNCATED}' of contract '${d.name}' is how the log says that messages of a key are missing, ${why}`, loc, undefined, { values });
      if (gap.fields.length) bad("and it knows no more than that: remove its fields", gap.loc);
      if (p.contract.msgDir.get(TRUNCATED) !== "?") bad(`so the log sends it: write it with '?', for example ${d.initial} ? ${TRUNCATED} -> …`, d.transitions.find((t) => t.msg === TRUNCATED)!.loc);
      if (!p.contract.trans.get(d.initial)!.has(`?${TRUNCATED}`)) bad(`and it can be the next thing of any key: add the transition ${d.initial} ? ${TRUNCATED} -> …`, gap.loc);
    }
    // (an instant, a value of a timeline, or a date with a window: what has to be in time when the message is handed over)
    const late = d.messages.flatMap((m) => (p.contract.msgDir.get(m.name) === "?" ? p.contract.messages.get(m.name)!.fields.filter((f) => f.type.k === "time" || ((f.type.k === "date" || f.type.k === "timeline") && f.type.win)).map((f) => ({ message: m.name, field: f.name })) : []))[0];
    if (!late) return;
    const its = `'${late.message}.${late.field}' of contract '${d.name}' has a window`, more = { values: { ...values, ...late } };
    if (!gap) err("type.log_window", `'log on ${p.name}': ${its}, which can be over before the log hands the message over. Something has to come in its place: add the message '${TRUNCATED}', and ${d.initial} ? ${TRUNCATED} -> …`, at, undefined, more);
    const ends = d.transitions.find((t) => over(t.to) && !(t.dir === "!" && t.msg === "Ack" && t.after === undefined));
    if (ends) err("type.log_window", `'log on ${p.name}': ${its}, and '${written(ends)}' ends the component's part of a conversation without an 'Ack'. The log then hands the same message over again, when that window can be over, and the key would stop for ever. Let that part end only with 'Ack': to try again later, keep the message and start a timer`, ends.loc, undefined, more);
  }
  /** `log on p` where the component sends (W1): the log takes each message in the step that sends it, and says nothing. So no state of the contract waits for it,
   *  and a conversation that is back at the start, or at an end, is over in the send itself and takes no place: where each message leads there, 'max' says nothing. */
  function appendsTo(p: RPort, at: Loc) {
    const d = declOf(p), bad = (message: string, why: string, loc: Loc) => err("type.log_append_contract", `'log on ${p.name}', on a port that the component requires: ${why}`, loc, undefined, { values: { port: p.name, contract: d.name, message } });
    const asked = d.requests?.[0]?.msg ?? d.reads?.[0]?.name;
    if (asked !== undefined) bad(asked, `contract '${d.name}' has ${d.requests?.length ? "request clauses" : "reads"}, and a log gives no reply. Remove 'log on ${p.name}', or use a contract with the appended messages alone`, at);
    const more = d.transitions.find((x) => x.dir === "!" || x.after !== undefined);
    if (more) bad(more.msg, `in '${written(more)}' of contract '${d.name}' ${more.after !== undefined ? "a time ends" : "the peer sends"}, and a log only takes what is appended, in the step that sends it. Remove the transition, or 'log on ${p.name}' for a peer that answers`, more.loc);
    const gap = d.messages.find((m) => m.name === TRUNCATED);
    if (gap) bad(TRUNCATED, `'${TRUNCATED}' says that messages are missing, which only the log itself can say: a component does not append it. Use another name in contract '${d.name}'`, gap.loc);
    if (p.contract.orderNone) err("type.log_excludes", `'log on ${p.name}': contract '${d.name}' has 'order none', and a log takes the messages of a step in the order in which it sends them. Remove 'order none' from the contract`, at, undefined, { values: { port: p.name, with: "order none" } });
    if (p.max === undefined && d.transitions.every((x) => x.to === d.initial || isFinal(p.contract, x.to))) p.max = 1;
  }

  // the fields of a message the broker gives up on: those of the one message the component receives on the port
  function deadFields(p: RPort) {
    const ins = [...p.contract.messages.values()].filter((m) => compDir(p, m.name) === "?");
    return ins.length === 1 ? ins[0].fields : [];
  }

  // ---- faults: a 0.x form keeps its 0.x meaning (the last one written counts); each port has at most one budget
  // of each kind
  const list: RFault[] = [];
  const owner = new Map<string, Loc>();
  s.faults.list.forEach((f, x) => {
    // the step function counts a budget down to 0, which one below 0 never meets
    if (typeof f.n === "number" && f.n < 0) err("type.negative_fault_budget", `'${f.kind} ${f.n}': a budget is the most faults of a run, so at least 0${f.kind === "loss" ? " ('loss any' has no limit)" : ""}`, f.loc, undefined, { values: { kind: f.kind, n: f.n } });
    if (!f.on && f.kind !== "reorder" && s.faults.list.slice(x + 1).some((g) => !g.on && g.kind === f.kind)) return;
    let names: string[];
    if (f.on) {
      names = [];
      for (const o of f.on) {
        const p = portByName.get(o.name);
        if (!p) err("type.unknown_port", `'${f.kind} … on ${o.name}': there is no port '${o.name}'`, o.loc, undefined, { values: { port: o.name } });
        if (names.includes(o.name)) err("type.duplicate_fault_port", `port '${o.name}' is named twice in '${f.kind} … on'`, o.loc, undefined, { values: { port: o.name } });
        if (f.kind === "reorder" && p.contract.orderNone) err("type.reorder_on_order_none", `'reorder' on port '${o.name}': its contract '${p.contract.name}' has 'order none', where any order is already possible`, o.loc, undefined, { values: { port: o.name, contract: p.contract.name } });
        if (p.append) err("type.log_excludes", `'${f.kind} … on ${o.name}' beside 'log on ${o.name}': what the component sends there is taken in the step that sends it, so none of it is on its way, to be lost, copied or passed. Remove '${o.name}' from '${f.kind} … on'`, o.loc, undefined, { values: { port: o.name, with: f.kind } });
        names.push(o.name);
      }
    } else {
      names = ports.filter((p) => !p.append && (f.kind === "loss" ? p.provided : f.kind === "reorder" ? !p.contract.orderNone : true)).map((p) => p.name);
    }
    for (const n of names) {
      const k = `${f.kind} ${n}`;
      if (owner.has(k)) err("type.duplicate_fault_budget", `port '${n}' has two '${f.kind}' budgets; give each port at most one`, f.loc, undefined, { values: { port: n } });
      owner.set(k, f.loc);
    }
    list.push({ kind: f.kind, n: f.n, ports: names, ...(f.on ? { named: true } : {}) });
  });

  // ---- time (F5): the lag is required as soon as the service uses time
  const timedProp = s.properties.find((x) => isTimed(x.p));
  const rrPort = ports.find((p) => isRR(p) && p.provided);
  const timeoutPort = ports.find((p) => p.contract.timeouts?.size);
  const timeField = ports.find((p) => [...p.contract.messages.values()].some((m) => m.fields.some((f) => f.type.k === "time")));
  if (!s.time) {
    if (timedProp) err("type.needs_lag", `property '${timedProp.name}' uses time: declare the lag in service '${s.name}', for example time { timer lag 50ms }`, timedProp.loc);
    if (rrPort) err("type.needs_lag", `contract '${rrPort.contract.name}' of port '${rrPort.name}' bounds the time of its replies: declare the lag in service '${s.name}', for example time { timer lag 50ms }`, s.ports.find((x) => x.name === rrPort.name)!.loc);
    if (timeoutPort) err("type.needs_lag", `contract '${timeoutPort.contract.name}' of port '${timeoutPort.name}' has a timeout: declare the lag in service '${s.name}', for example time { timer lag 50ms }`, s.ports.find((x) => x.name === timeoutPort.name)!.loc);
    if (timeField) err("type.needs_lag", `contract '${timeField.contract.name}' of port '${timeField.name}' has a field of type time: declare the lag in service '${s.name}', for example time { timer lag 50ms }`, s.ports.find((x) => x.name === timeField.name)!.loc);
  }

  const service: RService = {
    name: s.name, ports, portByName, externals,
    ...(s.externals.some((e) => e.pure) ? { pure: s.externals.filter((e) => e.pure).map((e) => e.name) } : {}),
    properties: [...s.properties.map((x) => ({ name: x.name, p: x.p, ...(forEachTypes.has(x.name) ? { forEach: forEachTypes.get(x.name)! } : {}) })), ...answered(ports, !!(componentProgram?.decls.find((d) => d.kind === "component") as ComponentDecl | undefined)?.per)],
    goals: s.goals.map((g) => ({ name: g.name, seq: g.seq })),
    faults: { loss: s.faults.loss, dup: s.faults.dup, list },
    ...(s.time ? { time: { lag: s.time.lag } } : {}),
    ...(broker ? { broker } : {}),
    ...(s.durable ? { durable: true as const } : {}),
  };

  // ---- component ----
  const comps = (componentProgram?.decls ?? []).filter((d) => d.kind === "component") as ComponentDecl[];
  // item 4: with the component's types too, once they are read
  const noteZones = () => { if (zones.size) service.tz = { release: tzRelease(), zones: [...zones] }; };
  noteZones();
  if (!componentProgram) return { service, component: null };
  if (comps.length !== 1) err("type.component_count", `the component file must declare exactly one 'component', found ${comps.length}`, { line: 1, col: 1 }, componentFile, { values: { found: comps.length } });
  const c = comps[0];
  const cerr: CtxErr = (code, msg, loc, more) => err(code, msg, loc, componentFile, more);
  if (c.service !== s.name) cerr("type.wrong_service", `the component says 'for ${c.service}', but the service is '${s.name}'`, c.loc, { values: { found: c.service, service: s.name } });

  // `per k: K` (R1 to R5 of docs/design/0.1-language.md, "The per-instance cutoff theorem"; the proof: docs/design/cutoff-proof.md)
  let per: RComponent["per"];
  if (c.per) {
    const t = resolve(c.per.type, c.per.loc, componentFile);
    if (t.k !== "opaque") cerr("type.per_key_not_opaque", `the key of a 'per' component must be an opaque type; ${typeName(t)} is not`, c.per.loc, { values: { type: typeName(t) } });
    if (externals.has(c.per.name)) cerr("type.name_is_external", `'${c.per.name}' is already an external`, c.per.loc, { values: { name: c.per.name } });
    per = { name: c.per.name, type: t };
    for (const p of ports) {
      if (!p.provided) continue;
      const k = p.contract.key;
      if (!k || typeName(k.type) !== typeName(t)) {
        cerr("type.per_port_key", `in a 'per ${c.per.name}: ${typeName(t)}' component every 'provides' port is keyed by ${typeName(t)}, so that each message goes to the instance of its key; ` +
          `port '${p.name}' (contract '${p.contract.name}') ${k ? `is keyed by ${typeName(k.type)}` : p.contract.exchange ? "has a hidden key ('key exchange')" : "declares no 'key'"}`, c.per.loc, { values: { port: p.name } });
      }
    }
  }
  /** a port keyed by the instance key: its one conversation is the instance's */
  const instPort = (p: RPort) => !!per && p.provided;
  for (const p of ports) {
    if (p.contract.key && !instPort(p) && p.max === undefined) {
      err("type.keyed_port_needs_max", `port '${p.name}' is keyed (contract '${p.contract.name}' declares 'key'): write after the contract 'max N', the most conversations open at once` +
        (per ? "" : "; only the provides ports of a 'per' component, keyed by the instance key, go without"), s.ports.find((x) => x.name === p.name)!.loc, "service", { values: { port: p.name } });
    }
  }
  if (per) {
    for (const pr of s.properties) {
      const fe = forEachTypes.get(pr.name);
      if (fe && typeName(fe.type) === typeName(per.type)) {
        err("type.for_each_per_instance", `in a 'per ${per.name}: ${typeName(per.type)}' component, properties are already per instance; 'for each ${fe.name}:' over ${typeName(per.type)} is not needed: remove it`, pr.forEach!.loc, "service", { values: { name: fe.name } });
      }
    }
  }

  /** `map K -> { … } max N` or `set K max N` (F3): keys are opaque, enum or int; fields are scalar */
  const collection = (t: Extract<TypeRef, { k: "map" | "set" }>, loc: Loc): RType => {
    const key = resolve(t.key, loc, componentFile);
    if (key.k !== "opaque" && key.k !== "enum" && key.k !== "int" && key.k !== "ordered") cerr("type.collection_key_type", `the key of a ${t.k} is an opaque, enum, int or ordered type; ${typeName(key)} is not`, loc, { values: { type: typeName(key) } });
    if (t.k === "set") return { k: "set", key, max: t.max };
    const names = new Set<string>();
    const fields: { name: string; type: RType }[] = [];
    const timerFields: string[] = [];
    for (const f of t.fields) {
      if (names.has(f.name)) cerr("type.duplicate_field", `field '${f.name}' repeated in the map`, loc, { values: { field: f.name } });
      // an entry is a JavaScript object, in the checker and in the generated code
      if (f.name === "__proto__") cerr("type.reserved_field_name", `'__proto__' cannot name a field of a map; use another name`, loc);
      names.add(f.name);
      // `ttl: timer`: a timer of each entry, started with `start m[k].ttl …` and handled by `on m[k].ttl { … }`
      if (f.type.k === "named" && f.type.name === "timer" && !types.has("timer")) {
        needLag(`the timer '${f.name}' of a map entry`, loc);
        timerFields.push(f.name);
        continue;
      }
      const ft = resolve(f.type, loc, componentFile);
      if (ft.k === "timeline") cerr("type.map_field_timeline", `the field '${f.name}' of a map entry is a timeline value: not in 0.1 yet; keep it in a variable`, loc, { values: { field: f.name } });
      if (ft.k === "time") {
        if (ft.lo !== undefined) cerr("type.time_window_not_field", `'time[…]' is the type of a message field; a field of a map entry is 'time'`, loc);
        needLag(`the field '${f.name}' of a map entry`, loc);
      }
      fields.push({ name: f.name, type: ft });
    }
    return { k: "map", key, fields, max: t.max, ...(timerFields.length ? { timers: timerFields } : {}) };
  };
  const vars: RVar[] = [];
  const varTypes = new Map<string, RType>();
  const timers: string[] = [];
  const needLag = (what: string, loc: Loc) => {
    if (!s.time) cerr("type.needs_lag", `${what} uses time: declare the lag in service '${s.name}', for example time { timer lag 50ms }`, loc);
  };
  for (const t of c.timers) {
    if (timers.includes(t.name) || c.vars.some((v) => v.name === t.name)) cerr("type.duplicate_name", `'${t.name}' is declared twice`, t.loc, { values: { name: t.name } });
    if (portByName.has(t.name)) cerr("type.timer_is_port", `'${t.name}' is the name of a port; give the timer another name`, t.loc, { values: { name: t.name } });
    if (externals.has(t.name)) cerr("type.name_is_external", `'${t.name}' is already an external`, t.loc, { values: { name: t.name } });
    if (per && t.name === per.name) cerr("type.name_is_instance_key", `'${t.name}' is the instance key; give the timer another name`, t.loc, { values: { name: t.name } });
    needLag(`timer '${t.name}'`, t.loc);
    timers.push(t.name);
  }
  for (const v of c.vars) {
    // a variable is a key of the state's variables; '__proto__' would set their prototype instead of a value
    if (v.name === "__proto__") cerr("type.reserved_name", `'__proto__' cannot name a variable; use another name`, v.loc, { values: { name: v.name } });
    if (varTypes.has(v.name)) cerr("type.duplicate_variable", `variable '${v.name}' declared twice`, v.loc, { values: { variable: v.name } });
    if (per && v.name === per.name) cerr("type.name_is_instance_key", `'${v.name}' is the instance key; give the variable another name`, v.loc, { values: { name: v.name } });
    if (externals.has(v.name)) cerr("type.name_is_external", `'${v.name}' is already an external`, v.loc, { values: { name: v.name } });
    const t = v.type.k === "map" || v.type.k === "set" ? collection(v.type, v.loc) : resolve(v.type, v.loc, componentFile);
    if ((t.k === "map" || t.k === "set") && v.init) cerr("type.collection_initial_value", `a ${t.k} starts empty; remove the initial value of '${v.name}'`, v.loc, { values: { variable: v.name } });
    if (t.k === "time") {
      if (t.lo !== undefined) cerr("type.time_window_not_field", `'time[…]' is the type of a message field; a variable is 'time'`, v.loc);
      needLag(`variable '${v.name}'`, v.loc);
    }
    let init: Value;
    if (v.init) {
      init = constValue(v.init, t, enumLits, cerr);
    } else {
      init = t.k === "int" ? t.lo : t.k === "bool" ? false : t.k === "enum" ? t.values[0] : t.k === "duration" ? t.values[0] : t.k === "map" || t.k === "set" ? [] as unknown as Value : null;
    }
    if (t.k === "int" && typeof init === "number" && (init < t.lo || init > t.hi)) cerr("type.initial_out_of_range", `initial value ${init} outside ${typeName(t)}`, v.loc, { values: { value: init, type: typeName(t) } });
    varTypes.set(v.name, t);
    vars.push({ name: v.name, type: t, init });
  }

  const handlers = new Map<string, Handler>();
  const outcomes: ReadonlySet<string> = new Set(service.properties.flatMap((x) => propEvents(x.p)).filter((e) => e.dir === "is").map((e) => e.port));
  const clock = new Map<string, Extract<RType, { k: "date" }>>();
  const lineUse = new Map<string, Extract<RType, { k: "timeline" }>>();
  const block = (h: Handler, scope: Map<string, RType>, params: Set<string>, fixed: Map<string, string>) =>
    checkBlock(h.body, { scope, params, fixed, inst: instPort, varTypes, enumLits, externals, named: outcomes, portByName, timers, timed: !!s.time, types, clock, lines: lineUse, err: cerr });
  for (const h of c.handlers) {
    if (h.timer && h.field !== undefined) {
      // `on m[k].t { … }` (F3): the timer `t` of the entries of map `m`, `k` the entry's key
      const t = varTypes.get(h.port);
      if (!t || t.k !== "map") cerr("type.timer_handler_not_map", `'on ${h.port}[${h.key}].${h.field}': '${h.port}' is not a map variable`, h.loc, { values: { variable: h.port } });
      if (!(t.timers ?? []).includes(h.field)) cerr("type.no_entry_timer", `'on ${h.port}[${h.key}].${h.field}': the entries of '${h.port}' have no timer '${h.field}'`, h.loc, { values: { map: h.port, timer: h.field } });
      const key = `${h.port}.${h.field}?`;
      if (handlers.has(key)) cerr("type.duplicate_handler", `handler 'on ${h.port}[…].${h.field}' declared twice`, h.loc);
      const scope = new Map<string, RType>(varTypes);
      const fixed = new Map<string, string>();
      if (per) { scope.set(per.name, per.type); fixed.set(per.name, "the instance key"); }
      if (scope.has(h.key!) || enumLits.has(h.key!)) cerr("type.name_hidden", `the key name '${h.key}' hides another name; use another name`, h.loc, { values: { name: h.key } });
      scope.set(h.key!, t.key);
      fixed.set(h.key!, "the entry's key");
      block(h, scope, new Set(), fixed);
      handlers.set(key, h);
      continue;
    }
    if (h.timer) {
      if (!timers.includes(h.port)) cerr(portByName.has(h.port) ? "type.timer_handler_on_port" : "type.unknown_timer", portByName.has(h.port) ? `'on ${h.port} { … }' handles a timer; for a message write 'on ${h.port}?Msg'` : `unknown timer '${h.port}'; declare it with 'timer ${h.port}'`, h.loc, { values: { timer: h.port } });
      const key = `${h.port}?`;
      if (handlers.has(key)) cerr("type.duplicate_handler", `handler 'on ${h.port}' declared twice`, h.loc);
      const scope = new Map<string, RType>(varTypes);
      const fixed = new Map<string, string>();
      if (per) { scope.set(per.name, per.type); fixed.set(per.name, "the instance key"); }
      block(h, scope, new Set(), fixed);
      handlers.set(key, h);
      continue;
    }
    const port = portByName.get(h.port);
    if (!port) cerr("type.unknown_port", `unknown port '${h.port}'`, h.loc, { values: { port: h.port } });
    const msg = port.contract.messages.get(h.msg);
    if (!msg) cerr("type.message_not_in_contract", `message '${h.msg}' does not exist in contract '${port.contract.name}'`, h.loc, { values: { message: h.msg, contract: port.contract.name } });
    if (compDir(port, h.msg) !== "?") cerr("type.handler_on_sent_message", `the component sends '${h.msg}' on port '${h.port}', it does not receive it; a handler is not allowed`, h.loc, { values: { message: h.msg, port: h.port } });
    const key = `${h.port}?${h.msg}`;
    if (handlers.has(key)) cerr("type.duplicate_handler", `handler '${key}' declared twice`, h.loc);
    /** the fields the handler names: not the sender, which `from` names (item 9) */
    const declared = msg.fields.length - (port.from ? 1 : 0);
    // a handler checked before: its sender, added below, is then its last parameter
    if (h.fromAdded) { h.params.pop(); delete h.fromAdded; }
    if (h.params.length !== declared) {
      cerr("type.handler_param_count", `'${h.msg}' has ${declared} field(s) (${msg.fields.slice(0, declared).map((f) => f.name).join(", ") || "none"}); the handler declares ${h.params.length}`, h.loc, { values: { message: h.msg, expected: declared, found: h.params.length } });
    }
    const scope = new Map<string, RType>(varTypes);
    const fixed = new Map<string, string>();
    if (per) { scope.set(per.name, per.type); fixed.set(per.name, "the instance key"); }
    h.params.forEach((pn, i) => {
      if (varTypes.has(pn)) cerr("type.name_hidden", `the parameter '${pn}' hides the variable of the same name; use another name`, h.loc, { values: { name: pn } });
      if (per && pn === per.name) cerr("type.name_hidden", `the parameter '${pn}' hides the instance key; use another name`, h.loc, { values: { name: pn } });
      if (h.params.indexOf(pn) < i) cerr("type.duplicate_param", `the handler '${key}' names two parameters '${pn}'; give each its own name`, h.loc, { values: { name: pn } });
      scope.set(pn, msg.fields[i].type);
    });
    if (h.key !== undefined) {
      const ck = port.contract;
      if (!ck.key) cerr(ck.exchange ? "type.key_hidden" : "type.contract_has_no_key", ck.exchange ? `the key of port '${h.port}' is hidden ('key exchange'); write 'on ${h.port}?${h.msg}'` : `contract '${ck.name}' declares no 'key'; write 'on ${h.port}?${h.msg}'`, h.loc, { values: { port: h.port, contract: ck.name } });
      if (instPort(port)) cerr("type.instance_keyed_port", `port '${h.port}' is keyed by the instance key: write 'on ${h.port}?${h.msg}' and read the key as '${per!.name}'`, h.loc, { values: { port: h.port } });
      if (scope.has(h.key)) cerr("type.name_hidden", `the key name '${h.key}' hides another name; use another name`, h.loc, { values: { name: h.key } });
      scope.set(h.key, ck.key.type);
      fixed.set(h.key, "the conversation's key");
    }
    if (h.from !== undefined) {
      // item 9, SN3: the sender is the message's last value
      if (!port.from) cerr("type.sender_value", `port '${h.port}' declares no senders: write 'from T' after its contract in the service, or remove 'from ${h.from}'`, h.loc, { values: { port: h.port, value: h.from } });
      if (scope.has(h.from) || enumLits.has(h.from)) cerr("type.name_hidden", `the sender's name '${h.from}' hides another name; use another name`, h.loc, { values: { name: h.from } });
      scope.set(h.from, port.from.type);
      h.params.push(h.from);
      h.fromAdded = true;
    }
    const params = new Set(h.params);
    block(h, scope, params, fixed);
    handlers.set(key, h);
  }
  // ---- item 9: the reads the component defines (RD1 to RD3)
  const reads = readDefs(c, ports, { scope: varTypes, params: new Set(), fixed: new Map(), inst: instPort, varTypes, enumLits, externals, named: outcomes, portByName, timers, timed: true, types, clock: new Map(), lines: new Map(), err: cerr }, per);
  for (const t of timers) if (!handlers.has(`${t}?`)) cerr("type.timer_without_handler", `timer '${t}' has no handler: write 'on ${t} { … }'`, c.timers.find((x) => x.name === t)!.loc, { values: { timer: t } });
  for (const v of vars) {
    if (v.type.k !== "map") continue;
    for (const t of v.type.timers ?? []) {
      if (!handlers.has(`${v.name}.${t}?`)) cerr("type.entry_timer_without_handler", `the timer '${t}' of the entries of '${v.name}' has no handler: write 'on ${v.name}[k].${t} { … }'`, c.vars.find((x) => x.name === v.name)!.loc, { values: { map: v.name, timer: t } });
    }
  }
  // F5b: a window of a field the component receives reads now(D)
  for (const p of service.ports) for (const m of p.contract.messages.values()) {
    for (const f of m.fields) if (f.type.k === "date" && f.type.win) { const { win: _w, ...base } = f.type; clock.set(base.name, base); }
  }
  // F5b: the clocks of named types in the order of their declarations, then those of types written in place, in the
  // order the component first uses them; a run is inside every clock's range at once
  const named = [...types.values()].filter((t): t is Extract<RType, { k: "date" }> => t.k === "date" && clock.has(t.name));
  const clocks = [...named, ...[...clock.values()].filter((t) => !named.some((x) => x.name === t.name))];
  if (clocks.length > 1) {
    const from = Math.max(...clocks.map(absStart)), to = Math.min(...clocks.map(absEnd));
    if (from >= to) cerr("type.date_ranges_disjoint", `the ranges of ${clocks.map((t) => typeName(t)).join(" and ")} do not overlap: a run is inside the range of every date it reads now() of`, c.loc);
  }
  // F6b: every timeline the component reads, by its variables, the messages of its ports or now(H)
  const noteLine = (t: RType) => { if (t.k === "timeline" && !lineUse.has(t.name)) lineUse.set(t.name, t); };
  for (const v of vars) noteLine(v.type);
  for (const p of service.ports) for (const m of p.contract.messages.values()) for (const f of m.fields) noteLine(f.type);
  noteZones();
  const lines = [...lineUse.values()].map((t) => ({ name: t.name, R: t.R, N: t.N }));
  for (const p of service.ports) if (p.append) p.most = mostSends({ vars, handlers }, p.name);
  return { service, component: { name: c.name, vars, handlers, enumLits, timers, ...(per ? { per } : {}), ...(clocks.length ? { clocks } : {}), ...(lines.length ? { lines } : {}), ...(reads.size ? { reads } : {}) } };
}

/** item 9: the property each request clause of a provides port states, `p.Req.answered`: every request has one of its
 *  replies within D. On a keyed port it holds for each conversation; in a `per` component the port's one
 *  conversation is the instance's. The names have dots, so no declared property has one of them. */
export const answeredName = (port: string, request: string): string => `${port}.${request}.answered`;
function answered(ports: RPort[], per: boolean): RService["properties"] {
  return ports.filter((p) => p.provided).flatMap((p) => (p.contract.requests ?? []).map((q) => {
    const each = !!p.contract.key && !per;
    const loc = { line: 1, col: 1 };
    const ev = (dir: Dir, msg: string): EventRef => ({ port: p.name, dir, msg, loc, ...(each ? { key: "k" } : {}) });
    return {
      name: answeredName(p.name, q.msg),
      p: { k: "respond" as const, a: [ev("?", q.msg)], b: [...q.replies, q.else].map((m) => ev("!", m)), within: q.within },
      ...(each ? { forEach: { name: "k", type: p.contract.key!.type } } : {}),
    };
  }));
}

/** item 9: the reads a component defines, one for each read its provides ports' contracts declare: each an expression
 *  of the component's variables and the read's parameters alone (RD1), checked against the contract's types. */
function readDefs(c: ComponentDecl, ports: RPort[], base: Ctx, per: RComponent["per"]): Map<string, RReadDef> {
  const err = base.err;
  const want = new Map<string, { r: RRead; port: string }>();
  const shape = (r: RRead) => `(${r.params.map((p) => typeName(p.type)).join(", ")}): ${typeName(r.type)}`;
  for (const p of ports) {
    if (!p.provided) continue;
    for (const r of p.contract.reads ?? []) {
      const was = want.get(r.name);
      if (was && shape(was.r) !== shape(r)) err("type.read_definition", `the contracts of ports '${was.port}' and '${p.name}' both declare the read '${r.name}', with other types (${shape(was.r)} and ${shape(r)}): the component defines it once, so give one of them another name`, c.loc, { values: { read: r.name } });
      if (!was) want.set(r.name, { r, port: p.name });
    }
  }
  const out = new Map<string, RReadDef>();
  for (const d of c.reads ?? []) {
    const w = want.get(d.name)?.r ?? null;
    if (!w) return err("type.read_definition", `no contract of a 'provides' port declares a read '${d.name}'`, d.loc, { values: { read: d.name } });
    if (out.has(d.name)) err("type.read_definition", `the read '${d.name}' is defined twice`, d.loc, { values: { read: d.name } });
    if (d.params.length !== w.params.length) err("type.read_definition", `the read '${d.name}' has ${w.params.length} parameter(s) (${w.params.map((p) => p.name).join(", ") || "none"}); its definition names ${d.params.length}`, d.loc, { values: { read: d.name } });
    const scope = new Map(base.varTypes);
    if (per) scope.set(per.name, per.type);
    d.params.forEach((n, i) => {
      if (scope.has(n) || base.enumLits.has(n)) err("type.name_hidden", `the parameter '${n}' of the read '${d.name}' hides another name; use another name`, d.loc, { values: { name: n } });
      scope.set(n, w.params[i].type);
    });
    const cx: Ctx = { ...base, scope, params: new Set(d.params) };
    const et = exprType(d.e, cx);
    pure(d.e, d.name, cx);
    if (!assignable(w.type, et)) err("type.read_type", `the read '${d.name}' returns ${typeName(w.type)}, got ${etName(et)}`, d.e.loc, { values: { read: d.name, type: typeName(w.type) } });
    annotate(d.e, w.type, cx);
    out.set(d.name, { name: d.name, params: d.params.map((n, i) => ({ name: n, type: w.params[i].type })), type: w.type, e: d.e, line: d.loc.line });
  }
  for (const [n, w] of want) if (!out.has(n)) err("type.read_definition", `the contract of port '${w.port}' declares the read '${n}', and the component does not define it: write read ${n}${w.r.params.length ? `(${w.r.params.map((p) => p.name).join(", ")})` : ""} = …`, c.loc, { values: { read: n } });
  return out;
}
/** RD1: `e`, already typed, reads nothing but variables and parameters. An order of two stored instants, or of two
 *  timeline values, is refused too: in the checker they are clocks, whose order a state does not fix. */
function pure(e: Expr, read: string, cx: Ctx): void {
  const bad = (construct: string, why: string): never => cx.err("type.read_impure", `the read '${read}' uses ${construct}: a read is a function of the component's variables and its parameters alone, so ${why}`, e.loc, { values: { read, construct } });
  switch (e.k) {
    case "int": case "bool": case "none": case "dur": case "id": case "size": return;
    case "datelit": return;
    case "now": return bad("now", "store the instant in a variable");
    case "today": return bad(`now(${e.type})`, "store the date in a variable");
    case "linenow": return bad(`now(${e.type})`, "store the value in a variable");
    case "new": return bad("new", "it makes no new value");
    case "call": return bad(`the external ${e.name}`, "keep the external's answer in a variable");
    case "un": pure(e.e, read, cx); return;
    case "field": pure(e.key, read, cx); return;
    case "in": pure(e.e, read, cx); return;
    case "fn": for (const a of e.args) pure(a, read, cx); return;
    case "agg": {
      const inner: Ctx = { ...cx, scope: new Map([...cx.scope, [e.x, (cx.varTypes.get(e.coll) as Extract<RType, { k: "map" | "set" }>).key]]) };
      pure(e.e, read, inner);
      if (e.where) pure(e.where, read, inner);
      return;
    }
    case "bin": {
      pure(e.l, read, cx); pure(e.r, read, cx);
      if (e.l.k !== "none" && e.r.k !== "none" && ["==", "!=", "<", "<=", ">", ">="].includes(e.op)) {
        const t = exprType(e.l, cx).k;
        if (t === "time" || t === "line") return bad(`a comparison of two ${t === "time" ? "instants" : "timeline values"}`, "compare them in a handler and keep the result in a variable");
      }
    }
  }
}

function buildContract(
  d: ContractDecl,
  resolve: (t: TypeRef, loc: Loc) => RType,
  err: CtxErr,
): RContract {
  const messages = new Map<string, RMessage>();
  for (const m of d.messages) {
    if (messages.has(m.name)) err("type.duplicate_message", `message '${m.name}' declared twice in '${d.name}'`, m.loc, { values: { message: m.name, contract: d.name } });
    const names = new Set<string>();
    for (const f of m.fields) {
      if (names.has(f.name)) err("type.duplicate_field", `field '${f.name}' repeated in '${m.name}'`, m.loc, { values: { field: f.name } });
      names.add(f.name);
    }
    messages.set(m.name, { name: m.name, fields: m.fields.map((f) => ({ name: f.name, type: resolve(f.type, m.loc) })) });
  }
  for (const m of d.messages) {
    for (const f of m.fields) {
      const ft = messages.get(m.name)!.fields.find((x) => x.name === f.name)!.type;
      if (ft.k === "time" && ft.lo === undefined) err("type.instant_field_needs_window", `field '${f.name}' of '${m.name}' is an instant: give its window after arrival, for example time[1min..30d]`, m.loc, { values: { field: f.name, message: m.name } });
      if (ft.k === "timeline" && !ft.win) err("type.timeline_field_needs_window", `field '${f.name}' of '${m.name}' is a value of timeline ${ft.name}: give its window from now(${ft.name}), for example ${ft.name}[0..100]`, m.loc, { values: { field: f.name, message: m.name } });
    }
  }
  const msgDir = new Map<string, Dir>();
  const trans = new Map<string, Map<string, string>>();
  const timeouts = new Map<string, RTimeout[]>();
  for (const t of d.transitions) {
    if (!messages.has(t.msg)) err("type.undeclared_message", `message '${t.msg}' is not declared in '${d.name}'`, t.loc, { values: { message: t.msg, contract: d.name } });
    const prev = msgDir.get(t.msg);
    if (prev && prev !== t.dir) err("type.message_direction_conflict", `message '${t.msg}' appears with '?' and with '!'; each message has a single direction`, t.loc, { values: { message: t.msg } });
    msgDir.set(t.msg, t.dir);
    if (!trans.has(t.from)) trans.set(t.from, new Map());
    const key = t.dir + t.msg;
    if (t.after !== undefined) {
      if (!d.key) err("type.timeout_needs_key", `a timeout needs a keyed contract ('key k: K' or 'key exchange'), so that it closes one conversation; '${d.name}' declares no key`, t.loc, { values: { contract: d.name } });
      if (messages.get(t.msg)!.fields.length) err("type.timeout_message_fields", `'${t.msg}' is the message of a timeout, which the runtime delivers with no values: it cannot have fields`, t.loc, { values: { message: t.msg } });
      const list = timeouts.get(t.from) ?? [];
      if (list.some((x) => x.dm === key)) err("type.duplicate_timeout", `state '${t.from}' has two timeouts for '${t.dir}${t.msg}'`, t.loc, { values: { state: t.from } });
      list.push({ d: t.after, dm: key, to: t.to });
      timeouts.set(t.from, list);
      if (!trans.has(t.to)) trans.set(t.to, new Map());
      continue;
    }
    const m = trans.get(t.from)!;
    if (m.has(key)) err("type.duplicate_transition", `state '${t.from}' has two transitions for '${t.dir}${t.msg}'`, t.loc, { values: { state: t.from } });
    m.set(key, t.to);
    if (!trans.has(t.to)) trans.set(t.to, new Map());
  }
  if (!trans.has(d.initial)) trans.set(d.initial, new Map());
  for (const m of d.messages) {
    if (!msgDir.has(m.name)) err("type.message_unused", `message '${m.name}' does not appear in the protocol of '${d.name}'`, m.loc, { values: { message: m.name, contract: d.name } });
  }
  const idempotent = new Set<string>();
  for (const i of d.idempotent) {
    if (!messages.has(i.name)) err("type.undeclared_message", `'idempotent ${i.name}': the message is not declared in '${d.name}'`, i.loc, { values: { message: i.name, contract: d.name } });
    if (idempotent.has(i.name)) err("type.duplicate_idempotent", `'${i.name}' appears twice in 'idempotent' of '${d.name}'`, i.loc, { values: { message: i.name } });
    if (msgDir.get(i.name) !== "?") {
      err("type.idempotent_on_sent", `'idempotent ${i.name}': only applies to messages the provider receives ('?'); '${i.name}' is sent by the provider`, i.loc, { values: { message: i.name } });
    }
    idempotent.add(i.name);
  }
  for (const [st, list] of timeouts) {
    for (const x of list) {
      if (trans.get(x.to)!.size || timeouts.get(x.to)?.length) {
        err("type.timeout_not_final", `the timeout of state '${st}' must end in a final state, which closes the conversation; '${x.to}' has transitions`, d.transitions.find((t) => t.from === st && t.after !== undefined)!.loc, { values: { state: st, target: x.to } });
      }
    }
  }
  const requests = d.requests ? requestClauses(d, messages, msgDir, trans, timeouts.size > 0, err) : undefined;
  const reads: RRead[] = [];
  for (const r of d.reads ?? []) {
    // RD3: reads and messages share the contract's names
    if (messages.has(r.name)) err("type.read_definition", `the read '${r.name}' has the name of a message of '${d.name}'`, r.loc, { values: { read: r.name } });
    if (reads.some((x) => x.name === r.name)) err("type.read_definition", `the read '${r.name}' is declared twice in '${d.name}'`, r.loc, { values: { read: r.name } });
    /** RD2: a type a message's field may have, except those that take their value when a message arrives */
    const readType = (t: TypeRef, what: string): RType => {
      const no = (name: string, why: string): never => err("type.read_type", `${what} of the read '${r.name}' is ${name}: ${why}`, r.loc, { values: { read: r.name, type: name } });
      if (t.k === "map" || t.k === "set") return no(`a ${t.k}`, "a read returns one value, so that no order of a collection shows; read an entry by its key, or an aggregate");
      if (t.k === "window") return no(`${t.name}[${t.lo}..${t.hi}]`, "a window is checked when a message arrives; use the type without a window");
      const x = resolve(t, r.loc);
      if (x.k === "time" || x.k === "timeline") return no(typeName(x), "an instant or a timeline value has no value of its own outside the component; read a date, a duration, or a condition the component keeps");
      return x;
    };
    const names = new Set<string>();
    const params = r.params.map((p) => {
      if (names.has(p.name)) err("type.duplicate_field", `parameter '${p.name}' repeated in the read '${r.name}'`, r.loc, { values: { field: p.name } });
      names.add(p.name);
      return { name: p.name, type: readType(p.type, `parameter '${p.name}'`) };
    });
    reads.push({ name: r.name, params, type: readType(r.type, "the result") });
  }
  let key: RContract["key"];
  if (d.key && !("exchange" in d.key)) {
    const t = resolve(d.key.type, d.key.loc);
    if (t.k === "date" && t.win) err("type.key_window", `a key is not a message field: its type takes no window`, d.key.loc);
    if (t.k !== "opaque") err("type.key_not_opaque", `the key of contract '${d.name}' must be an opaque type; ${typeName(t)} is not`, d.key.loc, { values: { contract: d.name, type: typeName(t) } });
    if (messages.get(d.key.name)) err("type.key_named_as_message", `the key '${d.key.name}' has the name of a message of '${d.name}'`, d.key.loc, { values: { name: d.key.name } });
    // item 9, RR6: only a request has a record, which tells a copy of an opening from an opening with a used key
    if (d.key.fresh && !requests) err("type.key_fresh", `'key fresh' in contract '${d.name}', which has no request clauses: a late copy of a conversation's first message could not be told from a key used again; give each request a clause ('request Req -> … within … else …'), or write 'key ${d.key.name}'`, d.key.loc, { values: { contract: d.name } });
    key = { name: d.key.name, type: t, ...(d.key.fresh ? { fresh: true } : {}) };
  }
  return {
    name: d.name, messages, msgDir, queue: d.queue, initial: d.initial, trans, idempotent,
    ...(key ? { key } : {}), ...(d.key && "exchange" in d.key ? { exchange: true } : {}),
    ...(d.order?.none ? { orderNone: true } : {}),
    ...(timeouts.size ? { timeouts } : {}),
    ...(requests ? { requests } : {}),
    ...(reads.length ? { reads } : {}),
  };
}

/** The message that a log puts in the place of those of a key that it has no more, or that cannot be taken (docs/design/0.4-log.md, 2.3) */
export const TRUNCATED = "Truncated";
/** A transition as it is written, for an error */
const written = (t: Transition): string => `${t.from} ${t.after !== undefined ? `after ${t.after}ms ` : ""}${t.dir} ${t.msg} -> ${t.to}`;

/** F9'-8 (a) (docs/design/f9-redelivery-proof.md, 1.2): the first transition, in the order written, that takes a message of the client in a state that
 *  a conversation can reach after another one, `first`, with no `Ack` or `Nack` of the component since; or undefined. A timeout ends the conversation, so
 *  none is between the two. */
function secondMessage(d: ContractDecl): (Transition & { first: string }) | undefined {
  /** the states met: `open`, with a message that waits for its answer (the first one found), and the others */
  const open = new Map<string, string>(), other = new Set([d.initial]), todo: [string, string | undefined][] = [[d.initial, undefined]];
  for (const [st, first] of todo) {
    for (const t of d.transitions) {
      if (t.from !== st || t.after !== undefined) continue;
      const next = t.dir === "?" ? t.msg : t.msg === "Ack" || t.msg === "Nack" ? undefined : first;
      if (next === undefined ? other.has(t.to) : open.has(t.to)) continue;
      if (next === undefined) other.add(t.to); else open.set(t.to, next);
      todo.push([t.to, next]);
    }
  }
  const t = d.transitions.find((x) => x.dir === "?" && x.after === undefined && open.has(x.from));
  return t && { ...t, first: open.get(t.from)! };
}

/** item 9, RR1 to RR4 (docs/design/item9-proof.md, 2.1): the clauses pair every request with its replies, and the
 *  protocol alternates: a state either waits for a request (idle) or owes the reply of one (pending). */
function requestClauses(d: ContractDecl, messages: Map<string, RMessage>, msgDir: Map<string, Dir>, trans: Map<string, Map<string, string>>, timeouts: boolean, err: CtxErr): RRequest[] {
  if (timeouts || d.idempotent.length) {
    err("type.rr_timeout_or_idempotent", timeouts ? `contract '${d.name}' has request clauses and a timeout ('after'): the component itself sends the reply after 'else', from a timer; remove the timeout`
      : `contract '${d.name}' has request clauses and 'idempotent': the requests of its 'provides' ports are recorded, and a copy is answered from the record; remove 'idempotent'`,
    timeouts ? d.transitions.find((t) => t.after !== undefined)!.loc : d.idempotent[0].loc, { values: { contract: d.name } });
  }
  const clause = new Map<string, RRequest>();
  const bad = (message: string, rule: string, text: string, loc: Loc): never => err("type.rr_request_clause", text, loc, { values: { message, rule } });
  // RR1, the messages
  for (const q of d.requests!) {
    if (!messages.has(q.msg) || msgDir.get(q.msg) !== "?") bad(q.msg, "request", `'request ${q.msg}': '${q.msg}' is not a message the provider receives ('?') in '${d.name}'`, q.loc);
    if (clause.has(q.msg)) bad(q.msg, "one clause", `'${q.msg}' has two request clauses: each request has one`, q.loc);
    for (const r of [...q.replies, q.else]) if (!messages.has(r.name) || msgDir.get(r.name) !== "!") bad(r.name, "reply", `'${r.name}' is not a message the provider sends ('!') in '${d.name}', so it cannot be a reply to '${q.msg}'`, r.loc);
    q.replies.forEach((r, i) => { if (q.replies.slice(0, i).some((x) => x.name === r.name)) bad(r.name, "reply", `'${r.name}' appears twice among the replies to '${q.msg}'`, r.loc); });
    if (q.replies.some((r) => r.name === q.else.name)) bad(q.else.name, "else", `'${q.else.name}' is both a reply to '${q.msg}' and the reply after 'else': the client could not tell the two apart; give the timeout a message of its own`, q.else.loc);
    clause.set(q.msg, { msg: q.msg, replies: q.replies.map((r) => r.name), else: q.else.name, within: q.within });
  }
  for (const m of d.messages) {
    if (msgDir.get(m.name) === "?" && !clause.has(m.name)) bad(m.name, "one clause", `the request '${m.name}' has no clause: in a contract with request clauses every message the provider receives has one; write request ${m.name} -> … within … else …`, m.loc);
    if (msgDir.get(m.name) === "!" && ![...clause.values()].some((q) => q.else === m.name || q.replies.includes(m.name))) bad(m.name, "reply", `'${m.name}' is the reply of no request clause: what the server sends by itself goes on a port of its own`, m.loc);
  }
  // RR2, the states
  const at = (st: string) => d.transitions.find((t) => t.from === st)?.loc ?? d.loc;
  const outs = (st: string) => [...trans.get(st)!.keys()];
  for (const st of trans.keys()) {
    if (new Set(outs(st).map((k) => k[0])).size > 1) err("type.rr_state_mixed", `state '${st}' both receives and sends: in a contract with request clauses a state waits for a request or owes its reply, not both`, at(st), { values: { state: st } });
  }
  const pending = (st: string) => outs(st).some((k) => k[0] === "!");
  if (pending(d.initial)) err("type.rr_state_mixed", `the initial state '${d.initial}' sends: a contract with request clauses starts by waiting for a request`, at(d.initial), { values: { state: d.initial } });
  // RR3, alternation
  const into = new Map<string, string>();
  for (const t of d.transitions) {
    const alt = (text: string): never => err("type.rr_alternation", text, t.loc, { values: { state: t.to, message: t.msg } });
    if (t.dir === "?") {
      if (!pending(t.to)) alt(`'${t.from} ? ${t.msg} -> ${t.to}': '${t.to}' sends no reply; a request leads to a state that owes its reply`);
      const was = into.get(t.to);
      if (was !== undefined && was !== t.msg) alt(`state '${t.to}' is reached by two requests, '${was}' and '${t.msg}': give each its own state, so that a reply there answers one of them`);
      into.set(t.to, t.msg);
    } else if (pending(t.to)) alt(`'${t.from} ! ${t.msg} -> ${t.to}': '${t.to}' sends another reply; a request has one reply, which leads back to a state that waits for a request`);
  }
  for (const st of trans.keys()) {
    if (pending(st) && !into.has(st)) err("type.rr_alternation", `state '${st}' sends a reply, and no request leads to it: remove it, or write the request that does`, at(st), { values: { state: st, message: outs(st)[0].slice(1) } });
  }
  for (const [st, msg] of into) {
    const q = clause.get(msg)!;
    const alt = (message: string, text: string): never => err("type.rr_alternation", text, at(st), { values: { state: st, message } });
    for (const k of outs(st)) if (k.slice(1) !== q.else && !q.replies.includes(k.slice(1))) alt(k.slice(1), `state '${st}' owes the reply to '${msg}', and '${k.slice(1)}' is not one of its replies`);
    if (!trans.get(st)!.has(`!${q.else}`)) alt(q.else, `state '${st}' owes the reply to '${msg}' and cannot send '${q.else}', the reply after 'else': add '${st} ! ${q.else} -> …'`);
  }
  return [...clause.values()];
}

/** Whether a property uses time: `within`, or the scope `after S for D`. */
export function isTimed(p: Property): boolean {
  return ((p.k === "respond" || p.k === "precedes" || p.k === "at_most") && p.within !== undefined) || ((p.k === "never" || p.k === "at_most") && p.scope?.k === "for");
}

function constValue(e: Expr, t: RType, enumLits: Map<string, RType>, err: CtxErr): Value {
  if (e.k === "int" && t.k === "int") return e.v;
  // 0 - v, not -v: the initial value of -0 is 0, as in every state (a state is shared, never copied through JSON)
  if (e.k === "un" && e.op === "-" && e.e.k === "int" && t.k === "int") return 0 - e.e.v;
  if (e.k === "bool" && t.k === "bool") return e.v;
  if (e.k === "none" && (t.k === "opaque" || t.k === "time" || t.k === "ordered" || t.k === "timeline")) return null;
  if (e.k === "dur" && t.k === "duration" && t.values.includes(e.v)) return e.v;
  if (e.k === "id" && t.k === "enum") {
    const et = enumLits.get(e.name);
    if (et && et.k === "enum" && et.name === t.name) return e.name;
  }
  return err("type.initial_not_constant", `initial value must be a constant of type ${typeName(t)}`, e.loc, { values: { type: typeName(t) } });
}

/** The error helper of the checks that know their file: a type error with its code (item 10). */
type CtxErr = (code: TypeCode | null, msg: string, loc: Loc, more?: Omit<Coded, "code">) => never;

interface Ctx {
  scope: Map<string, RType>;
  params: Set<string>;
  /** names that cannot be assigned besides the parameters: the instance key and the conversation key */
  fixed: Map<string, string>;
  /** whether a port is keyed by the instance key */
  inst: (p: RPort) => boolean;
  varTypes: Map<string, RType>;
  enumLits: Map<string, RType>;
  externals: Map<string, RType[]>;
  /** the externals that a property names (`p(_) is true`) */
  named: ReadonlySet<string>;
  portByName: Map<string, RPort>;
  /** the component's timers */
  timers: string[];
  /** whether the service declares its lag (F5) */
  timed: boolean;
  /** the types by name; the date types with a clock, as the component reads them (F5b) */
  types: Map<string, RType>;
  clock: Map<string, Extract<RType, { k: "date" }>>;
  /** the timelines whose now(H) the component reads (F6b) */
  lines: Map<string, Extract<RType, { k: "timeline" }>>;
  err: CtxErr;
}

/** The date type `t` gets a clock (F5b). */
function useClock(t: Extract<RType, { k: "date" }>, cx: Ctx, _loc: Loc) {
  cx.clock.set(t.name, t);
}

function checkBlock(stmts: Stmt[], cx: Ctx) {
  for (const s of stmts) {
    if (s.k === "assign") {
      if (cx.params.has(s.name)) cx.err("type.assign_parameter", `'${s.name}' is a handler parameter and cannot be assigned`, s.loc, { values: { name: s.name } });
      if (cx.fixed.has(s.name)) cx.err("type.assign_fixed", `'${s.name}' is ${cx.fixed.get(s.name)} and cannot be assigned`, s.loc, { values: { name: s.name } });
      const t = cx.varTypes.get(s.name);
      if (!t) cx.err("type.unknown_variable", `unknown variable '${s.name}'`, s.loc, { values: { variable: s.name } });
      if (t.k === "map") cx.err("type.assign_collection", `'${s.name}' is a map: write '${s.name}[k] = { … }', '${s.name}[k].f = e' or 'remove ${s.name}[k]'`, s.loc, { values: { variable: s.name } });
      if (t.k === "set") cx.err("type.assign_collection", `'${s.name}' is a set: write 'add e to ${s.name}' or 'remove e from ${s.name}'`, s.loc, { values: { variable: s.name } });
      const et = exprType(s.e, cx);
      if (!assignable(t, et)) cx.err("type.cannot_assign", `cannot assign ${etName(et)} to '${s.name}' (${typeName(t)})`, s.loc, { values: { found: etName(et), variable: s.name, type: typeName(t) } });
      if (et.k === "time" && et.off && !et.now) cx.err("type.instant_form", `an instant is built from 'now', 'now + D', 'now - D' or a copy; '${s.name} = t + D' is not allowed (docs/design/0.1-language.md, F5)`, s.e.loc);
      // F6b, T2: a timeline value is now(H), now(H) ± n, a copy or none
      if (et.k === "line" && et.off && !et.now) cx.err("type.timeline_value_form", `a timeline value is built from 'now(${et.name})', 'now(${et.name}) + n', 'now(${et.name}) - n' or a copy; '${s.name} = e + n' is not allowed (docs/design/f6b-proof.md, T2)`, s.e.loc, { values: { timeline: et.name } });
      annotate(s.e, t, cx);
    } else if (s.k === "send") {
      const port = cx.portByName.get(s.port);
      if (!port) cx.err("type.unknown_port", `unknown port '${s.port}'`, s.loc, { values: { port: s.port } });
      const msg = port.contract.messages.get(s.msg);
      if (!msg) cx.err("type.message_not_in_contract", `message '${s.msg}' does not exist in contract '${port.contract.name}'`, s.loc, { values: { message: s.msg, contract: port.contract.name } });
      if (compDir(port, s.msg) !== "!") cx.err("type.send_received_message", `the component receives '${s.msg}' on port '${s.port}', it does not send it`, s.loc, { values: { message: s.msg, port: s.port } });
      if (s.args.length !== msg.fields.length) {
        cx.err("type.send_arg_count", `'${s.msg}' has ${msg.fields.length} field(s) (${msg.fields.map((f) => f.name).join(", ") || "none"}); the send passes ${s.args.length}`, s.loc, { values: { message: s.msg, expected: msg.fields.length, found: s.args.length } });
      }
      const ck = port.contract;
      if (s.key) {
        if (!ck.key) cx.err(ck.exchange ? "type.key_hidden" : "type.contract_has_no_key", ck.exchange ? `the key of port '${s.port}' is hidden ('key exchange'); write 'send ${s.port}!${s.msg}'` : `contract '${ck.name}' declares no 'key'; write 'send ${s.port}!${s.msg}'`, s.loc, { values: { port: s.port, contract: ck.name } });
        if (cx.inst(port)) cx.err("type.instance_keyed_port", `port '${s.port}' is keyed by the instance key: write 'send ${s.port}!${s.msg}'`, s.loc, { values: { port: s.port } });
        const kt = exprType(s.key, cx);
        if (!assignable(ck.key.type, kt)) cx.err("type.key_type", `the key of port '${s.port}' is ${typeName(ck.key.type)}, got ${etName(kt)}`, s.key.loc, { values: { port: s.port, type: typeName(ck.key.type), found: etName(kt) } });
        annotate(s.key, ck.key.type, cx);
      } else if (ck.key && !cx.inst(port)) {
        cx.err("type.send_needs_key", `port '${s.port}' is keyed: write 'send ${s.port}[key]!${s.msg}', with the key of the conversation`, s.loc, { values: { port: s.port } });
      }
      s.args.forEach((a, i) => {
        if (msg.fields[i].type.k === "time") cx.err("type.send_instant", `field '${msg.fields[i].name}' of '${s.msg}' is an instant; the component cannot send one in 0.1`, a.loc, { values: { field: msg.fields[i].name, message: s.msg } });
        const et = exprType(a, cx);
        if (!assignable(msg.fields[i].type, et)) cx.err("type.field_type", `field '${msg.fields[i].name}' of '${s.msg}' is ${typeName(msg.fields[i].type)}, got ${etName(et)}`, a.loc, { values: { field: msg.fields[i].name, message: s.msg, type: typeName(msg.fields[i].type), found: etName(et) } });
        annotate(a, msg.fields[i].type, cx);
      });
    } else if ((s.k === "start" || s.k === "cancel") && s.field !== undefined) {
      // the timer of a map entry (F3)
      const t = mapVar(s.timer, cx, s.loc);
      keyOf(s.key!, t, s.timer, cx);
      if (!(t.timers ?? []).includes(s.field)) cx.err("type.no_entry_timer", `the entries of '${s.timer}' have no timer '${s.field}'${t.fields.some((f) => f.name === s.field) ? ` ('${s.field}' is a field)` : ""}`, s.loc, { values: { map: s.timer, timer: s.field } });
      const what = `${s.timer}[…].${s.field}`;
      if (s.k === "start" && s.after) {
        const et = exprType(s.after, cx);
        if (et.k !== "dur") cx.err("type.timer_after_duration", `'start ${what} after' takes a duration, such as 5s, got ${etName(et)}`, s.after.loc, { values: { found: etName(et) } });
      }
      if (s.k === "start" && s.at) {
        const et = exprType(s.at, cx);
        if (et.k === "date") cx.err("type.entry_timer_at_date", `'start ${what} at' a date: the timers of map entries take instants in 0.1; a component timer takes a date`, s.at.loc);
        if (et.k !== "time") cx.err("type.timer_at_type", `'start ${what} at' takes an instant, got ${etName(et)}`, s.at.loc, { values: { found: etName(et) } });
        if (et.off && !et.now) cx.err("type.timer_at_form", `'start ${what} at' takes 'now', 'now + D', 'now - D' or a stored instant, without a duration added to it`, s.at.loc);
      }
    } else if (s.k === "start" || s.k === "cancel") {
      if (!cx.timers.includes(s.timer)) cx.err("type.unknown_timer", `unknown timer '${s.timer}'; declare it with 'timer ${s.timer}'`, s.loc, { values: { timer: s.timer } });
      if (s.k === "start" && s.after) {
        const et = exprType(s.after, cx);
        if (et.k !== "dur") cx.err("type.timer_after_duration", `'start ${s.timer} after' takes a duration, such as 5s, got ${etName(et)}`, s.after.loc, { values: { found: etName(et) } });
      }
      if (s.k === "start" && s.at) {
        const et = exprType(s.at, cx);
        if (et.k === "date") {
          // F5b: at the first instant of the unit, within the lag
          useClock(et.t, cx, s.at.loc);
          s.date = et.t;
          continue;
        }
        if (et.k === "datelit") cx.err("type.timer_at_date_literal", `'start ${s.timer} at' a date literal: the literal takes the type of a date it meets; store it in a date variable first`, s.at.loc);
        if (et.k !== "time") cx.err("type.timer_at_type", `'start ${s.timer} at' takes an instant or a date, got ${etName(et)}`, s.at.loc, { values: { found: etName(et) } });
        if (et.off && !et.now) cx.err("type.timer_at_form", `'start ${s.timer} at' takes 'now', 'now + D', 'now - D' or a stored instant, without a duration added to it`, s.at.loc);
      }
    } else if (s.k === "put" || s.k === "setField") {
      const t = mapVar(s.map, cx, s.loc);
      keyOf(s.key, t, s.map, cx);
      if (s.k === "setField") {
        const f = fieldOf(t, s.field, s.map, cx, s.loc);
        const et = exprType(s.e, cx);
        if (!assignable(f.type, et)) cx.err("type.cannot_assign_field", `cannot assign ${etName(et)} to '${s.map}[…].${s.field}' (${typeName(f.type)})`, s.e.loc, { values: { found: etName(et), map: s.map, field: s.field, type: typeName(f.type) } });
        if (et.k === "time" && et.off && !et.now) cx.err("type.instant_form", `an instant is built from 'now', 'now + D', 'now - D' or a copy; '${s.map}[…].${s.field} = t + D' is not allowed (docs/design/0.1-language.md, F5)`, s.e.loc);
        annotate(s.e, f.type, cx);
      } else {
        const seen = new Set<string>();
        for (const x of s.fields) {
          const f = fieldOf(t, x.name, s.map, cx, x.e.loc);
          if (seen.has(x.name)) cx.err("type.field_given_twice", `field '${x.name}' given twice`, x.e.loc, { values: { field: x.name } });
          seen.add(x.name);
          const et = exprType(x.e, cx);
          if (!assignable(f.type, et)) cx.err("type.entry_field_type", `field '${x.name}' of '${s.map}' is ${typeName(f.type)}, got ${etName(et)}`, x.e.loc, { values: { field: x.name, map: s.map, type: typeName(f.type), found: etName(et) } });
          if (et.k === "time" && et.off && !et.now) cx.err("type.instant_form", `an instant is built from 'now', 'now + D', 'now - D' or a copy; '${x.name}: t + D' is not allowed (docs/design/0.1-language.md, F5)`, x.e.loc);
          annotate(x.e, f.type, cx);
        }
        const missing = t.fields.filter((f) => !seen.has(f.name)).map((f) => f.name);
        if (missing.length) cx.err("type.entry_missing_fields", `an entry of '${s.map}' needs every field: ${missing.join(", ")} missing`, s.loc, { values: { map: s.map } });
        // the entry's fields in declaration order, as the interpreter and the generator evaluate them
        s.fields.sort((a, b) => t.fields.findIndex((f) => f.name === a.name) - t.fields.findIndex((f) => f.name === b.name));
      }
    } else if (s.k === "remove") {
      const t = collVar(s.coll, cx, s.loc);
      keyOf(s.key, t, s.coll, cx);
    } else if (s.k === "add") {
      const t = collVar(s.set, cx, s.loc);
      if (t.k !== "set") cx.err("type.add_to_map", `'${s.set}' is a map: write '${s.set}[k] = { … }'`, s.loc, { values: { map: s.set } });
      keyOf(s.e, t, s.set, cx);
    } else if (s.k === "for") {
      const t = collVar(s.coll, cx, s.loc);
      if (cx.scope.has(s.x) || cx.enumLits.has(s.x)) cx.err("type.name_hidden", `the loop variable '${s.x}' hides another name; use another name`, s.loc, { values: { name: s.x } });
      const scope = new Map(cx.scope);
      scope.set(s.x, t.key);
      const fixed = new Map(cx.fixed);
      fixed.set(s.x, "the loop variable");
      checkBlock(s.body, { ...cx, scope, fixed });
      s.commutes = commutes(s.body, s.coll, s.x, cx);
    } else {
      const ct = exprType(s.cond, cx);
      if (ct.k !== "bool") cx.err("type.condition_not_bool", `the 'if' condition must be bool, it is ${etName(ct)}`, s.cond.loc, { values: { found: etName(ct) } });
      checkBlock(s.then, cx);
      checkBlock(s.else, cx);
    }
  }
}

/** A collection variable (F3): a map or a set, written in a handler. */
function collVar(name: string, cx: Ctx, loc: Loc): Extract<RType, { k: "map" | "set" }> {
  const t = cx.scope.get(name);
  if (!t) cx.err("type.unknown_variable", `unknown variable '${name}'`, loc, { values: { variable: name } });
  if (t.k !== "map" && t.k !== "set") cx.err("type.not_a_collection", `'${name}' is not a map or a set`, loc, { values: { variable: name } });
  if (cx.varTypes.get(name) !== t) cx.err(null, `'${name}' is not a variable of the component`, loc);
  return t;
}
function mapVar(name: string, cx: Ctx, loc: Loc): Extract<RType, { k: "map" }> {
  const t = collVar(name, cx, loc);
  if (t.k !== "map") cx.err("type.set_not_map", `'${name}' is a set: write 'add e to ${name}', 'remove e from ${name}' or 'e in ${name}'`, loc, { values: { variable: name } });
  return t;
}
function fieldOf(t: Extract<RType, { k: "map" }>, field: string, map: string, cx: Ctx, loc: Loc) {
  if ((t.timers ?? []).includes(field)) cx.err("type.entry_timer_as_value", `'${field}' is a timer of the entries of '${map}', not a value: write 'start ${map}[k].${field} after D', 'cancel ${map}[k].${field}' or 'on ${map}[k].${field} { … }'`, loc, { values: { map, field } });
  const f = t.fields.find((x) => x.name === field);
  if (!f) cx.err("type.no_entry_field", `the entries of '${map}' have no field '${field}' (${t.fields.map((x) => x.name).join(", ")})`, loc, { values: { map, field } });
  return f;
}
/** A key of map `name`, or an element of set `name`. */
function keyOf(e: Expr, t: Extract<RType, { k: "map" | "set" }>, name: string, cx: Ctx) {
  const et = exprType(e, cx);
  if (et.k === "new") cx.err("type.new_as_key", `'new' is a value never seen before, so it is never in '${name}': assign it to a variable first`, e.loc, { values: { variable: name } });
  if (!assignable(t.key, et) || et.k === "none") cx.err("type.collection_key_mismatch", `the ${t.k === "map" ? "keys" : "elements"} of '${name}' are ${typeName(t.key)}, got ${etName(et)}`, e.loc, { values: { variable: name, type: typeName(t.key), found: etName(et) } });
}

/** Whether the body of `for x in coll` gives the same result in every order of the entries (F3), decided on the
 *  syntax: it writes only fields of `coll[x]`, reads `coll` only as `coll[x].f`, sends nothing, calls no external,
 *  makes no fresh value, starts no timer, and reads no other variable it writes (it writes none). */
function commutes(body: Stmt[], coll: string, x: string, cx: Ctx): boolean {
  const own = (k: Expr) => k.k === "id" && k.name === x;
  const expr = (e: Expr): boolean => {
    switch (e.k) {
      case "int": case "bool": case "none": case "dur": case "now": case "datelit": case "today": case "linenow": return true;
      case "id": return e.name !== coll;
      case "new": case "call": return false;
      case "un": return expr(e.e);
      case "bin": return expr(e.l) && expr(e.r);
      case "field": return e.map === coll ? own(e.key) : expr(e.key);
      case "in": case "size": return e.coll !== coll && (e.k === "size" || expr(e.e));
      case "agg": return e.coll !== coll && expr(e.e) && (!e.where || expr(e.where));
      case "fn": return e.args.every(expr);
    }
  };
  const stmt = (s: Stmt): boolean => {
    switch (s.k) {
      case "setField": return s.map === coll && own(s.key) && expr(s.e);
      case "if": return expr(s.cond) && s.then.every(stmt) && s.else.every(stmt);
      default: return false;
    }
  };
  void cx;
  return body.every(stmt);
}

/** Whether the order of the entries can be seen in an aggregate with `e` (already typechecked) in its body: `e` calls an
 *  external that a property names (its calls are events that the property reads), or makes a fresh value. With neither, one
 *  order stands for all (docs/spec.md, "Why the order can be forgotten"); else the search explores every order, as that
 *  of a `for` whose body does not commute. */
function asks(e: Expr, cx: Ctx): boolean {
  switch (e.k) {
    case "new": return true;
    case "call": return cx.named.has(e.name) || e.args.some((x) => asks(x, cx));
    case "un": case "in": return asks(e.e, cx);
    case "bin": return asks(e.l, cx) || asks(e.r, cx);
    case "field": return asks(e.key, cx);
    case "agg": return asks(e.e, cx) || (!!e.where && asks(e.where, cx));
    case "fn": return e.args.some((x) => asks(x, cx));
    case "int": case "bool": case "none": case "dur": case "now": case "datelit": case "today": case "linenow": case "id": case "size": return false;
  }
}

function exprType(e: Expr, cx: Ctx): ET {
  switch (e.k) {
    case "linenow": return { k: "line", name: e.type, now: true };
    case "int": return { k: "int" };
    case "bool": return { k: "bool" };
    case "none": return { k: "none" };
    case "dur": return { k: "dur", lit: e.v };
    case "now": return { k: "time", now: true };
    case "today": {
      // a node rewritten by an earlier check of the same program
      const t = cx.types.get(e.type) as Extract<RType, { k: "date" }>;
      useClock(t, cx, e.loc);
      return { k: "date", t };
    }
    case "id": {
      const t = cx.scope.get(e.name);
      if (t && (t.k === "map" || t.k === "set")) cx.err("type.collection_as_value", `'${e.name}' is a ${t.k}: read it with ${t.k === "map" ? `'${e.name}[k].f', ` : ""}'k in ${e.name}', 'size(${e.name})' or an aggregate`, e.loc, { values: { variable: e.name } });
      if (t) return toET(t);
      const lit = cx.enumLits.get(e.name);
      if (lit) return toET(lit);
      if (e.name === "now") {
        // contextual: `now` is the step's instant unless a variable, a parameter or an enum value has that name
        if (!cx.timed) cx.err("type.needs_lag", `'now' uses time: declare the lag in the service, for example time { timer lag 50ms }`, e.loc);
        const n = e as unknown as { k: string; name?: string };
        n.k = "now";
        delete n.name;
        return { k: "time", now: true };
      }
      if (e.name === "new") {
        // contextual: `new` is a fresh value unless a variable, a parameter or an enum value has that name
        const n = e as unknown as { k: string; name?: string };
        n.k = "new";
        delete n.name;
        return { k: "new" };
      }
      if (cx.externals.has(e.name)) cx.err("type.external_not_called", `'${e.name}' is an external; call it with parentheses`, e.loc, { values: { external: e.name } });
      return cx.err("type.unknown_name", `unknown name '${e.name}'`, e.loc, { values: { name: e.name } });
    }
    case "field": {
      const t = mapVar(e.map, cx, e.loc);
      keyOf(e.key, t, e.map, cx);
      return toET(fieldOf(t, e.field, e.map, cx, e.loc).type);
    }
    case "in": {
      const t = collVar(e.coll, cx, e.loc);
      keyOf(e.e, t, e.coll, cx);
      return { k: "bool" };
    }
    case "size": collVar(e.coll, cx, e.loc); return { k: "int" };
    case "agg": {
      const t = collVar(e.coll, cx, e.loc);
      if (cx.scope.has(e.x) || cx.enumLits.has(e.x)) cx.err("type.name_hidden", `'${e.x}' hides another name; use another name`, e.loc, { values: { name: e.x } });
      const scope = new Map(cx.scope);
      scope.set(e.x, t.key);
      const inner = { ...cx, scope };
      const et = exprType(e.e, inner);
      e.commutes = !asks(e.e, inner);
      if (e.op === "sum") {
        if (et.k !== "int") cx.err("type.sum_needs_integers", `'sum' adds integers; the expression is ${etName(et)}`, e.e.loc, { values: { found: etName(et) } });
        if (e.where) {
          const wt = exprType(e.where, inner);
          e.commutes &&= !asks(e.where, inner);
          if (wt.k !== "bool") cx.err("type.condition_not_bool", `'where' takes a condition, it is ${etName(wt)}`, e.where.loc, { values: { found: etName(wt) } });
        }
        return { k: "int" };
      }
      if (et.k !== "bool") cx.err("type.condition_not_bool", `'${e.op}' takes a condition, it is ${etName(et)}`, e.e.loc, { values: { found: etName(et) } });
      return e.op === "count" ? { k: "int" } : { k: "bool" };
    }
    case "fn": return e.name === "weekday" || !e.spec ? { k: "int" } : { k: "date", t: e.spec as Extract<RType, { k: "date" }> };
    case "datelit": return { k: "datelit", v: e.v, text: e.text };
    case "call": {
      if (e.name === "now" && !cx.externals.has("now")) {
        // F5b: now(D), the unit of D that holds the step's instant
        const a = e.args[0];
        const t = e.args.length === 1 && a.k === "id" ? cx.types.get(a.name) : undefined;
        if (t?.k === "timeline") {
          // F6b: now(H), the counter of timeline H at the step
          cx.lines.set(t.name, t);
          const n = e as unknown as { k: string; name?: string; args?: Expr[]; type?: string };
          n.k = "linenow";
          n.type = t.name;
          delete n.name;
          delete n.args;
          return { k: "line", name: t.name, now: true };
        }
        if (!t || t.k !== "date") cx.err("type.now_argument", `'now' takes a date type: now(Day), with Day = date 1d in … ; 'now' alone is the step's instant`, e.loc);
        useClock(t, cx, e.loc);
        const n = e as unknown as { k: string; name?: string; args?: Expr[]; spec?: DateSpec; type?: string };
        n.k = "today";
        n.type = t.name;
        delete n.name;
        delete n.args;
        return { k: "date", t };
      }
      if (["add_months", "month_start", "day_start", "weekday"].includes(e.name) && !cx.externals.has(e.name)) {
        // F5b: the calendar functions; the parser writes a call
        const n = e as unknown as { k: string; name: string; args: Expr[]; spec?: DateSpec };
        const want = e.name === "add_months" ? 2 : 1;
        if (e.args.length !== want) cx.err("type.calendar_argument_count", `'${e.name}' takes ${want === 2 ? "a date and a number of months: add_months(d, n)" : `one date: ${e.name}(d)`}`, e.loc, { values: { function: e.name } });
        const dt = exprType(e.args[0], cx);
        if (dt.k !== "date") cx.err("type.calendar_needs_date", `'${e.name}' takes a date${dt.k === "datelit" ? " of a type: store the literal in a date variable first" : `, got ${etName(dt)}`}`, e.args[0].loc, { values: { function: e.name } });
        if (86_400_000 % dt.t.g !== 0) cx.err("type.calendar_unit", `'${e.name}' needs a unit that divides a day; ${typeName(dt.t)} has units of ${dur(dt.t.g)}`, e.loc, { values: { function: e.name, type: typeName(dt.t) } });
        if (want === 2) {
          const mt = exprType(e.args[1], cx);
          if (mt.k !== "int") cx.err("type.add_months_needs_integer", `the second argument of 'add_months' is a number of months, got ${etName(mt)}`, e.args[1].loc, { values: { found: etName(mt) } });
        }
        n.k = "fn";
        n.spec = dt.t;
        return e.name === "weekday" ? { k: "int" } : { k: "date", t: dt.t };
      }
      if (["min", "max", "abs", "round_div"].includes(e.name) && !cx.externals.has(e.name)) {
        // F4: the parser writes a call
        const n = e as unknown as { k: string; name: string; args: Expr[]; mode?: RoundMode };
        const want = e.name === "abs" ? 1 : e.name === "round_div" ? 3 : 2;
        if (e.args.length !== want) cx.err("type.arith_argument_count", `'${e.name}' takes ${want} argument${want > 1 ? "s" : ""}${e.name === "round_div" ? ": round_div(a, b, mode), the mode one of " + ROUND_MODES.join(", ") : ""}`, e.loc, { values: { function: e.name, expected: want } });
        if (e.name === "round_div") {
          const m = e.args[2];
          if (m.k !== "id" || !(ROUND_MODES as readonly string[]).includes(m.name)) cx.err("type.round_div_mode", `the third argument of 'round_div' is its rounding: one of ${ROUND_MODES.join(", ")}`, m.loc);
          n.mode = (m as { name: RoundMode }).name;
          n.args = e.args.slice(0, 2);
        }
        for (const a of n.args) {
          const at = exprType(a, cx);
          if (at.k !== "int") cx.err("type.arith_needs_integers", `'${e.name}' takes integers, got ${etName(at)}`, a.loc, { values: { function: e.name, found: etName(at) } });
        }
        n.k = "fn";
        return { k: "int" };
      }
      if (e.name === "size" && !cx.externals.has(e.name) && e.args.length === 1 && e.args[0].k === "id" && cx.varTypes.get(e.args[0].name)?.k.match(/^(map|set)$/)) {
        // `size(c)` of a collection: the parser writes a call
        const n = e as unknown as { k: string; coll?: string; name?: string; args?: Expr[] };
        n.k = "size";
        n.coll = (e.args[0] as { name: string }).name;
        delete n.name;
        delete n.args;
        return { k: "int" };
      }
      const ps = cx.externals.get(e.name);
      if (!ps) cx.err("type.unknown_external", `unknown external '${e.name}' (only externals declared in the service can be called)`, e.loc, { values: { external: e.name } });
      if (ps.length !== e.args.length) cx.err("type.external_argument_count", `'${e.name}' expects ${ps.length} argument(s), got ${e.args.length}`, e.loc, { values: { external: e.name, expected: ps.length, found: e.args.length } });
      e.args.forEach((a, i) => {
        const at = exprType(a, cx);
        if (!assignable(ps[i], at)) cx.err("type.external_argument_type", `argument ${i + 1} of '${e.name}' should be ${typeName(ps[i])}, it is ${etName(at)}`, a.loc, { values: { external: e.name, index: i + 1, type: typeName(ps[i]), found: etName(at) } });
        annotate(a, ps[i], cx);
      });
      return { k: "bool" };
    }
    case "new": return { k: "new" };
    case "un": {
      const t = exprType(e.e, cx);
      if (e.op === "not" && t.k !== "bool") cx.err("type.not_needs_bool", `'not' needs bool, got ${etName(t)}`, e.loc, { values: { found: etName(t) } });
      if (e.op === "-" && t.k !== "int") cx.err("type.negate_needs_integer", `'-' needs an integer, got ${etName(t)}`, e.loc, { values: { found: etName(t) } });
      return t;
    }
    case "bin": {
      const l = exprType(e.l, cx), r = exprType(e.r, cx);
      if (e.op === "and" || e.op === "or") {
        if (l.k !== "bool" || r.k !== "bool") cx.err("type.needs_bool", `'${e.op}' needs bool on both sides`, e.loc, { values: { op: e.op } });
        return { k: "bool" };
      }
      if (l.k === "date" || r.k === "date" || l.k === "datelit" || r.k === "datelit") return dateOp(e, l, r, cx);
      if (e.op === "*" || e.op === "/" || e.op === "%") {
        if (l.k === "time" || r.k === "time" || l.k === "dur" || r.k === "dur") cx.err("type.time_arithmetic", `instants and durations take no '${e.op}': a duration is a constant, and an instant takes only a constant offset`, e.loc, { values: { op: e.op } });
        if (l.k !== "int" || r.k !== "int") cx.err("type.needs_integers", `'${e.op}' needs integers on both sides`, e.loc, { values: { op: e.op } });
        return { k: "int" };
      }
      if (e.op === "+" || e.op === "-") {
        if (l.k === "line" || r.k === "line") {
          // F6b: a timeline value plus or minus an offset: an integer literal, or an int variable, parameter or field
          if (l.k !== "line" || r.k !== "int") cx.err("type.timeline_offset", `'${e.op}' on a timeline value takes it on the left and an integer offset on the right, such as now(H) + 6; two timeline values cannot be ${e.op === "-" ? "subtracted" : "added"} (compare them instead: a - b >= d is written a >= b + d)`, e.loc, { values: { op: e.op } });
          if (l.off) cx.err("type.timeline_one_offset", `add one offset to a timeline value: 'now(H) + 6', not 'now(H) + 6 + 1'`, e.loc);
          // the offset itself, not negated: `now(H) + -3` is written `now(H) - 3` (F3 of po17-o7.md)
          const o = e.r;
          if (o.k === "un" && o.op === "-") cx.err("type.timeline_offset_form", `the offset of a timeline value is not negated: write ${e.op === "+" ? "'now(H) - 3' for 'now(H) + -3'" : "'now(H) + 3' for 'now(H) - -3'"}`, e.r.loc);
          if (o.k !== "int" && o.k !== "id" && o.k !== "field") cx.err("type.timeline_offset_form", `the offset of a timeline value is an integer literal or an int variable, parameter or field, whose values the checker lists`, e.r.loc);
          return { k: "line", name: l.name, now: l.now, off: true };
        }
        if (l.k === "time") {
          if (r.k !== "dur") cx.err("type.instant_offset", `'${e.op}' after an instant takes a duration, such as 5s; two instants cannot be ${e.op === "-" ? "subtracted" : "added"}`, e.loc, { values: { op: e.op } });
          if (l.off) cx.err("type.instant_one_offset", `add one duration to an instant: 'now + 5s', not 'now + 5s + 1s'`, e.loc);
          return { k: "time", now: l.now, off: true };
        }
        if (l.k === "dur" || r.k === "dur" || r.k === "time") cx.err("type.duration_needs_instant", `a duration is added to an instant: write 'now + D' or 't + D' in a comparison`, e.loc);
        if (l.k !== "int" || r.k !== "int") cx.err("type.needs_integers", `'${e.op}' needs integers on both sides`, e.loc, { values: { op: e.op } });
        return { k: "int" };
      }
      if (l.k === "line" || r.k === "line") {
        // F6b: two values of one timeline, each possibly with an offset; a stored value compared with none
        if ((e.op === "==" || e.op === "!=") && (l.k === "none" || r.k === "none")) {
          const t = l.k === "line" ? l : r as { k: "line"; name: string; now?: boolean; off?: boolean };
          if (t.now || t.off) cx.err("type.none_stored_only", `only a stored timeline value can be none; compare the value itself with none`, e.loc);
          return { k: "bool" };
        }
        if (l.k !== "line" || r.k !== "line" || l.name !== r.name) cx.err("type.cannot_compare", `cannot compare ${etName(l)} with ${etName(r)}`, e.loc, { values: { left: etName(l), right: etName(r) } });
        e.line = l.name;
        return { k: "bool" };
      }
      if (l.k === "time" || r.k === "time") {
        if ((e.op === "==" || e.op === "!=") && (l.k === "none" || r.k === "none")) {
          const t = l.k === "time" ? l : r as { k: "time"; now?: boolean; off?: boolean };
          if (t.now || t.off) cx.err("type.none_stored_only", `only a stored instant can be none; compare the instant itself with none`, e.loc);
          return { k: "bool" };
        }
        if (l.k !== "time" || r.k !== "time") cx.err("type.cannot_compare", `cannot compare ${etName(l)} with ${etName(r)}`, e.loc, { values: { left: etName(l), right: etName(r) } });
        return { k: "bool" };
      }
      if (l.k === "dur" || r.k === "dur") {
        if (e.op !== "==" && e.op !== "!=") cx.err("type.duration_equality_only", `durations are compared with == and != only`, e.loc);
        const ok = l.k === "dur" && r.k === "dur" && (l.name === undefined || r.name === undefined || l.name === r.name);
        if (!ok) cx.err("type.cannot_compare", `cannot compare ${etName(l)} with ${etName(r)}`, e.loc, { values: { left: etName(l), right: etName(r) } });
        return { k: "bool" };
      }
      if (e.op === "==" || e.op === "!=") {
        if (l.k === "new" || r.k === "new") cx.err("type.new_compared", `'new' is a value never seen before, so '${e.op}' with it is always ${e.op === "==" ? "false" : "true"}: assign it to a variable first`, e.loc, { values: { op: e.op } });
        const same =
          l.k === r.k && (l.k !== "enum" && l.k !== "opaque" && l.k !== "ordered" ? true : (l as { name: string }).name === (r as { name: string }).name);
        const noneCmp = (l.k === "none" && (r.k === "opaque" || r.k === "ordered")) || (r.k === "none" && (l.k === "opaque" || l.k === "ordered"));
        if (!same && !noneCmp) cx.err("type.cannot_compare", `cannot compare ${etName(l)} with ${etName(r)}`, e.loc, { values: { left: etName(l), right: etName(r) } });
        return { k: "bool" };
      }
      // F6: two values of one ordered type, in its order
      if (l.k === "ordered" || r.k === "ordered") {
        if (l.k !== "ordered" || r.k !== "ordered" || l.name !== r.name) cx.err("type.cannot_compare", `cannot compare ${etName(l)} with ${etName(r)}${l.k === "none" || r.k === "none" ? `: an ordered value is compared with none by == and != only` : ""}`, e.loc, { values: { left: etName(l), right: etName(r) } });
        e.ord = true;
        return { k: "bool" };
      }
      if (l.k !== "int" || r.k !== "int") cx.err("type.needs_integers", `'${e.op}' needs integers on both sides`, e.loc, { values: { op: e.op } });
      return { k: "bool" };
    }
  }
}
