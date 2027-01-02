// The durable runtime (item 1 of 0.2, milestones M4a, M4b-1 and M4b-2 of docs/design/durable-proof.md, section 9): the thin
// runtime of ../index.ts with every instance kept in a store (../store/), as section 3 of durable-proof.md specifies,
// with the fencing of docs/design/durable-op6.md (R1 to R6). Its HTTP adapter is `serveDurable` of ../http.ts.
//
//   - The payload of a state record (3.2) is the 0.1 instance (`Runtime.exportInstance`), the response index (the last
//     `R` commits that took inputs, per port, and the count of entries it has dropped, Q10), the breaches found and
//     not yet reported (F3), and R3's receivers' fence: per sending store, the highest generation this instance has
//     taken (durable-op6.md 2.2), with, per port, the store that last answered a hand-off on it (for the echo), and the
//     monitors of Theorem 1' (4.7, `Monitors`).
//   - Theorem 1' (4.7, M4b-2): a copy taken on a provides port without `dedup` runs its handler, and is a breach out of
//     place or beyond its port's `dup` budget (`takeCopies`); a unit handed again to a receiver that may act on copies
//     is counted against the budget by an observation commit before it is handed (`countSteps`, Q16). Q10's bounds:
//     the ids and `dedup` records kept per port (`idHorizon`, `recordHorizon`), a copy whose record was dropped a
//     breach, not run. PO11 (po11-proof.md section 9): a finding before any step is committed with a deterministic id
//     (`findingSteps`), and the breach of a unit refused whole is identified by its occurrences (`occurrenceId`).
//   - R3 (durable-op6.md 2.3): a message of store S at a generation below fence[S] is refused (`StaleGeneration`: no
//     step, nothing changed); otherwise the commit that answers it sets fence[S], also when it rejects it
//     (L0-F22). An answer to a hand-off from S at a generation below fence[S] is no answer (the unit's outcome is unknown: it stays in flight); otherwise the
//     settlement that takes it sets fence[S]. A hand-off carries the echo of the receiving store's generation the
//     instance holds, and a request whose echo of this store is at least a hold's lifts the holds of its sender's
//     records (R4). An answer that refuses this run's generation stops the run (2.4).
//   - STEP (3.3): read, CHECK, the 0.1 step on the payload, one commit (its transaction from `prepare`: the deletion
//     rule with D1 and D2, the `acknowledged` marks of acked(x), the holds of R4 and the tombstones of R6), CHECK
//     after the commit whatever its result, the acknowledgement, CHECK after it (5.4), then the timers, the reports
//     and the publishers. A refused step commits only what its monitors recorded (an observation commit, Q17).
//   - The retry of an acknowledged input (3.7) is answered from the commit record the response index names, with no
//     step; a unit receipt (one message of a queue, or several) is taken in one commit or not at all (3.7, Q1,
//     EA5).
//   - PUBLISH (3.5): one publisher per queue, sequential (Q9): it hands the first unit (every unsettled entry of the
//     oldest commit with one on the queue, Q1; or the first one alone, on a port with `redeliver`), checks, and hands the next only once the settlement of that unit is
//     committed. A transport that cannot tell whether the peer took a unit answers `unknown`: the unit stays in
//     flight (never settled `lost`, roadmap-1.0.md Q3, D-FT-1). A `lost` answer (this attempt never written) settles a
//     unit only when no other attempt may have reached the receiver: not after an attempt of this run answered
//     `unknown`, not for a held unit (R4, O3), and not for a unit a lower run may have handed (Lemma U: the head unit of
//     each queue at this run's restart, noted in memory, `Mem.unknown`, whatever ended that run and whatever lifted the
//     hold since); such a unit is reported `unknown` and handed again at the next wake.
//   - RESTART (3.6, R5): fence, then check every instance the store lists before acting on any, then, for each, re-arm
//     the timers from the payload and report the pending breaches, and start the publishers.
//   - What a run owes (3.9, rule O): the timers due, the breaches committed and not reported and the units to hand are
//     read from the committed state, never kept for later in memory only. An operation of the store that throws for an
//     instance, or a clock that throws (or gives a reading that is refused) in its step, marks the instance as owed
//     (`owing`), whatever entry it cut, as does an error that cuts a publisher before its hand-off (a `copies` of the
//     host), and tells the host (`onOwed`), who wakes it later; the next entry that reads the instance and passes
//     its check (but a firing whose step is refused) arms, reports and hands them, as the restart does, and only then the mark is dropped.
//   - Fencing: every commit carries the run's generation; a check whose store generation is higher (K6), a commit
//     answered `fenced`, or a fence refused at the start stops the run as a crash: it sets its stop flag, then writes
//     its stop record `STOP-g` with its notice (R6). Every effect (an acknowledgement, a hand-off) tests the flag in
//     the same synchronous turn as it is made. The stop records are listed before the run's first read of an instance,
//     and before a read whenever a tombstone of the instance waits on a generation whose stop record the run has not
//     found; a commit lifts only on the stop records of the listing made before its read.
//   - The clock (roadmap-1.0.md Q7, D-FT-3): without a clock of the host, model time runs on a monotonic source within
//     a run, and starts each run at the larger of the wall clock and the largest instant the store holds; a step of the
//     wall clock back, within the run or found at its restart (the wall clock behind that instant), is reported
//     (`onNotice`), not refused.
//
// Every entry is a generator that yields at each crash point of durable-proof.md 3.8 (`Point`); the entries run it
// through and call `hook` at each point. A hook that throws is a crash: the run is dropped where it stands, nothing
// after the point happens, and the store keeps what it accepted. The `steps` entries return the generators
// themselves, so that a test can pause a run at any point and resume it later (a pause is a delay, durable-op6.md
// Lemma D). Everything is synchronous (decision Q13): the store's operations, the step, the checks.
import { performance } from "node:perf_hooks";
import { type Places, type Reason, noStep } from "../broker.js";
import { BadMessage, ClockWentBack, InstanceKeyTaken, Runtime, RuntimeError, StepError, checkModuleVersion, clocksOff, describeThrown, pairText, recordDropped, recordElsewhere, roomFor, recordTaken, type Delivery, type Generated, type InstanceData, type Outbound, type RuntimeOptions, type Scheduled, type UnitAnswer, type Value, type Violation } from "../index.js";
import { ageOf, type AgeOf } from "../age.js";
import { handedOf, inAnswer, readBy, readThere, readerOf, type Reader } from "../left.js";
import { nativeOf, type Later } from "../log/native.js";
import { textRefused, type Hand, type Logs, type Part, type Did, type Reader as LogReader, type Served } from "../log/reader.js";
import { ordOf } from "../../lang/ordered.js";
import { copyOf } from "../copy.js";
import { behind, copyReach, mayForget, type Near } from "../place.js";
import { FORM, componentPart, entryOf, headerOf, lossesOf, sinkOf, tapOf, violationOf, type Loss, type Seen, type TraceAnswered, type TraceEntry, type TraceSink, type TraceStep } from "../trace.js";
import { ErrorsRead, SeveralErrors, causeOf, giftsSoFar, holds, same } from "../errors.js";
import { refuseClauses } from "../frontend.js";
import { HookError, asked, breachOf, brokenBy, calledSafely, giveNotice, hear, heardAs, heldBy, isA, line, made, ofHost, optionsOver, ownError, plain, say, textsOf, rejected, writtenTo, sayNotice } from "../hooks.js";
import {
  canonical, check, commitId, commitKey, holdsWait, letGo, mayAct, namedOf, newNonce, outboxKey, prepare, sha256, firstUnit, stopLifts, type StepSpec,
  type CheckResult, type CommitId, type CommitRecord, type CommitResult, type Json, type OutboxEntry, type Queue, type RecordKey, type Snapshot, type StateRecord, type Store, type Txn,
  CLEAN_STOP,
  REFUSED,
} from "../store/index.js";

/** The crash points of durable-proof.md 3.8, and ε1 to ε3 of item2-proof.md 2.3, that the runtime reaches. χ2 (inside the commit) is χ1 or χ3 by SA1, which
 *  the reference store gives; a store that breaks it is the fault-injecting store's (8.2). */
export type Point = "chi0" | "chi1" | "chi3" | "chi4" | "chi5" | "chi6" | "chi7" | "pi1" | "pi2" | "pi3" | "rho1" | "rho2" | "eps1" | "eps2" | "eps3";
export const POINTS: readonly Point[] = ["chi0", "chi1", "chi3", "chi4", "chi5", "chi6", "chi7", "pi1", "pi2", "pi3", "rho1", "rho2", "eps1", "eps2", "eps3"];
type Gen<T> = Generator<Point, T, void>;

/** An entry of the response index (3.2): the commit that took the inputs `ids` on one port, in conversation `conv`,
 *  and the key of its commit record. On a port with retention by age (`AgedPort`, 3.2), also the commit's reading
 *  `t` (its instant τ), its expiry instant `x` (ξ = τ + E + σ̂, from the `E` of its run and the port's σ̂ at the commit)
 *  and that σ̂ (`s`, σ̂_c): what the commit added (its ids, this entry, and on a `dedup` port its records) leaves
 *  together, at a commit whose reading is past `x` and at which the model keeps none of those records */
export interface IndexEntry { conv: Json; ids: string[]; key: RecordKey; t?: number; x?: number; s?: number }
/** A breach a commit recorded and not yet reported (F3), with the id every report of it carries (PO11, po11-proof.md
 *  section 9): the key of the commit that recorded it; or, where that commit records no step, an id derived from what
 *  was found, the same at every attempt that finds it again: for a unit refused whole, from the occurrences' identities
 *  in the monitors' ledgers (`occ`, kept so that a retry does not record them again); for a finding about a request
 *  before any step, from the instance, the port, the conversation, the sorted message ids and the kind of finding. */
export interface PendingBreach { id: string; breach: string[]; occ?: string[]; /** F9': no breach, but what a dead letter broke, for `onViolation` */ violation?: BrokenBy; /** F9': or a notice of a port with a broker */ notice?: string }
/** F9' (f9-redelivery-proof.md 9.5): the violation of a dead letter, which is committed all the same, and what the host is given with it */
export interface BrokenBy { v: Violation; d: Delivery }
/** The monitors of Theorem 1' (durable-proof.md 4.7), for receivers that act on copies. */
export interface Monitors {
  /** per `provides` port without `dedup` (whose copies run the handler): the ids taken, oldest first, the last
   *  `idHorizon` kept (Q10); the ids of the other ports are the 0.1 instance's `seen` */
  seen: Record<string, string[]>;
  /** per queue of such a port (`[port, conversation]`, canonical), the messages of which a copy may still come (`Near`, Lemma CP):
   *  each message taken on it for the first time, until more were taken behind it than `copyReach` says (a copy is not one) */
  near: Record<string, Near>;
  /** per fault budget of the service (in the order of its list; `dup` budgets only), the copies counted against it:
   *  every unit handed again to a receiver that acts on copies, and every copy taken on such a port (Q16) */
  dup: number[];
  /** per port, the messages that a commit answered and did not take (rejected, or beyond `max`), each by its id and
   *  conversation with what was answered (`awayOf`): oldest first, the last `idHorizon` kept (Q10). So a late copy is not run
   *  once its commit has left the response index: it has the same answer (L0-F22). No copy counts them (Theorem 1': what was not taken has no copy). Absent when
   *  there is none, as in a store written before this was kept, which says nothing of the messages it turned away: a late
   *  copy of one is run, as it was then. The first release with the durable runtime has it, so no payload names it in `needs`
   *  (item9-proof.md 3.14); a development version before it keeps the member as it finds it, and reads nothing of it */
  turned?: Record<string, string[]>;
  /** the ports that forgot something of a message past the id horizon (its id in `seen`, or what `turned` has of it) of which a copy may
   *  still come (`mayForget`), where this makes a difference to the place of a copy (`copyReach`). Absent when there is none */
  forgot?: string[];
}
/** the ids of `gone` leave the queue `q` of `near`, and the queue with the last of them */
function without(near: Monitors["near"], q: string, gone: ReadonlySet<string>): void {
  const left = (own(near, q) ?? []).filter(([id]) => !gone.has(id));
  if (left.length) setEntries(near, q, left); else delete near[q];
}
/** why a message was not taken: the place in this list is what `Monitors.turned` stores (one is added at the end only) */
const WHY = ["refused", "protocol", "late", "window", "rejected"] as const;
/** What an element of `Monitors.turned` says, in one text, since the payload is written whole at each commit: `why`, a digit;
 *  `of`, which tells the request from another with the same id: nothing, or `k` and a hash of its conversation's key, or, of a
 *  request with its content's hash (`Asked.content`), `q` and a hash of both; `state`, after a colon, of a message outside
 *  the protocol; and, after a space, `id`. The hash (`requestTag`) stands for the key, which may be personal data */
interface Away { why: (typeof WHY)[number]; of: string; state?: string; id: string }
const awayText = (a: Away): string => `${WHY.indexOf(a.why)}${a.of}${a.state === undefined ? "" : `:${a.state}`} ${a.id}`;
const awayId = (t: string): string => t.slice(t.indexOf(" ") + 1);
function awayOf(t: string): Away {
  const head = t.slice(1, t.indexOf(" ")), at = head.indexOf(":");
  return { why: WHY[Number(t[0])], of: at < 0 ? head : head.slice(0, at), ...(at < 0 ? {} : { state: head.slice(at + 1) }), id: awayId(t) };
}
/** 128 bits of SHA-256, in 22 characters. Only a request with an id on the list is compared, with what is there of that id: two
 *  that differ have one hash by chance once in 2^128, and to look for such a pair (2^64 tries) gains nothing: both are requests of
 *  the one who chose the id, and the later one gets the answer of the first and is not run */
const requestTag = (conv: Json, content?: string): string =>
  content === undefined && conv === null ? "" : `${content === undefined ? "k" : "q"}${Buffer.from(sha256(content === undefined ? conv : [conv, content]).slice(0, 32), "hex").toString("base64url")}`;
/** Retention by age on one port (3.2, Q10 amended, L9a; item9-proof.md OI-12 (b)): `expiry` (`E`) and `skew` (`σ`),
 *  whole ms, required, and `capacity` (a whole number of at least 1; by default the id horizon), which bounds the
 *  port's ids, its response index (in ids) and, on a `dedup` port, its records, counting the entries whose stored
 *  expiry instant the reading has not passed. `expiry + skew` is at most `AGED_MAX` ms, so that an expiry instant
 *  and a drop bound plus `E` (at most the expiry instant) stay safe integers for any reading up to
 *  `Number.MAX_SAFE_INTEGER - 2 * AGED_MAX` (`E` and σ̂, the largest skew of any run, each at most `AGED_MAX`); a
 *  reading that would make them unsafe is refused before any step or commit (a RangeError, `agedSafe`); a retry
 *  answered from the response index needs no expiry instant and is answered. Internal until item 9's M3
 *  (`InternalOptions`) */
export interface AgedPort { expiry: number; skew: number; capacity?: number }
/** the largest `expiry + skew` of an aged port, in ms (2^48 ms, about 8,900 years) */
export const AGED_MAX = 2 ** 48;
/** The internal options of the durable runtime, taken by its constructor beside `DurableOptions` (3.2). Not part of
 *  `DurableOptions` (nor of `DurableHttpOptions`), and this module is reached by no export path of the package: until
 *  item 9's M3 builds OI-11's expiry check, retention by age is set by the gate `retention` alone, never by a host.
 *  `aged`: the ports with retention by age (provides ports, with or without `dedup`). `emptied`: for `serveDurable`, called where the runtime
 *  lets go of the publisher of a queue, every unit of it settled, so that what the adapter counts for the queue goes with it; it throws nothing.
 *  `logs`: on a store that has logs, the run on them (../log/reader.ts) and what the binding says of this component (../log/bind.ts), whether it has a port
 *  with a log or not: each commit on such a store puts the clock on record. Without it a program with such a port is refused */
export interface InternalOptions { aged?: Record<string, AgedPort>; emptied?: (entity: string, queue: Queue) => void; logs?: { run: Logs; served: Omit<Served, "of" | "instance" | "step"> } }
/** The instance of a component that is not `per` key and reads a log: it has the messages of every key (log-proof.md, section 2, OI), so the runtime names it, the same in each run */
export const ONE = "main";
/** The internal entry of `serveDurable` (../http.ts): the internal options of the runtime it makes for the options
 *  object `opts` it is given, when this map holds them (the gate `retention` sets it; a host has no way to it) */
export const internalOf = new WeakMap<object, InternalOptions>();
/** The options objects that `serveDurable` takes with a `store` and a `generation` in place of a folder: those of VIZ's own tests, by
 *  ../http-store.ts, which no export path of the package reaches. Whoever makes a store owes it what ../store/folder.ts does */
export const ownStore = new WeakSet<object>();
/** The delivery of the last entry of a runtime, when it ended with an error of the host in its place (rule H): for `serveDurable`, whose timers'
 *  steps have no caller, to tell a refused one all the same */
export const unreturned = new WeakMap<object, unknown>();
/** What the payload keeps per port with retention by age (3.2): `mark`, the newest reading stored for the port (every
 *  commit's on the instance); `sh`, σ̂, the largest skew any run used on it, never lowered; `B`, the drop bound, the
 *  largest `t + s` (τ + σ̂_c) of the commits whose entries the port dropped by age (null: none yet); `pre`, the ids the
 *  port had seen with no entry of the index when the option met them (written by a run without it), stamped as one
 *  commit at the first commit that met them (a choice where the design is silent: their own instant is not known, and
 *  that reading is at least it), to leave together as a commit's ids do */
export interface AgedState { mark: number; sh: number; B: number | null; pre?: { ids: string[]; t: number; x: number; s: number } }
/** The payload of a state record (3.2). */
export interface Payload {
  /** the 0.1 instance: the state, `seen`, `exch`, the timers' generations, what is in flight, the ledgers of PO11 */
  inst: InstanceData | null;
  /** the response index, per port */
  index: Record<string, IndexEntry[]>;
  /** the breaches the steps found and this or an earlier run has not reported since (F3), each with a stable id */
  breaches: PendingBreach[];
  /** Q10, per port: how many entries the response index has dropped (the horizon `R` in effect then). A retry that
   *  misses the index on a port that has dropped one is reported, whatever the horizon of the run that reads it */
  evicted: Record<string, number>;
  /** R3 (durable-op6.md 2.2): per sending store's id, the highest generation of that store this instance has taken, as
   *  a receiver of its messages or as a sender taking its answers. Own properties only: a store id is any string a
   *  request carries (`__proto__` included) */
  fence: Record<string, number>;
  /** per port, the id of the store that last answered a hand-off on it that this instance took: the store whose
   *  generation the instance echoes (`Viz-Fence`) in its hand-offs on that port */
  peers: Record<string, string>;
  /** per port of `peers`, whether its store was learned from an answer whose signature verified (`true`, with `peerAuth`
   *  keys) or taken as it came (`false`, under "none"): only the first binds the port (durable-op6.md 11.2). None for a
   *  peer whose transport did not say, or of a store written before this was kept: it binds, the safe side */
  verified: Record<string, boolean>;
  /** the monitors of Theorem 1' (4.7) */
  mon: Monitors;
  /** PO11 (i): each occurrence recorded (its identity, the id it was recorded under) whose place the committed
   *  instance has not passed (`Runtime.absorbed`, applied by `unabsorbed` at every commit): an attempt from the instance
   *  committed (a unit refused whole and retried, a tick, a step) can find it again with the same identity, also once
   *  its report has left `breaches`; once the instance has passed it, no attempt finds it again. A deadline past its lag
   *  that a refused unit found (A1): what the other monitors find is in the instance the unit's commit keeps */
  known: Record<string, string>;
  /** retention by age (3.2): per port that has had it, its mark, σ̂, drop bound and the ids it stamped (`AgedState`) */
  aged: Record<string, AgedState>;
  /** the units settled `lost` that no run had told its host of when this was committed (item9-proof.md 3.12) */
  lost: Lost[];
  /** whether an id was recorded under its caller (item9-proof.md 3.13): then a run that does not name its callers is refused */
  callers: boolean;
}

/** A unit settled `lost`: the commit that settled it, its messages, their port, and the transport's words. With `rejected`,
 *  those messages of a unit settled taken that its receiver rejected, or refused beyond `max` (L0-F16); or those that a later message
 *  of the peer settled though each try of them was turned away (`HandOff.away`): in both, `id` is of the commit that settled them.
 *  With `unread`, a unit settled taken by an answer of which the transport did not read what became of each message (L0-F27). */
export interface Lost { id: CommitId; ids: string[]; port: string; why?: string; rejected?: true; unread?: true }

/** The store keeps every value in a canonical form, objects with their keys sorted (../store/canonical.ts), while a
 *  record value of VIZ has its fields in declaration order. So what the runtime must read back as it wrote it is kept
 *  as JSON text: the payload's instance, a commit record's response and trace, and an outbox entry's message. */
interface StoredPayload { inst: string | null; index: Record<string, IndexEntry[]>; breaches: PendingBreach[]; evicted?: Record<string, number>; fence?: Record<string, number>; peers?: Record<string, string>; verified?: Record<string, boolean>; mon?: Monitors; known?: Record<string, string>; aged?: Record<string, AgedState>; lost?: Lost[]; callers?: true; needs?: string[] }
/** item9-proof.md 3.14: the members of a payload that this version knows, each by its name. None has a dot in it, nor is named `outbox` or `commit`:
 *  a name with a dot is the path of a field that is elsewhere (`outbox.fence`), and is compared whole. `inst.broker`: what is known of the
 *  brokers' messages (F9'). A version without it would count the tries of a job from what it does not mean, and forget the dead letters told */
const MEMBERS: Record<keyof StoredPayload | "inst.broker", true> = { inst: true, index: true, breaches: true, evicted: true, fence: true, peers: true, verified: true, mon: true, known: true, aged: true, lost: true, callers: true, needs: true, "inst.broker": true };
/** how often a start looks at the store before its fence, when a look throws */
const LOOKS = 3;
/** the names in the `needs` of a payload that this version does not know, each once; null, when it is no list of names; undefined, when there is nothing to refuse */
function unknownNeeds(p: StoredPayload): string[] | null | undefined {
  if (!p || !Object.hasOwn(p, "needs")) return undefined; // (a record that is no payload is the check's to find)
  const needs: unknown = p.needs;
  if (!Array.isArray(needs) || !needs.every((n) => typeof n === "string")) return null;
  const not = [...new Set(needs as string[])].filter((n) => !Object.hasOwn(MEMBERS, n));
  return not.length ? not : undefined;
}
/** a text of the store in a message: quoted, cut at 60 characters, and with no control or format character as it is */
const quoted = (s: string): string => JSON.stringify(s.length > 60 ? `${s.slice(0, 60)}...` : s).replace(/[\p{C}\p{Zl}\p{Zp}]/gu, (c) => [...Array(c.length).keys()].map((i) => `\\u${c.charCodeAt(i).toString(16).padStart(4, "0")}`).join(""));
/** Item 9 (item9-proof.md 3.14): the payload of `entity` names in its `needs` members that this version does not know (null: its `needs` is no list of
 *  names). A later version wrote it: no entry on the instance may run here, and nothing of it is changed */
export class StoredNeeds extends RuntimeError {
  constructor(readonly entity: string, readonly needs: string[] | null) {
    super(`${needs ? `the store has a payload of the instance ${quoted(entity)} that names members this version does not know: ${needs.slice(0, 8).map(quoted).join(", ")}${needs.length > 8 ? ` and others, ${needs.length} in all` : ""}`
      : `the store has a payload of the instance ${quoted(entity)} whose 'needs' is no list of names`}. A later version of VIZ wrote it, and to run without them could run what that version refuses: nothing is run, and the store keeps what it has. Start a version that knows them`,
      undefined, { code: "runtime.stored_needs", values: { entity, needs } });
  }
}
/** the refusal of what is stored of `x`, or null */
function refusalOf(x: string, S: StateRecord | null): StoredNeeds | null {
  const not = S ? unknownNeeds(S.payload as unknown as StoredPayload) : undefined;
  return not === undefined ? null : new StoredNeeds(x, not);
}
/** the message of an outbox entry the durable runtime wrote */
export const messageOf = (e: OutboxEntry): Outbound => JSON.parse(e.message as string) as Outbound;
/** the response of a commit record the durable runtime wrote (a delivery's, or a unit's) */
export const responseOf = (r: CommitRecord): Delivery | UnitAnswer | null => (typeof r.response === "string" ? JSON.parse(r.response) as Delivery | UnitAnswer : null);
/** the payload of the state record of `entity`, which the durable runtime wrote; one that needs what this version does not know is refused */
export function payloadOf(S: StateRecord | null, entity = ""): Payload | null {
  if (!S) return null;
  const refused = refusalOf(entity, S);
  if (refused) throw refused;
  const p = S.payload as unknown as StoredPayload;
  // a payload written before R3 (M4a) has no fence: it has taken no generation of any store; one written before the
  // monitors of 4.7 (M4b-2) has counted no copy
  return {
    inst: p.inst === null ? null : JSON.parse(p.inst) as InstanceData, index: json(p.index), breaches: json(p.breaches), evicted: json(p.evicted ?? {}),
    fence: json(p.fence ?? {}), peers: json(p.peers ?? {}), verified: json(p.verified ?? {}), mon: json(p.mon ?? emptyMon()), known: json(p.known ?? {}), aged: json(p.aged ?? {}), lost: json(p.lost ?? []),
    callers: p.callers === true,
  };
}

/** Who answered a hand-off, or sent a message: a store's id (`Viz-Store`) and the generation of its run that answered
 *  or sent (`Viz-Generation`, durable-op6.md 2.2). With an answer, `verified`: whether the transport verified its
 *  signature (`true`) or took it as it came (`false`); a peer learned from the second binds no port (11.2). Absent: the
 *  transport does not say, and the peer learned binds */
export interface Peer { store: string; generation: number; verified?: boolean }

/** A unit handed to the transport (3.5): the messages of one queue that one commit sent, in order; on a port with `redeliver`, one message. */
export interface HandOff {
  entity: string;
  queue: Queue;
  messages: Outbound[];
  /** the keys of the unit's outbox entries, in order: those left of it, when a lazy receipt has settled some */
  keys: RecordKey[];
  /** the unit's name (`unitName`), in `settleUnit` too: the same whatever is left of the unit, in every run, and no other unit
   *  of the store ever has it (but for a collision of the hash in it, durable-op6.md 11.5), where the message ids are those of a
   *  reply and of each replay of it. It does not hold the key of the conversation */
  unit: string;
  /** the generation of the run that hands it (not of the run that committed it: durable-op6.md 2.2), and this store's
   *  id: the transport sends them as `Viz-Generation` and `Viz-Store` */
  generation: number;
  store: string;
  /** the echo (`Viz-Fence`, R3): the generation of the receiving store that the instance holds, with that store's id,
   *  when it has taken an answer of that port's receiver; none before */
  echo?: Peer;
  /** the store this port's receiver was learned to be, from an answer that took a unit with its fencing headers (the
   *  instance's `peers`, 2.2; with `peerAuth` keys, headers whose signature verified: durable-op6.md 11.2); none before */
  peer?: string;
  /** true when `peer` binds the port (11.2): `DurableOptions.binds` says that a learned peer does there, and this one was
   *  not learned from an answer taken as it came: an answer without verified fencing headers is then no answer */
  bound?: true;
  /** the unit was at the head of its queue when an earlier run stopped, or was handed before by this run: its
   *  receiver may have taken it already. To a receiver that acts on copies (`DurableOptions.copies`) it is handed only
   *  once a commit has counted its copies against the `dup` budgets (4.7) */
  again: boolean;
  /** false once the run has stopped, or the attempt is over: its unit is settled (by the attempt's own answer, a later message of the
   *  peer, a contract timeout, or the operator: OU, 11.5; where a step that the transport took within the hand-off settled it and sent more, at the
   *  next entry; and where an error, of the store say, cut the entry that settled it after its commit, before the publishers of the instance had their turn (`ended` waits too): once an entry has
   *  given them one, which the instance is owed, rule O),
   *  a later hand-off of its queue was made, or its instance is quarantined
   *  (Q12). After a commit on the instance that threw, which the
   *  store may have applied all the same, it reads the store, and is true only if that commit was not applied. It is never
   *  true again. A transport that tries again on its own tests it in the same synchronous turn as each try (R6) */
  live(): boolean;
  /** set by a transport that waits between its tries: called once, after `live` became false (after a commit that threw, once
   *  a read of the store says so), so that it need not wait for the rest of its pause. (It asks `live` right before it sets this: an attempt that
   *  was over by then is told so by `live`, and by this only at the instance's next entry.) It is called on its own, in a turn
   *  of the event loop after it, never within the entry that ended the attempt: it may take an entry (`wake`) as any code of the host may, and an error it
   *  throws, or rejects with, goes to `onNotice`. An attempt that has its answer is told only where the operator settles its unit, and
   *  where the run stops, or its instance is quarantined, with the unit still in flight. (For any other, `live` says it) */
  ended?: () => void;
  /** keeps the unit from being handed again in this run, whatever wakes its publisher, until the function returned is
   *  called: for a unit that stays in flight and that another hand-off now would not settle (the HTTP adapter: a receiver
   *  that has recorded it and cannot answer it, or that goes on refusing it, durable-op6.md 11.5). A delay, no answer:
   *  `done` is still to be called. A later hold, or the unit settled, ends it; the hold of an earlier hand-off is none.
   *  With `steps`, a step taken on the instance hands the unit all the same, and ends the hold; a wake, or any other entry,
   *  does not (the HTTP adapter: the pause after an attempt with no known outcome) */
  hold(steps?: boolean): () => void;
  /** with a `fenced` answer, the receiver's words (they name the fence): the runtime puts them in its notice of what the
   *  answer did, the run stopped or, of a stale run of the receiver, nothing (R3); with a `lost` one, why: in its notice of the unit settled so;
   *  with a `taken` one that has `rejected`, what the receiver said of those, and with one that has `unread`, what was not read */
  words?: string;
  /** with a `taken` answer, the ids of the messages of the unit that the receiver says it rejected, or refused beyond `max`:
   *  they are settled as the others are (the model's peer ignores them, L0-F16), and the host is told of them */
  rejected?: string[];
  /** with a `taken` answer, that the transport did not read what it says of each message: the host is told so, once the unit is settled by it (L0-F27) */
  unread?: boolean;
  /** set by a transport while each try of this hand-off was turned away, or never made, so that none can have arrived, and unset by it as the bytes of
   *  the next one leave: `why`, for the host; `seen`, the answering runs of those tries, each judged as with `done`; and `bare`, whether an answer of
   *  one carried no verified fencing headers (by default, when `seen` names none). A later message of the peer may settle the unit then (3.5): its receiver went on
   *  as if it had the messages, and nobody hands them again. The runtime tells the host so (`onNotice`), and of a transport that does not set it, or sets what is not of this
   *  form or throws as it is read, nothing. Of a unit handed again it is there from the start, where every attempt before was turned away; the runtime keeps their `seen` and `bare` itself, so a transport
   *  names those of its own tries only. Of a unit that an attempt before left without it, the host is told nothing */
  away?: { why: string; seen?: Peer[]; bare?: boolean };
  /** the transport's answer: `taken` (the peer took the unit), `lost` (this attempt was never written: the unit is
   *  settled lost only when no other attempt may have reached the receiver, 3.5), `unknown` (the transport gave up
   *  without knowing: the unit stays in flight, never settled `lost`), or `fenced` (the receiver refused this run's
   *  generation, R3: it holds a higher one of this store, so this run is fenced and stops, 2.4); with the answering
   *  run's store and generation when the answer carried them (R3: an answer of a generation below the instance's
   *  fence for that store is no answer, and the unit's outcome is unknown); with a `lost` answer, `seen`: the answering
   *  runs of the earlier tries of this hand-off, each judged as `from` is (a stale one, at any try, makes the outcome
   *  unknown); or `deferred` (durable-op6.md 11.5: a VIZ receiver, its answer `from`, deferred the unit or could not
   *  authenticate the sender: the unit stays in flight, never settled `lost`, and is handed again once the host
   *  releases it, `onDeferred`). With `bare`, whether the answer that decided it (the last try's, with `lost`) carried
   *  no verified fencing headers (by default, when `from` is not given): on a port a learned peer binds
   *  (`DurableOptions.binds`), bound since the hand-off started, such an answer is no answer (durable-op6.md 11.2). A
   *  transport that throws, not having answered, leaves the outcome unknown: the unit stays in flight. Of an attempt whose
   *  unit a step settled meanwhile only `fenced` is still heard, also after `live` was false, until its publisher hands a later unit of the queue */
  done(how: Answer, from?: Peer, seen?: Peer[], bare?: boolean): void;
}
/** the transport's answers to a hand-off. `absent` (F9', for one of an `Ack` or `Nack` to a broker that redelivers): the broker does not have
 *  the message that it answers (`Runtime.settle`'s `unknown`; here `unknown` is an attempt whose outcome nobody knows). `kept`: the broker has
 *  the message and does not take this answer to its delivery, on any attempt: `lost`, whatever attempts there were, since a broker that
 *  had taken the `Ack` on one of them would not have it. `unsent`: this attempt sent nothing to anybody, which the transport knows (no connection was made).
 *  The unit stays in flight and is handed again, as with `unknown`, and `onUnknown` hears of it; but it was no attempt, so the next one is no copy for its sake */
export type Answer = "taken" | "lost" | "unknown" | "fenced" | "deferred" | "absent" | "kept" | "unsent";

export type { UnitAnswer } from "../index.js";

/** The options of a delivery: its id, its conversation's key, its store (a VIZ sender, for D2's holds), who sends it on a port
 *  with `from` (`sender`, as the host authenticated it), whether it is
 *  a retry of a request that may have been answered already (the HTTP adapter's `Idempotency-Key`, Q8: answered from
 *  the response index when its commit is there), and the acknowledgement. */
export interface ReceiveOptions extends Sender, Asked, Sent { id?: string; key?: string; sender?: Value; retry?: boolean; ack?: (d: Delivery, replayed?: boolean) => void }
/** F9': what the adapter of a broker says of a delivery (`Runtime.receive`): the broker's count of its sends of the message, and its identity
 *  of the enqueue */
export interface Sent { delivery?: number; enqueued?: string; receipt?: string }
const sentOf = (o: Sent): Sent => ({ ...(o.delivery !== undefined ? { delivery: o.delivery } : {}), ...(o.enqueued !== undefined ? { enqueued: o.enqueued } : {}), ...(o.receipt !== undefined ? { receipt: o.receipt } : {}) });
/** The options of a report (`Runtime.deadLetter`), and its acknowledgement, after its commit */
export interface ReportOptions extends Sent { id: string; key?: string; sender?: Value; reason?: Reason; ack?: (d: Delivery) => void }
/** What a request says of its sender (durable-op6.md 2.2): its store (`Viz-Store`; set only for a VIZ sender, D2), the
 *  generation of its run (`Viz-Generation`, R3), and its echo of this store's generation (`Viz-Fence`, with the store
 *  it is of: R4's lift). A client outside VIZ sends none. */
export interface Sender { from?: string; generation?: number; echo?: Peer }
/** What an adapter that keeps the ids of its callers apart says of a request with ids (item9-proof.md 3.11), a list with one for each id:
 *  `content`, a hash of what it asks, kept on record, so that the id come again with another is refused (`IdReuse`); `callers`, that each
 *  id names its caller, which marks the instance (3.13); and `before`, which says of an id on record whether it is one that the same request
 *  would have from a time when the adapter told its callers apart and now does not, or the reverse. One on record by
 *  such an id does not run, and nobody knows whose it is (`ReceivedBefore`), but a unit of the store that the record names. */
export interface Asked { content?: string[]; callers?: boolean; before?: (recorded: string) => Was | undefined }
/** what an id on record is to a request: the place of its id in the request, and the hash that the request would have under it */
export interface Was { k: number; content: () => string }
/** The options of a unit receipt (3.7): its conversation's key, its store, who sends it on a port with `from`, and the acknowledgement. */
export interface UnitOptions extends Sender, Asked { key?: string; sender?: Value; ack?: (a: UnitAnswer, replayed?: boolean) => void }
/** the sender's fields of an entry's options, only those it gives */
const senderOf = (o: Sender): Sender => ({
  ...(o.from !== undefined ? { from: o.from } : {}), ...(o.generation !== undefined ? { generation: o.generation } : {}), ...(o.echo !== undefined ? { echo: o.echo } : {}),
});
const askedOf = (o: Asked): Asked => ({ ...(o.content ? { content: o.content } : {}), ...(o.callers ? { callers: true } : {}), ...(o.before ? { before: o.before } : {}) });
/** the input of a step: its port, conversation and ids, its sender, and whether it may be a retry; `had`: of a unit, whether
 *  each message was one taken before, as the messages of the unit before it left the instance (`Runtime.takenNow`), and `done`,
 *  what became of each until now */
type Inp = { /** F9': the messages themselves, for the ledger of a broker's port */ what?: { msg: string; values: unknown[] }[]; port: string; conv: Json; key?: string; ids: string[]; msgs?: { msg: string; id: string }[]; had?: boolean[]; done?: Delivery[]; retry: boolean; /** F9': what a broker's adapter says of each message; `report`: a report of `deadLetter` */ sends?: Sent[]; report?: true } & Sender & Asked;

