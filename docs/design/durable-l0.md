# Item 1, lemma L0: the thin runtime refines the model (the proof)

Milestone M2 of item 1 (docs/design/durable-proof.md, section 9): open problem OP-0, lemma L0 of durable-proof.md 4.5,
stated precisely and proved, with its bounded check G7 (`packages/vizlang/test/durable-l0.ts`). **Status: draft for
review.** L0 closes with conditions. Writing the proof found six places where the runtime does not do what the model
does (section 7, L0-F1 to L0-F6), and its review a seventh (L0-F7): two of them make L0 fail for the HTTP adapter as
it is (L0-F1, a message counts toward `queue` until its settlement is processed, after the peer may have acted on it;
L0-F2, the adapter hands the messages of one queue to the network concurrently and retries each on its own), one is an
environment bound of the model that the runtime does not enforce (L0-F3), two are known limits that L0 names as
conditions (L0-F4, L0-F5), one is a report that differs from the model's (L0-F6), and one is a range check that the
runtime makes on its own values where the model makes it on the translated ones (L0-F7, condition C5). Each has a
reproduction, run against the code, and a proposed fix; none is fixed here.

The proof is written by inspection and induction, in the style of po17-lemmas.md, and cites functions by name. It is
about the code at commit 92a89fd (unchanged at 6d51c67, where the review's additions were checked):
`packages/vizlang/src/runtime/index.ts` (`Runtime` and its methods), `packages/vizlang/src/runtime/http.ts`
(`serveHttp`), and `packages/vizlang/src/run/step.ts` (`Semantics`). PO17 (po17-proof.md, po17-lemmas.md, po17-o7.md)
is taken as proved: the handler the generated module runs computes the interpreter's handler (its variables, sends,
timer operations, calls and errors), so inside `Semantics.step` the runtime and the model run the same handler. L0 is
about everything around it.

## 0. The results in brief

- **The statement** (Theorem L0, section 5). For every execution of the 0.1 runtime on one entity, in an environment
  that satisfies E1 to E5 and under the conditions C1 to C5, there is a run of the model `M(P)` such that, after every
  transition of the runtime, the abstraction `α` of the runtime's instance (section 4) is the component part of the
  run's last state, every step the runtime commits is a `deliver`, `timer` or `timeout` of the run (after an
  `advance` and the counters' moves) with the same outcome, events and calls, and every step the runtime refuses is
  either the model's violation from `α` or changes nothing (no model action).
- **The mapping that makes it hold** (section 3): a message a peer sends enters the model when the runtime takes it (a
  *late send*: `env_send` right before its `deliver`), and a message the component sent leaves the model's queue when
  the transport settles it, or earlier, right before the runtime takes a message that the peer could only send after
  taking it, or when the transport settles a later message of the same queue (a *lazy receipt*). With it, the queues
  to the component are empty in `α` between steps, and the model's `tidy` and `dedup` rules, which read those queues,
  agree with the runtime's (lemmas T and D). The mapping of durable-proof.md 4.4 (a send enters the model when the
  peer sends) does not give L0: a peer's send may not be enabled in the model at that moment, and a rejected message
  would have to be the model's rule 4, which needs it.
- **Renamings** (lemma R, section 4.2): the runtime's `new` values, `dedup` ids, instance key, instants and timeline
  counters are the model's up to a bijection on opaque values, a bijection on ids, and a translation of each clock's
  origin; the step function commutes with each.
- **Where it holds without condition**: routing (one instance per entity, one step at a time), the protocol gate, the
  `max` refusal given C3, rule 3's discard, the `dedup` replay given C1, key exchange, timers and timeouts with their
  generations, the clock, the counters given C5, the monitors, and the refusals.
- **The bounded check** (G7, section 8): the reference explorer's runs on every example and every conformance case
  (48 programs, 29,372 runs), played on the model and on the runtime side by side, `α` compared strictly 78,968 times:
  no difference, with the checker's step function and with `viz run`'s; every external call of the runtime matched
  the model's by external and arguments (2,766 calls). A second mode reproduces the seven findings.
- **Corrections for durable-proof.md** (section 9): EA1 is not "nothing"; case 5 of 4.6 (a rejected original) is a
  stutter, not rule 4; case 8 must exclude the refusals for the host's errors, which are not model violations; `α`'s
  queues from the component are those the transport has not settled, less the lazy receipts.

## 1. Scope

### 1.1 What L0 is about

The 0.1 runtime runs one instance per entity, a step at a time, and around each step it does what the model's other
rules do: it builds the state the step starts from (the message arriving in its queue, a conversation opened), it
numbers ids and tells copies, it keeps `dedup` records and prunes them, it reads the clock and the counters, it
schedules timers and timeouts with generations, it holds the messages it sent until the transport settles them, and it
forgets closed conversations. L0 says that all of this, with the handler, is a run of the model.

Per instance: instances share nothing (`Runtime.instances`, one `Instance` per entity), and 0.1's cutoff theorem
carries a statement on one instance to many. Everything below is about one entity `x`.

### 1.2 What L0 is not about

- **The handler.** PO17's theorem V13 (po17-lemmas.md) says that `componentImpl(g).run` with the generated handler and
  `DslComponent.run` give the same result for the same input; `Semantics.step` calls `impl.run` once per step (PO9,
  Q2). In this document `Semantics.step` is one function, whichever implementation it is given.
- **Crashes and the store.** L0 is the runtime without crashes, its state in memory. Theorems 1 and 1' of
  durable-proof.md add crashes on top of it.
- **Whole-run checks.** Obligations, deadlock and goals are checks on runs (`Semantics.checkState`); the runtime does
  not evaluate them, and L0 says nothing of them. Refinement keeps them only as far as a run of the runtime is a run
  of the model (section 5.3).
- **`for each` monitors.** The runtime never starts watching a key (`Watch` without `fork`: every choice is false).
  That is one run of the model's monitors (the run in which no monitor watches), so the refinement holds; the runtime
  detects fewer violations than `viz check` explores, as docs/limitations.md says.

## 2. The two sides

### 2.1 The model

`M(P)` is the transition system of `Semantics` (step.ts) with the options `viz check` gives it for the program
(`check/keyed.ts`): no `keepRecords` (a `dedup` record goes once no copy of its message can arrive, `tidy`), no
`keepMemo` (a memo entry goes once an opaque or ordered argument of it is nowhere in the state, `forget`), no `fresh`
(a `new` value is the smallest `#n` absent from the state, `freshValue`), no `epoch`. `viz run` (run/run.ts) differs
only by `keepMemo: true` and by where a run with date clocks starts (`dateStart`); section 8 checks both.

