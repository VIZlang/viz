# Item 2: fault injection, trace checking and measurement, PO3 and PO4 (the proof)

The proof gate of item 2 of the 0.2 design (docs/design/0.2-design.md, "2. Fault injection, trace checking and
measurement", obligations PO3 and PO4), and milestone M6 of docs/design/durable-proof.md (section 9; its section 8
gives the points where item 2 attaches, and its decision Q14 asks for this document). It defines what the injector
injects and the language of its schedules, proves that the schedules it plays are the fault behaviors the verdict
covered (PO3), defines the runtime's log and its export, proves that the trace checker accepts a log exactly when the
run it records is a run of the model and that no effect of a step leaves before the step is logged (PO4), says what
is measured and why no measurement can change a verdict, and lists the assumptions, the gates with the mutations that
show each gate bites, the milestones, the open items and the decisions left to the owner. **Status:** the log, its
export and its rules are built (milestone M6b) on the durable runtime as 0.2 has it (2.2 and 2.6 say what they gained
since this document was reviewed), and so is the trace checker (M6c; section 3 is as it was built); what is not built
yet is in section 8.

This document rests on item 1 as it stands on release/0.2 (milestones M3, M4a, M4b-1 and M5 built), and on three
pieces of milestone M4b-2 that were written on its branch and were not yet merged into release/0.2 when this document
was written: the assumption EA6 (durable-proof.md 4.2), Lemma N (durable-proof.md 4.7) and the gate G1' with its
construction of the extended run (`extendedRun` in test/conformance/harness.ts). Where this document uses them it
says so; section 9 lists the dependency as an open item.

## 0. The results in brief

- **The log is the commit records** (section 2; to a host and a user it is the *trace* of a run, 1.3), as durable-proof.md 8.3 planned, with four changes this document
  proposes: (i) the trace entry of a commit record holds everything the step read and everything it changed (today it
  holds each delivery's outcome and events only: finding I2-F1); (ii) a step refused for a violation or a runtime
  error leaves a record before its refusal is answered (today it leaves none unless a monitor recorded something:
  I2-F2); (iii) a commit record is deleted only after it has been exported (a clause D3 of the deletion rule; today a
  record can be deleted, and dropped by compaction, before anything copied it: I2-F3); (iv) a commit's `hprev` is the
  hash its predecessor's `hstate` holds (today it is the hash of the whole state record read, which no entry holds, so
  a chain of entries cannot be verified: I2-F5). The export is a file of canonical JSON lines, one entry per commit,
  whose steps are written in the single trace format of 0.1.
- **PO4 closes** (Theorem 4, section 3). The trace checker computes, entry by entry, the exact set of model states
  that some run with the log's observation can reach (the *explanation set*), closed under the actions the runtime
  cannot see (the peers' sends and receipts, the network's losses, copies and reorderings, the passing of time and the
  counters' moves). It is finite at every entry (Lemma C), so the checker terminates. **Soundness**: an accepted log
  comes with a witness, a run of the model in the trace format, which `viz run` replays and whose observation is the
  log's; the search itself is outside the trusted base. **Completeness**: a log with such a run is accepted. **The
  first rejection** is the first entry no run explains, and no later entry can repair it. **Write-ahead**: every
  effect of a step (an acknowledgement, a retry's answer, a hand-off, and with Q3 a refusal's answer) leaves after the
  step's record is committed, and an answer that asserts no step was taken (a deferral, a refusal before any step)
  changes no committed state and tells nothing the log lacks (Lemma W), and every record that a run with a trace committed is in the
  export or still in the store (Lemma X; of a run with no trace, 2.3 says what is kept), at every point and across crashes, given SA3 for the store and for the export file. With Theorem 1
  (and 1'), every log the durable runtime writes is explained up to the first breach of a monitored assumption
  (Corollary 4.1); so a log the checker rejects is evidence of a breach no monitor reported, or of a fault outside the
  proof boundary.
- **PO3 closes on the small examples in a sharper form than the design's sentence, and edge by edge elsewhere** (Theorem
  3, section 4; the run coverage of the other programs is an open item, section 9). The injector plays schedules: traces
  of the model in the single trace format, whose network actions are the faults (`lose`, `dup`, `resend`, and a take out
  of order), with *delay directives* for what the model does not see (a crash at a crash point, a dropped reply, a held
  request, a pause). At the runtime's step boundary (in process), the schedules it plays are runs of the model (no more:
  each is replayed by `viz run`); on the small examples, enumerated exhaustively (decision Q6), they are exactly the
  runs of the model up to a bound, so exactly the fault behaviors the verdict covered (no fewer: they are enumerated
  from the step function), and on every other program they take every fault edge of the state graph within the bound.
  Over real HTTP, the transport hands each commit's messages of a queue as one unit (on a port with `redeliver`, each message as one) and one unit at a time (decisions Q1
  and Q9 of durable-proof.md), so a peer can take the component's messages only in their queue's order and a unit only
  whole: the HTTP injector plays exactly the runs whose departures from the component's queues respect that (the
  *realizable* runs), and Lemma U proves that every run of the runtime is explained by a realizable run. On the small
  examples the two together cover every fault behavior of the model, and every behavior the running system can have is
  played over real HTTP.
- **Crashes are not faults.** By Theorem 1 a crash at any point is a delay; the injector enumerates crash points as a
  dimension of their own, crossed with the schedules, as G1 does. Under Theorem 1' the copies a crash makes spend
  `dup`, and the injector leaves room for them: on a port where the runtime hands copies it injects no network copy of
  the component's messages (EA6).
- **Measurement stays outside every proof** (section 5): the runtime reports to a write-only observer whose answer
  and errors it never reads, so a run with measurement has the same commits, effects, log and reports as the same run
  without it (Lemma M, for an observer whose calls return; one that blocks forever is an open item), which a gate
  checks byte for byte.
- **Five findings on the current code** (I2-F1 to I2-F5, section 9), each an open item with its proposed fix, and
  fifteen decisions for the owner (section 10).

## 1. Scope and terms

### 1.1 What item 2 delivers

1. **The log and its export** (step 8's input): what a step records, where, in what format, and when a record may be
   deleted.
2. **The trace checker** (step 8): a command and a library function that read a log and a program and answer
   `accepted`, with a witness run, or `rejected`, with the first entry no run explains and why; or `malformed`, when the
   log breaks a rule of its own form (section 2.4).
3. **The injector** (step 7): a harness that runs the generated code in the durable runtime, in process and over real
   HTTP, and plays schedules against it: the model's network faults within the declared budgets, and the delays that
   Theorem 1 covers.
4. **Measurement** (step 9): throughput, latency and costs, reported, never promised.

What item 2 does not deliver: the durable runtime itself (item 1), the monitors of the fault budgets beyond those of
Theorem 1' and D-FT-10 (section 4.8), and properties across instances (the design's "What 0.2 does not do").

### 1.2 What it rests on

- **The model** `M(P)` and **the observation** of durable-proof.md 4.1: the transition system of `Semantics.step`
  (`packages/vizlang/src/run/step.ts`) with the service's declared faults; a *visible step* is a `deliver`, `timer` or
  `timeout` whose result has an event or changes the component part; the observation of a run is the sequence of its
  visible steps with their action, message, values, events, external calls with their answers, and the component part
  after.
- **Theorem 1 and Theorem 1'** (durable-proof.md 4.3 to 4.7), with L0 (durable-l0.md) and its residue C4f: every
  finite execution of the durable runtime, cut at the first breach of a monitored assumption on an instance, has the
  observation of a run `ρ` of `M(P)` on that instance; `ρ` is chosen with hindsight (lemma F of durable-l0.md), its
  environment's actions placed by the late send and the lazy receipt (durable-proof.md 4.4).
- **PO17**: the generated handlers compute the step function (po17-proof.md), so the runtime's step and the checker's
  replay compute the same successor.
- **PO11 restated** (po11-proof.md section 9): a breach is committed with its step and reported at least once across
  a crash, with a stable id.
- **From M4b-2 (not yet merged):** EA6, Lemma N and G1' with `extendedRun`, which the trace checker's treatment of
  copies under Theorem 1' follows (section 3.8).

### 1.3 Terms

- **The log of this document is the trace of a run**, in every name that a host or a user reads: the option `trace`,
  `exportTrace()`, the files `<store>.<n>.viztrace`, the command `viz trace check`. It is no *port at a log*, which
  is a word of the language (`log on p`): this document says nothing of one.
- **Entry**: one line of the log; one per commit of the durable runtime, and one per refused step (Q3).
- **Log** of an instance `x`: the entries of `x`, in the order of their versions. **The log** of a store: the union of
  the export and the commit records the store still holds, each counted once by its key `(x, v, c)`.
- **Schedule**: a trace of the model in the format of `viz run` (docs/spec.md, "Running a component"), whose steps may
  carry *delay directives* (section 4.2). Its **fault projection** is its sequence of fault actions.
