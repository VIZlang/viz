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

This document gives the mechanism exactly (section 2), what the store interface must offer and the assumptions it
adds (section 3), how VIZ's engine realizes it on one node (section 4), the proofs (section 5), the residual window
(section 6), the costs (section 7), and the bounded check `packages/vizlang/test/durable-op6.ts` (`npm run
test:durable-op6 --workspace vizlang`, not part of `npm test`; section 8). Section and lemma numbers without a
document name are durable-proof.md's; P5, P4', F1 to F3, FM1 to FM4, RD1 and RD2 are durable-p5.md's. **Status:
accepted by the owner as reviewed (2026-12-17, durable-proof.md milestone M1). It implements the owner's decision Q2 of roadmap-1.0.md; four points of detail that the decision
does not settle are listed in section 10, with the owner's decisions O1 to O4.**

**Result.**
- **The mechanism has five rules** (section 2). R1: a commit applies only if both its version and its generation are
  the store's, in one atomic step, and a restart fences the store with its generation (`fence(h)`). R2: every check
  reads the store's generation and is **fenced** when it is above the executor's (K6); a fenced executor stops, as if
  it had crashed, and reports no breach. R3: the receivers VIZ controls keep, per sending store, the highest
  generation they have taken, and refuse a lower one; a VIZ sender echoes the generation it holds in its requests.
  R4: the first commit of a run **holds** every record a run of a lower generation may still act on, and a held
  record is not released until its receiver has shown that it refuses the lower generations. R5: a run fences before
  it reads.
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
- **P4 holds for any number of executors, pauses and crashes, and any number of faulty commits that respect SA2g**,
  except in two named windows (Theorem P4F, section 5.4): **W-ext**, an HTTP response that a run gives to a client
  outside VIZ after its last check read the store's generation and after a higher generation fenced the store, and
  **W-peer**, the same for a hand-off to a peer outside VIZ that does not honor the generation (EF, named). OP-6 is
  closed in these terms (section 5.6).
- **A pause is a delay** (Lemma D, section 5.5): on an honest store, with fencing, no check reports a breach whatever
  the executors, their pauses and their takeovers. Before fencing, a second executor was a breach (K0).
- **P5, D1, Theorems 1, 1' and 2** keep their statements; Theorem 1' gains the case of several executors, and
  Theorem 2 treats a fenced check as a crash (section 5.7).
- **The bounded check** confirms it (section 8): with the five rules, no miss, no rollback, no orphan and no breach
  without a fault, with two executors at once and any pause between any two actions; every rule removed brings back a
  failure (R3, R4: a miss of OP-6; R1: a miss and breaches; R2, R5: breaches on an honest store); a client outside VIZ
  gives misses inside W-ext only; and a faulty store that applies a commit of a fenced generation (SA2g broken) gives a
  miss.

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
them, or the record they act on is kept until every receiver that could take them refuses them.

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
  sending store's id when the request carried one (`Viz-Store`, below).
- **The manifest** (2.2 of durable-proof.md): a key of `live` may carry a **hold** `held: h`, the generation of the
  run that holds it. Like `acknowledged`, it is a field of the manifest, not of the record: setting or lifting it
  changes no record and no hash.
- **The payload** (3.2): `fence`, a map from a store's id to the highest generation of that store that this instance
  has taken, as a receiver of its messages or as a sender taking its answers. It is committed with the step or the
  settlement that takes the message or the answer.
