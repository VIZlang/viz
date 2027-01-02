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
  logs?: Logged[]; // what the same commit did to each log of the store; absent when it touched none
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
 *  when there is one (so a manifest without any is the manifest of M3, hash included). `logs`: for each log that the instance ever changed, by its name, its last frame there. The log
 *  has the same on record, and a check asks that the two are equal: so a step of which the store applied one part alone shows. Present only when there is one */
export interface Manifest {
  v: number; c: CommitId; hprev: string | null; input: string[] | null; n: number; hout: string; live: LiveEntry[];
  tomb?: Tombstone[];
  logs?: Record<string, FrameName>;
}
/** A frame of a log: the count of the log after it, and its commit. Of two commits that were computed on one state only one is the frame, so the count alone is no name */
export interface FrameName { seen: number; c: CommitId }
/** `S(x)`, the register (2.1) */
export interface StateRecord { v: number; c: CommitId; payload: Json; man: Manifest }

/** The transaction `T` of a commit (2.3): `S'`, `C'`, `O'1..O'n`, and `K`, the keys to delete. `logs`: what the same frame does to logs of the store, one
 *  part for each log; `clock`: given by every commit on a store that has a log */
export interface Txn { state: StateRecord; commit: CommitRecord; outbox: OutboxEntry[]; del: RecordKey[]; logs?: LogPart[]; clock?: Clock }

/** What `read(x)` returns, as one snapshot (SA4): the register, every record of `x`, and the store's generation. */
export interface Snapshot { F: number; state: StateRecord | null; records: Map<RecordKey, StoredRecord> }

/** the reason of the stop record that a run writes as its host stops it */
export const CLEAN_STOP = "a clean stop";
/** how the reason ends of a stop that a peer caused, which refused this run as an older one */
export const REFUSED = "(R3)";

/** `full`: the disk has no room for the frame: nothing was changed, and the run goes on. Only of a store with a log. That a *log* has no room is
 *  no answer of the store: the rule says it before there is a commit */
export type CommitResult = "ok" | "conflict" | "fenced" | "full";
export type FenceResult = "ok" | "fenced";

/** What a look reads: the instances and their records, and the logs with their times, as they were at one moment */
export type Look = Pick<Store, "id" | "list" | "read" | "log" | "logs" | "times">;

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
  /** optional: once fenced, the logs of which the store may have lost an acknowledged frame, with what an operator is told: no step and no change is made on one */
  doubted?(): { log: string; why: string }[];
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

  // The logs of the store. Each is optional: a store without them has no log, and a program with one is refused on it
  /** The log of this name as it is now. It is the store's own state, to be read and not kept: what it says is of the moment until the next commit. So
   *  `read(x)`, and after it `log` and `body` in the same turn with no commit between, are one snapshot (SA4): the state, the row of its key, the first
   *  record that is not done, and its body */
  log?(name: string): LogState | undefined;
  /** the names of the logs, sorted */
  logs?(): string[];
  /** the body of the record at this place, whether it is in the log or kept aside; undefined: there is none (it has left). Throws when the bytes on
   *  the disk are not those that were written */
  body?(log: string, at: Position): Json | undefined;
  /** A commit without an instance, of one log: a retention, a floor, a registration, new limits, an append from outside. At one instant, as `commit`:
   *  `fenced` if `g < F`; `conflict` if the log has another count than its part names; else all of it applies. With no part it puts the clock on record.
   *  (Of one log: if the store did a part of a commit on two, each log would be right by itself, and there is no state that names both. log-store.md 3) */
  change?(g: number, T: LogTxn): CommitResult;
  /** The clock on record, and the closings that can still move a deadline. `least`: what `now` has to be at least, the clock on record and the time of the last record of each log:
   *  a run begins with the larger of it and the system's clock */
  times?(): { clock: Clock | null; closings: readonly Closing[]; least: number };
  /** what a host keeps outside the store too, so that an older copy of it can be told */
  identity?(): Identity;
  /** The same store for another component of the folder, which has instances of its own; the logs, the clock, the fence and the stop records are those of the store. One `fence(h)` of
   *  each component that is served is one fence of the store */
  view?(component: string): Store;
  /** the component whose instances this is, by the name that the logs know it by; absent for the one that the folder was made for, or the only one */
  readonly component?: string;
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

