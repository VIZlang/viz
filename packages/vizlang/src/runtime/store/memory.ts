// The reference model of the store interface (docs/design/durable-proof.md 2.5): a map from instance to a register
// and a set of records, with `fence` and `commit` exactly as in 2.3 and durable-op6.md 3.1. It is the definition the
// proofs are stated against, the store the runtime's tests run on, and the model the engine is tested against.
// Records are kept as their canonical JSON (made here, by `canonical`, whoever wrote the record), so a read returns copies
// and no record is ever changed in place; records
// other than the state record are insert-only, and only a commit deletes one (2.1). In one process no fence can come
// between a commit's application and its answer, so this store answers `fenced` only to a commit of a generation below
// F; the fault-injecting store's `onApplied` makes the other case of durable-op6.md 3.1.
// The logs of the store (log-store.md) are kept as logs.ts has them. Each component has instances of its own (`view`); the logs and the rest are of the store.
import { plain } from "./plain.js";
import { canonical, parsed } from "./canonical.js";
import { LogOf, lengthsOf, plan, takeParts, Times, type Plan, type TakenPart, type Who } from "./logs.js";
import { checkInstance, keyOf, newNonce, outboxOf, type Clock, type Closing, type CommitId, type CommitRecord, type CommitResult, type FenceResult, type Identity, type Json, type LogPart, type LogState, type LogTxn, type OutboxEntry, type Position, type RecordKey, type Snapshot, type StateRecord, type StopList, type Store, type StoredRecord, type Txn } from "./types.js";

/** the register (its text, and its version) and the records */
interface Inst { reg: string | null; v: number; recs: Map<RecordKey, string> }

/** `r` with each of its fields read once, so that its text and what is taken of it beside that (its key, its version) are of one value; throws
 *  on one that is not a plain object (an array's text has no field) */
function readOnce<T extends object>(r: T): T {
  if (![Object.prototype, null].includes(Object.getPrototypeOf(r) as null)) throw new TypeError("a transaction with a record that is not a plain object");
  return { ...r };
}

/** what a store takes of a transaction: the register (its text, and its version), each record's key and its text, and the keys to delete */
export interface Taken { reg: string; v: number; recs: Map<RecordKey, string>; del: RecordKey[]; on?: TakenLogs }
/** What a store takes of what a transaction does to logs, and of its clock: absent when it has neither. `bodies`: their texts, in the order of the changes that have one; `c`: its commit, and `gen` the generation */
export interface TakenLogs { c: CommitId; gen: number; parts: TakenPart[]; bodies: string[]; clock?: Clock }
/** the same of a commit without an instance. Throws as `takeTxn` does, and as it does it runs what the caller's `T` runs */
export function takeChange(g: number, T: LogTxn): TakenLogs {
  const { c, clock, log } = T;
  if (typeof c !== "string") throw new TypeError(`a transaction with a commit id of type ${typeof c}`);
  if ("logs" in T) throw new Error("a commit without an instance is of one log");
  return takeLogs(c, g, log && [log], clock);
}
function takeLogs(c: CommitId, gen: number, logs: readonly LogPart[] | undefined, clock: Clock | undefined): TakenLogs {
  const { now, next, shut } = clock ?? {};
  return { c, gen, ...takeParts(logs ?? []), ...(clock && { clock: { now: now!, next: next!, ...(shut !== undefined && { shut }) } }) };
}
/** What a transaction does to the logs, computed before anything of it applies: a plan for each part, and the clock */
export interface Staged { plans: Plan[]; clock: Clock }
/** throws unless what a key of `r` is made of, and the version compared by, are strings and whole numbers: a key made of anything else
 *  could be another each time, and another than its text has */
function plainKey(r: StateRecord | StoredRecord, entry: boolean): void {
  const refused = (what: string, v: unknown) => new TypeError(`a transaction with ${what} of type ${v === null ? "null" : typeof v}${typeof v === "number" ? ` (${v})` : ""}`);
  if (typeof r.c !== "string") throw refused("a commit id", r.c);
  if (!Number.isSafeInteger(r.v)) throw refused("a version", r.v);
  if (entry && (r as StoredRecord).kind !== "commit" && !Number.isSafeInteger((r as OutboxEntry).j)) throw refused("an entry's number", (r as OutboxEntry).j);
}
/** What a store takes of `T` before it changes anything. The four parts of `T`, the fields of its records and the keys to delete are each read
 *  once, and each record is encoded once: what lies deeper in a record is read by that encoding alone. Throws if a record of `T` is not JSON, if
 *  a key would not be made of plain values, or if one is there twice. This runs what the caller's `T` runs when it is read (an accessor, which
 *  may call the store): so a store asks again after it whether the commit still stands. `g`: the generation of the commit. On a store with a log its record has to say the same: the sum of a log has the generation that appended each record, and a
 *  start takes it from the frame */
