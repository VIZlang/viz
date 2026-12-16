# Item 1, OP-5: P5, any number of faults between two checks

Open problem OP-5 of docs/design/durable-proof.md (section 10.1; P5 in section 5.3), which the owner decided must be
proved, with no fallback (Q20). This document states the fault model and P5 exactly, shows that P5 is **false for the
design as written**, gives the smallest change that makes it true (D1, one clause of the deletion rule), proves P5 for
the changed design for any number of faulty commits and any number of executors, proves P4 again under any number of
faults, and reports the bounded check, `packages/vizlang/test/durable-p5.ts` (`npm run test:durable-p5 --workspace vizlang`, not part of
`npm test`). Section and lemma numbers without a document name are durable-proof.md's. **Status: D1 approved by the
owner (2026-12-16); durable-proof.md rests on it (section 8 gives the text put into it), and OP-5 is closed.**

**Result.**
- **P5 is false as designed.** Two faulty commits of one executor, with two crashes, leave a store that the restart's
  check passes, while a message handed to a peer came from a commit that is no longer in the store's history
  (section 3). The witnesses cancel because the deletion rule lets a commit delete the commit record of the state
  record it read: a partial commit that applies only its deletions erases the whole live set of the current chain, and
  a lost update of an older commit then finds exactly its own live set in the store.
- **The change D1:** a commit never deletes the commit record of the state record it read (section 4). Its cost is one
  more commit record kept per instance, and one more key in each manifest; no write, `fsync` or check step is added.
- **With D1, P5 holds** for any number of faulty commits between two checks, of any kind and in any combination, with
  any number of crashes, with one executor or several at once (section 5, Theorem P5): every check that passes sees
  a store that correct commits of one chain produce, the chain extends the chain of every earlier check that passed
  (no rollback), and every effect sent before it came from a commit of that chain. The proof uses neither one executor
  nor K0, except that an acknowledgement must follow a check with K0 (section 5.3).
- **P4 holds under any number of faults** with one executor (section 5.4), by a shorter argument that rests on P5. With
  two executors at once, P5 still holds, but a breach can miss an effect exactly in OP-6's cases. **OP-6 is not
  closed**; it is narrowed: the effect it can miss is never an orphan, it comes from a commit on the chain (section 7).
- **The bounded check** confirms all of it (section 6): the shortest counterexample is found as designed (21 actions);
  with D1, no counterexample to P5 exists in any configuration explored, up to every commit faulty.

## 0. Notation

- An instance `x` is fixed; everything is about its records. A **commit** is a transaction the runtime submits with
  `commit(x, expect, T)`, whatever the store does with it; it is named by its commit id `c` (NU: no two commits share
  one). `T_c` holds the state record `S_c`, the new records `New_c` (the commit record `C_c` and the outbox entries of
  `c`, all with `c` in their keys), and the deletion set `K_c`.
- The **parent** `p(c)` is the commit id of the state record in the read `D_c` that `c` was computed from (`⊥` for an
  empty store). Parent links form a tree rooted at `⊥`; `a ⪯ b` says that `a` is `b` or an ancestor of `b`, and
  `chain(b)` is the path from `⊥` to `b`. `live(c)` is `S_c.man.live`; `live(⊥)` is empty.
- A **check** is CHECK of section 3.4 on a read; a **pass** is a check that passes. `r(π)` is the commit id of the
  register in the read of a check `π` (`⊥` for an empty store).
- A key `k` is **released** by `live(c)` when the deletion rule of section 3.4 lets a commit computed from a read of
  `S_c` delete it: an outbox entry marked `settled`; a commit record without an input (as designed: any; with D1: not
  `C_c`); a commit record with an input, marked `acknowledged`, whose input has left the response index of `S_c`.

## 1. The fault model

**FM1 (operations).** The store's state for `x` is a register (a state record or none) and a set of records. It
changes only by the **operations** of submitted commits: `W_c`, the register takes `S_c`; `I_c(k)`, the record `k` of
`New_c` is inserted; `D_c(k)`, the key `k ∈ K_c` is deleted. A correct commit applies all of its operations at once, at
the call, if and only if the version is `expect` (SA1, SA2), and answers accordingly.

