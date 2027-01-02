# VIZ 1.0: scope, proof obligations and roadmap (its decisions taken)

## What this document is

The owner set the goal of VIZ 1.0: the VIZ runtime and technology stack cover every core concept of data systems that
must stay correct under faults, grow with their load and be changed safely over years. Each concept is seen, reviewed
and **proved**, or declared out of scope with a reason. This document turns that goal into a scope:

- section 0 says what "1.0 proves" means, and states the system model that every verdict must carry;
- section 1 is the catalogue of obligations, one id per obligation, grouped by area;
- section 2 lists what is out of scope for 1.0, each with its reason;
- section 3 reports findings against the current designs and code, most urgent first, each with its evidence and a
  proposed action;
- section 4 places the work in the releases (0.2's remaining items, 0.3, 0.4, 0.5, 1.0) as milestones with gates;
- sections 5 and 6 are the decisions left to the owner and the risks.

It is a roadmap, not a design, in the sense of [roadmap-0.3-0.4.md](roadmap-0.3-0.4.md): every obligation listed here
gets its statement, method and gate in the design document of the release that carries it, and the owner approves
that document before any code. The rules of 0.1 and 0.2 hold unchanged: everything is proven, a part whose proof does
not close waits, verdicts change only on purpose (O5), no runtime dependencies, and the explicit search stays the
reference.

Documents on unmerged branches are cited with their branch: refusal-policy.md (branch `docs/refusal-policy`),
n8-composition.md (branch `docs/04-n8-composition`), durable-p5.md (branch `docs/durable-p5`), durable-op6.md (branch
`docs/op6-fencing`). Code is cited on
`release/0.2` (`packages/vizlang/src/runtime/index.ts` as index.ts, `packages/vizlang/src/runtime/http.ts` as
http.ts); the findings of section 3 were checked on branch `fix/runtime-l0` too, where they still hold.

## 0. The goal and the results in brief

### 0.1 What "1.0 proves" means

A concept is **covered** in 1.0 when one of the following is true, and the ledger (0.2-design.md, "The closed loop")
says which:

1. **Proved.** A statement about every run of the shipped code, with a written proof reviewed by the owner, and a
   mechanical check where one exists: an explicit-state verdict, a symbolic verdict whose `proved` carries a certified
   inductive invariant (roadmap 0.3, "Untrusted search, certified answers"), or translation validation. A bounded
   check, a fault-injection run or a benchmark is a gate on a proof, never a proof.
2. **Monitored.** The proof rests on an assumption about the world that cannot be proved; the runtime checks it and
   reports a breach the first time a run leaves it (principle 5, "the loop is closed").
3. **Assumed and named.** Outside any model, listed in every verdict's ledger with its reason (the disk honors
   `fsync`, no Byzantine host).
4. **Out of scope, with a reason** (section 2), listed in the documentation.

A concept that is none of these is a gap, and 1.0 is not released with a P0 gap. A P1 or P2 obligation that is not
done at 1.0 moves to section 2 with its reason, by an owner decision; it never stays silently open.

The 1.0 claim, in one sentence: **every behavior of a VIZ system, its user components and its native services, across
crashes, pauses, restarts, upgrades, node loss and declared network faults, is a behavior of the checked model, or a
named breach; the assumptions are the ones the verdict's system model lists.**

### 0.2 The system model every verdict carries

Today the system model is spread over the ledger of durable-proof.md (1.3), the environment E1 to E5 of
durable-l0.md (5.1), the assumptions of PO11 and the `faults` key of `proved` (docs/spec.md, "Faults"). 1.0 states it
once, as one block of every `viz check --json` result and of the runtime's ledger (D-SYS-1), with these fields:

| Field | 1.0 statement |
|---|---|
| processes | crash-recovery: a crash at any point is a delay (PO1); a pause of any length is a delay, because every effect is fenced by generation (D-FT-8, D-FEN-1); no Byzantine behavior (section 2) |
| storage | the store returns what it accepted and honors `fsync` (SA3, assumed, named); atomic commit and the version check monitored (PO2); the durability class (D0 memory, D1 page cache, D2 group `fsync`, D3 replicated) named |
| network | asynchronous, no delivery bound (D10); losses, copies and reorderings within the declared budgets (monitored), or any number of them where the property is budget-free (D-SYS-4); an outcome that is not known is "in flight", never "not taken" (D-FT-1) |
| time | timers fire within the declared lag (monitored, PO11's A1); durations on a monotonic clock, wall clock only for dates (D-FT-3); per node one clock, and a declared skew between nodes (D-FT-5) |
| peers | a peer outside VIZ follows its contract (E1, assumed); inside a `system` the peer is checked (N8); sender identity given by the adapter (monitored, PO14) |
| externals | predicates without effect on the world (assumed, named), latency within a declared bound (monitored, D-OPS-3) |
| scope of the claim | per instance (the cutoff), per key across key-preserving pipelines (N8 Theorem 2), across keys only where a theorem says so (D-INT-4, D-E2E-2) |
| liveness | only under the fairness and stabilization premises the verdict lists (D-SYS-5) |
| identity | the program hash, the VIZ version, the capacities covered and the configuration the proof used (D-SYS-8, D-EVO-1) |

Each property in the verdict is classified as integrity (safety) or timeliness (liveness, bounded response), and the
block lists which timeliness premises are absent, so that a `proved` on a `respond` is never read as a latency
guarantee.

### 0.3 The results in brief

- **The catalogue** (section 1) has 153 obligations in 15 groups: the cross-cutting group (system model, ledger,
  trusted base) and the 14 areas the goal names. 81 are P0. Today 1 is proved (D-TX-1, in drafts under review, with
  conditions; many others rest on proved results such as the cutoff, PO17, L0 and P5), 50 are designed (a design
  document states them or their mechanism, without a proof), and 102 are gaps. Section 1.15 gives the counts per
  area.
- **VIZ's structure already covers much of the ground** that other systems cover with protocols: one executor per
  instance with a version compare-and-set makes the instance's own data serializable with no lock and no deadlock;
  the colocated store removes cross-system atomic commit; deterministic steps make replay and log shipping exact; the
  cutoff makes scale-out across keys a placement problem, not a correctness problem. 1.0 states these as theorems
  (D-TX-2, D-CON-14, D-DER-1, D-PAR-2) instead of leaving them implicit.
- **The largest gaps** are: evolution of long-lived state (no program identity in stored state, no migration, no
  contract compatibility check: D-EVO), replication and consensus (0.5: D-REP, D-CON-6 to 13), placement across
  machines (D-PAR), invariants and transactions across instances (D-INT-4, D-E2E-2, D-TX-4), liveness under fairness
  (D-SYS-5), and privacy, retention and erasure, which no VIZ document mentions today (D-PRV).
- **Eleven findings need action before the formats freeze** (section 3). Two block item 1's gate as they stand: L0
  and PO1 rest on "a message the transport reports lost was not taken" (E2), which the HTTP adapter asserts after
  timeouts where the peer may have taken it (F1); and OP-6's stated closure asks for a lock that can prove death,
  which no lock can, while the generation VIZ already mints is a fencing token (F2). Two more change the store format
  and are cheap now and costly later: program identity in the store (F3), and wall-clock durations (F4).
- **Decisions** (section 5): twelve questions, among them whether node-loss availability is in 1.0 (Q1), how OP-6 and
  E2 close (Q2, Q3), the upgrade model (Q4), and whether retention and erasure are in 1.0 (Q10).

## 1. The obligation catalogue

**Format.** One entry per obligation: its id and name, the statement, then one line with the method, the target
version, the priority, the dependencies and the status today.

**Methods.** ES: explicit-state check (`viz check`). SY: symbolic check (0.3) whose `proved` carries a certified
inductive invariant. WP: written proof, reviewed. BC: bounded check (evidence for a proof, never one). CT: conformance
or differential test. FI: fault injection (crash points, power loss, pauses, clock jumps, network faults, disk full).
MON: runtime monitor (monitored, a breach when left). DG: design guarantee (a type rule, a lint, or a review gate).
ME: measured and reported, never a verdict.

**Targets.** The release whose gate the obligation is part of. "0.2 (gate), 0.4 (proof)" means a gate in 0.2 and the
proof in 0.4, as the roadmap decided for the engine (N4). 0.5 is replication, which the roadmap places after 0.4.

**Priority.** P0: must hold for 1.0. P1: should; if not done, declared out of scope with a reason at 1.0. P2: may be
declared out of scope.

**Status.** proved: a proof exists (a draft under review counts, with its conditions named). designed: a design
document states the obligation or the mechanism, without a proof. gap: neither.

Ids already used elsewhere (PO1 to PO18, N1 to N9, S1 to S9, Q1 to Q8 of the queue, L1 to L7 of the log, C1 to C5 of
the cache) are kept and cited; the ids below are new and only name what 1.0 adds or restates.

### 1.0 Cross-cutting: system model, ledger and trusted base (D-SYS)

- **D-SYS-1, one system model per verdict.** Every `viz check` result and the runtime's ledger carry the block of
  section 0.2: the assumptions with their sides, the durability class, the budgets, the capacities covered, and each
  property classified as integrity or timeliness. Check: CT (output schema, every example). Target 0.2. P0. Deps: —.
  Status: designed (the ledger, 0.2-design.md "The closed loop"; the parts are in durable-proof.md 1.3 and
  durable-l0.md 5.1, not yet one block).
- **D-SYS-2, no silent continuation.** Every outcome of the runtime is one of: a model action, a fault within budget,
  a refused step, a breach. Every ledger row has a defined reaction (refuse, quarantine, breach, stop and ask for an
  operator), and a test that triggers it. Check: WP (enumeration of the ledger rows) + CT. Target 0.2. P0. Deps:
  D-SYS-1. Status: designed (principle 5; PO11).
- **D-SYS-3, safety never rests on detection or timing.** No safety proof has as a premise "X is dead", "a timeout
  means a crash", a delivery bound or the value of a timeout constant, unless the premise is a named, monitored
  timing assumption. A failure detector, a lease expiry or a rebalancer's suspicion may change liveness and
  performance only; in models it is free nondeterminism. Check: DG (ledger review gate) + ES/SY (timeouts free: every
  timeout a nondeterministic choice). Target 0.2 (rule), 0.3 (check). P0. Deps: —. Status: designed for delivery
  bounds (D10, "What 0.2 does not do"); OP-6's stated closure breaks it (finding F2).
- **D-SYS-4, budget-free and timing-robust safety.** For each safety property, `viz check` also reports whether it
  holds with `loss`, `dup` and `reorder` unbounded and with every timer lag unbounded. Where it does not, the budget
  is monitored at runtime (N7, D-FT-10), and the verdict says "safe within budget". Check: ES/SY + WP (N7's
  copy-insensitivity). Target 0.3 (check), 0.4 (N7). P0. Deps: D-FT-10. Status: designed in part (N7, roadmap 0.4).
- **D-SYS-5, liveness under declared fairness.** Fair-cycle detection in the explicit engines and a liveness-to-safety
  reduction in the symbolic one; liveness under "faults and pauses finite, then quiet" premises; every liveness
  verdict lists its fairness and stabilization premises, and no liveness is claimed without them. Today `respond` is
  judged only on quiet states (limitations.md, "Checks that are narrower than they look") and the durable theorems say
  nothing of liveness (durable-proof.md 4.8). Check: ES + SY. Target 0.3 (engines), 1.0 (all forms). P0. Deps: —.
  Status: gap.
- **D-SYS-6, the trusted base enumerated.** Every member of the trusted base (the step function's reference, the
  validators, the certificate and LRAT checkers, the runtime core, the engine, the adapters, Node.js and the OS) is
  listed with its side: proved, validated per program, or assumed. Check: DG + WP. Target 1.0. P0. Deps: D-SYS-11.
  Status: designed for 0.3's solver (roadmap 0.3 decision D2; 0.3-m0-solver.md).
- **D-SYS-7, one ledger source; no documentation drift.** The ledger and the limitations are generated from one
  machine-readable source, diffed in CI, and cross-checked against the spec. Today docs/spec.md "Known limitations
  (0.x preview)" still says "There is no time or expiry", and docs/limitations.md is titled "(0.1)" on the 0.2 branch.
  Check: DG + CT. Target 0.2. P1. Deps: D-SYS-1. Status: gap.
- **D-SYS-8, proof-carrying deployment.** The runtime refuses to start unless the module's program hash, the VIZ
  version and every configuration value a proof used (capacities, lags, horizons, retry settings, the tz database
  version, the durability class) match a verdict record; a mismatch is a named refusal. Check: DG + CT. Target 0.2
  (hashes and versions), 1.0 (configuration). P0. Deps: D-EVO-1. Status: designed in part (`runtime.module_version`,
  docs/codes.md; PO6 refuses another tz database).
- **D-SYS-9, exact evidence.** An approximation may cost work, never an answer: every gate cited as evidence for a
  proof stores states exactly, or its verdict carries the collision probability in the ledger. Check: DG. Target 0.2.
  P2. Deps: —. Status: designed for the engines (PO18); the bounded check of P5 keeps 64-bit fingerprints
  (durable-p5.md section 6, with the probability stated).
- **D-SYS-10, one semantics.** Every additional implementation of the step (generated code, engines E2 to E4, the
  staged symbolic step, a runtime in another language) is validated against one reference, rule by rule, with a gate
  on every pull request; in the long run, one step over an abstract domain (roadmap 0.3 decision D5). Check: CT
  (translation validation, differential). Target 0.2 onward. P1. Deps: —. Status: designed (PO17, PO18, S3).
- **D-SYS-11, a refinement theorem per layer.** The chain model, generated code (PO17), thin runtime (L0), durable
  runtime (PO1, PO2), engine (N4), native services (N5), transport (N6), adapters (N9), replication (D-REP-1) is
  complete, and each layer's contract names what it leaks (assumptions, refusals). The logical data model of a
  component (scalars, bounded flat maps and sets, instances as aggregates, opaque ids as references) and its
  non-goals are stated once in the spec, with the layer that represents each part. Check: WP. Target 1.0. P0. Deps:
  each layer's own obligation. Status: designed in parts (0.2-design.md, roadmap 0.4 "Proof obligations of 'proven
  end to end'").

### 1.1 Storage and recovery (D-STO)

- **D-STO-1, crash refinement of the engine.** For every sequence of operations and every crash point, including power
  loss and writes torn at any byte (not only at 512-byte sectors), recovery yields the reference model after a prefix
  of the submitted commits that contains every acknowledged one; every lookup after recovery equals the fold of the
  commits in log order. Check: FI (every crash point, power-loss emulation) + CT (in-memory reference model) + WP.
  Target 0.2 (gate), 0.4 (proof, N4). P0. Deps: —. Status: built and gated at 512-byte sectors (durable-proof.md
  milestone M5: G3, G4, `test:durable-engine`), argued in durable-proof.md 6.7 (by the owner's
  decisions of 2026-12-17: no frame header crosses a sector, so no crash stops recovery, and EO admits only the
  quarantine of the instance of a torn last COMMIT frame of an unacknowledged commit);
  proof in 0.4 (OP-2).
- **D-STO-2, durable before visible.** No acknowledgement, hand-off or state read observes a commit before it is
  durable under the configured durability class; with group commit, recovery keeps a prefix of whole groups and no
  member is acknowledged before its group's `fsync`. The class is printed in every verdict. Check: WP + FI (crash
  between commit and acknowledgement; reads interleaved). Target 0.2 (one commit per `fsync`), 0.4 (N3). P0. Deps:
  D-STO-1. Status: designed for 0.2 (durable-proof.md 6.4: the index is updated after `fdatasync`); gap for N3.
