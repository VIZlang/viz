// The binding of components to the logs of a folder (docs/design/0.4-log.md: 2.6, 3.4, 4.1 and 4.4): what is asked of the programs, of the
// logs and of the groups on record before anything is served, and what has to be changed in the folder for it. `bind` is a function of what
// the host asks for and of what the folder has. It changes nothing: it answers with the frames to commit, in their order, and with what each
// component then reads and appends; or it throws a RuntimeError with a code, and the folder is as it was.
//
// What the checks are for. A component was proved for every content of its logs that its contracts allow. So a record that it could not take, or
// an append that its log could not take, would stop a key for ever, and the proof would say nothing of it. Each is found here:
//   types    what a log takes is on record with it. A port that reads takes each message of it, with each of its values; a port that
//            appends sends none that is not of it (2.6)
//   sizes    a text (an opaque or an ordered value) is the one part of a message whose length no type limits. Two opaque types do not mix in a component, so
//            the longest text of a type that it can be given by its logs is the longest that it can append of this type (OL-18). And each step has room in
//            an empty log (3.4)
//   gaps     a log that removes what a group has not done is for a port with `Truncated` alone (G5)
//   circles  no component waits for room, or for an answer, that can only come once it goes on (Lemma 5)
//   groups   a group goes on where its instances were, and nowhere else (4.4)
import { RuntimeErr as RuntimeError } from "../../check/impl.js";
import type { RuntimeCode } from "../../codes/index.js";
import { format, parseUnit, type DateSpec } from "../../lang/dates.js";
import { ordOf, ordOut } from "../../lang/ordered.js";
import { compDir, isFinal, typeName, type RPort, type RService, type RType } from "../../lang/typecheck.js";
import { plain } from "../store/plain.js";
import { canonical, MAX_INSTANCE_BYTES, newNonce, recordsOf, sha256, sizeOf, type Change, type Closing, type Entry, type GroupRecord, type Id, type Json, type Key, type Limits, type Log } from "../store/index.js";
import { refusalOf, type WireType } from "../wire.js";
import { done, due, limits as newLimits, make, register, remove } from "./rules.js";

// ---------------------------------------------------------------- what a host asks for, and what it gets

export type Place = GroupRecord["began"]["place"];
/** A log as the host writes it. None of `age` and `room`: it has no limit */
export interface LogOptions {
  /** in ms: how long a record is kept */
  age?: number;
  /** the bytes of all records together, and what happens when there is no room: the append waits for it (`refuse`), or the first records leave (`oldest`) */
  room?: { bytes: number; policy: "refuse" | "oldest" };
  /** the longest text of a message, in bytes as JSON has it (default: what the log has on record, and of a new one `TEXT`) */
  largest?: number;
  /** the messages that a new log takes, by name (default: those that are appended by a component; where none appends, those that each of its readers takes) */
  takes?: readonly string[];
  /** other limits may take away this many messages at once that are not done, and no more */
  loses?: number;
  /** ms: the host is told of a group whose first message that is not done is older */
  lag?: number;
}
/** A port with `log`: the name of its log. And for one that reads: where its group begins when it is not on record yet; `retryDelay`, in ms, how long a message waits that did not get its `Ack`, before it is handed over again (a
 *  `Nack`, a step that was refused, or no place for it at the port; default `RETRY`); `stalledAfter`, how many times it is ended without an `Ack` before the host is told (default `STALLED`) */
export type PortBinding = string | { log: string; from?: Place; retryDelay?: number; stalledAfter?: number };
export const RETRY = 1000, STALLED = 3;
/** ms: a group is told of when its first message that is not done is older, unless the log has another `lag`, or an age of which 80% is less */
const LAG = 3_600_000;
export const lagOf = (o: LogOptions | undefined, { age }: Limits): number => o?.lag ?? (age === undefined ? LAG : Math.max(1, Math.min(LAG, Math.floor(age * 0.8))));
/** What a port that reads has for the one who runs it: `again` is its `retryDelay`; `stall`: the host is told of a message that was ended so many `times` without an `Ack`, or that waits longer than `ms` for its window */
export interface ReadsAt { log: string; group: Id; again: number; stall: { times: number; ms: number } }
/** A component to bind. `service`: as its module has it. `calls`: for a port that it requires, the component of the same host that answers there, where the host knows that */
export interface Bindable { service: RService; logs?: Readonly<Record<string, PortBinding>>; calls?: Readonly<Record<string, string>> }
export interface Asks {
  components: Readonly<Record<string, Bindable>>;
  logs?: Readonly<Record<string, LogOptions>>;
  /** what is not there is made */
  create?: boolean;
  /** the folder was put back from a copy: each log gets another identity (2.2) */
  restored?: boolean;
}
/** What the folder has. `now`: the clock of its store */
export interface Has { folder: string; store: Id; components: readonly string[]; logs: readonly Log[]; now: number; closings: readonly Closing[] }

/** What a component has of the logs, for the one who runs it */
export interface Bound {
  component: string;
  /** the identity of its set of instances */
  set: Id;
  reads: ReadonlyMap<string, ReadsAt>;
  appends: ReadonlyMap<string, string>;
  /** For each opaque and ordered type of which the component can append a value: the longest text of it, in bytes as JSON has it. A value of it that comes in by any other way than a log (a
   *  message of another port, its key, the name of the instance) is refused there when it is longer, or is no Unicode text */
  texts: ReadonlyMap<string, number>;
}
/** One commit without an instance, of one log: its changes are made of the log as the frames before it leave it */
export interface Frame { log: string; changes: Change[] }
export interface Plan {
  bound: ReadonlyMap<string, Bound>; frames: readonly Frame[]; /** what the host is told once all is committed, each with its name */ notices: readonly string[];
  /** What refuses this binding with other `calls` of its components, if a way leads back to where it began then (3.4). A port can have more than one that may answer it. `by`: only a way counts that begins with the call of this port of this component */
  circle(calls: Readonly<Record<string, Readonly<Record<string, string | readonly string[]>> | undefined>>, by?: readonly [component: string, port: string]): RuntimeError | undefined;
}

