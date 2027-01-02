// The transaction of a commit (STEP line 6 of docs/design/durable-proof.md 3.3) and the deletion rule (3.4), with D1
// (docs/design/durable-p5.md section 4) and D2, the holds of docs/design/durable-op6.md R4; the tombstones of R6
// (durable-op6.md section 6.2), which add no clause to the deletion rule; D3, the export of the log
// (docs/design/item2-proof.md 2.3: a commit record is released only once its entry is exported); and the chain link
// of I2-F5 (a), `hprev` is the `hstate` of the commit that wrote the state record read (`stateHash`).
import { canonical, sha256, sha256With, type Json } from "./canonical.js";
import { commitKey, outboxKey, parseKey, type Clock, type CommitId, type CommitRecord, type FrameName, type Input, type LiveEntry, type Logged, type LogPart, type OutboxEntry, type Queue, type RecordKey, type Snapshot, type StateRecord, type Tombstone, type Txn } from "./types.js";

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

/** whether the entry of the commit record `r` is whole, and no `short` one: of a run that kept a trace. One that keeps none leaves it in the store, for a later run to export (item2-proof.md 2.3). By the text that
 *  both are written with (`commitSteps` of ../durable/index.ts), since each commit asks it of each record that it would let go */
const WHOLE = /^\{"form":\d+,"kind":"[a-z_]+"(?!,"short":true[,}])/;
const isWhole = (r: CommitRecord | OutboxEntry | undefined): boolean => r?.kind === "commit" && typeof r.trace === "string" && WHOLE.test(r.trace);

/**
 * The SHA-256 a commit takes of the state record `S` it writes (`hstate`), and the next commit of the record it reads
 * (`hprev`, I2-F5 (a)): `S` with its own commit's entry of `live` holding the empty hash. That entry holds the hash of
 * the commit record, which holds `hstate`, so neither can cover the other; the rest of `S` is as written (a status or a
 * mark changes only a later state record). So `hprev` of a commit is `hstate` of the commit before it on every chain.
 */
export function stateHash(S: StateRecord): string {
  const own = commitKey(S.v, S.c), hash = S.man.live.find((e) => e.key === own)?.hash;
  // (of a record as it was read, out of its text. That text has the entry's hash so, and a string of the record that has these characters has them escaped: where they are once, they are that entry's)
  const kept = hash === undefined ? null : sha256With(S, `"hash":${JSON.stringify(hash)}`, '"hash":""');
  return kept ?? sha256({ ...S, man: { ...S.man, live: S.man.live.map((e) => (e.key === own ? { ...e, hash: "" } : e)) } });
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
  outbox?: { queue: Queue; message: Json; alone?: true }[];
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
  /** outbox entries the step found taken by their receiver (the runtime's lazy receipt, durable-l0.md section 3): marked
   *  `settled` with no hand-off of this run answered, so a hold on them stays (R4's own lift needs the settlement of
   *  an answered hand-off) until the stop records lift it (O2 (b), `stopLifts`) */
  settledBy?: RecordKey[];
  /** D3 (item2-proof.md 2.3), when the runtime keeps a log: a commit record is released only once the read's live set
   *  marks it `exported` (when it keeps none, one that a run with a log wrote is too); and the keys the exporter has exported (its memory, `exported(x)`), which this commit marks */
  d3?: boolean;
  exported?: ReadonlySet<RecordKey>;
  /** R6 (durable-op6.md 6.2), when the runtime applies it: whether the receiver of a queue is outside VIZ (a peer that
   *  cannot be fenced), the generations that fenced the store, and the stop records found by the listing made before
   *  the read `read` (never one made after it: a stop record listed after the check would lift a tombstone that names
   *  an effect made after that check) */
  r6?: { outside: (q: Queue) => boolean; fenced: readonly number[]; stopped: ReadonlySet<number> };
  /** what the step does to logs of the store (`partOf`, for each of them), and the clock, which every commit puts on record on a store that has a log */
  logs?: { part: LogPart; logged: Logged; frame: FrameName }[]; clock?: Clock;
}

/** the generation of the commit that wrote key `k` (its commit record's `gen`), or 0 when that record is gone (every
 *  generation then counts: a superset) */