States are `State`s. The **component part** of a state is: `v`; `mv`; for each conversation of `cv`, its key `k`, `o`,
`mv`, `te`, `rd`, `nk`; the queues from the component (`co`, and each conversation's `co`); `mon`; `goal`; `ik`; `dd`;
`px`; `now`, `tm`, `tc`, `dk`, `tl`. The **environment part** is: `ev` (the peers' protocol states, also each
conversation's), the queues to the component (`ci`, each conversation's), `last` (also each conversation's), `fb`.

A **visible** step is a `deliver`, `timer` or `timeout` that runs a handler or refuses an opening (its events are not
empty); the others (`discarded`, `rejected`, `replayed`) are **invisible**.

### 2.2 The runtime's configuration

The runtime's state for `x` is the `Instance` of `Runtime.instances` (none before the first entry), plus, outside it,
the transport's messages and the host's scheduled firings. An `Instance` holds `state` (a `State`), `inflight`,
`seen`, `exch`, `gen`, `due`, and the ledgers of PO11 (`late`, `lagged`, `outside`, `read`). Only `state` is the
model's; the rest is the runtime's bookkeeping, and five invariants tie it to `state`. Each holds after every entry
returns (or throws), by induction over the entries of section 2.3.

- **I1 (nothing waits to be delivered).** Every queue to the component of `state` is empty: `ci[i] = []` and
  `c.ci = []` for every conversation. Base: `Semantics.initial`. Step: only `receiveIn` puts a message there, into the
  copy `s` it passes to `apply`; `Semantics.deliver` takes it first thing (`take`, index 0, since the runtime's action
  has no `index`), whatever the outcome (discarded, replayed, rejected, refused or received); a refused step commits
  nothing; `brokerReply` only filters `c.ci`. `fireIn`, `timeoutIn`, `tickIn` and `settleIn` push nothing.
- **I2 (the environment part is constant).** `ev[i]` and each `c.ev` are the contract's initial state, `last[i]` and
  each `c.last` are null, `fb` is the declared budgets. Base: `initial`, and `receiveIn`, which creates a conversation
  with `ev: p.contract.initial`. Step: only the environment's rules (`env_send`, `env_receive`, `lose`, `dup`,
  `resend`, `redeliver`) and `take` with an index above 0 write them; the runtime takes none of those actions and
  never gives an index. `tidy` sets an `ev` to the initial state only when it is final.
- **I3 (in flight is the queue).** For every queue from the component, `inflight.get(qkey)` lists one id per message
  of the queue in `state`, in the same order. Base: both empty. Step: `apply`'s `emit` appends one id per message the
  step appended to the end of the queue (the `!` events give the sends in order, `sendPlain` and `sendConv` push at
  the end; a replay's copies are the queue's new tail, counted by `fresh`); `settleIn` removes the id at index `k` and
  the message at the same index of the same queue; a `timeout` drops both (`inflight.delete`, and `Semantics.timeout`
  splices the conversation); `tidy` drops a conversation only when its `co` is empty; `brokerReply` leaves `co` alone.
- **I4 (ids).** `seen[i]` holds, for a `requires` port and a `dedup` port, every id the port took in a committed step
  (or in an attempt still going on), each with a distinct number. `receiveIn` records a new id with `seen.size + 1`
  and `forget` removes it again unless the step commits (`att.committed`); since no other entry runs on the instance
  in between (`exclusive`), the removed id is the last numbered, and the numbers stay distinct.
- **I5 (conversations).** Every conversation of `state` has `o = 1` or a non-empty `co`. `tidy` (called by
  `Semantics.step` after every `ok` step and by `settleIn`) keeps exactly those with `o = 1` or `ci` or `co`
  non-empty, and `ci` is empty (I1).

### 2.3 The runtime's transitions

Every change of the runtime's state for `x` is one of the entries below, each inside `exclusive(x, ...)` (an entry on
`x` while another is going on throws `runtime.reentrant_delivery` before it reads or records anything: a transition
that changes nothing). The cases of each entry, by the code that decides them:

| # | Entry and case | Code | Commits | Kind |
|---|---|---|---|---|
| T1 | `receive`: unknown port or message, a value outside its type, no key on a keyed port | `message`, `receiveIn` | nothing | BadMessage (thrown) |
| T2 | `receive`: a reply of a closed exchange (`opts.key` is not `exch[i]`) | `receiveIn` | the counters' reading | discarded |
| T3 | `receive`: the clock outside the date clocks' ranges | `outsideDates`, `receiveIn`, `apply` | the ledger `outside` | refused, a breach of A3 |
| T4 | `receive`: a timeline value outside its window | `receiveIn` | the counters' reading | rejected (L0-F6) |
| T5 | `receive`: the step function's `deliver` | `receiveIn`, then `apply` | see T9 to T12 | |
| T6 | `fire` / `timeout` of a stale generation | `fire`, `fireIn`, `timeout`, `timeoutIn` | nothing | discarded |
| T7 | `fire` / `timeout` of the current generation | `fireIn`, `timeoutIn`, then `apply` | see T9 to T12 | |
| T8 | `tick` | `tickIn` | `now`, `dk`; the ledgers | time passes |
| T9 | `apply`: the clock went back; the host fired too early (`disabled`); an internal error | `passTime`, `apply` | nothing (`forget`) | thrown |
| T10 | `apply`: the host's external answered with an error, or not a boolean, or impurely (`checkPure`), or the adapter's delivery was reentrant | `apply`'s `answers`, `AnswerStop` | nothing (`forget`) | refused, `runtime_error` |
| T11 | `apply`: `Semantics.step` gives `violation` | `apply` | nothing (`forget`) | refused, the step's violation |
| T12 | `apply`: `Semantics.step` gives `ok` | `apply`, `prune`, `reschedule` | `r.state`; ids; `inflight` | the step's outcome |
| T13 | `settle` of a message in flight | `settleIn` | the queue less the message, `tidy`, `prune` | settled |

In every case that reads the clock or the counters, the reading is kept even when the step is not: `observeLines`
moves `tl` to the reading at once (T2 to T5, T7), and `passTime` moves `now` and `dk` in the copy that T12 commits.
`passTime` also reports each owed timed response past its bound (`onViolation`, a property violation) and each
deadline past its lag (a breach of A1); T8 reports the same, and a step after a breach of A1 still commits.

## 3. The mapping: late send, lazy receipt

The model's environment is a peer per port that follows its contract (`ev`), a network that keeps each queue in order
within the declared faults, and queues to the component that hold what the peer sent and the component has not taken.
The real environment has the same parts, but they are not observable at the moments the model needs: the runtime sees
a peer's message only when it arrives, and a peer's taking of a message only when the transport settles it. L0 is
proved with a run `ρ` of the model built along the runtime's execution by two rules.

- **Late send.** A message a peer sends enters `ρ` when the runtime takes it in a committed step: T12 for a delivery
  is `ρ`'s `env_send` of the message followed at once by its `deliver`. Until then it is the network's, and not in
  the model. A message the runtime never commits a step for (T1 to T4, T6, T9 to T11) never enters `ρ`.
- **Lazy receipt.** A message the component sent leaves `ρ`'s queue by `env_receive` (or `lose`) at the latest when
  the transport settles it (T13), and earlier in two cases. (a) The runtime takes a message that the peer could send
  only after taking it: then `ρ` takes `env_receive` of the first messages of that queue, as few as make the peer's
  send enabled, right before the `env_send`. (b) The transport settles a message while some earlier messages of its
  queue, which the peer took or the network lost before it, are still unsettled; on a queue that keeps its order (no
  `order none`, no `reorder` budget), by E2, that is every earlier unsettled message. Then `ρ` takes, in the queue's
  order, the `env_receive` or `lose` of each of them, as the network did, right before the settled message's own. The
  set `G` holds the messages so received or lost in `ρ` and not yet settled. `settle` does not say whether a message
  was taken or lost, so the runtime's state is the same whichever `ρ` takes; `ρ` follows what the network did, which
  exists though the runtime does not see it.