/** What the runtime tells a test about itself (`observe`). */
export type RunEvent =
  | { t: "check"; x: string; result: CheckResult; D: Snapshot }
  | { t: "commit"; x: string; result: CommitResult; T: Txn }
  | { t: "effect"; x: string; kind: "ack" | "retry" | "handoff" | "refusal"; keys: RecordKey[] }
  | { t: "stop"; g: number };

export interface DurableOptions extends Omit<RuntimeOptions, "output" | "onBreach" | "onViolation" | "onBroken" | "onNoted" | "trace"> {
  /** The trace of the run (docs/design/item2-proof.md section 2), read when the runtime is made: makes the file that `exportTrace` appends to, for the store of the
   *  id it is given, at the first export of the run (`traceFiles(dir)` is one: a file for each store and run). With it each commit records all that
   *  its steps read and made, and a commit record stays in the store until it is exported, so the host calls `exportTrace` from time to time */
  trace?: (store: string) => TraceSink;
  /** the store (../store/: the reference model, or another that honors the interface) */
  store: Store;
  /** the run's generation, unique and above every earlier run's (the lock of section 7 gives it, with VIZ's engine) */
  generation: number;
  /** the response horizon `R` (3.2, Q10): per port, the last commits that took inputs whose responses are kept */
  horizon?: number;
  /** Q10: per port, the ids seen that are kept (a safe integer of at least 1, by default 4,096), and the `dedup`
   *  records kept beyond those the model keeps and those of which a copy can still come (../place.ts; a safe integer of at least 0, by default 64); another value is refused
   *  when the runtime is made. A copy whose record was dropped is reported, not run; beyond the ids kept, a copy cannot be
   *  told (named, OP-4) */
  idHorizon?: number;
  recordHorizon?: number;
  /** Theorem 1' (4.7): whether the receiver of a queue may act on a copy (EA4 does not hold for it), so that every unit
   *  handed again to it is counted against the `dup` budgets of its port before it is handed. Default (Q16): every
   *  receiver but a VIZ peer, one that has answered a hand-off on the port with its fencing headers (the instance's
   *  `peers`, or the one store that answered every attempt of the unit where none is learned yet): a VIZ peer answers a
   *  copy from its record and acts on none; a receiver not heard from yet is counted. On a port with `redeliver` an `Ack` or a `Nack` is never
   *  counted (A8); of another message, `false` says that the adapter ignores one whose `Message-Id` it has taken, and then none is out of place */
  copies?: (q: Queue) => boolean;
  /** item 9 (item9-proof.md 3.13), for a run whose adapter does not tell its callers apart: `false`, a store with ids on record by caller is
   *  refused at the start (`CallersUnnamed`); `true`, it is served all the same, with a notice. Not given: the run does not look for them */
  unnamedCallers?: boolean;
  /** hands a unit to the transport (PUBLISH line 4) */
  transport?: (h: HandOff) => void;
  /** R6: whether the receiver of a queue is a peer outside VIZ, which cannot be fenced (default: every one) */
  outside?: (q: Queue) => boolean;
  /** PO11: each breach of a monitored assumption, with `id`, the id of its report (`PendingBreach`) for a breach a
   *  commit recorded; across a crash, a breach committed and not reported is reported again after the restart, with the
   *  same id (at least once, F3). One that throws cuts no work (rule H, `HostErrors`): its error is thrown at the end of
   *  the work (without onBreach, a step's host error carries its breaches and their id, a StepError) */
  onBreach?: (entity: string, breach: string[], d?: Delivery, id?: string) => void;
  /** as `RuntimeOptions.onViolation`. The violation of a dead letter is committed all the same (F9'), so it is told as a breach is: once its commit is
   *  made, again after a restart if the run could not note that it told it, and with `id`, the same each time */
  onViolation?: (entity: string, v: Violation, d: Delivery, id?: string) => void;
  /** a store breach: the check failed; the instance is quarantined (Q12). One that throws does not hide the breach: its
   *  error is the `hookError` of the StoreBreach thrown (at the restart, thrown at its end) */
  onStoreBreach?: (entity: string, b: Extract<CheckResult, { verdict: "breach" }>) => void;
  /** a unit whose outcome the transport could not establish, or whose settlement did not commit (the store or the clock
   *  threw): it stays in flight, reported `unknown` */
  onUnknown?: (entity: string, h: HandOff) => void;
  /** rule O (durable-proof.md 3.9): an operation of the store on `entity`, the clock of a step on it (which threw, or
   *  gave a reading that is refused), or a `copies` before a hand-off threw, or an error of the runtime itself (a full stack, say) cut a firing, a wake, or an entry on it after its commit began, so what the
   *  committed state owes the host there (a timer to arm, a breach to report, a unit to hand) may not have been given.
   *  The next entry on it that reads the store gives it, but not every one (a firing whose step is refused does not): so
   *  the host calls `wake(entity)` once, later, each time it is told (the HTTP adapter: after `retryDelay`). Called
   *  inside the entry that failed, or at its end, whose error is thrown all the same; the error of one that throws is
   *  written to standard error. It must never call `wake` or `owe` at once, itself or in a microtask: `owe` is
   *  told here again at once, and so is `wake` while the store is down, a loop with no pause */
  onOwed?: (entity: string) => void;
  /** a unit its receiver deferred (the transport's answer `deferred`, durable-op6.md 11.5): it stays in flight, and its
   *  publisher does not hand it again until `release` is called (the host calls it at the instant the receiver asked
   *  for, then wakes the entity). Without it, the unit is handed again at the next wake. One that throws leaves the
   *  unit unheld, and its error is thrown as `onUnknown`'s is */
  onDeferred?: (entity: string, h: HandOff, release: () => void) => void;
  /** durable-op6.md 11.2: whether a VIZ peer learned on a port binds it, unless it was learned from an answer taken as it
   *  came (the HTTP adapter's: with `peerAuth` other than "none", a port not declared "outside"). On such a port, an
   *  answer without verified fencing headers (`bare`) to a hand-off made before the port was bound is no answer when it
   *  is settled after: its outcome is unknown, and it is reported (`onNotice`). By default no port is bound so */
  binds?: (port: string) => boolean;
  /** notices of the run: the wall clock went back, or is behind the store's largest instant at the restart (model time
   *  goes on with the monotonic clock), an answer a port's binding made no
   *  answer at its settlement (11.2); the error of one that throws is written to standard error, with the notice */
  onNotice?: (notice: string) => void;
  /** a test's hook at each crash point; a hook that throws crashes the run there */
  hook?: (p: Point, entity: string) => void;
  /** a test's view of the run's checks, commits, effects and stop */
  observe?: (e: RunEvent) => void;
}

/** R3: a message of a sending store at a generation below the instance's fence for that store; it is refused, and
 *  nothing changed (the HTTP adapter answers 412). */
export class StaleGeneration extends Error {
  constructor(readonly entity: string, readonly from: string, readonly generation: number, readonly fence: number) {
    super(plain(`a message of store '${from}' at generation ${generation}, below the generation ${fence} '${entity}' has taken of that store: refused (R3)`));
    this.name = "StaleGeneration";
  }
}
/** Item 9 (item9-proof.md 3.11): an id on record came again with another content (`Asked.content`); it is not run, and nothing changed */
export class IdReuse extends Error {
  constructor(readonly entity: string, readonly port: string, readonly id: string) { super(plain(`the id '${id}' on '${port}' of '${entity}' is on record for another request: not run`)); this.name = "IdReuse"; }
}
/** Item 9 (item9-proof.md 3.13): the start of a run that does not name its callers, on a store whose ids are by caller: the first such
 *  instance, and how many there are. Nothing is run */
export class CallersUnnamed extends RuntimeError {
  constructor(readonly entity: string, readonly instances: number) {
    super(plain(`the store has the ids of its requests by caller (${instances} ${instances === 1 ? "instance" : "instances"}, the first '${entity}'), and this start gives no 'authenticate': a retry of a request taken before is not run, and its caller is not told what became of it. Give 'authenticate', or 'unnamedCallers: true' to go on all the same`),
      undefined, { code: "runtime.callers_unnamed", values: { entity, instances } });
  }
}
/** Item 9 (item9-proof.md 3.11): a request with this id was received before the adapter told its callers apart, or while it did and now does
 *  not (`Asked.before`): it is not run, and nobody knows whether the same caller sent the first one, so nothing of it is told */
export class ReceivedBefore extends Error {
  constructor(readonly entity: string, readonly port: string, readonly id: string) { super(plain(`the id '${id}' on '${port}' of '${entity}' was received when its senders were told apart otherwise than now: not run`)); this.name = "ReceivedBefore"; }
}
/** Q10 within a unit (internal): a member whose `dedup` record an earlier member of the same unit dropped beyond the
 *  retention (an id repeated in the unit); thrown by the unit's run before that member runs, so that the unit stops
 *  there, is refused whole, and the finding is reported (`stepSteps`) */
class RecordGone extends Error {
  constructor(readonly id: string) { super(plain(`internal: the dedup record of '${id}' left the retention within its unit`)); }
}
/** A log that the step appends to, or the disk, has no room for the commit (log-proof.md 8.2), so nothing has changed (internal). Who gave the message is told to send it again, and what
 *  has no sender waits, and is made again when there is room */
class NoRoom extends Error { constructor(x: string) { super(plain(`internal: no room for a commit on '${x}'`)); } }
/** 3.7: a unit none of whose ids is recorded, on a port with retention by age, with more ids than the port's capacity,
 *  at a reading past the drop bound plus `E`: it could never find room, so it is refused before any step, nothing
 *  committed or recorded (the HTTP adapter's 422 `runtime.unit_over_capacity`), and reported through `onNotice` */
export class OverCapacity extends Error {
  /** the other errors the entry met (rule H; several as a `SeveralErrors`), if any */
  hostError?: unknown;
  constructor(readonly entity: string, readonly port: string, readonly ids: number, readonly capacity: number) {
    super(plain(`a unit of ${ids} messages on '${port}' of '${entity}', none of them recorded, is more than the port's capacity of ${capacity} ids (retention by age): it can never be taken, and is refused`));
    this.name = "OverCapacity";
  }
}
/** whether a stop record's notice is an operator's (OL) */
export const byOperator = (notice: Json | undefined): boolean =>
  notice !== null && typeof notice === "object" && !Array.isArray(notice) && Object.prototype.hasOwnProperty.call(notice, "operator") && notice.operator === true;

/**
 * OL, the operator's command (durable-op6.md 6.4, decision O5 (b)): writes the stop record of each generation named,
 * for runs whose processes the operator has ended (killed, or the machine stopped). It is an assertion the runtime
 * cannot check (OL, named): a stop record lifts that generation from every tombstone (R6) at the next commit whose
 * listing finds it, so a false one reopens the window the tombstone closes. The command is logged (`log`, one line per
 * generation, before the record is written), the stop record carries `operator: true` with the reason, the runtime
 * counts the lifts it makes (`DurableRuntime.monitors`), and every breach the runtime reports lists the operator's
 * stop records. A generation whose stop record is written already (by its run, or by an earlier command) is left as
 * it is. It lifts the holds of decision O2 (b) as well (`stopLifts` of ../store/rule.ts), counted with its tombstones.
 */
export function operatorStop(store: Store, generations: readonly number[], o: { reason: string; log: (line: string) => void; at?: string }): { written: number[]; already: number[] } {
  if (typeof o.reason !== "string" || !o.reason.trim()) throw new Error("operatorStop: a reason is required (it is logged and kept in the stop record)");
  for (const g of generations) if (!Number.isSafeInteger(g) || g < 1) throw new Error(`operatorStop: a generation is a positive integer, not ${String(g)}`);
  const at = o.at ?? new Date().toISOString();
  const have = new Set(store.stops().stopped);
  const written: number[] = [], already: number[] = [];
  for (const g of [...new Set(generations)].sort((a, b) => a - b)) {
    if (have.has(g)) { already.push(g); continue; }
    // logged first: a command whose record is written is never missing from the log
    hear(o.log(`OL: the operator asserts that the process of run ${g} has ended, and writes STOP-${g} (${o.reason}; ${at})`), rejected("log", []));
    try {
      store.stop(g, { operator: true, reason: o.reason, at });
    } catch (e) {
      // (the disk is full. Where the record is there all the same, the error is of what came after it)
      if (!["ENOSPC", "EDQUOT"].includes((e as { code?: string } | undefined)?.code ?? "") || store.stops().stopped.includes(g)) throw e;
      throw new Error(plain(`operatorStop: the disk has no room for the stop record of run ${g}, and it is not written${written.length ? `. Written are those of run ${written.join(", run ")}` : ""}. Nobody tries it again. Make room on the disk, and call it again: it goes on with what is left`), { cause: e });
    }
    written.push(g);
  }
  return { written, already };
}

/** OU, the operator's settlement of one unit (`DurableRuntime.settleUnit`, durable-op6.md 11.5): the unit's name
 *  (`HandOff.unit`), what the operator asserts of it, why, and where the command is logged */
export interface UnitSettlement { unit: string; as: "taken" | "lost"; reason: string; log: (line: string) => void; at?: string }

/** The run has stopped (fenced, or stopped by `stop`): it sends nothing and commits nothing any more (R6, Fact S). What it had
 *  committed is in the store: an entry that ends with this error took its input when its commit was made before the stop. */
export class RunStopped extends Error { constructor(why: string) { super(plain(`the run has stopped: ${why}`)); this.name = "RunStopped"; } }
/** An entry on an instance that is quarantined (a store breach, found before) */
export class Quarantined extends Error {}
/** A store breach: the check of the instance failed; it is quarantined and the runtime takes no action on it. */
export class StoreBreach extends Error {
  /** the error of the host's onStoreBreach, when it threw */
  hookError?: unknown;
  hookFailed = false;
  constructor(readonly entity: string, readonly result: Extract<CheckResult, { verdict: "breach" }>) {
    super(plain(`store breach on '${entity}': ${result.failed.join("; ")}`));
    this.name = "StoreBreach";
  }
}

/**
 * Rule H, a host error during the work after a commit (po11-proof.md section 9): the work after a commit (the
 * acknowledgement, the timers, the reports, the hand-offs of every queue, the settlements that waited; at the restart,
 * the reports, timers and publishers of every instance) is done whole whatever a host callback throws (an `ack`, a
 * `schedule`, an `onBreach`, an `onStoreBreach` at the restart, a `transport`, an `onUnknown`); the first host error is
 * kept and thrown once the work is done: when the commit recorded breaches and there is no `onBreach`, as a StepError
 * with those breaches and the commit's id; otherwise (no breach, or `onBreach` set) unchanged. Only this run's own lifecycle errors (its stop, a store breach it found) cut the
 * work, a store breach the work on its own instance only (`x`: one another instance's callback or transport throws is an
 * error of the host here). Each piece of work keeps its errors here (`guard`, `guardSteps`), and throws the first at its
 * end (`rethrow`). What an entry throws may be another error than those kept (its own, one that cut it, the first of
 * several): each one kept is noted for the entry too (`Frame`), and the entry's one end (`entry`, `whole`) gives with the
 * error thrown every other it met, whoever threw them and in whatever order.
 */
interface HostErrors { first: { e: unknown } | null; x?: string }
/** the errors kept in an entry; `came`: what each error thrown by an entry the host took from its callbacks came with (given
 *  with it, also when another entry has thrown the same object since, and taken it off); `clock`: how many errors of the
 *  clock the entry itself has met (rule O: one met by an entry the host took from a callback of this one, on another
 *  instance, is that one's); `own`: the errors of the store and of the clock the entry itself has met (one of another
 *  entry, let through by a callback, is the host's), and `cut`, those of them the store threw, also when the clock threw
 *  the same; `read`: those the store threw, or the clock at a reading of the entry's own work (the store's, when both threw it), also when
 *  the clock threw the same at one to arm a timer; an entry within gives its own; `found`: the store breaches the entry itself found; `since`: the count of the errors given to carry when the entry began */
/** where an error that leaves an instance owing comes from (rule O): the store, a reading of the clock that the entry's own work
 *  asked for, or one to arm a timer, which cuts none of it */
type Owed = "store" | "clock" | "arming";
interface Frame { kept: unknown[]; came: Map<unknown, Set<unknown>>; clock: number; own: Set<unknown>; cut: Set<unknown>; read: Map<unknown, "store" | "clock">; found: Set<unknown>; since: number; /** the 0.1 runtime was cut as it wrote a step */ torn?: boolean; /** it is a firing or a wake, or has come to its commit */ due?: boolean }
/** the entry going on, of whatever runtime of the process: a callback of one may take an entry of another */
let going: Frame | undefined;
/** the messages of `es`, each once, for a notice */
const saysOf = (es: unknown[]): string => { const room = roomFor(); return [...new Set(es.map((e) => say(e, room)))].join("; "); };
export { SeveralErrors };

/** What the executor remembers of an instance, all lost at a crash. */
interface Mem {
  /** K0: the commit id last read in a passing check or written with `ok` (undefined: none yet) */
  expect?: CommitId | null;
  /** acked(x): the commit records whose input this run acknowledged since its last commit on x */
  acked: Set<RecordKey>;
  /** since the last passing check: the entries handed, and the effects in order (5.5) */
  handed: Set<RecordKey>;
  effects: RecordKey[];
  /** whether this run has committed on x (its first commit marks and holds, 3.4, R4, R6) */
  committed: boolean;
  /** whether the stop records were listed before this run's first read of x, and whether a tombstone or a hold of x
   *  waits on a generation whose stop record the run has not found (the listing is then made again before each read) */
  listed: boolean;
  waits: boolean;
  quarantined: boolean;
  /** a commit of this run on x threw, and no check has passed since: the store may have applied it or not (`goesOn`) */
  doubt?: boolean;
  /** the store breach that quarantined x: reported once, and thrown again by whatever goes on from before it (Q12) */
  breach?: StoreBreach;
  /** the store had no instance of it when this entry read it, and no commit has made one since */
  none?: boolean;
  /** the ids of the breaches of the payload this run has reported, and the identities of the occurrences among them,
   *  each with the id it was reported under */
  reported: Set<string>;
  occ: Map<string, string>;
  /** D-FT-1: the unsettled outbox entries an attempt of which may have reached the receiver, its outcome unknown to
   *  this run: those of a unit a hand-off of this run answered `unknown`, or whose answer was not settled because the
   *  store or the clock threw (but a `lost` judged to be one), and those of the head unit of each queue at this run's restart (an earlier
   *  run may have handed it, 3.6 step 4: handed again, it is a copy). Each goes once its entry is settled, whoever settled
   *  it. A later `lost` settles none of them (Lemma U, durable-proof.md 3.5). Memory is enough:
   *  what this run handed and did not settle is a head unit at the next run's restart */
  unknown: Set<RecordKey>;
  /** the unsettled outbox entries whose message the answer of their step has (`inAnswer`, ../left.ts), and the request that it answers. Memory is enough: what an earlier run committed it may have handed, and settles by no such answer */
  answered?: Map<RecordKey, Reader>;
  /** rule O (3.9), the mark: `all` once an operation of the store on x, the clock of a step on it, or a publisher before
   *  its hand-off threw: a timer of
   *  the committed state may not be armed, a breach not reported, a unit not handed; `units` once a payment has armed and
   *  reported (`pay`), until the publishers of every queue have run (`pumpAll`) */
  owes: "nothing" | "units" | "all";
  /** the notice of an instance stored under other rules of a named zone was given (3.7) */
  told?: boolean;
  /** the units settled lost that the host is still to be told of, by the commit that settled each, and those it has been told of
   *  that the committed payload may still have (item9-proof.md 3.12) */
  lost: Map<CommitId, Lost>;
  lostTold: Set<CommitId>;
  /** the messages in flight with no entry in the outbox that the host was told of by this run (`settledBy`) */
  strays?: Set<string>;
  /** exported(x) (item2-proof.md 2.3): the commit records whose entries are in the trace's file, synced, since the last commit on x, which the next one
   *  marks (as acked(x)). Lost at a crash, and exported again then */
  exported: Set<RecordKey>;
  /** how many times x was marked, and how many `pumpAll` are going through its queues now */
  marks: number;
  pumps: number;
  /** a payment is arming and reporting: an entry the host takes from its callbacks does not drop the mark */
  paying: boolean;
  /** the publisher of each of its queues that has an unsettled entry, or an attempt under way, by the queue (3.5; `leave`) */
  pubs: Map<string, Pub>;
}

/** Q7: how much less than the monotonic clock the wall clock may advance between two readings with no notice. A clock that
 *  is slewed, not stepped, runs slow by a bounded rate: 500 parts per million for the discipline of the usual kernels,
 *  and about 8% at the most for a daemon that sets the rate itself, both assumed, not checked against a source; an
 *  eighth is above both. The grain covers a wall clock that moves in ticks (up to 16 ms) and the rounding. A step back
 *  smaller than that is not told from a slew: it is not reported (durable-proof.md 3.6) */
const SLEW = 1 / 8, GRAIN = 50;

/** A publisher (3.5), per instance and queue. */
interface Pub {
  /** its queue, and the name of that in the publishers of the instance */
  queue: Queue;
  qk: string;
  /** a unit handed and not yet settled */
  busy: boolean;
  unit: RecordKey[];
  token: number;
  /** between the hand-off and the check after it: an answer that comes then waits for the check */
  handing: boolean;
  answer?: Answer;
  from?: Peer;
  seen?: Peer[];
  bare?: boolean;
  /** the hand-off of the unit in flight (none while its copies are counted, before it) */
  h?: HandOff;
  /** Q16: what this run heard of the attempts of the unit `unit` (its keys): `ok` while every attempt of it was handed
   *  by this run and answered with the fencing headers of one store, `store` (the first answer names it) */
  heard?: { unit: string; ok: boolean; store?: string };
  /** durable-op6.md 11.5: the unit (its keys) its receiver deferred, or the transport holds (`HandOff.hold`), not handed
   *  again, nor what is left of it once a step settled a part, until it is released; each hold its own object, which
   *  only its own release ends (a late release of an earlier hold of the unit ends nothing); with `steps`, the hand-off a
   *  step taken makes ends it too */
  hold?: { keys: RecordKey[]; steps: boolean };
  /** the unit (its keys) whose copies a commit counted for a hand-off not made since (the store threw after that commit):
   *  its next hand-off is the one counted (its breach is owed as any committed one is: rule O) */
  counted?: { keys: RecordKey[] };
  /** what the attempts of the unit before the one being made left (`lastAway`; null: one of them was not said to be turned away); the same of an attempt that ended with nothing on its
   *  way, whose unit is handed next as if for the first time; and what `binds` said of the port as the last one was made */
  away?: AwayTries | null;
  unsent?: { keys: RecordKey[]; away: AwayTries | null | undefined };
  binds?: boolean;
  /** the hand-off in flight is of a unit that no attempt before it can have sent */
  first?: true;
  /** the attempt is under way, and its unit is settled (a later message of the peer, or a contract timeout, did that), with nothing behind it in the queue */
  past?: true;
  /** the attempt that was over while it was under way, a step having settled its unit (its transport may know, by `live` or `ended`): nothing but `fenced` is heard of its answer, until a later unit is handed */
  told?: number;
  /** the last attempt whose answer was heard: a transport that gives another is not heard, whatever it was told */
  said?: number;
  /** something threw out of the whole attempt, or out of its answer (the stack was full, say): its outcome is unknown, and the next turn of the publisher says so and frees it. (Set by
   *  an assignment alone, which needs no stack.) It is for what no `catch` within the attempt has ended: those free it at once, and know more, that nothing was handed, or that the host is told now */
  cut?: true;
  /** the last attempt whose unit the host, or the adapter, was asked to hand again (`onUnknown`, `onDeferred`). Of one that was let go and is not this one, nobody has the unit. (Set by an assignment too) */
  asked?: number;
  /** the last attempt that its transport gave an answer to, whatever became of the answer. (Set by an assignment too: an error may come before it is kept) */
  got?: number;
  /** what the unit has to have written found no room on the disk (`inLine`): this try of it did not (an assignment too); its place in the line of those that wait for it, until somebody settles the unit; and the answer
   *  that is to be written, of the last attempt. Of that one no other attempt is made: what is tried again is its settlement, which judges it by what is on record then */
  full?: true;
  line?: { who: string; free: () => void };
  late?: { token: number; how: Answer; from?: Peer; seen: Peer[]; bare: boolean };
}

/** One turn of a publisher: whether it handed its unit, or another says for it; its attempt (`by`, the publisher that made it, and `token`); and `more`, whether the queue goes on after it (`step`: `publishUnit`'s) */
interface Publishing { handed: boolean; by?: Pub; token?: number; /** the transport was called with the unit, and has returned: it has it, and only its answer ends the attempt */ given?: true; /** the unit is on its way, and its answer is still to come */ waits?: true; more?: { step?: number } }

/** How far a settlement went, for an error that cuts it: the commit its check read, and whether its answer was judged
 *  to be one that settles the unit. */
interface Settling { at?: CommitId | null; judged?: boolean; errs: HostErrors }

/** A step's commit: its id, the breaches it records with the id of their report (`PendingBreach`), and (a delivery's)
 *  its delivery. */
interface Committed { c: CommitId; id: string; breach: string[]; occ?: string[]; d?: Delivery; /** what a dead letter of it broke */ broke?: PendingBreach[] }

/** What the 0.1 runtime gave during an entry, per entity: its messages, timers and breaches, with the identity of each
 *  breach's occurrence (PO11), and where each list of breaches it reported begins in `breach` (`at`, by the list
 *  itself: an attempt that throws reports the very list its StepError holds); and `copy`, what a refusal
 *  says of the input's message (`refusedCopy`); and for the trace, where one is kept, its steps and the
 *  deliveries that made none (`of`: a step that is not of an input is one of a timeout, and not of a timer) */
interface Capture { /** for the trace: the losses that it counted */ losses: Loss[]; told: Told[]; of?: "timeout" | "log"; /** of a step on what a log names: that; and the name of a step that no one sends again, should it have to wait for room */ hand?: Hand; who?: string; steps: TraceStep[]; answered: TraceAnswered[]; copy?: () => string | undefined; out: Outbound[]; sched: { t: Scheduled; un: boolean; /** it waited for a settlement at a broker's port until this entry asked for it (9.4 of f9-redelivery-proof.md) */ waited?: boolean }[]; breach: string[]; occ: (string | null)[]; at: Map<readonly string[], number> }

/** item 9 (item9-proof.md 3.13): whether the stored instance has an id on record under its caller */
const marked = (D: Snapshot): boolean => (D.state?.payload as StoredPayload | undefined)?.callers === true;
/** That each try of a unit so far was turned away (`HandOff.away`), with what says so: `seen`, of each store that answered one, the oldest run that did, and `bare`, whether an answer carried
 *  no verified fencing headers. Each is judged when the unit is settled, and not before: by then a run may be stale, or the port bound, that was not when the answer came */
interface AwayTries { why: string; seen: { store: string; generation: number }[]; bare: boolean }
/** What the transport of `h` says of the tries of this attempt. A transport of the host may set anything: what is not of its form, or throws as it is read, counts as not set, so that no mistake there keeps the instance
 *  from the peer's message. Each field is read once, since a getter may say another thing the next time */
const saidAway = (h: HandOff): AwayTries | undefined => {
  try {
    const said = h.away;
    if (!said) return undefined;
    const { why, seen, bare } = said as Partial<Record<keyof AwayTries, unknown>>, runs = seen === undefined ? [] : Array.isArray(seen) && Array.from(seen as Peer[], ({ store, generation }) => ({ store, generation }));
    if (typeof why !== "string" || (bare !== undefined && typeof bare !== "boolean")) return undefined;
    if (!runs || !runs.every((s) => typeof s.store === "string" && Number.isSafeInteger(s.generation))) return undefined;
    return { why, seen: runs, bare: bare ?? !runs.length };
  } catch { return undefined; } // (a `seen` with a hole in it, or a getter that threw)
};
/** `AwayTries` of the unit of `p`, of all its attempts so far: what those before the last one left, and what the transport says of that one (none while the copies of the next are counted) */
const lastAway = (p: Pub): AwayTries | undefined => {
  const was = p.away ?? undefined;
  if (!p.h || p.away === null) return was;
  const its = saidAway(p.h), seen = new Map<string, number>();
  if (!its) return undefined;
  for (const { store, generation } of [...(was?.seen ?? []), ...its.seen]) seen.set(store, Math.min(generation, seen.get(store) ?? generation));
  return { why: its.why, seen: [...seen].map(([store, generation]) => ({ store, generation })), bare: was?.bare === true || its.bare };
};
/** The 0.1 runtime's queue of an outbound message: its port and, on a keyed port, its conversation. */
const queueKey = (q: Queue) => canonical(q as unknown as Json);
/** The name of a unit of the store `sid`, given its entries, or those a lazy receipt left of it (durable-op6.md 11.5): the commit
 *  that sent it and its queue, which each of them holds. The queue is there by its port and a hash: the key of a conversation may
 *  be personal data, and the name goes to standard error where the host has no hook. One that goes alone has its number too: the commit put others there */
const unitName = (sid: string, [e]: readonly OutboxEntry[]): string => `U:${e!.v}:${e!.queue.port}:${sha256([sid, e!.queue] as unknown as Json)}:${e!.c}${e!.alone ? `:${e!.j}` : ""}`;
const emptyMon = (): Monitors => ({ seen: {}, near: {}, dup: [] });
/** the messages turned away on `port` (`Monitors.turned`) */
const turnedOn = (mon: Monitors, port: string): string[] => (mon.turned && own(mon.turned, port)) ?? [];
/** `mon` with `ts` as those (a port with none has no member there, and neither have the monitors with no port) */
function withTurned(mon: Monitors, port: string, ts: string[]): Monitors {
  const { turned, ...rest } = mon, all = { ...turned };
  if (ts.length) setEntries(all, port, ts); else if (Object.hasOwn(all, port)) delete all[port];
  return { ...rest, ...(Object.keys(all).length ? { turned: all } : {}) };
}
const emptyPayload = (): Payload => ({ inst: null, index: {}, breaches: [], evicted: {}, fence: {}, peers: {}, verified: {}, mon: emptyMon(), known: {}, aged: {}, lost: [], callers: false });
/** an option that is a whole number of at least `min`, when given; throws otherwise */
function wholeOption(name: string, v: number | undefined, min: number): void {
  if (v !== undefined && (!Number.isSafeInteger(v) || v < min)) throw new RangeError(`${name} is a whole number of at least ${min}, not ${String(v)}`);
}

/** PO11 (ii): the id of a finding about a request before any step (a retry beyond the response horizon, a unit partly
 *  taken before, a copy whose record left the retention), or about a unit handed again beyond its port's `dup` budget
 *  (durable-op6.md 11.5): derived from the instance, the port, the conversation, the
 *  sorted message ids (of a unit handed, its name in their place, which a replay's copy does not have) and the kind of
 *  finding, with no generation, so that every request that makes it, in any run, reports it with the same id */
const findingId = (x: string, port: string, conv: Json, ids: string[], kind: string): string =>
  `f-${sha256([x, port, conv, [...ids].sort(), kind] as Json).slice(0, 32)}`;
/** F9': what a step has to tell besides its breaches: what a dead letter broke, or a notice of a port with a broker */
type Told = Pick<PendingBreach, "violation" | "notice">;
/** F9': the same, as the commit `c` keeps them until the host is told */
const brokenIn = (c: CommitId, told: readonly Told[]): PendingBreach[] => told.map((x, k) => ({ id: `${c}:v${k}`, breach: [], ...x }));
/** PO11 (i): the id of the breaches a refused unit's observation commit records, from their occurrences' identities */
const occurrenceId = (x: string, occ: string[]): string => `o-${sha256([x, [...occ].sort()] as Json).slice(0, 32)}`;
function json<T>(v: T): T { return JSON.parse(JSON.stringify(v)) as T; }
/** an own property of a map of the payload (its keys are port names or store ids, any string) */
function own<T>(m: Record<string, T>, k: string): T | undefined {
  return Object.prototype.hasOwnProperty.call(m, k) ? m[k] : undefined;
}
/** the response index of a port: an own property only (a port may be named `constructor` or `__proto__`) */
function entriesOf(index: Record<string, IndexEntry[]>, port: string): IndexEntry[] {
  return Object.prototype.hasOwnProperty.call(index, port) ? index[port] : [];
}
function setEntries<T>(index: Record<string, T>, port: string, es: T): void {
  Object.defineProperty(index, port, { value: es, enumerable: true, writable: true, configurable: true });
}
/** retention by age (3.2): whether the reading `r` is past the expiry instant `x` (strictly: an entry is kept at `x`) */
const past = (r: number, x: number): boolean => r > x;
/** Q10: how many entries the response index of a port has dropped */
const evictedOf = (evicted: Record<string, number>, port: string): number => (Object.prototype.hasOwnProperty.call(evicted, port) ? evicted[port] : 0);
/** whether a delivery took its message: it ran the handler, or it is a copy the model takes as one (a replay, a
 *  discard). A rejection (outside the protocol or a window), a refusal (beyond `max`), a violation and a deferral do
 *  not. A choice where the design is silent: a member that is a replay or a discard counts as taken, as the model's step
 *  takes it */
const takes = (d: Delivery) => d.outcome === "received" || d.outcome === "replayed" || d.outcome === "discarded";
/** whether an answer is that of an input taken, one message of a unit at least (not a refusal, nor a committed rejection,
 *  nor one beyond `max`) */
const taken = (a: Delivery | UnitAnswer) => ("deliveries" in a ? a.outcome === "taken" && a.deliveries.some(takes) : takes(a));
/** the acknowledgement of a delivery's options, called as the method of them it may be */
function ackOf<A>(o: { ack?: (a: A, replayed?: boolean) => void }): ((a: A, replayed?: boolean) => void) | undefined {
  const { ack } = o;
  return ack && ((a, replayed) => { hear(ack.call(o, a, replayed), rejected("ack", [])); });
}
/** the answer of a retry, or of a step, in the shape the entry declares (the response index holds a delivery's or a
 *  unit's): `receive` gets a Delivery, and `receiveUnit` a UnitAnswer. A choice where the design is silent: a
 *  `receive` retry of one message of a committed unit gets that message's delivery, and a `receiveUnit` retry of a
 *  committed delivery a unit answer `taken` that holds it. A unit of one message is a unit (3.7), as one of several is */
function asDelivery(a: Delivery | UnitAnswer, id: string | undefined, entryIds: string[] | null): Delivery {
  if (!("deliveries" in a)) return a;
  const d = entryIds && id !== undefined ? a.deliveries[entryIds.indexOf(id)] : undefined;
  if (!d) throw new Error(plain(`internal error: the unit answer of ${JSON.stringify(entryIds)} holds no delivery of '${id}'`));
  return d;
}
function asUnit(a: Delivery | UnitAnswer, ids: string[], entryIds: string[] | null): UnitAnswer {
  // a delivery is answered here only from the response index: a committed one, so its message has its outcome
  if (!("deliveries" in a)) return { outcome: "taken", deliveries: [a] };
  if (!entryIds || entryIds.join("\u0000") === ids.join("\u0000")) return a;
  return { outcome: a.outcome, deliveries: ids.map((id) => asDelivery(a, id, entryIds)) };
}

export class DurableRuntime {
  readonly inner: Runtime;
  readonly g: number;
  readonly nonce = newNonce();
  private readonly store: Store;
  private readonly R: number;
  private n = 0;
  private tokens = 0;
  private stopped = false;
  /** the restart has begun (it is made once), and it has checked every instance: only then an entry is taken */
  private begun = false;
  private started = false;
  /** the store's id, read after the run's fence (the store gives it then) */
  private sid = "";
  private readonly mems = new Map<string, Mem>();
  private readonly cap = new Map<string, Capture>();
  /** the instances whose exclusive window is held, and the settlements that wait for it */
  private readonly held = new Map<string, { over: boolean }>();
  /** (the window whose release was cut is over all the same) */
  private holding(x: string): boolean { const h = this.held.get(x); return h !== undefined && !h.over; }
  private readonly waiting = new Map<string, { p: Pub; token: number; go: () => Gen<void> }[]>();
  /** the inputs past their take point (`takesBegun`) */
  private takes = 0;
  /** the answers of this run's steps, each with the id of the commit that recorded its step (`commitOf`) */
  private readonly commitIds = new WeakMap<object, CommitId>();
  /** Q10: the errors that refuse a message whose id is on record with no answer (`recordedNotRun`), each with its instance */
  private readonly findings = new WeakMap<object, string>();
  /** the store breaches this run found (rule H: a peer's, thrown through a transport, is a host error) */
  private readonly ownBreaches = new WeakSet<StoreBreach>();
  /** the errors of the store and of the clock that left an instance owed (rule O), and whether it is the clock's; of those that are no
   *  object, the last only */
  private readonly owedErrors = new WeakMap<object, Owed>();
  /** rule H: the errors met by the entry going on (`entry`) */
  private frame: Frame | null = null;
  private owedValue: { e: unknown; from: Owed } | null = null;
  /** R6: the stop records found and the generations that fenced the store, as of the last listing */
  private found = new Set<number>();
  private fenced: number[] = [];
  /** OL: the stop records found that are an operator's, and the tombstone generations this run's commits lifted on them */
  private operator = new Set<number>();
  private known = new Set<number>();
  /** OL: a stop record the last listing could not read, so the next read lists again */
  private unread = false;
  /** OL: the lifts this run's commits made on stop records not yet read, counted once a read finds them the operator's */
  private unclassifiedLifts = new Map<number, number>();
  private operatorLifts = 0;
  private readonly operatorUnits = { taken: 0, lost: 0 };
  /** PO11 (i): the attempts that observed an occurrence whose identity is the attempt itself (A4) */
  private attempts = 0;
  /** Q7: the monotonic clock's origin, and the last reading of the wall clock */
  private base = 0;
  private t0 = 0;
  private lastWall = -Infinity;
  private lastMono = 0;
  /** retention by age (3.2): this run's ports that have it, with their `E`, `σ`, capacity, index and kind */
  private readonly agedPorts = new Map<string, { E: number; skew: number; C: number; pi: number; dedup: boolean }>();
  /** retention by age: the newest reading this run has taken on each port of each instance (with the mark, the floor) */
  private readonly floors = new Map<string, number>();
  /** retention by age: per instance, while its exclusive window is held, the payload read and the reading of each aged
   *  port (one per port in a window: the admission's, the step's prune and the commit's are the same) */
  private readonly ageCtx = new Map<string, { P: Payload; at: Map<string, number> }>();