// ---------------------------------------------------------------- the type of a log

/** A type of the language as a log has it: without a window, which is counted from the delivery, and is no part of what is kept; and of the zone of a date, its name (what is kept is the date as it is written) */
export type Shape = WireType;
/** What a log takes, which the store keeps with it and does not look into. The body of a record is `[message, ...values]`, in the order of the fields here, each value as it is on the
 *  wire (docs/spec.md, "Over HTTP"): so a date is the same one to two programs whose types begin at different days. An ordered value is its decimal number as a text: a record has no fraction.
 *  Each record has a key, an opaque value: a contract with 'log on' has one, and the language has no other kind of key */
export interface LogType {
  form: 1;
  /** the longest text, in bytes as JSON has it */
  text: number;
  messages: { name: string; fields: { name: string; type: Shape }[] }[];
}
export const TRUNCATED = "Truncated";
/** the longest text of a log whose host says nothing: what a request has at most (`MAX_BODY` of ../http.ts) */
export const TEXT = 1 << 20;
/** The longest key, in bytes as JSON has it: each names an instance, by what comes after its "#" */
export const KEY = MAX_INSTANCE_BYTES + 3;

/** the marks that `log on p` leaves in a service, and the most messages that one step of the component sends there */
type Marked = RPort & { append?: true; most?: number };
export const readsLog = (s: RService, p: RPort): boolean => p.provided && !!s.broker && Object.hasOwn(s.broker, p.name) && (s.broker[p.name] as { log?: true }).log === true;
export const appendsLog = (p: RPort): boolean => !p.provided && (p as Marked).append === true;

function shapeOf(t: Shape): Shape {
  if (t.k !== "time" && t.k !== "timeline" && t.k !== "date") return t;
  const { lo: _l, hi: _h, win: _w, zone, ...rest } = t as unknown as Record<string, unknown>;
  return { ...rest, ...(zone !== undefined && { zone: { name: (zone as { name: string }).name } }) } as unknown as Shape;
}
const bytesOf = (v: unknown): number => Buffer.byteLength(canonical(v as Json), "utf8");
const isText = (t: Shape): t is Shape & { k: "opaque" | "ordered" } => t.k === "opaque" || t.k === "ordered";

/** Why a value of the type `a` may be none of `b`; null when each is one */
function beyond(a: Shape, b: Shape): string | null {
  const other = `is ${typeName(a)}, and there it is ${typeName(b)}`;
  if (a.k !== b.k) return other;
  switch (a.k) {
    case "int": return a.lo >= (b as typeof a).lo && a.hi <= (b as typeof a).hi ? null : other;
    case "enum": { const v = a.values.find((x) => !(b as typeof a).values.includes(x)); return v === undefined ? null : `can be ${v}, which is no value there (${(b as typeof a).values.join(", ")})`; }
    case "duration": { const v = a.values.find((x) => !(b as typeof a).values.includes(x)); return v === undefined ? null : `can be ${v} ms, which is no value there`; }
    case "timeline": return a.name === (b as typeof a).name ? null : other;
    case "date": {
      const z = b as typeof a;
      if (a.off !== z.off || a.zone?.name !== z.zone?.name) return `is a date of another clock: ${typeName(a)}, and there ${typeName(z)}`;
      if ((a.a - z.a) % z.g !== 0 || (a.n > 1 && a.g % z.g !== 0)) return `has dates that are not on a unit of ${typeName(z)}`;
      return a.a >= z.a && a.a + (a.n - 1) * a.g <= z.a + (z.n - 1) * z.g ? null : `is ${format(0, a)} .. ${format(a.n - 1, a)}, and there ${format(0, z)} .. ${format(z.n - 1, z)}`;
    }
    default: return null;
  }
}

/** The most bytes that a value of the type has as JSON */
function longest(t: Shape, text: number): number {
  switch (t.k) {
    case "bool": return 5;
    case "int": return Math.max(bytesOf(t.lo), bytesOf(t.hi));
    case "enum": case "duration": return Math.max(0, ...t.values.map(bytesOf));
    case "opaque": case "ordered": return text;
    case "date": return bytesOf(format(0, t)); // (each date of a type is written alike)
    default: return bytesOf(-Number.MAX_SAFE_INTEGER);
  }
}
type Message = LogType["messages"][number];
/** what a record has beside the texts of its key and its body */
const FRAME = sizeOf("", "") - bytesOf("");
/** the most bytes that a record of this message takes */
const largestOf = (m: Message, text: number): number => FRAME + KEY + bytesOf([m.name]) + m.fields.reduce((n, f) => n + 1 + longest(f.type, text), 0);

const written = (m: Message): string => `${m.name}${m.fields.length ? `(${m.fields.map((f) => `${f.name}: ${typeName(f.type)}`).join(", ")})` : ""}`;
const messageOf = (p: RPort, name: string): Message => ({ name, fields: p.contract.messages.get(name)!.fields.map((f) => ({ name: f.name, type: shapeOf(f.type) })) });
/** what a port appends: each message of the component */
const appended = (p: RPort): Message[] => [...p.contract.messages.keys()].filter((m) => compDir(p, m) === "!").map((m) => messageOf(p, m));
/** what a log can give a port that reads, but for `Truncated`, which the log itself says */
const given = (p: RPort): Message[] => [...p.contract.messages.keys()].filter((m) => m !== TRUNCATED && compDir(p, m) === "?").map((m) => messageOf(p, m));
/** What keeps a contract from being closed, and what to write in its place. In one that is closed the log speaks at the start alone, the component never does there, and each `Ack` leads to the start or to an end. Only of such a
 *  one is what comes from the log what was proved (Theorem 1 of 0.4-log.md), and no message comes where nothing takes it. The question and the words are those of `viz check` (`clientGoesOn` of ../../check/explore.ts);
 *  test/log-bind.ts holds the two together */
