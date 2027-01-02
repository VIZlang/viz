# Item 1: the durable runtime, PO1 and PO2 (the proof)

The proof gate of item 1 of the 0.2 design (docs/design/0.2-design.md, "1. The durable runtime", obligations PO1 and
PO2, decision O1). It states the store interface the runtime rests on, the runtime's algorithm over it, the
reduction theorem (PO1) and the monitor theorem (PO2), designs VIZ's own storage engine against the interface, and
plans how item 2 (fault injection PO3, trace checking PO4, measurement) attaches to it. **Status: reviewed; the
owner took every recommendation of section 11 (2026-12-15) and confirmed the four amended after review. OP-0 is
closed: L0 is proved in durable-l0.md under its environment E1 to E5 and the residue C4f; the two points the review of
pull request #67 found (C4r and L0-G, each with a counterexample, its section 5.2) are closed by the closure c2 the
owner chose (no new assumption on the environment) and by its lemma F; with findings L0-F1 to L0-F7, all fixed
in the runtime with the owner's approval (L0-F1 to L0-F6 on 2026-12-15, L0-F7, which came from the review of
durable-l0.md, on 2026-12-16); the fixes removed the conditions C1 to C5 the proof first had, but for one residue of C4
on ports whose network faults the runtime cannot see (C4f). OP-5 is closed by the change D1 to the deletion rule
(docs/design/durable-p5.md), which the owner approved (2026-12-16). OP-6 is closed by fencing by generation
(docs/design/durable-op6.md), as the owner decided (2026-12-16, roadmap-1.0.md decision Q2), with
the window of an HTTP response to a client outside VIZ named; that window, and the one of a peer outside VIZ, are
closed by tombstones (durable-op6.md section 6, rule R6), as the owner decided (2026-12-17, decision O5). With OP-0
closed as well (above), no open point of OP-0 or OP-6 holds item 1. The owner accepted this document and durable-op6.md as reviewed (2026-12-17; milestone
M1), after their automated reviews, every finding of which was fixed, and the decisions Q1 to Q20 and O1 to O4.
OP-7 stays open, under SA3 (10.1).
Milestone M3 is built (section 9): the store interface, its reference model, CHECK, the deletion rule with D1 and D2,
fencing at the interface and the fault-injecting store; and the first part of M4, M4a: the durable runtime on the
reference store, opt-in, with G1 and the mutations of G6 it carries. M4b is split in two. M4b-1 is built: the HTTP
adapter's durable mode (F4, Q8), its fencing headers and the receivers' rule R3, the operator's stop record (OL), PO11
restated (F3), and the durable runtime gated on the storage engine as well as on the reference store. M4b-2 is built:
the monitors of 4.7 and Q10's bounds, G1's runs for Theorem 1', O2 (b)'s lift of holds by the stop records, and PO11
met in the two cases M4b-1 left open (po11-proof.md section 9). M4c holds the two follow-ups of M4b-2 the owner decided
(2026-12-21) on item9-proof.md's open items: its part on authenticated peers (OI-13 (a): durable-op6.md section 11) is
built; so is retention by age on the ports that opt in (OI-12 (b): Q10 amended, L9a in 4.5), an internal option until
item 9's M3 builds the expiry check it is combined with.
Milestone M5 is built (section 9): the storage engine, argued case by case and gated (6.7); by the owner's decisions
of 2026-12-17 ((a), then also (b)), no crash stops recovery (no frame header crosses a sector), and EO admits only
OP-7's false alarm of a quarantine.**
Nothing of item 1 was built before this document was reviewed, and a proof that does not close stops its item (the
design's "How 0.2 is built", point 4). Section 10 lists what does not close.

## 0. The results in brief

- **PO2 closes** (Theorem 2, section 5): with the manifest chain of section 2.2, a lost update and a partial commit
  are reported by the first check of the instance after the fault, and that check names every effect sent since the
  last check that passed. The detection compares record keys, not hashes, so no hash collision enters it; it rests on
  "the store returns the records it accepted" (assumed, as the design says) and on one probabilistic assumption,
  that two runs of the runtime draw different 128-bit nonces (section 5.6). Two small changes to the design's check
  schedule are needed: a check after every acknowledgement of an input, which is an effect too, and a rule for when
  a record may be deleted, under which the record of an acknowledged input is kept until its acknowledging executor
  has passed a later check and the record has left a response horizon (sections 3.4 and 5.5). The theorem holds for
  any number of faulty commits between two checks, of any kind and in any combination, with one executor or several
  (P5, docs/design/durable-p5.md), given one clause added to the deletion rule (D1, approved by the owner): a commit
  never deletes the commit record of the state record it read. Without D1 it is false: two faulty commits and two
  crashes of one executor leave a store the restart's check passes while a message sent from a lost commit is out.
  Naming every effect is proved with one executor, for any number of faults, and, with fencing by generation
  (docs/design/durable-op6.md, OP-6 closed), with any number of executors and pauses. Fencing alone leaves an HTTP
  response to a client outside VIZ (or a hand-off to a peer outside VIZ that does not honor the generation) sent by a
  run after a later run fenced the store: the window W-ext (W-peer). Tombstones close both (durable-op6.md section 6,
  R6, the owner's decision O5), with no assumption on timing.
- **PO1 closes in a stronger form than F10's for the durable profile** (Theorem 1, section 4), given L0 (below),
  which is proved (with the residue C4f): when every receiver ignores a message whose id it has already taken (`dedup` on
  the component's `provides` ports, rule 3 on its `requires` ports, and the peers' own discard by `Message-Id`), a
  crash at any point is a delay only. The runtime's behavior is then a behavior of the checked model with no fault
  spent on any crash, at any number of crashes.
- **PO1 in F10's own form** (Theorem 1', section 4.7: crash copies spent as `dup` on outputs, when a receiver may act
  on a copy) closes only if each unit that is handed again, and that its receiver may act on, is the last that its commit
  put on its queue, and is taken in one commit or not at all (EA5). Otherwise a
  crash can deliver a copy at a place in its queue where the model's rule 7 cannot put it (OP-1). Closure: the messages of
  a commit on one queue are one unit (decision Q1), with a unit receipt in one commit on VIZ receivers (section 3.7); EA5 is
  named for peers outside VIZ. On a port with `redeliver` each message is a unit of its own: a copy of an answer changes
  nothing (A8 of f9-redelivery-proof.md), and a copy of another message at such a place is told.
- **Closed (with C4f): L0, the thin runtime of 0.1 refines the model** without crashes (routing, the protocol gate,
  copies, `dedup`, the parts of the state that belong to the environment). PO17 proves the step; 0.1 tested the rest
  with the conformance suite and did not prove it. durable-l0.md proves it (Theorem L0, milestone M2) in an environment
  that satisfies E1 to E5, the two points of the review of pull request #67 (C4r and L0-G, its section 5.2) closed by
  the closure c2 and lemma F, with a bounded check (G7, section 9) and seven findings, L0-F1 to L0-F7 (section 10.2),
  all fixed in the runtime with the owner's approval. The fixes removed the conditions C1 to C5 of the first statement;
  one residue of C4 is left on the ports whose network faults the runtime cannot see (C4f: `loss` or `dup` budgets, a
  reordered queue to the component): there a step may be refused with `queue_full` that the model takes. No committed step
  needs it (lemma G of durable-l0.md, since L0-F23). Section
  4.5 states L0 as proved there, and section 4.4's `α` and EA1 of 4.2 follow
  its proof.
- **Findings on the current runtime** that the proof depends on (section 10.2): a `dedup` replay re-sent the
  recorded replies under new message ids, so the receiver could not tell them for copies (F1, fixed with M4a); every per-instance table
  of the runtime is in memory (F2); breaches cannot be reported exactly once across a crash (F3, PO11 restated with
  M4b-1); the HTTP adapter's `Idempotency-Key` cache is in memory (F4, fixed in durable mode with M4b-1); and the seven places where L0's proof and
  its review found that the runtime does not do what the model does (L0-F1 to L0-F7).
- **The storage engine** (section 6) is log-structured, one framed commit per log record, recovery by scan up to the
  seals of the fencing runs, a torn tail left beyond the seal (durable-op6.md 4.4); a last frame that may be a damaged
  acknowledged commit is reported and its instance quarantined, never dropped in silence (OP-7 states what cannot be
  told apart). Its crash refinement against the
  in-memory reference model is gated by exhaustive crash points in 0.2 and proved in 0.4 (N4), as the roadmap
  decided; principle 4 asks the owner to confirm that split (decision Q15).

## 1. Scope, and the ledger rows of item 1

### 1.1 What item 1 delivers

An instance survives a restart: its state, its protocol states, its `dedup` records, the ids it has seen, its
timers, and the messages it sent that the transport has not settled. 0.1 keeps all of these in memory
(`packages/vizlang/src/runtime/index.ts`, `Instance` and the `instances` map; docs/limitations.md, "The runtime
(0.1)"). The durable runtime keeps them in a store behind one interface (section 2), and the store is VIZ's own
engine (O1; section 6).

### 1.2 Terms

- **Instance** `x`: one entity of one component, as in 0.1 (routing per entity identifier). Instances share nothing;
  every statement below is per instance, and the cutoff theorem (docs/design/cutoff-proof.md) carries it to many.
- **Executor**: the code that runs the steps of an instance. **Step**: one attempt at one action on an instance (a
  delivery, a timer, a contract timeout, a settlement). **Commit**: the store operation that makes a step durable.
- **Effect**: what leaves the runtime toward the world: a **hand-off** of a sent message to the transport, and the
  **acknowledgement** (ack) of an input (the HTTP response to the POST that carried it). Calls to the host's hooks
  (`onBreach`, `onViolation`) are reports, not effects.
- **Copy**: a message carrying the id of a message its receiver has already taken. A crash makes copies in two ways:
  an input acknowledged by no one is sent again by its sender, and an output whose settlement was not committed is
  handed again after the restart.
- **Check**: the test of section 3.4 on one instance's records. It **passes** or reports a **store breach**.
- **Crash**: the process stops at any point; everything in memory is lost; the store keeps what it accepted.
  **Restart**: the procedure of section 3.6.

### 1.3 The ledger

The rows item 1 adds to the assumption ledger (the design's "The closed loop"):

| Item | Side | Monitor or reason |
|---|---|---|
| a step of the durable runtime is a step of the model | proven, with L0's residue C4f; on a port with `redeliver` the step of the ledger is argued and tested, not proved (f9-redelivery-proof.md 9.4, under the assumptions of its section 6, and HR1 and HR8 of 9.4; B16 there) | PO17 (the step) and L0 (the thin runtime around it; proved in durable-l0.md under E1 to E5, section 4.5); the conditions C1 to C5 were removed by the fixes of L0-F1, L0-F3 to L0-F5 and L0-F7, and C4f remains on the ports whose network faults the runtime cannot see |
| EA1, peers follow their contracts | assumed, named | E1 of durable-l0.md (section 4.2); a peer that does not is rejected or taken as one that took what it had not (harmless, L0-F3) |
| a crash, at any point and any number of times, is a delay (with absorbed copies) | proven | Theorem 1 (section 4.6) |
| copies a receiver acts on are the model's `dup` | proven, given EA5, EA6 and, on a port with `redeliver`, A8; a copy farther behind its message than Lemma CP allows is monitored | Theorem 1' (section 4.7); OP-1 otherwise, and OP-14 for a copy that comes early enough and that the model still cannot make |
| SA1, a commit lands whole or not at all | monitored | PO2: the check (section 3.4) |
| SA2, the version check is honored | monitored | PO2 |
| SA2g, no commit of generation `g` applies once the store is fenced above `g` (SA2's generation part, durable-op6.md 3.2) | by construction in VIZ's engine (the seal, durable-op6.md 4); monitored by K0 of the fencing run until its first commit; assumed for P4 | P5 and Theorem 2 (a), (b) do not need it; P4F does, and so Theorem 2 (c) under fencing |
| one generation per run, unique | proven | durable-op6.md Lemma G0 (exclusive link, section 7) |
| the receivers refuse a stale generation | proven for VIZ receivers (R3); EF named for peers outside VIZ; against a sender that forges the fencing headers, proven with `peerAuth` keys given PK and EU (built, M4c) | durable-op6.md 2.3, 2.6; 11 (Lemmas AP and AR); with `peerAuth: "none"` a forged raise or echo is not refused (item9-proof.md OI-13) |
| PK, the private key of a store is known only to that store's runs, and `peerAuth.peers` binds each store id to that store's public key | assumed, named | durable-op6.md 11.3; a leaked key exposes only its own store's fencing headers |
| EU, Ed25519 signatures cannot be forged (the signed strings carry the bodies and the request themselves, so no hash function is assumed) | assumed, named | `node:crypto`; durable-op6.md 11.3 |
| NT, two tries of one run draw different values of `Viz-Try` | assumed, named | 128 random bits from `node:crypto`, as NU; durable-op6.md 11.3 |
| NR, the bytes of a request that a VIZ receiver refused have no other arrival at a VIZ receiver: nobody sends them again | assumed, named | durable-op6.md 11.3: `https:` between the peers gives it, and a proxy between them that sends a request again on its own breaks it; used only for a `lost` on a verified refusal (its Lemma AT) |
| PD, on a port not bound to a VIZ peer (none configured in `peerAuth.ports`, none learned with keys, or the port declared `"outside"`), an answer at the port's peer URL is the receiver's that the operator chose there | assumed, named | durable-op6.md 11.3: the URL is the operator's, and `https:` keeps a party on the path from answering in its place; not needed on a bound port, where an answer that does not verify, one without fencing headers included, settles nothing (Lemma AP (c)) |
| W-ext, an HTTP response to a client outside VIZ sent by a fenced run after its last check (and W-peer, a hand-off to a peer outside VIZ without EF) | proven with R6 (decision O5); named, not covered by P4, without it | durable-op6.md 6: a tombstone outlives the record, a breach names it (Lemma T), and only the stop records of the runs that may still act on it lift it |
| OL, an operator writes a run's stop record only after its process has ended | assumed, named | durable-op6.md 6.4 (O5 (b)), the same assertion as O2 (b) for holds; the command is logged, counted, and listed in every breach report (`operatorStop`, built with M4b-1); O2 (b)'s lift of holds by it, and by a run's own stop record, built with M4b-2 |
| OU, an operator settles a unit `taken` only when its receiver took it, and `lost` only when no receiver took it and none will | assumed, named | durable-op6.md 11.5, the assertion of `DurableRuntime.settleUnit` for one unit that no answer settles (Lemma U); the command needs a reason, is logged before its commit, held in the trace of that commit, and counted (`monitors().operatorUnits`); it is refused for a unit not at the head of its queue, and as `lost` while an earlier run without a stop record may hand the unit (O3); gate `operator` |
| FS1, FS2, the local file system's operations are linearizable and an unlinked open file has no links; FS3, `fsync` of a file and of its directory make its content and entry durable (the fence's, as SA3 for commits) | assumed, named | with EO (durable-op6.md 4.6); FS2 observed on Windows in M5, where a name deleted while open stays listed until it is closed (section 6.7) |
| SA3, the store returns the records it accepted (also across a crash) | assumed, named | for VIZ's engine: `fsync` honored and the disk returns what it wrote; the engine's crash refinement gated in 0.2 (section 6.7), proved in 0.4 (N4) |
| SA4, a read of one instance is a snapshot | assumed, named | proved for VIZ's engine by its single writer (section 6.4); a repeatable-read transaction for PostgreSQL |
| NU, two runs draw different nonces | assumed, named | 128 random bits from `node:crypto`; probability of a clash below n²/2^129 for n runs (section 5.6) |
| NV, a value that `new` makes is none that the model's state has before the step, and none that the step made before it (also without a store). Nothing is asked about the values that left that state | assumed, named, for the default, `#` and a random UUID. For a function of the host's own (`fresh`): by construction for all that the runtime holds of the instance, since it looks for the value there and refuses the step (`runtime.new_not_fresh`; `runtime.not_opaque` for one that is no opaque value); assumed, named, for the two things that the model's state can have and the runtime does not hold (open item B19, f9-redelivery-proof.md 9.12): a copy by `dup` of a job that is over, on a port with `redeliver`; and the fields of a job whose `Ack` the broker does not know, where its record was made by an older version, with the default source, or by a program without `dead_letter` on the port, until the next message of its key, its dead letter, or 256 later records of the port | item5-proof.md 4.3, where Lemmas 11 and 12 use it, and which says apart what the proofs need, what the runtime refuses and what the host answers for. The default keeps more than NV: 122 random bits from `node:crypto`, so below N²/2^123 for the N values that an instance ever had; it is not looked for. That a host's `fresh` gives no value twice, and none that a peer sent before, is its duty to the peers (docs/spec.md); of the proofs, cutoff-proof.md asks it (H2), for all the instances. `fresh: "model"` and `{ avoid }` are for tests |
| EA2, the network delivers each queue in order, within the declared losses | assumed, named | unchanged from 0.1 ("the network beyond the declared faults"); sequence numbers later (0.4, N6) |
| EA3, a sender does not send the next message of a queue for the first time before the previous one is acknowledged, unless the contract is `order none` or has a `reorder` budget | assumed, named | new in item 1 (section 4.2); a sequence number per queue would make it monitored (0.4, N6) |
| EA4, a peer ignores a message whose id it has already taken | assumed, named for peers outside VIZ; proven for VIZ peers in durable mode | Theorem 1 rests on it; without it, Theorem 1'; of an answer to the broker of a port with `redeliver`, A8 of f9-redelivery-proof.md says it |
| EA5, a receiver that acts on copies takes a unit of several messages in one commit, a message that its contract rejects turned away for itself alone, or not at all | assumed, named for peers outside VIZ; proven for VIZ receivers | Theorem 1' only; VIZ receivers take a unit in one commit (section 3.7) |
| EA6, on a port whose `dup` budget is also a port's where the runtime hands copies, the network does not duplicate the component's messages: the runtime is the only source of their copies | assumed, named; by construction for the HTTP adapter | Theorem 1' only (section 4.2); the host's with any other transport |
| the fault budgets, for copies that receivers act on | monitored | Theorem 1' only: the copies of entries that are not absorbed counted, conservatively (section 4.7) |
| the `dedup`, seen-id and response retention covers every copy and every retry | monitored within the horizon, assumed beyond it; on a port with retention by age (Q10 amended, built with M4c), proven for every arrival up to its commit's expiry instant `ξ`, the commit's instant plus the `E` of the run that made it and `σ` (L9a; on a `dedup` port the `dedup` records too; `σ` the largest skew any run used on the port; `ξ` stored with the entries, so no later run's `E` moves it, and a new id deferred after a restart that raised `E` until no id an earlier run dropped can pass the check), and a full port (counting the entries not past their stored `ξ`) defers a new id instead of dropping an entry, while a unit none of whose ids is recorded, with more ids than the capacity, is refused (422, 3.7) at a reading past the drop bound, never deferred, and a recorded unit is answered from its record whatever the capacity | a copy whose id was seen but has no record, and a retry whose response left the horizon, are breaches (Q10, section 3.4); on an aged port both are the monitor of L9a, and an arrival after `E + σ` is refused by item 9's expiry check (item9-proof.md OI-11); until that check is built the option is internal, set by the gate alone and by no host (3.2), and item 9's M3 turns it on only together with the check, so the case of such an arrival run as new arises in the gate only, never in a deployment |
| on a port with retention by age, the clock's readings do not go back | by construction | the reading is the larger of `runtime.now()` and the port's floor: the newest reading the payload holds for the port (every commit's, and every refusal's of item 9's expiry check, stored by an observation commit before it is answered) and, within the run, the newest reading taken on it (L9a); a step back is reported (`onNotice`), not honored; on an instance with no record, a refusal's reading is kept for the run only (3.7) |
| a timer fires within its lag, also after a restart | monitored | A1 of PO11, unchanged |
| the clock does not go back across a restart | monitored | the step refuses (`passTime`), as in 0.1 |
| record integrity beyond SA3 (checksums, content hashes) | monitored | SHA-256 per frame and per record (sections 5.6, 6.3) |
| an external called in a step that never commits has no effect on the world | assumed, named | as in 0.1 for refused steps: externals are predicates (F7), the adapters' honesty |
| a new segment's directory entry and a completed rename survive a power loss (Windows) | assumed, named | Node.js cannot `fsync` a directory on Windows; a process crash is covered, a power loss rests on NTFS's journal (section 6.8) |
| the last frame of the log, when it fails its hash, was not acknowledged | monitored where it can be, assumed in the rest | recovery quarantines the instance of a complete `COMMIT` frame that fails; a cut or zeroed one (a header of zeros included) is taken as torn; a header never crosses a sector (6.3), so a crash never cuts one, and a header that does not hold over bytes not zero is damage and stops recovery (section 6.5, OP-7; EO admits the quarantine of a torn frame of an unacknowledged commit, 6.7) |

## 2. The store interface

### 2.1 Records and keys

The store holds, for each instance `x`, three kinds of record. The design names the first and the last two; the keys
are this document's.

- **The state record** `S(x)`: a register (each commit replaces it). Fields: `v`, the version (1, 2, ...); `c`, the
  commit id of the commit that wrote it; `payload`, the persisted instance (section 3.2); `man`, the manifest (2.2).
- **The commit record** `C(x, v, c)`: the design's inbox record, written by every commit, also one without an input
  (a timer, a settlement). Fields: the kind of step; the input's id, when there is one (a message id, or a timer's
  name and generation; the ids of a unit's messages, for a unit receipt, 3.7), with, when an adapter gives them, a hash of what each
  asked (`content`, item9-proof.md 3.11: an optional field, absent from a record of a version before it); the response given to the input (its
  outcome, events and the ids it sent), so that an acknowledgement can be given again, which is why a commit record
  with an input is kept through a response horizon (3.4); the step's trace entry, one per delivery of a unit (for
  PO4, section 8); `hprev`, the SHA-256 of the state record it replaced, taken with the hash of the commit record
  that wrote it in that commit's own `live` entry left empty (item2-proof.md I2-F5, decision (a), built in M6b), so
  that `hprev` is the `hstate` of the commit that wrote the record replaced; `hstate`, the SHA-256 of the state record it
  wrote, taken with the hash of this commit record in its own `live` entry (2.2) left empty: that entry holds the
  commit record's hash, which holds `hstate`, so neither hash can cover the other. Both are one function of a state
  record (`stateHash`, `src/runtime/store/rule.ts`), so a chain of commit records links `hprev` to the predecessor's
  `hstate` and can be verified from the records alone (the log's rule W2, item2-proof.md 2.4).
- **The outbox entries** `O(x, v, c, j)`, `j = 1..n`: the messages the commit sent, in order: the `Outbound` of
  `index.ts` (entity, port, message, values, id, key) and the queue it belongs to (port and conversation).

Keys contain the commit id `c` = (the run's nonce, a counter of the run). Two commits on the same version therefore
never write the same key; a store that overwrites a record by key could otherwise erase the record that witnesses a
lost update (section 5.3). Records other than the state record are insert-only: the store never changes one; only a
commit of the runtime deletes one.

### 2.2 The manifest

`man` of a state record of version `v` written by commit `c`:
- `v` and `c`;
- `hprev`: the SHA-256 of the state record it replaced, its writer's own `live` entry left empty: the `hstate` of the
  commit that wrote it (2.1; section 5.6 says what it is used for);
- `input`: the ids of its input (one, or a unit's messages for a unit receipt, 3.7), or none;
- `n` and `hout`: the number of its outbox entries and the SHA-256 of their sequence;
- `live`: the set of keys, each with the SHA-256 of its record, of every commit record and outbox entry the instance
  must hold after this commit, each outbox entry with its status, `unsettled` or `settled`, and each commit record
  that has an input with the input's id and its status, `pending` (its acknowledgement may have been given, and its
  executor has not marked it since) or `acknowledged` (section 3.4), and, with an export (item2-proof.md 2.3, M6b),
  each commit record marked `exported` once the exporter has appended its entry and synced the export file (the
  deletion rule's clause D3 releases a commit record only once so marked). A status is a field of the manifest, not
  of the record: changing it changes no record and no record's hash.

`live` extends the design's manifest. It is what lets one state record name the records of earlier versions that are
still kept (an outbox entry waits in its queue across many commits, a commit record waits out its response
horizon), without keeping the manifests of those
versions. Every record carries its version and commit id in its key, as the design asks.

### 2.3 Operations

| Operation | Semantics |
|---|---|
| `read(x)` | returns the state record of `x` (or none) and every commit record and outbox entry of `x` the store holds, as one snapshot |
| `fence(h)` | durable-op6.md 3.1: at once, if `h` is above the store's generation `F`, `F := h` (`ok`), otherwise `fenced`; `read(x)` returns `F` in its snapshot |
| `commit(x, expect, T)` | with fencing, `commit(x, expect, g, T)`: applied only if `g = F` at its linearization point; `fenced` when `g < F` there (nothing changes), or when it applied and a fence came before its answer. So `fenced` leaves the outcome unknown to the run: applied if and only if linearized before the fence; the run stops as at a crash at χ2 (3.8; durable-op6.md 3.1). `T` = a state record `S'`, a commit record `C'`, outbox entries `O'1..O'n`, and a set `K` of keys of records of `x` to delete. Both stores read the four parts of `T`, the fields of its records and the keys of `K` once each, and encode each record once, before anything changes (what lies deeper in a record is read by that encoding alone): the register, the records, their keys, the version compared next and the log's frame are of that reading, whatever the caller's `T` gives later. A `T` with a commit id or a key of `K` that is no string, or a version or an entry's number that is no safe integer, is refused with an error, and nothing changes. The generation and the version are compared again after the reading, at the linearization point: what an accessor of `T` commits or fences meanwhile stands, and the commit is then a `conflict` or `fenced`. If the version of `x` is `expect` (0: `x` has no state record), then at once: the register takes `S'`, `C'` and the `O'j` are inserted, the keys of `K` are deleted, and the result is `ok`. Otherwise nothing changes and the result is `conflict` |
| `look()` | optional, for a store whose `list` and `read` need this run's fence: the two on the store as it is before it, changing nothing (durable-op6.md 4.7). It may be behind a run that serves, so only a refusal rests on it |
| `list()` | the ids of every instance of which the store holds any record: a state record, a commit record or an outbox entry |
| `outbox(x)` | a projection of `read(x)`: the outbox entries and their status in `S(x).man.live` |
| `due(x)` | a projection of `read(x)`: the timers and contract timeouts armed in the payload, with their deadlines and generations (section 3.7) |

Marking an outbox entry settled is a commit, not an operation of its own: a settlement is a transition of the
model (rule 2, the peer takes the message, or rule 6, it is lost: docs/spec.md, "Semantics"), so it moves the
version and is checked like any step. Timers are not a table of their own: their deadlines are part of the state
(`State.tm`, the entry timers, the conversations' `te`; `packages/vizlang/src/run/step.ts`), and `due(x)` reads them
(decision Q7 weighs a separate index).

### 2.4 The named assumptions

- **SA1, atomic commit.** A commit whose result is `ok` applied all of `T`; one whose result is `conflict` applied
  nothing. Monitored by PO2.
- **SA2, the version check is honored.** A commit is `ok` only if the version was `expect`. Monitored by PO2. With
  fencing, it also compares the generation, in the same atomic step: no operation of a commit of generation `g`
  applies while `F > g` (SA2g; durable-op6.md 3.2, which says what is monitored of it). SA3 covers the fence (once
  `fence(h)` answered `ok`, reads return `F ≥ h`) and SA4 makes `F` part of a read's snapshot.
- **SA3, the store returns the records it accepted.** Every `read` returns exactly the records that commits with
  result `ok` inserted and no commit deleted (the register: the state record of the last such commit), unchanged,
  also after a crash of the process or of the machine; and `list` returns every instance with such a record. A store
  that loses or rewrites accepted records so that what is left is consistent is not seen by any check: this is the
  design's "the store returns the records it accepted", on the assumed side. A store that breaks SA1 or SA2 is still
  assumed to keep the records it did write (that is what makes the breach visible).
- **SA4, a read is a snapshot** of one instance's records: no commit lands between the reads of two of its records.

### 2.5 The reference model

The interface has an executable in-memory model (O1; the roadmap's ShardStore-style reference): a map from instance
to a register and a set of records, with `commit` exactly as in 2.3, written in a few dozen lines so that it can be
read as the definition. It serves three purposes: the runtime's proofs are stated against it; the runtime's tests run
on it (and on a fault-injecting variant, section 8); and the engine is tested against it (section 6.7).

## 3. The runtime algorithm

### 3.1 One executor per instance

Within one process, the 0.1 runtime already serializes the entries on one entity (`Runtime.exclusive`: an entry on an
entity while another is going on is refused with `runtime.reentrant_delivery`). The durable runtime keeps that window
and widens it: a step's read, check, computation, commit, post-commit check and acknowledgement all happen inside it.
Across processes, runs are fenced by generation (section 7, docs/design/durable-op6.md): each run takes a unique
generation and fences the store with it before it reads; a commit of an older generation after the fence never
applies, and is answered `fenced` (so may be one that applied just before the fence: its run takes the answer as a
crash at χ2); a check of an older run is fenced (K6) and that run stops, and the receivers VIZ controls refuse its late
effects. A second executor is then a delay, not a breach (durable-op6.md, Lemma D).

### 3.2 The payload

The payload of a state record is everything of the 0.1 `Instance` that a later step reads, so that a restart can
rebuild it (lemma L2):
- `state`: the `State` of `step.ts`, as JSON (it is already copied that way, `JSON.parse(JSON.stringify(...))`; no
  bigint reaches it, and `-0` is normalized: po17-proof.md, 1.3);
- `seen`: per port, the ids received with their numbers (requires ports and `dedup` ports in 0.1; every provides port
  in durable mode, for the monitors of 4.7: on a provides port without `dedup` they are kept beside the 0.1 instance,
  with `near` and the copies counted, so that the 0.1 step is unchanged; each port keeps its last ids up to the id
  horizon, default 4,096, and its `dedup` records beyond the model's up to the record horizon, default 64, remembering
  a dropped record while its id is kept, Q10; an id is in the `near` of one queue at most, the queue that took it first,
  so what is kept of the queues is at most the ids kept). The ids of the messages that a commit answered and did not take
  (rejected, or past `max`) are kept beside them, on every port, each with a hash of its conversation and what was
  answered (why, and the state that a message outside the protocol met), in a list of their own of the same bound per
  port of an instance, `turned` of the monitors, an optional member: they are no copy's (4.7), and a late copy of one
  has its answer (3.7, L0-F22 of durable-l0.md). **On a port with retention by age** (the option
  `aged`, allowed on a provides port with or without `dedup`, Q10 amended; built with M4c), each id is kept with the
  instant `τ` of the commit that recorded it and that commit's **expiry instant** `ξ = τ + E_c + σ̂_c`, and, on a
  `dedup` port, each `dedup` record with the `τ` and `ξ` of the commit that made it; nothing is dropped by count. `E_c`
  is the expiry of the run that made the commit, and `σ̂_c` the port's `σ̂` at that commit: `σ̂` is the largest skew any
  run has used on the port, kept in the payload and never lowered, raised to the run's `σ` by its first commit on the
  port if that is larger, so `σ̂_c` is at least the `σ` that let the `t0` of the commit's ids through (a run with a
  smaller `σ` thus never shortens what an earlier run kept, and its own commits are kept at least as long as its `σ`
  needs). Each commit's `ξ` is fixed when it commits and stored with its entries; no later run recomputes it. What one
  commit added (its ids, its entry in the response index below, and on a `dedup` port the records it made) leaves
  together, at the first reading past its `ξ` at which the model keeps none of those records (L0-F4: a record the model
  keeps stays, as now, and with it its id and its commit's entry). Here and below, on an aged port, `E` written alone is
  the expiry of the run that reads (the admission's `B + E`, 3.7, and item 9's check). The payload also keeps, per aged
  port, its **drop bound** `B`: the largest `τ + σ̂_c` over the commits whose entries the port has dropped by age (each
  commit's own `σ̂_c`, stored with its entries: the bound on the `t0` of its ids), which a run with a larger `E` than
  the one that made a dropped commit reads at admission (3.7, L9a). The two roles stay apart: `ξ` says when a commit's
  entries stop counting and may leave, `B` covers the ids already gone against a later, larger `E`. The id horizon, the
  record horizon and `R` are then one capacity, which bounds the port's ids, its index (in ids) and, on a `dedup` port,
  its records, counting only the entries whose stored `ξ` the reading has not passed (the model's records included while
  it has not, so that each id takes one slot in each); an entry past its `ξ` that the model keeps (with its id and its
  commit's entry) stays but is outside the count, since the take that replaces the model's record is what lets it
  leave, and is bounded by the model's own state (on a plain port the client's last message, one commit; per
  conversation its `last` and `rd`, two commits). Ids and index are each counted, since either may be the fuller. Under
  the option they are equal, but on a port whose broker redelivers: an id on record is answered or refused, so one entry has it, a commit adds each id of its
  entry to `seen` or `turned`, and they leave together. A broker's next delivery of an id is a commit of its own, so several entries can have the id there; it leaves, with its record, with the last of them (L9a), and the index is the fuller. One case is left out: where the commit at which the older entries leave is itself a delivery of that id, and the step rejected it, the id leaves at that commit though the new entry names it. No harm comes of it: that commit ran nothing, so there is no work that a later delivery could do twice. But a run without the option drops by count, with a horizon for
  each: it may leave more ids in the index (an id horizon of 1 and `R` = 3: two commits have their entries, and one id
  is left; so too a rejection of a store written before `turned`, whose id is in its entry alone), or fewer (`R` the
  shorter). The records are at most the ids, a record being found by its id: they are counted as a check of that.
  Since `ξ` is stored and the readings never go back, an entry once
  past its `ξ` never counts again, whatever `E` a later run has: a restart that raises `E` returns no entry to the count
  (the run: capacity 1, `E` = 60 s, `σ` = 5 s; conversation 1's record committed at 0, `ξ` = 65 s, kept by the model in
  its `last`; at 66 s it is outside the count and conversation 2's record is committed, `ξ` = 131 s; a restart at
  100 s with `E` = 600 s counts conversation 2's entries only, one id against a capacity of 1; with the expiry
  recomputed from the reading run's `E`, conversation 1's would count again, two ids). A new id that finds the port
  full is deferred, and a unit with more ids than the capacity, none of them recorded, is refused (a retry of a
  recorded unit is answered from its record whatever the capacity: the index is read first, 3.7, L9a). On a
  `dedup` port the ids and the records are the 0.1 instance's, so the 0.1 runtime's retention (`prune` and
  `pruneRecords` in `runtime/index.ts`, by count on every other port) gains this rule by age: built with M4c, where
  `τ`, `ξ` and `σ̂_c` are stored once per commit, in its entry of the response index (below), and each id and record
  reaches them through its commit's entry (what one commit added leaves together, but for an id that a later commit took too, which leaves with the last of them, as above; so one copy per commit is enough;
  the ids an earlier run kept with no entry are stamped by the first commit under the option as one commit, at its
  reading, and so are the entries such a run wrote with no `ξ`; a request with ids on the port that finds any of them
  not stamped makes that commit first, an observation commit, before its admission, so that a deferral, which
  commits nothing, never counts them from a reading that moves with each retry, 3.7), and the 0.1 runtime drops an aged port's ids and records only by the groups the durable runtime names,
  through a channel as internal as the option (`ageOf` in `runtime/age.ts`, keyed by the options object the durable
  runtime gives the 0.1 runtime; the 0.1 runtime's public `RuntimeOptions.retention` has no such field and refuses a
  key `age` with a TypeError). Until item 9's M3 builds OI-11's arrival expiry check, `aged` is an internal option of the durable runtime,
  not one of its public options: a field of an internal options type that the `DurableRuntime` constructor takes beside `DurableOptions` (in
  `runtime/durable/index.ts`, which no export path of the package reaches: `package.json` exports `./runtime` and
  `./runtime/http` only), absent from `DurableOptions` and so from `DurableHttpOptions`, and refused by `serveDurable`
  when a host passes it anyway (a TypeError at its start); M4c builds it and its gate `retention` drives it through
  that internal entry, but no host can turn it on. M3 turns it on for the rr ports together with the expiry check,
  which is what makes a late copy refused (monitored) instead of run, so no deployment runs an aged port without the
  check (decided under the owner's standing approval, 2026-12-21; built with M4c, the check and the turning on with M3).
  `expiry + skew` is at most `AGED_MAX` = 2^48 ms (a RangeError when the runtime is made), and a reading at which the
  expiry instant `ξ` a commit would store is not a safe integer is refused with a RangeError before any step and
  before any commit (the stamping observation commit included), after the response index is read: the reading still
  raises the floor, and a retry answered from the index, which stores no `ξ`, is answered (the payload's canonical
  form takes safe integers only; `B + E` is at most that `ξ`, since `B` is a dropped commit's `τ + σ̂_c`, its `τ` a
  reading not above the floor and its `σ̂_c` at most `σ̂`);
- `exch`: the exchange id of each `key exchange` port;
- `gen`: the generation of each timer and timeout (`due` is rebuilt from `state`, `gen` and `genTop` by `reschedule`). The
  timeout of a conversation and the timer of an entry of a map have a name of their own, with the key, so there is no end
  of these names. Such a name leaves `gen` once its timer is not armed;
- `genTop`: the highest generation of a name that left `gen` so (absent: none did). A name that is not in `gen` begins
  above it (section 6.5 of durable-l0.md, "Timers and their generations", has the proof that no firing of before is taken
  for the timer of a later conversation);
- `inflight`: per queue, the outbox keys of the unsettled messages, in queue order. A queue with none has no entry;
- `rules`, of a program with a clock in a named zone only: the hash of the rules that each such clock reads, with its
  type, zone and release (item4-proof.md 5.8). The instance keeps the list of the module that took its last step, and a
  run whose module has another list takes no step on it (3.7);
- the ledgers of PO11 (`lagged`, `outside`, `tz`, `late`, `read`), and the breaches found by the step and not yet reported
  (section 10.2, F3);
- `near`: per provides queue, the messages of which a copy may still come (Lemma CP, section 4.7): each message first
  taken there, with the count of messages first taken after it; it is dropped when the count passes the lemma's bound. A
  copy, also one out of place, changes nothing in it. `forgot`, optional: the ports where the horizon has dropped a
  message, its id from `seen` or its answer from `turned`, while a copy of it may still come: the bound is wider there
  from then on (Lemma CP3);
- `responses`: per port, the last `R` commits that took inputs on it, across all its conversations, in order; each
  entry holds the commit's conversation, every input id it took (one, or all the ids of a unit, 3.7), and the key of
  its commit record (the response index; `R` is the response horizon, configurable, default 64, decision Q10). An id
  is matched with its conversation (the key the model's `dedup` matches on with the id, `Semantics.deliver`). The
  index counts commits, not inputs or conversations: a unit is one entry whatever its size, and the retention is at
  most `R` commit records per port however many conversations there are. It is what lets a retry be answered from
  its commit record (3.7) across a restart, and what the deletion rule (3.4) reads. With it, per port, the payload
  counts the entries the index has dropped (`evicted`), which keeps Q10 across a change of `R` (3.7). **On a port with
  retention by age** (built with M4c) the index keeps each entry with its commit's instant `τ` and expiry
  instant `ξ` until it leaves with its commit's ids by the rule above (past its `ξ`, and on a `dedup` port once the
  model keeps none of its commit's records), never by count, and `R` is not applied there: the capacity bounds the ids
  its entries hold (a unit takes one slot per id), and a drop by expiry is not counted in `evicted` (it drops nothing
  that an accepted arrival can need, L9a); an input with no id (a request without `Message-Id` or `Idempotency-Key`)
  adds no entry there, since no retry can name it (the index is read by ids) and the capacity bounds only the entries
  that hold ids (on a port without the option it takes one of the `R` slots, as before); the payload keeps, per such port, the newest reading stored for it (its
  mark: the reading of every commit on the instance, and of every refusal by item 9's expiry check on the port, which
  is answered only after an observation commit stores it, 3.7), so that the reading never goes back, also across a
  restart and once every entry has expired; within a run, the runtime also keeps in memory the newest reading it has
  taken on the port (at a commit, a deferral, or an expiry check that passes), its **floor** with the mark; and beside
  the mark `σ̂` and the drop bound `B` (above), which survive a restart and a change of `E` or `σ` in the same way;
- `lost`, optional: the units settled `lost`, the messages settled that their receiver turned away (3.5), and the units settled `taken` by an answer that was not read whole (durable-l0.md, L0-F27), that the host was not told of yet (item9-proof.md 3.12); `callers`, optional: that an id was
  recorded under its caller (3.13 there); and `needs`, optional: the names of what a reader must know. This version writes one name, `inst.broker`, in an
  instance with a port with `redeliver` (3.14 there).

The names of these members in the store are the keys of `MEMBERS` (`runtime/durable/index.ts`), which the type of the stored payload keeps
complete. A later version gives a new member a name that is not among them, with no dot in it, and not `outbox` or `commit` (item9-proof.md 3.14, 1).

The executor also keeps, in memory only, per instance, `acked(x)`: the keys of the commit records whose input it
acknowledged (first or again) since its last commit on `x`. It is lost at a crash; the restart stands in for it (3.4).

### 3.3 A step

```
STEP(x, a)                                   a: a delivery (port, message, values, id, key), a timer, a timeout
  1  D := read(x)
  2  CHECK(x, D) or stop                     the check before acting
  3  P := the payload of D (or the initial instance, as Runtime.instance makes it)
  4  r := the 0.1 step on P and a            receiveIn / fireIn / timeoutIn, then apply: Semantics.step (PO17)
  5  if r is refused or throws:              violation, runtime error, reentrant, the clock went back (x owed, 3.9)
       if the monitors changed P's ledgers: an observation commit (3.7); report; return
  6  T := S' (v+1, c, P', man), C' (response, trace entry), O'1..O'n (the messages r appended, in order),
          K = the keys of live(D) that the deletion rule releases (3.4);
          live(S') marks `acknowledged` the commit records of acked(x) (and, on the first commit on x after a
          restart, every `pending` one of an earlier run)
  7  res := commit(x, v, T)                  χ1 before; χ2 inside (SA1 makes it χ1 or χ3); χ3 after
  8  CHECK(x, read(x))                       the check after every commit attempt, whatever res
  9  if res = conflict: report; return       with one executor, a conflict is itself a breach (K0)
     acked(x) := { }                         res = ok: the marks of line 6 are durable
 10  ack a with r's response; acked(x) += C' χ4 before; χ5 after
 11  CHECK(x, read(x))                       the check after every effect (new: section 5.4)
 12  reschedule the timers of P'             χ6 after
 13  report the breaches of the step         χ7 after (onBreach, PO11)
 14  wake the publisher of each queue that got entries
```

Lines 1 to 11 run inside the instance's exclusive window; 12 and 13 run as 0.1 runs them (`reschedule`, `attempt`).
A step that replays a `dedup` copy is a step like any other: the replay appends copies of the recorded replies to
the queue (`Semantics.deliver`, `outcome: "replayed"`), and they become outbox entries. The step adds `a`'s id to
the response index of `P'` and `a`'s conversation (3.2). Every commit of the executor on `x` (a step, a settlement, an observation commit)
carries the marks of `acked(x)` as line 6 does, and empties `acked(x)` when it returns `ok`; the marks cost no write
of their own.

### 3.4 The check

```
CHECK(x, D)                                  passes iff K0 to K5 hold
  K0  when this executor holds an expectation for x (the commit id it last read in a passing check, or last
      wrote with res = ok; a conflict leaves it; section 5.3): the state record's commit id is that one
  K1  D has at most one state record; if it has none, it has no record at all
  K2  the keys of D's commit records and outbox entries are exactly the keys of S(x).man.live
  K3  each of those records hashes to its hash in live
  K4  live holds the commit record (x, v, c) of the manifest, and no record in live has a version above v
  K5  the outbox entries of commit c in live are n, and their sequence hashes to hout
  K6  the store's generation F is the executor's (durable-op6.md R2); if it is higher, the check is fenced: the
      executor stops, as if it crashed, and reports no breach
```

A breach names: the records missing (in `live`, not in `D`), the records extra (in `D`, not in `live`), and the
effects (section 5.5). After a store breach the instance is quarantined: the runtime takes no further action on it
(decision Q12), and the breach goes through `onStoreBreach`. That holds of an entry already going on, too, when a callback
of the host in it (a `log`, a clock, a counter) took another entry that found the breach: right before its commit, right before each
effect (an answer, a hand-off) and at its end an entry looks for the quarantine, as for the stop flag, and ends with that same
breach, which is not reported again. No entry must commit there. Whatever it is (a step, an observation, a finding, a count of
copies, a settlement), nothing that needs the commit
has gone out: the acknowledgement, the hand-off and the reports come after it (3.3, 3.5). So the run that does not commit
is, for every lemma, the run that crashed right before the commit; and one that did would write over what the breach
names, on a read whose check a later one has contradicted. No entry answers there either, one that commits nothing included (a retry
the index answers, a deferral, a refusal). What it has sent before the breach was found, on a read whose check passed, stands: the
run is, for every lemma, the one that crashed right after the last effect sent, and what it did not send is what a crash there
keeps back. An answer not given leaves its sender to ask again, and it is refused as of a quarantined instance; the breaches a commit
recorded and nobody was told stay in the payload (F3); a refusal is told to nobody, `onViolation` included. An answer sent before the
breach is found (an acknowledgement whose check then fails, or a step whose timers are being armed) is not taken back: the entry's error
says that the instance is quarantined, not that the step was not taken. A hand-off under way when the breach is found writes no further
try (`HandOff.live` is false): what its earlier tries did stands, and its unit is in the breach's report as one that may have been handed.

**The deletion rule.** A commit deletes only keys of the live set of the state record it read after a passing check
(line 6), and of those only the ones the live set **releases**:
- an outbox entry marked `settled`. It is marked by the settlement commit of the publisher that handed it (3.5),
  after the hand-off and after the transport settled it;
- a commit record without an input (a timer, a settlement, an observation commit), other than the commit record of the
  state record the commit read (D1): it answers no one. The commit record of the state record a commit reads is never
  in that commit's `K`; it is released by the next commit. It is the one record that only a commit computed from a
  later state record can delete, and it is what keeps two faulty commits from cancelling each other's witnesses
  (P5, docs/design/durable-p5.md, which shows the cancellation without it);
- a commit record with an input that is marked `acknowledged` and whose entry has left the response index (`R` later
  commits took inputs on its port, in any conversation; on a port with retention by age, the entry left by the age
  rule of 3.2, Q10 amended). It is marked by the first commit, after the acknowledgement, of the
  executor that gave it (`acked(x)`, 3.3); a record of an earlier run is marked by the first commit on `x` after a restart, whose
  check passed after that run's generation was fenced (section 7).

A key held by a later run (durable-op6.md, R4) is not released (**D2**): the first commit of a run holds every
unsettled outbox entry and every unreleased commit record of an input from a VIZ sender that it read from a lower
generation's state record, and a hold is lifted only once the record's receiver has shown that it refuses the lower
generations (the settlement of the run's own answered hand-off, or a request of the sender whose echo `Viz-Fence` is at
least the hold's generation). The same commit leaves a tombstone in the manifest (durable-op6.md R6, decision
O5) for a record of a client outside VIZ, or a unit for a peer outside VIZ, that a lower run may still act on; a
tombstone keeps no record and adds no clause to this rule.

So a record is released only by a commit made after the effect it served, by the executor that made the effect, and
deleted only by a later commit still, whose check before acting passed after the release. Section 5.5 needs exactly
this. The response of an acknowledged input is kept through the horizon, across restarts (the records are in the
store, the index in the payload), so a retry can be answered from it (3.7, Q8): this closes a gap of the first draft,
in which the next commit (a timer, a settlement) deleted the record of a step whose acknowledgement was lost, and
the retry could not be answered as the step had answered. The cost: up to `R` commit records per port stay live,
and the commit record of the previous state record (D1), and their keys are in every manifest (`live`), which grows
with `R` and the number of ports. On a port with retention by age the bound is the capacity instead (by default the
id horizon, 4,096): up to that many commit records of the port live, and their keys in every manifest of the
instance, while the reading has not passed their commit's stored expiry instant `ξ` (on a `dedup` port, or while the
model keeps a record their commit made).

### 3.5 The publisher

One publisher per queue (a port, and a conversation on a keyed port), sequential (decision Q9):

```
PUBLISH(x, q)
  1  D := read(x); CHECK(x, D) or stop
  2  u := the first unit of q in D: of the oldest commit that has an unsettled entry on q, the first one, if it is
     marked `alone`; if it is not, all of them (Q1)
  3  if u may have been handed before (it was at the head when the process last stopped, or an attempt of this run
     has no word): count the copies of the entries that are not absorbed (4.7), and if there is one and D has a later
     entry of u's commit on q, and the contract is not `order none`, tell that it may be a copy out of place
  4  hand u to the transport                 π1 before; π2 after
  5  CHECK(x, read(x))                       the check after every send
  6  wait for the transport to settle u      taken by the peer, or lost after its tries (http.ts, send)
  7  STEP-like settlement commit (read, check, commit, check): P' = P with u removed from q (rule 2 or 6),
     live marks u settled                    π3 after
  8  CHECK; continue with 1
```

The next unit of a queue is handed only after the previous one's settlement is committed. Section 4.7 shows why
Theorem 1' needs this; Theorem 1 does not.

Line 3 looks for a later *unsettled* entry of the commit, and the condition (a) of Theorem 1' speaks of a later unit of it.
On a queue that keeps its order the two are the same while `u` is unsettled, as it is at line 3. A later entry is handed only
after `u` is settled. What settles an entry without an answer to it settles the earlier ones of its queue with it (a lazy receipt,
a contract timeout), and the operator settles the head alone. So no entry behind an unsettled one is settled, and `D` is enough to decide (a).

STEP marks an entry `alone` when it appends it to a queue of a port with `redeliver`. The entries of one commit on one
queue have the mark all or none, since one contract made them. So a broker's adapter gets each message in a request of its
own, with the names of the delivery that an answer is about.

Line 3 speaks of what may have been: at a restart the run does not know whether the stopped one made the hand-off (a stop at π0 or π1),
and it counts, and tells, what may be a copy (too many, never too few). In this run it knows of its own attempts. An answer `unsent` says that an attempt sent nothing
to anybody, which a transport knows when no connection was made (the host refused it, or has no such name, or the time was over before). Then nothing is settled, `u` is handed again, and
the attempt is as if it had not been made: when it was the first one that any run can have made of `u`, the next one is the first, and is not counted; else what was counted for it stands for the next one. So a receiver that is down for a while
gives no copies and no breach.
*Why that is safe.* A copy is a second message that a receiver can take, and an `unsent` attempt gave it none, so the copies are those of the attempts that are left, which line 3 counts as before. No rule reads such an attempt: line 7 is not reached, so `unsent` settles nothing, neither for Lemma U nor for the verdict on the answers to one message (L5 of f9-redelivery-proof.md 9.4), which goes by settlements alone. It does not put `u` in `unknown`, so a `lost` that comes later can settle `u`, rightly, since the
earlier attempt reached nobody; and it takes nothing out of `unknown` either, where an attempt before it did reach somebody. The rules that read "handed" (the lazy receipt, and those of f9-redelivery-proof.md 9.4) leave `u` out while each attempt of it was `unsent`, in this run. That is exact: such an attempt reached nobody, so no peer has `u`, and no run of the model in which the peer took it has these inputs. A message of the peer that would show its receipt all the same is one of a peer that broke its contract. After a restart the first unit counts as handed, since what the stopped run did is not known. A request that was written, in whole or in part, is never `unsent`: from the moment that the connection is there the answer is `unknown`.

A publisher is of the run's memory, and there is no end of the queues, one for each conversation. So a publisher is let go once every unit that it
handed is settled, and there is nothing to hand: by line 1 of its own turn, which finds no unit; and by the turn that wakes the publishers of `x`
(line 14 of STEP, a wake), of each queue with no unsettled entry in the `D` just read. So after an entry that is not cut, the publishers of `x`
are those of the queues with an unsettled entry, and those with an attempt under way.

*Why nothing is lost.* All that a publisher knows (the copies counted, the hold, what was heard of its attempts) is of units that are settled, and
no entry comes back. A turn of it that waits for a function of the host, `copies` say, finds that it is over, and hands nothing: letting
it go ends its last attempt, whose number is of the run and not of the publisher, so no attempt of the publisher made after it on the queue has the
same one. An error that cuts a turn marks the publisher that made the attempt cut, and not one that the turn had before. While an entry has the
window of `x`, none is let go, since the operator's settlement (11.5 of durable-op6.md) compares the attempt of one.

*An attempt under way* whose unit something else settled (a lazy receipt, a contract timeout) keeps its publisher until its transport answers. A
transport that has no answer to come does not keep it: one that waits between two tries is
told (`HandOff.ended`), and one that asks before its next try hears that the attempt is over (`HandOff.live`). (Where an error cuts the entry after the commit that settled `u`, before the publishers had their turn, it is told both
once an entry has given them one: `x` is owed it, rule O of 3.9.) So what is kept is bounded
by the requests under way, however long a receiver asks a transport to wait. A transport that never answers, and never asks, keeps
its publisher for the length of the run.

The request may still be out when the transport is told, and the answer to it can say that the run is fenced. So `fenced` is heard of an attempt that is over because
something else settled its unit, once, and after its publisher is gone too; of any other answer nothing is left to do, since the unit is settled. (Where that publisher has
handed the queue's next unit meanwhile, a late answer is one of an earlier attempt, and is not heard: the answer to the next says it. Nor is a second answer of a transport that gave its own,
nor the answer to an attempt whose unit the operator settled, 11.5 of durable-op6.md. A run that is fenced and hears none of these finds it at its next hand-off to that receiver, and in any case at its next commit, which its own store refuses.)
A transport, or a function of the host, may ask from anywhere: within an entry, the window of `x`, or the settlement of that same attempt. So the question itself
changes nothing: the publisher is let go in a turn of the event loop of its own, when no entry runs, nothing goes through the publishers, and no function of the host is waited for.
Where the question, or `ended`, was within the hand-off itself, the publisher's turn goes on with the queue once the transport has returned, since no answer may come.

*A unit that its receiver turned away at each try, and that a later message of the peer settles all the same.* The peer said that it did not take `u`, and then sends what only a peer that has `u` may send. One of the two is false, so it broke
its contract (EA1), which the notice says, and the runtime cannot know which. The message is by the contract a receipt, and the commit of its step settles `u`, so `u` is not handed again: when the peer in truth does not have it, it never gets it. What the
transport says (`HandOff.away`) lets the host know: that each try so far was turned away, or never made, so that none can have arrived. It takes that back before the bytes of the next try leave, so an answer that is still to come leaves it untold. The commit
that settles `u` then writes its messages in the list `lost`, with `rejected`, which means there what it means for a message that the receiver rejected or refused: not taken, and not handed again. So Lemma N, below, holds of it too, and an older version that reads the payload tells the same words.
Nothing is written where an attempt of `u` is in `unknown` (an earlier run's is), where an answer of these tries is of a stale run of the receiver (R3), or came without verified fencing headers on a port that is bound now (11.2 of durable-op6.md): each of these asserts nothing.
Each answer is judged so at the commit that settles `u`, whatever was found when it came: by the fence that this commit writes, which has the run that sent the message, and by the binding of the state that it reads, since a message of the peer binds no port. Both may have changed since the answer came.
Line 7 judges the answers of a unit that it settles `lost` by the fence of before its commit. There it is a refusal of `u` itself that raises the fence, so by the one after it a unit refused by a run of the receiver, and then by the next run, would be `unknown`, and never settled `lost`, though each try of it was refused.
Here it is a message that says that the peer has `u`: the run that sent it may have what an older run turned away, so the notice, which says that the peer broke its contract, rests only on words that no newer run outdates.
So the runtime keeps what turned the attempts before the last one away, also those of an attempt that then made no connection: of each store the oldest run, since a fence above any run of it is above that one, and whether an answer came without headers.
Where an attempt before was not said to be turned away, nothing is written. Nor where the message settles a part of `u` while the attempt goes on for the rest: the next
try carries that part too, so it may still arrive. (An attempt that a VIZ receiver deferred is over, and only the rest is handed again: there that part is written.) What a transport sets that is not of the form of `away` counts as not set. Nor after a contract
timeout, which is no word of the peer, and which a component may reach with a peer that keeps its contract: `u` is not handed again then either, and the component has the timeout. The better end state is an open item (durable-l0.md 6.6).

*Open: a refusal by a run that is stale by then.* Both rules ask more than the proof needs. With keys, and under NR, a verified refusal proves that no VIZ receiver takes the try that it answers, whichever run gave it (Lemma AT (b), durable-op6.md 11.4).
So a unit each try of which was refused so could be settled `lost` in both orders: where the instance hears of the newer run after the refusal of the older one, as today, and where it has heard of it before. There its outcome is `unknown` today, and no later refusal settles it: nothing is lost,
and the unit waits until its receiver takes it, or the operator settles it. The notice could be given for such refusals too. The way to close it: line 7 and the notice judge a refusal whose signature verified (`Peer.verified`) by Lemma AT, and any other one by R3, as now.

What `serveDurable` keeps by the queue goes with the publisher: the refusals of a unit, the errors of its tries, and the wait of 11.5 with its
timer. That timer's wake was to hand the unit that is settled. The wake for what `x` owes is another one (3.9), and each other queue has its own wait.

Line 8 is a loop, and not a call from inside the settlement: a transport that answers at once does not fill the stack with one call for each unit. If something throws out of a hand-off all the same (a full stack of the host's), the publisher is free at the next entry, and the unit's outcome is `unknown`.

Line 6's answer may also be `unknown`: the transport gave up without knowing (roadmap-1.0.md D-FT-1). `u` then stays
unsettled, its outcome unknown, and is handed again. A `lost` answer says only that that attempt was never written, so
line 7 settles `u` lost (rule 6) only when no other attempt may have reached the receiver: not after an attempt
answered `unknown`, not for a unit an earlier run may have handed (the head unit of its queue at this run's restart),
not for a held unit (R4, O3), and not before the run's first commit on `x` after a takeover (the state record read is
of a lower generation). Once that settlement is committed, `onNotice` tells the host of the unit lost, and why (the last
answer with its code, or that nothing was sent). The payload that the settlement commits says it, in an optional list (`lost`: the commit, the
messages, their port and the transport's words), and each later commit keeps what it says until the host has been told, as it keeps the breaches not
reported (F3): so no error, no other commit and no end of a run loses the notice (Lemma N, below; item9-proof.md 3.12, 2). Otherwise `u` stays unsettled, its outcome unknown, and is handed again. An `unknown` answer
need not be committed: the next run takes the head unit of each queue at its restart as one whose outcome is unknown,
in memory, before any callback of the host (`Mem.unknown`; Lemma U, below). R4's hold does not carry this: the stop
records of the earlier runs lift it (O2 (b)), at the first commit after a clean stop. When the settlement commit does
not commit because the store or the clock threw (not a breach, not this run's stop), the publisher is free, `u` is
reported `unknown` and handed again, and the outcome of that attempt counts as unknown, unless its answer was a `lost`
already judged to settle `u` (before that it may be a stale run's, R3, which is no answer). The same holds of an answer
that came before a check of line 5 that could not read. The attempt is heard as any other (4.7). When the store or
the clock throws in the count of line 3, nothing was handed either, and the publisher is free: the next wake counts
again, unless the count was committed (what threw came after its commit, in the check). A count committed stands for
the next hand-off of `u` in this run, which is the one it counted, and its breach, if any, is reported at the next entry
on `x` that reads the store, once (rule O, 3.9).
(A crash there loses the note, and the next run counts one copy more: a count too high, never too low.) The count's
breach is reported before line 4, and the
host may take steps from that report: line 1 is made again after it, and only what is left of `u` is handed. (So a part of `u` that a message of the peer settles from there is carried by no further try, and the rule for a unit that was turned away at each try, above, writes it.) A 503
(`deferred`) or a 403 `runtime.peer_unauthenticated` of a VIZ receiver (its answer's fencing headers verified,
durable-op6.md 11) is neither `taken` nor `lost`: `u` stays in flight, outside the transport's `attempts`, and is
handed again at the answer's `Retry-After` (a deferral; the body's `retry_in` when present) or after `retryDelay` (the
403, reported through `onNotice`); it is never settled `lost`
(decided 2026-12-21, durable-op6.md 11.5; built with M4c: the transport's answer `deferred`, on which the publisher holds
the unit until the adapter releases it at that instant, `onDeferred`, and nothing is committed). The 503s a durable
receiver gives today are those of `serveDurable` for a deferred delivery (an opening beyond the port's
`max + 1 + 64` entries, a message on whose queue too many are in flight, C4r: durable-l0.md 6.7) and, since M4c, the
deferral of a new id on a port with retention by age (3.7, reason `retention`, with `retry_in`).

**Lemma U (a loss is a loss).** Line 7 settles `u` lost only when no attempt of any of the entries it settles reached
the receiver, given that the transport answers `lost` only for an attempt that was never written or whose every try an
answer proved not taken (the transport's contract, D-FT-1). It rests on no hold and no stop record.
*Proof.* Take an entry `e` settled lost by run `h`, and an attempt `a` of it that is not the one answered. (1) `a` is of
run `h`. The publisher is sequential and an attempt keeps it busy until it is answered, so `a` was answered `lost`
(not taken), `deferred` (a verified answer that takes nothing, 11.5 of durable-op6.md), `fenced` (the run stops: no
settlement), `unsent` (nothing reached anybody), `unknown` (an answer that is no answer, R3 or 11.2, included), `taken` with a settlement that did not
commit, or by an answer that the store or the clock cut before it was judged; the last three put `e` in `unknown`,
which only `e`'s settlement empties. An `e` in `unknown` is not settled lost. (2) `a` is of an earlier run `g`. A run hands
only the head unit of a queue, and the next one only once every entry of it is settled (Q9). Which entries make a unit is
read from the entries alone: their commit, their queue and the mark `alone`, which no commit changes. So it is the same in
every run, also under another version of the program. `e` is unsettled in the
state `h` read at its restart: that read follows `fence(h)`, `e` was committed when `a` was made, and nothing unsettles
an entry. Each entry before `e`'s unit in its queue was settled when `g` handed `e`, in a commit that `h`'s read
descends from (P5 (b)), so `e` is in the head unit there, and `h` put it in `unknown` before it handed anything. An
attempt `g` makes after `h`'s restart (a paused run's) is of a unit that was the head at `g`'s last pass, so the same
holds. ∎

The lemma says nothing of the hold: whether R4 still holds `e` when the answer comes does not matter. Before, the
second case was argued from the hold ("the next run is in the takeover case, then holds `u`"), which was true until
O2 (b) gave the hold a lift with no answer of the receiver: after a clean stop, the count's own commit raised and lifted
it, and the first attempt answered `lost` settled a unit the peer had taken. The cost is O3's: a unit an earlier run may
have handed is never settled `lost`, so while its receiver refuses it or is unreachable its queue waits. That holds of
a refusal that never ends too (the 422 of 3.7, or the 500 `runtime.recorded_not_run`, given to a unit an earlier run may
have handed): waiting is chosen over losing, since the refusal proves nothing of the earlier attempt's receiver. The
adapter bounds what the wait costs and tells the operator once per unit (durable-op6.md 11.5): a unit answered
`runtime.recorded_not_run` is not handed again in the run; one refused is handed again after waits that double up to
1,024 times `retryDelay`, each hand-off counted where 4.7 counts it. The queue then moves by an act of the operator
(durable-op6.md 11.5, `settleUnit`; what would move it with none is an open item, PA-3).

*The operator's settlement.* It settles the unit `taken` or `lost` in the place of line 7, on OU instead of on an
answer. The lemma holds of it by OU: "no receiver took it and none will" is its conclusion, for every attempt, of this
run or an earlier one, answered or not, the one under way included; and what the runtime can check of that it does
check, that no earlier run without a stop record may still hand the unit. Everything else that the proofs ask of a
settlement holds of it as of an answer's: it is one commit after a read and a check, of the head unit whole (Q9: nothing
of its queue was handed after it, so the order of the queue is kept), and it takes the model's rule 2 or 6 for its
messages; it raises no fence and learns no peer (R3 and Q16 rest on answers), and a hold stays with its record until
R4's or O2 (b)'s lift, as with a lazy receipt (D2 keeps the record). The attempt it ends, the last one of the unit, answered or not, changes nothing
after it: its token is no longer the publisher's, as that of an attempt whose unit a step settled, and no later attempt
has it. No attempt of this run comes between the operator's word and the commit: the publisher's token is compared with
the one of before the log line right before the store's commit, after the last callback of the host. The
mark of line 4 of RESTART is of the entries of the unit, not of its queue, and goes when they are settled, whoever
settled them: the next unit, which no earlier run handed (Q9), is neither unknown nor a copy.

Gate `settle`, with a mutation for each case, and gate `peer-waits`
over HTTP.

**Lemma N (a unit settled lost is told).** Let `c` be a commit on `x`, applied by the store, that settles a unit `lost`. (a) Until some run has told
the host of it, every payload of `x` at or after `c` has it in `lost`. (b) A run whose check reads such a payload, and that goes on to the end of the
entry, or of the restart, that made the check, has told the host of it by then; so has the run whose commit `c` was answered `ok`, once it goes on so far. (c) No run tells it twice.
*Proof.* (a) By induction on the commits of `x` from `c` on. `c` writes it. A later commit is computed from the payload of the last one (its version is
compared, SA1), and keeps every unit of `lost` but those that its own run has told. (b) The check puts in the run's memory what the payload's `lost` has and
this run has not told, and so does `c`'s answer `ok` with what `c` wrote. When the check passes, the entry pays what `x` is owed (rule O, 3.9), and so does the restart for every
instance, or it is the check after a settlement: each tells everything in that memory, at its end. When what makes the run check, or what it does before the payment, throws, `x` is marked, and the next entry pays. When the check finds a store
breach, the run acts on `x` no more, and tells it there, after `onStoreBreach`. (c) A unit is taken off the memory, and noted as told, before the host is called,
and the note is dropped only when a commit has dropped the unit from the payload. ∎

It rests on no order: what the host does from a notice, or from `schedule`, may commit on any instance, and the marks of the others stay in their payloads. A run that starts while the last commit of `x` is one from
before the telling tells it again, as it does a breach (F3), and an instance quarantined at each restart tells at each. **What cannot be told**: the store loses or alters the
state record of `x`, so that no payload at or after `c` can be read, and the run that settled the unit ended before the telling, or its commit's answer was lost. Then
nothing says that the unit was lost: this is a store breach (SA1, SA3), reported as one, and what the store lost is not known to anybody. Gate `losses` of `test/instance-key.ts`: one or two of the faults that a run may meet at
a commit, over two instances, with a host that enters from the notice; with `--all`, every one and every two of them at every commit.

### 3.6 Restart

```
RESTART
  1  take a generation h (section 7); fence(h) before any read (R5); open the engine (recovery, section 6.5, up to
     the seals of durable-op6.md 4.4)
  2  X := list()
  3  for each x in X: CHECK(x, read(x)) (no expectation: K0 is skipped); a breach quarantines x and is reported. A payload
     that needs what this version does not know ends the start, before step 1 when it is there then (item9-proof.md 3.14)
  4  for each healthy x: rebuild the Instance from the payload; mark the head unit of each queue "may have been
     handed", its outcome unknown (Lemma U), on every instance, before anything below calls the host (from here on an
     entry is taken); report a wall clock behind the largest instant the store holds (Q7); re-arm every timer and
     timeout from due(x) with its persisted generation; report the breaches the payload holds as pending (F3); start the
     publishers; the first commit on each x will mark `acknowledged` the `pending` commit records of earlier runs
     (3.4) and hold what those runs may still act on (D2); an earlier run still running is fenced (durable-op6.md: its
     late effects are refused, or come before the hold's lift)
  5  accept inputs
```

Every instance is checked before the runtime acts on any (the design's restart point). Step 3 also covers an
instance that only a partial first commit created: `list` returns it by the records it left, and K1 or K2 fails. An
entry a host makes before step 4 has noted every head unit, from the report of a breach of step 3 say, is refused:
Lemma U rests on those notes. The same holds for ever when the store throws in steps 1 to 3: the run takes no entry. The
timers are armed before the reports, since a step the host takes from a report may start a timer again, with a later
generation. An error in step 4 on one instance does not cut the others'. A store breach (the store gives another
state than the one step 3 checked) quarantines that instance and is reported, as in step 3, and the restart returns. An
error of the store or of the clock is thrown at the end, and that instance stays owed (rule O, 3.9); the run takes
entries all the same: the HTTP adapter reports the error, serves, and wakes the instance after `retryDelay`. An error
of the host in step 4 is thrown in its place when there are both, and the adapter then does not start.

An instance stored under other rules of a named zone (3.7) is checked, its breaches reported and its units handed, but
no timer or timeout of it is armed, and a notice names it, once in the run.

**The wall clock (Q7).** Without a clock of the host, a step back of the wall clock is a notice, one for each. It is
found at a reading, against the monotonic clock: the wall clock reads less than at the last reading, or it advanced
since by less than the monotonic clock did, by more than 50 ms plus an eighth of the time passed. The tolerance is what
a clock that nobody set back can lose. One that is slewed runs slow by a bounded rate. Two figures are taken here, and
both are assumptions, not checked against a source: at most 500 parts per million where the kernel's clock discipline
sets the rate, and about 8% for a daemon that sets it itself. An eighth is above both. A clock slewed faster than that
gives notices that say it went back; nothing else would change. The 50 ms cover a wall clock that moves in ticks (up to
16 ms) and rounding; a pause between the two reads makes the time passed look shorter, never longer. A step back within
the tolerance that still leaves the clock ahead of the last reading is not told from a slew, so it gives no notice. A
host that reads the clock from the notice does not get it again. No step rests on the notice: model time is monotonic
whatever the wall clock does. Gate `clock`, with a mutation for each part of the tolerance and for its size.

### 3.7 The other entries

- **An instance stored under other rules of a named zone** (item4-proof.md 5.8, Theorem 3): a message, a unit, a timer,
  a timeout and a tick are refused before any step (`runtime.tz_stored_mismatch`; over HTTP 503 with `Retry-After: 60`,
  which a durable VIZ sender takes as a deferral, durable-op6.md 11.5; what another sender does with a 503 is its own
  rule, item4-proof.md 5.8), after what is answered without a step: a stale run's request, a retry in the response
  index, a finding. A wake, a settlement and every commit that takes no step go on, and keep the rules the instance has.
- **`settle`** (0.1: the transport calls it) becomes line 6 of PUBLISH and its commit (line 7).
- **`tick`** lets time pass and reports. It changes the state (`now`, the date units) but no model action depends on
  that change being kept: the next step passes time again (`passTime`). It commits only when a ledger of PO11
  changed (an observation commit); that of A5 is compared by clock, also when it was stored by names. At a reading
  inside the ranges of the date clocks and below the instance's instant it is refused as a step is, but before anything
  is observed (a step has observed the host's tz data, A5, by then, and an observation commit keeps what it found), and
  leaves the instance owing (rule O, 3.9): a tick that passed time backwards would let a step be taken before one
  already taken, and `now(D)` go back. Outside the ranges, before them included, it passes no time: the instant stays,
  so no later step is let through, and what it commits is that the clock was seen there (A3), as a step refused there
  does.
- **An observation commit** keeps what a monitor recorded in an attempt that commits no step: the counters' readings
  of a timeline (`observeLines` keeps them at once, even for a refused step), the ledgers. It has no input and no
  outbox entries (decision Q17). For a unit refused whole it is the instance before the unit (the entity's initial one,
  of the instant the attempt made it, when there was none) with what the attempt observed of the clock, the host's tz
  data and the counters: `outside`, `tz`, the readings and the moves back they spent, and the counts of the
  observations; and nothing its members did (po11-proof.md, section 9). One thing is added when the unit was deferred
  past the bound of its queue: the peer's side of that queue after the unit, since the peer sent the messages and moved
  by them though the component took none (durable-l0.md, section 3, "A unit turned away"). Of the two ledgers that
  follow deadlines of the state, `lagged` is not kept from the attempt: the payload knows its occurrences by identity
  until they are absorbed. Of `late` it keeps the entries of the responses that the instance before the unit owes
  (po11-proof.md, section 9, "The responses reported late").
- **A retry of an acknowledged input** (the HTTP adapter, Q8: a request whose `Idempotency-Key`, the message id, is in
  an entry of the response index of its port, with its conversation). Inside the exclusive window: read, check, answer
  with the response of the commit record the index names, add that record to `acked(x)`, check (the answer is an
  effect: 5.4). No step runs and nothing is committed. A retry of any input of a committed unit finds the unit's
  entry, which holds all its ids, and gets the unit's recorded response, for every unit size and every `R`. A request
  whose commit left the horizon `R`, and each of whose messages was answered and not taken, gets that answer too, from
  the list `turned` (3.2; L0-F22 of durable-l0.md): the check, the answer as an effect that acknowledges no record, and
  the check after it. Any other request
  whose id (or any of a unit's ids) is in `seen` but no longer in the index (its commit left the horizon `R`) is not
  run either: it is reported as a breach of the retention (Q10) and answered with an error that says so (over HTTP a 500
  with the code `runtime.recorded_not_run`, which does not say that the request was not taken: a VIZ sender takes it as
  `unknown`, durable-op6.md 11.5). This holds
  across a change of `R`: the payload counts, per port, the entries the index has dropped (`evicted`), and a port that
  has dropped one reports such a request whatever the horizon of the run that reads it, so a restart with a larger `R`
  does not run again a unit whose entry an earlier, smaller `R` dropped. (A payload written before that count is
  judged by its index being full, as before.) On a port with retention by age (Q10 amended, built with M4c) an
  id in `seen` and in no entry of the index is reported whatever `evicted` holds: by L9a it never arises from the
  port's own entries (what one commit added leaves together, and an id that came again with the last commit that took it, 3.2), so the report is L9a's monitor, and it also covers
  the ids an earlier run dropped by count before the option was set. The same holds, on an aged `dedup` port, of a
  copy whose `dedup` record was dropped while its id is kept (Q10's finding on a dropped record, 3.2): a record and
  its id leave together, so that finding too is L9a's monitor there.
- **A new id on a port with retention by age** (Q10 amended, OI-12 (b) of item9-proof.md; built with M4c). It
  comes after the response index is read, inside the exclusive window: a request any of whose ids is recorded (in an
  entry of the index, or in `seen`) is the retry above, answered from the commit record its entry names, or reported
  (an id in `seen` with no entry: Q10's breach; a unit only some of whose ids are in the index: the unit rule below, a
  breach, not run), whatever its number of ids and whatever the capacity of the run that reads it, so a unit
  committed under a larger capacity is answered from its record after a restart that lowered it (the run: capacity
  2, a unit of two messages committed, its answer lost, the sender's attempt `unknown`; a restart with capacity 1; the
  retry finds the unit's entry and is answered from its record, never 422). Only a request none of whose ids is
  recorded reaches what follows. Before any step the runtime reads the port's clock (the larger of `runtime.now()` and
  the port's floor: its mark and, within the run, the newest reading taken on the port, 3.2; a reading of
  `runtime.now()` below the floor is reported through `onNotice`, and the reading raises the floor), sets aside the
  entries past their stored expiry instant `ξ` (gone, or, for those the model keeps, kept outside the count, 3.2), and
  asks for room for the request's ids, one slot per id, in `seen`, in the response index and, on a `dedup` port, in
  its `dedup` records, each bounded by the capacity (all are asked, since the step's outcome is not known before it
  runs: a committed rejection takes an index slot, a taken input a slot in each). If the reading is at most `B + E`
  (the port's drop bound, 3.2: only after a run with a larger `E` than one whose commit was dropped, for at most the
  difference, L9a), whatever the number of the request's ids, or if any store has no room for a unit that fits the
  capacity, the request is **deferred**: no step runs, nothing is committed, no id is recorded, and it is answered
  `deferred` (reason `retention`), over HTTP 503 with `Retry-After` and `retry_in` (milliseconds) up to the first
  instant past the earliest stored `ξ` of the counted entries of each store that is full, and past `B + E` when that
  is the cause (of those, the latest), so that at this receiver its retry is the request, not a copy (a delay in the
  model: refusal-policy.md's lemma W; at the sender, whether its next hand-off is counted as a copy is 4.7's rule,
  which a deferral does not change: durable-op6.md 11.5). One exception, from item 9's M3 on: `retry_in` may be as long
  as `E + σ`, so a request of a client whose own expiry `t0 + E` comes before that instant is refused by the expiry check
  on its return, not delayed (the run: `E` = 60, `σ` = 5, capacity 1, an entry taken at 101, a request with `t0` = 102
  deferred at 103 until 166, past 162). That refusal is sound (the request was never taken) and its outcome is unknown
  at the client (item9-proof.md 3.6), as is a message that stays in the network. Otherwise, a unit with more ids than the capacity can never
  find that room, even on an empty port: it is not deferred but **refused**, with 422 `{"outcome": "refused", "code":
  "runtime.unit_over_capacity"}` (a new code of the registry), reported through `onNotice`, nothing committed or
  recorded (a refusal before the record); as after a deferral, the settlements that waited for the window (one the
  host's `onNotice` answered, say) are run once it is released, before the refusal is thrown. The order is what makes that refusal true: none of the unit's ids is
  recorded, and past `B + E` none is the id of a commit the port has dropped that item 9's check lets through (L9a's
  corollary), so the unit was not taken; at a reading at most `B + E` it may have been (a commit under a larger
  capacity, dropped, then a restart that lowered the capacity and raised `E`), and the deferral answers it, not the
  422. A VIZ sender takes a 4xx of a VIZ receiver as a refusal that proves the unit not taken (D-FT-1), so it settles
  the unit as for any refusal (3.5: `lost` after its tries, rule 6, against the port's loss budget and a breach beyond
  it) and the next unit of its queue goes on: no unit is
  deferred for ever (the unit's size is fixed by the sending program's commit, which the receiver cannot see, so no
  check of the option can exclude it). The exception is a unit an earlier attempt or an earlier run may have handed to
  another receiver: the 422 proves nothing of that one, so the unit waits, and its queue behind it (Lemma U; the
  operator is told, durable-op6.md 11.5). Otherwise the step runs as before, and its commit drops the expired
  entries the model no longer keeps (on a plain `dedup` port of capacity 1, the previous request's, once this step's
  take has replaced the model's `last`) and adds its own at its reading, with their `ξ`. Item 9's expiry check (built
  with its M3) reads the same clock, and its reading raises the floor too; a refusal by it on an instance that has a
  record is answered only after an observation commit that stores its reading as the port's mark (when above it), so
  that a host clock that goes back, within a run or across a restart, never lets through a request the check has
  refused while `E` is not raised (the run: mark 50, `E` = 10, an unseen request with `t0` = 50 refused at a reading
  of 100; the host clock back at 50, with or without a restart in between: the reading is 100, and the request is
  refused again). A restart that raises `E` can admit it (the same request after a restart with `E` = 60: at the
  reading 100, `t0` = 50 is not below 100 − 60, so it passes the check), and that is sound: the refused request was
  never taken and nothing of it was recorded (its observation commit stores the mark only, no action of the model),
  so its later take is a first delivery of a message that was delayed (a delay in the model, by the argument of
  refusal-policy.md's lemma W), whose outcome the refusal had left unknown at the client
  (item9-proof.md 3.6), and an arrival of an id the port has recorded or dropped is answered by L9a (i) and (iii)
  whatever the new `E`. On an
  instance with no record the refusal stores nothing (no record is made for a refused request): its in-memory floor
  covers the run, and nothing of that instance is retained, so no reading there decides the fate of a recorded id
  (L9a); a later take of that request, after a restart and a step back of the host clock, is a first arrival whose
  outcome the refusal had left unknown (item9-proof.md 3.6), and rests on the readings tracking real time (L9a, named).
- **A unit receipt** (decision Q1, EA5). A request that carries a unit of several messages of one queue (the sending
  publisher's unit, 3.5) is taken as one STEP: the deliveries run in order inside one exclusive window, each through
  `Semantics.step` as line 4 runs one, and one commit holds the state after the last, one commit record (each
  delivery's input id, trace entry and outcome, and the unit's response), and the outbox entries of all of them, in
  order. The answer follows that commit and its check. A delivery that is rejected, or refused beyond `max`, is one of
  these steps, as the model takes the message, and the next one follows it (durable-l0.md, L0-F16): the answer is a
  success, and says so of that message, and it is no receipt for the monitors of 4.7. If a delivery of the unit is
  deferred, or its step is refused for a violation or throws, nothing of the unit is committed (what its
  attempt observed is, by an observation commit) and the
  request is not answered with success. Where a delivery is deferred, or its step is refused for a violation, the answer has that
  delivery, and of each before it the outcome alone (durable-l0.md, L0-F27, "Its size"). Where a step throws, the answer is 500
  `"error"`, with no `deliveries` (item9-proof.md 3.6). A deferral counts what was there before the unit, never what its own messages
  leave (durable-l0.md, 6.7). A
  unit whose ids are partly in the response index (some seen, some not) is not one the sending publisher makes: it is
  reported as a breach, not run. A unit of one message is a unit: taken whole in its commit (a unit's commit record),
  or refused whole if its delivery is deferred or refused for a violation, as a unit of several messages is. A `receive`
  retry of a message refused as a unit finds nothing committed, and runs as a first delivery; one of a message rejected
  in a unit gets that rejection.
- **Timers.** `reschedule` arms each timer of the committed state with a new generation; the generations are in the
  payload, so a firing scheduled before a crash that arrives after the restart (an external scheduler) is stale and
  discarded, as in 0.1 (`fire`, `timerGen`).

### 3.8 The crash points

| Point | Where | What the store holds | What is lost |
|---|---|---|---|
| χ0, χ1 | before the commit (after the read, the check, the computation, the external calls) | the state before the step | the attempt; the input is not acknowledged |
| χ2 | inside the commit | by SA1, the same as χ1 or χ3 (otherwise a breach for PO2) | |
| χ3 | after the commit, before its check | the step | the check, the ack, the timers' arming, the report |
| χ4 | after the check, before the ack | the step | the ack, the arming, the report |
| χ5 | after the ack, before the post-ack check | the step | the check, the arming, the report, the ack's mark (the restart sets it, 3.4) |
| χ6 | after the arming, before the report | the step | the report (F3) |
| χ7 | after the report | the step | nothing of the step |
| π1 | before a hand-off | the unit, unsettled | nothing |
| π2 | after a hand-off, before the settlement commit | the unit, unsettled | whether the peer took it |
| π3 | after the settlement commit | the unit, settled | nothing |
| ρ1, ρ2 | inside the restart | what the store held | the restart's work, which starts again |

### 3.9 What a run owes after an error of the store

A commit may be made and the run then fail to read it: the store throws in the check after the commit, or in the read a
later entry begins with; or the commit throws before it is applied; or the clock throws in a step. Nothing is lost in
the store. What may be missing is what the host was to get from the committed state, and three things are its due: the
timers and timeouts armed, the breaches reported, the units handed. (A timer whose own firing is cut is one of them: the
host's timer has gone off, and the timer is still due.)

**Rule O (what a run owes).** *What a run owes the host for an instance is a function of the committed state and of what
this run has done: every timer and timeout of `due(x)`, with its persisted generation; every pending breach of the
payload whose id this run has not reported; the head unit of each queue, under 3.5's rules. An operation of the store
for `x` that throws (a read, a commit, a listing of the stop records), a clock that throws, or gives a reading the
runtime refuses (not whole ms, or before the instance's last instant), in a step on `x` or, in the HTTP adapter, at a
timer, an error of whatever origin that cuts a publisher of `x` before its hand-off (a `copies` of the host that
throws), and an error of the runtime itself (below) mark `x` as owed, whatever entry it cut, and the host is told (`onOwed`). The next entry that reads `x`, passes
its check and is not cut so itself pays, but for the exceptions below (a firing whose step is refused, say): after its
own commit's timers and reports it runs PAY, then hands the units, as
steps 3 and 4 of RESTART do. The mark is dropped once the publisher of every queue has run, not before.*

```
PAY(x)                                       before the publishers of any entry run
  1  if x is not marked `all`: return
  2  D := read(x); CHECK(x, D) or stop       a read that throws leaves the mark
  3  mark x `units`
  4  arm each timer and timeout of due(x) with its generation; once the host has taken a step from line 4 itself (a late
     timer fired at once), read and check again, and leave out those no longer due at that generation (none on an
     instance stored under other rules of a named zone, 3.7: no firing could be taken, so they are no due of this run)
  5  report each breach the payload holds as pending and this run has not reported (F3); then tell of each unit settled
     `lost` that it holds and this run has not told (Lemma N, 3.5)
then, but for the exception below
  6  PUBLISH every queue of x (3.5)
  7  if x is still marked `units`, and nothing marked it again since line 5: drop the mark; run the settlements that
     waited for the window
```

*An error of the runtime itself* is one of the engine, a `RangeError` of a full stack say, that no function of the host threw, wherever it
cuts an entry on `x`; or any error that cuts the 0.1 runtime while it writes a step, or before that step has its answer. (Not one that the runtime throws on purpose, a refusal
by throwing, say: it would come each time. Nor one in the component's code, which is an answer, `runtime_error`.) It cuts a firing, a wake, an entry that pays,
or any entry that has come to its commit: another one, cut before its commit, has kept nothing from the host, and its caller makes it again. It marks `x` once, at the end of the
entry, whose error is thrown as before; so that entry pays nothing for it. A firing so cut is made again, and not twice, since the commit alone decides, as
for the store's errors: before it, nothing of the step is kept, and the timer is in `due(x)` with its generation still, so PAY arms it;
after it, or with its outcome unknown, PAY reads what is committed: if the step is, its timer has left `due(x)` or has another generation, and
a firing at the old one is stale; what PAY gives is the rest of that step's due, its timers, reports and units. An attempt that
fires late finds its deadline past the lag, and the breach has the arming's identity (po11-proof.md), so `sift` tells it once over all
attempts. A restart reads the same `due(x)`, so a close between the cut and the wake loses nothing. The bound of *How often* holds as it stands: the mark is the same cause, with the one wake.
A step is done for the durable runtime once it has all that the step made: an error as the 0.1 runtime hands a timer or a message to the capture is one that cut the step, whatever error it is, and nothing of it is kept (shown: the
step was committed without its messages; `halfMade`). And no commit is made of a state with a message in flight on any queue that is neither an unsettled entry nor one of the step's own (`settledBy`), but for one that the state read had so already:
an earlier version may have left it (shown: a step cut at the capture), and a refusal would stop the instance for good. The checks of the commit leave such a message out, the host is told of it once in a run (`onNotice`, or standard error),
it is handed over by nobody, and on a queue in order the next settlement clears it. Where it fills its queue there is none (shown: every later send was refused, `queue_full`), so the operator settles it by its id (`settleUnit`), as `lost` alone:
a run hands a message from its entry only, so no receiver took it, and none will (OU). A refused step whose undoing, or the report of whose breaches, such an error cuts commits no observation either, nor does a taken one whose report is cut, so the next attempt finds the breach again and it is told
(`untold`; both checked by `strayTorn`).
*An answer of the transport that such an error cuts marks `x`, unless its unit is settled or the next try of it was asked for (`onUnknown`, `onDeferred`).* So no unit in flight is left to nobody: each has an attempt that is not answered yet, or a next try that was asked for, or an instance that is owed. One cut before its settlement has
begun is handed again as one whose outcome is unknown. An answer that commits nothing (no connection was made, the outcome is not known, the receiver deferred it, or refused it after an attempt that may have arrived) lets its publisher go first
and asks for the next try after that. An error between the two was not marked, as the publisher was free: the unit stayed in the store, with no wake and no word, until the next step of the instance (shown). The publisher has the last attempt whose next
try was asked for (`Pub.asked`), and the last one that was answered (`Pub.got`). Both are set by assignments alone, and the rule (`cutAnswer`) is asked at each place where an answer ends: in `done`, its outermost frame, of one with a turn of its own; where the
answers that waited for the window are taken; at the end of a hand-off that was answered within it, where one that was cut before it was kept counts as unknown; and where a settlement that was cut asks for the next try, since a function of the host (`binds`, say) may have cut
that settlement, and then `done` gets the host's error and not the one of the asking (shown: the unit was left to nobody). An entry that such an error cuts while answers wait for its window leaves them where they are, and marks `x`:
its next entry settles them. Each of these places marks the publisher first (`Pub.cut`, an assignment too), and then calls what marks `x`. That call needs room in the stack: that of about ten small calls, and of some hundreds the first time, when the engine has to
compile it. An answer in a turn of its own has the room: it begins on a stack that is almost empty, so an error of a full stack comes far above `done`. Each answer of `serveDurable` has such a turn, but the one of a port with no peer URL: that one comes within the hand-off, in the turn of the request,
the timer or the wake whose step made it. A host whose transport answers within the hand-off has the room that its own call left.
*And no such error has a unit handed again while the transport has it.* From the return of the transport (`Publishing.given`) an error in the rest of the step leaves the attempt as it is, and its answer is heard. It counted as an attempt with no answer before, and the next
wake handed the unit beside the request that was still open, a copy that the host was told of (shown). A transport that throws says that no answer is to come: its unit is handed again, counted as a copy, since the transport may have sent it. So one that has sent
must not throw. That of `serveDurable` begins its tries in a turn of their own, after all that could throw.
The adapter holds a unit until the wake that it plans for it; where the error comes
before the wake is planned, the hold goes with it, or the wake that pays `x` would find the unit held (shown: it stayed in flight for the rest of the run): a unit that its receiver deferred goes again after `retryDelay` then, and not when the receiver asked. The hold is taken where it
is let go, in `wait`, so that no error comes between the two. The mark itself ends no hold: one that the transport has asked for stays, since its unit is not to be handed again in this run (shown: a mark that ended each hold had it handed again). Each wake is kept before it is planned, so no timer outlives its wait or the adapter.
(Checked by `waitTorn`, over HTTP: the four answers, cut at each internal call, and at the next one too while the answer runs; a long `Retry-After`; and a step cut from its hand-off on, with a slow receiver; once more with a cut as each function of the adapter begins. And by `answerTorn`, the durable runtime alone: a hand-off with no answer yet or with one
within it, and one or two answers that wait for the window of a message that commits nothing; an answer whose settlement the host cuts first; one whose unit the transport holds; and a second error at the next internal call.)
Three things are open here. (1) *Two errors in a row*, the second in the call that marks `x`: the publisher is marked and `x` is not owed, so the unit waits for the next wake or step of `x` (checked: the wake hands it; an answer for another queue does not). The HTTP adapter would close it by asking, after each answer, whether a publisher of `x` is marked and `x` not owed:
it is at the bottom of the stack then. (2) *An error of the runtime within the host's own `onUnknown` or `onDeferred`*, before the host has planned the next try, or as it calls `wake` there: the error goes to the host through its own function, so it counts as the host's. `x` is not owed, and the unit waits in the same way (shown). A host that held the unit first (`HandOff.hold`)
holds it still, so no wake hands it: that waits for the host to let it go, for a step where it held with `steps`, or for the next run (shown). Each error out of these two functions would close it, whosever it is, if it marked `x` and ended the hold that was taken within. (3) *A `close` in the same turn as a hand-off*, before anything was sent: the store does not say that nothing was, so the next run counts its hand-off as a copy, and may tell of one beyond `dup` (shown; no message is lost or sent twice). A record at the close, of the units
whose last attempt wrote nothing, would close it. The end of an entry frees its instance by a plain write, so an error there keeps it from nobody.
The HTTP adapter gives `onError` the first such error of a firing, and every 32nd after it, each counted by its text; the mark is told each time. A try of a hand-off that throws is told so too, for each unit. (Checked by `owedTorn` of `test/broker-torn.ts`: a firing, a timeout, a message and an answer of the transport, cut at each internal call of the two runtimes, up to the start of the adapter's pause for a unit that it is to hand again; and an answer cut twice, the second time there.)

Such an error marks `x` `all` again, wherever it falls in these lines: line 7 then leaves the mark, also when an entry
taken meanwhile has paid, since the queue the error cut may have had its turn: the wake the host was asked for hands it.
An error of the store or of the clock counts for the entry that met it: one in an entry on another instance, taken from
a callback of an entry on `x`, marks that instance and not `x`, and where the callback lets it through it is an error of
the host for the entry on `x`, whose end (the settlements that waited, what `x` owes) is made as for any other. A
settlement that comes within line 6 (a transport that answers at once), with `x` at `units`, hands the next unit of its
own queue only, since line 6 goes on with the others: a queue of k units has at most k + 1 publishers in a recovery, one
of line 6 and one for each settlement, not one more for each queue before it. Line 6 takes the queues from a read of `x`
that has passed its check, as each publisher does its unit; and once the host has taken an entry from a `copies`, a
publisher whose queue that entry has handed a unit of is done, and one that finds a commit made meanwhile reads again,
with the answer the host gave ((4) below). `binds` (durable-op6.md 11.2) is asked at the same place, once in a turn:
what the host is asked for a hand-off is asked before the publisher is reserved, so one that throws leaves it free, and
`x` owed. A host may as well take a step from the call that arms or disarms a timer, in line 4 and in line 12 of STEP:
that step has armed its own, so the rest of the list is compared with a checked read, a timer no longer due at its
generation is not armed, and one that is due again is not disarmed. An answer that waited for the window of a settlement
is taken at its end, as at the end of any entry on the instance, whatever the settlement's outcome and whatever a
callback throws; but an entry that the store cuts takes none, a settlement, a step or a tick, and the answer waits for
the next entry on the instance, at the latest the wake the host is asked for (an error the store throws cuts the entry
also when the clock threw the same object, or the same value, before it). One that the clock alone cuts takes them at
its end, and such a settlement, which commits, pays. An entry the host takes from a callback of lines 4 and 5 finds
`units`, and does not drop it: the payment is not done. The mark is made where the store and the clock are called, and
where a publisher ends, not in each entry, so an entry added later is covered; and it is in memory only, since a crash
ends in a restart, which marks every instance `all` and pays.

*Which entries pay.* Every entry that has read and checked `x`, whatever its end: a step taken; one refused, or refused
by an error (a violation whose report throws, a message its port does not have); a request answered from the index, one
of a stale run (R3), a finding, a deferral, a unit over the capacity; a stale firing; a tick, also one whose report
throws; a wake; a settlement that commits, before it hands the next unit. The exception: a settlement whose outcome is
unknown makes lines 1 to 5 only. Its unit is one a later wake hands, at the wait of durable-op6.md 11.5, and the host
has been told of it (`onUnknown`): the units and the mark stay for that wake. An entry that reads no state to act on it
(an answer `unknown` or `deferred` as it comes, an entry refused before its read) pays nothing, and the mark stays. So
does one that was itself cut by the store or by the clock, and a firing whose step is refused on an instance marked
`all`: the mark stays, and the wake the host was asked for (`onOwed`), or an entry before it, pays.

*How often.* Under errors that persist, an instance is tried again at most once per `retryDelay` for each cause of a
retry, whatever callback, operation of the store or clock goes on failing. The causes need not fall together, so the
bound is for each: two wakes of one cause are a `retryDelay` apart or more, and an instance with q queues has at most
(q + 1)(⌊w⌋ + 1) wakes in any window of w `retryDelay`s, however long, one term for the mark and one for each queue. One
wait is not the sender's to choose: a receiver that defers a unit names the instant of the next attempt, and
durable-op6.md 11.5 hands it then, not after `retryDelay`, so that a unit due soon is not kept longer than its receiver
asks. The bound holds while each deferral asks for a `retryDelay` or more; a queue whose deferrals ask for less has, in
a window of length W, at most ⌊W / d⌋ + 1 wakes in place of its term, d the shortest time from one of its attempts to
the wake after it: the wait asked for, 100 ms at least, and the request that brought it. A mark is one cause: the
adapter keeps one wake for it per instance, `retryDelay` after the mark. A unit whose
outcome is unknown is the other, one for each queue: the adapter keeps one wake for it, which the last attempt moves to
`retryDelay` (or its wait of durable-op6.md 11.5) after itself, and until then holds the unit, so that no other wake,
the mark's or another queue's, hands it sooner. Only a step taken does, once (not an attempt made since its publishers
began), as its own work, and only in the pause of a unit whose outcome is unknown: one its receiver refused, or
deferred, waits its time out, for a step too (11.5). (*A step taken* is a commit that takes an input or a firing: a
message received, or discarded or replayed as a copy by the step, a unit with one such, a timer or a timeout fired. A
step refused, a message the protocol rejects or one beyond `max`, whose rejection is committed all the same, a stale
firing, a tick, a retry answered from the index and a settlement are none.) What a wake arms goes off at most once for
it, since no timer's own entry arms it again while the error lasts: not one cut by the store or the clock, nor one
whose step is refused, by an answer or by any error, as said above. (Its end would arm the timer, due already; it
would go off at once, be refused again, and find the mark an error had made again, a `copies` that throws at every
hand-off, say: without end, and without a pause.) Nothing is lost: the mark stays until an entry pays. A request, and
a firing whose step is taken, are the instance's work and no retry: they pay, and a timer due goes off once for each.

*A full disk, in a folder with a log.* There the store answers `full` and the run goes on (log-store.md, section 6).
This is of a log alone: without one a full disk ends the run, that of `serveDurable` too, and the next run goes on from
what is on record. Two commits are for a unit, and have nobody who sends them again: the settlement, once its receiver
has answered, and the count of its copies, before it is handed again (3.5). `full` says that nothing was written. So
what the receiver answered is still known, and the runtime acts on it as soon as it can, and on nothing else.

- *What is kept is the answer, and not the commit that was made of it.* The unit stays in flight, and nobody hands it
  again. Each later try judges the answer by what is on record then, as the first one did: which entries of the unit
  are unsettled, R3's fence, the binding of the port (durable-op6.md 11.2), D-FT-1. So an answer of a receiver's run
  that is stale by then settles nothing: the outcome is unknown, and the unit is handed again, as if the answer had come
  then. An attempt ends by its answer, so a later one of the same attempt is not heard, as at any time.
- *Each answer that settles a unit is kept:* `taken`, `lost`, `absent` and `kept`. The others have nothing to write:
  `unknown`, `unsent` and `deferred` leave the unit in flight, and `fenced` ends the run. No answer has a message of the
  peer in it. What the peer says next is a message with a step of its own, for which there is no room either: it is
  `deferred` (503), nothing of it is kept, and the peer sends it again.
- *It waits in the line of the steps that the disk had no room for* (log-proof.md 6), with one place for each queue, and
  so does the count of copies. The unit is held there, so no wake hands it or asks the disk. A step taken on `x` tries
  it once at its end, and not in its turn: that step has just found room. `x` is marked and the host is told (`onOwed`)
  as with an error of the store, and the wake that follows gives the timers and the breaches, which need no room. But it
  is a wait and no error: the entry that met it goes on, and throws nothing for it.
- *It leaves the line* once it is written, and once somebody else has settled the unit: the step of a later message of
  the peer, a timeout, the operator. Where another error of the store, or one of the runtime itself, cuts its try, it
  leaves too, and what is said above of such an error holds, as if it had cut the answer as it came: the outcome is
  unknown and the host is asked for the next hand-off, or `x` is owed. The next one in the line has its turn at once.
- *A message that was lost is counted once,* by the commit that writes it, and the breach `message_lost` is told then: a try
  without room leaves no count, and tells nothing (item2-proof.md 4.8, "A loss that waits for the disk").
- *What somebody calls for waits in no line:* the operator's `settleUnit`, and a `tick` that has something to write. The
  call throws, and its error says that nothing was written and that nobody tries it again. The operator gives the command
  again once there is room, and the next tick finds the same again.
- *A run that ends meanwhile loses nothing.* The unit is unsettled on record, so the next run hands it again. It is a
  copy, and to a receiver that acts on copies it is counted as one first, with the count that is on the disk: within the
  port's `dup`, or told as beyond it. So for each end of a run the peer has the message at most once more.

The next unit of the queue waits until the commit is written, as it must. Once there is room that takes at most a
second, until somebody in the line asks again, and then the commits of those before it in the line, with no pause
between them. (Shown before this was so: the answer was given up, and the unit handed again after each `retryDelay` for
as long as the disk was full. A VIZ receiver had 800 requests for 50 messages in seven seconds. Any other had each
message twice, once there was room, and the host was told of a breach, a copy beyond the port's `dup`, that the runtime
alone had made.) Checked by `test/log-durable-kept.ts`: who tries and when, each kind of answer, all that can come
between two tries, a unit that is settled in part, a stop and a kill meanwhile, what an operator is told and that nobody
tries the command again, and an error of the runtime at each internal call of three tries: as the answer comes, in the
line without room, and in the line with it, there also of a message that was lost.

*Where an error goes.* One of the store or of the clock is thrown by the entry it cut, and `x` is marked. One of the
host's callbacks in lines 4 to 6 is an error of the host (rule H): it cuts nothing else, a timer or a breach it refused
is not marked again (the host has its error), and the first is thrown at the end. *An entry loses no error.* Each one it
meets is noted for the entry, in whatever order: one of the store, of the clock, of a callback in the work above, and
the error its own step, tick or request is refused with, also when the store, the clock or a store breach cuts the entry
after it. The entry ends in one place: with the error it throws goes every other it met, as a StepError's `hookError`,
the `hostError` of any other (several as one `SeveralErrors`, in both), or a notice when it cannot hold one (it is no
object, it is frozen, or a setter of it throws: the error thrown is still the first), with all
that came with each. An error object thrown again, by this run or a later one of the process, keeps nothing an earlier
entry gave it, if it can be taken off. (One that an entry within this one threw, and this one then meets, keeps what it
was given there, whether the callback let it through or threw it anew: the two look the same. So also when the entry
within was one of another runtime of the process, and when a third has thrown the same object since and taken it off.)
The restart, which goes on after a store breach on one instance, throws an error met before the breach there. An error
of an entry the host took from a callback, let through, brings what that entry met with it, through any number of
entries (also one an external throws and the step makes a violation of: in a notice). (Two callbacks are outside it, by
design: an `onOwed` and an `onNotice` that throw are no part of the work, and no entry throws their error: it is written to
standard error.) A store breach found on `x`
quarantines it, and nothing more is given (Q12), committed or answered: an entry going on there ends with it (3.4), whatever else it
was to return or throw (an error it met goes with the breach), but for the run's own stop, and it is reported once; one of another instance,
thrown through a callback, is an error of the
host here. The restart goes on past a breach that an entry of one of its callbacks found; what `onStoreBreach` threw there is that
entry's error, and the restart gives it only if the callback lets it through. The HTTP adapter writes to standard error, or gives `onError` for a timer, each error no answer carries to
the operator: one of the store or of the clock at any entry, any error past the take point (the client sees a cut
connection), a store breach that the host has no `onStoreBreach` for (one the restart finds too, though the restart goes
on: written as it is found, and not again when the callback whose entry found it lets it through) or whose report to it threw, and every error that came with another. What the host's `schedule`, `unschedule`, `onBreach` or `onViolation` throws at a step it tells
by itself, with the function's name (docs/spec.md, "A function of the host that fails"). An error's own cause
is no error that came with it: it stays in the error, which `onError` is given whole.

**Rule H (what is read of an error).** *The host may throw any value, one that cannot be read too (a getter that throws,
a revoked proxy), and one that makes others each time it is read. At its end an entry reads the error it throws and
those it met, once, into a record of its own: of each error its cause, what came with it, and, of a `SeveralErrors`, its
members; then the same of each value found so. Every later step, the giving, the notice, what is kept for the entry a
callback lets the error into, and what `serveDurable` reports, goes over the record (an answer names the error thrown,
read for itself under the same guard). The reading takes at most N = 100,000 values out of the errors, those near first,
and of those as near the ones in a field before the members of a list, and a record it cut says so wherever it is told.
The step's own error of each StepError the entry met is taken whatever the count. What cannot be read counts as absent,
and an error whose cause or list cannot be read, or whose cause is past the bound, is told as an error itself. Two
values are one when a set would keep one of them (NaN is itself, and -0 is 0), and nothing read of one value is written
in the record of another. What is written is bounded too: the texts of one notice, or of one report of the adapter, take
M = 10,000,000 units together (characters, and the values and fields read to write an object out) and 100 characters
more for each error. An error given by the host's own hand with a `hostError` keeps it: what the runtime adds is taken
off when the host throws the same object again, and what the host had put is back.*

*The work.* Let r be the errors the entry begins with (the one it throws, those it met, and those that came with one a
callback let through, each given there by the runtime) and n ≤ N + r the values it takes, the causes free of the count
being r at most (those of the errors it begins with, not of what these hold). It asks each of at most r + n
errors for a constant number of fields, once, and takes n members and causes in all: c (r + n) operations, whatever
holds what, and however often the host's objects would answer otherwise. *Proof.* A value enters the queue of the
reading when it enters the record, and only if it is not there: so it leaves the queue once, and that is where it is
read, the only place that asks an error of the host for what it holds (the step looks at a StepError it gets for its own
breaches, ids and flag, a constant more, and one that an external throws as a `RuntimeError` is read once there, for its
notice). Each value taken, one known already too, is one
of the N, or one of the r, so a circle, a list shared by many, a list without end and a getter that makes another each
time all end. The steps after go over the record, whose size is at most r + n errors and n places, each once. *The
writing.* A value that is no error is written as JSON, field by field, and the writing stops at 10,000 units for one
value (the value is then given by its first fields, however many it has, as is a list that JSON cannot write by the
members before the one it cannot), at 100 once a tenth of M is spent, and before the value is opened
once M is spent; a message is cut at a tenth of what is left of M, or at 100 characters if that is more. A message that
is itself an error is given by that one's, and one that is an object with a function of its own for its text by that
text (the function is the host's, asked once for each error, and its work is not counted here; those that every object,
list and error has are not asked, since they open all it holds). Each value visited, and each field or member an object
lists, one that is not enumerable too, is counted before the next is read. So one notice reads and writes at
most M units, 100 for each error more, and past M the one object that spent the last of it: whatever the errors hold in
common, which a text that opens each place would write as many times as there are ways to it. Each error has its text
all the same (a notice gives two equal texts once). *Nothing is lost by the bound.* It leaves out nothing the entry
itself met, since these are read whatever the count; what it does not read stays in the error of the host that holds it;
and a value near is taken before one further, so an error without end hides none beside it, and a long list none of what
the errors beside it came with. *Nothing is given twice.* The outer entry is told what the runtime gave an error, not
what the host's error held by itself, and gives it again only when the record does not have it, taken off since: so
neither a cause past the bound nor one made anew at a reading is given as another error. (Where the reading was cut, one
the runtime had given may be given again: twice, not lost.)

The host has one duty: each time it is told, it wakes the instance once, later (once no entry on the instance is going
on: a wake inside another's window finds the instance held), whatever other entry it expects, since that one may not pay
(a firing whose step is refused, as said above). A wake that such an error cuts tells it again. The HTTP adapter does so
after `retryDelay`, again while the store (or what cut the publisher) goes on throwing, one such wake per instance at a
time: so, while the run acts on `x`, a unit in the store has an attempt in flight, a wake to come, a hold the host
was told of, or a place in the line of a full disk. At the restart an error of the store or of the clock on one
instance, once every instance has passed its check, is such an error too: that one stays owed, the others are paid, and
the adapter serves.

*Why it is right.* (1) *Nothing due is left out.* Each of the three is read from the state line 2 or a publisher
checked, and not from the memory of the entry that was cut; an entry that throws before its commit changed nothing, and
one that throws after it left its timers, breaches and units in that state (3.2). While `x` is marked, `owing` says so,
and the mark leaves only at line 7, when lines 4 to 6 have been made on a state no older than the last error: so an
instance that owes something is marked, but for a timer or a breach the host itself refused by throwing and a unit an
answer left to a wake the host was told of. (2) *Nothing is done twice that matters.* A timer armed already is armed
again with the same generation, and the second firing is stale: it commits nothing (3.7). One started again meanwhile is
not armed at its old generation, which a host whose timers go by name would keep in place of the new. A breach is
reported once in a run, since the ids reported are kept, by the step that commits it and by the payment alike. A unit in
flight is not handed again (the publisher is busy), and one handed before is handed under 3.5's rules, a count committed
standing for the hand-off it counted. An entry the host makes from a callback of line 4 or 5 finds the mark at `units`
and does not pay again, so the payment ends. (3) *Nothing is done unchecked.* Lines 4 and 5 follow a check of the state
they read, as line 12 of STEP follows line 11, and each publisher makes its own, so the schedule of 5.4 is kept: no
effect rests on a commit no check has seen. A run that a later one has fenced arms, reports and hands nothing: line 2
stops it. A run that stops within a payment, also by a `stop()` the host calls from a callback of line 4 or 5, gives
nothing more: what is left is in the state (a timer due, a breach still pending, since only one reported leaves it, an
unsettled unit), and the next run's restart, which marks every instance `all`, gives it. (4) *It ends.* A payment is
made on the mark `all` only, which an error or a restart makes and line 3 changes before the host is called: there are
at most as many payments as errors, and one more; and while errors go on, they come at the pace above. Nor can a
callback that takes an entry at every call, and commits one, keep an entry going. Each loop in which an entry calls the
host, but two, goes through a list read once, and an entry taken meanwhile only shortens it: the timers of line 4 or of
line 12 of STEP (each re-reading leaves out one more), the breaches of line 5, the queues of line 6. The first of the
two is the queue of the answers that waited, which may grow while the entry empties it. It is bounded by the attempts,
not by the answers: an attempt has one token, which admits one settlement, and an answer that finds the token used, or
replaced by a later attempt's, changes nothing and calls no one, however often it is given. So the entry settles at most
the attempts in flight as it began and those made since, and each of these is a hand-off, counted next. Each hand-off is
followed by at most one report of its outcome, or by a settlement and one more turn of the publisher, for another unit:
one settled does not come back. The other loop with no list is a publisher's re-reading after `copies`. It asks the host
once in a turn. If the entry taken there has handed a unit of the queue, the turn ends: that attempt is in flight, or
settled (and its settlement has handed the next), or its outcome is unknown and the host was told, or an error cut it
and marked `x`; a second hand-off here would be a copy no wake asked for. If it has made a commit alone, the publisher
reads and checks `x` again and uses the answer it has, which is about the receiver of the queue, all that `copies` is
given, and so holds for whatever unit is now at its head. No callback runs between that second reading and the
reservation of the attempt, so nothing can have moved, and there is no third: the count, if any, is committed on the
state just read, no unit is handed twice, and none is left but where a publisher always leaves one (in flight, held, to
the step whose window is open, or marked by an error). So the calls an entry makes are bounded by what it finds, and by
what the entries the host takes add to it: a host that adds a unit at each hand-off, to a transport that takes it at
once, gives itself work without end, and each turn does some of it; and one that takes entries from the callbacks of
those entries, without end, is a recursion of its own. Over HTTP the callbacks are these, and the adapter's own come
from timers, at the pace above; there too a host that takes a step at each `onUnknown` gives itself work without end,
since a step taken hands a unit in its pause. (5) *A timer whose callback finds its deadline to come* is held, not
owed: it is armed, and nothing failed. How late it can be: let the timer be armed at s, let the clock read right from c
on, let D be its deadline, all by the process's own monotonic clock, and p the pause. A reading at m that finds l > 0 ms
left puts the deadline at m + l. The adapter keeps u, the least of the deadlines so put that are still to come, and e,
the last u that came with the clock not yet at the deadline (s, before any). It waits until the least of u, m + l and
2m - e, but p at least, and never past m + l (in parts, past the limit of `setTimeout`); and when the readings from one
at z to this one have all found the clock where the one before had, until 2m - z at the least, even past m + l, since a
clock that stands is no clock to wait by. *Lateness.* Say the reading at m is the last before c. If it is right, the
wait ends by m + l = D, or it stood (at most 1 ms of a right clock reads the same). If it is wrong, let f be the first
of the wrong readings made since the last right one, or since s. When a right one was made after e, D is among the
deadlines u is the least of, or has come, and then e would be D or later: so u ≤ D, and the wait ends by max(m + p, D).
When none was, every reading since e was wrong, and the wait that held the timer at e ended by e or by a pause after it,
unless the clock stood, and then the readings were wrong before e: so f ≤ e + p, and the wait ends by 2m - e ≤ 2c - f +
p. The wait of a clock that stood ends by 2m - z ≤ 2c - f, or within a pause of it. From the end of that wait on every
reading is right, so m + l = D and no later wait ends after D: the firing comes by max(D, c + p, c + (c - f) + p), a
pause after the clock reads right or, when several readings in a row were wrong, after as long again as they were, and a
pause. *Readings.* Between two changes of e each wait of p or more doubles the time since e, or ends at u, which then
becomes e: so for each deadline that comes with the clock not there, that is, for each reading that was high, and for
the arming, the readings are at most log2 of the wait over p, and one more for each part. Waits shorter than p are asked
for only by a reading less than p before the deadline; while the clock stands there they double too, so they are at most
one for each time that the clock moves, and log2 of the time it stands. The firing itself reads the clock again: a
reading then below D, or below the instance's last instant, is the clock's error, and x is owed. (6) *Not marked:* a
step the runtime refuses for what it is, and not for the clock's reading, or whose handler or external throws. That
timer fired and its step was refused: the host has its answer. A step that is refused for its own violation would be
refused again, without end. One that a function of the host refused may be taken the next time. For a value of `fresh`
that the instance holds already (`runtime.new_not_fresh`) the adapter fires the timer again after `retryDelay`. That is
no mark: nothing else of the instance is left to do, and its state is the one before. The timer is held as any armed one
is, one for each name, so a step that cancels it or sets it anew takes it away, and so do the payment of another error,
which arms it itself, and the shutdown (rule S). And it has the generation of the try before, by which the runtime
discards it once the step is taken, or another generation is armed. So the step is taken once at most, and made again only
after a refusal, which changed nothing of the state: a run with the tries is one in which the timer fired at the last.
Where the step had waited for room in a log, or on the disk, and is refused so in a turn of the logs, its host holds no
timer any more. There x is marked, and the payment gives it back (log-proof.md 6, RD6).
Where `fresh` or an external throws, no rule here tries it again: open item B24 of f9-redelivery-proof.md, 9.12. (A
payment made for another error arms the timer once more, since the state holds it as due, and so does the restart of the
next run.)

*What the rule does not cover: a commit that is applied and then throws.* The run does not know that it was written, so
its expectation is the commit before, and the next read finds a state K0 refuses: the instance is quarantined, reported
as a store breach, and nothing is given from it in this run (Q12). The next run's restart, which has no expectation,
checks that state and gives everything. Nothing is lost, and nothing is acknowledged or handed from a commit the run
could not vouch for. The engine of section 6 can apply a commit so too (its bytes written, their sync failed), but no read of this run
finds it: after an operation that fails the engine refuses every later one, until it is opened again.

An attempt under way does write in the meantime, on its transport's own time, and the commit may be the one that settled its unit: by
the operator's command, by a reply, by a timeout. So from a commit that threw until a check passes, `HandOff.live`, which a transport
asks in the same turn as each try, reads the store. The commit the run expects is still the last one: the commit that threw was not
applied, whole or in part (SA1, as at a crash inside it, χ2), and will not be later: the call is synchronous, and has ended. The unit is in
flight as before, and the attempt goes on, no copy made. (A store that applied it later still would break K0 at the next check.) Another commit is the last one, or the store cannot be read: the attempt is over for good, and no byte of
it is written after a settlement the store may have. Its unit, when a later entry can read the store and finds it unsettled, is handed again as one whose
outcome is unknown, its copies counted (4.7). An answer already on its way needs no such rule: its settlement reads and checks the store first
(line 7), so it settles a unit still in flight, and finds the breach of K0 where the commit was applied.

Gate `owes` plays each kind of entry of the runtime with a store, then a clock, that throws once at each operation the
entry makes. After the next entry, one of each kind that pays, and before any other, it reads the store itself and
compares: no timer due that the host does not hold, no pending breach not reported, no head unit not in flight, and
`owing` never false before that; then, the host having gone on, the timers, reports, hand-offs (each unit once, those
after it marked `again`) and state are those of the run without the error. It takes the list of the entries from the
runtime itself, so that a new one must be added to it. Gate `peer-waits` does it over HTTP, and gate `owes-rate` plays
what fails for ever: every callback a retry calls, the clock and every operation of the store, at every kind of entry;
and, over forty `retryDelay`s, with each wait lengthened at random, so that the wakes of the causes do not fall
together. Gate `edges` plays (4) with a `copies`, then every callback of the host, that takes an entry at every call,
over the runtime and over HTTP, and counts the calls (all but `onError`, which an adapter calls from a timer once the
firing is over, outside every entry), and with answers given again at every read; and, one at a time, what an entry
taken from a callback changes under the one going on (its instance quarantined, a timer started again, a commit for
another queue). Gate `errors` plays rule H on errors with as many causes as a reading takes, and one more, a circle of
them, or what cannot be read, and counts what is asked of an error that holds a hundred thousand others; gate
`error-bounds` counts what is written of plain objects that hold one another, and asks that neither bound hide an error.
Gate `nested` holds the rules of this section as they are stated, not on listed cases: in seeded random runs of
three instances, each callback of the host takes entries on any of them, up to three deep, and lets their errors through
or not, while the store, the clock and the callbacks throw at random. By its own account of what happened it asks: once
the wakes the host was told to make have run, and no other entry, nothing is owed and every unit is settled or in
flight; each entry gives every error it met, with what came with it, a store breach it found among them, and none it did
not meet, nor one that only an entry its callback dealt with has met, some of them frozen, or no object; no instance is
quarantined unless the test took its store back, and no run stops but by a callback; a run a callback stops gives no
timer and no unit after it, and the next run gives them; and a unit in its pause is handed by a step taken alone, once
for each.

## 4. PO1: the reduction theorem

### 4.1 The model and the observation

**The model** `M(P)`: the transition system of the program `P` that `viz check` explored, given by the rules of
docs/spec.md "Semantics" with the service's declared faults, as `Semantics.step` (`packages/vizlang/src/run/step.ts`)
computes them: states are `State`s, actions are the `Action`s (`env_send`, `env_receive`, `deliver`, `lose`, `dup`,
`resend`, `redeliver`, `advance`, `timer`, `timeout`, and the date and timeline moves). It already contains every
delay: no rule must be taken, and any enabled rule may come next. It contains `dup` and `dedup` as the program
declares them.

**The component part** of a state: the variables, the component's protocol state of each port and conversation, the
queues from the component without their copies, the `dedup` records, the monitors and goals, the timers and the
parts of time (`now`, `tm`, `tc`, `dk`, `tl`), the memo of pure externals, the instance key. **The environment part**:
the queues to the component, the peers' protocol states (`ev`), the clients' last messages (`last`), the copies, the
fault budgets.

**A visible step** is a `deliver`, `timer` or `timeout` whose result has an event or changes the component part.
A discarded copy (rule 3), a rejected message (rule 4) and a replayed copy (`outcome: "replayed"`, events `[]`,
only copies appended) are not visible: they change nothing of the component part but the copies.

**The observation** of a run, of the model or of the runtime: for each instance, the sequence of its visible steps,
each with its action kind, port, message and values, its events, the calls of externals with their answers, and the
component part after it. This is exactly what the trace format of `viz run` records (docs/spec.md, "Running a
component": `act`, `events`, `externals`, `variables`, `protocol`, `in_flight`) without the environment's actions,
which the runtime cannot see. Properties are evaluated on events, so a property violated in a run of the runtime is
violated in the model run with the same observation.

### 4.2 The environment

The runtime runs with real peers and a real network. The theorems hold for every environment that satisfies:
- **EA1, the contracts.** A peer follows its contract: every message it sends is one its contract allows in the
  peer's protocol state, given the messages the peer has taken (E1 of durable-l0.md). The first draft had "nothing: a
  peer that sends outside its protocol is rejected (rule 4)", which is not what the runtime does: its gate reads the
  component's side of the protocol (`mv`), not the peer's (`ev`). With the late sends and lazy receipts of 4.4, a
  message the gate accepts is one that a peer which took the component's messages before it, and had none rejected, may
  send, so the theorems need EA1. A peer that keeps its contract may be rejected too, when its message crosses one of
  the component's, and has then moved where the component has not (durable-l0.md, L0-F8). A peer that does not
  follow its contract is either rejected (case 5 of 4.6) or taken as one that
  took what it had not (a premature lazy receipt, harmless as in L0-F3).
- **EA2, the network** (0.1's "network beyond the declared faults"): each queue is delivered in the order it was
  sent, unless the contract is `order none` or has a `reorder` budget; losses stay within the `loss` budgets.
  Under a `reorder` budget the overtakings stay within it too: this is assumed, not monitored (the runtime sees an
  arrival, not what it overtook; OP-8). It is said of every request, also of one that the runtime gave up (its time ran out, or
  its connection broke, or its run ended): it takes effect, if at all, before a later one of its queue. The adapters keep a part of this themselves.
  They hand the next message only once the one before is settled, and settle none as lost while a try of it may still come.
  So a request that comes after a later one is a copy of a message that was taken, unless the operator or the host settled that message by its own word, or a contract timeout discarded it. A
  receiver that ignores a message it has taken (EA4), a VIZ receiver in durable mode while the id is on record, and a broker's adapter for
  an answer (A8) are not touched by it. For a receiver that acts on copies it is assumed: no sender can call back a request that a proxy, or the receiver, still holds.
- **EA3, stop and wait.** A sender does not send the next message of a queue before the previous one is
  acknowledged, unless the contract is `order none` or has a `reorder` budget. 0.1 needs it already (a step that
  throws leaves the input unrecorded, and a pipelined sender's next message overtakes the retry); a crash makes it
  matter more, since every attempt cut at χ0 to χ2 is retried. The HTTP adapter's own sender (`send` in `http.ts`)
  is concurrent across messages; the publisher of 3.5 makes the runtime satisfy EA3 as a sender. It speaks of a message
  that is sent for the first time. A copy, which the network makes or the client sends again, may come behind later
  messages, within the `dup` budget and Lemma CP (4.7).
- **EA4, idempotent receipt.** A peer ignores a message whose id it has already taken. A VIZ peer does: on a
  `requires` port rule 3 discards a copy, a `dedup` port replays it, and the HTTP adapter answers a repeated
  `Idempotency-Key` from its cache (`http.ts`, `replies`; in durable mode, `serveDurable`, from the commit record:
  F4, fixed with M4b-1). For a peer outside VIZ it is
  named. Without it, Theorem 1' applies. Of an `Ack` or a `Nack` to the broker of a port with `redeliver`, A8 of
  f9-redelivery-proof.md says it.
- **EA5, whole-unit receipt.** A receiver that acts on copies and is handed a unit of several
  messages of one queue (decision Q1) takes them in one commit, in order, or none: a crash of the receiver never leaves
  some of a unit taken and the rest not. Each message has the outcome that its contract gives it in the state it meets,
  as if it came alone: one that is rejected, or an opening refused beyond `max`, is turned away for itself and not for
  the others. The receiver answers 2xx when it has made that commit, also when it turned messages away, and says which
  in `deliveries`; any other answer says that it took none of the unit. Theorem 1' needs the one commit. The rest is
  E2 of durable-l0.md for a unit, so every theorem needs it: a peer that refuses a unit whole for one of its messages
  loses the others, which its state takes, and the sender's host has a notice of the unit settled `lost`
  (durable-l0.md, L0-F16). A VIZ receiver does all of it: one with a store by the unit receipt (3.7), and one in memory as one step of the instance
  (`Runtime.receiveUnit`, durable-l0.md L0-F27), whose crash leaves none of its instances. For a peer outside VIZ it
  is named, and one that takes one message in each request does not keep it (L0-F28, open). The sender's unit hand-off alone does not give it: one request and one answer for the unit do not stop a
  receiver that takes the messages in separate steps from taking `e1`, crashing before `e2`, and taking `e1` again
  when the unit is retried.
- **EA6, the runtime is the only source of copies** (Theorem 1' only; the owner's decision). On a port where the
  runtime hands copies (a unit handed again to a receiver that may act on copies, 4.7), and on every port that shares
  a `dup` budget with one (`dup 1` with no `on` covers every port), the network does not duplicate the component's
  messages. A `dup` budget is spent by every copy on its ports, and the runtime counts the copies it hands; a copy
  the network made of a message from the component would spend the same budget unseen. For the HTTP adapter of durable mode it holds by construction: each try of a hand-off is one request
  on one TCP connection, and nothing below the runtime sends a request again (Node's HTTP client does not retry, and
  the adapter tries again only after an answer that proves the unit not taken, 3.5, Q16). A proxy between the two
  that replays requests breaks it. With any other transport the host is responsible for it.

### 4.3 The statements

**Theorem 1 (PO1, absorbed copies).** Let `P` be a program and `g = viz gen(P)`. Take any finite execution `E` of the
durable runtime on `g` over a store that satisfies SA1 to SA4, with crashes at any of the points of 3.8, any number of
times, in an environment that satisfies EA1 to EA4 and L0's environment, under L0's conditions (4.5), where every
`provides` port that receives a copy has `dedup`. Then, up to
the first breach of a monitored assumption on an instance, the observation of `E` on that instance is the observation
of a run of `M(P)` in which no fault action stands for a crash: the run's fault actions are exactly the network's,
its losses and its out-of-order deliveries where the contract allows them. In particular, if `viz check` proved a
property of `P`, no step of `E` before such a breach violates it. On a port with `redeliver` the step of the ledger is not proved but argued and tested: f9-redelivery-proof.md 9.4, under the assumptions of its section 6, and HR1 and HR8 of 9.4 (B16 there).

**Theorem 1' (PO1, copies acted upon).** As Theorem 1, but where some receiver may act on a copy (a peer without
EA4, or a `provides` port without `dedup`). An outbox entry is *absorbed* when a copy of it changes nothing at its
receiver: each entry to a peer with EA4, and an `Ack` or `Nack` that names the delivery it answers, to the broker of a port
that has `redeliver` in the version that runs (A8 of f9-redelivery-proof.md). A unit is handed *again* when an attempt of it was made before, in this run
or in an earlier one. Suppose that each unit that is handed again and has an entry that is not absorbed

- (a) is the last unit that its commit put on its queue, or is on a queue whose contract has `order none`; and
- (b) has one entry, or goes to a receiver that satisfies EA5;

that the network makes no copy of the component's messages on a port whose `dup` budget the runtime's copies spend (EA6);
and that the runtime's copies of entries that are not absorbed, counted as in 4.7, stay within the declared `dup` budgets.
Then the observation of `E` is the observation of a run of `M(P)` whose `dup` actions are those copies of the component's
messages, and in which each input copy that ran its handler, on a `provides` port without `dedup`, is a message that the
client sent anew. So what `viz check` proved of `P` holds of `E` wherever such a copy stood among the others. Nothing more
is supposed for this, of the place of a copy or of the externals.

There is also a run with the same observation whose `dup` and `resend` actions are those copies and the input copies, on a
port with `dedup` too, if

- (c) the clients and the network could have done it: each client can send its messages, in their order, and the network can
  make each copy (rules 7 and 8), at moments such that every queue hands the component its messages in the order in which it
  took them. At each moment the contract lets the client send, the queue has room, a value on a timeline is in its window,
  the budgets are not spent, and no message carries a value that the component had not yet made. And
- (d) the host's `pure` externals answer alike for the same arguments, also in different steps, as `pure` promises (F7).

An input copy farther behind its message than Lemma CP allows is in no such run, and is a breach. It breaks the second
part only, since the first needs nothing of where a copy stood. An input copy in another conversation than its original
is a breach too, for both parts. Under `order none`, or where a `reorder` budget covers the port, a copy is a breach
only when it comes in another conversation than its original. Both are monitored on a `provides` port without `dedup`
and without `redeliver`, while the ids are within the horizon (Q10); once it has dropped a message of which a copy may
still come, the bound is the wider one of Lemma CP3. Where (c) or (d) fails and the copy is neither of these breaches,
nothing tells it: what `viz check` proved still holds, but there may be no run that has the copy as a copy (OP-14). Of
the ledger of a port with `redeliver` the sentence at the end of Theorem 1 holds here too.

Where a commit's entries of a queue are one unit (decision Q1), (a) holds of it. On a port with `redeliver` each entry is a
unit of its own, and (a) can fail: the runtime sees where it may have failed, and tells a breach ("a copy out of place"), which ends the prefix
that the theorem speaks of. A `reorder` budget does not cover such a copy: EA2 gives that budget to the network, whose use the
runtime cannot see, and here the runtime itself would spend it. (b) is EA5, and holds of each unit of one entry.

**Corollary (F10's reduction).** F10 states the reduction for the model with delays, `dup` on outputs and `dedup` on
inputs. Theorem 1 says more for the durable profile: the copies a crash makes are absorbed by the receivers and need
no budget. Theorem 1' is F10's own form, with the conditions (a) and (b) that F10 does not state.

### 4.4 The abstraction

For a configuration `K` of the execution (the store `D`, the executors' memory, the transport, the network and the
peers), define the model state `α(K)`:
- **its component part** is the component part of the `State` in the payload of `S(x)` in `D`, except that the queues
  from the component hold the originals of the payload's queues (an entry is there until its settlement commit, 3.5)
  less the lazy receipts `G` (below), and a conversation that is then neither open nor holds anything from the
  component is left out, as `tidy` leaves it out; with the other differences of durable-l0.md 4.1 (the `dedup`
  records the model keeps, the memo along `ρ`, a timer at a date written the model's way), up to its renamings
  (lemma R);
- **its environment part**: the queues to the component are empty (late send, below) but for lemma F's early sends
  (below); the peers' protocol states, the
  clients' last messages and the budgets are those the run `ρ` of 4.6 left (the declared budgets minus the network's
  faults and, for Theorem 1', minus the copies counted in 4.7).

**Late send, lazy receipt** (durable-l0.md, section 3). The run `ρ` is placed along the execution by two rules, each a
choice among the runs of the model (no rule must be taken, 4.1), neither adding a behavior. It is not built step by
step: for a finite execution `E`, it is the run that L0 (durable-l0.md 5.3, lemma F) chooses with hindsight for the
whole of `E` (on a port whose network the runtime sees whole, the lineage of a final followed configuration), and the
cases of 4.6 show that its part up to each transition matches `E` there. The run for a prefix of `E` is in general
not a prefix of it (CX2 of durable-l0.md 5.2), which is why Theorem 1 is stated for finite executions; that is what a
verdict of safety needs, a violation being a step of a finite prefix.
- **late send**: a message a peer sends enters `ρ` when a committed step takes it, as its `env_send` right before the
  step's `deliver`; until then it is the network's and not in `α`. A message no committed step takes never enters `ρ`.
  One exception (lemma F's *early send*): a message that the explanation `ρ` follows has the peer send before taking a
  message whose settlement came before the message arrived enters `ρ` right before that take, and waits in the queue
  to the component until its `deliver`; it holds no value of an opaque or ordered type but its key, the port has no
  `dedup`, and at most `queue` of them wait at once, so the rules that read the queues to the component read the same
  in `α` with them as without (durable-l0.md, lemma F (2));
- **lazy receipt**: a message the component sent leaves `ρ`'s queue by `env_receive` (or `lose`) at its settlement
  commit at the latest, and earlier in two cases: (a) when the runtime takes a message that the peer could send only
  after taking it, `ρ` takes `env_receive` of as few of the first messages of that queue as make the peer's send
  enabled, right before the `env_send`; (b) when a message is settled while earlier messages of its queue, which the
  peer took or the network lost before it, are not (on a queue that keeps its order, by EA2, every earlier unsettled
  one), `ρ` takes their `env_receive` or `lose`, in the queue's order, right before the settled message's own; and,
  on a port the runtime sees whole, wherever the lineage `ρ` follows takes it before the runtime can infer it (at the
  latest right before the lineage's next send; lemma F). `G` is the set of the messages so received or lost and not
  yet settled or taken off; the runtime's queues hold them besides `α`'s, which only makes it count more toward
  `queue` (durable-l0.md, lemma P').

The first draft's `α` (the queues to the component holding the messages peers have sent and no committed step has
taken; the queues from the component holding the originals the peer has not taken) does not give L0: a peer's send
may not be enabled in the model at the moment the peer makes it, and a rejected message would have to be the model's
rule 4, which needs that send. The difference in the queues from the component is exactly L0-F1 (10.2).

The point of `α`: **it reads only the store and the environment, never the executors' memory** (`G` and the parts
that `ρ` left are the proof's, built from the committed steps and the environment). A crash changes neither (the store
keeps what it accepted, SA3; a commit in progress is all or nothing, SA1), so `α` is the same before and after a
crash. That is the whole reason a crash is a delay.

### 4.5 The lemmas

- **L0 (the thin runtime refines the model; proved).** Without crashes and with the store replaced by
  memory (the 0.1 runtime), L0 is Theorem L0 of durable-l0.md (its section 5.3), proved there. Its environment:
  **E1**, peers follow their contracts (EA1); **E2**, the network keeps each queue's order unless the contract allows
  otherwise and loses within the `loss` budgets (EA2), and a message the transport reports lost was not taken; **E3**,
  every message carries an id, the same for the original and its copies, and on a keyed port its conversation's key;
  **E4**, a copy that reaches the runtime on a `provides` port without `dedup` is a copy of a message taken before on
  its queue, within the `dup` budget, and a peer ignores the runtime's copies or acts on them within that budget;
  **E5**, the host fires a timer or timeout with its generation, not early and within the lag, its clock does not go
  back, and each external is a predicate. The first statement had five conditions, each removed since by the fix of
  its finding: **C1**, every `dedup` record the model keeps is among its port's 64 newest records in the runtime
  (L0-F4); **C2**, a `pure` external answers alike for alike arguments across the steps of an instance (L0-F5; the second part of
  Theorem 1' still asks it, as its (d));
  **C3**, no opening of a conversation reaches the runtime while its port has `max + 1` conversation entries in `α`
  (L0-F3); **C4**, `G` is empty at every step that sends on a queue: the transport settles a message before the
  runtime takes any message that the peer sent after taking it, and settles the messages of a queue in the order the
  peer took them (L0-F1, also "out of order"; the HTTP adapter met neither C4 nor E2, L0-F2); **C5**, each reading of
  a timeline's counter and each value of it differs from the instance's first reading by at most 2^53 − 1, since the
  runtime checked its values for range before the translation η of lemma R and the model after it (L0-F7). What is
  left is **C4f**, C4's residue: on a port with a `loss` or `dup` budget, or a queue to the component that may be
  reordered, the runtime infers only the receipts every explanation of what it saw implies, counting the network's
  unseen faults without their budget, and a step has the room of the explanation that passed the fewest messages. C4f asks,
  of a step refused with `queue_full`, that one such explanation be a run of the model; every committed step is the
  model's without it (durable-l0.md, 5.2 and lemma G). The statement: for every finite execution of the runtime there is a run `ρ` of `M(P)`,
  chosen with hindsight for that whole execution, such that, up to the first breach of a monitored assumption and
  the first violation reported, after every transition of the runtime, `α` is the component part of `ρ`'s state at
  that point (up to the renamings of lemma R, and up to `G`, the messages the runtime holds that `ρ`'s peer took); every
  committed step is, in `ρ`, an `advance` and the counters' moves, then a `deliver` (after its late send and the lazy
  receipts it needs), `timer` or `timeout` with the same outcome, events and calls; every step refused with a violation
  that the step function gave is that violation of the model from `α`; and every other transition is no action of `ρ` or
  one of `advance`, `move`, `env_receive`, `lose`, `env_send` (an early send). The first draft's projection lemma is
  replaced by durable-l0.md's **lemmas P' and F** (a step from states that differ by `G` and by a memo that holds more,
  and the followed explanations with their early sends) and **lemma P** (projection:
  for `deliver`, `timer` and `timeout`, two states with the same component part, the same head taken and empty queues
  to the component elsewhere give the same kind of result, component part, events, outcome and calls) and **lemma T**
  (`tidy`: on a state whose queues to the component are empty, it keeps a conversation if and only if its `o` is 1 or
  its `co` is not empty, the same function on the runtime's state and on `α`). Its bounded check is G7 (section 9).
  Each condition was removed by the fix of its finding (C1 by L0-F4's, C2 by L0-F4's as L0-F5 says, C3 by L0-F3's,
  C4 by L0-F1's but for C4f, C5 by L0-F7's), and L0-F2's fix makes the HTTP adapter meet E2 (10.1, OP-0). The races
  of the review of pull request #67 are closed: C4r (CX1 of durable-l0.md 5.2, a peer with more than `queue` messages
  in flight) by the deferral c2, the runtime deferring a peer's message while the explanations it can follow disagree
  on a receipt it needs, and L0-G (CX2, the choice of `ρ`) by lemma F, `ρ` chosen with hindsight with `G` allowed. In
  the
  durable runtime the sequential publisher (3.5) keeps each queue's order (L0-F2), its wait for a settlement commit
  makes the lazy receipt's window longer (L0-F1, and C4r's deferrals), and each instance keeps its peers' sides (I6,
  with lemma F's followed configurations) and its counters' origin (L0-F7) with its state.
- **L1 (the step).** The successor the runtime commits is `Semantics.step`'s, for the generated component: PO17 (the
  generated handlers compute the interpreter's observation; po17-proof.md, 1.6) and `apply`, which commits `r.state`
  (case T12 of durable-l0.md, section 2.3).
- **L2 (the payload is complete).** Every field of `Instance` that a later entry reads is in the payload (3.2), or is
  a function of it: `due` is what `reschedule` computes from `state`, `gen` and `genTop`. Proof: by inspection of `Instance`
  and its readers in `index.ts` (`receiveIn`, `apply`, `reschedule`, `prune`, `settleIn`, `fire`, `timeout`, `tick`,
  `observeLag`, `forgetLag`, `observeRange`, `observeLines`); `made` and `current` live only within one step. The
  runtime's counter `seq` and its prefix `run` make the ids of new messages and exchanges; they are not in the
  payload, and need not be: the prefix is random per start, so ids made after a restart differ from those before
  (the 0.1 comment on `run` says so), and every id handed again is read from its outbox entry, not made again.
- **L3 (the outbox is the new messages).** The outbox entries of a commit are the messages the step appended to the
  queues from the component, in order, with the ids `emit` gave them (`apply`; for a replay, the copies of the
  recorded replies). Proof: `T` is built from the same list `sent` that 0.1 hands to `output`.
- **L4 (copies are invisible).** Under EA4 and `dedup` on the provides ports that receive copies: (a) the delivery of
  a copy on a `requires` port is a discard (`Semantics.deliver`, rule 3: `head.d && !p.provided`), on a `dedup` port a
  replay (the record is found by port, conversation and id); neither is visible, and neither changes the component
  part (a replay appends copies only, which do not count toward `queue` and which `α` leaves out); (a) is lemma D of
  durable-l0.md (under C1) and the copy cases of its section 6.5; (b) a copy handed
  to a peer is ignored by the peer (EA4), so it changes nothing of the environment part `α` reads; (c) the copies a
  replay appends are handed with the ids of the replies they copy, so EA4 applies to them too. Part (c) was false of
  the 0.1 runtime (finding F1) and holds since its fix (M4a). Which records a copy within the budgets can need is Lemma D2 of durable-l0.md (6.3a), and the runtime keeps those
  while the conversation lives. A copy that finds no record (beyond the retention, or in
  another conversation than its original: docs/limitations.md, "Keys (0.1)") is a breach (decision Q10), so it never
  runs a handler unseen. In process too the first of the two is a breach and not run, since L0-F29. In the durable runtime both are reported before any step and not run: a copy whose record
  was dropped while its id is kept, and, on a keyed `dedup` port, a copy of an id taken in another conversation (its
  record there, kept or dropped) that finds no record in its own (the 0.1 runtime runs it as a new record).
- **L5 (where a copy goes, for Theorem 1').** Let a commit append the unit `u = e1..em` to queue `q`, and no entry
  after `em`, and let the publisher be sequential (3.5). If `u` is handed again, after a restart or after an attempt with no
  word, it is handed after `u`'s first hand-off and before any later unit of `q`. *It also arrives before any later unit, by EA2:*
  a request that the runtime gave up does not take effect after a later one of the same queue. In the model, `dup(e1) ... dup(em)` taken right after the step that appended `u`
  places the copies after `em` and before any later unit, the same place, provided the peer took `u` in one commit (a
  copy of a message that the peer rejected there is answered as rejected, and moves nothing). If
  the peer took only `e1..ei` (`i < m`) before the unit was handed again, the copies of `e1..ei` reach the peer
  before `e(i+1)`, and no run of the model places them there: rule 7 appends a copy at the end of the queue, after
  `em`. That happens in two ways: the publisher hands `e1..em` one by one and the sender crashes after the peer took
  `e1..ei`; or the publisher hands the unit at once and the receiver takes its messages in separate steps and crashes
  after `ei` (the unit is then not settled, and is handed again whole). This is OP-1. Q1's unit hand-off closes the
  first, EA5 the second: with both, the peer has taken all of `u` or none of it when `u` is handed again, and in
  the second case the hand-off is `u`'s first arrival, not a copy.
  *Several units of one commit.* On a port with `redeliver` a commit's entries `e1..em` of a queue are units `u1..um` of
  one entry each. The publisher hands `u(j+1)` only once the settlement of `uj` is committed, so a copy of `uj` arrives
  after `uj` and before `u(j+1)`.
  - `j = m`: the copy is after all that the commit put there and before any later unit, where `dup(em)`, taken right after
    the step, has it.
  - `j < m`, and `uj` absorbed: the copy changes nothing at the broker, and `ρ` has no action for it. (What the broker
    answers to it settles the entry, and is read by the rules of 9.4 of f9-redelivery-proof.md, which hold of any true
    answer.)
  - `j < m`, not absorbed, and `order none`: `ρ` takes `dup(ej)` right after the step, and the peer receives the copy
    before `e(j+1)`, which that contract allows at no cost.
  - `j < m` otherwise: no run of the model has it there, since rule 7 puts it after `em`. It is the case that (a) of
    Theorem 1' leaves out.
- **L6 (timers).** After a restart, `reschedule` arms the same timers and timeouts, with the same deadlines, as were
  armed before the crash: both are functions of the committed state, `gen` and `genTop` (L2). A firing that the host
  still has of a timer dropped before the crash is stale after it too, also where its name has left `gen`: `genTop` is
  stored with it. A firing delayed by the crash is
  `advance` then `timer` (or `timeout`) in the model while it is within the lag; beyond it, the invariant of the
  model forbids the `advance`, and the runtime reports A1 (PO11) instead, which ends the theorem's prefix.
- **L7 (one chain per instance).** Under SA2 and SA1, the state records of an instance that ever were current form a
  chain `S1, S2, ...` in which `S(v+1)` was computed from `S(v)` by one step: every `ok` commit expected the version
  it read, and that read was a snapshot (SA4).
- **L8 (restart).** After RESTART, every instance with a record has been checked, every healthy one is rebuilt with
  the instance `α` describes, and every timer is armed (L6). Proof: SA3 for `list`, L2, L6.
- **L9 (retention).** While a copy's id is within the retention horizon, its delivery finds its id in `seen` and, on a
  `dedup` port, its record in the payload; while a retry's id is within the response horizon `R`, its commit record
  is in the store (the deletion rule, 3.4) and the retry is answered from it. Beyond them, a copy or a retry is
  reported if its id is still in `seen`, and undetectable otherwise (assumed). This is a condition on Q10's horizons,
  not a theorem, on every port without retention by age; on a port with it, L9a is a theorem.
- **L9a (retention by age; a theorem on the ports that opt in).** *Built with M4c (Q10 amended); the expiry check it is combined with below is item 9's M3.* Let port `p`
  (a provides port, with or without `dedup`) have the option `aged` with capacity `C`, each run on the instance with
  its own expiry `E` and skew `σ` (the options of that run, which a restart may change), and let its clock be read as
  `now(p)`, the larger of `runtime.now()` and `p`'s floor (its mark, the newest reading the payload holds for `p`, and,
  within the run, the newest reading taken on `p`, 3.2), every commit on the instance storing the reading it used as
  the new mark, and every refusal by item 9's expiry check on `p` (once built, M3) being answered only after an
  observation commit that stores its reading (3.7). Let `σ̂` be the largest `σ` any run has used on `p` and `B` the
  port's drop bound (3.2), both in the payload and never lowered. Let a commit `c` take inputs with ids `I` on `p` at
  the reading `τ` of its step, in a run of expiry `E_c` and skew `σ_c`, let `σ̂_c ≥ σ_c` be `σ̂` at `c`, and
  `ξ_c = τ + E_c + σ̂_c` its expiry instant, stored with its entries. Then: (i) at every later entry on the instance
  whose reading is at most `ξ_c`, `c`'s entry is in `p`'s response index and its commit record is in the store, each
  id of `I` that `c` took is in `p`'s `seen`, and, on a `dedup` port, each record `c` made is in the payload, or, where the broker of `p` sent an id again after its end, the record of the commit that ran it last; so a
  retry of any id of `I` is answered from `c`'s record (3.7), never run again and never reported by Q10, whatever the
  capacity of the run that reads it (the index is read before the capacity is applied, 3.7), and a copy of
  it is told by `seen` (4.7) and, on a `dedup` port, answered from its record as the model answers it; past that
  reading they stay together while the model keeps a record `c` made, and leave together, but for an id that another commit not past its own instant took too (or that the stamp of 3.2 names), which stays with its record until the last such commit leaves; (ii) after every commit,
  `p`'s `seen` holds at most `C` ids, its index at most `C` ids in all its entries, and, on a `dedup` port, the
  payload at most `C` records of `p`, counting the entries whose commit's stored `ξ` the reading has not passed, in
  every run whatever its `E`, with `C` the capacity of the run, or, after a restart that lowered it, the larger
  capacity under which the counted entries were admitted, until enough of them leave the count (none leaves by count,
  and no new id is admitted while the run's `C` leaves no room); past it, only the entries of the commits that made a
  record the model keeps, which the model's state bounds (3.2), and none of them counts again; and no port is full for
  ever: every counted entry leaves the count at a finite reading, and a unit none of whose ids is recorded, with more
  ids than the run's `C`, which could never find room, is refused at a reading past `B + E`, not deferred (3.7);
  (iii) a new id that arrives at a reading at most `B + E` (`E` of the run that reads) is deferred, with nothing
  committed, whatever its unit's number of ids; (iv) (i) to (iii) hold across restarts and takeovers, and across a
  change of `E`, `σ` or `C` between runs. With item 9's expiry check (item9-proof.md OI-11 (b)), reading the same
  `now(p)`: every arrival of an id the server has recorded that the check lets through finds that id in `seen`, its
  entry in the index and, on a `dedup` port, its record, or, if they were dropped while a later run's `E` lets the
  arrival through, is deferred before any step (iii); it is never run as new, and never refused as a unit over the
  capacity; and a request the check has refused on an instance with a record is refused at every later arrival of it
  while `E` is not raised: a later run with a larger `E` can let it through (refused with `t0` = 50 at the reading 100
  under `E` = 10, it passes at that reading under `E` = 60), and that is sound, since the refused request was never
  taken and nothing of it was recorded, so its take is a first delivery of a delayed message (3.7), and an arrival of
  an id the port did record is answered as above. *Proof.* An entry of `p`'s `seen`, index or
  records changes only with the payload, that is, only by a commit (SA1, SA3), and a restart reads the payload as it
  was written, the instants `τ` and `ξ`, the mark, `σ̂` and `B` with it (L2; a takeover reads the same state record,
  R5). On an aged port a commit removes what `c` added for one reason only: its reading is past `ξ_c`, read from the
  payload, and the model keeps none of `c`'s records (3.2); and it removes all of it at once, less the ids that a commit within its own instant took too (`ownIds`). An id belongs to one commit on every port but one whose broker redelivers: there each delivery of a message
  is a commit, which answers from the record that an earlier one made or, for a new enqueue, makes the id's record anew. (An earlier text took an id to belong to one commit everywhere: when the older commit expired, the id and the record
  of the newer one went with it, and the job ran again within its age. Shown.) So at a reading at most `ξ_c`, no expiry of another commit took an id of `c`. Not by count: a new id
  is taken only when, the entries past their stored `ξ` set aside (gone, or kept for the model outside the count,
  3.2), `seen`, the index and (on a `dedup` port) the records all have room for its ids, one slot per id in each, and
  is deferred otherwise with nothing committed (3.7); so no admission needs a drop, and (ii) holds by induction over
  the commits: a commit adds at most the room its admission found, and an entry leaves the count only by the reading
  passing its stored `ξ`, after which it leaves or, kept by the model, stays outside the count; since `ξ` is fixed at
  its commit and the readings never go back, it never returns to the count, whatever `E` a later run has (a raise of
  `E` at a restart changes the `ξ` of the new run's commits only). A restart that lowers `C` drops nothing (no entry
  leaves by count) and admits no new id while the counted entries leave no room under the new `C`, so the count never
  rises above the larger capacity and falls under the new one as entries pass their `ξ`. A counted entry passes its
  `ξ` at a finite reading, whether or not the model keeps its record, so a full port takes a new id again then, if
  the id's unit fits `C`: on
  a plain `dedup` port of capacity 1 (the model keeps the client's last message, `last`), the next request is
  deferred until the previous commit is past its `ξ` and taken after, and its take replaces `last`, so that commit's
  entries leave. Not by a refused step: on a port without `dedup` the ids are the monitors' (3.2), changed only by the
  commit of a step that takes its input (`takeCopies` in `runtime/durable/index.ts`); on a `dedup` port the ids and
  the records are the 0.1 instance's, which is in the payload and is written only by the commit of the step that
  changed it; a step refused, deferred or thrown commits none of it. The readings are non-decreasing: each is at least
  the floor, the mark is the largest reading any commit or stored refusal used, and within a run the floor holds every
  reading taken; so once a commit has removed `c`'s entries at a reading past `ξ_c`, every later reading is past it
  too; contrapositively, at a reading at most `ξ_c`, `c`'s entries are there. (iii) is the admission of 3.7, which
  reads `B` from the payload, before the capacity is applied, so a new id at a reading at most `B + E` is deferred
  whatever its unit's size. The index is read before both (3.7), so a retry of a recorded id is answered from its
  record whatever the run's `C`, and the 422 is given only to a unit none of whose ids is recorded, at a reading past
  `B + E`; by the corollary below, with item 9's check, such a unit holds no id of a commit the port has dropped, so
  the 422 says a unit not taken, as D-FT-1 needs. The commit record that `c`'s index entry names is live while the
  entry is in the index: the deletion rule releases a commit record with an input only after its entry has left the
  index (3.4), and D2 only
  delays a release; so the record is in the read (K2) and the retry is answered from it. Since what `c` added leaves
  together, and an id that several commits took with the last of them, an id in `seen` with no entry, or with its `dedup` record gone, never arises from the port's own commits,
  which is why Q10's reports of both are L9a's monitor on an aged port (3.7). For the corollary: the check lets an
  attempt of `r` through only when its timestamp `t0` is at least `now(p) − E`, so only when `now(p) ≤ t0 + E`; the
  first attempt of `r` was sent before any attempt of it arrived, so `t0` is at most the server's reading at that
  sending plus `σ_c` (the skew declared by `c`'s run, whose check refused a `t0` beyond it), at most the reading at
  the arrival of the attempt `c` took plus `σ_c`, at most `τ + σ_c ≤ τ + σ̂_c`; hence `now(p) ≤ τ + σ̂_c + E`. If
  `c`'s entries are there, the arrival finds them. If they have left, they left at a drop past `ξ_c`, which set
  `B ≥ τ + σ̂_c ≥ t0`, so `now(p) ≤ t0 + E ≤ B + E`: the arrival, finding no entry of `r`, is a new id, deferred by
  (iii) before the capacity is applied, so never refused as a unit over the capacity. The second case needs
  `τ + σ̂_c + E ≥ now(p) > ξ_c = τ + σ̂_c + E_c`, so `E > E_c`: it arises only after a restart raised `E` above the
  expiry of the run that made a dropped commit. And (iii) then defers for at most the raise: a commit `k` that set `B = τ_k + σ̂_k` was dropped at a reading past `ξ_k = B + E_k`, so the reading passes
  `B + E` at most `E − E_k` later, and with no raise (`E ≤ E_k` for every dropped commit) a reading past the drops is
  past `B + E` already. A request the check refused at a reading `ρ` (`t0 < ρ − E`) on an instance with a record is
  answered after `ρ` is in the mark, so every later reading is at least `ρ` and refuses it again for the same `E`;
  under a larger `E` of a later run it may pass the check, and is then a new id under (iii) or the copy (i) answers,
  as any arrival; its take is sound, since the refusal took nothing and recorded nothing of it (its observation commit
  stores the mark only), so in the model the message was in flight and its take is its first delivery, a delay. The
  comparison is strict: an entry is kept at `now(p) = ξ_c`, where an attempt with
  `t0 = τ + σ̂_c` still passes the check of a run with `E = E_c`. ∎ *Why dropping a `dedup`
  record by age is sound.* The model keeps a record only while L0-F4 needs it (each conversation's client's last
  message, and the message a broker may redeliver), and the age rule never drops one of those (3.2); the records
  beyond them are kept by 0.1 only because the runtime cannot see whether a copy is still on the network, and that is
  the time the age rule bounds. With item 9's expiry check (built with item 9's M3, which turns the option on for
  every rr port), a copy of an id that passes the check finds its record by (i), or, its record dropped by a run of
  smaller `E`, is deferred before any step by (iii) (the corollary); an arrival past `t0 + E` is refused as expired,
  before any step (item9-proof.md OI-11 (b)), so no copy can need a dropped record, and dropping it changes no answer
  the model gives.
  Without the check, a copy that arrives while its id is kept is answered from its record as before, and a copy whose
  record left while its id is kept would be reported by Q10's existing monitor (the `record` finding), which by (i)
  the age rule never makes; a copy that arrives after its id and record have both left finds neither and runs as a new
  message, the case L9 names beyond Q10's horizons on the other ports. That case exists only in the gate, never in a
  host: until item 9's M3 the option is internal (3.2), set by the gate `retention` alone, and M3 sets it only
  together with the check, so no deployment runs an aged port where a late copy is run rather than refused. What it
  rests on, named: the client's skew `σ` (declared, an id beyond it refused by item 9's check), and the server's
  readings tracking real time apart from the steps back that the floor makes up for (as item9-proof.md OI-11 names it;
  across a restart, on an instance with no record, the floor is `runtime.now()` alone, 3.7).
  Its gate is `retention` (section 9).

### 4.6 The proof of Theorem 1

Fix the finite execution `E`, cut at the first breach of a monitored assumption, and `ρ`, the run of `M(P)` that L0
chooses for the whole of `E` (4.4; a crash and a restart are no transition of the thin runtime, case 2). By
induction on the transitions of `E`. Invariant: after each transition, the part of `ρ` up to it goes from the initial
state to `α(K)` (up to `G`), with the same observation as the prefix of `E`, and its fault actions are the network's
(losses, and out-of-order takes where allowed).

Initially both are the initial state (an instance with no record is in its initial state, `Runtime.instance`).
For each transition `t` of `E`, with `K` before and `K'` after:

1. **A read, a check, the computation of a step, a report, the arming of timers.** They change neither the store nor
   the environment: `α(K') = α(K)`, and `ρ` is kept.
2. **A crash, at any point of 3.8**, and **a restart**. The memory is lost; the store is unchanged (SA3) and a commit
   in progress is whole or absent (SA1). The environment is unchanged. `α(K') = α(K)`. In particular:
   - at χ0 to χ2, the input was never taken by a committed step, so it has not entered `ρ` (late send, 4.4): the
     model delays it. Its sender sends it again with the same id, or not; either way no new message enters `α` (a
     resend of a message no step has taken is not a copy: it is the same first send, EA4 and the receipt rule
     of 0.1: "a copy that arrives before its original is the message", spec "Semantics"). The externals called by
     the lost attempt are predicates with no effect (named in 1.3);
   - at χ3 to χ7, the step is committed: `α` already contains it (case 4 took place). What is lost is an ack, a
     check, an arming or a report: the ack is not in the model; a lost check is run by the restart (PO2); the arming
     is redone (L6, L8); the report is F3;
   - at π1 to π3, the unit is unsettled in the store (π1, π2) or settled (π3). While it is unsettled it is in `α`'s
     queue (unless lazy receipts took it, `G`), whether or not the peer took it before the crash: `ρ` takes its
     `env_receive` or `lose` at its settlement commit (case 7). If the peer took it, the unit handed again after the
     restart is a copy (case 6); if not, the hand-off after the restart is its first arrival.
3. **The environment's own transitions** change nothing of `α`; `ρ` takes the model's actions for them later (4.4).
   A peer's first send of a message is `env_send` (rule 1) when the runtime takes the message in a committed step,
   right before that step (case 4), not when the peer sends it (late send); a message no committed step takes never
   enters `ρ`, but for lemma F's early send: right before a take that `ρ` places before the message arrives (that of
   a message whose settlement commit came first, case 7), where it waits in the queue to the component, as 4.4 says.
   A peer taking a message is `env_receive` (rule 2), and the network losing one is `lose` (rule 6, within the budget
   by EA2), taken at the message's settlement commit (case 7), or earlier as a lazy receipt: right before the late
   send of a message that the peer could send only after taking it, right before the settlement of a later message
   of its queue that the peer took after it, or where `ρ`'s lineage takes it (lemma F; it joins `G`). A peer's resend
   of a message no step has taken is not a transition of `α` (case 2).
4. **A commit of a visible step** of `deliver` (rules 5), `timer` or `timeout`. By EA2 and EA3, the message the step
   takes is the next of its queue in send order (or the one the contract's `order none` or `reorder` budget allows,
   with the budget spent as the model spends it), and its late send (case 3) puts it in the queue to the component in
   `ρ`, otherwise empty but for early sends behind it (it is first: they keep their order), or its early send put it
   there before. A unit receipt (3.7) is `m` such steps in a row in one commit: extend `ρ` with all of them
   (a crash before its commit took none of them: case 2). By L7 the step starts from the state of `S(x)`, by L0 and
   L1 its result is the model's successor of `α(K)` (with `G`: lemma P'; after `advance` to the step's `now`; a step
   whose `now` is past a
   deadline plus its lag is a breach of A1, which ends the prefix, L6), and its observation is the model step's. Its
   outbox entries are the messages the model appends (L3). Extend `ρ` with the lazy receipts and the late send the
   step needs (case 3), `advance` and the step.
5. **A commit of an invisible step**: a discard, a rejection, a replay. A rejected original is
   its `env_send` and the `deliver` that rule 4 rejects, or no action, as the run that lemma F of durable-l0.md chooses
   has it (its peer may keep its contract: L0-F8); the commit stores the peer's side with both. For a copy (discarded,
   replayed), L4. In both, `α(K')` is `α(K)` but for `now`, and `ρ` takes only the `advance` to the step's `now`.
6. **A hand-off.** A first hand-off changes nothing of `α` (the unit is in its queue since its commit). A hand-off of
   a copy (after a restart, or the transport's own retry) changes nothing of `α` by L4 (b) and (c).
7. **A settlement commit.** For each message of the unit in `G`, `ρ` took its `env_receive` or `lose` already (a
   lazy receipt): it leaves `G`, and `α` is unchanged. For each of the others, `ρ` first takes the lazy receipts (b)
   of 4.4: the `env_receive` or `lose` of each earlier unsettled message of the queue, not in `G`, that the peer took
   or the network lost before it, in the queue's order; each joins `G`, and `α` is unchanged. Then `ρ` takes
   `env_receive` (taken) or `lose` (lost) of the message itself, first in its queue unless the contract allows
   otherwise (EA2), and `α` changes as the rule changes the state (durable-l0.md, case T13); before that take, the
   early sends of lemma F that `ρ`'s lineage made before it (messages that arrive later), each an `env_send` that
   waits in the queue to the component and changes nothing of `α` (4.4).
8. **A step refused as a violation.** It commits nothing of the step: only its refusal entry (item2-proof.md, Q3), an
   observation commit, which changes no component part.
   For a violation that the step function gave (T11 of durable-l0.md), by L0 the model's step from `α(K)` is the same
   violation (`ρ` chosen, as `E` ends there, with `G` empty on the step's queues: lemma F), so `ρ` followed by that step
   ends in the violation; the observation of `E` records the refusal at that point, as `viz run` records the violation.
   If `P` was proved, no such step exists. A refusal for the host's error (`runtime.no_adapter`,
   `runtime.adapter_not_boolean`, `runtime.impure_answer`, a reentrant delivery; of its own `fresh`, an error,
   `runtime.not_opaque` or `runtime.new_not_fresh`: T10), a thrown step (T9) and a refusal
   outside the date ranges (T3, a breach) are not model violations: they change nothing of `α` and are no action of `ρ`.
   In a unit receipt, a delivery refused as a violation refuses the whole unit and commits none of it: the observation
   of `E` ends just before the unit, with the violation reported as the unit's, and the model's run from `α(K)` that
   takes the unit's earlier deliveries reaches the same violation. A delivery that throws (a runtime error) leaves
   nothing of the unit committed: case 2 at χ1 for each of its messages.

Every case keeps the invariant, and no case adds a fault action other than the network's (cases 3, 4 and 7). So the
observation of `E` is that of `ρ`, a run of `M(P)`. As `E` is any finite execution, every violation a step of the
runtime would show is one of a run of `M(P)`: the claim on proved properties holds. ∎

Theorem 1 holds given L0, which durable-l0.md proves in an environment that satisfies E1 to E5, with the residue C4f
on the ports whose network faults the runtime cannot see (4.5); L1 to L9 are proved above (L4 (c) after the fix of
F1, L9 as a condition, a theorem, L9a, on the ports with retention by age). The conditions C1 to
C5 of L0's first statement were removed by the fixes of L0-F1, L0-F3 to L0-F5 and L0-F7 (10.1, OP-0), so Theorem 1 carries C4f.

**Concurrent executors.** With two executors on one instance (the lock of section 7 failed) and a store that
satisfies SA1 to SA4, every `ok` commit expected the version it read (SA2), so L7 still holds: the chain is one, and a
step whose commit fails changed nothing of the store, so it is case 1 (its computation is lost, like a crash at χ1).
Two publishers on one queue may hand one unit twice and out of place; under EA4 that copy is invisible (L4), so
Theorem 1 still holds. With fencing (durable-op6.md section 5.7), more holds: the older run's commits after the fence
are refused (`fenced`, a case 1; one answered `fenced` that applied before the fence is a crash at χ2, case 2), its
hand-offs are refused by a VIZ receiver that took a higher generation or come before it (a first arrival or a copy in
place), and no breach ends the prefix because of a second executor (Lemma D); so Theorem 1'
holds too, for receivers that can be fenced and satisfy EA5, and a breach names every effect (P4F) outside the window
W-ext (and W-peer), and with R6 in it as well (durable-op6.md section 6). The broker of a port with `redeliver` cannot be
fenced: a paused run may hand a unit after a later one of the same commit was taken. For an answer that changes nothing (A8).
For another message it is W-peer, as for every peer outside VIZ.

**Redelivery by a broker** (F9, `redeliver on p`). A broker's redelivery carries the message's id, so the runtime
sees it as a copy. Under the durable profile the port has `dedup`, the copy is replayed (L4), and the crash adds
nothing to F9's assumption that the broker behaves like its row. Without `dedup` the redelivery runs the handler;
whether that is the model's `redeliver` (enabled only when nothing of the conversation is in flight, `step.ts`) is
F9's assumption, unchanged, but a crash that keeps an `Ack` in the outbox makes a real broker's redelivery while the
`Ack` is pending more likely. Item 1 adds no claim there.

### 4.7 Theorem 1': copies that a receiver acts on

Where EA4 fails for a peer, or a `provides` port without `dedup` receives copies, a copy is visible and must be a
model action:
- **An output copy** (a unit handed again) is `dup` of each of its messages that is not absorbed (rule 7), taken in `ρ`
  right after the step that appended the unit. By L5, with (a) and (b) of Theorem 1' and
  the sequential publisher, the copies are where the runtime puts them. That the peer reacts to a copy as the model's
  rule 2 says (it moves if its protocol takes the message, and ignores it otherwise) is the same assumption on peers
  that 0.1 makes for every message. The run is constructed after the fact, so `ρ` may take the `dup` before the
  crash that causes it; trace inclusion needs no more (the run of the model is only required to exist).
- **An input copy on a `provides` port without `dedup`** runs the handler. In one run it is a message that the client sent anew: the component's gate takes it, so the client may
  send it (T5 of durable-l0.md). In another, where (c) and (d) of Theorem 1' hold, it is a model action, as `resend`
  (rule 8: a copy of the client's last message, even if delivered) or as `dup` (rule 7), made while the original was in
  the queue, so that it comes behind the later messages that were in the queue too. EA3 does not forbid that: it binds
  the client's own sends, and `ρ` may send a later message before the original is taken. Lemma CP says how far behind a
  copy can come. The runtime keeps the messages within that bound (`near`, 3.2), or within that of Lemma CP3 once it has
  forgotten a message of which a copy may still come, and a copy of any other is a breach ("a copy out of place"). Only
  a message first taken changes `near`, so every copy out of place is reported, and none hides a later one. **Under
  `order none`** no number of later messages puts a copy out of place, and only its `dup` is counted: rule 7 made it
  while the original was in the queue, and it waits there while later messages overtake it. Under a `reorder` budget of
  the port later messages may overtake it too, and each overtaking spends one of the budget. The runtime does not see
  them, and counts none (OP-8), as for an original. So there it does not tell a copy that came behind more messages than
  the budget can explain (OP-14). rule 7 made it while the original was in the queue, and it waits there while later messages overtake it
  (under `reorder` each overtaking spends one of that budget, which EA2 assumes is enough, as for an original: the
  runtime sees neither, and counts none, OP-8). A copy in another conversation than its original stays out of place
  under any order: a `dup` is in its
  original's queue. The original's conversation is this queue's when the id is in its `near`; else it is read from the
  record of the commit that took the id first: on a keyed port whose queues may be reordered, a commit's trace names the
  ids it took for the first time (`first`, those not among the ids kept), and the response index gives the commit's
  conversation. An index entry alone does not show it: copies and committed rejections have entries too. A commit record
  stays as long as its entry is in the index (3.4), so the evidence is bounded by `R`; a copy whose first take left the
  index is not shown to be of its queue, and is reported. The breach says so, and not that no run has the copy.
- **The budgets.** An answer to a broker is not counted (A8). Each other message on its port is, as on every port. A host
  whose adapter ignores a repeated `Message-Id` says so with the option `copies`: that is EA4 for that port, and then
  nothing is counted or out of place there. Each copy spends one `dup` of its port's budget. The runtime cannot know whether the peer took a
  unit before a crash, so it counts every unit it hands again after a restart, and every retry of the transport, as
  copies, to every receiver but a VIZ peer (decision Q16, the owner's choice: "learn VIZ peers"). A VIZ peer is a
  receiver that has answered a hand-off on the port with its fencing headers (the instance's `peers`, 2.2 of
  durable-op6.md; with `peerAuth` keys, M4c, only headers whose signature verified count, durable-op6.md 11, so that no
  party without the peer's key can make a receiver outside VIZ look like one); a receiver not heard from yet is
  counted, and one that takes a unit without fencing headers is forgotten as a VIZ peer, so it is counted again (under
  `"none"`, as built; with `peerAuth` keys an answer without fencing headers on a port whose VIZ peer is learned with
  keys, or configured in `peerAuth.ports`, takes nothing: it is no answer, `unknown`, and the peer stays learned,
  durable-op6.md 11.2). The one rule of the default: a unit handed again goes uncounted only when every earlier attempt
  of it was handed by this run and answered with the fencing headers of one VIZ store, the port's learned peer or, where
  none is learned yet, any one (the publisher's `heard`), since only then is every receiver the unit reached known to be
  a VIZ peer, which acts on no copy (a peer is learned by a unit it takes; one that has only deferred the port's first
  unit, or answered it 403, has answered with its headers all the same). A unit a lazy receipt settled in part is the
  same unit: what is left of it was in each of its attempts, so it is handed again, counted under the same rule. An
  attempt with no such answer (an answer lost: `unknown` without the headers, a transport that threw; an attempt of an
  earlier run, which this run never heard) may have reached a receiver outside VIZ that took the unit and has replaced
  the peer, its answer never seen, so the peer stays learned and each later hand-off of the unit is counted. An explicit
  `copies` option overrides the default. A copy beyond the budget is a breach of the monitored fault budgets (the
  design's ledger); the copies of one unit handed again beyond it are one finding, with one id, reported once in a run
  (durable-op6.md 11.5): the breach is that the unit was handed beyond the budget, each later count adds to it, and is
  committed before its hand-off like the first. N7 in 0.4 (copy insensitivity) is the way to remove the budget.
- **Why a VIZ peer needs no count.** Only the durable mode answers with fencing headers, and it takes a hand-off
  of a VIZ sender as a unit that may be a retry (3.7): a copy of a unit it answered is answered from its response index,
  with no step (gate `unit`; a commit only where it raises the fence, R3); a copy whose commit left the response horizon
  is a finding, not run (Q10, PO11 (ii)), or, when none of the unit was taken (each message rejected, or refused past
  `max`), has its answer again, kept as long as the id of one taken (`turned`, 3.2; L0-F22 of durable-l0.md; gate `r3`),
  or it is fenced, when an earlier run of the sender handed it (R3); a copy of a unit it did not answer is, for it, the
  unit's first receipt. So the peer acts on no copy: EA4 holds for it, and by case 6 of 4.6 the sender's run without the
  copy (no `dup` in `ρ`) is a run of the model, the peer's answer to the copy being the one it gave. The copy, if any,
  is the receiver's to account for, in its own model, by its own monitors. A port has one receiver in the model; the
  store id that answered names it.

**Lemma CP (the place of a copy).** *Take a port that the component provides, whose contract is in order, with no
`reorder` budget and no `redeliver`. Let `q` be its `queue`, and `D ≥ 1` and `L` the sums of the `dup` and of the `loss`
budgets that cover it. In a run of the model, let a copy `c` of a message `m` be taken after `m` was first taken.
Between the two takes the component takes at most `B` other messages of that queue for the first time, where `B = 0` for
`q = 1` and `B = q - 1 + min(L, D - 1)` else. A message that was turned away before `m` was first taken, and is now
taken by a copy, is not counted.*

(`copyReach` in `packages/vizlang/src/runtime/place.ts` is this number, with the smaller one of Lemma CP2 and the wider
one of Lemma CP3, in one place. On a keyed port the queue is the conversation's. Turned away: answered with no handler
run, as rejected or refused. A port with request clauses has `dedup`, so no handler runs for a copy there: the monitor
does not ask, and the lemmas are not said of it. Where the port has `from`, the sender is one more value of the message,
which a copy keeps, and the proof reads no value.)

*Proof.* Let `c` join the queue at `t`, and let `m` be first taken at `s`, from the entry `e`. Each message `y` that is
counted is taken from an entry `f`. The queue is in order, so `f` stands behind `e` and before `c`: it joined before
`t`, and it is still in the queue at `s`.

*Rule 7 made `c`.* Then the original of `m` is in the queue at `t`, before every copy of it, so `m` is not taken yet:
`t` is before `s`. It has one of the `q` places, and copies need none, so at most `q - 1` of the `y` have their original
in the queue at `t`. Let `y` be another one. Its original was sent before `t`, as `f` is there, and is gone by then. It
was not taken, or `y` was first taken before `t`, and so before `s`. If it was turned away, `y` is not counted. So it
was lost, and `f` is a copy, made by rule 7 before the loss, or by rule 8 before or after it. That is one `loss`, and
one `dup` besides that of `c`, for each such `y`: at most `min(L, D - 1)` of them.

With `q = 1` there is no `y` at all. `f` is behind `e`, and so behind the original of `m`, which stays in the queue until `t`
at least. If `f` is an original, it was let in beside that of `m`. If rule 7 made it, its original stood beside that of `m`.
Both need two places. If rule 8 made it, `y` was sent after `m`, while the original of `m` had the only place.

*Rule 8 made `c`.* Then `m` is the last message that the client sent, so each `y` was sent before it. The original of
`y` stood before every entry of `m`, so it was gone at `s`, and `y` had not been taken: it was lost, or turned away, and
then `y` is not counted. Again that is one `loss` and one `dup` for each `y`.

With `q = 1` there is none: `f` joined after `m` was sent, since it is behind `e`. Rule 8 did not make it, as `y` is not the
last message then. Rule 7 needs the original of `y` in the queue, where it had the only place when `m` was sent.

A contract timeout takes the conversation away, with both queues and the client's last message, and spends no `loss`. So does
the end of a conversation once both queues are empty. Neither leaves a copy of a message from before, so `c`, `m` and every
`y` are of one life of the conversation, and no message is missing in it but by a `loss`. ∎

**Lemma CP2 (the ends take turns).** *If no state of the contract lets both ends send, if after a message of one end only the
other may send, and if it has no timeout, then the number is at most `min(B, D - 1)`.*

*Proof.* Count the ends that may send next, each in the state it is in, and add the messages in both queues, copies
included. The count is at most 1 at the start. A send takes one end and adds a message. A take that moves the receiver
removes a message and adds at most one end, which could not send before. A message that is lost, that a peer ignores, or
that the runtime rejects only lowers the count. A conversation that is dropped with both queues empty, or that starts
again in its last state, has at most 1. Only a copy adds 1, so the count never passes `1 + D`.

If rule 7 made `c`, then just after `t` the queue has the original of `m`, the entry of each `y`, and `c`. So two more
than the number of the `y` is at most `1 + D`. If rule 8 did, each `y` is taken from a copy, by the proof above, and `c`
is one more copy: their number and one is at most `D`. ∎

**Lemma CP3 (every other message counted).** *On a port as in Lemma CP, let a copy `c` of `m` be answered after `m` was
first answered. In between, at most `B'` other messages of that queue are answered, whatever became of them, and also if
they were answered before `m`. `B' = 0` for `q = 1`, and `B' = q - 1 + min(q - 1 + L, D - 1)` else. Where the ends take
turns as in Lemma CP2, `B'` is at most `D - 1`.*

*Proof.* Let `m` be first answered at `s`, from the entry `e`, and let `c` join at `t`. Each other message `y` that is
answered in between is answered from an entry `f` behind `e` and before `c`.

*Rule 7 made `c`.* The original of `m` is in the queue at `t`, before every copy of it, so nothing of `m` is answered
yet: `t` is before `s`. At most `q - 1` of the `y` have their original in the queue at `t`. The entry `f` of any other
is in the queue at `t`, and the original is not, so `f` is a copy: one `dup` besides that of `c`, at most `D - 1` in
all. Such a `y` is one of two kinds. Its original was in the queue when `m` was sent: at most `q - 1` of them. Or it was
not. If it was gone by then, nothing makes `f` behind `e`: rule 7 needs the original, and rule 8 needs `y` to be the
client's last message. So `y` was sent after `m`, and its original stood behind that of `m`, which was not answered
until `t`. So it was not answered either, and it is gone: it was lost, at most `L` of them.

*Rule 8 made `c`.* Then `m` is the last message that the client sent, and each `y` was sent before it. Its original
stood before every entry of `m`, so `f` is a copy, made after `m` was sent: by rule 7, since `y` was not the last
message any more. So the original of `y` was in the queue when `m` was sent. There are at most `q - 1` such `y`, and at
most `D - 1`.

With `q = 1` there is none, by the proof of Lemma CP, which did not use there that `y` was new. Where the ends take
turns the proof of Lemma CP2 serves, as it did not use it either. And what the proof of Lemma CP says of a contract
timeout and of the end of a conversation holds here too. ∎

*What the runtime forgets.* The runtime knows a message that was answered before by its id in `seen`, or by its answer
in `turned`. Each list keeps the last `idHorizon` of its port. A copy of a message that has gone from them is taken for
a new one, and counts in `near` as one, though Lemma CP does not count it. For each message of `near` it counts once at
most: before it could go again, the id of that message would have gone. So from the first time that the lists may have
lost a message of which a copy may still come, the runtime takes `B'` (`forgot`, 3.2; `mayForget`). On a keyed port that
is when the first one goes, since those after it may all be of other conversations. On a port with one queue it is
never, unless `idHorizon` is `B'` or less: all those after it are of its queue, and no copy comes behind so many. What
had left `near` by then had an exact count, past Lemma CP's number, so no copy of it can come. So on a port of Lemma CP
the runtime tells no copy as out of place that a run has as a copy, whatever it forgot. On a port with retention by age
a message goes only when a copy of it would be refused for its date (L9a).

*What the lemmas do not say.* They say how late a copy can come at most. They do not say that every copy within that has
a run: where (c) or (d) of Theorem 1' fails, there may be none (OP-14). Nothing is claimed for a port with `redeliver`,
where the broker sends from a queue of its own, nor of how far a copy comes under a `reorder` budget.

*Checked* against the step function (`test/copy-runs.ts`). In every run of six contracts, with up to five messages of
the client, no copy comes farther behind than `B` and `B'`, and one comes as far. Every sequence of up to five takes of
seven contracts whose client sends at any time has a run with its copies exactly where Lemma CP and the budgets allow
it, and the durable runtime tells the ones farther behind. In four scenes it has forgotten a message, and it tells no
copy there that a run has.

*Proof of the second part of Theorem 1'.* Take the run `ρ` of the first part. Take out the sends of the clients, those
that stand for copies too, and put the clients' own sends and the copies at the places that (c) gives. Everything else
stays where it is, the receipts of the clients too: one that a client's state does not take is ignored, and leaves the
queue as before. Each send and each copy is enabled, by (c), and each queue gives the component the same messages in the
same order. What a client sent is read by the component's steps in two other ways only. `new` gives no value that the
state holds, a queue included: by (c) no message has a value that `new` gave after its place. And the memo keeps the
answer of an external while its arguments are somewhere in the state, a queue included. So this run may have kept an
answer that `ρ` asks for again, and by (d) the host gave the same one. (Only a copy that is made right before it is
taken keeps no answer: a `resend`, which needs that no message of the client came in between and that the conversation
of the original lives.) So each step is the same, with the same observation. On a port with `dedup` a copy is answered
from its record, in this run as in the runtime, and is no visible step. ∎

**Lemma N (a copy whose delivery changes nothing; the owner's decision).** Let `ρ` be a run of the model in which a
copy `c` to the component, made by a `dup` (rule 7) or a `resend` (rule 8) at step `j`, is delivered at step `k` and
the delivery changes nothing: rejected (rule 4: outside the protocol, or an instant outside its window), or the last
step of `ρ`, refused for a violation. Let `c` be taken as a copy at `k` (no original of it is left in its queue for it
to overtake, rule 2). Then `ρ` without steps `j` and `k` is a run of the model, and every other step has the same
outcome in it.
*Proof.* Step `j` adds `c` at the end of one queue to the component and spends one `dup`; nothing else (rule 7 gives
the original an id only on a requires port, where a delivered copy is discarded, rule 3, so `c` is not rejected
there). Step `k` takes `c` off that queue, and spends a `reorder` if `c` was not first and the contract is ordered.
A rejection returns the state with only that change: no transition of the protocol, no variable, no event, no
property observed, no record of a `dedup` port (step.ts, `deliver`: the rejections return before rule 5). A step refused
for a violation is the last of `ρ`, and the runtime keeps the state before it (the step is refused, 0.1's rule), so the
model's state after it is no state of the run. Between `j` and `k`, `c` holds no place in its queue (a copy does
not count against `queue`), and no step acts on it (a `dup` needs an original; a `lose` or a `deliver` of it would
be its fate, and `k` is). So without `j` and `k`, every other step finds the same component state, the same queues
less `c` (each index on that queue past `c` one less), the same outputs, and budgets spent less by one `dup` and
perhaps one `reorder`: every step stays enabled, with the same outcome. The answer the adapter sends for the
rejection or the refusal is no model action, and the sender's protocol does not move on it
(rule 4 moves no state). ∎

The runtime spends no `dup` for such a copy (round 1's rule: a committed rejection is no receipt, and a refused step
commits no input), and the run it reports is `ρ` without `j` and `k`, which Lemma N shows is a run of the model. A
message whose earlier deliveries were all rejected, or refused past `max`, has had no receipt: the first of its copies
that is taken is its receipt, and spends no `dup`, though the trace that the network made spent one on that copy.

**Lemma S (the run without faults).** Let `ρ` be a run of the model on a service with no `broker`, in which no step is
refused for `queue_full`. Let `σ` be made from `ρ` so: every send and receipt of a peer, loss and copy is left out, and
so is every delivery that is rejected, replayed or discarded; each message that the component takes, or refuses past
`max`, is sent by its peer right before its delivery; each output is received by its peer at once; `new` gives the name
that it gave in `ρ`; every other step (a timer, a timeout, time, a clock) stays as it is, with the same external results.
Then `σ` is a run of the model with no fault. Its kept steps have the same events and outcomes as in `ρ`, and after each
one the component's part of the state is the same: its variables, its place in the protocol of each port and of each
conversation that it takes part in, its timers and clocks, and its instants. The `dedup` records are no part of it, nor
are the memo of the pure externals and the used keys, from which an entry leaves when its value is nowhere else in the
state, queues included.
*Proof.* By induction on the kept steps, with this invariant: the component's part is the same in `ρ` and `σ`; every
queue of `σ` is empty; and in each conversation of `σ` the peer's state is the component's.
- *A step left out* changes no component's part. A send, a receipt, a loss and a copy act on a queue, the peer's state and
  a budget (rules 1, 2, 6 to 8); a rejection and a discard return before the handler (rules 3 and 4); a replay sends the
  replies recorded, and runs nothing.
- *A message taken or refused past `max`.* The component's protocol takes it in the state `mv`. In `σ` the peer is in that
  state and the queue is empty, so its send is enabled, and the delivery that follows finds the same component's part. If
  it opens a conversation, there is room for the send: `σ` holds only conversations that the component takes part in,
  at most `max`, and the model lets the peers open one more; one refused is removed. With `key fresh` no used key is sent
  again: such a port has request clauses, one request open at a time, and its conversation closes only by its answer, so
  what is still in flight at the close is a copy, which its record answers, and `σ` has left it out.
- *The step itself* reads the component's part, the message, the instant and the external results, all as in `ρ`, and the
  room in the queues that it sends to. Those are empty in `σ`, so a send that had room in `ρ` has it in `σ`; a step that
  `ρ` refuses for any other cause is refused for it in `σ`.
- *The names.* The name that `new` gave in `ρ`, or that a peer brought in, is in no part of `ρ`'s state before that step, so in no part of
  the component's in `σ`. One place in `σ` may still hold it: the last message of a client (kept for rule 8 alone), where in
  `ρ` a later message, left out of `σ`, has replaced it, with the `dedup` record, the memo entry or the used key that
  lives as long as it. No step of `σ` reads that message, since `σ` has no `resend`. There `σ` gives the value another name
  from there on. An opaque value is only compared for equality, so any name that `σ` does not hold serves. An `ordered`
  value takes a new value in the same place of the order among those that the component's part holds: the values are the
  decimals, so there is one, not held by `σ`, below them all, between any two and above them all, and the client of the
  model may pick a new one in each gap (`gaps`, lang/ordered.ts). So the names of `σ` keep the equalities and the order of
  those of `ρ`, step by step, and a program that only compares them does the same: no outcome changes, and no event but
  for the name. `σ` is a run of the model up to that renaming, under which a property has the same truth, since no
  monitor holds the old value.
- *An output.* The peer is in the state that the component sent from, so its protocol takes the message: it receives it,
  and the queue is empty again. A timer and a timeout depend on the component's part only; a timeout empties a queue that
  in `σ` is empty.
No kept step spends a fault. ∎

What `σ` carries over: a property on events and instants, `for each` included, since the same events have the same truth
of it over the run (the monitor of the model picks its value at a peer's send, which `σ` has at another place). What it does
not: `respond` without `within`, and deadlock, which are judged on the queues and the peers' states. The two exclusions are
needed: a broker sees its redelivery and its dead letters, and a queue may be full by a `dup` alone (`cases/keyed-exchange`).
The lemma speaks of the component's side. It gives no one run with both the copies that a receiver acted on and what
that peer sent after them.

The proof is the proof of 4.6 with case 6 replaced: a copy's hand-off is the `dup` already in `ρ`, and its delivery to
the peer is `env_receive`; a copy to the component whose delivery changes nothing is left out of `ρ`, with the step
that made it, by Lemma N. ∎ (given L0 with its conditions, L5 with (a) and (b), A8 for the absorbed answers, Lemma N, and
the counting, which EA6 makes the count of every copy on the port that is not absorbed).

*As built (M4b-2).* The input monitors follow only an input the step takes (received, replayed or discarded): a
committed rejection is no receipt, and its id is no copy's (on a `dedup` port, where the 0.1 instance keeps the id of
a rejected message, an id seen is taken before only when its delivery made a record, kept or dropped beyond the
retention); a copy whose delivery changes nothing spends no `dup` (Lemma N). A copy on a keyed `dedup` port in
another conversation than its original, with no record there, is not taken at all: it is a Q10 finding (L4), reported
with a deterministic id and not run, so it spends no `dup` either. A breach they find is the step's: in its commit, and on
the delivery of the message whose copy it is (a single delivery's, a unit's member's) before the response is
recorded, so the answer, its acknowledgement and a retry's answer carry it. The count is made by an observation commit
before the hand-off, whose commit record names the copies it counted; a copy the runtime tells on a `dedup` port (answered from its record) or a requires port
(discarded) spends a `dup` too, since the model's copy that reached it did (a broker's redelivery, F9, spends none, on
any port whose broker redelivers, one that may act on copies included; `dead_letter` needs `redeliver`, and
the ids of such a port are kept as on any other, for Q10).
G1' replays the construction: for each run of G1, `ρ'` is the trace with each counted copy as `dup` right after the
step that appended its message and its delivery as `env_receive` once it is first in its queue, run in `viz run`
(`extendedRun` in test/conformance/harness.ts). What it promises: every event and state of the component is that of a run
of the model without faults, and each message handed again is a true copy of one of the first unit of its queue not yet
settled, counted before it is handed and reported when it is beyond the `dup` budget. Three parts show it, none on the runtime's word alone.
*Each copy, in every run:* the unit handed, the first time too, is the first of its queue that the store holds unsettled,
as the harness reads it from the store's own list, so the copies are where L5 puts them; its messages are those that the
store holds under its keys; the count's commit right before a unit handed again is of its port, and names exactly their
ids; and no run makes two counts with no hand-off between them.
*The budget, in every run:* the harness counts for itself, against the service's budgets, the copies that the transport
got and those that a count named (a crash may cut the hand-off of these), each with the input copies that the step took
again. The second number is beyond a budget exactly when the runtime reported a breach, and the first only then.
*The run:* `viz run` takes `ρ'` to its end, and then no breach was reported, or refuses a copy for want of budget, and
then one was. Only where the peer's side of `ρ'` cannot be replayed is `σ` of Lemma S, run beside the trace
(`faultFree`), taken in place of `ρ'`: at a `dup` or a `resend` without budget, where the trace's own copy spent what the
runtime rightly did not (Lemma N, or a copy that a timeout discarded); at a peer's send that is not enabled, since a copy
moved that peer; and at an index of the trace that has no place in `ρ'`. No other refusal is excused. On a service with
a broker, on any port, Lemma S is not shown, and such a run is not comparable: the gate counts it as such, and its copies
and its budget are checked as in every run. A counted copy may
end with the queue that a timeout empties, if it was counted before the timeout's commit; one counted after it is a
failure, and so is a count that names no message the runtime appended. The copies to the component the trace's
network made and never delivered (lost, discarded by a timeout, or in flight at the end) are left out of `ρ'`: the
runtime never sees them, and the component's run is the same without them. So is an original the network lost whose
copy was delivered, with the `dup` and the `lose`, where the trace without them is a run of the model: the runtime
saw one message, and the run it saw spent neither fault (the copy held no place in its queue, which the original
does until the delivery, so the trace without them is tried, and kept only when `viz run` takes it or refuses it for
want of budget). So is a copy whose delivery changes nothing, with the `dup` or `resend` that made it (Lemma N): its
delivery rejected, as `viz run` runs the trace, or the trace's last step refused for a violation. A refusal beyond
`max` is not one (its event `~Refused` is observed by the properties). Without the copies left out, two messages of a queue
may have the same text where `ρ` told them apart: `ρ'` delivers the one that the model lists, and the state is the same (from index 1 to index 0, but for one more `reorder` left: Lemma R2 of reorder-takes.md). That is the first of them under
`order none`, and with a `reorder` budget the first of those that stand together with it (reorder-takes.md, Lemmas R1 to R3). A run whose network duplicates a message
of the component (a `dup` on a queue from the component) on a port whose budget the runtime's copies spend is outside
EA6, and is excused only then: any other refusal in a run without such a copy fails G1', with what `viz run` said, and
where `σ` was tried, with what differs in it. A replay counts only when it reaches the end of `ρ'`:
`viz run` stopping it before (a violation, or an external result missing) is a refusal too, except a violation at
the last action of `ρ'` that is the trace's own last step and the violation the trace ends in, the same kind,
property and message (`replayEnd`); otherwise the copies after the stop would go unchecked.

*Part of a unit taken.* The transport settles a unit whole (EA5), and a trace of `viz run` may have the peer take the first
message of a unit and act before it takes the rest. The runtime still holds the whole unit then, and may refuse a later
step with `queue_full` where the trace has room. That is the run of the model in which the peer takes the first message
later (4.4 places the receipt at the settlement), if there is one. So G1 asks the model: the trace up to that step, without the
receipts of the units that are taken in part, must be a run that `viz run` refuses at the same step with `queue_full`
(`refusedLater`), and only then is the run counted as not comparable. Where the peer cannot do the rest of the trace
without them, the runtime refuses a step that the model takes, and the run fails.

### 4.8 What the theorems do not say

- **Liveness.** The model has no fairness; a message delayed forever is a run of the model. Nothing here says that an
  input is eventually taken or an output eventually delivered. EA3's sender retries, the publisher's retries, and
  the restart make it so in practice.
- **Steps on other instances.** Each instance is its own model (docs/design/cutoff-proof.md). The durable runtime adds no shared
  state between instances; the store's operations are per instance.
- **The acknowledgement's content.** The ack is outside the model; the runtime gives the same response again for a
  retry within the response horizon (from the commit record, kept by the deletion rule, Q8), which is the adapter's
  promise, not a theorem of the model.

## 5. PO2: the manifest chain

### 5.1 The faults

A **faulty commit** on instance `x` is one of:
- **a lost update** (SA2 broken): a commit applied while the version of `x` was not its `expect`;
- **a partial commit** (SA1 broken): a commit that applied a strict part of `T` (also none of it while it returned
  `ok`, or some of it while it returned `conflict`), at once or later.

The time `t` of a faulty commit is the moment the store applied what it applied. Every faulty commit is caused by
an attempt of some executor: SA3 forbids records the store was not asked to write.

### 5.2 The invariant

**Lemma P1 (a correct store keeps the chain).** If every commit on `x` was correct, then at every moment the records
of `x` are exactly the keys of `S(x).man.live`, with their hashes (K2 to K5 hold), and K0 holds for the executor
that made the last commit. Proof: by induction on the commits. Initially there are no records and no state record
(K1). A correct commit `T` from a read `D` that passed the check, at the version of `D`, replaces `S(x)` with `S'`,
inserts `C'` and the `O'j`, deletes `K`; `S'.man.live` is built as `live(D)` minus `K` plus the keys of `C'` and
the `O'j` with their hashes (and their statuses as the step sets them), so after the commit the records equal
`live(S')`; K4 and K5 hold by construction; K0: the executor's expectation is `c`, the commit id of `S'`. Since the
version was `D`'s (SA2) and `D` passed, no record outside `live(D)` existed before. A `conflict` applies nothing.
Reads and checks change nothing.

### 5.3 The witness

**The expectation of K0.** Each executor keeps, per instance, the commit id of the state record it last read in a
passing check or last wrote with a commit that returned `ok`. A `conflict` leaves it unchanged. After a restart the
restart's check sets it. With one executor, nothing else writes the instance between two of its actions, so K0 holds
of a correct store (P1).

**Lemma P2 (a faulty commit leaves a witness).** Let the store be correct before a faulty commit `f` (P1 holds). Right
after `f`, at least one of: a record of `x` not in `live(S(x))` (**extra**); a key of `live(S(x))` without its record
(**missing**); the register's commit id differs from the expectation of the executor that attempted `f` (**K0**).

Proof. Let `f` be the transaction `T` with commit id `c`, computed from a read of the state record `Sw` (version `w`,
live set `Lw`), attempted by executor `E`. Just before `f` the register holds `Sp` (version `u`, commit id `cp`), and,
by P1, the records of `x` are exactly `live(Sp)`, which contains `Sp`'s commit record `Cp`. The cases of 5.1:
- **A. Lost update: `T` applied whole while `u ≠ w`.** Since the history before `f` is correct, versions only grow
  along it, so `u > w`, and `Sp` was written after `E` read `Sw`. Then `Cp`, whose key carries `cp`, did not exist at
  that read (NU), so `Cp ∉ Lw` and `Cp ∉ K` (`K ⊆ Lw`). After `f`, `live(S') = Lw − K + T`'s records does not contain
  `Cp`, and `Cp` is still there: extra.
- **B. Partial, the register changed** (`S'` written, part of the rest applied). A record of `T` not inserted is in
  `live(S')` and absent: missing. A key of `K` not deleted is present and not in `live(S')`: extra. If all of the rest
  was applied, `T` was applied whole: case A, or a correct commit.
- **C. Partial, the register unchanged** (`Sp` still there). A record of `T` that was inserted has commit id `c`, in no
  key of `live(Sp)`: extra. A key of `K` that was deleted: if `u = w`, `Lw = live(Sp)` and it is missing; if `u ≠ w`
  and the key is not in `live(Sp)`, it did not exist (P1) and its deletion changed nothing. If nothing changed at all
  while `T` returned `ok`, `E`'s expectation is `c` and the register's id is `cp`: K0.
- **D. Applied, in whole or in part, while `T` returned `conflict`.** In part: as B or C. In whole with `u ≠ w`: as
  A. In whole with `u = w`: the store holds `S'` and exactly `live(S')`, a correct successor of `Sw`; `E`'s
  expectation is still `Sw`'s id (`conflict` leaves it), and the register's is `c`: K0.

In every case there is a witness. ∎

A record witness is seen by any check; a K0 witness only by `E`'s. In the two K0 cases (C with nothing applied, D
whole with `u = w`), the store holds the records of correct commits: either the old ones or a correct successor of
`Sw`. If `E` stops before its next check, no effect of `f` was sent (every effect follows a passing check of `E`,
STEP lines 8 and 11, and in case C the step's records do not exist for a publisher to read), and what the store holds
is covered by the proof.

Commit ids make the lost-update witness exist: without them, a store keyed by (instance, version, slot) would let
`T`'s records overwrite the other commit's records of the same version, and a lost update of two commits with as many
outbox entries would leave no extra record. With them, every commit's records have keys no other commit uses (NU).

**Lemma P3 (a witness stays until a check sees it, when no second fault intervenes).** Between `f` and the next
check, let every commit be correct. A record witness is removed only by a deletion, and a correct commit deletes only
keys of the live set of a read that passed its check (the deletion rule, 3.4). A key extra after `f` is in no live set
read after `f` that passed (that check would have failed on it), so no correct commit deletes it; by SA3 the store
does not either. A missing key stays missing: a correct commit inserts only keys with its own new commit id. A K0
witness stays as long as `E` holds its expectation, which it does until its next check. ∎

**Several faults between two checks** (P5, proved in docs/design/durable-p5.md). As the deletion rule was first
written, two faulty commits can cancel each other's record witnesses: a partial commit that applies only its
deletions can delete the whole live set of the current chain, the commit record of the state record it read
included, and a lost update of an older commit then finds exactly its own live set (durable-p5.md, section 3: one
executor, two crashes, a message handed from a commit the restart's check no longer sees). With D1 (3.4), the
commit record of the state record of every check that passed stays until a commit computed from a later state
record, after a later pass, deletes it. Hence **P5**: for any number of faulty commits, every check that passes sees
the records of correct commits of one chain, that chain extends the chain of every earlier check that passed (no
rollback), and every effect sent before it belongs to a commit of that chain. The proof counts neither faults nor
executors.

### 5.4 The schedule, and the theorem

The runtime checks an instance (section 3):
1. before it acts on it: a step, a replay, a hand-off, a restart;
2. after every commit attempt, whatever its result (STEP line 8, PUBLISH line 8);
3. after every effect: every hand-off (PUBLISH line 5) and every acknowledgement (STEP line 11, and the answer to a
   retry, 3.7).

Point 3 adds the acknowledgement to the design's list ("after every commit attempt and every send from the
outbox"): an ack is an effect too (it tells the sender the step happened), and without a check after it, an instance
whose last act was an ack would go idle with no check after a fault that fell between its post-commit check and the
ack.

**Theorem 2 (PO2).** Under SA3, SA4 and NU, let a faulty commit `f` on `x` happen at time `t`, attempted by executor
`E`, and any number of other faulty commits on `x`, before or after it (P5). Then:
(a) the first check of `x` after `t` reports a breach if `P2`'s witness is a record; if it is K0, `E`'s next check
reports it, and if `E` stops before that check, no effect of `f` was sent and the store holds the records of correct
commits; with several faulty commits, a check that passes certifies P5 (a) to (c) (durable-p5.md, Theorem 2');
(b) if any effect is sent on `x` after `t`, or `E` keeps running, or the process restarts, a check of `x`
follows `t`, and if none of these happens no effect on `x` follows `t`; (c) the breach names every effect sent on `x`
since the last check of `x` that passed (section 5.5), with one executor, and with any number under fencing
(durable-op6.md, Theorem P4F, which also needs SA2g: the faulty commits respect it), except in the windows W-ext and
W-peer, which tombstones close (R6, decision O5). With
fencing, "check" in (a) and (b) means a check that is not fenced: a fenced check is a crash of its executor (R2).

Proof. (a) By P2 a witness exists right after `f`; by P3 it is still there at the next check when no other fault
intervenes (otherwise P5 gives (a)), and that check reads a snapshot (SA4). A record witness fails K2; a K0 witness
fails K0 at `E`'s next check; the last sentence is P2's closing remark.
(b) Every effect is followed by a check (point 3), every attempt by one (point 2, inside `E`'s window), and a restart
checks every instance that `list` returns (SA3: `x` has records). (c) Section 5.5. ∎

The design's sentence holds as stated: "detected at the next check of the instance, which runs after every commit
attempt and every send from the outbox, and on restart for every instance the store lists by any record it holds",
with the ack added to the sends.

### 5.5 Naming the effects

The breach names:
- every outbox entry present in the failing check's read, in `live` or not, each with its status: `settled` (taken
  or lost: it was handed), `handed` (the executor's memory says it handed it since its last passing check), or `may
  have been handed` (every other one: unsettled in `live`, wherever it stands in its queue, or of an extra commit).
  No entry is named as never handed: the manifest a failing check reads may be stale (a rollback restores an earlier
  state record, which can show unsettled a unit already settled), so the order of a queue in it proves nothing of
  where the sequential publisher stands;
- every commit record present that has an input, with its response and its status: `acknowledged` (marked in
  `live`, or in the executor's memory, `acked(x)`, as acknowledged since its last passing check), `may have been
  acknowledged` (`pending`: its executor gave the ack or did not, and has not marked it), or `extra` (not in `live`);
- every key of `live` that is missing, with what `live` holds of it: for a commit record, its input's id and status
  (2.2), so a missing record still names the input whose acknowledgement it served;
- every tombstone of the manifest (durable-op6.md R6), with its input's id or queue, its record's hash and its
  generations: `may have been answered` (or `handed`) `by fenced generation g`;
- the executor's list of effects since its last passing check (it is a subset of the above, kept to mark them
  `handed` or `acknowledged` rather than `may have been`).

**Lemma P4 (every effect since the last pass is named).** Let `κ` fail, and let `π` be the last check of `x` that
passed before it. Then every effect on `x` after `π` is named by `κ`'s breach, by a record present in `κ`'s read,
provided either (a) no two executors acted on `x` at once between `π` and `κ` (one executor, the design's case, Q6;
a restart is a new executor that acts after the previous one stopped), or (b) the effect is a first hand-off or a
first acknowledgement, and no executor other than its own acted on its record (handed that unit, or answered a retry
of that input).

Proof. An effect on `x` after `π` is (i) the hand-off of a unit of outbox entries by a publisher of executor `E`, or
(ii) an acknowledgement by `E` of the input of a commit record `C`, given first (STEP line 10) or again (a retry,
3.7). Its records were in the store at the effect: (i) read at PUBLISH line 1 and not settled since (only the
settlement of that hand-off settles them); (ii) written by `E`'s commit (STEP line 7, before line 10) or read for
the retry, inside one exclusive window. Suppose one of them is absent at `κ`. The store did not delete it on its own
(SA3), so a commit `Z` deleted it, correct or faulty: a commit deletes only keys of its `K` (a faulty one applies a
part of its `T`, 5.1), which are keys released by the live set of its read `D`, and `D` passed a check (the deletion
rule, 3.4). We show that some check of `x` passed after the effect and before `κ`: after `π`, which contradicts the
choice of `π`.
- Under (a). If `Z` is `E`'s: for (ii), `Z` runs in an exclusive window of `x`, which does not overlap the window of
  the effect, and `Z` cannot precede it (the record was there at the effect), so `Z`'s check before acting follows
  the effect; for (i), the entries are released only once settled, by the settlement commit of the same hand-off,
  which follows it (PUBLISH lines 4 and 7), so `D` was read, and checked, after that. If `Z` is a later executor's,
  it acts after `E` stopped, so its check follows the effect.
- Under (b). The release was written by a commit `G` of `E` made after the effect: for (i), the settlement commit of
  that hand-off (only `E`'s publisher handed the unit); for (ii), `E`'s first commit after the ack, the one that
  carries `acked(x)` (no other executor answered the input, so no other `acked` holds it), or, if `E` is an earlier
  run, the first commit on `x` after a restart, which follows the restart's check, made after `E` stopped. `G`
  checks before it commits (STEP line 2; PUBLISH line 7; RESTART step 3), and that check passed (a failing check
  stops the commit) after the effect.

In both cases the record is present at `κ`, and the breach names it. ∎

P4 also holds for any number of faults (durable-p5.md, lemma P4'): an effect's record is present and unreleased at
the pass before it; a deletion of it needs a passing read that sees it released; with one executor no pass falls
between an effect's check and the effect, so that read precedes the check, and P5 with the monotonicity of the
statuses contradicts the release.

Case (b) is what the first draft's P4 lacked. It argued that the next commit's check comes after the ack "inside the
exclusive window", which holds of one executor only. With a second executor, a commit whose check passed after `A`'s
commit but before `A`'s ack could delete `A`'s commit record; a partial commit doing so after the ack left the record
missing at `κ`, and a crash of `A`'s executor lost the only memory of the ack. Under the rule of 3.4, the second
executor finds `A`'s record `pending` and cannot release it; only `A`'s executor can, after its ack, and a restart
only after `A`'s run stopped. Neither (a) nor (b) covers two executors acting on one record at once: both handing
one unit (two publishers on one queue), both answering one input (a retry routed to the second), a retry answered
by one while the other deletes the record, or a restart that marks the records of a run that is in fact still
running (the lock failed). Then a release or a deletion can come from one executor before the other's effect, and
the argument does not apply. This was OP-6. Fencing closes it (docs/design/durable-op6.md, Theorem P4F): a
record that an older run may still act on is held by the newer run until its receiver refuses the older generation,
and a receiver VIZ controls refuses it from then on. Fencing alone leaves the window of a response to a client outside
VIZ (W-ext) and of a hand-off to a peer outside VIZ that does not honor the generation (W-peer); tombstones close both
(durable-op6.md section 6, R6, decision O5): the newer run leaves a tombstone of such a record, which outlives
the record and which only the stop records of the runs that may still act on it lift.

The list is a superset: it can name entries handed before `π` and not yet deleted, each with its status, and name
`may have been handed` an entry no publisher reached. It never misses one made after `π`, under P4's conditions, or,
with fencing, outside W-ext and W-peer, and, with R6, at all.

### 5.6 Hashes, nonces, and what is assumed

- **Detection is by keys.** K0, K1, K2, K4 and K5's count compare keys and versions, exactly. Theorem 2 rests on
  them only. So **no hash collision is an assumption of PO2**.
- **The hash is SHA-256**, from `node:crypto` (built in: no runtime dependency), over each record's canonical bytes
  (section 6.3). It serves K3 and K5's hash: the integrity of records beyond SA3 (a record changed by the disk or the
  store), a monitor the roadmap asks for ("checksums monitored"). That monitor misses a changed record only if the
  change keeps its SHA-256: named with the monitor, not with PO2. A changed record whose hash still matches is SA3's
  case, assumed anyway.
- **Lemma CT, the kept text** (for human review: it is new, and K3, K5 and `hprev` are computed with it). Write
  `can(v)` for the canonical text of 6.3. When the reference store reads a record out of a text of its own, the code keeps that text with
  the record (`parsed` of `src/runtime/store/canonical.ts`); wherever `can` of the record is asked for later, for a hash, for the
  store or for a frame, the kept text is given, and it is the text that `can(v)` would be. *Proof.* A text `t` is kept for an object `v`
  only there, with `v = parse(t)`. `t` is `can(w)` for the
  record `w` that was written: the store makes every text itself, also those of the records recovery takes from a file,
  whatever text the file has. And `can(parse(can(w))) = can(w)`: parsing gives back every string, integer, boolean and null
  of `can(w)`, each array in its order and each object with its fields, `can` does not read the order of an object's fields,
  and a field that is `undefined` and the sign of `-0` were already dropped by the first `can`. So `t = can(v)` at that moment. With `t` the code
  keeps the parts of `v` at that moment: in one order, each object and array itself (its identity), its number of fields or elements,
  each field's name, and each other value. All are data, since `JSON.parse` makes no accessor. `t` is given only while the parts of `v`, taken again, are
  the same, one by one, every field and element is still data, and each object is still plain; `can(v)` is a function of those parts, so it is still `t`.
  If any part differs, or is an accessor (none is asked by the comparison), `can(v)` is computed. ∎
  So no hash, no stored byte and no verdict of CHECK depends on whether a text was kept, whatever a host's store or a caller does to a
  record between its read and its check, and no property of the hash is used. A snapshot of a store of the host has no kept
  text; its values are made canonical as before, so a text of it that is JSON and not canonical checks as its value.
  The runtime lets the kept texts of a snapshot go once its commit is answered (`letGo`): `can(v)` is then computed, if it is asked for at all.
  What is computed for a commit has no kept text: it would be there once more beside the store's, and a step would need more memory than without it. Nor has a record of many small
  values, whose parts take more room than its text. `can(v)` is written in pieces, and a hash reads them one by one: their bytes are those of the
  whole, since no piece ends within a pair of surrogates, and half a pair is written as an escape.
  Evidence: gates `texts` of `packages/vizlang/test/durable-store.ts` and `durable-engine.ts` (both functions written a second time, a chain
  whose bytes are those of the version before the change, each way to change a value, how often a long text is written, strings cut at every
  place of a pair, texts not canonical and damaged) and their mutations.
- **`hprev`**, the hash of the replaced state record (its writer's own `live` entry left empty, I2-F5 (a)), cannot be
  checked by K0 to K5: the record it names is gone once replaced. It equals the `hstate` of the commit that wrote that
  record, which its commit record keeps: so the chain of an instance's commit records (and of the log's entries,
  item2-proof.md W2) is verified from the records alone, with no state record but the head. It is kept for that
  audit, for the audit of the engine's log, and for N4 in 0.4. PO2 does not use it; the design's manifest keeps it.
- **NU, nonce uniqueness.** A commit id is (the run's nonce, a counter). Two runs with one nonce could write the same
  keys, and P2's lost-update witness needs distinct keys. The nonce is 128 bits from `crypto.randomBytes`; the
  probability that two of n runs share one is below n²/2^129. A durable counter of runs would not do: two processes
  opening the store at once (the case NU guards) would read the same counter. NU is assumed, named, with its bound
  (decision Q19). Since keys also carry the version, and the versions of a correct chain only grow, NU matters only
  for two commits made from one version: two executors (the lock failed) or a store that breaks SA2.

### 5.7 What PO2 does not see

- A store that loses or rewrites records it accepted so that what is left is consistent (SA3, assumed): for
  instance, the last commits of an instance rolled back as a whole by a disk that lost them. Effects sent from the
  lost commits are then orphans no check can name. For VIZ's engine this is the disk and `fsync` assumption, and the
  engine's own crash refinement (section 6.7).
- A read that is not a snapshot (SA4).
- A fault on an instance that is never acted on again, never restarted, and whose fault sent nothing: nothing
  happens, so nothing is reported, and no effect escapes the report (Theorem 2 (b)).

## 6. The storage engine (O1)

### 6.1 What it must provide

The operations of 2.3 on one node, in one process, with SA1, SA2 and SA4 by construction and SA3 across crashes of
the process and of the machine, given an honest disk. No runtime dependency: `node:fs`, `node:crypto` only.

### 6.2 The files

(With fencing, the layout of durable-op6.md section 4 replaces `CURRENT` and every rename below: a base `BASE-M` named
by an exclusive link, segments that begin with a `SEG` frame, stop records; 6.7 describes the engine as built.) A data
directory holds:
- `LOCK-g` (`g` = 1, 2, ...): the lock files of section 7;
- `CURRENT`: a number `M`, the start of the log: the snapshot `snap-M.viz` if `M > 0`, then the segments `log-k.viz`
  for `k > M`, in order; written by a temporary file, `fsync`, rename, `fsync` of the directory;
- `log-NNNNNN.viz`: the log's segments, append-only; a segment is created as 6.4 says before any commit in it is
  acknowledged;
- `snap-NNNNNN.viz`: a snapshot that compaction writes (6.6), part of the log once `CURRENT` names it.

### 6.3 Records and framing

Each log record is a **frame**: a header (a magic number, the frame type, the length of the body, and the id of the
instance for a `COMMIT` or `BASE`) followed by the SHA-256 of the header alone, then the body, then the SHA-256 of
header and body (decision Q3 weighs CRC-32C). All of it is text but the type: the magic number is `VIZ1`, the length is eight hexadecimal digits, the id is its
UTF-8 in base64url with a point after it, and each hash is 43 characters of base64url. So the type, 1 to 6, is the one
byte of a frame below `0x20`, whatever a client chose, and a frame begins where the magic number has a type after it, and
nowhere else (6.5, Lemma MK). The header's own hash lets recovery read the length and the instance
of a frame whose body is damaged (6.5). The body is canonical JSON in UTF-8 (keys in
a fixed order, no spaces, integers only: a state has no float; decision Q4). Frame types:
- `OPEN`: a run starts: its nonce, its generation, the time, the format version (with fencing, the `SEG` frame that
  begins each segment, durable-op6.md 4.1);
- `COMMIT`: one transaction `T` of 2.3, with `x` and `expect`, whole: the state record, the commit record, the outbox
  entries, the deleted keys, the writer's nonce and its generation;
- `SEAL` (fencing): the length of the previous segment that a fencing run read (durable-op6.md 4.2);
- `BASE`: in a snapshot segment, the records of one instance as they stand (no version check);
- `CLOSE`: a clean stop.

**The number of the format.** The fourth character of the magic number is the number of the format, 1 now. This much stays in every later
format, whatever else changes: the files of the log are named `log-N.viz` and the snapshots `BASE-N`, the newest file of the store is one of
the version that wrote last, and each of these files begins with `VIZ` and the number of its format (the digits, then the small letters). So a
version tells the store of a later one from a damaged one by four bytes (`formatOf`), and a start that finds the folder taken by a later version stops
before it writes anything, its lock included (`runtime.store_format`). A file of format 1 whose number alone is damaged is not taken for another's: its first header holds with the 1 put back.
The program that a `SEG` names has a number of its own form too (`format` of `Program`), told the same way.

*What a run of an earlier version can still write there.* A later version may take the folder while a run of an earlier one lives, or is held still
between two of its operations. That run changes no file of the later one: it creates every name exclusively, and appends only to its own segment. But when it
goes on it can leave names of its own. Let `g` be its generation, and let the later run have fenced with `G`, so `G > g` (by the locks, and Lemma E1).
- `STOP-g`, which it writes when it finds itself fenced, and `RUN-g`, when it was held between its fence and its mark. They say that run `g` stopped, or
  that it had fenced the store; both are true. `Engine.lost` takes a mark for a sign of a lost file only when its generation is above that of the newest
  file, which is `G` or later: these are below it.
- `log-N.viz`, when it was held before the link of its fence, and the later version's compaction has freed that name since. A name is freed only by a base
  that covers it, so `N ≤ M` for the highest `BASE-M`. Recovery reads that base and the segments above `M` alone. The run reads the log after the link,
  finds itself fenced (or the other format), and answers nothing.
- `BASE-N`, when it was held in its compaction after the link of `log-(N+1)`. The later run's segment is above `N+1`. If the later one compacted, its base is above
  `N`, and only the highest base is read. If it did not, `BASE-N` is what it would be without the hold: the snapshot of the log up to its seal, which
  `log-(N+1)` goes on from. The segments up to `N` that the run then deletes are covered by it.
- `tmp-…`, which nothing reads, and `LOCK-n`, made late by a start that was held: `n` is at most the number of the later run's lock, so its link fails, or it is
  not the highest, which alone is asked.

So these names are harmless, because of five rules, and **every later format keeps them**: (1) the names `log-N.viz`, `BASE-N`, `RUN-g`, `STOP-g`, `tail-K-L.viz`,
`tmp-…` and `LOCK-…` keep their meaning, and each of the first four is made by an exclusive link or creation; (2) a run takes the store by the link of the next segment, and the
numbers of segments and generations only grow, over all formats; (3) a segment is deleted only when a base that covers it has its name; (4) recovery
reads the highest base and the segments above it, and nothing of a segment or a base below, whatever its format; (5) a mark or a stop record of a generation
below that of the newest file says nothing but that. A version that goes on from a store of format 1 reads its files as format 1. The gate `heldover` of
`test/store-folder.ts` holds a run at three of these places, puts a later version's store there, and lets both go on.

**A commit is one frame.** That is what makes it atomic: recovery takes a frame whole, with a valid hash, or not at
all.

**No header crosses a sector (the owner's decision (b), 2026-12-17).** A header with its hash is shorter than a
512-byte sector: an instance id is at most 256 bytes of UTF-8 (13 + 342 + 1 + 43 = 399 bytes), checked before any byte is
written, by the reference model and the engine alike (an id with a lone surrogate, which UTF-8 cannot carry, is
refused the same way). In a segment, an append whose header would cross a sector boundary first fills the rest of the
sector with the byte `0xFF` (no frame begins with it and no UTF-8 holds it), in the same append. A crash keeps or
loses whole sectors, so it keeps a header whole or loses it whole (a header of zeros), and never cuts it. Recovery
takes a filler before a frame only up to the boundary and only where that frame's header would not have fit; a run of
zeros there (the filler's sector lost) is read the same way. The filler is not zeros so that damage to the header of a
frame after it stays damage: zeros would not tell a filler from a lost sector. The cost, measured on frames of random sizes: about
`H²/1024` bytes per frame for a header of `H` bytes; about 3 bytes per frame with 1-byte ids, 11 with 36-byte ids, and
155 to 165 with 256-byte ids and bodies of a few hundred bytes or more (a seventh of the log at the most measured). A snapshot is written whole, so it needs no filler.

### 6.4 The commit path

`commit(x, expect, T)`, synchronous (decision Q13), in the one writer of the process:
1. the version check against the in-memory index of the engine (`expect` against the version of `x`);
2. the frame built from `T`;
3. appended to the active segment, opened with `O_APPEND`, by `fs.writeSync` until every byte is written;
4. `fs.fdatasyncSync` on the segment (decision Q5: durability class D2, one `fsync` per commit);
5. `fs.fstatSync`: the segment's size must be the size this process wrote; with fencing, the next segment's name must
   not exist and the segment's link count must not be 0, in that order (durable-op6.md 4.3, Lemma E2 (a)), otherwise
   the result is `fenced`: the frame is then applied if and only if the fencing run's seal covers it (Lemma E2 (b)), so
   the outcome is unknown to the executor, which stops as at a crash at χ2 (3.8) and sends nothing of the step;
6. the in-memory index updated, and the size up to the last answered commit, which the stop record names; the result
   `ok`. What a store adds after a commit that stands (a notice, a compaction that is due) makes no error of it.

**A new segment** (the first one of a store, `log-(M+1)` after compaction, one that recovery creates) is created
with `wx`, `fdatasync`ed, and then the directory is `fsync`ed, all before the first commit appended to it is
acknowledged. `fdatasync` of a file makes its data and size durable, not its directory entry: without the directory
`fsync`, a power loss could take away the whole segment, with commits acknowledged from it, and recovery would see a
log that simply ends earlier. On Windows the directory cannot be `fsync`ed (6.8).

An error at 3 to 6 stops the engine: a panic, after which only a new recovery reads the store. At 6 only an error of the
runtime's own (a full stack) can come. The frame is on the disk then: were the index left without it and the engine in use,
the next commit would be of the same version, the log would hold two of it, and no recovery would take that log. After the
panic the next start reads the commit, and a retry gets its answer. A compaction is one panic too, and its new segment and
that segment's size change together in memory, since the stop record names both (gate `cut` of `test/store-folder.ts`). (Of 3
to 5: the roadmap's "a panic on any `fsync` error": after a failed `fsync` the page
cache's state is unknown, and retrying can report data durable that is not). A reader of the index sees one commit
or the other, never part of one, since the index changes in one synchronous call between two others (SA4 in one
process). (A compaction that finds no room for a file of its own, and a deletion that another program holds up, stop nothing: the log is
as it was. durable-op6.md 4.5.) SA1 and SA2 hold in the process by this structure; across a crash they rest on recovery (6.5).

### 6.5 Recovery

1. Read `CURRENT` (none: an empty store, `M = 0`). Delete every `log-k` with `k ≤ M`, every snapshot but `snap-M`,
   and every temporary file.
2. Read the segments in order, frame by frame. Apply `BASE` and `COMMIT` frames to the index; for a `COMMIT`, check
   that `expect` is the index's version of `x` (a commit that fails here was written by a second writer: stop and
   report). An `OPEN` frame starts a run; a `COMMIT` with the nonce of a run older than the last `OPEN` is a second
   writer: stop and report. With fencing (durable-op6.md 4.4), each segment is read up to its seal, a frame beyond it
   is void (a notice), a `COMMIT` must carry its segment's generation, and nothing is truncated: a torn tail is
   classified as below and left outside the seal. (A store with logs may cut off what is behind a seal when the disk is
   full, once the seal is durable: log-store.md, section 6.)
3. At the first frame that is incomplete or whose hash fails (the steps below describe the layout without fencing;
   with fencing nothing is truncated and the side file is linked, not renamed: 6.7, facts 1 and 6, and durable-op6.md 4.4):
   - if a valid frame follows it, in its segment or a later one, it is **damage inside the log**: stop and report (a
     checksum failure, monitored); never truncate there, since every frame followed by another was durable before
     the next was written, and may have been acknowledged;
   - the same if **bytes that a later append wrote** follow it, whole or not: any byte behind a frame whose header holds and which is whole
     and fails its hash, or a mark (Lemma MK, below) behind a first frame that has no header. The later append began only
     after the first one's `fsync` returned, and a crash changes no durable byte (FS1), so the first frame was damaged on
     the disk, after it may have been acknowledged. The bytes behind may be a torn append, never acknowledged, or
     acknowledged commits, damaged too, of instances that nothing names (zeros, say): these cannot be told apart, so
     recovery stops and reports. No crash meets this rule: it leaves at most the last append torn, with nothing behind it.
     A stop record that says where the log ended (durable-op6.md 4.1) tells them apart: nothing behind that end was
     acknowledged, and the frame is the last one, as below.
     What lies within the length that the first frame's header declares, when that header holds, is that frame's own, and
     is not searched: a later frame is looked for behind it, and from the first byte on only where the first header is
     lost. There a mark (Lemma MK, below) is of a later append, whatever is left of the header behind it. One is not: a mark where
     the filler of the first append ends, which is that append's own, its header cut short; but where that header had room in the
     zeros before it (its length is known once the id's end is there), those are no filler of its own (6.3): an append was lost before it;
   - otherwise it is the log's **last frame**, and the log alone cannot say whether its commit was acknowledged. Under
     SA3 it was not (the argument below). Without SA3, a disk that damaged the last acknowledged frame after its
     `fsync` can leave bytes that look the same. Recovery copies the bytes from that frame on to a temporary file,
     checks the copy against the bytes still in the segment, `fsync`s it, renames it to the side file
     (`tail-NNNNNN.viz`) and `fsync`s the directory, and only then truncates the segment there and
     `fsync`s it, so that a crash at any point of this leaves the bytes either still in the segment or durable in the
     side file. A side file exists only whole (a partial copy is a temporary file, which step 1 deletes, and the
     bytes are still in the segment). A side file that recovery finds with no classification note (a crash after the truncation) is
     classified first, before anything else is recovered, by the same rules. It classifies them:
     - **a torn append**: the bytes are fewer than a header (and hold none: below), or all zero, or a filler only, or
       they are zero from the header's first byte to the end of its sector (the sector lost: 6.3; zeros over a part of
       it are damage, since a crash keeps or loses a sector whole), or after a run of zeros up to a sector boundary
       (the header's sector lost) the bytes do
       not begin a valid header, or the header is valid and the file ends before the length it declares. `fdatasync` makes a frame's size durable with its data, so an acknowledged frame
       lies whole within the file; one cut short was never acknowledged unless the disk lost bytes it had confirmed.
       Recovery goes on, and notes the dropped tail;
     - **possibly an acknowledged commit**: the header is valid, the frame is whole, and its hash fails; or the header
       does not hold over bytes that are not zero where a crash leaves none (its sector was kept; 6.3: a crash never
       cuts a header), which is damage. With a valid header, the instance it names is quarantined (decision Q12) and a
       breach is reported naming it and the side file: its commit may have been acknowledged, and its effects may
       have been sent. With an unreadable header (damage only, never a crash), no instance can be named: recovery
       stops and reports.
   A header that is cut (by a short write that an error follows; 6.3's crashes never cut one) is told from a damaged one by
   what is there of it: the magic number, a type, eight digits, characters of base64url (342 at most, for the id) and, once the
   point is there, the first characters of the hash of what is before it. Bytes that a writer did not begin so are damage (fewer
   than those thirteen hold no name, and are no whole frame: torn).
   A whole frame with its point damaged is never taken for a cut one: a body follows, whose first character is not of
   base64url, or the id is longer than any.

   **Lemma MK (a frame begins where its mark is).** Call *mark* the magic number with a byte from 1 to 6 after it. In the bytes
   that one append leaves, whole, cut short, or with any of its sectors zero, there is no mark but where its frame begins.
   *Proof.* An append is a filler of `0xFF`, or none, and one frame. In the frame, by 6.3: the magic number, the digits, the
   id in base64url, the point and both hashes have no byte below `0x20`. Neither has the body: canonical JSON puts no space or
   line end between its tokens, writes each character below U+0020 within a string as an escape, and UTF-8 has no byte below
   `0x20` for any other character. (The program's name and the store's id are in bodies; so are the messages.) So the type is
   the one byte of the frame below `0x20`. A sector that is lost gives zeros, and a cut gives nothing: neither is a byte
   from 1 to 6. A mark ends with such a byte, so it ends at the frame's type, and begins where the frame does. ∎

   So a mark found anywhere else is of another append, whatever names and messages the clients chose. Before, the id stood in
   the header as it is, with the lengths and the hashes in binary: a client that searched for a minute or two had an id that held
   a header, or a whole frame, whose hash holds, and a kill or a full disk in the middle of its commit had the store
   refused at every start (gate `names` has two such ids).

   An acknowledged commit is therefore never dropped in silence when its frame is whole and one field of its header
   is damaged, or its body; what remains is damage that
   both destroys an acknowledged frame and makes it look cut short, with no later header behind it (OP-7).
4. Append an `OPEN` frame for the new run to the last segment (created as 6.4 says if there is none), `fsync`.

Why a torn tail is only at the end: frames are written in order, each acknowledged only after its `fsync`; a frame
is written only after the previous one's `fsync` returned (one commit at a time). After a crash, the bytes that may be
missing or damaged are those of the last frame, whose commit was not acknowledged. Dropping it is a crash at χ1 of
that commit. The classification of step 3 costs nothing on the commit path; telling every case apart would need the
acknowledged length made durable before each acknowledgement, a second `fsync` per commit (OP-7). With a group
commit later (0.4, N3), several frames share an `fsync`, and a damaged frame of the group may be followed by valid
ones of the same group; none of them was acknowledged, so recovery keeps the valid prefix only, and step 3's rule
becomes "no valid frame, and no other bytes, after it beyond the last group" (decided then).

### 6.6 Compaction

(With fencing, compaction rolls to the next segment first, names the base `BASE-M` by an exclusive link instead of
renaming `CURRENT`, and deletes segments in increasing order: durable-op6.md 4.5.) When the dead part of the log passes
a threshold: stop accepting commits (in-process, synchronous); let `M` be the
number of the active segment; write a snapshot `snap-M.viz.tmp` of `BASE` frames from the index (the store as the log
up to the end of `log-M` makes it), `fsync`; rename to `snap-M.viz`, `fsync` the directory;
write `CURRENT` = M by a temporary file, `fsync`, rename, `fsync` the directory; create `log-(M+1)` as a new segment
(6.4: `wx`, `fdatasync`, `fsync` of the directory); then delete the old segments, and append new commits to
`log-(M+1)`. A crash after `CURRENT` names M and before `log-(M+1)` exists leaves `snap-M` alone; recovery creates
the segment (6.5, step 4). A crash before `CURRENT` names M leaves the old log whole (the snapshot is deleted
at recovery, step 1); after it, the old segments are not read and are deleted. The roadmap's "compaction by rewrite
and rename". Compaction drops the commit frames of the past: a trace log that PO4 must keep is exported before (8.3).

When a host has its state in a folder, the runtime compacts by itself (durable-folder.md, section 4, which also has the lock, the program on record and the end).

### 6.7 The engine's obligation, and what 0.2 proves

**EO (crash refinement).** For every sequence of operations and every crash point of the engine (between any two
file-system operations, with any subset of the writes not yet `fsync`ed kept, at sector granularity), recovery gives
a store equal to the reference model (2.5) after a prefix of the submitted commits that contains every acknowledged
one, or, only when the crash tore the last frame and that frame is a `COMMIT` of a commit that was not acknowledged,
gives that store with the frame's instance quarantined (OP-7's false alarm, which costs availability and never loses
an acknowledged commit; decided by the owner, 2026-12-17, below). No crash stops recovery. This is N4 of the roadmap.

**What 0.2 claims.** PO1 and PO2 are proved against the interface (sections 4 and 5), and SA1 and SA2, the two
assumptions EO establishes that PO2 can see, are monitored by PO2 whatever the engine does. EO itself, which also
gives SA3 for the engine, is in 0.2:
- **argued** in writing (6.4, 6.5, 6.6 above, and case by case below, milestone M5);
- **gated** by tests: differential against the reference model, and every crash point on an emulated file system
  (G3, G4 in section 9; `packages/vizlang/test/durable-engine.ts`);
- **monitored** at run time where it can be: checksums, the writer's length check, recovery's version and
  generation checks, and PO2;
- **proved** in 0.4, M5 (N4), with power-loss emulation (LazyFS), as the roadmap decided ("ShardStore-style gates
  first, with the proof following").

So in 0.2 the engine's durability (SA3) is on the assumed side, gated by tests, as the roadmap's risk table says.
Principle 4 ("no item ships on a test alone where a theorem is needed") is met in the sense that no theorem of 0.2
rests on EO without its assumptions being named; the owner should confirm this split (decision Q15).

**The argument (M5).** It follows the code, `packages/vizlang/src/runtime/store/engine/`, which realizes 6.2 to 6.6
with the fencing layout of durable-op6.md section 4. The **valid log** is the snapshot of the highest `BASE-M`, then
each segment above `M`, in order, up to its valid part (durable-op6.md 4.2); recovery folds the valid log into the
index, which is what the engine serves. Six facts, each a property of the code:
1. **Written once, whole.** A segment, a base, a side file and a stop record get their name by an exclusive link of a
   temporary file of the run (`tmp-g-nonce-name`) that was written whole and `fsync`ed first; nothing is renamed; a
   segment is appended to only by its creator, through a descriptor opened on the temporary file before the link (so
   that it does not depend on the name, which a higher run's compaction may remove at once); no byte is written twice.
   A segment's SEG frame names the store's id, which the fence reads from the highest segment or base at every attempt
   (two first fences on an empty directory agree on it: the one that loses the link to `log-1` takes the winner's).
   Before it links a new segment, a run `fsync`s the directory (a barrier), so that the entries it listed, the
   segment it follows and the base below, are durable before their successor's entry can be: a crash never keeps
   `log-(n+1)` and loses `log-n`, which would leave a gap in the log (two overlapping runs: one links `log-n` and pauses
   before its own directory `fsync`, the other lists it and links `log-(n+1)`).
   A base is the snapshot file itself, linked as `BASE-M`: a SNAP frame (`M`, the store's id, the generations that
   fenced the store, the number of instances), then one BASE frame per instance.
2. **The commit path** (6.4) checks the generation and the version against the index, and the transaction whole (an
   instance id that a frame's header carries exactly, every key new, every record canonical JSON), before it writes a
   byte: a commit answered `conflict`, or refused by these checks (it throws, as the reference model does), wrote
   nothing. It appends one frame, `fdatasync`s it, then does the writer's check (durable-op6.md 4.3: `stat` of the next
   segment's name, then `fstat`: a link count above 0 and the length this run wrote), and only then updates the index
   and answers `ok`. One commit at a time, so every frame before it was `fdatasync`ed before it was written. An error
   at the append, the `fdatasync`, the check or the index's update stops the engine (6.4: an error at 3 to 6), and the commit's outcome is then unknown: its frame may be in the log, whole or not, and recovery
   decides, as for a commit not acknowledged at a crash (the crash points below).
3. **An acknowledged frame is durable and valid** (given FS3): its bytes and the segment's length by its `fdatasync`;
   the segment's directory entry by the directory `fsync` that follows the creation of every new segment, by a fence
   or a roll, before any commit in it is acknowledged; and it lies within the valid part (Lemma E2 (a), from the
   writer's check). The segments it follows are durable too: the fence that created the run's segment `fdatasync`ed
   every segment it sealed before it appended its seal, its own segment after each seal, then the directory; a roll's SEG frame
   names the exact length of the segment it seals (one writer); a base is linked only after its content is synced, and
   the segments it covers are deleted only after its link is durable, in increasing order.
4. **Recovery reads exactly the valid log.** It reads the highest base whole (a defect is damage: stop), then the
   segments above it, which must be numbered without a gap (a segment is created as `n+1` only after `n` was listed;
   only segments a base covers are deleted). The valid part of each comes from the first seal that names it in a
   valid part of a later one (a SEAL frame, or a roll's SEG frame), and must end at the end of a whole frame (otherwise
   damage: stop); the frames beyond it are void (a notice). Every COMMIT in a valid part must carry its segment's
   generation, and its `expect` must be the version the fold has reached (otherwise a second writer, or damage: stop),
   so the fold is the reference model's `commit` applied to the valid COMMIT frames in order.
5. **Every fence seals everything below it.** The fence (durable-op6.md 4.2) creates the next segment first (R5), then
   reads the log, and seals at the end of its whole frames every segment that has no seal in a later valid part: the
   last writer's, and those of fences that crashed before their seals were durable. A segment whose seal is durable
   keeps it: its creator's fence `fdatasync`ed the segment before appending the seal, so the same bytes are there.
6. **The tail of a segment the fence seals** (6.5 step 3) is classified before its seal is written: a failing frame
   followed by a valid one in the same segment is damage (stop; a later segment does not count, since with fencing a
   new segment follows a crashed writer's torn tail as a rule); a torn append is a notice, and so is a whole frame of
   another type that fails its hash (it names no instance and carries no commit); a whole COMMIT frame that fails its
   hash is copied to a side file `tail-K-L.viz` (synced, linked, directory synced, all before the seal), and
   every recovery classifies the side files again and quarantines their instances, so the quarantine outlives the
   compaction that deletes the segment; a header that does not hold, over bytes not zero where a crash leaves none,
   is damage and stops recovery (a crash never cuts a header, 6.3: it leaves a header whole, or zeros). Every seal is
   `fdatasync`ed before the next is appended, so a crash tears at most the last frame. Nothing
   within a seal is truncated, and what is behind one only on a full disk, in a store with logs (log-store.md, section 6).

**The crash points**, as G4 enumerates them (before every file operation of two runs, of their fences, compactions,
stop records, clean stop and lock, and inside recovery itself):
- **before a commit's append**: nothing of it is in the log; the recovered store is the prefix without it;
- **during the append, or before its `fdatasync`**: not acknowledged. The frame is absent, whole (taken: the prefix
  with it), or torn: a torn append (dropped: the prefix without it; this includes a header of zeros, its sector
  lost, and a filler alone), or a whole length with a failing hash (its instance quarantined, the prefix without it:
  the false alarm of OP-7 that EO admits). The header is never cut (6.3), so recovery never stops here;
- **after its `fdatasync`**: durable and, once its check passed, valid (fact 3); taken whether or not the answer was
  given;
- **inside a fence, a roll or a snapshot**: none answered yet, so no commit was acknowledged after them. A new segment
  whose entry is lost leaves the old one the last, unsealed, and the next fence seals it at its whole frames, which are
  the writer's (all synced); a seal frame lost or torn leaves its segment unsealed, sealed again the same way (fact 5);
  a base whose link is lost leaves the previous base and every segment it needs (fact 3);
- **inside recovery's own clean-up** (6.5 step 1: the segments the highest base covers, in increasing order, older
  bases, temporary files of lower generations): it removes only what the valid log does not read;
- **directory entries not synced**: temporary files (never read), lock files (the lock syncs the directory once it holds
  a generation, so that a later starter takes one above every generation that fenced the store; section 7 does not
  ask for it, and without it a lost `LOCK-h` makes the next start's fence answer `fenced` once), deletions (a covered
  segment that comes back is ignored), a side file (its bytes are still in the unsealed segment and are classified
  again), and the entry of another run's new segment or base that is not synced yet: the barrier before every new
  segment's link (fact 1) makes it durable before the successor's entry, so a crash loses a suffix of the segments,
  never one between two kept ones; a base is linked after the roll's directory `fsync`, and deletions follow a
  directory `fsync` that covers the base they rely on.
Across runs, Lemmas E1 to E3 of durable-op6.md hold for this code: the creations are exclusive, the fence creates
before it reads, the writer checks after it appends, compaction rolls first, and both compaction and recovery's
clean-up delete segments in increasing order (Lemma E2's proof names both). A roll does the writer's check before it, and after it links `log-(n+1)` it checks that its own `log-n`
still has its name and that no base is numbered `n+1` or above: the name `log-(n+1)` can be free again only because a
higher run's compaction deleted that segment, which in increasing order deleted `log-n` first, so a stale run's roll
answers `fenced` and never acknowledges a commit in a segment that no recovery reads. G8 checks them with the writer
paused at every file operation and the new run at every one of its own (which compacts twice).

**The availability part of EO (decided by the owner, 2026-12-17: option (a), then also option (b)).** Under EO's
crash model (any subset of the unsynced sectors kept), a crash that tears the last, unacknowledged frame could, with
headers anywhere, cut its header (the bytes after a sector boundary zero, or a header sector lost while a later one or
the length was kept), and recovery stopped. The owner decided (a), that EO admits OP-7's false alarms, and then also
(b): no header crosses a sector (6.3), a header of zeros is a torn append, and every seal is synced before the next
(fact 6). With (b) no crash stops recovery, for any frame type; what remains is a crash that keeps the length of an
unacknowledged `COMMIT` frame with a sector of it zero: its hash fails and its instance is quarantined. That is the
only false alarm EO admits: no acknowledged commit is lost and no wrong store is given. G4 fails on any stop of a
recovery of a crash image, and accepts a quarantine only when the side file holds the last frame, a `COMMIT` of an
instance with a commit not acknowledged, and the crash tore a frame; it counts them (in the full run, 0 stops and
162 quarantines out of 2,960 recoveries). Telling the remaining case apart needs the second `fsync` per commit that
OP-7 declines. Before (b), the 212 stops of a G4 run were all a header of zeros (its sector lost) over later bytes kept,
which (b) reads as a torn append; the mutation that lets a header cross a sector boundary makes G4 fail on a stop.

**Platform facts observed in M5** (Windows 10, NTFS, Node.js 20): a file deleted while a process holds it open
reports a link count of 0 (FS2 holds), but its name stays listed until the last handle is closed, and `stat`, `open`
and `read` of it answer `EPERM` and `link` to it `EEXIST`. The engine takes a name that answers anything but `ENOENT`
as existing (the writer's check: the safe side), reads the log again when a listed segment cannot be read, and
ignores `EPERM` when it deletes a name. Opening a directory to `fsync` it answers `EPERM` (6.8). Not confirmed in M5:
whether libuv's rename asks for a write-through on Windows, and `F_FULLFSYNC` on macOS (no macOS machine); both stay
named (6.8).

### 6.8 Platform notes

- Node.js has no API to `fsync` a directory on Windows (opening a directory fails there). On NTFS the creation and
  rename of a file are journaled, but not necessarily durable when the call returns, and Node.js's rename is
  understood not to ask for a write-through (not confirmed in M5, section 6.7). What holds on Windows: against a
  crash of the process, everything of 6.4 to 6.6 (the journal is in the system's cache, which outlives the process);
  against a power loss or a crash of the system, the directory entry of a segment created just before, and the
  renames of a snapshot and of `CURRENT`, rest on NTFS's journal reaching the disk before the first commit in the new
  segment is acknowledged. That is not guaranteed: a segment's entry can be lost with commits acknowledged from it,
  and recovery cannot tell (it sees a log that ends earlier). Named in the ledger as an assumption for Windows; G5's
  process kill does not test it, and no gate of 0.2 cuts power on Windows.
- `fs.fdatasyncSync` is `fdatasync` on Linux and a flush of the file's buffers on Windows. On macOS a plain `fsync`
  does not flush the drive's cache; libuv, under Node.js, is understood to issue `F_FULLFSYNC` there. That must be
  confirmed against the libuv that the supported Node.js versions ship (not done in M5: no macOS machine); until then
  macOS is named (decision Q5).
- `O_APPEND` makes each `write` of a frame land at the end of the file on a local POSIX file system; on Windows the
  append flag gives the same for one process, and section 7's length check catches a second.
- Network file systems are not supported (their locking and `fsync` are unreliable); the documentation says so.

### 6.9 Fit with 0.4

The engine of 0.2 is the first version of 0.4's: the same log, frames and recovery. 0.4 adds group commit (N3), the
services' data, retention, and the proof (N4). Nothing above closes 0.4's options: the interface is per instance, the
payload is opaque to the engine, and the frame types are versioned (`OPEN` carries the format version).

## 7. Prevention or detection: lock, lease, fencing token

The design leaves to this document how a second executor is prevented ("a lease, a fencing token").

**What PO1 and PO2 need.** PO1 and P5 nothing: on a store that honors SA2 a second executor's commit fails (F10,
L7), and on one that does not, PO2 reports it. P4 (naming every effect) needs fencing when two runs act at once:
**decided by the owner (2026-12-16, roadmap-1.0.md decision Q2): the generation `g` of `LOCK-g` is a fencing token**,
written in every frame and every effect, compared by the store with the version in one atomic commit, and refused by
the receivers VIZ controls when stale (docs/design/durable-op6.md). The lock below allocates the generations; it no
longer has to prove that an owner is dead.

**The facts on one node.**
- Node.js has no file lock (no `flock`, `fcntl` or `LockFileEx` in `node:fs`). A lock file created with the flag
  `wx` (`O_CREAT | O_EXCL`) is exclusive while it exists, but a crash leaves it behind, and deciding that its owner is
  dead (`process.kill(pid, 0)`) is unreliable: a pid is reused, and a process in another container's pid namespace
  sharing the directory looks dead while it runs.
- A fencing token protects a resource that checks the token on every write. Two processes appending to one file have
  no arbiter in common but the file, and Node.js cannot compare and append atomically across processes. With fencing
  (durable-op6.md section 4), the arbiter is the log's order: each segment has one writer, a new run fences by
  creating the next segment with an exclusive link before it reads, and a writer validates each append and each check
  by finding no next segment after the act; the two orders cannot both miss each other (Lemma E2).
- A lease needs a clock and a holder that renews it; it gives liveness to a cluster, which 0.2 does not have.

**Recommendation (decision Q6).**
1. **Prevention, best effort: lock files by generation.** A lock file `LOCK-g` (`g` = 1, 2, ...) holds the pid, the
   run's nonce and the start time. It is made whole in a temporary file of a unique name and then linked to its name
   with `fs.linkSync`, which fails if the name exists (`EEXIST`), on POSIX file systems and on NTFS: exactly one of
   any number of starters creates a given `LOCK-g`, and it never exists empty or half written. The owner of the
   store is the creator of the lock file with the highest `g`. At start: list the directory; with no lock file,
   create `LOCK-1`; otherwise let `g` be the highest. If `LOCK-g` is released (a clean stop creates
   `LOCK-g.released` beside it) or its pid is not alive, create `LOCK-(g+1)`; if its pid is alive, refuse to start.
   A start that an error ends after its link marks its own lock released, and does not delete it: it may have deleted
   lower ones, and the highest is what tells a slow starter that it is late. A mark with no lock file (a loss of power
   may leave one) counts as a generation that was given.
   If the creation fails with `EEXIST`, another starter took generation `g+1` first: refuse. After a creation that
   succeeds, list the directory again: if a higher generation exists, delete the new file and refuse (a slow starter
   can find generation `g+1` free only after a faster one deleted it, and the faster one's file is then higher). The
   owner then deletes the lock files below its own (with their release marks and leftover temporary files); it never
   deletes its own, so the highest generation stays on disk. A lock file is never renamed or overwritten.

   **Why generations.** The first draft took over a stale `LOCK` by renaming it to a unique name and then creating
   `LOCK` with `wx`. That does not give one owner: B finds `LOCK` stale; A finds it stale too, renames it and creates
   its own `LOCK`; B then renames A's new `LOCK` (a rename does not check what it moves, and Node.js has no rename
   that does) and creates its own, and both own the store. Confirming after the rename that the moved file is the
   one inspected, and moving it back if not, leaves a window in which `LOCK` is absent and a third starter creates
   it. With generations, two starters that both judged `LOCK-g` stale both try to create `LOCK-(g+1)`, and only one
   can; neither touches the other's file.

   **Claim.** If every judgment "the owner of `LOCK-g` is dead" is right, no two live processes own the store at
   once. Proof: let `P` own generation `a` and `Q` generation `b > a`, both alive. `Q` created `LOCK-b` after `P`'s
   second listing (otherwise `P` would have seen it and refused). Every generation created before that listing is at
   most `a`: the highest generation is never deleted, and `P` saw none above `a`. Let `h` be the lowest generation
   above `a` created after the listing (`b` is one). Its creator judged `LOCK-(h-1)` dead, and `h-1` is at least `a`
   and was created before the listing (by the choice of `h`), so `h-1 = a`. So some starter judged `P` dead while it
   was alive. ∎ The
   protocol uses `fs.linkSync`, `fs.readdirSync`, `fs.writeFileSync` and `fs.unlinkSync` only.

   **What it does not prevent.** A takeover is as good as the judgment that the owner is dead. A pid that only looks
   alive (reused) refuses the start: the safe side. A live owner that looks dead (another pid namespace sharing the
   directory) is taken over while it runs. With fencing this is a delay, not a fault: the new run's generation fences
   the old one (durable-op6.md, Lemma D). What the lock must give is only that no two runs hold one generation
   (durable-op6.md, Lemma G0, which follows from the Claim's construction: the exclusive link and the second listing).
   The per-commit `stat` of `LOCK-(g+1)` of the first draft, which "narrows the window but cannot close it", is
   dropped: it was check-then-act, and `LOCK-(g+1)` can be deleted by the owner of `g+2`. Its place is taken by the
   writer's check of durable-op6.md 4.3, which follows the append it validates.
2. **Fencing, at every commit and every check:** the commit answers `fenced` when the writer's segment has a
   successor (6.4, step 5; the commit applied if the seal covers it, and the run stops as at a crash at χ2), K6 does
   the same at every check, and recovery takes no frame beyond a seal (6.5; durable-op6.md 4.2 to 4.4).
3. **Fencing at the receivers:** every hand-off and answer carries `Viz-Store` and `Viz-Generation`; VIZ receivers
   refuse a lower generation of a store than they have taken; a newer run holds what an older one may still act on
   (D2) until its receiver is fenced (durable-op6.md R3, R4).
4. **The generation is the fencing token in 0.2; no lease.** *Reversed by the owner's decision (2026-12-16,
   roadmap-1.0.md Q2):* the first draft had "no fencing token and no lease in 0.2". With a store shared by several
   processes or nodes (PostgreSQL, replication in 0.5), the version compare-and-set in the database carries the
   generation as well (0.5's epochs are this generation, roadmap-1.0 D-REP-5), a lease gives liveness, and K0 is
   replaced by a check of the chain's tail.

## 8. How item 2 attaches

### 8.1 PO1's gate: crash injection replayed against `viz run`

The runtime over the reference store has a hook at every crash point of 3.8. For each example and each conformance
trace, and for each step of it and each crash point: run to that point, crash (drop the runtime object, keep the
store), restart, and drive the rest of the workload with senders that resend by id until acknowledged (EA3) and
peers that ignore what they took (EA4). The log (8.3) is replayed against `viz run`: every visible step must be the
model's, with invisible steps (discards, rejections, replays of copies) skipped, and no fault action added for a
crash (Theorem 1). Then two crashes, every pair of points up to a bound of steps. For Theorem 1', the same with peers
that act on copies, and the copies checked to be `dup` and `resend` within budget, including VIZ receivers crashed
in the middle of a unit receipt. Retries of acknowledged inputs, after any number of later commits and restarts
within the horizon, must get the response the step gave.

### 8.2 PO2's gate: the fault-injecting store

A store over the reference model that, on command: accepts a commit on a stale version (for every commit of a run, a
second executor commits a conflicting step); applies every strict part of a commit (every proper subset of its
operations, by record, which includes "splits commits at every record"); applies a commit and returns `conflict`;
returns `ok` and applies nothing; applies a commit later. For each, the next check must report, and the breach must
name every effect sent since the last passing check (known to the test, which records the hand-offs and acks),
with the process also crashed before the check (the breach then found by the restart). A second executor that
commits between another's commit and its ack, in whole or in part, must leave the ack's record named; with fencing, a
paused executor resumed at every point after a takeover must leave every effect a fenced receiver takes named, and no
breach on an honest store (durable-op6.md, `test:durable-op6` is the bounded form). And
the converse: across all of 8.1's runs on the honest store, no breach (no false alarm). It also applies the
operations of several commits, of one run and of successive runs, interleaved in any order and after their answers,
with crashes between them; the run of durable-p5.md section 3.1 is one of its cases, and must be reported with D1
(and is not without it).

### 8.3 PO4: the log is the commit records

Every effect of a step comes after its commit (STEP lines 7 and 10; PUBLISH lines 4 and 7 come after the commit that
appended the unit). So the commit records, in commit order, are a log written ahead of every effect: PO4's "no effect
of a step is visible before the step is logged" is STEP's order, and holds across crashes by SA3. The commit record
holds the step's trace entry in the trace format of `viz run` (`act`, `events`, `externals`, `variables`, `protocol`,
`in_flight`). The runtime cannot see the environment's actions (`env_send`, `env_receive`, `dup`, `lose`): item 2's
trace checker must accept a log iff some run of the model, with environment actions it chooses, has the log's visible
steps; and it must take discards, rejections and replays of copies as invisible (L4). Commit records are deleted by
the deletion rule and dropped by compaction, so the log must be exported before (a stream of commit frames to a file,
or compaction that keeps them; decision Q14 leaves it to item 2's document).

### 8.4 PO3: what the injector injects

Theorem 1 says crashes are delays: they are not faults of the model, and any number of them is covered. So PO3's
equality ("the injector's schedules are the model's fault behaviors") concerns the network's faults only (`loss`,
`dup`, reordering), and the crash points are a dimension of their own, enumerated by 8.1. Under Theorem 1', the copies
the crashes make are counted against `dup`, and PO3's schedules must leave room for them.

### 8.5 Measurement (step 9)

Per durability class (D1 page cache, D2 one `fsync` per commit): commit latency from p50 to max, `fsync`s per step,
steps per second per instance and overall, the cost of a check, recovery time against log size, compaction's write
amplification. Reported, not promised (the design's step 9).

## 9. Gates and milestones

| Gate | What | For |
|---|---|---|
| G1 | crash injection at every crash point, single and paired, on the examples and the conformance traces, logs replayed against `viz run` (8.1) | PO1 |
| G2 | the fault-injecting store (8.2), with the converse on the honest store | PO2 |
| G3 | the engine against the reference model on random operation sequences, and after recovery | EO |
| G4 | every crash point of the engine on an emulated file system (every prefix of its operations, every subset of unsynced writes up to a bound, torn at 512 bytes, directory entries not synced lost), recovery equal to a reference prefix with every acknowledged commit (never a stop; a quarantine only when the crash tore the last frame, a `COMMIT` of an unacknowledged commit: OP-7's false alarm, which EO admits, counted; 6.7); damage to the last acknowledged frame quarantines its instance (6.5) | EO |
| G5 | `kill -9` of a real process at random points, on Linux and Windows, with the same assertion | EO, smoke |
| G6 | mutations that must fail a gate: no post-ack check; no version check in the engine; the deletion rule removed, or without the `acknowledged` mark or the response horizon; replay with new ids (F1 unfixed); the restart acting before checking every instance; the publisher not sequential (with Q1, units split); a unit receipt in one commit per message; no directory `fsync` after a new segment; the lock taken over by rename; D1 removed (a commit deletes the commit record of the state record it read), which G2 must catch by the run of durable-p5.md section 3.1; each fencing rule of durable-op6.md removed (R1 to R5), and the writer's check of its next segment removed | all |
| G8 | the lock: many starters racing on a stale `LOCK-g`, with every interleaving of their file operations up to a bound (on an emulated directory) and real processes on Linux and Windows: no two hold one generation (Lemma G0); with fencing, a writer paused at every file operation of the commit path, the roll and compaction while a new run fences and seals: every frame it appends is either within a seal or answered `fenced` (durable-op6.md, Lemmas E1 to E3) | section 7 |
| G7 | L0's bounded check (`packages/vizlang/test/durable-l0.ts`, `npm run test:durable-l0 --workspace vizlang`; `npm test` runs it reduced, with `--late-settle` and `--findings`): the reference explorer's runs on every example and conformance case, played on the model and on the runtime side by side (late sends, settlements, the virtual clock and counters, the firings), `α` compared strictly after every action the runtime sees, and every external call matched with the model's by external and arguments, also with `viz run`'s step function; with `--late-settle`, every settlement after the runtime's next step, `α` compared up to `G` while they are held back; with `--findings`, the reproductions of L0-F1 to L0-F7, CX1 and CX2 as checks of their fixes (durable-l0.md, section 8) | L0 |
| `retention` | retention by age (Q10 amended, L9a), in `test/durable-runtime.ts`, on the reference store and on the engine: a port with the option `aged`, its retries within `E + σ` of their commit answered from the response index (a single message and a unit), never run again and never reported; a full port (in `seen`, in the index, in the `dedup` records, and in all of them) deferring a new id, 503 `deferred` with `Retry-After` and `retry_in` from the earliest stored `ξ` of the counted entries, nothing committed and the id not recorded (its retry a first delivery at this receiver, not a copy); new ids taken once entries have expired, at the first reading past their stored `ξ` and not at it; the payload bounded by the capacity at every commit; the instants, the mark and the deferrals the same across a restart (a crash at every crash point of a step that drops expired entries); a host clock (`clock`) stepping back: reported through `onNotice`, no entry kept for a shorter time, none dropped early, and after a deferral at a reading of 100 (nothing committed) a host clock back at 50 read as 100 by the next admission of the run (the floor in memory); a unit of `k` messages taking `k` slots in each store; a unit of 2 messages on a port of capacity 1: 422 `runtime.unit_over_capacity`, nothing committed or recorded, reported through `onNotice`, and at the VIZ sender settled as a refusal (`lost` after its tries, against the loss budget), the next unit of its queue then handed and taken (no stall); a unit of 2 messages committed on a port of capacity 2, its answer lost (the sender's attempt `unknown`), a restart with capacity 1: the retry answered from the unit's record (no 422, nothing run, the sender settles it `taken` and its queue goes on), the two counted ids kept until their `ξ` and a new id deferred meanwhile, then taken; a unit of 3 messages two of whose ids are in the index: reported as a breach, not run, never 422; a unit of 2 messages committed under capacity 2 and `E` = 10 s and dropped past its `ξ`, then a restart with capacity 1 and `E` = 60 s: its retry within `B + E` deferred, not refused; on a `dedup` port with the option, a copy within `E + σ` answered from its record as the model answers it, a record the model keeps staying past `τ + E + σ` with its id and its commit's entry, the records beyond the model's leaving with their ids and entries at the first reading past it and never by count (`recordHorizon` not applied), and no Q10 `record` or horizon finding from the port's own commits; on `DEDUP_SVC`'s plain `dedup` port with capacity 1, repeated request and reply exchanges: the second request deferred while the first commit is within `E + σ`, taken at the first reading past it although the model still keeps the first record in `last`, the first commit's id, entry and record leaving at that take, and so on for every later request (no stall); a restart that raises `E` (60 s to 600 s): a retry of an id the earlier run dropped, and a new id, both deferred until the first reading past the drop bound `B` plus the new `E`, nothing committed, then the new id taken; on a keyed `dedup` port of capacity 1 (`E` = 60 s, `σ` = 5 s), conversation 1's request committed at 0 (`ξ` = 65 s) and kept by the model, conversation 2's taken at 66 s (`ξ` = 131 s), a restart at 100 s with `E` = 600 s: after every commit at most one counted id (conversation 1's entry outside the count), a new id of conversation 3 deferred until 131 s and taken at the first reading past it; a restart that lowers `σ`: no entry dropped before its commit's instant plus `E` and the larger `σ`; a restart that raises `σ` alone (5 s to 50 s, `E` unchanged): no new id deferred by `B` (`B` from each dropped commit's own `σ̂_c`); `σ̂` and `B` the same across a restart and a takeover; what a run without the option left (an entry with no `ξ`, ids seen with no entry) stamped by an observation commit at the first request that meets it, so a new id it defers, retried alone, is taken at the first reading past the fixed `ξ`; a hand-off answered from `onNotice` while a unit over the capacity holds the window settled once the window is released, the 422's `OverCapacity` still thrown; requests with no id committed with no entry of the index; `expiry + skew` beyond 2^48 ms refused when the runtime is made, and a reading whose `ξ` is not a safe integer refused before the step (no handler run), nothing committed, while a retry the response index answers at such a reading is answered (nothing run or committed) and the reading raises the floor; the option set through the internal entry only, `serveDurable` refusing it and the public option types without it; the option refused on a `requires` port, an unknown port, without `E` or `σ`, and with a capacity that is not a whole number of at least 1; the ports without the option judged as before (`idHorizon`, `R`, `evicted`), the existing gates of Q10 unchanged | L9a, Q10 amended |
| `records` | the `dedup` records that a copy can need (Lemma D2 of durable-l0.md, L0-F29), in `test/durable-runtime.ts`, for the in-process runtime and the durable one, on the reference store and on the engine: for eight contracts the copy at the bound (answered) and one message later (not run, told), and for seven the bound against every run of the step function; the records of a closed conversation and under `order none`; a message that was turned away; an id that is forgotten, and one with a record in two conversations; an instance that does not say which records had gone; a unit; and the answers of `serveHttp` |
| `records-broker` | a broker's message that comes again once its `dedup` record has gone (f9-redelivery-proof.md 9.6 and 9.8), in `test/durable-runtime.ts`: 13 cases, by how the message ended, whether the port has `dup` and `dedup`, and what the broker names, each in the in-process runtime, on the durable one, and in a unit whose commit left the response index; what each delivery is answered, what goes out, and what the host is told |
| `settle` | the publisher and the copy monitors past one hand-off and one run, in `test/durable-runtime.ts`, on the reference store and on the engine: Lemma U (a unit handed by a run that stopped cleanly, its hold lifted, then answered `lost`; a step taken from a report of the restart; a held unit behind the head one); a unit a lazy receipt settled in part, or the host settled from the report of its count; a store that throws once at the count, at a settlement or at the check after a hand-off; copies under `order none` and `reorder`; the place of a copy, by each part of Lemmas CP, CP2 and CP3, and after one out of place; a unit deferred before the port learned its peer; a count committed whose check cannot read, not counted again; an entry from a report of the restart's checks (a read that throws, a store breach), refused; an error of the store on one instance at the restart, which cuts no other; a mutation for each | Lemma U, 3.6, 4.7 |
| `owes` | what a run owes after an error, in `test/durable-runtime.ts`, on the reference store and on the engine: every kind of entry (a message, a retry from the index, a finding, a deferral, a violation, a unit, a unit refused whole, a timer, a timeout, a tick, a wake, a count beyond the budget, each answer of a settlement, the restart), the store throwing once at each of its operations and the clock at each of its readings, then one next entry of each kind that pays: judged at its end, before any other, by the test's own reading of the store, it has armed, reported and handed all that is owed; then the same timers, breaches, hand-offs (none in flight handed again, each marked `again` or not) and state as in the run without the error; the entries are listed from the runtime's code. A payment from a state a later run fenced, or an older one, gives nothing; an error of the host in a payment reaches it whatever the entry throws; a restart whose store goes back on one instance recovers the others; an entry that meets several errors gives each; a publisher cut by a callback of the host leaves its unit owed; an entry that makes no operation and reads no clock fails the gate; a 412 whose stop record cannot be written is told; a clock whose reading is refused; what `onOwed` is told. A mutation for each place that marks or pays | rule O (3.9), rule H, Q12, F3, Q7 |
| `owes-rate` | how often an instance is tried again, in `test/durable-runtime.ts`, over HTTP, on the reference store and on the engine: each callback of the host a retry calls, the clock (it throws, or goes back) and each operation of the store failing for ever, crossed with a request, ten of them, a firing whose step is taken, one whose step is refused, a wake, a settlement and the restart, each seen to be made; the instance has two queues, whose peers take nothing meanwhile. Over five `retryDelay`s each wake has a cause of its own a `retryDelay` before it (a mark, or the last attempt of a queue), no unit is handed again sooner but by a step taken, the firings are no more than the payments, and the calls are bounded, for each round of an entry or a wake, by what one round makes; the units' outcomes unknown, alone and with each kind of error that marks, also over forty `retryDelay`s with each wait lengthened by up to half at random, so that no two causes keep falling together: a wake for each unknown hand-off fails there every time; a cell in which what fails is never called says why, and once the failure ends all that is owed is given, by the committed state. A mutation for each pause removed, and for each halved | rule O (3.9) |
| `room` | what a step with one large message holds, in `test/durable-runtime.ts`, on the reference store and on the engine: the heap in use after a collection at each read of the instance, in lengths of the message: after the commit, not what the commit wrote, nor the kept texts of the snapshot it was computed from (5.6); at a hand-off, not the reads before it |
| `ended` | what is kept of a conversation that ended (3.2, 3.5), in `test/durable-runtime.ts`, on the reference store and on the engine, and in process: what is stored of an instance is as large after 300 conversations, each with a contract timeout and the timer of an entry, as after 30, and the run has no publisher left for them; the same key four times, a firing of each earlier generation at every point, in one run, over restarts, after a refused unit and in a runtime that took the instance over: discarded, and nothing changed, also with no generation; a publisher let go within its own turn, or by the host as it is told of a late answer: the next conversation's message is handed once; a conversation that goes on while its message is on its way: whether the publisher stays, `live` and `ended`, for each answer before and after, a pause and a turn cut by an error; a late `fenced` stops the run, also where the transport asked first or was told, or where the message was settled from another queue's turn, and is not taken for the answer to the next message, nor heard after another answer; a step taken within a hand-off, or a question asked there or from the host's notice of an answer; over HTTP, a late 412, a host that settles a refused message from the notice of it, a peer that refuses a message, or defers it for an hour, with fencing headers and without, and goes on before its answer or after it, and tries that throw: no map of `serveDurable` grows; a message settled within its own hand-off, by the operator, with an error at the read after it and at each call of the run's own; a step taken there whose commit throws, the store unreadable; and an attempt whose message is settled while the hand-off of the next one is cut: the publisher goes on, and `live` is false; an entry that settles a message, cut at each read after its commit, with the transport in a pause: the next entry ends the attempt; a unit turned away at each try, by a transport of the test's own and over HTTP (deferred with and without fencing headers, refused, not authenticated, sent at no try), that the peer's next message settles: the host is told once in a run, by the next entry or the next run too, and is told nothing of one that may have arrived, that a stale run or a bare answer on a bound port turned away, or that a contract timeout discarded; each answer judged by the fence and the binding of the commit that settles, whichever attempt had it, and whatever came in between (a newer run heard on another queue or by the message itself, the count of the next hand-off cut, no connection); one message of a unit of two settled so, in each of these ways, also from the report of the copies of the next hand-off: told only where the next try does not carry it; an `away` that is not of its form, or that says another thing at each reading: as if it were not set, or as it was first read; a mutation for each | 3.2, 3.5, L6 |
| `edges` | 3.9 (4) in `test/durable-runtime.ts`, on the reference store and on the engine: every callback but `onError`, taking an entry at every call, over the runtime and over HTTP, their calls counted; a `binds` that throws, at a hand-off or at a settlement, or that takes an entry; one error thrown by the clock and then by the store; answers given again at every read; and single cases of rules O and H and of 11.5: a quarantine, a stop, a commit or a timer's restart from within a callback, a timeout and a replayed copy that hand a paused unit; a mutation for each | rules O and H, 11.5, Q12 |
| `errors` | 3.9, in `test/durable-runtime.ts`, on the reference store and on the engine, over the runtime and over HTTP: errors with 100,000 causes and one fewer, in a circle, or without end, errors that cannot be read (getters that throw, a revoked proxy), also at a request and a timer of either adapter, the readings of an error that holds 100,000 others, counted, and an error let through by an entry of another runtime; a mutation for each | rule H |
| `error-bounds` | the two bounds of rule H (3.9), in `test/durable-runtime.ts`, on the reference store: what is read and written of plain objects in chains, shared, wide or beside long messages, counted; a step's own error, or what came with an error, beside a list that takes the whole bound or an error without end; lists that hold only themselves, are empty or stop half way; the text of wide objects, of lists JSON cannot write and of messages that are objects; the reports of one timer's step; an error thrown again with a `hostError` of its own; a NaN, a -0 and a function thrown; a mutation for each | rule H |
| `nested` | the rules of 3.9 on random runs, in `test/durable-runtime.ts`, on the reference store and on the engine: three instances after a restart, entries of every kind (a request, a unit, a retry, a refusal, a rejection, one beyond `max`, a firing, a tick, a wake asked for, an answer), taken by the host and, up to three deep, by each of its callbacks (the clock and the externals included), which let the errors of these through or not; the store, the clock and the callbacks throwing at random, at times one error object again and again, or what can hold no other error, and a store that goes back. (a) Nothing owed once the wakes asked for have run, no instance quarantined whose store did not go back, no run stopped but by a callback, nothing given of an instance once it is quarantined; (b) every error met given by the entry that met it, with all that came with it, and none else, and a store breach by every entry going on on its instance; (c) no unit handed while in flight, nor in its pause but by a step taken. Every callback is seen to take entries, to let an error through and to throw, on each store. By hand, so that no draw decides it: an error object that the host throws in two runs of one process, which gives at the second nothing that it met at the first. A mutation for each rule, here or in `owes` | rules O and H, 11.5 |
| `refused` | what the other gates do not ask of the runtime, in `test/durable-runtime.ts`: a refused or deferred step is not recorded and its retry runs; a stale firing commits nothing; an answer of an earlier hand-off, or a second one, settles nothing; an entry inside another entry's window on its instance is refused; a store that misbehaves (a commit answered `ok` and not made, a store that goes back) at each point where an effect follows: nothing acknowledged or handed after the check that finds it; a mutation for each | 3.3, 3.5, 5.4 |
| `timers` | what both HTTP adapters read of the host outside a step, in `test/durable-runtime.ts`, on the reference store and on the engine: a clock that throws (a getter too), gives no whole ms, goes back, is low once, twice or for a while, or closes the adapter, in the callback of a timer or of a contract timeout, at the firing, when a timer is armed, or for ever, the lateness of the timer and the number of its readings bounded, also after a high reading and on a clock that stands before the deadline (rule O (5)), an error of another instance's entry that a hook lets through, and `peers` that cannot be read: nothing uncaught, the timer kept and fired once, reports a pause apart, none after `close`; an error of the clock at a request, written but for one of a reading to arm a timer once the adapter is closed, and the same at a wake and a settlement, also of a clock that throws one object at every reading, in either order of the two; and a port already taken refused with nothing left running, and a later error of the server not swallowed | rule O at the adapters |
| `peer-auth` | authenticated peers, durable-op6.md 11.7 | OI-13 (a), Lemmas AP, AR and AT |
| `peer-handoffs` | the hand-offs of authenticated peers at the edges of what HTTP and a host carry, durable-op6.md 11.7 | 11.2, 11.5, D-FT-1 |
| `peer-waits` | the units that wait, over HTTP, durable-op6.md 11.7 | Lemma U, 11.2, 11.5 |
| `stop` | nothing committed, answered or handed after the stop record, whichever call of the host stops the run; nor on an instance one of them had quarantined, whose entry ends with that breach, durable-op6.md 11.7 | R6, Fact S (durable-op6.md 6.3), Q12 |
| `stderr` | neither the key of a conversation nor a field of a message on standard error, nor a control character of a client's, for a host with no hook, durable-op6.md 11.7 | durable-op6.md 11.2, 11.5 |
| `operator` | the units no answer settles, on the runtime and over HTTP, durable-op6.md 11.7: the operator's settlement of one, and the copies of one beyond the `dup` budget as one finding | OU, Lemma U, 4.7, PO11 (ii) |

| | Milestone | Size |
|---|---|---|
| M1 | This document reviewed; decisions Q1 to Q20 taken; OP-1 settled | — (done: accepted by the owner, 2026-12-17) |
| M2 | L0 proved (written, with G7: durable-l0.md); F1's fix (a replay keeps the replies' ids), which this row listed as done but which landed only with M4a, for the 0.1 runtime and the durable one alike; the fixes of L0-F1 to L0-F7, which remove C1 to C5 (C4f named); C4r and L0-G closed by the deferral c2 and lemma F (durable-l0.md 5.2, 6.4a) | the lemma document and its check (written); a small change in `apply` (F1's, made with M4a); the fixes of L0-F1 to L0-F7 in the runtime and the HTTP adapter, and c2 (done) |
| M3 | The store interface, the reference model, CHECK, the fault-injecting store; D1 in the deletion rule; `test:durable-p5` (the bounded check of P5); fencing at the interface (`fence`, the generation in `commit`, K6, D2's holds) and `test:durable-op6`; G2. **Built:** `packages/vizlang/src/runtime/store/`; G2 on a small runtime written in the test (its converse across 8.1's runs is M4a's, in `test:durable-runtime`), and the mutations of G6 that M3's code carries (D1 removed, the version check, R1, R2's K6, R4's holds, the deletion rule without the `acknowledged` mark or the response horizon), in `packages/vizlang/test/durable-store.ts` (`npm run test:durable-store --workspace vizlang`; `npm test` runs it reduced), which also checks the code against the models of `test:durable-p5` and `test:durable-op6` | about 600 lines and tests (done) |
| M4 | The durable runtime on the reference store: payload, STEP, PUBLISH, RESTART, observation commits, the response index and the `acknowledged` marks, the unit receipt, the monitors of 4.7 and Q10, PO11 restated (F3), the HTTP adapter's durable mode (F4, Q8), its fencing headers and the receivers' rule (durable-op6.md R3); G1, G6. **M4a built:** `packages/vizlang/src/runtime/durable/` (`DurableRuntime`, opt-in; of the 0.1 runtime it changes only F1, below, and adds `exportInstance` and `importInstance`), on the store of M3: the payload (3.2: the 0.1 instance, the response index and the count of entries it has dropped, the breaches not yet reported), STEP with the checks after the commit and after the acknowledgement, the sequential publisher with Q1's units and Q3's `unknown` (kept in flight, never settled `lost`, nor by a later attempt answered `lost`, nor after a takeover: 3.5), RESTART (R5, every instance checked before any is acted on, the reports of F3, the timers re-armed), observation commits, the retry answered from the response index (in the shape of the entry asked: a delivery, or a unit), the unit receipt in one commit (refused whole if a member is deferred or its step refused for a violation, a unit of one message included; at first also if a member was rejected: durable-l0.md, L0-F16); fencing in the runtime (the generation on every commit, K6 and a commit answered `fenced` stop the run as a crash, R6's stop flag tested at every effect, its stop record, its tombstones and its listing of the stop records before the read); Q7's monotonic clock; and F1's fix, in the runtime itself, so for the 0.1 runtime and the durable one alike (`Instance.replies`, by the record's port, conversation key and id: a replay keeps the replies' ids, and each copy is settled by an identity of its own, `Outbound.ref`; the M2 row had listed it as done before it was). Where the design is silent, M4a chooses, each choice stated at the code that makes it and listed in the CHANGELOG. Its gates are in `packages/vizlang/test/durable-runtime.ts` (`npm run test:durable-runtime --workspace vizlang`; `npm test` runs it reduced): G1 on every conformance trace of every example and conformance case, compared with `viz run` after every step (a crash at every crash point reached; a second crash at each of the next three points, on every trace of a pair with at most 250 traces and on an even sample of 250 of the others; the runs a crash takes outside a step-by-step comparison, a copy answered from the response index after a crash being the model's run without the copy, are counted), G2's converse on those runs, the order of checks and effects, PUBLISH (with wakes nested at π1 and π3), the unit receipt and the answers' shapes, RESTART (no wake before it; a loss after the takeover; a unit answered `unknown` to a run that crashed, at every crash point of its script, and `lost` to the next run, at the takeover or after its first commit), R2, R5, R6, Q7, an acknowledgement that throws, and F1 on small components (the 0.1 runtime's included), and the mutations of G6 that M4a's code carries (no post-ack check; replay with new ids; the restart acting before checking every instance; the publisher not sequential; units split; a unit receipt in one commit per message; R5 removed; R2's stop removed in the runtime; R6's mark, flag, stop record and listing, each removed or moved; a wake before the restart; a unit with a member refused for a violation committed; a unit of one message an ordinary delivery; an answer in the index's shape; the index read through the prototype; a retry that leaves waiting settlements waiting; an acknowledgement's error that cuts the work after the commit; the publisher's attempt reserved after π1, or freed by another attempt's settlement; a loss settled after `unknown`, or after a takeover, or on a held unit; a copy settled by its shared id; reply ids kept without the conversation; a copy's ref without its runtime's run; Q10 not applied to a unit; Q10 judged by the index's length under the current horizon only; the waiting settlements taken off all at once; the memory of `unknown` answers never pruned; a loss reported inside the window), each of which fails a gate. **M4b-1 built:** the receivers' rule R3 in the runtime (the payload's `fence`, per sending store, raised by the step that takes a message and by the settlement that takes an answer; a message of a lower generation refused with `StaleGeneration` before the response index is read, so a stale retry too; an answer of a lower generation no answer, the unit `unknown`; a hand-off answered `fenced` stops the run, 2.4), each hand-off carrying the store's id, the handing run's generation and the echo of the receiving store's generation (R4's lift by the echo, for an echo of this store only); the store's id at the store interface (`id`, the same for every run on a store); the HTTP adapter's durable mode (`serveDurable` in `http.ts`: the fencing headers `Viz-Store`, `Viz-Generation`, `Viz-Fence` and `Viz-Fence-Store`, 412 for a refused generation, `Idempotency-Key` as the message id answered from the commit record (F4, Q8), units of several messages in one POST and a VIZ sender's single-message hand-off received as a unit of one, a unit taken only on a 2xx answer, the stop flag tested in the same turn as each request's bytes are handed to the socket, each try bounded by its timeout from its start, a stopped run answering nothing, a timer's breach or refusal reported to `onError` without the host's hook); OL (`operatorStop`: a reason required, the command logged before the record is written, each record read once and marked as the operator's, the lifts on it counted, every operator record listed in a breach report); PO11 restated (po11-proof.md section 9); and the gates on the storage engine as well as on the reference store (R3, OL and the HTTP adapter on both, and G1 on the engine for five pairs, a crash at every crash point reached and a second at the next ones). Its gates: `r3`, `ol`, `f3`, `http` and `g1-engine` in `test/durable-runtime.ts`, and 92 more mutations of G6, each failing a gate (F3's report at the restart, its id, its end at the next commit, a `schedule` or an `onBreach` that throws (at a step, and at the restart, whose recovery goes on, a transport that throws included, and throws the first error at its end), a run without `onBreach` (its restart, its steps, a host error, a transport's included, thrown in place of the answer without its breaches), a first tick outside the date ranges, a store breach's report or a wall clock notice that throws; R3's refusal, fence, `__proto__`-safe fence, refusal of a retry, a retry answered from the index at a higher generation, an indexed rejection that raises the fence, stale answer, `fenced` answer, a `lost` answer's generation not taken or its store named the receiver, echo ignored or of any store or not sent; the hand-off's generation; OL's log, its order, its mark, its listing, its count, a rewrite, no reason, a record that cannot be read (marked known, aborting, not read again, its earlier lifts not counted); the adapter's Q8, `Idempotency-Key` as id, answer headers, `Viz-Fence`, 412, a lost unit's answering run, stop flag, answers after the stop, peer URL through the prototype, timers left by a failed restart or a failed listen, a unit of one received or taken as a 0.1 delivery, a try bounded only once connected, a pause not cut by a close, `onError`'s rejection, a timer's breach or refusal dropped, a timer step's error reported as one, a host clock that closes the adapter (a step dispatched, a timer armed after the close) or that throws in a timer's callback (not reported), a transport that throws leaving the publisher busy, a `lost` answer whose earlier tries' stale answers are forgotten (by the sender, or by the runtime), a request that cannot be built left `unknown`, an answer after the close settled, a `listen` that throws at once leaving timers armed; rule H of po11-proof.md section 9 (one queue's transport error cutting the others, a waiting settlement's cutting the ones after it, a StepError without its commit's id, a peer's stop or store breach taken for the run's own, an `onUnknown` error replacing the transport's) and rule S (a try in flight left by the shutdown, a hand-off with no peer URL settled after it); a refused step's StepError or the adapter's timer breach report (of a step that threw, or that returned) without the commit's id, or no commit id kept for a returned answer; a rejected delivery that fences or lifts holds; a stale `fenced` answer that stops the run; a request body buffered whatever its size; a step's own StepError dropping its onBreach error; D-FT-1's take point (a failure past it answered as a refusal, a step's commit or an indexed retry not counted past it, a 5xx of a receiver outside VIZ taken for a refusal), an indexed rejection answered as a taken unit; the engine's store id per run). **M4b-2 built:** the monitors of 4.7 in the payload (`mon`: on each provides port without `dedup`, the ids taken and each queue's `lastId`; the copies counted against each `dup` budget): an input copy runs the handler and is a breach when its id is not its queue's last (a copy out of place) or when no budget of its port is left, and a copy the runtime answers from a `dedup` record or discards on a requires port spends a `dup` too (a broker's redelivery none, on any port whose broker redelivers, `redeliver`; a copy whose delivery changes nothing none, Lemma N, the owner's decision); one rule of occurrence identity and absorption (po11-proof.md section 9): A2 and A3 each count their own observations in the instance and A1 places an occurrence by the deadline's arming and its generation, both kept only when the instance is committed, an occurrence identified by that place, and kept in the payload (`known`) until the committed instance has passed it (`Runtime.absorbed`), a tick committing when it would drop one; a unit handed again to a receiver that may act on copies (`copies`; by default every receiver but a learned VIZ peer, Q16, the owner's choice, and that peer too for a unit an earlier attempt of which it did not answer with its fencing headers in this run) is counted by an observation commit before it is handed (PUBLISH line 3), a copy beyond the budget a breach that commit records, and the HTTP adapter's transport no longer tries a unit again after a try with no answer, which would be a copy uncounted (the unit is `unknown`, and the publisher hands it again, counted, after `retryDelay`); Q10's bounds (`idHorizon`, at least 1, default 4,096 ids per port, the oldest dropped first but never the id of a record kept; `recordHorizon`, default 64 `dedup` records beyond the model's per port) and its breach for a copy whose record was dropped while its id is kept, and a retry beyond the response horizon on a provides port without `dedup` (its ids are the monitors'); G1's runs for Theorem 1' (G1'), on both stores: in every run of `g1` and `g1-engine` the receivers act on copies, each unit handed again must be counted, by the commit just before its hand-off, one `dup` of its port per copy or a breach for those beyond the budget, no budget spent past its size, and the extended run `ρ'` (4.7, as built) is run in `viz run`, its refusal for want of budget coinciding with a budget breach reported and the converse (quick: 371 copies replayed on the reference store, 48 on the engine, where `g1-engine` gains order-lease, a pair with a `dup` budget; the gate fails if none is); O2 (b) (`stopLifts` in `store/rule.ts`): a hold none of whose lower runs may still act (the stop record of each, its own after its last effect, Fact S, or the operator's, OL, found by the listing before the read) is lifted, also on an entry a lazy receipt settled, and released by a later commit, the hold judged being the one the commit keeps (raised by its own R4, `heldAfterR4`), the lifts on an operator's record counted; PO11 met in the two cases M4b-1 left open (po11-proof.md section 9): a breach of a unit refused whole identified by its occurrences in the monitors' ledgers (its id the same at every retry, recorded and reported once), and a finding before any step committed with a deterministic id; the HTTP adapter's durable mode reporting each breach through `onBreach`, its own writing to stderr with the id when the host gives none, never to `onError` as well; `maxBody` on both adapters. Its gates: `identity` (the rule explored: seeded random sequences of entries on a service with date clocks, a timeline and a lag, the clock moving on between a unit's members or not, against an oracle that numbers A2's and A3's observations and follows A1's armings itself: every occurrence reported, under one id across every report and retry, and none kept past its absorption), `copies` (both stores; an id repeated within a unit on a requires port counted as a copy; the queues' last ids of a keyed port bounded; Q16's default: a learned VIZ peer not counted, an explicit option still counting it, a receiver outside VIZ that takes a unit forgetting it, one whose answer was lost leaving every later hand-off of the unit counted, as a unit an earlier run handed), `f3` (a refused step's `StepError` with its observation commit's id; `commitOf`) and `http` extended (its servers' breaches dropped where a test does not check the default hook, so that no gate is failed by another test's report), `ol` with the holds (a hold run 3's R4 raises over a run 2 that has not stopped kept), the store's `ref` with O2 (b) judged on the hold R4 raises in the same commit (mutation `o2b-read-hold`), G1' in `g1` and `g1-engine` and its own checks on crafted runs in `g1x` (the reduction of `ρ'`, a replay taken only when it reaches the end of `ρ'`, and the verdict, which no mutation of src/ reaches, and one mutation of the harness does: `g1x-replay-short`, a replay that `viz run` stops early taken as complete), and 79 more mutations of G6, each failing a gate (a copy's breach left out of its answer; an id repeated within a unit uncounted; A2's observations numbered on another monitor's count, or taken from A3's while it has none; an A1 identity by its observation's number, absorbed by a commit whose lag monitor did not run, or kept after its deadline was armed again; a rejected delivery's id monitored; `idHorizon` 0 taken; an `onOccurrences` that throws skipping the report or replacing the `StepError`; A3 episodes numbered by the observations outside only; A2 moves identified by their readings only; a refused unit's retry without its id; Q16's default counting a learned VIZ peer, skipping an unheard receiver, ignoring the explicit option, keeping a VIZ peer a receiver outside VIZ replaced, or skipping a unit by the port's peer alone, after an answer without fencing headers, or after a restart; an input copy unmonitored, out of place unchecked, spending nothing; the monitors not stored; `seen` or the queues' last ids unbounded; a unit handed again uncounted, counted by default for no receiver, counted with no commit, or handed before its count; the transport trying a unit again itself; the monitors' ids not read for Q10; a dropped record unchecked, unbounded or unremembered; a finding's id per run, uncommitted, or reported twice; a refused unit's breach identified by its commit, recorded again, or its occurrence's identity unstable; no lift of a hold by the stop records, a lift while a lower run may act, its count lost; `maxBody` ignored; G1''s replay: a copy spending past its budget, reported beyond it early, spending another port's budget, left out of its count's record, or a copy the runtime answers or discards spending nothing; and, from the review of M4b-2, a new id numbered by a spread of every id kept, a prune reading the ids seen of another port for a dropped record, one id kept as the last of many queues, a hold's listing not repeated while it waits on a stop record, a rejected id on a `dedup` port taken for a copy, an exchange port's dropped record looked up by the host's key, the run's memory of reported occurrences never pruned, a copy in another conversation than its original run as a new record, a unit member whose record an earlier member of the same unit dropped run, the breaches its earlier members found then not reported or reported after the finding, a retry's `StepError` holding an occurrence recorded before and a new one without an id or with the earlier record's, a `StepError`'s `ids` out of line with its breaches, left undefined, matched to the records by text, or missing for a finding or for a host error after a commit), and 4 of M4b-1's retargeted where the rule of one report changed what they break (`http-timer-breach-dropped`, `http-timer-breach-no-id`, `http-timer-delivery-no-id`, `http-steperror-one-report`). **Owner decisions on M4b-1:** the echo's own header `Viz-Fence-Store` is approved (durable-op6.md 2.2); a held outbox entry that a lazy receipt settles keeps its hold until the stop records lift it (O2 (b), built in M4b-2). **Owner decisions on M4b-2:** PO11's solutions (i) and (ii) (po11-proof.md section 9), and option (a), the adapter's own `onBreach` when the host gives none (a cap on the pending breaches rejected); a copy
to the component whose delivery changes nothing (rejected, or refused for a violation) spends no `dup`, and G1' replays
the run without it and the step that made it (Lemma N, 4.7). EA6 named (the owner's decision): on a port whose `dup` budget the runtime's copies spend, the network does not duplicate the component's messages, by construction for the HTTP adapter (one request per try on one connection, nothing below the runtime sending again; a proxy that replays requests breaks it), the host's with any other transport; G1' leaves out of `ρ'` the copies to the component the network made and never delivered, excuses a run whose network duplicated a message of the component on such a port (outside EA6; 40 of the quick `g1`'s crashed runs, on order-lease, whose one `dup` budget covers every port) and fails any other refusal, of any kind, but where the peer's side alone cannot be replayed and the run without faults takes the place of `ρ'` (Lemma S, 4.7) (the verdict and the reduction checked on crafted runs by the gate `g1x`) | the largest part: about 1,500 lines and tests (M4a: about 985 lines, and 1,270 of tests; M4b-1: about 540 more lines of code, and 390 of tests; M4b-2: about 310 more lines of code, and 390 of tests) |
| M4c | The follow-ups of M4b-2 the owner decided (2026-12-21) on item9-proof.md's OI-12 and OI-13, before item 9's M3. **Retention by age** (OI-12 (b), Q10 amended, L9a): the option `aged`, internal until item 9's M3 (3.2: taken by the `DurableRuntime` constructor beside `DurableOptions`, absent from `DurableOptions` and `DurableHttpOptions`, refused by `serveDurable`, driven by the gate alone) (per port: `expiry` `E` and `skew` `σ`, required, no defaults, and `capacity`, by default the id horizon, for `seen`, the response index and the `dedup` records alike; allowed on `dedup` ports, refused on `requires` ports), each id of `seen`, each entry of the index and each `dedup` record with its commit's instant `τ` and expiry instant `ξ = τ + E_c + σ̂_c`, fixed at the commit (on a `dedup` port the 0.1 runtime's `prune` and `pruneRecords` by age), the port's mark, its `σ̂` and its drop bound `B` (the largest `τ + σ̂_c` of the commits dropped), the reading `max(runtime.now(), floor)` (the floor: the mark and, within the run, every reading taken on the port) with a step back reported through `onNotice`, the drop by expiry only (strictly past the stored `ξ`, what one commit added leaving together, once the model keeps none of its records), the deferral of a new id on a full port (the entries not past their stored `ξ` counted) or at a reading at most `B + E` before any step, and the refusal (422 `runtime.unit_over_capacity`) of a unit with more ids than the capacity, none of them recorded, after the response index is read and past `B + E` (3.7), `evicted` never counted on such a port, and Q10's breach on it for an id in `seen` with no entry; item 9's M3 turns the option on for every rr port. **Authenticated peers** (OI-13 (a), durable-op6.md section 11): `peerAuth`, `Viz-Signature` on hand-offs and answers, the receiver's check before anything of the instance is read (403 `runtime.peer_unauthenticated`), fencing headers refused by default and `"none"` as the opt-out with a notice (a breaking change), the answers sent before the body is read (404, 405, 413) carrying no fencing header and no signature, the sender's verification of answers, and, on a port bound to a VIZ peer (configured in `peerAuth.ports`, or learned from a verified answer), every answer that does not verify, one without fencing headers included, taken as no answer (`unknown`); and the senders' rule for a 503 `deferred` and a 403 `runtime.peer_unauthenticated` of a VIZ receiver: the unit kept in flight, never settled `lost`, handed again at `Retry-After` (durable-op6.md 11.5). Gates `retention` and `peer-auth`, and the mutations of G6 they carry: an aged port dropping by count; `≥` in place of `>` in the expiry test; `σ` left out of it; a deferral that records the id or commits; a deferral while the port is not full; the capacity applied to `seen` only, or to the index only; a unit counted as one id; the expiry computed from the reading at which the entry is read in place of its stored instant; the count or the drop computed from the reading run's `E` in place of the stored `ξ` (after the restart that raises `E`, conversation 1's entry counts again: two counted ids against a capacity of 1, and conversation 3's new id deferred past 131 s); `B` taken with the `σ̂` at the drop in place of the commit's `σ̂_c` (a raise of `σ` alone defers new ids); a unit with more ids than the capacity deferred in place of refused (its queue stalls); the capacity checked before the response index is read (the retry of the unit committed under capacity 2, after the restart with capacity 1, answered 422 and settled `lost` by the sender although taken); the capacity checked before the deferral at `B + E` (the retry of the dropped unit, after the restart that lowered the capacity and raised `E`, answered 422); a reading that commits nothing not raising the floor of the run; a host clock that goes back honored; `evicted` counted on an aged port; a `dedup` record dropped by count on an aged port; `aged` reachable from the public options before item 9's M3 (a type test that `DurableHttpOptions` has no `aged`, and a test that `serveDurable` refuses it); a record dropped before `τ + E + σ`, or while the model keeps it; a record left behind by its id or its id by it; the capacity not applied to the records; a record the model keeps past its expiry counted against the capacity (the capacity-1 `dedup` port stalls); the drop bound `B` not kept in the payload or not read at admission (after a raise of `E`, a dropped id run as new); `σ̂` replaced by the run's `σ` in the age rule (an entry dropped early after `σ` is lowered); and those of durable-op6.md 11.7. **Authenticated peers built** (durable-op6.md section 11): `peerAuth` in `serveDurable` (`packages/vizlang/src/runtime/http.ts`; `{ key, peers, ports? }`, an Ed25519 key pair per store from `node:crypto`, no dependency, keys checked at the start, or `"none"`), the strings m(q) and a(q, r) of 11.2 (`requestString`, `answerString`), the receiver's check at step 5 of 11.6 (403 `runtime.peer_unauthenticated`, a code of the registry; a `Viz-Signature` with no fencing header 400), every answer written after the body is read signed with keys and the 404, 405 and 413 written before it carrying no fencing header and no signature, the sender signing each hand-off and verifying each answer, the bound ports (named in `ports`, or learned from a verified answer and kept in the payload's `peers`, unless declared `"outside"`) on which an answer that does not verify, one without fencing headers included, is `unknown`, and the rule of 11.5 (the transport's answer `deferred`: the unit in flight, outside `attempts`, held by its publisher until the adapter releases it at the body's `retry_in`, else `Retry-After`, for a 503, after `retryDelay` for a 403, which is reported; it enters `heard` as any answer with the peer's verified headers does, so the next hand-off goes uncounted only under 4.7's one rule); the store's id and public key, or the opt-out, in a notice at the start; the default refusing fencing headers (a breaking change). Its gate `peer-auth` (both stores) and 25 mutations of G6, each failing it: the verification skipped; the body, its length prefix, the generation, the echo or the `Conversation-Key` left out of m(q); the request's string left out of a(q, r); any trusted key accepted for any store id; the check made after the instance is read, or after the body is parsed; the opt-out on by default; a `Viz-Signature` alone taken; the notice of `"none"`, or of the key, left out; the sender not signing; the answer's signature not verified; an answer without fencing headers on a bound port taken as one of a receiver outside VIZ; `ports` not read; the early answers signed over the request line and headers (the replayed 413 settles `lost` a unit the receiver would take); a 412 without fencing headers stopping the run; a deferral, or a 403 `runtime.peer_unauthenticated`, settled `lost`; a deferral handed again after `retryDelay`, or at a step's wake; a verified deferral that resets the publisher's `heard`. The gate cases and mutations of 11.7 on the capacity of an aged port (422 `runtime.unit_over_capacity`) are built with retention by age, in its gate `retention`. **Retention by age built** (`packages/vizlang/src/runtime/durable/index.ts`, `runtime/index.ts`, `runtime/http.ts`): the internal options type `InternalOptions` with `aged` (`AgedPort`: `expiry`, `skew`, `capacity`), the third argument of the `DurableRuntime` constructor, and `internalOf` (a `WeakMap` from an options object of `serveDurable` to them, the gate's only way to the option over HTTP); `τ`, `ξ` and `σ̂_c` stored once per commit, in its entry of the response index, the commit's ids and, on a `dedup` port, its records reached through that entry (the 0.1 instance's ids and records by their numbers), and the ids seen with no entry (kept by a run without the option) stamped by the first commit under it as one commit, at that commit's reading, as are the entries such a run wrote with no `ξ` (a request with ids that finds any of them makes that commit first, an observation commit, before its admission); an input with no id adding no entry to an aged port's index; `expiry + skew` at most `AGED_MAX` (2^48 ms), and a reading whose `ξ` is not a safe integer refused before the step and any commit, after the response index is read (a RangeError); the payload's `aged` per port (`mark`, `sh` for `σ̂`, `B`, and `pre` for those ids); the 0.1 runtime's `prune` and `pruneRecords` dropping an aged port's ids and records only by the groups the durable runtime names (through `ageOf` in `runtime/age.ts`, which no export path reaches; the public `RuntimeOptions.retention` has no `age` and refuses that key: each group what one commit past its stored `ξ` added, left whole, and only when the model keeps none of its records); every commit on the instance taking one reading per aged port in its exclusive window; an input with ids on an aged port always looked up in the response index first, whatever its `retry` flag; the deferral answered `deferred`, reason `retention`, with `retryIn` (over HTTP 503 with `retry_in` in ms and `Retry-After` in whole seconds, rounded down); the refusal `OverCapacity` (422 `runtime.unit_over_capacity`, a code of the registry), reported through `onNotice`, thrown once the settlements that waited for its window have run. Its gate `retention` (both stores) and 39 mutations of G6, each failing it: the ids, the records, or the index (cut at `R`, counted in `evicted`) of an aged port dropped by count; `≥` in place of `>` in the expiry test; `σ` left out of `ξ`; the run's `σ` in place of `σ̂` in `ξ`; a deferral that commits and records the id; a deferral while the port has room; the capacity applied to `seen` only, or to the index only; a unit counted as one id; the expiry computed from the reading; the count, or the drop, from the reading run's `E`; `B` with the `σ̂` at the drop; `B` not kept, or not read at admission; a unit over the capacity deferred; the capacity checked before the response index, or before the deferral at `B + E`; a reading that commits nothing not raising the floor; a host clock that goes back honored; a record dropped while the model keeps it; a record left behind by its id, or an id by its record; a record the model keeps counted past its expiry; `aged` a field of `DurableOptions` (the type test); `serveDurable` not refusing `aged`; `age` reachable from the public 0.1 options (the key taken and used, or the field of `RuntimeOptions.retention`: the type test); the 422 answered as another refusal; a retention deferral's `Retry-After` not from its instant; and, from the review of PR #88, what a run without the option left not stamped before the admission; a unit over the capacity thrown with the settlements that waited for its window left waiting; an input with no id given an entry of an aged port's index; `ξ` not checked as a safe integer before the step; `ξ` checked before the response index is read (a retry it answers refused); `ξ` not checked before the step while still checked at the commit (the handler runs first); `expiry + skew` beyond `AGED_MAX` taken. The mutation "the capacity not applied to the records" is not run: as built it is equivalent, since each `dedup` record of an aged port is of a distinct id of its `seen` (by its number; a copy in another conversation is reported by Q10, not run, 3.7), so the records of the counted commits never take more slots than their ids, and the capacity on the ids bounds them (`occupancy` in `runtime/durable/index.ts`). Left to item 9's M3: the expiry check (OI-11 (b)) and the observation commit that stores the reading of a refusal by it as the mark, the option turned on for every rr port (and so out of the internal entry), and the cases of G9-2 on it | about 550 lines and tests for authenticated peers, about 1,100 for retention by age (both built) |
| M5 | The engine: framing, commit path, recovery, compaction, lock, with the fencing layout of durable-op6.md section 4; the written argument of EO completed; G3, G4, G5, G8. **Built:** `packages/vizlang/src/runtime/store/engine/` (the engine on a small file-system interface, the real one and an emulated one in the tests; the lock by generation; frames); the argument of EO written case by case (6.7), with the owner's decisions of 2026-12-17 ((a), then also (b)): no frame header crosses a sector, so no crash stops recovery, and EO admits only the quarantine of the instance of a torn last `COMMIT` frame of an unacknowledged commit; `packages/vizlang/test/durable-engine.ts` (`npm run test:durable-engine --workspace vizlang`; `npm test` runs it reduced) holds G3, G4 and G8 on the emulated file system and G3 also on the real one, and the mutations of G6 that M5's code carries (no version check, no directory `fsync` after a new segment, the lock taken over by rename, the writer's check of its next segment removed, R1 in the commit and in recovery, R2's read of the fence, R5), with forty beyond G6 (among them a header that may cross a sector boundary, which fails G4 by a stop, and a new segment linked with no directory `fsync` before it, which fails G8), each failing a gate; G5 and G8 on real processes run with `--real` (killed writers, racing lockers, a takeover that fences a live writer), on Windows in M5, not in CI | about 900 lines and tests (built) |
| M6 | Item 2's proof document (PO3, PO4, the log export), then its code; measurement | separate |

M2 and M3 are independent. M4 needs both. M5 needs M3 only (the reference model) and can run in parallel with M4.
M4c needs M4b-2, and item 9's M3 needs M4c.

## 10. Open problems and findings

### 10.1 Open problems

- **OP-0 = L0, the thin runtime refines the model** (4.5). **Closed, with C4f.** The review of pull request #67 found
  C4r and L0-G (durable-l0.md 5.2: CX1 showed the theorem false for the runtime without a bound on a peer's messages
  in flight; CX2 a gap in the choice of the model's run); the owner chose the closure c2 (the runtime defers a peer's
  message while the explanations it can follow disagree on a receipt it needs; no new assumption on the
  environment), and lemma F proves both closed. What remains is C4f on the ports it names, and a condition of
  liveness, not of L0: a deferred message waits for settlements (durable-l0.md 5.2). Not proved by 0.1; PO1
  needs it. durable-l0.md proves it (Theorem L0, milestone M2) in an environment that satisfies E1 to E5, with its
  bounded check G7. Writing the proof found six places where the runtime did not do what the model does, L0-F1 to L0-F6,
  and its review a seventh, L0-F7 (10.2). The owner approved their fixes (L0-F1 to L0-F6 on 2026-12-15, L0-F7 on
  2026-12-16), and they are made: each removed the condition that named its finding (C1 to C5). Theorems 1 and 1' hold
  with C4f, the residue of C4 on the ports whose network faults the runtime
  cannot see, which is named (the design's point 4), and is about steps refused with `queue_full` alone.
- **OP-1, copies out of place (Theorem 1' only).** A commit that puts two or more messages on one queue, handed one by
  one, then a crash after the peer took some of them: the copies reach the peer where no run of the model puts them
  (L5). The same happens when the unit is handed at once but the receiver takes its messages in separate steps and
  crashes in the middle: one POST and one answer do not make the receipt atomic. Closure (a): the publisher hands
  each commit's messages of a queue as one unit, settled as one (the HTTP adapter then sends one POST with the
  messages in order), and a VIZ receiver takes the unit in one commit, all or none, and answers once (3.7), while a
  peer outside VIZ that acts on copies must do the same (EA5, named); closure (b): a static condition, checked by `viz check`
  with a warning, that a handler sends at most one message per queue on ports whose receivers act on copies; closure (c): a
  model in which a copy may be delivered later than rule 7 allows, which changes the semantics (O5: a regression
  update a human reviews) and needs its own proof that verdicts do not change. Recommended: the closure (a) (decision Q1). With
  it, Theorem 1' closes given EA5, which is proved for VIZ receivers and named for the others. Theorem 1 is not
  affected. On a port with `redeliver` the messages go one by one, so the closure (a) does not apply. There OP-1 is closed for answers by
  A8 of f9-redelivery-proof.md, and for a commit's last message by L5; for another message it is monitored: such a copy is told.
- **OP-2, the engine's crash refinement (EO) is gated, not proved, in 0.2** (6.7), as the roadmap decided. Not open
  in the sense of a proof that failed; listed so that the owner confirms the split (Q15).
- **OP-3, PO11 across a crash.** PO11 promises each breach exactly once through `onBreach`. A crash after a step's
  commit and before its report (χ6) loses the report unless the pending breaches are in the payload (they are, 3.2);
  then the restart reports them again, but it cannot know whether the hook ran before the crash. Exactly once
  across a crash is impossible with a hook that is not part of the store's transaction. PO11's statement must become:
  exactly once within a run of the process, at least once across a crash, each occurrence with a stable id so that a
  host can drop repeats (decision Q11). po11-proof.md section 5 ("Outside the proof") hands this to PO1; this is the
  answer. Restated with M4b-1 (po11-proof.md section 9).
- **OP-4, retention.** A copy that arrives after its id left the retention (`seen`, the `dedup` records: those that a copy within the budgets can need while
  its conversation lives, by Lemma D2 of durable-l0.md, and 64 others per port, `DEDUP_KEEP`) cannot be recognized. Within the horizon the runtime detects a copy without a record
  (its id is in `seen`) and reports a breach instead of running the handler (Q10), and answers a retry from its
  commit record while the input is within the response horizon `R` (3.4); beyond them, the assumption is named.
  0.4's M2 ties the retention to the redelivery horizon (roadmap). On a port with retention by age (Q10 amended, M4c)
  the retention is a theorem up to `E + σ` after each commit (L9a), and what arrives later is refused by item 9's
  expiry check where it is built (item9-proof.md OI-11 (b)), so the assumption is left only on the other ports.
- **OP-5, several faults between two checks: closed** (docs/design/durable-p5.md). As first written, the deletion rule
  let two faulty commits cancel each other's witnesses (a counterexample with one executor and two crashes). With D1
  (3.4), P5 is proved for any number of faulty commits, crashes and executors, and P4 for any number of faults with
  one executor; a bounded check (`npm run test:durable-p5 --workspace vizlang`) finds the counterexample without D1 and none with it. The
  owner approved D1 (2026-12-16).
- **OP-6, naming the effects when two executors act on one record at once** (P4, section 5.5): **closed by fencing**
  (docs/design/durable-op6.md), as the owner decided (2026-12-16, roadmap-1.0.md decision Q2). P4
  was proved with one executor; with two at once it was false as the algorithm stood (two publishers hand one unit,
  two executors answer one input, one answers a retry while the other deletes the record, a restart marks the records
  of a run that is still running), and its first closure needed a lock that can prove death, which does not exist
  (a paused process looks dead). P5 narrowed it (durable-p5.md, lemma P4'). Fencing makes the late effects of an
  older run harmless instead: each run takes a unique generation and fences the store with it before it reads; a
  commit compares the generation with the version, atomically; a check of an older run is fenced (K6) and the run
  stops; the receivers VIZ controls refuse a stale generation; and a newer run holds every record an older one may
  still act on until that record's receiver has shown it refuses the older generation (D2). Theorem P4F: a breach
  names every effect sent since the last passing check and taken by its receiver, for any number of executors, pauses,
  crashes and faulty commits that respect SA2g. Fencing alone leaves two named windows: **W-ext**, an HTTP response to
  a client outside VIZ, sent by a run after its last check read its own generation and after a later run fenced the
  store (no store operation lies between that check and the response, but a pause there has no bound); and
  **W-peer**, the same for a hand-off to a peer outside VIZ that does not honor the generation (EF, named). Tombstones
  close both with no assumption on timing (durable-op6.md section 6, rule R6, the owner's decision O5): the
  newer run's first commit leaves a tombstone of every such record a lower run may still act on, the record is
  released as before, a breach names the tombstone (Lemma T), and only the stop record of every run that may still act
  on it lifts it, a record each run writes after it has stopped, or the operator's logged assertion OL. A pause with a
  takeover is a delay, not a breach (Lemma D). The bounded check (`npm run test:durable-op6 --workspace vizlang`) finds
  no miss with the five rules, a miss or a breach with each removed, misses inside W-ext only for a client outside VIZ
  and inside W-peer only for a peer outside VIZ without EF when R6 is removed, no miss for either with R6, a miss when
  a tombstone is lifted by time, by a later commit of the older run or by stop records read after the check, and a
  miss when a faulty store applies a commit of a fenced generation (SA2g). Four points of detail were decided by the
  owner in durable-op6.md section 10 (O1 to O4), and O5 (R6: (a) and (b), not (c)) on 2026-12-17.
- **OP-7, the last frame of the log** (section 6.5). When the last frame fails its hash, the log cannot say whether
  its commit was acknowledged. Recovery takes a cut or zeroed frame as a torn append, and quarantines the instance of
  a whole frame that fails. Damage that destroys an acknowledged frame and also makes it look cut short or zeroed is
  dropped as a torn append. A torn append never leaves an invalid header: no header crosses a sector (6.3, the
  owner's decision (b) of 2026-12-17), so a crash keeps a header whole or zero, and never stops recovery; one whose
  frame is whole in size but not in content quarantines its instance (a false alarm, on the safe side, at a cost in
  availability, which EO admits, 6.7). Telling every case apart needs the acknowledged length made durable before each
  acknowledgement: a second `fsync` per commit, which D2 does not pay. Under SA3 (assumed in 0.2) no acknowledged
  commit is lost, and only the false alarm of a quarantine remains; the classification is a monitor of SA3, not part of a proof. A cheaper closure can come with group commit
  (0.4, N3), where one more write per group is affordable.
- **OP-8, a finite `reorder` budget is not monitored.** EA2 assumes the overtakings of a port stay within it. The
  runtime takes every message in the order it arrives and cannot tell which one it overtook, so neither an original
  nor a copy beyond the budget is reported. The order of arrivals proves less than it seems. A copy of `m` that arrives
  after `k` messages first taken after `m` need not have been overtaken by any: it may be the client's resend of its
  last message (rule 8), pushed at the end of the queue; and one arrival that overtakes several messages spends one
  `reorder`, not one for each. (The run: `dup 1`, `reorder 1`; A, B, M sent; M arrives first, then A and B; the client
  resends M, which arrives. The model has it, and a count of 2 overtakings would report it.) So a monitor that counts
  those overtakings reports runs the model has. Solutions: (a) a monitor that searches the explanations of the arrivals
  (which copy is a resend, which a copy of the network, which arrival overtook) for the one that spends the least, and
  reports when the least is beyond the budget: never wrong, a set that grows with the messages in flight, and still a
  lower bound; (b) a sequence number per queue in the hand-off (a header VIZ senders write, signed with the others), the
  same on a resend: the receiver sees which message each arrival overtook, so the count is exact for VIZ senders, in
  memory bounded by the queue, and the other senders stay assumed; (c) nothing in the runtime, and the exact check
  offline: the checker of traces of item 2 already keeps the set of explanations of (a). Recommended: (b), with the
  brokers' work, and (c) until then.
- **OP-9, a cut frame of an id made to hold a header's hash stopped recovery** (6.5). Closed by the format: no byte that a
  client chose can be read as a frame's header, its length or its hash (6.3; Lemma MK of 6.5), and nothing is narrowed.
  It was also worse than was written here: with a whole header in the id, a later append was seen in it; with a whole
  frame, damage inside the log. Gate `names` of `test/store-folder.ts`.
- **OP-10, a response owed past its bound was reported again by each retry of a refused unit.** Closed by solution (a);
  the statement and its proof are in po11-proof.md, section 9 ("The responses reported late"), and its gate is `f3`. A timed property
  (`respond … within`) whose response is late is a violation the runtime reports through `onViolation` when time passes
  in a step, once: `late` holds the property and the instant of its trigger. A refused step's observation commit keeps
  `late`; a refused unit's did not, so each retry of the unit reported the same late response again, in one run and in
  the next (a message taken, the bound passed, a unit refused three times: three reports, where three refused single
  deliveries make one). No verdict and no state depended on it, and no
  report was lost by it. PO11 speaks of the assumptions' breaches, and nothing stated how often a violation found as time passes is reported. Solutions: (a)
  the refused unit's commit also keeps the entries of the attempt's `late` whose response the instance before the unit
  still owes, the same trigger at the same instant, so that an entry of a trigger inside the unit is dropped with it; the
  statement to prove is that of A1's ledger; (b) an identity for these reports, known in the payload until absorbed, as
  A1's; (c) state that `onViolation` reports a late response once per attempt that finds it. Adopted: (a). An entry is
  written only by a run that has `onViolation`: one written without a report would be committed by a refused unit too,
  and silence the next run that has the hook.
- **OP-11, the ledger of the responses reported late grew with each of them.** Closed by solution (a), in the 0.1 runtime
  and the durable one; the rule, what bounds it and the proof are in po11-proof.md, section 9 ("The responses reported
  late"), and the gate is `f3`. Nothing dropped an entry of `late`, in memory or in the payload. Solutions: (a) a step
  taken and a tick drop the entries of what the instance no longer owes; (b) one entry per property, the last. Adopted: (a).
- **OP-12, a store continued by another program.** Theorem 1 is about the runs of one program. Nothing in the store says
  which program made an instance: a module with other variables, protocols or ranges, started on it, takes its state as
  its own. Item 4 closes the part of the rules of named zones (item4-proof.md 5.8), which change with no edit of the
  program but its release. Solutions: (a) the instance records a hash of the program (the module's data and its
  handlers, without the release), and a run of another one refuses it, as with other rules; (b) with (a), a migration
  written in the program, from the old state to the new one, with the obligation that the state it gives is one the new
  model reaches; (c) an operator's command that accepts the state as it is, recorded as a breach. Proposed: (a) before
  the durable runtime is exported, then (b). A run that continues the store of another program must not use `peerWiden`
  as it is for the sides of its peers: that first looks for an exact side (`peerMet`), by pairs of states that are of
  one contract at both ends, where only the widest side is right (durable-l0.md, section 3, "A contract that changed").
  Of a port with a broker, a conversation that the old program left at rest (f9-redelivery-proof.md 9.3) stays there when the new
  program lets the component open conversations on that port: it opens a second one of the same key, beside the one at rest,
  and the next delivery of the message is judged with the new one (shown). So (b) also brings the conversations at rest of such a port
  back into the state, before the first step.
- **OP-13, an entity's name is written whole.** The name of an instance is in every line the adapters write of it, in the
  ids of the messages it sends (`<entity>:<run>:<n>`) and in the URLs; for a `per k` component it is the key without its
  `#`. docs/spec.md ("Routing") says that it is an address and must not be personal data, which nothing checks. Solution:
  (a) the texts and the ids have a pseudonym of the name, a hash with the store's id as in a unit's name (durable-op6.md
  11.5), and a command of the operator gives the entity of a pseudonym, from the names the store lists, since
  `settleUnit`, `wake` and a request take the entity. It is not done with the other texts because it changes ids that
  peers see and keep: the message id is what a receiver knows a copy by, so a message sent under the old form and handed
  again under the new one would be taken as another. So (a) needs the ids already stored kept as they are, and the new
  form given only to messages sent after it. The name stays in the URL of a hand-off in any case: it is the address the
  receiver routes by.

- **OP-14, where the monitor of input copies is not exact.** Theorem 1' has two parts. The first holds of every input
  copy, and with it every property that `viz check` proved. This item is on the second: the run in which the copy is a
  copy. Only the statement that the faults were the declared ones depends on it. A copy can come early enough for Lemma
  CP, or on a port that the lemma does not speak of, and be in no such run, and then nothing tells it. These are the
  kinds found so far, each shown in `test/copy-runs.ts`. It is not proved that there is no other.
  1. *The contract did not let the client send so early.* It waits for an answer, but the ends do not take strict turns,
     so Lemma CP2 does not help. Solution: keep with each message of `near` the states that the client may have been in,
     and ask of each later message whether one of them lets it send. The states are finite, a few numbers for each
     entry, and the trace has the same rule to gain.
  2. *A message in between carries a value that the component made since.* The client cannot have had it earlier. Nobody
     is at fault but the network, which held the copy for longer than the model has it. Solution: Lemma CP can be
     sharper here. When a message is first taken that carries a value which `new` gave after `m` was taken, no copy of
     `m`, nor of any older message of that queue, can come in any run, so `near` can forget them, and a copy of one is a
     breach. It needs the values that `new` gave since the oldest message of `near`, and the same in the trace. Only
     values of `new` count: one that came in on another port may be one that the environment chose early.
  3. *A `pure` external answered otherwise in a later step* (F7). The run with the copy has kept the first answer, as
     the message waited in its queue, and the runtime had dropped it and asked again. It happens with the values of the
     copy, of a message in between, and of a value that came and left on another port in the meantime; also on a port
     with `dedup`, and under `order none`. It happens with no message in between too, when the conversation of the
     original has ended: then a step of a timer is enough. The host broke its promise, and `checkPure` compares only two
     calls in one step. Two solutions:
     (a) *a fingerprint of each answer*, 64 bits of a hash of the external's name and arguments, with the answer. A
     second call that answers otherwise is a breach of F7, whatever the copy. It costs 15 bytes for each answer, where an entry of the memo with one value of 32 characters
     has 65, and about 5 µs a call. Nothing bounds the number of answers, so it needs a bound by count, as the ids have one: with 4,096, 61 kB in each
     state record. An answer that has left the count is not compared, and the text of the option has to say so. It tells the promise that was broken. It does not give the run.
     (b) *each answer kept as long as a copy can come*: every entry that was in the memo at some time since the oldest
     message of `near` was taken. Then (d) is needed no more. An entry costs its 65 bytes in a state that each step copies and writes whole: 1,000 entries of 30 bytes made a step
     6 ms longer (8.8 ms without them, 15.0 ms with them). A conversation that stands still after one message keeps every entry made since, so this needs a bound by count too. Where
     it is passed, `near` forgets the messages from before, and a copy of one is a breach whose text says that it is no longer known. It gives the run, and asks nothing of the host across steps.
     Proposed: (a), since it finds a fault of the host wherever it is, and not only behind a copy.
  4. *The `dup` budget has no copy left for a message that was lost.* Where a copy came behind more than
     `queue - 1` messages, some of them had been lost, and each of those came by a copy of its own. The runtime took that
     copy for the message itself, as it came first, and counted no `dup`. With `queue 2`, `dup 2` and `loss 1`, the messages `m0`, `m1`, `m2`
     and then two copies of `m0` need three copies. Solution: count against the budget one `dup` more for each message
     past `queue - 1` that a copy came behind, the most that any one copy so far had, here and in the trace. It is a
     number in `near`, and a few lines.
  5. *A `reorder` budget has no place left.* Under a `reorder` budget of the port the runtime does not tell how far
     behind a copy comes (4.7). With `queue 2`, `dup 1` and `reorder 1`, a copy behind three later messages is in no
     run. Solution: a bound of the shape that `recordsWithCopies` has for the records of `dedup`, Lemma CP's and one
     more for each `reorder` of the port, with its proof.
  6. *A timeout of the contract came in between.* It ended the conversation with what was in its queues, so no copy from
     before can come after it. Solution: the messages of the conversation leave `near` with such a timeout, and the same
     in the trace, so that a copy of one is a breach.
  7. *The runtime has forgotten a message of the port* (Lemma CP3). From then on the bound is the wider one, also for a
     copy that nothing forgotten came before. It is wider only where the `dup` budget of the port is at least 2 more
     than its `loss` budget, and, unless `idHorizon` is very small, only on a keyed port, after `idHorizon` messages
     (4,096 by default). Solution: a filter of fixed size of the conversations of which a message was forgotten, and the
     wider bound for those alone. A conversation that is in the filter by chance has the wider bound too, which tells
     nothing that is not so.

  In one case the runtime tells a breach where there may be a run: under `order none` or a `reorder` budget on a keyed
  port, a copy whose original's commit has left the response index (4.7). The breach says that the conversation of the
  original is not known, and not that no run has the copy. Solution: keep a hash of the conversation with each id of
  `seen` on such a port.

### 10.2 Findings on the current runtime

- **F1. A replay sent the recorded replies under new ids** (fixed with M4a). `Semantics.deliver` replays a `dedup` copy by appending
  copies of the record's messages (`copyOf`, marked as copies), but the record (`Ded`) keeps no outgoing ids, and
  `apply` gives each replayed message a new id (`emit`: `${entity}:${run}:${++seq}`). A receiver cannot tell them for
  copies: a VIZ peer delivers them as new messages (on a `requires` port, its rule 3 does not discard them), where the
  model treats them as copies. Fix: keep, beside each record, the ids its replies were sent with, and re-send the
  copies with those ids. Needed by L4 (c). **Status: fixed with M4a** (not with M2, as section 9's M2 row had said),
  for the 0.1 runtime and the durable one alike: `Instance.replies` keeps the ids by record, a replay sends its copies
  with them, and `prune` drops them with their record; the mutation `replay-new-ids` of `test:durable-runtime`
  (G6) restores the old behaviour and fails its gate F1.
- **F2. Every per-instance table is in memory**: the state, `seen`, `exch`, `gen`, `genTop`, `inflight`, the ledgers. Known
  (docs/limitations.md); the payload of 3.2 is the list that must move to the store. `seen` of a `dedup` port grows
  without bound in 0.1 (every id ever received is kept to number the ids); the durable runtime bounds it with Q10's
  horizon.
  A run also keeps a record of each instance that it had to do with (`Mem`), for as long as it lasts, and it must: the commit that K0 of 3.4 compares the
  next read with, without which a store that went back is not found, whether the instance is quarantined, and what it owes. It is small, and one for each
  instance, not for each conversation; a component per key has an instance for each key.
  Open: a run also keeps the id of each breach that it reported, for as long as it lasts, so that none is reported twice (3.9). This grows with
  the breaches found, not with the conversations. Ways to close it: an id leaves once its breach has left the payload, where nothing can find
  the same breach again (a finding of the peer has an id made of its message, and can come again); or the ids of findings have the horizon of the
  index of 3.4, and one that comes after it is reported again.
- **F3. Breaches across a crash** (OP-3). PO11 restated with M4b-1 (po11-proof.md section 9).
- **F4. The HTTP adapter's `Idempotency-Key` cache** (`replies` in `serveHttp`) is in memory, and is keyed apart from
  the message id. In durable mode a restart forgets it, and a retry of a request whose step committed is delivered
  again: a replay on a `dedup` port (correct, through the record), a second run of the handler on a port without
  `dedup` (Theorem 1' and its monitor). Recommended (Q8): the key is the message id (0.1-language.md, the table of
  F1: "Idempotency-Key header to message identity"), and the response of a repeated request is rebuilt from the commit
  record, which the deletion rule keeps through the response horizon (3.4), so nothing of the adapter needs storing.
  **Fixed with M4b-1** in durable mode (`serveDurable`, Q8 as recommended); the 0.1 adapter (`serveHttp`) keeps its
  cache, as 0.1 has no store.

The proof of L0 found six more, and its review a seventh (durable-l0.md, section 7, each with its reproduction and
its fix; G7's `--findings` mode, `tsx test/durable-l0.ts --findings`, part of `npm test`, runs each reproduction as a
check of its fix). The owner approved the fixes (L0-F1 to L0-F6 on 2026-12-15, L0-F7 on 2026-12-16); all seven are made.
- **L0-F1. A message counts toward `queue` until its settlement is processed.** The runtime frees a queue's slot when
  the transport settles the message; the model frees it when the peer takes it. A peer that takes a message and
  answers before the settlement reaches the runtime makes the runtime refuse, as `queue_full`, a step the model takes
  (over HTTP without any host choice). The review found the same from settlements processed out of the order the peer
  took the messages: the runtime still holds the earlier message, which the model's peer has taken. Condition C4
  until fixed; fix: settle as taken the messages the peer must have taken before the runtime takes its answer, and,
  on a queue that keeps its order, settle with a message every earlier unsettled message of its queue (the lazy
  receipt, made operational), also in the durable runtime, whose wait for a settlement commit makes the window
  longer.
- **L0-F2. The HTTP adapter does not keep the order of a queue.** `output` hands every message to `send` at once, and
  each is retried on its own, so two messages of one queue can reach the peer in either order where the model's peer
  takes them in order. EA2 (E2) fails for the adapter; fix: one send at a time per queue, as the sequential publisher
  of 3.5 already does for item 1.
- **L0-F3. The model bounds the peers' openings; the runtime refuses beyond the bound.** The model lets a peer open a
  conversation only while the port has fewer than `max + 1` entries, counting closed conversations with something in
  flight; real clients are independent, and the runtime takes the opening and refuses it (`p~Refused`) in a state
  from which the model cannot send it. Condition C3 until fixed; fix: the runtime does not take an opening while the
  port has `max + 1` entries (answered as not taken, a delay in the model). That bound made two services wait for each
  other (L0-F13), and is now `max + 1 + 64`, on a port the component provides alone (durable-l0.md 6.7, rule 4).
- **L0-F4. At most 64 `dedup` records per port** (known, docs/limitations.md). With more than 64 conversations alive,
  a copy of an old conversation's last message runs its handler again where the model replays it. The review found
  that two conversations are enough: one message on `#a`, then 64 on `#b`, and `#a`'s record falls out while the
  model keeps it; so C1 bounds each record's age, not their number. Condition C1 until fixed; fix: never prune a
  record the model keeps (a larger limit does not remove C1); in durable mode Q10's horizon and its breach report
  (3.4).
- **L0-F5. The memo of a pure external is kept by the component's part of the state only.** The runtime's state has
  no `last`, so it drops a memo entry the model keeps and asks the host again. Condition C2 (the promise of `pure`);
  with L0-F4's fix the runtime can count the last taken messages' values as present, and C2 is no longer needed.
- **L0-F6. A timeline value outside its window is rejected before the step with a receive event**, and a refusal
  outside the date ranges reports one too, where the model's rejections have no events. L0 holds (the message is not
  in `ρ`); the report differs. Fix: report them with no events, or document the difference.
- **L0-F7. Timeline values are checked for range before the translation η, not after** (found in review). The
  runtime checks that each reading of a counter and each timeline value is an exact integer; the model, whose counter
  starts at 0, checks the same of each value less the first reading. Readings −(2^53 − 1) and then 2^53 − 1 are both
  exact, and the runtime commits a step there with no breach, while the model cannot move its counter by 2^54 − 2.
  Condition C5 until fixed. Fixed: the runtime keeps each instance's counters and timeline values relative to its
  first reading and translates at the boundary (a reading and a value on the wire on the way in, the events and the
  snapshot on the way out), so the step function's checks are the model's; a reading the model's counter cannot
  reach, or a value the world could not read as an exact absolute number, is a step the runtime refuses.
- **L0-F8. A rejected message of an honest peer did not move its side** (found by a conformance case). A client's
  message that crosses one of the component's is rejected, and the client has moved by its send. The runtime counted
  no send, so a later message could settle one the client never took: this runtime did not hand it again. The same came
  with no rejection, when a client's message was on its way while its conversation closed: the next conversation of the
  key began from the initial state. Fixed: the peer's side counts the send and its absence, and a side that is not kept
  starts from every point its peer may be at (durable-l0.md, section 3).
- **L0-F16. A unit was refused whole for one message rejected in it**, and its sender settled the others `lost`, though
  the receiver's state takes them. Fixed: the messages of a unit are taken one after the other in one commit, each with
  its own outcome (3.7; durable-l0.md, section 7, with L0-F9 to L0-F17, which are about the 0.1 runtime too).

## 11. Decisions for the owner

**Decided (owner, 2026-12-15): every recommendation below, Q1 to Q20.** OP-0 (L0, milestone M2) was closed with
conditions, which were removed (it was open again on C4r and L0-G, durable-l0.md 5.2, which the owner's choice of
c2 and lemma F closed): L0 is proved in durable-l0.md
under E1 to E5, and the owner approved the fixes of its findings L0-F1 to L0-F6 (2026-12-15) and, after the review of
durable-l0.md, L0-F7, which removed C1 to C5 but for C4f (10.1). OP-5 (P5, milestone M3) is closed by the change D1
to the deletion rule, which the owner approved (2026-12-16; durable-p5.md). OP-6 is closed by fencing
(durable-op6.md), as the owner decided (2026-12-16, roadmap-1.0.md decision Q2). With OP-0
closed too, item 1's code no longer waits on an open point of either, and the owner accepted this document and
durable-op6.md as reviewed (2026-12-17, M1). Q20 is decided without its fallback: see Q20.

**Amended after review, and confirmed by the owner (2026-12-15):** Q1, Q6, Q8 and Q10 below were changed to match
fixes of the design that the review called for: a unit receipt in one commit (Q1, EA5), lock files by generation
instead of a take-over by rename (Q6), and a response horizon for acknowledged inputs (Q8, Q10). Each amendment is
marked in its item. The review also added OP-6 and OP-7 (section 10.1). **OP-6 blocked item 1 as OP-5 did:**
the design's PO2 promises that a breach names every effect sent since the last passing check, with no condition on
the number of executors, and an item is not released weakened (as decided for Q20); so PO2 was not restated for one
executor. *Closed:* the owner decided (2026-12-16, roadmap-1.0.md Q2) to close it by fencing, with P4 stated with the
window of a response to a client outside VIZ; durable-op6.md proves it (Theorem P4F), so item 1 no longer waits for
OP-6. The owner then asked (2026-12-17) to close that window too: durable-op6.md section 6 closes it, and W-peer, by
tombstones (R6), with no assumption on timing, as it decided (2026-12-17, O5).

**Decided by the owner (2026-12-21), the follow-ups of M4b-2 (milestone M4c, built):** OI-12 (b) of
item9-proof.md as Q10's amendment states it (retention by age from the commit's instant, kept until `E + σ` after it,
never dropped by count, `evicted` never counted; the counts a capacity, by default the id horizon for `seen` and the
response index both, a unit taking one slot per id; a new id on a full port deferred, 503 `deferred` with
`Retry-After` from the oldest entry's expiry, nothing committed, the id not recorded; opt-in per port in
`DurableOptions`, `E` and `σ` required with no defaults; item 9's M3 turning it on for every rr port; the clock
`runtime.now()` with the newest stored instant as its floor and a step back reported through `onNotice`; L9 a theorem
on such ports, L9a); and OI-13 (a), authenticated peers, as durable-op6.md section 11 states it (its 11.9). **Decided
under the owner's standing approval (2026-12-21):** a 503 `deferred` and a 403 `runtime.peer_unauthenticated` of a VIZ
receiver keep the unit in flight, never settled `lost`; the publisher waits for `Retry-After` on a deferral and
reports a 403 (3.5; durable-op6.md 11.5, checked against refusal-policy.md's `wait`). Two conflicts the review of this
amendment found, resolved the same day under the same approval: (1) RR5 stays (an rr provides port is a `dedup` port),
so the option `aged` is allowed on `dedup` ports and refused only on `requires` ports; on an aged `dedup` port the age
rule covers the 0.1 instance's `seen`, its `dedup` records and the response index alike, each kept until its commit's
instant plus `E + σ` and never dropped by count, the id horizon, the record horizon and `R` becoming capacities, and a
new id that finds any of them full deferred (503 `deferred`, nothing committed); L9a argues why dropping a record by
age is sound; (2) the signed strings carry the bodies themselves, length-prefixed, in place of their SHA-256, and an
answer's string carries the request's string itself in place of its digest, so no hash function is assumed (EU stays:
Ed25519 is unforgeable; durable-op6.md 11.2). And, to close the case in which an aged port runs a late copy as new:
until item 9's M3 builds OI-11's expiry check, `aged` is an internal option of the durable runtime, not a public one,
built and gated in M4c (the gate `retention` drives it through the internal entry) but not settable by a host; M3
turns it on for rr ports together with the check, so no deployment runs in the assumed case (3.2, L9a). Choices made
where the decisions are silent, reported for the owner's veto: the option's name `aged` and its fields `expiry`,
`skew` and `capacity`; the port's mark kept in the payload so that the floor of the clock survives the expiry of every
entry and a restart; room asked of every store before the step (its outcome not yet known); the `Retry-After` of a
deferral from the oldest entry of each store that is full (of those, the latest), with `retry_in` in the body as
refusal-policy.md asks; an id in `seen` with no index entry reported on an aged port whatever `evicted` holds (L9a's
monitor, which also covers ids an earlier run dropped by count before the option was set); on a `dedup` port, one
capacity for the three stores (the records counted whole, the model's included while not past their expiry, so that
each id takes one slot; amended by (4) below) and
what one commit added leaving together, its ids and entry staying while the model keeps a record it made; and those of
durable-op6.md 11.9.

**Found in review of this amendment, and decided under the owner's standing approval (2026-12-21):** (3) a change of
`E` or `σ` across a restart. As written, the age rule and OI-11's check read the run's own `E` and `σ`, so a restart
that raises `E` (60 s to 600 s) lets a retry of an id the earlier run dropped (at `τ + 66 s`, with `σ` = 5 s) through
the check at `τ + 100 s` (`t0 = τ + 3 s`), find neither `seen` nor the index, and run as new with no report; and a
restart that lowers `σ` drops an entry before `τ + E` plus the `σ` that let its `t0` through. Of the remedies (a
retention bound kept per entry, the check's `E` taken per id from the run that recorded it, a restart refused until
the old entries expire, which does not cover the ids already dropped), the simplest that keeps L9a a theorem: the
payload keeps, per aged port, `σ̂` (the largest `σ` any run used, the age rule's `σ`) and the drop bound `B` (the
largest `τ + σ̂` of the commits it dropped by age), and a new id is deferred while the reading is at most `B + E`
(3.2, 3.7, L9a (iii)); a dropped id's `t0` is at most `B`, so no arrival the check lets through runs as new, and the
deferral lasts at most the raise of `E`, never arising without one. (4) A record the model keeps past its expiry.
As written, the capacity counted every record, the model's included, so a plain `dedup` port of capacity 1 kept its
first request for ever (the model keeps it in `last` until a next request is taken, and admission deferred that
request before any step): `DEDUP_SVC` of the tests would stall after its first exchange. The capacity now counts only
the entries not past their commit's instant plus `E + σ̂` (that `E` the committing run's, stored as `ξ`: (5) below);
an entry the model keeps past it stays, outside the count,
bounded by the model's own state (3.2, 3.7, L9a (ii)). Each with its gate case and mutations (the gate `retention`,
milestone M4c).

**Found in the second review of this amendment, and decided under the owner's standing approval (2026-12-21)**, each
checked against a concrete run and reported for the owner's veto: (5) a restart that raises `E` returned to the count
entries the model kept past their expiry (capacity 1, `E` = 60 s, `σ` = 5 s: conversation 1's record committed at 0
and kept by the model is outside the count at 66 s, where conversation 2's is committed; a restart at 100 s with
`E` = 600 s counted both, two ids against a capacity of 1, which a settlement or a timer could commit). Each commit now
stores its expiry instant `ξ = τ + E_c + σ̂_c` with its entries, from its own run's `E` and the port's `σ̂` at the
commit; the count and the drop read the stored `ξ`, so an entry once past it never counts again, whatever a later
run's `E` (3.2, 3.7, L9a (ii)); `σ̂` stays as decided (never lowered, so `σ̂_c` covers the `t0` the commit's run let
through), and `B`, the drop bound kept for item 9's check against a later, larger `E`, is now the largest `τ + σ̂_c` of
the dropped commits (each commit's own `σ̂_c`, which bounds the `t0` of its ids), so the deferral it causes lasts at
most the raise of `E` and never arises without one, even after a raise of `σ` (L9a (iii)); the two roles stay apart,
`ξ` for when a commit's entries stop counting and may leave, `B` for the ids already gone; the `Retry-After` of a
deferral, decided from the oldest entry's expiry, is the earliest stored `ξ` of the counted entries (the oldest
entry's, unless a restart changed `E`). (6) A refusal by item 9's
expiry check committed nothing, so a host clock that went back could let the same request through later (a mark of 50,
`E` = 10, a request with `t0` = 50 refused at a reading of 100, then accepted at a host reading of 50): every reading
on an aged port now raises the port's floor for the run, and a refusal by the check on an instance with a record is
answered only after an observation commit stores its reading as the mark, so it holds across a restart while `E`
is not raised (amended by (10) below) (3.2, 3.7,
L9a; built with item 9's M3, with its gate case in G9-2); on an instance with no record nothing is stored for a
refused request, and its later take after a restart and a step back is a first arrival whose outcome the refusal had
left unknown. (7) A unit with more ids than the capacity found no room even on an empty port and was deferred for
ever, its queue held behind it: it is now refused (422 `runtime.unit_over_capacity`; after the response index is
read, for a unit none of whose ids is recorded, amended by (9) below),
which a VIZ sender takes as a refusal (3.5), so no port holds a queue for ever (3.7, L9a (ii)); a check of the option
against the largest unit was not taken, since the receiver cannot see the sending program. (8) A deferral's retry is
the request, not a copy, at the receiver that deferred it; at the sender, 4.7's rule decides whether the next
hand-off is counted (3.7; refusal-policy.md; durable-op6.md 11.5). And those of durable-op6.md 11.9 (its second
review: the early answers unsigned, the bound ports, PD). Each with its gate case and mutation (the gates `retention`
and `peer-auth`, milestone M4c; G9-2 of item9-proof.md for (6)).

**Found in the third review of this amendment, and decided under the owner's standing approval (2026-12-21)**, each
checked against a concrete run and reported for the owner's veto: (9) (7)'s refusal, made before the instance was
read, reached a retry of a unit the port had taken (capacity 2, a unit of two messages committed, its answer lost and
the sender's attempt `unknown`; a restart with capacity 1: the retry refused 422 before its retained success was read,
against 3.7's answer from the record, and the sender, taking the 4xx as a proof that the unit was not taken, would
settle `lost` a unit that was taken). The response index is now read first: a request any of whose ids is recorded is
answered from its record, or reported as a breach when only some of a unit's ids are in the index (3.7's unit rule)
or an id is in `seen` with no entry (Q10), whatever the capacity of the run; only a unit none of whose ids is recorded
can be refused, and only at a reading past `B + E`, the deferral of (iii) coming first, so that a unit a run of larger
capacity took and dropped, followed by a restart that lowered the capacity and raised `E`, is deferred and not
refused; a restart that lowers the capacity drops nothing and admits no new id until the counted entries leave room
(3.7, L9a (i) to (iv); the gate `retention`, its mutations in M4c, and durable-op6.md 11.6, 11.7 and 11.9 (6)). (10)
L9a's corollary said a request refused by item 9's expiry check on an instance with a record stays refused at every
later arrival; the proof gives it only while `E` is not raised (`t0` = 50 refused at the reading 100 under `E` = 10
passes at that reading after a restart with `E` = 60). The statement and its restatements now say so (3.7, L9a,
item9-proof.md OI-11), and the later admission is stated as sound: the refused request was neither taken nor recorded
(its observation commit stores the mark only), so its take is a first delivery of a delayed message, an arrival of an
id the port did record being answered by L9a (i) and (iii) whatever the new `E` (gate case in G9-2 of item9-proof.md).

**Found in the review of M4c's code (PR #88), and decided under the owner's standing approval (2026-12-21)**, each
reproduced by a case of the gate `retention` that failed before the fix, with a mutation: (11) what a run without the
option left (an entry with no `ξ`, ids seen with no entry) was stamped only by the first commit, and counted until
then from each reading: on a port of capacity 1 holding one such entry, a new id was deferred with the same wait at
every retry and never taken; such a request now makes the stamping commit first (an observation commit, before its
admission, at its reading), so the entry's `ξ` is fixed and the new id is taken at the first reading past it (3.2).
(12) An input with no id took an entry of an aged port's index, kept until its `ξ` outside the capacity (three
requests without an id on a port of capacity 1 left three entries); it now adds none on such a port (3.2). (13)
`ξ` was not checked: a reading near `Number.MAX_SAFE_INTEGER`, or a huge `expiry`, made the commit throw after the
handler had run, on every request of the port; `expiry + skew` is now at most 2^48 ms, and a reading whose `ξ` is not
a safe integer is refused before the step (3.2). That check is made after the response index is read, before any step
or commit: made at the reading, it refused a retry the index answers (a unit committed at 0 under `E` = 60 s and
`σ` = 5 s, retried at `Number.MAX_SAFE_INTEGER - 10`), which stores no `ξ`; the reading still raises the floor. (14) A unit refused `OverCapacity` left the settlements that waited
for its window (one its `onNotice` answered) waiting, and the publisher busy; they now run once the window is released,
before the refusal (3.7).

- **Q1. OP-1: copies of several messages of one commit on one queue.** Option (a): a unit hand-off per commit and queue;
  option (b): a static restriction with a warning; option (c): a semantics in which copies may arrive late. **Recommended: option (a)**: it
  changes the transport only, not the language, and closes L5. It matters only for Theorem 1'. *Amended:* option (a) also
  needs the receiver to take a unit in one commit (EA5): VIZ receivers take it in one commit (3.7), and EA5 is named for
  peers outside VIZ. A unit hand-off with a receipt in separate steps does not close L5. *Amended (B14 of f9-redelivery-proof.md):* on a port
  with `redeliver` each message is a unit of its own. An answer has to reach the adapter with the names of its delivery, and
  the model's broker takes a step's messages one by one. A copy of an answer is absorbed (A8). A copy of another message is
  counted, as on every port, and one that comes while a later message of its commit is unsettled is told, since option (a) does not
  close L5 there. What goes alone is a mark of the entry (`alone`), so the units of a commit are the same in every run. An
  entry on such a port without the mark was written by a version of the runtime before the mark, or by a version of the program whose
  contract had no `redeliver` there. It goes with the others of its commit, as the run that wrote it
  would have handed it: in one request, and an answer in it without the names of its delivery. It is not absorbed, so a copy of
  it is counted, and EA5 is asked of the adapter for that unit. A host that lets the queue run empty before the new version starts has none.
- **Q2. The form of PO1.** Adopt Theorem 1 (copies absorbed, crashes are delays, no budget) as PO1's main statement
  for the durable profile, with EA4 named, and Theorem 1' for the rest. **Recommended: yes.** It is stronger than F10's
  sentence and needs less of the program.
- **Q3. The checksums.** (a) SHA-256 from `node:crypto` for frames and records; (b) CRC-32C written in the package for
  frames (faster; `zlib.crc32` is CRC-32, not CRC-32C, and needs Node.js 20.15). **Recommended: (a)**: no code to
  prove, the false-acceptance probability is negligible, and an `fsync` per commit costs far more than a hash.
- **Q4. The file format.** A binary frame header and a canonical JSON body. **Recommended: yes** for 0.2: readable by an
  agent with no tool, and the payload is already JSON; a binary body can come with 0.4's performance milestone,
  behind the format version of `OPEN`.
- **Q5. The durability class.** (a) D2, one `fdatasync` per commit before anything is acknowledged, the default; D1
  (no `fsync`) as an option for tests, labelled in every result; group commit in 0.4 (N3). On macOS, until 6.8's
  check of `F_FULLFSYNC` is done: (i) D2 with the caveat named, or (ii) refuse D2 there. **Recommended: (a) with
  (i).**
- **Q6. Prevention.** Lock files by generation, created by an exclusive link (section 7; amended after review: the
  first draft's take-over by rename let two starters both own the store), the log length check at every commit,
  recovery's checks, K0 and PO2; no fencing token and no lease in 0.2 (section 7). **Recommended: yes.** *Amended by
  the owner's decision (2026-12-16, roadmap-1.0.md Q2):* the lock's generation is a fencing token in 0.2 (section 7,
  durable-op6.md); the per-commit `stat` of `LOCK-(g+1)` is dropped; still no lease.
- **Q7. Timers.** (a) Derived from the state record (`due(x)`), re-armed on restart; (b) a separate table of timer
  rows. **Recommended: (a)**: one source of truth; a timer index for a fast restart with many instances can come
  later as a cache rebuilt by recovery, never trusted by a proof.
- **Q8. Acknowledgement with the HTTP adapter.** The ack is the HTTP response, given after the commit and its check,
  followed by a check; `Idempotency-Key` is the message id; a repeated request's response is rebuilt from the commit
  record (F4). **Recommended: yes.** *Amended:* the commit record of an input is kept until its executor has marked
  it acknowledged and it has left the response horizon `R` (3.4), across restarts; a retry beyond the horizon is
  reported, not run.
- **Q9. The publisher.** One unit in flight per queue, the next handed after the previous one's settlement is
  committed. Costs throughput per conversation (not per instance or overall). **Recommended: yes** (needed by Theorem
  1'; Theorem 1 does not need it, so it could become an option for programs that rely on Theorem 1 only).
- **Q10. Retention, and a copy without a record.** Keep the `dedup` records and the seen ids up to a horizon (a count
  per port, configurable, default 64 records and 4,096 ids), and report a copy whose id is seen but has no record as a
  breach instead of running its handler (0.1 runs it; the in-process runtime of 0.2 does as the durable one, L0-F29). **Recommended: yes**: the change of behavior turns an unseen
  divergence from the model into a reported one. *Amended:* a third horizon, the last `R` commits that took inputs on
  a port (default 64; a unit counts once, all conversations together), keeps the commit records that answer retries
  (3.2, 3.4). *Amended (L0-F22 of durable-l0.md):* the ids seen include those of the messages that a commit answered and
  did not take, in a list of their own with the same bound, which leaves by age where the port's ids do, each with what
  was answered; so a copy of one, its commit gone from the index, is not run either, and has that answer, with no
  breach: what became of it is known. A unit only in part of such messages is a finding. *Amended for ports with
  retention by age (the owner's decision on item9-proof.md's OI-12 (b), 2026-12-21; built with M4c):* on a port that
  opts in (`aged`, per port, internal until item 9's M3 and then set with its expiry check, 3.2; allowed on `dedup`
  ports and refused on `requires` ports, with `E` and `σ` required and no defaults), an entry of `seen`, of the response
  index and, on a `dedup` port, each `dedup` record is kept until the reading is past its commit's instant plus `E + σ`
  (the `E` of the run that made the commit and `σ̂`, stored with the entry as its expiry instant `ξ`, section 11 (5);
  item 9's OI-11 shows that this retention from the commit suffices; a record the model keeps stays, and what one commit
  added leaves together, but for an id that a later commit took too, 3.2), never dropped by count, and `evicted` is never counted there; the counts (the id horizon, the
  record horizon and `R`) become one capacity (by default the id horizon, for `seen`, the index and the records alike, a
  unit taking one slot per id), and a new id that finds any of them full once the expired entries are set aside is
  deferred: 503 `deferred` with `Retry-After` from the oldest entry's expiry, nothing committed, the id not recorded
  (3.7). The clock is `runtime.now()`, taken with the newest instant stored as its floor, a step back reported through
  `onNotice`. L9 becomes a theorem on such ports (L9a). Item 9's M3 turns the option on for every rr port.
- **Q11. PO11 across a crash** (OP-3): exactly once within a run, at least once across a crash, stable ids.
  **Recommended: yes**, with po11-proof.md amended (done with M4b-1, its section 9).
- **Q12. After a store breach.** (a) Quarantine the instance: no further step or send until an operator acts; (b) go on
  and report. **Recommended: (a)**: the proof no longer covers the instance, and every further effect would widen
  what the breach must name.
- **Q13. A synchronous store.** The step, the commit and the check are synchronous, as the 0.1 runtime's entries are
  (`receive` returns a `Delivery`), which keeps the exclusive window and PO11's argument unchanged. It blocks the event
  loop for each `fsync`. **Recommended: yes** for 0.2; asynchronous group commit with 0.4's batching.
- **Q14. Item 2's own document.** PO3 and PO4 are separate theorems; this document gives their attachment points
  (section 8), including the log export. **Recommended: yes**, a document of its own (M6).
- **Q15. The engine's proof.** Confirm that in 0.2 EO is argued, gated (G3 to G5) and monitored where it can be, with
  SA3 assumed, and proved in 0.4 (N4), as the roadmap set. **Recommended: confirm.**
- **Q16. Counting copies for Theorem 1'.** Count every unit handed again after a restart and every transport retry as
  a copy, misses not possible. **Decided (owner): "learn VIZ peers"**: by default every receiver is counted but a
  VIZ peer, one that has answered a hand-off on the port with its fencing headers (one it only deferred included;
  verified with `peerAuth` keys from M4c, durable-op6.md 11; it acts on no copy, 4.7); a
  receiver not heard from yet is counted, and so is a unit any earlier attempt of which was not answered with the
  peer's fencing headers in this run (4.7, the budgets); an explicit `copies` option overrides. Until N7.
- **Q17. Observation commits.** Commit the monitors' records of an attempt that commits no step, only when they
  changed. **Recommended: yes.**
- **Q18. K0 and several executors.** K0 reports a second executor even on a store that honors SA2. **Recommended:
  keep it in 0.2** (one executor per store by design); replace it by a check of the chain's tail when PostgreSQL makes
  several executors legitimate. *With fencing:* K0 is kept, and a second executor no longer reaches it on an honest
  store: the older one is fenced (K6) first (durable-op6.md, Lemma D).
- **Q19. NU.** Accept "two runs draw different 128-bit nonces" as a named assumption with its bound. **Recommended:
  yes.**
- **Q20. OP-5.** (a) Prove P5 (any number of faults between two checks) before M3's code; (b) state PO2 for one fault
  between two checks, which is what one executor on VIZ's engine can meet. **Decided (owner, 2026-12-15): (a), with
  no fallback.** The design's PO2 sentence does not limit the number of faults, and its rule is that an item is not
  released weakened, so item 1 stays blocked until P5 closes; if it does not close, the question returns to the
  owner. *Closed (durable-p5.md):* P5 holds with D1, a one-clause change of the deletion rule, which the owner
  approved (2026-12-16); PO2 is stated for any number of faults, as decided.

## 12. For the reviewer

1. L0 is proved in durable-l0.md under E1 to E5 and C4f (C4r and L0-G closed: its section 5.2, lemma F), which has
   its own list for the
   reviewer (its section 10: lemma P's reads against `step.ts`, the runtime's invariants, the late send's enabledness,
   lemmas R and D). Here, check that EA1 (4.2), `α` (4.4), L0 and its conditions (4.5) and cases 2 to 8 of 4.6 use its
   late send and lazy receipt as its section 9 asks.
2. Check L2 against every reader of `Instance` in `runtime/index.ts`.
3. Check P2's case analysis, in particular the lost update whose writer read a version the store never had.
4. Check F1 against `apply` (the `replayed` branch and `emit`) and `Semantics.deliver`.
5. Check that the deletion rule (3.4) and the check schedule (5.4) are enough for P4: every effect is preceded by a
   read of its records, and no record is deleted before a passing check that follows its last effect; in particular
   P4's case (b), with a second executor, and, for several at once, durable-op6.md's Lemma H, its windows and their
   closure by tombstones (Lemma T).
6. Check 6.5's torn-tail rule and its classification of the last frame against one commit per `fsync` (OP-7).
7. Check the lock protocol of section 7: that two starters which both judge `LOCK-g` stale cannot both own the store.
