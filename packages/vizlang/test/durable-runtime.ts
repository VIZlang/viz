// Milestones M4a and M4b-1 of docs/design/durable-proof.md (section 9): the gates of the durable runtime,
// src/runtime/durable/ (section 3, with the fencing of docs/design/durable-op6.md R1 to R6), and of the HTTP adapter's
// durable mode (src/runtime/http.ts, `serveDurable`), on the reference store and, where marked, on the storage engine
// of M5 too. Each gate runs on the code as it is, and on each mutation of G6 that M4a's and M4b-1's code carries;
// every gate must pass on the code, and every mutation must fail at least one gate.
//
//   scenario  a small component (a provides port that answers with two messages, a requires port that gets two per
//             step), its steps, publishers and settlements on the reference store: the payload, the response index,
//             a retry answered from it with no commit (the settlements that waited for its window run after it), an
//             `unknown` hand-off kept in flight, and not settled by a later attempt answered `lost` (D-FT-1);
//   order     every commit and every effect (an acknowledgement, a retry's answer, a hand-off) is followed by a check
//             of its instance before anything else happens on it (STEP lines 8 and 11, PUBLISH line 5, 5.4), on the
//             scenario and on the traces of two examples;
//   publish   PUBLISH (3.5): a unit is every unsettled entry of the oldest commit of its queue (Q1), handed whole; the
//             next unit of a queue is handed only after the settlement of the previous one is committed (Q9), also
//             with a wake nested at π1 or π3;
//   unit      the unit receipt (3.7): one commit for the whole unit, nothing committed if a message of it is refused
//             or rejected, a retry of the unit answered from the response index, a unit partly taken before reported
//             and not run; a unit of one message refused whole as a unit of several is; each entry's answer in its own
//             shape across retries; a port named `constructor`;
//   restart   RESTART (3.6, R5): no wake before it; the fence before any read; every instance checked before the
//             runtime acts on any; a breach quarantines its instance, and nothing is done on it; after the takeover, a
//             hand-off answered `lost` does not settle a unit the earlier run may have handed; a unit run 1's
//             transport answered `unknown`, run 1 crashed (at every crash point of its script, or after it), answered
//             `lost` to run 2 at the takeover or after its first commit (R4's hold): not settled, reported `unknown`,
//             handed again, settled only on `taken`; the timers armed before the pending breaches are reported;
//   fence     R2, R5: a run started after another fences it; the older run's next check is fenced, it stops as at a
//             crash (no effect), and the newer run's restart finds no breach;
//   r6        R6: two runs, the first paused at its acknowledgement while the second takes over: the second run's
//             first commit leaves a tombstone on the client's input; the first run, resumed, answers, is fenced at its
//             check and writes `STOP-1` after its last effect (Fact S); another of its paused effects is not sent
//             (the stop flag); a commit of the second run whose read came before `STOP-1` keeps the tombstone; the
//             next one lists the stop records before its read and lifts it;
//   clock     Q7 (D-FT-3): without a clock of the host, model time is monotonic within a run and across restarts (from
//             the largest instant the store holds) while the wall clock steps back, each step back one notice, and one at a restart whose wall clock is behind that
//             instant (not with a clock of the host; an `onNotice` that throws or rejects cuts nothing, and one that
//             reads the clock is told once); the size of the tolerance, and a pause between the reads of the two clocks;
//   ack       an acknowledgement that throws after a commit: the timers of the commit are armed and its messages
//             handed, then its error is thrown;
//   r3        R3 (both stores): a receiver's fence per sending store, a lower generation refused (also a retry), the
//             store ids `__proto__` and `constructor`; the hand-off's store, generation and echo; a stale answer is no
//             answer (`unknown`); a hand-off answered `fenced` stops its run; R4's lift by an echo of this store only;
//   ol        OL (both stores): the operator's stop record, its reason, its log before the record, its mark, a second
//             command for the same run, the lifts on it counted (of tombstones and of holds, O2 (b)), and its listing
//             in a breach report (reference store);
//   f3        PO11 restated (both stores): a committed breach reported at the restart after a crash before its report,
//             again with the same id after a crash with no commit since, and no more once a run has committed; the
//             breach of a unit refused whole reported once across its retries, with one id from its occurrence, also
//             after a crash before its report; what a refused unit observed of the clock, the host's tz data and the
//             counters kept, whatever member observed it; the run's memory of the occurrences it reported pruned once absorbed;
//   copies    Theorem 1' and Q10 (both stores): an input copy on a provides port without dedup (out of place, beyond
//             the budget, the counts across a restart), the ids kept bounded; a unit handed again counted by a commit
//             before its hand-off (beyond the budget, a crash between, a receiver that ignores copies); a copy whose
//             dedup record left the retention reported, with a finding id the same at every attempt, in every run and
//             across a crash, also on an exchange port given a key, and a copy in another conversation than its
//             original on a keyed dedup port; a retry beyond the horizon on a port without dedup;
//             O2 (b) on a lazily settled request, and on holds alone with a stop record written after the run's first
//             reads; an id repeated within a unit on a requires port counted as a copy; an id the protocol rejected on a
//             dedup port no copy; one id in many conversations keeping one queue; a new id among many kept numbered;
//             a prune's dropped records, on seeded random instances of two dedup ports, against the check of before;
//   settle    the publisher and the copy monitors past one hand-off and one run (both stores): a unit an earlier run
//             handed, answered `lost` after its clean stop, or handed from a report of the restart, not settled (Lemma
//             U); a held unit behind the head one; what a lazy receipt leaves of a unit marked again and counted; a
//             store that throws once in the count, a settlement or the check after a hand-off leaving the publisher
//             free; a step taken from the count's report; copies under `order none` and `reorder`; `lastId` after a
//             copy out of place; a unit deferred by a VIZ store before the port learned it; a count committed whose check cannot read, not counted
//             twice, its breach reported once; an entry from a report of the restart's checks (a read that throws, a store
//             breach), refused; a store that cannot read one instance at the restart, which cuts no other; a unit the
//             transport holds;
//   owes      rule O (both stores; durable-proof.md 3.9): every kind of entry of the runtime, listed from its code, with a
//             store that throws once at each operation it makes, then a clock that throws once at each reading; at the
//             end of the next entry, of each kind that pays, and before any other, nothing the store holds as owed is
//             left (the test reads it itself), and the host then has the timers, breaches, hand-offs (none in flight
//             handed again, `again` as it should be) and state of the run without the error; a payment from a later
//             run's state or an older one gives nothing; a store that goes back on one instance after the restart's
//             checks, which cuts no other; the host's errors in a payment, a clock reading refused, onOwed; the notice
//             of a 412 whose stop record cannot be written; the clock failing in a step on another instance; a recovery
//             whose transport answers at once, its publishers counted; an entry that meets several errors, each given; a
//             publisher a `copies` of the host cuts, whose unit stays owed; a firing refused meanwhile, which arms its
//             timer at the next wake and not at once;
//   owes-rate rule O, how often (both stores; durable-proof.md 3.9), over HTTP: each callback of the host a retry calls,
//             the clock (it throws, or goes back) and each operation of the store failing for ever, crossed with the entries
//             (a request, ten of them, a firing whose step is taken, one whose step is refused, a wake, a settlement, the
//             restart), each seen to be made, on an instance with two queues whose peers take nothing: over several
//             retryDelays each wake has a cause of its own a retryDelay before it, no unit is handed again sooner but by a
//             step taken, a timer goes off once for each payment, the calls are bounded, a cell in which what fails is never
//             called says why, and once the failure ends all that is owed is given, by the committed state; another
//             runtime's clock gone back;
//   nested    rules O and H as they are stated (both stores; durable-proof.md 3.9), on seeded random runs of three instances
//             after a restart: every callback of the host takes entries on any of them, three deep at most, and lets their
//             errors through or not, while the store, the clock and the callbacks throw at random; once the wakes asked for
//             have run, nothing is owed and every unit is settled or in flight, each entry gave every error it met and none
//             it did not, and no unit was handed in its pause but by a step taken;
//   identity  PO11 (i), the one rule of occurrence identity, explored (reference store): seeded random sequences (1,500
//             with --quick, 5,000 without) of entries on a service with date clocks in a named zone, a timeline and a lag
//             (units refused whole and their retries, refused and taken steps, ticks inside and outside the ranges,
//             restarts with fresh memory, timeline-window rejections, keyed deferrals, a timer's firings; the ranges and
//             the host's tz data crossed inside a unit too), against an oracle that follows the counter, the ranges and
//             the host itself: every episode and move back is found and reported, under one id of its own across every
//             report, and the payload keeps no occurrence the committed instance has passed;
//   http      the HTTP adapter's durable mode (both stores), two services over real sockets: the fencing headers, a
//             breach reported once (the adapter's own onBreach to stderr with its id, never onError as well), `maxBody`
//             on both adapters, a
//             unit in one POST, Q8 (a repeated request answered from the commit record, also after a restart), 412
//             for a stale generation and the stop of the run it answers, a stopped run answering nothing and sending
//             no further try, a port named `constructor` with no peer URL, a restart that fails or a server that
//             cannot listen leaving no timer, and each way a hand-off's tries end (a stale refusal at any try, a
//             request that cannot be built, an answer after the close, a transport that throws);
//   peer-auth authenticated peers (both stores; durable-op6.md 11.7, milestone M4c), over HTTP with durable services,
//             scripted clients and a scripted receiver at the sender's peer URL, which sign and verify with the
//             strings of 11.2 written here again from the design: the store's id and key in a notice at the start;
//             404, 405 and 413 with no fencing header and no signature, a later answer (a 400 too) signed over
//             a(q, r); a request signed over m(q) taken; forged ones (unsigned, an untrusted key, another trusted
//             store's key, a body that is not JSON, a forged echo) 403 with no read of the instance and no check or
//             commit, the fence and the holds unchanged; a signed request with its body, generation, echo or
//             Conversation-Key changed 403; a signed echo lifting the holds; a replay answered from the index, a
//             replay past the index the Q10 finding, a replay to a second receiver lifting nothing; the default (403)
//             and "none" (taken, its notice); on the sender: hand-offs taken, fences raised and the peer learned;
//             a learned port, a port bound in peerAuth.ports and one declared "outside"; unverified answers (412 or
//             2xx with the peer's Viz-Store, unsigned or with another key) no answer; a 413 obtained for the
//             hand-off's headers no answer; 503 and 403 of a verified peer kept in flight (handed again at retry_in,
//             a step's wake held, uncounted only under 4.7's one rule, after an unknown attempt or a takeover counted);
//             a sender without keys; a 412 without fencing headers on an unbound port no stop; a signed answer over
//             the sender's maxBody no answer; a Conversation-Key or a store id that HTTP does not carry as it is
//             (a space at an end) never sent; a retry_in beyond the longest timer kept; a late release that ends no
//             newer hold; a stale run's deferral unknown; a bare answer after a concurrent hand-off learned the peer
//             no answer, reported (also a bare 404 after a signed 409, the next hand-off counted), and under "none"
//             or on a port declared "outside" taken;
//   peer-handoffs the hand-offs of authenticated peers at the edges of what HTTP and a host carry (both stores;
//             durable-op6.md 11.2, 11.5): a message id with a character of U+0080 to U+00FF signed as it travels, one with
//             a character beyond Latin-1 never sent, with a notice of that cause; a Retry-After in no HTTP form waited
//             as retryDelay, the three forms of an HTTP date kept; a timeout and a retryDelay over the longest timer; a
//             403 reported by the receiver too, a bounded number of times; a copy past the receiver's response horizon
//             answered 500 runtime.recorded_not_run, unknown at the sender, never lost; a deferred unit of several
//             messages with its Retry-After; what peerAuth refuses and takes; a wake an error of the store ends, armed again;
//             an onNotice whose promise rejects; the other forms of a private key given for a peer;
//   peer-waits the units that wait (both stores; durable-op6.md 11.5, 11.7, durable-proof.md Lemma U), over HTTP: a unit
//             answered runtime.recorded_not_run, handed once in the run, one notice; a unit an earlier run may have
//             handed, refused at every try, handed again at longer and longer waits, one notice, taken in the end; a
//             500 of a receiver that failed before it read its index; the waits kept through an answer that settles nothing,
//             their bound, retryDelay 0, a port with no peer URL; an error of the store at each entry of a run, or of the
//             clock at a timer, reported, after which the units are handed and the timers fire; a restart that cannot
//             read one instance after its checks, whose clock throws there, or whose store goes back on one, served, and
//             one that meets an error of the host, not; each error of an entry on standard error, or given to onError, one
//             the answer or a hook has told not; a 403 answered before it is reported; an instance named "." or "..", with
//             keys or without; a 412 reported with the fence it names, as what it did; a leap second in Retry-After;
//   retention retention by age (both stores; durable-proof.md Q10 amended, 3.2, 3.7, L9a, milestone M4c), the option
//             `aged` given through the internal entry only: a full port (its ids, its index, its dedup records)
//             deferring a new id until the first reading past the earliest stored expiry, nothing committed or
//             recorded, a retry answered from the index, the entries leaving together past their expiry and never by
//             count (the id, record and index horizons, evicted); ids seen with no entry stamped as one commit; a unit
//             taking one slot per id, a unit over the capacity refused (OverCapacity, 422), a partly recorded one a
//             breach; a lowered capacity, a raised E (the drop bound B), a lowered or raised skew across restarts and
//             takeovers; the model's kept records outside the count (plain and keyed dedup ports, capacity 1 with no
//             stall); a clock stepping back; a crash at each point of a commit that drops; over HTTP with keys the 503
//             and the 422 signed, the VIZ sender's refusal and its queue going on, a unit answered from its record
//             after a restart that lowered the capacity; the option refused when malformed, by serveDurable, and
//             absent from the public option types (a type test); the payload bounded after every commit;
//   refused   what the other gates do not ask of the runtime (reference store): a refused or deferred step
//             not recorded, its retry run; a stale firing; one id in two conversations; an answer of an earlier hand-off, or a second one, which
//             settles nothing; an entry inside another entry's window refused; a store that misbehaves before each
//             effect (a commit answered ok and not made, a store that goes back): nothing acknowledged or handed after
//             the check that finds it;
//   f1        F1: the replay of a `dedup` copy sends the replies with the ids they were first sent with, on the traces
//             of the examples and cases that have a `dedup` port; on the 0.1 runtime, a copy is settled by its own
//             identity (a late settlement of its original changes nothing of it), and a record's ids are its own in
//             each conversation;
//   g1        G1 (8.1): every conformance trace of every example and conformance case, run on the durable runtime
//             and compared with `viz run` after every step (the harness of test/conformance: events, variables,
//             protocol, the messages in flight, time, external calls), with no crash, with a crash at every crash
//             point it reaches (single), and with a second crash at each of the next three points after the first
//             (paired; on every trace of a pair with at most 250 traces, on an even sample of 250 of the others); a crashed run restarts on the same store, and the client resends by id until answered
//             (EA3: a retry answered from the response index); at the end every input committed is retried and must
//             get the response the step gave, with no commit. G2's converse: no store breach in any of these runs.
//             G1' (Theorem 1', 4.7): the receivers act on copies, and each unit handed again is counted, against the
//             model's dup budgets, by the commit just before its hand-off (a copy beyond the budget a breach it records);
//             and ρ', the trace with each counted copy as the model's dup and env_receive, runs in viz run, refused for
//             want of budget exactly when the runtime reported a budget breach (`extendedRun` of the harness); a run
//             whose network duplicates a message of the component on a port whose dup budget the runtime's copies
//             spend is outside EA6, and only such a run is excused (any other refusal fails, with viz run's message).
//   g1x       G1''s own checks on crafted runs: the copies never delivered left out of ρ' as the model flags them,
//             a replay taken only when viz run reaches the end of ρ' (or stops at its last action for the violation
//             the trace ends in), and the verdict on an extended run (which no mutation of src/ reaches; the mutation
//             of the harness `g1x-replay-short` does).
//   g1-engine G1 (and G1') on the storage engine (one engine per run over one emulated directory), on six pairs.
//
//   tsx test/durable-runtime.ts [--quick] [--gate NAME] [--mutant NAME | --no-mutants] [--pair NAME] [--jobs N]
// (--pair, with g1 or no --gate: g1 on one example or case only, such as examples/payment/component.viz or cases/time.)
// With --quick (part of `npm test`), g1 runs a few examples and cases (at most 12 traces each) and its paired crashes on
// a sample. A mutation stops at the first gate it fails (the gates run in the order above, the cheapest first; the gate
// written for it, where `OWN_GATE` names one, before them). The exit
// code is 1 when a gate fails on the code, or a mutation passes every gate (with --gate, a mutation that survives the one
// gate is reported, not failed). An unknown --gate, --mutant or --pair, or --mutant with --no-mutants, is an error.
// --jobs N (default: the cores but one, at most 10) runs the suite on N worker processes: the gates on the code but
// g1 and g1-engine as one unit, each mutation as one (its gates in order, up to the first it fails), and g1 and
// g1-engine in parts of each pair's traces (traces are independent). It checks the same and prints the same as --jobs 1, the run
// on one process, but for the times: the same lines in the same order, tallies, reasons and failures (see
// mainParallel). --jobs must be a whole number of 1 or more.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { checkArgs, passed } from "./durable-args.js";
import { fork, type ChildProcess } from "node:child_process";
import { generateTs } from "../src/gen/ts.js";
import type * as DurT from "../src/runtime/durable/index.js";
import type * as StoreT from "../src/runtime/store/index.js";
import type * as RtT from "../src/runtime/index.js";
import type * as EngT from "../src/runtime/store/engine/index.js";
import type * as HttpT from "../src/runtime/http.js";
import type * as HarnessT from "../../../test/conformance/harness.js";
import crypto from "node:crypto";
import vm from "node:vm";
import ts from "typescript";
import http from "node:http";
import { Emu } from "./durable-engine-fs.js";
import type { Delivery, Generated, Outbound } from "../src/runtime/index.js";
import type { RecordKey, Txn } from "../src/runtime/store/index.js";
import type { Value } from "../src/lang/typecheck.js";
import { tzRelease } from "../src/lang/zones.js";
import {
  MODEL_OPTIONS, VirtualTime, compare, dateBase, load, notRunYet, observed, traces, watchSends,
  type CopyPlan, type ExtCall, type Extended, type Pair, type Trace, type Transport,
} from "../../../test/conformance/harness.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, "..", "..", "..");
const srcDir = path.join(here, "..", "src");
const quick = process.argv.includes("--quick");
const argOf = (n: string) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 ? process.argv[i + 1] : undefined; };
/** the `ids` of a StepError, as JSON (a test reads them whatever the error) */
const idsJson = (e: unknown) => JSON.stringify((e as { ids?: unknown } | undefined)?.ids);

// ---------------------------------------------------------------------------------------------------------------
// The mutations of G6 that M4a's code carries (section 9). Each replaces texts of src/ in a copy of the directory.

interface Mutation { name: string; what: string; file: string; edits: [string, string][] }
const DUR = "runtime/durable/index.ts";
/** a mutation of the conformance harness (test/conformance/harness.ts, G1''s replay), not of src/ */
const HARNESS = "harness";
const HTTP = "runtime/http.ts";
/** the restart does not note the head units an earlier run may have handed (`Mem.unknown`, Lemma U) */
const RESTART_UNNOTED: [string, string] = ["        for (const k of this.headUnit(D, q)!.keys) m.unknown.add(k);\n", ""];
const MUTATIONS: Mutation[] = [
  { name: "no-post-ack-check", what: "no check after the acknowledgement (STEP line 11)", file: DUR,
    edits: [["yield \"chi5\";\n        this.checkX(x, this.readOf(x));", "yield \"chi5\";"]] },
  { name: "replay-new-ids", what: "F1 unfixed: a replay sends its copies with new ids", file: "runtime/index.ts",
    edits: [["const given = this.replyIds(inst, i, dedK, dedId, fresh);", "const given: string[] | undefined = undefined;"]] },
  { name: "restart-acts-first", what: "the restart acting on an instance before it has checked every instance", file: DUR,
    edits: [["      healthy.push(x);\n", "      healthy.push(x);\n      this.base = Date.now(); this.t0 = performance.now(); yield* this.pumpAll(x);\n"]] },
  { name: "publisher-not-sequential", what: "the publisher not sequential: it hands the next unit of its queue without waiting for the settlement of the one in flight", file: DUR,
    edits: [
      ["private headUnit(D: Snapshot, qk: string): {", "private headUnit(D: Snapshot, qk: string, skip: RecordKey[] = []): {"],
      ["queueKey(r.queue) === qk) es.push(r);", "queueKey(r.queue) === qk && !skip.includes(e.key)) es.push(r);"],
      ["        if (p.unit.some((k) => { const e = live.get(k); return e?.kind === \"outbox\" && e.status === \"unsettled\"; })) return;\n", ""],
      ["const head = this.headUnit(D, qk);", "const head = this.headUnit(D, qk, p.unit);"],
    ] },
  { name: "units-split", what: "with Q1, units split: the publisher hands one message at a time", file: DUR,
    edits: [["const unit = es.filter((e) => e.v === es[0].v && e.c === es[0].c);", "const unit = [es[0]];"]] },
  { name: "unit-per-message", what: "a unit receipt in one commit per message", file: DUR,
    edits: [["    return this.drive(entity, this.unitSteps(entity, port, msgs, o));",
      "    const ds = msgs.map((m) => this.receive(entity, port, m.msg, m.values, { id: m.id, retry: true, ...(o.key !== undefined ? { key: o.key } : {}), ...(o.from !== undefined ? { from: o.from } : {}) }));\n" +
      "    const a: UnitAnswer = { outcome: ds.every((d) => d.outcome !== \"violation\" && d.outcome !== \"deferred\") ? \"taken\" : \"refused\", deliveries: ds };\n" +
      "    o.ack?.(a);\n    return a;"]] },
  { name: "no-R5", what: "R5 removed: the restart reads before it fences", file: DUR,
    edits: [["if (this.store.fence(this.g) !== \"ok\")", "if (false)"]] },
  { name: "no-R2-stop", what: "R2 removed in the runtime: a fenced check does not stop the run", file: DUR,
    edits: [["      this.stopRun(`fenced: the store's generation is ${result.F}`);\n      throw new RunStopped(`fenced at a check of '${x}' (K6)`);", "      return;"]] },
  { name: "no-R6-mark", what: "R6 removed: no tombstones", file: DUR,
    edits: [["firstOfRun: !m.committed, settles: o.settles, settledBy, r6,", "firstOfRun: !m.committed, settles: o.settles, settledBy,"]] },
  { name: "no-R6-flag", what: "R6's stop flag not tested at an effect", file: DUR,
    edits: [["    if (this.stopped) throw new RunStopped(\"an effect after the stop is not sent\");\n", ""]] },
  { name: "no-R6-stop", what: "R6's stop record not written", file: DUR,
    edits: [["    this.store.stop(this.g, { reason, nonce: this.nonce, effects });\n", ""]] },
  { name: "R6-late-listing", what: "R6's listing after the check: the stop records a commit lifts on are listed at the commit", file: DUR,
    edits: [["firstOfRun: !m.committed, settles: o.settles, settledBy, r6,", "firstOfRun: !m.committed, settles: o.settles, settledBy, r6: (this.listStops(), { ...r6, fenced: [...this.fenced], stopped: new Set(this.found) }),"]] },
  { name: "R6-listing-once", what: "R6's listing only before the first read of an instance, not when a tombstone waits", file: DUR,
    edits: [["if (!m.listed || m.waits || this.unread) this.ofStore(", "if (!m.listed || this.unread) this.ofStore("]] },
  { name: "wake-before-start", what: "a wake taken before the restart (its publisher checks with no fence)", file: DUR,
    edits: [["    if (!this.started) throw new Error(\"the durable runtime takes no entry before its restart (start)\");\n    yield* this.pumpAll(x);", "    yield* this.pumpAll(x);"]] },
  { name: "unit-takes-rejected", what: "a unit with a rejected member committed (only a violation or a deferral refuses it)", file: DUR,
    edits: [["\n      || (unit && (ds.length !== inp!.ids.length || !ds.every(takes)));", ";"], ["if (!takes(d)) break;", "if (d.outcome === \"violation\" || d.outcome === \"deferred\") break;"]] },
  { name: "answer-any-shape", what: "an entry answered in the shape of what the index holds (a Delivery for a unit, a UnitAnswer for a delivery)", file: DUR,
    edits: [["(a, entryIds) => asDelivery(a, o.id, entryIds)", "(a) => a as Delivery"], ["(a, entryIds) => asUnit(a, ids, entryIds)", "(a) => a as UnitAnswer"]] },
  { name: "index-prototype", what: "the response index read through the prototype (a port named `constructor`)", file: DUR,
    edits: [["return Object.prototype.hasOwnProperty.call(index, port) ? index[port] : [];", "return index[port] ?? [];"]] },
  { name: "retry-no-drain", what: "a retry answered from the index leaves the settlements that waited for its window waiting", file: DUR,
    edits: [["      yield* this.guardSteps(errs, this.restSteps(x));\n      this.rethrow(errs);\n      return shaped;", "      this.rethrow(errs);\n      return shaped;"]] },
  { name: "ack-error-cuts", what: "an acknowledgement that throws cuts the work after the commit (the timers, the publishers)", file: DUR,
    edits: [["const tell = (a: T, replayed = false) => () => { this.guard(errs, () => ack!(json(a), replayed)); };","const tell = (a: T, replayed = false) => () => { ack!(json(a), replayed); };"]] },
  { name: "reserve-after-pi1", what: "the publisher reserves its attempt after π1: a wake nested there hands the unit too", file: DUR,
    edits: [["      // the attempt is reserved before the count and π1: a wake nested there finds the publisher busy, and hands nothing\n      p.busy = true;","      yield \"pi1\";\n      p.busy = true;"],["      yield \"pi1\";\n      // R3: the echo","      // R3: the echo"]] },
  { name: "busy-any-token", what: "the end of a settlement frees the publisher whatever attempt holds it (a wake nested at π3)", file: DUR,
    edits: [["if (p.token === token) p.busy = false;", "p.busy = false;"]] },
  { name: "lost-after-unknown", what: "a hand-off answered lost settles a unit an earlier attempt left unknown (D-FT-1)", file: DUR,
    edits: [[" || m.unknown.has(k)))) {", "))) {"]] },
  { name: "lost-after-takeover", what: "after a takeover, a hand-off answered lost settles a unit the earlier run may have handed", file: DUR,
    edits: [["(lower || open.some(", "(open.some("], RESTART_UNNOTED] },
  { name: "replay-shared-ref", what: "F1: a replay's copy settled by the id it shares with its original", file: "runtime/index.ts",
    edits: [["      if (given !== undefined) o.ref = `${given}~r${this.run}.${++this.seq}`;\n", ""]] },
  { name: "replay-ref-no-run", what: "F1: a copy's ref without its runtime's run: copies made by two runtimes over one instance share it", file: "runtime/index.ts",
    edits: [["o.ref = `${given}~r${this.run}.${++this.seq}`;", "o.ref = `${given}~r000000000000.${++this.seq}`;"]] },
  { name: "unit-no-horizon", what: "Q10 not applied to a unit: a unit whose ids left the response horizon is run again", file: DUR,
    edits: [["else if (!ag && inp.ids.some((id) => this.seenOn(P, inp.port, id))", "else if (!ag && !unit && inp.ids.some((id) => this.seenOn(P, inp.port, id))"]] },
  { name: "unit-of-one-takes-rejected", what: "a unit of one message an ordinary delivery: a rejected one committed and answered taken", file: DUR,
    edits: [["o.ack, true);", "o.ack, msgs.length > 1);"]] },
  { name: "evicted-ignored", what: "Q10 judged by the index's length under this run's horizon only: a larger horizon after a restart runs an evicted retry again", file: DUR,
    edits: [["(evictedOf(P.evicted, inp.port) > 0 || entriesOf(P.index, inp.port).length >= this.R)", "(entriesOf(P.index, inp.port).length >= this.R)"]] },
  { name: "lost-on-held", what: "R4's hold ignored by a loss: after a takeover and this run's first commit, a hand-off answered lost settles a held unit behind the head one (the head one: `lost-after-clean-stop`)", file: DUR,
    edits: [["live.get(k)?.held !== undefined || m.unknown.has(k)", "m.unknown.has(k)"]] },
  { name: "drain-all-at-once", what: "the waiting settlements taken off all at once: one that throws loses the ones after it", file: DUR,
    edits: [["      const f = w.shift()!;\n      yield* this.guardSteps(errs, f());","      this.waiting.delete(x);\n      for (const f of w) yield* f();\n      return;"]] },
  { name: "unknown-kept", what: "D-FT-1's memory never pruned: it grows with every unknown answer", file: DUR,
    edits: [["      for (const k of [...m.unknown]) if (!open.has(k)) m.unknown.delete(k);\n", ""]] },
  { name: "unknown-in-window", what: "a loss reported unknown while the window is held: a wake from the report that is answered at once is refused", file: DUR,
    edits: [["        unknown = true; // reported once the window is released: the host may wake the publisher from it", "        if (p.h) this.opts.onUnknown?.(x, p.h);"]] },
  { name: "replies-by-port-id", what: "F1: a record's reply ids kept by port and id, without its conversation", file: "runtime/index.ts",
    edits: [["const ddKey = (p: number, k: Value | null, id: number) => `${p}|${JSON.stringify(k)}|${id}`;", "const ddKey = (p: number, _k: Value | null, id: number) => `${p}|${id}`;"]] },
  // M4b-1: R3 and the fencing fields of a hand-off (gate r3), OL (gate ol), the HTTP adapter's durable mode (gate http)
  { name: "r3-no-refusal", what: "R3 removed at the receiver: a message of a lower generation of its store is taken", file: DUR,
    edits: [["if (had !== undefined && inp.generation < had) throw new StaleGeneration(x, inp.from, inp.generation, had);", "void had;"]] },
  { name: "r3-fence-not-set", what: "R3: the step that takes a message does not set its store's generation in the fence", file: DUR,
    edits: [["        ...(took && inp && inp.from !== undefined && inp.generation !== undefined ? { took: { store: inp.from, generation: inp.generation } } : {}),\n",""]] },
  { name: "r3-fence-proto", what: "R3: the fence written by plain assignment (a store id `__proto__` is lost)", file: DUR,
    edits: [["if (by) setEntries(fence, by.store, Math.max(own(fence, by.store) ?? by.generation, by.generation));", "if (by) fence[by.store] = Math.max(own(fence, by.store) ?? by.generation, by.generation);"]] },
  { name: "r3-retry-not-refused", what: "R3 not applied to a retry: a stale run's request is answered from the response index", file: DUR,
    edits: [["if (inp && inp.from !== undefined && inp.generation !== undefined) {", "if (inp && !inp.retry && inp.from !== undefined && inp.generation !== undefined) {"]] },
  { name: "r3-stale-answer-taken", what: "R3 at the sender: an answer of a lower generation of the receiving store settles the unit", file: DUR,
    edits: [["if (open.length && [...(from ? [from] : []), ...(how === \"lost\" ? seen : [])].some(stale)) {", "if (false) {"]] },
  { name: "r3-fenced-answer-continues", what: "2.4: a hand-off answered fenced by its receiver does not stop the run", file: DUR,
    edits: [["      try { this.stopRun(`a receiver of '${x}' on '${p.queue.port}' refused generation ${this.g} (R3)`); } finally {\n", "      p.busy = false;\n      if (p) return;\n      {\n"]] },
  { name: "r3-lost-no-fence", what: "R3: a settlement that takes an answer `lost` does not set the answering store's generation", file: DUR,
    edits: [["settles: open, ...(from ? { took: from } : {}), ...(how", "settles: open, ...(how"]] },
  { name: "r3-lost-names-peer", what: "a store that answered `lost` named the port's receiver (its echo sent on the port)", file: DUR,
    edits: [["...(how === \"taken\" ? { answeredOn:", "...(how === \"taken\" || from ? { answeredOn:"]] },
  { name: "r3-echo-ignored", what: "R4's lift by the echo removed: a VIZ sender's echo lifts no hold", file: DUR,
    edits: [["        ...(took && inp && inp.from !== undefined && inp.echo !== undefined ? { echo: { from: inp.from, of: inp.echo } } : {}),\n",""]] },
  { name: "r3-echo-any-store", what: "R4's lift by an echo of any store, not only of this one", file: DUR,
    edits: [["...(o.echo && o.echo.of.store === this.sid ? {", "...(o.echo ? {"]] },
  { name: "r3-no-echo-sent", what: "a hand-off without the echo of the receiving store's generation (Viz-Fence)", file: DUR,
    edits: [["        ...(to !== undefined && echo !== undefined ? { echo: { store: to, generation: echo } } : {}),\n", ""]] },
  { name: "handoff-generation-of-commit", what: "a hand-off carries the generation of the run that committed it, not of the run that hands it", file: DUR,
    edits: [["generation: this.g, store: this.sid, again,", "generation: (D.records.get(commitKey(u.entries[0].v, u.entries[0].c)) as CommitRecord).gen, store: this.sid, again,"]] },
  { name: "ol-no-log", what: "OL: the operator's command not logged", file: DUR,
    edits: [["    o.log(`OL: the operator asserts that the process of run ${g} has ended, and writes STOP-${g} (${o.reason}; ${at})`);\n", ""]] },
  { name: "ol-log-after", what: "OL: the command logged after its stop record is written (a failed log leaves an unlogged record)", file: DUR,
    edits: [
      ["    o.log(`OL: the operator asserts that the process of run ${g} has ended, and writes STOP-${g} (${o.reason}; ${at})`);\n", ""],
      ["    store.stop(g, { operator: true, reason: o.reason, at });\n", "    store.stop(g, { operator: true, reason: o.reason, at });\n    o.log(`OL: STOP-${g} (${o.reason}; ${at})`);\n"],
    ] },
  { name: "ol-not-operator", what: "OL: the operator's stop record not marked as the operator's", file: DUR,
    edits: [["store.stop(g, { operator: true, reason: o.reason, at });", "store.stop(g, { reason: o.reason, at });"]] },
  { name: "ol-not-listed", what: "OL: a store breach does not list the operator's stop records", file: DUR,
    edits: [["    result.named.operator = this.operatorRecords();\n", ""]] },
  { name: "ol-not-counted", what: "OL: the lifts on the operator's stop records not counted", file: DUR,
    edits: [["        if (this.operator.has(h)) this.operatorLifts++;", "        if (this.operator.has(h)) this.operatorLifts += 0;"]] },
  { name: "ol-rewrites", what: "OL: the command writes again a stop record already written", file: DUR,
    edits: [["    if (have.has(g)) { already.push(g); continue; }\n", ""]] },
  { name: "ol-no-reason", what: "OL: the command taken with no reason", file: DUR,
    edits: [["  if (typeof o.reason !== \"string\" || !o.reason.trim()) throw new Error(\"operatorStop: a reason is required (it is logged and kept in the stop record)\");\n", ""]] },
  { name: "f3-restart-silent", what: "F3: the restart does not report the breaches committed and not reported", file: DUR,
    edits: [["    if (this.opts.onBreach) for (const b of P.breaches) {\n      if (this.stopped || m.quarantined) return;\n      try { this.reportCommitted(x, b); } catch (e) { kept(e); }\n    }", "    for (const b of P.breaches) m.reported.add(b.id);"]] },
  { name: "f3-new-id", what: "F3: the restart reports a committed breach under a new id (a host cannot drop the repeat)", file: DUR,
    edits: [["    if (this.opts.onBreach) for (const b of P.breaches) {\n      if (this.stopped || m.quarantined) return;\n      try { this.reportCommitted(x, b); } catch (e) { kept(e); }\n    }", "    if (this.opts.onBreach) for (const b of P.breaches) try { this.reportCommitted(x, { ...b, id: `${b.id}.${this.g}` }); } catch (e) { kept(e); }"]] },
  { name: "f3-kept-reported", what: "F3: a commit keeps the breaches this run has reported (reported again by every later run)", file: DUR,
    edits: [["const breaches: PendingBreach[] = [...P.breaches.filter((b) => !m.reported.has(b.id)),","const breaches: PendingBreach[] = [...P.breaches,"]] },
  { name: "http-no-idempotency", what: "Q8 off: a repeated request on a provides port is run again, not answered from the commit record", file: HTTP,
    edits: [["retry: id !== undefined && p.provided,", "retry: false,"]] },
  { name: "http-key-not-id", what: "Q8: Idempotency-Key not taken as the message id", file: HTTP,
    edits: [["const id = typeof mid === \"string\" ? mid : typeof ikey === \"string\" ? ikey : undefined;", "const id = typeof mid === \"string\" ? mid : undefined;"]] },
  { name: "http-answer-no-viz", what: "an answer without Viz-Store and Viz-Generation", file: HTTP,
    edits: [["const hs: Record<string, string> = { \"content-type\": \"application/json\", ...(keyed && !mq ? {} : vizHeaders()), ...headers };", "const hs: Record<string, string> = { \"content-type\": \"application/json\", ...headers };"]] },
  { name: "http-sender-no-echo", what: "a hand-off sent without Viz-Fence", file: HTTP,
    edits: [["      ...(h.echo ? { \"viz-fence\": String(h.echo.generation), \"viz-fence-store\": h.echo.store } : {}),\n", ""]] },
  { name: "http-412-not-fenced", what: "a hand-off answered 412 is not taken as the receiver's refusal of the run's generation", file: HTTP,
    edits: [["const how = r.status === 412 && (r.from || auth.mode === \"none\") ? \"fenced\" : r.status >= 200", "const how = r.status === 0 ? \"fenced\" : r.status >= 200"]] },
  { name: "http-lost-no-from", what: "a unit lost by every try's answer settled without the answering run (its generation not taken)", file: HTTP,
    edits: [["      done(\"lost\", seen[seen.length - 1], seen.slice(0, -1), lastBare);","      done(\"lost\", undefined, undefined, lastBare);"]] },
  { name: "http-sender-no-flag", what: "R6: a try of a hand-off sent without testing the run's stop flag", file: HTTP,
    edits: [["if (closed || !h.live()) { end(\"stopped\"); req.destroy(); return; }", "if (closed) { end(\"stopped\"); req.destroy(); return; }"]] },
  { name: "http-stopped-answers", what: "R6: a run that has stopped still answers (an error)", file: HTTP,
    edits: [
      ["const dropped = () => closed || runtime.isStopped;", "const dropped = () => closed;"],
      ["if (e instanceof RunStopped) { answered = true; req.socket.destroy(); return; }", "if (e instanceof RunStopped) { reply(503, { outcome: \"error\" }); return; }"],
    ] },
  { name: "http-peer-proto", what: "a peer URL looked up through the prototype (a port named `constructor`)", file: HTTP,
    edits: [["  const u = Object.prototype.hasOwnProperty.call(peers, port) ? (peers as Record<string, unknown>)[port] : undefined;\n  return typeof u === \"string\" && u ? u : undefined;", "  return peers[port];"]] },
  { name: "http-start-leaves-timers", what: "a restart that fails leaves the timers it armed", file: HTTP,
    edits: [["!runtime.isOwedError(e)) { quiesce(); throw e; }", "!runtime.isOwedError(e)) throw e;"]] },
  { name: "http-listen-leaves-timers", what: "a server that cannot listen leaves its run's timers armed", file: HTTP,
    edits: [["server.once(\"error\", (e) => { quiesce(); reject(e); });", "server.once(\"error\", (e) => { reject(e); });"]] },
  { name: "f3-schedule-cuts", what: "STEP line 12: a schedule that throws cuts the report of the committed breach", file: DUR,
    edits: [["this.guard(errs, () => { this.arm(x, m, cap.sched, (e) => { this.keep(errs, e); }); });", "this.arm(x, m, cap.sched, (e) => { throw e; });"]] },
  { name: "f3-restart-drops-unreported", what: "F3: without onBreach, the restart marks the pending breaches reported (the next commit drops them)", file: DUR,
    edits: [["    if (this.opts.onBreach) for (const b of P.breaches) {\n      if (this.stopped || m.quarantined) return;\n      try { this.reportCommitted(x, b); } catch (e) { kept(e); }\n    }", "    for (const b of P.breaches) { try { this.reportCommitted(x, b); } catch (e) { kept(e); } m.reported.add(b.id); }"]] },
  { name: "r3-retry-fence-not-raised", what: "R3: a retry answered from the index at a higher generation leaves the fence below it", file: DUR,
    edits: [["            if (had === undefined || inp.generation > had)\n              yield*", "            if (had === undefined && inp.generation < 0)\n              yield*"]] },
  { name: "ol-known-before-read", what: "OL: a stop record marked known before its content is read (one that cannot be read is never found the operator's)", file: DUR,
    edits: [["      if (this.known.has(g)) continue;\n      let n: Json | undefined;", "      if (this.known.has(g)) continue;\n      this.known.add(g);\n      let n: Json | undefined;"]] },
  { name: "ol-unreadable-aborts", what: "OL: a stop record that cannot be read aborts the listing (and the restart)", file: DUR,
    edits: [["      try { n = this.store.stopRecord(g); } catch (e) {", "      try { n = this.store.stopRecord(g); } catch (e) { if (e) throw e;"]] },
  { name: "ol-unread-not-relisted", what: "OL: a stop record that could not be read is not read again before the next commit", file: DUR,
    edits: [["if (!m.listed || m.waits || this.unread) this.ofStore(", "if (!m.listed || m.waits) this.ofStore("]] },
  { name: "http-one-not-unit", what: "a VIZ hand-off of one message received as a 0.1 delivery (a rejection committed)", file: HTTP,
    edits: [["        if (sender.from !== undefined && id) {", "        if (sender.from !== undefined && id && id === \"\") {"]] },
  { name: "http-one-taken-below-500", what: "a unit of one message taken on any answer below 500 (a redirect, a rejection)", file: HTTP,
    edits: [["r.status >= 200 && r.status < 300 ? \"taken\"", "(h.messages.length === 1 ? r.status < 500 : r.status === 200) ? \"taken\""]] },
  { name: "http-no-deadline", what: "a try bounded by its socket's idle timeout only (from its connection, and reset by every byte)", file: HTTP,
    edits: [["    const deadline = setTimeout(() => { req.destroy(new Error(\"timeout\")); }, Math.min(MAX_WAIT, timeout));", "    const deadline = undefined;\n    req.setTimeout(timeout, () => { req.destroy(new Error(\"timeout\")); });"]] },
  { name: "http-pause-not-cut", what: "a close leaves the pauses between tries armed (the hand-off waits them out)", file: HTTP,
    edits: [["    for (const p of pauses) { clearTimeout(p.h); p.go(); }\n", ""]] },
  { name: "http-onerror-rejection", what: "an onError that returns a rejected promise leaves an unhandled rejection", file: HTTP,
    edits: [["=== \"function\")\n        (r as PromiseLike<unknown>).then(undefined,", "=== \"function\" && r === 0)\n        (r as PromiseLike<unknown>).then(undefined,"]] },
  { name: "http-timer-breach-dropped", what: "PO11, option (a): serveDurable without the host's onBreach reports a breach to no one (it stays pending, unreported)", file: HTTP,
    edits: [["(opts.onBreach ?? breachToStderr).call(opts, x, breach, d, id);", "opts.onBreach?.(x, breach, d, id);"]] },
  { name: "http-timer-violation-dropped", what: "a timer's refused step, without onViolation, reported to no one", file: HTTP,
    edits: [["        if (d.outcome === \"violation\" && d.violation && !told.has(d.violation)) report(new RefusedStep(d.violation), t);\n", ""]] },
  { name: "f3-report-marks-silent", what: "PO11: a commit's breaches marked reported with no onBreach (the next commit drops them)", file: DUR,
    edits: [["    if (!tell || m.reported.has(b.id)) return;\n    m.reported.add(b.id);", "    if (m.reported.has(b.id)) return;\n    m.reported.add(b.id);\n    if (!tell) return;"]] },
  { name: "f3-report-cuts", what: "STEP line 13: an onBreach that throws cuts the publishers", file: DUR,
    edits: [["      this.guard(errs, () => this.reportCommitted(x, { id: done.id, breach: done.breach, ...(done.occ ? { occ: done.occ } : {}) }, done.d));","      this.reportCommitted(x, { id: done.id, breach: done.breach, ...(done.occ ? { occ: done.occ } : {}) }, done.d);"]] },
  { name: "f3-first-tick-uncommitted", what: "a first tick outside the date ranges on an entity with no stored instance commits nothing (reported again at each tick)", file: DUR,
    edits: [[" || (!P.inst && inst && cap.breach.length))", ")"]] },
  { name: "ol-unclassified-lifts-lost", what: "OL: the lifts made before a stop record could be read are not counted once it is", file: DUR,
    edits: [["        this.operatorLifts += this.unclassifiedLifts.get(g) ?? 0;\n", ""]] },
  { name: "index-rejection-taken", what: "a committed rejection answered from the index as a taken unit of one", file: DUR,
    edits: [["{ outcome: takes(a) ? \"taken\" : \"refused\", deliveries: [a] }", "{ outcome: \"taken\", deliveries: [a] }"]] },
  { name: "restart-report-cuts", what: "F3: a restart report that throws cuts the other pending reports of its instance", file: DUR,
    edits: [["    if (this.opts.onBreach) for (const b of P.breaches) {\n      if (this.stopped || m.quarantined) return;\n      try { this.reportCommitted(x, b); } catch (e) { kept(e); }\n    }", "    if (this.opts.onBreach) for (const b of P.breaches) this.reportCommitted(x, b);"]] },
  { name: "restart-schedule-cuts", what: "Q7: a restart schedule that throws cuts the recovery of the other instances", file: DUR,
    edits: [["try { if (s.un) this.opts.unschedule?.(s.t); else this.opts.schedule?.(s.t); } catch (e) { kept(e); }", "if (s.un) this.opts.unschedule?.(s.t); else this.opts.schedule?.(s.t);"]] },
  { name: "restart-error-swallowed", what: "a host error at the restart is swallowed, not thrown at its end", file: DUR,
    edits: [["    this.rethrow(errs);\n    this.rethrow(cut);", "    this.rethrow(cut);"]] },
  { name: "store-breach-report-cuts", what: "Q12: a report of a store breach that throws hides the breach (and cuts the restart)", file: DUR,
    edits: [["try { this.opts.onStoreBreach?.(x, result); } catch (e) { sb.hookError = e; sb.hookFailed = true; }", "this.opts.onStoreBreach?.(x, result);"]] },
  { name: "index-rejection-raises-fence", what: "R3: a retry answered from the index with a committed rejection raises the fence", file: DUR,
    edits: [["inp.generation !== undefined && taken(answer)) {", "inp.generation !== undefined) {"]] },
  { name: "deferred-error-loses-breach", what: "PO11: without onBreach, a host error thrown in place of the answer drops the step's breach", file: DUR,
    edits: [["    if (done?.breach.length && !this.mem(done.x).reported.has(done.id)) {", "    if (false) {"]] },
  { name: "clock-notice-cuts", what: "Q7: a wall clock notice that throws cuts the step", file: DUR,
    edits: [["  } catch { /* a notice only */ }\n}", "  } catch (e) { throw e; }\n}"]] },
  { name: "http-clock-close-dispatch", what: "a timer's callback whose clock read closes the adapter still dispatches the step", file: HTTP,
    edits: [["      if (closed) return;\n      if (t.at - now > 0) { try", "      if (t.at - now > 0) { try"]] },
  { name: "http-clock-close-arm", what: "an arm whose clock read closes the adapter still arms the timer", file: HTTP,
    edits: [["    if (closed) return;\n    timers.set(name, setTimeout(() => {", "    timers.set(name, setTimeout(() => {"]] },
  { name: "http-clock-throw-silent", what: "a clock that throws in a timer's callback is not reported", file: HTTP,
    edits: [["catch (e) { report(e, t); runtime.owe(t.entity); return; }", "catch { runtime.owe(t.entity); return; }"]] },
  { name: "http-rearm-throw-silent", what: "a clock that throws at a timer's re-arm is not reported", file: HTTP,
    edits: [["{ try { arm(t); } catch (e) { report(e, t); } return; }", "{ try { arm(t); } catch { /* lost */ } return; }"]] },
  { name: "publisher-error-loses-breach", what: "PO11: without onBreach, a transport's error thrown at a step drops the step's breach", file: DUR,
    edits: [["    yield* this.guardSteps(errs, refused(answer) && this.later(x, inp) ? this.drainWaiting(x) : this.pumpAll(x, undefined, done !== null && taken(answer)));\n    this.rethrow(errs, done ?", "    yield* refused(answer) && this.later(x, inp) ? this.drainWaiting(x) : this.pumpAll(x, undefined, done !== null && taken(answer));\n    this.rethrow(errs, done ?"]] },
  { name: "transport-throw-wedges", what: "a transport that throws, not having answered, leaves the publisher busy (the unit never handed again)", file: DUR,
    edits: [["const how = p.answer ?? (threw ? \"unknown\" : undefined), from = p.from","const how = p.answer, from = p.from"]] },
  { name: "restart-transport-cuts", what: "a transport that throws at the restart cuts the other instances' publishers", file: DUR,
    edits: [["for (const x of healthy) try { yield* this.pumpAll(x, kept); } catch (e) { kept(e); }", "for (const x of healthy) yield* this.pumpAll(x);"]] },
  { name: "lost-seen-not-judged", what: "R3: a `lost` answer's earlier answering runs not judged against the fence", file: DUR,
    edits: [["...(how === \"lost\" ? seen : [])", "...([] as Peer[])"]] },
  { name: "http-seen-dropped", what: "R3: the sender reports only the last try's answering run (an earlier stale one forgotten)", file: HTTP,
    edits: [["done(\"lost\", seen[seen.length - 1], seen.slice(0, -1), lastBare)", "done(\"lost\", seen[seen.length - 1], undefined, lastBare)"]] },
  { name: "http-unwritten-unknown", what: "a hand-off whose request cannot be built is left unknown, not settled lost", file: HTTP,
    edits: [["if (r === \"unwritten\") continue;", "if (r === \"unwritten\") { done(\"unknown\"); return; }"]] },
  { name: "http-answer-after-close", what: "rule S: an answer that comes after the shutdown is settled (no try cancelled, no check after the try)", file: HTTP,
    edits: [["if (r === \"stopped\" || closed) return;","if (r === \"stopped\") return;"],["    for (const c of [...trying]) c();\n",""]] },
  { name: "http-listen-throw-leaves-timers", what: "a server whose listen throws at once leaves its run's timers armed", file: HTTP,
    edits: [["} catch (e) { quiesce(); reject(e); }\n  });", "} catch (e) { reject(e); }\n  });"]] },
  { name: "pump-queue-cuts", what: "rule H: a transport that throws on one queue cuts the other queues of the instance", file: DUR,
    edits: [["for (const qk of qs) try { yield* this.publishSteps(x, qk, since); } catch (e) { keep(e); }", "for (const qk of qs) yield* this.publishSteps(x, qk, since);"]] },
  { name: "steperror-no-id", what: "PO11: the StepError of a step whose breach reached no onBreach lacks its commit's id", file: DUR,
    edits: [["      se.id = done.id;\n",""]] },
  { name: "peer-stop-lifecycle", what: "rule H: a peer's RunStopped thrown through a transport taken for this run's stop (the publisher left busy)", file: DUR,
    edits: [["(e instanceof RunStopped && this.stopped)","(e instanceof RunStopped)"]] },
  { name: "peer-breach-lifecycle", what: "rule H: a peer's StoreBreach thrown through a transport taken for this run's (the publisher left busy)", file: DUR,
    edits: [["|| (e instanceof StoreBreach && this.ownBreaches.has(e) && e.entity === x); }", "|| (e instanceof StoreBreach); }"]] },
  { name: "unknown-error-replaces-transport", what: "rule H: an onUnknown that throws at the unknown settlement replaces the transport's error", file: DUR,
    edits: [["      yield* this.guardSteps(errs, this.settleSteps(x, qk, token, how, from, seen, bare));","      yield* this.settleSteps(x, qk, token, how, from, seen, bare);"]] },
  { name: "drain-settlement-cuts", what: "rule H: a waiting settlement that throws cuts the ones after it (left for a later drain)", file: DUR,
    edits: [["      yield* this.guardSteps(errs, f());","      yield* f();"]] },
  { name: "http-close-leaves-tries", what: "rule S: the shutdown leaves the tries in flight (their requests and deadlines)", file: HTTP,
    edits: [["    for (const c of [...trying]) c();\n",""]] },
  { name: "refused-steperror-no-id", what: "PO11: a refused step's StepError, its breach committed by the observation commit, without that commit's id", file: DUR,
    edits: [["prior[at + k] ?? (done?.breach.length ? done.id : undefined)", "prior[at + k]"]] },
  { name: "http-timer-breach-no-id", what: "PO11, option (a): the adapter's own onBreach writes a breach without its id", file: HTTP,
    edits: [["${id !== undefined ? ` (id ${id})` : \"\"}",""]] },
  { name: "rejected-delivery-fences", what: "R3, R4: a rejected delivery raises the fence and its echo lifts holds", file: DUR,
    edits: [["const took = unit || takes(last);","const took = true;"]] },
  { name: "stale-fenced-stops", what: "R3: a fenced answer of a stale run of the receiver stops the run", file: DUR,
    edits: [["if (had !== undefined && from.generation < had) {", "if (had !== undefined && from.generation < had && false) {"]] },
  { name: "http-no-peer-after-close", what: "rule S: a hand-off with no peer URL settled lost after the shutdown", file: HTTP,
    edits: [["    // rule S: after the shutdown nothing is sent or settled (a hand-off then stays in flight, as at a crash)\n    if (closed) return;\n",""]] },
  { name: "http-body-uncapped", what: "a request body buffered whatever its size", file: HTTP,
    edits: [["    if (size > cap) { refuse(); return; }\n",""]] },
  { name: "http-timer-delivery-no-id", what: "rule of one report: a timer's breach that the adapter's onBreach reported goes to onError as well", file: HTTP,
    edits: [["        if (d.outcome === \"violation\" && d.violation && !told.has(d.violation)) report(new RefusedStep(d.violation), t);","        if (d.breach?.length) report(new StepError(d.breach), t);\n        if (d.outcome === \"violation\" && d.violation && !told.has(d.violation)) report(new RefusedStep(d.violation), t);"]] },
  { name: "commit-of-unrecorded", what: "PO11: the runtime keeps no commit id for the answers it returns (`commitOf` answers none)", file: DUR,
    edits: [["    if (done && typeof shaped === \"object\" && shaped !== null) this.commitIds.set(shaped, done.id);\n",""]] },
  { name: "steperror-hook-dropped", what: "rule H: a step that threw after a breach drops its onBreach error (no hookError)", file: DUR,
    edits: [["    if (e instanceof StepError && !heldBy(e, \"hookFailed\")) {\n", "    if (e instanceof StepError) return e;\n    if (e instanceof StepError && !heldBy(e, \"hookFailed\")) {\n"]] },
  { name: "http-uncertain-refused", what: "D-FT-1: a failure past the take point answered as a refusal (500), not by closing the connection", file: HTTP,
    edits: [["      if (!fromAck && (status < 200 || status >= 300) && begun !== undefined && runtime.takesBegun !== begun) { req.socket.destroy(); return; }\n",""]] },
  { name: "take-point-not-counted", what: "D-FT-1: a step that began the commit of its input not counted past its take point", file: DUR,
    edits: [["      if (inp) this.takes++;\n",""]] },
  { name: "index-take-not-counted", what: "D-FT-1: a retry found in the response index not counted past its take point", file: DUR,
    edits: [["          this.takes++; // the take point: the input was committed before (`takesBegun`)\n",""]] },
  { name: "http-5xx-refusal", what: "D-FT-1: a 5xx of a receiver outside VIZ taken for proof the unit was not taken (settled lost)", file: HTTP,
    edits: [["        if (r.status >= 500 && !r.from) { done(\"unknown\"); return; }\n",""]] },
  { name: "http-steperror-one-report", what: "rule of one report: a timer's step that threw after a breach goes to onError whole, its breach with it (reported twice)", file: HTTP,
    edits: [["errorsOf(e).forEach((x, k) => { report(", "[e instanceof StepError ? e.cause : e].forEach((x, k) => { report("]] },
  { name: "http-retry-copies", what: "Q16: the transport tries a unit again after a try with no answer, handing a copy the publisher did not count", file: HTTP,
    edits: [["        if (r === null) { done(\"unknown\"); return; }","        if (r === null) continue;"]] },
  { name: "http-max-body-ignored", what: "the option maxBody ignored: every body is capped at 1 MiB", file: HTTP,
    edits: [["  if (maxBody === undefined) return MAX_BODY;","  return MAX_BODY;"]] },
  { name: "copy-input-unmonitored", what: "Theorem 1': an input copy on a provides port without dedup is not monitored", file: DUR,
    edits: [["      return mon;\n    }\n    const seen = [...(own(mon.seen, inp.port) ?? [])];","      return mon;\n    }\n    return mon;\n    const seen = [...(own(mon.seen, inp.port) ?? [])];"]] },
  { name: "copy-out-of-place-unchecked", what: "Theorem 1': a copy that is not the queue's last message (no resend makes it) is not a breach", file: DUR,
    edits: [["        if (own(mon.last, q) !== id && !(anyOrder && ofQueue(id))) found(k, ","        if (false) found(k, "]] },
  { name: "copy-budget-unspent", what: "Theorem 1': an input copy spends no dup of its port's budget", file: DUR,
    edits: [["        if (this.spend(mon, inp.port, 1)) found(k, ","        if (false) found(k, "]] },
  { name: "monitors-not-stored", what: "Theorem 1': the monitors are not written with the commit (a restart forgets the copies counted)", file: DUR,
    edits: [["    let mon = o.mon ?? P.mon;\n", "    let mon = P.mon;\n"]] },
  { name: "seen-unbounded", what: "Q10: the ids a port has seen kept without bound", file: DUR,
    edits: [["seen : seen.slice(-(this.opts.idHorizon ?? 4096));", "seen : seen;"]] },
  { name: "last-unbounded", what: "Q10: a queue's last id kept after its id left the ids seen (the queues kept without bound)", file: DUR,
    edits: [["      if (!(own(mon.seen, port) ?? []).includes(mon.last[k])) delete mon.last[k];\n",""]] },
  { name: "copy-output-uncounted", what: "Theorem 1': a unit handed again is not counted (Q16)", file: DUR,
    edits: [["    const count = again && (asked ??= !!(this.opts.copies ? this.opts.copies(u.queue) : !learned));","    const count = false;"]] },
  { name: "copies-default-none", what: "Theorem 1': by default no receiver acts on copies (a peer that does is not monitored)", file: DUR,
    edits: [["(this.opts.copies ? this.opts.copies(u.queue) : !learned)","(this.opts.copies ? this.opts.copies(u.queue) : false)"]] },
  { name: "copies-default-counts-vizpeer", what: "Q16: by default a learned VIZ peer is counted too (its copies spend budgets the model does not spend)", file: DUR,
    edits: [["(this.opts.copies ? this.opts.copies(u.queue) : !learned)","(this.opts.copies ? this.opts.copies(u.queue) : true)"]] },
  { name: "copies-default-skips-unheard", what: "Q16: by default only a receiver known outside VIZ is counted (one not heard from yet is not)", file: DUR,
    edits: [["const learned = p.heard.ok && p.heard.store !== undefined && (peer === undefined || p.heard.store === peer);","const learned = peer === undefined || (p.heard.ok && p.heard.store === peer);"]] },
  { name: "copies-peer-by-port", what: "Q16: a unit handed again uncounted whenever the port names a VIZ peer, whatever answered its earlier attempts (a receiver outside VIZ that took it, its answer lost, acts on the copy uncounted)", file: DUR,
    edits: [["const learned = p.heard.ok && p.heard.store !== undefined && (peer === undefined || p.heard.store === peer);","const learned = peer !== undefined;"]] },
  { name: "copies-unheaded-answer-vouches", what: "Q16: an attempt answered without fencing headers (`unknown`, a takeover whose answer was lost) leaves the unit vouched for by the learned peer", file: DUR,
    edits: [["    if (!from || bare || (p.heard.store !== undefined && p.heard.store !== from.store)) p.heard.ok = false;\n    else p.heard.store = from.store;","    if (from) p.heard.store = from.store;"]] },
  { name: "copies-restart-vouched", what: "Q16: a unit an earlier run handed, its attempts unheard by this run, handed again uncounted to the learned peer", file: DUR,
    edits: [["p.heard = { unit: u.keys.join(), ok: !again };","p.heard = { unit: u.keys.join(), ok: true };"]] },
  { name: "copies-peer-kept-outside", what: "Q16: a receiver outside VIZ that takes a unit leaves the port's learned VIZ peer (its hand-offs then uncounted)", file: DUR,
    edits: [["    else if (o.answeredOn && Object.hasOwn(peers, o.answeredOn.port)) delete peers[o.answeredOn.port];\n",""]] },
  { name: "id-horizon-zero", what: "Q10: an idHorizon of 0 taken (`slice(-0)` keeps every id: the ids unbounded)", file: DUR,
    edits: [["    wholeOption(\"idHorizon\", opts.idHorizon, 1);\n",""]] },
  { name: "occurrences-skip-report", what: "PO11, rule H: an onOccurrences that throws after a step skips its breach report", file: "runtime/index.ts",
    edits: [["      try { this.identify(entity, fresh); } catch (h) { first ??= { e: h }; }","      this.identify(entity, fresh);"]] },
  { name: "occurrences-second-error-wins", what: "PO11, rule H: after a step, an onBreach that throws after an onOccurrences that threw replaces the first error", file: "runtime/index.ts",
    edits: [["      try { this.opts.onBreach?.(entity, r.breach, \"outcome\" in r ? (r as unknown as Delivery) : undefined); } catch (h) { first ??= { e: h }; }","      this.opts.onBreach?.(entity, r.breach, \"outcome\" in r ? (r as unknown as Delivery) : undefined);"]] },
  { name: "occurrences-replace-steperror", what: "PO11, rule H: an onOccurrences that throws after a step that throws replaces its StepError", file: "runtime/index.ts",
    edits: [["      try { this.identify(entity, fresh); } catch (h) { fail(h); }","      this.identify(entity, fresh);"]] },
  { name: "tick-occurrences-unsifted", what: "PO11 (i): a tick reports again, under a new id, an occurrence a refused unit recorded", file: DUR,
    edits: [["      const sifted = this.sift(x, P, cap.breach, cap.occ);\n      occ = sifted","      const sifted = { breach: [...cap.breach], occ: [] as string[] };\n      occ = sifted"]] },
  { name: "step-occurrences-unsifted", what: "PO11 (i): a step (refused or taken) reports again, under a new id, an occurrence a refused unit recorded", file: DUR,
    edits: [["    const sifted = this.sift(x, P, cap.breach, cap.occ);\n    const breach","    const sifted = unit ? this.sift(x, P, cap.breach, cap.occ) : { breach: [...cap.breach], occ: [] as string[], known: false, knownId: undefined };\n    const breach"]] },
  { name: "redelivery-counted-as-copy", what: "Theorem 1', F9: a broker's redelivery on a port that may act on copies counted as a copy (spending a dup)", file: DUR,
    edits: [["      else if (!redelivers) {","      else {"]] },
  { name: "unit-copy-unseen", what: "Theorem 1': on a requires or dedup port, an id repeated within one unit not counted as a copy (no dup spent)", file: DUR,
    edits: [["        if (!seen.has(id)) seen.add(id);\n        else if (this.spend(mon, inp.port, 1))","        if (seen.has(id) && this.spend(mon, inp.port, 1))"]] },
  { name: "dead-letter-redelivers", what: "Theorem 1', F9: a port with a dead letter but no redelivery taken for one whose broker redelivers (its copies spend no dup)", file: DUR,
    edits: [["Object.hasOwn(broker, inp.port) && !!broker[inp.port].redeliver;","Object.hasOwn(broker, inp.port);"]] },
  { name: "broker-ids-unkept", what: "Q10: a port whose broker redelivers keeps no ids in the monitors (a retry beyond the response horizon runs again)", file: DUR,
    edits: [["    if (!this.actsOnCopies(inp.port)) {\n      if (redelivers) return mon;","    if (redelivers) return mon;\n    if (!this.actsOnCopies(inp.port)) {"]] },
  { name: "known-not-kept", what: "PO11 (i): the occurrences recorded not kept past their report (a later run's tick reports one again)", file: DUR,
    edits: [["[...Object.entries(P.known), ...P.breaches","[...P.breaches"]] },
  { name: "known-never-dropped", what: "PO11 (i): the occurrences recorded kept once the committed counts have passed them (unbounded)", file: DUR,
    edits: [["    const kept = this.unabsorbed(known, inst);","    const kept = known;"]] },
  { name: "known-all-dropped", what: "PO11 (i): a commit of another instance drops every occurrence known, also one its monitors did not observe (reported again later under a new id)", file: DUR,
    edits: [["    const kept = this.unabsorbed(known, inst);","    const kept = inst === P.inst ? known : {};"]] },
  { name: "a1-by-count", what: "PO11 (i), A1: an arming past its lag identified by the number of the lag observation that found it (a retry of a refused unit, its clock moved on, finds it on another step and reports it again)", file: "runtime/index.ts",
    edits: [["  private observeLag(inst: Instance, s: State, now: number, fresh: string[]) {\n","  private observeLag(inst: Instance, s: State, now: number, fresh: string[]) {\n    const n = this.observation(inst, \"A1\" as Monitor);\n"],
      ["      const a = this.arming(inst.gen, x);","      const a = { name: x.gen ?? x.what, g: n };"],
      ["    return !held || (d?.lagged ?? []).includes(id);","    return g <= (d?.obs?.[\"A1\" as Monitor] ?? 0);"]] },
  { name: "a1-absorbed-unobserved", what: "PO11 (i), A1: an arming past its lag absorbed by any commit while it is armed, also one whose lag monitor did not run (a timeline-window rejection, a keyed deferral)", file: "runtime/index.ts",
    edits: [["    return !held || (d?.lagged ?? []).includes(id);","    return true;"]] },
  { name: "a1-rearmed-kept", what: "PO11 (i), A1: an arming past its lag kept in the occurrences known after its deadline was armed again or ended", file: "runtime/index.ts",
    edits: [["    return !held || (d?.lagged ?? []).includes(id);","    return d !== null && (d.lagged ?? []).includes(id);"]] },
  { name: "a2-shared-counter", what: "PO11 (i), A2: a move back numbered by the observations of every monitor (a tick inside the date ranges numbers it apart)", file: "runtime/index.ts",
    edits: [["    const n = this.observation(inst, \"A2\");","    const n = this.observation(inst, \"A3\");"]] },
  { name: "known-unit-error-no-id", what: "PO11 (i): the StepError of a refused unit's retry, its occurrences recorded before, without their id", file: DUR,
    edits: [["prior[at + k] ?? (done?.breach.length ? done.id : undefined)", "(prior[at + k] === undefined && done?.breach.length ? done.id : undefined)"]] },
  { name: "copy-breach-not-answered", what: "Theorem 1': a copy's breach left out of its delivery's answer (and of the response recorded)", file: DUR,
    edits: [["        if (d) d.breach = [...(d.breach ?? []), t];\n",""]] },
  { name: "copy-monitor-rejected", what: "Theorem 1': a rejected delivery's id recorded by the copy monitors (its first receipt later taken for a copy out of place)", file: DUR,
    edits: [["      const mon = inp && took ? this.takeCopies(","      const mon = inp ? this.takeCopies("]] },
  { name: "copies-option-ignored", what: "Q16: an explicit copies option is ignored for the default", file: DUR,
    edits: [["(this.opts.copies ? this.opts.copies(u.queue) : !learned)","!learned"]] },
  { name: "count-not-committed", what: "Theorem 1': the count of a unit handed again is not committed (a later run counts from zero)", file: DUR,
    edits: [["{ step: \"observation\", breach, mon, trace: { copies: { port, ids } } });","{ step: \"observation\", breach, mon: P.mon, trace: { copies: { port, ids } } });"]] },
  { name: "count-after-handoff", what: "Theorem 1': a unit handed again is handed before its count is committed (a crash between hands a copy uncounted)", file: DUR,
    edits: [["      if (count) {\n        const had = p.counted,","      yield \"pi1\";\n      if (count) {\n        const had = p.counted,"],["      yield \"pi1\";\n      // R3: the echo","      // R3: the echo"]] },
  { name: "seen-monitor-ignored", what: "Q10: a retry on a provides port without dedup whose commit left the horizon is run again (the monitors' ids not read)", file: DUR,
    edits: [[" || (own(P.mon.seen, port) ?? []).includes(id);",";"]] },
  { name: "record-drop-unchecked", what: "Q10: a copy whose dedup record left the retention runs its handler", file: DUR,
    edits: [["        if (gone.length) found =","        if (false) found ="]] },
  { name: "records-unbounded", what: "Q10: the dedup records kept beyond the model's are not bounded by the retention", file: "runtime/index.ts",
    edits: [["      if (n > (keep?.records ?? DEDUP_KEEP)) {","      if (n > DEDUP_KEEP) {"]] },
  { name: "dropped-set-other-port", what: "Q10: a prune reads the ids seen of the first port it meets for every dropped record (one kept on another port is kept or forgotten by the wrong numbers)", file: "runtime/index.ts",
    edits: [["        let nums = kept.get(p);\n", "        let nums = kept.values().next().value;\n"]] },
  { name: "dropped-unrecorded", what: "Q10: a dedup record dropped is forgotten (a copy of it is taken for a new message)", file: "runtime/index.ts",
    edits: [["        if (keep && [...inst.seen[r.p].values()].includes(r.id)) (inst.dropped ??= new Set()).add(ddKey(r.p, r.k, r.id));\n",""]] },
  { name: "finding-id-per-run", what: "PO11 (ii): a finding's id carries the run's generation (a later run reports it under another id)", file: DUR,
    edits: [["const b: PendingBreach = { id: findingId(x, inp.port, inp.conv, inp.ids, kind), breach: [text] };","const b: PendingBreach = { id: `${findingId(x, inp.port, inp.conv, inp.ids, kind)}.${this.g}`, breach: [text] };"]] },
  { name: "finding-uncommitted", what: "PO11 (ii): a finding before any step is reported with no commit (a crash before the report loses it)", file: DUR,
    edits: [["    if (!P.breaches.some((e) => e.id === b.id)) yield* this.commitSteps(x, D, r6, P, P.inst, { step: \"observation\", breach: b.breach, id: b.id });\n",""]] },
  { name: "finding-reported-twice", what: "PO11 (ii): a finding is reported again at each attempt within a run", file: DUR,
    edits: [["    if (this.mem(x).reported.has(b.id)) return { b, report: false };\n",""], ["if (!tell || m.reported.has(b.id)) return;","if (!tell) return;"]] },
  { name: "finding-committed-again", what: "PO11 (ii): a finding this run has reported is committed again at a later attempt, once a commit has dropped it from the payload", file: DUR,
    edits: [["    if (this.mem(x).reported.has(b.id)) return { b, report: false };\n",""]] },
  { name: "occurrence-id-by-commit", what: "PO11 (i): a refused unit's breach identified by the commit that records it (each retry a new id)", file: DUR,
    edits: [["        committed = { c, id: id ?? c,","        committed = { c, id: c,"]] },
  { name: "occurrence-recorded-again", what: "PO11 (i): a retry of a refused unit records and reports again the occurrences already recorded", file: DUR,
    edits: [["    const keep = all.map((o) => !had.has(o));","    const keep = all.map(() => true);"]] },
  { name: "occurrence-identity-unstable", what: "PO11 (i): an episode's identity counted from the attempts, not the ledger (a retry observes a new one)", file: "runtime/index.ts",
    edits: [["    const n = (obs[a] ?? 0) + 1;\n    obs[a] = n;","    const n = (this.attempts = (this.attempts ?? 0) + 1);\n    obs[a] = n;"]] },
  { name: "a3-episode-unnumbered", what: "PO11 (i), A3: an episode identified by its monitor alone (two that refused units find share one id: the second is not reported)", file: "runtime/index.ts",
    edits: [["`A3|${n}`);", "`A3|${Math.min(n, 1)}`);"]] },
  { name: "unit-observations-dropped", what: "PO11 (i): what a refused unit's attempt observed of the world is dropped with the unit (an episode it found is reported twice, or the next one never)", file: DUR,
    edits: [["this.inner.observed(x, P.inst, cap.occ)", "P.inst"]] },
  { name: "unit-range-forgotten", what: "PO11 (i), A3: a refused unit's commit keeps the ledger of the date ranges as before the unit", file: "runtime/index.ts",
    edits: [["origin: a.origin, outside: a.outside, ", "origin: a.origin, "]] },
  { name: "unit-zones-forgotten", what: "PO11 (i), A5: a refused unit's commit keeps the ledger of the host's tz data as before the unit", file: "runtime/index.ts",
    edits: [["...(a.tz ? { tz: a.tz } : {}), ...(a.obs", "...(b.tz ? { tz: b.tz } : {}), ...(a.obs"]] },
  { name: "unit-reading-forgotten", what: "PO11 (i), A2: a refused unit's commit keeps the counters as before the unit", file: "runtime/index.ts",
    edits: [["...(a.state.tl ? { tl: a.state.tl } : {}) }, late, origin: a.origin,", "}, late, origin: a.origin,"]] },
  { name: "unit-counts-forgotten", what: "PO11 (i): a refused unit's commit keeps the counts of the observations as before the unit (the next occurrence gets the number of one recorded)", file: "runtime/index.ts",
    edits: [["...(a.obs ? { obs: a.obs } : {}) };\n  }", "...(b.obs ? { obs: b.obs } : {}) };\n  }"]] },
  { name: "unit-found-uncounted", what: "PO11 (i): a refused unit that finds an occurrence and leaves the ledgers as they were commits no count (an episode begun and ended in it)", file: "runtime/index.ts",
    edits: [["late.join() === b.late.join() && !found.some((o) => o !== null && /^A[235]\\|/.test(o))) return before;", "late.join() === b.late.join()) return before;"]] },
  { name: "unit-end-uncommitted", what: "PO11 (i): a refused unit that finds no breach commits nothing (the end of an episode, or a counter's reading, is lost)", file: DUR,
    edits: [["const inst = refused && unit ? this.inner.observed(", "const inst = refused && unit ? !cap.breach.length ? P.inst : this.inner.observed("]] },
  { name: "unit-new-entity-forgotten", what: "PO11 (i): a unit refused whole on an entity with no stored instance leaves none (its episode is found again)", file: "runtime/index.ts",
    edits: [["    const a = dataOf(i);\n    let b = before;\n", "    if (!before) return before;\n    const a = dataOf(i);\n    let b = before;\n"]] },
  { name: "unit-time-kept", what: "PO11 (i): the instance a refused unit leaves on a new entity has the instant of the unit's last member (an earlier entry is refused: the clock went back)", file: "runtime/index.ts",
    edits: [["...(i.made !== undefined ? { now: i.made } : {})", "...(i.state.now !== undefined ? { now: i.state.now } : {})"]] },
  { name: "unit-made-at-zero", what: "PO11 (i): the instance a refused unit leaves on a new entity has no instant (0), not the one it was made at", file: "runtime/index.ts",
    edits: [["{ ...s.state, ...(i.made !== undefined ? { now: i.made } : {}) }", "s.state"]] },
  { name: "unit-key-forgotten", what: "PO11 (i): the instance a refused unit leaves on a new entity of a component with a key has the initial key, not the entity's", file: "runtime/index.ts",
    edits: [["      const s = this.sem.initial(i.state.ik !== undefined ? { key: i.state.ik } : {});\n      if (s.k !== \"ok\") return before;", "      const s = this.sem.initial({});\n      if (s.k !== \"ok\") return before;"]] },
  { name: "unit-key-default", what: "PO11 (i): the instance a refused unit leaves on a new entity has the runtime's key of the entity, not the host's (instanceKey)", file: "runtime/index.ts",
    edits: [["      const s = this.sem.initial(i.state.ik !== undefined ? { key: i.state.ik } : {});\n      if (s.k !== \"ok\") return before;", "      const s = this.sem.initial(this.sem.opts.per ? { key: Runtime.instanceKey(entity) } : {});\n      if (s.k !== \"ok\") return before;"]] },
  { name: "unit-moves-unspent", what: "PO11 (i), A2: a refused unit's commit keeps the counter's reading and not the moves back it spent", file: "runtime/index.ts",
    edits: [["{ tl: a.state.tl } : {}) }, late", "{ tl: { ...a.state.tl, r: b.state.tl!.r } } : {}) }, late"]] },
  { name: "unit-generations-kept", what: "PO11 (i): a refused unit's commit keeps the generations it gave (the timer armed before it is stale)", file: "runtime/index.ts",
    edits: [["return { ...rest, state: { ...b.state, ...(a.state.tl", "return { ...rest, gen: a.gen, state: { ...b.state, ...(a.state.tl"]] },
  { name: "unit-deferral-forgotten", what: "PO11 (i): a unit refused because a member is deferred keeps nothing of what it observed", file: DUR,
    edits: [["const inst = refused && unit ? this.inner.observed(", "const inst = refused && unit ? last?.outcome === \"deferred\" ? P.inst : this.inner.observed("]] },
  { name: "unit-one-zone", what: "PO11 (i), A5: a refused unit's commit keeps the episode of one zone alone", file: "runtime/index.ts",
    edits: [["{ tz: a.tz } : {}), ...(a.obs", "{ tz: a.tz.slice(0, 1) } : {}), ...(a.obs"]] },
  { name: "unit-responses-kept", what: "PO11 (i): a refused unit's commit keeps every response reported late, also of a trigger inside the unit", file: "runtime/index.ts",
    edits: [["...(i.past?.dropped ?? []), ...a.late])].filter((e) => owed.has(e))", "...(i.past?.dropped ?? []), ...a.late])]"]] },
  { name: "unit-responses-forgotten", what: "PO11 (i): a refused unit's commit forgets the responses it reported late (each retry reports them again)", file: "runtime/index.ts",
    edits: [["[...new Set([...b.late, ...(i.past?.dropped ?? []), ...a.late])]", "[...new Set([...b.late])]"]] },
  { name: "unit-responses-answered", what: "PO11 (i): a refused unit's commit forgets a response it reported late when a later member answered it", file: "runtime/index.ts",
    edits: [["...(i.past?.dropped ?? []), ...a.late])]", "...a.late])]"]] },
  { name: "unit-responses-uncommitted", what: "PO11 (i): a refused unit that reported a response late, and observed nothing else, commits nothing", file: "runtime/index.ts",
    edits: [["seen(a) === seen(b) && late.join() === b.late.join() && ", "seen(a) === seen(b) && "]] },
  { name: "responses-never-dropped", what: "PO11: the ledger of the responses reported late keeps those answered (it grows with the run)", file: "runtime/index.ts",
    edits: [["if (!owed.has(e)) { inst.late.delete(e);", "if (false) { inst.late.delete(e);"]] },
  { name: "responses-all-dropped", what: "PO11: a step forgets the responses reported late that are still owed (the next one reports them again)", file: "runtime/index.ts",
    edits: [["if (!owed.has(e)) { inst.late.delete(e);", "if (true) { inst.late.delete(e);"]] },
  { name: "responses-untold-entered", what: "PO11: a run without onViolation enters the responses it found late as reported (a later run that has it never reports them)", file: "runtime/index.ts",
    edits: [["        if (!tell) break;\n", ""], ["        tell.call(this.opts, this.entityOf(inst), v,", "        tell?.call(this.opts, this.entityOf(inst), v,"]] },
  { name: "responses-tick-forgets", what: "PO11: a tick forgets the responses reported late that are still owed", file: "runtime/index.ts",
    edits: [["    this.forgetLag(inst, null);\n    this.forgetLate(inst);", "    this.forgetLag(inst, null);\n    inst.late.clear();"]] },
  { name: "responses-timer-forgets", what: "PO11: a timer's step forgets the responses reported late that are still owed", file: "runtime/index.ts",
    edits: [["    this.forgetLag(inst, act);\n    this.forgetLate(inst);", "    this.forgetLag(inst, act);\n    if (act.type !== \"deliver\") inst.late.clear(); else this.forgetLate(inst);"]] },
  { name: "hook-late-detached", what: "a late response's report calls onViolation apart from the host's options (a hook that reads `this` throws, and the response is never reported)", file: "runtime/index.ts",
    edits: [["        tell.call(this.opts, this.entityOf(inst), v,", "        tell(this.entityOf(inst), v,"]] },
  { name: "hook-clock-detached", what: "the host's clock called apart from its options by the 0.1 runtime", file: "runtime/index.ts",
    edits: [["clock ? clock.call(this.opts) : Date.now()", "clock ? clock() : Date.now()"]] },
  { name: "hook-counter-detached", what: "a timeline's counter called apart from `counters`", file: "runtime/index.ts",
    edits: [["const v = read.call(counters);", "const v = read();"]] },
  { name: "hook-external-detached", what: "an external called apart from `externals` by the 0.1 runtime", file: "runtime/index.ts",
    edits: [["const got = f.apply(externals, args);", "const got = f(...args);"]] },
  { name: "hook-fresh-detached", what: "the host's source of new values called apart from its options", file: "runtime/index.ts",
    edits: [["(type) => f.call(opts, type) :", "(type) => f(type) :"]] },
  { name: "hook-key-detached", what: "`instanceKey` called apart from the host's options", file: "runtime/index.ts",
    edits: [["of ? of.call(this.opts, entity) :", "of ? of(entity) :"]] },
  { name: "hook-copies-detached", what: "`copies` called apart from the host's options", file: DUR,
    edits: [["(this.opts.copies ? this.opts.copies(u.queue) : !learned)", "(this.opts.copies ?? (() => !learned))(u.queue)"]] },
  { name: "hook-outside-detached", what: "`outside` called apart from the host's options", file: DUR,
    edits: [["(q: Queue) => (this.opts.outside ? this.opts.outside(q) : true)", "this.opts.outside ?? (() => true)"]] },
  { name: "hook-schedule-detached", what: "`schedule` called apart from the host's options by the durable runtime", file: DUR,
    edits: [["else this.opts.schedule?.(s.t); } catch (e) { kept(e); }", "else (0, this.opts.schedule)?.(s.t); } catch (e) { kept(e); }"]] },
  { name: "hook-external-durable-detached", what: "an external called apart from `externals` by the durable runtime", file: DUR,
    edits: [["(f as (...a: unknown[]) => unknown).apply(given, a)", "(f as (...a: unknown[]) => unknown)(...a)"]] },
  { name: "hooks-of-a-copy", what: "the durable runtime's 0.1 runtime calls the host's hooks on a copy of its options", file: DUR,
    edits: [["    return optionsOver(host, {", "    return optionsOver({ ...host }, {"]] },
  { name: "hooks-of-the-adapter", what: "serveHttp's runtime calls the host's hooks on a copy of its options", file: HTTP,
    edits: [["optionsOver(rt, {", "optionsOver({ ...rt }, {"]] },
  { name: "hooks-of-the-durable-adapter", what: "serveDurable's runtime calls the host's hooks on a copy of its options", file: HTTP,
    edits: [["optionsOver(opts, {", "optionsOver({ ...opts }, {"]] },
  { name: "hooks-own-alone", what: "a hook that is a method of the host's class, or inherited, is not found", file: "runtime/hooks.ts",
    edits: [["const v = Reflect.get(host, k) as unknown;", "const v = (Object.prototype.hasOwnProperty.call(host, k) ? Reflect.get(host, k) : undefined) as unknown;"]] },
  { name: "hooks-unbound", what: "a hook of the host's options called as a method of the runtime's", file: "runtime/hooks.ts",
    edits: [[".bind(host) : v;", " : v;"]] },
  { name: "hooks-getter-apart", what: "a getter of the host's options read apart from them", file: "runtime/hooks.ts",
    edits: [["const v = Reflect.get(host, k) as unknown;", "const v = Reflect.get(host, k, over) as unknown;"]] },
  { name: "hook-pure-again-detached", what: "the second call of a pure external (`checkPure`) made apart from `externals`", file: "runtime/index.ts",
    edits: [["const again = f.apply(externals, args);", "const again = f(...args);"]] },
  { name: "hook-owed-detached", what: "`onOwed` called apart from the host's options", file: DUR,
    edits: [["this.opts.onOwed?.(entity);", "(0, this.opts.onOwed)?.(entity);"]] },
  { name: "hook-deferred-detached", what: "`onDeferred` called apart from the host's options", file: DUR,
    edits: [["tell.call(this.opts, x, p.h, release);", "tell(x, p.h, release);"]] },
  { name: "hook-store-breach-detached", what: "`onStoreBreach` called apart from the host's options", file: DUR,
    edits: [["this.opts.onStoreBreach?.(x, result);", "(0, this.opts.onStoreBreach)?.(x, result);"]] },
  { name: "hook-point-detached", what: "`hook` called apart from the host's options", file: DUR,
    edits: [["this.opts.hook?.(r.value, entity);", "(0, this.opts.hook)?.(r.value, entity);"]] },
  { name: "hook-observe-detached", what: "`observe` called apart from the host's options, at a commit alone", file: DUR,
    edits: [["this.opts.observe?.({ t: \"commit\",", "(0, this.opts.observe)?.({ t: \"commit\","]] },
  { name: "hook-unknown-detached", what: "`onUnknown` called apart from the host's options, at a settlement cut alone", file: DUR,
    edits: [["if (mine && !committed && h) this.guard(errs, () => this.opts.onUnknown?.(x, h));", "if (mine && !committed && h) this.guard(errs, () => (0, this.opts.onUnknown)?.(x, h));"]] },
  { name: "hook-lost-detached", what: "`onLost` called apart from the adapter's options", file: HTTP,
    edits: [["opts.onLost?.(o, why);", "(0, opts.onLost)?.(o, why);"]] },
  { name: "hook-lost-tested-before", what: "`onLost` taken for there still at the microtask that calls it", file: HTTP,
    edits: [["    queueMicrotask(() => {\n      try {\n        const r: unknown = opts.onLost?.(o, why);", "    if (opts.onLost) queueMicrotask(() => {\n      try {\n        const r: unknown = opts.onLost!(o, why);"]] },
  { name: "hook-error-detached", what: "`onError` called apart from the options of serveDurable", file: HTTP,
    edits: [["      const r: unknown = tell.call(opts, err, t);\n      if (r !== null && (typeof r === \"object\" || typeof r === \"function\") && typeof (r as PromiseLike<unknown>).then === \"function\")\n", "      const r: unknown = tell(err, t);\n      if (r !== null && (typeof r === \"object\" || typeof r === \"function\") && typeof (r as PromiseLike<unknown>).then === \"function\")\n"]] },
  { name: "late-hook-read-once", what: "PO11: onViolation read once for the responses late at a step (one that takes itself away is called again)", file: "runtime/index.ts",
    edits: [["    for (const x of this.sem.alarms(s)) {\n      if (now - x.h > x.b && !inst.late", "    const tell = this.opts.onViolation;\n    for (const x of this.sem.alarms(s)) {\n      if (now - x.h > x.b && !inst.late"], ["        const tell = this.opts.onViolation;\n", ""]] },
  { name: "late-entered-untold", what: "PO11: a response late is entered before onViolation is found gone", file: "runtime/index.ts",
    edits: [["        if (!tell) break;\n        inst.late.add(`${x.property}|${x.h}`);\n", "        inst.late.add(`${x.property}|${x.h}`);\n        if (!tell) break;\n"]] },
  { name: "late-all-entered-first", what: "PO11: the responses late at one step all entered, then told (an onViolation that throws at the first leaves the second entered and never told)", file: "runtime/index.ts",
    edits: [["        inst.late.add(`${x.property}|${x.h}`);\n", "        for (const y of this.sem.alarms(s)) if (now - y.h > y.b) inst.late.add(`${y.property}|${y.h}`);\n"]] },
  { name: "told-breach-by-presence", what: "rule of one report: serveHttp tells onError a timer's breach that an onBreach since gone was told", file: HTTP,
    edits: [["d.breach?.length && !told.has(d.breach)", "d.breach?.length && !rt.onBreach"]] },
  { name: "told-error-by-presence", what: "the same, at a timer's step that throws", file: HTTP,
    edits: [["if (!told.has(e.breach))", "if (!rt.onBreach)"]] },
  { name: "told-refusal-by-presence", what: "the same, of a refused step and onViolation", file: HTTP,
    edits: [["d.violation && !told.has(d.violation)) report(new RefusedStep(d.violation));", "d.violation && !rt.onViolation) report(new RefusedStep(d.violation));"]] },
  { name: "told-refusal-by-presence-durable", what: "the same, in serveDurable", file: HTTP,
    edits: [["d.violation && !told.has(d.violation)) report(new RefusedStep(d.violation), t);", "d.violation && !opts.onViolation) report(new RefusedStep(d.violation), t);"]] },
  { name: "told-commit-by-presence", what: "rule H: a breach told to an onBreach that took itself away and threw is carried by the error too", file: DUR,
    edits: [["!this.mem(done.x).reported.has(done.id)", "!this.opts.onBreach"]] },
  { name: "view-tells-the-host", what: "a snapshot tells the host's onBreach what its view finds", file: DUR,
    edits: [["unschedule: undefined, onBreach: undefined, onOccurrences", "unschedule: undefined, onOccurrences"]] },
  { name: "tick-told-not-owed", what: "rule O: a tick refused for a clock that went back calls onOwed and leaves its instance owing nothing", file: DUR,
    edits: [["catch (e) { this.wentBack(e); throw e; }\n      // PO11 (i)", "catch (e) { this.opts.onOwed?.(x); throw e; }\n      // PO11 (i)"]] },
  { name: "responses-timeout-forgets", what: "PO11: a contract timeout's step forgets the responses reported late that are still owed", file: "runtime/index.ts",
    edits: [["    this.forgetLag(inst, act);\n    this.forgetLate(inst);", "    this.forgetLag(inst, act);\n    if (act.type === \"timeout\") inst.late.clear(); else this.forgetLate(inst);"]] },
  { name: "responses-tick-outside-forgets", what: "PO11: a tick outside the ranges of the date clocks forgets the responses reported late", file: "runtime/index.ts",
    edits: [["    if (out) return { late: [] };\n    s.now = now;", "    if (out) { inst.late.clear(); return { late: [] }; }\n    s.now = now;"]] },
  { name: "responses-tick-outside-told", what: "PO11: a tick outside the ranges of the date clocks returns the responses owed as late", file: "runtime/index.ts",
    edits: [["    if (out) return { late: [] };\n    s.now = now;", "    if (out) return { late: this.sem.alarms(s).filter((x) => now - x.h > x.b).map((x) => x.property) };\n    s.now = now;"]] },
  { name: "responses-entered-after-hook", what: "PO11, rule H: a late response entered after the hook is called (one that throws is called, and throws, at every step)", file: "runtime/index.ts",
    edits: [["        inst.late.add(`${x.property}|${x.h}`);\n", ""], ["{ outcome: \"violation\", events: [], sent: [], violation: v });\n      }", "{ outcome: \"violation\", events: [], sent: [], violation: v });\n        inst.late.add(`${x.property}|${x.h}`);\n      }"]] },
  { name: "tick-clock-back", what: "a tick at a clock that went back lowers the instance's instant (a step before one already taken is then taken)", file: "runtime/index.ts",
    edits: [["    if (!out) this.notBack(s, now);\n", ""]] },
  { name: "tick-clock-back-observed", what: "PO11, A5: a tick refused for a clock that went back observes the host's tz data all the same, and the occurrence it found is not committed", file: "runtime/index.ts",
    edits: [["    if (!out) this.notBack(s, now);\n    this.observeClock(inst, now, out, fresh);\n", "    this.observeClock(inst, now, out, fresh);\n    if (!out) this.notBack(s, now);\n"]] },
  { name: "tick-before-ranges-refused", what: "a tick before the ranges of the date clocks is refused as one at a clock that went back: outside_date_range is not told", file: "runtime/index.ts",
    edits: [["    if (!out) this.notBack(s, now);\n", "    this.notBack(s, now);\n"]] },
  { name: "tick-before-ranges-passes", what: "a tick outside the ranges of the date clocks sets the instance's instant (before them, a step below one already taken is then taken)", file: "runtime/index.ts",
    edits: [["    if (out) return { late: [] };\n    s.now = now;\n", "    if (out) { inst.state.now = now; return { late: [] }; }\n    s.now = now;\n"]] },
  { name: "tick-clock-back-unmarked", what: "rule O: a tick at a clock that went back leaves the instance owing nothing", file: DUR,
    edits: [["try { out = this.inner.tick(x); } catch (e) { this.wentBack(e); throw e; }", "out = this.inner.tick(x);"]] },
  { name: "unit-key-asked-again", what: "PO11 (i): the instance a refused unit leaves on a new entity asks the host's instanceKey again (one that throws loses what the unit observed; another answer changes the key)", file: "runtime/index.ts",
    edits: [["      const s = this.sem.initial(i.state.ik !== undefined ? { key: i.state.ik } : {});", "      const s = this.initialOf(entity);"]] },
  { name: "steperror-ids-equal-exchanged", what: "PO11: the ids of a StepError whose breaches all have one text given to each other's", file: DUR,
    edits: [["        const had = thrown.ids;\n", "        const had = thrown.ids;\n        if (new Set(thrown.breach).size === 1) ids.reverse();\n"]] },
  { name: "responses-one-property", what: "PO11: the ledger of the responses reported late keeps that of the first property alone", file: "runtime/index.ts",
    edits: [["new Set(this.sem.alarms(s).map((x) =>", "new Set(this.sem.alarms(s).slice(0, 1).map((x) =>"]] },
  { name: "responses-refused-alone", what: "PO11: a step refused alone forgets the response it reported late (each retry reports it again)", file: DUR,
    edits: [["this.inner.observed(x, P.inst, cap.occ) : this.inner.exportInstance(x);", "this.inner.observed(x, P.inst, cap.occ) : refused && P.inst && this.inner.exportInstance(x) ? { ...this.inner.exportInstance(x)!, late: P.inst.late } : this.inner.exportInstance(x);"]] },
  { name: "responses-deferred-forgotten", what: "PO11 (i): a unit refused because a member waits for a receipt forgets the response it reported late", file: DUR,
    edits: [["const inst = refused && unit ? this.inner.observed(x, P.inst, cap.occ) :", "const inst = refused && unit ? ((o) => last?.outcome === \"deferred\" && o && P.inst ? { ...o, late: P.inst.late } : o)(this.inner.observed(x, P.inst, cap.occ)) :"]] },
  { name: "responses-tick-uncommitted", what: "PO11: a tick that only drops entries of responses answered commits nothing", file: DUR,
    edits: [[" late: i?.late ?? [], origin: i?.origin", " origin: i?.origin"]] },
  { name: "instance-field-unlisted", what: "PO11 (i): a new field of the persisted instance, of which nothing says whether a refused unit's commit keeps it", file: "runtime/index.ts",
    edits: [["    state: i.state, inflight: [...i.inflight],", "    state: i.state, entries: i.gen.size, inflight: [...i.inflight],"]] },
  { name: "a3-range-late", what: "PO11, A3: the ranges of the date clocks judged 20 ms late (an episode begins, and ends, after the clock did)", file: "runtime/index.ts",
    edits: [["this.sem.syncDates({ ...s, now, dk:", "this.sem.syncDates({ ...s, now: now - 20, dk:"]] },
  { name: "tick-observes-nothing", what: "PO11, A3 and A5: a tick observes neither the ranges nor the host's tz data", file: "runtime/index.ts",
    edits: [["    this.observeClock(inst, now, out, fresh);\n    if (out) return { late: [] };", "    if (out) return { late: [] };"]] },
  { name: "a5-host-instant", what: "PO11, A5: the host's tz data asked for an instant an hour before the step's", file: "runtime/index.ts",
    edits: [["host = hostOffset(name, now)", "host = hostOffset(name, now - 3_600_000)"]] },
  { name: "a2-identity-by-readings", what: "PO11 (i), A2: a move back identified by its readings alone (a later move between the same readings is taken for a retry)", file: "runtime/index.ts",
    edits: [["const who = `A2|${l.name}|${from}|${reading[i]}|${n}`;","const who = `A2|${l.name}|${from}|${reading[i]}`;"]] },
  { name: "o2b-no-lift", what: "O2 (b): the stop records lift no hold (a lazily settled request held forever)", file: "runtime/store/rule.ts",
    edits: [["  for (const l of stopLifts(s)) { const e = m.get(l.key); if (e) delete e.held; }\n",""]] },
  { name: "o2b-lift-unread", what: "O2 (b): a hold lifted while a run below it may still act (no stop record found for it)", file: "runtime/store/rule.ts",
    edits: [["    if (h === undefined || mayAct(s, e.key, h).length) continue;","    if (h === undefined) continue;"]] },
  { name: "hold-lift-uncounted", what: "OL: the holds lifted on the operator's stop records are not counted", file: DUR,
    edits: [["        ...holdLifts.flatMap((l) => l.gens),\n",""]] },
  { name: "g1x-spend-past-budget", what: "Theorem 1': a copy spends a dup past its budget (no breach where the model refuses the copy)", file: DUR,
    edits: [["(f.n === \"any\" || (mon.dup[j] ?? 0) < f.n)","(f.n === \"any\" || (mon.dup[j] ?? 0) <= f.n)"]] },
  { name: "g1x-beyond-early", what: "Theorem 1': a copy reported beyond the budget while the model still takes it", file: DUR,
    edits: [["(f.n === \"any\" || (mon.dup[j] ?? 0) < f.n)","(f.n === \"any\" || (mon.dup[j] ?? 0) < f.n - 1)"]] },
  { name: "g1x-count-other-port", what: "Theorem 1': a copy spends a dup budget of another port", file: DUR,
    edits: [["f.kind === \"dup\" && f.ports.includes(i) && (f.n","f.kind === \"dup\" && (f.n"]] },
  { name: "g1x-copy-counted-not-named", what: "Theorem 1': a copy counted but left out of its count commit's record (not replayed in the model's run)", file: DUR,
    edits: [["trace: { copies: { port, ids } } });","trace: { copies: { port, ids: ids.slice(1) } } });"]] },
  { name: "g1x-seen-copy-unspent", what: "Theorem 1': a copy the runtime answers or discards spends no dup (a budget breach not reported where the model refuses dup)", file: DUR,
    edits: [["        else if (this.spend(mon, inp.port, 1))","        else if (false && this.spend(mon, inp.port, 1))"]] },
  // review of M4b-2: the retention's numbering, the queues' bound, the hold's listing, a rejected id on a dedup port,
  // an exchange port's record, the memory of occurrences reported
  { name: "ids-max-spread", what: "Q10: a new id numbered by a spread of every id seen as call arguments (a RangeError with many ids kept)", file: "runtime/index.ts",
    edits: [["this.opts.retention ? highest(seen) + 1 : seen.size + 1", "this.opts.retention ? Math.max(0, ...seen.values()) + 1 : seen.size + 1"]] },
  { name: "queues-per-id-unbounded", what: "Q10: a message the last of several queues (one id in many conversations keeps a queue each)", file: DUR,
    edits: [["      // a redelivery (`redelivers`): no copy\n      else if (!redelivers) {", "      else if (!redelivers) {\n        const last = own(mon.last, q);\n        setEntries(mon.last, q, id);"], ["        if (own(mon.last, q) !== id && ", "        if (last !== id && "]] },
  // the publisher and the monitors past one hand-off and one run (gate `settle`)
  { name: "lost-after-clean-stop", what: "Lemma U: a unit an earlier run may have handed is settled lost once its stop record lifted the hold", file: DUR,
    edits: [RESTART_UNNOTED] },
  { name: "again-marked-late", what: "Lemma U: the restart notes the units an earlier run may have handed only after its reports (a step taken from one hands such a unit as a first hand-off)", file: DUR,
    edits: [["      for (const q of this.queuesOf(D)) {\n        m.again.add(q);\n        for (const k of this.headUnit(D, q)!.keys) m.unknown.add(k);\n      }\n", ""], ["    // (a transport that throws cuts no other instance's publishers either)\n", "    for (const x of healthy) for (const q of this.queuesOf(this.store.read(x))) { this.mem(x).again.add(q); for (const k of this.headUnit(this.store.read(x), q)!.keys) this.mem(x).unknown.add(k); }\n    // (a transport that throws cuts no other instance's publishers either)\n"]] },
  { name: "again-whole-unit", what: "PUBLISH line 3: what a lazy receipt left of a unit is handed as a first hand-off, its copies uncounted", file: DUR,
    edits: [["const rest = p.unit.some((k) => u.keys.includes(k));", "const rest = p.unit.length > 0 && p.unit.join() === u.keys.join();"]] },
  { name: "heard-dropped-in-part", what: "Q16: what was heard of a unit's attempts forgotten once a part of it settled (its rest counted to the VIZ peer)", file: DUR,
    edits: [["      if (rest && p.heard?.unit === p.unit.join()) p.heard.unit = u.keys.join();\n", ""]] },
  { name: "count-error-wedges", what: "a store that throws at the count commit leaves the publisher busy for the rest of the run", file: DUR,
    edits: [["          this.free(p, token);\n          throw e;", "          throw e;"]] },
  { name: "settlement-error-wedges", what: "a store or a clock that throws at a settlement leaves the publisher busy for the rest of the run", file: DUR,
    edits: [["        this.free(p, token);\n      }\n      this.keep(errs, e);", "      }\n      this.keep(errs, e);"]] },
  { name: "settlement-error-forgotten", what: "D-FT-1: an answer taken whose settlement did not commit is forgotten: a later attempt answered lost settles the unit", file: DUR,
    edits: [["        if (!committed && !(how === \"lost\" && s.judged)) for (const k of p.unit) m.unknown.add(k);\n", ""]] },
  { name: "settlement-error-unjudged", what: "D-FT-1, R3: an answer lost or deferred whose settlement threw before it was judged is taken for a true one (a stale run's: a later loss settles the unit)", file: DUR,
    edits: [["if (!committed && !(how === \"lost\" && s.judged)) for", "if (!committed && how === \"taken\") for"]] },
  { name: "check-error-unheard", what: "Q16: an attempt whose check could not read is not heard (answered without headers, or not at all, it leaves the unit vouched for by an earlier deferral)", file: DUR,
    edits: [["          this.hear(p, p.from, p.bare ?? p.from === undefined);\n", ""]] },
  { name: "check-error-unreported", what: "a unit whose answer came before a check that could not read is not reported unknown (no adapter wakes its queue)", file: DUR,
    edits: [["        if (over) this.guard(errs, () => this.opts.onUnknown?.(x, h));\n", ""]] },
  { name: "copy-origin-by-index", what: "Theorem 1': the original's conversation read from the oldest index entry with the id, a copy's or a rejected message's included", file: DUR,
    edits: [["this.firstTake(D, P, inp.port, id) === canonical(inp.conv)", "canonical(entriesOf(P.index, inp.port).find((e) => e.ids.includes(id))?.conv ?? null) === canonical(inp.conv)"]] },
  { name: "check-error-wedges", what: "a store that throws at the check after a hand-off leaves the publisher waiting for an answer that came", file: DUR,
    edits: [["        const over = p.answer !== undefined || threw;\n", "        const over = false;\n"]] },
  { name: "handed-after-report", what: "PUBLISH line 4: the unit read before the count is handed whatever the host did from the count's report", file: DUR,
    edits: [["        if (done) {\n          // the report ran", "        if (false) {\n          // the report ran"]] },
  { name: "copy-order-ignored", what: "Theorem 1': a copy the contract's order allows (`order none`, a `reorder` budget) reported out of place", file: DUR,
    edits: [["const anyOrder = !this.inner.inOrder(this.inner.sem.ports.findIndex((p) => p.name === inp.port));", "const anyOrder = false;"]] },
  { name: "copy-conversation-ignored", what: "Theorem 1': under `order none`, a copy in another conversation than its original not reported", file: DUR,
    edits: [["!(anyOrder && ofQueue(id))", "!anyOrder"]] },
  { name: "last-id-by-copy", what: "Theorem 1': a copy out of place becomes its queue's last message (`lastId`): the next one passes, and the client's own resend is reported", file: DUR,
    edits: [["      // a redelivery (`redelivers`): no copy\n      else if (!redelivers) {", "      else if (!redelivers) {\n        const last = own(mon.last, q);\n        for (const j of Object.keys(mon.last)) if (mon.last[j] === id) delete mon.last[j];\n        setEntries(mon.last, q, id);"], ["        if (own(mon.last, q) !== id && ", "        if (last !== id && "]] },
  { name: "copies-first-deferral-counted", what: "Q16: a unit the port's one VIZ store deferred counted when handed again, as long as no unit was taken on the port", file: DUR,
    edits: [["p.heard.store !== undefined && (peer === undefined || p.heard.store === peer);", "peer !== undefined && p.heard.store === peer;"]] },
  { name: "hold-listing-once", what: "O2 (b): the stop records listed again only while a tombstone waits, not a hold (a later stop record never lifts it)", file: DUR,
    edits: [[" || holdsWait(D, this.fenced, this.found);", ";"]] },
  { name: "rejected-id-copy-dedup", what: "Theorem 1': on a dedup port, an id the protocol rejected taken for a copy when its message is taken later", file: DUR,
    edits: [["dedup ? recordsTaken(P.inst, pi) : ", ""]] },
  { name: "exchange-record-key", what: "Q10: an exchange port's dropped record looked up by the key the host gives (the 0.1 instance's has none)", file: DUR,
    edits: [["const k: Value | null = kind === \"keyed\" ? (inp.key ?? null) : kind === \"inst\" ? (P.inst?.state.ik ?? null) : null;", "const k: Value | null = kind === \"plain\" ? null : kind === \"inst\" ? (P.inst?.state.ik ?? null) : (inp.key ?? null);"]] },
  { name: "occurrences-kept", what: "PO11 (i): the run's memory of the occurrences it reported never pruned (absorbed ones kept)", file: DUR,
    edits: [["      for (const occ of [...m.occ.keys()]) if (this.inner.absorbed(inst, occ)) m.occ.delete(occ);\n", ""]] },
  { name: "copy-other-conversation-run", what: "Q10 (L4): on a keyed dedup port, a copy in another conversation than its original runs as a new record", file: DUR,
    edits: [["        if (astray.length) found =", "        if (false) found ="]] },
  // the store's error after a commit and at the restart, the notes of Lemma U, holds, copies in units, the wall clock's
  // notices: each fails the gate clock, restart or settle
  { name: "notice-restart-silent", what: "Q7: a wall clock behind the store's largest instant not reported at the restart", file: DUR,
    edits: [["    if (!this.opts.clock && hwm > this.lastWall) giveNotice(", "    if (false) giveNotice("]] },
  { name: "notice-restart-host-clock", what: "Q7: the restart's notice of the wall clock given under a clock of the host, which is its own", file: DUR,
    edits: [["    if (!this.opts.clock && hwm > this.lastWall) giveNotice(", "    if (hwm > this.lastWall || this.opts.clock) giveNotice("]] },
  { name: "notice-step-back-silent", what: "Q7: a wall clock that goes back within a run not reported", file: DUR,
    edits: [["if (w < wall || behind > GRAIN + passed * SLEW) giveNotice(", "if (false) giveNotice("]] },
  { name: "notice-step-back-each-reading", what: "Q7: one step back of the wall clock reported at every reading until it is ahead again", file: DUR,
    edits: [["    this.lastWall = w;\n", "    this.lastWall = Math.max(this.lastWall, w);\n"]] },
  { name: "restart-timer-stale", what: "the restart arms the payload's timers after its reports (a timer a step from a report started again is armed at its old generation, and never fires its handler)", file: DUR,
    edits: [["    if (this.opts.onBreach) for (const b of P.breaches) {\n      if (this.stopped || m.quarantined) return;\n      try { this.reportCommitted(x, b); } catch (e) { kept(e); }\n    }\n", ""], ["kept: (e: unknown) => void): void {\n    // 3.7", "kept: (e: unknown) => void): void {\n    if (this.opts.onBreach) for (const b of P.breaches) try { this.reportCommitted(x, b); } catch (e) { kept(e); }\n    // 3.7"]] },
  { name: "restart-cut-started", what: "Lemma U: a restart cut by a read takes entries (a unit an earlier run handed, not noted, is settled lost)", file: DUR,
    edits: [["    this.begun = true;\n    yield \"rho1\";", "    this.begun = true;\n    this.started = true;\n    yield \"rho1\";"]] },
  { name: "restart-read-cuts-all", what: "a read that throws after the checks of a restart leaves the other instances with no unit handed", file: DUR,
    edits: [["for (const x of healthy) try { this.pay(x, kept); } catch (e) { kept(e); }", "for (const x of healthy) this.pay(x, kept);"]] },
  { name: "count-committed-again", what: "Q16: a count committed whose check cannot read counted again at the next wake (a breach of a budget not spent)", file: DUR,
    edits: [["if (had && u.keys.every((k) => had.keys.includes(k))) n.done = null;", "if (false) n.done = null;"]] },
  { name: "count-uncommitted-kept", what: "Q16: a count the store refused taken as made (a copy uncounted)", file: DUR,
    edits: [["p.counted = n.done === undefined ? undefined : { keys: [...u.keys] };", "p.counted = { keys: [...u.keys] };"]] },
  { name: "count-reread-wedges", what: "a store that throws at the read after a count's report leaves the publisher busy for the rest of the run", file: DUR,
    edits: [["} catch (e) { this.free(p, token); this.keep(errs, e); this.rethrow(errs); return; }", "} catch (e) { this.keep(errs, e); this.rethrow(errs); return; }"]] },
  { name: "report-echo-stale", what: "R3: the hand-off after a count's report echoes the fence read before it", file: DUR,
    edits: [["{ D = this.readFor(x).D; this.checkX(x, D); left = this.headUnit(D, qk); }", "{ const D2 = this.readFor(x).D; this.checkX(x, D2); left = this.headUnit(D2, qk); }"]] },
  { name: "hold-whole-unit", what: "11.5: a unit held and partly settled by a lazy receipt: what is left handed before the release", file: DUR,
    edits: [["if (!u.keys.some((k) => p.hold!.keys.includes(k))) p.hold = undefined;", "if (u.keys.join() !== p.hold.keys.join()) p.hold = undefined;"]] },
  { name: "hold-stale-attempt", what: "11.5: the hold of an earlier hand-off taken as one of the unit's last", file: DUR,
    edits: [["(p.token === token ? this.holdUnit(p, h.keys, steps) : () => {})", "this.holdUnit(p, h.keys, steps)"]] },
  { name: "settled-reported-unknown", what: "a settlement committed whose check cannot read reported as an unknown outcome", file: DUR,
    edits: [["const committed = s.at !== undefined && m.expect !== s.at;", "const committed = false;"]] },
  { name: "cut-settlement-host-error", what: "rule H: the error of onUnknown thrown in place of the store's at a settlement cut by it", file: DUR,
    edits: [["if (mine && !committed && h) this.guard(errs, () => this.opts.onUnknown?.(x, h));", "if (mine && !committed && h) this.opts.onUnknown?.(x, h);"]] },
  { name: "unknown-first-entry", what: "Lemma U: the restart notes only the first entry of a unit (what a lazy receipt leaves of it settled lost)", file: DUR,
    edits: [["for (const k of this.headUnit(D, q)!.keys) m.unknown.add(k);", "m.unknown.add(this.headUnit(D, q)!.keys[0]!);"]] },
  { name: "unknown-first-queue", what: "Lemma U: the restart notes the head unit of one queue only", file: DUR,
    edits: [["for (const k of this.headUnit(D, q)!.keys) m.unknown.add(k);", "if (q === this.queuesOf(D)[0]) for (const k of this.headUnit(D, q)!.keys) m.unknown.add(k);"]] },
  { name: "unknown-every-unit", what: "Lemma U: the restart notes every unit, those no run handed included (never settled lost)", file: DUR,
    edits: [["for (const k of this.headUnit(D, q)!.keys) m.unknown.add(k);", "for (const e of D.state?.man.live ?? []) if (e.kind === \"outbox\" && e.status === \"unsettled\") m.unknown.add(e.key);"]] },
  { name: "check-error-bare", what: "Q16: an attempt whose check could not read heard without `bare` (its last try answered without the headers left uncounted)", file: DUR,
    edits: [["this.hear(p, p.from, p.bare ?? p.from === undefined);", "this.hear(p, p.from, p.from === undefined);"]] },
  { name: "threw-not-noted", what: "D-FT-1: a transport that threw, its check unable to read, not noted unknown (a later loss settles the unit)", file: DUR,
    edits: [["          for (const k of keys) m.unknown.add(k);\n          this.hear", "          if (!threw) for (const k of keys) m.unknown.add(k);\n          this.hear"]] },
  { name: "deferral-other-store", what: "Q16: a unit deferred by another store than the port's learned peer handed again uncounted", file: DUR,
    edits: [["p.heard.store !== undefined && (peer === undefined || p.heard.store === peer);", "p.heard.store !== undefined;"]] },
  { name: "copy-within-unit", what: "Theorem 1': under `order none`, a copy within its own unit reported out of place", file: DUR,
    edits: [["!keyed || here.has(id) || ", "!keyed || "]] },
  { name: "first-one-of-unit", what: "Theorem 1': only the first id of a unit marked taken first (the copies of the others out of place)", file: DUR,
    edits: [["if (anyOrder && keyed) first.push(id);", "if (anyOrder && keyed && !first.length) first.push(id);"]] },
  { name: "first-take-oldest", what: "Theorem 1': the first take of an id is its oldest one kept, not that of the id taken anew", file: DUR,
    edits: [["for (let i = es.length - 1; i >= 0; i--) {\n      if (!es[i].ids", "for (let i = 0; i < es.length; i++) {\n      if (!es[i].ids"]] },
  // review of M4b-2, round 3: Q10 within a unit (its earlier members' reports first); the id of a StepError whose
  // breaches were recorded under two ids
  { name: "unit-record-drop-unchecked", what: "Q10: a unit member whose dedup record an earlier member of the same unit dropped runs its handler", file: DUR,
    edits: [["          if (this.inner.recordDroppedNow(x, port, m.id, o.key)) throw new RecordGone(m.id);\n", ""]] },
  { name: "unit-finding-drops-earlier", what: "Q10 within a unit: the breaches its earlier members found, committed before the finding, not reported", file: DUR,
    edits: [["      if (done?.breach.length) this.guard(errs, () => this.reportCommitted(x, { id: done.id, breach: done.breach, ...(done.occ ? { occ: done.occ } : {}) }, done.d));\n      if (f.report) this.guard(errs, () => this.reportCommitted(x, f.b));", "      if (f.report) this.guard(errs, () => this.reportCommitted(x, f.b));"]] },
  { name: "unit-finding-before-earlier", what: "Q10 within a unit: the finding reported before the breaches its earlier members found (out of the order they were committed in)", file: DUR,
    edits: [["      if (done?.breach.length) this.guard(errs, () => this.reportCommitted(x, { id: done.id, breach: done.breach, ...(done.occ ? { occ: done.occ } : {}) }, done.d));\n      if (f.report) this.guard(errs, () => this.reportCommitted(x, f.b));", "      if (f.report) this.guard(errs, () => this.reportCommitted(x, f.b));\n      if (done?.breach.length) this.guard(errs, () => this.reportCommitted(x, { id: done.id, breach: done.breach, ...(done.occ ? { occ: done.occ } : {}) }, done.d));"]] },
  // the owner's decision on round 3: `StepError.ids`, the id of each breach's record, index for index
  { name: "steperror-ids-misaligned", what: "PO11: a StepError's ids out of line with its breaches (each id given to another breach)", file: DUR,
    edits: [["holds(thrown, \"ids\", ids.map(", "holds(thrown, \"ids\", [...ids].reverse().map("]] },
  { name: "steperror-ids-left-undefined", what: "PO11: a durable StepError's ids left as the 0.1 runtime made them (undefined), its breaches recorded", file: DUR,
    edits: [["holds(thrown, \"ids\", ids.map((i, k) => had?.[k] ?? i));", "void had;"]] },
  { name: "finding-ids-missing", what: "PO11 (ii): a finding's StepError without its id in ids", file: DUR,
    edits: [["      se.ids = f.b.breach.map(() => f.b.id);\n", ""]] },
  { name: "rethrow-ids-missing", what: "PO11, rule H: the StepError of a host error after a commit with breaches without the commit's id in ids", file: DUR,
    edits: [["      se.ids = done.breach.map(() => done.id);\n", ""]] },
  { name: "mixed-steperror-no-id", what: "PO11 (i): a retry's StepError holding an occurrence recorded before and a new one without an id (only one id shared by all its breaches given)", file: DUR,
    edits: [["ids.every((i) => i !== undefined)) holds(thrown, \"id\", done && ids.includes(done.id) ? done.id : ids[0]);", "ids.every((i) => i !== undefined && i === ids[0])) holds(thrown, \"id\", ids[0]);"]] },
  // review of M4b-2, round 4: `ids` matched by occurrence, not by text
  { name: "steperror-ids-by-text", what: "PO11 (i): a StepError's ids matched to the records by the breach's text (an occurrence recorded before given the record of a new one with the same text)", file: DUR,
    edits: [["        const ids = thrown.breach.map((_s, k) => (at === undefined ? undefined : prior[at + k] ?? (done?.breach.length ? done.id : undefined)));", "        const ids = thrown.breach.map((s) => (done?.breach.includes(s) ? done.id : at === undefined ? undefined : prior[cap.breach.indexOf(s)]));"]] },
  { name: "mixed-steperror-earlier-id", what: "PO11 (i): a retry's StepError holding an occurrence recorded before and a new one carrying the earlier record's id, not its own commit's (no report of this attempt has it)", file: DUR,
    edits: [["holds(thrown, \"id\", done && ids.includes(done.id) ? done.id : ids[0]);", "holds(thrown, \"id\", ids.find((i) => i !== done?.id) ?? ids[0]);"]] },
  { name: "engine-id-per-run", what: "the engine's store id drawn again by each run (R3's fence is keyed by a store id that changes)", file: "runtime/store/engine/engine.ts",
    edits: [["    return this.storeId;\n  }\n  /** the version", "    return `${this.storeId}.${this.g}`;\n  }\n  /** the version"]] },
  // review of M4b-2, round 10: G1' takes a replay of ρ' only when it reached the end of ρ'
  { name: "g1x-replay-short", what: "G1''s replay taken as complete when viz run stops ρ' early (a violation the trace does not end in, or an external result missing), its later copies unchecked", file: HARNESS,
    edits: [["const short: string | undefined = replayEnd(ir, out.length, lastAt, ofTrace, trace.steps.length);", "const short: string | undefined = undefined;"]] },
  // M4c, authenticated peers (durable-op6.md 11.7): each fails the gate peer-auth
  { name: "peer-verify-skipped", what: "11.2: the receiver takes every signature (the verification skipped)", file: HTTP,
    edits: [[": !verifies(mq, key, typeof sig === \"string\" ? sig : undefined) ? no(\"signature\", ", ": false ? no(\"signature\", "]] },
  { name: "peer-sign-no-body", what: "11.2: the body left out of the request's string m(q)", file: HTTP,
    edits: [["  return Buffer.concat([Buffer.from(`${head}\\n`, \"latin1\"), body]);", "  return Buffer.from(`${head}\\n`, \"latin1\");"]] },
  { name: "peer-sign-no-body-length", what: "11.2: the body's length prefix left out of m(q)", file: HTTP,
    edits: [["opt(h(\"conversation-key\")), String(body.length)].join(\"\\n\");", "opt(h(\"conversation-key\"))].join(\"\\n\");"]] },
  { name: "peer-answer-no-request", what: "11.2: the request's string left out of the answer's string a(q, r)", file: HTTP,
    edits: [["  return Buffer.concat([Buffer.from(`${head}\\n`, \"latin1\"), mq, Buffer.from(", "  return Buffer.concat([Buffer.from(`${head}\\n`, \"latin1\"), Buffer.from("]] },
  { name: "peer-sign-no-generation", what: "11.2: Viz-Generation left out of m(q)", file: HTTP,
    edits: [["method, path, h(\"viz-store\") ?? \"\", h(\"viz-generation\") ?? \"\", opt(h(\"viz-fence\"))", "method, path, h(\"viz-store\") ?? \"\", opt(h(\"viz-fence\"))"]] },
  { name: "peer-sign-no-echo", what: "11.2: the echo (Viz-Fence, Viz-Fence-Store) left out of m(q)", file: HTTP,
    edits: [["h(\"viz-generation\") ?? \"\", opt(h(\"viz-fence\")), opt(h(\"viz-fence-store\")),\n", "h(\"viz-generation\") ?? \"\",\n"]] },
  { name: "peer-sign-no-ckey", what: "11.2: Conversation-Key left out of m(q)", file: HTTP,
    edits: [["opt(h(\"idempotency-key\")), opt(h(\"conversation-key\")), String", "opt(h(\"idempotency-key\")), String"]] },
  { name: "peer-any-key", what: "11.2: a signature taken with any trusted key, whatever store the request names", file: HTTP,
    edits: [["        const key = auth.peers.get(sender.from);\n", "        const key = auth.peers.has(sender.from) ? [...auth.peers.values()].find((k) => verifies(mq!, k, typeof sig === \"string\" ? sig : undefined)) ?? auth.peers.get(sender.from) : undefined;\n"]] },
  { name: "peer-check-after-read", what: "11.6: the check made after the instance is read", file: HTTP,
    edits: [["      const sig = req.headers[\"viz-signature\"];\n", "      runtime.payload(entity);\n      const sig = req.headers[\"viz-signature\"];\n"]] },
  { name: "peer-check-after-json", what: "11.6: the check made after the body is parsed as JSON (a forged request with a body that is not JSON answered 400)", file: HTTP,
    edits: [
      ["      } else if (auth.mode !== \"none\") {\n        const key = auth.peers.get(sender.from);", "      } else if (auth.mode !== \"none\" && sig === \"never\") {\n        const key = auth.peers.get(sender.from);"],
      ["      const fail = (e: unknown) => {\n", "      if (sender.from !== undefined && auth.mode !== \"none\") { const k2 = auth.peers.get(sender.from); if (auth.mode === \"default\" || !k2 || !verifies(mq!, k2, typeof sig === \"string\" ? sig : undefined)) { reply(403, { outcome: \"refused\", code: PEER_UNAUTHENTICATED, error: \"late\" }); return; } }\n      const fail = (e: unknown) => {\n"],
    ] },
  { name: "peer-optout-default", what: "11.2: the opt-out on by default (no peerAuth read as \"none\")", file: HTTP,
    edits: [["  if (pa === undefined) return { mode: \"default\", peers: new Map(), ports: new Map() };", "  if (pa === undefined) return { mode: \"none\", peers: new Map(), ports: new Map() };"]] },
  { name: "peer-signature-alone", what: "11.2: a Viz-Signature without fencing headers taken (not 400)", file: HTTP,
    edits: [["        if (sig !== undefined) { reply(400,", "        if (sig === \"never\") { reply(400,"]] },
  { name: "peer-none-silent", what: "11.2: peerAuth \"none\" without its notice at the start", file: HTTP,
    edits: [["  else if (auth.mode === \"none\") notice(", "  else if (auth.mode === \"never\") notice("]] },
  { name: "peer-key-notice-absent", what: "11.2: no notice of the store's id and public key at the start", file: HTTP,
    edits: [["  if (auth.mode === \"keys\") notice(", "  if (auth.mode === \"never\") notice("]] },
  { name: "peer-sender-unsigned", what: "11.2: the sender does not sign its hand-offs", file: HTTP,
    edits: [["      if (auth.key) headers[\"viz-signature\"] = signed(mq, auth.key);\n", ""]] },
  { name: "peer-answer-unverified", what: "11.2: the sender does not verify an answer's signature", file: HTTP,
    edits: [["        if (!verifies(answerString(status, headerOf(res.headers), mq, body), key, typeof sig === \"string\" ? sig : undefined)) {", "        if (false) {"]] },
  { name: "peer-bound-bare-outside", what: "11.2: on a bound port, an answer without fencing headers taken as a receiver outside VIZ's (a fake 2xx settles the unit and forgets the peer)", file: HTTP,
    edits: [["const unheard = r.bad ?? (bound && !r.from ?", "const unheard = r.bad ?? (false ?"]] },
  { name: "peer-ports-unread", what: "11.2: the binding of peerAuth.ports not read (a fake 2xx before the first verified answer settles the unit)", file: HTTP,
    edits: [["    const decl = auth.ports.get(h.queue.port), named", "    const decl = undefined as string | undefined, named"]] },
  { name: "peer-early-signed", what: "11.2: the early answers (404, 405, 413) signed over the request line and headers, and such a signature taken (a 413 obtained for a hand-off's headers refuses it)", file: HTTP,
    edits: [
      ["    let mq: Buffer | undefined;\n", "    let mq: Buffer | undefined = requestString(req.method ?? \"\", req.url ?? \"\", headerOf(req.headers), Buffer.alloc(0));\n"],
      ["        if (!verifies(answerString(status, headerOf(res.headers), mq, body), key, typeof sig === \"string\" ? sig : undefined)) {", "        if (!verifies(answerString(status, headerOf(res.headers), mq, body), key, typeof sig === \"string\" ? sig : undefined) && !verifies(answerString(status, headerOf(res.headers), requestString(\"POST\", wire, headerOf(headers), Buffer.alloc(0)), body), key, typeof sig === \"string\" ? sig : undefined)) {"],
    ] },
  { name: "peer-412-unverified-stops", what: "Lemma AP (b): a 412 without fencing headers stops the run outside \"none\"", file: HTTP,
    edits: [["const how = r.status === 412 && (r.from || auth.mode === \"none\") ? \"fenced\"", "const how = r.status === 412 ? \"fenced\""]] },
  { name: "deferral-lost", what: "11.5: a 503 of a VIZ receiver taken as a refusal (settled lost after `attempts`)", file: HTTP,
    edits: [["if (r.from && (r.status === 503 || (r.status === 403 && codeOf(r) === PEER_UNAUTHENTICATED))) {", "if (r.from && r.status === 403 && codeOf(r) === PEER_UNAUTHENTICATED) {"]] },
  { name: "peer-403-lost", what: "11.5: a 403 runtime.peer_unauthenticated of a VIZ receiver taken as a refusal (settled lost)", file: HTTP,
    edits: [["if (r.from && (r.status === 503 || (r.status === 403 && codeOf(r) === PEER_UNAUTHENTICATED))) {", "if (r.from && r.status === 503) {"]] },
  { name: "deferral-at-retry-delay", what: "11.5: a deferred unit handed again after retryDelay, not at the deferral's instant", file: HTTP,
    edits: [["deferrals.set(h, r.status === 503 ? deferralDelay(r) : retryDelay);", "deferrals.set(h, retryDelay);"]] },
  { name: "deferral-hold-ignored", what: "11.5: a deferred unit handed again at the next wake (a step's), before the deferral's instant", file: DUR,
    edits: [["        else if (step === undefined || p.token > step || !p.hold.steps) return;\n", ""]] },
  { name: "deferral-resets-heard", what: "11.5, Q16: a verified deferral resets the publisher's heard (the hand-off after an unknown attempt and a deferral left uncounted)", file: DUR,
    edits: [["      p.busy = false;\n      const tell = this.opts.onDeferred;", "      p.busy = false;\n      p.heard = { unit: p.unit.join(), ok: true, ...(from ? { store: from.store } : {}) };\n      const tell = this.opts.onDeferred;"]] },
  // review of M4c's code (PR #87, round 1): each fails the gate peer-auth
  { name: "peer-answer-cap-16mib", what: "11.2: the sender keeps an answer of up to 16 MiB to verify (a signed 2 MiB answer, over its maxBody, taken)", file: HTTP,
    edits: [["  const answerCap = maxBody;\n", "  const answerCap = 16 << 20;\n"]] },
  { name: "peer-header-untravelled", what: "11.2: a signed header value HTTP does not carry as it is sent (a Conversation-Key with a trailing space: read trimmed, 403, handed again for ever)", file: HTTP,
    edits: [["    if (odd) {\n      notice(", "    if (odd && false) {\n      notice("]] },
  { name: "peer-storeid-untravelled", what: "11.2: serveDurable started with a store id HTTP does not carry as it is (no answer of it verifies)", file: HTTP,
    edits: [["  if (!travels(runtime.storeId)) { quiesce();", "  if (false) { quiesce();"]] },
  { name: "deferral-release-by-unit", what: "11.5: a release matches a hold by its unit's keys (an earlier hold's late release ends a newer hold)", file: DUR,
    edits: [["() => { if (p.hold === hold) p.hold = undefined; }", "() => { if (p.hold?.keys.join() === hold.keys.join()) p.hold = undefined; }"]] },
  { name: "deferral-stale-held", what: "R3, 11.5: a deferral of a stale run of the receiver taken as a deferral (a hold), not as unknown", file: DUR,
    edits: [["if ((how === \"fenced\" || how === \"deferred\") && from) {", "if (how === \"fenced\" && from) {"]] },
  { name: "deferral-wait-truncated", what: "11.5: a deferral's wait cut at the longest timer (2^31 - 1 ms): the unit handed again early", file: HTTP,
    edits: [["        if (left - step > 0) { part(left - step); return; }\n", ""]] },
  { name: "peer-bound-at-start", what: "11.2: the port's binding judged only when the hand-off starts (a bare 200 after a concurrent hand-off learned the peer settles the unit taken and forgets the peer)", file: DUR,
    edits: [["const unbound = bare && p.h?.peer === undefined && learnt !== undefined && this.opts.binds?.(p.queue.port) === true;", "const unbound = false;"]] },
  // review of M4c's code (PR #87, round 2): each fails the gate peer-auth
  { name: "peer-bound-binds-ignored", what: "11.2: the binding judged at settlement whatever the adapter's binding rule (under \"none\" or on a port declared \"outside\", a bare 2xx after the peer was learned handed again)", file: DUR,
    edits: [["learnt !== undefined && this.opts.binds?.(p.queue.port) === true;", "learnt !== undefined;"]] },
  { name: "peer-bound-judged-by-from", what: "11.2: the binding at settlement judged by `from`, an earlier try's verified answer (a 404 without fencing headers after a signed 409 settles the unit lost)", file: DUR,
    edits: [["const unbound = bare && p.h?.peer === undefined", "const unbound = !from && p.h?.peer === undefined"]] },
  { name: "peer-bound-last-unsaid", what: "11.2: the transport does not say whether a lost hand-off's last answer was verified (a 404 without fencing headers after a signed 409 settles the unit lost)", file: HTTP,
    edits: [["      done(\"lost\", seen[seen.length - 1], seen.slice(0, -1), lastBare);", "      done(\"lost\", seen[seen.length - 1], seen.slice(0, -1));"]] },
  { name: "peer-bound-late-silent", what: "11.2: an answer the binding at settlement made no answer not reported (no notice)", file: DUR,
    edits: [["      if (late !== undefined) { giveNotice(", "      if (late === \"never\") { giveNotice("]] },
  { name: "heard-by-from", what: "Q16: the attempt judged by `from`, an earlier try's verified answer (the hand-off after a lost attempt whose last answer had no fencing headers left uncounted)", file: DUR,
    edits: [["    if (!from || bare || (p.heard.store", "    if (!from || (p.heard.store"]] },
  // review of M4c's code (PR #87, round 3): each fails the gate peer-auth
  { name: "peer-bound-stale-silent", what: "11.2: an answer the binding at settlement made no answer not reported when an earlier try's stale answer (R3) made the outcome unknown (no notice)", file: DUR,
    edits: [["        if (unbound) late = lateOf();\n", ""]] },
  { name: "peer-bound-unknown-retry", what: "11.2: the attempt reported unknown read after the notice (a host's wake from it hands the unit again, taken at once: the retry reported unknown)", file: DUR,
    edits: [["      if (h) this.opts.onUnknown?.(x, h);", "      if (p.h) this.opts.onUnknown?.(x, p.h);"]] },
  // the hand-offs of authenticated peers at the edges of what HTTP and a host carry: each fails the gate peer-handoffs
  { name: "handoff-body-string", what: "11.2: the hand-off's body written as a string (Node then writes the header block in UTF-8: a signed value with a character of U+0080 to U+00FF verifies nowhere)", file: HTTP,
    edits: [["      req.end(bytes);\n", "      req.end(body);\n"]] },
  { name: "untravelled-cause-unnamed", what: "11.2: the notice of a value HTTP does not carry does not name a character beyond Latin-1", file: HTTP,
    edits: [["(/[^\\x00-\\xff]/.test(v) ?", "(false ?"]] },
  { name: "retry-after-any-date", what: "11.5: a Retry-After in no HTTP form read by Date.parse (\"1.5\" and \"-5\" are dates of 2001: the unit handed again at once, for ever)", file: HTTP,
    edits: [["const t = httpDate(v); if (t !== undefined)", "const t = Date.parse(v); if (Number.isFinite(t))"]] },
  { name: "retry-after-asctime-unread", what: "11.5: an asctime Retry-After, which names no zone, not read as an HTTP date", file: HTTP,
    edits: [["asctime ? [2, 1, 6, 3, 4, 5].map((k) => asctime[k]!) : []", "[]"]] },
  { name: "retry-after-impossible-date", what: "11.5: a Retry-After on a date no calendar has (31 February) read as another day", file: HTTP,
    edits: [["return same ? t.getTime() + (leap ? 1000 : 0) : undefined;", "return t.getTime();"]] },
  { name: "retry-after-century", what: "11.5: the two digits of an RFC 850 year read as Date.parse does (50 to 99 are of the 1900s, the rest of the 2000s)", file: HTTP,
    edits: [["  if (!rfc850) return at(Number(y));", "  if (!rfc850) return at(Number(y));\n  if (now) return at(Number(y) + (Number(y) < 50 ? 2000 : 1900));"]] },
  { name: "timeout-over-longest-timer", what: "a `timeout` over the longest timer given to setTimeout as it is (each try cut at once)", file: HTTP,
    edits: [["Math.min(MAX_WAIT, timeout));", "timeout);"]] },
  { name: "pause-over-longest-timer", what: "a `retryDelay` over the longest timer given to setTimeout as it is (the next try follows at once)", file: HTTP,
    edits: [["go(); }, Math.min(MAX_WAIT, ms)), go };", "go(); }, ms), go };"]] },
  { name: "receiver-403-silent", what: "11.2: the receiver does not report a request it refuses with 403", file: HTTP,
    edits: [["error: why.text }); reportRefused(sender.from, why.cause, why.text); return; }", "error: why.text }); return; }"]] },
  { name: "receiver-403-every", what: "11.2: the receiver reports every request it refuses with 403, not once per store and cause", file: HTTP,
    edits: [["    if (refusedOnce.has(k)) return;\n", ""]] },
  { name: "receiver-403-unbounded", what: "11.2: the receiver reports a 403 for every store id a stranger makes up", file: HTTP,
    edits: [["const STRANGERS = 16;", "const STRANGERS = 1e9;"]] },
  { name: "recorded-not-run-uncoded", what: "Q10: the 500 to a request with a recorded id and no record not told from a refusal", file: HTTP,
    edits: [["if (e instanceof StepError && cause instanceof Error && cause.message === e.breach[0]) {", "if (false) {"]] },
  { name: "recorded-not-run-refusal", what: "D-FT-1: the sender takes a 500 runtime.recorded_not_run as a proof that the unit was not taken (a unit the receiver took settled lost)", file: HTTP,
    edits: [["if (r.from && r.status === 500 && codeOf(r) === RECORDED_NOT_RUN) {", "if (false) {"]] },
  { name: "unit-deferral-no-retry-after", what: "11.5: a deferred unit of several messages answered without Retry-After (but for retention by age)", file: HTTP,
    edits: [["{ ...(late ? retryAfterOf(late) : {})", "{ ...(wait ? retryAfterOf(wait) : {})"]] },
  { name: "peer-key-private", what: "11.2: a private key given for a peer in peerAuth.peers taken (its public key derived)", file: HTTP,
    edits: [["  if (secret) throw new TypeError(", "  if (false) throw new TypeError("]] },
  { name: "peer-auth-any-object", what: "11.2: peerAuth, its peers or its ports taken as a Map (read as empty)", file: HTTP,
    edits: [["  return p === null || (Object.getPrototypeOf(p) === null && !Array.isArray(o));", "  return p !== undefined && !Array.isArray(o);"]] },
  { name: "peer-auth-field-unread", what: "11.2: a field peerAuth does not have taken and dropped (a misspelled `ports` binds nothing)", file: HTTP,
    edits: [["  if (extra !== undefined) throw", "  if (extra === \"\") throw"]] },
  { name: "owed-no-wake", what: "rule O: an entry of the adapter that an error of the store cuts (a request, a timer, a settlement, a wake) arms no wake (its units and timers wait for the instance's next step)", file: HTTP,
    edits: [["onOwed: (x: string) => { rewake(x); opts.onOwed?.(x); },", "onOwed: (x: string) => { opts.onOwed?.(x); },"]] },
  { name: "notice-rejection-unhandled", what: "an onNotice whose promise rejects leaves an unhandled rejection", file: DUR,
    edits: [["(r as PromiseLike<unknown>).then(undefined, () => {});\n  } catch { /* a notice only */ }", "void r;\n  } catch { /* a notice only */ }"]] },
  { name: "retry-after-number-read", what: "11.5: a Retry-After of 1.5 read as 1 second", file: HTTP,
    edits: [["if (/^\\d+$/.test(v)) ms = Number(v) * 1000;", "if (/^\\d/.test(v)) ms = parseInt(v, 10) * 1000;"]] },
  { name: "retry-after-asctime-zone", what: "11.5: an asctime Retry-After read in the host's time zone", file: HTTP,
    edits: [["  if (!rfc850) return at(Number(y));", "  if (asctime) return new Date(Number(y), MONTHS.indexOf(m!), Number(d), Number(hh), Number(mm), Number(ss)).getTime();\n  if (!rfc850) return at(Number(y));"]] },
  { name: "retry-after-dates-ignored", what: "11.5: every Retry-After date ignored (handed again after retryDelay)", file: HTTP,
    edits: [["const t = httpDate(v); if (t !== undefined)", "const t = httpDate(v); if (t !== undefined && t < 0)"]] },
  { name: "retry-after-fifty-years", what: "11.5: an RFC 850 year over 50 years ahead not read as one of the past", file: HTTP,
    edits: [["return t !== undefined && t > last.getTime() ? at(year - 100) : t;", "return t;"]] },
  { name: "strangers-hide-peers", what: "11.2: a known peer refused with 403 after the made-up stores not reported", file: HTTP,
    edits: [["if (!known && strangers > STRANGERS) return;", "if (strangers > STRANGERS) return;"]] },
  { name: "strangers-one", what: "11.2: one made-up store reported, not 16", file: HTTP,
    edits: [["const STRANGERS = 16;", "const STRANGERS = 1;"]] },
  { name: "recorded-not-run-dedup-uncoded", what: "Q10: the 500 to a copy whose dedup record was dropped without the code runtime.recorded_not_run", file: HTTP,
    edits: [["cause.message === e.breach[0]) {", "cause.message === e.breach[0] && !/dedup record/.test(cause.message)) {"]] },
  { name: "peer-key-private-inner", what: "11.2: a private key given for a peer under `key` of an object of a class taken", file: HTTP,
    edits: [["    if (one(key)) return true;", "    if (isPlain(v) && one(key)) return true;"]] },
  { name: "peer-key-private-crypto", what: "11.2: a private CryptoKey given for a peer taken", file: HTTP,
    edits: [["k instanceof KeyObject || Object.prototype.toString.call(k) === \"[object CryptoKey]\"", "k instanceof KeyObject"]] },
  { name: "peer-auth-after-start", what: "11.2: a peerAuth refused only once the runtime has started (its units handed)", file: HTTP,
    edits: [["  auth = authOf(opts.peerAuth, (p) => runtime.inner.service.portByName.has(p));", "  try { auth = authOf(opts.peerAuth, (p) => runtime.inner.service.portByName.has(p)); } catch (e) { runtime.start(); throw e; }"]] },
  { name: "peer-auth-one-realm", what: "11.2: a peerAuth written in another realm refused", file: HTTP,
    edits: [["  return p === null || (Object.getPrototypeOf(p) === null && !Array.isArray(o));", "  return p === null || p === Object.prototype;"]] },
  { name: "untravelled-causes-exchanged", what: "11.2: the notice names a control character for a space at an end, and the converse", file: HTTP,
    edits: [["\"it has a control character\" : \"it has a space or tab at an end\"", "\"it has a space or tab at an end\" : \"it has a control character\""]] },
  // units whose outcome stays unknown, and the wakes after an error: each fails the gate peer-waits
  { name: "recorded-not-run-again", what: "11.5: a unit answered 500 runtime.recorded_not_run handed again after each retryDelay (a commit and a breach a round, for ever)", file: HTTP,
    edits: [["          h.hold();\n          lasting.set(h, \"held\");\n", ""]] },
  { name: "recorded-not-run-unheld", what: "11.5: a unit answered 500 runtime.recorded_not_run not woken by the adapter, but handed at any other wake", file: HTTP,
    edits: [["          h.hold();\n", ""]] },
  { name: "refused-at-retry-delay", what: "11.5: a unit its receiver goes on refusing handed again at retryDelay for ever", file: HTTP,
    edits: [["wait = first * 2 ** Math.min(r.n, DOUBLINGS);", "wait = first;"]] },
  { name: "refused-unheld", what: "11.5: a unit its receiver goes on refusing handed at every wake of a step, whatever its wait", file: HTTP,
    edits: [["{ const release = h.hold(); wait(h, backoff(h, l.why), release); }", "wait(h, backoff(h, l.why), () => {});"]] },
  { name: "refused-silent", what: "11.5: a unit its receiver goes on refusing, which no refusal settles, not reported to the operator", file: HTTP,
    edits: [["    if (++r.n === 2) notice(", "    if (++r.n < 0) notice("]] },
  { name: "refused-each-round", what: "11.5: a unit its receiver goes on refusing reported at each round", file: HTTP,
    edits: [["    if (++r.n === 2) notice(", "    if (++r.n >= 2) notice("]] },
  { name: "step-error-coded", what: "D-FT-1: the error of a step not taken answered with the code runtime.recorded_not_run", file: HTTP,
    edits: [["if (e instanceof StepError && cause instanceof Error && cause.message === e.breach[0]) {", "if (cause instanceof Error) {"]] },
  { name: "refusal-500-unknown", what: "D-FT-1: every 500 of a VIZ receiver taken as recorded_not_run (a unit it refuses never settled)", file: HTTP,
    edits: [["if (r.from && r.status === 500 && codeOf(r) === RECORDED_NOT_RUN) {", "if (r.from && r.status === 500) {"]] },
  { name: "recorded-not-run-none", what: "a 500 runtime.recorded_not_run read only with keys (under peerAuth \"none\" the unit settled lost)", file: HTTP,
    edits: [["if (r.from && r.status === 500 && codeOf(r) === RECORDED_NOT_RUN) {", "if (auth.mode === \"keys\" && r.from && r.status === 500 && codeOf(r) === RECORDED_NOT_RUN) {"]] },
  { name: "wake-rearmed-once", what: "a wake that fails twice is armed again once", file: HTTP,
    edits: [["    wake(entity, retryDelay, () => { again.delete(entity); });\n", "    wake(entity, retryDelay, () => {});\n"]] },
  { name: "wakes-pile-up", what: "each failed wake of an instance armed again on its own (one for each queue, without a bound)", file: HTTP,
    edits: [["runtime.quarantined(entity) || again.has(entity)) return;", "runtime.quarantined(entity)) return;"]] },
  { name: "wake-quarantined", what: "Q12: the failed wake of a quarantined instance armed again", file: HTTP,
    edits: [["    if (closed || runtime.isStopped || runtime.quarantined(entity) || again.has(entity)) return;", "    if (closed || runtime.isStopped || again.has(entity)) return;"]] },
  { name: "receiver-403-late", what: "11.2: the 403 reported before it is answered (a host that delivers from its notice leaves it unanswered)", file: HTTP,
    edits: [["{ reply(403, { outcome: \"refused\", code: PEER_UNAUTHENTICATED, error: why.text }); reportRefused(sender.from, why.cause, why.text); return; }", "{ reportRefused(sender.from, why.cause, why.text); reply(403, { outcome: \"refused\", code: PEER_UNAUTHENTICATED, error: why.text }); return; }"]] },
  { name: "dot-segment-sent", what: "11.2: the hand-off of an instance named \".\" or \"..\" written to another path", file: HTTP,
    edits: [["    if (dotSegment(o.entity)) {", "    if (false) {"]] },
  { name: "fence-unsaid", what: "R3: the sender's operator not told the fence of the 412 that stopped the run", file: HTTP,
    edits: [["        if (how === \"fenced\") h.words = `412, ${errorOf(r)}`;\n", ""]] },
  { name: "retry-after-leap-second", what: "11.5: a Retry-After on a leap second read as no date", file: HTTP,
    edits: [["const leap = hh === \"23\" && mm === \"59\" && ss === \"60\"", "const leap = false"]] },
  { name: "peer-key-private-pem", what: "11.2: a private key given for a peer as PEM named spki taken", file: HTTP,
    edits: [["return /PRIVATE KEY-----/.test(k);", "return false;"]] },
  { name: "floor-notice-cuts", what: "3.2: the notice of a clock below an aged port's floor, thrown by the host, cuts the request", file: DUR,
    edits: [["if (h < floor) { giveNotice(this.opts, ", "if (h < floor) { this.opts.onNotice?.("]] },
  // refused steps, late and nested answers, and a store that misbehaves under the runtime: each fails the gate refused
  { name: "violation-committed", what: "a step refused for a violation committed as taken (its retry answered, never run)", file: DUR,
    edits: [["thrown !== undefined || !last || last.outcome === \"violation\" || last.outcome === \"deferred\"", "thrown !== undefined || !last || last.outcome === \"deferred\""]] },
  { name: "deferral-committed", what: "a deferred message committed as taken (its retry answered, never run)", file: DUR,
    edits: [["last.outcome === \"violation\" || last.outcome === \"deferred\" || (!inp", "last.outcome === \"violation\" || (!inp"]] },
  { name: "unit-violation-committed", what: "a unit with a member refused for a violation committed as taken", file: DUR,
    edits: [["(ds.length !== inp!.ids.length || !ds.every(takes))", "(ds.length !== inp!.ids.length || !ds.every((d) => takes(d) || d.outcome === \"violation\"))"], ["last.outcome === \"violation\" || last.outcome === \"deferred\" || (!inp", "(!unit && last.outcome === \"violation\") || last.outcome === \"deferred\" || (!inp"]] },
  { name: "stale-timer-commits", what: "a stale firing of a timer commits a step", file: DUR,
    edits: [[" || (!inp && last.outcome === \"discarded\")", ""]] },
  { name: "no-K0", what: "K0: a store that went back to an older version of the instance not seen at the next read", file: DUR,
    edits: [["...(expect && m.expect !== undefined ? { expect: m.expect } : {}), ", ""]] },
  { name: "conflict-passes", what: "K0: a commit answered conflict taken as made (acknowledged, its units handed)", file: DUR,
    edits: [["if (res === \"conflict\") {", "if (false) {"]] },
  { name: "commit-fenced-goes-on", what: "K6: a commit answered fenced does not stop the run", file: DUR,
    edits: [["    if (res === \"fenced\") {\n", "    if (false) {\n"]] },
  { name: "publish-unchecked", what: "PUBLISH line 1: the store's snapshot not checked before a hand-off", file: DUR,
    edits: [["      let D = D0;\n      this.checkX(x, D);\n", "      let D = D0;\n"]] },
  { name: "settle-unchecked", what: "PUBLISH line 5: the store's snapshot not checked before a settlement", file: DUR,
    edits: [["      this.checkX(x, D);\n      s.at = m.expect;\n", "      s.at = m.expect;\n"]] },
  { name: "quarantine-ignored", what: "Q12: an entry taken on a quarantined instance", file: DUR,
    edits: [["if (this.mem(x).quarantined) throw", "if (false) throw"]] },
  { name: "check-snapshot-old", what: "the check after the acknowledgement made on the snapshot read before it", file: DUR,
    edits: [["yield \"chi4\";", "yield \"chi4\"; const Dold = this.store.read(x);"], ["yield \"chi5\";\n        this.checkX(x, this.readOf(x));", "yield \"chi5\";\n        this.checkX(x, Dold);"]] },
  { name: "late-answer-settles", what: "PUBLISH line 5: the late answer of an earlier hand-off settles the unit now in flight", file: DUR,
    edits: [["if (this.stopped || p.token !== token || !p.busy) return; // an", "if (this.stopped || !p.busy) return; // an"], ["if (this.stopped || p.token !== token || !p.busy) return;\n    const m", "if (this.stopped || !p.busy) return;\n    const m"]] },
  { name: "nested-entry-taken", what: "an entry on an instance taken inside another entry's window on it", file: DUR,
    edits: [["if (this.held.has(x)) {\n      throw", "if (false) {\n      throw"]] },
  { name: "index-conversation-ignored", what: "3.7: a message whose id another conversation used answered from that conversation's entry, and never run", file: DUR,
    edits: [["canonical(e.conv) === canonical(inp.conv)", "true"]] },
  // M4c, retention by age (durable-proof.md 3.2, 3.7, L9a; durable-op6.md 11.7's capacity cases): each fails the gate
  // retention
  { name: "aged-drops-by-count", what: "Q10 amended: an aged port's ids dropped by count (the id horizon) in the 0.1 runtime's prune", file: "runtime/index.ts",
    edits: [["        if (aged[p]) return;\n", ""]] },
  { name: "aged-records-by-count", what: "Q10 amended: an aged port's dedup records dropped by count (the record horizon)", file: "runtime/index.ts",
    edits: [["if (aged[r.p] || this.modelKeeps(s, r)) continue;", "if (this.modelKeeps(s, r)) continue;"]] },
  { name: "aged-evicted-counted", what: "Q10 amended: the index of an aged port cut at R, the entries cut counted in evicted", file: DUR,
    edits: [["      if (this.agedPorts.has(o.input.port)) { if (o.input.ids.length) setEntries(index, o.input.port, es); }\n      else {", "      {"]] },
  { name: "aged-expiry-at-xi", what: "3.2: an entry past its expiry at the reading equal to its stored ξ (>= in place of >)", file: DUR,
    edits: [["const past = (r: number, x: number): boolean => r > x;", "const past = (r: number, x: number): boolean => r >= x;"]] },
  { name: "aged-xi-without-skew", what: "3.2: σ left out of ξ (an entry dropped before τ + E + σ)", file: DUR,
    edits: [["const xi = r + a.E + st.sh;", "const xi = r + a.E;"]] },
  { name: "aged-skew-of-run", what: "3.2: the run's σ in place of σ̂ in ξ (after a restart that lowers σ, an entry dropped early)", file: DUR,
    edits: [["const xi = r + a.E + st.sh;", "const xi = r + a.E + a.skew;"]] },
  { name: "aged-deferral-records", what: "3.7: a deferral that commits and records the id", file: DUR,
    edits: [["          deferred = true;\n          if (ack) this.effect(x, \"refusal\", [], tell(shaped));", "          deferred = true;\n          yield* this.commitSteps(x, D, r6, P, P.inst, { step: \"observation\", breach: [], input: { ids: inp.ids, port: inp.port }, conv: inp.conv });\n          if (ack) this.effect(x, \"refusal\", [], tell(shaped));"]] },
  { name: "aged-defer-not-full", what: "3.7: a new id deferred while the port has room for it (>= in place of >)", file: DUR,
    edits: [["if (st.count + need > a.C) until.push(st.first + 1);", "if (st.count + need >= a.C) until.push(st.first + 1);"]] },
  { name: "aged-capacity-ids-only", what: "3.2: the capacity applied to seen only", file: DUR,
    edits: [["return a.dedup ? [ids, index, records] : [ids, index];", "return [ids];"]] },
  { name: "aged-capacity-index-only", what: "3.2: the capacity applied to the index only", file: DUR,
    edits: [["return a.dedup ? [ids, index, records] : [ids, index];", "return [index];"]] },
  { name: "aged-unit-as-one", what: "3.7: a unit counted as one id", file: DUR,
    edits: [["    const need = k;\n", "    const need = 1;\n"]] },
  { name: "aged-expiry-from-reading", what: "3.2: an entry's expiry computed from the reading that counts it, not its stored ξ", file: DUR,
    edits: [["...es.map((e) => ({ ids: e.ids, x: e.x ?? fresh, entry: true })),", "...es.map((e) => ({ ids: e.ids, x: fresh, entry: true })),"]] },
  { name: "aged-count-run-e", what: "3.2: the count computed from the reading run's E in place of the stored ξ", file: DUR,
    edits: [["...es.map((e) => ({ ids: e.ids, x: e.x ?? fresh, entry: true })),", "...es.map((e) => ({ ids: e.ids, x: e.t !== undefined ? e.t + a.E + e.s! : fresh, entry: true })),"]] },
  { name: "aged-drop-run-e", what: "3.2: the drop computed from the reading run's E in place of the stored ξ", file: DUR,
    edits: [["...es.filter((e) => past(r, e.x!)).map((e) => ({ ids: e.ids, t: e.t!, s: e.s!, key: e.key })),", "...es.filter((e) => past(r, e.t! + a.E + e.s!)).map((e) => ({ ids: e.ids, t: e.t!, s: e.s!, key: e.key })),"]] },
  { name: "aged-bound-skew-at-drop", what: "L9a: B taken with the σ̂ at the drop in place of the commit's σ̂_c (a raise of σ alone defers new ids)", file: DUR,
    edits: [["for (const g of gone) st.B = Math.max(st.B ?? -Infinity, g.t + g.s);", "for (const g of gone) st.B = Math.max(st.B ?? -Infinity, g.t + st.sh);"]] },
  { name: "aged-bound-not-kept", what: "L9a: the drop bound B not kept in the payload", file: DUR,
    edits: [["for (const g of gone) st.B = Math.max(st.B ?? -Infinity, g.t + g.s);", ""]] },
  { name: "aged-bound-not-read", what: "L9a (iii): the drop bound B not read at admission (after a raise of E, a dropped id run as new)", file: DUR,
    edits: [["    const B = own(P.aged, port)?.B ?? null;\n", "    const B = null as number | null;\n"]] },
  { name: "aged-over-deferred", what: "3.7: a unit with more ids than the capacity deferred in place of refused (its queue stalls)", file: DUR,
    edits: [["return k > a.C ? \"over\" : null;", "return k > a.C ? { wait: 1000 } : null;"]] },
  { name: "aged-capacity-before-index", what: "3.7, 11.6: the capacity checked before the response index is read (a unit taken under capacity 2 refused 422 after a restart with capacity 1)", file: DUR,
    edits: [["      if (inp && (inp.retry || ag) && inp.ids.length) {\n", "      if (inp && ag && inp.ids.length > ag.C) throw new OverCapacity(x, inp.port, inp.ids.length, ag.C);\n      if (inp && (inp.retry || ag) && inp.ids.length) {\n"]] },
  { name: "aged-capacity-before-bound", what: "3.7: the capacity checked before the deferral at B + E (the retry of a dropped unit, after a restart that lowered the capacity and raised E, refused)", file: DUR,
    edits: [["    if (until.length) return { wait: Math.max(...until) - r };\n    return k > a.C ? \"over\" : null;", "    if (k > a.C) return \"over\";\n    if (until.length) return { wait: Math.max(...until) - r };\n    return null;"]] },
  { name: "aged-floor-not-raised", what: "L9a: a reading that commits nothing not raising the floor of the run", file: DUR,
    edits: [["    this.floors.set(k, r);\n", ""]] },
  { name: "aged-clock-back-honored", what: "L9a: a host clock that goes back honored", file: DUR,
    edits: [["    const r = Math.max(h, floor);\n", "    const r = h;\n"]] },
  { name: "aged-kept-record-dropped", what: "3.2, L0-F4: a record dropped past its expiry while the model keeps it", file: "runtime/index.ts",
    edits: [["      if ((s.dd ?? []).some((r) => r.p === p && nums.has(r.id) && this.modelKeeps(s, r))) continue;\n", ""]] },
  { name: "aged-record-left", what: "3.2: a record left behind by its id", file: "runtime/index.ts",
    edits: [["      if (s.dd) s.dd = s.dd.filter((r) => !(r.p === p && nums.has(r.id)));\n", ""]] },
  { name: "aged-id-left", what: "3.2: an id left behind by its record", file: "runtime/index.ts",
    edits: [["      for (const id of g) seen.delete(id);\n", ""]] },
  { name: "aged-kept-record-counted", what: "3.2: a record the model keeps past its expiry counted against the capacity (the capacity-1 dedup port stalls)", file: DUR,
    edits: [["const counted = every.filter((g) => !past(r, g.x));", "const counted = every.filter((g) => !past(r, g.x) || g.ids.some((id) => seen.has(id)));"]] },
  { name: "aged-public-option", what: "3.2: aged reachable from the public options before item 9's M3 (a field of DurableOptions)", file: DUR,
    edits: [["export interface DurableOptions extends Omit<RuntimeOptions, \"output\" | \"onBreach\"> {\n", "export interface DurableOptions extends Omit<RuntimeOptions, \"output\" | \"onBreach\"> {\n  aged?: Record<string, AgedPort>;\n"]] },
  { name: "age-public-key", what: "3.2: age reachable from the public 0.1 options (a key age of retention taken and used)", file: "runtime/index.ts",
    edits: [
      ["    if (opts.retention && typeof opts.retention === \"object\" && \"age\" in opts.retention) throw new TypeError(", "    if (opts === null) throw new TypeError("],
      ["    this.ageFn = ageOf.get(opts);\n", "    this.ageFn = ageOf.get(opts) ?? (opts.retention as { age?: AgeOf } | undefined)?.age;\n"],
    ] },
  { name: "age-public-type", what: "3.2: age reachable from the public 0.1 options (the field age of RuntimeOptions' retention)", file: "runtime/index.ts",
    edits: [["  retention?: { ids: number; records: number };", "  retention?: { ids: number; records: number; age?: AgeOf };"]] },
  { name: "aged-serve-takes-option", what: "3.2: serveDurable not refusing an option aged", file: HTTP,
    edits: [["  if (opts && typeof opts === \"object\" && \"aged\" in opts) throw new TypeError(", "  if (opts === null) throw new TypeError("]] },
  { name: "aged-over-capacity-status", what: "11.6: a unit over the capacity answered as another refusal than 422 runtime.unit_over_capacity", file: HTTP,
    edits: [["reply(422, { outcome: \"refused\", code: UNIT_OVER_CAPACITY, error: e.message });", "reply(429, { outcome: \"refused\", error: e.message });"]] },
  { name: "aged-retry-after-one", what: "refusal-policy.md 4.2: a retention deferral's Retry-After not from its retry instant", file: HTTP,
    edits: [["  return { \"retry-after\": d.reason === \"retention\" ? String(Math.floor((d.retryIn ?? 0) / 1000)) : \"1\" };", "  return { \"retry-after\": \"1\" };"]] },
  // review of M4c's retention by age (PR #88): each fails the gate retention
  { name: "aged-unstamped-left", what: "3.2: what a run without the option left not stamped before the admission (a new id it defers, retried alone, deferred for ever)", file: DUR,
    edits: [["        if (this.unstamped(P, inp.port)) {\n", "        if (inp.ids.length < 0 && this.unstamped(P, inp.port)) {\n"]] },
  { name: "aged-over-no-drain", what: "3.7, rule H: a unit over the capacity thrown with the settlements that waited for its window left waiting", file: DUR,
    edits: [["      yield* this.guardSteps(errs, this.restSteps(x, failed || this.later(x, inp)));\n      throw (refusal as", "      throw (refusal as"]] },
  { name: "aged-entry-without-id", what: "3.2: an input with no id on an aged port given an entry of the response index (kept to its ξ, outside the capacity)", file: DUR,
    edits: [["{ if (o.input.ids.length) setEntries(index, o.input.port, es); }", "setEntries(index, o.input.port, es);"]] },
  { name: "aged-xi-unchecked", what: "3.2: an expiry instant that is not a safe integer not refused before the step (the commit throws after the handler ran)", file: DUR,
    edits: [["      if (!Number.isSafeInteger(xi)) throw this.clockError(", "      if (xi !== xi) throw this.clockError("]] },
  { name: "aged-xi-before-index", what: "3.2: an expiry instant that is not a safe integer refused before the response index is read (a retry the index answers, which stores no ξ, refused)", file: DUR,
    edits: [["      if (this.agedPorts.size) this.agedAt(x, P);\n      // a retry of an acknowledged input", "      if (this.agedPorts.size) this.agedSafe(x, P);\n      // a retry of an acknowledged input"]] },
  { name: "aged-xi-unchecked-step", what: "3.2: an expiry instant that is not a safe integer not refused before the step (the handler runs, then its commit is refused)", file: DUR,
    edits: [["      if (this.agedPorts.size && !fromIndex && !found) this.agedSafe(x, P);\n", ""]] },
  { name: "aged-max-unchecked", what: "3.2: expiry + skew beyond AGED_MAX taken when the runtime is made", file: DUR,
    edits: [["        if (a.expiry + a.skew > AGED_MAX) throw new RangeError(", "        if (a.expiry < 0) throw new RangeError("]] },
  { name: "zone-ledger-not-compared", what: "PO11, A5: a tick that ends or begins an episode of another host's tz rules does not store it", file: DUR,
    edits: [["tz: i?.tz ?? [], ", ""]] },
  { name: "a5-never-absorbed", what: "PO11 (i): an occurrence of A5 never taken as absorbed (the payload keeps every one a refused unit found)", file: "runtime/index.ts",
    edits: [["    if (/^A[235]\\|/.test(occ)) return", "    if (occ.startsWith(\"A5|\")) return false;\n    if (/^A[235]\\|/.test(occ)) return"]] },
  { name: "owes-read-unmarked", what: "rule O: a read of the store that throws leaves the instance owing nothing (the timer whose firing met it is lost)", file: DUR,
    edits: [["return this.ofStore(x, () => this.store.read(x)); }", "return this.store.read(x); }"]] },
  { name: "owes-commit-unmarked", what: "rule O: a commit of the store that throws leaves the instance owing nothing", file: DUR,
    edits: [["const res = this.ofStore(x, () => this.store.commit(x, v, this.g, T));", "const res = this.store.commit(x, v, this.g, T);"]] },
  { name: "owes-stops-unmarked", what: "rule O: a listing of the stop records that throws leaves the instance owing nothing", file: DUR,
    edits: [["this.ofStore(x, () => this.listStops());", "this.listStops();"]] },
  { name: "owes-clock-unmarked", what: "rule O: a clock that throws in a step leaves the instance owing nothing", file: DUR,
    edits: [["      if (failed) this.owe(x);\n", ""]] },
  { name: "owes-not-told", what: "rule O: the host is not told that an instance owes something", file: DUR,
    edits: [["try { this.opts.onOwed?.(entity); } catch", "try { void 0; } catch"]] },
  { name: "owes-not-paid", what: "rule O: a wake does not arm the timers or report the breaches an error kept from the host", file: DUR,
    edits: [["    this.pay(x, keep);\n", ""]] },
  { name: "owes-rest-drains", what: "rule O: an entry that hands nothing (a retry from the index, a finding, a deferral) leaves what the instance owes", file: DUR,
    edits: [["yield* this.owing(x) && !failed ? this.pumpAll(x) : this.drainWaiting(x);", "void failed; yield* this.drainWaiting(x);"]] },
  { name: "owes-tick-unpaid", what: "rule O: a tick leaves what the instance owes", file: DUR,
    edits: [["    yield* this.guardSteps(errs, this.restSteps(x, failed));\n    if (refusal) throw", "    if (refusal) throw"]] },
  { name: "owes-dropped-before-read", what: "rule O: the mark dropped before the read of the payment, which throws", file: DUR,
    edits: [["    const D = this.readOf(x);\n    this.checkX(x, D);\n    m.owes = \"units\";\n", "    const D = this.store.read(x);\n    this.checkX(x, D);\n"], ["if (m.owes !== \"all\" || this.stopped || m.quarantined) return;\n", "if (m.owes !== \"all\" || this.stopped || m.quarantined) return;\n    m.owes = \"units\";\n"]] },
  { name: "owes-reported-twice", what: "F3: a breach the payment reported, in an entry the host took from a callback of its step, reported again by the step", file: DUR,
    edits: [["if (!tell || m.reported.has(b.id)) return;", "if (!tell) return;"]] },
  { name: "owes-refused-unpaid", what: "rule O: a step refused by throwing leaves what the instance owes", file: DUR,
    edits: [["      yield* this.guardSteps(errs, this.restSteps(x, failed || this.later(x, inp)));\n      // PO11: a StepError", "      // PO11: a StepError"]] },
  { name: "http-clock-timer-lost", what: "rule O: a timer whose callback meets a clock that throws is lost", file: HTTP,
    edits: [["report(e, t); runtime.owe(t.entity); return; }", "report(e, t); return; }"]] },
  { name: "http-arm-clock-lost", what: "rule O: a timer whose arming meets a clock that throws is lost", file: HTTP,
    edits: [["catch (e) { runtime.owe(t.entity); throw e; }", "catch (e) { throw e; }"]] },
  { name: "http-restart-one-read", what: "rule O: a restart whose checks passed and whose store then cannot read one instance does not serve", file: HTTP,
    edits: [["runtime.isStopped || !runtime.isOwedError(e)) {", "runtime.isStopped || true) {"]] },
  { name: "stale-fenced-silent", what: "R3: a 412 of a stale run of the receiver is not told to the operator", file: DUR,
    edits: [["        if (how === \"fenced\") giveNotice(", "        if (false) giveNotice("]] },
  { name: "fence-said-early", what: "R3: the notice of a 412 says the run stops before the answer is judged (one of a stale run of the receiver stops nothing)", file: HTTP,
    edits: [["        if (how === \"fenced\") h.words =", "        if (how === \"fenced\") notice(`a hand-off of '${h.entity}' was answered 412; this run stops (R3)`);\n        if (how === \"fenced\") h.words ="]] },
  { name: "rounds-forgotten-on-answer", what: "11.5: a 2xx that settles nothing forgets the rounds of its unit (its waits begin again, and it is told again)", file: HTTP,
    edits: [["      recall(h);\n", ""]] },
  { name: "rounds-forgotten-on-unknown", what: "11.5: a connection cut forgets the rounds of its unit", file: HTTP,
    edits: [["      if (l === undefined) wait(h,", "      if (l === undefined) rounds.delete(queueOf(h));\n      if (l === undefined) wait(h,"]] },
  { name: "rounds-unbounded", what: "11.5: the waits of a unit refused for ever grow without a bound", file: HTTP,
    edits: [["first * 2 ** Math.min(r.n, DOUBLINGS);", "first * 2 ** r.n;"]] },
  { name: "rounds-bound-low", what: "11.5: the waits of a unit refused for ever stop growing at 8 times the first", file: HTTP,
    edits: [["const DOUBLINGS = 10;", "const DOUBLINGS = 3;"]] },
  { name: "rounds-zero-delay", what: "11.5: with retryDelay 0 a unit refused for ever is handed again with no wait", file: HTTP,
    edits: [["const first = Math.max(1, retryDelay), wait", "const first = retryDelay, wait"]] },
  { name: "no-peer-at-retry-delay", what: "11.5: a unit an earlier run handed, on a port with no peer URL, tried again at retryDelay for ever, with no notice", file: HTTP,
    edits: [["    if (!base) { lasting.set(h, { why: refusedWhy(\"the port has no peer URL\") }); h.done(\"lost\"); return; }", "    if (!base) { h.done(\"lost\"); return; }"]] },
  { name: "peer-key-private-encoded", what: "11.2: a private key given for a peer as encoded PEM named spki taken", file: HTTP,
    edits: [["Buffer.isEncoding(encoding) && one(Buffer.from(key, encoding))) return true;", "Buffer.isEncoding(encoding) && one(key)) return true;"]] },
  { name: "notice-small-step-silent", what: "Q7: a small step back of the wall clock, hidden by the time passed since the last reading, not reported", file: DUR,
    edits: [["if (w < wall || behind > GRAIN + passed * SLEW) giveNotice(", "if (w < wall) giveNotice("]] },
  { name: "notice-slewed-clock", what: "Q7: a wall clock that is only slewed reported as gone back", file: DUR,
    edits: [["behind > GRAIN + passed * SLEW", "behind > GRAIN"]] },
  { name: "notice-coarse-clock", what: "Q7: a wall clock that moves in ticks reported as gone back", file: DUR,
    edits: [["behind > GRAIN + passed * SLEW", "behind > passed * SLEW"]] },
  { name: "restart-started-early", what: "Lemma U: the restart takes entries once its first instance is checked (one taken from the report of a store breach meets an instance with no note)", file: DUR,
    edits: [["      healthy.push(x);\n", "      healthy.push(x);\n      this.started = true;\n"]] },
  { name: "refused-told-once-a-run", what: "11.5: of the units a run goes on handing to receivers that refuse them, only the first is told to the operator", file: HTTP,
    edits: [["if (++r.n === 2) notice(`", "if (++r.n === 2 && !(rounds as { told?: boolean }).told && ((rounds as { told?: boolean }).told = true)) notice(`"]] },
  { name: "dot-segment-signed", what: "11.2: a hand-off of an instance named \"..\" written, with keys, to the path its URL normalizes to", file: HTTP,
    edits: [["if (dotSegment(o.entity)", "if (dotSegment(o.entity) && auth.mode === \"none\""]] },
  { name: "leap-second-short", what: "11.5: a leap second read as the second before it", file: HTTP,
    edits: [["t.getTime() + (leap ? 1000 : 0)", "t.getTime()"]] },
  { name: "leap-second-to-come-unread", what: "11.5: a leap second to come read as no date", file: HTTP,
    edits: [["return same ? t.getTime() + (leap ? 1000 : 0) : undefined;", "return same && !(leap && t.getTime() + 1000 > now) ? t.getTime() + (leap ? 1000 : 0) : undefined;"]] },
  { name: "retry-after-century-unread", what: "11.5: an RFC 850 date over 50 years ahead read as no date", file: HTTP,
    edits: [["return t !== undefined && t > last.getTime() ? at(year - 100) : t;", "return t !== undefined && t > last.getTime() ? undefined : t;"]] },
  { name: "error-after-answer-silent", what: "an error of a request's step that comes after its answer written nowhere", file: HTTP,
    edits: [["e, answered ? !known : mute", "e, answered ? false : mute"]] },
  { name: "notice-step-back-once", what: "Q7: only the first step back of the wall clock in a run reported", file: DUR,
    edits: [["if (w < wall || behind > GRAIN + passed * SLEW) giveNotice(", "if ((w < wall || behind > GRAIN + passed * SLEW) && !(this as { told?: boolean }).told && ((this as { told?: boolean }).told = true)) giveNotice("]] },
  { name: "restart-breach-cuts", what: "Q12: a store breach the payment or a publisher finds at the restart cuts the other instances, and the start throws it", file: DUR,
    edits: [["      if (e instanceof StoreBreach && this.frame!.own.has(e)) { if (e.hookFailed) this.keep(errs, e.hookError); return; }\n", ""]] },
  { name: "restart-breach-hook-lost", what: "Q12: an onStoreBreach that throws on a breach found after the restart's checks lost", file: DUR,
    edits: [["{ if (e.hookFailed) this.keep(errs, e.hookError); return; }", "{ return; }"]] },
  { name: "fenced-notice-lost", what: "R3: the notice of a 412 lost when the stop record cannot be written", file: DUR,
    edits: [["      try { this.stopRun(`a receiver of '${x}' on '${p.queue.port}' refused generation ${this.g} (R3)`); } finally {\n", "      this.stopRun(`a receiver of '${x}' on '${p.queue.port}' refused generation ${this.g} (R3)`); {\n"]] },
  { name: "owes-units-dropped", what: "rule O: the mark dropped once the timers are armed and the breaches reported, the units not handed yet", file: DUR,
    edits: [["    m.owes = \"units\";\n", "    m.owes = \"nothing\";\n"]] },
  { name: "owes-units-for-ever", what: "rule O: the mark kept once every publisher has run", file: DUR,
    edits: [["    if (m.owes === \"units\" && m.marks === marks && !m.paying && !this.held.has(x)) m.owes = \"nothing\";\n", ""]] },
  { name: "owes-settlement-unpaid", what: "rule O: a settlement hands the next unit and leaves what the instance owes", file: DUR,
    edits: [["yield* this.owing(x) && !covered ? this.pumpAll(x) : this.publishSteps(x, qk);", "yield* this.publishSteps(x, qk);"]] },
  { name: "owes-unknown-unpaid", what: "rule O: a settlement whose outcome is unknown leaves the timers and breaches the instance owes", file: DUR,
    edits: [["    if (s.at !== undefined) this.guard(errs, () => { this.pay(x, (e) => { this.keep(errs, e); }); });\n", ""]] },
  { name: "owes-stale-unpaid", what: "rule O: a request refused as a stale run's leaves what the instance owes", file: DUR,
    edits: [["    } catch (e) {\n      // (an error of the store or of the clock, and this run's", "    } catch (e) {\n      if (e instanceof StaleGeneration) throw e;\n      // (an error of the store or of the clock, and this run's"]] },
  { name: "owes-tick-report-cuts", what: "rule H, rule O: a tick whose report throws leaves what the instance owes", file: DUR,
    edits: [["    if (!refusal && out.breach.length) this.guard(errs, () => {", "    if (!refusal && out.breach.length) ((f: () => void) => { f(); })(() => {"]] },
  { name: "owes-unchecked", what: "rule O: the payment arms, reports and hands from a state it has not checked (a later run's, an older one)", file: DUR,
    edits: [["    const D = this.readOf(x);\n    this.checkX(x, D);\n    m.owes = \"units\";\n", "    const D = this.readOf(x);\n    m.owes = \"units\";\n"]] },
  { name: "owes-forgets-flight", what: "rule O: the payment forgets the unit in flight, which is handed again as a new one", file: DUR,
    edits: [["    m.owes = \"units\";\n", "    m.owes = \"units\";\n    for (const [k, p] of [...this.pubs]) if (k.startsWith(`${x}\\u0000`) && p.busy && !p.handing) this.pubs.delete(k);\n"]] },
  { name: "owes-rest-arms-only", what: "rule O: an entry that hands nothing of its own arms and reports what is owed, and hands no unit", file: DUR,
    edits: [["yield* this.owing(x) && !failed ? this.pumpAll(x) : this.drainWaiting(x);", "if (!failed) { this.pay(x, () => {}); const m = this.mem(x); if (m.owes === \"units\") m.owes = \"nothing\"; } yield* this.drainWaiting(x);"]] },
  { name: "owes-clock-at-once", what: "rule O: a step the clock cut pays by itself (a timer it goes on refusing fires again at once, without end)", file: DUR,
    edits: [["yield* this.owing(x) && !failed ? this.pumpAll(x)", "void failed; yield* this.owing(x) ? this.pumpAll(x)"]] },
  { name: "host-error-swallowed", what: "rule H: an error of the host in a payment lost when the entry throws a plain error of its own", file: DUR,
    edits: [["!holds(e, \"hostError\", h)) giveNotice(", "false) giveNotice("]] },
  { name: "host-error-unheld", what: "rule H: an error of the host lost when the entry's own error cannot hold it", file: DUR,
    edits: [["!holds(e, \"hostError\", h)) giveNotice(this.opts,", "!holds(e, \"hostError\", h)) giveNotice({},"]] },
  { name: "clock-reading-unmarked", what: "rule O: a clock reading that is refused (NaN) leaves the instance owing nothing (the timer is lost)", file: DUR,
    edits: [["if (!Number.isInteger(t)) throw this.clockError(new Error(`the runtime's clock gave ${t}, not whole ms`));", "if (!Number.isInteger(t)) throw new Error(`the runtime's clock gave ${t}, not whole ms`);"]] },
  { name: "aged-xi-unmarked", what: "rule O: a reading retention by age refuses leaves the instance owing nothing", file: DUR,
    edits: [["throw this.clockError(new RangeError(`retention by age on '${port}' of '${x}': the expiry instant ξ at the reading ${r} (${xi}) is not a safe integer; refused before the step`));", "throw new RangeError(`retention by age on '${port}' of '${x}': the expiry instant ξ at the reading ${r} (${xi}) is not a safe integer; refused before the step`);"]] },
  { name: "owed-error-value", what: "rule O: an error of the store that is no object is not known as the store's", file: DUR,
    edits: [[": this.owedValue !== null && Object.is(this.owedValue.e, e); }", ": false; }"]] },
  { name: "owed-hook-hides", what: "rule O: an onOwed that throws hides the store's error", file: DUR,
    edits: [["    try { this.opts.onOwed?.(entity); } catch { /* its error is no answer of the entry */ }", "    this.opts.onOwed?.(entity);"]] },
  { name: "owed-told-after-stop", what: "rule O: the host is told that an instance of a stopped run is owed", file: DUR,
    edits: [["    if (this.stopped || m.quarantined) return;\n    try { this.opts.onOwed", "    try { this.opts.onOwed"]] },
  { name: "breach-of-another-cuts", what: "rule H, Q12: a store breach of another instance, thrown through a callback, cuts the work on this one", file: DUR,
    edits: [["if (this.cuts(e, errs.x)) throw e;", "if (this.cuts(e, e instanceof StoreBreach ? e.entity : errs.x)) throw e;"]] },
  { name: "notice-recursive", what: "Q7: a step back of the wall clock noted after its notice (a host that reads the clock from it is told again and again)", file: DUR,
    edits: [["    this.lastWall = w;\n    this.lastMono = performance.now();\n    if (w", "    if (w"], ["    // (read again: a host", "    this.lastWall = w;\n    this.lastMono = performance.now();\n    // (read again: a host"]] },
  { name: "notice-slew-third", what: "Q7: the tolerance of a slew a third of the time passed", file: DUR,
    edits: [["SLEW = 1 / 8", "SLEW = 1 / 3"]] },
  { name: "notice-grain-95", what: "Q7: the tolerance of a coarse clock 95 ms", file: DUR,
    edits: [["GRAIN = 50;", "GRAIN = 95;"]] },
  { name: "notice-reads-exchanged", what: "Q7: the wall clock read before the monotonic one (a pause between the two is a step back)", file: DUR,
    edits: [["const before = performance.now(), w = Date.now(), wall", "const w = Date.now(), before = performance.now(), wall"]] },
  { name: "restart-store-error-first", what: "3.6: at the restart, an error of the store thrown in place of the host's (the adapter serves)", file: DUR,
    edits: [["    this.rethrow(errs);\n    this.rethrow(cut);", "    this.rethrow(cut);\n    this.rethrow(errs);"]] },
  { name: "http-restart-clock-fails", what: "rule O: a clock that throws once at the restart taken for an error of the host (the adapter does not serve)", file: DUR,
    edits: [["if (this.frame) this.frame.clock++; this.owedError(e); return e; }", "if (this.frame) this.frame.clock++; return e; }"]] },
  { name: "http-restart-host-serves", what: "3.6: a restart that meets an error of the host serves", file: HTTP,
    edits: [["|| runtime.isStopped || !runtime.isOwedError(e)) {", "|| runtime.isStopped) {"]] },
  { name: "http-restart-silent", what: "3.6: the error of a restart that serves all the same is not reported", file: HTTP,
    edits: [["    tell(\"the restart, on an instance recovered later\", e);\n", ""]] },
  { name: "http-request-error-silent", what: "rule O: an error at a request, before its answer, written nowhere, whatever it is", file: HTTP,
    edits: [["e, answered ? !known : mute || runtime.isOwedError(cause) || (cause instanceof StoreBreach && cause.hookFailed));", "e, answered && !known);"]] },
  { name: "http-request-store-error-silent", what: "rule O: an error of the store a client gets as a 500 written nowhere", file: HTTP,
    edits: [["mute || runtime.isOwedError(cause) ||", "mute ||"]] },
  { name: "http-request-host-error-silent", what: "rule H: an error that came with an entry's own written nowhere (a request, a hand-off, a wake, the restart)", file: HTTP,
    edits: [["    errorsOf(e).forEach((x, k) => { if ((k || own)", "    errorsOf(e).slice(0, 1).forEach((x, k) => { if ((k || own)"]] },
  { name: "entry-undefined-lost", what: "rule H: a thrown undefined that came with an entry's own error, read as none", file: DUR,
    edits: [["h = all.length > 1 || all[0] === undefined ? new SeveralErrors(all) : all[0];", "h = all.length > 1 ? new SeveralErrors(all) : all[0];"]] },
  { name: "http-timer-host-error-silent", what: "rule H: an error of the host that a refused timer brought with it not reported", file: HTTP,
    edits: [["errorsOf(e).forEach((x, k) => { report(", "errorsOf(e).slice(0, 1).forEach((x, k) => { report("]] },
  { name: "http-timer-error-silent", what: "an error of a timer's step not reported", file: HTTP,
    edits: [["errorsOf(e).forEach((x, k) => { report(", "errorsOf(e).forEach((x, k) => { if (k || e instanceof StepError) report("]] },
  { name: "http-owed-hook-dropped", what: "rule O: the onOwed a host gives serveDurable is not called", file: HTTP,
    edits: [["onOwed: (x: string) => { rewake(x); opts.onOwed?.(x); },", "onOwed: (x: string) => { rewake(x); },"]] },
  { name: "no-peer-constant-delay", what: "11.5: a unit kept in flight on a port with no peer URL handed again every retryDelay, for ever", file: HTTP,
    edits: [["wait(h, backoff(h, l.why), release); }", "const w = backoff(h, l.why); wait(h, /no peer URL/.test(l.why) ? retryDelay : w, release); }"]] },
  { name: "dot-segment-keys-silent", what: "an instance named \".\" or \"..\" not reported when the hand-offs are signed", file: HTTP,
    edits: [["if (dotSegment(o.entity)) {", "if (dotSegment(o.entity) && auth.mode === \"keys\") { resolve(\"unwritten\"); return; } else if (dotSegment(o.entity)) {"]] },
  { name: "payment-arms-stale", what: "3.6, rule O: a payment arms a timer at the generation it read, after a step the host took from its schedule started it again", file: DUR,
    edits: [["      if (m.expect !== at) {\n        const now", "      if (m.expect !== at && !m) {\n        const now"]] },
  { name: "publisher-cut-unowed", what: "rule O: a publisher that a copies of the host cuts before its hand-off leaves its unit owed to nobody (no wake is armed)", file: DUR,
    edits: [["      if (!s.handed && !this.cuts(e, x) && this.mem(x).owes !== \"all\") this.owe(x);\n", ""]] },
  { name: "publisher-handed-owed", what: "rule O: a unit whose transport threw owed, as well as left to the wake of onUnknown", file: DUR,
    edits: [["      s.handed = true;\n      this.guard(errs, () => this.effect(", "      this.guard(errs, () => this.effect("]] },
  { name: "clock-back-unmarked", what: "rule O, Q7: a clock that went back leaves the instance owing nothing (the timer is lost)", file: DUR,
    edits: [["if (c instanceof ClockWentBack && c.isOf(this.inner)) this.clockError(c);", "void c;"]] },
  { name: "entry-first-error-only", what: "rule H: of several errors kept in an entry, those after the first lost", file: DUR,
    edits: [["    errs.first ??= { e };\n    this.frame?.kept.push(e);\n", "    errs.first ??= { e };\n    if (!this.frame?.kept.length) this.frame?.kept.push(e);\n"]] },
  { name: "entry-errors-lost", what: "rule H: the errors an entry met before the one that cut it lost", file: DUR,
    edits: [["const all = this.whole(x, e, frame);", "const all = frame.kept.includes(e) ? this.whole(x, e, frame) : e;"]] },
  { name: "entry-errors-stale", what: "rule H: an error object thrown again carries what came with it in an earlier entry", file: DUR,
    edits: [["=== had.host) holds(o, \"hostError\", undefined);", "=== had.host) void 0;"]] },
  { name: "entry-errors-through-lost", what: "rule H: what an entry taken in a callback gave its error taken off when the error goes through", file: DUR,
    edits: [["(carried.get(o)?.at ?? Infinity) <= since)", "carried.has(o))"], ["...heldIn(k)]", "k]"]] },
  { name: "entry-errors-over", what: "rule H: what an error came with overwritten by the errors of the entry it goes through", file: DUR,
    edits: [["const all = held === undefined ? others : [held, ...others]", "const all = others"]] },
  { name: "owes-dropped-mid-payment", what: "rule O: the mark dropped by an entry the host takes from a payment's callback, the payment not done", file: DUR,
    edits: [["m.marks === marks && !m.paying && ", "m.marks === marks && "]] },
  { name: "owes-dropped-nested", what: "rule O: the mark dropped by a wake nested in a step's window, which hands no copy", file: DUR,
    edits: [["!m.paying && !this.held.has(x)) m.owes", "!m.paying) m.owes"]] },
  { name: "payment-recheck-dropped", what: "rule O: the state the payment reads after a step taken from it not checked", file: DUR,
    edits: [["        const now = this.readOf(x);\n        this.checkX(x, now);\n", "        const now = this.readOf(x);\n"]] },
  { name: "payment-unknown-host-lost", what: "rule H: an error of the host in the payment of a settlement left unknown lost", file: DUR,
    edits: [["this.pay(x, (e) => { this.keep(errs, e); });", "this.pay(x, () => {});"]] },
  { name: "payment-cut-by-unknown", what: "rule O: an onUnknown that throws cuts the payment of a settlement left unknown", file: DUR,
    edits: [["      if (committed || this.frame!.own.has(e)) this.rethrow(errs);", "      this.rethrow(errs);"]] },
  { name: "tick-breach-unidentified", what: "PO11, rule H: a tick's breach not told when a callback of the host threw, with no onBreach", file: DUR,
    edits: [["    this.rethrow(errs, c ? { x, id: c, breach: out.breach } : undefined);\n    return out;", "    this.rethrow(errs);\n    return out;"]] },
  { name: "owes-loss-unpaid", what: "rule O: a loss that settles its unit leaves what the instance owes", file: DUR,
    edits: [["yield* this.owing(x) && !covered ? this.pumpAll(x) : this.publishSteps(x, qk);", "yield* this.owing(x) && !covered && how !== \"lost\" ? this.pumpAll(x) : this.publishSteps(x, qk);"]] },
  { name: "owed-told-quarantined", what: "rule O, Q12: the host is told that a quarantined instance is owed", file: DUR,
    edits: [["    if (this.stopped || m.quarantined) return;\n    try { this.opts.onOwed", "    if (this.stopped) return;\n    try { this.opts.onOwed"]] },
  { name: "notice-less-dropped", what: "Q7: a wall clock that reads less than at the last reading, by less than the tolerance, gives no notice", file: DUR,
    edits: [["if (w < wall || behind > GRAIN + passed * SLEW) giveNotice(", "if (behind > GRAIN + passed * SLEW) giveNotice("]] },
  { name: "http-breach-past-take-silent", what: "D-FT-1: an error past the take point that is not the store's own (a store breach) written nowhere, the connection cut", file: HTTP,
    edits: [["answered ? !known : mute || runtime", "answered ? !known : runtime"]] },
  { name: "http-breach-report-silent", what: "Q12: a store breach whose report to the host threw written nowhere", file: HTTP,
    edits: [[" || (cause instanceof StoreBreach && cause.hookFailed));", ");"]] },
  { name: "http-breach-hook-silent", what: "Q12: the error of an onStoreBreach that throws at a request written nowhere", file: HTTP,
    edits: [["((e instanceof StepError || e instanceof StoreBreach) && e.hookFailed", "(e instanceof StepError && e.hookFailed"]] },
  { name: "http-owed-hook-first", what: "rule O: an onOwed of the host that throws leaves the adapter's own wake unarmed", file: HTTP,
    edits: [["onOwed: (x: string) => { rewake(x); opts.onOwed?.(x); },", "onOwed: (x: string) => { opts.onOwed?.(x); rewake(x); },"]] },
  { name: "owes-refused-at-once", what: "rule O: a firing whose step is refused pays, its timer armed at once: no pause while an error goes on marking the instance", file: DUR,
    edits: [["return !inp && this.mem(x).owes === \"all\"; }", "return !x && !inp; }"]] },
  { name: "owes-violation-at-once", what: "rule O: the same, for a firing refused by an answer only", file: DUR,
    edits: [["refused(answer) && this.later(x, inp) ? this.drainWaiting(x) : this.pumpAll(x, undefined, done !== null && taken(answer)));", "this.pumpAll(x, undefined, done !== null && taken(answer)));"]] },
  { name: "owes-throw-at-once", what: "rule O: the same, for a firing refused by throwing only", file: DUR,
    edits: [["      yield* this.guardSteps(errs, this.restSteps(x, failed || this.later(x, inp)));\n      // PO11: a StepError", "      yield* this.guardSteps(errs, this.restSteps(x, failed));\n      // PO11: a StepError"]] },
  { name: "owes-refused-dropped", what: "rule O: a firing whose step is refused drops the mark of what it leaves to the wake", file: DUR,
    edits: [["return !inp && this.mem(x).owes === \"all\"; }", "const m = this.mem(x), l = !inp && m.owes === \"all\"; if (l) m.owes = \"nothing\"; return l; }"]] },
  { name: "owed-wake-at-once", what: "rule O: the wake of an owed instance comes at once, not after retryDelay", file: HTTP,
    edits: [["wake(entity, retryDelay, () => { again.delete(entity); });", "wake(entity, 0, () => { again.delete(entity); });"]] },
  { name: "clock-back-others", what: "rule O: the clock of another runtime gone back, passed on by an external, taken for this one's", file: DUR,
    edits: [["c instanceof ClockWentBack && c.isOf(this.inner)", "c instanceof ClockWentBack"]] },
  { name: "clock-back-timer-only", what: "rule O: a clock gone back marks the instance at a firing only, not at a message or a unit", file: DUR,
    edits: [["if (c instanceof ClockWentBack &&", "if (!inp && c instanceof ClockWentBack &&"]] },
  { name: "entry-hook-stale", what: "rule H: a StepError thrown again carries the hookError an earlier entry gave it", file: DUR,
    edits: [["holds(o, \"hookFailed\", false)) holds(o, \"hookError\", undefined);", "had === undefined) void 0;"]] },
  { name: "entry-hook-own-taken", what: "rule H: a StepError thrown again loses the hookError it came with", file: DUR,
    edits: [["\"hook\" in had && o instanceof StepError && heldBy(o, \"hookError\") === had.hook &&", "o instanceof StepError &&"]] },
  { name: "entry-own-error-lost", what: "rule H: the error of a refused step lost when the store or a store breach cuts the entry after it", file: DUR,
    edits: [["      if (!(e instanceof RecordGone)) this.frame?.kept.push(e);\n", ""]] },
  { name: "entry-refusal-lost", what: "rule H: the error of a request refused before its step lost when the store or a store breach cuts the entry after it", file: DUR,
    edits: [["      this.frame?.kept.push(e);\n      refusal = { e };\n    } finally {\n      this.cap.delete(x);\n      failed = release();\n    }\n    if (refusal) {", "      refusal = { e };\n    } finally {\n      this.cap.delete(x);\n      failed = release();\n    }\n    if (refusal) {"]] },
  { name: "steperror-first-hook-only", what: "rule H: of several errors that go with a StepError, the first only", file: DUR,
    edits: [["const hook = others.length > 1 ? new SeveralErrors(others) : others[0];", "const hook = others[0];"]] },
  { name: "steperror-hook-full", what: "rule H: the errors that go with a StepError that has a hookError lost", file: DUR,
    edits: [["    const held = heldBy(e, \"hostError\");", "    if (e instanceof StepError) return e;\n    const held = heldBy(e, \"hostError\");"]] },
  { name: "notice-first-only", what: "rule H: the notice of an error that cannot hold several others names the first only", file: DUR,
    edits: [["that threw another: ${saysOf([...carriedBy(h)])}`", "that threw another: ${describeThrown(others[0])}`"]] },
  { name: "entry-cause-again", what: "rule H: the cause of a StepError given again as its hookError", file: DUR,
    edits: [[" && !(e instanceof StepError && k === e.cause)", ""]] },
  { name: "entry-error-itself", what: "rule H: an error thrown carries itself", file: DUR,
    edits: [["filter((k) => k !== e && !(", "filter((k) => !("]] },
  { name: "restart-cut-unowed", what: "rule O: a publisher a copies of the host cuts at the restart leaves its unit owed to nobody", file: DUR,
    edits: [["if (!s.handed && !this.cuts(e, x) &&", "if (!s.handed && !this.cuts(e, x) && !this.starting &&"], ["  private frame: Frame | null = null;\n", "  private frame: Frame | null = null;\n  private starting = false;\n"], ["    for (const x of healthy) try { yield* this.pumpAll(x, kept); } catch (e) { kept(e); }\n", "    this.starting = true;\n    for (const x of healthy) try { yield* this.pumpAll(x, kept); } catch (e) { kept(e); }\n    this.starting = false;\n"]] },
  { name: "count-handed-owed", what: "rule O: a publisher that goes on after its count's report threw, and hands the next unit, owed as well", file: DUR,
    edits: [["            s.handed = true; // (the publisher that goes on says for itself)\n", ""]] },
  { name: "http-several-first", what: "rule H: of several errors that go with one, the adapter writes the first", file: HTTP,
    edits: [["e instanceof SeveralErrors ? [...e.errors] : [", "e instanceof SeveralErrors ? [e.errors[0]] : ["]] },
  { name: "http-wake-host-error-silent", what: "rule H: an error that came with a wake's own written nowhere", file: HTTP,
    edits: [["        try { runtime.wake(entity); } catch (e) { tell(`a wake of '${entity}'`, e); }", "        try { runtime.wake(entity); } catch (e) { if (!(e instanceof RunStopped)) console.error(`viz runtime: a wake of '${entity}': ${say(e)}`); }"]] },
  { name: "http-timer-breach-hook-silent", what: "Q12: at a timer, the error of an onStoreBreach that throws not reported", file: HTTP,
    edits: [["errorsOf(e).forEach((x, k) => { report(", "(e instanceof StoreBreach ? [e] : errorsOf(e)).forEach((x, k) => { report("]] },
  { name: "http-answered-error-told", what: "a request's own error, which its answer says, written to standard error too", file: HTTP,
    edits: [["if ((k || own) && !(x", "if (!(x"]] },
  { name: "http-breach-told-twice", what: "Q12: a store breach its hook has got written to standard error too", file: HTTP,
    edits: [["(cause instanceof StoreBreach && cause.hookFailed));", "cause instanceof StoreBreach);"]] },
  { name: "http-stop-told", what: "a wake that stops the run written as an error", file: HTTP,
    edits: [["if ((k || own) && !(x instanceof RunStopped)) console", "if (k || own) console"]] },
  { name: "owes-cut-at-once", what: "rule O: the same, for a firing whose commit a callback of the host cuts (`outside`)", file: DUR,
    edits: [["      yield* this.guardSteps(errs, this.restSteps(x, failed || this.later(x, inp)));\n      throw (refusal as", "      yield* this.guardSteps(errs, this.restSteps(x, failed));\n      throw (refusal as"]] },
  { name: "owed-wake-halved", what: "rule O: the wake of an owed instance comes after half the pause", file: HTTP,
    edits: [["wake(entity, retryDelay, () => { again.delete(entity); });", "wake(entity, retryDelay / 2, () => { again.delete(entity); });"]] },
  { name: "unknown-wake-halved", what: "11.5: a unit whose outcome is unknown handed again after half the pause", file: HTTP,
    edits: [["wait(h, retryDelay, h.hold(true));", "wait(h, retryDelay / 2, h.hold(true));"]] },
  { name: "unknown-unheld", what: "11.5: a unit whose outcome is unknown handed again by any wake of its instance, before its pause ends", file: HTTP,
    edits: [["wait(h, retryDelay, h.hold(true));", "wait(h, retryDelay, () => {});"]] },
  { name: "unknown-wakes-add-up", what: "11.5: each attempt with no known outcome asks for a wake of its own, the earlier ones not taken back", file: HTTP,
    edits: [["    waits.get(q)?.();\n", ""]] },
  { name: "unknown-held-from-steps", what: "11.5: a step taken does not hand a unit in its pause", file: HTTP,
    edits: [["wait(h, retryDelay, h.hold(true));", "wait(h, retryDelay, h.hold());"]] },
  { name: "pause-ignored-by-wakes", what: "11.5: a wake hands a unit in its pause", file: DUR,
    edits: [["else if (step === undefined || p.token > step || !p.hold.steps) return;", "else if (!p.hold.steps) return;"]] },
  { name: "pause-holds-steps", what: "11.5: the runtime keeps a unit in its pause from a step taken", file: DUR,
    edits: [["else if (step === undefined || p.token > step || !p.hold.steps) return;", "else return;"]] },
  { name: "pause-outlives-hand-off", what: "11.5: the hold of a unit that a step handed goes on", file: DUR,
    edits: [["      p.h = h;\n      p.hold = undefined;\n", "      p.h = h;\n"]] },
  { name: "pause-refused-step", what: "11.5: a step refused hands a unit in its pause", file: DUR,
    edits: [["this.pumpAll(x, undefined, done !== null && taken(answer)));", "this.pumpAll(x, undefined, true));"]] },
  { name: "entry-finding-lost", what: "rule H: the error of a finding (Q10) lost when a store breach cuts the entry after it", file: DUR,
    edits: [["      this.frame?.kept.push(se);\n", ""]] },
  { name: "clock-back-shows-runtime", what: "the error of a clock gone back holds the runtime as a field that a host writes out with it", file: "runtime/index.ts",
    edits: [["this.#runtime = runtime; }", "this.#runtime = runtime; Object.assign(this, { runtime }); }"]] },
  { name: "entry-cause-stale", what: "rule H: the cause of a StepError carries the error an earlier entry gave it", file: DUR,
    edits: [[".flatMap((k) => (k instanceof StepError ? [k, k.cause] : [k]))", ""]] },
  { name: "entry-hook-undefined-stale", what: "rule H: a StepError thrown again keeps the `undefined` an earlier entry gave it", file: DUR,
    edits: [["if (\"hook\" in had && o instanceof", "if (had.hook !== undefined && o instanceof"]] },
  { name: "entry-both-stale", what: "rule H: a StepError thrown through two entries, then again, keeps the hookError of the first", file: DUR,
    edits: [["{ ...carried.get(e as object), host: h,", "{ host: h,"]] },
  { name: "refused-firing-no-drain", what: "rule O: a firing refused on an owed instance leaves the settlements that waited for its window", file: DUR,
    edits: [["refused(answer) && this.later(x, inp) ? this.drainWaiting(x) : this", "refused(answer) && this.later(x, inp) ? (function* () {})() : this"]] },
  { name: "thrown-firing-no-drain", what: "rule O: the same, for a firing refused by throwing", file: DUR,
    edits: [["yield* this.owing(x) && !failed ? this.pumpAll(x) : this.drainWaiting(x);", "if (this.owing(x) && !failed) yield* this.pumpAll(x); else if (!failed) yield* this.drainWaiting(x);"]] },
  { name: "record-gone-told", what: "Q10: the internal error of a unit whose member finds no record given to the host with the finding", file: DUR,
    edits: [["if (!(e instanceof RecordGone)) this.frame", "this.frame"]] },
  { name: "clock-error-of-another", what: "rule O: the clock's error in a step on another instance, taken by a callback of a step on x, marks x too", file: DUR,
    edits: [["finally { this.frame = outer; }", "finally { if (outer && frame.clock) outer.clock++; this.frame = outer; }"]] },
  { name: "settlement-pumps-all", what: "rule O: each settlement of a recovery runs every queue again, for the square of their number", file: DUR,
    edits: [["this.owing(x) && !covered ?", "this.owing(x) ?"]] },
  { name: "pump-forgets-cut", what: "rule O: a recovery one of whose publishers was cut drops the mark, once another entry has paid", file: DUR,
    edits: [["m.marks === marks && ", ""]] },
  { name: "error-of-another-cuts", what: "rule O: an error of the store or of the clock of another instance, let through by a callback, cuts the entry as its own would, x not marked", file: DUR,
    edits: [["return this.frame!.own.has(e) || this.cuts(e, x);", "return this.isOwedError(e) || this.cuts(e, x);"]] },
  { name: "breach-of-another-cuts-step", what: "rule H: a store breach of another instance, let through by a callback, cuts the entry as its own would", file: DUR,
    edits: [[" && e.entity === x); }", "); }"]] },
  { name: "settlement-error-of-another", what: "rule O: a settlement that a clock's or store's error of another instance ends pays nothing, x not marked", file: DUR,
    edits: [["if (committed || this.frame!.own.has(e)) this.rethrow(errs);", "if (committed || this.isOwedError(e)) this.rethrow(errs);"]] },
  { name: "entry-through-itself-only", what: "rule H: an error let through brings what it carries, and its cause does not bring its own", file: DUR,
    edits: [["(carried.get(o)?.at ?? Infinity) <= since)", "!through.has(o) && carried.has(o))"], ["for (const k of carriedBy(all)) outer", "for (const k of [all]) outer"], ["...heldIn(k)]", "k]"]] },
  { name: "entry-stale-of-another-run", what: "rule H: what an earlier run of the process gave an error of the host is given again by the next run", file: DUR,
    edits: [["<= since) {", "<= since && (carried.get(o) as { by?: unknown }).by === this) {"], ["hook, at: ++gifts }", "hook, at: ++gifts, by: this } as never"], ["host: h, at: ++gifts }", "host: h, at: ++gifts, by: this } as never"]] },
  { name: "entry-through-cause-bare", what: "rule H: what came with the cause of an error, let through alone, is lost when an entry since has thrown the same object", file: DUR,
    edits: [["for (const k of carriedBy(all)) outer", "for (const k of [all]) outer"]] },
  { name: "entry-through-taken-off", what: "rule H: what came with an error is lost when an entry since has thrown the same object", file: DUR,
    edits: [["if (!given.has(c)) { others.push(c); carriedBy(c, given); }", "{}"]] },
  { name: "notice-first-error-only", what: "rule H: the notice for an error that can hold no other names the first only, not what came with it", file: DUR,
    edits: [["${saysOf([...carriedBy(h)])}`);", "${describeThrown(h)}`);"]] },
  { name: "external-came-lost", what: "rule H: what came with a RuntimeError that an external throws (a violation) is lost", file: DUR,
    edits: [["if (came.length) giveNotice(", "if (came.length > 1e9) giveNotice("]] },
  { name: "externals-frozen-refused", what: "a host whose `externals` is a frozen object has every external refused", file: DUR,
    edits: [["new Proxy(Object.create(given) as typeof given, {", "new Proxy(given, {"]] },
  { name: "frozen-error-replaced", what: "rule H: an error of the host that can hold no other is replaced by the failure to attach one", file: DUR,
    edits: [["Reflect.set(e, key, v)) &&", "((e as Record<string, unknown>)[key] = v, true)) &&"], ["[key] === v; } catch { return false; }", "[key] === v; } finally { /* thrown */ }"]] },
  { name: "error-half-attached", what: "rule H: a StepError that refuses the other's place is thrown with its flag alone set, and no notice", file: DUR,
    edits: [["        if (hook === undefined || holds(e, \"hookError\", hook)) {", "        if (hook === undefined || holds(e, \"hookError\", hook) || hook) {"]] },
  { name: "error-getter-thrown", what: "rule H: a getter of an error of the host that throws ends the entry in its place", file: DUR,
    edits: [["  try { return (e as Record<string, unknown>)[key]; } catch { return undefined; }", "  return (e as Record<string, unknown>)[key];"]] },
  { name: "frozen-ids-assigned", what: "PO11: the ids assigned to a frozen StepError of the host's own replace it with a TypeError", file: DUR,
    edits: [["        holds(thrown, \"ids\", ids.map((i, k) => had?.[k] ?? i));", "        thrown.ids = ids.map((i, k) => had?.[k] ?? i);"]] },
  { name: "stop-arms-the-rest", what: "R6, rule O: a stop called from a schedule of a payment arms the timers after it", file: DUR,
    edits: [["      if (this.stopped || m.quarantined) return;\n      if (m.expect !== at) {", "      if (m.expect !== at) {"]] },
  { name: "stop-reports-the-rest", what: "R6, rule O: a stop called from a report of a payment reports the breaches after it", file: DUR,
    edits: [["      if (this.stopped || m.quarantined) return;\n      try { this.reportCommitted(x, b); }", "      if (m.quarantined) return;\n      try { this.reportCommitted(x, b); }"]] },
  { name: "owed-error-swallowed", what: "rule O: a tick cut by the store marks its instance and hides the error from its caller", file: DUR,
    edits: [["{ return this.drive(entity, this.tickSteps(entity)); }", "{ try { return this.drive(entity, this.tickSteps(entity)); } catch (e) { if (!this.isOwedError(e)) throw e; return { late: [], breach: [] }; } }"]] },
  { name: "copies-entry-unseen", what: "PUBLISH: a publisher goes on with its old read after the host took an entry from `copies` (a unit in flight handed again, or a commit in conflict)", file: DUR,
    edits: [["m.quarantined || p.token !== turn) return;\n      if (m.expect !== at) continue;\n", "m.quarantined) return;\n"]] },
  { name: "pump-unchecked", what: "rule O: the queues of an instance taken from a read that is not checked", file: DUR,
    edits: [["    const D = this.readOf(x);\n    this.checkX(x, D);\n    const qs", "    const D = this.readOf(x);\n    const qs"]] },
  { name: "restart-breach-let-through", what: "rule H: a store breach of an entry of the host, let through by a callback of the restart, taken for one of its own, and lost", file: DUR,
    edits: [["if (e instanceof StoreBreach && this.frame!.own.has(e)) {", "if (e instanceof StoreBreach && this.ownBreaches.has(e)) {"]] },
  { name: "tick-refusal-lost", what: "rule H: the error a tick is refused with lost when a store breach cuts the tick after it", file: DUR,
    edits: [["throw e; // (as in a step)\n      this.frame?.kept.push(e);\n", "throw e; // (as in a step)\n"]] },
  { name: "pause-rejected-step", what: "11.5: a request the protocol rejects, or one beyond `max`, hands a unit in its pause", file: DUR,
    edits: [["this.pumpAll(x, undefined, done !== null && taken(answer)));", "this.pumpAll(x, undefined, done !== null && !refused(answer)));"]] },
  { name: "pause-unit-no-step", what: "11.5: a unit taken does not hand a unit in its pause", file: DUR,
    edits: [["this.pumpAll(x, undefined, done !== null && taken(answer)));", "this.pumpAll(x, undefined, done !== null && !unit && taken(answer)));"]] },
  { name: "pause-timer-no-step", what: "11.5: a timer whose step is taken does not hand a unit in its pause", file: DUR,
    edits: [["this.pumpAll(x, undefined, done !== null && taken(answer)));", "this.pumpAll(x, undefined, done !== null && inp !== null && taken(answer)));"]] },
  { name: "covered-any-mark", what: "rule O: a settlement within a recovery leaves the other queues to it also when an error has marked the instance again", file: DUR,
    edits: [["const covered = m.owes === \"units\" && m.pumps > 0;", "const covered = m.pumps > 0;"]] },
  { name: "owed-wake-late", what: "rule O: the wake of an owed instance comes after four pauses", file: HTTP,
    edits: [["wake(entity, retryDelay, () => { again.delete(entity); });", "wake(entity, retryDelay * 4, () => { again.delete(entity); });"]] },
  { name: "unknown-wake-quarter-short", what: "11.5: a unit whose outcome is unknown handed again after three quarters of the pause", file: HTTP,
    edits: [["wait(h, retryDelay, h.hold(true));", "wait(h, retryDelay * 0.75, h.hold(true));"]] },
  { name: "waits-per-port", what: "11.5: one wait for each port, not for each conversation of it", file: HTTP,
    edits: [["    const q = queueOf(h);\n    waits.get(q)", "    const q = JSON.stringify([h.entity, h.queue.port]);\n    waits.get(q)"]] },
  { name: "deferred-wakes-add-up", what: "11.5: a deferral does not take back the wake an earlier attempt asked for", file: HTTP,
    edits: [["wait(h, deferrals.get(h) ?? retryDelay, release);", "wake(h.entity, deferrals.get(h) ?? retryDelay, release);"]] },
  { name: "refused-wakes-add-up", what: "11.5: a refusal that does not settle its unit does not take back the wake an earlier attempt asked for", file: HTTP,
    edits: [["wait(h, backoff(h, l.why), release); }", "wake(h.entity, backoff(h, l.why), release); }"]] },
  { name: "wake-second-part-kept", what: "11.5: a wake armed in parts, taken back in its second one, goes off all the same", file: HTTP,
    edits: [["wakes.add(last = h);", "wakes.add(h); last ??= h;"]] },
  { name: "settlement-no-drain", what: "rule H: an answer for another queue that came while a settlement had the window waits for the next entry", file: DUR,
    edits: [["    yield* this.guardSteps(errs, this.drainWaiting(x));\n    this.rethrow(errs);\n  }\n  /** the settlement commit", "    this.rethrow(errs);\n  }\n  /** the settlement commit"]] },
  { name: "step-timers-stale", what: "STEP line 12: a timer of the step armed or disarmed though a step taken from a callback of the one before has started it again", file: DUR,
    edits: [["this.arm(x, m, cap.sched, (e) =>", "for (const s of cap.sched) this.arm(x, m, [s], (e) =>"]] },
  { name: "pause-twice-by-step", what: "11.5: a step taken hands a unit a second time, in the pause of an attempt made as its queues were pumped", file: DUR,
    edits: [["p.token > step || ", ""]] },
  { name: "restart-errors-before-breach", what: "rule H: the errors of a publisher of the restart lost when a store breach ends it", file: DUR,
    edits: [["if (!errs.first && !cut.first && this.frame!.kept.length) errs.first", "if (this.frame!.kept.length > 1e9) errs.first"]] },
  { name: "copies-asked-again", what: "3.9 (4): `copies` is asked again at each re-reading of a publisher: one that commits an entry at every call never lets the entry end", file: DUR,
    edits: [["(asked ??= !!(","(asked = !!("]] },
  { name: "copies-answer-undefined", what: "3.9 (4): an answer of `copies` that is no boolean is taken for none, and the host asked again", file: DUR,
    edits: [["(asked ??= !!(this.opts.copies ? this.opts.copies(u.queue) : !learned))","(asked ??= (this.opts.copies ? this.opts.copies(u.queue) : !learned))"]] },
  { name: "copies-step-unseen", what: "PUBLISH: a publisher goes on with its old read after an entry taken from `copies` committed and handed nothing of its queue: a count in conflict", file: DUR,
    edits: [["      if (m.expect !== at) continue;\n",""]] },
  { name: "copies-hand-off-unseen", what: "PUBLISH: a publisher goes on after an entry taken from `copies` handed the unit of its queue", file: DUR,
    edits: [["m.quarantined || p.token !== turn) return;\n","m.quarantined) return;\n"]] },
  { name: "copies-quarantine-unseen", what: "Q12: a unit is handed after an entry taken from `copies` quarantined its instance", file: DUR,
    edits: [["if (this.stopped || m.quarantined || p.token !== turn) return;","if (p.token !== turn) return;"]] },
  { name: "chain-recursion", what: "rule H: an error of the host with a long chain of causes is replaced by a stack overflow", file: DUR,
    edits: [["  const next = apart([e]);\n","  const walk = (k: unknown): void => { if (!all.has(k)) { all.add(k); for (const c of heldIn(k)) walk(c); } };\n  if (CHAIN) { for (const k of apart([e])) walk(k); return all; }\n  const next = apart([e]);\n"]] },
  { name: "chain-cut-short", what: "rule H: of an error with a long chain of causes, what the last of them held is lost", file: DUR,
    edits: [["const CHAIN = 100_000;","const CHAIN = 1_000;"]] },
  { name: "several-in-a-ring", what: "rule H: several errors that hold themselves are walked without end", file: DUR,
    edits: [["if (!seen.has(k)) { seen.add(k); for","{ seen.add({}); if (seen.size > 1e4) throw new Error(\"without end\"); for"]] },
  { name: "http-chain-recursion", what: "rule H: the adapter's list of the errors that came with one is a recursion, which a long chain overflows", file: HTTP,
    edits: [["    while (next.length && seen.size < 100_000) {\n      const e = next.pop();\n      if (seen.has(e)) continue;","    const walk = (k: unknown): void => { if (seen.has(k)) return; seen.add(k); out.push(k); const h = (k as { hostError?: unknown }).hostError; if (h !== undefined) walk(h); };\n    if (!(thrown instanceof StepError || thrown instanceof StoreBreach)) { walk(thrown); return out; }\n    while (next.length && seen.size < 100_000) {\n      const e = next.pop();\n      if (seen.has(e)) continue;"]] },
  { name: "disarm-restarted", what: "STEP line 12: a timer started again from a callback of the step that cancels it is disarmed, by its name", file: DUR,
    edits: [["(o.un ? !names.has(name(o.t)) :","(o.un ? true :"]] },
  { name: "pause-timeout-no-step", what: "11.5: a timeout fired hands no unit in its pause", file: DUR,
    edits: [["this.pumpAll(x, undefined, done !== null && taken(answer)));","this.pumpAll(x, undefined, done !== null && taken(answer) && !(inp === null && String(run).includes(\"inner.timeout\"))));"]] },
  { name: "pause-replay-no-step", what: "11.5: a message replayed or discarded as a copy by the step hands no unit in its pause", file: DUR,
    edits: [["this.pumpAll(x, undefined, done !== null && taken(answer)));","this.pumpAll(x, undefined, done !== null && taken(answer) && ![\"replayed\", \"discarded\"].includes(answer.outcome)));"]] },
  { name: "quarantine-reports-the-rest", what: "Q12: a payment goes on reporting after a report from which its instance was quarantined", file: DUR,
    edits: [["    if (this.opts.onBreach) for (const b of P.breaches) {\n      if (this.stopped || m.quarantined) return;","    if (this.opts.onBreach) for (const b of P.breaches) {\n      if (this.stopped) return;"]] },
  { name: "quarantine-arms-the-rest", what: "Q12: a payment goes on arming after a `schedule` from which its instance was quarantined", file: DUR,
    edits: [["      if (this.stopped || m.quarantined) return;\n      if (m.expect !== at) {","      if (this.stopped) return;\n      if (m.expect !== at) {"]] },
  { name: "breach-listing-no-error", what: "OL: a listing of the stop records that throws what is no error hides the store breach being reported", file: DUR,
    edits: [["could not be listed: ${describeThrown(e)}","could not be listed: ${(e as Error).message}"]] },
  { name: "refused-held-until-step", what: "11.5: a refused unit is handed by a step taken within its wait", file: HTTP,
    edits: [["{ const release = h.hold(); wait","{ const release = h.hold(true); wait"]] },
  { name: "entry-errors-swallowed-given", what: "rule H: an entry gives every error an entry within it met, also one the callback dealt with", file: DUR,
    edits: [["        throw all;\n","        outer?.kept.push(e);\n        throw all;\n"]] },
  { name: "entry-breach-dropped", what: "rule H: an entry cut by a store breach after an error of the host gives that error alone", file: DUR,
    edits: [["        const all = this.whole(x, e, frame);","        const lose = e instanceof StoreBreach && frame.own.has(e) && frame.kept.some((k) => k !== e);\n        const all = lose ? this.whole(x, frame.kept.find((k) => k !== e), { ...frame, kept: frame.kept.filter((k) => k !== e) }) : this.whole(x, e, frame);"]] },
  { name: "breach-stops-run", what: "Q12: a store breach on one instance stops the whole run", file: DUR,
    edits: [["    this.ownBreaches.add(sb);\n","    this.ownBreaches.add(sb);\n    this.stopped = true;\n"]] },
];

// ---------------------------------------------------------------------------------------------------------------
// The code under test: the sources, or a copy of src/ with a mutation applied. Each has its own generated modules,
// which import its runtime (one copy of the runtime per module: `instanceof` must see one class).

/** `X`: the conformance harness (a copy with the mutation applied, for a mutation of it; its imports of src/ the sources') */
interface Mod { name: string; src: string; D: typeof DurT; S: typeof StoreT; R: typeof RtT; E: typeof EngT; H: typeof HttpT; X: typeof HarnessT; gens: Map<string, Generated> }
let tmpRoot: string | null = null; // removed in main's finally
const tmp = () => (tmpRoot ??= fs.mkdtempSync(path.join(os.tmpdir(), "viz-durable-runtime-")));

/** the edits of `mu` applied to `text` (each text to replace occurs once) */
function mutated(mu: Mutation, text: string): string {
  for (const [from, to] of mu.edits) {
    const n = text.split(from).length - 1;
    if (n !== 1) throw new Error(`mutation ${mu.name}: the text to replace occurs ${n} times in ${mu.file}`);
    text = text.replace(from, () => to);
  }
  return text;
}

const harnessFile = path.join(ROOT, "test", "conformance", "harness.ts");
/** the conformance harness, or a copy of it with `mu` applied, whose relative imports name the same files */
async function loadHarness(mu?: Mutation): Promise<typeof HarnessT> {
  if (!mu) return await import(pathToFileURL(harnessFile).href) as typeof HarnessT;
  const dir = path.join(tmp(), "harness", mu.name);
  fs.mkdirSync(dir, { recursive: true });
  const base = path.dirname(harnessFile);
  const text = mutated(mu, fs.readFileSync(harnessFile, "utf8"))
    .replace(/from "(\.\.?\/[^"]+)"/g, (_m, rel: string) => `from "${pathToFileURL(path.resolve(base, rel)).href}"`);
  const f = path.join(dir, "harness.ts");
  fs.writeFileSync(f, text);
  return await import(pathToFileURL(f).href) as typeof HarnessT;
}

async function loadMod(mu?: Mutation): Promise<Mod> {
  let src = srcDir;
  if (mu && mu.file !== HARNESS) {
    src = path.join(tmp(), "src", mu.name);
    fs.cpSync(srcDir, src, { recursive: true });
    // (the vendored tz data, two levels above lang/zones.ts)
    fs.cpSync(path.join(srcDir, "..", "tz"), path.join(tmp(), "src", "tz"), { recursive: true });
    const f = path.join(src, mu.file);
    fs.writeFileSync(f, mutated(mu, fs.readFileSync(f, "utf8")));
  }
  const url = (p: string) => pathToFileURL(path.join(src, ...p.split("/"))).href;
  const D = await import(url("runtime/durable/index.ts")) as typeof DurT, R = await import(url("runtime/index.ts")) as typeof RtT;
  watchStepErrors(D, R);
  return {
    name: mu?.name ?? "code", src,
    D, S: await import(url("runtime/store/index.ts")), R,
    E: await import(url("runtime/store/engine/index.ts")), H: await import(url("runtime/http.ts")),
    X: await loadHarness(mu?.file === HARNESS ? mu : undefined),
    gens: new Map(),
  };
}

/** PO11, in every gate: a durable runtime throws a StepError only once each of its breaches is recorded, so each entry
 *  of its `ids` is defined (the undefined entry is the 0.1 runtime's); every entry of every DurableRuntime is watched
 *  (`drive`, which each entry runs through), and a StepError with an entry missing fails the gate it was thrown in */
const stepErrorGaps: string[] = [];
function watchStepErrors(D: typeof DurT, R: typeof RtT): void {
  const proto = D.DurableRuntime.prototype as unknown as { drive: (...a: unknown[]) => unknown };
  const drive = proto.drive;
  proto.drive = function (this: unknown, ...a: unknown[]) {
    try { return drive.apply(this, a); } catch (e) {
      if (e instanceof R.StepError && (e.ids.length !== e.breach.length || e.ids.some((i) => typeof i !== "string")))
        stepErrorGaps.push(`a durable runtime's StepError with a breach whose record's id its ids lack (${JSON.stringify(e.breach)}; ids ${JSON.stringify(e.ids)})`);
      throw e;
    }
  };
}
/** the checks every gate has beyond its own, whatever runs it (`attempt`, or a part of g1 or g1-engine under --jobs):
 *  PO11's watch of the StepErrors, reset before the gate (or the part) and read after it; its finding fails the gate */
const gateWatch = {
  reset(): void { stepErrorGaps.length = 0; },
  /** the first StepError the watch found with an id missing, if any */
  found(): string | undefined { return stepErrorGaps[0]; },
};

let genCount = 0;
async function generatedFor(mod: Mod, pair: Pair, name: string): Promise<Generated> {
  const k = `${name}`;
  const have = mod.gens.get(k);
  if (have) return have;
  const runtime = pathToFileURL(path.join(mod.src, "runtime", "index.ts")).href;
  const code = generateTs(pair.service, pair.component, { runtime, sources: { service: pair.serviceSrc, component: pair.componentSrc } });
  const dir = path.join(tmp(), "gen", mod.name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "package.json"), '{"type":"module"}\n');
  const file = path.join(dir, `m${++genCount}.ts`);
  fs.writeFileSync(file, code);
  const g = ((await import(pathToFileURL(file).href)) as { generated: Generated }).generated;
  mod.gens.set(k, g);
  return g;
}

/** a gate collects its failures. On a mutation it stops at the first few (one is enough to kill it); on the code
 *  (`all`) it goes on to the end, keeping the first few of each pair (a failure's text starts with its pair), so that
 *  one run shows every pair that fails */
class Fails {
  list: string[] = [];
  private per = new Map<string, number>();
  constructor(private all = false) {}
  ok(cond: boolean, what: string) {
    if (cond) return cond;
    if (!this.all) { if (this.list.length < 5) this.list.push(what); return cond; }
    const k = /^\S+/.exec(what)?.[0] ?? "";
    const n = (this.per.get(k) ?? 0) + 1;
    this.per.set(k, n);
    if (n <= 3) this.list.push(what);
    else if (n === 4) this.list.push(`${k}: more failures of it left out`);
    return cond;
  }
  get full() { return !this.all && this.list.length >= 5; }
}

// ---------------------------------------------------------------------------------------------------------------
// The pairs: the examples and the conformance cases.

interface Named { name: string; pair: Pair }
function allPairs(): Named[] {
  const read = (p: string) => fs.readFileSync(p, "utf8");
  const out: Named[] = [];
  const ex = path.join(ROOT, "examples");
  for (const d of fs.readdirSync(ex).sort()) {
    const dir = path.join(ex, d);
    if (!fs.existsSync(path.join(dir, "service.viz"))) continue;
    for (const f of fs.readdirSync(dir).sort()) {
      if (!f.endsWith(".viz") || f === "service.viz" || notRunYet(`examples/${d}/${f}`, read(path.join(dir, "service.viz")), read(path.join(dir, f)))) continue;
      out.push({ name: `examples/${d}/${f}`, pair: load(read(path.join(dir, "service.viz")), read(path.join(dir, f))) });
    }
  }
  const cases = path.join(ROOT, "test", "conformance", "cases");
  for (const d of fs.readdirSync(cases).sort()) {
    out.push({ name: `cases/${d}`, pair: load(read(path.join(cases, d, "service.viz")), read(path.join(cases, d, "component.viz"))) });
  }
  // and one of this file, for F1: a `dedup` port whose handler answers on it
  out.push({ name: "dedup-reply", pair: load(DEDUP_SVC, DEDUP_COMP) });
  return out;
}
let pairsCache: Named[] | null = null;
const pairs = () => (pairsCache ??= allPairs());
const tracesCache = new Map<string, Trace[]>();
const tracesOf = (n: Named) => { let t = tracesCache.get(n.name); if (!t) tracesCache.set(n.name, (t = traces(n.pair).traces)); return t; };

/** the crash point that may come between a commit or an effect and the check after it (3.8): χ3 after a commit, χ5
 *  after an acknowledgement, π2 after a hand-off; no other point, and nothing else on the instance */
const ALLOWED: Record<string, DurT.Point[]> = { commit: ["chi3"], ack: ["chi5"], handoff: ["pi2"], retry: [] };

// ---------------------------------------------------------------------------------------------------------------
// The durable runtime as a transport of the conformance harness, with crashes.

class Crash extends Error { constructor() { super("crash"); } }
/** a run G1 counts as not comparable step by step, rather than failing (a choice where the design is silent): a unit
 *  settled part taken and part lost, settled out of order, or lost while a later run holds it, and a copy answered
 *  from the response index after a crash */
class Inapplicable extends Error {}

/** External predicates that answer from a list, as the harness's `scriptedExternals`, with the memo of the pure ones
 *  saved and restored around an attempt that a crash cut (the retry asks again). */
function scripted(service: Pair["service"], at: () => number) {
  const answers: boolean[] = [];
  const calls: ExtCall[] = [];
  let known = new Map<string, boolean>();
  const pure = new Set(service.pure ?? []);
  const externals: Record<string, (...a: Value[]) => boolean> = {};
  for (const name of service.externals.keys()) {
    externals[name] = (...a: Value[]) => {
      const key = JSON.stringify([name, a]);
      let r: boolean;
      if (pure.has(name) && known.has(key)) r = known.get(key)!;
      else {
        if (!answers.length) throw new Error(`the runtime called '${name}' more often than the trace`);
        r = answers.shift()!;
        if (pure.has(name)) known.set(key, r);
      }
      calls.push({ name, args: [...a], at: at(), result: r });
      return r;
    };
  }
  return { answers, calls, externals, save: () => new Map(known), restore: (k: Map<string, boolean>) => { known = new Map(k); } };
}

interface RunLog {
  /** store breaches (G2's converse: none on the honest store) */
  breaches: string[];
  /** a commit or an effect not followed by a check of its instance */
  order: string[];
  /** F1: a replay whose copies do not have the ids of the replies they repeat */
  f1: string[];
  replays: number;
  /** the replies the replays repeated */
  replayedIds: number;
  /** a retry of a committed input at the end that did not get the step's response, or committed */
  retry: string[];
  crashes: number;
  hooks: number;
  /** Theorem 1' (4.7, G1'): a unit handed again whose copies the commit before the hand-off does not count, or a
   *  count past a budget */
  copies: string[];
  /** the copies handed again, each counted */
  copied: number;
  /** the copies the runtime's commits counted (each `dup` of ρ') and those beyond a budget it recorded as breaches */
  countedCopies: number;
  beyond: number;
  /** G1' replay: the copies of ρ' viz run took as model actions (`dup`, then `env_receive`) */
  replayed: number;
}

/**
 * The transport: the durable runtime on a reference store, crashed at the hook calls numbered in `crashAt` (counted
 * over the whole run, restarts included). The network of the harness is the model's: the messages it holds are the
 * store's outbox entries, in commit order; the publisher's hand-offs are answered once the harness has settled every
 * message of the unit (taken or lost: a unit settled part taken, part lost is outside Q1, and the trace is
 * inapplicable); a settlement the harness makes before the unit's is committed is applied to the snapshot, as the
 * 0.1 runtime would have applied it at once.
 */
function durableNet(mod: Mod, generated: Generated, pair: Pair, entity: string, crashAt: Set<number>, backend: Backend = "memory") {
  // the store of the run: the reference store, or the engine of each run (a run is a process) over one directory
  const be = backendOf(mod, backend);
  let store: StoreT.Store = be.forRun();
  const w = watchSends(generated);
  const ext = scripted(pair.service, w.sends);
  const vt = new VirtualTime();
  vt.now = dateBase(generated.component.clocks);
  const log: RunLog = { breaches: [], order: [], f1: [], replays: 0, replayedIds: 0, retry: [], crashes: 0, hooks: 0, copies: [], copied: 0, countedCopies: 0, beyond: 0, replayed: 0 };
  // G1' replay (Theorem 1'): per step of the trace, the messages the runtime appended; per message, the copies its
  // commits counted (the count commit's trace entry names them)
  let curStep = -1;
  const plan: CopyPlan = { appended: [], copies: new Map() };
  // G1' (Theorem 1', 4.7): the receivers act on copies (the runtime's default). The last two commits on the entity, to
  // check that each unit handed again was counted, against the model's dup budgets, by the commit just before it
  let lastCommits: Txn[] = [];
  let g = 0;
  let dr!: DurT.DurableRuntime;
  let handoffs: DurT.HandOff[] = [];
  const pending: { key: RecordKey; port: string; id: string; how: "taken" | "lost" }[] = [];
  const drained = new Set<RecordKey>();
  let callsOut: ExtCall[] = [];
  // the order of a run's events: after a commit or an effect on x, the next event on x is a check
  let owed = new Map<string, { what: string; kind: string }>();
  let opCommits: Txn[] = [];
  let retried = false;
  let ending = false;
  const observe = (e: DurT.RunEvent) => {
    if (e.t === "stop") return;
    if (e.t === "check") { owed.delete(e.x); return; }
    if (e.t === "effect" && e.kind === "refusal") return;
    const was = owed.get(e.x);
    const what = e.t === "commit" ? `a commit (${e.T.commit.step})` : `an effect (${e.kind})`;
    if (was) log.order.push(`${was.what}, then ${what}, with no check of '${e.x}' between`);
    owed.set(e.x, { what, kind: e.t === "commit" ? "commit" : e.kind });
    if (e.t === "commit" && e.result === "ok") {
      opCommits.push(e.T);
      lastCommits = [...lastCommits.slice(-1), e.T];
      const raw = e.T.commit.trace;
      const tr = (typeof raw === "string" ? JSON.parse(raw) : raw) as { copies?: { port: string; ids: string[] } } | null;
      if (e.T.commit.step === "observation" && tr?.copies) for (const id of tr.copies.ids) { plan.copies.set(id, (plan.copies.get(id) ?? 0) + 1); log.countedCopies++; }
      for (const b of mod.D.payloadOf(e.T.state)?.breaches ?? []) {
        if (b.id !== e.T.commit.c) continue;
        for (const t of b.breach) {
          const n = /handed again on .*: (\d+) of its/.exec(t);
          if (n) log.beyond += Number(n[1]);
          else if (/beyond the port's dup budget/.test(t)) log.beyond++;
        }
      }
    }
    if (e.t === "effect" && e.kind === "retry") retried = true;
  };
  /** G1': a unit handed again (`again`) to a receiver that acts on copies: the commit just before is the count, an
   *  observation commit whose monitors spent, of the dup budgets of the unit's port, one per copy, but for those it
   *  records as a breach beyond the budget; and no budget is spent past its size (so the run with each counted copy
   *  as the model's `dup` right after the step that appended it exists, and a copy beyond it is reported) */
  const counted = (h: DurT.HandOff) => {
    if (!h.again) return;
    const [prev, last] = lastCommits.length === 2 ? lastCommits : [undefined, lastCommits[0]];
    const P = last ? mod.D.payloadOf(last.state) : null, Q = prev ? mod.D.payloadOf(prev.state) : null;
    const spent = (m: DurT.Monitors | undefined) => (m?.dup ?? []).reduce((a, b) => a + b, 0);
    const mine = P?.breaches.find((b) => b.id === last!.commit.c && b.breach.some((t) => t.includes(`handed again on '${h.queue.port}'`)));
    const missed = Number(/: (\d+) of its/.exec(mine?.breach.join(" ") ?? "")?.[1] ?? 0);
    const delta = spent(P?.mon) - (Q ? spent(Q.mon) : 0);
    if (!last || last.commit.step !== "observation" || delta + missed !== h.keys.length)
      log.copies.push(`the unit ${h.keys.join(", ")} handed again on '${h.queue.port}' with no count of its ${h.keys.length} copies by the commit before it (${last?.commit.step ?? "none"}: ${delta} spent, ${missed} beyond)`);
    const fs = dr.inner.sem.faults;
    for (const [j, n] of (P?.mon.dup ?? []).entries()) if (fs[j]?.n !== "any" && n > (fs[j]?.n as number)) log.copies.push(`the dup budget ${j} spent ${n} times, past its ${String(fs[j]?.n)}`);
    log.copied += h.keys.length;
  };
  const hook = (p: DurT.Point) => {
    for (const [x, was] of owed) if (!ALLOWED[was.kind]?.includes(p)) log.order.push(`${was.what}, then the point ${p}, with no check of '${x}' between`);
    if (ending) return;
    log.hooks++;
    if (crashAt.has(log.hooks)) { log.crashes++; throw new Crash(); }
  };
  /** the state record is of a lower run's commit: a takeover before its first commit */
  const lowerRun = () => {
    const D = store.read(entity), st = D.state;
    const head = st ? D.records.get(mod.S.commitKey(st.v, st.c)) : undefined;
    return head?.kind === "commit" && head.gen < dr.g;
  };
  const settledOrHeld = () => {
    const D = store.read(entity);
    return new Map((D.state?.man.live ?? []).map((e) => [e.key, e] as const));
  };
  const answer = () => {
    for (const h of [...handoffs]) {
      if (!handoffs.includes(h)) continue;
      const ps = h.keys.map((k) => pending.find((p) => p.key === k));
      if (ps.some((p) => !p)) continue;
      const hows = new Set(ps.map((p) => p!.how));
      if (hows.size > 1) throw new Inapplicable("a unit settled part taken, part lost (Q1 takes a unit whole)");
      const how = [...hows][0];
      const live = settledOrHeld();
      if (how === "lost" && h.keys.some((k) => live.get(k)?.held !== undefined)) throw new Inapplicable("a unit lost that a later run holds (R4: handed again, beyond the trace)");
      if (how === "lost" && lowerRun()) throw new Inapplicable("a unit lost before the first commit after a takeover (the earlier run may have handed it: handed again, beyond the trace)");
      handoffs.splice(handoffs.indexOf(h), 1);
      h.done(how);
    }
  };
  const prune = () => {
    const live = settledOrHeld();
    const open = (k: RecordKey) => { const e = live.get(k); return e?.kind === "outbox" && e.status === "unsettled"; };
    for (let i = pending.length - 1; i >= 0; i--) if (!open(pending[i].key)) pending.splice(i, 1);
    handoffs = handoffs.filter((h) => h.keys.every(open));
  };
  const boot = () => {
    for (;;) {
      g++;
      handoffs = [];
      owed = new Map();
      if (g > 1) store = be.forRun();
      dr = new mod.D.DurableRuntime(w.generated, {
        store, generation: g, externals: ext.externals, ...MODEL_OPTIONS, ...vt.options, counters: vt.counters(generated),
        transport: (h) => { counted(h); handoffs.push(h); answer(); },
        hook, observe,
        onStoreBreach: (x, b) => { log.breaches.push(`${x}: ${b.failed.join("; ")}`); },
      });
      try { dr.start(); return; } catch (e) { if (!(e instanceof Crash)) throw e; }
    }
  };
  /** the step of an entry, retried after each crash: `f(attempt)` runs it; `after(crashed)` gives the answer a
   *  crashed attempt already has (an acknowledgement, or a committed step), if any */
  const step = (externals: boolean[], f: (attempt: number) => Delivery, after: () => Delivery | undefined): Delivery => {
    const known = ext.save();
    let calls: ExtCall[] = [];
    for (let attempt = 0; ; attempt++) {
      ext.restore(known);
      ext.answers.splice(0, ext.answers.length, ...externals);
      const c0 = ext.calls.length;
      opCommits = [];
      retried = false;
      try {
        const d = f(attempt);
        const mine = ext.calls.slice(c0);
        if (!retried) {
          calls = mine;
          if (ext.answers.length) throw new Error("the runtime made fewer external calls than the trace");
        }
        callsOut = calls;
        for (const [x, was] of owed) log.order.push(`${was.what}, with no check of '${x}' after it`);
        owed = new Map();
        return d;
      } catch (e) {
        if (!(e instanceof Crash)) throw e;
        const mine = ext.calls.slice(c0);
        if (mine.length) calls = mine;
        const got = after();
        boot();
        if (got) { callsOut = calls; return got; }
      }
    }
  };
  const firstSent = new Map<string, string[]>();
  // the last commit of each input id (a copy's commit answers for it after it)
  const committedInputs = new Map<string, { port: string; msg: string; values: Value[]; id: string; key?: string; got: Delivery }>();
  boot();
  const net: Transport = {
    async deliver(port, msg, values, id, externals, key) {
      let acked: Delivery | undefined;
      const k = typeof key === "string" ? { key } : {};
      let mine = false;
      const d = step(externals, (attempt) => {
        acked = undefined;
        return dr.receive(entity, port, msg, values, { id, ...k, retry: attempt > 0, ack: (a) => { acked = a; } });
      }, () => { mine ||= opCommits.some((T) => T.commit.input?.ids.includes(id)); return acked; });
      mine ||= opCommits.some((T) => T.commit.input?.ids.includes(id));
      // a copy of a message taken before (the same id), whose own step a crash cut before its commit: the retry is
      // answered from the response index with the first one's response, and the copy is not run. That is the model's
      // run without the copy (its replay or discard is an invisible step, 8.1), not this trace
      if (retried && !mine && committedInputs.has(`${port}|${id}|${key ?? ""}`)) throw new Inapplicable("a copy answered from the response index after a crash (the model's run without the copy)");
      // F1: a replay's copies have the ids of the replies they repeat
      const sentOn = (x: Delivery) => x.sent.filter((s) => s.port === port).map((s) => s.id);
      if (d.outcome === "received" && !firstSent.has(`${port}|${id}`)) firstSent.set(`${port}|${id}`, sentOn(d));
      if (d.outcome === "replayed") {
        log.replays++;
        log.replayedIds += sentOn(d).length;
        const want = firstSent.get(`${port}|${id}`);
        if (want && JSON.stringify(want) !== JSON.stringify(sentOn(d))) log.f1.push(`the replay of '${id}' on '${port}' sent ${JSON.stringify(sentOn(d))}, the replies it repeats were ${JSON.stringify(want)}`);
      }
      if (d.outcome !== "violation" && d.outcome !== "deferred") committedInputs.set(`${port}|${id}|${key ?? ""}`, { port, msg, values, id, ...k, got: d });
      return observed(d);
    },
    async settle(port, id, how) {
      callsOut = [];
      const D = store.read(entity);
      const live = new Map((D.state?.man.live ?? []).map((e) => [e.key, e] as const));
      const uns = [...D.records.entries()].flatMap(([k, r]) => (r.kind === "outbox" && live.get(k)?.kind === "outbox" && (live.get(k) as { status: string }).status === "unsettled" ? [[k, r] as const] : []))
        .sort(([, a], [, b]) => a.v - b.v || a.j - b.j);
      const free = uns.filter(([k]) => !pending.some((p) => p.key === k));
      const cand = free.find(([, r]) => { const o = mod.D.messageOf(r); return o.port === port && o.id === id && o.ref === undefined; });
      if (!cand) return; // settled already: the step took it (a lazy receipt), as the 0.1 runtime's settle changes nothing
      const q = mod.S.canonical(cand[1].queue as unknown as StoreT.Json);
      const head = free.find(([, r]) => mod.S.canonical(r.queue as unknown as StoreT.Json) === q);
      if (head![0] !== cand[0]) throw new Inapplicable("a message settled before an earlier one of its queue (the sequential publisher hands the head first)");
      pending.push({ key: cand[0], port, id, how });
      try { answer(); } catch (e) { if (!(e instanceof Crash)) throw e; boot(); }
      prune();
    },
    async snapshot() {
      const S = store.read(entity).state;
      const P = mod.D.payloadOf(S);
      const view = new mod.R.Runtime(w.generated, { ...MODEL_OPTIONS, externals: ext.externals, clock: () => vt.now, counters: vt.counters(generated) });
      view.importInstance(entity, P?.inst ?? null);
      for (const p of pending) view.settle(entity, p.port, p.id, p.how);
      view.tick(entity);
      return view.snapshot(entity);
    },
    async drain() {
      const D = store.read(entity);
      const fresh = [...D.records.entries()].filter(([k, r]) => r.kind === "outbox" && !drained.has(k)).sort(([, a], [, b]) => a.v - b.v || (a.kind === "outbox" && b.kind === "outbox" ? a.j - b.j : 0));
      for (const [k] of fresh) drained.add(k);
      const out = fresh.map(([, r]) => mod.D.messageOf(r as StoreT.OutboxEntry));
      for (const o of out) (plan.appended[curStep] ??= []).push({ id: o.id, port: o.port, ...(o.key !== undefined ? { key: o.key } : {}) });
      return out;
    },
    async advance(ms) {
      vt.now += ms;
      callsOut = [];
      for (;;) {
        try { return { late: dr.tick(entity).late }; } catch (e) { if (!(e instanceof Crash)) throw e; boot(); }
      }
    },
    async fire(timer, externals, key) {
      const gen = vt.timerGen(entity, timer, key);
      return observed(step(externals, () => dr.fire(entity, timer, gen, key), () => { const T = opCommits.find((x) => x.commit.step === "timer"); return T ? mod.D.responseOf(T.commit) as Delivery : undefined; }));
    },
    async timeout(port, msg, externals, key) {
      const gen = vt.timeoutGen(entity, port, msg, key);
      return observed(step(externals, () => dr.timeout(entity, port, msg, gen, key), () => { const T = opCommits.find((x) => x.commit.step === "timer"); return T ? mod.D.responseOf(T.commit) as Delivery : undefined; }));
    },
    base: () => dateBase(generated.component.clocks),
    async move(line, delta) { callsOut = []; vt.line.set(line, (vt.line.get(line) ?? 0) + delta); },
    async calls() { return callsOut.splice(0); },
    step(k) { curStep = k; },
  };
  /** the end of a run: every input committed, retried, gets the response the step gave, with no commit */
  const finish = () => {
    ending = true;
    for (const c of committedInputs.values()) {
      let got: Delivery | undefined;
      opCommits = [];
      try {
        dr.receive(entity, c.port, c.msg, c.values, { id: c.id, ...(c.key !== undefined ? { key: c.key } : {}), retry: true, ack: (a) => { got = a; } });
      } catch (e) { log.retry.push(`the retry of '${c.id}' throws: ${(e as Error).message}`); continue; }
      // the whole delivery: its outcome, events and the messages it sent, with their ids (F1's included); as JSON text,
      // in the order the runtime keeps (a value may be a decimal, which the store's canonical form refuses)
      const whole = (x: Delivery) => JSON.stringify(x);
      if (!got || whole(got) !== whole(c.got)) log.retry.push(`the retry of '${c.id}' on '${c.port}' got ${JSON.stringify(got)}, the step gave ${JSON.stringify(c.got)}`);
      if (opCommits.length) log.retry.push(`the retry of '${c.id}' committed`);
    }
  };
  return { net, log, finish, plan };
}

/** one run of a trace on the durable runtime: the first difference with viz run (null: none), or `inapplicable` */
async function runTrace(mod: Mod, generated: Generated, pair: Pair, trace: Trace, crashAt: number[], entity: string, backend: Backend = "memory"): Promise<{ diff: string | null; inapplicable?: string; log: RunLog }> {
  const d = durableNet(mod, generated, pair, entity, new Set(crashAt), backend);
  let diff: string | null;
  try {
    diff = await compare(pair, trace, d.net);
    if (!diff) d.finish();
  } catch (e) {
    if (e instanceof Inapplicable) return { diff: null, inapplicable: e.message, log: d.log };
    diff = `throws: ${(e as Error).stack?.split("\n").slice(0, 3).join(" | ")}`;
  }
  // G1' (Theorem 1', 4.7): the extended run ρ', the trace with each copy the runtime counted as the model's `dup`
  // right after the step that appended its message and its delivery to the peer as `env_receive`, run in viz run. A
  // copy viz run refuses for want of budget must coincide with a budget breach the runtime reported, and a budget
  // breach with a refusal: the runtime's count is the model's
  if (!diff && (d.log.countedCopies || d.log.beyond)) {
    const x = mod.X.extendedRun(pair, trace, d.plan);
    d.log.replayed = x.replayed;
    const v = g1xVerdict(x, d.log.beyond, d.plan);
    if (v.error) d.log.copies.push(v.error);
    if (v.outside) return { diff: null, inapplicable: v.outside, log: d.log };
  }
  return { diff, log: d.log };
}

/**
 * G1' on the extended run `x` of a run whose runtime reported `beyond` copies past a budget: a failure (`error`), or
 * the run outside EA6 (`outside`), or neither. viz run must take every copy when the runtime reported no budget
 * breach, and refuse one for want of budget when it reported one. A run breaks EA6 only when its network duplicated a
 * message of the component on a port that shares a `dup` budget with a port where the runtime handed a counted copy
 * (the copies spend that budget together); only such a run is excused, from a
 * refusal of any kind (a budget, another step refused, a copy a timeout discarded): any other is a failure, with what
 * viz run said.
 */
function g1xVerdict(x: Extended, beyond: number, plan: CopyPlan): { error?: string; outside?: string } {
  const handed = new Set((plan.appended.flat()).filter((m) => (plan.copies.get(m.id) ?? 0) > 0).map((m) => m.port));
  const shares = (p: string) => x.networkDups.budgets.some((b) => b.includes(p) && b.some((q) => handed.has(q)));
  const breaks = x.networkDups.component.filter(shares);
  const outside = breaks.length ? `outside assumption EA6: the network duplicated a message of the component on '${breaks[0]}', whose dup budget the runtime's copies spend` : undefined;
  if (x.verdict === "accepted") return beyond > 0 ? { error: `the runtime reported ${beyond} copies beyond a dup budget, and viz run takes every copy of ρ' (${x.injected} injected)` } : {};
  if (x.verdict === "budget" && beyond > 0) return {};
  if (outside) return { outside };
  if (x.verdict === "budget") return { error: `viz run refuses a copy of ρ' for want of budget (${x.message}), and the runtime reported no budget breach` };
  return { error: `ρ' is not a run of the model (${x.verdict}: ${x.message})` };
}

// ---------------------------------------------------------------------------------------------------------------
// gate g1 (with G2's converse), and its parts for order and f1

interface G1Tally { runs: number; traces: number; single: number; paired: number; inapplicable: number; inapplicableCrash: number; replays: number; reasons: Map<string, number>; reasonAt: Map<string, number> }
interface G1Opts { crashes: boolean; pairedK: number; pairedEvery: number; traceEvery?: number; traceCap?: number; pairedTraces?: number; backend?: Backend }
/** a part of a pair's traces for a worker of --jobs (the `k`-th of every `of` traces it selects), and what a part
 *  reports back: the trace each check is about (`onTrace`), the runs before each trace (`starts`); `eAt` numbers the
 *  entities of each trace as the whole run would */
interface G1Part { k: number; of: number; eAt?: Map<number, number>; onTrace?: (ti: number) => void; starts?: [number, number][]; tally?: G1Tally }
/** the traces g1 runs of a pair: every `traceStep`-th */
const traceStep = (n: Named, o: G1Opts) => Math.max(o.traceEvery ?? 1, o.traceCap ? Math.ceil(tracesOf(n).length / o.traceCap) : 1);
const progressLine = (name: string, traces: number, runs: number, secs: number) => `${name}: ${traces} traces, ${runs} runs (~${secs.toFixed(1)} s)`;

async function g1Pairs(mod: Mod, f: Fails, list: Named[], o: G1Opts & { check: (log: RunLog, what: string) => void; progress?: (line: string) => void; part?: G1Part }): Promise<G1Tally> {
  const t: G1Tally = { runs: 0, traces: 0, single: 0, paired: 0, inapplicable: 0, inapplicableCrash: 0, replays: 0, reasons: new Map(), reasonAt: new Map() };
  if (o.part) o.part.tally = t;
  let cur = -1;
  const why = (r: string) => { t.reasons.set(r, (t.reasons.get(r) ?? 0) + 1); if (!t.reasonAt.has(r)) t.reasonAt.set(r, cur); };
  let e = 0;
  for (const n of list) {
    const gen = await generatedFor(mod, n.pair, n.name);
    const t0 = performance.now(), r0 = t.runs;
    // the paired crashes on every trace, or on an even sample of `pairedTraces` of them
    const pairedStep = o.pairedTraces ? Math.max(1, Math.ceil(tracesOf(n).length / o.pairedTraces)) : 1;
    const step = traceStep(n, o);
    let sel = 0;
    for (const [ti, tr] of tracesOf(n).entries()) {
      if (ti % step) continue;
      if (o.part && sel++ % o.part.of !== o.part.k) continue;
      if (f.full) return t;
      if (o.part) { cur = ti; e = o.part.eAt?.get(ti) ?? e; o.part.onTrace?.(ti); o.part.starts?.push([ti, t.runs]); }
      t.traces++;
      const what = (c: number[]) => `${n.name} "${tr.target}"${c.length ? ` crashed at ${c.join(", ")}` : ""}`;
      const base = await runTrace(mod, gen, n.pair, tr, [], `t${++e}`, o.backend);
      t.runs++;
      t.replays += base.log.replays;
      // the run's own checks (the order of checks and effects, G2's converse, F1) hold whether or not the run compares
      o.check(base.log, what([]));
      if (base.inapplicable) { t.inapplicable++; why(base.inapplicable); continue; }
      f.ok(base.diff === null, `${what([])}: ${base.diff}`);
      if (base.diff || !o.crashes) continue;
      const N = base.log.hooks;
      for (let i = 1; i <= N && !f.full; i++) {
        const plans = [[i]];
        if (i % o.pairedEvery === 0 && ti % pairedStep === 0) for (let k = 1; k <= o.pairedK; k++) plans.push([i, i + k]);
        for (const c of plans) {
          const r = await runTrace(mod, gen, n.pair, tr, c, `t${++e}`, o.backend);
          t.runs++;
          if (c.length === 1) t.single++; else t.paired++;
          o.check(r.log, what(c));
          if (r.inapplicable) { t.inapplicableCrash++; why(r.inapplicable); continue; }
          f.ok(r.diff === null, `${what(c)}: ${r.diff}`);
        }
      }
    }
    o.progress?.(progressLine(n.name, tracesOf(n).length, t.runs - r0, (performance.now() - t0) / 1000));
  }
  return t;
}

const checkAll = (f: Fails, t: { breaches: number; copied?: number; replayed?: number }) => (log: RunLog, what: string) => {
  t.breaches += log.breaches.length;
  t.copied = (t.copied ?? 0) + log.copied;
  t.replayed = (t.replayed ?? 0) + log.replayed;
  f.ok(!log.copies.length, `${what}: ${log.copies[0]}`);
  f.ok(!log.breaches.length, `${what}: a store breach on the honest store (G2's converse): ${log.breaches[0]}`);
  f.ok(!log.order.length, `${what}: ${log.order[0]}`);
  f.ok(!log.f1.length, `${what}: ${log.f1[0]}`);
  f.ok(!log.retry.length, `${what}: ${log.retry[0]}`);
};

const QUICK_G1 = ["examples/charge-timeout/component.viz", "examples/order-lease/component.viz", "examples/queue-worker/component.viz", "cases/keyed-per", "cases/externals", "cases/always", "dedup-reply"];
let g1Report = "";
/** the bound of the paired crashes: the second crash at each of the next PAIRED_K points after the first (the restart's
 *  two, then the retried entry's) */
const PAIRED_K = 3;
/** the paired crashes run on every trace of a pair with at most PAIRED_TRACES traces, and on an even sample of that
 *  many of the others (an example has up to about 11,000 traces; every one of them gets its single crashes) */
const PAIRED_TRACES = 250;
/** a gate of G1's traces (g1, g1-engine): its pairs, its options, and its report and last checks on the tallies of
 *  every pair (the same whether one process runs the pairs or the workers of --jobs run parts of them) */
interface G1Spec { list: () => Named[]; opts: G1Opts; progress: boolean; finish: (f: Fails, t: G1Tally, tally: { breaches: number; copied: number; replayed: number }, list: Named[]) => void }
const G1_SPEC: G1Spec = {
  list: () => { const only = argOf("pair"); return only ? pairs().filter((n) => n.name === only) : quick ? pairs().filter((n) => QUICK_G1.includes(n.name)) : pairs(); },
  opts: { crashes: true, pairedK: quick ? 2 : PAIRED_K, pairedEvery: quick ? 5 : 1, traceEvery: quick ? 6 : 1, ...(quick ? { traceCap: 12 } : {}), pairedTraces: quick ? undefined : PAIRED_TRACES },
  progress: !quick,
  finish: (f, t, tally, list) => {
    const only = argOf("pair");
    g1Report = `${list.length} pairs, ${t.traces} traces (${t.inapplicable} not comparable with no crash), ${t.runs} runs: ${t.single} single crashes, ${t.paired} paired; ` +
      `${t.inapplicableCrash} crashed runs not comparable step by step${t.reasons.size ? ` (${[...t.reasons].map(([r, k]) => `${k}: ${r}`).join("; ")})` : ""}; store breaches ${tally.breaches}; ` +
      `copies handed again, each counted first (G1'): ${tally.copied}; copies replayed in viz run as dup and env_receive (ρ'): ${tally.replayed}`;
    f.ok(!!only || tally.copied > 0, "no run hands a unit again: G1' checks no count");
    f.ok(!!only || tally.replayed > 0, "no copy is replayed in viz run: G1' checks no extended run");
  },
};
async function g1Gate(s: G1Spec, mod: Mod, f: Fails): Promise<void> {
  const list = s.list();
  const tally = { breaches: 0, copied: 0, replayed: 0 };
  const t = await g1Pairs(mod, f, list, { ...s.opts, check: checkAll(f, tally), ...(s.progress && mod.name === "code" ? { progress: (l: string) => console.log(`         ${l}`) } : {}) });
  s.finish(f, t, tally, list);
}
const gateG1 = (mod: Mod, f: Fails) => g1Gate(G1_SPEC, mod, f);

/** a queue of one to the component, with a copy and a loss */
const Q1_SVC = `
contract Q1 {
  message A
  message B
  queue 1
  protocol { initial I  I ? A -> I  I ? B -> I }
}
service S {
  provides cli: Q1
  faults { dup 1, loss 1 }
}
`;
const Q1_COMP = `
component C for S {
  on cli?A { }
  on cli?B { }
}
`;

/** an unordered queue to the component on a provides port without dedup: the model gives its messages no id */
const NOID_SVC = `
contract N {
  message A
  queue 2
  order none
  protocol { initial I  I ? A -> I }
}
service S {
  provides cli: N
  faults { dup 2 }
}
`;
const NOID_COMP = `
component C for S {
  on cli?A { }
}
`;

/** G1''s own checks, on crafted inputs (they are the test's, which no mutation of src/ reaches; they run the
 *  harness of `mod`, so a mutation of the harness does): the copies to the component never delivered left out of ρ'
 *  as the model flags them, a replay taken only when it reaches the end of ρ', and the verdict on an extended run */
async function gateG1x(mod: Mod, f: Fails): Promise<void> {
  const { extendedRun, withoutUnseen } = mod.X;
  const pair = load(Q1_SVC, Q1_COMP);
  const none: CopyPlan = { appended: [], copies: new Map() };
  const st = (act: Record<string, unknown>) => ({ act: act as unknown as Trace["steps"][number]["act"], externals: [] });
  // the original lost and its copy delivered: the copy is kept (it does not hold the queue's one place), and the loss
  const kept: Trace = { target: "t", steps: [st({ type: "env_send", port: "cli", msg: "A", values: [] }), st({ type: "dup", port: "cli", queue: "to_component", index: 0 }),
    st({ type: "lose", port: "cli", queue: "to_component", index: 0 }), st({ type: "env_send", port: "cli", msg: "B", values: [] }), st({ type: "deliver", port: "cli" }), st({ type: "deliver", port: "cli" })] };
  const slot = (i: number) => `${i}|`;
  const r1 = withoutUnseen(kept, pair.service.ports, slot);
  const x1 = extendedRun(pair, kept, none);
  f.ok(typeof r1 === "object" && r1.removed === 0 && r1.acts.every((a) => a !== null) && x1.verdict === "accepted",
    `the original lost and its copy delivered: nothing is left out, and viz run takes the trace (${JSON.stringify(r1)}; ${x1.verdict} ${x1.message ?? ""})`);
  // the copy lost after its original was delivered: the copy and its loss are left out
  const left: Trace = { target: "t", steps: [st({ type: "env_send", port: "cli", msg: "A", values: [] }), st({ type: "dup", port: "cli", queue: "to_component", index: 0 }),
    st({ type: "deliver", port: "cli" }), st({ type: "lose", port: "cli", queue: "to_component", index: 0 }), st({ type: "env_send", port: "cli", msg: "B", values: [] }), st({ type: "deliver", port: "cli" })] };
  const r2 = withoutUnseen(left, pair.service.ports, slot);
  const x2 = extendedRun(pair, left, none);
  f.ok(typeof r2 === "object" && r2.removed === 1 && r2.acts[1] === null && r2.acts[3] === null && r2.acts.filter((a) => a === null).length === 2 && x2.verdict === "accepted",
    `a copy lost after its original was delivered: the copy and its loss are left out, and viz run takes the rest (${JSON.stringify(r2)}; ${x2.verdict} ${x2.message ?? ""})`);
  // a message the model gives no id: a copy taken first is not told apart from its original, which stays the original
  // (so a second copy of it may be made); nothing is left out, and viz run takes the trace
  const noid = load(NOID_SVC, NOID_COMP);
  const twice: Trace = { target: "t", steps: [st({ type: "env_send", port: "cli", msg: "A", values: [] }), st({ type: "dup", port: "cli", queue: "to_component", index: 0 }),
    st({ type: "deliver", port: "cli", index: 1 }), st({ type: "dup", port: "cli", queue: "to_component", index: 0 }), st({ type: "deliver", port: "cli", index: 1 })] };
  const r3 = withoutUnseen(twice, noid.service.ports, slot);
  const x3 = extendedRun(noid, twice, none);
  f.ok(typeof r3 === "object" && r3.removed === 0 && r3.acts.every((a) => a !== null) && x3.verdict === "accepted",
    `a copy without an id taken first, then a second copy of the same message: nothing is left out, and viz run takes the trace (${JSON.stringify(r3)}; ${x3.verdict} ${x3.message ?? ""})`);
  // the original lost and its copy delivered, on a port whose dup budget the runtime's copies share (order-lease: one
  // `dup` on cli and up): the runtime saw one message, so the network's dup and loss are left out where the trace
  // without them is a run of the model, and the runtime's one copy of Ask fits the budget; without the reduction, the
  // queue keeps the copy, and the dup is refused
  const ol = pairs().find((n) => n.name === "examples/order-lease/component.viz")!;
  const lostOrig: Trace = { target: "t", steps: [st({ type: "env_send", port: "cli", msg: "Open", values: ["#1"] }), st({ type: "dup", port: "cli", queue: "to_component", index: 0 }),
    st({ type: "lose", port: "cli", queue: "to_component", index: 0 }), st({ type: "deliver", port: "cli" })] };
  const olPlan: CopyPlan = { appended: [undefined, undefined, undefined, [{ id: "m1", port: "up", key: "#2" }]] as CopyPlan["appended"], copies: new Map([["m1", 1]]) };
  const r4 = withoutUnseen(lostOrig, ol.pair.service.ports, slot, true);
  const x4 = extendedRun(ol.pair, lostOrig, olPlan);
  f.ok(typeof r4 === "object" && r4.removed === 1 && r4.acts[1] === null && r4.acts[2] === null && x4.verdict === "accepted" && x4.injected === 1,
    `the original lost and its copy delivered, the runtime's copy on a port of the same dup budget: the dup and the loss left out, and viz run takes the runtime's copy (${JSON.stringify(r4)}; ${x4.verdict} ${x4.message ?? ""})`);
  // a copy whose delivery changes nothing is left out with the dup or resend that made it (the lemma of 4.7), and the
  // runtime spends no dup for it: a copy the component rejects (payment: one dup on cli and acq, the runtime's copy
  // of Request on acq), and a copy whose step is refused for a violation (keyed-max: the runtime's copy on be)
  const pay = pairs().find((n) => n.name === "examples/payment/component.viz")!;
  const rejCopy: Trace = { target: "t", steps: [st({ type: "env_send", port: "cli", msg: "Authorize", values: [3] }), st({ type: "deliver", port: "cli" }),
    st({ type: "resend", port: "cli" }), st({ type: "deliver", port: "cli" })] };
  const x5 = extendedRun(pay.pair, rejCopy, { appended: [undefined, [{ id: "m1", port: "acq" }]] as CopyPlan["appended"], copies: new Map([["m1", 1]]) });
  f.ok(x5.verdict === "accepted" && x5.injected === 1,
    `a copy the component rejects, with the runtime's copy on a port of the same dup budget: left out with its resend, and viz run takes the runtime's copy (${x5.verdict} ${x5.message ?? ""})`);
  const km = pairs().find((n) => n.name === "cases/keyed-max")!;
  const op = (key: string) => st({ type: "env_send", port: "cli", key, msg: "Open", values: [0] });
  const dl = (key: string) => st({ type: "deliver", port: "cli", key });
  const violCopy: Trace = { target: "t", steps: [op("#1"), op("#2"), op("#3"), dl("#1"), dl("#2"), st({ type: "dup", port: "cli", key: "#3", queue: "to_component", index: 0 }), dl("#3"), dl("#3")] };
  const x6 = extendedRun(km.pair, violCopy, { appended: [undefined, undefined, undefined, [{ id: "m1", port: "be", key: "#1" }], [{ id: "m2", port: "be", key: "#2" }]] as CopyPlan["appended"], copies: new Map([["m1", 1]]) });
  f.ok(x6.verdict === "accepted" && x6.injected === 1,
    `a copy whose step is refused for a violation, with the runtime's copy on a port of the same dup budget: left out with its dup, and viz run takes the runtime's copy (${x6.verdict} ${x6.message ?? ""})`);
  // a replay of ρ' is taken only when it reaches the end of ρ': a trace that ends in a violation (a second refusal on
  // keyed-max, `at_most 1 cli~Refused`) takes it at its last step, and a copy appended in that step is never replayed,
  // where it would be refused for want of budget (the runtime's second copy, of a budget of one): not accepted, and
  // G1' fails with no budget breach reported; the trace's own final violation with nothing after it is accepted
  const twoRefused: Trace = { target: "t", steps: [op("#1"), op("#2"), op("#3"), dl("#1"), dl("#2"), dl("#3"), op("#3"), dl("#3")] };
  const m1 = { id: "m1", port: "be", key: "#1" };
  const late: CopyPlan["appended"] = []; // as the runtime's plan: no entry for a step that appended nothing
  late[3] = [m1]; late[7] = [{ id: "m3", port: "be", key: "#3" }];
  const lateCopy: CopyPlan = { appended: late, copies: new Map([["m1", 1], ["m3", 1]]) };
  const x7 = extendedRun(km.pair, twoRefused, lateCopy);
  const v7 = g1xVerdict(x7, 0, lateCopy);
  f.ok(x7.verdict === "refused" && /actions of ρ' follow it/.test(x7.message) && !!v7.error,
    `a copy appended in the trace's last step, refused for a violation: viz run stops ρ' before the copy, which G1' does not take for a replay (${x7.verdict} ${x7.message ?? ""}; ${JSON.stringify(v7)})`);
  const x8 = extendedRun(km.pair, twoRefused, { appended: [undefined, undefined, undefined, [m1]] as CopyPlan["appended"], copies: new Map([["m1", 1]]) });
  f.ok(x8.verdict === "accepted" && x8.injected === 1,
    `the trace's own final violation, the runtime's copy before it: viz run takes ρ' to its end (${x8.verdict} ${x8.message ?? ""})`);
  // an external result missing stops the replay before its end: not accepted (externals: the component's predicates)
  const ext = pairs().find((n) => n.name === "cases/externals")!;
  const req = st({ type: "env_send", port: "cli", msg: "Req", values: ["#1", "#1"] });
  const x9 = extendedRun(ext.pair, { target: "t", steps: [req, st({ type: "deliver", port: "cli" })] }, none);
  const x10 = extendedRun(ext.pair, { target: "t", steps: [req, { ...st({ type: "deliver", port: "cli" }), externals: [true, true] }] }, none);
  f.ok(x9.verdict === "refused" && /external result needed/.test(x9.message) && x10.verdict === "accepted",
    `a delivery whose external results are missing: viz run stops ρ' before its end, not a replay; with them, accepted (${x9.verdict} ${x9.message ?? ""}; ${x10.verdict} ${x10.message ?? ""})`);
  // the verdict: EA6 excuses a run only for a network copy on a port that shares a dup budget with a port where the
  // runtime handed a counted copy, and a
  // refusal of another kind is a failure, with viz run's message
  const plan: CopyPlan = { appended: [[{ id: "m1", port: "a" }]], copies: new Map([["m1", 1]]) };
  const ex = (verdict: Extended["verdict"], component: string[], message = "step 3: … is not enabled") =>
    ({ verdict, replayed: 0, injected: 1, message, networkDups: { component, unseen: 0, budgets: [["a", "c"], ["b"]] } }) as Extended;
  const cases: [string, Extended, number, "error" | "outside" | "ok"][] = [
    ["a budget refusal, no breach, a network copy on a port of another budget", ex("budget", ["b"]), 0, "error"],
    ["a budget refusal, no breach, a network copy on the port handed", ex("budget", ["a"]), 0, "outside"],
    ["a budget refusal, no breach, a network copy on another port of the budget handed on", ex("budget", ["c"]), 0, "outside"],
    ["a budget refusal with a breach", ex("budget", []), 1, "ok"],
    ["every copy taken, a breach reported", ex("accepted", []), 1, "error"],
    ["a copy a timeout discarded, no network copy", ex("dropped", [], "a copy on 'a' discarded by the trace's timeout"), 0, "error"],
    ["another step refused, no network copy", ex("refused", [], "step 5: deliver … is not enabled"), 0, "error"],
    ["another step refused, a network copy on the port handed", ex("refused", ["a"]), 0, "outside"],
  ];
  for (const [what, x, beyond, want] of cases) {
    const v = g1xVerdict(x, beyond, plan);
    const got = v.error ? "error" : v.outside ? "outside" : "ok";
    f.ok(got === want && (got !== "error" || x.verdict === "accepted" || x.verdict === "budget" || v.error!.includes(x.message!)), `G1' verdict, ${what}: ${want}, not ${got} (${JSON.stringify(v)})`);
  }
}

/** Refused steps, answers of the transport that come late, twice or inside another entry, and a store that misbehaves
 *  while the runtime runs on it (a version back, a conflict, a fence, a commit lost): nothing is acknowledged or handed
 *  on a snapshot the check does not pass */
async function gateRefused(mod: Mod, f: Fails): Promise<void> {
  const tryIt = <T>(fn: () => T): { v?: T; e?: Error } => { try { return { v: fn() }; } catch (e) { return { e: e as Error }; } };
  type Op = (...a: unknown[]) => unknown;
  // a violation: not recorded, so a retry of it runs again, and does not hide a later message
  {
    const F = `contract F { message Go message Bad protocol { initial I  I ? Go -> I  I ? Bad -> I } }
contract L { message Put queue 4 message Never protocol { initial I  I ? Put -> I  I ? Never -> I } }
service S { provides cli: F  requires log: L  property p: never log!Never }`;
    const g = await generatedFor(mod, load(F, "component C for S { on cli?Go { send log!Put }  on cli?Bad { send log!Never } }"), "refused-violation");
    const st = new mod.S.MemoryStore();
    const handed: DurT.HandOff[] = [], seen: string[] = [];
    const dr = new mod.D.DurableRuntime(g, { store: st, generation: 1, clock: () => 1000, transport: (h) => { handed.push(h); }, onBreach: () => {}, onViolation: () => { seen.push("violation"); } });
    dr.start();
    const idsOf = () => (dr.payload("x")?.index.cli ?? []).flatMap((e) => e.ids).join();
    dr.receive("x", "cli", "Go", [], { id: "g1", ack: () => {} });
    const acks: string[] = [];
    const bad = () => tryIt(() => dr.receive("x", "cli", "Bad", [], { id: "b1", retry: true, ack: (d) => { acks.push(d.outcome); } }));
    const a = bad(), b = bad();
    f.ok(seen.length === 2 && [a, b].every((r) => r.e !== undefined || r.v?.outcome === "violation") && !acks.includes("received") && idsOf() === "g1" && handed.length === 1,
      `a message refused for a violation is not recorded: its retry runs again (${seen.length} runs, 2 expected; recorded ${idsOf()}; answered ${acks.join()}; ${handed.length} handed)`);
    const v0 = st.read("x").state?.v;
    let ans: DurT.UnitAnswer | undefined;
    const u = tryIt(() => dr.receiveUnit("x", "cli", [{ msg: "Go", values: [], id: "u1" }, { msg: "Bad", values: [], id: "u2" }], { ack: (x) => { ans = x; } }));
    f.ok(u.v?.outcome !== "taken" && ans?.outcome !== "taken" && idsOf() === "g1" && st.read("x").state?.v === v0 && handed.length === 1,
      `a unit with a member refused for a violation is refused whole, and nothing of it committed (${u.v?.outcome ?? String(u.e)}, answered ${ans?.outcome}; recorded ${idsOf()}; version ${v0} then ${st.read("x").state?.v})`);
  }
  // a deferral at a full port: not recorded; once a conversation ended, the retry is taken
  {
    const g = await generatedFor(mod, load(BUSY_SVC, BUSY_COMP), "refused-deferral");
    const handed: DurT.HandOff[] = [];
    const dr = new mod.D.DurableRuntime(g, { store: new mod.S.MemoryStore(), generation: 1, clock: () => 1000, transport: (h) => { handed.push(h); }, onBreach: () => {} });
    dr.start();
    const put = (msg: string, id: string, key: string) => dr.receive("x", "p", msg, [], { id, key, retry: true, ack: () => {} }).outcome;
    const idsOf = () => (dr.payload("x")?.index.p ?? []).flatMap((e) => e.ids).join();
    // conversations fill the port until one is deferred (one ended waits for its last message's settlement)
    for (const k of ["a", "b"]) { put("Open", `${k}1`, `#${k}`); put("More", `${k}2`, `#${k}`); }
    const outs = [put("Open", "c1", "#c"), put("Open", "c1", "#c")];
    const ids = idsOf();
    for (const h of [...handed]) h.done("taken");
    const later = put("Open", "c1", "#c");
    f.ok(outs.join() === "deferred,deferred" && !ids.split(",").includes("c1") && later === "received" && idsOf().split(",").includes("c1"),
      `a deferred message is not recorded: its retry is taken once the port has room (${outs.join()}; recorded ${ids}; then ${later}, ${idsOf()})`);
  }
  // a stale firing of a timer changes nothing, and commits nothing
  {
    const g = await generatedFor(mod, load("contract F { message Go protocol { initial I  I ? Go -> I } }\nservice S { provides cli: F time { timer lag 50ms } }", "component C for S { timer t\n on cli?Go { start t after 100ms }\n on t { } }"), "refused-timer");
    const st = new mod.S.MemoryStore(), timers: RtT.Scheduled[] = [];
    let now = 1000;
    const dr = new mod.D.DurableRuntime(g, { store: st, generation: 1, clock: () => now, transport: () => {}, onBreach: () => {}, schedule: (t) => { timers.push(t); } });
    dr.start();
    for (const id of ["g1", "g2"]) { dr.receive("x", "cli", "Go", [], { id, ack: () => {} }); now += 10; }
    now = 1105;
    const v0 = st.read("x").state?.v;
    const out = dr.fire("x", "t", timers[0].generation).outcome;
    f.ok(timers.length === 2 && timers[0].generation !== timers[1].generation && out === "discarded" && st.read("x").state?.v === v0, `a stale firing of a timer is discarded, and commits nothing (generations ${timers.map((t) => t.generation).join()}; ${out}; version ${v0} then ${st.read("x").state?.v})`);
  }
  // an id used in another conversation is another message there: it runs, and is answered with its own response
  {
    const g = await generatedFor(mod, load(KEYED_COPY_SVC, KEYED_COPY_COMP), "keyed-copies");
    const dr = new mod.D.DurableRuntime(g, { store: new mod.S.MemoryStore(), generation: 1, clock: () => 1000, transport: () => {}, onBreach: () => {} });
    dr.start();
    const replays: boolean[] = [];
    const go = (key: string) => tryIt(() => dr.receive("x", "cli", "Go", [], { id: "m1", key, retry: true, ack: (_d, r) => { replays.push(!!r); } }));
    const a = go("#a"), b = go("#b"), c = go("#b");
    f.ok(b.v?.events[0]?.key === "#b" && c.v?.events[0]?.key === "#b" && replays.join() === "false,false,true", `an id of one conversation used in another runs there, and its retry gets its own response (${JSON.stringify([a, b, c].map((r) => r.v?.events[0]?.key ?? String(r.e)))}; replayed ${replays.join()})`);
  }
  // PUBLISH line 5: an answer of an earlier hand-off, or a second one, settles nothing now in flight
  {
    const s = await scenario(mod);
    s.dr.receive("x", "cli", "Go", [1], { id: "x1", ack: () => {} });
    const log = () => s.handed.filter((h) => h.queue.port === "log");
    log()[0].done("unknown");
    s.dr.wake("x");
    const n0 = unsettled(s.store, "x").length, h0 = log().length;
    log()[0].done("taken");
    log()[0].done("lost");
    const n1 = unsettled(s.store, "x").length;
    log()[1]?.done("taken");
    log()[1]?.done("taken");
    f.ok(h0 === 2 && n1 === n0 && unsettled(s.store, "x").length === n0 - log()[1].keys.length && !s.breaches.length,
      `a late answer of an earlier hand-off settles nothing, the last one's does, once (${h0} hand-offs; unsettled ${n0}, ${n1}, ${unsettled(s.store, "x").length})`);
  }
  // an entry on x inside another entry's window on x (its acknowledgement here) is refused, and commits nothing
  {
    const s = await scenario(mod);
    let nested: { e?: Error } = {};
    s.dr.receive("x", "cli", "Go", [1], { id: "x1", ack: () => { nested = tryIt(() => s.dr.receive("x", "cli", "Go", [2], { id: "x2", ack: () => {} })); } });
    f.ok(nested.e !== undefined && s.store.read("x").state?.v === 1 && !s.breaches.length, `an entry nested in an acknowledgement on the same instance is refused (${String(nested.e)}; version ${s.store.read("x").state?.v})`);
  }
  // a store that misbehaves: `bad` acts on a runtime with x at version 2 (its units in flight), then an entry
  type Sc = Awaited<ReturnType<typeof scenario>>;
  const at2 = async () => {
    const s = await scenario(mod);
    s.dr.receive("x", "cli", "Go", [1], { id: "x1", ack: () => {} });
    const old = s.store.read("x");
    s.dr.receive("x", "cli", "Go", [2], { id: "x2", ack: () => {} });
    return { s, old };
  };
  const st = (s: Sc) => s.store as unknown as Record<string, Op>;
  const effects = (s: Sc, from: number) => s.events.slice(from).filter((e) => e.t === "effect" || e.t === "commit").length; // (a commit tried counts, whatever the store answers)
  for (const [what, entry] of [
    ["a step", (s: Sc) => s.dr.receive("x", "cli", "Go", [3], { id: "x3", ack: () => {} })],
    ["a settlement", (s: Sc) => s.handed.find((h) => h.queue.port === "log")!.done("taken")],
    ["a wake", (s: Sc) => s.dr.wake("x")],
  ] as const) {
    const { s, old } = await at2();
    if (what === "a wake") for (const h of [...s.handed]) h.done("unknown");
    const real = st(s).read.bind(s.store);
    st(s).read = (x) => (x === "x" ? old : real(x));
    const e0 = s.events.length, h0 = s.handed.length;
    const r = tryIt(() => entry(s));
    f.ok(r.e instanceof mod.D.StoreBreach && s.breaches.some((b) => /K0/.test(b)) && s.dr.quarantined("x") && effects(s, e0) === 0 && s.handed.length === h0,
      `${what} on a store that went back to an older version: a store breach (K0), nothing committed, answered or handed (${String(r.e)}; ${effects(s, e0)} effects; ${s.breaches.join()})`);
    // quarantined: the store healed or not, nothing is done on the instance
    st(s).read = real;
    const e1 = s.events.length;
    const q = tryIt(() => s.dr.receive("x", "cli", "Go", [3], { id: "x4", ack: () => {} }));
    f.ok(q.e !== undefined && effects(s, e1) === 0 && s.dr.receive("y", "cli", "Go", [1], { id: "y1", ack: () => {} }).outcome === "received", `after ${what}'s breach the instance is quarantined, another goes on (${String(q.e)}; ${effects(s, e1)} effects)`);
  }
  for (const answer of ["conflict", "fenced", "ok"] as const) {
    // a commit answered conflict or fenced, or answered ok and not made: nothing is acknowledged or handed on it
    const { s } = await at2();
    const real = st(s).commit.bind(s.store);
    st(s).commit = (...a) => { st(s).commit = real; void a; return answer; };
    let acked = 0;
    const h0 = s.handed.length;
    const r = tryIt(() => s.dr.receive("x", "cli", "Go", [3], { id: "x3", ack: () => { acked++; } }));
    f.ok((answer === "fenced" ? r.e instanceof mod.D.RunStopped && s.dr.isStopped : r.e instanceof mod.D.StoreBreach && s.dr.quarantined("x")) && acked === 0 && s.handed.length === h0,
      `a commit answered ${answer}${answer === "ok" ? " and not made" : ""}: ${answer === "fenced" ? "the run stops" : "a store breach"}, and nothing is acknowledged or handed (${String(r.e)}; ${acked} acknowledged; ${s.handed.length - h0} handed)`);
  }
  {
    // the store goes back while the acknowledgement is given: the check after it reads the store again
    const s = await scenario(mod);
    s.dr.receive("x", "cli", "Go", [1], { id: "x1", ack: () => {} });
    const old = s.store.read("x"), h0 = s.handed.length;
    for (const h of [...s.handed]) h.done("taken");
    const real = st(s).read.bind(s.store);
    const h1 = s.handed.length;
    const r = tryIt(() => s.dr.receive("x", "cli", "Go", [2], { id: "x2", ack: () => { st(s).read = (x) => (x === "x" ? old : real(x)); } }));
    const last = s.events.map((e) => e.t).lastIndexOf("effect"), next = s.events.slice(last).find((e) => e.t === "check");
    f.ok(h0 > 0 && r.e instanceof mod.D.StoreBreach && next?.t === "check" && next.result.verdict === "breach" && s.handed.length === h1,
      `a store that goes back during an acknowledgement is found by the check after it (${next?.t === "check" ? next.result.verdict : "none"}), before any hand-off (${String(r.e)}; ${s.handed.length - h1} handed)`);
  }
}

async function gateOrder(mod: Mod, f: Fails): Promise<void> {
  const list = pairs().filter((n) => ["examples/charge-timeout/component.viz", "examples/queue-worker/component.viz"].includes(n.name));
  await g1Pairs(mod, f, list, { crashes: false, pairedK: 0, pairedEvery: 1, check: (log, what) => { f.ok(!log.order.length, `${what}: ${log.order[0]}`); } });
  // and the scenario's entries, with publishers and settlements
  const s = await scenario(mod);
  for (const x of ["x", "y"]) s.dr.receive(x, "cli", "Go", [1], { id: `${x}1`, ack: () => {} });
  s.dr.receive("x", "cli", "Go", [2], { id: "x2", ack: () => {} });
  s.dr.receive("x", "cli", "Go", [2], { id: "x2", retry: true, ack: () => {} });
  for (const h of [...s.handed]) h.done("taken");
  s.dr.receiveUnit("y", "cli", [{ msg: "Go", values: [2], id: "y2" }, { msg: "Go", values: [3], id: "y3" }], { ack: () => {} });
  f.ok(!s.order.length, `the scenario: ${s.order[0]}`);
}

/** a `dedup` port whose handler answers on it: a copy replays the reply (order-lease's handler answers on another port) */
const DEDUP_SVC = `
type V = int[0..1]
contract Api {
  message Req(v: V)
  message Ok(v: V)
  queue 2
  protocol {
    initial Idle
    Idle ? Req -> Busy
    Busy ! Ok -> Idle
  }
}
service Echo {
  provides cli: Api dedup
  faults { dup 1 }
}
`;
const DEDUP_COMP = `
component Echoing for Echo {
  var n: V = 0
  on cli?Req(v) { n = v  send cli!Ok(v) }
}
`;
async function gateF1(mod: Mod, f: Fails): Promise<void> {
  const list = pairs().filter((n) => ["dedup-reply", "examples/order-lease/component.viz", "cases/keyed-per"].includes(n.name));
  let replays = 0, replayed = 0;
  await g1Pairs(mod, f, list, { crashes: false, pairedK: 0, pairedEvery: 1, check: (log, what) => { replays += log.replays; replayed += log.replayedIds; f.ok(!log.f1.length, `${what}: ${log.f1[0]}`); } });
  f.ok(replays > 0 && replayed > 0, "no trace replays a dedup copy with its replies: the gate checks nothing");
  await f1Runtime(mod, f);
}

// ---------------------------------------------------------------------------------------------------------------
// The scenario: a small component, on the durable runtime and the reference store

const SVC = `
type N = int[0..3]
contract Api {
  message Go(n: N)
  message One(n: N)
  message Two(n: N)
  queue 2
  protocol {
    initial Idle
    Idle ? Go -> A
    A ! One -> B
    B ! Two -> Idle
  }
}
contract Log {
  message Put(n: N)
  queue 12
  protocol {
    initial Idle
    Idle ? Put -> Idle
  }
}
service Svc {
  provides cli: Api
  requires log: Log
}
`;
const COMP = `
component Impl for Svc {
  var last: N = 0
  on cli?Go(n) { last = n  send cli!One(n)  send cli!Two(n)  send log!Put(n)  send log!Put(n) }
}
`;
let scenarioPair: Pair | null = null;

interface Scenario {
  store: StoreT.MemoryStore; dr: DurT.DurableRuntime; handed: DurT.HandOff[]; events: DurT.RunEvent[]; order: string[];
  breaches: string[]; unknown: DurT.HandOff[]; mod: Mod; gen: Generated;
  run(g: number, o?: Partial<DurT.DurableOptions>): { dr: DurT.DurableRuntime; handed: DurT.HandOff[]; events: DurT.RunEvent[]; breaches: string[] };
}
async function scenario(mod: Mod, store?: StoreT.MemoryStore): Promise<Scenario> {
  scenarioPair ??= load(SVC, COMP);
  const gen = await generatedFor(mod, scenarioPair, "scenario");
  const st = store ?? new mod.S.MemoryStore();
  const order: string[] = [];
  const unknown: DurT.HandOff[] = [];
  const run = (g: number, o: Partial<DurT.DurableOptions> = {}) => {
    const handed: DurT.HandOff[] = [], events: DurT.RunEvent[] = [], breaches: string[] = [];
    const owed = new Map<string, { what: string; kind: string }>();
    const dr = new mod.D.DurableRuntime(gen, {
      store: st, generation: g, clock: () => 1000,
      transport: (h) => { handed.push(h); },
      hook: (p) => { for (const [x, was] of owed) if (!ALLOWED[was.kind]?.includes(p)) order.push(`${was.what}, then the point ${p}, with no check of '${x}' between`); },
      observe: (e) => {
        events.push(e);
        if (e.t === "check") { owed.delete(e.x); return; }
        if (e.t === "stop" || (e.t === "effect" && e.kind === "refusal")) return;
        const what = e.t === "commit" ? `a commit (${e.T.commit.step})` : `an effect (${e.kind})`;
        if (owed.has(e.x)) order.push(`${owed.get(e.x)!.what}, then ${what}, with no check of '${e.x}' between`);
        owed.set(e.x, { what, kind: e.t === "commit" ? "commit" : e.kind });
      },
      onStoreBreach: (x, b) => { breaches.push(`${x}: ${b.failed.join("; ")}`); },
      onUnknown: (_x, h) => { unknown.push(h); },
      ...o,
    });
    return { dr, handed, events, breaches };
  };
  const first = run(1);
  first.dr.start();
  return { store: st, dr: first.dr, handed: first.handed, events: first.events, order, breaches: first.breaches, unknown, mod, gen, run };
}
const live = (store: StoreT.MemoryStore, x: string) => store.read(x).state?.man.live ?? [];
const unsettled = (store: StoreT.MemoryStore, x: string) => live(store, x).filter((e) => e.kind === "outbox" && e.status === "unsettled").map((e) => e.key);
const commitsOf = (events: DurT.RunEvent[]) => events.filter((e): e is Extract<DurT.RunEvent, { t: "commit" }> => e.t === "commit" && e.result === "ok");
/** runs a paused entry's generator up to the point `at`, or through */
const pause = (it: Generator<DurT.Point, unknown, void>, at: DurT.Point) => { for (let r = it.next(); !r.done; r = it.next()) if (r.value === at) return; throw new Error(`the run did not reach ${at}`); };
const finish = (it: Generator<DurT.Point, unknown, void>) => { for (let r = it.next(); !r.done; r = it.next()); };
const sameJson = (mod: Mod, a: unknown, b: unknown) => mod.S.canonical(JSON.parse(JSON.stringify(a ?? null))) === mod.S.canonical(JSON.parse(JSON.stringify(b ?? null)));

async function gateScenario(mod: Mod, f: Fails): Promise<void> {
  const s = await scenario(mod);
  let acked: Delivery | undefined;
  const d = s.dr.receive("x", "cli", "Go", [2], { id: "a1", ack: (a) => { acked = a; } });
  f.ok(d.outcome === "received" && acked?.outcome === "received" && d.sent.length === 4, "a delivery is received, acknowledged, and sends its four messages");
  const P = s.dr.payload("x");
  f.ok(P?.inst?.state !== undefined && (P.index.cli ?? []).length === 1 && P.index.cli[0].ids.join() === "a1", "the payload holds the instance and the response index (3.2)");
  f.ok(unsettled(s.store, "x").length === 4, "the four messages are unsettled outbox entries");
  f.ok(s.handed.length === 2 && s.handed.every((h) => h.messages.length === 2), "each queue's unit is handed (two messages each)");
  const before = s.events.length;
  let again: Delivery | undefined;
  const r = s.dr.receive("x", "cli", "Go", [2], { id: "a1", retry: true, ack: (a) => { again = a; } });
  const same = (a: unknown, b: unknown) => mod.S.canonical(JSON.parse(JSON.stringify(a ?? null))) === mod.S.canonical(JSON.parse(JSON.stringify(b ?? null)));
  f.ok(same(r, d) && same(again, d), "a retry is answered with the step's response");
  f.ok(commitsOf(s.events.slice(before)).length === 0, "a retry commits nothing");
  // the transport cannot tell: the unit stays in flight (Q3), reported unknown, handed again at the next wake
  const log = s.handed.find((h) => h.queue.port === "log")!;
  log.done("unknown");
  f.ok(s.unknown.length === 1 && unsettled(s.store, "x").length === 4, "a unit whose outcome is unknown is reported so and stays unsettled (never lost)");
  s.dr.wake("x");
  const re = s.handed.filter((h) => h.queue.port === "log");
  f.ok(re.length === 2 && re[1].again && re[1].keys.join() === log.keys.join(), "woken, the publisher hands the unit again, marked as possibly handed before");
  // D-FT-1: this attempt was never written, but the earlier one may have reached the receiver
  re[1].done("lost");
  f.ok(unsettled(s.store, "x").length === 4 && s.unknown.length === 2, "a later attempt answered lost does not settle a unit an earlier attempt left unknown (D-FT-1): it stays, reported unknown");
  s.dr.wake("x");
  const re2 = s.handed.filter((h) => h.queue.port === "log");
  f.ok(re2.length === 3 && re2[2].keys.join() === log.keys.join(), "woken, the publisher hands it again");
  re2[2].done("taken");
  f.ok(unsettled(s.store, "x").length === 2, "taken, it is settled");
  f.ok(JSON.stringify(s.dr.snapshot("x").in_flight.log) === "[]", "and is no longer in flight");
  const memOf = (dr: DurT.DurableRuntime, x: string) => (dr as unknown as { mems: Map<string, { unknown: Set<string> }> }).mems.get(x)!;
  f.ok(memOf(s.dr, "x").unknown.size === 0, `the memory of the unknown answers keeps only unsettled entries (${memOf(s.dr, "x").unknown.size} kept)`);
  // a settlement that comes while a retry holds the window waits for it, and runs when the retry is answered
  const cli = s.handed.find((h) => h.queue.port === "cli")!;
  const it = s.dr.steps.receive("x", "cli", "Go", [2], { id: "a1", retry: true, ack: () => {} });
  pause(it, "chi0");
  cli.done("taken");
  f.ok(unsettled(s.store, "x").length === 2, "a settlement that comes while a retry holds the window waits");
  finish(it);
  f.ok(unsettled(s.store, "x").length === 0, "and is committed once the retry, answered from the index, leaves the window");
  f.ok(!s.breaches.length, `no store breach: ${s.breaches[0]}`);
  // two settlements wait for a retry's window; the first one's report throws: the second stays queued, and a wake runs it
  const t2 = await scenario(mod);
  const r2 = t2.run(2, { onUnknown: () => { throw new Error("the host's report failed"); } });
  r2.dr.start();
  r2.dr.receive("x", "cli", "Go", [1], { id: "b1", ack: () => {} });
  const it2 = r2.dr.steps.receive("x", "cli", "Go", [1], { id: "b1", retry: true, ack: () => {} });
  pause(it2, "chi0");
  r2.handed.find((h) => h.queue.port === "cli")!.done("unknown");
  r2.handed.find((h) => h.queue.port === "log")!.done("taken");
  let reportThrew = false;
  try { finish(it2); } catch { reportThrew = true; }
  const logUnsettled = () => live(t2.store, "x").filter((e) => e.kind === "outbox" && e.status === "unsettled" && (t2.store.read("x").records.get(e.key) as StoreT.OutboxEntry).queue.port === "log").length;
  const logBeforeWake = logUnsettled();
  r2.dr.wake("x");
  const logLeft = logUnsettled();
  f.ok(reportThrew && logBeforeWake === 0 && logLeft === 0, `a settlement queued after one whose report throws runs in the same drain (rule H), its error thrown after it (${reportThrew}, ${logBeforeWake} log entries unsettled before the wake, ${logLeft} after)`);
  // rule H: a transport that throws on one queue cuts no other queue of the instance
  const t3 = await scenario(mod);
  const r3 = t3.run(2, { transport: (h) => { r3.handed.push(h); throw new Error("the host's transport is down"); } });
  r3.dr.start();
  let err3: unknown;
  try { r3.dr.receive("y", "cli", "Go", [1], { id: "q1", ack: () => {} }); } catch (e) { err3 = e; }
  const ports3 = new Set(r3.handed.filter((h) => h.entity === "y").map((h) => h.queue.port));
  f.ok(err3 instanceof Error && /transport is down/.test(err3.message) && ports3.has("cli") && ports3.has("log"), `a transport that throws on one queue cuts no other queue: every queue is handed, then the error thrown (${String(err3)}; ${[...ports3].join(",")})`);
}

async function gatePublish(mod: Mod, f: Fails): Promise<void> {
  const s = await scenario(mod);
  const d1 = s.dr.receive("x", "cli", "Go", [1], { id: "p1", ack: () => {} });
  const logs = () => s.handed.filter((h) => h.queue.port === "log");
  const ids1 = d1.sent.filter((o) => o.port === "log").map((o) => o.id);
  f.ok(logs().length === 1 && logs()[0].messages.map((m) => m.id).join() === ids1.join(), `the first unit of a queue is every message of its commit, handed whole (Q1): handed ${JSON.stringify(logs().map((h) => h.messages.map((m) => m.id)))}, sent ${JSON.stringify(ids1)}`);
  const d2 = s.dr.receive("x", "cli", "Go", [2], { id: "p2", ack: () => {} });
  const ids2 = d2.sent.filter((o) => o.port === "log").map((o) => o.id);
  f.ok(logs().length === 1, "the next unit of the queue is not handed while the first is unsettled (Q9)");
  const mark = s.events.length;
  logs()[0].done("taken");
  const after = s.events.slice(mark);
  const settle = after.findIndex((e) => e.t === "commit" && e.result === "ok" && e.T.commit.step === "settlement");
  const hand = after.findIndex((e) => e.t === "effect" && e.kind === "handoff");
  f.ok(settle >= 0 && hand > settle, "the next unit is handed after the settlement of the first is committed");
  f.ok(logs().length === 2 && logs()[1].messages.map((m) => m.id).join() === ids2.join(), `the second unit is the second commit's messages: handed ${JSON.stringify(logs().map((h) => h.messages.map((m) => m.id)))}`);
  f.ok(!s.breaches.length, `no store breach: ${s.breaches[0]}`);
  // a wake nested at π3 (the settlement's end) or at π1 (before a hand-off) hands no unit twice
  const t = await scenario(mod);
  let nestAt: DurT.Point | null = null;
  const r = t.run(2, { hook: (p, x) => { if (p === nestAt && x === "x") { nestAt = null; r.dr.wake("x"); } } });
  r.dr.start();
  for (const n of [1, 2, 3]) r.dr.receive("x", "cli", "Go", [n], { id: `n${n}`, ack: () => {} });
  const rl = () => r.handed.filter((h) => h.queue.port === "log");
  nestAt = "pi3";
  rl()[0].done("taken");
  f.ok(rl().length === 2 && new Set(rl().map((h) => h.keys.join())).size === 2, `a wake nested at π3 hands the next unit once (${rl().length} hand-offs on the queue)`);
  nestAt = "pi1";
  rl()[1].done("taken");
  f.ok(rl().length === 3 && new Set(rl().map((h) => h.keys.join())).size === 3, `a wake nested at π1 hands nothing: the attempt is reserved (${rl().length} hand-offs on the queue)`);
  f.ok(!r.breaches.length, `no store breach: ${r.breaches[0]}`);
}

async function gateUnit(mod: Mod, f: Fails): Promise<void> {
  const s = await scenario(mod);
  let ans: DurT.UnitAnswer | undefined;
  const m0 = s.events.length;
  const a = s.dr.receiveUnit("x", "cli", [{ msg: "Go", values: [1], id: "u1" }, { msg: "Go", values: [2], id: "u2" }], { ack: (x) => { ans = x; } });
  const cs = commitsOf(s.events.slice(m0)).filter((e) => e.T.commit.input);
  f.ok(a.outcome === "taken" && a.deliveries.length === 2 && ans?.outcome === "taken", "a unit is taken, and answered");
  f.ok(cs.length === 1 && JSON.stringify(cs[0].T.commit.input?.ids) === '["u1","u2"]', `a unit is taken in one commit, with every id (${cs.length} commits)`);
  const m1 = s.events.length;
  const r = s.dr.receiveUnit("x", "cli", [{ msg: "Go", values: [1], id: "u1" }, { msg: "Go", values: [2], id: "u2" }], { ack: () => {} });
  f.ok(mod.S.canonical(JSON.parse(JSON.stringify(r))) === mod.S.canonical(JSON.parse(JSON.stringify(a))) && commitsOf(s.events.slice(m1)).length === 0, "the unit handed again is answered from the response index, with no commit");
  const v = s.store.read("x").state?.v;
  // a message outside its type throws: the unit is not answered with success, and nothing of it is committed
  let answered: DurT.UnitAnswer | undefined, failed = false;
  try { s.dr.receiveUnit("x", "cli", [{ msg: "Go", values: [3], id: "u3" }, { msg: "Go", values: [7], id: "u4" }], { ack: (x) => { answered = x; } }); } catch { failed = true; }
  f.ok(failed && answered?.outcome !== "taken", "a unit with a message that throws is not answered with success");
  f.ok(s.store.read("x").state?.v === v, "nothing of a refused unit is committed (whole or not at all)");
  // a finding before any step (PO11 (ii)): committed by an observation commit that changes no state, with an id from
  // what was found; reported, and not run; a second attempt commits nothing more and throws the same id
  const instX = () => JSON.stringify(s.dr.payload("x")?.inst);
  const i2 = instX();
  const partial = () => {
    const m2 = s.events.length;
    let err: unknown;
    try { s.dr.receiveUnit("x", "cli", [{ msg: "Go", values: [1], id: "u2" }, { msg: "Go", values: [1], id: "u5" }], { ack: () => {} }); } catch (e) { err = e; }
    return { err: err as RtT.StepError | undefined, commits: commitsOf(s.events.slice(m2)).length };
  };
  const p1 = partial(), p2 = partial();
  f.ok(p1.err instanceof mod.R.StepError && /partly taken/.test(p1.err.breach.join()) && p1.commits === 1 && instX() === i2, `a unit partly taken before is reported, committed by one observation commit, and not run (${p1.commits} commits)`);
  f.ok(p2.err instanceof mod.R.StepError && p2.err.id === p1.err?.id && /^f-/.test(p1.err?.id ?? "") && p2.commits === 0, `its retry throws it with the same id, and commits nothing (${p1.err?.id}, ${p2.err?.id}; ${p2.commits} commits)`);
  // Q10 for a unit: with a horizon of one commit, a unit on a `dedup` port whose ids left the index is reported, and
  // not run again
  const echo = pairs().find((n) => n.name === "dedup-reply")!;
  const hstore = new mod.S.MemoryStore();
  const hr = new mod.D.DurableRuntime(await generatedFor(mod, echo.pair, echo.name), { store: hstore, generation: 1, clock: () => 1000, horizon: 1, transport: (h) => { h.done("taken"); } });
  hr.start();
  hr.receiveUnit("h", "cli", [{ msg: "Req", values: [1], id: "h1" }, { msg: "Req", values: [0], id: "h2" }], { ack: () => {} });
  hr.receive("h", "cli", "Req", [1], { id: "h3", ack: () => {} });
  const instH = () => JSON.stringify(hr.payload("h")?.inst);
  const vh = instH();
  let q10 = false;
  try { hr.receiveUnit("h", "cli", [{ msg: "Req", values: [1], id: "h1" }, { msg: "Req", values: [0], id: "h2" }], { ack: () => {} }); } catch (e) { q10 = /Q10/.test((e as Error).message); }
  f.ok(q10 && instH() === vh, "a unit whose ids left the response horizon is reported (Q10), and not run");
  // a later run with a larger horizon: the index the store holds dropped the unit's entry, which the payload counts
  const wide = new mod.D.DurableRuntime(await generatedFor(mod, echo.pair, echo.name), { store: hstore, generation: 2, clock: () => 1000, horizon: 4, transport: (h) => { h.done("taken"); } });
  wide.start();
  const instW = () => JSON.stringify(wide.payload("h")?.inst);
  const vw = instW();
  let q10w = 0;
  for (const run of [
    () => wide.receiveUnit("h", "cli", [{ msg: "Req", values: [1], id: "h1" }, { msg: "Req", values: [0], id: "h2" }], { ack: () => {} }),
    () => wide.receive("h", "cli", "Req", [1], { id: "h1", retry: true, ack: () => {} }),
  ]) { try { run(); } catch (e) { if (/Q10/.test((e as Error).message)) q10w++; } }
  f.ok(q10w === 2 && instW() === vw, `after a restart with a larger horizon, a retry whose entry was dropped is still reported (Q10), and not run (${q10w} of 2 reported)`);
  f.ok(!s.breaches.length, `no store breach: ${s.breaches[0]}`);
  // each entry answers in its own shape: a unit of one message is a unit; a retry of a delivery as a unit of one, and
  // of one message of a unit as a delivery
  const m3 = s.events.length;
  const one = s.dr.receiveUnit("y", "cli", [{ msg: "Go", values: [1], id: "w1" }], { ack: () => {} });
  const c3 = commitsOf(s.events.slice(m3)).filter((e) => e.T.commit.input);
  f.ok(one.outcome === "taken" && one.deliveries.length === 1 && c3.length === 1 && c3[0].T.commit.step === "unit", "a unit of one message is committed as a unit, and answered as one");
  const d1 = s.dr.receive("y", "cli", "Go", [2], { id: "w2", ack: () => {} });
  let asU: DurT.UnitAnswer | undefined;
  const u1 = s.dr.receiveUnit("y", "cli", [{ msg: "Go", values: [2], id: "w2" }], { ack: (x) => { asU = x; } });
  f.ok("deliveries" in u1 && u1.outcome === "taken" && sameJson(mod, u1.deliveries, [d1]) && sameJson(mod, asU, u1), "a delivery retried as a unit of one gets a unit answer that holds its delivery");
  const two = s.dr.receiveUnit("y", "cli", [{ msg: "Go", values: [1], id: "w3" }, { msg: "Go", values: [3], id: "w4" }], { ack: () => {} });
  let asD: Delivery | undefined;
  const dm = s.dr.receive("y", "cli", "Go", [3], { id: "w4", retry: true, ack: (x) => { asD = x; } });
  f.ok(!("deliveries" in dm) && sameJson(mod, dm, two.deliveries[1]) && sameJson(mod, asD, dm), "a message of a unit retried alone gets its own delivery");
  // a unit with a member outside the protocol is refused whole, a unit of one message included; a rejection alone (a
  // `receive`) is an ordinary delivery
  const up = await unitPair(mod);
  const v0 = up.store.read("u").state?.v;
  let ansR: DurT.UnitAnswer | undefined;
  const rej = up.dr.receiveUnit("u", "cli", [{ msg: "Open", values: [1], id: "o1" }, { msg: "Open", values: [2], id: "o2" }], { ack: (x) => { ansR = x; } });
  f.ok(rej.outcome === "refused" && ansR?.outcome === "refused" && up.store.read("u").state?.v === v0, `a unit with a rejected member is refused, and nothing of it committed (${rej.outcome}, ${JSON.stringify(rej.deliveries.map((d) => d.outcome))})`);
  let ans1: DurT.UnitAnswer | undefined;
  const rej1 = up.dr.receiveUnit("u", "cli", [{ msg: "Close", values: [1], id: "c0" }], { ack: (x) => { ans1 = x; } });
  f.ok(rej1.outcome === "refused" && ans1?.outcome === "refused" && rej1.deliveries.length === 1 && rej1.deliveries[0].outcome === "rejected" && up.store.read("u").state?.v === v0,
    `a unit of one message that is rejected is refused whole, and nothing of it committed, as a unit of several (${rej1.outcome}, ${JSON.stringify(rej1.deliveries.map((d) => d.outcome))})`);
  // its id was never committed: a `receive` retry of it runs, as a first delivery (a rejection, committed and answered)
  const again1 = up.dr.receive("u", "cli", "Close", [1], { id: "c0", retry: true, ack: () => {} });
  f.ok(again1.outcome === "rejected" && (up.dr.payload("u")?.index.cli ?? []).some((e) => e.ids.includes("c0")), "a `receive` retry of a message refused as a unit of one runs, as a first delivery");
  const lone = up.dr.receive("u", "cli", "Close", [1], { id: "c1", ack: () => {} });
  f.ok(lone.outcome === "rejected" && (up.dr.payload("u")?.index.cli ?? []).some((e) => e.ids.includes("c1")), "a rejected message alone is committed and answered, as before");
  const ok2 = up.dr.receiveUnit("u", "cli", [{ msg: "Open", values: [1], id: "o3" }, { msg: "Close", values: [2], id: "o4" }], { ack: () => {} });
  f.ok(ok2.outcome === "taken", "a unit whose members are taken is taken");
  // a port named `constructor`: the response index holds own properties only
  let ctorOk = false;
  try {
    const a = up.dr.receive("k", "constructor", "Ping", [], { id: "q1", ack: () => {} });
    const b = up.dr.receive("k", "constructor", "Ping", [], { id: "q1", retry: true, ack: () => {} });
    ctorOk = a.outcome === "received" && sameJson(mod, a, b);
  } catch { /* fails below */ }
  f.ok(ctorOk, "a port named `constructor` is indexed and answered from the index");
  f.ok(!up.breaches.length, `no store breach: ${up.breaches[0]}`);
}

/** a component whose protocol rejects a second Open, and that has a port named `constructor` */
const UNIT_SVC = `
type V = int[0..3]
contract Api {
  message Open(v: V)
  message Close(v: V)
  queue 2
  protocol {
    initial Idle
    Idle ? Open -> Busy
    Busy ? Close -> Idle
  }
}
contract Ctor {
  message Ping
  message Pong
  queue 2
  protocol {
    initial Idle
    Idle ? Ping -> A
    A ! Pong -> Idle
  }
}
service Units {
  provides cli: Api
  provides constructor: Ctor
}
`;
const UNIT_COMP = `
component Unit for Units {
  var n: V = 0
  on cli?Open(v) { n = v }
  on cli?Close(v) { n = v }
  on constructor?Ping { send constructor!Pong }
}
`;
async function unitPair(mod: Mod) {
  const gen = await generatedFor(mod, load(UNIT_SVC, UNIT_COMP), "units");
  const store = new mod.S.MemoryStore();
  const breaches: string[] = [];
  const dr = new mod.D.DurableRuntime(gen, { store, generation: 1, clock: () => 1000, transport: () => {}, onStoreBreach: (x, b) => { breaches.push(`${x}: ${b.failed.join("; ")}`); } });
  dr.start();
  return { dr, store, breaches };
}

async function gateRestart(mod: Mod, f: Fails): Promise<void> {
  const s = await scenario(mod);
  for (const x of ["x", "y", "z"]) s.dr.receive(x, "cli", "Go", [1], { id: `${x}1`, ack: () => {} });
  const S0 = s.store.read("z").state!;
  s.dr.receive("z", "cli", "Go", [2], { id: "z2", ack: () => {} });
  s.store.write("z", S0); // a rollback: z's last commit's records are extra (K2)
  // receivers that ignore copies (EA4): no count commit before a unit handed again, so the takeover's first commit on
  // x is still to come when a hand-off is answered below
  const b = s.run(2, { copies: () => false });
  let early = false;
  try { b.dr.wake("x"); } catch { early = true; }
  f.ok(early && !b.dr.quarantined("x") && !b.breaches.length && !b.handed.length, "a wake before the restart is refused, and does nothing");
  b.dr.start();
  const ev = b.events;
  const firstAct = ev.findIndex((e) => e.t === "effect" || e.t === "commit");
  const checked = new Set(ev.slice(0, firstAct < 0 ? ev.length : firstAct).flatMap((e) => (e.t === "check" ? [e.x] : [])));
  f.ok(["x", "y", "z"].every((x) => checked.has(x)), `the restart checks every instance before it acts on any (checked before the first action: ${[...checked].join(", ")})`);
  f.ok(b.dr.quarantined("z") && b.breaches.some((m) => m.startsWith("z:")), "a breach found by the restart quarantines its instance, and is reported");
  f.ok(!b.handed.some((h) => h.entity === "z") && !ev.some((e) => (e.t === "effect" || e.t === "commit") && e.x === "z"), "nothing is done on a quarantined instance");
  f.ok(["x", "y"].every((x) => b.handed.some((h) => h.entity === x && h.again)), "the restart hands the head units again, as possibly handed before");
  f.ok(!b.dr.quarantined("x") && !b.dr.quarantined("y"), "the healthy instances are not quarantined");
  // a report of a store breach that throws at the restart cuts no recovery: the other instances' units are handed,
  // then the error is thrown
  {
    const s2 = await scenario(mod);
    for (const x of ["x", "y", "z"]) s2.dr.receive(x, "cli", "Go", [1], { id: `${x}1`, ack: () => {} });
    const X0 = s2.store.read("x").state!;
    s2.dr.receive("x", "cli", "Go", [2], { id: "x2", ack: () => {} });
    s2.store.write("x", X0);
    const b2 = s2.run(2, { onStoreBreach: () => { throw new Error("the host's breach sink is down"); } });
    let err: unknown;
    try { b2.dr.start(); } catch (e) { err = e; }
    f.ok(err instanceof Error && /sink is down/.test(err.message) && b2.dr.quarantined("x") && ["y", "z"].every((x) => b2.handed.some((h) => h.entity === x && h.again)),
      `a report of a store breach that throws at the restart: the instance is quarantined, the others recovered, then the error thrown (${String(err)}; handed ${b2.handed.map((h) => h.entity).join(",")})`);
  }
  // the timers of the payload are armed before its breaches are reported: a step taken from a report starts the timer
  // again, and what stays armed is its new generation
  {
    const g = await generatedFor(mod, load(`contract F { message Go message Beat protocol { initial I  I ? Go -> I  I ? Beat -> I } }
service S { provides cli: F time { timer lag 50ms } faults { dup 1 on cli } }`, `component C for S { timer t
  on cli?Go { start t after 100ms }
  on cli?Beat { }
  on t { } }`), "restart-timer");
    const st = new mod.S.MemoryStore();
    const armed = new Map<string, number>();
    const timed = (t: RtT.Scheduled) => ("timer" in t ? t.timer : "");
    const rt = (n: number, now: number, onBreach?: DurT.DurableOptions["onBreach"]) => new mod.D.DurableRuntime(g, { store: st, generation: n, clock: () => now, transport: () => {}, onBreach,
      schedule: (t) => { armed.set(timed(t), t.generation); }, unschedule: (t) => { armed.delete(timed(t)); } });
    const r1 = rt(1, 1000);
    r1.start();
    r1.receive("e", "cli", "Go", [], { id: "g1", ack: () => {} });
    for (let k = 0; k < 3; k++) r1.receive("e", "cli", "Beat", [], { id: "b1", ack: () => {} }); // two copies, dup 1: a breach, pending
    r1.stop();
    armed.clear();
    let took = false;
    const r2: DurT.DurableRuntime = rt(2, 1010, () => { if (!took) { took = true; r2.receive("e", "cli", "Go", [], { id: "g2", ack: () => {} }); } });
    r2.start();
    const due = (r2.payload("e")?.inst?.due ?? []).map(([, t]) => t.generation);
    f.ok(took && due.length === 1 && armed.get("t") === due[0], `a timer started again by a step taken from a report of the restart is the one armed (armed generation ${armed.get("t")}, the payload's ${due.join()})`);
  }
  // after the takeover, before this run's first commit on x, a hand-off answered lost shows nothing of the earlier
  // run's: the unit stays, reported unknown, and is handed again
  const lx = b.handed.find((h) => h.entity === "x" && h.queue.port === "log")!;
  const u0 = unsettled(s.store, "x").length, k0 = s.unknown.length;
  lx.done("lost");
  f.ok(unsettled(s.store, "x").length === u0 && s.unknown.length === k0 + 1, "after a takeover, a unit answered lost that the earlier run may have handed is not settled; it is reported unknown");
  b.dr.wake("x");
  const lx2 = b.handed.filter((h) => h.entity === "x" && h.queue.port === "log");
  f.ok(lx2.length === 2, "and handed again");
  lx2[1].done("taken");
  f.ok(unsettled(s.store, "x").length === u0 - lx.keys.length, "taken, it is settled");
  f.ok(!b.breaches.some((m) => !m.startsWith("z:")), `no other store breach: ${b.breaches[0]}`);
  // the report of such a loss comes after the window is released: a host that wakes the publisher from it, with a
  // transport that answers at once, gets the unit settled
  const t3 = await scenario(mod);
  t3.dr.receive("x", "cli", "Go", [1], { id: "s1", ack: () => {} });
  let now3 = false, woke3 = false, threw3: unknown;
  const hs3: DurT.HandOff[] = [];
  const r3 = t3.run(2, {
    transport: (h) => { hs3.push(h); if (now3 && h.queue.port === "log") h.done("taken"); },
    onUnknown: (x) => { if (!woke3) { woke3 = true; now3 = true; r3.dr.wake(x); } },
  });
  r3.dr.start();
  try { hs3.find((h) => h.queue.port === "log")!.done("lost"); } catch (e) { threw3 = e; }
  f.ok(threw3 === undefined && woke3 && unsettled(t3.store, "x").length === 2, `a wake from the report of a loss, answered at once, settles the unit (${String(threw3)}, ${unsettled(t3.store, "x").length} unsettled)`);
  await takeoverUnknownLost(mod, f);
}

/**
 * D-FT-1 across a crash: run 1 hands a unit and its transport answers `unknown` (during the hand-off, or after it), run
 * 1 crashes before the unit is settled (at every crash point of its script, a later commit included, or after it),
 * and run 2 takes over at a higher generation, hands the unit again and its transport answers `lost`: before run 2's
 * first commit on the instance (the takeover) or after it (R4's hold). The `unknown` answer was in run 1's memory
 * only: the unit must not be settled, it is reported `unknown` and handed again, and settles only on `taken`.
 */
async function takeoverUnknownLost(mod: Mod, f: Fails): Promise<void> {
  const logKeys = (st: StoreT.MemoryStore) => unsettled(st, "x").filter((k) => (st.read("x").records.get(k) as StoreT.OutboxEntry).queue.port === "log");
  let runs = 0, crashed = 0;
  for (const sync of [true, false]) for (const later of [false, true]) {
    /** run 1's script: a delivery whose log unit is answered `unknown`, then (`later`) another commit; crash at the
     *  k-th point (0: no crash, the run is abandoned after its script) */
    const run1 = async (k: number) => {
      const t = await scenario(mod);
      let n = 0;
      const hs: DurT.HandOff[] = [];
      const r = t.run(2, {
        transport: (h) => { hs.push(h); if (sync && h.queue.port === "log") h.done("unknown"); },
        hook: () => { if (++n === k) throw new Crash(); },
      });
      try {
        r.dr.start();
        r.dr.receive("x", "cli", "Go", [1], { id: "a1", ack: () => {} });
        if (!sync) for (const h of hs.filter((q) => q.queue.port === "log")) h.done("unknown");
        if (later) r.dr.receive("x", "cli", "Go", [2], { id: "a2", ack: () => {} });
      } catch (e) { if (!(e instanceof Crash)) throw e; }
      return { t, points: n, breaches: r.breaches };
    };
    const total = (await run1(0)).points;
    for (let k = 0; k <= total; k++) for (const committed of [false, true]) {
      const { t, breaches: b1 } = await run1(k);
      const keys = logKeys(t.store);
      if (!keys.length) continue; // the crash came before the delivery's commit: no unit
      runs++;
      if (k) crashed++;
      let reported = 0;
      const r2h: DurT.HandOff[] = [];
      const r = t.run(3, { transport: (h) => { r2h.push(h); }, onUnknown: () => { reported++; } });
      r.dr.start();
      const what = `${sync ? "unknown during the hand-off" : "unknown after it"}${later ? ", a later commit" : ""}, crash at point ${k || "none"}, lost ${committed ? "after run 2's first commit" : "at the takeover"}`;
      if (committed) r.dr.receive("x", "cli", "Go", [3], { id: "b1", ack: () => {} });
      const head = r2h.filter((h) => h.entity === "x" && h.queue.port === "log");
      if (!f.ok(head.length === 1 && head[0].keys.every((q) => keys.includes(q)), `${what}: run 2 hands the head unit of log (${head.length} hand-offs)`)) return;
      const unit = head[0].keys;
      head[0].done("lost");
      if (!f.ok(unit.every((q) => logKeys(t.store).includes(q)) && reported === 1, `${what}: the unit answered lost is not settled, and is reported unknown (${reported} reports)`)) return;
      r.dr.wake("x");
      const again = r2h.filter((h) => h.entity === "x" && h.queue.port === "log");
      if (!f.ok(again.length === 2 && again[1].keys.join() === unit.join() && again[1].again, `${what}: it is handed again, as possibly handed before`)) return;
      again[1].done("taken");
      if (!f.ok(!unit.some((q) => logKeys(t.store).includes(q)), `${what}: taken, it is settled`)) return;
      if (!f.ok(!b1.length && !r.breaches.length, `${what}: no store breach: ${[...b1, ...r.breaches][0]}`)) return;
    }
  }
  f.ok(runs > 0 && crashed > 0, `crash, unknown and lost: ${runs} runs, ${crashed} with a crash`);
}

async function gateFence(mod: Mod, f: Fails): Promise<void> {
  const s = await scenario(mod);
  s.dr.receive("x", "cli", "Go", [1], { id: "e1", ack: () => {} });
  const b = s.run(2);
  b.dr.start();
  f.ok(!b.breaches.length && !b.dr.quarantined("x"), `the restart of a newer run fences first (R5) and finds no breach: ${b.breaches[0]}`);
  let acked = false, stopped = false;
  try { s.dr.receive("x", "cli", "Go", [1], { id: "e1", retry: true, ack: () => { acked = true; } }); } catch (e) { stopped = e instanceof mod.D.RunStopped; }
  f.ok(stopped && !acked && s.dr.isStopped, "the older run's next check is fenced (K6): it stops, as at a crash, and answers nothing (R2)");
  f.ok(s.store.stops().stopped.includes(1), "the stopped run writes its stop record (R6)");
  const later = s.run(1);
  let refused = false;
  try { later.dr.start(); } catch (e) { refused = e instanceof mod.D.RunStopped; }
  f.ok(refused, "a run whose generation is not above the store's is refused at its fence (R5)");
  let ok = true;
  try { b.dr.receive("x", "cli", "Go", [2], { id: "e2", ack: () => {} }); } catch { ok = false; }
  f.ok(ok && !b.breaches.length, "the newer run steps on");
}

async function gateR6(mod: Mod, f: Fails): Promise<void> {
  const s = await scenario(mod);
  const A = s.dr;
  A.receive("y", "cli", "Go", [1], { id: "y1", ack: () => {} });
  let ackX = false, ackY = false;
  const ax = A.steps.receive("x", "cli", "Go", [1], { id: "e1", ack: () => { ackX = true; } });
  pause(ax, "chi4");
  const ay = A.steps.receive("y", "cli", "Go", [2], { id: "y2", ack: () => { ackY = true; } });
  pause(ay, "chi4");
  const e1 = mod.S.commitKey(1, (s.store.read("x").state!).c);
  const B = s.run(2);
  B.dr.start();
  B.dr.receive("x", "cli", "Go", [2], { id: "e3", ack: () => {} });
  const tomb = () => s.store.read("x").state?.man.tomb?.find((t) => t.key === e1);
  f.ok(JSON.stringify(tomb()?.gens) === "[1]", `the first commit of the newer run tombstones the client's input the older run may still answer, with generation 1 (R6): ${JSON.stringify(s.store.read("x").state?.man.tomb)}`);
  const bx = B.dr.steps.receive("x", "cli", "Go", [3], { id: "e4", ack: () => {} });
  pause(bx, "chi0");
  // the older run, resumed: it answers, then its check is fenced, and it stops
  let stopped = false;
  try { for (let r = ax.next(); !r.done; r = ax.next()); } catch (e) { stopped = e instanceof mod.D.RunStopped; }
  f.ok(ackX && stopped && A.isStopped, "the older run, resumed, answers, is fenced at its check and stops");
  f.ok(s.store.stops().stopped.includes(1), "it writes its stop record");
  const ev = s.events;
  const stopAt = ev.findIndex((e) => e.t === "stop");
  f.ok(stopAt >= 0 && !ev.slice(stopAt).some((e) => e.t === "effect"), "every effect of the run precedes its stop record (Fact S)");
  let refused = false;
  try { for (let r = ay.next(); !r.done; r = ay.next()); } catch (e) { refused = e instanceof mod.D.RunStopped; }
  f.ok(!ackY && refused, "an effect after the stop is not sent: the stop flag is tested at the effect");
  // the newer run's commit whose read came before STOP-1 keeps the tombstone
  for (let r = bx.next(); !r.done; r = bx.next());
  f.ok(JSON.stringify(tomb()?.gens) === "[1]", "a commit whose read came before the stop record keeps the tombstone (the lift is on a listing before the read)");
  B.dr.receive("x", "cli", "Go", [0], { id: "e5", ack: () => {} });
  f.ok(tomb() === undefined, "the next commit lists the stop records before its read, and lifts the tombstone");
  f.ok(!B.breaches.length, `no store breach: ${B.breaches[0]}`);
}

async function gateClock(mod: Mod, f: Fails): Promise<void> {
  // Q7 (D-FT-3): without a clock of the host, model time is monotonic within a run and across restarts (from the
  // largest instant the store holds), whatever the wall clock does; a wall clock that goes back is a notice
  const n = pairs().find((p) => p.name === "examples/charge-timeout/component.viz")!;
  const gen = await generatedFor(mod, n.pair, n.name);
  const store = new mod.S.MemoryStore();
  const real = Date.now;
  const notices: string[] = [];
  const now = (x: string) => mod.D.payloadOf(store.read(x).state)?.inst?.state.now as number | undefined;
  try {
    const a = new mod.D.DurableRuntime(gen, { store, generation: 1, transport: () => {} });
    a.start();
    a.receive("e1", "cli", "Charge", [], { id: "c1" });
    const t1 = now("e1");
    // the wall clock steps back by an hour: the next run starts from the store's largest instant
    Date.now = () => real() - 3_600_000;
    const b = new mod.D.DurableRuntime(gen, { store, generation: 2, transport: () => {}, onNotice: (m) => notices.push(m) });
    b.start();
    b.receive("e2", "cli", "Charge", [], { id: "c2" });
    const t2 = now("e2");
    f.ok(typeof t1 === "number" && typeof t2 === "number" && t2 >= t1, `model time does not go back across a restart when the wall clock does (${t1}, then ${t2})`);
    Date.now = () => real() - 7_200_000;
    b.receive("e3", "cli", "Charge", [], { id: "c3" });
    const t3 = now("e3");
    f.ok(typeof t3 === "number" && t3 >= t2!, "nor within a run");
    // each step back is one notice of its own: the one found at the restart, the one within the run
    const atStart = notices.filter((m) => /at the restart/.test(m)), within = notices.filter((m) => /went back/.test(m));
    f.ok(atStart.length === 1 && notices[0] === atStart[0], `a wall clock behind the store's largest instant is a notice at the restart, one (${JSON.stringify(notices)})`);
    f.ok(within.length === 1 && notices.length === 2, `a wall clock that goes back within a run is a notice, one (${JSON.stringify(notices)})`);
    // Q7: a step back is told from the monotonic clock, also one the time passed since the last reading hides (the wall
    // clock reads more than at that reading, and less than it should); each of two is a notice; a clock that is only
    // slewed (by 8% at the most), or that moves in ticks, gives none, nor one that steps forward
    {
      let mono = performance.now(), wall = real(), rate = 1, grain = 1;
      const told: string[] = [], realNow = performance.now;
      const pass = (ms: number) => { mono += ms; wall += ms * rate; };
      Date.now = () => Math.floor(wall / grain) * grain;
      performance.now = () => mono;
      try {
        const d = new mod.D.DurableRuntime(gen, { store: new mod.S.MemoryStore(), generation: 1, transport: () => {}, onNotice: (m) => { told.push(m); } });
        const took = (fn: () => void) => { const n = told.length; fn(); return told.slice(n); };
        const read = (n: number, ms: number) => { for (let k = 0; k < n; k++) { pass(ms); d.now(); } };
        // (the size of the tolerance: 50 ms and an eighth of the time passed, neither much more nor less)
        d.now();
        const sizes = [[30_000, 9_000], [30_000, 3_900], [30_000, 3_700], [100, 70], [100, 55], [800_000, 100_200], [800_000, 99_900]].map(([ms, back]) => took(() => { wall -= back!; read(1, ms!); read(3, 1000); }).length);
        f.ok(sizes.join() === "1,1,0,1,0,1,0", `a step back is a notice beyond 50 ms and an eighth of the time passed, and not within (${sizes.join()}; 1,1,0,1,0,1,0 expected)`);
        // a pause between the two reads of a reading (a collection, a suspended process), whichever clock is read first
        const paused = took(() => { for (const c of ["wall", "mono"]) { read(3, 5); const w = Date.now, p = performance.now; let n = 0; const late = (k: string, fn: () => number) => () => { const v = fn(); if (k === c && !n++) pass(200); return v; }; Date.now = late("wall", w); performance.now = late("mono", p); d.now(); Date.now = w; performance.now = p; read(3, 5); } });
        f.ok(!paused.length, `a pause of 200 ms between the two reads of a reading gives no notice (${JSON.stringify(paused)})`);
        // a host that reads the runtime's clock from the notice gets one notice for the step back, and no time that goes back
        {
          const times: number[] = [], again: string[] = [];
          const r = new mod.D.DurableRuntime(gen, { store: new mod.S.MemoryStore(), generation: 1, transport: () => {}, onNotice: (m) => { again.push(m); if (again.length < 50) { times.push(r.now()); pass(3); } } });
          r.now();
          pass(1000);
          wall -= 60_000;
          times.push(r.now());
          times.push(r.now());
          f.ok(again.length === 1 && times.every((t, k) => k === 0 || t >= times[k - 1]!), `a host that reads the clock from the notice of a step back is told once (${again.length} notices; ${times.join()})`);
          wall += 60_000;
        }
        const small = took(() => { read(1, 30_000); wall -= 10_000; read(1, 30_000); read(5, 1000); });
        const two = took(() => { wall -= 100; read(1, 10); wall -= 100; read(1, 10); read(5, 1000); });
        const slewed = took(() => { rate = 0.92; read(20, 1); read(20, 3_600_000); read(3, 86_400_000); rate = 1; });
        const ticks = took(() => { wall = Math.ceil(wall / 16) * 16; grain = 16; read(200, 3); grain = 1; });
        const ahead = took(() => { wall += 3_600_000; read(5, 1000); });
        f.ok(small.length === 1 && /back by 10000 ms/.test(small[0]!), `a step back of 10 s between two readings 30 s apart is a notice, one, with its size (${JSON.stringify(small)})`);
        const under = took(() => { read(1, 1); wall -= 31; read(1, 1); });
        f.ok(under.length === 1, `a step back of 30 ms, 1 ms after the last reading, is a notice: the clock reads less than it did (${JSON.stringify(under)})`);
        f.ok(two.length === 2, `two steps back, one after another, are a notice each (${JSON.stringify(two)})`);
        f.ok(!slewed.length && !ticks.length && !ahead.length, `a wall clock slewed by 8%, one that moves in ticks of 16 ms, and one that steps forward give no notice (${JSON.stringify([slewed, ticks, ahead])})`);
      } finally { performance.now = realNow; Date.now = () => real() - 7_200_000; }
    }
    // a notice that throws, or whose promise rejects, cuts neither the restart nor a step, and leaves no rejection behind
    const rejections: string[] = [];
    const onRejection = (e: unknown) => { rejections.push(String(e)); };
    process.on("unhandledRejection", onRejection);
    try {
      for (const [k, down] of [() => { throw new Error("the host's notice sink is down"); }, () => Promise.reject(new Error("the host's notice sink is down"))].entries()) {
        let told = 0, cut: unknown;
        const c = new mod.D.DurableRuntime(gen, { store, generation: 3 + k, transport: () => {}, onNotice: () => { told++; return down() as unknown as void; } });
        try {
          c.start();
          Date.now = () => real() - 10_800_000 * (k + 1);
          c.receive(`e${4 + k}`, "cli", "Charge", [], { id: `c${4 + k}` });
        } catch (e) { cut = e; }
        f.ok(cut === undefined && told === 2 && typeof now(`e${4 + k}`) === "number", `a wall clock notice that ${k ? "rejects" : "throws"} cuts neither the restart nor a step (${String(cut)}; ${told} notices, 2 expected)`);
      }
      await new Promise((r) => setTimeout(r, 10));
    } finally { process.off("unhandledRejection", onRejection); }
    f.ok(rejections.length === 0, `a wall clock notice whose promise rejects leaves no rejection behind (${rejections.join("; ")})`);
    // no notice when the wall clock is not behind, nor under a clock of the host, which is its own
    Date.now = real;
    const quiet: string[] = [];
    new mod.D.DurableRuntime(gen, { store, generation: 5, transport: () => {}, clock: () => 1, onNotice: (m) => quiet.push(m) }).start();
    await new Promise((r) => setTimeout(r, 5));
    const ahead = new mod.S.MemoryStore();
    new mod.D.DurableRuntime(gen, { store: ahead, generation: 1, transport: () => {}, onNotice: (m) => quiet.push(m) }).start();
    f.ok(quiet.length === 0, `no wall clock notice under a clock of the host, nor on a new store (${JSON.stringify(quiet)})`);
  } finally {
    Date.now = real;
  }
}

async function gateAck(mod: Mod, f: Fails): Promise<void> {
  // the host's acknowledgement throws after the commit: the commit's timer is armed and its message handed all the
  // same (STEP lines 12 to 14), then the error is thrown
  const n = pairs().find((p) => p.name === "examples/charge-timeout/component.viz")!;
  const gen = await generatedFor(mod, n.pair, n.name);
  const sched: unknown[] = [], handed: DurT.HandOff[] = [];
  const dr = new mod.D.DurableRuntime(gen, { store: new mod.S.MemoryStore(), generation: 1, clock: () => 1000, transport: (h) => { handed.push(h); }, schedule: (t) => { sched.push(t); } });
  dr.start();
  let threw: unknown;
  try { dr.receive("e", "cli", "Charge", [], { id: "c1", ack: () => { throw new Error("the host's answer failed"); } }); } catch (e) { threw = e; }
  f.ok((threw as Error | undefined)?.message === "the host's answer failed", `the acknowledgement's error is thrown (${String(threw)})`);
  f.ok(sched.length > 0, "the timer the commit armed is scheduled although the acknowledgement threw");
  f.ok(handed.length === 1, "and the commit's message is handed");
  const P = dr.payload("e");
  f.ok((P?.index.cli ?? []).some((e) => e.ids.includes("c1")), "the step is committed");
}

/** F1 on the 0.1 runtime: a replay's copy is settled by its own identity; a record's reply ids are its conversation's */
async function f1Runtime(mod: Mod, f: Fails): Promise<void> {
  const echo = pairs().find((n) => n.name === "dedup-reply")!;
  const rt = new mod.R.Runtime(await generatedFor(mod, echo.pair, echo.name), { clock: () => 0 });
  const d1 = rt.receive("e", "cli", "Req", [1], { id: "r1" });
  const d2 = rt.receive("e", "cli", "Req", [1], { id: "r1" });
  const orig = d1.sent[0], copy = d2.sent[0];
  f.ok(d2.outcome === "replayed" && copy?.id === orig?.id && copy?.ref !== undefined && copy.ref !== orig.id, `a replay's copy has its original's id and an identity of its own (${JSON.stringify(copy)})`);
  // what is in flight, by the identity each message is settled by
  const fl = () => JSON.stringify(rt.exportInstance("e")!.inflight.flatMap(([, ids]) => ids));
  rt.settle("e", "cli", orig.id);
  rt.settle("e", "cli", orig.id); // late: the original's transport again
  f.ok(fl() === JSON.stringify([copy?.ref]), `a late settlement of the original changes nothing of its copy (in flight: ${fl()})`);
  if (copy?.ref) rt.settle("e", "cli", copy.ref);
  f.ok(fl() === "[]", `the copy is settled by its own identity (in flight: ${fl()})`);
  // copies made by two runtimes over one instance (a restore) have refs of their own
  const gEcho = await generatedFor(mod, echo.pair, echo.name);
  const A = new mod.R.Runtime(gEcho, { clock: () => 0 });
  A.receive("e", "cli", "Req", [1], { id: "r1" });
  const ca = A.receive("e", "cli", "Req", [1], { id: "r1" }).sent[0];
  const B = new mod.R.Runtime(gEcho, { clock: () => 0 });
  B.importInstance("e", A.exportInstance("e"));
  B.receive("e", "cli", "Req", [0], { id: "r2" });
  const cb = B.receive("e", "cli", "Req", [1], { id: "r1" }).sent[0];
  if (cb?.ref) B.settle("e", "cli", cb.ref);
  const left = JSON.stringify(B.exportInstance("e")!.inflight.flatMap(([, ids]) => ids));
  f.ok(!!ca?.ref && !!cb?.ref && ca.ref !== cb.ref && left.includes(JSON.stringify(ca.ref)), `copies made by two runtimes over one instance are settled apart (${ca?.ref}, ${cb?.ref}; in flight after the second's settlement: ${left})`);
  // the same id in two conversations of a keyed port: two records, each replays its own replies
  const kr = new mod.R.Runtime(await generatedFor(mod, load(KEYED_SVC, KEYED_COMP), "keyed-echo"), { clock: () => 0 });
  const a = kr.receive("e", "cli", "Req", [1], { id: "r1", key: "#a" });
  const b = kr.receive("e", "cli", "Req", [1], { id: "r1", key: "#b" });
  const ra = kr.receive("e", "cli", "Req", [1], { id: "r1", key: "#a" });
  const rb = kr.receive("e", "cli", "Req", [1], { id: "r1", key: "#b" });
  const ids = (d: Delivery) => JSON.stringify(d.sent.map((o) => o.id));
  f.ok(a.outcome === "received" && b.outcome === "received" && ra.outcome === "replayed" && rb.outcome === "replayed", `each conversation has its record (${[a, b, ra, rb].map((d) => d.outcome).join(", ")})`);
  f.ok(ids(ra) === ids(a) && ids(rb) === ids(b), `each replay sends its conversation's reply ids (${ids(a)} ${ids(b)}; replayed ${ids(ra)} ${ids(rb)})`);
}
const KEYED_SVC = `
type K = opaque
type V = int[0..1]
contract Api {
  key k: K
  message Req(v: V)
  message Ok(v: V)
  queue 2
  protocol {
    initial Idle
    Idle ? Req -> Busy
    Busy ! Ok -> Idle
  }
}
service KEcho {
  provides cli: Api max 2 dedup
  faults { dup 1 }
}
`;
const KEYED_COMP = `
component KEchoing for KEcho {
  var n: V = 0
  on cli[c]?Req(v) { n = v  send cli[c]!Ok(v) }
}
`;

// ---------------------------------------------------------------------------------------------------------------
// M4b-1: the receivers' rule R3, OL, the HTTP adapter's durable mode, and the engine of M5 as the store

type Backend = "memory" | "engine";
/** The stores of one test, one per run (a run is a process): the reference store, shared by every run; or one engine
 *  per run over one emulated directory, each recovering what the earlier ones wrote. `now` is the latest run's. */
function backendOf(mod: Mod, b: Backend): { forRun: () => StoreT.Store; now: () => StoreT.Store } {
  if (b === "memory") { const st = new mod.S.MemoryStore(); return { forRun: () => st, now: () => st }; }
  const emu = new Emu();
  let cur: StoreT.Store | null = null;
  return { forRun: () => (cur = new mod.E.Engine(emu, { nonce: mod.S.newNonce() })), now: () => cur! };
}
const openOf = (st: StoreT.Store, x: string) => (st.read(x).state?.man.live ?? []).filter((e) => e.kind === "outbox" && e.status === "unsettled").length;

/** a receiver of the scenario's `log` port */
const SINK_SVC = `
type N = int[0..3]
contract Log {
  message Put(n: N)
  queue 12
  protocol {
    initial Idle
    Idle ? Put -> Idle
  }
}
service Sink {
  provides log: Log
}
`;
const SINK_COMP = `
component Keep for Sink {
  var n: N = 0
  on log?Put(v) { n = v }
}
`;
let sinkPair: Pair | null = null;
const sinkGen = (mod: Mod) => generatedFor(mod, (sinkPair ??= load(SINK_SVC, SINK_COMP)), "sink");
const implGen = (mod: Mod) => generatedFor(mod, (scenarioPair ??= load(SVC, COMP)), "scenario");
// a keyed port (gate peer-auth): a sender that opens a conversation under a fresh key per Go, and its receiver
const KLOG = `
contract KLog {
  key c: K
  message Put(n: N)
  queue 4
  protocol {
    initial Idle
    Idle ? Put -> Idle
  }
}`;
const KSVC = `
type N = int[0..3]
type K = opaque
contract Api {
  message Go(n: N)
  queue 2
  protocol {
    initial Idle
    Idle ? Go -> Idle
  }
}${KLOG}
service KSvc {
  provides cli: Api
  requires log: KLog max 2
}
`;
const KCOMP = `
component KImpl for KSvc {
  var k: K
  on cli?Go(n) { k = new  send log[k]!Put(n) }
}
`;
const KSINK_SVC = `
type N = int[0..3]
type K = opaque${KLOG}
service KSink {
  provides log: KLog max 2
}
`;
const KSINK_COMP = `
component KKeep for KSink {
  var n: N = 0
  on log[c]?Put(v) { n = v }
}
`;
let kImplPair: Pair | null = null, kSinkPair: Pair | null = null;
const kImplGen = (mod: Mod) => generatedFor(mod, (kImplPair ??= load(KSVC, KCOMP)), "kimpl");
const kSinkGen = (mod: Mod) => generatedFor(mod, (kSinkPair ??= load(KSINK_SVC, KSINK_COMP)), "ksink");

/** R3 (durable-op6.md 2.3) and the hand-off's fencing fields (2.2), on the runtime, on the store `b` */
async function gateR3(mod: Mod, f: Fails, b: Backend): Promise<void> {
  const sink = await sinkGen(mod), impl = await implGen(mod);
  // the receiver: its fence, per sending store
  const be = backendOf(mod, b);
  const B = new mod.D.DurableRuntime(sink, { store: be.forRun(), generation: 1, clock: () => 1000 });
  B.start();
  const fenceOf = (dr: DurT.DurableRuntime, x: string) => dr.payload(x)?.fence ?? {};
  B.receive("x", "log", "Put", [1], { id: "m1", from: "SA", generation: 2 });
  f.ok(fenceOf(B, "x").SA === 2, `[${b}] the step that takes a message of a store sets that store's generation in the receiver's fence, in its commit (R3): ${JSON.stringify(fenceOf(B, "x"))}`);
  const v0 = be.now().read("x").state?.v;
  let stale: unknown;
  try { B.receive("x", "log", "Put", [2], { id: "m2", from: "SA", generation: 1 }); } catch (e) { stale = e; }
  f.ok(stale instanceof mod.D.StaleGeneration && be.now().read("x").state?.v === v0, `[${b}] a message of a lower generation of that store is refused, and nothing is committed (${String(stale)})`);
  let staleRetry: unknown, answered = false;
  try { B.receive("x", "log", "Put", [1], { id: "m1", retry: true, from: "SA", generation: 1, ack: () => { answered = true; } }); } catch (e) { staleRetry = e; }
  f.ok(staleRetry instanceof mod.D.StaleGeneration && !answered, `[${b}] a retry of a lower generation is refused too, not answered from the response index`);
  B.receive("x", "log", "Put", [3], { id: "m3", from: "SA", generation: 3 });
  f.ok(fenceOf(B, "x").SA === 3, `[${b}] a higher generation is taken, and raises the fence`);
  // a retry answered from the response index, of a higher generation: the fence is raised before the answer
  let retried: unknown = null;
  B.receive("x", "log", "Put", [3], { id: "m3", retry: true, from: "SA", generation: 5, ack: (d, replayed) => { retried = replayed ? fenceOf(B, "x").SA ?? null : "not replayed"; } });
  let staleAfter: unknown;
  try { B.receive("x", "log", "Put", [1], { id: "m4", from: "SA", generation: 4 }); } catch (e) { staleAfter = e; }
  f.ok(retried === 5 && staleAfter instanceof mod.D.StaleGeneration, `[${b}] a retry answered from the index at a higher generation raises the fence before its answer, and a lower one is refused after it (${String(retried)}; ${String(staleAfter)})`);
  for (const sid of ["__proto__", "constructor"]) {
    B.receive("p", "log", "Put", [1], { id: `${sid}1`, from: sid, generation: 2 });
    let r: unknown;
    try { B.receive("p", "log", "Put", [1], { id: `${sid}2`, from: sid, generation: 1 }); } catch (e) { r = e; }
    f.ok(r instanceof mod.D.StaleGeneration, `[${b}] the fence of a store whose id is '${sid}' is an own entry, kept (${String(r)})`);
  }
  // the sender: the answering store's generation, the echo, a stale answer, a refusal
  const be2 = backendOf(mod, b);
  const runA = (g: number) => {
    const handed: DurT.HandOff[] = [], unknown: DurT.HandOff[] = [];
    const dr = new mod.D.DurableRuntime(impl, { store: be2.forRun(), generation: g, clock: () => 1000, transport: (h) => { handed.push(h); }, onUnknown: (_x, h) => { unknown.push(h); } });
    dr.start();
    return { dr, handed, unknown, logs: () => handed.filter((h) => h.queue.port === "log") };
  };
  const A = runA(1);
  A.dr.receive("x", "cli", "Go", [1], { id: "a1", ack: () => {} });
  const l1 = A.logs()[0];
  f.ok(l1?.store === A.dr.storeId && l1.generation === 1 && l1.echo === undefined, `[${b}] a hand-off carries the store's id and the handing run's generation, and no echo before an answer`);
  l1.done("taken", { store: "SB", generation: 2 });
  const PA = A.dr.payload("x");
  f.ok(PA?.fence.SB === 2 && PA.peers.log === "SB", `[${b}] the settlement that takes an answer sets the answering store's generation (R3), and names that store the port's receiver: ${JSON.stringify(PA?.fence)} ${JSON.stringify(PA?.peers)}`);
  A.dr.receive("x", "cli", "Go", [2], { id: "a2", ack: () => {} });
  const l2 = A.logs()[1];
  f.ok(l2?.echo?.store === "SB" && l2.echo.generation === 2, `[${b}] the next hand-off on the port echoes the receiving store's generation (Viz-Fence): ${JSON.stringify(l2?.echo)}`);
  const u0 = openOf(be2.now(), "x");
  l2.done("taken", { store: "SB", generation: 1 });
  f.ok(openOf(be2.now(), "x") === u0 && A.unknown.length === 1, `[${b}] an answer of a lower generation of the receiving store is no answer: the unit stays, its outcome unknown (R3)`);
  A.dr.wake("x");
  A.logs()[2]?.done("lost");
  f.ok(A.logs().length === 3 && openOf(be2.now(), "x") === u0, `[${b}] and a later attempt answered lost does not settle it (D-FT-1)`);
  A.dr.wake("x");
  const l4 = A.logs()[3];
  l4?.done("taken", { store: "SB", generation: 2 });
  f.ok(!!l4 && openOf(be2.now(), "x") === u0 - l4.keys.length, `[${b}] taken at the receiver's generation, it is settled`);
  A.dr.receive("x", "cli", "Go", [0], { id: "a0", ack: () => {} });
  const l5 = A.logs()[4];
  l5?.done("lost", { store: "SC", generation: 4 });
  const PL = A.dr.payload("x");
  f.ok(!!l5 && PL?.fence.SC === 4 && PL.peers.log === "SB", `[${b}] a settlement that takes an answer \`lost\` sets the answering store's generation too (R3), and does not name it the port's receiver: ${JSON.stringify(PL?.fence)} ${JSON.stringify(PL?.peers)}`);
  A.dr.receive("x", "cli", "Go", [3], { id: "a3", ack: () => {} });
  // R3 before 2.4: a `fenced` answer of a stale run of the receiver (below the generation the instance holds of it)
  // is no answer: the run goes on, and the unit's outcome is unknown
  const l6 = A.logs()[5];
  const unk6 = A.unknown.length;
  let st6: unknown;
  try { l6?.done("fenced", { store: "SB", generation: 1 }); } catch (e) { st6 = e; }
  f.ok(!!l6 && st6 === undefined && !A.dr.isStopped && A.unknown.length === unk6 + 1, `[${b}] a fenced answer of a stale run of the receiver stops nothing: the unit's outcome is unknown (${String(st6)}, stopped ${A.dr.isStopped})`);
  const A2 = runA(2);
  const h2 = A2.logs()[0];
  f.ok(h2?.generation === 2 && h2.again && h2.store === A.dr.storeId, `[${b}] after a takeover, a unit an earlier run committed is handed with the handing run's generation (durable-op6.md 2.2), and the same store id`);
  let stopped: unknown;
  try { h2?.done("fenced"); } catch (e) { stopped = e; }
  f.ok(stopped instanceof mod.D.RunStopped && A2.dr.isStopped && be2.now().stops().stopped.includes(2), `[${b}] a hand-off answered fenced (its receiver refused this run's generation) stops the run, which writes its stop record (2.4, R6): ${String(stopped)}`);
  // the receiver's holds of a VIZ sender's records, lifted by its echo of this store's generation (R4)
  const be3 = backendOf(mod, b);
  const runC = (g: number) => { const dr = new mod.D.DurableRuntime(sink, { store: be3.forRun(), generation: g, clock: () => 1000 }); dr.start(); return dr; };
  const C1 = runC(1);
  C1.receive("x", "log", "Put", [1], { id: "h1", from: "SA", generation: 1 });
  const k1 = C1.payload("x")!.index.log[0].key;
  const C2 = runC(2);
  C2.receive("x", "log", "Put", [2], { id: "h2", from: "SA", generation: 1 });
  const entry = () => be3.now().read("x").state?.man.live.find((e) => e.key === k1);
  f.ok(entry()?.held === 2, `[${b}] the first commit of a newer run holds the record of a VIZ sender's input (R4)`);
  C2.receive("x", "log", "Put", [3], { id: "h3", from: "SA", generation: 1, echo: { store: "another store", generation: 5 } });
  f.ok(entry()?.held === 2, `[${b}] an echo of another store's generation lifts nothing`);
  C2.receive("x", "log", "Put", [0], { id: "h4", from: "SA", generation: 1, echo: { store: C2.storeId, generation: 1 } });
  f.ok(entry()?.held === 2, `[${b}] an echo below the hold's generation lifts nothing`);
  C2.receive("x", "log", "Put", [1], { id: "h5", from: "SA", generation: 1, echo: { store: C2.storeId, generation: 2 } });
  f.ok(!!entry() && entry()!.held === undefined, `[${b}] a request whose echo of this store is at least the hold's generation lifts the holds of its sender's records (R4)`);
  // a delivery the step rejects (committed, as in 0.1) has no sender's fencing effects: its generation raises no
  // fence (R3), its echo lifts no hold (R4)
  const units = await generatedFor(mod, load(UNIT_SVC, UNIT_COMP), "units");
  const be4 = backendOf(mod, b);
  const runU = (g: number) => { const dr = new mod.D.DurableRuntime(units, { store: be4.forRun(), generation: g, clock: () => 1000, transport: () => {} }); dr.start(); return dr; };
  const U1 = runU(1);
  U1.receive("w", "cli", "Open", [1], { id: "o1", from: "SA", generation: 1 });
  const kw = U1.payload("w")!.index.cli[0].key;
  const U2 = runU(2);
  U2.receive("w", "cli", "Close", [1], { id: "o2", from: "SA", generation: 1 });
  const heldW = () => be4.now().read("w").state?.man.live.find((e) => e.key === kw)?.held;
  const rej = U2.receive("w", "cli", "Close", [1], { id: "o3", from: "SA", generation: 7, echo: { store: U2.storeId, generation: 2 } });
  f.ok(rej.outcome === "rejected" && fenceOf(U2, "w").SA === 1 && heldW() === 2, `[${b}] a rejected delivery raises no fence and lifts no hold (${rej.outcome}, fence ${JSON.stringify(fenceOf(U2, "w"))}, held ${heldW()})`);
  let lower: unknown;
  try { U2.receive("w", "cli", "Open", [1], { id: "o4", from: "SA", generation: 2 }); } catch (e) { lower = e; }
  f.ok(lower === undefined, `[${b}] so a later request of a lower generation than the rejected one is taken (${String(lower)})`);
}

/** OL (durable-op6.md 6.4): the operator's stop records, logged, counted, lifting tombstones, listed in a breach */
/** a timer that is late when a message comes: the step that takes the message finds A1's breach (PO11) and commits it */
const LATE_SVC = `
contract Front {
  message Go
  message Beat
  protocol { initial I  I ? Go -> I  I ? Beat -> I }
}
service S {
  provides cli: Front
  time { timer lag 10ms }
}
`;
const LATE_COMP = `
component C for S {
  timer T
  on cli?Go { start T after 100ms }
  on cli?Beat { }
  on T { }
}
`;

/** a timer whose step sends what a property forbids: the step is refused (a violation), with no caller to answer */
const VIOL_SVC = `
contract Front {
  message Go
  message Beat
  message Out
  protocol { initial I  I ? Go -> I  I ? Beat -> I  I ! Out -> I }
}
service S {
  provides cli: Front
  time { timer lag 10ms }
  property quiet: after cli?Go until cli?Beat: never cli!Out
}
`;
const VIOL_COMP = `
component C for S {
  timer T
  on cli?Go { start T after 100ms }
  on cli?Beat { }
  on T { send cli!Out }
}
`;

/** a timeline with no moves back (every move back an A2 breach), and a message the protocol does not take */
const TL_SVC = `
type H = timeline
contract Front {
  message Ping
  message Go
  message Nope
  protocol { initial I  I ? Ping -> I  I ? Go -> K  K ? Nope -> I }
}
service S {
  provides cli: Front
}
`;
const TL_COMP = `
component C for S {
  var h: H
  on cli?Ping { h = now(H) }
  on cli?Go { }
  on cli?Nope { }
}
`;

/** a date clock with a range: a tick after it is outside the date ranges (A3) */
const DATED_SVC = `
type Day = date 1d in @2027-01-01 .. @2027-01-04 zone +00:00
contract Front {
  message Ping
  protocol { initial I  I ? Ping -> I }
}
service S {
  provides cli: Front
  time { timer lag 10ms }
}
`;
const DATED_COMP = `
component C for S {
  var d: Day
  on cli?Ping { d = now(Day) }
}
`;

/** PO11 restated (Q11, po11-proof.md section 9): a breach a step committed is reported exactly once within a run, and
 *  at least once across a crash, each report with the same id; a crash before the report (χ6) loses nothing. */
async function gateF3(mod: Mod, f: Fails, b: Backend): Promise<void> {
  const gen = await generatedFor(mod, load(LATE_SVC, LATE_COMP), "late");
  const sendGen = await generatedFor(mod, load(LATE_SVC.replace("message Beat", "message Beat\n  message Out").replace("I ? Beat -> I", "I ? Beat -> I  I ! Out -> I"), LATE_COMP.replace("on cli?Beat { }", "on cli?Beat { send cli!Out }")), "late-send");
  const beS = backendOf(mod, b);
  let ts = 1000;
  const be = backendOf(mod, b);
  let t = 1000;
  let crashAt: string | undefined;
  const run = (g: number) => {
    const calls: { breach: string[]; id?: string }[] = [];
    const dr = new mod.D.DurableRuntime(gen, {
      store: be.forRun(), generation: g, clock: () => t, transport: () => {},
      onBreach: (_x, breach, _d, id) => { calls.push({ breach: [...breach], ...(id !== undefined ? { id } : {}) }); },
      hook: (p: string) => { if (p === crashAt) { crashAt = undefined; throw new Crash(); } },
    });
    dr.start();
    return { dr, calls };
  };
  const tryIt = (fn: () => unknown) => { try { fn(); return undefined; } catch (e) { return e; } };
  // run 1: the breach is committed with Beat's step, and the run crashes before its report (χ6)
  const r1 = run(1);
  r1.dr.receive("e", "cli", "Go", [], { id: "g1", ack: () => {} });
  t = 1300;
  crashAt = "chi6";
  const cut = tryIt(() => r1.dr.receive("e", "cli", "Beat", [], { id: "b1", ack: () => {} }));
  f.ok(cut instanceof Crash && r1.calls.length === 0, `[${b}] run 1 crashes after Beat's commit and before its report (${String(cut)}, ${r1.calls.length} reports)`);
  // run 2: the restart reports it, with an id; nothing reports it twice within the run
  const r2 = run(2);
  const id = r2.calls[0]?.id;
  f.ok(r2.calls.length === 1 && id !== undefined && r2.calls[0].breach.some((s) => /lag|late|A1/i.test(s)), `[${b}] the restart reports the committed breach once, with an id (${JSON.stringify(r2.calls)})`);
  // run 3: run 2 crashed before any commit of 'e': the breach is reported again, with the same id
  const r3 = run(3);
  f.ok(r3.calls.length === 1 && r3.calls[0].id === id, `[${b}] after a crash with no commit since, the breach is reported again with the same id (${JSON.stringify(r3.calls)})`);
  // a commit of run 3 drops it from the payload: run 4 does not report it
  r3.dr.receive("e", "cli", "Beat", [], { id: "b2", ack: () => {} });
  f.ok(r3.calls.length === 1, `[${b}] within a run, the breach is reported once (${r3.calls.length} reports)`);
  const r4 = run(4);
  f.ok(r4.calls.length === 0, `[${b}] once a run has reported it and committed, the next run does not report it (${JSON.stringify(r4.calls)})`);
  // a breach reported by its step (no crash) is not reported again by the next restart once a commit followed
  const r5 = run(5);
  r5.dr.receive("e", "cli", "Go", [], { id: "g2", ack: () => {} });
  t = 1600;
  r5.dr.receive("e", "cli", "Beat", [], { id: "b3", ack: () => {} });
  const id5 = r5.calls[0]?.id;
  f.ok(r5.calls.length === 1 && id5 !== undefined && id5 !== id, `[${b}] a step reports its breach with the id of its commit (${JSON.stringify(r5.calls)})`);
  const r6 = run(6);
  f.ok(r6.calls.length === 1 && r6.calls[0].id === id5, `[${b}] a breach reported, with no commit after it, is reported again after a crash with the same id (at least once) (${JSON.stringify(r6.calls)})`);
  // a step that commits a breach and a timer, whose host schedule throws: the breach is still reported, then the error
  r6.dr.receive("e", "cli", "Beat", [], { id: "b6", ack: () => {} }); // ends run 5's repeats
  const n6 = r6.calls.length;
  let down = false;
  const r7 = (() => {
    const calls: { breach: string[]; id?: string }[] = [];
    const dr = new mod.D.DurableRuntime(gen, {
      store: be.forRun(), generation: 7, clock: () => t, transport: () => {},
      schedule: () => { if (down) throw new Error("the host's scheduler is down"); },
      onBreach: (_x, breach, _d, id) => { calls.push({ breach: [...breach], ...(id !== undefined ? { id } : {}) }); },
    });
    dr.start();
    return { dr, calls };
  })();
  r7.dr.receive("e", "cli", "Go", [], { id: "g7", ack: () => {} });
  t = 1900;
  down = true;
  const err7 = tryIt(() => r7.dr.receive("e", "cli", "Go", [], { id: "g8", ack: () => {} }));
  f.ok(n6 === 1 && err7 instanceof Error && /scheduler is down/.test(err7.message) && r7.calls.length === 1 && r7.calls[0].id !== undefined,
    `[${b}] a schedule that throws after a commit does not cut its report: the breach is reported, then the error thrown (${String(err7)}; ${JSON.stringify(r7.calls)})`);
  // without onBreach, the restart reports to no one: the pending breaches stay, for a run that has it
  t = 1900;
  const r8 = run(8);
  r8.dr.receive("e", "cli", "Go", [], { id: "g9", ack: () => {} });
  t = 2300;
  crashAt = "chi6";
  tryIt(() => r8.dr.receive("e", "cli", "Beat", [], { id: "b9", ack: () => {} }));
  const silent = new mod.D.DurableRuntime(gen, { store: be.forRun(), generation: 9, clock: () => t, transport: () => {} });
  silent.start();
  silent.receive("e", "cli", "Beat", [], { id: "b10", ack: () => {} });
  const r10 = run(10);
  f.ok(r10.calls.length === 1 && r10.calls[0].breach.some((s) => /lag/.test(s)), `[${b}] a run without onBreach leaves the pending breaches in the payload: a later run with it reports them (${JSON.stringify(r10.calls)})`);
  // the same for a breach a step of a run without onBreach commits: it stays pending through that run's next commit
  r10.dr.receive("e", "cli", "Beat", [], { id: "b11", ack: () => {} });
  const quiet = new mod.D.DurableRuntime(gen, { store: be.forRun(), generation: 11, clock: () => t, transport: () => {} });
  quiet.start();
  quiet.receive("e", "cli", "Go", [], { id: "g12", ack: () => {} });
  t = 2700;
  const dq = quiet.receive("e", "cli", "Beat", [], { id: "b12", ack: () => {} });
  quiet.receive("e", "cli", "Beat", [], { id: "b13", ack: () => {} });
  const r12 = run(12);
  f.ok(!!dq.breach?.length && r12.calls.length === 1 && r12.calls[0].breach.some((s) => /lag/.test(s)), `[${b}] a breach a step commits in a run without onBreach stays pending through its next commit, for a later run with it (${JSON.stringify(r12.calls)})`);
  // a report that throws does not cut the publishers: the step's messages are handed, then its error is thrown
  r12.dr.receive("e", "cli", "Beat", [], { id: "b14", ack: () => {} });
  const handed: DurT.HandOff[] = [];
  const loud = new mod.D.DurableRuntime(sendGen, { store: beS.forRun(), generation: 1, clock: () => ts, transport: (h) => { handed.push(h); },
    onBreach: () => { throw new Error("the host's breach sink is down"); } });
  loud.start();
  loud.receive("e", "cli", "Go", [], { id: "s1", ack: () => {} });
  ts = 1300;
  const errL = tryIt(() => loud.receive("e", "cli", "Beat", [], { id: "s2", ack: () => {} }));
  f.ok(errL instanceof Error && /sink is down/.test(errL.message) && handed.length === 1, `[${b}] an onBreach that throws does not cut the publishers: the step's message is handed, then the error thrown (${String(errL)}; ${handed.length} handed)`);
  // an entity with no stored instance whose first tick is outside the date ranges: reported once, not at each tick
  const dates = await generatedFor(mod, load(DATED_SVC, DATED_COMP), "dated");
  const dCalls: string[][] = [];
  const dr13 = new mod.D.DurableRuntime(dates, { store: backendOf(mod, b).forRun(), generation: 1, clock: () => Date.parse("2027-01-06T00:00:00.000Z"), transport: () => {}, onBreach: (_x, br) => { dCalls.push([...br]); } });
  dr13.start();
  const tk1 = dr13.tick("n"), tk2 = dr13.tick("n");
  f.ok(tk1.breach.length === 1 && tk2.breach.length === 0 && dCalls.length === 1, `[${b}] a first tick outside the date ranges, on an entity with no stored instance, reports the episode once (${JSON.stringify(dCalls)})`);
  // PO11 (i): a unit refused whole commits nothing it did, and keeps the episode its attempt observed: identified by the
  // occurrence, not by a commit; recorded and reported once, with one id; across a crash before the report, the next run
  // reports it with that id
  {
    const refGen = await generatedFor(mod, load(DATED_SVC.replace("message Ping", "message Ping\n  message Go\n  message Nope").replace("I ? Ping -> I", "I ? Ping -> I  I ? Go -> K  K ? Nope -> I"),
      DATED_COMP.replace("on cli?Ping { d = now(Day) }", "on cli?Ping { d = now(Day) }  on cli?Go { }  on cli?Nope { }")), "dated-nope");
    const beU = backendOf(mod, b);
    const uCalls: { breach: string[]; id?: string }[] = [];
    let uCrash: string | undefined;
    const runU = (g: number) => {
      const dr = new mod.D.DurableRuntime(refGen, { store: beU.forRun(), generation: g, clock: () => Date.parse("2027-01-06T00:00:00.000Z"), transport: () => {},
        onBreach: (_x, br, _d, id) => { uCalls.push({ breach: [...br], ...(id !== undefined ? { id } : {}) }); },
        hook: (p: string) => { if (p === uCrash) { uCrash = undefined; throw new Crash(); } } });
      dr.start();
      return dr;
    };
    const u1 = runU(1);
    const unitOf = (dr: DurT.DurableRuntime) => { let a: DurT.UnitAnswer | undefined; const e = tryIt(() => { a = dr.receiveUnit("u", "cli", [{ msg: "Ping", values: [], id: "p1" }, { msg: "Nope", values: [], id: "p2" }], { ack: () => {} }); }); return { a, e }; };
    const t1 = unitOf(u1), t2 = unitOf(u1), t3 = unitOf(u1);
    const ids = uCalls.map((c) => c.id);
    const pendU = u1.payload("u")?.breaches ?? [];
    f.ok(uCalls.length === 1 && /^o-/.test(ids[0] ?? "") && uCalls[0].breach.some((t) => /outside_date_range/.test(t)) && [t1, t2, t3].every((t) => t.a?.outcome === "refused" || t.e !== undefined),
      `[${b}] a unit refused whole: its breach is reported once across its retries, with an id from its occurrence (${JSON.stringify(uCalls)}; ${JSON.stringify([t1, t2, t3].map((t) => t.a?.outcome ?? String(t.e)))})`);
    f.ok(pendU.length === 1 && pendU[0].id === ids[0] && /^A3\|\d+$/.test(pendU[0].occ?.join() ?? ""), `[${b}] the observation commit records it once, with its occurrence (${JSON.stringify(pendU)})`);
    // a crash before the report of a first attempt: the next run reports the pending breach with the same id, and the
    // retries in that run add nothing
    const beV = backendOf(mod, b);
    const vCalls: { breach: string[]; id?: string }[] = [];
    const runV = (g: number, crash?: string) => {
      let at = crash;
      const dr = new mod.D.DurableRuntime(refGen, { store: beV.forRun(), generation: g, clock: () => Date.parse("2027-01-06T00:00:00.000Z"), transport: () => {},
        onBreach: (_x, br, _d, id) => { vCalls.push({ breach: [...br], ...(id !== undefined ? { id } : {}) }); },
        hook: (p: string) => { if (p === at) { at = undefined; throw new Crash(); } } });
      dr.start();
      return dr;
    };
    const v1 = runV(1, "chi3");
    const c1 = unitOf(v1);
    const v2 = runV(2);
    unitOf(v2); unitOf(v2);
    f.ok(c1.e instanceof Crash && vCalls.length === 1 && /^o-/.test(vCalls[0].id ?? "") && (beV.now().read("u").state ? true : false),
      `[${b}] after a crash before its report, the next run reports it once, with the same id, and its retries report nothing more (${JSON.stringify(vCalls)})`);
    const v3 = runV(3);
    const ids3 = new Set([...vCalls.map((c) => c.id)]);
    void v3;
    f.ok(ids3.size === 1, `[${b}] every report of it carries one id (${JSON.stringify(vCalls)})`);
    void uCrash;
    // a unit refused whole whose onViolation throws: the first attempt's StepError carries the id of its episode's
    // report; its commit keeps the episode, so the retry finds none: the host's error is thrown as it is
    {
      const sCalls: (string | undefined)[] = [];
      const ds = new mod.D.DurableRuntime(refGen, { store: backendOf(mod, b).forRun(), generation: 1, clock: () => Date.parse("2027-01-06T00:00:00.000Z"), transport: () => {},
        onBreach: (_x, _br, _d, id) => { sCalls.push(id); }, onViolation: () => { throw new Error("the host's violation sink is down"); } });
      ds.start();
      const unitS = () => tryIt(() => ds.receiveUnit("s", "cli", [{ msg: "Ping", values: [], id: "s1" }, { msg: "Nope", values: [], id: "s2" }], { ack: () => {} })) as RtT.StepError | undefined;
      const s1 = unitS(), s2 = unitS();
      f.ok(s1 instanceof mod.R.StepError && sCalls.length === 1 && typeof s1.id === "string" && s1.id === sCalls[0] && !(s2 instanceof mod.R.StepError) && /violation sink/.test(String(s2)),
        `[${b}] a unit refused whole outside the ranges, whose onViolation throws: its StepError carries the id of the report, and the retry's has no episode to report (${s1?.id}, ${String(s2)}; ${JSON.stringify(sCalls)})`);
    }
    // a deadline past its lag (A1), found by a unit refused whole, whose timers are not kept: each retry finds it again.
    // Its StepError carries the id of the first report. A retry that finds, beside it, new occurrences (a second
    // deadline, a timeline's move back) carries the id of its own commit, the one its report has; a further retry, both
    // deadlines recorded before under two ids, the id its first one was recorded under
    {
      const xgen = await generatedFor(mod, load(IDX_SVC.replace("message Arm", "message Arm\n  message Arm2\n  message Run").replace("I ? Arm -> I", "I ? Arm -> I  I ? Arm2 -> I  I ? Run -> I").replace("provides side", "external go(): bool\n  provides side"),
        IDX_COMP.replace("timer T", "timer T\n  timer U").replace("on T { }", "on T { }\n  on cli?Arm2 { start U after 200ms }\n  on U { }\n  on cli?Run { if go() { cancel U } }")), "identity-two");
      const t0 = Date.parse("2027-01-02T00:00:00.000Z");
      let t = t0, hv = 20;
      const xCalls: { breach: string[]; id?: string }[] = [];
      const dx = new mod.D.DurableRuntime(xgen, { store: backendOf(mod, b).forRun(), generation: 1, clock: () => t, counters: { H: () => hv }, transport: () => {},
        onBreach: (_x, br, _d, id) => { xCalls.push({ breach: [...br], ...(id !== undefined ? { id } : {}) }); }, externals: { go: () => { throw new Error("the host's external is down"); } } });
      dx.start();
      for (const m of ["Arm", "Arm2"]) dx.receive("x", "cli", m, [], { id: m, ack: () => {} });
      const unitX = () => tryIt(() => dx.receiveUnit("x", "cli", [{ msg: "Run", values: [], id: "p1" }], { ack: () => {} })) as RtT.StepError | undefined;
      t = t0 + 150;
      const x0 = unitX(), x1 = unitX();
      f.ok(x0 instanceof mod.R.StepError && x1 instanceof mod.R.StepError && xCalls.length === 1 && x0.id !== undefined && x0.id === xCalls[0].id && x1.id === x0.id && idsJson(x1) === JSON.stringify([x0.id]),
        `[${b}] a deadline past its lag, found by a unit refused whole and by its retry: one report, whose id both StepErrors carry (${x0?.id}, ${x1?.id}; ${JSON.stringify(xCalls)})`);
      t = t0 + 250; hv = 10;
      const x2 = unitX(), x3 = unitX();
      const idOf = (s: string) => (/timer 'T'/.test(s) ? xCalls[0]?.id : xCalls[1]?.id);
      f.ok(x2 instanceof mod.R.StepError && x2.breach.length === 3 && xCalls.length === 2 && x2.id !== undefined && x2.id === xCalls[1].id && x2.id !== x0?.id && xCalls[1].breach.length === 2 && xCalls[1].breach.every((s) => /moved back|timer 'U'/.test(s)),
        `[${b}] a retry whose StepError holds an occurrence recorded before and new ones carries its own commit's id, the one its report has (${JSON.stringify(x2?.breach)}; ${x0?.id}, ${x2?.id}; ${JSON.stringify(xCalls)})`);
      f.ok(x3 instanceof mod.R.StepError && x3.breach.length === 2 && x3.breach.every((s) => /timer/.test(s)) && xCalls.length === 2 && x3.id !== undefined && x3.id === idOf(x3.breach[0]),
        `[${b}] a further retry finds the deadlines and not the move back, which its commit kept; every occurrence recorded before under two ids, it carries the id its first one was recorded under (${JSON.stringify(x3?.breach)}; ${x3?.id}; ${JSON.stringify(xCalls)})`);
      // `ids`, the id of each breach's record, index for index
      f.ok(idsJson(x2) === JSON.stringify(x2?.breach.map(idOf)) && idsJson(x3) === JSON.stringify(x3?.breach.map(idOf)) && new Set(x3?.breach.map(idOf)).size === 2,
        `[${b}] each StepError's ids give the record of each of its breaches, index for index (${idsJson(x2)}; ${idsJson(x3)}; ${JSON.stringify(xCalls)})`);
    }
    // `ids` by occurrence, not by text (PO11 (i)): two conversations of a keyed port, each waiting for an answer beyond
    // its timeout, give the same text. The first unit refused whole finds one of them; its retry opens a second
    // conversation at the same instant as the first and finds both in one member: the StepError's two breaches, one text,
    // are the first attempt's record and the retry's own
    {
      const wgen = await generatedFor(mod, load(`
type K = opaque
contract Front {
  message Ask
  message Run
  protocol { initial I  I ? Ask -> I  I ? Run -> I }
}
contract Back {
  key c: K
  message Req
  message Ans
  message Late
  queue 2
  protocol { initial Idle  Idle ? Req -> Wait  Wait ! Ans -> Done  Wait after 100ms ! Late -> Done }
}
service W {
  provides cli: Front
  requires be: Back max 2
  time { timer lag 10ms }
  external go(): bool
}
`, `
component C for W {
  var k: K
  var b: bool = false
  on cli?Ask { k = new  send be[k]!Req }
  on cli?Run { b = go() }
  on be[c]?Ans { }
  on be[c]?Late { }
}
`), "ids-by-occurrence");
      let clock: number[] = [1000];
      const wCalls: { breach: string[]; id?: string }[] = [];
      const dw = new mod.D.DurableRuntime(wgen, { store: backendOf(mod, b).forRun(), generation: 1, clock: () => (clock.length > 1 ? clock.shift()! : clock[0]), transport: (h) => { h.done("taken"); },
        onBreach: (_x, br, _d, id) => { wCalls.push({ breach: [...br], ...(id !== undefined ? { id } : {}) }); }, externals: { go: () => { throw new Error("the host's external is down"); } } });
      dw.start();
      dw.receive("w", "cli", "Ask", [], { id: "q0", ack: () => {} });
      const unitW = (c: number[], msgs: string[]) => { clock = [...c]; return tryIt(() => dw.receiveUnit("w", "cli", msgs.map((msg, i) => ({ msg, values: [], id: `q${msgs.length}${i}` })), { ack: () => {} })) as RtT.StepError | undefined; };
      const w1 = unitW([1150], ["Run"]), w2 = unitW([1000, 1150], ["Ask", "Run"]);
      f.ok(w1 instanceof mod.R.StepError && w2 instanceof mod.R.StepError && w1.breach.length === 1 && w2.breach.length === 2 && w2.breach.every((s) => s === w1.breach[0])
        && wCalls.length === 2 && wCalls[1].breach.length === 1 && wCalls[0].id !== wCalls[1].id && idsJson(w1) === JSON.stringify([wCalls[0].id])
        && idsJson(w2) === JSON.stringify([wCalls[0].id, wCalls[1].id]) && w2.id === wCalls[1].id,
        `[${b}] a retry's StepError with two breaches of one text, one recorded before and one new, gives the record of each by its occurrence, index for index (the first message's timeout first) (${JSON.stringify(w2?.breach)}; ${w1?.id} ${idsJson(w1)}, ${w2?.id} ${idsJson(w2)}; ${JSON.stringify(wCalls)})`);
    }
    // A3: two episodes outside the ranges, each observed only by a refused unit, with a step inside the ranges
    // committed between them: two occurrences, each reported (the step inside numbers the next episode apart)
    {
      let now = Date.parse("2026-12-31T00:00:00.000Z");
      const eCalls: { breach: string[]; id?: string }[] = [];
      const de = new mod.D.DurableRuntime(refGen, { store: backendOf(mod, b).forRun(), generation: 1, clock: () => now, transport: () => {},
        onBreach: (_x, br, _d, id) => { eCalls.push({ breach: [...br], ...(id !== undefined ? { id } : {}) }); } });
      de.start();
      const unitE = () => tryIt(() => de.receiveUnit("e", "cli", [{ msg: "Ping", values: [], id: `e${now}` }, { msg: "Nope", values: [], id: `n${now}` }], { ack: () => {} }));
      unitE(); unitE();
      now = Date.parse("2027-01-02T00:00:00.000Z");
      de.receive("e", "cli", "Ping", [], { id: "in1", ack: () => {} });
      now = Date.parse("2027-01-06T00:00:00.000Z");
      unitE(); unitE();
      const outs = eCalls.filter((c) => c.breach.some((t) => /outside_date_range/.test(t)));
      f.ok(outs.length === 2 && outs[0].id !== outs[1].id, `[${b}] two episodes outside the ranges, refused units both, a step inside committed between them: each reported once (${JSON.stringify(eCalls)})`);
    }
    // A3: an episode a refused unit observed (its commit keeps it going on) is the same one to a tick,
    // a refused step and a taken step at the same clock after it: reported once, under the unit's id
    // the episode a refused unit found, its report gone from the payload (a commit that does not observe drops it there):
    // the instance the unit's commit kept holds it, and a later run's tick reports it no more
    {
      let now = Date.parse("2027-01-02T00:00:00.000Z");
      const kCalls: { breach: string[]; id?: string }[] = [];
      const beK = backendOf(mod, b);
      const runK = (g: number) => {
        const dk = new mod.D.DurableRuntime(refGen, { store: beK.forRun(), generation: g, clock: () => now, transport: () => {},
          onBreach: (_x, br, _d, id) => { kCalls.push({ breach: [...br], ...(id !== undefined ? { id } : {}) }); } });
        dk.start();
        return dk;
      };
      const k1 = runK(1);
      k1.receive("k", "cli", "Ping", [], { id: "p0", ack: () => {} });
      now = Date.parse("2027-01-06T00:00:00.000Z");
      tryIt(() => k1.receiveUnit("k", "cli", [{ msg: "Ping", values: [], id: "p1" }, { msg: "Nope", values: [], id: "n1" }], { ack: () => {} }));
      // the next run reports it again at its start, then a finding (a unit partly taken before) commits without observing
      const k2 = runK(2);
      tryIt(() => k2.receiveUnit("k", "cli", [{ msg: "Ping", values: [], id: "p0" }, { msg: "Ping", values: [], id: "p9" }], { ack: () => {} }));
      const left = (k2.payload("k")?.breaches ?? []).some((x) => x.breach.some((t) => /outside_date_range/.test(t)));
      const k3 = runK(3);
      tryIt(() => k3.tick("k"));
      const outs = kCalls.filter((c) => c.breach.some((t) => /outside_date_range/.test(t)));
      f.ok(!left && outs.length >= 1 && new Set(outs.map((c) => c.id)).size === 1,
        `[${b}] an occurrence a refused unit recorded, its report gone from the payload: a later run's tick reports it under no new id (${left}; ${JSON.stringify(kCalls)})`);
      f.ok(Object.keys(k3.payload("k")?.known ?? {}).length === 0,
        `[${b}] an episode in the instance's ledger is not in what the payload knows too (${JSON.stringify(k3.payload("k")?.known)})`);
    }
    // the same of a deadline past its lag (A1), which the instance before the unit still holds: the payload knows it
    // (`Payload.known`) until a commit from that instance carries it in the lag ledger
    {
      const lgen = await generatedFor(mod, load(IDX_SVC, IDX_COMP), "identity");
      const t0 = Date.parse("2027-01-02T00:00:00.000Z");
      let now = t0;
      const kCalls: { breach: string[]; id?: string }[] = [];
      const beK = backendOf(mod, b);
      const runK = (g: number) => {
        const dk = new mod.D.DurableRuntime(lgen, { store: beK.forRun(), generation: g, clock: () => now, counters: { H: () => 20 }, transport: () => {},
          onBreach: (_x, br, _d, id) => { kCalls.push({ breach: [...br], ...(id !== undefined ? { id } : {}) }); } });
        dk.start();
        return dk;
      };
      const k1 = runK(1);
      k1.receive("k", "cli", "Arm", [], { id: "p0", ack: () => {} });
      now = t0 + 150;
      tryIt(() => k1.receiveUnit("k", "cli", [{ msg: "Ping", values: [], id: "p1" }, { msg: "Nope", values: [], id: "n1" }], { ack: () => {} }));
      const k2 = runK(2);
      tryIt(() => k2.receiveUnit("k", "cli", [{ msg: "Arm", values: [], id: "p0" }, { msg: "Ping", values: [], id: "p9" }], { ack: () => {} }));
      const P2 = k2.payload("k"), left = (P2?.breaches ?? []).some((x) => x.breach.some((t) => /timer 'T'/.test(t))), knew = Object.keys(P2?.known ?? {});
      const k3 = runK(3);
      tryIt(() => k3.tick("k"));
      const lags = kCalls.filter((c) => c.breach.some((t) => /timer 'T'/.test(t)));
      f.ok(!left && knew.length === 1 && knew[0].startsWith("A1|") && lags.length >= 1 && new Set(lags.map((c) => c.id)).size === 1 && Object.keys(k3.payload("k")?.known ?? {}).length === 0,
        `[${b}] a deadline past its lag a refused unit found, its report gone from the payload: known until a later run's tick finds it, under no new id (${left}; ${JSON.stringify(knew)}; ${JSON.stringify(kCalls)}; ${JSON.stringify(k3.payload("k")?.known)})`);
    }
    // A5 (item 4): the same, of a host whose tz data differs from the pinned rules. The episode a refused unit observed is
    // the one a tick, a taken step, a retry and a later run observe; a tick stores it, and one that agrees ends it
    {
      const zoned = await generatedFor(mod, load(DATED_SVC.replace("+00:00", "Europe/Rome").replace("message Ping", "message Ping\n  message Go\n  message Nope").replace("I ? Ping -> I", "I ? Ping -> I  I ? Go -> K  K ? Nope -> I").replace("service S {", `service S {\n  tz ${tzRelease()}`),
        DATED_COMP.replace("on cli?Ping { d = now(Day) }", "on cli?Ping { d = now(Day) }  on cli?Go { }  on cli?Nope { }")), "dated-zoned");
      const at = Date.parse("2027-01-02T00:00:00.000Z"), real = Intl.DateTimeFormat.prototype.formatToParts;
      let now = at, off = 3_600_000;
      Intl.DateTimeFormat.prototype.formatToParts = function (this: Intl.DateTimeFormat, d?: Date | number) { return real.call(this, Number(d) + off); } as typeof real;
      try {
        const zCalls: { breach: string[]; id?: string }[] = [];
        const beZ = backendOf(mod, b);
        const runZ = (g: number) => {
          const dz = new mod.D.DurableRuntime(zoned, { store: beZ.forRun(), generation: g, clock: () => now, transport: () => {},
            onBreach: (_x, br, _d, id) => { zCalls.push({ breach: [...br], ...(id !== undefined ? { id } : {}) }); } });
          dz.start();
          return dz;
        };
        const ids = () => [...new Set(zCalls.map((c) => c.id))];
        const z1 = runZ(1);
        tryIt(() => z1.receiveUnit("z", "cli", [{ msg: "Ping", values: [], id: "p1" }, { msg: "Nope", values: [], id: "n1" }], { ack: () => {} }));
        z1.tick("z");
        z1.receive("z", "cli", "Ping", [], { id: "p2", ack: () => {} });
        const one = zCalls.length === 1 && ids()[0] !== undefined && zCalls[0].breach.length === 1 && /^tz_rules_differ: at 2027-01-02T00:00:00\.000Z/.test(zCalls[0].breach[0]);
        f.ok(one, `[${b}] a host with other rules of a zone, found by a refused unit, then a tick and a taken step: reported once, under one id (${JSON.stringify(zCalls)})`);
        // a tick alone finds the next episode, and stores it
        off = 0; now += 1000; z1.tick("z");
        off = -3_600_000; now += 1000; z1.tick("z");
        const z2 = runZ(2);
        z2.tick("z");
        z2.receive("z", "cli", "Ping", [], { id: "p3", ack: () => {} });
        f.ok(ids().length === 2 && zCalls.slice(0, 2).every((c, i) => c.id === ids()[i]), `[${b}] a tick where the host agrees ends the episode, and the next one, found by a tick, is stored: a later run finds no other (${JSON.stringify(zCalls)})`);
        // known from a refused unit alone, its report gone from the payload (a finding's commit): a later run's tick
        // finds it under no new id
        off = 0; zCalls.length = 0;
        z2.receive("w", "cli", "Ping", [], { id: "w0", ack: () => {} });
        off = 3_600_000;
        tryIt(() => z2.receiveUnit("w", "cli", [{ msg: "Ping", values: [], id: "w1" }, { msg: "Nope", values: [], id: "w2" }], { ack: () => {} }));
        tryIt(() => runZ(3).receiveUnit("w", "cli", [{ msg: "Ping", values: [], id: "w0" }, { msg: "Ping", values: [], id: "w9" }], { ack: () => {} }));
        const z4 = runZ(4), left = (z4.payload("w")?.breaches ?? []).filter((r) => r.breach.some((t) => /^tz_rules_differ/.test(t))).length;
        z4.tick("w");
        f.ok(left === 0 && new Set(zCalls.filter((c) => c.breach.some((t) => /^tz_rules_differ/.test(t))).map((c) => c.id)).size === 1, `[${b}] the episode a refused unit found, its report gone from the payload: a later run's tick reports it under no new id (${left}; ${JSON.stringify(zCalls)})`);
      } finally { Intl.DateTimeFormat.prototype.formatToParts = real; }
    }
    // an episode a refused unit observed on a new instance, ended by a tick inside the ranges: the tick commits, so the
    // next episode, again observed only by a refused unit, is a new occurrence, reported under its own id
    {
      let now = Date.parse("2026-12-31T00:00:00.000Z");
      const nCalls: { breach: string[]; id?: string }[] = [];
      const dn = new mod.D.DurableRuntime(refGen, { store: backendOf(mod, b).forRun(), generation: 1, clock: () => now, transport: () => {},
        onBreach: (_x, br, _d, id) => { nCalls.push({ breach: [...br], ...(id !== undefined ? { id } : {}) }); } });
      dn.start();
      const unitN = () => tryIt(() => dn.receiveUnit("n", "cli", [{ msg: "Ping", values: [], id: `p${now}` }, { msg: "Nope", values: [], id: `n${now}` }], { ack: () => {} }));
      unitN();
      now = Date.parse("2027-01-02T00:00:00.000Z");
      tryIt(() => dn.tick("n"));
      now = Date.parse("2027-01-06T00:00:00.000Z");
      unitN();
      const outs = nCalls.filter((c) => c.breach.some((t) => /outside_date_range/.test(t)));
      f.ok(outs.length === 2 && outs[0].id !== outs[1].id,
        `[${b}] two episodes on a new instance, each observed only by a refused unit, a tick inside between them: two reports (${JSON.stringify(nCalls)})`);
    }
    // what a refused unit's attempt observed of the world stays observed (PO11 (i)), whatever member of it the
    // observation falls on, whether the next entry is taken or refused, in this run or a later one: one episode or one
    // move back is one report under one id, and the next one is another. `u` a unit refused whole at these instants (or
    // readings), `s` a step taken, `t` a tick, `r` a restart
    {
      const wide = (tl: boolean) => load(`type Day = date 1d in @2027-01-01 .. @2027-01-04 zone Europe/Rome\n${tl ? "type H = timeline\n" : ""}contract Front {\n  message Ping\n  message Go\n  message Nope\n  protocol { initial I  I ? Ping -> I  I ? Go -> K  K ? Nope -> I }\n}\nservice S {\n  tz ${tzRelease()}\n  provides cli: Front\n  time { timer lag 10ms }\n}\n`,
        `component C for S {\n  var d: Day\n${tl ? "  var h: H\n" : ""}  on cli?Ping { d = now(Day)${tl ? "  h = now(H)" : ""} }\n  on cli?Go { }\n  on cli?Nope { }\n}\n`);
      const zg = await generatedFor(mod, wide(false), "seen-zoned"), hg = await generatedFor(mod, wide(true), "seen-timeline");
      const HR = 3_600_000, at = Date.parse("2027-01-02T00:00:00.000Z"), end = Date.parse("2027-01-04T23:00:00.000Z"), pre = Date.parse("2026-12-31T00:00:00.000Z");
      const real = Intl.DateTimeFormat.prototype.formatToParts;
      let differs = false;
      Intl.DateTimeFormat.prototype.formatToParts = function (this: Intl.DateTimeFormat, d?: Date | number) { const t = Number(d); return real.call(this, t + (differs && ((t >= at && t < at + HR) || t >= at + 2 * HR) ? HR : 0)); } as typeof real;
      type Seq = ["u" | "s" | "t" | "r", number[]][];
      const A2: [string, Seq, number][] = [
        ["a move back on a unit's second member, then a step at the counter it read", [["s", [20]], ["u", [20, 15]], ["s", [15]], ["s", [15]]], 1],
        ["a move back a unit found, the counter up again in a step, the same move in another step", [["s", [20]], ["u", [20, 15]], ["s", [20]], ["s", [15]]], 2],
        ["a move back a unit found, the counter up again in a unit, the same move in a third", [["s", [20]], ["u", [20, 15]], ["u", [20]], ["r", [20]], ["u", [20, 15]]], 2],
        ["a counter a unit read forward, then lower in a step", [["s", [20]], ["u", [30]], ["r", [30]], ["s", [25]]], 1],
        ["a counter only a unit had read, on a new entity, then lower in a step", [["u", [20]], ["s", [15]]], 1],
      ];
      const dates = (b0: number, end1: number, b1: number): [string, Seq, number][] => [
        ["an episode begun on a unit's second member, then steps in it", [["s", [b0 - 1]], ["u", [b0 - 1, b0]], ["s", [b0]], ["t", [b0]], ["u", [b0]]], 1],
        ["the same on a new entity", [["u", [b0 - 1, b0 - 1, b0]], ["s", [b0]], ["r", [b0]], ["s", [b0]]], 1],
        ...(b1 > b0 ? [
          ["an episode a unit found, its end in a step, the next one in a step", [["u", [b0]], ["s", [end1]], ["s", [b1]]], 2],
          ["an episode a unit found, its end in a unit, the next one in a unit of a later run", [["u", [b0]], ["u", [end1]], ["r", [end1]], ["u", [b1]]], 2],
          ["an episode a step found, its end in a unit, the next one in a tick", [["s", [b0]], ["u", [end1]], ["t", [b1]]], 2],
          ["two episodes in one unit, then a step in the second", [["s", [b0]], ["u", [end1, b1]], ["s", [b1]]], 2],
          // (outside the ranges a unit stops at its first member)
          ...(b0 === at ? [["an episode begun and ended in one unit, then the next one", [["u", [b0, b0, end1]], ["s", [b1]]], 2]] : []),
        ] as [string, Seq, number][] : []),
      ];
      const plays: [string, RegExp, [string, Seq, number][], boolean][] = [
        ["A5", /^tz_rules_differ/, dates(at, at + HR, at + 2 * HR), true],
        ["A3", /^outside_date_range/, [...dates(end, 0, 0), ...dates(pre, at, end).slice(2)], false],
        ["A2", /moved back/, A2, false],
      ];
      try {
        for (const [mon, rx, seqs, skew] of plays) {
          differs = skew;
          for (const [what, seq, want] of seqs) {
            const be = backendOf(mod, b), got: { text: string; id?: string }[] = [];
            let reads: number[] = [0], g = 0, n = 0;
            const read = () => (reads.length > 1 ? reads.shift()! : reads[0]);
            const start = () => { const d = new mod.D.DurableRuntime(mon === "A2" ? hg : zg, { store: be.forRun(), generation: ++g, clock: mon === "A2" ? () => at : read, counters: { H: read }, transport: () => {},
              onBreach: (_x, br, _d, id) => { for (const text of br) if (rx.test(text)) got.push({ text, ...(id !== undefined ? { id } : {}) }); } }); d.start(); return d; };
            let d = start();
            for (const [op, vals] of seq) {
              reads = [...vals]; n++;
              if (op === "u") tryIt(() => d.receiveUnit("e", "cli", [{ msg: "Ping", values: [], id: `p${n}` }, { msg: "Nope", values: [], id: `q${n}` }], { ack: () => {} }));
              else if (op === "s") tryIt(() => d.receive("e", "cli", "Ping", [], { id: `s${n}`, ack: () => {} }));
              else if (op === "t") tryIt(() => d.tick("e"));
              else d = start();
            }
            const known = Object.keys(d.payload("e")?.known ?? {});
            f.ok(new Set(got.map((x) => x.id)).size === want && new Set(got.map((x) => `${x.id} ${x.text}`)).size === want && !known.length,
              `[${b}] ${mon}, ${what}: ${want} occurrence(s), each under its own id, none left known (${JSON.stringify(got)}; ${JSON.stringify(known)})`);
          }
        }
      } finally { Intl.DateTimeFormat.prototype.formatToParts = real; }
    }
    await refusedUnitsKeep(mod, f, b);
    await hooksAreMethods(mod, f, b);
    await hooksTakenAway(mod, f, b);
    for (const after of ["tick", "refused", "taken"] as const) {
      const aCalls: { breach: string[]; id?: string }[] = [];
      const da = new mod.D.DurableRuntime(refGen, { store: backendOf(mod, b).forRun(), generation: 1, clock: () => Date.parse("2027-01-06T00:00:00.000Z"), transport: () => {},
        onBreach: (_x, br, _d, id) => { aCalls.push({ breach: [...br], ...(id !== undefined ? { id } : {}) }); } });
      da.start();
      tryIt(() => da.receiveUnit("a", "cli", [{ msg: "Ping", values: [], id: "a1" }, { msg: "Nope", values: [], id: "a2" }], { ack: () => {} }));
      if (after === "tick") tryIt(() => da.tick("a"));
      else tryIt(() => da.receive("a", "cli", after === "refused" ? "Nope" : "Ping", [], { id: "a3", ack: () => {} }));
      const outs = aCalls.filter((c) => c.breach.some((t) => /outside_date_range/.test(t)));
      f.ok(outs.length === 1 && typeof outs[0].id === "string",
        `[${b}] an episode outside the ranges a refused unit reported, then a ${after === "tick" ? "tick" : `${after} step`} at the same clock: reported once, under one id (${JSON.stringify(aCalls)})`);
    }
    // A2: two moves back of a timeline between the same readings, each observed only by a refused unit, with steps
    // committed between them: two occurrences, each reported; the retries of each, from the same committed instance,
    // report nothing more
    {
      const tlGen = await generatedFor(mod, load(TL_SVC, TL_COMP), "timeline-nope");
      let hv = 20;
      const tCalls: { breach: string[]; id?: string }[] = [];
      const dt = new mod.D.DurableRuntime(tlGen, { store: backendOf(mod, b).forRun(), generation: 1, clock: () => 1000, counters: { H: () => hv }, transport: () => {},
        onBreach: (_x, br, _d, id) => { tCalls.push({ breach: [...br], ...(id !== undefined ? { id } : {}) }); } });
      dt.start();
      let k = 0;
      const unitT = () => { k++; return tryIt(() => dt.receiveUnit("t", "cli", [{ msg: "Ping", values: [], id: `p${k}` }, { msg: "Nope", values: [], id: `q${k}` }], { ack: () => {} })); };
      dt.receive("t", "cli", "Ping", [], { id: "h20", ack: () => {} });
      hv = 15; unitT(); unitT();
      hv = 10; dt.receive("t", "cli", "Ping", [], { id: "h10", ack: () => {} });
      hv = 20; dt.receive("t", "cli", "Ping", [], { id: "h20b", ack: () => {} });
      hv = 15; unitT(); unitT();
      const backs = tCalls.filter((c) => c.breach.some((t) => /moved back by 5, from 20 to 15/.test(t)));
      f.ok(backs.length === 2 && backs[0].id !== backs[1].id, `[${b}] two moves back between the same readings, refused units both: each reported once, under its own id (${JSON.stringify(tCalls)})`);
    }
    // the occurrences a run reported are forgotten once the committed instance has absorbed them (the one rule, as the
    // payload's `known`): recurring moves back, each committed and reported, leave none in the run's memory
    {
      const tlGen = await generatedFor(mod, load(TL_SVC, TL_COMP), "timeline-nope");
      let hv = 20;
      const tCalls: string[][] = [];
      const dt = new mod.D.DurableRuntime(tlGen, { store: backendOf(mod, b).forRun(), generation: 1, clock: () => 1000, counters: { H: () => hv }, transport: () => {},
        onBreach: (_x, br) => { tCalls.push([...br]); } });
      dt.start();
      for (let k = 0; k < 4; k++) {
        hv = 20; dt.receive("m", "cli", "Ping", [], { id: `u${k}`, ack: () => {} });
        hv = 15; dt.receive("m", "cli", "Ping", [], { id: `d${k}`, ack: () => {} });
      }
      hv = 15; dt.receive("m", "cli", "Ping", [], { id: "z", ack: () => {} });
      const memOcc = (dt as unknown as { mems: Map<string, { occ: Map<string, string> }> }).mems.get("m")!.occ;
      const backs = tCalls.filter((c) => c.some((t) => /moved back by 5, from 20 to 15/.test(t)));
      f.ok(backs.length === 4 && memOcc.size === 0 && !Object.keys(dt.payload("m")?.known ?? {}).length,
        `[${b}] recurring moves back, each committed and reported: the run keeps none of the occurrences its committed instance absorbed (${backs.length} reported; ${JSON.stringify([...memOcc])})`);
    }
  }
  // a move back a refused unit recorded, whose commit keeps the counter's reading: after a tick, which reads no timeline,
  // and a restart, a step that reads the same counter finds no move
  {
    const tlGen = await generatedFor(mod, load(TL_SVC, TL_COMP), "timeline-nope");
    let hv = 20;
    const aCalls: { breach: string[]; id?: string }[] = [];
    const beA = backendOf(mod, b);
    const runA = (g: number) => {
      const da = new mod.D.DurableRuntime(tlGen, { store: beA.forRun(), generation: g, clock: () => 1000, counters: { H: () => hv }, transport: () => {},
        onBreach: (_x, br, _d, id) => { aCalls.push({ breach: [...br], ...(id !== undefined ? { id } : {}) }); } });
      da.start();
      return da;
    };
    const a1 = runA(1);
    a1.receive("a", "cli", "Ping", [], { id: "h20", ack: () => {} });
    hv = 15;
    tryIt(() => a1.receiveUnit("a", "cli", [{ msg: "Ping", values: [], id: "p1" }, { msg: "Nope", values: [], id: "q1" }], { ack: () => {} }));
    tryIt(() => a1.tick("a"));
    const kept = !Object.keys(a1.payload("a")?.known ?? {}).length;
    const a2 = runA(2);
    tryIt(() => a2.receive("a", "cli", "Ping", [], { id: "h15", ack: () => {} }));
    const backs = aCalls.filter((c) => c.breach.some((t) => /moved back by 5, from 20 to 15/.test(t)));
    f.ok(kept && backs.length >= 1 && new Set(backs.map((c) => c.id)).size === 1,
      `[${b}] a move back a refused unit recorded, a tick, a restart, a step that observes it: one id, the payload knowing none (${kept}; ${JSON.stringify(aCalls)})`);
  }
  // with date clocks and a timeline: a move back a refused unit recorded, a tick inside the ranges, then a step that
  // reads the same counter: one report
  {
    const dtGen = await generatedFor(mod, load(
      DATED_SVC.replace("contract Front {", "type H = timeline\ncontract Front {").replace("message Ping", "message Ping\n  message Go\n  message Nope")
        .replace("I ? Ping -> I", "I ? Ping -> I  I ? Go -> K  K ? Nope -> I"),
      DATED_COMP.replace("var d: Day", "var d: Day\n  var h: H").replace("on cli?Ping { d = now(Day) }", "on cli?Ping { d = now(Day)  h = now(H) }  on cli?Go { }  on cli?Nope { }")), "dated-timeline");
    let hv = 20;
    const now = Date.parse("2027-01-02T00:00:00.000Z");
    const mCalls: { breach: string[]; id?: string }[] = [];
    const dm = new mod.D.DurableRuntime(dtGen, { store: backendOf(mod, b).forRun(), generation: 1, clock: () => now, counters: { H: () => hv }, transport: () => {},
      onBreach: (_x, br, _d, id) => { mCalls.push({ breach: [...br], ...(id !== undefined ? { id } : {}) }); } });
    dm.start();
    dm.receive("m", "cli", "Ping", [], { id: "h20", ack: () => {} });
    hv = 15;
    tryIt(() => dm.receiveUnit("m", "cli", [{ msg: "Ping", values: [], id: "p1" }, { msg: "Nope", values: [], id: "q1" }], { ack: () => {} }));
    tryIt(() => dm.tick("m"));
    tryIt(() => dm.receive("m", "cli", "Ping", [], { id: "h15", ack: () => {} }));
    const backs = mCalls.filter((c) => c.breach.some((t) => /moved back by 5, from 20 to 15/.test(t)));
    f.ok(backs.length >= 1 && new Set(backs.map((c) => c.id)).size === 1,
      `[${b}] dates and a timeline: a move back a refused unit recorded, a tick inside the ranges, a step that observes it: one id (${JSON.stringify(mCalls)})`);
  }
  // without onBreach, a host error that escapes a step in place of its answer carries the step's breach (a StepError)
  let tq = 1000, qdown = false;
  const plain = new mod.D.DurableRuntime(gen, { store: backendOf(mod, b).forRun(), generation: 1, clock: () => tq, transport: () => {},
    schedule: () => { if (qdown) throw new Error("the host's scheduler is down"); } });
  plain.start();
  plain.receive("q", "cli", "Go", [], { id: "q1", ack: () => {} });
  tq = 1300; qdown = true;
  const errQ = tryIt(() => plain.receive("q", "cli", "Go", [], { id: "q2", ack: () => {} }));
  f.ok(errQ instanceof mod.R.StepError && errQ.breach.some((s) => /lag/.test(s)) && errQ.cause instanceof Error && /scheduler is down/.test(errQ.cause.message),
    `[${b}] without onBreach, a schedule that throws after a commit with a breach throws a StepError with the breach and the cause (${String(errQ)}; ${JSON.stringify((errQ as { breach?: unknown }).breach)})`);
  // PO11, rule H: an onOccurrences that throws skips no report and replaces no error: after a step that returns, the
  // breach is reported, then its error thrown; after a step that throws, the StepError keeps its cause and carries the
  // callback's error as its host error
  {
    let to = 1000, down = false;
    const rep: string[][] = [];
    const occ = () => { throw new Error("the host's occurrence sink is down"); };
    const r0 = new mod.R.Runtime(gen, { clock: () => to, onOccurrences: occ, onBreach: (_x, br) => { rep.push([...br]); },
      schedule: () => { if (down) throw new Error("the host's scheduler is down"); } });
    r0.receive("o", "cli", "Go", [], { id: "o1" });
    to = 1300;
    const e1 = tryIt(() => r0.receive("o", "cli", "Go", [], { id: "o2" }));
    f.ok(rep.length === 1 && rep[0].some((t) => /lag/.test(t)) && e1 instanceof Error && /occurrence sink/.test(e1.message),
      `[${b}] an onOccurrences that throws after a step: the breach is reported, then the error thrown (${JSON.stringify(rep)}; ${String(e1)})`);
    // both throw: both are called, and the first error is the one thrown
    let tb = 1000, bcalls = 0;
    const rb = new mod.R.Runtime(gen, { clock: () => tb, onOccurrences: occ, onBreach: () => { bcalls++; throw new Error("the host's breach sink is down"); } });
    rb.receive("ob", "cli", "Go", [], { id: "b1" });
    tb = 1300;
    const eb = tryIt(() => rb.receive("ob", "cli", "Go", [], { id: "b2" }));
    f.ok(bcalls === 1 && eb instanceof Error && /occurrence sink/.test(eb.message),
      `[${b}] an onOccurrences and an onBreach that both throw after a step: both are called, the first error thrown (${bcalls}; ${String(eb)})`);
    const r1 = new mod.R.Runtime(gen, { clock: () => to, onOccurrences: occ, onBreach: (_x, br) => { rep.push([...br]); },
      schedule: () => { if (down) throw new Error("the host's scheduler is down"); } });
    to = 1000;
    r1.receive("p", "cli", "Go", [], { id: "p1" });
    to = 1300; down = true;
    const e2 = tryIt(() => r1.receive("p", "cli", "Go", [], { id: "p2" })) as RtT.StepError | undefined;
    f.ok(rep.length === 2 && e2 instanceof mod.R.StepError && e2.cause instanceof Error && /scheduler is down/.test(e2.cause.message) && e2.hookFailed === true && /occurrence sink/.test(String((e2.hookError as Error)?.message)),
      `[${b}] an onOccurrences that throws after a step that throws: the breach is reported, the StepError keeps its cause and carries the callback's error (${JSON.stringify(rep)}; ${String(e2)}; ${String(e2?.hookError)})`);
  }
  // PO11: a timer's step refused for a violation whose onViolation throws: its StepError carries the id of the
  // observation commit that recorded its breach, the id onBreach got with it; and `commitOf` gives an answer's commit
  {
    const violGen = await generatedFor(mod, load(VIOL_SVC, VIOL_COMP), "viol");
    let tv = 1000;
    const got: (string | undefined)[] = [];
    const timers: RtT.Scheduled[] = [];
    const rv = new mod.D.DurableRuntime(violGen, { store: backendOf(mod, b).forRun(), generation: 1, clock: () => tv, transport: () => {},
      onBreach: (_x, _br, _d, id) => { got.push(id); }, schedule: (t) => { timers.push(t); },
      onViolation: () => { throw new Error("the host's violation sink is down"); } });
    rv.start();
    const dv = rv.receive("v", "cli", "Go", [], { id: "v1", ack: () => {} });
    const cv = rv.commitOf(dv);
    f.ok(typeof cv === "string" && cv.length > 0, `[${b}] commitOf gives the id of the commit that recorded an answer's step (${cv})`);
    tv = 1300;
    const tm = timers.find((t) => "timer" in t && t.timer === "T");
    const ev = tm ? tryIt(() => rv.fire("v", "T", tm.generation)) : new Error("no timer scheduled");
    f.ok(ev instanceof mod.R.StepError && ev.breach.some((t) => /lag/.test(t)) && got.length === 1 && got[0] !== undefined && ev.id === got[0],
      `[${b}] a refused timer step's StepError carries its observation commit's id, the one onBreach got (${String(ev)}; ${(ev as { id?: string } | undefined)?.id}; ${JSON.stringify(got)})`);
  }
  // a restart whose host callbacks throw (each report, each schedule, each hand-off) recovers every instance all the same: each
  // pending breach is reported, every one of an instance too, each timer scheduled, each head unit handed again; then the first error is thrown
  const beR = backendOf(mod, b);
  let tr = 1000;
  const prev = new mod.D.DurableRuntime(sendGen, { store: beR.forRun(), generation: 1, clock: () => tr, transport: () => {} });
  prev.start();
  // (two breaches of each instance stay pending: a report that throws cuts neither the other instance nor the second one)
  for (const n of [1, 2]) {
    for (const x of ["ra", "rb"]) prev.receive(x, "cli", "Go", [], { id: `${x}g${n}`, ack: () => {} });
    tr += 300;
    for (const x of ["ra", "rb"]) prev.receive(x, "cli", "Beat", [], { id: `${x}b${n}`, ack: () => {} });
  }
  const reported: string[] = [], scheduled: string[] = [], again: string[] = [];
  // (its receivers ignore copies, EA4: the units handed again are not counted, so the reports are the pending breaches)
  const next = new mod.D.DurableRuntime(sendGen, { store: beR.forRun(), generation: 2, clock: () => tr, copies: () => false, transport: (h) => { again.push(h.entity); throw new Error("the host's transport is down"); },
    onBreach: (x) => { reported.push(x); throw new Error("the host's breach sink is down"); },
    schedule: (t) => { scheduled.push(t.entity); throw new Error("the host's scheduler is down"); } });
  const errR = tryIt(() => next.start());
  f.ok(errR instanceof Error && /scheduler is down/.test(errR.message) && reported.join() === "ra,ra,rb,rb" && scheduled.length === 2 && ["ra", "rb"].every((x) => again.includes(x)),
    `[${b}] a restart whose reports and schedules throw recovers every instance, then throws the first error (${String(errR)}; reported ${reported.join(",")}; scheduled ${scheduled.join(",")}; handed ${again.join(",")})`);
}

// ---------------------------------------------------------------------------------------------------------------
// PO11 (i): the instance the observation commit of a refused unit holds (`Runtime.observed`), field by field

/** where each field of that instance comes from: the instance before the unit (or, on an entity with none, the initial
 *  one, as the unit's attempt created it), the attempt (what it observed of the world), either (a field no entry
 *  changes), or, for the responses reported late, both: of the entries before the unit and the attempt's, those of a
 *  response that the instance before the unit owes. Every field of `InstanceData` and of `State` is here: a new one has to be added, or the check fails (and the
 *  types do not match) */
type From = "before" | "attempt" | "fixed" | "owed";
const KEPT_OF_REFUSED: Record<Exclude<keyof RtT.InstanceData, "state">, From> = {
  inflight: "before", seen: "before", exch: "before", gen: "before", due: "before", late: "owed", lagged: "before",
  peer: "before", replies: "before", dropped: "before", rules: "fixed",
  origin: "attempt", outside: "attempt", tz: "attempt", obs: "attempt",
};
const KEPT_OF_REFUSED_STATE: Record<Exclude<keyof RtT.InstanceData["state"], "tl">, From> & { "tl.h": From; "tl.r": From; "tl.z": From } = {
  v: "before", mv: "before", co: "before", last: "before", mon: "before", goal: "before", cv: "before",
  dd: "before", px: "before", now: "before", tm: "before", tc: "before", dk: "before",
  "tl.h": "attempt", "tl.r": "attempt",
  // the queues to the component are empty between entries, and no entry moves the peers' protocol states or spends a
  // fault budget (durable-l0.md, I1 and I2); an instance keeps its key, and the zones of a timeline are the checker's
  ci: "fixed", ev: "fixed", fb: "fixed", ik: "fixed", "tl.z": "fixed",
};
/** what the watch of the refused units found wrong, and the fields it saw the attempt of one change; null: not watching */
let refusedUnits: { wrong: string[]; changed: Set<string>; kept: number } | null = null;
const watchedUnits = new WeakSet<object>();
/** compares the instance of each refused unit's observation commit, of any runtime of `mod`, with the two it comes from */
function watchRefusedUnits(mod: Mod): void {
  type Inst = Record<string, unknown>;
  const P = mod.R.Runtime.prototype as unknown as Record<string, (...a: unknown[]) => unknown> & { exportInstance(x: string): Inst | null };
  if (watchedUnits.has(P)) return;
  watchedUnits.add(P);
  // the initial instance of an entity, as it was made
  const made = new WeakMap<object, Map<string, Inst>>();
  const { instance, observed } = P;
  P.instance = function (this: { instances: Map<string, unknown> } & typeof P, ...a: unknown[]) {
    const fresh = refusedUnits !== null && !this.instances.has(a[0] as string);
    const r = instance.apply(this, a);
    if (fresh) { let m = made.get(this); if (!m) made.set(this, (m = new Map())); m.set(a[0] as string, this.exportInstance(a[0] as string)!); }
    return r;
  };
  P.observed = function (this: typeof P, ...a: unknown[]) {
    const r = observed.apply(this, a) as Inst | null, w = refusedUnits;
    if (!w) return r;
    const [x, before] = a as [string, Inst | null];
    const attempt = this.exportInstance(x), base = before ?? made.get(this)?.get(x) ?? null;
    if (!attempt || !base) { if (r !== before) w.wrong.push("a refused unit whose attempt made no instance commits one"); return r; }
    const flat = (d: Inst) => {
      const { state, ...rest } = d, { tl, ...s } = state as Inst;
      return new Map<string, unknown>([...Object.entries(rest), ...Object.entries(s).map(([k, v]) => [`state.${k}`, v] as [string, unknown]), ...Object.entries((tl ?? {}) as Inst).map(([k, v]) => [`state.tl.${k}`, v] as [string, unknown])]);
    };
    const props = (this as unknown as { sem: { service: { properties: { name: string }[] } } }).sem.service.properties;
    const [B, A, C] = [base, attempt, r ?? base].map(flat), text = (v: unknown) => JSON.stringify(v ?? null);
    if (r !== before) w.kept++;
    for (const k of new Set([...B.keys(), ...A.keys(), ...C.keys()])) {
      const from = k.startsWith("state.") ? (KEPT_OF_REFUSED_STATE as Record<string, From>)[k.slice(6)] : (KEPT_OF_REFUSED as Record<string, From>)[k];
      if (!from) { w.wrong.push(`the field '${k}' is in no list: say whether a refused unit's commit keeps it`); continue; }
      const moved = text(A.get(k)) !== text(B.get(k));
      if (moved) w.changed.add(k);
      if (from === "fixed" && moved) w.wrong.push(`the field '${k}', which no entry changes, was changed by a refused unit: ${text(B.get(k))} to ${text(A.get(k))}`);
      // (a unit that commits nothing found nothing: only the counts of its observations go)
      if (r === before && k === "obs") continue;
      // (the trigger's instant of each timed property that owes a response, read from the state itself)
      const owed = ((base.state as Inst).tc as (number | null)[][] | undefined ?? []).map((t, j) => `${props[j].name}|${t?.[0]}`);
      const want = from === "attempt" ? A.get(k) : from === "owed" ? [...new Set([B, A].flatMap((x) => x.get(k) as string[]))].filter((e) => owed.includes(e)) : B.get(k);
      if (text(C.get(k)) !== text(want)) w.wrong.push(`a refused unit's commit holds '${k}' = ${text(C.get(k))}, not ${from === "owed" ? "the entries, of before the unit and of its attempt, of the responses owed there, " : from === "attempt" ? "its attempt's " : before ? "the one before the unit, " : "the initial one, "}${text(want)}`);
    }
    return r;
  };
}

/** every feature of a component that leaves something in the instance: a port with `dedup`, a queue, an exchange and a keyed
 *  port from it, a pure external's answers, a timed property, a goal, date clocks in a named zone, a timeline, a timer */
const KEPT_SVC = `
type Day = date 1d in @2027-01-01 .. @2027-01-04 zone Europe/Rome
type H = timeline back 6 max 4
type K = opaque
contract Front {
  message Ping(r: K)
  message Ask
  message Ans
  message Go
  message Nope
  message Echo
  message Pong
  queue 4
  protocol { initial I  I ? Ping -> I  I ? Echo -> E  E ! Pong -> I  I ? Ask -> W  W ? Ping -> W  W ! Ans -> I  I ? Go -> G  W ? Go -> G  G ? Nope -> I }
}
contract Log {
  message Put
  queue 4
  protocol { initial I  I ? Put -> I }
}
contract Bank {
  key exchange
  message Debit
  message Ok
  protocol { initial Idle  Idle ? Debit -> Wait  Wait ! Ok -> End }
}
contract Side {
  key k: K
  message Req
  message Ok
  protocol { initial Idle  Idle ? Req -> Busy  Busy ! Ok -> Done }
}
service S {
  tz ${tzRelease()}
  provides cli: Front dedup
  requires log: Log
  requires bank: Bank
  provides side: Side max 2
  external pure ok(r: K): bool
  time { timer lag 10ms }
  property answered: after cli?Ask respond cli!Ans within 100ms
  goal asked: reach cli?Ask
}
`;
const KEPT_COMP = `
component C for S {
  var d: Day
  var h: H
  var a: K
  var owed: bool = false
  var asked: bool = false
  timer T
  on cli?Ping(r) {
    d = now(Day)
    h = now(H)
    a = r
    if ok(r) { send log!Put }
    if not asked { asked = true  send bank!Debit }
    start T after 100ms
  }
  on cli?Echo { send cli!Pong }
  on cli?Ask { owed = true }
  on cli?Go { owed = false }
  on cli?Nope { }
  on bank?Ok { asked = false }
  on side[c]?Req { }
  on T { if owed { owed = false  send cli!Ans } }
}
`;

/** PO11 (i): what the observation commit of a refused unit holds, on every kind of refusal and of observation, and what
 *  the entries after it find */
async function refusedUnitsKeep(mod: Mod, f: Fails, b: Backend): Promise<void> {
  const tryIt = (fn: () => unknown) => { try { return fn(); } catch (e) { return e; } };
  type Dr = InstanceType<Mod["D"]["DurableRuntime"]>;
  const unit = (d: Dr, x: string, n: string, msgs: (string | [string, ...unknown[]])[], port = "cli", key?: string) =>
    tryIt(() => d.receiveUnit(x, port, msgs.map((m, i) => ({ msg: typeof m === "string" ? m : m[0], values: typeof m === "string" ? [] : m.slice(1), id: n + i })), { ...(key !== undefined ? { key } : {}), ack: () => {} }).outcome);
  const at = Date.parse("2027-01-02T00:00:00.000Z"), DAY_MS = 86_400_000;
  // field by field
  {
    const g = await generatedFor(mod, load(KEPT_SVC, KEPT_COMP), "kept");
    watchRefusedUnits(mod);
    const w = refusedUnits = { wrong: [], changed: new Set<string>(), kept: 0 };
    const real = Intl.DateTimeFormat.prototype.formatToParts;
    let off = 0, now = at, hv = 100, n = 0, step = 0;
    Intl.DateTimeFormat.prototype.formatToParts = function (this: Intl.DateTimeFormat, d?: Date | number) { return real.call(this, Number(d) + off); } as typeof real;
    const got: unknown[] = [];
    try {
      const d = new mod.D.DurableRuntime(g, { store: backendOf(mod, b).forRun(), generation: 1, clock: () => { const t = now; now += step; return t; }, counters: { H: () => hv++ }, transport: () => {}, externals: { ok: () => true }, recordHorizon: 1, onViolation: () => {} });
      d.start();
      const refuse = (x: string, msgs: Parameters<typeof unit>[3], port?: string, key?: string) => { got.push(unit(d, x, `u${++n}`, msgs, port, key)); };
      const take = (x: string, msg: string, ...values: unknown[]) => { got.push(tryIt(() => d.receive(x, "cli", msg, values, { id: `s${++n}`, ack: () => {} }).outcome)); };
      // on an entity with no stored instance, then on the initial one the first commit stored, then on one with a past
      step = 7;
      for (let k = 0; k < 2; k++) refuse("a", [["Ping", "#a"], ["Ping", "#b"], "Echo", "Nope"]);
      take("a", "Ping", "#c"); take("a", "Echo");
      refuse("a", ["Ask", "Nope"]);
      // past the timer's lag and the bound of a response owed
      take("a", "Ask"); now += 300;
      refuse("a", [["Ping", "#d"], "Nope"]);
      // the counter back, the next day
      hv -= 4; now += DAY_MS; refuse("a", [["Ping", "#e"], "Nope"]);
      // a conversation of a keyed port
      refuse("a", ["Req", "Req"], "side", "#k");
      // the host's tz data, then the end of the ranges
      off = 3_600_000; refuse("a", ["Go", ["Ping", "#f"]]);
      now += 9 * DAY_MS; refuse("a", ["Go", ["Ping", "#g"]]);
    } finally { Intl.DateTimeFormat.prototype.formatToParts = real; refusedUnits = null; }
    f.ok(got.join() === "refused,refused,received,received,refused,received,refused,refused,refused,refused,refused", `[${b}] the entries of the check of a refused unit's instance end as it means them to (${got.join()})`);
    f.ok(!w.wrong.length, `[${b}] the instance of a refused unit's commit: ${w.wrong.slice(0, 4).join("; ")}`);
    const all = [...Object.entries(KEPT_OF_REFUSED), ...Object.entries(KEPT_OF_REFUSED_STATE).map(([k, v]) => [`state.${k}`, v])];
    const still = all.filter(([k, v]) => v !== "fixed" && !w.changed.has(k)).map(([k]) => k);
    f.ok(w.kept === 8 && !still.length, `[${b}] the check of a refused unit's instance has no attempt that changes ${still.join(", ") || "nothing"} (${w.kept} commits)`);
  }
  // and by what the entries after it find
  const FRONT = "contract Front {\n  message Ping\n  message Arm\n  message Go\n  message Nope\n  protocol { initial I  I ? Ping -> I  I ? Arm -> I  I ? Go -> K  K ? Nope -> I }\n}\n";
  /** a run of a service on a store of its own: `go` steps, `bad` is a unit of these messages and one the protocol refuses */
  const runOf = (g: Generated, o: Partial<ConstructorParameters<Mod["D"]["DurableRuntime"]>[1]>) => {
    const got: { text: string; id?: string }[] = [], due: RtT.Scheduled[] = [];
    const d = new mod.D.DurableRuntime(g, { store: backendOf(mod, b).forRun(), generation: 1, transport: () => {}, schedule: (t) => { due.push(t); }, ...o,
      onBreach: (_x, br, _d, id) => { for (const text of br) got.push({ text, ...(id !== undefined ? { id } : {}) }); } });
    d.start();
    let n = 0;
    return { d, got, due, go: (msg: string, x = "e") => tryIt(() => d.receive(x, "cli", msg, [], { id: `s${++n}`, ack: () => {} }).outcome), bad: (...msgs: string[]) => unit(d, "e", `u${++n}`, [...msgs, "Nope"]) };
  };
  // the time of a member taken is not the instance's: an entry between the reading that made it and the member's instant is taken
  {
    const g = await generatedFor(mod, load(`type H = timeline\n${FRONT}service S {\n  provides cli: Front\n  time { timer lag 10ms }\n}\n`,
      "component C for S {\n  var h: H\n  timer T\n  on cli?Ping { h = now(H) }\n  on cli?Arm { start T after 100ms }\n  on cli?Go { }\n  on cli?Nope { }\n  on T { }\n}\n"), "kept-timer");
    for (const stored of [false, true]) {
      let reads: number[] = [1000], hv = 1;
      const r = runOf(g, { clock: () => (reads.length > 1 ? reads.shift()! : reads[0]), counters: { H: () => hv } });
      if (stored) r.go("Ping");
      hv = 2; reads = stored ? [5000] : [1000, 5000];
      const u = r.bad("Ping"), kept = r.d.payload("e")?.inst?.state.now;
      reads = [3000];
      const s = r.go("Ping");
      f.ok(u === "refused" && kept === 1000 && s === "received", `[${b}] a unit refused at 5000 on ${stored ? "an instance of 1000" : "a new entity, made at 1000"}: the instance kept is of 1000, and a step at 3000 is taken (${String(u)}; ${kept}; ${String(s)})`);
    }
    // a timer the unit armed again is the one armed before it: it fires with that generation
    let now = 1000, hv = 1;
    const r = runOf(g, { clock: () => now, counters: { H: () => hv } });
    r.go("Arm");
    const t = r.due.at(-1);
    now = 1050; hv = 2;
    const u = r.bad("Arm");
    now = 1100;
    const fired = tryIt(() => r.d.fire("e", "T", t!.generation).outcome);
    f.ok(u === "refused" && fired === "received" && !r.got.length, `[${b}] a timer armed, a refused unit that arms it again and reads the counter forward: the timer fires when it is due (${String(u)}; ${String(fired)}; ${JSON.stringify(r.got)})`);
  }
  // the moves back a refused unit spent are spent
  {
    const g = await generatedFor(mod, load(`type H = timeline back 6 max 1\n${FRONT}service S { provides cli: Front }\n`,
      "component C for S {\n  var h: H\n  on cli?Ping { h = now(H) }\n  on cli?Arm { }\n  on cli?Go { }\n  on cli?Nope { }\n}\n"), "kept-budget");
    let hv = 20;
    const r = runOf(g, { counters: { H: () => hv } });
    r.go("Ping"); hv = 15;
    const u = r.bad("Ping"), first = r.got.length;
    hv = 14; r.go("Ping");
    f.ok(u === "refused" && first === 0 && r.got.length === 1 && /moved back from 15 to 14, more than the 1 time\(s\) of 'back 6 max 1'/.test(r.got[0].text),
      `[${b}] 'back 6 max 1', the one move back spent by a refused unit: the next one is a breach (${String(u)}; ${first}; ${JSON.stringify(r.got)})`);
  }
  // a unit refused because its member is deferred keeps the counter it read
  {
    const g = await generatedFor(mod, load("type H = timeline\ntype K = opaque\ncontract Front {\n  message Ping\n  protocol { initial I  I ? Ping -> I }\n}\ncontract Side {\n  key k: K\n  message Req\n  message Ok\n  protocol { initial Idle  Idle ? Req -> Busy  Busy ! Ok -> Done }\n}\nservice S {\n  provides cli: Front\n  provides side: Side max 1\n}\n",
      "component C for S {\n  var h: H\n  on cli?Ping { h = now(H) }\n  on side[c]?Req { send side[c]!Ok }\n}\n"), "kept-deferral");
    let hv = 20;
    const r = runOf(g, { counters: { H: () => hv } });
    for (const k of ["#a", "#b"]) r.d.receive("e", "side", "Req", [], { id: k, key: k, ack: () => {} });
    hv = 30;
    const a = tryIt(() => r.d.receiveUnit("e", "side", [{ msg: "Req", values: [], id: "z" }], { key: "#z", ack: () => {} })) as DurT.UnitAnswer;
    hv = 25; r.go("Ping");
    f.ok(a.outcome === "refused" && a.deliveries?.at(-1)?.outcome === "deferred" && r.got.length === 1 && /moved back by 5, from 30 to 25/.test(r.got[0].text),
      `[${b}] a counter read by a unit whose member is deferred, then a lower one: a move back from what the unit read (${JSON.stringify(a)}; ${JSON.stringify(r.got)})`);
  }
  // the episodes of two zones, begun in one refused unit, are both going on
  {
    const ty = (n: string, z: string) => `type ${n} = date 1h in @2027-01-02T00:00 .. @2027-01-03T00:00 zone ${z}\n`;
    const g = await generatedFor(mod, load(`${ty("A", "Europe/Rome")}${ty("B", "Europe/Paris")}${FRONT}service S {\n  tz ${tzRelease()}\n  provides cli: Front\n}\n`,
      "component C for S {\n  var a: A\n  var b: B\n  on cli?Ping { a = now(A)  b = now(B) }\n  on cli?Arm { }\n  on cli?Go { }\n  on cli?Nope { }\n}\n"), "kept-zones");
    const real = Intl.DateTimeFormat.prototype.formatToParts;
    Intl.DateTimeFormat.prototype.formatToParts = function (this: Intl.DateTimeFormat, d?: Date | number) { return real.call(this, Number(d) + 3_600_000); } as typeof real;
    try {
      const r = runOf(g, { clock: () => at + 10 * 3_600_000 }), u = r.bad("Ping"), first = r.got.length;
      r.go("Ping"); r.d.tick("e");
      f.ok(u === "refused" && first === 2 && r.got.length === 2 && ["Rome", "Paris"].every((z) => r.got.some((x) => x.text.includes(`gives Europe/${z} `))),
        `[${b}] two zones that differ from the host in one refused unit: each reported once, not again by a step and a tick (${String(u)}; ${JSON.stringify(r.got)})`);
    } finally { Intl.DateTimeFormat.prototype.formatToParts = real; }
  }
  // a tick at a clock that went back is refused with nothing observed: the disagreement of the host's tz data is found, and
  // reported, by the next entry
  {
    const g = await generatedFor(mod, load(`type A = date 1h in @2027-01-02T00:00 .. @2027-01-03T00:00 zone Europe/Rome\n${FRONT}service S {\n  tz ${tzRelease()}\n  provides cli: Front\n}\n`,
      "component C for S {\n  var a: A\n  on cli?Ping { a = now(A) }\n  on cli?Arm { }\n  on cli?Go { }\n  on cli?Nope { }\n}\n"), "kept-back");
    const real = Intl.DateTimeFormat.prototype.formatToParts;
    let off = 0, now = at + 10 * 3_600_000;
    Intl.DateTimeFormat.prototype.formatToParts = function (this: Intl.DateTimeFormat, d?: Date | number) { return real.call(this, Number(d) + off); } as typeof real;
    try {
      const r = runOf(g, { clock: () => now });
      r.go("Ping"); off = 3_600_000; now -= 1000;
      const e = tryIt(() => r.d.tick("e")), none = r.got.length;
      now += 2000; r.go("Ping"); r.go("Ping");
      f.ok(e instanceof Error && !(e instanceof mod.R.StepError) && /clock went back/.test(e.message) && none === 0 && r.got.length === 1 && /gives Europe\/Rome /.test(r.got[0].text), `[${b}] a tick at a clock that went back observes nothing: what the host's tz data differs in is reported once, by the next step (${String(e)}; ${none}; ${JSON.stringify(r.got)})`);
    } finally { Intl.DateTimeFormat.prototype.formatToParts = real; }
  }
  // a tick before the ranges of the date clocks, the clock below the instance's instant: no time passes, so nothing is compared
  // with that instant. The clock's reading outside the ranges is told, once, and the instant stays, so a step below it is refused
  {
    const g = await generatedFor(mod, load(`type A = date 1h in @2027-01-02T00:00 .. @2027-01-03T00:00 zone Europe/Rome\n${FRONT}service S {\n  tz ${tzRelease()}\n  provides cli: Front\n}\n`,
      "component C for S {\n  var a: A\n  on cli?Ping { a = now(A) }\n  on cli?Arm { }\n  on cli?Go { }\n  on cli?Nope { }\n}\n"), "kept-before");
    const last = at + 10 * 3_600_000;
    let now = last;
    const r = runOf(g, { clock: () => now });
    r.go("Ping"); now = at - 48 * 3_600_000;
    const e = tryIt(() => { r.d.tick("e"); r.d.tick("e"); }), stays = r.d.payload("e")?.inst?.state.now === last;
    now = last - 1000;
    const step = tryIt(() => { r.d.receive("e", "cli", "Ping", []); });
    f.ok(e === undefined && stays && r.got.length === 1 && /^outside_date_range/.test(r.got[0].text) && /clock went back/.test(String(step)),
      `[${b}] a tick before the ranges of the date clocks: outside_date_range told once, the instant as it was, and a step below it refused (${String(e)}; ${stays}; ${JSON.stringify(r.got)}; ${String(step)})`);
  }
  // a response owed past its bound is reported once over the retries of a refused unit, whatever else they observe; that
  // of a trigger inside the unit goes with it (OP-10 of durable-proof.md)
  {
    const g = await generatedFor(mod, load("contract Front {\n  message Ask\n  message Ping\n  message Say\n  message Nope\n  message Ans\n  queue 4\n  protocol { initial I  I ? Ask -> W  W ? Ping -> W  W ? Say -> S  S ! Ans -> I  I ? Nope -> I  W ! Ans -> I }\n}\nservice S {\n  provides cli: Front\n  time { timer lag 10s }\n  property answered: after cli?Ask respond cli!Ans within 100ms\n}\n",
      "component C for S {\n  on cli?Ask { }\n  on cli?Ping { }\n  on cli?Say { send cli!Ans }\n  on cli?Nope { }\n}\n"), "kept-late");
    const start = (store = backendOf(mod, b).forRun(), generation = 1) => {
      let reads = [1000];
      const late: string[] = [], r = runOf(g, { store, generation, clock: () => (reads.length > 1 ? reads.shift()! : reads[0]), onViolation: (_x, v) => { if (/no response within/.test(v.message ?? "")) late.push(v.property!); } });
      return { r, store, late, at: (...x: number[]) => { reads = x; }, ledger: () => r.d.payload("e")?.inst?.late.join() ?? "none" };
    };
    const one = start();
    const asked = one.r.go("Ask");
    one.at(1200);
    const u = [1, 2, 3].map(() => one.r.bad("Ping")), kept = one.ledger();
    f.ok(asked === "received" && u.join() === "refused,refused,refused" && one.late.length === 1 && kept === "answered|1000", `[${b}] a response owed past its bound, a unit refused three times: reported once, by a commit of the first (${String(asked)}; ${u.join()}; ${one.late.length}; ${kept})`);
    // a later run, over the same store
    const two = start(one.store, 2);
    two.at(1300);
    const v = [two.r.bad("Ping"), two.r.go("Ping")];
    f.ok(v.join() === "refused,received" && !two.late.length, `[${b}] and not again by the next run, in a refused unit and in a step (${v.join()}; ${two.late.length})`);
    // answered, asked again: another response
    two.at(1400); two.r.go("Say"); two.r.go("Ask"); two.at(1600);
    const w = [two.r.bad("Ping"), two.r.bad("Ping")];
    f.ok(w.join() === "refused,refused" && two.late.length === 1 && two.ledger() === "answered|1400", `[${b}] the response to the next message is another one, reported once (${w.join()}; ${two.late.length}; ${two.ledger()})`);
    // a trigger inside the unit, on a new entity: nothing of it is kept
    const three = start();
    three.at(1000, 1000, 1200);
    const x = three.r.bad("Ask", "Ping"), none = three.ledger();
    f.ok(x === "refused" && three.late.length === 1 && none === "none", `[${b}] a response of a trigger inside a refused unit is not in the ledger (${String(x)}; ${three.late.length}; ${none})`);
    // and one inside a unit that answers the response owed before it: the ledger holds neither, and the one owed is reported
    const four = start();
    four.r.go("Ask"); four.at(1050, 1060, 1300);
    const y = four.r.bad("Say", "Ask", "Ping"), inside = four.late.length, l4 = four.ledger();
    four.at(1310); four.r.go("Ping");
    f.ok(y === "refused" && inside === 1 && l4 === "" && four.late.length === 2 && four.ledger() === "answered|1000", `[${b}] a unit that answers the response owed, asks again and is refused: the one owed before it is reported by the next step (${String(y)}; ${inside}; '${l4}'; ${four.late.length}; ${four.ledger()})`);
  }
  // the ledger of the responses reported late holds what is owed (OP-11): each is reported once, however many there are
  {
    const g = await generatedFor(mod, load("contract Front {\n  message Ask\n  message Ping\n  message Say\n  message Nope\n  message Ans\n  queue 4\n  protocol { initial I  I ? Ask -> W  W ? Ping -> W  W ? Say -> S  S ! Ans -> I  I ? Nope -> I  W ! Ans -> I }\n}\nservice S {\n  provides cli: Front\n  time { timer lag 10s }\n  property answered: after cli?Ask respond cli!Ans within 100ms\n}\n",
      "component C for S {\n  on cli?Ask { }\n  on cli?Ping { }\n  on cli?Say { send cli!Ans }\n  on cli?Nope { }\n}\n"), "kept-late-long");
    let now = 1000;
    const late: number[] = [], onViolation = (_x: string, v: { message?: string }) => { if (/no response within/.test(v.message ?? "")) late.push(now); };
    // a unit that finds the response late, then answers it, and is refused: the report is kept, though the attempt dropped it
    const r = runOf(g, { clock: () => now, onViolation }), size = () => r.d.payload("e")?.inst?.late.length ?? -1;
    r.go("Ask"); now = 1200;
    const u = [1, 2, 3].map(() => r.bad("Ping", "Say", "Ping"));
    f.ok(u.join() === "refused,refused,refused" && late.length === 1 && size() === 1, `[${b}] a refused unit that reports a response late and then answers it, three times: reported once (${u.join()}; ${late.length}; ${size()})`);
    r.go("Ping"); r.go("Say");
    f.ok(late.length === 1 && size() === 0, `[${b}] and not by the step after it; answered, it leaves the ledger (${late.length}; ${size()})`);
    // a long run, of the durable runtime and of the 0.1 one: one report for each late response, and the ledger bounded
    const inProcess = new mod.R.Runtime(g, { clock: () => now, onViolation, output: () => {} });
    for (const [what, go, len] of [["the durable runtime", r.go, size],
      ["the 0.1 runtime", (m: string) => inProcess.receive("e", "cli", m, []).outcome, () => inProcess.exportInstance("e")!.late.length]] as [string, (m: string) => unknown, () => number][]) {
      late.length = 0;
      let most = 0, wrong = 0;
      for (let k = 1; k <= 40; k++) {
        // (the clock stands still between a trigger, its answer and the next trigger: two triggers of one instant)
        for (const m of ["Ask", "Say", "Ask"]) if (go(m) !== "received") wrong++;
        now += 101;
        for (const m of ["Ping", "Ping"]) if (go(m) !== "received") wrong++;
        if (go("Nope") !== "rejected") wrong++;
        if (late.length !== k) wrong++;
        most = Math.max(most, len());
        if (go("Say") !== "received" || len() !== 0) wrong++;
        now += 5;
      }
      f.ok(!wrong && late.length === 40 && most === 1, `[${b}] ${what}: 40 late responses, each reported once, and a ledger of at most one entry (${wrong} wrong; ${late.length}; ${most})`);
    }
    // an instance written before the rule, with entries of responses answered long ago: they hide nothing, and leave
    late.length = 0;
    inProcess.receive("e", "cli", "Ask", []);
    const asked = now, old = { ...inProcess.exportInstance("e")!, late: ["answered|1", "answered|2"] };
    now += 200;
    inProcess.importInstance("e", old);
    inProcess.receive("e", "cli", "Ping", []);
    const stepped = inProcess.exportInstance("e")!.late.join();
    inProcess.importInstance("e", { ...old, late: ["answered|1"] });
    inProcess.receive("e", "cli", "Ping", []);
    const kept = inProcess.observed("e", { ...old, late: ["answered|1"] }, [])?.late.join();
    inProcess.importInstance("e", old); inProcess.tick("e");
    const ticked = inProcess.exportInstance("e")!.late.length;
    f.ok(late.length === 2 && stepped === `answered|${asked}` && kept === stepped && ticked === 0, `[${b}] an instance with entries of answered responses: the one owed is reported, and a step, a refused unit and a tick drop them (${late.length}; ${stepped}; ${kept}; ${ticked})`);
  }
  // the ledger at every kind of entry (po11-proof.md, section 9): an entry means that the response was reported, so a run
  // without `onViolation` adds none and the next run that has it reports; and what is owed stays in it, whatever the entry
  {
    const service = (two: boolean) => `contract Front {\n  message Ask\n  message Ping\n  message Arm\n  message Bad\n  message Nope\n  message Say\n  message Ans\n  queue 4\n  protocol { initial I  I ? Ask -> W  W ? Ping -> W  W ? Arm -> W  W ? Bad -> W  W ? Say -> S  S ! Ans -> I  I ? Nope -> I }\n}\nservice S {\n  provides cli: Front\n  time { timer lag 10s }\n  property first: after cli?Ask respond cli!Ans within 100ms\n${two ? "  property second: after cli?Ask respond cli!Ans within 150ms\n" : ""}}\n`;
    const comp = "component C for S {\n  timer T\n  on cli?Ask { }\n  on cli?Ping { }\n  on cli?Arm { start T after 10ms }\n  on cli?Bad { send cli!Ans }\n  on cli?Nope { }\n  on cli?Say { send cli!Ans }\n  on T { }\n}\n";
    const g = await generatedFor(mod, load(service(false), comp), "late-entries"), g2 = await generatedFor(mod, load(service(true), comp), "late-two");
    let now = 1000;
    const late: string[] = [], onViolation = (_x: string, v: { property?: string; message?: string }) => { if (/no response within/.test(v.message ?? "")) late.push(v.property!); };
    const start = (gen: Generated, store = backendOf(mod, b).forRun(), generation = 1, hook = true, transport: (h: DurT.HandOff) => void = () => {}) => {
      const r = runOf(gen, { store, generation, clock: () => now, transport, ...(hook ? { onViolation } : {}) });
      return { ...r, store, ledger: () => r.d.payload("e")?.inst?.late.join() ?? "none" };
    };
    const took = () => late.splice(0).join();
    for (const [how, act, want] of [["a step", (r: ReturnType<typeof start>) => r.go("Ping"), "received"], ["a step refused alone", (r: ReturnType<typeof start>) => r.go("Bad"), "violation"], ["a refused unit", (r: ReturnType<typeof start>) => r.bad("Ping"), "refused"],
      ["a tick", (r: ReturnType<typeof start>) => tryIt(() => r.d.tick("e").late.join()), "first"]] as const) {
      now = 1000; late.length = 0;
      const one = start(g, undefined, 1, false);
      one.go("Ask"); now = 1200;
      const got = [act(one), act(one)].join(), left = one.ledger();
      const two = start(g, one.store, 2);
      two.go("Ping"); two.go("Ping"); two.bad("Ping");
      const told = took();
      f.ok(got === `${want},${want}` && left === "" && told === "first", `[${b}] a response found late by ${how} of a run without onViolation: the next run, which has it, reports it once (${got}; ${left}; ${told})`);
      // the same instance, exported by a 0.1 runtime without the hook (which has no units)
      if (how === "a refused unit") continue;
      now = 1000;
      const a = new mod.R.Runtime(g, { clock: () => now, output: () => {} }), c = new mod.R.Runtime(g, { clock: () => now, output: () => {}, onViolation });
      a.receive("e", "cli", "Ask", []); now = 1200;
      if (how === "a tick") a.tick("e"); else a.receive("e", "cli", how === "a step" ? "Ping" : "Bad", []);
      c.importInstance("e", a.exportInstance("e"));
      for (const m of ["Ping", "Ping"]) c.receive("e", "cli", m, []);
      const told2 = took();
      f.ok(told2 === "first", `[${b}] ${how} of a 0.1 runtime without onViolation, then a runtime that has it: reported once (${told2})`);
    }
    // a tick, a timer's step and a step refused alone keep the entry of what is owed
    now = 1000;
    const r = start(g);
    r.go("Ask"); now = 1200;
    const bad = [1, 2, 3].map(() => r.go("Bad")).join(), alone = took();
    f.ok(bad === "violation,violation,violation" && alone === "first" && r.ledger() === "first|1000", `[${b}] a step refused alone three times: the response is reported once (${bad}; ${alone}; ${r.ledger()})`);
    const ticks = [1, 2].map(() => tryIt(() => r.d.tick("e").late.join())).join();
    r.go("Ping");
    f.ok(ticks === "first,first" && took() === "" && r.ledger() === "first|1000", `[${b}] a tick returns the response and keeps its entry: the step after it does not report it again (${ticks}; ${r.ledger()})`);
    r.go("Arm"); now = 1210;
    const fired = tryIt(() => r.d.fire("e", "T", r.due.at(-1)!.generation).outcome);
    r.go("Ping");
    const after = took();
    f.ok(fired === "received" && after === "" && r.ledger() === "first|1000", `[${b}] nor the step after a timer's (${String(fired)}; ${after}; ${r.ledger()})`);
    // a contract timeout's step keeps the entry too; and a tick outside the ranges of the date clocks, which passes no time,
    // keeps it and returns no response
    {
      const gt = await generatedFor(mod, load("type D = date 1d in @2027-01-01 .. @2027-01-02 zone +00:00\ncontract Front {\n  message Ask\n  message Ping\n  message Ans\n  protocol { initial I  I ? Ask -> W  W ? Ping -> W  W ! Ans -> I }\n}\ncontract Back {\n  key exchange\n  message Req\n  message Late\n  message Ok\n  protocol { initial I  I ? Req -> W  W ! Ok -> E  W after 1s ! Late -> E }\n}\nservice S {\n  provides cli: Front\n  requires be: Back\n  time { timer lag 10s }\n  property first: after cli?Ask respond cli!Ans within 100ms\n}\n",
        "component C for S {\n  var d: D\n  on cli?Ask { send be!Req }\n  on cli?Ping { d = now(D) }\n  on be?Ok { }\n  on be?Late { }\n}\n"), "late-timeout");
      const t0 = Date.parse("2027-01-01T00:00:00.000Z"), entry = `first|${t0}`;
      now = t0;
      const e = start(gt);
      e.go("Ask"); now = t0 + 200; e.go("Ping");
      const one = took();
      now = t0 + 1000;
      const lapse = e.due.find((x) => "port" in x) as Extract<RtT.Scheduled, { port: string }>, step = tryIt(() => e.d.timeout("e", lapse.port, lapse.msg, lapse.generation, lapse.key).outcome), left = e.ledger();
      e.go("Ping");
      const two = took();
      f.ok(one === "first" && step === "received" && left === entry && two === "", `[${b}] nor the step after a contract timeout's (${one}; ${String(step)}; ${left}; ${two || "nothing"})`);
      now = t0;
      const o = start(gt);
      o.go("Ask"); now = t0 + 200; o.go("Ping"); took();
      now = t0 + 3 * DAY_MS;
      const out = tryIt(() => o.d.tick("e")) as { late: string[]; breach: string[] }, kept = o.ledger();
      now = t0 + 300; o.go("Ping");
      const three = took();
      f.ok(out.late?.length === 0 && out.breach?.length === 1 && kept === entry && three === "", `[${b}] a tick outside the date ranges returns no response late and keeps the entry: the step inside after it reports nothing (${JSON.stringify(out)}; ${kept}; ${three || "nothing"})`);
    }
    // an onViolation that throws was called: the entry stays, the step ends with its error, and the next one is taken with no
    // second report (rule H), of both runtimes, and after a refused unit too
    for (const how of ["the 0.1 runtime", "a step", "a unit"]) {
      now = 1000;
      const calls: string[] = [], boom = (_x: string, v: { property?: string; message?: string }) => { if (/no response within/.test(v.message ?? "")) { calls.push(v.property!); throw new Error("the sink is down"); } };
      const old = how === "the 0.1 runtime" ? new mod.R.Runtime(g, { clock: () => now, output: () => {}, onViolation: boom }) : null, d = old ? null : runOf(g, { clock: () => now, onViolation: boom });
      const go = (m: string) => { const r = old ? tryIt(() => old.receive("e", "cli", m, []).outcome) : how === "a unit" && m === "Bad" ? d!.bad("Ping") : d!.go(m); return r instanceof Error ? r.message : String(r); };
      const ledger = () => (old ? old.exportInstance("e") : d!.d.payload("e")?.inst)?.late.join() ?? "none";
      go("Ask"); now = 1200;
      const got = [go("Bad"), ledger(), go("Ping"), go("Ping"), ledger()].join();
      f.ok(got === "the sink is down,first|1000,received,received,first|1000" && calls.join() === "first", `[${b}] an onViolation that throws on a late response, found by ${how}: it was called, so the response counts as reported, and the next step is taken (${got}; ${calls.join()})`);
    }
    // two timed properties: an entry for each
    now = 1000;
    const t = start(g2);
    t.go("Ask"); now = 1120; t.go("Ping"); const at1 = took(); now = 1200;
    t.go("Ping"); t.go("Ping"); t.bad("Ping"); t.bad("Ping");
    const at2 = took();
    f.ok(at1 === "first" && at2 === "second" && t.ledger() === "first|1000,second|1000", `[${b}] two timed properties of one trigger: each response reported once, at its own bound (${at1}; ${at2}; ${t.ledger()})`);
    // a payload written before the rule: a tick of the durable runtime drops the entry of a response answered, by a commit
    now = 1000;
    const old = start(g), inner = (old.d as unknown as { inner: { exportInstance(x: string): RtT.InstanceData | null } }).inner, real = inner.exportInstance;
    inner.exportInstance = function (this: unknown, x: string) { const d = real.call(this, x); return d && { ...d, late: ["first|1"] }; };
    old.go("Ask"); old.go("Say");
    const before = old.ledger(), next = start(g, old.store, 2);
    next.d.tick("e");
    const ticked = next.ledger(), again = start(g, old.store, 3).ledger();
    f.ok(before === "first|1" && ticked === "" && again === "", `[${b}] a tick on a payload with the entry of a response answered: dropped, and committed (${before}; ${ticked}; ${again})`);
    // a unit refused because its message waits for a receipt
    const gd = await generatedFor(mod, load("contract Cli { message Go message Ask message Ans protocol { initial I  I ? Go -> I I ? Ask -> W W ! Ans -> I } }\ncontract Back {\n  message A  message B  message C  message M  message N  message P\n  queue 1\n  protocol {\n    initial I\n    I ! M -> J  J ! N -> K  K ? A -> L  L ! P -> Q\n    I ? A -> IA  IA ! M -> JA  JA ! N -> L2  L2 ? B -> L2B  L2B ! P -> Q\n    Q ? C -> Z\n  }\n}\nservice S { provides cli: Cli  requires be: Back time { timer lag 10s } property first: after cli?Ask respond cli!Ans within 100ms }\n",
      "component C for S { on cli?Go { send be!A } on cli?Ask { } on be?M { } on be?N { send be!B }  on be?P { send be!C } }"), "late-deferred");
    now = 1000;
    const w = start(gd, undefined, 1, true, (h) => { if (h.messages[0].msg === "A") h.done("taken"); }), be = (m: string, id: string) => w.d.receive("e", "be", m, [], { id, ack: () => {} });
    w.go("Go"); be("M", "m"); be("N", "n"); w.go("Ask"); now = 1200;
    const deferred = [1, 2, 3].map((k) => tryIt(() => { const a = w.d.receiveUnit("e", "be", [{ msg: "P", values: [], id: `p${k}` }], { ack: () => {} }); return `${a.outcome}/${a.deliveries?.at(-1)?.reason}`; })).join();
    const told3 = took();
    f.ok(deferred === "refused/receipt,refused/receipt,refused/receipt" && told3 === "first" && w.ledger() === "first|1000", `[${b}] a unit deferred for a receipt three times: the response is reported once (${deferred}; ${told3}; ${w.ledger()})`);
  }
  // the initial instance a refused unit leaves on a component with a key is the entity's
  {
    const g = await generatedFor(mod, load("type O = opaque\ntype H = timeline\ncontract Shop {\n  key order: O\n  message Open\n  message Bad\n  message Close\n  message Done\n  protocol { initial I  I ? Open -> B  B ! Done -> I  I ? Close -> E  E ? Bad -> E }\n}\nservice S { provides cli: Shop }\n",
      "component C for S per order: O {\n  var h: H\n  on cli?Open { h = now(H)  send cli!Done }\n  on cli?Bad { }\n  on cli?Close { }\n}\n"), "kept-key");
    // the key the attempt was given: `instanceKey` is asked once, and one that would throw, or answer another, when asked again
    // loses nothing of what the unit observed
    for (const again of ["throws", "answers another"]) {
      let asked = 0, hv = 30;
      const r = runOf(g, { counters: { H: () => (hv -= 10) + 10 }, instanceKey: () => { if (++asked > 1 && again === "throws") throw new Error("the key's lookup is down"); return `#k${asked}`; } });
      const u = unit(r.d, "order-17", "u", ["Open", "Bad"]), kept = r.d.payload("order-17")?.inst?.state.ik;
      f.ok(u === "refused" && asked === 1 && kept === "#k1" && r.got.length === 1 && /moved back by 10/.test(r.got[0].text), `[${b}] a first unit refused, its instanceKey one that ${again} when asked twice: asked once, the key and the move back kept (${String(u)}; ${asked}; ${String(kept)}; ${JSON.stringify(r.got)})`);
    }
    for (const [what, key, instanceKey] of [["", "#order-17", undefined], [" of the host's `instanceKey`", "#17", (x: string) => `#${x.slice(6)}`]] as const) {
      const r = runOf(g, { counters: { H: () => 20 }, ...(instanceKey ? { instanceKey } : {}) });
      const u = unit(r.d, "order-17", "u", ["Open", "Bad"]), kept = r.d.payload("order-17")?.inst?.state.ik, s = r.go("Open", "order-17");
      f.ok(u === "refused" && kept === key && s === "received", `[${b}] a first unit refused on 'order-17': the instance it leaves has its key${what} (${String(u)}; ${String(kept)}; ${String(s)})`);
    }
  }
}

/** the hooks of the options `name` of src/runtime, read from its type: each member that is a function, or may be one, or is a
 *  record of functions. What the type leaves out of the one it extends is not of it */
function hooksOfType(name: "RuntimeOptions" | "HttpOptions" | "DurableOptions" | "DurableHttpOptions"): string[] {
  const file = { RuntimeOptions: "index.ts", HttpOptions: "http.ts", DurableOptions: "durable/index.ts", DurableHttpOptions: "http.ts" }[name];
  const src = ts.createSourceFile(file, fs.readFileSync(path.join(srcDir, "runtime", file), "utf8"), ts.ScriptTarget.Latest, true);
  const it = src.statements.find((s): s is ts.InterfaceDeclaration => ts.isInterfaceDeclaration(s) && s.name.text === name)!;
  const isHook = (t: ts.TypeNode | undefined): boolean => !!t && (ts.isFunctionTypeNode(t) || (ts.isParenthesizedTypeNode(t) && isHook(t.type)) || (ts.isUnionTypeNode(t) && t.types.some(isHook)) || (ts.isTypeReferenceNode(t) && t.typeName.getText() === "Record" && isHook(t.typeArguments?.[1])));
  const own = it.members.filter((m): m is ts.PropertySignature => ts.isPropertySignature(m) && isHook(m.type)).map((m) => m.name.getText());
  const above = (it.heritageClauses ?? []).flatMap((h) => h.types).flatMap((t) => {
    const [of, less] = t.typeArguments ?? [];
    if (t.expression.getText() !== "Omit" || !of || !less) throw new Error(`the options ${name} extend ${t.getText()}, which this test does not read`);
    const out = [...less.getText().matchAll(/"(\w+)"/g)].map((m) => m[1]);
    return hooksOfType(of.getText() as "RuntimeOptions").filter((x) => !out.includes(x));
  });
  return [...new Set([...above, ...own])];
}
/** each place of src/runtime that reads a hook of the host's options, and is neither a call of it as their method (at once, or
 *  by `call` on them, also from a constant that holds it, or by a function given both) nor a test of whether it is there */
function hooksReadApart(src: string, hooks: Set<string>): { places: number; apart: string[] } {
  const HOSTS = new Set(["this.opts", "opts", "rt", "host", "options", "hooks"]), apart: string[] = [];
  let places = 0;
  for (const file of ["index.ts", "durable/index.ts", "http.ts"]) {
    const sf = ts.createSourceFile(file, fs.readFileSync(path.join(src, "runtime", ...file.split("/")), "utf8"), ts.ScriptTarget.Latest, true);
    const called = (e: ts.Expression, host: string): boolean => {
      const p = e.parent;
      if (ts.isCallExpression(p) && p.expression === e) return ts.isPropertyAccessExpression(e);
      if (ts.isPropertyAccessExpression(p) && p.expression === e && (p.name.text === "call" || p.name.text === "apply") && ts.isCallExpression(p.parent)) return p.parent.arguments[0]?.getText() === host;
      if (ts.isParenthesizedExpression(p) || (ts.isBinaryExpression(p) && p.left === e && p.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)) return called(p, host);
      if (ts.isCallExpression(p) && p.arguments[1] === e) return p.arguments[0].getText() === host;
      if (ts.isPrefixUnaryExpression(p)) return p.operator === ts.SyntaxKind.ExclamationToken;
      if ((ts.isConditionalExpression(p) && p.condition === e) || (ts.isIfStatement(p) && p.expression === e)) return true;
      if (ts.isBinaryExpression(p) && p.left === e && p.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return true;
      if (ts.isBinaryExpression(p) && p.right === e && [ts.SyntaxKind.AmpersandAmpersandToken, ts.SyntaxKind.BarBarToken].includes(p.operatorToken.kind)) return called(p, host);
      if (ts.isVariableDeclaration(p) && p.initializer === e && ts.isIdentifier(p.name)) {
        const name = p.name.text, uses: ts.Identifier[] = [];
        const walk = (n: ts.Node) => { if (ts.isIdentifier(n) && n.text === name && n !== p.name && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n)) uses.push(n); ts.forEachChild(n, walk); };
        let scope: ts.Node = p;
        while (!ts.isBlock(scope) && !ts.isSourceFile(scope)) scope = scope.parent;
        walk(scope);
        return uses.length > 0 && uses.every((u) => called(u, host));
      }
      return false;
    };
    const walk = (n: ts.Node) => {
      if (ts.isPropertyAccessExpression(n) && hooks.has(n.name.text) && HOSTS.has(n.expression.getText())) {
        places++;
        if (!called(n, n.expression.getText())) apart.push(`${file}: ${n.parent.getText().slice(0, 60)}`);
      }
      ts.forEachChild(n, walk);
    };
    walk(sf);
  }
  return { places, apart };
}
/** the shapes a host may give its options in: an object's own functions, the methods of a class, inherited ones, getters */
const SHAPES = ["a literal", "a class", "inherited", "getters"] as const;
type Shape = (typeof SHAPES)[number];
/** an object with the members `m` in `shape`; `read`: told of a getter read apart from it */
function shaped(shape: Shape, m: Record<string, unknown>, read: (name: string) => void = () => {}): Record<string, unknown> {
  if (shape === "a literal") return { ...m };
  if (shape === "a class") {
    const C = class {}, o = new C() as Record<string, unknown>;
    for (const [k, v] of Object.entries(m)) if (typeof v === "function") Object.defineProperty(C.prototype, k, { value: v, writable: true, configurable: true }); else o[k] = v;
    return o;
  }
  if (shape === "inherited") return Object.create(Object.assign(Object.create({ ...m }) as object, {})) as Record<string, unknown>;
  const o: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(m)) Object.defineProperty(o, k, { configurable: true, get(this: unknown) { if (this !== o) read(k); return v; } });
  return o;
}
/** what a host of these tests is: each hook of the types, over a clock, a list of the timers armed and the units handed */
interface HookHost { now: number; down: boolean; due: RtT.Scheduled[]; handed: DurT.HandOff[]; called: Map<string, number>; apart: Set<string>; impl: Record<string, (...a: never[]) => unknown> }
function hookHost(): HookHost {
  let n = 0;
  const h: HookHost = { now: 1000, down: false, due: [], handed: [], called: new Map(), apart: new Set(), impl: {
    clock: () => h.now, fresh: () => `#p${++n}`, instanceKey: (x: string) => `#${x}`, schedule: (t: RtT.Scheduled) => { h.due.push(t); }, unschedule: () => {}, output: () => {},
    transport: (u: DurT.HandOff) => { h.handed.push(u); }, copies: () => false, outside: () => true, binds: () => true, counters: () => { if (h.down) throw new Error("the counter is down"); return 5; }, externals: () => true,
    onDeferred: (_x: string, _h: DurT.HandOff, release: () => void) => { release(); },
    ...Object.fromEntries(["onViolation", "onBreach", "onOccurrences", "onLost", "onError", "onStoreBreach", "onUnknown", "onOwed", "onNotice", "hook", "observe"].map((x) => [x, () => {}])),
  } };
  return h;
}
/** the host's options in `shape`: its hooks `names` and the data `data`; each call of a hook is counted, and one whose `this` is
 *  another object than the one that has it is told */
function optionsIn(shape: Shape, h: HookHost, names: string[], data: Record<string, unknown>): Record<string, unknown> {
  const of = (members: Record<string, unknown>, name: string | null): Record<string, unknown> => {
    const m: Record<string, unknown> = { ...members };
    for (const [k, v] of Object.entries(m)) if (typeof v === "function") {
      const x = name ?? k;
      m[k] = function (this: unknown, ...a: never[]) { h.called.set(x, (h.called.get(x) ?? 0) + 1); if (this !== o) h.apart.add(x); return (v as (...a: never[]) => unknown)(...a); };
    }
    const o = shaped(shape, m, (k) => { h.apart.add(`${name ?? k}, read`); });
    return o;
  };
  return of({ ...data, ...Object.fromEntries(names.map((x) => [x, x === "counters" ? of({ H: h.impl.counters }, x) : x === "externals" ? of({ ok: h.impl.externals }, x) : h.impl[x]])) }, null);
}
type HowRun = "the 0.1 runtime" | "serveHttp" | "the durable runtime" | "serveDurable";
const HOW_RUN: HowRun[] = ["the 0.1 runtime", "serveHttp", "the durable runtime", "serveDurable"];
/** the hooks of the options of each runtime that it calls: all of the types but its own ones (an identity the durable runtime
 *  takes itself, a binding the adapter judges) */
const HOOKS_OF: Record<HowRun, () => string[]> = {
  "the 0.1 runtime": () => hooksOfType("RuntimeOptions"),
  "serveHttp": () => [...hooksOfType("RuntimeOptions").filter((x) => x !== "output"), ...hooksOfType("HttpOptions")],
  "the durable runtime": () => hooksOfType("DurableOptions").filter((x) => x !== "onOccurrences"),
  "serveDurable": () => hooksOfType("DurableHttpOptions").filter((x) => x !== "onOccurrences" && x !== "binds"),
};
/** a runtime made as `how` over the options `o` (of serveHttp: `o` for the runtime, `ad` for the adapter) */
async function madeAs(mod: Mod, how: HowRun, gen: Generated, o: Record<string, unknown>, ad: Record<string, unknown> = { peers: {} }): Promise<{ rt: RtT.Runtime | DurT.DurableRuntime; close: () => Promise<void> }> {
  const none = async () => {};
  if (how === "the 0.1 runtime") return { rt: new mod.R.Runtime(gen, o), close: none };
  if (how === "the durable runtime") { const rt = new mod.D.DurableRuntime(gen, o as unknown as DurT.DurableOptions); rt.start(); return { rt, close: none }; }
  const srv = how === "serveHttp" ? await mod.H.serveHttp(gen, o, ad as unknown as Parameters<typeof HttpT.serveHttp>[2]) : await mod.H.serveDurable(gen, o as unknown as Parameters<typeof HttpT.serveDurable>[1]);
  return { rt: srv.runtime, close: () => srv.close() };
}

/** every function of the host's options, whatever the shape of the object that has them, is called as a method of it (`counters`
 *  and `externals`: of that object), by both runtimes and both adapters: all the hooks of the types, and every place that calls one */
async function hooksAreMethods(mod: Mod, f: Fails, b: Backend): Promise<void> {
  const tryIt = (fn: () => unknown) => { try { return fn(); } catch (e) { return e; } };
  const g = await generatedFor(mod, load("type H = timeline\ntype P = opaque\ncontract Front {\n  message Ask\n  message Ping\n  message Go\n  message Ans\n  message Fired\n  queue 4\n  protocol { initial I  I ? Ask -> W  W ? Ping -> W  W ? Go -> W  W ! Fired -> W  W ! Ans -> I }\n}\ncontract Out {\n  message O(p: P)\n  protocol { initial I  I ! O -> I }\n}\nservice S {\n  provides cli: Front\n  provides out: Out\n  time { timer lag 10ms }\n  external pure ok(): bool\n  property first: after cli?Ask respond cli!Ans within 100ms\n}\n",
    "component C for S {\n  var h: H\n  var p: P\n  timer T\n  on cli?Ask { h = now(H) }\n  on cli?Ping { }\n  on cli?Go { start T after 50ms  if ok() { p = new  send out!O(p) } }\n  on T { send cli!Fired }\n}\n"), "hooks");
  const keyed = await generatedFor(mod, load("type O = opaque\ncontract Shop {\n  key order: O\n  message Open\n  message Done\n  protocol { initial I  I ? Open -> B  B ! Done -> I }\n}\nservice S { provides cli: Shop }\n",
    "component C for S per order: O {\n  on cli?Open { send cli!Done }\n}\n"), "hooks-keyed");
  const convs = await generatedFor(mod, load("type O = opaque\ncontract Side {\n  key order: O\n  message Req\n  message Ok\n  protocol { initial I  I ? Req -> B  B ! Ok -> I }\n}\nservice S { provides cli: Side max 3 }\n",
    "component C for S {\n  on cli[k]?Req { send cli[k]!Ok }\n}\n"), "hooks-convs");
  // (`counters` and `externals` are objects of the host's, and `fresh` is read once, when the runtime is made: the runs below)
  const all = new Set(HOW_RUN.flatMap((how) => HOOKS_OF[how]()).filter((x) => !["counters", "externals", "fresh"].includes(x))), { places, apart } = hooksReadApart(mod.src, all);
  f.ok(all.size >= 20 && places >= 40 && !apart.length, `[${b}] every place of src/runtime that takes a hook from the host's options calls it as their method (${all.size} hooks; ${places} places; apart: ${apart.join(" | ") || "none"})`);
  for (const how of HOW_RUN) for (const shape of SHAPES) {
    const h = hookHost(), names = HOOKS_OF[how](), durable = how === "the durable runtime" || how === "serveDurable", adapter = how === "serveHttp" ? hooksOfType("HttpOptions") : [];
    const unmade = names.filter((x) => !h.impl[x]);
    let n = 0, peer: (res: http.ServerResponse) => void = (res) => { res.destroy(); };
    const receiver = how === "serveDurable" ? http.createServer((req, res) => { req.resume(); req.on("end", () => { peer(res); }); }) : null;
    if (receiver) await new Promise<void>((go) => { receiver.listen(0, "127.0.0.1", go); });
    const peers = receiver ? { out: `http://127.0.0.1:${(receiver.address() as { port: number }).port}` } : {};
    const until = async (done: () => boolean) => { for (let k = 0; k < 400 && !done(); k++) await new Promise((r) => setTimeout(r, 5)); };
    /** a runtime over the options without `less`, and what `act` does with it */
    const play = async (gen: Generated, less: string[], act: (rt: RtT.Runtime | DurT.DurableRuntime, go: (m: string, key?: string) => unknown, st: StoreT.Store) => unknown) => {
      h.now = 1000; h.due.length = h.handed.length = 0;
      const st = backendOf(mod, b).forRun(), mine = names.filter((x) => !less.includes(x) && !adapter.includes(x));
      const o = optionsIn(shape, h, mine, { checkPure: true, ...(durable ? { store: st, generation: 1 } : {}), ...(how === "serveDurable" ? { peers, peerAuth: "none", retryDelay: 1 } : {}) });
      const made = await madeAs(mod, how, gen, o, optionsIn(shape, h, adapter, { peers }));
      try { await act(made.rt, (m, key) => tryIt(() => made.rt.receive("e", "cli", m, [], { id: `i${++n}`, ...(key !== undefined ? { key } : {}) })), st); } finally { await made.close(); }
    };
    try {
      await play(g, [], async (rt, go) => {
        go("Ask"); go("Go"); h.now = 1030; go("Go"); h.now = 2000; go("Ping");
        const t = h.due.at(-1) as Extract<RtT.Scheduled, { timer: string }>;
        tryIt(() => rt.fire("e", "T", t.generation));
        // (asked only of a queue with a tombstone or a hold: the read a commit is computed from gives it)
        if (durable) (rt as unknown as { readFor(x: string): { r6: { outside(q: StoreT.Queue): boolean } } }).readFor("e").r6.outside({ port: "out", conv: null });
        if (how === "the durable runtime") {
          const dr = rt as DurT.DurableRuntime, out = () => h.handed.filter((u) => u.queue.port === "out").at(-1)!;
          out().done("unknown"); dr.wake("e"); out().done("deferred"); dr.wake("e"); tryIt(() => out().done("fenced"));
        }
        if (how === "serveDurable") {
          await until(() => h.called.has("onUnknown") && h.called.has("copies"));
          peer = (res) => { res.writeHead(503, { "viz-store": "SQ", "viz-generation": "1", "retry-after": "0" }); res.end("{}"); };
          await until(() => h.called.has("onDeferred"));
        }
      });
      await play(keyed, [], (_rt, go) => { go("Open", "#e"); });
      if (durable) {
        await play(g, [], (rt, go, st) => {
          go("Ask");
          const old = st.read("e");
          h.now = 1.5; go("Ping"); h.now = 1000; go("Ping");
          const real = st.read.bind(st);
          st.read = (x) => ({ ...old, F: real(x).F });
          tryIt(() => { (rt as DurT.DurableRuntime).owe("e"); (rt as DurT.DurableRuntime).wake("e"); });
        });
      }
      if (how === "the durable runtime") await play(convs, [], (_rt, go) => {
        go("Req", "#a"); go("Req", "#b");
        const [u, v] = [...h.handed];
        u?.done("taken", { store: "SQ", generation: 1 }); v?.done("lost", undefined, undefined, true);
      });
      // (a timer the adapter fires, whose step throws)
      if (how === "serveHttp" || how === "serveDurable") await play(g, ["schedule", "unschedule"], async (_rt, go) => {
        go("Ask"); go("Go");
        h.now = 1050; h.down = true;
        await until(() => h.called.has("onError"));
        h.down = false;
      });
    } catch (e) { h.apart.add(`(${(e as Error).message})`); }
    if (receiver) { receiver.closeAllConnections(); await new Promise<void>((go) => { receiver.close(() => { go(); }); }); }
    const want = names.filter((x) => !h.called.has(x));
    f.ok(!unmade.length && !want.length && !h.apart.size, `[${b}] ${how}, its options ${shape}: each hook called as a method of the host's object (apart from it: ${[...h.apart].join() || "none"}; not called: ${want.join() || "none"}; not in this test: ${unmade.join() || "none"})`);
  }
}

/** a hook is read where it is called: one that is taken away is called no more, whoever takes it (itself, after its first call),
 *  what it was told is told to no other, and what it was not told is told to the next one, or where the runtime tells it without one */
async function hooksTakenAway(mod: Mod, f: Fails, b: Backend): Promise<void> {
  const tryIt = (fn: () => unknown) => { try { return fn(); } catch (e) { return e; } }, says = (x: unknown) => (x instanceof Error ? x.message : String(x));
  const two = await generatedFor(mod, load("contract Front {\n  message Ask\n  message Ping\n  message Ans\n  protocol { initial I  I ? Ask -> W  W ? Ping -> W  W ! Ans -> I }\n}\nservice S {\n  provides cli: Front\n  time { timer lag 10ms }\n  property first: after cli?Ask respond cli!Ans within 100ms\n  property second: after cli?Ask respond cli!Ans within 150ms\n}\n",
    "component C for S {\n  on cli?Ask { }\n  on cli?Ping { }\n}\n"), "hooks-two");
  type Host = Record<string, unknown> & { onViolation?: (this: Host, x: string, v: { property?: string }) => void };
  for (const how of HOW_RUN) for (const what of ["goes away", "throws"]) {
    let now = 1000, n = 0;
    const st = backendOf(mod, b).forRun(), told: string[] = [];
    const o: Host = { clock: () => now, onBreach: () => {}, ...(how === "the durable runtime" || how === "serveDurable" ? { store: st, generation: 1, onNotice: () => {} } : {}), ...(how === "serveDurable" ? { peers: {}, peerAuth: "none" } : {}),
      onViolation(_x, v) { told.push(v.property!); if (what === "throws") throw new Error("the sink is down"); delete this.onViolation; } };
    const { rt, close } = await madeAs(mod, how, two, o), go = (m: string) => { const r = tryIt(() => rt.receive("e", "cli", m, [], { id: `i${++n}` })); return r instanceof Error ? r.message : (r as Delivery).outcome; };
    const ledger = () => ("payload" in rt ? rt.payload("e")?.inst : rt.exportInstance("e"))?.late.join() ?? "none";
    const got: string[] = [];
    try {
      go("Ask"); now = 1200;
      got.push(go("Ping"), ledger(), told.join());
      if (what === "goes away") o.onViolation = (_x, v) => { told.push(`then ${v.property}`); };
      got.push(go("Ping"), ledger(), told.join(), go("Ping"), told.join());
    } finally { await close(); }
    const want = what === "goes away" ? ["received", "first|1000", "first", "received", "first|1000,second|1000", "first,then second", "received", "first,then second"]
      : ["the sink is down", "first|1000", "first", "the sink is down", "first|1000,second|1000", "first,second", "received", "first,second"];
    f.ok(JSON.stringify(got) === JSON.stringify(want), `[${b}] ${how}: two responses late at one step, and an onViolation that ${what} at the first: an entry for each response it was told, and the other told at the next step (${JSON.stringify(got)})`);
  }
  // a timer the adapter fires: what onBreach or onViolation was told goes to no onError, though the hook is gone when the step
  // returns; without the hook it goes there (a breach in the durable adapter: to standard error)
  const timed = await generatedFor(mod, load("contract Front {\n  message Go\n  message Fired\n  queue 4\n  protocol { initial I  I ? Go -> W  W ! Fired -> I }\n}\nservice S {\n  provides cli: Front\n  time { timer lag 10ms }\n  external ok(): bool\n}\n",
    "component C for S {\n  timer T\n  on cli?Go { start T after 1ms }\n  on T { if ok() { send cli!Fired } }\n}\n"), "hooks-timed");
  for (const how of ["serveHttp", "serveDurable"] as const) for (const [what, late, ok] of [["a breach", true, () => true], ["a refused step", false, undefined], ["a breach, and an error", true, () => { throw new Error("the lookup is down"); }]] as const) for (const has of [true, false]) {
    let now = 1000;
    const told: string[] = [], lines: string[] = [], onError = (e: Error) => { told.push(`onError: ${/lookup is down/.test(says(e)) ? "the error" : /past its|late|lag/.test(says(e)) ? "the breach" : "the refusal"}`); };
    const once = (k: string) => (has ? { [k](this: Record<string, unknown>) { told.push(k); delete this[k]; } } : {});
    const o = { clock: () => now, ...(ok ? { externals: { ok } } : {}), ...once("onBreach"), ...once("onViolation"), ...(how === "serveDurable" ? { store: backendOf(mod, b).forRun(), generation: 1, peers: {}, peerAuth: "none", onNotice: () => {}, onError } : {}) };
    const say = console.error;
    console.error = (x: unknown) => { lines.push(String(x)); };
    try {
      const { rt, close } = await madeAs(mod, how, timed, o, { peers: {}, onError });
      try { rt.receive("e", "cli", "Go", [], { id: "g" }); now = late ? 1500 : 1001; for (let k = 0; k < 100 && !told.length && !lines.length; k++) await new Promise((r) => setTimeout(r, 2)); await new Promise((r) => setTimeout(r, 5)); } finally { await close(); }
    } finally { console.error = say; }
    const stderr = lines.filter((x) => /a breach on/.test(x)).length, breach = has ? ["onBreach"] : how === "serveHttp" ? ["onError: the breach"] : [];
    const want = [...(late ? breach : [has ? "onViolation" : "onError: the refusal"]), ...(ok && what !== "a breach" ? ["onError: the error"] : [])];
    f.ok(told.join() === want.join() && stderr === (late && !has && how === "serveDurable" ? 1 : 0) && lines.length === stderr, `[${b}] ${how}: ${what}, found by a timer it fires, ${has ? "the hook gone after its call" : "no hook"}: told once (${told.join() || "nothing"}, not ${want.join()}; ${JSON.stringify(lines)})`);
  }
  // an onLost taken away before the loss is told: nothing is called, and nothing is an error
  {
    const lines: string[] = [], say = console.error, calls: string[] = [], ad: Record<string, unknown> = { peers: {}, onLost: () => { calls.push("lost"); } };
    console.error = (x: unknown) => { lines.push(String(x)); };
    try {
      const { rt, close } = await madeAs(mod, "serveHttp", await generatedFor(mod, load("contract F {\n  message Go\n  message Ok\n  protocol { initial I  I ? Go -> W  W ! Ok -> I }\n}\nservice S { provides cli: F }\n", "component C for S { on cli?Go { send cli!Ok } }\n"), "hooks-lost"), {}, ad);
      try { rt.receive("e", "cli", "Go", []); delete ad.onLost; await new Promise((r) => setTimeout(r, 5)); } finally { await close(); }
    } finally { console.error = say; }
    f.ok(!lines.length && !calls.length, `[${b}] serveHttp: an onLost taken away before its microtask is not called, and no error (${JSON.stringify(lines)})`);
  }
  // an onBreach that throws once it is gone: its breach was told, so the error is the host's own, not one that carries the breach
  {
    let now = 1000;
    const due: RtT.Scheduled[] = [], o = { store: backendOf(mod, b).forRun(), generation: 1, clock: () => now, externals: { ok: () => true }, schedule: (t: RtT.Scheduled) => { due.push(t); }, onBreach(this: { onBreach?: unknown }) { delete this.onBreach; throw new Error("the sink is down"); } };
    const { rt } = await madeAs(mod, "the durable runtime", timed, o);
    rt.receive("e", "cli", "Go", [], { id: "g" }); now = 1500;
    // (a view of the state, which passes time to it, tells nothing)
    rt.snapshot("e");
    f.ok(o.onBreach !== undefined && due.length === 1, `[${b}] a snapshot whose view finds a breach tells the host nothing`);
    const e = tryIt(() => rt.fire("e", "T", due.at(-1)!.generation));
    f.ok(e instanceof Error && !(e instanceof mod.R.StepError) && e.message === "the sink is down", `[${b}] an onBreach that takes itself away, then throws: its error alone, the breach told (${e instanceof Error ? `${e.name}: ${e.message}` : String(e)})`);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// PO11 (i), the one rule of occurrence identity, explored: random sequences on a service with every monitor that
// places its occurrences (A1, A2, A3, A5), checked against an oracle that follows what they observe itself

/** date clocks (A3) in a named zone (A5; its offset in the range is +00:00), a timeline with no moves back and a message with a window on it (A2), a timer with a lag (A1), a
 *  message the protocol refuses (a unit refused whole), and a keyed port whose replies are never settled, so that its
 *  third conversation is deferred */
const IDX_SVC = `
type Day = date 1d in @2027-01-01 .. @2027-01-04 zone Europe/London
type H = timeline
type K = opaque
contract Front {
  message Ping
  message Mark(at: H[0..5])
  message Arm
  message Go
  message Nope
  protocol { initial I  I ? Ping -> I  I ? Mark -> I  I ? Arm -> I  I ? Go -> G  G ? Nope -> I }
}
contract Side {
  key k: K
  message Req
  message Ok
  protocol { initial Idle  Idle ? Req -> Busy  Busy ! Ok -> Done }
}
service S {
  tz ${tzRelease()}
  provides cli: Front
  provides side: Side max 1
  time { timer lag 10ms }
}
`;
const IDX_COMP = `
component C for S {
  var d: Day
  var h: H
  timer T
  on cli?Ping { d = now(Day)  h = now(H) }
  on cli?Mark(a) { }
  on cli?Arm { start T after 100ms }
  on cli?Go { }
  on cli?Nope { }
  on T { }
  on side[c]?Req { send side[c]!Ok }
}
`;

type Mon = "A1" | "A2" | "A3" | "A5";
/** an observation of a monitor in the op under way: what it was given (`at`: A2's reading; A3's verdict, whether the clock was
 *  outside the ranges; A5's instant), which the oracle compares with its own, and what it found (the text, and of an A1 identity the arming "deadline@handle") */
interface Seen { k: Mon; at: unknown; found: { text: string; detail: string }[] }
let observations: Seen[] | null = null;
let observing: Seen | null = null;
const watched = new WeakSet<object>();
/** the oracle's eyes: each call of a monitor of the 0.1 runtime that observes (`observeRange` and `observeZones` with
 *  date clocks, `observeLines` with a reading of the timelines, `observeLag`), and each occurrence it finds. What each
 *  should have been given, the episodes, the moves back and the armings are the oracle's own, not the runtime's */
function watchMonitors(mod: Mod): void {
  const P = mod.R.Runtime.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
  if (watched.has(P)) return;
  watched.add(P);
  const wrap = (name: string, k: Mon, observes: (self: { sem: { clocks?: unknown } }, a: unknown[]) => boolean) => {
    const orig = P[name];
    P[name] = function (this: { sem: { clocks?: unknown } }, ...a: unknown[]) {
      if (!observations || !observes(this, a)) return orig.apply(this, a);
      const o: Seen = { k, at: k === "A2" ? (a[1] as number[])[0] : k === "A3" ? !!a[1] : k === "A5" ? a[1] : null, found: [] };
      observations.push(o);
      const was = observing;
      observing = o;
      try { return orig.apply(this, a); } finally { observing = was; }
    };
  };
  wrap("observeRange", "A3", (self) => !!self.sem.clocks);
  wrap("observeZones", "A5", (self) => !!self.sem.clocks);
  wrap("observeLines", "A2", (_s, a) => !!a[1] && !!(a[0] as { state: { tl?: unknown } }).state.tl);
  wrap("observeLag", "A1", () => true);
  const found = P.found;
  P.found = function (this: unknown, ...a: unknown[]) {
    const [, text, identity] = a as [string[], string, string | null];
    if (observing && identity) {
      const detail = identity.startsWith("A1|[") ? String((JSON.parse(identity.slice(3)) as unknown[])[2]) : identity.startsWith("A1|") ? identity.slice(3).replace(/\|\d+$/, "") : identity.slice(3, identity.lastIndexOf("|"));
      observing.found.push({ text, detail });
    }
    return found.apply(this, a);
  };
}

/** a seeded generator (mulberry32) */
const seeded = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = seed; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

/** the entries of a sequence, drawn as moves: an arming past its lag (`lag`), a unit refused whole and its retry, a
 *  commit whose lag monitor does not run (`quiet`: a timeline-window rejection, a keyed deferral), a step, a tick, a
 *  restart, time passing. A sequence starts with a prelude of units, retries, ticks and time only (an instance whose
 *  timelines no committed step has read yet), then any move */
const IDX_MOVES = ["lag", "bad", "bad", "retry", "retry", "quiet", "step", "step", "tick", "restart", "time"] as const;
const IDX_PRELUDE = ["bad", "retry", "tick", "time", "restart"] as const;
type IdxOp = "ping" | "nope" | "mark" | "markout" | "arm" | "bad" | "good" | "retry" | "side" | "fire" | "tick" | "wait" | "near" | "leave" | "enter" | "restart";

/**
 * PO11 (i), the one rule (po11-proof.md section 9), explored: random sequences of entries on one entity of a service
 * with date clocks, a timeline and a lag (refused units and their retries, refused and taken steps, ticks inside and
 * outside the ranges, restarts with fresh memory, timeline-window rejections, keyed deferrals, a timer's firings),
 * the clock moving on between the members of a unit or not, across the ends of the ranges and of the stretches in which
 * the host's offset differs, checked against an oracle of the rule: for A2, A3 and A5, it computes itself the
 * observations each entry has to make, from the entry (the steps it runs: each member of a unit up to the first one not
 * taken, none of a stale firing or of a unit taken before; a tick reads no counter), the clock, the counter, the ranges and
 * the host's data, and the monitors observe those, with those values, and no other; it follows them in order, whatever became of the entry (the last reading of the counter; whether the last instant
 * was outside the ranges; whether the host differed at the last instant inside them), and each move back and each episode
 * that begins is one occurrence, found by that observation and no other; for A1, an occurrence is its arming (the
 * deadline and its handle: in this service no two armings share them), absorbed once a committed step found it or the
 * timer committed (scheduled) was armed later or ended. After each entry: the monitors found the occurrences of the
 * oracle, every occurrence found has been reported (none suppressed), every occurrence has one id across every report
 * (`onBreach`, and a `StepError`'s id: a retry's), one of A2, A3 or A5 has an id no earlier entry gave, and the
 * payload's `known` holds none of those, nor one of A1 the committed history has absorbed
 */
async function gateIdentity(mod: Mod, f: Fails): Promise<void> {
  const gen = await generatedFor(mod, load(IDX_SVC, IDX_COMP), "identity");
  watchMonitors(mod);
  const SEQS = quick ? 1500 : 5000, LEN = 10;
  const inside = Date.parse("2027-01-02T00:00:00.000Z"), before = Date.parse("2026-12-31T12:00:00.000Z"), after = Date.parse("2027-01-06T00:00:00.000Z");
  const RANGE = [Date.parse("2027-01-01T00:00:00.000Z"), Date.parse("2027-01-05T00:00:00.000Z")];
  const tally = { ops: 0, occurrences: 0, retried: 0, deferred: 0, rejected: 0, crossed: 0, a1: 0, a2: 0, a3: 0, a5: 0 };
  // the host's offset differs in two seconds of seven, in half of the sequences: it is given for the instant asked,
  // whichever the runtime asks for (in whole seconds; seven divides no minute and no hour, so the data an hour off differs)
  let skewed = false;
  const differs = (t: number) => skewed && Math.floor(t / 1000) % 7 < 2;
  const outside = (t: number) => t < RANGE[0] || t >= RANGE[1];
  const real = Intl.DateTimeFormat.prototype.formatToParts;
  Intl.DateTimeFormat.prototype.formatToParts = function (this: Intl.DateTimeFormat, d?: Date | number) { return real.call(this, Number(d) + (differs(Number(d)) ? 3_600_000 : 0)); } as typeof real;
  try {
  for (let s = 0; s < SEQS && !f.full; s++) {
    const rnd = seeded(0x5eed + s);
    skewed = s % 2 === 1;
    const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)];
    const store = new mod.S.MemoryStore();
    let t = rnd() < 0.5 ? before : inside;
    let reads: number[] = [];
    let hv = 20;
    let gT: number | undefined;
    let reports: { breach: string[]; id: string }[] = [];
    let g = 0, sides = 0, drift = 0;
    // the arming of T the committed history holds (its deadline, as scheduled), and the latest one it ended
    let armedT: number | undefined, endedT = -Infinity;
    // whether T is armed, and the units taken, by the oracle's own account of the entries
    let armed = false;
    const takenUnits = new Set<unknown>();
    const start = () => {
      const dr = new mod.D.DurableRuntime(gen, { store, generation: ++g, clock: () => { const v = t; t += drift; return v; }, counters: { H: () => reads.shift() ?? hv }, transport: () => {},
        schedule: (x) => { if ("timer" in x && x.timer === "T") { gT = x.generation; if (armedT !== undefined && armedT !== x.at) endedT = Math.max(endedT, armedT); armedT = x.at; } },
        unschedule: (x) => { if ("timer" in x && x.timer === "T") { endedT = Math.max(endedT, x.at); armedT = undefined; } },
        onBreach: (_x, breach, _d, id) => { reports.push({ breach: [...breach], id: id ?? "(none)" }); } });
      dr.start();
      return dr;
    };
    let dr = start();
    // what the oracle observed last (A2's reading; A3's and A5's episode going on), and its occurrences so far
    const ref: { hv?: number; out: boolean; tz: boolean; n: number } = { out: false, tz: false, n: 0 };
    const used = new Set<string>();
    const foundCommitted = new Set<string>();
    const ids = new Map<string, Set<string>>();
    const byText = new Map<string, Set<string>>();
    let last: { msgs: { msg: string; values: unknown[]; id: string }[]; reads: number[] } | null = null;
    const log: string[] = [];
    let n = 0;
    const prelude = Math.floor(rnd() * 6);
    const ops: IdxOp[] = [];
    for (let k = 0; k < LEN; k++) {
      const mv = k < prelude ? pick(IDX_PRELUDE) : pick(IDX_MOVES);
      if (mv === "lag") ops.push("arm", pick(["wait", "near"] as const));
      else if (mv === "quiet") ops.push(pick(["markout", "side"] as const));
      else if (mv === "step") ops.push(pick(["ping", "good", "nope", "fire", "mark", "side"] as const));
      else if (mv === "time") ops.push(k < prelude ? pick(["wait", "enter"] as const) : pick(["wait", "enter", "leave"] as const));
      else ops.push(mv);
    }
    for (const op of ops) {
      if (f.full) break;
      const v0 = store.read("e").state?.v ?? 0;
      observations = [];
      reports = [];
      let unitAnswer: string | undefined;
      let err: unknown;
      const r = () => pick([10, 15, 20]);
      // what the entry has to observe: a step for each of these readings of the counter (null: a tick, which reads none),
      // up to the first one outside the ranges, or refused by the protocol (always a unit's last). The first entry on an
      // entity with no stored instance reads the clock once more, to make it
      const t0 = t, making = dr.payload("e")?.inst ? 0 : 1;
      let steps: (number | null)[] = [], pace = 0;
      try {
        if (op === "ping" || op === "nope" || op === "arm") { reads = [r()]; steps = [...reads]; if (op === "arm" && !outside(t)) armed = true; dr.receive("e", "cli", op === "ping" ? "Ping" : op === "nope" ? "Nope" : "Arm", [], { id: `m${++n}`, ack: () => {} }); }
        else if (op === "mark" || op === "markout") { const x = r(); reads = [x]; steps = [x]; const d = dr.receive("e", "cli", "Mark", [x + pick(op === "mark" ? [-3, 2, 9] : [-3, 9])], { id: `m${++n}`, ack: () => {} }); if (d.outcome === "rejected") tally.rejected++; }
        else if (op === "side") { reads = [r()]; steps = [...reads]; const d = dr.receive("e", "side", "Req", [], { id: `m${++n}`, key: `#k${sides++}`, ack: () => {} }); if (d.outcome === "deferred") tally.deferred++; }
        else if (op === "bad" || op === "good" || (op === "retry" && last)) {
          if (op === "retry") tally.retried++;
          else last = { msgs: op === "good" ? [{ msg: "Go", values: [], id: `m${++n}` }, { msg: "Nope", values: [], id: `m${++n}` }]
            : [...(rnd() < 0.5 ? [{ msg: "Ping", values: [], id: `m${++n}` }] : []), { msg: "Ping", values: [], id: `m${++n}` }, { msg: "Nope", values: [], id: `m${++n}` }], reads: [r(), r(), r()] };
          reads = [...last!.reads];
          // the clock moves on between the members, or not: a retry may observe on other members than its first attempt
          drift = pace = pick([0, 0, 25, 1000]);
          if (!takenUnits.has(last)) steps = reads.slice(0, last!.msgs.length);
          try { unitAnswer = dr.receiveUnit("e", "cli", last!.msgs, { ack: () => {} }).outcome; } finally { drift = 0; }
        }
        else if (op === "fire" && gT !== undefined) { reads = [r()]; if (armed) steps = [...reads]; if (!outside(t) && t >= (armedT ?? Infinity)) armed = false; dr.fire("e", "T", gT); }
        else if (op === "tick") { steps = [null]; dr.tick("e"); }
        else if (op === "wait") t += pick([120, 120, 1000]);
        else if (op === "near") t += 100;
        // (or just before the end, or the start, of the ranges: a unit whose clock moves on crosses it)
        else if (op === "leave") t = Math.max(t, pick([after, RANGE[1] - 30, RANGE[1] - 1, RANGE[1]]));
        else if (op === "enter") t = Math.max(t, pick([inside, RANGE[0] - 30, RANGE[0] - 1, RANGE[0]]));
        else if (op === "restart") dr = start();
      } catch (e) {
        err = e;
        if (e instanceof mod.R.StepError && e.id !== undefined) reports.push({ breach: [...e.breach], id: e.id });
      }
      const seen = observations;
      observations = null;
      reads = [];
      tally.ops++;
      // the oracle's occurrences: what each observation begins
      const found: { oid: string; text: string }[] = [];
      let wrong: string | undefined;
      const was = { ...ref };
      // the observations the entry has to make, each with whether an occurrence begins there
      const must: { k: Mon; at: unknown; begins: boolean }[] = [];
      let made = steps.length;
      for (const [k, v] of steps.entries()) {
        const now = t0 + pace * (making + k), out = outside(now);
        if (v !== null) { must.push({ k: "A2", at: v, begins: ref.hv !== undefined && v < ref.hv }); ref.hv = v; }
        must.push({ k: "A3", at: out, begins: out && !ref.out });
        ref.out = out;
        if (out) { made = k + 1; break; }
        must.push({ k: "A5", at: now, begins: differs(now) && !ref.tz });
        ref.tz = differs(now);
      }
      if ((op === "good" || op === "retry") && last?.msgs[0].msg === "Go" && steps.length && !ref.out) takenUnits.add(last);
      if (pace && steps.length && t !== t0 + pace * (making + made)) wrong = `the clock was read ${(t - t0) / pace} times, for ${made} step(s)`;
      // (a message is observed as it arrives, and again, with the same reading of the clock, before its step: the second
      // finds nothing)
      const once = new Set<string>(), world = seen.filter((o) => {
        if (o.k === "A1") return false;
        if (o.k === "A2") once.clear();
        const key = `${o.k} ${String(o.at)}`, again = once.has(key);
        once.add(key);
        return !again || o.found.length > 0;
      });
      const list = (xs: { k: Mon; at: unknown }[]) => xs.map((o) => `${o.k} ${String(o.at)}`).join(", ");
      if (list(world) !== list(must)) wrong ??= `observed [${list(world)}], and the entry has to observe [${list(must)}]`;
      world.forEach((o, k) => {
        const begins = !!must[k]?.begins;
        if (o.found.length !== (begins ? 1 : 0)) wrong ??= `${o.k} at ${String(o.at)}: ${begins ? "one begins" : "none begins"}, found ${JSON.stringify(o.found)}`;
      });
      for (const o of seen) {
        for (const x of o.found) { found.push({ oid: o.k === "A1" ? `A1|${x.detail}` : `${o.k}|${++ref.n}`, text: x.text }); tally[o.k.toLowerCase() as "a1" | "a2" | "a3" | "a5"]++; }
      }
      const committed = unitAnswer !== undefined ? unitAnswer === "taken" : (store.read("e").state?.v ?? 0) !== v0;
      if (unitAnswer === "refused" && (was.out !== ref.out || was.tz !== ref.tz)) tally.crossed++;
      if (committed) for (const x of found) if (x.oid.startsWith("A1|")) foundCommitted.add(x.oid);
      log.push(`${op}${unitAnswer ? `:${unitAnswer}` : ""}${err ? `!${err instanceof Error ? err.constructor.name : "error"}` : ""} t=${t} ${found.map((x) => x.oid).join(",")} -> ${reports.map((x) => x.id.slice(0, 10)).join(",")} last=${JSON.stringify(ref)}`);
      // each text of a report stands for one occurrence of this entry with that text (one already under the report's
      // id first, then one with no id yet, then any other: a second id); or, with none in this entry, for one of an
      // earlier entry reported again (the restart's pending breaches): one under that id already, or else each
      const idsOf = (oid: string) => { let set = ids.get(oid); if (!set) ids.set(oid, (set = new Set())); return set; };
      for (const rep of reports) {
        const free = [...found];
        for (const text of rep.breach) {
          const mine = free.filter((x) => x.text === text);
          if (mine.length) {
            const x = mine.find((y) => ids.get(y.oid)?.has(rep.id)) ?? mine.find((y) => !ids.get(y.oid)?.size) ?? mine[0];
            free.splice(free.indexOf(x), 1);
            idsOf(x.oid).add(rep.id);
            continue;
          }
          const earlier = [...(byText.get(text) ?? [])];
          if (!earlier.some((oid) => ids.get(oid)?.has(rep.id))) for (const oid of earlier) idsOf(oid).add(rep.id);
        }
      }
      for (const x of found) { let set = byText.get(x.text); if (!set) byText.set(x.text, (set = new Set())); set.add(x.oid); }
      tally.occurrences += found.length;
      const where = () => `seed ${s}:\n           ${log.join("\n           ")}`;
      const twice = [...ids].find(([, set]) => set.size > 1);
      if (!f.ok(!twice, `[identity] an occurrence reported under two ids (${twice?.[0]}: ${[...(twice?.[1] ?? [])].join(", ")}), ${where()}`)) break;
      if (!f.ok(!wrong, `[identity] a monitor does not find what begins in the observations made so far (${wrong}), ${where()}`)) break;
      const again = found.find((x) => !x.oid.startsWith("A1|") && [...(ids.get(x.oid) ?? [])].some((id) => used.has(id)));
      if (!f.ok(!again, `[identity] a new occurrence reported under the id of an earlier one (${again?.oid}: ${again?.text}), ${where()}`)) break;
      for (const rep of reports) used.add(rep.id);
      const lost = found.find((x) => !ids.get(x.oid)?.size);
      if (!f.ok(!lost, `[identity] an occurrence found and never reported (${lost?.oid}: ${lost?.text}), ${where()}`)) break;
      const absorbed = (o: string) => {
        if (!o.startsWith("A1|")) return true;
        const arming = o.startsWith("A1|[") ? String((JSON.parse(o.slice(3)) as unknown[])[2]) : o.slice(3).replace(/\|\d+$/, "");
        const h = Number(arming.slice(arming.lastIndexOf("@") + 1));
        return foundCommitted.has(`A1|${arming}`) || (armedT !== undefined && armedT > h) || endedT >= h;
      };
      const stale = Object.keys(dr.payload("e")?.known ?? {}).find(absorbed);
      if (!f.ok(!stale, `[identity] the payload keeps an occurrence the committed history has absorbed (${stale}), ${where()}`)) break;
    }
  }
  } finally { Intl.DateTimeFormat.prototype.formatToParts = real; }
  // the exploration reaches every kind of entry it is meant to
  f.ok(f.full || (tally.retried > 0 && tally.deferred > 0 && tally.rejected > 0 && tally.crossed > 0 && tally.a1 > 0 && tally.a2 > 0 && tally.a3 > 0 && tally.a5 > 0),
    `[identity] the exploration misses a kind of entry or occurrence (${JSON.stringify(tally)})`);
  identityReport = `${SEQS} sequences, ${tally.ops} entries, ${tally.occurrences} occurrences (A1 ${tally.a1}, A2 ${tally.a2}, A3 ${tally.a3}, A5 ${tally.a5}), ${tally.retried} retries, ${tally.crossed} refused units in which an episode began or ended, ${tally.deferred} deferrals, ${tally.rejected} rejections`;
}
let identityReport = "";

/** Theorem 1' (4.7): a provides port without `dedup` that takes copies, a requires port whose receiver acts on them,
 *  each with a `dup` budget of one; and a backend whose reply settles its request by a lazy receipt (O2 (b)) */
const COPY_SVC = `
type N = int[0..3]
contract Front {
  message Go(n: N)
  message Beat
  protocol { initial I  I ? Go -> I  I ? Beat -> I }
}
contract Log {
  message Put(n: N)
  queue 8
  protocol { initial I  I ? Put -> I }
}
contract Back {
  message Req
  message Rep
  protocol { initial I  I ? Req -> W  W ! Rep -> I }
}
service S {
  provides cli: Front
  requires log: Log
  requires be: Back
  faults { dup 1 on cli, dup 1 on log }
}
`;
const COPY_COMP = `
component C for S {
  on cli?Go(n) { send log!Put(n) }
  on cli?Beat { }
  on be?Rep { }
}
`;
const LAZY_COMP = `
component C for S {
  on cli?Go(n) { send be!Req }
  on cli?Beat { }
  on be?Rep { }
}
`;

/** a protocol that rejects Close before Open */
const OC_SVC = `
contract OC {
  message Open
  message Close
  protocol { initial I  I ? Open -> O  O ? Close -> I }
}
service S {
  provides cli: OC
  faults { dup 1 on cli }
}
`;
const OC_COMP = `
component C for S {
  on cli?Open { }
  on cli?Close { }
}
`;
const KEYED_COPY_SVC = `
type K = opaque
contract KFront {
  key k: K
  message Go
  protocol { initial I  I ? Go -> I }
}
service S {
  provides cli: KFront max 3
  faults { dup 1 on cli }
}
`;
const KEYED_COPY_COMP = `
component C for S {
  on cli?Go { }
}
`;

/** a provides port with `key exchange` and `dedup` */
const EXCH_DEDUP_SVC = `
contract X {
  key exchange
  message Ask
  message Yes
  protocol { initial Idle  Idle ? Ask -> Wait  Wait ! Yes -> Done }
}
service S {
  provides cli: X dedup
}
`;
const EXCH_DEDUP_COMP = `
component C for S {
  on cli?Ask { send cli!Yes }
}
`;

/** The monitors of Theorem 1' (4.7), Q10's bounds, and O2 (b)'s lift of a lazily settled hold, on the store `b` */
async function gateCopies(mod: Mod, f: Fails, b: Backend): Promise<void> {
  const gen = await generatedFor(mod, load(COPY_SVC, COPY_COMP), "copies");
  const tryIt = (fn: () => unknown) => { try { fn(); return undefined; } catch (e) { return e as Error; } };
  // a copy whose delivery changes nothing (the component rejects it) spends no dup (the lemma of 4.7: the run without
  // it and the resend that made it is a run of the model), so two of them are no breach (payment: one dup)
  {
    const pm = pairs().find((n) => n.name === "examples/payment/component.viz")!;
    const pGen = await generatedFor(mod, pm.pair, pm.name);
    const calls: string[][] = [];
    const dp = new mod.D.DurableRuntime(pGen, { store: backendOf(mod, b).forRun(), generation: 1, clock: () => 1000, transport: () => {}, copies: () => false,
      onBreach: (_x, br) => { calls.push([...br]); } });
    dp.start();
    const outs = [1, 2, 3].map(() => { try { return dp.receive("p", "cli", "Authorize", [3], { id: "a1", ack: () => {} }).outcome; } catch (e) { return String(e); } });
    const beyond = calls.filter((c) => c.some((t) => /beyond the port's dup budget/.test(t)));
    f.ok(outs[0] === "received" && outs[1] === "rejected" && outs[2] === "rejected" && beyond.length === 0 && calls.length === 0 && !(dp.payload("p")?.mon.dup ?? []).some((n) => n > 0),
      `[${b}] two copies the component rejects, one dup on the port: neither spends it (${JSON.stringify(outs)}; ${JSON.stringify(calls)}; ${JSON.stringify(dp.payload("p")?.mon)})`);
  }
  // a broker's redelivery (F9) of a message the component did not acknowledge is no copy, also on a provides port
  // without dedup: it spends no dup (queue-worker has no dup budget), so it is no breach
  {
    const qw = pairs().find((n) => n.name === "examples/queue-worker/component.viz")!;
    const qGen = await generatedFor(mod, qw.pair, qw.name);
    const calls: string[][] = [];
    const dq = new mod.D.DurableRuntime(qGen, { store: backendOf(mod, b).forRun(), generation: 1, clock: () => 1000, transport: () => {}, externals: { run: () => false },
      onBreach: (_x, br) => { calls.push([...br]); } });
    dq.start();
    const d1 = dq.receive("w", "jobs", "Job", ["#1"], { id: "j1", key: "#1", ack: () => {} });
    const d2 = dq.receive("w", "jobs", "Job", ["#1"], { id: "j1", key: "#1", ack: () => {} });
    f.ok(d1.outcome === "received" && d2.outcome === "received" && calls.length === 0,
      `[${b}] a broker's redelivery on a provides port without dedup: taken, and no copy beyond the dup budget (${d1.outcome}, ${d2.outcome}; ${JSON.stringify(calls)})`);
    // its ids are kept all the same: with a response horizon of 1, a retry of a job whose commit left it is not run (Q10)
    const hq = new mod.D.DurableRuntime(qGen, { store: backendOf(mod, b).forRun(), generation: 1, clock: () => 1000, transport: () => {}, externals: { run: () => true }, horizon: 1,
      onBreach: () => {} });
    hq.start();
    hq.receive("h", "jobs", "Job", ["#1"], { id: "j1", key: "#1", ack: () => {} });
    hq.receive("h", "jobs", "Job", ["#2"], { id: "j2", key: "#2", ack: () => {} });
    const eh = (() => { try { return hq.receive("h", "jobs", "Job", ["#1"], { id: "j1", key: "#1", retry: true, ack: () => {} }).outcome; } catch (e) { return e as Error; } })();
    f.ok(eh instanceof Error && /response horizon/.test(eh.message),
      `[${b}] on a port whose broker redelivers, a retry whose commit left the response horizon is not run (Q10) (${String(eh)})`);
    // a dead letter alone redelivers nothing: on such a port a copy is a copy, and spends the port's dup
    const dl = load(fs.readFileSync(path.join(ROOT, "examples", "queue-worker", "service.viz"), "utf8").replace("faults { redeliver on jobs, dead_letter 3 on jobs }", "faults { dead_letter 10 on jobs, dup 1 on jobs }"),
      fs.readFileSync(path.join(ROOT, "examples", "queue-worker", "component.viz"), "utf8"));
    const dGen = await generatedFor(mod, dl, "queue-worker-dead-letter");
    const dCalls: string[][] = [];
    const dd = new mod.D.DurableRuntime(dGen, { store: backendOf(mod, b).forRun(), generation: 1, clock: () => 1000, transport: (h) => h.done("taken"), externals: { run: () => false },
      onBreach: (_x, br) => { dCalls.push([...br]); } });
    dd.start();
    const dOuts = [1, 2, 3].map(() => { try { const r = dd.receive("d", "jobs", "Job", ["#1"], { id: "j1", key: "#1", ack: () => {} }); return r.outcome === "violation" ? `violation ${JSON.stringify(r.violation)}` : r.outcome; } catch (e) { return String(e); } });
    const dBeyond = dCalls.filter((c) => c.some((t) => /beyond the port's dup budget/.test(t)));
    f.ok(dOuts.every((o) => o === "received") && dBeyond.length === 1,
      `[${b}] a port with a dead letter and no redelivery: two copies, one dup, the second beyond it (${JSON.stringify(dOuts)}; ${JSON.stringify(dCalls)})`);
  }
  // input copies on a provides port without dedup: the handler runs; the copy of the queue's last id spends the port's
  // one dup, one out of place is a breach, and one beyond the budget is another
  {
    const be = backendOf(mod, b);
    const calls: { breach: string[]; id?: string }[] = [];
    const run = (g: number) => {
      const dr = new mod.D.DurableRuntime(gen, { store: be.forRun(), generation: g, clock: () => 1000, transport: () => {}, copies: () => false,
        onBreach: (_x, br, _d, id) => { calls.push({ breach: [...br], ...(id !== undefined ? { id } : {}) }); } });
      dr.start();
      return dr;
    };
    const dr = run(1);
    dr.receive("x", "cli", "Go", [1], { id: "a1", ack: () => {} });
    const d1 = dr.receive("x", "cli", "Go", [1], { id: "a1", ack: () => {} });
    const mon1 = dr.payload("x")?.mon;
    f.ok(d1.outcome === "received" && !calls.length && mon1?.dup[0] === 1 && mon1.seen.cli?.join() === "a1",
      `[${b}] a copy of the queue's last message runs the handler and spends the port's dup, with no breach (${d1.outcome}; ${JSON.stringify(mon1)}; ${JSON.stringify(calls)})`);
    dr.receive("x", "cli", "Go", [2], { id: "a2", ack: () => {} });
    let acked: RtT.Delivery | undefined;
    const dOut = dr.receive("x", "cli", "Go", [1], { id: "a1", ack: (d) => { acked = d; } });
    const out = calls.flatMap((c) => c.breach);
    // the copy's breaches are the step's: on its delivery, its acknowledgement and the response recorded (a retry of
    // the request is answered with them)
    const dRe = dr.receive("x", "cli", "Go", [1], { id: "a1", retry: true, ack: () => {} });
    f.ok([dOut, acked, dRe].every((d) => (d?.breach ?? []).some((t) => /out of place/.test(t))),
      `[${b}] a copy's breach is on its delivery, its acknowledgement, and the response recorded (${JSON.stringify([dOut?.breach, acked?.breach, dRe?.breach])})`);
    f.ok(out.some((t) => /out of place/.test(t)) && out.some((t) => /beyond the port's dup budget/.test(t)) && calls.every((c) => c.id !== undefined),
      `[${b}] a copy that is not the queue's last message is a copy out of place, and beyond the budget (${JSON.stringify(calls)})`);
    // the monitors are in the payload: a later run counts on from them
    const had = new Set(calls.map((c) => c.id));
    const dr2 = run(2);
    dr2.receive("x", "cli", "Go", [2], { id: "a2", ack: () => {} });
    const fresh = calls.filter((c) => !had.has(c.id));
    f.ok(fresh.length === 1 && fresh[0].breach.some((t) => /beyond the port's dup budget/.test(t)) && !fresh[0].breach.some((t) => /out of place/.test(t)),
      `[${b}] the monitors survive a restart: the budget spent stays spent, and the queue's last id stays known (${JSON.stringify(fresh)})`);
    // Q10: the ids kept are bounded by the id horizon
    const bound = new mod.D.DurableRuntime(gen, { store: backendOf(mod, b).forRun(), generation: 1, clock: () => 1000, transport: () => {}, copies: () => false, idHorizon: 2, onBreach: () => {} });
    bound.start();
    for (const id of ["b1", "b2", "b3", "b4"]) bound.receive("y", "cli", "Go", [1], { id, ack: () => {} });
    const monB = bound.payload("y")?.mon;
    f.ok(monB?.seen.cli?.join() === "b3,b4" && Object.keys(monB.last).length === 1,
      `[${b}] the ids seen on a port are bounded by the id horizon (Q10), and a queue's last id goes with them (${JSON.stringify(monB)})`);
    // a delivery the protocol rejects is no receipt: its id is no copy's when the message is taken later
    {
      const rgen = await generatedFor(mod, load(OC_SVC, OC_COMP), "open-close");
      const rr = new mod.D.DurableRuntime(rgen, { store: backendOf(mod, b).forRun(), generation: 1, clock: () => 1000, transport: () => {}, onBreach: (_x, br) => { calls.push({ breach: [...br] }); } });
      rr.start();
      const n0 = calls.length;
      const d1 = rr.receive("r", "cli", "Close", [], { id: "b", ack: () => {} });
      rr.receive("r", "cli", "Open", [], { id: "a", ack: () => {} });
      const d3 = rr.receive("r", "cli", "Close", [], { id: "b", ack: () => {} });
      const monR = rr.payload("r")?.mon;
      f.ok(d1.outcome === "rejected" && d3.outcome === "received" && calls.length === n0 && !(monR?.dup ?? []).some((n) => n > 0),
        `[${b}] a message first rejected, then taken, is no copy: no breach, no dup spent (${d1.outcome}, ${d3.outcome}; ${JSON.stringify(calls.slice(n0))}; ${JSON.stringify(monR)})`);
      // the same on a `dedup` port (the 0.1 instance keeps the rejected id, with no record): no copy, no dup spent;
      // and a copy of a message taken (a replay from its record) spends one, the same id in a unit taken too
      const dgen = await generatedFor(mod, load(OC_SVC.replace("provides cli: OC", "provides cli: OC dedup"), OC_COMP), "open-close-dedup");
      const n1 = calls.length;
      const rd = new mod.D.DurableRuntime(dgen, { store: backendOf(mod, b).forRun(), generation: 1, clock: () => 1000, transport: (h) => { h.done("taken"); }, onBreach: (_x, br) => { calls.push({ breach: [...br] }); } });
      rd.start();
      const e1 = rd.receive("r", "cli", "Close", [], { id: "b", ack: () => {} });
      rd.receive("r", "cli", "Open", [], { id: "a", ack: () => {} });
      const e3 = rd.receive("r", "cli", "Close", [], { id: "b", ack: () => {} });
      const monD = rd.payload("r")?.mon;
      f.ok(e1.outcome === "rejected" && e3.outcome === "received" && calls.length === n1 && !(monD?.dup ?? []).some((n) => n > 0),
        `[${b}] on a dedup port, a message first rejected, then taken, is no copy: no breach, no dup spent (${e1.outcome}, ${e3.outcome}; ${JSON.stringify(calls.slice(n1))}; ${JSON.stringify(monD)})`);
      const e4 = rd.receive("r", "cli", "Close", [], { id: "b", ack: () => {} });
      f.ok(e4.outcome === "replayed" && rd.payload("r")?.mon.dup[0] === 1 && calls.length === n1,
        `[${b}] on a dedup port, a copy of a message taken is replayed and spends the port's dup (${e4.outcome}; ${JSON.stringify(rd.payload("r")?.mon)})`);
    }
    // Q10's bounds are whole numbers: no id kept at all (which `slice(-0)` would read as every id) is refused
    for (const [o, ok] of [[{ idHorizon: 0 }, false], [{ idHorizon: 1.5 }, false], [{ recordHorizon: -1 }, false], [{ recordHorizon: 0 }, true], [{ idHorizon: 1 }, true]] as const) {
      const e = tryIt(() => new mod.D.DurableRuntime(gen, { store: backendOf(mod, b).forRun(), generation: 1, transport: () => {}, ...o }));
      f.ok(ok ? e === undefined : e instanceof RangeError, `[${b}] the option ${JSON.stringify(o)} is ${ok ? "taken" : "refused"} (${String(e)})`);
    }
    // on a keyed port, one queue per conversation: a queue whose last id left the ids seen is dropped with it
    const kgen = await generatedFor(mod, load(KEYED_COPY_SVC, KEYED_COPY_COMP), "kcopies");
    const kb = new mod.D.DurableRuntime(kgen, { store: backendOf(mod, b).forRun(), generation: 1, clock: () => 1000, transport: () => {}, copies: () => false, idHorizon: 2, onBreach: () => {} });
    kb.start();
    for (const [id, key] of [["k1", "#a"], ["k2", "#b"], ["k3", "#b"]]) kb.receive("w", "cli", "Go", [], { id, key, ack: () => {} });
    const monK = kb.payload("w")?.mon;
    f.ok(monK?.seen.cli?.join() === "k2,k3" && Object.keys(monK.last).length === 1 && Object.values(monK.last).join() === "k3",
      `[${b}] a keyed port's queue whose last id left the ids seen goes with it (Q10: the queues kept are bounded by the ids) (${JSON.stringify(monK)})`);
    // one id sent in many conversations (each a copy out of place after the first): a message is the last of one queue
    // only, so the queues kept stay bounded by the ids kept, whatever keys a client chooses
    const ks = new mod.D.DurableRuntime(kgen, { store: backendOf(mod, b).forRun(), generation: 1, clock: () => 1000, transport: () => {}, copies: () => false, onBreach: () => {} });
    ks.start();
    const kOuts = ["#a", "#b", "#c", "#d", "#e"].map((key) => { try { return ks.receive("v", "cli", "Go", [], { id: "s", key, ack: () => {} }).outcome; } catch (e) { return String(e); } });
    const monS = ks.payload("v")?.mon;
    f.ok(kOuts.filter((o) => o === "received").length >= 2 && monS?.seen.cli?.join() === "s" && Object.keys(monS.last).length === 1 && Object.values(monS.last).join() === "s",
      `[${b}] one id in many conversations: one queue kept per id kept (${JSON.stringify(kOuts)}; ${JSON.stringify(monS)})`);
  }
  // output copies: a unit handed again to a receiver that acts on copies is counted by a commit before its hand-off;
  // beyond the budget, the count is a breach reported with its commit's id
  {
    const be = backendOf(mod, b);
    const calls: { breach: string[]; id?: string }[] = [];
    let crashAt: string | undefined;
    const handed: { again: boolean; v: number; mon: string }[] = [];
    const run = (g: number, copies?: (q: StoreT.Queue) => boolean) => {
      const dr: DurT.DurableRuntime = new mod.D.DurableRuntime(gen, { store: be.forRun(), generation: g, clock: () => 1000, ...(copies ? { copies } : {}),
        transport: (h) => { if (h.queue.port === "log") handed.push({ again: h.again, v: be.now().read("x").state?.v ?? 0, mon: JSON.stringify(dr.payload("x")?.mon.dup) }); },
        onBreach: (_x, br, _d, id) => { calls.push({ breach: [...br], ...(id !== undefined ? { id } : {}) }); },
        hook: (p: string) => { if (p === crashAt) { crashAt = undefined; throw new Crash(); } } });
      tryIt(() => dr.start());
      return dr;
    };
    const r1 = run(1);
    r1.receive("x", "cli", "Go", [1], { id: "c1", ack: () => {} });
    const v1 = be.now().read("x").state?.v ?? 0;
    run(2);
    const h2 = handed[handed.length - 1];
    f.ok(handed.length === 2 && h2.again && h2.v === v1 + 1 && h2.mon === "[0,1]" && !calls.length,
      `[${b}] a unit handed again is counted against its port's budget by a commit before its hand-off (${JSON.stringify(handed)}; ${JSON.stringify(calls)})`);
    run(3);
    f.ok(handed.length === 3 && calls.length === 1 && calls[0].breach.some((t) => /handed again on 'log'.*beyond the port's dup budget/.test(t)) && typeof calls[0].id === "string",
      `[${b}] a unit handed again beyond its port's budget is a breach, reported with its commit's id (${JSON.stringify(calls)})`);
    // a crash between the count and the hand-off: the next run counts again (an over-count, never a copy uncounted)
    crashAt = "pi1";
    const vb4 = be.now().read("x").state?.v ?? 0;
    run(4);
    const n4 = handed.length;
    run(5);
    f.ok(n4 === 3 && handed.length === 4 && handed[3].v === vb4 + 2, `[${b}] a crash after the count and before the hand-off hands no copy; the next run counts it again (${JSON.stringify(handed)}; v ${vb4})`);
    // a receiver that ignores copies (EA4) is not counted
    const vq = be.now().read("x").state?.v;
    const seen = new Set(calls.map((c) => c.id));
    run(6, () => false);
    f.ok(handed.length === 5 && be.now().read("x").state?.v === vq && calls.every((c) => seen.has(c.id)), `[${b}] a receiver that ignores copies (copies: false) is handed the unit again with no count (${handed.length} hand-offs)`);
    // Q16 (the owner's default): a VIZ peer, learned by its answer with fencing headers, answers a copy from its record:
    // a unit handed again to it is not counted by default, while every earlier attempt of the unit was handed by this
    // run and answered with the peer's fencing headers; an explicit copies option still decides
    const beV = backendOf(mod, b);
    const vh: { again: boolean; v: number; mon: string }[] = [];
    let answer: ((h: DurT.HandOff) => void) | undefined = (h) => { h.done("taken", { store: "SV", generation: 1 }); };
    const runV = (g: number, copies?: (q: StoreT.Queue) => boolean) => {
      const dr: DurT.DurableRuntime = new mod.D.DurableRuntime(gen, { store: beV.forRun(), generation: g, clock: () => 1000, ...(copies ? { copies } : {}), onBreach: () => {},
        transport: (h) => { if (h.queue.port !== "log") return; vh.push({ again: h.again, v: beV.now().read("y").state?.v ?? 0, mon: JSON.stringify(dr.payload("y")?.mon.dup) }); answer?.(h); } });
      dr.start();
      return dr;
    };
    const w1 = runV(1);
    w1.receive("y", "cli", "Go", [1], { id: "y1", ack: () => {} });
    const learned = w1.payload("y")?.peers.log;
    // the peer answers `unknown` with its headers; the unit, handed again at the wake, is not counted
    answer = (h) => { h.done(h.again ? "taken" : "unknown", { store: "SV", generation: 1 }); };
    w1.receive("y", "cli", "Go", [2], { id: "y2", ack: () => {} });
    const vy = beV.now().read("y").state?.v ?? 0;
    w1.wake("y");
    const hv = vh[vh.length - 1];
    f.ok(learned === "SV" && vh.length === 3 && hv.again && hv.v === vy && hv.mon === "[]",
      `[${b}] by default a unit handed again to a learned VIZ peer is not counted (peer ${learned}; ${JSON.stringify(vh)})`);
    const w3 = runV(3, () => true);
    w3.receive("y", "cli", "Go", [3], { id: "y3", ack: () => {} });
    const vy3 = beV.now().read("y").state?.v ?? 0;
    w3.wake("y");
    const hw = vh[vh.length - 1];
    f.ok(vh.length === 5 && hw.again && hw.v === vy3 + 1 && hw.mon === "[0,1]",
      `[${b}] an explicit copies option still counts it (${JSON.stringify(vh)})`);
    // a takeover whose answer is lost: a receiver outside VIZ takes the unit and its answer never comes back (the
    // transport answers `unknown`, no fencing headers); the port still names the VIZ peer, and every later hand-off of
    // the unit is counted (the receiver of the copy may be the one that took it), even one the peer answers again
    const w5 = runV(5);
    answer = (h) => { if (!h.again) h.done("unknown"); else h.done("unknown", { store: "SV", generation: 1 }); };
    w5.receive("y", "cli", "Go", [0], { id: "y5", ack: () => {} });
    const v5 = beV.now().read("y").state?.v ?? 0;
    w5.wake("y");
    w5.wake("y");
    const tk = vh.slice(-3);
    f.ok(w5.payload("y")?.peers.log === "SV" && tk.length === 3 && !tk[0].again && tk[1].again && tk[2].again && tk[1].v === v5 + 1 && tk[2].v === v5 + 2,
      `[${b}] after an attempt answered without fencing headers (a takeover whose answer was lost), each later hand-off of the unit is counted (${JSON.stringify(tk)}; v ${v5})`);
    // and a unit an earlier run handed, unanswered, is counted when this run hands it again (this run heard none of its
    // attempts)
    answer = (h) => { h.done("taken", { store: "SV", generation: 1 }); };
    w5.wake("y");
    answer = undefined;
    w5.receive("y", "cli", "Go", [1], { id: "y6", ack: () => {} });
    const v6 = beV.now().read("y").state?.v ?? 0;
    // (the peer answers it `unknown` with its headers, and the next hand-off of the unit is counted again)
    answer = (h) => { h.done("unknown", { store: "SV", generation: 1 }); };
    const w6 = runV(6);
    answer = (h) => { h.done("taken", { store: "SV", generation: 1 }); };
    w6.wake("y");
    const hr = vh.slice(-2);
    f.ok(hr.length === 2 && hr[0].again && hr[1].again && hr[0].v === v6 + 1 && hr[1].v === v6 + 2,
      `[${b}] a unit handed again after a restart, its earlier attempts unheard, is counted at each hand-off (${JSON.stringify(vh.slice(-3))}; v ${v6})`);
    // a receiver that then takes a unit without fencing headers is outside VIZ: the learned peer is forgotten
    answer = (h) => { h.done("taken"); };
    const w4 = runV(7);
    w4.receive("y", "cli", "Go", [3], { id: "y3", ack: () => {} });
    f.ok(w4.payload("y")?.peers.log === undefined, `[${b}] a unit taken without fencing headers forgets the port's VIZ peer (${JSON.stringify(w4.payload("y")?.peers)})`);
  }
  // Q10: a copy on a dedup port whose record left the retention, its id still seen, is reported and not run; the
  // finding is committed with an id from what was found (PO11 (ii)): the same at every attempt, in any run
  {
    const echo = pairs().find((n) => n.name === "dedup-reply")!;
    const dgen = await generatedFor(mod, echo.pair, echo.name);
    const be = backendOf(mod, b);
    const calls: { breach: string[]; id?: string }[] = [];
    const run = (g: number) => {
      const dr = new mod.D.DurableRuntime(dgen, { store: be.forRun(), generation: g, clock: () => 1000, recordHorizon: 0, transport: (h) => { h.done("taken"); },
        onBreach: (_x, br, _d, id) => { calls.push({ breach: [...br], ...(id !== undefined ? { id } : {}) }); } });
      dr.start();
      return dr;
    };
    const dr = run(1);
    for (let i = 1; i <= 6; i++) dr.receive("d", "cli", "Req", [1], { id: `r${i}`, ack: () => {} });
    const inst = JSON.stringify(dr.payload("d")?.inst);
    const e1 = tryIt(() => dr.receive("d", "cli", "Req", [1], { id: "r1", ack: () => {} })) as RtT.StepError | undefined;
    const e2 = tryIt(() => dr.receive("d", "cli", "Req", [1], { id: "r1", ack: () => {} })) as RtT.StepError | undefined;
    f.ok(e1 instanceof mod.R.StepError && /record left the retention/.test(e1.message) && JSON.stringify(dr.payload("d")?.inst) === inst,
      `[${b}] a copy whose dedup record left the retention is reported (Q10), and not run (${String(e1)})`);
    f.ok(calls.length === 1 && e1?.id === calls[0].id && e2?.id === e1?.id && /^f-/.test(e1?.id ?? ""),
      `[${b}] the finding is reported once within the run, and every attempt throws it with the same id (${JSON.stringify(calls)}; ${e1?.id}; ${e2?.id})`);
    f.ok(idsJson(e1) === JSON.stringify([e1?.id]) && idsJson(e2) === idsJson(e1), `[${b}] a finding's StepError has its id in ids, for its one breach (${idsJson(e1)}; ${idsJson(e2)})`);
    // the next step's commit drops the finding, reported: an attempt after it commits nothing
    dr.receive("d", "cli", "Req", [1], { id: "r7", ack: () => {} });
    const dropped = JSON.stringify(dr.payload("d"));
    const e4 = tryIt(() => dr.receive("d", "cli", "Req", [1], { id: "r1", ack: () => {} })) as RtT.StepError | undefined;
    f.ok(!dr.payload("d")!.breaches.some((x) => x.id === e1?.id) && JSON.stringify(dr.payload("d")) === dropped && e4?.id === e1?.id && calls.length === 1,
      `[${b}] a finding reported and dropped from the payload is not committed again by a later attempt, which throws it with its id (${dr.payload("d")!.breaches.length} pending; ${e4?.id}; ${calls.length} reports)`);
    const dr2 = run(2);
    const e3 = tryIt(() => dr2.receive("d", "cli", "Req", [1], { id: "r1", ack: () => {} })) as RtT.StepError | undefined;
    f.ok(calls.length === 2 && calls[1].id === calls[0].id && e3?.id === e1?.id,
      `[${b}] a later run reports it again with the same id (no generation in it) (${JSON.stringify(calls)})`);
    // within a unit: a member whose record an earlier member of the same unit dropped (an id repeated in the unit) is
    // reported (Q10) and not run, and the unit is refused whole; the finding's id is the same at every attempt (a queue
    // of 4, so that the handler's replies fit: the member's run is not hidden by a full queue)
    {
      const ugen = await generatedFor(mod, load(DEDUP_SVC.replace("queue 2", "queue 4"), DEDUP_COMP), "dedup-reply-q4");
      const uCalls: { breach: string[]; id?: string }[] = [];
      const du = new mod.D.DurableRuntime(ugen, { store: backendOf(mod, b).forRun(), generation: 1, clock: () => 1000, recordHorizon: 0, transport: (h) => { h.done("taken"); },
        onBreach: (_x, br, _d, id) => { uCalls.push({ breach: [...br], ...(id !== undefined ? { id } : {}) }); } });
      du.start();
      const msgs = [{ msg: "Req", values: [1], id: "u1" }, { msg: "Req", values: [0], id: "u2" }, { msg: "Req", values: [1], id: "u1" }];
      let ua: DurT.UnitAnswer | undefined;
      const ue1 = tryIt(() => { ua = du.receiveUnit("u", "cli", msgs, { ack: () => {} }); }) as RtT.StepError | undefined;
      const ue2 = tryIt(() => du.receiveUnit("u", "cli", msgs, { ack: () => {} })) as RtT.StepError | undefined;
      f.ok(ue1 instanceof mod.R.StepError && /record left the retention/.test(ue1.message) && !ue1.hookFailed && (du.payload("u")?.inst ?? null) === null,
        `[${b}] a unit member whose dedup record an earlier member of the unit dropped is reported (Q10), and the unit is not run (${String(ue1)}; with it ${String(ue1?.hookError)}; ${JSON.stringify(ua)})`);
      f.ok(uCalls.filter((c) => c.breach.some((t) => /record left the retention/.test(t))).length === 1 && ue1?.id !== undefined && ue2?.id === ue1?.id && uCalls.some((c) => c.id === ue1?.id),
        `[${b}] the finding within a unit is reported once, and every attempt throws it with its id (${JSON.stringify(uCalls)}; ${ue1?.id}; ${ue2?.id})`);
      f.ok(idsJson(ue1) === JSON.stringify([ue1?.id]) && idsJson(ue2) === idsJson(ue1), `[${b}] the finding within a unit has its id in ids (${idsJson(ue1)}; ${idsJson(ue2)})`);
      // the unit without the repeated member is taken: the finding refuses only the unit that has it
      const ok = du.receiveUnit("u", "cli", msgs.slice(0, 2), { ack: () => {} });
      f.ok(ok.outcome === "taken", `[${b}] the same unit without its repeated member is taken (${ok.outcome})`);
    }
    // the same with an earlier member that trips a monitor (a timeline's move back, the counter read lower at the
    // second member): the unit stops at the repeated member, refused whole; the earlier member's breach is committed
    // and reported first, with its id from its occurrence (`o-…`), then the finding, with its own (`f-…`), and the
    // StepError carries the finding; a retry reports nothing again and throws the finding with the same id
    {
      const tgen = await generatedFor(mod, load(DEDUP_SVC.replace("queue 2", "queue 4").replace("type V = int[0..1]", "type V = int[0..1]\ntype H = timeline"),
        DEDUP_COMP.replace("var n: V = 0", "var n: V = 0\n  var h: H").replace("on cli?Req(v) { n = v", "on cli?Req(v) { n = v  h = now(H)")), "dedup-reply-timeline");
      let reads: number[] = [];
      const tCalls: { breach: string[]; id?: string }[] = [];
      const dt = new mod.D.DurableRuntime(tgen, { store: backendOf(mod, b).forRun(), generation: 1, clock: () => 1000, recordHorizon: 0, counters: { H: () => reads.shift() ?? 20 },
        transport: (h) => { h.done("taken"); }, onBreach: (_x, br, _d, id) => { tCalls.push({ breach: [...br], ...(id !== undefined ? { id } : {}) }); } });
      dt.start();
      const msgs = [{ msg: "Req", values: [1], id: "t1" }, { msg: "Req", values: [0], id: "t2" }, { msg: "Req", values: [1], id: "t1" }];
      const unitT = (...r: number[]) => { reads = r; return tryIt(() => dt.receiveUnit("t", "cli", msgs, { ack: () => {} })) as RtT.StepError | undefined; };
      const te1 = unitT(20, 10, 10);
      const after1 = JSON.stringify(tCalls);
      const te2 = unitT(10, 10, 10);
      const pend = dt.payload("t")?.breaches ?? [];
      f.ok(tCalls.length === 2 && /moved back/.test(tCalls[0].breach.join()) && /^o-/.test(tCalls[0].id ?? "") && /record left the retention/.test(tCalls[1].breach.join()) && /^f-/.test(tCalls[1].id ?? "")
        && !dt.payload("t")?.index.cli?.length && !dt.payload("t")?.inst?.seen.some((s) => s.length) && dt.payload("t")?.inst?.state.v.n === 0 && dt.payload("t")?.inst?.state.v.h === null,
        `[${b}] a unit stopped by the finding within it: its earlier member's breach is committed and reported first, with its occurrence's id, then the finding with its own, and the unit is not run (${after1}; ${String(te1)})`);
      f.ok(te1 instanceof mod.R.StepError && te1.id === tCalls[1]?.id && /record left the retention/.test(te1.breach.join()) && te2 instanceof mod.R.StepError && te2.id === te1.id
        && JSON.stringify(tCalls) === after1 && pend.length === 2 && pend[0].id === tCalls[0]?.id && pend[1].id === tCalls[1]?.id,
        `[${b}] its StepError carries the finding and its id; a retry reports and records nothing again (each once in the payload, in order) and throws the same (${te1?.id}, ${te2?.id}; ${JSON.stringify(tCalls)}; pending ${JSON.stringify(pend)})`);
      f.ok(idsJson(te1) === JSON.stringify([tCalls[1]?.id]) && idsJson(te2) === idsJson(te1), `[${b}] its ids hold the finding's id, not the earlier member's (${idsJson(te1)}; ${idsJson(te2)}; ${JSON.stringify(tCalls)})`);
    }
    // at least once across a crash: a crash after the finding's commit and before its report; the restart reports it
    const beC = backendOf(mod, b);
    const cCalls: { breach: string[]; id?: string }[] = [];
    let at: string | undefined;
    const runC = (g: number) => {
      const dr = new mod.D.DurableRuntime(dgen, { store: beC.forRun(), generation: g, clock: () => 1000, recordHorizon: 0, transport: (h) => { h.done("taken"); },
        onBreach: (_x, br, _d, id) => { cCalls.push({ breach: [...br], ...(id !== undefined ? { id } : {}) }); },
        hook: (p: string) => { if (p === at) { at = undefined; throw new Crash(); } } });
      dr.start();
      return dr;
    };
    const c1 = runC(1);
    for (let i = 1; i <= 6; i++) c1.receive("d", "cli", "Req", [1], { id: `r${i}`, ack: () => {} });
    at = "chi3";
    const cut = tryIt(() => c1.receive("d", "cli", "Req", [1], { id: "r1", ack: () => {} }));
    runC(2);
    f.ok(cut instanceof Crash && cCalls.length === 1 && cCalls[0].id === e1?.id && cCalls[0].breach.some((t) => /record left the retention/.test(t)),
      `[${b}] a finding committed and not reported before a crash is reported by the restart, with its id (${String(cut)}; ${JSON.stringify(cCalls)})`);
    // on a provides port with `key exchange` and `dedup`, the record has no key (the 0.1 instance's conversation has
    // none there): a copy whose record was dropped is reported whatever key the host gives with it
    const xgen = await generatedFor(mod, load(EXCH_DEDUP_SVC, EXCH_DEDUP_COMP), "exchange-dedup");
    const dx = new mod.D.DurableRuntime(xgen, { store: be.forRun(), generation: 3, clock: () => 1000, recordHorizon: 0, transport: (h) => { h.done("taken"); }, onBreach: () => {} });
    dx.start();
    for (let i = 1; i <= 4; i++) dx.receive("e", "cli", "Ask", [], { id: `x${i}`, key: "#k", ack: () => {} });
    const xInst = JSON.stringify(dx.payload("e")?.inst);
    const ex = tryIt(() => dx.receive("e", "cli", "Ask", [], { id: "x1", key: "#k", ack: () => {} }));
    f.ok(ex instanceof mod.R.StepError && /record left the retention/.test(ex.message) && JSON.stringify(dx.payload("e")?.inst) === xInst,
      `[${b}] on an exchange port with dedup, a copy given a key whose record left the retention is reported (Q10), and not run (${String(ex)})`);
    // on a keyed dedup port, a copy of an id taken in another conversation finds no record in its own: reported (Q10,
    // L4), with a finding id the same at every attempt, and not run as a new record (the 0.1 runtime runs it: gate f1);
    // the original's conversation still replays it, and a new id in the second conversation is taken
    const kgenD = await generatedFor(mod, load(KEYED_SVC, KEYED_COMP), "keyed-echo");
    const kCalls: { breach: string[]; id?: string }[] = [];
    const dk = new mod.D.DurableRuntime(kgenD, { store: backendOf(mod, b).forRun(), generation: 1, clock: () => 1000, transport: (h) => { h.done("taken"); },
      onBreach: (_x, br, _d, id) => { kCalls.push({ breach: [...br], ...(id !== undefined ? { id } : {}) }); } });
    dk.start();
    const ka = dk.receive("k", "cli", "Req", [1], { id: "r1", key: "#a", ack: () => {} });
    const kInst = JSON.stringify(dk.payload("k")?.inst);
    const kb1 = tryIt(() => dk.receive("k", "cli", "Req", [1], { id: "r1", key: "#b", ack: () => {} })) as RtT.StepError | undefined;
    const kb2 = tryIt(() => dk.receive("k", "cli", "Req", [1], { id: "r1", key: "#b", ack: () => {} })) as RtT.StepError | undefined;
    f.ok(ka.outcome === "received" && kb1 instanceof mod.R.StepError && /another conversation than its original.*\(Q10\)/.test(kb1.message) && JSON.stringify(dk.payload("k")?.inst) === kInst
      && kb2?.id === kb1.id && kCalls.length === 1 && kCalls[0].id === kb1.id,
      `[${b}] on a keyed dedup port, a copy in another conversation than its original is reported once (Q10), under one id, and not run (${String(kb1)}; ${kb2?.id}; ${JSON.stringify(kCalls)})`);
    const kr = dk.receive("k", "cli", "Req", [1], { id: "r1", key: "#a", ack: () => {} });
    const kn = dk.receive("k", "cli", "Req", [0], { id: "r2", key: "#b", ack: () => {} });
    f.ok(kr.outcome === "replayed" && kn.outcome === "received", `[${b}] its original's conversation replays it, and a new id in the other is taken (${kr.outcome}, ${kn.outcome})`);
  }
  // Q10: the number of a new id is one past the highest kept, found by a loop: with a large id retention, ids seen beyond
  // what the engine takes as call arguments do not make a new id's delivery throw (0.1 runtime, retention set)
  if (b === "memory") {
    const echo = pairs().find((n) => n.name === "dedup-reply")!;
    const rt = new mod.R.Runtime(await generatedFor(mod, echo.pair, echo.name), { clock: () => 0, retention: { ids: 1_000_000, records: 64 } });
    rt.receive("e", "cli", "Req", [1], { id: "r0" });
    const d0 = rt.exportInstance("e")!;
    const many = 300_000;
    d0.seen[0] = Array.from({ length: many }, (_v, k) => [`s${k}`, k + 1] as [string, number]);
    rt.importInstance("e", d0);
    const dn = tryIt(() => rt.receive("e", "cli", "Req", [0], { id: "new" }));
    const top = rt.exportInstance("e")?.seen[0].find(([id]) => id === "new")?.[1];
    f.ok(dn === undefined && top === many + 1, `[${b}] a new id among ${many} ids seen gets the next number, with no error (${String(dn)}; ${top})`);
  }
  // Q10: the dropped records a prune keeps are those whose number its port still keeps among its ids seen, each port's
  // numbers read once: on seeded random instances of two dedup ports, the dropped records after a prune are, in order,
  // those of before whose number is among their own port's ids seen after it (the check, one array of the port's
  // numbers per record, as the runtime did before)
  if (b === "memory") {
    const two = load(DEDUP_SVC.replace("provides cli: Api dedup", "provides cli: Api dedup\n  provides adm: Api dedup"),
      DEDUP_COMP.replace("send cli!Ok(v) }", "send cli!Ok(v) }\n  on adm?Req(v) { n = v  send adm!Ok(v) }"));
    const g2 = await generatedFor(mod, two, "dedup-two-ports");
    const rnd = seeded(0x9e10);
    const pick = (n: number) => Math.floor(rnd() * n);
    let bad = "";
    for (let c = 0; c < 200 && !bad; c++) {
      const ids = 1 + pick(12);
      const rt = new mod.R.Runtime(g2, { clock: () => 0, retention: { ids, records: 64 } });
      rt.receive("e", "cli", "Req", [1], { id: "r0" });
      const d = rt.exportInstance("e")!;
      d.state.dd = [];
      d.replies = [];
      d.seen = [0, 1].map((p) => {
        const nums = [...Array(16).keys()].map((n) => n + 1).filter(() => rnd() < 0.5);
        return nums.map((n) => [`p${p}s${n}`, n] as [string, number]);
      });
      d.dropped = [...new Set(Array.from({ length: pick(20) }, () => `${pick(2)}|null|${1 + pick(16)}`))];
      const before = d.dropped;
      rt.importInstance("e", d);
      const hidden = rt as unknown as { prune(i: unknown): void; instances: Map<string, unknown> };
      hidden.prune(hidden.instances.get("e"));
      const after = rt.exportInstance("e")!;
      const want = before.filter((k) => {
        const p = Number(k.slice(0, k.indexOf("|"))), n = Number(k.slice(k.lastIndexOf("|") + 1));
        return (after.seen[p] ?? []).map(([, x]) => x).includes(n);
      });
      if (JSON.stringify(after.dropped ?? []) !== JSON.stringify(want))
        bad = `case ${c}: ids ${ids}, seen ${JSON.stringify(after.seen)}, dropped before ${JSON.stringify(before)}, after ${JSON.stringify(after.dropped ?? [])}, expected ${JSON.stringify(want)}`;
    }
    f.ok(!bad, `[${b}] a prune keeps, in order, the dropped records whose number their own port still keeps among its ids seen (${bad})`);
  }
  // Q10 on a provides port without dedup: its ids are the monitors'; a retry whose commit left the response horizon is
  // reported, and not run
  {
    const dr = new mod.D.DurableRuntime(gen, { store: backendOf(mod, b).forRun(), generation: 1, clock: () => 1000, horizon: 1, transport: () => {}, copies: () => false, onBreach: () => {} });
    dr.start();
    for (const id of ["h1", "h2", "h3"]) dr.receive("z", "cli", "Go", [1], { id, ack: () => {} });
    const inst = JSON.stringify(dr.payload("z")?.inst);
    const e = tryIt(() => dr.receive("z", "cli", "Go", [1], { id: "h1", retry: true, ack: () => {} }));
    f.ok(e instanceof mod.R.StepError && /Q10/.test(e.message) && JSON.stringify(dr.payload("z")?.inst) === inst,
      `[${b}] a retry on a provides port without dedup whose commit left the horizon is reported (Q10), and not run (${String(e)})`);
  }
  // O2 (b): a request settled by a lazy receipt (the backend's reply) keeps the hold R4 put on it, until the stop
  // record of the run that wrote it lifts it; it is then released
  {
    const lgen = await generatedFor(mod, load(COPY_SVC, LAZY_COMP), "copies-lazy");
    for (const stop of [false, true]) {
      const be = backendOf(mod, b);
      const run = (g: number) => {
        const dr = new mod.D.DurableRuntime(lgen, { store: be.forRun(), generation: g, clock: () => 1000, transport: () => {}, copies: () => false, onBreach: () => {} });
        dr.start();
        return dr;
      };
      const r1 = run(1); // never stops
      r1.receive("x", "cli", "Go", [1], { id: "q1", ack: () => {} });
      const r2 = run(2);
      // the reply settles the request lazily, in run 2's first commit, which holds run 1's records (R4)
      r2.receive("x", "be", "Rep", [], { id: "p1", ack: () => {} });
      const reqs = () => (be.now().read("x").state?.man.live ?? []).filter((e) => e.kind === "outbox" && e.held !== undefined);
      const keys = reqs().filter((e) => e.kind === "outbox" && e.status === "settled").map((e) => e.key);
      const before = keys.length;
      if (stop) mod.D.operatorStop(be.now(), [1], { reason: "run 1's process was killed", log: () => {} });
      r2.receive("x", "cli", "Beat", [], { id: "q2", ack: () => {} });
      r2.receive("x", "cli", "Beat", [], { id: "q3", ack: () => {} });
      const held = reqs();
      r2.receive("x", "cli", "Beat", [], { id: "q4", ack: () => {} });
      const live = be.now().read("x").state?.man.live ?? [];
      if (!stop) f.ok(before > 0 && held.length > 0 && keys.every((k) => live.some((e) => e.key === k)), `[${b}] a request held by R4 and settled by a lazy receipt keeps its hold while run 1 may act (${before} held; ${JSON.stringify(held)})`);
      else f.ok(before > 0 && !held.length && r2.monitors().operatorLifts > 0 && !keys.some((k) => live.some((e) => e.key === k)),
        `[${b}] once the operator's stop record of run 1 is found, a commit lifts the hold of the lazily settled request (O2 (b)), and a later one releases it (${JSON.stringify(keys)}; ${JSON.stringify(live)}; ${JSON.stringify(r2.monitors())})`);
    }
    // the same with holds only (a VIZ client, receivers that can be fenced: no tombstone keeps the listing going), the
    // operator's stop record written after run 2's first reads: a hold waiting on a stop record keeps the listing going
    // before each read, so the next commit finds it and lifts the hold
    {
      const be = backendOf(mod, b);
      const run = (g: number) => {
        const dr = new mod.D.DurableRuntime(lgen, { store: be.forRun(), generation: g, clock: () => 1000, transport: () => {}, copies: () => false, outside: () => false, onBreach: () => {} });
        dr.start();
        return dr;
      };
      const viz = { from: "P", generation: 1 };
      run(1).receive("x", "cli", "Go", [1], { id: "q1", ...viz, ack: () => {} });
      const r2 = run(2);
      r2.receive("x", "be", "Rep", [], { id: "p1", ack: () => {} });
      r2.receive("x", "cli", "Beat", [], { id: "q2", ...viz, ack: () => {} });
      const held = () => (be.now().read("x").state?.man.live ?? []).filter((e) => e.held !== undefined);
      const tombs = be.now().read("x").state?.man.tomb ?? [];
      const before = held().length;
      mod.D.operatorStop(be.now(), [1], { reason: "run 1's process was killed", log: () => {} });
      r2.receive("x", "cli", "Beat", [], { id: "q3", ...viz, ack: () => {} });
      f.ok(before > 0 && !tombs.length && !held().length && r2.monitors().operatorLifts > 0,
        `[${b}] with holds and no tombstone, an operator's stop record written after the run's first reads is found by the next commit, which lifts the holds (O2 (b)) (${before} held before; ${JSON.stringify(tombs)}; ${JSON.stringify(held())}; ${JSON.stringify(r2.monitors())})`);
    }
    // a unit on a requires port (which discards a copy) with an id new to the port twice: the second is a copy the
    // receiver takes, and spends a dup (the port has none: a breach), as a copy of an id taken before does
    {
      const calls: string[][] = [];
      const dr = new mod.D.DurableRuntime(lgen, { store: backendOf(mod, b).forRun(), generation: 1, clock: () => 1000, transport: () => {}, copies: () => false,
        onBreach: (_x, br) => { calls.push([...br]); } });
      dr.start();
      dr.receive("u", "cli", "Go", [1], { id: "g1", ack: () => {} });
      const a = dr.receiveUnit("u", "be", [{ msg: "Rep", values: [], id: "r1" }, { msg: "Rep", values: [], id: "r1" }], { ack: () => {} });
      f.ok(a.outcome === "taken" && calls.flat().some((t) => /a copy of 'r1' on 'be' beyond the port's dup budget/.test(t)),
        `[${b}] an id repeated within a unit on a requires port is a copy, counted against the port's dup budget (${a.outcome}; ${JSON.stringify(calls)})`);
    }
  }
}

/** a lazy receipt that settles the first message of a unit of two (B, sent after A in one commit) */
const PART_SVC = `
contract F { message Go  protocol { initial I  I ? Go -> I } }
contract B {
  message A
  message B
  message Rep queue 4
  protocol { initial I  I ? A -> J  J ? B -> K  J ! Rep -> M  M ? B -> I  K ! Rep -> I }
}
service S {
  provides cli: F
  requires be: B
}
`;
const PART_COMP = `
component C for S {
  on cli?Go { send be!A  send be!B }
  on be?Rep { }
}
`;

/** The publisher and the copy monitors past what one hand-off and one run show: a unit an earlier run may have handed,
 *  after a clean stop; a unit partly settled; a store or a clock that throws once; a host that takes a step from its
 *  report; copies the contract's order allows; a peer heard only through deferrals; on the store `b` */
async function gateSettle(mod: Mod, f: Fails, b: Backend): Promise<void> {
  const gen = await generatedFor(mod, load(COPY_SVC, COPY_COMP), "copies");
  const roomy = await generatedFor(mod, load(COPY_SVC.replace("dup 1 on log", "dup 9 on log"), COPY_COMP), "copies-roomy");
  const tryIt = (fn: () => unknown) => { try { fn(); return undefined; } catch (e) { return e as Error; } };
  /** a run on `be`: its hand-offs, breaches and units reported unknown */
  const runOf = (g: Generated, be: ReturnType<typeof backendOf>, n: number, o: Partial<DurT.DurableOptions> = {}) => {
    const st = be.forRun();
    const handed: DurT.HandOff[] = [], breaches: string[] = [], unknown: DurT.HandOff[] = [];
    const dr = new mod.D.DurableRuntime(g, { store: st, generation: n, clock: () => 1000, transport: (h) => { handed.push(h); },
      onBreach: (_x, br) => { breaches.push(...br); }, onUnknown: (_x, h) => { unknown.push(h); }, ...o });
    return { st, dr, handed, breaches, unknown };
  };
  const go = (dr: DurT.DurableRuntime, id: string, values: number[] = [1]) => dr.receive("x", "cli", "Go", values, { id, ack: () => {} });

  // Lemma U (3.5): run 1 hands a unit, the peer takes it, its answer does not come, and run 1 stops cleanly. The stop
  // record lifts R4's hold at run 2's first commit; an attempt of run 2 answered `lost` still settles nothing
  {
    const be = backendOf(mod, b);
    const r1 = runOf(roomy, be, 1);
    r1.dr.start();
    go(r1.dr, "a1");
    r1.dr.stop();
    const r2 = runOf(roomy, be, 2);
    r2.dr.start();
    const held = () => (be.now().read("x").state?.man.live ?? []).some((e) => e.held !== undefined);
    const lifted = !held();
    r2.handed[0].done("lost");
    f.ok(r1.handed.length === 1 && r2.handed[0].again && lifted && openOf(be.now(), "x") === 1 && r2.unknown.length === 1,
      `[${b}] after a clean stop (its record lifts the hold), a unit the earlier run handed is not settled by an answer lost (hold lifted ${lifted}; ${openOf(be.now(), "x")} unsettled; ${r2.unknown.length} reported unknown)`);
    r2.dr.wake("x");
    r2.handed[1]?.done("lost");
    f.ok(openOf(be.now(), "x") === 1, `[${b}] nor by a second one`);
    r2.dr.wake("x");
    r2.handed[2]?.done("taken");
    f.ok(openOf(be.now(), "x") === 0, `[${b}] taken, it is settled`);
    // a unit of this run alone, never written, is lost as before
    go(r2.dr, "a2");
    r2.handed[3]?.done("lost");
    f.ok(r2.handed.length === 4 && openOf(be.now(), "x") === 0, `[${b}] a unit only this run handed, answered lost, is settled (${openOf(be.now(), "x")} unsettled)`);
  }
  // R4, O3: every unit a takeover holds, not only the head one: the second unit of a crashed run, answered lost
  {
    const be = backendOf(mod, b);
    const r1 = runOf(roomy, be, 1);
    r1.dr.start();
    go(r1.dr, "a1");
    go(r1.dr, "a2");
    const r2 = runOf(roomy, be, 2);
    r2.dr.start();
    r2.handed[0].done("taken");
    r2.handed[1]?.done("lost");
    f.ok(r2.handed.length === 2 && openOf(be.now(), "x") === 1 && r2.unknown.length === 1, `[${b}] a held unit behind the head one is not settled lost either (${openOf(be.now(), "x")} unsettled)`);
  }
  // the restart reports a breach left pending; the host takes a step from the report, which hands the unit the earlier
  // run may have handed: marked again, counted, and not settled lost
  {
    const be = backendOf(mod, b);
    const r1 = runOf(gen, be, 1, { onBreach: undefined });
    r1.dr.start();
    go(r1.dr, "a1");
    r1.handed[0].done("unknown");
    r1.dr.wake("x");
    r1.handed[1].done("unknown");
    r1.dr.wake("x"); // the second copy, beyond `dup 1`: a breach, pending
    r1.dr.stop();
    let took = false;
    const r2: ReturnType<typeof runOf> = runOf(gen, be, 2, { onBreach: () => { if (!took) { took = true; r2.dr.receive("x", "cli", "Beat", [], { id: "b1", ack: () => {} }); } } });
    r2.dr.start();
    r2.handed[0]?.done("lost");
    f.ok(took && r2.handed[0]?.again && openOf(be.now(), "x") === 1, `[${b}] a step taken from a report of the restart hands the earlier run's unit marked again, and a loss does not settle it (took ${took}; again ${r2.handed[0]?.again}; ${openOf(be.now(), "x")} unsettled)`);
  }
  // a unit of two, its first message settled by a lazy receipt: the rest, handed again, is marked again and counted,
  // but to the VIZ store that answered its attempt
  for (const viz of [false, true]) {
    const pgen = await generatedFor(mod, load(PART_SVC, PART_COMP), "partly");
    const r = runOf(pgen, backendOf(mod, b), 1);
    r.dr.start();
    go(r.dr, "g", []);
    r.handed[0]?.done("unknown", ...(viz ? [{ store: "SV", generation: 1 }] : []));
    r.dr.receive("x", "be", "Rep", [], { id: "rep", ack: () => {} });
    const h = r.handed.map((q) => [q.messages.map((m) => m.msg).join(), q.again]);
    f.ok(JSON.stringify(h) === '[["A,B",false],["B",true]]' && r.breaches.length === (viz ? 0 : 1),
      `[${b}] what a lazy receipt leaves of a unit is handed marked again, ${viz ? "uncounted to the VIZ store that answered it" : "its copy counted"} (${JSON.stringify(h)}; ${JSON.stringify(r.breaches)})`);
  }
  // a store, or a clock, that throws once in the count or in the settlement: the publisher is free
  for (const where of ["count", "taken", "lost", "read"] as const) {
    const be = backendOf(mod, b);
    const r = runOf(roomy, be, 1);
    r.dr.start();
    go(r.dr, "a1");
    if (where === "count") r.handed[0].done("unknown");
    const n0 = r.unknown.length;
    const st = r.st as unknown as Record<"commit" | "read", (...a: unknown[]) => unknown>;
    const op = where === "read" ? "read" : "commit", real = st[op].bind(r.st);
    st[op] = (...a) => { st[op] = real; throw new Error("EIO once"); };
    const e = tryIt(() => { if (where === "count") r.dr.wake("x"); else r.handed[0].done(where === "lost" ? "lost" : "taken"); });
    const told = r.unknown.length - n0, n = r.handed.length;
    r.dr.wake("x");
    f.ok(/EIO once/.test(String(e)) && n === 1 && r.handed.length === 2 && r.handed[1].again && told === (where === "count" ? 0 : 1),
      `[${b}] ${where}: the store throws once: its error thrown, ${where === "count" ? "nothing handed" : "the unit reported unknown"}, and the next wake hands the unit again (${String(e)}; ${r.handed.length} hand-offs; ${told} reported)`);
    // the attempt whose answer `taken` did not commit reached the receiver: a later loss does not settle the unit
    r.handed[1]?.done("lost");
    f.ok(openOf(be.now(), "x") === (where === "lost" ? 0 : 1), `[${b}] ${where}: a later attempt answered lost ${where === "lost" ? "settles the unit, no attempt written" : "does not settle it"} (${openOf(be.now(), "x")} unsettled)`);
    r.dr.wake("x");
    r.handed[2]?.done("taken");
    go(r.dr, "a2");
    f.ok(!r.dr.quarantined("x") && openOf(be.now(), "x") === 1 && r.handed.length === (where === "lost" ? 3 : 4), `[${b}] ${where}: the queue goes on (${r.handed.length} hand-offs, ${openOf(be.now(), "x")} unsettled)`);
  }
  // the host's clock, read by a settlement on an instance with a port of retention by age, throws once
  {
    const be = backendOf(mod, b), handed: DurT.HandOff[] = [];
    let down = false;
    const dr = new mod.D.DurableRuntime(roomy, { store: be.forRun(), generation: 1, transport: (h) => { handed.push(h); }, onBreach: () => {},
      clock: () => { if (down) { down = false; throw new Error("clock down"); } return 1000; } }, { aged: { cli: { expiry: 60_000, skew: 5000 } } });
    dr.start();
    go(dr, "a1");
    down = true;
    const e = tryIt(() => handed[0].done("taken"));
    dr.wake("x");
    handed[1]?.done("taken");
    f.ok(/clock down/.test(String(e)) && handed.length === 2 && openOf(be.now(), "x") === 0, `[${b}] a clock that throws once at a settlement: the queue goes on (${String(e)}; ${handed.length} hand-offs; ${openOf(be.now(), "x")} unsettled)`);
  }
  // the read of the check after a hand-off throws: an answer that came during the hand-off is not settled, so the unit
  // is handed again; one still to come settles it
  for (const sync of [true, false]) {
    const be = backendOf(mod, b);
    let fail = true;
    const r: ReturnType<typeof runOf> = runOf(roomy, be, 1, { transport: (h) => {
      r.handed.push(h);
      if (fail) { fail = false; const real = r.st.read.bind(r.st); r.st.read = () => { r.st.read = real; throw new Error("EIO once"); }; }
      if (sync) h.done(r.handed.length === 1 ? "taken" : "lost");
    } });
    r.dr.start();
    const e = tryIt(() => go(r.dr, "a1"));
    if (sync) r.dr.wake("x"); else r.handed[0].done("taken");
    f.ok(/EIO once/.test(String(e)) && r.handed.length === (sync ? 2 : 1) && openOf(be.now(), "x") === (sync ? 1 : 0),
      `[${b}] the check after a hand-off cannot read, the answer ${sync ? "come: handed again, not settled lost" : "to come: it settles the unit"} (${String(e)}; ${r.handed.length} hand-offs; ${openOf(be.now(), "x")} unsettled)`);
  }
  // attempt 1 deferred by a VIZ store; attempt 2 answered without its headers, or its transport throws, and the check
  // after it cannot read: reported unknown, the store's error (the transport's, when it threw first) thrown before the
  // report's own, and attempt 3 counted
  for (const how of ["answers", "throws"] as const) {
    let told = 0;
    const r: ReturnType<typeof runOf> = runOf(gen, backendOf(mod, b), 1, { onUnknown: () => { told++; throw new Error("the host's report is down"); }, transport: (h) => {
      r.handed.push(h);
      if (r.handed.length === 1) h.done("deferred", { store: "SV", generation: 1 });
      if (r.handed.length !== 2) return;
      const real = r.st.read.bind(r.st);
      r.st.read = () => { r.st.read = real; throw new Error("EIO once"); };
      if (how === "throws") throw new Error("the transport is down");
      h.done("unknown");
    } });
    r.dr.start();
    go(r.dr, "a1");
    const e = tryIt(() => r.dr.wake("x"));
    const n = told;
    r.dr.wake("x");
    f.ok(n === 1 && (how === "throws" ? /transport is down/ : /EIO once/).test(String(e)), `[${b}] the check after a hand-off cannot read, its transport ${how}: reported unknown once, the first error thrown (${n}; ${String(e)})`);
    f.ok(r.handed.length === 3 && r.dr.payload("x")?.mon.dup[1] === 1, `[${b}] an earlier deferral does not vouch for that attempt (its transport ${how}): the next hand-off is counted (${JSON.stringify(r.dr.payload("x")?.mon.dup)})`);
  }
  // an answer of a stale run of the receiver, its settlement cut by the store before it was judged: no answer (R3)
  for (const how of ["lost", "deferred"] as const) {
    const be = backendOf(mod, b);
    const r = runOf(roomy, be, 1);
    r.dr.start();
    go(r.dr, "a1");
    r.handed[0].done("taken", { store: "SV", generation: 2 });
    go(r.dr, "a2");
    const real = r.st.read.bind(r.st);
    r.st.read = () => { r.st.read = real; throw new Error("EIO once"); };
    tryIt(() => r.handed[1].done(how, { store: "SV", generation: 1 }));
    r.dr.wake("x");
    r.handed[2]?.done("lost", { store: "SV", generation: 2 });
    f.ok(r.handed.length === 3 && openOf(be.now(), "x") === 1, `[${b}] a stale run's ${how}, the store throwing before it is judged: a later loss does not settle the unit (${r.handed.length} hand-offs; ${openOf(be.now(), "x")} unsettled)`);
  }
  // the host delivers, from the report of the count, a message that settles the counted unit (a lazy receipt), or its
  // first message: what is settled is not handed again, what is left is, counted once
  {
    const lgen = await generatedFor(mod, load(COPY_SVC, LAZY_COMP), "lazy");
    const be = backendOf(mod, b);
    let once = true;
    const r: ReturnType<typeof runOf> = runOf(lgen, be, 1, { onBreach: () => { if (once) { once = false; r.dr.receive("x", "be", "Rep", [], { id: "rep", ack: () => {} }); go(r.dr, "a2"); } throw new Error("the host's sink is down"); } });
    r.dr.start();
    go(r.dr, "a1");
    r.handed[0].done("unknown");
    const e = tryIt(() => r.dr.wake("x"));
    f.ok(!r.dr.owing("x"), `[${b}] a publisher that goes on after its count's report threw, and hands the next unit, leaves nothing owed (${String(e)})`);
    f.ok(!once && r.handed.length === 2 && !r.handed[1].again && r.handed[1].keys.join() !== r.handed[0].keys.join() && /sink is down/.test(String(e)),
      `[${b}] a unit settled from the report of its count is not handed, the next one is, and the report's error is thrown (${JSON.stringify(r.handed.map((h) => [h.keys.join(), h.again]))}; ${String(e)})`);
    const pgen = await generatedFor(mod, load(PART_SVC, PART_COMP), "partly");
    let first = true;
    const q: ReturnType<typeof runOf> = runOf(pgen, backendOf(mod, b), 1, { onBreach: (_x, br) => { q.breaches.push(...br); if (first) { first = false; q.dr.receive("x", "be", "Rep", [], { id: "rep", ack: () => {} }); } } });
    q.dr.start();
    go(q.dr, "g", []);
    q.handed[0]?.done("unknown");
    q.dr.wake("x");
    const h = q.handed.map((k) => k.messages.map((m) => m.msg).join());
    f.ok(JSON.stringify(h) === '["A,B","B"]' && q.handed[1].again && q.breaches.length === 1, `[${b}] a unit partly settled from the report of its count: what is left is handed, counted once (${JSON.stringify(h)}; ${JSON.stringify(q.breaches)})`);
  }
  // copies the contract's order allows (rule 7: `dup` of a message not the last): no copy out of place, each still a
  // `dup`; a copy in another conversation than its original is one under any order
  const F = (order: string, faults: string) => `contract F { message Go ${order} queue 4 protocol { initial I  I ? Go -> I } }
service S { provides cli: F faults { ${faults} } }`;
  const FC = `component C for S { on cli?Go { } }`;
  const takes1 = (g: Generated, ids: [string, string?][]) => {
    const r = runOf(g, backendOf(mod, b), 1);
    r.dr.start();
    return { r, per: ids.map(([id, key]) => { r.breaches.length = 0; r.dr.receive("x", "cli", "Go", [], { id, ...(key !== undefined ? { key } : {}), ack: () => {} }); return r.breaches.map((t) => (/out of place/.test(t) ? "place" : "budget")).join("+"); }) };
  };
  for (const [name, order, faults, want] of [
    ["none", "order none", "dup 1 on cli", ",,,budget"], ["reorder", "", "dup 1 on cli, reorder 1 on cli", ",,,budget"], ["kept", "", "dup 1 on cli", ",,place,place+budget"],
  ] as const) {
    const g = await generatedFor(mod, load(F(order, faults), FC), `order-${name}`);
    const { per } = takes1(g, [["m1"], ["m2"], ["m1"], ["m1"]]);
    f.ok(per.join() === want, `[${b}] order ${name}: m1, m2, and two copies of m1 under dup 1: the breaches ${JSON.stringify(per)}, not ${want}`);
  }
  {
    const g = await generatedFor(mod, load(KEYED_COPY_SVC.replace("message Go", "message Go order none").replace("dup 1", "dup 9"), KEYED_COPY_COMP), "order-keyed");
    const { per } = takes1(g, [["k1", "#a"], ["k2", "#a"], ["k1", "#a"], ["k1", "#b"], ["k1", "#b"]]);
    f.ok(per.join() === ",,,place,place", `[${b}] order none, a copy in another conversation than its original stays out of place (${JSON.stringify(per)})`);
  }
  // the original's conversation is that of its first take, never that of a copy's or a rejected message's entry; once
  // its commit left the response index, the copy is reported
  {
    const g = await generatedFor(mod, load(KEYED_COPY_SVC.replace("message Go", "message Go order none").replace("dup 1", "dup 9"), KEYED_COPY_COMP), "order-keyed");
    const play = (ids: [string, string][], horizon?: number) => {
      const r = runOf(g, backendOf(mod, b), 1, horizon ? { horizon } : {});
      r.dr.start();
      return ids.map(([key, id]) => { r.breaches.length = 0; r.dr.receive("x", "cli", "Go", [], { id, key, ack: () => {} }); return r.breaches.length; }).join("");
    };
    const got = [play([["#a", "x"], ["#b", "x"], ["#b", "y"], ["#b", "x"]], 2), play([["#a", "x"], ["#a", "y"], ["#a", "x"], ["#a", "x"]]), play([["#a", "x"], ["#a", "y"], ["#a", "z"], ["#a", "x"]], 2)];
    f.ok(got.join() === "0101,0000,0001", `[${b}] order none, copies by their original's first take: ${got.join()}, not 0101,0000,0001`);
    const oc = await generatedFor(mod, load(`type K = opaque
contract OC { key k: K message Open message Close order none protocol { initial I  I ? Open -> O  O ? Close -> I } }
service S { provides cli: OC max 4 faults { dup 9 on cli } }`, OC_COMP), "order-keyed-reject");
    const r = runOf(oc, backendOf(mod, b), 1);
    r.dr.start();
    const outs = ([["#b", "Open", "b0"], ["#b", "Close", "b1"], ["#b", "Close", "x"], ["#a", "Open", "a0"], ["#a", "Close", "x"], ["#b", "Open", "b2"], ["#b", "Close", "x"]] as const)
      .map(([key, m, id]) => r.dr.receive("x", "cli", m, [], { id, key, ack: () => {} }).outcome);
    f.ok(outs[2] === "rejected" && outs[6] === "received" && r.breaches.length === 1 && /out of place/.test(r.breaches[0]), `[${b}] order none, a message rejected in one conversation and taken in another: its copy in the first is out of place (${outs.join()}; ${JSON.stringify(r.breaches)})`);
  }
  // `lastId` is the client's last message: a copy out of place does not move it
  {
    const g = await generatedFor(mod, load(F("", "dup 9 on cli"), FC), "last-id");
    const { per, r } = takes1(g, [["m1"], ["m2"], ["m1"], ["m1"], ["m2"]]);
    f.ok(per.join() === ",,place,place,", `[${b}] after a copy out of place, the next one is reported too, and the resend of the last message is not (${JSON.stringify(per)}; ${JSON.stringify(r.dr.payload("x")?.mon.last)})`);
  }
  // Q16: a unit whose every attempt one VIZ store deferred, before the port learned any peer, is not counted; with one
  // attempt answered without the headers, or by another store, it is
  for (const [name, answers, want] of [["one store", ["SV", "SV"], 0], ["no headers", ["SV", undefined], 1], ["two stores", ["SV", "SW"], 1]] as const) {
    const be = backendOf(mod, b);
    const r = runOf(gen, be, 1);
    r.dr.start();
    go(r.dr, "a1");
    for (const s of answers) { r.handed[r.handed.length - 1].done(s === undefined ? "unknown" : "deferred", ...(s === undefined ? [] : [{ store: s, generation: 1 }])); r.dr.wake("x"); }
    f.ok(r.handed.length === 3 && r.handed[2].again && r.dr.payload("x")?.peers.log === undefined && (r.dr.payload("x")?.mon.dup[1] ?? 0) === want,
      `[${b}] no peer learned, a unit deferred then handed again (${name}): ${want} counted (${JSON.stringify(r.dr.payload("x")?.mon.dup)}; ${r.handed.length} hand-offs)`);
  }
  await settleErrors(mod, f, b);
}

/** The gate `settle`, continued: the store throws after a commit, or at the restart; the notes of Lemma U on units of
 *  several messages and on several queues; holds; copies in units */
async function settleErrors(mod: Mod, f: Fails, b: Backend): Promise<void> {
  const gen = await generatedFor(mod, load(COPY_SVC, COPY_COMP), "copies");
  const roomy = await generatedFor(mod, load(COPY_SVC.replace("dup 1 on log", "dup 9 on log"), COPY_COMP), "copies-roomy");
  const pgen = await generatedFor(mod, load(PART_SVC, PART_COMP), "partly");
  const tryIt = (fn: () => unknown) => { try { fn(); return undefined; } catch (e) { return e as Error; } };
  type Run = { st: StoreT.Store; dr: DurT.DurableRuntime; handed: DurT.HandOff[]; breaches: string[]; unknown: DurT.HandOff[] };
  const runOf = (g: Generated, be: ReturnType<typeof backendOf>, n: number, o: Partial<DurT.DurableOptions> = {}): Run => {
    const st = be.forRun();
    const handed: DurT.HandOff[] = [], breaches: string[] = [], unknown: DurT.HandOff[] = [];
    const dr = new mod.D.DurableRuntime(g, { store: st, generation: n, clock: () => 1000, transport: (h) => { handed.push(h); },
      onBreach: (_x, br) => { breaches.push(...br); }, onUnknown: (_x, h) => { unknown.push(h); }, ...o });
    return { st, dr, handed, breaches, unknown };
  };
  const go = (dr: DurT.DurableRuntime, id: string, values: number[] = [1]) => dr.receive("x", "cli", "Go", values, { id, ack: () => {} });
  type Op = (...a: unknown[]) => unknown;
  /** the store's next `op` throws; `after`: its next commit is made, then the read after it throws */
  const failNext = (r: { st: StoreT.Store }, op: "read" | "commit") => { const st = r.st as unknown as Record<string, Op>, real = st[op].bind(r.st); st[op] = () => { st[op] = real; throw new Error("EIO once"); }; };
  const failAfterCommit = (r: { st: StoreT.Store }) => { const st = r.st as unknown as Record<string, Op>, real = st.commit.bind(r.st); st.commit = (...a) => { const v = real(...a); st.commit = real; failNext(r, "read"); return v; }; };

  // Q16: the count is committed and the check after it cannot read: the next wake hands the unit on that count, and
  // the breach a count recorded is reported once, whichever wake reports it
  {
    const r = runOf(gen, backendOf(mod, b), 1);
    r.dr.start();
    go(r.dr, "a1");
    r.handed[0].done("unknown");
    failAfterCommit(r);
    const e = tryIt(() => r.dr.wake("x"));
    const n = r.handed.length;
    r.dr.wake("x");
    f.ok(/EIO once/.test(String(e)) && n === 1 && r.handed.length === 2 && r.dr.payload("x")?.mon.dup[1] === 1 && r.breaches.length === 0,
      `[${b}] a count committed whose check cannot read is the count of the next hand-off: 1 copy, no breach (${String(e)}; ${JSON.stringify(r.dr.payload("x")?.mon.dup)}; ${JSON.stringify(r.breaches)})`);
    r.handed[1]?.done("unknown");
    failAfterCommit(r);
    tryIt(() => r.dr.wake("x"));
    const early = r.breaches.length;
    r.dr.wake("x");
    f.ok(early === 0 && r.handed.length === 3 && r.breaches.length === 1,
      `[${b}] the breach a count recorded is reported at the next wake, once, when its check cannot read (${JSON.stringify(r.breaches)}; ${r.handed.length} hand-offs; ${JSON.stringify(r.dr.payload("x")?.mon.dup)})`);
    r.handed[2]?.done("unknown");
    r.dr.wake("x");
    f.ok(r.handed.length === 4 && r.breaches.length === 2, `[${b}] the hand-off after it is counted again (${JSON.stringify(r.breaches)})`);
  }
  // a count the store refused is none: the next hand-off is counted
  {
    const r = runOf(gen, backendOf(mod, b), 1);
    r.dr.start();
    go(r.dr, "a1");
    r.handed[0].done("unknown");
    failNext(r, "commit");
    tryIt(() => r.dr.wake("x"));
    r.dr.wake("x");
    f.ok(r.handed.length === 2 && r.dr.payload("x")?.mon.dup[1] === 1, `[${b}] a count whose commit threw is made at the next wake (${r.handed.length} hand-offs; ${JSON.stringify(r.dr.payload("x")?.mon.dup)})`);
  }
  // the re-read after the count's report throws: the publisher is free, and the unit is not counted twice; a host that
  // stops the run from that report has nothing handed after it
  {
    let arm = false;
    const r: Run = runOf(gen, backendOf(mod, b), 1, { onBreach: (_x, br) => { r.breaches.push(...br); if (arm) { arm = false; failNext(r, "read"); } } });
    r.dr.start();
    go(r.dr, "a1");
    r.handed[0].done("unknown");
    r.dr.wake("x");
    r.handed[1].done("unknown");
    arm = true;
    const e = tryIt(() => r.dr.wake("x")), n = r.handed.length;
    r.dr.wake("x");
    f.ok(/EIO once/.test(String(e)) && n === 2 && r.handed.length === 3 && r.breaches.length === 1,
      `[${b}] the read after the report of a count throws: the publisher is free, the unit handed at the next wake on the same count (${String(e)}; ${r.handed.length} hand-offs; ${JSON.stringify(r.breaches)})`);
    let stop = false;
    const q: Run = runOf(gen, backendOf(mod, b), 1, { onBreach: () => { if (stop) q.dr.stop(); } });
    q.dr.start();
    go(q.dr, "a1");
    q.handed[0].done("unknown");
    q.dr.wake("x");
    q.handed[1].done("unknown");
    stop = true;
    tryIt(() => q.dr.wake("x"));
    f.ok(q.handed.length === 2, `[${b}] the host stops the run from the report of a count: nothing is handed after it (${q.handed.length} hand-offs, 2 expected)`);
  }
  // the settlement is committed and the check after it cannot read: the unit is settled, so not reported unknown, and
  // the next wake hands the next unit
  {
    const be = backendOf(mod, b), r = runOf(roomy, be, 1);
    r.dr.start();
    go(r.dr, "a1");
    go(r.dr, "a2");
    failAfterCommit(r);
    const e = tryIt(() => r.handed[0].done("taken"));
    const left = openOf(be.now(), "x");
    r.dr.wake("x");
    f.ok(/EIO once/.test(String(e)) && left === 1 && r.unknown.length === 0 && r.handed.length === 2 && !r.handed[1].again,
      `[${b}] a settlement committed whose check cannot read: settled, not reported unknown, and the next unit handed at the next wake (${String(e)}; ${left} unsettled; ${r.unknown.length} reported; ${r.handed.length} hand-offs)`);
  }
  // rule H: a settlement cut by the store, whose onUnknown throws: the store's error is thrown; an answer that stops the
  // run (412, the store fenced) or a store breach at the settlement is not an unknown outcome
  {
    const r = runOf(roomy, backendOf(mod, b), 1, { onUnknown: () => { throw new Error("the host's report is down"); } });
    r.dr.start();
    go(r.dr, "a1");
    failNext(r, "commit");
    const e = tryIt(() => r.handed[0].done("taken"));
    f.ok(/EIO once/.test(String(e)), `[${b}] a settlement cut by the store, the onUnknown throwing: the store's error is thrown (${String(e)})`);
    for (const how of ["fenced", "store fenced", "breach"] as const) {
      const q = runOf(roomy, backendOf(mod, b), 1);
      q.dr.start();
      go(q.dr, "a1");
      if (how === "store fenced") q.st.fence(5);
      if (how === "breach") (q.st as unknown as Record<string, Op>).commit = () => "conflict";
      tryIt(() => q.handed[0].done(how === "fenced" ? "fenced" : "taken", { store: "SV", generation: 1 }));
      f.ok(q.unknown.length === 0 && (how === "breach" ? q.dr.quarantined("x") : q.dr.isStopped), `[${b}] ${how} at the settlement: the run stopped, or the instance quarantined, and no unit reported unknown (${q.unknown.length})`);
    }
  }
  // an entry the host takes from the report of a store breach, while the restart checks the instances: refused, since an
  // instance not checked yet has no note of the units an earlier run handed (Lemma U): none is settled lost
  {
    const be = backendOf(mod, b), r1 = runOf(roomy, be, 1);
    r1.dr.start();
    for (const x of ["w", "x", "y"]) r1.dr.receive(x, "cli", "Go", [1], { id: `${x}1`, ack: () => {} });
    r1.dr.stop();
    const st = be.forRun();
    const cut = new Proxy(st, { get(t, k) {
      const v = Reflect.get(t, k, t) as unknown;
      if (typeof v !== "function") return v;
      if (k !== "read") return v.bind(t);
      return (x: string) => { const D = t.read(x); if (x !== "x" || !D.state) return D; const records = new Map(D.records); records.delete([...records.keys()][0]!); return { ...D, records }; };
    } });
    const handed: DurT.HandOff[] = [], got: string[] = [];
    const r = new mod.D.DurableRuntime(roomy, { store: cut, generation: 2, clock: () => 1000, transport: (h) => { handed.push(h); if (h.entity === "y") h.done("lost"); },
      onStoreBreach: (x) => { for (const [y, fn] of [["y", () => r.receive("y", "cli", "Go", [2], { id: "y2", ack: () => {} })], ["w", () => r.wake("w")]] as const) got.push(`${x}: ${y} ${tryIt(fn) === undefined ? "taken" : "refused"}`); } });
    tryIt(() => r.start());
    f.ok(got.join() === "x: y refused,x: w refused" && r.quarantined("x") && openOf(be.now(), "y") === 1 && handed.some((h) => h.entity === "y" && h.again),
      `[${b}] an entry taken from the report of a store breach during the restart's checks is refused, and no unit of an earlier run is settled lost (${got.join()}; y: ${openOf(be.now(), "y")} unsettled, 1 expected)`);
  }
  // the restart meets an instance it cannot read: it is cut before it takes an entry, so no unit is handed as a first
  // hand-off, and a new run, which notes it, does not settle it lost
  {
    const be = backendOf(mod, b), r1 = runOf(roomy, be, 1);
    r1.dr.start();
    go(r1.dr, "a1");
    r1.dr.stop();
    const r = runOf(roomy, be, 2);
    failNext(r, "read");
    const e = tryIt(() => r.dr.start());
    const e2 = tryIt(() => r.dr.receive("x", "cli", "Beat", [], { id: "b1", ack: () => {} }));
    r.handed[0]?.done("lost");
    f.ok(/EIO once/.test(String(e)) && e2 !== undefined && r.handed.length === 0 && openOf(be.now(), "x") === 1,
      `[${b}] a restart cut by a read takes no entry (${String(e)}; then ${String(e2)}; ${r.handed.length} hand-offs; ${openOf(be.now(), "x")} unsettled)`);
    f.ok(/started once/.test(String(tryIt(() => r.dr.start()))), `[${b}] nor is it made again by the same run`);
    // once every instance is checked, a read that throws cuts its own instance only: the others are recovered
    const be2 = backendOf(mod, b), p1 = runOf(roomy, be2, 1);
    p1.dr.start();
    for (const x of ["x", "y"]) p1.dr.receive(x, "cli", "Go", [1], { id: `${x}1`, ack: () => {} });
    const p2 = runOf(roomy, be2, 2, { hook: (at) => { if (at === "rho2") failNext(p2, "read"); } });
    const e3 = tryIt(() => p2.dr.start());
    f.ok(/EIO once/.test(String(e3)) && ["x", "y"].every((x) => p2.handed.some((h) => h.entity === x && h.again)),
      `[${b}] a read that throws after the checks of a restart cuts no other instance (${String(e3)}; handed ${p2.handed.map((h) => h.entity).join()})`);
  }
  // Lemma U, the notes of the restart: every entry of a unit of several messages, one queue as another, and no unit
  // behind the head one, which no run handed
  {
    const be = backendOf(mod, b), r1 = runOf(pgen, be, 1);
    r1.dr.start();
    go(r1.dr, "g", []);
    r1.dr.stop();
    const r = runOf(pgen, be, 2);
    r.dr.start();
    r.dr.receive("x", "be", "Rep", [], { id: "rep", ack: () => {} });
    r.handed[0].done("lost"); // (its first message settled by the reply, and B still in flight)
    f.ok(openOf(be.now(), "x") === 1, `[${b}] what a lazy receipt leaves of a unit the earlier run handed is not settled lost (${openOf(be.now(), "x")} unsettled)`);
    const two = await generatedFor(mod, load(COPY_SVC.replace("dup 1 on log", "dup 9 on log, dup 9 on be"), COPY_COMP.replace("send log!Put(n)", "send log!Put(n) send be!Req")), "copies-two-queues");
    const be2 = backendOf(mod, b), t1 = runOf(two, be2, 1);
    t1.dr.start();
    go(t1.dr, "a1");
    t1.dr.stop();
    const t = runOf(two, be2, 2);
    t.dr.start();
    for (const h of [...t.handed]) h.done("lost");
    f.ok(t.handed.length === 2 && t.handed.every((h) => h.again) && openOf(be2.now(), "x") === 2, `[${b}] the head unit of every queue of the earlier run, answered lost, stays in flight (${JSON.stringify(t.handed.map((h) => h.again))}; ${openOf(be2.now(), "x")} unsettled)`);
    const be3 = backendOf(mod, b), c1 = runOf(roomy, be3, 1);
    c1.dr.start();
    go(c1.dr, "a1");
    go(c1.dr, "a2");
    c1.dr.stop();
    const c = runOf(roomy, be3, 2);
    c.dr.start();
    c.handed[0].done("taken");
    c.handed[1]?.done("lost");
    f.ok(c.handed.length === 2 && openOf(be3.now(), "x") === 0, `[${b}] after a clean stop, a unit behind the head one, which no run handed, is settled lost (${openOf(be3.now(), "x")} unsettled)`);
  }
  // Q16: a unit deferred by another store than the port's learned peer is counted; so is one whose last try had no
  // headers (`bare`), its check unable to read; and a transport that threw may have written the unit all the same
  {
    const r = runOf(roomy, backendOf(mod, b), 1);
    r.dr.start();
    go(r.dr, "a1");
    r.handed[0].done("taken", { store: "SV", generation: 1 });
    go(r.dr, "a2");
    r.handed[1].done("deferred", { store: "SW", generation: 1 });
    r.dr.wake("x");
    f.ok(r.dr.payload("x")?.mon.dup[1] === 1, `[${b}] the peer learned, a unit another store deferred is counted when handed again (${JSON.stringify(r.dr.payload("x")?.mon.dup)})`);
    const q: Run = runOf(roomy, backendOf(mod, b), 1, { transport: (h) => { q.handed.push(h); if (q.handed.length === 1) { failNext(q, "read"); h.done("lost", { store: "SV", generation: 1 }, [], true); } } });
    q.dr.start();
    tryIt(() => go(q.dr, "a1"));
    q.dr.wake("x");
    f.ok(q.handed.length === 2 && q.dr.payload("x")?.mon.dup[1] === 1, `[${b}] the check after a hand-off cannot read, the last try answered without the headers: counted when handed again (${JSON.stringify(q.dr.payload("x")?.mon.dup)})`);
    const be = backendOf(mod, b);
    const t: Run = runOf(roomy, be, 1, { transport: (h) => { t.handed.push(h); if (t.handed.length === 1) { failNext(t, "read"); throw new Error("the transport is down"); } } });
    t.dr.start();
    tryIt(() => go(t.dr, "a1"));
    t.dr.wake("x");
    t.handed[1]?.done("lost");
    f.ok(t.handed.length === 2 && openOf(be.now(), "x") === 1, `[${b}] the transport threw and the check cannot read: a later loss does not settle the unit (${openOf(be.now(), "x")} unsettled)`);
  }
  // the fence echoed with what the report of a count left of a unit is the one the step taken from that report recorded
  {
    let on = false;
    const r: Run = runOf(pgen, backendOf(mod, b), 1, { onBreach: () => { if (on) { on = false; r.dr.receive("x", "be", "Rep", [], { id: "rep2", from: "SV", generation: 5, ack: () => {} }); } } });
    r.dr.start();
    go(r.dr, "g1", []);
    r.handed[0].done("taken", { store: "SV", generation: 1 });
    r.dr.receive("x", "be", "Rep", [], { id: "rep1", from: "SV", generation: 1, ack: () => {} });
    go(r.dr, "g2", []);
    r.handed[1].done("unknown");
    on = true;
    r.dr.wake("x");
    f.ok(!on && r.handed[2]?.echo?.generation === 5, `[${b}] a hand-off after the report of its count echoes the fence of the step taken from it (${JSON.stringify(r.handed.map((h) => h.echo))})`);
  }
  // a hold (the receiver's deferral, or the transport's own) is the unit's, what a lazy receipt leaves of it included;
  // the hold of an earlier hand-off is none
  for (const how of ["deferred", "hold"] as const) {
    let release: (() => void) | undefined;
    const r = runOf(pgen, backendOf(mod, b), 1, { onDeferred: (_x, _h, rel) => { release = rel; } });
    r.dr.start();
    go(r.dr, "g", []);
    r.handed[0].done("unknown", { store: "SV", generation: 1 });
    r.dr.wake("x");
    if (how === "deferred") r.handed[1].done("deferred", { store: "SV", generation: 1 });
    else { release = r.handed[1].hold(); r.handed[1].done("unknown", { store: "SV", generation: 1 }); }
    r.dr.wake("x");
    const n = r.handed.length;
    r.dr.receive("x", "be", "Rep", [], { id: "rep", ack: () => {} });
    r.dr.wake("x");
    const m = r.handed.length;
    release?.();
    r.dr.wake("x");
    f.ok(n === 2 && m === 2 && r.handed.length === 3 && r.handed[2].messages.map((q) => q.msg).join() === "B",
      `[${b}] a unit ${how === "hold" ? "its transport holds" : "deferred"}, partly settled by a lazy receipt: what is left waits for the release (${n}, ${m}, ${r.handed.length} hand-offs; 2, 2, 3 expected)`);
  }
  {
    const r = runOf(roomy, backendOf(mod, b), 1);
    r.dr.start();
    go(r.dr, "a1");
    r.handed[0].done("unknown");
    r.dr.wake("x");
    r.handed[1].done("unknown");
    r.handed[0].hold();
    r.dr.wake("x");
    f.ok(r.handed.length === 3, `[${b}] the hold of an earlier hand-off of a unit is none (${r.handed.length} hand-offs, 3 expected)`);
  }
  // copies under `order none` that a unit holds, and an id taken anew once it left the ids kept
  {
    const g = await generatedFor(mod, load(KEYED_COPY_SVC.replace("message Go", "message Go order none").replace("dup 1", "dup 9"), KEYED_COPY_COMP), "order-keyed");
    const play = (steps: [string, ...string[]][], o: Partial<DurT.DurableOptions> = {}) => {
      const r = runOf(g, backendOf(mod, b), 1, o);
      r.dr.start();
      return steps.map(([key, ...ids]) => {
        r.breaches.length = 0;
        if (ids.length === 1) r.dr.receive("x", "cli", "Go", [], { id: ids[0], key, ack: () => {} });
        else r.dr.receiveUnit("x", "cli", ids.map((id) => ({ msg: "Go", values: [], id })), { key, ack: () => {} });
        return r.breaches.length;
      }).join("");
    };
    const got = [play([["#a", "m1", "m2", "m1"]]), play([["#a", "m1", "m2"], ["#a", "m3"], ["#a", "m2"], ["#a", "m1"]]), play([["#a", "x"], ["#a", "y"], ["#a", "z"], ["#b", "x"], ["#b", "w"], ["#b", "x"]], { idHorizon: 2 })];
    f.ok(got.join() === "0,0000,000000", `[${b}] order none: a copy within its unit, copies of a unit's members, and of an id taken anew in another conversation, are in place (${got.join()})`);
  }
}

async function gateOL(mod: Mod, f: Fails, b: Backend): Promise<void> {
  const impl = await implGen(mod);
  const be = backendOf(mod, b);
  const run = (g: number) => {
    const breaches: Extract<StoreT.CheckResult, { verdict: "breach" }>[] = [];
    const dr = new mod.D.DurableRuntime(impl, { store: be.forRun(), generation: g, clock: () => 1000, transport: () => {}, onStoreBreach: (_x, r) => { breaches.push(r); } });
    dr.start();
    return { dr, breaches };
  };
  const A = run(1);
  pause(A.dr.steps.receive("x", "cli", "Go", [1], { id: "o1", ack: () => {} }), "chi4"); // run 1 never resumes
  const B = run(2);
  B.dr.receive("x", "cli", "Go", [2], { id: "o2", ack: () => {} });
  const tomb = () => be.now().read("x").state?.man.tomb ?? [];
  f.ok(tomb().some((t) => t.gens.includes(1)), `[${b}] the takeover of a run that did not stop leaves a tombstone (R6)`);
  let refused = false;
  try { mod.D.operatorStop(be.now(), [1], { reason: " ", log: () => {} }); } catch { refused = true; }
  f.ok(refused && be.now().stopRecord(1) === undefined, `[${b}] the operator's command needs a reason`);
  let threw = false;
  try { mod.D.operatorStop(be.now(), [1], { reason: "killed", log: () => { throw new Error("the log is down"); } }); } catch { threw = true; }
  f.ok(threw && be.now().stopRecord(1) === undefined, `[${b}] the command is logged before its stop record is written: a log that fails writes none`);
  const lines: string[] = [];
  const r = mod.D.operatorStop(be.now(), [1], { reason: "run 1's process was killed", log: (l) => lines.push(l), at: "2026-12-18T00:00:00.000Z" });
  f.ok(r.written.join() === "1" && lines.length === 1 && lines[0].includes("STOP-1"), `[${b}] the command writes the stop record of the generation named, and logs it: ${JSON.stringify(lines)}`);
  f.ok(mod.D.byOperator(be.now().stopRecord(1)), `[${b}] the stop record says it is the operator's (OL): ${JSON.stringify(be.now().stopRecord(1))}`);
  const again = mod.D.operatorStop(be.now(), [1], { reason: "again", log: (l) => lines.push(l) });
  f.ok(again.written.length === 0 && again.already.join() === "1" && lines.length === 1, `[${b}] a generation whose stop record is written is left as it is`);
  const marked = tomb().filter((t) => t.gens.includes(1)).length;
  // O2 (b): the holds of generation 2 on run 1's records, lifted by the same stop record
  const held = () => (be.now().read("x").state?.man.live ?? []).filter((e) => e.held !== undefined);
  const holds = held().length;
  B.dr.receive("x", "cli", "Go", [3], { id: "o3", ack: () => {} });
  const mon = B.dr.monitors();
  f.ok(!tomb().length && marked > 0 && holds > 0 && mon.operatorLifts === marked + holds && mon.operatorStops.join() === "1",
    `[${b}] the next commit lifts the tombstones and the holds (O2 (b)) on the operator's stop record, and the lifts are counted: ${JSON.stringify(mon)}, ${marked} tombstones, ${holds} holds, ${JSON.stringify(tomb())}`);
  f.ok(!held().length, `[${b}] no hold is left on the records of the run the operator stopped (O2 (b)): ${JSON.stringify(held())}`);
  // a stop record that cannot be read (an I/O error) does not stop the restart: a notice, and it is read again at the
  // next listing, where it is found the operator's; when it stays unreadable until after a commit, the commit between lifts the tombstones
  // before the record is read, and its lifts are counted once it is
  for (const fails of [1, 2]) {
    const be2 = backendOf(mod, b);
    const C1 = new mod.D.DurableRuntime(impl, { store: be2.forRun(), generation: 1, clock: () => 1000, transport: () => {} });
    C1.start();
    pause(C1.steps.receive("x", "cli", "Go", [1], { id: "u1", ack: () => {} }), "chi4");
    const C2 = new mod.D.DurableRuntime(impl, { store: be2.forRun(), generation: 2, clock: () => 1000, transport: () => {} });
    C2.start();
    C2.receive("x", "cli", "Go", [2], { id: "u2", ack: () => {} });
    mod.D.operatorStop(be2.now(), [1], { reason: "run 1's process was killed", log: () => {} });
    // run 3's commit raises the holds of generation 2 on the unsettled entries to 3 (R4): run 2 has not stopped, so
    // they stay. The tombstones of run 1 are lifted on the operator's record, and so are the holds of 2 on entries
    // already settled, which R4 does not raise (only run 1 is below them)
    const live2 = be2.now().read("x").state?.man.live ?? [];
    const marked2 = (be2.now().read("x").state?.man.tomb ?? []).filter((t) => t.gens.includes(1)).length
      + live2.filter((e) => e.held !== undefined && e.kind === "outbox" && e.status === "settled").length;
    const holds2 = live2.filter((e) => e.held !== undefined && e.kind === "outbox" && e.status === "unsettled").length;
    let failing = fails === 2 ? Infinity : 1; // 2: unreadable until the commit between has lifted the tombstones
    const st = be2.forRun();
    const flaky = new Proxy(st, { get(t, k) {
      if (k === "stopRecord") return (g: number) => { if (failing > 0) { failing--; throw new Error("EIO: the record cannot be read"); } return t.stopRecord(g); };
      const v = Reflect.get(t, k, t) as unknown;
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(t) : v;
    } });
    const notices: string[] = [];
    const C3 = new mod.D.DurableRuntime(impl, { store: flaky, generation: 3, clock: () => 1000, transport: () => {}, onNotice: (n) => { notices.push(n); } });
    let startErr: unknown;
    try { C3.start(); } catch (e) { startErr = e; }
    f.ok(startErr === undefined && notices.some((n) => n.includes("could not be read")), `[${b}] a stop record that cannot be read is a notice; the restart goes on (${String(startErr)}; ${JSON.stringify(notices)})`);
    // 2: an instance z listed while the record is unreadable, x's commit lifting the tombstones, then a read of z, which
    // has nothing waiting: only the unread record makes it list again
    if (fails === 2) C3.receive("z", "cli", "Go", [1], { id: "z1", ack: () => {} });
    C3.receive("x", "cli", "Go", [3], { id: "u3", ack: () => {} });
    if (fails === 2) { failing = 0; C3.receive("z", "cli", "Go", [2], { id: "z2", ack: () => {} }); }
    const mon3 = C3.monitors();
    const holds3 = (be2.now().read("x").state?.man.live ?? []).filter((e) => e.held === 3).length;
    f.ok(holds2 > 0 && holds3 >= holds2, `[${b}] the holds run 3 raises over run 2's (which has not stopped) stay: no stop record lifts them (${holds2} held by 2, ${holds3} by 3)`);
    f.ok(mon3.operatorStops.join() === "1" && mon3.operatorLifts === marked2 && marked2 > 0, `[${b}] it is read again at the next listing: found the operator's, its lifts counted, also those made before it was read (${fails === 2 ? "unreadable through a commit" : "one failed read"}; ${JSON.stringify(mon3)}, ${marked2} marked)`);
  }
  if (b === "memory") {
    // a store breach lists the operator's stop records (a rollback of y on the reference store)
    const st = be.now() as StoreT.MemoryStore;
    B.dr.receive("y", "cli", "Go", [1], { id: "q1", ack: () => {} });
    const S0 = st.read("y").state!;
    B.dr.receive("y", "cli", "Go", [2], { id: "q2", ack: () => {} });
    st.write("y", S0);
    try { B.dr.receive("y", "cli", "Go", [3], { id: "q3", ack: () => {} }); } catch { /* the breach */ }
    const listed = B.breaches[0]?.named.operator ?? [];
    f.ok(listed.some((o) => o.g === 1 && mod.D.byOperator(o.notice)), `a store breach lists the operator's stop records: ${JSON.stringify(listed)}`);
  }
}

/** A server that records each request; it answers 200, a status of the test's, or forwards to another server (with the
 *  answer's fencing headers). */
interface Recorder { url: string; reqs: { path: string; headers: Record<string, string>; body: string }[]; mode: { status?: number; headers?: Record<string, string>; forward?: string }; close(): Promise<void> }
async function recorder(): Promise<Recorder> {
  const r: Recorder = { url: "", reqs: [], mode: {}, close: async () => {} };
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      const headers = Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, String(v)]));
      r.reqs.push({ path: req.url ?? "", headers, body });
      const to = r.mode.forward;
      if (!to) { res.writeHead(r.mode.status ?? 200, { "content-type": "application/json", ...r.mode.headers }); res.end("{}"); return; }
      const fwd = Object.fromEntries(Object.entries(headers).filter(([k]) => k.startsWith("viz-") || ["content-type", "message-id", "idempotency-key", "conversation-key"].includes(k)));
      fetch(to + (req.url ?? ""), { method: "POST", headers: fwd, body }).then(async (a) => {
        const text = await a.text();
        const out: Record<string, string> = { "content-type": "application/json" };
        for (const k of ["viz-store", "viz-generation", "idempotent-replayed"]) { const v = a.headers.get(k); if (v !== null) out[k] = v; }
        res.writeHead(a.status, out);
        res.end(text);
      }, () => { res.destroy(); });
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  r.url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  r.close = () => new Promise((ok) => { server.closeAllConnections(); server.close(() => ok()); });
  return r;
}
const post = (base: string, where: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(base + where, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
const until = async (cond: () => boolean, ms = 3000) => { const t = performance.now(); while (!cond() && performance.now() - t < ms) await new Promise((r) => setTimeout(r, 5)); return cond(); };

/** The HTTP adapter's durable mode (F4, Q8, durable-op6.md 2.2 to 2.4), on the store `b` */
async function gateHttp(mod: Mod, f: Fails, b: Backend): Promise<void> {
  const sink = await sinkGen(mod), impl = await implGen(mod);
  const beA = backendOf(mod, b), beB = backendOf(mod, b);
  const cli = await recorder(), prox = await recorder();
  const servers: HttpT.DurableHttp[] = [];
  // a server whose test does not check the adapter's own onBreach (which writes to stderr) gets a hook that drops
  // the breaches; `own: true` keeps the adapter's. This gate is M4b-1's wire, the fencing headers taken from anyone:
  // since M4c (durable-op6.md 11) that is the explicit opt-out `peerAuth: "none"` (its notice at the start dropped),
  // and the gate peer-auth checks the default and the keys
  const serve = async (g: Generated, o0: HttpT.DurableHttpOptions, own = false) => {
    const o: HttpT.DurableHttpOptions = { peerAuth: "none", onNotice: () => {}, ...o0 };
    const s = await mod.H.serveDurable(g, own || o.onBreach ? o : { ...o, onBreach: () => {} });
    servers.push(s);
    return s;
  };
  try {
    const B = await serve(sink, { store: beB.forRun(), generation: 1, peers: {}, clock: () => 1000 });
    prox.mode = { forward: B.url };
    const optsA = (g: number, o: Partial<HttpT.DurableHttpOptions> = {}): HttpT.DurableHttpOptions => ({ store: beA.forRun(), generation: g, peers: { cli: cli.url, log: prox.url }, clock: () => 1000, retryDelay: 20, attempts: 2, timeout: 3000, ...o });
    let A = await serve(impl, optsA(1));
    const sidA = A.runtime.storeId, sidB = B.runtime.storeId;
    const r1 = await post(A.url, "/v0/x/cli/Go", { n: 2 }, { "message-id": "c1" });
    const b1 = await r1.text();
    f.ok(r1.status === 200 && JSON.parse(b1).outcome === "received" && r1.headers.get("viz-store") === sidA && r1.headers.get("viz-generation") === "1", `[${b}] the acknowledgement is the response, with Viz-Store and Viz-Generation (${r1.status} ${b1})`);
    await A.idle();
    const unitReq = prox.reqs.find((q) => q.path === "/v0/x/log");
    const msgs = unitReq ? (JSON.parse(unitReq.body) as { messages: { id: string }[] }).messages : [];
    f.ok(!!unitReq && msgs.length === 2 && unitReq.headers["viz-store"] === sidA && unitReq.headers["viz-generation"] === "1" && unitReq.headers["viz-fence"] === undefined,
      `[${b}] a unit of two messages is one POST to the unit path, with the sender's store and generation, and no echo before an answer: ${JSON.stringify(unitReq?.headers)}`);
    const PB = B.runtime.payload("x");
    f.ok(PB?.fence[sidA] === 1 && (PB.index.log ?? []).length === 1 && PB.index.log[0].ids.length === 2, `[${b}] the receiver takes the unit in one commit, and sets the sender's generation in its fence (R3)`);
    f.ok(A.runtime.payload("x")?.fence[sidB] === 1, `[${b}] the sender's settlement takes the receiver's generation from its answer`);
    const cliUnit = cli.reqs.find((q) => q.path === "/v0/x/cli");
    f.ok(!!cliUnit && cliUnit.headers["viz-generation"] === "1" && cliUnit.headers["viz-store"] === sidA, `[${b}] the replies to the client are one unit, with the fencing headers`);
    // Q8: a repeated request is answered from the commit record, with no step and no commit
    const v0 = beA.now().read("x").state?.v;
    const r2 = await post(A.url, "/v0/x/cli/Go", { n: 2 }, { "message-id": "c1" });
    f.ok(r2.headers.get("idempotent-replayed") === "true" && (await r2.text()) === b1 && beA.now().read("x").state?.v === v0, `[${b}] a repeated request is answered from the commit record, Idempotent-Replayed, nothing committed (Q8)`);
    const r2b = await post(A.url, "/v0/x/cli/Go", { n: 1 }, { "message-id": "c9", "idempotency-key": "c8" });
    f.ok(r2b.status === 400, `[${b}] a request whose Message-Id and Idempotency-Key differ is refused (the key is the message id)`);
    // F4: across a restart (a crash: no stop record), from the store
    await A.close({ stop: false });
    A = await serve(impl, optsA(2));
    const r3 = await post(A.url, "/v0/x/cli/Go", { n: 2 }, { "idempotency-key": "c1" });
    f.ok(r3.headers.get("idempotent-replayed") === "true" && (await r3.text()) === b1 && A.runtime.storeId === sidA, `[${b}] after a restart, a repeated request is answered from the store (F4), by a run of the same store id`);
    // R3 over the wire: the newer run's hand-off echoes the receiver's generation; the receiver refuses the older one
    await post(A.url, "/v0/x/cli/Go", { n: 1 }, { "message-id": "c2" });
    await A.idle();
    const h2 = prox.reqs.filter((q) => q.path === "/v0/x/log").at(-1);
    f.ok(h2?.headers["viz-generation"] === "2" && h2.headers["viz-fence"] === "1" && h2.headers["viz-fence-store"] === sidB, `[${b}] the newer run's hand-off carries its generation and echoes the receiver's (Viz-Fence): ${JSON.stringify(h2?.headers)}`);
    f.ok(B.runtime.payload("x")?.fence[sidA] === 2, `[${b}] the receiver takes the newer generation`);
    const vB = beB.now().read("x").state?.v;
    const r4 = await post(B.url, "/v0/x/log/Put", { n: 1 }, { "message-id": "late1", "viz-store": sidA, "viz-generation": "1" });
    const b4 = await r4.text();
    f.ok(r4.status === 412 && JSON.parse(b4).outcome === "fenced" && beB.now().read("x").state?.v === vB, `[${b}] a request of a lower generation of its store is answered 412, nothing changed (R3): ${r4.status} ${b4}`);
    // a receiver that refuses the run's generation: the hand-off answered 412 stops the run, which answers nothing more
    prox.mode = { status: 412 };
    await post(A.url, "/v0/x/cli/Go", { n: 3 }, { "message-id": "c3" });
    await A.idle();
    f.ok(A.runtime.isStopped && beA.now().stops().stopped.includes(2), `[${b}] a hand-off answered 412 stops the run (it is fenced), which writes its stop record`);
    let none = false;
    try { await post(A.url, "/v0/x/cli/Go", { n: 3 }, { "message-id": "c4" }); } catch { none = true; }
    f.ok(none, `[${b}] a run that has stopped answers nothing`);
    await A.close({ stop: false });
    // R6: the stop flag is tested before each try of a hand-off: a try after the stop is not sent (a durable receiver's
    // 409, with its fencing headers, proves the unit not taken: the transport tries again; its 503 is a deferral since
    // M4c, which ends the hand-off, durable-op6.md 11.5)
    prox.mode = { status: 409, headers: { "viz-store": "SR", "viz-generation": "1" } };
    const n0 = prox.reqs.length;
    A = await serve(impl, optsA(3, { retryDelay: 300, attempts: 3 }));
    const first = await until(() => prox.reqs.length > n0);
    A.runtime.stop();
    await new Promise((r) => setTimeout(r, 800));
    await A.idle();
    f.ok(first && prox.reqs.length === n0 + 1, `[${b}] after the run stops, no further try of a hand-off is sent (${prox.reqs.length - n0} tries)`);
    // a unit every try of which a VIZ receiver answered without taking it: lost, and the answering store's generation taken
    prox.mode = { status: 409, headers: { "viz-store": "SZ", "viz-generation": "7" } };
    const beL = backendOf(mod, b);
    const L = await serve(impl, { ...optsA(1), store: beL.forRun() });
    await post(L.url, "/v0/x/cli/Go", { n: 2 }, { "message-id": "l1" });
    await L.idle();
    f.ok(openOf(beL.now(), "x") === 0 && L.runtime.payload("x")?.fence.SZ === 7, `[${b}] a unit answered 409 by every try is lost, and the settlement takes the answering store's generation (R3): ${JSON.stringify(L.runtime.payload("x")?.fence)}`);
    // a port named `constructor` has no peer URL unless the host gives one: its unit is never written, lost at once
    const unitsGen = await generatedFor(mod, load(UNIT_SVC, UNIT_COMP), "units");
    const beU = backendOf(mod, b);
    const U = await serve(unitsGen, { store: beU.forRun(), generation: 1, peers: {}, clock: () => 1000 });
    const ru = await post(U.url, "/v0/u/constructor/Ping", {}, { "message-id": "k1" });
    // (at once: settled before the answer to the request that sent it, with no try)
    const openAtOnce = openOf(beU.now(), "u");
    await U.idle();
    f.ok(ru.status === 200 && openAtOnce === 0 && openOf(beU.now(), "u") === 0, `[${b}] a hand-off on a port named 'constructor' with no peer URL is lost at once, not looked up through the prototype (${ru.status}, ${openAtOnce} unsettled at the answer)`);
    // a VIZ sender's single-message hand-off is a unit of one: a message the step rejects commits nothing (409), while a
    // client's request (no fencing headers) is the 0.1 delivery, committed as a rejection
    const vw = beU.now().read("w").state?.v;
    const rj = await post(U.url, "/v0/w/cli/Close", { v: 1 }, { "message-id": "j1", "viz-store": "SQ", "viz-generation": "1" });
    const rjBody = await rj.text();
    f.ok(rj.status === 409 && beU.now().read("w").state?.v === vw, `[${b}] a VIZ hand-off of one message the step rejects is refused whole: 409, nothing committed (${rj.status} ${rjBody})`);
    const rc = await post(U.url, "/v0/w2/cli/Close", { v: 1 }, { "message-id": "j2" });
    await rc.text();
    f.ok(rc.status === 409 && beU.now().read("w2").state !== null && beU.now().read("w2").state !== undefined, `[${b}] a client's request the step rejects is committed, as in 0.1 (${rc.status})`);
    // the same id, then, as a VIZ hand-off: answered from the response index, the committed rejection is no taken unit
    const ri = await post(U.url, "/v0/w2/cli/Close", { v: 1 }, { "message-id": "j2", "viz-store": "SQ", "viz-generation": "1" });
    const riBody = await ri.text();
    f.ok(ri.status === 409 && ri.headers.get("idempotent-replayed") === "true", `[${b}] a VIZ hand-off answered from the index with a committed rejection gets 409, not 200 (${ri.status} ${riBody})`);
    // R3: an input not taken raises no fence, answered live or from the index (a unit, or a delivery)
    U.runtime.receive("w2", "cli", "Close", [1], { id: "j2", retry: true, from: "SR", generation: 3, ack: () => {} });
    f.ok(U.runtime.payload("w2")?.fence.SQ === undefined && U.runtime.payload("w2")?.fence.SR === undefined, `[${b}] a retry answered from the index with a committed rejection leaves the fence unchanged (${JSON.stringify(U.runtime.payload("w2")?.fence)})`);
    // the sender: a unit of one message is taken only on a 2xx answer (a redirect, not followed, takes nothing)
    prox.mode = { status: 302 };
    const U2 = await serve(unitsGen, { store: backendOf(mod, b).forRun(), generation: 1, peers: { constructor: prox.url }, clock: () => 1000, attempts: 2, retryDelay: 10 });
    const n1 = prox.reqs.length;
    await post(U2.url, "/v0/u/constructor/Ping", {}, { "message-id": "k2" });
    await U2.idle();
    f.ok(prox.reqs.length === n1 + 2, `[${b}] a unit of one message answered 302 is not taken: tried again (${prox.reqs.length - n1} tries)`);
    // a try is bounded by \`timeout\` from its start, whatever its socket does: a peer that answers its headers and then
    // trickles a byte every 20 ms, never ending, keeps the socket busy (a socket's idle timeout never fires)
    const trickle = http.createServer((req, res) => {
      req.resume();
      res.writeHead(200, { "content-type": "application/json" });
      const h = setInterval(() => { res.write(" "); }, 20);
      res.on("close", () => clearInterval(h));
    });
    await new Promise<void>((ok) => trickle.listen(0, "127.0.0.1", ok));
    try {
      let unk = 0;
      const U3 = await serve(unitsGen, { store: backendOf(mod, b).forRun(), generation: 1, peers: { constructor: `http://127.0.0.1:${(trickle.address() as { port: number }).port}` }, clock: () => 1000, attempts: 1, timeout: 200, onUnknown: () => { unk++; } });
      await post(U3.url, "/v0/u/constructor/Ping", {}, { "message-id": "k3" });
      const t3 = performance.now();
      const bounded = await until(() => unk > 0, 2500);
      f.ok(bounded, `[${b}] a try whose answer never ends is cut at its timeout, its outcome unknown (~${Math.round(performance.now() - t3)} ms)`);
      await U3.close({ stop: false });
    } finally { trickle.closeAllConnections(); await new Promise<void>((ok) => trickle.close(() => ok())); }
    // a close during the pause between tries leaves no timer armed, and the hand-off ends (a 409 proves the unit not
    // taken, so a try follows after the pause)
    prox.mode = { status: 409 };
    const U4 = await serve(unitsGen, { store: backendOf(mod, b).forRun(), generation: 1, peers: { constructor: prox.url }, clock: () => 1000, attempts: 3, retryDelay: 5000 });
    const n4 = prox.reqs.length;
    await post(U4.url, "/v0/u/constructor/Ping", {}, { "message-id": "k4" });
    await until(() => prox.reqs.length > n4);
    await new Promise((r) => setTimeout(r, 50));
    await U4.close({ stop: false });
    const ended = await Promise.race([U4.idle().then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 1000))]);
    f.ok(ended && prox.reqs.length - n4 === 1, `[${b}] a close during the 5 s pause between tries cuts it short: the hand-off ends at once, sending nothing more (${ended}, ${prox.reqs.length - n4} tries)`);
    // a timer's step with no caller: its breach, without onBreach, goes to onError; an onError that rejects leaves no
    // unhandled rejection
    const lateGen = await generatedFor(mod, load(LATE_SVC, LATE_COMP), "late");
    // a host clock that closes the adapter: a timer's callback that reads it dispatches no step after the close, and a
    // re-arm that reads it arms no timer after the close
    {
      let tc = 1000;
      let closeAt = 0; // the clock read, counted from the arming of the test, that closes the adapter
      let reads = 0;
      let spying = false;
      let armedAfter = 0;
      const lateBreaches: string[][] = [];
      const realST = globalThis.setTimeout;
      globalThis.setTimeout = ((...a: Parameters<typeof setTimeout>) => { if (spying) armedAfter++; return realST(...a); }) as typeof setTimeout;
      try {
        let C1: HttpT.DurableHttp | undefined;
        const clock = () => {
          if (closeAt && ++reads === closeAt) { void C1!.close({ stop: false }); spying = true; queueMicrotask(() => { spying = false; }); }
          return tc;
        };
        C1 = await serve(lateGen, { store: backendOf(mod, b).forRun(), generation: 1, peers: {}, clock, onBreach: (_x, br) => { lateBreaches.push(br); } });
        await post(C1.url, "/v0/e/cli/Go", {}, { "message-id": "cl1" });
        // the timer is due at 1100: its callback's clock read closes the adapter and the clock is late (a lag breach if fired)
        tc = 1300; closeAt = 1;
        await new Promise((r) => realST(r, 250));
        f.ok(reads >= 1 && !lateBreaches.length, `[${b}] a clock that closes the adapter in a timer's callback: no step is dispatched after the close (${reads} reads, ${lateBreaches.length} breaches)`);
        let C2: HttpT.DurableHttp | undefined;
        tc = 1000; reads = 0; closeAt = 0;
        const clock2 = () => {
          if (closeAt && ++reads === closeAt) { void C2!.close({ stop: false }); spying = true; queueMicrotask(() => { spying = false; }); }
          return tc;
        };
        C2 = await serve(lateGen, { store: backendOf(mod, b).forRun(), generation: 1, peers: {}, clock: clock2 });
        await post(C2.url, "/v0/e/cli/Go", {}, { "message-id": "cl2" });
        // the timer's callback finds it not yet due (its first read) and re-arms it: the re-arm's read closes the adapter
        closeAt = 2;
        await new Promise((r) => realST(r, 250));
        f.ok(reads >= 2 && armedAfter === 0, `[${b}] a clock that closes the adapter while a timer is re-armed: nothing is armed after the close (${reads} reads, ${armedAfter} armed)`);
        // a clock that throws in a timer's callback, at its read or at its re-arm's: no step is there to take the
        // error, so it goes to onError
        for (const at of [1, 2]) {
          tc = 1000; reads = 0; closeAt = 0;
          let throwAt = 0;
          const cerrs: unknown[] = [];
          const C3 = await serve(lateGen, { store: backendOf(mod, b).forRun(), generation: 1, peers: {},
            clock: () => { if (throwAt && ++reads === throwAt) throw new Error("the host's clock is down"); return tc; }, onError: (e) => { cerrs.push(e); } });
          await post(C3.url, "/v0/e/cli/Go", {}, { "message-id": `ct${at}` });
          throwAt = at;
          await until(() => cerrs.length > 0, 1000);
          await C3.close({ stop: false });
          f.ok(cerrs.some((e) => e instanceof Error && /clock is down/.test(e.message)), `[${b}] a clock that throws in a timer's callback (read ${at}) is reported to onError (${cerrs.map(String).join("; ")})`);
        }
      } finally { globalThis.setTimeout = realST; }
    }
    let tl = 1000;
    const errs: unknown[] = [];
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => { unhandled.push(e); };
    process.on("unhandledRejection", onUnhandled);
    const stderr: string[] = [];
    const realError = console.error;
    console.error = (...xs: unknown[]) => { stderr.push(xs.map(String).join(" ")); }; // the rejection's line, expected
    try {
      // PO11, option (a): without the host's onBreach, the adapter's own writes each breach to stderr with its id (the
      // id of the commit that recorded it, the one a later run reports it with), and marks it reported; onError gets
      // no breach (one report per breach)
      const T5 = await serve(lateGen, { store: backendOf(mod, b).forRun(), generation: 1, peers: {}, clock: () => tl, onError: (e) => { errs.push(e); } }, true);
      await post(T5.url, "/v0/e/cli/Go", {}, { "message-id": "l5" });
      tl = 1300;
      await until(() => stderr.some((l) => /a breach on 'e'/.test(l)), 2000);
      await new Promise((r) => setTimeout(r, 50));
      const pend5 = T5.runtime.payload("e")?.breaches ?? [];
      const line5 = stderr.find((l) => /a breach on 'e'/.test(l) && /lag/.test(l)) ?? "";
      f.ok(pend5.length > 0 && pend5.some((p) => line5.includes(`(id ${p.id})`)), `[${b}] a timer's breach, with no onBreach, is written to stderr with its commit's id (${line5}; pending ${JSON.stringify(pend5.map((p) => p.id))})`);
      f.ok(!errs.some((e) => e instanceof mod.R.StepError), `[${b}] a breach the adapter's onBreach reported does not also go to onError (${errs.map(String).join("; ")})`);
      // marked reported: the next commit leaves it out of the payload, so no later run reports it again
      await post(T5.url, "/v0/e/cli/Go", {}, { "message-id": "l5b" });
      f.ok(!(T5.runtime.payload("e")?.breaches ?? []).some((p) => line5.includes(`(id ${p.id})`)), `[${b}] the adapter's report marks the breach reported: the next commit drops it (${JSON.stringify(T5.runtime.payload("e")?.breaches)})`);
      // a timer's step refused for a violation, with no onViolation, goes to onError
      const violGen = await generatedFor(mod, load(VIOL_SVC, VIOL_COMP), "viol");
      let tv = 1000;
      const verrs: unknown[] = [];
      const T6 = await serve(violGen, { store: backendOf(mod, b).forRun(), generation: 1, peers: {}, clock: () => tv, onError: (e) => { verrs.push(e); } });
      await post(T6.url, "/v0/e/cli/Go", {}, { "message-id": "v1" });
      tv = 1200;
      await until(() => verrs.length > 0, 2000);
      f.ok(verrs.some((e) => e instanceof mod.H.RefusedStep), `[${b}] a timer's step refused for a violation, with no onViolation, is reported to onError (${verrs.map(String).join("; ")})`);
      // a late timer whose step is refused and whose onViolation throws: the runtime throws a StepError with the breach;
      // the breach went to the adapter's onBreach (stderr, with the id of its observation commit), the cause to onError
      // (an onError that rejects: the rejection is written to stderr)
      let tw = 1000;
      const werrs: unknown[] = [];
      const T7 = await serve(violGen, { store: backendOf(mod, b).forRun(), generation: 1, peers: {}, clock: () => tw,
        onError: (e) => { werrs.push(e); return Promise.reject(new Error("the host's onError rejects")); },
        onViolation: () => { throw new Error("the host's violation sink is down"); } }, true);
      const before7 = stderr.length;
      await post(T7.url, "/v0/e/cli/Go", {}, { "message-id": "w1" });
      tw = 1300;
      await until(() => werrs.length > 0 && stderr.slice(before7).some((l) => /a breach on 'e'/.test(l)), 2000);
      await new Promise((r) => setTimeout(r, 50));
      f.ok(werrs.some((e) => e instanceof Error && /sink is down/.test(e.message)) && !werrs.some((e) => e instanceof mod.R.StepError),
        `[${b}] a timer's step that throws after a breach: its cause goes to onError, its breach does not (${werrs.map(String).join("; ")})`);
      const pend7 = T7.runtime.payload("e")?.breaches ?? [];
      const line7 = stderr.slice(before7).find((l) => /a breach on 'e'/.test(l)) ?? "";
      f.ok(/lag/.test(line7) && /\(id [0-9a-f]+\.\d+\)/.test(line7) && (pend7.length === 0 || pend7.some((p) => line7.includes(`(id ${p.id})`))),
        `[${b}] a timer's refused step: its committed breach is written to stderr with its commit's id (${line7}; pending ${JSON.stringify(pend7.map((p) => p.id))})`);
      f.ok(!unhandled.length, `[${b}] an onError that rejects leaves no unhandled rejection (${unhandled.map(String).join("; ")})`);
      // rule H: a step that throws after a breach whose onBreach throws too: both errors reach onError (the step's
      // cause, and the onBreach error as the StepError's hookError)
      let tx = 1000;
      const xerrs: unknown[] = [];
      const T8 = await serve(violGen, { store: backendOf(mod, b).forRun(), generation: 1, peers: {}, clock: () => tx, onError: (e) => { xerrs.push(e); },
        onViolation: () => { throw new Error("the host's violation sink is down"); }, onBreach: () => { throw new Error("the host's breach sink is down"); } });
      await post(T8.url, "/v0/e/cli/Go", {}, { "message-id": "x1" });
      tx = 1300;
      await until(() => xerrs.length > 1, 2000);
      f.ok(xerrs.some((e) => e instanceof Error && /violation sink is down/.test(e.message)) && xerrs.some((e) => e instanceof Error && /breach sink is down/.test(e.message)),
        `[${b}] a step that throws after a breach whose onBreach throws: both errors are reported (${xerrs.map(String).join("; ")})`);
      f.ok(stderr.some((l) => l.includes("onError rejected")), `[${b}] the rejection is written to stderr (${JSON.stringify(stderr)})`);
    } finally { console.error = realError; process.off("unhandledRejection", onUnhandled); }
    // rule S: a close from a host callback before the publishers (an onBreach): a hand-off on a port with no peer URL
    // is not settled lost after it, it stays in flight (as at a crash)
    {
      const sendLateS = await generatedFor(mod, load(LATE_SVC.replace("message Beat", "message Beat\n  message Out").replace("I ? Beat -> I", "I ? Beat -> I  I ! Out -> I"), LATE_COMP.replace("on cli?Beat { }", "on cli?Beat { send cli!Out }")), "late-send");
      const beC = backendOf(mod, b);
      let tc6 = 1000;
      let C6: HttpT.DurableHttp | undefined;
      C6 = await serve(sendLateS, { store: beC.forRun(), generation: 1, peers: {}, clock: () => tc6, onBreach: () => { void C6!.close({ stop: false }); } });
      C6.runtime.receive("e", "cli", "Go", [], { id: "cg1" });
      tc6 = 1300;
      C6.runtime.receive("e", "cli", "Beat", [], { id: "cb1" });
      f.ok(openOf(beC.now(), "e") === 1, `[${b}] after a close from onBreach, a hand-off with no peer URL is not settled lost (${openOf(beC.now(), "e")} unsettled)`);
    }
    // a request body over the cap: 413, not buffered (both adapters)
    {
      const big = JSON.stringify({ v: "x".repeat(mod.H.MAX_BODY + 16) });
      // each adapter a test starts is closed after it, whatever fails: registered as soon as it listens
      const opened: { close(): Promise<void> }[] = [];
      const open = async <A extends { close(): Promise<void> }>(a: Promise<A>): Promise<A> => { const s = await a; opened.push(s); return s; };
      try {
        const plain = await open(mod.H.serveHttp(unitsGen, {}, { peers: {} }));
        for (const [what, url] of [["serveDurable", U.url], ["serveHttp", plain.url]] as const) {
          const r = await fetch(`${url}/v0/w9/cli/Open`, { method: "POST", headers: { "content-type": "application/json", "message-id": "big1" }, body: big });
          const t = await r.text();
          f.ok(r.status === 413, `[${b}] ${what}: a body over ${mod.H.MAX_BODY} bytes is answered 413 (${r.status} ${t.slice(0, 80)})`);
        }
        const ok = await post(U.url, "/v0/w9/cli/Open", { v: 1 }, { "message-id": "small1" });
        f.ok(ok.status === 200, `[${b}] the server goes on after it (${ok.status})`);
        // the option maxBody sets the cap, on both adapters: a body under 1 MiB over it is answered 413, a body over
        // 1 MiB under it is taken; a cap that is not a positive whole number is refused
        const mid = JSON.stringify({ v: 1, pad: "x".repeat(4096) });
        const smallD = await open(mod.H.serveDurable(unitsGen, { store: backendOf(mod, b).forRun(), generation: 1, peers: {}, maxBody: 1024, onBreach: () => {} }));
        const smallH = await open(mod.H.serveHttp(unitsGen, {}, { peers: {}, maxBody: 1024 }));
        const wideH = await open(mod.H.serveHttp(unitsGen, {}, { peers: {}, maxBody: 2 * mod.H.MAX_BODY }));
        for (const [what, url] of [["serveDurable", smallD.url], ["serveHttp", smallH.url]] as const) {
          const r = await fetch(`${url}/v0/w8/cli/Open`, { method: "POST", headers: { "content-type": "application/json", "message-id": "mid1" }, body: mid });
          await r.text();
          f.ok(r.status === 413, `[${b}] ${what} with maxBody 1024: a body of ${mid.length} bytes is answered 413 (${r.status})`);
        }
        // a valid request padded with white space past 1 MiB: taken (200), so the cap, not the body, is what is tested
        const wide = JSON.stringify({ v: 1 }) + " ".repeat(mod.H.MAX_BODY + 16);
        const r2 = await fetch(`${wideH.url}/v0/w8/cli/Open`, { method: "POST", headers: { "content-type": "application/json", "message-id": "big2" }, body: wide });
        const t2 = await r2.text();
        f.ok(r2.status === 200, `[${b}] serveHttp with maxBody 2 MiB takes a valid body of ${wide.length} bytes (${r2.status} ${t2.slice(0, 80)})`);
        let bad = false;
        try { await open(mod.H.serveHttp(unitsGen, {}, { peers: {}, maxBody: 0 })); } catch { bad = true; }
        f.ok(bad, `[${b}] a maxBody that is not a positive whole number is refused`);
      } finally { await Promise.allSettled(opened.map((a) => a.close())); }
    }
    // the sender as a whole: each way a hand-off's tries end
    {
      const p2 = await recorder();
      const held: http.ServerResponse[] = [];
      const hold = http.createServer((req, res) => { req.resume(); req.on("end", () => { held.push(res); }); });
      await new Promise<void>((ok) => hold.listen(0, "127.0.0.1", ok));
      try {
        // R3 over the tries: a refusal of a stale run of the receiver, then one of its current run, is no loss
        const beS2 = backendOf(mod, b);
        let unk = 0;
        p2.mode = { status: 200, headers: { "viz-store": "SB", "viz-generation": "2" } };
        const S1 = await serve(impl, { store: beS2.forRun(), generation: 1, peers: { cli: cli.url, log: p2.url }, clock: () => 1000, attempts: 2, retryDelay: 300, onUnknown: () => { unk++; } });
        await post(S1.url, "/v0/x/cli/Go", { n: 1 }, { "message-id": "st1" });
        await S1.idle();
        const fenced2 = S1.runtime.payload("x")?.fence.SB;
        p2.mode = { status: 409, headers: { "viz-store": "SB", "viz-generation": "1" } };
        const n2 = p2.reqs.length;
        await post(S1.url, "/v0/x/cli/Go", { n: 1 }, { "message-id": "st2" });
        await until(() => p2.reqs.length > n2);
        p2.mode = { status: 409, headers: { "viz-store": "SB", "viz-generation": "2" } };
        await S1.idle();
        f.ok(fenced2 === 2 && p2.reqs.length - n2 === 2 && openOf(beS2.now(), "x") > 0 && unk > 0,
          `[${b}] a refusal of a stale receiver run at one try, then of its current run, leaves the unit unknown, not lost (R3) (fence ${fenced2}, ${p2.reqs.length - n2} tries, ${openOf(beS2.now(), "x")} unsettled, ${unk} unknown)`);
        // D-FT-1 at the sender: a 5xx of a receiver outside VIZ (no fencing headers) may come after it took the unit:
        // no answer, the outcome unknown, not lost
        const beS5 = backendOf(mod, b);
        let unk5 = 0;
        p2.mode = { status: 500 };
        const S5 = await serve(impl, { store: beS5.forRun(), generation: 1, peers: { cli: cli.url, log: p2.url }, clock: () => 1000, attempts: 2, retryDelay: 10, onUnknown: () => { unk5++; } });
        await post(S5.url, "/v0/x/cli/Go", { n: 1 }, { "message-id": "f5" });
        await S5.idle();
        f.ok(openOf(beS5.now(), "x") > 0 && unk5 > 0, `[${b}] a 5xx of a receiver outside VIZ is no proof the unit was not taken: its outcome is unknown (${openOf(beS5.now(), "x")} unsettled, ${unk5} unknown)`);
        // D-FT-1 at the receiver: a failure past the take point (here after the commit, before the answer) is not
        // answered as a refusal: the connection is closed, the input committed
        const beR7 = backendOf(mod, b);
        let failAt: string | undefined;
        const R7 = await serve(unitsGen, { store: beR7.forRun(), generation: 1, peers: {}, clock: () => 1000, hook: (pt) => { if (pt === failAt) { failAt = undefined; throw new Error("the host's check failed"); } } });
        for (const [what, hdrs] of [["a client's request", { "message-id": "tp1" }], ["a VIZ hand-off of one message", { "message-id": "tp2", "viz-store": "SQ", "viz-generation": "1" }]] as const) {
          const ent = what.startsWith("a client") ? "tp1" : "tp2";
          failAt = "chi4";
          let status: number | string;
          try { status = (await post(R7.url, `/v0/${ent}/cli/Open`, { v: 1 }, hdrs)).status; } catch (e) { status = `closed (${(e as Error).message})`; }
          f.ok(typeof status === "string" && beR7.now().read(ent).state !== null && beR7.now().read(ent).state !== undefined,
            `[${b}] ${what} whose entry fails past its take point gets no refusal: the connection is closed (${status}), the input committed`);
        }
        // a retry found in the response index is past its take point too (its input was committed before): a failure
        // then (here in the commit that raises the fence) closes the connection
        const first4 = await post(R7.url, "/v0/tp4/cli/Open", { v: 1 }, { "message-id": "tp4", "viz-store": "SQ", "viz-generation": "1" });
        await first4.text();
        failAt = "chi1";
        let retried: number | string;
        try { const rr = await post(R7.url, "/v0/tp4/cli/Open", { v: 1 }, { "message-id": "tp4", "viz-store": "SQ", "viz-generation": "2" }); retried = `${rr.status} ${await rr.text()}`; } catch (e) { retried = `closed (${(e as Error).message})`; }
        f.ok(typeof retried === "string" && retried.startsWith("closed"), `[${b}] a retry found in the response index whose entry then fails gets no refusal: the connection is closed (${retried})`);
        // a refusal before the take point is answered as before
        const pre = await post(R7.url, "/v0/tp3/cli/Close", { v: 1 }, { "message-id": "tp3", "viz-store": "SQ", "viz-generation": "1" });
        f.ok(pre.status === 409, `[${b}] a refusal before the take point is answered (${pre.status})`);
        // a peer URL whose request cannot be built (not http or https): nothing is written, the unit is lost at once,
        // and the publisher goes on with the next unit
        const beS3 = backendOf(mod, b);
        const S3 = await serve(impl, { store: beS3.forRun(), generation: 1, peers: { cli: cli.url, log: "ftp://127.0.0.1:1" }, clock: () => 1000, attempts: 2, retryDelay: 10 });
        await post(S3.url, "/v0/x/cli/Go", { n: 1 }, { "message-id": "fu1" });
        await S3.idle();
        await post(S3.url, "/v0/x/cli/Go", { n: 1 }, { "message-id": "fu2" });
        await S3.idle();
        f.ok(openOf(beS3.now(), "x") === 0, `[${b}] a hand-off whose request cannot be built is settled lost, and the next one goes (${openOf(beS3.now(), "x")} unsettled)`);
        // a close while a try waits for its answer: the late answer settles nothing (a closed adapter is a crashed run)
        const beS4 = backendOf(mod, b);
        const S4 = await serve(impl, { store: beS4.forRun(), generation: 1, peers: { cli: cli.url, log: `http://127.0.0.1:${(hold.address() as { port: number }).port}` }, clock: () => 1000, attempts: 1 });
        await post(S4.url, "/v0/x/cli/Go", { n: 1 }, { "message-id": "cm1" });
        await until(() => held.length > 0);
        const open4 = openOf(beS4.now(), "x");
        let peerSawClose = false;
        for (const r of held) r.on("close", () => { peerSawClose = true; });
        const closing = S4.close({ stop: false });
        // rule S: the close cancels the try in flight (its request destroyed, its deadline cleared): the hand-off ends
        // at once, without its answer
        const ended4 = await Promise.race([S4.idle().then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 500))]);
        await until(() => peerSawClose, 500);
        for (const r of held) { if (!r.destroyed) { r.writeHead(200, { "viz-store": "SC", "viz-generation": "1" }); r.end("{}"); } }
        await closing;
        await S4.idle();
        f.ok(ended4 && peerSawClose, `[${b}] a close cancels the try in flight: the hand-off ends at once and its connection is closed (${ended4}, ${peerSawClose})`);
        f.ok(held.length > 0 && open4 > 0 && openOf(beS4.now(), "x") === open4, `[${b}] an answer that comes after the close settles nothing (${open4} unsettled before, ${openOf(beS4.now(), "x")} after)`);
      } finally { hold.closeAllConnections(); await new Promise<void>((ok) => hold.close(() => ok())); await p2.close(); }
    }
    // without onBreach, a transport that throws at a step with a breach: a StepError with the breach and the cause; the
    // publisher is freed, the unit stays in flight, and the next wake hands it again
    {
      const sendLate = await generatedFor(mod, load(LATE_SVC.replace("message Beat", "message Beat\n  message Out").replace("I ? Beat -> I", "I ? Beat -> I  I ! Out -> I"), LATE_COMP.replace("on cli?Beat { }", "on cli?Beat { send cli!Out }")), "late-send");
      let tt = 1000, down = true;
      const sent: DurT.HandOff[] = [];
      const be5 = backendOf(mod, b);
      const T = new mod.D.DurableRuntime(sendLate, { store: be5.forRun(), generation: 1, clock: () => tt,
        transport: (h) => { sent.push(h); if (down) throw new Error("the host's transport is down"); } });
      T.start();
      T.receive("e", "cli", "Go", [], { id: "tg1", ack: () => {} });
      tt = 1300;
      let errT: unknown;
      try { T.receive("e", "cli", "Beat", [], { id: "tb1", ack: () => {} }); } catch (e) { errT = e; }
      f.ok(errT instanceof mod.R.StepError && errT.breach.some((s) => /lag/.test(s)) && errT.cause instanceof Error && /transport is down/.test(errT.cause.message),
        `[${b}] without onBreach, a transport that throws after a commit with a breach: a StepError with the breach and the cause (${String(errT)})`);
      down = false;
      const n5 = sent.length;
      T.wake("e");
      f.ok(sent.length === n5 + 1 && sent[sent.length - 1].again && openOf(be5.now(), "e") > 0, `[${b}] the unit of a transport that threw stays in flight, and the next wake hands it again (${sent.length - n5} handed)`);
      // with the id of the commit that recorded the breach: the one a later run reports it with (PO11)
      const ids: (string | undefined)[] = [];
      const later = new mod.D.DurableRuntime(sendLate, { store: be5.forRun(), generation: 2, clock: () => tt, transport: () => {}, onBreach: (_x, _br, _d, id) => { ids.push(id); } });
      later.start();
      f.ok(errT instanceof mod.R.StepError && typeof errT.id === "string" && ids.includes(errT.id), `[${b}] the StepError carries the id of the commit that recorded the breach, the one a later run reports it with (${(errT as { id?: string }).id}; ${JSON.stringify(ids)})`);
      f.ok(errT instanceof mod.R.StepError && errT.breach.length > 0 && idsJson(errT) === JSON.stringify(errT.breach.map(() => errT.id)),
        `[${b}] its ids give that commit's id for each of its breaches (${idsJson(errT)}; ${errT instanceof mod.R.StepError ? JSON.stringify(errT.breach) : ""})`);
      // rule H: a peer's stop or store breach thrown through a transport is a host error, not this run's: the publisher
      // is freed; and when the unknown settlement's onUnknown throws too, the transport's error is the one thrown
      const breachOf = (): StoreT.CheckResult & { verdict: "breach" } => ({ verdict: "breach", failed: ["a peer's"], named: { outbox: [], inputs: [], missing: [], extra: [], tombs: [], effects: [], operator: [] } });
      for (const [what, peerError] of [["stop", () => new mod.D.RunStopped("the peer stopped")], ["store breach", () => new mod.D.StoreBreach("e", breachOf())]] as const) { // (the peer's instance has the same name)
        let throwing = true;
        const sent6: DurT.HandOff[] = [];
        const be6 = backendOf(mod, b);
        const P6 = new mod.D.DurableRuntime(sendLate, { store: be6.forRun(), generation: 1, clock: () => 1000, transport: (h) => { sent6.push(h); if (throwing) throw peerError(); },
          onUnknown: () => { throw new Error("the host's unknown sink is down"); } });
        P6.start();
        P6.receive("e", "cli", "Go", [], { id: "pg1", ack: () => {} });
        let err6: unknown;
        try { P6.receive("e", "cli", "Beat", [], { id: "pb1", ack: () => {} }); } catch (e) { err6 = e; }
        throwing = false;
        P6.wake("e");
        f.ok(sent6.length === 2 && !P6.quarantined("e") && (err6 instanceof mod.D.RunStopped ? /the peer stopped/ : err6 instanceof mod.D.StoreBreach ? /a peer's/ : /^$/).test(String(err6)),
          `[${b}] a peer's ${what} thrown through a transport is a host error: the transport's error is thrown (not the onUnknown's), and the publisher is freed (${String(err6)}; ${sent6.length} handed)`);
      }
    }
    // a server whose port is refused at once (listen throws, emitting no error) leaves nothing armed: its run's timer
    // never fires
    {
      const beL = backendOf(mod, b);
      const pre = new mod.D.DurableRuntime(lateGen, { store: beL.forRun(), generation: 1, clock: () => 1000, transport: () => {} });
      pre.start();
      pre.receive("e", "cli", "Go", [], { id: "lg1", ack: () => {} });
      const lb: string[][] = [];
      let badPort: unknown;
      try { await mod.H.serveDurable(lateGen, { store: beL.forRun(), generation: 2, peers: {}, clock: () => 1300, port: -1, onBreach: (_x, br) => { lb.push(br); } }); } catch (e) { badPort = e; }
      await new Promise((r) => setTimeout(r, 100));
      f.ok(badPort !== undefined && lb.length === 0, `[${b}] a server whose port is refused at once leaves no timer armed (${String(badPort)}; ${lb.length} timer steps after)`);
    }
    // a restart that fails after it armed the timers (a later run fenced the store during it) leaves none armed
    const ct = pairs().find((n) => n.name === "examples/charge-timeout/component.viz")!;
    const ctGen = await generatedFor(mod, ct.pair, ct.name);
    const beT = backendOf(mod, b);
    const T1 = await serve(ctGen, { store: beT.forRun(), generation: 1, peers: { bank: "http://127.0.0.1:1" }, clock: () => 1000, attempts: 1 });
    await post(T1.url, "/v0/e/cli/Charge", {}, { "message-id": "t1" });
    await T1.idle();
    await T1.close({ stop: false });
    const timeouts = () => process.getActiveResourcesInfo().filter((r) => r === "Timeout").length;
    const before = timeouts();
    const st2 = beT.forRun();
    let armed = 0, checks = 0, refusedStart: unknown;
    try {
      await mod.H.serveDurable(ctGen, { store: st2, generation: 2, peers: {}, clock: () => 1000, onBreach: () => {},
        // (fenced once the second check, the one before the timers are armed, has passed)
        schedule: undefined, observe: (e) => { armed = Math.max(armed, timeouts()); if (e.t === "check" && ++checks === 2) st2.fence(3); } });
    } catch (e) { refusedStart = e; }
    f.ok(refusedStart instanceof mod.D.RunStopped && armed > before && timeouts() <= before, `[${b}] a restart that fails after arming the timers leaves none armed (${String(refusedStart)}; ${before} timers before, ${timeouts()} after, ${armed} while it ran)`);
    // a server that cannot listen (its port taken) is refused, and its run leaves nothing armed
    const taken = Number(new URL(U.url).port);
    const before2 = timeouts();
    let listenErr: unknown;
    try { await mod.H.serveDurable(ctGen, { store: beT.forRun(), generation: 4, peers: {}, clock: () => 1000, port: taken, onBreach: () => {} }); } catch (e) { listenErr = e; }
    f.ok((listenErr as { code?: string } | undefined)?.code === "EADDRINUSE" && timeouts() <= before2, `[${b}] a server whose port is taken is refused, and its run leaves no timer armed (${String(listenErr)}; ${before2} timers before, ${timeouts()} after)`);
  } finally {
    for (const s of servers) await s.close({ stop: false });
    await cli.close();
    await prox.close();
  }
}

// ---------------------------------------------------------------------------------------------------------------
// The gate peer-auth (durable-op6.md 11.7): authenticated VIZ peers over HTTP, two durable services and scripted
// clients and receivers. The strings of 11.2 are written here again from the design, apart from src/: a scripted peer
// signs and verifies with these, so that a change of src/'s strings breaks its agreement with the design's.

type Hd = Record<string, string | undefined>;
const tOpt = (v: string | undefined) => (v === undefined ? "-" : `+${v}`);
/** m(q), from 11.2 */
function tReq(method: string, p: string, h: Hd, body: Buffer): Buffer {
  const lines = ["viz-request-1", method, p, h["viz-store"] ?? "", h["viz-generation"] ?? "", tOpt(h["viz-fence"]), tOpt(h["viz-fence-store"]),
    tOpt(h["message-id"]), tOpt(h["idempotency-key"]), tOpt(h["conversation-key"]), String(body.length)];
  return Buffer.concat([Buffer.from(lines.map((l) => `${l}\n`).join(""), "latin1"), body]);
}
/** a(q, r), from 11.2 */
function tAns(status: number, h: Hd, mq: Buffer, body: Buffer): Buffer {
  const lines = ["viz-answer-1", String(status), h["viz-store"] ?? "", h["viz-generation"] ?? "", tOpt(h["retry-after"]), tOpt(h["idempotent-replayed"]), String(mq.length)];
  return Buffer.concat([Buffer.from(lines.map((l) => `${l}\n`).join(""), "latin1"), mq, Buffer.from(`\n${body.length}\n`, "latin1"), body]);
}
const flatHeaders = (h: http.IncomingHttpHeaders): Record<string, string> => Object.fromEntries(Object.entries(h).flatMap(([k, v]) => (typeof v === "string" ? [[k, v]] : [])));
interface Raw { status: number; headers: Record<string, string>; body: Buffer }
/** one request with exactly these headers and body bytes */
function rawSend(base: string, p: string, headers: Record<string, string>, body: Buffer | string, method = "POST"): Promise<Raw> {
  return new Promise((ok, no) => {
    const r = http.request(new URL(base + p), { method, headers: { ...headers, "content-length": String(Buffer.byteLength(body)) } }, (res) => {
      const cs: Buffer[] = [];
      res.on("data", (c: Buffer) => cs.push(c));
      res.on("end", () => ok({ status: res.statusCode ?? 0, headers: flatHeaders(res.headers), body: Buffer.concat(cs) }));
      res.on("error", no);
    });
    r.on("error", no);
    r.end(body);
  });
}
/** a request of a scripted VIZ sender: its path, headers (signed with `key`) and body */
interface SReq { p: string; h: Record<string, string>; body: Buffer }
function sreq(p: string, o: { store: string; gen: number; key: crypto.KeyObject; id: string; body?: unknown; raw?: Buffer; echo?: [string, number] }): SReq {
  const body = o.raw ?? Buffer.from(JSON.stringify(o.body ?? {}));
  const h: Record<string, string> = { "content-type": "application/json", "viz-store": o.store, "viz-generation": String(o.gen), "message-id": o.id, "idempotency-key": o.id,
    ...(o.echo ? { "viz-fence": String(o.echo[1]), "viz-fence-store": o.echo[0] } : {}) };
  h["viz-signature"] = crypto.sign(null, tReq("POST", p, h, body), o.key).toString("base64");
  return { p, h, body };
}
const unsigned = (q: SReq): SReq => { const h = { ...q.h }; delete h["viz-signature"]; return { ...q, h }; };
const sendS = (base: string, q: SReq) => rawSend(base, q.p, q.h, q.body);
/** whether an answer to `q` is signed over a(q, r) with `pub` */
function answerVerifies(r: Raw, q: { method: string; p: string; h: Hd; body: Buffer }, pub: crypto.KeyObject): boolean {
  const sig = r.headers["viz-signature"];
  if (!sig) return false;
  try { return crypto.verify(null, tAns(r.status, r.headers, tReq(q.method, q.p, q.h, q.body), r.body), pub, Buffer.from(sig, "base64")); } catch { return false; }
}
const codeOfRaw = (r: Raw): unknown => { try { return (JSON.parse(r.body.toString("utf8")) as { code?: unknown }).code; } catch { return undefined; } };

/** A scripted receiver at a sender's peer URL: per entity, a handler of each request (with its number for that entity),
 *  by default a forward to `target` that passes the request's fencing headers, signature and body through, and the
 *  answer's back. */
interface FakeReq { method: string; path: string; headers: Record<string, string>; body: Buffer; e: string; n: number; at: number }
interface Fake { url: string; target: string; reqs: FakeReq[]; by: Map<string, (q: FakeReq, res: http.ServerResponse) => void>; hung: http.ServerResponse[]; close(): Promise<void> }
const PASS_REQ = ["content-type", "message-id", "idempotency-key", "conversation-key"];
const PASS_ANS = ["content-type", "viz-store", "viz-generation", "viz-signature", "retry-after", "idempotent-replayed"];
async function forwardTo(to: string, q: FakeReq, res: http.ServerResponse, body: Buffer = q.body): Promise<void> {
  try {
    const a = await rawSend(to, q.path, Object.fromEntries(Object.entries(q.headers).filter(([k]) => k.startsWith("viz-") || PASS_REQ.includes(k))), body);
    res.writeHead(a.status, Object.fromEntries(Object.entries(a.headers).filter(([k]) => PASS_ANS.includes(k))));
    res.end(a.body);
  } catch { res.destroy(); }
}
const bare = (res: http.ServerResponse, status: number, headers: Record<string, string> = {}) => { res.writeHead(status, { "content-type": "application/json", ...headers }); res.end("{}"); };
/** an answer signed with `key` over a(q, r), as a VIZ receiver's */
function answerAs(res: http.ServerResponse, q: FakeReq, key: crypto.KeyObject, status: number, hs: Record<string, string>, body: unknown): void {
  const b = Buffer.from(JSON.stringify(body));
  const sig = crypto.sign(null, tAns(status, hs, tReq(q.method, q.path, q.headers, q.body), b), key).toString("base64");
  res.writeHead(status, { "content-type": "application/json", ...hs, "viz-signature": sig });
  res.end(b);
}
async function fakeServer(): Promise<Fake> {
  const fk: Fake = { url: "", target: "", reqs: [], by: new Map(), hung: [], close: async () => {} };
  const server = http.createServer((req, res) => {
    const cs: Buffer[] = [];
    req.on("data", (c: Buffer) => cs.push(c));
    req.on("end", () => {
      const p = req.url ?? "";
      const e = decodeURIComponent(p.split("/")[2] ?? "");
      const q: FakeReq = { method: req.method ?? "", path: p, headers: flatHeaders(req.headers), body: Buffer.concat(cs), e, n: fk.reqs.filter((r) => r.e === e).length + 1, at: performance.now() };
      fk.reqs.push(q);
      // the entity's handler is chosen by comparing names with the test's own, never looked up by the request's text,
      // and called only when it is a function
      let h: ((q: FakeReq, res: http.ServerResponse) => void) | undefined;
      for (const [name, fn] of fk.by) if (name === e) h = fn;
      if (typeof h === "function") h(q, res); else void forwardTo(fk.target, q, res);
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  fk.url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  fk.close = () => new Promise((ok) => { for (const r of fk.hung) r.destroy(); server.closeAllConnections(); server.close(() => ok()); });
  return fk;
}

/** durable-op6.md 11.7, the gate peer-auth, on the store `b` */
async function gatePeerAuth(mod: Mod, f: Fails, b: Backend): Promise<void> {
  const sink = await sinkGen(mod), impl = await implGen(mod);
  const pair = () => crypto.generateKeyPairSync("ed25519");
  const kA = pair(), kB = pair(), kB2 = pair(), kC = pair(), kS = pair(), kX = pair();
  const PEER = "runtime.peer_unauthenticated";
  const servers: HttpT.DurableHttp[] = [];
  const cli = await recorder(), fake = await fakeServer();
  type Be = ReturnType<typeof backendOf>;
  type Opts = Partial<HttpT.DurableHttpOptions> & { wrap?: (s: StoreT.Store) => StoreT.Store };
  const gens = new Map<Be, number>();
  const run = async (g: Generated, be: Be, o: Opts = {}) => {
    const n = (gens.get(be) ?? 0) + 1;
    gens.set(be, n);
    const { wrap, ...rest } = o;
    const st = be.forRun();
    const s = await mod.H.serveDurable(g, { store: wrap ? wrap(st) : st, generation: n, peers: {}, clock: () => 1000, onBreach: () => {}, onNotice: () => {}, ...rest });
    servers.push(s);
    return s;
  };
  // each store's id, from a first run (an operator reads it in the notice at the start of a run with keys, 11.2)
  const idOf = async (g: Generated, be: Be) => { const s = await run(g, be); const id = s.runtime.storeId; await s.close(); return id; };
  const heldOf = (be: Be, x: string) => (be.now().read(x).state?.man.live ?? []).filter((e) => e.held !== undefined).length;
  const logOpen = (be: Be, x: string) => {
    const D = be.now().read(x);
    return (D.state?.man.live ?? []).filter((e) => e.kind === "outbox" && e.status === "unsettled" && (D.records.get(e.key) as { queue?: { port?: string } } | undefined)?.queue?.port === "log").length;
  };
  let goN = 0;
  const go = (S: HttpT.DurableHttp, e: string) => post(S.url, `/v0/${e}/cli/Go`, { n: 1 }, { "message-id": `${e}-${++goN}` });
  const reqsOf = (e: string) => fake.reqs.filter((q) => q.e === e);
  try {
    const beA = backendOf(mod, b), beP = backendOf(mod, b), beO = backendOf(mod, b), beT = backendOf(mod, b), beB = backendOf(mod, b), beB2 = backendOf(mod, b);
    const sidA = await idOf(impl, beA), sidP = await idOf(impl, beP), sidO = await idOf(impl, beO), sidT = await idOf(impl, beT);
    const sidB = await idOf(sink, beB), sidB2 = await idOf(sink, beB2);

    // ---- the receiver
    const reads: string[] = [];
    const counting = (st: StoreT.Store): StoreT.Store => new Proxy(st, {
      get(t, k) {
        const v = Reflect.get(t, k, t) as unknown;
        if (k === "read") return (x: string) => { reads.push(x); return (v as (x: string) => unknown).call(t, x); };
        return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(t) : v;
      },
    });
    const events: DurT.RunEvent[] = [];
    const notesB: string[] = [];
    const authB: HttpT.PeerAuth = { key: kB.privateKey, peers: { SA: kS.publicKey, SC: kC.publicKey, [sidA]: kA.publicKey, [sidP]: kA.publicKey, [sidO]: kA.publicKey, [sidT]: kA.publicKey } };
    const optsB = (): Opts => ({ peerAuth: authB, maxBody: 512, onNotice: (n) => { notesB.push(n); }, observe: (e) => { events.push(e); }, wrap: counting });
    let B = await run(sink, beB, optsB());
    fake.target = B.url;
    const pemB = String(kB.publicKey.export({ type: "spki", format: "pem" })).trim();
    f.ok(notesB.some((n) => n.includes(sidB) && n.includes(pemB)), `[${b}] with keys, the store's id and public key are written in a notice at the start (${JSON.stringify(notesB)})`);
    // the answers written before the body is read whole carry no fencing header and no signature
    for (const [what, want, r] of [
      ["a 404", 404, await rawSend(B.url, "/nope", {}, "")],
      ["a 405", 405, await rawSend(B.url, "/v0/x/log/Put", {}, "", "GET")],
      ["a 413", 413, await rawSend(B.url, "/v0/x/log/Put", { "content-type": "application/json", "viz-store": "SA", "viz-generation": "1" }, " ".repeat(600))],
    ] as const) {
      f.ok(r.status === want && !["viz-store", "viz-generation", "viz-signature"].some((k) => k in r.headers), `[${b}] with keys, ${what} of serveDurable carries no fencing header and no Viz-Signature (${r.status} ${JSON.stringify(r.headers)})`);
    }
    // a later answer, a 400 included, is signed over a(q, r)
    const badPath = { method: "POST", p: "/v0/%E0%A4%A/log/Put", h: { "content-type": "application/json" }, body: Buffer.from("{}") };
    const r400 = await rawSend(B.url, badPath.p, badPath.h, badPath.body);
    f.ok(r400.status === 400 && answerVerifies(r400, badPath, kB.publicKey), `[${b}] a 400 after the body is read is signed over a(q, r) (${r400.status} ${JSON.stringify(r400.headers)})`);
    const q1 = sreq("/v0/x/log/Put", { store: "SA", gen: 1, key: kS.privateKey, id: "q1", body: { n: 1 } });
    const r1 = await sendS(B.url, q1);
    f.ok(r1.status === 200 && answerVerifies(r1, { method: "POST", ...q1 }, kB.publicKey) && B.runtime.payload("x")?.fence.SA === 1,
      `[${b}] a request signed over m(q) as 11.2 writes it is taken, its answer signed over a(q, r), and its generation fences (${r1.status} ${r1.body.toString()}; ${JSON.stringify(B.runtime.payload("x")?.fence)})`);
    // forged: no read of the instance, no check, no commit; the fence unchanged; the sender's next request taken
    const forged: [string, SReq][] = [
      ["unsigned", unsigned(sreq("/v0/x/log/Put", { store: "SA", gen: 99, key: kX.privateKey, id: "f1", body: { n: 2 } }))],
      ["signed with a key no store is bound to", sreq("/v0/x/log/Put", { store: "SA", gen: 99, key: kX.privateKey, id: "f2", body: { n: 2 } })],
      ["signed for SA with SC's key (another trusted store's)", sreq("/v0/x/log/Put", { store: "SA", gen: 99, key: kC.privateKey, id: "f3", body: { n: 2 } })],
      ["signed with a key no store is bound to, its body not JSON", sreq("/v0/x/log/Put", { store: "SA", gen: 99, key: kX.privateKey, id: "f4", raw: Buffer.from("{") })],
      ["with a forged echo, unsigned", unsigned(sreq("/v0/x/log/Put", { store: "SA", gen: 1, key: kX.privateKey, id: "f5", body: { n: 2 }, echo: [sidB, 50] }))],
    ];
    for (const [what, q] of forged) {
      reads.length = 0;
      events.length = 0;
      const r = await sendS(B.url, q);
      const touched = reads.filter((x) => x === "x").length, seen = events.filter((e) => "x" in e && e.x === "x").length;
      f.ok(r.status === 403 && codeOfRaw(r) === PEER && touched === 0 && seen === 0, `[${b}] a request ${what}: 403 ${PEER}, no read of the instance, no check, no commit (${r.status} ${r.body.toString()}; ${touched} reads, ${seen} events)`);
    }
    const r2 = await sendS(B.url, sreq("/v0/x/log/Put", { store: "SA", gen: 1, key: kS.privateKey, id: "q2", body: { n: 2 } }));
    f.ok(B.runtime.payload("x")?.fence.SA === 1 && r2.status === 200, `[${b}] after the forged requests the fence of SA is unchanged, and SA's next request is taken (${JSON.stringify(B.runtime.payload("x")?.fence)}; ${r2.status})`);
    // a signed request with a part of it changed
    let tn = 0;
    const tq = () => sreq("/v0/x/log/Put", { store: "SA", gen: 1, key: kS.privateKey, id: `t${++tn}`, body: { n: 2 }, echo: [sidB, 1] });
    const ctl = await sendS(B.url, tq());
    f.ok(ctl.status === 200, `[${b}] a signed request with an echo is taken (${ctl.status} ${ctl.body.toString()})`);
    const changes: [string, (q: SReq) => void][] = [
      ["its body", (q) => { q.body = Buffer.from(JSON.stringify({ n: 3 })); }],
      ["its generation", (q) => { q.h["viz-generation"] = "2"; }],
      ["its echo's generation", (q) => { q.h["viz-fence"] = "2"; }],
      ["its echo's store", (q) => { q.h["viz-fence-store"] = "SZ"; }],
      ["an empty Conversation-Key added", (q) => { q.h["conversation-key"] = ""; }],
      ["a Conversation-Key added", (q) => { q.h["conversation-key"] = "k"; }],
    ];
    for (const [what, change] of changes) {
      const q = tq();
      change(q);
      const r = await sendS(B.url, q);
      f.ok(r.status === 403 && codeOfRaw(r) === PEER, `[${b}] a signed request with ${what} changed: 403 (${r.status} ${r.body.toString()})`);
    }
    // R4's holds: lifted by a signed echo, not by a forged one (the earlier run crashed: no stop record lifts them, O2 (b))
    await B.close({ stop: false });
    B = await run(sink, beB, optsB());
    fake.target = B.url;
    const gB = B.runtime.g;
    const r5 = await sendS(B.url, sreq("/v0/x/log/Put", { store: "SA", gen: 1, key: kS.privateKey, id: "q5", body: { n: 1 } }));
    const held0 = heldOf(beB, "x");
    f.ok(r5.status === 200 && held0 > 0, `[${b}] the first commit of a newer run holds SA's records (R4: ${held0} held)`);
    const forgedEcho: [string, SReq][] = [
      ["signed with a key no store is bound to", sreq("/v0/x/log/Put", { store: "SA", gen: 1, key: kX.privateKey, id: "fe1", body: { n: 1 }, echo: [sidB, gB] })],
      ["unsigned", unsigned(sreq("/v0/x/log/Put", { store: "SA", gen: 1, key: kX.privateKey, id: "fe2", body: { n: 1 }, echo: [sidB, gB] }))],
    ];
    for (const [what, q] of forgedEcho) {
      const r = await sendS(B.url, q);
      f.ok(r.status === 403 && heldOf(beB, "x") === held0, `[${b}] a forged echo ${what}: 403, the holds unchanged (${r.status}; ${heldOf(beB, "x")} held)`);
    }
    const q6 = sreq("/v0/x/log/Put", { store: "SA", gen: 1, key: kS.privateKey, id: "q6", body: { n: 1 }, echo: [sidB, gB] });
    const r6 = await sendS(B.url, q6);
    f.ok(r6.status === 200 && heldOf(beB, "x") === 0, `[${b}] SA's signed echo lifts the holds of its records (${r6.status}; ${heldOf(beB, "x")} held)`);
    // a signed request replayed: a network copy (Lemma AR)
    events.length = 0;
    const rr = await sendS(B.url, q6);
    const commits = events.filter((e) => e.t === "commit" && e.x === "x").length;
    f.ok(rr.status === 200 && rr.headers["idempotent-replayed"] === "true" && commits === 0 && B.runtime.payload("x")?.fence.SA === 1,
      `[${b}] a signed request replayed byte for byte: answered from the response index, nothing run or committed, the fence unchanged (${rr.status} ${JSON.stringify(rr.headers)}; ${commits} commits)`);
    const authB2: HttpT.PeerAuth = { key: kB2.privateKey, peers: { SA: kS.publicKey } };
    let B2 = await run(sink, beB2, { peerAuth: authB2 });
    await sendS(B2.url, sreq("/v0/x/log/Put", { store: "SA", gen: 1, key: kS.privateKey, id: "b2a", body: { n: 1 } }));
    await B2.close({ stop: false });
    B2 = await run(sink, beB2, { peerAuth: authB2 });
    await sendS(B2.url, sreq("/v0/x/log/Put", { store: "SA", gen: 1, key: kS.privateKey, id: "b2b", body: { n: 1 } }));
    const held2 = heldOf(beB2, "x");
    const rb2 = await sendS(B2.url, q6);
    f.ok(held2 > 0 && rb2.status === 200 && heldOf(beB2, "x") === held2, `[${b}] the signed request replayed to a second receiver: its echo, of another store, lifts no hold there (${rb2.status}; ${held2} held before, ${heldOf(beB2, "x")} after)`);
    const B3 = await run(sink, backendOf(mod, b), { peerAuth: authB2, horizon: 1 });
    const qa = sreq("/v0/x/log/Put", { store: "SA", gen: 1, key: kS.privateKey, id: "h1", body: { n: 1 } });
    await sendS(B3.url, qa);
    await sendS(B3.url, sreq("/v0/x/log/Put", { store: "SA", gen: 1, key: kS.privateKey, id: "h2", body: { n: 2 } }));
    const inst = JSON.stringify(B3.runtime.payload("x")?.inst);
    const rq = await sendS(B3.url, qa);
    f.ok(rq.status === 500 && JSON.stringify(B3.runtime.payload("x")?.inst) === inst, `[${b}] the signed request replayed after its entry left the index (its id kept): the Q10 finding, not run (${rq.status} ${rq.body.toString().slice(0, 120)})`);
    // the default and the opt-out
    const D0 = await run(sink, backendOf(mod, b));
    const defaults: [string, SReq, number][] = [
      ["a signed request with fencing headers", sreq("/v0/x/log/Put", { store: "SA", gen: 1, key: kS.privateKey, id: "d1", body: { n: 1 } }), 403],
      ["an unsigned request with fencing headers", unsigned(sreq("/v0/x/log/Put", { store: "SA", gen: 1, key: kS.privateKey, id: "d2", body: { n: 1 } })), 403],
      ["a Viz-Signature without fencing headers", { p: "/v0/x/log/Put", h: { "content-type": "application/json", "message-id": "d3", "viz-signature": `${"A".repeat(86)}==` }, body: Buffer.from(JSON.stringify({ n: 1 })) }, 400],
      ["a request without fencing headers", { p: "/v0/x/log/Put", h: { "content-type": "application/json", "message-id": "d4" }, body: Buffer.from(JSON.stringify({ n: 1 })) }, 200],
    ];
    for (const [what, q, want] of defaults) {
      const r = await sendS(D0.url, q);
      f.ok(r.status === want && (want !== 403 || codeOfRaw(r) === PEER), `[${b}] without peerAuth, ${what}: ${want} (${r.status} ${r.body.toString()})`);
    }
    const notesN: string[] = [];
    const N0 = await run(sink, backendOf(mod, b), { peerAuth: "none", onNotice: (n) => { notesN.push(n); } });
    const rn = await sendS(N0.url, unsigned(sreq("/v0/x/log/Put", { store: "SA", gen: 1, key: kS.privateKey, id: "n1", body: { n: 1 } })));
    f.ok(rn.status === 200 && notesN.some((n) => n.includes("\"none\"") && n.includes("OI-13")), `[${b}] peerAuth "none": the fencing headers taken from anyone, with a notice at the start (${rn.status}; ${JSON.stringify(notesN)})`);

    // ---- the sender
    const notesA: string[] = [];
    const copies: { e: string; t: string }[] = [];
    const onBreach = (e: string, br: string[]) => { for (const t of br) copies.push({ e, t }); };
    const copiesOf = (e: string) => copies.filter((c) => c.e === e && /handed again on 'log'/.test(c.t)).length;
    const noted = (e: string, what: RegExp) => notesA.some((n) => n.includes(`'${e}'`) && what.test(n));
    const authA = (ports?: Record<string, string>): HttpT.PeerAuth => ({ key: kA.privateKey, peers: { [sidB]: kB.publicKey, [sidB2]: kB2.publicKey, SC: kC.publicKey }, ...(ports ? { ports } : {}) });
    const optsA = (o: Opts = {}): Opts => ({ peers: { cli: cli.url, log: fake.url }, retryDelay: 40, attempts: 2, timeout: 2000, peerAuth: authA(), onNotice: (n) => { notesA.push(n); }, onBreach, ...o });
    const A = await run(impl, beA, optsA());
    const taken = async (be: Be, e: string, S: HttpT.DurableHttp = A) => { await go(S, e); return until(() => logOpen(be, e) === 0 && !!B.runtime.payload(e)); };
    const learned = (S: HttpT.DurableHttp, e: string) => S.runtime.payload(e)?.peers.log;
    // two VIZ stores with keys: taken, fences raised both ways, the peer learned; the next hand-off echoes it
    const okL = await taken(beA, "L");
    f.ok(okL && learned(A, "L") === sidB && A.runtime.payload("L")?.fence[sidB] === B.runtime.g && B.runtime.payload("L")?.fence[sidA] === A.runtime.g,
      `[${b}] two VIZ stores with keys: the hand-off taken, each fence raised, the peer learned (${okL}; ${JSON.stringify(A.runtime.payload("L")?.peers)} ${JSON.stringify(A.runtime.payload("L")?.fence)}; ${JSON.stringify(B.runtime.payload("L")?.fence)})`);
    // a bound port (learned): answers without fencing headers are no answer, whatever their status
    let openL = -1, echoL = "";
    fake.by.set("L", (q, res) => {
      if (q.n === 2) echoL = `${q.headers["viz-fence"]}/${q.headers["viz-fence-store"]}`;
      if (q.n === 6) openL = logOpen(beA, "L");
      if (q.n >= 6) { void forwardTo(fake.target, q, res); return; }
      bare(res, [200, 409, 412, 409][q.n - 2]);
    });
    await go(A, "L");
    const okL2 = await until(() => reqsOf("L").length >= 6 && logOpen(beA, "L") === 0);
    f.ok(okL2 && openL === 2 && !A.runtime.isStopped && learned(A, "L") === sidB && echoL === `${B.runtime.g}/${sidB}` && noted("L", /no fencing headers/) && copiesOf("L") >= 1,
      `[${b}] a port whose VIZ peer is learned: answers 200, 409, 412 and 409 without fencing headers are no answer (never taken or lost, the run not stopped, the peer kept, reported, handed again and counted), then the peer takes it (${okL2}; open ${openL}; echo ${echoL}; ${learned(A, "L")}; copies ${copiesOf("L")})`);
    // an unbound port: answers with the peer's fencing headers that do not verify are no answer
    const fakes: [string, (q: FakeReq, res: http.ServerResponse) => void][] = [
      ["412 unsigned", (_q, res) => { bare(res, 412, { "viz-store": sidB, "viz-generation": "9" }); }],
      ["412 signed with another trusted store's key", (q, res) => { answerAs(res, q, kC.privateKey, 412, { "viz-store": sidB, "viz-generation": "9" }, { outcome: "fenced" }); }],
      ["200 signed with a key no store is bound to", (q, res) => { answerAs(res, q, kX.privateKey, 200, { "viz-store": sidB, "viz-generation": "9" }, { outcome: "taken" }); }],
      ["200 unsigned", (_q, res) => { bare(res, 200, { "viz-store": sidB, "viz-generation": "9" }); }],
    ];
    for (const [i, [what, h]] of fakes.entries()) {
      const e = `F${i}`;
      let at3 = "";
      fake.by.set(e, (q, res) => {
        if (q.n === 3) { const P = A.runtime.payload(e); at3 = JSON.stringify({ fence: P?.fence[sidB], peer: P?.peers.log, open: logOpen(beA, e), copies: copiesOf(e) }); void forwardTo(fake.target, q, res); return; }
        h(q, res);
      });
      await go(A, e);
      const ok = await until(() => reqsOf(e).length >= 3 && logOpen(beA, e) === 0);
      f.ok(ok && at3 === JSON.stringify({ open: 2, copies: 2 }) && !A.runtime.isStopped && noted(e, /asserts nothing/),
        `[${b}] a fake receiver at the peer URL answers ${what} with the peer's Viz-Store: no stop, no fence, no peer learned, the unit unknown, handed again and counted (${ok}; ${at3}; stopped ${A.runtime.isStopped})`);
    }
    // a port bound in peerAuth.ports before any answer: a 200 without fencing headers, and one verified for another
    // store, are no answer
    const AP = await run(impl, beP, optsA({ peerAuth: authA({ log: sidB }) }));
    let atP = "";
    fake.by.set("P", (q, res) => {
      if (q.n === 1) { bare(res, 200); return; }
      if (q.n === 2) { answerAs(res, q, kC.privateKey, 200, { "viz-store": "SC", "viz-generation": "1" }, { outcome: "taken" }); return; }
      if (q.n === 3) atP = JSON.stringify({ open: logOpen(beP, "P"), peer: AP.runtime.payload("P")?.peers.log });
      void forwardTo(fake.target, q, res);
    });
    await go(AP, "P");
    const okP = await until(() => reqsOf("P").length >= 3 && logOpen(beP, "P") === 0);
    f.ok(okP && atP === JSON.stringify({ open: 2 }) && learned(AP, "P") === sidB, `[${b}] a port bound to its peer in peerAuth.ports: a 200 without fencing headers, then one signed by another trusted store, are no answer; the peer then takes it (${okP}; ${atP}; ${learned(AP, "P")})`);
    // a port declared "outside": a 200 without fencing headers settles the unit taken (PD), and forgets the peer
    let AO = await run(impl, beO, optsA());
    const okO1 = await taken(beO, "O", AO);
    await AO.close();
    AO = await run(impl, beO, optsA({ peerAuth: authA({ log: "outside" }) }));
    fake.by.set("O", (_q, res) => { bare(res, 200); });
    await go(AO, "O");
    const okO = await until(() => logOpen(beO, "O") === 0);
    f.ok(okO1 && okO && reqsOf("O").length === 2 && learned(AO, "O") === undefined, `[${b}] a port declared "outside": a 200 without fencing headers settles the unit taken and forgets the learned peer (PD) (${okO1} ${okO}; ${reqsOf("O").length} hand-offs; ${learned(AO, "O")})`);
    // a 413 of the peer, obtained for the hand-off's headers with a body over its maxBody, returned to the hand-off on
    // a bound port: no answer, never lost
    const okR1 = await taken(beA, "R");
    let openR = -1;
    fake.by.set("R", (q, res) => {
      if (q.n === 5) openR = logOpen(beA, "R");
      if (q.n >= 5) { void forwardTo(fake.target, q, res); return; }
      void forwardTo(fake.target, q, res, Buffer.alloc(600, 32));
    });
    await go(A, "R");
    const okR = await until(() => reqsOf("R").length >= 5 && logOpen(beA, "R") === 0);
    f.ok(okR1 && okR && openR === 2 && noted("R", /413/), `[${b}] a 413 of the peer (to the hand-off's headers, a body over its maxBody) on a bound port: unknown, reported, handed again, never lost (${okR1} ${okR}; open ${openR})`);
    // 11.5: a 503 of the verified peer: in flight, handed again at its retry_in (not before, a step's wake held), not
    // lost after `attempts` answers, and not counted when every earlier attempt was answered by that peer
    const okD1 = await taken(beA, "Df");
    fake.by.set("Df", (q, res) => {
      if (q.n === 2) void go(A, "Df");
      if (q.n >= 2 && q.n <= 4) { answerAs(res, q, kB.privateKey, 503, { "viz-store": sidB, "viz-generation": String(B.runtime.g), "retry-after": "1" }, { outcome: "deferred", retry_in: 250 }); return; }
      void forwardTo(fake.target, q, res);
    });
    await go(A, "Df");
    const okD = await until(() => (B.runtime.payload("Df")?.index.log?.length ?? 0) === 3 && logOpen(beA, "Df") === 0, 6000);
    const ts = reqsOf("Df").slice(1, 5).map((q) => q.at);
    const gaps = ts.slice(1).map((t, k) => Math.round(t - ts[k]));
    f.ok(okD1 && okD && gaps.length === 3 && gaps.every((g) => g >= 200) && copiesOf("Df") === 0,
      `[${b}] a 503 of the verified peer, three times: in flight, handed again at its retry_in, not lost, not counted (${okD1} ${okD}; gaps ~${JSON.stringify(gaps)} ms; copies ${copiesOf("Df")})`);
    // 11.5: a 403 runtime.peer_unauthenticated of a VIZ receiver: in flight, reported, never lost
    let openF = -1;
    fake.by.set("Fa", (q, res) => {
      if (q.n === 5) openF = logOpen(beA, "Fa");
      void forwardTo(q.n <= 4 ? B2.url : fake.target, q, res);
    });
    await go(A, "Fa");
    const okF = await until(() => reqsOf("Fa").length >= 5 && logOpen(beA, "Fa") === 0);
    f.ok(okF && openF === 2 && noted("Fa", /could not authenticate/), `[${b}] a 403 ${PEER} of a VIZ receiver that does not know this store: in flight, reported, never lost (${okF}; open ${openF})`);
    // 11.5 with Q16: an attempt answered unknown, then the peer's 503: the next hand-off counted
    const okU1 = await taken(beA, "U");
    fake.by.set("U", (q, res) => {
      if (q.n === 2) { res.destroy(); return; }
      if (q.n === 3) { answerAs(res, q, kB.privateKey, 503, { "viz-store": sidB, "viz-generation": String(B.runtime.g) }, { outcome: "deferred", retry_in: 30 }); return; }
      void forwardTo(fake.target, q, res);
    });
    await go(A, "U");
    const okU = await until(() => reqsOf("U").length >= 4 && logOpen(beA, "U") === 0);
    f.ok(okU1 && okU && copiesOf("U") === 2, `[${b}] an attempt with no answer, then a 503 of the verified peer: the hand-off after it is counted (${okU1} ${okU}; ${copiesOf("U")} copies counted, 2 expected)`);
    // and after a takeover: the run's first hand-off of a unit an earlier run handed, deferred by the peer: counted
    const AT1 = await run(impl, beT, optsA());
    const okT1 = await taken(beT, "T", AT1);
    fake.by.set("T", (q, res) => {
      if (q.n === 2) { fake.hung.push(res); return; }
      if (q.n === 3) { answerAs(res, q, kB.privateKey, 503, { "viz-store": sidB, "viz-generation": String(B.runtime.g) }, { outcome: "deferred", retry_in: 30 }); return; }
      void forwardTo(fake.target, q, res);
    });
    await go(AT1, "T");
    await until(() => reqsOf("T").length >= 2);
    await AT1.close({ stop: false });
    await run(impl, beT, optsA());
    const okT = await until(() => reqsOf("T").length >= 4 && logOpen(beT, "T") === 0);
    f.ok(okT1 && okT && copiesOf("T") === 2, `[${b}] after a takeover, the run's first hand-off deferred by the verified peer: the next hand-off counted too (${okT1} ${okT}; ${copiesOf("T")} copies counted, 2 expected)`);
    // without keys (no peerAuth), the sender takes no answer with fencing headers; one without them is a receiver
    // outside VIZ's
    const beAD = backendOf(mod, b);
    const AD = await run(impl, beAD, optsA({ peerAuth: undefined }));
    fake.by.set("Dd", (q, res) => { if (q.n === 1) bare(res, 200, { "viz-store": sidB, "viz-generation": "1" }); else bare(res, 200); });
    await go(AD, "Dd");
    const okDd = await until(() => reqsOf("Dd").length >= 2 && logOpen(beAD, "Dd") === 0);
    f.ok(okDd && noted("Dd", /no peerAuth keys/), `[${b}] without keys, a sender takes no answer with fencing headers (unknown, reported), and takes a receiver outside VIZ's (${okDd}; ${reqsOf("Dd").length} hand-offs)`);
    // a 412 without fencing headers on an unbound port: a receiver outside VIZ's refusal, never a stop (Lemma AP (b))
    fake.by.set("Z", (_q, res) => { bare(res, 412); });
    await go(A, "Z");
    const okZ = await until(() => reqsOf("Z").length >= 2 && logOpen(beA, "Z") === 0);
    f.ok(okZ && !A.runtime.isStopped, `[${b}] a 412 without fencing headers on an unbound port: a refusal (the unit lost after its tries), the run not stopped (${okZ}; stopped ${A.runtime.isStopped})`);

    // ---- found in review of the code (PR #87), each run on the code before its fix
    // the answer's body the sender keeps to verify is capped at its maxBody (1 MiB by default): a larger answer, signed
    // by the peer, cannot be verified, so it is no answer (unknown, reported), and the unit is handed again
    fake.by.set("Big", (q, res) => {
      if (q.n === 1) { answerAs(res, q, kB.privateKey, 200, { "viz-store": sidB, "viz-generation": String(B.runtime.g) }, { outcome: "taken", pad: "x".repeat(2 << 20) }); return; }
      void forwardTo(fake.target, q, res);
    });
    await go(A, "Big");
    const okBig = await until(() => reqsOf("Big").length >= 2 && logOpen(beA, "Big") === 0);
    f.ok(okBig && noted("Big", /larger than 1048576 bytes/), `[${b}] a signed 2xx of 2 MiB, over the sender's maxBody: not verified, no answer (unknown, reported), handed again (${okBig}; ${reqsOf("Big").length} hand-offs)`);
    // a store id HTTP does not carry as it is: serveDurable does not start (each answer's Viz-Store would be read
    // trimmed, and no answer would verify)
    let threwW: unknown, wGot = "";
    try {
      const sw = await mod.H.serveDurable(sink, { store: new mod.S.MemoryStore({ id: "SW " }), generation: 1, peers: {}, clock: () => 1000, onBreach: () => {}, onNotice: () => {}, peerAuth: { key: kB.privateKey, peers: { SA: kS.publicKey } } });
      servers.push(sw);
      const qw = sreq("/v0/x/log/Put", { store: "SA", gen: 1, key: kS.privateKey, id: "w1", body: { n: 1 } });
      const rw = await sendS(sw.url, qw);
      wGot = `started; answered ${rw.status}, its signature ${answerVerifies(rw, { method: "POST", ...qw }, kB.publicKey) ? "verifies" : "does not verify"}`;
    } catch (e) { threwW = e; }
    f.ok(threwW instanceof Error && threwW.message.includes("\"SW \""), `[${b}] a store id with trailing whitespace: serveDurable refuses to start (${threwW instanceof Error ? threwW.message : wGot})`);
    // 11.5: a retry_in beyond the longest timer (2^31 - 1 ms) is kept: the unit is released at the instant asked for, the
    // wait armed in bounded parts. Timers of at least 2^30 ms fire at once here, their delay counted in `warp`
    const LONG = 2 ** 31 - 1 + 1000;
    let warp = 0, t503 = 0, lateLw = -1, okLw = false;
    fake.by.set("Lw", (q, res) => {
      if (q.n === 1) { t503 = performance.now(); answerAs(res, q, kB.privateKey, 503, { "viz-store": sidB, "viz-generation": String(B.runtime.g) }, { outcome: "deferred", retry_in: LONG }); return; }
      if (q.n === 2) lateLw = Math.round(warp + performance.now() - t503);
      void forwardTo(fake.target, q, res);
    });
    const realSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = ((fn: (...a: unknown[]) => void, ms?: number, ...a: unknown[]) => {
      if ((ms ?? 0) >= 2 ** 30) { warp += ms!; return realSetTimeout(fn, 0, ...a); }
      return realSetTimeout(fn, ms, ...a);
    }) as unknown as typeof setTimeout;
    try {
      await go(A, "Lw");
      okLw = await until(() => reqsOf("Lw").length >= 2 && logOpen(beA, "Lw") === 0, 6000);
    } finally { globalThis.setTimeout = realSetTimeout; }
    f.ok(okLw && lateLw >= LONG, `[${b}] a 503 with retry_in ${LONG} ms (over the longest timer): handed again no earlier than asked (${okLw}; after ~${lateLw} ms)`);
    // in the runtime, with a scripted transport: a release ends only its own hold, and a stale deferral is no answer
    {
      const be = backendOf(mod, b);
      const handed: DurT.HandOff[] = [], releases: (() => void)[] = [];
      let deferredN = 0, unknownN = 0;
      const dr = new mod.D.DurableRuntime(impl, {
        store: be.forRun(), generation: 1, clock: () => 1000, onBreach: () => {},
        transport: (h) => { if (h.queue.port === "log") handed.push(h); else h.done("taken"); },
        onDeferred: (_x, _h, r) => { deferredN++; releases.push(r); },
        onUnknown: () => { unknownN++; },
      });
      dr.start();
      // a release that comes late (the adapter's timer of the first hold, after the host released it early and the unit
      // was deferred again) does not end the second hold
      dr.receive("H", "cli", "Go", [1], { id: "h1" });
      handed[0]?.done("deferred", { store: "SB", generation: 1 });
      releases[0]?.();
      dr.wake("H");
      handed[1]?.done("deferred", { store: "SB", generation: 1 });
      const before = handed.length;
      releases[0]?.();
      dr.wake("H");
      f.ok(before === 2 && deferredN === 2 && handed.length === 2, `[${b}] an earlier hold's release, late, does not end a newer hold of the same unit (${before} hand-offs before it, ${handed.length} after; ${deferredN} deferrals)`);
      // R3: a deferral of a run of the receiver at a generation below the one the instance has taken of it is no answer:
      // unknown, never a hold
      dr.receive("S5", "cli", "Go", [1], { id: "s1" });
      const h5 = handed[handed.length - 1];
      dr.receive("S5", "cli", "Go", [1], { id: "s2", from: "SB", generation: 2 });
      const d0 = deferredN, u0 = unknownN;
      h5?.done("deferred", { store: "SB", generation: 1 });
      f.ok(h5?.entity === "S5" && dr.payload("S5")?.fence.SB === 2 && deferredN === d0 && unknownN === u0 + 1,
        `[${b}] a deferral of a stale run of the receiver (generation 1, the instance's fence at 2): unknown, not a hold (${deferredN - d0} deferrals, ${unknownN - u0} unknown; fence ${JSON.stringify(dr.payload("S5")?.fence)})`);
    }
    // a keyed port: two conversations of one instance, two hand-offs in flight on one port
    const kimpl = await kImplGen(mod), ksink = await kSinkGen(mod);
    const beK = backendOf(mod, b), beKB = backendOf(mod, b);
    const sidK = await idOf(kimpl, beK), sidKB = await idOf(ksink, beKB);
    const BK = await run(ksink, beKB, { peerAuth: { key: kB.privateKey, peers: { [sidK]: kA.publicKey } } });
    let kn = 0, keyEnd = "";
    const AK = await run(kimpl, beK, {
      peers: { log: fake.url }, retryDelay: 40, attempts: 2, timeout: 2000, onNotice: (n) => { notesA.push(n); }, onBreach,
      peerAuth: { key: kA.privateKey, peers: { [sidKB]: kB.publicKey } }, fresh: () => `#k${++kn}${keyEnd}`,
    });
    const kOpen = (x: string) => { const D = beK.now().read(x); return (D.state?.man.live ?? []).filter((e) => e.kind === "outbox" && e.status === "unsettled").length; };
    // a Conversation-Key with trailing whitespace: never written (it would be read trimmed: another conversation, and a
    // signature that does not verify); one with a space inside goes as it is, verified and taken
    keyEnd = " ";
    fake.by.set("Kw", (q, res) => { void forwardTo(BK.url, q, res); });
    await go(AK, "Kw");
    keyEnd = "";
    const okKw = await until(() => kOpen("Kw") === 0);
    f.ok(okKw && reqsOf("Kw").length === 0 && noted("Kw", /Conversation-Key/), `[${b}] a Conversation-Key with trailing whitespace: the hand-off never written (the receiver gets nothing), the unit settled lost, reported (${okKw}; ${reqsOf("Kw").length} requests; open ${kOpen("Kw")})`);
    keyEnd = " x";
    fake.by.set("Ki", (q, res) => { void forwardTo(BK.url, q, res); });
    await go(AK, "Ki");
    keyEnd = "";
    const okKi = await until(() => kOpen("Ki") === 0);
    const kiKey = reqsOf("Ki")[0]?.headers["conversation-key"];
    f.ok(okKi && /^#k\d+ x$/.test(kiKey ?? "") && reqsOf("Ki").length === 1 && AK.runtime.payload("Ki")?.peers.log === sidKB,
      `[${b}] a Conversation-Key with a space inside: sent as it is, signed, verified and taken (${okKi}; ${JSON.stringify(kiKey)}; ${reqsOf("Ki").length} requests)`);
    // 11.2: a port's binding as it is when the answer comes: the first conversation's answer held, the second's taken by
    // the verified peer (learned), then the first answered 200 without fencing headers: no answer, the peer kept
    const held9: { res?: http.ServerResponse } = {};
    fake.by.set("K9", (q, res) => {
      if (q.n === 1) { held9.res = res; fake.hung.push(res); return; }
      void forwardTo(BK.url, q, res);
    });
    await go(AK, "K9");
    await until(() => reqsOf("K9").length >= 1);
    await go(AK, "K9");
    const learnt9 = await until(() => AK.runtime.payload("K9")?.peers.log === sidKB);
    if (held9.res) bare(held9.res, 200);
    const ok9 = await until(() => reqsOf("K9").length >= 3 && kOpen("K9") === 0);
    f.ok(learnt9 && ok9 && AK.runtime.payload("K9")?.peers.log === sidKB && noted("K9", /learned since the hand-off started/),
      `[${b}] a bare 200 to a hand-off made before the port's peer was learned, answered after: no answer, the peer kept, reported, handed again and taken (${learnt9} ${ok9}; ${reqsOf("K9").length} requests; peer ${AK.runtime.payload("K9")?.peers.log}; notices ${JSON.stringify(notesA.filter((n) => n.includes("'K9'")))})`);
    // 11.2: the binding judged at settlement on the final answer's own headers: try 1 answered 409 by the verified peer
    // (the port not bound when the hand-off started), the peer learned by another conversation's settlement, try 2
    // answered 404 without fencing headers: no answer (never `lost`), reported, handed again and taken
    const ckOf = (q: FakeReq) => q.headers["conversation-key"];
    let ck8: string | undefined, learnt8 = false;
    fake.by.set("K8", (q, res) => {
      ck8 ??= ckOf(q);
      if (ckOf(q) !== ck8) { void forwardTo(BK.url, q, res); return; }
      const t = reqsOf("K8").filter((r) => ckOf(r) === ck8).length;
      if (t === 1) { answerAs(res, q, kB.privateKey, 409, { "viz-store": sidKB, "viz-generation": String(BK.runtime.g) }, { outcome: "refused" }); void go(AK, "K8"); return; }
      if (t === 2) { void until(() => AK.runtime.payload("K8")?.peers.log === sidKB).then((ok) => { learnt8 = ok; bare(res, 404); }); return; }
      void forwardTo(BK.url, q, res);
    });
    await go(AK, "K8");
    const ok8 = await until(() => reqsOf("K8").length >= 3 && kOpen("K8") === 0);
    await new Promise((r) => setTimeout(r, 200));
    const tries8 = reqsOf("K8").filter((r) => ckOf(r) === ck8).length;
    f.ok(learnt8 && ok8 && tries8 === 3 && kOpen("K8") === 0 && noted("K8", /learned since the hand-off started/),
      `[${b}] a signed 409, the peer learned by another conversation, then a 404 without fencing headers: no answer (never lost), reported, handed again and taken (${learnt8} ${ok8}; ${tries8} tries of the first conversation, 3 expected; open ${kOpen("K8")}; notices ${JSON.stringify(notesA.filter((n) => n.includes("'K8'")))})`);
    // Q16 on the same answer: the attempt's last answer carried no verified fencing headers, so the hand-off after it
    // is counted (its receiver may be another than the peer)
    f.ok(copiesOf("K8") === 1, `[${b}] after an attempt whose last answer, without fencing headers, was no answer, the next hand-off is counted (${copiesOf("K8")} copies counted, 1 expected)`);
    // 11.2: the binding at settlement only where a learned peer binds the port: under "none" and on a port declared
    // "outside", a bare 200 to a hand-off made before the peer was learned is the receiver's answer, as when it started
    // (settled taken, never handed again)
    for (const [mode, e] of [["peerAuth \"none\"", "Kn"], ["a port declared \"outside\"", "Ko"]] as const) {
      const beS = backendOf(mod, b), beR = backendOf(mod, b);
      const sidS = await idOf(kimpl, beS), sidR = await idOf(ksink, beR);
      const R = await run(ksink, beR, { peerAuth: e === "Kn" ? "none" : { key: kB.privateKey, peers: { [sidS]: kA.publicKey } } });
      const S = await run(kimpl, beS, {
        peers: { log: fake.url }, retryDelay: 40, attempts: 2, timeout: 2000, onNotice: (n) => { notesA.push(n); }, onBreach, fresh: () => `#k${++kn}`,
        peerAuth: e === "Kn" ? "none" : { key: kA.privateKey, peers: { [sidR]: kB.publicKey }, ports: { log: "outside" } },
      });
      const sOpen = (x: string) => { const D = beS.now().read(x); return (D.state?.man.live ?? []).filter((r) => r.kind === "outbox" && r.status === "unsettled").length; };
      const heldE: { res?: http.ServerResponse } = {};
      fake.by.set(e, (q, res) => {
        if (q.n === 1) { heldE.res = res; fake.hung.push(res); return; }
        void forwardTo(R.url, q, res);
      });
      await go(S, e);
      await until(() => reqsOf(e).length >= 1);
      await go(S, e);
      const learntE = await until(() => S.runtime.payload(e)?.peers.log === sidR);
      if (heldE.res) bare(heldE.res, 200);
      const okE = await until(() => sOpen(e) === 0);
      await new Promise((r) => setTimeout(r, 200));
      f.ok(learntE && okE && reqsOf(e).length === 2,
        `[${b}] under ${mode}, a bare 200 to a hand-off made before the peer was learned, answered after: taken, not handed again (${learntE} ${okE}; ${reqsOf(e).length} requests, 2 expected; open ${sOpen(e)})`);
    }
    // 11.2 in the runtime, with a scripted transport on a bound port: two conversations of one instance, the second's
    // hand-off taken by the peer SB at generation 2 (learned, fence 2), then the first's answered
    {
      const lateRun = (x: string, wakeOnNotice: boolean) => {
        const handed: DurT.HandOff[] = [], unknownOf: DurT.HandOff[] = [], notes: string[] = [];
        let kn2 = 0, retryTaken = false;
        const be = backendOf(mod, b);
        const dr: DurT.DurableRuntime = new mod.D.DurableRuntime(kimpl, {
          store: be.forRun(), generation: 1, clock: () => 1000, onBreach: () => {}, fresh: () => `#r${++kn2}`, binds: () => true,
          transport: (h) => { handed.push(h); if (handed.length > 2) { retryTaken = true; h.done("taken", { store: "SB", generation: 2 }); } },
          onUnknown: (_x, h) => { unknownOf.push(h); },
          onNotice: (n) => { notes.push(n); if (wakeOnNotice) dr.wake(x); },
        });
        dr.start();
        dr.receive(x, "cli", "Go", [1], { id: `${x}1` });
        dr.receive(x, "cli", "Go", [1], { id: `${x}2` });
        handed[1]?.done("taken", { store: "SB", generation: 2 });
        const open = () => { const D = be.now().read(x); return (D.state?.man.live ?? []).filter((r) => r.kind === "outbox" && r.status === "unsettled").length; };
        return { dr, handed, unknownOf, notes, retried: () => retryTaken, open };
      };
      // the first's last try answered without fencing headers, an earlier try's verified answer of a stale run (SB at
      // generation 1): no answer (R3), and reported as the binding at settlement reports such an answer
      const s = lateRun("LS", false);
      s.handed[0]?.done("lost", { store: "SB", generation: 1 }, [], true);
      f.ok(s.handed.length === 2 && s.dr.payload("LS")?.peers.log === "SB" && s.unknownOf.length === 1 && s.notes.some((n) => /learned since the hand-off started/.test(n)),
        `[${b}] a bare last answer after a stale verified one, settled after the port's peer was learned: unknown, and reported (${s.handed.length} hand-offs; peer ${s.dr.payload("LS")?.peers.log}; ${s.unknownOf.length} unknown; notices ${JSON.stringify(s.notes)})`);
      // a host that wakes the instance from the notice: the unit is handed again and taken at once; the unit reported
      // unknown is the attempt the notice is of, never the retry that was taken
      const w = lateRun("LW", true);
      const first = w.handed[0];
      first?.done("taken", undefined, undefined, true);
      f.ok(w.retried() && w.open() === 0 && w.unknownOf.length === 1 && w.unknownOf[0] === first,
        `[${b}] a host's wake from the notice hands the unit again, taken at once: settled in the store, and the unit reported unknown is the first attempt's (${w.retried()}; open ${w.open()}; ${w.unknownOf.length} unknown; ${w.unknownOf.map((h) => h === first ? "the first attempt" : "the retry").join(", ")})`);
    }
  } finally {
    for (const s of servers) await s.close({ stop: false });
    await fake.close();
    await cli.close();
  }
}

// The gate peer-handoffs: the hand-offs of durable services with authenticated peers at the edges of what HTTP and a
// host carry (durable-op6.md 11.2, 11.5 and 11.7's last part), each case run on the code before its fix.

/** a keyed port of one conversation at a time whose answers wait for a peer: `max + 1` entries, then a deferral */
const BUSY_SVC = `
type K = opaque
contract C {
  key k: K
  message Open
  message More
  message Done
  queue 4
  protocol {
    initial Idle
    Idle ? Open -> Got
    Got ? More -> Both
    Both ! Done -> End
  }
}
service Busy {
  provides p: C max 1
}
`;
const BUSY_COMP = `
component Slow for Busy {
  on p[k]?Open { }
  on p[k]?More { send p[k]!Done }
}
`;

async function gatePeerHandoffs(mod: Mod, f: Fails, b: Backend): Promise<void> {
  const sink = await sinkGen(mod), impl = await implGen(mod);
  const pair = () => crypto.generateKeyPairSync("ed25519");
  const kA = pair(), kB = pair(), kS = pair(), kX = pair();
  const servers: HttpT.DurableHttp[] = [];
  const cli = await recorder(), fake = await fakeServer();
  type Be = ReturnType<typeof backendOf>;
  type Opts = Partial<HttpT.DurableHttpOptions>;
  const gens = new Map<Be, number>();
  const run = async (g: Generated, be: Be, o: Opts = {}) => {
    const n = (gens.get(be) ?? 0) + 1;
    gens.set(be, n);
    const s = await mod.H.serveDurable(g, { store: o.store ?? be.forRun(), generation: n, peers: {}, clock: () => 1000, onBreach: () => {}, onNotice: () => {}, ...o });
    servers.push(s);
    return s;
  };
  const idOf = async (g: Generated, be: Be) => { const s = await run(g, be); const id = s.runtime.storeId; await s.close(); return id; };
  const open = (be: Be, x: string) => {
    const D = be.now().read(x);
    return (D.state?.man.live ?? []).filter((e) => e.kind === "outbox" && e.status === "unsettled" && (D.records.get(e.key) as { queue?: { port?: string } } | undefined)?.queue?.port === "log").length;
  };
  let goN = 0;
  const go = (S: HttpT.DurableHttp, e: string) => post(S.url, `/v0/${encodeURIComponent(e)}/cli/Go`, { n: 1 }, { "message-id": `go-${++goN}` });
  const reqsOf = (e: string) => fake.reqs.filter((q) => q.e === e);
  const rejections: string[] = [];
  const onRejection = (e: unknown) => { rejections.push(String(e)); };
  const zone = process.env.TZ, realNow = Date.now;
  process.on("unhandledRejection", onRejection);
  try {
    const beA = backendOf(mod, b), beB = backendOf(mod, b);
    const sidA = await idOf(impl, beA), sidB = await idOf(sink, beB);
    const authB: HttpT.PeerAuth = { key: kB.privateKey, peers: { [sidA]: kA.publicKey, SA: kS.publicKey } };
    const authA: HttpT.PeerAuth = { key: kA.privateKey, peers: { [sidB]: kB.publicKey }, ports: { log: sidB } };
    const B = await run(sink, beB, { peerAuth: authB });
    fake.target = B.url;
    const notesA: string[] = [];
    const noted = (e: string, what: RegExp) => notesA.some((n) => n.includes(`'${e}'`) && what.test(n));
    const optsA = (o: Opts = {}): Opts => ({ peers: { cli: cli.url, log: fake.url }, retryDelay: 40, attempts: 2, timeout: 2000, peerAuth: authA, onNotice: (n) => { notesA.push(n); }, ...o });
    const A = await run(impl, beA, optsA());

    // 11.2: the signed header values travel as latin1 bytes. A unit of one message carries its id, which holds the
    // instance's name, and its Conversation-Key in headers (a keyed port, one message per Go): with a character of
    // U+0080 to U+00FF in either, it is verified and taken at the first try
    const kimpl = await kImplGen(mod), ksink = await kSinkGen(mod);
    const beK = backendOf(mod, b), beKB = backendOf(mod, b);
    const sidK = await idOf(kimpl, beK), sidKB = await idOf(ksink, beKB);
    const BK = await run(ksink, beKB, { peerAuth: { key: kB.privateKey, peers: { [sidK]: kA.publicKey } } });
    let kn = 0, keyEnd = "";
    const AK = await run(kimpl, beK, optsA({ peerAuth: { key: kA.privateKey, peers: { [sidKB]: kB.publicKey } }, fresh: () => `#k${++kn}${keyEnd}` }));
    const latin: [string, string, string][] = [["a message id", "Caf\u00e9", ""], ["a Conversation-Key", "Ck", "\u00ff\u00a0"]];
    for (const [what, e, end] of latin) {
      keyEnd = end;
      fake.by.set(e, (q, res) => { void forwardTo(BK.url, q, res); });
      await go(AK, e);
      const ok = await until(() => reqsOf(e).length >= 1 && open(beK, e) === 0);
      f.ok(ok && reqsOf(e).length === 1 && (BK.runtime.payload(e)?.index.log?.length ?? 0) === 1,
        `[${b}] ${what} with a character of U+0080 to U+00FF: signed as it travels, verified and taken at the first try (${ok}; ${reqsOf(e).length} hand-offs, 1 expected; ${JSON.stringify(notesA[notesA.length - 1])})`);
    }
    // a character beyond latin1 does not travel in a header: the hand-off is never written, the unit lost after its
    // tries, and the notice names that cause
    for (const [what, e, end, cause] of [["a message id with a character beyond Latin-1", "\u0141\u00f3", "", /beyond Latin-1/], ["a Conversation-Key with a character beyond Latin-1", "Cw", "\u0141", /beyond Latin-1/],
      ["a Conversation-Key with a control character", "Cc", "\u0001", /control character/], ["a Conversation-Key with a space at an end", "Cs", " ", /space or tab at an end/]] as const) {
      keyEnd = end;
      await go(AK, e);
      const ok = await until(() => open(beK, e) === 0 && noted(e, cause));
      f.ok(ok && reqsOf(e).length === 0, `[${b}] ${what}: the hand-off never written, the unit lost after its tries, the notice naming the cause (${ok}; ${reqsOf(e).length} requests; ${JSON.stringify(notesA[notesA.length - 1])})`);
    }
    // (in a unit of several messages the ids travel in its JSON body, and the instance's name percent-encoded in its path)
    await go(A, "\u0141\u00f3m");
    const ok2 = await until(() => open(beA, "\u0141\u00f3m") === 0 && !!B.runtime.payload("\u0141\u00f3m"));
    f.ok(ok2 && reqsOf("\u0141\u00f3m").length === 1, `[${b}] a unit of two messages of an instance whose name is beyond Latin-1: taken (${ok2}; ${reqsOf("\u0141\u00f3m").length} hand-offs)`);

    // 11.5: a Retry-After that is neither whole seconds nor an HTTP date asks for nothing: handed again after retryDelay;
    // an HTTP date is the instant it names, in its three forms
    const defer = (q: FakeReq, res: http.ServerResponse, retryAfter: string) => answerAs(res, q, kB.privateKey, 503, { "viz-store": sidB, "viz-generation": String(B.runtime.g), "retry-after": retryAfter }, { outcome: "deferred" });
    // (31 February of the next year is none either)
    const odd = ["1.5", "-5", "1 Jan 2001", "soon", `Sun, 31 Feb ${new Date().getUTCFullYear() + 1} 10:00:00 GMT`];
    fake.by.set("Ra", (q, res) => { if (q.n <= odd.length) defer(q, res, odd[q.n - 1]!); else void forwardTo(fake.target, q, res); });
    await go(A, "Ra");
    const ok3 = await until(() => reqsOf("Ra").length > odd.length && open(beA, "Ra") === 0);
    const at3 = reqsOf("Ra").map((q) => q.at), gaps3 = at3.slice(1).map((t, k) => Math.round(t - at3[k]!));
    f.ok(ok3 && gaps3.length === odd.length && gaps3.every((g) => g >= 30) && Math.min(...gaps3) < 900 && gaps3[0]! < 900, `[${b}] a 503 of the verified peer with Retry-After ${odd.map((x) => JSON.stringify(x)).join(", ")}: handed again after retryDelay (40 ms), never at once, nor after a number read from it (${ok3}; gaps ~${JSON.stringify(gaps3)} ms)`);
    const dates: [string, (d: Date) => string][] = [
      ["an IMF-fixdate", (d) => d.toUTCString()],
      ["an RFC 850 date", (d) => { const u = d.toUTCString().split(" "); return `${d.toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" })}, ${u[1]}-${u[2]}-${u[3]!.slice(2)} ${u[4]} GMT`; }],
      ["an asctime date", (d) => { const u = d.toUTCString().split(" "); return `${u[0]!.slice(0, 3)} ${u[2]} ${u[1]!.replace(/^0/, " ")} ${u[4]} ${u[3]}`; }],
    ];
    // (an asctime date names no zone and is UTC: read on a host whose own zone is not; the instant is two whole seconds
    // on, so that no phase of the current second hides a date not waited for)
    process.env.TZ = "America/Sao_Paulo";
    const asked = dates.map(([, form]) => ({ form, at: 0, late: NaN }));
    for (const [k, a] of asked.entries()) {
      fake.by.set(`Rd${k}`, (q, res) => {
        if (q.n === 1) { a.at = (Math.floor(Date.now() / 1000) + 2) * 1000; defer(q, res, a.form(new Date(a.at))); return; }
        if (q.n === 2) a.late = Date.now() - a.at;
        void forwardTo(fake.target, q, res);
      });
      await go(A, `Rd${k}`);
    }
    await until(() => asked.every((_, k) => reqsOf(`Rd${k}`).length >= 2 && open(beA, `Rd${k}`) === 0), 5000);
    const away = new Date(2026, 0, 1).getTimezoneOffset();
    if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone;
    f.ok(away !== 0, `[${b}] the dates were read in a zone that is not UTC (offset ${away})`);
    f.ok(asked.every((a) => a.late >= -20), `[${b}] a 503 with a Retry-After of ${dates.map(([w]) => w).join(", ")}: handed again at that instant, not before (~${JSON.stringify(asked.map((a) => a.late))} ms after it)`);
    // the two digits of an RFC 850 year are a year at most 50 years ahead (RFC 9110 5.6.7): a date some days short of 50
    // years ahead waits, one some days over is of the past, and is handed again at once
    // (read on 1 June, so that both are of the same year)
    const yy = (days: number) => { const d = new Date(); d.setUTCFullYear(d.getUTCFullYear() + 50, 5, 1); const u = new Date(d.getTime() + days * 86_400_000).toUTCString().split(" "); return `Sunday, ${u[1]}-${u[2]}-${u[3]!.slice(2)} 08:49:37 GMT`; };
    const june = new Date(new Date().setUTCMonth(5, 1)).getTime() - realNow();
    Date.now = () => realNow() + june;
    fake.by.set("Ry", (q, res) => { if (q.n === 1) defer(q, res, yy(2)); else defer(q, res, yy(-2)); });
    await go(A, "Ry");
    const okY = await until(() => reqsOf("Ry").length >= 2);
    await new Promise((r) => setTimeout(r, 200));
    Date.now = realNow;
    f.ok(okY && reqsOf("Ry").length === 2, `[${b}] a 503 with an RFC 850 date over 50 years ahead is one of the past, under 50 years ahead it is waited for (${reqsOf("Ry").length} hand-offs)`);
    // a timer waits at most 2^31 - 1 ms, and fires at once when given more: a longer `timeout` does not cut a try short,
    // and a longer `retryDelay` does not make the next try follow at once
    const beT = backendOf(mod, b);
    const sidT = await idOf(impl, beT);
    const BT = await run(sink, backendOf(mod, b), { peerAuth: { key: kB.privateKey, peers: { [sidT]: kA.publicKey } } });
    const T = await run(impl, beT, optsA({ timeout: 2 ** 32, retryDelay: 2 ** 32, attempts: 3, peerAuth: { key: kA.privateKey, peers: { [BT.runtime.storeId]: kB.publicKey } } }));
    fake.by.set("Tl", (q, res) => { setTimeout(() => { void forwardTo(BT.url, q, res); }, 60); });
    await go(T, "Tl");
    const ok4 = await until(() => open(beT, "Tl") === 0 && reqsOf("Tl").length > 0, 1000);
    fake.by.set("Tp", (_q, res) => { bare(res, 409); });
    await go(T, "Tp");
    await until(() => reqsOf("Tp").length >= 1);
    await new Promise((r) => setTimeout(r, 100));
    f.ok(ok4 && reqsOf("Tl").length === 1 && reqsOf("Tp").length === 1 && open(beT, "Tp") === 2,
      `[${b}] a timeout and a retryDelay of 2^32 ms, over the longest timer: a try answered after 60 ms is taken, and the try after a refusal does not follow at once (${ok4}; ${reqsOf("Tl").length} and ${reqsOf("Tp").length} requests, 1 and 1 expected; open ${open(beT, "Tp")})`);
    await T.close({ stop: false });

    // 11.2: both sides report a 403: the receiver once per store and cause, and of stores it does not know, whose ids
    // anyone can make up, a bounded number
    const notesR: string[] = [];
    const R = await run(sink, backendOf(mod, b), { peerAuth: authB, onNotice: (n) => { notesR.push(n); } });
    const refused = () => notesR.filter((n) => n.includes("refused (403 runtime.peer_unauthenticated)"));
    const forge = (store: string, id: string, sign = true) => { const q = sreq("/v0/x/log/Put", { store, gen: 1, key: kX.privateKey, id, body: { n: 1 } }); return sendS(R.url, sign ? q : unsigned(q)); };
    const st5: number[] = [];
    for (let k = 0; k < 3; k++) { st5.push((await forge("SA", `r${k}`)).status, (await forge("SA", `u${k}`, false)).status); }
    const two = refused();
    for (let k = 0; k < 40; k++) st5.push((await forge(k === 0 ? `S${"z".repeat(500)}\u009b` : `Z${k}`, `z${k}`)).status);
    const all = refused();
    f.ok(st5.every((s) => s === 403) && two.length === 2 && two.every((n) => n.includes('"SA"')) && two.some((n) => /signature does not verify/.test(n)) && two.some((n) => /no Viz-Signature/.test(n)),
      `[${b}] a receiver reports the requests it refuses with 403, once per store and cause (${two.length} notices for 6 requests, 2 expected: ${JSON.stringify(two)})`);
    f.ok(all.length === 2 + 16 + 1 && notesR.some((n) => /not reported again/.test(n)) && all.every((n) => n.length < 500 && /^[\x20-\x7e]*$/.test(n)),
      `[${b}] 40 made-up stores: a bounded number of notices, each short and of printable ASCII (${all.length - 2}, 17 expected: 16 and the one that says no more; the longest ${Math.max(0, ...all.map((n) => n.length))})`);
    // (the bound is of strangers: a peer of `peers` refused after them is reported all the same)
    await sendS(R.url, sreq("/v0/x/log/Put", { store: sidA, gen: 1, key: kX.privateKey, id: "late", body: { n: 1 } }));
    f.ok(refused().some((n) => n.includes(sidA)), `[${b}] a known peer refused after the made-up stores is reported (${refused().length} notices)`);
    const notesD: string[] = [];
    const Dn = await run(sink, backendOf(mod, b), { onNotice: (n) => { notesD.push(n); } });
    await sendS(Dn.url, sreq("/v0/x/log/Put", { store: sidA, gen: 1, key: kA.privateKey, id: "dn", body: { n: 1 } }));
    f.ok(notesD.some((n) => n.includes(sidA) && /no peerAuth keys/.test(n)), `[${b}] a receiver with no peerAuth reports the request it refuses with 403 (${JSON.stringify(notesD)})`);

    // D-FT-1: a copy of a unit the receiver took, past its response horizon: a 500 that does not say "not taken" (its
    // code), and a VIZ sender takes the outcome as unknown: never `lost`, reported
    const beH = backendOf(mod, b), beHB = backendOf(mod, b);
    const sidH = await idOf(impl, beH), sidHB = await idOf(sink, beHB);
    const HB = await run(sink, beHB, { peerAuth: { key: kB.privateKey, peers: { [sidH]: kA.publicKey, SA: kS.publicKey } }, horizon: 1 });
    const optsH = optsA({ peerAuth: { key: kA.privateKey, peers: { [sidHB]: kB.publicKey } } });
    let H = await run(impl, beH, optsH);
    fake.by.set("H", (q, res) => {
      // the first answer never comes back
      if (q.n === 1) { fake.hung.push(res); void rawSend(HB.url, q.path, Object.fromEntries(Object.entries(q.headers).filter(([k]) => k.startsWith("viz-") || PASS_REQ.includes(k))), q.body); return; }
      void forwardTo(HB.url, q, res);
    });
    await go(H, "H");
    const took = await until(() => (HB.runtime.payload("H")?.index.log?.length ?? 0) === 1);
    await H.close(); // a clean stop: its stop record lifts the holds, so the next run may settle the unit
    const next = await sendS(HB.url, sreq("/v0/H/log/Put", { store: "SA", gen: 1, key: kS.privateKey, id: "h2", body: { n: 2 } }));
    const unknownH: DurT.HandOff[] = [], breachH: string[] = [];
    const nH = reqsOf("H").length;
    H = await run(impl, beH, { ...optsH, onUnknown: (_x, h) => { unknownH.push(h); }, onBreach: (_x, br) => { breachH.push(...br); } });
    const ok6 = await until(() => unknownH.length >= 1);
    // no later answer can differ: it is held, not handed (nor counted) again in this run, whatever wakes its queue
    const c6 = beH.now().read("H").state?.c, d6 = breachH.length;
    H.runtime.wake("H");
    await new Promise((r) => setTimeout(r, 300)); // (retryDelay is 40 ms)
    H.runtime.wake("H");
    const told6 = notesA.filter((n) => n.includes("'H'") && /recorded_not_run/.test(n));
    f.ok(took && next.status === 200 && ok6 && open(beH, "H") === 2 && told6.length === 1,
      `[${b}] a copy of a unit taken, past the receiver's response horizon: answered 500 runtime.recorded_not_run, the outcome unknown at the sender (never lost), reported (${took} ${next.status} ${ok6}; open ${open(beH, "H")}, 2 expected; ${told6.length} notices)`);
    f.ok(reqsOf("H").length === nH + 1 && beH.now().read("H").state?.c === c6 && breachH.length === d6,
      `[${b}] and it is held: one hand-off in the run, no commit and no breach after it (${reqsOf("H").length - nH} hand-offs; ${breachH.length - d6} breaches after)`);
    await H.close({ stop: false });
    // the other entries refused by a finding: a unit partly taken before; a request the runtime never took says nothing
    // of the kind (its code is absent)
    const part = await sendS(HB.url, sreq("/v0/H/log", { store: "SA", gen: 1, key: kS.privateKey, id: "u", body: { messages: [{ message: "Put", id: "h2", fields: { n: 1 } }, { message: "Put", id: "h3", fields: { n: 1 } }] } }));
    const plain = await sendS(HB.url, sreq("/v0/H/log/Nope", { store: "SA", gen: 1, key: kS.privateKey, id: "h4", body: {} }));
    // (a dropped dedup record: here a copy in another conversation than its original's)
    const kd = await generatedFor(mod, load(KEYED_COPY_SVC.replace("cli: KFront max 3", "cli: KFront max 3 dedup").replace("  faults { dup 1 on cli }\n", ""), KEYED_COPY_COMP), "keyed-dedup");
    const KD = await run(kd, backendOf(mod, b), { peerAuth: "none" });
    const inConv = (k: string) => rawSend(KD.url, "/v0/e/cli/Go", { "content-type": "application/json", "conversation-key": k, "message-id": "kd1", "viz-store": "SA", "viz-generation": "1" }, "{}");
    const kd1 = await inConv("#a"), kd2 = await inConv("#b");
    f.ok(kd1.status === 200 && kd2.status === 500 && codeOfRaw(kd2) === "runtime.recorded_not_run", `[${b}] a copy in another conversation than its original's on a dedup port: 500 with the code (${kd1.status}, ${kd2.status} ${kd2.body.toString().slice(0, 200)})`);
    f.ok(part.status === 500 && codeOfRaw(part) === "runtime.recorded_not_run" && codeOfRaw(plain) === undefined, `[${b}] a unit partly taken before: 500 with the code too (${part.status} ${part.body.toString().slice(0, 160)}); a bad message, none (${plain.status})`);

    // 11.5: a deferred unit of several messages has its deferral's Retry-After, as a single message has
    const hang = await fakeServer();
    hang.by.set("x", (_q, res) => { hang.hung.push(res); });
    try {
      const Bz = await run(await generatedFor(mod, load(BUSY_SVC, BUSY_COMP), "busy"), backendOf(mod, b), { peerAuth: "none", peers: { p: hang.url } });
      const both2 = (k: string) => rawSend(Bz.url, "/v0/x/p", { "content-type": "application/json", "conversation-key": k, "viz-store": "SA", "viz-generation": "1" },
        JSON.stringify({ messages: [{ message: "Open", id: `${k}1`, fields: {} }, { message: "More", id: `${k}2`, fields: {} }] }));
      const rs = [await both2("#a"), await both2("#b"), await both2("#c")];
      const last = rs[2]!;
      f.ok(rs[0]!.status === 200 && rs[1]!.status === 200 && last.status === 503 && last.headers["retry-after"] === "1" && !("retry_in" in (JSON.parse(last.body.toString()) as object)),
        `[${b}] a unit of two messages deferred at a full port: 503 with Retry-After 1 (${rs.map((r) => r.status).join(", ")}; ${JSON.stringify(last.headers["retry-after"])})`);
    } finally { await hang.close(); }

    // `peerAuth` holds what 11.2 writes and nothing else: a private key given for a peer, in any form, a Map, a field it
    // does not have are refused before the runtime starts; what `createPublicKey` takes for a public key is taken
    const pem = (k: crypto.KeyObject, type: "pkcs8" | "spki") => k.export({ type, format: "pem" } as crypto.KeyExportOptions<"pem">);
    const key = kB.privateKey, pub = kS.publicKey;
    const webKey = await crypto.webcrypto.subtle.generateKey("Ed25519", true, ["sign", "verify"]) as { privateKey: crypto.webcrypto.CryptoKey; publicKey: crypto.webcrypto.CryptoKey };
    const configs: [string, unknown, boolean][] = [
      ["a peer's private key as PEM", { key, peers: { SA: pem(kS.privateKey, "pkcs8") } }, false],
      ["a peer's private key as DER", { key, peers: { SA: { key: kS.privateKey.export({ type: "pkcs8", format: "der" }), format: "der", type: "pkcs8" } } }, false],
      ["a peer's private key as JWK", { key, peers: { SA: { key: kS.privateKey.export({ format: "jwk" }), format: "jwk" } } }, false],
      ["a peer's private KeyObject", { key, peers: { SA: kS.privateKey } }, false],
      ["a peer's private KeyObject under `key`", { key, peers: { SA: { key: kS.privateKey } } }, false],
      ["a peer's private CryptoKey", { key, peers: { SA: webKey.privateKey } }, false],
      ["a peer's private CryptoKey under `key`", { key, peers: { SA: { key: webKey.privateKey } } }, false],
      ["a peer's private KeyObject under `key` of a class", { key, peers: { SA: new (class { key = kS.privateKey; })() } }, false],
      ["a peer's private key as PEM of a class", { key, peers: { SA: new (class { key = pem(kS.privateKey, "pkcs8"); })() } }, false],
      ["a peer's private key as PEM after its public one", { key, peers: { SA: `${String(pem(pub, "spki"))}${String(pem(kS.privateKey, "pkcs8"))}` } }, false],
      ["a peer's private key as DER named spki", { key, peers: { SA: { key: kS.privateKey.export({ type: "pkcs8", format: "der" }), format: "der", type: "spki" } } }, false],
      ["a peer's private key as PEM named spki", { key, peers: { SA: { key: pem(kS.privateKey, "pkcs8"), format: "pem", type: "spki" } } }, false],
      ["a peer's private key as PEM bytes named spki", { key, peers: { SA: { key: Buffer.from(String(pem(kS.privateKey, "pkcs8"))), format: "pem", type: "spki" } } }, false],
      ["a peer's encrypted private key as PEM", { key, peers: { SA: kS.privateKey.export({ type: "pkcs8", format: "pem", cipher: "aes-256-cbc", passphrase: "x" }) } }, false],
      ...(["base64", "hex"] as const).map((enc): [string, unknown, boolean] => [`a peer's private key as PEM in ${enc} named spki`, { key, peers: { SA: { key: Buffer.from(String(pem(kS.privateKey, "pkcs8"))).toString(enc), encoding: enc, format: "pem", type: "spki" } } }, false]),
      ["a peer's public key as PEM in base64", { key, peers: { SA: { key: Buffer.from(String(pem(pub, "spki"))).toString("base64"), encoding: "base64", format: "pem" } } }, true],
      ["an object of another realm", vm.runInNewContext("({ key: k, peers: { SA: p } })", { k: key, p: pub }), true],
      ["peers a Map", { key, peers: new Map([["SA", pub]]) }, false],
      ["ports a Map", { key, peers: { SA: pub }, ports: new Map([["log", "SA"]]) }, false],
      ["peerAuth a Map", new Map<string, unknown>([["key", key], ["peers", { SA: pub }]]), false],
      ["a field 'port'", { key, peers: { SA: pub }, port: { log: "SA" } }, false],
      ["a peer's public key as PEM", { key, peers: { SA: pem(pub, "spki") }, ports: { log: "SA" } }, true],
      ["a peer's public key as DER", { key, peers: { SA: { key: pub.export({ type: "spki", format: "der" }), format: "der", type: "spki" } } }, true],
      ["a peer's public key as JWK", { key, peers: { SA: { key: pub.export({ format: "jwk" }), format: "jwk" } } }, true],
      ["objects without a prototype", Object.assign(Object.create(null) as object, { key, peers: Object.assign(Object.create(null) as object, { SA: pub }) }), true],
    ];
    for (const [what, pa, takes] of configs) {
      let got = "taken";
      try { await run(sink, backendOf(mod, b), { peerAuth: pa as HttpT.PeerAuth }); } catch (e) { got = e instanceof TypeError && e.message.startsWith("peerAuth") ? "refused" : `threw ${String(e)}`; }
      f.ok(got === (takes ? "taken" : "refused"), `[${b}] peerAuth with ${what}: ${takes ? "taken" : "refused with a TypeError"} (${got})`);
    }
    // (refused before the runtime starts: a store with a unit in flight has nothing of it handed)
    {
      const beS = backendOf(mod, b);
      fake.by.set("Sr", (_q, res) => { res.destroy(); });
      const Sr = await run(impl, beS, optsA({ peerAuth: undefined, retryDelay: 100_000 }));
      await go(Sr, "Sr");
      await until(() => reqsOf("Sr").length === 1);
      await Sr.close();
      let e: unknown;
      try { await run(impl, beS, optsA({ peerAuth: { key: 1, peers: {} } as unknown as HttpT.PeerAuth })); } catch (x) { e = x; }
      await new Promise((r) => setTimeout(r, 150));
      f.ok(e instanceof TypeError && reqsOf("Sr").length === 1, `[${b}] a peerAuth refused starts nothing: no unit of the store is handed (${String(e)}; ${reqsOf("Sr").length} requests, 1 expected)`);
    }

    // a wake of the adapter that an ordinary error ends (the store's, once) is armed again after retryDelay: the unit it
    // was for is handed again without waiting for the instance's next step
    for (const op of ["read", "commit"] as const) {
      const beW = backendOf(mod, b), e = `W${op}`;
      let failing = 0, failed = 0;
      const st = beW.forRun();
      const flaky = new Proxy(st, {
        get(t, k) {
          const v = Reflect.get(t, k, t) as unknown;
          if (typeof v !== "function") return v;
          return (...a: unknown[]) => {
            if (k === op && failing > 0) { failing--; failed++; throw new Error(`the store's ${op} failed once`); }
            return (v as (...a: unknown[]) => unknown).apply(t, a);
          };
        },
      });
      const said: string[] = [];
      const realError = console.error;
      console.error = (...a: unknown[]) => { said.push(a.map(String).join(" ")); };
      try {
        // (the first attempt has no answer: its outcome is unknown, and the wake after it meets the store's error)
        const W = await run(impl, beW, optsA({ store: flaky, peerAuth: undefined, onUnknown: () => { if (!failed) failing = 1; } }));
        fake.by.set(e, (q, res) => { if (q.n === 1) res.destroy(); else bare(res, 200); });
        await go(W, e);
        const ok = await until(() => reqsOf(e).length >= 2 && open(beW, e) === 0, 1500);
        f.ok(ok && failed === 1 && said.filter((x) => x.includes(`a wake of '${e}'`)).length === 1,
          `[${b}] a wake ended by an error of the store's ${op}: reported, and armed again after retryDelay (${ok}; ${failed} failure; ${reqsOf(e).length} hand-offs, 2 expected; ${JSON.stringify(said)})`);
      } finally { console.error = realError; }
    }

    // a notice is a notice only: an onNotice that returns a promise that rejects leaves no rejection behind, which would
    // end the process (the adapter's notices, and the runtime's own)
    const fails = (() => Promise.reject(new Error("the notice sink is down"))) as unknown as (n: string) => void;
    await run(sink, backendOf(mod, b), { peerAuth: authB, onNotice: fails });
    {
      const handed: DurT.HandOff[] = [];
      let n2 = 0, told = 0;
      const dr = new mod.D.DurableRuntime(kimpl, {
        store: backendOf(mod, b).forRun(), generation: 1, clock: () => 1000, onBreach: () => {}, fresh: () => `#n${++n2}`, binds: () => true,
        transport: (h) => { handed.push(h); }, onNotice: (n) => { told++; return fails(n); },
      });
      dr.start();
      dr.receive("N", "cli", "Go", [1], { id: "n1" });
      dr.receive("N", "cli", "Go", [1], { id: "n2" });
      handed[1]?.done("taken", { store: "SB", generation: 2 });
      handed[0]?.done("taken", undefined, undefined, true); // no answer (11.2), reported
      await new Promise((r) => setTimeout(r, 20));
      f.ok(told === 1 && rejections.length === 0, `[${b}] an onNotice whose promise rejects: no unhandled rejection (${told} notices of the runtime, 1 expected; ${JSON.stringify(rejections)})`);
    }
  } finally {
    // (the process's clock and zone, for the gates after this one, whatever threw)
    Date.now = realNow;
    if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone;
    process.off("unhandledRejection", onRejection);
    for (const s of servers) await s.close({ stop: false });
    await fake.close();
    await cli.close();
  }
}

/** the gate `peer-waits` (durable-op6.md 11.5, durable-proof.md 3.5, 3.7): what the adapter does with a unit whose
 *  outcome stays unknown (how long it waits, and what it tells the operator), and after an error of the store at any
 *  entry (no unit waits for the instance's next step); on the store `b` */
async function gatePeerWaits(mod: Mod, f: Fails, b: Backend): Promise<void> {
  const sink = await sinkGen(mod), impl = await implGen(mod);
  const servers: HttpT.DurableHttp[] = [];
  const cli = await recorder(), fake = await fakeServer();
  type Be = ReturnType<typeof backendOf>;
  type Opts = Partial<HttpT.DurableHttpOptions>;
  const gens = new Map<Be, number>();
  const notes: string[] = [], said: string[] = [];
  const run = async (g: Generated, be: Be, o: Opts = {}) => {
    const n = (gens.get(be) ?? 0) + 1;
    gens.set(be, n);
    const s = await mod.H.serveDurable(g, { store: o.store ?? be.forRun(), generation: n, peers: { cli: cli.url, log: fake.url }, clock: () => 1000, retryDelay: 40, attempts: 2, timeout: 2000, peerAuth: "none",
      onBreach: () => {}, onNotice: (m) => { notes.push(m); }, ...o });
    servers.push(s);
    return s;
  };
  const open = (be: Be, x: string) => {
    const D = be.now().read(x);
    return (D.state?.man.live ?? []).filter((e) => e.kind === "outbox" && e.status === "unsettled" && (D.records.get(e.key) as { queue?: { port?: string } } | undefined)?.queue?.port === "log").length;
  };
  let goN = 0;
  const go = (s: HttpT.DurableHttp, e: string) => post(s.url, `/v0/${encodeURIComponent(e)}/cli/Go`, { n: 1 }, { "message-id": `w-${++goN}` });
  const reqsOf = (e: string) => fake.reqs.filter((q) => q.e === e);
  const gapsOf = (e: string, from = 0) => { const at = reqsOf(e).slice(from).map((q) => q.at); return at.slice(1).map((t, k) => Math.round(t - at[k]!)); };
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const viz = { "viz-store": "SV", "viz-generation": "1" };
  const answer = (res: http.ServerResponse, status: number, body: object, hs: Record<string, string> = viz) => { res.writeHead(status, { "content-type": "application/json", ...hs }); res.end(JSON.stringify(body)); };
  const notedOf = (e: string, what: RegExp) => notes.filter((n) => n.includes(`'${e}'`) && what.test(n)).length;
  /** `st`, whose operation `k` throws while `fail(k)` says so */
  const flaky = (st: StoreT.Store, fail: (k: string) => boolean) => new Proxy(st, {
    get(t, k) {
      const v = Reflect.get(t, k, t) as unknown;
      if (typeof v !== "function") return v;
      return (...a: unknown[]) => { if (fail(String(k))) throw new Error(`the store's ${String(k)} failed`); return (v as (...a: unknown[]) => unknown).apply(t, a); };
    },
  });
  const realError = console.error, realNow = Date.now;
  console.error = (...a: unknown[]) => { said.push(a.map(String).join(" ")); };
  try {
    // ---- Lemma U over HTTP. The unit is taken, its answer lost, the sender stops cleanly; the receiver then fails
    // before it can tell whether it took it, a 500 like any other: the sender's next run does not settle it lost
    for (const how of ["read", "quarantine", "finding"] as const) {
      const e = `O${how}`, beS = backendOf(mod, b), beR = backendOf(mod, b);
      let bad = "", cut = false;
      const st0 = flaky(beR.forRun(), (k) => k === bad);
      // (`cut`: the store returns the instance without one of its records: a store breach, the instance quarantined)
      const st = new Proxy(st0, { get(t, k) {
        const v = Reflect.get(t, k, t) as unknown;
        if (k !== "read") return v;
        return (x: string) => { const D = (v as (x: string) => StoreT.Snapshot).call(t, x); if (!cut || !D.state) return D; const records = new Map(D.records); records.delete([...records.keys()][0]!); return { ...D, records }; };
      } });
      const R = await run(sink, beR, { store: st, horizon: 1 });
      const codes: unknown[] = [];
      fake.by.set(e, (q, res) => {
        const hs = Object.fromEntries(Object.entries(q.headers).filter(([k]) => k.startsWith("viz-") || PASS_REQ.includes(k)));
        void rawSend(R.url, q.path, hs, q.body).then((a) => {
          if (q.n === 1) { fake.hung.push(res); return; } // the first answer never comes back
          codes.push(a.status, codeOfRaw(a));
          res.writeHead(a.status, Object.fromEntries(Object.entries(a.headers).filter(([k]) => PASS_ANS.includes(k))));
          res.end(a.body);
        }, () => res.destroy());
      });
      const s1 = await run(impl, beS);
      await go(s1, e);
      const took = await until(() => (R.runtime.payload(e)?.index.log?.length ?? 0) === 1);
      await s1.close();
      if (how === "finding") await rawSend(R.url, `/v0/${e}/log/Put`, { "content-type": "application/json", "message-id": "other" }, "{\"n\":2}"); // past the horizon
      if (how === "quarantine") { cut = true; await rawSend(R.url, `/v0/${e}/log/Put`, { "content-type": "application/json", "message-id": "other" }, "{\"n\":2}"); }
      else bad = how === "read" ? "read" : "commit";
      const unknown: string[] = [];
      const s2 = await run(impl, beS, { onUnknown: (x) => { unknown.push(x); } });
      const ok = await until(() => unknown.includes(e) || open(beS, e) === 0);
      f.ok(took && ok && open(beS, e) === 2 && unknown.includes(e) && codes.length > 0 && codes.every((c) => c === 500 || c === undefined),
        `[${b}] a receiver that fails before it can tell whether it took a unit (${how}): 500, and the unit, which it took and an earlier run handed, stays in flight (took ${took}; ${JSON.stringify(codes)}; open ${open(beS, e)}, 2 expected)`);
      await s2.close({ stop: false });
      await R.close({ stop: false });
    }
    // the error of a step not taken has no code, and a VIZ sender takes it as the refusal it is
    {
      const beS = backendOf(mod, b);
      const R = await run(await kImplGen(mod), backendOf(mod, b), { fresh: () => { throw new Error("the host's fresh is down"); } });
      const direct = await rawSend(R.url, "/v0/P/cli/Go", { "content-type": "application/json", "message-id": "p1", ...viz }, "{\"n\":1}");
      fake.by.set("P", (_q, res) => { answer(res, 500, { outcome: "error", error: "the step threw" }); });
      const s1 = await run(impl, beS);
      await go(s1, "P");
      const ok = await until(() => open(beS, "P") === 0);
      f.ok(direct.status === 500 && codeOfRaw(direct) === undefined && ok && reqsOf("P").length === 2,
        `[${b}] a step that throws, its input recorded nowhere: 500 without a code, and at a VIZ sender the unit is settled lost after the tries (${direct.status} ${String(codeOfRaw(direct))}; ${ok}; ${reqsOf("P").length} requests, 2 expected)`);
    }
    // a 500 runtime.recorded_not_run under "none" is the same answer: never settled, held
    {
      const beS = backendOf(mod, b);
      fake.by.set("N", (_q, res) => { answer(res, 500, { code: "runtime.recorded_not_run", error: "x" }); });
      const s = await run(impl, beS);
      await go(s, "N");
      await until(() => reqsOf("N").length >= 1);
      await wait(20);
      s.runtime.wake("N");
      await wait(230);
      f.ok(reqsOf("N").length === 1 && open(beS, "N") === 2 && notedOf("N", /recorded_not_run/) === 1, `[${b}] a 500 runtime.recorded_not_run under peerAuth "none": unknown, held and told once (${reqsOf("N").length} requests; open ${open(beS, "N")}; ${notedOf("N", /recorded_not_run/)} notices)`);
    }

    // ---- 3.5, 11.5: a unit an earlier run may have handed, which its receiver goes on refusing, is not settled lost:
    // its rounds come at longer and longer waits, a step's wake between two of them hands nothing, and the operator is
    // told once, with the last answer. The first wait is retryDelay, and a unit taken in the end lets its queue go on
    {
      const beS = backendOf(mod, b);
      let refuse = true;
      for (const e of ["L", "L2"]) fake.by.set(e, (q, res) => { if (q.n === 1) res.destroy(); else if (refuse) answer(res, 422, { code: "runtime.unit_over_capacity" }); else answer(res, 200, {}); });
      const s1 = await run(impl, beS, { retryDelay: 100_000 });
      await go(s1, "L");
      await go(s1, "L2");
      await until(() => reqsOf("L").length === 1 && reqsOf("L2").length === 1);
      await s1.close();
      const s2 = await run(impl, beS, { attempts: 1, retryDelay: 60 });
      // (a step, and its wake, in the first wait after a refusal: once the restart's own hand-off is answered, for while it is in
      // flight a step hands nothing for that reason)
      const waits = () => [...(s2.runtime as unknown as { pubs: Map<string, { busy: boolean; hold?: unknown }> }).pubs].some(([k, p]) => k.startsWith("L\u0000") && !p.busy && p.hold !== undefined);
      f.ok(await until(waits), `[${b}] a unit refused after a restart is held`);
      await go(s2, "L");
      const t0 = performance.now();
      while (performance.now() - t0 < 700) { s2.runtime.wake("L"); await wait(10); }
      const gaps = gapsOf("L", 1), n = reqsOf("L").length;
      f.ok(n >= 4 && n <= 6 && gaps.every((g, k) => g >= 60 * 2 ** k - 10) && open(beS, "L") === 4,
        `[${b}] a unit an earlier run may have handed, refused for ever: handed again after 60, 120, 240 ms, whatever wakes its queue, and never settled lost (gaps ~${JSON.stringify(gaps)} ms; open ${open(beS, "L")}, 4 expected)`);
      f.ok(notedOf("L", /422/) === 1 && notedOf("L2", /422/) === 1 && notes.some((m) => m.includes("'L'") && /stays in flight/.test(m) && /unit_over_capacity/.test(m)), `[${b}] the operator is told once for each unit that waits, with the last answer (${notedOf("L2", /422/)} for the second; ${JSON.stringify(notes.filter((m) => m.includes("'L'")))})`);
      refuse = false;
      const ok = await until(() => open(beS, "L") === 0, 4000);
      f.ok(ok, `[${b}] taken in the end, it is settled and its queue goes on (open ${open(beS, "L")}; ${reqsOf("L").length} requests)`);
    }

    // ---- 11.5, one wake to come for each queue: a deferral or a refusal of a unit whose earlier attempt has no known outcome
    // (a step taken has handed it again within the pause) takes back the wake that one asked for; so does an attempt whose
    // earlier wait, over the longest timer, is in its second part; and the waits of one conversation are not another's
    const wakesOf = (s: HttpT.DurableHttp) => { const n = { n: 0 }, rt = s.runtime as unknown as { wake: (x: string) => void }, real = rt.wake.bind(s.runtime); rt.wake = (x) => { n.n++; real(x); }; return n; };
    for (const how of ["deferred", "refused", "unknown, its wait in two parts"] as const) {
      const e = `W${how[0]}`, beS = backendOf(mod, b), LONGEST = 2 ** 31 - 1, parts = how.startsWith("unknown"), realTimeout = globalThis.setTimeout;
      fake.by.set(e, (q, res) => { if (q.n === 1 || (parts && q.n === 2)) res.destroy(); else if (q.n === 2) answer(res, how === "deferred" ? 503 : 422, { retry_in: 200 }); else answer(res, 200, {}); });
      // (a part of the longest timer goes off after 20 ms)
      if (parts) globalThis.setTimeout = ((fn: () => void, ms?: number, ...a: unknown[]) => realTimeout(fn, ms === LONGEST ? 20 : ms, ...(a as []))) as typeof setTimeout;
      try {
        const s = await run(impl, beS, { attempts: 1, retryDelay: parts ? LONGEST + 200 : 200 }), wakes = wakesOf(s);
        await go(s, e);
        await until(() => reqsOf(e).length === 1);
        await wait(100);
        await go(s, e);
        const ok = await until(() => reqsOf(e).length >= 3, 2000);
        f.ok(ok && wakes.n === 1, `[${b}] a unit whose outcome is unknown, handed again by a step within its pause, then ${how}: one wake of its queue is to come, not two (${reqsOf(e).length} requests; ${wakes.n} wakes)`);
        await s.close();
      } finally { globalThis.setTimeout = realTimeout; }
    }
    {
      let refusedOne = "";
      const times: { conv: string; at: number }[] = [];
      fake.by.set("WK", (q, res) => {
        const conv = String(q.headers["conversation-key"]);
        refusedOne ||= conv;
        times.push({ conv, at: times.length });
        if (conv === refusedOne && times.filter((t) => t.conv === conv).length > 1) answer(res, 422, {}); else res.destroy();
      });
      const s = await run(await kImplGen(mod), backendOf(mod, b), { attempts: 1, retryDelay: 60 });
      await go(s, "WK");
      await until(() => times.length === 1);
      await go(s, "WK");
      // (the refused one waits 60, 120, 240, 480 ms: the other goes on after each 60)
      const ofOne = () => times.filter((t) => t.conv === refusedOne), ok = await until(() => ofOne().length >= 5, 4000), at = ofOne().map((t) => t.at);
      const others = at[4]! - at[3]! - 1;
      f.ok(ok && others >= 2 && new Set(times.map((t) => t.conv)).size === 2, `[${b}] two conversations of one port, the unit of one refused at longer and longer waits: the other's is handed after each retryDelay (${others} times within the longest wait; ${times.length} requests)`);
      await s.close({ stop: false });
    }

    // ---- the store's error at any entry of a run leaves no unit waiting for the instance's next step
    {
      // a settlement that is committed, and its check cannot read: the queue's next unit
      const beS = backendOf(mod, b);
      let next = "", fails = 0;
      const st0 = beS.forRun();
      const st = new Proxy(st0, { get(t, k) {
        const v = Reflect.get(t, k, t) as unknown;
        if (typeof v !== "function") return v;
        return (...a: unknown[]) => {
          if (next === "check" && k === "read" ) { next = ""; fails++; throw new Error("the store's read failed once"); }
          const r = (v as (...a: unknown[]) => unknown).apply(t, a);
          if (next === "commit" && k === "commit") next = "check";
          return r;
        };
      } });
      fake.by.set("C", (q, res) => { if (q.n === 1) next = "commit"; answer(res, 200, {}); });
      const s = await run(impl, beS, { store: st });
      // (both steps before any answer: no later step wakes the instance)
      for (const id of ["c1", "c2"]) s.runtime.receive("C", "cli", "Go", [1], { id });
      const ok = await until(() => reqsOf("C").length >= 2 && open(beS, "C") === 0, 1500);
      f.ok(ok && fails === 1 && said.some((x) => x.includes("a hand-off of 'C'") && /read failed once/.test(x)), `[${b}] a settlement committed whose check cannot read: reported, and the next unit handed after retryDelay (${ok}; ${fails} failure; ${reqsOf("C").length} requests, 2 expected; open ${open(beS, "C")})`);
    }
    for (const [e, nth] of [["Q2", 1], ["Q3", 2]] as const) {
      // the request's own step is committed, and its check cannot read: the request has no answer that says it was not
      // taken, and its units are handed all the same; the check after the acknowledgement: the answer is written, and
      // the error goes to standard error
      const beS = backendOf(mod, b);
      let phase = 0, reads = 0;
      const st0 = beS.forRun();
      const st = new Proxy(st0, { get(t, k) {
        const v = Reflect.get(t, k, t) as unknown;
        if (typeof v !== "function") return v;
        return (...a: unknown[]) => {
          if (phase === 2 && k === "read" && ++reads === nth) { phase = 3; throw new Error("the store's read failed once"); }
          const r = (v as (...a: unknown[]) => unknown).apply(t, a);
          if (phase === 1 && k === "commit") phase = 2;
          return r;
        };
      } });
      fake.by.set(e, (_q, res) => { answer(res, 200, {}); });
      const s = await run(impl, beS, { store: st });
      phase = 1;
      const answered = await go(s, e).then((r) => String(r.status), () => "none");
      const ok = await until(() => reqsOf(e).length >= 1 && open(beS, e) === 0, 1500);
      const after = said.filter((x) => x.includes(`of '${e}', after its answer`) && /read failed once/.test(x)).length, lines = said.filter((x) => x.includes(`a request on 'cli' of '${e}'`) && /read failed once/.test(x)).length;
      f.ok(ok && phase === 3 && lines === 1 && (nth === 2 ? answered === "200" && after === 1 : answered !== "200" && after === 0), `[${b}] a request's step committed whose check ${nth === 1 ? "before" : "after"} the answer cannot read: its units are handed after retryDelay, and the error is written to standard error, once (${ok}; phase ${phase}; answered ${answered}; ${lines} lines, ${after} after an answer; ${reqsOf(e).length} requests)`);
    }
    {
      // a request whose first read throws: a 500 to the client, and a line to the operator; the host's own onOwed is called
      const beS = backendOf(mod, b), owed: string[] = [];
      let down = false;
      const s = await run(impl, beS, { store: flaky(beS.forRun(), (k) => { if (!down || k !== "read") return false; down = false; return true; }), onOwed: (x) => { owed.push(x); } });
      fake.by.set("Q1", (_q, res) => { answer(res, 200, {}); });
      down = true;
      const st = await go(s, "Q1").then((r) => String(r.status), () => "none");
      const lines = said.filter((x) => x.includes("a request on 'cli' of 'Q1'") && /read failed/.test(x)).length;
      f.ok(st === "500" && lines === 1 && owed.join() === "Q1", `[${b}] a request whose first read throws gets a 500, and the error is written to standard error; the host is told the instance is owed (${st}; ${lines} lines; ${owed.join()})`);
      // a request refused (a stale run's, 412) on an owed instance pays, and the error of the host's report goes to standard error
      const beW = backendOf(mod, b);
      let cut = 0, broken = false;
      const timed = await generatedFor(mod, load(OWES_SVC, OWES_COMP), "owes");
      let at = 1000;
      const w = await run(timed, beW, { store: flaky(beW.forRun(), (k) => k === "read" && cut > 0 && --cut === 0), peers: { cli: cli.url, log: fake.url, bank: fake.url }, retryDelay: 100_000, clock: () => at, onBreach: () => { if (broken) { broken = false; throw new Error("the host's onBreach is down"); } } });
      fake.by.set("Q4", (_q, res) => { answer(res, 200, {}); });
      w.runtime.receive("Q4", "cli", "Go", [], { id: "q1", from: "SW", generation: 5 });
      await until(() => open(beW, "Q4") === 0);
      at = 1300; // (T is late: the next step commits a breach)
      cut = 2;
      try { w.runtime.receive("Q4", "cli", "Beat", [], { id: "q2" }); } catch { /* the check after the commit */ }
      broken = true;
      const owing = w.runtime.owing("Q4"), r4 = await post(w.url, "/v0/Q4/cli/Beat", {}, { "message-id": "q3", "viz-store": "SW", "viz-generation": "4" });
      f.ok(owing && r4.status === 412 && !broken && !w.runtime.owing("Q4") && said.filter((x) => x.includes("of 'Q4', another error with it") && /onBreach is down/.test(x)).length === 1, `[${b}] a request refused as fenced on an owed instance whose host's report throws: 412, and that error on standard error (owed ${owing}; ${r4.status}; ${JSON.stringify(said.filter((x) => x.includes("'Q4'")))})`);
      await w.close();
      // the same, a schedule that throws undefined: an error thrown, though its value reads as none
      const beU = backendOf(mod, b);
      let mute = false;
      const v = await run(timed, beU, { peers: { cli: cli.url, log: fake.url, bank: fake.url }, retryDelay: 100_000, clock: () => 1000, schedule: () => { if (mute) throw undefined; } });
      fake.by.set("Q5", (_q, res) => { answer(res, 200, {}); });
      v.runtime.receive("Q5", "cli", "Go", [], { id: "q1", from: "SW", generation: 5 });
      await until(() => open(beU, "Q5") === 0);
      v.runtime.owe("Q5");
      mute = true;
      const r5 = await post(v.url, "/v0/Q5/cli/Beat", {}, { "message-id": "q2", "viz-store": "SW", "viz-generation": "4" });
      const none = said.filter((x) => x.includes("of 'Q5', another error with it") && /undefined/.test(x)).length;
      f.ok(r5.status === 412 && none === 1, `[${b}] the same with a schedule that throws undefined: 412, and that error on standard error (${r5.status}; ${none} lines; ${JSON.stringify(said.filter((x) => x.includes("'Q5'")))})`);
      await v.close();
    }
    {
      // a `copies` of the host that throws at a wake (three times): the unit is not handed there, and the wake is armed again
      // after each retryDelay, not at once, until the unit is handed
      const beS = backendOf(mod, b), at: number[] = [];
      const s = await run(impl, beS, { copies: () => { at.push(performance.now()); if (at.length <= 3) throw new Error("the host's copies is down"); return true; } });
      fake.by.set("C1", (q, res) => { if (q.n === 1) res.destroy(); else answer(res, 200, {}); });
      await go(s, "C1");
      const ok = await until(() => reqsOf("C1").length === 2 && open(beS, "C1") === 0, 1500), gaps = at.slice(1).map((t, k) => t - at[k]!);
      const lines = said.filter((x) => x.includes("a wake of 'C1'") && /copies is down/.test(x)).length;
      f.ok(ok && at.length === 4 && gaps.every((g) => g >= 35) && lines === 3 && !s.runtime.owing("C1"), `[${b}] a unit whose wake a copies of the host cuts is handed at a later one, each after retryDelay (40 ms): ${reqsOf("C1").length} requests, 2 expected; ${at.length} calls, gaps ${gaps.map(Math.round).join()} ms; ${lines} lines of 3`);
      await s.close();
    }
    {
      // every error of an entry reaches standard error, whichever threw first: at a request, a hand-off's settlement, the
      // restart; a store breach whose report threw, and one that cuts a request past its take point
      const timed = await generatedFor(mod, load(OWES_SVC, OWES_COMP), "owes");
      const told = (e: string, ...what: RegExp[]) => what.every((w) => said.some((x) => x.includes(e) && w.test(x)));
      const linesOf = (e: string) => JSON.stringify(said.filter((x) => x.includes(e)));
      const o = { peers: { cli: cli.url, log: fake.url, bank: fake.url }, retryDelay: 100_000 };
      const boom = (what: string) => { throw new Error(`${what} is down`); };
      for (const e of ["E1", "E2"]) fake.by.set(e, (_q, res) => { answer(res, 200, {}); });
      for (const e of ["E3", "E4", "E7"]) fake.by.set(e, () => {}); // (no answer: no settlement meets the breach first, or pays)
      let cut = "", at = 0;
      const st = (be: Be) => flaky(be.forRun(), (k) => { if (k !== cut || at-- > 1) return false; cut = ""; return true; });
      const s1 = await run(timed, backendOf(mod, b), { ...o, store: st(backendOf(mod, b)), schedule: () => { cut = "read"; at = 1; boom("schedule"); }, unschedule: () => {} });
      await post(s1.url, "/v0/E1/cli/Go", {}, { "message-id": "e1" });
      f.ok(told("a request on 'cli' of 'E1'", /schedule is down/) && told("a request on 'cli' of 'E1'", /read failed/), `[${b}] a request whose schedule throws and whose publisher then cannot read: both on standard error (${linesOf("'E1'")})`);
      const s2 = await run(timed, backendOf(mod, b), { ...o, store: st(backendOf(mod, b)), schedule: () => {}, unschedule: () => {}, onUnknown: () => boom("onUnknown") });
      cut = "commit";
      at = 2;
      await post(s2.url, "/v0/E2/cli/Go", {}, { "message-id": "e2" });
      await until(() => told("a hand-off of 'E2'", /commit failed/));
      f.ok(told("a hand-off of 'E2'", /commit failed/) && told("a hand-off of 'E2'", /onUnknown is down/), `[${b}] a settlement that cannot commit, and an onUnknown that throws: both on standard error (${linesOf("'E2'")})`);
      for (const past of [false, true]) {
        const e = past ? "E4" : "E3", beB = backendOf(mod, b), st0 = beB.forRun() as unknown as Record<string, (...a: unknown[]) => unknown>, read = st0.read!.bind(st0), commit = st0.commit!.bind(st0);
        let old: unknown, back = false, arm = false;
        st0.read = (x) => (back ? { ...(old as object), F: (read(x) as { F: number }).F } : read(x));
        st0.commit = (...a) => { const v = commit(...a); if (arm) back = true; return v; };
        const s = await run(timed, beB, { ...o, store: st0 as unknown as StoreT.Store, schedule: () => {}, unschedule: () => {}, onStoreBreach: () => { if (!past) boom("onStoreBreach"); } });
        old = read(e);
        s.runtime.receive(e, "cli", "Go", [], { id: "b1" });
        if (past) arm = true; else back = true;
        const got = await post(s.url, `/v0/${e}/cli/Go`, {}, { "message-id": "b2" }).then((r) => String(r.status), () => "cut");
        f.ok(got === (past ? "cut" : "500") && told(`a request on 'cli' of '${e}'`, /store breach on/) && (past || told(`a request on 'cli' of '${e}'`, /onStoreBreach is down/)), `[${b}] a request that finds a store breach${past ? " past its take point" : ", its report throwing"}: ${got}, and standard error says it (${linesOf(`'${e}'`)})`);
        await s.close();
      }
      const be = backendOf(mod, b), r1 = await run(timed, be, { ...o, peers: { cli: cli.url, log: "http://127.0.0.1:1", bank: fake.url } });
      for (const e of ["E5", "E6"]) r1.runtime.receive(e, "cli", "Go", [], { id: "g1" });
      await r1.close();
      const st5 = be.forRun() as unknown as Record<string, (...a: unknown[]) => unknown>, real = st5.read!.bind(st5), reads = new Map<unknown, number>();
      st5.read = (x) => { reads.set(x, (reads.get(x) ?? 0) + 1); if (reads.get(x) === 2) throw new Error(`the read of ${String(x)} failed`); return real(x); };
      const s5 = await run(timed, be, { ...o, store: st5 as unknown as StoreT.Store });
      f.ok(told("the restart, on an instance recovered later", /read of E5 failed/) && told("the restart, on an instance recovered later", /read of E6 failed/), `[${b}] a restart that cannot read two instances says both on standard error (${linesOf("the restart")})`);
      said.splice(0, said.length, ...said.filter((x) => !/the restart, on an instance/.test(x)));
      // the host's onOwed throwing leaves the adapter's own wake armed
      const armed: string[] = [];
      const s7 = await run(timed, backendOf(mod, b), { ...o, store: st(backendOf(mod, b)), retryDelay: 20, schedule: (q) => { armed.push(q.entity); }, unschedule: () => {}, onOwed: () => boom("onOwed") });
      s7.runtime.receive("E7", "cli", "Go", [], { id: "g1" });
      armed.length = 0;
      cut = "read";
      at = 1;
      try { s7.runtime.tick("E7"); } catch { /* the store's */ }
      const ok7 = await until(() => armed.includes("E7") && !s7.runtime.owing("E7"), 1000);
      f.ok(ok7, `[${b}] an onOwed of the host that throws leaves the instance's wake armed (armed ${armed.join() || "nothing"}; owing ${s7.runtime.owing("E7")})`);
      for (const s of [s1, s2, s5, s7]) await s.close();
      // three errors at one entry are three lines, or three calls of onError; two at a wake are two lines
      for (const e of ["E8", "E9", "E10"]) fake.by.set(e, () => {});
      {
        let now = 1000, on = false;
        const s8 = await run(timed, backendOf(mod, b), { ...o, store: st(backendOf(mod, b)), retryDelay: 20, clock: () => now, unschedule: () => {}, schedule: () => { if (on) { if (now === 1000) { cut = "read"; at = 1; } boom("schedule"); } },
          onBreach: () => { if (on) { cut = "read"; at = 1; boom("onBreach"); } } });
        for (const e of ["E8", "E9"]) s8.runtime.receive(e, "cli", "Beat", [], { id: "b0" });
        on = true;
        s8.runtime.owe("E9");
        await until(() => told("a wake of 'E9'", /schedule is down/), 1000);
        f.ok(told("a wake of 'E9'", /read failed/) && told("a wake of 'E9', another error with it", /schedule is down/), `[${b}] a wake whose schedule throws and whose publisher then cannot read: both on standard error (${linesOf("'E9'")})`);
        now = 1300;
        const got = await post(s8.url, "/v0/E8/cli/Go", {}, { "message-id": "g8" });
        on = false;
        const l8 = said.filter((x) => x.includes("a request on 'cli' of 'E8'"));
        f.ok(got.status === 200 && l8.length === 3 && [/schedule is down/, /onBreach is down/, /read failed/].every((w) => l8.filter((x) => w.test(x)).length === 1), `[${b}] a request that meets three errors: a line of standard error for each (${got.status}; ${linesOf("'E8'")})`);
        await s8.close();
      }
      {
        const be = backendOf(mod, b), st0 = be.forRun() as unknown as Record<string, (...a: unknown[]) => unknown>, read = st0.read!.bind(st0), errors: string[] = [];
        let back = false, now = 1000, old: object = {};
        st0.read = (x) => (back ? { ...old, F: (read(x) as { F: number }).F } : read(x));
        const s10 = await run(timed, be, { ...o, store: st0 as unknown as StoreT.Store, clock: () => now, onError: (x) => { errors.push(x.message); }, onStoreBreach: () => boom("onStoreBreach") });
        old = read("E10") as object;
        s10.runtime.receive("E10", "cli", "Go", [], { id: "g1" });
        back = true;
        now = 1100;
        await until(() => errors.length >= 2, 1000);
        f.ok(errors.length === 2 && /store breach on 'E10'/.test(errors[0]!) && /onStoreBreach is down/.test(errors[1]!), `[${b}] a timer that finds a store breach whose report throws gives onError both (${JSON.stringify(errors)})`);
        await s10.close();
      }
      // what the answer, or a hook, has told is not written again: a request's own error (a 400, a 500), a store breach that
      // reached onStoreBreach; nor is the run's stop an error of a wake
      for (const e of ["E11", "E12", "E13"]) fake.by.set(e, () => {});
      {
        const be = backendOf(mod, b), st0 = be.forRun() as unknown as Record<string, (...a: unknown[]) => unknown>, read = st0.read!.bind(st0), breaches: string[] = [];
        let back = false, old: object = {};
        st0.read = (x) => (back && x === "E12" ? { ...old, F: (read(x) as { F: number }).F } : read(x));
        const s11 = await run(timed, be, { ...o, store: st0 as unknown as StoreT.Store, retryDelay: 20, schedule: () => {}, unschedule: () => {}, onViolation: () => boom("onViolation"), onStoreBreach: (x) => { breaches.push(x); } });
        old = read("E12") as object;
        for (const e of ["E11", "E12", "E13"]) s11.runtime.receive(e, "cli", "Go", [], { id: "g1" });
        back = true;
        const codes: number[] = [];
        for (const [e, msg] of [["E11", "Nope"], ["E11", "Bad"], ["E12", "Beat"]] as const) codes.push((await post(s11.url, `/v0/${e}/cli/${msg}`, {}, { "message-id": `m-${msg}` })).status);
        f.ok(codes.join() === "400,500,500" && breaches.join() === "E12" && ["E11", "E12"].every((e) => !said.some((x) => x.includes(`'${e}'`))), `[${b}] a request's own error, which its answer says, and a store breach its hook has got: not on standard error (${codes.join()}; ${breaches.join()}; ${linesOf("'E11'")}, ${linesOf("'E12'")})`);
        be.now().fence(99);
        s11.runtime.owe("E13");
        const ok = await until(() => s11.runtime.isStopped, 1000);
        f.ok(ok && !told("'E13'", /./), `[${b}] a wake that stops the run (a later one has fenced it) writes no error (${ok}; ${linesOf("'E13'")})`);
        await s11.close({ stop: false });
      }
    }
    {
      // a wake that fails twice in a row is armed again twice; one instance has one such wake at a time, however many of
      // its queues wait, and a quarantined instance none
      const beS = backendOf(mod, b);
      let failing = 0, failed = 0;
      const s = await run(impl, beS, { store: flaky(beS.forRun(), (k) => { if (k !== "read" || failing <= 0) return false; failing--; failed++; return true; }), onUnknown: () => { if (!failed) failing = 2; } });
      fake.by.set("T", (q, res) => { if (q.n === 1) res.destroy(); else answer(res, 200, {}, {}); });
      await go(s, "T");
      const ok = await until(() => reqsOf("T").length >= 2 && open(beS, "T") === 0, 1500);
      f.ok(ok && failed === 2, `[${b}] a wake that fails twice in a row is armed again each time (${ok}; ${failed} failures; ${reqsOf("T").length} requests)`);
      const beU = backendOf(mod, b);
      let bad = false, u = 0;
      const U = await run(impl, beU, { peers: { cli: "http://127.0.0.1:1", log: fake.url }, store: flaky(beU.forRun(), (k) => bad && k === "read"), onUnknown: () => { if (++u === 2) bad = true; }, retryDelay: 50 });
      fake.by.set("U", (_q, res) => { res.destroy(); });
      await go(U, "U");
      await wait(700);
      const wakes = said.filter((x) => x.includes("a wake of 'U'")).length;
      f.ok(u >= 2 && wakes >= 3 && wakes <= 18, `[${b}] an instance with two queues whose store cannot be read: one wake each retryDelay (50 ms) of 700, not one per queue and failure (${wakes} failed wakes, at most 18)`);
      const beV = backendOf(mod, b);
      let cut = false, down = false;
      const V = await run(impl, beV, { store: flaky(beV.forRun(), (k) => down && k === "read"), onUnknown: () => { cut = true; down = true; } });
      fake.by.set("V", (_q, res) => { res.destroy(); });
      await go(V, "V");
      await until(() => cut && said.some((x) => x.includes("a wake of 'V'")));
      (V.runtime as unknown as { quarantined(x: string): boolean }).quarantined = () => true;
      const v0 = said.filter((x) => x.includes("a wake of 'V'")).length;
      await wait(250);
      const v1 = said.filter((x) => x.includes("a wake of 'V'")).length;
      f.ok(v0 >= 1 && v1 <= v0 + 1, `[${b}] the failed wake of a quarantined instance is not armed again (${v0} failed wakes, then ${v1})`);
    }

    // ---- rule O (3.9) over HTTP: what an error of the store or of the clock, met once at a timer's step, kept from the
    // host is given at a wake after retryDelay: the timer the firing was for, and the one its step started, both fire,
    // and the messages of both steps are delivered. No request and no other step comes after the first
    {
      const timed = await generatedFor(mod, load(OWES_SVC, OWES_COMP), "owes");
      for (const how of ["read", "commit", "check", "clock at the firing", "clock at the next timer's arming"] as const) {
        const be = backendOf(mod, b), e = `R${how.replaceAll(" ", "-").replaceAll("'", "")}`;
        // (`phase`: 1 once the first step is done; 2 once its timer's step has begun, 3 once it has committed)
        let phase = 0, fails = 0, reads = 0;
        const cut = (k: string) => { fails++; phase = 9; throw new Error(`the ${k} failed once`); };
        const st0 = be.forRun();
        const st = new Proxy(st0, { get(t, k) {
          const v = Reflect.get(t, k, t) as unknown;
          if (typeof v !== "function") return v;
          return (...a: unknown[]) => {
            if (phase === 1 && k === "read") phase = 2;
            if ((phase === 2 && how === k) || (phase === 3 && how === "check" && k === "read")) cut(String(k));
            const r = (v as (...a: unknown[]) => unknown).apply(t, a);
            if (phase === 2 && k === "commit") phase = 3;
            return r;
          };
        } });
        const armed: string[] = [];
        fake.by.set(e, (_q, res) => { answer(res, 200, {}); });
        const t0 = performance.now();
        const s = await run(timed, be, { store: st, peers: { cli: cli.url, log: fake.url, bank: fake.url }, onError: (x) => { armed.push(x.message); }, clock: () => {
          if (phase === 1 && how === "clock at the firing" && performance.now() - t0 > 90) cut("clock");
          if (phase === 3 && how === "clock at the next timer's arming" && ++reads >= 1) cut("clock");
          return 1000 + Math.floor(performance.now() - t0);
        } });
        s.runtime.receive(e, "cli", "Go", [], { id: "g1" });
        await until(() => open(be, e) === 0);
        phase = 1;
        const due = () => (s.runtime.payload(e)?.inst?.due ?? []).length;
        const ok = await until(() => fails === 1 && reqsOf(e).length >= 2 && due() === 0 && open(be, e) === 0, 1500);
        f.ok(ok && armed.filter((m) => /failed once/.test(m)).length === 1 && reqsOf(e).length === 2, `[${b}] a timer's step that meets one error (${how}): its timer, and the one it starts, fire all the same, each message handed once, and the error is reported (${fails} error; ${reqsOf(e).length} hand-offs, 2 expected; ${due()} timers left due, 0 expected; ${JSON.stringify(armed)})`);
        await s.close();
      }
      // a clock of the host that goes back once, below the instance's last instant, when a late timer fires: the timer is
      // armed again, and fires once the clock has passed that instant
      {
        const be = backendOf(mod, b), errors: string[] = [], t0 = performance.now();
        let off = 0;
        fake.by.set("Rc", (_q, res) => { answer(res, 200, {}); });
        const s = await run(timed, be, { peers: { cli: cli.url, log: fake.url, bank: fake.url }, onError: (x) => { errors.push(x.message); }, clock: () => 1000 + Math.floor(performance.now() - t0) + off });
        s.runtime.receive("Rc", "cli", "Go", [], { id: "g1" });
        off = 200;
        s.runtime.receive("Rc", "cli", "Ask", [], { id: "a1" }); // (T is late)
        off = 50;
        const ok = await until(() => !(s.runtime.payload("Rc")?.inst?.due ?? []).length && open(be, "Rc") === 0, 2000);
        f.ok(ok && errors.some((m) => /clock went back/.test(m)), `[${b}] a timer refused for a clock that went back fires once the clock has passed (${JSON.stringify(s.runtime.payload("Rc")?.inst?.due)} left; ${JSON.stringify([...new Set(errors)].slice(0, 3))})`);
        await s.close();
      }
      // a restart whose checks passed and whose store then cannot read one instance serves, and recovers it at a wake;
      // one that cannot read an instance at its checks does not start
      for (const nth of [1, 3]) {
        const be = backendOf(mod, b), es = [`Y${nth}a`, `Y${nth}b`];
        for (const e of es) fake.by.set(e, (_q, res) => { answer(res, 200, {}); });
        const s1 = await run(timed, be, { peers: { cli: cli.url, log: "http://127.0.0.1:1", bank: fake.url }, retryDelay: 100_000, clock: () => 1000 });
        for (const e of es) s1.runtime.receive(e, "cli", "Go", [], { id: "g1" });
        await s1.close();
        let reads = 0, wrong: unknown;
        const t0 = performance.now();
        let s: HttpT.DurableHttp | undefined;
        try {
          s = await run(timed, be, { store: flaky(be.forRun(), (k) => k === "read" && ++reads === nth), peers: { cli: cli.url, log: fake.url, bank: fake.url }, clock: () => 1000 + Math.floor(performance.now() - t0) });
        } catch (x) { wrong = x; }
        const done = () => es.every((e) => reqsOf(e).length >= 2 && open(be, e) === 0 && !(s!.runtime.payload(e)?.inst?.due ?? []).length);
        const ok = s ? await until(done, 1500) : false;
        if (nth === 1) f.ok(!s && /read failed/.test(String(wrong)), `[${b}] a restart whose check cannot read an instance does not start (${String(wrong)})`);
        else f.ok(ok && said.filter((x) => /the restart, on an instance recovered later: .*read failed/.test(x)).length === 1, `[${b}] a restart whose store cannot read one instance after the checks says so on standard error, serves, and recovers every instance: units handed, timers fired (${String(wrong)}; ${es.map((e) => reqsOf(e).length).join()} hand-offs)`);
        await s?.close();
        said.splice(0, said.length, ...said.filter((x) => !/the restart, on an instance/.test(x)));
      }
      // what the restart meets after its checks: a clock that throws once, or a store that goes back on one instance: it
      // serves, and the others are recovered; an error of the host, alone or with one of the store: it does not start
      for (const how of ["clock", "store gone back", "host", "host and store"] as const) {
        const be = backendOf(mod, b), k = how.replaceAll(" ", "-"), es = [`Ra-${k}`, `Rb-${k}`];
        for (const e of es) fake.by.set(e, (_q, res) => { answer(res, 200, {}); });
        const s1 = await run(timed, be, { peers: { cli: cli.url, log: "http://127.0.0.1:1", bank: fake.url }, retryDelay: 100_000, clock: () => 1000 });
        s1.runtime.receive(es[0]!, "cli", "Go", [], { id: "g0" });
        const old = be.now().read(es[0]!);
        for (const e of es) s1.runtime.receive(e, "cli", "Go", [], { id: "g1" });
        await s1.close();
        const st0 = be.forRun();
        let reads = 0, wrong: unknown, thrown = 0;
        const st = new Proxy(st0, { get(t, q) {
          const v = Reflect.get(t, q, t) as unknown;
          if (typeof v !== "function") return v;
          return (...a: unknown[]) => {
            const r = (v as (...a: unknown[]) => unknown).apply(t, a);
            if (q !== "read" || a[0] !== es[0] || ++reads !== 2) return r;
            if (how === "host and store") throw new Error("the store's read failed once");
            return how === "store gone back" ? { ...old, F: (r as { F: number }).F } : r;
          };
        } });
        const t0 = performance.now();
        let s: HttpT.DurableHttp | undefined;
        try {
          s = await run(timed, be, { store: st, peers: { cli: cli.url, log: fake.url, bank: fake.url }, clock: () => { if (how === "clock" && !thrown++) throw new Error("the clock failed once"); return 1000 + Math.floor(performance.now() - t0); },
            ...(how.startsWith("host") ? { schedule: () => { throw new Error("the host's schedule is down"); } } : {}) });
        } catch (x) { wrong = x; }
        if (how.startsWith("host")) { f.ok(!s && /schedule is down/.test(String(wrong)), `[${b}] a restart that meets an error of the ${how}: it does not start, and throws the host's (${String(wrong)})`); await s?.close(); continue; }
        const left = how === "clock" ? es : es.slice(1);
        const done = () => left.every((e) => reqsOf(e).length >= 2 && open(be, e) === 0 && !(s!.runtime.payload(e)?.inst?.due ?? []).length);
        const ok = s ? await until(done, 1500) : false;
        f.ok(ok && s!.runtime.quarantined(es[0]!) === (how !== "clock") && (how === "clock" || reqsOf(es[0]!).length === 0), `[${b}] a restart that meets a ${how} on one instance after the checks serves, and recovers ${how === "clock" ? "every instance" : "the other"} (${String(wrong)}; ${es.map((e) => reqsOf(e).length).join()} hand-offs)`);
        await s?.close();
      }
      // a late timer's step refused by an error of its own, and the report of its breach throwing: both are reported
      {
        const be = backendOf(mod, b), errors: string[] = [];
        const g = await generatedFor(mod, load(OWES_SVC, OWES_COMP.replace("on T { start U after 100ms send log!Put }", "on T { send cli!Out }")), "owes-refused-timer");
        let skip = 0;
        const t0 = performance.now();
        fake.by.set("Rt", () => {});
        const s = await run(g, be, { peers: { cli: cli.url, log: fake.url, bank: fake.url }, retryDelay: 100_000, clock: () => 1000 + skip + Math.floor(performance.now() - t0),
          onError: (x) => { errors.push(x.message); }, onViolation: () => { throw new Error("the host's onViolation is down"); }, onBreach: () => { throw new Error("the host's onBreach is down"); } });
        s.runtime.receive("Rt", "cli", "Go", [], { id: "g1" });
        skip = 300; // (T is late: its step commits a breach)
        const ok = await until(() => errors.some((m) => /onBreach is down/.test(m)), 1000);
        f.ok(ok && /onViolation is down/.test(errors[0]!) && errors.length === 2, `[${b}] a timer's step refused by an error of its own whose host's report throws: both errors are reported (${JSON.stringify(errors)})`);
        await s.close();
      }
    }

    // ---- R3: the notice of a 412 says what the answer did: one of a stale run of the receiver stops nothing
    {
      const beS = backendOf(mod, b);
      fake.by.set("H", (q, res) => {
        if (q.n === 2) answer(res, 412, { error: "generation 1 is fenced: 7 is recorded" }, { "viz-store": "SV", "viz-generation": "1" });
        else answer(res, 200, {}, { "viz-store": "SV", "viz-generation": "5" });
      });
      const s = await run(impl, beS);
      await go(s, "H");
      await go(s, "H");
      const ok = await until(() => open(beS, "H") === 0 && reqsOf("H").length >= 3);
      const told = notes.filter((m) => m.includes("'H'") && /412/.test(m));
      f.ok(ok && !s.runtime.isStopped && told.length === 1 && !/this run stops/.test(told[0]!) && /this run goes on/.test(told[0]!) && /7 is recorded/.test(told[0]!),
        `[${b}] a 412 of a stale run of the receiver: the run goes on, and the notice says so, with the receiver's words (${ok}; stopped ${s.runtime.isStopped}; ${JSON.stringify(told)})`);
    }
    // ---- 11.5: the longer waits of a unit go on through what settles nothing: a 2xx of a stale run of the receiver, a
    // connection cut, a deferral; and the operator is told once
    for (const [e, other] of [["J2xx", (res: http.ServerResponse) => { answer(res, 200, {}, { "viz-store": "SV", "viz-generation": "1" }); }], ["Jcut", (res: http.ServerResponse) => { res.destroy(); }],
      ["J503", (res: http.ServerResponse) => { answer(res, 503, { outcome: "deferred", retry_in: 20 }, { "viz-store": "SV", "viz-generation": "5" }); }]] as const) {
      const beS = backendOf(mod, b);
      fake.by.set(e, (q, res) => {
        if (q.n <= 1) answer(res, 200, {}, { "viz-store": "SV", "viz-generation": "5" }); // (the first unit: generation 5 learned)
        else if (q.n === 2) res.destroy(); // (from here an attempt may have reached it: never settled lost)
        else if (q.n % 2) answer(res, 422, { code: "runtime.unit_over_capacity" }, { "viz-store": "SV", "viz-generation": "5" });
        else other(res);
      });
      const s = await run(impl, beS, { attempts: 1, retryDelay: 40 });
      s.runtime.receive(e, "cli", "Go", [1], { id: "j1" });
      s.runtime.receive(e, "cli", "Go", [1], { id: "j2" });
      await until(() => reqsOf(e).length >= 9 || open(beS, e) === 0, 1700);
      // (the waits after each 422: requests 3, 5, 7, 9)
      const gaps = gapsOf(e), after = gaps.filter((_g, k) => k >= 2 && k % 2 === 0);
      f.ok(after.length >= 3 && after.every((g, k) => g >= 40 * 2 ** k - 10) && notedOf(e, /422/) === 1 && open(beS, e) >= 1,
        `[${b}] a unit refused and answered in turn (${e}): the waits after a refusal go on doubling, and it is told once (gaps ${JSON.stringify(gaps)} ms; ${notedOf(e, /422/)} notices; open ${open(beS, e)})`);
      await s.close({ stop: false });
    }
    // ---- 11.5: the waits stop growing at 1,024 times the first, which the notice says, and with `retryDelay` 0 they grow
    // from 1 ms (the other checks go on meanwhile)
    if (b === "memory") {
      const beS = backendOf(mod, b), beP = backendOf(mod, b);
      fake.by.set("M", (q, res) => { if (q.n === 1) res.destroy(); else answer(res, 422, { code: "runtime.unit_over_capacity" }); });
      const s1 = await run(impl, beS, { retryDelay: 100_000 });
      await go(s1, "M");
      await until(() => reqsOf("M").length === 1);
      await s1.close();
      await run(impl, beS, { attempts: 1, retryDelay: 0 });
      // a unit an earlier run handed, on a port with no peer URL in this run: never written, not settled lost, told once
      fake.by.set("K", (_q, res) => { res.destroy(); });
      const p1 = await run(impl, beP, { retryDelay: 100_000 });
      await go(p1, "K");
      await until(() => reqsOf("K").length === 1);
      await p1.close();
      let unknown = 0;
      const at: number[] = [];
      await run(impl, beP, { peers: { cli: cli.url }, retryDelay: 20, onUnknown: (x, h) => { if (x === "K" && h.queue.port === "log") { unknown++; at.push(performance.now()); } } });
      await until(() => unknown >= 5, 1500);
      const between = at.slice(1).map((t, k) => Math.round(t - at[k]!));
      f.ok(unknown === 5 && between.every((g, k) => g >= 20 * 2 ** k - 5) && open(beP, "K") === 2 && reqsOf("K").length === 1 && notedOf("K", /no peer URL/) === 1,
        `[${b}] an earlier run's unit on a port with no peer URL: not settled lost, its rounds at longer waits, told once (${unknown} rounds, after ${between.join()} ms; open ${open(beP, "K")}; ${notedOf("K", /no peer URL/)} notices)`);
      await until(() => reqsOf("M").length >= 14, 6500);
      const gaps = gapsOf("M", 1);
      f.ok(notedOf("M", /up to 1024 ms/) === 1 && gaps.length >= 12 && gaps.slice(4).every((g, k) => g >= 2 ** Math.min(k + 4, 10) - 4) && gaps[11]! < 1500,
        `[${b}] with retryDelay 0 the waits of a unit refused for ever are 1, 2, 4 ... 1024 ms, and no longer (gaps ${JSON.stringify(gaps)} ms; ${JSON.stringify(notes.filter((m) => m.includes("'M'")))})`);
    }

    // ---- 11.2, at the edges: a 403 is answered before it is reported, so a host that delivers from its notice does not
    // turn it into no answer
    {
      const be = backendOf(mod, b);
      let R: HttpT.DurableHttp | undefined, took = 0;
      const kB = crypto.generateKeyPairSync("ed25519");
      R = await run(sink, be, { peers: {}, peerAuth: { key: kB.privateKey, peers: {} }, onNotice: (n) => { if (/refused \(403/.test(n)) { R!.runtime.receive("audit", "log", "Put", [1], { id: `a${++took}` }); } } });
      const st = await rawSend(R.url, "/v0/x/log/Put", { "content-type": "application/json", "message-id": "m1", ...viz, "viz-signature": "x" }, "{\"n\":1}").then((r) => r.status, (e: unknown) => String(e));
      f.ok(st === 403 && took === 1, `[${b}] a 403 whose notice delivers to an instance is answered 403 (${st}; ${took} delivered)`);
    }
    // an instance named "." or "..": no URL carries it: nothing is written, to its own path or to another
    for (const [e, peerAuth] of [[".", "none"], ["..", "none"], [".", { key: crypto.generateKeyPairSync("ed25519").privateKey, peers: {} }], ["..", { key: crypto.generateKeyPairSync("ed25519").privateKey, peers: {} }]] as [string, HttpT.PeerAuth][]) {
      const beS = backendOf(mod, b), n0 = fake.reqs.length, told0 = notedOf(e, /"\." or "\.\."/);
      const s = await run(impl, beS, { peerAuth });
      s.runtime.receive(e, "cli", "Go", [1], { id: "d1" });
      const ok = await until(() => open(beS, e) === 0);
      f.ok(ok && fake.reqs.length === n0 && notedOf(e, /"\." or "\.\."/) > told0, `[${b}] a hand-off of an instance named "${e}" (${peerAuth === "none" ? "without keys" : "with keys"}) is never written, and is lost after its tries, the notice naming the cause (${ok}; ${fake.reqs.slice(n0).map((q) => q.path).join()}; ${JSON.stringify(notes.slice(-1))})`);
    }
    // a 412 stops the run (R3): the sender's operator is told the fence it needs a generation above, which a store took
    // under "none" from a request anyone wrote, and keeps when it goes on with keys
    {
      const kA = crypto.generateKeyPairSync("ed25519"), kB = crypto.generateKeyPairSync("ed25519");
      const beA = backendOf(mod, b), beB = backendOf(mod, b);
      const B0 = await run(sink, beB, { peers: {} });
      const A0 = await run(impl, beA);
      const sidA = A0.runtime.storeId, sidB = B0.runtime.storeId;
      await A0.close();
      await rawSend(B0.url, "/v0/F/log/Put", { "content-type": "application/json", "message-id": "forged", "viz-store": sidA, "viz-generation": "9999" }, "{\"n\":1}");
      await B0.close();
      const B = await run(sink, beB, { peers: {}, peerAuth: { key: kB.privateKey, peers: { [sidA]: kA.publicKey } } });
      fake.by.set("F", (q, res) => { void forwardTo(B.url, q, res); });
      const told: string[] = [];
      const optsF = { peerAuth: { key: kA.privateKey, peers: { [sidB]: kB.publicKey }, ports: { log: sidB } }, onNotice: (n: string) => { told.push(n); } };
      const A = await run(impl, beA, optsF);
      await go(A, "F");
      const stopped = await until(() => A.runtime.isStopped);
      f.ok(stopped && open(beA, "F") === 2 && told.some((n) => /412/.test(n) && /9999/.test(n)), `[${b}] a fence taken under "none" is kept with keys: 412, the run stops, its unit in flight, and the operator is told the fence (${stopped}; open ${open(beA, "F")}; ${JSON.stringify(told.slice(1))})`);
      gens.set(beA, 9999);
      const A2 = await run(impl, beA, optsF);
      const ok = await until(() => open(beA, "F") === 0);
      f.ok(ok, `[${b}] a run at a generation above that fence hands the unit, and it is taken (${ok}; stopped ${A2.runtime.isStopped})`);
    }
    // Lemma AP (c): a port bound by what it learned takes the verified answer of any store of `peers`, and learns it
    {
      const kA = crypto.generateKeyPairSync("ed25519"), kB = crypto.generateKeyPairSync("ed25519"), kC = crypto.generateKeyPairSync("ed25519");
      const beA = backendOf(mod, b);
      const A = await run(impl, beA, { peerAuth: { key: kA.privateKey, peers: { SB: kB.publicKey, SC: kC.publicKey } } });
      fake.by.set("Z", (q, res) => { const c = q.n > 1; answerAs(res, q, c ? kC.privateKey : kB.privateKey, 200, { "viz-store": c ? "SC" : "SB", "viz-generation": "1" }, {}); });
      await go(A, "Z");
      const ok1 = await until(() => open(beA, "Z") === 0);
      const p1 = A.runtime.payload("Z")?.peers.log;
      await wait(20);
      await go(A, "Z");
      const ok2 = await until(() => reqsOf("Z").length >= 2 && open(beA, "Z") === 0);
      const p2 = A.runtime.payload("Z")?.peers.log;
      f.ok(ok1 && ok2 && p1 === "SB" && p2 === "SC" && reqsOf("Z").length === 2, `[${b}] a learned port takes another trusted store's verified 200 and learns it (${p1}, then ${p2}; ${reqsOf("Z").length} requests)`);
    }
    // a date the adapter reads (the host's clock moved): a leap second (23:59:60) is the second after 23:59:59, one of the
    // past asks for no wait and one to come is waited for, to its instant; the two digits of an RFC 850 year over 50
    // years ahead are of the past, so that the unit is handed again at once. A date not read is a wait of retryDelay
    {
      const y = new Date().getUTCFullYear();
      const eve = Date.UTC(y, 11, 31, 23, 59, 59), june = Date.UTC(y, 5, 1), u = new Date(Date.UTC(y + 50, 5, 3)).toUTCString().split(" ");
      for (const [e, now, date, from, to] of [
        ["Sl", eve, `${new Date(eve).toUTCString().slice(0, 17)}23:59:60 GMT`, 950, 1800],
        ["Sy", june, `Sunday, ${u[1]}-${u[2]}-${u[3]!.slice(2)} 08:49:37 GMT`, 0, 700],
      ] as const) {
        const beS = backendOf(mod, b), s = await run(impl, beS, { retryDelay: 2500 });
        fake.by.set(e, (q, res) => { if (q.n === 1) answer(res, 503, { outcome: "deferred" }, { ...viz, "retry-after": date }); else answer(res, 200, {}); });
        const t0 = performance.now();
        Date.now = () => now + Math.floor(performance.now() - t0);
        try { await go(s, e); await until(() => reqsOf(e).length >= 2, 2000); } finally { Date.now = realNow; }
        f.ok(reqsOf(e).length === 2 && gapsOf(e)[0]! >= from - 60 && gapsOf(e)[0]! < to, `[${b}] a Retry-After of ${date} read at ${new Date(now).toISOString()}: handed again after ${from} to ${to} ms, not after retryDelay (2500 ms) (${JSON.stringify(gapsOf(e))} ms)`);
        await s.close();
      }
    }
    // (and a leap second of the past)
    {
      const beS = backendOf(mod, b);
      const s = await run(impl, beS, { retryDelay: 1500 });
      fake.by.set("S", (q, res) => { answer(res, 503, { outcome: "deferred" }, { ...viz, "retry-after": q.n === 1 ? "Sat, 31 Dec 2016 23:59:60 GMT" : "60" }); });
      await go(s, "S");
      const ok = await until(() => reqsOf("S").length >= 2, 1200);
      await wait(100);
      f.ok(ok && reqsOf("S").length === 2, `[${b}] a Retry-After on a leap second: of the past, handed again at once and not after retryDelay (1500 ms) (~${JSON.stringify(gapsOf("S"))} ms; ${reqsOf("S").length} requests)`);
    }
  } finally {
    console.error = realError;
    for (const s of servers) await s.close({ stop: false });
    await fake.close();
    await cli.close();
  }
}

/** G1 on the engine: the traces of a few pairs, with crashes, on one engine per run over one emulated directory */
const ENGINE_G1 = ["examples/charge-timeout/component.viz", "examples/order-lease/component.viz", "examples/queue-worker/component.viz", "cases/keyed-per", "cases/externals", "dedup-reply"];
let g1EngineReport = "";
const G1_ENGINE_SPEC: G1Spec = {
  list: () => pairs().filter((n) => (quick ? ENGINE_G1.slice(0, 2) : ENGINE_G1).includes(n.name)),
  opts: { backend: "engine", crashes: true, pairedK: quick ? 1 : 2, pairedEvery: quick ? 7 : 2, traceEvery: quick ? 8 : 1, traceCap: quick ? 4 : 150 },
  progress: false,
  finish: (f, t, tally, list) => {
    g1EngineReport = `${list.length} pairs, ${t.traces} traces, ${t.runs} runs: ${t.single} single crashes, ${t.paired} paired; ${t.inapplicable + t.inapplicableCrash} not comparable step by step; store breaches ${tally.breaches}; copies handed again, each counted first (G1'): ${tally.copied}; replayed in viz run (ρ'): ${tally.replayed}`;
    f.ok(tally.copied > 0, "no run on the engine hands a unit again: G1' checks no count");
    f.ok(tally.replayed > 0, "no copy is replayed in viz run on the engine: G1' checks no extended run");
  },
};
const gateG1Engine = (mod: Mod, f: Fails) => g1Gate(G1_ENGINE_SPEC, mod, f);

const both = (g: (mod: Mod, f: Fails, b: Backend) => Promise<void>) => async (mod: Mod, f: Fails) => { await g(mod, f, "memory"); if (!f.list.length) await g(mod, f, "engine"); };

// ---------------------------------------------------------------------------------------------------------------
// The gate owes (durable-proof.md 3.9, rule O): what a run owes the host after an error of the store or of the clock. Each kind of entry
// is played once with no error, then once for each operation of the store it makes (every read, commit and listing of
// the stop records) and each reading of the clock, that one throwing; the host then does what a host does (an input with no answer is sent again
// under its id, the entity woken or given another entry), and must have got what the run without the error gives.

const OWES_SVC = `
contract Front {
  message Go
  message Beat
  message Ask
  message Bad
  message Worse
  message Out
  message Worst
  protocol { initial I  I ? Go -> I  I ? Beat -> I  I ? Ask -> I  I ? Bad -> I  I ? Worse -> I  I ! Out -> I  I ! Worst -> I }
}
contract Log {
  message Put
  queue 8
  protocol { initial I  I ? Put -> I }
}
contract Bank {
  key exchange
  message Req
  message Gone
  protocol { initial I  I ? Req -> W  W after 100ms ! Gone -> E }
}
service S {
  provides cli: Front
  requires log: Log
  requires bank: Bank
  time { timer lag 10ms }
  property quiet: after cli?Go until cli?Beat: never cli!Out
  property worst: after cli?Worse until cli?Beat: never cli!Worst
  faults { dup 9 on cli, dup 9 on log, dup 9 on bank }
}
`;
const OWES_COMP = `
component C for S {
  timer T
  timer U
  on cli?Go { start T after 100ms send log!Put }
  on cli?Beat { start T after 100ms send log!Put }
  on cli?Ask { send bank!Req }
  on cli?Bad { send cli!Out }
  on cli?Worse { send cli!Worst }
  on bank?Gone { start U after 100ms send log!Put }
  on T { start U after 100ms send log!Put }
  on U { }
}
`;

interface OwesHost {
  dr: DurT.DurableRuntime;
  timers: Map<string, RtT.Scheduled>;
  handed: DurT.HandOff[];
  /** the hand-offs with no answer yet, and what a hand-off should not have been */
  live: Set<DurT.HandOff>;
  wrong: string[];
  /** the units (their keys) an answer left to a later wake (unknown, or deferred) */
  waits: Set<string>;
  /** the ids of the breaches reported */
  ids: Set<string>;
  /** how the last message sent ended: the outcome of its answer, or the error thrown */
  out?: string;
  /** sends a message as a client does: again, under its id, when it got no answer */
  send: (msg: string, id: string, o?: { retry?: boolean }) => void;
  /** its onViolation throws: the step refused then throws */
  loud?: boolean;
  /** its onBreach throws once, the breach reported */
  sore?: boolean;
  /** the host's timer gone off: it holds it no more */
  fire: (name: string) => void;
}
interface OwesEntry {
  name: string;
  /** the entry of the runtime it goes through (each one of `DurableRuntime` that `drive` runs has one here) */
  via: string;
  /** what comes before it, with no error */
  before: (h: OwesHost) => void;
  /** the instant of the entry; at 1300, T of an earlier Go is late: any step commits a breach */
  at: number;
  run: (h: OwesHost) => void;
  opts?: Partial<DurT.DurableOptions>;
  internal?: DurT.InternalOptions;
  svc?: "strict" | "zoned";
  /** `before` is an earlier run's: the entry is the restart, or the first one after it */
  restart?: "itself" | "before";
}
const answered1 = (how: DurT.Answer) => (h: OwesHost) => { h.handed.shift()!.done(how, how === "fenced" ? { store: "SV", generation: 1 } : { store: "SV", generation: 2 }); };
const owesEntries: OwesEntry[] = [
  { name: "a message", via: "receive", at: 1300, before: (h) => h.send("Go", "a1"), run: (h) => h.send("Beat", "b1") },
  { name: "a retry answered from the index", via: "receive", at: 1300, before: (h) => { h.send("Go", "a1"); h.send("Beat", "b1"); }, run: (h) => h.send("Beat", "b1", { retry: true }) },
  { name: "a finding", via: "receive", at: 1300, opts: { horizon: 1 }, before: (h) => { h.send("Go", "a1"); h.send("Beat", "b1"); }, run: (h) => h.send("Go", "a1", { retry: true }) },
  // T at a date of a named zone (item 4): the committed state arms it again, at the same instant
  { name: "a message, its timer at a date", via: "receive", svc: "zoned", at: 1050, before: (h) => h.send("Go", "a1"), run: (h) => h.send("Beat", "b1") },
  { name: "a timer at a date", via: "fire", svc: "zoned", at: 1300, before: (h) => h.send("Go", "a1"), run: (h) => h.fire("T") },
  { name: "a deferral", via: "receive", at: 1300, internal: { aged: { cli: { expiry: 5000, skew: 0, capacity: 1 } } }, before: (h) => h.send("Go", "a1"), run: (h) => h.send("Beat", "b1", { retry: true }) },
  { name: "a violation", via: "receive", at: 1300, before: (h) => h.send("Go", "a1"), run: (h) => h.send("Bad", "x1") },
  { name: "a unit", via: "receiveUnit", at: 1300, before: (h) => h.send("Go", "a1"), run: (h) => h.send("Go+Beat", "u1") },
  { name: "a unit refused whole", via: "receiveUnit", at: 1300, before: (h) => h.send("Go", "a1"), run: (h) => h.send("Go+Bad", "u1") },
  { name: "a timer", via: "fire", at: 1300, before: (h) => h.send("Go", "a1"), run: (h) => h.fire("T") },
  { name: "a timeout", via: "timeout", at: 1300, before: (h) => h.send("Ask", "q1"), run: (h) => h.fire("Gone") },
  { name: "a tick", via: "tick", at: 1300, before: (h) => h.send("Go", "a1"), run: (h) => { h.dr.tick("x"); } },
  { name: "a wake", via: "wake", at: 1300, before: (h) => { h.send("Go", "a1"); h.handed.shift()!.done("unknown"); }, run: (h) => h.dr.wake("x") },
  { name: "a wake with a count beyond the budget", via: "wake", at: 1000, svc: "strict", before: (h) => { h.send("Go", "a1"); h.handed.shift()!.done("unknown"); }, run: (h) => h.dr.wake("x") },
  // (an answer `unknown` or `deferred` as it comes reads nothing, but for the answering run's generation: this loss settles
  // nothing, for an earlier attempt's outcome is unknown)
  { name: "a settlement left unknown", via: "answered", at: 1000, before: (h) => { h.send("Go", "a1"); h.handed.shift()!.done("unknown"); h.dr.wake("x"); h.send("Go", "a2"); }, run: answered1("lost") },
  ...(["taken", "lost", "deferred", "fenced"] as const).map((how): OwesEntry => ({
    name: `a settlement ${how}`, via: "answered", at: 1000,
    before: (h) => { h.send("Go", "a0"); answered1("taken")(h); h.send("Go", "a1"); h.send("Go", "a2"); }, run: answered1(how),
  })),
  { name: "a unit over the capacity", via: "receiveUnit", at: 1300, internal: { aged: { cli: { expiry: 5000, skew: 0, capacity: 1 } } }, before: (h) => h.send("Go", "a1"), run: (h) => h.send("Go+Beat", "u1") },
  { name: "the restart", via: "start", at: 1300, restart: "itself", before: (h) => { h.send("Go", "a1"); h.handed.splice(0); }, run: (h) => h.dr.start() },
  { name: "the first message after a restart", via: "receive", at: 1300, restart: "before", before: (h) => { h.send("Go", "a1"); h.handed.splice(0); }, run: (h) => h.send("Beat", "b2") },
];

async function gateOwes(mod: Mod, f: Fails, b: Backend): Promise<void> {
  const gens = {
    roomy: await generatedFor(mod, load(OWES_SVC, OWES_COMP), "owes"),
    strict: await generatedFor(mod, load(OWES_SVC.replace("dup 9 on log", "dup 0 on log"), OWES_COMP), "owes-strict"),
    // 1000 ms after 1970-01-01T00:00Z is 01:00:01 in Paris
    zoned: await generatedFor(mod, load(`type Ms = date 1ms in @1970-01-01T01:00:00.000 .. @1970-01-01T01:00:09.000 zone Europe/Paris\n${OWES_SVC.replace("service S {", `service S {\n  tz ${tzRelease()}`)}`, OWES_COMP.replaceAll("start T after 100ms", "start T at now(Ms) + 100")), "owes-zoned"),
  };
  // every entry of the runtime is played: what `drive` runs, read from the code itself
  const proto = mod.D.DurableRuntime.prototype as unknown as Record<string, unknown>;
  const entries = Object.getOwnPropertyNames(proto).filter((n) => {
    const fn = Object.getOwnPropertyDescriptor(proto, n)?.value as unknown;
    return typeof fn === "function" && n !== "constructor" && n !== "drive" && /\bthis\.drive\(/.test(String(fn));
  });
  const played = new Set(owesEntries.map((e) => e.via));
  f.ok(entries.length >= 8 && entries.every((n) => played.has(n)), `[${b}] every entry of the runtime is played with the store throwing (${entries.filter((n) => !played.has(n)).join() || "all"}; of ${entries.length})`);
  // the next entry, every kind that reads the instance: what is owed is judged once it is done, before any other. `some`:
  // played after a few of the entries only
  // (`is`: that entry only where a breach is left to report, or a hand-off to answer; else a plain tick, or a wake)
  type Closing = { name: string; run: (h: OwesHost) => void; some?: boolean; out?: RegExp; is?: RegExp; opts?: Partial<DurT.DurableOptions>; internal?: DurT.InternalOptions };
  const six = "Go+Beat+Go+Beat+Go+Beat";
  const closings: Closing[] = [
    { name: "a wake", run: (h) => h.dr.wake("x") }, { name: "a tick", run: (h) => { h.dr.tick("x"); } }, { name: "a retry from the index", run: (h) => h.send("Go", "z1", { retry: true }) },
    { name: "a refused step", out: /^violation$/, run: (h) => h.send("Worse", "z2") }, { name: "a step refused by throwing", out: /onViolation is down/, run: (h) => { h.loud = true; h.send("Worse", "z2"); h.loud = false; } },
    { name: "a tick whose report throws", some: true, is: /onBreach is down/, run: (h) => { h.sore = true; try { h.dr.tick("x"); } catch (e) { h.out = `threw ${String(e)}`; throw e; } } },
    { name: "a message the port does not have", some: true, run: (h) => h.send("Nope", "z3") },
    { name: "a request of a stale run", some: true, run: (h) => { h.dr.receive("x", "cli", "Beat", [], { id: "z4", from: "SV", generation: 1 }); } },
    { name: "an answer", some: true, is: /^answered$/, run: (h) => { const u = [...h.live][0]; if (!u) { h.dr.wake("x"); return; } h.out = "answered"; h.handed.splice(h.handed.indexOf(u), 1); u.done("taken", { store: "SV", generation: 2 }); } },
    { name: "a stale firing", some: true, run: (h) => { h.dr.fire("x", "T", 999); } },
    { name: "a finding", some: true, opts: { horizon: 1 }, run: (h) => h.send("Go", "z1", { retry: true }) },
    { name: "a deferral", some: true, internal: { aged: { cli: { expiry: 5000, skew: 0, capacity: 6 } } }, run: (h) => h.send(six, "z5") },
    { name: "a unit over the capacity", some: true, internal: { aged: { cli: { expiry: 5000, skew: 0, capacity: 5 } } }, run: (h) => h.send(six, "z5") },
  ];
  /** what the committed state of x owes the host and the host has not (rule O), by the test's own reading of the store:
   *  a timer of `due` the host does not hold, a pending breach not reported, a queue whose head unit is not in flight
   *  (`waits`: nor left to a later wake by an answer) */
  const missing = (h: OwesHost, st: StoreT.Store, waits: boolean): string[] => {
    const D = st.read("x"), P = mod.D.payloadOf(D.state), out: string[] = [];
    for (const [, s] of P?.inst?.due ?? []) if (![...h.timers.values()].some((t) => t.generation === s.generation && t.at === s.at)) out.push(`a timer at ${s.at} not armed`);
    for (const br of P?.breaches ?? []) if (!h.ids.has(br.id)) out.push("a breach not reported");
    const heads = new Map<string, { at: number; key: string }>();
    for (const l of D.state?.man.live ?? []) {
      const r = D.records.get(l.key) as { queue: { port: string }; v: number; j: number } | undefined;
      if (l.kind !== "outbox" || l.status !== "unsettled" || !r) continue;
      const q = JSON.stringify(r.queue), at = r.v * 1000 + r.j;
      if (!heads.has(q) || at < heads.get(q)!.at) heads.set(q, { at, key: l.key });
    }
    for (const [q, u] of heads) if (![...h.live].some((o) => o.keys.includes(u.key)) && !(waits && h.waits.has(u.key))) out.push(`the unit of ${q} not handed`);
    return out;
  };
  const were = new Map<string, number>();
  type Got = { ops: number; failed: string; text: string; error: string; owing: boolean; told: number; hands: number; left: string[]; wrong: string[] };
  const play = (e: OwesEntry, close: Closing, n: number, at: "store" | "clock" = "store"): Got => {
    const be = backendOf(mod, b);
    let t = 1000, ops = -1, failed = "", error = "", told = 0;
    const real = be.forRun();
    const op = (k: string) => { if (ops >= 0 && ++ops === n) { failed = k; throw new Error("EIO once"); } };
    // a new method of the store is thrown at too, but for what makes no operation for an entry
    const store = (st: StoreT.Store) => new Proxy(st, { get: (o, k) => {
      const v = (o as unknown as Record<PropertyKey, unknown>)[k];
      if (typeof v !== "function") return v;
      if (k === "fence") return v.bind(o);
      return (...a: unknown[]) => {
        if (at === "store") op(String(k));
        return (v as (...z: unknown[]) => unknown).apply(o, a);
      };
    } });
    const reports: string[] = [], errors: string[] = [], units = new Map<string, string>();
    let tried: DurT.HandOff[] = [];
    const host = (st: StoreT.Store, g: number, silent: boolean): OwesHost => {
      const timers = new Map<string, RtT.Scheduled>(), handed: DurT.HandOff[] = [];
      const nameOf = (s: RtT.Scheduled) => ("timer" in s && s.timer ? s.timer : (s as { msg?: string }).msg) as string;
      const live = new Set<DurT.HandOff>(), waits = new Set<string>(), ids = new Set<string>(), wrong: string[] = [];
      const transport = (o: DurT.HandOff) => {
        const name = o.messages.map((m) => m.id).join("+"), done = o.done, before = tried.filter((a) => a.keys.some((k) => o.keys.includes(k)));
        // a unit in flight is not handed again; one handed before says so, and one never handed says it is new
        if (before.some((a) => live.has(a))) wrong.push(`${name} handed while in flight`);
        if (before.length ? !o.again : o.again && g === 1) wrong.push(`${name} handed with again ${o.again}, ${before.length} times before`);
        if (!units.has(name)) units.set(name, `${o.messages.map((m) => m.msg).join("+")} again ${o.again}`);
        tried.push(o);
        for (const k of o.keys) waits.delete(k);
        live.add(o);
        o.done = (how, ...r) => { live.delete(o); if (how !== "taken" && how !== "lost") for (const k of o.keys) waits.add(k); done(how, ...r); };
        handed.push(o);
      };
      const dr = new mod.D.DurableRuntime(gens[e.svc ?? "roomy"], { store: st, generation: g, clock: () => { if (at === "clock") op("clock"); return t; }, transport,
        schedule: (s) => { timers.set(nameOf(s), s); }, unschedule: (s) => { if (timers.get(nameOf(s))?.generation === s.generation) timers.delete(nameOf(s)); },
        ...(silent ? {} : { onBreach: (_x: string, br: string[], _d: unknown, id?: string) => {
          reports.push(...br.map((s) => `${id === undefined ? "no id " : ""}${s.replace(/x:[0-9a-f]+-[0-9a-f]+:/g, "x:N:")}`));
          if (id !== undefined) ids.add(id);
          if (h.sore) { h.sore = false; throw new Error("the host's onBreach is down"); }
        } }),
        onViolation: () => { if (h.loud) throw new Error("the host's onViolation is down"); }, onOwed: () => { told++; }, onUnknown: (_x, o) => { for (const k of o.keys) waits.add(k); }, ...close.opts, ...e.opts }, e.internal ?? close.internal);
      const h: OwesHost = { dr, timers, handed, live, waits, ids, wrong,
        send: (msg, id, o = {}) => {
          for (let k = 0; k < 2; k++) {
            let got = false;
            try {
              if (msg.includes("+")) dr.receiveUnit("x", "cli", msg.split("+").map((m, i) => ({ msg: m, values: [], id: `${id}.${i}` })), { ack: (a) => { got = true; h.out = a.outcome; } });
              else dr.receive("x", "cli", msg, [], { id, ...(o.retry || k ? { retry: true } : {}), ack: (a) => { got = true; h.out = a.outcome; } });
              return;
            } catch (err) { h.out = String(err); if (!/EIO once/.test(String(err))) return; error = String(err); if (got) return; }
          }
        },
        fire: (name) => {
          const s = timers.get(name) as (RtT.Scheduled & { timer?: string; port?: string; msg?: string }) | undefined;
          if (!s) return;
          timers.delete(name);
          if (s.timer) dr.fire("x", s.timer, s.generation); else dr.timeout("x", s.port!, s.msg!, s.generation, s.key);
        } };
      return h;
    };
    const guarded = (fn: () => void) => { try { fn(); } catch (err) { if (/EIO once/.test(String(err))) error = String(err); else if (!/onBreach is down|: refused \(R3\)$/.test(String(err))) errors.push(String(err)); } };
    let h = host(e.restart ? real : store(real), 1, !!e.restart);
    h.dr.start();
    h.send("Go", "z1");
    h.handed.shift()!.done("taken", { store: "SV", generation: 2 });
    e.before(h);
    if (e.restart) { t = 1300; h.send("Beat", "b1"); h.handed.splice(0); units.clear(); h = host(store(be.forRun()), 2, false); if (e.restart === "before") h.dr.start(); }
    t = e.at;
    reports.length = 0;
    ops = 0;
    guarded(() => e.run(h));
    const made = ops;
    ops = -1;
    // a restart cut before it takes entries is made again, by a new run
    if (e.restart && error && !h.dr.isStarted) { h = host(be.now(), 3, false); h.dr.start(); told++; }
    // after the entry, an instance that owes nothing has given everything; after the next one, every instance has
    const left: string[] = [], ran = !h.dr.isStopped, owed = h.dr.owing("x");
    if (ran && !owed) left.push(...missing(h, be.now(), true).map((m) => `owing nothing after the entry, ${m}`));
    h.out = undefined;
    guarded(() => close.run(h));
    if (ran && error && close.is?.test(h.out ?? "")) were.set(close.name, (were.get(close.name) ?? 0) + 1);
    // the next entry is the one its name says (a port with retention by age defers a new message there)
    if (ran && close.out && !e.internal && !close.out.test(h.out ?? "")) left.push(`the next entry ended with ${h.out}`);
    const owing = h.dr.owing("x");
    if (ran && !h.dr.isStopped) left.push(...missing(h, be.now(), !owed).map((m) => `after the next entry, ${m}`));
    h.sore = false;
    guarded(() => h.dr.wake("x"));
    // the host goes on: the timers due, and the answers, until nothing is left (each "taken": a loss whose settlement
    // the store cut is an unknown outcome from there, and no later loss settles the unit, Lemma U)
    for (let k = 0; k < 20; k++) {
      const due = [...h.timers].filter(([, s]) => s.at <= t).map(([m]) => m), u = h.handed.shift();
      if (!due.length && !u) break;
      for (const m of due) guarded(() => h.fire(m));
      if (u) guarded(() => u.done("taken", { store: "SV", generation: 2 }));
      guarded(() => h.dr.wake("x"));
    }
    const P = h.dr.payload("x"), snap = h.dr.snapshot("x");
    const text = JSON.stringify({
      state: snap, reports: [...reports].sort(), units: [...units.values()].sort(), errors, open: openOf(be.now(), "x"),
      timers: [...h.timers].map(([m, s]) => `${m} ${s.generation} at ${s.at}`).sort(),
      due: [...(P?.inst?.due ?? [])].map(([, s]) => `${s.generation} at ${s.at}`).sort(),
    });
    return { ops: made, failed, text, error, owing, told, hands: tried.length, left, wrong: h.wrong };
  };
  let n = 0;
  const kinds = new Set<string>();
  // an entry that makes no operation of the store and reads no clock is played with no error at all
  for (const e of owesEntries) {
    const made = play(e, closings[0]!, 0).ops + play(e, closings[0]!, 0, "clock").ops;
    f.ok(made > 0, `[${b}] ${e.name} makes an operation of the store or reads the clock, so that one can throw (${made})`);
  }
  for (const e of owesEntries) for (const at of ["store", "clock"] as const) for (const close of closings) {
    if (f.full) return;
    if (close.some && !["a message", "a timer", "a timeout", "a tick", "a settlement taken", "the restart"].includes(e.name)) continue;
    const how = close.name;
    const want = play(e, close, 0, at);
    f.ok(!want.error && !want.left.length && !want.wrong.length, `[${b}] ${e.name}, then ${how}: played with no error, everything is given (${want.error}; ${[...want.left, ...want.wrong].join("; ")})`);
    for (let k = 1; k <= want.ops && !f.full; k++) {
      const got = play(e, close, k, at);
      n++;
      kinds.add(got.failed);
      // (the error reaches the caller, but the stop record's, whose failure is a notice)
      f.ok(got.failed !== "" && (got.error !== "" || got.failed === "stopRecord") && got.told > 0 && !got.owing && !got.left.length && !got.wrong.length && got.hands <= want.hands + 1 && got.text === want.text,
        `[${b}] ${e.name}, the ${at} throwing at operation ${k} of ${want.ops} (${got.failed}), then ${how}: the next entry gives the host what is owed, and the host gets what the run without the error gives (${got.error ? "" : "no error at the caller; "}${got.told ? "" : "not told; "}${got.owing ? "still owing; " : ""}${[...got.left, ...got.wrong].join("; ")}; ${got.hands} hand-offs, ${want.hands} without the error; ${firstDiff(got.text, want.text)})`);
    }
  }
  f.ok(n > 200 && ["read", "commit", "stops", "clock"].every((k) => kinds.has(k)), `[${b}] the store and the clock thrown at in every operation (${n}: ${[...kinds].join()})`);
  f.ok(f.full || closings.every((c) => !c.is || (were.get(c.name) ?? 0) >= 5), `[${b}] each next entry was the one its name says, after some error (${[...were].map(([c, k]) => `${c}: ${k}`).join("; ")})`);
  await owesEdges(mod, f, b, gens.roomy);
}

/** The gate `owes`, continued: a payment that must give nothing (a later run's state, a store breach); the errors of the
 *  host in a payment; a unit left to a later wake; a clock whose reading is refused; what the host is told (`onOwed`) */
async function owesEdges(mod: Mod, f: Fails, b: Backend, gen: Generated): Promise<void> {
  // (T's step sends Out, which breaks `quiet`: refused)
  const refusing = await generatedFor(mod, load(OWES_SVC, OWES_COMP.replace("on T { start U after 100ms send log!Put }", "on T { send cli!Out }")), "owes-refused-timer");
  type R = { dr: DurT.DurableRuntime; st: StoreT.Store; armed: string[]; handed: DurT.HandOff[]; reports: string[]; told: string[]; breaches: string[]; notes: string[]; at: { t: number } };
  const nameOf = (s: RtT.Scheduled) => `${s.entity}.${"timer" in s && s.timer ? s.timer : (s as { msg?: string }).msg}`;
  const tryIt = (fn: () => unknown): unknown => { try { fn(); return undefined; } catch (e) { return e; } };
  const says = (e: unknown) => (e instanceof Error ? e.message : String(e));
  const make = (be: ReturnType<typeof backendOf>, g: number, o: Partial<DurT.DurableOptions> = {}, internal?: DurT.InternalOptions, of = gen): R => {
    const r: R = { st: be.forRun(), armed: [], handed: [], reports: [], told: [], breaches: [], notes: [], at: { t: 1000 } } as unknown as R;
    r.dr = new mod.D.DurableRuntime(of, { store: r.st, generation: g, clock: () => r.at.t, transport: (h) => { r.handed.push(h); }, schedule: (s) => { r.armed.push(nameOf(s)); }, unschedule: () => {},
      onBreach: (x) => { r.reports.push(x); }, onStoreBreach: (x) => { r.breaches.push(x); }, onOwed: (x) => { r.told.push(x); }, onNotice: (m) => { r.notes.push(m); }, ...o }, internal);
    r.dr.start();
    return r;
  };
  type Op = (...a: unknown[]) => unknown;
  const once = (r: R, op: string, fn: (real: Op, a: unknown[]) => unknown) => { const st = r.st as unknown as Record<string, Op>, real = st[op]!.bind(r.st); st[op] = (...a) => { st[op] = real; return fn(real, a); }; };
  /** the next commit is made, and the read of its check throws */
  const cutAfterCommit = (r: R, e: unknown = new Error("EIO once")) => once(r, "commit", (real, a) => { const v = real(...a); once(r, "read", () => { throw e; }); return v; });
  const send = (r: R, msg: string, id: string, x = "x") => r.dr.receive(x, "cli", msg, [], { id, ack: () => {} });
  /** x owes a timer and a unit: a Go committed whose check could not read */
  const owed = (r: R, x = "x") => { cutAfterCommit(r); const e = tryIt(() => send(r, "Go", "o1", x)); f.ok(/EIO once/.test(says(e)) && r.dr.owing(x), `[${b}] a Go committed whose check cannot read leaves its instance owed (${says(e)})`); r.armed.length = 0; r.told.length = 0; };

  // the state the payment reads is a later run's, or no state the store may give: nothing is armed, reported or handed
  {
    const be = backendOf(mod, b), r = make(be, 1);
    owed(r);
    const r2 = make(be, 2);
    r.st.fence(2);
    const e = tryIt(() => r.dr.wake("x"));
    f.ok(e instanceof mod.D.RunStopped && !r.armed.length && !r.handed.length && r2.armed.length === 1, `[${b}] an owed instance a later run has fenced: the wake arms and hands nothing, and the run stops (${says(e)}; ${r.armed.join()}; ${r.handed.length} hand-offs)`);
    const q = make(backendOf(mod, b), 1);
    send(q, "Beat", "b0");
    const old = q.st.read("x");
    owed(q);
    q.handed.length = 0;
    once(q, "read", () => old);
    const e2 = tryIt(() => q.dr.wake("x"));
    f.ok(e2 instanceof mod.D.StoreBreach && q.dr.quarantined("x") && q.breaches.join() === "x" && !q.armed.length && !q.handed.length, `[${b}] an owed instance whose store gives an older state: quarantined, nothing armed or handed (${says(e2)}; ${q.armed.join()})`);
  }
  // the restart: a store that goes back on one instance after its check, found by the payment (its second read there) or by
  // a publisher (its fourth): that instance is quarantined and reported, and the restart goes on with the others and
  // returns (Q12); an onStoreBreach that throws is thrown at the end, as one of the checks' is
  for (const nth of [2, 3, 4]) for (const down of [false, true]) {
    const be = backendOf(mod, b), r1 = make(be, 1);
    send(r1, "Go", "a1", "a");
    const old = r1.st.read("a");
    for (const x of ["a", "b"]) send(r1, "Go", `${x}2`, x);
    r1.dr.stop();
    const st = be.forRun() as StoreT.Store & Record<string, unknown>, real = st.read.bind(st), armed: string[] = [], handed: string[] = [], breaches: string[] = [];
    let reads = 0;
    (st as unknown as Record<string, Op>).read = (x) => { const D = real(x as string); return x === "a" && ++reads >= nth ? { ...old, F: D.F } : D; };
    const dr = new mod.D.DurableRuntime(gen, { store: st, generation: 2, clock: () => 1200, transport: (h) => { handed.push(h.entity); }, schedule: (s) => { armed.push(nameOf(s)); }, onBreach: () => {},
      onStoreBreach: (x) => { breaches.push(x); if (down) throw new Error("the host's onStoreBreach is down"); } });
    const e = tryIt(() => dr.start());
    f.ok((down ? /onStoreBreach is down/.test(says(e)) : e === undefined) && dr.isStarted && !dr.isStopped && breaches.join() === "a" && dr.quarantined("a") && armed.includes("b.T") && handed.join() === "b" && !dr.owing("b"),
      `[${b}] a restart whose store goes back on one instance at its read ${nth}${down ? ", the report of it throwing" : ""}: that one is quarantined, the other's timer armed and unit handed (${says(e)}; breaches ${breaches.join()}; armed ${armed.join()}; handed ${handed.join()}; b owed ${dr.owing("b")})`);
  }
  // a stop called from a callback of a payment: the run gives the host nothing after it, and the next run gives it all
  for (const at of ["schedule", "onBreach"] as const) {
    const be = backendOf(mod, b), r1 = make(be, 1, { onBreach: undefined });
    send(r1, "Go", "g1");
    r1.at.t = 1050;
    send(r1, "Ask", "g2");
    for (const t of [1120, 1200]) { r1.at.t = t; r1.dr.tick("x"); }
    const st = be.forRun(), given: string[] = [];
    const dr = new mod.D.DurableRuntime(gen, { store: st, generation: 2, clock: () => 1210, transport: () => { given.push("unit"); },
      schedule: (s) => { given.push(nameOf(s)); if (at === "schedule") dr.stop(); }, onBreach: () => { given.push("breach"); if (at === "onBreach") dr.stop(); } });
    const e = tryIt(() => dr.start()), r3 = make(be, 3, { clock: () => 1210 }), want = at === "schedule" ? 1 : 3;
    f.ok(dr.isStopped && given.length === want && r3.armed.length === 2 && r3.reports.length === 2 && r3.handed.length === 2,
      `[${b}] a stop called from the first ${at} of a payment of two timers and two breaches: nothing is given after it, and the next run gives them all (${says(e)}; ${given.join()}; then ${r3.armed.join()}, ${r3.reports.length} breaches, ${r3.handed.length} units)`);
  }
  // rule H: an error that can hold no other (frozen, or with a setter that throws, also frozen once it held one) is thrown
  // as it is, and a notice gives the others
  for (const [what, err] of [
    ["a frozen StepError", () => Object.freeze(new mod.R.StepError([], new Error("the first")))],
    ["a frozen Error", () => Object.freeze(new Error("the first"))],
    ["an error whose setter throws", () => Object.defineProperty(new Error("the first"), "hostError", { get: () => undefined, set: () => { throw new Error("no"); } })],
    ["an error whose getter throws", () => Object.defineProperty(new Error("the first"), "hostError", { get: () => { throw new Error("no"); } })],
    ["a proxy that refuses", () => new Proxy(new Error("the first"), { set: () => { throw new Error("no"); }, deleteProperty: () => { throw new Error("no"); } })],
    ["a StepError that refuses the hook's error alone", () => { const s = new mod.R.StepError([], new Error("the first")); return Object.preventExtensions(Object.defineProperty(s, "hookError", { value: undefined, writable: false, configurable: false })); }],
  ] as const) {
    const e0: unknown = err(), r = make(backendOf(mod, b), 1, { schedule: () => { throw e0; }, transport: () => { throw new Error("the second"); } });
    const e = tryIt(() => send(r, "Go", "g1")), half = e instanceof mod.R.StepError && e.hookFailed;
    f.ok(e === e0 && !half && r.notes.filter((n) => /the second/.test(n)).length === 1, `[${b}] ${what} thrown by a callback, then another error: the first is thrown, the second is in a notice (${says(e)}; ${JSON.stringify(r.notes)})`);
  }
  for (const [what, e0] of [["a StepError", new mod.R.StepError([], new Error("the first"))], ["an Error", new Error("the first")]] as const) {
    let second = "the second";
    const r = make(backendOf(mod, b), 1, { schedule: () => { throw e0; }, transport: () => { throw new Error(second); } });
    const a = tryIt(() => send(r, "Go", "g1"));
    Object.freeze(e0);
    second = "the third";
    const e = tryIt(() => send(r, "Go", "g2", "y"));
    f.ok(a === e0 && e === e0 && r.notes.filter((n) => /the third/.test(n)).length === 1, `[${b}] ${what} thrown again, frozen since it held another error: it is thrown, and what the second entry met is in a notice (${says(e)}; ${JSON.stringify(r.notes)})`);
  }
  {
    const e0 = Object.freeze(Object.assign(new mod.R.StepError(["the host's own breach"], new Error("the first")), { ids: ["its own"] })), g = await generatedFor(mod, load(NEST_SVC, NEST_COMP), "nested");
    const r = make(backendOf(mod, b), 1, { externals: { ok: () => { throw e0; } } }, undefined, g), e = tryIt(() => send(r, "Nop", "n1"));
    f.ok(e === e0, `[${b}] a frozen StepError an external throws is the step's error (${says(e)})`);
  }
  // rule H: the error of a transport at the restart, whose instance's store then goes back: the restart ends with it
  {
    const be = backendOf(mod, b), r1 = make(be, 1);
    send(r1, "Beat", "h0");
    const old = r1.st.read("x"), st = be.forRun() as StoreT.Store & Record<string, unknown>, real = st.read.bind(st);
    send(r1, "Go", "h1");
    let back = false, breaches = 0;
    (st as unknown as Record<string, Op>).read = (x) => { const D = real(x as string); return back ? { ...old, F: D.F } : D; };
    const dr = new mod.D.DurableRuntime(gen, { store: st, generation: 2, clock: () => 1010, transport: () => { back = true; throw new Error("the host's transport is down"); }, onBreach: () => {}, onStoreBreach: () => { breaches++; } });
    const e = tryIt(() => dr.start());
    f.ok(breaches === 1 && dr.quarantined("x") && /transport is down/.test(says(e)), `[${b}] a transport that throws at the restart, then a store breach on its instance: the restart ends with the transport's error (${says(e)}; ${breaches} breaches)`);
  }
  // rule H: an error whose cause a callback lets through alone brings what the cause carried, also once another entry has
  // thrown the cause's object again (and had what it carried taken off)
  {
    const c = new Error("the cause"), names: string[] = [];
    const r = make(backendOf(mod, b), 1, {
      schedule: (s) => {
        names.push(s.entity);
        if (s.entity === "z") { const w = tryIt(() => send(r, "Go", "c1")); throw (w as Error).cause; }
        if (s.entity === "x") throw new Error("the host's own words", { cause: tryIt(() => send(r, "Go", "c2", "y")) });
        throw c;
      },
      transport: (h) => { if (h.entity === "y") throw new Error("the second"); if (h.entity === "z") tryIt(() => send(r, "Go", "c3", "a")); } });
    const e = tryIt(() => send(r, "Go", "c0", "z")), h = (e as { hostError?: unknown }).hostError;
    f.ok(e === c && says(h) === "the second" && names.join() === "z,x,y,a", `[${b}] the cause of an error let through alone, its object thrown again since: what came with it is given (${says(e)}; ${says(h)}; ${names.join()})`);
  }
  // rule H: what came with a RuntimeError that an external throws, which the step makes a violation of, is in a notice
  {
    const g = await generatedFor(mod, load(NEST_SVC, NEST_COMP), "nested");
    const r = make(backendOf(mod, b), 1, { externals: { ok: () => { throw Object.assign(new mod.R.RuntimeError("the entry on y is refused"), { hostError: new Error("the host's schedule is down") }); } } }, undefined, g);
    const e = tryIt(() => send(r, "Nop", "n1"));
    f.ok(r.notes.filter((n) => /schedule is down/.test(n)).length === 1, `[${b}] an external lets a RuntimeError through that came with another error: a notice gives it (${says(e)}; ${JSON.stringify(r.notes)})`);
  }
  // rule O: a settlement ended by another instance's error, let through by a callback, pays as one any error of the host ends
  {
    let on = false, cut = false;
    const be = backendOf(mod, b);
    { const r1 = make(be, 1); send(r1, "Go", "s1"); send(r1, "Ask", "s2"); }
    // (`outside` is asked at the first commit over an earlier run's state)
    const r: R = make(be, 2, { copies: () => false, outside: () => { if (on && !cut) { cut = true; once(r, "read", () => { throw new Error("EIO of y"); }); r.dr.wake("y"); } return true; } });
    const unit = r.handed.find((h) => h.queue.port === "log")!;
    once(r, "read", () => { throw new Error("EIO once"); });
    tryIt(() => r.dr.wake("x"));
    r.armed.length = 0;
    on = true;
    const e = tryIt(() => unit.done("taken", { store: "SV", generation: 2 }));
    f.ok(cut && /EIO of y/.test(says(e)) && r.armed.join() === "x.T,x.Gone", `[${b}] a settlement ended by an error of another instance's store arms what its own instance owes (${says(e)}; ${r.armed.join()})`);
  }
  // rule H: two answers that wait for the window of a step, the first's settlement cut by the store: the second is settled
  // all the same, at the end of that entry
  {
    let answers: (() => void)[] = [];
    const r: R = make(backendOf(mod, b), 1);
    send(r, "Go", "w1");
    send(r, "Ask", "w2");
    answers = r.handed.map((h) => () => h.done("taken", { store: "SV", generation: 2 }));
    once(r, "commit", (real, a) => { answers.forEach((g) => g()); once(r, "commit", () => { throw new Error("EIO once"); }); return real(...a); });
    const e = tryIt(() => send(r, "Go", "w3"));
    f.ok(answers.length === 2 && /EIO once/.test(says(e)) && r.told.length === 1 && openOf(r.st, "x") === 2, `[${b}] two answers that wait for a step's window, the first cut by the store: the second is settled at the step's end (${says(e)}; ${openOf(r.st, "x")} units left)`);
  }
  // line 12 of STEP: a step the host takes from the schedule of a step's first timer starts both again: the host is left
  // with the timers of that last step, by their names
  {
    const g = await generatedFor(mod, load(NEST_SVC, NEST_COMP), "nested"), timers = new Map<string, number>();
    let on = true;
    const both = (id: string) => { r.dr.receiveUnit("x", "cli", ["Go", "Nop"].map((msg, k) => ({ msg, values: [], id: `${id}.${k}` })), {}); };
    const r: R = make(backendOf(mod, b), 1, { externals: { ok: () => true }, schedule: (s) => { timers.set(nameOf(s), s.generation); if (on) { on = false; r.at.t = 1020; both("t2"); } } }, undefined, g);
    both("t1");
    const due = (r.dr.payload("x")?.inst?.due ?? []).map(([, s]) => `${nameOf(s)} ${s.generation}`).sort().join(), has = [...timers].map(([n, k]) => `${n} ${k}`).sort().join();
    f.ok(!on && due.split(",").length === 2 && has === due, `[${b}] a step taken from the schedule of another step's first timer: the host has the timers that are due (${has}; due ${due})`);
  }
  // 11.5: a step taken while another's queues are handed hands a paused unit, whose outcome is unknown again: the step
  // that goes on after it does not hand it once more
  {
    let on = false, logs = 0;
    const r: R = make(backendOf(mod, b), 1, { onUnknown: (_x, h) => { h.hold(true); },
      transport: (h) => { if (h.queue.port === "log") { logs++; h.done("unknown"); } else if (on) { on = false; send(r, "Beat", "u3"); } } });
    send(r, "Go", "u1");
    on = true;
    send(r, "Ask", "u2");
    f.ok(!on && logs === 2, `[${b}] a step nested in the hand-offs of another: a unit in its pause is handed once more, not twice (${logs} hand-offs)`);
  }
  // R3: the operator is told the fence of a 412 also when the stop record cannot be written, and the run is stopped by then
  {
    const r = make(backendOf(mod, b), 1, { onNotice: (m) => { r.notes.push(`${r.dr.isStopped}: ${m}`); } });
    send(r, "Go", "g1");
    once(r, "stop", () => { throw new Error("ENOSPC"); });
    r.handed[0]!.words = "generation 1 is fenced: 7 is recorded";
    const e = tryIt(() => r.handed[0]!.done("fenced", { store: "SV", generation: 1 }));
    f.ok(/ENOSPC/.test(says(e)) && r.dr.isStopped && r.notes.length === 1 && /^true: .*7 is recorded.*this run stops/.test(r.notes[0]!), `[${b}] a hand-off refused as fenced, the stop record not written: the run is stopped, and the notice says the fence (${says(e)}; ${JSON.stringify(r.notes)})`);
  }
  // a commit that is applied, its answer lost (the store throws after it): the state read next is not one this run knows it
  // wrote, so K0 quarantines the instance; nothing is given from it (3.9)
  {
    const r = make(backendOf(mod, b), 1);
    send(r, "Beat", "b0");
    r.armed.length = r.handed.length = 0;
    once(r, "commit", (real, a) => { real(...a); throw new Error("EIO once"); });
    tryIt(() => send(r, "Go", "o1"));
    const e = tryIt(() => r.dr.wake("x"));
    f.ok(e instanceof mod.D.StoreBreach && r.dr.quarantined("x") && !r.armed.length && !r.handed.length, `[${b}] a commit applied and then thrown: the next entry finds a store breach (K0), and gives nothing (${says(e)})`);
  }
  // rule H in the payment: a host's schedule that throws is told, whatever error the entry has of its own, and cuts neither
  // the reports nor the units; the entry's own error is the one thrown
  {
    const cases: [string, (r: R) => unknown, (e: unknown) => unknown, DurT.InternalOptions?][] = [
      ["a wake", (r) => r.dr.wake("x"), (e) => e], ["a retry from the index", (r) => r.dr.receive("x", "cli", "Beat", [], { id: "b0", retry: true, ack: () => {} }), (e) => e],
      ["a message the port does not have", (r) => send(r, "Nope", "n1"), (e) => (e instanceof mod.R.BadMessage ? (e as { hostError?: unknown }).hostError : undefined)],
      ["a step refused by throwing", (r) => send(r, "Bad", "n1"), (e) => (/onViolation/.test(says(e)) ? (e as { hostError?: unknown }).hostError : undefined)],
      ["a request of a stale run", (r) => r.dr.receive("x", "cli", "Beat", [], { id: "n1", from: "SV", generation: 1 }), (e) => (e instanceof mod.D.StaleGeneration ? (e as { hostError?: unknown }).hostError : undefined)],
      ["a unit over the capacity", (r) => r.dr.receiveUnit("x", "cli", [1, 2, 3, 4].map((k) => ({ msg: "Beat", values: [], id: `n${k}` }))), (e) => (e instanceof mod.D.OverCapacity ? e.hostError : undefined), { aged: { cli: { expiry: 9000, skew: 0, capacity: 3 } } }],
      ["a tick", (r) => r.dr.tick("x"), (e) => e], ["an answer", (r) => r.handed[0]!.done("taken", { store: "SV", generation: 3 }), (e) => e],
    ];
    for (const [name, run, told, internal] of cases) {
      let down = false;
      const r: R = make(backendOf(mod, b), 1, { schedule: (s) => { if (down) { down = false; throw new Error("the host's schedule is down"); } r.armed.push(nameOf(s)); }, onViolation: () => { throw new Error("the host's onViolation is down"); } }, internal);
      r.dr.receive("x", "cli", "Beat", [], { id: "b0", from: "SV", generation: 2, ack: () => {} });
      owed(r);
      down = true;
      const n = r.handed.length, e = tryIt(() => run(r));
      f.ok(/schedule is down/.test(says(told(e))) && !down && !r.dr.owing("x") && (name === "an answer" ? r.handed.length > n : r.dr.payload("x") !== null), `[${b}] ${name} on an owed instance whose host's schedule throws: the host gets that error too (${says(e)}; with it ${says(told(e))}; owing ${r.dr.owing("x")})`);
    }
    // (an error that is no object has nowhere to hold it: a notice)
    let lost = false;
    const r: R = make(backendOf(mod, b), 1, { clock: () => { if (lost) { lost = false; r.handed[0]!.done("unknown"); throw "a clock that throws a string"; } return r.at.t; }, onUnknown: () => { throw new Error("the host's onUnknown is down"); } });
    send(r, "Go", "g1");
    lost = true;
    const e = tryIt(() => send(r, "Go", "g2"));
    f.ok(e === "a clock that throws a string" && r.notes.some((m) => /onUnknown is down/.test(m)) && r.dr.owing("x"), `[${b}] an error of the host in an entry whose own error cannot hold it is a notice (${says(e)}; ${r.notes.join("; ")})`);
  }
  // a settlement that leaves its unit to a later wake arms and reports what is owed; the mark stays, for the unit
  {
    const r = make(backendOf(mod, b), 1);
    send(r, "Go", "g0");
    const first = r.handed[0]!;
    first.done("unknown");
    r.dr.wake("x");
    owed(r);
    r.handed[1]!.done("lost");
    f.ok(r.armed.join() === "x.T" && r.dr.owing("x") && r.handed.length === 2, `[${b}] a loss that settles nothing on an owed instance: its timer is armed, and the unit still owed (${r.armed.join()}; owing ${r.dr.owing("x")}; ${r.handed.length} hand-offs)`);
    r.dr.wake("x");
    f.ok(!r.dr.owing("x") && r.handed.length === 3 && r.handed[2]!.again, `[${b}] and handed at the wake, which owes nothing more (${r.handed.length} hand-offs)`);
  }
  // a host whose schedule fires a late timer at once, in the payment: the step it takes starts the other timer again, which
  // the payment does not arm again at its old generation (the host's own table is by name)
  for (const how of ["the restart", "a wake"] as const) {
    const held = new Map<string, number>();
    let sync = false;
    const be = backendOf(mod, b);
    const schedule = (q: () => DurT.DurableRuntime) => (s: RtT.Scheduled) => {
      const n = nameOf(s);
      if (sync && n === "x.T" && s.at <= 1300) { q().fire("x", "T", s.generation); return; }
      held.set(n, s.generation);
    };
    const r: R = make(be, 1, { schedule: (s) => { schedule(() => r.dr)(s); } });
    send(r, "Go", "g1"); // (T due at 1100, before U in the order of the state)
    send(r, "Ask", "g2");
    const gone = r.dr.payload("x")!.inst!.due.map(([, s]) => s).find((s) => "msg" in s) as RtT.Scheduled & { key?: RtT.Value };
    r.at.t = 1100;
    r.dr.timeout("x", "bank", "Gone", gone.generation, gone.key); // (U due at 1200)
    let dr = r.dr;
    if (how === "the restart") {
      r.dr.stop();
      sync = true;
      held.clear();
      dr = new mod.D.DurableRuntime(gen, { store: be.forRun(), generation: 2, clock: () => 1300, transport: () => {}, onBreach: () => {}, schedule: (s) => { schedule(() => dr)(s); }, unschedule: () => {} });
      dr.start();
    } else { r.at.t = 1300; cutAfterCommit(r); tryIt(() => send(r, "Ask", "g3")); sync = true; held.clear(); r.dr.wake("x"); }
    const due = (dr.payload("x")?.inst?.due ?? []).map(([, s]) => s).filter((s) => nameOf(s) === "x.U");
    f.ok(due.length === 1 && due[0]!.generation > 1 && held.get("x.U") === due[0]!.generation, `[${b}] a timer started again by a step the host took from its schedule, in the payment of ${how}: the host holds its new generation (${held.get("x.U")}; due ${due.map((s) => s.generation).join()})`);
  }
  // a store breach of another instance, thrown through a callback of this one's payment, is an error of the host here: what
  // this one owes is given all the same
  {
    let at = false;
    const r: R = make(backendOf(mod, b), 1, { schedule: (s) => { if (at) { at = false; r.dr.receive("y", "cli", "Beat", [], { id: "y2" }); } r.armed.push(nameOf(s)); } });
    send(r, "Beat", "y1", "y");
    const none = r.st.read("z");
    owed(r);
    at = true;
    const real = (r.st as unknown as Record<string, Op>).read!.bind(r.st);
    (r.st as unknown as Record<string, Op>).read = (x) => (x === "y" ? none : real(x));
    const n = r.handed.length, e = tryIt(() => r.dr.wake("x"));
    f.ok(e instanceof mod.D.StoreBreach && e.entity === "y" && r.dr.quarantined("y") && !r.dr.quarantined("x") && r.handed.length === n + 1, `[${b}] a store breach of another instance met in a payment's callback does not cut the payment (${says(e)}; ${r.handed.length - n} handed, 1 expected)`);
  }
  // a clock whose reading the runtime refuses, at the step of a timer: the timer is armed again at the next entry
  for (const bad of [NaN, 1.5, Infinity]) {
    const r = make(backendOf(mod, b), 1);
    send(r, "Go", "g1");
    r.armed.length = 0;
    r.at.t = bad;
    const g = r.dr.payload("x")!.inst!.due[0]![1].generation, e = tryIt(() => r.dr.fire("x", "T", g));
    const told = r.told.join(), early = r.armed.length;
    r.at.t = 1200;
    r.dr.wake("x");
    f.ok(/not whole ms/.test(says(e instanceof mod.R.StepError ? e.cause : e)) && told === "x" && early === 0 && r.armed.join() === "x.T", `[${b}] a timer whose step reads ${bad} is owed, and armed at the next entry (${says(e)}; told ${told || "nothing"}; armed ${r.armed.join()})`);
  }
  // (and one whose expiry instant no safe integer holds, on a port with retention by age; not again at once, without end)
  {
    const r = make(backendOf(mod, b), 1, {}, { aged: { cli: { expiry: 9000, skew: 0 } } });
    send(r, "Go", "g1");
    r.armed.length = 0;
    r.at.t = Number.MAX_SAFE_INTEGER;
    const g = r.dr.payload("x")!.inst!.due[0]![1].generation, e = tryIt(() => r.dr.fire("x", "T", g)), early = r.armed.length;
    r.dr.wake("x");
    f.ok(/not a safe integer/.test(says(e)) && r.told.join() === "x" && early === 0 && r.armed.join() === "x.T", `[${b}] a timer whose step retention by age refuses for its clock is owed, and armed at the next entry, not by its own (${says(e)}; told ${r.told.join()}; ${early}, then ${r.armed.join()})`);
  }
  // (and one that went back: below the instance's last instant, T late)
  {
    const r = make(backendOf(mod, b), 1);
    send(r, "Go", "g1");
    r.at.t = 1300;
    send(r, "Ask", "q1");
    r.armed.length = 0;
    const g = r.dr.payload("x")!.inst!.due.find(([, s]) => nameOf(s) === "x.T")![1].generation;
    r.at.t = 1250;
    const e = tryIt(() => r.dr.fire("x", "T", g)), told = r.told.join(), early = r.armed.length, known = r.dr.isOwedError(e instanceof mod.R.StepError ? e.cause : e);
    r.at.t = 1400;
    r.dr.wake("x");
    f.ok(/clock went back/.test(says(e)) && known && told === "x" && early === 0 && r.armed.includes("x.T"), `[${b}] a timer whose step reads a clock that went back is owed, and armed at the next entry (${says(e)}; told ${told || "nothing"}; armed ${r.armed.join()})`);
  }
  // (nor a message's step, or a unit's: what the instance owes is given once the clock has passed)
  for (const msg of ["Beat", "Beat+Beat"]) {
    const r = make(backendOf(mod, b), 1);
    r.at.t = 1300;
    send(r, "Go", "g1");
    r.at.t = 1200;
    const e = tryIt(() => (msg === "Beat" ? send(r, msg, "b1") : r.dr.receiveUnit("x", "cli", [1, 2].map((k) => ({ msg: "Beat", values: [], id: `u${k}` })))));
    f.ok(/clock went back/.test(says(e)) && r.told.join() === "x" && r.dr.owing("x"), `[${b}] ${msg} at a clock that went back leaves its instance owed (${says(e)}; told ${r.told.join() || "nothing"}; owing ${r.dr.owing("x")})`);
  }
  // (nor a tick, which leaves the instant stored as it was)
  {
    const r = make(backendOf(mod, b), 1);
    r.at.t = 1300;
    send(r, "Go", "g1");
    const was = JSON.stringify(r.dr.payload("x"));
    r.at.t = 1200;
    const e = tryIt(() => r.dr.tick("x")), told = r.told.join(), owing = r.dr.owing("x"), next = tryIt(() => send(r, "Beat", "b1"));
    f.ok(/clock went back/.test(says(e)) && told === "x" && owing && JSON.stringify(r.dr.payload("x")) === was && /clock went back/.test(says(next)), `[${b}] a tick at a clock that went back is refused, as a step is: the instance is owed, and as it was (${says(e)}; told ${told || "nothing"}; owing ${owing}; then ${says(next)})`);
  }
  // the pause: a firing whose step is refused (an answer, or an error thrown), while the host's hook goes on throwing at
  // every hand-off: its end arms nothing (its timer would go off at once, and be refused again), and the instance goes on
  // owing; the next wake gives everything
  for (const loud of [false, true]) {
    let broken = true;
    const r: R = make(backendOf(mod, b), 1, { onViolation: () => { if (loud) throw new Error("the host's onViolation is down"); }, copies: () => { if (broken) throw new Error("the host's copies is down"); return true; } }, undefined, refusing);
    send(r, "Go", "g1");
    r.handed[0]!.done("unknown");
    r.at.t = 1100;
    tryIt(() => r.dr.wake("x"));
    const seen: string[] = [];
    for (let k = 0; k < 3; k++) {
      r.armed.length = 0;
      const g = r.dr.payload("x")!.inst!.due[0]![1].generation;
      tryIt(() => r.dr.fire("x", "T", g));
      seen.push(`${r.armed.length} ${r.dr.owing("x")}`);
      tryIt(() => r.dr.wake("x"));
      seen.push(`${r.armed.join()} ${r.dr.owing("x")}`);
    }
    broken = false;
    r.dr.wake("x");
    f.ok(seen.join() === "0 true,x.T true,0 true,x.T true,0 true,x.T true" && !r.dr.owing("x") && r.handed.length === 2, `[${b}] a firing refused${loud ? " by throwing" : ""} on an instance whose publisher the host goes on cutting: its timer is armed again by the next wake, not by its own end, and nothing is lost (${seen.join()}; owing ${r.dr.owing("x")}; ${r.handed.length} hand-offs)`);
  }
  // an entry that meets several errors loses none: each is the one thrown, or goes with it, whichever threw first (the
  // store, the clock, a callback of the host), wherever the entry ends; or a notice says it
  {
    const EIO = () => { throw new Error("EIO once"); }, down = (what: string) => { throw new Error(`${what} is down`); };
    const all = (e: unknown, seen = new Set<unknown>()): string[] => {
      if (e === undefined || seen.has(e)) return [];
      seen.add(e);
      const x = (typeof e === "object" && e !== null ? e : {}) as { cause?: unknown; hookError?: unknown; hostError?: unknown; errors?: unknown[] };
      return [says(e), ...[x.cause, x.hookError, x.hostError, ...(x.errors ?? [])].flatMap((y) => all(y, seen))];
    };
    let armed = 0; // (what the next schedule does: counted down)
    const cases: [string, string[], (o: (p?: Partial<DurT.DurableOptions>) => R) => unknown][] = [
      ["an ack that throws, then a check that cannot read", ["ack is down", "EIO once"], (o) => { const r = o(); return tryIt(() => r.dr.receive("x", "cli", "Go", [], { id: "g1", ack: () => { once(r, "read", EIO); down("ack"); } })); }],
      ["an ack that throws, then a store gone back, its report throwing", ["ack is down", "store breach on 'x'", "onStoreBreach is down"], (o) => { const r = o({ onStoreBreach: () => down("onStoreBreach") }); const old = r.st.read("x"); return tryIt(() => r.dr.receive("x", "cli", "Go", [], { id: "g1", ack: () => { once(r, "read", () => old); down("ack"); } })); }],
      ["a schedule that throws, then a publisher that cannot read", ["schedule is down", "EIO once"], (o) => { const r = o({ schedule: () => { once(r, "read", EIO); down("schedule"); } }); return tryIt(() => send(r, "Go", "g1")); }],
      ["a settlement that cannot commit, then an onUnknown that throws", ["onUnknown is down", "EIO once"], (o) => { const r = o({ onUnknown: () => down("onUnknown") }); send(r, "Go", "g1"); once(r, "commit", EIO); return tryIt(() => r.handed[0]!.done("taken", { store: "SV", generation: 2 })); }],
      ["a transport that throws, a check that cannot read, an onUnknown that throws", ["transport is down", "EIO once", "onUnknown is down"], (o) => { const r = o({ transport: () => { once(r, "read", EIO); down("transport"); }, onUnknown: () => down("onUnknown") }); return tryIt(() => send(r, "Go", "g1")); }],
      ["a schedule that takes a step and throws in a payment, whose second read then throws", ["schedule is down", "EIO once"], (o) => { const r = o({ schedule: () => { if (armed-- !== 1) return; send(r, "Beat", "n1"); once(r, "read", EIO); down("schedule"); } }); owed(r); armed = 1; return tryIt(() => r.dr.wake("x")); }],
      ["the same, whose second read finds an older state", ["schedule is down", "store breach on 'x'"], (o) => { const r = o({ schedule: () => { if (armed-- !== 1) return; send(r, "Beat", "n1"); once(r, "read", () => old); down("schedule"); } }); send(r, "Beat", "b0"); const old = r.st.read("x"); owed(r); armed = 1; return tryIt(() => r.dr.wake("x")); }],
      ["an entry taken in a callback, its own two errors thrown through it", ["ack is down", "EIO once"], (o) => { const r = o({ schedule: () => { if (armed-- !== 1) return; r.dr.receive("y", "cli", "Beat", [], { id: "y1", ack: () => { once(r, "read", EIO); down("ack"); } }); } }); owed(r); armed = 1; return tryIt(() => r.dr.wake("x")); }],
      ["the same, the entry with another error of its own", ["ack is down", "EIO once", "onBreach is down"], (o) => { const r = o({ onBreach: () => down("onBreach"), schedule: () => { if (armed-- !== 1) return; r.dr.receive("y", "cli", "Beat", [], { id: "y1", ack: () => { once(r, "read", EIO); down("ack"); } }); } }); send(r, "Go", "g0"); r.at.t = 1300; owed(r); armed = 1; return tryIt(() => r.dr.wake("x")); }],
      ["a late step with no onBreach, an ack, a schedule and a transport that throw", ["ack is down", "schedule is down", "transport is down"], (o) => { let on = false; const r = o({ onBreach: undefined, schedule: () => { if (on) down("schedule"); }, transport: () => { if (on) down("transport"); } }); send(r, "Ask", "b0"); r.at.t = 1300; on = true; return tryIt(() => r.dr.receive("x", "cli", "Go", [], { id: "g1", ack: () => down("ack") })); }],
      ["a StepError of the host's own, with a hookError, then a transport that throws", ["its own cause", "its own hook", "transport is down"], (o) => { const r = o({ transport: () => down("transport"), schedule: () => { const e = new mod.R.StepError([], new Error("its own cause")); e.hookFailed = true; e.hookError = new Error("its own hook"); throw e; } }); return tryIt(() => send(r, "Go", "g1")); }],
      ["a step refused by throwing, whose observation the store does not commit", ["onViolation is down", "EIO once"], (o) => { const r = o({ onViolation: () => down("onViolation") }); send(r, "Go", "g1"); r.at.t = 1300; once(r, "commit", EIO); return tryIt(() => send(r, "Bad", "x1")); }],
      ...(["Bad", "Nope", "Beat"] as const).map((msg): [string, string[], (o: (p?: Partial<DurT.DurableOptions>) => R) => unknown] => [`${msg === "Bad" ? "a step refused by throwing" : msg === "Nope" ? "a message the port does not have" : "a request of a stale run"}, whose payment finds a store breach`, [msg === "Bad" ? "onViolation is down" : msg === "Nope" ? "Nope" : "refused (R3)", "store breach on 'x'"], (o) => {
        const r = o({ onViolation: () => down("onViolation") });
        r.dr.receive("x", "cli", "Beat", [], { id: "b0", from: "SV", generation: 2 });
        const old = r.st.read("x");
        owed(r);
        once(r, "read", (real, a) => { once(r, "read", () => old); return real(...a); });
        return tryIt(() => r.dr.receive("x", "cli", msg, [], { id: "x1", ...(msg === "Beat" ? { from: "SV", generation: 1 } : {}) }));
      }]),
      ["a retry refused by a finding, whose payment finds a store breach", ["left the response horizon", "store breach on 'x'"], (o) => {
        const r = o({ horizon: 1 });
        send(r, "Go", "g1");
        const old = r.st.read("x");
        owed(r);
        once(r, "commit", (real, a) => { const v = real(...a); once(r, "read", (check, c) => { once(r, "read", () => old); return check(...c); }); return v; });
        return tryIt(() => r.dr.receive("x", "cli", "Go", [], { id: "g1", retry: true }));
      }],
      ["a restart that cannot read two instances", ["EIO of a", "EIO of b"], () => {
        const be = backendOf(mod, b), r1 = make(be, 1);
        for (const x of ["a", "b"]) send(r1, "Go", "g1", x);
        r1.dr.stop();
        const st = be.forRun() as unknown as Record<string, Op>, real = st.read!.bind(st), reads = new Map<unknown, number>();
        st.read = (x) => { reads.set(x, (reads.get(x) ?? 0) + 1); if (reads.get(x) === 2) throw new Error(`EIO of ${String(x)}`); return real(x); };
        return tryIt(() => { new mod.D.DurableRuntime(gen, { store: st as unknown as StoreT.Store, generation: 2, clock: () => 1000, transport: () => {}, onBreach: () => {} }).start(); });
      }],
    ];
    for (const [name, want, run] of cases) {
      armed = 0;
      const e = run((p) => make(backendOf(mod, b), 1, p)), got = all(e);
      f.ok(want.every((w) => got.filter((g) => g.includes(w)).length >= 1), `[${b}] ${name}: the host gets every error, ${want.join(", ")} (${got.join(" | ")})`);
    }
    // an entry that meets one error gives that one alone: nothing goes with it, itself and a StepError's cause included
    for (const how of ["an ack that throws", "an ack that throws at a late step, with no onBreach", "a step refused by throwing"]) {
      const late = how.includes("late"), r = make(backendOf(mod, b), 1, { ...(late ? { onBreach: undefined } : {}), onViolation: () => down("onViolation") });
      send(r, "Go", "g1");
      if (late) r.at.t = 1300;
      const e = tryIt(() => (how.startsWith("an ack") ? r.dr.receive("x", "cli", "Beat", [], { id: "b1", ack: () => down("ack") }) : send(r, "Bad", "x1"))) as RtT.StepError & { hostError?: unknown };
      f.ok(says(e).includes("is down") && e instanceof mod.R.StepError === late && !("hostError" in e) && !e.hookFailed && e.hookError === undefined, `[${b}] ${how}: one error, and nothing with it (${says(e)}; hostError ${says(e.hostError)}; hookError ${says(e.hookError)})`);
    }
    // (several that have nowhere to go: the notice names each)
    {
      let on = false;
      const r = make(backendOf(mod, b), 1, { schedule: () => { if (on) down("schedule"); }, transport: () => { if (on) down("transport"); } });
      on = true;
      const e = tryIt(() => r.dr.receive("x", "cli", "Go", [], { id: "g1", ack: () => { throw "a string"; } }));
      f.ok(e === "a string" && r.notes.some((m) => /schedule is down/.test(m) && /transport is down/.test(m)), `[${b}] the notice of an error that cannot hold two others names both (${says(e)}; ${r.notes.join("; ")})`);
    }
    // a StepError the host throws again, in an entry of another instance, is given what came with it there only
    for (const own of [false, true]) {
      const SE = new mod.R.StepError([], new Error("its cause"));
      if (own) { SE.hookFailed = true; SE.hookError = new Error("its own hook"); }
      let broken = true;
      const r = make(backendOf(mod, b), 1, { schedule: () => { throw SE; }, transport: () => { if (broken) down("transport"); } });
      const first = all(tryIt(() => send(r, "Go", "g1"))).length;
      broken = false;
      const again = all(tryIt(() => send(r, "Go", "g1", "y")));
      f.ok(first === (own ? 4 : 3) && again.length === first - 1 && !again.some((m) => /transport/.test(m)) && SE.hookFailed === own, `[${b}] a StepError${own ? " with a hookError of its own" : ""} thrown by two entries carries the other error of its own entry only (${first} errors; then ${again.join(" | ")})`);
    }
    // (also when what came with it was `undefined`, thrown by a callback)
    {
      const SE = new mod.R.StepError([], new Error("its cause"));
      let broken = true;
      const r = make(backendOf(mod, b), 1, { schedule: () => { throw SE; }, transport: () => { if (broken) throw undefined; } });
      tryIt(() => send(r, "Go", "g1"));
      const first = SE.hookFailed;
      broken = false;
      tryIt(() => send(r, "Go", "g1", "y"));
      f.ok(first && !SE.hookFailed, `[${b}] a StepError thrown by two entries, an \`undefined\` with it at the first only (hookFailed ${first}, then ${SE.hookFailed})`);
    }
    // (and one given both: the hookError of its own entry, the hostError of the entry it was thrown through)
    {
      const SE = new mod.R.StepError([], new Error("its cause")) as RtT.StepError & { hostError?: unknown };
      let which = "y", broken = true;
      const r = make(backendOf(mod, b), 1, { schedule: (s) => { if (s.entity === which) throw SE; }, transport: (h) => { if (broken) down(`transport of ${h.entity}`); } });
      tryIt(() => r.dr.receive("x", "cli", "Go", [], { id: "g1", ack: () => { send(r, "Go", "g1", "y"); } }));
      const first = `${says(SE.hookError)}, ${says(SE.hostError)}`;
      which = "z";
      broken = false;
      const e = tryIt(() => send(r, "Go", "g1", "z"));
      f.ok(first === "transport of y is down, transport of x is down" && e === SE && !SE.hookFailed && !("hostError" in SE), `[${b}] a StepError given a hookError and a hostError, thrown again by an entry with no other error, carries neither (${first}; then ${all(e).join(" | ")})`);
    }
    // an error object the host throws again and again carries only what came with it this time
    const DOWN = new Error("the host's onViolation is down");
    let bad = false;
    const r: R = make(backendOf(mod, b), 1, { onViolation: () => { throw DOWN; }, schedule: () => { if (bad) { bad = false; down("schedule"); } } });
    owed(r);
    bad = true;
    const first = all(tryIt(() => send(r, "Worse", "w1"))), second = all(tryIt(() => send(r, "Worse", "w2")));
    f.ok(first.some((m) => m === "schedule is down") && second[0] === DOWN.message && second.length === 1, `[${b}] an error object thrown by two entries carries the other error of its own entry only (${first.join(" | ")}; then ${second.join(" | ")})`);
    // (also inside the StepError of a step that found a breach too)
    {
      const r: R = make(backendOf(mod, b), 1, { onViolation: () => { throw DOWN; }, schedule: () => { if (bad) { bad = false; down("schedule"); } } });
      send(r, "Go", "g1", "y");
      owed(r);
      bad = true;
      const first = all(tryIt(() => send(r, "Bad", "w1")));
      r.at.t = 1300;
      const e = tryIt(() => send(r, "Bad", "w1", "y")), second = all(e);
      f.ok(first.includes("schedule is down") && e instanceof mod.R.StepError && e.cause === DOWN && !second.includes("schedule is down"), `[${b}] an error object thrown by two entries, the second time by a step that found a breach (${first.join(" | ")}; then ${second.join(" | ")})`);
    }
  }
  // the clock that fails in a step on another instance, taken by an external of a step on x, leaves that one owed, not x
  {
    const g = await generatedFor(mod, load(RATE_SVC, RATE_COMP), "owes-external"), got: string[] = [];
    for (const entry of ["Nop", "T", "T refused"]) {
      let down = false, on = false;
      const r: R = make(backendOf(mod, b), 1, { clock: () => { if (down) throw new Error("the clock is down"); return r.at.t; }, externals: { ok: () => {
        if (on) { on = false; down = true; tryIt(() => send(r, "Go", "g1", "y")); down = false; }
        return entry === "T refused";
      } } }, undefined, g);
      send(r, "Go", "g1");
      r.armed.length = 0;
      on = true;
      if (entry === "Nop") send(r, "Nop", "n1");
      else { r.at.t = 1100; r.dr.fire("x", "T", r.dr.payload("x")!.inst!.due[0]![1].generation); }
      got.push(`${entry}: told ${r.told.join()}, armed ${r.armed.join() || "none"}, owing ${r.dr.owing("x")} and ${r.dr.owing("y")}`);
    }
    f.ok(got.join("; ") === "Nop: told y, armed x.U, owing false and true; T: told y, armed x.U, owing false and true; T refused: told y, armed none, owing false and true", `[${b}] a clock that fails in a step on y taken from a step on x leaves y owed and not x (${got.join("; ")})`);
  }
  // a recovery whose transport answers at once: each settlement leaves the other queues to the publishers that go on (two
  // calls for each queue, not one for each pair), and nothing is lost by it, whatever ends one of them
  {
    const N = 6, qs = Array.from({ length: N }, (_v, k) => `q${k}`);
    const g = await generatedFor(mod, load(`
contract Front { message Go message More protocol { initial I  I ? Go -> I  I ? More -> I } }
contract Log { message Put queue 4 protocol { initial I  I ? Put -> I } }
service S {
  provides cli: Front
${qs.map((q) => `  requires ${q}: Log\n`).join("")}  faults { dup 9 on cli, ${qs.map((q) => `dup 9 on ${q}`).join(", ")} }
}
`, `
component C for S {
  on cli?Go { ${qs.map((q) => `send ${q}!Put`).join(" ")} }
  on cli?More { send q0!Put }
}
`), "owes-queues");
    for (const how of ["nothing", "the settlement", "a publisher", "a publisher, a unit taken next,", "a step"]) {
      const publisher = how.startsWith("a publisher");
      let on = false, calls = 0, cut = false;
      const be = backendOf(mod, b), hands: string[] = [];
      const r: R = make(be, 1, {
        copies: (q) => { if (on && q.port === "q0" && publisher && !cut) { cut = true; throw new Error("the host's copies is down"); } return false; },
        transport: (h) => {
          if (!on) { h.done("unknown"); return; }
          const q = h.queue.port, first = !hands.includes(q);
          hands.push(q);
          if (q === "q2" && first && how === "the settlement") once(r, "commit", () => { throw new Error("EIO once"); });
          if (q === "q3" && first && how === "a step") send(r, "More", "m1");
          // (q1, once a publisher was cut: refused, which settles nothing after an unknown attempt, and pays)
          h.done(q === "q1" && first && how === "a publisher" ? "lost" : "taken", { store: "SV", generation: 1 });
        },
      }, undefined, g);
      send(r, "Go", "g1");
      const dr = r.dr as unknown as { publishSteps: Op }, real = dr.publishSteps.bind(r.dr);
      dr.publishSteps = (...a) => { calls++; return real(...a); };
      r.dr.owe("x");
      r.told.length = 0;
      on = true;
      const e = tryIt(() => r.dr.wake("x")), left = openOf(be.now(), "x"), owing = r.dr.owing("x"), told = r.told.length, n = calls;
      f.ok(owing || !left || how === "the settlement" && told > 0, `[${b}] a recovery that ${how} cuts owes what it leaves (${left} units; told ${told}; ${says(e)})`);
      r.dr.wake("x");
      const want = how === "the settlement" ? "q0,q1,q2,q2,q3,q4,q5" : how === "a publisher" ? "q0,q1,q1,q2,q3,q4,q5" : how === "a step" ? "q0,q0,q1,q2,q3,q4,q5" : "q0,q1,q2,q3,q4,q5";
      f.ok(openOf(be.now(), "x") === 0 && !r.dr.owing("x") && [...hands].sort().join() === want && (how !== "nothing" || (n <= 2 * N && !left && !told)) && (how !== "a publisher" || (owing && told > 0)) && (!publisher || how === "a publisher" || (!left && !owing)),
        `[${b}] a recovery of ${N} queues whose transport answers at once, cut by ${how}: each unit handed once by ${n} publishers, ${2 * N} at most with nothing cut (handed ${hands.join()}; left ${left}, then ${openOf(be.now(), "x")}; owing ${owing}, then ${r.dr.owing("x")}; told ${told}; ${says(e)})`);
    }
  }
  // the error of a clock gone back says nothing of the runtime it is of (a host may write it out)
  {
    const r = make(backendOf(mod, b), 1);
    send(r, "Go", "g1");
    r.at.t = 900;
    const e = tryIt(() => send(r, "Beat", "b1"));
    f.ok(/clock went back/.test(says(e)) && JSON.stringify(e) === "{}", `[${b}] the error of a clock gone back holds no runtime a host would write out (${says(e)}; ${JSON.stringify(e)?.slice(0, 80)})`);
  }
  // a firing refused on an owed instance, its timer left to the wake, runs the settlements that waited for its window
  for (const loud of [false, true]) {
    let answer = false;
    const be = backendOf(mod, b), r: R = make(be, 1, { onViolation: () => { if (answer) r.handed[0]!.done("taken"); if (loud) throw new Error("the host's onViolation is down"); } }, undefined, refusing);
    send(r, "Go", "g1");
    r.at.t = 1100;
    r.dr.owe("x");
    answer = true;
    tryIt(() => r.dr.fire("x", "T", r.dr.payload("x")!.inst!.due[0]![1].generation));
    f.ok(openOf(be.now(), "x") === 0, `[${b}] a unit answered while a firing is refused${loud ? " by throwing" : ""} on an owed instance is settled at its end (${openOf(be.now(), "x")} open)`);
  }
  // 11.5: a unit held but from steps (the pause after an attempt with no known outcome) is handed by no wake, no payment, no
  // retry answered from the index and no refused step, and by a step taken, which ends the hold; one held from steps too, by none
  {
    const r = make(backendOf(mod, b), 1);
    const n: number[] = [], seen = (fn: () => unknown) => { tryIt(fn); n.push(r.handed.length); };
    send(r, "Go", "g1");
    const release = r.handed[0]!.hold(true);
    r.handed[0]!.done("unknown");
    seen(() => r.dr.wake("x"));
    seen(() => { r.dr.owe("x"); r.dr.wake("x"); });
    const owing = r.dr.owing("x");
    seen(() => { r.dr.owe("x"); return r.dr.receive("x", "cli", "Go", [], { id: "g1", retry: true }); });
    seen(() => send(r, "Bad", "x1"));
    seen(() => send(r, "Beat", "b1"));
    r.handed[1]?.done("unknown");
    seen(() => r.dr.wake("x"));
    r.handed[2]?.hold(true);
    r.handed[2]?.done("unknown");
    release();
    seen(() => r.dr.wake("x"));
    const last = r.handed.at(-1)!.hold();
    r.handed.at(-1)!.done("unknown");
    seen(() => send(r, "Beat", "b2"));
    last();
    seen(() => r.dr.wake("x"));
    // (each kind of step: a message, above; a unit; a timer; and none that is not taken: a unit refused, a request the
    // protocol rejects, one beyond `max`, a stale firing)
    const paused = (fn: () => unknown) => { r.handed.at(-1)!.hold(true); r.handed.at(-1)!.done("unknown"); seen(fn); };
    paused(() => r.dr.receiveUnit("x", "cli", [{ msg: "Beat", values: [], id: "b3" }], {}));
    paused(() => { r.at.t = 1100; r.dr.fire("x", "T", r.dr.payload("x")!.inst!.due[0]![1].generation); });
    paused(() => r.dr.receiveUnit("x", "cli", ["Go", "Bad"].map((msg, k) => ({ msg, values: [], id: `x2.${k}` })), {}));
    seen(() => r.dr.fire("x", "T", 999));
    const g = await generatedFor(mod, load(NEST_SVC, NEST_COMP), "nested"), q = make(backendOf(mod, b), 1, {}, undefined, g), outcomes: string[] = [];
    const goes = (port: string, msg: string, id: string, key?: string) => { outcomes.push(q.dr.receive("x", port, msg, [], { id, ...(key !== undefined ? { key } : {}) }).outcome); outcomes.push(String(q.handed.length)); };
    send(q, "Ask", "g1");
    q.handed[0]!.hold(true);
    q.handed[0]!.done("unknown");
    goes("cli", "Stop", "s1");
    goes("room", "Req", "k1", "#a");
    q.handed[1]?.hold(true);
    q.handed[1]?.done("unknown");
    goes("room", "Req", "k2", "#b");
    f.ok(outcomes.join() === "rejected,1,received,2,refused,2", `[${b}] a request the protocol rejects, or one beyond max, hands no unit in its pause (${outcomes.join()})`);
    f.ok(n.join() === "1,1,1,1,2,3,3,3,4,5,6,6,6" && !owing, `[${b}] a unit in its pause is handed again by a step taken alone, or once the pause ends (hand-offs ${n.join()}; owing ${owing})`);
  }
  // a publisher that a callback of the host (`copies`) cuts before its hand-off leaves its unit owed, whatever
  // entry ran it: the host is told, and the next wake hands it. One whose transport threw has handed it: `onUnknown` says so
  for (const how of ["a wake", "a step"] as const) {
    let broken = false;
    const r = make(backendOf(mod, b), 1, { copies: () => { if (broken) { broken = false; throw new Error("the host's hook is down"); } return true; } });
    send(r, "Go", "g1");
    r.handed[0]!.done("unknown");
    const n = r.handed.length;
    broken = true;
    const e = tryIt(() => (how === "a step" ? send(r, "Ask", "q1") : r.dr.wake("x"))), left = !broken && r.handed.filter((h) => h.queue.port === "log").length === n;
    const told = r.told.join(), owing = r.dr.owing("x");
    r.dr.wake("x");
    f.ok(/hook is down/.test(says(e)) && left && told === "x" && owing && !r.dr.owing("x") && r.handed.filter((h) => h.queue.port === "log").length === n + 1, `[${b}] a publisher cut by the host's hook at ${how}: the unit is owed, the host told, and it is handed at the next wake (${says(e)}; told ${told || "nothing"}; owing ${owing}, then ${r.dr.owing("x")}; ${r.handed.length} hand-offs)`);
  }
  // (and at the restart, whose publishers ask it of every unit an earlier run left)
  {
    const be = backendOf(mod, b), r1 = make(be, 1);
    send(r1, "Go", "g1");
    r1.dr.stop();
    let broken = true;
    const told: string[] = [], handed: string[] = [];
    const dr = new mod.D.DurableRuntime(gen, { store: be.forRun(), generation: 2, clock: () => 1000, transport: (h) => { handed.push(h.entity); }, onBreach: () => {}, onOwed: (x) => { told.push(x); }, copies: () => { if (broken) throw new Error("the host's copies is down"); return true; } });
    const e = tryIt(() => dr.start()), before = `${handed.length} ${told.join()} ${dr.owing("x")}`;
    broken = false;
    dr.wake("x");
    f.ok(/copies is down/.test(says(e)) && before === "0 x true" && handed.length === 1 && !dr.owing("x"), `[${b}] a publisher cut by the host's hook at the restart: the unit is owed, the host told, and it is handed at the next wake (${says(e)}; ${before}; then ${handed.length} handed, owing ${dr.owing("x")})`);
  }
  {
    const r = make(backendOf(mod, b), 1, { transport: () => { throw new Error("the host's transport is down"); } });
    tryIt(() => send(r, "Go", "g1"));
    f.ok(!r.told.length && !r.dr.owing("x"), `[${b}] a unit whose transport threw is left to the wake onUnknown asks for, not owed as well (${r.told.join()})`);
  }
  // an entry the host takes from a payment's callback does not end it: x owes what the payment has still to give
  {
    let on = false;
    const seen: string[] = [];
    const r: R = make(backendOf(mod, b), 1, { schedule: (s) => { r.armed.push(nameOf(s)); if (on) { on = false; send(r, "Ask", "n1"); seen.push(`${r.dr.owing("x")} with ${r.armed.join()}`); } } });
    send(r, "Go", "g1");
    send(r, "Ask", "q0");
    owed(r);
    on = true;
    r.dr.wake("x");
    f.ok(seen.length === 1 && seen[0]!.startsWith("true") && !r.dr.owing("x"), `[${b}] an instance goes on owing while its payment runs, a step taken from it included (${seen.join()}; at the end ${r.dr.owing("x")})`);
  }
  // a retry from the index whose ack wakes the owed instance: a wake nested in a window hands no copy, and the entry's end does
  {
    const r = make(backendOf(mod, b), 1);
    send(r, "Go", "g1");
    r.handed[0]!.done("unknown");
    once(r, "read", () => { throw new Error("EIO once"); });
    tryIt(() => r.dr.wake("x"));
    const n = r.handed.length;
    r.dr.receive("x", "cli", "Go", [], { id: "g1", retry: true, ack: () => { r.dr.wake("x"); } });
    f.ok(r.handed.length === n + 1 && !r.dr.owing("x"), `[${b}] a wake nested in a step's window on an owed instance keeps the mark, and the step's end hands the unit (${r.handed.length - n} handed, 1 expected; owing ${r.dr.owing("x")})`);
  }
  // the payment checks again the state it reads after a step the host took from its schedule
  {
    let on = false, old: unknown;
    const r: R = make(backendOf(mod, b), 1, { schedule: (s) => { r.armed.push(nameOf(s)); if (on && nameOf(s) === "x.T") { on = false; send(r, "Beat", "b9"); (r.st as unknown as Record<string, Op>).read = () => old; } } });
    send(r, "Go", "g1");
    send(r, "Ask", "g2");
    old = r.st.read("x");
    owed(r);
    on = true;
    const e = tryIt(() => r.dr.wake("x"));
    f.ok(r.dr.quarantined("x") && !r.armed.includes("x.Gone"), `[${b}] a store that gives an older state after a step taken in the payment: quarantined, and no other timer armed (${says(e)}; ${r.armed.join()})`);
  }
  // a settlement that leaves its unit unknown on an owed instance: an error of the host in its payment is thrown, and an
  // onUnknown that throws does not cut the payment
  for (const which of ["schedule", "onUnknown"] as const) {
    let broken = false;
    const r: R = make(backendOf(mod, b), 1, { schedule: (s) => { if (broken && which === "schedule") { broken = false; throw new Error("the host's schedule is down"); } r.armed.push(nameOf(s)); }, onUnknown: () => { if (broken && which === "onUnknown") { broken = false; throw new Error("the host's onUnknown is down"); } } });
    send(r, "Go", "g0");
    r.handed[0]!.done("unknown");
    r.dr.wake("x");
    owed(r);
    broken = true;
    const e = tryIt(() => r.handed[1]!.done("lost"));
    f.ok(!broken && says(e).includes(`${which} is down`) && (which === "schedule" || r.armed.join() === "x.T"), `[${b}] a loss that settles nothing on an owed instance, the host's ${which} throwing: that error is thrown, and the payment made (${says(e)}; armed ${r.armed.join()})`);
  }
  // a tick that commits a breach, with no onBreach, on an owed instance whose schedule throws: a StepError with the breach
  // and its id; and a tick refused by its handler keeps the error of the schedule
  {
    let broken = false;
    const r: R = make(backendOf(mod, b), 1, { onBreach: undefined, schedule: () => { if (broken) { broken = false; throw new Error("the host's schedule is down"); } } });
    send(r, "Go", "g1");
    r.at.t = 1050;
    once(r, "read", () => { throw new Error("EIO once"); });
    tryIt(() => r.dr.wake("x"));
    r.at.t = 1300;
    broken = true;
    const e = tryIt(() => r.dr.tick("x"));
    f.ok(e instanceof mod.R.StepError && typeof e.id === "string" && e.breach.length > 0, `[${b}] a tick that commits a breach, with no onBreach, whose payment meets an error of the host: a StepError with the breach's id (${says(e)}; ${(e as { id?: string }).id})`);
  }
  // a loss that settles its unit on an owed instance pays, as any answer that settles
  {
    const r = make(backendOf(mod, b), 1);
    send(r, "Go", "g1");
    owed(r);
    r.handed[0]!.done("lost");
    f.ok(r.armed.join() === "x.T" && !r.dr.owing("x"), `[${b}] a loss that settles its unit on an owed instance pays (armed ${r.armed.join()}; owing ${r.dr.owing("x")})`);
  }
  // the host is not told of a quarantined instance, on which nothing is done
  {
    const r = make(backendOf(mod, b), 1);
    send(r, "Go", "g1");
    const old = r.st.read("x");
    send(r, "Go", "g2");
    (r.st as unknown as Record<string, Op>).read = () => old;
    tryIt(() => r.dr.wake("x"));
    r.told.length = 0;
    r.dr.owe("x");
    f.ok(r.dr.quarantined("x") && !r.told.length, `[${b}] the host is not told that a quarantined instance is owed (${r.told.join()})`);
  }
  // onOwed: one that throws hides no error of the store and no answer; the host is not told of a stopped run's instance,
  // on which nothing can be done; a store that throws what is no object is a store's error all the same
  {
    const r = make(backendOf(mod, b), 1, { onOwed: () => { throw new Error("the host's onOwed is down"); } });
    once(r, "read", () => { throw new Error("EIO once"); });
    const e = tryIt(() => r.dr.wake("x"));
    f.ok(/EIO once/.test(says(e)), `[${b}] an onOwed that throws does not hide the store's error (${says(e)})`);
    const q = make(backendOf(mod, b), 1);
    q.dr.stop();
    q.dr.owe("x");
    f.ok(!q.told.length && q.dr.owing("x"), `[${b}] the host is not told that an instance of a stopped run is owed (${q.told.join()})`);
    const p = make(backendOf(mod, b), 1);
    once(p, "read", () => { throw "EIO"; });
    const e2 = tryIt(() => p.dr.wake("x"));
    f.ok(e2 === "EIO" && p.dr.isOwedError(e2) && !p.dr.isOwedError("EROFS") && !p.dr.isOwedError(new Error("EIO")), `[${b}] an error of the store that is no object is known as the store's (${says(e2)})`);
  }
}
const firstDiff = (a: string, b: string): string => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return i === a.length && i === b.length ? "the same" : `${a.slice(Math.max(0, i - 60), i + 160)} <> ${b.slice(Math.max(0, i - 60), i + 160)}`; };

// ---------------------------------------------------------------------------------------------------------------
// The gate nested (durable-proof.md 3.9), rules O and H as one: seeded random runs of three instances, in which every callback
// of the host takes entries of its own on any of them (three deep at most) and lets their errors through or not, while the store,
// the clock and the callbacks throw at random. The host does its one duty (a wake for each it was asked for) and nothing else.
// Judged by what the test itself saw: (a) once the wakes asked for have run and nothing more fails, nothing is owed, each
// unit is settled or in flight, each timer due is armed and each breach reported; (b) an entry gives every error it met, with
// all that came with it, in what it throws (or a notice, when that can hold none), and none it did not meet; (c) a unit in
// its pause is handed by a step taken alone, once.

const NEST_SVC = `
contract Front {
  message Go
  message Nop
  message Ask
  message Bad
  message End
  message Open
  message Stop
  message Out
  protocol { initial I  I ? Go -> I  I ? Nop -> I  I ? Ask -> I  I ? Bad -> I  I ? End -> I  I ? Open -> J  I ! Out -> I  J ? Go -> J  J ? Nop -> J  J ? Bad -> J  J ? End -> J  J ? Stop -> I  J ! Out -> J }
}
contract Room {
  key k: opaque
  message Req
  message Ok
  queue 2
  protocol { initial I  I ? Req -> B  B ! Ok -> I }
}
contract Log {
  message Put
  queue 64
  protocol { initial I  I ? Put -> I }
}
contract Bank {
  key exchange
  message Req
  message Gone
  protocol { initial I  I ? Req -> W  W after 60ms ! Gone -> E }
}
service S {
  external ok(): bool
  provides cli: Front
  provides room: Room max 1
  requires log: Log
  requires aud: Log
  requires bank: Bank
  time { timer lag 10ms }
  property quiet: after cli?Go until cli?End: never cli!Out
  faults { dup 99 on cli, dup 1 on log, dup 99 on aud, dup 99 on bank }
}
`;
const NEST_COMP = `
component C for S {
  timer T
  timer U
  on cli?Go { start T after 60ms send log!Put send aud!Put }
  on cli?Nop { start U after 60ms if ok() { send log!Put } }
  on cli?Ask { send bank!Req }
  on cli?Bad { send cli!Out }
  on cli?End { cancel T }
  on cli?Open { }
  on cli?Stop { }
  on room[c]?Req { }
  on bank?Gone { send aud!Put }
  on T { if ok() { send cli!Out } else { start U after 60ms send log!Put } }
  on U { }
}
`;
/** the callbacks of the host, each of which takes entries and throws */
const NEST_CALLS = ["ack", "external", "clock", "schedule", "unschedule", "transport", "copies", "outside", "onBreach", "onViolation", "onUnknown", "onDeferred", "onOwed", "onNotice", "onStoreBreach"] as const;
type NestCall = typeof NEST_CALLS[number];
/** an entry going on, by the test's account of it */
interface NestFrame {
  x: string;
  what: string;
  /** (b): the errors met, each with all that came with it; those of the entries taken within it, too; the notices given */
  met: unknown[];
  seen: Set<unknown>;
  /** what came with each error an entry within it gave: caught by the callback, it is nothing to this one, unless this one
   *  meets the same object again (whether that was let through or thrown anew, no runtime can tell: it gives the whole) */
  brought: Map<unknown, unknown[]>;
  notes: string[];
  /** whether the store or the clock failed in it */
  cut: boolean;
  /** whether it found a store breach on its own instance */
  breach: boolean;
  /** (c): whether its step was taken, and the queues it has handed since */
  committed: boolean;
  taken: boolean;
  used: Set<string>;
}
let nestedReport = "";

async function gateNested(mod: Mod, f: Fails, b: Backend): Promise<void> {
  const gen = await generatedFor(mod, load(NEST_SVC, NEST_COMP), "nested");
  const SEEDS = (quick ? 1 : 10) * (b === "memory" ? 320 : 60), XS = ["x", "y", "z"];
  const tally = { entries: 0, errors: 0, deepest: 0, paused: 0, bySteps: 0, wakes: 0, quarantined: 0, stopped: 0 }, nestedAt = new Map<string, number>(), through = new Map<string, number>(), threw = new Map<string, number>();
  const bump = (m: Map<string, number>, k: string) => { m.set(k, (m.get(k) ?? 0) + 1); };
  /** an error and all that it carries */
  const tree = (e: unknown, out: unknown[] = []): unknown[] => {
    if (out.includes(e)) return out;
    if (!(e instanceof mod.D.SeveralErrors)) out.push(e);
    else { e.errors.forEach((k) => tree(k, out)); return out; }
    if (typeof e !== "object" || e === null) return out;
    const o = e as { cause?: unknown; hookError?: unknown; hookFailed?: boolean; hostError?: unknown };
    for (const k of [o.cause, o.hookError, o.hostError]) if (k !== undefined) tree(k, out);
    return out;
  };
  const text = (e: unknown) => (e instanceof Error ? e.message : String(e));
  /** the callbacks seen too seldom to take entries, to let an error through and to throw */
  const thin = () => NEST_CALLS.filter((c) => (nestedAt.get(c) ?? 0) < 2 || (threw.get(c) ?? 0) < 1 || (through.get(c) ?? 0) < 1);
  // (a run after the last is for one of these, until there is none)
  let more = 0;
  for (let s = 0; (s < SEEDS || (more < 200 && thin().length)) && !f.full; s++) {
    const scarce = s < SEEDS ? undefined : (more++, thin()[more % thin().length]);
    const rnd = seeded(0xe57ed + s), chance = (p: number) => rnd() < p, pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
    // what this run is like: how often each callback, the store and the clock fail, and the callbacks take entries
    const level = () => pick([0, 0, 0.05, 0.3]), fails = Object.fromEntries(NEST_CALLS.map((c) => [c, c === "clock" ? pick([0, 0, 0.01, 0.05]) : level()])) as Record<NestCall, number>;
    // (`outside` is the one called while its entry holds the window, whose errors cut the entry before any step)
    const focus = scarce ?? (chance(0.25) ? "outside" : chance(0.5) ? pick(NEST_CALLS) : undefined), storeFails = pick([0, 0.02, 0.1]), within = pick([0.02, 0.1, 0.3]), nests = pick([0.05, 0.15, 0.4]), lets = focus ? 0.9 : pick([0.3, 0.9]), goesBack = pick([0, 0, 0, 0.02]), stops = pick([0, 0, 0, 0, 0.02]), shares = pick([0, 0.5]);
    const be = backendOf(mod, b), log: string[] = [], stack: NestFrame[] = [], bad: string[] = [];
    const fail = (what: string) => { if (bad.length < 3) bad.push(what); };
    let quiet = true, run = 1, t = 1000, ids = 0, errors = 0, budget = 0, raw: StoreT.Store;
    // (what the test did to this run: the instances whose store it took back, and whether it stopped it)
    const own = new Set<unknown>(), shared = new Map<string, unknown>(), back = new Set<string>();
    let stopped = false;
    const top = () => stack.at(-1);
    /** (b): an error the entry going on meets */
    const meets = (...es: unknown[]) => { const fr = top(); if (fr) for (const k of es) { fr.met.push(k); fr.seen.add(k); } };
    const makes = (where: string): unknown => {
      // (one the host makes once and throws each time, or a new one; an error, or what can hold no other)
      const says = `${where} is down (${++errors})`, kind = rnd();
      const e = shared.get(where) ?? (kind < 0.05 ? says : kind < 0.08 ? Object.freeze(new Error(says)) : kind < 0.11 ? Object.freeze(new mod.R.StepError([], new Error(says))) : new Error(says));
      if (chance(shares)) shared.set(where, e);
      own.add(e);
      tally.errors++;
      return e;
    };
    const timers = new Map<string, RtT.Scheduled>(), spent = new Set<string>(), reported = new Set<string>(), owed = new Set<string>(), sent: { x: string; id: string; msg: string }[] = [];
    const live = new Set<DurT.HandOff>(), waits = new Map<string, { x: string; release: () => void }>(), pauses = new Map<string, { keys: string[]; steps: boolean }>();
    const timerOf = (q: RtT.Scheduled) => `${q.entity}.${"timer" in q ? q.timer : `${q.port}.${q.msg}`}.${JSON.stringify(q.key ?? null)}`, armingOf = (q: RtT.Scheduled) => `${timerOf(q)} ${q.generation} at ${q.at}`;
    const queueOf = (h: DurT.HandOff) => JSON.stringify([h.entity, h.queue]);
    let dr!: DurT.DurableRuntime;
    /** an entry, judged as it ends */
    const enter = (x: string, what: string, go: () => { outcome: string } | undefined): { fr: NestFrame; outcome?: string; thrown?: { e: unknown } } => {
      const fr: NestFrame = { x, what, met: [], seen: new Set(), brought: new Map(), notes: [], cut: false, breach: false, committed: false, taken: false, used: new Set() };
      const depth = stack.push(fr);
      tally.entries++;
      tally.deepest = Math.max(tally.deepest, depth);
      log.push(`${"  ".repeat(depth)}${what}`);
      let r: { outcome: string } | undefined, thrown: { e: unknown } | undefined;
      try { r = go(); } catch (e) { thrown = { e }; }
      stack.pop();
      log.push(`${"  ".repeat(depth)}= ${thrown ? tree(thrown.e).map(text).join(" + ") : r?.outcome ?? "done"}`);
      const has = thrown ? tree(thrown.e) : [];
      const lost = [...new Set(fr.met)].filter((e) => !has.includes(e) && !fr.notes.some((n) => n.includes(text(e))));
      if (lost.length) fail(`(b) ${what} met ${lost.map(text).join(" and ")}, and gave ${thrown ? has.map(text).join(" + ") : "no error"}`);
      for (const e of fr.seen) for (const m of fr.brought.get(e) ?? []) fr.seen.add(m);
      const stale = has.filter((e) => own.has(e) && !fr.seen.has(e));
      if (stale.length) fail(`(b) ${what} gave ${stale.map(text).join(" and ")}, which it did not meet`);
      if (fr.breach && !has.some((e) => e instanceof mod.D.StoreBreach && e.entity === x)) fail(`(b) ${what} found a store breach on ${x}, and gave ${thrown ? has.map(text).join(" + ") : "no error"}`);
      const over = top()?.brought;
      if (over) for (const [e, with_] of [...fr.brought, ...has.map((e) => [e, tree(e)] as const)]) over.set(e, [...new Set([...over.get(e) ?? [], ...with_])]);
      return { fr, ...(r ? { outcome: r.outcome } : {}), ...(thrown ? { thrown } : {}) };
    };
    const receive = (x: string, msg: string, id: string, retry = false, port = "cli", key?: string) => enter(x, `${port}?${msg} ${id} on ${x}${retry ? " again" : ""}`, () => {
      const fr = top()!;
      return dr.receive(x, port, msg, [], { id, ...(retry ? { retry } : {}), ...(key !== undefined ? { key } : {}), ack: (d) => { fr.taken = fr.committed && ["received", "replayed", "discarded"].includes(d.outcome); calls("ack"); } });
    });
    const fire = (name: string) => {
      const q = timers.get(name)!, x = q.entity;
      timers.delete(name);
      const r = enter(x, `${armingOf(q)} goes off`, () => ("timer" in q ? dr.fire(x, q.timer, q.generation, q.key) : dr.timeout(x, q.port, q.msg, q.generation, q.key)));
      // (refused for the window of another entry on x: the host tries it again; refused for what its step is, or by an error
      // of the host: the timer is spent; cut by the store or the clock: it is still the host's due)
      if ((r.thrown?.e as { code?: string } | undefined)?.code === "runtime.reentrant_delivery" && !r.fr.committed) { if (!timers.has(name)) timers.set(name, q); return r; }
      if (!r.fr.cut && !r.fr.taken) spent.add(armingOf(q));
      return r;
    };
    const wake = (x: string, why: string) => { tally.wakes++; return enter(x, `wake ${x} (${why})`, () => { dr.wake(x); return undefined; }); };
    /** a wake the host was asked for: the mark's, or a queue's, whose pause ends; later: once no
     *  entry on the instance is going on */
    const busy = (x: string) => stack.some((e) => e.x === x || e.x === "");
    const duty = (): (() => ReturnType<typeof wake>)[] => [
      ...[...owed].filter((x) => !busy(x)).map((x) => () => { owed.delete(x); return wake(x, "owed"); }),
      ...[...waits].filter(([, w]) => !busy(w.x)).map(([q, w]) => () => { waits.delete(q); pauses.delete(q); w.release(); return wake(w.x, "the pause ends"); }),
    ];
    /** an entry of the host's choice */
    const entry = (): ReturnType<typeof wake> => {
      const x = pick(XS), n = rnd(), due = [...timers].filter(([, q]) => q.at <= t).map(([name]) => name), asked = duty();
      // (an answer comes, at times, while an entry on its own instance is going on: it waits for the window)
      const held = [...live].filter((h) => busy(h.entity)), early = held.length > 0 && chance(0.4), flying = [...live];
      if (chance(0.3)) t += pick([20, 60, 100]);
      if (early) { const h = pick(held); return enter(h.entity, `an answer for ${h.queue.port} of ${h.entity}`, () => { answer(h); return undefined; }); }
      if (n < 0.12 && due.length) return fire(pick(due));
      if (n < 0.3 && asked.length) return pick(asked)();
      if (n < 0.5 && flying.length) { const h = pick(flying); return enter(h.entity, `an answer for ${h.queue.port} of ${h.entity}`, () => { answer(h); return undefined; }); }
      if (n < 0.55) return enter(x, `tick ${x}`, () => { dr.tick(x); return undefined; });
      if (n < 0.6 && sent.length) { const m = pick(sent); return receive(m.x, m.msg, m.id, true); }
      if (n < 0.65) return receive(x, "Req", `m${++ids}`, false, "room", pick(["#a", "#b"]));
      const id = `m${++ids}`, msg = pick(["Go", "Go", "Nop", "Nop", "Ask", "Bad", "End", "Open", "Stop", "Nope"]);
      if (n < 0.75) return enter(x, `unit ${msg}+Nop ${id} on ${x}`, () => { const fr = top()!; return dr.receiveUnit(x, "cli", [msg, "Nop"].map((m, k) => ({ msg: m, values: [], id: `${id}.${k}` })), { ack: (a) => { fr.taken = fr.committed && a.outcome === "taken"; calls("ack"); } }); });
      sent.push({ x, id, msg });
      return receive(x, msg, id);
    };
    /** the error of an entry as a callback lets it through: itself, or its cause alone, or in another */
    const letsOut = (e: unknown): unknown => {
      const cause = (e as { cause?: unknown } | null)?.cause, n = rnd();
      return n < 0.15 && cause !== undefined ? cause : n > 0.9 ? new Error("a host's own words", { cause: e }) : e;
    };
    /** a callback of the host: it may take entries, let the error of one through, and throw one of its own */
    const calls = (c: NestCall, note = true) => {
      if (quiet || budget <= 0) return;
      const often = c === focus ? 0.8 : focus ? nests / 2 : nests;
      for (let k = 0; k < 3 && budget > 0 && stack.length < 4 && chance(c === "clock" ? often / 8 : often); k++) {
        budget--;
        bump(nestedAt, c);
        const r = entry();
        if (!r.thrown || !chance(lets)) continue;
        const e = letsOut(r.thrown.e);
        bump(through, c);
        log.push(`${"  ".repeat(stack.length)}  (${c} lets it through${e === r.thrown.e ? "" : `, as ${text(e)}`})`);
        // (an entry may give what the callback let through, and what came with that, and nothing one it caught has met)
        for (const m of [...tree(r.thrown.e), ...tree(e)]) top()?.seen.add(m);
        if (note) meets(...tree(e));
        throw e;
      }
      if (chance(stops) && dr.isStarted && !dr.isStopped) { log.push(`${"  ".repeat(stack.length)}  (${c} stops the run)`); tally.stopped++; stopped = true; dr.stop(); }
      if (!chance(fails[c])) return;
      const e = makes(`the host's ${c}`);
      bump(threw, c);
      log.push(`${"  ".repeat(stack.length)}  (${text(e)})`);
      if (note) meets(e); else top()?.seen.add(e);
      throw e;
    };
    const answer = (h: DurT.HandOff) => {
      live.delete(h);
      const how = pick(["taken", "taken", "lost", "unknown", "unknown", "deferred"] as const);
      log.push(`${"  ".repeat(stack.length)}  (${h.queue.port} of ${h.entity}: ${how})`);
      h.done(how, { store: "SV", generation: chance(0.1) ? 1 : 2 });
    };
    /** the unit stays in flight: one wake of its queue is to come, until which it is held */
    const waitsFor = (h: DurT.HandOff, steps: boolean, release: () => void) => {
      const q = queueOf(h);
      waits.get(q)?.release();
      waits.set(q, { x: h.entity, release });
      if ([...live].some((l) => l.keys.some((k) => h.keys.includes(k)))) return; // (handed again meanwhile)
      pauses.set(q, { keys: h.keys, steps });
      tally.paused++;
    };
    const make = (g: number) => {
      for (const s of [timers, live, waits, pauses, reported, owed, spent, back]) s.clear();
      stopped = false;
      raw = be.forRun();
      const olds = new Map<string, unknown>();
      const st = new Proxy(raw, { get: (o, k) => {
        const v = (o as unknown as Record<PropertyKey, unknown>)[k];
        if (typeof v !== "function") return v;
        return (...a: unknown[]) => {
          const fr = top();
          if (!quiet && fr && dr.isStarted && ["read", "commit", "stops"].includes(String(k)) && chance(stack.length > 1 ? within : storeFails)) {
            const e = makes(`the store's ${String(k)}`);
            fr.cut = true;
            log.push(`${"  ".repeat(stack.length)}  (${text(e)})`);
            meets(e);
            throw e;
          }
          const r = (v as (...z: unknown[]) => unknown).apply(o, a);
          if (k !== "read") return r;
          const x = String(a[0]), old = olds.get(x);
          if (!old) olds.set(x, r);
          else if (!quiet && fr && dr.isStarted && chance(goesBack)) { back.add(x); log.push(`${"  ".repeat(stack.length)}  (the store of ${x} goes back)`); return { ...(old as object), F: (r as { F: number }).F }; }
          return r;
        };
      } });
      dr = new mod.D.DurableRuntime(gen, {
        store: st, generation: g, horizon: s % 3 ? 64 : 2,
        externals: Object.freeze({ ok: () => { calls("external"); return chance(0.4); } }),
        clock: () => { const fr = top(); if (!quiet && dr.isStarted) try { calls("clock"); if (chance(fails.clock / 4)) { if (fr) fr.cut = true; return NaN; } } catch (e) { if (fr) fr.cut = true; throw e; } return t; },
        schedule: (q) => {
          if (dr.isStopped) fail(`(a) ${armingOf(q)} armed by a run that has stopped`);
          timers.set(timerOf(q), q);
          try { calls("schedule"); } catch (e) { spent.add(armingOf(q)); if (timers.get(timerOf(q)) === q) timers.delete(timerOf(q)); throw e; }
        },
        unschedule: (q) => { if (timers.get(timerOf(q))?.generation === q.generation) timers.delete(timerOf(q)); calls("unschedule"); },
        transport: (h) => {
          const q = queueOf(h), p = pauses.get(q), fr = top()!;
          if (dr.isStopped) fail(`(a) a unit of ${q} handed by a run that has stopped`);
          log.push(`${"  ".repeat(stack.length)}  (${h.queue.port} of ${h.entity} handed: ${h.messages.map((m) => m.id).join("+")})`);
          if ([...live].some((l) => l.keys.some((k) => h.keys.includes(k)))) fail(`(c) a unit of ${q} handed while in flight`);
          if (p) {
            pauses.delete(q);
            if (p.keys.some((k) => h.keys.includes(k))) {
              const by = p.steps ? [...stack].reverse().find((e) => e.x === h.entity && e.taken && !e.used.has(q)) : undefined;
              if (by) { by.used.add(q); tally.bySteps++; } else fail(`(c) a unit of ${q} handed in its pause in ${stack.map((e) => `${e.what}${e.taken ? " (taken)" : ""}`).join(", within it ")}`);
            }
          } else if (fr.x === h.entity) fr.used.add(q);
          live.add(h);
          const at = quiet ? 9 : rnd();
          if (at < 0.25) answer(h);
          try { calls("transport"); } catch (e) { live.delete(h); throw e; }
          if (at >= 0.25 && at < 0.4 && live.has(h)) answer(h);
        },
        copies: () => { calls("copies"); return chance(0.6); },
        outside: () => { calls("outside"); return true; },
        onBreach: (_x, _b, _d, id) => { if (id !== undefined) { if (reported.has(id)) fail(`a breach reported twice (${id})`); reported.add(id); } calls("onBreach"); },
        onViolation: (_x, v) => { top()?.notes.push(v.message ?? v.kind); calls("onViolation"); },
        onUnknown: (_x, h) => { const steps = chance(0.8); waitsFor(h, steps, h.hold(steps)); calls("onUnknown"); },
        onDeferred: (_x, h, release) => { waitsFor(h, false, release); try { calls("onDeferred"); } catch (e) { pauses.delete(queueOf(h)); throw e; } },
        onOwed: (x) => { owed.add(x); calls("onOwed", false); },
        onNotice: (n) => { top()?.notes.push(n); calls("onNotice", false); },
        onStoreBreach: (x, r) => { tally.quarantined++; top()?.notes.push(JSON.stringify(r.named)); log.push(`${"  ".repeat(stack.length)}  (${x} quarantined)`); if (!back.has(x)) fail(`(a) ${x} is quarantined, and its store never went back (${r.failed.join("; ")})`); if (top()?.x === x) top()!.breach = true; calls("onStoreBreach"); },
        observe: (e) => { const fr = top(); if (e.t === "commit" && e.result === "ok" && fr && e.x === fr.x) { fr.committed = true; if (e.T.commit.step === "timer") fr.taken = true; } },
      });
    };
    // an earlier run leaves units in flight and timers armed; it stopped, or it crashed
    make(1);
    dr.start();
    for (const x of XS) { receive(x, pick(["Go", "Ask"]), `m${++ids}`); if (chance(0.5)) receive(x, "Go", `m${++ids}`); }
    if (chance(0.5)) dr.stop();
    make(++run);
    for (let round = 0; round < 5 && !bad.length; round++) {
      // ---- the entries, with what fails
      const from = log.length;
      quiet = false;
      budget = 10;
      if (!round) enter("", "the restart", () => { dr.start(); return undefined; });
      // (few entries, at times: a later one gives what one before it left, and hides that it left it)
      for (let k = pick([1, 1, 2, 4]); k > 0 && !bad.length; k--) entry();
      // ---- nothing fails any more: the wakes the host was asked for, and no other entry
      quiet = true;
      if (dr.isStopped && !stopped) fail("(a) the run stopped, and no callback stopped it");
      // (a run that stopped, wherever it did, leaves all that it owed to the next)
      if (dr.isStopped && !bad.length) { make(++run); enter("", "the restart", () => { dr.start(); return undefined; }); }
      for (let k = 0; k < 60 && !bad.length; k++) { const next = duty()[0]; if (!next) break; next(); }
      if (!bad.length && duty().length) fail("(a) the wakes asked for do not end");
      for (const x of XS) {
        if (dr.quarantined(x) || bad.length) continue;
        const D = raw!.read(x), P = mod.D.payloadOf(D.state);
        if (dr.owing(x)) fail(`(a) ${x} is still owing`);
        for (const [, q] of P?.inst?.due ?? []) if (!spent.has(armingOf(q)) && ![...timers.values()].some((a) => armingOf(a) === armingOf(q))) fail(`(a) ${armingOf(q)} is not armed`);
        for (const br of P?.breaches ?? []) if (!reported.has(br.id)) fail(`(a) a breach of ${x} is not reported`);
        const heads = new Set<string>();
        for (const l of (D.state?.man.live ?? []).filter((e) => e.kind === "outbox" && e.status === "unsettled").sort((p, q) => { const [m, n] = [p, q].map((e) => D.records.get(e.key) as { v: number; j: number }); return m!.v - n!.v || m!.j - n!.j; })) {
          const q = JSON.stringify([x, (D.records.get(l.key) as { queue: unknown }).queue]);
          if (heads.has(q)) continue;
          heads.add(q);
          if (![...live].some((h) => h.keys.includes(l.key))) fail(`(a) the unit of ${q} is neither settled nor in flight`);
        }
      }
      f.ok(!bad.length, `[${b}] seed ${s}, round ${round}: ${bad.join("; ")}\n${log.slice(from).map((l) => `           ${l}`).join("\n")}`);
    }
  }
  if (f.list.length) return;
  f.ok(!thin().length, `[${b}] every callback of the host took entries, let an error through and threw (too seldom: ${thin().map((c) => `${c} ${nestedAt.get(c) ?? 0}, ${through.get(c) ?? 0}, ${threw.get(c) ?? 0}`).join("; ")})`);
  f.ok(tally.deepest === 4 && tally.paused > 100 && tally.bySteps > 10 && tally.quarantined > 1 && tally.stopped > (b === "memory" ? 3 : 0), `[${b}] the runs reach what they are for (${JSON.stringify(tally)})`);
  nestedReport = `${b === "engine" ? `${nestedReport}; ` : ""}${b}: ${SEEDS} seeds, ${tally.entries} entries, ${[...nestedAt.values()].reduce((m, n) => m + n, 0)} of them from callbacks, ${tally.errors} errors, ${tally.paused} pauses, ${tally.bySteps} ended by a step, ${tally.quarantined} instances quarantined, ${tally.stopped} runs stopped by a callback`;
}

// ---------------------------------------------------------------------------------------------------------------
// The gate edges (durable-proof.md 3.9), one case at a time, each in a run of its own. (4) of 3.9, over the runtime and
// over HTTP: with callbacks that take an entry at every call, an entry ends, and calls the host a counted number of times
// (no instant is looked at). Then what an entry the host takes from a callback changes under the one going on, the kinds
// of step that hand a unit in its pause, and rule H on errors no walk by recursion could read.

async function gateEdges(mod: Mod, f: Fails, b: Backend): Promise<void> {
  const owes = await generatedFor(mod, load(OWES_SVC, OWES_COMP), "owes"), nest = await generatedFor(mod, load(NEST_SVC, NEST_COMP), "nested");
  const nameOf = (s: RtT.Scheduled) => `${s.entity}.${"timer" in s && s.timer ? s.timer : (s as { msg?: string }).msg}`;
  const tryIt = (fn: () => unknown): unknown => { try { fn(); return undefined; } catch (e) { return e; } };
  const says = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 200);
  type R = { dr: DurT.DurableRuntime; st: StoreT.Store; handed: DurT.HandOff[]; breaches: string[]; notes: string[]; reports: number; at: { t: number } };
  const make = (be: ReturnType<typeof backendOf>, g: number, o: Partial<DurT.DurableOptions> = {}, of = owes, st = be.forRun()): R => {
    const r = { st, handed: [], breaches: [], notes: [], reports: 0, at: { t: 1000 } } as unknown as R;
    r.dr = new mod.D.DurableRuntime(of, { store: st, generation: g, clock: () => r.at.t, transport: (h) => { r.handed.push(h); }, onBreach: () => { r.reports++; }, onStoreBreach: (_x, k) => { r.breaches.push(k.failed.join()); }, onNotice: (m) => { r.notes.push(m); }, ...o });
    return r;
  };
  const send = (r: { dr: DurT.DurableRuntime }, msg: string, id: string, x = "x") => r.dr.receive(x, "cli", msg, [], { id, ack: () => {} });
  /** the store of `r` gives from now on the state `old`, at the generation it holds */
  const goBack = (r: R, old: unknown) => { const o = r.st as unknown as Record<string, (x: unknown) => unknown>, real = o.read!.bind(r.st); o.read = (x) => ({ ...(old as object), F: (real(x) as { F: number }).F }); };
  const LIMIT = 60;

  // ---- (4) It ends: a `copies` that takes an entry at every call, whatever it answers, of a unit in its pause that a step
  // taken hands, and of one with no pause at a wake: the host is asked once for each hand-off, and each unit goes out once
  for (const takes of ["Stop", "End", "a wake"]) for (const says1 of [true, false, undefined]) for (const by of ["a step", "a wake", "a wake, the outcome unknown at once"]) {
    let on = false, inside = false, asked = 0;
    const atOnce = by.endsWith("at once");
    const r: R = make(backendOf(mod, b), 1, {
      copies: () => {
        if (!on) return true;
        if (++asked > LIMIT) throw new Error("copies is asked without end");
        if (!inside) { inside = true; try { if (takes === "a wake") r.dr.wake("x"); else send(r, takes, `c${asked}`); } finally { inside = false; } }
        return says1 as boolean;
      },
      transport: (h) => { r.handed.push(h); if (on && atOnce) h.done("unknown"); },
      onUnknown: (_x, h) => { if (by === "a step") h.hold(true); } }, nest);
    r.dr.start();
    send(r, "Go", "g1");
    for (const h of [...r.handed]) h.done("unknown");
    const n = r.handed.length;
    on = true;
    const e = tryIt(() => (by === "a step" ? send(r, "End", "s1") : r.dr.wake("x")));
    const queues = r.handed.slice(n).map((h) => h.queue.port).sort().join();
    // (two queues; an entry taken from copies that hands both itself asks for each. With no pause and the outcome unknown at
    // once, the wake's other queue is free again when its turn comes: it asks, and the entry taken then hands both)
    f.ok(e === undefined && asked <= (atOnce ? 6 : 3) && queues === (atOnce ? "aud,aud,log,log" : "aud,log") && !r.breaches.length && !r.dr.owing("x"),
      `[${b}] copies takes an entry (${takes}) at every call and answers ${says1}, at ${by}: asked once for each hand-off, a unit handed once by an entry (asked ${asked}; handed ${queues}; ${says(e)}; ${r.breaches.join()}; owing ${r.dr.owing("x")})`);
  }
  // every callback at once, each of which takes an entry at every call it gets (not from the
  // callbacks of that entry's own, whose nesting is the host's): one the protocol rejects, a step that owes nothing, and, a counted number of times, steps that owe a timer
  // and units. The calls of an entry are bounded by what it finds and what these add, whatever the transport answers (98 of
  // them at most when this was written)
  {
    const kinds = ["ack", "schedule", "unschedule", "transport", "copies", "outside", "onBreach", "onViolation", "onUnknown", "onDeferred", "onOwed", "onNotice"] as const;
    for (const how of ["taken", "unknown", "deferred", "none"] as const) for (const [takes, works] of [["Stop", 0], ["End", 0], ["Nop", 20]] as [string, number][]) {
      const inside = new Set<string>(), used = new Set<string>();
      let calls = 0, ids = 0, budget = works, over = false, on = true;
      const cb = (k: typeof kinds[number]) => {
        if (!on || !r.dr.isStarted) return;
        used.add(k);
        if (++calls > 300) { over = true; throw new Error("the callbacks go on without end"); }
        if (over || inside.size) return;
        inside.add(k);
        // (an instance whose window is held takes none: another one does)
        try { for (const x of ["x", "y"]) if (tryIt(() => send(r, budget > 0 ? (budget--, takes) : works ? "Stop" : takes, `c${++ids}`, x)) === undefined) break; } finally { inside.delete(k); }
      };
      const be = backendOf(mod, b), r0 = make(be, 1, {}, nest);
      r0.dr.start();
      for (const x of ["x", "y"]) { send(r0, "Go", "g0", x); send(r0, "Nop", "n0", x); }
      let ends = 0;
      const r: R = make(be, 2, {
        externals: { ok: () => true }, copies: () => { cb("copies"); return true; }, outside: () => { cb("outside"); return true; },
        schedule: () => { cb("schedule"); }, unschedule: () => { cb("unschedule"); },
        transport: (h) => { cb("transport"); if (how === "none") r.handed.push(h); else h.done(how, { store: "SV", generation: 2 }); },
        onBreach: () => { cb("onBreach"); }, onViolation: () => { cb("onViolation"); }, onUnknown: () => { cb("onUnknown"); }, onDeferred: () => { cb("onDeferred"); },
        onOwed: () => { cb("onOwed"); }, onNotice: () => { cb("onNotice"); } }, nest);
      const each: [string, () => unknown][] = [
        ["the restart", () => r.dr.start()], ["a message", () => r.dr.receive("x", "cli", "Go", [], { id: "e1", ack: () => { cb("ack"); } })],
        ["a violation", () => r.dr.receive("x", "cli", "Bad", [], { id: "e2" })], ["a late tick", () => { r.at.t = 1200; r.dr.tick("x"); }],
        ["a cancel", () => send(r, "End", "e3")], ["a wake owed", () => { r.dr.owe("x"); r.dr.wake("x"); }],
        ["an answer", () => { for (const h of r.handed.splice(0, 2)) h.done("lost", { store: "SV", generation: 1 }); }],
      ];
      for (const [, go] of each) { calls = 0; tryIt(go); ends++; if (over) break; }
      on = false;
      f.ok(!over && ends === each.length, `[${b}] every callback takes ${takes} at every call${works ? `, ${works} times` : ""}, the transport answering ${how}: each entry ends (${over ? `${each[ends - 1]![0]} does not` : "all do"}; ${[...used].join()})`);
      if (how === "unknown" && takes === "Stop") f.ok(kinds.every((k) => used.has(k) || ["onDeferred", "onNotice"].includes(k)), `[${b}] every callback is called there (${kinds.filter((k) => !used.has(k)).join()} are not)`);
    }
  }
  // an entry taken from `copies` that quarantines the instance, or stops the run: nothing is handed after it
  for (const what of ["quarantined", "stopped"] as const) for (const count of [true, false]) {
    let on = false;
    const be = backendOf(mod, b);
    let old: unknown, after = 0;
    const r: R = make(be, 1, { copies: () => { if (on) { on = false; if (what === "stopped") r.dr.stop(); else { goBack(r, old); tryIt(() => r.dr.wake("x")); } } return count; }, transport: (h) => { if (r.dr.isStopped || r.dr.quarantined("x")) after++; r.handed.push(h); } });
    r.dr.start();
    send(r, "Go", "g1");
    old = r.st.read("x");
    send(r, "Go", "g2");
    r.handed[0]!.done("unknown");
    const v = r.st.read("x").state!.v;
    on = true;
    const e = tryIt(() => r.dr.wake("x"));
    f.ok(!on && after === 0 && (what === "stopped" ? r.dr.isStopped && r.st.read("x").state!.v === v : r.dr.quarantined("x")), `[${b}] copies (answering ${count}) leaves the instance ${what}: no unit is handed then, no copy counted (${after} handed; ${says(e)})`);
  }

  // ---- what an entry taken from a callback changes under the one going on
  // copies takes the answer for the unit of another queue of x: a settlement commits, and no hand-off of this one was made
  {
    let on = false;
    const r: R = make(backendOf(mod, b), 1, { copies: () => { if (on) { on = false; r.handed.find((h) => h.queue.port === "bank")!.done("taken", { store: "SV", generation: 2 }); } return true; } });
    r.dr.start();
    send(r, "Go", "g1");
    send(r, "Ask", "g2");
    r.handed.filter((h) => h.queue.port === "log").at(-1)!.done("unknown");
    const n = r.handed.length;
    on = true;
    const e = tryIt(() => r.dr.wake("x"));
    f.ok(!r.dr.quarantined("x") && e === undefined && r.handed.length === n + 1, `[${b}] copies takes the answer for the unit of another queue of the instance: the count follows it, and the unit is handed (${says(e)}; ${r.breaches.join()}; ${r.handed.length - n} handed)`);
  }
  // an answer that waits for the window of another queue's settlement is taken at its end, also when the transport throws at
  // the next unit that settlement hands
  {
    let on = false;
    const r: R = make(backendOf(mod, b), 1, { transport: (h) => { r.handed.push(h); if (on) throw new Error("the host's transport is down"); } }, nest);
    r.dr.start();
    send(r, "Go", "g1");
    send(r, "Go", "g2");
    const [first, second] = ["aud", "log"].map((q) => r.handed.find((h) => h.queue.port === q)!), st = r.st as unknown as Record<string, (...a: unknown[]) => unknown>, real = st.commit!.bind(r.st);
    st.commit = (...a) => { st.commit = real; second!.done("taken", { store: "SV", generation: 2 }); return real(...a); };
    on = true;
    const e = tryIt(() => first!.done("taken", { store: "SV", generation: 2 }));
    const open = (r.st.read("x").state?.man.live ?? []).filter((l) => l.kind === "outbox" && l.status === "unsettled").length;
    f.ok(/transport is down/.test(says(e)) && open === 2, `[${b}] an answer that waited for a settlement whose next hand-off throws is taken at its end (${says(e)}; ${open} units left, 2 expected)`);
  }
  // one step starts U and cancels T; the schedule of U takes a Go, which starts T again: a host whose timers go by their
  // names (the HTTP adapter's do) keeps the new one
  {
    const g = await generatedFor(mod, load(NEST_SVC, NEST_COMP.replace("on cli?End { cancel T }", "on cli?End { start U after 60ms cancel T }")), "edges-disarm");
    const timers = new Map<string, number>();
    let on = false;
    const r: R = make(backendOf(mod, b), 1, { externals: { ok: () => true }, schedule: (s) => { timers.set(nameOf(s), s.generation); if (on) { on = false; send(r, "Go", "e2"); } }, unschedule: (s) => { timers.delete(nameOf(s)); } }, g);
    r.dr.start();
    send(r, "Go", "e0");
    on = true;
    send(r, "End", "e1");
    const due = (r.dr.payload("x")?.inst?.due ?? []).map(([, s]) => `${nameOf(s)} ${s.generation}`).sort().join(), has = [...timers].map(([n, k]) => `${n} ${k}`).sort().join();
    f.ok(!on && due === has && /x\.T/.test(due), `[${b}] a timer started again from a callback of the step that cancels it stays armed (the host has ${has}; due ${due})`);
  }
  // a report, or a timer, of a payment from which the host takes an entry that finds the store gone back: nothing more is
  // given on that instance
  for (const from of ["onBreach", "schedule"] as const) {
    const be = backendOf(mod, b), r1 = make(be, 1, { onBreach: undefined });
    r1.dr.start();
    send(r1, "Go", "g1");
    const old = r1.st.read("x");
    r1.at.t = 1050;
    send(r1, "Ask", "g2");
    for (const t of [1120, 1200]) { r1.at.t = t; r1.dr.tick("x"); }
    let n = 0, after = 0;
    const cb = () => { if (r.dr.quarantined("x")) after++; if (++n === 1) { goBack(r, old); tryIt(() => r.dr.wake("x")); } };
    const r: R = make(be, 2, { clock: () => 1210, [from]: cb });
    tryIt(() => r.dr.start());
    f.ok(n === 1 && r.dr.quarantined("x") && after === 0, `[${b}] an entry taken from ${from} in a payment quarantines the instance: that call is the last (${n} calls, ${after} after the quarantine)`);
  }
  // the report of a store breach when the stop records cannot be listed, the store throwing what is no error
  {
    const r = make(backendOf(mod, b), 1);
    r.dr.start();
    send(r, "Go", "g1");
    const old = r.st.read("x");
    send(r, "Go", "g2");
    goBack(r, old);
    (r.st as unknown as Record<string, unknown>).stops = () => { throw undefined; };
    const e = tryIt(() => r.dr.wake("x"));
    f.ok(e instanceof mod.D.StoreBreach && r.breaches.length === 1, `[${b}] a store breach whose listing of the stop records throws undefined is reported and thrown (${says(e)}; ${r.breaches.length} reports)`);
  }

  // ---- 11.5: a step taken hands a unit in its pause, a timeout and a message replayed as a copy by the step too
  {
    const r = make(backendOf(mod, b), 1), logs = () => r.handed.filter((h) => h.queue.port === "log");
    r.dr.start();
    send(r, "Go", "g1");
    send(r, "Ask", "g2");
    logs()[0]!.hold(true);
    logs()[0]!.done("unknown");
    r.at.t = 1100;
    const d = (r.dr.payload("x")?.inst?.due ?? []).map(([, s]) => s).find((s) => "msg" in s)! as RtT.Scheduled & { port: string; msg: string };
    const out = r.dr.timeout("x", d.port, d.msg, d.generation, d.key).outcome;
    f.ok(out === "received" && logs().length === 2, `[${b}] a timeout fired hands a unit in its pause (${out}; ${logs().length} hand-offs, 2 expected)`);
    const g = await generatedFor(mod, load(`
contract Api { message Req message Ok protocol { initial I  I ? Req -> B  B ! Ok -> I } }
contract Log { message Put queue 8 protocol { initial I  I ? Put -> I } }
service S { provides cli: Api dedup requires log: Log faults { dup 9 on cli, dup 9 on log } }
`, `
component C for S { on cli?Req { send log!Put send cli!Ok } }
`), "edges-replay");
    const q = make(backendOf(mod, b), 1, {}, g), puts = () => q.handed.filter((h) => h.queue.port === "log");
    q.dr.start();
    send(q, "Req", "a1");
    puts()[0]!.hold(true);
    puts()[0]!.done("unknown");
    const again = send(q, "Req", "a1").outcome;
    f.ok(again === "replayed" && puts().length === 2, `[${b}] a message replayed as a copy by the step hands a unit in its pause (${again}; ${puts().length} hand-offs, 2 expected)`);
  }

  // ---- rule H on an error of the host with 20,000 causes behind it, one in a circle, one that holds itself among several,
  // and one that makes a new cause at each reading: the entry throws it, with the other it met
  const deep = (n: number, key: "cause" | "hostError", last: unknown): Error => { let e: unknown = last; for (let k = 0; k < n; k++) e = Object.assign(new Error(`c${k}`), { [key]: e }); return e as Error; };
  {
    const ring = new Error("ring"), other = new Error("the other half", { cause: ring });
    (ring as { cause?: unknown }).cause = other;
    const several = new mod.D.SeveralErrors([new Error("a member")]);
    several.errors.push(several);
    class Endless { get cause(): unknown { return new Endless(); } }
    for (const [what, e0] of [["20,000 causes", deep(20_000, "cause", new Error("the first"))], ["a circle of causes", ring], ["several errors that hold themselves", Object.assign(new Error("holder"), { cause: several })], ["a new cause at each reading", new Endless()]] as [string, unknown][]) {
      const r = make(backendOf(mod, b), 1, { schedule: () => { throw new Error("the host's schedule is down"); } });
      r.dr.start();
      const e = tryIt(() => r.dr.receive("x", "cli", "Go", [], { id: "g1", ack: () => { throw e0; } }));
      f.ok(e === e0 && /schedule is down/.test(says((e as { hostError?: unknown }).hostError)), `[${b}] an ack that throws an error with ${what}: that error is thrown, with the schedule's (${says(e)}; ${says((e as { hostError?: unknown }).hostError)})`);
    }
    // (let through a callback of another entry, what its far end held taken off by the host since)
    const far = new Error("the far end"), top = deep(20_000, "cause", far);
    const r: R = make(backendOf(mod, b), 1, { schedule: (s) => {
      if (s.entity === "x") { const e = tryIt(() => send(r, "Go", "g2", "y")); delete (far as { hostError?: unknown }).hostError; throw e; }
      if (s.entity === "y") throw Object.assign(top, void Object.assign(far, { hostError: new Error("held at the far end") }));
    } });
    r.dr.start();
    const e = tryIt(() => send(r, "Go", "g1"));
    f.ok(e === top && /held at the far end/.test(says((e as { hostError?: unknown }).hostError)), `[${b}] an error with 20,000 causes let through a callback brings what the last of them held (${says(e)}; ${says((e as { hostError?: unknown }).hostError)})`);
  }
  // ---- the HTTP adapter: the same `copies`, at a step within the pause of a unit; and an error with 20,000 others behind
  // it at a wake, each written to standard error
  {
    const quiet = { onNotice: () => {}, onBreach: () => {}, onViolation: () => {} };
    const srv = http.createServer((q) => { hits++; q.socket.destroy(); });
    let hits = 0, asked = 0, on = false, inside = false, broken: unknown;
    await new Promise<void>((go) => srv.listen(0, "127.0.0.1", () => go()));
    const url = `http://127.0.0.1:${(srv.address() as { port: number }).port}`, until = async (ok: () => boolean) => { for (let k = 0; k < 400 && !ok(); k++) await new Promise((go) => setTimeout(go, 5)); return ok(); };
    const d: HttpT.DurableHttp = await mod.H.serveDurable(nest, { ...quiet, store: backendOf(mod, b).forRun(), generation: 1, externals: { ok: () => true }, peers: { log: url, aud: url }, attempts: 1, retryDelay: 60_000, peerAuth: "none",
      copies: () => {
        if (broken !== undefined) { const e = broken; broken = undefined; throw e; }
        if (!on) return false;
        if (++asked > LIMIT) throw new Error("copies is asked without end");
        if (!inside) { inside = true; try { d.runtime.receive("x", "cli", "Stop", [], { id: `s${asked}`, ack: () => {} }); } finally { inside = false; } }
        return false;
      } });
    const real = console.error, lines: string[] = [];
    try {
      d.runtime.receive("x", "cli", "Go", [], { id: "g1", ack: () => {} });
      await until(() => hits === 2);
      const paused = () => [...(d.runtime as unknown as { pubs: Map<string, { hold?: unknown }> }).pubs.values()].filter((p) => p.hold !== undefined).length === 2;
      const held = await until(paused);
      on = true;
      const e = tryIt(() => d.runtime.receive("x", "cli", "End", [], { id: "e1", ack: () => {} }));
      on = false;
      await until(() => hits === 4 && paused());
      f.ok(held && e === undefined && asked === 2 && hits === 4, `[${b}] over HTTP, copies takes an entry at every call, at a step within the pause: asked once for each unit, each handed once more (asked ${asked}; ${hits} requests, 4 expected; ${says(e)})`);
    } finally { console.error = real; await d.close(); srv.close(); }
    // (the wake of an owed instance, 1 ms after the mark, meets it)
    const e0 = deep(20_000, "hostError", new Error("the last of them")), be = backendOf(mod, b), r1 = make(be, 1, {}, nest);
    r1.dr.start();
    send(r1, "Go", "g1");
    r1.dr.stop();
    const d2: HttpT.DurableHttp = await mod.H.serveDurable(nest, { ...quiet, store: be.forRun(), generation: 2, externals: { ok: () => true }, peers: {}, attempts: 1, retryDelay: 1, peerAuth: "none", copies: () => { if (broken === undefined) return false; const e = broken; broken = undefined; throw e; } });
    console.error = (...a: unknown[]) => { lines.push(String(a[0])); };
    // (the wake is a timer's: what it throws has no one to catch it)
    const uncaught = (e: unknown) => { lines.push(`uncaught: ${says(e)}`); };
    process.on("uncaughtException", uncaught);
    try {
      broken = e0;
      d2.runtime.owe("x");
      const all = await until(() => lines.length > 0);
      f.ok(all && lines.length === 20_001 && lines.at(-1)!.includes("the last of them"), `[${b}] a wake over HTTP that throws an error with 20,000 others behind it: each is written, once (${lines.length} lines; the last: ${lines.at(-1)?.slice(0, 120)})`);
    } finally { console.error = real; process.off("uncaughtException", uncaught); await d2.close(); }
  }
}

// ---------------------------------------------------------------------------------------------------------------
// The gate owes-rate (durable-proof.md 3.9, how often): what fails, fails for ever. Every callback of the host a retry
// calls (not `unschedule`, nor `onDeferred`, whose waits the gate peer-handoffs plays, nor `onError`), the clock and every
// operation of the store, crossed with every kind of entry, over HTTP, on an instance with two queues whose peers take
// nothing meanwhile: each wake has a cause of its own, a `retryDelay` before it, no unit is handed again sooner than that
// but by a step taken, a timer goes off once for each payment, and once the failure ends all that is owed is given.

const RATE_SVC = `
contract Front {
  message Go
  message Nop
  message End
  message Out
  protocol { initial I  I ? Go -> I  I ? Nop -> I  I ? End -> I  I ! Out -> I }
}
contract Log {
  message Put
  queue 12
  protocol { initial I  I ? Put -> I }
}
service S {
  external ok(): bool
  provides cli: Front
  requires log: Log
  requires aud: Log
  time { timer lag 10ms }
  property quiet: after cli?Go until cli?End: never cli!Out
  faults { dup 9 on cli, dup 9 on log, dup 9 on aud }
}
`;
/** T's step is refused while `ok` is true (it breaks `quiet`), and taken once it is false */
const RATE_COMP = `
component C for S {
  timer T
  timer U
  on cli?Go { start T after 100ms send log!Put send aud!Put }
  on cli?Nop { start U after 100s if ok() { send log!Put } }
  on cli?End { }
  on T { if ok() { send cli!Out } else { start U after 100s } }
  on U { }
}
`;
const RATE_ENTRIES = ["a request", "ten requests", "a firing whose step is taken", "a firing whose step is refused", "a wake", "a settlement", "the restart"] as const;
type RateEntry = typeof RATE_ENTRIES[number];
/** what fails, by the names `call` counts (with a second name: what must fail too for the first to be called at all) */
const RATE_FAULTS: { name: string; fails: string[] }[] = [
  ...["copies", "onBreach", "onViolation", "onUnknown", "onNotice", "external"].map((n) => ({ name: n, fails: [n] })),
  { name: "transport", fails: ["transport"] },
  { name: "outside, with a run before", fails: ["outside"] },
  { name: "schedule, and copies", fails: ["schedule", "copies"] },
  { name: "onOwed, and copies", fails: ["onOwed", "copies"] },
  { name: "onStoreBreach, and a store gone back", fails: ["onStoreBreach", "gone back"] },
  { name: "a clock that throws", fails: ["clock"] },
  { name: "a clock gone back", fails: ["back"] },
  { name: "every callback of the host", fails: ["copies", "onBreach", "onViolation", "onUnknown", "onOwed", "onNotice"] },
  ...["read", "commit", "stops", "stopRecord", "list", "outbox", "fence", "id", "stop"].map((n) => ({ name: `the store's ${n}`, fails: [n] })),
];
/** the cells where what fails is never called, each with why */
const RATE_NEVER: [RegExp, RegExp, string][] = [
  [/^onViolation$/, /step is taken/, "a step taken is no violation"],
  [/^onNotice$/, /^(?!the restart)/, "only the restart has something to say here"],
  [/^the store's (stops|stopRecord|list|fence|id)$/, /^(?!the restart)/, "the runtime makes it at its restart, and later only once a later run has fenced it"],
  [/^the store's outbox$/, /./, "the runtime reads the outbox in the instance's snapshot"],
  [/^the store's stop$/, /./, "it is made at a clean stop, which ends the run"],
];
/** the cells where T's step is refused (by the runtime while `ok` is true, or by the external that throws) and nothing marks
 *  the instance: its answer, or its error, is given, and T is not armed again by this run */
const RATE_REFUSED: [RegExp, RegExp][] = [
  [/^(onBreach|onViolation|onUnknown|onNotice|external|transport|the store's (stops|stopRecord|list|outbox|fence|id|stop))$/, /^(?!a firing whose step is taken)/],
  [/^external$/, /^a firing whose step is taken/],
  [/^outside/, /^a settlement/], // (refused by `outside`, as by an external)
];
/** what fails and lets no restart be made: an error of the host in it, and one of the store before every instance is checked */
const RATE_UNMADE = /^(copies|outside|schedule|onOwed|onStoreBreach|every|the store's (read|stops|list|fence|id)$)/;
/** the most calls in each `retryDelay`, by what is called, where none is made without a pause (three more, or eight for the
 *  reads and the clock, are each request's own): three wakes, the mark's and each queue's, and what one of them calls */
const RATE_MOST: Record<string, number> = { onOwed: 6, commit: 6, onNotice: 6, outside: 8, clock: 14, back: 14, read: 26 };

async function gateOwesRate(mod: Mod, f: Fails, b: Backend): Promise<void> {
  const R = 120, SPAN = 5;
  const gen = await generatedFor(mod, load(RATE_SVC, RATE_COMP), "owes-rate");
  // the clock of another runtime gone back, passed on by an external, is an error of the external: the instance owes
  // nothing for it, and its timer is not armed again
  {
    const told: string[] = [], armed: string[] = [];
    let now = 1000, theirs = 5000, calls = 0;
    const other = new mod.D.DurableRuntime(gen, { store: backendOf(mod, b).forRun(), generation: 1, clock: () => theirs, transport: () => {}, externals: { ok: () => true } });
    other.start();
    other.receive("x", "cli", "Go", [], { id: "g1" });
    theirs = 4000;
    const dr = new mod.D.DurableRuntime(gen, { store: backendOf(mod, b).forRun(), generation: 1, clock: () => now, transport: () => {}, schedule: (q) => { armed.push(q.entity); }, onOwed: (x) => { told.push(x); },
      externals: { ok: () => { calls++; other.receive("x", "cli", "Go", [], { id: "g2" }); return true; } } });
    dr.start();
    dr.receive("x", "cli", "Go", [], { id: "g1" });
    now = 1100;
    armed.length = 0;
    let e: unknown;
    try { dr.fire("x", "T", dr.payload("x")!.inst!.due[0]![1].generation); } catch (h) { e = h; }
    const owing = dr.owing("x");
    dr.wake("x");
    f.ok(/clock went back/.test(String(e)) && calls === 1 && !owing && !told.length && !armed.length, `[${b}] the clock of another runtime gone back, passed on by an external, is not the clock of the instance (${String(e)}; owing ${owing}; told ${told.join() || "nothing"}; armed ${armed.join() || "nothing"})`);
  }
  const fake = await fakeServer(), realError = console.error;
  const wait = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
  console.error = () => {}; // (the entries' errors: the gate peer-waits reads them)
  const cell = async (e: string, fault: typeof RATE_FAULTS[number], entry: RateEntry): Promise<void> => {
    const be = backendOf(mod, b), calls = new Map<string, number>(), ids = new Set<string>();
    // what the pause is judged by: the causes of a wake not yet given one (the mark, and each queue's last attempt with
    // no known outcome), when each unit's last attempt ended, whether a step taken is running, and the payments
    let causes = new Map<string, Cause>(), pays = 1, fired = 0, bySteps = 0, stepped = false, byTest = false, begun = false;
    const ended = new Map<string, Cause>(), soon: string[] = [], got: string[] = [];
    // (a timer counts from the start of its turn: a pause is over once a timer of the test's own of nine tenths of it, set
    // in the same turn, has gone off, or by the clock)
    type Cause = { at: number; over: boolean };
    const cause = (): Cause => { const c = { at: performance.now(), over: false }; setTimeout(() => { c.over = true; }, 0.9 * R).unref(); return c; };
    const since = (c: Cause | undefined) => c !== undefined && (c.over || performance.now() - c.at >= 0.9 * R);
    /** a cause of a wake, which comes before a timer of three pauses, set in the same turn, while the run acts on the instance */
    const causeOf = (k: string) => {
      const c = cause(), run = g;
      causes.set(k, c);
      setTimeout(() => { if (causes.get(k) === c && g === run && s && !s.runtime.isStopped && !s.runtime.quarantined(e)) soon.push(`no wake in the ${3 * R} ms after a cause of one (${k})`); }, 3 * R).unref();
    };
    let on = false, now = 1000, reads = 0, old: unknown, held: http.ServerResponse | null = null, g = 0;
    const down = (n: string) => on && fault.fails.includes(n);
    const count = (n: string) => { if (on) calls.set(n, (calls.get(n) ?? 0) + 1); };
    const call = (n: string) => { count(n); if (down(n)) throw new Error(`the ${n} is down`); };
    const store = () => new Proxy(be.forRun(), { get(t, k) {
      const v = Reflect.get(t, k, t) as unknown;
      if (typeof v !== "function") return v;
      return (...a: unknown[]) => {
        call(String(k));
        if (k === "commit" && before && g === 2 && !begun) throw new Error("the store takes no commit yet");
        const r = (v as (...a: unknown[]) => unknown).apply(t, a);
        if (k !== "read" || !down("gone back") || ++reads < 2) return r;
        count("gone back");
        return { ...(old as object), F: (r as { F: number }).F };
      };
    } });
    // (the peer takes nothing while something fails: a cut connection, an outcome unknown; one unit's answer is held)
    // (`outside` is asked at a run's first commit on an instance with units of an earlier run: one before, and no commit
    // of this one until the failure begins; a settlement has a unit handed all the same, its copy not counted)
    const before = fault.fails.includes("outside");
    fake.by.set(e, (_q, res) => { if (before && g < 2) res.destroy(); else if (entry === "a settlement" && !on && !held) held = res; else if (on || now === 1000) { count("transport"); res.destroy(); } else { res.writeHead(200, { "viz-store": "SV", "viz-generation": "1" }); res.end("{}"); } });
    const serve = async () => {
      const own = new Set<NodeJS.Timeout>();
      causes = new Map();
      ended.clear();
      pays++;
      const s: HttpT.DurableHttp = await mod.H.serveDurable(gen, { store: store(), generation: ++g, port: 0, peerAuth: "none", peers: { cli: "http://127.0.0.1:1", log: fake.url, aud: fake.url }, retryDelay: R, attempts: 1,
        externals: { ok: () => { call("external"); return on && entry !== "a firing whose step is taken"; } },
        clock: () => { call("clock"); if (down("back")) { count("back"); return 1200; } return now; },
        copies: () => { call("copies"); return !before || entry !== "a settlement"; }, outside: () => { call("outside"); return true; },
        observe: (o) => {
          if (o.t === "commit" && o.result === "ok") { pays++; if (["delivery", "unit", "timer"].includes(o.T.commit.step)) { stepped = true; queueMicrotask(() => { stepped = false; }); } }
          if (o.t !== "effect" || o.kind !== "handoff") return;
          const last = ended.get(o.keys.join());
          if (last === undefined || since(last)) return;
          if (stepped) bySteps++;
          else soon.push(`a unit handed again after ${(performance.now() - last.at).toFixed(0)} ms`);
        },
        onBreach: (_x, _b, _d, id) => { if (id !== undefined) ids.add(id); call("onBreach"); }, onStoreBreach: () => { call("onStoreBreach"); }, onViolation: () => { call("onViolation"); },
        onUnknown: (_x, h) => { pays++; ended.set(h.keys.join(), cause()); causeOf(h.queue.port); call("onUnknown"); },
        onOwed: () => { if (!causes.has("mark")) causeOf("mark"); call("onOwed"); }, onNotice: () => { call("onNotice"); }, onError: () => {},
        ...(fault.fails.includes("schedule") ? { schedule: (q: RtT.Scheduled) => { call("schedule"); if (!("timer" in q) || q.timer !== "T") return; const h = setTimeout(() => { own.delete(h); try { s.runtime.fire(q.entity, q.timer, q.generation); } catch { /* the host's */ } }, 0); own.add(h); } } : {}),
      });
      // (each firing, and each wake, that the adapter makes)
      const rt = s.runtime as unknown as Record<string, (...a: unknown[]) => unknown>;
      for (const n of ["fire", "wake", "receive", "answered", "owe"]) {
        const real = rt[n]!.bind(rt);
        rt[n] = (...a) => {
          count(n);
          got.push(n === "receive" ? `${n} ${(a[4] as { id: string }).id}` : n === "answered" ? `${n} ${String(a[3])}` : n);
          if (n === "wake" || n === "receive") pays++;
          if (n === "wake") {
            const [k] = [...causes].filter(([, t]) => since(t)).sort((x, y) => x[1].at - y[1].at)[0] ?? [];
            if (k !== undefined) causes.delete(k);
            else if (!byTest) soon.push(`a wake with no cause a pause of ${R} ms before it (${[...causes].map(([q, t]) => `${q} ${(performance.now() - t.at).toFixed(0)} ms`).join(", ") || "none"})`);
          }
          if (n === "fire" && ++fired > pays) { soon.push(`${fired} firings for ${pays} payments`); fired = -1e9; }
          return real(...a);
        };
      }
      return s;
    };
    let s: HttpT.DurableHttp | null = await serve();
    s.runtime.receive(e, "cli", "Go", [], { id: "g1" });
    if (before) { await until(() => ended.size === 2); await s.close(); s = await serve(); }
    if (entry === "a settlement") { if (!before) s.runtime.receive(e, "cli", "Go", [], { id: "g2" }); await until(() => held !== null); }
    old = be.now().read(e);
    if (fault.fails.includes("back") || fault.fails.includes("gone back")) { now = 1300; s.runtime.receive(e, "cli", "Nop", [], { id: "n0" }); }
    // ---- the failure begins, and the entry is taken
    if (entry === "the restart") { await s.close(); s = null; }
    on = begun = true;
    now = 1300; // (T is late: any step commits a breach)
    got.length = 0;
    let made = true, want = [fault.fails.includes("clock") ? "owe" : "fire"]; // (T's callback: a clock that throws stops it before its firing)
    const t0 = performance.now();
    if (entry === "a request" || entry === "ten requests") {
      want = Array.from({ length: entry === "a request" ? 1 : 10 }, (_v, k) => `receive n${k + 1}`);
      for (const w of want) {
        await post(s!.url, `/v0/${e}/cli/Nop`, {}, { "message-id": w.slice(8) }).catch(() => {}); // (a commit that throws gives no answer)
        if (want.length > 1) await wait(R / 10);
      }
    } else if (entry === "a wake") {
      byTest = true;
      try { s!.runtime.wake(e); } catch { /* the failure's */ }
      byTest = false;
      want = got.includes("wake") ? [] : ["the wake"];
    } else if (entry === "a settlement") { want = ["answered taken"]; held!.writeHead(200, { "viz-store": "SV", "viz-generation": "1" }); held!.end("{}"); }
    else if (entry === "the restart") {
      want = [];
      try { s = await serve(); } catch { made = false; }
      f.ok(made === !RATE_UNMADE.test(fault.name), `[${b}] ${fault.name} for ever, at the restart: the run is ${RATE_UNMADE.test(fault.name) ? "not made" : "made"} (${made})`);
    }
    await wait(Math.max(0, SPAN * R - (performance.now() - t0)));
    const gaps = (performance.now() - t0) / R;
    // ---- the failure ends: what the instance owes is given, by this run while it acts on the instance, else by a later one
    const lack = want.filter((w) => !got.includes(w));
    f.ok(!lack.length, `[${b}] ${fault.name} for ever, at ${entry}: the entry is made (not made: ${lack.join(", ") || "none"}; made: ${got.join(", ")})`);
    const seen = new Map(calls), acts = made && !s!.runtime.isStopped && !s!.runtime.quarantined(e);
    on = false;
    now = 1400;
    if (!acts) { await s?.close(); s = await serve(); }
    const many = [...seen].filter(([k, n]) => n > (RATE_MOST[k] ?? 4) * gaps + (["read", "clock", "back"].includes(k) ? 8 : 3) * (entry === "ten requests" ? 10 : 1));
    f.ok(!many.length, `[${b}] ${fault.name} for ever, at ${entry}: nothing is called without a pause (in ${gaps.toFixed(1)} retryDelays ${many.map(([k, n]) => `${k} ${n} times`).join(", ")})`);
    const early = soon.splice(0);
    f.ok(!early.length, `[${b}] ${fault.name} for ever, at ${entry}: the instance is tried again at most once per retryDelay for each cause (${early.slice(0, 3).join("; ")}; ${early.length} in all)`);
    const never = RATE_NEVER.find(([x, y]) => x.test(fault.name) && y.test(entry));
    f.ok(never ? fault.fails.every((k) => !seen.has(k)) : fault.fails.every((k) => seen.has(k) || (k !== fault.fails[0] && fault.fails.length > 2)), `[${b}] ${fault.name} at ${entry} ${never ? `is never called (${never[2]})` : "is called, and fails"} (${[...seen].map(([k, n]) => `${k} ${n}`).join(", ")})`);
    f.ok(entry !== "ten requests" || !/^(transport|onNotice|onUnknown)$/.test(fault.name) || bySteps > 0, `[${b}] ${fault.name} for ever, at ${entry}: a step taken hands a unit in its pause (${bySteps} times)`);
    const refused = acts && RATE_REFUSED.some(([x, y]) => x.test(fault.name) && y.test(entry));
    const due = () => (s!.runtime.payload(e)?.inst?.due ?? []).filter(([, q]) => q.at <= now).length;
    const left = () => [
      ...(s!.runtime.owing(e) ? ["still owing"] : []), ...(openOf(be.now(), e) ? [`${openOf(be.now(), e)} units`] : []),
      // (by the state committed, not by what the runtime says it owes)
      ...(due() && !refused ? [`${due()} timers`] : []),
      ...(s!.runtime.payload(e)?.breaches ?? []).filter((x) => !ids.has(x.id)).map(() => "a breach"),
    ];
    const ok = await until(() => !left().length, 20 * R);
    f.ok(ok, `[${b}] ${fault.name} for ever, then no more, at ${entry}: all that is owed is given (left: ${left().join(", ")})`);
    f.ok(!soon.length, `[${b}] ${fault.name} for ever, then no more, at ${entry}: each cause has its pause (${soon.slice(0, 3).join("; ")})`);
    await s!.close();
  };
  const cells = RATE_FAULTS.flatMap((x) => RATE_ENTRIES.map((n) => [x, n] as const));
  try {
    for (let k = 0; k < cells.length; k += 24) await Promise.all(cells.slice(k, k + 24).map(([x, n], j) => cell(`P${k + j}`, x, n)));
  } finally {
    console.error = realError;
    await fake.close();
  }
}

// ---------------------------------------------------------------------------------------------------------------
// The gate retention (durable-proof.md section 9, milestone M4c): retention by age (Q10 amended, L9a), set through the
// runtime's internal options (`InternalOptions.aged`, and `internalOf` for `serveDurable`), which no host reaches

/** a provides port without `dedup`, whose `Stop` the protocol rejects in `I` (a committed rejection: its id in the
 *  response index, not in the monitors' ids) */
const AGED_SVC = `
type N = int[0..3]
contract Front {
  message Go(n: N)
  message Stop
  protocol {
    initial I
    I ? Go -> J
    J ? Go -> J
    J ? Stop -> I
  }
}
service S {
  provides cli: Front
  provides adm: Front
}
`;
const AGED_COMP = `
component C for S {
  on cli?Go(n) { }
  on cli?Stop { }
  on adm?Go(n) { }
  on adm?Stop { }
}
`;
/** DEDUP_SVC's plain request and reply on a `dedup` port, with a message the protocol rejects in `Idle` */
const AGED_DEDUP_SVC = DEDUP_SVC.replace("    Busy ! Ok -> Idle\n", "    Busy ! Ok -> Idle\n    Busy ? Ping -> Busy\n").replace("  message Ok(v: V)\n", "  message Ok(v: V)\n  message Ping\n");
const AGED_DEDUP_COMP = DEDUP_COMP.replace("on cli?Req(v) { n = v  send cli!Ok(v) }", "on cli?Req(v) { n = v  send cli!Ok(v) }\n  on cli?Ping { }");
/** the sender of the HTTP cases (the scenario's: two `log` messages per `Go`, one unit), with a loss budget on `log` */
const AGED_SENDER_SVC = SVC.replace("  requires log: Log\n}", "  requires log: Log\n  faults { loss 4 on log }\n}");

/** what the payload of an aged port holds, read by the test (not by src/): the counted entries' ids in each store, the
 *  entries past their stored expiry that the model does not keep, and the ids and records left behind */
function agedView(P: DurT.Payload, port: string, pi: number, kind: string, dedup: boolean): { ids: number; index: number; records: number; stale: string[]; orphans: string[] } {
  const st = Object.hasOwn(P.aged, port) ? P.aged[port] : undefined;
  const r = st?.mark ?? -Infinity;
  const es = Object.hasOwn(P.index, port) ? P.index[port] : [];
  const seenList = [...(P.inst?.seen[pi] ?? []).map(([i]) => i), ...((Object.hasOwn(P.mon.seen, port) ? P.mon.seen[port] : []))];
  const seen = new Set(seenList);
  const live = es.filter((e) => e.x === undefined || !(r > e.x));
  const pre = st?.pre && !(r > st.pre.x) ? st.pre.ids : [];
  const liveIds = [...live.flatMap((e) => e.ids), ...pre];
  const nums = new Map(P.inst?.seen[pi] ?? []);
  const liveNums = new Set(liveIds.flatMap((i) => (nums.has(i) ? [nums.get(i)!] : [])));
  const recs = (P.inst?.state.dd ?? []).filter((d) => d.p === pi);
  const keeps = (n: number) => recs.some((d) => d.id === n && (kind === "plain"
    ? P.inst!.state.last[pi]?.id === n
    : (P.inst!.state.cv?.[pi] ?? []).some((c) => strictEq(c.k, d.k) && (c.last?.id === n || c.rd?.id === n))));
  const stale = es.filter((e) => e.x !== undefined && r > e.x && !e.ids.some((i) => nums.has(i) && keeps(nums.get(i)!))).map((e) => e.ids.join("+"));
  const allIds = new Set([...es.flatMap((e) => e.ids), ...(st?.pre?.ids ?? [])]);
  const orphans = [
    ...seenList.filter((i) => !allIds.has(i)).map((i) => `id ${i} with no entry`),
    ...recs.filter((d) => ![...nums.values()].includes(d.id)).map((d) => `record ${d.id} with no id`),
    // on a `dedup` port every id an entry holds is seen (the 0.1 instance records it, a committed rejection's too)
    ...(dedup ? [...allIds].filter((i) => !nums.has(i)).map((i) => `id ${i} of an entry, not seen`) : []),
  ];
  return { ids: liveIds.filter((i) => seen.has(i)).length, index: live.reduce((n, e) => n + e.ids.length, 0), records: recs.filter((d) => liveNums.has(d.id)).length, stale, orphans };
}
const strictEq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** the gate retention, on the store `b` */
async function gateRetention(mod: Mod, f: Fails, b: Backend): Promise<void> {
  const tag = `[${b}]`;
  const front = await generatedFor(mod, load(AGED_SVC, AGED_COMP), "aged-front");
  const echo = await generatedFor(mod, load(AGED_DEDUP_SVC, AGED_DEDUP_COMP), "aged-echo");
  const kecho = await generatedFor(mod, load(KEYED_SVC.replace("max 2", "max 4"), KEYED_COMP), "aged-kecho");
  const S60 = 60_000, S5 = 5_000;
  let now = 0;
  type Run = { dr: DurT.DurableRuntime; notes: string[]; breaches: string[]; handed: DurT.HandOff[]; bad: string[]; settle(): void; store: StoreT.Store };
  /** a run on `be` with the internal option `aged`; `cap` the capacity the payload must keep after every commit (the
   *  run's, or the larger one under which the counted entries were admitted); `keep`: replies left in flight */
  const mk = (gen: Generated, be: ReturnType<typeof backendOf>, g: number, aged: Record<string, DurT.AgedPort>, o: Partial<DurT.DurableOptions> & { cap?: number; keep?: boolean; ev0?: number } = {}): Run => {
    const { cap, keep, ev0 = 0, ...rest } = o;
    const run: Run = { dr: null as unknown as DurT.DurableRuntime, notes: [], breaches: [], handed: [], bad: [], store: be.forRun(), settle: () => { if (!keep) for (const h of run.handed.splice(0)) h.done("taken"); } };
    run.dr = new mod.D.DurableRuntime(gen, {
      store: run.store, generation: g, clock: () => now, transport: (h) => { run.handed.push(h); },
      onNotice: (n) => { run.notes.push(n); }, onBreach: (_x, br) => { run.breaches.push(...br); },
      // (ii) of L9a after every commit: at most the capacity in each store, counting the entries not past their stored
      // ξ; past it only a commit whose record the model keeps; nothing left behind
      observe: (e) => {
        if (e.t !== "commit" || e.result !== "ok") return;
        const P = mod.D.payloadOf(e.T.state)!;
        for (const [port, a] of Object.entries(aged)) {
          const pi = run.dr.inner.sem.ports.findIndex((q) => q.name === port);
          const v = agedView(P, port, pi, run.dr.inner.sem.kind[pi], !!run.dr.inner.sem.ports[pi].dedup);
          const C = cap ?? a.capacity ?? 4096;
          if (v.ids > C || v.index > C || v.records > C || v.stale.length || v.orphans.length) run.bad.push(`${e.x}/${port} at ${P.aged[port]?.mark}: ${v.ids} ids, ${v.index} in the index, ${v.records} records (capacity ${C}); past ξ and not the model's: ${v.stale.join(", ")}; ${v.orphans.join(", ")}`);
          if (Object.hasOwn(P.evicted, port) && P.evicted[port] > ev0) run.bad.push(`${e.x}/${port}: evicted counted on an aged port (${P.evicted[port]})`);
        }
      },
      ...rest,
    }, { aged });
    run.dr.start();
    return run;
  };
  type Out = { out: string; wait?: number; replayed: boolean; d?: Delivery; err?: Error };
  const outOf = (d: Delivery, replayed: boolean): Out => ({ out: d.outcome, ...(d.retryIn !== undefined ? { wait: d.retryIn } : {}), replayed, d });
  const one = (r: Run, x: string, port: string, msg: string, vals: unknown[], id: string, key?: string): Out => {
    let replayed = false;
    try {
      const d = r.dr.receive(x, port, msg, vals, { id, retry: true, ...(key !== undefined ? { key } : {}), ack: (_d, rp) => { replayed = !!rp; } });
      r.settle();
      return outOf(d, replayed);
    } catch (e) { r.settle(); return { out: "error", replayed, err: e as Error }; }
  };
  const unit = (r: Run, x: string, port: string, ids: string[]): Out => {
    let replayed = false;
    try {
      const a = r.dr.receiveUnit(x, port, ids.map((id) => ({ msg: "Go", values: [1], id })), { ack: (_a, rp) => { replayed = !!rp; } });
      r.settle();
      const d = a.deliveries.find((m) => m.outcome !== "received") ?? a.deliveries[0];
      return { out: a.outcome === "taken" ? "taken" : d?.outcome ?? "refused", ...(d?.retryIn !== undefined ? { wait: d.retryIn } : {}), replayed };
    } catch (e) { r.settle(); return { out: "error", replayed, err: e as Error }; }
  };
  const ver = (r: Run, x: string) => r.store.read(x).state?.v ?? 0;
  const ids = (r: Run, x: string, port: string) => (r.dr.payload(x)?.index[port] ?? []).flatMap((e) => e.ids);
  const show = (o: Out) => `${o.out}${o.wait !== undefined ? ` in ${o.wait}` : ""}${o.replayed ? " (replayed)" : ""}${o.err ? `: ${o.err.message}` : ""}`;
  const clean = (r: Run, what: string) => {
    f.ok(!r.bad.length, `${tag} ${what}: the payload after every commit (${r.bad[0]})`);
    f.ok(!r.breaches.length, `${tag} ${what}: no breach from the port's own commits (${r.breaches[0]})`);
  };
  const A = (capacity: number, expiry = S60, skew = S5) => ({ cli: { expiry, skew, capacity } });
  /** a counter of the 0.1 handler runs of `r` (each message its 0.1 runtime receives, alone or in a unit) */
  const handlerRuns = (r: Run): (() => number) => {
    let n = 0;
    const inner = r.dr.inner as unknown as { receive: (...a: unknown[]) => unknown };
    const orig = inner.receive.bind(inner);
    inner.receive = (...a: unknown[]) => { n++; return orig(...a); };
    return () => n;
  };

  // ---- a full port (its ids and its index) defers a new id: 503's answer in the runtime, nothing committed and the id
  // not recorded; a retry within E + σ answered from the index; taken at the first reading past the stored ξ, not at it
  {
    now = 0;
    const r = mk(front, backendOf(mod, b), 1, A(2), { idHorizon: 1, horizon: 1 });
    const a1 = one(r, "x", "cli", "Go", [1], "a1");
    now = 1000;
    const a2 = one(r, "x", "cli", "Go", [1], "a2");
    const seen2 = [...(r.dr.payload("x")?.mon.seen.cli ?? [])];
    now = 2000;
    const v0 = ver(r, "x");
    const d1 = one(r, "x", "cli", "Go", [1], "a3");
    f.ok(a1.out === "received" && a2.out === "received" && d1.out === "deferred" && d1.d?.reason === "retention" && d1.wait === 63_001 && ver(r, "x") === v0
      && !ids(r, "x", "cli").includes("a3") && !(r.dr.payload("x")?.mon.seen.cli ?? []).includes("a3") && seen2.join() === "a1,a2",
      `${tag} a full port defers a new id until the first instant past the earliest stored ξ (63,001 ms), nothing committed or recorded; its ids not dropped by count (idHorizon 1 and the index horizon R = 1 not applied) (${show(a1)}, ${show(a2)}, ${show(d1)}; seen ${seen2.join()})`);
    now = 65_000;
    const re = one(r, "x", "cli", "Go", [1], "a1"), d2 = one(r, "x", "cli", "Go", [1], "a3");
    f.ok(re.out === "received" && re.replayed && d2.out === "deferred" && d2.wait === 1 && ver(r, "x") === v0,
      `${tag} at ξ, a retry answered from the response index (nothing run or committed), and the new id still deferred, 1 ms (${show(re)}, ${show(d2)})`);
    now = 65_001;
    const t3 = one(r, "x", "cli", "Go", [1], "a3");
    const P = r.dr.payload("x")!;
    f.ok(t3.out === "received" && !t3.replayed && ids(r, "x", "cli").join() === "a2,a3" && !(P.mon.seen.cli ?? []).includes("a1") && P.aged.cli?.B === 5000 && P.aged.cli.mark === 65_001 && P.aged.cli.sh === 5000,
      `${tag} at the first reading past ξ the new id is taken, and what a1's commit added leaves together (its entry, its id); B = τ + σ̂ (${show(t3)}; ${JSON.stringify(P.index.cli)}; ${JSON.stringify(P.aged)})`);
    now = 65_002;
    const again = one(r, "x", "cli", "Go", [1], "a1");
    f.ok(again.out === "deferred" && again.wait === 999, `${tag} the dropped id again: not recorded, so a new id, deferred while the port is full (${show(again)})`);
    now = 66_001;
    const a4 = one(r, "x", "cli", "Go", [1], "a4");
    f.ok(a4.out === "received" && ids(r, "x", "cli").join() === "a3,a4", `${tag} a port with a free slot takes a new id (${show(a4)}; ${ids(r, "x", "cli").join()})`);
    clean(r, "a full port");
  }
  // ---- the index full and the ids not (a committed rejection takes an index slot): deferred
  {
    now = 0;
    const r = mk(front, backendOf(mod, b), 1, A(1));
    const s1 = one(r, "x", "cli", "Stop", [], "s1");
    now = 10;
    const g1 = one(r, "x", "cli", "Go", [1], "g1");
    f.ok(s1.out === "rejected" && g1.out === "deferred" && g1.wait === 64_991, `${tag} a committed rejection fills the index of a port of capacity 1 (not its ids): a new id deferred (${show(s1)}, ${show(g1)})`);
    clean(r, "the index full");
  }
  // ---- the ids full and the index not: ids a run without the option kept with no entry (its horizon 1), stamped as one
  // commit by the first commit under the option, reported when asked again (Q10, whatever evicted holds), and leaving
  // together at their ξ
  {
    now = 0;
    const be = backendOf(mod, b);
    const r0 = new mod.D.DurableRuntime(front, { store: be.forRun(), generation: 1, clock: () => now, transport: () => {}, horizon: 1, onBreach: () => {} });
    r0.start();
    r0.receive("x", "cli", "Go", [1], { id: "l1", retry: true, ack: () => {} });
    now = 10;
    r0.receive("x", "cli", "Go", [1], { id: "l2", retry: true, ack: () => {} });
    now = 20;
    const r = mk(front, be, 2, A(2), { ev0: 1 });
    const n1 = one(r, "x", "cli", "Go", [1], "n1");
    now = 30;
    const l1 = one(r, "x", "cli", "Go", [1], "l1");
    const P = r.dr.payload("x")!;
    now = 40;
    const n2 = one(r, "x", "cli", "Go", [1], "n2");
    now = 65_031;
    const n3 = one(r, "x", "cli", "Go", [1], "n3");
    const Q = r.dr.payload("x")!;
    f.ok(n1.out === "deferred" && n1.wait === 65_001 && l1.out === "error" && /not run \(Q10/.test(l1.err?.message ?? "") && r.breaches.length === 1
      && JSON.stringify(P.aged.cli?.pre?.ids) === '["l1"]' && P.aged.cli.pre?.t === 20 && P.index.cli?.[0]?.x === 65_020 && n2.out === "deferred" && n2.wait === 64_981
      && n3.out === "received" && JSON.stringify(Q.mon.seen.cli) === '["n3"]' && Q.aged.cli?.pre === undefined && Q.aged.cli?.B === 5020 && !r.bad.length,
      `${tag} ids seen with no entry (a run without the option): counted, a new id deferred while they fill the ids (not the index), the old id reported, stamped at the first request's reading (an observation commit before its admission), and leaving together past their ξ (${show(n1)}, ${show(l1)}, ${show(n2)}, ${show(n3)}; ${JSON.stringify(P.aged)}; ${JSON.stringify(Q.aged)}; ${r.bad[0]})`);
  }
  // ---- a unit of k messages takes k slots in each store; a unit over the capacity is refused (nothing committed or
  // recorded, reported); a unit two of whose ids are in the index is a breach, not run, never refused
  {
    now = 0;
    const r = mk(front, backendOf(mod, b), 1, A(3));
    const u12 = unit(r, "x", "cli", ["u1", "u2"]);
    now = 10;
    const u34 = unit(r, "x", "cli", ["u3", "u4"]), u5 = one(r, "x", "cli", "Go", [1], "u5");
    now = 65_000;
    const ru = unit(r, "x", "cli", ["u1", "u2"]), r1 = one(r, "x", "cli", "Go", [1], "u1");
    f.ok(u12.out === "taken" && u34.out === "deferred" && u34.wait === 64_991 && u5.out === "received" && ru.out === "taken" && ru.replayed && r1.out === "received" && r1.replayed,
      `${tag} a unit of 2 takes 2 slots of a port of capacity 3 (the next unit of 2 deferred, a single message taken); its retries answered from its record (${[u12, u34, u5, ru, r1].map(show).join(", ")})`);
    clean(r, "units");
    now = 0;
    const w = mk(front, backendOf(mod, b), 1, A(2));
    const w12 = unit(w, "x", "cli", ["w1", "w2"]);
    now = 10;
    const part = unit(w, "x", "cli", ["w1", "w2", "w3"]);
    f.ok(w12.out === "taken" && part.out === "error" && !(part.err instanceof mod.D.OverCapacity) && /partly taken before/.test(part.err?.message ?? "") && w.breaches.length === 1 && !w.notes.length,
      `${tag} a unit of 3 on a port of capacity 2 two of whose ids are in the index: reported, not run, never 422 (${show(part)})`);
    now = 0;
    const o = mk(front, backendOf(mod, b), 1, A(1));
    const over = unit(o, "x", "cli", ["v1", "v2"]);
    const after = o.store.read("x").state;
    now = 10;
    const v3 = one(o, "x", "cli", "Go", [1], "v3");
    f.ok(over.out === "error" && over.err instanceof mod.D.OverCapacity && after === null && o.notes.some((n) => /more than the port's capacity of 1/.test(n)) && v3.out === "received",
      `${tag} a unit of 2 on a port of capacity 1: refused (OverCapacity, the 422), nothing committed or recorded, reported through onNotice; the port then takes a message (${show(over)}; ${JSON.stringify(o.notes)}; ${show(v3)})`);
    clean(o, "a unit over the capacity");
  }
  // ---- a unit taken under capacity 2, then a restart with capacity 1: its retry answered from its record (never
  // refused), its two ids counted until their ξ (a new id deferred meanwhile), then taken
  {
    now = 0;
    const be = backendOf(mod, b);
    const r1 = mk(front, be, 1, A(2));
    const u = unit(r1, "x", "cli", ["p1", "p2"]);
    now = 10;
    const r = mk(front, be, 2, A(1), { cap: 2 });
    const v0 = ver(r, "x");
    const ru = unit(r, "x", "cli", ["p1", "p2"]);
    const v1 = ver(r, "x");
    now = 20;
    const q1 = one(r, "x", "cli", "Go", [1], "q1");
    now = 65_001;
    const q1b = one(r, "x", "cli", "Go", [1], "q1");
    f.ok(u.out === "taken" && ru.out === "taken" && ru.replayed && v1 === v0 && q1.out === "deferred" && q1.wait === 64_981 && q1b.out === "received" && ids(r, "x", "cli").join() === "q1",
      `${tag} a unit taken under capacity 2, after a restart with capacity 1: its retry answered from its record (no 422), a new id deferred until its ids pass their ξ, then taken (${[u, ru, q1, q1b].map(show).join(", ")}; v ${v0} to ${v1}; ${ids(r, "x", "cli").join()})`);
    clean(r, "a lowered capacity");
  }
  // ---- a unit taken under capacity 2 and E = 10 s, dropped past its ξ; a restart with capacity 1 and E = 60 s: its
  // retry within B + E deferred, not refused
  {
    now = 0;
    const be = backendOf(mod, b);
    const r1 = mk(front, be, 1, A(2, 10_000));
    unit(r1, "x", "cli", ["d1", "d2"]);
    now = 15_001;
    const d3 = one(r1, "x", "cli", "Go", [1], "d3");
    const B1 = r1.dr.payload("x")?.aged.cli?.B;
    now = 20_000;
    const r = mk(front, be, 2, A(1));
    const ru = unit(r, "x", "cli", ["d1", "d2"]);
    f.ok(d3.out === "received" && B1 === 5000 && ru.out === "deferred" && ru.wait === 45_001 && !r.notes.some((n) => /capacity/.test(n)),
      `${tag} a dropped unit of 2 retried after a restart that lowered the capacity to 1 and raised E: deferred until past B + E, not refused (${show(d3)}, B ${B1}, ${show(ru)})`);
    clean(r, "B + E before the capacity");
  }
  // ---- a restart that raises E (60 s to 600 s): a retry of an id the earlier run dropped, and a new id, deferred until
  // the first reading past B + E, nothing committed; then the new id taken
  {
    now = 0;
    const be = backendOf(mod, b);
    const r1 = mk(front, be, 1, A(1));
    one(r1, "x", "cli", "Go", [1], "a1");
    now = 66_000;
    one(r1, "x", "cli", "Go", [1], "a2");
    now = 100_000;
    const r = mk(front, be, 2, A(1, 600_000));
    const v0 = ver(r, "x");
    const ra = one(r, "x", "cli", "Go", [1], "a1"), a3 = one(r, "x", "cli", "Go", [1], "a3");
    now = 131_001;
    const ra2 = one(r, "x", "cli", "Go", [1], "a1");
    const v1 = ver(r, "x");
    now = 605_001;
    const a3b = one(r, "x", "cli", "Go", [1], "a3");
    f.ok(ra.out === "deferred" && ra.wait === 505_001 && a3.out === "deferred" && a3.wait === 505_001 && ra2.out === "deferred" && ra2.wait === 474_000 && v1 === v0 && a3b.out === "received",
      `${tag} after a restart that raises E: a dropped id and a new id deferred until past B + E (605,000), nothing committed, then taken (${[ra, a3, ra2, a3b].map(show).join(", ")})`);
    clean(r, "a raise of E");
  }
  // ---- a restart that lowers σ: no entry dropped before its commit's instant plus E and the larger σ (σ̂, kept)
  {
    now = 0;
    const be = backendOf(mod, b);
    const r1 = mk(front, be, 1, A(4, 10_000, 50_000));
    one(r1, "x", "cli", "Go", [1], "a1");
    now = 1000;
    const r = mk(front, be, 2, A(4, 10_000, 5_000));
    now = 2000;
    one(r, "x", "cli", "Go", [1], "a2");
    now = 60_000;
    const x1 = one(r, "x", "cli", "Go", [1], "a1");
    now = 60_001;
    one(r, "x", "cli", "Go", [1], "a3");
    const after = ids(r, "x", "cli").join();
    now = 62_000;
    const x2 = one(r, "x", "cli", "Go", [1], "a2");
    now = 62_001;
    one(r, "x", "cli", "Go", [1], "a4");
    const P = r.dr.payload("x")!;
    f.ok(x1.replayed && after === "a2,a3" && x2.replayed && ids(r, "x", "cli").join() === "a3,a4" && P.aged.cli?.sh === 50_000 && P.index.cli?.[0]?.s === 50_000,
      `${tag} after a restart that lowers σ (50 s to 5 s): each entry kept until τ + E + σ̂ (σ̂ = 50 s, never lowered), also one committed after the restart (${show(x1)}, ${after}, ${show(x2)}; ${JSON.stringify(P.index.cli)})`);
    clean(r, "a lowered σ");
  }
  // ---- a restart that raises σ alone (5 s to 50 s, E unchanged): no new id deferred by B (B from each dropped commit's
  // own σ̂_c); σ̂ and B the same across a restart and a takeover
  {
    now = 0;
    const be = backendOf(mod, b);
    const r1 = mk(front, be, 1, A(2));
    one(r1, "x", "cli", "Go", [1], "a1");
    now = 70_000;
    const r = mk(front, be, 2, A(2, S60, 50_000));
    const a2 = one(r, "x", "cli", "Go", [1], "a2");
    now = 72_000;
    const a3 = one(r, "x", "cli", "Go", [1], "a3");
    const P = r.dr.payload("x")!;
    now = 80_000;
    const t = mk(front, be, 3, A(2, S60, S5));
    const before = JSON.stringify(t.dr.payload("x")?.aged);
    const a4 = one(t, "x", "cli", "Go", [1], "a4");
    const Q = t.dr.payload("x")!;
    f.ok(a2.out === "received" && a3.out === "received" && P.aged.cli?.B === 5000 && P.aged.cli.sh === 50_000 && before === JSON.stringify(P.aged) && a4.out === "deferred" && Q.aged.cli?.sh === 50_000 && Q.aged.cli.B === 5000,
      `${tag} after a raise of σ alone, no new id deferred by B (B = 5 s from the dropped commit's own σ̂_c); σ̂ and B read the same by a takeover (${[a2, a3, a4].map(show).join(", ")}; ${JSON.stringify(P.aged)}; ${before}; ${JSON.stringify(Q.aged)})`);
    clean(r, "a raised σ");
  }
  // ---- a dedup port: a copy answered from its record; the record the model keeps (L0-F4) stays past τ + E + σ, out of
  // the count; the others leave with their ids at the first reading past ξ; recordHorizon not applied; no Q10 finding
  {
    now = 0;
    const r = mk(echo, backendOf(mod, b), 1, A(4), { recordHorizon: 1, idHorizon: 1 });
    const e1 = one(r, "e", "cli", "Req", [1], "e1");
    now = 10;
    const p1 = one(r, "e", "cli", "Ping", [], "p1");
    now = 20;
    const e3 = one(r, "e", "cli", "Req", [1], "e3");
    now = 25;
    const e5 = one(r, "e", "cli", "Req", [0], "e5");
    now = 30;
    const c1 = one(r, "e", "cli", "Req", [1], "e1");
    const recs0 = r.dr.payload("e")!.inst!.state.dd?.length;
    now = 40;
    const e4 = one(r, "e", "cli", "Req", [1], "e4");
    now = 65_011;
    const e2 = one(r, "e", "cli", "Req", [0], "e2");
    const P = r.dr.payload("e")!;
    now = 65_012;
    const c2 = one(r, "e", "cli", "Req", [0], "e2"), e1b = one(r, "e", "cli", "Req", [1], "e1");
    f.ok(e1.out === "received" && p1.out === "rejected" && e3.out === "received" && e5.out === "received" && c1.out === "received" && c1.replayed && recs0 === 3 && e4.out === "deferred" && e4.wait === 64_961
      && e2.out === "received" && JSON.stringify(P.inst!.state.dd?.map((d) => d.id)) === "[3,4,5]" && JSON.stringify(P.inst!.seen[0].map(([i]) => i)) === '["e3","e5","e2"]'
      && c2.replayed && e1b.out === "received" && !e1b.replayed && !r.breaches.length,
      `${tag} a dedup port of capacity 4: three records kept (recordHorizon 1 and idHorizon 1 not applied), a copy replayed from its record, a committed rejection taking a slot (a new id deferred), the first two commits left at the first reading past their ξ with their ids and records; a dropped id taken anew, no Q10 finding (${[e1, p1, e3, e5, c1, e4, e2, c2, e1b].map(show).join(", ")}; ${JSON.stringify(P.inst!.state.dd)}; ${r.breaches[0]})`);
    clean(r, "a dedup port");
    // the record the model keeps (the last on a plain port: L0-F4) stays past its ξ, out of the count
    now = 0;
    const k = mk(echo, backendOf(mod, b), 1, A(1));
    one(k, "e", "cli", "Req", [1], "k1");
    now = 65_001;
    const kc = one(k, "e", "cli", "Req", [1], "k1");
    const k2 = one(k, "e", "cli", "Req", [0], "k2");
    const Q = k.dr.payload("e")!;
    f.ok(kc.replayed && k2.out === "received" && Q.inst!.state.dd?.length === 1 && JSON.stringify(Q.inst!.seen[0].map(([i]) => i)) === '["k2"]',
      `${tag} the record the model keeps stays past τ + E + σ with its id (a copy replayed), outside the count: a new id taken on capacity 1, and the kept record left once the model leaves it (${show(kc)}, ${show(k2)}; ${JSON.stringify(Q.inst!.seen[0])})`);
    // DEDUP_SVC, capacity 1, repeated exchanges: every new id past the previous one's ξ taken, no stall
    now = 0;
    const s = mk(echo, backendOf(mod, b), 1, A(1, 1000, 0));
    const outs: string[] = [];
    for (let i = 0; i < 6; i++) {
      // at the previous commit's ξ the request is deferred; at the first reading past it, taken, though the model kept
      // the previous record in `last` until this step: that commit's id, entry and record leave at this take
      if (i) { now = i * 1001 - 1; outs.push(`${one(s, "e", "cli", "Req", [i % 2], `s${i}`).out}@ξ`); }
      now = i * 1001;
      outs.push(one(s, "e", "cli", "Req", [i % 2], `s${i}`).out);
      const P = s.dr.payload("e")!;
      outs.push(`${P.inst!.seen[0].length}/${P.inst!.state.dd?.length}/${P.index.cli?.length}`);
    }
    f.ok(outs.join() === ["received", "1/1/1", ...Array.from({ length: 5 }, () => ["deferred@ξ", "received", "1/1/1"]).flat()].join(),
      `${tag} DEDUP_SVC on capacity 1: each request deferred at the previous commit's ξ, taken at the first reading past it, one id, record and entry kept, no stall (${outs.join(", ")})`);
    clean(s, "DEDUP_SVC on capacity 1");
  }
  // ---- a keyed dedup port of capacity 1, E = 60 s, σ = 5 s: conversation 1 at 0, 2 at 66 s (1's commit dropped, B =
  // 5 s); a restart at 100 s with E = 600 s: at most one id counted; conversation 3 deferred until past B + E, then taken
  {
    now = 0;
    const be = backendOf(mod, b);
    const r1 = mk(kecho, be, 1, A(1));
    const c1 = one(r1, "k", "cli", "Req", [1], "q1", "#1");
    now = 66_000;
    const c2 = one(r1, "k", "cli", "Req", [1], "q2", "#2");
    now = 100_000;
    const r = mk(kecho, be, 2, A(1, 600_000));
    const c3 = one(r, "k", "cli", "Req", [1], "q3", "#3"), c1b = one(r, "k", "cli", "Req", [1], "q1", "#1");
    now = 131_000;
    const c3a = one(r, "k", "cli", "Req", [1], "q3", "#3");
    now = 131_001;
    const c3b = one(r, "k", "cli", "Req", [1], "q3", "#3");
    const P = r.dr.payload("k")!;
    f.ok(c1.out === "received" && c2.out === "received" && c3.out === "deferred" && c3.wait === 31_001 && c1b.replayed && c3a.out === "deferred" && c3a.wait === 1 && c3b.out === "received" && !c3b.replayed
      && JSON.stringify(P.index.cli.map((e) => e.ids)) === '[["q1"],["q2"],["q3"]]' && P.aged.cli?.B === null,
      `${tag} a keyed dedup port across a restart that raises E: conversation 1's entry kept by the model, outside the count (its copy replayed), conversation 3 deferred until 131 s and taken at the first reading past it, at most one id counted after every commit (the records the model keeps stay, none dropped: B unset) (${[c1, c2, c3, c1b, c3a, c3b].map(show).join(", ")}; ${JSON.stringify(P.aged)})`);
    clean(r, "a keyed dedup port");
  }
  // ---- its notice is a notice only: one that throws cuts no request
  {
    now = 1000;
    const r = mk(front, backendOf(mod, b), 1, { cli: { expiry: 1000, skew: 0, capacity: 4 } }, { onNotice: () => { throw new Error("the host's notice sink is down"); } });
    const first = one(r, "nx", "cli", "Go", [1], "n1");
    now = 500;
    const second = one(r, "nx", "cli", "Go", [1], "n2");
    f.ok(first.out === "received" && second.err === undefined && second.out !== "error", `${tag} the notice of a clock below the port's floor that throws cuts no request (${first.out}, ${second.out}; ${String(second.err)})`);
  }

  // ---- the host's clock stepping back: reported, never honored (no early drop, no early take); the floor raised by
  // every reading, a deferral read at 100 and a clock at 50 read as 100 within the run; the mark read by a takeover
  {
    now = 0;
    const be = backendOf(mod, b);
    const r = mk(front, be, 1, A(1));
    one(r, "x", "cli", "Go", [1], "b1");
    now = 65_001;
    one(r, "x", "cli", "Go", [1], "b2");
    now = 66_000;
    const d1 = one(r, "x", "cli", "Go", [1], "b3");
    now = 50;
    const d2 = one(r, "x", "cli", "Go", [1], "b3"), rb = one(r, "x", "cli", "Go", [1], "b1");
    const n0 = r.notes.filter((n) => /below the port's floor/.test(n)).length;
    now = 10;
    const t = mk(front, be, 2, A(1));
    const d3 = one(t, "x", "cli", "Go", [1], "b3");
    f.ok(d1.out === "deferred" && d1.wait === 64_002 && d2.out === "deferred" && d2.wait === 64_002 && rb.out === "deferred" && rb.wait === 64_002 && n0 >= 1 && d3.out === "deferred" && d3.wait === 65_001 && t.notes.some((n) => /below the port's floor/.test(n)),
      `${tag} a clock that steps back (66 s, then 50 ms): reported, read as the floor (the deferral the same, the dropped id still deferred), the floor read again by a takeover from the stored mark (${[d1, d2, rb, d3].map(show).join(", ")}; ${n0} notices)`);
    clean(r, "a clock stepping back");
  }
  // ---- a crash at every point of a commit on an aged port, then a takeover: ξ, the mark, B and the deferrals the same
  // as without the crash (the store holds them, or the step is not taken and a retry runs it)
  {
    let points = 0, bad = "";
    for (let k = 1; k < 40; k++) {
      now = 0;
      const be = backendOf(mod, b);
      const r1 = mk(front, be, 1, A(1));
      one(r1, "x", "cli", "Go", [1], "c1");
      now = 65_001;
      let hits = 0, crashed = false, armed = false;
      const r2 = new mod.D.DurableRuntime(front, { store: be.forRun(), generation: 2, clock: () => now, transport: (h) => { h.done("taken"); }, onBreach: () => {},
        hook: () => { if (armed && ++hits === k) { crashed = true; throw new Crash(); } } }, { aged: A(1) });
      r2.start();
      armed = true;
      try { r2.receive("x", "cli", "Go", [1], { id: "c2", retry: true, ack: () => {} }); } catch (e) { if (!(e instanceof Crash)) throw e; }
      if (!crashed) break;
      points++;
      now = 65_002;
      const t = mk(front, be, 3, A(1));
      const again = one(t, "x", "cli", "Go", [1], "c2"), nw = one(t, "x", "cli", "Go", [1], "c3");
      const P = t.dr.payload("x")!;
      // committed before the crash (τ = 65,001, the retry answered from the index) or not (taken by the takeover at 65,002)
      const e = P.index.cli?.[0];
      const ok = again.out === "received" && (e?.t === 65_001 ? again.replayed : !again.replayed && e?.t === 65_002) && e?.t !== undefined && e.x === e.t + 65_000 && e.s === 5000
        && nw.out === "deferred" && nw.wait === e.x + 1 - 65_002 && P.index.cli.length === 1 && P.aged.cli?.B === 5000 && P.aged.cli.mark === e.t && !t.bad.length;
      if (!ok && !bad) bad = `crash at point ${k}: ${show(again)}, ${show(nw)}; ${JSON.stringify(P.index.cli)}; ${JSON.stringify(P.aged)}; ${t.bad[0]}`;
    }
    f.ok(points > 0 && !bad, `${tag} a crash at each of ${points} points of a commit on an aged port, then a takeover: the instants, the mark, B and the deferrals consistent (${bad})`);
  }
  // ---- what a run without the option left (an entry with no stored ξ; ids seen with no entry) stamped once, by an
  // observation commit at the first request under the option that meets it: a new id it defers, retried alone, waits
  // for a fixed instant and is taken at the first reading past it (review of PR #88)
  for (const [what, R0, cap] of [["an entry", 64, 1], ["an entry and an id seen with none", 1, 2]] as const) {
    now = 0;
    const be = backendOf(mod, b);
    const r0 = new mod.D.DurableRuntime(front, { store: be.forRun(), generation: 1, clock: () => now, transport: () => {}, horizon: R0, onBreach: () => {} });
    r0.start();
    for (const id of cap === 1 ? ["o1"] : ["o1", "o2"]) r0.receive("x", "cli", "Go", [1], { id, retry: true, ack: () => {} });
    now = 10;
    const r = mk(front, be, 2, A(cap), { ev0: 1 });
    const v0 = ver(r, "x");
    const n1 = one(r, "x", "cli", "Go", [1], "n1");
    const v1 = ver(r, "x");
    now = 40_000;
    const n2 = one(r, "x", "cli", "Go", [1], "n1");
    const v2 = ver(r, "x");
    now = 65_011;
    const n3 = one(r, "x", "cli", "Go", [1], "n1");
    const P = r.dr.payload("x")!;
    f.ok(n1.out === "deferred" && n1.wait === 65_001 && v1 === v0 + 1 && n2.out === "deferred" && n2.wait === 25_011 && v2 === v1 && n3.out === "received" && !n3.replayed
      && ids(r, "x", "cli").join() === "n1" && P.aged.cli?.B === 5010 && P.aged.cli.pre === undefined,
      `${tag} ${what} of a run without the option, on a port of capacity ${cap}: stamped at the first request's reading by one observation commit, a new id deferred to a fixed instant (65,011), taken at the first reading past it (${[n1, n2, n3].map(show).join(", ")}; v ${v0}, ${v1}, ${v2}; ${JSON.stringify(P.aged)})`);
    clean(r, `${what} of a run without the option`);
  }
  // ---- a settlement that comes in while the window of a unit over the capacity is held (the host's onNotice answers
  // an outstanding hand-off): run once the window is released, the OverCapacity still thrown (review of PR #88)
  {
    now = 0;
    const r: Run = mk(echo, backendOf(mod, b), 1, A(1), { keep: true, onNotice: (n) => { r.notes.push(n); for (const h of r.handed.splice(0)) h.done("taken"); } });
    const e1 = one(r, "e", "cli", "Req", [1], "e1");
    const handed = r.handed.length, open0 = openOf(r.store, "e");
    let err: unknown;
    try { r.dr.receiveUnit("e", "cli", [{ msg: "Req", values: [1], id: "u1" }, { msg: "Req", values: [1], id: "u2" }], { ack: () => {} }); } catch (e) { err = e; }
    const open1 = openOf(r.store, "e");
    f.ok(e1.out === "received" && handed === 1 && open0 === 1 && err instanceof mod.D.OverCapacity && open1 === 0,
      `${tag} a hand-off answered from onNotice while a unit over the capacity holds the window: settled once the window is released, the OverCapacity thrown (${show(e1)}; ${handed} handed; open ${open0} then ${open1}; ${String(err)})`);
  }
  // ---- requests with no id on an aged port: committed, and no entry of the response index (no retry can name one; the
  // index stays bounded by the capacity) (review of PR #88)
  {
    now = 0;
    const r = mk(front, backendOf(mod, b), 1, A(1));
    const outs: string[] = [];
    for (let i = 0; i < 3; i++) { now = i * 10; outs.push(r.dr.receive("x", "cli", "Go", [1], { ack: () => {} }).outcome); }
    const v = ver(r, "x");
    now = 40;
    const a1 = one(r, "x", "cli", "Go", [1], "a1");
    f.ok(outs.join() === "received,received,received" && v === 3 && (r.dr.payload("x")?.index.cli ?? []).length === 1 && ids(r, "x", "cli").join() === "a1" && a1.out === "received",
      `${tag} three requests with no id on a port of capacity 1: each committed, none in the response index; a new id then taken (${outs.join()}; v ${v}; ${JSON.stringify(r.dr.payload("x")?.index.cli)}; ${show(a1)})`);
    clean(r, "requests with no id");
  }
  // ---- an expiry instant ξ or a drop bound plus E that is not a safe integer: E + σ bounded when the runtime is made,
  // and a reading that would make either unsafe refused (a RangeError) before the step, nothing run or committed
  // (review of PR #88)
  {
    let err: unknown;
    try { new mod.D.DurableRuntime(front, { store: backendOf(mod, b).forRun(), generation: 1 }, { aged: { cli: { expiry: Number.MAX_SAFE_INTEGER - 1000, skew: S5 } } }); } catch (e) { err = e; }
    f.ok(err instanceof RangeError && /expiry \+ skew/.test(err.message), `${tag} an expiry plus skew beyond the documented maximum: refused when the runtime is made (${String(err)})`);
    now = Number.MAX_SAFE_INTEGER - 10;
    let ran = 0;
    const r = mk(front, backendOf(mod, b), 1, A(1), { hook: (p) => { if (p === "chi1") ran++; } });
    const handled = handlerRuns(r);
    const v0 = ver(r, "x");
    const h1 = one(r, "x", "cli", "Go", [1], "h1");
    f.ok(h1.out === "error" && h1.err instanceof RangeError && /not a safe integer/.test(h1.err.message) && /ξ|expiry/.test(h1.err.message) && ran === 0 && handled() === 0 && ver(r, "x") === v0,
      `${tag} a reading that makes ξ unsafe: a RangeError before the step (no handler run), nothing committed (${show(h1)}; ${ran} commits begun; ${handled()} handler runs)`);
    now = 0;
  }
  // ---- a retry answered from the response index at a reading that would make ξ unsafe: answered from its record
  // (no step, no commit, so no ξ stored), the reading still raising the floor, so that a new id after it is refused
  // before its step (review of PR #88)
  {
    now = 0;
    let ran = 0;
    const r = mk(front, backendOf(mod, b), 1, A(1), { hook: (p) => { if (p === "chi1") ran++; } });
    const handled = handlerRuns(r);
    const u1 = unit(r, "x", "cli", ["u1"]);
    const v0 = ver(r, "x"), ran0 = ran, h0 = handled();
    now = Number.MAX_SAFE_INTEGER - 10;
    const again = unit(r, "x", "cli", ["u1"]);
    const v1 = ver(r, "x");
    now = 100;
    const n1 = one(r, "x", "cli", "Go", [1], "n1");
    f.ok(u1.out === "taken" && h0 === 1 && again.out === "taken" && again.replayed && v1 === v0
      && n1.out === "error" && n1.err instanceof RangeError && /not a safe integer/.test(n1.err.message) && ver(r, "x") === v0 && ran === ran0 && handled() === h0,
      `${tag} a retry of a committed unit at a reading that would make ξ unsafe: answered from the response index, nothing run or committed; the reading raises the floor, a new id after it refused before its step (${show(u1)}, ${show(again)}, ${show(n1)}; v ${v0}, ${v1}; ${ran - ran0} commits begun; ${handled() - h0} handler runs)`);
    now = 0;
  }
  // ---- the option: set only through the internal entry; refused on a requires port, an unknown port, without E or σ,
  // with a capacity not a whole number of at least 1; a port without it unchanged
  if (b === "memory") {
    const impl = await implGen(mod);
    const bad: [string, Record<string, DurT.AgedPort>, RegExp][] = [
      ["a requires port", { log: { expiry: 1, skew: 0 } }, /requires/],
      ["an unknown port", { nope: { expiry: 1, skew: 0 } }, /not a port/],
      ["no expiry", { cli: { skew: 0 } as DurT.AgedPort }, /expiry.*required/],
      ["no skew", { cli: { expiry: 1 } as DurT.AgedPort }, /skew.*required/],
      ["a capacity of 0", { cli: { expiry: 1, skew: 0, capacity: 0 } }, /capacity/],
      ["a capacity of 1.5", { cli: { expiry: 1, skew: 0, capacity: 1.5 } }, /capacity/],
      ["a negative expiry", { cli: { expiry: -1, skew: 0 } }, /expiry/],
    ];
    for (const [what, aged, re] of bad) {
      let err: unknown;
      try { new mod.D.DurableRuntime(impl, { store: new mod.S.MemoryStore(), generation: 1 }, { aged }); } catch (e) { err = e; }
      f.ok(err instanceof Error && re.test(err.message), `the option aged with ${what}: refused when the runtime is made (${String(err)})`);
    }
    // a port without the option: Q10's count horizons, unchanged
    now = 0;
    const r = mk(front, backendOf(mod, b), 1, { cli: { expiry: 1, skew: 0, capacity: 1 } }, { idHorizon: 1 });
    one(r, "x", "adm", "Go", [1], "m1"); one(r, "x", "adm", "Go", [1], "m2");
    const Pm = r.dr.payload("x")!;
    f.ok(JSON.stringify(Pm.mon.seen.adm) === '["m2"]' && Pm.index.adm?.length === 2 && Pm.aged.adm === undefined, `a port without the option keeps its count horizons (idHorizon 1 on its ids, R on its index: ${JSON.stringify(Pm.mon.seen.adm)}; ${JSON.stringify(Pm.index.adm)})`);
  }
  // ---- over HTTP, with keys (durable-op6.md 11.5 to 11.7): a deferral is a 503 with Retry-After and retry_in, signed,
  // nothing committed; a unit over the capacity a 422 runtime.unit_over_capacity, signed, nothing committed or recorded,
  // which the VIZ sender takes as a refusal (handed again within its tries, then settled lost on its loss budget) and
  // its queue goes on; a unit taken under capacity 2 whose answer is lost, retried after a restart with capacity 1,
  // answered from its record and settled taken
  {
    const sink = await sinkGen(mod), sender = await generatedFor(mod, load(AGED_SENDER_SVC, COMP), "aged-sender");
    const pair = () => crypto.generateKeyPairSync("ed25519");
    const kA = pair(), kB = pair();
    const servers: HttpT.DurableHttp[] = [];
    const cli = await recorder(), fake = await fakeServer();
    const beA = backendOf(mod, b), beB = backendOf(mod, b);
    let nowB = 1000;
    const notesB: string[] = [];
    const gens = new Map<unknown, number>();
    const serveAged = async (g: Generated, be: typeof beA, o: Partial<HttpT.DurableHttpOptions>, aged?: Record<string, DurT.AgedPort>) => {
      const n = (gens.get(be) ?? 0) + 1;
      gens.set(be, n);
      const opts: HttpT.DurableHttpOptions = { store: be.forRun(), generation: n, peers: {}, clock: () => 1000, onBreach: () => {}, onNotice: () => {}, ...o };
      if (aged) mod.D.internalOf.set(opts, { aged });
      const s = await mod.H.serveDurable(g, opts);
      servers.push(s);
      return s;
    };
    try {
      const sidA = (await serveAged(sender, beA, { peerAuth: "none" })).runtime.storeId;
      const sidB = (await serveAged(sink, beB, { peerAuth: "none" })).runtime.storeId;
      for (const s of servers.splice(0)) await s.close();
      const authB: HttpT.PeerAuth = { key: kB.privateKey, peers: { [sidA]: kA.publicKey } };
      const optsB = (): Partial<HttpT.DurableHttpOptions> => ({ peerAuth: authB, clock: () => nowB, onNotice: (n) => { notesB.push(n); } });
      const LOG = (C: number) => ({ log: { expiry: S60, skew: S5, capacity: C } });
      let B = await serveAged(sink, beB, optsB(), LOG(1));
      // a scripted VIZ sender's requests, signed with A's key: a single message and a unit
      const sone = (x: string, id: string, gen = 1) => sreq(`/v0/${x}/log/Put`, { store: sidA, gen, key: kA.privateKey, id, body: { n: 1 } });
      const sunit = (x: string, ids: string[]): SReq => {
        const p = `/v0/${x}/log`;
        const body = Buffer.from(JSON.stringify({ messages: ids.map((id) => ({ message: "Put", id, fields: { n: 1 } })) }));
        const h: Record<string, string> = { "content-type": "application/json", "viz-store": sidA, "viz-generation": "1" };
        h["viz-signature"] = crypto.sign(null, tReq("POST", p, h, body), kA.privateKey).toString("base64");
        return { p, h, body };
      };
      const verB = (x: string) => beB.now().read(x).state?.v ?? 0;
      const q1 = sone("w", "w1"), q2 = sone("w", "w2");
      const a1 = await sendS(B.url, q1);
      nowB = 2000;
      const v1 = verB("w");
      const a2 = await sendS(B.url, q2);
      const j2 = JSON.parse(a2.body.toString("utf8")) as { outcome?: string; reason?: string; retry_in?: number };
      f.ok(a1.status === 200 && a2.status === 503 && j2.outcome === "deferred" && j2.reason === "retention" && j2.retry_in === 64_001 && a2.headers["retry-after"] === "64"
        && answerVerifies(a2, { method: "POST", ...q2 }, kB.publicKey) && verB("w") === v1 && !(B.runtime.payload("w")?.index.log ?? []).some((e) => e.ids.includes("w2")),
        `${tag} over HTTP, a new id on a full port: 503 deferred, reason retention, retry_in 64,001 ms and Retry-After 64 s, signed, nothing committed or recorded (${a2.status} ${a2.body.toString()} ${JSON.stringify(a2.headers)})`);
      const u = sunit("z", ["z1", "z2"]);
      const a3 = await sendS(B.url, u);
      f.ok(a3.status === 422 && codeOfRaw(a3) === mod.H.UNIT_OVER_CAPACITY && answerVerifies(a3, { method: "POST", ...u }, kB.publicKey) && beB.now().read("z").state === null && notesB.some((n) => /capacity of 1/.test(n)),
        `${tag} over HTTP, a unit of 2 on a port of capacity 1: 422 runtime.unit_over_capacity, signed, nothing committed, reported (${a3.status} ${a3.body.toString()})`);
      // the VIZ sender: its unit of 2 refused (422) within its tries, settled lost on its loss budget; its queue goes on
      fake.target = B.url;
      const authA: HttpT.PeerAuth = { key: kA.privateKey, peers: { [sidB]: kB.publicKey } };
      const A = await serveAged(sender, beA, { peerAuth: authA, peers: { cli: cli.url, log: fake.url }, retryDelay: 20, attempts: 2, timeout: 3000 });
      const sent = (e: string) => fake.reqs.filter((q) => q.e === e).length;
      const open = (x: string) => openOf(beA.now(), x);
      await post(A.url, "/v0/s/cli/Go", { n: 1 }, { "message-id": "s-1" });
      const settled = await until(() => open("s") === 0 && sent("s") === 2);
      const lostFound = beB.now().read("s").state === null;
      f.ok(settled && lostFound, `${tag} the VIZ sender's unit of 2 on a port of capacity 1: refused (422) at each of its 2 tries, settled lost on its loss budget, nothing committed at the receiver (${sent("s")} tries; ${open("s")} open)`);
      await B.close();
      B = await serveAged(sink, beB, optsB(), LOG(2));
      fake.target = B.url;
      await post(A.url, "/v0/s/cli/Go", { n: 1 }, { "message-id": "s-2" });
      const next = await until(() => open("s") === 0 && (B.runtime.payload("s")?.index.log ?? []).length === 1);
      f.ok(next, `${tag} the sender's next unit on that queue handed and taken (no stall) once the receiver's capacity is 2 (${open("s")} open)`);
      // a unit of 2 taken under capacity 2, its answer lost (the connection cut after the receiver answered); a restart
      // with capacity 1: the sender's copy answered from the unit's record (no 422), settled taken
      fake.by.set("y", (q, res) => {
        if (q.n > 1) { void forwardTo(fake.target, q, res); return; }
        void (async () => {
          await rawSend(fake.target, q.path, Object.fromEntries(Object.entries(q.headers).filter(([k]) => k.startsWith("viz-") || PASS_REQ.includes(k))), q.body);
          await B.close();
          B = await serveAged(sink, beB, optsB(), LOG(1));
          fake.target = B.url;
          res.destroy();
        })();
      });
      await post(A.url, "/v0/y/cli/Go", { n: 1 }, { "message-id": "y-1" });
      const done = await until(() => open("y") === 0 && sent("y") >= 2, 5000);
      const PB = B.runtime.payload("y");
      f.ok(done && (PB?.index.log ?? []).length === 1 && PB?.index.log[0].ids.length === 2 && !notesB.some((n) => /'y'/.test(n) && /capacity/.test(n)),
        `${tag} a unit taken under capacity 2 whose answer was lost, its copy after a restart with capacity 1: answered from its record (no 422), settled taken (${sent("y")} tries; ${open("y")} open; ${JSON.stringify(PB?.index.log)})`);
      // a new id at that receiver: deferred while the unit's two ids count, taken at the first reading past their ξ
      const gA = A.runtime.g;
      const qn = sone("y", "y9", gA);
      const d = await sendS(B.url, qn);
      const xi = PB?.index.log[0].x ?? 0;
      nowB = xi + 1;
      const t = await sendS(B.url, sone("y", "y9", gA));
      f.ok(d.status === 503 && t.status === 200 && JSON.stringify(B.runtime.payload("y")?.index.log.map((e) => e.ids)) === '[["y9"]]',
        `${tag} and a new id deferred while its two ids count, then taken past their ξ (${d.status} ${d.body.toString()}; ${t.status} ${t.body.toString()})`);
    } finally {
      for (const s of servers) await s.close().catch(() => {});
      await cli.close(); await fake.close();
    }
  }
  // ---- the option is internal until item 9's M3: serveDurable refuses it, and the public option types have no `aged`
  if (b === "memory") {
    const sink = await sinkGen(mod);
    let err: unknown;
    try {
      const s = await mod.H.serveDurable(sink, { store: new mod.S.MemoryStore(), generation: 1, peers: {}, peerAuth: "none", onNotice: () => {}, aged: { log: { expiry: 1, skew: 0 } } } as unknown as HttpT.DurableHttpOptions);
      await s.close();
    } catch (e) { err = e; }
    f.ok(err instanceof TypeError && /aged/.test(err.message), `serveDurable refuses an option 'aged' (${String(err)})`);
    const probe = agedTypeProbe(mod);
    f.ok(probe.length === 0, `the public option types (DurableOptions, DurableHttpOptions) have no 'aged', nor RuntimeOptions' retention an 'age': ${probe.join("; ")}`);
    // the 0.1 runtime (a public export): a host's key `age` in `retention` refused, so no host drops ids and records by
    // age with no count, monitor or expiry check
    let err0: unknown;
    try { new mod.R.Runtime(sink, { retention: { ids: 1, records: 1, age: () => [["m1"]] } } as unknown as RtT.RuntimeOptions); } catch (e) { err0 = e; }
    f.ok(err0 instanceof TypeError && /'age'/.test(err0.message), `the 0.1 runtime refuses a key 'age' in its option retention (${String(err0)})`);
  }
}

/** a type test, compiled against `mod`'s sources: `aged` is not a key of `DurableOptions` nor of `DurableHttpOptions`,
 *  nor `age` of the 0.1 runtime's `retention` (the option is internal until item 9's M3). The diagnostics, empty when
 *  it holds */
function agedTypeProbe(mod: Mod): string[] {
  const dir = path.join(tmp(), "types", mod.name);
  fs.mkdirSync(dir, { recursive: true });
  const probe = path.join(dir, "probe.ts");
  const at = (...p: string[]) => JSON.stringify(path.join(mod.src, ...p).replace(/\\/g, "/"));
  fs.writeFileSync(probe, `import type { DurableHttpOptions } from ${at("runtime", "http.js")};
import type { DurableOptions } from ${at("runtime", "durable", "index.js")};
import type { RuntimeOptions } from ${at("runtime", "index.js")};
export const a: "aged" extends keyof DurableHttpOptions ? 1 : 0 = 0;
export const b: "aged" extends keyof DurableOptions ? 1 : 0 = 0;
export const c: "age" extends keyof NonNullable<RuntimeOptions["retention"]> ? 1 : 0 = 0;
`);
  const prog = ts.createProgram([probe], { module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, target: ts.ScriptTarget.ES2022, strict: true, noEmit: true, skipLibCheck: true, types: [] });
  return prog.getSemanticDiagnostics(prog.getSourceFile(probe)).map((d) => ts.flattenDiagnosticMessageText(d.messageText, " "));
}

// ---------------------------------------------------------------------------------------------------------------

type Gate = (mod: Mod, f: Fails) => Promise<void>;
const GATES: [string, Gate][] = [
  ["scenario", gateScenario], ["publish", gatePublish], ["unit", gateUnit], ["restart", gateRestart], ["fence", gateFence], ["r6", gateR6], ["clock", gateClock], ["ack", gateAck],
  ["r3", both(gateR3)], ["ol", both(gateOL)], ["f3", both(gateF3)], ["copies", both(gateCopies)], ["settle", both(gateSettle)], ["owes", both(gateOwes)], ["edges", both(gateEdges)], ["nested", both(gateNested)], ["identity", gateIdentity], ["http", both(gateHttp)], ["peer-auth", both(gatePeerAuth)], ["peer-handoffs", both(gatePeerHandoffs)], ["peer-waits", both(gatePeerWaits)], ["retention", both(gateRetention)], ["refused", gateRefused], ["order", gateOrder], ["g1x", gateG1x], ["f1", gateF1], ["owes-rate", both(gateOwesRate)], ["g1-engine", gateG1Engine], ["g1", gateG1],
];


const reportOf = (n: string) => (n === "g1" ? g1Report : n === "g1-engine" ? g1EngineReport : n === "identity" ? identityReport : n === "nested" ? nestedReport : "");
const gateLine = (n: string, fails: string[], secs: number, report: string) =>
  `  ${fails.length ? "FAIL" : "ok  "} ${n} (~${secs.toFixed(1)} s)${report ? `: ${report}` : ""}${fails.map((x) => `\n         ${x}`).join("")}`;
const throwsText = (e: unknown) => `throws: ${(e as Error).stack?.split("\n").slice(0, 4).join(" | ")}`;
async function attempt(mod: Mod, g: Gate, all = false): Promise<string[]> {
  const f = new Fails(all);
  gateWatch.reset();
  try { await g(mod, f); } catch (e) { f.list.push(throwsText(e)); }
  // PO11: every StepError a durable runtime threw in the gate has the id of each of its breaches' records
  const gap = gateWatch.found();
  if (gap) f.list.push(gap);
  return f.list;
}
const gateOf = (n: string) => GATES.find(([m]) => m === n)![1];
type MutantResult = { n: string; fails: string[] } | null;
/** the gate written for a mutation, where the gates before it take long: it runs first, then the others in their order (a
 *  mutation it does not fail meets every gate all the same) */
const OWN_GATE: Record<string, string[]> = {
  "f3": [
    "hook-late-detached", "hook-clock-detached", "hook-counter-detached", "hook-external-detached", "hook-fresh-detached",
    "hook-key-detached", "hook-copies-detached", "hook-outside-detached", "hook-schedule-detached",
    "hook-external-durable-detached", "hooks-of-a-copy", "hooks-of-the-adapter", "hooks-of-the-durable-adapter",
    "hooks-own-alone", "hooks-unbound", "hooks-getter-apart", "hook-pure-again-detached", "hook-owed-detached",
    "hook-deferred-detached", "hook-store-breach-detached", "hook-point-detached", "hook-observe-detached",
    "hook-unknown-detached", "hook-lost-detached", "hook-lost-tested-before", "hook-error-detached",
    "late-hook-read-once", "late-entered-untold", "late-all-entered-first", "told-breach-by-presence",
    "told-error-by-presence", "told-refusal-by-presence", "told-refusal-by-presence-durable",
    "told-commit-by-presence", "view-tells-the-host",
    "responses-timeout-forgets", "responses-tick-outside-forgets", "responses-tick-outside-told",
    "responses-entered-after-hook", "tick-clock-back", "tick-clock-back-observed", "tick-before-ranges-refused", "tick-before-ranges-passes", "unit-key-asked-again",
    "steperror-ids-equal-exchanged",
  ],
  "copies": [
    "record-gone-told",
  ],
  "settle": [
    "count-handed-owed",
    "restart-started-early",
  ],
  "clock": [
    "notice-less-dropped",
    "notice-recursive", "notice-slew-third", "notice-grain-95", "notice-reads-exchanged",
    "notice-small-step-silent", "notice-slewed-clock", "notice-coarse-clock", "notice-step-back-once",
  ],
  "owes-rate": [
    "owed-wake-late", "unknown-wake-quarter-short",
    "owes-cut-at-once", "owed-wake-halved", "unknown-wake-halved", "unknown-unheld", "unknown-wakes-add-up",
    "unknown-held-from-steps",
    "owes-refused-at-once", "owes-violation-at-once", "owes-throw-at-once",
    "owes-refused-dropped", "owed-wake-at-once", "clock-back-others",
  ],
  "edges": [
    "copies-asked-again", "copies-answer-undefined", "copies-step-unseen", "copies-hand-off-unseen", "copies-quarantine-unseen",
    "chain-recursion", "chain-cut-short", "several-in-a-ring", "http-chain-recursion",
    "disarm-restarted", "pause-timeout-no-step", "pause-replay-no-step", "quarantine-reports-the-rest",
    "quarantine-arms-the-rest", "breach-listing-no-error",
  ],
  "nested": [
    "entry-errors-swallowed-given", "entry-breach-dropped", "breach-stops-run",
    "error-of-another-cuts", "breach-of-another-cuts-step", "settlement-no-drain",
    "entry-stale-of-another-run", "entry-through-itself-only", "entry-through-taken-off", "notice-first-error-only",
    "externals-frozen-refused", "copies-entry-unseen", "pump-unchecked",
    "restart-breach-let-through", "tick-refusal-lost", "pause-rejected-step",
  ],
  "owes": [
    "tick-told-not-owed",
    "tick-clock-back-unmarked", "pause-unit-no-step", "pause-timer-no-step", "covered-any-mark",
    "frozen-error-replaced", "error-half-attached", "error-getter-thrown", "frozen-ids-assigned", "stop-arms-the-rest", "stop-reports-the-rest",
    "drain-settlement-cuts", "restart-errors-before-breach", "step-timers-stale", "pause-twice-by-step", "owed-error-swallowed", "settlement-error-of-another", "entry-through-cause-bare", "external-came-lost",
    "clock-error-of-another", "settlement-pumps-all", "pump-forgets-cut",
    "pause-ignored-by-wakes", "pause-holds-steps", "pause-outlives-hand-off", "pause-refused-step",
    "entry-finding-lost", "clock-back-shows-runtime", "entry-cause-stale", "entry-hook-undefined-stale",
    "entry-both-stale", "refused-firing-no-drain", "thrown-firing-no-drain",
    "clock-back-timer-only", "entry-hook-stale", "entry-hook-own-taken", "entry-own-error-lost",
    "entry-refusal-lost", "steperror-first-hook-only", "steperror-hook-full",
    "notice-first-only", "entry-cause-again", "entry-error-itself", "restart-cut-unowed",
    "publisher-cut-unowed", "publisher-handed-owed", "clock-back-unmarked", "entry-first-error-only", "entry-errors-lost", "entry-errors-stale", "entry-errors-through-lost", "entry-errors-over", "owes-dropped-mid-payment", "owes-dropped-nested", "payment-recheck-dropped", "payment-unknown-host-lost", "payment-cut-by-unknown", "tick-breach-unidentified", "owes-loss-unpaid", "owed-told-quarantined",
    "payment-arms-stale",
    "restart-breach-cuts", "restart-breach-hook-lost", "fenced-notice-lost", "owes-units-dropped", "owes-units-for-ever", "owes-settlement-unpaid", "owes-unknown-unpaid", "owes-stale-unpaid", "owes-tick-report-cuts", "owes-unchecked", "owes-forgets-flight", "owes-rest-arms-only", "owes-clock-at-once", "host-error-swallowed", "host-error-unheld", "clock-reading-unmarked", "aged-xi-unmarked", "owed-error-value", "owed-hook-hides", "owed-told-after-stop", "breach-of-another-cuts",
    "owes-read-unmarked", "owes-stops-unmarked", "owes-commit-unmarked", "owes-clock-unmarked", "owes-not-told", "owes-not-paid", "owes-rest-drains", "owes-tick-unpaid", "owes-dropped-before-read", "owes-reported-twice", "owes-refused-unpaid",
  ],
  "refused": [
    "violation-committed", "deferral-committed", "unit-violation-committed", "stale-timer-commits", "no-K0",
    "conflict-passes", "commit-fenced-goes-on", "publish-unchecked", "quarantine-ignored", "check-snapshot-old",
    "late-answer-settles", "nested-entry-taken", "index-conversation-ignored",
  ],
  "peer-waits": [
    "refused-held-until-step",
    "waits-per-port", "deferred-wakes-add-up", "refused-wakes-add-up", "wake-second-part-kept",
    "http-several-first", "http-wake-host-error-silent", "http-timer-breach-hook-silent",
    "http-answered-error-told", "http-breach-told-twice", "http-stop-told",
    "http-breach-past-take-silent", "http-breach-report-silent", "http-breach-hook-silent", "http-owed-hook-first",
    "restart-store-error-first", "http-restart-clock-fails", "http-restart-host-serves", "http-restart-silent", "http-request-error-silent", "http-request-store-error-silent", "http-request-host-error-silent", "entry-undefined-lost", "http-timer-host-error-silent", "http-timer-error-silent", "http-owed-hook-dropped", "no-peer-constant-delay", "dot-segment-keys-silent",
    "http-clock-timer-lost", "http-arm-clock-lost", "http-restart-one-read", "stale-fenced-silent", "fence-said-early", "rounds-forgotten-on-answer", "rounds-forgotten-on-unknown", "rounds-unbounded", "rounds-bound-low", "rounds-zero-delay", "no-peer-at-retry-delay", "refused-told-once-a-run", "dot-segment-signed", "leap-second-short", "leap-second-to-come-unread", "retry-after-century-unread", "error-after-answer-silent",
    "recorded-not-run-again", "recorded-not-run-unheld", "refused-at-retry-delay", "refused-unheld", "refused-silent",
    "refused-each-round", "step-error-coded", "refusal-500-unknown", "recorded-not-run-none",
    "wake-rearmed-once", "wakes-pile-up", "wake-quarantined",
    "receiver-403-late", "dot-segment-sent", "fence-unsaid", "retry-after-leap-second", "owed-no-wake",
  ],
  "peer-handoffs": [
    "handoff-body-string", "untravelled-cause-unnamed", "retry-after-any-date", "retry-after-asctime-unread",
    "retry-after-impossible-date", "retry-after-century", "timeout-over-longest-timer", "peer-key-private-encoded", "pause-over-longest-timer",
    "receiver-403-silent", "receiver-403-every", "receiver-403-unbounded", "recorded-not-run-uncoded",
    "recorded-not-run-refusal", "unit-deferral-no-retry-after", "peer-key-private", "peer-auth-any-object",
    "peer-auth-field-unread", "notice-rejection-unhandled", "retry-after-number-read", "retry-after-asctime-zone",
    "retry-after-dates-ignored", "retry-after-fifty-years", "strangers-hide-peers", "strangers-one",
    "recorded-not-run-dedup-uncoded", "peer-key-private-inner", "peer-key-private-crypto", "peer-auth-after-start",
    "peer-auth-one-realm", "untravelled-causes-exchanged", "peer-key-private-pem",
  ],
};
{
  const lost = Object.entries(OWN_GATE).flatMap(([g, xs]) => (GATES.some(([m]) => m === g) ? xs.filter((x) => !MUTATIONS.some((m) => m.name === x)) : [g]));
  const twice = MUTATIONS.filter((m, k) => MUTATIONS.findIndex((n) => n.name === m.name) !== k).map((m) => m.name);
  if (twice.length) throw new Error(`two mutations have one name (a name selects one, and is its source's directory): ${twice.join(", ")}`);
  if (lost.length) throw new Error(`OWN_GATE names what does not exist: ${lost.join(", ")}`);
}
/** a mutation stops at the first gate it fails, its own first, then in the order of the gates */
async function mutantRun(mu: Mutation, gates: string[]): Promise<MutantResult> {
  const mod = await loadMod(mu);
  const own = gates.find((g) => OWN_GATE[g]?.includes(mu.name));
  for (const n of own ? [own, ...gates.filter((g) => g !== own)] : gates) { const fails = await attempt(mod, gateOf(n)); if (fails.length) return { n, fails }; }
  return null;
}
/** prints a mutation's lines; true when it counts as a failure of the suite */
function mutantLines(mu: Mutation, res: MutantResult, only: string | undefined): boolean {
  console.log(`  ${res ? "ok  " : only ? "--  " : "FAIL"} ${mu.name}: ${mu.what}: ${res ? `fails ${res.n}` : only ? `survives gate ${only}` : "passes every gate"}`);
  if (res) console.log(`         ${res.fails[0]}`);
  // a mutation must fail a gate of the full suite; with --gate, surviving the one gate is reported, not failed
  return !res && !only;
}
const CODE_HEADER = "the durable runtime's code:";
const MUTANTS_HEADER = "the mutations of G6 that M4a, M4b-1, M4b-2 and M4c carry; each must fail a gate (a mutation stops at the first gate it fails):";

async function main(): Promise<number> {
  checkArgs(["quick", "no-mutants"], { gate: GATES.map(([n]) => n), mutant: MUTATIONS.map((m) => m.name), pair: pairs().map((n) => n.name), jobs: /^[1-9]\d*$/ });
  const only = argOf("gate"), onlyMutant = argOf("mutant");
  const noMutants = process.argv.includes("--no-mutants");
  // a selection that runs nothing is an error, never an empty pass
  if (only && !GATES.some(([n]) => n === only)) throw new Error(`unknown gate ${only}; the gates: ${GATES.map(([n]) => n).join(", ")}`);
  if (onlyMutant && !MUTATIONS.some((m) => m.name === onlyMutant)) throw new Error(`unknown mutation ${onlyMutant}; the mutations: ${MUTATIONS.map((m) => m.name).join(", ")}`);
  if (onlyMutant && noMutants) throw new Error("--mutant and --no-mutants exclude each other");
  const pair = argOf("pair");
  if (pair && !pairs().some((n) => n.name === pair)) throw new Error(`unknown pair ${pair}; the pairs: ${pairs().map((n) => n.name).join(", ")}`);
  // (g1 alone reads it: g1-engine plays a list of its own)
  if (pair && only && only !== "g1") throw new Error(`--pair selects a pair of the gate g1, not of ${only}`);
  const lost = QUICK_G1.filter((q) => !pairs().some((n) => n.name === q));
  if (lost.length) throw new Error(`--quick names pairs that do not exist: ${lost.join(", ")}`);
  const jobsArg = argOf("jobs");
  if (jobsArg !== undefined && !/^[1-9]\d*$/.test(jobsArg)) throw new Error(`--jobs takes a whole number of workers, 1 or more (got ${jobsArg})`);
  const jobs = jobsArg ? Number(jobsArg) : Math.max(1, Math.min(10, os.availableParallelism() - 1));
  const gates = GATES.filter(([n]) => !only || n === only);
  const mutants = noMutants ? [] : MUTATIONS.filter((m) => !onlyMutant || m.name === onlyMutant);
  if (jobs > 1) return mainParallel(jobs, onlyMutant ? [] : gates.map(([n]) => n), gates.map(([n]) => n), mutants, only);
  let failed = 0;
  const t0 = performance.now();
  if (!onlyMutant) {
    console.log(CODE_HEADER);
    const mod = await loadMod();
    for (const [n, g] of gates) {
      const t = performance.now();
      const fails = await attempt(mod, g, true);
      console.log(gateLine(n, fails, (performance.now() - t) / 1000, reportOf(n)));
      if (fails.length) failed++;
    }
  }
  if (!noMutants) {
    console.log(MUTANTS_HEADER);
    for (const mu of mutants) if (mutantLines(mu, await mutantRun(mu, gates.map(([n]) => n)), only)) failed++;
  }
  console.log(failed ? `durable-runtime: ${failed} FAILED` : `durable-runtime: ${passed({ gate: only, code: !onlyMutant, mutants: mutants.length, one: onlyMutant })} (~${((performance.now() - t0) / 1000).toFixed(1)} s)`);
  return failed ? 1 : 0;
}

// ---------------------------------------------------------------------------------------------------------------
// --jobs N: the same gates and mutations on N worker processes (this file, forked), each unit independent: the gates
// on the code but g1 and g1-engine (one unit, in their order), each mutation (its gates in their order, up to the
// first it fails), and g1 and g1-engine in parts of a pair's traces. The results are printed in the order of the run
// on one process, and a gate's report, tallies and failures are those of that run: the parts' failures and reasons
// are put back in the order of their traces, and a part with a failure is run again with each trace's entities
// numbered as on one process (the numbers show in some failures). Each part has the checks `attempt` adds to every
// gate (`gateWatch`, reset before the part and read after it), and their first finding fails the gate as there.

const WORKER = "VIZ_DURABLE_RUNTIME_WORKER";
const G1_SPECS: Record<string, G1Spec> = { "g1": G1_SPEC, "g1-engine": G1_ENGINE_SPEC };
type Unit =
  | { kind: "code"; gates: string[] }
  | { kind: "count"; gate: string; pair: number }
  | { kind: "part"; gate: string; pair: number; k: number; of: number; eAt?: [number, number][] }
  | { kind: "mutant"; name: string; gates: string[] };
interface PartResult {
  kind: "part"; name: string; total: number; secs: number; t: Omit<G1Tally, "reasons" | "reasonAt">; reasons: [string, number, number][];
  tally: { breaches: number; copied: number; replayed: number }; starts: [number, number][]; fails: [number, string][]; thrown?: [number, string];
  /** the first finding of the checks every gate has (`gateWatch`), with the trace it was found in */
  gap?: [number, string];
}
type Result =
  | { kind: "code"; gates: { n: string; fails: string[]; secs: number; report: string }[] }
  | { kind: "count"; selected: number }
  | PartResult
  | { kind: "mutant"; res: MutantResult }
  | { kind: "error"; text: string };

/** a part's failures, with the trace each is about; the first four of each pair are all the whole gate can print */
class PartFails extends Fails {
  cur = -1;
  recs: [number, string][] = [];
  private seen = new Map<string, number>();
  constructor() { super(true); }
  override ok(cond: boolean, what: string) {
    if (cond) return cond;
    const k = /^\S+/.exec(what)?.[0] ?? "";
    const n = (this.seen.get(k) ?? 0) + 1;
    this.seen.set(k, n);
    if (n <= 4) this.recs.push([this.cur, what]);
    return cond;
  }
}

let codeMod: Promise<Mod> | null = null;
async function runUnit(u: Unit): Promise<Result> {
  if (u.kind === "mutant") return { kind: "mutant", res: await mutantRun(MUTATIONS.find((m) => m.name === u.name)!, u.gates) };
  const mod = await (codeMod ??= loadMod());
  if (u.kind === "code") {
    const out: { n: string; fails: string[]; secs: number; report: string }[] = [];
    for (const n of u.gates) {
      const t = performance.now();
      const fails = await attempt(mod, gateOf(n), true);
      out.push({ n, fails, secs: (performance.now() - t) / 1000, report: reportOf(n) });
    }
    return { kind: "code", gates: out };
  }
  const s = G1_SPECS[u.gate]!, n = s.list()[u.pair]!;
  // a pair whose traces cannot be found is one part, which throws where the run on one process does
  if (u.kind === "count") { try { return { kind: "count", selected: Math.ceil(tracesOf(n).length / traceStep(n, s.opts)) }; } catch { return { kind: "count", selected: 0 }; } }
  const f = new PartFails(), tally = { breaches: 0, copied: 0, replayed: 0 };
  // the checks `attempt` adds to a gate, on the part: the watch's first finding, with the trace it was found in
  let gap: [number, string] | undefined;
  const note = () => { const w = gateWatch.found(); if (w !== undefined && !gap) gap = [f.cur, w]; };
  const part: G1Part = { k: u.k, of: u.of, ...(u.eAt ? { eAt: new Map(u.eAt) } : {}), onTrace: (ti) => { note(); f.cur = ti; }, starts: [] };
  const t0 = performance.now();
  let thrown: [number, string] | undefined;
  gateWatch.reset();
  try { await g1Pairs(mod, f, [n], { ...s.opts, check: checkAll(f, tally), part }); } catch (e) { thrown = [f.cur, throwsText(e)]; }
  note();
  const t = part.tally!;
  let total = 0;
  try { total = tracesOf(n).length; } catch { /* reported by the part that throws */ }
  const { reasons, reasonAt, ...counts } = t;
  return {
    kind: "part", name: n.name, total, secs: (performance.now() - t0) / 1000, t: counts, reasons: [...reasons].map(([r, c]) => [r, c, reasonAt.get(r)!]),
    tally, starts: part.starts!, fails: f.recs, ...(thrown ? { thrown } : {}), ...(gap ? { gap } : {}),
  };
}

async function workerMain(): Promise<void> {
  const leave = () => { if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true }); process.exit(0); };
  process.on("disconnect", leave);
  process.on("message", (m: { id: number; unit: Unit } | null) => {
    if (m === null) return leave();
    runUnit(m.unit).then((r) => r, (e: unknown) => ({ kind: "error", text: String((e as Error)?.stack ?? e) }) as Result)
      .then((r) => process.send!({ id: m.id, r }));
  });
}

/** the workers: a unit goes to a free worker, which takes first a waiting part of a pair it has already loaded (its
 *  traces and generated module are kept per process) among the next few */
class Pool {
  private queue: { id: number; unit: Unit; key?: string; done: (r: Result) => void }[] = [];
  private workers: { c: ChildProcess; job?: { id: number; unit: Unit; done: (r: Result) => void }; keys: Set<string> }[] = [];
  private ids = 0;
  constructor(private size: number, private keyOf: (u: Unit) => string | undefined) {}
  run(unit: Unit, front = false): Promise<Result> {
    return new Promise((done) => {
      const job = { id: ++this.ids, unit, key: this.keyOf(unit), done };
      if (front) this.queue.unshift(job); else this.queue.push(job);
      this.pump();
    });
  }
  private spawn() {
    const c = fork(fileURLToPath(import.meta.url), process.argv.slice(2), { env: { ...process.env, [WORKER]: "1" } });
    const w: Pool["workers"][number] = { c, keys: new Set() };
    c.on("message", (m: { id: number; r: Result }) => {
      const job = w.job!;
      w.job = undefined;
      job.done(m.r);
      this.pump();
    });
    c.on("exit", (code, signal) => {
      this.workers = this.workers.filter((x) => x !== w);
      if (w.job) { w.job.done({ kind: "error", text: `a worker stopped (${signal ?? `exit code ${code}`}) while it ran ${JSON.stringify(w.job.unit)}` }); w.job = undefined; }
      this.pump();
    });
    this.workers.push(w);
    return w;
  }
  private pump() {
    while (this.queue.length) {
      const w = this.workers.find((x) => !x.job) ?? (this.workers.length < this.size ? this.spawn() : undefined);
      if (!w) return;
      let i = this.queue.slice(0, 64).findIndex((j) => !j.key || w.keys.has(j.key));
      if (i < 0) i = 0;
      const [job] = this.queue.splice(i, 1);
      if (job!.key) w.keys.add(job!.key);
      w.job = job;
      w.c.send({ id: job!.id, unit: job!.unit });
    }
  }
  close() { for (const w of this.workers) { w.c.removeAllListeners("exit"); if (w.c.connected) w.c.disconnect(); } }
}

const errorOf = (r: Result) => { if (r.kind === "error") throw new Error(`a worker of --jobs: ${r.text}`); return r; };

/** a gate of G1's traces in parts: the parts of every pair, run again with the entity numbers of the run on one process
 *  when they fail, then put together as that run would have: its progress lines and its gate line */
async function g1InParts(pool: Pool, gate: string, jobs: number): Promise<{ lines: string[]; failed: boolean }> {
  const s = G1_SPECS[gate]!, list = s.list();
  // at most 8 parts per worker of each pair: the largest pairs' parts are short beside the whole run
  const parts: PartResult[][] = await Promise.all(list.map(async (_, p) => {
    const c = errorOf(await pool.run({ kind: "count", gate, pair: p }));
    const of = Math.max(1, Math.min(c.kind === "count" ? c.selected : 1, 8 * jobs));
    return Promise.all(Array.from({ length: of }, async (__, k) => errorOf(await pool.run({ kind: "part", gate, pair: p, k, of })) as PartResult));
  }));
  // the first part to throw (by pair, then trace) ends the gate there, as on one process
  let stop: [number, number] | undefined;
  const at = (p: number, ti: number) => !stop || p < stop[0] || (p === stop[0] && ti <= stop[1]);
  const findStop = () => {
    stop = undefined;
    for (const [p, ps] of parts.entries()) for (const r of ps) if (r.thrown && (!stop || p < stop[0] || (p === stop[0] && r.thrown[0] < stop[1]))) stop = [p, r.thrown[0]];
  };
  findStop();
  // the entities of each trace numbered as on one process: the runs of every trace before it
  const redo: [number, number][] = [];
  for (const [p, ps] of parts.entries()) for (const [k, r] of ps.entries()) if (r.fails.length || r.thrown || r.gap) redo.push([p, k]);
  if (redo.length) {
    const runs: [number, number, number][] = [];
    for (const [p, ps] of parts.entries()) for (const r of ps) r.starts.forEach(([ti, s0], i) => runs.push([p, ti, (i + 1 < r.starts.length ? r.starts[i + 1]![1] : r.t.runs) - s0]));
    runs.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const eAt = new Map<string, number>();
    let e = 0;
    for (const [p, ti, n] of runs) { eAt.set(`${p} ${ti}`, e); e += n; }
    await Promise.all(redo.map(async ([p, k]) => {
      const r = parts[p]![k]!;
      const mine = r.starts.map(([ti]) => [ti, eAt.get(`${p} ${ti}`)!] as [number, number]);
      parts[p]![k] = errorOf(await pool.run({ kind: "part", gate, pair: p, k, of: parts[p]!.length, eAt: mine }, true)) as PartResult;
    }));
    findStop();
  }
  const lines: string[] = [];
  const f = new Fails(true);
  const recs: [number, number, string][] = [];
  for (const [p, ps] of parts.entries()) for (const r of ps) for (const [ti, x] of r.fails) if (at(p, ti)) recs.push([p, ti, x]);
  recs.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  for (const [, , x] of recs) f.ok(false, x);
  // the progress lines of the pairs done before the gate ends
  if (s.progress) for (const [p, ps] of parts.entries()) if (!stop || p < stop[0]) lines.push(`         ${progressLine(list[p]!.name, ps[0]!.total, ps.reduce((a, r) => a + r.t.runs, 0), ps.reduce((a, r) => a + r.secs, 0))}`);
  if (stop) {
    const [p, ti] = stop;
    f.list.push(parts[p]!.find((r) => r.thrown && r.thrown[0] === ti)!.thrown![1]);
  } else {
    const t: G1Tally = { runs: 0, traces: 0, single: 0, paired: 0, inapplicable: 0, inapplicableCrash: 0, replays: 0, reasons: new Map(), reasonAt: new Map() };
    const tally = { breaches: 0, copied: 0, replayed: 0 };
    const reasons: [number, number, string, number][] = [];
    for (const [p, ps] of parts.entries()) for (const r of ps) {
      for (const k of ["runs", "traces", "single", "paired", "inapplicable", "inapplicableCrash", "replays"] as const) t[k] += r.t[k];
      for (const k of ["breaches", "copied", "replayed"] as const) tally[k] += r.tally[k];
      for (const [x, c, ti] of r.reasons) reasons.push([p, ti, x, c]);
    }
    // the reasons in the order the run on one process first meets them
    reasons.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    for (const [, , x, c] of reasons) t.reasons.set(x, (t.reasons.get(x) ?? 0) + c);
    s.finish(f, t, tally, list);
  }
  // the checks `attempt` adds to every gate, last as there: the first finding of the watch in the order of the traces,
  // up to where the gate ends
  const gaps: [number, number, string][] = [];
  for (const [p, ps] of parts.entries()) for (const r of ps) if (r.gap && at(p, r.gap[0])) gaps.push([p, ...r.gap]);
  gaps.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (gaps.length) f.list.push(gaps[0]![2]);
  // its time: the parts' own, summed (the work of the gate, not the time it waited for workers)
  lines.push(gateLine(gate, f.list, parts.flat().reduce((a, r) => a + r.secs, 0), stop ? "" : reportOf(gate)));
  return { lines, failed: f.list.length > 0 };
}

async function mainParallel(jobs: number, codeGates: string[], gates: string[], mutants: Mutation[], only: string | undefined): Promise<number> {
  const t0 = performance.now();
  const pool = new Pool(jobs, (u) => (u.kind === "count" || u.kind === "part" ? G1_SPECS[u.gate]!.list()[u.pair]!.name : undefined));
  try {
    // queued in this order: the gates on the code, the pairs' counts, the mutations; the parts as the counts come in
    const plain = codeGates.filter((n) => !G1_SPECS[n]);
    const code = plain.length ? pool.run({ kind: "code", gates: plain }) : null;
    const inParts = new Map(codeGates.filter((n) => G1_SPECS[n]).map((n) => [n, g1InParts(pool, n, jobs)] as const));
    const muts = mutants.map((mu) => pool.run({ kind: "mutant", name: mu.name, gates }));
    // a promise left unawaited when an earlier one throws must not end the process with its own rejection
    for (const x of inParts.values()) x.catch(() => {});
    let failed = 0;
    if (codeGates.length) {
      console.log(CODE_HEADER);
      const done = code ? errorOf(await code) : null;
      for (const n of codeGates) {
        const g = done?.kind === "code" ? done.gates.find((x) => x.n === n) : undefined;
        if (g) { console.log(gateLine(n, g.fails, g.secs, g.report)); if (g.fails.length) failed++; continue; }
        const r = await inParts.get(n)!;
        for (const l of r.lines) console.log(l);
        if (r.failed) failed++;
      }
    }
    if (mutants.length) {
      console.log(MUTANTS_HEADER);
      for (const [i, mu] of mutants.entries()) {
        const r = errorOf(await muts[i]!);
        if (mutantLines(mu, r.kind === "mutant" ? r.res : null, only)) failed++;
      }
    }
    console.log(failed ? `durable-runtime: ${failed} FAILED` : `durable-runtime: ${passed({ gate: only, code: codeGates.length > 0, mutants: mutants.length, one: argOf("mutant") })} (~${((performance.now() - t0) / 1000).toFixed(1)} s)`);
    return failed ? 1 : 0;
  } finally { pool.close(); }
}

if (process.env[WORKER] && process.send) await workerMain();
else {
  let code = 1;
  try { code = await main(); } finally { if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true }); }
  process.exit(code);
}