function notClosed({ contract: c }: RPort): { message: string; why: string; mend: string } | undefined {
  const start = c.initial, line = (from: string, ev: string, to: string) => `'${from} ${ev[0]} ${ev.slice(1)} -> ${to}'`;
  for (const [from, l] of c.trans) for (const [ev, to] of l) {
    const its = line(from, ev, to), message = ev.slice(1);
    if (ev[0] === "?" && from !== start) {
      const [by, was] = [...c.trans].flatMap(([s, m]) => [...m].flatMap(([e, x]) => (x === from && e[0] === "!" ? [[s, e] as const] : [])))[0] ?? [];
      return { message, why: `the client can send in the state '${from}' (${its})`, mend: `A log hands over each message at the start, also one that comes again. Write ${by !== undefined ? `${line(by, was!, start)} in place of ${line(by, was!, from)}, and ` : ""}${line(start, ev, to)} in place of ${its}` };
    }
    if (ev[0] === "!" && from === start) return { message, why: `the component can send first (${its})`, mend: "Nobody waits for it there. Take it out, and send it with the answer to a message" };
    if (ev === "!Ack" && to !== start && !isFinal(c, to)) {
      const x = c.trans.get(to)!.size ? undefined : c.timeouts!.get(to)![0];
      return { message, why: `the conversation goes on after the Ack (${its})${x ? `, until a timeout ends it ('${to} after ${x.d}ms ${x.dm[0]} ${x.dm.slice(1)} -> ${x.to}')` : ""}`, mend: `After an Ack the log goes on with its next message. End the conversation there: ${line(from, ev, start)} in place of ${its}` };
    }
  }
  return undefined;
}
const OPAQUE: Shape = { k: "opaque", name: "key" };
const tells = (p: RPort): boolean => p.contract.messages.has(TRUNCATED);

/** Why a message `a` may be none that `b` stands for; null when each is one */
function apart(a: Message, b: Message): string | null {
  const names = (m: Message) => m.fields.map((f) => f.name), missing = names(a).find((n) => !names(b).includes(n)), more = names(b).find((n) => !names(a).includes(n));
  if (missing !== undefined) return `its field ${missing} is not there`;
  if (more !== undefined) return `it has no field ${more}, which is there`;
  for (const f of a.fields) { const why = beyond(f.type, b.fields.find((g) => g.name === f.name)!.type); if (why) return `its field ${f.name} ${why}`; }
  return null;
}

// ---------------------------------------------------------------- the records

/** A text that every part of VIZ carries as it is: Unicode, no longer than `most` bytes as JSON has it */
export function textRefused(v: string, most: number): string | null {
  if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(v)) return "a text with half of a surrogate pair, which is no Unicode text";
  const n = bytesOf(v);
  return n > most ? `a text of ${n} bytes, and there is room for ${most}` : null;
}
/** a value of the type, given as on the wire, in the one form that it has in a log */
const kept = (t: Shape, v: unknown): Json => (t.k === "date" ? format(parseUnit(v, t as unknown as DateSpec, "") as number, t) : t.k === "ordered" ? ordOf(v)!.slice(1) : v as Json);
/** the same of a value that anybody may have sent; throws the reason, as a text for who sent it */
function valueOf(t: Shape, v: unknown, name: string, most: number): Json {
  const why = refusalOf(t, v, name);
  if (why) throw new Error(why);
  const out = kept(t, v), long = isText(t) ? textRefused(out as string, most) : null;
  if (long) throw new Error(plain(`field '${name}' has ${long}`));
  return out;
}
/** What a log appends for a message from outside, or why it takes none such. `key`, `fields`: as on the wire */
export function recordFrom(type: LogType, message: string, key: unknown, fields: Readonly<Record<string, unknown>>): { key: Key; body: Json } | { refused: string } {
  const m = type.messages.find((x) => x.name === message);
  if (!m) return { refused: `it takes ${type.messages.map(written).join(" and ")}${message === TRUNCATED ? `, and only the log itself says ${TRUNCATED}` : `, and no ${message}`}` };
  if (typeof fields !== "object" || fields === null) return { refused: `the fields of ${message} are an object` };
  const more = Object.keys(fields).find((k) => !m.fields.some((f) => f.name === k)), less = m.fields.find((f) => !Object.hasOwn(fields, f.name));
  if (more !== undefined) return { refused: `${message} has no field '${more}'` };
  if (less) return { refused: `the field '${less.name}' of ${message} is missing` };
  try { return { key: canonical(valueOf(OPAQUE, key, "key", KEY)), body: [message, ...m.fields.map((f) => valueOf(f.type, fields[f.name], f.name, type.text))] }; } catch (e) { return { refused: (e as Error).message }; }
}
/** The body of a message that a component appends. `names`: the fields of its contract, in order; `values`: theirs, as on the wire. (Each is of the type of the log: that was asked at the binding) */
export function bodyOf(type: LogType, message: string, names: readonly string[], values: readonly Json[]): Json {
  return [message, ...type.messages.find((m) => m.name === message)!.fields.map((f) => kept(f.type, values[names.indexOf(f.name)]))];
}
/** What is in the body of a record: its message, and its fields by name, as on the wire */
export function fieldsOf(type: LogType, body: Json): { message: string; fields: Record<string, Json> } {
  const [message, ...values] = body as [string, ...Json[]];
  return { message, fields: Object.fromEntries(type.messages.find((m) => m.name === message)!.fields.map((f, i) => [f.name, f.type.k === "ordered" ? ordOut(`~${values[i] as string}`) : values[i]!])) };
}

// ---------------------------------------------------------------- the binding

/** The identity of the instances that a store has under the name of a component. A component of another name has others, and no other store has these */
export const setOf = (store: Id, component: string): Id => sha256(["the instances of a component", store, component]).slice(0, 32);
/** the name of the group of a port. Neither part has a point in it */
export const groupName = (component: string, port: string): string => `${component}.${port}`;