  /** the host's options, each function of which is called as `calledSafely` says. A function read here and called from another that is
   *  put here (`const old = opts.externals.ok; opts.externals.ok = () => old()`) is a function of the host in each: a promise that it returns and
   *  that rejects is told by both */
  readonly opts: DurableOptions;
  private readonly emptied: InternalOptions["emptied"];
  /** the logs of the store, where it has any; and from the restart on, this component's reader of them */
  private readonly logs: InternalOptions["logs"];
  private reader: LogReader | undefined;
  /** why a step that no one asked for was not made, as the host was told last: a message that a log gives again is refused for the same reason each time */
  private readonly causes = new Map<string, string>();
  /** what makes the trace's file, where a trace is kept, as it was when the runtime was made; and the file, from the first export of the run to its stop */
  private readonly tracing: DurableOptions["trace"];
  private sink: ReturnType<typeof sinkOf> | undefined;
  /** whether its header is in it */
  private headed = false;
  /** the instances that may have a commit which no file of the trace has, each with the number of its newest one; undefined before the first export of the run, which looks at every instance */
  private unfiled: Map<string, number> | undefined;
  private commits = 0;
  /** an export is going on. One at a time: a write that fails takes each line off the file that is not synced, and so those of an export around it, which would then mark what no file has */
  private exporting = false;
  constructor(readonly generated: Generated, opts: DurableOptions, internal: InternalOptions = {}) {
    this.opts = calledSafely(opts);
    this.emptied = internal.emptied;
    this.logs = internal.logs;
    // item 9: this runtime does not run request clauses yet
    checkModuleVersion(generated);
    refuseClauses(generated.service, this.logs !== undefined);
    if (this.logs?.served.reads.size && opts.instanceKey) throw new TypeError(`instanceKey: the port '${[...this.logs.served.reads.keys()][0]}' reads a log, and there the key of a message is the name of its instance. Leave 'instanceKey' out, or take 'log' from that port`);
    this.store = opts.store;
    this.g = opts.generation;
    this.R = opts.horizon ?? 64;
    // Q10's bounds are whole numbers: at least one id kept per port (none would keep no copy apart), and no fewer than
    // zero `dedup` records beyond the model's
    wholeOption("idHorizon", opts.idHorizon, 1);
    wholeOption("recordHorizon", opts.recordHorizon, 0);
    const capOf = (e: string) => { let c = this.cap.get(e); if (!c) this.cap.set(e, (c = { losses: [], told: [], steps: [], answered: [], out: [], sched: [], breach: [], occ: [], at: new Map() })); return c; };
    this.tracing = this.opts.trace;
    const its = this.innerOptions({
      output: (o) => { capOf(o.entity).out.push(o); },
      schedule: (t) => { capOf(t.entity).sched.push({ t, un: false, waited: this.inner.waited(t) }); },
      unschedule: (t) => { capOf(t.entity).sched.push({ t, un: true }); },
      onBreach: (e, b) => { const c = capOf(e); c.at.set(b, c.breach.length); c.breach.push(...b); },
      onOccurrences: (e, ids) => { capOf(e).occ.push(...ids); },
      onBroken: (e, v, d) => { capOf(e).told.push({ violation: { v, d } }); },
      onNoted: (e, notice) => { capOf(e).told.push({ notice }); },
    });
    // (the commit has the breaches and the notices of its own, and the settlements)
    const counts = (e: string, { losses }: Seen) => { const c = capOf(e); for (const l of losses) if (!c.losses.includes(l)) c.losses.push(l); };
    if (this.tracing) tapOf.set(its, {
      step: (e, st, _left, seen) => { capOf(e).steps.push(st); counts(e, seen); }, none: (e, a, _o, seen) => { if (a.outcome !== "deferred") capOf(e).answered.push(a); counts(e, seen); },
      settled: (e, _s, _left, seen) => { counts(e, seen); }, ends: counts,
    });
    this.inner = this.runtimeOf(its);
    // retention by age (3.2): a provides port, with or without `dedup`, with `E` and `σ` (no defaults) and a capacity
    // of at least 1; anything else is refused when the runtime is made
    const aged = internal.aged;
    if (aged !== undefined) {
      if (!aged || typeof aged !== "object" || Array.isArray(aged)) throw new TypeError("aged is an object of ports, each { expiry, skew, capacity? }");
      for (const port of Object.keys(aged)) {
        const pi = this.inner.sem.ports.findIndex((q) => q.name === port), a = aged[port];
        if (pi < 0) throw new TypeError(`aged names '${port}', which is not a port of the service`);
        if (!this.inner.sem.ports[pi].provided) throw new TypeError(`aged names '${port}', a requires port: retention by age is for provides ports`);
        if (!a || typeof a !== "object") throw new TypeError(`aged.${port} is { expiry, skew, capacity? }`);
        for (const k of ["expiry", "skew"] as const) {
          if (a[k] === undefined) throw new TypeError(`aged.${port}.${k} is required (no default)`);
          wholeOption(`aged.${port}.${k}`, a[k], 0);
        }
        wholeOption(`aged.${port}.capacity`, a.capacity, 1);
        if (a.expiry + a.skew > AGED_MAX) throw new RangeError(`aged.${port}: expiry + skew is at most ${AGED_MAX} ms (2^48), not ${a.expiry + a.skew}`);
        this.agedPorts.set(port, { E: a.expiry, skew: a.skew, C: a.capacity ?? opts.idHorizon ?? 4096, pi, dedup: !!this.inner.sem.ports[pi].dedup });
      }
    }
  }

  /** the options of a 0.1 runtime over the payload: the host's, with the clock of Q7 when the host gives none. A
   *  choice where the design is silent: the dates of a date clock come from this model time, as in 0.1; D-FT-3's wall
   *  clock for dates only is not applied */
  private innerOptions(caught: { [K in "output" | "schedule" | "unschedule" | "onBreach" | "onOccurrences" | "onBroken" | "onNoted"]: RuntimeOptions[K] } & { onViolation?: undefined }): RuntimeOptions {
    // Q10: the seen ids and the `dedup` records kept, and the records dropped remembered
    // and, on a port with retention by age, the groups of the commits past their expiry instant (3.2; none outside
    // an entry on the instance: a view drops nothing)
    // (rule H: the 0.1 runtime makes of a RuntimeError that an external throws a violation, with its message alone: what
    // came with it, the errors of an entry the external took, is given in a notice)
    // (the proxy is of an object of its own: one of a frozen `externals` may answer nothing but the frozen function)
    const externalsOf = (given: NonNullable<RuntimeOptions["externals"]>) => heardAs(given, new Proxy(Object.create(given) as typeof given, { ...writtenTo(given), get: (_o, k) => {
      const f = Reflect.get(given, k) as unknown;
      return typeof f !== "function" ? f : (...a: unknown[]): unknown => {
        try { return (f as (...a: unknown[]) => unknown).apply(given, a); } catch (e) {
          const came = isA(e, RuntimeError) ? new ErrorsRead([e]).list([e], true).slice(1) : [];
          if (came.length) giveNotice(this.opts, () => `the errors that came with one of the external '${String(k)}': ${saysOf(came)}`);
          throw e;
        }
      };
    } }));
    const host = this.opts;
    const quarantined = (x: string) => this.quarantined(x);
    return optionsOver(host, {
      // (Q12: a refusal of an instance that a callback of the step had quarantined is no answer of the entry, which ends with the breach)
      get onViolation(): RuntimeOptions["onViolation"] { const tell = host.onViolation; return tell && ((x, v, d) => { if (!quarantined(x)) tell.call(host, x, v, d); }); },
      ...caught, trace: undefined, clock: () => this.now(), retention: { ids: host.idHorizon ?? 4096, records: host.recordHorizon ?? 64 },
      get externals() { const given = host.externals; return given && externalsOf(given); },
    });
  }
  /** retention by age's rule for the 0.1 runtime (`ageOf`, internal: ../age.ts) */
  private readonly ageRule: AgeOf = (e, i) => {
    const port = this.inner.sem.ports[i]?.name;
    if (port === undefined || !this.agedPorts.has(port)) return null;
    const ctx = this.ageCtx.get(e);
    return ctx ? this.expired(ctx.P, port, ctx.at.get(port)!).map((g) => g.ids) : [];
  };
  /** by instance, while an entry has it: the messages of the first unit of each queue, as the entry read them, each with its entry's key and its queue. Only these can any
   *  attempt have handed, of this run or of one before (Q9: the next unit is handed once each entry of the first is settled). `mayHave` asks by the key whether one did, so the rest of a
   *  long queue is left out for its cost alone: with it the answers are the same */
  private readonly heads = new Map<string, ReadonlyMap<string, { key: string; q: string }>>();
  /** whether an attempt may have handed the message `id` of `x`: one of this run did, or one of an earlier run may have. Not one that answered `unsent` and was the first: nobody has it */
  private mayHave(x: string, id: string): boolean {
    const heads = this.heads.get(x), h = heads?.get(id);
    return !heads || (!!h && (this.mem(x).unknown.has(h.key) || (this.mem(x).pubs.get(h.q)?.unit.includes(h.key) ?? false)));
  }
  /** the instance `x` as the store has it in `D`, for an entry that may take messages off or settle them */
  private importFrom(x: string, D: Snapshot, P: Payload, still = false): void {
    const qs = new Map<string, OutboxEntry[]>();
    for (const e of D.state?.man.live ?? []) {
      const r = e.kind === "outbox" && e.status === "unsettled" ? D.records.get(e.key) : undefined;
      if (r?.kind !== "outbox") continue;
      const q = queueKey(r.queue), es = qs.get(q);
      if (es) es.push(r); else qs.set(q, [r]);
    }
    this.heads.set(x, new Map([...qs].flatMap(([q, es]) => firstUnit(es).map((e) => { const o = messageOf(e); return [o.ref ?? o.id, { key: outboxKey(e.v, e.c, e.j), q }] as const; }))));
    this.inner.importInstance(x, P.inst, still);
  }
  /** a 0.1 runtime over `opts`, with retention by age's rule, and what a refusal says of its message, registered for it */
  private runtimeOf(opts: RuntimeOptions): Runtime {
    ageOf.set(opts, this.ageRule);
    copyOf.set(opts, (x) => this.cap.get(x)?.copy?.());
    handedOf.set(opts, (x, id) => this.mayHave(x, id));
    if (this.logs) nativeOf.add(opts);
    return new Runtime(this.generated, opts);
  }

  /** Q7 (D-FT-3): model time on a monotonic source, from the larger of the wall clock at the start and the largest
   *  instant the store holds (set by the restart); a wall clock that goes back is a notice, not a refused step. It went
   *  back when it reads less than at the last reading, or when it advanced since by less than the monotonic clock did,
   *  by more than a clock that is only slewed can lose (`SLEW` of the time passed, and `GRAIN`) */
  private monotonic(): number {
    // (the monotonic clock read before the wall clock here, and after it at the last reading: a pause between the two
    // reads makes the time passed look shorter, never longer, so it gives no notice)
    const before = performance.now(), w = Date.now(), wall = this.lastWall;
    const passed = before - this.lastMono, behind = passed - (w - wall);
    // each step back is one notice (not one per reading until the wall clock is ahead again), noted before it is given: a
    // host that reads the clock from the notice does not find it again; a notice that throws does not cut the step that
    // reads the clock
    this.lastWall = w;
    this.lastMono = performance.now();
    if (w < wall || behind > GRAIN + passed * SLEW) giveNotice(this.opts, `the wall clock went back by ${Math.max(1, Math.round(behind))} ms; model time goes on with the monotonic clock`);
    // (read again: a host that read it from the notice has a later reading than the one above)
    return this.base + Math.floor(performance.now() - this.t0);
  }

  // -----------------------------------------------------------------------------------------------------------------
  // The entries. Each runs its generator through, calling the hook at each point.

  /** RESTART (3.6 with R5): before any other entry */
  start(): void { this.drive("", this.startSteps()); }
  /** a delivery (STEP), acknowledged through `ack` after its commit and its check, then checked again */
  receive(entity: string, port: string, msg: string, values: unknown[], o: ReceiveOptions = {}): Delivery {
    return this.drive(entity, this.receiveSteps(entity, port, msg, values, o));
  }
  /** a unit receipt (3.7): the messages of one queue, in order and in one commit, each as `receive` takes it alone; none of
   *  them when one is deferred, or its step is refused for a violation or throws */
  receiveUnit(entity: string, port: string, msgs: ({ msg: string; values: unknown[]; id: string } & Sent)[], o: UnitOptions = {}): UnitAnswer {
    return this.drive(entity, this.unitSteps(entity, port, msgs, o));
  }
  /** F9': the report of a message that its broker ended without an `Ack` (`Runtime.deadLetter`), acknowledged through `ack` after its commit
   *  and its check. The same report again is `ignored`, with the reason `told`: the commit has the event */
  deadLetter(entity: string, port: string, msg: string, values: unknown[], o: ReportOptions): Delivery { return this.drive(entity, this.reportSteps(entity, port, msg, values, o)); }
  /** F9': `Runtime.places` on the last commit */
  places(entity: string, port: string): Places { return this.drive(entity, this.placesSteps(entity, port)); }
  /** Item 9: `allow`, for an adapter that has an answer of its own to give before the instance is read, as `Runtime.authorize` */
  authorize(entity: string, port: string, event: string, sender: Value | undefined): void { this.drive(entity, this.authorizeSteps(entity, port, event, sender)); }
  /** Item 9: `Runtime.ownConversation` in the durable runtime: the key of the instance on record, or the host's for a name with none */
  ownConversation(entity: string, port: string): Value { return this.drive(entity, this.ownSteps(entity, port)); }
  /**
   * Item 9, RF (item9-proof.md 3.10, PO13 (b)): the value of the read `read` of `port` on the state of the last commit, and
   * that state's version, the count of the instance's commits over every run of the store (0: none). One snapshot read gives
   * the records, the state and the store's generation, and the check of a step's read must pass on them: a run that a later
   * one fenced stops, an instance whose store broke its word is quarantined, and neither gives a value. It commits nothing,
   * tells the host nothing but a refused sender or a store breach, reads no clock, and gives the instance nothing it is owed.
   * Refused while an entry of the instance is going on, as `Runtime.read` is.
   */
  read(entity: string, port: string, read: string, args: unknown[] = [], o: { sender?: Value } = {}): { value: Value; version: number } {
    return this.drive(entity, this.readSteps(entity, port, read, args, o.sender));
  }
  fire(entity: string, timer: string, generation: number, key?: Value): Delivery {
    const who = this.nameOf(entity, "timer", timer, key);
    return this.orLater(entity, who, () => this.drive(entity, this.fireSteps(entity, timer, generation, key, who)));
  }
  timeout(entity: string, port: string, msg: string, generation: number, key?: Value): Delivery {
    const who = this.nameOf(entity, "timeout", port, msg, key);
    return this.orLater(entity, who, () => this.drive(entity, this.timeoutSteps(entity, port, msg, generation, key, who)));
  }
  tick(entity: string): { late: string[]; breach: string[] } { return this.drive(entity, this.tickSteps(entity)); }
  /** wakes the publishers of `entity` (a unit answered `unknown`, or `lost` when another attempt may have reached the
   *  receiver, is handed again); refused before the restart, whose fence the publisher's checks need (K6) */
  wake(entity: string): void { this.drive(entity, this.wakeSteps(entity)); }
  /** Appends to the trace's file (`DurableOptions.trace`, without which it throws) the entry of each commit that is not in it yet, of every instance, in the
   *  order of its commits, and syncs the file once. Returns how many `entries` it appended. Nothing else of the process runs meanwhile, so give it `most`: it then stops once it has appended that many, or read that many
   *  instances. `more`: a call made now has something to append, left by that limit or by a step that was taken meanwhile. `skipped`: the instances that it may not read, in quarantine or with an entry going on (this call is then from a function of the host that the entry calls):
   *  what they have that no file has stays in the store, for a later call or the next run. One that throws (a full disk, say) has lost nothing: the next call appends what the file does not have for certain,
   *  so an entry may be there twice, the same both times. After the stop of the run it throws, and the file is closed.
   *  One export at a time: a call from a function of the host that an export calls (`onStoreBreach`, the trace's own file) throws `runtime.reentrant_export` */
  exportTrace(most?: number): { entries: number; more: boolean; skipped: string[] } { return this.drive("", this.exportSteps(most)); }
  /** OU, the operator's command (durable-op6.md 11.5): settles the unit at the head of one queue of `entity`, given by its
   *  name (`HandOff.unit`), whatever is left of it, as `taken` (the operator asserts that its receiver took it) or as `lost`
   *  (that no receiver took it and none will, an attempt under way included): for a unit no answer settles (Lemma U). The
   *  runtime cannot check the assertion. It throws, with nothing changed, for a unit not at the head, with no reason, when `log`
   *  throws (one line, before the commit), when a callback of the host has the unit handed or the run stopped before the commit, when
   *  two heads have the name (a collision of the hash in it), when the disk of a store with a log is full (nobody tries it again),
   *  and as `lost` while an earlier run with no stop record may still hand the unit (`operatorStop` writes one, OL). Then the
   *  next unit of the queue is handed */
  settleUnit(entity: string, o: UnitSettlement): void { this.drive(entity, this.operatorSteps(entity, o)); }
  /** OL, the operator's command (`operatorStop`), on this run's store: the stop records of earlier runs whose processes have ended,
   *  which one that was killed did not write. Never of this run, or of a later one. On a full disk it throws, and says which are written: called again, it writes the others */
  stopRuns(generations: readonly number[], o: { reason: string; log: (line: string) => void; at?: string }): { written: number[]; already: number[] } {
    const not = generations.find((g) => g >= this.g);
    if (not !== undefined) throw new Error(`stopRuns: generation ${not} is ${not === this.g ? "this run, which has not ended" : "above this run's"}: nothing is written`);
    return operatorStop(this.store, generations, o);
  }
  /** a clean stop: the stop flag, then the stop record (R6) */
  stop(): void { this.stopRun(CLEAN_STOP); }

  /** the generators themselves, for a test that pauses a run at a point */
  readonly steps = {
    start: () => this.entry("", this.startSteps()),
    receive: (entity: string, port: string, msg: string, values: unknown[], o: ReceiveOptions = {}) => this.entry(entity, this.receiveSteps(entity, port, msg, values, o)),
    fire: (entity: string, timer: string, generation: number, key?: Value) => this.entry(entity, this.fireSteps(entity, timer, generation, key)),
    wake: (entity: string) => this.entry(entity, this.wakeSteps(entity)),
    exportTrace: (most?: number) => this.entry("", this.exportSteps(most)),
  };

  /** whether the restart has checked every instance (from there entries are taken) */
  get isStarted(): boolean { return this.started; }
  /** whether the run has stopped */
  get isStopped(): boolean { return this.stopped; }
  /** the store's id (`Viz-Store`), known once the run has started */
  get storeId(): string { return this.sid; }
  /** PO11: the id of the commit that recorded the step of `answer`, an answer this run's entry returned (a delivery
   *  or a unit's answer), with the breaches it found; none for an answer no commit recorded (a refusal with nothing
   *  observed, an answer from the response index). In-process only: no answer written to the wire carries it (only a
   *  report through `onBreach` carries the id, its fourth argument) */
  commitOf(answer: Delivery | UnitAnswer): string | undefined { return this.commitIds.get(answer); }
  /** D-FT-1: the number of inputs this run has taken past their take point: a step that began the commit of its input
   *  (which may be written even if the commit or the check after it throws), or a retry found in the response index
   *  (committed before). A transport's receiver that reads it before an entry and after it knows whether the entry
   *  may have taken its input: if so, only the entry's own answer may refuse it, and any other failure is uncertain */
  get takesBegun(): number { return this.takes; }
  /** the runtime's clock: the host's, or the monotonic clock of Q7 (the HTTP adapter arms its timers by it: `arms`, a reading
   *  to arm one, whose error cuts nothing of the step that arms it, `isArmingError`) */
  now(arms = false): number {
    // (a clock that cannot be read, a getter that throws, is one that throws)
    let t: number | undefined;
    try { const clock = this.opts.clock; if (clock) t = clock.call(this.opts); else return this.monotonic(); } catch (e) { throw this.clockError(e, arms); }
    // (a reading the 0.1 runtime refuses, in its words: refused here, where it is known as the clock's error)
    if (!Number.isInteger(t)) throw this.clockError(new Error(`the runtime's clock gave ${t}, not whole ms`), arms);
    return t;
  }
  /** an error of the clock (rule O): the step it cuts leaves its instance owing (`enter`) */
  private clockError(e: unknown, arms = false): unknown {
    this.kindOf(e, arms ? "arming" : "clock");
    if (this.frame) { this.frame.clock++; if (!arms && !this.frame.read.has(e)) this.frame.read.set(e, "clock"); }
    return e;
  }
  /** rule O: a reading below the instance's last instant, or the deadline of the timer fired, is one the 0.1 runtime refuses:
   *  the clock's error, of the entry on `x`; one of an entry on another instance, or of another runtime, which a callback
   *  passes on, is an error of the host */
  private wentBack(x: string, e: unknown): void {
    const c = causeOf(e);
    if (isA(c, ClockWentBack) && this.inner.cutByClock(x, c)) this.clockError(c);
    if (this.inner.cutByClock(x, c) && !isA(c, ClockWentBack) && this.owedOf(c) === undefined) this.frame!.torn = true;
  }
  /** an error of the store (rule O): one the store threw in an entry is the store's there, also when the clock throws the same (`whole`) */
  private storeError(e: unknown): void {
    this.kindOf(e, "store");
    this.frame?.cut.add(e);
    this.frame?.read.set(e, "store");
  }
  private kindOf(e: unknown, from: Owed): void {
    this.frame?.own.add(e);
    if (typeof e === "object" && e !== null) this.owedErrors.set(e, from); else this.owedValue = { e, from };
  }
  private owedOf(e: unknown): Owed | undefined { return typeof e === "object" && e !== null ? this.owedErrors.get(e) : this.owedValue !== null && same(this.owedValue.e, e) ? this.owedValue.from : undefined; }
  /** whether `e` is an error of this run's clock, and not of its store */
  isClockError(e: unknown): boolean { const from = this.owedOf(e); return from === "clock" || from === "arming"; }
  /** whether `e`, just thrown by an entry, is an error of its clock at a reading to arm a timer (`now`), which cut nothing of the step
   *  that armed it. A clock may throw one object at every reading, and a store the same: what tells them is what threw it in that
   *  entry (`whole`), so it is asked before another entry is taken */
  isArmingError(e: unknown): boolean { return this.owedOf(e) === "arming"; }
  /** The host did not take the timer `t`, which `schedule` gives it now, and an adapter keeps the error: one that waited for a settlement at a broker's port waits still */
  notTaken(t: Scheduled): void { this.inner.stillWaits(t); }
  /** rule O (3.9): whether an error of the store or of the clock left `entity` with something its committed state owes the
   *  host (a timer, a breach, a unit), which the next entry on it that reads the store gives */
  owing(entity: string): boolean { return (this.mems.get(entity)?.owes ?? "nothing") !== "nothing"; }
  /** marks `entity` so: for a host that lost what it was given (a timer it could not fire, its clock having thrown) */
  owe(entity: string): void {
    const m = this.mem(entity);
    m.owes = "all";
    m.marks++;
    if (this.stopped || m.quarantined) return;
    try { this.opts.onOwed?.(entity); } catch (e) { // (no answer of the entry: told alone)
      line(() => `viz runtime: ${new HookError("onOwed", [entity], e).message}`);
    }
  }
  /** an operation of the store for the instance `x` (rule O): one that throws leaves x owing, whatever entry made it */
  private ofStore<T>(x: string, f: () => T): T {
    try { return asked(f); } catch (e) {
      this.storeError(e);
      this.owe(x);
      throw e;
    }
  }
  /** whether `e` is an error of this run's store on one instance, or of its clock: it left the instance owed (rule O), and
   *  the next entry on it recovers it */
  isOwedError(e: unknown): boolean { return this.owedOf(e) !== undefined; }
  /** whether `e`, which an entry on `entity` threw, is this run's own word on it: no function of the host and no store threw it, whatever its class.
   *  Its stop, and a store breach that it found of `entity`, are its own by whatever way they came: no nested entry could make them otherwise */
  isOwn(e: unknown, entity: string): boolean { return this.cuts(e, entity) || !ofHost(e); }
  /** Q10: whether `e` refused the message that `entity` was given since its id, or one of its unit, is on record with no answer to give: it was not
   *  run. (Not one that a function of the host let through: it is of a message that the host gave) */
  recordedNotRun(e: unknown, entity: string): boolean { return this.findings.get(e as object) === entity && !ofHost(e); }
  /** the VIZ store that answered on `port` of `entity`, as the instance has it by now (`HandOff.peer`: when the unit was handed), if any */
  peerOn(entity: string, port: string): string | undefined { return own(this.payloadOf(this.readOf(entity)).peers, port); }
  /** whether `entity` is quarantined after a store breach */
  quarantined(entity: string): boolean { return this.mems.get(entity)?.quarantined ?? false; }
  /** OL's counts (durable-op6.md 6.4): the operator's stop records the run has found, and the generations its commits
   *  lifted on them, from tombstones (R6) and from holds (O2 (b)); and OU's: the units settled in this run on the
   *  operator's word (11.5) */
  monitors(): { operatorStops: number[]; operatorLifts: number; operatorUnits: { taken: number; lost: number } } {
    return { operatorStops: [...this.operator].sort((a, b) => a - b), operatorLifts: this.operatorLifts, operatorUnits: { ...this.operatorUnits } };
  }

  /** The committed payload of `entity` (none: the initial instance), read from the store. */
  payload(entity: string): Payload | null {
    return payloadOf(this.store.read(entity).state, entity);
  }
  /** The state of an instance as `Runtime.snapshot` gives it, from its committed payload, with time passed to the
   *  clock's now as the next step would pass it (a `tick` commits only what its monitors record, 3.7). */
  snapshot(entity: string): ReturnType<Runtime["snapshot"]> {
    // (a view tells the host nothing: what the tick finds is for the step that commits it)
    const view = this.runtimeOf(this.innerOptions({ output: undefined, schedule: undefined, unschedule: undefined, onBreach: undefined, onOccurrences: undefined, onViolation: undefined, onBroken: undefined, onNoted: undefined }));
    const inst = this.payload(entity)?.inst ?? null;
    if (!inst) {
      this.sureOthers(entity);
      view.knowKeys(this.inner);
      // (before the restart has read them, the keys are those that the store holds now)
      if (!this.started && view.sem.opts.per) for (const x of this.store.list()) { const k = this.payload(x)?.inst?.state.ik; if (k !== undefined) view.ownKey(x, k as string); }
      // (it is made at the clock's now, so no time is to pass; and the host is asked for its key once, with its error)
      return view.snapshot(entity);
    }
    view.importInstance(entity, inst, true);
    // (one stored under other rules of a named zone: as committed, 3.7)
    if (!view.otherRules(entity, inst)) try { view.tick(entity); } catch { /* a clock that went back, say: the state as committed */ }
    return view.snapshot(entity);
  }

  /** EXPORT (item2-proof.md 2.3) */
  private *exportSteps(most = Infinity): Gen<{ entries: number; more: boolean; skipped: string[] }> {
    if (!this.started) throw new Error("the durable runtime takes no entry before its restart (start)");
    if (!this.tracing) throw new Error("exportTrace: the runtime was made without the option 'trace'");
    if (most !== Infinity && !(Number.isSafeInteger(most) && most > 0)) throw new TypeError("exportTrace: the most entries that one call appends are a whole number, 1 or more");
    if (this.stopped) throw new RunStopped("no export is made after the stop");
    if (this.exporting) throw new RuntimeError("exportTrace from a function of the host that an export is calling: one export at a time. Nothing is lost: the one that is going on goes on where this error is caught, and ends with it where it is not", undefined, { code: "runtime.reentrant_export", values: {} });
    this.exporting = true;
    try { return yield* this.exportOnce(most); } finally { this.exporting = false; if (this.stopped) this.closeTrace(); }
  }
  /** The trace's file, closed once the run has stopped. (A function of the host may stop it in an export, which goes on to its end, and closes the file there) */
  private closeTrace(): void {
    const file = this.sink;
    if (!file || this.exporting) return;
    this.sink = undefined;
    // (each line that an export said it has was synced: a close that fails takes none)
    try { file.close(); } catch (e) { giveNotice(this.opts, () => `the trace's file could not be closed: ${say(e)}`); }
  }
  private *exportOnce(most: number): Gen<{ entries: number; more: boolean; skipped: string[] }> {
    const sink = this.sink ??= sinkOf(this.tracing!.call(this.opts, this.sid));
    if (!this.headed) {
      sink.write(canonical(headerOf(this.generated, "durable", { horizon: this.R, idHorizon: this.opts.idHorizon ?? 4096, recordHorizon: this.opts.recordHorizon ?? 64 }, this.sid)));
      sink.sync();
      this.headed = true;
    }
    const errs: HostErrors = { first: null }, put: { x: string; m: Mem; newest: number; keys: RecordKey[]; all: boolean }[] = [];
    let entries = 0, reads = 0;
    const unfiled = this.unfiled ??= new Map(this.store.list().map((x) => [x, 0]));
    let round = unfiled.size;
    for (const [x, newest] of unfiled) {
      if (!round--) break;
      const m = this.mem(x);
      if (m.quarantined || this.holding(x)) continue;
      if (reads === most || entries === most) break;
      reads++;
      // (to the end of the list: one that the store cannot read, at each export, keeps no other from its turn)
      unfiled.delete(x);
      unfiled.set(x, newest);
      // line 1: x read and checked in its window, as any read has it; and of it the commit records that are not exported, by version
      let todo: (readonly [RecordKey, CommitRecord])[];
      try {
        todo = this.look(x, (D) => {
          const marked = new Set((D.state?.man.live ?? []).flatMap((e) => (e.kind === "commit" && e.exported ? [e.key] : [])));
          return [...D.records].flatMap(([k, r]) => (r.kind === "commit" && !marked.has(k) && !m.exported.has(k) ? [[k, r] as const] : [])).sort(([, a], [, b]) => a.v - b.v);
        });
      } catch (e) {
        if (isA(e, StoreBreach) && this.ownBreaches.has(e)) continue;
        this.keep(errs, e); // (what the store throws of one instance keeps no other's from the file)
        continue;
      }
      const now = todo.slice(0, most - entries), all = now.length === todo.length;
      // line 2: each appended, outside the window, so that no step waits for the file
      for (const [, r] of now) {
        yield "eps1";
        sink.write(canonical(entryOf(x, r)));
        yield "eps2";
      }
      entries += now.length;
      put.push({ x, m, newest, keys: now.map(([k]) => k), all });
    }
    // line 3: the file synced, once for all of them
    if (entries) {
      sink.sync();
      yield "eps3";
    }
    // line 4, after that: exported(x), for the next commit on x to mark. And x has nothing that no file has, unless a commit came since
    for (const { x, m, newest, keys, all } of put) {
      for (const k of keys) m.exported.add(k);
      if (all && unfiled.get(x) === newest) unfiled.delete(x);
    }
    this.rethrow(errs);
    // what is on the list still: of the instances that may be read, those that the limit left, and those with a commit that came since
    const skipped: string[] = [];
    let more = false;
    for (const x of unfiled.keys()) if (this.mems.get(x)?.quarantined || this.holding(x)) skipped.push(x); else more = true;
    return { entries, more, skipped };
  }

  private *wakeSteps(x: string): Gen<void> {
    this.frame!.due = true;
    if (!this.started) throw new Error("the durable runtime takes no entry before its restart (start)");
    yield* this.pumpAll(x);
  }

  /** rule H: an entry, `steps`, whose errors are kept in one place while it runs, and thrown whole at its one end */
  private *entry<T>(x: string, steps: Gen<T>): Gen<T> {
    const frame: Frame = { kept: [], came: new Map(), clock: 0, own: new Set(), cut: new Set(), read: new Map(), found: new Set(), since: giftsSoFar() };
    // Q12: a store breach on x that a callback of the host found while the entry goes on, in an entry of its own (the restart is
    // none of one instance)
    const m = this.mems.get(x), before = m?.breach, marks = m?.marks ?? 0, on = this.started;
    const unsound = () => { const sb = on ? this.mems.get(x)?.breach : undefined; return sb === before ? undefined : sb; };
    /** the error it ends with, for `e`, which it throws: that breach, with `e` (the run's own stop is over all) */
    const over = (e: unknown): unknown => { const sb = unsound(); return sb && !this.cuts(e, x) ? sb : e; };
    for (;;) {
      const mine = this.frame, outer = going;
      this.frame = going = frame;
      let r: IteratorResult<Point, T>;
      try {
        r = steps.next();
        // (whatever it was to answer: it ends with the breach, 3.4)
        if (r.done && unsound()) this.sound(x);
      } catch (thrown) {
        const e = over(thrown);
        if (e !== thrown) frame.kept.push(thrown);
        this.whole(x, e, frame, outer);
        // (a notice of an error that can hold no other is a call of the host too)
        const last = over(e);
        if (last !== e) { frame.kept.push(e); this.whole(x, last, frame, outer); }
        // (rule O: an error of the runtime itself that cut a firing or a wake, a payment, or any entry from its commit on: what is committed may owe the host something then. And one that leaves answers that waited for its window: its next entry settles them. One mark an entry is enough)
        if (on && (frame.due || (this.mems.get(x)?.owes ?? "nothing") !== "nothing" || !this.holding(x) && !!this.waiting.get(x)?.length) && (frame.torn || [e, ...frame.kept].some((k) => ownError(causeOf(k)))) && (this.mems.get(x)?.marks ?? 0) === marks) this.owe(x);
        throw last;
      } finally { this.frame = mine; going = outer; }
      if (r.done) return r.value;
      yield r.value;
    }
  }
  /** rule H: gives `e`, the error an entry on `x` throws, every other one the entry met (`ErrorsRead.give`), or a notice
   *  when `e` cannot hold them; and `outer`, the entry it is thrown into by a callback, what came with it. The errors are
   *  read here, once; what is done with them after goes over what was read */
  private whole(x: string, e: unknown, { kept, came, since, read }: Frame, outer: Frame | undefined): void {
    // (rule O: one that the store, or a reading of the entry's own work, threw is such a one, whatever an arming threw since)
    for (const [k, its] of read) {
      const now = this.owedOf(k);
      if (now !== undefined && now !== its) this.kindOf(k, its);
      if (outer && outer.read.get(k) !== "store") outer.read.set(k, its);
    }
    const met = new ErrorsRead([e, ...kept], since), its = met.held.get(e)!;
    const others = [...new Set(kept)].filter((k) => !same(k, e) && !(its.step && same(k, its.cause)));
    for (const k of met.held.keys()) for (const c of came.get(k) ?? []) if (!met.held.has(c)) { others.push(c); met.add(c); }
    const given = others.length > 0 && met.give(e, others);
    if (others.length && !given) giveNotice(this.opts, () => `an error in an entry on '${x}' that threw another: ${saysOf(met.list(others, true))}`);
    if (outer) {
      const on = (k: unknown, cs: Iterable<unknown>) => { const all = outer.came.get(k) ?? new Set(); for (const c of cs) all.add(c); outer.came.set(k, all); };
      // (of each error it holds, too: a callback may let its cause alone through)
      for (const [k, cs] of came) if (met.held.has(k)) on(k, cs);
      if (given) on(e, others);
    }
    met.keepFor(e);
  }

  // -----------------------------------------------------------------------------------------------------------------
  // The logs of the store (docs/design/log-proof.md). The reader says whose turn it is, and what each commit does to them; here are its steps.

