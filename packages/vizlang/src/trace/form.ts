// The trace that a runtime writes (docs/design/item2-proof.md, section 2), as the trace checker reads it: the entries of
// form 1, and the rules of the trace's own form (2.4, W1 to W3 and W8). This file is the only place of the checker that
// knows how a trace is written, and it shares no code with the runtime, which writes it.
import { createHash } from "node:crypto";
import type { Call, Event } from "../run/step.js";
import type { Value } from "../lang/typecheck.js";

/** What the step function was given: a `deliver` has no `index` (the runtime does not know where the model's queue had the
 *  message), and the offsets that the step took (`times`, `late`, `lines`). `redeliver`: the broker gives a message up */
export type TraceAct =
  | { type: "deliver"; port: string; key?: Value; times?: number[]; late?: true; lines?: (number | string)[] }
  | { type: "redeliver"; port: string; key?: Value }
  | { type: "timer"; timer: string; key?: Value }
  | { type: "timeout"; port: string; msg: string; key?: Value };
export interface TraceMessage { msg: string; values: Value[]; id?: string; key?: Value }
/** A message that the step put on a queue from the component. A replay's copy has `copy` and a `ref` of its own */
export interface TraceSent { port: string; key?: Value; msg: string; values: Value[]; id: string; ref?: string; copy?: true }
/** A reply on a port with request clauses: it is in the events, and in no queue */
export interface TraceReply { port: string; key?: Value; msg: string; id: string; request: string }
/** `host`: no step of the model gives it. `copy`: the message refused is a copy that no `dup` is left for */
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
  settles?: { ids: string[]; how: "taken" | "lost" | "unknown"; operator?: { reason: string; at: string } };
  left?: { ids: string[] };
  counted?: { id: string }[];
  refusal?: { steps: TraceStep[]; violation: TraceViolation };
  breach?: { id: string; breach: string[] }[];
  notes?: string[];
  short?: true;
}
export interface TraceHeader { "viz-trace": 1; runtime: "durable" | "in-process"; store?: string; service: string; component: string; generated: string; options?: unknown }

/** What is wrong with the trace's own form: `rule` is that of 2.4, or `form` where a line is no entry. */
export interface Malformed { k: "malformed"; rule: "form" | "W1" | "W2" | "W3" | "W8"; file?: string; line?: number; x?: string; v?: number; why: string }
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
const OUTCOMES = new Set(["received", "rejected", "discarded", "replayed", "refused", "dead_letter", "violation"]);

