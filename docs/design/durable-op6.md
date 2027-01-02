# Item 1, OP-6: fencing by generation

Open problem OP-6 of docs/design/durable-proof.md (section 10.1; P4 in section 5.5): a breach must name every effect
sent since the last check that passed, also when two executors act on one record at once. durable-p5.md narrowed it
(lemma P4': a breach can miss an effect only when a pass of another executor sees its record released between the
effect's check and the effect) and left its closure to "a lock that can prove death", which does not exist: a process
paused for any length of time, or running in another pid namespace, looks exactly like a dead one. The owner decided
(docs/design/roadmap-1.0.md on branch `docs/1.0-scope`, decision Q2, finding F2, obligations D-FEN-1 and D-FEN-2;
2026-12-16) to close OP-6 by **fencing**: the generation `g` of the lock in every frame and every effect, the store and
recovery refusing a lower generation, the receivers VIZ controls refusing a stale generation, no release of an unfenced
run's records, and P4 stated with the window of an HTTP response to a client outside VIZ, which cannot be fenced.
The owner then asked (2026-12-17) to close that window too, with no assumption on timing: section 6 closes it, and the
window of a peer outside VIZ that does not honor the generation, by **tombstones** (rule R6), which the owner
adopted (decision O5, 2026-12-17).

This document gives the mechanism exactly (section 2), what the store interface must offer and the assumptions it
adds (section 3), how VIZ's engine realizes it on one node (section 4), the proofs (section 5), the windows W-ext and
W-peer and their closure by tombstones (section 6), the costs (section 7), and the bounded check
`packages/vizlang/test/durable-op6.ts` (`npm run test:durable-op6 --workspace vizlang`, not part of `npm test`; section
8). Section and lemma numbers without a document name are durable-proof.md's; P5, P4', F1 to F3, FM1 to FM4, RD1 and
RD2 are durable-p5.md's. **Status: accepted by the owner as reviewed (2026-12-17, durable-proof.md milestone M1). It
implements the owner's decision Q2 of roadmap-1.0.md; four points of detail that the decision does not settle (O1 to
O4) were decided by the owner, and the owner adopted the closure of W-ext and W-peer by R6, added after M1 (decision
O5, 2026-12-17; section 10). Section 11 (2026-12-21, the owner's decision on OI-13 (a) of item9-proof.md) takes the
fencing headers only from authenticated VIZ peers; it is built with durable-proof.md's M4c.**

**Result.**
- **The mechanism has six rules** (section 2). R1: a commit applies only if both its version and its generation are
  the store's, in one atomic step, and a restart fences the store with its generation (`fence(h)`). R2: every check
  reads the store's generation and is **fenced** when it is above the executor's (K6); a fenced executor stops, as if
  it had crashed, and reports no breach. R3: the receivers VIZ controls keep, per sending store, the highest
  generation they have taken, and refuse a lower one; a VIZ sender echoes the generation it holds in its requests.
  R4: the first commit of a run **holds** every record a run of a lower generation may still act on, and a held
  record is not released until its receiver has shown that it refuses the lower generations. R5: a run fences before
  it reads. R6 (section 6, decision O5): the same first commit leaves a **tombstone** in the manifest for
  every record a lower run may still act on and whose receiver cannot be fenced (an input of a client outside VIZ, the
  head unit of a queue to a peer outside VIZ); the record is released as before, the tombstone stays, a breach names
  it, and it is lifted only by the **stop record** of every run that may still act on it, which a run writes after it
  has stopped, or by an operator's logged assertion.
- **R4 is the exact form of "no release of an unfenced run's records".** Fencing the store alone does not close OP-6:
  a paused run can still send an effect on a record it read before the fence, and a receiver's "highest generation
  seen" refuses it only once that receiver has seen the higher one. A record must therefore stay unreleased until its
  own receiver is fenced, not until the store is (section 2.5; the bounded check finds the miss without R4).
- **The store interface** keeps its four assumptions, extended: SA2 compares the generation with the version (its
  generation part, **SA2g**, is the one P4 now needs and PO2 does not monitor in every case: section 3.3), SA3 covers
  the fence like any accepted write, SA4 makes the store's generation part of a read's snapshot. No new letter. VIZ's
  engine realizes them by one writer per log segment, a fence that is the exclusive creation of the next segment, and
  a seal: the length of the previous segment that the fencing run read (section 4). The per-commit `stat` of
  `LOCK-(g+1)` is no longer load-bearing and is dropped; the check that replaces it follows the append it validates,
  so it is not check-then-act (section 4.3).
- **P4 holds for any number of executors, pauses and crashes, and any number of faulty commits that respect SA2g**
  (Theorem P4F, section 5.4). With R1 to R5 alone it has two named windows: **W-ext**, an HTTP response that a run
  gives to a client outside VIZ after its last check read the store's generation and after a higher generation fenced
  the store, and **W-peer**, the same for a hand-off to a peer outside VIZ that does not honor the generation (EF,
  named). With R6 it has none (Lemma T, section 6.3), with no bound on time or pauses; what R6 rests on is that a run
  writes its stop record only after its last effect, which the runtime enforces, and, for a lift by the operator, the
  operator's assertion OL (section 6.4). OP-6 is closed in these terms (section 5.6).
- **A pause is a delay** (Lemma D, section 5.5): on an honest store, with fencing, no check reports a breach whatever
  the executors, their pauses and their takeovers. Before fencing, a second executor was a breach (K0).
- **P5, D1, Theorems 1, 1' and 2** keep their statements; Theorem 1' gains the case of several executors, and
  Theorem 2 treats a fenced check as a crash (section 5.7).
- **The bounded check** confirms it (section 8): with the five rules, no miss, no rollback, no orphan and no breach
  without a fault, with two executors at once and any pause between any two actions; every rule removed brings back a
  failure (R3, R4: a miss of OP-6; R1: a miss and breaches; R2, R5: breaches on an honest store); without R6, a client
  outside VIZ gives misses inside W-ext only, and a peer outside VIZ without EF misses inside W-peer only; with R6,
  neither gives a miss, also with a retry; a tombstone lifted by a later commit of the old run, by time, or by stop
  records read after the check gives a miss; and a faulty store that applies a commit of a fenced generation (SA2g
  broken) gives a miss.

## 0. Notation

As durable-p5.md section 0. In addition:
- A **run** is one start of the runtime on a store, from its restart to its crash or stop. Each run has a
  **generation** `g(E)`, the number of its lock file `LOCK-g` (section 2.1); one run is one executor (its steps, its
  publishers and its retries share one memory and one expectation for K0 per instance).
- The store holds a **fence** `F`, a generation. `fence(h)` raises it to `h` (section 3).
- Every commit `c` carries the generation `g(c)` of the run that computed it.
- An effect is **taken** when its receiver acts on it: a VIZ receiver commits the step that takes the message (or
  discards or replays it as a copy); a VIZ sender commits the settlement that takes the answer; for a receiver outside
  VIZ, when it acts on it. An effect that a receiver refuses is not an effect: nothing reaches the world.
- A receiver is **fenced** for a store `S` at generation `h` when it refuses every effect of `S` of a generation below
  `h` from then on.
- A run's **stop record** `STOP-g` says that run `g` has stopped and will send nothing more (R6, section 6.2); a
  **tombstone** is a mark of a key in the manifest that outlives the key's record (R6).

## 1. What OP-6 is

A miss the bounded check finds when the holds of R4 are removed (14 actions, section 8; durable-p5.md section 7 gives
the same run without generations):

| # | Actor | Action |
|---|---|---|
| 1, 2 | E1 | starts (generation 1); its check passes on the empty store |
| 3 to 5 | E1 | commits an input step, commit 1 (`C1` pending); its check passes |
| 6, 7 | E2 | starts (generation 2) while E1 is paused; its check passes on register 1 |
| 8 to 10 | E2 | commits a timer step, commit 2: as the first commit of its run, it marks `C1` acknowledged (3.4) |
| 11 | E2 | reads register 2, its check passes; computes commit 3, which deletes `C1` (acknowledged, out of the response index) |
| 12 | E1 | resumes and **acknowledges the input of commit 1**: the client takes it |
| 13 | E2 | commits commit 3: `C1` is deleted |
| 14 | E1 | checks after the effect: the check fails, and nothing names the acknowledgement |

The restart's mark (3.4: "the first commit on `x` after a restart marks `acknowledged` the `pending` commit records of
earlier runs") assumes the earlier run has stopped. A lock can make that true only if it can tell a paused process
from a dead one, which no lock can. The other cases of OP-6 have the same shape: two publishers hand one unit and one
settles it while the other's hand-off is still to come; one executor answers a retry while the other deletes its
record. In each, a later run releases a record on which an earlier run, still alive, has an effect to come.

Fencing does not try to prove the earlier run dead. It makes its late effects harmless: either a receiver refuses
them, or the record they act on is kept until every receiver that could take them refuses them, or, for a receiver
that cannot refuse, a tombstone of the record is kept, and named by every breach, until the earlier run has written
that it stopped (R6, section 6).

## 2. The mechanism

### 2.1 Generations

A run takes its generation by creating `LOCK-g` with an exclusive link and listing the directory again (section 7 of
durable-proof.md, unchanged). What fencing needs of the lock is **uniqueness**: no two runs hold one generation.

**Lemma G0 (unique generations).** A generation is confirmed (created and then found to be the highest at the second
listing) by at most one run. Proof: `LOCK-g` is created by exactly one starter while it exists (`EEXIST`). If it is
deleted, an owner of a higher generation deleted it, and the highest lock file is never deleted, so a later creator of
`LOCK-g` finds a higher one at its second listing and refuses. ∎

The lock's judgment that the owner of `LOCK-g` is dead (section 7, `process.kill(pid, 0)`) no longer bears on safety:
a wrong judgment takes over a live run, which fencing makes a delay (Lemma D). It remains as a courtesy: a start that
finds a live owner refuses, so that two processes do not fence each other in turn.

### 2.2 Where the generation is written

- **The log** (VIZ's engine, section 4): every segment begins with a `SEG` frame carrying its writer's generation (a
  run's first segment's `SEG` is its `OPEN`); every `COMMIT` frame carries its writer's generation; a `SEAL` frame
  carries the length of a segment that a fencing run read.
- **The commit record** `C(x, v, c)`: `gen`, the generation of the run that computed it; for an input, `from`, the
  sending store's id when the request carried one (`Viz-Store`, below), and `content`, an optional hash for each id, given by an adapter that
  tells an id used again (item9-proof.md 3.11, 8).
- **The manifest** (2.2 of durable-proof.md): a key of `live` may carry a **hold** `held: h`, the generation of the
  run that holds it. Like `acknowledged`, it is a field of the manifest, not of the record: setting or lifting it
  changes no record and no hash. With R6, the manifest also has a list of **tombstones** (section 6.2): a key, its
  input's id or its queue, its record's hash, and the generations that may still act on it. A tombstone is not a key
  of `live`: K2 and K3 do not read it, and it stays after its record is deleted.
- **The stop records** (R6): `STOP-g`, one per run that stopped, outside the log and outside every instance (section
  4.1): the generation, the run's nonce, and its notice (R2).
- **The payload** (3.2): `fence`, a map from a store's id to the highest generation of that store that this instance
  has taken, as a receiver of its messages or as a sender taking its answers. It is committed with the step or the
  settlement that takes the message or the answer.
- **The wire** (the HTTP adapter): every hand-off and every answer carries `Viz-Store` (the sending store's id) and
  `Viz-Generation` (the generation of the run that hands or answers, not of the run that committed: an outbox entry
  is handed with the handing run's generation; with `peerAuth` keys, M4c, the answers sent before the body is read
  whole carry neither, 11.2); every request from a VIZ sender also carries `Viz-Fence`, the
  generation of the receiving store that the sending instance holds in `fence` (its **echo**). (Built with M4b-1,
  with one choice where this text is silent: the echo travels with `Viz-Fence-Store`, the id of the store it is of,
  and a receiver uses an echo only when that id is its own, so an echo of an earlier peer of the port lifts no hold;
  approved by the owner.)
  The store id is drawn
  once, 128 random bits, when the store is created, and written in its first `SEG` frame (the store identity that
  roadmap-1.0 D-STO-10 asks for serves, when it lands).

The receivers key the fence by the sending **store**, not the sending instance: every instance of a store has the
store's generation, so the guarantee is the same or stronger (a higher generation taken from one instance refuses a
stale effect of every instance of that store), and the map stays as small as the number of peer stores. D-FEN-2 says
"per sending instance"; the owner should confirm the per-store key (section 10, decision O1).

### 2.3 The rules

**R1 (fenced commit, D-FEN-1).** The store has a generation `F` and an operation `fence(h)`: if `h > F`, `F` becomes
`h`; otherwise the result is `fenced`. A commit carries its generation: `commit(x, expect, g, T)` applies `T` only if
the version of `x` is `expect` **and** `g = F`, at once; it answers `ok`, `conflict` (the version differs) or `fenced`
(the generation is below `F` by the time of the answer). `fenced` says that the run is fenced, not that the commit
changed nothing: the commit applied if and only if it came before the fence (3.1), and the executor, which cannot tell,
stops as at a crash at the commit. Recovery takes no frame of a generation below the fence that precedes it in the log
(section 4).

**R2 (K6, the check reads the fence).** `read(x)` returns `F` in the same snapshot as the records. The check gains:

```
  K6  the store's generation F is the executor's generation g(E)
```

A check that fails K6 is **fenced**: the executor stops at once on every instance, takes no further action, and
reports, as a notice and not as a breach, the effects it sent since its last passing check on each instance (from its
memory; lost if it crashes first). With R6 the notice is written in the run's stop record, after the stop. A fenced
check is not a store breach: it quarantines nothing. In every proof below,
a fenced check is a crash of its executor at that point. A check that finds `F` below `g(E)` reports a breach (the
store lost the fence: SA3).

**R3 (receivers, D-FEN-2).** A VIZ instance that receives a message of store `S` at generation `g` refuses it if `g`
is below `fence[S]` (it answers with a refusal, takes no step and changes nothing); otherwise the commit that answers it
sets `fence[S]` to `g`, atomically with the step: one that takes it, or discards or replays it as a copy, and one that
rejects it too, since its sender settles the unit by that answer (200, whatever became of each message: L0-F16 and
L0-F22 of durable-l0.md). So does a retry answered from the response index, or from the list of the messages turned away
once their commit has left it (L0-F22), by an observation commit before its answer when `g` is above the fence. Only
what is not answered so (a deferral, a violation, a throw: the unit is not settled as taken) commits no step, and raises
none. No message is lost by the fence of a rejection: `S`'s run `g` fenced its own store before it handed anything (R5),
so every lower run of `S` is over, and what it left unsettled is in `S`'s outbox, for run `g` or a later one to hand. A
VIZ sender that receives an answer of store `S` at generation `g` treats it as no answer if `g` is below `fence[S]` (it
keeps waiting or retries); otherwise the settlement commit that takes the answer sets `fence[S]`. A VIZ sender's
requests carry `Viz-Fence` (2.2). Since `fence[S]` only grows and is in the receiver's store, a receiver once fenced for
`S` at `h` stays fenced (P5 for the receiver's own instance).

**R4 (holds).** Let `d` be a commit of run `h` computed from a state record of a lower generation (the run's first
commit on `x`, and every one before its first commit that passes its check). `d` holds, at generation `h`, every key
of the live set it read that a lower run may still act on and whose receiver can be fenced:
- every outbox entry marked `unsettled` (its receiver: the peer of its queue, a VIZ instance, or a peer outside VIZ
  under EF, section 2.6);
- every commit record with an input that is not released (`pending`, or `acknowledged` within the response index)
  and whose input came from a VIZ sender (`from` is set).

A held key is not released (a third clause of the deletion rule, beside D1; called **D2** below). A hold is lifted
only by:
- for an outbox entry: the settlement commit of a hand-off of it by a run of generation at least the hold's, which
  its receiver answered 200: each message taken, a copy, or turned away (that answer is the receiver's commit with
  `fence` at least that generation, R3);
- for a commit record: a step that takes a request (one that it rejects lifts nothing) from its sender's store whose
  echo `Viz-Fence` is at least the hold's generation (the sender has taken an answer of that generation, so it refuses
  lower ones);
- for either (O2 (b), section 10): a commit whose read found, before its check, the stop record of every generation
  from the record's up to below the hold's that fenced the store (R6): no run that the hold waits for acts any more.
  This lift needs no answer of the receiver, and says nothing of what those runs did before they stopped.

A held unit is never settled `lost`: when the transport gives up on it, the publisher keeps handing it (a delay in
the model) until its receiver answers. Nor is a unit whose hold the stop records lifted, when an earlier run may have
handed it: that run may have been answered nothing by a receiver that took it (Lemma U, durable-proof.md 3.5). The
restart's marks of 3.4 (`pending` to `acknowledged`) are kept as they are; a hold only delays the release they lead to.

**R5 (fence first).** RESTART becomes:

```
RESTART (fenced)
  1  take a generation h: LOCK-h, exclusive link, second listing (section 7; Lemma G0)
  2  fence(h); if the result is fenced, stop          R5: before any read
  3  open the engine (recovery, section 4.4: up to the seals)
  4  X := list(); for each x in X: CHECK(x, read(x)), K6 included (K0 is skipped); a breach quarantines x
  5  for each healthy x: as before (3.6); the first commit on x holds (R4), leaves its tombstones (R6) and marks (3.4)
  6  accept inputs
```

**R6 (tombstones and stop records; decision O5).** Section 6.2 states it with its reasons; in short:
- **Stop.** A run that stops (a fenced check, a commit answered `fenced`, or a clean stop) first sets its stop flag,
  then writes its stop record `STOP-g` (its generation, nonce and notice). Every effect of a run is handed to the
  network only if the flag is unset, tested in the same synchronous turn as the hand-off; and so is every commit, in the
  same synchronous turn as the store's operation. So every effect and every commit of run `g` precedes `STOP-g`.
- **Mark.** A commit `d` of run `h` computed from a state record of a lower generation (as in R4) leaves a tombstone
  for every key of the live set it read that a lower run may still act on and whose receiver cannot be fenced: every
  commit record with an input from a client outside VIZ (`from` unset) that is `pending`, or `acknowledged` within the
  response index; and the unsettled entries of the head unit of each queue to a peer outside VIZ. The tombstone
  carries the generations that may still act on the key: those from the record's generation up to `h − 1` that fenced
  the store and whose stop record was not found.
- **Keep.** A tombstone keeps no record: the record is released and deleted as before (D1, D2). The tombstone is
  copied into every later manifest of the chain, and a breach names it (5.5 of durable-proof.md).
- **Lift.** A generation leaves a tombstone only at a commit whose read found that generation's stop record before
  its check; a tombstone with no generation left is dropped. A stop record is written by the run itself, or by the
  operator for a run whose process has ended (OL, section 6.4), logged and counted. Nothing else lifts a tombstone: no
  time, no count of commits, no commit of the older run.

### 2.4 The algorithm, changed

- **STEP** (3.3): lines 2, 8 and 11 check K6 as well; line 6 adds the holds of R4 to `live(S')` on a commit computed
  from a lower generation's state record, and lifts the holds that the step's input lifts (its sender's echo) and
  those the stop records found before the read lift; line 7 is `commit(x, v, g(E), T)`, and a result `fenced` stops
  the executor as a crash at χ2 (the commit may have applied, 3.1): line 8's check, if run, is fenced too (K6), and
  nothing of the step is sent; line 10's answer carries `Viz-Store` and `Viz-Generation`.
- **PUBLISH** (3.5): line 4 carries `Viz-Store` and `Viz-Generation`; line 6: a held unit is never settled `lost`,
  and an answer that refuses the generation stops the executor (the receiver holds a higher one of this store, so
  this run is fenced); line 7's settlement commit lifts the unit's hold.
- **The retry** (3.7): its check includes K6; its answer carries the two headers.
- **Receiving** (every step that takes a message, every settlement that takes an answer): R3.
- **With R6:** STEP line 1 and PUBLISH lines 1 and 7 list the stop records before the read, always before the run's
  first read of the instance (so that a run that stopped cleanly leaves no tombstone), and later whenever a tombstone
  of the instance waits on a generation whose stop record the run has not yet found; line 6 adds the tombstones of R6 on a
  commit computed from a lower generation's state record, and drops from every tombstone the generations whose stop
  record that listing found. Every hand-off and every answer (STEP line 10, PUBLISH line 4, the retry's answer) tests
  the run's stop flag in the same synchronous turn as it hands the bytes to the network, and is not sent if it is set.
  A run that stops writes its stop record after setting the flag. CHECK's breach names the tombstones (5.5 of
  durable-proof.md).

### 2.5 Why R4, and not only R1 to R3

R1 stops a fenced run's commits from applying after the fence, and R2 its checks from passing. Neither stops an effect
that a run decided before the fence: a run passes its check, is paused for any length of time, and sends. R3 refuses
that effect only at a receiver that has already taken a higher generation of the store. A receiver that has not yet
heard from the new run takes it. So the new run must not release a record while a receiver that could still take a late
effect on it has not been fenced: it holds the record until the receiver shows it is fenced, which is what R4's two
first two lifts observe; or until the runs that could send one have stopped, the third. For a hand-off this costs
nothing in the usual case: the new run hands the unit again anyway (a head unit "may have been handed", 3.6), and the
receiver's answer both fences it and settles the unit. For an input, it costs one round trip of the sender: its next
request, carrying its echo.

The bounded check finds the miss of section 1 without R4, and a miss without R3 (the new run hands a unit, settles and
deletes it, and the paused run's hand-off of the same unit is then taken).

### 2.6 What VIZ does not control

- **A client outside VIZ** (an HTTP client that sends no `Viz-Fence`): it takes every answer. Its records are not held
  (a hold could be lifted only by its echo, which never comes), so the restart releases them as before (3.4). A late
  answer to it is the window **W-ext** of R1 to R5; R6 closes it by a tombstone in place of a hold (section 6).
- **A peer outside VIZ** that receives hand-offs: VIZ cannot make it refuse a stale generation. **EF (named, like EA4
  and EA5):** a peer outside VIZ keeps the highest `Viz-Generation` it has taken per `Viz-Store` and refuses a lower
  one, and its answer to a hand-off means it has recorded it. A peer that honors EF is a fenced receiver; for one that
  does not, a late hand-off is the window **W-peer** of R1 to R5, which R6 closes for P4 (section 6.5). EF is still
  what Theorem 1' needs of such a peer with several executors (5.7). The roadmap's D-FEN-2 names this assumption.
- **Other transports** (the binary transport and the services of 0.4) carry the same two fields; R3 is stated for
  them there (D-FEN-2, target 0.4).

## 3. The store interface

### 3.1 The operations

| Operation | Semantics |
|---|---|
| `fence(h)` | at once: if `h > F`, `F := h` and the result is `ok`; otherwise `fenced` |
| `read(x)` | as 2.3, and `F`, in one snapshot |
| `commit(x, expect, g, T)` | at once, at one instant (its linearization point): if `g < F`, change nothing and answer `fenced`; if the version of `x` is `expect` and `g = F`, apply `T` as 2.3 and answer `ok`, or `fenced` if a fence was linearized between that instant and the answer; otherwise change nothing and answer `conflict` |
| `list()`, `outbox(x)`, `due(x)` | unchanged |
| `stop(g, notice)` (R6) | writes the stop record of generation `g`, once; no fence and no version: it changes no instance |
| `stops()` (R6) | the generations whose stop record is written, and the generations that fenced the store |

**The answer `fenced`.** It says that the run is fenced, and leaves the commit's outcome unknown to it: the commit
applied if and only if it was linearized before the fence (then it applied with `g = F`), and it never applies after.
The executor treats `fenced` as a crash at χ2 (durable-proof.md 3.8): it stops (a check would be fenced too, K6) and
sends no effect of the step. By SA1 the store holds the step whole (χ3) or not at all (χ1); the run that fenced reads it
either way, since its read follows its fence (R5), and takes the step's commit as any committed step or does the step
again. No proof below assumes more of `fenced` than this: the run stops, and no commit of its generation applies after
the fence (SA2g).

The generation is compared inside the existing atomic commit, with the version: no second operation and no second
round trip. `F` is store-wide, not per instance: a run's generation is the store's, and one `fence` fences every
instance at once.

### 3.2 The assumptions, extended

- **SA1, atomic commit:** unchanged.
- **SA2, the version and the generation are compared at once.** A commit is `ok` only if the version was `expect` and
  its generation was `F` at the moment it applied; a commit answered `fenced` applied, if it did, under the same two
  conditions. Two parts: the version part (as before, monitored by PO2) and the **generation part, SA2g**: no operation
  of a commit of generation `g` is applied while `F > g`.
- **SA3, the store returns what it accepted:** it includes the fence: once `fence(h)` answered `ok`, every later read
  returns `F ≥ h`, also after a crash.
- **SA4, a read is a snapshot:** it includes `F`.
- **The stop records (R6)** need only FM3 read for them: the store invents no stop record, so `stops()` returns `g`
  only after `stop(g, …)` was called. They need no durability for soundness: a lost stop record only keeps tombstones
  longer. `stops()` need not be in the snapshot of `read(x)`: R6 asks only that it be called before that read.

No new letter is needed. For VIZ's engine, SA1, SA2 and SA4 hold by construction across processes (section 4), given
two named properties of the local file system, FS1 and FS2, and SA3's fence part given a third, FS3, the one SA3
already rests on for commits (section 4.6).

### 3.3 What is monitored

- **SA2's version part** is monitored by PO2, as before (a commit applied against its version is a faulty commit of
  FM2, which P2 and P5 cover).
- **SA2g** is monitored where it can be: a commit of a fenced generation that lands before the fencing run's first
  commit makes that run's next check fail on K0. It is not monitored when a further run fences the store before the
  fencing run checks again: the stale commit then looks like any commit of the old chain. P5 and Theorem 2 (a), (b)
  do not need SA2g (they hold for any faulty commits). **P4 does** (P4F, section 5.4), and so Theorem 2 (c) under
  fencing, which is P4F (section 5.7): the bounded check finds a miss when a faulty store applies a stale commit
  after the fence (section 8). In VIZ's engine SA2g holds by construction: a frame of a fenced run beyond the seal
  is void (section 4). It is a row of the ledger (section 9).
- **The fence's persistence and its place in the snapshot** (SA3, SA4) are assumed, as SA3 and SA4 are; VIZ's engine
  makes the fence durable before it answers `ok` (4.2, FS3).

## 4. VIZ's engine

The engine of section 6 of durable-proof.md has one writer per process and no arbiter between processes but the file
(section 7). Fencing gives it one: the order of the log, decided by exclusive creations.

### 4.1 Files

- **One writer per segment.** A segment `log-n` is created by exactly one run, with an exclusive link of a whole file
  holding its `SEG` frame (generation, the run's nonce, the store id, and, for a segment a run rolls to, the length of
  the previous one; and the program of the run, when its host names one: durable-folder.md, section 3); only that run appends to it. No run ever appends to, truncates or renames a segment it did not
  create. (One exception, for a store with logs on a full disk: a run may cut off what lies behind the seal of a segment, which nobody reads; log-store.md, section 6, says when and why.)
- **Base pointers by exclusive link.** `CURRENT`, which a rename replaces, becomes `BASE-M`, created by an exclusive
  link and never renamed; recovery starts from the snapshot of the highest `M` for which `BASE-M` exists. A late
  `BASE-M` of a paused run, lower than one already there, is ignored.
- **Lock files** as in section 7 (generation allocation only).
- **Stop records** (R6): `STOP-g`, a whole file created by an exclusive link by run `g` (or by the operator's command,
  marked so), never changed and never deleted in 0.2 (one small file per run that stopped). That of a run that was not
  fenced says where its log ended (`end`: the segment, its size up to the last commit answered, a hash), which recovery
  holds against the segment, once, when it has no seal yet: one that ends before was cut (damage). A whole last frame that fails its hash counts as
  there (its instance is quarantined, Q12). A run whose fence was refused writes none for a generation that the last segment gives to another nonce. The generations that
  fenced the store are those of the `SEG` frames (4.2); compaction (4.5) keeps, in the snapshot it writes, the
  generations of the segments it deletes, and the program of the last commit.

### 4.2 The fence, and the seal

`fence(h)`, in RESTART step 2: list the segments; let `n` be the highest; read the generation of `SEG(n)`; if it is
not below `h`, stop (`fenced`); create `log-(n+1)` with its `SEG` (generation `h`) by an exclusive link; on `EEXIST`,
start again from the listing. Then read `log-n` to its current end, `fdatasync` it, and append to `log-(n+1)` a `SEAL`
frame with the length `L` of the part of `log-n` it read whole (up to the last complete frame; a torn tail beyond it
is classified as in 6.5, OP-7, and is not truncated). If `log-n` itself has no seal yet within the valid part of a
later segment (its creator's own fence was cut short), the run seals the segments before it the same way. Only then,
before `fence(h)` answers `ok`, the run `fsync`s `log-(n+1)` (its `SEG` and every `SEAL` it appended) and then the
directory, so that the new segment's content and its directory entry are durable (FS3, section 4.6): that is what SA3
asks of the fence, every read after the `ok` returning `F ≥ h`, also after a crash. A crash before the `ok` may lose
`log-(n+1)` or its seal; that fence did not happen (the run read nothing under it, R5), and a later fence seals again.

**The valid part** of a segment is its bytes up to the first `SEAL` that names it in the valid part of a later
segment; the last segment is valid to its end, up to a torn tail. Every frame beyond a seal is **void**: recovery
skips it and reports it as a fenced frame (a notice, not a breach).

**Lemma E1 (the fence is a compare-and-set).** Generations of `SEG` frames increase along segment numbers (a roll
keeps the same). Proof: a run creates `log-(n+1)` only after reading `SEG(n)` below its generation, and the creation
is exclusive; if another segment `n+1` appeared between the read and the creation, the creation fails and the run
reads again. ∎ So `F`, the generation of the last segment, only grows, and `fence(h)` either makes it `h` or answers
`fenced`.

### 4.3 The writer's checks

A run writing `log-n` validates each append and each check by two calls, in this order: `stat` of the name `log-(n+1)`
(it must not exist), then `fstat` of its open `log-n` (its link count must not be 0, and its size must be what this run
wrote). The commit path (6.4) does them after `fdatasync` (step 5, in place of the `stat` of `LOCK-(g+1)`), and answers
`fenced` if either fails, whether or not the frame is then in the valid part (E2 (b)); CHECK does them as K6.

**Lemma E2 (no check-then-act).** (a) If a run's append to `log-n` is followed by the two calls finding no successor and
a link count above 0, then the appended frame lies within the valid part of `log-n`. (b) Otherwise the frame lies within
the valid part of `log-n` if and only if the fencing run's read of `log-n` (4.2) returned it: it does if the append
returned before that read began (FS1), it does not if the append began after the read ended, and a frame torn at the
read's end is beyond the seal. Proof. (a) By FS1, the `stat` found no `log-(n+1)` at an instant `t` after the append
returned. Either `log-(n+1)` did not exist before `t`, so it is created after `t`, and the fencing run's read of
`log-n`, which follows that creation, returns the frame (FS1), so the seal includes it; or it was created and deleted
before `t`, which only compaction or recovery's clean-up does, after deleting `log-n` first (both delete in increasing
order, 4.5), so
`log-n` had no name at the `fstat` after `t` and its link count was 0 (FS2): a contradiction. (b) The valid part is the
part the seal names, which is what the read returned whole (4.2); if `log-n` was deleted, a later run's compaction
deleted it after its snapshot of the valid log (4.5), which holds the frame in the first case only. ∎

This is the difference from the per-commit `stat` of `LOCK-(g+1)` in section 7, which "narrows the window but cannot
close it". That check guarded nothing that a later run reads: a commit appended after it was still taken by recovery,
and an effect sent after it was not guarded at all. Here the check follows the act it validates, and the fence is
created before the read that fixes the seal, so the two orders cannot both miss each other (a writer that appends
then checks, a fencer that creates then reads). The check gates only what follows it: the answer `ok` of the commit,
and the effects after a passing check. An effect sent after a passing check and a pause is the case R3 and R4 cover,
and, for receivers that cannot be fenced (W-ext and W-peer), R6.

**Lemma E3 (the engine realizes 3.1).** Linearize `fence(h)` at the fencing run's read of `log-n` (the read that fixes
the seal), a commit at its append, and a check at its `stat`. (When that read finds in `log-n` no seal of the segment below it, the run of
`log-n` had not finished its fence, and the segment of the higher run is there already. So each commit and each check of it
finds that segment (4.3) and answers `fenced`, and its frames are void: it is as if its fence had not been. The read that counts is
then the one of the segment below, by the same rule.) Then: a commit is applied (its frame lies in a valid part)
if and only if it is appended before the fence of every higher generation, so SA2g holds; a commit that answers `fenced`
is one of the two cases of 3.1, by E2 (b): appended before the fence, it applied with `g = F` and its answer follows the
fence, or appended after it, it is void; a check that passes saw `F = g(E)` (by E2's argument, no fence was linearized
before its `stat`), and the records it read are the store's, since no other run appends to the segments before a fence
and the run's index is the valid log (SA4); a commit that answers `ok` lies in a valid part (E2); and a fence that
answers `ok` survives a crash (SA3): its `log-(n+1)`, with the `SEG` and the `SEAL`, and the directory entry were
`fsync`ed before the answer (4.2, FS3). ∎ The bounded check (section 8) takes the fence as one atomic step that a crash
cannot cut, and keeps `F` across a crash, also one between a run's fence and its first commit: that is SA3 for the
fence, which the engine meets by those `fsync`s.

### 4.4 Recovery

Steps 1 to 3 of 6.5 read from the highest `BASE-M`: the snapshot, then the segments above `M` in order, each up to
its valid part. The files of the segments are read from the last one down. A run below this one that is alive may still
append to its segment, and a run between the two may seal what came. Read from the first one up, the segment would be
shorter than its seal says, and a good log would be called damaged. Read from the last one down, a segment is read after
each seal of it that this recovery knows, and that seal names only what was there before it was written. In addition: a `COMMIT` frame must carry its segment's `SEG` generation (otherwise: damage, stop and
report); the version check of every `COMMIT` stays; "a `COMMIT` with the nonce of a run older than the last `OPEN` is a
second writer" is replaced by the seal (such a frame is beyond a seal, hence void). Recovery truncates nothing (but what is behind a seal, for a store with logs on a full disk: log-store.md, section 6): the
torn tail of the last segment is classified as in 6.5 (the side file, the quarantine of a whole frame that fails, the
rules of OP-7), and the fencing run's `SEAL` puts it outside the valid part. Step 4 of 6.5 (the `OPEN` frame) is the
fence of 4.2. Before recovery deletes anything it asks whether a later segment is there, by the two calls of 4.3. If so the
fence is answered `fenced`, as one that a higher run had overtaken before (log-store.md, section 4: needed for a store
with logs, and harmless for one without).

### 4.5 Compaction

The writer of `log-n` compacts, in one synchronous call, by: writing the snapshot of the store as of the end of `log-n`
under a name of its own; rolling (creating `log-(n+1)` with its own generation and the length of `log-n`, exclusively: if
`log-(n+1)` exists, the run is fenced and stops, and its snapshot, which has no other name, is nothing); creating `BASE-n` by an exclusive link; then deleting the segments up to `n`,
in increasing order. (The snapshot comes first, so that a compaction that finds no room for its two files has changed
nothing: it deletes them and is made later. No commit is between the snapshot and the roll, which are in one call, so the
snapshot is the same as one made after the roll.) A deletion that another program holds up (Windows) ends the deletions of
that compaction, in their order, and is tried again by the next one. A paused compaction can do no harm: its snapshot holds only frames of valid parts (everything up
to `n` was sealed by its own roll, before any later fence), a late `BASE-n` below an existing one is ignored, and
deleting segments that the highest base covers removes nothing a later run needs (a recovery reading them at that
moment fails and starts again: a delay).

### 4.6 What the engine assumes

- **FS1.** On one node's local file system, `link`, `readdir`, `stat`, `fstat`, an append and a read each take
  effect at one instant between call and return, and a read returns every byte of every write that returned before it
  began. Named, as section 6.8 names the platform facts; network file systems stay unsupported.
- **FS2.** `fstat` of an open file reports a link count of 0 once its last name is removed. True on POSIX file
  systems; on Windows, libuv reports `NumberOfLinks`, and a file deleted while open reads 0 there (observed in M5,
  durable-proof.md 6.7: its name stays listed until it is closed, and the engine takes such a name as existing).
- **FS3.** `fsync` of a file makes its content durable, and `fsync` of its directory makes its directory entry
  durable, against a crash of the process or of the system and a power loss. The assumption SA3 already rests on for
  commits (durable-proof.md 6.4, the ledger's SA3 row); here it makes the fence durable (4.2). On Windows a directory
  cannot be `fsync`ed from Node.js (observed in M5), so the new segment's entry rests there on the assumption of
  6.8.

The rules of 4.1 to 4.5 are part of EO (6.7): argued here, gated in 0.2 by G4 and G8 extended with a paused writer at
every file operation (section 9), and proved in 0.4 with N4.

### 4.7 A look before the fence

A start that is to be refused must not end the run that serves (docs/design/item9-proof.md, 3.13), and the engine reads
its log at its fence. `look()` answers the store without one: it fences a **copy** of the directory, with the highest
generation there can be, and gives the index of that recovery. The copy reads a file of the directory when recovery asks
for it, and keeps in memory what recovery creates, links and appends to (its segment, the seals, a side file); it
makes nothing durable, and deletes nothing. A snapshot of a look has the store's generation, the highest in the log that it read, and not the copy's. So the format of 4.1 does not change, nor the fence, whose code it runs. It
costs one more recovery's read, and the memory of one more index until the start goes on.

**Lemma E4 (a look).** (a) A look changes no file and no name of the directory, so no commit, check, fence, compaction or
recovery of any run answers otherwise for it. (b) If it answers, it answers the store after a prefix of the commits
appended, in their order, which contains each that was acknowledged before the look began; after them there may be frames that a
fence made void since, or is about to, whose run was never told `ok`. Otherwise it throws. (c) It calls the log damaged only where
a recovery would at one instant of that look. Proof. (a) Its operations on the directory are
listings, reads and `stat`s. A run's checks (4.3) ask for the next segment, and for the links and the size of its own, and a
look makes none. (b) The copy's segment `log-(n+1)` is made after a listing in which `n` was the highest, and recovery reads
the log after it (R5), from the last segment down (4.4). An acknowledged commit lies in a valid part (E2), in a segment up to `n` or in the base
that covers it, so it is read, unless the log lost a file meanwhile, and then recovery lists again. What other runs create above
`n` is not read, under the copy's own name: the answer stops there. A segment below `n` with a seal is
read up to it, and what the seal names is there, since the segment is read after it. One with no seal is the last that had a commit when
the segments above it were read, since a run seals what is below its segment before its first commit: it is
read up to its last whole frame, and frames that the fence of the next segment does not cover are the void ones above. If a base came to cover `n+1`, or a segment stands above it, the fence of the copy answers
`fenced`, and the look throws. (c) The files are read one after the other, so those of a good log may not fit together. A run that serves writes bodies
again and deletes the file that they were in (log-store.md, section 5), and the look misses it. Or that run commits and stops, and its stop
record names more than the look has read of the segment. So before a look says damage it lists the files again: the segments, the snapshots, the files
of bodies, the stop records and the side files. If the names are others than at its first listing, it says that the log
changed. If they are the same, none was made and none went (one that was made and went since has left a later one
behind). Then only the open segment has grown, and maybe one behind its seal, by a run that is fenced. So what was read is the log as it was when the open segment was read. ∎

*After a look that throws* the start looks again, three times in all (item9-proof.md 3.13, 2). If the log changed under all
three, `serveDurable` goes on to its fence, as after any three looks that throw. It has the lock by then, so it is the run
that is to go on, and one that still writes is fenced. `serveFolder` is refused (`runtime.store_in_use`): another
run writes there, of which no lock tells. It has changed nothing but the lock, and the next start looks anew. A log that is damaged is refused by both before the fence, as long as no
other run writes there. What a look finds decides nothing that a run does but to stop: whoever goes on fences, and
looks again at what the fence lets it read. Gate `look` of `test/durable-engine.ts`: at rest a look answers what a recovery
answers, with a writer and with a new run paused at each file operation, and on crash images; and with the writer going on
between any two operations of the look, a prefix that (b) allows, or an error where the log changed so, and the writer's own answers; the same with a
new run that fences, commits and compacts there, also with a commit of the writer that comes between two segments that the look reads, and that the new run seals; the
generation of each snapshot; and a store with a log whose run writes bodies again, or stops, between any two operations of the look, and one that is damaged, at rest and beside a
file that is not of the log.

## 5. The proofs

### 5.1 The model of the proof

FM1 to FM4 and NU of durable-p5.md, with the operations of 3.1; the faulty store of FM2 respects SA2g (no operation of
a commit of generation `g` applies while `F > g`), and the fence is honest (SA3, SA4). The runtime is honest in the
sense of RD1 and RD2, with R1 to R5, and R6 where a statement says so. Executors act at once in any number, each may
pause for any time between any two of its actions, and crash anywhere. Receivers of hand-offs and answers are VIZ
instances (R3), peers under EF, or receivers that cannot be fenced: clients outside VIZ, and peers outside VIZ without
EF (section 6).

### 5.2 Facts

**G1 (passes are ordered by generation).** Every pass of a run of generation `g` reads `F = g` (K6). Since `F` only
grows (R1, SA3), every pass of generation `g` precedes every pass of generation `g' > g`, and follows `fence(g)`. ∎

**G2 (generations along a chain).** For commits `a ⪯ b`, `g(a) ≤ g(b)`. Proof: `c` is computed from a pass that read
`p(c)`, so `p(c)` was applied before that pass; `p(c)` was computed from an earlier pass of generation `g(p(c))`; by G1,
`g(p(c)) ≤ g(c)`. Induction along the chain. ∎

**G2' (after a fence, only higher generations).** Let `π` be a pass that follows `fence(g)`, and `r(π) = a0 ≺ a1 ≺
... ≺ an` a chain to the register of a later pass `ρ`. Then `g(ai) ≥ g` for `i ≥ 1`. Proof: no register write of a
commit of generation below `g` is applied after `fence(g)` (R1 for an honest commit, SA2g for a faulty one), so a pass
after `fence(g)` reads either the register's value at `fence(g)`, call it `R`, or a commit of generation `≥ g` (A).
Suppose `g(ai) < g` for some `i ≥ 1`; by G2, `g(a0) < g` too. Let `aj` (`j ≥ i`) be the last element of generation
below `g`. It is read by a pass after `fence(g)`: `ρ` if `j = n`, otherwise the pass that computed `a(j+1)`, of
generation `≥ g` (G1). By (A), `aj = R`; and `π` reads `a0`, so `a0 = R` as well: `a0 = aj` with `j ≥ 1`, impossible on
a chain. ∎

**G3 (what a run may still act on).** An effect `ε` of run `g` on record `k` follows a pass `π_ε` of `g` in which `k` is
present and not released (RD2). By G1, `π_ε` follows `fence(g)` and precedes every fence above `g`.

**G4 (holds).** Let `h > g`, and let `d` be the first commit of generation `h` on a chain through `r(π_ε)` (so
`g(p(d)) < h`, G2). If `k` is present and not released in `live(p(d))` and its receiver can be fenced (a VIZ receiver,
or a peer under EF), then `k` is held at a generation `≥ h` in `live(d)` (R4), and stays held, on that chain, until a
lift of R4 or its deletion. Holds are set only on unreleased keys and lifted only towards release, so F3 (release is
monotone along a chain) still holds with D2.

**G5 (a lift comes after the lower runs' effects).** If a hold of `k` at generation `h` is lifted by a commit `ℓ`, then
every effect on `k` of a run of generation `g < h` that `k`'s receiver takes precedes `ℓ`'s computation. Proof: by R4,
`ℓ` is one of three.
(a) A settlement whose hand-off the receiver answered after its commit set `fence ≥ h` (R3, or EF; whatever became of
the messages, since the answer to a rejected one raises the fence too), or (b) a step that took a request whose echo is
`≥ h`, which the sender sent after its settlement commit set `fence ≥ h` (R3). In both, the receiver's own store holds
`fence ≥ h` from then on (P5 for the receiver's instance: no rollback), before `ℓ` was computed, and it takes no effect
of generation `g < h` after.
(c) A commit whose read, before its check, found `STOP-g'` for every `g'` from `g(k)`, the generation of the commit
that wrote `k`, up to `h - 1` that fenced the store (O2 (b)). A run of generation `g` that has
an effect on `k` read `k` at a pass, so `g ≥ g(k)` (G1, G2), and it fenced the store (R5); so `STOP-g` was found, and by
Fact S (6.2; OL, 6.4, when the operator wrote it) every effect of `g` was sent before that listing, hence before `ℓ` was
computed (the instant of an effect is its sending, as in P4F; its receiver may take it later). ∎

(Before O2 (b) the fact was "a lift fences the receiver", and only (a) and (b) existed. With (c) that is false: the lift
needs no answer, and the receiver may hold any fence.)

**G6 (one run's own commits).** Every commit of run `g` computed before `π_ε` is `⪯ r(π_ε)`, and none computed between
`π_ε` and `ε` releases `k`. Proof: after a commit answered `ok`, the run's expectation (K0) is that commit, so its later
passes read it or a descendant; after `conflict` the run reports a breach and stops acting on `x` (STEP line 9); after
`fenced` it stops (3.1) and has no later pass; so a commit computed before `π_ε` is `r(π_ε)` or an ancestor. Between
`π_ε` and `ε`, durable-p5.md's one-executor argument (its section 5.4) applies: the ack's mark comes from `acked(x)`,
after the ack; a unit is settled only by the settlement of this hand-off, after it; the response index moves only with
an input step, and none runs between a retry's check and its answer. ∎

### 5.3 (H) holds for effects taken by fenced receivers

Recall (H) of P4': no pass of `x` from `π_ε` up to `ε` sees `k` released.

**Lemma H.** Let `ε` be an effect of run `g` on record `k`, taken by a receiver that can be fenced. Then (H) holds.

Proof. Suppose a pass `ρ` with `π_ε < ρ < ε` sees `k` released by `live(r(ρ))`. By P5 (b), `r(π_ε) ⪯ r(ρ)`. Along the
chain from `r(π_ε)` to `r(ρ)`, let `c` be the first commit in whose live set `k` is released or absent (`k` is present
and unreleased in `live(r(π_ε))`, RD2, and a key leaves a live set only after a live set released it). By G2' (`π_ε`
follows `fence(g)`), `g(c) ≥ g`.
- **`g(c) = g`.** Then `c` is a commit of the run of `ε` (G0). By G6 it was computed after `ε`, and `ρ`, which reads
  `c` or a descendant, follows `ε`. Contradiction.
- **`g(c) = h > g`.** Let `d` be the first commit of generation `h` on the chain; `d ⪯ c`, and no commit before `c`
  on the chain releases `k`, so `k` is present and unreleased in `live(p(d))`. By G4, `k` is held at `≥ h` in
  `live(d)`; since `live(c)` releases it, a commit `ℓ` with `d ⪯ ℓ ⪯ c` lifted the hold. By G5, `ε`, of generation
  `g < h` and taken by its receiver, precedes the computation of `ℓ` (the receiver was fenced at `≥ h` before it, or
  `STOP-g` was found before it), hence `ρ`, which reads `c` or a descendant. Contradiction.

So no such `ρ` exists. ∎

### 5.4 Theorem P4F

**Theorem P4F (P4 with fencing).** Under the model of 5.1 (FM1 to FM4 with SA2g, NU, SA3 and SA4 extended, D1, D2,
R1 to R5 and R6), for any number of executors, pauses, crashes and faulty commits: let a check `κ` of `x` fail as a
breach, let `π` be the last pass of `x` before it, and let `ε` be an effect on `x` sent after `π` and taken by its
receiver. Then the breach names `ε`: by its record, present at `κ`, or by its key in the live set or a tombstone of
it in the manifest that `κ` read. If an operator lifted a tombstone, this holds given OL (section 6.4).

Without R6 the same holds unless `ε` is in W-ext or W-peer (section 6.1).

Proof. If `ε`'s receiver can be fenced, Lemma H gives (H), and P4' gives the record present at `κ`. Otherwise `ε` is an
answer to a client outside VIZ or a hand-off to a peer outside VIZ without EF, and R6 marks its record: Lemma T
(section 6.3) gives the naming. Without R6: if no fence above `ε`'s generation precedes `ε`, then in Lemma H's proof
`c` cannot have a higher generation (it would be computed by a pass after such a fence, G1, and before `ρ`), so
`g(c) = g` (G2'), and G6 gives (H) as in Lemma H's first case; if a fence above its generation precedes `ε`, while
`π_ε` preceded it (G3), `ε` is in the window. ∎

The theorem speaks of breaches: a fenced check is a crash of its executor and names nothing. The bounded check asks
more (section 8): at a fenced check too, on the store's records, live set and tombstones, every effect since the last
pass is named. Lemma T's proof covers that case as well (it does not use what `κ` found).

### 5.5 A pause is a delay

**Lemma D (no breach on an honest store).** On a store that satisfies SA1 to SA4 (as extended) with no faulty commit,
with R1, R2 and R5, no check fails other than as fenced, for any executors, pauses, crashes and takeovers.

Proof. Let a check of run `g` not be fenced: it reads `F = g`. K1 to K5 hold by P1 (durable-proof.md 5.2): every commit
applied is correct (SA1, SA2), from a read that passed at its version. K0: the executor's expectation is the register of
its last pass or its last `ok` commit; any commit applied since was applied with generation `F` (R1); `F` was `g` at
that pass or commit and is `g` now, and only grows, so it was `g` throughout; so every commit applied since is of
generation `g`, the executor's own (G0), and its own commits move its expectation: each one answered `ok`, since an
executor whose commit answers `fenced` stops (3.1) and checks no more. A restart's check has no expectation, and its
read follows its fence (R5), so no commit of a lower generation applies after it, also one answered `fenced` later
(SA2g); one that applied before it is in the read. ∎

Without R1, a paused run's commit lands after the new run's read and the new run's next check fails on K0; without R2,
a paused run's check passes or fails as a breach where it should be fenced; without R5, a restart reads, a commit of the
old run lands, and the restart's first commit conflicts. The bounded check finds each as a breach on an honest store
(section 8).

So the durable runtime with fencing turns roadmap-1.0's D-FT-8 ("a pause of any length at any point is, given fencing,
equivalent to a delay") into a lemma at the interface: the paused run's computation is lost like a crash at χ1, its
commits after the fence never apply, a commit of it answered `fenced` is a crash at χ2 (applied if it came before the
fence, and then read by the new run like any committed step), its late hand-offs are refused or are copies, and its
late answers are outside the model (with R6, a breach still names them: section 6).

### 5.6 OP-6 closes

The four cases of OP-6 (10.1 of durable-proof.md) and what closes each:
- **two publishers hand one unit**: a unit an older run may hand is held by the newer run's first commit; the newer
  run settles it only after its own hand-off was answered, which fences the receiver (R3, R4); the older run's
  hand-off is taken before that (a copy, or the first arrival) or refused after;
- **two executors answer one input**: its commit record is held until the sender's echo shows it refuses the older
  generation; an older answer is taken before that or refused after;
- **one answers a retry while the other deletes the record**: the record is held, so not deleted, until the same echo;
- **a restart marks the records of a run that is still running**: the marks stay (they record that an ack may have
  been given), but the release they lead to waits for the hold's lift.

With a receiver outside VIZ, R1 to R5 leave the second and third cases inside W-ext, and the first inside W-peer for a
peer without EF; R6 closes both (section 6): the record may go, but a tombstone of it stays until every run that may
still act on it has written its stop record. P4F is what the design's PO2 asks ("names every effect sent since the
last check that passed"), with no condition on the number of executors and, with R6, no window. Without R6 the two
windows remain, as the owner's decision Q2 accepted for W-ext and D-FEN-2 names for peers outside VIZ.

### 5.7 Interaction with P5, D1 and Theorems 1, 1' and 2

- **P5** holds unchanged: its proof (durable-p5.md section 5) uses RD1, RD2, F1 to F3, K2 and K4, and no bound on
  executors or faults. R1 to R5 only remove passes (K6) and commits linearized after a fence (`fenced`), and stop an
  executor whose commit answers `fenced`, which is a crash at χ2; D2 keeps F3 (G4). It does not need SA2g.
- **D1** is still needed, and holds and D1 do not replace each other: D1 keeps the head of the chain against faulty
  commits that cancel each other's witnesses (durable-p5.md section 3); holds keep the records of effects against
  releases by later runs. The bounded check runs with D1.
- **Theorem 2.** (a) and (b) hold with "check" read as "check that is not fenced": a fenced check is a crash of its
  executor (R2), and P2's closing remark already covers an executor that stops before its next check (no effect of its
  faulty commit was sent); neither needs SA2g. (c) is P4F, so under fencing it needs SA2g.
- **Theorem 1.** The paragraph "Concurrent executors" of 4.6 holds with fencing and more: the older run's commits
  linearized after the fence are refused (`fenced`), a case 1, and one answered `fenced` is a crash at χ2, a case 2
  (applied, if it was linearized before the fence, as a case 4 followed by a crash at χ3); its hand-offs after the fence
  are refused by VIZ receivers that took a higher generation, or are taken before, as the unit's first arrival or as a
  copy of it (case 6, invisible under EA4); its answers are outside the model. With Lemma D, no breach ends the prefix
  because of a second executor.
- **Theorem 1'.** L5 needed one publisher per queue. With fencing, a unit two runs hand reaches a receiver that can be
  fenced in place: the newer run hands it again before any later unit of its queue (3.5), and the older run's hand-off
  is taken before the newer one's (then the newer one is a copy right after it, the place `dup` gives it) or refused
  after it. So Theorem 1' holds with several executors, for receivers that can be fenced and satisfy EA5.
- **R6** changes none of the above. A tombstone, like a hold or a status, is a field of the manifest: it is not a key
  of `live`, so K2 and K3 do not read it, no record is kept or deleted because of it, and RD1, F1 to F3, D1 and P5
  are untouched; it adds no clause to the deletion rule (a tombstone keeps no record, unlike D2). It changes no state
  of the model of section 4 (it is outside `α`, like the statuses), so Theorems 1 and 1' are unchanged, and it never
  fails a check, so Lemma D and Theorem 2 (a), (b) are unchanged; Theorem 2 (c) is P4F, which with R6 has no window.
  R4 and R6 are set by the same commit and are independent: a key may be both held and tombstoned (a unit to a peer
  outside VIZ), the hold lifted by the receiver's answer and the tombstone by the stop records.

## 6. The windows W-ext and W-peer, closed by tombstones

### 6.1 The windows of R1 to R5

**W-ext (an HTTP response to a client outside VIZ).** An answer (the acknowledgement of STEP line 10, or the answer to
a retry, 3.7) sent by a run of generation `g` to a client that carries no `Viz-Fence`, such that the check before it
read `F = g` (K6) and a fence above `g` happened before the answer left. Its length is the time from the `stat` of that
check (STEP line 8, or the retry's check) to the last byte of the response: no store operation lies between them, only
the computation of the response and its write. With unbounded pauses it is unbounded in time, but it needs a pause
exactly there. For the answer to be missed by a breach, a later run must also, inside the window: fence, restart, take
`R` inputs on the port (the record leaves the response index), commit the deletion of the record, and then a breach must
occur whose last passing check precedes the answer.

**W-peer (a hand-off to a peer outside VIZ without EF).** The same, for a hand-off, including each retry of the
transport: from the `stat` of the check before it (PUBLISH line 1, or, recommended, a K6 re-read before each retry of
the transport) to the request leaving. A miss further needs a later run to hand the unit, have it answered, settle and
delete it, and a breach whose last pass precedes the late hand-off. Under EF it is closed by R3 and R4.

**What a late answer breaks.** Not the answer's truth: the commit it acknowledges applied and is on the chain (P5 (c));
the client is told what happened. What fails is the naming of P4 and PO2: the later run releases and deletes the
record, so a breach whose last passing check precedes the answer finds neither the record nor its key, and does not
name the answer. Nothing in VIZ can stop the answer (the client takes it on its own connection, and only the client
could refuse it), and a hold cannot help (it is lifted by the client's echo, which never comes). But naming does not
need the record: it needs a mark that outlives the record until no run can still send on it. That is R6.

### 6.2 The mechanism (R6)

R6 is stated in 2.3. Its parts, with their reasons:
- **The stop record** is how a run that may still be paused says that it is done. A run stops at a fenced check, at a
  commit answered `fenced`, or at a clean stop; it sets its stop flag, and only then writes `STOP-g` with its notice
  (R2). Every hand-off and every answer tests the flag in the same synchronous turn as it hands its bytes to the
  network; the runtime is one process with one thread of JavaScript, so the test and the hand-off are not separated
  by any other action of the run. A step's commit tests it too, right before the store's operation, once no callback of
  the host is called any more (the clock, a counter, an external, `new`, `instanceKey`, `outside`, a notice): any of them
  may stop the run after the entry began. The entry then ends with `RunStopped` and commits nothing more: what
  it had committed before the stop stays (its input, its acknowledgement and hand-offs still to come; or a finding of an
  earlier member of its unit), as at a crash right after that commit, and with none the store has nothing of it, as at a
  crash before χ2. Hence **every effect and every commit of run `g` precedes `STOP-g`** (S, below). `STOP-g` is not a
  commit: it is outside the log and changes no instance, so R1 does not refuse it, and a fenced run can write it.
  This is the "notice after the answer point" of the fenced check, made durable and readable by the next run.
- **The mark** is set where R4 sets its holds: by a commit computed from a lower generation's state record. It covers
  what a lower run may still act on and R4 cannot hold: a commit record with an input from a client outside VIZ that
  is `pending` (a first acknowledgement or a retry may come) or `acknowledged` within the response index (a retry may
  come); and the head unit of each queue to a peer outside VIZ. Only the head: a lower run hands a unit only after a
  passing check read it as the head (PUBLISH lines 1 and 2), and hands the next only after its settlement is
  committed, which a fenced run cannot do; a unit ahead of it was settled at that check and stays settled (F3), so the
  unit it may still hand is still the head when the newer run first commits (Lemma T, (iii)).
- **The generations** of a tombstone are those that may still act on its key: every generation from the record's own
  `g(c)` up to `h − 1` that fenced the store (a run that never fenced never read it, and a generation below `g(c)`
  read no state with the record, G1), less those whose stop record the read found. The set is final at `h`'s fence:
  no generation below `h` fences after it (E1). A later takeover adds its own range to a tombstone already there.
- **The lift** removes a generation only on its stop record, listed **before** the read whose check the lifting
  commit is computed from. Listed after that check, a stop record can be written after the effect while the check
  came before it, and a commit computed from a check before the effect would lift the tombstone that names it (the
  bounded check finds that miss, section 8).
- **The breach** (5.5 of durable-proof.md) names every tombstone of the manifest it read, with the input's id (or the
  queue), the record's hash and the generations: "may have been answered (or handed) by fenced generation `g`". As the
  rest of the list, it is a superset: most tombstones name answers that never came.

After a clean stop the next run finds the stop record before its first commit, and marks nothing. Tombstones arise
only from a takeover of a run that did not stop cleanly: a crash, or a pause.

### 6.3 The proof

**Fact S (stop records).** No effect and no commit of run `g` follows `STOP-g`: every effect of `g` is sent, and every
commit of `g` is linearized, before `STOP-g` is written. And a commit whose read was preceded by a listing that found
`STOP-g` is computed after every effect and every commit of `g`. Proof: the flag is set before the stop record is
written, in one synchronous turn, and never unset. The flag's test and the hand-off are one synchronous turn of the
run's one thread, with nothing of the host between them; so are the flag's test and the store's `commit`, which is one
synchronous operation of the store and calls nothing of the run or of the host. So an effect or a commit whose test
found the flag unset is over before the flag is set, and one whose test comes later is not made. A listing finds the
record only after it is written (FM3). With an operator's stop record, this is OL (6.4): the process it names has ended. ∎

The part on commits is not used by the lemmas below: a commit of `g` after `STOP-g` would still be one of a run not
fenced, on the version its check read (SA2, SA2g), so no record would be lost and no verdict changed by it. It is what
lets a host, and a later run, read the record as it says: the run is done. A run that stopped itself has sent and
committed all it ever will, so the state found with `STOP-g` holds everything that run did, the count of a copy
included: without the test at the commit, a stop from a callback of the count left a copy counted and never handed, and
the next run's own copy went beyond the budget, a finding of nothing.

**Lemma T (a tombstone names a late effect).** Under the model of 5.1 with R6, let `ε` be an effect of run `g` on the
record `k`, sent after its pass `π_ε` (RD2), where `k` is of a kind R6 marks (the commit record of an input of a
client outside VIZ, or an entry of a unit for a peer outside VIZ). Let a check `κ` of `x` fail (a breach, or fenced),
let `π` be the last pass before `κ`, and let `ε` come after `π` and before `κ`. Then `κ` names `ε`: `k`'s record is in `κ`'s read, or `k` is a key of
`live(r(κ))`, or the manifest of `r(κ)` has a tombstone of `k` whose generations include `g`.

Say that `k` is **open** in `live(y)` when it is a commit record `pending`, or `acknowledged` within the response
index, or an unsettled entry of the head unit of its queue; and **covered** in `y` when it is open in `live(y)` or
the manifest of `y` has a tombstone of `k` whose generations include `g`.

*Claim C.* Let `ρ` be a pass with `π_ε ≤ ρ < ε`. Every commit `a` with `r(π_ε) ⪯ a ⪯ r(ρ)`, and every commit
computed from `ρ`, covers `k`.

Proof. `r(π_ε) ⪯ r(ρ)` (P5 (b)). Every commit `a` after `r(π_ε)` on that chain, and every commit computed from `ρ`,
has `g(a) ≥ g` (G2', and G1 for `ρ`) and was computed from a pass before `ε` (it was applied before `ρ`, or computed
from `ρ`). It is enough to show that each such `a` covers `k` when `p(a)` does, by induction along the chain from
`r(π_ε)`, which covers `k` (RD2: the record is `pending` in `live(c)` with `r(π_ε) = c` for a first acknowledgement,
in the response index for a retry, the head unit for a hand-off, PUBLISH line 2). No stop record of `g` is found
before a pass that precedes `ε` (S), so no such `a` drops `g` from a tombstone, and a tombstone of `p(a)` is in `a`'s
manifest. If `p(a)` covers `k` by a tombstone, so does `a`. Otherwise `k` is open in `live(p(a))`:
- (i) `g(a) = g`. `a` is a commit of run `g` (G0) after `r(π_ε)`, so computed after `π_ε` (G6). By G6, no commit of
  run `g` computed between `π_ε` and `ε` releases `k`, and the same argument keeps it open: a `pending` record is
  marked only by `acked(x)`, after the acknowledgement, or by the run's first commit, which does not fall between
  `π_ε` and `ε` (for a first acknowledgement it is `c` or earlier; a retry's window holds no commit); the response
  index moves only with an input step, and none runs between a retry's check and its answer; a unit is
  settled only by the settlement of this hand-off. So `k` is open in `live(a)`.
- (ii) `g(a) > g ≥ g(p(a))`. `a` is computed from a lower generation's state record and `k` is open in its read, so
  R6 marks `k` with the generations of 6.2: they include `g`, which fenced the store (its passes read `F = g`), is at
  least `g(c)` (`c ⪯ r(π_ε)`, G2), is below `g(a)`, and whose stop record the read did not find (S).
- (iii) `g(p(a)) > g`. Let `d` be the first commit of generation above `g` on the chain from `r(π_ε)`; `d ⪯ p(a)`.
  `k` is open in `live(p(d))`: openness moves one way along a chain (a status never goes back, F3; the response index
  only takes later inputs, so a record in it at `p(a)` was in it at `p(d)`; and a unit ahead of `k` in its queue was
  settled at `r(π_ε)`, where `k` was the head, and stays settled, so `k`, unsettled at `p(a)`, is the head at
  `p(d)`). By (ii) for `d`, `d`'s manifest has a tombstone of `k` with `g`, which every commit after it on the chain
  keeps; so `p(a)`'s manifest has it, and `a`'s too.

So a tombstone of `k` with `g` appears on the chain only through (ii), at a commit of a generation above `g` (no
commit `⪯ r(π_ε)` has a generation above `g`: G1, G2). ∎

Proof of the lemma. If `k`'s record is in `κ`'s read, or `k` in `live(r(κ))`, `κ` names it. Otherwise, as in P4', a
commit `Z` deleted `k`, from a read `D_Z` that passed and saw `k` released; `D_Z` is not before `π_ε` (F3 and RD2), so
`π_ε ≤ D_Z ≤ π < ε`. By Claim C (with `ρ = D_Z`), `r(D_Z)` covers `k`; `k` is released there, so not open, so
`r(D_Z)`'s manifest has a tombstone of `k` with `g`, set by a commit of a generation `h' > g` that is `⪯ r(D_Z)`. That
commit was computed after `fence(h')` (G1), so `r(D_Z)`'s register write was applied after `fence(h')`. Let
`z = r(κ)`. If `z` is `r(D_Z)`, its tombstone names `ε`. Otherwise a register write was applied between `D_Z` and `κ`,
and `z`'s is the last of them, so it was applied after `fence(h')`, and `g(z) ≥ h' > g` (SA2g, which also covers an
operation applied again). `z` was computed from a pass `ρ_z` of its run, which follows `fence(g(z))` (G1), hence `π_ε`
(G3), and precedes `κ`, hence `ρ_z ≤ π < ε`. By Claim C (with `ρ = ρ_z`), `z` covers `k`; `k` is not a key of
`live(z)`, so `z`'s manifest has its tombstone. ∎

The lemma does not use R3 or R4: it holds for any receiver whose records R6 marks. It uses SA2g, G1 to G3, G6, P5 (b),
F3, RD1, RD2, the order of R6 (mark at the takeover, lift on a stop record listed before the read), and Fact S.

### 6.4 The lifts, and why they are sound

A tombstone may go once no run that may still act on its key can send anything more: then every effect on it was
sent before the lift, and a breach whose last pass precedes such an effect sees a manifest computed before it, which
still holds the tombstone (Claim C). Two events show that, and nothing else does.

- **(a) The run's stop record.** Sound by Fact S. A fenced run cannot commit (R1 refuses it), and does not need to:
  its stop record is written outside the log, and the next commit of the newer run lists it before its read. The notice
  of R2 is the record's content. A run that crashes writes none; a run paused for ever
  writes none, and its tombstones stay, which is exactly right, since it may still answer.
- **(b) The operator's lift.** The operator's command writes the stop records of named generations, after the operator
  has made sure that their processes have ended (killed, or the machine stopped). **OL (named, like O2 (b)): an
  operator writes `STOP-g` only after the process of run `g` has ended.** The command is logged, the lifts are
  counted in the monitors, and every breach report lists the operator's stop records, so a false assertion is
  visible. It is the same assertion as decision O2 (b) for holds, and one command serves both. Where the disk has no room
  for a record, the command ends there, and says which records it has written: given again, it writes the others.

What does not lift, each with the run of the bounded check that shows why (section 8):
- **Time.** A tombstone that expires after a delay, or after some commits, is a bound on pauses: the old run's answer
  can come after it. The bounded check finds the miss when a tombstone expires at the next commit.
- **A later commit of the older run.** Its next commit after an acknowledgement (`acked(x)`) proves that this first
  acknowledgement was sent, but not that no retry will be answered: the run may pass a retry's check and pause. The
  bounded check finds the miss with one retry.
- **A stop record listed after the check.** See 6.2: the bounded check finds the miss.

**A supervisor's stop record** (an option, decision O5 (c)): a parent process that has reaped the runtime's process
(`waitpid`) knows that it has ended, and could write its stop record at once, without the operator. That rests on a
named fact of the platform (a reaped process sends nothing more, and the runtime shares no socket with another
process), which this document does not add on its own.

### 6.5 W-peer

The same mark closes W-peer for P4: R6 marks the head unit of each queue to a peer outside VIZ, EF or not, and Lemma T
names a late hand-off of it. R4 still holds the unit, and its hold is lifted by the newer run's answered hand-off (for a
peer under EF that lift fences it; for one without, it does not, which is W-peer); the tombstone stays until the stop
records. What EF still gives is Theorem 1' with several executors (5.7): a peer without EF that acts on copies can take
the older run's late hand-off after later units of the queue, a copy where `dup` cannot put it. That is not a matter of
naming, and R6 does not change it; under EA4 (the peer ignores an id it has taken) the copy is invisible and Theorem 1
holds.

### 6.6 The alternatives

- **Clients that honor `Viz-Generation`** (a generated client or an SDK that sends `Viz-Store`, `Viz-Generation`,
  `Viz-Fence` and `Viz-Fence-Store`, and refuses a lower
  generation). Such a client is a VIZ sender: R3 and R4 cover it, and its records are held and lifted by its echo,
  with no tombstone. It closes W-ext only for those clients: any other HTTP client (a browser, a command line, a third
  party) still opens it. Worth shipping as an option that makes R6's tombstones rarer; not a closure.
- **Holding the whole record** for a client outside VIZ (R4 extended to it). Its hold could be lifted only by the same
  events as a tombstone (the client sends no echo), so the guarantee is the same; but it keeps the record (its
  response and trace entry) and its key in every manifest's `live`, read and hashed by every check (K2, K3), where a
  tombstone keeps a few identifiers (its size in section 7) that no check reads.
- **Tombstones for every receiver, in place of holds.** Lemma T does not use R3 or R4, so R6 for every record would
  prove P4 alone. But a hold is lifted by the receiver's next answer, also after a crash, while a tombstone of a
  crashed run waits for the operator; R4 stays for the receivers that can be fenced.
- **A timeout, or the older run's commit,** as lifts: unsound (6.4).

**Recommended, and decided (owner, 2026-12-17, O5): tombstones (R6), with lifts (a) and (b)**, and clients that
honor the generation as an option.

### 6.7 What is left

- **OL**, for lifts by the operator (6.4). With no operator lift, Theorem P4F holds with R6 and no assumption beyond
  5.1: the order of Fact S is the runtime's own (the stop flag tested with each hand-off and each commit), like RD1 and
  RD2.
- **Tombstones of a crashed run** stay until the operator lifts them: at most the bound of section 7 per takeover
  without a stop record, counted.
- **Theorem 1'** for a peer outside VIZ without EF that acts on copies (6.5).

## 7. Costs

- Per frame: the generation, a few bytes; per segment, one `SEG` frame; per fence, one `SEAL` frame.
- Per commit: the two calls of 4.3 replace the `fstat` and the `stat` of step 5 (one call more).
- Per check: the same two calls (a few microseconds), for K6.
- Per message and answer: two headers; per request of a VIZ sender, one more.
- Per instance: the map `fence`, one entry per peer store.
- Per manifest: a hold per key, after a takeover only, until its lift. A record whose VIZ sender never sends again
  stays held: at most the unreleased records of one instance at one takeover, each kept until its sender returns or
  the stop records of the runs below the hold lift it (section 10, decision O2 (b)).
- Per restart: one exclusive creation, one read and `fdatasync` of the previous segment (which recovery reads anyway),
  one `SEAL`, and the `fsync` of the new segment and of the directory (4.2).
- Liveness: a held unit whose receiver is unreachable is never settled `lost`; its queue waits (decision O3).
- **R6, per manifest:** a tombstone per marked key, after a takeover of a run that left no stop record, until its lift:
  the key, the input's id or the queue, the record's hash (32 bytes), and the list of its unresolved generations (one
  generation number each), read by no check. Its size is a few tens of bytes plus a few bytes per unresolved
  generation. The list is not bounded by the count of keys below: every run that fences the store and leaves no stop
  record adds its generation (for instance, runs that fence, read and crash before any commit), until a stop record or
  the operator's lift removes it. Per takeover and instance, the keys marked are at most: the records of inputs from clients outside VIZ that are `pending` or in the
  response index (at most the pending ones and `R` per port), and one unit per queue to a peer outside VIZ. After a
  clean stop: none (the stop record is found first). After a pause: lifted by the next commit that lists the paused
  run's stop record, once it stops. After a crash: kept until the operator's lift (O5), counted in the monitors; they
  add up, at most that bound per takeover without a stop record, until the operator lifts them.
- **R6, per run:** one stop record when it stops (the generation, the nonce and the notice; an exclusive creation, no
  `fsync` needed for soundness, 3.2). Per commit, while a tombstone of the instance waits on a generation whose stop
  record the run has not found, and once before the run's first read of an instance: one listing of the stop records
  before the read (a run may list more often; listing less often than the waiting tombstones need only delays lifts,
  but the listing before the first read is what keeps a clean stop free of tombstones). Per effect: one test of the stop flag. Per breach: the tombstones named.

## 8. The bounded check

`packages/vizlang/test/durable-op6.ts` (`npm run test:durable-op6 --workspace vizlang`; not part of `npm test`) extends
the model of durable-p5.ts (store, deletion rule with D1, statuses and marks, response index, STEP, PUBLISH, the retry,
K0 to K5, crashes, the faulty store of FM2) with: a generation per run and the store's fence (R1); K6 and the fenced
stop (R2); a peer that takes hand-offs and a client that takes answers, each keeping the highest generation it took and
refusing lower ones, the client's requests carrying its echo (R3); holds and their lifts (R4); and the fence before the
restart's read (R5); and tombstones with stop records (R6): the first commit of a run marks what R6 marks, with the
generations that may act on it, a run writes its stop record when it stops (at its fenced check, or at a commit
answered `fenced`), the operator writes it for a run whose executor crashed (at once, the earliest OL allows, which
gives the most lifts), and a commit drops from its tombstones the generations whose stop record its read found.
Unlike durable-p5.ts, the publisher's check and its hand-off are two actions, and so are a retry's
check and its answer, so that a pause between them is explored. Executors act at once, and any action of one may come
between any two of another: every pause. An honest commit that applies may have its answer delayed past any actions
of the others: if a fence comes between, the answer is `fenced`, the commit stays applied, and the executor stops (the
first case of 3.1's `fenced`; the second is a commit of a generation below `F`, which changes nothing). The faulty
store respects SA2g unless told not to (`--any-gen`). Each rule can
be removed (`--no R1,...,R6`); `--external` makes the client one outside VIZ, which takes every answer and sends no
echo; `--external-peer` makes the peer one outside VIZ without EF, which takes every hand-off; `--lift commit|time|late`
mutates R6's lift (6.4): a generation dropped once a later commit of it is on the chain read, every tombstone dropped
at the next commit, or the stop records read when the commit is made instead of before the read. Stop records and
tombstones exist only with R6 and a receiver outside VIZ, so every run without one explores exactly the states it did
before R6.

It checks S1 to S3 (P5) at every pass; **N** at every check that fails, as a breach or as fenced (on the store's
records, the live set and the tombstones: stronger than P4F, which speaks of breaches), with a miss tagged **N-W** when
every effect it misses is an answer to the client outside VIZ or a hand-off to the peer outside VIZ, sent by a fenced
run after a check that read its own generation (W-ext, W-peer); and **B**, a breach with no faulty commit.

Results (`npm run test:durable-op6 --workspace vizlang`, about nine minutes on one core; the step kinds are
an input step and a timer step that sends one message; two executors at once, and one crash, which restarts a run with a
new generation):

| Rules | Commits | Faulty | Other | States | Time | Result |
|---|---|---|---|---|---|---|
| R1 to R5 | 4 | 0 | | 2,289,025 | 39 s | S1 to S3, N and B hold |
| R1 to R5 | 3 | 1 | | 1,971,703 | 37 s | S1 to S3, N and B hold |
| R1 to R5 | 3 | 0 | `R = 1`, a retry | 1,431,569 | 24 s | S1 to S3, N and B hold |
| R1 to R5 | 4 | 0 | a client outside VIZ | 2,481,749 | 44 s | S1 to S3 and B hold; N holds outside W-ext; 9,306 misses, every one N-W |
| R1 to R6 | 4 | 0 | a client outside VIZ | 3,283,449 | 62 s | S1 to S3, N and B hold |
| R1 to R6 | 3 | 0 | a client outside VIZ, `R = 1`, a retry | 1,976,537 | 36 s | S1 to S3, N and B hold |
| R1 to R5 | 3 | 0 | a peer outside VIZ without EF | 446,614 | 8 s | S1 to S3 and B hold; N holds outside W-peer; 296 misses, every one N-W |
| R1 to R6 | 3 | 0 | a peer outside VIZ without EF | 619,994 | 11 s | S1 to S3, N and B hold |
| R1 to R6 | 4 | 0 | a client outside VIZ, `R = 1`, a retry, no crash | 657,411 | 12 s | S1 to S3, N and B hold |
| R6 lifted by a later commit of the old run | 4 | 0 | the same | 582,527 | 11 s | **N fails** (160, N-W) |
| R6 lifted by time | 3 | 0 | a client outside VIZ | 459,468 | 8 s | **N fails** (702, N-W) |
| R6 lifted by stop records read after the check | 3 | 0 | a client outside VIZ | 467,230 | 8 s | **N fails** (14, N-W) |
| R1 to R6, the holds lifted by the stop records too (O2 (b), `--hold-lift stop`) | 3 | 0 | | 494,360 | 11 s | S1 to S3, N and B hold |
| the same | 3 | 1 | | 2,651,031 | 59 s | S1 to S3, N and B hold |
| a hold lifted by the stop record of one lower run, another still paused | 3 | 0 | | 482,612 | 11 s | **N fails** (40) |
| R1 to R5 | 3 | 1 | SA2g broken (`--any-gen`) | 5,185,803 | 110 s | S1 to S3 hold; **N fails** (22) |
| none | 3 | 0 | | 637,225 | 12 s | S1 to S3 hold; **N fails** (2,092), **B fails** |
| without R4 | 3 | 0 | | 371,650 | 6 s | **N fails** (348) |
| without R3 | 3 | 0 | | 379,992 | 6 s | **N fails** (268) |
| without R1 | 3 | 0 | | 344,280 | 6 s | **B fails** (21,648), **N fails** (22) |
| without R2 | 3 | 0 | | 795,612 | 14 s | **B fails** |
| without R5 | 3 | 0 | | 442,815 | 8 s | **B fails** |

The rows with R1 to R5 and no receiver outside VIZ are the same with R6 (it marks nothing there). With `--full`
(about sixteen minutes in all), six more, each with R1 to R6:

| Executors | Commits | Faulty | Crashes | Other | States | Time | Result |
|---|---|---|---|---|---|---|---|
| 2 | 3 | 3 | 1 | every commit faulty | 6,833,987 | 139 s | S1 to S3, N and B hold |
| 2 | 3 | 0 | 2 | two restarts, three generations | 2,532,762 | 42 s | S1 to S3, N and B hold |
| 3 | 3 | 0 | 0 | three executors at once | 5,146,732 | 117 s | S1 to S3, N and B hold |
| 2 | 3 | 0 | 1 | all four step kinds | 4,011,956 | 65 s | S1 to S3, N and B hold |
| 2 | 3 | 1 | 1 | a client outside VIZ | 2,527,011 | 51 s | S1 to S3, N and B hold |
| 2 | 3 | 0 | 1 | a client and a peer outside VIZ, `R = 1`, a retry | 2,675,003 | 47 s | S1 to S3, N and B hold |

In every run S1 to S3 hold: fencing does not touch P5, and P5 does not need it.

A trace of each failure is printed (the shortest the depth-first search meets). Without R4 it is the run of section 1.
Without R3, the new run hands the unit, has it answered, settles it and deletes it, and the paused run's hand-off of the
same unit is taken after (18 actions). Without R1, a paused run's settlement lands after the new run's read, a third run
reads it as settled and deletes the unit, and the second run's hand-off is taken (20 actions). With `--any-gen`, the
same happens through a faulty store that applies the paused run's settlement after the fence, with R1 in place (22
actions): P4 needs SA2g. Without R6, with a client outside VIZ, it is the run of section 1 with the holds of R4 in place
(the client sends no echo, so nothing is held; 14 actions); with a peer outside VIZ, the run without R3 (18 actions).
With the lift by a later commit, the old run answers an input, commits again (which marks it `acknowledged`), passes a
retry's check and pauses; the new run's first commit, an input, leaves the tombstone and drops it at once, since a
commit of the old generation follows the record, and pushes the record out of the response index; its next commit
deletes it; the retry's answer is then taken and the old run's fenced check does not name it (22 actions). With the lift
by time, the tombstone expires at the commit that deletes the record (14 actions). With the stop records read at the
commit, the new run checks and computes a commit that deletes the record, the old run answers and its executor crashes
(the operator writes its stop record), the new run's commit drops the tombstone, a third run fences, and the new run's
fenced check after its commit, whose last pass precedes the answer, does not name it (16 actions).
With a hold lifted by the stop record of one lower run only, run 1 commits an input and pauses before its answer, run 2
fences and crashes (the operator writes its stop record), run 3's first commit holds the record and lifts it at once,
its next one deletes it, and run 1's answer is then taken (17 actions). A hold lifted by stop records read when the
commit is made (`--hold-lift late`) misses nothing in the model (3 commits: 499,264 states): the deletion is a later
commit's, and the run's check between the two passes after the effect. R6's tombstones have no such check, and the
runtime lists the stop records before the read for both. The lift needs three commits to be seen (a hold, a lift, a
deletion): with two, or with three and `R = 1` (the response index keeps the record), the lift by one run's stop record
breaks nothing either.

What the model does not cover: one outbox entry per commit, one port, one peer and one client, at most four commits;
a stop record written later than the stop (it is written with it, which gives the most lifts; a later one only lifts
later);
the engine of section 4 (it is modelled at the interface of section 3, with its realization argued in 4.3); the
publisher of one run concurrent with that run's steps (one run is one sequence of actions, as in durable-p5.ts); a
lazy receipt. The last one means that every miss the rows on the holds' lift can find is on a commit record: in the
model an outbox entry leaves the store only after a settlement of the run's own accepted hand-off, which fences the
peer, so no row tests the lift of an outbox entry's hold (a lift of all of them at once breaks nothing there). The
runtime has the case: a peer's answer settles an entry an older run may still hand. Lemma H covers it. Solutions for
the check: (a) an action of the model in which a peer's message, sent after it took a hand-off of any run, settles the
entry by a step; (b) the same case as a gate of the runtime, with a paused run and a lazy receipt. Recommended: (a),
since the model then explores every pause around it. The proof of section 5 has no bound; the model checks its steps.

## 9. The text put into durable-proof.md

- **Status (header), section 0 and section 11:** OP-6 closed by fencing (this document, the owner's
  decision Q2 of roadmap-1.0.md, 2026-12-16); item 1 no longer waits on OP-6 (OP-0 is closed as
  well: durable-l0.md, C4r and L0-G).
- **1.3, the ledger:** the row "one executor per instance" becomes the rows of fencing: SA2g (by construction in VIZ's
  engine, monitored by K0 of the fencing run, assumed for P4); the receivers' fence (proved for VIZ receivers, EF named
  for peers outside VIZ); W-ext (named, then closed by R6, decision O5); OL (named, for the operator's lift);
  FS1 to FS3 (named, with EO).
- **2.3 and 2.4:** `fence`, `commit` with the generation, `F` in `read`; SA2 to SA4 extended.
- **3.3 to 3.6:** K6, the answer `fenced`, the holds (D2), the tombstones (R6), the fenced RESTART.
- **5.5:** the breach names the tombstones; W-ext and W-peer closed by R6 (section 6).
- **4.6, "Concurrent executors"; 5.4, Theorem 2; 5.5, after P4:** as section 5.7.
- **6.2 to 6.6:** the files, frames, commit path, recovery and compaction of section 4, by reference.
- **Section 7:** the generation is the fencing token; the lock allocates generations; the `stat` of `LOCK-(g+1)` is
  dropped; recommendation 4 ("no fencing token") is reversed by the owner's decision.
- **9:** G2, G6, G8 extended; `test:durable-op6` in M3.
- **10.1, OP-6:** closed by fencing, with W-ext and W-peer named, and closed by R6 (decision O5).
- **11:** Q6 and Q18 amended; the blocking sentence.

## 10. Decisions, and notes for the reviewer

The owner's decision Q2 fixes the approach. Four points of detail it does not settle, each with a recommendation:
- **O1. The receivers' fence is keyed by the sending store** (2.2), not the sending instance as D-FEN-2 says. Same
  guarantee or stronger, smaller state. **Recommended: yes.** (Per instance would be needed only if instances of one
  store had different generations, which 0.5's ownership transfer may bring; the key can then become (store, group).)
- **O2. Held records whose VIZ sender never returns** stay held (7). (a) Keep them, with a count in the monitors;
  (b) also give the operator a command that lifts the holds of a store's earlier generations once the operator has
  stopped the older processes, an assertion that the runtime logs and the breach report names. **Recommended: (a)
  and (b).**
- **O3. A held unit is never settled `lost`** (R4): a delay instead of a loss, so its queue waits while its receiver
  is unreachable. **Recommended: yes** (the alternative reopens W for VIZ receivers).
- **O4. The engine's file layout changes** (section 4: one writer per segment, `SEG` and `SEAL` frames, `BASE-M` by
  exclusive link in place of `CURRENT`, no truncation of a torn tail, compaction that rolls first): part of EO, gated
  in 0.2 and proved in 0.4. **Recommended: yes.** It is a change of the 0.2 format, which has not shipped.

**Owner decisions (2026-12-21), on OI-13 (a) of item9-proof.md:** authenticated peers, section 11 (its decisions
in 11.9: what the owner decided, and what was decided under the owner's standing approval).

**Owner decisions (2026-12-16).** O1 to O4 are accepted as recommended: the receivers' fence keyed by the sending
store; held records kept and counted, with the operator's logged lift command; a held unit never settled `lost`; and
the engine's new file layout, gated in 0.2 and proved in 0.4.

*O2 (b) as built (milestone M4b-2, `stopLifts` in `packages/vizlang/src/runtime/store/rule.ts`).* A hold of
generation `h` is lifted by a commit when the listing before its read has found the stop record of every generation
from the one that wrote the record up to `h - 1` that fenced the store, as R6 lifts a tombstone; the record is then
released by a later commit, as any other. The stop record may be the operator's (OL) or the run's own, which it writes
after its last effect (Fact S): either says that no run below `h` can still act on the record, which is all a hold
waits for (G5 (c); it does not say that no such run did act, so a unit an earlier run may have handed is still never
settled `lost`: Lemma U, durable-proof.md 3.5) (a choice where this section is silent; the run's own is as sound as
for R6's tombstones). It is the only lift of a hold that needs no answer of the record's receiver, so it also lifts
the hold of an outbox entry a lazy receipt settled. The hold judged is the one the commit keeps: the read's, raised by
the commit's own R4 (a commit of a higher generation raises it to its own, and a run between them that has not stopped
keeps it held). The lifts on an operator's stop record are counted with its tombstones' (OL). While a hold of an
instance waits on a stop record its run has not found (a generation that fenced the store, from the one that wrote the
record up to below the hold), the stop records are listed again before each read of the instance, as while a tombstone
waits (`holdsWait`): a run stopped later, by itself or by the operator, lifts the hold at the next commit, not only
after a restart.

The owner then asked (2026-12-17) to close W-ext with no assumption on timing. Section 6 does it, and the owner decided its one point:
- **O5. Tombstones for receivers that cannot be fenced (R6).** (a) Adopt R6: the first commit of a run leaves a
  tombstone, in the manifest, for every input record of a client outside VIZ that a lower run may still answer and
  for the head unit of every queue to a peer outside VIZ; the record is released as before; a breach names the
  tombstone; a generation leaves it only on that run's stop record, which the run writes after it has stopped, listed
  before the lifting commit's read. P4F then holds with no window (Lemma T), W-ext and W-peer close for P4, and the
  cost per tombstone is a few tens of bytes plus a few bytes per unresolved generation, with at most the open input
  records and one unit per queue marked per instance and takeover, none after a clean stop (section 7). (b) Also the operator's lift: a logged command that writes the stop
  records of generations whose processes the operator has ended, under the named assertion OL; without it, the
  tombstones of a crashed run stay for ever (bounded per takeover, counted), and P4F rests on nothing more. The same
  command lifts O2's holds. (c) Also a supervisor's stop record, written by the parent that reaped the runtime's
  process, under a named fact of the platform (6.4). Alternatives (6.6): clients that honor `Viz-Generation` close
  W-ext only for themselves; holding the whole record gives the same guarantee at a higher cost; a timeout or the older
  run's later commit is unsound. **Recommended: (a) and (b); not (c) for now** (it adds an assumption on the platform
  for a saving the operator's lift already gives), and generated clients that honor the generation as a later option.
  **Decided (owner, 2026-12-17): as recommended, (a) and (b), not (c).** The other documents state W-ext and W-peer as
  closed by R6, and as named windows of R1 to R5 alone.

For the reviewer: (1) check G2' against FM2 restricted by SA2g, and that nothing else lets a commit of a lower
generation follow `π_ε` on the chain; (2) check G5 for a sender that takes an answer and crashes before its
settlement commit (the answer is then not taken); (3) check Lemma E2 against the order of compaction's deletions and
the roll; (4) check that every effect of section 2.2 carries the generation of the run that sends it, not of the
commit that wrote it; (5) check R4's hold set against every record a lower run can act on (an unsettled unit: the
head only is handed, but every unsettled one is held; a record with an input: first acknowledgements and retries).
(6) check Lemma T's Claim C (6.3) for a run whose first commit is a retry's answer, and its case (iii) for a unit
behind another; check Fact S against every place the runtime hands bytes to the network (an answer, a hand-off, each
retry of the transport) and against the one place it commits, each of which must test the stop flag in the same synchronous turn; and check that R6's set
of generations misses no run that may still act on a key (a run that fenced and never committed on `x`).

## 11. Authenticated peers (OI-13 (a))

**Status: designed (2026-12-21), built with milestone M4c of durable-proof.md (section 9), its part on authenticated
peers (`packages/vizlang/src/runtime/http.ts`, the gate `peer-auth` of `test/durable-runtime.ts`); the cases and
mutations of 11.7 on an aged port's capacity (422 `runtime.unit_over_capacity`) and the 503 of retention by age are
built with that retention, M4c's other part (the gate `retention`: durable-proof.md section 9).** It closes open item OI-13 of item9-proof.md (section 13) in the form (a) the owner decided: the
fencing headers are taken only from an authenticated VIZ peer. Item 9's form (b) (no fencing header on a request that
carries `Origin`) stays with item 9's M3 and is independent of this section.

### 11.1 What is open without it

R3 and R4 read the fencing headers (`Viz-Store`, `Viz-Generation`, `Viz-Fence`, `Viz-Fence-Store`; 2.2) as statements
of the store they name, and nothing checks that the request comes from that store (`senderHeaders` in
`packages/vizlang/src/runtime/http.ts` checks their form only). So any HTTP client can:
- **raise a fence**: a request with the `Viz-Store` of a real peer store `S` and a very high `Viz-Generation`, once a
  commit answers it, sets the instance's `fence[S]` (R3), also when its message is rejected, so the client needs none
  that the state takes; every later hand-off of the real `S` is answered 412, and its
  run, which takes a 412 as "fenced" (2.4), stops: a denial of service (item9-proof.md OI-13);
- **lift a hold early**: a request with `Viz-Store: S` and an echo `Viz-Fence` of this store at least the hold's
  generation lifts R4's holds of `S`'s records. This is more than a denial of service: G5 ("a lift fences the
  receiver", 5.2) rests on the echo being one that `S`'s sender sent after taking an answer of that generation, and
  Lemma H, so Theorem P4F's naming, rests on G5. A forged echo makes G5's premise false. The model of 5.1 lists who
  sends hand-offs and answers (VIZ instances, peers under EF, receivers that cannot be fenced) and has no forger in it;
  this section makes that premise one that holds against any party, under two named assumptions (11.3);
- **on the sender's side**, answer a VIZ sender's hand-off (a party on the network path, or one that the peer URL
  reaches) with `Viz-Store: S`: the sender raises its own `fence[S]` from the answer (R3), learns `S` as the port's VIZ
  peer (decision Q16 of durable-proof.md: its later copies go uncounted, 4.7), or, on a 412, stops its run; or answer
  it 2xx with no fencing header at all: the transport (`transport` in `serveDurable`) takes every 2xx as `taken`, so
  the unit is settled although the VIZ receiver never got it.

### 11.2 The mechanism

**Keys and configuration.** Each store that talks to VIZ peers has an Ed25519 key pair (RFC 8032; `node:crypto`'s
`generateKeyPairSync("ed25519")`, `sign(null, data, key)` and `verify(null, data, key, signature)`; no dependency).
`serveDurable` takes the option

```
peerAuth?: { key: <this store's private key>, peers: { [storeId: string]: <that store's public key> },
             ports?: { [port: string]: storeId | "outside" } } | "none"
```

`key` is this store's private key, `peers` binds each peer store's id (its `Viz-Store`, the 128-bit id of 2.2) to
that store's public key: a signature is checked only with the key bound to the store id the request names. `ports`
binds a port of this service (one it hands units on) to the store its peer URL reaches, which must be in `peers`: the
port is then **bound** to that VIZ peer from its first hand-off (the sender rule below); `"outside"` declares the
port's receiver outside VIZ, so the port is never bound, whatever the instance has learned. Keys are
anything `createPrivateKey` and `createPublicKey` take (a `KeyObject`, PEM or DER). A choice where the decision is
silent: the adapter writes its own store id and public key in a notice at its start (`onNotice`), so that an operator
can configure the peers of the other side.
- **Default (no `peerAuth`): fencing headers are refused.** Every request that carries one is answered 403 (below).
  This is a breaking change: two VIZ services that exchange hand-offs today must configure `peerAuth`, or opt out.
- **`peerAuth: "none"`** keeps the behavior built with M4b-1 (the fencing headers taken from anyone, OI-13 open), and
  the adapter reports it at its start with a notice (`onNotice`) that names OI-13. Each store id made up so, of a request
  that a commit answers, leaves a number in the instance's `fence` for good (L0-F22 of durable-l0.md); with keys only the
  configured peers' do.

**The signed strings.** A request's string `m(q)` is these lines, joined by a line feed: `viz-request-2`; the method;
the path as sent on the wire (percent-encoded, with its query, if any); `Viz-Store`; `Viz-Generation`; `Viz-Fence`;
`Viz-Fence-Store`; `Viz-Try`; `Message-Id`; `Idempotency-Key`; `Conversation-Key`; the body's length in bytes, in
decimal; and then, after that line's line feed, the body's bytes themselves, as they travel. Each header after
`Viz-Generation` is written `-` when absent and `+` followed by its value when present, so that an absent header and an
empty one differ (an empty `Conversation-Key` is a key: `serveDurable` takes any string). An absent `Viz-Store` or
`Viz-Generation` is written as an empty line: only a request without fencing headers lacks them (a client outside VIZ,
whose answer is signed over its string all the same), and one with fencing headers has both, non-empty, so no string of
the one is a string of the other. The string is a byte string (a header's value and the path as the bytes that travel,
one per character, latin1): no header value holds a line feed (HTTP forbids it), and the body, which may, is the last
field and is prefixed by its length, so two requests that differ in any of these parts never have the same string. Two
that differ only in another header have the same one, so **every header a check of the receiver decides on must be in
`m(q)`**: otherwise a party can send `q`'s bytes with another value of that header, obtain a signed refusal over `q`'s
own string, and give it to `q`'s sender, which takes the unit as not taken. The checks of 11.6 read those and
three more. Item 9's checks 4 and 5 (item9-proof.md 3.4) read `Viz-Contract` and a credential, `Authorization`: a request
that has the first has one line more after that of `Conversation-Key`, `viz-contract:` and its value; one that has the
second, a line `authorization:` and its value, after that one. A request with neither has neither line, so a VIZ
sender's string is as said above, unless its peer's URL has a user and a password, which are sent as an `Authorization` and so signed; and requests that differ in either header have different strings (item9-proof.md,
Lemma M). The host's `authenticate` is given no header of a request with fencing headers that is not in `m(q)`. The third
is `Origin` (11.6, step 5), which is not in the string: a party that adds it to `q` gets a signed 403
`runtime.peer_unauthenticated` over `q`'s own string, and that answer keeps the unit in flight (11.5): it says nothing that
dropping the request would not. An answer's string `a(q, r)` is, in the same way: `viz-answer-1`; the
status; the answer's `Viz-Store` and `Viz-Generation`; `Retry-After` and `Idempotent-Replayed`, each `-` or `+value`;
the length of `m(q)` of the request it answers, then `m(q)` itself; the length of the answer's body, then the body. Its
first line stays: it holds `m(q)`, whose own first line names the form. The receiver holds `m(q)` (it verified the
request over it) and the sender does (it signed it), so `m(q)` is computed on both sides and never sent twice. The first
line separates the two kinds, so no request's signature is an answer's. The signature, 64 bytes in base64, travels in
the header **`Viz-Signature`**.

**The try.** `Viz-Try` is 128 random bits, 32 lowercase hex digits, which a sender with a key draws for each try of each
hand-off just before it signs it, so that the strings of two tries differ and an answer verifies for its own try only
(Lemma AT, 11.4). The bits come from the operating system's generator (`randomBytes` of `node:crypto`, as the nonces of
NU do); nothing derived from the run, its clock or its store enters them, and none is stored. A restart, or a machine
started from a copy of another's memory, needs nothing more: `m(q)` holds the generation too, which no two runs of a
store share (Lemma G0), so the values have to differ within one run only (NT, 11.3). The receiver keeps no value and
compares none: `Viz-Try` is not a check against replays (Lemma AR), it is what an answer is bound to. A sender without a
key sends none, and a client outside VIZ may send any: like any header of `m(q)`, it is in the string its answer is
signed over.

**The earlier form.** The string was first built without `Viz-Try`, under the first line `viz-request-1`, and never
published: nothing reads it now. The two forms refuse each other, and neither takes the other's answer. A request with
fencing headers and a signature but no `Viz-Try` in its form (a sender of the earlier form) is answered 403 with a
reason of its own, which names the header and says that both sides must run versions that sign the same string; that
sender cannot verify the 403, signed over `m(q)` in the form above, so its unit is `unknown`, in flight and reported. A
receiver of the earlier form refuses this sender's signature (403), signs its answer over its own form, and this sender
takes it as no answer: in flight, reported, with a notice that names another version among the causes. So two services
with keys are upgraded together, and the units handed between the two upgrades wait, none lost or taken twice by it.
Only the signature changes: every other part of a request and of an answer is as it was. Without keys the two versions
read each other in full: a sender with no key adds nothing, a receiver under `"none"` asks no `Viz-Try` of anyone, and
one that does not know the header, a receiver outside VIZ or of an earlier version under `"none"`, passes over it.

**The receiver's check.** In `serveDurable`, after the body is read and after `senderHeaders` has found the fencing
headers well formed (a malformed one is 400, as built), and before anything else of the request is used (before
`fieldsOf`, before `receive` or `receiveUnit`, so before any read of the store): a request that carries any fencing
header passes only if it has no `Origin` (OI-13 (b): in every mode, `"none"` included, since no VIZ peer is a browser's
page), `peerAuth` has keys, `Viz-Signature` is present, `peers` has a key for its `Viz-Store`, `Viz-Try`
is present in its form, and the signature verifies over `m(q)` with that key. Otherwise it is answered **403**
`{"outcome": "refused", "code": "runtime.peer_unauthenticated", "error": ...}` (a new code of the registry). Under
`"none"` the check passes every request without an `Origin`. A request with `Viz-Signature` and no fencing header is 400 (a signature with
nothing to authenticate; a choice where the decision is silent, in the style of `senderHeaders`, which refuses a part of
the headers rather than guess). The check is a function of the request and the configuration: it reads no instance and
no store, records nothing (no id in `seen`, nothing in the response index, no observation commit), so the 403 is a
refusal before the record (item9-proof.md 3.6) and a later request with the same id is not a copy. The adapter reports
it (`onNotice`), as the sender reports the answer: after the 403 is written (a host that takes an input from the notice
would otherwise leave the request with no answer), once in a run per store and cause, and for stores not in `peers`,
whose ids anyone can make up, at most 16 such notices and one that says that the others are not reported.

**Answers.** Every answer of `serveDurable` carries `Viz-Store` and `Viz-Generation` (built), so with keys every answer
is signed, over `a(q, r)`, also an answer to a client outside VIZ (one signature per answer; a client that does not
read it loses nothing), except the answers sent before the body is read whole (404 and 405, sent before it is read;
413, sent once it passes `maxBody`, 11.6 steps 1 and 2): `m(q)` holds the whole body, so none can be signed over it,
and with keys they carry **no fencing header and no signature**. They assert nothing a sender may act on: on a
bound port the sender takes them as no answer (below), on another as a receiver outside VIZ's, as built. A signature
over the request line and headers alone is not used, since it would assert something false: a party that sends the
receiver a request with the headers of `S`'s hand-off (they travel in the clear without `https:`, and none is secret)
and a body over `maxBody` gets a 413 signed over those headers, and returns it to `S`'s own hand-off of the same
headers, whose body the receiver would have taken; `S` would verify it and take the unit as refused (D-FT-1), then
`lost`. A unit whose body passes a bound receiver's `maxBody` is then handed again and reported at each try, a
mismatch of the two sides' configuration, as a 403 is of their keys (11.5). Without keys an answer carries no
signature (and the early ones keep their fencing headers, as built).

**The sender.** The transport (`post` in `http.ts`) signs each hand-off over `m(q)` of the request it sends (it always
carries `Viz-Store` and `Viz-Generation`, and the echo when the instance has one), and checks each answer that carries
`Viz-Store` against `peers` of that store, over `a(q, r)` with `q` the request of that very try. A port is **bound**
when `ports` names its store, or, unless `ports` declares it `"outside"`, when the instance has learned a VIZ peer for
it with keys (`peers` of the payload, 2.2, set with keys only by an answer that verified, kept across a restart, and
`verified` beside it, below); on a bound port every answer must verify, and with a store named in `ports`, with that
store's key. Only an answer that verifies is an
answer of a VIZ receiver: its `Viz-Store` and `Viz-Generation` are passed to the runtime (R3's fence, Q16's peer), a 412
stops the run, and the rule of 11.5 applies to a 503 or a 403. An answer that carries fencing headers and does not
verify (no signature, a store not in `peers`, a bad signature), or any answer with fencing headers when the sender has
no keys and is not `"none"`, and, on a bound port, any answer without fencing headers (the 404, 405 and 413 above
included) or verified with the key of a store other than the one `ports` names, is taken as **no answer**: the try's
outcome is `unknown`, the unit stays in flight and is handed again after `retryDelay`, counted as a copy (Q16: that
attempt was not answered with the peer's verified headers), nothing is raised, learned, forgotten or stopped, and the
adapter reports it (`onNotice`). It is the answer that asserts nothing (D-FT-1): taking it as a refusal would settle a
unit `lost` on a forgery, taking it as an answer would raise a fence, stop the run or settle the unit `taken` on one
(the run: the port has learned `S`; a party at the peer URL or on the path answers a hand-off 200 with no fencing
header; as built the unit is settled `taken` and `S` forgotten, although `S` never got it; with this rule the try is
`unknown`, the unit stays in flight, `S` stays learned, and the unit is handed again). On a port that is not bound (no
store in `ports`, none learned with keys), an answer without fencing headers is a receiver outside VIZ's, as built,
under the assumption PD (11.3). A bound port whose receiver is replaced by one outside VIZ is reported at every hand-off
and settles nothing until the operator declares it `"outside"` in `ports` (under PD from then on), as a held unit waits
for its receiver (O3). A choice where the decision is silent: the sender sends its fencing headers in every mode, signed
when it has a key; without keys a VIZ receiver refuses them (403), and the misconfiguration is reported on both sides
rather than the sender being taken silently for a client outside VIZ. The sender keeps an answer's body up to its own
`maxBody` to verify it, or up to 64 KiB more than the body of its request, where that is more (durable-l0.md, L0-F27, "Its size"); a larger one with fencing headers cannot be verified, and is taken as one whose signature
does not verify (one with none of these headers has nothing to verify, and is taken by its status where the port is not bound). A signed value that HTTP does not carry as it is (a space or a tab at either end, which the receiver's
parser drops, a control character, or a character beyond Latin-1, U+00FF, which no header value can hold) is never sent:
a `Conversation-Key` read trimmed would be another conversation, and its signature would not verify, so the hand-off is
not written (the try is unwritten, as one whose request cannot be built, and reported with its cause and the ids of its
messages; the value of a `Conversation-Key`, which may be personal data, is not in the report), and its unit is
settled `lost` after the tries as any unit never written is; `serveDurable` does not start with a store id that HTTP
does not carry as it is. The same is done, with keys or without, for an instance named `.` or `..`: a URL drops such a
segment, percent-encoded or not, and the hand-off would go to another path. The values this concerns are a
`Conversation-Key`, on every hand-off of a keyed port, and the id of a unit of one message, which holds the name of the
sending instance: so an instance whose name has a character beyond Latin-1 hands no unit of one message over HTTP (a
unit of several has its ids in the JSON body, and the name goes percent-encoded in the path). A character of U+0080 to
U+00FF travels, as one byte. The binding of a port is judged again when the answer is settled, by the same rule: where a
learned peer binds the port (not under `"none"`, not on a port declared `"outside"`; the adapter gives the runtime this
rule), an answer without verified fencing headers to a hand-off made before the port's peer was learned, settled after
another conversation's settlement on the port learned it, is no answer, and it is reported (`onNotice`) as the same
answer on a port bound before the hand-off is. The answer judged is the one that decides the hand-off, by its own
headers: with `lost`, the last try's (a 404 without fencing headers after a verified 409 is no answer, though the 409
named the peer); the earlier tries' verified answers are still judged by R3 (a stale one makes the outcome unknown).
Such an attempt was not answered with the peer's verified headers, so the next hand-off of the unit is counted (Q16).
Under `"none"` and on a port declared `"outside"` the answer stays the receiver's (a bare 2xx settles the unit `taken`),
as it would have when the hand-off started.

**How a peer was learned.** Under `"none"` a port learns the store of any 2xx with fencing headers, whoever sent it, and
an operator may turn keys on, or `peerAuth` off, later. Such a peer must not bind the port: if its receiver is outside
VIZ, no answer of it would ever settle a unit. So the payload holds, beside `peers`, `verified`: per port, `true` when
its peer was learned from an answer whose signature verified, `false` when from one taken as it came, under `"none"`.
The transport says which with each answering run, and the commit that learns the peer writes it. **A learned peer binds
its port unless it is marked `false`**, at the hand-off and at the settlement, by one rule of the runtime. A verified
answer marks `true` whatever was there. An answer under `"none"` marks `false` a store the port had not learned, and
leaves the mark of the same store as it is: a peer that keys once proved still binds after a run under `"none"`. The
peer is forgotten with its mark. The echo and the count of Q16 use the learned peer whatever its mark: an echo lifts
holds only at the store it names, and with keys an attempt enters `heard` only by a verified answer.

A peer with no mark was learned by a run of a version that wrote none, with keys or without: the store does not say. It
**binds**. Of the two readings this is the safe one: if the peer was a VIZ store and is still the receiver, its next
verified answer is taken and marks it, and an answer without fencing headers settles nothing meanwhile; read as not
bound, a forged bare 2xx would settle a unit `taken` that the peer never got, which nothing undoes. What it can cost is
a wait: if the receiver is outside VIZ by now, its answers are `unknown`, each reported, until the operator declares the
port `"outside"` (with keys) or runs the service once under `"none"`; the first unit taken then forgets the peer. A
version that wrote no mark reads a store that has marks as it reads any other: it passes over them, and its next commit
on the instance leaves them out, so there a learned peer binds as before.

**In process.** `DurableRuntime.receive` and `receiveUnit` take the sender's fields (`from`, `generation`, `echo`) from
their host, who is trusted: the check is the adapter's, as the wire is.

### 11.3 The assumptions

The rows this section adds to the ledger (durable-proof.md 1.3):

| Item | Side | Monitor or reason |
|---|---|---|
| PK, the private key of a store is known only to that store's runs, and `peers` binds each store id to that store's public key | assumed, named | the operator's, as OL is; a key that leaks lets its holder forge that store's fencing headers, and only that store's (each id is checked with its own key) |
| EU, Ed25519 signatures cannot be forged (existential unforgeability under chosen messages); the signed strings carry the bodies and the request themselves, not a digest, so no hash function is assumed | assumed, named | `node:crypto`; a cryptographic assumption, as NU (durable-proof.md 5.6) is |
| NT, two tries of one run draw different values of `Viz-Try` | assumed, named | 128 random bits from `node:crypto`, as NU; probability of a clash below n²/2^129 for the n tries of a run |
| NR, the bytes of a request that a VIZ receiver refused have no other arrival at a VIZ receiver, before the refusal or after it: nobody sends them again | assumed, named | `https:` between the peers gives it: only the two ends of a connection can read or write its bytes, TLS takes no record twice, and the sender writes each try once. A party on the path of a plain `http:` connection breaks it, and so does a proxy the operator puts between the peers when it sends a request again on its own; it is used for `lost` alone (Lemma AT) |
| PD, on a port not bound to a VIZ peer (no store in `peerAuth.ports`, none learned with keys, or declared `"outside"`), an answer at the port's peer URL is the receiver's that the operator chose there | assumed, named | the transport and destination assumption of an unbound port: the peer URL is the operator's (whoever controls it is the receiver the operator chose), and `https:` keeps a party on the path from answering in its place; on a bound port it is not needed (Lemma AP (c)), so a port whose receiver is VIZ is best bound in `ports` from the start, before its first verified answer; with a learned binding, that the answer is of the store the operator chose there, and not of another store of `peers`, is still this assumption |
| the receivers refuse a stale generation, against any sender | proven for VIZ receivers with `peerAuth` keys (R3 with Lemma AP), given PK and EU | Lemma AP, 11.4; with `"none"` the row of R3 as before, OI-13 open |

The receiver keeps no nonce, and reads no timestamp or clock, to refuse a replay: Lemma AR (11.4) shows that a replayed
signed request is a copy, which the existing rules already handle. `Viz-Try` is for the answers (Lemma AT).

### 11.4 The proofs

**Lemma AP (fencing only by an authenticated store).** Let `serveDurable` run with `peerAuth` keys, under PK and EU.
(a) A receiver raises `fence[S]` (R3), or lifts a hold of a record of `S` by an echo (R4), only in a step that takes a
request whose signature verified with the key `peers` binds to `S`; its `Viz-Generation`, `Viz-Fence` and
`Viz-Fence-Store` are then values that a run of `S` put in a request it handed. (b) A sender raises `fence[S]` from an
answer, learns `S` as the VIZ peer of a port, or stops on a 412, only on an answer whose signature verified with `S`'s
key over `a(q, r)` with `q` the request of that try; its status and generation are then those a run of `S` gave to a
request with the same string `m(q)`. (c) On a port bound to `S` (11.2), the sender settles a unit (`taken`, or `lost`
after refusals) or forgets `S` only on answers whose signature verified with `S`'s key (with a store named in
`ports`; with a learned binding, with the key of the store the answer names, one of `peers`, which it then learns); so
on a port that `ports` binds to `S`, a unit is settled `taken` only when a run of `S` answered 2xx to a request with that
unit's string, that is, took it, and on a port bound by learning only, when a run of some store of `peers` did. The
string does not name the receiver, so where the peer URL, or a party on the path, brings the hand-off to another store
`S'` of `peers`, the learned binding takes `S'`'s answer and learns `S'`: the unit is taken at `S'`, and `S` never gets it.
Name the store in `ports` wherever the service has more than one peer store.

*Proof.* (a) The runtime changes `fence` only in its commit (`commitSteps` in `runtime/durable/index.ts`), from `took`
and `answeredOn.by`, and lifts holds by an echo only from `echo`; `took` and `echo` come from the input's sender
fields, which `serveDurable` fills only from `senderHeaders` of the request (its calls of `receive` and
`receiveUnit`). The check of 11.2 stands before those calls and answers 403 every request with a fencing header whose
signature does not verify with the key bound to its `Viz-Store`. By EU the signature over `m(q)` was made with that
key, by PK by a run of `S`; a run of `S` signs only the requests its transport hands, and writes in them its store's id,
its own generation (`HandOff.generation`) and its instance's echo (`HandOff.echo`), all of which `m(q)` holds, with the
body's bytes (the string determines the request: 11.2). (b) The transport passes an answering run to the runtime
(`done(how, from, seen, bare)`, `bare` saying whether the answer that decides carried no verified fencing headers) and stops the run on a 412 only after the answer verified; `a(q, r)` holds this try's `m(q)`
itself, so by EU the answer was signed by a run of `S` for a request with exactly that string, the status and
generation in it. (c) On a bound port the transport gives an outcome other than `unknown` only for an answer that
verified, with the key of `S` when `ports` names it and with the key of the store of `peers` the answer names otherwise (11.2: an answer without fencing headers, an unsigned early answer, a bad signature, and on a port named in
`ports` a signature of another store, are all `unknown`, which settles nothing and forgets nothing; on a port bound
since the hand-off started, the runtime makes such an answer `unknown` at its settlement, by `bare`); by (b) such an
answer is one a run of that store gave to this try's string, and a store answers 2xx only after the commit that took
the unit (3.7 of durable-proof.md). ∎

So R3's premise (a generation of `S` that a receiver takes is one a run of `S` had) and G5's (an echo of this store at
least `h` was sent by `S` after it took an answer of generation at least `h`, so `S` refuses every lower one) hold
against any party that does not hold `S`'s key, and G5, Lemma H, Theorem P4F and decision Q16's counting hold as
stated, with "sender" read as "authenticated sender". They hold under one more premise, on the store: **every fence in
its payloads was taken by a run with keys**. Of a learned peer the payload says it (`verified`, 11.2), so one taken from
a forged answer under `"none"` binds no port later. Of a fence it does not, so one that a run under `"none"` (or before
M4c) took from a forged request stays after the switch to keys: with `fence[S]` forged at 9999, the real `S` at
generation 2, with the right keys, gets a 412, verified and so believed, and its run stops. The runtime does not clear
such a fence: it cannot tell it from a true one, and a true one dropped would let a stale run of `S` act again. The
remedy is the operator's: start `S`'s run with a generation above the fence, which the 412's `error` names (a generation
only has to be larger than the store's last), or, when the fence leaves no larger safe integer, start one of the two
services on a new store. A service that will have keys is best given them from its first run.

**Lemma AR (a replayed signed request is a network copy).** Let a party that is not a store's run send again, any
number of times and at any time, the bytes of a request `q` that a run of `S` signed (it saw them on the wire), to the
receiver `q` was for or to another one. Then every effect of a replay is one that a copy of `q` made by the network has
under the rules as they are; no nonce or timestamp is needed for it. The answers, and what a refusal proves to the
sender, are Lemma AT's.

*Proof.* A replay passes the check only with the same headers and body (EU: any change of what `m(q)` holds breaks the
signature), so it is `q` itself, a copy in the sense of 1.2 of durable-proof.md (same id, same content). Its effects:
- **R3.** Its step sets `fence[S]` to the maximum of the fence and `q`'s generation `g`, which a run of `S` had. The
  maximum is idempotent, commutative and monotone, so the fence after any number of replays, at any times, is the
  fence after the first arrival of `q` (or of a later request of `S`); a receiver that refuses `S`'s runs below `g`
  refuses runs that the run `g` fenced at `S`'s store (R5), which is what R3 is for. A replay whose `g` is below the
  fence is answered 412 to the party that sent it; no run of `S` takes that answer as its own unless it is a try of the
  same request, whose run is indeed fenced (the receiver holds a higher generation of `S`, which only a later run of `S`
  can have sent, after fencing `S`'s store).
- **R4.** The echo of `q`, `e` of this store, says that `S`'s instance had taken an answer of this store of generation
  `e` when `S` signed `q`; by R3 at `S` and P5 for `S`'s instance, `S`'s fence never goes down, so `S` refuses every
  generation below `e` at every later time. A replay asserts what is still true, and G5's premise holds at every
  arrival. A replay to another receiver lifts nothing: its echo names the store `q` was for (`Viz-Fence-Store`), and a
  receiver uses an echo only when it names its own store (2.2, as built).
- **The message.** A VIZ sender's request is taken as a unit that may be a retry (durable-proof.md 3.7): a replay is
  answered from the response index while its entry is there (no step, no commit), reported (Q10) when its id is in
  `seen` and its entry is gone, and is the unit's first receipt when no copy of it was taken before ("a copy that arrives
  before its original is the message"). On a port with retention by age (durable-proof.md Q10 amended, L9a) the first
  case holds for every arrival up to the commit's instant plus `E + σ` (after a restart that raised `E`, an arrival
  whose entry the earlier run dropped is deferred instead, not run, until no such id can pass item 9's expiry check:
  durable-proof.md 3.7 and L9a). Beyond the retention a replay is undetectable, as every network copy is (OP-4,
  named). Where the receiver acts on copies, Theorem 1''s copy monitor counts it against
  the port's `dup` budget and reports one beyond it (4.7 of durable-proof.md); the copy is the receiver's to account
  for, in its own model, as 4.7 says of every copy a VIZ peer receives. To another receiver, the message is any
  client's to send: its admission is item 9's `authenticate` and `allow`, not fencing.

So freshness is not needed at the receiver: the fencing effects are monotone and idempotent, and the message effects are
those of a copy, which idempotency (the response index, `seen`, `dedup`) and the copy monitor of Theorem 1' already
cover within the retention, the assumption OP-4 naming what lies beyond. A nonce or a timestamp that the receiver
checked would only refuse replays, at the cost of a nonce cache in the payload or of an assumption on the peers'
clocks. ∎

**Lemma AT (an answer is its try's).** Let `serveDurable` run with `peerAuth` keys, under PK, EU and NT. (a) An answer
that verifies for a try was signed by a run of the store it names for a request with that try's bytes, and those are the
bytes of no other try, of this hand-off, of another one, or of another run. (b) Under NR as well, an answer that
verifies and refuses a try (any status but a 2xx, a 412, a 503, the 403 `runtime.peer_unauthenticated` and the 500
`runtime.recorded_not_run`) proves that no VIZ receiver takes that try: the contract that D-FT-1 and Lemma U of
durable-proof.md ask of a `lost`, whatever a party on the path records, drops, holds back or gives again.

*Proof.* (a) By Lemma AP (b) the answer was signed for a request with exactly the string `m(q)` of the try, and the
string determines what it holds (11.2). The strings of two tries differ: of two stores, in `Viz-Store`; of two runs of
one store, in `Viz-Generation` (Lemma G0); of one run, in `Viz-Try` (NT), which the transport draws in the call that
builds the try's request. So an answer recorded at one try fails at every other. (b) Let the run `r` of store `S` have
signed the refusal of an arrival `a` of the try's bytes. `a` itself took nothing: `serveDurable` gives an answer of
these statuses only to a request it did not take (D-FT-1; past the take point it writes the step's answer or none).
There is no other arrival, by NR; the sender's own later tries are none, since by (a) their bytes differ. So the try was
not taken, and is not later. On a bound port, a sender that settles `lost` has such an answer for every try, or never
wrote it. ∎

On a port that is not bound, keys on both sides or not, the sender also takes an answer without fencing headers for its
receiver's refusal (above), and no lemma covers that one: it is PD (11.3) that says it is the receiver's. A party on the
path that drops the 200 of a VIZ receiver and gives a bare 404 in its place, at every try, has the unit settled `lost`
although it was taken. `ports`, which binds the port before its first hand-off, or `https:` between the two, excludes
it.

NR says what `Viz-Try` cannot: with one try, a party that can write to the receiver may keep the refusal back, send the
same bytes again once the receiver would take them, and then give the refusal to the sender, which verifies: it is the
true answer to those bytes, and no longer to all that happened to them. Without `Viz-Try` NR would be false of the
sender itself, whose next try was the same bytes, so `https:` between the peers would not have been enough: the proxy
that ends it could give a recorded refusal to a later try. The answers that are not refusals need no NR: a 2xx says that
the unit was taken, which stays true, a 412 that a higher generation fenced the run (a fence never goes down), and a
503, that 403 and that 500 leave the unit in flight, as its own answer.

### 11.5 The sender's answers: a deferral and a refusal of the peer

A **503** answer (`serveDurable` answers 503 for a deferral, `deferred`, and for an instance stored under other rules
of a named zone, `runtime.tz_stored_mismatch`, with `Retry-After: 60`: durable-proof.md 3.7; the sender's rule is one)
and a **403** answer with the code `runtime.peer_unauthenticated`, each from a VIZ receiver (an answer whose fencing
headers verified; under `"none"`, whose fencing headers are present, and of a generation of that store not below the
one the instance has taken: a stale run's 503 is `unknown`, as R3 makes its 412), **keep the unit in flight: it is
never settled `lost`**, and neither answer counts against `attempts`. The transport answers the hand-off with a new
answer, `deferred`, carrying the instant at which to hand it again: for a 503, `Retry-After` (and `retry_in`, in
milliseconds, from the body when present, as refusal-policy.md 4.2 asks), at which the publisher is woken (not after
`retryDelay`; a wait longer than a timer's longest is armed in parts, never cut short, and only the release of a hold
ends that hold), and with neither header nor `retry_in`, or with a `Retry-After` that is neither whole seconds nor an
HTTP date (`1.5`, `-5`, 31 February), `retryDelay` (a leap second, 23:59:60, is an HTTP date: the instant after
23:59:59); for a 403, `retryDelay`, and the adapter reports the answer through `onNotice` (`onError`'s signature names
a timer, `Scheduled`; the decision allows either, and the notice is the one whose signature fits). For decision Q16
such an attempt is one answered with the peer's verified headers, and nothing more: it enters the publisher's `heard`
as any such answer does, and the next hand-off of the unit goes uncounted only under 4.7's one rule, when **every**
earlier attempt of the unit was handed by this run and answered with one VIZ store's verified headers, the port's
learned peer or, where none is learned, that store (a deferral or a 403 of the port's first unit learns no peer: it
takes nothing). An earlier attempt answered `unknown` without them, one whose transport threw, or one of an earlier run
(before a restart or takeover, never heard by this run) may have reached a receiver outside VIZ that took the unit; a
later verified deferral says nothing of that receiver, so every later hand-off of the unit stays counted against the
port's `dup` budget (the run: attempt 1 answered `unknown` after a receiver outside VIZ took the unit, attempt 2
answered 503 by the verified peer, attempt 3 routed to the first receiver again, which acts on a copy: counted, as 4.7
requires). A 403 of a receiver outside VIZ (no fencing headers, on a port that is not bound, 11.2) is a refusal as
built (the unit handed again, then `lost`), and a 503 of one is `unknown` (5xx, D-FT-1), but for one whose body says
`"outcome": "deferred"`, on a port that is not bound: that is the wire's own word (a `serveHttp` receiver, say) that it
took and recorded nothing, a proof that the unit was not taken, so the transport tries it again inside the hand-off, at
the instant asked, outside `attempts`, and counts no copy in this run (durable-l0.md, 6.6, and L0-F27 for the next one; and 3.5 of durable-proof.md, where a later
message of the peer settles the unit meanwhile). So does a 500 in the words by which a `serveHttp` says that it refused a step, where one can have said them (L0-F27 of durable-l0.md): the unit is tried again
inside the hand-off, after the waits of a refusal that settles nothing, below. Every other 4xx of a VIZ receiver is a
refusal as built too, among them the 422 `runtime.unit_over_capacity` of a unit with more ids than an aged port's
capacity (durable-proof.md 3.7): given only to a unit none of whose ids the receiver has recorded, after its response
index is read (a retry of a recorded unit is answered from its record whatever the capacity, so a unit taken under a
larger capacity before a restart that lowered it is never refused), it proves the unit not taken, so the unit is handed
again, then settled `lost` (3.5 of durable-proof.md), and the next unit of its queue goes on, where a deferral would
hold the queue for ever (the unit never fits). This holds of a unit whose every attempt this run made and had answered
so.

**A refusal of a unit an earlier attempt may have handed** (one answered `unknown`, or one of an earlier run) does not
settle it (Lemma U of durable-proof.md 3.5): it proves nothing of the receiver that attempt reached. The unit stays in
flight and its queue waits. If the refusal never ends (the 422, a port the receiver does not have, or no peer URL),
the wait does not end either, so the adapter bounds what it costs and tells the operator: after each hand-off whose
every try was refused or never written, the unit is held, a step's wake included, for `retryDelay` the first time and
twice the wait before each time after, up to 1,024 times `retryDelay` (1 ms in its place when it is 0, so that the
waits grow); the second such round in a row is reported
(`onNotice`, with the last answer), once per unit in a run. (The refusals of a step by a `serveHttp`, above, have the same waits, one after each answer, and the same count; there the third answer is reported.) Another answer between two such rounds, a 2xx that settles
nothing (one of a stale run of the receiver) included, does not begin them again: they are forgotten when the unit is
settled. The hold is a delay, no answer: the runtime gives it to the transport (`HandOff.hold`), it changes no outcome,
and it ends when its release is called, at a later hold of the unit or with the run. Each hand-off is still counted
under 4.7's rule, and those beyond the port's `dup` budget are one finding ("One finding per unit", below): the waits
bound the rate of the hand-offs, and the finding the number of the reports.

**The operator's settlement (OU).** `DurableRuntime.settleUnit(x, { unit, as, reason, log })` settles the unit at the
head of one queue of `x` as `taken` or as `lost`, on the operator's word: that the unit's receiver took it, or that
no receiver took it and none will. The runtime cannot check it: it is the assumption **OU** of the ledger
(durable-proof.md), as OL is for a stop record. A false `taken` is a loss that no budget covers, and a false `lost` a
unit that acted at the peer and that this side goes on as if it had not. What the runtime can check it does, and refuses
the command, with nothing changed, when it fails:
- `unit` is the name of the unit at the head of a queue of `x`: a command for a unit settled meanwhile, or for one behind
  the head, settles nothing, and is told the name and the messages of each head. The name (`HandOff.unit`, "A unit's
  name", below) is the same whatever is left of the unit, and no other unit of the store ever has it, but for a collision
  of the hash in it: a name that two heads have is refused, since which of them is meant is not known. The ids of its
  messages are what the operator reads, not the name: a replay on a `dedup` port repeats a reply under its id, as
  another unit (F1);
- for `lost`, every earlier run that may still hand the unit has its stop record (its own, or the operator's, OL): a
  unit another process may still hand is not lost, whoever says so (O3, which this keeps). `taken` needs none: a later
  hand-off of a unit that was taken is a copy, as it is of a unit whose answer settled it. The runs named are those the
  store does not exclude: once the commit record of a unit is released, every earlier run is (`mayAct`), and the refusal
  says so;
- a reason, which the log line holds. The line is written first (`log`), so a settlement the store has is never missing
  from the log; one that throws stops the command. So does a callback of the host from which the unit was handed, the
  run stopped, or `x` quarantined (Q12), before the commit: the clock, which the command reads before the line where a port has
  retention by age, the log, or `outside`, which the first commit of a run asks. The operator's
  word is of before that hand-off, and it is looked for right before the store's commit, once no callback is called any
  more. The line is then of a command that settled nothing, and the error says so.

The settlement is one commit, with the step `settlement`, and its trace holds the assertion (`operator`: how, the
unit, the port, the ids, the reason, the instant). It is computed as an answer's is (rule 2 or 6 of the model), and it is **no answer of
a receiver**: it raises no fence, learns and forgets no peer, and leaves R4's hold of the unit in place, as a lazy
receipt does (the hold is lifted by the stop records, O2 (b)). The unit's last attempt of this run is ended by it,
whether it is under way, was answered (`unknown`, `deferred`) or threw, since its transport may go on trying: it writes
no further try of it (`HandOff.live` is false, for ever, whatever is settled after it), and its answer, if one comes, in
the hand-off itself too, is one of an earlier attempt and changes nothing. A transport that pauses between its tries is told
so (`HandOff.ended`), and does not wait for the rest of the pause, which a deferral may ask to be an hour, nor makes another request. It is told
in a turn of the event loop after the entry that ended the attempt has returned: a transport may wake the instance there, and within the entry that
wake would find a publisher just freed, and hand the next unit before the publisher that goes on hands it too. When the settlement's commit
throws, the run does not know whether the store has it: the attempt writes its next try only once a read of the store shows that it has not (durable-proof.md
3.9), and then goes on as if the command had not been given. On a full disk, in a folder with a log, the commit is answered
`full`: nothing was written, the attempt goes on, and the error says so. The command waits in no line (durable-proof.md 3.9),
since the operator's word is of the moment at which it is given: the unit may be answered, or handed again, before there is
room. So it is given again. What the run keeps of a unit
is kept by the keys of its entries, and what it keeps of an attempt by the attempt's own number, so nothing of a settled
unit is taken for the next one's: in particular the next unit is no copy because this one may have been handed before. The log line says that one was under way, since its bytes may still arrive, and the
assertion covers them. Then the next unit of the queue is handed. `monitors().operatorUnits` counts these settlements of
the run. The adapter's notices of a unit that waits so (one refused round after round, one recorded and not answered)
give its name, its messages and the command. Nothing of it crosses the network: a peer, of any version, sees the hand-offs stop, and
the next unit come. Nor does the store change its form: a run of an earlier version reads such a settlement as one a
lazy receipt made, and a pending finding as any other.

**A unit's name.** It is the version and the id of the commit that sent the unit, with the unit's queue, its port and, on a
keyed port, its conversation: `U:v:port:h:c`, where `h` is the SHA-256, in hexadecimal, of the canonical JSON of
`[S, queue]`, `S` the id of the store. A unit is what one commit wrote on one queue (durable-proof.md 3.5), and no more
than what is left of it once a step has settled a part. On a port with `redeliver` each message is a unit of its own (Q1 of
durable-proof.md, as amended), so the name has the number of the entry too: `U:v:port:h:c:j`.

- *It is the same whatever is left, in every run.* Each outbox entry `O(x, v, c, j)` of the unit holds `v`, `c` and its
  queue, and no commit changes an entry: a settlement changes its status in the manifest alone (durable-proof.md 2.2). So
  each entry gives the name by itself, and the ones that are left give it whichever a lazy receipt has settled. That may be
  any of them: on a port with `order none`, or within a `reorder` budget, the peer's reply may show that it took the
  last message alone, or one in the middle. So no entry's own key is a name, nor is anything that says which messages, or
  how many, are left. A later run reads the same entries from the store.
- *It is the unit's own, unless two hashes collide.* Take two units of the store, of any instances and at any two times.
  If two commits sent them, their ids differ, a run using each value of its counter once and two runs drawing different
  nonces (NU), and so do their names: the version, the port and the hash hold no `:` and the commit id is all the rest. If
  one commit sent both, their queues differ, since what one commit wrote on one queue is one unit, or, where each message
  goes alone, units with different `j` (the commit id has no `:`, so a name with `j` is none without it); and canonical JSON
  writes two different queues in two ways; if they are of two ports, the names differ by the port. There remain two
  conversations of one port, in one commit: their names differ unless SHA-256 collides on the two texts. So what is
  assumed is that it does not, between the queues of one commit only. The runtime checks the part of it that it can: a
  command whose name two heads have is refused (`settleUnit`), with nothing changed. When one of two such units is settled
  already, the name is the other's alone, and a command meant for the first would settle the second: that is the assumption
  itself. The findings of two such units keep different ids, since the id is computed from the conversation too.
- *It is a pseudonym of the conversation, not anonymous.* The key of a conversation may be personal data (an address, an
  account), and the name goes where the host may not expect it: a host with no `onNotice` and no `onBreach` has the notices
  and the breaches on standard error. So the name does not hold the key. But the hash is of a value that may be guessed:
  whoever has the line and the id of the store can compute the name of a guess and compare. The id of the store is known to
  who reads the store, to each peer (`Viz-Store`), and to who reads the notice of the start with keys, which gives it; it is
  no secret. It is in the hash so that one table of guesses does not serve for two stores, and so that one key does not
  show as the same hash in the logs of two stores. Within one store the same conversation has the same hash, in every
  commit: two lines can be seen to be of one conversation. Who must have no such link keeps the lines from its logs, with
  its own hooks. The port, the version and the commit are readable, for the operator.
  *What a client chose is written escaped.* The unit's name has no text of a client. The name of an instance, from the URL, and a
  message's id are a client's, and a notice or a breach holds them. A line that the runtime itself writes to standard error, and
  that has a control character (or one that orders the text, ends a line, or is half of a pair), is written as the text between the
  quotes of a JSON string, each such character as `\u001b`, each backslash as `\\` and each double quote as `\"`, and says so at its end. So it is one line, it
  moves nothing on a terminal, and the operator gives the command the name as that string, which is the name. A hook, the store, the
  trace and the `log` of the command have the text as it is.
  One other text of a breach holds a key: the lateness of the timer of a map's entry names the entry by it
  (`timer 'm["k"].ttl' is N ms past its deadline, ...`), as a trace does. The adapters write it to standard error, for a
  host with no hook or whose `onError` fails, as `m[...].ttl`, and change nothing else: the breach the store holds, the one a hook or an answer is
  given, and the trace have the text whole. One id has one text all the same: the line is a function of the text alone, so
  the breach reported again in a later run, under its id, gives the same line; two entries late in one commit are two
  breaches of one id, and two parts of its line; and the text of a unit's copies, below, holds no such key and is written
  as it is. The operator has the instance, the timer and the id; under that id the payload of the instance has the
  whole text until the first commit after the report, and a host that needs the key in every report sets `onBreach`. (Over
  `serveHttp` a breach has no id: nothing is recorded there.)
- *It is the name in the store that holds the entry.* The hash is computed at each reading, from the id of the store that
  is read. A store keeps its id for its life, and so does a copy of its directory. Nothing in VIZ carries an entry to a
  store of another id: the engine's recovery refuses a segment or a base of another store as damage. Would a host's tool
  make the same commits in another store, each entry has there the name of that store, the same in each run, and the name it
  had in the first settles nothing there: the refusal gives the names of the heads. The finding of its copies, whose id holds
  the name, would have another id there too.

Nothing is stored for it: the entries have held these since the first form of the store.

**One finding per unit.** (An answer to a broker is no copy, and a copy *out of place* on a broker's port has an id of its
own, by its kind: durable-proof.md, Theorem 1'.) The copies of one unit handed again beyond the port's `dup` budget are one finding, with an id
computed from the instance, the port, the conversation and the unit's name (`f-…`, as Q10's findings have it from the
ids of a request: PO11 (ii) of po11-proof.md), so with the same id and the same text at every count and in every run, and
another for a replay's copy, which is another unit. It is recorded by the count that first goes
beyond the budget, and reported once in a run, at least once across a crash. Its text names the unit, and no message of it,
since a later receipt may settle any one. Each later count is committed as before (a
copy is never handed uncounted), its trace names the finding (`beyond`), so that the counts under one id say how many
copies there were, and it reports nothing. What is left of a unit that a lazy receipt settled in part keeps its name, and so
the finding of the whole unit, in this run and in a later one. The verdict is
unchanged: a copy beyond the budget is a breach, reported.

**A unit whose outcome is unknown for any other reason** (no answer to a try, an answer that is none, a settlement the
store or the clock cut) has a pause of `retryDelay` after that attempt. The adapter holds the unit from every hand-off
but those of a step taken (`HandOff.hold(true)`), and arms one wake, which ends the hold. So the wake that rule O asks
for, the one of another queue of the instance, one of the host's, a retry answered from the index, a step refused or a
request the protocol rejects hands it no sooner. A step taken (durable-proof.md 3.9 says which) hands it all the same,
as it hands every queue, and ends the hold. **A queue has one wake to come, whatever its unit waits for** (this pause,
the wait after a refusal, a deferral's instant): the last attempt moves it to its own wait after itself, and what an
earlier attempt had asked for is taken back. The last is the last handed, not the last reported: when the host has the
unit handed again from the notice of an attempt's answer, before that attempt is reported unknown, and the later one
ends at once, the earlier one's report moves nothing and releases nothing. Under a steady flow of steps the steps hand
the unit, and the wake comes when they stop. Nothing is lost by it: the hold and the wake are made together at the
attempt's end, and end together, and a wake that an error cuts leaves the instance owed (rule O of durable-proof.md
3.9).

A **500** answer of a VIZ receiver with the code `runtime.recorded_not_run` is `unknown`. The receiver gives it to a
request it did not run because it has recorded an id of it and has no record that answers it (Q10's findings, and a unit
only partly in the index: durable-proof.md 3.7), so it is no proof that the unit was not taken: most often the unit was,
or a message of it, its answer was lost, and its commit has left the response horizon. (A unit of which the receiver
took nothing is not answered so while its ids are kept: it has its first answer again, L0-F22 of durable-l0.md, and is
settled by it.) Before, the sender took it as any answer of a VIZ receiver, a refusal, and could settle `lost` a unit
that was taken (the run: the unit taken, its answer lost, the sender stopped cleanly, the horizon passed, the sender's
next run handed it again). It is item 9's row for the same answer (item9-proof.md 3.6). The unit stays in flight, never
settled `lost`, and is **not handed again in this run**: a record that left the horizon does not come back, so no later
answer differs, and another hand-off would only be counted as a copy, or run the unit a second time once its ids leave
the ids kept (OP-4). The answer is reported (`onNotice`), so once per unit in a run, and the queue waits behind the
unit; the next run hands it once more. For Q16 the attempt was answered with the peer's verified headers.
(`serveHttp` gives the same answer, with no fencing headers, to a unit of which a later message is on record and an earlier one is not (L0-F27 of durable-l0.md), and to a copy whose `dedup` record has gone, alone or in a unit (L0-F29). The sender holds the unit by that word too, and tells its host, where a `serveHttp` can
have said it: on a port on which no VIZ store has answered by then, and an answer with none of the fencing headers. Its records are in memory, and are dropped after 1,024 others, so a unit that was handed on and on would in the end run whole, or once that `serveHttp` was started again. It is held then too: `settleUnit` ends the wait, or the next run.)
Where a later message of the peer has settled the unit before such an answer comes, of either receiver, nothing is held, and nothing is told. Every other
500 of a VIZ receiver stays a refusal as built: it is given only for an input not past its take point (D-FT-1), and it
proves that of its own attempt only: a receiver that fails before it reads its index says nothing of an earlier attempt,
so such a 500 does not settle a unit an earlier run handed.

*In the model.* A unit in flight is a message in its queue that the peer has not taken: a delay, as refusal-policy.md's
lemma W says of a deferral and as R4 says of a held unit (decision O3). Before this rule, a deferral of a VIZ receiver
answered `attempts` times ended `lost` (`http.ts`: "a deferral … take nothing; the unit is handed again, then lost"),
which is rule 6, a loss the port may not have in its budget; it now never is. Liveness: a 403 waits until the
configuration of the two sides agrees, as a held unit waits for its receiver (O3).

*Against refusal-policy.md.* `wait` asks of a VIZ sender exactly this for a 503 `deferred`: retried at `Retry-After`
(or `retry_in`), outside `attempts`, until the adapter closes (its decision Q11), with the next message of the queue
behind it (the sequential publisher). What changes: the durable sender (`serveDurable`'s transport) gets it with M4c,
before RP-M3, which was written for `serveHttp`'s `send`; a deferral is recognized in durable mode by the receiver's
verified answer and its status, not by the body alone; and the 403 of a peer that cannot be authenticated is a second
answer that keeps a unit in flight. EW (a sender honors a deferral) is then met by construction by VIZ durable senders,
and stays named for the others.

### 11.6 The place of the check in the order

In `serveDurable`, with the check:
1. the path and the method (404, 405);
2. the body read up to `maxBody` (413);
3. the path decoded and the port known (400);
4. the fencing headers well formed (`senderHeaders`, 400);
5. **no `Origin`, and the peer's signature (403 `runtime.peer_unauthenticated`)**, for a request with a fencing header;
6. the body as JSON, the fields (`fieldsOf`), `Message-Id` equal to `Idempotency-Key` (400);
7. the runtime's entry: its read, R3's refusal (412) before the response index, then the index (3.7: a retry of a
   recorded unit answered from its record, a partly recorded unit reported as a breach), then, on a port with
   retention by age and for a request none of whose ids is recorded, the deferral at a reading at most `B + E` (503),
   a unit with more ids than the capacity (422 `runtime.unit_over_capacity`), a full port (503), and the step
   (durable-proof.md 3.7).

Steps 1 to 6 read no instance and no store. The capacity is applied after the index, not before the instance is read:
a unit committed under a larger capacity, whose answer was lost, is answered from its record after a restart that
lowered the capacity, where a check of the request and the configuration alone would refuse it (422) and the sender
would settle `lost` a unit that was taken. With keys, the answers of steps 1 and 2 are sent before the body is read
whole, so they carry no fencing header and no signature (11.2); every later answer is signed over `a(q, r)`. In item 9's
order (item9-proof.md 3.4) the check is part (a) of check 7, before the fence is read: a function of the request and the
configuration, as checks 1 to 7 are, so PO14's proof and the reading of check 7 (b), R3, are unchanged; item 9's form
(b) (a fencing header with `Origin`, refused) is a check of the same kind, first in step 5. A program of item 9's order
(item9-proof.md 3.11, 1) has its checks 1 and 2 in place of steps 1 and 3 (a name that is not there is a 404 before the body is read,
so with keys unsigned: no answer at all on a bound port, reported at each hand-off, 11.2), and its checks 4 to 6a after step 6. The one difference of order: a
request with a fencing header meets the signature after its headers' form and before the JSON part of item 9's check 3
(the body as JSON, the wire shape), so a forged request learns nothing of its body's parse; item9-proof.md 3.4 says the
same.

### 11.7 Gates and mutations

**Gate `peer-auth`** (in `test/durable-runtime.ts`, on the reference store and on the engine), over HTTP with two
durable services and a scripted client:
- two VIZ stores with keys: hand-offs taken, fences raised, echoes that lift holds, peers learned, all as before;
- a client without the key that sends `Viz-Store: S` with a high generation, or a forged echo: 403, no read of the
  instance (the runtime's `observe` sees no check and no commit), `fence[S]` and the holds unchanged, `S`'s next
  hand-off taken;
- a signed request with its body, its generation, its echo or its `Conversation-Key` changed: 403;
- a store id signed with another trusted store's key: 403;
- a signed request replayed byte for byte: answered from the response index, nothing run, the fence unchanged; replayed
  after its entry left the index while its id is in `seen`: the Q10 finding, not run; replayed to a second receiver:
  no hold lifted there;
- the default (no `peerAuth`): every request with a fencing header 403; `"none"`: taken, with the notice at the start;
- a fake receiver at the peer URL that answers 412 or 2xx with the real peer's `Viz-Store`, unsigned or signed with
  another key: the sender does not stop, raises no fence, learns no peer; the unit is `unknown`, handed again and
  counted;
- a port whose VIZ peer `S` is learned (and, in a second run, one bound to `S` in `peerAuth.ports` before any answer):
  a fake receiver at the peer URL that answers 2xx, 4xx or 412 with no fencing header: the unit is `unknown`, never
  settled `taken` or `lost`, `S` stays learned, the answer is reported through `onNotice`, and the unit is handed again
  and counted; the real `S` then takes it; on a port declared `"outside"`, the same 2xx settles the unit `taken` (PD);
- with keys, a 404, a 405 and a 413 (a body over `maxBody`) of `serveDurable`: no fencing header and no
  `Viz-Signature`; a 413 to a sender on a bound port: `unknown`, reported, handed again, never `lost`;
- an aged port of capacity 1 handed a unit of two messages by a VIZ sender: 422 `runtime.unit_over_capacity`, signed,
  nothing committed or recorded at the receiver; the sender settles it as a refusal (`lost` after its tries) and hands
  the next unit of the queue, which is taken; the same unit taken by the port under capacity 2, its answer lost (the
  attempt `unknown`), then the receiver restarted with capacity 1: the sender's next hand-off answered from the unit's
  record, signed, and the unit settled `taken`, never 422;
- a 503 `deferred` of a verified receiver: the unit in flight, handed again at `Retry-After`, not `lost` after
  `attempts` answers, not counted as a copy when every earlier attempt of the unit was answered by that peer; a 403
  `runtime.peer_unauthenticated`: in flight, reported through `onNotice`, never `lost`;
- an attempt answered `unknown` (the scripted transport takes the unit at a receiver outside VIZ and returns no
  answer), then a 503 `deferred` of the verified peer: the next hand-off counted as a copy (one `dup` of the port's
  budget spent, and a breach beyond it); likewise after a takeover, where the run's first hand-off of a unit an
  earlier run handed is deferred by the verified peer: the next hand-off counted;
- found in review of the code: a signed 2xx over the sender's `maxBody`: no answer, handed again; a `Conversation-Key`
  with a space at its end: never sent, the unit settled `lost` after its tries, reported, and one with a space inside
  sent as it is and taken; a store id with a space at its end: `serveDurable` does not start; a `retry_in` beyond the
  longest timer: handed again no earlier than asked; a release of an earlier hold of a unit, late: the newer hold kept;
  a 503 of a stale run of the receiver: `unknown`, no hold; on a keyed port, a bare 2xx to a hand-off made before a
  concurrent hand-off learned the peer: no answer, the peer kept, reported through `onNotice`; a verified 409, the
  peer learned by another conversation, then a 404 without fencing headers: no answer (never `lost`), reported, handed
  again and counted; under `"none"` and on a port declared `"outside"`, the same bare 2xx settles the unit `taken`,
  never handed again; in the runtime, with a scripted transport, a bare last answer after an earlier try's verified
  answer of a stale run, settled after the peer was learned: `unknown` (R3), and reported through `onNotice`; a host
  that wakes the instance from that notice, the unit handed again and taken at once: the unit reported `unknown` is the
  attempt the notice is of, never the retry;
- a party on the path that gives the peer's signed refusal of the first try to the second, which the peer took: no
  answer, never `lost`, reported, handed again and answered from the index; the `Viz-Try` of every signed request of the
  gate, of every run, in its form and no two the same; a request signed over the earlier string, or with `Viz-Try`
  missing or in another form in a string otherwise right: 403 with its reason, which the earlier form's sender cannot
  verify; and a receiver that signs over the earlier string: no answer, reported with that cause;
- the mode of a sender changed between runs, a bare 2xx given to the last: a peer learned under `"none"` binds no port
  of a run with keys or without `peerAuth`; one a verified answer names again, one learned with keys before a run under
  `"none"`, and one of a store written before the mark, do; another store learned under `"none"` in the place of one
  learned with keys does not; and a peer marked during a hand-off, by another conversation, judged as marked at its
  settlement.

**Gate `peer-handoffs`** (same file and stores), found on the code after its merge, each case run on the code before its
fix: a message id, and a `Conversation-Key`, with a character of U+0080 to U+00FF: verified and taken at the first try
(the body had been written as a string, and Node then wrote the header block in UTF-8, so no signature over such a value
verified and the unit was handed again for ever); one with a character beyond Latin-1: never sent, `lost`, the notice
naming the cause, and a unit of two messages of such an instance taken; a 503 with `Retry-After` `1.5`, `-5` or `soon`:
handed again after `retryDelay` (it had been read as a date of 2001: at once, without end), and the three forms of an
HTTP date kept; a `timeout` and a `retryDelay` over the longest timer, which had fired at once; the receiver's notice of
a 403, once per store and cause, bounded for made-up stores; the 500 `runtime.recorded_not_run` of 11.5, `unknown` and
never `lost`; the `Retry-After` of a deferred unit of several messages at a full port; a private key given for a peer
(PEM, DER, JWK or a `KeyObject`), a `Map` and an unknown field in `peerAuth`, refused with a `TypeError`; the adapter's
wake of a unit's publisher ended by an error of the store, once: armed again after `retryDelay` (the unit had waited
for the instance's next step); an `onNotice` whose promise rejects, which leaves no unhandled rejection; a private key
of a peer in the other forms `createPublicKey` reads (a `CryptoKey`, a key held by an object of a class, a PEM private
block under a `type` that names a public one, also in base64 or hex with its `encoding`, a JWK with its private part).
Its mutations bring each of these defects back.

**Gate `peer-waits`** (same file and stores), the units that wait: a unit answered `runtime.recorded_not_run` handed
once in the run, with one notice, whatever wakes its publisher (it was handed again at every `retryDelay`, each time
counted and reported); a unit an earlier run handed, refused at every try: its hand-offs at doubling waits, a step's
wake between two of them handing nothing, one notice for each such unit, and, taken in the end, its queue going on; the
waits kept through an answer that settles nothing (a 2xx of a stale run of the receiver, a connection cut), their bound,
and `retryDelay` 0; the same on a port with no peer URL; a 500 of a receiver
that failed before it read its index, given to a unit the earlier run had handed: not `lost`; an error of the store at
each entry of the run (a request's step, a settlement, a wake, a timer's step, the restart) or of the clock at a timer
or at the restart, reported, after which the units, the timers and the breaches owed are given at a later wake (rule O
of durable-proof.md 3.9); a restart whose store goes back on one instance, which serves the others, and one that meets
an error of the host, which does not start; a 403 answered before it is reported, so that a host that delivers from the
notice does not leave the request without an answer; an instance named `.` or `..`, never written, with keys or without,
with a notice; a 412 reported with the receiver's words, which name the fence, as what it did (the run stopped or, of a
stale run of the receiver, nothing); a leap second in `Retry-After`, to its instant, and an RFC 850 date over 50 years
ahead. A mutation for each.

**Gate `operator`** (same file and stores), the units that no answer settles. The operator's settlement: a unit an
earlier run handed, refused, settled `taken` at once, and `lost` only once that run has its stop record, before this
run's first commit too; the next unit handed; one log line, written before the commit; no peer learned or forgotten, no
fence raised, R4's hold in place; the assertion in the commit's trace, and counted; the next run, and every check of the
store, finding nothing wrong. Refused with nothing logged or changed: no reason, another word than the two, a unit
behind the head, the key of an entry, a log that throws, a command within an entry on the instance, a command given twice.
Refused with nothing changed, its line logged: a unit handed, under either word, or the run stopped, from the log, from `outside`,
or from the clock on a service with retention by age. A unit settled while its publisher is about to hand it (π1): not handed, the next one is. A commit
that throws, applied or not, while the attempt waits for its first turn, for its socket, for the connection, for its next try or the socket of that one, or for its answer: applied, no request after it and the answer changes nothing;
not applied, the attempt goes on and its answer settles the unit, no copy counted; a store that cannot be read, the attempt over and the unit handed again,
counted; and the next run in each case; the same of a step that settles the unit. The pause of a deferral, or before a next try, ended by the
settlement, a quarantine or a stop, with no connection opened after it. A transport told so that enters the runtime, or throws, by each thing that
ends an attempt: told once, outside the entry, each unit handed once; an instance whose name begins with another's is not told. An attempt under way: no further try,
its late answer of each kind changing nothing; one answered, held, or whose transport threw, live no more, also when a receipt had settled a part of the unit since its hand-off; an answer that comes while a command that is then refused runs, settling the unit; a check after the
commit that cannot read; a unit the transport holds; a command given from the report of the finding, or from the
hand-off itself. One finding per unit: six copies, five beyond the budget, each counted by a commit and one reported;
the same id in the next run; pending once with no `onBreach`; another unit, another finding. A unit's name: each part of a
unit of three that replies may leave, under `order none` and within a `reorder` budget, in the same run and in the next,
with one name, one finding and the command by the name first given; two units of one commit, on two ports and in two
conversations, each with its own; the name without the key in it, and with another hash than the queue's alone; two heads
given one name by a hash made to collide, the command refused with nothing logged or changed; an entry whose commits are
made again in another store, named by that store in each run. And over HTTP, one notice for a unit whose last message is taken between two rounds; a unit refused for ever and one recorded and never answered: the ids and the command in
the notice, no request of the unit after it, the next one taken. The gate `owes` plays the command with the store
throwing at each operation. A mutation for each.

**Gate `stop`** (same file and stores), Fact S (6.3): every kind of entry with a commit (a message, with and without the
first commit of the run and retention by age, and with a stop record of an earlier run that cannot be read; one to a new
instance with a key; a unit; a retry that raises the fence; a finding before any step, and one within a unit, which
commits twice; a message that finds a breach and arms timers; a timer, a timeout and a tick; a settlement, as taken, as lost and of an outcome unknown; the
count of the copies, at a wake and at the restart; the operator's command), and three with an answer and no new commit of a step (a step
refused, a retry from the index, a deferral, acknowledged or returned), the clock forward and gone back, the run stopped from each call of the host the entry makes, in
turn: nothing committed, answered or handed after the stop record, and the next run starts. The same with the store losing a
record at that call, from which an entry is taken that finds it (Q12): nothing committed, answered, handed or reported on the instance after
the breach, which is reported once; the entry ends with that breach, and with what its report threw; the restart goes on, and gives
neither. A case that finds no breach fails. The same breach let through by a callback of another instance's work is given by the restart, and
one found from the last notice of an entry ends it. The calls each entry makes
before its commit are named, so that one that is made no more, or one more, is seen.

**Gate `stderr`** (same file and stores), what the adapters write to standard error for a host with no hook: a marked value
as the key of a conversation, one as the field of a message and one as the client's message id, on keyed ports, through each
finding, each refusal of a request, a timer's step refused, an error of the store at each kind of entry, and each notice of
a hand-off: the text is written, and neither the key nor the field is in it, the message id allowed. The lateness of the
timer of a map's entry is there with its key left out, and whole in the hook of a host that has one, also when that hook throws or rejects; a store breach that a
request finds, or the restart, is written once, also when the host's clock found it there and lets it through, and not at all for a
host whose `onStoreBreach` is given it. An instance's name with a terminal's sequence, a line of its own, characters that turn the
text around and a text like an escape in it, and a message's id with some, at each place that writes: no such character in any
line, each line that names the instance read back, as the JSON string it says it is, gives its name (a double quote in it too), and the command given the name and the unit so read settles the
unit; the store's public key as it is, in its lines. The host's hooks are given the same names and ids as they are.

**Mutations**, each of which must fail the gate: the verification skipped (every signature taken); the body left out of
the signed string (or its length prefix left out); the request's string left out of the answer's; the generation left
out of it; the echo (`Viz-Fence`, `Viz-Fence-Store`) left out of it; any trusted key accepted for any store id; the
check made after the instance is read; the opt-out on by default (no `peerAuth` read as `"none"`); the sender not
signing its hand-offs; the answer's signature not verified by the sender; an answer without fencing headers on a bound
port taken as one of a receiver outside VIZ (the fake 2xx settles the unit `taken` and forgets `S`); the binding of
`peerAuth.ports` not read (the fake 2xx before the first verified answer settles the unit); the early answers (404, 405,
413) signed over the request line and headers (the replayed 413 refuses a unit the receiver would take); a unit over the
capacity deferred (503) in place of refused (the queue never moves on); the capacity checked before the response index
(the unit taken under capacity 2 refused 422 after the restart with capacity 1, and settled `lost` although taken);
and, for 11.5, a deferral of a VIZ receiver
settled `lost` after `attempts`, a 403 `runtime.peer_unauthenticated` settled `lost`, and a verified deferral that
resets the publisher's `heard` (the hand-off after an `unknown` attempt and a deferral left uncounted); and, found in
review of the code, the answer's cap at 16 MiB, a value HTTP does not carry as it is sent, `serveDurable` started with
such a store id, a release that ends any hold of its unit, a stale run's deferral taken as one, a deferral's wait cut at
the longest timer, and the binding judged only when the hand-off starts; and, in its second review, the binding at
settlement judged whatever the adapter's rule (under `"none"` or `"outside"`), judged by an earlier try's `from` in the
runtime, the last answer's verification not passed by the transport, the late rejection not reported, and Q16's count
judged by an earlier try's `from`; and, in its third review, the late rejection not reported when an earlier try's stale
answer made the outcome unknown, and the attempt reported `unknown` read after the notice (the retry a wake from it
handed and that was taken reported `unknown`); and, for the try and for how a peer was learned: `Viz-Try` left out of
`m(q)`; one value drawn per hand-off, and a count of the run's tries in its place; a request without it, or with one not
in its form, taken; a learned peer that binds whatever its mark, at the hand-off or at the settlement; a peer with no
mark read as not binding; the mark not written under `"none"`, or not with keys; an answer under `"none"` that marks a
store the port had learned already; and another store learned in a peer's place that keeps its mark.

### 11.8 Milestone, and what goes into durable-proof.md

Built with milestone **M4c** of durable-proof.md (section 9), its part on authenticated peers, after M4b-2 and before
item 9's M3 (where 8.6's VIZ callers of rr ports first send fencing headers to an rr port): the option `peerAuth`, the
signed strings, the receiver's check and its code, the signed answers (the early ones unsigned, with no fencing header),
the sender's signing and verifying, the bound ports (`ports`, and those learned) on which an answer that does not verify
settles nothing, the rule of 11.5, the gate `peer-auth` and its mutations; about 250 lines and tests. The CHANGELOG
entry of the build marks the default as a breaking change. Into durable-proof.md: the ledger rows PK, EU and PD and the
receivers' row (1.3, as 11.3), the VIZ peer of 4.7 and decision Q16 read as one whose headers verified, PUBLISH's line 6
(3.5) with 11.5, and M4c (section 9). The cases and mutations of 11.7 on an aged port's capacity (the 422 a VIZ sender
settles as a refusal, its queue going on; the unit taken under capacity 2, its answer lost, answered from its record
after a restart with capacity 1 and settled `taken`; a unit over the capacity deferred in place of refused; the capacity
checked before the response index) are built with M4c's retention by age, in its gate `retention`.

