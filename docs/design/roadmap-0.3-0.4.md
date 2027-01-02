# VIZ 0.3 and 0.4: roadmap and scope

## What this document is

The scope of the two releases after 0.2, as the owner set it, with the architecture, the proof obligations, the
milestones and the open decisions of each. Two research studies of 2026-12-14 are its source. It is a roadmap, not a
design: each release gets its own design document, with every proof obligation stated, a method and a gate, and the
owner approves it before any code, as 0.2 did ([0.2-design.md](0.2-design.md)).

The rules of 0.1 and 0.2 hold for both releases:

- **Everything is proven.** A part whose proof does not close waits. It is not shipped weakened, and a check is never
  loosened to make it pass.
- **Verdicts change only on purpose,** with a regression update that a human reviewed (O5).
- **No runtime dependencies.** That includes Node's built-in `node:sqlite` (owner, 2026-12-14).
- **The explicit search stays the reference.** Every new engine or service is tested against it.

**Order** (owner): the remaining 0.2 items first, then 0.3, then 0.4. Two pieces of work can start earlier because
they have no code dependency: 0.3's solver foundations (M0) and 0.4's composition research (N8).

## 0.3: a symbolic backend

### Goal

Prove programs whose explicit state space is too large to visit: wide collections, loops whose bodies do not commute,
deep counters, many keys. Instead of visiting each state, the checker proves properties over sets of states. A step is
written as a transition relation `T(s, s')`. Verification uses bounded model checking (BMC) for violations,
k-induction and IC3/PDR for proofs, and CEGAR (counterexample-guided abstraction refinement) to keep the formulas
small.

**Owner decisions (2026-12-12):**

- **Own solver.** VIZ builds its own SAT solver, as fast as needed. There is no Z3 or other external solver at run time.
- **Every encoding is proven.** Each translation from a VIZ step to a formula has its own proof that it matches the
  step function, with the regressions that go with it.
- **The explicit search stays.** It remains the reference, with differential tests between the engines, as with E2
  and E4 today.

### Architecture

1. **Untrusted search, certified answers.** BMC, k-induction, IC3, CEGAR and the solver are search procedures. They
   need no proof, because their answers are checked:
   - **A violation** is replayed through `viz run` (the same `step.ts`), as E4 does with its witnesses today.
   - **A `proved`** comes with an inductive invariant `Inv`. A small certificate checker checks three facts against
     the full encoding: `Init ⇒ Inv`, `Inv ∧ T ⇒ Inv'` and `Inv ⇒ ¬Bad`. Each is a SAT query whose UNSAT answer comes
     with an LRAT proof, and a separate small LRAT checker verifies it.
   - **The trusted base** is then only the encoding (proven equal to the semantics), the certificate checker and the
     LRAT checker.
2. **One semantics, staged.** 0.1 rejected IC3 because it needed "a second semantics" of the whole language. Instead,
   the step is written once, on a fixed-shape state, over an abstract value domain `D`:
   - with concrete values, it is a stepper checked against `step.ts`;
   - with terms, it is the transition relation `T`.

   That the two agree is a lemma about evaluating the same code in two domains. The types enforce it: there is no
   JavaScript `if` on a symbolic value.
