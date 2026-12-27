// The reference model of the store interface (docs/design/durable-proof.md 2.5): a map from instance to a register
// and a set of records, with `fence` and `commit` exactly as in 2.3 and durable-op6.md 3.1. It is the definition the
// proofs are stated against, the store the runtime's tests run on, and the model the engine is tested against.
// Records are kept as their canonical JSON (made here, by `canonical`, whoever wrote the record), so a read returns copies
// and no record is ever changed in place; records
// other than the state record are insert-only, and only a commit deletes one (2.1). In one process no fence can come
// between a commit's application and its answer, so this store answers `fenced` only to a commit of a generation below
// F; the fault-injecting store's `onApplied` makes the other case of durable-op6.md 3.1.
import { canonical, parsed } from "./canonical.js";
import { checkInstance, keyOf, newNonce, outboxOf, type CommitResult, type FenceResult, type Json, type RecordKey, type Snapshot, type StateRecord, type StopList, type Store, type StoredRecord, type Txn } from "./types.js";

/** the register (its text, and its version) and the records */
interface Inst { reg: string | null; v: number; recs: Map<RecordKey, string> }

/** `S` with each of its fields read once, so that its text and what is taken of it beside that are of one value (one that is not plain is
 *  given back as it is: `canonical` refuses it) */
const readOnce = (S: StateRecord): StateRecord => ([Object.prototype, null].includes(Object.getPrototypeOf(S) as null) ? { ...S } : S);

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
    if (g < this.F) return "fenced";
    if (this.version(x) !== expect || g !== this.F) return "conflict";
    // T applies whole or not at all: every record is encoded and every key checked (against the store and within T)
    // before anything changes, so a commit that throws leaves the store as it was; so is the instance id (an id the
    // engine's frames cannot carry exactly is refused by both stores alike)
    checkInstance(x);
    const S = readOnce(T.state), del = [...T.del], reg = canonical(S), recs = new Map<RecordKey, string>();
    for (const r of [T.commit, ...T.outbox]) {
      const k = keyOf(r);
      if (this.has(x, k) || recs.has(k)) throw new Error(`insert of an existing key ${k} of ${x}`);
      recs.set(k, canonical(r));
    }
    const i = this.inst(x);
    i.reg = reg; i.v = S.v;
    for (const [k, r] of recs) i.recs.set(k, r);
    for (const k of del) this.remove(x, k);
    return "ok";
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
    const recs = this.inst(x).recs, k = keyOf(r);
    if (recs.has(k)) throw new Error(`insert of an existing key ${k} of ${x}`);
    recs.set(k, canonical(r));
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