### 11.9 Decisions

**Decided by the owner (2026-12-21):** OI-13 (a) as this section states it: an Ed25519 signature (`node:crypto`, no
dependency) in a header (`Viz-Signature`) over a canonical string (the method, the path, the four fencing headers,
`Message-Id` and `Idempotency-Key`, `Conversation-Key`, the body); the configuration `peerAuth: { key,
peers: { [storeId]: publicKey } }`, binding each store id to its key; the check in `serveDurable` after the body is read
and before anything of the instance is read (before `fieldsOf` and `receive`), refused with 403 and the new code
`runtime.peer_unauthenticated`; by default, when no keys are configured, fencing headers refused, and only an explicit
`peerAuth: "none"` keeping the old behavior, with a notice at the start (a breaking change); answers that carry fencing
headers signed too, and verified by the sender before it raises a fence or learns a peer (Q16); a replayed signed
request a network copy, handled by idempotency and Theorem 1''s copy monitor, with no nonce or timestamp (Lemma AR); the
named assumptions PK (private keys are secret) and EU (Ed25519 is unforgeable).

**Decided under the owner's standing approval (2026-12-21):** a 503 `deferred` and a 403
`runtime.peer_unauthenticated` from a VIZ receiver keep the unit in flight, never settled `lost`; the publisher waits
for `Retry-After` on a deferral and reports a 403 (11.5, checked against refusal-policy.md's `wait`). Found in review
and decided under the same approval (2026-12-21): such an answer exempts the next hand-off from the count of Q16 only
under 4.7's one rule (every earlier attempt of the unit handed by this run and answered with the verified headers of one
VIZ store, the learned peer where there is one, the publisher's `heard`), never by itself; an earlier `unknown`
attempt, or one of an earlier run, keeps the unit's later hand-offs counted (11.5, with its gate case and mutation in
11.7). And the choices this section makes where the decisions are silent, each reported for the owner's veto: the
store id and public key written in a notice at the start; the strings' first lines `viz-request-1` (`viz-request-2`
since the fifth list below) and `viz-answer-1`,
absent headers written `-` and present ones `+value`, and the answer's string carrying the request's string itself
(with `Retry-After` and `Idempotent-Replayed` signed); a `Viz-Signature` with no fencing header refused with 400; an
answer with fencing headers that does not verify taken as no answer (`unknown`); the sender sending its fencing
headers in every mode; a 403 reported through `onNotice`, and its unit handed again after `retryDelay`; PK also
covering the binding of `peers`.