const refused = (code: RuntimeCode, text: string, values: Record<string, unknown>): RuntimeError => new RuntimeError(plain(text), undefined, { code, values });
const count = (n: number, what: string): string => `${n} ${what}${n === 1 ? "" : "s"}`;
const list = (l: readonly string[]): string => (l.length < 2 ? l.join("") : `${l.slice(0, -1).join(", ")} and ${l.at(-1)}`);
const bad = (what: string): TypeError => new TypeError(plain(what));

/** the forms of a log that this version has not yet, by the option that one would give for it (9.2) */
const LATER: Readonly<Record<string, string>> = { pieces: "layouts", layouts: "layouts", share: "share", drop: "lag_drop", compact: "compaction", again: "made_again", store: "other_store", by: "by_piece" };
const form = (f: string, what: string): RuntimeError => refused("runtime.log_form", `${what}: this version of vizlang does not have that yet (${f})`, { form: f });
function known(what: string, o: object, names: readonly string[]): void {
  for (const k of Object.keys(o)) {
    if (names.includes(k)) continue;
    if (Object.hasOwn(LATER, k)) throw form(LATER[k]!, `${what}.${k}`);
    throw bad(`${what} has no option '${k}'; it has ${list(names)}`);
  }
}
const whole = (what: string, v: unknown, least: number): void => { if (v !== undefined && !(Number.isSafeInteger(v) && (v as number) >= least)) throw bad(`${what} is a whole number of at least ${least}, not ${String(v)}`); };
const named = (what: string, n: string): void => { if (!/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(n)) throw bad(`${what} ${JSON.stringify(n)}: a name is a letter or _, and up to 63 more letters, digits, _ and -`); };

/** the options of a log, as they have to be before anything else is asked */
function checkOptions(name: string, o: LogOptions): void {
  const of = `logs.${name}`;
  named("the log", name);
  if (typeof o !== "object" || o === null) throw bad(`${of} is an object with the limits of the log, and {} says that it has none`);
  known(of, o, ["age", "room", "largest", "takes", "loses", "lag"]);
  for (const k of ["age", "largest", "lag"] as const) whole(`${of}.${k}`, o[k], 1);
  whole(`${of}.loses`, o.loses, 0);
  if (o.room !== undefined) {
    if (typeof o.room !== "object" || o.room === null) throw bad(`${of}.room is { bytes, policy }`);
    known(`${of}.room`, o.room, ["bytes", "policy"]);
    whole(`${of}.room.bytes`, o.room.bytes ?? null, 1);
    if (o.room.policy !== "refuse" && o.room.policy !== "oldest") throw bad(`${of}.room.policy says what happens when there is no room: "refuse", and the append waits, or "oldest", and the first records leave. It has no default`);
  }
  if (o.takes !== undefined && !(Array.isArray(o.takes) && o.takes.length && o.takes.every((m) => typeof m === "string"))) throw bad(`${of}.takes is a list of the names of messages`);
}

/** a port with `log` of a component, and its log */
interface Use { component: string; port: RPort; at: string; log: string; from?: Place; again: number; times: number }

const removes = (l: Limits): boolean => l.age !== undefined || l.room?.policy === "oldest";
const typeOf = (log: Log): LogType => log.layouts.at(-1)!.type as unknown as LogType;

