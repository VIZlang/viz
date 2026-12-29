// The reference model of the store interface (docs/design/durable-proof.md 2.5): a map from instance to a register
// and a set of records, with `fence` and `commit` exactly as in 2.3 and durable-op6.md 3.1. It is the definition the
// proofs are stated against, the store the runtime's tests run on, and the model the engine is tested against.
// Records are kept as their canonical JSON (made here, by `canonical`, whoever wrote the record), so a read returns copies
// and no record is ever changed in place; records
// other than the state record are insert-only, and only a commit deletes one (2.1). In one process no fence can come
// between a commit's application and its answer, so this store answers `fenced` only to a commit of a generation below
// F; the fault-injecting store's `onApplied` makes the other case of durable-op6.md 3.1.
import { plain } from "./plain.js";
import { canonical, parsed } from "./canonical.js";
import { checkInstance, keyOf, newNonce, outboxOf, type CommitResult, type FenceResult, type Json, type OutboxEntry, type RecordKey, type Snapshot, type StateRecord, type StopList, type Store, type StoredRecord, type Txn } from "./types.js";

/** the register (its text, and its version) and the records */
interface Inst { reg: string | null; v: number; recs: Map<RecordKey, string> }

/** `r` with each of its fields read once, so that its text and what is taken of it beside that (its key, its version) are of one value; throws
 *  on one that is not a plain object (an array's text has no field) */
function readOnce<T extends object>(r: T): T {
  if (![Object.prototype, null].includes(Object.getPrototypeOf(r) as null)) throw new TypeError("a transaction with a record that is not a plain object");
  return { ...r };
}

/** what a store takes of a transaction: the register (its text, and its version), each record's key and its text, and the keys to delete */
export interface Taken { reg: string; v: number; recs: Map<RecordKey, string>; del: RecordKey[] }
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
 *  may call the store): so a store asks again after it whether the commit still stands */
export function takeTxn(x: string, T: Txn): Taken {
  const { state, commit, outbox, del } = T, S = readOnce(state), recs = new Map<RecordKey, string>();
  plainKey(S, false);
  const taken: Taken = { reg: canonical(S), v: S.v, recs, del: [...del] };
  for (const k of taken.del) if (typeof k !== "string") throw new TypeError(`a transaction with a key to delete of type ${k === null ? "null" : typeof k}`);
  for (const one of [commit, ...outbox]) {
    const r = readOnce(one);
    plainKey(r, true);
    const k = keyOf(r);
    if (recs.has(k)) throw new Error(plain(`insert of an existing key ${k} of ${x}`));
    recs.set(k, canonical(r));
  }
  return taken;
}

export class MemoryStore implements Store {
  private F = 0;
  private xs = new Map<string, Inst>();
  /** R6: the generations that fenced the store, and the stop records (outside every instance) */
  private fences: number[] = [];
  private stopRecs = new Map<number, string>();
  /** the store's id (durable-op6.md 2.2): drawn when the store is created, or given */
  private readonly sid: string;

  constructor(o: { id?: string } = {}) { this.sid = o.id ?? newNonce(); }
  id(): string { return this.sid; }

  fence(h: number): FenceResult {
    if (h > this.F) { this.F = h; this.fences.push(h); return "ok"; }
    return "fenced";
  }

  stop(g: number, notice: Json): void {
    if (!this.stopRecs.has(g)) this.stopRecs.set(g, canonical(notice));
  }
  stops(): StopList {
    return { stopped: [...this.stopRecs.keys()].sort((a, b) => a - b), fenced: [...this.fences].sort((a, b) => a - b) };
  }
  /** the notice of the stop record of `g`, if written */
  stopRecord(g: number): Json | undefined { const r = this.stopRecs.get(g); return r === undefined ? undefined : JSON.parse(r); }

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
    const t = takeTxn(x, T), since = this.refuses(x, expect, g); // (a commit or a fence that an accessor of T made)
    if (since) return since;
    this.checkNew(x, t);
    this.apply(x, t);
    return "ok";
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

  /** a transaction taken, at once: the register, the inserts, the deletes (2.3). It runs no code of the caller, and does not throw */
  apply(x: string, t: Taken): void {
    const i = this.inst(x);
    i.reg = t.reg; i.v = t.v;
    for (const [k, r] of t.recs) i.recs.set(k, r);
    for (const k of t.del) i.recs.delete(k);
  }

  list(): string[] {
    return [...this.xs].filter(([, i]) => i.reg !== null || i.recs.size > 0).map(([x]) => x).sort();
  }

  outbox(x: string) { return outboxOf(this.read(x)); }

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