**Decided under the owner's standing approval (2026-12-21), two conflicts found in review of this design:** (1) the
signed strings carry the bodies' bytes themselves, length-prefixed, in place of their SHA-256, and an answer's string
carries the request's string `m(q)` itself in place of its digest (11.2), so no hash function is assumed and EU is
Ed25519's unforgeability alone; the choice of `m(q)` over the request's signature, where the decision left either
open, is this section's, reported for the owner's veto (it binds the answer to the request with EU alone, where the
signature would also need that no signature verifies for two strings); (2) RR5 stays, so the retention by age of
item9-proof.md's OI-12 is allowed on `dedup` ports and refused only on `requires` ports, covering there the 0.1
instance's `seen`, its `dedup` records and the response index (durable-proof.md Q10 amended, 3.2 and L9a), the option
internal to the durable runtime until item 9's M3 turns it on together with its expiry check.

**Found in the second review of this design and decided under the owner's standing approval (2026-12-21)**, (3) to
(5), each checked against a concrete run and reported for the owner's veto: (3) the answers sent before the body is
read whole (404, 405, 413 over `maxBody`) cannot be signed over `m(q)`, which holds the whole body: with keys they carry
no fencing header and no signature, and a sender takes them as it takes any answer without fencing headers (11.2,
11.6); a signature over the request line and headers alone was not taken, since a party could obtain a signed 413 for
the headers of a real hand-off and return it to that hand-off, which the receiver would have taken (11.2); (4) a party
at the peer URL or on the path could answer a hand-off 2xx with no fencing header and have the unit settled `taken`,
the learned peer forgotten, although the VIZ receiver never got it (`transport` in `serveDurable` takes every 2xx as
`taken`): a port is now **bound** when `peerAuth.ports` names its store (from the start, before any answer) or when
the instance has learned its VIZ peer from a verified answer (`peers` of the payload, across restarts), and on a bound
port every answer that does not verify, one without fencing headers included, is no answer (`unknown`), settling and
forgetting nothing (Lemma AP (c)); `"outside"` in `ports` declares a port's receiver outside VIZ; on an unbound port the
assumption PD is named (11.3), the URL the operator's and `https:` against a party on the path; (5) a unit with more
ids than an aged port's capacity, deferred for ever as written, is refused (422 `runtime.unit_over_capacity`, a new
code; after the response index is read, for a unit none of whose ids is recorded, as amended by (6) below), which a
VIZ sender takes as a refusal, so its queue goes on (11.5, 11.6; durable-proof.md 3.7 and L9a (ii)); refusing the
option for a capacity below the largest unit was not taken, since the unit's size is the sending program's, which the
receiver cannot see. Each with its gate case and mutation (11.7).