3. **Store the quotients, not the values.** The explicit engines already make every VIZ program finite with
   quotients proven exact. The encoding stores those quotients directly:
   - equality patterns for opaque values, keys and message ids (E1's renaming);
   - order patterns for ordered values (F6's ranks);
   - difference-bound matrices for time and timelines (E3, AT14, F6b);
   - bit-vectors for integers and dates (E2, E4).

   Every program is then a finite-state bit-vector system. IC3 and k-induction with simple-path constraints are
   complete for those, so no infinite-state theory is needed.
4. **One theory: propositional logic.** VIZ's own bit-blaster (reusing E4's circuits) feeds VIZ's own CDCL solver.
   IC3 needs incremental assumptions and unsat cores from it. LRAT output is needed only for the final certification
   queries, so proof logging stays out of the hot path. Arrays, uninterpreted functions and linear arithmetic are not
   built. Difference logic is optional, only to find timed violations faster, since violations are certified by
   replay anyway.

### What is in and out

| In 0.3 | Out of 0.3 |
|---|---|
| `--engine symbolic`, opt-in like `--engine bdd` | an automatic engine choice that depends on timing (a choice, if any, is a fixed rule of the program) |
| BMC, k-induction, IC3/PDR, CEGAR (localization, word-level abstraction of multipliers) | unbounded collections and the theory of arrays |
| VIZ's own CDCL solver, AIG with Tseitin, LRAT logging, an independent LRAT checker | a verified solver: answers are certified instead |
| certificates for every `proved`, replay for every violation | parallel or portfolio solving (a later measurement) |
| the whole language, in milestone order: integers, keys, collections, every property, dates, ordered values, timelines, time | properties across instances (D9): still research |

**Rough sizes (estimates, not measurements):**

- CDCL with assumptions and cores: 2,000 to 3,000 lines;
- AIG and Tseitin: about 800;
- LRAT emission: about 300;
- LRAT checker: about 300, kept apart from everything else;
- BMC and k-induction: about 600;
- IC3: about 1,500;
- certificate checker: about 300;
- optional difference logic: about 800.

The solver sits behind a DIMACS- and IPASIR-like interface, so that a C solver can cross-check its answers and
measure the speed gap in development tests, without becoming a dependency (D4).

### Proof obligations (proposed S1 to S9)

| Id | Statement | Gate |
|---|---|---|
| S1, layout | The abstraction `α` from layouts to states is defined on the well-formed layouts, `Init` is well formed, and `T` preserves well-formedness. | well-formedness proven by IC3 itself (certified) on every corpus program |
| S2, staging | Evaluating the step over terms and then substituting values equals evaluating it over values. | a lint that rejects JavaScript control flow on symbolic values; random terms |
| S3, simulation | For every well-formed state and action, the successors of `T` (through `α`) equal `step.ts`'s, up to E1's renaming and the order of conversations and collection entries. Runtime errors and violations are included, rule by rule. | **translation validation on every reachable state** of every corpus program the explicit engine finishes, plus random states of the differential generators |
| S4, unordered slots | Permuting conversation, collection or dedup slots is a bisimulation. | the S3 gate with shuffled slots |
| S5, pure externals | A frozen table of results is bisimilar to the memo with `forget`. | the S3 gate on the externals cases |
| S6, patterns | Equality and order patterns are complete invariants of renaming and ranks, and `T` depends only on them. | the S3 gate on the keyed and ordered cases |
| S7, time | The zone circuit computes the DBM operations; the reachable discrete states equal E3's. | differential against E3 and the region engine on the timed generators |
| S8, verdict | The verdict equals E2's under the contract of D1, and a violation replays at the reported length. | a three-way differential (E2, E4, symbolic) on every program |
| S9, certificates | `proved` only with the three certified queries accepted; `violation` only if `viz run` replays it. | mutated proofs and invariants are rejected |

What S1 to S9 buy: the search engines and the solver are outside the trusted base. A bug in them can cost speed or a
missing answer, never a wrong verdict.

### Milestones

Each milestone ends with its gate. A milestone whose proof does not close waits.

| Milestone | Content | Gate |
|---|---|---|
| M0, foundations | the solver with assumptions and cores, AIG and Tseitin, LRAT logging, the LRAT checker; no VIZ semantics | SAT competition and HWMCC subsets cross-checked against a C solver in development; mutated LRAT proofs rejected; a speed baseline recorded |
| M1, the staged step on E4's subset | integers, enums, booleans, plain ports, faults, non-pure externals; layout, `D`, the staged step, `α`; BMC only; proof documents S1, S2, S3 (for these rules) and S8 | S3 on every reachable state of the subset's corpus; three-way differential. First value: fast violations on wide programs |
| M2, proofs | k-induction with simple-path constraints, then IC3 and certificates (S9) | every proved program of the subset proved with a checked certificate |
| M3, opaque values, keys, collections | equality patterns, conversations, dedup, maps and sets, loops; S4 and S6 | S3 on the keyed, collections and broker cases; differential with the keyed and collections generators |
| M4, the rest of the discrete semantics | obligations, deadlock, goals, `always` amounts, `only if`, pure externals (S5), the cap of D6 | the whole untimed corpus |
| M5, dates, ordered values, timelines | calendar tables, order patterns, integer zones | S3 and S6 on those cases |
| M6, time | a direct encoding for BMC first, then zones for proofs; S7 | differential against E3 and the region engine |
| M7, CEGAR | localization per property, word-level abstraction of multipliers; measurement on every family | the gates of the milestones above still pass |

### Measurement

The metric is **time to the same verdict**, measured against the explicit engines and E4, with peak memory and the
time to check certificates reported apart. Scaling families, each with a proved variant and a violating one, grow
geometrically:

| Family | What grows | What it stresses |
|---|---|---|
| queues and faults | queue sizes, fault budgets | width; queue invariants |
| wide ranges | ranges up to 10^9 | data, where E4 already helps |
| wide arithmetic | `*` and `round_div` | multipliers; word-level CEGAR |
| keys | `max` | pattern size |
| dedup and the durable profile | `dup` on every port | copies |
| brokers | `dead_letter`, `redeliver` | counters |
| collections | capacity; commuting or not | orders as inputs |
| timers and entry timers | timers, deadlines over periods, leases | zones in bit-vectors |
| ordered values, timelines, dates | places, budgets, ranges | patterns, integer zones, tables |
| deep and narrow | a counter to K before the bad event | depth; IC3's strength |

Published model-checking benchmarks (HWMCC, SAT competition subsets) calibrate the solver and IC3 in development only.
The benchmark corpus and its per-pull-request tracking are being prepared during 0.2.

### Risks

| Risk | Mitigation |
|---|---|
| a CDCL solver in TypeScript is slower than C solvers by an unknown factor | measure in M0, before anything depends on it; typed arrays; the DIMACS interface keeps the gap measurable |
| IC3 lemmas on queues and patterns may be many and weak | canonical encodings, localization, symmetric lemmas, k-induction as a second engine; the families decide |
| the time encoding grows as n³ per step in the number of instant places | the direct encoding for violations; projection to active clocks |
| equality patterns grow quadratically with large collections | symmetric lemmas; localization |
| the symbolic engine cannot reproduce the explicit search's visit order | the verdict contract of D1 |
| the S3 proofs are long (one lemma per semantics rule) | translation validation on every reachable state makes a wrong lemma visible early |
| `step.ts` and the staged step diverge as the language grows | the S3 gate on every pull request; in the long run, one step over `D` (D5) |
| some literature was checked only by title | checked before any proof document cites it |

### Decisions pending for the owner

These are asked when the 0.3 design starts.

| Id | Question | Recommendation |
|---|---|---|
| D1 | The verdict contract of the symbolic engine | as E4's: the same result. For a violation: the same level, E2's kind and property among the failures found there, a fixed rule to report one, and a replayed trace of the same length. `"engine": "symbolic"`, no state count |
| D2 | The trusted base | the encoding (S1 to S9), the certificate checker and the LRAT checker; not the solver or the engines |
| D3 | The cap of D6 and other `inconclusive` results of the explicit search | the symbolic engine has no cap; an explicit `inconclusive` makes no claim in the gates |
| D4 | External solvers | in development tests only, behind DIMACS, to cross-check and measure; never at run time |
| D5 | One semantics in the long run | consider writing `step.ts` over `D` after M4, so that both engines share one step |
| D6 | The time encoding | the direct encoding for BMC, zones for proofs, regions as research |

## 0.4: native, proven queue, log and cache

### Goal

Applications built with VIZ no longer need Kafka, RabbitMQ or Redis. VIZ provides message queues and brokers, durable
logs and pub/sub, and caches and key-value state natively. They are written in VIZ, checked and run on VIZ's own
runtime, so the guarantee covers the application end to end, instead of stopping at an external component whose
behavior is assumed.

**Owner decisions:**

- **2026-12-13: proven native services.** Each native function is proven against the contract the checker assumes for
  it: delivery, order, at-least-once or exactly-once, capacity, and persistence across crashes. The fault model
  (crash, restart, disk) is explicit.
- **2026-12-14: single node.** A single-node 0.4 is acceptable. Proven replication comes later, in 0.5.
- **2026-12-14: wire compatibility.** 0.4 speaks the Kafka protocol, AMQP and RESP, so existing clients can talk to
  the native services.
- **2026-12-14: own storage.** `node:sqlite` counts as a runtime dependency, so it is not allowed. Storage is VIZ's
  own code, already for 0.2's durable runtime (O1 revised the same day).
- **2026-12-14: end-to-end properties ship in 0.4.** An example is "no confirmed message is lost from producer to
  consumer". The composition theory (N8) is on 0.4's critical path.

### Why: what the three systems promise

What they promise is less than their reputation, and their failures cluster where a guarantee rests on something
unproven: a replication protocol under partition, a transaction protocol, or the disk's `fsync`.

| | Kafka | RabbitMQ | Redis |
|---|---|---|---|
| order | per partition | per queue, broken by other consumers' requeues | per stream; none between keys |
| an acknowledged write is | in every in-sync replica, not fsynced | on disk (classic) or fsynced by a quorum | in memory; on disk by the AOF policy |
| loses acknowledged data when | every in-sync replica loses its page cache; unclean election | the quorum is lost; dead-lettering in transit (at-most-once by default) | failover, partition, crash with `everysec`, eviction |
| delivery | at-least-once; exactly-once Kafka to Kafka with transactions | at-least-once with confirms and manual acks | at-least-once on streams |

Public analyses found acknowledged writes lost in each of them at some version, and flaws in Kafka's transaction
protocol in 2022 and 2024.

### What VIZ models today, and the gaps

VIZ today models the consumer's view of a broker, not the broker itself:

- **Modelled already:**
  - the broker contracts of F9 (`Deliver` with `Ack` and `Nack`, `Publish` with `Rejected`, `redeliver`, `dead_letter`);
  - loss, copies and reordering with budgets;
  - `dedup` and `idempotent`;
  - the crash reduction of the durable profile (F10, proved by PO1 in 0.2);
  - per-entry time limits in maps.

  The spec says that a real broker behaving like its declared row is "an assumption, which no proof covers".
- **Missing:**
  - The broker is never a component, so no property links a producer's confirm to a consumer's delivery.
  - There is no order across messages and no cumulative commit, so Kafka-style consumption cannot be described.
  - There is no conditional loss: retention, `drop-head`, eviction.
  - There is one instance only, so consumer groups, fan-out and end-to-end properties cannot be described.
  - `dedup` records last only in memory, while a broker may redeliver after hours.

### The services and what each proves

| Service | Proven guarantees |
|---|---|
| **Queue** (Q1 to Q8) | no loss after confirm; at-least-once, and no delivery after `Ack` except a copy already in flight; dead-lettering exactly at the limit, once; backpressure instead of silent drop; FIFO per group key up to redelivery; a prefetch window; time limits with dead-lettering; exactly-once enqueue with producer ids |
| **Log** (L1 to L7) | dense offsets that never change and reads that are prefixes; cumulative commit; atomic consume-transform-produce when colocated; retention visible to readers (`~Truncated`), never a silent skip; compaction that keeps the last value per key; a single writer per partition |
| **Cache / key-value** (C1 to C5) | linearizable per key; eviction as a declared freedom (`evict`: a miss, never a wrong value, so any eviction policy is correct); a time-limit bound on staleness; a version that closes the cache-aside race; no durability unless declared |

**The colocated mode is the strongest early result.** The user's components and the native services share one durable
runtime and one store, so consume-transform-produce is one local transaction, with no transaction coordinator.

**Many Redis uses disappear rather than being replaced.** Counters, sessions, rate limits, idempotency keys and locks
are the state of a `per` instance: linearizable per key, durable from 0.2 on, and checked.

**New language forms.** Each gets a semantics rule in the spec, a library model with a bisimulation to the native
service, and a differential test:

- `rewind`: redeliver everything after the last commit;
- `evict`;
- ordered delivery across conversations;
- `~Expired` and `~Truncated`;
- `Reject`: dead-letter at once;
- a `redelivered` field.

### Architecture

- **Two layers.**
  - **Control logic in VIZ:** a queue, a log partition, a group coordinator and a cache shard are `per` instances in the
    standard library, checked with `viz check` and compiled with `viz gen`. The cutoff theorem (cutoff-proof.md) covers any number of them.
  - **Data in the runtime:** message bodies are opaque values whose bytes live in the storage engine.
- **Storage: VIZ's own engine from the start.** `node:sqlite` is not allowed, so there is no SQLite phase. The engine
  is log-structured:
  - segment files with a checksum per record;
  - group commit, acknowledged only after `fsync`;
  - recovery that truncates a torn tail;
  - compaction by rewrite and rename;
  - a panic on any `fsync` error.

  It implements the store interface of the 0.2 durable runtime, so PO1 and PO2 hold above it. The differential
  reference is an executable in-memory model of the same interface, as Amazon's ShardStore uses, not SQLite.
- **Durability.**
  - **Proven:** a write is acknowledged only after it is durable.
  - **Monitored:** checksum failures, PO2's manifest chain, and timer lag.
  - **Assumed and named:** `fsync` is honored, the disk returns what it accepted, and the host.
- **Replication:** none in 0.4's proven core. An asynchronous backup by log shipping may be offered, labelled as
  unproven. Raft written as a VIZ program is 0.5's research.
- **Interfaces.**
  - **Colocated:** in process, one store. This is the first mode and the strongest.
  - **HTTP:** the existing adapter, for control traffic and tests.
  - **VIZ's own binary transport:** batches, producer id and sequence, and credit-based flow control equal to the
    contract's window.
  - **Wire compatibility:** the Kafka protocol, AMQP 0-9-1 and RESP, each as an adapter in front of the native
    services.

**Wire compatibility (proposal, from the owner's decision).**

- **Mapping:** each adapter maps a declared subset of its protocol onto the native contracts. Kafka produce and fetch
  with offsets and consumer groups map onto the log. AMQP publish, confirm, consume, ack and nack map onto the queue.
  RESP strings, hashes, expiry and streams map onto the cache and the log.
- **Outside the subset:** a request is refused with the protocol's own error, never emulated with weaker guarantees.
  Kafka transactions between clients and a coordinator, AMQP exchanges beyond direct and fanout, and Lua scripts in
  RESP are examples. The documentation lists the supported subset of each protocol.
- **Proof:** the adapter is a translation like the HTTP adapter, so it gets its own obligation (N9 below). What the
  client library does is the client's own; the proof covers what the server promises on the wire.

### Proof obligations of "proven end to end"

| Link | Obligation |
|---|---|
| the services' models are correct | **N1:** the library components verified by `viz check`, with a parametric argument for capacities (the logic reads a capacity only as "full or not") |
| model to code | PO17 (0.2) |
| code under crashes | PO1, PO2 (0.2) |
| batching | **N3:** a batch committed once equals its steps committed one by one |
| the storage engine | **N4:** crash refinement of the store interface, gated by exhaustive crash points and power-loss emulation (LazyFS) |
| the service behaves like the contract the user was checked against | **N5, contract refinement:** every trace the native service produces on a port is one the user's component was checked against. It replaces the spec's "assumption, which no proof covers" |
| the transport | **N6:** correlation and copy recognition, as PO12 |
| fault budgets | **N7:** real faults stay within the declared budgets (monitored), or a copy-insensitivity theorem makes the budget irrelevant on `dedup` ports |
| end-to-end properties | **N8, composition:** a `system` declaration, a per-message-key cutoff for pipelines of `per key` components, and assume-guarantee for the rest |
| the wire adapters | **N9 (proposed):** each adapter refines the native contract: every exchange on the supported subset of the protocol maps to a trace of the contract, and anything outside the subset is refused |
| the logs | PO4 (0.2) |

The deliverable sentence of 0.4: **the native services behave like their contracts (N5), end-to-end properties hold
across the components that use them (N8), given the named disk assumptions and the declared budgets (N7).**

### Milestones

| Milestone | Content | Gate |
|---|---|---|
| M0, design | the 0.4 design document, with N1 to N9, each with a method and a gate | owner approval |
| M1, queue | the forms the queue needs (`Reject`, `redelivered`, `~Expired`, a prefetch that withholds); the queue component with Q1 to Q8 (N1); colocated mode on the own storage engine, first version, with the in-memory reference model (N4 gate: crash points) | Q1 to Q8 proved; conformance and fault injection pass on queue workloads; a baseline published with its durability class |
| M2, contract refinement | N5 for `Deliver` and `Publish`; N7; `dedup` retention tied to the redelivery horizon | N5 reviewed; differential both ways at 0 differences |
| M3, log | `rewind`, ordered delivery across conversations, the log partition and group coordinator (L1 to L7), exactly-once consume-transform-produce when colocated | L1 to L7 proved; Jepsen-style runs with no lost, duplicated or reordered effect with group `fsync` |
| M4, cache | `evict`, the cache component (C1 to C5), a guide on the Redis uses that become instance state | C1 to C5 proved; the cache-aside race found by the checker without a version, excluded with one |
| M5, performance | batching (N3), the binary transport (N6), the storage engine's full crash-refinement proof (N4) | LazyFS and crash-point runs at 0 acknowledged-then-lost; benchmark targets reported |
| M6, wire compatibility | the Kafka, AMQP and RESP adapters on their declared subsets (N9) | each protocol's own client test suites pass on the subset; refusals checked outside it |
| N8, composition | starts at M0, in parallel; required for the release | an end-to-end property proved for the queue-worker example and its producer: S1 to S3 and L of docs/design/n8-composition.md, section 7.2 (every confirmed job applied or parked exactly once, never both, never dead-lettered), in place of "every confirmed job is processed with effect exactly once", which is false when the job's external can fail forever (owner decision Q2 of that document) |

0.4 is released only when N8 closes (owner: end-to-end properties ship in 0.4). If it does not close in time, the
release waits. It does not ship with N8 as an assumption.

### Measurement

Every result belongs to a durability class, and results are compared only within a class:

- D0: memory;
- D1: page cache;
- D2: group `fsync`;
- D3: replicated.

VIZ competes in D0 to D2 on a single node. The others' D3 results are context only.

| Area | Workloads | Tools |
|---|---|---|
| queue | work queue, fan-in, poison messages, consumer crash, backlog, time limits | PerfTest, OpenMessaging Benchmark |
| log | the OpenMessaging workloads, exactly-once consume-transform-produce, catch-up reads, compaction, group churn | OpenMessaging Benchmark with a VIZ driver |
| cache | YCSB A, B and C; cache-aside staleness; eviction pressure; time-limit churn | YCSB, memtier_benchmark |

- **Metrics:**
  - throughput at the highest sustainable rate;
  - open-loop latency from p50 to max;
  - CPU and memory per message, write amplification and recovery time;
  - exact counts of lost, duplicated and reordered messages under faults;
  - the cost of the proof itself.
- **Faults:** one harness for all systems: `kill -9` at commit boundaries, power loss (LazyFS), failing `fsync`,
  network faults, clock jumps.
- **Targets:** set after the first baseline, as ratios to a tuned competitor in the same class. They are reported, not
  promised.

### Risks

| Risk | Mitigation |
|---|---|
| **composition (N8) does not close**, and the release waits on it | the per-key cutoff first (narrow, close to the existing theorem), then assume-guarantee; bounded product checks with 0.3's engine, reported as bounded, as evidence only |
| capacities: a library proven at a small capacity, configured with millions | the parametric argument of N1, or 0.3's engine with the capacity symbolic; until then the verdict states the capacity it covers |
| the storage proof (N4) is research-scale (FSCQ, Yggdrasil) | ShardStore-style gates first (reference model, every crash point, LazyFS), with the proof following |
| `fsync` and disk integrity cannot be proven | panic on `fsync` error, checksums monitored, the assumption named in every verdict's ledger |
| no high availability on a single node | said plainly in the docs; replication in 0.5 |
| real retries make unbounded copies; the model's budgets are bounded | N7: copy-insensitivity, or a monitor that reports a breach |
| the wire protocols are large, and clients expect features outside the subset | refuse outside the declared subset; document it; N9 covers only the subset |
| speed: interpreted handlers and one commit per step | separate control and data paths, batching (N3), the binary transport; until M5, compete on proof, not speed |
| the clock: time limits, leases and retention rest on it | a monotonic clock for durations, lag monitored, wall clock only for dates |
| scope: three products | in order of value: queue, then log, then cache |

### Open questions

- **The supported subset of each wire protocol,** decided in the 0.4 design document.

**Decided: the store of 0.2.** The 0.2 durable runtime uses VIZ's own storage engine too (owner, 2026-12-14,
replacing O1's SQLite). PO1 and PO2 are proved against it, with the in-memory reference model. 0.4 then builds on that
engine instead of starting one: its M1 adds what the services need, and M5 completes the crash-refinement proof (N4).

## Dependencies between the releases

- 0.4 rests on 0.2's PO17 (generated code), PO1 and PO2 (crashes) and PO4 (trace checking). Its code waits for them;
  its design (M0) and the composition research (N8) do not.
- 0.4 does not need 0.3 before M1. 0.3's engine helps 0.4 with capacities and bounded product checks, reported as
  bounded.
- What 1.0 adds after 0.4, replication in 0.5 included, and what it asks of 0.2, 0.3 and 0.4 now, is scoped in
  [roadmap-1.0.md](roadmap-1.0.md) (a draft for review).
- The speed work of 0.2 (item 11: the byte encoding, sharing per field, copying only what a step changes, and next a
  fixed layout per program and a parallel search) speeds up every gate of both releases. Each of those gates runs the
  explicit engines on the corpus.