export function bind(asks: Asks, has: Has, draw: () => Id = newNonce): Plan {
  const { components, logs: options = {}, create = false } = asks, names = Object.keys(components), of = new Map(has.logs.map((l) => [l.name, l]));
  for (const [n, o] of Object.entries(options)) checkOptions(n, o);
  for (const n of names) named("the component", n);
  const reads: Use[] = [], appends: Use[] = [];
  for (const [component, c] of Object.entries(components)) uses(component, c, reads, appends);
  // (that one may be new is asked where the folder is opened: `openComponents` of ../store/folder.ts)
  const notThere = names.filter((n) => !has.components.includes(n));
  for (const n of new Set([...Object.keys(options), ...[...reads, ...appends].map((u) => u.log)])) {
    if (!of.has(n) && !create) throw refused("runtime.log_missing", `the folder ${JSON.stringify(has.folder)} has no log ${n}${of.size ? `; it has ${list([...of.keys()])}` : ""}. Nothing is run. If it is new, give create: true, for this start alone`, { folder: has.folder, log: n });
  }

  // what each log is to be: its type, and its limits
  const plans = new Map<string, { log: Log; type: LogType; limits: Limits; loses?: number; changes: Change[] }>(), notices: string[] = [];
  const at = (log: string) => ({ reads: reads.filter((u) => u.log === log), appends: appends.filter((u) => u.log === log) });
  for (const n of new Set([...of.keys(), ...Object.keys(options), ...[...reads, ...appends].map((u) => u.log)])) {
    const was = of.get(n), o: LogOptions | undefined = Object.hasOwn(options, n) ? options[n] : undefined, its = at(n);
    const type = was ? grown(was, typeOf(was), o) : newType(n, its, o ?? {});
    for (const u of its.appends) fitsAppend(u, type);
    for (const u of its.reads) fitsRead(u, type);
    const largest = Math.max(was?.limits.largest ?? 0, ...type.messages.map((m) => largestOf(m, type.text)));
    const limits: Limits = was && !o ? was.limits : { ...(o?.age !== undefined && { age: o.age }), ...(o?.room && { room: { bytes: o.room.bytes, policy: o.room.policy } }), largest };
    if (removes(limits)) for (const u of its.reads) if (!tells(u.port)) throw refused("runtime.log_needs_truncated", `the log ${n} removes records ${limits.age !== undefined ? "by age" : "to make room"}, and ${u.at} has no ${TRUNCATED}: what it has not had would be gone without a word. Add the message to the contract ${u.port.contract.name}, or give the log no limit that removes`, { component: u.component, port: u.port.name, log: n });
    fitsRoom(n, its.appends, type, limits);
    plans.set(n, { log: was ?? empty(n), type, limits, loses: o?.loses, changes: was ? [] : done0(make({ id: draw(), limits, type: type as unknown as Json })) });
  }
  const texts = new Map(names.map((c) => [c, sizes(c, reads.filter((u) => u.component === c), appends.filter((u) => u.component === c), (log) => plans.get(log)!.type)]));
  const round: Plan["circle"] = (calls, by) => circle(names, calls, reads, appends, (log) => plans.get(log)!.limits.room?.policy === "refuse", by), stands = round(Object.fromEntries(names.map((c) => [c, components[c]!.calls])));
  if (stands) throw stands;

  // the groups: on what is on record, before any of it is changed
  const sets = new Map(names.map((c) => [c, setOf(has.store, c)])), past = new Set(has.logs.flatMap((l) => l.past)), groups = new Map<Use, Id>();
  for (const u of reads) {
    const p = plans.get(u.log)!, set = sets.get(u.component)!, twin = reads.find((v) => v !== u && v.component === u.component && v.log === u.log), g = groupOf(u, p.log, has.logs, set, past, twin?.at);
    groups.set(u, g?.id ?? draw());
    if (!g) p.changes.push(...begin(u, groups.get(u)!, set, p));
  }
  for (const log of has.logs) for (const g of log.groups) {
    if (past.has(g.set) || ![...sets.values()].includes(g.set) || reads.some((u) => u.log === log.name && u.at === g.name)) continue;
    throw refused("runtime.log_group", `the group ${g.name} of the log ${log.name} is on record, and ${g.component} has no such port with a log now: what it has not done would wait for ever. Serve the program that it had, or serve this one under another name, with which it begins with new instances`, { component: g.component, port: g.name.slice(g.component.length + 1), log: log.name, why: "unread" });
  }

  const frames: Frame[] = [];
  // (a restore first: nobody reads or appends under the identity that the copy has)
  const other = restore(has.logs, asks.restored ?? false, draw);
  frames.push(...other);
  if (other.length) notices.push(`restored: ${other.length === 1 ? "the log" : "the logs"} ${list(other.map((x) => x.log))} ${other.length === 1 ? "has" : "have"} another identity now, and a place that a reader outside had from before is refused. Take 'restored' out of the next start`);
  // (one group of a component was removed, and the removal of the others did not come to its end)
  for (const log of has.logs) for (const g of log.groups) if (past.has(g.set)) frames.push({ log: log.name, changes: remove(log, g.id) });
  for (const [n, p] of plans) {
    const was = of.get(n), next = was && changed(was, p, has, at(n).appends, notices);
    const changes = [...(next ?? []), ...p.changes];
    if (changes.length) frames.push({ log: n, changes });
  }
  const made = [...(has.components.length ? [] : [`the folder ${JSON.stringify(has.folder)}`]), ...[...plans.keys()].filter((n) => !of.has(n)).map((n) => `the log ${n}`), ...notThere.map((n) => `the component ${n}`)];
  if (made.length) notices.unshift(`made: ${list(made)}. If one of them was to be there already, stop, and find where it is: this one has nothing in it. Leave create out from the next start on`);
  for (const log of has.logs) for (const g of log.groups) if (!names.includes(g.component) && !past.has(g.set)) notices.push(`log_unserved: the group ${g.name} of the log ${log.name} is on record, and nothing here serves ${g.component}. What it has not done stays for it${log.limits.room?.policy === "refuse" ? ", and takes the room of the log" : ""}. If it is not to come back, remove it: service.remove(${JSON.stringify(g.component)})`);
  const bound = new Map(names.map((component): [string, Bound] => [component, {
    component, set: sets.get(component)!, texts: texts.get(component)!,
    reads: new Map(reads.filter((u) => u.component === component).map((u) => [u.port.name, { log: u.log, group: groups.get(u)!, again: u.again, stall: { times: u.times, ms: lagOf(options[u.log], plans.get(u.log)!.limits) } }])),
    appends: new Map(appends.filter((u) => u.component === component).map((u) => [u.port.name, u.log])),
  }]));
  return { bound, frames, notices, circle: round };
}

/** a list of changes of a rule that was asked what it cannot refuse */
function done0(r: { changes: Change[] } | { refused: string }): Change[] { if ("refused" in r) throw new Error(plain(`internal error: ${r.refused}`)); return r.changes; }
const empty = (name: string): Log => ({ name, id: "", life: 0, layouts: [{ pieces: 1, type: null }], pieces: [{ layout: 0, piece: 0, end: 0, start: 0, records: recordsOf([]) }], limits: { largest: 1 }, groups: [], past: [], seen: 0 });

/** the ports with `log` of a component, each with its log */
function uses(component: string, c: Bindable, reads: Use[], appends: Use[]): void {
  const given = c.logs ?? {}, where = `components.${component}.logs`;
  if (typeof given !== "object" || given === null) throw bad(`${where} is an object: for each port with 'log on', the name of its log`);
  for (const port of c.service.ports) {
    const at = groupName(component, port.name), its = Object.hasOwn(given, port.name) ? given[port.name] : undefined, r = readsLog(c.service, port), a = appendsLog(port);
    if (its === undefined) {
      if (r || a) throw refused("runtime.log_unbound", `${at} ${r ? "reads" : "appends to"} a log, and none is named for it. Give one: ${where}.${port.name}: "NAME"`, { component, port: port.name });
      continue;
    }
    if (!r && !a) throw refused("runtime.log_unbound", `${where}.${port.name} names a log, and the service does not say that the port is at one: write 'log on ${port.name}' in its faults`, { component, port: port.name });
    const b = typeof its === "string" ? { log: its } : its;
    if (typeof b !== "object" || b === null || typeof b.log !== "string") throw bad(`${where}.${port.name} is the name of a log, or { log, from }`);
    known(`${where}.${port.name}`, b, r ? ["log", "from", "retryDelay", "stalledAfter"] : ["log"]);
    for (const k of ["retryDelay", "stalledAfter"] as const) whole(`${where}.${port.name}.${k}`, b[k], 1);
    named("the log", b.log);
    if (b.from !== undefined && !["end", "left", "beginning"].includes(b.from)) throw bad(`${where}.${port.name}.from is "end", "left" or "beginning"`);
    (r ? reads : appends).push({ component, port, at, log: b.log, ...(b.from && { from: b.from }), again: b.retryDelay ?? RETRY, times: b.stalledAfter ?? STALLED });
  }
  const none = Object.keys(given).find((p) => !c.service.ports.some((q) => q.name === p));
  if (none !== undefined) throw bad(`${where}.${none}: the component has no port '${none}'`);
}