**Found in the third review of this design and decided under the owner's standing approval (2026-12-21)**, checked
against a concrete run and reported for the owner's veto: (6) the 422 of (5), checked before the instance was read,
refused a retry of a unit the receiver had taken (capacity 2, a unit of two messages committed, its answer lost and
the sender's attempt `unknown`; a restart with capacity 1: the retry refused 422 before its retained success was read,
and the sender, taking a 4xx as a proof that the unit was not taken, settles `lost` a unit that was taken). The
capacity is now applied after the response index is read (11.6): a request any of whose ids is recorded is answered
from its record, or reported as a breach when only some of a unit's ids are in the index (durable-proof.md 3.7's unit
rule) or an id is in `seen` with no entry (Q10), whatever the capacity; the 422 is given only to a unit none of whose
ids is recorded, and after the deferral at a reading at most `B + E`, so that a unit an earlier run took and dropped
before a restart that lowered the capacity and raised `E` is deferred, not refused (durable-proof.md 3.7, L9a (i) to
(iii)). Its gate case and mutation in 11.7 and in the gate `retention` (durable-proof.md section 9).

**Found in review of the code and decided under the owner's standing approval (2026-12-21)**, each reproduced by a gate
case on the code before its fix and reported for the owner's veto: (7) the sender keeps an answer's body up to its own
`maxBody` (it kept up to 16 MiB per hand-off in flight); (8) a signed value that HTTP does not carry as it is is never
sent: refused, not normalized, since a `Conversation-Key` trimmed by the sender would merge two conversations; a store
id that does not travel as it is stops `serveDurable` at its start; (9) the binding of a port is judged again when the
answer is settled (11.2); (10) a deferral of a stale run of the receiver is `unknown` (R3), a deferral's wait is never
cut at the longest timer, and a release ends only its own hold (11.5).