// ---------------------------------------------------------------------------------------------------------------------
// The logs of a store: the state of one and its changes (docs/design/log-proof.md 1.2 and 1.3), and what the store adds to them
// (docs/design/log-store.md). The rules (../log/rules.ts) make the changes. The store applies them, and knows none of the rules.

/** 128 random bits in hex, as `newNonce` draws them */
export type Id = string;
/** The canonical text of the value of a key. Two keys are the same when their texts are */
export type Key = string;
/** Where a record is: the life of the log, the layout, the piece, the offset. A log of 0.2.0 has one of each of the first three, and they are 0 */
export type Position = readonly [life: number, layout: number, piece: number, offset: number];

/** A record of a log without its body, as the rules see it. `size`: `sizeOf` its key and its body. `time`: of its append, by the clock of the store, which never goes back. `no`: the number of
 *  the append in the log, counted over all pieces; absent where it is the offset, and so for every record of a log of one piece. 0.2.0 writes none, and refuses a store that has one */
export interface Entry { at: Position; key: Key; size: number; time: number; no?: number }
/** The same, as the store has it. `hash`: the SHA-256 of its body. `gen`, `c`: the generation and the commit that appended it. `by`: the instance of that
 *  commit, and its version; absent when it had none (an append from outside) */
export interface StoredEntry extends Entry { hash: string; gen: number; c: CommitId; by?: { of?: string; x: string; v: number }; from?: Sender }
/** The name of an append of another store, or of a client: the registration under which it was sent, the incarnation that numbered it, and its number there
 *  (OL-8 and OL-17 (b) of 0.4-log.md). The form has the place for it from the start. 0.2.0 registers no sender, and refuses an append with one */
export interface Sender { registration: Id; incarnation: Id; n: number }

/** The records of a piece, in the order of their offsets. There can be holes. `count`, and `bytes`, the sum of the sizes, are the account of the store */
export interface Records extends Iterable<Entry> {
  readonly count: number;
  readonly bytes: number;
  /** the record at this offset, if it is there */
  get(offset: number): Entry | undefined;
  /** those at this offset and after it */
  from(offset: number): Iterable<Entry>;
  /** those of one key, at this offset and after it */
  of(key: Key, from?: number): Iterable<Entry>;
}
export interface Piece {
  layout: number; piece: number;
  /** the offset that the next record gets */
  end: number;
  /** 1 + the largest offset that left by age or for room; 0 if none did. On the wire a reader without a group starts here */
  start: number;
  records: Records;
}
/** `type`: the messages that it takes, which the store does not look into */
export interface Layout { pieces: number; type: Json }
export interface Limits {
  /** in ms */
  age?: number;
  /** `bytes` counts records; the bodies that are kept aside have a count of their own */
  room?: { bytes: number; policy: "refuse" | "oldest" };
  /** the largest size of one record */
  largest: number;
}
/** A group as its record in the log has it */
export interface GroupRecord {
  name: string; id: Id;
  /** the component, and the identity of its set of instances: drawn when it is first served on the store, and again when it begins with new instances */
  component: string; set: Id;
  by: "key";
  /** whether the contract of its port has `Truncated` */
  tells: boolean;
  /** what the registration said: where it began, for each piece, and how many records had left by then */
  began: { place: "end" | "left" | "beginning"; from: number[]; gone: number };
  /** one for each piece, in the order of `pieces`: what is in the log below it is done. As it is on record */
  floors: number[];
}
export interface Group extends GroupRecord { rows: ReadonlyMap<Key, Row> }
/** What a group has on one key, a record of the log. One with no member is no row */
export interface Row {
  /** the cursor: the position of the last message of the key that is done */
  c?: Position;
  /** the message, or the marker, that the component has had, and not ended with an `Ack` */
  h?: Held;
  /** the marker: what left up to here, and is not done, the group will not get */
  m?: Position;
  /** The body of `h` is kept aside, since its record left. By `keep` and `unkeep` alone: a change of the row does not touch it */
  kept?: { at: Position; size: number };
}
/** `by`: the instance that has it: of two that may be given one record, a late `Ack` of the one is not the other's. `mark`: it is a marker (`Truncated`), and not a record.
 *  `again`: absent while the component still works on it; else its part of the conversation is over without an `Ack`, and it is handed over again from this time on */