export function takeTxn(x: string, T: Txn, g: number): Taken {
  const { state, commit, outbox, del, logs, clock } = T, S = readOnce(state), recs = new Map<RecordKey, string>();
  plainKey(S, false);
  const taken: Taken = { reg: canonical(S), v: S.v, recs, del: [...del] };
  for (const k of taken.del) if (typeof k !== "string") throw new TypeError(`a transaction with a key to delete of type ${k === null ? "null" : typeof k}`);
  for (const one of [commit, ...outbox]) {
    const r = readOnce(one);
    plainKey(r, true);
    const k = keyOf(r);
    if (recs.has(k)) throw new Error(plain(`insert of an existing key ${k} of ${x}`));
    recs.set(k, canonical(r));
    if (one !== commit || !(logs?.length || clock)) continue;
    const { gen } = r as CommitRecord;
    if (gen !== g) throw new TypeError(`a commit of the generation ${g} on a store with a log, whose record says ${typeof gen === "number" ? gen : typeof gen}`);
    taken.on = takeLogs(S.c, g, logs, clock);
  }
  return taken;
}

/** what the components of a store have in common */
class Shared {
  F = 0;
  /** R6: the generations that fenced the store, and the stop records (outside every instance) */
  fences: number[] = [];
  stopRecs = new Map<number, string>();
  /** the components of the generation `F`, and of each that has stopped its notice */
  served = new Map<string | undefined, string | null>();
  incarnation = "";
  readonly logs = new Map<string, LogOf<unknown>>();
  readonly times = new Times();
  readonly views = new Map<string, MemoryStore>();
  constructor(readonly sid: string, readonly uses?: (place: unknown, by: 1 | -1) => void) {}
  /** what the clock has to be at least */
  get least(): number { return Math.max(this.times.clock?.now ?? 0, ...[...this.logs.values()].map((l) => l.time)); }
}

/** of the notice of a run, the one of a component: all of it, when it served one or an operator gave it */
export function noticeOf(r: Json, component: string | undefined): Json {
  const of = (r as { of?: { component?: string; notice: Json }[] } | null)?.of;
  return Array.isArray(of) ? of.find((o) => o.component === component)?.notice ?? { reason: "a stop of a run that did not serve this component" } : r;
}

export class MemoryStore implements Store {
  private xs = new Map<string, Inst>();
  private readonly all: Shared;
  readonly component?: string;

  /** `id`: the store's id (durable-op6.md 2.2): drawn when the store is created, or given. `uses`: is told where the bodies are that the logs have (`LogOf`) */
  constructor(o: { id?: string; uses?: (place: unknown, by: 1 | -1) => void } = {}, of?: { all: Shared; component: string }) {
    this.all = of?.all ?? new Shared(o.id ?? newNonce(), o.uses);
    if (of) this.component = of.component;
  }
  private get F(): number { return this.all.F; }
  /** the components that have a view, by name */
  views(): ReadonlyMap<string, MemoryStore> { return this.all.views; }
  id(): string { return this.all.sid; }
  /** how many instances there are, of every component, and things of the logs */
  many(): number { return this.xs.size + [...this.all.views.values()].reduce((n, v) => n + v.xs.size, 0) + [...this.all.logs.values()].reduce((n, l) => n + l.many, 0); }
  view(component: string): MemoryStore {
    let v = this.all.views.get(component);
    if (!v) this.all.views.set(component, (v = new MemoryStore({}, { all: this.all, component })));
    return v;
  }

  fence(h: number): FenceResult {
    // (once the run has its stop record it does nothing more, and a component that comes then is one of no run)
    const { all } = this, joins = h === all.F && all.served.size > 0 && !all.served.has(this.component) && !all.stopRecs.has(h);
    if (h > all.F) { all.F = h; all.fences.push(h); all.served.clear(); all.incarnation = newNonce(); all.times.opens(); } else if (!joins) return "fenced";
    all.served.set(this.component, null);
    return "ok";
  }