function genOf(D: Snapshot, k: RecordKey): number {
  const p = parseKey(k), r = D.records.get(commitKey(p.v, p.c));
  return r?.kind === "commit" ? r.gen : 0;
}
/** R6, and O2 (b) for holds: the generations below `upTo` that may still act on key `k` of the read: those from the
 *  generation of the commit that wrote it up to `upTo - 1` that fenced the store and whose stop record the listing
 *  made before the read did not find (a run's own stop record, R6, or an operator's, OL) */
export function mayAct(s: Pick<StepSpec, "read" | "r6">, k: RecordKey, upTo: number): number[] {
  const r6 = s.r6!, lo = genOf(s.read, k);
  return r6.fenced.filter((h) => h >= lo && h < upTo && !r6.stopped.has(h));
}

/**
 * O2 (b): whether a hold of `D`'s live set waits on a stop record not found yet: a generation that fenced the store
 * (`fenced`), from that of the commit that wrote the held key up to below the hold, whose stop record is not in
 * `stopped`. While one does, the stop records are listed again before each read (a run stopped later, by itself or by
 * the operator, then lifts the hold at the next commit, as a tombstone's lift does), whatever else the read holds.
 */
export function holdsWait(D: Snapshot, fenced: readonly number[], stopped: ReadonlySet<number>): boolean {
  return (D.state?.man.live ?? []).some((e) => {
    if (e.held === undefined) return false;
    const lo = genOf(D, e.key);
    return fenced.some((h) => h >= lo && h < e.held! && !stopped.has(h));
  });
}

/**
 * O2 (b) of durable-op6.md (section 10), with R4: the holds of the read's live set that the stop records lift. A hold
 * of generation `h` keeps a record while a run below `h` may still act on it (R4); once the listing made before the
 * read has found the stop record of every generation below `h` that may have acted on it (`mayAct`: a run's own stop
 * record, which it writes after its last effect, Fact S, or the operator's, OL), no such run can, and the commit lifts
 * the hold, as R6 lifts a tombstone. It is the one lift of a hold that needs no answer of the record's receiver, so it
 * also lifts the hold of an outbox entry a lazy receipt settled, which no answered hand-off can. Only with R6's listing
 * (`r6`). Returns the keys whose hold it lifts, each with the generations whose stop records lifted it.
 */
export function stopLifts(s: StepSpec): { key: RecordKey; gens: number[] }[] {
  if (!s.r6) return [];
  const out: { key: RecordKey; gens: number[] }[] = [];
  // judged on the hold the commit would keep: the read's, raised by this commit's R4 (a lift judged on the read's hold
  // alone would drop a hold R4 just raised against a run that has not stopped)
  const held = heldAfterR4(s);
  for (const e of s.read.state?.man.live ?? []) {
    const h = held.get(e.key);
    if (h === undefined || mayAct(s, e.key, h).length) continue;
    const lo = genOf(s.read, e.key);
    out.push({ key: e.key, gens: s.r6.fenced.filter((g) => g >= lo && g < h) });
  }
  return out;
}

/**
 * R4: the hold of each key of the read's live set once this commit's R4 has raised its own. A commit computed from a
 * state record of a lower generation holds every key a lower run may still act on and whose receiver can be fenced:
 * every unsettled outbox entry, and every unreleased commit record of an input from a VIZ sender (`from` set). A key
 * not held is absent. The one statement of R4, for `prepare` and `stopLifts` alike.
 */
function heldAfterR4(s: StepSpec): Map<RecordKey, number> {
  const D = s.read, Lr = D.state?.man.live ?? [];
  const head = D.state ? D.records.get(commitKey(D.state.v, D.state.c)) : null;
  const readGen = head?.kind === "commit" ? head.gen : 0;
  const out = new Map<RecordKey, number>();
  for (const e of Lr) {
    let h = e.held;
    if (readGen < s.g && !released(e, D.state, s.index)) {
      const r = D.records.get(e.key);
      const hold = e.kind === "outbox" ? e.status === "unsettled" : e.input !== null && r?.kind === "commit" && r.input?.from !== undefined;
      if (hold) h = Math.max(e.held ?? 0, s.g);
    }
    if (h !== undefined) out.set(e.key, h);
  }
  return out;
}

