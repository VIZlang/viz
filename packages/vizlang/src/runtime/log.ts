// The log of a run (docs/design/item2-proof.md section 2, milestone M6b): the entry of a step (2.2), the export file and
// its header (2.3), the sink of the 0.1 runtime (Q4 (c)), and the rules of the log's own form, W1 to W8 (2.4), as a
// library. The durable runtime writes each entry in the `trace` of its commit record, in the transaction of the commit,
// and its exporter appends the entries to the export file before the deletion rule's clause D3 lets a record go; the
// 0.1 runtime writes each entry to its sink, synced, before any effect of its step.
//
// Values are written in the model's form, the form `Semantics.step` reads and gives: a date as its unit number, an
// ordered value as its exact decimal text, an instant or a timeline value of a message as the runtime holds it, with
// the step's offsets in its `act` (a choice where the design says "the trace form": the store's canonical JSON takes
// no fraction, which the trace form of an ordered value may hold, and the checker replays the step function on them).
//
// `stepOf` is internal: the durable runtime registers there the options object it gives the 0.1 runtime, to be told
// each step's entry; this module is reached by no export path of the package but through ./index.ts, which exports
// `logFile` and the types only.
import fs from "node:fs";
import path from "node:path";
import { canonical, sha256, type Json } from "./store/canonical.js";
import { stateHash } from "./store/rule.js";
import type { CommitRecord, StateRecord } from "./store/types.js";
import { Semantics, type Call, type Event, type State } from "../run/step.js";
import type { Value } from "../lang/typecheck.js";

/** The act of a step (the trace format's, item2-proof.md 2.2): a `deliver` with no `index` (the runtime does not know
 *  where the model's queue had the message), with the offsets the step function took (`times`, `late`, `lines`). */
export type LogAct =
  | { type: "deliver"; port: string; key?: Value; times?: number[]; late?: true; lines?: (number | string)[] }
  | { type: "timer"; timer: string; key?: Value }
  | { type: "timeout"; port: string; msg: string; key?: Value };
/** The message a `deliver` took: its name, values, id and conversation key. */
export interface LogMessage { msg: string; values: Value[]; id?: string; key?: Value }
/** A message the step appended to a queue from the component; a replay's copy has `copy` and its own `ref` (F1). */
export interface LogSent { port: string; key?: Value; msg: string; values: Value[]; id: string; ref?: string; copy?: true }
/** A violation, as the runtime reports it. */
export interface LogViolation { kind: string; property?: string; message?: string; where?: string; code?: string; values?: Record<string, unknown> }
/** One step (2.2): what it read (the message, the externals' answers, the instant, the counters' readings) and what it
 *  produced (an outcome, events, the messages sent, and the component part after it). */
export interface LogStep {
  act: LogAct;
  message?: LogMessage;
  outcome: "received" | "rejected" | "discarded" | "replayed" | "refused" | "violation" | "deferred";
  /** for a rejection: `protocol`, `late` or `window` (W7) */
  reason?: string;
  events: Event[];
  externals: Call[];
  now?: number;
  /** each counter's reading from its first reading (F6b) */
  lines?: number[];
  sent: LogSent[];
  /** the component part after the step (`componentPart`); none in a refusal */
  after?: Json;
  violation?: LogViolation;
}
export type EntryKind = "delivery" | "unit" | "timer" | "timeout" | "settlement" | "observation" | "refusal";
/** One entry of the log (2.2): the fields of the commit record (`x`, `v`, `c`, `g`, `hprev`, `hstate`) and its trace. */
export interface LogEntry {
  x: string; v: number; c: string; g: number; hprev: string | null; hstate: string;
  kind: EntryKind;
  steps?: LogStep[];
  /** a settlement: the queue, the outbox keys it settles (none in a 0.1 log), the ids (a copy's `ref`), the fate */
  settles?: { queue?: Json; keys?: string[]; ids: string[]; how: "taken" | "lost" };
  /** the copies an observation commit counted before a hand-off again (Theorem 1'): each copy's outbox key and id */
  counted?: { key: string; id: string }[];
  /** an observation commit: the monitors' data (no counter of the model) */
  readings?: Json;
  /** a refused step (Q3): its step(s) with no `after`, and the violation */
  refusal?: { steps: LogStep[]; violation?: LogViolation };
  /** the breaches the commit recorded, each with its id (PO11 restated) */
  breach?: { id: string; breach: string[] }[];
  /** the ids of a commit's first takes on a keyed `provides` port without `dedup` whose queues may be reordered (read
   *  back by `firstTake`); kept as written, and no W-rule reads it. An entry may carry other fields: none is refused */
  first?: string[];
}
/** The first line of an export file or of a 0.1 runtime's log (2.3). */
export interface LogHeader { "viz-log": 1; runtime: "durable" | "0.1"; store?: string; service: string; component: string; generated: string; options: Json }