  /** the name of a step of `x` that no one sends again, among those that wait for room */
  private nameOf(x: string, ...of: (Value | undefined)[]): string { return canonical([this.logs?.served.component ?? null, x, ...of.map((v) => v ?? null)] as Json); }
  /** RD6: the step of a timer, or of a timeout of a contract. One that finds no room keeps its place, and is made again when there is some: until then it is late, and its generation says whether it is
   *  still due. Its host has fired it, and holds it no more. So a try that is refused leaves it as one that its host made would: where he fires it again, he is given it again (rule O), and that is
   *  after an error of the store or of the clock (`alone`), and after a value of `fresh` that the instance holds. After any other refusal he was told, and the next start gives it */
  private orLater(x: string, who: string, step: () => Delivery): Delivery {
    try { return step(); } catch (e) {
      if (!isA(e, NoRoom)) throw e;
      this.reader!.waits(who, () => {
        const d = this.alone(x, who, `a timer of '${x}' that waited for room`, () => this.orLater(x, who, step));
        if (typeof d === "object" && d.violation?.code === "runtime.new_not_fresh" && !this.owing(x)) this.owe(x);
      });
      return { outcome: "deferred", reason: "room", events: [], sent: [] };
    }
  }
  /** A step that no caller asked for, made in a turn of the logs: what its adapter would say of it is a notice, once for each reason. Its answer, also where a function of the host threw after
   *  its commit; "refused": nothing of it is kept; "off": nothing more is done on `x` in this run */
  private alone(x: string, who: string, what: string, step: () => Delivery): Delivery | "room" | "refused" | "off" {
    const tell = (why: string): void => { if (this.causes.get(who) !== why) { this.causes.set(who, why); sayNotice(this.opts, () => `${plain(what)}: ${why}`); } };
    if (this.stopped || this.quarantined(x)) return "off";
    unreturned.delete(this);
    try {
      const d = step(), v = d.violation;
      if (d.outcome !== "violation" || !v) this.causes.delete(who);
      else if (!this.opts.onViolation) tell(plain(`the step was refused: ${v.kind}${v.property !== undefined ? ` of '${v.property}'` : ""}${v.code !== undefined ? ` [${v.code}]` : ""}`));
      return d;
    } catch (e) {
      if (isA(e, NoRoom)) return "room";
      const its = unreturned.get(this) as Delivery | undefined, over = this.stopped || this.quarantined(x);
      unreturned.delete(this);
      // (the end of the run, and a store breach that the host has a hook for, are told where they are found)
      if (!over && ownError(e) && !this.owing(x)) this.owe(x);
      if (!(over && (isA(e, RunStopped) || (isA(e, StoreBreach) && this.opts.onStoreBreach)))) tell(made(() => plain(saysOf([e]))));
      return over ? "off" : its ?? "refused";
    }
  }
  /** `Served.step`: one step on what the log names next for the key */
  private hands(x: string, port: string, key: Value): ReturnType<Served["step"]> {
    const named: { hand?: Hand } = {}, who = this.reader!.who(x, port, key);
    const d = this.alone(x, who, `a step of '${x}' on a message of the log of '${port}'`, () => this.drive(x, this.handSteps(x, port, key, who, named)));
    return typeof d === "object" && !named.hand ? "none" : d as Delivery & Later;
  }
  private *handSteps(x: string, port: string, key: Value, who: string, named: { hand?: Hand }): Gen<Delivery> {
    return yield* this.stepSteps(x, null, () => {
      const hand = named.hand = this.ofStore(x, () => this.reader!.hand(port, key)), cap = this.cap.get(x)!;
      // (the log has nothing for the key by now)
      if (!hand) return [{ outcome: "deferred", events: [], sent: [] }];
      Object.assign(cap, { of: "log", hand, who } satisfies Partial<Capture>);
      return [this.inner.take(x, port, key, hand)];
    }, (a) => a as Delivery, undefined, false);
  }
  /** What the commit `c` on `x` does to the logs, by the rules as they are at this moment, and the clock: asked in the turn of the commit (1.1) */
  private logsPart(x: string, v: number, c: CommitId, did: Did, who: string | undefined, noRoom: () => Error): Part {
    const part = this.ofStore(x, () => this.reader!.part(x, v, c, did, who));
    if (part === "full") throw noRoom();
    if ("stale" in part) throw this.broken(x, part.stale);
    return part;
  }
  /** OL-18: a text that no log has room for, of a type of which the component can append a value, is refused where it comes in, as a value that is not of its field's type: a step that
   *  could not append it would have no end */
  private fits(x: string, port: string, msgs: { msg: string; values: unknown[] }[], key: Value | undefined): void {
    const most = this.logs?.served.texts, contract = this.inner.sem.ports.find((p) => p.name === port)?.contract;
    if (!most?.size || !contract) return;
    const ask = (t: { k: string; name?: string } | undefined, v: unknown, what: string): void => {
      const n = t?.k === "opaque" || t?.k === "ordered" ? most.get(t.name!) : undefined, text = t?.k === "ordered" ? ordOf(v)?.slice(1) : v, why = n !== undefined && typeof text === "string" ? textRefused(text, n) : null;
      if (why) throw new BadMessage(`${what} is ${why}`);
    };
    ask(this.inner.sem.opts.per, Runtime.instanceKey(x), "the name of the instance");
    ask(contract.key?.type, key, "the key");
    // (whatever else is wrong with them, `Runtime.message` says)
    for (const { msg, values } of msgs) contract.messages.get(msg)?.fields.forEach((f, k) => { if (Array.isArray(values)) ask(f.type, values[k], `field '${f.name}'`); });
  }

  private drive<T>(entity: string, steps: Gen<T>): T {
    const g = this.entry(entity, steps);
    for (;;) {
      const r = g.next();
      if (r.done) return r.value;
      this.opts.hook?.(r.value, entity);
    }
  }

  // -----------------------------------------------------------------------------------------------------------------
  // The executor's memory, the window, the reads, the checks, the stop and the effects.

  /** item9-proof.md 3.12: the names whose first commit threw: whether the store has an instance of each, and so whether its key is
   *  taken, only a read says */
  private readonly unsure = new Set<string>();
  /** before an entry on a name with no instance: what the store says of those */
  private sureKeys(x: string): void {
    this.unsure.delete(x); // (x was read for this entry, and is imported as read)
    this.sureOthers(x);
  }
  private sureOthers(x: string): void {
    for (const y of [...this.unsure]) {
      if (y === x || this.holding(y)) continue;
      let D: Snapshot;
      try { D = this.store.read(y); } catch { continue; } // (it keeps its key until a read says that it has none)
      this.unsure.delete(y);
      if (!this.payloadOf(D).inst) this.inner.importInstance(y, null);
    }
  }
  /** Lemma W: a name refused for its key (the error `e`), of which the store had nothing, leaves nothing in this run's memory */
  private unkept(x: string, had: boolean, e: unknown): unknown {
    if (!had && isA(e, InstanceKeyTaken)) this.mems.delete(x);
    return e;
  }
  /** the units settled `lost` that a committed payload says nobody was told of, less those this run has told: kept to be told */
  private toTell(m: Mem, lost: Lost[]): void { for (const t of lost) if (!m.lostTold.has(t.id)) m.lost.set(t.id, t); }
  /** item9-proof.md 3.12: tells the host of each unit of `x` settled lost, and why: its messages are gone from their queue;
   *  and of each message of a unit taken that its receiver rejected (L0-F16), or that nobody read what became of each (L0-F27) */
  private tellLost(x: string, m: Mem): void {
    // (each taken off before it is told: the host may enter from the notice)
    for (const t of m.lost.values()) {
      m.lost.delete(t.id);
      m.lostTold.add(t.id);
      const { ids, port, why } = t;
      if (t.rejected) giveNotice(this.opts, `a hand-off of '${x}' on '${port}': its receiver did not take ${ids.length === 1 ? "the message" : `${ids.length} of its messages, the last`} '${ids[ids.length - 1]}': settled, and not handed again${why !== undefined ? `: ${why}` : ""}`);
      else if (t.unread) giveNotice(this.opts, `a hand-off of '${x}' on '${port}': its unit (${ids.length === 1 ? "the message" : `${ids.length} messages, the last`} '${ids[ids.length - 1]}') is settled as taken, and what became of each message of it, one that the receiver rejected say, was not read${why !== undefined ? `: ${why}` : ""}`);
      else giveNotice(this.opts, `a hand-off of '${x}' on '${port}': its unit (${ids.length === 1 ? "the message" : `${ids.length} messages, the last`} '${ids[ids.length - 1]}') is settled lost, no receiver having taken it${why !== undefined ? `: ${why}` : ""}`);
    }
  }
  /** the end of an entry on `x`: the key it took is free again when no instance was made */
  private endKey(x: string): void {
    const m = this.mems.get(x);
    if (!m?.none) return;
    m.none = false;
    if (!this.unsure.has(x)) this.inner.importInstance(x, null);
  }
  private mem(x: string): Mem {
    let m = this.mems.get(x);
    if (!m) this.mems.set(x, (m = { acked: new Set(), handed: new Set(), effects: [], committed: false, listed: false, waits: false, quarantined: false, reported: new Set(), occ: new Map(), unknown: new Set(), lost: new Map(), lostTold: new Set(), exported: new Set(), owes: "nothing", marks: 0, pumps: 0, paying: false, pubs: new Map() }));
    return m;
  }

  /** the entry may act on `x`: the run is started and not stopped, and `x` is not quarantined */
  private alive(x: string): void {
    if (this.stopped) throw new RunStopped("no entry is taken after the stop");
    if (!this.started) throw new Error("the durable runtime takes no entry before its restart (start)");
    if (this.mem(x).quarantined) throw new Quarantined(plain(`instance '${x}' is quarantined after a store breach: no action is taken on it (Q12)`));
  }

  /** the exclusive window of `x` (3.1): one entry at a time on an instance; a nested one is refused. Its release says
   *  whether the clock failed in this entry within it (rule O: x is owed then) */
  private enter(x: string): () => boolean {
    if (this.holding(x)) {
      throw new RuntimeError(plain(`an entry on entity '${x}' while another on that instance is going on: one message at a time per instance; deliver after the call returns`),
        undefined, { code: "runtime.reentrant_delivery", values: { entity: x, entry: "durable" } });
    }
    // (what a window whose release was cut left)
    this.ageCtx.delete(x);
    this.heads.delete(x);
    const own = { over: false };
    this.held.set(x, own);
    const f = this.frame!, at = f.clock;
    return () => {
      own.over = true;
      try {
        this.held.delete(x);
        this.cap.delete(x);
        this.ageCtx.delete(x);
        this.heads.delete(x);
      } catch { /* the next window finds this one over, and begins with none of these */ }
      this.endKey(x);
      const failed = f.clock !== at;
      if (failed) this.owe(x);
      return failed;
    };
  }

  /** The window of `x`, with what the entry is to tell, and the timers that waited for a settlement before it. (What throws once the window is taken, a full stack, gives it back: else no entry on `x` is taken any more.
   *  So nothing is called between this and the `try` whose `finally` releases it, and in that `finally` nothing before the release) */
  private entered(x: string): [release: () => boolean, cap: Capture, waited: string[]] {
    const waited = this.inner.waiting(x), release = this.enter(x);
    try { return [release, this.capture(x), waited]; } catch (e) { release(); throw e; }
  }

