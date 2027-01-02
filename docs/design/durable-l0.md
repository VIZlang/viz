# Item 1, lemma L0: the thin runtime refines the model (the proof)

Milestone M2 of item 1 (docs/design/durable-proof.md, section 9): open problem OP-0, lemma L0 of durable-proof.md 4.5,
stated precisely and proved, with its bounded check G7 (`packages/vizlang/test/durable-l0.ts`). **Status: draft for
review.** Writing the proof found six places where the runtime did not do what the model does (section 7, L0-F1 to
L0-F6), and its review a seventh (L0-F7): two of them made L0 fail for the HTTP adapter (L0-F1, a message counted
toward `queue` until its settlement was processed, after the peer may have acted on it; L0-F2, the adapter handed the
messages of one queue to the network concurrently and retried each on its own), one was an environment bound of the
model that the runtime did not enforce (L0-F3), two were known limits that L0 named as conditions (L0-F4, L0-F5), one
was a report that differed from the model's (L0-F6), and one was a range check that the runtime made on its own values
where the model makes it on the translated ones (L0-F7). The owner approved fixing all seven in the runtime, so that it
follows the model; they are fixed (section 7 says how), and the conditions C1 to C5 that named them are gone, but for
one residue of C4 on ports whose faults the runtime cannot see (section 5.2, C4f). The review of pull request #67 found
two more points: the races of the lazy receipt (C4r), where without a bound on the peer's messages in flight the
runtime refused a step that no run of the model refuses (CX1), and the choice of `ρ` when the runtime infers a receipt
later than the explanation it follows (L0-G, CX2). The owner chose to close C4r with no new assumption on the
environment (closure c2): on a port whose network the runtime sees whole, the runtime keeps the
explanations that a run of the model can follow, and `ρ` is chosen with hindsight among them, the runtime holding
messages the model's peer took (`G`) allowed (lemma F, section 6.4a). It first deferred a message while they disagreed
on a receipt that the message needs; since section 6.7 it takes the message, with the room that they have. **L0 is
proved under E1 to E5 and C4f.** The first version of this document, before the fixes, is commit 79cb4ce; the reviewed
one, which added L0-F7 and C5, is that of pull request #64.

The proof is written by inspection and induction, in the style of po17-lemmas.md, and cites functions by name. It is
about the code at commit 92a89fd (unchanged at 6d51c67, where the review's additions were checked) with the fixes of
section 7: `packages/vizlang/src/runtime/index.ts` (`Runtime` and its methods), `packages/vizlang/src/runtime/http.ts`
(`serveHttp`), and `packages/vizlang/src/run/step.ts` (`Semantics`). PO17 (po17-proof.md, po17-lemmas.md, po17-o7.md)
is taken as proved: the handler the generated module runs computes the interpreter's handler (its variables, sends,
timer operations, calls and errors), so inside `Semantics.step` the runtime and the model run the same handler. L0 is
about everything around it.

## 0. The results in brief

- **The statement** (Theorem L0, section 5). For every finite execution of the 0.1 runtime on one entity, in an
  environment that satisfies E1 to E5 (and, for a step refused with `queue_full` on a port with a `loss` or `dup` budget or
  a reordered queue to the component, C4f), there is a run of the model `M(P)`, chosen with hindsight for that whole execution, such that,
  after every transition of the runtime, the abstraction `α` of the
  runtime's instance (section 4: its state less `G`, the messages it holds that the run's peer took) is the component
  part of the run's last state, every step the runtime commits is a `deliver`, `timer` or `timeout` of the run (after an
  `advance` and the counters' moves) with the same outcome, events and calls, and every step the runtime refuses is
  either the model's violation from `α` or changes nothing (no model action). A message deferred (section
  6.7: past a bound on the entries of a port, or on the messages in flight on a queue) is no action: the sender delivers
  it again.
- **The mapping that makes it hold** (section 3): a message a peer sends enters the model when the runtime takes it (a
  *late send*: `env_send` right before its `deliver`), and a message the component sent leaves the model's queue when
  the transport settles it, or earlier, right before the runtime takes a message that the peer could only send after
  taking it, or when the transport settles a later message of the same queue (a *lazy receipt*). With it, the queues
  to the component are empty in `α` between steps, and the model's `tidy` and `dedup` rules, which read those queues,
  agree with the runtime's (lemmas T and D). Since the fix of L0-F1 the lazy receipt is the runtime's own: it keeps
  what it knows of each peer's protocol state and settles the receipts a message implies before the step, and the
  earlier messages of an ordered queue before a later one's settlement (section 3), so the runtime's queues from the
  component are `α`'s and `G`'s. No `ρ` keeps `G` empty (CX2, section 5.2, L0-G), and the
  room that a queue has is the one that the followed run has, not the one that the runtime's queue shows (lemma F,
  section 6.7). The mapping of
  durable-proof.md 4.4 (a send enters the model when the peer sends) does not give
  L0: a peer's send may not be enabled in the model at that moment, and a rejected message would have to be the
  model's rule 4, which needs it.
- **Renamings** (lemma R, section 4.2): the runtime's `new` values, `dedup` ids, instance key, instants and timeline
  counters are the model's up to a bijection on opaque values, a bijection on ids, and a translation of each clock's
  origin; the step function commutes with each.
- **Where it holds without condition**: routing (one instance per entity, one step at a time), the protocol gate, the
  `max` refusal, the two deferrals of section 6.7, rule 3's discard, the `dedup`
  replay, the memo of the pure externals, key exchange, timers and timeouts with their generations, the clock, the
  counters (held relative to the instance's first reading, as the model's, since the fix of L0-F7), the monitors, the
  refusals, and the queues from the component, also over HTTP, but for a refusal with `queue_full` on the ports whose
  faults the runtime cannot see (C4f names them; lemma G).
- **The bounded check** (G7, section 8): the reference explorer's runs on every example, every conformance case and
  six pairs written for it (54 programs, 29,542 runs), played on the model and on the runtime side by side, `α`
  compared strictly 79,389 times: no difference, with the checker's step function and with `viz run`'s; every
  external call of the runtime matched the model's by external and arguments (2,775 calls); and again with every
  acknowledgement arriving after the runtime's next step (`--late-settle`, where the runtime must infer the receipts
  itself), `α` compared also while they are held back, up to `G` (88,069 comparisons, 13,135 of them with `G` not
  empty). `--strict-g` plays the run the proof built before the repair of L0-G (every receipt where the runtime takes
  the message off; on the pairs without externals): among the written pairs it fails on CX2 alone, and on the 48
  programs only where a step of that run is not enabled (a reply of the peer whose receipt it still holds), never on
  `α`. A third mode checks the fix of each of the seven findings and of CX1 and CX2 (thirteen checks).
- **Corrections for durable-proof.md** (section 9): EA1 is not "nothing"; case 5 of 4.6 (a rejected original) changes
  nothing of `α`, but may be the send of a peer that keeps its contract (L0-F8); case 8 must exclude the refusals for
  the host's errors, which are not model violations; `α`'s queues from the component are those the transport has not
  settled, less the lazy receipts and `G`.

## 1. Scope

### 1.1 What L0 is about

The 0.1 runtime runs one instance per entity, a step at a time, and around each step it does what the model's other
rules do: it builds the state the step starts from (the message arriving in its queue, a conversation opened), it
numbers ids and tells copies, it keeps `dedup` records and prunes them, it reads the clock and the counters, it
schedules timers and timeouts with generations, it holds the messages it sent until the transport settles them, and it
forgets closed conversations. L0 says that all of this, with the handler, is a run of the model.

Per instance: instances share nothing (`Runtime.instances`, one `Instance` per entity; docs/design/cutoff-proof.md, Lemma 9), and the
cutoff theorem carries a verdict on one instance to many. Everything below is about one entity `x`.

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
`keepMemo` (a memo entry goes once an opaque or ordered argument of it, other than `none`, is nowhere in the state,
`forget`), no `fresh`
(a `new` value is the smallest `#n` absent from the state before the step, `freshValue`), no `epoch`. `viz run` (run/run.ts) differs
only by `keepMemo: true` and by where a run with date clocks starts (`dateStart`); section 8 checks both.

States are `State`s. The **component part** of a state is: `v`; `mv`; for each conversation of `cv`, its key `k`, `o`,
`mv`, `te`, `rd`, `nk`, `gu` with the marks `g` and `l` of the messages (a broker's port); the queues from the component (`co`, and each conversation's `co`); `mon`; `goal`; `ik`; `dd`;
`px`; `now`, `tm`, `tc`, `dk`, `tl`. The **environment part** is: `ev` (the peers' protocol states, also each
conversation's), the queues to the component (`ci`, each conversation's), `last` (also each conversation's), `fb`.

A **visible** step is a `deliver`, `timer` or `timeout` that runs a handler or refuses an opening (its events are not
empty); the others (`discarded`, `rejected`, `replayed`) are **invisible**.

### 2.2 The runtime's configuration

The runtime's state for `x` is the `Instance` of `Runtime.instances` (none before the first entry), plus, outside it,
the transport's messages and the host's scheduled firings. An `Instance` holds `state` (a `State`), `inflight`,
`seen`, `exch`, `gen`, `genTop`, `due`, `peer` (L0-F1's fix), the ledgers of PO11 (`late`, `lagged`, `outside`, and `tz` since item 4), and `origin`, the counters' first readings (L0-F7's fix).
Only `state` is the model's; the rest is the runtime's bookkeeping, and six invariants tie it to `state`. Each holds after every entry
returns (or throws), by induction over the entries of section 2.3.

- **I1 (nothing waits to be delivered).** Every queue to the component of `state` is empty: `ci[i] = []` and
  `c.ci = []` for every conversation. Base: `Semantics.initial`. Step: only `receiveIn` puts a message there, into the
  copy `s` it passes to `apply`; `Semantics.deliver` takes it first thing (`take`, index 0, since the runtime's action
  has no `index`), whatever the outcome (discarded, replayed, rejected, refused or received); a refused step commits
  nothing; on a broker's port, `gone` marks the messages of `c.ci` and removes none, and `arrived` puts back the one message that it takes. `fireIn`, `timeoutIn`, `tickIn` and `settleIn` push nothing.
- **I2 (the environment part).** `ev[i]` and each `c.ev` are the contract's initial state and `fb` is the declared
  budgets; `last[i]` and each `c.last` are, on a `provides` port, the last message the runtime took from the client
  in a committed step (`lazyReceipt` writes it into the step's copy `s`, as `env_send` writes it; with the message's
  `dedup` number as its id, without a copy mark; a rejected message is not written: lemma F), and null on a `requires`
  port. Base: `initial`, and `receiveIn`, which creates a conversation with `ev: p.contract.initial` and `last: null`.
  Step: only the environment's rules (`env_send`, `env_receive`, `lose`, `dup`, `resend`, `redeliver`), `take` with an
  index above 0 and `lazyReceipt` write them; the runtime takes none of those actions and never gives an index. `tidy`
  sets an `ev` to the initial state only when it is final. The peer's protocol state is kept outside `state`, in
  `peer` (I6), as configurations of the explanations.
- **I3 (in flight is the queue).** For every queue from the component, `inflight.get(qkey)` lists one id per message
  of the queue in `state`, in the same order; `prune` takes out a queue with no message, and one that is not there reads as empty. Base: both empty. Step: `apply`'s `emit` appends one id per message the
  step appended to the end of the queue (the `!` events give the sends in order, `sendPlain` and `sendConv` push at
  the end; a replay's copies are the queue's new tail, counted by `fresh`); `settleIn` removes the id at index `k` and
  the message at the same index of the same queue; `lazyReceipt` removes messages at some indexes of the queue of
  the step's copy, and `apply`, once the step commits, the ids at the same indexes, before `emit`; a `timeout` drops both (`inflight.delete`, and `Semantics.timeout`
  splices the conversation; on a port with `redeliver` the step keeps it with its `co`, and `apply` takes the same messages off that queue: f9-redelivery-proof.md 9.3); `tidy` drops a conversation
  only when its `co` is empty; `gone` (a broker's port) sets marks on the messages of `co` and leaves their number and order.
- **I4 (ids).** `seen[i]` holds, for a `requires` port and a `dedup` port, every id the port took in a committed step
  (or in an attempt still going on), each with a distinct number. `receiveIn` records a new id with one past the highest number there (`number`: not the count of
  the ids, since ids leave with the retention, Q10, and a message sent again after its end leaves the number that it had, f9-redelivery-proof.md 9.6; found by a loop over them: a spread
  of them as call arguments would throw with many ids kept) and `forget` puts back what was there unless the step commits
  (`att.committed`); since no other entry runs on the instance in between (`exclusive`), the removed id is the last
  numbered, and the numbers stay distinct. (An instance stored by an earlier version may have two ids with one number. Each new number is past both, and a message sent again after its end leaves the one that it shares. The record under that number goes with it, and it can be the record of the other id: a redelivery of that one then finds none, and its job runs again. Such an instance does not say whose record it is.)
- **I5 (conversations).** Every conversation of `state` has `o = 1` or a non-empty `co`, or on a port with `redeliver` a message `rd` that its broker keeps. `tidy` (called by
  `Semantics.step` after every `ok` step and by `settleIn`) keeps exactly those with `o = 1`, or `ci` or `co`
  non-empty, or such an `rd`, and `ci` is empty (I1).
- **I6 (the peer's side, L0-F1).** For each queue from the component (`qkey`), `peer` holds a `PeerSide` while its
  conversation lives (`prune` drops it with the conversation; none stands for the start: an empty log and the
  configurations of `Start(i)`, section 3, which are the contract's initial state alone on a port without
  conversations). An *explanation* is a run of the peer and the network that, with the runtime's committed steps, gives
  the runtime's observations (its deliveries, in order, and its settlements, taken or lost), the network's unseen
  faults counted without their budget: on a port with a `loss` budget the peer may have sent a message that was given
  up, and one that the component sent may have been given up, and each of these may arrive later or never (L0-F19); on
  a queue to the component that may be reordered (`order none`, a `reorder` budget) a message may arrive after messages
  sent after it; with a `dup` budget the peer may have taken a network copy of a message the component sent. The peer's
  side of an explanation is a word of sends and takes: the messages the runtime took fix its sends that arrived, in
  order (but not the sends still on their way), and the settlements say which takes happened, but not when relative to
  those sends. `PeerSide` holds `log`, the component's originals on the queue in queue order from the first one some
  configuration has not passed, each with its id while in flight and `skip` (the network may have lost it), a message
  settled lost left out; and `cfg`, a set of configurations `(e, p, f, u)`. On a queue that may be reordered `log` and `p`
  are always empty: a sent message goes into the `f` of every configuration at once, which counts each kind (L0-F23,
  lemma G; what follows on `log` is of a queue kept in order). I6: *every explanation has a point after
  its last send the runtime took on the queue (or its start) at which it reaches a configuration of `cfg`*: the peer is
  in `e`, has passed (taken, or with `skip` the network lost) exactly the messages of `log` in `p` (and those the log
  dropped, except into `f`), and every action of the explanation after that point, so far, is the passing of a message
  of `log` not in `p` (in queue order, on a queue kept in order; a message passed by `skip` goes into `f`, since it may
  still come; a message settled taken is passed by taking it; a take is the peer's receive, `peerTakes`, as
  `env_receive`: a message outside its protocol is ignored, and a final state of a conversation goes back to the
  initial one, as `tidy`), a send the runtime has not taken, an unseen move, or the take of a message of `f` (where
  `tidy` forgets a closed conversation, the peer starts again from the initial state, and the point is there: section
  3, "The start again"); `u` holds the messages it may have sent before that point that the runtime has not taken and
  that may come after later ones: on a queue to the component that may be reordered, what a contract timeout of the
  peer discarded, what its transport gave up, and what a broker delivered again. Every explanation's state now is so
  reached from a configuration (`peerClosure` computes them, with the sends not taken). The steps: the component's send
  of an original appends it to `log` (`emit`, `peerSent`); a settlement taken clears its id (and, on a queue kept in
  order, the earlier originals', with `skip` under a `loss` budget: section 3 (b)) and moves no configuration, since
  the take may come after sends not yet arrived; a settlement lost removes it from `log` and from each `p`, and, with a
  `loss` budget, puts it into the `f` of each configuration that had not passed it (out of order it is there, and without a
  `loss` budget one of its kind leaves each `f`); a replay's copy is no message of
  the log (E4: the peer ignores it, or takes it as a network copy, an unseen move with a `dup` budget); a delivery the
  step takes replaces `cfg` as `lazyReceipt` says (section 3). Each keeps I6: a point reached before the settlement is
  still one, and the configurations after a delivery are the points right after it of every explanation; a delivery the
  step rejects, and a reply that names a closed exchange and is discarded (`turnAway`), add configurations and remove
  none (section 3, "The message that is not taken"), but one that another reaches by taking its next message: every
  explanation's point is then one of `peerClosure(cfg)`, which is all that is read of `cfg`. `peerNorm` drops a message
  every configuration passed (no explanation's point is before it), and keeps the set finite: `log` holds the originals
  in flight (at most the queue's bound) and at most `PEER_KEEP` = 64 settled messages; beyond, it drops the oldest, and
  each configuration that had not passed it gets its message in `f`, which may then be taken at any later point: an
  over-approximation (it adds explanations, never removes one). The configurations are then tuples of a state, a
  beginning of `log`, and two lists of counts of the contract's messages: finitely many. The lists alone may still have
  exponentially many values (a peer that may send any of N messages in any order: 2^N), so `peerClosure` bounds them: on
  a queue to the component that may be reordered, once it has more than `PEER_CONF_MAX` = 256 configurations it starts
  again from `cfg` with every count of `f` and `u` widened to any number, and, if that is not enough, with every `f` and
  `u` that is not empty widened to every message (`U_ANY` for `u`): each then takes two values. The widening is sound for
  the same reason: a widened configuration stands for more explanations, never fewer; I6 holds, and `lazyReceipt`
  (section 3), which infers a receipt only when every configuration after `M` passed the message, infers fewer, never
  one an explanation does not imply. On an exact port (section 3, step 4) `PeerSide` also holds `fol`, the followed
  configurations of lemma F, kept by the same steps and by `peerRestart` (its queues are kept in order, so its `u` is
  always empty and never widened); `peerNorm` drops a message only when every configuration of both sets passed it, and
  beyond its bound a followed configuration that has not passed the dropped message takes it (no `f`). Each settled
  message of `log` holds `a`, the number of the peer's messages the runtime took on the queue since its settlement, and
  `v`, whether one of them had a value of an opaque or ordered type (or the port has `dedup`). A side of a queue kept
  in order whose configurations are many is bounded at the end of a step or a settlement (section 3, "The size of a
  side"). On a port with `redeliver` the side also holds `rd`: the message taken last, its id if it has one, and the
  numbers in `log` between which the broker may deliver it again (section 3, "A broker's redelivery").

### 2.3 The runtime's transitions

Every change of the runtime's state for `x` is one of the entries below, each inside `exclusive(x, ...)` (an entry on
`x` while another is going on throws `runtime.reentrant_delivery` before it reads or records anything: a transition
that changes nothing). The cases of each entry, by the code that decides them:

| # | Entry and case | Code | Commits | Kind |
|---|---|---|---|---|
| T1 | `receive`: unknown port or message, a value outside its type, no key on a keyed port | `message`, `receiveIn` | nothing | BadMessage (thrown) |
| T2 | `receive`: a reply of a closed exchange (`opts.key` is not `exch[i]`; with no exchange open, `opts.key` has the form of an id that the runtime gave) | `receiveIn` | the counters' reading | discarded |
| T3 | `receive`: the clock outside the date clocks' ranges | `outsideDates`, `receiveIn`, `apply` | the ledger `outside` | refused, a breach of A3 |
| T4 | `receive`, on a port with request clauses: a timeline value outside its window (on any other port it is a case of T5, the model's `late`) | `receiveIn` | the counters' reading; the refusal's record | rejected, no event |
| T4' | `receive`: an opening on a keyed port that the component provides, with `max + 1 + 64` conversation entries (`cap`; section 6.7, rule 4) | `receiveIn` | the counters' reading | deferred (L0-F3, L0-F13) |
| T4'' | `receive`: on a port that keeps `fol` (section 3, step 4), more than `queue + max(queue, 64)` messages in flight on the queue (section 6.7, rule 3) | `apply`, `peerFull` | the counters' reading; `cfg` (L0-F11) | deferred, reason `receipt` |
| T5 | `receive`: the step function's `deliver` | `receiveIn`, then `apply` (`lazyReceipt`) | see T9 to T12 | |
| T6 | `fire` / `timeout` of a stale generation | `fire`, `fireIn`, `timeout`, `timeoutIn` | nothing | discarded |
| T7 | `fire` / `timeout` of the current generation | `fireIn`, `timeoutIn`, then `apply` | see T9 to T12 | |
| T8 | `tick` | `tickIn` | `now`, `dk`; the ledgers | time passes; outside the date ranges (F5b), the ledgers alone |
| T9 | a reading more than 2^53 − 1 from the instance's first (L0-F7); `apply` or `tick`, inside the date ranges: the clock went back; the host fired too early, or a delivery the model cannot take (`disabled`); a timeline value not exact as an absolute number (L0-F7); an internal error | `observeLines`, `passTime`, `tickIn`, `notBack`, `apply`, `absoluteLines` | nothing (`forget`) | thrown |
| T10 | `apply`: the host's external answered with an error, or not a boolean, or impurely (`checkPure`), or the adapter's delivery was reentrant; or its own `fresh` threw, or gave a value that is not opaque or that the instance holds (NV: item5-proof.md, 4.3) | `apply`'s `answers`, `AnswerStop`; the constructor's `fresh`, whose error the step gives as its `violation` | nothing (`forget`) | refused, `runtime_error` |
| T11 | `apply`: `Semantics.step` gives a `violation` of its own | `apply` | nothing (`forget`) | refused, the step's violation |
| T12 | `apply`: `Semantics.step` gives `ok` | `apply`, `prune`, `reschedule` | `r.state` (with the lazy receipts); ids; `inflight`; `peer` | the step's outcome |
| T13 | `settle` of a message in flight, taken or lost | `settleIn` | the queue less the message, `peer` if taken, `tidy`, `prune` | settled |

In every case that reads the clock or the counters, the reading is kept even when the step is not: `observeLines`
moves `tl` to the reading, less the instance's origin (L0-F7), at once (T2 to T5, T4', T7), and `passTime` moves `now` and `dk` in the copy that T12 commits.
`passTime` also reports each owed timed response past its bound (`onViolation`, a property violation) and each
deadline past its lag (a breach of A1); T8 reports the same, and a step after a breach of A1 still commits.

## 3. The mapping: late send, lazy receipt

The model's environment is a peer per port that follows its contract (`ev`), a network that keeps each queue in order
within the declared faults, and queues to the component that hold what the peer sent and the component has not taken.
The real environment has the same parts, but they are not observable at the moments the model needs: the runtime sees
a peer's message only when it arrives, and a peer's taking of a message only when the transport settles it. L0 is
proved with a run `ρ` of the model placed along the runtime's execution by two rules (on an exact port, with the
choices of lemma F, made once the whole finite execution is known).

- **Late send.** A message a peer sends enters `ρ` when the runtime takes it in a committed step: T12 for a delivery
  is `ρ`'s `env_send` of the message followed at once by its `deliver`. Until then it is the network's, and not in
  the model. A message the runtime never commits a step for (T1 to T4, T4', T4'', T6, T9 to T11) never enters `ρ`. One
  exception, the races of the lazy receipt below: a send that the explanation `ρ` follows puts before a take the
  runtime settled earlier enters `ρ` right before that take (an *early send*; lemma F bounds them).
- **Lazy receipt.** A message the component sent leaves `ρ`'s queue by `env_receive` (or `lose`) at the latest when
  the transport settles it (T13), and earlier in two cases. (a) The runtime takes a message that the peer could send
  only after taking it: then `ρ` takes `env_receive` of the first messages of that queue, as few as make the peer's
  send enabled, right before the `env_send`. (b) The transport settles a message while some earlier messages of its
  queue, which the peer took or the network lost before it, are still unsettled; on a queue that keeps its order (no
  `order none`, no `reorder` budget), by E2, that is every earlier unsettled message. Then `ρ` takes, in the queue's
  order, the `env_receive` or `lose` of each of them, as the network did, right before the settled message's own. The
  set `G` holds the messages so received or lost in `ρ` and not yet settled. The later message's settlement does not
  say whether each earlier one was taken or lost, so the runtime's state is the same whichever `ρ` takes (I6 keeps
  both explanations); `ρ` follows what the network did, which exists though the runtime does not see it.

The late send is what makes the queues to the component empty between steps in `α` (I1), so that the model's rules
that read those queues (`tidy`'s entry rule, the `dedup` records' rule, `forget`'s presence test, `freshValue`) read
in `α` what the runtime's state holds. It also makes copies cheap: a copy that the runtime discards or answers from a
record is not in `ρ` at all (section 6.5). The lazy receipt is what lets a peer's reply be enabled in `ρ` when the
runtime takes it; `G` was where the runtime and the model could part (L0-F1).

**The lazy receipt in the runtime (the fix of L0-F1).** The runtime now takes the lazy receipts itself, so that `G`
holds only messages that the explanation `ρ` follows took before the runtime could infer it (L0-G, lemma F): before a
step that will take a peer's message `M`
(`lazyReceipt`, called by `apply` once the clock has passed: the message is not a copy that rule 3 discards or a record
replays, not late, not outside a window, and the protocol gate lets it in), it reads the queue's `PeerSide` (I6):

1. the configurations every explanation may reach before it sends `M` (`peerClosure`): from a configuration of `cfg`,
   passing the messages of `log` it has not passed (in queue order on a queue kept in order: taking each, or with
   `skip` as one that was given up, whose kind goes into `f` since it may still come: L0-F19; a message settled taken
   is passed by taking it, at whatever point among the peer's sends), and the unseen moves of I6 (past a bound, with
   `u` widened to every message: I6);
2. the configurations after `M`: each of those from whose state the peer can send `M`, moved by the send; a broker's
   redelivery also comes from each whose state does not send it, which it leaves as it is ("A broker's redelivery"
   below); one that holds `M` in `u` (sent before, on a queue that may be reordered, or discarded or given up since; a
   widened `u` holds every message) is also kept; if `M` may be a copy the runtime cannot tell (a `provides` port
   without `dedup` with a `dup` budget, or on a `dedup` port a copy that has no record: 6.5), the configurations of `cfg`
   as they are (the peer sent nothing new). If there is none, the peer broke its contract (E1) and nothing is implied;
3. the messages in flight that every configuration after `M` passed are taken off the step's copy of the queue
   (`apply` drops their ids once the step commits): on a queue kept in order, the first `j` originals in flight, `j`
   the least number of them an explanation passes before `M`; the client's message becomes `last` on a `provides`
   port, and `cfg` becomes the configurations after `M` (`peerNorm` drops the messages all of them passed). A message that no attempt
   handed (in the durable runtime every one behind the first unit of its queue; with `serveHttp`, one whose turn has not come) reached nobody, so no `ρ` took it: a
   configuration that passed it is none (`handed`; "Sent, or handed" in f9-redelivery-proof.md 9.4). If no other is left, the peer broke its contract (E1), or a broker ended the message: nothing is implied, and `cfg`
   stays. A peer that is no broker shows all the same that it had what was handed, so that is settled as taken, and the rest stays;
4. on a queue kept in order with no `dup` budget (`follows`), the same for the *followed* configurations `fol` (lemma
   F; an *exact* port is one that has no `loss` budget either, whose network the runtime sees whole): from those of
   step 1 over `fol`, each of a closed conversation that passed the whole log started again from the initial state
   (`peerRestart`, as the model's `tidy` forgets the conversation), those after `M` that passed every message step 3
   takes off, and that, if they have not passed a message settled before (`x`, the first such), have room for `M` sent
   early (`x.a + 1 ≤ queue`, `a` counting the messages of the peer taken since `x` settled) and send early only
   messages with no value of an opaque or ordered type (`valued`, `x.v`) on a port without `dedup`. `fol` becomes them,
   and each settled message of the log counts `M` (`a`, and `v` if `M` has such a value). None has to be *exact* (to
   pass no message in flight that step 3 does not take off): one that is not has room that the runtime's queue does not
   show, and the component gets the room of the one that passed the fewest (`peerPassed`; section 6.7). Only past a
   bound on the messages in flight does the runtime take nothing: the outcome is `deferred` (reason `receipt`, HTTP 503
   with Retry-After), and its id is not recorded (T4''). If no followed configuration sends `M` at all, the environment
   is outside E1 to E5 (the mirror of lemma F would: the peer broke its contract, or the network lost a message on a
   port without a `loss` budget), and the runtime does as on the other ports: nothing more implied.

Every explanation reaches, before `M`, a configuration of step 1 (I6, and its actions since are of those kinds), so
the points right after `M` of all explanations are among those of step 2: I6 holds after the step. A message in flight
is taken off only if every configuration after `M` passed it, so every explanation passed it before `M`: the runtime
settles nothing the peer may not have taken (or the network lost). The review of the previous version found where this
needs the log: a peer that sent `M` and `N` before it took `A`, `A` settled before `M` arrived; a side that applies the
settlement to the states it has at once loses the state the peer reaches by taking `A` after `N`, and a later message
that only that state sends without a receipt then implied one (test/brokers.ts, and the pair `inline/peer-race` of
section 8).

The proof as first written said that `ρ` follows one of the explanations that pass exactly the messages taken off.
That is false: CX2 (section 5.2, L0-G) is an execution in which no explanation does. `ρ` is now chosen with hindsight
(lemma F): the explanation of a followed configuration at the end of the prefix, whose takes are placed as late as
its sends and the runtime's settlements allow; it may take a message before the runtime takes it off (the set `G`),
which makes the runtime count more toward `queue` than the model, and `peerPassed` takes that difference off. Where the
explanation `ρ` follows has the peer take a message after a send that the runtime took after that message settled (the
peer sent `M`, then took `A`, and `A`'s settlement came first), `ρ` cannot take that send late: its `env_receive` of `A`
is at the latest at the settlement (T13), so `ρ` takes the `env_send` of `M` earlier, right before it, and `M` waits in
`ρ`'s queue to the component until its `deliver`. Lemma F keeps those early sends within the model's rules (step 4's
room and values); with E1 and E3 the peer's real run is an explanation, and on a port that is not exact C4f (section
5.2) is the rest. The transport's later settlement of a message taken off finds nothing in flight and changes nothing
(T13). Over HTTP this is what a broker that POSTs a redelivery before it answers the POST of the Nack needs: the
redelivery implies the Nack, and is taken as the model takes it.

**The message that is not taken (L0-F8).** The gate reads the component's side. A client that keeps its contract may
send `M` while a message of the component is on its way to it: the component's side has moved, `M` is outside it, and
the step rejects `M`. The same holds of a message rejected for its instant (`late`) or for a date outside its window,
and of an opening refused past `max`, each alone or in a unit (L0-F16). The client has moved by its send
all the same (rule 1: `env_send` moves `ev`, and rule 4 does not move it back). So the side of a message that the
runtime does not take is written by one function, `peerNotTaken`, whatever the reason, and none of them goes through
what steps 1 to 4 write for a message taken. On a queue kept in order, without a `loss` budget, it *adds* to `cfg` the
configurations of step 1 that can send `M`, moved by the send, and *keeps* those it had; it takes nothing off.

On an exact port the reason decides what `fol` does, since each member is a run of the model with the runtime's state:

- *rejected*: the model has the step, and it changes nothing. The members stay, and those that can send `M` are added,
  moved, within step 4's conditions on an early send (`x.a + 1 ≤ queue`, no value of an opaque or ordered type, no
  `dedup`); `M` is counted in `a` and `v`. A message with a value of such a type on a `provides` port moves none (lemma
  F, `last`);
- *refused past `max`*: the model has the step, and it reports it (`~Refused`, which a property may read). A run
  without the send is not the runtime's any more, so only the moved ones stay, within the same conditions.
  Where a run may send from is computed in one place for this case and for step 4 (`peerFollowed`): it takes
  what it has before it (`peerClosure`), and only then starts again if the conversation is closed (`peerRestart`). An
  earlier version did the two in the other order here, so a run that had the last message still to take did not start
  again, and nothing sent `M`;
- *a timeline value outside its window*, *a redelivery that a record answers*, *a message deferred past the bound of its
  queue*: the runtime commits no step that the model has at that place, and the members stay.

*Why this is I6.* Take an explanation. Either it sends `M` where the runtime took it off the network, from a point that
step 1 reaches: its point after the send is an added configuration. Or it does not send `M`: `M` is a retry of a
message whose first arrival it already counts, or a network copy, or no message of a peer that keeps its contract: its
point before is still one, and is kept. So I6 holds after a rejection on a queue whose side is kept; where none is, see
"Where no side is kept" below. The old ones cannot be dropped: a copy of a rejected message that the runtime cannot
tell (a `dup` budget) would move the client twice (`inline/rejected-copy`), and the retry of a message the gate
rejected once and admits later would have no configuration that sends it. The cut of a later step 3 is the intersection
over `cfg`, and `cfg` only grew: at most fewer receipts, never one that an explanation does not imply.

*Where nothing is added.* With a `loss` budget, or on a queue that may be reordered, step 1 already lets the peer send
a message the runtime has not taken (an unseen send of I6, kept in `u` where it may still arrive): `M` is such a send,
and `cfg` covers it as it is. A copy that rule 3 discards or a record answers is no send. Nor is a retry of a message
whose id the port has seen (a `requires` port, or one with `dedup`): its first arrival moved the side, so its later
rejection does not, also when its timeline value has left the window since. On a port with `redeliver` a message whose
id was seen may be the broker's redelivery, which moves the broker as a send does, if its state sends it: there the
function adds the moved configurations for it too, also when the record answers it (`dedup` with `redeliver`), and
those before stay for a copy or a broker that did not move. On a `provides` port without `dedup` no id is kept,
so there a retry cannot be told from another send: it adds the
configurations of a second send. That is safe: at most it implies fewer receipts. It may also keep a message in flight
that the peer took, so that a later step of the component is refused with `queue_full`: that is the step of the model's
run with two sends, so it is within L0, and a program that `viz check` proves has no such run. On a request port nothing
of this applies: rule RR-R returns the peer to the component's state in the model, `clientSends` does so in the runtime,
and no reply is ever in flight there (RR-S). The two rules agree: each keeps the peer's state the model has after the
refusal, which is `ev = mv` where the model has RR-R and the state after the send where it has rule 4 alone. A message
not taken on a key with no conversation adds nothing either: no side is kept there, and the start below counts it.

*Every path that turns a message away.* The rule is about what the peer did, so it holds wherever the runtime does not
take a message that a peer may have sent. Each path ends in `peerNotTaken`, or has no send to count:

| Path | What the side does |
|---|---|
| `receive`: the gate, `late`, a date or a timeline value outside its window | `peerNotTaken`, rejected: `cfg` and `fol` |
| `receive`: an opening past `max` (`refused`) | `peerNotTaken`, refused: `cfg`, and `fol` by the moved ones alone. Where no side is kept, the start counts it, below |
| `receive`: a redelivery that a `dedup` record answers (`replayed`), on a port with `redeliver` | `peerNotTaken`: `cfg` alone |
| `receiveUnit`: a member rejected, or an opening past `max` | that of the same message alone, above: the unit goes on (L0-F16) |
| `receive` and `receiveUnit`: deferred past the bound of the queue (T4'') | `turnAway`, for each message of the unit (`turnedAway`): `cfg` alone. By E2 the message comes again; if its sender gives it up, `cfg` has its send (L0-F11). The same where the step finds no room at a broker's port, which its message need not be of (f9-redelivery-proof.md 9.4, "The room") |
| `receive` and `receiveUnit`: deferred for the entries (T4') or for retention by age, a violation, a throw, more ids than the capacity | nothing is written: by E2 the message is still at its sender, which sends it again before any later one of the conversation. For the explanations its send is the one that arrives then |
| a request turned away early (a key used again, a window; item 9) | none: a request port has no reply in flight (RR-S), and RR-R returns the client |
| a reply of a closed exchange (T2) | as a message that is not taken: the peer of a `key exchange` port may have one state for all its exchanges (6.7, rule 6), and has moved by it |
| a copy (rule 3, or on record) on a port without `redeliver`, a retry answered from the response index | none: no send. A broker's redelivery is none of these: it comes as a delivery, not as a retry of a request whose answer was lost |
| a hand-off that its sender settles `lost` | none here. A VIZ sender does so only when no try can still be taken, or on the operator's word (L0-F19); the receiver may take one of another sender later, or never. On a port without a `loss` budget it is a breach of E2, reported by the sender (D-FT-1); with one, `cfg` counts it at both ends |
| a quarantined instance, a stopped run | none: no step of the instance follows |

*A unit turned away* (`turnedAway`). A hand-off of a VIZ sender is a unit, also with one message. Its messages are
taken one after the other in one commit, each as if it came alone, those that are rejected or refused too (L0-F16).
Only a message that is deferred, or whose step is refused for a violation or throws, turns the unit away, and then the
whole of it: the instance after it is the one before, and the side with it. For a unit deferred past the bound of its
queue, the commit of what the attempt observed holds the side after all of its messages, each added to the side before
the unit as a send that the component did not take. Its sender still has them, and one outside VIZ may give them up
(L0-F11). Nothing of the unit's attempt is read, and each send keeps the configurations before it, so a retry of the
unit, or of a part of it, is explained too. `fol` stays.

*The start again.* The model forgets a conversation once the component's side is closed and nothing of it is in its
queues (`tidy`), and its peer starts again from the initial state, wherever it was: a client whose opening was refused
and that then took the last message of the conversation before is one. The runtime does not see when: it may still hold
messages that the peer has taken. `fol` has that move (`peerRestart`). `cfg` needs none: at the end of each step
and settlement that leaves a closed conversation with a side, it can come to the configuration `(initial, log, {}, {})` by
what it still takes, as shown below. *This is I6.* When an explanation starts again both queues are empty in it: it has passed every message
of `log`, those dropped from it included, and nothing it sent is in its queue. So its point there is that
configuration, exactly, when nothing was discarded or given up. What was is in no queue: it does not keep the peer from
starting again, and may still come then. For that explanation `cfg` holds another configuration at the same place: the
component's own run (below), which passed `log` too, with the `f` and `u` of the point of `Start(i)` where it began. In
these each kind that can be discarded or given up on this port stands for any number of messages, since the nodes go on
from one conversation to the next, and the peer that starts again is one of them (rule 9 below). It is one for all,
since every configuration may pass the rest of `log`. While the conversation is closed the component sends nothing on
it, so `log` is the same from the last step or settlement to the moment it starts again; and when the component opens
the conversation anew, the configuration is there before the first message of it joins `log`. On a side that was
bounded ("The size of a side") `log` is the part of it that `cfg` tells apart.

*Why `cfg` comes there.* It always has a configuration of the component's own run: one that, once it passes the rest of `log` in order, is where the
component is. By induction over what changes a side. A new side has the initial state (`Start(i)`). A message that the component sends joins `log`, and that
run takes it, since the contract has the move. A message of the peer that the component takes is a move of that run too, from the place where it passed `log`. One
that is not taken keeps the configurations before it, and so does one refused past `max`. A message settled as taken is passed by it. A bounded side
keeps its state and may take each message of `log`. A contract timeout of the component drops the side. A dead letter, or a broker that took the last `Nack`, adds the
initial state itself (`atStart`), with the messages of `log` still to take; out of order, where there is no log, with the most of each kind that a configuration has in `f`. When the conversation is closed the component is in a final state, or a broker's is back at the initial one, and `peerMove` takes a final state for the
initial one: so that run is at the point. The one exception is a message settled as lost on a port without a `loss` budget: that run cannot take it. It breaks the
assumption on the network, and then the next opening shows no receipt, and what is in flight waits for its settlement.

An earlier version added the point (`peerAnew`). It was needed when nothing told the runtime of a dead letter. Before it was removed, each of the
13,822 times that it added the point in test/peer-worlds.ts, test/honest-peers.ts and test/durable-l0.ts was checked, and `cfg` came there without it each time.

*A broker's redelivery.* What a broker does is defined first, since each earlier form of this rule was read off the
model's row and was too narrow. *A broker delivers again the message it sent last, or the one that the component took
last, at any time and any number of times, until it takes an `Ack` that the component sent
after it took that message.* (The model repeats the second, `conv.rd`; the two differ where a later message came and was
not taken.) A redelivery moves the broker as a send does where its state sends the message, and moves nothing elsewhere.
An `Ack` that its state does not have is taken too, and the broker is then at its start (f9-redelivery-proof.md, the model's `env_receive`). One that it
refuses is not taken, and settles as lost. A contract timeout of either end
changes nothing of this: the broker is not told of one, and its own does not give it the `Ack`. A redelivery is a
message on its queue as any other. It may be discarded, given up or overtaken, and then comes after newer ones. A broker
that repeats an older message too, as a partitioned log does that is read again from the last committed offset, is in
this definition only while at most one message of a key is without its `Ack`. On a port with `dedup` that condition is
not needed: the port keeps the ids that it took, a message with one of them may be such a copy, and the configurations
from before it are kept, with those that it moves. A message with a new id may be one too, which was turned away before, so on such a port they are kept at every message, and none shows a receipt (L0-F25). Without `dedup` it is open (L0-F21).

So when a message arrives that may be such a redelivery, step 2 keeps each configuration of step 1: moved where the
broker's state sends the message, and as it is elsewhere. Of what the broker has passed the arrival says nothing
(L0-F10). It is no redelivery only where the side names the message that the component took last, by its id in `rd`,
and this one has another id. If one of the two has no id, the names of the messages are compared. A side that names
none, since it was made after a timeout or by an older version, says nothing, and each configuration is kept (L0-F20).

*Why this is I6.* The point of an explanation is right after the redelivery left. If the message is the one that was
taken last, step 1 has the place from which it left, and step 2 keeps it. If it is one that came last and was *not*
taken, the side does not name it. But the configurations from before it were kept when it was turned away; one of them
is the place from which the broker sent it first, so step 2 moves that one as a send, and what the broker passed since
then it passes after that move, by step 1. If it is an older message, which was discarded, given up or overtaken, it
is in `u`: on a queue where that can be (out of order, with a `loss` budget, or where a contract timeout of the broker
can follow) each message of the broker that comes is put there when it comes (`mayRepeat`), and the nodes below do the
same.

A redelivery that moves nothing can be placed anywhere among the passes around it, since neither changes what the
other does. So a configuration that passed the `Ack` needs no rule of its own. One in which the broker took it sends
no redelivery, and is reached again by passes from one that did not. An earlier version left out the configurations
that had passed the component's last answer (`end` in `rd`), and kept nothing where the side was new: after a timeout
of the component, a redelivery then settled a message that the broker had not. The fields `n` and `end` are still
written, for the versions that read them. `fol` is not widened: a run that sends the redelivery early holds it in its
queue while the component goes on, and lemma F does not build that run. The mirror sends it once it passed all that
the component sent, which is what the model's `redeliver` asks: that is the run in which the redelivery is taken.

*Where no side is kept (the start).* An earlier version of this section said that a rejected opening leaves nothing,
since the queues of its entry are empty, so that both sides start again. That is false, and so was "there is no third
case". The queue *from* the component is empty; the queue *to* it need not be. The model's `tidy` keeps an entry whose
`ci` holds a message, with the peer's moved state (`ev`). The runtime never has such a message in its state (late
send), so `prune` drops the side, and the next message of that peer met a side that began at `{initial}`. The runs
that the old text left out are those of a peer that keeps its contract and has a message on its way when its entry
goes:

- *a close*: the component closes the conversation, and the client's next opening was sent before it took the last
  message. No message is rejected in this run;
- *a rejected opening*: the opening's instant, date or timeline value is outside its window, and a second message is
  behind it;
- *a refused opening*: the port has `max` conversations open (the model's outcome `refused`, a committed step), and a
  second message is behind it;
- *an opening by a copy that has no record*, on a `dedup` port or one with a `dup` budget: the component moves and
  its peer does not;
- the same four with any number of conversations of the key before.

In each, the second message is taken as an opening from the initial state, though the peer sent it from another one.
Its side is then wrong for the whole conversation, and a later message implies a receipt that did not happen, as in
L0-F8.

Nothing the runtime stores tells a key that was never used from one whose conversation ended, nor a peer with a
message on its way from one without. To keep the last side of each closed key would settle it, but nothing says when
the last message on the way has come, so no entry could ever be dropped, and a client that sends rejected openings
with new keys would add one each time. So nothing is stored. A conversation (of a keyed port, or of a port with one
conversation per instance) whose side is not kept starts from `Start(i)` (`peerStarts`), a set of configurations with
an empty log computed once from the contract of port `i`: every point at which the peer may be while the component has
no conversation with it.

*The nodes.* A node is `(m, e, h, y, f, g, u)`: `m` the component's state in the contract, or *closed*; `e` the peer's
state; `y` the oldest messages of the component that the peer has not passed, in order, at most `k` of them; `f` the
kinds of those after them; `g` what a contract timeout of the component discarded, or its transport gave up within a
`loss` budget, and that may still reach the peer; `u` as in I6, with what a contract timeout of the peer discarded or
its transport gave up; `h` whether the peer has sent a message that its own timeout, still to come, discards. The set
of nodes is the least one that holds `(closed, initial, no, [], {}, {}, {})` and is closed under:

1. the component sends: `m` moves (to *closed* at a final state; *closed* sends as the initial state does), and the
   kind goes at the end of `y`, or into `f` when `y` is full or `f` is not empty. On a port with `dead_letter`, a
   `Nack` also leads to *closed*, wherever the contract leads: the N-th one ends the conversation;
2. the peer passes the first of `y`: it takes it (`peerTakes`), or turns it away (rule 8), or, with a `loss` budget,
   the transport gives it up: `e` stays, and the message goes into `g`. If `f` is not empty, either one of its kinds
   takes the free place, and `f` stays or becomes empty (that one was the last), or the place stays free and `f`
   becomes empty (the node was joined from others, and in one of them nothing came later);
3. the peer sends, and the component takes the message: both move;
4. the peer sends, and the component does not take it: `e` moves alone. That is so when `m` has no such transition,
   when the message has an instant, a date or a timeline value (it may be outside its window), when `m` is *closed*
   (the opening may be refused), with a `loss` budget (it was given up, and goes into `u`, from which the component may
   take it later), and at the end that opens the exchanges of a `key exchange` port (the message may name a closed
   one). In a unit it is no different (L0-F16);
5. the component takes a message that the peer does not send now: a copy, on a `provides` port with `dedup` or a `dup`
   budget; a broker's redelivery that the peer cannot send now, whatever is in `y` (one it can send is rule 3). Where a
   redelivery may come late (a `loss` budget, a queue out of order, a contract timeout of the broker), each kind that
   the broker sends or delivers again is also put into `u`, where it stays;
6. a contract timeout of the component ends the conversation: `m` becomes *closed*, what is in `y` and `f` goes into
   `g`, and `y` and `f` become empty. The peer takes a message of `g` at any time (`e` moves as `peerTakes` says),
   before the messages of `y` or after them: nothing says that it came, nor that it will;
7. the unseen moves of I6: with a `dup` budget, the peer takes a kind again; on a queue that may be reordered, it
   takes a later message first, sends into `u`, and the component takes a message of `u`;
8. what the peer may do and the model's peer does not (section 6.7, rule 5): from a state with a contract timeout
   toward it, `e` becomes the initial state, and `h` becomes *no*; the first of `y` is passed with `e` as it is
   (`peerTurns`); and, where a contract timeout of the peer can follow, the peer sends a message that this timeout
   discards: `e` moves, the message goes into `u`, and `h` becomes *yes*. The component takes a message of `u` at any
   later time, on a queue kept in order too, or never;
9. the model's peer starts again (`tidy`): when `m` is *closed*, `h` is *no*, and `y` and `f` are empty, `e` becomes
   the initial state. `g` and `u` stay as they are, since what was discarded or given up is in no queue. But where
   nothing can discard or give up a message of the peer (no `loss` budget, no contract timeout at either end) and no
   broker delivers one again, all of `u` was overtaken and is still in the queue to the component, which `tidy` asks to
   be empty: there `u` becomes empty.

*A count, or any number.* An entry of `g`, `u` or `f` is a kind with a count: at most `n` messages of it, or any number.
One more of the kind than the count may hold makes it any number, and that never goes back. When one is taken, a count
is one less, and *any number* stays. The largest count is one in the nodes' `g`, on a queue kept in order, and `queue` on
one that may be reordered. So a message given up once is not expected twice, and the lists stay finite. For what a
broker sent the count is always any number: the broker may deliver one message again and again, and the runtime cannot
tell a redelivery from a new message, so one entry may be taken more than once. (Until L0-F23 `u` was any number out of
order too, on every port. Lemma G, (0), says why it need not be.)

Nodes with the same `(m, e, h, y)` are one: their `f` are joined, and so are their `g` and their `u`.

*Lemma S. At every point of every execution that satisfies E1 to E4, and for every explanation, the component's state
in the contract, the peer's state at the explanation's point and the messages it has not passed are in a node (a `y`
longer than `k` by its first `k`, the rest by its kinds; what a timeout discarded by its kind, in `g` or `u`).* By
induction on the transitions, over all the conversations of the key, not over one: closing, and dropping the entry,
change `m` alone. Late send makes a send of the peer one transition with what the runtime did with it: taken is 3;
rejected by the gate, `late`, outside its window, or refused past `max` is 4, alone or in a unit; given up within a
`loss` budget is 4, with the message in `u`; deferred (T4') is no send yet, and past the bound of a queue (T4'') there
is a side, which counts it. T13 changes no component of a node: a settlement does not say when the peer took the
message. `peerNorm` drops a message only from the log of a side, never from a node. Rules 2, 7 and 8 are the moves of
`peerClosure`. A message that a timeout discarded has no place in the order any more: rule 6 lets the peer take it
before or after any other, and nothing asks for it: the node from before the take stays in the set. So the node of an
execution in which it comes is there, and so is that of one in which it never does. The same holds of what was given up
(rules 2 and 4). (Before L0-F17 was read a second time it stayed in `y`: a node could go on only once the peer had
passed it, so the peer that never got it was in no node.) A set in place of a string, and a join, only add nodes: a
joined node takes, for each of those it was made of, the step that one takes, which for rule 2 needs the free place that
stays free. The model may also start a peer again (`tidy`, once both queues are empty), which is rule 9. (This lemma
once put that peer where the induction began, with nothing in `g` and `u`. That is false after a timeout: S0 ? A -> S1,
S1 ! X -> S2, S2 ? B -> S1, with a timeout of the component in S2. X is discarded, the peer starts again and sends A,
and the component sends a new X; the old one comes, and the peer sends B. The new X was settled, which had not come. A
peer that is a VIZ service keeps its state and does not start again so. The rule costs receipts only where something can
be discarded or given up: on 1,420 random walks of contracts with timeouts of the component, 1,788 are implied where
1,861 were, with a `loss` budget 230 where 337 were, and none waited.) ∎

*The points.* An explanation's point (I6) is any place after its last send that the runtime took, such that only
passes and unseen moves follow. Take the last one: the place right before its next send, or its present end. On a
queue kept in order:

- where only a message of the peer opens a conversation, and no copy or redelivery can, the next send that matters is
  the opening. A message of the peer that arrives before it is rejected, which is rule 4: another node. So `Start(i)`
  holds the closed nodes whose `e` sends a message the component takes in its initial state. For that opening the
  points are used as they are, without `peerClosure`: what the peer passes before it leads to another node;
- otherwise (the component may open, or a copy, a broker's late redelivery after the `Ack`, or a message that a timeout
  of the peer discarded or its transport gave up), the next send may come at any later time: `Start(i)` holds the
  closed nodes whose `e` sends at all, and those with nothing left to pass. A node that has messages to pass and sends
  nothing is no point: the peer goes on to the next node. That needs every message of `y` to be passed in the end, and
  it is: one that a timeout discarded or that was given up within a `loss` budget, which may never come, is in `g` and
  not in `y`; one that comes and is turned away is passed by rule 8; and to give up another one is a breach of E2.

On a queue that may be reordered, every closed node is a point. A node with `h` is none: the peer has sent there, and
`peerClosure` makes these sends again from the node before them. The messages of `y`, `f` and `g` become the `f` of the
configuration, which over-approximates them (they may be taken in any order). In order, points of one `e` are joined. Out of order they
stay apart, equal ones as one, up to `PEER_CONF_MAX` of them (past it they are joined): Lemma S puts each explanation in a
*node*, so no point needs what two nodes have together, and joined they hold a peer that is in neither. With `order none`, `queue 1`, a key
and I ? Q -> W, W ! A -> T, T ? Q -> W, T ? E -> Z, one node in W has the A to take and an old E on its way; another has taken it, and
its Q and E are on their way. Joined, a peer with A not taken could have sent the next Q, so the Q that shows that A was taken had no room
(until review 215 of L0-F23). The counts of `u` in the start end at 32 (`PEER_START_COUNT`), or at `queue` if that is less, past which the entry is ∞: that is only a larger count. A
redelivery that moves nothing is no such send: the peer's point may be after it, since step 2 keeps every configuration
when it comes. With Lemma S, *I6 holds when a side is made, and at each message rejected or refused while none is
kept*. That needs the point of every explanation, not one of them, which is why `{initial}` was too little.

*From the nodes to the first message of a side.* The induction ends at the nodes, and the side begins with the step
that makes it, so this step is a case of its own: `peerOf` gives `cfg = Start(i)` and an empty `log`, and names no
message of a broker. If the component sends, `peerSent` puts its message in `log`, and no configuration has passed it,
which is so of every explanation. If a message `M` of the peer comes, `lazyReceipt` starts from the points and may use
nothing else, since all that an earlier side knew went with it. `M` is one of these:

- *a send of the peer from its point.* Step 2 has the point, moved;
- *a message sent before*, which a timeout of the peer discarded, its transport gave up, or a later one overtook. It is
  in `u` of the point, and step 2 keeps the point, less `M`;
- *a copy* that the runtime cannot tell. Step 2 keeps every configuration as it is;
- *a broker's redelivery*. The broker is at its point, whatever its state sends. Step 2 keeps each configuration whose
  state does not send `M`, as the side names no message that would tell `M` from its last one.

The last is what L0-F20 lacked. The side of the conversation before knew that `M` was the message taken last; a timeout
of the component dropped that side, and the rule for the new one asked for a mark that only the old one had. So *a rule
of step 2 may leave a configuration out only for what this side itself has seen*. After `M`, I6 goes on as in 2.2. A
message that is not taken while no side is kept makes none, and is rule 4 of the nodes.

*`fol` starts from `{initial}`, as before.* The two sets are read in opposite ways. A receipt needs that *all* of
`cfg` passed the message, so `cfg` must hold every peer. A step needs that *some* run of the model has the runtime's
state, so `fol` may hold only configurations with such a run. Without a store, the runtime cannot know that the key
had a conversation before, so it cannot claim the run in which the opening was sent early in that one. The run of
`{initial}` exists whatever came before: the model's peer opens the conversation then. The mirror is in `Start(i)`
too, so `cfg` allows all that `fol` does.

*What it costs.* (The deferrals counted in this part are those of the rule before section 6.7. There are none now: where
a receipt is not implied, the message is taken and what was sent stays in flight until it settles.) No receipt is lost
where the computed `Start(i)` is `{initial}`, and only the set says so. An earlier
version gave a condition on the contract instead, that a kind which opens a conversation is sent from the initial
state alone. That is false: the peer may be back at the initial state with messages of the last conversation unread,
and be moved by one after its opening (S0 ? A -> L, W ! N -> F, W ? Z -> F2, L ! N -> P: a client that leaves by Z
while N is on its way, opens again with A, and then takes N in L). So the runtime uses no such shortcut, and there is
no such advice to an author. Among the 62 programs of the examples and the conformance cases that section 8 plays,
`Start(i)` is `{initial}` on every port with conversations whose network the runtime sees whole, but for a broker's
(three programs), where a redelivery after the `Ack` makes it larger. With every settlement held back they have 3,377
receipts and 66 deferrals, against 3,443 and none if every conversation started from `{initial}`; all 66 are a
broker's Job with a new id that comes while a Nack of its key is in flight. A redelivery with the id of the message
that it repeats costs nothing. Of the 23 generated keyed contracts, 17 have a larger start, and in 6 of these 18
receipts become 23 deferrals. Where the set is larger, the runtime cannot tell a first conversation from a later one,
so even a client whose messages do not cross waits for the settlement of what it has already taken, where the runtime
before inferred it. That is the price of not storing a set per key.

*Ports of one conversation, and exchanges.* On a port with an instance per key the conversation starts and ends as on
a keyed port, and `Start(i)` is the same. So it is at both ends of a port with `key exchange`. The end that opens
gives each exchange a new id, also in the step of the timeout that closed the last one, and discards a message that
names another one (T2). But that id is on what this end sends, and says nothing of the state in which the peer reads
it. A VIZ service at the other end has one state for the port: it reads the first message of an exchange in the state
where the last one left it, and its own messages name no exchange at all, so none of them is discarded. An earlier
version took `{initial}` as the start there, which holds only for a peer that keeps each exchange apart *and* sends
its id back. Where the peer does send back an id that is closed, the message is discarded and the peer has still moved
by it: the side of the open exchange counts that send, as it does one that is not taken (`turnAway`).

*A contract that changed.* `Start(i)` comes from the contract of the program that runs, and a message on its way may
have been sent under the one before. Theorem 1 is about the runs of one program, and a store continued by another is
open (durable-proof.md, OP-12), so this is no case of L0. The rule for the work on OP-12 is this: a run that finds an
instance of another program, and may continue it, replaces each side whose contract changed, and the start of each of
its ports, by the widest one (every state of the new contract, every kind), and never by what `peerMet` finds, whose
pairs are of one contract. That holds every peer whose messages the
new contract knows, and implies no receipt.

*A unit adds no point.* Each of its messages is taken, rejected or refused as if it came alone (L0-F16), and a unit
deferred is no send yet. While a unit was refused whole for one of its messages, the start of the durable runtime also
had the points at which a message that the component takes was turned away. They are gone, so its start is that of the
runtime in memory.

*How large it is.* With `s` states and `q` kinds sent by the component, there are at most `2 · (s + 1) · s · (1 + q + …
+ q^k)` nodes, and each is visited again only when `f`, `g` or `u` grew since. The sets are joined, so their subsets
are never enumerated; the lists `y` would be, so `k` is not fixed: `k` is 8, and if that takes too much work, 4, then
2, then 1. Each smaller `k` gives a superset: a list is replaced by its beginning and the kinds of its rest. If `k = 1`
is still too much, the start is every state with every kind in `f` (and every kind in `u` where the queue may be
reordered, or where a contract timeout of the peer or a `loss` budget can leave what it sent on its way): the largest
set there is. So a limit only widens the start, and never drops a peer. The set has at most `s` configurations. It is
computed once per port and runtime, when a conversation first needs it, from the author's contract: no client can make
it larger.

*The bound is on the work, counted and not timed* (`PEER_START_WORK`, 120,000 for each `k`), so the set is the same on
every machine: each node that a rule leads to counts 1, or 40 if it is new, and 1 more for each message that its `y`,
`f` and `u` name. A bound on the number of nodes alone is not one on the work: 100 kinds took 8.7 s, and 8 states with
40 kinds 5.4 s, during which the process did nothing else. A node waits once in the list of those to visit, whatever
was joined into it meanwhile, and they are visited in the order they came. Measured on contracts of 1 to 20 states and
12 to 100 kinds, first call in the process: 50 to 120 ms for all lengths together. On the ports of the corpus and of
the pairs of section 8 the set is the one without the bound.

*A deferral ends.* A message waits only past the bound of its queue (T4''). Let `B` be deferred on queue `q`, and let
`F` be the messages in flight on `q`. Each message of `F` settles without `B`, if the peer takes every message that
reaches it, also one its protocol ignores there (`env_receive`), and does not wait for the answer to `B` before it
does. That is a condition on the peer, and C4r names it (section 5.2, C4w): one that answers a message only once its
own `B` was accepted waits on itself. While `B` waits the component sends at most `queue` messages more on `q`, if the
program is proved, so a retry finds the queue under its bound. Lemma W (section 6.7) has the proof, and what it says of
a peer that is a VIZ service and may defer too. What reports the take is:

- in memory, the host's `settle`, which the refused step does not block: a deferral changes nothing and holds nothing
  (T4'');
- over HTTP, the peer's 2xx answer to the POST of the message, which the adapter waits for on its own, while `B`'s 503
  has already been sent with Retry-After;
- in the durable runtime, the `done("taken")` of its hand-off. The message stays in the outbox until then, and is
  handed again after an unknown answer, a wake or a restart. `B` was not acknowledged and no record of it was written,
  so its sender or its broker delivers it again.

So `B` never waits for itself. Before section 6.7 a message was deferred while any explanation disagreed on what was in
flight: then a component that sent again and again left a message in flight at every retry (L0-F9), and two services
could each wait for the other (L0-F12).

## 4. The abstraction

### 4.1 `α`

For a configuration `K` (the instance `I` of `x`, the set `G`, the run `ρ` so far), `α(K)` is the `State` with:

- **the component part**: that of `I.state`, renamed by lemma R (section 4.2), with these differences:
  - each queue from the component (`co[i]`, `c.co`) without the messages of `G` (those `ρ` took and the runtime
    holds: on a queue kept in order its first ones, lemma F) and without the runtime's copies
    (`d: 1`, the copies of a replay); a conversation that is then neither open (`o = 1`) nor holds anything from the
    component is left out, as `tidy` leaves it out;
  - `dd`: the records of `I.state.dd` that the model keeps in `α` (`tidy` without `keepRecords`, evaluated on `α`:
    on a plain port the record of the client's `last` message, on a keyed port the record of the conversation's
    `last` or `rd`), each id renamed by `σ`;
  - `px`: the model's memo along `ρ` (a ghost of the proof, lemma M: `I.state.px` holds every entry of it, with the
    same results, and may hold more);
  - with date clocks, a timer waiting for a date is written the model's way (`tm[k] = null`, `dk.ta[k] = {c, d}`)
    where the runtime arms it at the first instant of its unit (`epoch`, `handle`); an instance whose first step was
    refused has read no date clock yet, and `α` gives `dk.t` and `dk.h` at its `now`, which `syncDates` computes at the
    start of every step whatever they held;
- **the environment part**: `ci` empty but for the early sends of lemma F; `last` that of `I.state` (I2), or a message
  rejected since that `ρ` sent (lemma F); `ev`, `fb` as
  `ρ` left them (`ev` the state of the explanation `ρ` follows, which I6's configurations reach).

Before the instance exists, `α(K)` is `Semantics.initial` (the runtime's `instance` creates exactly that, with the
instance key and the clock: lemma R).

### 4.2 Lemma R (the renamings)

The runtime's state is the model's up to four renamings. τ and η are fixed along the execution; π and σ are maps at
each point of it, and change only for a value or an id that no part of the state holds any more:

- **π, opaque values.** The runtime's `new` gives a value that is not in `α` before the step (`#` and a UUID, or the host's: the
  premise NV of item5-proof.md, 4.3), the model's the smallest `#n` absent from the state before the step and from the
  step's earlier values (`freshValue`; item5-proof.md, Lemma 11, has why it is the state before the step); the
  runtime's instance key is `Runtime.instanceKey(entity)`, the model's `#1`. π maps each value present in `I.state` to
  the one present in `α`; it changes only when a value leaves the state, and then only for that value.
- **σ, `dedup` ids.** The runtime numbers a port's ids 1, 2, ... in the order first taken and never again (I4); the
  model gives a message, at `env_send`, the smallest id absent from the state (`freshId`). σ maps the runtime's number
  of a message taken in a committed step to the model's id of the same message in `ρ` (of its last send there, when a
  copy of a rejected or refused message was taken as a message: section 6.5).
- **τ, time.** The runtime's instants are its clock's, in ms; the model's start at 0. Without date clocks τ is the
  identity and `ρ` starts with `advance` to the instant at which the instance was created (`instance` sets `now` from
  the clock; nothing is armed before, so the `advance` is enabled). With date clocks τ subtracts the first instant of
  the clocks' ranges (`Clocks.from`), and `ρ` starts as `viz run` starts a run there (`dateStart`), then advances to
  the instance's creation.
- **η, timelines.** The runtime takes a timeline's first reading as the instance's start, not as a move
  (`observeLines`, `origin`); the model starts each counter at 0. η subtracts the first reading from the counter and
  from every value of that timeline. Since the fix of L0-F7 the runtime's state holds those values already (η is the
  identity on the state), and η is applied at the boundary: to a reading and to a value on the wire on the way in,
  and undone on the events and the snapshot on the way out.

*Proof.* (π) In `Semantics` and `DslComponent`, an opaque value is compared only with `===` (`convIndex`, the `dd`
lookup, the collections of impl.ts, which keep insertion order, the monitors' bound values, the memo's arguments, the
`for each` key); it is created only by `new` (`handle`'s `fresh`) and by the environment; and the only reads of the
set of values present are `freshValue` and `forget`, which ask "absent from the state" (`new`: the state before the step). A bijection on values that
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
boundary (`boundary`, at the instant `dk.h` of the end of the unit before), the runtime at `unitStart(d)`
(`handle`, `epoch`), the same instant; between, the model's `tm[k]` is null and the runtime's is that instant, and
both forbid time to pass it beyond the lag (`invariants`; the model's `dk.h` is urgent). (η) The step function reads a
counter only through `lineClocks` (`make` adds an offset, `test` compares big integers) and `deliver`'s window (`h +
o`); all commute with a translation, provided every value is an exact integer (at most 2^53 − 1 in size) on both
sides. Before the fix of L0-F7 the runtime checked that of its own, untranslated values only, and a value exact there
could be beyond 2^53 after η (the readings −(2^53 − 1) and then 2^53 − 1 are both exact, and the second, translated,
is not): condition C5. Now the runtime's state holds the translated values, and the checks are the model's own, made
on the same values: `observeLines` refuses a reading whose translation is not exact (no `move` of the model reaches
it), and `deliver` and `lineClocks` (`make`) check the values a message brings and a handler makes, as in the model,
since the runtime runs the same step function on them. A move of the counter whose amount is beyond the exact
integers, between two translated readings that are each exact, is two moves of `ρ`, each exact (a move forward is by
any whole amount; a move back is as many of at most R as it needs, and with fewer left it is a breach of A2, which ends the prefix). The converse, a value exact in the
model and not as an absolute number, which the world could not read, makes the runtime refuse the step (thrown,
`absoluteLines`; or `message` for a value on the wire): T9, no action of `ρ`. The model's budget of moves back is
spent only by `move`; a move before the first step is no move in the runtime, so η's model run has none. ∎

After a breach of A2 no move is left, so each later fall is one too. An instance that a version before stored after a breach may have moves left, and then some of its later falls are not told.
The theorem speaks of the prefix before the first breach, so nothing rests on them.

## 5. The statement

### 5.1 The environment

- **E1 (peers follow their contracts).** Every message a peer sends is one its contract allows in the peer's protocol
  state, given the messages the peer has taken. (durable-proof.md 4.2 has "EA1: nothing": section 9.)
- **E2 (the network).** Each queue is delivered in the order it was sent, unless the contract is `order none` or has a
  `reorder` budget; losses stay within the `loss` budgets. A message that the transport reports lost may have got no
  answer from its receiver: within a `loss` budget it may have been taken, may still arrive, once, at any time, also
  after messages that were sent later, or may never arrive (L0-F19). Without one, it was not taken and does not arrive.
  A message that the runtime answered without taking it (`deferred`, a violation, a step that threw) was not delivered:
  it is still on its way, and its sender sends the same message, with the same id, before any later one of that
  conversation. A sender that gives it up and goes on has lost a message, which is allowed only within a `loss` budget.
  What a contract timeout discarded, at either end, is no longer in a queue: it may still arrive, once, at any time,
  also after messages that were sent later and in another conversation of the key, or it may never arrive (rules 5 and
  6 of section 6.7). `serveHttp` and `serveDurable` keep a deferred message, and those behind it, until it is taken
  (section 6.6), and go on past a message only once no try of it can still be taken (L0-F19); of a client outside VIZ
  both are asked (docs/limitations.md; L0-F11). A `serveHttp` whose process ends loses the messages it had not settled,
  and a try of one may still arrive: for a peer that outlives it, that is a loss beyond the budget.
- **E3 (identity).** Every message carries an id (`receive`'s `id`, the `Message-Id` header), the same for the
  original and its copies and distinct for distinct messages, and, on a keyed port, its conversation's key.
- **E4 (copies).** A copy of a peer's message that reaches the runtime is, on a `provides` port without `dedup`, a
  copy of a message taken before on its queue, within the port's `dup` budget; where it stands among the others is not used (or it never reaches the runtime: the
  HTTP adapter answers a repeated `Idempotency-Key` from its cache); a peer ignores the copies the runtime sends (a
  replay's copies, durable-proof.md EA4), or acts on them within the port's `dup` budget.
- **E5 (the host).** The host fires a timer or timeout with the generation it was given, not before its deadline
  (`fire`, `timeout`), within the lag of it (otherwise A1, reported); its clock does not go back (otherwise refused);
  each external is a predicate (no effect).

### 5.2 The conditions

The first version of L0 had four conditions, and its review added a fifth; the fixes of section 7 remove them:

- **C1 (`dedup` retention)**, removed by the fix of L0-F4: `prune` never drops a record the model keeps (lemma D).
  The review had sharpened it: a bound on the number of records the model keeps at once was not enough, since the
  runtime kept the port's 64 newest records whatever their conversation (L0-F4, "two keys").
- **C2 (pure externals answer alike across steps)**, removed by the fix of L0-F5: the runtime's state holds the
  client's last message (I2), so its memo holds every entry the model's does (lemma M). A `pure` adapter must still
  answer alike within the runtime's memo, which is F7's promise; L0 no longer depends on it across steps, since in `ρ` a
  copy is a message that the client sends anew (T5). What does depend on it is a run in which the copy is a copy: there it may
  have waited in the queue, and the model kept the answers for its values (L0-F30).
- **C3 (openings)**, removed by the fix of L0-F3, and since section 6.7 by the choice of `ρ`: in it the peers of the
  closed conversations took what was left before the next opening, so there is room for it (rule 4).
- **C4 (settlement)**, removed by the fix of L0-F1 (section 3): the runtime settles the receipts a message implies
  before its step (case (a)), and the earlier messages of an ordered queue before a later one's settlement (case (b),
  L0-F1 "out of order"), so that, whenever and in whatever order the transport settles, the runtime holds only
  messages that the explanation `ρ` follows has not taken or took before the runtime could know (`G`, lemma F); and by
  the fix of L0-F2 the HTTP adapter keeps each queue in order (E2 holds for it).
- **C5 (timelines after η)**, removed by the fix of L0-F7: the runtime holds each counter, and each timeline value of
  its state, less the instance's first reading, as the model starts each counter at 0, and translates at the boundary
  (lemma R, η). The step function's exactness checks are then made on the model's values by construction; a reading,
  or a value on the wire, that is beyond the exact integers once translated is a step the runtime refuses (T9).

One residue of C4 is left, on the ports whose network the runtime cannot see entirely. Two points found in the review
of pull request #67, each with a counterexample to the proof as it then stood (CX1, CX2: each is the runtime's
transitions and an exhaustive search of the model's runs that match `α` exactly at each of them, with any `env_send`
and `env_receive` in between), are closed by the closure c2 the owner chose and by lemma F:

- **C4f (unseen faults): what is left of it is about refusals only.** On a port with a `loss` or `dup` budget, or whose
  queue to the component may be reordered (`order none`, a `reorder` budget), the explanations of I6 count the network's
  unseen faults (a message given up, which comes later or never, a network copy the peer took, a message sent earlier and
  reordered) without their budget, and the runtime infers only what every explanation implies. *No step that the runtime
  commits needs a condition for that, on any port* (lemma G, (1), section 6.4b), and none is taken for which the peer has
  no room ((2)). What needs one is a step refused with `queue_full`:

  - on a port with a `loss` budget alone it is refused only where no followed run has the room: `fol` is kept there too,
    for the runs in which nothing is lost but what the transport settles as lost, and the component has their room (rule
    2 of section 6.7). A message that was given up and may still come implies fewer receipts, which are read from `cfg`,
    and takes no room, which is read from `fol`;
  - with a `dup` budget, or out of order, no followed configurations are kept, and the component has the room of the
    explanation that passed the fewest messages in flight. **C4f:** *one such explanation is a run of the model*: its
    faults are within the budgets, the peer has no more than `queue` messages on their way when it sends, and none of
    them that waits behind a take has a value of an opaque or ordered type or comes on a port with `dedup` (lemma G,
    (3)). Where C4f fails, a step that the model takes may be refused as `queue_full`, also of a program that `viz check`
    proves. Nothing is lost by it: the step is not made, its message is recorded nowhere, and its sender's next try finds
    more room once something settled. But a sender may give the message up after some tries. Section 6.4b says which
    refusals are left, and has the design that would close them.

  Until L0-F23 `peerPassed` gave no room at all on the ports of the second point, and every message in flight there
  counted until it settled. This section then said that the host meets C4f by settling a message as soon as the peer
  takes it. No host can: over HTTP the peer's next message and its answer to the POST race each other, and the durable
  runtime settles the messages of one commit together, as one unit (to the broker of a port with `redeliver`, each by itself).
- **C4r (races), closed by c2.** Where the explanation `ρ` follows has the peer take a message the runtime settled
  before a send of the peer arrived, and make that send before the take (section 3), `ρ` takes the send's `env_send`
  at the latest at the settlement, earlier than the late send, and the message waits in `ρ`'s queue to the component
  until its `deliver`. That needs room in the queue (`used < queue`), and the rules that read the queues to the
  component (`tidy`'s entry rule, the `dedup` records' rule, `forget`'s presence test, `freshValue`, the `for each`
  monitors' `introduce`) must read the same in `α` with the waiting messages as without them.

  **CX1: without a bound on the peer's messages in flight, the runtime before c2 refused a step no run refuses.** The
  pair `inline/peer-race` with `queue 1`, a message `C` and `L ! P -> Q`, `L2B ! P -> Q`, `Q ? C -> Z` (the component
  sends `C` on `be?P`; test/durable-l0.ts `inline/cx1-queue1`). The peer sends M, then N, then takes A, then sends P:
  it follows its protocol (E1), with two messages on their way at once. The runtime: `Go` received (A in flight), A
  settled, M and N received (B in flight), P refused, `queue_full` (B stays in flight: the explanation in which the
  peer sent M and N before taking A sends P without taking B). No run of the model matches: after A's settlement `α`
  holds nothing in flight, so A's `env_receive` is at the settlement; the explanation that sends P without taking B
  then needs M and N sent before it, which `queue 1` does not allow, and the other one needs B taken before P, which
  `α` still holds. With `queue 2` the same transitions have a matching run. The runtime cannot tell this peer from one
  that took A first: only the peer's bound does. Three closures were put to the owner: A (E1 includes the contract's
  `queue` for the peer), c1 (the peer's side drops the explanations that need more early sends than `queue`, which may
  settle a message a peer that breaks the bound has not taken), and c2 (deferral). The owner chose c2: no new
  assumption on the environment.

  **c2.** On an exact port (section 3, step 4) the runtime keeps, besides `cfg`, the followed configurations `fol`. As
  first built, it deferred a peer's message while none of those after it passed no message in flight but those it takes
  off: then the explanations it can follow disagree on a receipt the message needs, and the runtime can neither settle
  it (the peer may not have taken it) nor, it was thought, take the message without it. That deferral ended only at a
  retry that found nothing in flight, which a component that sends often may never give (L0-F9), and two services could
  each wait for the other (L0-F12). Since section 6.7 the runtime takes the message, settles nothing more, and gives the
  component the room of the followed run that passed the fewest messages in flight. In CX1, P is received at once: the
  followed run is the one in which the peer took A first, then B, and there the queue has room for C; B stays in flight
  until it settles. With `queue 2` a run that has not taken B sends P too, and it is that one's room that counts. Lemma
  F (section 6.4a) proves that every step the runtime commits or refuses is the step of a run of the model, with the
  early sends within the model's rules.

  What is left of the deferral is a bound: past `queue + max(queue, 64)` messages in flight on the queue, the message
  waits (T4''). Lemma W (section 6.7) says when that ends: always, with
  a peer that takes what comes; between two VIZ services, unless both directions of one key pass the bound, which is
  L0-F15. It needs no condition on whether the peer's real run is followed. A message with a value of type `time` or a
  timeline value is checked against its window at each attempt, as any delivery: one whose window passes while it is
  deferred is then rejected (`late` or `window`), not taken. A deferral is no action of `ρ`, so none of this is a
  condition of L0, which is a statement of safety.
- **C4w (a peer that waits on itself).** The deferral above ends when the messages in flight are settled, and E2 lets
  a peer take its time. It does not let a peer make its take wait for the runtime's answer to a message of its own: a
  peer that answers `M` only once its `B` was accepted gets 503 for `B` until it answers `M`. Over HTTP that is a peer
  whose handler of the POST of `M` sends `B` and does not answer before `B` got a 2xx; it must answer `M` first, or
  answer it when `B` gets a 503 (`Retry-After`), as a broker does that delivers again within its answer to a Nack. In
  process it is a host that calls `settle` only after `receive` answered `received`. This is a condition on the
  liveness, not on L0. Two VIZ services could come to wait for each other so though neither handler waits
  (L0-F12, closed by section 6.7; L0-F15 is what is left).
- **L0-G (the choice of `ρ`), closed by lemma F.** The proof said that `ρ` follows an explanation that passes, before
  each message the runtime takes, exactly the messages the runtime takes off, so that `G` is empty. That is false.
  **CX2**: `contract Back { message A message M message N queue 2 protocol { initial I I ! M -> J1 J1 ? A -> K1
  I ? A -> I2 I2 ! M -> J2 J2 ! N -> Z } }`, the component of `inline/peer-race`'s shape sending A on `cli?Go`, with
  empty handlers for M and N (test/durable-l0.ts `inline/cx2`). The peer takes A, sends M, then N, and A's settlement
  comes late: it keeps every bound. The runtime keeps A in flight after M (the explanation that sent M before taking
  A, J1, passes nothing) and takes it off at N (only J2 sends N). No run of the model matches `α` exactly: after M,
  `α` holds A, so the peer is in J1, which never sends N. The runtime's behaviour is right; the proof's choice of `ρ`
  was not. Lemma F chooses `ρ` with hindsight: here the run in which the peer took A before M, with `G = {A}` between
  M and N. G7 did not see it, as `α` was compared only once nothing was held back; it now compares `α` up to `G` at
  every step of `--late-settle`, and `--strict-g` plays the old choice, which fails on CX2.

### 5.3 Theorem L0

*Let `P` be a program, `g = viz gen(P)`, and `E` a finite execution of `new Runtime(g, opts)` on entity `x` in an
environment that satisfies E1 to E5, with C4f for a step refused with `queue_full` on the ports it names. Then there is a run `ρ` of `M(P)`, chosen for the
whole of `E` (lemma F: on each exact queue and each lifetime of its side, the lineage of a configuration of `fol` at
the end of `E`), such that, up
to the first breach of a monitored assumption reported on `x` (A1 to A3 of PO11, the clock going back) and up to the first
violation reported on `x`, after every transition of `E`:*

1. *`α(K)` is the component part of the last state of `ρ`, up to R, with `G` the messages the runtime holds that
   `ρ`'s peer took, and an entry of a closed conversation whose messages are all in `G` counted as forgotten (lemma F,
   section 6.7);*
2. *every committed step of `E` (T12) is, in `ρ`, an `advance` to its `now` and the counters' `move`s to its reading,
   then a `deliver` (after the late send and the lazy receipts it needs), `timer` or `timeout`, with the same outcome,
   events, and calls with their results;*
3. *every step of `E` refused with a violation that the step function gave (T11) is that violation of the model from
   `α(K)` (after the same `advance` and `move`s), and every other transition that is not a committed step (T1 to T4,
   T4', T4'', T6, T8 to T10, T13) is either no action of `ρ` or one of `advance`, `move`, `env_receive`, `lose`, and
   changes nothing of `α` but `now`, `dk`, `tl` and the queues from the component. Where the violation is `queue_full`,
   `ρ` may leave out openings that the runtime refused at `max` before it, and with each the messages that the same peer
   sent after it in that conversation and that the gate rejected (section 6.7, "A step refused with `queue_full`"); a
   program that `viz check` proves has no such step.*

*In particular, every finite sequence of events the runtime reports on `x` is the sequence of events of a run of
`M(P)`, so a property that `viz check` proved of `P` is not violated by a step of the runtime.*

`ρ` depends on the whole of `E`, not on its prefix only: in CX2 (section 5.2) the run for the prefix that ends after M
may have the peer send M before taking A, and the run for the prefix that ends after N must have it take A first. So
the run for a prefix of `E` is in general not a prefix of the run for `E`, and the theorem gives no single run built
step by step along an infinite execution. It gives, for each finite execution, one run that matches it after every
one of its transitions, which is what a verdict of safety needs: a step the runtime takes that violates a property is
a finite prefix of its execution, so a run of the model would violate it too. L0 claims nothing of a property that
only an infinite run violates (no claim of liveness or of quiet runs rests on it here; `respond` and the deadlock
check are the checker's, and the runtime reports only violations at a step).

The last sentence needs the first breach and violation cut: after a violation the runtime goes on (a late response is
reported and the step still commits, `passTime`; a refused step leaves the instance as it was), where the model's run
ends. A proved program has no violation in any run of the model, so for it the cut at a violation is never reached.

**A port with `redeliver`.** What the ledger of such a port does (a delivery, a settlement, a report) is not proved here: that each of its steps is one of the model's broker is the argument of f9-redelivery-proof.md 9.4, which is tested, under the assumptions of its section 6, and HR1 and HR8 of 9.4 (its open item B16 is the proof).

**Status.** But for that, the theorem is proved under E1 to E5, and C4f for the refusals it names (section 6). Items 1 and 2, and the
statement on the events that the runtime reports, need no C4f (lemma G, (1)): they hold up to such a refusal, and also
after one that no run of the model has, which changes nothing. Before c2 it was false for the runtime (CX1, a
peer with more than `queue` messages in flight), and before lemma F its proof did not hold (CX2). The rules of section
6.7 changed the runtime after that proof was read; the proof of what they change is in that section. It says nothing of
liveness: when a message deferred (T4', T4'') is taken is lemma W's to say (section 6.7).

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
`mv`, `te`) and splices the conversation (on a broker's port it sets `o`, `mv`, `te` and `gu` of it), `observe`, `hasHandler`. `handle` reads `v`, `px` (memo hits), `mon`
(watching), `ik`, `dk`, `tl`, the clock, and `fresh`, which with the model's default reads every opaque value of the
whole state before the step (`freshValue`; lemma R makes the two choices equivalent); the sends read `mv` or the conversation
(`convIndex`, `o`, `mv`) and the queue's count of messages that are not copies (`used`), and write the end of the
queue; on a broker's port `deliver` reads the mark `g` of the head and writes `gu` and the marks of `rd`, and `sendConv` reads `rd` and `gu` and marks what it sends: `rd`, `gu` and the marks are of the component part, and the head's mark is given with the head; the record is pushed to `dd`. `tidy`, after the step, is lemma T. None of these reads `ev`, `last`, `fb`, or a
queue to the component other than the head taken. ∎

The model's environment rules read and write the environment part, and `env_receive`, `lose` and `dup` also the queues
from the component; they are not steps of the runtime.

*Lemma P' (`G`). Let `s1` and `s2` be as in lemma P but for the queues from the component, each queue of `s1` being
that of `s2` with some messages more at its head (`G`), and for the memo, `s1`'s holding every entry of `s2`'s with
the same result (lemma M). If `step(s1)` is `ok`, or a violation other than a `queue_full` of such a queue, then
`step(s2)` is the same (kind, events, outcome, calls and their results), and the component parts after it are the
same but for those queues, which differ by the same messages, but for those of a conversation the step removes (a
`timeout`: both successors are without it, so equal on it, and `G` loses its messages there), and for the memo,
`s1`'s again holding every entry of `s2`'s with the same result.* By the list above, the step reads a queue from the
component only through `used` (compared with `queue` when it sends) and writes only its end, but for a `timeout`, which
removes the conversation it closes, its queues included, from both states alike (`Semantics.timeout` splices it out; the
runtime then no longer holds its messages of `G`, and their settlements find nothing in flight); `used(s1) ≥ used(s2)`,
so a send that fits in `s1` fits in `s2`, and the violations other than `queue_full` read no queue from the component.
The memo is read only by a pure call, which gets the same result on both sides (an entry of `s2` is one of `s1`; one of
`s1` only is a result the model may give, lemma M), and written alike; `tidy`'s `forget` then drops an entry in `s1`
only if its values are nowhere in `s1`, so nowhere in `s2` either (a value of `s2` is one of `s1`: the messages of `G`
only add values), and the inclusion is kept. An entry `s1` keeps and `s2` drops (a value of a message of `G`, not stored
by the handler) is the surplus lemma M allows. `tidy`'s other rules are lemma T. Nothing downstream needs the memos
equal: `α`'s `px` is the model's along `ρ` (4.1), which lemma M and this inclusion are about. ∎

### 6.2 Lemma T (`tidy`)

*On a state whose queues to the component are empty, `tidy` keeps a conversation if and only if its `o` is 1 or its
`co` is not empty, and resets `mv` and `te` of one whose component side is final, and `ev` of one whose peer side is
final; this is the same function on `I.state` and on `α`, up to the conversations `α` leaves out. A conversation the
runtime keeps for messages of `G` only (`o = 0`) is one the model forgets.*

*Proof.* `tidy` (step.ts): the reset of `x.o`, `x.mv`, `x.te` reads `x.o` and `x.mv`; the reset of `x.ev` reads `x.ev`
(environment, written only); the filter reads `x.o`, `x.ci.length` (0) and `x.co.length`. A conversation `α` leaves
out has `o = 0` and only copies and messages of `G` in `co`; its fields are those of a fresh entry except `co` and
`last`, which no later step reads but through `used` (copies aside, the messages of `G`: at least the model's, lemma
P') and the end where sends go, and the count of entries (`cap`), which no
taken or refused opening reads in the runtime but as section 6.7, rule 4 says; so `α` leaving it out and the runtime
keeping it differ in nothing a committed step reads. The `dedup` rule and `forget` are lemmas D and M. ∎

This is the projection lemma's clause on `tidy` of durable-proof.md 4.5, exactly: with late sends, the model keeps a
conversation for a message to the component never, so "the model forgets it or keeps it with nothing of the component
in it" becomes "the model forgets it".

### 6.3 Lemma D (`dedup` records)

*`α.dd` is the model's `dd` along `ρ`, and a delivery on a `dedup` port finds a record in the runtime if and only if
the message is a copy of one whose handler ran in a committed step, and its record is one the model keeps, one of those
that Lemma D2 names, or among the last 64 others of the port; when the model finds one, the runtime finds the same.*

*Proof.* The runtime keeps every record its handler made (`keepRecords: true`, so `tidy` never filters `dd`), and
`prune` drops only records the model does not keep and Lemma D2 does not name, beyond the last 64 of them per port; the model keeps a record
while its id is in its conversation's `ci`, `last` or `rd` (`tidy`). With late sends `ci` is empty in `α`, so the
model keeps exactly the records of the client's last messages and of the broker's unacknowledged ones, at most two
per conversation entry; `prune` evaluates the same test on `I.state`, whose `last` and `rd` are `α`'s (I2) and whose
conversations are `α`'s and those `α` leaves out (lemma T: those have no record the model keeps). So a record the model
keeps is kept by the runtime, and when the model finds a record the runtime finds the same (before the fix of L0-F4,
`prune` kept the last 64 records of a port, whatever the model kept: condition C1). When the runtime finds a record the
model has dropped, it replays; a replay is no action of `ρ` (section 6.5), so the model's record is never needed
there. The lookup is by port, conversation key and id on both sides (`deliver`); the id is the runtime's number,
mapped by σ. ∎

### 6.3a Lemma D2 (how far behind its message a copy can come)

In `ρ` every send is late, so a queue to the component is empty between two steps, and the model keeps the records of `last` and `rd` alone.
A network that holds a copy is another run of the model: there the copy waits in the queue, and `tidy` keeps the record of its message
until it is taken, whatever was handled meanwhile. The runtime does not see the copy before it comes. Theorem L0 holds of it all the same,
since `ρ` takes a copy without a record as one more message of the peer (6.5); but then its handler runs twice, which `dedup` says that it does not. This lemma says which
records are needed so that it does not.

*Let `i` be a port with `dedup` and without `redeliver`, whose queue is kept in order but for a `reorder` budget. Let `q` be its `queue`, and `D ≥ 1` and
`N` the sums of the `dup` and of the `reorder` budgets that cover it. In each run of the model, between the step that makes the record of a message
`m` and the take of a copy of `m`, at most `B = (q - 1) + (D - 1) + N` other records are made in the conversation of `m`. So a copy is answered by one of the
last `B + 1 = q + D - 1 + N` records of its conversation.*

(`recordsWithCopies` in `packages/vizlang/src/runtime/place.ts` is this number, in one place.)

*What it uses of the rules* (docs/spec.md, "Actions"):
1. At most `q` messages that are no copies are in the queue to the component (rule 1). Rules 7 and 8 make copies only, each for one `dup`, and no copy becomes an original again.
2. A take of a message that is not the first of its queue costs one `reorder`, however many it passes.
3. On a `dedup` port a copy that is taken before its original *is* the message, and the original, still in flight, becomes the copy. Rule 7 does not copy a
   copy, so it makes none of that message from then on.

*Proof.* Let `e0` be the entry of the queue whose take, at `T`, made the record of `m`; `c` the copy, which joined the queue at `t` and is taken at `T' > T`. Each other record between was
made by the take of an entry `e(x)`, of a message `x`. A message makes one record, so the messages `x` differ from each other and from `m`.

*Those that joined after `c`.* Each was taken while `c` was before it: one `reorder` each.

*Those before `c`, with `t < T`.* Each was in the queue at `t`. If `e0` is no copy at `t`, it is in the queue then too, and has one of the `q` places: at most `q - 1` of them are
originals. If one is a copy at `t`, a `dup` was spent on its message: on itself, or, where it is an original that became the copy, on the one that was taken before it. That makes at most `D - 1`, since
`c` took one for `m`. If `e0` is a copy at `t`, or joined later, then two copies of `m` took a `dup` (`c`, and `e0` or the one that passed it): at most `D - 2` copies, and `q` originals. The sum is the same.

*Those before `c`, with `T < t`.* At `t` the original of `m` is no longer in the queue, or is a copy, so rule 7 did not make `c`: rule 8 did, and `m` is the last message that the client sent in the
conversation. So each `x` was sent before `m`. Those that are still originals when `m` was sent were in the queue then, beside which rule 1 let `m` in: at most `q - 1`. Each of the others is a copy, or became one, for a `dup` of its own: at most `D - 1`.

Each `e(x)` is counted in one of these, and the sum is at most `N + (q - 1) + (D - 1)`. ∎

*A message that was turned away first* makes no record when it is taken; a copy of it makes one, if the protocol allows it then. So `e(x)` may be a copy though nothing of `x` was lost. The proof counts it by its `dup`, and asks for no `loss`.

*How tight it is.* The bound is met by some run for each `q ≥ 2`, and for `q = 1` with `D = 1`. With `q = 1` and `D > 1` the most is smaller (none with `N = 0`, and `B - 1` with `N ≥ 1`), and the runtime
keeps more than it has to: one formula is simpler to hold than two. Found by a search of every run with these rules alone (`D` up to 2 with `q` from 5 to 7 and `N` up to 3; `D = 3` with `q` up to 4 and `N` up to 2; `D = 4` with `q` up to 3 and `N` up to 1), which found no run
above it, and by the step function itself for small budgets, also with a `loss`, keys, messages that open and close, and messages that are turned away. The gate `records` of `test/durable-runtime.ts` does the last for seven contracts.

*On a keyed port* the queue is that of the conversation. The model keeps the conversation while the copy is in it, also once it has closed for both sides and while its key opens again, so the lemma is on all the records of the port with that key, and that is what
`pruneRecords` counts. What the runtime's use of it rests on, besides E1 (the client sends no more than `queue` lets it), E2 and the budgets of the whole run:
- *A copy comes in the conversation of its original* (E3: with its key). One that comes with another key finds no record.
- *The conversation lives in the runtime* at each step between: it is in `cv`, or a broker holds it (`rest`). A number of newer records only grows, so a record that is kept at the last of these steps was kept at each.

**What no number answers.** Two kinds of copies come later than that, and the runtime cannot know that one is on its way:
- *of a conversation that has closed*: the model keeps it while the copy is in its queue. The runtime has nothing in flight on it and forgets it (lemma T), as it must: it would otherwise keep each conversation that there ever was;
- *under `order none`*: a copy can come behind any number of messages.

Their records are among the others, of which the last 64 of the port are kept (`retention.records`; `recordHorizon` of the durable runtime). A copy whose record has gone from there is not run, and is told as a breach (Q10 of durable-proof.md; L0-F29), in both
runtimes. The model answers it, so this is a difference of the two, seen by the sender and told to the host. It is open. Ways to close it:
(a) retention by age, where a record stays for as long as a copy may be on its way, and a full port defers a new message (L9a of durable-proof.md; an internal option of the durable runtime until M3 of item 9);
(b) the sender says with each message which older ones it may still send, and the runtime drops the records below that: exact, but a header that each client has to give;
(c) a larger `retention.records`, which the host can set today where it knows its traffic.
**Recommended: (a)**, with (c) until then. On a port with retention by age L9a takes the place of this lemma.

The lemma is not claimed for a port with `redeliver`, where the broker sends from a queue of its own; the record of what it may send again is `rd`'s, which the model keeps.

**What it costs.** A keyed port keeps up to `q + D - 1 + N` records for each conversation that lives, where it kept one. A record has about 55 bytes in the instance, and more with the values of the replies. With `queue 2` and `dup 1`: 264 records for 100 conversations (164 before), 664
for 300 (364 before); with `queue 16` and `dup 1`, 1,664 for 100 conversations (164 before), a quarter of an instance of 380 kB. An in-process runtime with no `retention` also remembers of each record that went its key, under the number that the id has already. Measured with 100,000 messages, each on a key of its own, that is about 95 bytes for each message with a key of 33 characters, and 40 on a port with no key, beside the 60 to 65 of the id. As with the ids, it has no end but the one that `retention.ids` gives to both. A step (a message and
the settlement of its answer) took 1.7 ms before in the last of these and takes 3.7 ms; in the others it is faster than before (100 conversations with `queue 2`: 2.0 ms, now 1.2), since a step no longer copies the records, which never change, and looks up each conversation once. Each is the least of many short measures, on a machine with other work.

### 6.4 Lemma M (the memo of pure externals)

*`I.state.px` holds every entry of the model's `px` along `ρ`, with the same result, and every call the handler makes
gets the same result on both sides.*

*Proof.* Both drop an entry when one of its opaque or ordered arguments, other than `none`, is nowhere in their state
(`forget`, called by `tidy`); neither drops one for an argument that is `none`. The runtime's state is `α`'s component part with `last` (I2), plus the records of D's surplus, the copies and
the conversations `α` leaves out, and the messages of `G`; the model's adds to `α` only its `ev`s and `fb`, which
hold no value, and the early sends of lemma F waiting in `ci`, whose only opaque value is a key that a conversation
of both holds. So every value
present in the model's state is present in the runtime's, and the runtime keeps every entry the model keeps (it may
keep more). On a call: if both hold the entry, the same result; if only the runtime does, the model calls, and any
result is a model result, so `ρ` takes the runtime's. (Before the fix of L0-F5 the runtime's state had no `last`, and
dropped entries the model kept: condition C2.) A copy the runtime cannot tell (a `provides` port without `dedup`)
sets `last` to itself, which is the client's last message in `ρ` too, since `ρ` sends it anew there (T5). ∎

### 6.4a Lemma F (the followed explanations; C4r and L0-G)

Fix an exact port (section 3, step 4: its queues kept in order, no `loss` or `dup` budget; the last paragraph is of a
`loss` budget) and one of its queues from the component `q`, with its `PeerSide` from its creation to its drop (`prune`
drops it with its conversation; a `timeout` splices the conversation). A *lineage* is a sequence of configurations `c0,
c1, …, ck`, `c0` the initial one and one after each message the runtime took on `q` in a committed step (and after each
it rejected that the lineage sends), each `cj` reached from `c(j-1)` as step 4 of section 3 does: passing messages of
the log in queue order (each a take, `peerTakes`), a restart (`peerRestart`), a pass forced by `peerNorm`'s bound, then
the send of the `j`-th message. By induction on the transitions, every configuration of `fol` ends a lineage (step 4,
`peerNorm`, `peerRestart`, `peerRestarts`; a settlement moves no configuration; one lost would remove a message from
`p`, which E2 excludes on an exact port).

*The run of a lineage.* For a lineage `λ`, `ρ_λ` places the actions of `q`'s peer among the runtime's transitions:
each take of a message `x` (`env_receive`) at the latest point that is before the runtime takes `x` off (its
settlement, T13, or the cut of the arrival that takes it off) and before the `env_send` of the first send `λ` makes
after passing `x`; each send `Mj` right before its `deliver` (late), unless `λ` makes it before passing a message
whose take is placed earlier, and then right before the first such take (early). The model's `tidy` follows each
action, as it does.

*Lemma F. In an environment that satisfies E1 to E5, after every transition, for every configuration `c` of `fol`
and lineage `λ` ending in `c`:*

1. *`ρ_λ` is a run of the model on `q`;*
2. *the component part of its state is `α`, with `G_λ` the messages the runtime holds that `ρ_λ` took: on `q` a head
   of the runtime's queue;*
3. *the mirror configuration (it passed every message of the log, in the component's own protocol state) is in `fol`.*

(Before section 6.7, (3) also said that `fol` has an *exact* configuration, one that passes no message in flight, and a
message after which none was left waited.)

*Proof.* (1) The takes are in queue order (`λ` passes the log in its order) and each after its message's send; each
is the peer's move (`peerTakes` is `env_receive`'s). Each send is the peer's move (`peerMove`, `env_send`'s). Sends
keep their order in `ci`: an early `Mj` is placed before a take placed after the `deliver` of every earlier send.
Room: at a late send `ci` is empty (an early send is delivered before every later send). Early sends are placed
before the take of `x`, the first message `λ` had not passed when they arrived and that the runtime settled before
(a message taken off by a cut is passed before the arrival by every configuration step 4 keeps); they are the
messages the runtime took on `q` since `x` settled, `x.a` of them before `M` and `M`, and step 4 keeps a
configuration that has not passed `x` only if `x.a + 1 ≤ queue` at each arrival; a later settled message has no more
since its own settlement, so `used(ci) < queue` at each early `env_send`. The forced pass of `peerNorm` is the take
of a settled message whose early sends were so counted. A restart: once the conversation is closed (`o = 0`, the
component's side final, which `α` shares) and `λ` passed every message of the log, `ρ_λ` has taken all of them
before its next send, so `tidy` forgets the conversation and the peer's next send opens a new one from the initial
state, which is what `peerRestart` gives `λ`; a configuration that has not passed one still has it in `co` at its
next send in `ρ_λ`, and keeps its state. An opening the runtime takes is enabled in `ρ_λ`: the model counts no more
conversation entries than the runtime (lemma T). (2) Each take is at or before the runtime's removal, so `ρ_λ`'s
queue on `q` is the runtime's less a head `G_λ`. The early sends leave `α` as without them: such a message has no
value of an opaque or ordered type but its key (step 4), and its conversation exists in both (a side lives only
while its conversation does, and a restarted lineage sends nothing early before its next arrival), so `freshValue`,
`forget`'s presence test and the `for each` monitors' `introduce` read the same; its instants, dates and timeline
values are taken or checked at its `deliver`, which `env_send` does not read; an exact port without `dedup` gives
it no id, and a port with `dedup` has no early send (its `last` and records would move); `last` on a port without
`dedup` is read by `resend` (environment) and by the memo, which reads no plain value (lemma M); `tidy` keeps a
conversation while `ci` holds an early send, and the runtime keeps it then (its side lives); a `timeout` splices the
conversation in both and ends the side, so no early send waits then. A committed step from such a state is the
model's by lemma P' and T; the rest is section 6.5. (3) Initially `c0`. A send adds a message no configuration
passed; a settlement turns a message in flight into a settled one; a restart or a forced pass moves only
configurations that passed every message in flight, or only settled ones; step 4's case where no configuration sends
the message does not arise, as the mirror does. The mirror: its takes are the component's
sends in order and its sends the runtime's takes, each enabled from its state, which is the component's (the gate
reads the same transition); it passes every message, so it is kept by every filter of step 4, and restarts when the
component's side closes, as the component's state does (`tidy`). ∎

*A rejected send in a lineage.* After a rejected `M`, `fol` holds each configuration as it was (`λ` does not send `M`)
and, where step 4's conditions allow, moved (`λ` sends it). (1) The send is the peer's move; it is late, or early with
the room counted, since `a` counts `M` for every configuration (one that does not send `M` then has more room than `a`
says: it may be left out where it need not, and the mirror stays). Its `deliver` is enabled, `ci` holding `M` at its
head, and is rejected as the runtime's is: the gate reads `mv`, the instants and dates are the action's and the
component's clocks. (2) `α` is as without it, by the argument on early sends: no value of an opaque or ordered type but
its key enters the state, a conversation made for `M` alone is forgotten by `tidy` after the `deliver`, and `rd` is not
touched. (3) No configuration is removed, so the mirror stays: nothing is ever deferred at a rejection, and nothing
taken off.

*A refused opening in a lineage.* The step commits: its event is the model's, which the properties read. So `λ` must
send `M`, late, or early with the room counted, and no lineage without the send goes on: only the moved members stay.
`M` may have a value of an opaque or ordered type on a `provides` port, late: the runtime keeps `M` as the client's
last message (`lastSent`), as `env_send` does, and `tidy` forgets both with the entry. (1) and (2) are then as for a
message taken, whose step 4 this is but for the receipts. (3) The mirror sends `M` from the initial state once it passed
`log`, which is also the state the component's closed side reads, so it is one of the members kept.

*A set that was cut, and a redelivery.* Two rules of section 3 touch `fol`, and each keeps the lemma.
`peerBound` keeps some of its members, the mirror among them: (1) and (2) speak of one member at a time, and (3) asks
for that one. (It also keeps those that passed no message in flight, as many as fit: the room of rule 2 is that of the
members kept.) A lineage that ends in a kept member had each of its configurations in `fol` at its point, so the choice
of `ρ` stands. A broker's redelivery is a send of `λ` only where `λ` passed every message of the log, as the model's
`redeliver` asks; the run in which it is taken is the mirror's. A redelivery that a record answers moves `cfg` alone,
and so does a unit that is deferred, for which `ρ` has no action. In each case what `fol` does not follow is a run of
the peer, never a step that the model lacks. A unit that is taken is, in `ρ`, the actions of its messages one after
the other, those rejected and refused among them.

*`last` after a rejected send.* On a `provides` port the model's `env_send` makes `M` the client's last message; the
runtime keeps the one before, `M0`. If `M` has no value of an opaque or ordered type, the difference is in what is
kept only. The model may forget the memo entries of `M0`'s values and, on a `dedup` port, `M0`'s record; the runtime
keeps both, so lemma M's and lemma D's inclusions hold as they stand (a surplus record answers a copy of `M0`, which
is no action of `ρ`). `freshValue` avoids the values of `M0` too, and a fresh value is one up to `π` (lemma R). If `M`
has such a value, the model would keep a memo entry that the runtime may forget, and the inclusion of lemma M would
fail. So `ρ` follows no run that sends such an `M`: `fol` keeps its configurations and adds none, and the theorem
needs no more (the mirror is there). `cfg` counts the send all the same, so no message is lost. The cost is in the room
alone: it is that of the runs that are followed, which may be more than the peer's own run has. To follow these runs too
would need the latest rejected message stored beside `last`, a new field of the stored instance. On a `requires` port
there is no `last`, and a late send with such a value is followed. Setting `last` to `M` in the runtime instead would be
wrong: in the run that does not send `M`, the model keeps `M0`'s record, and `prune` could drop it.

*A side made after an earlier conversation.* `c0` is `{initial}` for each side, also where the peer's real run came
from an earlier conversation of the key (section 3, "Where no side is kept"). The lemma says that `ρ_λ` is a run, not
that it is the peer's: in `ρ_λ` the peer sends the opening after the entry was forgotten, which the model allows at
any time, and the entries of the lineages before it end empty. In (3), step 4's cut is now over a `cfg` that starts
from `Start(i)`. `Start(i)` holds the mirror's start, so what every member passed the mirror passed too, and it stays.

*The choice of `ρ` (with hindsight).* For a finite execution `E`, `ρ` takes, on each exact queue and for each
lifetime of its side, the lineage of a configuration of `fol` at the end of that lifetime (for the lifetime still
going on, a final configuration of `fol`, at the end of `E`): when `E` ends at a step refused with `queue_full`, one of
the least room on that queue, and otherwise the mirror (section 6.7). On the other ports it is the mirror too, and at a
refusal the explanation of C4f (lemma G). The lineages of different queues place actions of their own queue only, and one step of another queue
reads those: an opening, which reads the port's count of entries, and so the takes that leave a closed conversation with
nothing. The mirror makes these right after the close, before the opening, so there is room for it; an opening refused
at `max` for which a lineage of a `queue_full` leaves none is not in `ρ` (section 6.7, "The room of the port" and "A
step refused with `queue_full`"). No other step reads another queue's (lemma P), so they combine. At a refusal the
model's `used` is what the runtime compares, `used - g`, and the violation is the model's (lemma P); at a committed step
`G` only lowers the model's `used` (lemma P'). A deferral (T4'') is no action. The one lineage serves every transition
of `E`: each configuration of a lineage was in `fol` at its point, and items 1 and 2 hold at every point of `ρ_λ` for
the whole lineage, so the run matches `α` up to `G_λ` after each transition, not only at the end. It is chosen once `E`
is known: a lineage chosen for a prefix may not extend (in CX2 one that sent M before taking A sends no N), which is why
the theorem is stated for finite executions. ∎

*With a `loss` budget (L0-F19).* The lineages are those of a run in which the network loses exactly the messages that
the transport settles as lost. A pass by `skip` is no step of a lineage, and no message comes from `f` or `u`. When `x`
settles as lost, a member that had passed it took it before, as `E2` allows within the budget, and one that had not has
the model's `lose` of `x` there, which spends one of the budget. Everything else is as above, so each member of `fol`
is a run of the model while the transport loses no more than the budget (C4f). What the runtime settles still comes
from `cfg` alone, which counts every message that was given up and may come later. The mirror is a member as before.
The two sets are asked two questions: `cfg`, what the peer must have taken, whatever it is; and `fol`, what a run of
the model has room for. To ask `cfg` for both was the first form of this correction, and it refused the second message
of a common service with `queue 1` and a `loss` budget as `queue_full`, whenever the transport settled late.

*Liveness (not part of L0).* No message waits for a settlement but past the bound of its queue, and "taken" is the
deferral's end: the step is then made as any delivery, and one whose window has passed by that retry is rejected as
`late` or `window` (the runtime checks the window at each attempt, before the receipts). Lemma W (section 6.7) states
when a deferral ends.

### 6.4b Lemma G (the ports with a `dup` budget, or out of order; L0-F23)

Fix a port that keeps no `fol`: one with a `dup` budget, or whose queue to the component may be reordered (`order none`,
a `reorder` budget), with or without a `loss` budget, `dedup` or a broker; at the `provides` or the `requires` end; with
keys, with an instance per key, with `key exchange`, or with one conversation for good. Fix one queue `q` from the
component on it. Let `used` be the number of originals in flight on `q` in the runtime's state, `held(m)` those of them
of kind `m`, the cut aside, and `g` what `peerPassed` gives for `q`.

*Out of order the side has no log.* What the component sent and the peer may still take is in `f` alone, with its
number: for each kind `m`, `f(m)` is 0, or at most `n` with `n ≤ queue`, or any number (∞). A send adds one to `f(m)` of
every configuration, and past `queue` the entry becomes ∞: it never stays at `queue`. A take of `m` takes one away, and
leaves ∞ as it is. `u` has the same counts for what the peer sent and the runtime has not taken. Then

> `g = min(max(queue, 64), min over c in cfg of Σ over m of max(0, held(m) - f_c(m)))`

and 0 where no side is kept, or `cfg` is empty. On a queue in order with a `dup` budget `g` is 0: a copy may move the
peer as any message of the contract does, so for each configuration there is one of the same state that passed nothing.
For the queue of an arrival `cfg` is the one after the arrival; for any other queue, and for a timer or a timeout, the
one that is kept. A step that sends `k` originals on `q` is committed if `used - g + k ≤ queue`, and refused with
`queue_full` otherwise. An arrival settles the messages in flight of each kind `m` with `f_c(m) = 0` in every `c`.

*(0) For every explanation, `cfg` has a configuration of its state in which `u(m)` is at least the number of messages of
kind `m` that the peer sent before the point, that the runtime has not taken, and that may still come; and, out of order,
`f(m)` at least the number of messages of kind `m` that the component sent, that the peer has not passed at the point, and
that it may still take.*

*(1) No step is taken that the model refuses. For every finite execution, the run that follows the mirror on this port has
every committed step, with the same outcome, events and calls, whatever `g` is between 0 and `used`. It uses no fault,
and needs neither C4f nor E1.*

*(2) The room is real. Under E1 to E4, after each step that the runtime commits, at most `queue` of the originals in
flight on `q` are messages that the peer has not passed.* So a peer that has not taken a message is never the one for
whom room is made: with `queue` messages that it has not passed, a step that sends is refused. (One message asks for no room, in the model
and here: the last answer to a broker, an `Ack` or a `Nack` that leaves the component nothing to send. A broker may send a job again and again, and each send can have its answer on its way.)

*(3) A refusal under C4f is the model's.* If there is a run of the model that has the committed steps of the runtime, and
whose peer has taken at most `g` of the messages in flight when the step is refused, then the refusal is a `queue_full`
of the model.

*Proof of (0), `u`.* By induction on what writes it.

- *An unseen send* of `M` adds one. Past `queue` the count is ∞, which is at least any number.
- *`M` comes and is taken.* Either it is the send from the point (`peerMove`), and `u` stays, or it is one of those of
  `u` (`mayHaveSent`), and `less` takes one away. This is right if *one entry is taken once*: that no message comes twice
  as a new one. On a `requires` port the second is known by its id and discarded (rule 3: `lazyReceipt` returns before it
  reads the side). On a port with `dedup` it is answered from its record, or is not run if the record has gone, or, if it never had one, has `d = 1`; on a
  `provides` port without `dedup` and with a `dup` budget it is a copy within the budget (E4). In these last two cases
  step 2 also keeps the whole of `cfg`, from before the arrival, so the explanation in which the peer sent nothing has
  its configuration, with the count that it had. On a `provides` port with none of the two no copy comes (E4), and a
  client's retry of a request that was answered is no message: the adapter answers it with the response that it keeps for
  the id, in either mode, whichever of the two headers names it (`comesOnce`, `namesOf`; `serveHttp` took a retry with
  `Message-Id` alone for a new message until L0-F23, on each of its two paths). Under a `Message-Id` alone it keeps the response of a
  message that was taken (200) and no other. That is all this case needs: a message answered 409 or 429 was not taken, and
  sent again it is the same message, on its way for longer (below, "`M` comes and is not taken").
- *What must still be known for that.* The id: past `retention` (the bounds that a host sets on the ids), or past the last
  1,024 responses that `serveHttp` keeps for each port of an instance (and, with
  `authenticate`, each sender), a copy or a late retry is a new message to the runtime. (On a port with `dedup` the id is known for longer than its record: a copy whose record has gone is not run, L0-F29. The answers of one unit are dropped together, and a unit of which a part is still on record runs none of its messages twice: L0-F27.) That breaks E4 on every port, in
  order or not. (With none of `authenticate`, `cors`, a read or a sender, the 1,024 are those under a `Message-Id` alone, and every response under an
  `Idempotency-Key` is kept: OI-31 of item9-proof.md is open.)
- *`M` comes and is not taken* (rejected, refused past `max`, late, outside its window). Nothing is written on a queue
  out of order (`peerNotTaken`), so the count is one too many, which is allowed. If the same message comes again and is
  taken then, it is taken once.
- *`M` is not delivered* (deferred, a violation, a step that threw): it is still on its way (E2), and `u` has it.
- *Given up within a `loss` budget, or discarded by a contract timeout of the peer:* it may come once, or never (E2).

*With `redeliver` the claim is false of a count*, so there each entry of `u` is ∞ (`peerGone`). A broker sends `M` once,
and delivers it twice, both before the component takes either; both are taken as messages, and E4 does not speak of a
redelivery. `mayRepeat` and the nodes put such a kind back for the same reason.

*Proof of (0), `f`, out of order.* A send of `m` is one more that the peer has not passed: every configuration adds one,
or has ∞. The peer takes one of kind `m`: the configuration that takes one of `f(m)` has one less, and is of the state
that the peer comes to; it does not matter which of the kind was taken, since a kind has one transition, and `f` counts
the kind. It passes one without a move (`peerTurns`, or the network lost it): the configuration itself serves, with one
too many. A settlement changes nothing either. As *taken*: the peer passed the message by now, but the point may be before
that. As *lost*, with a `loss` budget the message may still come. Without one E2 says that it does not come, but not that
it never came: the answer may be what was lost. If the peer took it, a configuration has counted it in a take already,
and to take off one more would hide another of the kind that is on its way (a message with a twin in flight: `f(m)` would
be 0, and room be made for a peer that has none). So it stays, one too many: the runtime then refuses more, and settles
fewer by inference, by one of that kind, as long as the side is kept. A VIZ sender gives up no message without the budget; an
operator who settles one as lost can. With a `dup` budget a take leaves `f` as it is, and any kind may be taken at any time, as before.

*Both, where configurations meet.* `joined` takes the larger count of each kind. `peerClosure` keeps one configuration for
those of one state that are contained in it, both `f` and `u`: each move of the contained one is a move of the larger, to
one that contains the result. *Widening* past `PEER_CONF_MAX` configurations makes every entry of `f` and `u` ∞, and then,
if that is not enough, every kind that the contract has, in each list that is not empty. An empty `f` stays empty: such a
configuration has nothing left to take. The same is done past a count of the work (`PEER_CONF_WORK`: the configurations met, and the comparisons
of each). All of these only raise counts. Lists of counts up to `queue`, or ∞, are finitely many. ∎

*What the peer may send again and again* (`peerPumps`). In `peerClosure` and in the start, a configuration of state `e` gets ∞ in `u` at
once for each kind that the peer sends on a way from `e` back to `e` on which it takes only kinds with ∞ in `f`. This only raises counts, and it
adds nothing that was not there: the way can be gone any number of times, `f` is the same after each, and one round takes every such
send, so after `queue + 1` rounds each of these entries is ∞ anyway. The set that is reached is the same, and no step is refused for it. What
changes is the work, which was a round for each of `queue` and is now one.

*In the start* (Lemma S) the same counts hold for the nodes, with one change to rule 9. The model's peer starts again only
where both queues are empty. Where nothing discards or gives up a message of the peer, and no broker is there, what is
in `u` is in the queue to the component, overtaken but alive. So a peer that starts again has nothing in `u`. Where one of
these is possible the runtime cannot tell the two kinds of entry apart, and `u` stays, as it was. A client that drops a
conversation after a 409, and opens its key again while an older message of its own is still on its way, does what the
model's peer cannot: it is outside E1. ∎

*Proof of (1).* Let the mirror's peer take each original right after the step that sent it, and send each message that the
component's step takes right before its `deliver`. By induction its state `ev` is the component's `mv` after every
committed step, and no queue of the port has a message in it. A step takes `M` only if the gate admits it in `mv`, so
`env_send` of `M` is enabled in `ev`, the queue to the component is empty, and `deliver` takes index 0: no
`reorder` is spent, whatever the order was in which the messages came. A copy of `M` that the runtime takes for a message
is such a send too: no `dup` is spent. A message that the runtime settles as lost was taken in this run: no `loss` is
spent. A rejection, a discarded copy and a replay are no action, and a refusal at `max` is the mirror's opening from the
initial state (lemma F, "A refused opening"). When a conversation closes, `tidy` forgets it in this run at once, and the
next message of the key opens a new one. Nothing is sent early, so a value of any type may be in a message. A step that
sends `k` originals on `q` is committed only if `k ≤ queue` (since `g ≤ used`), and in this run `used` is 0 before it: it
fits. The component's part is `α` with `G` all that is in flight, and lemmas P', T, D and M do the rest as on the other
ports; P' asks for `G` at the head of the queue, and it is the whole queue. ∎

This is "The mirror on every queue" of section 6.7. It never used that the port is in order. It says that a verdict of
`viz check` on what the component does carries over to these ports as to the others, *however wrong `g` were*. What `g`
decides is whether the bound of the contract means something for the real peer, which is (2), and whether a step is
refused for nothing, which is (3).

*Proof of (2).* By E1 to E4 the peer's real run, with what the network did, is an explanation, whether it is within the
budgets or not. By (0) there is a `c` in `cfg` for its point, and after the point it only passes more. Out of order, of the
`held(m)` messages in flight of kind `m` it has not passed at most `f_c(m)`, so it passed `held(m) - f_c(m)` at least, and
over the kinds at least `g`: it has not passed `used - g` at most. (The bound `max(queue, 64)` makes `g` smaller.) After a
step that sends `k`, at most `used - g + k ≤ queue` are not passed. A settlement as taken removes a message that the peer
passed. One as lost removes a message that is no longer in the queue, in the model too. The receipts that an arrival
implies are right for the same reason: with `f_c(m) = 0` the peer passed every one of kind `m`. ∎

*Where the events come late, or together.* (2) reads nothing but `cfg` and what is in flight, so it covers each of these:

- *a settlement that comes late, or never:* it only turns a message in flight into one that is not. `held(m)` is one less,
  and `g` one less at most, so `used - g` does not grow: a settlement never takes room away;
- *a unit of several messages*, which the transport settles as one, or hands again as one. The peer may have passed some
  of them. `f` says how many at least, though not which: `g` counts, where a receipt needs a whole kind that every
  configuration passed. That is the program with two messages in a step of L0-F23. A unit that arrives is a sequence of
  steps, each with the side after the one before;
- *a restart:* `cfg` and what is in flight are stored in the transaction of the step. A hand-off made again is a copy,
  which (0) covers. A side stored by another version is widened as it is read (`SIDES`; since 3 the form of `f` and
  `u` is another): every kind is ∞, and `g` is 0 until its conversation ends, and for good on a port without
  conversations. Section 6.7 says why such a side is not made new;
- *timers and timeouts:* the side that is kept is used as it is. The messages of a conversation that a timeout of the
  component ended are gone from `used` and from `held` alike (rule 6);
- *the two ends, and keys:* each queue has its own side. The first conversation of a key starts at `Start(i)`, which (0)
  covers.

*Not covered:* a peer that breaks E1; a copy on a `provides` port with neither `dedup` nor a `dup` left (E4): its step is taken
as that of a new message where the peer takes turns, and the durable runtime tells of a copy beyond the budget, out of order
as in order (gate `refused-copy`; before L0-F23 the step was refused out of order, as an honest peer's next message was); a copy whose id the runtime no longer has;
a broker that repeats older messages on a port without `dedup` (L0-F21, open): there I6 itself fails. Item (1) holds for them as well.

*Proof of (3).* In that run `used` is at least `used - g` of the runtime. By lemma P', with `G` the messages in flight that
its peer took, the step gives the same sends, and one of them finds the queue full. Out of order `G` need not be a head
of the queue. P' reads it only through `used`, and each step writes only the end, so it holds as it stands for any
subset. ∎ When is the explanation of a configuration `c` with the least number a run of the model? Take its sends right
before their `deliver`, or, where `c` sent before it took a message that settled since, right before that take, as in
lemma F. It is one if (a) its faults are within the budgets, (b) when it sends, fewer than `queue` of its messages are on
their way, and (c) a message sent so early has no value of an opaque or ordered type, on a port without `dedup`. (b) and
(c) are the conditions that `fol` checks on the other ports. Nothing checks them here, and that is what C4f asks.

**Why not `fol` on these ports.** The members of `fol` are runs of the model, so with the room of the least of them a
proved program would never be refused: (3) without C4f. But (2) would fail. A peer that made use of a fault beyond a
budget, or that has more than `queue` messages on their way, is no member, and room would be made over messages that it
has not taken. On an ordered port the owner chose that (c2: the runtime follows runs of the model); there the only peers
left out are those of (b) and (c). Here every unseen fault would be left out too. Room given too early is the worse
error, so the bound that is kept is (2).

**What is left (open).** A proved program can still be refused with `queue_full` where C4f fails: an explanation with
fewer passes exists that no run of the model has, or one that some other run has and this one did not. Three classes are known.

1. *Out of order, without `dup`: explanations in which more than `queue` messages of the peer are on their way at once.*
   The peer may do that in no run of the model, whose `env_send` waits for room. (0) counts them all the same, since a
   real peer that is not VIZ may post without waiting. To leave them out is sound for a peer that never has more than
   `queue` messages without an answer. That is a new assumption on the peer, which E1 to E5 do not make.
2. *With a `dup` budget:* a copy moves the peer as any message does, so `g` is 0, and every message in flight counts until
   it settles. A sound step was found and is not built, since it gained little: by E4 the first of a message and its copy
   to arrive is the message, so a peer acts on a copy of `x` only after it passed `x`, and a copy could be taken only of
   a kind passed before. In a sample of 163 proved programs it cured one of 41 that are refused, and 13 of 666 refusals.
   The way for `dup` is the design below.
3. *Out of order, on a keyed port: a conversation of a key that may have had others.* The side of a new conversation holds what may be
   on its way from an earlier one of the key, by the contract (`Start(i)`). Where the contract lets the component send first
   (S0 ! X), or with a `loss` budget, that is any number of its messages, though this program may never have sent one. Nothing stored says so.

In a sample of 209 proved programs whose queues are out of order, without `dup` (seeds 1 to 12,000 of random programs, 70 on a port
without conversations and 139 on a keyed one, each played with settlements at once, half of them never, late, and never): 66 were
refused at some time before L0-F23 (29 and 37), with 1,315 refusals, and 20 after it (3 and 17), with 365. In 15 of the 17
the contract lets the component send first, and the other two have a `loss` budget: the third class. None was refused
where each message settles at once, and none for good: once what is in flight settled, each step was taken. The
configurations of a side are at most 7 in the sample, where they were up to 759.

*What is wider than it need be.* The counts of `u` in the start, and the conditions of rule 9 on a contract timeout and
a broker, exclude nothing that a test could show to be needed: the nodes hold every beginning of a run, from which
`peerClosure` makes the unseen sends again; a timeout of the peer leads to the initial state by rule 8 already; and `mayRepeat` keeps
what a broker sends. They only add explanations, so they stay as the simpler rule.

**What would close all three (a design, not built).** By (1) the step itself fits in the mirror's run. So the runtime can tell
the two cases apart:

- *the step sends more than `queue` originals on `q` by itself:* no run has room for it. `queue_full`, as now;
- *else, if it is an arrival:* the outcome would be `deferred` with reason `receipt`, over HTTP 503 with `Retry-After`,
  in place of 500, as rule 3 does for the other ports. The sender's side of it is E2: it sends the same message again,
  before any later one.

*Liveness of that rule.* Assume W1 and W2 (lemma W), and that the peer's real run is a run of the model. Let `F` be the
messages in flight on `q` when `M` is deferred. *The wait needs only messages that the peer has passed already.* In the
real run, a run of the model, the peer sent `M` with some set `F'` of `F` not taken. The program is proved, so the step
fits with `F'` in the queue. As the messages of `F` less `F'` settle, which needs no more of the peer (it passed them,
and W1 brings the answer), `used` comes down to the number of `F'`, and `used - g + k ≤ queue` with any `g`. While `M`
waits the component sends at most `queue` messages more on `q`, since the mirror's run takes everything and sends
nothing. They count as a part of the same argument: a step at the retry fits in the real run at that time too. So the
wait ends. *Two VIZ services do not wait for each other in this way*: neither wait needs the other end to take
something, which is what L0-F12 and L0-F15 need. Where the real run is not one of the model (a fault beyond a budget,
more than `queue` messages of the peer on their way), a deferral could last until the peer takes more, and two such ends
could wait for each other. The design needs a bound for that case: after it, `queue_full` as now.

*What the design leaves open:* (i) a timer or a timeout has no sender that tries again. The host would have to fire it
after the next settlement on `q`, within the lag of A1, and that is not worked out. (ii) A program that is not proved
would answer 503 for as long as its peer does not take the messages, and 500 only past the bound: its violation is
reported later. (iii) The answer to a client changes, which is the owner's to decide.

### 6.5 The cases

By induction on the transitions of the finite execution `E`, with `ρ` the run lemma F chooses for the whole of `E`
(on the other ports, section 3's explanation): the induction shows that its part up to each transition matches the
runtime's state after it. Initially there is no instance, `ρ`'s part is empty, and `α` is `Semantics.initial`. The first
entry that creates the instance (`Runtime.instance`) creates `initial` with the instance key and `now` from the clock,
which is `α`'s initial state under π and τ. Assume the theorem after a prefix of `E`, with `ρ`'s part up to it; for the
next transition `t`:

- **T1, T6, the reentrant refusal.** Nothing of `I` changes (T1 throws in `message` or before `instance`; T6 compares
  generations and returns; `exclusive` throws first). `ρ` is kept. A firing of a stale generation is no model action:
  the model has no timer armed under that generation (`reschedule` gives a new generation to every timer or timeout
  armed anew or disarmed, and `inst.gen` holds the current one; E5).
- **T2, T4.** `observeLines` moves `tl` to the reading less the origin (η): `ρ` takes `move` actions to it (a fall takes the fewest moves back that give it, f6b-proof.md, Lemma 5, and each spends the budget;
  beyond the budget the runtime reports a breach of A2, which ends the prefix). Nothing else changes; the message is
  not in `ρ` (late send). T2: a reply of an exchange the component's side has closed (`prune` sets `exch[i]` to null
  once no conversation of the port has `o = 1`; a reply with another exchange id is a reply to an earlier exchange).
  With no exchange open, a reply that names one that the runtime gave is discarded too: that exchange is closed, and
  in the model its key opens no other. A key that the runtime did not give is read as none.
  T4, a request: `ρ` leaves the message out. It is reported, as every
  rejection, with no event (before the fix of L0-F6 it had a receive event). Its real peer may have sent it all the
  same: `cfg` counts it (section 3, "The message that is not taken"), which `α` does not hold.
- **T4'.** An opening on a keyed port that the component provides, whose conversation entries, as `α` counts them (`o =
  1` or an original in `co`), are `max + 1 + 64` already: the runtime does not take it (outcome `deferred`, HTTP 503
  with Retry-After). Nothing else changes, not even `seen`; the message is not in `ρ`: it is the peer's send delayed,
  and a later delivery of it is a first one. With fewer entries it is taken or refused at `max`, as in `ρ`, where the
  closed ones are forgotten (section 6.7, rule 4). (Before the fix of L0-F3 the runtime refused it with no argument for
  the room it had in the model, condition C3; until section 6.7 it deferred it from `max + 1` entries on.)
- **T4''.** A peer's message on a port that keeps `fol` while more than `queue + max(queue, 64)` messages are in flight
  on its queue (section 6.7, rule 3): the runtime does not take it (outcome `deferred`, reason `receipt`, HTTP 503 with
  Retry-After). Nothing of `α` changes but the counters' reading (as T4'), not even `seen` (`att.refused`); the message
  is not in `ρ`: its send delayed, and a later delivery of it is a first one. `cfg` counts the send, which `α` does not
  hold (L0-F11).
- **T3.** The clock is outside the date clocks' ranges, where no model state has its `now` (`advance` stops at the end
  of a range). The runtime records A3 (`observeRange`) and reports it: a breach, which ends the prefix.
- **T5 then T9 to T12, a delivery.** `receiveIn` builds `s`: a copy of `I.state` (I1: empty queues to the component)
  with the message pushed onto its queue, in a conversation created with the contract's initial states if there is
  none (with late send, `ρ`'s `env_send` creates it the same way: `stepConv` pushes `{k, o: 0, mv: initial, ev:
  initial, ci: [], co: [], last: null}`, at the end of the list, as `receiveIn` does). On a `requires` port and a
  `dedup` port the message's `d` is 1 exactly when its id is in `seen` (I4: a message of that id was taken in a
  committed step), and on a `dedup` port its `id` is the number; on a `provides` port without `dedup` neither is set.
  For time fields the action carries their offsets (`times`, or `late` when one is outside its window), for timeline
  fields their offsets (`lines`, or `late` as well); the step function computes the same instants and values from them
  (`ConcreteClock.window`, `deliver`). `apply` then runs `passTime` (`now`, `dk`) and `Semantics.step(s, deliver)`.
  - **The message is an original** (`d` absent). `ρ` takes the lazy receipts `lazyReceipt` settled (section 3: the
    peer took them in every explanation; on a queue kept in order they are the first originals of the queue from the
    component, by I3 and E2), `env_send` (enabled: the peer's state, in the explanation `ρ` follows, allows it, by
    lemma F where the port keeps `fol`, and by lemma G on the others; the queue to the component is empty, so `used(ci) < queue`, or holds
    early sends within the bound, lemma F; or `env_send` was taken early, lemma F; a new conversation finds fewer than
    `max + 1` entries in `ρ`, section 6.7; the budgets are not read, but at a refusal under C4f), then
    `deliver`. By lemma P with `s1 = s` and `s2` the state of `ρ` after `env_send`, whose component part is `α`'s by the
    induction hypothesis and whose queue holds the same message (the model's message has the model's id, σ), the results
    agree (with R for `new` and M for the memo). The queues from the component differ by `G` (the runtime's longer): by
    lemma P' a step the runtime commits is the model's; one it refuses with `queue_full` has `ρ` chosen with the least
    `G`, which the runtime takes off its count (section 6.7).
  - **The message is a copy** (`d: 1`). On a `requires` port the step discards it (rule 3): no change but `now`, `ρ`
    takes `advance` only. On a `dedup` port with a record the step replays it: the queue gets copies, which `α` leaves
    out; `ρ` takes `advance` only. On a `dedup` port without a record there are three cases. Its original was taken in this conversation, and
    `prune` dropped the record since (which the model does not keep either, in `ρ`: lemma D): it is not run, the step throws, and `ρ` takes nothing (Q10; L0-F29. Before, it ran in process, as in
    the next two cases). Or its original was taken in another conversation (the durable runtime does not run it; in process it runs). Or its original was rejected, or
    refused, and `tidy` dropped its conversation entry with the peer's side. In these two the step treats it as a message, and so
    does `ρ`: an `env_send` (enabled as for an original: the mirror sends it), then `deliver`. The original may be in
    `ρ` already, if the lineage `ρ` follows sent it (L0-F8): then one number of the runtime stands for two sends of
    the model, with two ids. σ is a map at each point of the execution, not one for all of it: it takes the number to
    the id of its last send in `ρ`. That is enough, since a rejected or refused message leaves its id in no record and
    in no queue (the record of a taken one is gone), only in the model's `last`, which the new `env_send` replaces; so
    no state of `ρ` after it holds the first id, and lemma R's bijection between the ids present is kept. `d` is read
    nowhere else on a `provides` port. On a `provides` port without `dedup` the runtime does not tell copies (`d` is
    never set): by E4 the message is a copy of one taken before on its queue. Where it stands is not used: the component's gate takes it, so
    the mirror can send it as a message of its own, and `ρ` takes that `env_send` and the `deliver` (lemma G); lemma P
    applies as for an original. (`resend` would do for the step, but it does not move the peer, and the mirror's peer
    would then not be where the component is.) A copy that overtook its original arrives
    first: the runtime has not seen its id and takes it as the original, which is the model's rule too (`take`: the
    first of the two to arrive is the message).
  - **The step rejects the original** (rule 4: the gate, `late`, or a date outside its window). If the lineage that `ρ`
    follows sends the message, `ρ` takes `env_send` (late, or early within lemma F's bounds) and the `deliver` that
    rejects it; if not, only `advance`. In both, the component part is as before but for `now` and `dk`: rule 4
    returns the state less the message, and its gate, `late` and window read the component's side, which `ρ` shares.
    No receipt is taken.
  - **T9** (thrown: the clock went back, `disabled`, a reading or a timeline value beyond the exact integers, an
    internal error) and **T10** (the host's errors) commit nothing and forget the id (`forget`, `att.refused`): the
    message is not in `ρ`, and `α` is unchanged. The externals the attempt called have no effect (E5). These refusals
    are not model violations: the model's externals return a boolean, its `new` gives an opaque value that is not in its
    state, its clock does not go back, a delivery that is `disabled` is not enabled in it, and a reading its counter
    cannot reach is no `move` (lemma R).
  - **T11.** The step function gave a violation on `s`; `ρ` is chosen as section 6.7 says at a refusal, and by lemma P
    it gives the same violation on `ρ`'s state after the late send (the step's monitors, sends, `queue` and `max` checks
    read the component part only). `ρ` ends with that violation. The runtime commits nothing (`apply` returns before
    `inst.state = r.state`) and forgets the id.
  - **T12.** The runtime commits `r.state`: `α` after the step is the model's successor, by lemma P, then lemma T for
    `tidy` (inside `Semantics.step`) and lemma D for `prune`. The rest of T12 is bookkeeping that keeps I1 to I5:
    `emit` (I3), `forgetLag` (a ledger), `reschedule` (generations, below), and `output` hands the new messages to the
    transport in queue order. Outcome and events are `r`'s (`withBreach` only writes dates in the wire's form,
    and `absEvents` adds the origin back to a timeline value, η undone at the boundary). The
    late-rejection, window and protocol reasons of a `rejected` outcome are reports of the same model outcome.
- **T7, a timer or timeout of the current generation.** The host fires it once due (E5), so `tm[k]` (or the entry's
  timer, or the conversation's `te` plus the timeout's duration) is at most `now`, and the action is enabled in `ρ`
  after `advance` (if `now` is past the deadline plus the lag, the runtime has reported A1: the prefix ends). Lemma P
  applies with nothing in a queue to the component; T9 to T12 as above. A timeout drops its conversation in both
  (`Semantics.timeout` splices it; `apply` deletes its `inflight` and the side of its peer: 6.7, rule 6).
  *It is the only step that removes a conversation and its queues before the handler runs.* Every other step leaves them
  until its end, where `prune` forgets what belongs to a conversation that is gone. After a timeout whose handler opened
  the key again `prune` finds the new conversation, and keeps what was the old one's. So whatever the runtime keeps by
  the queue has to go in `apply`, before the sends, and not in `prune`. Those are all: `inflight`, the side `peer`, and
  the exchange id `exch`, which go there; the request pending on a conversation (`Exchanges.pend`), which no such
  contract has, as one with request clauses has no contract timeout; and the timeouts armed (`due`, `gen`), where
  `reschedule` gives a deadline that changed, or the one that fired, a new generation. What is kept by the key and is
  not the conversation's stays, as in the model: the ids seen and the `dedup` records. What a unit counts
  (`Instance.unit`) is not stored, and is read anew at each try. The durable runtime keeps the hand-off of each queue
  outside the instance (`Pub`, and the waits between tries of the HTTP adapter): its hold, and what was heard of its
  tries, are of the entries of one unit, so none holds the unit after it (section 6.7, "A unit"). It lets go of a `Pub`
  whose units are all settled, and of its wait (durable-proof.md, 3.5).
- **T8, `tick`.** At a clock that went back it is T9: thrown, with nothing changed, so `now - α.now` below is not
  negative. Outside the date ranges it keeps the state, and `ρ` takes no action. Otherwise `tickIn` sets `now` and `dk`
  as `passTime` would, and commits the state: `ρ` takes `advance(now - α.now)`. `advance` is enabled unless a deadline
  is past its lag (A1, reported: the prefix ends) or an owed response is past its bound (the model's violation; `tick`
  returns it in `late`, and the next step's `passTime` reports it through `onViolation`: the cut at a violation).
- **T13, `settle`.** `settleIn` removes the message at index `k` of its queue (I3: the index of the id in `inflight`)
  and runs `tidy` and `prune`. A message `lazyReceipt` settled already is not in flight: the settlement finds nothing
  and changes nothing (`ρ` took its `env_receive` before the message that implied it). A message of `G` leaves `G`:
  `ρ` took it earlier (lemma F), and `α` does not change. Otherwise `ρ` takes
  `env_receive` (`settle(…, "taken")`, the default) or `lose` (`settle(…, "lost")`) of index `k`, and I6's log records it
  (I6: a message taken loses its id, one lost leaves the log): index 0 unless an earlier message of the queue is still unsettled. On a queue the network keeps in order (no
  `order none`, no `reorder` budget) the peer took every earlier original before this one (E2), so `settleIn`
  settles them first, in order, as lazy receipts (`ρ` takes their `env_receive`, or with a `loss` budget their
  `env_receive` or `lose`, and I6's log lets an explanation pass each either way, `skip`), and the message is then the head: index 0. Only with
  `order none` or a `reorder` budget is the index above 0. A replay's copy settling is no model action (`α` leaves copies out). `tidy` then forgets
  the conversation if it is closed and empty, as the model's `tidy` after `env_receive` does (lemma T).

**Timers and their generations.** `reschedule` arms, after every committed step, each timer and timeout the committed
state arms (`tm`, `armedEntries`, each conversation's `te` with the timeouts of its `mv` in `cto`), with a new
generation when its deadline changed or it just fired, and disarms the rest with a new generation. So `inst.gen`
holds, for each timer, a generation that the host has been asked to fire at the deadline the state holds, and every
older generation is stale (T6). A timer the model has armed is scheduled; one it has not is not.

The names of plain timers are few. The timeout of a conversation and the timer of an entry are named with its key, so
`reschedule` lets such a name go once its timer is not armed: it leaves `gen`, and `genTop` becomes the highest of
`genTop` and its generation. A name that is not in `gen` begins at `genTop + 1`, or at 1 where nothing was let go.

*Lemma GT (a name let go).* The generations of one name, in the order in which the host is asked for them, only grow, and a
firing of a generation asked for before the name's last disarming is stale. Proof. While a name is in `gen`, each arming
and each disarming adds 1 to its generation. When it is let go at the generation `g`, `genTop` is at least `g`, and
`genTop` is never lowered, so its next generation is above `g`, and above all that were asked for under it. Between the
two, `gen` holds no generation for it, and a firing of any is stale; one for which the host gives no generation is
stale too (`timerGen` and `timeoutGen` give `NaN`, which equals nothing). `genTop` is stored and read with `gen`, and both are as they
were after a step that is undone, and after a unit that is refused, by the durable runtime or by `receiveUnit`, whose steps run on a copy
of the instance: what it had asked for, the host was never given. ∎

The lemma asks nothing of the numbers of two names: only a name's own are compared.

### 6.6 The HTTP adapter

`serveHttp` is a host of the runtime: its server calls `receive` (one request at a time, synchronously), its `send` is
the transport and calls `settle`, its `arm` is the scheduler. Its role in L0:

- **Incoming.** A request becomes `receive(entity, port, msg, values, {id: Message-Id, key: Conversation-Key})`: E3 is
  the sender's. 400 (`BadMessage`), 500 with `outcome: "error"` (a thrown step, T9, or a reentrant delivery) leave
  nothing recorded, and the sender's retry is a first send. On a `provides` port a repeated `Idempotency-Key` for the
  same entity, port and conversation key is answered from the responses kept (`keptAnswers`) and never reaches the runtime: a copy that is not
  in `ρ` (E4). A `Message-Id` alone does the same for a message that was taken, on a port where no second one comes (`comesOnce`). Only a step the runtime took is kept under the key: the 500 of a refused step (a violation) and the 503
  of a deferred message (T4', T4'') are not, as the 500 of a thrown step is not, so the sender's retry is delivered
  again, as the header says. A unit becomes one `receiveUnit`, with the ids of its messages, and each of its answers is kept, whatever it
  says, as is that of a single message of a durable sender (L0-F27). (Before, the adapter kept the 500 of a violation, except `runtime.reentrant_delivery`, and
  a retry with the same key got it without delivery; after a violation the theorem is cut, so L0 did not depend on it.)
  A message deferred by T4' or T4'' is answered 503 with `Retry-After: 1`, which the sender retries, and so is a unit that one of its messages turns away for that.
- **Outgoing.** `output` hands each message to its queue's publisher (one per entity, port and, on a keyed port,
  conversation; the exchanges of a `key exchange` port are one queue): the first message of an idle queue is POSTed at
  once (with no peer URL, it settles inside `output`, as before), a later one waits until the one before it settled. A
  2xx, or a rejection or refusal of its protocol, settles it (`settle`, T13 as `env_receive`: a peer that refused it
  ignores it, rule 2's "ignored"). It is settled as lost (`settle(…, "lost")`, T13 as `lose`, within the `loss` budget
  by E2) only when no try of it can still be taken, on the operator's word, or at `close` (L0-F19). So one queue
  reaches the peer in order, whatever the retries (E2 for the adapter; before the fix of L0-F2 each message was POSTed
  at once and retried apart). A 503 whose body says `deferred` settles nothing and is no try: the message is sent again
  when the receiver asks (`retry_in`, else `Retry-After`), as often as it is deferred, and those behind it on its queue
  wait, as E2 asks. Before, it was given up after three tries 200 ms apart, on a port without a `loss` budget too, and
  the next message could imply a receipt that did not happen. The adapter bounds that wait by nothing but `close`,
  which settles the message as lost: it is as long as the receiver's deferral, whose end is that of lemma W (section
  6.7; L0-F15 for the case left). A receiver that asks for no pause (`Retry-After: 0`) gets one of 100 ms all the same,
  in both adapters, so that a message is not sent again and again without a stop. `serveDurable` does the same towards
  a receiver that sends no fencing headers, inside the hand-off: the answer proves that the unit was not taken, so what
  follows is no copy (within one run: of a restart, L0-F27). There a message of the peer that says that it has the unit settles it all the same, though each try was deferred or refused: by the contract that message is a
  receipt (a peer that sends it without having taken the unit breaks the contract), and the commit of its step has settled the unit. So the unit is not sent again, also after a restart, and a peer that in truth does not have it never gets it. That is not silent: the
  commit writes it, and the host is told which messages were turned away and are not handed again (durable-proof.md 3.5): once in a run, and again after a restart if no commit of the instance came since.
  In `serveHttp`, a message that a later one of the peer settled (the lazy receipt), once a try of it may have
  come, and one that a contract timeout discarded are not POSTed again; a try of the discarded one in flight goes on to
  its end, and a new conversation with the same key waits for that: a delay of the network, which the model has. A
  settlement is processed only after the answer reaches this process, while the peer may already have acted; the lazy
  receipt (section 3) covers that window (L0-F1).
  *Open: a deferral that asks for a long time.* A peer that defers a message, and then goes on with the conversation all the same, breaks its contract: it said that
  it did not take the message. `serveHttp` sends that message on when the peer asked, as the last paragraph says, since no try of it may have come, and until then
  it keeps the message and a timer. So these waits are needed: with none, the message would not arrive. But the peer says how
  long, and nothing bounds that, so a peer that does this in each conversation, and asks for a year, makes the memory of `serveHttp` grow. (`serveDurable` lets such a wait go, since there the peer's
  later message settles the deferred one. So it keeps nothing, but the peer never gets the message, and what holds until this is closed is that the host is told.) Ways to close it: (a) both adapters have a longest wait, after which the message is sent again whatever
  time the peer asked for; (b) the peer's later message ends the wait in `serveHttp` too, and the message is lost, as `onLost` then tells. Recommended: (a), which loses no message.
  *Then, for `serveDurable`:* a unit of which each try was turned away counts as not handed, as one of which each attempt was `unsent` does (durable-proof.md 3.5). The peer's later message settles
  nothing of it, and it is sent when the peer asked. That is the better end state, since it loses no message. It needs (a) first: without a longest wait, `serveDurable` would keep the message and its timer for as long as the peer asks, as `serveHttp` does.
  *What the host is not told until then.* Nothing is said where the runtime cannot tell that every try was turned away: the peer's later message came while a request was still under way, whose answer refuses the unit afterwards; the
  tries were of a run before this one; a try had no answer; the store could not be read just as the refusal came, or an error (a full stack, say) cut the refusal as it was heard, so that its attempt counts as one with no answer; or an answer of one says nothing by now, since the run of the receiver
  that gave it is stale (the message that settles the unit may itself be of the newer run), or since it came without fencing headers on a port that a VIZ peer has bound since. The unit is settled in each of these too, and is not sent again.
  *Open: a peer's message that comes while its receiver cannot be reached.* Where no connection was made, nothing arrived, but the host is not told when the peer's message then settles the unit before a first attempt that reached the receiver was over: the adapter does not set
  `away` for a try with no connection, and the runtime takes such an attempt as not made. The way to close it: the adapter says it, as it does of a request that cannot be built, and the runtime keeps the unit of that attempt until the next one.
  *Open: a part of a unit that is settled while the attempt goes on.* Of a unit of X and Y that was turned away, the peer's later message may settle X alone. The attempt goes on for Y, and its next try carries both, as the first did, so the peer may take X then. So the host
  is told nothing of X. It is not told either where no next try comes, since a further message of the peer settles Y in the same pause (then it is told of Y), or since the run ends (the next run hands Y alone); and then X is not sent again.
  Nor is it told of X at one moment at which no further try carries it, since Y alone is handed next: when the deferral that ends the attempt is not heard yet. It came
  within an entry of the instance, and waits for its window, or an error cut it. (Of a unit that is settled whole the host is told then too.) This closes without the rest of this item: an attempt that an error cut is not one that goes on, and the runtime reads the answer that waits before it judges.
  (While the copies of the unit's next hand-off are counted, 4.7 of durable-proof.md, none is under way, and what is handed is read again after it. So where the host takes the peer's message from the `onBreach` of that count, it is told of X.)
  A 503 of a VIZ receiver, or its 403 `runtime.peer_unauthenticated`, ends the attempt: only Y is handed again, and the host is told of X at once. *The better end state* is the same
  for every refusal: the attempt ends when a part of its unit is settled, only the rest is handed, and the host is told at once. It needs two things first. A unit handed again to a receiver that sends no fencing headers is counted as a copy, and the breach of the
  port's `dup` budget that follows would be false, since each try was turned away: such a unit must go uncounted. And the new attempt must go on with the pause and the count of the tries of the one before it, or a peer gets a try at once, and more than `attempts` of them.
  *Open: a message of a unit that its receiver took without it, told only when the answer comes first.* The receiver of a unit of X and Y answers 200, with Y taken and X turned away for good (L0-F16). When that answer comes first, it
  settles the unit, and the host is told of X. When the peer's next message comes before the answer, that message settles X and Y and ends the attempt, and the answer to an attempt that is over is not heard, unless it is `fenced`: the host is
  not told of X. X is sent once in both orders. It is so too of a message that is handed alone, which either adapter answers 200 to a durable sender also when it rejects it, or refuses it past `max`. Ways to close it: (a) a `taken` answer that comes after its attempt is over is heard for the messages that it turns away, and for nothing else. It is judged as any answer is (one of a stale run of the receiver, or one
  without fencing headers on a port that a VIZ peer binds, says nothing), and a run that ends before the answer comes tells nothing; (b) the commit that settles X and Y also keeps, until the answer comes, that a request of them was under way, so that the next run can
  tell the host that it does not know. Recommended: (a), with a test of each order.
- **Timers.** `arm` fires each scheduled firing with its generation when the clock reaches its deadline, and arms it
  again if it wakes early: E5 holds for it, up to the event loop's delay (beyond the lag, A1).

### 6.7 The rules that closed L0-F9 and L0-F12, and what they rest on

**The choice.** L0-F12 names two ways. (a) To follow the peer's real run across the end of a conversation needs the
last side of each closed key, stored, and a rule that ends each such record; nothing the runtime sees gives that rule
(section 3). It would also not end the wait of L0-F13, which is about entries. (b) To take the message with `G` not
empty needs no stored field, since lemma F already gives a run of the model for it. At the `requires` end alone it
would close L0-F12 and leave L0-F9, where the peer is a client and the `provides` end waits. So the rule is (b), at
both ends. A port with a `dup` budget, or out of order, follows no run and never deferred for a receipt; rules 4 and 5
hold there too. One with a `loss` budget follows runs since L0-F19, and rules 1 to 3 hold there with C4f.

**Rule 1 (the take).** Step 4 of section 3 takes `M` also where no configuration of `fol` that sends it is exact, with
`fol` those configurations, moved. `cfg` and the cut are what steps 1 to 3 give. So nothing more is settled than
before: the cut is still what *every* explanation passed. A refused opening follows the same rule: the moved members
stay, and none has to be exact.

**Rule 2 (the room, `peerPassed`).** For a queue from the component, let `g` be the least number of messages in flight
on it, the cut aside, that one configuration of `fol` passed; for the queue of the arrival, `fol` is the one *after*
the arrival, the moved members. A step that sends compares `used - g` with `queue`, where it compared `used`. With an
exact configuration `g` is 0, and nothing changes. The rule is the same for a delivery, a timer and a contract
timeout. On the conversation that a timeout ends `g` is 0, since its messages are dropped with it. On a port without
`fol` (out of order, or with a `dup` budget) `g` is read from `cfg` in the same way (L0-F23, lemma G): the least number
of messages in flight that one of its configurations passed, by the counts of its `f`. There `g` is at
most `max(queue, 64)`: rule 3 holds no arrival back on such a port, so this is what bounds the messages in flight, at
`queue + max(queue, 64)`, the `C` of rule 3.

**Rule 3 (the bound of a queue, `peerFull`).** An arrival is deferred (`receipt`) while more than `C = queue +
max(queue, 64)` messages are in flight on its queue, those that it settles aside. The host gets a notice (`onNotice`)
that names the port and the count, and never the key. Only an arrival is held by this, never a timer.

*No followed run is held back with room to go on.* A member of `fol` that has passed none of the messages in flight
never meets the bound, so the rule does not ask for one. Let `c` be a member after an arrival, and take the last send
on the queue. Its step had a member `c'` of which `c` is a continuation, which had passed `k` of the messages then in
flight, all of them before the first that `c` has not passed. By rule 2 the send needed `used - g < queue`, and `g`
is at most `k`, as it is the least over the members. So after the send at most `queue` messages in flight were not
passed by `c'`. Since then none was added, and `c` passed all that `c'` had. So *at most `queue` messages in flight
are not passed by `c`*. If `c` passed none of them, there are at most `queue`, less than `C`. ∎ The first send of a
side begins with an empty queue, also after a timeout of the component (rule 6). A side that a version before wrote
has at most `queue` in flight, which that version compared. A peer that breaks its contract can leave `fol` to begin
again from `cfg` (E1 does not hold then): it may wait at the bound, until some settle.

**Rule 4 (the entries, for T4').** The runtime counts an entry for a closed conversation while a message of it is in
flight; the model's peer may have taken it. So a message that the contract's initial state does not take opens
nothing: it goes to the gate, which rejects it, and is never deferred. An opening is taken, or `refused` at `max`,
whatever closed entries there are. The `provides` end still defers an opening while the port has `max + 1 + 64`
entries, so that what a client can make it hold is bounded. The `requires` end does not defer there: a count of
entries on which both ends wait is L0-F13, and a hard bound at this end would break lemma W (ii). Both ends give a
notice, once for a step and a port, when a step opens conversations and the port holds more than that count after it,
whichever end opened them, and the `provides` end gives one for each opening that it defers. The rule is the same for
every keyed port, exact or not: the wait of L0-F13 is the same with a `dup`, `loss` or `reorder` budget.

**Rule 5 (a peer that passes a message without the model's move, L0-F14).** `cfg` alone gets two moves. (a) From a state
with a contract timeout toward the peer, to the initial state (`peerEnds`). (b) Past the next message of `log` with the
state as it is (`peerTurns`), where the peer may settle a message that it did not take, though its state takes it:

- the message would open a conversation, and the peer is at its own `max`;
- the message has a date, which can be outside the window of the peer's contract when it comes (the component can send
  no instant and no timeline value).

*A unit is no case of its own* (L0-F16). A peer that keeps EA5 turns no message away for another one of its unit. A unit
that it defers it has turned away as a whole, and it answers so: the unit is still in flight here, no explanation passes
it, and it comes again. One that the adapter gives up on is settled `lost`, which takes its messages out of the `log`.

And it gets a third (c), L0-F18: where a contract timeout of the peer can follow (`peerDrops`: the states from which
the peer can come to one that has it), the peer sends a message that this timeout discards. The message goes into `u`,
and the component may take it at any later time, after newer ones, or never. Such a send is only made on the way to
the timeout: until (a), the configuration is no point (`h` in section 3), since a peer that does not come to its
timeout has its messages in their order.

They hold wherever the closure is computed: in `lazyReceipt`, in `peerNotTaken`, and among the nodes of `Start(i)`
(section 3), whose explanations go through the same points before a side is made. They are no moves of `fol`: the
model's peer has none of them, and a run that made one would end in a refusal that no run of the model has. They only
add configurations to `cfg`, so they infer fewer receipts and never one more.

*A message of a conversation that a timeout of the peer ended needs no case of its own in (b).* Let `m` be on its way
when the timeout ends the conversation at the peer, which is (a). The peer's gate reads the key of a message and the
state of what it holds under that key, and nothing else: no message on a keyed port, or on one keyed by the instance,
says in which conversation of the key it was sent. So `m` meets what the peer holds when it comes: no conversation,
which is read as the initial state, or a later one of the key. If that state takes `m`, the peer takes it, with the
move of the model (`peerTakes`), or refuses it at its `max`, the first case. If it does not, the peer rejects it, and
`peerTakes` leaves the state as it is. With `key exchange` a message of the end that opened names its exchange, and an
exchange id is not used again. So a peer that tells exchanges apart holds nothing under that id, and `m` meets the
initial state, where (a) left the point, and which may turn it away by the first case. All that is left of the old
exchange comes before the first message of the next, which then finds the point in the initial state. A peer with one
state for the port, as a VIZ service has, reads it as on a keyed port. So is a message toward the end that opened,
where it names no exchange. ∎ This is E1 for the peer: what it does with a message is what its contract says in its
state. A peer that turned a message away for the conversation it was sent in would need the case again, as in solution
(c) of L0-F15.

**Rule 6 (the component's own timeout, L0-F17).** When a contract timeout fires at the component, the side of that queue
ends with the conversation: the runtime drops it together with the messages in flight, *before* it takes the handler's
sends. What the handler sends on the key is then the start of another conversation, with the side that any later one
would get: an empty `log`, `cfg = Start(i)` and `fol = {initial}`. On a `requires` port with `key exchange` the id of the
exchange ends too, so the next one gets its own.

*Where the peer may be: `cfg`.* The peer is not told of the timeout, and nothing that it sees tells a conversation
opened in the step of the timeout from one opened in a later step. So the set that is needed is `Start(i)` (section 3)
for both, and rule 6 of that set is the claim to prove: *for every execution, the peer's state, with what may still
reach it, is in the set after the timeout and for ever after*. Let the node before the timeout be `(m, e, h, y, f, g,
u)`, which Lemma S gives, and let `d` be a message that the timeout discards. If the peer passed `d` already, and only
its settlement is missing, `d` is not in `y` nor in `f`: it is behind the point, and the timeout changes nothing of
it. Otherwise `d` is in `y` or its kind in `f`, the timeout puts its kind in `g`, and one of these follows.

- *`d` comes before the next message of the component.* The peer takes it by rule 6 while `y` is still empty.
- *`d` comes after one or more of them,* since the request that carried it was given up and not called back, and the
  next conversation did not wait for it. The peer passes those of `y` by rule 2, in their order, and then takes `d` by
  rule 6, in the state that they led to.
- *`d` never comes.* Its tries ended without the peer; or its sender stopped, and at its restart what the timeout
  discarded is not sent again; or it was behind another message of the queue and no try of it was made; or the network
  lost its last try. The peer never makes the move of rule 6, which nothing asks of it, and passes the next messages
  in the state `e` where it is.
- *`d` comes and the peer does not take it:* outside its protocol, past its `max`, or for a date. Then `e` stays,
  which is the case before.
- *Several were discarded.* Each is in one of these cases by itself, in any order, as `g` has no order and rule 6
  leaves the others in it. That a kind of `g` can be taken again adds nodes and removes none.

What the peer sent in the old conversation is there by rules 3 and 4: it comes in its order, and moves `m`, or `e`
alone where the component does not take it. So for each case the node that the execution is in is in the set, and *a
message of a new conversation is passed, in the set, from the state in which the real peer passes it*. When the
component opens the key again, the configuration has `e`, and the kinds of `g`, `y` and `f` in its `f`. There
`peerClosure` has the same moves: a kind of `f` may be taken at any time or never, before a message of `log` or after
it, and stays. ∎

The other ports. With an instance per key, and at the end of a `key exchange` port that opens, nothing in this used
the key: a peer that keeps one state reads the next conversation, or the next exchange, in the state where the last
one left it. A peer that keeps each exchange apart, and one that sends its id back, are in the set too, since they are
at the initial state. On a port with a budget, rules 5 and 7 of section 3 add their moves to these, and take none
away.

*An earlier version of this proof was false.* It left the discarded messages in `y`, and said that each of them could
be passed at any time or never "since the configuration has all of `y` in its `f`". That holds for the configuration,
and not for the nodes between: in a node with `y` not empty the peer passes the first of `y` before all else. A peer
that never got it, and went on with the new messages, was in no node, and a node that could send nothing with `y` not
empty was left out of the points, as if it were on its way to another one. The proof is now checked against a
definition of the peer that is written apart from the runtime (section 8, `test/peer-worlds.ts`).

*Why the old side cannot go on.* A message of `log` is one that each explanation passes before the later ones, and that
is in flight or settled. One that was discarded is neither: nothing says when the peer passes it, and nothing will ever
settle it. A side that keeps it counts it as passed and in flight (rule 2 then subtracts it from messages that it is not
among), counts it for the bound of rule 3 for ever, and asks an explanation to pass it before the new ones.

*What the model does: `fol`.* The model's timeout takes the conversation out with both its queues and with the state of
its peer. If the handler sends on the key, the entry is a new one, whose peer is in the initial state with nothing
taken: `{initial}` is that run, and it is the mirror too. No run that the old side followed is one any more. So after the
step I6 holds again as at the first conversation of the key, on a queue that begins empty, which is what the counts of
rules 2 and 3 and the first send of a side ask for.

**The mirror on every queue.** With these rules the choice of `ρ` in lemma F can be said more simply. *For an execution
whose steps are all committed, let `ρ` follow the mirror on every queue*, with one change to the places of its takes:
when a step or a settlement leaves a conversation closed, the takes of what is left of it come right after. They are
enabled (`env_receive` of the head, which moves the peer or is ignored), and no early send of the mirror waits, since it
passes every message before it sends. So `tidy` forgets the entry there, and the peer's next message of that key opens
from the initial state, which is the state the component's closed side reads. Three things follow.

- *The room of a queue.* The mirror passed all that is in flight, so its `g` is the largest: a step that fits with the
  least `g` fits in its run.
- *The room of the port.* In `ρ` the entries are the open conversations, at most `max`, so an opening is always enabled
  (`env_send` needs fewer than `max + 1`), and its `deliver` counts the same open ones as the runtime: it is taken, or
  `refused`, as there. That is rule 4. The takes of the closed keys so stand *before* the opening on another key, which
  is the only place where one queue asks something of another.
- *`α`.* An entry whose messages are all in `G` is in the runtime's state and not in `ρ`'s. That was so before for a
  configuration that started again: what the runtime keeps more is a value that `new` avoids, a memo entry and a
  record (lemmas R, M and D).

On a port with a `dup` budget, or out of order, there is no `fol`, and `ρ` follows the mirror all the same: lemma G,
(1), needs no set to choose it from. So rule 4 holds there as here. Only where `E` ends at a refusal on such a queue
does `ρ` follow the explanation of C4f, on that queue alone.

*A step refused with `queue_full`.* Say that it is refused on the queue of key `k`, and let `c` be a configuration of
that queue's `fol` with the least `g`. `ρ` follows the lineage of `c` on that queue in the lifetime of its present side,
and the mirror everywhere else. In `ρ` the peer of `k` took a head of `g` messages of the queue, so the model's `used`
is the runtime's less `g`, which is what rule 2 compares: the refusal is the model's. The sends of the step on other
queues fit, as above. The entries of `ρ` are the open conversations and, while it is closed with messages that `c` has
not passed, `k`: at most `max + 1`. An opening on another key that the runtime took had fewer than `max` open ones, so
it had room. One that it *refused* at `max` may have none while `k` is closed: `ρ` leaves that opening out. The peer
that sent it went on in its own state, and may have sent more in that conversation. Without the opening the model's peer
is in the initial state, and cannot send what that state does not. Where the component's gate rejected such a message,
`ρ` leaves it out too; one that the gate took is an opening of the component's state, which the initial state sends. So
item 3 of Theorem L0 is a little weaker at such a refusal: the violation is that of a run of the model in which some
openings that were refused at `max`, and rejected messages after them, were not sent. No handler ran for them; only a
monitor that reads `~Refused` can tell. *For a program that `viz check` proves there is no such refusal*, since it would
be a `queue_full` of a run of the model. This holds for a timer too, which is what L0-F9 (b) left open. A violation that
is not about the room is the step's in the run of the mirrors, since lemma P' reads the queues nowhere else.

**Lemma F with these rules.** (1) and (2) hold as they stand: they speak of one configuration at a time, and rules 1
and 2 only choose among configurations. (3) is now: *the mirror is in `fol`*. Its proof is the part of the old one on
the mirror: it passes every filter of step 4, `peerBound` keeps it, and no rule of this section takes a member away. The
claim about an exact configuration is dropped; its two uses are the two cases above. No rule touches the checker, so no
verdict, state count or counterexample changes.

**What is kept stays bounded.** Take a queue of a proved program and its last arrival taken. By rule 3 at most `C`
messages were in flight then. The mirror's run, in which the peer passed them all and takes nothing more, is a run of
the model, so the component sends at most `queue` messages from then to the next arrival taken. So at most `C + queue`
are in flight. At the `provides` end the closed entries that arrivals add are at most `max + 1 + 64`. At the `requires`
end an arrival adds one entry for each conversation that the provider opened and whose answer it has not taken; no
number bounds these, as none bounds the conversations that a component opens itself, and the notice of rule 4 tells the
host. A unit counts as its messages. Rule 3 is asked with what was in flight before it, and by the run above the
component sends at most `queue` between one message of the unit and the next: so at most `C` and `queue` for each
message of the unit. A proved VIZ sender puts at most `queue` messages in a unit, and any other as many as the limit
of the body allows.

**Lemma W (every deferral ends).** Assume, on an exact port:

- W1: while the adapter hands a message to the peer, the peer answers it in finite time, and what it takes, rejects or
  refuses is settled in finite time (E2; C4w). A peer that is down, or whose answer proves nothing, makes its queue wait
  for as long (L0-F19);
- W2: a sender hands a deferred message again, and before any later one of its conversation (E2);
- W3: some retry of an opening finds fewer than `max + 1 + 64` entries at the `provides` end. It fails only if the
  component's own openings hold that many in flight at every retry.

*A unit* is deferred or taken whole, so W2 is about units: its sender hands it again before any later one of the
conversation. What defers it was there before it ("A unit", below), so (i) to (iii) read "arrival" for it as they stand.

*(i) If the peer defers nothing for ever, no deferral lasts for ever.* While an arrival on a queue is deferred by rule
3, no later message of that conversation is taken (W2), so the component sends at most `queue` more there. The rest
settles (W1), and a retry finds at most `queue` in flight, which is less than `C`. For an opening, W3 is the
statement. ∎ A peer outside VIZ that takes what comes is this case. No condition on what its real run is, or on how
often the component sends, is left: that closes L0-F9.

*(ii) Between two proved VIZ services A and B, a wait without end needs more than `C` messages in flight on one key in
both directions at the same time.* A deferral of rule 4 is at the `provides` end alone, and by (i) it ends unless the
`requires` end defers too, which it does by rule 3 only. A deferral of rule 3 at A ends by (i) unless B defers the
first message of that key, which B does only past its own `C`: its only other deferral is an opening, on a key with no
entry, so with nothing of B in flight there. That is A's entry bound at most, which (i) covers. ∎

*(iii) While A's model matches B, at most `queue` messages of A that B has not taken are in flight on a key.* Say that
it *matches* while the peer's state in A's model is B's own. Place the actions of B in A's model where B makes them: a
send of B is an `env_send`, enabled since B's gate admitted it and, B being proved, within `queue`; a take of B is an
`env_receive`, which moves the state as B's gate does, or is `ignored` where B's gate rejects. Both sides return a
final state to the initial one at once (`tidy`). For the other keys take the mirrors, in which closed entries are
forgotten, so an opening has room. So the real run is a run of A's model on that key, and A is proved: at most `queue`
of its messages wait. ∎ One more may be taken and not settled yet, since an adapter hands one unit of a queue at a
time. Both are less than `C`, so A defers nothing there, and by (ii) neither end waits for ever if one of the two
models matches.

*When a model stops matching.* What rule 5 lists does it, and so does an entry of A that is forgotten while B's
conversation is still open. After that nothing in (iii) bounds what B has not taken, and **both directions of one key
can pass `C` together**: one timeout at one end is enough, with both ends proved. That is L0-F15, an open item with its
own solutions. The wait it ends in is the only one left by (ii), and rule 3 at the
`requires` end is what makes it a wait. Without that rule (i) would cover every case, and the two queues would grow for
as long as the services run. So the bound stays at both ends, and the host is told each time an arrival is held back.

*Contract timeouts.* A timeout at the component drops the messages of the conversation in both states, and their side
with them (rule 6), so it empties the queue that rule 3 counts: a component that opens the key again at every timeout has
in flight only what it sent since the last one, however many there were. (i) counts messages that will settle, and there
are no others in a `log`. No timer or timeout is held by a deferral, and none is refused for a message that some
followed run passed.

**A unit (L0-F16).** What a unit's own messages send, and the entries that they leave, are settled only after its
commit. If they counted for rules 3 and 4, a unit could defer itself at every retry: 40 messages that are each
answered with three leave 117 in flight before the last one, where the bound with `queue` 40 is 104, and nothing could
settle them, since the unit is never committed. (i) would be false. So both rules count only what was there
before the first message of the unit: the ids in flight on its queue, and the entries of the port. For a unit of one
message, and for a message that `receive` takes, that is what the rules count above. So all that a deferral counts
settles, or ends, with no commit of the unit, as (i) and W3 ask. The count is not made for the first message alone:
that one may be rejected, or be a copy that is answered from its record, and then no message of the unit would be
counted. The notice of rule 4 says how many conversations the port holds, so it counts all of them, those that the
unit's own messages left too: a deferral never comes without it, and it may come with a unit that is taken.

*A unit and a contract timeout of the component* (rule 6). A timeout is an entry of its own, and an instance takes one
entry at a time, so none fires between two messages of a unit. It fires before the unit, or between two of its tries,
or, at the end that sent it, before its answer.

- *At the receiver, before the unit or between two tries.* A try that was turned away left nothing in the instance but
  the move of the side (L0-F11), and the timeout ends that side. What rules 3 and 4 count is read again at each try, and
  the messages that the timeout dropped are in flight no more. So the next try meets what a first one would: the
  conversation that the timeout's handler opened, with the side that rule 6 gives it, or none, which a message of the
  unit may then open. Its sender sent it in the old conversation or in a new one, which the receiver cannot tell. Each
  message is judged by the gate and moves the side as one that comes alone, the first of the unit and those after it,
  and what it sends joins the `log` of the new side. The commit is then steps of the model, one after the other, as in
  L0-F16: the timeout's step is before all of them.
- *At the sender, before the answer.* The timeout takes the messages of the unit off those in flight, and the commit of
  its step settles their outbox entries. So the unit is not handed again, by this run or a later one, and the next one
  of the queue, which the handler may have sent, goes at once. The hand-off under way is not called back: its receiver
  may still take the unit, or a part of its messages. The answer that comes after all is of an attempt that is over, and
  changes nothing: a settlement reads the entries of the attempt that it answers, and those are settled. So of the ids in
  `HandOff.rejected` only those of the unit being settled are told to the host, and one that a timeout discarded is told
  to nobody: the conversation it was sent in is no more, as for a unit that a receipt settled before its answer. An id
  is never used twice, so none of the next unit is taken for one of them.

So a unit after a timeout does what its messages do one by one from the same instance. That is all that is shown here,
and it does not use that the side which rule 6 begins has every place where the peer can be. Whether a receipt inferred
from that side is true is the question of rule 6, for a unit as for a single message. ∎

**What a deferral writes (L0-F11).** The peer of a message deferred by rule 3 has moved by its send, as one whose
message is turned away. `cfg` counts the send (`turnAway`), so a client that gives the message up and goes on implies no
receipt that it does not owe. See L0-F11 for why no id is kept, and why retries write a bounded number of times.

**Stores and versions.** The rules add one optional field to the stored form of an instance, `sides`, and nothing on the
wire but the words of the 503. One value is new: in the `f` and `u` of a configuration, a name after the character
U+0005 is one message, and as many times as it is there is how many there are at most (section 3).

- *The mark of the sides.* A side that a version before wrote may be wrong in two ways. Its `cfg` may lack points: those
  of rule 5, where the peer passed a message without its move (L0-F14) or a timeout of the peer discarded one (L0-F18);
  those that a message given up within a `loss` budget leaves (L0-F19), where the version before kept no `fol` either;
  and those of a message that a timeout of the component discarded in an earlier conversation and that was still on its
  way when the side was made (L0-F17). And the side may have gone on past a contract timeout of the component (rule 6).
  It does not show the first, nor the second where the timeout discarded nothing. So an instance that has a side also
  has `sides`, the number of the rules that made its sides: 1 for the rules of this section up to L0-F22, 2 for the first
  form of L0-F23, which wrote a name once for each message and kept no log out of order, and 3 since the form with a count
  (6.4b), and 4 since the places of a broker's side (f9-redelivery-proof.md, 9.4). Where no port has a broker with `redeliver`, the rules 3 are the rules 4,
  so there a side of 3 is read as it is; on a program with one, the sides of 3 are made again as those of any other number (`storedBroker`). Under one number for the first two forms, n entries of a kind would be read as one, and a message that the peer still has to
  take would be settled (`storedCounts`). None is in a release so far, and another correction of the same release that
  comes after a store was written with 4 takes the next one. A version that corrects
  the rules of the sides after that takes the next number. The number alone says it: that the side of a port with a `loss` budget has no `fol`, or that a
  name has no U+0005, tells nothing once versions wrote the store in turn.
  *An instance is read with sides of these rules, always* (`stored`, by which every instance is made from data: at the
  start of an entry, for a unit turned away, and for the retention by age). If the number is this version's the sides
  are read as they are. If it is another one, or none, each side is made again (`peerWiden`), and the next commit writes
  the number. It is made exact where the peer is known from the component's state and the messages in flight, and
  widened elsewhere: the next two points.
- *Where the peer is known again* (`peerPairs`, `peerMet`). What the sides of the version before said is not read, nor
  `Start(i)`, nor what became of the messages settled before. Take a port kept in order, with no `dup` budget, no
  `loss` budget, no broker, no `dedup` at a `provides` end (which a request/response port always has there), no
  contract timeout of either end and no `key exchange`. The condition on the network is E2, in one point: *(O) no
  message arrives after a later one of the same sender*. Let `R` be the least set of pairs (state of the component,
  state of the peer) that has the two initial states and is closed under one send at a time: the end that receives the
  message takes it, or stays where it is. (A final state of a conversation is the initial one, as in `peerTakes`.) A
  message may stay untaken for any reason: the gate, a window, a `max`. It may also never arrive, since it was lost or
  its sender gave it up: by (O) it then does not arrive later either. The condition on the contract is: *(T) in no pair
  of `R` can both ends send*. Then at every point of every run of honest ends in which (O) holds, whatever was lost or
  turned away: (1) *messages are on their way in one direction at most*, and (2) the state of the end that did not send
  them, with the state in which the other end sent the first of them, is a pair of `R`. With none on its way the two
  states are a pair. *Proof.* By induction on the run. At the start nothing is on its way, and the pair is in `R`. An
  end sends: if nothing is on its way toward it, the messages toward the other end grow by one, and (2) is as before,
  or holds since the pair was in `R`. If something were, the other end could send in the state of its first message,
  and this end can send now, and the two states are a pair of `R` by (2), against (T). The first message on its way
  arrives, and is taken or not: by (O) it is the first that was sent, but for those that never arrive, and the pair
  moves by one send, which `R` is closed under. A message that never arrives is passed as one not taken, when its turn
  comes. A settlement moves neither end. The model's peer that starts again (rule 9 of section 3) is no exception: it
  does so with nothing in either queue and the component in a final state or the initial one, which are one here, and
  becomes initial, and that pair is in `R`. What makes that rule more than this is a message that was discarded or
  given up and is still on its way when the peer starts again. That needs a contract timeout or a `loss` budget, and
  ports with either are left out. ∎ *Why a `loss` budget is left out, at either end.* There a sender may give a message
  up and go on, and (O) is what it then loses if the old request is still on its way: it arrives after the later ones,
  in a state that may take it, and a pair would say that its sender took what is in flight. The first form of this
  reading had only `whatever was lost`, and settled a message that no one had taken (`olderLoss` of
  test/durable-runtime.ts, over HTTP). Without the budget E2 forbids to give a message up, and no VIZ sender does
  (L0-F19). So let the component be in `m` with `F` in flight. If the peer has sent something that is still on its way,
  it had passed all of `F` before, and was in a state that `R` pairs with `m`: this is its point (I6), with every
  message of `F` passed. If not, its point is now. It has passed a beginning of `F`, since the queue is in order and a
  settled message is behind it, and its state is paired with the one from which the rest of `F` leads the component to
  `m`. `cfg` becomes all these points, for each beginning of `F`, with an empty `f`: I6 holds, and all that follows
  from it. With nothing in flight `cfg` is the states paired with `m`. For a contract whose ends take turns, that is
  mostly `m` alone, and nothing is lost by the upgrade. Whatever versions write the store in turn, each reading is
  right for itself, as it rests on `m` and `F` only. In such a contract a version before inferred no receipt that is
  false either: by (1), a peer that sends has passed all that was sent to it. If the log does not hold just the
  messages in flight, or `R` is larger than `PEER_PAIRS_MAX` (8,192), the side is widened.
- *What a widened side is.* `cfg` becomes the widest start: every state of the peer, with every kind of message in `f`
  (and in `u`, where the queue may be reordered, or a timeout of the peer or a `loss` budget can leave what it sent on
  its way), over the messages in flight. `fol`, where the port has one, becomes the mirror: the component's state, with
  every message passed. If a message of the `log` is neither settled nor in flight, which rule 6 excludes, the messages
  up to the last such one go: a timeout discarded them, and nothing will settle them.
  *Why it is right.* (1) No receipt is implied that is not true. A configuration of the widest start has passed none of
  the messages in flight, and may have passed any of them. So it holds each honest peer, wherever that peer is and
  whatever it saw. What a timeout of the component discarded is of a kind in `f`, and what one of the peer discarded of
  a kind in `u`, so either may still come at any time, or never. What follows from every configuration follows for that
  peer. This does not use `Start(i)`. (2) No step is refused that the model takes, and no answer of the peer is without
  a followed run. By lemma F (3) the mirror is a member of `fol` in every side of these rules, and it is a run of the
  model whatever came before: the one in which the peer took each message as it was sent.
  *What it costs.* Of the messages in flight at that moment only the mirror is followed, so a component that sends past
  `queue` over them is found only once later messages fill it: this lasts until they settle. And no receipt is inferred
  on a widened side, of a message sent later neither: each waits for its own settlement, as before L0-F1. Out of order it has
  no room for what is not settled either (6.4b), so a step may be refused as `queue_full` until it is. *This lasts
  until the conversation ends*, and on a port without conversations, or in a conversation with no end, for good. *A side is
  not made new when nothing is in flight:* the component's state does not say then where the peer is, nor what the peer has
  sent that is still on its way (the example of A and X below), and a side begun in one place where the peer may be in
  another gives room too early. No version that was released stores an instance, so only a store of a version between two
  releases has such a side. For a contract that lets one message at most be on its way, in both directions together, the
  order does not matter, and the pairs above would do out of order too; that reading is not built. The
  side then holds up to 64 settled messages. No message is lost, and no step is refused for it on a port whose network
  the runtime sees whole.
  *Which contracts have no moment at which it ends.* Those that the point above leaves out: where both ends may send in
  one of the pairs (a cancellation that may cross the answer), where a message may come twice or out of order (a `dup`
  or `reorder` budget, `order none`, a broker, `dedup` at a `provides` end, so every request/response port there), where
  one may be given up (a `loss` budget), and those with a contract timeout, of either end, or `key exchange`, whose
  conversations mostly end. Take `I ? A -> S`, `S ! P -> I`, `S ? X -> I`. The component sent A, X, A and X, and all are
  settled. In one run the peer answered each A before it took the X, and two P are still on their way. In another it
  answered none. The store is the same in both. After the next A a P comes: it is the answer to that A, or an old one.
  The same is so of the next one, and nothing that the runtime reads later says that the last old one has come. A side
  that was never widened has the A and X of such a run in its `log`, and tells them apart. An entry that would commit
  nothing may commit once, for the mark.
- *The mark is right, whichever versions wrote the store in turn.* Let the mark of a stored instance be this version's
  number. Then each of its sides is of these rules. (a) A version with these rules writes the mark from an instance in
  memory, and that one has sides of these rules only: `stored` made it, or it began with none, and its steps follow the
  rules. Where a refused unit keeps the instance before it (`observed`), the sides and the mark, or its absence, are kept
  together. (b) A version without the mark makes the instance anew from the fields that it knows, at each commit that
  changes it. So its commit has no mark, whatever the instance had before. A commit of its own that keeps the instance
  before it keeps the sides that came with the mark. (c) A version with other rules writes its own number. ∎ The
  converse is not needed: an instance of these rules without a mark, which has no sides, or whose sides an older version
  kept, is widened, and that is right for any side.
  The mark is on the instance and not on each side, since an older version makes a side from all the fields of the one
  before, and would keep the mark while it changes the side by its own rules.
- *An older version reads a store with the mark.* It does not know the field, takes the instance as it did, and drops
  the field at its next commit. It is not told through `needs` (item9-proof.md, 3.14), since nothing that it runs without
  the field is wrong for that. What going back asks for is below.
- *An exchange that the version before opened again* in a timeout's handler was sent with the id of the one that closed,
  and keeps it, since the peer has it. No field can repair that. The late reply of the first is still taken as the reply
  of the second, whose own is then rejected, until that exchange ends. The next one has an id of its own. So a service
  that requires a contract with `key exchange` and a contract timeout of its own, whose handler opens the exchange
  again, drains its queues before the upgrade.
- *Going back.* The version before does not know a name after U+0005 for the message that it is, so it does not expect
  that message again, as it never did. A queue may hold more than `queue` messages, up to the bound above. The version
  before reads it, and counts all of them: an arrival is deferred there until they settle, and a *timer* step that sends
  on the queue is refused as `queue_full`, which no run of the model gives. (Run on one store: 6 messages in flight and
  a timer due. The version before refuses the timer, and once they have settled it takes it at its next start; this
  version takes it at once.) So going back is safe once the queues have drained.
  It does not know `genTop` either, and drops it at its next commit. The timeout of a conversation then begins at 1 again. Only a firing that the
  host kept from before could meet that number, for the same key: `serveHttp` and `serveDurable` keep none past their own end, and a host with a scheduler of its
  own drops what it has of the instance as it goes back. (Coming from an older version asks nothing: it left each name in `gen`, with its generation, and the
  first step of this one takes them to `genTop`.)

**What changes for a user.** `deferred` with `receipt` becomes rare: past `C` only. `queue` bounds what a peer that
keeps the contract has not taken, not what is waiting for its settlement: that can be more, up to the bound above.

*What it costs.* The durable runtime writes the instance and reads its outbox at each step, so a step takes longer with
more messages unsettled. On a port with one closed conversation for each, a step took about 10 ms with the first 15 of
them and 100 to 180 ms with 50. The version before takes as long at that number (with `max` raised to reach it), but a
port with `max 1` stopped at 2 entries, and now goes on to 66 while its client settles nothing.

## 7. Findings

Each finding was reproduced by running the code at commit 92a89fd (L0-F7, and the review's reproductions L0-F1 "out
of order" and L0-F4 "two keys", at commit 6d51c67); the outputs below are the reproductions', shortened. All seven
are fixed, in the runtime, so that it does what the model does; each ends with its fix. `tsx test/durable-l0.ts
--findings` (part of `npm test`) now runs each reproduction as a check of its fix, against the model's step, and fails
if a finding is present again.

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

**Fixed** ((a), section 3). The runtime keeps, per queue from the component, the peer's side (`PeerSide`, I6: the
log of what the component sent and configurations of every explanation), updated by its settlements (`settle(…,
"taken" | "lost")`) and by the messages it takes, and `lazyReceipt` settles, before the step of a message, the
messages in flight that every explanation says the peer took before it sent the message. The reproduction now gives `received [#k1?Job #k1!Nack]` for the redelivery,
with one Nack in flight, as the model; over HTTP the broker's redelivery POSTed before it answers the Nack gets `200
received`, and both Nacks reach it. G7's `--late-settle` mode runs every trace with each settlement after the
runtime's next step: with the fix, no difference; without it, 22 of the 48 programs differ (`queue_full`). The review
added a second reproduction: a transport that processes B's settlement before A's on a queue kept in order (the
peer took A, then B). `settleIn` now settles the earlier originals of the queue first, so the next `Go` is
`received [?Go !A !B]`, as the model's. C4 is gone; C4f is its residue on the ports whose faults the runtime cannot
see.

A later review (on pull request #67) found the peer's side incomplete: it kept the states the peer may be in now and,
per message, the states had the peer sent it since its last message the runtime took, and it applied each settlement
to those sets at once. A peer that sent `M` and `N` and then took `A`, with `A`'s settlement processed before `M`
arrived, reaches a state those sets lose (`A` applied after `M` only, never after `N`); a later message that only
that state sends without taking a message in flight then made the runtime settle the message in flight, which the
peer had not taken. The side is now the log and configurations of I6: a settlement moves no state, and the takes are
placed among the peer's sends when those arrive (section 3). test/brokers.ts replays the review's sequence (`P` is
received and `B` stays in flight; the previous version settled `B`), and G7 has the contract as the pair
`inline/peer-race` (the previous version: 4 of its 29 runs differ, `B` gone from the runtime's queue).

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

**Fixed.** The adapter has a publisher per queue (entity, port, and the conversation on a keyed port; the exchanges of a
`key exchange` port are one queue): a message waits until the one before it on its queue settled (taken, refused, or
given up after its tries), and only then is POSTed; a message of an idle queue starts at once, so with no peer URL it
still settles inside `output`. The reproduction's client now takes `A, B` (A's first try answered 503, B posted after
A's retry).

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

**Fixed** ((a)). `receiveIn` does not take an opening on a keyed port while the port has `max + 1` conversation
entries, counted as `α` counts them (`o = 1`, or an original in flight on it): the outcome is `deferred`, with no
event, and nothing is recorded (not even the message's id); over HTTP it is a 503 with `Retry-After: 1`, not kept
under its `Idempotency-Key`. The reproduction's third opening is now `deferred []`, and once `#k1`'s Resp settles the
same opening with the same id is `refused [#k3~Refused]`, as the model's after `env_receive(#k1)`. Since section 6.7
the third opening is `refused` at once, as that run of the model has it, and the deferral starts 64 entries later
(L0-F13).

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

**Fixed.** The runtime's state keeps each conversation's last message from its client (`last`, as the model's `env_send`
keeps it, with its `dedup` number; I2), and `prune` never drops a record of a conversation's `last` or `rd`: it keeps
those and the last 64 others per port. The reproduction's copy on `#k1` is now `replayed`, `n = 65`, as the model's, and so is the review's second one,
with two keys (`max 2`: one request on `#a`, then 64 on `#b`, each `Ok` settled at once; `#a`'s copy is replayed,
`n = 65`), which a larger or per-conversation limit would not fix.
A record goes once its conversation is gone (closed, nothing in flight) or a newer message of the client replaced it,
and 64 newer such records are kept; that is when the model drops it too, but for the 64. This is the model along `ρ`, where no copy waits in the queue. Where one does, the model keeps the record for it: L0-F29.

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
then never smaller than the model's along `ρ`: C2 is no longer needed for L0. (It is not so along a run in which a copy waits in the queue: L0-F30.)

**Fixed** (with L0-F4's `last`). `forget` reads the client's last message in the runtime's state, so the memo keeps
`ok("#a")` while the client's `Req("#a")` is its last message: the reproduction's second `Req("#a")` gives `[?Req
!Yes]` from the memo, without asking the adapter again, as the model.

### L0-F6. A timeline value outside its window: a rejection before the step, reported with a receive event

**What.** `receiveIn` rejects a message whose timeline value is outside its window before the step, with `events:
[{dir: "?", ...}]` and `reason: "window"`. The model has no such delivery (the window is the environment's choice,
`Disabled`: so it was when this was found), and its rejections (rule 4, a late instant, a date outside its window) have no events. In `ρ` the message
is not sent (T4), so L0 holds; the report differs, and a consumer of `Delivery.events` can take the event for a
received message. The same holds of the refusal outside the date ranges (T3), which reports a `?` event.

**Reproduction.** test/conformance/cases/timeline with the counter at 100: `Offer(200, 1)` gives `rejected (window)
events [?Offer]`; `Beat` in `Idle` gives `rejected (protocol) events []`.

**Fix (proposed).** Report these with `events: []` like every other rejection, or document the difference in
`Delivery`. No proof depends on it.

Since then the model has such a delivery (`late: true`, f6b-proof.md, "A rejected message"), also with no event.

**Fixed** (the first). The rejection of a timeline value outside its window has `events: []`. The refusal outside the
date ranges (T3) still reports its `?` event: it is a violation report (a breach of A3), not a rejection, and its
event says which message was refused.

### L0-F7. Timeline values are checked for range in the runtime's origin, not after η (found in review)

**What.** The runtime kept a timeline's counter and values as the counter gives them, and checked that each is an
exact integer (`readLines`, `message`, `make` in the step function's `lineClocks`). The model starts each counter at
0, so its values are the runtime's less the first reading (η, lemma R), and it checks those. Two readings can both
be exact while their difference is not: the model then has no run with the runtime's counter, and a value the
runtime holds or compares has no exact counterpart in the model. C5 excluded it. The converse (a value exact after η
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
which makes the check the model's by construction.

**Fixed** ((a)). The instance keeps `origin`, each timeline's first reading, and its state holds each counter (`tl.h`)
and each timeline value less it, so the state is `α`'s with η the identity on timelines. The translation is at the
boundary only, so the generated code and the interpreter run on the same values as the model (both read the counter
through the step function's `lineClocks`; `viz gen`'s output is unchanged):

- *in*: `observeLines` moves `tl.h` to the reading less the origin, and refuses the step (thrown, nothing changed, no
  breach) when that is beyond the exact integers, a reading the model's counter cannot reach; a breach report names
  the absolute readings. A timeline value of a message stays absolute on the wire (`message` checks that it is an
  exact integer); `receiveIn` gives the step its offset from the step's absolute reading (`lines`), which is the same
  offset relative to the origin, and the step function makes the value `tl.h + o`, checked by `deliver` as in the
  model (a value beyond the exact integers there is `disabled`: refused, thrown, T9);
- *out*: the events of a step (`absEvents`: a timeline value of a received message) and `snapshot` (the timeline
  variables) add the origin back. The component sends no timeline value in 0.1, so no message carries one out. A
  step whose state would hold a timeline value that is exact relative to the origin and not as an absolute number is
  refused (`absoluteLines`, thrown, T9), so every value the world reads is the counter's absolute whole number, as
  docs/spec.md says.

The reproduction's `Beat` at 2^53 − 1 is now refused (thrown: the reading is more than 2^53 − 1 from the first one),
with the state unchanged and no breach, as the model cannot move its counter there; a later `Beat` at −(2^53 − 1) + 2
is `received [?Beat !Close]` with the counter at 2, as the model's; the `Offer`'s expiry is −(2^53 − 1) + 3 on the
wire, in the events and in the snapshot, and 3 in the state, as the model's. HTTP needs nothing more: the adapter
passes the wire's values to `receive` and returns the `Delivery`.

### L0-F8. A rejected message of an honest peer did not move its side: a message lost

**What.** Section 9 said that a rejected original is a message "which a peer outside its protocol makes not enabled",
and EA1 that "the two sides of a contract move together once both queues are drained". Both are false. When a message
of the client crosses one of the component's, the gate rejects the client's though the client keeps its contract, and
the two sides then stay apart with every queue empty. The runtime took the rejection for no send at all: I6 lost the
peer's real run, and a later message that only the unmoved peer sends after a take implied a receipt that had not
happened. The durable runtime settled the outbox entry in that commit and never handed the message again.

**Reproduction** (`inline/rejected`). `Idle ? Open -> Live, Live ? Ask -> Asked, Live ! Expired -> Closed, Asked !
Expired -> Closed, Asked ? Again -> Wait, Wait ! Expired -> End, Closed ? Again -> Done`. The component sends Expired;
the client, which has not taken it, sends Ask (rejected) and Again. Again was taken as sent from Closed, so Expired
was taken off its queue. With a first hand-off whose answer was unknown, the client never got Expired, neither after a
wake nor after a restart.

**What it did not break.** The events: the run in which the client never sent Ask is a run of the model (the mirror of
lemma F), so no step violated a property that `viz check` proves. What broke is I6 and what stands on it: that the
runtime settles nothing the peer may not have taken. The bounded check did not see it because it left out each queue
whose only messages had been rejected; that exception is gone.

**What the first fix left out** (found by the review of this section). Two claims of its proof were wrong. (1) "There is
no third case", and that a rejected opening leaves nothing: a side was made anew at the initial state while a message of
its peer was still on its way, after a close, a rejected opening or a refused one. The runtime then settled a message
the client never took, also in a run with no rejection at all, and also before the first fix. (2) The bound of a side:
the sets `f` are not nested, and a side could grow with the subsets of the kinds of message, also for a client that
keeps its contract.

**Reproduction of (1)** (`inline/closed-*`). `S0 ? A -> L, S0 ? B -> W, L ? A -> E, L ! Bye -> E, L ! More -> M, M ? B
-> Q, W ? A -> E`, keyed. The client sends A, then a second A before it takes Bye. The component closes, and takes the
second A as an opening; the client is back at S0. The component sends More; the client, which has not taken it, sends
B from S0. B was taken as sent from M, so More was taken off its queue. The same with a first A that comes too late,
and with `max 1` and a first A that is refused.

**Fixed** (section 3, "The message that is not taken", "Where no side is kept" and "The bound"). The configurations
moved by the send are added and the others stay; a side that is not kept starts from every point its peer may be at;
and configurations that differ in `f` alone are joined. **What the second fix left out** (found by the second review of
this section and the review of the code). (1) A broker's redelivery that crosses the component's Nack settled it, and
one that crosses the Ack opens a conversation, which the start did not have (`inline/broker-crossing`). (2) The dead
letter closes a conversation whose contract goes on, which rule 1 of the start did not have
(`inline/broker-dead-letter`, and contract 278 of the start's walks). (3) Rule 2 lost nodes of a joined one. (4) A message rejected in a unit moved nothing,
so L0-F8 was still there for every hand-off of a VIZ sender. (5) A retry of a message on record, outside its window by
then, moved its peer. (6) Rejected messages made a side of megabytes with a large `queue`. All are fixed in section 3,
each with its case. **What the third fix left out** (found by the review of the code). (1) A unit refused whole turned
away members that the component would have taken alone: the side counted them, the start of the next conversation did
not, and the durable runtime settled a message that its client had not taken (such a unit is no more: L0-F16).
(2) `cfg` did not follow the start again of a closed conversation, so I6 was false after an opening refused past `max`
while messages of the conversation before were in flight; no loss was found (section 3, "The start again"). (3) The
document said that only rejected messages bring a side to its bound; an honest client can, with none, and the side then
stayed so for good (section 3, "The size of a side"). (4) The random test of honest peers passed with eight defects put
in the runtime, these two among them (section 8). (5) A unit refused past `max` left the side of a message taken, or
none, so its retry, or the client's next message, settled what the client had not taken; `receive` had the first of
these since the side was made. (6) A redelivery that a `dedup` record answers moved the broker and not its side. (7)
The start's bound was on its nodes and not on its work, which took seconds for a contract with 40 kinds or more. (1),
(2), (5) and (6) had one root: a message that is not taken went through code written for one that is. It has its own
function now, and no other place writes a side for it (section 3). **What the fourth fix left out** (found by the
fourth review of the proof). (1) A side past its bound drops a message up to `w` once it settled, and took that for a
proof that every configuration had passed it: a redelivery still on its way was forgotten, and a message that the
broker had not taken was settled (76 messages of the component, `redeliver` and `loss 1`). (2) The proof said that a
deferred message comes again before any later one of its sender. `serveHttp` gave it up after three tries, so that of
two proved services that declare no fault one lost a message (section 6.6). (3) A followed run started again before it
took the last message and not after (section 3, the refused opening), so lemma F was false after a dead letter whose
`Nack` leads to a state that is not the initial one: the component's next message was refused with `queue_full`, where
a run has room. Checked by the pairs `inline/rejected*`, by 100 generated contracts whose messages cross, by the
mutations of `--mutations` here and in test/honest-peers.ts, and in the durable runtime by the gate `settle` of
test/durable-runtime.ts, on both stores.

### L0-F9. A component that always has a message in flight can delay an honest peer's message for ever

**What.** A deferral (T4'', as it was before section 6.7) ended at a retry that finds nothing in flight on the queue but
what the message implies. If the component sends on that queue so often that every retry finds a message in flight, the
deferral does not end. Section 5.2 had this for a peer whose real run lemma F does not follow. Since the start of
section 3, that can be an honest peer whose opening crossed the end of its last conversation.

**Consequence.** No message is lost and no step differs from the model's: the peer's message waits. The runtime before
took it and settled a message that the peer might not have taken. The messages behind it on its queue wait too: a
sender of `serveHttp` or `serveDurable` holds them, for as long as the deferral lasts. Nothing else bounds that wait.
When the deferral ends, the message is taken at the sender's next attempt, at most a `Retry-After` (1 s) and the time
of the attempts later, if no other message of the component is in flight by then.

A peer that is a VIZ service may defer too, and then the wait can last for ever with nothing sent any more (L0-F12).

**Solutions.** (a) Store the last side of a closed key, and follow in `fol` the run in which the opening was sent
early in that conversation: the peer's real run is then followed, and lemma F ends the deferral at the settlements of
what the peer took. It adds a stored field, and needs a rule that ends each entry, which nothing the runtime sees
gives (section 3). (b) Take the message with `G` not empty, and defer only the step that would exceed `queue` when no
followed configuration is exact. Lemma F allows a `G` at a committed step; the refusal by a timer, which nothing sends
again, needs its own rule. (c) Have the adapters keep a deferred message and give it at the settlement that empties
the queue, before any other step of the instance. That removes the chance of missing the moment, not the case of a
queue that is never empty.

**Fixed** ((b), at both ends, with the timer covered: section 6.7). The message is taken, with what was in flight left
in flight, and the component has the room of the followed run that passed the fewest. A message waits only past a bound
on what is in flight, and lemma W says when that ends. test/honest-peers.ts records that none of its messages waits,
where 1,297 did.

### L0-F10. A broker that delivers again before it took the component's earlier replies

**What.** spec.md gives the row of a broker with `redeliver`: it delivers a message again when it has taken the
component's replies in that conversation. The start of a redelivery (section 3, "A broker's redelivery", `n`) rests on
it: what the component had sent by the end of the step that took the message is taken before the message comes again. A
real broker delivers again when a time has passed, whatever it has taken. In the durable runtime this needs no fault: a
reply waits in the outbox while the one before it on its queue is not settled, so the broker may not have been handed
it yet.

**Reproduction.** S0 ? C -> S1, S1 ! Ack -> S2, S1 ? A -> S3, S2 ? A -> S4, S3 ! Ack -> S4, S4 ? A -> S4, S4 ! Ack ->
E, with `redeliver`. The component takes C and sends Ack; it takes A, and Ack stays in flight, since the broker may
have sent A before Ack or after it. The broker had sent it before, still has not got Ack, and delivers A again: A is
received, and Ack is settled. A random walk of test/honest-peers.ts found it in the durable runtime, while its broker
looked only at what had been handed to it; the broker of that test now keeps the row, as `Runs` and the model do. A
contract with one message at a time (`std/broker.viz`) has no reply from before the step, only the step's own.

*The step's own reply.* A consumer that answers in the step that takes the message is the usual use of
`std/broker.viz`, and it is concerned as much: the component takes Job and sends Nack 1; the broker, which has not got
Nack 1, delivers Job again after its time; Job is received, and Nack 1 is settled; so it goes on with Nack 2. Both
are settled, and the broker took neither.

**Consequence.** For such a broker messages are lost: a reply is settled that it did not get, as in L0-F8, and the
durable runtime does not hand it again. The version before the third fix of L0-F8 does the same. Until this is closed,
the broker must have taken the component's replies in the conversation, the one to the very message included, before it
delivers that message again (docs/limitations.md).

**Solutions.** (a) Where the step that took the message sent nothing on the queue, count the configurations from before
`n` too: a redelivery then implies none of the earlier replies. It only adds configurations, so it is safe. For a step
that answers it changes nothing, so it does not close the usual case above. (b) Count them in every case. Before section
6.7 the redelivery that follows a Nack of the same step then waited for the Nack's settlement, so a broker that delivers
again within its answer to the POST of the Nack got a 503 (L0-F1). (c) Keep the row, and say in limitations.md that the
broker's timeout must be longer than the time in which a reply reaches it.

**Fixed** ((b)). With rule 1 of section 6.7 nothing waits for it any more: the redelivery is taken at once, as the run
in which the broker took the Nack first takes it, and the Nack stays in flight until it settles. So (b) covers the
step's own reply and asks nothing of the broker, and (c) would have been a condition on it. The row of spec.md stays the
model's: its broker takes the replies first, and the run `ρ` has it so. *What it costs.* A host that never settles what
a broker took has one message more in flight at each redelivery, where the next one cleared it before; past the bound of
rule 3 the broker's message waits, with a notice. The broker of test/honest-peers.ts now delivers again at any time,
whatever it has taken: no message of the component is lost, and none waits.

### L0-F11. A client outside VIZ that gives up a deferred message

**What.** E2 asks that the sender of a deferred message sends it again before any later one of the conversation. The
adapters do (section 6.6). A client outside VIZ is asked to by docs/limitations.md and the HTTP section of spec.md, and
nothing makes it: one with three tries and a queue of its own goes on with its next message.

**Reproduction.** S ? A -> L, L ! Item -> I, I ! More -> M, L ? B(v: K) -> W, M ? B -> Q, M ? C -> Z, W ? C -> Z,
with no fault declared. The client sends A, takes Item, and sends B, which it had written from L; the component has sent
More. B is deferred, since it may come from L or from M. The client gives B up and sends C. Only M sends C where no B
came, so C is received and implies More: More is settled, and the client never took it.

**Consequence.** The client has broken E2 (it lost B, and the port has no `loss`), so Theorem L0 says nothing here. But
what the component loses is a message of its own, More, for a fault of the client that the runtime has seen.

**Fixed.** With section 6.7 B is not deferred in the reproduction. A message still waits past the bound of its queue,
and there the deferral adds the moved configurations, as for a message that is rejected: `cfg` alone, by `turnAway`,
and `fol` as it is. *It only widens* `cfg`, so it infers fewer receipts and never one more (section 3, "Why this is I6":
the client has sent `M`, or this is no send of it). C then comes from W too, and implies nothing: More stays in flight
until it settles. It does not give the component B, which its client lost: the rule for clients stays, and is about
that.

*No id is kept.* The question was whether the side keeps the id of the deferred message, so that a retry never counts as
another send. It need not. Where the contract does not let `M` be sent twice in a row, a retry adds nothing new. Where
it does, it adds the configurations of one more send, and `cfg` has at most one per state and place in the log: the
retries end at a set that holds them all, after at most as many writes as the contract has states. What that costs is
precision alone, fewer receipts, and since section 6.7 no message waits for one. An id would be a field of the stored
form for no gain in safety.

*What T4'' writes.* In the durable runtime a refused step whose instance differs from the stored one is committed as an
observation (durable-proof.md 3.3), as for a rejection. So a deferral writes the instance where the side changed, and
nothing where it did not: not at each 503. The message's id is recorded nowhere, and nothing is acknowledged. A deferral
for the entries (T4') is on a key with nothing in flight, whose side has no receipt to imply, and writes nothing.

### L0-F12. Two VIZ services can wait for each other for ever

**What.** A deferral ends because the peer takes what comes. A peer that is a VIZ service may defer it. Where the
runtime of each follows no run that is the other's real one (section 5.2, C4r), each can defer the first message of the
other until its own message settles, and neither ever does.

**Reproduction.** S0 ? B -> S1, S0 ? C -> S1, S1 ? C -> S3, S1 ! X -> S3, keyed, `queue 3`; `viz check` proves the
server and the client, and no fault is declared. The client sends B, and the server takes it. The server sends X, which
ends its conversation, and the client sends C, which ends its own: the two cross. X is rejected at the client; at the
server C opens a conversation. The server sends X again, and the client, which has begun a new conversation, sends B. X
can be sent only after B for what the client's runtime follows, and B only after X for what the server's follows. Over
`serveHttp` both are answered 503 for as long as the services run. In seeded walks of two services on the two ends of a
contract (1,110 contracts, 60 walks each), 5 of 66,600 ended so, each on a key that is used again after two messages
crossed at its end.

**Consequence.** Nothing is settled that was not taken, and no step differs from the model's: the two queues of that key
stop. Its conversation stays open and keeps its place in `max`: with `max 1` no other key can open one on that port, which
stops whole, and with more each such key takes one place for good. Before the adapter kept deferred messages (section 6.6),
each side gave its message up after three tries, on a port without a `loss` budget: the wait was short, and what it ended
in was a lost message. Before L0-F8 was repaired there was no wait: X was received at once, by a receipt that nothing had
shown, the same that loses a message in L0-F8. So the wait was what the repair of L0-F8 cost here.

**Solutions.** (a) Follow the peer's real run across the end of a conversation (L0-F9, solution (a)): neither message
is deferred then. (b) Take the message with `G` not empty (L0-F9, solution (b)). At one of the two ends that is enough,
since its take settles the message of the other: so it can be the rule of the end that `requires` the port alone. (c)
Have a sender that waits longer than some time give up: that is the lost message again, and is not a solution. The end
that takes under (b) needs the same argument as in L0-F9, so the two are to be solved together. What was planned there,
to bound the wait by the number of messages settled, holds only for a peer that takes what comes.

**Fixed** ((b), at both ends, with lemma W on when a wait ends: section 6.7). The reproduction is the first walk of
test/two-services.ts, which plays two services on the two ends of a contract: written walks for this item, L0-F13 and
L0-F14, and seeded ones, over both runtimes, `serveHttp` and `serveDurable`. It fails on a wait without end, on a
message settled that never came, and on a number of deferrals other than the recorded one, none. What is left of the
wait, past the bound in both directions of one key, is L0-F15.

### L0-F13. Two VIZ services can wait for each other over the count of conversations

**What.** T4' deferred a message of a key without a conversation while the port had `max + 1` entries, closed ones with
a message in flight included. It did so before the gate, so also for a message that could open nothing. Two services
can each be at that count for messages that the other defers.

**Reproduction.** S0 ? B -> S1, S0 ! X -> S2, S0 ? C -> S2, S1 ! X -> S2, S1 ? C -> S2, keyed, `queue 6`, `max 1` at
both ends. On key c, X and C cross, and the client has taken X, while C is on its way. On key a they cross too, and
the server has taken C, while X is on its way. The client opens d. The server now holds a (closed) and d, the client c
(closed) and d. X of a is deferred at the client, and C of c at the server, at every retry. It is the same with a `dup`,
`loss` or `reorder` budget on the port: T4' did not ask whether the port is exact.

**Consequence.** As in L0-F12.

**Fixed** (rule 4 of section 6.7, on every keyed port). X and C open nothing in some state and are the gate's, or open,
and are taken or refused at `max`: in `ρ` the closed conversations are forgotten. test/two-services.ts has the walk with
each budget and without one.

### L0-F14. A peer that passes a message without the move of the model

**What.** `cfg` let the peer pass a message of the component by taking it, or by letting the network lose it. A real
peer that keeps its contract has other ways, each of which settles the message at the component:

- *its own contract timeout.* Where the peer has one (`S1 after 5ms ? Late -> S2`), its conversation can end while a
  message of the component is on its way, and the component is not told. The peer then opens the key again;
- *its own `max`.* It refuses the component's opening, and has not moved. A later message of the component can open
there;
- *a date* that is outside the window of the peer's contract when the message comes;
- *a unit* that it turned away whole for another message in it. No peer that keeps EA5 does so since L0-F16.

The component's runtime read what the peer sent next as proof that it took the message, and settled what followed.

**Reproductions.** The timeout: S0 ! X -> S1, S1 ? M -> S2, S1 after 5ms ? Late -> S2, keyed, `queue 1`; `viz check`
proves both ends. The client takes X and sends M. The timeout fires at the server, which opens the key again. The client
takes the second X and settles M, which the server has not taken. The `max`: I ! Op -> S1, S1 ! W -> R, R ! V -> R2, R2
? N -> E, I ! W -> Q, Q ? N -> E, where the peer is at its `max` when Op comes, has room when W comes, and sends N from
Q: V, still on its way, was settled. The date and the unit are the same with Op turned away for its date, or in a unit.
The checks `L0-F14` of test/durable-l0.ts have the first three, and that for a unit the receipt is inferred again, and
test/two-services.ts the first two between two services.

*The wait.* If M is handed to the server only while the next X is in flight, it was deferred: 200 times of 200, while
200 later X were taken and settled. That was L0-F9 with an honest peer that keeps `queue`.

**Consequence.** A message is settled that the peer did not take, as in L0-F8: the durable runtime does not hand it
again.

**Fixed** (rule 5 of section 6.7 for the receipt, in the closure and in `Start(i)`; rule 1 for the wait). A side that a
version before wrote is widened as it is read, by the mark of the sides: section 6.7, "Stores and versions". The check is
`storedSides` of test/durable-l0.ts.

### L0-F17. The side of the peer went on past a contract timeout of the component

**What.** A contract timeout of the component dropped the messages in flight of the conversation, and kept the side of its
peer. If the handler opened the key again in that step, the new messages joined the old `log`, where the discarded ones
stayed for ever: they are not in flight, so nothing settles them. (Where the handler does not open it again the side went
with the conversation.) In the same case a `requires` port with `key exchange` gave the new exchange the id of the old.

**Reproductions**, each program proved by `viz check` but the second:

- *A `queue_full` that is none.* `queue 2`: I ? Open -> W, W ! Rep -> L, L ? D -> L1, L1 ? D -> E, W after 5ms ! Late ->
  E, I ? Alt -> X1, X1 ? Data -> X2, X2 ! Rep -> L. The component sends Open, and at Late sends Alt and Data. The peer
  takes them and answers with Rep, on which the component sends D twice: refused, as the discarded Open took a place.
- *A `queue_full` that is missed.* The same with four messages in the conversation that timed out: they counted as room,
  and the component's fifth message on `queue 4` went through.
- *A wait without end.* The handler of the timeout sends the same message again, 70 times in a row. The `log` grew with
  each, and past the bound of rule 3 the peer's answer was deferred for ever, with nothing in flight that could settle.
- *A stale reply taken.* The late reply of the exchange that timed out was taken as the reply of the next one, whose
  own was then rejected.
- *A message lost* (found in the first correction of this item, which computed the start wrongly, and older in the
  first two forms below). I ? Open -> S, S ! Hi -> L, L ? A -> T, T ! Rep -> E, T after 5ms ! Late -> E, L ? Alt -> Z,
  Z ! M -> Y, Y ? B -> X, X ! N -> E, I ? Alt -> P, P ? B -> Q, Q ! M -> X. The timeout discards A, and the component
  sends Alt and then B. A never comes: the peer takes Alt in L and sends M from Z, before B. The runtime had only the
  peer that takes A first and is then in I: M settled B, which was never handed over, and both services stopped for
  ever. The same with Z ? A -> U, U ! M -> Y, where A comes after Alt; where the component opens the key again in a
  later step than the timeout; and with `key exchange`, where the start was `{initial}` and the peer, a VIZ service,
  took the Alt of the new exchange in the state L of the old one.

**Consequence.** A proved program was refused a step, or its conversation stopped until the next timeout, and a component
that is not proved could send past `queue` unseen. By the last one a message was lost.

**Fixed** (rule 6 of section 6.7 and of the nodes in section 3, and "Stores and versions" in 6.7 for an instance that
has such a side). *A late reply of the closed exchange is discarded only where the peer sends the id of the exchange
back.* It is discarded whether or not another exchange is open. A VIZ service does not: its reply is read in the
exchange that is open, as a late message of an earlier conversation is on a keyed port. To tell the two apart on the
wire is solution (c) of L0-F15. The checks: `inline/reopened-*` and `timedOut` of test/durable-l0.ts, on ports keyed by
a value, at both ends and with each budget, by the instance and with `key exchange`; `startWalks` there;
test/peer-worlds.ts; and the walks L0-F17 of test/two-services.ts, in memory, durable and over HTTP; with a mutation for
each part. With units (L0-F16; section 6.7, "A unit"): two more of those pairs, in which a unit crosses what the
timeout's handler sent, or opens the conversation; a walk of test/two-services.ts in which the unit that the timeout
discards comes all the same, and is answered after the next one came; and the gate `unit` of test/durable-runtime.ts,
for a timeout between two tries, at either end.

### L0-F18. What a contract timeout of the peer discards comes late, or never

**What.** Rule 5 let the peer go to the initial state at its own contract timeout, and nothing more. But the timeout
also discards what the peer sent and the component has not taken. Such a message may still arrive, after the messages
of the peer's next conversation. The runtime took it for sent in its order: by the peer in the state that sends it
now.

**Reproduction.** I ! X -> S, S ? A -> T, T ! Y -> P, T after 5ms ! Late -> E, S ! Y -> P, P ? A -> P, P ? B -> W, I !
Y -> P, W ! M -> V, V ? A -> E, where the client has the timeout; `viz check` proves both ends. The client takes X and
sends A, and its timeout discards A. The server sends Y, the client answers with B, and the server sends M. Then the
old A comes. The server is in V, where only a client that took M sends an A: the runtime settled M, which was never
handed over, and the client waits for it for ever. It was so in memory, on the durable runtime and over HTTP (the walk
L0-F18 of test/two-services.ts). In the enumeration of test/peer-worlds.ts, 3,400 of the 6,949 contracts of 3 states
with one message each way fail for this alone, on a keyed port that the component requires.

**Consequence.** As in L0-F14: a message is settled that the peer did not take.

**Fixed** (rule 5 (c) of section 6.7, in the closure and in `Start(i)`). It costs receipts only on a contract whose
peer has a timeout. *One wait is longer there.* A message that shows by its state alone that the peer took all that
was sent may now be an old one, so it settles nothing. If more than `queue + max(queue, 64)` messages are in flight on
its queue, it is deferred until enough of them settle, where it was taken at once before (`pastBound` in
test/durable-l0.ts has both cases). The wait ends by lemma W, and is as short as the settlements. Two ways would end
it: solution (c) of L0-F15, by which an old message shows itself; or a longest time that a message can be on its way,
declared for the port and kept by the adapters, after which what a timeout discarded is no longer expected. The second
needs no change on the wire, and an instant in the side.

### L0-F19. A message that its sender gave up arrives after a later one (closed)

**What.** `serveHttp` tried a message `attempts` times, each for a time, then settled it as lost, told the host
(`onLost`), and handed over the next one of its queue. A request whose answer did not come in time may still be on its
way. If it arrives after the next message, its receiver reads it as sent after that one. This is L0-F18 without a
contract timeout. A sender on `serveDurable` does not go on: a try without an answer leaves the message in flight, with
those behind it, and only answers that prove it not taken settle it as lost. The receiver can be either.

**Reproduction.** I ? X -> S, S ? A -> T, T ! Y -> P, S ! Y -> P, P ? A -> P, P ? B -> W, W ! M -> V, V ? A -> E, with
`loss 1`, both ends proved by `viz check`. The client sends X and A. The transport gives A up. The server sends Y, the
client answers with B, and the server sends M. Then the old A comes: the server is in V, where only a client that took
M sends an A. M is settled, never reaches the client, and the client waits for it for ever.

**Consequence.** As in L0-F14: a message is settled that the peer did not take.

**Closed with a `loss` budget.** What was given up goes where a discarded message goes: into `u` when the peer sent it,
into `f`, and `g` of the nodes, when the component did. That is so in the closure, in the start, and at a settlement as
lost. The room of a queue is not read from this set but from `fol`, which such a port now has (lemma F, "With a `loss`
budget"). *What it costs.* Over 632 random walks of honest pairs with a transport that settles very late, on a port
with a `loss` budget, 8,038 messages came. They implied 204 receipts, where they implied 889; the sum of the messages
in flight went from 21,395 to 24,920; none waited in either, and 344 steps were refused as `queue_full`, where 350
were. A port without a budget is as it was. *A wait that was a refusal.* Since such a port follows runs, the bound of
rule 3 holds there too. Lemma W (i) ends that wait with a peer that takes what comes. Between two VIZ services whose
contract has two loops, a message that was given up and then comes can part the two ends as a contract timeout does,
and end in the wait of L0-F15. Before, the component's own step was refused there as `queue_full` with `queue` messages
in flight, and the conversation stopped sooner. No pair of section 8 waits. The checks: `comesLate` and `startWalks` of
test/durable-l0.ts, and test/peer-worlds.ts, with a mutation for each part.

**Closed without a budget, in the sender.** E2 forbids to give a message up there, so no statement of this document
covers it. But `serveHttp` did so after its tries, on any port, and the program that breaks for it can be the one at
the other end, which broke nothing. What stays false there is the same as above: a message of the component can be
settled that the peer never took, and the reading of where the peer is, from the component's state and the messages in
flight, can be wrong. I ? X -> S, S ? A -> S2, S2 ? N -> T, S ? N -> T, T ! Y -> P, P ? B -> W, W ! M -> V, V ? A -> E,
proved: the client sends X, A and N in one step, the request of A is held on its way, and after its tries `serveHttp`
gave it up and sent N. The server sends Y, the client answers with B, and the server sends M, whose tries fail. Then
the old A comes, and M is settled. It was so with a budget of the client's port too. The client is on `serveHttp`, the
server on either adapter. On a port with the budget a side that an older version stored does not add to this: it is
widened (section 6.7, "Where the peer is known again"; `olderLoss` of test/durable-runtime.ts). (a) of the solutions
compared below is the one that was chosen and built, on every port, with a `loss` budget too:

- *What ends a message.* A 2xx, or an answer of its receiver from the record of its id (`Idempotent-Replayed: true`
  with a rejection or a refusal, or `runtime.recorded_not_run`): a later copy gets the same answer, or none is run. A
  VIZ receiver that took, rejected or refused an earlier try gives it at the next one, unless it turns that one away
  before it reads its record (a 401, a 413 or a contract mismatch, say); one that no try had reached takes, rejects or
  refuses the next, and gives its record at the one after. While it turns each away before that, the message waits for
  it, or for the operator. Today's answers already say whose they are, and no field was added. A 307, a 308, any other
  4xx, a `violation` and a 503 `refused` prove that this one try is not taken. Another 3xx does not: a receiver may
  answer 303 to a request that it took. If every try so far has such a proof, or never left (its connection was not
  made, as `fetch` reports it), nothing is on its way, and the message may be settled, as lost where it was not turned
  away by the protocol. Otherwise only the first kind of answer ends it.
- *What the peer's next message says.* Every answer may be lost while the peer goes on: it takes a request Q, sends the
  reply, and what the component sends next waits behind Q. The runtime has settled Q by then (the lazy receipt, section
  3), and that is a proof for the sender too. A message is taken off the queue only when every explanation passed it
  before the peer sent; the peer's real run is one of them (I6); and a run passes a message by taking it, by turning it
  away, or by giving it up. The sender has not given Q up. That the peer turned Q away is not inferred either: it
  leaves the peer in its state, so the run that has not passed Q yet sends the same reply, and Q stays in flight. (On a
  queue in order a run that turned Q away could show itself only by a later message that the peer took, and the sender
  hands none over before Q ends. With `order none` or a `reorder` budget not even that one would show it, since a run
  may take it before Q.) So the peer took Q, and has its id on record: each other try is a copy, as after a 2xx. This
  needs no more of the contract: with a `dup` or a `reorder` budget, `order none` or `key exchange` the runtime infers
  less, never wrongly, and with `loss` the run that gives Q up is not the real one. So the sender ends Q as taken, and
  tells the host nothing. It does so at once if Q is between two tries, whether a message waits behind Q or not, since
  `idle` waits for Q too: the runtime tells the adapter of each message that it takes off (`runtime/left.ts`,
  internal), by the peer's message, a contract timeout or `settle` (which may come before the message is handed over:
  the host's code runs while its step hands over an earlier one). That a message is not in flight is no reason by
  itself: a host may take its instance out (`importInstance` of `null`) or put another state in its place, which says
  nothing of what the peer has, so the message is sent on, before those behind it on its queue. This goes on by the
  point above, until its peer answers, no try can still be taken and it is given up, or the operator says what became
  of it, also when the instance never comes back: its contract timeouts do not fire meanwhile. A state that the host
  puts in place tells the adapter what it has in flight, and what was said before of those messages holds no more,
  until a state without them is put in place: one that a timeout had discarded, and that an older state brings back
  before its send ended, is sent on, also when that state is taken out later, and ends when the newer state comes back,
  so that the next question is not behind it. All this is said of one entity: a state that the host gives another one
  too has the same ids, and what comes of them there ends nothing here. A try that waits for its answer gets
  `retryDelay` more, and is then ended by its signal: a peer that sends its reply and answers after it keeps its
  connection, and one that never answers holds the queue no longer. The cut is harmless: the peer has taken Q already,
  and a request whose body did not come whole is taken by no VIZ receiver. It rests on E1, and is not used against what
  the sender knows: a message of which no try can have come (none was made, or each was answered as not taken) is sent
  on, whatever the peer's message says. Nor is it used for a copy that a `dedup` replay sends, which no explanation
  holds: it waits for its answer, and the messages after it on its queue wait behind it for as long as its answers are
  lost. The copy has the id of the original on the wire, but one of its own in the runtime (its `ref`), so the original
  does not wait for it. On a port with a contract timeout a message that is no longer in flight may be one that the
  timeout discarded: then it is not sent again either, by the point below. There a pause ends at once too, but a try
  that waits for its answer goes on to it, or to `timeout`, whatever took the message off, since the peer may still
  take one that was discarded: the bound of `retryDelay` does not hold on such a port, and what waits behind the
  message, and `idle`, wait for that try.
- *What the host says itself.* `settle` called by the host is no inference from the peer's messages: it is the
  operator's word, as `settleMessage` is, and the adapter can check neither. So it counts whatever the sender knows of
  its tries, on every port, and for a replay's copy: a message settled is sent no more, and a try of it that waits for
  its answer is ended at once. (To send on what the host called lost would bring the peer a message that the host may
  have made up for already.) Said as taken, it covers those before it on a queue in order, which the runtime settles
  with it (with a `loss` budget one of those may have been lost, and nobody is told); said as lost, it covers that
  message alone. A state put in place that has the message in flight again suspends the word, as it does the others.
  The rule above, that the queue goes on only once no try can be taken, then rests on the host: a try that went out may
  still come, after the messages behind it, and without a `loss` budget the peer may have rejected one of those, which
  is then lost with nothing told. When a state suspends the word, and the message is taken off again for another
  reason, that reason counts, with its own rules, and the word is over.
- *What is assumed* (of E2): that nothing on the way answers 2xx by itself, nor a 307, a 308 or a 4xx to a request it
  passed on; that the words of this wire (`rejected`, `refused`, `violation`, `deferred`, the codes) are the
  receiver's, whoever gives them; that the record of an id outlives the requests that carry it; that a peer whose URL
  the host changes is the same receiver, with that record: `peers` is read at each try, and an earlier one may still be
  taken at the old address; and that one call of `fetch` sends the request at most once, as Node's own does with a
  POST. A host that puts a `fetch` or a dispatcher that tries again in its place breaks this: the last answer, or a
  connection that was not made, then says nothing of the requests before it.
- *Where "never left" comes from.* Node's `fetch` tells each connection that it could not make on a diagnostics channel
  (`undici:client:connectError`), with the error that it then throws. A Node that does not tell it there is safe, but
  slower to give up: such a try counts as one that may be taken, so `attempts` ends no message of a peer that is down,
  and the message waits for the peer or the operator. test/http-sender.ts checks the channel first, and fails by name
  on such a Node.
- *What it costs.* The queue waits while the peer is down; the waits double up to 128 times `retryDelay`; the host is
  told, and may settle the message (`settleMessage`), as `settleUnit` does for `serveDurable`. `attempts` ends a
  message only when nothing of it is on its way. A deferral, which has no bound, is told to the host at the same pace.
  A `loss` budget gives the sender nothing here: with it a message could be given up at the cost of itself and of the
  receipts of the port, and only the operator may decide that.
- *What a contract timeout discarded* is not sent again, since E2 lets it arrive at any time or never: a peer that is
  down for many conversations leaves nothing behind.
- *What is left.* A sender outside VIZ, or an older one, that gives a message up on a port without a budget: (b) and (c)
  are the solutions for it.

The checks: test/http-sender.ts, with a mutation for each point. The solutions, compared:

- (a) *The sender does not go on* past a message while one of its tries may still arrive. What may it rely on? On an
  answer of the receiver to a try with that id (it was taken, refused, or answered from its record: a later copy then
  gets the same answer, on a port that keeps ids); or on a failure before any byte of the request left (no connection
  was made). A time that ran out, a connection that broke, and a 502 or 504 of something in between prove nothing, and
  a longest time that a request can be on its way is an assumption and no proof. So the sender tries until it is
  answered, as `serveDurable` does. Nor is every answer the receiver's. `serveHttp` settled a message as taken on any
  answer below 500, whoever sent it: a 429 of something in between, to the second try, settled the message while the
  first try was still on its way, and what followed was as above, with no message given up and no notice. So (a) has to
  take as proof only the answer that the receiver recorded for that id. A 401, 403, 413 or 429 is no such record, also
  when the receiver itself sends it: an old try may be taken after it. *Guarantees:* E2 holds of the adapter, so
  everything proved here holds with no budget. It is the only one of these that gives that. *Costs:* while the receiver
  is down the queue of that conversation waits, without an end, where it went on with a message missing. *Others:* it
  needs nothing of an older peer or of a client that is not VIZ, and does not help against one that gives up.
- (b) *The receiver refuses what is older than a message it took* from the same sender in the same conversation. A
  message carries its number in its queue and the sender's run, or the id of the one before it, and the receiver keeps
  the last one. *Guarantees:* no message is taken after a later one, so also what a contract timeout discarded shows
  itself (L0-F17, L0-F18), and most receipts are inferred again. *Not closed:* a message that was given up and comes
  before any later one, which was settled as lost and is taken; and the loss itself, which the receiver now sees as a
  gap. *Costs:* a field on the wire; a number stored for each queue of the sender; and at the receiver one for each
  key, kept after its conversation closed, for as long as an old message can come, which nothing bounds (as (a) of
  L0-F15). *Others:* an older receiver ignores the field, and nothing is gained; a message without it, from an older
  sender, a client that is not VIZ or a broker, must be read as in (c).
- (c) *The reading alone,* which is what a port with a budget has now. For a port without one it would count every
  message of a peer as one that may be given up. *Guarantees:* nothing is settled that was not taken, whoever the
  sender is. *Not closed:* the message that was lost is lost, and the conversation may be stuck for it. *Costs:*
  receipts. On the walks above, on a port without a budget, 204 are implied where 991 are now; the room is still that
  of `fol`, and none waited. *Others:* it asks nothing of anyone.

(a) and (c) are not two ways to one end: (a) makes the sender keep E2, and (c) protects a receiver from one that does
not. (b) gives back the receipts that (c) costs, between two ends that both have it.

### L0-F20. A broker that delivers again after a timeout of the component

**What.** A contract timeout of the component ends the side of its peer (L0-F17). For a broker the side also held the
mark of the message that it may deliver again, and that went too. If the handler opens the conversation again, the new
side names no message, and the rule for a redelivery took a missing mark to mean that there is none.

**Reproduction.** With `redeliver`, and proved by `viz check`: S0 ! X -> S0, S0 ? A -> S1, S1 ! Ack -> S2, S2 ? B ->
S3, S3 ! Y -> S6, S6 ? B -> S6, S2 after 5ms ? Late -> E, S1 ! Y -> S4, S4 ? B -> S5, S5 ? B -> S5. The component
takes A and sends `Ack`; its timeout fires, and the handler opens again with X. The broker, which has not got the
`Ack` and is still in S1, delivers A again, and the component answers with Y. Then the old `Ack` reaches the broker,
and in S2 it sends B. The runtime had left out the broker that was in S1 when it delivered A again: only one that sent
A from S0 was left, and that one sends B only once it took Y. So Y was settled, and the durable runtime did not hand
it again. The correction of L0-F17 made it so; before, the side went on with its mark.

**Consequence.** As in L0-F14.

**Fixed** (section 3, "A broker's redelivery" and "From the nodes to the first message of a side"). The rule now comes
from a definition of what a broker does. (Since rule 9 of section 3 the start of a new side also has the places of a
broker that starts again and is told all that the timeout discarded, which are often the same; the rule does not lean
on that. A side stored by an earlier version may lack both, and is widened as it is read.) The definition is played by
test/peer-worlds.ts on ten kinds of port of a broker: alone, without ids, with a dead letter, with `dedup`, as a log
that is read again (with `dedup`), by the instance, and with each budget. The enumeration found one more fault of the
same kind, older than L0-F17: a redelivery that the broker's own timeout discarded, or that was given up or overtaken,
came after a later message, and was taken for a new send of the broker's present state. S0 ? A -> S1, S0 ? B -> S1, S1 !
Ack -> S2, S2 ? A -> S1, S2 ? B -> S2, with a timeout of the broker in S2: B, and B again; `Ack` is taken, the timeout
fires; A; a second `Ack`; then the old B comes, and the second `Ack` was settled, which the broker had not taken.

### L0-F21. A broker that repeats an older message, on a port without `dedup` (open)

**What.** `redeliver` repeats one message of a conversation: the model the one that the component took last, and the
runtime that one or the one that the broker sent last (section 3, "A broker's redelivery"). docs/spec.md gives the same
declaration to a partitioned log, whose reader goes back to the last committed offset. Then every message after that
offset comes again, so where a key has several messages without their `Ack`, an older one than the last does too. The
runtime reads it as a new send.

**Reproduction.** S0 ? P -> S1, S1 ? Q -> S1, S1 ! Ack -> S0. P comes and is taken, P comes again and is rejected, and Q
is taken. The broker delivers P once more, and the component sends `Ack`. The P that comes then is taken for a send from
S0, where only a broker that took the `Ack` is: the `Ack` is settled, and the broker has not got it. By L3 of f9-redelivery-proof.md, 9.4, the next message of the key can settle it too,
with no message that comes again (the first trace of L0-F25, on a port without `dedup`). On random walks in
which a broker repeats any message without its `Ack`, 40 of 3,575 end so, and none where it repeats the last one sent or
the last one taken, nor any with `dedup`.

**Consequence.** As in L0-F14, for a broker that the declaration does not describe. No broker of the definition does it.

**Where it does not come.** Where a component sends the `Ack` of each message of a key before it takes the next one, as
the contract `Deliver` asks, and on a port with `dedup` (a log that is read again is one of the kinds of port of
test/peer-worlds.ts, with contracts and mutations for this; L0-F25).

**Solutions.** None is chosen here.

- (a) *The author declares `dedup`.* It is so today, and needs nothing. The port then keeps ids and records.
- (b) *The runtime keeps the ids of the messages without their `Ack`* on a port with `redeliver`, and reads a message
  with one of them as a redelivery. *Costs:* a list in the stored form, for each conversation, which nothing but the
  contract bounds; past a bound every message would have to be read so.
- (c) *Every message on such a port may be a redelivery.* It is right, and nothing is stored. *Costs:* no message of a
  broker implies a receipt any more: a new Job does not settle the `Ack` of the one before.

### L0-F25. A log that is read again, on a port with `dedup` (closed)

**What.** On such a port the next message of a key took the `Ack` of the one before off the queue, though the broker had not
passed it. The rule is the second row of L3 (f9-redelivery-proof.md, 9.4): a broker sends the next message of a key once it took the first
`Ack` of the one before. That holds for a broker that has one message of a key at a time. A log holds several, and sends the next one
before it has that `Ack`. Section 3 alone does not lose the place there; the row was added to it with the ledger of the broker.

**Reproduction.** S0 ? A -> S1, S1 ! Ack -> S2, with a timeout of the broker in S1: A comes and is taken, the timeout fires, the broker sends
a new A, the component sends `Ack`, and the new A is taken. The `Ack` was settled then. No message has to come again, and no timeout is needed: S0 ? A -> S2, S0 ! X -> S1,
S1 ? A -> S2, S2 ! Ack -> S1, S2 ! X -> S1, where the broker goes on by an X. Eight contracts by chance showed it first
(`--seed` 70042, 70064, 70066, 70173, 70228, 70260, 80092 and 80129 of test/peer-worlds.ts, on "a log read again, dedup").

**Consequence.** As in L0-F21: a receipt that is not so. In durable mode the `Ack` was not handed again when an attempt of it had no word. The job did not run again: the ledger has its message as over, and answers `ignored` when it comes again.

**Fixed.** On a port with `dedup`, the one that docs/spec.md asks of such a log, the row takes nothing off the queue. The enumeration then showed three more faults of the peer's side for a log. In each the side had no place where the broker is, on which a later receipt can go wrong:

- *A message that the ledger answers `ignored`, `acknowledged`.* It did not move the broker in the side, as every message that is not taken does. But a log that has not got the `Ack` yet
  sends the message again, and moves by it: S0 ? A -> S1, S1 ! Ack -> S2, S2 ? A -> S1, with a timeout of each end in S2, where the timeout of the component took the first `Ack` off. On a port with `dedup` it now moves the side as a message answered from its record.
- *An `Ack` that the broker's state does not have.* The broker takes it and is then at its start (above). A broker that has one message of a key at a time is there in the component's own run too. A log may have moved
  by the `Ack` of an older message first: S0 ? A -> S1, S0 ? B -> S1, S1 ! Ack -> S2, S2 ? B -> S1, with a timeout of the component in S2. On a port with `dedup` the side now has the start after such an `Ack`.
- *A message that was turned away, and comes again after another one.* No record names it, so it was read as a new send of the broker's state: S0 ! Ack -> S0, S0 ? A -> S1, S0 ? B -> S2, S2 ! Ack -> S1. On a port with `dedup` each configuration
  from before a message is now kept, whichever message it is.

By the last of these no message of the peer settles anything on a port with `redeliver` and `dedup`: a configuration that passed nothing stays, so only the transport does. That is right by its form for any log. *Costs:* the runtime cannot tell a log from another
broker, so each such port has no lazy receipts. Its messages are in flight until the transport has their word, and in durable mode an answer of the key is handed once the one before it has its word. The room of the queue is as before, in order and out of order: what a message shows is counted, though nothing of it is settled (f9-redelivery-proof.md, 9.4, "The room"),
and in durable mode a message that is answered `ignored` commits where the side changes. A broker that takes a message and never says so holds the later answers of that key: before, its next message freed them. Its transport sends that message again without end, and the
operator's `settle` ends it. Each of the four faults has a written contract in test/peer-worlds.ts, and a mutation that brings it back.

### L0-F26. A log, whose next message comes before the `Ack` of the last (open)

**What.** L0-F25 is of what is taken for received. Three more rows of 9.4 (f9-redelivery-proof.md) rest on a broker that has one message of a key at a
time, and are not so for a log, which holds several:

- *The breach `message_replaced`.* A job is taken, the next one of its key comes before the first has its `Ack`, and the breach is told of a log that did
  nothing wrong, with `dedup` and without. The later `Ack` names the last delivery of its own job. With `dedup` nothing else goes wrong: a job that comes again is answered from its record while that is there, and does not run twice (f9-redelivery-proof.md, 9.6). Without it the job
  runs again, as such a port allows, and a log that sends both again before each `Ack` can keep the second one waiting. (With `dedup`, an `Ack` that the component made in a later step is in the record too, and is sent again when the job comes again: rule 12 of f9-redelivery-proof.md.)
- *An inferred dead letter, on a port with `dead_letter` and `dedup`.* The first job had its last delivery and is still worked on, the next one comes, and the
  event `p~DeadLetter` is made of the first, whose `Ack` is sent later. docs/spec.md has no `dead_letter` for a log, but nothing refuses the pair.
- *The room* (`shownPast`). The next message counts the `Ack` of the one before as passed, and a message that comes again all that was on its way, which a log need not have. It affects the room of the queue only: a step can be taken with more on its way than
  `queue`, and nothing is settled by it.

**Solutions.** None is chosen here; each changes what a user sees, so it is the owner's.

- (a) *The port says that its broker is a log.* Then neither is told or made there, and a log with `dead_letter` is a type error. *Costs:* a word in the language.
- (b) *On a port with `dedup` the first is a notice, and nothing is inferred.* *Costs:* a broker with one message of a key at a time, and `dedup`, says less.

### L0-F22. A late copy of a rejected message, once its answer has left the index (closed)

**What.** A message that its receiver answered and did not take, one rejected or, in a unit, an opening past `max`, is
settled by its sender. Only the response index of the receiver then knew its id: on a `provides` port without `dedup`
the ids kept were those of messages taken, and no fence was raised. So once the answer had left the index, a copy of the
message that came late was a new message.

**Reproductions.** On I ? Open -> B, B ? Close -> I, with `horizon: 1`. A store hands `Close`, which is rejected in I
and settled. Another client's `Open` takes the only place of the index. Then a copy of the same `Close` comes late, and
was received with no breach reported, whether it is

- (i) of an earlier run of the store: run 1 handed it, then run 2 did, and run 2 had the answer; or
- (ii) of the same run: its first try was delayed on the way, and its second had the answer. Here the generation is the
  same, so no fence tells the two apart.

It is so for a message alone and in a unit. A `dedup` port, and one that the component requires, keep the id of a
message that the protocol rejects, and refused the copy (Q10); but neither has the id of a value outside its window
(L0-F8), nor of an opening past `max`.

**Consequence.** A message whose sender was told that it was not taken is taken, with no breach. It also made two proofs
false: G5 (a) of durable-op6.md, by which the receiver of a hand-off that lifts a hold has raised its fence, and
durable-proof.md 4.7, by which a VIZ receiver runs no copy of a unit that it answered.

**The rule, now.**

1. *The fence (i).* The commit that answers a message raises the fence of its sender's store, a rejection's too (R3). A
   retry answered from the index does it by an observation commit before its answer. The rule before, that only a
   message taken has the fencing effects of its sender, was made when a rejection was answered 409 and settled as lost,
   so it lifted no hold; since L0-F16 its answer settles the unit. What it kept is kept: a request that is refused
   changes nothing. A request of a lower run is now refused after a rejection as after a message taken, and nothing is
   lost by it, since that run is over (R5). The echo of a rejected request lifts no hold, as before: G5 (b) does not
   need it.
   *Cost:* no write for a rejection, which has a commit of its own; one for a retry of it, once for each later
   generation of the store.
2. *The answer (ii).* The receiver keeps the id of each message that it answered and did not take, on every port, with
   its conversation, what it answered (rejected or refused past `max`), the reason, and the state that the message met.
   When every message of a request is on that list, and no entry of the index answers it, the request gets that answer
   again, as one that the index answers does: no step, `Idempotent-Replayed: true`, no breach, and the fence of its
   sender raised first by an observation commit where it is lower. The breaches that the first step found are not said
   again.
   - *It is the truth, and the sender may settle by it.* A message is on the list by the last one with its id in its
     conversation, and one that was taken is not while its id is kept: a message taken takes its id off the list, and a
     copy of one taken, which only a request that is no retry can have rejected (a host's own call, or a client's on a
     port that the component requires), does not get on it. (Once the
     id of the one taken has left the ids kept, its copy is a new message, and is on the list if it is rejected.) A
     sender in VIZ gives each message an id of its own, and its requests are answered from what is on record before
     anything is run. So no attempt of such a unit was taken, and none that comes later is run: the answer it gets is
     the one that it lost (Lemma U of durable-proof.md: a unit handed by an earlier run too). The fence is raised in a
     commit before the answer, so G5 (a) has its premise.
   - *The same id for another message.* A client may give one id in two conversations: docs/spec.md takes an id with its
     conversation. The list does so too: what was turned away in one says nothing of a message in another, which is run
     (or is Q10's finding where its id is among the ids taken, or among those that the 0.1 instance keeps, which have no
     conversation: as before). Within a conversation, an adapter that gives a hash of each message's content
     (item9-proof.md 3.11) has it on the list too, and a request with the id and another content, or in another
     conversation, is refused (`IdReuse`), as while the first is in the index. Without one, the content is not compared,
     here or in the index: the id asks what became of the first message. What stands for the conversation, and for the
     content, is 128 bits of their SHA-256: the key may be personal data, and is not kept for this. If two requests with
     one id had one hash, the second would get the answer of the first and would not be run. By chance that is once in
     2^128 for a pair, and a client that looks for a pair can only do it to its own ids.
   - *What is not answered so* is Q10's finding, as for a message that was taken, and is not run: a unit of which one
     message is on the list and another was taken, or is not on record. A sender in VIZ hands a unit again as it was, or
     what a lazy receipt left of it, and all of it was answered in one commit; so of a unit none of whose messages was
     taken it can meet that only once the oldest of them have left the list by its bound.
   - *What never gets on the list*: a message whose step was refused for a violation or threw, or that was deferred.
     None of these is answered by a commit, so the message is run when it comes again.
   - *They are no copies.* The list is apart from the ids taken, so Theorem 1' counts nothing for them, in a unit too:
     what was not taken has no copy (durable-proof.md 4.7). An id whose message is taken after all (a host's own call
     that is no retry) leaves the list.
   - *The callers' ids* (item9-proof.md 3.11) come with the hash of the content, which holds the caller. A caller is not
     answered from what has no such hash, nor a request without one from what has it: that is Q10's finding.
   - *The bound* is `idHorizon`, for each port of each instance, as for the ids taken: the oldest leave first. On a port
     with retention by age there is no count: an id leaves with its commit's entry, as those taken do (durable-proof.md
     3.2). Past the bound a copy is a new message, as one of a message taken is.
   - *The stored form* has one more optional member (`turned`, in the monitors), absent where nothing was turned away,
     so such an instance is stored as before. The payload is written whole at each commit, so a message is one text
     there, as an id taken is: a digit for the reason, the hash where there is something to tell, the state, the id. A
     commit with a full list costs about what one with a full list of ids taken does. An instance stored without it is
     served as before: a late copy of a message that was turned away before then is run, if its answer has left the
     index, or is Q10's finding where the 0.1 instance has its id. No released version has the durable runtime without
     it, so nothing names it as needed (item9-proof.md 3.14). A development version from before it keeps the member as
     it finds it, adds nothing to it and does not read it. So where the two write in turn, a copy is answered if this
     version runs then, and it was this version that turned the message away; and on a port with retention by age, an id
     whose entry the older one dropped is taken for one that a run without the option left, so it holds a place of the
     port for one more expiry (a new message may be deferred for as long, and none is lost).
   - *Who has the list.* It is of the instance, by its name in the store. A conversation opened again under the same key
     begins with ids of its own, and a late message of the one before has the answer it had.
   - *An honest client* that sends a rejected request again on purpose, with the same id, has the first answer while its
     id is kept. docs/spec.md says that a new attempt has a new id. A broker that delivers a rejected message again has
     the first answer too.

**The fence of made-up stores.** `fence` has one number for each store whose message a commit answered, and a rejected
message is enough. With `peerAuth` keys there is at most one for each store that was ever configured as a peer. Under
`"none"` a client may make up store ids, and each of its requests that is answered adds one, for good: that is not
bounded, and was not when only a message taken added one. No bound by count is right: a number that leaves lets a late
request of an earlier run be taken, and the one made up last would push out a real one. It is one more thing that
`"none"` leaves to the network it is used on (durable-op6.md 11).

**Rejected, too:** to keep only the ids, and to report a late copy of one as Q10's finding. It is safe, but a sender in
VIZ takes that answer as an outcome unknown. If the one answer that rejected its unit was lost, and others' requests
moved the commit out of the index before it asked again, its queue waited for the operator, though its receiver knew
what had become of the unit.

**Rejected:** to keep a rejection's entry in the index until the fence of its store is past its generation. The
entries have no bound, and it leaves G5 (a) false.

**Tests.** `test/durable-runtime.ts`, on the reference store and on the engine: in gate `r3` the two cases, for a
message alone and in a unit, with the receiver started again between or not, on each kind of port, a window, `max` and a
closed exchange among them; units in part on the list; the bound; a store without the list; receivers of random
requests, restarts and lost acknowledgements; and over HTTP a unit whose one answer is lost. In gate `retention` the ids
that leave by age; in gate `unit` every sequence of at most four messages as one unit and one by one, the list stored
among what is compared. A mutation for each rule.

### L0-F23. A queue out of order gives no room for what the peer has shown that it took (closed out of order, open with `dup`)

**What.** `peerPassed` read `fol` alone. A port whose queue may be reordered, or with a `dup` budget, has none, so each
message in flight counted against `queue` until it settled, or until every configuration had passed that very message.
And `cfg` had more explanations than the peer has ways: what the peer sent and the runtime had not taken was in `u` any
number of times, so one message of a kind that came late explained every later one of the kind.

**Reproduction.** I ? M -> W, W ! A -> I with `order none` and `queue 1`: a program that `viz check` proves. The peer
sends M, takes A, and sends M again before A is settled. The second M is refused, `violation queue_full`, in memory,
over `serveHttp` and over `serveDurable`. Between two VIZ services whose answers come 40 ms late, 12 rounds had 36 such refusals, each made good by a
retry; with answers 1 s late the exchange stopped at its second round. The same port in order plays every round. The same comes of
two messages in one step, of a timer, and at the `requires` end.

**What the runtime does now.** Lemma G (section 6.4b). (a) The room is read from `cfg` where there is no `fol`. (b) `u`
has a count of each kind, not only one or any number. (c) Out of order the side has no log, and `f` counts what the peer
may still take: the runtime had kept the last 8 messages, so nine replies in one step were refused as before. (d) A peer
that starts again has nothing in `u` where nothing of it can have been given up. (e) A client's retry that has only a `Message-Id` is
answered with the first response by `serveHttp`: it would otherwise be a second message, which says that the client went on.

**After review 215.** (f) The points of a start at one state are not joined out of order (section 3): the plainest keyed contract of questions and
answers that the peer may end was refused at its second question. (g) What the peer may send again and again is counted at once: with a
`queue` of 1,000 one delivery had taken seconds. (h) Under a `Message-Id` alone the response to a message that was not taken is not kept.

**What is left (open).** The three classes of section 6.4b: explanations with more than `queue` messages of the peer on
their way, out of order; every port with a `dup` budget; and a keyed conversation, out of order, where the contract lets messages of
an earlier one still be on their way. That section has the design that would close them.

**Checks.** `roomShown`, `roomStarts`, `roomWork` (a count of the work, with a `queue` of 100 and of 1,000), `sentAgain` and `sentEarly` in `test/durable-l0.ts` (`--findings`, `--mutations`); the rounds of two services,
in memory, durable and over HTTP with late answers, and a restart between a hand-off and its settlement in `test/two-services.ts`; the worlds
with a small queue in `test/peer-worlds.ts`, where a step is taken only with fewer than `queue` messages that the peer has not
taken (on a broker's port, less those that a message sent again shows as passed: f9-redelivery-proof.md 9.4, "The room"), by enumeration and by walks through larger contracts.

### L0-F24. A reply that was turned away does not get its answer again (open)

**What.** The receiver keeps what became of a message that it turned away, on every port (L0-F22, rule 2). A request that is marked
as a retry gets that answer again: a unit, and over HTTP a request with an id on a `provides` port. On a port that the component
requires the adapter marks none (Q8: a copy of a reply is discarded by the step). So a sender that
lost the 409 of its reply, for an instant or a timeline value outside its window or for the protocol, and sends it again alone with
the same id, gets 200
`discarded`, with the breach "a copy ... beyond the port's dup budget" where the port declares no `dup`. It is not told that
the reply was rejected.

**Consequence.** No step differs from the model's, and nothing is taken that should not be. The sender can take the 200 for
"it was taken before", and the host is told of a breach for an honest retry.

**Solution (not built).** A request on such a port whose ids are all on the list of rule 2 gets the answer of the list, before the
step: 409 `rejected` with its reason and `Idempotent-Replayed: true`. It must ask that list alone. To mark the request as a retry
is not enough: a copy of a reply that was *taken* would then be answered from the response index too, and Theorem 1' counts it as a
copy.

**What it costs.**
- `serveDurable`: a condition where `turnedBefore` is asked, one look at a list of at most `idHorizon` ids for each reply with an
  id, no change of the stored form (the list is there), and no write but the one that raises a fence.
- durable-proof.md 4.7: that such a request is no copy and spends no `dup`, as said there for a `provides` port. The expectations of gate
  `r3` for `requires` ports change, with a mutation for "the list alone".
- `serveHttp` and the runtime in memory have no such list: there it is a new record with a bound for each port, and a new stand
  beside the ids that the instance keeps. Without it the two adapters answer that retry differently.

### L0-F15. Two loops of a contract, once the two ends part: both directions of one key grow, and then wait (open)

**What.** The two services on a contract can come to be in different places of it, and each goes on in its own model
with nothing that shows it. If the contract has two loops, one in which the component sends more than the other end
takes and one the other way round, each end can be in the loop in which it sends more. Then the messages that have not
come grow in both directions, and past the bound of rule 3 each end holds back the other's.

**How they part.** Two ways are played, each with both ends proved by `viz check`, and each after one event.

1. *A contract timeout, and the end that timed out opens the key again.* `queue 2`, `max 1`: I ! H -> T, T after 5ms ?
   Late -> E; I ! P -> U1, U1 ! P -> U2, U2 ? R -> U0, U0 ! P -> U1; T ! P -> V0, V0 ? R -> V1, V1 ? R -> V2, V2 ! P ->
   V0. The server sends H, the timeout fires there, and it opens again with two P. The client, which has H and no
   timeout, is in T and takes the first P as that loop's. From then on the server answers each R with two P, and the
   client each P with two R.
2. *A contract timeout, and a late message of the other end opens the key again.* `queue 2`, `max 1`: I ! H -> T, T
   after 5ms ? Late -> E, T ? Q -> T1, T1 ? Q -> T2, T2 ! R -> T; I ? Q -> S0, S0 ! R -> S1, S1 ! R -> S2, S2 ? Q -> S0.
   The server's component opens each key once. The timeout fires there with the client's two Q on their way, and the
   first of them opens the key at the server again. The client is in the first loop, the server in the second.

Each then ends with more than `C` messages in flight at both ends (67 or 68, where the bound is 66), and neither takes
the other's next one.

A unit that is refused whole, for another message in it, was a third way, inside one conversation and with no timeout
at all: it moved its sender and not its receiver. That was found from this argument, and then played: L0-F16, which is
fixed.

*An opening refused at `max` and a date outside its window are no such way.* The end that turns the message away has the
case in its own model: there the peer moves with its send, and the component does not. For the opening one thing
differs: the model forgets the refused conversation once nothing of it is on its way (`tidy`), and its peer starts
again, which the real one does not. But what the real peer sends next on the key it could have sent before the opening
came, since the component sends it nothing on a conversation that it does not have. So with `queue` 2 or more, the run
in which each of these messages is sent while the one before it is still on its way is a run of that end's model, and
from the first message that this end takes it is the real one. Its model matches then, (iii) of lemma W holds for it,
and by (ii) neither end waits for ever. With `queue 1` a proved end never sends two messages of a key with none taken
between them, since the peer may hold the first. So each sends at most one more than it took, and nothing grows. ∎ A
pair that shows it, with I ! H -> U0, U0 ! P -> U1, U1 ! P -> U2, U2 ? R -> U0, U0 ! End -> E; I ! P -> V0, V0 ? R ->
V1, V1 ? R -> V2, V2 ! P -> V0 and `max 1`, where the client refuses H and the P after it opens: the runtime ends in the
wait, but `viz check` refuses the client with `queue_full`, with `queue 6` and with `queue 12`. So the author is told
before the program runs.

**Consequence.** Nothing is settled that was not taken, no step differs from the model's, and what is kept is bounded.
But the two queues of that key stop for good, as in L0-F12, and the conversation keeps its place in `max`. Each host has
a notice with the port and the count. Without the bound at one of the ends nothing would wait, and the queues would grow
for as long as the services run: the bound does not make the fault, it shows it.

**No change of the runtime alone closes it.** Take any runtime that keeps the wire and the contract as they are.

- *An end cannot know.* What each end sees, up to any point, is also what it sees when the two have not parted. Take the
  server of the first way. H settles, its timeout fires, it sends P, P, and the messages R come, each after some of its
  P have settled. A client that took no H from an earlier conversation, and is in the loop U, sends these R in this
  order when it has taken the P, and their settlements may come as late as they like (E2). The client of the first way
  sees H and then the P that a server in T sends. So no rule on what one end has seen can tell the two cases apart, and
  a rule that rejects, drops or closes in the one does it in the other, where the contract does not allow it.
- *Each way to go on is a fault.* In its loop an end answers one message with two, so each message that is taken adds
  one to those on their way, whatever the order. An end that goes on taking keeps ever more. One that keeps a bounded
  number stops taking at some point, and so does the other: that is the wait. One that settles a message as not taken,
  though its state takes it, has lost a message of an honest peer in the case that it cannot tell from this one.

So it takes something from outside: from the author, from the checker, or on the wire.

**Solutions.** (b) is built, as a warning; (c) is open. Each of the others changes something that is the owner's to
change.

- (a) *A key that is used once.* It is not enough that the component opens each key once: that is the second way above,
  where the other end's late message opens the key. The rule has to be the runtime's, at the end that timed out: it
  remembers the key, counts its own openings as a use of it, and rejects a late message on it. So each end keeps a
  record of every such key for as long as a message of it can be late, which nothing bounds. The end left behind is not
  told, and waits, as under (c). `key fresh` says of a key that it is used once, today in contracts with request clauses
  alone; it could be allowed in the others. As a rule that the author chooses, it changes no program that exists; as a
  rule that the checker asks of a contract with a timeout, it changes verdicts.
- (b) *The checker finds the pair of loops.* The two ends that parted are a finite product of the contract with itself,
  and a cycle in it that grows in both directions is found from the contract alone. (Built: "The warning of the
  checker", below.) The product has to begin at each way
  to part: a timeout at one end, with the messages of either direction that are still on their way, among them *a late
  message that opens the key again*. It could be a warning, which changes
  no verdict, or an error, which does. A warning is of use with any of the others.
- (c) *A name of the conversation on the wire*, sent with each message between two VIZ services: the end that gets a
  message then sees that it belongs to a conversation that has ended, and rejects it. Below.
- (d) *The model has the timeout at the peer.* The checker then explores the two ends that part, and a component that
  sends past `queue` there is found. It is the most exact, and it changes verdicts and state counts.

test/two-services.ts keeps the two reproductions, and fails when one no longer ends in this wait, so that its walk
joins the others then. It also fails if `viz check` does not warn of one.

#### The warning of the checker (solution (b))

`src/check/two-loops.ts` searches a contract for the wait, and `viz check` adds what it finds to `warnings`
(`warning.two_loops`). It reads the contract and whether the port has a `loss` budget, and nothing of the component.
No verdict, count, trace or exit code reads it.

**The ports.** The wait needs an end that holds its peer's message back, which is rule 3. So the warning is for a port
whose queue is kept in order and that has no `dup` budget, provided or required. The contract has to have a timeout,
so the port has conversations. It does not depend on `durable`: the runtime in memory has the same rule, and both
reproductions are played there. Not a port with a broker: a timeout does not part the broker from its component (it is
not told, and what it sends next follows its own ledger). With a `dup` budget, or out of order, no message waits by
rule 3, and the two ends can part all the same: what is then on its way grows, and nothing is said of it (open).

**The product.** A node is a pair of *ends* and the two words on their way. An end is

- its state `p` in the contract, or *closed*;
- its *view*: the pairs `(e, k)` such that, in some run of its own model with all that its component was told, the
  peer is in `e` and has not passed the last `k` messages of the component; and those messages.

The moves are: an end *sends* `m`, if `p` has it and `k < queue` in its whole view; an end *has* the next message,
which moves `p` or is turned away; and a contract timeout fires at one end, which is then closed with the view
`{(initial, 0)}`, and what it sent is discarded. An end that takes a message keeps the `(e, k)` from which the peer
can have sent it. The view also has what the component is not told of: a message that `p` turns away, an opening
refused at `max` at the end that requires the port (with keys: another key can have the place; the end that provides
can have an instance for each key, which refuses none), and, where there is a `loss` budget, any message that is lost
on its way, of the component or of its peer: the peer has then moved on, and the component is told nothing.

*The view is that of the model.* The model's peer can send early what the component takes late. Its send needs only
its own state, and changes nothing that the component sees before the take. So the send can be made where the
component takes the message, and the queue toward the component is not needed in a view. The same holds for a message
that is not taken, of which nothing is told. *It can have more than the model:* once an end is closed and nothing is
on its way, the model's peer starts again (`tidy`). That peer is in the view: it is where the one is that passes each
message before it sends, which is always one of the view, and is at the start when the end closes. But the view keeps
also the peer that goes on from where it was. That only makes the end more careful.

*Lemma Y.* For each end, take the component that makes that end's moves of one run of the product, in their order, an
instance for each key where it provides the port, each send when another port tells it to, and that sends nothing more
once it is told of a message that is not the next one of the run.
*It is a component that `viz check` proves on this port.* It never sends outside the protocol, since `p` is the state
of its own side. Take any run of its model, up to a send. The component was told the same as in the product, so where
the peer is, is in the view, with the `k` that it has not passed. The product has the move only if `k < queue`, so
there is room. ∎ (On a port with keys it goes on with one key, and opens none beside another one.)

**Where it starts.** From the start, with every end closed and nothing on its way: so each way to come to a timeout,
at either end, with the messages of either direction on their way, is in it. The other end's stay, and may open the
key again: that is the second way of the finding. *What the timeout discarded and the other end has all the same, in
its order,* needs no move of its own. It is ahead of all that is sent later, so what the other end does up to there
depends on nothing that comes after the timeout, and can be done before it. The product has that run.

**What grows.** Let `s` and `t` be nodes after the timeout, `t` from `s` with no other timeout between, with the same
two ends, and with a longer word on its way in *both* directions. The moves between them are the two loops: each end
is back where it was, and sent more than the other had. This alone does not say that the moves can be made again,
since the words may not go on as each end needs them. So the search *plays* them. From `s` it makes the moves again
and again, each end in its own order and as far as it can, with rule 3: past `C = queue + max(queue, 64)` messages on
its way an end takes nothing more that its state takes. It gives a warning if both ends then stand still, each with
more than `C` on its way and with a next message that its state takes, that the peers of its model send (rule 3 is
asked only there; so this is read in what the runtime knows, which is told also of the messages turned away, and
without the peers that the view has too many), and in a state that has no timeout of its own.

*The play is not made word by word.* An end's moves depend on nothing of the other end but the words, and each end is
back after its loop. So three things decide it, and the first two do not depend on `C`:

- the word that an end has is, for ever, the one that it needs. Both go round, the first after what was on its way at
  `s`. Two words that go round with `p` and `q` letters and agree on `p + q` of them agree for ever (Fine and Wilf),
  so that many are compared;
- what an end's runtime knows, followed from turn to turn until it comes back. This gives each place of the loop where
  the end takes a message, and whether it can stay there: a peer of its model sends that message, and no timeout of
  its own ends the wait;
- *if the ends can stay at every such place, they come to stand, whatever `C` is.* Let the loops send `a0` and `a1`,
  and have `b0` and `b1`, with `a0 > b1` and `a1 > b0`. The two do not both come to a stop for want of a message,
  since the moves from `s` to `t` can be made again and leave both words longer. And they do not go on for ever: an
  end goes past a place where it takes a message only with at most `C` of its own on their way, so after `n0` and `n1`
  turns `b1 n1 ≥ a0 n0 - c` and `b0 n0 ≥ a1 n1 - c` for some `c` that does not grow, and so `a0 a1 ≤ b0 b1`, which is
  false. Where one stops past `C`, the other has messages, so it stops past `C` too. ∎ Where an end cannot stay at one
  of the places, it matters where the bound comes. Then the messages are counted without the words, and turns that
  would give the same answers again are counted all at once, so a long queue takes no longer.

**What is certain.** *If there is a warning, there are two components, each proved alone, and a run of the two on one
key that ends in the wait for ever, after the one timeout named.* The moves from the start to `s` and those of the
play are one run of the product, of finite length, so Lemma Y gives the components. At its end each end has more than
`C` messages in flight, of which none settles, since the other defers the first by rule 3. A deferral ends only by a
settlement or by a timeout of the end itself, and there is none. ∎ Neither the play nor the lemma asks how the search
found `s` and `t`, so what makes the search shorter, below, can only lose a warning.

**Why it ends, and what it costs.** The states and the views are finitely many, and a word has at most `2q+4` letters,
for a queue `q`. That alone would be too much for a check that every user runs, so:

- *Two kinds of contract are left out before the search,* since they have no wait after one timeout: one with an end
  that can wait nowhere (lemma T below), and one of at most 33 states with one proportion of messages each way
  (below).
- *Short queues in place of the real one.* A run of the product with a shorter queue is one with the real queue: a
  view does not depend on the queue, and an end that has room in the shorter one has room in the longer. The search
  takes the queue 1, then 2, then 3, and more only up to the most sends that the contract has in a row through
  different states, 8 at most. It stops before where no end lacked room. The play has the real `C`.
- *One order of the moves after the timeout.* The moves of the two ends depend on each other only by the words. So the
  end with the shorter word moves, and both may where the words are as long. The end that moves is never without a
  message, since the other's word is the longer or both are empty. For two loops that go on for ever it still comes to
  the same two ends again, with both words longer: the two words stay as long as each other but for a turn, and both
  grow.
- *One count for a service.* Each step of the search, each place that a peer of a view comes to, each message looked
  at there, each look back along a run and each move of a play is counted, for all the queues and all the contracts of
  the service together, and at 500,000 the search ends. A play ends at 5,000. This is a count and not a time, so a
  service always gets the same answer. An end whose view has more than 256 pairs is not followed.
- *The same to each contract.* The contracts are searched by turns: each gets the same part of the count, and what one
  leaves goes to those that are not yet at their end, again the same to each. So the answer on a contract does not
  depend on the order of the ports, on a name or on how many ports have the contract, which is searched once (once
  more, if only some of these ports have a `loss` budget). It does depend on how many other contracts of the service
  take a long search: with `n` of these, each has at least 1/`n` of the count. A usual contract leaves nearly all of
  its part.

A usual contract takes some 50,000 steps at most, about 10 ms, with a queue of 2 as with one of 20,000. The count is
reached by dense contracts, in 40 to 130 ms, with 4 messages or with 400, on one port or on 100.

**What it can say needlessly.** The warning is about the contract. The component that is checked may never be in one
of the two loops, or never close where the timeout does, or its peer may be a client that takes what comes (lemma W
(i)). The components of the lemma exist, and they may not be those of the author.

**What it can miss.** No warning is no proof that there is no wait. It does not look at:

- a run with two or more timeouts before the loops;
- a discarded message that comes after newer ones;
- what is past the bounds above: 500,000 steps for the contracts of a service, a view of 256 pairs, and loops that
  need more room than the search gives;
- two directions that grow one after the other, or in loops that never bring both ends back together;
- a component that a peer outside its model has already confused: a message that nobody in its view sends.

On random contracts it is compared with a judge that has no bounds on the views and looks for no loops, only for a run
to the wait with a small number in place of `C` (below). With one timeout, on 9,729 contracts, the same 81 have the
wait and the warning. The present search, with its short queues, its one order and its count, warns of the same 81,
and of 53 of 5,170 more, the same as the judge. Its count does lose waits: of ten more that an earlier search found
only after 6,000 nodes, among 91,352 contracts, it loses one, which takes a million steps.

**A contract that never has it.** *Let every loop of the contract, with a final state read as the initial one and the
timeouts left out, have the same proportion `ρ` of messages `!` to messages `?`, and let it have at most 33 states.
Then no wait follows one timeout between two proved ends.* Give a path the weight `#! - ρ #?`. A loop weighs 0, so a
path weighs at most `D = (n - 1) max(1, ρ)` either way, for `n` states. Let the end that provides time out (the other
case is the same with the signs turned). From there on it sends `a` and moves with `b` of the other's, and the other
end moves with `a'` of these and sends `b'`: `a - ρ b ≤ D` and `a' - ρ b' ≥ -D`. A message turned away is on its way
no more, and moves nobody. What the timeout discarded and the other end has all the same is taken as had before the
timeout, as above. By lemma W (iii) at most `queue` of the other's were on their way at the timeout. So for what is on
its way, `x ≤ a - a'` and `y ≤ queue + b' - b`, and `x + ρ y ≤ 2 D + ρ queue`. Were both more than `C ≥ queue + 64`,
then `64 (1 + ρ) < 2 (n - 1) max(1, ρ)`, and `n > 33`. (Where no loop has a `?`, take the proportion the other way
round.) ∎ The bound on the states is needed: with a queue of 9, a contract that is one loop of 216 moves, eight `!`
for each `?` in its first half and eight `?` for each `!` in the other, has one proportion, and two proved ends of it
wait for ever after one timeout. `viz check` proved both once, with a search of more than 300,000 states; the test
makes the run in the product, and plays it on the runtime. And the lemma is for one timeout: each can leave the other
end a few messages ahead, and these add up. With 30 states, eight `!` for each `?` in every loop and a queue of 12,
two proved ends wait for ever after 88 timeouts at one of them (in the test, proved and played).

**What the author can do.** The text gives one advice, the first of these three that is so for the contract.

*Lemma T. Let the initial state of the contract take no message of the peer of end `e`, and let each state that takes
one have a timeout of `e`. Then `e` never waits for ever,* after any number of timeouts. `e` holds back only a message
that its state takes. With no conversation, or back in the initial state, it takes none. In each other such state a
timeout of its own comes due, and what `e` has on its way is then discarded, so it is no more past the bound. ∎ So
where only `e` opens conversations, the text asks for a timeout at `e` in each state that takes a message and has
none, by name (`add_timeouts` in the code's values). An end that the peer opens can wait with no conversation, where
no timeout comes due: there a timeout in each of its states does not prevent the wait, and the text does not ask for
it.

*The same proportion* in every loop is given to another contract of at most 33 states. The text says that no such wait
then comes *after one timeout*, since after many it can, and gives the bound, since the changed contract has to keep
it.

Where neither can be given, the text says that the timeouts of the contract are what parts the two. The advice does
not promise that the changed contract is as useful to the author.

**The checks** (test/two-loops.ts). For each warning on a random contract two components are written from the run
found, keyed and with `key exchange`; `viz check` proves each of them, and the runtime in memory plays them to the
wait. The judge, written apart, keeps with each end every world of its model, with both queues, and tries every run
with a small bound in place of `C`: it finds the wait on each contract that is warned of, and on none of the others
that the test draws. No contract of `std`, of the examples and of the conformance cases is warned of. On random walks
of the product the view of each end is held against the worlds of its model: it has all of them, and what the runtime
is taken to know has nothing more. With a `loss` budget, on random contracts and on variants of one where a lost
message of the peer matters, each component is proved with the budget. The advice is followed, by a program that reads
it in the text, on each random contract that is warned of, and the proportion on each, given or not: there is no
warning after it, and after the timeouts the judge has no wait. The contracts
that are left out before the search get no warning from it either, the count of a play says the same as the proof that
needs none, and the steps are held to their bound, on usual and on dense contracts. The mutations undo one rule at a
time.

#### Solution (c) on paper: the conversation has a name on the wire

Nothing of this is built. It is for ports with conversations (keyed, by the instance, `key exchange`) between two VIZ
services, and the host turns it on for a port, at both ends.

**What is sent.** Every message of such a port carries the name of its sender's conversation, and two marks:

- `name`: drawn by the end that opens a conversation, unlike any other (the prefix of the runtime's run and a count, as
  the ids of messages and of exchanges are today). The end that takes an opening uses its name from then on. A count for
  each key would not do: it would have to be kept for every key ever used;
- `first`: the message opened the conversation at its sender;
- `over`, on a `first` message, only where the contract lets both ends open (its initial state sends and receives): the
  name of the last conversation of the key that the sender ended or refused, if it has one.

**What is stored**, in the same commit as the step: with each open conversation its name, a second name where two
openings crossed, and a mark `broken` (below); for each port the count of the names; and, only where both ends can open,
a record for each key of the last name that this end ended or refused, bounded as the ids seen are (`retention`). Where
one end opens, nothing is kept of a closed conversation.

**What an end does with a message of name `n`.** Let `d` be the conversation that it has open on the key.

1. `n` is `d`, by either name, and `d` is not broken: as today (the gate, the window, a copy).
2. It has none open. A `first` message whose name is not the recorded one: as an opening today. Any other: *ended*.
3. `d` is open with another name, or is broken. If the message is not `first`: *ended*. If it is `first`, both ends can
   open, and its `over` is not `d`: the two openings crossed. `n` becomes the second name of `d`, and the message goes
   to the gate, as today. If it is `first` otherwise: *behind*. Its sender ended `d`, and this end's component has not.
4. A message of `d` that its state takes and that is turned away all the same (for its date) makes `d` broken:
   what its sender sends next in `d` comes from a state that this end does not have.

*Ended* and *behind* are answers, not deferrals: `rejected`, 409, with a code of their own
(`runtime.conversation_ended`, `runtime.conversation_behind`), no event, no step, and the id is recorded as that of any
rejected message is. A copy of a message that was taken is told by its id before any of this, as today.

**What the sender does with that answer.** It settles the message as turned away, at once and with no more tries, and
tells the host (`onNotice`, with the port and never the key). It does not hand it again and does not tell the component.
The peer's side counts it as passed without a move. So rule 5 (b) gets one more case on such a port, which 6.7 shows is
not needed without names: the end now does turn away a message that its state takes.

**Why no message waits, is lost or is taken twice.**

- *Each message has an answer.* The rules above add no deferral, and are read before those that defer. The end that
  timed out answers a late message with *ended*; the end that was left behind answers a new opening with *behind*, and
  the rest of that conversation with *ended*, also once its own has closed, since these are not `first`.
- *Nothing is lost that the contract keeps.* What is turned away belongs to a conversation that one end has ended, and
  the contract already says of a timeout that what is still in flight on the conversation is discarded, and the peer is
  not told. The rest is a refused opening and what follows it. The sender's host is told of each.
- *Nothing is taken twice.* Names only turn messages away. A message is taken by its id, as today.

**Why the proofs of both ends stand.** Each end's theorem is about its own model, whose peer may do whatever the
contract allows, and may stop.

- *At the end that ended the conversation.* In its model the timeout discards both queues, and its peer starts from the
  initial state. A late message that is turned away with *ended* is one of those discarded. Today it is read as the
  opening of a new conversation, or as a message of one, which the model also has: so there is no new run, and there are
  fewer.
- *At the end left behind.* Its contract may have no timeout there, and docs/spec.md says of such an end that the
  timeout "is only the peer's freedom to stop sending, which the peer already has". Its run is the one in which the peer
  took all that it sent in `d`, and is silent from then on. It gets nothing more in `d`, so nothing contradicts that.
  The opening that it turns away is, in its run, not sent.
- *At the sender of what was turned away.* Its run is the one in which the peer took these messages and is silent in
  that conversation. Taking them only makes room, so no `queue_full` is hidden from the checker's verdict: a proved
  program has none in any run.
- *A broken conversation.* The end that turned the message away gets nothing more in `d`, and its peer is silent, as
  above. The other end goes on, and takes what it is sent.

So no verdict, state count or counterexample changes. What has to be written is lemma F with *ended* and *behind* as
cases of a message that is not taken (the peer is late with it, for ever), and lemma S without the moves that the names
exclude.

**Why it ends the wait.** Take two proved services with names on an exact port. The name is read before rules 3 and 4 of
section 6.7, so an end defers only a message of the conversation it has open, not broken, or an opening. For ever, each
would have to hold back the other's by rule 3, with more than `C` of its own messages in flight on the key that have no
answer (rule 4 is at one end, and ends by lemma W (i)). Let A's messages be such.

- While neither end has turned away a message of the conversation that its state takes, what each took was sent in it,
  in order, with nothing left out. So the two are in one place of the contract up to what is on its way, and (iii) of
  lemma W holds: with a take in A's model for each message that B took or answered, at most `queue` of A's have no
  answer, A being proved.
- If B turned one away, the conversation is broken at B, and B answers each later message of A in it at once: it defers
  none of them.
- If A turned one away, A takes nothing more in it. The run of its model in which the peer is silent from there on lets
  it send at most `queue` more. With those above that is at most `2 * queue`, which is not more than `C`.
- A new conversation of A with the last one still open at B is *behind*, and what follows it *ended*: answered at once.

So A's messages come to at most `C` without an answer, the answers come back (W1), and A takes B's next message. ∎ The
growth is gone for the same reason: a loop goes on only while both ends take in one conversation, and there the contract
has them in one place.

**What is left.**

- *The end left behind is not told.* No message waits, but its component goes on waiting for a peer that has stopped, as
  its model allows, and holds the key and a place in `max`. Until it ends that conversation, every opening of the other
  end on the key is *behind*. Today some of these are taken, because its state takes them by chance, which is what parts
  the two ends. The way out is the author's: a timeout at that end too, in each state in which it waits. The warning of
  (b) can name the states that have none.
- *Where both ends can open*, a record that `retention` dropped can no longer say that a conversation is over, and an
  opening that comes later than that is read as one that crossed. Then the ends can part again. A contract in which one
  end opens does not have this.
- *A peer without names* keeps L0-F15 as it is.
- *A port that is not exact* is never held by rule 3, so it has no such wait. The names turn away the same messages
  there, but the argument above is for a queue kept in order with no `loss` or `dup` budget. For the others it would
  have to be made: with `order none` an opening can come after a later one.

**Peers that do not send it, and frontends.** The option is off by default, and then nothing changes: no field is sent,
a name that comes is not read, and nothing is stored. With the option on, a message without a name is judged as today,
by the key and the state alone, whether the conversation has a name or not. So a frontend and a peer outside VIZ work as
before on the same port, and need no change. An answer to them has none of the new codes.

**Two versions.** The end that sends cannot find out by itself whether the other one reads names: the first message
would already need one. So the host says it at both ends, as it does for `peerAuth`. If only one end has the option, the
names it sends are not read, and what it gets has none: both ends then do as today. One case needs care: with `peerAuth`
keys the name has to be under the signature, or a party on the path could end a conversation, and a version from before
does not know the field, so it would answer 403. Turning the option on toward an older version is thus seen at once, and
nothing is lost by it (a 403 keeps the unit in flight). It is turned on once both ends have the version.

**Stores of before.** A conversation that is open when the option is turned on has no name, and keeps none until it
ends. A store of before is read as one in which no conversation has a name. An older version that is started on a newer
store does not write the new fields, so its conversations have no name from then on, which is today's behaviour; whether
it reads such a store or refuses it is to be decided with the format of the store, and tested.

**Brokers and other transports.** The name is a field of the outbound message and an option of `receive`, as the key is,
so a host that carries messages itself passes it on as one more property. A broker that delivers a message again
delivers the same name and id. A port with a broker can have a contract timeout too. The ends do not part by it: the broker is not told, it keeps the message, and what it sends next is that message again, or the next one of the key, by its own ledger (f9-redelivery-proof.md, sections 1 and 9.3). So a name must not turn such a redelivery away with
*ended*, though the component has left the conversation: on a port with `redeliver` the option has to leave the judgement to the ledger.
`key exchange` already has half of this: the end that opens names the exchange, and discards a reply with another name,
but the end that provides neither compares the name nor sends it back. With (c) it does both.

**The wire contract, the hash and the spec.** On HTTP one header, `Viz-Conversation`, with the name and the marks, in
the string that is signed; two codes; and no change for a request without it. The contract is unchanged, since a name is
not something that its author writes or a client relies on: `contractHash` stays, and so do the generated clients.
docs/spec.md gets the header, the two codes, the option and the behaviour of "Contract timeouts" between two services
that use it. docs/codes.md gets the codes.

**What it costs.** A header of some tens of bytes for each message; a name and a mark for each open conversation,
written with the step that writes the conversation already; a record for each key only where both ends can open. No
exploration of the checker. To build: the runtime's delivery and its settlement, both adapters, the signed string, the
stored form, lemmas F, S and W, and the tests.

**How it would be tested.**

- The two walks that end in the wait today, with the option on, end with every message answered; without it they stay
  as they are. With them a walk for a refused opening, one for a date, and one for two openings that
  cross.
- test/two-services.ts over its seeds with the option on at both ends, at one, and at none, in memory, over HTTP, and
  with restarts. Contracts with two loops, a timeout, a small `max` and both ends opening have to be made on purpose,
  since the seeds seldom make one. The claims are those of today, and one more: every message that is taken was sent in
  the conversation in which it is taken, which the walk knows from outside.
- test/honest-peers.ts and test/durable-l0.ts unchanged with the option off, with the same numbers; and with peers that
  name their conversations.
- A mutation for each rule: a late message taken by the next conversation; *behind* taken; the rest of a refused opening
  taken; no `broken`; crossed openings read as *behind*; `over` left out; the case of rule 5 left out, which must show a
  receipt that is not true.
- A signed name that was changed on its way gets 403, and a store of before is read.

**Does it close L0-F15?** For two VIZ services with the option on at both ends and a contract in which one end opens:
yes, no message waits for ever and neither queue grows. Where both ends can open: yes, as long as the record of the key
is kept. It does not tell the end left behind, and does nothing for a peer without names.

#### The choice

| | what it does | what it changes | what is left |
| --- | --- | --- | --- |
| nothing | the wait, with a notice at each host | nothing | L0-F15 |
| (a) keys used once | ends it, if each end remembers every key that timed out there | the author's contracts; a record for each key, without a bound | contracts that use a key again |
| (b) a warning of the checker | tells the author before the program runs | no verdict; the output of `viz check` | the wait, for who goes on |
| (c) a name on the wire | ends it between two VIZ services | the wire and the store, by an option that is off by default; no verdict | peers without names; an end left behind needs a timeout of its own |
| (d) the timeout of the peer in the model | the checker finds it | verdicts and state counts | nothing in what is proved |

(b) is built, as a warning, which is of use with every other choice. *Recommended:* (c) with the next change of the
wire. (a) alone is not recommended: it needs the memory of (c) and more, and closes less. (d) stays open for a release
that may change verdicts.

### L0-F16. A unit refused whole for one of its messages parts the two ends, and loses the others

**What.** The messages that one step puts on one queue are handed in one hand-off, a unit. The durable runtime refused
a unit whole when one of its messages was rejected, or refused past `max`. Its sender then settled all of them `lost`
after its tries. In the model a message that is rejected is the only one that is not taken: the message before it and
the one after it meet the state they find. So a message that the receiver's state takes was lost, though both ends
keep the contract and no `loss` was declared, and the sender had moved by a send that the receiver never had.

**Reproductions.** Four pairs of programs, each proved by `viz check` at both ends, with no contract timeout. In the
first (`queue 4`): I ! M -> P1, P1 ! N -> P2, P2 ? X -> L, L ! P -> L1, L1 ! P -> L2, L2 ? R -> L; I ? X -> Q0, Q0 ! P
-> Q1, Q1 ? R -> Q2, Q2 ? R -> Q0, Q0 ! M -> D. The server sends the unit M, N, while the client sends X. The client's
state takes M, which ends its conversation, and rejects N. With the unit refused, the client stays in Q0 and the
server goes on in L: each answers one message with two, and the component is refused with `queue_full`, which no run
of its model has. In the others each end answers one with one when it is told to, or the units of both ends cross, or
one end is past the unit of the other; the last of them stopped for good, with more than `C` messages in flight in
both directions, as in L0-F15 but with no timeout. test/two-services.ts plays the four in memory, on the durable
runtime, and over `serveHttp` and `serveDurable`.

**Consequence.** A message lost that the contract says is taken, with a notice; and then, in a proved program, a false
violation or a wait without end.

**Fixed.** The receiver takes a unit as the model takes its messages: one after the other, each as if it came alone,
in one commit. The points below settle what that asks. A choice that is open to the owner's veto is marked (V).

1. *What becomes of each message.* One that is received, answered from a `dedup` record or discarded is taken. One
   that is rejected (by the gate, `late`, a date or a timeline value outside its window) or refused past `max` has
   that outcome, leaves the network as the model's `deliver` has it, and the next message follows it. The states
   between them are never seen from outside, since there is one commit. *A deferral, a violation or a throw turns the
   whole unit away* (V). The messages before it could be kept only with a second kind of record, of a unit taken in
   part, on both ends: the sender would have to settle a part of a unit, and to hand the rest under the unit's name.
   And a peer would see the unit's first messages without the others, which L5 of durable-proof.md excludes. A deferral
   loses nothing: the unit stays at its sender, as a message that waits does, so it is a longer time on the network. A
   violation or a throw is the receiver's own fault or its host's; of a proved receiver there is none under E1 to E5.
   Its answer is a 500, which is a try, as it is for a message that comes alone: a unit whose tries (3 by default) all
   had an answer that does not take it is settled `lost`, and the sender's host has the notice that says so. Where an
   earlier run, or an attempt whose outcome is not known, may have handed it, it stays in flight (Lemma U of
   durable-proof.md). So the host cannot count on such a unit being handed until the receiver is mended.
   The answer is that of the message that turned the unit away (`UnitAnswer.turned`): 503 with its `Retry-After`, or
   500 for a violation. It is not that of a message rejected before it, whose 409 would have the sender settle the whole
   unit `lost` after its tries, where it only has to wait. A step that throws has no `UnitAnswer`: the error is thrown
   to the caller of `receiveUnit`, and the adapter answers 500 with `"outcome": "error"` and no `deliveries`.
2. *A unit in which nothing is taken is committed too, also a unit of one message* (V). Its answer is 200, with the
   outcome in the body, where it was 409 or 429 and the sender tried three times. The model takes the message off the
   network at its first arrival, and its outcome is the one of that arrival. It also ends a wait: a unit that an
   earlier run may have handed is never settled `lost` (Lemma U of durable-proof.md), so one that is refused at every
   try held its queue for ever. *A unit has one answer for every sender*, also for a client that sends no fencing
   headers: 200 with the outcome of each message, which that client has to read, since a part of the unit may have been
   taken and no other status says so (V). Its request with one message, with no fencing headers, gets the 409 or 429 it
   always got: there the status can say what became of it.
3. *One commit.* A crash before it leaves nothing: the unit is handed again, a delay. A crash after it, before the
   answer: the sender hands the unit again, and gets the answer on record. That record is what it was, one entry for
   the unit with the ids of all its messages and one answer, which holds the outcome of each, those rejected too. So
   nothing new is stored but the list of those (L0-F22), and no bound changes, and a message that was rejected is
   rejected again whatever the state is by then. The monitors of Theorem 1' count a message that was not taken as they
   count one that came alone: not at all, but that a port which the component requires keeps the id of one it rejected,
   so a copy of it, in the same unit too, is discarded and spends a `dup`. On every port a message of a unit is a copy
   where it would be one if it came alone after the ones before it: what tells is the ids that the port keeps at that
   point, so a copy of an id that an earlier message of the unit moved out of them is not told, as between units (Q10),
   and a reply of an exchange that the unit itself closed is one only if its id is still kept. The unit raises the fence
   of its sender, as every message answered does (L0-F22), and gives the echo of its own if it took one message at
   least, as a single one does. A retry that asks for some of the messages of a unit on record raises the fence too.
4. *The sender* settles the unit as taken. That is the model's step on every kind of port: the peer's `env_receive`
   takes the head of the queue off and moves the peer, or, where its state does not take the message, is `ignored` and
   leaves it (`peerTakes` does the same). For an opening refused past `max` and for a date outside its window the real
   peer has not moved where the model's has: those are the two cases (b) of rule 5, which `cfg` has, as after a 429 to
   a message that comes alone. The case is the one of a message that comes alone, so keyed, `dedup`, `exchange` and
   broker ports have nothing of their own here. The host is told of each unit with messages that its receiver did not
   take: how many, the last one, and the cause that the receiver gives of it (the protocol, a window, its `max`), which
   either handler of `serveDurable` puts in the body. The notice goes through the list of units settled `lost`, in the
   commit of the settlement, so a crash does not lose it (item9-proof.md, 3.12).
5. *What defers a unit was there before it*: section 6.7, "A unit".
6. *What is refused before any step* is refused for the whole unit, as before: a body that is not one, a key taken, a
   sender that the port does not `allow`, an id used for another message, more ids than the store keeps, a stale
   generation. None of these is a message of the model's peer. A port with request clauses is not on the durable
   runtime yet.

*Rule 5 has no case for a unit any more*, and neither has the start: section 6.7. A receipt that they held back is
inferred again.

**Why it is the model's.** Let a unit of messages `m1` to `mk` be committed. The runtime ran `receive` on each, in
order, on one instance, each from the state that the one before left. By T1 to T8 and lemma F each is an action of `ρ`
or none, with `α` of the instance after it. Between two of them the runtime does nothing else on the instance, and
what they send is given out after the commit, which the model allows: a message on its way may be there as long as it
likes. So the commit is `k` steps of the model with no other step between them. That is a run of it, and `α` holds at
its end. Of a unit turned away, no action is in `ρ`. ∎ The deliveries of a unit in test/durable-l0.ts are compared
with the model's message by message, and test/two-services.ts compares each walk of the durable runtime with that of
the same messages one after the other, and with that of the units given to the runtime in memory (L0-F27).

**Another peer.** EA5 of durable-proof.md says what a peer outside VIZ does with a unit: it takes it in one commit,
each message as its contract says and a rejected one for itself alone, and answers 2xx; any other answer says that
none of it was taken. That is enough, and *the sender has no second way to hand a unit*: with one message at a time a
copy could come before a later message of its step, which L5 has only where that copy changes nothing or is the last of its step, and it would not help a peer
that turns a message away without its contract. (On a port with `redeliver` each message is a unit of its own, Q1 of durable-proof.md as amended: a broker may have a part of a step,
which the model allows, since its peer takes the messages of a step one by one.) A peer that refuses a unit whole for one message loses the others: that is a breach of E2, and the sender's
host has a notice that the unit is settled `lost`. A sender of a version before units hands one message at a time,
with no fencing headers, and nothing changes for it.

**Two versions at the two ends.** What becomes of a unit is the receiver's doing, so it is the receiver that has to be
upgraded. One of a version before refuses a unit whole for a message rejected in it, whatever version sends it. A unit
that only this run of the sender has handed is then settled `lost`, with the notice that says so. One that an earlier
run may have handed is not, by Lemma U: it is refused at every try, stays in flight and holds its queue, until the
receiver takes it, once upgraded, or the operator settles it (`settleUnit`, which the sender's notice of the waiting
unit names). An upgrade of the sender is a restart, so the first unit of each queue at that time is such a one: upgrade
the receiver first. A sender of a version before reads the 200 of an upgraded
receiver as the unit taken, and settles it, which is right; but it does not read what became of each message, so its
host has no notice of the ones rejected. A receiver served by `serveHttp` of a version before L0-F27 has no path for a unit at all: L0-F28.

**What it costs.** Nothing on the wire but the status of an answer to a unit, and nothing in the store. No verdict,
state count or counterexample changes: no part of the checker is touched.

### L0-F27. A receiver served by `serveHttp` took no unit (closed)

**What.** `serveDurable` hands the messages that one step puts on one queue as one request, `POST {base}/v0/{entity}/{port}`
(L0-F16). `serveHttp` had no such path, for a host with `authenticate` or `cors` or for one without, and answered 404. A 404 proves
that a try was not taken, so the sender settled the whole unit `lost` after its tries (3 by default), and its host had the notice that says so.
Each of the messages alone was taken. Beside it was a second one: `serveHttp` answered a single message of a durable
sender, when it was rejected or refused past `max`, with 409 or 429. That sender reads the outcome in the body of a 200
(L0-F16, point 2), so it tried the message three times, and settled it `lost`, or kept it in flight for good if an earlier run may have handed it.

**Reproduction.** Two services that `viz check` proves, with no `loss`: the durable one sends M and N in one step, to a port that
the other provides, or to one that the other requires, and the other is served by `serveHttp`. Three requests, three 404, two messages lost
(test/unit-http.ts, `cut`, with no cut).

**Consequence.** As in L0-F16: a message lost that the contract says is taken.

**Fixed.** Four points.

1. *The runtime in memory takes a unit* (`Runtime.receiveUnit`). It makes the steps on a copy of the instance, by a runtime
   of the unit's own: the same runtime, but for what belongs to the instance and to the entry, and for its host, in whose place
   a list keeps what each step gives. When the last step is made, the copy takes the instance's place, and the host is given
   what is on the list, in the order of the steps. When a message is deferred, or its step is refused or throws, nothing of the unit is left but
   what was observed (PO11: `observed`, as for a unit that the durable runtime refuses) and, for a deferral past the bound of a queue, that the peer sent it (L0-F11).
   *Why not `receive` for each message.* Where all of them are taken, the steps would be the same, as test/two-services.ts shows. But a later message can be deferred, or its step refused, when those before it are taken already. A part of the unit
   would then be taken, which no answer to a unit can say (L0-F16, point 1), so its sender would hand all of it again. And the bounds of a deferral would count what the unit's own messages left, against section 6.7, "A unit".
   *What the copy shares with the runtime.* Every field that counts for the whole runtime is the runtime's own: the ids given, the values of `new`, the claims of
   the instance keys, which notices were told. So nothing is made twice or told twice. test/unit-receive.ts has the list of all the fields, and fails for one that is not on it.
2. *`serveHttp` has the path*, in both of its handlers, with the answers of L0-F16. One word differs: a unit that is deferred
   says `"deferred"` at the top, and not `"refused"`. An answer of `serveHttp` has no fencing headers, and a 503 without them proves to the sender that its unit was not taken only by that word (6.6). In both adapters the answer to a unit
   that was turned away has all of the last delivery, the one that turned it, and of each before it the outcome alone ("Its size", below).
3. *The record* is of each message of a unit that was taken, under its id, also of one that was rejected or refused past `max`, and also on a port that the component requires. Its sender settles by
   the first answer, so a message that was rejected is not judged again when that answer is lost on its way. A unit that was turned away leaves no record: its sender gives it again, and it runs again. Nor does a message that made no step on a port with a broker (`noStep`: `ignored`, refused past `max`, or
   answered from the ledger). There the ledger is the record (9.8 of f9-redelivery-proof.md), and a message that found no place may find one at the retry. Where a function of the host throws once the unit is taken, as it is called or as it is read, the answer is the unit's all the same, and is kept (`unitDespite`; of a message alone, `takenDespite`): with another one the unit would run twice.
4. *A single message of a durable sender* (it has the fencing headers and an id) is a unit of one, as in `serveDurable`: 200 with its outcome, on
   record under its id. Any other client gets the 409 or the 429 as before, to the byte.

**Why it is the model's.** The argument of L0-F16, with the moment at which the copy takes the instance's place where that one has the commit. Every
entry on the instance is refused from the first message to that moment, one that a function of the host makes included, and so is a `read`
(`exclusive`). `snapshot`, `exportInstance` and `version` are no entries: they give the instance as it was before the unit. So no other step comes between two of the unit's, and nothing that they sent is
given out before the last. A process that ends loses the instance and all of its records together, as at any other step.

**A unit that is on record in part: no message runs twice.** The rest of it runs, in its order. A port that the component requires keeps the id of each message that it took (`seen`), and a broker's port has it in its ledger. So
there a message that ran is known, whatever is on record. On any other port the record decides. A message is put on record when it is taken, rejected or refused past `max`, and its answer is dropped only once 1,024 others came after it, the
oldest first. The answers of the messages that ran in one unit are dropped together (`keptAnswers`), so a port keeps fewer than 1,024 answers and those of one unit more. Let `m1` to `mk` be a unit of which some are on record.

- *With nothing dropped*, a message that is not on record was never taken. It runs now for the first time.
- *`mj` is not on record, and `mi`, before it, is.* Had `mj` run in the same unit as `mi`, both would be on record or neither. Had it run in another one, it ran after `mi`: a sender keeps the order of its queue
  (E2), and hands a message only once the one before it is settled, or together with it. Then its answer is younger than that of `mi`, and still there. So `mj` was never taken, whatever was dropped.
- *`mj` is not on record, and `mi`, after it, is.* By the same order `mj` was answered before `mi`, and that answer was dropped. It must not run again, so nothing of the unit runs, and the answer is 500 `runtime.recorded_not_run`:
  what became of the unit is not known, which is what that code says. (A client that puts a new message before one that is on record gets this answer too: nothing here tells the two apart, so the answer says that the message may have been taken, and not that it was.) The sender holds the unit for the rest of its run, and tells its host, as for that answer of a durable receiver (durable-op6.md 11.5). (A `serveHttp` that was
  started again has no records, and would run the unit whole, also what ran before. So the unit stays held then too, until `settleUnit`, or until the next run of the sender, which hands it once more.)
  The answer has no fencing headers, so anything on the way can write it. The sender takes its word, of a message alone too (L0-F29), only where a `serveHttp` can have said it: on a port on which no VIZ store has answered, also none since the request left. (The instance knows it by `peers`, which forgets that store once a receiver without these headers takes a unit there. On a port bound to a VIZ peer one has, or
  `peerAuth.ports` names it, and then an answer without these headers is none.) Anywhere else it is a 500 as any other: the outcome is unknown, and the unit is handed again. A word that is forged where it is taken loses nothing: the unit waits, and the host is told how the wait ends.
- *None is on record.* The unit is new, or all of its answers were dropped. The second is the bound that a message alone has too (section 6.4b, "What must still be known for that"). Without `authenticate`, `cors`, a read or a sender, no
  answer to a durable sender is dropped on a port that the component provides (OI-31 of item9-proof.md).

`serveDurable` refuses such a unit instead (Q10: 500 `runtime.recorded_not_run`, with a breach). There the messages of a unit are on record from one commit, with one answer, so none of it can be answered for a part. No VIZ sender hands
one, to either adapter: a unit has the same messages at each try, or, once a reply settled its first ones, the last of them. A client may: it sends a message, and then the same one with the next. Here each message has an answer of its own, so that client gets it, and the next one runs.

**Its size.** A unit is one body. One over the receiver's `maxBody` is answered 413, by either adapter: nothing of it is taken, and the sender settles all of it `lost` after its
tries, with the notice that says so and names the 413. So the receiver's `maxBody` has to be above the largest unit, not only above the largest message (docs/spec.md says so).

*The answer has a size too.* It has the delivery of each message, with the values of its events and of what it sent, so it can be larger than the unit. (With `authenticate`, `cors`, a read or a sender it has the outcome of each message and little more.) The sender read an answer up to its own `maxBody`, and of a larger one it has the status and the headers
alone. So a rejection in a 200 that was larger was not told to the host; and a larger 503 of `serveHttp` was not known for a deferral, whose proof is the word in the body, so that the unit was handed again after each `retryDelay`, each time counted as a copy, with a false breach. Three rules close this:

- *(a) What is said of a unit that was turned away.* All of the last delivery, the one that turned it, and of each before it the outcome alone. Nothing of those was kept, and what a message on record did, its own answer said. Each takes at most 24 bytes there, and more than that in the request. So the answer is no longer than the unit, but for the last delivery
  and some words around the list.
- *(b) How much the sender reads:* up to its `maxBody`, or up to 64 KiB more than the body of its request, where that is more. By (a), what a VIZ receiver answers to a unit that it turned away is read, unless the last delivery is itself above 64 KiB: a deferral never is, since it has no values, and a refused step is only where its events hold that much. What a sender keeps of an answer is
  so bounded by its own option and by what it sent itself, whatever the other side sends; and it has one request under way for each queue.
- *(c) A 200 that is still larger* settles the unit as taken. That is right, and rests on no word of the body: a receiver answers 2xx when it has made the one commit of the unit, also when it turned messages away (EA5 of durable-proof.md), and any 2xx takes the unit (D-FT-1). Whose the 200 is has been judged by then. With keys, one with fencing headers is a verified one, and so one that was read whole.
  One with none of these headers has nothing to verify. On a port that is not bound, such as one declared `"outside"`, it is the receiver's by PD, whatever its body says, with keys too (on a bound port it is no answer); and under `"none"` nothing is verified, of a small answer neither. What the unread body leaves open is what became of each message, and `onNotice` tells the host that, with the number of the messages and the last of them. It is told where the answer settles the unit, and as a rejection is: the transport leaves the word on the hand-off (`HandOff.unread`), and the commit of the settlement keeps it until the host was told (`lost`, marked `unread`: Lemma N of durable-proof.md 3.5). So nothing is told of an answer that is
  none, as a stale run of the receiver gave it (R3), nor of one whose settlement the store did not take, nor of a unit that the peer's message settled before. Of a message alone nothing is told: of one that it did not take, a VIZ receiver
  says no more than is read, so a larger answer says that it was taken.

*What is left (open).* With keys, an answer with fencing headers that is not read whole does not verify, and is none (durable-op6.md 11.2), a 200 too. (One with none of these headers, on a port that is not bound, settles the unit by (c).) The receiver gives a retry the same answer from its record. So a unit, or a message alone, whose answer by a VIZ receiver is above both bounds of (b) is taken once, and never settled: it is handed again after each `retryDelay`, counted, and each answer is told. The operator ends it with a larger `maxBody` of the sender,
or with `settleUnit`. The way to close it: `serveDurable` answers a VIZ sender with what that one reads, the outcome of each message and why it was not taken, and leaves out the events and the ids of what it sent. Then each answer is read, (c) has nothing left to tell of a VIZ receiver, and a client's answer stays as it is. It changes what a record gives back to a sender, so it is a change of its own.

**A step that is refused at each try.** A 500 of a receiver outside VIZ proves nothing (D-FT-1): the unit is handed again, each time counted as a copy, with a breach once no `dup` is left. Where the receiver is a `serveHttp` that breach was false, since a step that is refused leaves nothing behind (point 1; of a message
alone too, whose step is refused). So the sender takes the word of a `serveHttp` for what it is: a 500 whose body says `"refused"`, with a violation as the last of its `deliveries`, for a unit of several messages; and one that says `"violation"`, for a message alone. It proves that nothing was taken, as the word `"deferred"` does (6.6).
The unit is tried again within the hand-off, outside `attempts`, so nothing of it is a copy (within one run; of a restart, below), and it is never settled `lost`: a step that is refused now may be taken in a later state, and `serveHttp` itself sends such a message on for as long. The waits and the notice are those of a refusal that does not settle its unit (durable-op6.md 11.5): `retryDelay`, then
twice the wait before, up to 1,024 times that. The host is told at the third such answer, once for a unit in a run, with the name by which `settleUnit` ends the wait. The unit is told as turned away meanwhile (`HandOff.away`), so a later message of the peer that settles it is not silent.

*Whose word it is.* The answer has no fencing headers, so anything on the way can write it, as with `runtime.recorded_not_run` above. It is taken where a `serveHttp` can have said it: with none of these headers, in one of the two forms, and on a port on which no VIZ store has answered, also none since the request left. Anywhere else it is a 500 as any other.
What can a party do that writes it where it is taken? It lets the request through, and gives this word in the place of the receiver's 200. The sender then sends the unit again, and does not count it. A receiver that knows its ids (a `serveHttp` does) answers that copy from its record. One that acts on copies acts on it, and the breach of `dup` that this is, a true one, is not told. The same party could do so with the
word `"deferred"` before, and could have a unit settled `lost` with a 404 in that place. It is what PD excludes (durable-op6.md 11.3): on a port that is not bound, the answer is the receiver's that the operator chose there, and `https:` or `peerAuth.ports` keeps others from answering. No message is lost by the word, and none is held in silence.

*Open: a step that throws.* Where a function of the host that a step asks for something throws (an external, `fresh`, the clock), or the runtime itself does before the step is taken, `serveHttp` answers 500 `{"outcome": "error", "error": "the step failed"}`. (What throws after that changes nothing of the answer: point 3.) Nothing of the message is left there either, but the answer does not say so: `error` is a word that any server may say of anything, and `serveHttp` itself takes it for no proof when it is the sender. So such a unit
is handed again after each `retryDelay`, counted each time, and the breach that follows is false. The way to close it: that answer has a `code` of its own, which says that the step failed and nothing was taken, and both senders read it as the refusal above. A new code is part of the interface, so it is decided first.

*Open: a restart while a unit is turned away.* That no try is a copy holds within one run. The next run finds the unit in its outbox, unsettled, and nothing of its tries: a first hand-off writes nothing, and neither does an answer that settles nothing. So its first hand-off is counted, as of any unit that an earlier run may have handed (Q16), and where no `dup` is left a breach is told that is false, once in that run: each try was turned away. It was so for the
word `"deferred"` before. (It is so towards a receiver that the port knows for a VIZ peer too: what an earlier run may have handed is counted whoever answers.) No message is lost or runs twice by it. To know it in every case costs two commits for each refusal: one after the answer, that says that each try so far was turned away; and one before the bytes of the next try leave, that takes it back, since a run that
ended after that try would leave a word that is no longer true. That is a write, and its sync, for a message that does nothing, as often as it is refused, so it is not done. *The ways to close it.* (1) At a clean stop, at no cost: the run knows then of which units each try was turned away (`HandOff.away`), no try of theirs is under way, none can begin after its flag is set (R6), and it writes its stop record all the same. That record names them, with
the answering runs of their tries, and the next run hands such a unit as one that nobody handed, where each of these answers still counts for one (R3, and the binding of the port), and no run between them handed it. (2) At a crash: the two commits above, by an option of the host, for one whose receivers refuse seldom and whose contracts have no `dup`. Both change what the proof of Q16's rule reads, so each is a change of its own.

**What it costs.** One copy of the instance for each unit, whatever the number of its messages: its size, with the ids that it has seen. A unit of 1,000 messages took 159 ms on an instance
that knew 20,000 ids, and the same messages alone 140 ms. For a message that comes alone nothing changes. No verdict, state count or counterexample changes.

**Tests.** test/unit-receive.ts: the unit against the durable runtime and against the same messages one by one; a function of the host that calls the runtime at each point where it is called; what is told once; counters, dates and
time zones of a unit that is refused; the keys that are taken after a unit in which the host asked for the instance; the cost. test/unit-http.ts: the answers of the two adapters to the same requests; the answers of a client that is no durable runtime, to the byte; a unit on record in part, with records dropped, and what its sender does when nothing of it can run, or when that word comes from elsewhere; what throws once a unit, or a message alone, is taken; a
step that is refused at each try, and each form and place in which that word is none; what the answer to a unit that was turned away has, and how much of an answer is read; an answer that was not read whole, which settles the unit, or which settles nothing since a stale run gave it or the store failed, and the same with keys, where one with fencing headers settles nothing and one with none settles the unit, and a run that ends before it tells; an answer that comes when the peer's message has settled the unit; a
connection that is cut before the request, before the answer and within it, on both kinds of ports; a unit over `maxBody`. Each with its mutations. test/two-services.ts plays each walk with units in memory and with `serveDurable` at one end and `serveHttp` at the other.

### L0-F28. A peer that takes one message in each request gets no unit (open)

**What.** EA5 of durable-proof.md names what a peer outside VIZ does with a unit. A peer that was written for one message in each request, or a VIZ service that `serveHttp` of a version before L0-F27 serves, has no path for one, and
answers 404 or 405. `serveDurable` then settles the messages `lost` after its tries, each time that a step sends several on one queue. Its host is told: the notice says that such an answer to a unit can mean such a peer. No option of the sender avoids it.

**Consequence.** Messages are lost, never in silence, for as long as the peer is as it is.

**Solution (not built).** An option of `serveDurable` for each port, which says that its peer takes one message in each request. The step then marks each message that it puts on a queue of that port as a unit of its own (`alone` at STEP), as it does
on a port with `redeliver`, and each is handed once the one before it is settled. What is still to be made:

- *The argument.* That a peer has a part of a step is a run of the model, whose peer takes the messages of a step one by one. But L5 of durable-proof.md is closed by the unit: with one message at a time a copy can come before a later message of its step. For
  a peer that knows its copies by their ids (EA4) it changes nothing. For one that acts on them it is a breach, told as on a port with `redeliver` (Q1 as amended), or the option asks for a peer of the first kind.
- *The messages that are in the store when the option is set*: they go as the run that wrote them would have handed them, in one unit, and the option helps only those after them, or the queue runs empty first.
- *The tests*: a peer of one message in each request at the other end of the walks, a crash at each point of such a queue, and a mutation for the mark.

The other ways were not taken. To hand the messages one by one after a 404 would guess at its cause, which may be another (a wrong `base`, a proxy), and would give one message two names. To hand every message alone, for every peer, opens L5 again for all.

**Until then** the peer gets the path (it takes the messages of the list in one transaction, in their order, and answers 200), or the VIZ service at that end is upgraded first, or the component sends one message on that port in each step.

### L0-F29. A copy ran its handler again after 64 newer records, while the model still had its record (closed in order, told elsewhere)

**What.** The model keeps the record of a message while a copy of it is in the queue. The runtime kept the record of each conversation's last message (L0-F4) and the last 64 others of the port. So a copy that the network held, and that the fault budgets allow, found no record once 64 newer ones had come. In process
its handler ran again, with no word to anybody. The durable runtime refused it, as a breach of what the peer may do (Q10), though the peer had done nothing wrong.

**Reproduction.** One port with `dedup` and `dup 1`, a counter in the handler, no option; the last message is a copy. The model's answer is `replayed` in all six.

| Case | In process, before | Durable, before | Both, since |
|---|---|---|---|
| `queue 2`, two keys: two messages on `#a`, 65 on `#b`, the copy of the first on `#a` | received: run twice | not run, a breach | replayed |
| `queue 66`, no key: 66 messages, the copy of the first | run twice | not run, a breach | replayed |
| `queue 2`, no key, `retention.records` 0: two messages, the copy of the first | run twice | not run, a breach | replayed |
| `queue 1`, `reorder 1`, `retention.records` 0: the copy of the first behind the second | run twice | not run, a breach | replayed |
| keys that close: one message on each of 66 keys, the copy of the first | run twice | not run, a breach | not run, a breach |
| `order none`: 66 messages, the copy of the first | run twice | not run, a breach | not run, a breach |

**What was at stake.** No property of the component. A second run of the handler is, to the component, one more message of its client, which the contract allows there, and `ρ` takes it so (6.5). Measured with few records kept, so that it happens often: 2,800 runs of seven programs that `viz check` proves with `dedup`
on the port (a balance in order and under `order none`, sums and counts of payments compared, keys that close, a count of what is open), 19,728 steps, 6,594 of them the second run of a message. Each step was one of a run in which the client sent the message again as a new one; no property broke and no step was refused.
What did not hold is what `dedup` says, that a message is handled once, and with it what the peer may assume: it got a second answer to one message, with an id of its own. Shown with two services, each proved alone: a shop that asks a till for payments. The till handles the first payment twice; the shop takes the second answer for that to its
next request and says "done" for a payment of another sum, and the till has one payment more than the shop. Since the repair the copy is answered from its record, the shop ignores the answer by its id, and the sums agree.

**Fixed**, in two steps.
1. *The records that a copy can need are kept*: of each conversation that lives, the last `queue + dup - 1 + reorder` (Lemma D2), in both runtimes, beside the 64. `retention.records` counts the others only, as before.
2. *A copy whose record has gone is not run, in process either.* A conversation that has closed and `order none` have no such number. `receive` throws a `StepError` with the breach that the durable runtime gives, in the same words; nothing changes; `serveHttp` answers 500 `runtime.recorded_not_run`, for which a VIZ sender does not send the message again. In process the breach is told at each
   such copy, by the durable runtime once in a run.

What the second step asked of its surroundings:
- *The sender of one message.* A `serveDurable` sender took that answer of a `serveHttp` for a unit of several messages alone, since no other got it before. A message alone it handed again after each `retryDelay`, for ever (127 requests in 4 seconds: shown). Now it holds the one as the other, and tells its host how the wait ends: two requests, and one notice.
- *A broker's message.* On a port with `redeliver` the ledger knows what ended with an `Ack`, and its word comes before the record's: such a message is `acknowledged`, so the broker ends it (f9-redelivery-proof.md 9.6).
- *A unit that is refused* is told once. `serveHttp` with its checks gave the breach to `onBreach` and to `onRequestError` too.

**What was stored before.** The durable runtime reads an instance that an earlier version of it wrote as it is: the records that went are gone, and a copy of one is a breach, as it was. From the next step on it keeps the larger number. Nothing is converted. The in-process runtime writes nothing itself, but a host can keep what `exportInstance` gives (new in 0.2: no release before it has one). Before this change, an instance exported with a `retention` had the names of the records that went, and one without had none, since nothing looked for them. So after such an import a copy of a record that had gone by then runs its handler, with no breach, as it did. Each record that goes
later is known. (No conversion can find the others: that instance says which ids came, and not which of them had a record.)

**For a host that gives an id twice.** With no `retention` the runtime knows every id that came. An id that a host uses again for a new message was answered from the record of the first while that was there, and ran once 64 newer ones had come. Now it is not run, however late it comes, and the breach says so. Give each message an id of its own, or a `retention.ids` after which an id is free again.

**What it does not change.** A message that was turned away never had a record: a copy of it is taken as the message. An id that `retention.ids` (or `idHorizon`) has let go is the id of a new message: its copy runs, with no breach. After a restart the in-process runtime knows no id. And in process a copy that comes in another conversation than its original still runs as a new message, where the
durable runtime refuses it. That one is open: a way to close it is to look for the record of the number in each conversation of the port (`recordTaken` does), as the durable runtime does. Since E3 excludes such a copy, it is a check of the peer and not a step that the proof needs.

### L0-F30. The run that has a copy as a copy needs F7 across steps, and the theorem did not say so (in the text)

**What.** The fix of L0-F5 made the runtime's memo hold every entry that the model's holds along `ρ`, and C2 was removed. That is right for L0, whose `ρ` sends a copy anew. Theorem 1' of durable-proof.md said more: that the observation is that of a run whose `dup` and `resend`
actions are the copies. In such a run a copy may have waited in the queue since before its original was taken, and the model kept the answers for its values all that time. So it is for a copy that comes behind later messages, whose values waited there with it. So it is too for the copy of a message
whose conversation has ended, since a `resend` needs one that lives: then nothing but a step of a timer need lie between the two. The runtime cannot know that a copy is on its way. It had dropped the answers, and asks the host again.

**Reproduction** (`test/copy-runs.ts`). `queue 2`, `dup 1`, `on a?P(v) { if ok(v) { n = 1 } else { n = 2 } }`, and a host that says true the first time and false the second: `P("#a")`, `P("#b")` and the copy of `P("#a")` give `n` = 1, 1, 2. No run of the step function in which the
third is a `dup` or a `resend` of the first does that, and nothing was told. There is one where the client sent the message again, and for a host that answers alike there is one with the copy as well. The same with a conversation of one message, `I ? P -> E`, and `P("#a")`, the firing of a timer, and the copy of `P("#a")`.

**What was at stake.** No property: the first part of the theorem needs none of this. The promise is not new for the host either: docs/spec.md says of a `pure` external that two calls with equal arguments return the same result, in one step or in different steps.

**Fixed** in the text, on 2027-01-02: the supposition is (d) of Theorem 1', and that nothing tells its breach is OP-14, with two ways to close it. The sentence was there since the theorem was written; both are of 0.2, and in no released version. That the runtime asks again is so since the memo is there (0.1.0).

## 8. The bounded check (G7)

`packages/vizlang/test/durable-l0.ts` (`npm run test:durable-l0 --workspace vizlang`; `npm test` runs it with at
most 2,000 states per program, with `--late-settle`, and `--findings`; an option or a filter that names nothing is an
error). For each
component of each example and each conformance case, the reference explorer's runs (`traces` of
test/conformance/harness.ts: the shortest run to each coverage target, over the step function, at most 20,000 states)
are played on the model and on the runtime, side by side. The runtime sees only what it sees in production: a delivery
when the run delivers (late send), a `settle` when the run's peer takes a message or the network loses one, the
virtual clock and counters, and the firings with the generations it scheduled. After every action the runtime sees,
`α` of its instance is compared strictly (po17-proof.md 1.2's equality: `-0` is not `0`) with the model state's
component part: variables (instants from the trace's start), monitors, goals, instance key, each port's protocol
state, the conversations the model keeps with something of the component, their `o`, `mv`, `te`, `rd`, `nk`, the
messages from the component (the network's copies left out), every `dedup` record the model keeps (renamed by σ), the
memo where both keep an entry (the runtime's holds every entry of the model's, lemma M), `now`, the timers (a timer at a date the model's way), the timed monitors, the date
clocks and the timelines (the budget of moves back with η). A step the model refuses must be refused with the same
violation, message and events and leave `α` as it was; the outcome and the events of every delivery must agree. The
other side is compared too (invariant I6): after every action, some configuration of the peer's side that the runtime
keeps for a port reaches the model's peer state there, and, where the runtime has seen the port whole, one it follows.
A side the runtime does not
keep is compared as the start it stands for, and a port seen whole must have configurations to follow. The clause on
those is left out where the trace's peer sent early what lemma F's runs do not, or had a message rejected that they do
not send (`last`), and with `--late-settle`, where the settlements held back leave the followed run behind. A pair
with no run is a failure, never an agreement. The renamings are the identity there: the runtime's `new` is given the
model's values, its instance key is `#1`, its clock and counters start where the model's do, and σ is built at each
delivery from the runtime's `seen`. One script of external results answers both sides: each call of the runtime to an
external that is not `pure` must be the model's call of the same step, in the same order, with the same external and
the same arguments, and gets the model's result; a call to a `pure` external gets the result first given for its
arguments, and must have arguments the model asked. Since the fix of L0-F7 the runtime's counters and timeline values
are relative to its first reading, so the test compares them with η undone: plus the model's counters at the
instance's first step (the explorer's runs may move them before).

**Results** (the code at 92a89fd, and again at 6d51c67 with the calls matched): 48 programs (16 example components,
32 conformance cases), 29,372 runs, `α` compared 78,968 times, no difference; the same with `--viz-run` (the model is
`viz run`'s step function, which keeps its memo). About 40 seconds on one core. The check is not vacuous: with
`settleIn`'s call of `tidy` removed from the runtime, it fails on test/conformance/cases/keyed-max and keyed-per (a
closed conversation the model forgets and the runtime keeps); with an argument added to the model's calls as the test
records them, it fails on test/conformance/cases/externals.

**Results with the fixes of section 7**: the same 48 programs and the pair `inline/peer-race` (test/durable-l0.ts
`INLINE`: the contract of the review of L0-F1 on pull request #67, whose peer may send before it takes what the
component sent; the previous peer's side gave 4 differences in its 29 runs), 29,401 runs, 79,039 comparisons, 2,752
external calls matched by external and arguments, no difference, with either step function. `--late-settle` plays every run with the
runtime's `settle` of each message the peer takes held back until after the runtime's next delivery, firing or tick
(the runtime must infer the receipts, section 3; `α` is compared once nothing is held back): no difference. Not
vacuous: with `lazyReceipt` settling nothing, 22 of the 48 programs differ in that mode (`queue_full` where the model
takes the step). `--findings` runs the reproductions of section 7 as checks of the fixes (three of L0-F1: in process,
over HTTP, and settlements out of order; two of L0-F4; one of each other finding), each against the model's outcome:
all fixed.

**Results with c2 and lemma F**: the 48 programs and six pairs (`inline/peer-race`; `inline/cx1-queue1` and
`inline/cx1-queue2`, CX1 with `queue 1` and `queue 2`; `inline/cx2`; `inline/cx1-valued`, CX1's race with an opaque
value in M; `inline/refused-retry`, a refused step whose handler called an external and `new` before the refusal,
made again with the same results), 29,542 runs, 79,389 comparisons, 2,775 external calls matched, no difference. (With
the rule of that time five runs of `inline/cx1-valued` ended on a deferral that waited for a settlement the run never
makes. Since section 6.7 P is taken there, and no run ends so.) `--late-settle` now compares `α` after every action,
also while settlements are held back, up to `G` (the messages the run's peer took whose settlement is held back): 88,069
comparisons, 13,135 with `G` not empty, no difference; a delivery the runtime defers (reason `receipt`), or a step it
refuses with `queue_full` while the run takes it, is checked to change nothing, and made again once the settlements held
back come (15 times, in `inline/cx1-queue1` and `inline/refused-retry`; none in the 48 programs; each attempt gets the
model's external results and `new` values afresh, and its calls are checked). `--late-settle --strict-g` plays, beside
the trace, the run the proof built before lemma F (each receipt held back placed where the runtime takes the message
off, `G` empty; on the pairs without externals), and compares `α` with it: it fails on `inline/cx2` alone (`env_send be
N` is not enabled), which the comparison up to `G` would have caught had it existed. On the 48 programs it fails in 31
(3,623 runs), each time on a step that run cannot make (a reply of the peer, `env_send`, while it holds the receipt of
what it answers), never on `α`; it tells the network's copies (`dup`) of a message from the component from the runtime's
by their provenance, and makes `lose`, `dup` and its held receipts on the message of the same id. `--findings` adds
three checks: CX1 in process (P received while B is in flight, as the model's run in which the peer took A, then B; B
stays until it settles), CX1 over HTTP (200 while B's answer is held), and CX2 (M and N received, `G = {A}` between
them, as the model's run). On the code before c2 (commit 41527f3), CX1's two checks fail (`queue_full`, HTTP 500), as do
two of test/brokers.ts's new checks.

**Since then**: the comparison of the peer's side (I6), and three pairs for what no other reaches: `inline/peer-loss`
and `inline/peer-reorder` (the runtime's configurations of a peer when the network loses a message to it, or its
messages overtake one another) and `inline/keyed-memo` (the memo of a `pure` external on a keyed port). With 2,000
states per program, as `npm test` runs it: 58 pairs, 7,089 runs, no difference, also with `--late-settle`.

**Since L0-F8**: twenty-one pairs `inline/rejected*`, `inline/closed*` and `inline/broker*`: a message crossed on a
queue seen whole, with `dedup`, with a `dup` budget, a copy of a rejected one, in one of two conversations, with an
instance per key, in an exchange, a late instant, a date outside its window, an opaque value on either kind of port, a
race whose runtime before the fix deferred and settled wrongly; the four ways to an opening that crossed; and a
broker's redelivery that crosses the answer, with its dead letter. Most are played over every run of the model up to a
depth, the others over written runs or 60 seeded walks. Beside them, 100 contracts generated from fixed seeds, each
over every run of at most 6 actions, and 40 with conversations, each over 80 seeded walks. Those whose component a
step refuses with a violation are left out: 43 of the 140. At least half of each kind must be played, and a fifth of
those must reject a message, so a change of the generator cannot empty the check. With 2,000 states per program, as
`npm test` runs it: 191 pairs, 89,639 runs, no difference; 207 runs end on a deferral that waits for a settlement the
run does not make (196 with `--late-settle`).

**With the rules of section 6.7**: 206 pairs: 112,395 runs, `α` compared 336,670 times and the peer's side of a queue
535,544 times, no difference. No run may end on a deferral, and none does. Of their deliveries that follow one another
on a queue, 20,051 come as a unit of more than one message, 3,153 of them with messages not taken beside others taken.
Sixteen of the pairs, `inline/reopened-*`, are of a contract timeout after which the conversation opens again (L0-F17):
on a port of each kind that can have one, a keyed one at both ends, the same message at 1, 3 and 70 timeouts in a row,
another opening, and a `queue_full` that the model gives; and a unit that crosses the opening of the timeout's handler,
or opens the conversation itself. The peer's real state must be one that `cfg` alone reaches, since the receipts come
from `cfg`: that `fol` reaches it does not count. With `--late-settle`, `α` is compared 356,011 times, 49,060 of them
with `G` not empty. The clause that some followed configuration holds every message in flight is gone, as rule 1 needs
none; that the mirror is followed is checked.

`--findings` has the checks that the walks do not make: a timeline value outside its window, also when the message
was deferred; a retry on record, alone and in a unit deferred; the bounds of lemma F on a rejected message sent early
(`queue`, and an opaque value); a broker's redelivery before and after the answer, also once the instance was stored and
read again; the closed conversation played to its end, in memory and over HTTP, where the client's 503 is a 200 once
More settles; rejected messages for ever; and the size of a side, counted as configurations, places and characters,
never as a time: 40 states with 256 messages in flight take at most 8,192 places, and 40,000 characters more than before
the first rejected message. A side past its bound tells later messages apart, and is as any other once all is settled
(`largeHeals`); an opening refused past `max` is handed again, or followed by another message, or waits for a settlement
(`refusedOpening`); a first conversation, on a contract where the start is the initial state alone, is received without
a wait, so that a start too wide is seen (`firstConversation`); two services over HTTP, one with a message deferred more
often than its sender's tries, and one behind it (`deferredBehind`); and a contract with too much work for the start
gets the widest one, and a common one does not (`startWork`). A unit whose own messages send past the bound, and leave
more conversations than it, is taken, with the notice of the conversations, and the next message waits (`unitsOwn`).
After a timeout of the component, the late reply of a closed exchange is stale in the one its handler opened, and an
instance with a side that went on past the timeout, as a version before stored it, goes on as a new one, also where the
timeout discarded nothing (`timedOut`). A side that a version before rule 5 stored is widened and marked by each way in
which an instance is read, one with the number of other rules too, and one of these rules is stored again byte for byte
(`storedSides`). Drained, such a store settles by the peer's answers as one of these rules does, over 200 rounds, with a
side of the same size (`storedRounds`). The pairs of 6.7 are compared with walks written apart from the runtime over
every contract of three states with one message each way, of two states with two, and of three with two where a state
has the messages of one end only, without conversations and keyed: at 386,547 points of the 4,704 whose messages never
cross, with messages of either end on their way, turned away, lost, or settled late, the side made again holds the peer,
and it is a widened one for the 9,782 whose messages may cross. The runtime itself is then played on some, over 3,152
walks in which an older version writes the store in turn, and settles nothing that the peer has not passed
(`storedPoints`). Each kind of port that the condition leaves out has a widened side (`storedWidest`), with a contract
timeout and a `loss` budget of either end. The gate
`peer-handoffs` of test/durable-runtime.ts starts `serveDurable` on such a store: the answer of a VIZ peer, which was
refused as `queue_full` three times and lost, is received; and a message that its client gave up within a `loss` budget,
and that arrives after later ones, settles nothing.
The bound of rule 3 is asked for with `queue` 2 and 100, for a message that settles what is in flight and for a refused
opening (`farAhead`, `pastBound`), and the room of rule 2 after a step within the step (`nestedRoom`). And the set
`Start(i)` is compared with 307 contracts, written or of a fixed seed, of eleven kinds (no
fault, late, `dedup`, `dup`, `loss`, `reorder`, a broker, its dead letter, an opening by either side, a contract
timeout at the component and one at the peer), each over 60 walks of the two sides written apart from the runtime:
each point that the walks reach is in the set. What a timeout discarded, at either end, comes there at any later time,
or never.

`--mutations` breaks the rules in 121 ways, each of which fails a check. It also runs every check with each bound at
its smallest (each side bounded at once; one message kept in order; the widest start): the code must then pass all those
that do not ask that nothing waits, as a bound may add a wait and never a loss.

**The peer by enumeration** (`test/peer-worlds.ts`, in `npm test`). Rule 6 was once proved, and passed by the walks
above, while it was false: the proof and the walks had the same picture of the network. So this test begins from a
definition of the peer that uses nothing of the runtime, and visits every world of it, not a sample. A world has the
component's state and the peer's, and what is on its way in both directions. The network keeps the order of what is
alive. A contract timeout, at either end, ends the conversation of its own end, and marks what that end has on its way
there as discarded: each such message may then come at any time, before or after any other, once or never. The handler
of the component's timeout may open the conversation again in its step. So may a message come that a sender gave up,
where the port has a `loss` budget. The peer has one state for the port, and may start again as the model's does. Where
the port has `key exchange`, there is also the peer that sends back the id of the exchange it reads.

A broker delivers again the message it sent last, or the one the component took last, at any time, until it takes, in a
state that has one, an `Ack` that the component sent after it took that message. One kind of port, with `dedup`, repeats
any message without its `Ack`, as a log that is read again does. The redelivery is a message on the network as any
other, so it may be discarded, given up, overtaken, or cross an opening; it moves the broker where its state sends that
message, and moves nothing elsewhere. One that moves nothing asks for no place of its own in the set: the runtime keeps
every configuration when it comes, so a place after it, such as that of a broker that passed the `Ack` first, is reached
by passes from one before it.

Asked in every world: where the component begins a conversation, or takes a message in one, the place of the peer (its
state, and which messages it has not passed) is one that the runtime's set holds; every message that the runtime takes
for received was passed by the peer; and the runtime takes what its contract has it take, so nothing waits. The first
is stronger than the second: a place that is missing is a receipt too many for some continuation. That is how L0-F18
was found, and the second fault of L0-F20. Where a side is made, the first is asked of the runtime's own functions, for
many contracts; the others are asked of the runtime itself, with its instances exported and read again at each step, on
every kind of port.

The kinds of port are 32: the three kinds of conversation, provided and required; `dedup`, where a copy is
answered from its record; dates, which may be outside their window; each budget; several budgets at once, with `dedup`,
with an exchange and with an instance per key; and the ten kinds of a broker. Three more are plain ports. *Not in these
worlds*: an instant or a timeline value (test/durable-l0.ts, `startWalks`, and test/honest-peers.ts play them), a copy
whose record is gone (`startWalks`), and a port with a request and its reply (test/durable-runtime.ts). A unit is no
kind of port: each message that comes to the runtime itself is also played as one of a unit, and must have the same
outcome and leave the same instance.

`npm test` has 2,384 contracts, 1,393,070 worlds and 324,954 comparisons, in about three minutes. In them are, over the
rules alone, all contracts of two states with one message each way on the six kinds without a budget, a broker,
`dedup` or dates, and one of 37 on the others; seven of the 6,949 of three states and five of the 22,972 of four, on
each kind; and 24 written ones, each the smallest that a mutation needs. On the runtime itself are, on each kind, one
to three contracts of two states, and the written ones. `--mutations` breaks the runtime in 57 ways, each caught: among
them, on each kind of port, a receipt of all that is in flight. Two rules are told apart from their absence by no
contract that was tried: that what the component's transport gave up is in the start (564 contracts), where what the
peer's gave up leads to the same places; and that the side of a broker after a timeout names no message, where rule 9
does.

*The room of a queue* (L0-F23) is asked of the runtime itself, with a queue of one to three, on 13 kinds, eight of them new, out of order or
with a `dup` budget: a step is taken only where the peer has passed so much that at most `queue` are left, in every world.
It was taken 27,862 times, and refused 6,663 times for want of that room. *By chance:* small contracts in full do not reach what
two messages of a kind on their way do. So each port out of order has also contracts of two to five states, with up to
three messages each way, made from a number (`random`), and in each 30 long walks in place of all worlds: three in
`npm test`, 400 in `--wide`. 17 of the 57 mutations are found by such a walk, one for each part of the counts of `f` and
`u`, with the number of the contract that finds it. *Its limit:* a walk is a sample. Mutations of the rule 9 of the start
were tried on about 200 contracts each and changed no answer (6.4b, "What is wider than it need be").
*A process that is killed* between the hand-off of a unit out of order and its settlement is in test/two-services.ts
(`killed`: `SIGKILL`, and another process on the same files), and a crash at each point in G1 (`out-of-order` of
test/durable-runtime.ts).

`--wide` has larger sizes in full. Before brokers, given-up messages, several budgets and rule 9 were in the test,
these were run in full, on each of 10 kinds of port, and no place was missing: every contract of three states with one
message each way (6,949), and those with at most 4 moves of four states with one message each way (2,410), and of three
or four states with two messages one way and one the other (3,858 or 4,199, for each way), with at most 3 messages of
the component and 2 of the peer in a world, one timeout at each end and one use of a budget: 254,730 pairs of a
contract and a port, 278,954,608 worlds, 69,728,978 comparisons. Then the 2,359 contracts of three states with two
timeouts of the component in a world, and the 147 of two states on the runtime itself, on the six plain kinds. The rows
for the new kinds were not run in full. Larger contracts, and longer worlds, are proved and not enumerated. The code
before L0-F17 was corrected failed in 257 of the 2,359 contracts of three states whose only timeouts are the
component's, and in 3,705 of the 6,949 with timeouts at either end, on a keyed port that the component requires.

**Honest peers at random** (`test/honest-peers.ts`, in `npm test`). The pairs above compare the runtime with runs of
the model. This one has no model: peers that keep a generated contract send what their own state allows, and take what
comes, at any time, through a network that may hold every message, every settlement and every redelivery for as long as
it likes. It asks four things. No message leaves the messages in flight unless its peer took it or the network lost it;
in memory, the point of each peer after its last send is one of the runtime's configurations; no message stays deferred
once the peers took what was sent and the settlements came; and a violation is one that the model gives: `Runs`,
written in the test apart from the runtime, follows the runs of the contract's two sides that have the steps taken so
far, and one of them must have the queue full, or the port at its `max`. The refused step changes nothing, and the walk
goes on; before, the first violation ended it in silence.

546 fixed seeds, over the fault forms (none, late, a timeline value, a date, a contract timeout, `dedup`, `dup`,
`loss`, `reorder`, `redeliver` alone, with `dedup` and with `loss`, `dead_letter`), on ports that the component
provides or requires, of the three kinds with a conversation or without, in memory and on the durable runtime, there
with units of two messages and restarts. A message rejected or refused may be handed again as it was; a client that was
turned away, or a broker after a dead letter, starts again. A broker delivers again at any time, whatever it has taken
(L0-F10). A unit is, for `Runs`, its messages one after the other: each has the outcome that some run gives it, and a
unit with a message that is not taken is handed again at once, and told the same. One walk of each program is four times
as long. Half of the walks run with a bound at its smallest, `PEER_KEEP` or the size of a side, or with a side of two
places, which is bounded with two messages in flight and then tells the next one apart. A contract timeout of the
component ends a conversation, and what it sent there still comes, behind the messages of the next conversation too, or
never does; where the component can open a conversation, the timeout's handler opens it again. Fourteen more contracts
are written for what a generated one seldom has, each with the beginning of a walk that reaches it. In all: 444
programs, 8,244 walks, 61,736 messages, 10,203 rejected, 6,172 refused, none deferred, 2,105 units of two messages, 174
of them with one taken and one not, 4,641 messages handed again, 3,768 violations, 3,499 restarts, 750 timeouts of which
440 opened the conversation again, and no failure. The number of deferrals is part of the check: it fails on another one
than the recorded none, so a wait that is longer than needed is seen. So is the number of messages that a later one of
their peer settled, 215: fewer would be a receipt no longer inferred, more one that needs a proof (eight came with
L0-F23, all on ports with a `reorder` budget, by the receipts of 6.4b, four of them with the points of a start kept
apart, and twelve violations went; before section 6.7 there were 1,297). With the start before the correction of rule 6 these walks had 186, where they had 212 after it: one
more is of a contract written since, and the other 25 are all of one, where the old set kept discarded messages among
the live ones, in a list that grew past `k`, and so held states that no peer has there. With up to 8 messages of the
component, 6 of the peer and 3 timeouts, no place of the peer of that contract is missing from the new set. It was 212
until L0-F19 and L0-F20: four of the five were implied by a broker's redelivery, which tells no more that the broker
passed what was sent, and one went with rule 9 of section 3. With ten times the seeds, before section 6.7: 4,276
programs, 77,184 walks, and no failure. The first run with that many had one, of the test and not of the runtime: `Runs`
counted one send for a message turned away and handed again on a port that keeps no id of it, where the model also has
the run with two (section 3, "Where nothing is added"; `viz run` gives the same violation for it).

With `--mutations` the test runs against the runtime with a defect put in it, 16 of them: those that an earlier form
of this test let pass (the bound of a side that keeps one state, a message past `PEER_KEEP` forgotten, no date in rule
4, no contract timeout in the start, a redelivery without an id not recognised, a required port that starts from the
initial state alone), and those of the messages not taken (a refused opening that drops the
configurations before it, a redelivery answered from its record that is not counted, a unit refused whole for a message
rejected in it, one that stops at that message, and a false violation), a followed run that starts again before it takes
the last message, and a side that goes on past the component's timeout, or begins there with the peer at the start
alone, or with the discarded messages before the next ones, or leaves the handler of the timeout less room than a new
conversation has. Each must fail a walk.

**Two services** (`test/two-services.ts`, in `npm test`). Honest peers take what comes. This test plays two VIZ
services on the two ends of one contract, each the peer of the other, and either may defer what the other sends. It
asks that every message on its way is taken, rejected or refused once all the others are; that a message leaves the
messages in flight only once it reached the other end, or a contract timeout of its own service ended the conversation
it was sent in, and no other; that a message that arrives is never a violation; and that the number of deferrals is the
recorded one: 40, all of one walk, played ten ways, in which a unit that is rejected in part comes four times to a port that is full,
and is taken once there is room. Over HTTP the walk asks for the status 503 of each. The walks written by hand are
those of L0-F12, of L0-F13 with each budget and without one, of L0-F14 for a timeout and for `max`, of L0-F17, where
what the first conversation sent comes after the timeout, after the next message, in a later step, or never, with `key
exchange`, and as a unit answered once the next one came, of L0-F18, of the four
programs of L0-F16, of that unit deferred, and of two exchanges of one port whose messages follow each other over HTTP;
the others are over 90 seeds, a third of the keyed contracts with a
contract timeout, half of these at the end that opens, whose handler opens the key again, and 45 seeds of programs
whose steps send up to three messages: units. *A unit is its messages* (L0-F16): each walk of the durable runtime is
played on the runtime in memory too, which gets the messages of each unit one after the other, and the two must be the
same step by step, with the same outcome for every message. They must also be the same as the walk in which the runtime in memory takes each unit as one (`receiveUnit`), and as
those with the durable runtime at one end and the one in memory at the other, in process and over HTTP (L0-F27). In all: 108 programs, 2,974 walks, 9,200 messages received,
1,359 rejected, 121 refused, 1,010 timeouts that fired, 55 discarded messages that never came, 326 units of several messages,
73 of them with one taken and one not, 116 of the walks over `serveHttp` and `serveDurable`, where the network between
the two holds each request and each answer as long as it likes. About 150 seconds; `--seeds N` plays more. L0-F15 is
played too, in its two ways, as an open item: the test fails if one no longer ends in its wait. Both adapters are
checked to pause before they send a deferred message again, and `serveHttp` to write a notice to standard error where
the host gives no `onNotice`. `--mutations` undoes the rules one at a time (no take, the wait at `max + 1` entries, no
timeout and no `max` of the peer, a unit refused whole, a unit cut at the message rejected, a side that goes on past a
timeout, an answer of a unit discarded that settles the next one, a timeout that drops the messages of every
conversation, the discarded messages before the next ones, a peer that tells exchanges apart, a timeout of the peer that
discards nothing, a unit deferred that is answered for the message rejected in it, a unit in memory that ends at a rejected message, no path for a unit in `serveHttp`, a 409 for a message of a durable sender, the exchanges of a port on queues of
their own, no pause, no notice): each fails.

What it does not cover: the runs are the model's, so the environment in them satisfies E1 to E5 and C4f by
construction (the test settles each message when the model's peer takes it, in that order, or later with
`--late-settle`); the findings were the cases where the real environment did not, and they have their own checks.
Thirteen programs reach the 20,000-state budget, so their runs are a prefix of the reachable space. The check runs the
runtime in process; the HTTP adapter is exercised by the checks of L0-F1 (HTTP), L0-F2 and L0-F3, by
test/conformance/adapter.ts, and by the conformance suite (`--http`).

## 9. For the integration into durable-proof.md

These are the places of durable-proof.md that L0's proof changes; the document is not edited here.

- **4.2, EA1.** "Nothing: a peer that sends outside its protocol is rejected (rule 4)" is not what the runtime does:
  its gate reads the component's side (`mv`), not the peer's (`ev`). With late sends and lazy receipts, a message the
  gate accepts is one that a peer which took the component's messages before it, and sent no message that was rejected,
  may send (the mirror of lemma F), so the theorem needs E1 above: a peer follows its contract. A peer that does not is
  then either rejected or taken as one that took what it had not (a premature lazy receipt, harmless as in L0-F3). An
  earlier version of this section said that the two sides of a contract move together once both queues are drained.
  That holds only while nothing is rejected: a peer whose message was rejected has moved, and the component has not
  (L0-F8).
- **4.4, `α`.** The queues to the component must be empty in `α` (late send), not "the messages that peers have sent
  ... that no committed step has taken"; the queues from the component hold what the transport has not settled and
  the runtime's lazy receipts have not (section 3), which, by the fix of L0-F1, is what the peer has not taken in
  every explanation of what the runtime saw. The durable runtime must keep the peer's side (I6) in its state, in the
  same transaction as the step, and the counters' origin (L0-F7) with the instance.
- **4.5, L0.** Replace the statement by Theorem L0 (5.3) with its environment E1 to E5 and the residue C4f (which,
  on the ports it names, is about a step refused with `queue_full` alone: lemma G), and the projection lemma by lemmas P,
  P', T and F. L1's "`apply` commits `r.state`" is T12. L4 (a) is lemma D and section
  6.5's copy cases.
- **4.6, case 3.** A peer's first send is `env_send` when the runtime takes the message, not when the peer sends it.
- **3.7.** The messages of a unit are taken one after the other in one commit, those rejected or refused past `max` too
  (L0-F16), and the observation commit of a unit deferred past the bound of its queue also holds the peer's side after
  the unit (section 3, "A unit turned away"); durable-proof.md says so now.
- **4.6, case 5.** A rejected original changes nothing of `α` but `now`. An earlier version of this section said that
  its `env_send` is not enabled, as only a peer outside its protocol sends it. That is wrong: a peer that keeps its
  contract sends it when a message of the component crosses it (L0-F8). In `ρ` it is an `env_send` and the `deliver`
  that rule 4 rejects, or no action, as the run that lemma F chooses has it; the peer's side counts both.
- **4.6, case 8.** "By L0 the model's step from `α(K)` is the same violation" holds for T11 only. A refusal for the
  host's error (`runtime.no_adapter`, `runtime.adapter_not_boolean`, `runtime.impure_answer`, a reentrant delivery; of
  its `fresh`, an error, `runtime.not_opaque` or `runtime.new_not_fresh`: T10), a thrown step (T9) and a refusal
  outside the date ranges (T3, a breach) are not model violations; they change nothing and are no action of `ρ`.
- **10.2 and 9.** Add L0-F1 to L0-F7 to 10.2, fixed, and to M2's row of section 9 the fixes and C4f; the durable
  runtime's publisher (3.5) must keep L0-F2's order per queue, its inbox the two deferrals of section 6.7, and its
  instances L0-F7's origin and the peer's side with its followed configurations (I6, lemma F).

## 10. For the reviewer

1. Check lemma P's list of reads against `Semantics.deliver`, `handle`, `fire`, `fireEntry`, `timeout`, `sendPlain`,
   `sendConv` and `observe`: nothing of `ev`, `last`, `fb` or a queue to the component other than the
   taken head.
2. Check I1 to I6 against every writer of `Instance` in `runtime/index.ts`, in particular I3 against `emit` (the
   `replayed` branch), `settleIn` and the lazy receipts' cut in `apply`.
3. Check that with late sends the model's `env_send` before each committed delivery is enabled: E1 for the protocol, I1
   for the queue bound, rule 4 of section 6.7 for a new conversation.
3'. Check `lazyReceipt` against section 3: that every receipt it settles is implied by every explanation (in particular
   the copy, redelivery and reordered cases of step 2), and I6 against `emit` (`peerSent`), `settleIn`, `peerClosure`,
   `peerNorm` and `prune`: that each keeps a point of every explanation in `cfg`, and that `peerNorm`'s bound only adds
   explanations (`f`). Check lemma F against `lazyReceipt`'s step 4 (`fol`, the filters on the cut, room and values,
   the room of rule 2 and the deferral of rule 3, section 6.7), `peerNorm` (the forced pass of a followed
   configuration), `peerRestart` and `peerRestarts` (the model's `tidy` forgetting a closed conversation), and
   `settleIn` (the counts `a` and `v` start at a settlement); in particular the placement of the early sends of `ρ_λ`
   and its room, the claim that an early send without opaque or ordered values on a port without `dedup` leaves `α` as
   without it, and the choice of the configuration of the least room at a refusal, with the openings left out of `ρ`
   there. Check lemma W. Check the message that is not taken (`peerNotTaken`): that both cases of an explanation are
   kept, that a configuration left out is reached from one kept, and what the model's `last` may hold. Check
   `peerRedelivers` and step 2's use of `rd` against the ways a broker's redelivery may leave, `turnedAway` against
   `receiveUnit`, that a bounded side covers the one before (`w`, `logOf`), and Lemma S against `peerPoints`. Check CX1
   and CX2 (`--findings`, test/brokers.ts) and the liveness condition of section 5.2.
3''. Check lemma G against `peerPassed`, `counted`, `less`, `joined` and `holdsAll`; (0) against every writer of `f` and `u` out
   of order (`peerNorm`'s forced drop, `peerClosure`, `lazyReceipt`, `settleIn`'s `never`, `peerPoints`), and `comesOnce`
   against the arrivals that E4 allows.
4. Check lemma R's claim that opaque values are read only by `===` and "absent from the state" (for `new`, the state
   before the step), including the memos, the `for each` monitors and the collections' order.
5. Check lemma D's claim that with empty queues to the component the model keeps at most the records of each
   conversation's `last` and `rd`, and the treatment of a copy of an older message as no action of `ρ`.
6. Run `tsx test/durable-l0.ts --findings` (and `--mutations`, and `tsx test/honest-peers.ts`) and check each check of
   a fix against the model's rule it cites, and `--late-settle`.
7. Check the lazy receipt (b) of section 3 and case T13 against `settleIn` (a settlement taken or lost, and the
   earlier messages of an ordered queue it settles first), and the fix of L0-F7 against every place the runtime reads
   or reports a timeline value (`observeLines`, `receiveIn`'s window, `absEvents`, `absoluteLines`, `snapshot`) and
   against the step function's `lineClocks` and `deliver`.