/** What this version does not know of entry `e`, and can conclude nothing from, or null. */
function unread(e: TraceEntry): Unread | null {
  const no = (code: Unread["code"], why: string): Unread => ({ k: "unread", code, x: e.x, v: e.v, why });
  if (e.form !== 1) return no("trace.newer_form", `the entry has the form ${JSON.stringify(e.form) ?? "of no number"}, and this version reads form 1`);
  if (e.kind === "start") return no("trace.starts_later", "the trace of this instance starts after its first step, which this version does not check");
  if (e.kind === "log" || (e as { log?: unknown }).log !== undefined) return no("trace.newer_form", "the entry is a step whose message comes from a log that VIZ keeps, which this version does not check");
  if (!KINDS.has(e.kind)) return no("trace.newer_form", `this version does not know an entry of the kind ${JSON.stringify(e.kind)}`);
  if (e.short) return no("trace.not_kept", "the entry was written while no trace was kept, so its steps are not in it");
  for (const s of [...(e.steps ?? []), ...(e.refusal?.steps ?? [])]) {
    if (!ACTS.has(s.act?.type)) return no("trace.newer_form", `this version does not know a step of the act ${JSON.stringify(s.act?.type)}`);
    if (!OUTCOMES.has(s.outcome)) return no("trace.newer_form", `this version does not know a step of the outcome ${JSON.stringify(s.outcome)}`);
  }
  return null;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const texts = (v: unknown): boolean => Array.isArray(v) && v.every((x) => typeof x === "string");
/** Whether the parts of `e` that the checker reads have the types of form 1: where it says what is not, a field of an entry is damaged. */
function shapeOf(e: TraceEntry): string | null {
  const message = (m: unknown): boolean => isObject(m) && typeof m.msg === "string" && Array.isArray(m.values) && (m.id === undefined || typeof m.id === "string");
  const event = (m: unknown): boolean => isObject(m) && typeof m.msg === "string" && typeof m.port === "string" && typeof m.dir === "string" && Array.isArray(m.values);
  const step = (s: unknown): string | null => {
    if (!isObject(s) || !isObject(s.act)) return "a step without its act";
    const a = s.act;
    if (a.type === "timer" ? typeof a.timer !== "string" : typeof a.port !== "string") return "a step whose act names no port and no timer";
    if (a.type === "timeout" && typeof a.msg !== "string") return "a timeout without its message";
    if ((a.type === "deliver" || a.type === "redeliver") && !message(s.message)) return "a delivery without its message";
    for (const list of ["times", "lines"] as const) if (a[list] !== undefined && !Array.isArray(a[list])) return `an act whose '${list}' is no list`;
    if (!Array.isArray(s.events) || !s.events.every(event)) return "a step without its events";
    if (!Array.isArray(s.externals) || !s.externals.every((c) => isObject(c) && typeof c.name === "string" && Array.isArray(c.args))) return "a step without the answers of its externals";
    if (!Array.isArray(s.sent) || !s.sent.every((m) => message(m) && typeof (m as { port?: unknown }).port === "string" && typeof (m as { id?: unknown }).id === "string")) return "a step without what it sent";
    if (s.now !== undefined && !Number.isSafeInteger(s.now)) return "a step whose instant is no whole number";
    if (s.lines !== undefined && (!Array.isArray(s.lines) || !s.lines.every((x) => Number.isSafeInteger(x)))) return "a step whose readings are no whole numbers";
    return null;
  };
  for (const s of (e.steps ?? []) as unknown[]) {
    const bad = step(s);
    if (bad) return bad;
    if (!isObject((s as TraceStep).after)) return "a step without the state after it";
    if ((s as TraceStep).outcome === "violation") return "a step that was kept, with the outcome of one that was refused";
    if (((s as TraceStep).outcome === "dead_letter") !== ((s as TraceStep).act.type === "redeliver")) return "a dead letter that is no step of the broker, or the reverse";
  }
  if (e.kind === "refusal" || e.refusal) {
    if (!isObject(e.refusal) || !Array.isArray(e.refusal.steps) || !isObject(e.refusal.violation) || typeof e.refusal.violation.kind !== "string") return "a refusal without its steps and its violation";
    for (const s of e.refusal.steps as unknown[]) { const bad = step(s); if (bad) return bad; }
  }
  if (e.kind === "settlement" || e.settles) if (!isObject(e.settles) || !texts(e.settles.ids) || !["taken", "lost", "unknown"].includes(e.settles.how)) return "a settlement without its messages or their fate";
  if (e.left !== undefined && (!isObject(e.left) || !texts(e.left.ids))) return "messages taken off without their ids";
  if (e.counted !== undefined && (!Array.isArray(e.counted) || !e.counted.every((c) => isObject(c) && typeof c.id === "string"))) return "copies counted without their ids";
  if (e.breach !== undefined && (!Array.isArray(e.breach) || !e.breach.every((b) => isObject(b) && typeof b.id === "string" && texts(b.breach)))) return "a breach without its id or its text";
  if (e.notes !== undefined && !texts(e.notes)) return "notices that are no texts";
  return null;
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
 * the one before it. W8: a breach's id has one content. An entry that this version cannot read is no fault of the trace (`unread`).
 */
export function readTrace(files: TraceFile[], heads?: Map<string, { v: number; hstate: string } | null>): ReadTrace | Malformed {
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
    for (const [k, e] of es.entries()) {
      const at = { x, v: e.v };
      if (e.v !== k + 1) return bad("W2", e.v === es[k - 1]?.v ? `two commits have the version ${e.v}` : `the entry of version ${k + 1} is missing`, at);
      if (e.hprev !== (k ? es[k - 1].hstate : null)) return bad("W2", `the state that the entry of version ${e.v} says it follows is not the one that version ${k} left`, at);
      // (an in-process trace has no store: the hash is of the entry itself)
      if (header!.runtime === "in-process") { const { hstate, ...rest } = e; if (hstate !== sha256(rest)) return bad("W2", "the hash of the entry is not that of what it holds", at); }
      if (k && e.g < es[k - 1].g) return bad("W3", `the entry is of the run ${e.g}, after one of the run ${es[k - 1].g}`, at);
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