- **The wire** (the HTTP adapter): every hand-off and every answer carries `Viz-Store` (the sending store's id) and
  `Viz-Generation` (the generation of the run that hands or answers, not of the run that committed: an outbox entry
  is handed with the handing run's generation); every request from a VIZ sender also carries `Viz-Fence`, the
  generation of the receiving store that the sending instance holds in `fence` (its **echo**). The store id is drawn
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
memory; lost if it crashes first). A fenced check is not a store breach: it quarantines nothing. In every proof below,
a fenced check is a crash of its executor at that point. A check that finds `F` below `g(E)` reports a breach (the
store lost the fence: SA3).

**R3 (receivers, D-FEN-2).** A VIZ instance that receives a message of store `S` at generation `g` refuses it if `g`
is below `fence[S]` (it answers with a refusal, takes no step and changes nothing); otherwise the step that takes it
(or discards or replays it as a copy) sets `fence[S]` to `g` in its commit, atomically with the step. A VIZ sender
that receives an answer of store `S` at generation `g` treats it as no answer if `g` is below `fence[S]` (it keeps
waiting or retries); otherwise the settlement commit that takes the answer sets `fence[S]`. A VIZ sender's requests
carry `Viz-Fence` (2.2). Since `fence[S]` only grows and is in the receiver's store, a receiver once fenced for `S` at
`h` stays fenced (P5 for the receiver's own instance).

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
  its receiver answered as taken or as a copy (that answer is the receiver's commit with `fence` at least that
  generation);
- for a commit record: a step that takes a request from its sender's store whose echo `Viz-Fence` is at least the
  hold's generation (the sender has taken an answer of that generation, so it refuses lower ones).

A held unit is never settled `lost`: when the transport gives up on it, the publisher keeps handing it (a delay in
the model) until its receiver answers. The restart's marks of 3.4 (`pending` to `acknowledged`) are kept as they are;
a hold only delays the release they lead to.

**R5 (fence first).** RESTART becomes:

```
RESTART (fenced)
  1  take a generation h: LOCK-h, exclusive link, second listing (section 7; Lemma G0)
  2  fence(h); if the result is fenced, stop          R5: before any read
  3  open the engine (recovery, section 4.4: up to the seals)
  4  X := list(); for each x in X: CHECK(x, read(x)), K6 included (K0 is skipped); a breach quarantines x
  5  for each healthy x: as before (3.6); the first commit on x holds (R4) and marks (3.4)
  6  accept inputs
```

### 2.4 The algorithm, changed

- **STEP** (3.3): lines 2, 8 and 11 check K6 as well; line 6 adds the holds of R4 to `live(S')` on a commit computed
  from a lower generation's state record, and lifts the holds that the step's input lifts (its sender's echo); line 7 is
  `commit(x, v, g(E), T)`, and a result `fenced` stops the executor as a crash at χ2 (the commit may have applied, 3.1):
  line 8's check, if run, is fenced too (K6), and nothing of the step is sent; line 10's answer carries `Viz-Store` and
  `Viz-Generation`.
- **PUBLISH** (3.5): line 4 carries `Viz-Store` and `Viz-Generation`; line 6: a held unit is never settled `lost`,
  and an answer that refuses the generation stops the executor (the receiver holds a higher one of this store, so
  this run is fenced); line 7's settlement commit lifts the unit's hold.
- **The retry** (3.7): its check includes K6; its answer carries the two headers.
- **Receiving** (every step that takes a message, every settlement that takes an answer): R3.

### 2.5 Why R4, and not only R1 to R3

R1 stops a fenced run's commits from applying after the fence, and R2 its checks from passing. Neither stops an effect
that a run decided before the fence: a run passes its check, is paused for any length of time, and sends. R3 refuses
that effect only at a receiver that has already taken a higher generation of the store. A receiver that has not yet
heard from the new run takes it. So the new run must not release a record while a receiver that could still take a late
effect on it has not been fenced: it holds the record until the receiver shows it is fenced, which is what R4's two
lifts observe. For a hand-off this costs nothing in the usual case: the new run hands the unit again anyway (a head unit
"may have been handed", 3.6), and the receiver's answer both fences it and settles the unit. For an input, it costs one
round trip of the sender: its next request, carrying its echo.

The bounded check finds the miss of section 1 without R4, and a miss without R3 (the new run hands a unit, settles and
deletes it, and the paused run's hand-off of the same unit is then taken).

### 2.6 What VIZ does not control

- **A client outside VIZ** (an HTTP client that sends no `Viz-Fence`): it takes every answer. Its records are not held
  (they could never be lifted: the hold would keep them forever), so the restart releases them as before (3.4). A
  late answer to it is the window **W-ext** (section 6).
- **A peer outside VIZ** that receives hand-offs: VIZ cannot make it refuse a stale generation. **EF (named, like EA4
  and EA5):** a peer outside VIZ keeps the highest `Viz-Generation` it has taken per `Viz-Store` and refuses a lower
  one, and its answer to a hand-off means it has recorded it. A peer that honors EF is a fenced receiver; for one that
  does not, a late hand-off is the window **W-peer** (section 6). The roadmap's D-FEN-2 names this assumption.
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
  the previous one); only that run appends to it. No run ever appends to, truncates or renames a segment it did not
  create.
- **Base pointers by exclusive link.** `CURRENT`, which a rename replaces, becomes `BASE-M`, created by an exclusive
  link and never renamed; recovery starts from the snapshot of the highest `M` for which `BASE-M` exists. A late
  `BASE-M` of a paused run, lower than one already there, is ignored.
- **Lock files** as in section 7 (generation allocation only).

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
before `t`, which only compaction does, after deleting `log-n` first (deletions are in increasing order, 4.5), so
`log-n` had no name at the `fstat` after `t` and its link count was 0 (FS2): a contradiction. (b) The valid part is the
part the seal names, which is what the read returned whole (4.2); if `log-n` was deleted, a later run's compaction
deleted it after its snapshot of the valid log (4.5), which holds the frame in the first case only. ∎

This is the difference from the per-commit `stat` of `LOCK-(g+1)` in section 7, which "narrows the window but cannot
close it". That check guarded nothing that a later run reads: a commit appended after it was still taken by recovery,
and an effect sent after it was not guarded at all. Here the check follows the act it validates, and the fence is
created before the read that fixes the seal, so the two orders cannot both miss each other (a writer that appends
then checks, a fencer that creates then reads). The check gates only what follows it: the answer `ok` of the commit,
and the effects after a passing check. An effect sent after a passing check and a pause is the case R3 and R4 cover,
and W-ext and W-peer are what is left.

**Lemma E3 (the engine realizes 3.1).** Linearize `fence(h)` at the fencing run's read of `log-n` (the read that fixes
the seal), a commit at its append, and a check at its `stat`. Then: a commit is applied (its frame lies in a valid part)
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
its valid part. In addition: a `COMMIT` frame must carry its segment's `SEG` generation (otherwise: damage, stop and
report); the version check of every `COMMIT` stays; "a `COMMIT` with the nonce of a run older than the last `OPEN` is a
second writer" is replaced by the seal (such a frame is beyond a seal, hence void). Recovery truncates nothing: the
torn tail of the last segment is classified as in 6.5 (the side file, the quarantine of a whole frame that fails, the
rules of OP-7), and the fencing run's `SEAL` puts it outside the valid part. Step 4 of 6.5 (the `OPEN` frame) is the
fence of 4.2.

### 4.5 Compaction

The writer of `log-n` compacts by: rolling first (creating `log-(n+1)` with its own generation and the length of
`log-n`, exclusively: if `log-(n+1)` exists, the run is fenced and stops); writing the snapshot of the store as of the
end of `log-n` under a name of its own; creating `BASE-n` by an exclusive link; then deleting the segments up to `n`,
in increasing order. A paused compaction can do no harm: its snapshot holds only frames of valid parts (everything up
to `n` was sealed by its own roll, before any later fence), a late `BASE-n` below an existing one is ignored, and
deleting segments that the highest base covers removes nothing a later run needs (a recovery reading them at that
moment fails and starts again: a delay).

### 4.6 What the engine assumes

- **FS1.** On one node's local file system, `link`, `readdir`, `stat`, `fstat`, an append and a read each take
  effect at one instant between call and return, and a read returns every byte of every write that returned before it
  began. Named, as section 6.8 names the platform facts; network file systems stay unsupported.
- **FS2.** `fstat` of an open file reports a link count of 0 once its last name is removed. True on POSIX file
  systems; on Windows, libuv reports `NumberOfLinks`, and whether a file deleted while open reads 0 there must be
  confirmed in M5 (with the other items of 6.8).
- **FS3.** `fsync` of a file makes its content durable, and `fsync` of its directory makes its directory entry
  durable, against a crash of the process or of the system and a power loss. The assumption SA3 already rests on for
  commits (durable-proof.md 6.4, the ledger's SA3 row); here it makes the fence durable (4.2). On Windows a directory
  cannot be `fsync`ed from Node.js, so the new segment's entry rests there on the assumption of 6.8, to be confirmed
  in M5 like FS2.

The rules of 4.1 to 4.5 are part of EO (6.7): argued here, gated in 0.2 by G4 and G8 extended with a paused writer at
every file operation (section 9), and proved in 0.4 with N4.

## 5. The proofs

### 5.1 The model of the proof

FM1 to FM4 and NU of durable-p5.md, with the operations of 3.1; the faulty store of FM2 respects SA2g (no operation of
a commit of generation `g` applies while `F > g`), and the fence is honest (SA3, SA4). The runtime is honest in the
sense of RD1 and RD2, with R1 to R5. Executors act at once in any number, each may pause for any time between any two
of its actions, and crash anywhere. Receivers of hand-offs and answers are VIZ instances (R3), peers under EF, or, for
W-ext, clients outside VIZ.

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

**G5 (a lift fences the receiver).** If a hold of `k` at generation `h` is lifted by a commit `ℓ`, then `k`'s receiver
was fenced for the store at a generation `≥ h` before `ℓ` was computed. Proof: by R4, `ℓ` is a settlement whose
hand-off the receiver answered after its commit set `fence ≥ h` (R3, or EF), or a step that took a request whose echo is
`≥ h`, which the sender sent after its settlement commit set `fence ≥ h` (R3). In both, the receiver's own store holds
`fence ≥ h` from then on (P5 for the receiver's instance: no rollback). ∎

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
  `live(d)`; since `live(c)` releases it, a commit `ℓ` with `d ⪯ ℓ ⪯ c` lifted the hold. By G5 the receiver was
  fenced at `≥ h > g` before `ℓ` was computed, hence before `ρ` (which reads `c` or a descendant). The receiver took
  `ε`, of generation `g`, so it took it before it was fenced, and `ε` precedes `ρ`. Contradiction.

So no such `ρ` exists. ∎

### 5.4 Theorem P4F

**Theorem P4F (P4 with fencing).** Under the model of 5.1 (FM1 to FM4 with SA2g, NU, SA3 and SA4 extended, D1, D2 and
R1 to R5), for any number of executors, pauses, crashes and faulty commits: let a check `κ` of `x` fail as a breach,
let `π` be the last pass of `x` before it, and let `ε` be an effect on `x` sent after `π` and taken by its receiver.
Then `ε`'s record is present at `κ`, and the breach names it, unless `ε` is in W-ext or W-peer (section 6).

Proof. If `ε`'s receiver can be fenced, Lemma H gives (H), and P4' gives the record present at `κ`. Otherwise `ε` is an
answer to a client outside VIZ or a hand-off to a peer outside VIZ without EF. If no fence above `ε`'s generation
precedes `ε`, then in Lemma H's proof `c` cannot have a higher generation (it would be computed by a pass after such a
fence, G1, and before `ρ`), so `g(c) = g` (G2'), and G6 gives (H) as in Lemma H's first case. If a fence above its
generation precedes `ε`, while `π_ε` preceded it (G3), `ε` is in the window. ∎

The theorem speaks of breaches: a fenced check is a crash of its executor and names nothing. The bounded check asks
more (section 8): at a fenced check too, on the store's records, every effect since the last pass is named.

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
late answers are outside the model.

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

With a receiver outside VIZ, the second and third cases remain inside W-ext, and the first inside W-peer for a peer
without EF. P4F is what the design's PO2 asks ("names every effect sent since the last check that passed"), with no
condition on the number of executors, except those two windows, which the owner's decision Q2 accepts for W-ext and
which D-FEN-2 names for peers outside VIZ.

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

## 6. The residual window

**W-ext (an HTTP response to a client outside VIZ).** An answer (the acknowledgement of STEP line 10, or the answer to
a retry, 3.7) sent by a run of generation `g` to a client that carries no `Viz-Fence`, such that the check before it
read `F = g` (K6) and a fence above `g` happened before the answer left. Its length is the time from the `stat` of that
check (STEP line 8, or the retry's check) to the last byte of the response: no store operation lies between them, only
the computation of the response and its write. With unbounded pauses it is unbounded in time, but it needs a pause
exactly there. For the answer to be missed by a breach, a later run must also, inside the window: fence, restart, take
`R` inputs on the port (the record leaves the response index), commit the deletion of the record, and then a breach must
occur whose last passing check precedes the answer. What remains visible: the answer's commit is on the chain (P5 (c));
the older run's next check is fenced and reports the answer in its notice, unless it crashes first.

**W-peer (a hand-off to a peer outside VIZ without EF).** The same, for a hand-off, including each retry of the
transport: from the `stat` of the check before it (PUBLISH line 1, or, recommended, a K6 re-read before each retry of
the transport) to the request leaving. A miss further needs a later run to hand the unit, have it answered, settle and
delete it, and a breach whose last pass precedes the late hand-off. Under EF it is closed.

Nothing in VIZ can close W-ext: the client takes the answer on its own connection, and only the client could refuse it.
A client that follows the protocol of a VIZ sender (sends `Viz-Fence`, refuses a lower `Viz-Generation`) is a fenced
receiver, and its records are held.

## 7. Costs

- Per frame: the generation, a few bytes; per segment, one `SEG` frame; per fence, one `SEAL` frame.
- Per commit: the two calls of 4.3 replace the `fstat` and the `stat` of step 5 (one call more).
- Per check: the same two calls (a few microseconds), for K6.
- Per message and answer: two headers; per request of a VIZ sender, one more.
- Per instance: the map `fence`, one entry per peer store.
- Per manifest: a hold per key, after a takeover only, until its lift. A record whose VIZ sender never sends again
  stays held: at most the unreleased records of one instance at one takeover, each kept until its sender returns or an
  operator releases it (section 10, decision O2).
- Per restart: one exclusive creation, one read and `fdatasync` of the previous segment (which recovery reads anyway),
  one `SEAL`, and the `fsync` of the new segment and of the directory (4.2).
- Liveness: a held unit whose receiver is unreachable is never settled `lost`; its queue waits (decision O3).

## 8. The bounded check

`packages/vizlang/test/durable-op6.ts` (`npm run test:durable-op6 --workspace vizlang`; not part of `npm test`) extends
the model of durable-p5.ts (store, deletion rule with D1, statuses and marks, response index, STEP, PUBLISH, the retry,
K0 to K5, crashes, the faulty store of FM2) with: a generation per run and the store's fence (R1); K6 and the fenced
stop (R2); a peer that takes hand-offs and a client that takes answers, each keeping the highest generation it took and
refusing lower ones, the client's requests carrying its echo (R3); holds and their lifts (R4); and the fence before the
restart's read (R5). Unlike durable-p5.ts, the publisher's check and its hand-off are two actions, and so are a retry's
check and its answer, so that a pause between them is explored. Executors act at once, and any action of one may come
between any two of another: every pause. An honest commit that applies may have its answer delayed past any actions
of the others: if a fence comes between, the answer is `fenced`, the commit stays applied, and the executor stops (the
first case of 3.1's `fenced`; the second is a commit of a generation below `F`, which changes nothing). The faulty
store respects SA2g unless told not to (`--any-gen`). Each rule can
be removed (`--no R1,...`); `--external` makes the client one outside VIZ, which takes every answer and sends no echo.

It checks S1 to S3 (P5) at every pass; **N** at every check that fails, as a breach or as fenced (on the store's
records: stronger than P4F, which speaks of breaches), with a miss tagged **N-W** when every effect it misses is an
answer to the client outside VIZ, sent by a fenced run after a check that read its own generation; and **B**, a breach
with no faulty commit.

Results (`npm run test:durable-op6 --workspace vizlang`, about five minutes on one core; the step kinds are
an input step and a timer step that sends one message; two executors at once, and one crash, which restarts a run with a
new generation):

| Rules | Commits | Faulty | Other | States | Time | Result |
|---|---|---|---|---|---|---|
| R1 to R5 | 4 | 0 | | 2,289,025 | 39 s | S1 to S3, N and B hold |
| R1 to R5 | 3 | 1 | | 1,971,703 | 37 s | S1 to S3, N and B hold |
| R1 to R5 | 3 | 0 | `R = 1`, a retry | 1,431,569 | 24 s | S1 to S3, N and B hold |
| R1 to R5 | 4 | 0 | a client outside VIZ | 2,481,749 | 42 s | S1 to S3 and B hold; N holds outside W-ext; 9,306 misses, every one N-W |
| R1 to R5 | 3 | 1 | SA2g broken (`--any-gen`) | 5,185,803 | 110 s | S1 to S3 hold; **N fails** (22) |
| none | 3 | 0 | | 637,225 | 12 s | S1 to S3 hold; **N fails** (2,092), **B fails** |
| without R4 | 3 | 0 | | 371,650 | 6 s | **N fails** (348) |
| without R3 | 3 | 0 | | 379,992 | 6 s | **N fails** (268) |
| without R1 | 3 | 0 | | 344,280 | 6 s | **B fails** (21,648), **N fails** (22) |
| without R2 | 3 | 0 | | 795,612 | 14 s | **B fails** |
| without R5 | 3 | 0 | | 442,815 | 8 s | **B fails** |

With `--full` (about eleven minutes in all), four more, each with R1 to R5:

| Executors | Commits | Faulty | Crashes | Other | States | Time | Result |
|---|---|---|---|---|---|---|---|
| 2 | 3 | 3 | 1 | every commit faulty | 6,833,987 | 139 s | S1 to S3, N and B hold |
| 2 | 3 | 0 | 2 | two restarts, three generations | 2,532,762 | 42 s | S1 to S3, N and B hold |
| 3 | 3 | 0 | 0 | three executors at once | 5,146,732 | 117 s | S1 to S3, N and B hold |
| 2 | 3 | 0 | 1 | all four step kinds | 4,011,956 | 65 s | S1 to S3, N and B hold |

In every run S1 to S3 hold: fencing does not touch P5, and P5 does not need it.

A trace of each failure is printed (the shortest the depth-first search meets). Without R4 it is the run of section
1. Without R3, the new run hands the
unit, has it answered, settles it and deletes it, and the paused run's hand-off of the same unit is taken after (18
actions). Without R1, a paused run's settlement lands after the new run's read, a third run reads it as settled and
deletes the unit, and the second run's hand-off is taken (20 actions). With `--any-gen`, the same happens through a
faulty store that applies the paused run's settlement after the fence, with R1 in place (22 actions): P4 needs SA2g.

What the model does not cover: one outbox entry per commit, one port, one peer and one client, at most four commits;
the engine of section 4 (it is modelled at the interface of section 3, with its realization argued in 4.3); the
publisher of one run concurrent with that run's steps (one run is one sequence of actions, as in durable-p5.ts). The
proof of section 5 has no bound; the model checks its steps.

## 9. The text put into durable-proof.md

- **Status (header), section 0 and section 11:** OP-6 closed by fencing (this document, the owner's
  decision Q2 of roadmap-1.0.md, 2026-12-16); item 1 no longer waits on OP-6 (OP-0 is closed as
  well: durable-l0.md, C4r and L0-G).
- **1.3, the ledger:** the row "one executor per instance" becomes the rows of fencing: SA2g (by construction in VIZ's
  engine, monitored by K0 of the fencing run, assumed for P4); the receivers' fence (proved for VIZ receivers, EF named
  for peers outside VIZ); W-ext (named); FS1 to FS3 (named, with EO).
- **2.3 and 2.4:** `fence`, `commit` with the generation, `F` in `read`; SA2 to SA4 extended.
- **3.3 to 3.6:** K6, the answer `fenced`, the holds (D2), the fenced RESTART.
- **4.6, "Concurrent executors"; 5.4, Theorem 2; 5.5, after P4:** as section 5.7.
- **6.2 to 6.6:** the files, frames, commit path, recovery and compaction of section 4, by reference.
- **Section 7:** the generation is the fencing token; the lock allocates generations; the `stat` of `LOCK-(g+1)` is
  dropped; recommendation 4 ("no fencing token") is reversed by the owner's decision.
- **9:** G2, G6, G8 extended; `test:durable-op6` in M3.
- **10.1, OP-6:** closed by fencing, with W-ext and W-peer named.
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

**Owner decisions (2026-12-16).** O1 to O4 are accepted as recommended: the receivers' fence keyed by the sending
store; held records kept and counted, with the operator's logged lift command; a held unit never settled `lost`; and
the engine's new file layout, gated in 0.2 and proved in 0.4.

For the reviewer: (1) check G2' against FM2 restricted by SA2g, and that nothing else lets a commit of a lower
generation follow `π_ε` on the chain; (2) check G5 for a sender that takes an answer and crashes before its
settlement commit (the answer is then not taken); (3) check Lemma E2 against the order of compaction's deletions and
the roll; (4) check that every effect of section 2.2 carries the generation of the run that sends it, not of the
commit that wrote it; (5) check R4's hold set against every record a lower run can act on (an unsettled unit: the
head only is handed, but every unsettled one is held; a record with an input: first acknowledgements and retries).