**FM2 (faulty commits).** A faulty store may apply each operation of each submitted commit at any moment after the call
(during it, after it answered, after the process crashed and restarted), in any order and interleaved with every other
operation and read, or never; and it may answer `ok` or `conflict` whatever it applied. This contains every fault of
section 5.1, and every combination of them:
- a **lost update**: all of `T_c` applied while the version is not `expect`, at once or later;
- a **partial commit**: a strict part of `T_c` applied (none of it with `ok`, some or all of it with `conflict`);
- a commit **applied after the store answered**, in whole or in part, also after a crash of the process;
- any number of these, on commits of one run, of successive runs, or of executors acting at once, with **no bound on
  how many fall between two checks**.

P5 also holds, unchanged, when an operation may be applied more than once (a record inserted again after it was
deleted, a register set back to a state record it held before): no step of section 5 counts applications. The bounded
check covers it (`--repeat`).

**FM3 (what the store does not do).** It does nothing that no operation does: it invents no record, changes no record's
content, deletes no key that no submitted commit deletes, and sets the register to no state record that no commit
wrote. This is SA3, "the store returns the records it accepted", read against faulty commits: what it holds is the
result of operations it was asked for. A store that rolls back what it accepted to a consistent earlier state is
outside FM3 and seen by no check (section 5.7 of durable-proof.md, unchanged).

**FM4 (snapshots, SA4).** Every read sees the operations applied before it and none after: reads and operations are
totally ordered in time. "Before" and "after" below refer to that order.

**NU.** Commit ids are distinct, so a key carrying `c` is written by `c` only.

**The runtime is honest.** Every executor follows section 3: any number of runs one after another (crashes at every
point of 3.8, restarts), or several executors at once (the lock of section 7 failed). In particular:
- **RD1.** Every commit `c` is computed from a read `D_c` whose check passed (STEP lines 1 and 2; PUBLISH line 7).
  `K_c` is the set of keys released by `live(p(c))`, and `live(c)` is `live(p(c))` minus `K_c`, with the marks of the
  step, plus `New_c`.
- **RD2.** An effect `ε` on a record `k` (the acknowledgement of the input of `C_c`; the hand-off of outbox entries of
  `c`; the answer to a retry from `C_c`) is sent by an executor right after a pass `π_ε` of its own, in which `k` is
  present and not released by `live(r(π_ε))`: STEP line 8 before line 10 (with K0, `r(π_ε) = c`, and `C_c` is
  `pending` in `live(c)`); PUBLISH line 1 before line 4 (the unit is `unsettled`); the retry's check (the input is in
  the response index).

## 2. The statement

**P5.** Under FM1 to FM4 and NU, for every execution of the runtime of section 3 (any number of faulty commits, crashes
and executors), and every check `κ` of `x` that passes:
- **(a) the store is correct:** its records are exactly those that the commits of `chain(r(κ))`, applied in order as
  correct commits, leave;
- **(b) no rollback:** `r(π) ⪯ r(κ)` for every pass `π` of `x` before `κ`;
- **(c) no orphan effect:** every effect on `x` sent before `κ` belongs to a commit of `chain(r(κ))`.

Section 5.3's sentence, "a check either reports, or the store holds the records of correct commits and no effect was
sent from any other", is (a) and (c). (b) is stronger: it also excludes a rollback that no effect witnessed (section
3.2), and it is how (c) is proved.

**P4 under any number of faults.** A check that fails names every effect sent since the last pass before it
(section 5.5 of durable-proof.md), with one executor; with several at once, outside OP-6's cases.

## 3. The counterexample (as designed)

### 3.1 The run

One executor, two crashes, two faulty commits, no input needed (so the response horizon `R` plays no part). Records
are written `C1` (commit record of commit 1), `O2` (outbox entry of commit 2). Shortest found by the bounded check
(iterative deepening, section 6):