**Found in the second review of the code and decided under the owner's standing approval (2026-12-21)**, each reproduced
by a gate case on the code before its fix and reported for the owner's veto: (11) the binding at settlement of (9)
follows the adapter's rule, which the adapter gives the runtime: it applies only where a learned peer binds the port,
never under `"none"` or on a port declared `"outside"`, where a bare 2xx stays the receiver's answer (it had made such a
unit `unknown`, and handed it again after it was taken); (12) it judges the answer that decides the hand-off by that
answer's own headers, with `lost` the last try's, which the transport passes, not by `from`, the last verified answer of
the tries (a verified 409, then the peer learned, then a 404 without fencing headers had settled the unit `lost`); R3's
check of the earlier tries is unchanged, and Q16 judges the attempt by the same answer (the next hand-off counted); (13)
an answer it rejects is reported through `onNotice`, as the transport reports the same answer on a port bound before
the hand-off (11.2).

**Found on the merged code (2026-12-22), reported for the owner's veto**, each reproduced on the code before its fix and
with its case in the gate `peer-handoffs` (11.7): (14) the 500 `runtime.recorded_not_run`, a new code, `unknown` at a
VIZ sender (11.5); (15) a `Retry-After` in no form HTTP gives it waited as `retryDelay`, and a deferred unit of several
messages given its deferral's `Retry-After` (11.5); (16) the receiver's notice of a 403, bounded (11.2); (17) `peerAuth`,
its `peers` and its `ports` plain objects with no other field, and no private key taken for a peer (11.2); (18) a value
beyond Latin-1 refused as any value HTTP does not carry as it is, not encoded: a peer outside VIZ, or an earlier VIZ
receiver, would read an encoded id or key as another one. In the text only: the reach of a learned binding (Lemma AP
(c)), the premise on fences taken before the keys (11.4), and the headers `m(q)` must hold before item 9's M3 (11.2).