  /** R6: lists the stop records (and the generations that fenced the store) */
  private listStops(): void {
    const s = this.store.stops();
    this.found = new Set(s.stopped);
    this.fenced = [...s.fenced];
    // OL: which of them are an operator's (a stop record is written once, so each is read once). The R6 set above comes
    // from the listing; only the operator's mark needs the record's content: a record that cannot be read now is a
    // notice, left unknown and read again at the next listing (the step goes on: its lifts do not depend on the mark)
    this.unread = false;
    for (const g of s.stopped) {
      if (this.known.has(g)) continue;
      let n: Json | undefined;
      try { n = this.store.stopRecord(g); } catch (e) {
        const why = (() => { try { return String((e as Error)?.message ?? e); } catch { return "an error"; } })();
        this.unread = true;
        giveNotice(this.opts, `the stop record of run ${g} could not be read (${why}); whether it is an operator's is read again at the next listing (OL)`); // a notice never cuts the listing
        continue;
      }
      if (byOperator(n)) {
        this.operator.add(g);
        this.operatorLifts += this.unclassifiedLifts.get(g) ?? 0;
      }
      this.unclassifiedLifts.delete(g);
      this.known.add(g);
    }
  }
  /** PO11, F3: the report of breaches a commit recorded. Only a report through onBreach marks them reported: without
   *  the hook they stay pending in the payload (a returned delivery may never reach the host: a schedule or an
   *  acknowledgement that throws), for a run that has it */
  /** PO11 (i): the occurrences of `known` the instance `inst` has not absorbed (the one rule, `Runtime.absorbed`): a
   *  later attempt from `inst` can find them again */
  private unabsorbed(known: Record<string, string>, inst: InstanceData | null): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [o, id] of Object.entries(known)) if (!this.inner.absorbed(inst, o)) setEntries(out, o, id);
    return out;
  }
  /**
   * PO11 (i): the occurrences an attempt on `x` found (`breach`, with their identities `ids`; null: one identified by
   * its attempt, A4, always new), less those already recorded (pending in the payload `P`, or reported by this run):
   * the ones left, with their identities; whether every one was recorded already; and the id each one recorded already
   * was recorded under, by its occurrence, index for index with `breach` (`prior`; undefined: a new one). The one rule
   * of every path that records or reports occurrences: a step, a unit, a tick
   */
  private sift(x: string, P: Payload, breach: string[], ids: (string | null)[]): { breach: string[]; occ: string[]; known: boolean; prior: (string | undefined)[] } {
    if (!breach.length) return { breach: [], occ: [], known: false, prior: [] };
    const had = new Map<string, string>([...Object.entries(P.known), ...P.breaches.flatMap((b) => (b.occ ?? []).map((o) => [o, b.id] as [string, string])), ...this.mem(x).occ]);
    const all = breach.map((_t, k) => ids[k] ?? `A4|${this.nonce}.${++this.attempts}`);
    const keep = all.map((o) => !had.has(o));
    const known = !keep.some(Boolean);
    const prior = all.map((o, k) => (keep[k] ? undefined : had.get(o)!));
    return { breach: breach.filter((_t, k) => keep[k]), occ: all.filter((_t, k) => keep[k]), known, prior };
  }
  private reportCommitted(x: string, b: PendingBreach, d?: Delivery): void {
    const m = this.mem(x);
    // (reported already by this run: by the payment of rule O, made in an entry the host took from a callback of the
    // step that committed it)
    const tell = this.opts.onBreach;
    if (b.notice !== undefined || b.violation) {
      if (!m.quarantined && !m.reported.has(b.id)) { m.reported.add(b.id); this.tellKept(x, b); }
      return;
    }
    // (nothing is given of a quarantined instance, Q12: the breach stays pending in the store's payload)
    if (!tell || m.quarantined || m.reported.has(b.id)) return;
    m.reported.add(b.id);
    // (an error of the runtime itself that kept the call from the host: the payment of rule O tells it)
    try {
      for (const o of b.occ ?? []) m.occ.set(o, b.id);
      tell.call(this.opts, x, b.breach, d, b.id);
    } catch (e) { if (ownError(e)) m.reported.delete(b.id); throw e; }
  }
  /** a notice, on standard error where the host takes none */
  private says(text: string): void { sayNotice(this.opts, text); }
  /** F9': a notice, or what a dead letter broke, kept with the commit it is about. With no hook for one of these nobody would ever take it: it is said, and not kept */
  private tellKept(x: string, b: PendingBreach): void {
    if (b.notice !== undefined) { this.says(`'${x}': ${b.notice}`); return; }
    if (!b.violation) return;
    const { v, d } = b.violation;
    const tell = this.opts.onViolation;
    if (tell) tell.call(this.opts, x, v, d, b.id);
    else this.says(brokenBy(x, v));
  }
  /** OL: the operator's stop records the store holds now, listed in a breach report */
  private operatorRecords(): { g: number; notice: Json }[] {
    const out: { g: number; notice: Json }[] = [];
    try {
      for (const g of this.store.stops().stopped) {
        const n = this.store.stopRecord(g);
        if (byOperator(n)) out.push({ g, notice: n! });
      }
    } catch (e) {
      out.push({ g: 0, notice: plain(`the stop records could not be listed: ${say(e)}`) });
    }
    return out;
  }
  private readOf(x: string): Snapshot { return this.ofStore(x, () => this.store.read(x)); }
  /** a read a commit may be computed from (STEP line 1, PUBLISH lines 1 and 7): the stop records are listed before it
   *  when the doc asks (R6), and the commit lifts on that listing only */
  private readFor(x: string): { D: Snapshot; r6: { outside: (q: Queue) => boolean; fenced: readonly number[]; stopped: ReadonlySet<number> } } {
    const m = this.mem(x);
    if (!m.listed || m.waits || this.unread) this.ofStore(x, () => this.listStops());
    m.listed = true;
    const r6 = { outside: (q: Queue) => (this.opts.outside ? this.opts.outside(q) : true), fenced: [...this.fenced], stopped: new Set(this.found) };
    const D = this.readOf(x);
    return { D, r6 };
  }

  /** CHECK (3.4, K0 to K6): a pass sets the expectation; a fenced check stops the run (R2); a breach quarantines x */
  private checkX(x: string, D: Snapshot, expect = true): void {
    this.sound(x);
    const m = this.mem(x);
    const its = check(D, { g: this.g, ...(expect && m.expect !== undefined ? { expect: m.expect } : {}), memory: { handed: m.handed, acked: m.acked, effects: m.effects } });
    // (and the logs that it has changed, with what its state says of them: log-proof.md 1.7)
    const wrong = its.verdict === "pass" && this.reader ? this.ofStore(x, () => this.reader!.check(x, D)) : [], result: CheckResult = wrong.length ? { verdict: "breach", failed: wrong, named: namedOf(D) } : its;
    this.opts.observe?.({ t: "check", x, result, D });
    if (result.verdict === "pass") {
      m.expect = result.c;
      m.doubt = false;
      this.toTell(m, this.payloadOf(D).lost);
      m.effects = [];
      m.handed = new Set();
      // a hold waits too (O2 (b), `holdsWait`): a stop record found later lifts it, as one lifts a tombstone
      m.waits = (D.state?.man.tomb ?? []).some((t) => t.gens.some((h) => !this.found.has(h))) || holdsWait(D, this.fenced, this.found);
      return;
    }
    if (result.verdict === "fenced") {
      this.stopRun(`fenced: the store's generation is ${result.F}`);
      this.logs?.run.lost();
      throw new RunStopped(`fenced at a check of '${x}' (K6)`);
    }
    m.quarantined = true;
    this.endAll(x);
    result.named.operator = this.operatorRecords();
    // (this run acts on x no more, and a record in breach may be readable all the same: what it says was lost is told now)
    try { this.toTell(m, this.payloadOf(D).lost); } catch { /* not readable */ }
    throw this.storeBreach(x, result);
  }

  /** Q12: a store breach, reported to the host; a report that throws does not hide the breach (its error is kept in
   *  the StoreBreach thrown, `hookError`), so that a restart goes on with the other instances */
  private storeBreach(x: string, result: Extract<CheckResult, { verdict: "breach" }>): StoreBreach {
    const sb = new StoreBreach(x, result);
    this.mem(x).breach = sb;
    this.ownBreaches.add(sb);
    this.frame?.own.add(sb);
    this.frame?.found.add(sb);
    try { this.opts.onStoreBreach?.(x, result); } catch (e) { sb.hookError = e; sb.hookFailed = true; }
    this.tellLost(x, this.mem(x));
    return sb;
  }

  /** Q12: an entry going on, on `x`, one of whose callbacks took an entry that found a store breach there ends here, with that
   *  breach: it is reported already, and x is neither checked, nor committed to, nor answered for any more */
  private sound(x: string): void {
    const sb = this.mem(x).breach;
    if (!sb) return;
    this.frame?.own.add(sb);
    throw sb;
  }

  /** rule H: runs `f`; a host error is kept in `errs` (the first, to throw) and for the entry (each one), this run's own lifecycle error passes */
  private guard(errs: HostErrors, f: () => void): void { try { f(); } catch (e) { this.keep(errs, e); } }
  private *guardSteps(errs: HostErrors, g: Gen<void>): Gen<void> { try { yield* g; } catch (e) { this.keep(errs, e); } }
  private keep(errs: HostErrors, e: unknown): void {
    // this run's own stop (its flag is set) and a store breach it found on the instance of the work cut it at once;
    // anything else, a peer's RunStopped or StoreBreach thrown through a transport included, is a host error
    if (this.cuts(e, errs.x)) throw e;
    errs.first ??= { e };
    this.frame?.kept.push(e);
  }
  /** this run's own lifecycle error, for work on `x`: its stop, or a store breach it found there; one of another instance,
   *  let through by a callback, is the host's */
  private cuts(e: unknown, x: string | undefined): boolean { return (this.stopped && isA(e, RunStopped)) || (isA(e, StoreBreach) && this.ownBreaches.has(e) && e.entity === x); }
  /** an error that cuts the entry going on, on `x`, whole: of the store, met by the entry itself (x is marked, rule O), or this
   *  run's own lifecycle error there. One of the clock ends its work, and the settlements that waited are made */
  private cutsEntry(e: unknown, x: string): boolean { return this.frame!.cut.has(e) || this.cuts(e, x); }
  /** rule H, at the end of the work: the first host error, if any, thrown; as a StepError with the breaches and the id
   *  of the commit on `x` that recorded them when that commit recorded any and no onBreach was told them, else unchanged */
  private rethrow(errs: HostErrors, done?: { x: string; id: string; breach: string[] }): void {
    if (!errs.first) return;
    const e = errs.first.e;
    if (done?.breach.length && !this.mem(done.x).reported.has(done.id)) {
      const se = new StepError(done.breach, e);
      se.id = done.id;
      se.ids = done.breach.map(() => done.id);
      throw se;
    }
    throw e;
  }

  /** item 9 (item9-proof.md 3.13): `marked`, the instances with ids on record by caller, of a run that does not name its callers: the
   *  start is refused, or the host is told */
  private unnamed(marked: string[], tell: boolean): void {
    if (!marked.length || this.opts.unnamedCallers === undefined) return;
    if (!this.opts.unnamedCallers) throw new CallersUnnamed(marked[0], marked.length);
    if (tell) giveNotice(this.opts, `${marked.length} ${marked.length === 1 ? "instance has" : "instances have"} ids on record by caller (the first is '${marked[0]}'), and this run does not name its callers: a retry of a request taken before is not run, and is answered 409 runtime.received_before, but to the VIZ peer that handed it`);
  }

  /** R2, R6: the run stops: its flag first, then its stop record with its notice (the effects of each instance since
   *  its last passing check, from memory) */
  private stopRun(reason: string): void {
    if (this.stopped) return;
    this.stopped = true;
    const effects: Record<string, string[]> = {};
    // (whatever cuts the first two, the store hears that the run has stopped: nothing else is taken from here on, and its host waits for the end)
    try {
      for (const [x, m] of this.mems) if (m.effects.length) effects[x] = [...m.effects];
      this.endAll();
    } finally { try { this.store.stop(this.g, { reason, nonce: this.nonce, effects }); } finally { this.closeTrace(); } }
    this.opts.observe?.({ t: "stop", g: this.g });
  }

  /** an effect: sent only if the stop flag is unset (R6, Fact S), and x not quarantined (Q12), tested in the same synchronous turn */
  private effect(x: string, kind: "ack" | "retry" | "handoff" | "refusal", keys: RecordKey[], send: () => void): void {
    if (this.stopped) throw new RunStopped("an effect after the stop is not sent");
    this.sound(x);
    send();
    this.opts.observe?.({ t: "effect", x, kind, keys });
  }

  private payloadOf(D: Snapshot): Payload {
    try { return payloadOf(D.state) ?? emptyPayload(); } catch (e) {
      // (a later version wrote it after its fence: this run is over, as at a check)
      if (!isA(e, StoredNeeds) || D.F <= this.g) throw e;
      this.stopRun(`fenced: the store's generation is ${D.F}`);
      throw new RunStopped("fenced by a later version (K6)");
    }
  }

  // -----------------------------------------------------------------------------------------------------------------
  // RESTART (3.6, R5)

  /** item 9 (3.13, 3.14): what is found on the store before this run's fence, by one look at every instance: a payload to refuse, or else the
   *  instances marked. A look that throws found nothing, and is made again, `LOOKS` in all: a look changes nothing, and a disk may fail once */
  private firstLook(): { refused: StoredNeeds | null; named: string[] } {
    for (let k = 0; k < LOOKS; k++) try {
      const at = this.store.look?.() ?? this.store, named: string[] = [];
      for (const x of at.list()) {
        const D = at.read(x), refused = refusalOf(x, D.state);
        if (refused) return { refused, named };
        if (marked(D)) named.push(x);
      }
      return { refused: null, named };
    } catch { /* another look, or the one after the fence */ }
    return { refused: null, named: [] };
  }

  private *startSteps(): Gen<void> {
    if (this.begun) throw new Error("the durable runtime is started once");
    // item 9 (3.13, 3.14): a start that is to be refused leaves the store, and the run that serves it, as they are. A store that is read only
    // once it is fenced (VIZ's engine) has a look of its own; one whose looks throw is looked at after the fence, as every store is
    const { refused, named } = this.firstLook();
    if (refused) throw refused;
    this.unnamed(named, false);
    if (this.store.fence(this.g) !== "ok") { this.stopRun("the store refused the fence: a later run holds it"); throw new RunStopped("fenced at the restart (R5)"); }
    this.sid = this.store.id();
    this.begun = true;
    // (before anything is checked: what an instance did to a log is a part of its check. No turn of the logs comes before this entry is over)
    if (this.logs) {
      const { per } = this.inner.sem.opts;
      this.reader = this.logs.run.serve({ ...this.logs.served, of: this.store.component, instance: (_port, key) => (per ? this.inner.ownerOf(key as string) : ONE), step: (x, port, key) => this.hands(x, port, key) });
    }
    yield "rho1";
    this.listStops();
    // a host callback that throws during the restart (a report of a store breach, of a breach, a schedule) cuts
    // neither the recovery of the other instances nor the publishers: its first error is thrown at the end, as a
    // step's is
    const errs: HostErrors = { first: null };
    const healthy: string[] = [];
    let hwm = -Infinity;
    // item9-proof.md 3.12: the key of each instance, as it is on record (the host is not asked), and the keys of two or more
    const pairs = new Map<string, string[]>(), byCaller: string[] = [];
    // (Q12: an instance whose last commit the store may have lost is quarantined, as one whose check fails)
    const torn = new Map((this.store.quarantined?.() ?? []).map((q) => [q.x, q.why]));
    for (const x of new Set([...this.store.list(), ...torn.keys()])) {
      const D = this.store.read(x), needs = refusalOf(x, D.state);
      // (3.14: one that a later version wrote since the look before the fence, or that no look could read)
      if (needs) { this.stopRun("the store has a payload that this version cannot read"); throw needs; }
      if (marked(D)) byCaller.push(x);
      const m = this.mem(x);
      m.listed = true;
      if (this.inner.sem.opts.per) try {
        if (!D.state && D.records.size) throw new Error("no state record");
        const k = this.payloadOf(D).inst?.state.ik as string | undefined, others = k === undefined ? [] : this.inner.ownKey(x, k);
        if (others.length) pairs.set(k!, [...others, x]);
      } catch { giveNotice(this.opts, `the record of the instance '${x}' cannot be read, nor its key: a second name of that key would not be refused`); }
      try {
        const why = torn.get(x);
        if (why !== undefined) { m.quarantined = true; throw this.storeBreach(x, { verdict: "breach", failed: [why], named: { ...namedOf(D), operator: this.operatorRecords() } }); }
        this.checkX(x, D, false);
      } catch (e) {
        // a breach quarantines x; the others go on
        if (isA(e, StoreBreach)) { if (e.hookFailed) this.keep(errs, e.hookError); continue; }
        throw e;
      }
      healthy.push(x);
      const now = this.payloadOf(D).inst?.state.now;
      if (typeof now === "number") hwm = Math.max(hwm, now);
      // the head unit of each queue may have been handed by the earlier run, and taken: its attempts' outcome is unknown
      // to this run (D-FT-1), whatever ended the earlier run and whatever lifts R4's hold since (the stop records,
      // O2 (b), say that it acts no more, not that it did not act). Noted before any host callback of the restart, which
      // may take a step that hands a unit
      for (const q of this.queuesOf(D)) for (const k of this.headUnit(D, q)!.keys) m.unknown.add(k);
    }
    // (3.13: one marked since the look before the fence)
    try { this.unnamed(byCaller, false); } catch (e) { this.stopRun("the run does not name its callers, and the store has ids on record by caller"); throw e; }
    yield "rho2";
    // Q7: model time resumes at the larger of the wall clock and the largest instant the store holds
    this.lastWall = Date.now();
    this.base = Math.max(this.lastWall, hwm);
    this.t0 = this.lastMono = performance.now();
    // every instance is checked, and the head units noted: from here an entry is taken (a host's, from a callback below).
    // An error of the store before this leaves the run with none (Lemma U rests on the notes)
    this.started = true;
    for (const [k, names] of pairs) giveNotice(this.opts, pairText(k, names));
    this.unnamed(byCaller, true);
    // a wall clock that went back since the store's last instant is a notice too (the runtime's own clock only: a host's is its own)
    if (!this.opts.clock && hwm > this.lastWall) giveNotice(this.opts, `the wall clock at the restart is ${hwm - this.lastWall} ms behind the largest instant the store holds; model time goes on from that instant with the monotonic clock`);
    // (a store that cannot read one instance here cuts no other's: its error is thrown at the end)
    const cut: HostErrors = { first: null };
    const kept = (e: unknown) => {
      // a store breach the payment or a publisher finds quarantines its instance, as one of the checks above, and the
      // others go on (Q12), as they do when an entry of the host's found it, from a callback here: what its report threw then is that
      // entry's. One that a callback lets through is an error of the host
      if (isA(e, StoreBreach) && this.frame!.own.has(e)) { if (e.hookFailed && this.frame!.found.has(e)) this.keep(errs, e.hookError); return; }
      this.keep(this.isOwedError(e) ? cut : errs, e);
    };
    for (const x of healthy) this.mem(x).owes = "all";
    for (const x of healthy) try { this.pay(x, kept); } catch (e) { kept(e); }
    // (a transport that throws cuts no other instance's publishers either)
    for (const x of healthy) try { yield* this.pumpAll(x, kept); } catch (e) { kept(e); }
    // (a host's error first: one of the store or of the clock is one instance's, which goes on owing, and a host may go on
    // with it; also one met before a store breach that cut its instance's work)
    if (!errs.first && !cut.first && this.frame!.kept.length) errs.first = { e: this.frame!.kept[0] };
    this.rethrow(errs);
    this.rethrow(cut);
  }

  /**
   * Rule O (3.9), PAY: what the committed state of `x` owes the host and an error may have kept from it. From one read, checked:
   * every timer and timeout of the payload armed with its generation (Q7: `due(x)`; one armed already is armed again,
   * and a firing of an earlier generation, or a second one, is stale and changes nothing), then every breach committed
   * and not reported by this run, with its id (F3; without onBreach they stay pending, for a run that has it, PO11). The
   * timers come first: a step the host takes from a report may start one again, and arms it with its new generation.
   * The units are the publishers', which read them from the store at each wake: x owes them still (`units`) until
   * `pumpAll` has run every one. The mark changes once the read has passed its check, before the host is called: an
   * error after it marks x again, and an entry the host makes from a callback does not pay again without end. An error of
   * the host goes to `kept`; one of the read or of its check is thrown.
   */
  private pay(x: string, kept: (e: unknown) => void): void {
    const m = this.mem(x);
    if (m.owes !== "all" || this.stopped || m.quarantined) return;
    const D = this.readOf(x);
    this.checkX(x, D);
    m.owes = "units";
    const was = m.paying;
    m.paying = true;
    try { this.give(x, m, this.payloadOf(D), kept); } finally { m.paying = was; }
  }
  /** lines 4 and 5 of PAY */
  private give(x: string, m: Mem, P: Payload, kept: (e: unknown) => void): void {
    // 3.7: an instance stored under other rules of a named zone: no firing could be taken, so none is armed; said once a run
    const other = this.inner.otherRules(x, P.inst);
    if (other && !m.told) { m.told = true; giveNotice(this.opts, `${other.code}: ${other.message}`); }
    this.arm(x, m, (other ? [] : P.inst?.due ?? []).map(([, t]) => ({ t, un: false })), kept);
    for (const b of P.breaches) {
      if (this.stopped || m.quarantined) return;
      try { this.reportCommitted(x, b); } catch (e) { kept(e); }
    }
    this.tellLost(x, m);
  }
  /** gives the host the timers `list` of the committed state of `x`, to arm or (`un`) to disarm, in order. A step the host
   *  took from one of these calls (a late timer fired at once, say) has armed what it started: of the others, only those
   *  still due at the same generation are armed then, and only a timer no longer due at all is disarmed (a host whose timers
   *  go by name would lose the new one) */
  private arm(x: string, m: Mem, list: Capture["sched"], kept: (e: unknown) => void): void {
    const name = (t: Scheduled) => canonical({ ...t, generation: 0, at: 0 } as unknown as Json);
    const at = m.expect;
    for (const [i, s] of list.entries()) {
      // (also a stop the host calls from one of them: the committed state holds what is left, and the next run gives it)
      if (this.stopped || m.quarantined) return;
      if (m.expect !== at) {
        const now = this.readOf(x);
        this.checkX(x, now);
        const due = (this.payloadOf(now).inst?.due ?? []).map(([, t]) => t), still = new Set(due.map((t) => canonical(t as unknown as Json))), names = new Set(due.map(name));
        this.arm(x, m, list.slice(i).filter((o) => (o.un ? !names.has(name(o.t)) : still.has(canonical(o.t as unknown as Json)))), kept);
        return;
      }
      // (one that waited for a settlement, 9.4 of f9-redelivery-proof.md, waits until the host has it)
      try { if (s.un) this.opts.unschedule?.(s.t); else this.inner.hand(s.t, !!s.waited, () => { this.opts.schedule?.(s.t); }); } catch (e) { kept(e); }
    }
  }
  /** rule O, the pause: a firing (no input) whose step is refused leaves what `x` owes to the wake the host was asked for
   *  (`onOwed`), and the mark with it. Its timer is still due: a payment here would arm it, to go off at once and be
   *  refused again, without end while an error goes on marking x (a `copies` that throws at every hand-off, say) */
  private later(x: string, inp: Inp | null): boolean { return !inp && this.mem(x).owes === "all"; }
  /** the end of an entry that hands nothing of its own: what `x` owes, if anything, else the settlements that waited. One
   *  the clock cut pays nothing (`failed`; as `later`): x is marked, and the next entry pays */
  private *restSteps(x: string, failed = false): Gen<void> { yield* this.owing(x) && !failed ? this.pumpAll(x) : this.drainWaiting(x); }

  // -----------------------------------------------------------------------------------------------------------------
  // STEP (3.3)

  /** Item 9 (PO14): the sender of `event`, a function of the request and the program: nothing of the instance is read. The breach of
   *  one that is no value of the type (A7) is not of the instance either: it is told to the host at once, with no id, and
   *  no commit records it */
  private *authorizeSteps(x: string, port: string, event: string, sender: Value | undefined): Gen<void> {
    // (the 0.1 runtime tells a breach through the capture of the entry on x: here one of its own, beside that of a step
    // that a callback is called from)
    const going = this.cap.get(x), own = this.capture(x);
    try { this.inner.authorize(x, port, event, sender); } catch (e) {
      if (own.breach.length) this.guard({ first: null, x }, () => this.opts.onBreach?.(x, own.breach));
      throw e;
    } finally { if (going) this.cap.set(x, going); else this.cap.delete(x); }
  }
  private *readSteps(x: string, port: string, read: string, args: unknown[], sender: Value | undefined): Gen<{ value: Value; version: number }> {
    this.inner.readArguments(port, read, args);
    yield* this.authorizeSteps(x, port, read, sender);
    return this.look(x, (D) => {
      const inst = this.payloadOf(D).inst;
      if (!inst) this.sureKeys(x);
      this.inner.importInstance(x, inst);
      return { value: this.inner.read(x, port, read, args, sender === undefined ? {} : { sender }), version: D.state?.v ?? 0 };
    });
  }
  private *placesSteps(x: string, port: string): Gen<Places> {
    return this.look(x, (D) => {
      const inst = this.payloadOf(D).inst;
      if (!inst) this.sureKeys(x);
      return this.inner.placesIn(x, inst, port);
    });
  }
  private *ownSteps(x: string, port: string): Gen<Value> {
    const i = this.inner.sem.ports.findIndex((p) => p.name === port);
    if (this.inner.sem.kind[i] !== "inst") return null;
    return this.look(x, (D) => this.payloadOf(D).inst?.state.ik ?? this.inner.ownConversation(x, port));
  }
  /** Item 9: `f` of one read of the store, checked, in the window of `x`: it writes nothing and leaves nothing */
  private look<T>(x: string, f: (D: Snapshot) => T): T {
    const known = this.mems.has(x);
    this.alive(x);
    const release = this.enter(x);
    let none = true;
    try {
      // (an error of the store here is the read's alone: x is owed nothing for it, rule O)
      const D = asked(() => this.store.read(x));
      none = false; // (a breach that the check finds is kept)
      this.checkX(x, D);
      none = D.state === null;
      return f(D);
    } finally {
      release();
      // (Lemma W: a name that nobody has sent to leaves nothing in this run's memory, nor one that the store could not read)
      if (none && !known) this.mems.delete(x);
    }
  }

  private *receiveSteps(x: string, port: string, msg: string, values: unknown[], o: ReceiveOptions): Gen<Delivery> {
    yield* this.admitSteps(x, port, [{ msg, values }], o.sender, o.key);
    const ids = o.id !== undefined ? [o.id] : [];
    return yield* this.stepSteps(x, { port, sends: [sentOf(o)], what: [{ msg, values }], conv: this.convOf(port, o.key), ...(o.key !== undefined ? { key: o.key } : {}), ids, ...senderOf(o), ...askedOf(o), retry: o.retry === true }, () => [this.inner.receive(x, port, msg, values, readBy(readerOf(o), { ...(o.id !== undefined ? { id: o.id } : {}), ...(o.key !== undefined ? { key: o.key } : {}), ...(o.sender !== undefined ? { sender: o.sender } : {}), ...sentOf(o) }))],
      (a, entryIds) => asDelivery(a, o.id, entryIds), ackOf(o), false);
  }
  private *reportSteps(x: string, port: string, msg: string, values: unknown[], o: ReportOptions): Gen<Delivery> {
    yield* this.admitSteps(x, port, [{ msg, values }], o.sender, o.key);
    // (its id is the delivery's, whose answer the index has: it is no input that a retry names)
    const { ack: _ack, ...of } = o;
    return yield* this.stepSteps(x, { port, conv: this.convOf(port, o.key), ...(o.key !== undefined ? { key: o.key } : {}), ids: [], retry: false, report: true }, (P) => [this.inner.deadLetter(x, port, msg, values, of, entriesOf(P.index, port).some((e) => e.ids.includes(o.id) && canonical(e.conv) === canonical(this.convOf(port, o.key))))],
      (a) => asDelivery(a, undefined, null), ackOf(o), false);
  }
  /** Item 9: the messages of an entry on a port with `from`, and their sender, checked before the store is read (check 6), in
   *  the order of `Runtime.receive`; a sender given on another port is refused too */
  private *admitSteps(x: string, port: string, msgs: { msg: string; values: unknown[] }[], sender: Value | undefined, key: Value | undefined): Gen<void> {
    this.fits(x, port, msgs, key);
    if (sender === undefined && !this.inner.sem.ports.find((p) => p.name === port)?.from) return;
    for (const m of msgs) this.inner.message(port, m.msg, m.values);
    for (const m of msgs) yield* this.authorizeSteps(x, port, m.msg, sender);
  }
  private *unitSteps(x: string, port: string, msgs: ({ msg: string; values: unknown[]; id: string } & Sent)[], o: UnitOptions): Gen<UnitAnswer> {
    // (read once, by their places: the list's own iterator may give others)
    msgs = Array.from({ length: msgs.length }, (_, k) => ({ msg: msgs[k].msg, values: msgs[k].values, id: msgs[k].id, ...sentOf(msgs[k]) }));
    yield* this.admitSteps(x, port, msgs, o.sender, o.key);
    const ids = msgs.map((m) => m.id);
    // L0-F16 (3.7): each member is taken, rejected or refused beyond `max` as a message that comes alone, and the next one
    // follows it, in one commit. Only a deferral, a violation or a throw stops the unit, of one message too: nothing of it is
    // committed. What a deferral counts is what was there before the unit (`unit`)
    const had: boolean[] = [], ds: Delivery[] = [];
    return yield* this.stepSteps(x, { port, conv: this.convOf(port, o.key), ...(o.key !== undefined ? { key: o.key } : {}), ids, msgs, had, done: ds, sends: msgs.map(sentOf), what: msgs.map((m) => ({ msg: m.msg, values: m.values })), ...senderOf(o), ...askedOf(o), retry: true },
      () => {
        for (const m of msgs) {
          // Q10 within the unit: the check before any step reads the instance before the unit; an earlier member may
          // have dropped this one's record since (an id repeated in the unit): not run, the unit refused whole
          if (this.inner.recordDroppedNow(x, port, m.id, o.key) && !this.inner.byLedgerNow(x, port, { id: m.id, ...(o.key !== undefined ? { key: o.key } : {}), ...sentOf(m), what: { msg: m.msg, values: m.values } })) throw new RecordGone(m.id);
          had.push(this.inner.takenNow(x, port, m.id));
          const d = this.inner.receive(x, port, m.msg, m.values, readBy(readerOf(o), { id: m.id, ...(o.key !== undefined ? { key: o.key } : {}), ...(o.sender !== undefined ? { sender: o.sender } : {}), ...sentOf(m), unit: true as const }));
          ds.push(d);
          if (refused(d)) break;
        }
        return ds;
      }, (a, entryIds) => asUnit(a, ids, entryIds), ackOf(o), true);
  }
  private *fireSteps(x: string, timer: string, generation: number, key?: Value, who?: string): Gen<Delivery> {
    this.frame!.due = true;
    return yield* this.stepSteps(x, null, () => { this.cap.get(x)!.who = who; return [this.inner.fire(x, timer, generation, key)]; }, (a, e) => asDelivery(a, undefined, e), undefined, false);
  }
  private *timeoutSteps(x: string, port: string, msg: string, generation: number, key?: Value, who?: string): Gen<Delivery> {
    this.frame!.due = true;
    return yield* this.stepSteps(x, null, () => { Object.assign(this.cap.get(x)!, { of: "timeout", who } satisfies Partial<Capture>); return [this.inner.timeout(x, port, msg, generation, key)]; }, (a, e) => asDelivery(a, undefined, e), undefined, false);
  }

  /** the conversation of an input on `port`: its key on a keyed port, none on the others */
  private convOf(port: string, key: string | undefined): Json {
    const i = this.inner.sem.ports.findIndex((p) => p.name === port);
    return i >= 0 && this.inner.sem.kind[i] === "keyed" && key !== undefined ? key : null;
  }

  /**
   * One STEP on `x`: the input (`inp`, none for a timer or a timeout), the 0.1 step(s) to run on the payload (`run`: one
   * delivery, or the deliveries of a unit receipt of one message or several, `unit`), the answer in the entry's shape
   * (`shape`, from the step's answer, or from a recorded one with the ids of its index entry), and the acknowledgement
   * (`ack`, for an input). An acknowledgement that throws does not cut the work that follows a commit (the check after it, the timers,
   * the reports, the publishers): its error is thrown at the end.
   */
  private *stepSteps<T extends Delivery | UnitAnswer>(x: string, inp: Inp | null, run: (P: Payload) => Delivery[],
    shape: (a: Delivery | UnitAnswer, entryIds: string[] | null) => T, ack: ((a: T, replayed?: boolean) => void) | undefined, unit: boolean): Gen<T> {
    this.alive(x);
    const m = this.mem(x);
    const [release, cap, waited] = this.entered(x);
    let answer!: Delivery | UnitAnswer;
    let shaped!: T;
    let committed: Committed | null = null;
    let thrown: unknown = undefined;
    /** a unit refused whole whose occurrences an earlier attempt recorded already: not reported again (PO11 (i)); the id
     *  each occurrence recorded before was recorded under, by its occurrence, index for index with the breaches the
     *  0.1 runtime reported (`sift`'s `prior`; undefined: a new one) */
    let known = false;
    let prior: (string | undefined)[] = [];
    let fromIndex = false;
    /** 3.7: a new id deferred on a port with retention by age (nothing committed, no id recorded); and an input whose commit found no room in a log, or on the disk */
    let deferred = false, room = false;
    /** the request refused by throwing before any step, though x was read and checked: a request of a stale run (R3), a
     *  unit over the capacity of a port with retention by age (3.7); thrown once the window is released */
    let refusal: { e: unknown } | null = null;
    /** whether x was read and checked; whether the clock failed in the window; whether the store had anything of x */
    let checked = false, failed = false, known0 = true;
    /** a finding about the request before any step (PO11 (ii)): reported, and the request is not run */
    let found: { b: PendingBreach; report: boolean } | null = null;
    const errs: HostErrors = { first: null, x };
    /** the acknowledgement, whose error is kept for the end (rule H); `replayed`: an answer from the response index */
    const tell = (a: T, replayed = false) => () => { this.guard(errs, () => ack!(json(a), replayed)); };
    try {
      // lines 1 and 2: read, and check before acting
      let { D, r6 } = this.readFor(x);
      this.checkX(x, D);
      checked = true;
      known0 = D.state !== null;
      yield "chi0";
      let P = this.payloadOf(D);
      // R3: a message of a store at a generation below the one this instance has taken of it is refused before
      // anything else (a retry included: a stale run's request is not answered from the index either); nothing changes
      if (inp && inp.from !== undefined && inp.generation !== undefined) {
        const had = own(P.fence, inp.from);
        if (had !== undefined && inp.generation < had) throw new StaleGeneration(x, inp.from, inp.generation, had);
      }
      // retention by age (3.2): the reading of each aged port, once in the window (the admission's, the step's and the
      // commit's)
      const ag = inp ? this.agedPorts.get(inp.port) : undefined;
      if (this.agedPorts.size) this.agedAt(x, P);
      // item 9 (item9-proof.md 3.11, 8): an id on record for another request, on whatever port, in whatever conversation and beside whatever other
      // ids of a unit, is refused before anything is looked for that would answer, discard or report it (`used`; not one that the ledger of a
      // broker's port has: the message is taken as a new one, with a breach of the broker)
      // a retry of an acknowledged input (3.7): answered from the commit record the response index names. A unit is
      // always one (its sending publisher hands it again until it is answered); so is every input with ids on a port
      // with retention by age (the index is read before anything of the admission, 3.7, L9a)
      // (F9', 9.8: not a redelivery of a broker, nor a message that was over and is sent again: that is another input with the same id)
      const sent = (id: string, k: number) => ({ id, ...(inp!.key !== undefined ? { key: inp!.key } : {}), ...inp!.sends?.[k], ...(inp!.what ? { what: inp!.what[k] } : {}) });
      const again = !!inp && this.redelivers(inp) && inp.ids.some((id, k) => this.inner.sentAgain(P.inst, inp.port, sent(id, k)) || (!inp.content && this.inner.knows(P.inst, inp.port, sent(id, k), true)));
      // (one that the ledger knows by what it is, though another message has its id: the record of its own answers it)
      const itself = !again && !!inp?.content && this.redelivers(inp) && inp.ids.every((id, k) => this.inner.knows(P.inst, inp.port, sent(id, k)));
      // (Q10: a message of a broker that the ledger answers with no step, or has as another one than the id's, asks no record that has gone: 9.6 of f9-redelivery-proof.md)
      const ledger = (id: string, k: number) => (this.redelivers(inp!) ? this.inner.byLedger(P.inst, inp!.port, sent(id, k)) : undefined);
      if (!again && !itself) { if (inp?.content) this.used(x, D, P, inp); }
      if (inp && (inp.retry || ag) && inp.ids.length && !again) {
        const mine = entriesOf(P.index, inp.port).filter((e) => canonical(e.conv) === canonical(inp.conv) && !this.stood(D, e, inp));
        // the last commit that took them: a copy of a message (the same id) committed after it answers for it
        const last = (ids: string[]) => [...mine].reverse().find((e) => ids.every((id, k) => e.ids.includes(id) && (!itself || this.isOf(D, e, id, inp.content![k]))));
        const { hit, ids: entryIds } = this.asked(x, D, inp, last(inp.ids), mine);
        // or, its commit gone from the index, from what the monitors keep of messages turned away (L0-F22)
        const away = hit ? null : this.turnedBefore(P, inp);
        if (hit || away) {
          this.takes++; // the take point: the input was committed before (`takesBegun`)
          if (hit) {
            const rec = D.records.get(hit.key);
            if (rec?.kind !== "commit") throw new Error(plain(`internal error: the response index names ${hit.key}, which the read lacks`));
            answer = responseOf(rec)!;
          } else answer = { outcome: "taken", deliveries: away! };
          shaped = shape(answer, hit ? entryIds! : inp.ids);
          fromIndex = true;
          // R3 sets fence[S] in the commit that answers a message: a retry of one on record, of a higher generation of its
          // store than the fence holds, raises it, by an observation commit (no state, no index entry changes) committed
          // and checked before the answer, so that a later request of the lower generation is refused. A rejection's too:
          // its sender settles it by this answer, and lifts its hold (R4; G5 (a) of durable-op6.md; L0-F22)
          if (inp.from !== undefined && inp.generation !== undefined) {
            const had = own(P.fence, inp.from);
            if (had === undefined || inp.generation > had)
              yield* this.commitSteps(x, D, r6, P, P.inst, { step: "observation", breach: [], took: { store: inp.from, generation: inp.generation } });
          }
          if (ack) {
            // (what the monitors answer acknowledges no record: none has what became of the message any more)
            const keys = hit ? [hit.key] : [];
            this.effect(x, "retry", keys, tell(shaped, true));
            for (const k of keys) { m.acked.add(k); m.effects.push(k); }
            this.checkX(x, this.readOf(x)); // the check after every effect (5.4)
          }
        }
        // a unit whose ids are partly in the index is not one a sending publisher makes: a breach, not run
        else if (unit && mine.some((e) => inp.ids.some((id) => e.ids.includes(id))))
          found = yield* this.findingSteps(x, D, r6, P, inp, "partial", `a unit on '${inp.port}' whose messages were partly taken before (${inp.ids.join(", ")}): not one a sending publisher makes; not run`);
        // Q10 on a port with retention by age (3.7): a request any of whose ids is recorded (seen, or in an entry of
        // another conversation) with no entry of its own: not run, reported, whatever `evicted` holds. What one commit
        // added leaves together (3.2), so this never arises from the port's own commits: it is L9a's monitor (it also
        // covers the ids a run without the option dropped by count)
        else if (ag && inp.ids.some((id, k) => this.seenOn(P, inp, k) || entriesOf(P.index, inp.port).some((e) => e.ids.includes(id))))
          found = yield* this.findingSteps(x, D, r6, P, inp, "horizon", `a request of '${inp.ids.join(", ")}' on '${inp.port}', recorded (seen, or taken in another conversation) with no entry of its conversation in the response index: not run (Q10; on a port with retention by age, L9a's monitor)`);
        // Q10: an id the instance has seen whose commit left the horizon (a single message, or any of a unit's): not
        // run, reported. The index has left one when it has dropped an entry, under this run's horizon or an earlier
        // run's (the payload counts them), or (a payload from before that count) when it is full. The ids seen are
        // the 0.1 instance's on a port where 0.1 keeps them, and the monitors' on a provides port without `dedup`
        // (not one whose `Ack` the broker took: it needs that answer again, and no step is made for it, but on a port with a `dup` and no `dedup`)
        else if (!ag && inp.ids.some((id, k) => this.seenOn(P, inp, k) && !(this.noCopyRuns(inp.port) && ledger(id, k) === "acknowledged")) && (evictedOf(P.evicted, inp.port) > 0 || entriesOf(P.index, inp.port).length >= this.R))
          found = yield* this.findingSteps(x, D, r6, P, inp, "horizon", inp.callers
            // (item9-proof.md 3.11: an id seen has no mark of who gave it, and its text may be from a time without senders)
            ? `a request of '${inp.ids.join(", ")}' on '${inp.port}', an id recorded by its sender, or before the senders were told apart, whose commit left the response horizon (${this.R}): not run (Q10)`
            : `a retry of '${inp.ids.join(", ")}' on '${inp.port}', whose commit left the response horizon (${this.R}): not run (Q10)`);
      }
      // item 9 (item9-proof.md 3.11): an id on record from a time without senders, or, when there are none now, under one, in any
      // conversation, does not run. A unit of a VIZ sender may have been taken by a commit that left the index: Q10's finding, not a refusal
      if (inp?.before && !fromIndex && !found) {
        const was = new Set([...this.idsOn(P, inp.port)].flatMap((id) => inp.before!(id)?.k ?? []));
        if (was.size && inp.from === undefined) throw new ReceivedBefore(x, inp.port, inp.ids[Math.min(...was)]);
        if (was.size) found = yield* this.findingSteps(x, D, r6, P, inp, "horizon", `a unit on '${inp.port}' with ids received when its senders were told apart otherwise than now (${inp.ids.filter((_, k) => was.has(k)).join(", ")}), and no answer on record for it: not run (Q10)`);
      }
      // retention by age (3.2): from here a step may run or a commit store an expiry instant (the stamping observation
      // commit, a deferral's reading, the step's commit): a reading whose ξ is not a safe integer is refused here, before
      // any of them; a retry answered from the index above needs none (a finding there is refused at its commit)
      if (this.agedPorts.size && !fromIndex && !found) this.agedSafe(x, P);
      // 3.7: a request none of whose ids is recorded, on a port with retention by age: deferred at a reading at most
      // B + E, or when a store has no room for a unit that fits the capacity (nothing committed, no id recorded: its
      // retry is the request, not a copy); else refused when the unit has more ids than the capacity; else the step
      if (inp && ag && !fromIndex && !found && inp.ids.length) {
        // what a run without the option left on the port (an entry with no stored ξ, ids seen with no entry) is stamped
        // first, at this reading, by an observation commit (3.2): its ξ is then fixed, so a deferral, which commits
        // nothing, never counts it from a reading that moves with each retry
        if (this.unstamped(P, inp.port)) {
          yield* this.commitSteps(x, D, r6, P, P.inst, { step: "observation", breach: [] });
          ({ D, r6 } = this.readFor(x));
          this.checkX(x, D);
          P = this.payloadOf(D);
          this.ageCtx.get(x)!.P = P;
        }
        const adm = this.admission(x, P, inp.port, inp.ids.length);
        if (adm === "over") {
          const over = new OverCapacity(x, inp.port, inp.ids.length, ag.C);
          giveNotice(this.opts, over.message);
          throw over;
        } else if (adm) {
          const d: Delivery = { outcome: "deferred", reason: "retention", retryIn: adm.wait, events: [], sent: [] };
          answer = unit ? { outcome: "refused", deliveries: [d], turned: d } : d;
          shaped = shape(answer, null);
          deferred = true;
          if (ack) this.effect(x, "refusal", [], tell(shaped));
        }
      }
      // Q10: a copy on a `dedup` port whose record left the retention (its id still seen): the model would replay it
      // from the record, the 0.1 step would run its handler; not run, reported
      if (inp && !fromIndex && !found && !deferred) {
        const pi = this.inner.sem.ports.findIndex((q) => q.name === inp.port), kind = this.inner.sem.kind[pi];
        // the conversation's key as the 0.1 instance gives it (`receiveIn`): the key given on a keyed port, the instance's
        // on an `inst` port, and null on any other (an exchange port's conversation has no key there, whatever the host gives)
        const k: Value | null = kind === "keyed" ? (inp.key ?? null) : kind === "inst" ? (P.inst?.state.ik ?? null) : null;
        const gone = pi >= 0 && this.inner.sem.ports[pi].dedup ? inp.ids.filter((id, n) => recordDropped(P.inst, pi, k, id) && !ledger(id, n)) : [];
        if (gone.length) found = yield* this.findingSteps(x, D, r6, P, inp, "record", `a copy of '${gone.join(", ")}' on '${inp.port}', whose dedup record left the retention (${this.opts.recordHorizon ?? 64} records): not run (Q10)`);
        // Q10 (L4 of durable-proof.md 4.5): on a keyed `dedup` port, a copy of an id taken in another conversation (its
        // record there, kept or dropped) that finds no record in its own: the model replays a copy only in its
        // original's conversation, the 0.1 step would run its handler as a new record; not run, reported. (Of a broker it is no copy: an id that comes with another key is
        // another message, which runs, and the step tells the broker's breach: 9.6)
        const astray = !found && pi >= 0 && kind === "keyed" && this.inner.sem.ports[pi].dedup && !this.redelivers(inp) ? inp.ids.filter((id) => recordElsewhere(P.inst, pi, k, id)) : [];
        if (astray.length) found = yield* this.findingSteps(x, D, r6, P, inp, "record", `a copy of '${astray.join(", ")}' on '${inp.port}' in another conversation than its original, which has no dedup record there: not run (Q10)`);
      }
      if (!fromIndex && !found && !deferred) ({ answer, shaped, committed, thrown, known, prior } = yield* this.runSteps(x, D, r6, P, inp, run, shape, unit, cap, ack ? tell : undefined));
      // Q10 within a unit: a member whose record an earlier member dropped stopped the unit before it ran; the unit is
      // refused whole (what its earlier members' monitors found is committed as for any unit refused whole), and the
      // finding is committed (on a read after that commit) and reported, as the one before any step is
      if (isA(thrown, RecordGone)) {
        const r = committed ? this.readFor(x) : { D, r6 };
        if (committed) this.checkX(x, r.D);
        found = yield* this.findingSteps(x, r.D, r.r6, this.payloadOf(r.D), inp!, "record", `a copy of '${thrown.id}' on '${inp!.port}', whose dedup record left the retention (${this.opts.recordHorizon ?? 64} records) within its unit (an earlier member dropped it): not run (Q10)`);
      }
    } catch (e) {
      // (an error of the store, and this run's own stop or store breach, cut the entry: x is marked, or
      // nothing more is done on it; one of another instance, let through by a callback of the host, is the host's)
      if (!checked || this.cutsEntry(e, x)) throw e;
      if (inp && isA(e, NoRoom)) room = true;
      else {
        this.frame?.kept.push(e);
        refusal = { e };
      }
    } finally {
      // (no step is kept, or an error here keeps the host from being asked: a timer that waited for a settlement waits still)
      let ended = false;
      try { failed = release(); ended = true; } finally { if (!ended || !committed || thrown !== undefined || refused(answer)) this.inner.toWaiting(x, waited); }
    }
    if (room) {
      // (the sender keeps its message: nothing of it is on record, so it is no copy when it comes again)
      const d: Delivery = { outcome: "deferred", reason: "room", events: [], sent: [] };
      answer = unit ? { outcome: "refused", deliveries: [d], turned: d } : d;
      shaped = shape(answer, null);
      deferred = true;
      if (ack) this.effect(x, "refusal", [], tell(shaped));
    }
    if (refusal) {
      // no step, nothing committed: what x owes, or the settlements that waited for the window (one a notice answered,
      // say), now (rule H: a host error of theirs goes with the refusal), then the refusal
      yield* this.guardSteps(errs, this.restSteps(x, failed || this.later(x, inp)));
      throw (refusal as { e: unknown }).e;
    }
    if (found) {
      // no step: the settlements that waited for the window are run now (rule H), then the finding's report, then its
      // refusal: a StepError with the finding and its id (rule H: an onBreach that threw
      // goes with it, as its hookError)
      const f = found;
      const se = new StepError(f.b.breach, new Error(f.b.breach[0]));
      this.findings.set(se, x);
      se.id = f.b.id;
      se.ids = f.b.breach.map(() => f.b.id);
      // (rule H: noted, for the entry to give it with an error that cuts it from here)
      this.frame?.kept.push(se);
      yield* this.guardSteps(errs, this.restSteps(x));
      // (a unit stopped by a finding within it: what its earlier members' monitors found, committed before the finding)
      const done = committed as Committed | null;
      if (done?.breach.length) this.guard(errs, () => this.reportCommitted(x, { id: done.id, breach: done.breach, ...(done.occ ? { occ: done.occ } : {}) }, done.d));
      if (f.report) this.guard(errs, () => this.reportCommitted(x, f.b));
      throw se;
    }
    if (fromIndex || deferred) {
      // no commit for the retry, or the deferral; the settlements that waited for the window are run now
      yield* this.guardSteps(errs, this.restSteps(x));
      this.rethrow(errs);
      return shaped;
    }
    const done = committed as Committed | null;
    // the work after the commit, under rule H (see `HostErrors`): line 12, the timers of the committed state (none for
    // a refused step: its state is the one before)
    if (done && thrown === undefined && !refused(answer)) {
      this.guard(errs, () => { this.arm(x, m, cap.sched, (e) => { this.keep(errs, e); }); });
      yield "chi6";
    }
    // (3.5: the messages that this step settled, each try of which was turned away)
    if (done) this.tellLost(x, m);
    // (F9': the properties that a dead letter of this commit broke)
    for (const b of done?.broke ?? []) this.guard(errs, () => this.reportCommitted(x, b));
    // line 13: the reports (PO11, F3); a unit refused whole whose occurrences were all recorded already (by an earlier
    // attempt of it) reports nothing again
    if (done?.breach.length) {
      this.guard(errs, () => this.reportCommitted(x, { id: done.id, breach: done.breach, ...(done.occ ? { occ: done.occ } : {}) }, done.d));
      yield "chi7";
    } else if (cap.breach.length && !known) {
      this.guard(errs, () => this.opts.onBreach?.(x, cap.breach, thrown === undefined && !("deliveries" in answer) ? answer : undefined));
    }
    // (a step the 0.1 runtime refused by throwing hands nothing of its own: its state is the one before; its error is its
    // answer; what an earlier error kept from the host is given all the same, rule O)
    if (thrown !== undefined) {
      yield* this.guardSteps(errs, this.restSteps(x, failed || this.later(x, inp)));
      // PO11: a StepError whose breaches are all recorded carries the id of their record: the refused step's own
      // observation commit's (the one its report has, and a later run reports them with) when that commit recorded any
      // of them, also when the others were recorded before (a retry of a unit refused whole that finds an occurrence
      // recorded by an earlier attempt and a new one); else, every one recorded before (a retry that records none),
      // the id its first one was recorded under (the one id they share, when they do). One some breach of which was
      // not committed has none. `ids`, the exact one: the id each breach was recorded under, index for index (every one
      // is: a refused step commits its new breaches before this, and the others were recorded before it). Each breach
      // is matched by its occurrence, never by its text (two occurrences may share it): the StepError's list is the
      // very one the 0.1 runtime reported (`cap.at` finds where it begins in the capture), each entry beside its identity, whose
      // record `sift` found (`prior`), or this commit's when it is new
      const its = isA(thrown, StepError) ? breachOf(thrown) : undefined;
      if (its?.length) {
        const at = cap.at.get(its);
        const ids = (textsOf(its) ?? []).map((_s, k) => (at === undefined ? undefined : prior[at + k] ?? (done?.breach.length ? done.id : undefined)));
        const had = heldBy(thrown, "ids") as (string | undefined)[] | undefined;
        // (one of the host's own, that an external threw, may be frozen: it keeps what it has)
        holds(thrown, "ids", ids.map((i, k) => had?.[k] ?? i));
        if (heldBy(thrown, "id") === undefined && ids.every((i) => i !== undefined)) holds(thrown, "id", done && ids.includes(done.id) ? done.id : ids[0]);
      }
      // rule H: a host error of its report (an onBreach that threw) or of the payment goes with it, as the 0.1 runtime
      // keeps it (`hookFailed`, `hookError`); the step's own error stays the one thrown
      throw this.unkept(x, known0, thrown);
    }
    // line 14: the publishers of every queue (none at a firing refused on an instance owed, as above)
    yield* this.guardSteps(errs, refused(answer) && this.later(x, inp) ? this.drainWaiting(x) : this.pumpAll(x, undefined, done !== null && taken(answer)));
    // (an entry with no `ack` returns its delivery alone: one that throws an error of the host in its place leaves it here)
    unreturned.set(this, shaped);
    this.rethrow(errs, done ? { x, id: done.id, breach: done.breach } : undefined);
    unreturned.delete(this);
    // the answer's commit, for `commitOf` (in-process only: no answer written to the wire carries it)
    if (done && typeof shaped === "object" && shaped !== null) this.commitIds.set(shaped, done.id);
    return shaped;
  }

  /** Lines 3 to 11 of STEP: the 0.1 step on the payload, the commit (or an observation commit for a refused step), the
   *  acknowledgement and the checks */
  private *runSteps<T extends Delivery | UnitAnswer>(x: string, D: Snapshot, r6: { outside: (q: Queue) => boolean; fenced: readonly number[]; stopped: ReadonlySet<number> }, P: Payload,
    inp: Inp | null, run: (P: Payload) => Delivery[], shape: (a: Delivery | UnitAnswer, entryIds: string[] | null) => T, unit: boolean, cap: Capture,
    tell: ((a: T) => () => void) | undefined): Gen<{ answer: Delivery | UnitAnswer; shaped: T; committed: Committed | null; thrown: unknown; known: boolean; prior: (string | undefined)[] }> {
    const m = this.mem(x);
    let answer: Delivery | UnitAnswer;
    let shaped!: T;
    let committed: Committed | null = null;
    let thrown: unknown = undefined, raw: unknown;
    let known = false;
    /** the key of the refusal's entry, which the refusal's answer carries */
    let refusalKey: RecordKey | undefined;
    // lines 3 and 4: the payload, and the 0.1 step on it
    this.mem(x).none = !P.inst;
    if (!P.inst) this.sureKeys(x);
    this.importFrom(x, D, P);
    let ds: Delivery[] = [];
    if (inp) cap.copy = () => this.refusedCopy(D, P, inp);
    try { ds = run(P); } catch (u) {
      // (`thrown` says by its value that the step threw: an undefined that a function of the host threw is given as an error)
      const e = u === undefined ? new Error("the step threw undefined") : u;
      thrown = e;
      raw = u;
      this.wentBack(x, e);
      // (rule H: noted, for the entry to give it with an error that cuts it from here; `RecordGone` is internal)
      if (!isA(e, RecordGone)) this.frame?.kept.push(e);
    }
    const last = ds[ds.length - 1];
    // a stale firing of a timer or timeout changes nothing: it commits nothing, as a refusal; a unit stops at the member
    // that is deferred, or whose step is refused, and is then refused whole
    // (F9': nor does a message of a broker that made no step, or a report that says nothing new, commit anything; nor a unit of such messages, whose answer is that it was
    //  taken, and none on record: the record of the step that a message did make is the one that answers for it)
    const still = !!inp && !!last && this.redelivers(inp) && ds.every(noStep), half = thrown !== undefined && this.inner.halfMade(x, raw);
    // (and where the report of what it observed was cut too, not even that: the next attempt observes it again)
    const untold = thrown !== undefined && this.inner.untold(x, raw);
    if (untold) { cap.breach = []; cap.occ = []; cap.told = []; }
    // (a step that threw while it wrote the instance leaves it half made: nothing of it is kept but what it observed, as of a unit refused whole, and the same message runs again)
    const whole = (unit && !still) || half || untold;
    const refused = still || thrown !== undefined || !last || last.outcome === "violation" || last.outcome === "deferred" || (!inp && last.outcome === "discarded");
    // nothing of a refused unit is committed; what its attempt observed of the world is, as a single refused step's
    // (PO11 (i), `Runtime.observed`)
    let inst = untold ? P.inst : refused && whole ? this.inner.observed(x, P.inst, cap.occ) : this.inner.exportInstance(x);
    // L0-F11: the peer sent the messages of a unit deferred past the bound of its queue, and moved by them: a sender
    // outside VIZ may give them up
    if (refused && whole && inp?.msgs && thrown === undefined && last?.outcome === "deferred" && last.reason === "receipt")
      inst = this.inner.turnedAway(x, inst, inp.port, inp.key, inp.msgs);
    // PO11 (i): an occurrence already recorded is not recorded or reported again (`sift`): a unit refused whole keeps
    // the timers and the lag ledger before it, so its retry, and any step after it, finds the same deadline past its lag
    const sifted = this.sift(x, P, cap.breach, cap.occ);
    const breach = sifted.breach;
    known = sifted.known;
    // the identities the commit records (one identified by its attempt, A4, only for a unit refused whole: its id)
    const occ = refused && whole ? sifted.occ : sifted.occ.filter((o) => !o.startsWith("A4|"));
    // what the commit is of, and for the trace (item2-proof.md 2.2, R1) the steps that it keeps: of an input that is refused the dead letter that it showed alone
    const { hand } = cap, log = hand && { port: hand.port, log: hand.log, at: [...hand.read.at] as [number, number, number, number], ...(hand.held && { held: true as const }), ...(hand.read.mark && { mark: true as const }) };
    const kind = inp ? (inp.report ? "dead_letter" as const : unit ? "unit" as const : "delivery" as const) : cap.of ?? "timer", keeps = !refused ? cap.steps : whole ? [] : cap.steps.filter((st) => st.outcome === "dead_letter");
    if (refused) {
      // (Q3, I2-F2: where a trace is kept, what a violation refused is in it before the refusal is answered. A deferral is a delay, and a step that threw has no answer but its error)
      const entryRefusal = this.tracing && thrown === undefined && last?.outcome === "violation";
      answer = !unit ? last : still ? { outcome: "taken", deliveries: ds } : { outcome: "refused", deliveries: ds, turned: last };
      // a unit refused whole records its occurrences under an id from their identities, the same at every attempt
      const id = whole && occ.length ? occurrenceId(x, occ) : undefined;
      // line 5: an observation commit, when the monitors recorded something (Q17)
      // (R3: it answers its message for good, so it raises the fence as a retry that is answered from the record does)
      const raises = still && inp!.from !== undefined && inp!.generation !== undefined && inp!.generation > (own(P.fence, inp!.from) ?? 0);
      if (entryRefusal || raises || canonical(inst as unknown as Json) !== canonical(P.inst as unknown as Json) || breach.length || (!whole && cap.told.length)) {
        // (a notice of a broker's port is told by the commit that has it, also where nothing else changed) a refused step's instance is its attempt's (it observed); a unit refused whole keeps the one before, with what
        // its attempt observed
        const entry: Body = entryRefusal
          ? { kind: "refusal", ...(keeps.length ? { steps: keeps } : {}), refusal: { steps: cap.steps.filter((st) => !keeps.includes(st)).map(({ after: _a, ...st }) => st), violation: violationOf(last.violation!) } }
          : keeps.length || (!whole && cap.answered.length) ? { kind, ...(log && { log }), ...(keeps.length ? { steps: keeps } : {}), ...(cap.answered.length ? { answered: cap.answered } : {}) } : { kind: "observation" };
        const c = yield* this.commitSteps(x, D, r6, P, inst, { step: entryRefusal ? "refusal" : "observation", entry, breach, ...(id !== undefined ? { id } : {}), ...(occ.length ? { occ } : {}), ...(whole ? {} : { broke: cap.told, losses: cap.losses }), ...(raises ? { took: { store: inp!.from!, generation: inp!.generation! } } : {}) });
        if (entryRefusal) refusalKey = commitKey((D.state?.v ?? 0) + 1, c);
        committed = { c, id: id ?? c, breach, ...(occ.length ? { occ } : {}), broke: whole ? [] : brokenIn(c, cap.told) };
      }
      // the refusal's answer (none when the step threw: its error is thrown)
      if (thrown === undefined) shaped = shape(answer, null);
    } else {
      answer = unit ? { outcome: "taken", deliveries: ds } : last;
      // the take point (`takesBegun`): from here the input may be committed, even if what follows throws
      if (inp) this.takes++;
      // the input taken (a delivery taken, discarded or replayed as a copy; a unit with one such), not a committed
      // rejection: only an input taken lifts holds by its echo (R4). Its sender's fence is raised by either (R3)
      const took = taken(answer);
      // Theorem 1' (4.7): the monitors of the copies the step takes (only an input taken: a committed rejection is no
      // receipt, and its id is no copy's; a copy whose delivery changes nothing spends no dup, by the lemma of 4.7). A
      // breach they find is the step's: in the commit, and in the answer before it is recorded, on the delivery of the
      // message whose copy it is (a single delivery's, or a unit's member's)
      const first: string[] = [], seen: boolean[] = [];
      const mon = inp && took ? this.takeCopies(D, P, inp, ds, first, seen, (k, t) => {
        breach.push(t);
        const d = unit ? ds[k] : last;
        if (d) d.breach = [...(d.breach ?? []), t];
      }) : P.mon;
      const mons = inp ? this.turnedAway(P, mon, inp, ds, seen) : mon;
      // lines 6 to 9: the transaction, the commit, and the check after it
      const sent = ds.flatMap((d) => d.sent);
      const c = yield* this.commitSteps(x, D, r6, P, inst, {
        step: inp ? (inp.report ? "dead_letter" : unit ? "unit" : "delivery") : hand ? "log" : "timer", ...(hand && { hand }), ...(cap.who !== undefined && { who: cap.who }), breach, sent, mon: mons, broke: cap.told, losses: cap.losses, ...(occ.length ? { occ } : {}),
        ...(inp && !inp.report ? { input: { ids: inp.ids, port: inp.port, ...(inp.from !== undefined ? { from: inp.from } : {}), ...(inp.content ? { content: inp.content } : {}) }, conv: inp.conv, callers: inp.callers === true } : {}),
        // R3: the step that answers the message sets fence[S] in its commit, also when it rejects it (its sender settles it by
        // the answer: L0-F22); and the echo of this store in a request taken lifts the holds of its sender's records (R4)
        ...(inp && inp.from !== undefined && inp.generation !== undefined ? { took: { store: inp.from, generation: inp.generation } } : {}),
        ...(took && inp && inp.from !== undefined && inp.echo !== undefined ? { echo: { from: inp.from, of: inp.echo } } : {}),
        response: json(answer) as unknown as Json, entry: { kind, ...(log && { log }), ...(cap.steps.length ? { steps: cap.steps } : {}), ...(cap.answered.length ? { answered: cap.answered } : {}), ...(first.length ? { first } : {}) },
      });
      committed = { c, id: c, breach, ...(occ.length ? { occ } : {}), ...(unit ? {} : { d: last }), broke: brokenIn(c, cap.told) };
      shaped = shape(answer, null);
      yield "chi4";
      // line 10: the acknowledgement, then line 11: the check after it
      if (tell) {
        const ck = commitKey((D.state?.v ?? 0) + 1, c);
        this.effect(x, "ack", [ck], tell(shaped));
        m.acked.add(ck);
        m.effects.push(ck);
        yield "chi5";
        this.checkX(x, this.readOf(x));
      }
    }
    // a refusal is answered too (it is no acknowledgement: no commit record serves it), after the stop flag's test
    if (refused && tell && thrown === undefined) this.effect(x, "refusal", refusalKey === undefined ? [] : [refusalKey], tell(shaped));
    return { answer, shaped, committed, thrown, known, prior: sifted.prior };
  }

  /**
   * PO11 (ii): a finding about a request before any step (`kind`: a retry beyond the response horizon, a unit partly
   * taken before, a copy whose record left the retention). It is committed in an observation commit (no state changes)
   * with its id (`findingId`), unless it is pending in the payload already or this run has reported it: so it is reported
   * at least once across a crash, always with the same id, and once within a run. Returns it, and whether to report it.
   */
  private *findingSteps(x: string, D: Snapshot, r6: { outside: (q: Queue) => boolean; fenced: readonly number[]; stopped: ReadonlySet<number> }, P: Payload,
    inp: Inp, kind: string, text: string): Gen<{ b: PendingBreach; report: boolean }> {
    const b: PendingBreach = { id: findingId(x, inp.port, inp.conv, inp.ids, kind), breach: [text] };
    if (this.mem(x).reported.has(b.id)) return { b, report: false };
    if (!P.breaches.some((e) => e.id === b.id)) yield* this.commitSteps(x, D, r6, P, P.inst, { step: "observation", breach: b.breach, id: b.id });
    return { b, report: true };
  }

  // -----------------------------------------------------------------------------------------------------------------
  // Retention by age (3.2, 3.7, L9a; item9-proof.md OI-12 (b))

  /** The reading of the clock of the aged port `port` on `x` (L9a): the larger of `runtime.now()` and the port's floor
   *  (its mark in the payload, and the newest reading this run has taken on it). A step back is reported through
   *  `onNotice`, not honored; every reading raises the floor, also one that commits nothing (a deferral) */
  private readPort(x: string, port: string, P: Payload): number {
    const k = `${x}\u0000${port}`;
    const floor = Math.max(own(P.aged, port)?.mark ?? -Infinity, this.floors.get(k) ?? -Infinity);
    const h = this.now();
    if (h < floor) { giveNotice(this.opts, `the clock read ${h} on '${port}' of '${x}', below the port's floor ${floor}: a step back, not honored; the reading is ${floor} (retention by age, L9a)`); }
    const r = Math.max(h, floor);
    this.floors.set(k, r);
    return r;
  }
  /** the readings of the aged ports of `x` in its exclusive window: taken at the first need (the admission, the step's
   *  prune, a commit), then the same for the rest of the window. Each raises the port's floor, also one whose ξ would
   *  not be a safe integer: that is refused only where an expiry instant is needed (`agedSafe`) */
  private agedAt(x: string, P: Payload): Map<string, number> {
    let c = this.ageCtx.get(x);
    if (!c) {
      const at = new Map<string, number>();
      for (const port of this.agedPorts.keys()) at.set(port, this.readPort(x, port, P));
      this.ageCtx.set(x, (c = { P, at }));
    }
    return c.at;
  }
  /** the readings of `agedAt`, where a step may run or a commit may store an expiry instant: before any handler runs
   *  (a step, a tick, a settlement) and at every commit (the stamping observation commit included). The expiry instant
   *  a commit at the reading would store must be a safe integer, else it is refused here, before the step (the
   *  payload's canonical form takes no other number); a retry answered from the response index needs none, and is
   *  answered. It bounds the drop bound plus E the admission reads too: B is a dropped commit's τ + σ̂_c, its τ a
   *  reading on the port (at most this one, the floor never going down) and its σ̂_c at most σ̂ (never lowered), so
   *  B + E is at most ξ */
  private agedSafe(x: string, P: Payload): Map<string, number> {
    const at = this.agedAt(x, P);
    for (const [port, a] of this.agedPorts) {
      const r = at.get(port)!, xi = r + a.E + Math.max(own(P.aged, port)?.sh ?? a.skew, a.skew);
      if (!Number.isSafeInteger(xi)) throw this.clockError(new RangeError(plain(`retention by age on '${port}' of '${x}': the expiry instant ξ at the reading ${r} (${xi}) is not a safe integer; refused before the step`)));
    }
    return at;
  }
  /** what each commit on the aged port `port` past its stored ξ at the reading `r` added (its ids), with its τ and σ̂_c:
   *  the groups that leave once the model keeps none of their records (3.2) */
  private expired(P: Payload, port: string, r: number): { ids: string[]; t: number; s: number }[] {
    const es = entriesOf(P.index, port), pre = own(P.aged, port)?.pre, leaving = this.ownIds(es, pre, r);
    const out = es.filter((e) => e.x !== undefined && past(r, e.x)).map((e) => ({ ids: leaving(e.ids), t: e.t!, s: e.s! }));
    if (pre && past(r, pre.x)) out.push({ ids: leaving(pre.ids), t: pre.t, s: pre.s });
    return out;
  }
  /** of the ids of an expired group, those that leave with it at the reading `r`: not one that a commit within its own age took too (a broker sends an id again, and
   *  each delivery is a commit). Such an id, and its record, leave with the last commit that names it (L9a) */
  private ownIds(es: IndexEntry[], pre: AgedState["pre"], r: number): (ids: string[]) => string[] {
    const live = new Set([...es.filter((e) => e.x === undefined || !past(r, e.x)).flatMap((e) => e.ids), ...(pre && !past(r, pre.x) ? pre.ids : [])]);
    return (ids) => ids.filter((id) => !live.has(id));
  }
  /** whether the aged port `port` holds what a run without the option left: an entry of the index with no stored ξ, or
   *  an id seen with no entry that no stamp holds (3.2) */
  private unstamped(P: Payload, port: string): boolean {
    const a = this.agedPorts.get(port)!, pre = own(P.aged, port)?.pre;
    const es = entriesOf(P.index, port);
    if (es.some((e) => e.x === undefined)) return true;
    const inEntries = new Set(es.flatMap((e) => e.ids));
    return [...this.seenIds(P.inst, P.mon, port, a.pi)].some((id) => !inEntries.has(id) && !(pre?.ids.includes(id) ?? false));
  }
  /** the ids seen on the port `port` (index `pi`): the 0.1 instance's (a `dedup` port), or the monitors' (without), and
   *  those of the messages turned away */
  private seenIds(inst: InstanceData | null, mon: Monitors, port: string, pi: number): Set<string> {
    return new Set([...(inst?.seen[pi] ?? []).map(([id]) => id), ...(own(mon.seen, port) ?? []), ...turnedOn(mon, port).map(awayId)]);
  }
  /**
   * The stores of the aged port `port` at the reading `r` (3.2): its ids, its index (in ids) and, on a `dedup` port,
   * its records, each with the count of its counted entries (those whose stored ξ the reading has not passed; one not
   * stamped yet as if stamped at `r`) and the earliest ξ among the counted entries that hold a slot of it.
   * After a run without the option, whose horizons drop by count, the ids or the index may be the fuller.
   */
  private occupancy(P: Payload, port: string, r: number): { count: number; first: number }[] {
    const a = this.agedPorts.get(port)!, st = own(P.aged, port);
    const fresh = r + a.E + Math.max(st?.sh ?? a.skew, a.skew);
    const seen = this.seenIds(P.inst, P.mon, port, a.pi);
    const es = entriesOf(P.index, port), inEntries = new Set(es.flatMap((e) => e.ids));
    const loose = [...seen].filter((id) => !inEntries.has(id) && !(st?.pre?.ids.includes(id) ?? false));
    const every: { ids: string[]; x: number; entry: boolean }[] = [
      ...es.map((e) => ({ ids: e.ids, x: e.x ?? fresh, entry: true })),
      ...(st?.pre ? [{ ids: st.pre.ids, x: st.pre.x, entry: false }] : []),
      ...(loose.length ? [{ ids: loose, x: fresh, entry: false }] : []),
    ];
    const counted = every.filter((g) => !past(r, g.x));
    const nums = new Map(P.inst?.seen[a.pi] ?? []);
    const recs = (P.inst?.state.dd ?? []).filter((d) => d.p === a.pi);
    const recsOf = (g: { ids: string[] }) => { const ns = new Set(g.ids.flatMap((id) => (nums.has(id) ? [nums.get(id)!] : []))); return recs.filter((d) => ns.has(d.id)).length; };
    const tally = (gs: typeof every, n: (g: (typeof every)[number]) => number) => {
      let count = 0, first = Infinity;
      for (const g of gs) { const k = n(g); if (k > 0) { count += k; first = Math.min(first, g.x); } }
      return { count, first };
    };
    const ids = tally(counted, (g) => g.ids.filter((id) => seen.has(id)).length);
    const index = tally(counted, (g) => (g.entry ? g.ids.length : 0));
    const records = tally(counted, recsOf);
    return a.dedup ? [ids, index, records] : [ids, index];
  }
  /**
   * 3.7, the admission of a request with `k` ids none of which is recorded, on the aged port `port`: null (room in each
   * store: the step runs), a deferral (`wait`: the ms to the first instant past the drop bound plus `E`, when the
   * reading is at most that, and past the earliest stored ξ of each store that is full, of those the latest), or
   * "over" (a unit with more ids than the capacity, at a reading past B + E: it never finds room, even on an empty port).
   */
  private admission(x: string, P: Payload, port: string, k: number): { wait: number } | "over" | null {
    const a = this.agedPorts.get(port)!;
    const r = this.agedAt(x, P).get(port)!;
    const B = own(P.aged, port)?.B ?? null;
    const until: number[] = [];
    // (iii) of L9a: a new id at a reading at most B + E (an id an earlier run of smaller E dropped may still pass item
    // 9's check), whatever its unit's size
    if (B !== null && r <= B + a.E) until.push(B + a.E + 1);
    // room for each of its ids, one slot per id, in each store (all are asked: the step's outcome is not known yet)
    const need = k;
    if (k <= a.C) for (const st of this.occupancy(P, port, r)) if (st.count + need > a.C) until.push(st.first + 1);
    if (until.length) return { wait: Math.max(...until) - r };
    return k > a.C ? "over" : null;
  }

  /** Item 9 (item9-proof.md 3.11): the entry of the response index that answers `inp`, with its ids as `inp` has them: `hit`, by its ids, when it is on
   *  record for the same content; else the last of `mine` that has them as `before` says, when it is a unit that the record says this store
   *  handed, for the same content. An entry of another request, or of nobody knows whom, is refused */
  private asked(x: string, D: Snapshot, inp: Inp, hit: IndexEntry | undefined, mine: IndexEntry[]): { hit?: IndexEntry; ids?: string[] } {
    const of = (e: IndexEntry) => { const r = D.records.get(e.key); return r?.kind === "commit" ? r : undefined; };
    const had = hit && of(hit)?.input;
    if (had && inp.callers && !had.content) throw new ReceivedBefore(x, inp.port, inp.ids[0]);
    // (a unit whose body gives as an id the text that a caller's own is on record by, to a program whose units are not refused for it)
    if (had?.content && !inp.content && inp.before && inp.ids.some((id) => id.startsWith("\n"))) throw new ReceivedBefore(x, inp.port, inp.ids[0]);
    if (hit || !inp.before) return hit ? { hit, ids: hit.ids } : {};
    const before = inp.before, places = (e: IndexEntry) => new Set(e.ids.flatMap((id) => before(id)?.k ?? []));
    const all = [...mine].reverse().filter((e) => places(e).size === inp.ids.length);
    if (!all.length) return {};
    const own = inp.from === undefined ? undefined : all.find((e) => of(e)?.input?.from === inp.from), r = own && of(own), a = r && responseOf(r);
    // (without the hash, the text of a caller's id is one that somebody chose, before there were callers)
    if (!own || !a || !(inp.callers || r?.input?.content)) throw new ReceivedBefore(x, inp.port, inp.ids[0]);
    r!.input!.ids.forEach((id, n) => {
      const was = before(id), kept = r!.input!.content?.[n];
      if (was && kept !== undefined && kept !== was.content()) throw new IdReuse(x, inp.port, inp.ids[was.k]);
    });
    return { hit: own, ids: own.ids.map((id) => { const w = before(id); return w ? inp.ids[w.k] : id; }) };
  }

  /** whether the entry `e` is of a unit of several messages of a broker in which the one message of `inp` made no step: the record of its own step answers for it */
  private stood(D: Snapshot, e: IndexEntry, inp: Inp): boolean {
    if (inp.ids.length !== 1 || e.ids.length < 2 || !this.redelivers(inp)) return false;
    const r = D.records.get(e.key), a = r?.kind === "commit" ? responseOf(r) : null, d = a && "deliveries" in a ? a.deliveries[e.ids.indexOf(inp.ids[0])] : undefined;
    return !!d && noStep(d);
  }

  /** whether the entry `e` has the message `id` with this content, or does not say */
  private isOf(D: Snapshot, e: IndexEntry, id: string, content: string): boolean {
    const r = D.records.get(e.key), had = r?.kind === "commit" ? r.input : undefined, was = had?.content?.[had.ids.indexOf(id)];
    return was === undefined || was === content;
  }

  /** Item 9 (item9-proof.md 3.11, 8): refuses `inp` when one of its ids is on record on the port for another content, or in another
   *  conversation (a record without hashes, of an earlier version or of a program without the order of item 9, says nothing) */
  private used(x: string, D: Snapshot, P: Payload, inp: Inp): void {
    const mine = new Map(inp.ids.map((id, k) => [id, inp.content![k]]));
    for (const e of entriesOf(P.index, inp.port)) {
      const r = D.records.get(e.key), had = r?.kind === "commit" ? r.input : undefined;
      if (!had?.content) continue;
      const same = canonical(e.conv) === canonical(inp.conv);
      had.ids.forEach((id, k) => { if (mine.has(id) && !(same && mine.get(id) === had.content![k])) throw new IdReuse(x, inp.port, id); });
    }
    // (of a message turned away the list says it still, once its commit has left the index: L0-F22)
    for (const t of turnedOn(P.mon, inp.port)) {
      const id = awayId(t), of = mine.has(id) ? awayOf(t).of : "";
      if (of.startsWith("q") && of !== requestTag(inp.conv, mine.get(id))) throw new IdReuse(x, inp.port, id);
    }
  }

  /** whether the id of the message `k` of `inp` is on record on its port (Q10): among the 0.1 instance's where 0.1 keeps them (a
   *  requires port, a `dedup` port), the monitors' on a provides port without `dedup`, or, on any port, those of the messages
   *  of its conversation turned away (`Monitors.turned`) */
  private seenOn(P: Payload, inp: Inp, k: number): boolean {
    const id = inp.ids[k], pi = this.inner.sem.ports.findIndex((q) => q.name === inp.port);
    return (P.inst?.seen[pi] ?? []).some(([s]) => s === id) || (own(P.mon.seen, inp.port) ?? []).includes(id) || turnedOn(P.mon, inp.port).some((t) => this.isAway(t, inp, k) !== "no");
  }
  /** whether `t`, of the messages turned away on the port of `inp`, is about its message `k`: another request with the same id
   *  is of another conversation, or (`used`) has another content. It cannot be told where only one of the two has its
   *  content's hash and that is needed: by a request without one of a message that had one, and by a caller's own
   *  (`Asked.callers`), whose id somebody else may have given before there were callers */
  private isAway(t: string, inp: Inp, k: number): "yes" | "no" | "untold" {
    const id = inp.ids[k];
    if (!t.endsWith(id) || awayId(t) !== id) return "no";
    const { of } = awayOf(t), content = inp.content?.[k];
    if (of.startsWith("q")) return content === undefined ? "untold" : of === requestTag(inp.conv, content) ? "yes" : "no";
    return of !== requestTag(inp.conv) ? "no" : inp.callers ? "untold" : "yes";
  }
  /** every id on record on `port`: the ones seen, and those of the response index, in any conversation */
  private idsOn(P: Payload, port: string): Set<string> {
    const pi = this.inner.sem.ports.findIndex((q) => q.name === port);
    return new Set([...(P.inst?.seen[pi] ?? []).map(([s]) => s), ...(own(P.mon.seen, port) ?? []), ...turnedOn(P.mon, port).map(awayId), ...entriesOf(P.index, port).flatMap((e) => e.ids)]);
  }
  /** whether a copy taken on `port` runs its handler (a provides port without `dedup`: 4.7's input copies) */
  private actsOnCopies(port: string): boolean {
    const p = this.inner.sem.ports.find((q) => q.name === port);
    return !!p && p.provided && !p.dedup;
  }

  /** whether a message with the id `id` would be a copy on the port `pi`, which does not act on copies: of one taken on a
   *  `dedup` port; on one that the component requires, also of one rejected, whose id it keeps too (`Runtime.takenNow` says it
   *  within a unit) */
  private hadBefore(P: Payload, pi: number, id: string): boolean {
    const { dedup } = this.inner.sem.ports[pi];
    return dedup ? recordTaken(P.inst, pi, id) : P.inst?.seen[pi]?.some(([s]) => s === id) === true;
  }

  /** Q10 (L0-F22): `mon` with the messages that the step answered and did not take, on any port: one is there by the last
   *  message with its id in its conversation, and the last `idHorizon` stay (on a port with retention by age no count: they
   *  leave with their commit, 3.2). A copy of a message taken, which the port knows by its id (`copy`: on a port that acts on
   *  copies `seen`, whether each id was among those taken), is not: what is on record of it is that it was taken. A unit
   *  leaves what its messages one by one would */
  private turnedAway(P: Payload, mon: Monitors, inp: Inp, ds: Delivery[], seen: boolean[]): Monitors {
    let all = turnedOn(mon, inp.port);
    const was = all, acts = this.actsOnCopies(inp.port), pi = this.inner.sem.ports.findIndex((p) => p.name === inp.port);
    let dropped = false;
    const keep = this.agedPorts.has(inp.port) ? Infinity : this.opts.idHorizon ?? 4096;
    inp.ids.forEach((id, k) => {
      const d = ds[k], had = all.some((t) => this.isAway(t, inp, k) !== "no");
      const copy = !takes(d) && !had && (acts ? seen[k] ?? (own(P.mon.seen, inp.port) ?? []).includes(id) : inp.had?.[k] ?? this.hadBefore(P, pi, id));
      if (had) all = all.filter((t) => this.isAway(t, inp, k) === "no");
      if (takes(d) || copy || d.outcome === "ignored") return;
      const text = awayText({ why: d.outcome === "refused" ? "refused" : d.reason === "protocol" || d.reason === "late" || d.reason === "window" ? d.reason : "rejected", of: requestTag(inp.conv, inp.content?.[k]), ...(d.state !== undefined ? { state: d.state } : {}), id });
      dropped ||= all.length >= keep;
      all = [...all, text].slice(-keep);
    });
    if (all === was) return mon;
    const next = withTurned(mon, inp.port, all);
    if (dropped) this.forgets(next, inp.port, keep);
    return next;
  }
  /** `mon.forgot` has the port from here on, if the place of a copy depends on it there */
  private forgets(mon: Monitors, port: string, horizon: number): void {
    const { sem } = this.inner, i = sem.ports.findIndex((p) => p.name === port);
    if (!mon.forgot?.includes(port) && this.actsOnCopies(port) && mayForget(sem, i, horizon) && copyReach(sem, i, true) > copyReach(sem, i)) mon.forgot = [...(mon.forgot ?? []), port];
  }
  /** L0-F22: what became of the messages of `inp`, when each was turned away by a commit that the response index has no more:
   *  the deliveries it was answered, but for the breaches that its step found (its commit reported them). None when one is not
   *  on record so, or it cannot be told: then Q10's rules are those that follow */
  private turnedBefore(P: Payload, inp: Inp): Delivery[] | null {
    const list = turnedOn(P.mon, inp.port), ds: Delivery[] = [];
    if (!list.length) return null;
    for (let k = 0; k < inp.ids.length; k++) {
      const t = list.find((x) => this.isAway(x, inp, k) === "yes");
      if (t === undefined) return null;
      const { why, state } = awayOf(t);
      ds.push(why === "refused" ? { outcome: "refused", events: [{ port: inp.port, dir: "~", msg: "Refused", values: [], ...(inp.key !== undefined ? { key: inp.key } : {}) }], sent: [] }
        : { outcome: "rejected", events: [], sent: [], ...(why === "rejected" ? {} : { reason: why }), ...(state !== undefined ? { state } : {}) });
    }
    return ds;
  }

  /**
   * Theorem 1' (4.7), the copies a step takes on a provides port without `dedup` (its handler runs for them): each id
   * taken before (in `seen`) is a copy. On a queue kept in order, a run of the model has a copy only so far behind its message
   * as `copyReach` says (Lemma CP: rule 7 made it while the message was in the queue, or rule 8 of the last one; farther once the port has forgotten a message, `forgot`), so its id must be
   * one of those that `near` keeps for its queue, else it is a copy out of place; under `order none` or a `reorder` budget, a copy of any message of its queue is one (rule 7),
   * and only a copy in another conversation is out of place; and each copy
   * spends one `dup` of its port's budget, else it is beyond the budget. Both are breaches, added to `breach` (the step
   * still runs: they are found, as a deadline past its lag is). Returns the monitors after the step: the ids taken
   * (the last `idHorizon` kept, Q10), the last id of the queue, the copies counted. `first` gets the ids taken for the
   * first time, where the commit record keeps them (a keyed port whose queues may be reordered; `firstTake`), and `was`, on a
   * port that acts on copies, whether each id was among those taken when its message came. `ds`: the
   * deliveries, one for each id: a message of a unit that its step did not take is no receipt, as one that came alone.
   */
  private takeCopies(D: Snapshot, P: Payload, inp: Inp, ds: Delivery[], first: string[], was: boolean[], found: (k: number, text: string) => void): Monitors {
    const mon = json(P.mon);
    if (!inp.ids.length) return mon;
    // a broker's redelivery (F9) is no copy, on any port: the model's `redeliver` spends no `dup`. Only a port whose
    // broker redelivers (`redeliver`; `dead_letter` needs it) has redeliveries; its ids are kept all
    // the same (Q10's retry beyond the horizon reads them)
    const redelivers = this.redelivers(inp);
    if (!this.actsOnCopies(inp.port)) {
      if (redelivers) return mon;
      // a copy the runtime can tell on another port (a `dedup` port, which answers it from its record; a requires port,
      // which discards it): invisible to the peers, but a model action all the same (rule 7 or 8), so it spends a `dup`
      // of the port's budget as well, which the copies the runtime hands share
      const pi = this.inner.sem.ports.findIndex((p) => p.name === inp.port);
      if (pi < 0) return mon;
      // an id taken before, or earlier in the same unit, is a copy. On a `dedup` port an id seen is taken before only
      // when its delivery made a record (`recordTaken`): one the protocol rejected is seen with none, and its later
      // delivery is no copy (as on a provides port without `dedup`, where a committed rejection is no receipt). A
      // requires port keeps the id of a message that it rejected too, so a later copy is discarded as one, in the same
      // unit as after it; it does not keep the id of a reply of an exchange that is closed, so such a reply is a copy only
      // of one taken while it was open, for as long as that one's id is kept. Of a unit, each message is asked as the ones
      // before it left the instance (`had`), as if it came alone: one of them may have moved an id out of the ids kept (Q10)
      const dedup = this.inner.sem.ports[pi].dedup, before = (id: string) => this.hadBefore(P, pi, id);
      inp.ids.forEach((id, k) => {
        const had = inp.had?.[k] ?? before(id);
        if (had && (dedup ? takes(ds[k]) : ds[k].outcome === "discarded") && this.spend(mon, inp.port, 1))
          found(k, `a copy of '${id}' on '${inp.port}' beyond the port's dup budget (Theorem 1': each copy spends one, also one the runtime answers or discards)`);
      });
      return mon;
    }
    const seen = [...(own(mon.seen, inp.port) ?? [])];
    const q = canonical([inp.port, inp.conv] as Json);
    // where the contract lets a message be taken after a later one of its queue (`order none`, or a `reorder` budget
    // that covers the port), rule 7's `dup` makes a copy of any message taken on the queue: only a copy in another
    // conversation than its original is out of place there. Its original's queue: the one queue of a port with no key,
    // this queue for its last message or one of this step, else that of the commit that took it first (`firstTake`; one
    // whose commit left the response index is not shown to be of this queue, and stays reported)
    const pi = this.inner.sem.ports.findIndex((p) => p.name === inp.port), keyed = this.inner.sem.kind[pi] === "keyed", reachNow = () => copyReach(this.inner.sem, pi, mon.forgot?.includes(inp.port));
    let reach = reachNow();
    const anyOrder = !this.inner.inOrder(pi);
    const here = new Set<string>();
    // the ids kept (Q10; on a port with retention by age, no count: its ids leave with their commit, 3.2), and the queues
    // of the port that have a message of which a copy may come: it goes with its id, and each id is in one queue at most, so
    // the ids kept bound what is kept of the queues
    const keep = this.agedPorts.has(inp.port) ? Infinity : this.opts.idHorizon ?? 4096;
    const queues = new Set([...Object.keys(mon.near).filter((k) => (JSON.parse(k) as [string, Json])[0] === inp.port), q]);
    /** whether the message `k` was turned away before: by an earlier step, or earlier in its unit */
    const anew = (k: number) => turnedOn(mon, inp.port).some((t) => this.isAway(t, inp, k) !== "no") || inp.ids.some((id, j) => j < k && id === inp.ids[k]);
    const ofQueue = (id: string) => !keyed || here.has(id) || this.firstTake(D, P, inp.port, id) === canonical(inp.conv);
    inp.ids.forEach((id, k) => {
      was[k] = seen.includes(id);
      if (!takes(ds[k])) return;
      if (!seen.includes(id)) {
        seen.push(id);
        here.add(id);
        if (anyOrder && keyed) first.push(id);
        // only a message taken first here is one of the queue's: a copy, also one out of place, leaves `near` as it is. So
        // each id is in one queue at most, whatever conversations copies come in
        setEntries(mon.near, q, behind(own(mon.near, q) ?? [], id, reach, anew(k)));
      }
      // a redelivery (`redelivers`): no copy
      else if (!redelivers) {
        if (!own(mon.near, q)?.some(([x]) => x === id) && !(anyOrder && ofQueue(id)))
          // (out of order, the commit that took the original tells its conversation, for as long as the response index has it)
          found(k, `a copy of '${id}' on '${inp.port}' ${anyOrder ? "that is not shown to be in the conversation of its original: it came in another, or the commit of the original has left the response horizon" : `where no run of the model has one: behind ${reach ? `more than ${reach} later message${reach > 1 ? "s" : ""}` : "a later message"} of its queue, or in another conversation than its original`} (Theorem 1', a copy out of place)`);
        if (this.spend(mon, inp.port, 1)) found(k, `a copy of '${id}' on '${inp.port}' beyond the port's dup budget (Theorem 1': each copy a receiver acts on spends one)`);
      }
      // (after each message of a unit, as after one that comes alone: a copy of an id that has gone cannot be told)
      const gone = new Set(seen.splice(0, Math.max(0, seen.length - keep)));
      if (gone.size) for (const o of queues) without(mon.near, o, gone);
      if (gone.size) { this.forgets(mon, inp.port, keep); reach = reachNow(); }
    });
    setEntries(mon.seen, inp.port, seen);
    return mon;
  }
  /** the conversation (canonical) of the commit that took `id` first on `port`, by its record (its trace's `first`), while
   *  the response index has it: an entry of a copy, or of a message the protocol rejected, has no such mark. The latest
   *  one, should the id have left the ids kept and been taken anew. Undefined when none is left */
  private firstTake(D: Snapshot, P: Payload, port: string, id: string): string | undefined {
    const es = entriesOf(P.index, port);
    for (let i = es.length - 1; i >= 0; i--) {
      if (!es[i].ids.includes(id)) continue;
      const r = D.records.get(es[i].key);
      const t = r?.kind === "commit" && typeof r.trace === "string" ? JSON.parse(r.trace) as { first?: string[] } : undefined;
      if (t?.first?.includes(id)) return canonical(es[i].conv);
    }
    return undefined;
  }
  /** the id of the message of `inp` whose step is refused now, when it is a copy (its id taken before, or earlier in its unit) and no
   *  `dup` of its port is left, the unit's earlier copies counted: the violation says it (`Violation.copy`). Only on a port
   *  that acts on copies: another discards one, or replays its answer, and no step of the component runs. Nothing is counted or
   *  committed for it, since its delivery changes nothing (Lemma N of 4.7) */
  private refusedCopy(D: Snapshot, P: Payload, inp: Inp): string | undefined {
    const ds = inp.done ?? [], k = ds.length, id = inp.ids[k];
    if (id === undefined || !this.actsOnCopies(inp.port) || this.redelivers(inp)) return undefined;
    const mon = this.takeCopies(D, P, { ...inp, ids: inp.ids.slice(0, k) }, ds, [], [], () => {});
    const had = (own(mon.seen, inp.port) ?? []).includes(id);
    return had && this.spend(mon, inp.port, 1) ? id : undefined;
  }
  /** whether the broker of the port of `inp` redelivers (F9; `dead_letter` needs `redeliver`): a message that comes again is no copy */
  private redelivers(inp: Inp): boolean { return this.fromBroker(inp.port); }
  /** Whether no copy of a message runs on `port`: it has no `dup`, or a `dedup` */
  private noCopyRuns(port: string): boolean { const { ports, faults } = this.inner.sem, i = ports.findIndex((p) => p.name === port); return !!ports[i]?.dedup || !faults.some((f) => f.kind === "dup" && f.ports.includes(i)); }
  private fromBroker(port: string): boolean {
    const broker = this.inner.service.broker;
    return !!broker && Object.hasOwn(broker, port) && !!broker[port].redeliver;
  }
  /** spends `n` copies of port `port`'s `dup` budgets in `mon` (each the first budget of its kind that covers the port
   *  and is not spent, as the model's rules 7 and 8 do); returns the number of copies that found none */
  private spend(mon: Monitors, port: string, n: number): number {
    const i = this.inner.sem.ports.findIndex((p) => p.name === port), fs = this.inner.sem.faults;
    let missed = 0;
    for (let k = 0; k < n; k++) {
      const x = fs.findIndex((f, j) => f.kind === "dup" && f.ports.includes(i) && (f.n === "any" || (mon.dup[j] ?? 0) < f.n));
      if (x < 0) { missed++; continue; }
      for (let j = mon.dup.length; j <= x; j++) mon.dup[j] = 0;
      mon.dup[x]++;
    }
    return missed;
  }

  /** the 0.1 runtime's messages, timers and breaches of the entry on `x` */
  private capture(x: string): Capture {
    const c: Capture = { losses: [], told: [], steps: [], answered: [], out: [], sched: [], breach: [], occ: [], at: new Map() };
    this.cap.set(x, c);
    return c;
  }

  /**
   * Lines 6 to 9 of STEP (and PUBLISH line 7): the transaction from the read `D`, the commit, and the check after it.
   * Returns the new commit's id. A commit answered `fenced` stops the run (a crash at χ2); a conflict is a breach. `still` is asked
   * right before the commit, once no callback of the host is called any more: it throws, and nothing is committed. So are the stop
   * flag and the quarantine, for every commit: a callback since the entry began may have stopped the run (R6: nothing is committed
   * after its stop record), or taken an entry that found a store breach on x (Q12: a commit then is as if the run had crashed before
   * it, which every lemma admits, and what the store shows of x is what its operator finds).
   */
  private *commitSteps(x: string, D: Snapshot, r6: { outside: (q: Queue) => boolean; fenced: readonly number[]; stopped: ReadonlySet<number> }, P: Payload, inst: InstanceData | null,
    o: { step: string; /** what the step was given by a log; its name among those that wait for room; and where nobody sends it again and it has none, `x` owes what it was to do (rule O) */ hand?: Hand; who?: string; owes?: true; /** the publisher whose unit it is for: without room it waits in the line of the disk (`inLine`) */ pub?: Pub; breach: string[]; broke?: Told[]; losses?: readonly Loss[]; id?: string; occ?: string[]; mon?: Monitors; callers?: boolean; sent?: Outbound[]; input?: { ids: string[]; port: string; from?: string }; conv?: Json; response?: Json; entry?: Body; settles?: RecordKey[]; lost?: Omit<Lost, "id">; took?: Peer; echo?: { from: string; of: Peer }; answeredOn?: { port: string; by?: Peer }; still?: () => void }): Gen<CommitId> {
    const m = this.mem(x);
    const c = commitId(this.nonce, ++this.n);
    const v = D.state?.v ?? 0;
    const ck = commitKey(v + 1, c);
    // the response index: the commit takes its inputs on its port; the last R per port are kept
    const index: Record<string, IndexEntry[]> = json(P.index);
    const evicted: Record<string, number> = json(P.evicted);
    if (o.input) {
      const es = [...entriesOf(index, o.input.port), { conv: o.conv ?? null, ids: [...o.input.ids], key: ck }];
      // on a port with retention by age, no horizon `R` and nothing counted in `evicted`: an entry leaves by age (below)
      // and an input with no id adds no entry there: no retry can name it (the index is read by ids), and only an entry
      // with ids is bounded by the capacity
      if (this.agedPorts.has(o.input.port)) { if (o.input.ids.length) setEntries(index, o.input.port, es); }
      else {
        if (es.length > this.R) setEntries(evicted, o.input.port, evictedOf(evicted, o.input.port) + es.length - this.R);
        setEntries(index, o.input.port, es.slice(-this.R));
      }
    }
    // retention by age (3.2, L9a), at every commit on the instance, on each aged port at this window's reading: the mark
    // and σ̂ raised; this commit's entry (and any not stamped, of a run without the option) stamped with its reading,
    // ξ and σ̂_c, and the ids seen with no entry stamped as one commit; then what each commit past its stored ξ added
    // leaves together (its entry, its ids, its records), unless the model keeps one of its records or a later commit, not
    // past its own ξ, took the same id too (that id and its record stay with the later one), and the drop bound
    // B is raised to its τ + σ̂_c
    const aged: Record<string, AgedState> = json(P.aged);
    let mon = o.mon ?? P.mon;
    if (this.agedPorts.size) {
      const at = this.agedSafe(x, P);
      mon = json(mon);
      for (const [port, a] of this.agedPorts) {
        const r = at.get(port)!, was = own(aged, port);
        const st: AgedState = { mark: Math.max(was?.mark ?? r, r), sh: Math.max(was?.sh ?? a.skew, a.skew), B: was?.B ?? null, ...(was?.pre ? { pre: was.pre } : {}) };
        const xi = r + a.E + st.sh;
        let es = entriesOf(index, port).map((e) => (e.x === undefined ? { ...e, t: r, x: xi, s: st.sh } : e));
        const inEntries = new Set(es.flatMap((e) => e.ids));
        const loose = [...this.seenIds(inst, mon, port, a.pi)].filter((id) => !inEntries.has(id) && !(st.pre?.ids.includes(id) ?? false));
        if (loose.length) st.pre = st.pre ? { ids: [...st.pre.ids, ...loose], t: Math.max(st.pre.t, r), x: Math.max(st.pre.x, xi), s: Math.max(st.pre.s, st.sh) } : { ids: loose, t: r, x: xi, s: st.sh };
        const leaving = this.ownIds(es, st.pre, r);
        const groups: { ids: string[]; t: number; s: number; key?: RecordKey }[] = [
          ...es.filter((e) => past(r, e.x!)).map((e) => ({ ids: leaving(e.ids), t: e.t!, s: e.s!, key: e.key })),
          ...(st.pre && past(r, st.pre.x) ? [{ ids: leaving(st.pre.ids), t: st.pre.t, s: st.pre.s }] : []),
        ];
        if (!groups.length) { setEntries(index, port, es); setEntries(aged, port, st); continue; }
        // the 0.1 instance's ids and records (a `dedup` port), dropped as its prune drops them
        if (inst) inst = this.inner.ageOut(inst, a.pi, groups.map((g) => g.ids));
        const left = new Set((inst?.seen[a.pi] ?? []).map(([id]) => id));
        const gone = groups.filter((g) => !g.ids.some((id) => left.has(id)));
        const goneIds = new Set(gone.flatMap((g) => g.ids)), goneKeys = new Set(gone.flatMap((g) => (g.key !== undefined ? [g.key] : [])));
        for (const g of gone) st.B = Math.max(st.B ?? -Infinity, g.t + g.s);
        es = es.filter((e) => !goneKeys.has(e.key));
        if (st.pre && gone.some((g) => g.key === undefined)) delete st.pre;
        // the monitors' ids (a provides port without `dedup`), and the queues whose last id went with them
        const ms = own(mon.seen, port);
        if (ms) setEntries(mon.seen, port, ms.filter((id) => !goneIds.has(id)));
        // (and those of the messages turned away)
        const away = turnedOn(mon, port);
        if (away.some((t) => goneIds.has(awayId(t)))) mon = withTurned(mon, port, away.filter((t) => !goneIds.has(awayId(t))));
        for (const k of Object.keys(mon.near)) if ((JSON.parse(k) as [string, Json])[0] === port) without(mon.near, k, goneIds);
        setEntries(index, port, es);
        setEntries(aged, port, st);
      }
    }
    // F3: the breaches not reported by this run, and the step's (with the id of their report: the commit's, or the one
    // derived from what was found, `PendingBreach`)
    const breaches: PendingBreach[] = [...P.breaches.filter((b) => !m.reported.has(b.id)), ...(o.breach.length ? [{ id: o.id ?? c, breach: o.breach, ...(o.occ?.length ? { occ: o.occ } : {}) }] : []), ...brokenIn(c, o.broke ?? [])];
    // R3: the generation of a store this commit takes (a message of it, or its answer to a hand-off) raises fence[S];
    // the fence never goes down. An answer to a hand-off also names the store this port's receiver is (for the echo):
    // a choice where the design is silent, the port's store is learned only from an answer that took a unit, never
    // from a request that came in on the port (a client is not the receiver of its port's hand-offs)
    const fence: Record<string, number> = json(P.fence);
    const peers: Record<string, string> = json(P.peers), verified: Record<string, boolean> = json(P.verified);
    const by = o.took ?? o.answeredOn?.by;
    if (by) setEntries(fence, by.store, Math.max(own(fence, by.store) ?? by.generation, by.generation));
    // a receiver that took a unit without fencing headers is outside VIZ: the port's VIZ peer is forgotten, with its mark
    // (Q16: its hand-offs are counted again, and no echo is sent to it)
    // 11.2, how the peer was learned: a verified answer says so whatever was there; one taken as it came ("none"), or a
    // transport that does not say, changes nothing of a store the port had learned already (keys may have proved it)
    if (o.answeredOn?.by) {
      const { port, by: { store, verified: sure } } = o.answeredOn;
      if (sure === true) setEntries(verified, port, true);
      else if (own(peers, port) !== store) { if (sure === false) setEntries(verified, port, false); else if (Object.hasOwn(verified, port)) delete verified[port]; }
      setEntries(peers, port, store);
    } else if (o.answeredOn && Object.hasOwn(peers, o.answeredOn.port)) {
      delete peers[o.answeredOn.port];
      if (Object.hasOwn(verified, o.answeredOn.port)) delete verified[o.answeredOn.port];
    }
    // PO11 (i): the occurrences recorded (`Payload.known`) with this commit's, less those its instance absorbed
    const known: Record<string, string> = json(P.known);
    for (const occ of o.occ ?? []) setEntries(known, occ, o.id ?? c);
    const kept = this.unabsorbed(known, inst);
    // the outbox entries the step found taken (its lazy receipts), or a timeout dropped: settled in this commit. A held
    // unit settled so keeps its hold (R4), and so is kept (D2): a lazy receipt is not an answer of the receiver's store,
    // and R4's answered lifts (its own answered hand-off's settlement, an echo, which lifts commit records) do not reach
    // an entry already settled; the stop records of the runs below the hold lift it (O2 (b), `stopLifts`)
    // (what the step did to the logs: what it appended is in its commit, and no publisher hands it to anybody)
    const did = this.reader?.did(P.inst, inst, o.sent ?? [], o.hand), sent = did ? did.rest : o.sent ?? [];
    const strays = new Map<string, string>(), settledBy = this.settledBy(D, P.inst, inst, sent, strays).filter((k) => !(o.settles ?? []).includes(k));
    const away = o.input ? this.wentOn(x, D, P, fence, settledBy) : undefined;
    // (a unit settled lost stays here until a commit after its telling)
    const lost: Lost[] = [...P.lost.filter((t) => !m.lostTold.has(t.id)), ...(o.lost ? [{ id: c, ...o.lost }] : []), ...(away ? [{ id: c, ...away }] : [])];
    let payload: StoredPayload = { inst: inst === null ? null : JSON.stringify(inst), index, breaches, evicted, fence, peers, ...(Object.keys(verified).length ? { verified } : {}), mon, ...(Object.keys(kept).length ? { known: kept } : {}), ...(Object.keys(aged).length ? { aged } : {}), ...(lost.length ? { lost } : {}), ...(P.callers || o.callers ? { callers: true } : {}), ...(inst?.broker ? { needs: ["inst.broker"] } : {}) };
    const readIndex = new Set(Object.values(P.index).flatMap((es) => es.map((e) => e.key)));
    const entry = this.tracing ? this.entryOfCommit(D, inst, settledBy, { ...(o.entry ?? { kind: "observation" }) }, o.breach.length ? { id: o.id ?? c, breach: o.breach } : undefined, o.broke ?? [], o.losses ?? []) : shortOf(o.entry);
    let spec: StepSpec = {
      read: D, c, g: this.g, payload: payload as unknown as Json, step: o.step, input: o.input ?? null, response: o.response === undefined ? null : JSON.stringify(o.response), trace: JSON.stringify(entry),
      // (Q1: a broker's adapter gets each message in a request of its own, with the names of the delivery that an answer is about)
      outbox: sent.map((s) => ({ queue: this.queueOf(s), message: JSON.stringify(s), ...(this.fromBroker(s.port) ? { alone: true as const } : {}) })),
      index: readIndex, acked: m.acked, firstOfRun: !m.committed, settles: o.settles, settledBy, r6,
      // D3 (item2-proof.md 2.3): where a trace is kept, a commit record goes once it is marked exported; this commit marks those in the file since the last one
      ...(this.tracing ? { d3: true, exported: m.exported } : {}),
      // R4's lift: only an echo of this store's generation (a store id is part of the echo: an echo of another store,
      // where the sender's peer changed, lifts nothing; a choice where the design is silent)
      ...(o.echo && o.echo.of.store === this.sid ? { echo: { from: o.echo.from, fence: o.echo.of.generation } } : {}),
    };
    let T = did ? null as never : prepare(spec);
    // O2 (b): the holds the stop records lift (`stopLifts`), counted on the operator's records below (OL)
    const holdLifts = stopLifts(spec);
    yield "chi1";
    if (this.stopped) throw new RunStopped("no commit is made after the stop");
    this.sound(x);
    o.still?.();
    const noRoom = (): Error => {
      if (!o.owes) return new NoRoom(x);
      // (what a unit has to have written waits in the line. What was called for is its caller's to call for again: the operator's `settleUnit`, and a `tick`)
      const e = new Error(plain(`the disk has no room for a commit on '${x}': nothing was written, and ${o.pub ? "it is tried again" : "nobody tries it again. Make the call again once there is room"}`));
      // (before the host is told, who may enter from there)
      if (o.pub && this.reader) this.inLine(x, o.pub);
      this.storeError(e);
      this.owe(x);
      return e;
    };
    // (the commit for a unit is asked for without this name: only its turn and a step taken come so far while it waits, and that step has just found room)
    const who = o.pub ? this.nameOf(x, "queue", o.pub.qk) : o.who, part = did && this.logsPart(x, v + 1, c, did, who, noRoom);
    if (part) T = prepare({ ...spec, clock: part.clock, ...(part.logs && { logs: part.logs }) });
    // (before the commit: were an error of the engine to cut the entry between the two, no export would look for this commit until the next one on x)
    this.unfiled?.set(x, ++this.commits);
    if (!P.inst && inst) this.unsure.add(x);
    m.doubt = true; // (if it throws)
    if (this.frame) this.frame.due = true;
    const commit = (): CommitResult => this.store.commit(x, v, this.g, T), res = this.ofStore(x, () => (part ? this.reader!.commit(T, did!, o.who, commit) : commit()));
    m.doubt = false;
    this.opts.observe?.({ t: "commit", x, result: res, T });
    if (res === "fenced") {
      this.stopRun(`a commit on '${x}' answered fenced`);
      this.logs?.run.lost();
      throw new RunStopped(`a commit on '${x}' answered fenced (a crash at its commit)`);
    }
    if (res === "ok") m.expect = c; // (first: were it cut before this, the check after it would take the commit for a stranger's)
    if (part) this.ofStore(x, () => this.reader!.after(x, res, part, did));
    if (res === "full") throw noRoom();
    if (res === "ok") {
      if (inst) m.none = false;
      this.unsure.delete(x);
      m.committed = true;
      // (by its place among those that have an entry in the outbox: what went to a log has none)
      for (const [k, s] of sent.entries()) { const reader = inAnswer.get(s); if (reader) (m.answered ??= new Map()).set(outboxKey(T.outbox[k].v, T.outbox[k].c, T.outbox[k].j), reader); }
      m.acked = new Set();
      m.exported = new Set();
      m.lostTold.clear();
      this.toTell(m, lost);
      for (const [id, q] of strays) if (!m.strays?.has(id) && inst?.inflight.some(([, ids]) => ids.includes(id))) {
        (m.strays ??= new Set()).add(id);
        this.says(`the message '${id}' of '${x}' on '${this.inner.sem.ports[Number(q.split("|")[0])].name}' is in flight in the store, and has no entry in the outbox: an earlier version of the runtime committed its step without it. This version cannot hand it over; it stays in flight, and counts for the bound of its queue, until a later message of a queue in order is settled, or until settleUnit('${x}', { unit: '${id}', as: 'lost', reason, log }) settles it`);
      }
      // PO11 (i): the occurrences this run reported that the committed instance has absorbed (the one rule,
      // `Runtime.absorbed`, as `Payload.known` drops them) are forgotten: no attempt from it finds them again
      for (const occ of [...m.occ.keys()]) if (this.inner.absorbed(inst, occ)) m.occ.delete(occ);
      // OL: the tombstone generations this commit lifted on an operator's stop record, counted
      const kept = new Map((T.state.man.tomb ?? []).map((t) => [t.key, new Set(t.gens)]));
      // and the holds lifted on one (O2 (b)): each key and generation once
      const lifted = [
        ...(D.state?.man.tomb ?? []).flatMap((t) => t.gens.filter((h) => !kept.get(t.key)?.has(h))),
        ...holdLifts.flatMap((l) => l.gens),
      ];
      for (const h of lifted) {
        if (this.operator.has(h)) this.operatorLifts++;
        // a lift on a stop record whose content could not be read yet: counted once a read finds it the operator's
        else if (!this.known.has(h)) this.unclassifiedLifts.set(h, (this.unclassifiedLifts.get(h) ?? 0) + 1);
      }
    }
    // (what the commit wrote and was computed from is let go before x is read again: a large message is in each of them. Of `D`, which the
    // caller still has, the texts, which nothing hashes again)
    T = spec = payload = null as never;
    letGo([D.state, ...D.records.values()]);
    yield "chi3";
    const after = this.readOf(x);
    this.checkX(x, after);
    // D-FT-1's memory keeps only the entries still unsettled: a settled one is never settled again
    if (m.unknown.size || m.answered?.size) {
      const open = new Set((after.state?.man.live ?? []).filter((e) => e.kind === "outbox" && e.status === "unsettled").map((e) => e.key));
      for (const k of [...m.unknown]) if (!open.has(k)) m.unknown.delete(k);
      for (const k of [...(m.answered?.keys() ?? [])]) if (!open.has(k)) m.answered!.delete(k);
    }
    if (res === "conflict") {
      // with one executor, a conflict is itself a breach (K0 of the check after it, or this report)
      throw this.broken(x, [`K0: the commit on version ${v} answered conflict`]);
    }
    return c;
  }
  /** a commit that says by itself that the store, or a log of it, is not what this run left there */
  private broken(x: string, failed: string[]): StoreBreach {
    const m = this.mem(x);
    m.quarantined = true;
    this.endAll(x);
    return this.storeBreach(x, { verdict: "breach" as const, failed, named: { outbox: [], inputs: [], missing: [], extra: [], tombs: [], effects: [...m.effects], operator: this.operatorRecords() } });
  }

  /** The entry of a commit that makes the instance `inst` of the read `D`, for the trace (item2-proof.md 2.2, I2-F1): what it is of, `e`, with the messages that it took off (`settledBy`,
   *  those that it settles by a transport's word, or an operator's, left out), the breaches and the notices that it keeps, and of an observation the monitors' data */
  private entryOfCommit(D: Snapshot, inst: InstanceData | null, settledBy: RecordKey[], e: Body, breach: { id: string; breach: string[] } | undefined, broke: readonly Told[], losses: readonly Loss[]): Body & { form: typeof FORM } {
    const keys = settledBy.filter((k) => !e.settles?.keys?.includes(k)), notes = broke.flatMap((t) => (t.notice !== undefined ? [t.notice] : []));
    return {
      form: FORM, ...e,
      ...(keys.length ? { left: { keys, ids: keys.map((k) => { const o = messageOf(D.records.get(k) as OutboxEntry); return o.ref ?? o.id; }) } } : {}),
      ...(e.kind === "observation" && inst ? { readings: json({ origin: inst.origin, lagged: inst.lagged, outside: inst.outside, late: inst.late }) as unknown as Json } : {}),
      ...lossesOf(losses, breach?.id), ...(breach ? { breach: [breach] } : {}), ...(notes.length ? { notes } : {}),
    };
  }

  /** the 0.1 runtime's queue key of an outbound message, and the publisher's queue */
  private innerQueue(o: Outbound): string {
    const i = this.inner.sem.ports.findIndex((p) => p.name === o.port);
    return this.inner.sem.kind[i] === "keyed" ? `${i}|${JSON.stringify(o.key)}` : `${i}|`;
  }
  private queueOf(o: Outbound): Queue {
    const i = this.inner.sem.ports.findIndex((p) => p.name === o.port);
    return this.inner.sem.kind[i] === "keyed" ? { port: o.port, conv: o.key as Json } : { port: o.port };
  }

  /** The unsettled outbox entries of `D` whose message the new payload no longer holds in flight: the step settled
   *  them (a lazy receipt, a settlement, or a timeout that closed their conversation). Per queue, the payload's ids in
   *  flight are the unsettled entries' in order, then the step's new messages; an entry missing from that order was
   *  taken off. No message is in flight with no entry, but for one that was so in the state read already, `was`: a store
   *  that an earlier version wrote may have it, and the instance goes on. Each such one is put in `strays`, with its queue. */
  private settledBy(D: Snapshot, was: InstanceData | null, inst: InstanceData | null, sent: Outbound[], strays: Map<string, string>): RecordKey[] {
    const after = new Map(inst?.inflight ?? []);
    const byQueue = new Map<string, { key: RecordKey; id: string }[]>();
    for (const e of D.state?.man.live ?? []) {
      const r = D.records.get(e.key);
      if (e.kind !== "outbox" || e.status !== "unsettled" || r?.kind !== "outbox") continue;
      const o = messageOf(r), q = this.innerQueue(o);
      if (!byQueue.has(q)) byQueue.set(q, []);
      // F1: a replay's copy is in flight by its own identity, `ref`
      byQueue.get(q)!.push({ key: e.key, id: o.ref ?? o.id, ...{ v: r.v, j: r.j } } as { key: RecordKey; id: string });
    }
    for (const [q, ids] of was?.inflight ?? []) {
      const has = new Set((byQueue.get(q) ?? []).map((e) => e.id));
      for (const id of ids) if (!has.has(id)) strays.set(id, q);
    }
    const fresh = new Map<string, Set<string>>();
    for (const s of sent) { const q = this.innerQueue(s); if (!fresh.has(q)) fresh.set(q, new Set()); fresh.get(q)!.add(s.ref ?? s.id); }
    if (strays.size) for (const [q, ids] of after) after.set(q, ids.filter((id) => strays.get(id) !== q));
    const gone: RecordKey[] = [];
    for (const [q, es] of byQueue) {
      es.sort((a, b) => { const ra = D.records.get(a.key) as OutboxEntry, rb = D.records.get(b.key) as OutboxEntry; return ra.v - rb.v || ra.j - rb.j; });
      const ids = after.get(q) ?? [];
      const old = ids.slice(0, ids.length - (fresh.get(q)?.size ?? 0));
      let p = 0;
      for (const e of es) {
        if (p < old.length && old[p] === e.id) p++;
        else gone.push(e.key);
      }
      if (p !== old.length) throw new Error(plain(`internal error: the messages in flight on ${q} are not the unsettled entries of the store in order`));
    }
    // (and on every queue, one with no entry before included: a message in flight that no entry has would never be sent)
    for (const [q, ids] of after) {
      const has = new Set((byQueue.get(q) ?? []).map((e) => e.id)), its = fresh.get(q);
      const lost = ids.find((id) => !has.has(id) && !its?.has(id));
      if (lost !== undefined) throw new Error(plain(`internal error: the message '${lost}' in flight on ${q} has no entry in the outbox`));
    }
    return gone;
  }

  /** 3.5: of the messages `keys`, which the step of a peer's message settles as received before it, what the host is told where each try of their unit was turned away, as its transport says
   *  (`HandOff.away`): nobody hands them again. Nothing where an attempt has no answer, and may have arrived (`m.unknown`; an earlier run's is such a one); nor where an answer of these
   *  tries asserts nothing by now: one of a run of the receiver that is stale (R3; by `fence`, which has the run that sent this message), or one without verified headers on a port
   *  bound since (11.2; a message of the peer binds none). Nor of a part of the unit while its
   *  attempt goes on for the rest: the next try carries that part too, and it may arrive (an attempt that a VIZ receiver deferred is over, and only the rest is handed; and none has begun while the copies of the next are counted) */
  private wentOn(x: string, D: Snapshot, P: Payload, fence: Record<string, number>, keys: readonly RecordKey[]): Omit<Lost, "id"> | undefined {
    const m = this.mem(x), es = keys.map((k) => D.records.get(k) as OutboxEntry), p = es.length ? m.pubs.get(queueKey(es[0].queue)) : undefined, away = p && lastAway(p);
    if (!p || !away || keys.some((k) => !p.unit.includes(k) || m.unknown.has(k))) return undefined;
    if (p.busy && p.h && D.state?.man.live.some((e) => e.kind === "outbox" && e.status === "unsettled" && p.unit.includes(e.key) && !keys.includes(e.key))) return undefined;
    const { port } = p.queue, { why, seen, bare } = away;
    if (seen.some((a) => a.generation < (own(fence, a.store) ?? 0)) || (bare && this.binding(P, port, p.binds === true) !== undefined)) return undefined;
    return { ids: es.map((e) => messageOf(e).id), port, why: `${why}, and its peer then sent what it may send only after it took ${es.length === 1 ? "it" : "them"}: the peer broke its contract`, rejected: true };
  }

  /** the message `id` in flight in the state of `D` with no entry in the outbox (`settledBy`), as a unit at the head of a queue is given */
  private strayOf(D: Snapshot, id: string): { q: string; u: { keys: RecordKey[]; entries: OutboxEntry[]; queue: Queue } } | undefined {
    const { inst } = this.payloadOf(D), strays = new Map<string, string>();
    this.settledBy(D, inst, inst, [], strays);
    const on = strays.get(id);
    if (on === undefined) return undefined;
    const at = on.indexOf("|"), queue: Queue = { port: this.inner.sem.ports[Number(on.slice(0, at))].name, ...(at + 1 < on.length ? { conv: JSON.parse(on.slice(at + 1)) as Json } : {}) };
    return { q: queueKey(queue), u: { keys: [], entries: [], queue } };
  }

  /** `tick` (3.7): time passes; a commit only when a ledger of PO11 changed (an observation commit) */
  private *tickSteps(x: string): Gen<{ late: string[]; breach: string[] }> {
    this.alive(x);
    const [release, cap] = this.entered(x);
    let out: { late: string[]; breach: string[] } = { late: [], breach: [] };
    let c: CommitId | null = null;
    let occ: string[] = [];
    let checked = false, failed = false, known0 = true;
    let refusal: { e: unknown } | null = null;
    const errs: HostErrors = { first: null, x };
    try {
      const { D, r6 } = this.readFor(x);
      this.checkX(x, D);
      checked = true;
      known0 = D.state !== null;
      const P = this.payloadOf(D);
      if (this.agedPorts.size) this.agedSafe(x, P);
      this.mem(x).none = !P.inst;
      if (!P.inst) this.sureKeys(x);
      this.importFrom(x, D, P);
      try { out = this.inner.tick(x); } catch (e) { this.wentBack(x, e); throw e; }
      // PO11 (i): an occurrence recorded already (by a unit refused whole at the same clock, say) is not again
      const sifted = this.sift(x, P, cap.breach, cap.occ);
      occ = sifted.occ.filter((o) => !o.startsWith("A4|"));
      out = { ...out, breach: sifted.breach };
      const inst = this.inner.exportInstance(x);
      // 3.7: a tick commits only when a ledger of PO11 changed (an observation commit); that of A5 may be stored by names
      const ledgers = (i: InstanceData | null) => canonical({ lagged: i?.lagged ?? [], outside: i?.outside ?? false, tz: i ? clocksOff(i) : [], late: i?.late ?? [], origin: i?.origin ?? null, tl: (i?.state.tl ?? null) as unknown as Json });
      // an entity with no stored instance commits one when its tick found a breach (its first tick outside the date
      // ranges, say): otherwise the next tick starts from no instance again, and reports the same episode again
      if ((P.inst && (ledgers(inst) !== ledgers(P.inst) || sifted.breach.length)) || (!P.inst && inst && cap.breach.length))
        c = yield* this.commitSteps(x, D, r6, P, inst, { step: "observation", owes: true, breach: sifted.breach, ...(occ.length ? { occ } : {}) });
    } catch (e) {
      if (!checked || this.cutsEntry(e, x)) throw e; // (as in a step)
      this.frame?.kept.push(e);
      refusal = { e };
    } finally {
      failed = release();
    }
    // the work after the commit, under rule H as a step's: the report, then what x owes (rule O), or the settlements that
    // waited for the window
    if (!refusal && out.breach.length) this.guard(errs, () => {
      if (c) this.reportCommitted(x, { id: c, breach: out.breach, ...(occ.length ? { occ } : {}) });
      else this.opts.onBreach?.(x, out.breach);
    });
    yield* this.guardSteps(errs, this.restSteps(x, failed));
    if (refusal) throw this.unkept(x, known0, (refusal as { e: unknown }).e);
    this.rethrow(errs, c ? { x, id: c, breach: out.breach } : undefined);
    return out;
  }

  // -----------------------------------------------------------------------------------------------------------------
  // PUBLISH (3.5)

  /** the queues of `x` that hold an unsettled entry in the read `D` */
  private queuesOf(D: Snapshot): string[] {
    const qs = new Set<string>();
    for (const e of D.state?.man.live ?? []) {
      const r = D.records.get(e.key);
      if (e.kind === "outbox" && e.status === "unsettled" && r?.kind === "outbox") qs.add(queueKey(r.queue));
    }
    return [...qs].sort();
  }
  /** the first unit of queue `qk` in `D` (`firstUnit`, Q1) */
  private headUnit(D: Snapshot, qk: string): { keys: RecordKey[]; entries: OutboxEntry[]; queue: Queue } | null {
    const es: OutboxEntry[] = [];
    for (const e of D.state?.man.live ?? []) {
      const r = D.records.get(e.key);
      if (e.kind === "outbox" && e.status === "unsettled" && r?.kind === "outbox" && queueKey(r.queue) === qk) es.push(r);
    }
    if (!es.length) return null;
    const unit = firstUnit(es);
    return { keys: unit.map((e) => outboxKey(e.v, e.c, e.j)), entries: unit, queue: unit[0].queue };
  }

  /** Theorem 1' (4.3): whether a copy of the entry `e` of the unit `u` changes nothing at its receiver, whoever that is: an answer that names its delivery, to the broker of a port with `redeliver` (A8 of
   *  f9-redelivery-proof.md). One of a unit of several goes without those names */
  private absorbed(e: OutboxEntry, u: { entries: readonly OutboxEntry[] }): boolean {
    if (u.entries.length > 1 || !this.fromBroker(e.queue.port)) return false;
    const o = messageOf(e);
    return (o.msg === "Ack" || o.msg === "Nack") && o.answers !== undefined;
  }
  /** Theorem 1' (a): whether `D` has a later unsettled entry of the commit of `u` on its queue */
  private waitsBehind(D: Snapshot, u: { entries: readonly OutboxEntry[] }): boolean {
    const l = u.entries[u.entries.length - 1], q = queueKey(l.queue);
    return (D.state?.man.live ?? []).some((e) => {
      const r = D.records.get(e.key);
      return e.kind === "outbox" && e.status === "unsettled" && r?.kind === "outbox" && r.v === l.v && r.c === l.c && r.j > l.j && queueKey(r.queue) === q;
    });
  }

  private pub(x: string, qk: string): Pub {
    const { pubs } = this.mem(x);
    let p = pubs.get(qk);
    if (!p) pubs.set(qk, (p = { queue: JSON.parse(qk) as Queue, qk, busy: false, unit: [], token: 0, handing: false }));
    return p;
  }
  /** lets go of the publishers of `x` that have nothing to hand: `qs` are the queues with an unsettled entry in the read just made. One with an attempt under way stays until its
   *  transport answers, or asks whether the attempt goes on (`goesOn`), or is found to wait between two tries (`HandOff.ended`) */
  private idle(x: string, qs: readonly string[]): void {
    const live = new Set(qs);
    for (const [qk, p] of this.mem(x).pubs) {
      // (a step that the transport took within the hand-off may have sent more, which waits for the attempt to be over)
      if (live.has(qk)) p.past = undefined;
      else if (p.busy && !p.cut && (p.handing || !p.h?.ended)) p.past = true;
      else this.leave(x, p);
    }
  }
  /** lets go of the publisher `p` of `x`, every unit of it settled: all that it knows is of their entries, and no entry comes back. (Each conversation that ever was would keep one, with
   *  the last messages it handed.) A turn of it that waits for a function of the host finds that it is over, by its token, which no other attempt of the run has, whichever publisher
   *  made that. Not while the window of `x` is held: `operatorSteps` has the publisher of its unit then */
  private leave(x: string, p: Pub): void {
    const { pubs } = this.mem(x);
    if (this.holding(x) || pubs.get(p.qk) !== p) return;
    // (a transport that has given its answer is not told that the attempt is over)
    if (!p.busy) p.h = undefined;
    else p.told = p.token;
    this.over(p);
    this.emptied?.(x, p.queue);
    pubs.delete(p.qk);
  }

  /** line 14 of STEP: what `x` owes (rule O), then the publisher of every queue of `x` with an unsettled entry, then the
   *  settlements that waited for the window. A host error of each goes to `kept`; without it, the first is thrown at the
   *  end. `step`: at the end of a step taken, whose hand-offs do not wait for the pause of a unit (11.5), but do
   *  for that of an attempt made since the pumping began */
  private *pumpAll(x: string, kept?: (e: unknown) => void, step = false): Gen<void> {
    const m = this.mem(x), since = step ? this.tokens : undefined;
    if (this.stopped || m.quarantined) return;
    // rule H: a host error on one queue (its transport, a report of its settlement) cuts no other queue
    const errs: HostErrors = { first: null, x };
    const keep = kept ?? ((e: unknown) => this.keep(errs, e));
    // rule O (3.9): what an earlier error kept from the host, first; a store that cannot read x still is not read again in
    // this entry (one error an entry: the units are handed with the rest, at the next)
    this.pay(x, keep);
    if (this.stopped || m.quarantined) { this.rethrow(errs); return; }
    const qs = this.queuesNow(x);
    this.idle(x, qs);
    const marks = m.marks;
    m.pumps++;
    try {
      for (const qk of qs) try { yield* this.publishSteps(x, qk, since); } catch (e) { keep(e); }
    } finally { m.pumps--; }
    // rule O: every publisher has run, so nothing is owed, unless an error marked x again since (also one paid meanwhile:
    // it may have cut a publisher that had its turn here, whose unit the wake asked for then hands); a wake nested in a
    // step's window counts no copy, and so may have left a unit: the step's own end drops the mark
    if (m.owes === "units" && m.marks === marks && !m.paying && !this.holding(x)) m.owes = "nothing";
    try { yield* this.drainWaiting(x); } catch (e) { keep(e); }
    this.rethrow(errs);
  }
  /** the queues of `x`, of a read that is checked. (A function of its own, so that the read is not held while the publishers read `x` again) */
  private queuesNow(x: string): string[] {
    const D = this.readOf(x);
    this.checkX(x, D);
    return this.queuesOf(D);
  }
  /** the settlements that waited for the window of `x` */
  private *drainWaiting(x: string): Gen<void> {
    // one at a time, each taken off before it runs (one that throws is not run again: it has freed its publisher
    // already); under rule H a host error of one cuts none of the others
    const errs: HostErrors = { first: null, x };
    for (;;) {
      if (this.stopped || this.mem(x).quarantined || this.holding(x)) break;
      const w = this.waiting.get(x);
      if (!w?.length) { this.waiting.delete(x); break; }
      const { p, token, go } = w.shift()!;
      try { yield* go(); } catch (e) { if (p.busy && p.token === token) p.cut = true; this.cutAnswer(x, p, token, e); this.keep(errs, e); }
    }
    this.rethrow(errs);
  }

  /** PUBLISH, whole or cut: a publisher that an error cuts before its hand-off, whoever threw it (a `copies` of the host),
   *  leaves its unit with no attempt in flight and no `onUnknown` that says so: x is owed (rule O) */
  private *publishSteps(x: string, qk: string, step?: number): Gen<void> {
    const errs: HostErrors = { first: null, x };
    // (one unit after the other in a loop: a transport may answer each at once, and a queue may have thousands)
    for (let next: Publishing["more"] = { step }; next;) {
      const s: Publishing = { handed: false };
      try { yield* this.publishUnit(s, x, qk, next.step); } catch (e) {
        // (its unit is in flight and no answer is to come: an error of a host, told once the attempt is made, cuts nothing)
        // (that of its own publisher: each round of the loop may have another, where the one before was let go)
        const p = s.by;
        if (p && s.token === p.token && !s.waits) {
          // (the transport has the unit, and has given no answer: the attempt goes on, and its answer is heard. Cut, its unit would be handed again beside it)
          if (s.given && p.got !== p.token) p.handing = false;
          else { if (p.busy) p.cut = true; this.cutAnswer(x, p, p.token, e); }
        }
        if (!s.handed && !this.cuts(e, x) && this.mem(x).owes !== "all") this.owe(x);
        if (!s.more) { if (errs.first) this.keep(errs, e); else throw e; }
        else this.keep(errs, e);
      }
      next = s.more;
    }
    this.rethrow(errs);
  }
  /** PUBLISH lines 1 to 5 (and 8: continue): hands the first unit of the queue, unless one is in flight. `step`: at the end
   *  of a step taken, the last attempt made before it, whose pause it does not wait for */
  private *publishUnit(s: Publishing, x: string, qk: string, step: number | undefined): Gen<void> {
    const p = this.pub(x, qk);
    const m = this.mem(x);
    // what `copies` answered: the host is asked once, whatever it commits then, so this goes round once at most (3.9)
    let asked: boolean | undefined, binds: boolean | undefined;
    for (;;) {
      if (this.stopped || m.quarantined) return;
      if (p.cut) {
        p.cut = undefined;
        for (const k of p.unit) m.unknown.add(k);
        this.hear(p, undefined, true);
        this.free(p);
      }
      if (p.busy && p.handing) return;
      let { D, r6 } = this.readFor(x);
      this.checkX(x, D);
      // a unit in flight that a step settled since (a lazy receipt, a timeout): its settlement is committed, and the
      // next unit may go (the transport's late answer is then for an earlier hand-off, and changes nothing: once that unit is handed, `fenced` neither)
      if (p.busy) {
        const live = new Map((D.state?.man.live ?? []).map((e) => [e.key, e]));
        if (p.unit.some((k) => { const e = live.get(k); return e?.kind === "outbox" && e.status === "unsettled"; })) return;
        p.busy = false;
        p.told = p.token;
        p.token = ++this.tokens;
        this.end(p);
      }
      let u = this.headUnit(D, qk)!; // (the one name of the unit: it is let go below)
      if (!u) { this.leave(x, p); return; }
      // 11.5: a unit its receiver deferred waits for the host's release (the instant the receiver asked for), as one whose
      // outcome is unknown does for its pause, which a step's own hand-off need not; a hold of a unit no longer at the
      // head (settled since) holds nothing
      if (p.hold !== undefined) {
        if (!u.keys.some((k) => p.hold!.keys.includes(k))) p.hold = undefined;
        else if (step === undefined || p.token > step || !p.hold.steps) return;
      }
      // the unit handed last, or what is left of it: a step may have settled a part of it since (a lazy receipt). Each
      // earlier attempt of these entries was one of that unit, so what was heard of its attempts (`heard`) is theirs
      const rest = p.unit.some((k) => u.keys.includes(k));
      if (rest && p.heard?.unit === p.unit.join()) p.heard.unit = u.keys.join();
      // (one an earlier run may have handed is noted by its entries, at the restart: the next of the queue is none)
      const again = rest || u.keys.some((k) => m.unknown.has(k));
      // (its last unit is settled, so that attempt is over, as one of a queue with nothing left (`leave`): said now, since the host, asked below, may throw before the next is handed)
      if (!rest && p.unit.length) { p.unit = []; p.h = undefined; this.over(p); }
      // (its receiver has answered, and only the settlement found no room: that one is made now, as it was as the answer came)
      if (p.late?.token === p.token) {
        if (this.holding(x)) return;
        const { token, how, from, seen, bare } = p.late;
        s.by = p;
        s.token = token;
        s.handed = true;
        p.busy = true;
        p.late = p.full = undefined;
        D = u = null as never;
        yield* this.settleSteps(x, p, token, how, from, seen, bare, s);
        return;
      }
      // PUBLISH line 3 (4.7, Q16): a unit that may have been handed before is, to a receiver that acts on copies, a copy
      // of each of its messages; they are counted against the port's `dup` budgets by a commit before the hand-off, so
      // that no copy is handed uncounted, even across a crash. That commit needs the window: a wake nested in a step
      // hands nothing then (the step's own publishers run after it)
      // Q16, the owner's choice: by default every receiver is counted but a VIZ peer, one that answered a hand-off on
      // the port with its fencing headers; one not heard from yet is counted (4.7). A unit handed again goes uncounted
      // only when every receiver its earlier attempts reached is known to be one VIZ store (the port's learned peer,
      // `peers`; where none is learned yet, the store that answered each of them: a deferral or a 403 of the unit itself
      // takes nothing, so it learns no peer), which acts on no copy. After an attempt with no such answer (`unknown`
      // without the headers, a transport that threw, no answer before a restart) the receiver may be another, outside
      // VIZ, that took the unit: it is counted
      const peer = own(this.payloadOf(D).peers, u.queue.port);
      // the one rule: uncounted only when every earlier attempt of the unit was handed by this run and answered with that
      // store's fencing headers (`heard`); a unit handed by an earlier run had attempts this run never heard
      if (p.heard?.unit !== u.keys.join()) p.heard = { unit: u.keys.join(), ok: !again };
      const learned = p.heard.ok && p.heard.store !== undefined && (peer === undefined || p.heard.store === peer);
      const at = m.expect, turn = p.token;
      // (F9', 9.7: a broker's adapter applies an answer to the delivery that it names, so the same one again acts on nothing)
      const count = again && !u.entries.every((e) => this.absorbed(e, u)) && (asked ??= !!(this.opts.copies ? this.opts.copies(u.queue) : !learned));
      // (asked before anything is reserved, as `copies` is: one that throws leaves the publisher free, and x owed)
      binds ??= this.opts.binds?.(u.queue.port) === true;
      // (the host may have taken an entry from `copies` or `binds`. One that handed a unit of this queue has done this
      // publisher's work, and what its answer leaves is the next wake's; after a commit this read is of the past: line 1
      // again, with the answers the host gave, which are of the queue's receiver and not of the unit)
      if (this.stopped || m.quarantined || p.token !== turn) return;
      if (m.expect !== at) continue;
      if (count && this.holding(x)) return;
      // the attempt is reserved before the count and π1: a wake nested there finds the publisher busy, and hands nothing
      p.busy = true;
      p.unit = u.keys;
      // (what turned the attempts before away is kept whole: it is judged when the unit is settled)
      p.away = rest ? lastAway(p) ?? null : p.unsent?.keys.some((k) => u.keys.includes(k)) ? p.unsent.away : undefined;
      p.unsent = undefined;
      p.binds = binds;
      p.token = ++this.tokens;
      p.handing = true;
      p.h = undefined;
      p.answer = undefined;
      p.from = undefined;
      p.seen = undefined;
      p.bare = undefined;
      p.past = undefined;
      p.told = undefined;
      p.late = p.full = undefined;
      s.by = p;
      const token = s.token = p.token;
      const errs: HostErrors = { first: null, x };
      if (count) {
        const had = p.counted, n: { done?: PendingBreach | null } = {};
        if (had && u.keys.every((k) => had.keys.includes(k))) n.done = null; // counted already for this hand-off
        else try { yield* this.countSteps(n, x, D, r6, p, u); } catch (e) {
          // the store or the clock threw: nothing was handed, and the publisher is free. The unit is still one that may
          // have been handed before: counted again at the next wake, unless the count was committed (`n.done`: what
          // threw came after it), which then stands for the next hand-off, its breach owed as any committed one (rule O)
          p.counted = n.done === undefined ? undefined : { keys: [...u.keys] };
          this.free(p);
          if (p.full) return; // (it waits for the disk)
          throw e;
        }
        const done = n.done!;
        p.counted = { keys: [...u.keys] };
        if (done) this.guard(errs, () => this.reportCommitted(x, done));
        if (done) {
          // the report ran the host's onBreach, which may have taken steps on x: line 1 again. What is left of the unit is
          // handed, its copies counted already; with nothing left of it, the publisher goes on with the queue
          const was = u.keys;
          u = null as never;
          try {
            if (!this.stopped && !m.quarantined) { D = this.readFor(x).D; this.checkX(x, D); u = this.headUnit(D, qk)!; }
          } catch (e) { this.free(p); this.keep(errs, e); this.rethrow(errs); return; }
          if (!u || !u.keys.some((k) => was.includes(k))) {
            p.counted = undefined;
            this.free(p);
            s.handed = true; // (the publisher that goes on says for itself)
            s.more = { step };
            this.rethrow(errs);
            return;
          }
          if (p.heard.unit === was.join()) p.heard.unit = u.keys.join();
          p.unit = u.keys;
        }
      }
      yield "pi1";
      // (OU: with `steps`, the operator may have settled the unit there: it is not handed, and the queue goes on)
      if (p.token !== token) {
        p.counted = undefined;
        this.free(p);
        s.handed = true;
        s.more = { step };
        this.rethrow(errs);
        return;
      }
      // R3: the echo of the receiving store's generation the instance holds (none before it took an answer on the port)
      let P = this.payloadOf(D);
      const to = own(P.peers, u.queue.port), echo = to === undefined ? undefined : own(P.fence, to);
      const h: HandOff = {
        entity: x, queue: u.queue, messages: u.entries.map(messageOf), keys: [...u.keys], unit: unitName(this.sid, u.entries), generation: this.g, store: this.sid, again,
        ...(to !== undefined && echo !== undefined ? { echo: { store: to, generation: echo } } : {}),
        ...(to !== undefined ? { peer: to } : {}),
        ...(this.binding(P, u.queue.port, binds) ? { bound: true as const } : {}),
        ...(p.away ? { away: { ...p.away, seen: p.away.seen.map((a) => ({ ...a })) } } : {}),
        live: () => this.goesOn(x, p, token),
        hold: (steps = false) => (p.token === token ? this.holdUnit(p, h.keys, steps) : () => {}),
        done: (how, from, seen, bare) => { if (p.token === token) p.got = token; try { this.answered(x, p, token, how, from, seen, bare); } catch (e) { if (!p.handing) { if (p.busy && p.token === token) p.cut = true; this.cutAnswer(x, p, token, e); } throw e; } }, // (one that waits for the check after its hand-off is heard there)
      };
      // (the messages of a unit are of one step, so of one request)
      const reader = m.answered?.get(u.keys[0]);
      if (reader && !reader.unread) inAnswer.set(h, reader);
      p.h = h;
      p.hold = undefined;
      p.counted = undefined;
      p.first = again ? undefined : true;
      // a transport that throws may have sent the unit or not: unless it answered first, the outcome is unknown (the
      // unit stays in flight, the publisher is freed, and the unit is handed again at the next wake); its error is
      // thrown once the attempt is settled (rule H: the transport's error is the first of this attempt, before an
      // onUnknown's; a peer's own stop or store breach thrown through a transport is a host error, not this run's)
      let threw = false;
      const keys = u.keys;
      s.handed = true;
      this.guard(errs, () => this.effect(x, "handoff", keys, () => { try { this.opts.transport?.(h); s.given = true; } catch (e) { threw = true; throw e; } }));
      // (something was thrown before the transport was called: no answer comes. A stop and a quarantine hand nothing on purpose)
      if (!s.given && !this.stopped && !m.quarantined) threw = true;
      for (const k of keys) { m.handed.add(k); m.effects.push(k); }
      yield "pi2";
      // line 5: the check after every send. (OU: once a command given from the hand-off itself has settled the unit, the
      // attempt is over: what the transport answered, or threw, says nothing of a unit in flight)
      const open = () => p.token === token;
      // (what was read for the hand-off is let go before x is read again, and is not held while the unit is in flight)
      D = P = u = null as never;
      try { this.checkX(x, this.readOf(x)); } catch (e) {
        // the store threw at the read: the unit was handed. An answer still to come settles it; one that came already is
        // not settled, so the outcome is unknown, and the publisher is free: the attempt is heard as any other (Q16), and
        // reported `unknown` (its error after the store's, rule H)
        p.handing = false;
        const over = open() && (p.got === token || threw);
        if (over) {
          for (const k of keys) m.unknown.add(k);
          this.hear(p, p.from, p.bare ?? p.from === undefined);
          this.free(p);
        } else if (open()) s.waits = true;
        else p.busy = false; // (the attempt was over by then, by the operator or as the transport was told: no answer is to come)
        this.keep(errs, e);
        if (over) this.guard(errs, () => this.askAgain(x, p, h, token));
        this.rethrow(errs);
        return;
      }
      p.handing = false;
      if (!open()) { // (the publisher finds its unit settled, and goes on with the queue)
        p.busy = false;
        // (or it is in flight still: the store could not be read after a commit that threw (`goesOn`). The instance is owed then, and its next entry hands the unit again)
        if (!keys.some((k) => m.unknown.has(k))) s.more = { step };
        this.rethrow(errs);
        return;
      }
      // (an answer that an error cut before it was kept, and whose transport kept the error: it is not known)
      const how = p.answer ?? (threw || p.got === token ? "unknown" : undefined), from = p.from, seen = p.seen, bare = p.bare;
      if (how === undefined) { // line 6: wait for the transport
        s.waits = true;
        // (it was told within the hand-off that the attempt is over, or waits to be told: it may give no answer, so the queue goes on here)
        if (p.told === token || p.past && h.ended) s.more = { step };
        this.rethrow(errs);
        return;
      }
      p.answer = undefined;
      p.from = undefined;
      p.seen = undefined;
      p.bare = undefined;
      yield* this.guardSteps(errs, this.settleSteps(x, p, token, how, from, seen, bare, s));
      this.rethrow(errs);
      return;
    }
  }

  /** Q16: what the answer to the attempt of `p`'s unit says of its receiver. An attempt answered without fencing headers,
   *  or with another store's, or not answered, leaves its unit unvouched for (the answer that decided it judged by its
   *  own headers, `bare`: with `lost`, the last try's, not an earlier one's `from`) */
  private hear(p: Pub, from: Peer | undefined, bare: boolean): void {
    if (p.heard?.unit !== p.unit.join() || !p.heard.ok) return;
    if (!from || bare || (p.heard.store !== undefined && p.heard.store !== from.store)) p.heard.ok = false;
    else p.heard.store = from.store;
  }

  /** 11.5: holds the unit `keys` of the publisher `p` until the function returned is called (with `steps`, or until a step
   *  taken hands it) */
  private holdUnit(p: Pub, keys: RecordKey[], steps = false): () => void {
    const hold = { keys: [...keys], steps };
    p.hold = hold;
    return () => { if (p.hold === hold) p.hold = undefined; };
  }

  /** Rule O on a full disk (3.9; log-proof.md 6): what the unit of `p` has to have written, that its receiver has answered or that a copy goes out, waits in the line of the steps that the disk had no room for, and is tried in its
   *  turn there. The unit is held meanwhile: no wake hands it, or asks the disk, and a step taken does. (Its place first: were its hold made and its place not, nobody would have the unit) */
  private inLine(x: string, p: Pub): void {
    const who = this.nameOf(x, "queue", p.qk), line: Pub["line"] = { who, free: () => {} };
    this.reader!.waits(who, () => {
      line.free();
      p.full = undefined;
      this.alone(x, who, `what '${x}' has to write of a message on '${p.queue.port}'`, () => { this.drive(x, this.publishSteps(x, p.qk)); return { outcome: "deferred", events: [], sent: [] }; });
    });
    p.line = line;
    line.free = this.holdUnit(p, p.unit, true);
    p.full = true;
  }

  /** reports the unit of `h`, the attempt `token` of `p`, as one whose outcome is unknown: the host, or the adapter, hands it again */
  private askAgain(x: string, p: Pub, h: HandOff, token: number): void {
    this.opts.onUnknown?.(x, h);
    p.asked = token;
  }

  /** `e` cut the answer to the attempt `token` of `p`: what is owed then. (Who calls it has marked the publisher, `cut`, by an assignment: where this call fails too, the next wake or step of x hands the unit again.) An error of the runtime itself may come after the publisher was let go and before the next try of its unit was asked for: nobody
   *  has the unit then, so x is owed it (rule O) */
  private cutAnswer(x: string, p: Pub, token: number, e: unknown): void {
    if (p.token !== token || !p.busy && p.asked === token) return;
    if (ownError(e) && !this.owing(x)) this.owe(x);
  }

  /** frees the publisher `p`, for the attempt that holds it: while one is counted or handed (`handing`), no other takes it */
  private free(p: Pub): void {
    p.busy = false;
    p.handing = false;
  }
  /** OU: ends the last attempt of `p`, its unit settled: no answer to it is one any more, and it is live no more. While it is
   *  counted or handed, its publisher goes on from there, and frees `p` */
  private over(p: Pub): void {
    if (p.line) { p.line.free(); this.logs!.run.gone(p.line.who); p.line = undefined; }
    p.token = ++this.tokens;
    if (!p.handing) this.free(p);
    this.end(p);
  }
  /** `HandOff.live` of the attempt `token` of `p`. After a commit that threw, a read of the store tells whether it was applied: a
   *  store still at the commit this run expects did not apply it (SA1: all of it or nothing, and the call has ended), and the attempt
   *  goes on as if the commit had not been tried. Otherwise the attempt is over, its outcome unknown: x is owed, and its next entry reads the store.
   *  One whose unit is settled is over too: no try of it is to come, and its publisher is let go, in a turn of its own. (The transport may ask from anywhere: within an entry, a window
   *  or a settlement, which go on with that publisher. So the question changes nothing for them) */
  private goesOn(x: string, p: Pub, token: number): boolean {
    const m = this.mem(x);
    if (this.stopped || m.quarantined || p.token !== token) return false;
    if (p.told === token) return false;
    if (p.past) {
      setImmediate(() => { if (p.token === token) this.leave(x, p); });
      p.told = token; // (after it: where that turn could not be asked for, the next question asks for it)
      return false;
    }
    if (!m.doubt) return true;
    try { if ((this.store.read(x).state?.c ?? null) === m.expect) { m.doubt = false; return true; } } catch { /* not readable: not known */ }
    for (const k of p.unit) m.unknown.add(k);
    this.hear(p, undefined, true);
    this.over(p);
    return false;
  }
  /** tells the transport of `p`'s last attempt that it is over (`HandOff.ended`), once the entry that ended it has returned, in a turn of the event loop
   *  of its own (a `wake` there may hand the unit to an attempt that ends too, and in microtasks nothing else would run between): what the transport enters there is an entry of its own, which finds no publisher half freed, no window held and no stop or breach half
   *  written (rule O), and what it throws is no error of an entry (rule H) */
  private end(p: Pub): void {
    const h = p.h;
    if (h?.ended) setImmediate(() => {
      const { ended } = h;
      h.ended = undefined;
      const threw = (e: unknown) => { giveNotice(this.opts, () => `a hand-off of '${h.entity}' on '${h.queue.port}': the transport's own 'ended' threw: ${say(e)}`); };
      // (one that is `async` throws by the promise it returns)
      try { Promise.resolve(ended?.call(h)).catch(threw); } catch (e) { threw(e); }
    });
  }
  /** the same for every queue of `x`, or of every instance */
  private endAll(x?: string): void {
    for (const [y, m] of this.mems) if (x === undefined || y === x) for (const p of m.pubs.values()) this.end(p);
  }

  /**
   * PUBLISH line 3 (4.7): the copies of a unit handed again, `u` of the publisher `p`, counted against its port's `dup`
   * budgets by an observation commit in the window, before the hand-off. The copies of one unit beyond the budget are one
   * finding, with an id of its own (durable-op6.md 11.5): the first count beyond records the breach, unless it is pending
   * already; every count's trace names it. `s.done` is that breach once the commit is made, to report once the window is
   * released (null: none, within the budget, or one this run reported), also when the check after the commit throws.
   */
  private *countSteps(s: { done?: PendingBreach | null }, x: string, D: Snapshot, r6: { outside: (q: Queue) => boolean; fenced: readonly number[]; stopped: ReadonlySet<number> }, p: Pub, u: { keys: RecordKey[]; entries: OutboxEntry[]; queue: Queue }): Gen<void> {
    const m = this.mem(x), at = m.expect, port = u.queue.port, counted = u.entries.filter((e) => !this.absorbed(e, u)).map((e) => ({ key: outboxKey(e.v, e.c, e.j), id: messageOf(e).id })), ids = counted.map((e) => e.id), unit = unitName(this.sid, u.entries);
    const release = this.enter(x);
    let found: PendingBreach | null = null;
    try {
      const P = this.payloadOf(D);
      const mon = json(P.mon);
      const missed = this.spend(mon, port, ids.length), broker = this.fromBroker(port);
      // Theorem 1' (a): a message that goes alone, handed again while a later one of its step waits, comes before that one, and the model's copies come after all of them
      const out = this.waitsBehind(D, u) && !this.inner.sem.ports.find((p) => p.name === port)!.contract.orderNone;
      // (one id, one text: neither says how many copies there were, or what is left of the unit, which each count's trace does)
      const cure = broker ? ". Where the adapter of the port ignores a message whose Message-Id it has taken, the option 'copies' says so, and no copy is counted (a 'dup' budget on the port would be one of its deliveries too)" : "";
      const breach = out ? [`the unit ${unit}, which may have been handed before, is handed again on '${port}' while a later message of the same step waits${missed ? ", and beyond the port's dup budget" : ""}: if it was, this is a copy out of place, which no run of the model has there, whatever the port's dup budget (Theorem 1')${cure}`] : missed ? [`the unit ${unit}, which may have been handed before, is handed again on '${port}', beyond the port's dup budget (Theorem 1': the runtime counts as copies every such unit that it hands to a receiver that may act on copies)${cure}`] : [];
      const id = out ? findingId(x, port, u.queue.conv ?? null, [unit], missed ? "a copy out of place, beyond the budget" : "a copy out of place") : missed ? findingId(x, port, u.queue.conv ?? null, [unit], "copies beyond the budget") : undefined, had = P.breaches.find((e) => e.id === id);
      if (id !== undefined && !m.reported.has(id)) found = had ?? { id, breach };
      // the commit record's trace entry names the copies it counted (the audit of Q16's count), and the finding of those
      // beyond the budget
      yield* this.commitSteps(x, D, r6, P, P.inst, { step: "observation", owes: true, pub: p, breach: found && !had ? breach : [], ...(id !== undefined ? { id } : {}), mon, entry: { kind: "observation", counted, ...(id !== undefined ? { beyond: { id, copies: missed } } : {}) } });
    } finally {
      // (the expectation moves when the commit is answered ok, to its id)
      if (m.expect !== at && m.expect) s.done = found;
      release();
    }
  }

  /**
   * OU (durable-op6.md 11.5): the settlement of the head unit of a queue on the operator's word, in the place of PUBLISH
   * line 7. One commit in the window, as an answer's, but no answer of a receiver: no fence raised, no peer learned or
   * forgotten, and R4's hold stays with the entries until the stop records lift it (they are settled as a lazy receipt
   * settles them, `settledBy`). Before the log line and the commit, nothing is changed.
   */
  private *operatorSteps(x: string, o: UnitSettlement): Gen<void> {
    const { unit, as, reason } = o, at = o.at ?? new Date().toISOString();
    if (as !== "taken" && as !== "lost") throw new Error(`settleUnit: a unit is settled as 'taken' or 'lost', not ${String(as)}`);
    if (typeof reason !== "string" || !reason.trim()) throw new Error("settleUnit: a reason is required (it is logged and kept in the settlement's trace)");
    this.alive(x);
    const m = this.mem(x), errs: HostErrors = { first: null, x };
    const [release, cap, waited] = this.entered(x);
    let c: CommitId | null = null, qk = "", checked = false, failed = false, refusal: { e: unknown } | null = null, before: Mem["expect"] = null, of: { p: Pub; its: boolean } | undefined;
    try {
      // (a stop record the operator wrote just before, listed whatever the store was asked before)
      if (as === "lost") m.listed = false;
      const { D, r6 } = this.readFor(x);
      this.checkX(x, D);
      checked = true;
      const heads = this.queuesOf(D).map((q) => ({ q, u: this.headUnit(D, q)! })), idsOf = (u: { entries: OutboxEntry[] }) => u.entries.map((e) => messageOf(e).id);
      const [found, twin] = heads.filter(({ u }) => unitName(this.sid, u.entries) === unit);
      const stray = found ? undefined : this.strayOf(D, unit), head = found ?? stray;
      // (no run hands a message but from its entry)
      if (stray && as === "taken") throw new Error(plain(`settleUnit: the message '${unit}' of '${x}' on '${stray.u.queue.port}' has no entry in the outbox: no run handed it to a receiver, so it is settled as 'lost'; nothing is changed`));
      if (!head) throw new Error(plain(`settleUnit: ${unit} is not the unit at the head of a queue of '${x}' (\`HandOff.unit\` is a unit's name); ${heads.map(({ u }) => `${unitName(this.sid, u.entries)} (${idsOf(u).join(", ")}) is, on '${u.queue.port}'`).join("; ") || "no queue of it holds one"}; nothing is changed`));
      // (two queues of one commit whose hashes collide: which of them the operator means is not known)
      if (twin) throw new Error(plain(`settleUnit: ${unit} names two units, one of '${head.u.queue.port}' (${idsOf(head.u).join(", ")}) and one of '${twin.u.queue.port}' (${idsOf(twin.u).join(", ")}): which is meant is not known; nothing is changed`));
      const { q, u } = head, port = u.queue.port, ids = stray ? [unit] : idsOf(u), named = `the unit ${unit} (${ids.join(", ")}) of '${x}' on '${port}'`;
      const runs = as === "lost" ? [...new Set(u.keys.flatMap((k) => mayAct({ read: D, r6 }, k, this.g)))].sort((a, b) => a - b) : [];
      if (runs.length) throw new Error(plain(`settleUnit: ${named} is not settled lost while run ${runs.join(", run ")}, which has no stop record, may still hand it, as far as the store still shows (O3; of a unit whose commit record was released, every earlier run may): once its process has ended, operatorStop writes the record; nothing is changed`));
      const P = this.payloadOf(D), p = this.pub(x, q), turn = p.token, its = p.unit.some((k) => u.keys.includes(k)), under = p.busy && its && p.h !== undefined;
      if (this.agedPorts.size) this.agedSafe(x, P);
      this.importFrom(x, D, P, true);
      for (const e of u.entries) { const s = messageOf(e); this.inner.settle(x, s.port, s.ref ?? s.id, as); }
      if (stray) this.inner.settle(x, port, unit, as);
      // logged first: a settlement the store has is never missing from the log
      hear(o.log(`OU: the operator asserts that ${named} ${as === "taken" ? "was taken by its receiver" : "was taken by no receiver, and will be by none"}, and settles it ${as}${under ? ", a hand-off of it under way" : ""} (${reason}; ${at})`), rejected("log", []));
      // (a callback of the host, the log or one the commit calls, took an entry that handed it: the operator's word is of before that
      // hand-off, and the line has none of it)
      const still = () => {
        if (p.token !== turn) throw new Error(plain(`settleUnit: ${named} was handed while the command ran; nothing is changed: the command is given again once what its receiver did is known`));
      };
      qk = q;
      before = m.expect;
      of = { p, its };
      c = yield* this.commitSteps(x, D, r6, P, this.inner.exportInstance(x), { step: "settlement", owes: true, losses: cap.losses, breach: [...cap.breach], still, entry: { kind: "settlement", settles: { queue: u.queue as unknown as Json, keys: u.keys, ids: stray ? [unit] : u.entries.map((e) => { const s = messageOf(e); return s.ref ?? s.id; }), how: as, operator: { unit, reason, at } } } });
    } catch (e) {
      if (!checked || this.cutsEntry(e, x)) throw e; // (as in a tick)
      this.frame?.kept.push(e);
      refusal = { e };
    } finally {
      try { failed = release(); } finally { this.inner.toWaiting(x, waited); } // (until the host is asked for them, below)
      // (the expectation moved: the settlement is committed, whatever threw after it)
      if (of && m.expect !== before) {
        this.operatorUnits[as]++;
        // the unit's last attempt writes no further try, one its transport has answered or thrown from included (it may go on trying),
        // and an answer to it is one of an earlier attempt
        if (of.its) this.over(of.p);
      }
    }
    if (c) this.guard(errs, () => {
      this.arm(x, m, cap.sched, (e) => { this.keep(errs, e); });
      if (cap.breach.length) this.reportCommitted(x, { id: c!, breach: cap.breach });
    });
    // the next unit; then, as after any entry, what x owes and the settlements that waited for the window
    if (c && !this.owing(x)) yield* this.guardSteps(errs, this.publishSteps(x, qk));
    yield* this.guardSteps(errs, this.restSteps(x, failed));
    const cut = refusal as { e: unknown } | null;
    if (cut) throw cut.e;
    this.rethrow(errs, c && cap.breach.length ? { x, id: c, breach: cap.breach } : undefined);
  }

  /** durable-op6.md 11.2, the one rule, at the hand-off and at the settlement: the learned VIZ peer that binds `port`, if
   *  any: where the transport says that a learned peer binds (`binds`), and unless this one was learned from an answer
   *  taken as it came (under "none"). One of which the store does not say how it was learned binds: a wait, not a loss */
  private binding(P: Payload, port: string, binds = this.opts.binds?.(port) === true): string | undefined {
    return own(P.verified, port) !== false && binds ? own(P.peers, port) : undefined;
  }

  /** whether an answer to the attempt `token` of `p` is heard: not one to an attempt that is over, but that its receiver refused this run as fenced: a request may
   *  have been on its way when its transport was told */
  private hears(p: Pub, token: number, how: Answer): boolean {
    return p.token === token && p.busy || p.told === token && p.said !== token && how === "fenced";
  }

  /** the transport's answer for the unit handed with `token` */
  private answered(x: string, p: Pub, token: number, how: Answer, from?: Peer, seen?: Peer[], bare?: boolean): void {
    if (this.stopped || !this.hears(p, token, how)) return; // an answer to a hand-off of an earlier attempt
    // the answering run, kept as the transport gave it (a copy: the transport's object is the host's)
    const copy = (a: Peer | undefined): Peer | undefined => {
      if (!a || typeof a.store !== "string" || !Number.isSafeInteger(a.generation)) return undefined;
      const { store, generation, verified } = a;
      return { store, generation, ...(typeof verified === "boolean" ? { verified } : {}) };
    };
    const by = copy(from);
    const also = Array.isArray(seen) ? seen.flatMap((a) => { const c = copy(a); return c ? [c] : []; }) : [];
    // whether the deciding answer carried no verified fencing headers: the transport's word, else no `from`
    const nak = typeof bare === "boolean" ? bare : by === undefined;
    if (p.handing) { p.answer = how; p.from = by; p.seen = also; p.bare = nak; return; } // the check after the hand-off comes first
    const go = () => this.settleSteps(x, p, token, how, by, also, nak);
    if (this.holding(x)) { // the instance's window is held: the settlement waits for it
      if (!this.waiting.has(x)) this.waiting.set(x, []);
      this.waiting.get(x)!.push({ p, token, go });
      return;
    }
    this.drive(x, go());
  }

  /**
   * PUBLISH lines 6 to 8: the settlement of the unit, `settlement`. When the store or the clock throws before its commit,
   * the unit stays unsettled and its publisher is free: reported `unknown`, it is handed again at the next wake, and no
   * later `lost` settles it (D-FT-1), unless this answer was a `lost` judged to be one (R3, 11.2: before that, it may be
   * the answer of a stale run, which is no answer). The error is thrown then (rule H).
   */
  private *settleSteps(x: string, p: Pub, token: number, how: Answer, from?: Peer, seen: Peer[] = [], bare = from === undefined, on?: Publishing): Gen<void> {
    const { h } = p, m = this.mem(x), errs: HostErrors = { first: null, x }, s: Settling = { errs };
    try { yield* this.settlement(s, x, p, token, how, from, seen, bare, on); } catch (e) {
      const mine = p.token === token && p.busy;
      // (the expectation moved from the commit its check read: the settlement was committed, and what threw came after)
      const committed = s.at !== undefined && m.expect !== s.at;
      // (the disk had no room for it: the answer is kept, and its settlement made again, which hands nothing. That is a wait and no error, and nobody is asked for the next try of the unit)
      if (mine && !committed && p.full) {
        p.late = { token, how, from, seen, bare };
        this.free(p);
        yield* this.drainWaiting(x);
        return;
      }
      if (mine) {
        if (!committed && !(how === "lost" && s.judged)) for (const k of p.unit) m.unknown.add(k);
        this.free(p);
      }
      this.keep(errs, e);
      // (an error of the runtime itself may cut the asking too, where one of the host cut the settlement before it: the rule is asked for each)
      if (mine && !committed && h) try { this.askAgain(x, p, h, token); } catch (o) { this.cutAnswer(x, p, token, o); this.keep(errs, o); }
      // (an error of the host before the commit, an onUnknown that threw: what x owes is given all the same, below)
      if (committed || this.frame!.own.has(e)) this.rethrow(errs);
    }
    // (an answer that settles nothing, of an attempt whose unit was settled before it came: no later one is to be made)
    if (p.past && !p.busy) this.leave(x, p);
    // rule O: a settlement that read and checked x and leaves its unit to a later wake (its outcome unknown) arms and
    // reports what x owes; the units, and the mark, are that wake's
    // (rule H: its errors, and a payment's own, cut no answer that came for another queue while this one had the window)
    if (s.at !== undefined) this.guard(errs, () => { this.pay(x, (e) => { this.keep(errs, e); }); });
    yield* this.guardSteps(errs, this.drainWaiting(x));
    this.rethrow(errs);
  }
  /** the settlement commit of the unit (rule 2 or 6), then the next unit; `s` says how far it went */
  private *settlement(s: Settling, x: string, p: Pub, token: number, given: Answer, from: Peer | undefined, seen: Peer[], bare: boolean, on?: Publishing): Gen<void> {
    if (this.stopped || !this.hears(p, token, given)) return;
    const m = this.mem(x);
    if (m.quarantined) return;
    p.said = token;
    if (given === "unsent") {
      // (3.5) nothing left this run. Of a unit that no earlier attempt can have sent, the next hand-off is the first; of another, what was counted for this one stands
      p.busy = false;
      if (p.first) { p.unsent = { keys: p.unit, away: lastAway(p) ?? (p.away && null) }; p.unit = []; p.heard = undefined; } else p.counted = { keys: [...p.unit] };
      if (p.h) this.askAgain(x, p, p.h, token);
      return;
    }
    // F9': an answer that its broker cannot apply, as it does not have the message any more, was taken as far as the queue is concerned
    const absent = given === "absent";
    let how = absent ? "taken" as const : given === "kept" ? "lost" as const : given;
    this.hear(p, from, bare);
    const words = p.h?.words, turned = p.h?.rejected, unread = p.h?.unread;
    // R3 first: a `fenced` or `deferred` answer of a run of the receiver at a generation below the one this instance
    // has taken of it is no answer (a stale run gave it): it stops and holds nothing, and the unit's outcome is unknown
    if ((how === "fenced" || how === "deferred") && from) {
      const had = own(this.payloadOf(this.readOf(x)).fence, from.store);
      if (had !== undefined && from.generation < had) {
        if (how === "fenced") giveNotice(this.opts, `a hand-off of '${x}' on '${p.queue.port}' was refused as fenced by a stale run of its receiver (generation ${from.generation} of store '${from.store}', of which ${had} was taken)${p.h?.words ? `: ${p.h.words}` : ""}; it is no answer (R3): this run goes on, and ${p.past || p.told === token ? "the unit, settled since, is not" : "the unit is"} handed again`);
        // (the host may have taken a step from the notice that settled the unit, and handed the next)
        if (this.stopped || m.quarantined || p.token !== token || !p.busy) return;
        how = "unknown";
      }
    }
    if (how === "deferred") {
      // durable-op6.md 11.5: a VIZ receiver deferred the unit (a 503), or could not authenticate this sender (a 403
      // `runtime.peer_unauthenticated`): it is neither taken nor lost. It stays in flight, outside the transport's
      // tries, and is handed again once the host releases it; nothing is committed. The attempt entered `heard` above
      // as any answer with the peer's fencing headers does (Q16's one rule, 4.7: it vouches for this attempt only)
      p.busy = false;
      const tell = this.opts.onDeferred;
      if (p.h && tell) {
        const release = this.holdUnit(p, p.unit);
        try { tell.call(this.opts, x, p.h, release); } catch (e) { release(); throw e; }
        p.asked = token;
      }
      return;
    }
    if (how === "fenced") {
      // durable-op6.md 2.4, PUBLISH line 6: the receiver holds a higher generation of this store, so this run is fenced
      // (the stop flag first, so that no entry the host makes from the notice acts; the notice also when the stop record
      // cannot be written: the operator is told the fence whatever the store does)
      try { this.stopRun(`a receiver of '${x}' on '${p.queue.port}' refused generation ${this.g} ${REFUSED}`); } finally {
        giveNotice(this.opts, `a hand-off of '${x}' on '${p.queue.port}' was refused as fenced by its receiver${from ? ` (store '${from.store}')` : ""}${p.h?.words ? `: ${p.h.words}` : ""}; this run stops (R3)`);
      }
      throw new RunStopped(`a hand-off of '${x}' answered fenced by its receiver (R3)`);
    }
    if (how === "unknown") {
      // roadmap-1.0.md Q3: the outcome is not known; the unit stays in flight, reported `unknown`, and is handed again
      // at the next wake (never settled `lost`)
      for (const k of p.unit) m.unknown.add(k);
      p.busy = false;
      if (p.h) this.askAgain(x, p, p.h, token);
      return;
    }
    const [release, cap, waited] = this.entered(x);
    let c: CommitId | null = null;
    let unknown = false;
    let late: string | undefined;
    try {
      const { D, r6 } = this.readFor(x);
      this.checkX(x, D);
      s.at = m.expect;
      const live = new Map((D.state?.man.live ?? []).map((e) => [e.key, e]));
      const open = p.unit.filter((k) => { const e = live.get(k); return e?.kind === "outbox" && e.status === "unsettled"; });
      // D-FT-1: a `lost` answer says only that this attempt was never written. It settles the unit only when no other
      // attempt may have reached the receiver: not after an attempt of this run answered `unknown`, nor for a unit an
      // earlier run may have handed (`m.unknown` has both, the second whatever lifted its hold); not for a held unit
      // (R4, O3); not after a takeover, before this run's first commit on x (the read's state record is of a lower
      // generation, whose run may have handed it: this commit would hold it, R4). Otherwise its outcome is unknown: it
      // stays unsettled, is reported so, and is handed again at the next wake
      const st = D.state, head = st ? D.records.get(commitKey(st.v, st.c)) : undefined;
      const lower = head?.kind === "commit" && head.gen < this.g;
      const P = this.payloadOf(D);
      // R3: an answer of a store at a generation below the one this instance has taken of it is no answer: a stale run
      // of the receiver gave it, and a newer one may have taken the unit or not; its outcome is unknown (a later `lost`
      // does not settle it either), and it is handed again
      // (with `lost`, the earlier tries' answering runs too: an answer that is no answer cannot show the unit was not
      // taken; with `taken`, the answer that took it decides)
      const stale = (a: Peer) => { const had = own(P.fence, a.store); return had !== undefined && a.generation < had; };
      // durable-op6.md 11.2: where a learned VIZ peer binds the port (`binding`), an answer without the peer's verified
      // fencing headers is no answer. The transport judged this when the hand-off started (`bound`); the answer that
      // decided this one (the last try's, with `lost`: `bare`, its own headers, not `from`, an earlier try's), without
      // them, to a hand-off made before the port was bound (another conversation's settlement on it since learned the
      // peer, or marked it verified) is no answer either: it settles nothing and forgets no peer, and it is reported
      const learnt = this.binding(P, p.queue.port);
      const unbound = bare && p.h?.bound !== true && learnt !== undefined;
      // (reported whichever rule makes the outcome unknown: R3 for an earlier try's stale answer, or this binding)
      const lateOf = () => `a hand-off of '${x}' on '${p.queue.port}' got an answer (${how}) without verified fencing headers, settled after the port was bound to its VIZ peer '${learnt}', learned since the hand-off started, or first verified since: it asserts nothing; its outcome is unknown, and it is handed again`;
      if (open.length && [...(from ? [from] : []), ...(how === "lost" ? seen : [])].some(stale)) {
        for (const k of open) m.unknown.add(k);
        p.busy = false;
        unknown = true;
        if (unbound) late = lateOf();
      } else if (open.length && unbound) {
        for (const k of open) m.unknown.add(k);
        p.busy = false;
        unknown = true;
        late = lateOf();
      } else if (how === "lost" && given !== "kept" && open.length && (lower || open.some((k) => live.get(k)?.held !== undefined || m.unknown.has(k)))) {
        p.busy = false;
        unknown = true; // reported once the window is released: the host may wake the publisher from it
      } else if (open.length) {
        s.judged = true;
        if (this.agedPorts.size) this.agedSafe(x, P);
        this.importFrom(x, D, P, true); // (a settlement reads no rule of a zone: 3.7)
        const ids: string[] = [], refs: string[] = [];
        // (with no URL its peer reads it in the answer, and whether it did nobody says. `p.h` is the hand-off also at the try that writes an answer which waited for the disk)
        const there = how === "lost" && p.h !== undefined && readThere.has(p.h);
        let fate: "taken" | "lost" | "unknown" = there ? "unknown" : how;
        for (const k of open) {
          const o = messageOf(D.records.get(k) as OutboxEntry);
          ids.push(o.id);
          refs.push(o.ref ?? o.id);
          // (a message of a broker's port goes alone, so the unit has one fate)
          if (absent && o.answers) fate = "unknown";
          this.inner.settle(x, o.port, o.ref ?? o.id, fate);
        }
        // what the host is told of once this is committed: a unit lost; the messages that the receiver of one taken rejected; or a unit taken, of whose messages that was not read
        const not = how === "taken" && Array.isArray(turned) ? ids.filter((id) => turned.includes(id)) : [], blind = how === "taken" && !not.length && unread === true;
        const told = how === "lost" || blind ? ids : not;
        // R3: the settlement that takes a receiver's answer, `taken` or `lost`, sets fence[S]; one that took the unit
        // also names S as the port's receiver (for the echo, and Q16's default), or none when S is outside VIZ
        c = yield* this.commitSteps(x, D, r6, P, this.inner.exportInstance(x), {
          step: "settlement", owes: true, pub: p, entry: { kind: "settlement", settles: { queue: p.queue as unknown as Json, keys: open, ids: refs, how: fate, ...(not.length ? { rejected: refs.filter((_r, k) => not.includes(ids[k])) } : {}), ...(blind && { unread: true as const }) } },
          breach: [...cap.breach], losses: cap.losses, settles: open, ...(told.length && !there ? { lost: { ids: told, port: p.queue.port, ...(words !== undefined ? { why: words } : {}), ...(blind ? { unread: true as const } : how === "taken" ? { rejected: true as const } : {}) } } : {}), ...(from ? { took: from } : {}), ...(how === "taken" ? { answeredOn: { port: p.queue.port, ...(from ? { by: from } : {}) } } : {}),
        });
      }
    } finally {
      try { release(); } finally { this.inner.toWaiting(x, waited); } // (until the host is asked for them, below)
    }
    if (unknown) {
      // the attempt reported is this one: a host's wake from the notice may hand the unit again (a new `p.h`)
      const h = p.h;
      // 11.2: reported as the transport reports such an answer on a port bound before the hand-off (a notice only)
      if (late !== undefined) { giveNotice(this.opts, late); }
      try {
        if (h && !m.quarantined) this.askAgain(x, p, h, token);
      } finally {
        // (the host may have settled the unit from that notice, by the last message of its queue: what the adapter counted for this report goes too, as nothing is in flight)
        if (!m.pubs.has(p.qk)) this.emptied?.(x, p.queue);
      }
      return;
    }
    if (c) this.tellLost(x, m);
    // as STEP lines 12 and 13: the timers that waited for a settlement, and the reports (the 0.1 settle runs no monitor,
    // so that list is not filled today). An error of the host's `schedule` is kept, and thrown once the queue went on
    if (c) {
      this.arm(x, m, cap.sched, (e) => { this.keep(s.errs, e); });
      if (cap.breach.length) this.reportCommitted(x, { id: c, breach: cap.breach });
    }
    yield "pi3";
    // a wake nested at π3 may have handed the next unit: its attempt is not this one's to end
    if (p.token === token) p.busy = false;
    // (rule O: what x owes first, the breaches and the timers before the units; then every queue, this one included; once
    // these are given, a `pumpAll` that goes on, in whose hand-off this answer came, runs the other queues itself)
    const covered = m.owes === "units" && m.pumps > 0;
    if (this.owing(x) && !covered) yield* this.pumpAll(x);
    else if (on) on.more = {}; // (the publisher that made this attempt goes on)
    else yield* this.publishSteps(x, p.qk);
  }
}

/** what a commit's entry says of its own (item2-proof.md 2.2): the rest is the commit's */
type Body = Omit<TraceEntry, "form" | "x" | "v" | "c" | "g" | "hprev" | "hstate">;
/** The entry of a commit where no trace is kept: what the runtime reads back (`firstTake`), and what the trace of a person's word and of the copies counted is for */
function shortOf({ kind, first, counted, beyond, settles }: Body = { kind: "observation" }): Body & { form: typeof FORM } {
  return { form: FORM, kind, short: true, ...(first ? { first } : {}), ...(counted ? { counted } : {}), ...(beyond ? { beyond } : {}), ...(settles?.operator ? { settles } : {}) };
}

/** whether an answer is a refusal (nothing committed of a step) */
function refused(a: Delivery | UnitAnswer): boolean {
  return "deliveries" in a ? a.outcome === "refused" : a.outcome === "violation" || a.outcome === "deferred";
}