| # | Actor | Action | Register | Records |
|---|---|---|---|---|
| 1 | run 1 | restart: check passes on the empty store | none | |
| 2 | run 1 | reads, check passes; computes commit 1 from `⊥` (any step), `K = {}` | none | |
| 3 | store | answers `ok` to commit 1 and applies nothing yet (faulty) | none | |
| 4 | run 1 | crashes before its post-commit check (χ3) | none | |
| 5 | run 2 | restart: check passes (no expectation: K0 skipped) | none | |
| 6, 7 | run 2 | commit 2 from `⊥`: a timer step that sends one message; correct | 2 | C2, O2 |
| 8 | run 2 | check passes | 2 | C2, O2 |
| 9 | run 2 | publisher: check passes; **hands O2 to the transport (effect)** | 2 | C2, O2 |
| 10 | run 2 | check passes | 2 | C2, O2 |
| 11, 12 | run 2 | settlement commit 3 from 2: marks O2 `settled`, deletes C2 (no input); correct | 3 | O2, C3 |
| 13 | run 2 | check passes | 3 | O2, C3 |
| 14 | run 2 | reads 3, check passes; computes commit 4, `K = {C3, O2}` (C3: no input; O2: settled) | 3 | O2, C3 |
| 15, 16 | store | applies commit 1: inserts C1, register := S1 (a lost update, applied after its answer) | 1 | C1, O2, C3 |
| 17 | store | answers `ok` to commit 4 and applies nothing yet (faulty) | 1 | C1, O2, C3 |
| 18, 19 | store | applies commit 4's deletions only (a partial commit) | 1 | C1 |
| 20 | run 2 | crashes before its post-commit check (χ3) | 1 | C1 |
| 21 | run 3 | restart: register S1, `live(S1) = {C1}`, records `{C1}`: **check passes** | 1 | C1 |

The store now reads as if commits 2 and 3 never happened: `chain(1) = ⊥, 1`. But a peer holds O2, sent by commit 2.
No check reports anything, now or later: run 3 goes on from S1. P5 (c) fails: the model state `α` of section 4.4 no
longer holds the step that sent O2, so Theorem 1's run of the model has lost it. P5 (b) fails: the register went back
from 3 to 1 after passes on 2 and 3. Steps 15 and 16 may equally come after 18 and 19, or before step 14.

The same run with an acknowledgement instead of a hand-off (commit 2 an input step, acknowledged; commit 3 a commit
that marks C2 `acknowledged`; commit 4 deletes C2 once its input has left the response index) leaves an acknowledged
input whose step is gone. It takes `R` more inputs on the port before commit 4, so it is longer with a larger horizon,
but it exists for every `R`.

### 3.2 Why the witnesses cancel

Commit 1 alone leaves a witness (P2, case A): the chain's records C3 and O2 are extra. Commit 4 alone leaves one (P2,
case C): C3 and O2 are missing from `live(S3)`, which is still the register. Together, commit 4's deletions remove
exactly commit 1's extra records, and commit 1's register write replaces the register whose records commit 4 removed.
Commit 4 could delete the whole live set of the current chain because the deletion rule releases the commit record
of the state record a commit reads (C3, "the new commit's own record takes its place"): a partial commit that applies
its deletions and not its own record then leaves no record of the chain at all. Every other key of a live set can be
released too (settled entries, acknowledged inputs out of the horizon), so no kind of record is a safe witness unless
one is protected.

Without an effect, three commits suffice for a rollback (commit 1 as above; commit 2 a timer step without a message;
commit 3 from 2 deleting C2, partial; restart): P5 (b) fails, (a) and (c) hold. Theorem 2 (one fault between two checks)
is not contradicted: both runs need two faulty commits with no pass between them that sees the result of only one.

### 3.3 What it needs