**Found on the merged code (2026-12-22), second list, reported for the owner's veto**, each reproduced on the code
before its fix and with its case in the gate `peer-waits` or `peer-handoffs` (11.7): (19) a unit answered
`runtime.recorded_not_run` held for the rest of the run, not handed at every `retryDelay` (11.5); (20) the doubling
waits of a unit whose refusal does not settle it, and their one notice (11.5; Lemma U stays: waiting over losing);
(21) the 403 written before it is reported, and a 412 reported with the fence it names; (22) an instance named by a
dot segment never sent (11.2); (23) the other forms of a private key given for a peer refused; (24) a wake armed after
an error of the store at any entry, not only at a wake.

**Third list (2026-12-22)**, reported in the same way: (25) what an error of the store or of the clock kept from the
host given at a later entry, whatever entry it cut, as one rule (rule O of durable-proof.md 3.9), and an adapter that
serves when only the recovery of one instance failed after every check of the restart passed, a store breach found
there quarantining that instance only (Q12); (26) the notice of a 412
given by the runtime once it has judged the answer, so that one of a stale run no longer says the run stops, and also
when the stop record cannot be written; (27) the
waits of 11.5 kept through a 2xx that settles nothing, and growing from 1 ms with `retryDelay` 0; (28) a private key
given for a peer as encoded PEM refused.