/** The component part of a state (item2-proof.md 3.1): durable-proof.md 4.1's without the queues from the component,
 *  and without the environment part (the queues to the component, the peers' protocol states, the clients' last
 *  messages, the fault budgets), of the state and of each conversation; its `dedup` records are those the model keeps
 *  (L0-F4: of the client's last message, `last`, and of the message a broker may redeliver, `rd`, while its
 *  conversation lives). The runtime's other records are its memory of the network-copy assumption (Q10, L9a), no part
 *  of the model's state: dropping one, by count or by age, changes no component part. */
export function componentPart(s: State, sem: Semantics): Json {
  const { ci: _ci, co: _co, ev: _ev, last: _last, fb: _fb, cv, dd, ...rest } = s;
  const kept = (r: NonNullable<State["dd"]>[number]) => {
    if (sem.kind[r.p] === "plain") return s.last[r.p]?.id === r.id;
    const c = cv?.[r.p]?.[sem.convIndex(s, r.p, r.k)];
    return !!c && (c.last?.id === r.id || c.rd?.id === r.id);
  };
  const part = {
    ...rest,
    ...(dd ? { dd: dd.filter(kept) } : {}),
    ...(cv ? { cv: cv.map((cs) => cs.map(({ ci: _a, co: _b, ev: _c, last: _d, ...c }) => c)) } : {}),
  };
  return JSON.parse(JSON.stringify(part)) as Json;
}

/** The internal channel of the durable runtime: told each step's entry (a step of a unit, one by one), by the 0.1
 *  runtime made with the options object it is registered under, at each Delivery its entries return. */
export type StepTap = (entity: string, step: LogStep) => void;
export const stepOf = new WeakMap<object, StepTap>();

/** What a generated module is, for a log's header: its service and component as data, its handlers. */
interface GeneratedLike { service: unknown; component: { init(): unknown; handlers: Record<string, unknown> } & Record<string, unknown> }
/** The header of a log (2.3): the SHA-256 of the service's canonical form, of the component's (its data, its handlers
 *  left out), and of the module's code as the runtime holds it (its `init` and handlers, each as its source text: a
 *  choice where the design is silent, the module's own bytes not being known to the runtime). */
export function headerOf(g: GeneratedLike, runtime: LogHeader["runtime"], options: Json, store?: string): LogHeader {
  const data = (v: unknown) => JSON.parse(JSON.stringify(v ?? null)) as Json;
  const comp: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(g.component)) if (typeof v !== "function" && k !== "handlers") comp[k] = v;
  const code = { init: String(g.component.init), handlers: Object.keys(g.component.handlers).sort().map((k) => [k, String(g.component.handlers[k])]) };
  return { "viz-log": 1, runtime, ...(store !== undefined ? { store } : {}), service: sha256(data(g.service)), component: sha256(data(comp)), generated: sha256(code as Json), options };
}

/** The entry of a commit record of the durable runtime, on instance `x` (2.2): its fields and its trace. */
export function entryOf(x: string, r: CommitRecord): Json {
  const t = typeof r.trace === "string" ? JSON.parse(r.trace) as Record<string, Json> : {};
  return { x, v: r.v, c: r.c, g: r.gen, hprev: r.hprev, hstate: r.hstate, ...t } as Json;
}