/** Q1 (durable-proof.md 3.5, PUBLISH line 2): the first unit of a queue, of its unsettled entries `es`: of the oldest commit that has one, the first entry
 *  where it goes alone, and otherwise all of them. In order */
export function firstUnit(es: OutboxEntry[]): OutboxEntry[] {
  const [h, ...more] = [...es].sort((a, b) => a.v - b.v || a.j - b.j);
  return !h ? [] : h.alone ? [h] : [h, ...more.filter((e) => e.v === h.v && e.c === h.c)];
}

/**
 * R6's mark and lift (durable-op6.md 2.3 and 6.2). The tombstones of the read's manifest, less the generations whose
 * stop record the listing before the read found (a tombstone left with none goes); and, on a commit computed from a
 * state record of a lower generation, a tombstone for every key of the read's live set that a lower run may still act
 * on and whose receiver cannot be fenced: a commit record with an input from a client outside VIZ (`from` unset) that
 * is `pending`, or `acknowledged` within the response index; and the unsettled entries of the head unit (`firstUnit`)
 * of each queue to a peer outside VIZ. Its generations: those from the record's generation (its
 * commit record's `gen`; every generation when that record is gone, a superset) to `g - 1` that fenced the store and
 * whose stop record was not found. A later takeover adds its range to a tombstone already there.
 */