  stop(g: number, notice: Json): void {
    const { F, served, stopRecs } = this.all, one = canonical(notice);
    if (stopRecs.has(g)) return;
    if (g !== F || served.size < 2 || !served.has(this.component)) { stopRecs.set(g, one); return; }
    // (one record of the run for all its components, when the last of them has stopped: until then it can still act)
    if (served.get(this.component) === null) served.set(this.component, one);
    if ([...served.values()].every((n) => n !== null)) stopRecs.set(g, canonical({ of: [...served].map(([name, n]) => ({ ...(name !== undefined && { component: name }), notice: JSON.parse(n!) as Json })) }));
  }
  stops(): StopList {
    return { stopped: [...this.all.stopRecs.keys()].sort((a, b) => a - b), fenced: [...this.all.fences].sort((a, b) => a - b) };
  }
  /** the notice of the stop record of `g`, if written: of a run with several components, the one of this component */
  stopRecord(g: number): Json | undefined { const r = this.all.stopRecs.get(g); return r === undefined ? undefined : noticeOf(JSON.parse(r) as Json, this.component); }

  read(x: string): Snapshot {
    const i = this.xs.get(x);
    const records = new Map<RecordKey, StoredRecord>();
    for (const [k, r] of i?.recs ?? []) records.set(k, parsed(r) as StoredRecord);
    return { F: this.F, state: i?.reg ? parsed(i.reg) as StateRecord : null, records };
  }

  commit(x: string, expect: number, g: number, T: Txn): CommitResult {
    const no = this.refuses(x, expect, g);
    if (no) return no;
    // T applies whole or not at all: every record is encoded and every key checked (against the store and within T)
    // before anything changes, so a commit that throws leaves the store as it was; so is the instance id (an id the
    // engine's frames cannot carry exactly is refused by both stores alike)
    checkInstance(x);
    const t = takeTxn(x, T, g), since = this.refuses(x, expect, g); // (a commit or a fence that an accessor of T made)
    if (since) return since;
    if (this.moved(t.on)) return "conflict";
    this.checkNew(x, t);
    this.apply(x, t, this.stage(t.on, { x, v: t.v }));
    return "ok";
  }
  change(g: number, T: LogTxn): CommitResult {
    const refuses = (): CommitResult | null => (g < this.F ? "fenced" : g !== this.F ? "conflict" : null), no = refuses();
    if (no) return no;
    const t = takeChange(g, T), since = refuses();
    if (since !== null) return since;
    if (this.moved(t)) return "conflict";
    this.applyLogs(t, this.stage(t)!);
    return "ok";
  }
  /** whether a log has had a frame since the one that a part was computed on */
  moved(t: TakenLogs | undefined): boolean { return t?.parts.some((p) => (this.all.logs.get(p.log)?.seen ?? 0) !== p.seen) ?? false; }
  /** What a transaction does to the logs, before anything of it applies (undefined: nothing, on a store that has none). Throws where it cannot apply */
  stage(t: TakenLogs | undefined, by?: { x: string; v: number }): Staged | undefined {
    if (!t?.parts.length && !this.all.logs.size) { if (t) throw new Error("a clock to put on record, and the store has no log"); return undefined; }
    const who: Who = { gen: t?.gen ?? 0, c: t?.c ?? "", ...(by && { by: { ...(this.component !== undefined && { of: this.component }), ...by } }) };
    const clock = this.all.times.sound(t?.clock, this.all.least, t?.parts ?? []);
    const plans = t!.parts.map((p) => {
      const made = plan(this.all.logs.get(p.log), p, who);
      if (made.sum !== p.sum) throw new Error(plain(`the log ${p.log}: the sum that a part names is not that of its changes`));
      return made;
    });
    return { plans, clock };
  }
  /** the answer to a commit that does not stand: of a fenced generation, or on another version than the store's */
  private refuses(x: string, expect: number, g: number): CommitResult | null {
    if (g < this.F) return "fenced";
    if (this.version(x) !== expect || g !== this.F) return "conflict";
    return null;
  }
  /** throws if `x` holds a key that the transaction inserts */
  checkNew(x: string, t: Taken): void {
    for (const k of t.recs.keys()) if (this.has(x, k)) throw new Error(plain(`insert of an existing key ${k} of ${x}`));
  }

