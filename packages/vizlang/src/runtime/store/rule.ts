// The transaction of a commit (STEP line 6 of docs/design/durable-proof.md 3.3) and the deletion rule (3.4), with D1
// (docs/design/durable-p5.md section 4) and D2, the holds of docs/design/durable-op6.md R4.
import { sha256, type Json } from "./canonical.js";
import { commitKey, outboxKey, type CommitId, type CommitRecord, type Input, type LiveEntry, type OutboxEntry, type Queue, type RecordKey, type Snapshot, type StateRecord, type Txn } from "./types.js";

/**
 * Whether the live set of the state record `read` releases the key of `e` (the deletion rule, 3.4): a commit computed
 * from a read of `read` deletes exactly the keys it releases.
 * - a held key is not released (D2);
 * - an outbox entry is released once marked `settled`;
 * - a commit record without an input is released, except the commit record of `read` itself (D1);
 * - a commit record with an input is released once marked `acknowledged` and out of the response index of `read`
 *   (`index`: the keys of the commit records that the index of `read`'s payload names).
 */
export function released(e: LiveEntry, read: { v: number; c: CommitId } | null, index: ReadonlySet<RecordKey>): boolean {
  if (e.held !== undefined) return false;
  if (e.kind === "outbox") return e.status === "settled";
  if (e.input === null) return !(read !== null && e.key === commitKey(read.v, read.c));
  return e.input.status === "acknowledged" && !index.has(e.key);
}

/** What the runtime gives for one commit; everything else of `T` follows from the read. */
export interface StepSpec {
  /** the read `D` whose check passed (STEP lines 1 and 2) */
  read: Snapshot;
  /** the new commit's id, and the generation of the run that computes it */
  c: CommitId; g: number;
  /** the payload of the new state record (3.2) */
  payload: Json;
  /** the kind of step, its input (none for a timer, a settlement, an observation commit), its response and trace entry */
  step: string; input?: Input | null; response?: Json; trace?: Json;
  /** the messages the step sent, in order */
  outbox?: { queue: Queue; message: Json }[];
  /** the response index of the payload of `read`'s state record: the keys of the commit records it names */
  index: ReadonlySet<RecordKey>;
  /** acked(x): the commit records whose input the executor acknowledged since its last commit on `x` */
  acked: ReadonlySet<RecordKey>;
  /** the run's first commit on `x`: it also marks `acknowledged` every `pending` record (of an earlier run, 3.3) */
  firstOfRun: boolean;
  /** a settlement commit: the outbox entries of the unit it settles (3.5 line 7), handed by this run */
  settles?: RecordKey[];
  /** the input's sending store and the generation of this store it echoes (`Viz-Fence`), for R4's lift */
  echo?: { from: string; fence: number };
}

/**
 * The transaction `T` of a commit (STEP line 6): the state record `S'` of version v+1, its commit record `C'`, its
 * outbox entries, and `K`, the keys the deletion rule releases from the live set of the read. `live(S')` is
 * `live(D)` less `K`, with the step's marks and holds, plus `C'` and the outbox entries (lemma P1).
 *
 * `hstate`, the SHA-256 of the state record the commit writes, is taken over `S'` with the hash of `C'` in its own
 * live entry left empty: `live(S')` holds the hash of `C'`, which holds `hstate`, so neither can cover the other.
 */
export function prepare(s: StepSpec): Txn {
  const D = s.read, read = D.state;
  const Lr = read?.man.live ?? [];
  const K = Lr.filter((e) => released(e, read, s.index)).map((e) => e.key);
  const recordOf = (k: RecordKey) => D.records.get(k);
  const head = read ? recordOf(commitKey(read.v, read.c)) : null;
  if (read && head?.kind !== "commit") throw new Error("prepare: the read lacks the commit record of its state record (its check did not pass)");
  const readGen = head?.kind === "commit" ? head.gen : 0;
  const m = new Map<RecordKey, LiveEntry>(Lr.map((e) => [e.key, e.kind === "commit" && e.input ? { ...e, input: { ...e.input } } : { ...e }]));

  // R4: a commit computed from a state record of a lower generation holds every key a lower run may still act on and
  // whose receiver can be fenced: every unsettled outbox entry, and every unreleased commit record of an input from a
  // VIZ sender (`from` set)
  if (readGen < s.g)
    for (const e of Lr) {
      if (K.includes(e.key)) continue;
      const r = recordOf(e.key);
      const hold = e.kind === "outbox" ? e.status === "unsettled" : e.input !== null && r?.kind === "commit" && r.input?.from !== undefined;
      if (hold) m.get(e.key)!.held = Math.max(e.held ?? 0, s.g);
    }
  // the marks: acked(x), and on the run's first commit every pending record
  for (const e of m.values())
    if (e.kind === "commit" && e.input?.status === "pending" && (s.acked.has(e.key) || s.firstOfRun)) e.input.status = "acknowledged";
  // a settlement marks its unit settled, and lifts the unit's hold when the hand-off's generation is at least the hold's
  for (const k of s.settles ?? []) {
    const e = m.get(k);
    if (e?.kind !== "outbox") throw new Error(`prepare: ${k} is not an outbox entry of the read`);
    e.status = "settled";
    if (e.held !== undefined && e.held <= s.g) delete e.held;
  }
  // a request of a VIZ sender whose echo is at least a hold's generation lifts the holds of that sender's records
  if (s.input && s.echo)
    for (const e of m.values()) {
      const r = recordOf(e.key);
      if (e.kind === "commit" && e.held !== undefined && e.held <= s.echo.fence && r?.kind === "commit" && r.input?.from === s.echo.from) delete e.held;
    }
  for (const k of K) m.delete(k);

  const v = (read?.v ?? 0) + 1, c = s.c;
  const outbox: OutboxEntry[] = (s.outbox ?? []).map((o, i) => ({ kind: "outbox", v, c, j: i + 1, queue: o.queue, message: o.message }));
  const input = s.input ?? null;
  const ck = commitKey(v, c);
  m.set(ck, { key: ck, hash: "", kind: "commit", input: input ? { ids: [...input.ids], status: "pending" } : null });
  for (const o of outbox) m.set(outboxKey(v, c, o.j), { key: outboxKey(v, c, o.j), hash: sha256(o), kind: "outbox", status: "unsettled" });
  const live = [...m.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const hprev = read ? sha256(read) : null;
  const state: StateRecord = { v, c, payload: s.payload, man: { v, c, hprev, input: input ? [...input.ids] : null, n: outbox.length, hout: sha256(outbox), live } };
  const commit: CommitRecord = {
    kind: "commit", v, c, gen: s.g, step: s.step, input, response: s.response ?? null, trace: s.trace ?? null, hprev, hstate: sha256(state),
  };
  m.get(ck)!.hash = sha256(commit);
  return { state, commit, outbox, del: K };
}