function tombstones(s: StepSpec, readGen: number): Tombstone[] {
  const r6 = s.r6!, D = s.read, Lr = D.state?.man.live ?? [];
  const tomb = new Map<RecordKey, Tombstone>();
  for (const t of D.state?.man.tomb ?? []) {
    const gens = t.gens.filter((h) => !r6.stopped.has(h));
    if (gens.length) tomb.set(t.key, { ...t, gens });
  }
  // a commit computed from a lower generation's state record (as R4's holds)
  if (s.g > readGen) {
    const mark = (e: LiveEntry, extra: Pick<Tombstone, "input" | "queue">) => {
      const gens = mayAct(s, e.key, s.g);
      if (!gens.length) return;
      const was = tomb.get(e.key);
      tomb.set(e.key, { key: e.key, ...extra, hash: was?.hash ?? e.hash, gens: [...new Set([...(was?.gens ?? []), ...gens])].sort((a, b) => a - b) });
    };
    // the head unit of each queue
    const queues = new Map<string, OutboxEntry[]>();
    for (const e of Lr) {
      const r = D.records.get(e.key);
      if (e.kind !== "outbox" || e.status !== "unsettled" || r?.kind !== "outbox") continue;
      const q = canonical(r.queue), es = queues.get(q);
      if (es) es.push(r); else queues.set(q, [r]);
    }
    const heads = new Set([...queues.values()].flatMap((es) => firstUnit(es).map((r) => outboxKey(r.v, r.c, r.j))));
    for (const e of Lr) {
      const r = D.records.get(e.key);
      if (e.kind === "commit" && e.input && r?.kind === "commit" && r.input && r.input.from === undefined
        && (e.input.status === "pending" || s.index.has(e.key))) mark(e, { input: [...e.input.ids] });
      if (e.kind === "outbox" && e.status === "unsettled" && r?.kind === "outbox" && r6.outside(r.queue) && heads.has(e.key)) mark(e, { queue: r.queue });
    }
  }
  return [...tomb.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
}

/**
 * The transaction `T` of a commit (STEP line 6): the state record `S'` of version v+1, its commit record `C'`, its
 * outbox entries, and `K`, the keys the deletion rule releases from the live set of the read. `live(S')` is
 * `live(D)` less `K`, with the step's marks and holds, plus `C'` and the outbox entries (lemma P1).
 *
 * `hstate`, the SHA-256 of the state record the commit writes, is taken over `S'` with the hash of `C'` in its own
 * live entry left empty: `live(S')` holds the hash of `C'`, which holds `hstate`, so neither can cover the other.
 * The text of a record that was read is the store's own (canonical.ts), and the hashes here take it; `T` keeps no text.
 */
export function prepare(s: StepSpec): Txn {
  const D = s.read, read = D.state;
  const Lr = read?.man.live ?? [];
  // D3: one more conjunct of the release of a commit record (it only withholds releases): its entry is exported, or is one that waits for no export
  const K = Lr.filter((e) => released(e, read, s.index) && (e.kind !== "commit" || e.exported === true || (!s.d3 && !isWhole(D.records.get(e.key))))).map((e) => e.key);
  const recordOf = (k: RecordKey) => D.records.get(k);
  const head = read ? recordOf(commitKey(read.v, read.c)) : null;
  if (read && head?.kind !== "commit") throw new Error("prepare: the read lacks the commit record of its state record (its check did not pass)");
  const readGen = head?.kind === "commit" ? head.gen : 0;
  const m = new Map<RecordKey, LiveEntry>(Lr.map((e) => [e.key, e.kind === "commit" && e.input ? { ...e, input: { ...e.input } } : { ...e }]));

  // R4 (`heldAfterR4`): a commit computed from a state record of a lower generation holds every key a lower run may
  // still act on and whose receiver can be fenced
  for (const [k, h] of heldAfterR4(s)) m.get(k)!.held = h;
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
  for (const k of s.settledBy ?? []) {
    const e = m.get(k);
    if (e?.kind !== "outbox") throw new Error(`prepare: ${k} is not an outbox entry of the read`);
    e.status = "settled";
  }
  // O2 (b): a hold none of whose lower runs may still act on its record is lifted (`stopLifts`), on an entry a lazy
  // receipt settled too; the record is then released as any other, by a later commit (the deletion rule reads the live
  // set of the state record a commit read, where it is still held)
  for (const l of stopLifts(s)) { const e = m.get(l.key); if (e) delete e.held; }
  // a request of a VIZ sender whose echo is at least a hold's generation lifts the holds of that sender's records
  if (s.input && s.echo)
    for (const e of m.values()) {
      const r = recordOf(e.key);
      if (e.kind === "commit" && e.held !== undefined && e.held <= s.echo.fence && r?.kind === "commit" && r.input?.from === s.echo.from) delete e.held;
    }
  for (const k of K) m.delete(k);
  // D3: the exporter's marks (a mark is never unset; a key the read no longer holds is not marked)
  for (const k of s.exported ?? []) { const e = m.get(k); if (e?.kind === "commit") e.exported = true; }

  const v = (read?.v ?? 0) + 1, c = s.c;
  const outbox: OutboxEntry[] = (s.outbox ?? []).map((o, i) => ({ kind: "outbox", v, c, j: i + 1, queue: o.queue, message: o.message, ...(o.alone ? { alone: true as const } : {}) }));
  const input = s.input ?? null;
  const ck = commitKey(v, c);
  m.set(ck, { key: ck, hash: "", kind: "commit", input: input ? { ids: [...input.ids], status: "pending" } : null });
  for (const o of outbox) m.set(outboxKey(v, c, o.j), { key: outboxKey(v, c, o.j), hash: sha256(o), kind: "outbox", status: "unsettled" });
  const live = [...m.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  // I2-F5 (a): the hash of the state record read, taken as the commit that wrote it took its `hstate`
  const hprev = read ? stateHash(read) : null;
  const tomb = s.r6 ? tombstones(s, readGen) : [], parts = s.logs ?? [];
  const logs = { ...read?.man.logs, ...Object.fromEntries(parts.map((p) => [p.part.log, p.frame])) }; // (an earlier frame of each log that this commit leaves alone)
  const state: StateRecord = { v, c, payload: s.payload, man: { v, c, hprev, input: input ? [...input.ids] : null, n: outbox.length, hout: sha256(outbox), live, ...(tomb.length ? { tomb } : {}), ...(Object.keys(logs).length ? { logs } : {}) } };
  // (`stateHash` of the state record as it is stored: its commit's own entry has the empty hash until this record has its own)
  const commit: CommitRecord = {
    kind: "commit", v, c, gen: s.g, step: s.step, input, response: s.response ?? null, trace: s.trace ?? null, hprev, hstate: sha256(state), ...(parts.length ? { logs: parts.map((p) => p.logged) } : {}),
  };
  m.get(ck)!.hash = sha256(commit);
  return { state, commit, outbox, del: K, ...(parts.length ? { logs: parts.map((p) => p.part) } : {}), ...(s.clock ? { clock: s.clock } : {}) };
}