**Fourth item (2026-12-23)**, reported in the same way: (29) PA-4, the wakes of units with no known outcome, closed.
Each such attempt asked for a wake of its own, and a wake hands the unit of every queue: a step taken in an outage, or a
second queue, added wakes that went on by themselves while the receiver was away (with `retryDelay` 200 ms, ten messages
taken in an outage made about 26 hand-offs a second of one unit in place of 5, each counted against the port's `dup`
budget). Of its two solutions, one wake per instance or one per queue, the second is built (11.5): it alone keeps the
pause after each attempt.

**Fifth list (2026-12-23)**, reported in the same way, each reproduced on the code before its fix and with its case in
the gate `peer-auth`: (30) PA-1, a signed refusal of one try given to a later one, closed: `Viz-Try` in `m(q)`, which so
has the first line `viz-request-2` (11.2), the assumptions NT and NR (11.3) and Lemma AT. Not taken: a receiver that
commits each refusal by id and try and refuses those bytes from then on (a commit per refusal, in place of NR), and a
sender that never settles `lost` on a refusal when it has keys (a queue whose receiver refuses its head unit would
wait). The decision above that a replayed request is a network copy, with no nonce the receiver checks, stands. (31)
PA-2, a peer learned without keys that bound the port after the switch to keys, closed: the payload says how each peer
was learned, and one learned without keys binds nothing (11.2). Decision (4) stands for the peers learned from a
verified answer. Not taken: a learned peer that binds only while its store is in `peerAuth.peers` (a store removed from
`peers` would unbind its port, against (4)), and the operator's `"outside"` alone, which exists only with keys. A
choice where the recommendation was silent: a peer of a store written before the mark binds (waiting over losing, as
Lemma U).

