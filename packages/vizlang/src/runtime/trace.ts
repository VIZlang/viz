// The trace of a run (docs/design/item2-proof.md section 2, milestone M6b, which calls it the log): the entry of a step
// (2.2), the files and their header (2.3), the sink of the in-process runtime (Q4 (c)), and the rules of the trace's own
// form, W1 to W8 (2.4), as a library. It is no port at a log, which is a word of the language.
//
// The durable runtime writes each entry in the `trace` of its commit record, in the transaction of the commit, and its
// exporter appends the entries to the file before the deletion rule's clause D3 lets a record go; the in-process runtime
// writes each entry to its sink before any effect of its step.
//
// Values are written in the model's form, the form `Semantics.step` reads and gives: a date as its unit number, an
// ordered value as its exact decimal text, an instant or a timeline value of a message as the runtime holds it, with
// the step's offsets in its `act` (a choice where the design says "the trace form": the store's canonical JSON takes
// no fraction, which the trace form of an ordered value may hold, and the checker replays the step function on them).
//
// `tapOf` is internal: the durable runtime registers there the options object it gives the in-process runtime, to be told
// each step; this module is reached by no export path of the package but through ./index.ts, which exports
// `traceFile`, `traceFiles` and the types only.
import fs from "node:fs";
import path from "node:path";
import { canonical, sha256, type Json } from "./store/canonical.js";
import { stateHash } from "./store/rule.js";
import type { CommitRecord, StateRecord } from "./store/types.js";
import { Semantics, type Call, type Event, type State } from "../run/step.js";
import { hear, refusing, rejected } from "./hooks.js";
import { behind, copyReach, mayForget, type Near } from "./place.js";
import { TRUNCATED, type Value } from "../lang/typecheck.js";

/** The form of the entries that this version writes, in each of them. A reader refuses an entry with a number, a kind, an act or an
 *  outcome that it does not know, and leaves out a field that it does not know: a later version may add a field that binds nothing
 *  under the same number, and what changes what a reader must conclude gets a new one (item2-proof.md 2.6) */
export const FORM = 1;
/** What the step function is given (the trace format's, item2-proof.md 2.2): a `deliver` with no `index` (the runtime does not know
 *  where the model's queue had the message), with the offsets the step function took (`times`, `late`, `lines`). `redeliver` is the
 *  broker that gives a message up: the one `redeliver` of the model that makes an event (any other is invisible, 3.2) */
export type TraceAct =
  | { type: "deliver"; port: string; key?: Value; times?: number[]; late?: true; lines?: (number | string)[] }
  | { type: "redeliver"; port: string; key?: Value }
  | { type: "timer"; timer: string; key?: Value }
  | { type: "timeout"; port: string; msg: string; key?: Value };
/** The message of a step: its name, values (on a port with `from` the last one is the sender), id and conversation key; `delivery`, the
 *  broker's count of its sends, and `enqueued`, its identity of the enqueue. */
export interface TraceMessage { msg: string; values: Value[]; id?: string; key?: Value; delivery?: number; enqueued?: string }
/** A message the step appended to a queue from the component; a replay's copy has `copy` and its own `ref` (F1). `answers`: on a port
 *  with `redeliver`, the delivery that an Ack or Nack is about, as the runtime holds it (never the broker's receipt). */
export interface TraceSent { port: string; key?: Value; msg: string; values: Value[]; id: string; ref?: string; copy?: true; answers?: { id?: string; enqueued?: string; delivery: number; stale: boolean } }
/** A reply on a port with request clauses: it is in the events as any send, and it goes on the record of its request and in no queue of
 *  the runtime, so it has no settlement. */
export interface TraceReply { port: string; key?: Value; msg: string; id: string; request: string }
/** A violation, as the runtime reports it. `host`: a function of the host failed (an external, `fresh`) or gave what it may not, or the step is outside the
 *  ranges of the date clocks: no step of the model gives it. `copy`: the message refused is a copy that no `dup` is left for (its id). */
export interface TraceViolation { kind: string; property?: string; message?: string; where?: string; code?: string; values?: Record<string, unknown>; copy?: string; host?: true }
/** One step of the model that the runtime made (2.2): what it read (the message, the externals' answers, the instant, the counters'
 *  readings) and what it produced (an outcome, events, the messages sent, and the component part after it). */
export interface TraceStep {
  act: TraceAct;
  message?: TraceMessage;
  /** `dead_letter` goes with the act `redeliver`, and only with it */
  outcome: "received" | "rejected" | "discarded" | "replayed" | "refused" | "dead_letter" | "violation";
  /** for a rejection: `protocol`, `late` or `window` (W7) */
  reason?: string;
  /** a dead letter that the next message of its key showed (no report) */
  inferred?: true;
  /** the properties that a dead letter broke: the event is a fact, so it is made all the same, and their monitors stay as before it */
  violated?: string[];
  events: Event[];
  externals: Call[];
  now?: number;
  /** each counter's reading from its first reading (F6b) */
  lines?: number[];
  sent: TraceSent[];
  replies?: TraceReply[];
  /** the component part after the step (`componentPart`); none in a refusal */
  after?: Json;
  violation?: TraceViolation;
}
/** A delivery, or a report of the broker, that made no step of the model: it binds nothing. */
export interface TraceAnswered { port: string; key?: Value; id?: string; outcome: string; reason?: string; code?: string }
export type EntryKind = "delivery" | "unit" | "dead_letter" | "timer" | "timeout" | "settlement" | "observation" | "refusal" | "start" | "log";
/** One entry of the trace (2.2): the fields of the commit record (`x`, `v`, `c`, `g`, `hprev`, `hstate`) and its `trace`. */
export interface TraceEntry {
  form: 1;
  x: string; v: number; c: string; g: number; hprev: string | null; hstate: string;
  /** what the commit is of. Any kind may have `steps` */
  kind: EntryKind;
  /** the steps that the commit keeps, in order: one for each step of the model */
  steps?: TraceStep[];
  /** the deliveries of its input that made no step */
  answered?: TraceAnswered[];
  /** a settlement: the queue, the outbox keys it settles (none in an in-process trace), the ids (a copy's `ref`), the fate (`unknown` only
   *  for an answer to a broker that does not have the message any more). `operator`: settled by a person's word on the `unit` of that name. `rejected`, `unread`: what
   *  the receiver did with them, as the transport has it; they bind nothing */
  settles?: { queue?: Json; keys?: string[]; ids: string[]; how: "taken" | "lost" | "unknown"; operator?: { unit: string; reason: string; at: string }; rejected?: string[]; unread?: true };
  /** the messages that the commit took off their queues with no word of a transport: each is in no queue after it */
  left?: { keys?: string[]; ids: string[] };
  /** the copies an observation commit counted before a hand-off again (Theorem 1'): each copy's outbox key and id; `beyond`, the finding of
   *  those past the budget, or out of place, and how many are past it */
  counted?: { key: string; id: string }[];
  beyond?: { id: string; copies: number };
  /** the losses that this commit counted against the `loss` budgets (D-FT-10): a message of the component settled `lost` (`n` is 1), or the sends of a
   *  broker's message that reached no step (`id` is that message). `over`: how many of them are past the budget; `finding` is then the id of their breach. */
  losses?: { port: string; key?: Value; id?: string; n: number; over?: number; finding?: string }[];
  /** of the kind `log`, a step whose message comes from the log of a port with `log on`: the port, the name of the log, where the message is in it (the life of the log, its layout, the
   *  piece and the offset), and whether it was given again after a hold, or stands for records that are gone */
  log?: { port: string; log: string; at: [life: number, layout: number, piece: number, offset: number]; held?: true; mark?: true };
  /** an observation commit: the monitors' data (no counter of the model) */
  readings?: Json;
  /** a refused step (Q3), after `steps`: what was tried, none of it kept and none with an `after`, and the violation */
  refusal?: { steps: TraceStep[]; violation: TraceViolation };
  /** the breaches the commit recorded, each with its id (PO11 restated) */
  breach?: { id: string; breach: string[] }[];
  /** the notices that the commit stored, each text beginning with its kind and a colon */
  notes?: string[];
  /** the ids of a commit's first takes on a keyed `provides` port without `dedup` whose queues may be reordered (read
   *  back by `firstTake`); kept as written, and no W-rule reads it */
  first?: string[];
  /** of the kind `start`, which form 1 reserves and no version writes yet: the whole instance at the version `v`, with which the trace of `x` begins */
  instance?: Json;
  /** written with the trace off: what the steps were is not here */
  short?: true;
}
/** The first line of a file of the trace (2.3). */
export interface TraceHeader { "viz-trace": 1; runtime: "durable" | "in-process"; store?: string; service: string; component: string; generated: string; options: Json }