  /** A transaction taken, at once: the register, the inserts, the deletes (2.3), and what it does to the logs. It runs no code of the caller, and does not throw */
  apply(x: string, t: Taken, staged?: Staged, placeOf?: (body: number) => unknown): void {
    const i = this.inst(x);
    if (staged) this.applyLogs(t.on!, staged, placeOf);
    i.reg = t.reg; i.v = t.v;
    for (const [k, r] of t.recs) i.recs.set(k, r);
    for (const k of t.del) i.recs.delete(k);
  }

  list(): string[] {
    return [...this.xs].filter(([, i]) => i.reg !== null || i.recs.size > 0).map(([x]) => x).sort();
  }

  outbox(x: string) { return outboxOf(this.read(x)); }

  // the logs
  /** `placeOf`: what each body of the transaction is found by; here its text */
  applyLogs(t: TakenLogs, { plans, clock }: Staged, placeOf: (body: number) => unknown = (b) => t.bodies[b]): void {
    let first = 0;
    t.parts.forEach((p, i) => {
      const from = first;
      this.made(p.log).apply(plans[i]!, (b) => placeOf(from + b));
      first += lengthsOf([p]).length;
    });
    this.all.times.put(clock);
  }
  /** the log of this name, and if there is none an empty one */
  made(name: string): LogOf<unknown> { let l = this.all.logs.get(name); if (!l) this.all.logs.set(name, (l = new LogOf<unknown>(name, this.all.uses))); return l; }
  log(name: string): LogState | undefined { return this.all.logs.get(name); }
  logs(): string[] { return [...this.all.logs.keys()].sort(); }
  body(log: string, at: Position): Json | undefined { const b = this.place(log, at); return b && JSON.parse(b.place as string) as Json; }
  /** the logs in the order in which they were made */
  inOrder(): LogOf<unknown>[] { return [...this.all.logs.values()]; }
  get clock(): Times { return this.all.times; }
  /** one operation of a commit on a log is `made(log).set` or `.register`; this is that of the clock */
  clockAt(c: Clock): void { this.all.times.put(c); }
  /** what the body at `at` is found by, and its hash */
  place(log: string, at: Position): { place: unknown; hash: string } | undefined { return this.all.logs.get(log)?.body(at); }
  times(): { clock: Clock | null; closings: Closing[]; least: number } { const { clock, closings } = this.all.times; return { clock, closings: [...closings], least: this.all.least }; }
  identity(): Identity { return { store: this.all.sid, incarnation: this.all.incarnation, generation: this.F, logs: this.logs().map((name) => ({ name, id: this.all.logs.get(name)!.id })) }; }

  /** the store's generation `F` */
  generation(): number { return this.F; }
  /** the version of `x`: its state record's, 0 without one */
  version(x: string): number { return this.xs.get(x)?.v ?? 0; }

  // The operations of a commit, one at a time (durable-p5.md FM1: W, I(k), D(k)). `commit` applies them at once; the
  // fault-injecting store (faulty.ts) applies them on its own schedule. The runtime never calls them.
  /** W: the register takes `S` */
  write(x: string, state: StateRecord): void { const S = readOnce(state), reg = canonical(S), i = this.inst(x); i.reg = reg; i.v = S.v; }
  /** I(k): the record is inserted; a key is never written twice (NU), so an existing key is an error */
  insert(x: string, r: StoredRecord): void {
    const one = readOnce(r), recs = this.inst(x).recs, k = keyOf(one);
    if (recs.has(k)) throw new Error(plain(`insert of an existing key ${k} of ${x}`));
    recs.set(k, canonical(one));
  }
  /** D(k): the key is deleted, if present */
  remove(x: string, k: RecordKey): void { this.xs.get(x)?.recs.delete(k); }
  /** whether `x` holds the record `k` */
  has(x: string, k: RecordKey): boolean { return this.xs.get(x)?.recs.has(k) ?? false; }

  private inst(x: string): Inst {
    let i = this.xs.get(x);
    if (!i) this.xs.set(x, (i = { reg: null, v: 0, recs: new Map() }));
    return i;
  }
}
