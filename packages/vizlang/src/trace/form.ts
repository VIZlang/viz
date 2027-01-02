// The trace that a runtime writes (docs/design/item2-proof.md, section 2), as the trace checker reads it: the entries of
// form 1, and the rules of the trace's own form (2.4: W1 to W3, W6 and W8). This file is the only place of the checker that
// knows how a trace is written, and it shares no code with the runtime, which writes it.
import { createHash } from "node:crypto";
import { RUNTIME } from "../codes/runtime.js";
import type { Call, Event } from "../run/step.js";
import type { Value } from "../lang/typecheck.js";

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
export interface TraceStep {
  act: TraceAct; message?: TraceMessage; outcome: TraceOutcome; reason?: string; inferred?: true;
  /** the properties that a dead letter broke */
  violated?: string[];
  events: Event[]; externals: Call[];
  /** the step's instant, and each counter's reading from its first one */
  now?: number; lines?: number[];
  sent: TraceSent[]; replies?: TraceReply[];
  /** the component part after the step */
  after?: Record<string, unknown>;
  violation?: TraceViolation;
}
export interface TraceEntry {
  form: number; x: string; v: number; c: string; g: number; hprev: string | null; hstate: string;
  kind: string;
  steps?: TraceStep[];
  /** the deliveries that made no step */
  answered?: { port: string; key?: Value; id?: string; outcome: string }[];
  settles?: { queue: { port: string; conv?: Value }; keys?: string[]; ids: string[]; how: "taken" | "lost" | "unknown"; operator?: { reason: string; at: string } };
  left?: { keys?: string[]; ids: string[] };
  /** the messages that the runtime hands over again, each by the id that it was first sent with (`countedIn`) */
  counted?: { key?: string; id: string }[];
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
/** What this version cannot read, in a trace that may be right: nothing is concluded from it. */
export interface Unread { k: "unread"; code: "trace.newer_form" | "trace.starts_later" | "trace.not_kept"; x: string; v: number; why: string }
export interface ReadTrace {
  k: "ok";
  /** none where every file was cut before its own was whole */
  header?: TraceHeader;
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

/** The canonical JSON of the store (section 2.2): keys in order, no spaces, whole numbers only. */
export function canonical(v: unknown): string {
  if (v === null || typeof v === "boolean" || typeof v === "string") return JSON.stringify(v);
  if (typeof v === "number") {
    if (!Number.isSafeInteger(v)) throw new TypeError(`${v} is no safe integer`);
    return String(v === 0 ? 0 : v);
  }
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (typeof v !== "object") throw new TypeError(`a value of type ${typeof v}`);
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`;
}
export const sha256 = (v: unknown): string => createHash("sha256").update(canonical(v), "utf8").digest("hex");

const KINDS = new Set(["delivery", "unit", "dead_letter", "timer", "timeout", "settlement", "observation", "refusal"]);
const ACTS = new Set(["deliver", "redeliver", "timer", "timeout"]);
/** what an act says besides its key, and those that have it */
const WORDS: Record<string, string[]> = { port: ["deliver", "redeliver", "timeout"], msg: ["timeout"], timer: ["timer"], times: ["deliver"], lines: ["deliver"], late: ["deliver"] };
const OUTCOMES = new Set(["received", "rejected", "discarded", "replayed", "refused", "dead_letter", "violation"]);

/** What this version does not know of entry `e`, and can conclude nothing from, or null. */
function unread(e: TraceEntry): Unread | null {
  const no = (code: Unread["code"], why: string): Unread => ({ k: "unread", code, x: e.x, v: e.v, why });
  if (e.form !== 1) return no("trace.newer_form", `the entry has the form ${JSON.stringify(e.form) ?? "of no number"}, and this version reads form 1`);
  if (e.kind === "start") return no("trace.starts_later", "the trace of this instance starts after its first step, which this version does not check");
  if (e.kind === "log") return no("trace.newer_form", "the entry is a step whose message comes from a log that VIZ keeps, which this version does not check");
  if (!KINDS.has(e.kind)) return no("trace.newer_form", `this version does not know an entry of the kind ${JSON.stringify(e.kind)}`);
  if (e.short) return no("trace.not_kept", "the entry was written while no trace was kept, so its steps are not in it");
  for (const s of [...(e.steps ?? []), ...(e.refusal?.steps ?? [])]) {
    if (!ACTS.has(s.act?.type)) return no("trace.newer_form", `this version does not know a step of the act ${JSON.stringify(s.act?.type)}`);
    if (!OUTCOMES.has(s.outcome)) return no("trace.newer_form", `this version does not know a step of the outcome ${JSON.stringify(s.outcome)}`);
  }
  // (an error of the host's has any code that is published, and a later version may publish more)
  const { host, code } = e.refusal?.violation ?? {};
  if (host && code !== undefined && !Object.hasOwn(RUNTIME, code)) return no("trace.newer_form", `this version does not know an error of the code ${JSON.stringify(code)}`);
  return null;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const texts = (v: unknown): boolean => Array.isArray(v) && v.every((x) => typeof x === "string");
const names = (v: unknown): boolean => texts(v) && new Set(v as string[]).size === (v as string[]).length;
/** The part of the state after a step that is not of the type it has in form 1, or null */
function stateFault(a: Record<string, unknown>): string | null {
  const list = (v: unknown, f: (x: unknown) => boolean): boolean => Array.isArray(v) && v.every(f), word = (v: unknown): boolean => typeof v === "string", whole = (v: unknown): boolean => Number.isSafeInteger(v), any = (): boolean => true;
  const parts: [name: string, needed: boolean, is: (v: unknown) => boolean][] = [
    ["v", true, isObject], ["mv", true, (v) => list(v, word)], ["mon", true, (v) => list(v, any)], ["goal", true, (v) => list(v, whole)],
    ["cv", false, (v) => list(v, (cs) => list(cs, (c) => isObject(c) && c.k !== undefined && c.o === 1 && word(c.mv)))],
    ["dd", false, (v) => list(v, (r) => isObject(r) && whole(r.p) && r.k !== undefined && whole(r.id) && list(r.r, (m) => isObject(m) && word(m.m) && Array.isArray(m.a)))],
    ["px", false, (v) => list(v, (m) => isObject(m) && word(m.n) && Array.isArray(m.a) && typeof m.r === "boolean")],
    ["now", false, whole], ["tm", false, (v) => list(v, any)], ["tc", false, (v) => list(v, any)],
    ["dk", false, (v) => isObject(v) && list(v.t, whole) && list(v.h, any) && list(v.ta, any)], ["tl", false, (v) => isObject(v) && list(v.h, whole) && list(v.r, whole)],
  ];
  return parts.find(([name, needed, is]) => (a[name] === undefined ? needed : !is(a[name])))?.[0] ?? null;
}
/** What an entry of each kind has for steps, and whether `e` has that: a dead letter that the next message of its queue showed comes with any delivery, before its step */
function kindFault(e: TraceEntry): string | null {
  const acts = (e.steps ?? []).map((s) => s.act.type), rest = acts.filter((a) => a !== "redeliver"), one = (type: string): boolean => acts.length === 1 && acts[0] === type;
  const ok = e.kind === "delivery" ? (acts.length ? rest.length <= 1 && rest.every((a) => a === "deliver") && acts.length <= 2 && (!rest.length || acts.at(-1) === "deliver") : !!e.answered) : e.kind === "unit" ? rest.every((a) => a === "deliver") && !!(acts.length || e.answered)
    : e.kind === "dead_letter" ? (acts.length ? one("redeliver") : !!e.answered) : e.kind === "timer" || e.kind === "timeout" ? one(e.kind) : e.kind === "refusal" ? acts.every((a) => a === "redeliver") : !acts.length;
  return ok && (e.kind === "settlement") === !!e.settles && (e.kind === "refusal") === !!e.refusal ? null : `an entry of the kind '${e.kind}' that has the steps or the words of another`;
}

/** Whether the parts of `e` that the checker reads have the types of form 1: where it says what is not, a field of an entry is damaged. */
function shapeOf(e: TraceEntry): string | null {
  const text = (v: unknown): boolean => v === undefined || typeof v === "string", count = (v: unknown): boolean => v === undefined || (Number.isSafeInteger(v) && (v as number) > 0);
  const message = (m: unknown): boolean => isObject(m) && typeof m.msg === "string" && Array.isArray(m.values) && text(m.id) && count(m.delivery) && text(m.enqueued);
  const event = (m: unknown): boolean => isObject(m) && typeof m.msg === "string" && typeof m.port === "string" && typeof m.dir === "string" && Array.isArray(m.values);
  const step = (s: unknown): string | null => {
    if (!isObject(s) || !isObject(s.act)) return "a step without its act";
    const a = s.act;
    if (a.type === "timer" ? typeof a.timer !== "string" : typeof a.port !== "string") return "a step whose act names no port and no timer";
    const word = Object.keys(WORDS).find((w) => a[w] !== undefined && !WORDS[w].includes(String(a.type)));
    if (word) return `a step of the act '${String(a.type)}' with '${word}', which another act has`;
    if (a.type === "timeout" && typeof a.msg !== "string") return "a timeout without its message";
    if ((a.type === "deliver" || a.type === "redeliver") && !message(s.message)) return "a delivery without its message";
    for (const list of ["times", "lines"] as const) if (a[list] !== undefined && !Array.isArray(a[list])) return `an act whose '${list}' is no list`;
    const { outcome, violated, inferred } = s as unknown as TraceStep;
    if ((outcome === "dead_letter") !== (a.type === "redeliver")) return "a dead letter that is no step of the broker, or the reverse";
    if ((violated !== undefined || inferred !== undefined) && (outcome !== "dead_letter" || (violated !== undefined && (!texts(violated) || !violated.length)) || (inferred ?? true) !== true)) return "a step with what only a dead letter has, or a dead letter that breaks no property by name";
    if (!Array.isArray(s.events) || !s.events.every(event)) return "a step without its events";
    if (!Array.isArray(s.externals) || !s.externals.every((c) => isObject(c) && typeof c.name === "string" && Array.isArray(c.args) && typeof c.result === "boolean")) return "a step without the answers of its externals";
    if (!Array.isArray(s.sent) || !s.sent.every((m) => message(m) && typeof (m as { port?: unknown }).port === "string" && typeof (m as { id?: unknown }).id === "string")) return "a step without what it sent";
    if (s.replies !== undefined && (!Array.isArray(s.replies) || !s.replies.every((m) => isObject(m) && [m.port, m.msg, m.id, m.request].every((x) => typeof x === "string")))) return "a reply without its port, its message, its id or its request";
    if (s.now !== undefined && !Number.isSafeInteger(s.now)) return "a step whose instant is no whole number";
    if (s.lines !== undefined && (!Array.isArray(s.lines) || !s.lines.every((x) => Number.isSafeInteger(x)))) return "a step whose readings are no whole numbers";
    return null;
  };
  for (const s of (e.steps ?? []) as unknown[]) {
    const bad = step(s);
    if (bad) return bad;
    const { after } = s as TraceStep;
    if (!isObject(after)) return "a step without the state after it";
    const part = stateFault(after);
    if (part) return `the state after a step, of which the part '${part}' is not as it is in form 1`;
    if ((s as TraceStep).outcome === "violation") return "a step that was kept, with the outcome of one that was refused";
    const { outcome, act } = s as TraceStep;
    if ((act.type === "timer" || act.type === "timeout") && outcome !== "received") return "a step that no message starts, with the outcome of one";
  }
  if (e.kind === "refusal" || e.refusal) {
    if (!isObject(e.refusal) || !Array.isArray(e.refusal.steps) || !e.refusal.steps.length || !isObject(e.refusal.violation) || typeof e.refusal.violation.kind !== "string") return "a refusal without its steps and its violation";
    for (const [k, s] of (e.refusal.steps as unknown[]).entries()) {
      const bad = step(s), { after, outcome, violation } = s as TraceStep, last = k === e.refusal.steps.length - 1;
      if (bad) return bad;
      if (after !== undefined) return "a step that was not kept, with the state after it";
      if ((outcome === "violation") !== last || (last ? canonical(violation ?? null) !== canonical(e.refusal.violation) : violation !== undefined)) return "a refusal whose last step is not the violation that it says, or that has another";
    }
    // (the property, the line and the handler's other words are the step function's: an error of the host's own has none of them)
    const { host, kind, property, where, code, copy } = e.refusal.violation, dates = kind === "outside_date_range";
    if (host !== undefined && (host !== true || (kind !== "runtime_error" && !dates) || property !== undefined || where !== undefined)) return "a refusal for the host's own error that has what only the model's has";
    if (dates && (!host || code !== undefined || copy !== undefined)) return "a refusal for the range of the dates that is said to be of a step";
  }
  if (e.kind === "settlement" || e.settles) if (!isObject(e.settles) || !isObject(e.settles.queue) || typeof e.settles.queue.port !== "string" || !names(e.settles.ids) || !e.settles.ids.length || !["taken", "lost", "unknown"].includes(e.settles.how)) return "a settlement without its queue, its messages or their fate";
  if (e.left !== undefined && (!isObject(e.left) || !names(e.left.ids))) return "messages taken off without their ids";
  if (e.counted !== undefined && (!Array.isArray(e.counted) || !e.counted.every((c) => isObject(c) && typeof c.id === "string"))) return "copies counted without their ids";
  if (e.breach !== undefined && (!Array.isArray(e.breach) || !e.breach.length || !e.breach.every((b) => isObject(b) && typeof b.id === "string" && texts(b.breach)))) return "a breach without its id or its text";
  if (e.first !== undefined && !names(e.first)) return "messages taken for the first time that are no ids, or are there twice";
  if (e.notes !== undefined && !texts(e.notes)) return "notices that are no texts";
  if (e.answered !== undefined && (!Array.isArray(e.answered) || !e.answered.length || !e.answered.every((a) => isObject(a) && typeof a.port === "string" && typeof a.outcome === "string" && text(a.id)))) return "a delivery that made no step, without its port or its answer";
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

/** What is wrong with the header `h`, where `first` is that of the trace */
function headerFault(h: unknown, first: TraceHeader | undefined): string | null {
  if (!isObject(h) || h["viz-trace"] === undefined) return "the first line is not the header of a trace";
  if (h["viz-trace"] !== 1) return `the header is of the format ${JSON.stringify(h["viz-trace"])}, and this version reads format 1`;
  if (typeof h.service !== "string" || typeof h.component !== "string" || (h.runtime !== "durable" && h.runtime !== "in-process")) return "the header does not name its program and its runtime";
  if (first && (first.service !== h.service || first.component !== h.component || first.store !== h.store || first.runtime !== h.runtime)) return "the files are not of one program and one store";
  return null;
}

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
  const cut: string[] = [], empty: string[] = [], byKey = new Map<string, string>(), instances = new Map<string, TraceEntry[]>(), unreads = new Map<string, Unread>();
  for (const f of files) {
    // (the writer opens the file, then writes the header: a run that was stopped between the two leaves nothing, or a part of it)
    if (f.text === "" || (!f.text.includes("\n") && headerPart(f.text))) { empty.push(f.name); continue; }
    const lines = f.text.split("\n"), whole = lines.at(-1) === "";
    if (whole) lines.pop();
    const all = lines.map((l, n) => { try { return { e: JSON.parse(l) as unknown, line: n + 1 }; } catch { return { e: undefined, line: n + 1 }; } });
    // (the files of two runs may have been put together as one: a header may come again, and the line before it is the last one of a file)
    const begins = (e: unknown): boolean => isObject(e) && e["viz-trace"] !== undefined;
    // (a line is whole when its end is there, and a last one without its end may still be: the writer syncs after it)
    const parsed = all.filter(({ e }, n) => e !== undefined || !(n + 1 < all.length ? begins(all[n + 1].e) : !whole && n > 0));
    if (parsed.length < all.length) cut.push(f.name);
    for (const [n, { e: read, line }] of parsed.entries()) {
      const e = read as TraceEntry, at = { file: f.name, line };
      if (!n || begins(e)) {
        const no = headerFault(e, header);
        if (no) return bad("form", no, at);
        header ??= e as unknown as TraceHeader;
        continue;
      }
      if (!isObject(e) || typeof e.x !== "string" || !Number.isSafeInteger(e.v) || typeof e.c !== "string" || typeof e.kind !== "string") return bad("form", "the line is not an entry", at);
      const key = JSON.stringify([e.x, e.v, e.c]);
      let text: string;
      try { text = canonical(e); } catch (x) { return bad("form", `the entry holds ${(x as Error).message}`, { ...at, x: e.x, v: e.v }); }
      const had = byKey.get(key);
      if (had !== undefined) {
        if (had !== text) return bad("W1", "two entries of one commit differ", { ...at, x: e.x, v: e.v });
        continue;
      }
      byKey.set(key, text);
      // (the field and the kind are of one thing, which this version does not check, but one without the other is no entry of form 1)
      if (e.form === 1 && (e.kind === "log" ? !isObject(e.log) : KINDS.has(e.kind) && e.log !== undefined)) return bad("form", e.kind === "log" ? "an entry of the kind 'log' that does not say where in the log its message is" : `an entry of the kind '${e.kind}' with the place of a message in a log`, { ...at, x: e.x, v: e.v });
      const no = unread(e);
      if (no) { const u = unreads.get(e.x); if (!u || e.v < u.v) unreads.set(e.x, no); }
      else {
        const shape = shapeOf(e);
        if (shape) return bad("form", shape, { ...at, x: e.x, v: e.v });
      }
      const es = instances.get(e.x);
      if (es) es.push(e); else instances.set(e.x, [e]);
    }
  }
  if (!files.length) return bad("form", "no file");
  const breaches = new Map<string, string>();
  for (const [x, es] of instances) {
    es.sort((a, b) => a.v - b.v);
    // (up to the first entry that this version cannot read)
    const sent = new Map<string, Sent>(), read = unreads.get(x)?.v ?? Infinity, named = countedIn(es.filter((e) => e.v < read));
    for (const [k, e] of es.entries()) {
      const at = { x, v: e.v };
      if (e.v !== k + 1) return bad("W2", e.v === es[k - 1]?.v ? `two commits have the version ${e.v}` : `the entry of version ${k + 1} is missing`, at);
      if (e.hprev !== (k ? es[k - 1].hstate : null)) return bad("W2", `the state that the entry of version ${e.v} says it follows is not the one that version ${k} left`, at);
      // (an in-process trace has no store: the hash is of the entry itself)
      if (header!.runtime === "in-process") { const { hstate, ...rest } = e; if (hstate !== sha256(rest)) return bad("W2", "the hash of the entry is not that of what it holds", at); }
      if (k && e.g < es[k - 1].g) return bad("W3", `the entry is of the run ${e.g}, after one of the run ${es[k - 1].g}`, at);
      const names = e.v < read ? namesFault(e, sent, header!.runtime === "durable", apart, named) : null;
      if (names) return bad("W6", names, at);
      for (const b of e.breach ?? []) {
        const t = canonical(b.breach), had = breaches.get(b.id);
        if (had !== undefined && had !== t) return bad("W8", `the breach ${b.id} has two contents`, at);
        breaches.set(b.id, t);
      }
    }
  }
  for (const [x, head] of heads ?? []) {
    const last = instances.get(x)?.at(-1);
    if (!head) { if (last) return bad("W2", "the store does not hold this instance", { x, v: last.v }); continue; }
    if (last?.v !== head.v) return bad("W2", `the last entry is of version ${last?.v ?? 0}, and the store is at version ${head.v}`, { x, v: last?.v ?? 0 });
    if (last.hstate !== head.hstate) return bad("W2", "the state that the last entry left is not the one of the store", { x, v: last.v });
  }
  return { k: "ok", ...(header ? { header } : {}), instances, unread: unreads, cut, empty };
}