/** The component part of a state (item2-proof.md 3.1): durable-proof.md 4.1's without the queues from the component, and without the
 *  environment part, of the state and of each conversation: the queues to the component, the peers' protocol states, the clients' last
 *  messages, the fault budgets; what a broker holds and what it did (`rd`, `nk`, `gu`), which the runtime learns later than the model
 *  does; the used keys (`uk`), which bind what a peer may open; and each conversation that the component takes no part in. Its `dedup`
 *  records are those the model keeps (L0-F4: of the client's last message, `last`, and of the message a broker may redeliver, `rd`, while
 *  its conversation lives). The runtime's other records are its memory of the network-copy assumption (Q10, L9a), no part of the model's
 *  state: dropping one, by count or by age, changes no component part. */
export function componentPart(s: State, sem: Semantics): Json {
  const { ci: _ci, co: _co, ev: _ev, last: _last, fb: _fb, uk: _uk, wk: _wk, wl: _wl, fg: _fg, cv, dd, ...rest } = s;
  const kept = (r: NonNullable<State["dd"]>[number]) => {
    if (sem.kind[r.p] === "plain") return s.last[r.p]?.id === r.id;
    const c = cv?.[r.p]?.[sem.convIndex(s, r.p, r.k)];
    return !!c && (c.last?.id === r.id || c.rd?.id === r.id);
  };
  const part = {
    ...rest,
    ...(dd ? { dd: dd.filter(kept) } : {}),
    ...(cv ? { cv: cv.map((cs) => cs.filter((c) => c.o === 1).map(({ ci: _a, co: _b, ev: _c, last: _d, rd: _e, nk: _f, gu: _g, ...c }) => c)) } : {}),
  };
  return JSON.parse(JSON.stringify(part)) as Json;
}

/** The violation `v` as an entry writes it: JSON, with the mark of one that no step of the model gives. (The last two codes are of a value of the host's own `fresh`, where a `new` of the model gives
 *  an opaque value that its state does not have) */
const HOST = new Set(["runtime.no_adapter", "runtime.adapter_not_boolean", "runtime.impure_answer", "runtime.new_not_fresh", "runtime.not_opaque"]);
export const violationOf = (v: { kind: string; code?: string }): TraceViolation => ({
  ...JSON.parse(JSON.stringify(v)) as TraceViolation, ...(v.kind === "outside_date_range" || refusing.has(v) || HOST.has(v.code ?? "") ? { host: true as const } : {}),
});

/** A loss as the runtime counts it (`TraceEntry.losses`) */
export type Loss = Omit<NonNullable<TraceEntry["losses"]>[number], "finding">;
/** The losses `its` of an entry whose breaches have the id `finding` (none: an attempt before, which made no step, told them) */
export const lossesOf = (its: readonly Loss[], finding: string | undefined): Pick<TraceEntry, "losses"> => (its.length ? { losses: its.map((l) => ({ ...l, ...(l.over && finding !== undefined ? { finding } : {}) })) } : {});
/** What an entry of the runtime has found so far, for its breaches and its notices, and the losses that it counted: lists that only grow while it goes on */
export interface Seen { breach: readonly string[]; notes: readonly string[]; losses: readonly Loss[] }
/** What keeps a trace is told, by the in-process runtime, of each thing that it does, before the host is given anything of it. One that throws leaves that thing undone. */
export interface Tap {
  /** a step that is made, or one that is refused (its outcome is `violation`). `left`: the messages that it took off their queues */
  step(entity: string, step: TraceStep, left: readonly string[], seen: Seen): void;
  /** a delivery (or, with `report`, a broker's report) that made none. `kept`: nothing of it is on record because of this answer (it is deferred, or answered from a record) */
  none(entity: string, a: TraceAnswered, o: { report: boolean; bare: boolean }, seen: Seen): void;
  /** a settlement by the host's word, `left` the other messages that it took off */
  settled(entity: string, s: { port: string; id: string; how: "taken" | "lost" | "unknown" }, left: readonly string[], seen: Seen): void;
  /** the entry is over: what it found and no call above had. `told`: the host is told of that whatever comes of this call, and nothing finds it again */
  ends(entity: string, seen: Seen, told?: boolean): void;
}
/** The internal channel of the durable runtime: what it registers under the options object that it makes the in-process runtime with */
export const tapOf = new WeakMap<object, Tap>();
/** What the steps of a unit told, kept until the unit is taken or refused whole */
export interface Kept { steps: TraceStep[]; answered: TraceAnswered[]; left: string[]; breach: string[]; notes: string[]; losses: Loss[] }
/** a tap that keeps what it is told */
export function keeping(): { kept: Kept; tap: Tap } {
  const kept: Kept = { steps: [], answered: [], left: [], breach: [], notes: [], losses: [] }, news = new News();
  const add = (s: Seen) => { const n = news.of(s); kept.breach.push(...n.breach); kept.notes.push(...n.notes); kept.losses.push(...n.losses); news.had(s); };
  return { kept, tap: {
    step: (_x, st, left, seen) => { kept.steps.push(st); kept.left.push(...left); add(seen); },
    none: (_x, a, _o, seen) => { kept.answered.push(a); add(seen); },
    settled: () => {}, ends: (_x, seen) => { add(seen); },
  } };
}
/** Of what each entry of the runtime has found (known by its list of breaches, which it has for as long as it goes on), that which no line has yet */
class News {
  private readonly at = new WeakMap<readonly string[], { b: number; n: number; l: number }>();
  of({ breach, notes, losses }: Seen): { breach: string[]; notes: string[]; losses: Loss[] } { const { b, n, l } = this.at.get(breach) ?? { b: 0, n: 0, l: 0 }; return { breach: breach.slice(b), notes: notes.slice(n), losses: losses.slice(l) }; }
  had({ breach, notes, losses }: Seen): void { this.at.set(breach, { b: breach.length, n: notes.length, l: losses.length }); }
}
/** What a sink of the host answered: it says that its line is written, or its file synced, by returning, and the runtime goes on upon that word. So one that gives a promise has not
 *  said it, and is refused. `unheard`: the promise is heard here, since one that rejects with nobody to hear it ends the process */