The late send is what makes the queues to the component empty between steps in `α` (I1), so that the model's rules
that read those queues (`tidy`'s entry rule, the `dedup` records' rule, `forget`'s presence test, `freshValue`) read
in `α` what the runtime's state holds. It also makes copies cheap: a copy that the runtime discards or answers from a
record is not in `ρ` at all (section 6.5). The lazy receipt is what lets a peer's reply be enabled in `ρ` when the
runtime takes it; `G` is where the runtime and the model can part (L0-F1).

Both rules choose among the runs of the model: neither adds a behavior. The model allows any delay of `env_send` and
`env_receive` (no rule must be taken, durable-proof.md 4.1), and the order of independent actions of different queues
is free.

## 4. The abstraction

### 4.1 `α`

For a configuration `K` (the instance `I` of `x`, the set `G`, the run `ρ` so far), `α(K)` is the `State` with:

- **the component part**: that of `I.state`, renamed by lemma R (section 4.2), with these differences:
  - each queue from the component (`co[i]`, `c.co`) without the messages of `G` and without the runtime's copies
    (`d: 1`, the copies of a replay); a conversation that is then neither open (`o = 1`) nor holds anything from the
    component is left out, as `tidy` leaves it out;
  - `dd`: the records of `I.state.dd` that the model keeps in `α` (`tidy` without `keepRecords`, evaluated on `α`:
    on a plain port the record of the client's `last` message, on a keyed port the record of the conversation's
    `last` or `rd`), each id renamed by `σ`;
  - `px`: the model's memo along `ρ` (a ghost of the proof, lemma M: it differs from `I.state.px` only in entries
    whose values are in `last`);
  - with date clocks, a timer waiting for a date is written the model's way (`tm[k] = null`, `dk.ta[k] = {c, d}`)
    where the runtime arms it at the first instant of its unit (`epoch`, `handle`);
- **the environment part**: `ci` empty; `ev`, `last`, `fb` as `ρ` left them.

Before the instance exists, `α(K)` is `Semantics.initial` (the runtime's `instance` creates exactly that, with the
instance key and the clock: lemma R).

### 4.2 Lemma R (the renamings)

The runtime's state is the model's up to four renamings, each fixed along the execution:

- **π, opaque values.** The runtime's `new` gives a value that never repeats (`#` and a UUID, or the host's), the
  model's the smallest `#n` absent from the state and from the step's earlier values (`freshValue`); the runtime's
  instance key is `Runtime.instanceKey(entity)`, the model's `#1`. π maps each value present in `I.state` to the one
  present in `α`; it changes only when a value leaves the state, and then only for that value.
- **σ, `dedup` ids.** The runtime numbers a port's ids 1, 2, ... in the order first taken and never again (I4); the
  model gives a message, at `env_send`, the smallest id absent from the state (`freshId`). σ maps the runtime's number
  of a message taken in a committed step to the model's id of the same message in `ρ`.
- **τ, time.** The runtime's instants are its clock's, in ms; the model's start at 0. Without date clocks τ is the
  identity and `ρ` starts with `advance` to the instant at which the instance was created (`instance` sets `now` from
  the clock; nothing is armed before, so the `advance` is enabled). With date clocks τ subtracts the first instant of
  the clocks' ranges (`Clocks.from`), and `ρ` starts as `viz run` starts a run there (`dateStart`), then advances to
  the instance's creation.
- **η, timelines.** The runtime takes a timeline's first reading as the instance's start, not as a move
  (`observeLines`, `read`); the model starts each counter at 0. η subtracts the first reading from the counter and
  from every value of that timeline in the state.