- **D-STO-3, derived structures are never trusted.** Every index or cache in the engine and the runtime (the engine's
  index, the response index, `seen`, a timer index, the 0.4 offset and group indexes) is a function of the primary
  records, rebuilt by recovery, and checked by recomputation; no proof relies on one. Check: CT (rebuild and compare
  after random operations and every crash point) + WP. Target 0.2 (engine), 0.4 (services). P0. Deps: D-STO-1.
  Status: designed for the timer index (decision Q7 of durable-proof.md); gap as a general rule.
- **D-STO-4, compaction is safe.** Compaction never drops a frame beyond the durable export position of the trace log
  (PO4), never drops a deletion while an older segment, a follower or a consumer may still hold the key (no
  resurrection), and keeps the hash-chain evidence that audits need. Check: WP + ES (model of incremental compaction) +
  FI. Target 0.4. P1. Deps: D-STO-1, D-DER-2. Status: designed in part (durable-proof.md 6.6: "a trace log that PO4
  must keep is exported before"; export cursor not specified).
- **D-STO-5, eviction and retirement are invisible.** Evicting an instance's state from memory and reloading it is
  invisible to the observation (it is a restart of that instance, which PO1 makes a delay); a retired instance's
  records are deleted by an operation that PO2 tells apart from a loss. Check: CT (eviction forced at every step) +
  WP. Target 0.4. P1. Deps: D-STO-3. Status: gap (durable-proof.md 2.3 has no retire operation).
- **D-STO-6, disk full is not a crash path to a dead store.** Every file operation is injected with `ENOSPC`; recovery
  never needs free space it may not have, or enters a read-only mode; compaction reserves its space first. Check: FI.
  Target 0.2 (gate). P1. Deps: D-STO-1. Status: gap (durable-proof.md 6.5 step 4 appends an `OPEN` frame).
- **D-STO-7, bounded recovery time.** A checkpoint is triggered by the bytes written since the last snapshot, not only
  by dead space, so restart work is bounded by a declared function of the live data. Check: DG + ME. Target 0.4. P2.
  Deps: —. Status: gap (durable-proof.md 6.6 triggers on dead space).
- **D-STO-8, integrity at rest.** A scrub re-reads every live frame within a declared period and verifies its hash; an
  instance's state record is verified before the instance runs; a failure is a breach naming its instance. Check: FI
  (bit flips in old segments). Target 0.4. P1. Deps: —. Status: designed at recovery only (durable-proof.md 6.3,
  6.5: SHA-256 per frame).
- **D-STO-9, backup and restore.** A backup is a log prefix that recovery accepts; restoring it yields the reference
  model after that prefix, one consistent cut of every instance; restore is exercised by the test suite; a restore of
  some instances to an older state than the rest is refused unless the whole system restores to one cut. Check: WP +
  CT + FI (crash during backup). Target 0.4. P0. Deps: D-STO-1. Status: gap.
- **D-STO-10, amnesia is detected.** The store carries a durable identity and an incarnation counter, mirrored outside
  the data directory (the lock directory's generations are a candidate); a wiped, replaced or older store is refused
  by name instead of re-accepting ids it already answered. Check: FI (wipe the data directory, restore an older copy)
  + WP. Target 0.2 (identity), 0.4 (incarnation). P1. Deps: D-FEN-1. Status: gap.

### 1.2 Encoding, schemas and evolution (D-EVO)

- **D-EVO-1, program identity in stored state.** Every persisted artefact (state record, commit record, outbox entry,
  `dedup` record, trace log) carries, or is bound through `OPEN` to, the program hash, the VIZ version and the
  state-schema version that wrote it; a restart with another identity refuses by name before it acts on any instance.
  Check: MON + CT. Target 0.2. P0. Deps: —. Status: gap (finding F3).
- **D-EVO-2, proven state migration.** A declared migration `m` from the states of program `P` to those of `P'` is
  accepted only if, for every reachable state `s` of `P` at a quiet point, `m(s)` is reachable in `P'` or satisfies the
  certified inductive invariant of `P'`'s proof; `viz check` explores `P'` from `m(Reach(P))`. The restart applies it
  per instance in one commit, and every observable behavior is "P until the switch, then P' from m(s)". Check: ES/SY +
  WP. Target 1.0 (designed in 0.4). P0. Deps: D-EVO-1, D-INT-1. Status: gap.
- **D-EVO-3, contract compatibility is protocol refinement.** `viz compat old new` returns `backward`, `forward`,
  `full` or `breaking` with a witness, as versioned JSON with stable codes. It checks the fields (an added field has a
  default in its type that the environment already sends; a removed one had one; ranges: narrowing is forward-safe,
  widening backward-safe, and the old reader's refusal of new values is part of the check; renames only with an alias;
  retired field identities reserved forever across the lineage) and the protocol (simulation between the contracts'
  automata in both directions, since adding a message or a protocol state breaks an old peer with compatible fields).
  Check: ES/SY + DG. Target 1.0. P0. Deps: —. Status: gap.
- **D-EVO-4, mixed versions and rolling upgrades.** A property proved for a system holds for every mix of versions
  the deployment plan allows: peers of versions `v` and `v+1` are checked as a product; the deployment order is
  declared per edge and monitored (a peer whose contract hash is newer than the order allows is a breach); a follower
  on a newer version applies an older leader's log; canary and rollback by routing entities are safe under the same
  check. Check: ES (N8 product) + CT + MON. Target 1.0. P0. Deps: D-EVO-3, D-EVO-5. Status: gap.
- **D-EVO-5, contract identity on the wire.** Every request carries the contract hash, separate from the `/v0/`
  adapter version; an unknown or incompatible hash is a named refusal, distinct from a malformed body (today a 400
  from `BadMessage` in http.ts, which refusal-policy.md R8 calls "never" under E1, while during an upgrade it is the
  normal case). Check: CT. Target 0.4 (binary transport), 1.0 (HTTP). P1. Deps: D-EVO-3 for 1.0 (in 0.4 every hash
  but the receiver's own contract's is refused by name, as D-EVO-1 refuses another program's store). Status: gap.
- **D-EVO-6, codecs round-trip and are total.** For every declared type `T` and value `v`: `decode(encode(v)) = v`,
  `encode` is injective, `decode` is total (a value of `T` or a named refusal, never a throw); for each of the three
  encodings (trace text, wire JSON, store canonical JSON), against one normative JSON profile with duplicate keys
  refused. Check: WP + CT (corpus of edge texts; a second, independent parser). Target 0.2 (store and HTTP), 1.0
  (all). P0. Deps: —. Status: designed in part (canonical JSON, durable-proof.md 6.3; exact integers, spec).
- **D-EVO-7, decoding is data only.** No input can change any object but the fresh result: hostile keys
  (`__proto__`, `constructor`, inherited names) are refused or harmless. The decoder in `serveHttp` lists keys with
  `Object.keys` but tests presence with `in`, which consults the prototype chain. Check: CT + fuzzing. Target 0.2.
  P1. Deps: —. Status: gap (to be tested).
- **D-EVO-8, stable field identity.** Reordering field declarations never changes the meaning of an encoded value:
  the runtime API's positional values (`receive(entity, port, msg, values)`) are bound by name or tag, or the
  compatibility check treats a reorder as breaking. Check: DG + CT. Target 1.0. P1. Deps: D-EVO-3. Status: gap.
- **D-EVO-9, exact integers on every wire.** Every wire integer has a declared width and sign; no value is accepted
  that the model cannot represent exactly; the 64-bit offsets and ids of the 0.4 wire protocols never pass through a
  double. Check: WP + CT (2^31, 2^32, 2^53, 2^63, 2^64). Target 0.4. P1. Deps: —. Status: designed for HTTP (spec,
  "Exact integers").
- **D-EVO-10, old artefacts readable or refused.** The trace checker of version `N` checks logs of the versions it
  declares or refuses the others by name; a `dedup` reply recorded under contract `v1` is replayed in `v1` form to a
  `v1` client, or invalidated at migration with a named refusal. Check: CT (a retry across an upgrade). Target 1.0.
  P1. Deps: D-EVO-1. Status: gap.
- **D-EVO-11, no silent loss of unknown content.** A component or native broker that forwards a message keeps an
  opaque remainder it does not understand, proved to round-trip, or the compatibility check marks the flow lossy;
  compatibility is checked over every version still inside a log's retention window, not only adjacent ones. Check:
  WP + CT. Target 1.0. P1. Deps: D-EVO-3. Status: gap.
- **D-EVO-12, wire-protocol versions are part of the subset.** Each wire adapter (N9) names the protocol versions in
  its subset and proves the version negotiation: a client asking for an unsupported version gets the protocol's own
  refusal. Check: CT. Target 0.4. P1. Deps: N9. Status: gap (N9 proposed, roadmap 0.4).

### 1.3 Data integrity and state invariants (D-INT)

- **D-INT-1, state invariants.** A property form over the variables and collections of one instance, checked on every
  reachable state, and the `Bad` predicate of 0.3's certificates (`Inv ⇒ ¬Bad`). Today the properties are about
  events, and the checks on a state are obligation, deadlock and goals only (spec, "Checks on a state"). Check: ES +
  SY. Target 0.3. P0. Deps: —. Status: gap.
- **D-INT-2, referential integrity inside an instance.** For a declared reference `m.f -> n`, in every reachable state
  every entry's `f` is none or a key present in `n`; a removal while referenced is a violation, or cascades if
  declared. Check: ES + SY. Target 0.3. P0. Deps: D-INT-1. Status: gap.
- **D-INT-3, uniqueness by keying.** Theorem: two creations of one instance key are serialized, the first creates and
  the second sees it (routing, one executor, the version check with `expect = 0`); a keyed claim component never
  grants two live claims of one key. The guide states the rule "key the instance by the value whose constraint you
  enforce", and the checker warns when a uniqueness property ranges over a field that is not the key. Check: WP + ES
  + CT (racing creations, two executors). Target 0.2 (theorem, guide), 1.0 (multi-executor backends). P0. Deps:
  D-TX-2. Status: designed (the mechanism; durable-proof.md 2.3, 3.1); the theorem is not written.
- **D-INT-4, invariants across instances.** Every declared invariant over several instances is either proved (an owner
  instance keyed by the invariant's scope, or composition) or reported as not verified: `viz check` never calls such
  a program proved. The owner rule is documented as the correctness pattern (not only as the workaround that
  limitations.md "No properties across instances" gives), and a lint warns on a handler that changes state on a
  premise received from another instance. Check: ES + WP (a composition theory beyond N8's key-preserving pipelines).
  Target 0.4 (rule, lint, refusal), 1.0 (theory). P0. Deps: N8, D-E2E-2. Status: gap (D9; n8-composition.md Q1
  keeps properties across keys out of 0.4).
- **D-INT-5, derived values inside an instance.** A field declared as derived (a count, a total, a flag defined by a
  predicate) always equals its definition; a handler cannot leave it stale. Check: ES. Target 1.0. P1. Deps: D-INT-1.
  Status: gap.
- **D-INT-6, composite keys and children.** Maps keyed by tuples, with the canonical form and renaming exact (same
  futures); children of an instance stored as separate records with the step still one commit. Check: WP + CT
  (differential against the concrete explorer). Target 1.0. P1. Deps: D-STO-1. Status: gap.
- **D-INT-7, counters never wrap.** Versions, commit counters, generations and offsets refuse to commit before they
  leave the exact range. Check: WP + CT at the bound. Target 0.2. P2. Deps: —. Status: designed for program integers
  (spec, "Exact integers"); gap for the runtime's own counters.
- **D-INT-8, order never leaks.** Iteration order is not promised (spec, "Order"), and no output exposes one: declared
  reads, traces and listings return collections in a canonical order, or a shuffling runtime tests that clients do
  not depend on it; key order is never visible to a handler. Check: DG + CT. Target 0.2 (reads), 1.0. P1. Deps: PO13.
  Status: gap.
- **D-INT-9, references that outlive their target.** An opaque id held by another instance may denote a new
  conversation after its key was forgotten and reused (limitations.md, "A reply is matched to its conversation by key
  only"). In a `system`, a reference to another instance either carries an exchange id or a generation, or the
  verdict names the reuse as not covered. Check: ES (N8). Target 1.0. P1. Deps: N8. Status: gap.
- **D-INT-10, bounded violation with compensation.** A property form "a violation of X is allowed if compensated by C
  within D, and at most N are outstanding", reducible to `respond` and amounts; a multi-step protocol over several
  instances either completes or is fully compensated. Check: ES with time. Target 1.0. P1. Deps: D-SYS-5. Status: gap.

### 1.4 Transactions and isolation (D-TX)

- **D-TX-1, the single-instance transaction.** Every step commits its whole transaction or leaves no record and no
  effect. The docs define two terms and tie each to its theorem: step atomicity (no interleaving inside a handler:
  PO17, L0) and commit atomicity (all or nothing, durable: SA1, D-STO-1); multi-instance work is a protocol of
  messages, verified by the checker, not isolated by the store. Check: WP (PO1) + FI (G1, G2). Target 0.2. P0. Deps:
  D-STO-1. Status: proved (durable-proof.md Theorems 1 and 2, reviewed, milestone M1; L0 in durable-l0.md, with C4f named; OP-6
  closed by fencing, durable-op6.md).
- **D-TX-2, serializability by structure.** Theorem: the committed steps of all instances are equivalent to a serial
  order consistent with each instance's commit order and with message causality; corollary, stated anomaly by anomaly:
  no dirty read, dirty write, lost update, read skew, write skew or phantom among instance states. Premises named:
  instances share nothing, one executor or the version check, externals are predicates. Check: WP + BC (a
  multi-instance explorer). Target 0.2 (statement), 0.4 (with batching). P0. Deps: D-TX-1. Status: gap (implicit in
  the cutoff).
- **D-TX-3, no isolation level by name.** VIZ defines each guarantee by the anomalies it excludes. A backend other than
  VIZ's engine is accepted only after an anomaly suite on its own primitives (dirty write, lost update, read skew,
  write skew), and its version check is one conditional write evaluated against the latest committed version, never
  a check in a snapshot followed by a write. SA4 is monitored on such a backend, not assumed. Check: CT (history
  checking). Target 1.0 (PostgreSQL, O1). P1. Deps: —. Status: gap (durable-proof.md 1.3 calls SA4 "a
  repeatable-read transaction for PostgreSQL").
- **D-TX-4, multi-instance commit.** A commit of several instances' transactions is all or nothing, with every version
  check honored; PO2's chain detects a commit that landed in part on any instance involved; PO1 holds with the step
  relation lifted to a batch on several instances; exclusive windows are taken in a global key order; the commit
  order is strictly serializable. Required before the colocated consume-transform-produce claim (log L3). Check: WP +
  FI (the commit split at every record and instance). Target 0.4. P0. Deps: D-TX-2, D-STO-1. Status: gap (finding
  F10).
- **D-TX-5, parallel and batched execution.** Steps of distinct instances run concurrently or committed as one group
  give an observation equal to some serial order of the same steps (N3). Check: WP + CT (parallel against serial) +
  FI. Target 0.4. P0. Deps: D-TX-2, D-STO-2. Status: designed (N3, roadmap 0.4).
- **D-TX-6, no waiting while holding a window.** The runtime never waits while holding an instance's exclusive window
  (the reentrant refusal, `runtime.reentrant_delivery`, is a no-wait lock), so it has no deadlock of its own; a
  multi-instance commit keeps the rule by key order; a cyclic wait across components is reported as not covered,
  never as proved. Check: DG + WP. Target 0.2. P1. Deps: —. Status: designed (spec, "Running a component";
  n8-composition.md Q4).
- **D-TX-7, conflicts on a shared backend re-run.** On a backend with several executors, a `conflict` makes the
  executor re-read and re-run the step; the aborted attempt has no effect, and its externals are asked again. Check:
  WP + FI (two executors). Target 1.0. P1. Deps: D-TX-3. Status: designed in part (P5 holds with any number of
  executors, durable-p5.md).
- **D-TX-8, consistent multi-instance reads.** A declared read of several instances is served from one log prefix (a
  consistent cut, cheap with one log), or is documented as not mutually consistent, with an in-flight term in any
  property over it. Check: WP + CT. Target 0.4. P1. Deps: D-STO-1. Status: gap.
- **D-TX-9, validated cross-instance premises (research).** A handler may declare that its decision depends on a
  version of another instance, and the commit is refused if that version is stale; proved serializable for declared
  dependencies. The alternative is the owner rule only (D-INT-4), said plainly. Check: WP + BC. Target 1.0. P2. Deps:
  D-TX-4. Status: gap.

### 1.5 Faults, time and clocks (D-FT)

- **D-FT-1, an unknown outcome is not a loss.** A send whose outcome is not known (a timeout, a reset after the request
  was written, a 5xx after the peer may have committed) is never settled as "not taken": it is retried under the same
  id until a definite answer, and when the sender gives up, the model's image is "still in flight: taken later, or
  lost within the budget". A 409 or 429 is settled as a refusal the sender's model has, not as "taken" (refusal-policy
  RP-F6). L0's E2 is restated accordingly. Check: WP (L0 restated) + FI (replies dropped; requests delayed past the
  sender's timeout, then delivered) + CT. Target 0.2 (item 1's gate). P0. Deps: —. Status: gap (finding F1).
- **D-FT-2, retries make only copies.** Every resend carries the original message id, so a double arrival is a copy
  that `dedup` and EA4 absorb. Check: CT + FI. Target 0.2. P0. Deps: —. Status: designed (http.ts `send` sets
  `Message-Id` and `Idempotency-Key` to the message's id).
- **D-FT-3, two clocks.** Model time advances on a monotonic source within a run; across a restart it resumes at the
  larger of the persisted high-water mark and the wall reading; the wall clock serves dates only. A backward step of
  the wall clock is a reported breach, not a refused step; a forward jump is bounded by the lag monitor. Every time
  limit of the native services (`~Expired`, cache limits, leases, retention) uses the same rule. Timers still fire
  within the monitored lag after a restart (PO11's A1). Check: WP + FI (clock jumps both ways, mid-step and across a
  restart) + CT. Target 0.2 (item 1), 0.4 (services). P0. Deps: —. Status: gap (finding F4).
- **D-FT-4, a declared skew for peers' instants.** A `skew S` declaration: an instant a peer sends is accepted only if
  it is inside its window for every clock within `S`; a `wait` policy keyed on a peer's instant has a declared bound,
  then falls back to `reject` or `park`. Check: WP + ES + MON. Target 0.3. P1. Deps: refusal policy. Status: gap
  (refusal-policy.md Q12 leaves the bound for after 0.2).
- **D-FT-5, one clock per node.** N8's system model has one clock for the whole system (n8-composition.md 1.2). That
  is exact for colocated components and is stated as such; before any multi-node claim, each node has its own clock
  with a declared skew and drift, a property proved with one shared clock is re-proved under per-node clocks or
  flagged, and an instance moved to another node keeps a monotone time floor (its last committed instant). Check: WP +
  ES. Target 0.4 (restriction stated), 0.5 (per-node clocks). P0. Deps: D-FT-3. Status: gap (finding F9).
- **D-FT-6, no order from physical time.** No VIZ service orders events, resolves a conflict, compacts "last value per
  key" or prunes `dedup` records by a wall-clock reading; orders come from versions, offsets and epochs, which are
  distinct types from ids and nonces in the code; a lint flags a user handler that keeps "the latest" value by a
  date. Check: DG + lint. Target 0.4. P0. Deps: —. Status: designed (durable-proof.md orders commits by parent links
  and versions; commit ids are unique, not ordered).
- **D-FT-7, partitions as a fault form.** A `partition` fault in a `system`: a set of links dropping or holding every
  message for a while, which small `loss N` budgets cannot express. Check: ES. Target 0.4. P1. Deps: N8. Status: gap.
- **D-FT-8, a pause is a delay.** A pause of the process of any length at any point of a step (or of the publisher, or
  of the restart) is, given fencing with holds (D-FEN-1, D-FEN-2), equivalent to a delay in the model; the runtime
  records the monotonic time each effect leaves, and the effect's lag is monitored. Check: WP + FI (stop and resume at
  every crash point of durable-proof.md 3.8, with and without a takeover meanwhile). Target 0.2. P0. Deps: D-FEN-1,
  D-FEN-2. Status: gap (the gates
  inject crashes, not pauses).
- **D-FT-9, integrity on the wire.** The 0.4 binary transport carries a checksum per frame; a mismatch is a discard
  and a breach counter, never a delivery. Check: FI (bit flips) + CT. Target 0.4. P1. Deps: N6. Status: gap.
- **D-FT-10, network budgets monitored at runtime.** Copies and losses are counted per instance and port against the
  declared budgets. For losses the sender keeps two counts: `L`, the requests known not taken (never written, settled
  to `onLost`), and `U`, the unknown outcomes it gave up on (D-FT-1) that nothing has resolved since; a later answer
  to the same id (taken, a copy, or a refusal) removes one from `U`, and a held unit (durable-op6.md, R4) is still in
  flight and in neither count. The monitor never assumes that the peer did not take an unknown request, and reports a
  **breach** only when no run within the budgets explains the observations: when `L` exceeds `loss` (an unknown alone
  never forces one, since a run in which it is taken later explains it, and the network has no delivery bound, D10).
  When `L + U` exceeds `loss`, some run that explains the observations may need more losses than the budget allows:
  the monitor reports the budget **unconfirmed**, and every verdict that depends on `loss` is reported as unconfirmed,
  not "safe within budget", until enough unknowns are resolved. Until N7
  closes, every verdict that depends on a budget says so. Check: MON + CT. Target 0.2 (losses), 0.4 (N7). P1. Deps:
  D-FT-1. Status: built for `L` in 0.2 (M6d, item2-proof.md 4.8): the breach `message_lost`. Copies are monitored under
  Theorem 1' only. `U` is not kept and "unconfirmed" is not reported: in 0.2 only `serveHttp` gives up an unknown
  outcome, as it closes, and `onLost` and the trace say so. Open: one rule for a port with `loss` and `dup` (4.8).

### 1.6 Fencing, leases and locks (D-FEN)

- **D-FEN-1, generation fencing in the store.** Every `COMMIT` and `OPEN` frame carries the writer's lock generation
  `g` (the generation of `LOCK-g`, unique by exclusive link and increasing by construction, durable-proof.md 7);
  recovery and every check reject a commit of a lower generation once a higher one is in the log; a restart never
  releases records (marks them `acknowledged` or `settled`) of a run it cannot fence. OP-6 is closed as "effects are
  fenced", not "death is proved". Check: WP + ES (a model with pauses and takeovers) + FI. Target 0.2. P0. Deps: —.
  Status: gap (finding F2).
- **D-FEN-2, fencing of effects, end to end.** Every hand-off and acknowledgement carries (store, generation); every
  VIZ receiver and native service keeps the highest generation taken per sending store and rejects lower ones. That
  check refuses a stale effect only once the receiver has taken the higher generation: a delayed effect of generation
  1 that reaches a receiver which has not yet seen generation 2 is taken. Holds make that sufficient for P4: the run
  of generation 2 fences the store before any read, and its first commit holds every record a lower run may still
  act on, releasing none until its receiver has shown that it refuses the lower generations; until then a late effect
  of the lower run and the new run's hand-off of the same record carry one id, so one of them is a copy (durable-op6.md,
  R3 to R5, the design of this entry and of D-FEN-1). The windows these leave are W-ext and W-peer of that document:
  a receiver outside VIZ that cannot be fenced (an HTTP client that sends no generation, a peer that does not honor
  it, EF) may take a late effect. They are closed for naming by tombstones (durable-op6.md section 6, R6, the owner's
  decision O5): the newer run leaves a tombstone of each such record, which outlives the record, which every breach
  names, and which only the stop records of the runs that may still act on it lift, with no bound on time. For a peer
  outside VIZ, the fence itself stays a named assumption (EF), which Theorem 1' still needs with several executors.
  Check: WP + ES + FI + MON. Target 0.2 (VIZ to VIZ over HTTP), 0.4 (binary transport, services).
  P0. Deps: D-FEN-1. Status: gap.
- **D-FEN-3, a proved lock and lease component.** The standard library's lock grants a strictly increasing token per
  grant (the instance version or a grant epoch); mutual exclusion holds for valid tokens, not for holders; expiry is
  safe because every protected VIZ resource checks the token; the guide says a resource outside VIZ must check it. A
  cyclic wait among lock instances is reported as not covered. Check: ES (safety) + D-SYS-5 (liveness) + FI. Target
  0.4. P0. Deps: D-FEN-2, D-FT-3. Status: gap (roadmap 0.4 lists locks among the uses that become instance state).
- **D-FEN-4, no check-then-act on time across an effect.** A handler cannot condition an effect on its own lease's
  validity without carrying the token to the resource; a lint and a semantic rule. Check: DG + ES. Target 0.4. P1.
  Deps: D-FEN-3. Status: gap.
- **D-FEN-5, one writer per log partition under takeover.** At most one writer's appends are accepted per generation
  (the log's L7, stated with fencing rather than with a single process). Check: ES + FI. Target 0.4. P0. Deps:
  D-FEN-1. Status: designed (L7, roadmap 0.4), without fencing.

### 1.7 Replication (D-REP)

The scope these entries assume, subject to Q1: the runtime implements one scheme, a single leader per group with a
replicated, consensus-ordered log and failover fenced by epoch (durability class D3). Other schemes are library
models a user's component can be checked against, not infrastructure VIZ runs (D-REP-8, section 2).

- **D-REP-1, replication refines the single node.** The replicated runtime refines the single-node durable runtime:
  followers apply prefixes of the leader's log, and every 0.4 obligation (Q, L, C, N) carries over unchanged. Check:
  WP + ES + FI. Target 0.5. P0. Deps: D-CON-6, D-DER-1. Status: gap.
- **D-REP-2, acknowledged means quorum-durable.** An input is acknowledged and an outbox effect is handed off only
  after its commit is durable on a quorum that every future leader intersects. Quorum intersection does not make a
  disk honor `fsync`: the theorem rests on **SA3r** (assumed, named), SA3 for each replica: each replica's store
  returns what it accepted and honors `fsync`. Given SA3r, SA3 for the group becomes a theorem in D3, for the loss
  of the disks of fewer than a quorum of replicas (a disk that breaks SA3r counts as lost); the loss of a quorum's
  disks stays outside it, named. Check: WP + ES + FI (kills and partitions). Target 0.5. P0. Deps: D-CON-6. Status: gap.
- **D-REP-3, an asynchronous backup is honest.** If the 0.4 log-shipping backup ships: after a failover to it, the
  state is a prefix of the primary's committed chain, the missing suffix's acknowledged commits and effects are
  reported, and it is never promoted without that report. Check: WP + ES (primary, shipper, backup, with crashes).
  Target 0.4 (if shipped). P0. Deps: D-STO-9. Status: gap (finding F12).
- **D-REP-4, snapshots and catch-up.** A follower seeded from a snapshot at position `n` plus the log from `n` reaches
  the state of the whole log (D-DER-6); its position and state commit atomically; compaction keeps what the slowest
  follower needs. Check: WP + FI (crash points). Target 0.5. P0. Deps: D-DER-6, D-STO-4. Status: gap.
- **D-REP-5, fenced failover.** One leader per epoch; every replica rejects appends of a lower epoch; failover is an
  ownership transfer (D-PAR-3). The generation of D-FEN-1 is the epoch, so its place in the record format is fixed in
  0.2. Check: ES (pauses, partitions) + FI. Target 0.5. P0. Deps: D-FEN-1, D-CON-6. Status: gap.
- **D-REP-6, read levels and session guarantees.** Every read path of the runtime and the native services is
  classified in its contract (linearizable, read-your-writes, monotonic, bounded staleness, eventual), separately
  from isolation; a session token is a log position; read-your-writes and monotonic reads are proved. PO13's
  "linearizability of a read with respect to steps" is stated as a single-node guarantee now, so that follower reads
  later do not weaken a promise silently. Check: WP + ES + D-CON-1. Target 0.4 (classification), 0.5 (proofs). P0.
  Deps: D-CON-1. Status: gap.
- **D-REP-7, divergence and lag monitored.** Replicas compare their hash chains (the manifest's `hprev` and state
  hashes) and never apply a damaged entry; replication lag is monitored, and a bounded-staleness read level is
  enforced by a breach. Point-in-time restore stays available, since a valid but wrong commit is copied everywhere.
  Check: MON + FI. Target 0.5. P1. Deps: D-REP-1, D-STO-9. Status: gap.
- **D-REP-8, library models of other replication schemes.** Checked models of a multi-writer store, a quorum store
  with and without read repair, a last-writer-wins register (which loses writes, so the checker shows the
  counterexample), version vectors and a small set of convergent data types whose merge is proved commutative,
  associative and idempotent. Check: ES + WP. Target 1.0. P1 (P2 for convergent types). Deps: D-SYS-5. Status: gap.

### 1.8 Partitioning and placement (D-PAR)

- **D-PAR-1, one live owner per instance.** At most one live owner per instance per epoch across machines; an instance
  is created only at its owner (two routers with different views must not each create one: each twin satisfies its
  properties and the checker sees nothing, while the spec's routing, one instance per entity, is broken below the
  model). Check: ES + MON. Target 1.0. P0. Deps: D-FEN-2, D-CON-10. Status: gap (one node: `Runtime.exclusive`, the
  lock files of durable-proof.md 7).
- **D-PAR-2, placement transparency.** Any placement and any routing topology refines the one-process model: a
  non-owner never executes a step, a forward keeps ids and keys, and a copy that finds no record after a move is a
  reported breach, as after a restart. Correctness of a multi-machine deployment of `per` components reduces to
  D-PAR-1 and D-PAR-3 by the cutoff. Check: WP + CT + ES. Target 1.0. P0. Deps: D-PAR-1. Status: gap.
- **D-PAR-3, a move is a crash and a restart.** Moving an instance is a crash at the old owner and a restart at the
  new one over the same records, so Theorem 1 applies: everything an instance needs (state, commit records within the
  horizon, outbox, armed timers, `dedup` records) stays keyed by instance; the cut-over is fenced; the order of each
  key is kept; the time floor of D-FT-5 moves with it. Check: WP + ES + FI. Target 1.0. P0. Deps: D-PAR-1, D-FT-5,
  D-STO-3. Status: gap.
- **D-PAR-4, co-placement for colocated transactions.** The consumer instance and the input and output log pieces of
  one key map to one owner and one store, checked as a deployment rule, or the configuration is refused with a code;
  otherwise the colocated transaction is a cross-machine one, which VIZ does not offer. Check: DG + WP. Target 0.4
  (rule), 1.0 (multi-machine). P0. Deps: D-TX-4. Status: gap.
- **D-PAR-5, a portable partition function.** Placement is a function specified over the canonical encoding of the
  key, with published test vectors, recorded with the piece count in deployment metadata, so that two runtimes or two
  versions route a key alike. Check: CT + DG. Target 1.0 (0.4 for the wire adapters' default). P0. Deps: D-EVO-6.
  Status: gap.
- **D-PAR-6, per-key order across reconfiguration.** A log piece is never split in place; any reconfiguration drains
  a key before it moves (a barrier per key), so a key's messages are never in two pieces at once. Check: ES + WP.
  Target 1.0. P1. Deps: D-PAR-3. Status: gap.
- **D-PAR-7, gathers are never silently partial.** A read over several pieces covers every piece of one epoch, or says
  which are missing (as `~Truncated` does for retention). Check: ES. Target 1.0. P1. Deps: D-PAR-1. Status: gap.
- **D-PAR-8, hot keys split with a proof.** One message at a time per instance makes a hot key a throughput ceiling.
  A split aggregate for commutative state is a library pattern: the combiner's laws are a symbolic query, and the
  split pipeline is proved to refine the unsplit component. The guide says that the one-component map of D9's
  workaround is for checking, not for scale. Check: SY + WP. Target 1.0. P1. Deps: N8, D-DER-9. Status: gap.
- **D-PAR-9, rebalancing by plan.** Rebalancing follows explicit, versioned plans committed by an operator by default;
  an automatic policy is declared, and its detector is free in the model (D-SYS-3). Check: DG + ES. Target 1.0. P1.
  Deps: D-PAR-3. Status: gap.

### 1.9 Consistency, ordering and consensus (D-CON)

- **D-CON-1, linearizable per key, with a history checker.** For every history of invocations and responses on one
  instance (any interleaving of clients, crashes, restarts, copies within budget, replays of the `Idempotency-Key`
  cache) there is a linearization consistent with real time; a read never returns an older committed version than
  one already observed. A `viz` history checker, with the component itself as the sequential specification, returns a
  linearization or a minimal counterexample, and gates every "linearizable" claim (the roadmap claims it for instance
  state and the cache, C1). Check: WP + CT (history checker, itself differential-tested). Target 0.2 (instance state),
  0.4 (cache), 0.5 (replicated). P0. Deps: D-STO-2. Status: gap (finding F13).
- **D-CON-2, locality.** Per-key linearizability composes across instances for single-key operations; an operation on
  several keys is refused or goes through a declared mechanism (D-TX-4, a sequencer). Check: WP + type rule. Target
  0.4. P1. Deps: D-CON-1. Status: gap.
- **D-CON-3, races across channels.** For every pair of links in a `system`, a message on the second is causally after
  the effect it depends on becoming visible (publish after commit, one store), or the receiver tolerates its absence.
  N8 gains an external store with visibility lag, so that "write the data, then send a pointer on a queue" and dual
  writes to two stores can be stated and their races found; both are corpus examples. Check: ES (N8). Target 0.4.
  P0. Deps: N8. Status: gap.
- **D-CON-4, causality.** The trace checker computes happens-before; a property can state causal delivery; a causal
  delivery mode, if offered, is proved. The spec's "What reordering changes" is stated of one queue,
  not of messages that travel by different paths. Check: ES + WP. Target 0.4 (property), 1.0 (mode). P1. Deps:
  N8. Status: gap.
- **D-CON-5, ordering scope declared.** Each native service's contract states its ordering scope (per queue, per group
  key, per partition) and its consistency model as fields; a property that needs an order beyond the scope is refused
  by the checker unless the system declares a sequencer. Check: type rule + N8. Target 0.4. P1. Deps: N8. Status: gap.
- **D-CON-6, consensus safety.** For the replicated log, in every run with any number of crashes, losses, copies,
  reorderings and pauses: agreement, integrity and validity; one leader per epoch; quorum intersection, also across a
  configuration change; log matching and state-machine safety; every externally visible decision references a
  committed log position. Method: the protocol written as a VIZ program; explicit check for 3 and 5 replicas; for
  each fixed size, an IC3 certificate; for every size, a written parameterized proof whose invariant generalizes the
  certified one, or a cutoff theorem for quorum protocols (the per-instance cutoff does not apply: replicas share one
  history). Check: ES + SY + WP. Target 0.5. P0. Deps: D-SYS-3, D-FT-5. Status: gap (roadmap: Raft as a VIZ program
  is 0.5's research).
- **D-CON-7, consensus liveness, conditionally.** Progress for clients connected to a majority that is internally
  connected, after a stabilization premise; never claimed without it; a single flaky link does not stop progress
  (bounded check). Check: ES/SY with fairness. Target 0.5. P0. Deps: D-SYS-5, D-CON-6. Status: gap.
- **D-CON-8, the replicated log is total order broadcast.** Prefix agreement between replicas, validity, no duplicate;
  the derivation from per-slot agreement is a written lemma; the single-node 0.4 log satisfies it trivially (one
  sequencer). Check: WP + ES. Target 0.4 (single node), 0.5. P0. Deps: D-CON-6. Status: designed for 0.4 (L1).
- **D-CON-9, one agreement mechanism.** Every lock, lease, uniqueness service, membership view, leader election and
  atomic commit in the stack is built on the one consensus mechanism of D-CON-6; `per` instances, unbounded in
  number, are hosted on a small voter set, and the cutoff (instances) composes with the consensus proof (voters).
  Check: DG (review gate) + WP. Target 1.0. P0. Deps: D-CON-6. Status: gap.
- **D-CON-10, membership and work allocation.** Nodes act only on views from the agreed sequence of views; an evicted
  node's effects are fenced by view number; a partition of work (a log piece, an instance range) has at most one
  effective owner per generation and is eventually owned while a member lives. Check: ES + FI. Target 0.4 (consumer
  groups on one node), 1.0. P1. Deps: D-CON-9, D-FEN-2. Status: designed for 0.4's group coordinator (roadmap), gap
  across nodes.
- **D-CON-11, reconfiguration.** Adding or removing a voter keeps every two deciding quorums intersecting during the
  change (one change at a time, or joint configurations). Check: ES + SY. Target 1.0, or out of scope (Q11). P1.
  Deps: D-CON-6. Status: gap.
- **D-CON-12, no atomic commit across systems.** Native services and user components in one store never need a
  coordinator across systems; any effect on another system is an outbox message to an idempotent receiver (Theorem
  1, EA4); VIZ never takes part in an external two-phase commit, and a wire adapter refuses such requests (N9).
  Check: DG + CT (N9 refusals). Target 0.4. P0. Deps: D-TX-4. Status: designed (roadmap 0.4: colocated mode, wire
  compatibility "outside the subset").

### 1.10 Messaging, logs and streams (D-MSG)

- **D-MSG-1, the native services refine their contracts.** Every trace a native service produces on a port is one the
  user's component was checked against (N5), so the spec's "an assumption, which no proof covers" for brokers goes.
  Check: WP + CT (differential both ways). Target 0.4. P0. Deps: D-MSG-2, D-MSG-3. Status: designed (N5).
- **D-MSG-2, the queue.** Q1 to Q8 of the roadmap: no loss after confirm; at-least-once, and no delivery after `Ack`
  but a copy in flight (a lost `Ack` followed by a redelivery is a copy); dead-lettering exactly at the limit, once;
  backpressure instead of a silent drop; FIFO per group key up to redelivery; a prefetch window; time limits;
  exactly-once enqueue with producer ids. Check: ES (N1) + FI. Target 0.4. P0. Deps: D-FT-3. Status: designed.
- **D-MSG-3, the log.** L1 to L7: dense offsets that never change and reads that are prefixes; cumulative commit;
  atomic consume-transform-produce when colocated (D-TX-4); retention visible as `~Truncated`, never a silent skip;
  compaction that keeps the last value per key, with deletions kept until every reader is past them; one writer per
  partition (D-FEN-5). Check: ES + WP + FI. Target 0.4. P0. Deps: D-TX-4, D-FEN-5, D-STO-4. Status: designed.
- **D-MSG-4, a log is not a queue in the model.** The spec's broker table maps a partitioned log to "`order fifo` per
  partition key, `redeliver`"; but `redeliver` is a per-message freedom ended by `Ack`, while a log consumer's recovery
  rewinds every message after the committed offset, across keys, including handled ones. The row is marked as an
  approximation now; 0.4 adds `rewind` and ordered delivery across conversations, and a `system` refuses `Deliver` for
  a log. Check: DG + ES. Target 0.2 (doc), 0.4 (forms). P0. Deps: —. Status: designed (roadmap 0.4 "New language
  forms"); gap in the spec's text.
- **D-MSG-5, a declared overload policy per port.** For every port, the runtime's behavior at capacity is exactly one
  of reject, wait, park or backpressure, declared and visible; never a silent drop. Check: ES + CT. Target 0.2
  (refusal policy), 0.4 (services). P0. Deps: —. Status: designed (refusal-policy.md, `reject`, `wait`, `park`).
- **D-MSG-6, event ports never refuse silently.** On a port that consumes a log of facts, a refusal drops a fact: every
  refusal cause there maps to `park` (visible) or to `wait` with a stall check, and `reject` is a type error. Check:
  type rule + ES. Target 0.4. P1. Deps: D-MSG-5. Status: gap (refusal-policy.md RP-F1, RP-F7).
- **D-MSG-7, no silent stall.** A head that cannot be processed (a poison message, a `wait` that never ends) is parked
  or dead-lettered with a visible event, or the stall check reports it; `wait` cannot block a queue forever. Check:
  ES. Target 0.2 (dates, capacity), 0.4 (logs). P1. Deps: D-MSG-5, D-SYS-5. Status: gap (refusal-policy.md Q12).
- **D-MSG-8, consumers are isolated.** What a group receives does not depend on the progress, crash or removal of
  another group; a group's lag is a breach before it reaches the retention; an abandoned subscription is bounded or
  expires. Check: ES + MON. Target 0.4. P1. Deps: D-MSG-3. Status: gap.
- **D-MSG-9, group assignment.** At every instant a partition or message is assigned to at most one live member of a
  group per generation, commits of offsets and outputs are fenced, and a rebalance loses nothing and adds only copies.
  Check: ES + FI. Target 0.4. P0. Deps: D-FEN-2. Status: designed (the group coordinator, roadmap 0.4), without
  fencing.
- **D-MSG-10, horizons in one invariant.** The `dedup` horizon covers the redelivery and rewind window, the log's
  retention covers the largest allowed consumer lag, and the response horizon covers the senders' retry window; where
  VIZ controls both ends this is a proved configuration constraint, otherwise one monitor with one breach. Check: WP
  + configuration check + MON. Target 0.4. P0. Deps: D-E2E-4. Status: designed in part (milestone M2 ties `dedup`
  retention to the redelivery horizon).
- **D-MSG-11, the outbox drains.** Every message of a committed step is eventually handed to the transport or
  reported, under the publisher's fairness premise. Check: WP. Target 0.2. P1. Deps: D-SYS-5. Status: designed (the
  publisher, durable-proof.md 3.5; liveness not claimed, 4.8).
- **D-MSG-12, the transport.** N6: correlation and copy recognition; per producer session, accepted sequence numbers
  are gapless, and a hole blocks later deliveries or is reported as a loss; credit-based flow control equal to the
  contract's window. Check: WP + ES (the protocol as a VIZ program) + FI. Target 0.4. P0. Deps: D-FT-1. Status:
  designed (N6).
- **D-MSG-13, words.** VIZ never claims exactly-once delivery: it claims at-least-once delivery, and effects applied or
  parked exactly once at a deduplicating receiver; an external call is never exactly-once, and a property counting
  external outcomes in a durable service is warned as an at-least-once claim. Check: DG (docs, verdict text) + a
  checker warning. Target 0.2. P1. Deps: —. Status: designed (n8-composition.md Q2, Q3).
- **D-MSG-14, event time.** The docs state which clock each timed form reads (the step's processing time); an
  event-time form for windows is built on timelines, which are monotone counters with a bounded regression budget (an
  event-time watermark with allowed lateness); a combined watermark is the minimum over active producers; every late
  event is either in exactly one window's output or counted as late; each window type assigns events correctly; an
  instant a device reports is untrusted data, never a clock. Check: ES + WP. Target 1.0. P1. Deps: D-FT-4. Status:
  gap.
- **D-MSG-15, joins of streams.** A windowed stream join emits each matching pair exactly once; an enrichment join
  records the table version it read; an incrementally maintained join equals the join of the two logs' prefixes; a
  rebuild reproduces the recorded interleaving or joins against versioned records. Check: ES + WP. Target 1.0. P2.
  Deps: D-DER-3. Status: gap.
- **D-MSG-16, change notifications.** A subscriber to a declared read sees every change of its value, or a version
  jump it can detect; no silent gap. Check: ES. Target 1.0. P1. Deps: PO13, D-MSG-3. Status: gap.

### 1.11 Derived data, batch and replay (D-DER)

- **D-DER-1, determinism and a complete record.** The commit record holds every nondeterministic input of its step:
  the clock reading, the values of `new`, the results of externals, timeline readings, and the order chosen for a
  `for` that does not commute; replaying a commit record against its pre-state reproduces the post-state and the
  outbox byte for byte; a follower or a replay never calls a non-pure external again. Check: WP + CT (replay of every
  commit of the crash-point runs). Target 0.2. P0. Deps: PO17. Status: designed in part (durable-proof.md 8.3: the log
  is the commit records).
- **D-DER-2, trace checking.** PO4: a log is accepted if and only if the run it records is a run of the model, and no
  effect of a step is visible before the step is logged. Check: WP + CT. Target 0.2. P0. Deps: D-DER-1. Status:
  designed (0.2-design.md PO4).
- **D-DER-3, a derived view is a fold of a log prefix.** For a declared view `V = fold(f, init, log of S)`, at every
  quiet state `V` equals the fold over the prefix of the log it consumed, that prefix is a prefix of the log, and the
  position is reported with every read of `V` (staleness visible). A view fed by one ordered stream converges; a
  handler that writes two stores directly gets a lint (the dual-write race, D-CON-3). Check: ES (N8) + CT. Target 0.4.
  P0. Deps: N8, D-MSG-3. Status: gap.
- **D-DER-4, views keyed differently from their source.** A theorem for links that change the key (`k` to `f(data)`),
  with a small cutoff, so that a global index or a per-group aggregate is proved to converge on quiet states (N8's
  Theorem 2 needs key-preserving links). Check: WP + BC. Target 1.0. P1. Deps: N8. Status: gap (n8-composition.md 10
  leaves "a key changed at a stage" to Part B, which gives safety only).
- **D-DER-5, replay is not deduplication.** A recovery replay is absorbed by `dedup`; a rebuild replay (a new view, a
  bug fix) runs in a fresh instance namespace, with a fresh `dedup` scope and a separate output, so that `dedup` does
  not answer it from stale records; `rewind` equals processing the log once. Check: ES + WP + FI. Target 0.4. P0.
  Deps: D-MSG-3. Status: gap.
- **D-DER-6, a snapshot is only an optimization.** Recovery from a snapshot at position `n` and the inputs after `n`
  gives the state that all inputs give, whatever the source (store, change log, recomputation). Check: WP + FI. Target
  0.2 (engine snapshots), 0.4 (services). P0. Deps: D-STO-1. Status: designed for the engine (durable-proof.md 6.6).
- **D-DER-7, atomic publication of a version.** Readers see version `v` or `v+1` of a dataset, whole; the engine's
  pointer switch (temporary file, `fsync`, rename, `CURRENT`, durable-proof.md 6.6) is exposed and proved once as a
  primitive, with the Windows rename assumption (6.8) named in it. Check: ES + FI. Target 0.4. P0. Deps: D-STO-1.
  Status: designed for compaction only.
- **D-DER-8, pinned reference data.** A `pure` external may be backed by a snapshot whose content hash is pinned per
  run and logged in every commit record, so that purity holds by construction (today `checkPure` compares two calls in
  one step: L0's condition C2) and a replay months later gives the same answers. Check: WP + MON. Target 0.4. P1.
  Deps: D-DER-1. Status: gap.
- **D-DER-9, bounded jobs complete.** For a bounded input under weak fairness, every run reaches `done` with every
  record processed once; a stage consumes only complete, published inputs; an incremental per-key fold equals the
  batch fold of the key's records, and a user's fold is proved insensitive to order over its bounded domain. Check:
  ES (fair cycles) + SY + WP. Target 1.0. P0. Deps: D-SYS-5, N8. Status: gap.
- **D-DER-10, fusion of colocated components.** Fusing colocated components into one step refines the linked system,
  as N3 does for batching. Check: WP + ES. Target 0.4. P1. Deps: D-TX-4. Status: gap.
- **D-DER-11, recovery from bad code.** Rerunning a fixed program on retained inputs writes a new output beside the
  old one (no overwrite in place), and point-in-time restore from the log is available; a correction is a new event,
  never an edit of a past one. Check: WP + CT. Target 1.0. P1. Deps: D-STO-9, D-DER-5. Status: gap.

### 1.12 End-to-end correctness, idempotence and audit (D-E2E)

- **D-E2E-1, the integrity theorem.** Stated once as the headline: the output of a VIZ system equals the output of a
  run of the model without faults, up to absorbed copies, given the system model of section 0.2 (N8's S1 to S3 and L,
  PO1, D-E2E-4). Check: WP + FI. Target 0.4. P0. Deps: N8, PO1, D-E2E-4. Status: designed (n8-composition.md 7).
- **D-E2E-2, multi-key requests.** For a request fanned out to instances keyed `a` and `b` (a transfer: a debit and a
  credit), each applies the request's part once, and the sum changes by zero once both have; this re-keys messages,
  so it is outside N8's Theorem 2, and needs assume-guarantee with keyed fan-out or a cutoff for requests that touch
  `m` keys. Check: WP + BC. Target 1.0. P0. Deps: N8, D-INT-4. Status: gap.
- **D-E2E-3, an operation id is bound to its content.** A stored response for id `k` is replayed only to a request
  whose message and field values equal the first one's; a mismatch is a distinct refusal and is reported; the same
  holds for the runtime's `dedup` records (a mismatch is a breach, not a replay). Check: CT + WP (the adapter's paths).
  Target 0.2. P0. Deps: —. Status: gap (finding F5).
- **D-E2E-4, the retry horizon in time and count.** Each `dedup` or idempotent port declares a horizon `H` in time and
  count; within `H` a retry gets the original response and no second effect; after `H` a retry is a breach, never a
  second execution; the record store is bounded by `H` times a declared maximum rate (beyond the rate, a refusal),
  and an entry is removed only after `H`. The verdict says "once, for retries within H". Check: WP + FI (resubmit
  after a timeout, under load) + CT. Target 0.2 (declared and monitored), 0.4 (tied to redelivery). P0. Deps: —.
  Status: designed in part (response horizon `R` in commits, durable-proof.md 3.2, Q10; finding F11); on the ports
  that opt in, a horizon in time with a count as its capacity, a full port deferring a new id (durable-proof.md Q10
  amended and L9a, decided 2026-12-21 for item 9's rr ports, milestone M4c; built, as an option
  internal to the durable runtime until item 9's M3).
- **D-E2E-5, requests without an id.** On a `dedup` port, a request without an id is refused, or the ledger records
  that deduplication does not cover it (today it "is neither recorded nor recognized", spec "Keys, conversations and
  instances"). Check: CT. Target 0.2. P0. Deps: —. Status: gap.
- **D-E2E-6, ids never repeat.** Every outgoing id is unique across restarts, failovers and restores; the `fresh:
  "model"` option of `RuntimeOptions` (the smallest `#n` not in the state before the step, index.ts) is refused in durable mode.
  Check: CT + WP. Target 0.2. P1. Deps: —. Status: gap.
- **D-E2E-7, reconciliation.** A system-level monitor: for each key, the inputs a producer saw confirmed equal those
  applied or parked at the receiver once quiet (the runtime's counterpart of N8's target). Check: MON + FI. Target
  0.4. P1. Deps: D-E2E-1. Status: gap.
- **D-E2E-8, online audit.** The trace checker runs continuously, at most `L` steps behind, and the first divergent step
  is a breach; the runtime monitors every proved safety property, `for each` ones included. Check: MON + CT. Target
  0.4. P1. Deps: D-DER-2. Status: gap (PO4 is offline).
- **D-E2E-9, a hash-chained log.** Every log entry carries the hash of the previous one and the trace checker verifies
  the chain; the chain is designed with erasure (D-PRV-3), over ciphertext or salted commitments. A Merkle structure
  with published roots, which lets any holder of an old root detect a rewrite, is P2. Check: WP + CT. Target 0.4
  (chain), 1.0 (roots). P1. Deps: D-PRV-3. Status: designed in part (`hprev` in the manifest, durable-proof.md 5.6,
  kept until compaction).
- **D-E2E-10, refusals are visible.** A refusal leaves no peer silently ahead of the component: refusals are events
  that properties can see and forbid, declared per port (refusal-policy.md, RP-F1). Check: ES. Target 0.2. P1. Deps:
  D-MSG-5. Status: designed (refusal-policy.md).

### 1.13 Operability, limits and overload (D-OPS)

- **D-OPS-1, retry classes.** Every runtime outcome maps to exactly one retry class, and the HTTP mapping is one to one
  on classes: a refused step (a violation: deterministic, a retry is refused the same way) is final and has its own
  status, settled by the sender as refused, not lost; a reentrant delivery or a deferral is transient, a 503 with
  `Retry-After`. Check: CT (a table test over every outcome) + WP. Target 0.2. P0. Deps: refusal policy. Status: gap
  (finding F6).
- **D-OPS-2, retries do not amplify.** A sender's retries are bounded in count and total time, back off exponentially
  with jitter, honor `Retry-After`, and draw on a process-wide budget; the copies they make stay within the declared
  accounting, and the amplification of retries and redeliveries through a system is bounded. Check: DG + CT + ME;
  ES/SY for the bound. Target 0.4. P1. Deps: D-OPS-1. Status: gap (http.ts: `attempts` 3, fixed `retryDelay` 200 ms).
- **D-OPS-3, a slow external cannot stop the process.** An external's latency is bounded and monitored (a breach,
  like timer lag), or the work moves out of the step as a request/response port; if externals become asynchronous,
  the step's atomicity (L0, PO1) is proved again for them. Check: WP + FI + MON. Target 0.2 (decision), 1.0. P0.
  Deps: —. Status: gap (finding F7).
- **D-OPS-4, inputs are bounded.** Every adapter bounds a message's size, field count, string length and nesting before
  it parses, and answers a named refusal (413 for HTTP). Check: CT + fuzzing. Target 0.2 (HTTP, P1), 0.4 (every wire
  adapter, P0). P0. Deps: —. Status: gap (finding F8).
- **D-OPS-5, bounded resident state.** Static bounds on an instance's size and a step's work; a bound on resident
  instances, with eviction (D-STO-5); bounded adapter tables (the `Idempotency-Key` cache, timer handles). Check: DG +
  WP. Target 0.4. P1. Deps: D-STO-5. Status: gap (index.ts `instances`, http.ts `replies` and `timers` grow with the
  number of entities, with no bound).
- **D-OPS-6, capacities covered.** Every verdict states the capacities it covers (`max`, queue sizes, horizons), and
  the runtime refuses a configuration beyond them, until N1's parametric argument or the symbolic engine covers the
  configured size. Check: WP + DG. Target 0.4. P0. Deps: D-SYS-8. Status: designed (roadmap 0.4 risks: "the verdict
  states the capacity it covers").
- **D-OPS-7, latency: bounds proved, percentiles measured.** A response bound is proved in model time (`within`,
  PO12) and turned into real time by the monitored lag; percentiles are measured with an open-loop method and exported
  as mergeable histograms, never as a verdict. The guide steers latency requirements to `within`. Check: ES + MON +
  ME. Target 0.2 (PO12), 1.0. P0. Deps: PO11, PO12. Status: designed (PO11, PO12).
- **D-OPS-8, metrics are folds over the trace.** Every metric the runtime exports is defined as a function of the
  trace log, so the trace checker can verify a dashboard. Check: DG + CT. Target 1.0. P1. Deps: D-DER-2. Status: gap.
- **D-OPS-9, operator actions.** An operator acts only through state reads or declared contract messages, which are
  model actions; any other action (releasing a quarantine, deleting a lock file, re-driving a parked message, starting
  a second host on a store) is recorded in the breach log as "the proof no longer covers instance x from commit c".
  Check: WP + CT. Target 0.2 (rule), 1.0 (tools). P0. Deps: D-SYS-2. Status: gap.
- **D-OPS-10, maintenance pauses are accounted.** Compaction is incremental and bounded, or its pause is counted in the
  lag budget; today it stops commits and, with the synchronous store, the event loop (durable-proof.md 6.6). Check: ME
  + WP. Target 0.4. P1. Deps: D-STO-4. Status: gap.
- **D-OPS-11, faults beyond the budgets.** Besides PO3's injector, which stays within the budgets the verdict covered,
  a second one exceeds every budget and every monitored assumption and asserts that the right breach appears, exactly
  once. Check: FI + WP. Target 0.2. P0. Deps: PO11. Status: gap.
- **D-OPS-12, one valid output document.** `--json` writes exactly one schema-valid document and nothing else on
  stdout. Check: CT (corpus). Target 0.2. P1. Deps: —. Status: designed (item 10).
- **D-OPS-13, the availability model per release.** Each release states what happens when its decider fails: 0.4,
  one node, recovers by restart and is unavailable meanwhile; 0.5, automatic failover; each operator action on that
  path is a model action or ledgered (D-OPS-9). Check: DG (docs). Target 0.2. P1. Deps: —. Status: designed (roadmap
  0.4 risks: "no high availability on a single node: said plainly").

### 1.14 Privacy, retention and erasure (D-PRV)

No VIZ document mentions personal data today, while VIZ stores it in more places than a user sees: instance state,
`dedup` records with full replies, commit records and outbox entries within the horizons, the adapter's
`Idempotency-Key` cache (response bodies, never evicted), trace logs, and counterexamples. These obligations stay
agnostic: a generic `personal` marking and purposes, no domain.

- **D-PRV-1, retention.** Every kind of persistent record (state, commit record, outbox entry, `dedup` record, adapter
  cache, trace log, counterexample, backup) has a declared maximum lifetime, and no read path, replay, log, derived
  view or backup returns the data after it; proved over the store's deletion rule, monitored by the scrub. Check: WP +
  FI + BC. Target 1.0 (record format reserved in 0.2). P0. Deps: D-STO-8. Status: gap.
- **D-PRV-2, erasure.** An erasure request for a subject leads, within a declared bound, to a state where no record
  holds the subject's personal fields; immutable logs and backups are handled by per-subject keys destroyed on erasure.
  Check: WP + FI. Target 1.0. P1. Deps: D-PRV-1. Status: gap.
- **D-PRV-3, erasure keeps the proofs.** Hash chains, manifests and trace checking rest on ids, hashes and ciphertext
  only, so destroying a subject's key leaves PO2's chain and the audit chain verifiable. Check: WP. Target 1.0
  (designed with D-E2E-9 in 0.4). P1. Deps: D-E2E-9. Status: gap.
- **D-PRV-4, purpose and consent.** A field marked `personal` flows only to ports whose declared purposes include its
  purpose, and is stored or sent only in a step where a consent predicate for its subject holds; information-flow
  typing. Check: DG (type rule) + WP. Target 1.0. P1. Deps: —. Status: gap.
- **D-PRV-5, minimization.** The checker reports every stored field that no property, guard or send reads (dead data),
  and every `personal` field sent on a port not declared for it. Check: DG (lint). Target 1.0. P1. Deps: D-PRV-4.
  Status: gap.
- **D-PRV-6, redaction.** Logs, traces and counterexamples can be produced with `personal` fields as renamed opaque
  tokens (the checker's renaming of opaque values, spec "Values"). Check: CT. Target 1.0. P1. Deps: D-PRV-4. Status:
  designed in part (a peer receives a violation's kind, property and code only: `peerViolation`, http.ts).
- **D-PRV-7, transparency.** The generated OpenAPI description (PO15) lists, per port, the personal fields it carries,
  their purposes and retention, from the same declarations. Check: CT. Target 1.0. P2. Deps: D-PRV-4, PO15. Status:
  gap.

### 1.15 Counts

| Group | Obligations | P0 | P1 | P2 | proved | designed | gap |
|---|---|---|---|---|---|---|---|
| D-SYS cross-cutting | 11 | 8 | 2 | 1 | 0 | 9 | 2 |
| D-STO storage and recovery | 10 | 4 | 5 | 1 | 0 | 5 | 5 |
| D-EVO encoding and evolution | 12 | 5 | 7 | 0 | 0 | 2 | 10 |
| D-INT integrity and invariants | 10 | 4 | 5 | 1 | 0 | 2 | 8 |
| D-TX transactions and isolation | 9 | 4 | 4 | 1 | 1 | 3 | 5 |
| D-FT faults, time and clocks | 10 | 6 | 4 | 0 | 0 | 2 | 8 |
| D-FEN fencing, leases and locks | 5 | 4 | 1 | 0 | 0 | 1 | 4 |
| D-REP replication | 8 | 6 | 2 | 0 | 0 | 0 | 8 |
| D-PAR partitioning and placement | 9 | 5 | 4 | 0 | 0 | 0 | 9 |
| D-CON consistency and consensus | 12 | 7 | 5 | 0 | 0 | 3 | 9 |
| D-MSG messaging, logs and streams | 16 | 8 | 7 | 1 | 0 | 10 | 6 |
| D-DER derived data and replay | 11 | 7 | 4 | 0 | 0 | 4 | 7 |
| D-E2E end-to-end and audit | 10 | 5 | 5 | 0 | 0 | 4 | 6 |
| D-OPS operability and overload | 13 | 7 | 6 | 0 | 0 | 4 | 9 |
| D-PRV privacy and retention | 7 | 1 | 5 | 1 | 0 | 1 | 6 |
| **Total** | **153** | **81** | **66** | **6** | **1** | **50** | **102** |

"proved" counts only D-TX-1, whose theorems exist as drafts; several other obligations rest on proved results (the
cutoff, PO17, L0, P5) without being proved themselves.

## 2. Out of scope for 1.0

Each item is listed in the documentation and in the ledger, with its reason. The owner approves the list (Q12).

| Concept | Reason |
|---|---|
| Byzantine faults (a node, a disk or a peer that lies) | VIZ runs in one administrative domain; tolerating `f` liars needs `3f + 1` replicas, signatures and a different theory; accidental corruption is detected by checksums and hash chains (D-STO-8, D-E2E-9), which the ledger says |
| Hard real time | a general-purpose OS and a garbage-collected runtime; VIZ's timing guarantees are proved in model time and rest on a monitored lag, never on a deadline being met |
| Percentiles and service-level attainment as verdicts | statistical, dependent on hardware and load; measured and reported (D-OPS-7), never printed as `proved` |
| Approximate aggregates and probabilistic sketches | their guarantees are probabilistic, against principle 2 (exact and deterministic); exact aggregates only |
| A general database: query languages over arbitrary data, documents, graphs, recursive queries, schema-on-read | VIZ's state is bounded per-entity aggregates with flat relations and opaque references, which is what makes checking finite; an application database is a typed external or a contract peer, named in the ledger |
| A bulk data-parallel engine: distributed file system, erasure coding, sort-merge shuffles, joins on inequalities, iterative graph engines, cluster scheduling and preemption | VIZ exchanges data per message and per key; bounded jobs live on the 0.4 log (D-DER-9); the rest is another product |
| Speculative (backup) execution of a step | it contradicts one executor per instance; P5 and fencing (D-FEN-1) would make "only one attempt's output is visible" provable, but nothing in 1.0 needs it |
| Multi-writer and quorum (leaderless) replication of VIZ's own store, and multi-site writes | no proof route keeps "no acknowledged write is lost" without consensus; users who depend on such stores get checked library models (D-REP-8) |
| Membership changes of the voter set while running (if Q11 is decided that way) | offline reconfiguration, a stop and a restart, is a restart and is covered; online reconfiguration is a separate proof |
| Taking part in external atomic commit (XA-like protocols) | the colocated store and the outbox with idempotent receivers replace it (D-CON-12); a two-phase commit library component is not offered |
| Clocks with uncertainty intervals | needed only for snapshots across nodes without a leader's log; VIZ orders by log positions |
| Physical remanence of erased data (flash wear levelling, copies outside VIZ) | below VIZ's storage interface; erasure is proved for every record VIZ controls (D-PRV-2) |
| Fairness and bias of learned models, feedback loops between a system and its users | properties of statistical models and of society, not of a state space; VIZ verifies no model of that kind |
| Domain libraries (statistical learning, nearest-neighbour search, approximate matching) | agnostic principle; outside the checker's scope |
| Hardware redundancy and autoscaling policies | physical, or a policy with no correctness content once a move is a proved delay (D-PAR-3) |
| Memory and CPU faults inside the process | assumed and named; the scrub (D-STO-8) and a state hash at step boundaries narrow them, without a claim |

## 3. Findings against the current designs

Sorted by urgency: first what blocks item 1's gate, then what changes a format that 0.2 freezes, then what belongs in
0.4's design document, then the rest. Each was checked against the cited text or code.

### F1. The transport reports "lost" for an outcome it does not know (blocks item 1)

**Evidence.** durable-l0.md 5.1, E2: "a message the transport reports lost was not taken". http.ts, `send`: a network
error, a timeout (`AbortSignal.timeout(timeout)`) or a 5xx is retried up to `attempts`, and then the message is
settled and reported to `onLost`; the header comment says so ("then the message is lost"). After a timeout or a 5xx
the peer may have committed (the reply was lost), or may still take the request later. durable-l0.md 6.6 maps that
last failure to the model's `lose`, "within the `loss` budget by E2". So L0, and PO1 through it, rest on an
environment property that the adapter asserts without knowing it. The same holds for a 409 or 429, which `send`
settles as taken (refusal-policy.md RP-F6).

**Action.** Before item 1's gate, restate E2 and close it in the adapter (D-FT-1, Q3): a failure before the request
was written (connection refused) is a loss; any later failure is retried under the same id until a definite answer,
and when the sender gives up, the message stays in flight in the model (never `lose`) and is reported as `unknown`.
Add a fault-injection case that drops replies and delivers delayed requests after the sender's timeout. In the
interim, monitor it: a later message on a conversation whose request was settled lost is a breach.

### F2. OP-6 asks for a lock that can prove death; fencing closes it (blocks item 1)

**Evidence.** durable-proof.md 10.1, OP-6: a closure "needs a lock that can prove death; not in 0.2", and item 1 is
blocked until OP-6 closes (section 11; on branch `docs/durable-p5`, OP-6 is narrowed by P5 but not closed). Section
7's Claim holds "if every judgment 'the owner of `LOCK-g` is dead' is right", and its per-commit `stat` "narrows the
window but cannot close it". With unbounded pauses no lock can prove death: a stopped or suspended process, or one in
another pid namespace, looks exactly like a dead one. Meanwhile the generation `g` of `LOCK-g` is already a fencing
token: unique by exclusive link, and increasing by construction (section 7).

**Action.** Close OP-6 as "effects are fenced" (D-FEN-1, D-FEN-2, Q2): `g` in every `OPEN` and `COMMIT` frame;
recovery and checks reject a lower generation once a higher one is in the log; a restart never releases records of a
run it cannot fence; outbox messages and acknowledgements carry (instance, `g`), and VIZ receivers reject lower
generations. For an HTTP response to a client outside VIZ, the fence is a check of the store's generation just before
sending, which narrows the window; P4 is then stated as naming every effect except such a response sent inside the
window, which K0 and the log length check still detect. (durable-op6.md section 6 later closes that window by
tombstones, the owner's decision O5.) Putting `g` in the frames now also fixes the record format
that 0.5's epochs need (D-REP-5).

### F3. No program or version identity in stored state, and no upgrade story (format freezes in 0.2)

**Evidence.** durable-proof.md 6.3: `OPEN` carries "its nonce, the time, the format version"; 3.2: the payload is
"the `State` of `step.ts`, as JSON"; Theorem 1 is stated for one program. `runtime.module_version` (docs/codes.md,
docs/spec.md "Generating code and running it") only refuses a module that another vizlang version generated, and
docs/limitations.md says only that every module must be generated again after an upgrade. No design document mentions
migration or upgrade of stored state. The first redeploy after the durable runtime ships would run a new program on
the states, outbox entries and `dedup` records of the old one, outside every proof.

**Action.** In item 1: record the program hash, the VIZ version and a state-schema version in `OPEN` and every `BASE`
and `COMMIT`, and refuse a mismatch by name before acting on any instance (D-EVO-1). Design proven migrations from
reachable states (D-EVO-2) and the compatibility check (D-EVO-3) in 0.4's design, and ship them in 1.0 (Q4).

### F4. Durations run on the wall clock (item 1: durable timers)

**Evidence.** index.ts: `RuntimeOptions.clock`, "the runtime's one source of time ... (default: Date.now)", read by
`now()`; `passTime` throws "the runtime's clock went back" when it moves back. http.ts: `const clock = rt.clock ??
Date.now`, which `arm` uses to compute every `setTimeout` wait. durable-proof.md 1.3: "the clock does not go back
across a restart: monitored: the step refuses (`passTime`)". The roadmap's own mitigation (0.4 risks) is "a monotonic
clock for durations, lag monitored, wall clock only for dates". As it stands, a routine backward correction of the
system clock makes every timed step of every instance refuse until the wall clock catches up, and a forward jump
fires every deadline at once.

**Action.** A two-clock runtime in item 1 (D-FT-3, Q7): monotonic within a run, a persisted high-water mark across
restarts, wall clock for dates; a backward wall step becomes a breach, not a refused step. (The parallel checker's
stall detector also uses `Date.now`, `packages/vizlang/src/check/par.ts`; a clock step there only costs redone work, but
`performance.now()` is the right source.)

### F5. The `Idempotency-Key` replay does not compare the request (0.2, small)

**Evidence.** http.ts, `serveHttp`: `slot = JSON.stringify([entity, port, key, conversation key])`; a hit returns the
stored status and body with `Idempotent-Replayed: true`. The message name and the body are not in the slot. A client
that reuses a key for another message, even another message type on the same port, silently gets the earlier answer,
and its new operation is dropped. The `replies` map is also in memory and never evicted (durable-proof.md 10.2, F4,
for persistence).

**Action.** Store a digest of (message, values) with each reply; a mismatch is a distinct refusal, reported (D-E2E-3);
the same rule for the runtime's `dedup` records. Bound the cache by the horizon (D-E2E-4).

### F6. Deterministic refusals are answered 500 and retried (0.2, with the refusal policy)

**Evidence.** http.ts: a delivery with outcome `violation` is answered 500; `send` retries every status of 500 and
above, three times with a fixed 200 ms delay, then settles the message as lost and calls `onLost`. A refused step is
a deterministic function of the state and the message (unless a non-pure external answers differently), so every
retry is refused again; the adapter even keeps the violation's 500 under the `Idempotency-Key` (durable-l0.md 6.6), so
the retries replay it. refusal-policy.md R10: "retries, then lost". A reentrant delivery, which is transient, is a
500 too. The result is wasted load on the failing path, and a "loss" reported for a message the peer refused.

**Action.** D-OPS-1: a final, distinct status for a refused step, settled by the sender as refused; 503 with
`Retry-After` for transient outcomes; a table test over every outcome. Decide it with refusal-policy.md Q7 (HTTP
statuses). Backoff with jitter and a retry budget follow in 0.4 (D-OPS-2).

### F7. Synchronous externals stall the whole process (decide before the runtime interface freezes)

**Evidence.** index.ts: `externals?: Record<string, (...args: Value[]) => boolean>`; a step runs synchronously, and
the HTTP server takes the next request after it (http.ts header). One external that hangs stops every instance, every
timer and the server, and the model has no time inside a step to see it. ports.md ("What 1.0 must not rule out")
makes the runtime interface a constraint on 1.0, so changing it later is costly.

**Action.** Decide now (Q5). Recommended: externals stay fast predicates with a declared latency bound, monitored as a
breach (D-OPS-3), and slow or stateful work is a request/response port, where the timeout is in the contract (O2).
The alternative, asynchronous externals, needs L0 and PO1 proved again for a step that yields.

### F8. No limit on a request's size (0.2, small)

**Evidence.** http.ts, `serveHttp`: `req.on("data", (c) => chunks.push(c))`, then `Buffer.concat(chunks)` on `end`,
with no bound on the bytes, and no bound on string lengths beyond the declared types. A client can exhaust memory
before any validation runs.

**Action.** D-OPS-4: a configurable byte limit checked while reading (413), and bounds on field count, string length
and nesting; a fuzz test. The same is a P0 requirement of every 0.4 wire adapter (N9).

### F9. One clock for the whole system in N8 (0.4 design, one sentence now)

**Evidence.** n8-composition.md 1.2: "Time is one clock for the whole system: every instance sees the same elapses".
This is exact for colocated components on one node, which is 0.4's scope. Across machines, clocks drift and step, and
a timed end-to-end property would be proved under a synchrony that does not exist; leases, expiries and horizons
would be proved with perfect agreement on time.

**Action.** State in N8 that timed system properties are proved for colocated systems; before 0.5, per-node clocks
with a declared skew and drift, and a time floor for moved instances (D-FT-5).

### F10. The colocated transaction does not fit the single-instance store interface (0.4 design)

**Evidence.** roadmap-0.3-0.4.md, 0.4: "consume-transform-produce is one local transaction, with no transaction
coordinator", and the log's L3, "atomic consume-transform-produce when colocated". durable-proof.md 2.3: the only
commit is `commit(x, expect, T)`, on one instance; 4.8: "the store's operations are per instance". The log partition
and the user's component are different instances, and PO2's chain is per instance. The 0.4 obligations N1 to N9 do
not list a multi-instance commit.

**Action.** Add D-TX-4 to 0.4's design (M0): a multi-instance commit with PO2 extended across instances, PO1 lifted to
batches, and windows in key order; and, for any later multi-machine mode, the co-placement rule D-PAR-4 (Q9).

### F11. The response horizon is counted in commits, not in time (0.2: declare it; 0.4: tie it)

**Evidence.** durable-proof.md 3.2: the response index keeps "the last `R` commits that took inputs" per port,
"default 64, decision Q10", and "counts commits, not inputs or conversations"; the 0.1 runtime keeps 64 `dedup`
records per port (L0's condition C1, finding L0-F4). A client's retry policy is in seconds. Under load a busy port
pushes a pending retry out of the horizon in milliseconds; the runtime then reports a breach (Q10), which is correct
but makes a correct client see errors exactly when the system is busy.

**Action.** D-E2E-4: a horizon declared in time and count; a record store bounded by the horizon times a declared
maximum rate, with a refusal beyond the rate; the verdict says "once, for retries within H"; tied to the redelivery
horizon in 0.4 (D-MSG-10, Q6).

### Further findings (lower urgency)

- **F12. An unproven asynchronous backup would make SA3 false at every failover.** roadmap 0.4, Architecture: "an
  asynchronous backup by log shipping may be offered, labelled as unproven". Promoting a lagging copy rolls back the
  last commits as a whole, which durable-proof.md 5.7 says PO2 cannot see ("effects sent from the lost commits are then
  orphans no check can name"), while the publisher waits for the local commit only (3.5). Action: restore-only, or
  the prefix-and-report theorem of D-REP-3; never promoted silently.
- **F13. "Linearizable per key" is claimed with no checker.** roadmap 0.4: instance state and the cache (C1) are
  "linearizable per key". Replays from the `Idempotency-Key` cache, a superseded executor's answers and any read from
  memory are cases to check. Action: the history checker of D-CON-1 as the gate of every such claim.
- **F14. The spec's partitioned-log row is an approximation.** docs/spec.md, "Brokers (0.1)": a partitioned log is
  declared as "`order fifo` per partition key, `redeliver`". Action: say so in the spec now (D-MSG-4).
- **F15. Lost messages were not compared with the `loss` budget.** http.ts called `onLost` and nothing counted
  it; the ledger of durable-proof.md 1.3 monitors budgets for copies under Theorem 1' only. Closed in 0.2: D-FT-10.
- **F16. Requests without an id fall out of deduplication silently.** docs/spec.md, "Keys, conversations and
  instances": "A message without an id is neither recorded nor recognized." Action: D-E2E-5.
- **F17. `fresh: "model"` reissues ids after a rollback.** index.ts, `RuntimeOptions.fresh`: "the smallest `#n` not in
  the instance's state before the step". Harmless in tests; refused in durable mode (D-E2E-6).
- **F18. Documentation drift.** docs/spec.md, "Known limitations (0.x preview)": "There is no time or expiry", while
  the spec defines time, timers, dates and timelines; docs/limitations.md is titled "(0.1)". Action: D-SYS-7.
- **F19. A gate with lossy state storage.** durable-p5.md, section 6: the bounded check of P5 keeps 64-bit
  fingerprints, with the collision probability stated. Action: carry the probability in the ledger, or store states
  exactly (D-SYS-9).
- **F20. Compaction stops the world.** durable-proof.md 6.6 stops accepting commits for a time proportional to the live
  data, which the timer-lag monitor will report as lag. Action: D-OPS-10.
- **F21. No retention or erasure anywhere.** `dedup` records and commit records keep full replies; the adapter caches
  response bodies without eviction (http.ts `replies`). Action: reserve the fields in the record format now (D-PRV-1,
  Q10).

## 4. Roadmap placement

Each milestone ends with its gate; a milestone whose proof does not close waits, as in roadmap-0.3-0.4.md. The order
of the releases is unchanged: 0.2's remaining items, then 0.3, then 0.4, then 0.5. This section only says what each
must add for 1.0.

### 0.2, remaining

| Milestone | Content | Gate |
|---|---|---|
| R1, item 1's closures | D-FT-1 (E2 restated, unknown outcomes), D-FEN-1 and D-FEN-2 for VIZ peers (OP-6 closed by fencing), D-FT-3 (two clocks), D-EVO-1 (identity in `OPEN`, `BASE`, `COMMIT`), D-FT-8 (pauses), D-STO-6 (disk full), D-STO-10 (store identity), D-PRV-1's reserved fields | L0 and PO2 restated and reviewed; fault injection with dropped replies, delayed requests, pauses with takeover, clock jumps both ways, `ENOSPC` at every file operation, and a store of another program: each a named refusal or a breach, none a wrong state |
| R2, adapter hardening | D-E2E-3 (content-bound ids), D-E2E-5, D-OPS-1 (retry classes, with refusal-policy.md Q7), D-OPS-4 (input bounds), D-FT-10 (loss budget), D-E2E-4 (horizon declared in time and count), D-EVO-7 | a table test over every outcome and status; fuzzing of bodies and headers; a retry with another body refused |
| R3, statements | D-SYS-1 (the system model block), D-SYS-2, D-SYS-7 (drift fixed), D-TX-2 (serializability theorem), D-INT-3 (uniqueness theorem), D-CON-1 for instance state (history checker), D-DER-1 (complete commit record), D-MSG-4, D-MSG-13, D-OPS-9, D-OPS-11, D-OPS-13, Q5's decision on externals | the system model in every `--json` verdict of the corpus; the history checker on the conformance traces; beyond-budget injection, each breach exactly once |

### 0.3

| Milestone | Content | Gate |
|---|---|---|
| T1, state invariants | D-INT-1, D-INT-2 in the explicit engines and as `Bad` in the certificates | differential explicit and symbolic on the invariant cases |
| T2, robust safety | D-SYS-3's check (timeouts free), D-SYS-4 (budget-free, lag-free safety), D-FT-4 (skew) | every corpus verdict reported with or without budgets and lags |
| T3, liveness | D-SYS-5: fair cycles in the explicit engines, liveness to safety in the symbolic one, premises in the verdict | a corpus of liveness cases with known answers, including a consensus model that must not be claimed live without its premise |

### 0.4

The 0.4 design document (M0) adds to N1 to N9:

| Milestone | Content | Gate |
|---|---|---|
| U1, store | D-TX-4 (multi-instance commit), D-TX-5 (N3), D-STO-2 for groups, D-STO-4, D-STO-5, D-STO-8, D-STO-9 (backup and restore), D-DER-7 | crash points inside groups and inside a multi-instance commit; restore conformance |
| U2, fencing and locks | D-FEN-2 on the binary transport and the services, D-FEN-3, D-FEN-4, D-FEN-5, D-MSG-9 | pauses with takeover at every point; the lock's zombie case found without a token and excluded with one |
| U3, services | D-MSG-1 to D-MSG-12, D-DER-3, D-DER-5, D-CON-3, D-CON-5, D-CON-8 (one node), D-CON-12, D-FT-6, D-FT-7, D-FT-9 | as roadmap M1 to M5, plus the dual-write and pointer-race examples found and fixed |
| U4, end to end | D-E2E-1, D-E2E-7, D-E2E-8, D-E2E-9, D-MSG-10, D-OPS-2, D-OPS-6, D-OPS-10, D-REP-3 if the backup ships, D-REP-6's classification, D-FT-5's restriction | N8's target, plus reconciliation and online audit under fault injection |
| U5, evolution design | D-EVO-2, D-EVO-3, D-EVO-4 designed; D-EVO-5, D-EVO-9, D-EVO-12 shipped; D-PRV-3 designed with D-E2E-9 | owner approval of the evolution design |

### 0.5

| Milestone | Content | Gate |
|---|---|---|
| V1, consensus | D-CON-6, D-CON-7, D-CON-8: the protocol as a VIZ program | explicit check at 3 and 5 replicas; IC3 certificates per size; the parameterized proof reviewed |
| V2, replicated runtime | D-REP-1, D-REP-2, D-REP-4, D-REP-5, D-REP-6, D-REP-7, D-FT-5 (per-node clocks) | Jepsen-style runs with the history checker: no acknowledged write lost, no stale read at a linearizable level |

### 1.0

| Milestone | Content | Gate |
|---|---|---|
| W1, evolution | D-EVO-2, D-EVO-3, D-EVO-4, D-EVO-8, D-EVO-10, D-EVO-11 | an upgrade of every corpus example with a state change, migrated and checked; a rolling upgrade under fault injection |
| W2, placement | D-PAR-1 to D-PAR-9, D-CON-9, D-CON-10, D-CON-11 (or out of scope) | multi-machine runs with moves, pauses and partitions: placement transparent, at most one owner per epoch |
| W3, across keys | D-INT-4's theory, D-E2E-2, D-DER-4, D-PAR-8, D-DER-9 | the transfer example proved: each side once, amounts conserved |
| W4, privacy | D-PRV-1 to D-PRV-7 | retention and erasure proved over the deletion rule; erasure under fault injection; audit chain still verifies |
| W5, closure | every remaining P0; D-SYS-6, D-SYS-11; D-TX-3 and D-TX-7 if PostgreSQL ships; every P1 and P2 done or moved to section 2 by the owner | the ledger generated from one source, every obligation proved, monitored, named or out of scope |

## 5. Decisions

| Id | Question | Recommendation | Alternatives |
|---|---|---|---|
| Q1 | Is availability under the loss of a machine part of 1.0? | Yes: one replication scheme, a single leader per group over a consensus-ordered log with epoch fencing (D3), proved in 0.5; other schemes as checked library models only | declare node-loss availability out of scope for 1.0 (restore from backup only), and move D-REP and D-CON-6 to 1.x |
| Q2 | How does OP-6 close? | By fencing (F2): the generation in every frame and effect, no release of an unfenced run's records, P4 stated with the external-response window | a lease with named, monitored timing assumptions (maximum pause, drift), keeping safety conditional; or wait for a lock that proves death, which does not exist |
| Q3 | What does the transport report when it does not know the outcome? | Retry under the same id until a definite answer; on giving up, "unknown", kept in flight in the model; a loss only for a request never written (F1) | settle as `unknown` at once and let the model branch; or keep E2 as an assumption, monitored by a later message that presupposes the "lost" one |
| Q4 | The upgrade model | 0.2 refuses a store of another program by name; 1.0 offers proven migrations from reachable states and a compatibility check; a rolling upgrade is a checked mix of versions | offline export and import only; or upgrades only from a drained state (no instance alive), which many long-lived entities never reach |
| Q5 | Externals | fast predicates with a declared, monitored latency bound; slow work through request/response ports | asynchronous externals, with L0 and PO1 proved again for a step that yields |
| Q6 | The unit of the retry and `dedup` horizon | time and count, declared in the contract, with a declared maximum rate bounding the store | commits only (today); or time only, with an unbounded store |
| Q7 | The clock of durations | monotonic within a run, persisted high-water mark across restarts, wall clock for dates only, in item 1 | keep the wall clock and the refusal on a backward step until 0.4 |
| Q8 | Invariants and requests across keys in 1.0 | in scope: the owner rule now, and a theory for re-keying links (D-INT-4, D-E2E-2) researched from 0.4 as N8's continuation | out of scope for 1.0: such programs are reported as not verified, and multi-key conservation is not claimed |
| Q9 | The colocated consume-transform-produce | a multi-instance commit with PO2 extended (D-TX-4), designed in 0.4's M0 | drop the atomic claim and rely on outbox plus idempotent receivers only, which N8's target already covers |
| Q10 | Retention and erasure in 1.0 | retention P0, erasure by per-subject keys P1, with the record fields reserved in 0.2 | privacy out of scope for 1.0, with the reason in the ledger |
| Q11 | Online change of the voter set in 1.0 | out of scope for 1.0: a fixed voter set, changed by a stop and restart, which is covered | prove joint configurations in 1.0 (D-CON-11) |
| Q12 | The out-of-scope list of section 2 | approve it as written | strike or add items |

**Owner decisions (2026-12-16).** Q1: accepted as recommended (one replication scheme, a single leader per group
over a consensus-ordered log with epoch fencing, durability class D3, proved in 0.5; other schemes as checked library
models only). Q2 to Q11: accepted as recommended (OP-6 closed by fencing; an unknown outcome retried under the
same id and reported "unknown", never "lost"; a store of another program refused in 0.2 and proven migrations in 1.0;
externals as fast predicates with a monitored latency bound; the retry and `dedup` horizon in time and count; a
monotonic clock for durations in item 1; invariants across keys in scope; a multi-instance commit for the colocated
transaction; retention P0 and erasure P1 with the fields reserved in 0.2; a fixed voter set). Q12: the out-of-scope
list of section 2 is approved as written.

**Refinements after review.** These clarify the accepted decisions and change none. Q2: the fence at a VIZ receiver
refuses a stale effect only once it has taken the higher generation; the holds of durable-op6.md (R4, with R5 fence
first) make that sufficient, and its windows W-ext and W-peer are the ones left (D-FEN-2, D-FT-8); its tombstones
(R6, the owner's decision O5) close both for P4, with no assumption on timing. Q3: an unknown
outcome is never counted as a loss; the loss monitor reports a breach only when the known losses alone exceed the
budget, and an unconfirmed budget when known losses and unknowns together do (D-FT-10). Q1: D3's durability rests on
SA3r, SA3 for each replica, and is a theorem for the loss of fewer than a quorum of replicas' disks (D-REP-2). Q4:
everything that needs the compatibility check ships with it in 1.0: D-EVO-11 moves from 0.4 (U5) to 1.0 (W1), and
D-EVO-5 in 0.4 refuses every contract hash but the receiver's own.

## 6. Risks

| Risk | Mitigation |
|---|---|
| the scope is large (153 obligations) and 1.0 never closes | priorities: P0 gates 1.0; each P1 or P2 is either done or moved to section 2 by an owner decision, never left open; most P0s are statements over existing machinery (fencing, identity, retry classes) rather than new theory |
| the consensus proof for every number of replicas is research | per-size explicit checks and IC3 certificates first, a parameterized proof after; the protocol kept to a published, proved design re-proved for VIZ |
| migration checks need the reachable states of two programs | the symbolic engine (0.3) and certified invariants of `P'` instead of its reachable set; a migration that cannot be checked is refused |
| the store format freezes in 0.2 without the fields 1.0 needs | F2, F3, F21: the generation, the program identity and the retention fields go in now |
| a fence cannot reach a peer outside VIZ, or a response to an external client | the fence at VIZ receivers is proved; for the others it is a named assumption, and naming their late effects is proved by tombstones (durable-op6.md section 6, the owner's decision O5) |
| a theory across keys (D9, re-keying links) does not close | such programs are refused with a code or reported as not verified, never checked weakly (n8-composition.md 10) |
| erasure and the audit chain conflict if designed apart | D-PRV-3 and D-E2E-9 designed together in 0.4 |
| monotonic clocks do not survive a reboot | the persisted high-water mark; a backward wall step is a breach |
| per-node clocks break timed system properties proved with one clock | the restriction to colocated systems stated in N8 now; per-node clocks before any multi-node claim |
| the costs of fencing, digests and identity checks | each is a few bytes per frame or one comparison per commit; measured within the durability class (roadmap 0.4, Measurement) |
| more implementations of the semantics drift apart | D-SYS-10's gate on every pull request; one step over an abstract domain in the long run |
| obligations drawn from general practice are misread for VIZ | every obligation is restated in the design document of its release, with its proof method, and reviewed by the owner before code |