export function saidDone(answer: unknown, unheard: boolean): void {
  if (answer === null || (typeof answer !== "object" && typeof answer !== "function")) return;
  let promise = true;
  try { promise = typeof (answer as { then?: unknown }).then === "function"; } catch { /* one that cannot be read */ }
  if (!promise) return;
  if (unheard) hear(answer, rejected("trace", []));
  throw new TypeError("the trace's sink gave a promise: it is to return once its line is durable (`traceFile` and `traceFiles` make such a one)");
}

/** The trace of the in-process runtime (Q4 (c)): each thing that it is told as one line of `out`, after the header. An entry's version is its number in this runtime, and
 *  its chain the hash of the entry before it (`hstate`: there is no store whose state it could be of) */
export class TraceLines implements Tap {
  private readonly chain = new Map<string, { v: number; h: string | null }>();
  private readonly news = new News();
  /** what the host was told and no line has, since the sink did not take the one it was for: an observation each, oldest first. The next line that the sink takes comes after them */
  private readonly owed: { x: string; seen: Seen }[] = [];
  private count = 0;
  private begun = false;
  constructor(private readonly out: (line: string) => void, private readonly header: () => TraceHeader, private readonly run: string) {}
  step(x: string, st: TraceStep, left: readonly string[], seen: Seen): void {
    if (st.outcome === "violation") this.refused(x, [st], st.violation!, seen);
    else this.write(x, { kind: st.act.type === "deliver" ? "delivery" : st.act.type === "redeliver" ? "dead_letter" : st.act.type, steps: [st], ...leftOf(left) }, seen);
  }
  refused(x: string, steps: TraceStep[], violation: TraceViolation, seen: Seen): void { this.write(x, { kind: "refusal", refusal: { steps: steps.map(({ after: _a, ...st }) => st), violation } }, seen); }
  unit(x: string, k: Kept): void { this.write(x, { kind: "unit", steps: k.steps, ...(k.answered.length ? { answered: k.answered } : {}), ...leftOf(k.left) }, { breach: k.breach, notes: k.notes, losses: k.losses }); }
  none(x: string, a: TraceAnswered, { report, bare }: { report: boolean; bare: boolean }, seen: Seen): void { if (!bare) this.write(x, { kind: report ? "dead_letter" : "delivery", answered: [a] }, seen); }
  settled(x: string, { port, id, how }: { port: string; id: string; how: "taken" | "lost" | "unknown" }, left: readonly string[], seen: Seen): void { this.write(x, { kind: "settlement", settles: { queue: { port }, ids: [id], how }, ...leftOf(left) }, seen); }
  ends(x: string, seen: Seen, told = false): void {
    const { breach, notes, losses } = this.news.of(seen);
    if (!breach.length && !notes.length && !losses.length) return;
    try { this.write(x, { kind: "observation" }, seen); } catch (e) {
      if (told) {
        // (a breach is told once. A notice is told at each attempt of the message that it is of, and is kept once. An attempt that was undone counted no loss)
        const more = notes.filter((n) => !this.owed.some((o) => o.x === x && o.seen.notes.includes(n)));
        if (breach.length || more.length) this.owed.push({ x, seen: { breach, notes: more, losses: [] } });
        this.news.had(seen);
      }
      throw e;
    }
  }
  private write(x: string, body: Partial<TraceEntry>, seen: Seen): void {
    if (!this.begun) { this.out(canonical(this.header() as unknown as Json)); this.begun = true; }
    for (let o = this.owed[0]; o; o = this.owed[0]) { this.put(o.x, { kind: "observation" }, o.seen); this.owed.shift(); }
    this.put(x, body, seen);
  }
  private put(x: string, body: Partial<TraceEntry>, seen: Seen): void {
    const { breach, notes, losses } = this.news.of(seen), at = this.chain.get(x) ?? { v: 0, h: null }, c = `${this.run}.${++this.count}`;
    const e = { form: FORM, x, v: at.v + 1, c, g: 0, hprev: at.h, ...body, ...lossesOf(losses, breach.length ? c : undefined), ...(breach.length ? { breach: [{ id: c, breach }] } : {}), ...(notes.length ? { notes } : {}) } as unknown as Json;
    const hstate = sha256(e);
    this.out(canonical({ ...(e as Record<string, Json>), hstate }));
    this.chain.set(x, { v: at.v + 1, h: hstate });
    this.news.had(seen);
  }
}
const leftOf = (ids: readonly string[]): Pick<TraceEntry, "left"> => (ids.length ? { left: { ids: [...ids] } } : {});

/** What a generated module is, for a trace's header: its service and component as data, its handlers. */
interface GeneratedLike { service: unknown; component: { init(): unknown; handlers: Record<string, unknown> } & Record<string, unknown> }
/** The header of a trace (2.3): the SHA-256 of the service's canonical form, of the component's (its data, its handlers
 *  left out), and of the module's code as the runtime holds it (its `init` and handlers, each as its source text: a
 *  choice where the design is silent, the module's own bytes not being known to the runtime). */