export interface Held { at: Position; by: string; mark?: true; again?: number }

export interface Log {
  name: string;
  /** the identity of the present life: another one is drawn when the log is made, made again, or restored */
  id: Id;
  /** how often a log of this name was made again in this store */
  life: number;
  /** in order; only the last takes appends */
  layouts: readonly Layout[];
  /** by layout, then by piece */
  pieces: readonly Piece[];
  limits: Limits;
  groups: readonly Group[];
  /** the sets of instances whose group was removed: none of them is registered here again */
  past: readonly Id[];
  /** how many frames have changed this log */
  seen: number;
  /** of the last restore: the logs of the store that were to get another identity after this one, each with the one that it had then. One that has it still is to get it yet */
  rest?: readonly { name: string; id: Id }[];
}
/** A log as the store has it. `c`: the commit that changed it last. `sum`: over the hashes of all that the log has, as that commit said it has to be.
 *  `found()`: the same over what is there. They are equal unless a part of a commit was lost, or applied where it should not have been (`checkLog`). `kept`: the bytes of the bodies kept aside. `last`: the last
 *  frame of an instance on this log */
export interface LogState extends Log { readonly c: CommitId; readonly sum: string; readonly kept: number; found(): string; last(by: { of?: string; x: string }): FrameName | undefined }

/** A change of a log. A frame has a list of them, which the store applies in their order */
export type Change =
  /** a log of a name that the store does not have: its part has `seen` 0. In 0.2.0 one layout, of one piece */
  | { do: "make"; id: Id; layouts: Layout[]; limits: Limits }
  /** at the end of the piece of its key in the last layout: the store gives the position */
  | { do: "append"; key: Key; size: number; time: number; body: Json; from?: Sender }
  /** the record goes. `start` of its piece becomes 1 + its offset, if that is larger */
  | { do: "leave"; at: Position; why: "age" | "room" }
  /** the row becomes this one; with none it goes */
  | { do: "row"; group: Id; key: Key; row?: { c?: Position; h?: Held; m?: Position } }
  /** The body of the record at `at` is kept aside for this row. `body` is given when that record left in a frame before this one; else it is in the log when
   *  this frame begins, and the store takes it from there */
  | { do: "keep"; group: Id; key: Key; at: Position; size: number; body?: Json }
  | { do: "unkeep"; group: Id; key: Key }
  | { do: "floor"; group: Id; piece: number; to: number }
  | { do: "register"; group: GroupRecord }
  /** the group, its rows and what is kept for it go, and its `set` is in `past` */
  | { do: "remove"; group: Id }
  | { do: "limits"; limits: Limits }
  /** the type of the last layout grows */
  | { do: "type"; type: Json }
  /** the log has another identity from here on: its store was restored. `rest`: see `Log` */
  | { do: "identity"; id: Id; rest?: { name: string; id: Id }[] };

/** What one frame does to one log. `seen`: the count of the log that the changes were computed on; with another one the store applies nothing of the frame. `sum`: what `LogState.sum` has to be after it.
 *  `partOf` computes it, for the one who commits: it is not the store that says it, so a store that does only a part is found out */
export interface LogPart { log: string; seen: number; changes: Change[]; sum: string }
/** a commit without an instance */
export interface LogTxn { c: CommitId; clock: Clock; log?: LogPart }
/** What a commit record says of one log: the count after it, and where its appends are, in their order, each with the hash of its body */
export interface Logged { log: string; seen: number; at: { at: Position; hash: string }[] }

/** The clock that a frame puts on record. `now`: never below the one before it. `next`: until when the next one is on record if the run goes on; at an orderly stop it
 *  is `now`. After a crash the store takes itself to have been open until `next`, and no longer than until the opening. `shut`, in a commit alone: the store was not open from
 *  then until `now`, though the run went on (a clock that was put on, a machine that slept): a closing as one between two runs */
export interface Clock { now: number; next: number; shut?: number }
/** a time at which the store was closed: until when it takes itself to have been open, and when it was opened */
export interface Closing { shut: number; open: number }
/** `incarnation`: drawn at each opening (OL-17 (b)). It is the nonce of the run, with which each of its commit ids begins */
export interface Identity { store: Id; incarnation: Id; generation: number; logs: { name: string; id: Id }[] }