/** every byte of `data` written to `fd` */
function writeAll(fd: number, data: string): void {
  const b = Buffer.from(data, "utf8");
  for (let at = 0; at < b.length;) at += fs.writeSync(fd, b, at, b.length - at);
}
/** the directory's entries made durable; a no-op where the platform cannot (Windows: durable-proof.md 6.8) */
function syncDir(dir: string): void {
  if (process.platform === "win32") return;
  const fd = fs.openSync(dir, "r");
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

/** The 0.1 runtime's sink (Q4 (c)): a new file at `file` (refused if it exists), one line per call, each written and
 *  `fsync`ed before the call returns, so that an entry is durable before any effect of its step. */
export function logFile(file: string): (line: string) => void {
  const fd = fs.openSync(file, "wx");
  syncDir(path.dirname(path.resolve(file)));
  return (line) => { writeAll(fd, `${line}\n`); fs.fsyncSync(fd); };
}

/** The export file of the durable runtime (2.3): lines appended, then synced. */
export interface ExportSink { write(line: string): void; sync(): void }
/** The export files in `dir` (2.3): one per store and run of the exporter, named by the store's id and a sequence
 *  number (`<store>.<n>.vizlog`, the first number free), made at the run's first export. */
export function exportFile(dir: string): (store: string) => ExportSink {
  return (store) => {
    if (!/^[A-Za-z0-9_-]+$/.test(store)) throw new Error(`exportFile: a store id that is no file name (${JSON.stringify(store)})`);
    let fd = -1;
    for (let n = 1; fd < 0; n++) {
      try { fd = fs.openSync(path.join(dir, `${store}.${n}.vizlog`), "wx"); } catch (e) { if ((e as { code?: string }).code !== "EEXIST") throw e; }
    }
    syncDir(dir);
    return { write: (line) => writeAll(fd, `${line}\n`), sync: () => fs.fsyncSync(fd) };
  };
}

// ---------------------------------------------------------------------------------------------------------------
// W1 to W8 (item2-proof.md 2.4): the rules of the log's own form.

export type WRule = "form" | "W1" | "W2" | "W3" | "W4" | "W5" | "W6" | "W7" | "W8";
export type WellFormed =
  | { ok: true; header: LogHeader; entries: Map<string, LogEntry[]> }
  | { ok: false; rule: WRule; x?: string; v?: number; why: string };

/** the parts of time a closure moves (`advance`, `tick`, `move`): set apart when W7 compares two component parts */
const TIME = new Set(["now", "dk", "tl"]);
/** a component part as W7 compares it: without the parts of time and the `dedup` records (compared apart), and
 *  without the conversations a delivery opened and left as they began (the runtime opens one for any message on a
 *  keyed port, a rejected one included) */
function invisiblePart(after: Json, sem: Semantics): string {
  const a = { ...(after as Record<string, Json>) };
  for (const k of TIME) delete a[k];
  delete a.dd;
  if (Array.isArray(a.cv)) a.cv = (a.cv as Json[][]).map((cs, i) => cs.filter((c) => {
    const o = c as Record<string, Json>;
    return !(o.o === 0 && o.mv === sem.ports[i]?.contract.initial && o.rd === undefined && o.nk === undefined);
  }));
  return canonical(a);
}

/**
 * Checks the rules W1 to W8 of a log: `lines`, its header then its entries (an export file, or the files of one store
 * with the entries of the records it still holds, in any order); a last line that does not parse is dropped (a crash
 * cut it, 2.3). `sem`: the program's semantics (the ports' kinds, the contracts, the windows). `heads`: for the log of
 * a store, the state record of each instance in the store (W2's head: the chain ends there). Returns the entries by
 * instance, in the order of their versions, or the first rule broken.
 */
export function wellFormed(lines: string[], o: { sem: Semantics; heads?: Map<string, StateRecord | null> }): WellFormed {
  const sem = o.sem;
  const ls = lines.filter((l, i) => l !== "" || i !== lines.length - 1);
  const parse = (l: string): unknown => { try { return JSON.parse(l); } catch { return undefined; } };
  if (!ls.length) return { ok: false, rule: "form", why: "no header" };
  const header = parse(ls[0]) as LogHeader | undefined;
  if (!header || header["viz-log"] !== 1) return { ok: false, rule: "form", why: "the first line is not the header of a log (viz-log 1)" };
  const durable = header.runtime === "durable";
  // W1: two lines of one key are identical, and one is kept
  const byKey = new Map<string, { text: string; e: LogEntry }>();
  for (let i = 1; i < ls.length; i++) {
    const e = parse(ls[i]) as LogEntry | undefined;
    if (e === undefined && i === ls.length - 1) break; // a last line a crash cut
    if (e && typeof e === "object" && (e as unknown as { "viz-log"?: unknown })["viz-log"] !== undefined) continue; // the header of another file of the store
    if (!e || typeof e !== "object" || typeof e.x !== "string" || !Number.isSafeInteger(e.v) || typeof e.c !== "string" || typeof e.kind !== "string")
      return { ok: false, rule: "form", why: `line ${i + 1} is not an entry` };
    const k = `${e.x}\u0000${e.v}\u0000${e.c}`, text = canonical(e as unknown as Json);
    const had = byKey.get(k);
    if (had && had.text !== text) return { ok: false, rule: "W1", x: e.x, v: e.v, why: `two entries of key (${e.x}, ${e.v}, ${e.c}) differ` };
    if (!had) byKey.set(k, { text, e });
  }
  const entries = new Map<string, LogEntry[]>();
  for (const { e } of byKey.values()) { if (!entries.has(e.x)) entries.set(e.x, []); entries.get(e.x)!.push(e); }
  for (const es of entries.values()) es.sort((a, b) => a.v - b.v);
  // W2: per instance, the versions 1, 2, 3, ... with no gap, each `hprev` the previous `hstate`, the last the head
  for (const [x, es] of entries) {
    for (let k = 0; k < es.length; k++) {
      const e = es[k];
      if (e.v !== k + 1) return { ok: false, rule: "W2", x, v: e.v, why: e.v === k ? `two entries of version ${e.v} (a fork)` : `version ${k + 1} missing (a gap)` };
      if (e.hprev !== (k === 0 ? null : es[k - 1].hstate)) return { ok: false, rule: "W2", x, v: e.v, why: `hprev of version ${e.v} is not the hstate of version ${k}` };
      // a 0.1 log has no store: each entry's hstate is the hash of the entry itself
      if (!durable) { const { hstate: _h, ...rest } = e; if (e.hstate !== sha256(rest as unknown as Json)) return { ok: false, rule: "W2", x, v: e.v, why: `hstate of version ${e.v} is not the hash of its entry` }; }
    }
  }
  if (o.heads) {
    for (const [x, S] of o.heads) {
      const es = entries.get(x) ?? [], last = es[es.length - 1];
      if (!S) { if (es.length) return { ok: false, rule: "W2", x, why: "entries of an instance the store does not hold" }; continue; }
      if (!last || last.v !== S.v) return { ok: false, rule: "W2", x, v: last?.v, why: `the last entry is version ${last?.v ?? 0}, the store's head ${S.v} (a lost tail)` };
      if (last.hstate !== stateHash(S)) return { ok: false, rule: "W2", x, v: last.v, why: "the last entry's hstate is not the hash of the store's head" };
    }
  }
  // W3: generations never decrease along a chain
  for (const [x, es] of entries) for (let k = 1; k < es.length; k++) if (es[k].g < es[k - 1].g) return { ok: false, rule: "W3", x, v: es[k].v, why: `generation ${es[k].g} after ${es[k - 1].g}` };
  // W8: each breach id with one content, over the whole log
  const breaches = new Map<string, string>();
  for (const es of entries.values()) for (const e of es) for (const b of e.breach ?? []) {
    const t = canonical(b.breach as unknown as Json), had = breaches.get(b.id);
    if (had !== undefined && had !== t) return { ok: false, rule: "W8", x: e.x, v: e.v, why: `the breach id ${b.id} with two contents` };
    breaches.set(b.id, t);
  }
  const portOf = (name: string) => sem.ports.findIndex((p) => p.name === name);
  const broker = (sem.service as { broker?: Record<string, { redeliver?: unknown }> }).broker;
  const redelivers = (port: string) => !!broker && Object.hasOwn(broker, port) && !!broker[port].redeliver;
  for (const [x, es] of entries) {
    // per conversation (port and key): the ids taken (received, replayed or discarded), the ids of any committed
    // delivery, the last id taken, and the replies each received id sent on its port and conversation
    const took = new Map<string, Set<string>>(), any = new Map<string, Set<string>>(), last = new Map<string, string>();
    const replies = new Map<string, string[]>();
    const setOf = (m: Map<string, Set<string>>, q: string) => { let s = m.get(q); if (!s) m.set(q, (s = new Set())); return s; };
    // the messages appended (outbox key or id), and whether settled
    const appended = new Map<string, { v: number; c: string; port: string; key?: Value; id: string; ref?: string; settled: boolean }>();
    let prev: Json | undefined;
    const fail = (rule: WRule, e: LogEntry, why: string): WellFormed => ({ ok: false, rule, x, v: e.v, why });
    for (const e of es) {
      const steps = e.kind === "delivery" || e.kind === "unit" || e.kind === "timer" || e.kind === "timeout" ? (e.steps ?? []) : [];
      let j = 0;
      for (const s of steps) {
        const pi = s.act.type === "deliver" ? portOf(s.act.port) : -1;
        const p = pi >= 0 ? sem.ports[pi] : undefined;
        const m = s.message;
        const conv = p && m ? canonical([p.name, sem.kind[pi] === "keyed" ? (m.key ?? null) : null] as Json) : "";
        // W4: ids
        if (p && m?.id !== undefined) {
          const id = m.id, t = setOf(took, conv), a = setOf(any, conv);
          if (s.outcome === "received" && t.has(id)) {
            const copy = p.provided && !p.dedup;
            const outOfPlace = (e.breach ?? []).some((b) => b.breach.some((y) => y.includes("a copy out of place")));
            if (!(copy && (last.get(conv) === id || outOfPlace))) return fail("W4", e, `'${id}' received again on '${p.name}', taken before${copy ? " and not the last taken on its queue" : ""}`);
          }
          if (s.outcome === "discarded" && !a.has(id) && !redelivers(p.name) && !(sem.kind[pi] === "exchange" && !p.provided))
            return fail("W4", e, `'${id}' discarded on '${p.name}' with no delivery of it before`);
          if (s.outcome === "replayed" && !t.has(id) && !redelivers(p.name)) return fail("W4", e, `'${id}' replayed on '${p.name}' with no delivery of it taken before`);
          if (s.outcome === "received" || s.outcome === "replayed" || s.outcome === "discarded") { t.add(id); last.set(conv, id); }
          if (s.outcome !== "violation" && s.outcome !== "deferred") a.add(id);
          // W5: a replay's copies are copies, with the ids its record's replies were first sent with
          const rk = `${conv}\u0000${id}`;
          const mine = s.sent.filter((y) => y.port === p.name && (sem.kind[pi] !== "keyed" || canonical(y.key as Json ?? null) === canonical(m.key as Json ?? null)));
          if (s.outcome === "received" && !replies.has(rk)) replies.set(rk, mine.map((y) => y.id));
          if (s.outcome === "replayed") {
            if (s.sent.some((y) => y.copy !== true || typeof y.ref !== "string")) return fail("W5", e, `the replay of '${id}' sends a message that is not a copy with its own ref`);
            const want = replies.get(rk);
            if (!want || canonical(want) !== canonical(mine.map((y) => y.id))) return fail("W5", e, `the replay of '${id}' sends ${JSON.stringify(mine.map((y) => y.id))}, its record's replies were sent as ${JSON.stringify(want ?? null)}`);
          }
        }
        // W7: an invisible step has no event, changes no component part but time, and is a rejection the gate makes
        if (s.outcome === "rejected" || s.outcome === "discarded" || s.outcome === "replayed") {
          if (s.events.length) return fail("W7", e, `a step ${s.outcome} with events`);
          if (prev !== undefined && s.after !== undefined) {
            if (invisiblePart(s.after, sem) !== invisiblePart(prev, sem)) return fail("W7", e, `a step ${s.outcome} that changes the component part`);
            const had = new Set((((prev as Record<string, Json>).dd ?? []) as Json[]).map((r) => canonical(r)));
            if ((((s.after as Record<string, Json>).dd ?? []) as Json[]).some((r) => !had.has(canonical(r)))) return fail("W7", e, `a step ${s.outcome} that adds a dedup record`);
          }
          if (s.outcome === "rejected") {
            const why = p && m ? rejection(sem, pi, s, m) : null;
            if (s.reason !== "protocol" && s.reason !== "late" && s.reason !== "window") return fail("W7", e, `a rejection for '${String(s.reason)}', none of protocol, late or window`);
            if (why !== s.reason) return fail("W7", e, `a rejection for ${s.reason} that the gate computes as ${why ?? "taken"}`);
          }
        }
        if (s.after !== undefined) prev = s.after;
        // the messages appended, by outbox key (a durable log: the commit's outbox in order) or by id
        for (const y of s.sent) {
          j++;
          const k = durable ? `O:${e.v}:${e.c}:${j}` : (y.ref ?? y.id);
          appended.set(k, { v: e.v, c: e.c, port: y.port, ...(y.key !== undefined ? { key: y.key } : {}), id: y.id, ...(y.ref !== undefined ? { ref: y.ref } : {}), settled: false });
        }
      }
      // W6: a settlement names messages sent before and not settled, of one unit, a copy by its ref
      if (e.kind === "settlement") {
        const st = e.settles;
        if (!st || !Array.isArray(st.ids) || (st.how !== "taken" && st.how !== "lost")) return fail("W6", e, "a settlement with no messages or fate");
        const keys = durable ? (st.keys ?? []) : st.ids;
        if (durable && keys.length !== st.ids.length) return fail("W6", e, "a settlement whose keys and ids differ in number");
        const units = new Set<string>();
        for (const [n, k] of keys.entries()) {
          const a = appended.get(k);
          if (!a) return fail("W6", e, `a settlement of ${k}, never sent`);
          if (a.settled) return fail("W6", e, `a settlement of ${k}, settled before`);
          if ((a.ref ?? a.id) !== st.ids[n]) return fail("W6", e, `a settlement of ${k} by '${st.ids[n]}', not by its ${a.ref !== undefined ? "ref" : "id"}`);
          units.add(canonical([a.v, a.c, a.port, a.key ?? null] as Json));
          a.settled = true;
        }
        if (durable && units.size > 1) return fail("W6", e, "a settlement of messages of several units");
      }
    }
  }
  return { ok: true, header, entries };
}

/** W7: why the gate rejects the message `m` of step `s` on port `pi`, computed from the entry as the runtime computes it
 *  (`receiveIn` and `apply`): an instant outside its window after arrival (late), a date outside its window from the
 *  date clock of the step's own instant, or a timeline value outside its window from the step's reading (window), a
 *  message the component's protocol state does not allow (protocol); null when it would take it */
function rejection(sem: Semantics, pi: number, s: LogStep, m: LogMessage): string | null {
  const p = sem.ports[pi], fields = p.contract.messages.get(m.msg)?.fields;
  if (!fields) return "unknown message";
  const act = s.act as Extract<LogAct, { type: "deliver" }>;
  // the timeline windows come first in the runtime (it rejects before the step), then the instants, then the dates
  let tl = 0;
  for (const f of fields) {
    if (f.type.k !== "timeline") continue;
    const o = act.lines?.[tl++];
    const w = (f.type as { win?: { lo: number; hi: number } }).win;
    if (o === undefined) return "window";
    const b = BigInt(o);
    if (!w || b < BigInt(w.lo) || b > BigInt(w.hi)) return "window";
  }
  if (fields.some((f) => f.type.k === "time")) {
    if (s.now === undefined) return "late";
    const late = fields.some((f, k) => f.type.k === "time" && ((m.values[k] as number) - s.now! < (f.type as { lo: number }).lo || (m.values[k] as number) - s.now! > (f.type as { hi: number }).hi));
    if (late) return "late";
  }
  const after = (s.after ?? {}) as unknown as State;
  if (after.dk && sem.outOfWindow(after, pi, { m: m.msg, a: m.values })) return "window";
  const kind = sem.kind[pi];
  let mv: string = p.contract.initial;
  if (kind === "plain") mv = after.mv?.[pi] ?? mv;
  else {
    const cs = after.cv?.[pi] ?? [];
    const c = kind === "keyed" ? cs.find((x) => canonical(x.k as Json) === canonical((m.key ?? null) as Json)) : cs[0];
    if (c) mv = c.mv;
  }
  return p.contract.trans.get(mv)?.get(Semantics.peerSendDir(p) + m.msg) ? null : "protocol";
}
