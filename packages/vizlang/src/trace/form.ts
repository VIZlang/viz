// The trace that a runtime writes (docs/design/item2-proof.md, section 2), as the trace checker reads it: the entries of
// form 1, and the rules of the trace's own form (2.4: W1 to W3, W6 and W8). This file is the only place of the checker that
// knows how a trace is written, and it shares no code with the runtime, which writes it.
import { createHash } from "node:crypto";
import { RUNTIME } from "../codes/runtime.js";
import type { Call, Conv, Ded, Event, Memo, Msg, State } from "../run/step.js";
import type { MapValue, Value } from "../lang/typecheck.js";

/** What the step function was given: a `deliver` has no `index` (the runtime does not know where the model's queue had the
 *  message), and the offsets that the step took (`times`, `late`, `lines`). `redeliver`: the broker gives a message up */
export type TraceAct =
  | { type: "deliver"; port: string; key?: Value; times?: number[]; late?: true; lines?: (number | string)[] }
  | { type: "redeliver"; port: string; key?: Value }
  | { type: "timer"; timer: string; key?: Value }
  | { type: "timeout"; port: string; msg: string; key?: Value };
/** `delivery`, `enqueued`: the broker's count of the times that it sent the message, and its name of the one that was put there */
export interface TraceMessage { msg: string; values: Value[]; id?: string; key?: Value; delivery?: number; enqueued?: string }
/** A message that the step put on a queue from the component. A replay's copy has `copy` and a `ref` of its own. `answers`: the delivery that an answer to a broker is about */
export interface TraceSent { port: string; key?: Value; msg: string; values: Value[]; id: string; ref?: string; copy?: true; answers?: { id?: string; enqueued?: string; delivery: number; stale: boolean } }
/** A reply on a port with request clauses: it is in the events, and in no queue */
export interface TraceReply { port: string; key?: Value; msg: string; id: string; request: string }
/** `host`: no step of the model gives it, since a function of the host failed in the step, or the step is outside the range of the dates. `copy`: the message refused is a copy that no `dup` is left for */
export interface TraceViolation { kind: string; property?: string; message?: string; where?: string; code?: string; values?: Record<string, unknown>; copy?: string; host?: true }
export type TraceOutcome = "received" | "rejected" | "discarded" | "replayed" | "refused" | "dead_letter" | "violation";
/** the component's side of a conversation */
type Mine = Pick<Conv, "k" | "o" | "mv" | "te">;
/** The component part of the state after a step (3.1) */
export interface After extends Pick<State, "mv" | "mon" | "goal" | "ik" | "px" | "now" | "tm" | "tc" | "dk"> {
  v: Record<string, Value | Value[] | MapValue>; cv?: Mine[][]; dd?: Ded[]; tl?: { h: number[]; r: number[] };
}
export interface TraceStep {
  act: TraceAct; message?: TraceMessage; outcome: TraceOutcome; reason?: string; inferred?: true;
  /** the properties that a dead letter broke */
  violated?: string[];
  events: Event[]; externals: Call[];
  /** the step's instant, and each counter's reading from its first one */
  now?: number; lines?: number[];
  sent: TraceSent[]; replies?: TraceReply[];
  after?: After;
  violation?: TraceViolation;
}
export interface TraceEntry {
  form: number; x: string; v: number; c: string; g: number; hprev: string | null; hstate: string;
  kind: string;
  steps?: TraceStep[];
  /** the deliveries that made no step */
  answered?: { port: string; key?: Value; id?: string; outcome: string; reason?: string; code?: string }[];
  settles?: { queue: { port: string; conv?: Value }; keys?: string[]; ids: string[]; how: "taken" | "lost" | "unknown"; operator?: { unit: string; reason: string; at: string }; rejected?: string[]; unread?: true };
  left?: { keys?: string[]; ids: string[] };
  /** the messages that the runtime hands over again, each by the id that it was first sent with (`countedIn`) */
  counted?: { key?: string; id: string }[];
  /** the finding that the copies past the budget are of, the losses counted, and what the monitors read: no run is asked for them */
  beyond?: { id: string; copies: number };
  losses?: { port: string; key?: Value; id?: string; n: number; over?: number; finding?: string }[];
  readings?: unknown;
  /** the messages that the steps took for the first time, where a queue of the port may be out of order */
  first?: string[];
  refusal?: { steps: TraceStep[]; violation: TraceViolation };
  breach?: { id: string; breach: string[] }[];
  notes?: string[];
  short?: true;
  /** of the kind `log`, and of no other: where in the log of its port the message of the step is. This version does not read it */
  log?: object;
}
export interface TraceHeader { "viz-trace": 1; runtime: "durable" | "in-process"; store?: string; service: string; component: string; generated: string; options?: unknown }