One executor (section 7's lock holds), two crashes, and a store that applies a commit after it answered it and after a
restart (FM2). VIZ's engine applies a commit before it answers (6.4), so on it the run needs a fault that EO's gates
exclude; Q20 asks for P5 without that assumption. The crashes are what skip the two post-commit checks (χ3) that would
see each fault alone; a second executor at once could stand in for them, which the bounded check does not explore at
four commits (section 6).

## 4. The change D1, and its cost

**D1. A commit never deletes the commit record of the state record it read.** In the deletion rule of section 3.4, the
second released kind becomes: a commit record without an input, **other than the commit record of the state record the
commit read**. That record is released by the next commit, one commit later than the design releases it. No other
part of the algorithm, the check or the store changes; K0 to K5 are unchanged.

**Why D1 is enough** (section 5 proves it): with D1, the commit record of the state record a check passed on can be
deleted only by a commit computed from a read of a strictly later state record of the same chain. That read passed a
check of its own, which came after the first one (by induction on the passes, section 5.2). So the record stays
until a later pass, and a check that passes must find it in the live set of its register, which therefore descends
from the first pass's register. A lost update of an older commit, or any combination of partial commits, can no
longer produce a store that passes on a register off that chain.

**Cost.**
- One more commit record per instance in the store, the commit record of the previous state record, when it has no
  input (a record with an input is kept until it is acknowledged and leaves the response horizon anyway, and is never
  released by the commit that reads it: its mark comes from a later commit). Its size is one commit record: the kind,
  the trace entry, the response (empty without an input), `hprev`, `hstate`.
- One more key, with its SHA-256, in every manifest's `live`, and one more record read and hashed by each check.
- The deletion is postponed by one commit: no extra write, no extra `fsync`, no extra operation in `commit`.
- Compaction (6.6) keeps one more record per instance in a snapshot.

**What was considered and is not needed.**
- **Checking `hprev`.** The replaced state record is gone once replaced (5.6), so no check can verify the chain of
  hashes from the store alone; and the cancellation above leaves a consistent `hprev` anyway (S1's predecessor is `⊥`).
- **A monotone sequence per instance** in a register of its own: a lost update overwrites it with its own, older,
  value; in a record per version, it must be deleted some day, by the rule that D1 restricts.
- **Never deleting**, or write-once keys only: unbounded growth. Records are already insert-only (2.1).
- **K0 at restart** (a durable expectation): it needs a second store whose own faults would need the same proof.
- **Chaining the hashes of every key set** in the manifest: the manifest is the register, which the lost update
  replaces whole; a chain in it certifies its own past, not the store's present.

D1 is the smallest: it keeps exactly one record more than the design, and section 3.2 shows that keeping none of the
current chain's records lets the witnesses cancel.

## 5. The proof (with D1)

### 5.1 Three facts of the runtime

**F1 (lineage).** Every key of `live(c)` carries the id of a commit `⪯ c`. Proof: `live(c) ⊆ live(p(c)) ∪ New_c` (RD1),
the keys of `New_c` carry `c`, and induction along `chain(c)`. ∎ So if `C_a ∈ live(c)` then `a ⪯ c` (NU: only `a`
writes a key carrying `a`).

**F2 (the head record).** `C_c ∈ live(c)` (K4), and by D1, `C_{p(c)} ∉ K_c`.

**F3 (release is monotone).** If `k` is released by `live(a)` and `a ⪯ b`, then `k` is released by `live(b)` or
`k ∉ live(b)`. Proof: along a chain, a status only moves `pending` to `acknowledged` and `unsettled` to `settled`
(marks are never undone, 3.3 and 3.5); the response index only takes later inputs, so an input that left it never
returns; a commit record without an input that is not the head of `a` is not the head of any descendant of `a`
(descendants carry their own ids); and a key that left a live set never returns to a descendant's (only new keys are
added, F1). ∎

### 5.2 Theorem P5 (b), no rollback

**Theorem.** For any two passes `π1` before `π2` of `x`: `r(π1) ⪯ r(π2)`.

Proof. By induction on the passes of `x` in time order (FM4 orders them). Let `π2` be a pass, assume the claim for
every pair of passes before `π2`, and let `π1` be the last pass before `π2`; by transitivity of `⪯` this is enough. If
`r(π1) = ⊥` there is nothing to prove. Otherwise let `a = r(π1)`. At `π1`, `C_a` is in the store: it is in `live(a)`
(F2), and the records are exactly `live(a)`'s keys (K2).

Suppose `C_a` is absent at `π2`. Then the last operation on the key `C_a` before `π2` is a deletion `D_c(C_a)`, applied
after `π1` (FM1, FM3). So `C_a ∈ K_c`, hence `C_a ∈ live(p(c))` (RD1), hence `a ⪯ p(c)` (F1), and `p(c) ≠ a` (F2,
D1): `a` is a strict ancestor of `p(c)`. The read `D_c` passed (RD1), its register is `p(c)`, and it came before `c`
was submitted, so before the deletion, so before `π2`. It is not `π1` (their registers differ). If it came after
`π1`, it is a pass between `π1` and `π2`, against the choice of `π1`. If it came before `π1`, the induction hypothesis
for the pair (`D_c`, `π1`) gives `p(c) ⪯ a`, and with `a ⪯ p(c)`, `p(c) = a`: a contradiction.

So `C_a` is present at `π2`. Since `π2` passes, its records are exactly the keys of `live(r(π2))` (K2), so
`C_a ∈ live(r(π2))`, and `a ⪯ r(π2)` (F1). ∎

The proof counts no faults and no executors: it holds for any number of faulty commits between `π1` and `π2`, of any
kind (FM2), applied any number of times, and for executors acting at once. It does not use K0.

### 5.3 P5 (a) and (c)

**(a).** A correct commit `c` from a read of `S_{p(c)}` whose records are exactly `live(p(c))` leaves exactly
`live(c)` (lemma P1, its inductive step). Applying the commits of `chain(r(κ))` in order from the empty store therefore
leaves `live(r(κ))`, which are `κ`'s records (K2). ∎

**(c).** Let `ε` be an effect on `x` sent before `κ`, on a record of commit `c`, after the pass `π_ε` (RD2). Then
`c ⪯ r(π_ε)`: for an acknowledgement, K0 at STEP line 8 makes `r(π_ε) = c`; for a hand-off or a retry, the record is
present at `π_ε` and so in `live(r(π_ε))` (K2), and F1 applies. `π_ε` comes before `ε`, so before `κ`: by (b),
`r(π_ε) ⪯ r(κ)`, so `c ⪯ r(κ)`. ∎

Here K0 is needed, and only here: without it, a commit answered `ok` whose register write was lost would pass its
post-commit check on the old register (the records unchanged), and its input would be acknowledged with its step off
every chain.

### 5.4 P4 under any number of faults

**Lemma P4'.** Let a check `κ` fail, let `π` be the last pass before it, and let `ε` be an effect on `x` sent after `π`
on the record `k`, after its executor's pass `π_ε` (RD2). Suppose **(H)**: no pass of `x` from `π_ε` up to `ε` sees `k`
released (by the live set of its register). Then `k` is present at `κ`, and the breach names it.

Proof. Every pass from `π_ε` up to `κ` comes before `ε` (`π` is the last pass before `κ`, and `ε` came after `π`), so
(H) covers it. At `π_ε`, `k` is present (RD2). Suppose `k` is absent at `κ`. As in 5.2, a deletion `D_c(k)` was applied
after `π_ε` and before `κ`, with `k` released by `live(p(c))` (RD1), and the read `D_c` is a pass before the deletion.
If `D_c` came before `π_ε`, then `p(c) ⪯ r(π_ε)` (5.2), and by F3 `k` is released by `live(r(π_ε))` or not in it,
against RD2. Otherwise `D_c` is a pass from `π_ε` up to `κ` that sees `k` released, against (H). ∎

**(H) holds with one executor**, under any number of faults. A pass of the executor between `π_ε` and `ε` sees, by K0,
the register of `π_ε` or of a commit the executor made since (its expectation), and such a commit releases `k` only
by a change made after `ε`. For an acknowledgement, `C_c` is `pending` in `live(c)` and becomes `acknowledged` only
through `acked(x)`, which holds it once the ack is given (the restart's marks are written by the run's first commit,
which is `c` or earlier). For a hand-off, the unit becomes `settled` only by the settlement of this hand-off, after it
(one publisher per queue). For a retry, the record is in the response index, which moves only with an input step, and
none runs between a retry's check and its answer (the exclusive window, 3.7). A run ends at a crash, so no other run
passes between `π_ε` and `ε`. The bounded check makes a hand-off and a retry one action with their check, so it tests
(H) for acknowledgements only.

This replaces P4's case analysis (5.5 of durable-proof.md) by one argument, valid for any number of faults. P4's case
(b), two executors that each act only on their own records, is a case where (H) holds as well. Where (H) fails, two
executors act on one record: section 7.

### 5.5 Theorem 2, for any number of faults

**Theorem 2' (PO2).** Under FM1 to FM4 and NU, with D1, for any number of faulty commits on `x` at any times:
(a) every check of `x` either reports a breach, or passes and then P5 (a), (b) and (c) hold for it: the store is the
result of correct commits of one chain, which extends every chain an earlier check passed on, and every effect sent so
far came from it; (b) the schedule part of Theorem 2 is unchanged: a check of `x` follows every commit attempt, every
effect, and every restart; (c) a breach names every effect sent since the last pass, with one executor (P4'), and with
several outside OP-6's cases.

A fault therefore is either reported by the first check of `x` after it that does not pass, or never changes what any
check certifies: the faults between two passes, whatever their number, compose to a correct extension of the chain, or
a check fails. In the terms of Theorem 2 (a): the first check after a fault reports it unless the store, at that check,
is a correct successor of every pass before it with every effect on its chain, the case Theorem 2 already allowed for
K0 witnesses ("the store holds the records of correct commits").

### 5.6 What the proof uses

FM1 to FM4 (FM3 is SA3; FM4 is SA4), NU, RD1 (every commit computed from a passing read, the deletion rule with D1),
RD2 (every effect after a pass of its executor, with K0 for an acknowledgement), K2 and K4 of the check. Not used: SA1,
SA2 (monitored, broken at will), K3 and K5 (they monitor record integrity beyond SA3, as before), one executor
(except P4'), the number of faults, `hprev`.

## 6. The bounded check

`packages/vizlang/test/durable-p5.ts` (`npm run test:durable-p5 --workspace vizlang`; not part of `npm test`) is an executable model of
sections 2 and 3 of durable-proof.md for one instance: the store (register and records), the deletion rule (as designed
or with D1), the manifest's statuses and marks (`acked(x)`, the restart's marks, settlement), the response index of
horizon `R`, STEP, PUBLISH and the retry as state machines with a check before every action, after every commit
attempt and after every effect, K0 with each executor's expectation, crashes at every point of 3.8, and the faulty
store of FM2 (each operation of a faulty commit applied at any later moment or never, an answer of `ok` or
`conflict`). It enumerates every interleaving within its bounds, depth first, and checks at every check: S1 = P5 (a),
S2 = P5 (b), S3 = P5 (c) at a pass, and N = P4 at a failing check (the effect's key in the read or in the live set).

Bounds: `attempts`, the commits submitted; `faults`, how many of them are faulty (any of them, chosen by the search);
`crashes`; `retries`; `R`; the step kinds (an input step, an input step that sends, a timer step, a timer step that
sends; settlement steps always). Two reductions, both exact: the store's operations are explored only before an
action that reads or writes the store (they commute with a crash, an acknowledgement and a faulty submission); and a
crash between a step's computation and its commit is not explored separately (it is a read that commits nothing,
then a crash). The visited set keeps 64-bit fingerprints of states (hash compaction): two states with one
fingerprint would make the search skip one of them, with probability about `n²/2^65` for `n` states if the two
32-bit hashes behave as random (below `3·10^-5` for the largest run below). A naming failure is tagged `N-OP6` when
every effect it misses meets the negation of (H) of P4' (another executor's pass saw its record released between the
effect's check and the effect), and `N` otherwise.

Results (`npm run test:durable-p5 --workspace vizlang`, about four minutes on one core; the step kinds are an input step and a timer step
that sends one message, so every run has acknowledgements, hand-offs and settlements; `--full` adds the second
table):

| Design | Executors | Commits | Faulty | Crashes | Other | States | Time | Result |
|---|---|---|---|---|---|---|---|---|
| as designed | 1 | 4 | 1 | 2 | | 162,130 | 2 s | S1 to S3 and N hold (Theorem 2) |
| as designed | 1 | 4 | 2 | 2 | | 994,956 | 18 s | **S3 fails** (8 ends), S2 fails (40); shortest: 21 actions, section 3.1 |
| D1 | 1 | 4 | 4 | 2 | | 2,084,735 | 37 s | S1 to S3 and N hold |
| D1 | 1 | 4 | 4 | 2 | `R = 1`, a retry | 4,960,483 | 86 s | S1 to S3 and N hold |
| D1 | 1 | 3 | 2 | 2 | each operation applied up to twice | 2,078,301 | 42 s | S1 to S3 and N hold |
| D1 | 2 | 3 | 1 | 1 | | 2,055,145 | 37 s | S1 to S3 hold; N fails 1,526 times, every one `N-OP6` (298 with no faulty commit) |

With `--full` (about 25 minutes):

| Design | Executors | Commits | Faulty | Crashes | Other | States | Time | Result |
|---|---|---|---|---|---|---|---|---|
| D1 | 1 | 5 | 2 | 2 | | 5,294,762 | 99 s | S1 to S3 and N hold |
| D1 | 1 | 4 | 4 | 3 | | 6,463,182 | 119 s | S1 to S3 and N hold |
| D1 | 1 | 3 | 3 | 2 | each operation applied up to twice | 10,575,661 | 266 s | S1 to S3 and N hold |
| D1 | 1 | 4 | 4 | 2 | all four step kinds | 28,080,537 | 503 s | S1 to S3 and N hold |
| D1 | 2 | 3 | 2 | 1 | | 11,336,090 | 252 s | S1 to S3 hold; N fails 2,754 times, every one `N-OP6` |

"Faulty" is the number of commits the search may make faulty, any of them (with 4 of 4, every commit may be). The
largest number of faulty commits that runs in under two minutes is 4, with 4 commits and 2 crashes (every commit
faulty); with 5 commits, 2 of them faulty. Without D1 the same model finds the counterexample at 2; with D1 it finds
none at any bound tried.

## 7. OP-6

OP-6 is P4 with two executors acting on one record at once. P5 does not close it, and does not need it:
- **P5 holds with any number of executors** (5.2 counts none; the model confirms it with two). So with two executors
  at once, no check passes on a rolled-back store, and no effect is an orphan: the part of PO2 that Theorem 1 rests
  on (the store's chain is the model's run, and every effect came from it) holds.
- **P4' says exactly where naming can fail**: an effect `ε` whose record a pass of another executor, between `π_ε`
  and `ε`, sees released (H fails). With D1 and P5, that release can only come from another executor's own act on the
  same record: it marks the record `acknowledged` (it answered a retry of the same input, or its restart marked
  `pending` records of a run still running), or `settled` (its publisher handed the same unit). These are OP-6's cases. The model finds
  naming failures only with two executors, also with no faulty commit (K0 reports the second executor), and every one
  of them is a case where (H) fails (section 6). The shortest: E1 commits an input step and passes its check; E2 starts
  (its restart check passes), commits a step that marks E1's record `acknowledged` (the restart's mark of 3.4), passes,
  and computes a commit that deletes it; E1 acknowledges the input; E2's commit lands; E1's post-effect check fails on
  K0 and does not name the acknowledgement.
- So OP-6 narrows to: with two executors at once (detected by K0, the log length check and recovery), a breach may
  omit an effect that is a copy of something on the chain (a unit handed twice, an input answered twice), or the first
  acknowledgement of an input whose record another executor marked `acknowledged` (or `settled`) before the send, which
  is no copy. Its closure
  is the one OP-6 names (a release only by the run that made the effect, with the restart's release reserved to a run
  the lock proves dead), not part of P5.

## 8. The text put into durable-proof.md

The owner approved D1 (2026-12-16), and the text below was applied to durable-proof.md, adapted to it after L0's
integration (OP-0 closed with conditions, docs/design/durable-l0.md), with the owner's approval named where OP-5 is
closed (section 0, OP-5, Q20) and the sentences of Theorem 2 and its proof joined to the text around them. Each item
names where it went.

**Header, status sentence; section 11, its opening paragraph.** "Item 1 is blocked until OP-5 and OP-6 close" became:

> OP-5 is closed by the change D1 to the deletion rule (docs/design/durable-p5.md), which the owner approved
> (2026-12-16). Item 1 is blocked until OP-6 closes, with no fallback (section 11), and until the fixes of L0's
> findings are merged

and section 11 says the same: item 1's code still waits for OP-6 and for the fixes of L0's findings (L0-F1 to L0-F6
approved, L0-F7 not decided yet).

**Section 0, first bullet.** Replace from "The theorem is proved for one faulty commit between two checks" to the end of
the bullet by:

> The theorem holds for any number of faulty commits between two checks, of any kind and in any combination, with one
> executor or several (P5, docs/design/durable-p5.md), given one clause added to the deletion rule (D1): a commit
> never deletes the commit record of the state record it read. Without D1 it is false: two faulty commits and two
> crashes of one executor leave a store the restart's check passes while a message sent from a lost commit is out.
> Naming every effect is proved with one executor, for any number of faults, and with two unless both act on one
> record (OP-6, narrowed: such an effect is never an orphan).

**Section 3.4, the deletion rule, second item.** Replace "a commit record without an input (a timer, a settlement, an
observation commit): it answers no one, and the new commit's own record takes its place for K4;" by:

> a commit record without an input (a timer, a settlement, an observation commit), other than the commit record of the
> state record the commit read (D1): it answers no one. The commit record of the state record a commit reads is never
> in that commit's `K`; it is released by the next commit. It is the one record that only a commit computed from a
> later state record can delete, and it is what keeps two faulty commits from cancelling each other's witnesses
> (P5, docs/design/durable-p5.md, which shows the cancellation without it);

and in the paragraph after the list, replace "The cost: up to `R` commit records per port stay live" by "The cost: up
to `R` commit records per port stay live, and the commit record of the previous state record (D1)".

**Section 5.3, the paragraph "Two faults between two checks".** Replace the whole paragraph by:

> **Several faults between two checks** (P5, proved in docs/design/durable-p5.md). As the deletion rule was first
> written, two faulty commits can cancel each other's record witnesses: a partial commit that applies only its
> deletions can delete the whole live set of the current chain, the commit record of the state record it read
> included, and a lost update of an older commit then finds exactly its own live set (durable-p5.md, section 3: one
> executor, two crashes, a message handed from a commit the restart's check no longer sees). With D1 (3.4), the
> commit record of the state record of every check that passed stays until a commit computed from a later state
> record, after a later pass, deletes it. Hence **P5**: for any number of faulty commits, every check that passes sees
> the records of correct commits of one chain, that chain extends the chain of every earlier check that passed (no
> rollback), and every effect sent before it belongs to a commit of that chain. The proof counts neither faults nor
> executors.

**Section 5.4, Theorem 2.** Replace "with no other faulty commit on `x` before the next check of `x` (the general case
is P5, OP-5)" by "and any number of other faulty commits on `x`, before or after it (P5)", and append to (a): "With
several faulty commits, a check that passes certifies P5 (a) to (c) (durable-p5.md, Theorem 2')." In the proof of (a),
replace "by P3 it is still there at the next check" by "by P3 it is still there at the next check when no other fault
intervenes; otherwise P5 gives (a)".

**Section 5.5, after the proof of P4.** Add:

> P4 also holds for any number of faults (durable-p5.md, lemma P4'): an effect's record is present and unreleased at
> the pass before it; a deletion of it needs a passing read that sees it released; with one executor no pass falls
> between an effect's check and the effect, so that read precedes the check, and P5 with the monotonicity of the
> statuses contradicts the release.

**Section 8.2, the fault-injecting store.** Append: "It also applies the operations of several commits, of one run and
of successive runs, interleaved in any order and after their answers, with crashes between them; the run of
durable-p5.md section 3.1 is one of its cases, and must be reported with D1 (and is not without it)."

**Section 9, G6.** Add to the mutations: "D1 removed (a commit deletes the commit record of the state record it
read)", which G2 must catch by the run of durable-p5.md section 3.1.

**Section 9, M3.** Replace "P5 (OP-5); G2" by "D1 in the deletion rule; `test:durable-p5` (the bounded check of P5);
G2".

**Section 10.1, OP-5.** Replace the item by:

> - **OP-5, several faults between two checks: closed** (docs/design/durable-p5.md). As first written, the deletion rule
>   let two faulty commits cancel each other's witnesses (a counterexample with one executor and two crashes). With D1
>   (3.4), P5 is proved for any number of faulty commits, crashes and executors, and P4 for any number of faults with
>   one executor; a bounded check (`npm run test:durable-p5 --workspace vizlang`) finds the counterexample without D1 and none with it.

**Section 10.1, OP-6.** Append:

> P5 holds with several executors, so the effect a breach can miss is never an orphan: it comes from a commit on the
> chain, and either repeats an act of another executor on the same record (a unit handed twice, an input answered
> twice) or is the first act of a run on a record that a restart of another executor marked while that run still runs
> (the first acknowledgement of an input whose record was marked `acknowledged` or `settled` before the send). Lemma P4' of durable-p5.md states the exact condition: no pass
> of another executor that sees the effect's record released falls between the effect's check and the effect.

**Section 11, Q20.** Append: "*Closed (durable-p5.md):* P5 holds with D1, a one-clause change of the deletion rule;
PO2 is stated for any number of faults, as decided."

## 9. What is not proved, and for the reviewer

- **FM3 is assumed** (SA3): a store that rolls back what it accepted, consistently, is not seen (5.7 of
  durable-proof.md). P5 is about faults of commits, not of retention.
- **The model is small-scope.** It has one outbox entry per commit, one port, at most five commits; the proof does not
  depend on these (section 5 has no bound), and the model is a check of the proof's steps, not a substitute for it.
- For the reviewer: (1) check F3 against every mark of 3.3 to 3.7, in particular the restart's marks and the retry's
  `acked(x)`; (2) check that every commit, including the settlement and the observation commit, is computed from a
  passing read (RD1); (3) check that the induction of 5.2 is on passes in time order, and that the read of a commit
  precedes every operation of it; (4) run the counterexample of 3.1 by hand against P2's cases to see each witness
  appear and cancel; (5) check that (H) of P4' holds with one executor when its publisher and its steps interleave:
  the argument rests on K0's expectation being one per executor and instance (5.3 of durable-proof.md), shared by the
  publisher and the steps, which the bounded check does not test (it makes a hand-off one action with its check).
