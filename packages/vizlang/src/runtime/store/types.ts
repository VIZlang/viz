// The store interface of the durable runtime (docs/design/durable-proof.md section 2, with the fencing of
// docs/design/durable-op6.md section 3): the records of an instance and their keys, the manifest, the transaction of a
// commit, and the operations. Every statement is per instance `x`; the store's generation `F` is store-wide.
import crypto from "node:crypto";
import { plain } from "./plain.js";
import type { Json } from "./canonical.js";

export type { Json };

/** A commit id: the run's nonce and a counter of the run (2.1). NU: two runs draw different nonces (5.6). */
export type CommitId = string;
export const commitId = (nonce: string, n: number): CommitId => `${nonce}.${n}`;
/** 128 random bits (NU, decision Q19) */
export const newNonce = (): string => crypto.randomBytes(16).toString("hex");

/** The largest instance id, in bytes of UTF-8, so that a frame's header with its hash stays within one 512-byte sector
 *  (6.3: 13 bytes, 342 characters of base64url, a point and 43 of the hash). */
export const MAX_INSTANCE_BYTES = 256;
/** whether a string with no lone surrogate is too long for an instance id; the adapter refuses a request to such a name */
export const instanceTooLong = (x: string): boolean => Buffer.byteLength(x, "utf8") > MAX_INSTANCE_BYTES;
/** Throws unless `x` is an instance id every store carries exactly: a string with no lone surrogate (its UTF-8 bytes,
 *  which a frame's header holds in base64url, then give it back unchanged) of at most MAX_INSTANCE_BYTES bytes. A commit checks it
 *  before anything changes, in the reference model and in the engine alike. */
export function checkInstance(x: string): void {
  if (typeof x !== "string") throw new TypeError(`an instance id must be a string, not ${typeof x}`);
  if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(x)) throw new Error(plain(`the instance id ${JSON.stringify(x)} holds a lone surrogate: UTF-8 cannot carry it`));
  if (instanceTooLong(x)) throw new Error(`an instance id longer than ${MAX_INSTANCE_BYTES} bytes of UTF-8`);
}

/** The key of a commit record `C(x, v, c)` or of an outbox entry `O(x, v, c, j)`, within its instance. Each carries
 *  its version and its commit id, so two commits never write one key (2.1). */
export type RecordKey = string;
export const commitKey = (v: number, c: CommitId): RecordKey => `C:${v}:${c}`;
export const outboxKey = (v: number, c: CommitId, j: number): RecordKey => `O:${v}:${c}:${j}`;
export interface ParsedKey { kind: "C" | "O"; v: number; c: CommitId; j: number }
/** the parts of a key; the commit id is all that lies between the version and, for an outbox entry, the last `:`, so
 *  an id that holds a `:` (a nonce given by the caller) is read whole */
export function parseKey(k: RecordKey): ParsedKey {
  const p = k.split(":"), kind = p[0], o = kind === "O";
  const v = Number(p[1]), j = o ? Number(p[p.length - 1]) : 0, c = p.slice(2, o ? -1 : undefined).join(":");
  if ((kind !== "C" && kind !== "O") || !c || !Number.isSafeInteger(v) || !Number.isSafeInteger(j)) throw new Error(`not a record key: ${k}`);
  return { kind, v, c, j };
}

/** The queue an outbox entry belongs to: its port, and its conversation on a keyed port. */
export interface Queue { port: string; conv?: Json }

/** The input of a commit record: its id (one, or the ids of a unit, 3.7), its port, and, when the request carried
 *  one, the sending store's id (`Viz-Store`, durable-op6.md 2.2). `content`: a hash of what each id asked for, when an
 *  adapter gives it (item9-proof.md 3.11); a record of an earlier version has none, and such a version reads one that does. */
export interface Input { ids: string[]; port: string; from?: string; content?: string[] }

/** `C(x, v, c)` (2.1; `gen` and the input's `from` by durable-op6.md 2.2) */
export interface CommitRecord {
  kind: "commit"; v: number; c: CommitId; gen: number;
  step: string; // the kind of step: a delivery, a timer, a settlement, an observation commit
  input: Input | null;
  response: Json; // the response given to the input (outcome, events, the ids it sent)
  trace: Json; // the step's trace entry (PO4)
  hprev: string | null; // the `hstate` of the commit that wrote the state record it replaced (none for the first): `stateHash`
  hstate: string; // the SHA-256 of the state record it wrote (see `prepare` for the one field it leaves out)
}
/** `O(x, v, c, j)`, j = 1..n (2.1) */
/** `alone`: the message is a unit of its own (Q1 of durable-proof.md, on a port with `redeliver`), and not one unit with the others that its commit put
 *  on its queue. It is a fact of the entry, so every run hands the same units, under any version of the program */
export interface OutboxEntry { kind: "outbox"; v: number; c: CommitId; j: number; queue: Queue; message: Json; alone?: true }
export type StoredRecord = CommitRecord | OutboxEntry;
export const keyOf = (r: StoredRecord): RecordKey => (r.kind === "commit" ? commitKey(r.v, r.c) : outboxKey(r.v, r.c, r.j));

export type InputStatus = "pending" | "acknowledged";
export type OutboxStatus = "unsettled" | "settled";
/** A key of `live` with the SHA-256 of its record (2.2). The statuses and the hold are fields of the manifest, not of
 *  the record: changing them changes no record and no hash. `held`: the generation of the run that holds the key
 *  (durable-op6.md R4, the deletion rule's D2). `exported`: the commit record's entry is in the export file, synced
 *  (item2-proof.md 2.3, the deletion rule's D3); set by a commit from the exporter's memory, never unset. */