/** the type of a log that is on record, as the host has it now: its messages are what they were */
function grown(log: Log, was: LogType, o: LogOptions | undefined): LogType {
  const more = o?.takes?.find((m) => !was.messages.some((x) => x.name === m)), less = o?.takes && was.messages.find((m) => !o.takes!.includes(m.name));
  if (more !== undefined) throw form("type_growth", `logs.${log.name}.takes has ${more}, and the log takes ${was.messages.map(written).join(" and ")}`);
  if (less) throw refused("runtime.log_limits", `logs.${log.name}.takes does not have ${less.name}, which the log takes: a log goes on taking what it took`, { log: log.name, why: "takes", loses: null });
  if (o?.largest !== undefined && o.largest < was.text) throw refused("runtime.log_limits", `the longest text of the log ${log.name} is ${was.text} bytes, and does not become less (${o.largest}): one that was taken before can still wait for its append`, { log: log.name, why: "largest", loses: null });
  return { ...was, text: o?.largest ?? was.text };
}

/** the type of a new log: what is appended to it, or else what its readers take, as far as the host names no others */
function newType(log: string, its: { reads: Use[]; appends: Use[] }, o: LogOptions): LogType {
  const none = (message: string | null, why: string) => refused("runtime.log_type", `the log ${log} is new, and ${why}`, { component: null, port: null, log, message, why });
  if (!its.reads.length && !its.appends.length) throw none(null, "no component is bound to it, so nothing says what it takes: bind one that reads it, or that appends to it");
  /** of several forms of one thing, the one that stands for the others (`wide`), or that each other one stands for */
  const pick = (forms: readonly Message[], wide: boolean): Message | undefined => forms.find((x) => forms.every((y) => (wide ? apart(y, x) : apart(x, y)) === null));
  const sent = its.appends.map((u) => appended(u.port)), read = its.reads.map((u) => given(u.port));
  const names = o.takes ?? [...new Set((sent.length ? sent : read.slice(0, 1)).flat().map((m) => m.name))].filter((n) => sent.length || read.every((l) => l.some((m) => m.name === n)));
  if (!names.length) throw none(null, `its readers ${list(its.reads.map((u) => u.at))} have no message in common`);
  if (new Set(names).size < names.length) throw bad(`logs.${log}.takes has a name twice`);
  const messages = names.map((n): Message => {
    const inSent = sent.flat().filter((m) => m.name === n), all = inSent.length ? inSent : read.flat().filter((m) => m.name === n);
    if (n === TRUNCATED) throw none(n, `takes no ${TRUNCATED} from anybody: only the log itself says that messages are missing`);
    if (!all.length) throw none(n, `no component that is bound to it has the message ${n}, so nothing says what its fields are`);
    const m = pick(all, inSent.length > 0);
    if (!m) throw none(n, `its components do not agree on ${n}: ${[...new Set(all.map(written))].join(", or ")}`);
    return m;
  });
  return { form: 1, text: o.largest ?? TEXT, messages };
}

const misfit = (u: Use, message: string | null, why: string, text: string): RuntimeError => refused("runtime.log_type", text, { component: u.component, port: u.port.name, log: u.log, message, why });
/** 2.6: each message that the port can append is one of the log */
function fitsAppend(u: Use, type: LogType): void {
  for (const m of appended(u.port)) {
    const t = type.messages.find((x) => x.name === m.name), why = t ? apart(m, t) : "the log does not take it";
    if (why) throw misfit(u, m.name, why, `${u.at} appends ${written(m)} to the log ${u.log}, which takes ${type.messages.map(written).join(" and ")}: ${why}. A log takes what it took when it was made: append to another one`);
  }
}
/** 2.6: each message of the log is one that the port takes, wherever it comes */
function fitsRead(u: Use, type: LogType): void {
  const its = `${u.at} (contract ${u.port.contract.name})`;
  for (const t of type.messages) {
    const m = given(u.port).find((x) => x.name === t.name), why = m ? apart(t, m) : "it has no such message";
    if (why) throw misfit(u, t.name, why, `the log ${u.log} takes ${written(t)}, and ${its} cannot be given each of them: ${why}. Its key would stop at the first one`);
  }
  // (each message that a closed contract has of the log is one that its start takes: it has to be somewhere in the protocol, and the log speaks nowhere else)
  const open = notClosed(u.port);
  if (open) throw misfit(u, open.message, open.why, `${its} reads the log ${u.log}, and ${open.why}: a message of the log would come where nothing takes it, or never again, and its key would stop. ${open.mend}`);
}

/** the most bytes that one step of the component appends by this port */
function stepOf(u: Use, type: LogType): number {
  const most = (u.port as Marked).most;
  if (most === undefined) throw new Error(plain(`internal error: the module of ${u.component} does not say how many messages a step sends on ${u.port.name}`));
  return most * Math.max(...appended(u.port).map((m) => largestOf(m, type.text)));
}
/** the most bytes that one step of each component appends to a log */
const stepsOf = (appends: readonly Use[], type: LogType): Map<string, number> => { const n = new Map<string, number>(); for (const u of appends) n.set(u.component, (n.get(u.component) ?? 0) + stepOf(u, type)); return n; };
/** 3.4: each step has a place in the log once it is empty, and so does each message */
function fitsRoom(log: string, appends: readonly Use[], type: LogType, { room, largest }: Limits): void {
  if (!room) return;
  const small = (needs: number, what: string) => refused("runtime.log_too_small", `the room of the log ${log} is ${room.bytes} bytes, and ${what} ${needs}. Give it that much, or a shorter longest text (logs.${log}.largest, now ${type.text} bytes)`, { log, limit: "room", has: room.bytes, needs });
  for (const [c, needs] of stepsOf(appends, type)) if (needs > room.bytes) throw small(needs, `a step of ${c} can append up to`);
  if (largest > room.bytes) throw small(largest, "one message takes up to");
}