**Sixth list (2026-12-23)**, reported in the same way: (32) PA-3 (a), the operator's settlement of one unit
(`DurableRuntime.settleUnit`, 11.5), on the new assumption OU of the ledger. Choices where the recommendation was
silent: `lost` is refused while an earlier run without a stop record may still hand the unit (O3 as decided: the
operator writes that record first, OL), and `taken` is not; an attempt under way is ended by the command, and said in
its log line, since a receiver that never answers has nearly always one under way; the command settles only the unit at
the head, by its name, which its commit and its queue make (not by its message ids, which a replay's copy has too, nor by
the key of an entry, which a lazy receipt may settle). (33) PA-3 (b), one finding per unit for its copies beyond the budget (11.5). Not
taken: a finding whose text is written again with the new count at each later one (a report made twice under one id
would say two things). (34) The conversation is in a unit's name as a hash with the store's id, not as its key: the name
goes to standard error where the host has no hook. Not taken: a random name stored with the entry, which would change the
form of the store and give the entries already stored none. (35) The stop flag is tested at a commit too (Fact S, 6.3), and so is
the quarantine (Q12, 3.4 of durable-proof.md). (36) A line of standard error with a control character is written as the text of a
JSON string, and says so (11.5). Not taken: such a name refused at the request, which would refuse an instance that exists.

### 11.10 Open items

- **PA-3, a unit refused for ever, or recorded and never answered, holds its queue until the operator acts.** Lemma U
  chooses waiting over losing, and the operator is told once per unit in a run (11.5). (a) and (b) are built (11.5, "The
  operator's settlement" and "One finding per unit"): the operator can end the wait of one unit by an assertion, and the
  copies of one unit beyond the budget are one finding in a run. What stays open is the wait where no operator acts.
  Solution: (c) a receiver's answer that proves whether the unit was taken by any run of its store (an entry kept beyond
  the horizon, a hash per unit), which ends the wait with no operator where every receiver is VIZ's. Recommended: (c)
  with retention by age, which keeps the ids long enough.