/** What is wrong with the trace's own form: `rule` is that of 2.4, or `form` where a line is no entry. */
export interface Malformed { k: "malformed"; rule: "form" | "W1" | "W2" | "W3" | "W6" | "W8"; file?: string; line?: number; x?: string; v?: number; why: string }
/** What this version cannot read, in a trace that may be right: nothing is concluded from it. `rest`: how many entries the instance has from that one on */
export interface Unread { k: "unread"; code: "trace.newer_form" | "trace.starts_later" | "trace.not_kept"; x: string; v: number; why: string; rest: number }
export interface ReadTrace {
  k: "ok";
  /** none where every file was cut before its own was whole */
  header?: TraceHeader;
  /** the entries of each instance, up to the first one that this version cannot read */
  instances: Map<string, TraceEntry[]>; unread: Map<string, Unread>;
  /** the files whose last line a crash cut, and those in which it left no header: these have no entries */
  cut: string[]; empty: string[];
}

/** Whether no step of the model gives the violation of a refusal, so that none is looked for (3.2): of such a refusal the entry is taken at its word */
export const unmodelled = (v: TraceViolation): boolean => !!v.host || v.copy !== undefined;
/** What a violation is, of all that an entry says of it, as one text: so that two are the same when it is */
export const violationText = (v: TraceViolation): string => canonical({ kind: v.kind, property: v.property, message: v.message, where: v.where, code: v.code, values: v.values });
/** Whether two texts are the same but for the opaque values in them, of which `is` says whether the one of the first text is that of the second */
export function sameText(a: string, b: string, is: (a: string, b: string) => boolean, word = /(#[?\w-]+)/): boolean {
  const x = a.split(word), y = b.split(word);
  return x.length === y.length && x.every((t, k) => t === y[k] || (k % 2 === 1 && is(t, y[k])));
}

/** The canonical JSON of the store (section 2.2): keys in order, no spaces, whole numbers only. A line with enough lists and objects, one in another, would end the reader where it has no room for
 *  more calls: what comes of any JSON value is a text, or an error that says what it holds. How deep an entry is, form 1 says, and not the program: no type of a program has a list or an object within
 *  another but a `map` with the fields of its values, and the deepest place is a value of a message in a record (`steps[].after.dd[].r[].a[]`, 9 of them). What the host gives is a text, a number or a
 *  flag wherever it is in a line (`violationOf` and `retentionOf` in ../runtime/trace.ts). So no runtime writes a line that is refused for `DEEP` (test/trace-runtime.ts) */
const DEEP = 100;
export function canonical(v: unknown, deep = 0): string {
  if (v === null || typeof v === "boolean" || typeof v === "string") return JSON.stringify(v);
  if (typeof v === "number") {
    if (!Number.isSafeInteger(v)) throw new TypeError(`${v} is no safe integer`);
    return String(v === 0 ? 0 : v);
  }
  if (typeof v !== "object") throw new TypeError(`a value of type ${typeof v}`);
  if (deep === DEEP) throw new TypeError(`more than ${DEEP} lists and objects, one in another`);
  if (Array.isArray(v)) return `[${v.map((x) => canonical(x, deep + 1)).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k], deep + 1)}`).join(",")}}`;
}
export const sha256 = (v: unknown): string => createHash("sha256").update(canonical(v), "utf8").digest("hex");

// ---- what an entry is made of, in form 1
//
// A line is any JSON value, and what the checker reads is never that value: it is what `ENTRY` makes of it, which has the parts that form 1 has, each of its type,
// and no other (2.6). Each function below takes any value and gives one of its type `T`, or says where it is none. The compiler asks for one for each part of
// `TraceEntry`, and that it gives the type that this part has. What comes before, `unread` and the rules of the line itself, takes any value too.

/** A value that is not what it should be, `at` the path to the part of it that is not */
class Amiss { constructor(readonly at: string) {} }
type Type<T> = (v: unknown, at: string) => T | Amiss;
type Parts<T> = { [K in keyof T]-?: Type<T[K]> };
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const one = <T>(is: (v: unknown) => v is T): Type<T> => (v, at) => (is(v) ? v : new Amiss(at));
const word = <const T extends Value>(...of: T[]): Type<T> => one((v): v is T => (of as unknown[]).includes(v));
const either = <A, B>(a: Type<A>, b: Type<B>): Type<A | B> => (v, at) => { const x = a(v, at); return x instanceof Amiss ? b(v, at) : x; };
const may = <T>(t: Type<T>): Type<T | undefined> => (v, at) => (v === undefined ? undefined : t(v, at));
const list = <T>(t: Type<T>): Type<T[]> => (v, at) => {
  if (!Array.isArray(v)) return new Amiss(at);
  const out: T[] = [];
  for (const [k, e] of v.entries()) { const x = t(e, `${at}[${k}]`); if (x instanceof Amiss) return x; out.push(x); }
  return out;
};
const pair = <A, B>(a: Type<A>, b: Type<B>): Type<[A, B]> => (v, at) => {
  if (!Array.isArray(v) || v.length !== 2) return new Amiss(at);
  const x = a(v[0], `${at}[0]`), y = b(v[1], `${at}[1]`);
  return x instanceof Amiss ? x : y instanceof Amiss ? y : [x, y];
};
/** an object of the parts `names`, each of them what `of` says. (A name may be any text, `__proto__` too: `fromEntries` makes a part of it) */
const object = (v: unknown, at: string, names: (v: object) => string[], of: (name: string) => Type<unknown>): object => {
  if (!isObject(v)) return new Amiss(at);
  const out: [string, unknown][] = [];
  for (const k of names(v)) { const x = of(k)(v[k], `${at}.${k}`); if (x instanceof Amiss) return x; if (x !== undefined) out.push([k, x]); }
  return Object.fromEntries(out);
};
const dict = <T>(t: Type<T>): Type<Record<string, T>> => (v, at) => object(v, at, Object.keys, () => t) as Record<string, T> | Amiss;
const record = <T extends object>(parts: Parts<T>): Type<T> => (v, at) => object(v, at, () => Object.keys(parts), (k) => parts[k as keyof T]) as T | Amiss;

const text = one((v) => typeof v === "string"), whole = one((v): v is number => Number.isSafeInteger(v)), count = one((v): v is number => Number.isSafeInteger(v) && (v as number) > 0), flag = one((v) => typeof v === "boolean"), yes = word(true), mark = word(1), none = word(null);
const value = one((v): v is Value => v === null || typeof v === "string" || typeof v === "number" || typeof v === "boolean"), any = one((_v): _v is unknown => true), texts = list(text), values = list(value), wholes = list(whole), key = may(value), instants = list(either(whole, none));
const ACT: { [T in TraceAct["type"]]: Parts<Extract<TraceAct, { type: T }>> } = {
  deliver: { type: word("deliver"), port: text, key, times: may(wholes), late: may(yes), lines: may(list(either(whole, text))) }, redeliver: { type: word("redeliver"), port: text, key },
  timer: { type: word("timer"), timer: text, key }, timeout: { type: word("timeout"), port: text, msg: text, key },
};
const isAct = (t: unknown): t is TraceAct["type"] => typeof t === "string" && Object.hasOwn(ACT, t);
const act: Type<TraceAct> = (v, at) => {
  if (!isObject(v) || !isAct(v.type)) return new Amiss(`${at}.type`);
  // (a word that another act has is none that a later version may have given to this one)
  const mine: object = ACT[v.type], other = Object.keys(v).find((k) => !Object.hasOwn(mine, k) && Object.values(ACT).some((o) => Object.hasOwn(o, k)));
  return other !== undefined ? new Amiss(`${at}.${other}`) : record(mine as Parts<TraceAct>)(v, at);
};
const OUTCOMES: TraceOutcome[] = ["received", "rejected", "discarded", "replayed", "refused", "dead_letter", "violation"];
const AFTER = record<After>({
  v: dict(either(value, either(values, list(pair(value, dict(value)))))), mv: texts, mon: list(either(whole, values)), goal: wholes, ik: key, now: may(whole), tm: may(instants), tc: may(list(instants)),
  // (of the conversations, only those that the component takes part in are there)
  cv: may(list(list(record<Mine>({ k: value, o: word<0 | 1>(1), mv: text, te: may(either(whole, none)) })))),
  dd: may(list(record<Ded>({ p: whole, k: value, id: whole, r: list(record<Msg>({ m: text, a: values, d: may(mark), id: may(whole), g: may(mark), l: may(mark) })) }))),
  px: may(list(record<Memo>({ n: text, a: values, r: flag }))), dk: may(record({ t: wholes, h: instants, ta: list(either(record({ c: whole, d: whole }), none)) })), tl: may(record({ h: wholes, r: wholes })),
});
const VIOLATION = record<TraceViolation>({ kind: text, property: may(text), message: may(text), where: may(text), code: may(text), values: may(dict(any)), copy: may(text), host: may(yes) });
const STEP = record<TraceStep>({
  act, message: may(record<TraceMessage>({ msg: text, values, id: may(text), key, delivery: may(count), enqueued: may(text) })), outcome: word(...OUTCOMES), reason: may(text), inferred: may(yes), violated: may(texts),
  events: list(record<Event>({ port: text, dir: word("?", "!", "~", "is", "@"), msg: text, values, key })), externals: list(record<Call>({ name: text, args: values, result: flag, memo: may(yes) })), now: may(whole), lines: may(wholes),
  sent: list(record<TraceSent>({ port: text, key, msg: text, values, id: text, ref: may(text), copy: may(yes), answers: may(record<NonNullable<TraceSent["answers"]>>({ id: may(text), enqueued: may(text), delivery: whole, stale: flag })) })),
  replies: may(list(record<TraceReply>({ port: text, key, msg: text, id: text, request: text }))), after: may(AFTER), violation: may(VIOLATION),
});
type Head = Pick<TraceEntry, "form" | "x" | "v" | "c" | "g" | "hprev" | "hstate" | "kind">;
/** What an entry of any form has: with these it has its place in the trace, and no more is read of one that this version does not know */
const HEAD: Parts<Head> = { form: whole, x: text, v: whole, c: text, g: whole, hprev: either(text, none), hstate: text, kind: text };
type Of<K extends keyof TraceEntry> = NonNullable<TraceEntry[K]>;
const ENTRY = record<TraceEntry>({
  ...HEAD, steps: may(list(STEP)), answered: may(list(record<Of<"answered">[number]>({ port: text, key, id: may(text), outcome: text, reason: may(text), code: may(text) }))),
  settles: may(record<Of<"settles">>({ queue: record<Of<"settles">["queue"]>({ port: text, conv: key }), keys: may(texts), ids: texts, how: word("taken", "lost", "unknown"), operator: may(record({ unit: text, reason: text, at: text })), rejected: may(texts), unread: may(yes) })), left: may(record<Of<"left">>({ keys: may(texts), ids: texts })),
  counted: may(list(record<Of<"counted">[number]>({ key: may(text), id: text }))), beyond: may(record({ id: text, copies: whole })), readings: may(any),
  losses: may(list(record<Of<"losses">[number]>({ port: text, key, id: may(text), n: whole, over: may(whole), finding: may(text) }))), first: may(texts), refusal: may(record({ steps: list(STEP), violation: VIOLATION })), breach: may(list(record({ id: text, breach: texts }))), notes: may(texts), short: may(yes), log: may(one((v): v is object => isObject(v))),
});

const KINDS = new Set(["delivery", "unit", "dead_letter", "timer", "timeout", "settlement", "observation", "refusal"]);
/** What this version does not know of the entry `e`, and can conclude nothing from, or null: of its parts, which may be anything, it reads the words alone that are there */
function unread(e: Head & Record<string, unknown>): Omit<Unread, "rest"> | null {
  const no = (code: Unread["code"], why: string): Omit<Unread, "rest"> => ({ k: "unread", code, x: e.x, v: e.v, why });
  if (e.form !== 1) return no("trace.newer_form", `the entry has the form ${e.form}, and this version reads form 1`);
  if (e.kind === "start") return no("trace.starts_later", "the trace of this instance starts after its first step, which this version does not check");
  if (e.kind === "log") return no("trace.newer_form", "the entry is a step whose message comes from a log that VIZ keeps, which this version does not check");
  if (!KINDS.has(e.kind)) return no("trace.newer_form", `this version does not know an entry of the kind ${JSON.stringify(e.kind)}`);
  if (e.short === true) return no("trace.not_kept", "the entry was written while no trace was kept, so its steps are not in it");
  const part = (v: unknown, k: string): unknown => (isObject(v) ? v[k] : undefined), all = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  for (const s of [...all(e.steps), ...all(part(e.refusal, "steps"))]) {
    const type = part(part(s, "act"), "type"), outcome = part(s, "outcome");
    if (typeof type === "string" && !isAct(type)) return no("trace.newer_form", `this version does not know a step of the act ${JSON.stringify(type)}`);
    if (typeof outcome === "string" && !(OUTCOMES as string[]).includes(outcome)) return no("trace.newer_form", `this version does not know a step of the outcome ${JSON.stringify(outcome)}`);
  }
  // (an error of the host's has any code that is published, and a later version may publish more)
  const failed = part(e.refusal, "violation"), code = part(failed, "code");
  if (part(failed, "host") === true && typeof code === "string" && !Object.hasOwn(RUNTIME, code)) return no("trace.newer_form", `this version does not know an error of the code ${JSON.stringify(code)}`);
  return null;
}

const names = (v: readonly string[]): boolean => new Set(v).size === v.length;
/** What an entry of each kind has for steps, and whether `e` has that: a dead letter that the next message of its queue showed comes with any delivery, before its step */
function kindFault(e: TraceEntry): string | null {
  const acts = (e.steps ?? []).map((s) => s.act.type), rest = acts.filter((a) => a !== "redeliver"), one = (type: string): boolean => acts.length === 1 && acts[0] === type;
  const ok = e.kind === "delivery" ? (acts.length ? rest.length <= 1 && rest.every((a) => a === "deliver") && acts.length <= 2 && (!rest.length || acts.at(-1) === "deliver") : !!e.answered) : e.kind === "unit" ? rest.every((a) => a === "deliver") && !!(acts.length || e.answered)
    : e.kind === "dead_letter" ? (acts.length ? one("redeliver") : !!e.answered) : e.kind === "timer" || e.kind === "timeout" ? one(e.kind) : e.kind === "refusal" ? acts.every((a) => a === "redeliver") : !acts.length;
  return ok && (e.kind === "settlement") === !!e.settles && (e.kind === "refusal") === !!e.refusal ? null : `an entry of the kind '${e.kind}' that has the steps or the words of another`;
}

/** The codes of an error that is of a value of the host's own, where the handler uses it: the error says the line, as one of the handler's does */
const AT_LINE = new Set(["runtime.not_opaque"]);
/** The entry that a line holds, or what makes it none of form 1: a part that is not of its type, or one that says what another excludes */
function entryOf(line: unknown): TraceEntry | string {
  const e = ENTRY(line, "");
  return e instanceof Amiss ? `the part '${e.at.slice(1)}' is not there, or is not as it is in form 1` : (shapeOf(e) ?? e);
}
function shapeOf(e: TraceEntry): string | null {
  const step = ({ act, message, outcome, violated, inferred }: TraceStep): string | null => {
    if ((act.type === "deliver" || act.type === "redeliver") && !message) return "a delivery without its message";
    if ((outcome === "dead_letter") !== (act.type === "redeliver")) return "a dead letter that is no step of the broker, or the reverse";
    return (violated || inferred) && (outcome !== "dead_letter" || violated?.length === 0) ? "a step with what only a dead letter has, or a dead letter that breaks no property by name" : null;
  };
  for (const s of e.steps ?? []) {
    const bad = step(s);
    if (bad) return bad;
    if (!s.after) return "a step without the state after it";
    if (s.outcome === "violation") return "a step that was kept, with the outcome of one that was refused";
    if ((s.act.type === "timer" || s.act.type === "timeout") && s.outcome !== "received") return "a step that no message starts, with the outcome of one";
  }
  if (e.refusal) {
    const { steps, violation: of } = e.refusal;
    if (!steps.length) return "a refusal without the step that it refuses";
    for (const [k, s] of steps.entries()) {
      const bad = step(s), last = k === steps.length - 1;
      if (bad) return bad;
      if (s.after) return "a step that was not kept, with the state after it";
      if ((s.outcome === "violation") !== last || (last ? canonical(s.violation ?? null) !== canonical(of) : s.violation)) return "a refusal whose last step is not the violation that it says, or that has another";
    }
    // (the property, the line and the handler's other words are the step function's: an error of the host's own has none of them, but one of a value that the host gave the handler)
    const { host, kind, property, where, code, copy } = of, dates = kind === "outside_date_range";
    if (host && ((kind !== "runtime_error" && !dates) || property !== undefined || (where !== undefined && !AT_LINE.has(code ?? "")))) return "a refusal for the host's own error that has what only the model's has";
    if (dates && (!host || code !== undefined || copy !== undefined)) return "a refusal for the range of the dates that is said to be of a step";
  }
  if (e.settles && (!e.settles.ids.length || !names(e.settles.ids))) return "a settlement of no message, or of one twice";
  if (e.left && !names(e.left.ids)) return "a message that is taken off twice";
  if (e.first && !names(e.first)) return "a message that is taken for the first time twice";
  if (e.breach?.length === 0 || e.answered?.length === 0) return "a list of breaches, or of deliveries that made no step, with nothing in it";
  return kindFault(e);
}

/** A message that an entry sent. `unit`: those of its commit that are settled together and that no later entry settled or took off: the ones to its queue, or it alone on a port with `redeliver`. `off`: what an entry did with it */
interface Sent { id: string; port: string; key?: Value; store: string; unit: Set<string>; off?: "settled" | "taken off" }
/** The key that a store has of the `n`-th message that entry `e` sent, from 1 */
const keyIn = (e: TraceEntry, n: number): string => `O:${e.v}:${e.c}:${n}`;
/** The name of the message that an entry of `entries` counts a copy of. The entry has the id that the message was first sent with, which is also that of each answer that a record gave again: the key in the store
 *  tells which of them it is, where there is a store, and its name is then the `ref` of that answer, as in `settles` and in `left` */
export function countedIn(entries: readonly TraceEntry[]): (c: { key?: string; id: string }) => string {
  const names = new Map<string, string>();
  if (entries.some((e) => e.counted?.some((c) => c.key !== undefined))) for (const e of entries) for (const [n, m] of (e.steps ?? []).flatMap((s) => s.sent).entries()) names.set(keyIn(e, n + 1), m.ref ?? m.id);
  return (c) => names.get(c.key ?? "") ?? c.id;
}
/** What an entry says of messages that earlier ones sent, or it did: each by its name (its `ref`, if it is an answer given again, or its id), and by the key that it has in the store, if there is one. `sent`: these
 *  messages, by name. `apart`: whether each message to a port is a unit of its own. `named`: the name of one that the entry counts a copy of */
function namesFault(e: TraceEntry, sent: Map<string, Sent>, durable: boolean, apart: (port: string) => boolean, named: ReturnType<typeof countedIn>): string | null {
  let n = 0;
  const units = new Map<string, Set<string>>();
  for (const s of e.steps ?? []) for (const m of s.sent) {
    const at = m.ref ?? m.id, queue = JSON.stringify(apart(m.port) ? n : [m.port, m.key ?? null]), unit = units.get(queue) ?? new Set();
    n++;
    if (sent.has(at)) continue;
    units.set(queue, unit.add(at));
    sent.set(at, { id: m.id, port: m.port, ...(m.key !== undefined ? { key: m.key } : {}), store: keyIn(e, n), unit });
  }
  const pairs = (what: string, ids: string[], keys: (string | undefined)[] | undefined): string | null => {
    if (!durable) return keys?.some((k) => k !== undefined) ? `${what} with keys of a store, which this runtime has not` : null;
    const k = ids.findIndex((id, j) => sent.get(id)!.store !== keys?.[j]);
    return keys?.length !== ids.length || k >= 0 ? `${what} of which the key in the store is not that of the message '${ids[Math.max(k, 0)]}'` : null;
  };
  const copies = (e.counted ?? []).map(named), never = [...(e.settles?.ids ?? []), ...(e.left?.ids ?? []), ...copies].find((id) => !sent.has(id));
  if (never !== undefined) return `the message '${never}', which no step sent`;
  const q = e.settles?.queue, other = e.settles?.ids.find((id) => { const m = sent.get(id)!; return q?.port !== m.port || (q.conv !== undefined && q.conv !== m.key); });
  if (other !== undefined) return `a settlement of the message '${other}' on another queue than the one it was sent to`;
  const first = e.first?.find((id) => !e.steps?.some((s) => s.outcome === "received" && s.message?.id === id));
  if (first !== undefined) return `'${first}' as a message that was taken for the first time, which no step of the entry took`;
  const no = (e.settles && pairs("a settlement", e.settles.ids, e.settles.keys)) ?? (e.left && pairs("a message taken off", e.left.ids, e.left.keys)) ?? (e.counted ? pairs("a copy", copies, e.counted.map((c) => c.key)) : null);
  if (no) return no;
  // (an entry that counts a copy comes before the message is handed over again, which is still to be settled)
  const copy = copies.findIndex((id, k) => sent.get(id)!.id !== e.counted![k].id || sent.get(id)!.off);
  if (copy >= 0) return `a copy of the message '${copies[copy]}', which ${sent.get(copies[copy])!.off ? `was ${sent.get(copies[copy])!.off} before` : "was first sent with another id"}`;
  // (a broker may still say what it did with an answer that a commit took off)
  for (const [off, ids] of [["settled", e.settles?.ids ?? []], ["taken off", e.left?.ids ?? []]] as const) for (const id of ids) {
    const m = sent.get(id)!;
    if (m.off && !(off === "settled" && m.off === "taken off" && apart(m.port))) return `the message '${id}' ${off}, which was ${m.off} before`;
    m.off = off;
    m.unit.delete(id);
  }
  if (!durable || !e.settles) return null;
  // (a store hands over what one commit sent to one queue as one unit, and its fate is that of all of them. In process each message has its own)
  const of = new Set(e.settles.ids.map((id) => sent.get(id)!.unit)), rest = [...of].flatMap((unit) => [...unit]);
  return of.size > 1 ? "a settlement of messages that were not sent together" : rest.length ? `a settlement of a part of what was sent together: '${rest[0]}' is left of it` : null;
}

export interface TraceFile { name: string; text: string }
/** Whether `line` is the first part of a header and not the whole of it (its keys are in order, as in every line) */
function headerPart(line: string): boolean {
  const first = '{"component":"';
  if (!first.startsWith(line) && !line.startsWith(first)) return false;
  try { JSON.parse(line); return false; } catch { return true; }
}

const HEADER = record<TraceHeader>({ "viz-trace": word(1), runtime: word("durable", "in-process"), store: may(text), service: text, component: text, generated: text, options: may(any) });
/** The header that a line holds, or what is wrong with it, where `first` is that of the trace */
function headerOf(v: unknown, first: TraceHeader | undefined): TraceHeader | string {
  if (!isObject(v) || v["viz-trace"] === undefined) return "the first line is not the header of a trace";
  if (v["viz-trace"] !== 1) return `the header is of the format ${JSON.stringify(v["viz-trace"])}, and this version reads format 1`;
  const h = HEADER(v, "");
  if (h instanceof Amiss) return `the header does not name its program and its runtime: its part '${h.at.slice(1)}' is not there, or is not as each header has it`;
  return first && (first.service !== h.service || first.component !== h.component || first.store !== h.store || first.runtime !== h.runtime) ? "the files are not of one program and one store" : h;
}

/** An entry as its line has it, whatever its form: `e`, what each has, and `entry`, where this version can read it */
interface Line { e: Head; entry?: TraceEntry; /** the hash of what the line holds beside its own `hstate` */ hash: () => string }
/**
 * Reads the files of one trace: each has its header, then an entry on each line; the last line of a file may be cut (a crash, 2.3) and is then
 * left out, and a file that a crash left without its header has no entries. W1: two entries of one key are one, and are equal. W2: the entries of an instance are its versions 1, 2, 3 and so on, each `hprev`
 * being the `hstate` of the one before; with `heads`, what the store has of each instance, the last entry is that. W3: no generation is less than
 * the one before it. W6: what an entry says of a message that was sent is of that one: its queue, and its key in the store, where a settlement is of all that is left of one unit (`apart`: whether each message to the port is one, as with
 * `redeliver`). W8: a breach's id has one content. An entry that this version cannot read is no fault of the trace (`unread`).
 */
export function readTrace(files: TraceFile[], apart: (port: string) => boolean, heads?: Map<string, { v: number; hstate: string } | null>): ReadTrace | Malformed {
  const bad = (rule: Malformed["rule"], why: string, at: Partial<Malformed> = {}): Malformed => ({ k: "malformed", rule, ...at, why });
  let header: TraceHeader | undefined;
  const cut: string[] = [], empty: string[] = [], byKey = new Map<string, string>(), all = new Map<string, Line[]>(), instances = new Map<string, TraceEntry[]>(), unreads = new Map<string, Unread>();
  for (const f of files) {
    // (the writer opens the file, then writes the header: a run that was stopped between the two leaves nothing, or a part of it)
    if (f.text === "" || (!f.text.includes("\n") && headerPart(f.text))) { empty.push(f.name); continue; }
    const lines = f.text.split("\n"), whole = lines.at(-1) === "";
    if (whole) lines.pop();
    const rows = lines.map((l, n) => { try { return { e: JSON.parse(l) as unknown, line: n + 1 }; } catch { return { e: undefined, line: n + 1 }; } });
    // (the files of two runs may have been put together as one: a header may come again, and the line before it is the last one of a file)
    const begins = (e: unknown): boolean => isObject(e) && e["viz-trace"] !== undefined;
    // (a line is whole when its end is there, and a last one without its end may still be: the writer syncs after it)
    const parsed = rows.filter(({ e }, n) => e !== undefined || !(n + 1 < rows.length ? begins(rows[n + 1].e) : !whole && n > 0));
    if (parsed.length < rows.length) cut.push(f.name);
    for (const [n, { e: read, line }] of parsed.entries()) {
      const at = { file: f.name, line };
      let text = "";
      // (a line that is no JSON has no text, and is none of what follows)
      try { if (read !== undefined) text = canonical(read); } catch (x) { return bad("form", `the line holds ${(x as Error).message}`, at); }
      if (!n || begins(read)) {
        const h = headerOf(read, header);
        if (typeof h === "string") return bad("form", h, at);
        header ??= h;
        continue;
      }
      const e = record(HEAD)(read, "");
      if (e instanceof Amiss || !isObject(read)) return bad("form", e instanceof Amiss && e.at ? `the line is not an entry: its part '${e.at.slice(1)}' is not there, or is not as each entry has it` : "the line is not an entry", at);
      const key = JSON.stringify([e.x, e.v, e.c]), had = byKey.get(key);
      if (had !== undefined) {
        if (had !== text) return bad("W1", "two entries of one commit differ", { ...at, x: e.x, v: e.v });
        continue;
      }
      byKey.set(key, text);
      // (the field and the kind are of one thing, which this version does not check, but one without the other is no entry of form 1)
      if (read.form === 1 && (e.kind === "log" ? !isObject(read.log) : KINDS.has(e.kind) && read.log !== undefined)) return bad("form", e.kind === "log" ? "an entry of the kind 'log' that does not say where in the log its message is" : `an entry of the kind '${e.kind}' with the place of a message in a log`, { ...at, x: e.x, v: e.v });
      const newer = unread({ ...read, ...e }), entry = newer ? undefined : entryOf(read);
      if (typeof entry === "string") return bad("form", entry, { ...at, x: e.x, v: e.v });
      if (newer) { const u = unreads.get(e.x); if (!u || e.v < u.v) unreads.set(e.x, { ...newer, rest: 0 }); }
      const es = all.get(e.x), one: Line = { e, entry, hash: () => { const { hstate: _h, ...rest } = read; return sha256(rest); } };
      if (es) es.push(one); else all.set(e.x, [one]);
    }
  }
  if (!files.length) return bad("form", "no file");
  const breaches = new Map<string, string>();
  for (const [x, es] of all) {
    es.sort((a, b) => a.e.v - b.e.v);
    // (up to the first entry that this version cannot read: of it, and of those after it, nothing is asked but what each entry has)
    const newer = unreads.get(x), read = es.flatMap(({ entry }) => (entry && (!newer || entry.v < newer.v) ? [entry] : [])), sent = new Map<string, Sent>(), named = countedIn(read);
    instances.set(x, read);
    if (newer) newer.rest = es.length - read.length;
    for (const [k, { e, hash }] of es.entries()) {
      const at = { x, v: e.v }, before = k ? es[k - 1].e : undefined;
      if (e.v !== k + 1) return bad("W2", e.v === before?.v ? `two commits have the version ${e.v}` : `the entry of version ${k + 1} is missing`, at);
      if (e.hprev !== (before?.hstate ?? null)) return bad("W2", `the state that the entry of version ${e.v} says it follows is not the one that version ${k} left`, at);
      // (an in-process trace has no store: the hash is of the entry itself)
      if (header!.runtime === "in-process" && e.hstate !== hash()) return bad("W2", "the hash of the entry is not that of what it holds", at);
      if (before && e.g < before.g) return bad("W3", `the entry is of the run ${e.g}, after one of the run ${before.g}`, at);
      if (k >= read.length) continue;
      const names = namesFault(read[k], sent, header!.runtime === "durable", apart, named);
      if (names) return bad("W6", names, at);
      for (const b of read[k].breach ?? []) {
        const t = canonical(b.breach), had = breaches.get(b.id);
        if (had !== undefined && had !== t) return bad("W8", `the breach ${b.id} has two contents`, at);
        breaches.set(b.id, t);
      }
    }
  }
  for (const [x, head] of heads ?? []) {
    const last = all.get(x)?.at(-1)?.e;
    if (!head) { if (last) return bad("W2", "the store does not hold this instance", { x, v: last.v }); continue; }
    if (last?.v !== head.v) return bad("W2", `the last entry is of version ${last?.v ?? 0}, and the store is at version ${head.v}`, { x, v: last?.v ?? 0 });
    if (last.hstate !== head.hstate) return bad("W2", "the state that the last entry left is not the one of the store", { x, v: last.v });
  }
  return { k: "ok", ...(header ? { header } : {}), instances, unread: unreads, cut, empty };
}