*Proof.* (π) In `Semantics` and `DslComponent`, an opaque value is compared only with `===` (`convIndex`, the `dd`
lookup, the collections of impl.ts, which keep insertion order, the monitors' bound values, the memo's arguments, the
`for each` key); it is created only by `new` (`handle`'s `fresh`) and by the environment; and the only reads of the
set of values present are `freshValue` and `forget`, which ask "absent from the state". A bijection on values that
maps values present to values present therefore commutes with every step, and two values that are each absent from
their state are interchangeable as the result of `new`. The externals' results are the model's choice (any boolean)
and the memo is keyed by the values themselves, so π maps a call and its memo entry together. (σ) Ids are read only by
`===` (`deliver`'s record lookup, `tidy`'s record rule, `original`, `orphan`) and created only by `freshId` (an
environment action) and the runtime's numbering; the same argument. (τ) The step function reads instants only through
the clock (`ConcreteClock`: `make(off) = now + off`, `test` compares, `window` adds an offset), `advance`,
`invariants` and `alarms` (differences `now - h`), and `syncDates`; all but `syncDates` commute with a translation,
and with date clocks τ is the fixed translation that makes the model's instants the runtime's relative to
`Clocks.from`, which is what `syncDates` with `epoch` and the model's `advance` compute alike (the date units of
`dk.t` are the same, the ends of the units `dk.h` translate). A timer at a date: the model arms it at its unit's
boundary (`boundary`, at the instant `dk.h` of the end of the unit before), the runtime at `absStart + d * g`
(`handle`, `epoch`), the same instant; between, the model's `tm[k]` is null and the runtime's is that instant, and
both forbid time to pass it beyond the lag (`invariants`; the model's `dk.h` is urgent). (η) The step function reads a
counter only through `lineClocks` (`make` adds an offset, `test` compares big integers) and `deliver`'s window (`h +
o`); all commute with a translation, provided every value is an exact integer (at most 2^53 − 1 in size) on both
sides. The runtime checks that of its own values only: each reading (`readLines`), each value on the wire
(`message`), each value a handler makes (`make`, `Disabled`); the model checks it of the translated values (`move`,
`make`, the window in `deliver`). A value exact in the runtime can be beyond 2^53 after η: the readings −(2^53 − 1)
and then 2^53 − 1 are both exact, and the second, translated, is not (L0-F7). C5 excludes it. Under C5, a move of the
runtime's counter whose amount is beyond the exact integers is several moves of `ρ`, each exact (a move forward is by
any whole amount, and a move back is at most R). The converse, a value exact in the model and not in the runtime,
makes the runtime throw or refuse (T9), which is no action of `ρ`. The model's budget of moves back is spent only by
`move`; a move before the first step is no move in the runtime, so η's model run has none. ∎

## 5. The statement

### 5.1 The environment

- **E1 (peers follow their contracts).** Every message a peer sends is one its contract allows in the peer's protocol
  state, given the messages the peer has taken. (durable-proof.md 4.2 has "EA1: nothing": section 9.)
- **E2 (the network).** Each queue is delivered in the order it was sent, unless the contract is `order none` or has a
  `reorder` budget; losses stay within the `loss` budgets; a message the transport reports lost was not taken.
- **E3 (identity).** Every message carries an id (`receive`'s `id`, the `Message-Id` header), the same for the
  original and its copies and distinct for distinct messages, and, on a keyed port, its conversation's key.
- **E4 (copies).** A copy of a peer's message that reaches the runtime is, on a `provides` port without `dedup`, a
  copy of the client's last message on its queue within the port's `dup` budget (or it never reaches the runtime: the
  HTTP adapter answers a repeated `Idempotency-Key` from its cache); a peer ignores the copies the runtime sends (a
  replay's copies, durable-proof.md EA4), or acts on them within the port's `dup` budget.
- **E5 (the host).** The host fires a timer or timeout with the generation it was given, not before its deadline
  (`fire`, `timeout`), within the lag of it (otherwise A1, reported); its clock does not go back (otherwise refused);
  each external is a predicate (no effect).

### 5.2 The conditions

- **C1 (`dedup` retention).** On each `dedup` port, every record the model keeps is among the port's 64 newest
  records in the runtime: while the model keeps the record of a message, at most 63 newer records are made on its
  port (one for each message the port takes in a committed step; `prune`, `DEDUP_KEEP`; L0-F4). A bound on the
  number of records the model keeps at once is not enough: `prune` keeps the port's 64 newest records whatever their
  conversation, so a record the model keeps falls out after 64 newer ones that the model has already dropped (L0-F4,
  "two keys").
- **C2 (pure externals).** A `pure` external answers alike for alike arguments across the steps of an instance
  (L0-F5). `checkPure` tests it within a step only.
- **C3 (openings).** No opening of a conversation on a keyed port reaches the runtime while the port has `max + 1`
  conversation entries in `α` before it (L0-F3).
- **C4 (settlement).** `G` is empty at every step that sends on a queue. A message joins `G` in two ways (section 3):
  the peer acts on it before its settlement is processed (case (a), L0-F1), or the transport settles a later message
  of its queue first (case (b), L0-F1 "out of order"). So C4 asks that the transport settle a message before the
  runtime takes any message that the peer sent after taking it, and settle the messages of a queue in the order the
  peer took them, before the next step that sends on the queue. The in-process runtime meets it when the host calls
  `settle` as soon as the peer takes a message, in that order; the HTTP adapter does not, and does not meet E2 either
  (L0-F2).
- **C5 (timelines after η).** For each timeline, each reading of its counter, and each value of it that a message
  brings, a handler makes or the state holds, differs from the instance's first reading by at most 2^53 − 1 (lemma
  R; L0-F7). The runtime checks each of them against 2^53 without the translation only.

### 5.3 Theorem L0

*Let `P` be a program, `g = viz gen(P)`, and `E` an execution of `new Runtime(g, opts)` on entity `x` in an
environment that satisfies E1 to E5, under C1 to C5. Then there is a run `ρ` of `M(P)` such that, up to the first
breach of a monitored assumption reported on `x` (A1 to A3 of PO11, the clock going back) and up to the first
violation reported on `x`, after every transition of `E`:*

1. *`α(K)` is the component part of the last state of `ρ`, up to R;*
2. *every committed step of `E` (T12) is, in `ρ`, an `advance` to its `now` and the counters' `move`s to its reading,
   then a `deliver` (after the late send and the lazy receipts it needs), `timer` or `timeout`, with the same outcome,
   events, and calls with their results;*
3. *every step of `E` refused with a violation that the step function gave (T11) is that violation of the model from
   `α(K)` (after the same `advance` and `move`s), and every other transition that is not a committed step (T1 to T4,
   T6, T8 to T10, T13) is either no action of `ρ` or one of `advance`, `move`, `env_receive`, `lose`, and changes
   nothing of `α` but `now`, `dk`, `tl` and the queues from the component.*

*In particular, every sequence of events the runtime reports on `x` is the sequence of events of a run of `M(P)`, so a
property that `viz check` proved of `P` is not violated by a step of the runtime.*

The last sentence needs the first breach and violation cut: after a violation the runtime goes on (a late response is
reported and the step still commits, `passTime`; a refused step leaves the instance as it was), where the model's run
ends. A proved program has no violation in any run of the model, so for it the cut at a violation is never reached.

## 6. The proof

### 6.1 Lemma P (projection)

*For an action `a` among `deliver` (index 0), `timer`, `timeout`, and states `s1`, `s2` with the same component part,
the same head of the queue `a` delivers from (with its `d` and `id`), and empty queues to the component elsewhere,
`Semantics.step(s1, a, X)` and `Semantics.step(s2, a, X)` give results of the same kind, with the same component part
(for `ok` and `violation`), events, outcome and calls, if `new` gives the same values (lemma R), the memos agree on
the calls the handler makes (lemma M), and the results of `X` are the same.*

*Proof.* By the fields each piece of the step function reads, the environment part is never read except where noted.
`step` reads `dk` (urgency) and dispatches. `deliver` reads the queue's head through `take` (index 0: no budget read;
its swap of a copy with its original reads the rest of the same queue, empty in both by hypothesis), `p.provided`,
`p.dedup`, `dd`, the conversation's key, `a.late`, `dk` (`outOfWindow`), the gate's `mv` (or the conversation's), the
clock (`now`), `tl.h`, the count of conversations with `o = 1` (the `max` refusal), and then `enter` (writes `mv`,
`te`), `rd`, `observe` (`mon`, `goal`, `tc`, and `seenC`, which is the step's own), `hasHandler` and `handle`. `fire`
and `fireEntry` read `tm`, the entry in `v`, the clock; `timeout` reads `cv` (the conversation with a deadline, its
`mv`, `te`) and splices the conversation, `observe`, `hasHandler`. `handle` reads `v`, `px` (memo hits), `mon`
(watching), `ik`, `dk`, `tl`, the clock, and `fresh`, which with the model's default reads every opaque value of the
whole state (`freshValue`; lemma R makes the two choices equivalent); the sends read `mv` or the conversation
(`convIndex`, `o`, `mv`) and the queue's count of messages that are not copies (`used`), and write the end of the
queue; `brokerReply` reads and writes `rd`, `nk`, and filters the conversation's `ci` (environment, written, not
read); the record is pushed to `dd`. `tidy`, after the step, is lemma T. None of these reads `ev`, `last`, `fb`, or a
queue to the component other than the head taken. ∎

The model's environment rules read and write the environment part, and `env_receive`, `lose` and `dup` also the queues
from the component; they are not steps of the runtime.

### 6.2 Lemma T (`tidy`)

*On a state whose queues to the component are empty, `tidy` keeps a conversation if and only if its `o` is 1 or its
`co` is not empty, and resets `mv` and `te` of one whose component side is final, and `ev` of one whose peer side is
final; this is the same function on `I.state` and on `α`, up to the conversations `α` leaves out.*

*Proof.* `tidy` (step.ts): the reset of `x.o`, `x.mv`, `x.te` reads `x.o` and `x.mv`; the reset of `x.ev` reads `x.ev`
(environment, written only); the filter reads `x.o`, `x.ci.length` (0) and `x.co.length`. A conversation `α` leaves
out has `o = 0` and only messages of `G` or copies in `co`; its fields are those of a fresh entry except `co`, which
no later step reads but through `used` (copies and messages of `G` aside, it is empty) and the end where sends go; so
`α` leaving it out and the runtime keeping it differ in nothing a step reads, except under L0-F1 (`used` counts a
message of `G`). The `dedup` rule and `forget` are lemmas D and M. ∎

This is the projection lemma's clause on `tidy` of durable-proof.md 4.5, exactly: with late sends, the model keeps a
conversation for a message to the component never, so "the model forgets it or keeps it with nothing of the component
in it" becomes "the model forgets it".

### 6.3 Lemma D (`dedup` records)

*Under C1, `α.dd` is the model's `dd` along `ρ`, and a delivery on a `dedup` port finds a record in the runtime if and
only if the message is a copy of one whose handler ran in a committed step, and its record is still among the
last 64 of the port; when the model finds one, the runtime finds the same.*

*Proof.* The runtime keeps every record its handler made (`keepRecords: true`, so `tidy` never filters `dd`) up to the
last 64 per port (`prune`); the model keeps a record while its id is in its conversation's `ci`, `last` or `rd`
(`tidy`). With late sends `ci` is empty in `α`, so the model keeps exactly the records of the client's last messages
and of the broker's unacknowledged ones, at most two per conversation entry. A record the model keeps is kept by the
runtime: that is C1, which says it of each record, not of their number. So when the model finds a record the runtime
finds the same. When the runtime finds a record the model has dropped, it replays; a replay is no action of `ρ`
(section 6.5), so the model's record is never needed there. The lookup is by port, conversation key and id on both
sides (`deliver`); the id is the runtime's number, mapped by σ. ∎

### 6.4 Lemma M (the memo of pure externals)

*`I.state.px` and the model's `px` along `ρ` agree on every entry both hold; an entry the model holds and the runtime
does not has a value that is present in `α` only in `last`; under C2 every call the handler makes gets the same result
on both sides.*

*Proof.* Both drop an entry when one of its opaque or ordered arguments is nowhere in their state (`forget`, called by
`tidy`). The runtime's state is `α`'s component part plus the records of D's surplus, the messages of `G`, the copies,
and the conversations `α` leaves out, and minus `last` (I2). So the runtime keeps an entry the model has dropped only
for values in those surplus parts, and drops an entry the model keeps only for values in `last` (verified, L0-F5). On
a call: if both hold the entry, the same result; if only the runtime does, the model calls, and any result is a model
result, so `ρ` takes the runtime's; if only the model does, the runtime asks the host, and C2 makes the answer the
memo's. ∎

### 6.5 The cases

By induction on `E`. Initially there is no instance, `ρ` is empty, and `α` is `Semantics.initial`. The first entry
that creates the instance (`Runtime.instance`) creates `initial` with the instance key and `now` from the clock, which
is `α`'s initial state under π and τ. Assume the theorem after a prefix, with run `ρ`; for the next transition `t`:

- **T1, T6, the reentrant refusal.** Nothing of `I` changes (T1 throws in `message` or before `instance`; T6 compares
  generations and returns; `exclusive` throws first). `ρ` is kept. A firing of a stale generation is no model action:
  the model has no timer armed under that generation (`reschedule` gives a new generation to every timer or timeout
  armed anew or disarmed, and `inst.gen` holds the current one; E5).
- **T2, T4.** `observeLines` moves `tl` to the reading: `ρ` takes `move` actions to it (a move back spends the budget;
  beyond the budget the runtime reports a breach of A2, which ends the prefix). Nothing else changes; the message is
  not in `ρ` (late send). T2: a reply of an exchange the component's side has closed (`prune` sets `exch[i]` to null
  once no conversation of the port has `o = 1`; a reply with another exchange id is a reply to an earlier exchange).
  T4: a message the model's peer cannot send (its window is relative to the reading: E1); the runtime's report differs
  from a rule-4 rejection (L0-F6).
- **T3.** The clock is outside the date clocks' ranges, where no model state has its `now` (`advance` stops at the end
  of a range). The runtime records A3 (`observeRange`) and reports it: a breach, which ends the prefix.
- **T5 then T9 to T12, a delivery.** `receiveIn` builds `s`: a copy of `I.state` (I1: empty queues to the component)
  with the message pushed onto its queue, in a conversation created with the contract's initial states if there is
  none (with late send, `ρ`'s `env_send` creates it the same way: `stepConv` pushes `{k, o: 0, mv: initial, ev:
  initial, ci: [], co: [], last: null}`, at the end of the list, as `receiveIn` does). On a `requires` port and a
  `dedup` port the message's `d` is 1 exactly when its id is in `seen` (I4: a message of that id was taken in a
  committed step), and on a `dedup` port its `id` is the number; on a `provides` port without `dedup` neither is set.
  For time fields the action carries their offsets (`times`, or `late` when one is outside its window), for timeline
  fields their offsets (`lines`); the step function computes the same instants and values from them
  (`ConcreteClock.window`, `deliver`). `apply` then runs `passTime` (`now`, `dk`) and `Semantics.step(s, deliver)`.
  - **The message is an original** (`d` absent). `ρ` takes the lazy receipts it needs (E1 says the peer took them;
    they exist in the queue from the component, by I3 and E2), `env_send` (enabled: the peer's state allows it by E1;
    the queue to the component is empty, so `used(ci) < queue`; a new conversation needs fewer than `max + 1` entries,
    which is C3; the budgets are not read), then `deliver`. By lemma P with `s1 = s` and `s2` the state of `ρ` after
    `env_send`, whose component part is `α`'s by the induction hypothesis and whose queue holds the same message (the
    model's message has the model's id, σ), the results agree (with R for `new` and M for the memo). Under C4 the
    queues from the component are the same in both (G empty on the queues the step sends on), so `used` agrees.
  - **The message is a copy** (`d: 1`). On a `requires` port the step discards it (rule 3): no change but `now`, `ρ`
    takes `advance` only. On a `dedup` port with a record the step replays it: the queue gets copies, which `α` leaves
    out; `ρ` takes `advance` only. On a `dedup` port without a record (its original was rejected, so it is not in `ρ`,
    or refused, and `tidy` dropped its conversation entry with the peer's side), the step treats it as a message, and
    so does `ρ`: an `env_send` (enabled as for an original), then `deliver`; σ maps the number to the new model id,
    and `d` is read nowhere else on a `provides` port. On a `provides` port without `dedup` the runtime does not tell
    copies (`d` is never set): by E4 the message is a copy of the client's last message on its queue, `ρ` takes
    `resend` (one `dup` of the budget) and `deliver`, and lemma P applies as for an original. A copy that overtook its
    original arrives first: the runtime has not seen its id and takes it as the original, which is the model's rule
    too (`take`: the first of the two to arrive is the message).
  - **T9** (thrown: the clock went back, `disabled`, an internal error) and **T10** (the host's errors) commit nothing
    and forget the id (`forget`, `att.refused`): the message is not in `ρ`, and `α` is unchanged. The externals the
    attempt called have no effect (E5). These refusals are not model violations: the model's externals return a
    boolean and its clock does not go back.
  - **T11.** The step function gave a violation on `s`; by lemma P it gives the same violation on `ρ`'s state after
    the late send (the step's monitors, sends, `queue` and `max` checks read the component part only). `ρ` ends with
    that violation. The runtime commits nothing (`apply` returns before `inst.state = r.state`) and forgets the id.
  - **T12.** The runtime commits `r.state`: `α` after the step is the model's successor, by lemma P, then lemma T for
    `tidy` (inside `Semantics.step`) and lemma D for `prune`. The rest of T12 is bookkeeping that keeps I1 to I5:
    `emit` (I3), `forgetLag` (a ledger), `reschedule` (generations, below), and `output` hands the new messages to the
    transport in queue order. Outcome and events are `r`'s (`withBreach` only writes dates in the wire's form). The
    late-rejection, window and protocol reasons of a `rejected` outcome are reports of the same model outcome.
- **T7, a timer or timeout of the current generation.** The host fires it once due (E5), so `tm[k]` (or the entry's
  timer, or the conversation's `te` plus the timeout's duration) is at most `now`, and the action is enabled in `ρ`
  after `advance` (if `now` is past the deadline plus the lag, the runtime has reported A1: the prefix ends). Lemma P
  applies with nothing in a queue to the component; T9 to T12 as above. A timeout drops its conversation in both
  (`Semantics.timeout` splices it; `apply` deletes its `inflight`).
- **T8, `tick`.** `tickIn` sets `now` and `dk` as `passTime` would, and commits the state: `ρ` takes `advance(now -
  α.now)`. `advance` is enabled unless a deadline is past its lag (A1, reported: the prefix ends) or an owed response
  is past its bound (the model's violation; `tick` returns it in `late`, and the next step's `passTime` reports it
  through `onViolation`: the cut at a violation).
- **T13, `settle`.** `settleIn` removes the message at index `k` of its queue (I3: the index of the id in `inflight`)
  and runs `tidy` and `prune`. A replay's copy settling is no model action (`α` leaves copies out). If the message is
  in `G`, `ρ` took its `env_receive` or `lose` already: it leaves `G`, and `α` is unchanged. Otherwise `ρ` first takes
  the lazy receipts of section 3 (b): in the queue's order, the `env_receive` or `lose` of each earlier message of the
  queue, not settled and not in `G`, that the peer took or the network lost before this one. Each is enabled when
  its turn comes: it is then first in `ρ`'s queue (I3: `ρ`'s queue is the runtime's less `G` and the copies, in the
  same order), and a `lose` is within the budget (E2). Each joins `G`, so `α` does not change. Then `ρ` takes
  `env_receive` (taken) or `lose` (lost) of the message itself, at the index it now has in `ρ`'s queue: the number of
  earlier messages the peer has not taken yet, which is 0 on a queue that keeps its order (E2), and otherwise within
  the `reorder` budget or under `order none`, as the network used them (E2; L0-F2 is where the HTTP adapter breaks
  it). After `settleIn`, `α`'s queue is again the runtime's less `G` and the copies. The earlier messages that joined
  `G` stay in the runtime's queue until their own settlement; no step reads them but through `used`, which is C4.
  `tidy` then forgets the conversation if it is closed and empty, as the model's `tidy` after `env_receive` does
  (lemma T); a conversation that keeps only messages of `G` is one `α` leaves out.

**Timers and their generations.** `reschedule` arms, after every committed step, each timer and timeout the committed
state arms (`tm`, `armedEntries`, each conversation's `te` with the timeouts of its `mv` in `cto`), with a new
generation when its deadline changed or it just fired, and disarms the rest with a new generation. So `inst.gen`
holds, for each timer, a generation that the host has been asked to fire at the deadline the state holds, and every
older generation is stale (T6). A timer the model has armed is scheduled; one it has not is not. ∎

### 6.6 The HTTP adapter

`serveHttp` is a host of the runtime: its server calls `receive` (one request at a time, synchronously), its `send` is
the transport and calls `settle`, its `arm` is the scheduler. Its role in L0:

- **Incoming.** A request becomes `receive(entity, port, msg, values, {id: Message-Id, key: Conversation-Key})`: E3
  is the sender's. 400 (`BadMessage`), 500 with `outcome: "error"` (a thrown step, T9, or a reentrant delivery) leave
  nothing recorded, and the sender's retry is a first send. On a `provides` port a repeated `Idempotency-Key` for the
  same entity, port and conversation key is answered from `replies` and never reaches the runtime: a copy that is not
  in `ρ` (E4). (The header comment says the id of a refused step is not recorded "either: a retry is delivered
  again"; that holds for the runtime's `seen`, but the adapter keeps the 500 of a violation under its
  `Idempotency-Key`, so a retry with the same key gets the same 500 without delivery. After a violation the theorem
  is cut, so L0 does not depend on it.)
- **Outgoing.** `output` starts `send(o)` at once for each message, without waiting for the previous one of its queue;
  each is retried apart. A 2xx or 4xx settles it (`settle`, T13 as `env_receive`: a peer that refused it ignores it,
  rule 2's "ignored"), a last failure settles it as lost (T13 as `lose`, within the `loss` budget by E2). Two sends of
  one queue can reach the peer out of order (L0-F2), and a settlement is processed only after the answer reaches this
  process, while the peer may already have acted (L0-F1).
- **Timers.** `arm` fires each scheduled firing with its generation when the clock reaches its deadline, and arms it
  again if it wakes early: E5 holds for it, up to the event loop's delay (beyond the lag, A1).

## 7. Findings

Each finding was reproduced by running the code; `tsx test/durable-l0.ts --findings` runs the reproductions and says
of each whether it is still present (all six are, at commit 92a89fd; all seven, with the review's reproductions
L0-F1 "out of order", L0-F4 "two keys" and L0-F7, at commit 6d51c67). The outputs below are that mode's, shortened.

### L0-F1. A message counts toward `queue` until its settlement is processed

**What.** The runtime holds a message it sent in its queue (`co`, `inflight`) until the transport calls `settle`, and
`sendPlain`/`sendConv` count it toward the contract's `queue` (`used`). The model frees the slot when the peer takes
the message (`env_receive`). A peer that takes a message and answers before its acknowledgement has reached the
runtime makes the runtime refuse, as `queue_full`, a step the model takes: in `ρ`, the peer's answer is enabled only
after `env_receive` (lazy receipt), which empties the queue there and not in the runtime. C4 excludes it.

**Reproduction** (examples/queue-worker, `jobs` has `queue 1` and `redeliver`; `run` answers false): `receive(e, jobs,
Job, ["#b"], {key: "#k1", id: "j1"})` gives `received [?Job !Nack]`; without a `settle` of the Nack, the broker's
redelivery `receive(e, jobs, Job, ["#b"], {key: "#k1", id: "j1"})` gives `violation queue_full`. The model:
`redeliver` is not enabled while the Nack is in the queue (`enabledConv`: `!c.co.length`); after `env_receive`,
`redeliver` and `deliver` give `received [?Job !Nack]`. Over HTTP it happens without any host choice: a broker that,
on the POST of the Nack, first POSTs the redelivery and then answers the Nack gets `500 {"outcome":"violation", ...,
"violation":{"kind":"queue_full"}}` for the redelivery (run with `serveHttp` and a `node:http` server as the broker).
A VIZ peer can do the same: its server answers a POST after the step has handed its reply to `output`, which starts
the reply's POST at once, and the two race on the network.

**Out of order** (found in review). The same divergence comes from settlements processed out of the order the peer
took the messages: `contract Api { message Go message A message B queue 2 protocol { initial I I ? Go -> W1 W1 ! A
-> W2 W2 ! B -> I } }` (the component of L0-F2) in process; after `Go`, the peer takes A then B, and the host settles
B first. The runtime holds A (`inflight` has one id); the model's peer cannot take B before A (`env_receive` of index
1 is not enabled without a `reorder` budget), so in `ρ` A is a lazy receipt (section 3 (b)), and `α` does not hold
it. The next `Go` is `violation queue_full` in the runtime, `received [?Go !A !B]` in the model. C4 excludes it.

**Fix (proposed).** (a) The runtime keeps the peer's side of each queue (`ev`, per conversation) and, when it takes a
message the peer's contract allows only after the peer took the first `j` unsettled messages of the queue the other
way, settles those `j` as taken before the step: the lazy receipt of section 3, made operational; it needs only the
contract, already in `Semantics`. With it, the settlement of a message on a queue that keeps its order settles every
earlier unsettled message of the queue too (by E2 the peer took each of them or the network lost it, and `settle` need
not say which): section 3 (b), made operational. (b) Without a code change, C4 as a named assumption on the transport,
which the HTTP adapter does not meet. Recommended: (a), in 0.2, also for the durable runtime, whose publisher
(durable-proof.md 3.5) waits for a settlement commit and so makes the window longer.

### L0-F2. The HTTP adapter does not keep the order of a queue

**What.** `output` calls `send` for each message at once; `send` awaits its own `fetch` and retries alone. Two
messages of one queue can reach the peer in either order, and a retry of the first lets the second overtake it.
The model's peer takes a queue in order (`env_receive` without `index`), unless `order none` or a `reorder` budget.
E2 excludes it for the network; here the runtime itself is the cause.

**Reproduction.** `contract Api { message Go message A message B queue 2 protocol { initial I I ? Go -> W1 W1 ! A
-> W2 W2 ! B -> I } } service S { provides api: Api }`, `component X for S { on api?Go { send api!A send api!B } }`,
served by `serveHttp` with `retryDelay: 50` and a client that answers 503 to the first try of A: the client takes
`B, A`. The model after `deliver(Go)`: `env_receive` of index 1 throws "message 1 is not first, and the port has no
'reorder' budget left".

**Fix (proposed).** Send the messages of one queue (a port, a conversation on a keyed port) one at a time, the next
after the previous one settled: durable-proof.md's sequential publisher (3.5, Q9) already requires it for item 1;
for 0.1's adapter it is a queue of pending sends per `qkey`. A sequence number per queue with reordering at the
receiver is the 0.4 alternative (N6).

### L0-F3. The model bounds the peers' openings; the runtime refuses beyond the bound

**What.** The model lets a peer open a conversation on a keyed port only while the port has fewer than `max + 1`
entries (`cap`, in `enabledConv` and `stepConv`'s `env_send`); an entry stays while anything of it is in flight,
also after the component's side closed. Real clients are independent: a third client can open while a closed
conversation's reply is unsettled. The runtime takes the opening and refuses it (`max`, event `p~Refused`, visible) in
a state from which the model cannot send it.

**Reproduction.** `type K = opaque contract C { key k: K message Req(now: bool) message Resp queue 1 protocol {
initial I I ? Req -> W W ! Resp -> D } } service S { provides p: C max 1 }`, `component X for S { on p[k]?Req(now) {
if now { send p[k]!Resp } } }`, no `settle`: `Req(true)` on `#k1` is `received [#k1?Req #k1!Resp]`, `Req(false)` on
`#k2` is `received`, `Req(true)` on `#k3` is `refused [#k3~Refused]`. The model with `#k1`'s Resp in flight:
`env_send` on `#k3` throws "no room for another conversation"; after `env_receive(#k1)` the same opening is `refused`.

**Consequence.** The events are those of a run of the model in which the first client took its Resp earlier (a
premature lazy receipt), so a property, which reads events, cannot tell; `α`'s queue from the component and the
`in_flight` of the observation do. The premature receipt is harmless unless the component sends on the closed
conversation before the settlement (only a contract whose initial state lets the component send). C3 excludes it.

**Fix (proposed).** (a) The runtime does not take an opening while the port has `max + 1` entries: it answers it as
not taken (over HTTP a 503, which the sender retries; in process an error that records nothing), a delay in the model.
(b) The model's bound counts only open entries; that changes the state space and may change verdicts (a human
review). Recommended: (a).