- **Injector**: the harness that plays a schedule against the runtime. **Boundary**: where it stands, in process (the
  runtime's entries, as the conformance harness) or over HTTP (a proxy between the adapter and every peer).
- **Realization**: the concrete operations by which the injector makes one action of a schedule happen.
- **Explanation set** `X_k`: the states of `M(P)` that a run whose observation is that of the first `k` entries of a
  log can be in with entry `k`; it is held as one set for each conversation (section 3.2).

## 2. The log

### 2.1 What a step must record

The trace checker replays a step through the step function. To compute the model's successor it needs everything the
step read that is not in the model state, and to compare it needs everything the step produced. A step of the durable
runtime (STEP of durable-proof.md 3.3) reads: the message (its port, conversation key, name, values and id), the
answers of the external predicates in call order, the instant of the step (the model time of Q7: monotonic within a
run and across restarts), and each timeline counter's reading (F6b). It produces: an outcome per delivery, events,
the messages appended to the queues from the component (the outbox entries, with their ids), and a new component
part.

**Finding I2-F1** (closed by 2.2). The commit record's trace entry held `{"deliveries": [{"outcome", "events"}]}` only (and, on a
keyed port whose queues may be reordered, `first`, the ids the commit took for the first time, durable-proof.md 4.7)
(`packages/vizlang/src/runtime/durable/index.ts`, the step's `commitSteps`; `src/runtime/store/types.ts`, `trace`).
The message's values are in no record once the next commit replaces the state record (the outbox holds only what was
sent; the input's id is in the commit record, not its values); the externals' answers are in no record at all; the
instant and the readings survive only in the payload of the state record, which the next commit replaces. A log of
commit records as they were could not be replayed. The fix is section 2.2 (decision Q1).

### 2.2 The entry

Each entry is one canonical JSON object (the canonical JSON of the store, `src/runtime/store/canonical.ts`, so that
the same entry is the same bytes everywhere). Its fields:

| Field | Content |
|---|---|
| `form` | 1, the number of the form of the entry (2.6) |
| `x`, `v`, `c`, `g` | the instance, the version the commit wrote, its commit id, the generation of its run |
| `hprev`, `hstate` | as in the commit record (durable-proof.md 2.1), with I2-F5's fix (`hprev` is the `hstate` of the commit that wrote the state record read): the chain the checker verifies (W2, section 2.4) |
| `kind` | what the commit is of: `delivery`, `unit`, `dead_letter`, `timer`, `timeout`, `settlement`, `observation`, `refusal`; `start` and `log` are reserved (2.6) |
| `steps` | one step for each step of the model that the commit keeps, in order, whatever the kind (R1 below); their fields are in the next table |
| `answered` | the deliveries of its input that made no step of the model: a copy that the response index or the broker's ledger answered, a report of the broker that changes nothing of the component. Each has its `port`, `key`, `id`, `outcome`, and the `reason` or the `code`. They bind nothing |
| `settles` | the messages that it settles by a word from outside the instance: their `queue`, the outbox `keys` (none in the log of the in-process runtime), the `ids` (a copy's `ref`), and `how`: `taken`, `lost`, or `unknown`, for an answer to a broker that does not have the message any more (rule 11 of f9-redelivery-proof.md, or a count that was behind). `operator` (the `unit`, the `reason`, the instant `at`) says that the word is a person's; `rejected` and `unread` say what the receiver did with them as the transport has it, and bind nothing |
| `left` | the messages that it took off their queues with no word of a transport: their outbox `keys` and `ids`. A lazy receipt, or a late `Ack` that the broker passed |
| `counted`, `beyond` | the copies the commit counted before a hand-off again (Theorem 1'): each copy's outbox `key` and message `id`; and, where they go past the `dup` budget or are out of place, the `id` of that finding and the number of `copies` past it |
| `losses` | the losses that the commit counted against the `loss` budgets (Q12): the `port`, `key`, and the `id` of the message; `n`, 1 for a message of the component settled `lost`, and for a message of a broker the number of its sends that reached no step; `over`, how many of them are past the budget, and then `finding`, the id of their breach. No version writes it yet (M6d) |
| `log` | of the kind `log`, a step whose message comes from the log of a port with `log on` (0.4-log.md): the `port`, the name of the `log`, where the message is in it, `at` (the life of the log, its layout, the piece, the offset), `held` when it was given again after a hold, and `mark` when it stands for records that are gone. No version writes it yet |
| `readings` | for `observation`: the counters' readings the monitors kept (`observeLines`), and the ledgers' changes: data of the monitors, which bind no counter of the model (3.1) |
| `refusal` | for `refusal`: `steps`, what was tried and is not kept, each with no `after` (the state is the one before), the last one with the outcome `violation`; and the `violation` (`kind`, `property`, and for a `runtime_error` its `message`, `where`, `code`, `values`; `copy`, the id of a copy that no `dup` is left for; `host`, when no step of the model gives it, 3.2) |
| `breach` | the breaches the commit recorded, each with its id (PO11 restated) |
| `notes` | the notices that the commit stored, each text with its kind before a colon |
| `first` | the ids it took for the first time on a keyed port whose queues may be reordered (durable-proof.md 4.7) |
| `instance` | of a `start`, the whole instance: reserved (2.6) |
| `short` | `true` in an entry that was written while no trace was kept (2.3): it says what the runtime itself reads back, and not what the steps were |

and those of a step, which is a step of the trace format (`act`, `events`, `externals`) with:

| Field | Content |
|---|---|
| `act` | the trace format's: `{"type": "deliver", "port", "key"}` with no `index` (the runtime does not know where the model's queue had the message: the checker finds it) and with the offsets that the step function took (`times`, `late`, `lines`), `{"type": "redeliver", "port", "key"}` for a broker that gives a message up (R2), `{"type": "timer", "timer", "key"}`, `{"type": "timeout", "port", "msg", "key"}` |
| `message` | `msg`, `values` in the model's form (a date as its unit number, an ordered value as its decimal text), `id`, `key`; of a broker's delivery its count, `delivery`, and its name of the enqueue, `enqueued` |
| `outcome` | `received`, `rejected` (with its `reason`: `protocol`, `late` or `window`), `discarded`, `replayed`, `refused` (past `max`), `dead_letter`, and in a refusal `violation` |
| `inferred`, `violated` | of a `dead_letter`: the next message of its key showed it, and no report; and the properties that it broke (their monitors stay as before it, since the event is a fact) |
| `events`, `externals` | the events; and each call's name, arguments, result, and whether a `pure` memo answered it |
| `now`, `lines` | the step's instant from the instance's origin, as `viz run` shows instants; each counter's reading from its first reading (F6b) |
| `sent` | the outbox entries the step appended: `port`, `key`, `msg`, `values`, `id`; for a replay's copy `copy: true` and its own `ref` (F1); of an answer to a broker, `answers`, the delivery that it is about (its `id`, `enqueued`, its count `delivery`, and whether it was `stale` as it was sent), and never the broker's receipt |
| `replies` | the replies on a port with request clauses, each with the id of its `request`. They go on the record of the request and in no queue, so none has a settlement |
| `after` | the component part after the step (3.1) |
| `violation` | of a step with that outcome: as in `refusal` |

Opaque values are written as the runtime holds them; the checker renames them (lemma R of
durable-l0.md, section 3.3).

**Three rules say what the list `steps` is**, and Theorem 4 rests on them:

- **R1, one step for each step of the model.** A commit may keep several, and not only of a unit: the message that
  comes next shows that the broker gave up the one before it, so a commit may have a dead letter and then the delivery. Each is a step in its place.
- **R2, a `redeliver` that gives a message up is visible.** It makes the event `~DeadLetter`, so it is in `obs(L)`, and it is a step of an entry, with the act `redeliver`. Any other `redeliver` (the broker sends the message again) changes the environment's part only, and is an action of `U` (3.2).
- **R3, what the component part leaves out of a conversation with a broker** (3.1): what the broker holds and what it did with it (`rd`, `nk`, `gu`), which the runtime learns later than the model does; the used keys (`uk`), which bind what a peer may open; and each conversation that the component takes no part in.

A `settlement` and an `observation` carry no instant of a step: the runtime reads no clock for a settlement (the 0.1
`settle` moves neither the instant nor a counter), and an observation commit keeps what a monitor recorded outside any
step (a tick's move of the instant among it, a change no model action depends on being kept, durable-proof.md 3.7).
Section 3.1 (c) says how the checker places time around them.

The entry is the commit record's trace entry, extended: the fields above but those of the commit record itself go into `trace` of the record, written in
the same transaction as the state record. The size of a record grows by about the size of the component part (`after`)
and of the message: decision Q1 weighs it against a hash.

**What the runtime of 0.2 does that the log had no word for.** The list of each thing that the runtime gained since
this document was reviewed (the ledger of f9-redelivery-proof.md, units over every adapter, reads, requests, the folder), with its entry, and with what it is to the theorem:

1. *A dead letter that the broker reports.* An entry of the kind `dead_letter`, with a step of the act `redeliver` and the outcome `dead_letter`. It is visible (R2).
2. *A dead letter that the next message of its key shows.* The same step, with `inferred`, before the step of that delivery in one entry. It is committed also when the delivery itself is then refused or deferred: the entry is then a `refusal` that has `steps` too, or a `delivery` whose message is in `answered`.
3. *A dead letter that breaks a property.* The event is a fact, so the step is made: `violated` names the properties, and the commit is a breach. The check ends there, as after any breach (Q10).
4. *A message that the broker gave up before a worker had it* (it `expired`, was `purged` or `rejected` at the broker). No step of the model is such an end, and the declaration says that it does not happen: an entry with no step, its report in `answered`, and its breach.
5. *A late `Ack`* (rules 9 to 11). Not an entry of its own: that the time of an `Ack` is over is an action of `U`, and the `Ack` may still be taken after it. If a later commit takes it off its queue, it is in that entry's `left`; if the transport answers, in a `settlement`. So the fate `taken` of such an `Ack` is its `env_receive` before its time was over, or rule 9 and then rule 10; and `lost` is a loss, or rule 9 with no rule 10 after it.
6. *An answer that the broker refused, since it does not have the message.* `settles.how` is `unknown`: it was taken or it was lost, and the log does not say which. The checker has both.
7. *What a commit takes off a queue with no word of a transport*: `left`. On a port with `redeliver` the word may still come later, as a `settlement` of a key that was `left` before: it says what the broker did with it, and moves nothing.
8. *A settlement by a person's word* (durable-op6.md, OU). `settles.operator`. To the checker it is a settlement as any: that the word is right is the operator's assertion, which the log keeps with its reason and its instant.
9. *What a receiver turned away, or did not read.* `settles.rejected`, `settles.unread`. The messages left their queue all the same: nothing binds.
10. *An input whose message made no step*: a copy that a record answers, a report of the broker that is none of this message. Where a commit answers it (in a unit, or with something a monitor saw), it is in `answered`. Where nothing is committed, there is no entry, and no answer of a step either (3.6). A unit that is refused since a message of it is deferred has no entry of a refusal: nothing of it is a violation, and it is a delay as any deferral.
11. *A reply to a request* (item9-proof.md): `replies`, beside the event. In the model it is a send like any other, which the client takes.
12. *A read* (item9-proof.md, 3). It changes nothing, and no action of the model is one: no entry, and not in `U`. What its answers were is an open item (section 9).
13. *Copies past the budget*: `counted` with `beyond`; of a message that a step refuses since no `dup` is left, `violation.copy`. *A function of the host that failed* in a step: `violation.host` (3.2).
14. *A commit that keeps what a request showed and no step*: a fence raised, an id that left the retention, a unit that was turned away whole. An `observation`. In process it is also what the host was told and no line had (2.3).
15. *Which occurrence of a breach it was* (PO11), and *the key of the instance*: the first is a count of the monitors, in the payload alone; the second is in `after`, as the model has it (`ik`).
16. *A notice* (a broker's answer that came too late, say): `notes`. It binds nothing.

### 2.3 The export

The commit records of an instance are deleted by the deletion rule (durable-proof.md 3.4: a commit record without an
input is released by the next commit, one with an input once acknowledged and out of the response horizon), and the
engine's compaction drops what was deleted (6.6). **Finding I2-F3** (closed here): nothing copied a record before that, so the
history the checker needs was lost.

**The exporter** (`exportTrace()`, which the host calls). Per store, one exporter, sequential, like a publisher (3.5):

```
EXPORT
  1  for each instance x with a commit that no file has (in the first export of a run: each of list()): D := read(x); CHECK(x, D) or skip x
  2    for each commit record of D not marked exported in S(x).man.live, by version:
         append its entry to the export file                  ε1 before; ε2 after
       (with a limit: until so many entries are appended, or so many instances read)
  3  fsync the export file (and, for a new file, its directory), if anything was appended
                                                              ε3 after
  4  for each such x: exported(x) += the keys appended        (in memory, as acked(x))
```

**The deletion rule's clause D3.** A commit record is released only if, besides the conditions of 3.4, it is marked
`exported` in the live set of the state record the commit read. The mark is a status in the manifest, like
`acknowledged` (2.2: a status changes no record and no hash), set by the next commit of the executor on `x` from
`exported(x)`, which it then empties; after a restart, every record not marked is exported again (the exporter starts
from the store, not from memory). A crash at ε1 or ε2 exports nothing durable or part of a line (the checker drops the
last line of a file that does not parse, and the next run appends the record again); at ε3 the record is in the file twice once
exported again, and the checker counts it once by its key (W1). An instance with no further commit keeps its last
records until one: they are in the store, which is part of the log (1.3). Which instances have a commit that no file has, a run knows from its own commits: each puts its
instance on the list, before the store is asked for it (an error of the engine between the two would hide the commit until the next one), and an export takes it off once its entries are synced and no commit came since (`unfiled`); the first export of a run has every instance on it, since the run before
may have left some. So one that changes nothing is read once in a run, and an instance that an export skips, or whose lines the disk did not take, stays on the list.

**How long an export lasts.** It is one call, and the process does nothing else meanwhile. It syncs the file once, whatever the number of instances: a sync for each took most of the time of an export of many (shown: 10,000 instances in 14.5 s,
and 6 s with one), and 4.5 s were spent on the reads where nothing was new, which take none now (`unfiled`). Most of the rest is the reads, so what a host bounds is their number with that of the entries: `exportTrace(most)` stops once it has appended `most` entries or read `most` instances, and `more` says that the next call goes on
(the same 10,000 in calls of 100: none above 0.12 s). `more` is whether the list has an instance that a call made now may read: one that the limit left, or with a commit that came since, on an instance that the export had read or on a new one. One that it may not read, in quarantine or within its own
entry, is no `more`, or a host that goes on while there is `more` would not end: it is named in `skipped`, since its records are in no file. The store keeps them, and the first export that may read it appends them: the next call once its entry is over, the next run where it was in quarantine. An instance that it reads goes to the end of the list, so that one whose read fails again and again keeps no other from its turn. A cut between two entries of one instance is as a crash at ε1, with a sync: the marks are of single records, so D3 holds for each.

**The end of a run.** An export after the stop throws, with a store that has nothing too (it made a file with a header and no entry then, shown). The stop closes the file: 20 runs in one process, each exported and stopped, left 20 files open (shown). Where a function of the host stops the run in an export, which goes on, the file is closed at the end of that.
A file whose folder cannot be synced is closed and taken off, so that the next export makes it.

**One export at a time.** An export calls functions of the host: `onStoreBreach` of an instance in breach, a notice, and the file itself. One of them that exports too is refused (`runtime.reentrant_export`). They would write to one file, and a write that fails takes each line off it that is not synced (below), those of the export around it too, of which line 4 would then mark what no file has
(shown, with a full disk: two entries of an instance were in no file, and gone from the store). It is refused with an error, and not answered with `more`: that would stay true until the function returns, and one that goes on while there is `more` would not return (shown). Nothing else that such a function can call touches the file: after `stop()` the export goes on, and a step that it takes of an
instance already read puts that instance on the list again.

D3 is one more clause of the same shape as the `acknowledged` mark of 3.4: it only withholds releases, so every proof
about the deletion rule that rests on "a record is released only if ..." holds with it (P5 and D1 of durable-p5.md,
P4F and D2 of durable-op6.md: adding a conjunct to a release condition keeps every record the rule kept). Its cost: a
record lives until the exporter has passed it, so a stopped exporter grows the store; the measurement of section 5
reports the exporter's lag, and Q2 weighs the alternatives.

**With no trace.** A trace is kept when the host gives the option `trace`. Without it nothing is exported, D3 holds only for the whole entries that an earlier run left unmarked (below), and for a store that never had a trace the deletion rule is item 1's; a refused step commits what it did before (nothing, or an observation), and each entry is `short`: its kind, and what the
runtime reads back of its own records (`first`) or a person may look for in the store (`counted`, `beyond`, `settles.operator`). So an
instance that took steps with no trace has records that no checker can replay, and `viz trace check` says so (`short`, 2.6).
A run with no trace on a store that had one lets go of no whole entry that is not marked `exported` (`isWhole` in `src/runtime/store/rule.ts`): the next run with a trace exports it (shown: four steps of a run with a trace, which had not exported them, were gone after a run
without). It costs a store that never had a trace one look at the first characters of each record that it lets go of, and the other as many records as the earlier run left, until they are exported.
To export them is not enough: the next commit on `x` marks them, and the one after it lets them go (shown: a run that exported and took no step let go of none of six, and the run with no trace after it kept them too). So an instance that takes no step keeps its own.

**The file.** JSON lines, LF, one file per store and run of the exporter, named by the store's id and a sequence
number (`<store>.<n>.viztrace`); its first line is a header: `{"viz-trace": 1, "runtime": "durable", "store": <id>, "service": <SHA-256 of the service's canonical
form>, "component": <the same for the component>, "generated": <SHA-256 of the canonical form of `{"init", "handlers"}`, the source text of the module's `init` and of each of its handlers,
by name (`headerOf`); the runtime does not know the bytes of the module that viz gen wrote>, "options":
{"horizon", "idHorizon", "recordHorizon"}}` (in process `{"retention"}`, of which the two numbers are written, where they are whole: the object is the host's, and may hold anything). The checker refuses a log whose header names another program (the log is about the
program it ran, as the tz pin of item 4 is about its rules). A write that stops in the middle (a full disk), or a sync that fails, is put back to where the last sync left
the file, so that it has whole lines only; the entries since then are written again by the next export. Where the file cannot be put back either (the disk is away), it may end in half a line, and a line after that would spoil both: so it takes no more lines. Each export of that run then throws and marks nothing,
the store keeps the entries, and the next run exports them to a file of its own, which it does from the start. The same holds for a file of the host's own (`TraceSink`): it can say how it is put back (`cut`, called after a `write` or a `sync` that threw), and where it does not, or `cut` throws too, the run gives it no line more
(shown, with one that left half a line and took the next export after it: a line of two halves, which no reader takes, and three entries that the store had let go of and no file has). A run that is killed puts nothing back, so the last line of *each* file may be cut, the header included, and the file of a run that was killed
as it made it may be empty. A reader leaves such a line out: what it was of is not marked, so it is in a later file or in the store. A line cut anywhere else is damage (shown: a reader that left out the last line of the last file alone took the files of a run that was killed, and of the one after it, for malformed).

**In process, what the host is told and the file does not take.** There is no store, so a line is written before what it is of, and a step whose line fails is not made. Two things are left. A *breach* that a step found is told to the host whatever comes of the step (an external throws, say), and it is told once:
the runtime knows it from then on. Where the file fails at that one line (an `observation`), the breach is kept, and is an `observation` of its own before the next line that the file takes, of whatever instance (shown: it was in no line, and the entries after it were those of a run that had broken nothing).
A run that ends before the file takes a line again has no entry after the breach either, so what it has is a trace up to there. A notice, which is told at each attempt, is kept once. And a *refusal* that the file does not take is none: the step ends with the file's error, and `onViolation` is told of no violation,
for a unit as for a message by itself (shown of the unit: it was told).

### 2.4 Well-formedness

Before it replays anything, the checker verifies rules of the log's own form. A failure is `malformed`, with the rule
and the entry; it says the log or the store is damaged, not that the run left the model.

- **W1, keys.** Two lines with the same key `(x, v, c)` are identical (an entry exported twice), and the checker keeps
  one.
- **W2, the chain.** Per instance, the versions are 1, 2, 3, ... with no gap, each entry's `hprev` is the previous
  one's `hstate` (the manifest chain of PO2, with I2-F5's fix: `hstate` is the SHA-256 of the state record its commit
  wrote with that commit's own `live` entry left empty, and `hprev` is taken over the record read the same way, so
  the two are one hash of one input), and the last entry is the store's head: its version is that of the instance's
  state record in the store the log is read with, and its `hstate` the SHA-256 of that record with its commit's own
  `live` entry left empty (1.3: the log of a store is its export and
  the records the store still holds; the store has no operation that removes an instance, `Store` in
  `src/runtime/store/types.ts`). A gap is a record lost from the export or the store, and a lost tail is a gap before
  the head: the record of an instance's last commit is released only by a later commit (3.4 of durable-proof.md), so
  it is in the log while it is the last. SA3, and the integrity of the log (the export and the store combined), are
  monitored here after the fact. A line lost from the export while its record is still in the store loses nothing
  from the log, so W2 does not see it then; once a later commit releases that record (D3 allows it: the `exported`
  mark comes from the exporter's memory, not from the file), the version is a gap W2 reports. (A log of the 0.1
  runtime's sink, Q4, has no store and so no head: a tail lost there after `fsync` rests on LA1.)
- **W3, generations.** Per instance, `g` never decreases along the chain (SA2g of durable-proof.md 1.3: no commit of
  generation `g` applies once the store is fenced above `g`).
- **W4, ids.** Every input that a step `received` has an id that no earlier step of its port and conversation took and that the runtime still has on record, but on
  a `provides` port without `dedup`, where an input copy runs the handler (Theorem 1', durable-proof.md 4.7): there a
  `received` step may repeat the id of the message last taken for the first time on its queue (`lastId`,
  durable-proof.md 3.2: a copy does not move it), a copy that the checker explains as `resend` and that spends one
  `dup` of the port's budget (the explanation set has no successor for a copy beyond it); on a port with `order none`
  or a `reorder` budget it may repeat the id of any input of its queue, a copy explained as rule 7's `dup`, made while
  the original was in the queue and overtaken there; on a port with `redeliver` it may repeat any, since the broker sends a message again, and may
  have the same id for another enqueue of it; in process it may repeat any, since that runtime tells no copy from a message
  (`lastId` is the durable runtime's) and each id that the host gives again is a message as any other; any other repeated id is allowed only in a step whose commit
  records the breach "a copy out of place", where the check stops (Q10). The runtime records that breach too for a
  copy whose first take left the response index (4.7: it cannot show the copy is of this queue), so the breach may be
  on a copy the model has. Every input `discarded` or `replayed` has the id of
  one taken before on its port, or is a broker's redelivery (F9).
  *What is on record.* An id that the runtime forgot is that of a new message, and the header says how much it keeps (`idHorizon` and `recordHorizon`; in process `retention`, and with none of it every id and 64 records; of several files, the least). Ids are kept by port, whatever the conversation: each has a number, given as the
  port first takes it, also in a step that rejects it on a `requires` port or one with `dedup`, and the last `ids` numbers are there (3.2 of durable-proof.md). Each of these steps has its entry, so the checker counts the same numbers, and is exact on a port without `dedup`. On one with `dedup` a message has its record besides, and the
  runtime keeps the id for as long as the record. The runtime keeps the last `records` records of the port besides those that the model keeps and those that Lemma D2 of durable-l0.md names, and which ones these are is not in the trace (3.1): so there W4 takes an id again from where its record *may* have gone, which is after `records` further messages with a record on its port
  and more than `ids` ids (a copy whose record alone has gone is not run: Q10, and L0-F29 for the runtime in process). What it does not see there is an id that is taken again although its record was still there, past so many messages (section 9, "An id that is taken again while its record is kept"). A port with request clauses has `dedup`, and a
  request that it rejects has a record too.
- **W5, replays (F1).** The `sent` of a `replayed` step are copies (`copy: true`, each with its `ref`) with the ids
  the record's replies were first sent with (a message that is taken again, as W4 allows, has a new record, with the replies of that take); on a port with `redeliver` one `Ack` more may be among them, since the record takes the late `Ack` of its
  message (rule 12 of f9-redelivery-proof.md).
- **W6, settlements.** A settlement names messages sent in an earlier entry and not settled (those of its own entry leave once that is committed), a unit whole (the messages one commit
  appended to one queue, or one message on a port with `redeliver`: Q1; without those that a `left` named, in the same entry or before), at least one, and a copy by its `ref`. Each message is settled once, by a `settles` or by a `left`:
  a lazy receipt (an outbox entry a step found taken, or a timeout dropped: `settledBy` in
  `src/runtime/durable/index.ts`) is settled inside that step's commit, which names it in `left`, and no settlement follows it (the transport's later answer for
  that unit changes nothing, `publishSteps`), but on a port with `redeliver`, where the broker's word on an answer that was `left` may still come. The checker
  asks nothing more of a `left`: it is an `env_receive` or a `lose` of `U`, placed by the closure (3.2), at or before its entry.
- **W7, invisible steps** (Q9). A `rejected`, `discarded` or `replayed` step has no event and its `after` equals the
  previous component part but for the instant. It adds no `dedup` record to the part, with one exception on a port with `redeliver`: the part has the record of the message that each conversation is at (3.1), and a broker may go back to one that it had replaced by another message of its key, a breach.
  Its record is then in the part again, and exactly as the part last had it, since a record takes a late `Ack` only for the message that its conversation is at (rule 12 of f9-redelivery-proof.md). A `refused` one (an opening past `max`) is a visible step of the model (durable-l0.md 2.1): it has
  the one event `p~Refused` of its conversation, and its `after` is the previous component part but for the instant and what sees that event, the monitors and
  the goals; what these are then, the step function says (3.2). (M6b took it as invisible, and its rule refused the trace of each such step: found by the gate `trace-g1`.) A `rejected` message is one the component's protocol state in the
  previous `after` does not allow (the gate of rule 4 reads only the component part, lemma P of durable-l0.md), or one
  with a value outside its window, each window computed from the entry alone as the runtime computes it
  (`receiveIn` and `apply` in `src/runtime/index.ts`, `reason` `late` or `window` of `Delivery`): an instant
  outside its window after arrival, from the entry's `now`; a date outside its window of units from now(D), from the
  date clock of the previous `after`; a timeline value outside its window H[A..B], from the entry's `lines`. The model
  has the first two as rejections (`late` and `outOfWindow` in step.ts); a timeline value outside its window is one the
  model's peer cannot send, so that rejection, like every rejection of an original, is no action of `ρ` (case 5 of
  durable-proof.md 4.6, as durable-l0.md restates it).
- **W8, breaches.** Each breach id appears with one content.

Before any of them, an entry that this version cannot read is no entry of a well-formed log (2.6): a `form`, a `kind`, an
act or an outcome that it does not know, a `start`, a `short` one. Nor is a line that is damaged: one with a field that these rules read and that is not what it is in form 1 (a list that is no list, a number that is no whole one), a step on a port that the service does not have, a delivery with no message. It is refused under `form`, by the name of the field, since the rules below would skip it or stop with an error of their own.

**Which of them the trace checker asks of the files.** W1, W2 but for the head, W3, W6 and W8, and that each part of an
entry has the type that form 1 gives it: a trace that breaks one is `malformed`. By W1 an entry that is in the files twice
counts once, wherever the two lines are, whether a crash or a plain stop came between the two exports; two lines with one
key and another content are malformed. Of W6 it asks the same of `counted`: a message that is handed over once more was sent, has the id that it was first sent with, and was not settled or taken off before. Which one it is, its key in the
store says: an answer that a record gave again has the id of the first one, and a `ref` and a key of its own (shown: a checker that looked it up by the id took right traces for malformed, 39 of 150 runs of a program with three copies, some of
them before any breach). These rules are asked of every entry, also of those after a breach, up to the first that this version cannot read: they are about the lines, the commits of a store and the names that its entries
give, which the runtime writes after a breach as before it. What is about a run (3.1) is asked up to the first breach. What W5 and W7 say of a step, the checker compares with the model, with the rest of
the trace, or with both (3.1 (a), (h)): a trace that breaks one is `rejected`. W4 it does not ask, since it is a rule of what the durable runtime writes, and
not of the model: the checker asks whether a run of the model explains the trace, and a message that comes again where W4
has none may be explained by one (in process, where an id may be given again; a copy that the network made behind a later
message). Where no run explains it, the trace is `rejected`, and the message of the rejection says that the name came before.

**Lemma W' (the runtime writes well-formed logs).** Under SA1 to SA4, every log the durable runtime and its exporter
write passes W1 to W8, where no run that exported nothing kept fewer ids or records than the headers say (section 9, "The horizons of a run that exported nothing"). *Proof.* W1: an entry is a function of its record (2.2), and records are insert-only (2.1). W2:
L7 (one chain per instance), and every commit writes `hprev` as the SHA-256 of the state record it read with that
record's own commit entry of `live` left empty (I2-F5's fix), which is the input over which the commit that wrote the
record computed its `hstate` (`prepare` in `src/runtime/store/rule.ts`); the record read is the one written (SA3). W2's
head: the state record is the one the last commit wrote, and the same input gives its `hstate`. W3: SA2g. W4: the
runtime takes an id once while it has it (`seen`, the response index, durable-proof.md 3.2), and a copy is told by its id (L4). It gives a port's ids their numbers in the order of its steps, each of which has its entry, and lets go of the oldest past the horizon, so the checker's count is the runtime's; on a `dedup` port an id goes with its record at the earliest, and that is
one of the last `records` of the port until so many messages more have one. The exception is a
`provides` port without `dedup`, where a copy runs the handler and the runtime compares its id with `lastId`, recording
the breach when it is not the last, unless the port's order allows it and the commit that first took the id, which the
response index names (its trace's `first`), is of the same queue (4.7 of durable-proof.md). W5: F1's fix
(`Instance.replies`), and a take anew writes them anew. W6: PUBLISH's
units (3.5) and settlement by `ref`; a unit is handed over after the commit that has it, so its settlement is a later commit. W7: lemma P of durable-l0.md and case 5 of 4.6 (an invisible step changes no
component part but `now`); an opening refused past `max` is answered before its handler is called, with the one event `p~Refused`, and nothing but the monitors and the goals sees an event; a record that comes back into the part was not touched while it was out of it (rule 12: only `rd`'s record takes an `Ack`); and the runtime rejects a message for one of three reasons only, `protocol`, `late` or
`window` (`Delivery.reason`), each one W7 allows. W8: PO11 restated (a breach id names one occurrence). ∎

### 2.5 PostgreSQL

The store interface does not change for PostgreSQL (O1): a commit record is a row inserted in the same transaction
as the state row, with the same `trace`; the exporter reads the rows of an instance in a repeatable-read transaction
(SA4) by version; D3 is the same clause on the same manifest. Nothing in sections 2 to 4 depends on the engine. When
several executors become legitimate (durable-proof.md Q18), each instance is still one chain (L7), so per-instance logs
stay totally ordered and the checker needs no order across instances (each instance is its own model:
docs/design/cutoff-proof.md). Decision Q14 (decided): item 2's gates G10 and G11 run on PostgreSQL when it lands, and D3 is part of its
obligations.

### 2.6 The form of an entry, and what a later version may change

0.2.0 is the first version whose store keeps these entries, and a store outlives the version that wrote it. So each
entry says its form, `form: 1`, in the store and in a file. It is the number of the entry, not of the
store: that one is in the store's own files (durable-folder.md), and the number of the file of a log is `viz-trace` in its header.

**What a later version may add under the same number** is a field that a reader of form 1 may leave out with no wrong conclusion: one that binds nothing
(as `notes`), or one that goes with a kind, an act or an outcome that is new, since a reader refuses those by
name. **What takes a new number** is the rest: a field that is left out or that means something else, a value in another form, a
field without which a reader accepts a log that is no run of the model or refuses one that is.

**What a reader does.** It reads `form` first. With a number that it does not know it concludes nothing, and says which number it was and which it knows.
With `form: 1` it refuses by name a kind, an act or an outcome that it does not know (`wellFormed`, rule `form`), and it leaves out a field that it does not know, wherever it is.
Each entry, of any form, has `form`, `x`, `v`, `c`, `g`, `hprev`, `hstate` and `kind`, each of its type: they give an entry that a reader does not know its place in the log, so a later version keeps them. An entry without one of them is of no version, and is `malformed`.
The runtime itself reads back `first` alone, which an entry may lack, so a store of 0.2.0 goes on under a later version of the same store's form.

**Reserved in form 1.** The kind `start`, with `instance`: the whole instance as it was at its version, with which the
trace of an instance begins when the trace was turned on after its first step. No version writes it yet; a reader of 0.2.0 that finds one says that the trace starts
in the middle, which it does not check, and not that it does not know the word. `losses`, for M6d. The kind `log`, with the field `log`, for a port at a log:
a message that a step appends to a log is in its `sent` as any, and has no outbox entry.

## 3. PO4: trace checking

Built in milestone M6c: `src/trace` (the reading of the form in `form.ts`, the words of an entry that hang on no run in
`says.ts`, the search in `check.ts` and `sets.ts`, the last word in `witness.ts`) and the command `viz trace check`. To a host and a user the log is the *trace* (1.3), and
so it is called here.

### 3.1 The observation of a trace, and the run it records

Fix a program `P` and an instance `x`. The **component part** of a state is durable-proof.md 4.1's without the
queues from the component: the variables, the component's protocol states, the `dedup` records, the monitors and
goals, the timers and the parts of time (`now`, `tm`, `tc`, `dk`, `tl`), the memo of pure externals, the instance
key. Of a conversation it has the component's state, and not what a broker holds or did (`rd`, `nk`, `gu`: R3 of 2.2), nor a conversation that the component takes no part in. (The queues from the component are not compared as a part of the state: the runtime holds a message until its
settlement, the model's peer may have taken it before, the difference `G` of durable-proof.md 4.4; the checker follows
the queues through `sent` and `settles` instead.)

**The `dedup` records of the component part are those the model keeps** (L0-F4): on a plain port the record of the
client's last message (`last`), on a keyed port the records of a conversation's `last` and of the message a broker may
redeliver (`rd`), while the conversation lives (`componentPart` in `src/runtime/trace.ts`). The runtime keeps more: every
record that a copy within the budgets can need while its conversation lives (Lemma D2 of durable-l0.md), and up to 64 others per port (`keepRecords: true` in `src/runtime/index.ts`, its pruning by
`DEDUP_KEEP`), or, with retention by age (M4c), until the expiry of the commit that made it. Those other records are the
runtime's memory of the network-copy assumption (Q10, L9a), with which it answers a copy the model would still have in
flight; they are no part of the model's state, so a drop of one, by count or by age, changes no component part, needs
no entry, and is no action of `ρ`. The runtime never drops a record the model keeps (`pruneRecords` and `ageGroups`
skip it, and a group of retention by age stays whole while one of its records is kept).

**The entry's `after` is read through the abstraction.** Besides the records, the runtime's component part differs
from the model's in two ways: its memo of pure externals may hold more than the model's, and it arms a timer at a date
its own way. The abstraction `α` of durable-l0.md 4.1 (durable-proof.md 4.4), by which Theorem 1 relates the two, sets
these apart. So a model state `s` **matches** an `after` when its component part is that of `after`, each part equal
up to the renaming of (g) below, but for two parts, each of which is compared one way:
- *the records of `dedup`*: each record of `after` is of a message that a step of the trace took, and holds what that
  step sent for it, and on a port with a broker also the `Ack` of a later step (rule 12 of f9-redelivery-proof.md). A
  record that `s` has and `after` has not is not asked for: it is a record that the runtime lost, and the message that
  comes again is then `received` in the trace and `replayed` in the model, which is rejected there;
- *the memo*: each answer of `after` is one that the trace gave, in the order in which it was given, and an answer that
  was there and is there no more is about a value that is nowhere in the state of the entry.

**Names.** An entry names a message that the component takes by its `id`, and a message that it sends by its `ref` or,
without one, its `id`. The names of the messages sent are all different. That of a message taken is the peer's: the
same name again in one conversation is the same message again (a copy, or a broker that sends it again; docs/spec.md,
"Ids"), and two conversations may use one name. So where the port has no `dup`, no `dedup` and no broker, no run has
one name twice, and the rejection says both things that it can be: a copy, or a sender that named two messages so.

**The observation** of a trace `L` of `x` is the sequence of the steps of its entries, each with its `act`, message,
events, external calls with their results, `sent`, `replies`, instant, readings and `after` (1.2). A dead letter is
one of them (R2): it has an event. A run `ρ` of `M(P)` **records** `L` if each entry has a place in `ρ`, in the order
of `L`, and each step of an entry has one in the place of its entry, such that:

- (a) **The steps.** The step of an entry is the action of `ρ` at its place: the same kind, port, key, message name
  and values, the same outcome, events, calls with their results and messages sent, and the state of `ρ` after it
  matches `after`. `ρ` has no other step with an event. The position of the message in its queue is not in the trace,
  and may be any that the port allows. Three outcomes change nothing that the component has: `rejected`, `discarded`
  and `replayed`. Such a step may be in `ρ`, and `ρ` may leave it out with what the peer and the network did for it
  alone (Lemma N of durable-proof.md, for any message and not for copies only). What the component did with the
  message must be right all the same: the model rejects it in that state; or a step of `L` had the message before, and
  what is sent again is what that step sent.
- (b) **The names.** A message of `ρ` that several steps of `L` take has one name in all of them, and two messages of
  one conversation have two names. This holds for a message that the component rejected too, where `ρ` has it, and
  within a unit that was refused.
- (c) **Time.** At the place of each step, `now` is the entry's instant and each counter is its reading, and between
  the place of an entry and that of the next entry with no step of the model (a settlement, an observation, a host
  refusal of 3.2), `ρ` takes no `advance`, `tick` or `move`: such an entry has no instant or reading that binds the
  model (a settlement has none, 2.2; an observation's readings are the monitors' data; a host refusal is no step of
  the model, 3.2), and in the run Theorem 1 constructs time and the counters move only right before a step (cases 4
  and 5 of durable-proof.md 4.6), never at a settlement (case 7) or at a commit that is no action of `ρ` (case 8).
- (d) **An entry is one commit.** What a step of an entry sent is on its queue until the last step of that entry was
  made: no effect leaves before the commit (Lemma W), so no peer takes it, and the network neither loses nor copies
  it.
- (e) **What became of the messages sent.** Of a message that an entry settles, by the place of that entry:
  - `taken`: the peer took it, or a copy that the network made of it. So it is with an `Ack` whose time was over, if
    the broker took it after all (rule 10);
  - `lost`: it left its queue, and the peer did not take it: the network lost it, or a contract timeout ended its
    conversation with the message on its way, or it is an `Ack` whose time was over (rule 9) and that the broker did
    not take, and then does not later. Of the two answers to a broker it may also be so that the broker took it, in
    one case each, below;
  - `unknown`, and a message that an entry has in `left`: it left its queue.

  The fate is that of the message and not of a copy that the runtime handed again. Under Theorem 1', each copy that an
  entry counts is a `dup` of `ρ` by then (3.8).

  *A refused answer that the run takes.* A broker that refuses an answer has the message, and says so with `lost`. The
  model has no refusal, only takes and losses, and a loss costs a budget that the port may not have. (1) A `Nack`: a
  broker that refuses it sends the message again, or gives it up after the last send, as one does that took it
  (f9-redelivery-proof.md 9.4); so `lost` of a `Nack` asks only that it left its queue. (2) An `Ack` whose message was
  over already in the state of `ρ` before the take: the take of such an `Ack` changes nothing in the model
  (`ignored`), and a broker that refuses it changes nothing either, so the two are one. This is not from 9.4, which is
  without `dup`: it comes up where the last `Nack` was refused, a copy of that delivery runs, and its `Ack` is refused
  too. The take that *ended* the message is never `lost`: for the broker that said so the message goes on, and in the
  run it does not. An `Ack` of the delivery's own step has no time that is over before it, and one that is refused is
  a loss, which the runtime tells as the breach `ack_refused` where the port has none. Of a message that is no answer,
  a refusal is a loss.
- (f) **Refusals.** For a step that was refused for a violation, or a unit refused whole, there is a run `ρ'` that is
  `ρ` up to the place of the entry, goes on by actions no entry shows and by the steps of the unit before the last,
  each as in (a), and whose next step is that violation: its kind, its property, and for an error of the handler its
  text and code. `ρ` goes on from that place as if the step had not been, but that time has passed to its instant.
- (g) **The values of the program's own types.** At each place the opaque values of `L` and those of `ρ` are one to
  one on what the state holds there, and ordered values keep their order (lemma R of durable-l0.md). It is not asked
  of the whole run: when nothing holds a value any more, `new` of the model may give it again, and that of the runtime
  never does.
- (h) **The words beside the model's.** An entry says more of a step than the model has, and each of these words follows
  from the rest of the trace. They are right when they are what follows:
  - a step has an instant where the program has time, and a reading of each timeline; how far an instant or a timeline
    value of its message is from these is what the act says, and `late` stands where one of them is outside its window;
  - `reason` stands at a rejected step alone, and is the one of W7;
  - the key of a message that the component takes on a port with keys is that of the step; that of a message that it
    sends is the key of the conversation, or that of the instance on a port that has it, or the name that the exchange
    got with the first message that the component sent in it; on a port without keys it has none;
  - a message that comes is of a type that its port has, and has the broker's words (`delivery`, `enqueued`) on a
    broker's port alone; a request has an id;
  - `answers` of an `Ack` or a `Nack` names the delivery that the component works on in that conversation;
  - `replies` has the replies among the events of the step, in their order, each to the last request of its conversation;
  - the ids of what the component sends are all different;
  - a record of `dedup` that was let go of does not come back, and that of the last message of a conversation is there
    while the component is in it; a call is marked as answered from the memo exactly where the memo had its answer.

  Nothing of a run enters here, so they are looked at once, before the search (`unlike` in `says.ts`), and the words of an
  entry as a whole: where a step says something else than what follows, the entries before its own are searched, and where
  a run records them the trace is rejected at this entry.

**What is not compared.** These parts of an entry bind nothing, and a change of one is accepted. The gate has the list
(`FREE` in `test/trace-witness.ts`), and fails for any other change that is accepted (7.2):
- what the host need not know, where it does not say it: the `id` of a message, its key on a port without keys or on one
  whose key is the instance's (a word of its sender, which the runtime does not read: section 9), the broker's `delivery` and `enqueued`; where they are there, two
  messages with one id or one `enqueued` are held to be one. The count `delivery` itself is the broker's own: it may be
  more than the sends that the run has, since a send may be lost, or begin again;
- of a refusal that no step of the model gives, everything but the ports of its steps and what 3.2 asks of it;
- what the runtime knew, and when: `inferred` (whether the broker told of a dead letter or the next message showed it),
  `answers.stale` (the time of an answer may be over in the run before the runtime knows), an entry that does not name in
  `left` a message that left its queue;
- what no step of the model is about: `notes`, `readings`, `beyond`, `first`, the outcome in `answered`, `operator`,
  and `breach` but for where it is;
- in process, where there is no store: in how many entries messages are settled, and the conversation of `settles.queue`.

A change of another part may be accepted too, when the changed trace is one that a run of the model has as well: another
value from a peer where no step depends on it, another instant before the next deadline, one name for another everywhere.

`L` is followed up to its first breach of a monitored assumption (Q10, 3.7), or up to a step whose event breaks a
property (a dead letter that is one is a fact, and the run of the model ends with it). The entries before that one are then
explained, and the answer is `inconclusive` (`trace.partly_checked`, 3.5). Where nothing comes before the
breach, or the trace has no entry, nothing was checked, and the answer is `inconclusive` too (`trace.nothing_checked`).

The **trace checker** `TC(P, L)` answers `accepted(ρ)`, `rejected(k, why)`, `malformed(rule)` or `inconclusive(k, code)`.

### 3.2 The explanation sets

Let `U` be the actions that no entry shows: `env_send`, `env_receive` (that a late `Ack` is taken after its time was
over among them, rule 10), `lose`, `dup`, `resend`, a `redeliver` that makes no event (the broker sends the message
again; one that gives it up is a step of an entry, R2), that the time of an `Ack` is over (rule 9), and the deliveries
that `ρ` has and that change nothing of the component. Time and the counters are not among them: `begin`, `advance`,
`tick` and `move` are made with the step that needs them, to its instant and its readings, by (c).

**A set for each conversation.** A state of `ρ` is its component part, which the trace gives, and for each
conversation what the peer and the network have there. The checker keeps the component part `K` once, and for each
conversation `q` a set `X(q)` of **configurations**: the two queues of `q`, the state of its peer, the message that
its client or a broker may send again, for each message of `ρ` that no step took yet when it was sent, for each
message of the component that left its queue and that an entry to come settles what became of it, the names of the
messages that the component rejected, and the vector `use`: what it used of each thing that conversations share. These
things are the fault budgets and, for each opening of a conversation that another may have been in the way of, the
room of its port. A conversation is a port without keys, or a key of one with keys. (The set of states would be the
product of these sets, which grows with the number of conversations as a power; the sum does not.)

**Lemma P (the conversations are apart).** (1) What a step of the component makes of `K`, its outcome, its events, its
calls and what it sends depend on the environment only by the message that it takes, by whether what it sends has room
in the queue it goes to, and by the number of conversations of the port that the component is in, which `K` has. (2)
An action of `U` changes one conversation and the budgets, and whether it may be made depends on that conversation, on
`K`, on the budget that it spends, and, for the opening of a conversation, on how many others of the port are open.
(3) So two actions of `U` in two conversations, neither of which is an opening on a port with `max`, may change
places, and so may an action of `U` and a step that is of other conversations. *Proof.* Read from `step.ts`:
`deliver`, `send`, `stepConv` and `budget` read nothing else of a state; `held` and `mayOpen` are the two places where
a conversation looks at others. The fresh value of a message that the peer sends avoids the values of the whole state,
and by lemma R any fresh value will do. ∎

So a run that records `L` is a script for each conversation, and the scripts are put together in the order of the
steps of `L`: **the scripts of configurations `c(q)`, one for each conversation, are a run if and only if for each
shared thing the sum of their `use` is at most what there is** (`share` in `check.ts`). For a budget this is its rule.
For room: an opening by the peer in `q` at a place asks that at most `max` other conversations of the port have a place
(`cap`), or, on a port with a broker, that fewer than `max` have one (`held`). Those the component is in have one, and
are in `K`. Another one has a place if its peer opened it and the component is not in it, or its last answers are still
on their way; with a broker, if a message of it waits. Whether it may have left its place by then depends on its own
script only, and it uses 1 of the room where it has not. A new message of `q` itself behind an older one that waits
needs, with a broker, a place beside that one. By (3) the others can leave first (`closed`).

**When an opening may be put off.** By (3) the actions of `U` in `q` may wait until a step is of `q`, or sends to it, or an
entry says what became of a message of `q`, but for two things. What leaves a place that another conversation needs is
made when that one opens: the last paragraph. And an opening that waits may find less room than it had.

**Lemma D (openings that may not wait).** (1) On a port without a broker, where not both sides may speak first, an
opening that waits finds room. (2) On any other port with keys (`early` in `sets.ts`), call a *place of the port* each
step that is of one of its conversations or sends to one, and each entry that says what became of a message of one. A
run that records `L` can be changed into one in which every action of `U` in this port is made right before a place of
the port, in three rounds, in each of which the conversations come one after another, in any order:
1. each up to where it has no place for the last time, if there is such a point; and the ones that need a place beside
   an older message of their own, up to the last time that they do;
2. those with an opening, or another message of the broker, still to come: all that they do;
3. the others: what they do asks for no room. Each of these may wait until a place that is of its own conversation.

*Proof.* (1) On such a port a conversation that the component is not in begins only with an opening that asks for
room, and after it at most `max + 1` have a place, `q` among them; nothing else gives a place to one that had none, so
at most `max + 1` have one at any time. Where the opening of `q` has waited until its own step, `q` had its place in
the old run, so at most `max` others have one, which is what it asks for. Until then one place less is taken than
before, so no other opening finds less. (2) That argument fails where something takes a place and does not ask: a copy
of a message that a broker's port is sent (`resend`), or a conversation that the component opens; and where a step
needs that there was a place, and needs none itself: the message that a broker gives up on (F9'). So let the actions
stay between the two places of the port between which they are. In between nothing that is observed is of the port,
and the component enters and leaves no conversation of it, so by (3) of Lemma P they may all be made right before the
second of them, and only their order is open. What `ρ` does for a delivery that changes nothing of the component, and
that no entry has, is left out (3.1 (a)). Two changes within one conversation. Where its client or the broker sends a
message behind older ones, and all of them are lost before the next place, the older ones are lost before it is sent:
that needs no more of any budget, and the one thing that asks for a message that waits, the late `Ack` of rule 10, may
come while the new one does, which is lost after it then. And of a conversation of which no step is to come, what asks
for room is left out.

Now say that a conversation *asks for one* (an opening, or a broker that sends again), or *for two* (a new message
behind an older one of its own, which has a place too). Let `B` be the number of conversations that have a place at
every time between the two places of the port, those that the component is in among them, and `a` and `b` those of the
others that have a place at the end, and that ask for two, or only for one, after they had none for the last time. Let
`m` be `max`, or `max + 1` without a broker, so that each that asks for one asks that fewer than `m` others have a
place, and for two fewer than `m - 1`.

*Round 1.* In `ρ`, at the last time that one asks for two, all the `a` have a place already, and the `B`; so `B + a -
1 < m - 1`. One that asks for two in this round finds, besides itself, no more than `B + a - 1`, for those that do not
stay have left (each leaves before the next one comes, and those that had a place at the beginning leave it when
another asks: `closed`). One that asks for one and does not stay finds at most `B + a`, which is less than `m`; and if
none asks for two and stays, it finds the `B` alone, which were there in `ρ` when it asked.

*Round 2.* In `ρ`, at the last time that any of `a` or `b`, or of the `B`, asks, all the `a` and `b` have a place, so
`B + a + b - 1 < m`: each of this round finds no more.

*Round 3* asks for nothing, and none of the others asks after it, so its conversations need not wait for each other,
nor be done here: a copy that takes a place later takes it from no one until a place that is of its own conversation.
After the three rounds each conversation is where it was. ∎

The checker makes these rounds only after the search without them found nothing (`early`), for they cost more; where a
program has such a port, a rejection is given only by a search that has them. So they cost where a trace is wrong: on
wrong traces of 50 to 170 entries of a port with a broker, up to ten times the time of the search without them, which
grows with the length of the trace and not faster. (Two parts are here for the proof alone, and no trace has shown
them needed: the third round, for which `closed` makes up where another conversation opens after it; and the same rounds
before a step that changes nothing.)

**Lemma B (what is as good).** If two configurations of a conversation are equal but for `use`, for when their
messages were sent, and for the names of rejected messages, and the first uses no more of each thing, sent each of its
messages no earlier (so it may carry each value of `new` that the second may), and keeps no name from a message to
come that the second does not keep, then every run that goes on from the second is, action by action, one from the
first. *Proof.* A budget and a room only enable (`budget`, `spend`, `mayOpen`); no rule reads them otherwise; the
other two only forbid, by (b) and (g). ∎ So the checker leaves the second out.

**Lemma O (an opening that is over).** What a configuration used of the room of an opening does not change after the
place of that opening, whatever comes, and the same is true of every other conversation. So of two configurations that
are equal but for the rooms that they used, the first may stand for the second if each choice of the others that goes
with the second goes with the first; and a room may be forgotten if each choice that has too much of it has too much
of another thing that is kept. *Proof.* `use` of a room is written at the place of its opening (`closed`) and only
copied after that, so the vectors of the others at any later place are among those that they have now. ∎ The checker
does both after each entry (`settle`). Without it, the set of a port at its `max` doubles with each opening: a right
trace of 174 entries had more than 20,000 configurations, and has 24.

**What comes no more.** The name of a message serves (b) alone: it says which steps to come may take it, or a copy of
it. After the last entry that has the name, no step to come may, and two messages that are equal but for such names
are equal in all that follows: so each of them gets one and the same mark, which is no name of a step to come
(`fade`). Likewise a record of `dedup` of whose message nothing is left, neither in a queue nor to be sent again, is
asked for by nothing that follows, and is left out of the configuration (`normal`); that the trace's own records are
right is looked at where they are (3.1).

**The checker.** `closure(q)` is the set of all configurations that actions of `U` in `q` give from those of `X(q)`,
each made by the step function on a state with `q` alone.

```
CHECK-TRACE(P, L)
  0  the form of the files and W1 to W3, W6 and W8 (2.4), else malformed; the words of 3.1 (h), else rejected (trace.step, trace.message, trace.state or trace.time), once the entries before have a run
  1  K := the component part of the initial state; X(q) := {the configuration with nothing} for each q that comes up
  2  for k := 1 .. n, and for each step s of entry k in its order:
       time passes to the instant and the readings of s, and no deadline is passed on the way, else rejected(k, trace.time)
       for the conversation q that s is of, and each one that s sends to:  X(q) := closure(X(q))
       where q is to be opened at a port with max: first, for each other conversation that may be in the way, its closure too, each configuration with its use of this room
       where nothing was found without it, and an opening of the port may not wait (Lemma D): so for each conversation of the port with a step to come, in three rounds
       s is made by Semantics.step on K with each configuration of q, for each message of the name of s, or with none yet, at a position that the port allows,
         and with each configuration of the conversations it sends to
       kept: what has the outcome, the events, the calls and the messages of s, and its after; else rejected(k, trace.step or trace.state), and trace.message where no configuration has such a message
       if no choice shares what there is: rejected(k, trace.faults)
     after the last step: for what entry k settles and counts, X(q) := those of closure(X(q)) where it is so, else rejected(k, trace.settlement or trace.copies)
  3  one choice that shares what there is, its scripts put together as one run ρ, which is played (3.5): accepted(ρ)
```

A step that changes nothing (`rejected`, `discarded`, `replayed`) is asked of the model on `K` with its message alone,
and each `X(q)` keeps, beside the configurations where `ρ` has it, those where it has not. An entry that has no step
of the model has the last part of line 2 only. What the entry of a commit sent stays on its queue while the steps of
that entry are made (`held`), by (d).

**A step that was refused** is tried on a copy of `K` and of the sets: the steps of the unit before it are made, then
the refused one, which must be that violation; of each `X(q)`, the configurations from which the try goes through are
kept as they were before it, `use` included (`refusal`, `alongside`). What a try needs of a budget beyond what its
configuration has used already is used by `ρ'` and not by `ρ`, but all the conversations of the try must have it at
once. So where the tries of several might need more than there is, that is one more thing that they share, with its
own numbers, from there on.

*A full queue.* A step that was refused for `queue_full` has the events that it made before the send that failed. So the
next event that the step function gives is that send, and its queue is the one that was full: of that conversation the
configurations are kept in which it is full, and of each other one to which the step had sent those in which there was
room.

A **host refusal** is a refusal whose violation is not the step function's (case 8 of durable-proof.md 4.6; T10 and T3
of durable-l0.md, section 3), which the entry marks with `host`: a `runtime_error` with the code `runtime.no_adapter`,
`runtime.adapter_not_boolean` or `runtime.impure_answer` (the host's external failed, `AnswerStop`, in
`src/runtime/index.ts`), or `runtime.not_opaque` (the host's `fresh`, or its `instanceKey`, gave a value that is no opaque one: each that the model gives is one. That of `fresh` is refused as it comes, null and undefined too, and the key where a handler uses it), an error that a function of the host threw in the step (an external, or `fresh`), or an `outside_date_range` (the
step outside the date clocks' ranges, recorded with its breach). Such a step has no answer the step function could
replay (no boolean, or no step at all), changes nothing, and is no action of `ρ`. So no run says what it is, and what is asked of it is what the
runtime writes, by the program and by the trace:
- `host` stands at a `runtime_error` or an `outside_date_range`, with no `property` and no `where`, which only the step function gives (but for `runtime.not_opaque`, which has the line of the handler that uses the key); and an `outside_date_range` always has the mark, and neither a code nor a `copy`. Otherwise
  the entry is malformed;
- the code of a `runtime_error`, if it has one, is a published one: of any kind, since a function of the host may throw a `RuntimeError` of its own, also with the code of an error of a step (shown). One that this version does not know is of a
  newer runtime, and the answer is `inconclusive` (`trace.newer_form`);
- a step of the program asks the host for a value: the service has an external, or a handler has a `new`. No other function of the host ends a step with this mark (shown: a clock, a schedule and ten more hooks that throw, each at its first
  three calls, on the 89 programs that have neither: 843 threw, and none of 1,215 refusals had it);
- where it is the range of the dates, the program has one, and the instant of the step is outside it, or the answer to its request may be due after its end.

The last two are asked before the search, as the words of (h) are, and the trace is `rejected` there (`trace.refusal`). The other words of the step are taken as the entry has them.

A **copy past the budget** is refused for a violation of the step function's, and no run has the step, since the network could not make the copy: the entry has `copy`, the id of the message. It is taken at its word where the same message, by its id, its name, its key and its values,
was taken before on its port, or earlier in its unit, and where a copy makes a step there at all: the component provides the port, without `dedup`, and no broker sends its messages again. Otherwise the trace is `rejected`, as above.
The runtime itself tells a copy by the port and the id alone. So where a sender gives one id to two messages, of two conversations for instance, the runtime may refuse the second as a copy, and the trace is `rejected` there: an id names one message (docs/spec.md, "Ids"), a sender that gives it twice breaks that contract, and what the runtime
then says is of no run. The command says so, and does not accept it.

A refusal may have `steps` of
its own too (a dead letter that the refused delivery showed): they are kept, and are checked as those of any entry,
before what was refused. A delivery that reenters a running step (`runtime.reentrant_delivery`) has no entry: it is a
no-step answer (3.6).

**W4, W5 and W7 are not the form.** What the rules of 2.4 say of ids, of replays and of steps that change nothing is not
asked of the files: a trace that breaks W5 or W7 is the trace of something, and of no run of the model, so it is
`rejected`, with the entry where that is so; W4 is not asked at all (2.4). `malformed` is left for what no runtime
writes: a line that is damaged, an entry that is missing or was changed, two that claim one place, and a settlement of a message that no
step sent, or that was settled before (W6). The gate compares the two readings of the
form, that of the checker and that of the runtime's gates (`wellFormed`), on the traces of the runtimes and on the
same with a line changed.

**How a line is read.** A trace is a file that anybody can write, and each text has one of the four answers. So a line is taken for any JSON value, and no step of the checker reads that value: it reads what `form.ts` makes of it, part by part, which has the parts of form 1 alone, each of its
type (`ENTRY`, a table that the compiler holds against the types of an entry: one without a part, or with a part of another type, does not compile). Where a part is not there or is not of its type the trace is `malformed`, and the part is named. What comes before that, the canonical text of the line, the parts of each form (2.6) and the
words that a later version may have added, is read by functions that take any value. A line has at most 100 lists and objects, one in another, since one with enough of them would end the reader itself. No runtime writes as many. How deep an entry is, form 1 says, and not the program: a type of a program has no list and no object within another but a `map` with the fields of its values,
and the deepest place, a value of a message in a record (`steps[].after.dd[].r[].a[]`), is in 9 of them. What a host gives is a text, a flag or a whole number wherever it is in a line: of its `RuntimeError` the values that the code names, of its `retention` the two numbers, and a number that is not whole is a text, or is left out.
(Before, a `retention` with a part of its own 200 deep gave a trace that the checker refused; one of `Infinity` made each delivery throw; and after an error with the value 0.5 `exportTrace` of a store threw: shown.) The gates are `test/trace-damage.ts` and, for what the runtimes write, `test/trace-runtime.ts` (7.1).

**The budget of the checker.** A set of more than `--limit` configurations (20,000), or as many ways to share the
budgets, ends the search of that instance with `inconclusive` and the entry: never with one of the other two answers.
So do more than `--limit` moves back of the timelines, beyond one for each reading: a timeline goes back by `R` at most at a time, so the run has an action for each move, and two readings of a timeline with `back 1 max 1000000` can ask for a million (shown: 973 MB for two entries).
So do an entry of a form, or of a kind, that this version does not know, one written while no trace was kept, and a
trace that starts after the first step of its instance; but not before every entry up to there was checked, so a
rejection before that entry is one.

**The order of the search.** It first tries only the actions that the trace to come gives a reason for (no copy where
no message comes again, for instance), and where that explains nothing it starts again with all of them, and where that explains nothing either, and a port is
one of Lemma D (2), once more with the openings that may not wait: so a rejection never comes from one of these choices. Two configurations are one only when their texts are equal (PO18's rule: a
hash only speeds up a look-up), and nothing is chosen by chance or by the clock, so the answer, the run and the first
rejection are the same on every run, byte for byte.

**What `viz run` lists.** The run is given as actions that `viz run --trace` takes. Of several messages in a queue
that are equal in every part the step function lists one take (`enabled`; Lemmas R1 to R5 of reorder-takes.md), and
the trace may name another of them: the run then takes the one that is listed, which is the same run but for which of
the equal messages is which (`listed` in `witness.ts`).

### 3.3 Lemma C: the explanation set is finite and exact

Say that configurations `c(q)`, one for each conversation, **go together** when for each shared thing the sum of their
`use` is at most what there is.

**Lemma C.** For every trace and every `k` at which the search has not stopped, each `X(q)` after entry `k` is finite,
and some run `ρ` records the first `k` entries of `L` if and only if there are configurations of the `X(q)` that go
together; each such choice is the end of such a run, and the end of each such run is covered (Lemmas B and O) by such
a choice.

*Finite.* Between two entries the component part does not change (only visible steps change it), and time and the
counters are moved only with a step. The queues to the component hold at most `queue` messages that are not copies
(rule 1) and at most the `dup` budgets of copies; the queues from the component hold what the trace sent and what the
budgets copied; the peers' protocol states are finite; the budgets are finite (`loss any` is never spent, and only
removes; a broker that sends again without a budget does so when nothing of the conversation is on its way). The
values of a message that no step has taken yet are not chosen: it has a number, and when it was sent; the step that
takes it gives it its values, and by (b) each later one must be the same. That a peer may send these values there is
asked then: the types of the message, the senders that `allow` lists, and that a value of `new` was made before the
message was sent. What a message that no step takes carries matters to nothing in the trace: in the run it is given
any value of its type, and a date or an instant of it is read by no rule. So `closure` ends.

*Exact.* By induction on `k`. With no entry there is one configuration for each conversation, that of the initial
state. Let `ρ` record `k` entries. Cut at the place of entry `k - 1`, it records `k - 1` of them, so configurations
that go together cover its end (induction); by Lemmas B and O what follows in `ρ` may be made from them too. By Lemma
P the actions of `U` that follow are those of each conversation by itself, and `closure` has every one of them that
changes a conversation that entry `k` is about or that must be out of the way of an opening; the others are made
later, when an entry asks for them, which (3) of Lemma P allows, since between the steps of the trace nothing of other
conversations is observed, or in the rounds of Lemma D where they may not wait. Each step is made with every position of its message that the port allows. So what `ρ` has
is kept or covered. In the other direction, each configuration that is kept has its script (`from` and `items`), each
action of which the step function made, and by Lemma P the scripts of configurations that go together are one run. The
constraints of (e) are the filter after the last step: a configuration keeps what became of a message from when it
left its queue to the entry that settles it. For a refusal, the try is a run `ρ'` in the same sense, and the
configurations kept are those before it from which there is one: that the tries of all of the conversations can be
made at once is the thing that they share from there (`alongside`). ∎

The gate PO4-B (7.3) compares the two directions on short traces of small programs with a search of whole states that
shares nothing with the checker but the step function: two conversations at a `max` of one, two ports that share a
budget, a broker with a late `Ack`, a unit refused for its second step.

### 3.4 Lemma E: an entry is its step

**Lemma E.** The entry of a commit of the durable runtime (2.2) holds the message, the externals' answers, the instant
and the readings the step passed to the step function (through the generated handlers, PO17), and its outcome,
events, sent messages and the component part it committed.

*Proof.* By construction, as L3 of durable-proof.md: the entry is built in the same place as the transaction `T`
(STEP line 6), from the same values, which the in-process runtime gives to what keeps the trace as it makes the step (`Tap`, `src/runtime/trace.ts`) and before it gives the host anything of it: the delivery's arguments (`receiveIn`), the answers the externals gave in the
attempt that committed (an attempt cut by a crash commits nothing, case 2 of 4.6, so its answers are in no entry), the
clock and the readings the step read (`passTime`, `observeLines`), and the result `r` of the step (`apply`). The
component part is that of the committed payload's state (L2). ∎ The gate G10 checks it on every run of G1.

### 3.5 Theorem 4 (PO4)

*What it rests on for a broker.* On a port with `redeliver` or `dead_letter`, that the trace the runtime writes is one
of these (Corollary 4.1, and so what completeness is worth there) rests on f9-redelivery-proof.md 9.4: that the steps
and the settlements which the ledger commits are those of a run of the model. Theorem 4 itself is about the model and
a trace, and needs nothing of it.

**Theorem 4.** For every program `P` and every trace `L` whose form is whole (W1 to W3, W6 and W8), where the answer is
not `inconclusive`:
1. **Soundness.** If `TC(P, L) = accepted(ρ)`, then `ρ` is a run of `M(P)` that records `L`.
2. **Completeness.** If some run of `M(P)` records `L`, then `TC(P, L)` is `accepted`.
3. **The first rejection.** If `TC(P, L) = rejected(k, ...)`, then some run records the first `k - 1` entries and no
   run records the first `k`; and no run records any trace that extends the first `k` entries.

*Proof.* (1) rests on nothing of 3.2. The run that the search found is written as a list of actions, and `witness.ts`
plays it from the initial state with `Semantics.step`, in the mode of `viz run`. It keeps, for each queue, the names
of the messages in it, and for the opaque values the two-way table of (g), and checks (a) to (g) of 3.1 as they are
written there, step by step and entry by entry: it does not ask the search why. It counts the entries itself, so one
that the search left out is seen. The actions between two steps are played in the order in which the search made them,
which is that of the rooms. A list with an action that is not enabled, or whose step is not that of its entry, is refused
there; so is the delivery of a message of a broker for which the port has no place (`noPlace`), which the step
function would take for an opening past `max`; and the answer is then `inconclusive` with the code `trace.replay`, and
never `accepted`. Then the same list, as JSON, is given to `run`, the function of the command `viz
run`. What (h) asks is of no run, and `says.ts` compares it before the search. So soundness rests on the step function and on three files, and on nothing that the search concludes:
`form.ts` (2.4), `says.ts` and `witness.ts`. That these three ask for all of 3.1 is not proved by machine. The gate `test/trace-witness.ts`
gives the evidence, from two sides (7.2): each condition of `says.ts` and of `witness.ts`, taken out alone, lets a changed trace through, but for a few that it names with what
holds them; and each part of an entry was changed, in right traces of every kind of program, and a change is accepted
only where 3.1 says that the part is not compared, or where the reference has a run for the changed trace.
(2) By Lemma C, if a run records `L`, then after each entry there are configurations that go together, so no set is
empty and the search ends with a choice; each choice is the end of a run that records `L`, which `witness.ts` takes.
The words of (h) are then those that follow from `L`, since they follow in the same way for every run that records it.
(3) At the first entry where no choice is left, by Lemma C no run records the first `k` entries, and one records `k -
1`. A run that records a longer trace records its first `k` entries (cut it there), so none exists. ∎

So `accepted` is of each entry of the trace, from the first to the last, with no exception. `inconclusive` is an answer of
four kinds: the budget of the search ended (3.2); the trace has an entry that this version does not read, or starts late; the
trace was checked in part, or not at all; and `trace.replay`, a fault of the checker itself: no trace of the gates gives it.

*Checked in part* (`trace.partly_checked`). At the first entry `k` with a breach on record, or with a dead letter or a late
answer that breaks a property (3.1), the check of the instance stops. By (1), for the first `k - 1` entries, the run given
records them; by (3), had no run recorded them, the answer would be `rejected`. Of the rest nothing is said. `viz check` ends with 0
where all is proved and for nothing else, and so does this command. The report keeps what was found: `accepted` counts the
instances that are explained as a whole, and `stopped` has each of the others with `k`, why, what the runtime told, and how many
entries there are from `k` on. `rejected` and `malformed` go before it. It is so also where `k` is the last entry:
- an entry with a breach is not compared. Its step may be one that no run has (a timer that fired beyond its lag), and where a run has it, the runtime said that the assumptions did not hold as it was made;
- a late answer ends the run before the step of `k`, by the instant at which that step is;
- a dead letter that breaks a property is compared as a step: its event, the properties and the state after it are the model's. But the run has no state after a violation, of which the rest of `k` could be asked (the steps behind it in the same commit, what it
  takes off its queues, what it settles), so the entry as a whole is not explained. And the answer does not go from 0 to 3 by the next entry, whatever that one says.

The rejection names entry `k`, its step where it has several, a code and a sentence of what is not so (the outcome, an
event, a variable, a call, a message sent, a settlement, the time, the budgets), what the model has there and what the
entry has, and the configurations of the conversation before the entry (three at most, with how many more there are).
The report is versioned JSON (`viz-trace-check/1`), as every output of 0.2 (principle 6), and `--text` says it in
lines.

*What is not asked.* That a deadline of `respond within` passed is known when a step or a `tick` comes: a trace that
ends, or is silent, with a response due is accepted. The model says more of such a program than
its trace can (`viz check` has every run), and the runtime reports the late response when it makes the next step.

### 3.6 Write-ahead and the completeness of the log

PO4's second clause: no effect of a step is visible before the step is logged. The effects are those of
durable-proof.md 1.2 (an acknowledgement, a hand-off) and two more answers the runtime gives: the answer of a retry
from the response index (3.7) and the answer of a refused step (an error to the sender). Reports to hooks (`onBreach`,
`onViolation`, `onStoreBreach`) are not effects (1.2). One more kind of answer leaves the runtime: a **no-step
answer**, one that asserts no step was taken and changes no committed state. At a receiver: a deferral (a 503 of
retention by age, the deferral of B + E, the instant past L0-F3's `max + 1`, C4r's receipt), the 422
`runtime.unit_over_capacity` and the 403 `runtime.peer_unauthenticated` (both answered before any step: Q3 covers the
refusals made by a step, these are refusals before one), and the refusal of a delivery that reenters a running step
(`runtime.reentrant_delivery`, thrown to the host's callback). At a sender: its handling of a 503 or of a verified 403,
which keeps the unit in flight with nothing committed. None has an entry.

**Lemma W (write-ahead).** In every execution of the durable runtime, every effect is given after the commit of the
record of the step it answers or carries:
- *an acknowledgement*: STEP line 10, after the commit of line 7 (`res = ok`) and its check (line 8);
- *a retry's answer*: read from the commit record the response index names (3.7), which therefore exists;
- *a hand-off*: PUBLISH hands outbox entries it read from the store (line 1), which only a committed transaction
  inserts; a replay's copies are outbox entries of the replay's commit;
- *a refusal's answer*: where a trace is kept, after its refusal entry is committed (Q3 (a), built with M6b: I2-F2 closed);
- *a no-step answer*: it answers no step, so there is no record for it to follow, and it tells nothing the log lacks.

*Proof.* The order of the lines, in one executor's exclusive window (3.1), with SA1 (a commit is whole). A commit
answered `fenced` stops the run before any effect (2.4 of durable-proof.md, R2). A no-step answer says only that the
message was not taken now. In `M(P)` that is a delay: the message stays in its queue to the component (in flight),
the component takes no step, and a later take of it is its first delivery. No action of `ρ` corresponds to the
answer, so `obs(L)` and the constraints of 3.1 are the same with the answer as without it: a run that records `L`
records it whatever the answer, and a crash after the answer loses no entry, there being none. The answer changes no
committed state, so the state record is still the one the last entry's `hstate` hashes. (When the attempt kept a
monitor's readings, its observation commit is an entry of its own, committed before the answer as any commit precedes
its effect.) The 422 `runtime.unit_over_capacity` is a no-step answer at the receiver and a refusal at the sender: the
sender hands the unit again within its tries, then settles it `lost`; so in the model it is a loss, which the
sender's log explains by that settlement and D-FT-10 counts against the `loss` budget (I2-F4, M6d). The 403
`runtime.peer_unauthenticated` is no answer at the sender (the unit stays in flight, durable-op6.md 11.5), so neither
log has an entry for it. A reentrant delivery has no entry because another step of the instance holds its exclusive
window: an entry would be a commit between that step's read and its commit, changing the version it read (L7), and the
refusal reads and changes nothing. ∎ What W can check of a no-step answer: W2's head (the state record is the one the
last entry's `hstate` hashes, which a no-step answer that changed committed state would break) and W4 (a later take of
the message is its id's first take); no other rule of 2.4 sees it, since it leaves nothing in the log. The order gate
(`order` in test/durable-runtime.ts) already checks that every commit and effect is followed by a check; G11 adds that
every effect is preceded by its record (section 7).

**Retention by age (M4c) is covered.** Its commits are logged as every commit is: the commit past an expiry that stamps
its group, and the observation commit that raises a fence or keeps readings, each has its entry. Its drops of ids and
records are outside the component part (3.1), so a drop between entries changes no `after`: G11 (vi) checks it on a
settlement commit that drops a group by age.

**Lemma X (nothing logged is lost).** At every point of every execution, with crashes at any point (χ, π, ρ of
durable-proof.md 3.8 and ε of 2.3) and any number of runs, every commit record that ever was in the store is in the
export file or in the store, given SA3 for both (the store, and the file after `fsync`).

*Proof.* A record leaves the store only by a commit whose `K` deletes it (2.1: records are insert-only), and D3 puts
it in `K` only if the state record that commit read marks it `exported`; the mark is written by a commit of an
executor whose exporter appended the record and synced the file (EXPORT line 3) before (line 4 is after line 3, and the
marks ride on a later commit). By SA3 the file keeps the line, and the store kept the record until then. A crash before
the mark loses only the mark (in memory), and the restart's exporter appends the record again (W1). ∎

So after any crash, a run of `EXPORT` on every instance makes the export hold every committed step: the log is
complete. With Lemma W: no effect leaves without its step in the log, and no step leaves the log once in it.

### 3.7 Corollary 4.1: the runtime's logs are accepted

**Corollary 4.1.** Let `E` be a finite execution of the durable runtime under the hypotheses of Theorem 1 (or 1'),
and `L` its log. For each instance, the prefix of `L` up to the first entry that records a breach of a monitored
assumption, or whose dead letter or late answer breaks a property (or the whole of `L` if none), is accepted by the checker.
Of the whole of `L` it then says `inconclusive`, stopped at that entry.

*Proof.* By Lemma W' the log passes W1 to W8. Let `ρ` be the run Theorem 1 gives for `E` cut at that breach. Each
visible step of `E` is committed, and its entry is the step (Lemma E), whose observation is `ρ`'s (case 4 of 4.6),
the component part it committed being `ρ`'s through `α` (durable-proof.md 4.4), so `ρ`'s state matches its `after`
(3.1); each invisible committed step is a stutter of `ρ` (case 5, and Lemma N for a copy whose delivery changes
nothing); each settlement commit is where `ρ` takes `env_receive` or `lose` (case 7) or has taken it earlier as a lazy
receipt, so (e) of 3.1 holds; each refusal for a violation is the model's violation from that state, and each host
refusal (3.2) no action of `ρ` (case 8); instants and readings are those of `ρ`'s `advance` and `move`, taken right
before a step (cases 4 and 5), and `ρ` takes none at a settlement, an observation commit or a host refusal, as (c) of
3.1 asks. So `ρ` records the prefix, and Theorem 4 (2) applies. On a port with a broker the cases are those of f9-redelivery-proof.md 9.4, on which this rests there: a dead letter that was reported or shown is a
`redeliver` of `ρ` at its step, and a late `Ack` the actions of rules 9 to 11. ∎

The contrapositive is what the design asks of step 8: a log the checker rejects at entry `k`, before any recorded
breach, is evidence that one of the hypotheses failed without its monitor seeing it: a named assumption (EA1 to EA6,
SA3, C4f, the honesty of an adapter or of the host), a fault outside the proof boundary (a bug in the transport, the
store, the exporter), or a gap in a monitor. The rejection's entry is where to look.

Decision Q10 (a) settles what the checker does after the first recorded breach (it stops on that instance and reports
the prefix checked and how many entries follow): Theorem 1 says nothing of the run after it, and the model may have no
run there (a timer fired beyond its lag, for instance, is no `advance` the model allows).

### 3.8 With the durable runtime

- **Crash points.** A crash at χ0 to χ2 commits nothing: no entry (the attempt's externals are in no record, Lemma E);
  the sender's resend is a first delivery (case 2 of 4.6). At χ3 to χ7 the entry exists; what is lost (an
  acknowledgement, a check, an arming, a report) is no model action. At π1 to π3 the unit is unsettled or settled in
  the store as in the log; a unit handed again after the restart is a copy (below). At ε1 to ε3, Lemma X.
- **Replay copies with their own identity (F1).** A replay's copies carry the ids of the replies they repeat and are
  settled by their own `ref` (W5, W6). They are not the model's messages (`α` leaves them out, L4): a copy's
  settlement constrains nothing under Theorem 1; under Theorem 1' it is the copy's `env_receive` (below).
- **Theorem 1', EA6 and Lemma N** (M4b-2). On a port whose receiver acts on copies, the runtime counts each unit it
  hands again (its `counted` entry, made by an observation commit before the hand-off). The constraint (e) of 3.1:
  `ρ` has one `dup` of the counted message per counted copy, taken while the original is in its queue (L5 places it
  right after the step that appended it), and the copy's `taken` settlement is its `env_receive`. By EA6, on such a
  port and every port sharing its `dup` budget, the network makes no copy of the component's messages, so no
  other `dup` of a message from the component is needed there. A copy to the component whose delivery
  changes nothing (a rejection, or the last step, refused) is left out with the action that made it (Lemma N): it is an
  invisible entry or a refusal, and no `dup` is required for it. This is G1''s construction (`extendedRun`), done by
  the checker from the log alone.
- **D-FT-1, unknown outcomes.** A hand-off answered `unknown` commits nothing (3.5 of durable-proof.md): its messages
  stay in the queue from the component in the explanation set, to be taken later or lost within the budget. On a port
  without a broker a unit is settled `lost` only when no attempt may have reached the receiver (3.5), so a `lost`
  settlement is a loss in every run, or the end of the conversation by a contract timeout, which costs nothing (the
  message was on its way at the timeout, and its transport gave it up after that). **On a port with a broker `lost` is
  the word of a broker that has the message and refuses the answer, and it need be no loss**: the `Ack` of a later
  step may have come after its time (rule 9), a `Nack` that is refused has the effect of one that is taken, and an
  answer that came when the message was over in the run has none. An answer of which the broker says that it does not
  have the message is `unknown`, and only left its queue. (e) of 3.1 has each of these, and the step function says
  what it costs. The table of the three words and of every kind of message, each asked at the states where an honest
  peer can say it, was gone through once by script, with the checker and the reference: `taken` and `unknown` are free
  in each, and `lost` was not in two, which (e) has since: the refused `Nack`, and the message that a contract timeout
  had discarded. Each case of (e) has a trace by hand in `test/trace-check.ts`.
- **Units.** A unit receipt is one entry with several steps, checked in their order (3.2), those of messages rejected
  or refused past `max` among them (durable-l0.md, L0-F16), and with the members that made no step in `answered`; a
  unit refused whole commits nothing of the unit (a refusal entry by Q3 when a step of it was a violation, or nothing
  but an observation commit); a unit's settlement has one fate for all its messages (W6). An opening refused past
  `max` is a step as any other, with its one event `p~Refused` and with the monitors and the goals after it, which a
  property and a goal may ask of.
- **Brokers.** What the component answers is settled as any message of it, by `taken`, `lost` or `unknown` (2.2, 5 to 7). What the broker did with a message, the runtime learns from the next
  delivery or from a report: the sends that reached no step are `redeliver`s of `U`, each followed by a `lose` within the budget, and the last one, where it gives the message up, is the step (R2).
- **Observation commits** are entries with no step: they carry readings and ledgers, which are the monitors' data
  and bind no counter of the model; as at a settlement, no time passes and no counter moves there in the run (3.1
  (c)): they move with the next step.
- **Fencing.** The generation in each entry orders runs (W3). A commit answered `fenced` that applied before the fence
  is in the chain and in the log; a commit of a fenced generation after the fence never applies (SA2g), and a log that
  shows one is malformed (W3): the trace checker monitors SA2g after the fact, as K0 does at the next check.
- **Breaches.** Each entry carries the breaches its commit recorded (PO11 restated). The first one on an instance ends
  the prefix of Corollary 4.1 (Q10).
- **A rejection before the breach.** The runtime records a breach where it sees one, and some it sees later than the
  trace shows it. By (e) a message that settled `lost` and that its peer answers all the same had a copy, which the
  network made, and which costs one `dup`. The runtime does not draw this conclusion: it counts the copies that it
  hands again itself (EA6), and has a breach for the first of those beyond the budget. So where `dup 1` is declared, a
  request that was lost and is answered, and then one copy counted of the next request, is a trace that no run explains: it is `rejected` at
  the count (`trace.copies`), and the breach comes with the next count, or never. Both are right. The network left
  what the service declares, as the rejection says, and the runtime will say so when it sees it (shown: "the component
  asks a peer" with the writer's seed 206, rejected at entry 18, its breach at entry 20; by hand in `test/trace-check.ts`).
  Corollary 4.1 is about a run within the assumptions, and this one is not. A monitor that draws the conclusion would
  put the breach where the rejection is (section 9).

## 4. PO3: fault injection

### 4.1 The fault behaviors the verdict covered

`viz check` proves a property of every run of `M(P)`: of every interleaving of the component's steps with the
peers' actions and the network's faults within the declared budgets (docs/spec.md, "Faults" and rules 6 to 8 of
"Actions"). The **fault actions** are `lose` (rule 6), `dup` (rule 7) and `resend` (rule 8), each spending the budget
of its kind that covers its port, and a take out of order: an `env_receive` or `deliver` with `index` > 0, which
spends a `reorder` unless the contract has `order none` (`take` in step.ts). (`redeliver`, F9, is the broker's own
action, with no budget; the injector plays it as the broker peer does, and it is not counted among the faults.)

The **fault behaviors the verdict covered** are the runs of `M(P)`, each seen with its fault actions in place: a fault
is meaningful only where it happens, relative to the sends and steps around it. For a bound `d`, `Runs_d(P)` is the
set of runs of at most `d` actions over the small value domains of the conformance harness (`domains` in
test/conformance/harness.ts: every value a branch of the component distinguishes, and one more opaque value than a
port's conversations). The budgets bound each run's fault actions; "up to the budgets" means that every combination of
fault actions the budgets allow, at every place a run allows it, is in `Runs_d(P)` for `d` large enough.

### 4.2 The schedule language

A **schedule** is a document in the single trace format (docs/spec.md, "Running a component"): `{"schedule": 1,
"service", "component", "steps": [...]}`, where each step has an `act` of the table of `viz run` (and its `externals`),
and may have `inject`, a list of **delay directives**, applied before the step:

| Directive | Meaning |
|---|---|
| `{"crash": point, "n"}` | the process crashes at the `n`-th time it reaches `point` (one of durable-proof.md 3.8: `chi0` to `chi7`, `pi1` to `pi3`, `rho1`, `rho2`, and `eps1` to `eps3` of 2.3) during this step's work, and restarts on the same store |
| `{"drop": "answer", "to": port}` | the answer to the next request on `port` is lost (the request was taken) |
| `{"hold": port, "until": step}` | the next request on `port` is held by the network until the given step (a delay) |
| `{"pause": point, "takeover": true \| false}` | the process pauses at `point`; with `takeover`, a new run starts and fences it, then the paused one resumes (D-FT-8) |

The **fault projection** of a schedule is its sequence of fault actions. The schedule's `act`s are the model's run;
the delay directives are no actions of the model: by Theorem 1 each is a delay (a crash and a pause with takeover:
cases 2 and 6 of 4.6, and Lemma D of durable-op6.md; a dropped answer: the sender's resend of a message already taken
is a copy, absorbed by EA4 or answered from the response index, Q8; a held request: an `env_send` placed later, the
late send of 4.4).

A schedule is **well-formed** when `viz run --trace` plays its `act`s to the end (each action enabled, each fault with
its budget), and its directives name points and ports of the program. The language is the set of well-formed
schedules; its sublanguage with no directive is exactly the set of traces of `M(P)` (by definition of `viz run`).

### 4.3 The injector

The injector plays a schedule against the durable runtime running the code of `viz gen`, and compares, after every
action, the runtime with `viz run` (the comparison of the conformance harness: events, variables, protocol states,
messages in flight, time, external calls; G1 already does this with crashes). It stands at one of two boundaries:

- **In process.** It is the harness's network: it holds the messages in flight, delivers them through the runtime's
  entries (`receive`, units), takes the runtime's hand-offs from the transport and settles them, and applies the
  faults, as `durableNet` of test/durable-runtime.ts does for G1. Every action of the model is realizable here against
  the 0.1 runtime's entries; against the durable runtime, a take out of a queue's order from the component needs more
  than the test-only transport of Q5 (a) (4.5, and the open item "Out-of-order departures on the durable runtime in
  process", section 9).
- **Over HTTP.** The runtime runs behind the HTTP adapter's durable mode (`serveDurable`), with the host clock of the
  harness, and every peer is the harness behind a proxy: the proxy carries every request and every answer between
  the adapter and the peers, and realizes each action of the schedule (4.4). A peer may also be another durable
  runtime (a VIZ peer), for the fencing headers and EA4.

The **enumerator** produces the schedules: the runs of `M(P)` up to the bound, from the step function's `enabled` in
its fixed order (the search of the conformance harness, `traces`, extended from one trace per target to every run, or
to every fault edge: decision Q6), and, for each, the delay directives up to their bound (Q7).

### 4.4 The realization over HTTP

| Action of the schedule | Realization by the proxy and the harness's peers | Image in the runtime |
|---|---|---|
| `env_send(p, m, v)` | the peer posts `m` with a fresh id; by EA3 not before its previous message on the queue was answered, unless the contract has `order none` or a `reorder` budget | nothing until a step takes it (late send) |
| `deliver(p)` | the proxy forwards the first request of the queue; the answer goes back | the committed step (case 4 or 5 of 4.6) |
| `deliver(p, index i)` | the peer has pipelined (allowed by the contract, EA3); the proxy forwards the `i`-th request first, holding the others | the same step, out of order, the `reorder` spent |
| `lose(p, to_component, i)` | the proxy drops every try of that request, and the peer gives up | none (the message never enters `ρ`) |
| `dup(p, to_component, i)` | the proxy keeps the request's bytes and forwards them again, with the same id, at the place the copy holds in the queue | a discard, a replay, or a step (a provides port without `dedup`) |
| `resend(p)` | the peer posts its last message again, same id | as `dup` |
| `env_receive(p)` | the proxy forwards the head unit's hand-off to the peer, which takes it (2xx) | the settlement commit, `taken` |
| `lose(p, from_component, 0)` | the proxy answers every try of the head unit with an answer that proves it not taken (a refused connection, or a 4xx without fencing headers, on a port not bound to a VIZ peer: durable-op6.md 11.2) | the settlement commit, `lost` (only when no try may have reached the peer, 3.5) |
| `dup(p, from_component, i)` | the proxy sends the message to the peer again, alone, with its id (to a VIZ peer: see below the table) | the peer's affair (EA4), or a copy it acts on; excluded on a port where the runtime counts its own copies (EA6, 4.7) |

With a VIZ peer, a copy from the component is a copy of a whole unit: a request with part of a unit some of whose
messages the peer took is a finding of the peer, not run (durable-proof.md 3.7). So a `dup` of part of a unit of
several messages is played with the harness's peers, which take each message as the model's peer does, and with a VIZ
peer only as a copy of every message of its unit, in a row.

**Lemma I1 (one step).** At every point of a schedule's play, at either boundary, the actions the injector can apply
next are the actions `M(P)` has enabled in the state `viz run` reached on the schedule's prefix (restricted, over
HTTP, by Lemma U), and applying one spends what the model spends. *Proof.* The injector applies the schedule's next
`act` only; `viz run` played the same prefix and accepts the action (the schedule is well-formed); the injector's
network holds exactly the model's queues (the comparison after every action checks `in_flight`), so the action's
message exists and its budget is the model's (`fb` in the state `viz run` shows). ∎

**Lemma I2 (realization).** Over HTTP, the realization of each action in the table has the image in the third
column, given the runtime's code as durable-proof.md section 3 describes it. *Proof.* By cases, from the adapter's
rules (`http.ts`, the durable mode's header comment): a 2xx answer is the only one that takes a unit; an answer that
proves the unit not taken at every try ends the tries `lost`; a try with no answer is `unknown`, not `lost` (D-FT-1),
which is why a loss is realized by refusals and never by dropping an answer; the sequential publisher hands the head
unit only (Q9). On the side of the component, a request is one delivery or one unit, committed or refused whole
(3.7). ∎ The gate G9 (iii) checks each row against the runtime's log on every played schedule: the image is in the
log (a settlement, a step), and nothing else is.

### 4.5 Lemma U: what the transport can realize

The HTTP adapter hands the messages one commit appended to one queue as one unit, one unit at a time per queue, the
next only after the previous one's settlement is committed (durable-proof.md 3.5, decisions Q1 and Q9). On a port with
`redeliver` each message is a unit of its own (Q1 as amended). A peer
therefore cannot take a message of the component before an earlier one of its queue, nor take part of a unit. Call a
run **realizable** when, on every queue from the component, (U1) its messages leave the queue (by `env_receive` or
`lose`) in the order they joined it, and (U2) the messages of one unit leave with one fate, all taken or
all lost: those one step appended to it, or, on a port with `redeliver`, one message, of which (U2) says nothing. So on
such a port a run with only a part of a step's messages taken is realizable too. `R_d(P)` is the set of realizable runs in `Runs_d(P)`.

**Lemma U.** For every execution of the durable runtime over the HTTP adapter under the hypotheses of Theorem 1, the
run `ρ` that Theorem 1 constructs is realizable.

*Proof.* `ρ`'s departures from a queue from the component are placed by case 7 of 4.6 and by the lazy receipts of
4.4: at a unit's settlement commit, the lazy receipts (b) of the earlier unsettled messages of the queue in order,
then the unit's messages, with the fate of the settlement, which is one for the unit (3.5, W6); a lazy receipt (a) or
one of lemma F takes "as few of the first messages of that queue" as needed, in order. So (U1) and (U2). ∎

**Corollary U.** Every behavior of the running system over HTTP is a realizable run of the model (Lemma U with
Theorem 1); the runs of `M(P)` that are not realizable are no behaviors of it, whatever the network does. They are still
runs the verdict covered, and the in-process injector plays them against the runtime's entries, where the harness's
network settles each message on its own (the 0.1 runtime's entries; for the durable runtime, G1 counts such runs as not
comparable step by step, `Inapplicable` in test/durable-runtime.ts, and decision Q5 (a) plays them there through a
test-only transport that hands one message per unit). One message per unit lets a run break (U2) (a fate per message),
but not (U1): the sequential publisher (3.5, Q9) hands only the head unit of a queue and the next one only after that
unit's settlement is committed, so the transport never holds a later message to hand first, whatever the size of the
units. Playing a run that takes the component's messages out of their queue's order therefore needs more than the
transport; the open item "Out-of-order departures on the durable runtime in process" (section 9) proposes how.

Over HTTP the injector also needs the late send: the model may hold two messages of a stop-and-wait queue in flight
before delivering the first, which a sender under EA3 does not do. The proxy plays such a run by the run that sends
the second message after the first is answered: the two runs differ only by moving an `env_send` later, past actions
that do not read that queue, which changes neither the observation nor the fault actions (durable-l0.md, section 3:
the late send is a choice among the runs of the model). The comparison classes are those of that move.

### 4.6 Theorem 3 (PO3)

**Theorem 3.** For every program `P` and bound `d`:
1. **No more.** Every schedule the injector plays, at either boundary, has as its fault projection that of a run in
   `Runs_d(P)`; so every injected run is one the verdict covered.
2. **No fewer, on the programs enumerated exhaustively** (the small examples, Q6 (a)). The in-process injector plays
   every run of `Runs_d(P)`, and the HTTP injector every run of `R_d(P)` (up to the late send of 4.5).
3. **Every fault edge, on every other program** (every example and conformance case, Q6 (a)). For every fault edge
   of the state graph (a state reachable in fewer than `d` actions and a fault action enabled in it, so that the run
   that takes it has at most `d`), the in-process injector plays a run that takes it (the shortest), and the HTTP
   injector one for every such edge that a run of `R_d(P)` takes. This is coverage of edges, not of runs: two runs to
   one edge may differ in their fault projections, and only one of them is played.
4. **Exactly the system's behaviors.** Every behavior of the runtime over HTTP is explained by a run of `R(P)`
   (Corollary U); so on the programs of (2) the HTTP injector leaves untested no behavior the running system can have
   within the bound, and on the others no fault edge a realizable run takes within the bound.

So on the programs of (2), the set of fault behaviors the injector produces (the union of the two boundaries) is
`Runs_d(P)`, the set the verdict covered, up to the bound; on the others, it is a subset of `Runs_d(P)` (by (1)) that
takes every fault edge within the bound (by (3)).

*Proof.* (1) The enumerator produces only runs of `M(P)` (it follows `enabled`), the injector applies only their actions
(Lemma I1), and each played schedule is replayed by `viz run` (G9 (i)). The delay directives add no action (4.2). (2) On
those programs the enumerator lists every run of `Runs_d(P)` (breadth-first over `enabled`, every action of every
state); in process every action is realizable (on the durable runtime, given the open item named in 4.5); over HTTP
every action of a realizable run is (Lemma I2, with U1 and U2 making the head unit the one a departure concerns). (3)
The enumerator's breadth-first search reaches every state within `d - 1` actions with a shortest run, and extends it by
each fault action enabled there (a run of at most `d`); the realization is that of (2). (4) Lemma U, with (2) and (3). ∎

**With crashes.** Under Theorem 1, the delay directives are no faults, and any number of them is covered: the
injector crosses every schedule with every single crash point it reaches and every pair up to a bound (as G1 does),
and with the other directives up to their bound (Q7). Under Theorem 1', a crash makes copies that spend `dup` (4.7 of
durable-proof.md): the injector's schedules leave the room: on a port where the runtime counts its copies, the
schedule makes no network copy of the component's messages (EA6, which the injector respects by construction), and
the copies the crashes make are the `dup`s of the extended run `ρ'`, which `viz run` must take (G1'). A run whose
crash copies exceed the budget ends with the budget breach the runtime reports (4.8), not with a fault outside the
verdict.

### 4.7 What the injector does not inject, and why

- **Faults beyond the budgets** are outside the verdict ("which would test outside the proof"). They are played only by
  the breach gates of 4.8, whose purpose is the monitors, not PO3.
- **Copies of the component's messages by the network on a port where the runtime counts its copies**, when the run
  also has crashes: outside EA6, so outside Theorem 1'. In a run with no crash and no dropped answer the runtime hands
  no copy, and the network's copy is an ordinary `dup` of the schedule.
- **A `redeliver`** is the broker's action (F9), played when the schedule has it, never counted as a fault.

### 4.8 Beyond the budgets: the breach gates

For every monitored budget, the injector plays a schedule that exceeds it by one, and the gate requires the breach.
Copies under Theorem 1' are monitored (M4b-2). Losses are not yet: the HTTP adapter reports a loss to `onLost`
without comparing it with `loss` (roadmap-1.0.md D-FT-10, "gap for losses"; finding I2-F4). Decision Q12 (a) builds
D-FT-10's count of losses (`L`, and `U` for the unknown outcomes) with M6, so that this gate exists for losses
too. A reordering beyond its budget cannot be realized by a sender that keeps EA3 and is then a breach of EA3 (named,
not monitored: a sequence number per queue would monitor it, N6 in 0.4).

## 5. Measurement

**What is measured** (on the examples and the corpus, per durability class D1 and D2 of durable-proof.md 6):
- the runtime: steps per second per instance and overall; the latency of a step from receipt to acknowledgement,
  p50 to max; `fsync`s per step; the cost of a check (`CHECK`); recovery time against the size of the log;
  compaction's write amplification (durable-proof.md 8.5);
- the log: the bytes of an entry (with and without `after`, Q1), the exporter's lag (records committed and not yet
  exported), the export's throughput;
- the trace checker: time per entry, the largest explanation set, the number of states the closure visits;
- the injector: schedules played, fault edges covered, crash points reached, time per schedule;
- the checker: time to a verdict, states per second (the scripts of item 11, `scripts/bench-states.ts` and
  `scripts/bench-scale.ts`, unchanged).

**What a trace costs (M6b, measured).** A step of a small service, which takes a message and sends two, so that it has three commits with their settlements; 1,500 steps over 300 instances, after a warm-up; the CPU time of the process for each
step, the median of six runs, one version after the other in turn, on a machine with other work:

| store | the runtime before M6b | with no `trace` | with `trace`: a file, and an export every 200 steps |
|---|---|---|---|
| in memory | 9.2 ms | 9.0 ms | 10.5 ms |
| in a folder | 15.5 ms | 15.8 ms | 17.4 ms |

The first two are not told apart: the runs of one version differ by more. With a trace a step takes about a tenth to a sixth more, its exports included, and an entry of this service has 500 bytes. How long one export takes is in 2.3.

**How it stays outside the proof.** The runtime reports to an **observer**: a function the host passes, called with a
frozen copy of an event (a commit, an effect, a check, a settlement, an export, a stop, as `RunEvent` already lists for
tests), whose return value the runtime never reads and whose exception it catches and counts, never rethrows. The
observer reads its own clock, never the runtime's clock interface, and writes to its own sink. The scripts run the
examples with an observer and print versioned JSON (`viz-measure/1`).

**Lemma M (non-interference).** For any observer whose every call returns, two executions of the runtime with the
same inputs (the host clock's answers, the externals' answers, the network's and the peers' actions, the crash
points) have the same commits, the same effects, the same log and the same reports, whether or not the observer is
set.

*Proof.* The runtime passes the observer a frozen copy and reads nothing back: no branch of the runtime depends on a
value the observer computed or on whether it threw (the call is in a `try` whose `catch` only counts). The observer's
time can change when the runtime's inputs arrive (a later clock reading), never what the runtime does with given
inputs; and a later clock reading is an input the theorems already range over, with the lag monitored (A1 of PO11). ∎

A call that blocks for a while is a pause of the process at that point, a delay Theorem 1 covers, whose lag A1 and
D-FT-8 report once the call returns. A call that never returns (an observer blocked on its sink) stops the run there,
as a host that hangs does: everything up to the call is as Lemma M says, and nothing follows, with no monitor to report
it. That gap is an open item (section 9, "A blocking observer").

So no measured number enters a verdict, a log or a decision of the runtime; measurement is reported, not promised (the
design's step 9). Two quantities that look like measurements are monitors, and stay so: a timer's lag (A1) and an
effect's lag after a pause (D-FT-8). The measured distributions of them say how close a run came; the breach says when
it left. A network delivery bound (D10) is never derived from a measurement.

**What the trace checker costs (M6c, measured).** Traces that the writer of the tests makes of random runs, on a
laptop with other work; the largest set is the smallest limit, of those tried, with which the trace is accepted:

| program | entries | time for each entry | largest set |
|---|---|---|---|
| three keys, and two places at the `max` of the port | 10,000 | 0.7 ms | 50 |
| messages that overtake, with a `reorder` budget | 10,000 | 1.9 ms | 100 |
| a broker, and two conversations at its `max` | 4,000 | 2.4 ms | 50 |
| a broker, and an `Ack` of a later step | 4,000 | 1.4 ms | 50 |
| a broker, and records (`dedup`) | 4,000 | 2.8 ms | 100 |
| messages in any order (`order none`) | 2,000 | 8 ms | 200 |

The time for each entry does not grow with the length (part 4 of `test/trace-check.ts` asks that), since what is over
is forgotten: Lemma O, the names of messages that the trace has no more, and the records that no copy can ask for.
Without the first, a right trace of 174 entries of a broker with a late `Ack` had more than 20,000 configurations. A
port with `order none` costs most, since each subset of what is on its way may have been taken. A rejection costs more
than an acceptance, as the search starts again with every action (3.2): up to five seconds at entry 501 of these
traces. Memory grows with the trace, which is read whole, and with its run, which is kept to be played: 100,000
entries of the first program, 45 MB of text, took 52 s and 900 MB, and as many of the one with the later `Ack` 143 s
and 840 MB.

## 6. The assumption ledger of item 2

The rows item 2 adds to the ledger (the design's "The closed loop"; durable-proof.md 1.3 lists item 1's, on which
these rest):

| Item | Side | Monitor or reason |
|---|---|---|
| a log is accepted iff a run of the model records it | proven | Theorem 4; soundness by the witness replayed by `viz run` (the trusted base: the step function and the comparison) |
| every effect leaves after its step's record is committed | proven | Lemma W; gated by G11 |
| every committed record is in the export or the store | proven, given SA3 and LA1 | Lemma X, with D3 |
| LA1, the export file returns the lines it accepted after `fsync` (also across a crash) | assumed, named | as SA3 for the store; a breach that removes a record from the log (a gap, a lost tail of a durable runtime's log by W2's head, a rewrite that breaks the chain) is seen by W2 (below), a lost line whose record the store still holds once a commit releases that record (2.4, W2) |
| the log's integrity, the export and the store combined (1.3): no record lost from it (a lost tail included, by W2's head: the chain ends at the store's state record), none rewritten so that the chain breaks | monitored | W1 to W3 at every check of a log (`malformed`; W2's hash link with I2-F5's fix) |
| SA2g, after the fact | monitored | W3 (generations never decrease along a chain) |
| an entry holds what its step read and produced | proven | Lemma E; gated by G10 on every run of G1 |
| the runtime writes well-formed logs | proven | Lemma W' |
| the environment's actions are not in the log | by definition | the observation (3.1); the checker chooses them (the explanation set) |
| an opaque value is renamed by a bijection, an ordered one by rank | proven | lemma R of durable-l0.md |
| a state is equal to another only if their canonical forms are | by construction | PO18's rule; a hash only speeds up a look-up |
| the explanation set is finite | proven | Lemma C |
| the injector's schedules are runs of the model | proven, and checked per run | Theorem 3 (1); every schedule replayed by `viz run` (G9 (i)) |
| the proxy realizes each action as its table says | checked per run (monitored by the gate) | Lemma I2; G9 (iii) compares each directive with the runtime's log |
| the transport realizes exactly the realizable runs | proven | Lemma U |
| the injector respects EA6 | by construction | it makes no network copy of the component's messages on a port where the runtime counts copies, in a run with crashes or dropped answers |
| measurement changes nothing the runtime does | proven, for an observer whose calls return | Lemma M; gated by G12; an observer that never returns is an open item (section 9) |
| measured numbers | outside every proof | reported, not promised |
| the loss budget at runtime | monitored (Q12 (a)): D-FT-10's counts `L` and `U`, built with M6d; until M6d an open item (I2-F4) | the breach when `L` exceeds `loss`; the budget reported unconfirmed when `L + U` does |
| reordering beyond the budget on a queue to the component | assumed, named (EA3) | a sequence number per queue (N6, 0.4) |

## 7. Gates, and the mutations that show each bites

### 7.1 The gates

| Gate | What | For |
|---|---|---|
| G9 | the injector: (i) every schedule it plays is replayed by `viz run` with the same fault projection; (ii) the enumeration covers `Runs_d(P)` (in process) and `R_d(P)` (over HTTP) on the small examples, and every fault edge of the state graph on every example and conformance case (Q6); (iii) every realization's image is in the runtime's log, and nothing else is; (iv) each schedule crossed with the crash points and the other directives (Q7), the runtime compared with `viz run` after every action (as G1, G1'); (v) the breach gates of 4.8 | PO3 |
| G10 | the trace checker (`test/trace-check.ts`, `test/trace-runtime.ts`): (i) the traces of the two runtimes on the corpus, in process and durable over crashes (also within a line of the file, so that the trace goes on in another one), and those that a writer of its own makes of random runs of the corpus, of random programs with a broker and of small programs, accepted, or explained up to the entry with a breach or a violation (Corollary 4.1), each witness replayed by `viz run`; no line of the two runtimes is deeper than 9; (ii) every changed trace (7.2) rejected at the first entry no run explains, as the bounded reference computes it, or `malformed` with the rule; the two readings of the form, the checker's and `wellFormed`, agree on those of the two runtimes as they are, also after a breach, and with a line changed; (iii) the bounded check PO4-B (7.3); (iv) the sets of a long trace are no larger than those of a short one; the command, with each of its results and exit codes (`test/trace-cli.ts`); (v) what `accepted` rests on, with no search before it: every kind of change of each part of a right trace is refused, or is of what 3.1 does not compare, or has a run of its own; and each condition of `says.ts` and `witness.ts` is needed (`test/trace-witness.ts`, 7.2); (vi) any text has one of the four answers, and none of them is `trace.replay` (`test/trace-damage.ts`): each part of an entry as a value of each other kind, or taken out, is `malformed` and named; a part that form 1 does not have changes no answer; and right traces damaged at random, as JSON and as bytes | PO4 |
| G11 | write-ahead and the export: at every effect, its record is in the store (the observer of tests sees the commit before the effect); a crash at every point of 3.8 and 2.3, then the exporter run to the end: the export and the store together hold every commit the test recorded, each once by key, and are well formed (2.4); each thing that a broker, a unit, a count of copies, a person's word and a refusal do is in its entry as 2.2 says; each rule of 2.4 and each thing that a reader does not know (2.6) against a trace that breaks it; in process, the same steps as on the durable runtime, each entry before any effect. On the reference store and the engine (the gates `trace` and `trace-form` of `test/durable-runtime.ts`); and on a real folder, a run that is killed after any step of the file system or within a line, and a full disk (the gate `trace` of `test/store-folder.ts`) | PO4 |
| G12 | measurement: every example and conformance case run with an observer and without, the logs, commits, effects and reports byte for byte equal; an observer that throws at every call changes nothing | Lemma M |

### 7.2 The mutations

Each must fail the gate named (G6's discipline in durable-proof.md: a gate that no mutation fails proves nothing).

| Mutation | Fails |
|---|---|
| the injector spends no budget for a `lose` (one loss more than declared) | G9 (i): `viz run` refuses the schedule |
| the injector copies a copy (`dup` of a message marked as a copy) | G9 (i) |
| the injector takes out of order on a port with neither `order none` nor `reorder` | G9 (i) |
| the injector loses on a `requires` port that `loss` without `on` does not cover | G9 (i) |
| the enumerator skips `resend`, or the last unit of each budget (budgets off by one) | G9 (ii): a fault edge or a run without its schedule |
| the proxy realizes a loss by dropping the answer (an `unknown`, not a `lost`) | G9 (iii): no `lost` settlement in the log |
| the proxy copies a hand-off on a port where the runtime counts copies, in a run with a crash | G9 (iv): G1' refuses the extended run for want of budget, with no breach reported |
| the checker's closure omits `dup` (or `resend`) | G10 (i): a log of G1 with a copy delivered visibly is rejected |
| the checker's closure omits the lazy receipt (no `env_receive` before a settlement) | G10 (i): a peer's answer before the settlement has no explanation |
| the checker keeps only the first state of each `X_k` (one explanation, chosen without hindsight) | G10 (i) and (iii): the logs of CX2 of durable-l0.md 5.2 are rejected |
| the checker does not compare a variable, an event, a call, a message sent, or `after` (each by itself) | G10 (ii); and the same of `witness.ts` and `says.ts`: G10 (v) |
| the checker takes any fate for the one that an entry tells (a loss for `taken`, an `Ack` settled as lost that the broker takes after all, the take that ended the message for an `Ack` that is refused) | G10 (ii) and (iii): a trace that no run records is not rejected |
| a refused `Nack`, a message that a contract timeout discarded, or an `Ack` that changed nothing is `lost` only by a loss (3.1 (e)) | G10 (ii): a right trace is rejected |
| a trace of which an instance stopped is `accepted`, or is told before one that no run explains; such an instance, or the entry where it stopped, is counted as explained; a breach in the last entry is none | G10 (ii): a trace of several instances, by hand |
| the checker identifies configurations by a hash of 8 bits | G10 (i) and (iii): a colliding pair is one, and a right trace is rejected |
| the checker drops a condition of Lemma B (keeps the configuration that used more, or that keeps more names) | G10 (ii) and (iii): a trace that needs the other one is rejected |
| of two ways to have had room one is dropped whatever the others had, or a room is forgotten that alone tells two ways apart (Lemma O) | G10 (i) and (iii) |
| nothing of Lemma O is done, or a message that comes no more keeps its name | G10 (iv): the sets grow past their bound |
| an opening is always put off until a step of its conversation, or is not on the ports of one of the two kinds of Lemma D; the rounds of Lemma D are one, or are of the conversation of the step alone; a message behind an older one of its conversation needs one place | G10 (ii): a right trace is rejected, or what the search found is refused by `witness.ts` |
| the actions before a step are played in the order of the conversations, or an opening before the places that it needs are left | G10 (ii): `trace.replay` on a right trace |
| what a line has is read without a look at its type: each function that `form.ts` makes an entry with takes any value, or leaves in what form 1 does not have; what each form has is not asked; lists one in another have no end (29 mutations) | G10 (vi) |
| the moves back of a timeline have no limit, or have it at each reading, or count the one of each reading too | G10 (ii): traces by hand, with a limit of 4 |
| what conversations use of a budget, or of the room of a port, is not added up | G10 (iii): a trace with one copy more than there are is taken by the search |
| a unit's own message leaves its queue before the unit ends (3.1 (d)); a refused step is tried without the others that share its budget | G10 (ii) |
| the trace entry without `externals` (I2-F1 unfixed) | G10 (i): no step with a call can be replayed |
| a replay's copies with new ids (F1 unfixed, `replay-new-ids`) | G10: `rejected` at the replay; G11: W5 |
| `hprev` over the whole state record read (I2-F5 unfixed) | G10 (i): every log with two commits on an instance is `malformed` W2; G11 as well (`trace-hprev-whole`: W2 on the gate's traces), and the store's own gate `ref` (`commit-hprev-whole`) |
| the checker asks for no record of `dedup`, or takes a record with other answers, or without the later `Ack` of rule 12 | G10 (ii); and (i) for the last |
| a message is discarded as a copy that no step had, or on a port that the component provides; one is answered from a record where the port keeps none; a run is held to have a message that was only rejected before its copy was discarded (3.1 (a)) | G10 (ii) |
| the component part counts the `dedup` records the model does not keep (3.1) | G11 (vi): a settlement that drops a group by age changes the component part (`trace-dropped-records-counted`) |
| the deletion rule without D3 | G11: a record deleted before its export is missing |
| the exporter marks before `fsync`, or never | G11: an export cut before its sync, with commits since, loses a record; or the store releases nothing |
| the acknowledgement before the commit (STEP lines 7 and 10 swapped) | G11 |
| a refusal answered before its entry (Q3 (a)), or with none | G11 |
| an entry without what 2.2 names: a dead letter not `inferred` or without what it broke, what a commit takes off (`left`), a delivery answered with no step, the copies past the budget, the instant, the readings, the calls, the calls answered from what the step had read before (`memo`), the mark `short` | G11: the entries of two scripts, one by one |
| a commit that came during an export, or an instance that it may not read, and its answer says neither; such an instance left out for good | G11: what `more` and `skipped` are, after a step taken by the file itself, in a quarantine and within a step; and the entries of an instance that was skipped, each once in the files, after the next run's export and after the next call |
| an export after the stop; a file that stays open after the run, or is closed under the export that it was stopped in; a file that is closed twice, or takes lines after it, by a number that another file has | G11: the calls that a file gets, and the files that are open on a real folder |
| the option `trace` read again after the runtime was made | G11: the host's own object without it |
| an export that reads an instance again with no commit of it since the last one, forgets one that came while it ran, or leaves out an instance that this run has not read yet | G11: what an export reads, and the count of what it wrote |
| a limit that counts no entry within an instance, or no instance read; no `more` at its end; an instance that the store cannot read first at each export; a sync for each | G11: what each of several exports with a limit appends, says and syncs |
| an export from within an export; one that threw and leaves the next ones refused; a commit that an error of the engine keeps off the list | G11: a function of the host that exports as the disk is full, from each place where an export calls one; the export after one that failed; the last version in the store and in the files |
| a run with no trace lets go of what the one before it had not exported | G11: a run with none between two that have one |
| in process, an entry after the hand-offs, none for a unit, or the state after a step that is refused | G11: the steps are those of the durable runtime, each before any effect |
| in process, the line of a message that its broker ended (`expired`) after the message has gone | G11: a script whose file fails at each line in turn: the host asks again, and the trace is that of a file which never failed |
| a rule of 2.4, or a refusal of 2.6, left out, and one made too strict (63 mutations) | G11: the trace that breaks it, and no other, is then taken; or one that breaks none is refused; random messages with ids that come again, on a port of each kind, with so few ids and records kept that they are forgotten; and each field of each kind of line, damaged |
| in process, a breach that was told and whose line the file did not take is in no later line, or is after what came next, or is lost where the file fails at it again; a unit that is refused with no line of it | G11: a script whose file fails at each line in turn, and at some lines on end: the breaches in the trace are those that the host was told |
| a file of the host's own that failed takes the next lines; its `cut` is not called, or is not listened to | G11: such a file leaves half a line, or does not sync, and the entries of all the runs are each in a file |
| a line that is not synced, half a line left in the file, a file that goes on after one, a file of an earlier run used again | G11, on a real folder |
| the runtime reads the observer's return value (a measured latency sets `retryDelay`) | G12 |
| the observer's exception rethrown | G12 |

Mutations of the log, for G10 (ii), each on every log of G1 at every entry where it applies: a variable, an event, a
call's result, an outcome, a sent message, an instant (moved past a deadline plus the lag), a reading (moved back
beyond its budget) changed; an entry removed, duplicated with a new key, or two entries of an instance swapped; a
`taken` settlement turned `lost` (beyond the `loss` budget), or of a message the peer's protocol cannot take; a
delivery of a message the peer's protocol cannot send at that point; a copy counted beyond the `dup` budget. The
expected answer (rejected at entry `k`, or accepted when the mutated log happens to be recorded by another run) comes
from the bounded reference of 7.3, not from the mutation. **Built** for changes at random places of short traces
(`change` in `test/trace-programs.ts`), and by hand, with the answer written down and its reason, for one trace of
each kind of change (`byHand` in `test/trace-check.ts`).

A mutation that makes only the search take more is never an `accepted`: the gate asks that, of every trace of it that is
none of a run.

*What `accepted` rests on, by itself* (`test/trace-witness.ts`). Soundness rests on `form.ts`, `says.ts` and
`witness.ts` (3.5), and where the search makes the same mistake as they do, a test of the whole checker does not see it.
So here the run that was found for a right trace is played against the trace with one change, and no search comes
before it. The right traces are 107, of both runtimes, of the writer and by hand, with 452 entries. Each part of each
entry is changed in every way that its kind allows (another value, one that the state holds elsewhere, left out, put in,
one less, one more, another order), and entries and steps are left out, doubled, exchanged and put together. Of the
places of one kind in one trace, three are taken, the first, the last and one between (`--long`: each of them):
44,023 changed traces. Four things are asked.

1. *A change that is accepted is known.* Its kind is in the list `FREE`, each line with its reason: either the part is
   not compared (3.1), or it is compared and the changed trace has a run too. The second is not taken from the witness:
   where the reference of 7.3 can judge, it has to say so (541 of the 2,965 that are accepted). A part that nothing looks at cannot hide, as its
   change is accepted and is in no list. (A first form of this gate took the search's word for what is right, and had no list. So it did not see what neither of
   the two compared: `reason`, `replies`, the key of a message, the words of a refusal. The list is what it lacked.)
2. *Each condition is needed.* Of the 131 conditions of `says.ts` and `witness.ts` each is taken out alone. For 127 there is then a
   changed trace that is taken and that was refused before. The other 4 are in the list `HELD`, with what holds them.
3. *A fault of the search is told as one.* A run that the witness refuses gives `inconclusive` with `trace.replay`, for
   every right trace, and nothing else.
4. *The step function takes no more than `enabled` offers*, but for what the witness refuses by itself. `viz run` asks
   `enabled` for each action of a run, and does not see what a refused step was tried on, where the step function alone
   says whether an action may be made. So in each state of some runs each action that an entry or a script may have, and
   that `enabled` does not offer, is given to the step function: it throws for all but another word for an action that is
   offered, and the delivery of a message of a broker for which the port has no place, which the witness refuses (3.5).

What was changed, by the part of the entry, and what became of it (`--table` has it by kind of change):

| changed | traces | malformed | refused | past the end | accepted |
|---|---|---|---|---|---|
| whole entries and steps: left out, twice, exchanged, put together, of another kind; a message that comes again, one name for two | 4,005 | 1,724 | 1,514 | 55 | 712 |
| the act: its kind, port, key, timer, offsets | 3,248 | 1,814 | 1,405 | 26 | 3 |
| the message that it takes: name, values | 1,867 | 678 | 1,151 | 17 | 21 |
| its id and its key, and the broker's words on it | 1,497 | 122 | 798 | 30 | 547 |
| the instant and the readings | 865 | 203 | 648 | 14 | 0 |
| the outcome, the reason, `inferred`, `violated` | 1,481 | 934 | 530 | 9 | 8 |
| the events | 4,876 | 1,424 | 3,385 | 67 | 0 |
| the calls of externals | 891 | 340 | 541 | 5 | 5 |
| the messages sent, and the replies | 4,108 | 1,547 | 2,389 | 39 | 133 |
| the state after: variables, and the instance's key | 2,613 | 653 | 1,945 | 15 | 0 |
| the state after: protocol states and conversations | 3,805 | 836 | 2,920 | 40 | 9 |
| the state after: monitors and goals | 3,345 | 722 | 2,517 | 106 | 0 |
| the state after: time, timers, dates, timelines | 2,106 | 411 | 1,666 | 29 | 0 |
| the state after: records of `dedup`, and the memo | 1,751 | 559 | 1,124 | 17 | 51 |
| a refused step, and its violation | 3,437 | 1,874 | 965 | 269 | 329 |
| `settles`, `left`, `counted` | 2,367 | 2,054 | 52 | 25 | 236 |
| `answered`, `breach`, `beyond`, `first`, `notes`, `readings` | 1,761 | 247 | 313 | 290 | 911 |
| all | 44,023 | 16,142 | 23,863 | 1,053 | 2,965 |

### 7.3 The bounded checks (PO4-B built with M6c; PO3-B with M6d)

Two parts, each on a set of small programs: the conformance cases and
examples whose state graph has at most a few thousand states, and generated ones (as `generate-ints.ts` does for E4)
with `loss`, `dup`, `reorder` and `order none` on each kind of port, a keyed port, a `dedup` port, a timeline and a
timer.

- **PO4-B.** Enumerate every run of `M(P)` up to depth `D` (breadth-first over `enabled`, the small domains), and the
  log each records (its visible steps, with settlements placed at each `env_receive` and `lose`, and at every later
  point), to the set `Obs_D`. `D` is the depth of the logs checked, `d`, plus a slack that bounds the actions of `U` a
  shortest explanation needs between two entries (at most the queues' capacities times two, plus the budgets, per
  program: the finiteness argument of Lemma C, made a number). For every log of `Obs_d`, the checker must accept, and
  its witness must replay in `viz run`; for every single-field mutation of each, the checker must accept iff the
  mutated log is in `Obs_D`. This is the reference for G10 (ii). **Built** as
  `packages/vizlang/test/trace-reference.ts`, the other way round, which needs no slack `D`: for one trace, every
  state of the whole model that a run which records the first `k` entries may end in, by every action of `U` between
  two entries until no new state comes, with the values of `U`'s messages from the trace. It keeps whole states, no
  sets for each conversation and none of the Lemmas P, B and O, and shares only the step function with the checker.
  The checker must give the same answer and the same entry on traces of random runs, on those with one change, and on
  those of a component whose peers keep to no contract; a trace with too many states for it is counted and left out.
  The same is asked of each outcome of a message on each of the 104 kinds of port that a service can have (each side,
  kind of key, `request`, `dedup`, `dup`, `redeliver` and `order none`), where a step becomes one of each other outcome
  and its message comes again with each. Both take `received` and `rejected` on every port, `discarded` only on one that
  the component requires, `replayed` only on one it provides with `dedup` or `request`, and `refused` only on one it
  provides with a `key` of the contract's, and no broker (which opens no conversation past `max`), and each of these somewhere.
  PO4-B is the evidence for Lemma C, which is argued above and not mechanized.
- **PO3-B.** Compute `Runs_d(P)` and `R_d(P)` by the same enumeration, and the schedules the enumerator of the injector
  produces up to `d`, each compared as a whole run (its sequence of actions, every action with its port, key, index
  and values, the delay directives left out, up to lemma R's renaming), not by its fault projection alone: two runs may
  have the same fault actions at different places, and every run without a fault has the same empty projection, so
  equal projections would let an enumerator skip runs. On the programs enumerated exhaustively (Theorem 3 (2)), the
  set of schedules must equal `Runs_d(P)`, and the realizable ones `R_d(P)` (up to the late send of 4.5). On every
  program, for Theorem 3 (3), the set of fault edges the schedules take (each a pair of a state, by its canonical form,
  and a fault action enabled in it, reached within `d - 1` actions) must equal the set of fault edges of the state
  graph within the bound, and over HTTP the set of those a run of `R_d(P)` takes.

## 8. Milestones

| | Milestone | Needs | Size |
|---|---|---|---|
| M6a | This document reviewed; the decisions Q1 to Q15 taken (2026-12-19, section 10) | M4b-2 merged (EA6, Lemma N, G1') | — |
| M6b | The log: the trace entry of 2.2 (I2-F1), the refusal entries (Q3, I2-F2), the exporter and D3 (I2-F3), the chain link of I2-F5, W1 to W8 as a library, the export file and its header, the 0.1 runtime's log sink with its entry synced before any effect of its step (Q4); G11 and its mutations. **Built:** the entry and W1 to W8 in `packages/vizlang/src/runtime/trace.ts` (`wellFormed`; `traceFile` and `traceFiles`, exported by the runtime); the entries, the refusal entries, the exporter (`exportTrace`, the option `trace`, the points `eps1` to `eps3`) and D3 in `src/runtime/durable/` and `src/runtime/store/rule.ts` (`stateHash`, I2-F5 (a)); the option `trace` of the 0.1 runtime too; G11 as the gates `trace` and `trace-form` of `packages/vizlang/test/durable-runtime.ts` (both stores) and `trace` of `packages/vizlang/test/store-folder.ts`, and Corollary 4.1's first half as `trace-g1`, with the mutations of 7.2, each failing its gate (the deletion rule without D3, the exporter marking at its append, the acknowledgement before the commit, a refusal answered before its entry, a refusal with no entry, `hprev` over the whole record, the 0.1 entry after the hand-offs, the dropped `dedup` records counted in the component part). D3 holds when the runtime is given a `trace`; a no-step answer (a deferral, the 422 and 403 before any step, a reentrant delivery), a stale firing and a step that throws commit no entry (3.6, section 10, 2026-12-22) | M6a | about 400 lines and tests (built) |
| M6c | The trace checker: the explanation sets, Lemma B, the witness through `viz run`, the rejection report, `viz trace check` (versioned JSON); PO4-B; G10 and its mutations. **Built:** `packages/vizlang/src/trace/` (`form.ts`, `says.ts`, `sets.ts`, `check.ts`, `witness.ts`, `index.ts`, and `command.ts` for the command), with the codes `trace.*` and `limit.trace_states`; G10 in `test/trace-check.ts`, `test/trace-witness.ts`, `test/trace-damage.ts`, `test/trace-runtime.ts` and `test/trace-cli.ts`, with PO4-B in `test/trace-reference.ts`; docs/spec.md, "Checking a trace". The 0.1 runtime's traces and the durable one's are both read. Not in it: a trace that starts after the first step (`inconclusive`), and the online checker (M6f) | M6b | about 2,100 lines and tests |
| M6d | The injector: the enumerator (Q6), the in-process boundary (from `durableNet`), the HTTP proxy and its realization table, the delay directives (Q7), the breach gates, with D-FT-10's count of losses (Q12, I2-F4); PO3-B; G9 and its mutations | M6b; M6c for G9 (iv)'s logs | about 800 lines and tests |
| M6e | Measurement: the observer, the scripts, `viz-measure/1`; G12 | M6b | about 300 lines |
| M6f | The online checker (Q8 (b)) | M6c | about 250 lines |

M6c and M6d can proceed in parallel once M6b is built. The regression gate stays at 0 differences: no item of M6
changes a verdict.

## 9. Open items (to be closed)

Each is a gap between what PO3 and PO4 need and the code as it is, with the solution proposed. None is accepted as it
stands.

- **I2-F1. The trace entry cannot be replayed** (2.1). Closed by M6b. The commit record kept each delivery's outcome and events only.
  Built: the entry of 2.2, in the commit record's `trace`, written in the same transaction (M6b); its form is Q1 (a),
  the full step with `after`.
- **I2-F2. A refused step leaves no record.** Closed by M6b, where a trace is kept. A step refused for a violation or a runtime error commits nothing,
  unless a monitor recorded something (an observation commit, Q17 of durable-proof.md); its answer (an error to the
  sender) is still an effect, and a violation of a proved program, which Theorem 1 says cannot happen, leaves no trace
  for the checker. Decided: Q3 (a), a refusal entry committed before the answer (M6b).
- **I2-F3. Records are deleted before any export** (2.3). Closed by M6b: the exporter and D3, Q2 (a).
- **I2-F4. Losses are not counted against `loss`** (4.8; D-FT-10's gap). Proposed: build D-FT-10's two counts with M6d
  (Q12), so that a run beyond the `loss` budget is a breach, and the breach gate of 4.8 exists for losses.
- **I2-F5. The chain of entries cannot be verified** (2.4, W2). Closed by M6b with (a) below. `prepare` (`src/runtime/store/rule.ts`) takes a
  commit's `hstate` over the state record it writes with its own commit's `live` entry left empty (that entry holds the
  hash of the commit record, which holds `hstate`), and the next commit's `hprev` over the state record it read, with
  that entry filled. The two hashes have different inputs, so on a healthy log `hprev` of entry `k + 1` is not `hstate`
  of entry `k`, and W2 as stated would call every instance with two commits damaged; and no entry holds the state
  record, so the checker cannot recompute `hprev` from the log. Proposed: (a) `hprev` is taken over the record read
  with its own commit's `live` entry left empty, the input of that commit's `hstate`, so that `hprev` of entry `k + 1`
  is `hstate` of entry `k` on every healthy chain (one change in `prepare`; PO2 does not use `hprev`, durable-proof.md
  5.6, and the uses it keeps, the audit of the engine's log and the comparison of chains between replicas, need only a
  chain, which this still is); (b) leave the hashes as they are, and record in each entry the commit id of the state
  record its commit read, so that W2 links entries by keys (exact, with no hash), the hash chain checked only by a
  tool that holds the state records (the engine's log before compaction); (c) both. **Recommended: (a)**: W2 then
  checks the chain from the log alone, and Lemma W' (W2) is proven from `prepare` as written with the fix; M6b makes
  the change and amends the definition of `hprev` in durable-proof.md 2.1, 2.2 and 5.6 with it. A change of the record
  construction, for the owner to confirm.
- **A trace that is turned on after the first step** of an instance (2.3, 2.6). Its first entries are `short`, and the checker, which starts at `init`, cannot
  replay from the middle. Ways to close it: (a) the kind `start`, which form 1 reserves: at the first commit with a trace the instance is written whole, and the
  explanation set starts from every state of the model whose component part it is, with what it needs of the environment (a set that is finite by Lemma C's argument, and larger
  than one that starts at `init`); (b) the checker starts at the first full entry and takes its `after` as given, which says only that the rest goes on from there. Recommended: (a).
- **What a read answered** (2.2, 12), and the properties about states that start with `@`: a read changes nothing, and no entry has it. Ways to close it: an entry of its own in the file
  (never in the store, since a read must cost no commit), with its answer, that the checker compares with the state between the two entries around it.
- **The broker's side of Corollary 4.1** rests on f9-redelivery-proof.md 9.4, which is argued and tested and not proved yet: its proof closes this one.
- **The dependency on M4b-2.** EA6, Lemma N and G1' are on M4b-2's branch. Proposed: review this document against them
  once M4b-2 is merged; M6a waits for it.
- **The online checker's values** (Q8). An online checker does not know the values of later entries. Solved with M6c:
  a message that no step took yet has a number and no values in the explanation set, and the step that takes it gives
  it them (3.3), so the sets ask nothing of the trace to come. What the trace to come does choose is the order of the
  search, and when a name may be forgotten: to be written out with M6f.
- **The cost of the explanation sets** on ports with `loss` or `dup` budgets. Closed for the traces measured (section
  5): a set for each conversation (Lemma P), Lemmas B and O, and a search that first tries what the trace to come
  gives a reason for. What is open is a bound: Lemma C has one that grows with the budgets and the queues, and no
  trace is known that comes near it. A trace beyond the limit is `inconclusive`, never a wrong answer. If one is met,
  a symbolic explanation set is a research item, with no change to Theorem 4's statement.
- **An `Ack` that the runtime does not send.** A component may send an `Ack` behind the `Nack` of the same last
  delivery (a copy of it ran). If the runtime is to hold that one back, it is among the events of its step and not in
  `sent`, and (a) of 3.1 rejects the trace there (`trace.step`), as it does for a message that was forgotten. The two
  have to be told apart by what the trace says of the message that is answered: its last send, and the `Nack` of it
  before. The condition is the ledger's (f9-redelivery-proof.md 9.4), and comes into (a) when it is written and
  agreed; until then nothing of it is in the checker.
- **A trace across an upgrade.** The header has the hashes of the program as the module has it as data (2.3), and the
  checker refuses a trace of another. A version of VIZ that changes that form, and not the program, makes the traces
  written before it unreadable to it. Decided for 0.2: such a trace is refused, with the code `trace.other_program`, and
  the command of the version that wrote it reads it. To close it, in a later form: the header also has the hashes of the
  two source files, which a later version can compare (a field that binds nothing, so 2.6 lets it come under the same
  number).
- **The head of a store.** The command reads files only, so entries that are missing at the end of an instance are not
  seen (W2's head needs the store), which docs/spec.md says. To close it, in a later form: an export writes, after its
  entries, a line with the version and the hash of each instance that it read, and the checker asks for the entries up to
  there. Form 1 has no such line, and a reader of it takes one for damage (2.6), so it takes a new number of the file;
  or the command takes the store too.
- **A message that names another conversation than its instance's.** On a port whose key is the instance's (`per k: K`), the instance is the one that the host names, and neither runtime reads a key that comes with the message (shown: the instance `#1` takes a message with the key
  `#19`, with the outcome `received`, no breach, and that key in its entry). So the checker does not compare the two (3.1), and a message that the host gave to the wrong instance is seen nowhere. To close it, in the runtime: (a) it refuses such a message; or (b) it takes it and
  tells a breach. Either is a new duty of the sender, so it is for the owner to decide, after 0.2.0. Then the comparison is one line of `says.ts`, and finds in a trace each message that the host gave to an instance of another key.
- **`trace.replay`**: the code for a run that the search found and `witness.ts` refuses. It is a fault of the checker,
  and is told as one, never as `accepted` or `rejected` (part 3 of `test/trace-witness.ts` takes runs that a broken search gives). No trace is
  known that gives it, and those that did were repaired with a case for each.
- **A monitor for the copy that a lost message shows** (3.8). The runtime sees that a message settled `lost` is
  answered, and could count that copy against the `dup` of the port: then its breach comes at the entry where the
  trace is rejected, and not later. To close it: which answers show that a message was had (on a port without a broker,
  a message that the peer sends only after it), proved from the contract, and then a monitor beside that of EA6.
- **How often a broker sent a message** (`message.delivery`). The model counts the sends of a message (`nk`), and the
  broker's own number may be larger, where a send was lost on a port whose `loss` covers it, or begin again with another
  enqueue. So it is not compared. To close it: which numbers a run allows, from the sends, the losses and the enqueues that it has, and a gate against
  the brokers that the runtime has adapters for.
- **`bindTypes()` of `src/run/step.ts`** throws on a property about `p~DeadLetter` or `p~Refused` (shown: four programs of the corpus). Only tests call
  it. It goes with the next change of that file.
- **Unrealizable runs played on the durable runtime in process** (Q5). G1 counts them as not comparable today.
  Decided: Q5 (a).
- **Out-of-order departures on the durable runtime in process** (4.5, Q5 (a)). A test-only transport that hands one
  message per unit lets the harness settle each message with its own fate (a run that breaks (U2)), but not take a
  later message of a queue before an earlier one (a run that breaks (U1)): the sequential publisher (`publishSteps` in
  `src/runtime/durable/index.ts`) hands the head unit only, and the next only after the head's settlement is committed.
  Proposed: (a) a test-only publisher mode, set with the test-only transport, that hands every unsettled message of a
  queue at once, each as its own unit, and lets the harness settle them in any order; what it still tests of the
  production code is everything but the publisher's order: STEP, the settlement commits by key and `ref`, the deletion
  rule with D3, the log entries and their export, recovery after a crash, and the comparison with `viz run` at every
  action; the publisher's order itself is the production behavior, proven by Lemma U and played over HTTP; (b) no
  publisher mode: the runs that break (U1) are played only against the 0.1 runtime's entries, whose network settles
  each message on its own, and on the durable runtime G1 keeps counting them as not comparable, reported per program;
  (c) the harness settles out of order by calling the runtime's settlement directly for a message the publisher has
  not handed yet: no new mode, but a settlement no transport can produce, which the durable runtime's proofs do not
  cover. **Recommended: (a)**, with its proof obligation: Lemma I1 at the in-process boundary with the mode set (every
  action of a run of `Runs_d(P)` realizable), and a G9 case per mode showing that the mode is off outside the tests.
  Handing several units of a queue at once is outside L5 and Theorem 1' (Q5 (b)), so the mode is used only in runs
  with no crash on a port where the runtime counts its copies, and those runs are compared with `viz run` directly.
  Q5 (a) as decided names the test-only transport only; (a) adds a test-only publisher mode to it, for the owner to
  confirm.
- **Run coverage beyond the small examples** (Theorem 3 (3)). On every program but the small examples, Q6 (a)
  plays one run per fault edge, so a run of `Runs_d(P)` whose fault projection differs from the played run's at the
  same edge may be left unplayed, short of PO3's "no fewer". Proposed, without changing Q6 (a): (a) one run per pair
  of a fault edge and a fault projection that reaches it within `d` (finite: a projection is bounded by the budgets),
  so that every fault projection is played at every fault edge, though not every interleaving of the other actions;
  (b) the exhaustive enumeration of (2) on every program whose `Runs_d(P)` is within a set size, reported per program
  by G9 (ii), so that the set of programs of (2) grows with the runtime's speed; (c) both. Its proof obligation: a
  clause of Theorem 3 for (a), proven from the breadth-first search over pairs of a state and a projection, and PO3-B
  extended to compare the pairs the enumerator covers with those of `Runs_d(P)`.
- **A blocking observer** (5, Lemma M). The observer is called on the runtime's thread, so one that never returns stops
  the run unreported. Proposed: (a) the runtime posts each frozen event to the observer running in a worker thread
  (Node's built-in `worker_threads`, no dependency), through a bounded buffer whose overflow drops the event and counts
  it in the report, so the runtime never waits on the observer and Lemma M holds for every observer; (b) keep the call
  on the runtime's thread and state the observer's contract (it returns without waiting on its sink), with a G12 case
  whose observer blocks for a set time at every call; this covers a slow observer, not one that never returns.
  **Recommended: (a)**; its proof obligation: Lemma M without the condition on the calls, and G12 with an observer that
  never returns.
- **The horizons of a run that exported nothing** (2.4, W4). The header says how many ids and records a run keeps, and W4 takes the least of the files. A run that keeps few, takes steps and exports none of them has no file; if the next run keeps more and exports those steps, its header says more than the run that made them kept, and W4 may refuse an
  id that had been forgotten, which is a trace that the runtime wrote (shown: `a`, `b`, `c`, `a` on a `requires` port under `idHorizon` 1, exported by a run with 99). Ways to close it: (a) the entry of each start, or the first entry of a run, names the horizons (a field that W4 reads, so a new number of the form, or one that goes with a new kind, 2.6); (b) the run writes its header as it starts, with no entry, so that each run with a trace has a file;
  (c) the horizons go into the store's manifest, and the exporter writes a header line wherever they change. **Recommended: (b)**, which changes no form: a file may have a header and no entry already. Until then a store whose horizons are made larger is to be exported to the end before the change.
- **An id that is taken again while its record is kept** (2.4, W4). On a port with `dedup` W4 takes an id again once `records` further messages of the port have a record. The runtime may have the record for longer: it counts only those that the model does not keep and Lemma D2 of durable-l0.md does not name, and the model keeps one for as long as its message is the last of its conversation.
  A runtime that ran such a copy, which it has to answer from the record, would leave a trace that W4 takes, and in which the copy is a new message with an old id; that the runtime answers it is what G1 and G1' compare (case 5 of durable-proof.md 4.6), and not the trace. Proposed: W4 counts as the runtime does (`pruneRecords`). The component parts say which
  records the model keeps, but for a conversation that ends at a settlement, whose record leaves the part with no step (shown: a keyed port with no record kept, where the last part has the record of a message that is rightly taken again after the settlement of its answer): so the rule needs the end of a conversation as well, from the settlements and the protocol.
- **Pauses** (D-FT-8: "the gates inject crashes, not pauses"). Proposed: the `pause` directive of 4.2, with and without
  takeover, at every crash point (M6d).

## 10. Decisions for the owner

**Decided by the owner (2026-12-19), each under the condition that it obeys the principles of the design:** Q1 (a),
Q2 (a), Q3 (a), Q4 (c, changed under the owner's condition: principle 5 of the design, the closed loop: under (b) an
effect already given can lose its entry with the log's tail at a crash of the host, so a behavior of the running code
leaves the log unchecked and unreported; with (c) each step's entry is synced before any effect of the step, as Lemma W
asks, at the cost of one `fsync` per step, which may be shared by the steps whose effects wait for it), Q5 (a),
Q6 (a), Q7 (a), Q8 (b), Q9 (a), Q10 (a), Q11 yes, Q12 (a), Q13 (a), Q14 yes, Q15 yes.

**Decided by the owner (2026-12-20):** the open item "Out-of-order departures on the durable runtime in process" as
recommended, (a): a test-only publisher mode, set with the test-only transport of Q5 (a), which it extends. The reading
of Q9 is confirmed: W7's rejections for `protocol`, `late` and `window` are the rejections the gate would make.

**Decided by the owner (2026-12-20), later the same day:** I2-F5 as recommended, (a): `hprev` is taken over the
record read with its commit's own `live` entry empty, so that it equals the predecessor's `hstate`; built in M6b, with
durable-proof.md 2.1, 2.2 and 5.6 amended when it lands.

**Decided under the owner's standing approval (2026-12-22)**, for veto; each closes a gap M6b's build found:
- **Answers with no step.** A deferral of the receiver (a 503 of retention by age, the deferral of B + E, the instant
  past L0-F3's `max + 1`, C4r's receipt) and the sender's handling of a 503 or a verified 403 commit no entry. Lemma W
  and its list of effects (3.6, and the summary of section 0) gain the **no-step answer**: an answer that asserts no
  step was taken and changes no committed state; in the model a delay (the message stays in flight, and its later take
  is its first delivery). W holds: the answer tells nothing the log lacks. What W2 (the head) and W4 check of it is
  stated in 3.6; no other rule of 2.4 sees it.
- **Refusals before any step.** The 422 `runtime.unit_over_capacity` and the 403 `runtime.peer_unauthenticated` commit
  no entry at the receiver. In the model the 422 is a loss, which the sender's log explains by its settlement `lost`,
  counted against the `loss` budget by D-FT-10 (M6d); the 403 is no answer at the sender. Q3 covers the refusals made
  by a step; these are refusals before one (3.6).
- **Drops by age between entries.** The `dedup` records of the component part are those the model keeps (L0-F4); the
  runtime's others are its memory of the network-copy assumption (Q10, L9a), not the model's state, so a drop by age or
  by count changes no component part (3.1; `componentPart` in `src/runtime/trace.ts` changed with it; W7 reads `dd` only
  through the component part). G11 (vi) checks it on a settlement commit that drops a group by age, with the mutation
  `trace-dropped-records-counted`; the case, written first, failed on the code before the change (the head's component
  part lost the dropped record, the last step's `after` held it). Retention by age (M4c) is so covered (3.6).
- **Reentrant refusals** have no entry: the refusal is thrown before the instance's exclusive window is entered, which
  the running step holds; an entry would be a commit between that step's read and its commit (L7), and the refusal
  reads and changes nothing: a no-step answer (3.6). Section 3.2 no longer lists it among the host refusals.
- **Lazy receipts** are settled inside the commit of the step that found them, with no `settles`. Since 0.2's form of the entry (2.2, 7) the
  commit names them in `left`, and W6 reads it (2.4).
- **The mutation of `hprev`** over the whole record is caught by G10 (i) and by G11 (7.2).
- **Choices where the design is silent**, as built: D3 applies only when the runtime is given a trace to keep (without one
  nothing is exported, the deletion rule is item 1's, and Lemma X is claimed for runs with one; 2.3); the exporter
  reads and checks an instance inside its exclusive window and appends, syncs and marks outside it, the marks riding on the
  instance's next commit, so a step never waits on the file and a mark never precedes its `fsync` (the crash points
  `eps1` to `eps3`); the header's `service` and `component` are the SHA-256 of their canonical data, and `generated`
  the SHA-256 of the module's `init` and handlers as source text (the module's bytes are not known to the runtime); the
  0.1 runtime's log has `c` = the run's random id and a counter (`<run>.<n>`), and `g` = 0 (the 0.1 runtime has no
  generations).

**Decided under the same approval (2027-01-01)**, for veto, as the log of M6b was joined with the runtime of 0.2:
- **The names.** What a host and a user read says *trace* (1.3), since `log on p` is a word of the language.
- **With no trace, a record is `short`** (2.3): the full entry costs room and time in each commit, and a host that keeps no trace has asked for neither.
- **The form has a number** (2.6), and form 1 reserves `start` and `losses`.
- **A refusal has an entry only where a trace is kept.** Without one a refused step commits what it did before, so a request that is refused again and again writes nothing.

- **Q1. What an entry holds.** (a) The full step of 2.2, with `after`, the component part after the step: the
  checker compares the runtime's state with the model's at every step; each record grows by about the size of the
  component part (measured in M6e). (b) The same without `after`, with its SHA-256: the size grows little, but the
  comparison rests on "no SHA-256 collision", a probabilistic assumption the checker's verdict would carry (PO18's rule
  forbids it for the checker's own states). (c) The inputs only (message, answers, instant, readings), the component
  part recomputed by the checker and not compared: a divergence of the runtime's state that no event or sent message
  shows is not seen. **Recommended: (a)**: exact, and the size is an engineering cost that a binary body (0.4) reduces.
- **Q2. How the log is kept.** (a) The commit records, exported by an exporter before D3 lets the deletion rule release
  them (2.3); the same on PostgreSQL. (b) The engine's compaction keeps commit frames in archive segments: no
  exporter, but it is specific to VIZ's engine and PostgreSQL needs another way. (c) A separate log sink written before
  each commit: two writes that are not atomic with each other, so a log entry without its commit (or the reverse) needs
  its own reconciliation and proof. **Recommended: (a)**: one mechanism for every store, and D3 only withholds
  releases, so item 1's proofs hold unchanged.
- **Q3. Refused steps.** (a) A refused step (a violation, a runtime error, a unit refused whole) commits a refusal entry
  (an observation commit with the refusal) before its answer: one more commit per refused step, as a committed
  rejection already costs. (b) The refusal entry is written to the export file and synced before the answer, not to the
  store: no commit, but a second durable write path. (c) Refusals are not logged; they reach the host through
  `onViolation` only, and PO4's write-ahead clause is stated for the effects of committed steps. **Recommended:
  (a)**: a violation of a proved program is the strongest evidence the loop can produce, and it must be in the log.
- **Q4. The log of the 0.1 runtime.** (a) PO4 for the durable runtime only. (b) The 0.1 runtime also writes the entry
  of 2.2 to a sink before any effect of the step (Lemma W holds by the same order), with no `fsync` by default (a crash
  of the 0.1 runtime loses its state and the log's tail together), labelled in the header. (c) As (b) with an `fsync`
  per step. **Recommended: (b)**: the same checker serves both, at little cost.
- **Q5. Unrealizable runs on the durable runtime.** (a) PO3 as Theorem 3 states it: the HTTP injector plays the
  realizable runs, Lemma U shows they are all the system can do, and the in-process injector plays the others against
  the runtime's entries with a network that settles each message on its own (for the durable runtime, through a
  test-only transport that hands one message per unit). (b) Let the publisher hand several units of a queue at once on
  ports with a `reorder` budget, so that HTTP realizes more: it breaks L5 and Theorem 1' (OP-1 of durable-proof.md
  returns). (c) Restrict the model so that a peer takes the component's messages in unit order (changes the semantics:
  a regression update under O5, and a proof that no verdict changes). **Recommended: (a).**
- **Q6. "Every schedule up to the budgets".** (a) Every run up to a depth `d` on the small examples (exhaustive, PO3-B),
  and every fault edge of the state graph (each pair of a state and a fault action enabled in it, with the shortest run
  to it) on every example and conformance case. (b) Fault edges only. (c) Runs up to `d` only. **Recommended: (a)**,
  with `d` per program as large as runs in a set time on CI (reported by the gate).
- **Q7. The delay directives.** (a) All four (crash, dropped answer, held request, pause with and without takeover),
  crossed with each schedule: every single point reached, every pair up to a bound, as G1. (b) Crashes only, as G1.
  **Recommended: (a)**: they are exactly the behaviors Theorem 1 calls delays, and D-FT-8 asks for pauses.
- **Q8. When the checker runs.** (a) Offline: `viz trace check` on an exported log. (b) Also online, opt-in: a separate
  process reads the export as it grows and reports a rejection as a breach (through its own hook, never the runtime's);
  a rejected prefix is final (Theorem 4 (3)), so an online rejection is never withdrawn. **Recommended: (b)**, as M6f
  after (a): it makes "the run is a run of the model", the conclusion of Theorem 1, a monitored statement of the
  running system.
- **Q9. Invisible steps.** (a) Check them by W7 (no event, the component part unchanged but for the instant, a
  rejection that the gate would make) as part of well-formedness. (b) Ignore them, as the observation does.
  **Recommended: (a)**: they are cheap to check and catch a runtime that rejects or discards what the model takes.
- **Q10. After the first breach.** (a) The checker stops on that instance and reports the prefix checked and how many
  entries follow. (b) It goes on, and reports later rejections as outside the proof. **Recommended: (a)**: Theorem 1
  says nothing after a breach, and a rejection there would only repeat the breach. (Built: the answer is then `inconclusive`, with the exit code 3, 3.5.)
- **Q11. The formats.** The export as canonical JSON lines with the header of 2.3 (`"viz-trace": 1`), one file per store and
  exporter run; the checker's answer as `viz-trace-check/1` with the witness in the trace format; the command `viz trace
  check <service> <component> <trace...>`; the schedule as `{"schedule": 1}` in the trace format (4.2). **Recommended:
  yes.**
- **Q12. The loss budget at runtime** (D-FT-10, I2-F4). (a) Build its two counts (`L` known losses, `U` unknown
  outcomes given up on) with M6d, the breach when `L` exceeds `loss`, the budget reported unconfirmed when `L + U`
  does. (b) Leave it to its roadmap row, and play no breach gate for losses in M6. **Recommended: (a)**: without it, a
  run beyond the `loss` budget is outside the verdict and unreported.
- **Q13. The measurement interface.** (a) The observer of section 5 (write-only, its errors caught), with scripts that
  print `viz-measure/1`, off by default. (b) Scripts only, measuring from outside the process. **Recommended: (a)**:
  per-step numbers need the runtime's events, and Lemma M makes the observer harmless.
- **Q14. PostgreSQL.** When the PostgreSQL store lands, G10 and G11 run on it, and D3 is part of its obligations.
  **Recommended: yes.**
- **Q15. The checker's exactness.** States compared by their canonical forms only, and Lemma B's pruning by budgets
  the only reduction of an explanation set. **Recommended: yes**: any other reduction (a cap on the set, a hash) can
  reject a log a run records, which Theorem 4 (2) forbids. (Built with two more, each of which 3.2 shows to leave out
  no run: Lemma O, and the names and records that come no more. Without them a trace of a busy port with a broker
  reaches the limit.)

## 11. For the reviewer

1. Check Lemma C's finiteness against every action of `U` in `enabled` (step.ts), in particular the values of a
   message sent and never delivered, and the date units between two entries.
2. Check Lemma E against `commitSteps` and its callers in `src/runtime/durable/index.ts` once M6b extends the trace
   entry: every value the step function reads is recorded from the attempt that committed.
3. Check that D3 only withholds releases, against the deletion rule of durable-proof.md 3.4 and durable-p5.md's D1.
4. Check Lemma U's (U1) and (U2) against case 7 of durable-proof.md 4.6 and the lazy receipts of its 4.4, and against
   lemma F of durable-l0.md.
5. Check the realization table of 4.4 against the durable mode's rules in `http.ts`, row by row, in particular that no
   realization of a loss can leave a try answered `unknown`.
6. Check section 3.8 against M4b-2's text of durable-proof.md 4.7 (EA6, Lemma N, the counting) once it is merged.
7. Check W2 and I2-F5 against `prepare` in `src/runtime/store/rule.ts`: `hprev` of a commit equal to `hstate` of the
   commit before it once the fix is in, on a chain with any number of records kept in `live`.