/** OL-18: no text that a component can be given by a log is longer than where it can append it. And for what comes in by other ways, the longest one that it may have */
function sizes(component: string, reads: readonly Use[], appends: readonly Use[], typeIn: (log: string) => LogType): Map<string, number> {
  /** the texts of the key and the fields of the messages, each with the name of its type and the most that it has or may have */
  const of = (u: Use, l: readonly Message[]) => [{ type: shapeOf(u.port.contract.key!.type), most: KEY, as: "key" }, ...l.filter((m) => typeIn(u.log).messages.some((x) => x.name === m.name)).flatMap((m) => m.fields.map((f) => ({ type: f.type, most: typeIn(u.log).text, as: "largest" })))].flatMap((x) => (isText(x.type) ? [{ ...x, name: x.type.name, u }] : []));
  const sinks = appends.flatMap((u) => of(u, appended(u.port))), out = new Map<string, number>();
  for (const s of reads.flatMap((u) => of(u, given(u.port)))) for (const k of sinks) {
    if (k.name !== s.name || s.most <= k.most) continue;
    const text = k.as === "key" ? `and appends texts of this type as a key, which has at most ${k.most}. Use two types in the service of ${component}, one for keys, or give the log ${s.u.log} a largest of ${k.most}` : `and appends them to the log ${k.u.log}, which takes up to ${k.most}. Give it logs.${k.u.log}.largest: ${s.most}`;
    throw refused("runtime.log_too_small", `${component} can be given texts of ${s.name} of up to ${s.most} bytes by the log ${s.u.log}, ${text}`, { log: k.u.log, limit: k.as, has: k.most, needs: s.most });
  }
  for (const k of sinks) out.set(k.name, Math.min(out.get(k.name) ?? Infinity, k.most));
  return out;
}

/** 3.4, the rule for circles: from a component to each log that refuses and that it appends to, from such a log to each component that reads it, and from a component to the one that answers it */
function circle(names: readonly string[], calls: Parameters<Plan["circle"]>[0], reads: readonly Use[], appends: readonly Use[], refuses: (log: string) => boolean, by?: Parameters<Plan["circle"]>[1]): RuntimeError | undefined {
  interface Way { to: string; by: string; port?: string; before?: Way }
  // (a log has a space in its name here, and no component has one)
  const next = new Map<string, Way[]>(), add = (from: string, to: string, by: string, port?: string) => next.set(from, [...(next.get(from) ?? []), { to, by, ...(port !== undefined && { port }) }]), log = (n: string) => `log ${n}`;
  for (const u of appends) if (refuses(u.log)) add(u.component, log(u.log), `${u.component} waits for room in the log ${u.log}`);
  for (const u of reads) if (refuses(u.log)) add(log(u.log), u.component, `${u.component} makes room in the log ${u.log} as it reads on`);
  for (const c of names) for (const [port, to] of Object.entries(calls[c] ?? {})) for (const peer of [to].flat()) if (names.includes(peer)) add(c, peer, `${c} waits on its port ${port} for an answer of ${peer}`, port);
  /** the shortest way from here to here */
  const round = (from: string): Way[] | undefined => {
    const seen = new Set<string>();
    for (let ways: Way[] = [{ to: from, by: "" }]; ways.length; ) {
      const further: Way[] = [];
      for (const w of ways) for (const e of next.get(w.to) ?? []) if (w.before || !by || e.port === by[1]) {
        const on: Way = { ...e, before: w };
        if (e.to === from) { const all: Way[] = []; for (let x: Way | undefined = on; x?.by; x = x.before) all.unshift(x); return all; }
        if (!seen.has(e.to)) { seen.add(e.to); further.push(on); }
      }
      ways = further;
    }
    return undefined;
  };
  const best = (by ? [by[0]] : names).flatMap((n) => { const way = round(n); return way ? [{ n, way }] : []; }).sort((x, y) => x.way.length - y.way.length)[0];
  return best && refused("runtime.log_circle", `${list(best.way.map((w) => w.by))}. So each can come to wait for the next one, and then none of them goes on again. Let a log of them remove the oldest, or give it no limit of room; or take one of these ways out of a component`, { path: [best.n, ...best.way.map((w) => w.to)] });
}