### L0-F4. At most 64 `dedup` records per port (known: docs/limitations.md, "Keys (0.1)")

**What.** `prune` keeps the last 64 records of a port, whatever their conversation. The model keeps every record of a
client's last message while its conversation lives. With more than 64 conversations alive, a copy of an old
conversation's last message finds no record and runs its handler again (visible) where the model replays it.

**Reproduction.** `type K = opaque contract C { key k: K message Req message Ok queue 1 protocol { initial I I ? Req
-> W W ! Ok -> I } } service S { provides p: C max 70 dedup faults { dup 1 on p } }`, `component X for S { var n:
int[0..100] = 0 on p[k]?Req { if n < 100 { n = n + 1 } send p[k]!Ok } }`: `Req` on `#k1` to `#k65` (ids `r1` to
`r65`, each Ok settled), then the client's copy `Req` on `#k1` with id `r1`: the runtime gives `received
[#k1?Req #k1!Ok]`, `n = 66`; the model (`resend`, `deliver`) gives `replayed []`, `n = 65`.

**Two keys** (found in review). More than 64 conversations is not needed: with `max 2`, one `Req` on `#a`, then 64 on
`#b`, each Ok settled at once, the model keeps two records (`#a`'s and `#b`'s last), and the runtime's 64 newest
records of the port are all `#b`'s; `#a`'s copy gives `received [#a?Req #a!Ok]`, `n = 66`, in the runtime and
`replayed []`, `n = 65`, in the model. So C1 bounds each record's age, not the number of records the model keeps.

**Fix (proposed).** Never prune a record the model keeps (with late sends: the record of each conversation's last
message taken, and of its `rd`), which the runtime can tell if it keeps each conversation's last taken id; keep up to
64 others. A larger limit, or a limit per conversation, does not remove C1 (the reproduction "two keys" needs only one
more newer record than the limit). In durable mode Q10's horizon and its breach report replace the silent run
(durable-proof.md 3.4). C1 until then.

### L0-F5. The memo of a pure external is kept by the component's part of the state only (C2)

**What.** `forget` drops a memo entry when its opaque arguments are nowhere in the state. The runtime's state has no
`last` (I2), so it drops an entry whose value the model still holds in the client's last message, and asks the host
again where the model answers from its memo. An adapter that breaks its promise across steps then makes the runtime
take a step the model does not have. `checkPure` asks twice within a step and does not see it.

**Reproduction.** `type V = opaque contract C { message Req(v: V) message Yes message No queue 1 protocol { initial I
I ? Req -> W W ! Yes -> I W ! No -> I } } service S { provides p: C external pure ok(v: V): bool }`, `component X
for S { on p?Req(v) { if ok(v) { send p!Yes } else { send p!No } } }`, `checkPure: true`, an adapter `ok` that answers
true to its first two calls and false after: `Req("#a")` gives `[?Req !Yes]`, the memo is `[]` after the Yes settles,
`Req("#a")` again gives `[?Req !No]`. The model keeps `[{"n":"ok","a":["#a"],"r":true}]` (`last` holds `#a`) and gives
`[?Req !Yes]`.

**Fix (proposed).** None needed beyond C2, which is F7's promise of `pure` (named in 0.1). If the runtime keeps each
queue's last taken message (the fix of L0-F4), `forget` can count its values as present, and the runtime's memo is
then never smaller than the model's: C2 is no longer needed for L0.

### L0-F6. A timeline value outside its window: a rejection before the step, reported with a receive event

**What.** `receiveIn` rejects a message whose timeline value is outside its window before the step, with `events:
[{dir: "?", ...}]` and `reason: "window"`. The model has no such delivery (the window is the environment's choice,
`Disabled`), and its rejections (rule 4, a late instant, a date outside its window) have no events. In `ρ` the message
is not sent (T4), so L0 holds; the report differs, and a consumer of `Delivery.events` can take the event for a
received message. The same holds of the refusal outside the date ranges (T3), which reports a `?` event.

**Reproduction.** test/conformance/cases/timeline with the counter at 100: `Offer(200, 1)` gives `rejected (window)
events [?Offer]`; `Beat` in `Idle` gives `rejected (protocol) events []`.

**Fix (proposed).** Report these with `events: []` like every other rejection, or document the difference in
`Delivery`. No proof depends on it.

### L0-F7. Timeline values are checked for range in the runtime's origin, not after η (found in review)

**What.** The runtime keeps a timeline's counter and values as the counter gives them, and checks that each is an
exact integer (`readLines`, `message`, `make` in the step function's `lineClocks`). The model starts each counter at
0, so its values are the runtime's less the first reading (η, lemma R), and it checks those. Two readings can both
be exact while their difference is not: the model then has no run with the runtime's counter, and a value the
runtime holds or compares has no exact counterpart in the model. C5 excludes it. The converse (a value exact after η
and not before) only makes the runtime refuse a step the model takes (T9), which L0 allows.

**Reproduction.** test/conformance/cases/timeline, the counter reading −(2^53 − 1) at the first step and 2^53 − 1 at
the second: `Offer(−(2^53 − 1) + 3, 1)` is `received`, `Beat` is `received [?Beat !Close]`, and no breach is reported.
The model, after the same `Offer`, cannot move its counter by 2^54 − 2 (`move` gives an error: the amount is not an
exact integer), nor reach that value in several moves (`move`: "the counter is beyond the exact integers").

**Fix (proposed).** (a) The runtime keeps each instance's timeline values relative to its first reading, as the
model does, and translates at the boundary: a reading less the origin, a value on the wire less the origin on the way
in, plus the origin on the way out (as dates are translated by `epoch`); the step function's checks are then the
model's, and a value beyond the exact integers on the wire is a refusal of the runtime (T9). (b) Without changing the
state's form: the runtime checks each reading, each timeline value of a message and each timeline value in the state
a step commits against the instance's first reading, and refuses (T9) a step that would break C5. Recommended: (a),
which makes the check the model's by construction. Until then, C5.

## 8. The bounded check (G7)

`packages/vizlang/test/durable-l0.ts` (`npm run test:durable-l0 --workspace vizlang`; not in `npm test`). For each
component of each example and each conformance case, the reference explorer's runs (`traces` of
test/conformance/harness.ts: the shortest run to each coverage target, over the step function, at most 20,000 states)
are played on the model and on the runtime, side by side. The runtime sees only what it sees in production: a delivery
when the run delivers (late send), a `settle` when the run's peer takes a message or the network loses one, the
virtual clock and counters, and the firings with the generations it scheduled. After every action the runtime sees,
`α` of its instance is compared strictly (po17-proof.md 1.2's equality: `-0` is not `0`) with the model state's
component part: variables (instants from the trace's start), monitors, goals, instance key, each port's protocol
state, the conversations the model keeps with something of the component, their `o`, `mv`, `te`, `rd`, `nk`, the
messages from the component (the network's copies left out), every `dedup` record the model keeps (renamed by σ), the
memo where both keep an entry, `now`, the timers (a timer at a date the model's way), the timed monitors, the date
clocks and the timelines (the budget of moves back with η). A step the model refuses must be refused with the same
violation and leave `α` as it was; the outcome and the events of every delivery must agree. The renamings are the
identity there: the runtime's `new` is given the model's values, its instance key is `#1`, its clock and counters
start where the model's do, and σ is built at each delivery from the runtime's `seen`. One script of external results
answers both sides: each call of the runtime to an external that is not `pure` must be the model's call of the same
step, in the same order, with the same external and the same arguments, and gets the model's result; a call to a
`pure` external gets the result first given for its arguments (C2), and must have arguments the model asked.

**Results** (the code at 92a89fd, and again at 6d51c67 with the calls matched): 48 programs (16 example components,
32 conformance cases), 29,372 runs, `α` compared 78,968 times, 2,766 external calls matched by external and
arguments, no difference; the same with `--viz-run` (the model is `viz run`'s step function, which keeps its memo).
About 40 seconds on one core. With `--findings` it runs the reproductions of section 7 instead (nine, for seven
findings). The check is not vacuous: with `settleIn`'s call of `tidy` removed from the runtime, it fails on
test/conformance/cases/keyed-max and keyed-per (a closed conversation the model forgets and the runtime keeps); with
an argument added to the model's calls as the test records them, it fails on test/conformance/cases/externals.

What it does not cover: the runs are the model's, so the environment in them satisfies E1 to E5 and C1 to C5 by
construction (the test settles each message when the model's peer takes it, in that order); the findings are the cases
where the real environment does not, and they have their own reproductions. Thirteen programs reach the 20,000-state
budget, so their runs are a prefix of the reachable space. The check runs the runtime in process; the HTTP adapter is
exercised only by the reproductions of L0-F1 and L0-F2 and by the conformance suite.

## 9. For the integration into durable-proof.md

These are the places of durable-proof.md that L0's proof changes; the document is not edited here.

- **4.2, EA1.** "Nothing: a peer that sends outside its protocol is rejected (rule 4)" is not what the runtime does:
  its gate reads the component's side (`mv`), not the peer's (`ev`). With late sends and lazy receipts, a message the
  gate accepts is one the peer's protocol allows after taking the component's messages before it (the two sides of a
  contract move together once both queues are drained, I2 and section 3), so the theorem needs E1 above: a peer
  follows its contract. A peer that does not is then either rejected (a stutter) or taken as one that took what it had
  not (a premature lazy receipt, harmless as in L0-F3).
- **4.4, `α`.** The queues to the component must be empty in `α` (late send), not "the messages that peers have sent
  ... that no committed step has taken"; the queues from the component hold what the transport has not settled less
  `G` (lazy receipt), not "the originals that the peer has not taken". The difference is exactly L0-F1.
- **4.5, L0.** Replace the statement by Theorem L0 (5.3) with its environment E1 to E5 and conditions C1 to C5, and
  the projection lemma by lemmas P and T. L1's "`apply` commits `r.state`" is T12. L4 (a) is lemma D and section
  6.5's copy cases.
- **4.6, case 3.** A peer's first send is `env_send` when the runtime takes the message, not when the peer sends it.
- **4.6, case 5.** A rejected original is no action of `ρ` (the message is not sent in `ρ`), not rule 4: rule 4 would
  need the message's `env_send`, which a peer outside its protocol makes not enabled.
- **4.6, case 8.** "By L0 the model's step from `α(K)` is the same violation" holds for T11 only. A refusal for the
  host's error (`runtime.no_adapter`, `runtime.adapter_not_boolean`, `runtime.impure_answer`, a reentrant delivery:
  T10), a thrown step (T9) and a refusal outside the date ranges (T3, a breach) are not model violations; they change
  nothing and are no action of `ρ`.
- **10.2 and 9.** Add L0-F1 to L0-F7 to 10.2, and to M2's row of section 9 the fixes of L0-F1, L0-F2 and L0-F3 (or C3
  and C4 named), and C1, C2 named until L0-F4 is fixed, C5 until L0-F7 is.

## 10. For the reviewer

1. Check lemma P's list of reads against `Semantics.deliver`, `handle`, `fire`, `fireEntry`, `timeout`, `sendPlain`,
   `sendConv`, `brokerReply` and `observe`: nothing of `ev`, `last`, `fb` or a queue to the component other than the
   taken head.
2. Check I1 to I5 against every writer of `Instance` in `runtime/index.ts`, in particular I3 against `emit` (the
   `replayed` branch) and `settleIn`.
3. Check that with late sends the model's `env_send` before each committed delivery is enabled: E1 for the protocol,
   I1 for the queue bound, C3 for a new conversation.
4. Check lemma R's claim that opaque values are read only by `===` and "absent from the state", including the memos,
   the `for each` monitors and the collections' order.
5. Check lemma D's claim that with empty queues to the component the model keeps at most the records of each
   conversation's `last` and `rd`, and the treatment of a copy of an older message as no action of `ρ`.
6. Run `tsx test/durable-l0.ts --findings` and check each reproduction against the model's rule it cites.
7. Check the lazy receipt (b) of section 3 and case T13 against `settleIn`: `settle` does not say whether a message
   was taken or lost, so the runtime's state does not depend on which `ρ` takes; and check C1 and C5 against `prune`
   and against every place the runtime checks a timeline value (`readLines`, `message`, `lineClocks`).