export function headerOf(g: GeneratedLike, runtime: TraceHeader["runtime"], options: Json, store?: string): TraceHeader {
  const data = (v: unknown) => JSON.parse(JSON.stringify(v ?? null)) as Json;
  const comp: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(g.component)) if (typeof v !== "function" && k !== "handlers") comp[k] = v;
  const code = { init: String(g.component.init), handlers: Object.keys(g.component.handlers).sort().map((k) => [k, String(g.component.handlers[k])]) };
  return { "viz-trace": 1, runtime, ...(store !== undefined ? { store } : {}), service: sha256(data(g.service)), component: sha256(data(comp)), generated: sha256(code as Json), options };
}

/** The entry of a commit record of the durable runtime, on instance `x` (2.2): its fields and its `trace`. */
export function entryOf(x: string, r: CommitRecord): Json {
  const t = typeof r.trace === "string" ? JSON.parse(r.trace) as Record<string, Json> : {};
  return { x, v: r.v, c: r.c, g: r.gen, hprev: r.hprev, hstate: r.hstate, ...t } as Json;
}

/** the directory's entries made durable; a no-op where the platform cannot (Windows: durable-proof.md 6.8) */
function syncDir(dir: string): void {
  if (process.platform === "win32") return;
  const fd = fs.openSync(dir, "r");
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
/** A file of lines, which holds whole lines only, whatever fails: a write that stops in the middle (a full disk), or a sync that fails, is put back to where the last sync
 *  left the file. Where that fails too, the file takes no line more: one after half a line would spoil both */
class Lines {
  private end = 0;
  private synced = 0;
  private broken: unknown;
  private closed = false;
  constructor(private readonly fd: number, private readonly file: string) {}
  write(line: string): void {
    const b = Buffer.from(`${line}\n`, "utf8");
    this.sure(() => { for (let at = 0; at < b.length;) at += fs.writeSync(this.fd, b, at, b.length - at, this.end + at); });
    this.end += b.length;
  }
  sync(): void { this.sure(() => { fs.fsyncSync(this.fd); }); this.synced = this.end; }
  /** (`TraceSink`: each call that throws has done it) */
  cut(): void { if (this.broken !== undefined) throw this.broken; }
  /** once: the number of a descriptor that is closed may be that of another file the next moment */
  close(): void { if (this.closed) return; this.closed = true; fs.closeSync(this.fd); }
  private sure(f: () => void): void {
    if (this.closed) throw new Error(`the trace's file ${this.file} takes no more lines: it was closed`);
    if (this.broken !== undefined) throw new Error(`the trace's file ${this.file} takes no more lines: an earlier one failed, and what it left could not be taken off`, { cause: this.broken });
    try { f(); } catch (e) {
      this.end = this.synced;
      try { fs.ftruncateSync(this.fd, this.synced); } catch { this.broken = e ?? new Error("unknown"); }
      throw e;
    }
  }
}

/** The file `file`, new and open as `fd`, for lines: its name is made durable too. Where that fails it is as if it had not been made, so the host may ask for it again */
function newLines(fd: number, file: string): Lines {
  try { syncDir(path.dirname(path.resolve(file))); } catch (e) {
    // (one that stays all the same has nothing in it, which a reader takes as no trace)
    for (const undo of [() => { fs.closeSync(fd); }, () => { fs.unlinkSync(file); }]) try { undo(); } catch { /* the first error is the one to tell */ }
    throw e;
  }
  return new Lines(fd, file);
}

/** The sink of the in-process runtime (Q4 (c); `RuntimeOptions.trace`): a new file at `file` (refused if it exists), one line per call, each written and
 *  synced before the call returns, so that an entry is durable before any effect of its step. It is open until the host calls `close`, after which it takes no line, and so the runtime no step. */
export function traceFile(file: string): ((line: string) => void) & { close(): void } {
  const to = newLines(fs.openSync(file, "wx"), file);
  return Object.assign((line: string) => { to.write(line); to.sync(); }, { close: () => { to.close(); } });
}

/** A file of the durable runtime's trace (2.3): lines appended, then synced. A `write` or a `sync` that throws may have left a part of what it was given, and the lines since the last `sync` are written again: `cut`, where there is one, is called then,
 *  and takes off what came after the last `sync`. Without it, or where it throws too, the run gives the sink no more lines, and the next run exports them. `close`, where there is one, is called once the run has stopped. */
export interface TraceSink { write(line: string): void; sync(): void; cut?(): void; close?(): void }
/** the host's sink `to`, whose answers are read (`saidDone`), and which takes no line after half a line: one there would spoil both, and the store would let go of an entry that no file has */
export const sinkOf = (to: TraceSink): Omit<Required<TraceSink>, "cut"> => {
  saidDone(to, false);
  let spoilt: { e: unknown } | undefined;
  const sure = (f: () => unknown) => {
    if (spoilt) throw new Error("the trace's file takes no more lines: an earlier one failed, and what it left was not taken off. The store keeps what no export has, and the next run exports it", { cause: spoilt.e });
    try { saidDone(f(), true); } catch (e) {
      spoilt = { e };
      if (to.cut) try { saidDone(to.cut(), true); spoilt = undefined; } catch { /* the first error is the one to tell */ }
      throw e;
    }
  };
  return { write: (line) => { sure(() => to.write(line)); }, sync: () => { sure(() => to.sync()); }, close: () => { hear(to.close?.(), rejected("trace", [])); } };
};
/** The files of the durable runtime's trace in the folder `dir`, which is there (2.3; `DurableOptions.trace`): one per store and run, named by the store's id and a sequence
 *  number (`<store>.<n>.viztrace`, the first number free), made at the run's first export. */
export function traceFiles(dir: string): (store: string) => TraceSink {
  return (store) => {
    if (!/^[A-Za-z0-9_-]+$/.test(store)) throw new Error(`traceFiles: a store id that is no file name (${JSON.stringify(store)})`);
    let fd = -1, file = "";
    for (let n = 1; fd < 0; n++) {
      file = path.join(dir, `${store}.${n}.viztrace`);
      try { fd = fs.openSync(file, "wx"); } catch (e) { if ((e as { code?: string }).code !== "EEXIST") throw e; }
    }
    return newLines(fd, file);
  };
}

// ---------------------------------------------------------------------------------------------------------------
// W1 to W8 (item2-proof.md 2.4): the rules of the trace's own form.

export type WRule = "form" | "W1" | "W2" | "W3" | "W4" | "W5" | "W6" | "W7" | "W8";
export type WellFormed =
  | { ok: true; header: TraceHeader; entries: Map<string, TraceEntry[]> }
  | { ok: false; rule: WRule; x?: string; v?: number; why: string };

const KINDS = new Set<string>(["delivery", "unit", "dead_letter", "timer", "timeout", "settlement", "observation", "refusal", "log"] satisfies EntryKind[]);
const ACTS = new Set<string>(["deliver", "redeliver", "timer", "timeout"] satisfies TraceAct["type"][]);
const OUTCOMES = new Set<string>(["received", "rejected", "discarded", "replayed", "refused", "dead_letter", "violation"] satisfies TraceStep["outcome"][]);
// what the fields that the rules read are in form 1: a line in which one is something else is damaged
type Is = (v: unknown) => boolean;
const isText: Is = (v) => typeof v === "string", isWhole: Is = (v) => Number.isSafeInteger(v), isAny: Is = () => true;
const listOf = (is: Is): Is => (v) => Array.isArray(v) && v.every(is);
/** an object whose fields are as `fields` says (one whose name ends with `?` may be left out) */
const objectOf = (fields: Record<string, Is>): Is => {
  const each = Object.entries(fields).map(([k, is]) => ({ k: k.replace("?", ""), free: k.endsWith("?"), is }));
  return (v) => typeof v === "object" && v !== null && !Array.isArray(v) && each.every(({ k, free, is }) => { const at = (v as Record<string, unknown>)[k]; return at === undefined ? free : is(at); });
};
const ofAfter = objectOf({
  "mv?": listOf(isText), "cv?": listOf(listOf(objectOf({ mv: isText }))), "dd?": listOf(objectOf({ p: isWhole, id: isWhole, r: listOf(objectOf({ m: isText })) })),
  "dk?": objectOf({ t: listOf(isWhole) }),
});
const ofStep = objectOf({
  act: objectOf({ type: isText, "port?": isText, "lines?": listOf((v) => isWhole(v) || (typeof v === "string" && /^-?\d+$/.test(v))) }), outcome: isText, "message?": objectOf({ msg: isText, values: listOf(isAny), "id?": isText }),
  events: listOf(objectOf({ dir: isText, msg: isText, port: isText })), sent: listOf(objectOf({ port: isText, msg: isText, id: isText, "ref?": isText })), "now?": isWhole, "after?": ofAfter,
});
/** where a message is in a log: the life of the log, its layout, the piece, the offset */
type Place = NonNullable<TraceEntry["log"]>["at"];
const ofPlace: Is = (v) => Array.isArray(v) && v.length === 4 && v.every((n) => isWhole(n) && n >= 0), isTrue: Is = (v) => v === true;
/** whether a message of a key may be at `q` after the one at `p`: a layout has each key in one piece */
const after = (p: Place, q: Place): boolean => (p[0] !== q[0] ? p[0] < q[0] : p[1] !== q[1] ? p[1] < q[1] : p[2] === q[2] && p[3] < q[3]);
const ofTaken = objectOf({ "keys?": listOf(isText), ids: listOf(isText) });
const ofEntry: [field: keyof TraceEntry, is: Is][] = [
  ["steps", listOf(ofStep)], ["refusal", objectOf({ steps: listOf(ofStep), violation: objectOf({ kind: isText }) })], ["answered", listOf(objectOf({ port: isText, "id?": isText, outcome: isText }))],
  ["settles", ofTaken], ["left", ofTaken], ["breach", listOf(objectOf({ id: isText, breach: listOf(isText) }))], ["notes", listOf(isText)],
  ["log", objectOf({ port: isText, log: isText, at: ofPlace, "held?": isTrue, "mark?": isTrue })],
];
/** what this version does not know of the entry `e` (`FORM`), so that it can conclude nothing from it; null when there is nothing */
function unknownIn(e: TraceEntry): string | null {
  if (e.form !== FORM) return `an entry of the form ${JSON.stringify(e.form) ?? "of no number"}: this version reads the form ${FORM}`;
  if (e.kind === "start") return "the trace of this instance starts in the middle, which this version does not check";
  if (!KINDS.has(e.kind)) return `an entry of the kind ${JSON.stringify(e.kind)}, which this version does not know`;
  if (e.short) return "an entry written while no trace was kept: what its steps were is not in it";
  const damaged = ofEntry.find(([k, is]) => e[k] !== undefined && !is(e[k]));
  if (damaged) return `an entry whose '${damaged[0]}' is not what form ${FORM} has there: the line is damaged`;
  if ((e.kind === "log") !== (e.log !== undefined)) return `an entry of the kind ${e.kind}, which ${e.log === undefined ? "does not say from where in a log its message is" : "says from where in a log a message is"}`;
  for (const s of [...(e.steps ?? []), ...(e.refusal?.steps ?? [])]) {
    if (!ACTS.has(s.act?.type)) return `a step of the act ${JSON.stringify(s.act?.type)}, which this version does not know`;
    if (!OUTCOMES.has(s.outcome)) return `a step of the outcome ${JSON.stringify(s.outcome)}, which this version does not know`;
    if ((s.outcome === "dead_letter") !== (s.act.type === "redeliver")) return `a step ${s.outcome} by the act ${s.act.type}`;
  }
  return null;
}

/** what W7 does not compare of two component parts: the parts of time, which a closure moves (`advance`, `tick`, `move`), and the `dedup` records and the memo of the
 *  pure externals, of which an entry goes with the messages and the values that it is of (compared apart) */
const APART = ["now", "dk", "tl", "dd", "px"];
/** what the event of an opening refused past `max` may move: the monitors, and how far the goals are */
const WATCHES = ["mon", "goal"];
function invisiblePart(after: Json, but: readonly string[] = []): string {
  const a = { ...(after as Record<string, Json>) };
  for (const k of [...APART, ...but]) delete a[k];
  return canonical(a);
}

/**
 * Checks the rules W1 to W8 of a trace: `lines`, its header then its entries (one file, or the files of one store
 * with the entries of the records it still holds, in any order); or a list of lines for each file. The last line of a file (a header begins another)
 * that does not parse is dropped: a crash cut it (2.3). `sem`: the program's semantics (the ports' kinds, the contracts, the windows). `heads`: for the trace of
 * a store, the state record of each instance in the store (W2's head: the chain ends there). Returns the entries by
 * instance, in the order of their versions, or the first rule broken.
 */
export function wellFormed(lines: string[] | string[][], o: { sem: Semantics; heads?: Map<string, StateRecord | null> }): WellFormed {
  const sem = o.sem;
  const parse = (l: string): unknown => { try { return JSON.parse(l); } catch { return undefined; } };
  const isHead = (e: unknown): boolean => typeof e === "object" && e !== null && (e as { "viz-trace"?: unknown })["viz-trace"] !== undefined;
  const files = lines.length && lines.every((l) => typeof l !== "string") ? lines as string[][] : [lines as string[]];
  const ls = files.flatMap((ls) => { const es = ls.map((l, i) => ({ e: parse(l), at: i + 1 })); return es.filter(({ e }, i) => e !== undefined || (i < es.length - 1 && !isHead(es[i + 1].e))); });
  if (!ls.length) return { ok: false, rule: "form", why: "no header" };
  const header = ls[0].e as TraceHeader | undefined;
  if (!header || header["viz-trace"] !== 1) return { ok: false, rule: "form", why: "the first line is not the header of a trace (viz-trace 1)" };
  const durable = header.runtime === "durable";
  // what the runs forget (W4): the ids that each port keeps, and its `dedup` records, by the header; of several files, the least. (In process a port that is given no count keeps every id, and one that is given none of records the last 64: `DEDUP_KEEP` of index.ts)
  const keeps = { ids: Infinity, records: Infinity };
  for (const { e } of ls) if (isHead(e)) {
    const o = ((e as TraceHeader).options ?? {}) as { retention?: { ids?: number; records?: number } | null; idHorizon?: number; recordHorizon?: number };
    const { ids, records } = durable ? { ids: o.idHorizon ?? Infinity, records: o.recordHorizon ?? Infinity } : { ids: o.retention ? o.retention.ids ?? 0 : Infinity, records: o.retention?.records ?? 64 };
    keeps.ids = Math.min(keeps.ids, ids);
    keeps.records = Math.min(keeps.records, records);
  }
  // W1: two lines of one key are identical, and one is kept
  const byKey = new Map<string, { text: string; e: TraceEntry }>();
  for (const { e: read, at } of ls.slice(1)) {
    if (isHead(read)) continue; // the header of another file of the store
    const e = read as TraceEntry | undefined;
    if (!e || typeof e !== "object" || typeof e.x !== "string" || !Number.isSafeInteger(e.v) || typeof e.c !== "string" || typeof e.kind !== "string")
      return { ok: false, rule: "form", why: `line ${at} is not an entry` };
    const known = unknownIn(e);
    if (known) return { ok: false, rule: "form", x: e.x, v: e.v, why: known };
    const k = `${e.x}\u0000${e.v}\u0000${e.c}`;
    let text: string;
    try { text = canonical(e as unknown as Json); } catch (x) { return { ok: false, rule: "form", x: e.x, v: e.v, why: `${(x as Error).message}: the line is damaged` }; }
    const had = byKey.get(k);
    if (had && had.text !== text) return { ok: false, rule: "W1", x: e.x, v: e.v, why: `two entries of key (${e.x}, ${e.v}, ${e.c}) differ` };
    if (!had) byKey.set(k, { text, e });
  }
  const entries = new Map<string, TraceEntry[]>();
  for (const { e } of byKey.values()) { if (!entries.has(e.x)) entries.set(e.x, []); entries.get(e.x)!.push(e); }
  for (const es of entries.values()) es.sort((a, b) => a.v - b.v);
  // W2: per instance, the versions 1, 2, 3, ... with no gap, each `hprev` the previous `hstate`, the last the head
  for (const [x, es] of entries) {
    for (let k = 0; k < es.length; k++) {
      const e = es[k];
      if (e.v !== k + 1) return { ok: false, rule: "W2", x, v: e.v, why: e.v === k ? `two entries of version ${e.v} (a fork)` : `version ${k + 1} missing (a gap)` };
      if (e.hprev !== (k === 0 ? null : es[k - 1].hstate)) return { ok: false, rule: "W2", x, v: e.v, why: `hprev of version ${e.v} is not the hstate of version ${k}` };
      // an in-process trace has no store: each entry's hstate is the hash of the entry itself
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
  const broker = (sem.service as { broker?: Record<string, { redeliver?: unknown; log?: unknown }> }).broker;
  const redelivers = (port: string) => !!broker && Object.hasOwn(broker, port) && !!broker[port].redeliver;
  /** whether the port has its messages from a log (`log on` where the component reads) */
  const readsLog = (port: string) => !!broker && Object.hasOwn(broker, port) && !!broker[port].log;
  /** the log of each port that reads one: it is the same for as long as the store is there */
  const logs = new Map<string, string>();
  /** whether a message of port `i` may be taken after a later one of its queue (`order none`, or a `reorder` budget), and so a copy of it too (rule 7) */
  const anyOrder = (i: number) => sem.ports[i].contract.orderNone || sem.faults.some((f) => f.kind === "reorder" && f.ports.includes(i) && f.n !== 0);
  /** the ids of the replies `sent` but for one `Ack`: each list that leaves one out */
  const butOneAck = (sent: TraceSent[]) => sent.flatMap((y, k) => (y.msg === "Ack" ? [sent.filter((_y, n) => n !== k).map((z) => z.id)] : []));
  for (const [x, es] of entries) {
    // per port, what it has on record: each id by its number (an id that comes again once it was forgotten has a new one), how many numbers it gave, how many messages it took that have a record, and how many it turned away
    const ports = new Map<string, { at: Map<string, number>; n: number; takes: number; turned: number }>();
    const seenOf = (port: string) => { let s = ports.get(port); if (!s) ports.set(port, (s = { at: new Map(), n: 0, takes: 0, turned: 0 })); return s; };
    /** whether the runtime may have forgotten a message of the port of which a copy may still come: one that it took, or one that it turned away (`Monitors.forgot`) */
    const forgets = (port: string) => { const s = seenOf(port); return (s.n > keeps.ids || s.turned > keeps.ids) && mayForget(sem, portOf(port), keeps.ids); };
    const past = (port: string, id: string) => { const s = seenOf(port), at = s.at.get(id); return at === undefined || s.n - at > keeps.ids; };
    /** Whether the runtime forgot `id`, which its port took as the `take`-th message. A port keeps its last `ids` ids. A `dedup` port keeps the records of its last `records` messages at least, and the id of each record too (a copy
     *  whose record alone has gone is not run): the trace does not show each record that is there, so this says where one may have gone, and is exact on the other ports */
    const forgot = (port: string, id: string, take: number | undefined) => { const s = seenOf(port); return sem.ports[portOf(port)].dedup ? take === undefined || (s.at.size > keeps.ids && s.takes - take >= keeps.records) : past(port, id); };
    const sees = (port: string, id: string) => { const s = seenOf(port); if (past(port, id)) s.at.set(id, s.n++); };
    // per conversation (port and key): the ids taken (received, replayed or discarded), each with the count of its port at the time, the messages of which a copy may still come (`Near`), and the replies each received id sent on its port and conversation
    const took = new Map<string, Map<string, number>>(), near = new Map<string, Near>(), away = new Set<string>();
    const replies = new Map<string, string[]>();
    // per port, the ids of any committed delivery
    const any = new Map<string, Set<string>>(), ofPort = (port: string) => { let s = any.get(port); if (!s) any.set(port, (s = new Set())); return s; };
    // the messages appended (outbox key or id), and whether settled
    const appended = new Map<string, { v: number; c: string; port: string; key?: Value; id: string; ref?: string; off?: "settled" | "left" }>();
    // the messages of each unit that are neither settled nor taken off. A unit is what one commit appended to one queue; on a port with `redeliver` each message is one (Q1)
    const open = new Map<string, number>(), unitOf = (a: { v: number; c: string; port: string; key?: Value }, k: string) => canonical(redelivers(a.port) ? [k] : [a.v, a.c, a.port, a.key ?? null]);
    const counts = (u: string, by: number) => { open.set(u, (open.get(u) ?? 0) + by); };
    /** of each port that reads a log and each key: where the last message was */
    const places = new Map<string, Place>();
    let prev: Json | undefined;
    /** the `dedup` records that the entries had, each as the last one had it, by port, conversation and number */
    const records = new Map<string, string>();
    type Shown = { p: number; k?: Value; id: number };
    const shownIn = (part: Json | undefined) => (part as { dd?: Shown[] } | undefined)?.dd ?? [], whole = (r: Shown) => canonical(r as unknown as Json), recordName = (r: Shown) => canonical([r.p, r.k ?? null, r.id]);
    const fail = (rule: WRule, e: TraceEntry, why: string): WellFormed => ({ ok: false, rule, x, v: e.v, why });
    for (const e of es) {
      let j = 0;
      // (the header names the program that made the trace, so each port is one of it)
      const each = [...(e.steps ?? []), ...(e.refusal?.steps ?? [])], strange = [...each.flatMap((s) => [...("port" in s.act || s.act.type !== "timer" ? [(s.act as { port?: string }).port ?? ""] : []), ...s.sent.map((y) => y.port)]), ...(e.answered ?? []).map((a) => a.port)].find((name) => portOf(name) < 0);
      if (strange !== undefined) return fail("form", e, `the port '${strange}', which the service does not have: the line is damaged`);
      if (each.some((s) => s.act.type === "deliver" && !s.message)) return fail("form", e, "a delivery with no message: the line is damaged");
      if (e.log) {
        const { port, log, at, held, mark } = e.log, [s, ...more] = e.steps ?? [];
        if (!readsLog(port)) return fail("form", e, `a message from a log on the port '${port}', which reads none: the line is damaged`);
        // (what a log gives is one delivery on its port, and only the log itself says that messages are gone)
        if (!s || more.length || s.act.type !== "deliver" || s.act.port !== port || (s.message!.msg === TRUNCATED) !== !!mark) return fail("form", e, `the step is not that of ${mark ? "a mark" : "a message"} from the log of '${port}': the line is damaged`);
        // W4, of a message that has no id: its log and its place name it. Those of a key are given in their order, and the last one again after a hold alone
        const k = canonical([port, s.message!.key ?? null] as Json), had = places.get(k), its = logs.get(port) ?? log;
        if (its !== log) return fail("W4", e, `a message of the log '${log}' on '${port}', which reads the log '${its}'`);
        if (held ? canonical(had ?? null) !== canonical(at) : had && !after(had, at)) return fail("W4", e, `the message ${at.join(".")} of the log '${log}' given${held ? " again" : ""} on '${port}', where the last one of its key was ${had?.join(".") ?? "none"}`);
        logs.set(port, log);
        places.set(k, at);
      }
      for (const a of e.answered ?? []) if (a.id !== undefined) ofPort(a.port).add(a.id);
      for (const s of e.steps ?? []) {
        const pi = s.act.type === "deliver" ? portOf(s.act.port) : -1;
        const p = pi >= 0 ? sem.ports[pi] : undefined;
        const m = s.message;
        const conv = p && m ? canonical([p.name, sem.kind[pi] === "keyed" ? (m.key ?? null) : null] as Json) : "";
        // W4: ids
        if (p && m?.id !== undefined) {
          const id = m.id, a = ofPort(p.name);
          let t = took.get(conv);
          if (!t) took.set(conv, (t = new Map()));
          // (a broker that delivers again gives an id again, for the same message or for another enqueue of it, and its copies are of that)
          const again = !forgot(p.name, id, t.get(id));
          if (s.outcome === "received" && again && !redelivers(p.name)) {
            const copy = p.provided && !p.dedup;
            const outOfPlace = (e.breach ?? []).some((b) => b.breach.some((y) => y.includes("a copy out of place")));
            // (in process the runtime tells no copy from a message: whatever the host gives it is one)
            if (!(copy && (!durable || near.get(conv)?.some(([y]) => y === id) || anyOrder(pi) || outOfPlace))) return fail("W4", e, `'${id}' received again on '${p.name}', taken before${copy ? ", and behind more later messages of its queue than a copy can be" : ""}`);
          }
          if (s.outcome === "discarded" && !a.has(id) && !redelivers(p.name) && !(sem.kind[pi] === "exchange" && !p.provided))
            return fail("W4", e, `'${id}' discarded on '${p.name}' with no delivery of it before`);
          if (s.outcome === "replayed" && !t.has(id) && !redelivers(p.name)) return fail("W4", e, `'${id}' replayed on '${p.name}' with no delivery of it taken before`);
          // (a copy is no message of its queue: Lemma CP of durable-proof.md 4.7; one that was turned away before is not behind those taken since)
          const name = `${conv}\u0000${id}`;
          if (s.outcome === "received" && !again) { near.set(conv, behind(near.get(conv) ?? [], id, copyReach(sem, pi, forgets(p.name)), away.delete(name))); }
          else if ((s.outcome === "rejected" || s.outcome === "refused") && !t.has(id)) away.add(name);
          if (s.outcome === "rejected" || s.outcome === "refused") seenOf(p.name).turned++;
          // (a requires port and one with `dedup` number a message that they reject too)
          if (s.outcome === "received" || ((s.outcome === "rejected" || s.outcome === "refused") && (!p.provided || p.dedup))) sees(p.name, id);
          // (and on one with request clauses a request that it rejects has a record)
          if (s.outcome === "received" || s.outcome === "refused" || (s.outcome === "rejected" && p.contract.requests)) seenOf(p.name).takes++;
          if (s.outcome === "received" || ((s.outcome === "replayed" || s.outcome === "discarded") && !t.has(id))) t.set(id, seenOf(p.name).takes);
          a.add(id);
          // W5: a replay's copies are copies, with the ids its record's replies were first sent with
          const rk = `${conv}\u0000${id}`;
          const mine = s.sent.filter((y) => y.port === p.name && (sem.kind[pi] !== "keyed" || canonical(y.key as Json ?? null) === canonical(m.key as Json ?? null)));
          // (one that is received again on a port with `dedup` is another message: its broker's, or one whose id was forgotten)
          if (s.outcome === "received") replies.set(rk, mine.map((y) => y.id));
          if (s.outcome === "replayed") {
            if (s.sent.some((y) => y.copy !== true || typeof y.ref !== "string")) return fail("W5", e, `the replay of '${id}' sends a message that is not a copy with its own ref`);
            // (rule 12 of f9-redelivery-proof.md: the record of a message that a broker delivers again has the `Ack` of a later step too)
            const want = replies.get(rk), is = (ids: string[]) => !!want && canonical(want) === canonical(ids);
            if (!is(mine.map((y) => y.id)) && !(redelivers(p.name) && butOneAck(mine).some(is))) return fail("W5", e, `the replay of '${id}' sends ${JSON.stringify(mine.map((y) => y.id))}, its record's replies were sent as ${JSON.stringify(want ?? null)}`);
          }
        }
        // W7: an invisible step has no event, changes no component part but time, and is a rejection the gate makes. An opening refused past `max` has the one event that says so, which the properties see
        if (s.outcome === "rejected" || s.outcome === "discarded" || s.outcome === "replayed" || s.outcome === "refused") {
          const past = s.outcome === "refused", told = s.events.length === 1 && s.events[0].dir === "~" && s.events[0].msg === "Refused" && s.events[0].port === p?.name && canonical((s.events[0].key ?? null) as Json) === canonical((m?.key ?? null) as Json);
          if (past ? !told : s.events.length) return fail("W7", e, past ? "an opening refused past max whose one event is not its refusal" : `a step ${s.outcome} with events`);
          if (prev !== undefined && s.after !== undefined) {
            if (invisiblePart(s.after, past ? WATCHES : []) !== invisiblePart(prev, past ? WATCHES : [])) return fail("W7", e, `a step ${s.outcome} that changes the component part`);
            const had = new Set(shownIn(prev).map(whole));
            // (the part has the records of the message that each conversation is at. A broker may go back to one that it had replaced by another of its key, a breach, and that one's record is then in the part again, as
            // it was when it left it: it takes a later `Ack` only while the conversation is at its message)
            const back = (r: Shown) => !!sem.ports[r.p] && redelivers(sem.ports[r.p].name) && records.get(recordName(r)) === whole(r);
            if (shownIn(s.after).some((r) => !had.has(whole(r)) && !back(r))) return fail("W7", e, `a step ${s.outcome} that adds a dedup record`);
          }
          if (s.outcome === "rejected") {
            const why = p && m ? rejection(sem, pi, s, m) : null;
            if (s.reason !== "protocol" && s.reason !== "late" && s.reason !== "window") return fail("W7", e, `a rejection for '${String(s.reason)}', none of protocol, late or window`);
            if (why !== s.reason) return fail("W7", e, `a rejection for ${s.reason} that the gate computes as ${why ?? "taken"}`);
          }
        }
        if (s.after !== undefined) { prev = s.after; for (const r of shownIn(prev)) records.set(recordName(r), whole(r)); }
        // the messages appended, by outbox key (a durable log: the commit's outbox in order) or by id
        for (const y of s.sent) {
          // (what goes to a log of the store is in the commit itself, and in no queue)
          if (durable && sem.ports[portOf(y.port)]?.append) continue;
          j++;
          const k = durable ? `O:${e.v}:${e.c}:${j}` : (y.ref ?? y.id);
          const a = { v: e.v, c: e.c, port: y.port, ...(y.key !== undefined ? { key: y.key } : {}), id: y.id, ...(y.ref !== undefined ? { ref: y.ref } : {}) };
          appended.set(k, a);
          counts(unitOf(a, k), 1);
        }
      }
      // W6: a settlement names messages sent before and not settled, all that is left of one unit, a copy by its ref; and what a commit takes off with no word of a transport was sent, and is taken off once.
      // (On a port with `redeliver` the word on an answer that was taken off may still come: it says what the broker did with it)
      const named = (what: string, x: { keys?: string[]; ids: string[] }, each: (a: { port: string; v: number; c: string; key?: Value; off?: "settled" | "left" }, k: string) => WellFormed | undefined): WellFormed | undefined => {
        const keys = durable ? (x.keys ?? []) : x.ids;
        if (keys.length !== x.ids.length) return fail("W6", e, `${what} whose keys and ids differ in number`);
        for (const [n, k] of keys.entries()) {
          const a = appended.get(k);
          if (!a) return fail("W6", e, `${what} of ${k}, never sent`);
          if ((a.ref ?? a.id) !== x.ids[n]) return fail("W6", e, `${what} of ${k} by '${x.ids[n]}', not by its ${a.ref !== undefined ? "ref" : "id"}`);
          const bad = each(a, k);
          if (bad) return bad;
        }
        return undefined;
      };
      const units = new Set<string>();
      if (e.kind === "settlement" || e.settles) {
        const st = e.settles;
        if (!st || !Array.isArray(st.ids) || !st.ids.length || !["taken", "lost", "unknown"].includes(st.how)) return fail("W6", e, "a settlement with no messages or fate");
        const bad = named("a settlement", st, (a, k) => {
          if (a.v === e.v) return fail("W6", e, `a settlement of ${k}, which the same entry sends`);
          if (a.off === "settled" || (a.off && !redelivers(a.port))) return fail("W6", e, `a settlement of ${k}, ${a.off === "left" ? "taken off" : "settled"} before`);
          const u = unitOf(a, k);
          units.add(u);
          if (!a.off) counts(u, -1);
          a.off = "settled";
          return undefined;
        });
        if (bad) return bad;
        if (durable && units.size > 1) return fail("W6", e, "a settlement of messages of several units");
      }
      if (e.left) {
        const bad = named("a message taken off", e.left, (a, k) => {
          if (a.off) return fail("W6", e, `a message taken off, ${k}, ${a.off === "left" ? "taken off" : "settled"} before`);
          counts(unitOf(a, k), -1);
          a.off = "left";
          return undefined;
        });
        if (bad) return bad;
      }
      // (in process each message is settled by itself)
      const rest = durable ? [...units].reduce((n, u) => n + open.get(u)!, 0) : 0;
      if (rest) return fail("W6", e, `a settlement of a part of its unit: ${rest} more of its messages ${rest === 1 ? "is" : "are"} in it`);
    }
  }
  return { ok: true, header, entries };
}

/** W7: why the gate rejects the message `m` of step `s` on port `pi`, computed from the entry as the runtime computes it
 *  (`receiveIn` and `apply`): an instant outside its window after arrival (late), a date outside its window from the
 *  date clock of the step's own instant, or a timeline value outside its window from the step's reading (window), a
 *  message the component's protocol state does not allow (protocol); null when it would take it */
function rejection(sem: Semantics, pi: number, s: TraceStep, m: TraceMessage): string | null {
  const p = sem.ports[pi], fields = p.contract.messages.get(m.msg)?.fields;
  if (!fields) return "unknown message";
  const act = s.act as Extract<TraceAct, { type: "deliver" }>;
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