/** The group of a port that reads, when it is on record (4.4): undefined, it has to be registered. Refused: what would give its instances messages that are not the next ones of what they had */
function groupOf(u: Use, log: Log, all: readonly Log[], set: Id, past: ReadonlySet<Id>, twin: string | undefined): GroupRecord | undefined {
  const no = (why: string, text: string) => refused("runtime.log_group", text, { component: u.component, port: u.port.name, log: u.log, why });
  if (past.has(set)) throw no("removed", `a group of ${u.component} was removed from the log ${all.find((l) => l.past.includes(set))!.name}, and what its instances had done is known no more: they read no log again. To read on, serve it under another name, with which it begins with new instances`);
  for (const l of all) for (const g of l.groups) {
    if (g.set !== set || (l === log && g.name === u.at)) continue;
    if (l === log) throw no("port", `the log ${l.name} has a group of ${u.component} already, ${g.name}, and a port does not go on for another one. For that, serve the component under another name, with which it begins with new instances`);
    if (g.name === u.at) throw no("log", `${u.at} reads the log ${l.name}, and its instances can have a message of it in hand: it does not go over to the log ${u.log}. For that, serve the component under another name, with which it begins with new instances`);
  }
  if (twin !== undefined) throw no("port", `${u.at} and ${twin} are both bound to the log ${log.name}: each of its messages is for an instance once, so one port of a component reads it`);
  const g = log.groups.find((x) => x.set === set);
  if (!g) return undefined;
  if (g.tells !== tells(u.port)) throw no("terms", `the group ${g.name} of the log ${log.name} is registered as one ${g.tells ? "with" : "without"} ${TRUNCATED} in its contract, and this contract has ${g.tells ? "none" : "it"}`);
  if (u.from !== undefined && u.from !== g.began.place) throw no("place", `the group ${g.name} of the log ${log.name} began at ${g.began.place === "left" ? "what was left" : `the ${g.began.place}`}, and does not begin again. Leave 'from' out, or serve the component under another name, with which it begins with new instances`);
  return g;
}
/** the registration of a group */
function begin(u: Use, id: Id, set: Id, { log, limits }: { log: Log; limits: Limits }): Change[] {
  const no = (why: string, text: string) => refused("runtime.log_group", text, { component: u.component, port: u.port.name, log: u.log, why });
  const { end, records } = log.pieces[0]!, gone = end - records.count, where = `components.${u.component}.logs.${u.port.name}: { log: ${JSON.stringify(u.log)}, from: `;
  if (u.from === undefined && end > 0) throw no("from", `the log ${u.log} has had ${count(end, "message")}${gone ? `, and has ${records.count} of them still` : ""}, and ${u.at} is new to it. Say where it begins: ${where}"end" } leaves out what is there, ${where}"${gone ? "left" : "beginning"}" } takes it all, as if it had just come`);
  if (u.from === "beginning" && gone > 0) throw no("gone", `the log ${u.log} has ${records.count} of the ${count(end, "message")} that it had, so ${u.at} cannot begin at the beginning. Say "left", and it takes what is there for the whole, or "end"`);
  return done0(register({ ...log, limits }, { name: u.at, id, component: u.component, set, tells: tells(u.port), place: u.from ?? "beginning" }));
}

/** 2.2: another identity for each log, one frame for each. The first frame has the others, each with the identity that it has before: one that has it still is to get its own yet. So a start that is cut in the middle
 *  is brought to its end by the next one, whatever its host says */
function restore(logs: readonly Log[], asked: boolean, draw: () => Id): Frame[] {
  const todo = logs.filter((l) => asked || logs.some((first) => first.rest?.some((x) => x.name === l.name && x.id === l.id))), rest = asked ? todo.slice(1).map(({ name, id }) => ({ name, id })) : [];
  return todo.map((l, i): Frame => ({ log: l.name, changes: [{ do: "identity", id: draw(), ...(i === 0 && rest.length && { rest }) }] }));
}

/** the records at the start of the log that these limits take away, at once or with the next append */
function leaving(log: Log, { age, room }: Limits, has: Has): Entry[] {
  const out: Entry[] = [], { records } = log.pieces[0]!;
  let stay = records.bytes;
  for (const e of records) {
    if (!(age !== undefined && due(e.time, age, has.closings) <= has.now) && !(room?.policy === "oldest" && stay > room.bytes)) break;
    out.push(e); stay -= e.size;
  }
  return out;
}
/** whether some group has not done the record; in a log without one nobody has */
const open = (log: Log, e: Entry): boolean => !log.groups.length || log.groups.some((g) => !done(g, e));

/** Other limits for a log that is there (4.1). Told with what leaves by it; and refused, when that is more than half of what is not done, unless the host gave the number: a limit that was mistyped removes what nobody can bring back */
function changed(was: Log, { type, limits, loses }: { type: LogType; limits: Limits; loses?: number }, has: Has, appends: readonly Use[], notices: string[]): Change[] {
  const before = typeOf(was), log = was.name, out: Change[] = [];
  if (canonical(before as unknown as Json) !== canonical(type as unknown as Json)) out.push({ do: "type", type: type as unknown as Json });
  if (canonical(was.limits as unknown as Json) === canonical(limits as unknown as Json)) return out;
  const r = newLimits(was, limits, [...stepsOf(appends, type).values()]);
  if ("refused" in r) throw refused("runtime.log_limits", `the limits of the log ${log} cannot be changed so: ${r.refused}`, { log, why: r.refused, loses: null });
  // (what the old limits take away as well is not by this change)
  const old = leaving(was, was.limits, has).length, gone = leaving(was, limits, has).slice(old), lost = gone.filter((e) => open(was, e)).length, all = [...was.pieces[0]!.records].slice(old).filter((e) => open(was, e)).length;
  const shown = (l: Limits, text: number): string => list([...(type.text !== before.text ? [`texts of up to ${text} bytes`] : []), ...(l.age !== undefined ? [`an age of ${l.age} ms`] : []), ...(l.room ? [`a room of ${l.room.bytes} bytes (${l.room.policy})`] : [])]) || "no limit";
  const had = shown(was.limits, before.text), now = shown(limits, type.text);
  const whose = was.groups.map((g) => [g.name, gone.filter((e) => !done(g, e)).length] as const).filter(([, n]) => n).map(([name, n]) => `${n} of ${name}`);
  if (lost * 2 > all && !(loses !== undefined && lost <= loses)) throw refused("runtime.log_limits", `with ${now}, and not ${had}, ${lost} of the ${all} messages of the log ${log} that are not done would leave at once${whose.length ? ` (${whose.join(", ")})` : ""}. Nothing is changed. If that is meant, say so: logs.${log}.loses: ${lost}`, { log, why: "loses", loses: lost });
  notices.push(`log_limits: the log ${log} had ${had}, and has ${now} now. ${gone.length ? `${count(gone.length, "record")} leave${gone.length === 1 ? "s" : ""} by it, ${lost} of them not done${whose.length ? ` (${whose.join(", ")})` : ""}` : "No record leaves by it now"}`);
  return [...out, ...r.changes];
}