export type LiveEntry =
  | { key: RecordKey; hash: string; kind: "commit"; input: { ids: string[]; status: InputStatus } | null; held?: number; exported?: true }
  | { key: RecordKey; hash: string; kind: "outbox"; status: OutboxStatus; held?: number };

/** A tombstone (durable-op6.md R6, section 6.2): a mark of a key that outlives the key's record, for a record a run of a
 *  lower generation may still act on and whose receiver cannot be fenced: the commit record of an input of a client
 *  outside VIZ (its input's ids), or an entry of the head unit of a queue to a peer outside VIZ (its queue). `hash` is
 *  the record's hash in the live set that marked it; `gens`, sorted, the generations that may still act on it. It is not
 *  a key of `live`: no check reads it (K2, K3), and it keeps no record. */
export interface Tombstone { key: RecordKey; input?: string[]; queue?: Queue; hash: string; gens: number[] }

/** `man` of a state record (2.2); `live` is sorted by key. `tomb`: the tombstones of R6, sorted by key, present only
 *  when there is one (so a manifest without any is the manifest of M3, hash included). */
export interface Manifest {
  v: number; c: CommitId; hprev: string | null; input: string[] | null; n: number; hout: string; live: LiveEntry[];
  tomb?: Tombstone[];
}
/** `S(x)`, the register (2.1) */
export interface StateRecord { v: number; c: CommitId; payload: Json; man: Manifest }

/** The transaction `T` of a commit (2.3): `S'`, `C'`, `O'1..O'n`, and `K`, the keys to delete. */
export interface Txn { state: StateRecord; commit: CommitRecord; outbox: OutboxEntry[]; del: RecordKey[] }

/** What `read(x)` returns, as one snapshot (SA4): the register, every record of `x`, and the store's generation. */
export interface Snapshot { F: number; state: StateRecord | null; records: Map<RecordKey, StoredRecord> }

/** the reason of the stop record that a run writes as its host stops it */
export const CLEAN_STOP = "a clean stop";
/** how the reason ends of a stop that a peer caused, which refused this run as an older one */
export const REFUSED = "(R3)";

export type CommitResult = "ok" | "conflict" | "fenced";
export type FenceResult = "ok" | "fenced";

/** What a look reads: the instances and their records, as they were at one moment */
export type Look = Pick<Store, "list" | "read">;

/** The operations of 2.3 (with durable-op6.md 3.1). Synchronous (decision Q13). */
export interface Store {
  /** at once: if `h > F`, `F := h` and `ok`; otherwise `fenced` */
  fence(h: number): FenceResult;
  /** optional: the store as it is, before this run's fence; it changes nothing. For a store whose `list` and `read` need the
   *  fence (VIZ's engine, durable-op6.md 4.7); of another, a look before the fence uses those two. A run that serves the
   *  store may be ahead of what it answers, so only a refusal may rest on it */
  look?(): Look;
  /** optional: once fenced, the instances of which the store may have lost an acknowledged commit, with what an operator is
   *  told: the run takes no step on them (Q12) */
  quarantined?(): { x: string; why: string }[];
  /** the state record of `x` (or none), every commit record and outbox entry of `x`, and `F`, as one snapshot */
  read(x: string): Snapshot;
  /** at one instant: if `g < F`, nothing changes and the answer is `fenced`; if the version of `x` is `expect` (0: no
   *  state record) and `g = F`, `T` applies whole and the answer is `ok` (or `fenced` if a fence came between that
   *  instant and the answer: the outcome is then unknown to the run, which stops as at a crash at χ2); otherwise
   *  nothing changes and the answer is `conflict` */
  commit(x: string, expect: number, g: number, T: Txn): CommitResult;
  /** every instance of which the store holds any record */
  list(): string[];
  /** a projection of `read(x)`: the outbox entries present and their status in `S(x).man.live` */
  outbox(x: string): { key: RecordKey; entry: OutboxEntry; status: OutboxStatus }[];
  /** R6: writes the stop record `STOP-g` of generation `g` with its notice, once (a second call changes nothing); no
   *  fence and no version: it changes no instance (durable-op6.md 3.1) */
  stop(g: number, notice: Json): void;
  /** R6: the generations whose stop record is written, and the generations that fenced the store (each `fence(h)`
   *  answered `ok`), each sorted */
  stops(): StopList;
  /** R6: the notice of the stop record of `g`, if it is written (an operator's carries `operator: true`: OL of
   *  durable-op6.md 6.4) */
  stopRecord(g: number): Json | undefined;
  /** the store's id (durable-op6.md 2.2): 128 random bits drawn once, when the store is created, the same for every run
   *  on it; the receivers' fence of R3 is keyed by it (`Viz-Store`). Read after the run's fence. */
  id(): string;
}

/** What `stops()` returns (durable-op6.md 3.1). */
export interface StopList { stopped: number[]; fenced: number[] }

/** `outbox(x)` computed from a snapshot */
export function outboxOf(D: Snapshot): { key: RecordKey; entry: OutboxEntry; status: OutboxStatus }[] {
  const out: { key: RecordKey; entry: OutboxEntry; status: OutboxStatus }[] = [];
  for (const e of D.state?.man.live ?? []) {
    const r = D.records.get(e.key);
    if (e.kind === "outbox" && r?.kind === "outbox") out.push({ key: e.key, entry: r, status: e.status });
  }
  return out;
}
