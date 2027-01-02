# Item 3: native brokers, PO5 (the proof)

The proof gate of item 3 of the 0.2 design (docs/design/0.2-design.md, "3. Native brokers (D12)", obligation PO5).
It states what the checker does with a broker today, what "a broker as a built-in" means, PO5 as a set of precise
theorems, their proofs, the effect on the search (state count, order, PO18), how the result composes with the
runtime and the durable runtime, the rows it adds to the assumption ledger, the gates, the milestones, the open items
and the owner's decisions. **Status: M1 and M2 are built** (sections 15.1 and 15.2): the mode, the conditions, the
measurements, and layer B, on with `--brokers native` alone. F9' ([f9-redelivery-proof.md](f9-redelivery-proof.md)), the ledger of
the broker, landed after M2, approved by the owner with the results it changes. Sections 1.1, 1.3, 3.2 and 6 (layer B) are stated and measured
with it. **Sections 3.3, 3.4, 7 and 8, of layer C, and 15 are of the rules before it:** layer C is not built, and its proof has to be made again
first (OI-12). A proof that does not close stops its layer.

## 0. The results in brief

- **There is no broker component in 0.1.** The design says "in 0.1 a broker is a component of the standard library";
  precisely, `std/broker.viz` ships two contracts (`Deliver`, `Publish`) and no component, and the broker is the
  step function's generic peer of a `Deliver` port, constrained by its contract and by F9's freedoms (`redeliver`,
  `dead_letter`). That semantics, unchanged, is the reference `R` of this document (section 1; decision Q3).
- **Where the search spends its states.** Two sources, both measured (section 1.3): the conversations of a broker
  port are kept in the order they opened, so two states that differ only in that order are two states; and the
  broker's take of the component's `Ack` or `Nack` is a step of its own, which interleaves with everything else. On
  the queue worker with two jobs at once, 209,450 states fell to 11,790 when both were removed, before F9'. With F9' both sources are
  smaller (an answered job leaves the state, and the search takes some answers first), and the same program has 37 and 25.
- **"Native" is three layers, each with its own theorem** (section 2):
  - **A, a compact broker record** (an injective re-encoding): Theorem A, an isomorphism of the graphs. Everything is
    byte for byte the same, PO18 included, except the output's mode fields (`search.brokers`, section 10). Built only
    if a profile shows a gain over item 11's encoding (Q7).
  - **B, unordered conversations** (a symmetry quotient): Theorem B, a strong bisimulation. The same result, a
    violation met at the same level of the graph, fewer states.
  - **C, the broker takes the component's reply in the step that sends it** (a reduction): Theorem C, the same
    verdict with fewer states and a shorter counterexample, under conditions the checker tests (section 2.2).
- **PO5, restated** (section 4): with the native search on, `proved`, `unreachable_goal`, a violation and a cut's
  `inconclusive` are each reported exactly when the reference reports them, and every counterexample is a run of the
  reference, which `viz run` replays. The searched graph has at most the reference's nodes, and as many only under A,
  so the state count of a search that explores the whole graph is at most the reference's; a search that stops at a
  violation is compared by its verdict and its replay, not its count. The design's gate "identical verdicts and
  counts" holds for A; for B and C the counts differ by design, and the design's row is restated (Q1).
- **Nothing outside `viz check` changes.** `viz run`, the generator, the runtime and the durable runtime run the
  reference; every other obligation of 0.2 is stated against it, so none of their proofs moves (section 11).
- **Toward 0.4.** The broker machine of section 3.3 is the contract 0.4's native queue must refine (N5); layer B's
  lemma is a step, inside one component, toward N8's per-message-key cutoff; the gate that checks a bisimulation
  mechanically (G3) is the one 0.4's new forms need (section 12).
- **Open items** (section 16): the reply's take with `loss` or `dup` on the port (OI-2, with a proof sketch), time on
  a broker port (OI-3), symmetry on every keyed port (OI-4), `Publish` (OI-5), layer C with `pure` externals over
  opaque values (OI-7). Two questions on F9 itself are closed by F9' (Q8 (b)): a real broker redelivers a message whose
  `Ack` was lost, where F9 offered a reopening of the key instead (OI-1); and a message that always fails on a port with
  `dedup` and `dead_letter N` (`N` at least 2) never reached the bound (OI-8).

## 1. What 0.1 does: the reference broker `R`

### 1.1 The state and the rules

A **broker port** is a keyed `provides` port `p` with `redeliver on p` or `dead_letter N on p` in the faults (F9;
the typechecker requires a contract with `key`, `Ack`, and `Nack` for `dead_letter`). Its conversations live in
`cv[p]` of the state (`packages/vizlang/src/run/step.ts`, `Conv`), one per open message key, in the order they opened:

| Field | Meaning | Set by | Cleared by |
|---|---|---|---|
| `k` | the message key | the opening | the entry's removal |
| `o` | the component takes part (counts for `max`) | the delivery that opens it | its side reaching a final state; the dead letter |
| `mv`, `ev` | the component's and the peer's protocol states | the rules | reset to the initial state when final |
| `ci`, `co` | the queues to and from the component | sends, faults | deliveries, takes, losses |
| `last` | the client's last message (rule 8, `resend`) | `env_send` | the entry's removal |
| `rd` | the message that the broker keeps (F9') | each send of the broker | the taking of its `Ack`; the dead letter |
| `nk` | the broker's sends of `rd`, at most `N`; `N + 1` once the last `Nack` is taken: *due* (`dead_letter`) | each send, the taking of the last `Nack` | with `rd` |
| `g`, on a message in flight and on `last` | the broker is done with its message: *stale* | the taking of an `Ack` or of the last `Nack`; the dead letter | never; the message goes |
| `gu` | the same mark on the conversation that the component is in: its answers are stale | as `g`, or the delivery of a stale message | the component's taking of a message without the mark; the end of the conversation |

The broker's moves are the generic peer's moves on its contract, plus F9's:
- `env_send p[k] Job(v)`: any body the search offers (values present, or new), whenever the peer's state allows it;
- `env_receive p[k]`: the broker takes the head of `co` (its "take" of the component's reply); it moves `ev`, has no
  event, and once `ev` is final it resets;
- `redeliver p[k]`: the broker sends `rd` again, or, when `nk` has reached `N`, gives it up with `p~DeadLetter`; when it may, and
  what the answers do, are the rules of section 1 of [f9-redelivery-proof.md](f9-redelivery-proof.md);
- on a `dedup` port, the delivery of a copy whose message id has a record (a redelivered copy and a `dup` copy carry
  their message's id) runs no handler: `deliver` pushes the recorded replies into `co` and returns `replayed`;
- after every step, `tidy` removes an entry whose component is out (`o = 0`), whose queues are empty and which has no `rd`, and
  drops the `dedup` records no copy can reach. In the search, an entry with nothing but its `rd` may lose its key and its opaque
  values, or go whole (section 3 of the same note).

The checker for programs with keys (`exploreKeyed`, `src/check/keyed.ts`) stores each state by its canonical form
`κ(s)`: opaque values and message ids renamed `#1`, `#2`, … by first appearance in a fixed traversal, ordered values
by rank, map entries sorted. The traversal visits `cv[p]` in its stored order.

### 1.2 What the design calls "the library component"

F9 (docs/design/0.1-language.md) fixed native support's semantics as "the library contracts plus these freedoms",
and the design's PO5 asks for a bisimulation with "the library component it replaces". No VIZ component plays the
broker in 0.1, and none can be composed with the user's component before 0.4 (N8). The reference of this document is
therefore **`R`: the step function's semantics of a program with broker ports, as above**. The library contracts stay,
and `R` stays in the checker as a mode (section 10), which is the design's "the library component stays, as the
reference". Q3 asks the owner to confirm this reading and to correct the design's sentence.

### 1.3 Where the search spends its states (measured)

A scratch explorer over the step function (breadth-first, the checker's canonical form `κ`, the values present plus
two new ones, every external result and `for each` choice) counted the states of the broker programs four ways: `R`;
`B`, each state replaced by the least `κ` over the orders of its conversations (one state per orbit, so the same
count as with `ρ` of section 3.2, which takes the least over the sorted orders); `C`, the broker's takes of the
component's replies made at once, in the step that sends them; and both. Its `R` column reproduces the checker's
count where the checker explores the whole graph; for a violation it finishes the level of the first one, where the checker stops
at it. M1 made the explorer a test tool (`test/broker-explorer.ts`, run by `test/broker-measure.ts`), whose counts these are, with
the rules of F9'. The first queue worker keeps its count in a component `per` key, so `max` does not matter to it. (`C` is what
the closure of section 3.4 would store on these programs, a measurement and no claim: OI-12.)

| Program | `R` | `B` | `C` | `B` and `C` | verdict (the same in every column) |
|---|---|---|---|---|---|
| queue worker, `dead_letter 3`, `max 1` | 42 | 42 | 22 | 22 | proved |
| queue worker, `dead_letter 5`, `max 1` | 74 | 74 | 38 | 38 | proved |
| queue worker, `dead_letter 2`, `max 2`, property `kept` of the conformance case instead of `handled` | 37 | 37 | 25 | 25 | proved |
| queue worker, `dead_letter 3`, `max 2` | 42 | 42 | 22 | 22 | proved |
| always-nack worker, `dead_letter 3`, `max 2` | 1,768 | 783 | 428 | 211 | violation of `handled`, at level 10 (`R`, `B`), 7 (`C`) |
| conformance case `broker`, `max 1` | 70 | 66 | 52 | 52 | violation of `handled`, at level 7, 5 |
| conformance case `broker`, `max 2` | 845 | 367 | 417 | 209 | violation of `handled`, at level 7, 5 |

Before F9' the same seven rows had 1,206, 2,322, 209,450, 92,028, 20,200, 283 and 2,779 states in `R`, and 284, 548, 11,790,
4,345, 1,181, 103 and 179 with both layers; most of that was orders of jobs that were answered. A worker that answers in a later
step is where layer B matters now: with `max` jobs that are alike `R` has (3^(max + 1) - 1) / 2 states (compared up to `max 8`:
9,841), and `B` 165; at `max 12` `B` has 455 (`test/brokers-orbit.ts`).

These numbers are evidence for the design, not part of any proof; section 15.1
has those of the whole corpus.

## 2. What "a broker as a built-in" means

### 2.1 The three layers

The native broker is a way for `viz check` to search `R`'s graph with less work. It is not a new semantics: every
layer is a function of `R`'s states and steps, and each is proved against `R`.

- **Layer A, the broker record.** A broker conversation is stored as a fixed record instead of the general
  conversation: `mv` and `ev` as indices of the three states of `Deliver`, `o` as a bit, `nk` in `0 .. N - 1`, at most
  one message per queue (Lemma C0 shows it under layer C's conditions; under A alone the queues stay lists), and
  `last` and `rd` as one body with two flags when they are equal (they differ only between a new `Job` after a
  `Nack` and its delivery). The encoding is injective and the search order unchanged.
- **Layer B, unordered conversations.** The canonical form of a state is the least `κ(π·s)` over certain permutations
  `π` of the conversations of each broker port that put them in the order of their signatures (section 3.2). Two
  states that differ only in the order of their conversations, and in the names that order gives to values, are one
  state.
- **Layer C, the take in the same step.** After every step, the broker takes every pending reply of a broker
  conversation at once (the closure `cl`, section 3.4). The states in which a reply waits for the broker are never
  stored; a counterexample lists the takes as `env_receive` steps, so it stays a run of `R`.

### 2.2 Where each layer applies

The checker decides per port, before the search, and says which ports are native and why the others are not (the
JSON of section 10). A port that fails a condition is searched by `R`, with no claim made for it.

- **NB (layer B).** `p` is a broker port, its contract has no timeout, and no message of it carries an instant or a
  timeline value (so no clock lives in a conversation of `p`).
- **NC (layer C).** NB, and:
  - (c1) the contract is `Deliver` of `std/broker.viz` up to the name and fields of `Job`, the names of the types, and
    `queue`;
  - (c2) no `loss`, `dup` or `reorder` budget covers `p`, and the contract is not `order none`;
  - (c3) *replies only*: every send on `p` is written in a handler of a message of `p` and goes to that handler's own
    conversation (`send p[m]!…` with `m` the handler's key binder, not assigned in the handler); a check on the
    syntax tree;
  - (c4) the program has no time: no timer, no timeout, no instant, no timeline and no date clock;
  - (c5) no `pure` external of the program has an argument of an opaque or ordered type. `tidy` calls `forget`, which
    drops the memo entries whose opaque or ordered argument is nowhere else in the state, *before* it removes the
    entries of `cv`; so when a conversation's `last` holds the only reference to `x` and the memo has an entry for
    `f(x)`, an unrelated step then the take keeps that entry (the take's `tidy` sees `x` before removing the
    conversation), while the take then the step drops it (the step's `tidy` no longer sees `x`): two different
    canonical states, and Lemma C1 fails. Under (c5) `forget` drops nothing, so the memo does not depend on the order.
    The memo case is open item OI-7.
- **Layer A** applies to every broker port whose contract is `Deliver` up to (c1).

| Broker row of the spec | Declaration | A | B | C |
|---|---|---|---|---|
| queue, at-least-once, no order | `order none`, `redeliver`, `dup N` | yes | yes | no (c2) |
| FIFO queue with deduplication | `order fifo` per key, `redeliver` | yes | yes | yes, without `loss` |
| partitioned log (an approximation, D-MSG-4) | `order fifo` per key, `redeliver` | yes | yes | yes, without `loss` |
| any row with `loss` on the port | | yes | yes | no (c2; OI-2) |
| the durable profile (`dup` on every port) | | yes | yes | no (c2; OI-2) |

The design's "bisimulation proof per variant" is this table: the variants differ only in the declarations each
condition reads, so one theorem per layer covers every row it marks. (C also needs (c3) to (c5), which are conditions
on the program, not on the row.)

## 3. Definitions

### 3.1 The graph and the verdict

For a program `P` and options, `G_R` is the graph the keyed checker builds: nodes are canonical forms `κ(s)` of the
states reachable from the initial state; for a node, its **successor list** is, for each action in the order
`enabled` lists them and for each run of it (external results, `for each` choices, orders of a loop) in the order the
search lists them, one of: an edge to `κ(t)`, a step violation `(kind, property)`, or a cut (PO9).

Only these decide a verdict, so they are the **observations**:
- of an edge: none, a step violation `(kind, property)`, or a cut;
- of a node: `checkState` (an `obligation` with its property, a `deadlock`, or none) and the goal positions.

Monitors live in the state, so a property's verdict is read through these. The **verdict** is the rule of 0.1 and
PO9 over a breadth-first search: the first observed violation, otherwise `inconclusive` if a cut was met, otherwise
`unreachable_goal` if a goal is never complete, otherwise `proved`; a state budget reached first is `inconclusive`.
The **level** of a node is its distance from the initial node.

### 3.2 Symmetry (layer B)

For a state `s` and a permutation `π = (π_p)` of the entries of `cv[p]` for each broker port `p` under NB, `π·s` is `s`
with those entries reordered. The **signature** of an entry is what renaming does not change: its protocol states (`mv`,
`ev`), `o`, the names and shapes of the messages in its queues, `last` and `rd` with their opaque values and message ids
left out and each ordered value written as its rank name, `nk` and the marks `g` and `gu`; signatures are ordered by their text. The
rank name of an ordered value is the name `canonical` gives it, `~r·(ow + 1)` for its rank `r` among the distinct
ordered values of the whole state, and the text `sortEntries` sorts a map's entries by; ranks do not change when entries
are permuted or when ordered values are renamed preserving their order (which `κ` does not see). Raw ordered values
would break this: the text order of the raw values is not their rank order (`"~10" < "~8"` but `"~3" < "~5"`), so two
states with one `κ`, one with the bodies `8, 10` in two entries and one with `3, 5`, would sort their entries in two
orders and get two representatives (checked with `canonical` of `keyed.ts` on such states: two representatives with raw
values, one with rank names; and `ρ(ρ(s)) ≠ ρ(s)` with raw values, since `ρ(s)` holds rank names). `π·s` is *sorted*
when the entries of each such port are in the order of their signatures. The **representative** `ρ(s)` is the least `κ(π·s)`
(by the canonical key's bytes) over a set `S(s)` of sorted arrangements, which the *colors* below make as small as they can. It
is in the orbit of `s` under the permutations and the renamings, and equal for every state of that orbit (Lemma B2).

*The colors.* A **name** is an opaque value or a message id. The *held names* of an entry are those of its key, its queues,
`last` and `rd`, in that order, so entries of one signature hold as many. A coloring gives each entry of `cv` and each held
name a number; it is a *refinement* of another when it keeps every strict order between two numbers.
1. At first an entry's color is its port, then its signature (on a port whose entries keep their order: its place). A name's
   color is where the rest of the state holds it: its number in `κ` if the variables, the queues of the ports without keys,
   their last messages or the monitors hold it; the instance; the `dedup` records by their places; the sets of used keys and those of forgotten keys (`wk`);
   the memo entries, by external, result and argument.
2. *Refining*: a name's color is made finer by the colors of the entries that hold it and the places where they do, and an
   entry's by the colors of the names it holds, until neither changes.
3. If every entry has a color of its own, the order of the colors is an arrangement of `S(s)`. Otherwise let `T` be the
   entries of the least color that two of them have. For **each** entry of `T`: it alone gets a color just before the others
   of `T`, and 2 and 3 go on from there.
4. Two entries `a`, `b` of `T` are *exchanged by the state* when the map that exchanges their held names place by place is
   well defined, moves no name that the rest of the state holds in a fixed place (all of 1 but the used keys, `wk` and the memo),
   and takes the entries, with their colors, the used keys, `wk` and the memo to themselves, each as a set. Then 3 needs only one
   of `a` and `b`; and when each entry of `T` is exchanged with the next, by a map that moves no name of the other entries
   of `T`, any one order of `T` (Lemma B3).

Most ties end in 4 at once: jobs that differ only in a key and a body that nothing else holds. Where an entry's key is also
in a `dedup` record, 1 and 2 tell them apart. What is left to 3 are entries that name each other (a body that is the key of
another job, or its own).

*The bound.* 3 can still give many arrangements: telling such states apart is as hard as telling graphs apart, and no
polynomial way is known. So a state may have at most 120 of them. At the first state with more, the search stops, and the
program is searched again from the start by `R`, with the reason in `search` (section 10). No verdict comes from the search
that stopped, so nothing has to be proved of it: the result is `R`'s, byte for byte. Going on with some arrangement of that
state would be sound too, but `|G_N| ≤ |G_R|` would not be proved. The work on one state is so at most 120 paths of at most
as many choices as there are entries, each with one round of 2 and 4, whose time is polynomial in the size of the state. The
colors are numbered from 0 after each choice, so they stay below the square of the number of entries: 48 pairs of like jobs,
each split by a product of the colors alone, passed the exact integers, and the search did not end.

`ρ` is not the least `κ` over all the permutations. `κ` names values by first occurrence, and the variables, the port
queues and the monitors come before `cv` and may name keys first; in each entry the key comes before the protocol
states. So with a variable holding the key of an entry `A` whose signature is after that of an entry `B`, the order
`A, B` gives `cv` the keys `#1, #2` and the sorted order `B, A` gives `#2, #1`: the unsorted order has the smaller `κ`.
(Checked with `canonical` of `keyed.ts` on such a state: the least `κ` over both orders is `A, B`'s, the least over the
sorted ones `B, A`'s.) Restricting to the sorted orders keeps the representative a function of the orbit, which is all
that Lemma B2 and Theorem B need, and leaves only the orders inside classes of equal signature.

### 3.3 The broker machine

(Of the rules before F9', as sections 3.4, 7 and 8: OI-12.)

For a conversation of a port under NC, the reachable values of `(mv, ev, ci, co, rd, nk)` follow one small machine,
which Lemma C0 proves:
- *ready*: `ev = Ready`, queues empty; the broker may send `Job(v)` (a new message) or, with `rd` set and `nk < N`,
  redeliver `rd`;
- *offered*: a `Job` (original or copy) in `ci`, `ev = Working`; it is delivered (rule 5), rejected (rule 4), on a
  `dedup` port replayed from its record (a copy: to *replied* when the record holds the handler's `Nack`, back to
  *handling* when it holds no reply; at `nk = N` a `Nack` replayed is the dead letter, and *replied* has `o = 0`) or, for a
  copy, discarded with the dead letter. Every delivery but the discarded one counts in `nk`;
- *handling*: `mv = Working`, queues empty, the component has not replied (its handler sent nothing); only
  `redeliver` moves it: while `nk < N` a copy, which the component's protocol rejects, or on a `dedup` port is replayed with no reply; at
  `nk = N` the dead letter, to *given up*;
- *given up*: `mv = ev = Working`, queues empty, no `rd`. No handler answers any more (c3), so nothing moves it;
- *replied*: the component's `Ack` or `Nack` in `co` (sent by its handler, or replayed from a `dedup` record),
  `ev = Working`, `ci` empty; only the take moves it, to *ready* (after `Nack`) or to the removal of the entry (after
  `Ack`, or after the dead letter).

Under NC, this is all of `R`'s broker that the component can meet on the port. Section 12 uses it.

### 3.4 The take and the closure (layer C)

For a conversation `c` of a port under NC whose `co` is not empty, `τ_c` is `env_receive p[k]` on it. `cl(s)` applies
`τ_c` to `s` for every such `c`, by port order and then by key, until none is enabled. Lemma C3 shows that `cl(s)` does
not depend on that order and that one round suffices. A state is **closed** when `cl(s) = s`.

### 3.5 The native graph `G_N`

`G_N` is the breadth-first search from `ν(s₀)`, where `ν = ρ ∘ cl` (each part only where its layer is on; `ν = κ`
with both off), and the successor list of a node `r` is `R`'s successor list of `r` with every edge target `t`
replaced by `ν(t)`. A node is stored at its first occurrence, as today. Layer A changes how a node is stored, not
which.

## 4. PO5, stated

**Theorem A (isomorphism).** With layer A alone, the encoding `e` is injective on `R`'s states, `e(κ(s))` is computed
from `κ(s)` and decoded back to it, and the search visits the same nodes in the same order. So `G_N = G_R` up to `e`:
the verdict, the state count, the counterexample and the order of the search are byte for byte those of `R`.

**Theorem B (bisimulation).** Under NB, the relation `{(κ(s), ρ(s))}` is a strong bisimulation between `G_R` and
`G_N` with layer B that preserves the observations: related nodes have equal node observations, and for every edge
of one with an observation there is an edge of the other with the same observation, to related nodes.

**Theorem C (reduction).** Under NC, with layer C (and B where NB holds):
- (soundness) for every path of `G_N` there is a path of `G_R`, with the takes of each closure written out after
  its step, with the same observations on its edges and its last node (section 9 builds it);
- (completeness) for every path of `G_R` there is a path of `G_N` with the same edge observations in the same order,
  ending in the representative of the closure of its last node;
- every node of `G_R` whose `checkState` observation (an obligation or a deadlock) is not none is closed, hence (up
  to `ρ`) a node of `G_N`; and every node of `G_R` has the goal positions of its closure, which is (up to `ρ`) a node
  of `G_N`. A node with a pending reply can have a completed goal (`goal g: reach jobs!Ack` completes when the handler
  sends `Ack`, and the reply waits for the take), so goal positions are preserved through the closure, not by
  closedness.

**PO5 (the corollary for verdicts).** For every program and options, with the native layers on where their conditions
hold:
1. `G_N` has a violation of `(kind, property)` iff `G_R` has one; `G_N` has a cut iff `G_R` has one; a goal is
   completed in `G_N` iff in `G_R`. So `proved`, `unreachable_goal`, a violation and the `inconclusive` of a cut are
   each the native result exactly when they are the reference's, when neither search stops on its state budget (the
   search's, or the counterexample's rebuild past a cut, section 9).
2. The violation the native search reports is one `R` has (the counterexample proves it, item 4); with B and without
   C, it is met at the same level as `R`'s first violation (the number of steps may differ by one: Corollary B). Which violation is reported, when several share the first
   level, follows each search's order (Q5).
3. `|G_N| ≤ |G_R|` (the nodes of the reachable graphs), with equality under A alone. The checker's `states` is the
   number of nodes stored when the search stops: a search that ends in `proved`, `unreachable_goal` or a cut's
   `inconclusive` has stored the whole graph, so there `states(N) ≤ states(R)` (without time: Corollary B, OI-10). A search that stops at its first
   violation has stored a prefix of its order, which B and C change, so no bound holds between the two prefixes and
   none is promised (under A alone the orders are the same, and so are the counts). If the native search exhausts its
   state budget, `R` has more reachable states than the budget; the converse does not hold, so a reference
   `inconclusive` of the budget may become a verdict in native mode.
4. Every native counterexample, expanded (section 9), is a run of `R` that ends in the reported violation, and `viz
   run` replays it. A rebuild that meets more cut runs than the state budget reports no counterexample: the
   result is `inconclusive` with `limit.trace_rebuild`, naming the violation found, as the reference mode does.

The design's PO5 says "bisimilar". Theorems A and B meet it literally; Theorem C is a reduction that preserves the
verdict, not a bisimulation, because a pending reply hides a node observation (a state with a reply in flight is
never checked for an obligation or a deadlock, its closure is). Q1 asks the owner to accept PO5 as stated here.

## 5. Proof of Theorem A

`e` maps each field of a broker conversation to a fixed slot and leaves the rest of the state to item 11's encoding.
It is injective: every field is kept, the shared body is kept once with the flags that say where it also stands, and
the queues are lists. `κ` runs on the decoded state, so `e(κ(s))` is the code of the same canonical form, and two
states are one node iff their canonical forms are equal, as PO18 requires. The search, `enabled` and `step` read the
decoded state; so each node's successor list is the same list, and the breadth-first order the same. ∎

This is PO18's own argument (item11-encoding.md section 4) with one more field layout; its gate is PO18's.

## 6. Proof of Theorem B

**Lemma B1 (equivariance).** Under NB, for every state `s`, every permutation `π` and every action `a` enabled at
`s`, `a` is enabled at `π·s` and its runs there give, in the same order, the same observations and successors `π'·t`, **up to the order of the `dedup` records**,
where `t` are the successors at `s` and `π'` is `π` on the entries that remain, with a new entry at the end in both;
and `checkState(π·s) = checkState(s)`, with the same goal positions.

*Proof.* No rule reads the position of a conversation, only its key:
- `convIndex` finds a conversation by key; `env_send` to a new key appends it; `tidy` removes entries and keeps the
  order of the others;
- the refusal beyond `max` and the component's `too_many_conversations` count the entries with `o = 1`; the opening
  of the peer counts the entries (`cap`); `checkState` asks whether some entry has messages in flight, some peer can
  send, some entry owes a reply;
- `freshId`, `freshValue` and the values the search offers are sets of the values present (before the step);
  `introduce` (the `for each` choices) reads the action's values and the set of values present;
- a waiting message that the search keeps without its key (F9') is one of a kind: each step sorts them by their text, a return is
  offered once for each kind, and names the first of it. Which one is the first differs in `π·s`, and the message does not (Lemma M6 of f9-redelivery-proof.md); and the answers that the search takes first are offered for every
  conversation that has one, not for the first (section 4 of f9-redelivery-proof.md, Lemma T);
- **the fourth of a kind.** Of the messages of one text the first three of the list stay, so `s` and `π·s` may keep different ones. By Lemma M6 they are equal but for ids. But their *records* may stand at other places of the list of records, which the stored form keeps as it is. That is the exception in the lemma. That order is read by nothing (Lemma M8 there);
- *the keys of forgotten messages, `wk`.* Whether a message is forgotten is asked of the *set* of the names in the rest of the state and of its own fields, so the same keys go in, and one stays while that set has it and no conversation of the port does. It is read by membership in three places: the marked step for a new message, the refusal of the unmarked one, and the keys that a
  return may have. The stored form sorts it, by names given before: a key stays in it only while something else has its name;
- *the marker of a forgotten mark, `wl`,* is one bit for a port, set whichever message left it. It holds no name;
- the `dedup` records are found by port, key and id; the monitors and the goals read events, which name keys by
  value;
- a handler sees no conversation, only the key it is bound to;
- renamings of values commute with the step, which the keyed checker already relies on (docs/spec.md, "What the
  checker explores with keys");
- under NB no conversation of `p` holds a clock, so no zone names an entry by position.
- the component is written in the language, so this list is all it does. The code of a host's own component is not in the
  audit: NB fails for it (found while M2 was built);
The order of `enabled`'s list follows the entries, so `π` permutes the actions of `p`; the runs of one action do not
depend on other entries. ∎

The proof is an audit of `step.ts` and `keyed.ts`; the reviewer checks it (section 18), and G4 checks it on every
state of the corpus.

**Lemma B2.** Take the list of the `dedup` records as a part of the state with its order. `ρ(s) = ρ(π·s)` for every `π`; `ρ(s) = ρ(s')` for every renaming `s'` of `s` (opaque values and message ids by
any one-to-one map, ordered values by one that preserves their order: the states with `κ(s') = κ(s)`); and `ρ(s) = κ(σ·s)`
for some `σ`, so `ρ(s)` is a state of `R` in the orbit of `s`. *Proof.* The signature of an entry does not depend on its
position or on the names of values: it leaves out opaque values and message ids, and writes each ordered value as its rank
name, and the ranks are those of the set of ordered values of the whole state, which neither a permutation of entries nor an
order-preserving renaming changes. (An entry of a waiting message without its key has "none" for the key and for its opaque and ordered fields, so it holds no name but its message's id; the mark of the kept message is in the signature.) The same holds of the colors of 3.2: step 1 reads the places of a name in what neither
changes, and in a number of `κ` that comes before `cv`; step 2 reads multisets of colors; and every choice of step 3 (the
least color with two entries, then each of its entries) is by colors alone. Take step 4 away for now. Then an isomorphism of
two states (a permutation of the entries with a renaming) takes the colors at each step for the one to those for the other,
so the arrangements of `S(s)` and of `S(π·s)` are the same set (as states, `π'·s = (π'π⁻¹)·(π·s)`), and those of `S(s')` are
the renamings of those of `S(s)`, arrangement for arrangement. Step 4 leaves out only arrangements whose `κ` another one
kept has (Lemma B3), so the least `κ` is the same with it. (`κ` also puts the entries of a collection, the memo and the used
keys in an order of its own, so a state with `κ(s') = κ(s)` may differ from `s` in those orders as well as in names. The
lemma holds for it: the signature does not read them, and `π'·s'` differs from `π'·s` in the same way, so their `κ` are
equal.) `S(s)` is not empty, and its arrangements are sorted, since the first colors are the signatures and each step
refines. So the minimum ranges over the same set for `s` and `π·s`, and over a set with the same `κ` values for `s'`
(`κ(π'·s') = κ(π'·s)`, as `π'·s'` is a renaming of `π'·s`); and `κ` renames values without changing the order of entries. ∎

**Lemma B3 (exchanged entries).** Let the state exchange `a` and `b` of `T` at a coloring `C`. The arrangements that step 3
reaches from `C` with `a` first and those with `b` first have the same `κ`. If the state exchanges each entry of `T` with
the next one, and no name of another entry of `T` moves, all the orders of `T` give the same `κ`s in the end. *Proof.* Let
`θ` be the exchange of the names. It is one to one, it moves no name in a fixed place, and it maps the set of the entries
with their colors to itself, so it gives a permutation `σ` of the entries with `θ(e) = σ(e)` that keeps `C`, with `σ(a) = b`
(their names are exchanged place by place, and the rest of them is one signature), and `θ` maps the used keys, `wk` of each port and the memo
to themselves (`wl` holds no name). So `θ` with `σ` is an automorphism of the state that keeps `C`: it takes the arrangements reached with `a`
first to those reached with `b` first (the steps read colors only), and an arrangement and its image differ by the renaming
`θ` alone, which `κ` does not see. For the second part, the automorphisms that keep `C` form a group, whose action on `T`
has the exchange of each neighbor pair, which leaves the rest of `T` in place, so every permutation of `T`: any order of `T`
is taken to any other, with the arrangements reached from it. ∎ (That the rest of `T` stays is needed. Four jobs whose
bodies are each other's keys two by two, `1` with `2` and `3` with `4`: exchanging `1` and `3` exchanges `2` and `4` too,
every neighbor pair is exchanged by the state, and yet the orders `1 2 3 4` and `1 3 2 4` have two `κ`. The first version of
the code took one order there; the states made at random found it.)

A test of step 4 that misses an exchange only leaves more arrangements to try. When every tie ends in the second part of the
lemma, every sorted arrangement has one `κ`, so the colors of 1 and 2 are not computed: the code tries this first.

*Proof of Theorem B.* Let `κ(s)` be a node of `G_R` and `ρ(s) = κ(σ·s)`.
- If `κ(s)` has an edge with observation `o` to `κ(t)`, Lemma B1 at `σ` gives an edge of `σ·s` with `o` to `σ'·t`,
  which `G_N` stores as `ρ(σ'·t) = ρ(t)` (Lemma B2): `κ(t)` and `ρ(t)` are related.
- If `ρ(s)` has an edge with `o` to `ν(u)`, it is an edge of `σ·s` to `u` in `R`; Lemma B1 at `σ⁻¹` gives an edge of
  `s` with `o` to `t = σ''·u`, and `ρ(t) = ρ(u)`.
- Node observations are equal by Lemma B1.
The relation contains the pair of initial nodes. ∎
*With `dedup`,* B1 gives the successors up to the order of the records. So relate `κ(s)` and `ρ(s″)` where `s″` is `s` up to that order: two states that differ in it alone have the same observations, and successors that again differ in it alone (Lemma M8 of f9-redelivery-proof.md, in both directions), so the wider relation is a bisimulation too.

**Theorem NB for `--brokers native`.** The three statements of Theorem NB (f9-redelivery-proof.md, 4.1) hold for a search with layer B, on ports with `order none` too (that turns off layer C alone). *Proof.* The layer compares the search with itself, one state for each orbit, so Theorem B is applied to the search with all that it forgets. Bisimilar searches meet the same kinds of failure and the same goals. The trace of a native
search is rebuilt as a trace of the search without the layer (section 9), so Lemmas X, M2, Q and R speak of it as of any other, and `viz run` replays it. A failure without a run sends the native search on, and to its second search, as it does the reference; there nothing is forgotten, `wk` and `wl` are empty, and Theorem B is applied as it is. When a state passes the bound of the orders the reference
searches from the start, so nothing is concluded from the native search. ∎ (Which failure is named first, and which 20 without a run are tried, may differ in the two modes. No statement depends on it.)

**Corollary B.** Bisimilar nodes have paths of the same lengths to the same observations, so the first level at
which each violation, cut, obligation, deadlock or completed goal is met is the same in both graphs. `G_N` has one
node per orbit of reachable states, so `|G_N| ≤ |G_R|`, with equality iff no two reachable states are in one orbit.
A search that stops at a violation stores a prefix of each order; the bound is on the whole graphs (PO5 item 3).
**On a port with `dedup` this is up to the order of the records:** two reachable states of one orbit may be stored as two when that order differs, so `|G_N| ≤ |G_R|` is not proved there (OI-13). It is a cost and no verdict, and no program was found with more native states.

**The level is not the length of the counterexample** (corrected with M2; this document said "the same length"). A check on a
state reports at the node itself, a step violation one step after it, and both can be first met at one level. Which of
them is reported follows the order of the actions, which follows the order of the conversations, which B changes. So the
length may differ by one, in either direction. The program: a handler that, for two bodies in one order, sends a `Nack` that
a property forbids, and in the other order leaves a `read` with no value. The reference reports the property with 5 steps and
the native search the read with 4, or the reverse with the bodies exchanged; both are violations of `R` and both replay.
`test/brokers-orbit.ts` has both. No random program showed it (some 2,300 were checked).

**With time on another port.** Section 3.1 defines a node with no zone. With time the search also drops a state whose zone
is inside a stored one (D3), so the states it stores depend on the order in which it meets them, which B changes. The
bisimulation holds between the states with their zones, since a permutation of conversations with no clock leaves the zone as
it is. So the result and the first level are the same, but `states(N) ≤ states(R)` is not proved for a program with time (OI-10).

## 7. Proof of Theorem C

All of this section assumes NC for the ports it names; other ports are searched as in `R`.

**Lemma C0 (the machine of 3.3).** In every reachable state, each conversation `c` of a port under NC is in one of the
five situations of section 3.3. In particular `|co| ≤ 1`; `ci` holds at most one message; and when `co` is not empty,
`ev = Working` and `ci` is empty.

*Proof.* By induction over the steps. The initial state has no entry. An entry is created by `env_send Job` from *ready*
(to *offered*). From *offered*, a delivery that the component's protocol takes (`mv = Ready`) runs the handler; by (c3)
every send on `p` in that run goes to `c`, and by `Deliver`'s protocol at most one of them is in the protocol (`Ack` or
`Nack` from `Working`; a second send is `send_outside_protocol`, which `sendConv` tests before the queue, so it ends the
run with a violation in `R` and in `N` alike). So the run ends in *replied* or, with no send, in *handling*. On a
`dedup` port, a delivery from *offered* of a copy whose id has a record is replayed instead (`deliver`, before the
protocol gate): every redelivered copy has one, since its message was handled and `tidy` keeps the record while `rd` is
set. No handler runs and `brokerReply` (the function of that version; `gone` took its place) is not called, so `mv` and `rd` are unchanged, `nk` is one more, `ci` is empty,
`ev = Working` (the redelivery moved it), and `co` receives the recorded replies: `[Nack]` when the handler sent `Nack`
(the copy was redelivered from *ready*), so the entry is in *replied*, with the dead letter and `o = 0` when `nk` is now `N`; none
when the handler sent nothing (the copy was
redelivered from *handling*), so it is back in *handling*. The record of a handler that sent `Ack` is never replayed:
`Ack` cleared `rd` at its send (by (c2) no `loss` budget covers the port), so no copy of its message is redelivered, and by (c2)
no `dup` makes one. A delivery the protocol
rejects leaves `mv` as it was and empties `ci`. An opening refused beyond `max` empties `ci`, leaves `o = 0`, and `tidy`
removes the entry. From *handling*, the only moves on `c` are `redeliver` (enabled while `nk < N`: `rd` set, queues empty;
`ev = Working` has no send, so `ev` stays) and the delivery of that copy, which `mv = Working` rejects, or which a
`dedup` port replays with no reply (above): back to *handling* either way; and at `nk = N` the dead letter, to *given up*, where `rd` is gone, so
`redeliver` is disabled, `ev = Working` has no send, and no other handler sends on `c` (c3). From *replied*, `env_send` is disabled
(`ev = Working` sends nothing), `redeliver` is disabled (`co` not empty), `ci` is empty so nothing is delivered on `c`,
no fault touches `c` (c2), and no other handler sends on `c` (c3): only the take moves `c`. The take of `Nack` moves
`ev` to `Ready` (*ready*, `rd` kept); the take of `Ack` moves `ev` to `Done`, final, reset to `Ready`, and `tidy`
removes the entry, since the component's side is final (`o = 0`) and the queues are empty. The dead letter leaves
`co = [Nack]` with `o = 0`, and its take removes the entry likewise. Without time (c4), no timeout moves `c`. ∎

**Lemma C1 (the take commutes and disables nothing).** Let `c` be in *replied* at `s`, and `a` an action enabled at
`s` other than `τ_c`. Then:
- (i) `a` does not act on `c`; it is enabled at `τ_c(s)`, its runs there give the same observations, and for each run,
  `κ(τ_c(a(s))) = κ(a'(τ_c(s)))`, where `a'` is `a` with the values that `τ_c` removed from the state replaced by new
  ones (the same in `κ`) and, for such a value, the `for each` choice taken false;
- (ii) `τ_c` disables no action: every action enabled at `s` but `τ_c` is enabled at `τ_c(s)`;
- (iii) `τ_c` has no observation on its edge, spends no budget, and changes no variable, monitor or goal position.

*Proof.* (iii) `env_receive` produces no event and no violation (`step.ts`, rule 2), and touches only `c.co`, `c.ev`
and, through `tidy`, the entry of `c` and the `dedup` records of its messages. (i) and (ii), by the reads of each
action:
- actions on `c`: only `τ_c`, by Lemma C0;
- the peer's openings read the number of entries (`cap`): removing `c` can only enable one; their values are the
  values present, and a value present only in `c` becomes new after `τ_c`: an opening with it at `s`, then `τ_c`, and
  `τ_c`, then the opening with a new value, give the same canonical form, since that value then appears only in the
  new conversation; at `s` such a value had no `for each` choice (it was present), and after `τ_c` the choice false
  gives the same monitors (the choice true is an extra successor, which `R` also has after `τ_c`);
- deliveries and refusals beyond `max` read `o`, which `τ_c` does not change;
- handlers do not read `c` (c3 confines their sends on `p` to their own conversation, which is not `c` since `c` has
  nothing to deliver), so `queue_full` and `send_outside_protocol` on `c` cannot depend on `c.co`;
- `freshId` and `new` take the smallest id or value absent from the state before the step: after `τ_c` it may be one
  `c` held, which `κ` renames to the same canonical form;
- `tidy` is a function of the state before it, and the records it drops after `τ_c` are those of messages of `c`, of
  which no copy can arrive (c2: no `dup`; `redeliver` needs the entry and, after `Ack`, `rd`), so dropping them at
  either point gives the same state after both steps;
- faults on other ports read their own queues and the budgets, which `τ_c` does not change;
- `tidy`'s `forget` keeps every memo entry under (c5): an entry it would drop has an opaque or ordered argument, and
  no `pure` external has one, so the memo after both steps is the same in either order. ∎

**Lemma C2 (node observations).** A state with a pending reply has the `checkState` observation none, and every
state whose `checkState` observation is not none is closed; the goal positions of a state are those of its closure.
*Proof.* `checkState` sets `free` and `quiet` when some entry has a message in flight, and then reports neither an
obligation nor a deadlock. Goal positions move only on events, and a take has none (C1 (iii)), so the closure keeps
them. (A state with a pending reply may have a completed goal: the goal positions are not covered by the first part,
and need not be, by the second.) ∎

**Lemma C3 (the closure is a function).** The takes of two conversations act on disjoint entries and commute (C1 with
`a` a take), and a take enables no other take (Lemma C0: a reply is put only by a handler's run). So `cl(s)` is the
same for every order and needs one take per pending reply. ∎

*Proof of Theorem C.* Soundness: a native edge from a node `r` is an edge of `R` from `r` followed by the takes of the
closure, each a step of `R` with no observation (C1 (iii)); B's part carries it back to the concrete state as in
Theorem B. Completeness: let `x₀ … x_n` be a path of `G_R`. Call it *eager* when every take comes right after the step
that put its reply, the takes of one step in the closure's order. Move each take, from the first, back over the steps
between its reply's step and it: each swap is Lemma C1 (i), with the action renamed where (i) says so, and keeps every
observation and the canonical form after both; the takes of one step are put in the closure's order by Lemma C3. The
result is an eager path with the same edge observations in the same order, ending in `κ(x_n)` with its later takes
done, which is `cl(x_n)` up to `κ` (a take still pending at the end is taken by the closure). An eager path is a path
of `G_N` once each step is grouped with its takes and every node is mapped by `ρ` (Theorem B). Node observations: by
Lemma C2, every node of `G_R` whose `checkState` observation is not none is closed, so it is the last node of an eager
path, hence (up to `ρ`) a node of `G_N`; every other node of `G_R` has the goal positions of its closure, which is the
last node of an eager path; and every node of `G_N` is the representative of a closed node of `G_R` (soundness). Goal
positions are unchanged by takes (C1 (iii)), so a goal is completed on a path of `G_R` iff on its eager form. ∎

**Corollary C.** By the theorem and Lemma C2, the sets of edge observations, of `checkState` observations and of
completed goals are the same in `G_R` and `G_N`, which is item 1 of PO5. The level of the first violation can only
fall: every path of `G_R` maps to a path of `G_N` with no more steps. Written out with its takes, a native
counterexample is a run of `R`, which may be longer than `R`'s first counterexample by its takes.

## 8. The layers together

With B and C on, `ν = ρ ∘ cl`. `cl` commutes with the permutations (a take is found by key, Lemma B1's audit applies to
`env_receive`), so `ρ(cl(π·s)) = ρ(cl(s))` and Lemma B2 holds for `ν`. Theorem C's proof maps an eager path by `ρ`,
which is Theorem B applied to the closed states; the observations are preserved by both. Layer A stores `ν`'s output
and changes nothing above (Theorem A). So PO5 holds for every combination of layers whose conditions hold. ∎

## 9. The counterexample

The native search keeps, as today, each node's parent and the index of its edge in the parent's list. The
counterexample is rebuilt as a run of `R`:

1. Start from `R`'s initial state `x₀`; it is closed (no entry).
2. At step `i`, with the concrete state `x` (closed) and the next native node `r_i`: list `R`'s successors of `x` in
   `R`'s order and take the first edge `(a, y)` with `ν(y) = r_i` (for the last step, the first with the reported
   violation). By Theorems B and C one exists among the runs of `R` at `x`: `ν(x)` has that edge, and Lemma B1
   carries it back to `x`.
3. Write `a`, then the takes of `cl(y)` as `env_receive p[k]` in the closure's order; continue from `cl(y)`.

A run of `R` exists, but `R`'s listing may not reach it. Until OI-7 (iii) is built, a cut drops the other runs of its
action at that node (D6, spec rule 5.3; `stack.length = 0` in `expand`), and the runs of an action come in an order that
depends on the order of the entries of a map or a set (a `for` or an aggregate whose body does not commute is explored in every order,
the collection's order first). The concrete `x` keeps its collections in insertion order, where the stored node has them
sorted by the canonical names of their values, which `ρ`'s permutation also changes; so at `x` another run of the action
can be cut first and drop the run that gives the edge, or the violation, the native search took. `keyed.ts` meets this
today without B or C (`violation` and `replay`), and the rebuild keeps its answer:
- the rebuild first lists with the pruning, as the search did; if a step finds no edge with the right image (or the
  last step no run with the reported kind and property), and the program has collections and the search met a cut,
  it rebuilds the whole path again listing every run of an action past a cut, each a run of `R`, and skipping the
  violations of the steps before the last (each a run of `R` too, which the search did not take there). That listing
  holds every run of every action at `x`, so the edge of step 2 is in it;
- the cut runs this second listing meets are counted against the state budget (`maxStates`, `cutRuns`). When they
  exceed it, the result is `inconclusive` with code `limit.trace_rebuild`, whose reason names the violation found
  (kind and property) and says that it is a resource limit, not a verdict, to be raised with `--max-states`. Nothing
  is lost in silence: the violation the native search found is named in that result, never reported as a violation
  without its trace, and never turned into `proved` or `unreachable_goal`.

Checked on the program of `test/d6.ts` ("the counterexample's replay across a cut": a set filled with 5 then 2, a `for`
over it that calls 13 externals when 5 comes first, then a forbidden send): with the retry, the violation of `no_out`
with its trace; with a budget of 100, `inconclusive` with `limit.trace_rebuild`; with the retry removed from
`violation`, the replay fails with "the replay does not reproduce the violation". Once OI-7 (iii) is built (M3b), a cut
drops no other run of its action in `R`, so the first listing already holds every run and the second finds nothing more;
the retry and its budget stay for the modes and milestones before it.

The result is a run of `R` that ends in the violation, so `viz run` replays it (the trace format is unchanged; the
takes are ordinary actions of it). The rebuild costs the length of the path times the branching of its states, and,
when the second listing runs, at most the state budget in cut runs. Under A alone it is today's counterexample; under
B it may be another run, of a violation met at `R`'s level; under C it is a run whose non-take steps are fewer.

### 9.1 Two entries that the stored form cannot tell apart

The stored form of today (`canonical`) sorts the entries of a map or a set by their text, in which a value has the name it has
so far, or none when nothing before it in the state holds it. Entries of the same text keep the order they have. The replay's
state x keeps them in the order they came in, and the stored state r in the order of its own form, so two such entries may
stand in x in the other order than in r. The names after them then differ, and when a value of one is also elsewhere (in the
last message, say) the forms of two states with the same futures differ too: no successor of x has the stored form of the next
state, and the check ended in an internal error, with the violation found and not shown. An example: the set {a, b} and a
last message with a, once the variable that held a has another value.

The replay is then made again by pairs. Beside x it keeps its *mate* y: x with the entries of each collection in the order of
r. At each step:
1. it lists the successors of y as the search listed those of r, and takes y', the one the search took;
2. it lists the successors of x, past every cut, and takes the first x' whose collections have the keys of those of y'
   and that has the stored form of the next state once its entries are put in the order of y';
3. the next mate is x' with its entries in that order, and then in the order of the stored form: each entry goes to the place where
   the form of that state, found once, puts it.

**Lemma R.** (i) At every step y is r with its values renamed one to one, entry for entry, and x is y up to the order of the
entries. (ii) y' and x' exist.

*Proof.* (i) At the start the collections are empty, and x = y. After a step, the state of 3 before the sorting has the
stored form of the next state r', and that form is found on this very state, its clocks numbered as the search numbers them; so its entries, each at the
place that the form gives it, are those of r' one by one, and the names of the form are the renaming. (The form of the sorted
state is not used: with time its clocks would be numbered again, and two entries that differ by their clocks alone could change places; item11-timed.md, 3.4.) x' has the same entries, in another order. (ii) The step
function reads names by equality alone, so y, a renaming of r with the same order of entries, has the successors of r in
their order, y' among them. x is y up to the order of the entries, which changes nothing that can happen: an aggregate
and a `for` whose bodies commute give the same result, and any other is listed in every order (9, step 2). So the
run of y' is one of x, with the same values, since both make their new values of the same names; its state x' is y' up
to the order of the entries, and in the order of y' it is y', which has the stored form of r'. ∎

The steps are those of x, a run of the program, and with time or timelines `viz run` replays them. The pairs are used only when
the replays before them, which go by the stored forms alone, find no successor, so every counterexample found without
them is the same. The cut runs of 2 count against the budget as above. `test/keyed.ts` has the programs, one for each of the
builds, with mutations.

### 9.2 The order of the records

Step 2 of section 9 takes a successor of `x` that has the stored form of `r_i`, order of the records included. Lemma B1 does not give one when the step forgets the fourth message of a kind: `x` has its conversations in the order in which they came and the stored state in another, so another one of the four may go, and the records that are left stand in another order. It was found with the review of the ledger's lemmas. The program: `dedup`, `max 2`,
`dead_letter 2`, dead letters that a property sees, and jobs refused in the order alike, alike, alike, other, alike. The reference reports the violation, and the native search ended with "internal error: the replayed state at step 15 differs from the state found by the search". Four of six such orders of five or six jobs did.

When it finds no successor, the rebuild now puts the conversations of `x` in the order of the stored state for this one step, and looks once more. *Why there is one then.* Before the step, `x` has the stored form of the state `r` before `r_i`: that is how it was taken. So `ρ` picks an arrangement `σ·x` whose canonical text is that of `r`, and `σ·x` is `r` with its values and ids renamed, conversation by conversation and record by record (its collections and its memo are the matter of 9.1). The step function commutes with a renaming, so the successors of `σ·x`
are those of `r` in the same order, and the one that the search took is among them with its stored form. `σ·x` is a state of the same run: it differs from `x` in the order of the conversations alone, which the step function reads only for which of the alike stay (Lemma B1). ∎

*The order goes back after the step.* The steps of a counterexample show `protocol` and `in_flight`, which list the conversations in the order of the state, and `viz run`, whose steps they must equal, has the order in which they came. So the successor that was found gets its conversations in the order that `x` had: each is found by its key, or by the id of its message when the step took its key away, and a new one comes last, as a step puts it.
The state still has the stored form of `r_i`: `ρ` does not depend on the order it is given (Lemma B2), and the records stay as the step left them. So the next step of the rebuild starts as this one did. Applying the step to `x` in its own order would not do: another of the alike goes there, and the records are not those of `r_i`. Without the way back, a job that was refused and then kept, before five refused in the order alike, other, alike, alike, alike
(`max 3`), ended with "viz run does not reproduce the counterexample step for step".

A counterexample that was found without it is the same as before. `test/brokers-orbit.ts` has the programs, and two mutations: without the second look, and without the way back.

*What the second look must not hide.* The first look also told of a step function that treats two alike conversations differently: no successor had the stored form. The second one finds it in the other order. So the number of steps that needed it is told to the tests (`stats.looks`). It is none in every program of `test/broker-ledger-programs.ts`, and `test/brokers-orbit.ts` has the number of each program of this section and none in any other;
another number fails. (Two changes of `recall` were told by the first look alone. One takes the record of a message that waits, the other gives its id to a second message. The gate `returns` of `test/broker-gates.ts` now holds both on the states, with no replay.)

## 10. The effect on the search

- **State count.** Of the whole graph: under A, equal; under B, the number of orbits; under C, the closed states only
  (mapped by `ρ` with B). A search that stops at its first violation counts the nodes stored up to it, in its own
  order: equal under A, and not bounded by the reference's under B or C (PO5 item 3). Section 1.3 gives the measured
  ratios: 1.8 to 5.5 for B, 1.6 to 5.5 for C, 2.7 to 21 for both.
- **Order.** Under A, `R`'s order. Under B and C, `G_N`'s breadth-first order of section 3.5: deterministic, since `ν`
  is a function of the state and `R`'s successor lists are ordered. The same input gives the same output byte for
  byte (principle 2).
- **PO18.** PO18 compares a faster engine with the engine it replaces, byte for byte. Layer A is such a change and
  keeps PO18 as stated. Layers B and C change the graph that is searched, so they are not a faster engine in PO18's
  sense: PO5 is their theorem. The reference mode keeps PO18 against 0.1 unchanged; the native mode becomes a baseline
  of its own after a regression update a human reviews (O5), and every later speed change of it (encoding, sharing,
  parallel search) must keep the native mode's counts, order and counterexamples, which is PO18 applied within the
  mode (Q2).
- **PO16.** The cache key gains the mode and the layers on (a verdict depends on them). The parallel search of
  item11-parallel.md needs only that a node's key is a function of the state, which `ν` is; its canonical order then
  gives the native sequential order.
- **PO9.** A cut is an observation of an edge; Lemma B1 maps the runs of an action one to one, and Lemma C1 says a
  take changes no run of another action, so a cut is met iff `R` meets one (PO5 item 1). The text of the reason names
  the cut the native search met, which `R` has up to the renaming and the takes.
- **The cost of `ρ`.** The entries sorted by their signatures, and for the ties the colors of section 3.2, with at most 120
  arrangements for one state. A search that meets a state with more is made again by `R`: `searched_by` is `reference`, `layers`
  is empty, and `failed` has the condition `bound` with the reason, for every port that had the layer. The result is then the
  one of the reference mode, `search` apart (Q6 (c), on the state and not on the size of a class).
- **The output.** `viz check --json` gains, in the versioned verdict, `search.brokers` (`"native"` or
  `"reference"`), per broker port the layers on, or the condition that failed, and the ledger rows of section 13 that
  the mode carries (Q9 (a)). `states` counts the nodes of `G_N` stored when the search stops (all of them when it
  explores the whole graph).
- **The engines.** Brokers are keyed, so only the keyed checker changes. E2 and E4 do not take keyed programs. 0.3's
  symbolic backend is measured against the native mode by time to the same verdict.

## 11. Composition with the runtime and the durable runtime

The native broker exists only inside `viz check`. Every other part of 0.2 runs or is stated against `R`:

- **`viz run` and the trace format** run the step function, which is `R`. Native counterexamples are runs of `R`
  (section 9), so the loop "check, read the counterexample, replay it" is unchanged (item 10).
- **The generator and PO17.** The generated code is the component's, never the broker's: a broker is the peer. PO17
  ties the component to `R`'s step function; nothing here changes either.
- **The runtime.** A real broker is the peer of the port; the runtime runs the component's step. A `proved` of the
  native search is a `proved` of `R` (PO5), and the closed loop of the design rests on `R`'s verdict, so the
  runtime's theorems and monitors keep their meaning.
- **The durable runtime** (durable-proof.md). PO1 (Theorems 1 and 1'), PO2, L0 and the fencing results are stated
  against the model, which is `R`. The paragraph "Redelivery by a broker" of section 4.6 (a broker's redelivery
  carries the message's id; with `dedup` it is replayed; without, whether it is the model's `redeliver` is F9's
  assumption) is unchanged: item 3 adds no claim there either. The copy monitors of section 4.7, as milestone M4b-2
  builds them (in review), count no `dup` for a broker's redelivery, which is `R`'s `redeliver` and not a network
  copy; EA6 (the runtime is the only source of copies on a port whose `dup` budget its copies spend) concerns the
  component's outputs and is untouched. The durable profile puts `dup` on every port, so a durable service's broker
  port gets layers A and B, not C (OI-2, milestone M3b, would add C).
- **Fault injection (PO3)** produces `R`'s fault schedules. Where layer C applies, the port has no network fault
  budget (c2),
  so the schedules on it are the same; layers A and B do not change which faults exist.
- **Trace checking (PO4)** replays a log through `R`'s step function, not through the native search, so item 3
  changes nothing it checks.
- **`onBreach` (PO11), the frontend contract (PO12 to PO15)**: no interaction.

## 12. Toward 0.4

0.4 makes the broker native at run time: a queue written in VIZ, checked, compiled and run on VIZ's storage
(roadmap-0.3-0.4.md). Item 3 is a step toward it, in four ways, and closes no question 0.4 must decide:

- **The contract 0.4's queue must refine.** The machine of section 3.3 is what the reference assumes of a broker on a
  port under NC. N5 (every trace the native service produces on a port is one the user's component was checked
  against) can be proved against that machine instead of the general peer, which is smaller to state and to check.
  Where the machine and a real queue differed (OI-1), F9' (Q8 (b)) changed `R` in 0.2, with its own proof note, which
  shows that item 3's theorems hold for it.
- **The library model and the native service.** 0.4 asks, for each new form, "a library model with a bisimulation
  to the native service, and a differential test". Item 3 is the first instance of that pattern: a reference (`R`), a
  native search, a bisimulation (B) or a reduction (C), and the gates of section 14, G3 among them, which checks a
  bisimulation between two graphs mechanically and is reused by `rewind`, `evict`, `Reject` and the others.
- **N8's per-message-key cutoff.** Lemma B1 says the messages of a broker port are interchangeable inside one
  component's check; Theorem 2 of n8-composition.md says the same across a pipeline of `per` components. Lemma B1 is
  the same kind of argument inside one component, and its audit can be reused for that theorem's side conditions.
- **No conflict.** Item 3 adds no language form and changes no semantics; 0.4's forms (`rewind`, ordered delivery
  across conversations, `~Expired`, `~Truncated`, `Reject`, `redelivered`) each extend `R` first, and a layer applies
  to a program with them only when its conditions are re-proved for them.

## 13. The assumption ledger

The rows item 3 adds to the design's ledger, and how they change existing ones:

| Item | Side | Monitor or reason |
|---|---|---|
| the native search gives `R`'s verdict | proven | PO5: Theorems A, B and C (sections 5 to 8), under NB and NC, which the checker tests per port before the search; a port that fails them is searched by `R` |
| the code of the native search follows sections 3 and 9 | proven for the design; the code checked by G1 to G5 | as for every change under PO18: the theorem is about the algorithm, the gates tie the code to it (section 14) |
| a real broker behaves like its row of the spec | assumed, named | unchanged from 0.1 (F9); 0.4's N5 makes it a theorem for VIZ's own queue |
| a real broker's redelivery after a lost `Ack` | in the model (F9', Q8 (b)) | `rd` lives until the broker takes the `Ack`, so the redelivery is a run of `R` |
| the adapter keeps its eight duties (it asks only for messages that have a place, keeps one state for each key, reports the dead letters, and so on), and the broker keeps a message until its `Ack` or its last delivery | assumed, named in `assumes` of the result where the port needs them | section 6 of f9-redelivery-proof.md (A1, A5 to A12) |
| the broker's take of a reply is observed by no property | proven | Lemma C1 (iii): `env_receive` has no event |

Every verdict in native mode carries these rows; the reference mode carries only the third and the fourth, as 0.1.

## 14. Gates and mutations

- **G0, the conditions.** One program per condition of NB and NC that fails it and one that meets it; the checker
  must search the failing port by `R` and say which condition failed, in the JSON of section 10.
- **G1, the design's differential gate.** Every program of the corpus (the examples, the conformance cases, the
  programs of the tests, the families of `scripts/bench.ts`) checked in both modes:
  - the same result and, for a violation, a `(kind, property)` that `R` has: the native counterexample, rebuilt as in
    section 9 and replayed by `viz run`, ends in it. The kind and the property may differ from the reference's report
    (Q5 (a): each mode reports its own first violation, and several of different kinds can share the first level);
  - under A alone, byte-identical output, counts and counterexamples included, except the mode's own fields of
    section 10 (`search.brokers`, `"native"` in one output and `"reference"` in the other, the per-port layers, and
    the ledger rows, all five of section 13 in a native verdict and the third and fourth in a reference one), which
    are checked separately against the mode, the layers asked and the mode's rows; every other field is compared byte
    for byte;
  - under B without C, a violation met at `R`'s level (Corollary B); under any layer, without time, `states(N) ≤ states(R)` when both searches
    explore the whole graph (`proved`, `unreachable_goal`, a cut's `inconclusive`, PO5 item 3); the counts of a search
    that stops at a violation are reported as measurements, never compared;
  - a budget `inconclusive` in one mode only is listed for the reviewer, never a failure (PO5 item 3).
- **G2, random programs.** The keyed generator of `test/differential` gains broker ports: the contract variants of
  section 2.2, sends on the port from other handlers and to other conversations, handlers that do not reply, `dedup`
  with `dead_letter` (redeliveries replayed from their records), ordered fields in the bodies of broker messages,
  `loss`, `dup`, `reorder`, `order none` and time, so that each condition is met and broken; compared as G1.
- **G3, the theorem checked.** For every program of the corpus whose graph `G_R` has at most 100,000 nodes, both
  graphs are built in full and compared: for B, the map `κ(s) ↦ ρ(s)` is checked to be a functional bisimulation
  preserving observations (every edge matched both ways, node observations equal); for C, every node of `G_N` is a
  closed node of `G_R` (mapped by `ρ`), every node of `G_R` with a `checkState` observation (an obligation or a
  deadlock) is closed, every node of `G_R` has the goal positions of its closure, and the sets of edge observations,
  `checkState` observations and completed goals are equal (goal preservation checked separately from closedness: a
  node with a completed goal and a pending reply is valid).
- **G4, the lemmas on the fly.** A self-check (`VIZ_SELFCHECK_BROKERS`, as `VIZ_SELFCHECK_ENCODING`): at every
  expanded state, the successors of `s` and of its reversed conversations agree as Lemma B1 says; at every state with a
  pending reply, each enabled action and the take commute as Lemma C1 says, and Lemma C0's situation holds. Run in
  `npm test` on a reduced corpus, in full in CI.
  The two lists are compared up to the order of the `dedup` records, as Lemma B1 says: each text is made with the records in the order of the names of their ids. Before that the check stopped on 69 of 318 programs with `dedup` whose verdicts are right.
- **G5, determinism.** The native output twice, with the entries of each port fed to `ρ` in another order and with
  `--workers 2`, is byte-identical; PO16's fresh, cached, incremental and parallel runs agree in native mode.
- **G6, measurement.** The broker family of `scripts/bench.ts` and `bench-scale` report both modes; the numbers are
  reported, not promised.

**Mutations,** each of which must fail a gate:
1. `ρ` takes the first permutation instead of the least (G5, G3);
2. the conversations are sorted by their `κ` key with the values already renamed in the stored order (G3: a
   representative that depends on the order);
3. the take is fused on a port with a `loss` budget (G2, G3: a lost reply's behaviors are gone);
4. the take is fused on a port with a `dup` budget (G2, G3);
5. (c3) not tested: a component that sends `Nack` from another handler while a redelivered copy waits (G2: `R`'s
   `queue_full` is missing natively);
6. the takes are not written into the counterexample (G1: `viz run` refuses the replay);
7. the counterexample's rebuild picks any edge to the node, not one with the reported violation (G1);
8. the new value after a take keeps a `for each` choice true (G4, Lemma C1 (i));
9. `tidy`'s removal of a taken entry is skipped in the closure (G3: states that `R` never stores);
10. B applied to a port with a contract timeout (G0, G2 with time);
11. layer A shares `last` and `rd` without the flag that says they differ (G1 under A: a count or a counterexample
    differs);
12. layer A drops a copy's mark `d` in `ci` (G1, G4);
13. the cache key without the mode (G5; the checker has no cache of verdicts, so in M2 this is the key by which a worker
    knows that it searches the program of its parent, and the worker's options);
14. (c5) not tested: C on a program with a `pure` external over the job's body, with `last` holding the only
    reference to it (G4: the take and an unrelated `env_send` do not commute; G3).
15. the signature keeps the raw ordered values of `last` and `rd` instead of their rank names (G3, on a program with an
    ordered field in a broker message's body, as G2 generates: two states with one `κ`, bodies `8, 10` and `3, 5`, get
    two representatives, so a successor `t` is stored as `ρ(t)` where its image `κ(t)` maps to `ρ(κ(t)) ≠ ρ(t)`, and an
    edge is unmatched).

## 15. Milestones

| Milestone | Content | Gate |
|---|---|---|
| M0 | this document | owner review; the decisions of section 17 |
| M1 (built, section 15.1) | the mode flag (`--brokers native`, `reference`), the conditions NB and NC with their reasons in the JSON, the measuring explorer of section 1.3 as a test tool, G3's graph comparison, the whole corpus measured; layer A only if Q7 says so | G0; G3 run on `R` against itself; G6's first numbers |
| M2 | after F9' has landed (Q8 (b), its own proof note and regression update); layer B: `ρ` with the signature sort, the counterexample's rebuild, the cache key; the regression update of the native counts, reviewed (O5) | G1 to G5 for B; mutations 1, 2, 7, 10, 13, 15 |
| M3 | layer C: the closure, the takes in the counterexample | G1 to G5 for C; mutations 3 to 6, 8, 9, 14 |
| M3b | layer C with `loss` and `dup` on the port (OI-2, Q10), only once its proof closes: Lemma C0 restated with copies of replies in `co`, the closure deciding each reply's fate (the take, a loss, a copy then the take) | G1 to G5 for C on the durable profile and the rows with `loss`; mutations 3 and 4 restated (the take fused without the loss or the copy alternative) |
| M4 | docs/spec.md "What the checker explores with brokers", the ledger rows, the JSON fields, the design's text (Q1, Q3), the benchmarks | G6 reported; the regression gate at 0 differences in both modes against their baselines |

### 15.1 M1, as built

(The numbers of 15.1 and 15.2 were measured when M1 and M2 were built, before F9'. `npx tsx test/broker-measure.ts` prints the
first table with the rules as they are.)

- **The mode.** `viz check --brokers native` or `reference` (`brokers` in `CheckOptions`). The default is the reference,
  and its output has no new key. Given, the result has `search` (section 10): the mode, and for `native`, per broker
  port, `searched_by`, `layers` (what the search performed), `not_built` (the layers whose conditions hold and that the
  version does not have) and `failed` (each condition that fails, with its reason). M1 has no layer, so `layers` is
  empty, `searched_by` is `reference`, and every other byte of the output is the reference's. The ledger rows of
  section 13 are M4's; until a layer is on, the first, second and fifth would vouch for a search that is not made.
- **The conditions** (`src/check/brokers.ts`), read as follows where section 2.2 leaves a choice. (c1) compares the
  messages, the states' names and the transitions; the contract's own name and its key's are free, since two `Deliver`
  contracts with two `Job`s in one service cannot share a name. A contract that renames the states fails (c1), and
  keeps B. (c3) on a port keyed by the instance of a `per` component, whose sends have no key and which has one
  conversation, asks only that the handler be one of a message of `p`. A component that is not written in the language
  (a host's own) fails (c3), as its sends cannot be read. A budget of 0 is no budget (c2).
- **G0**: `test/brokers-native.ts`, a program for each way to fail and programs that meet the conditions, and a mutation
  for each test of a condition and for its parts.
- **G3, `R` against itself.** The explorer's graph against the graph built from the checker's own successor lists
  (`expandOne` of `keyed.ts`): the lists are equal, entry by entry and in order, up to the violation at which the checker
  stops, and the identity is a functional bisimulation that preserves the observations. Graphs changed in one place are
  refused. `npm test` runs it up to 3,000 nodes, `--all` up to 100,000.
- **G6, the first numbers** (`test/broker-measure.ts`; the least time of three runs, AMD Ryzen 7 3800X, Node 20.14). The two modes have
  the same states, and the same time up to the noise of the machine. `B` and `C` are the explorer's counts of what the
  layers would search; "no" marks a layer whose conditions the program fails; levels as in section 1.3.

| Program | reference: states, ms | native: states, ms | `R` | `B` | `C` | `B` and `C` | verdict (level in `R`, `C`) |
|---|---|---|---|---|---|---|---|
| examples/queue-worker/component-always-nack.viz | 468, 49 | 468, 44 | 509 | 272 | 259 | 142 | violation, handled (8, 6) |
| examples/queue-worker/component.viz | 1,206, 134 | 1,206, 131 | 1,206 | 638 | 518 | 284 | proved |
| test/conformance/cases/broker/component.viz | 193, 11 | 193, 10 | 283 | 159 | 179 | 103 | violation, handled (5, 4) |
| bench: queue worker, dead_letter 3, max 1 | 1,206, 132 | 1,206, 133 | 1,206 | 638 | 518 | 284 | proved |
| bench: queue worker, dead_letter 5, max 1 | 2,322, 253 | 2,322, 254 | 2,322 | 1,218 | 1,010 | 548 | proved |
| bench: queue worker, dead_letter 3, max 2 | 60,258, 6,412 | 60,258, 6,517 | 92,028 | 16,812 | 20,598 | 4,345 | violation, handled (10, 8) |
| bench: queue worker, dead_letter 4, max 2 | 203,163, 29,095 | 203,163, 28,539 | 267,638 | 48,144 | 67,523 | 13,751 | violation, handled (13, 10) |
| table: queue worker, dead_letter 2, max 2, kept | 209,450, 48,450 | 209,450, 48,423 | 209,450 | 58,414 | 46,108 | 11,790 | proved |
| table: always-nack worker, dead_letter 3, max 2 | 13,865, 1,302 | 13,865, 1,303 | 20,200 | 3,865 | 5,429 | 1,181 | violation, handled (8, 6) |
| table: case broker, max 1 | 193, 11 | 193, 10 | 283 | 159 | 179 | 103 | violation, handled (5, 4) |
| table: case broker, max 2 | 1,190, 74 | 1,190, 75 | 2,779 | 633 | 507 | 179 | violation, handled (5, 4) |
| brokers.ts: the design's Worker (loss 1) | 90, 6 | 90, 6 | 90 | 58 | no (NC) | no (NC) | proved |
| brokers.ts: always Nack | 232, 9 | 232, 8 | 259 | 142 | 215 | 118 | violation, handled (8, 6) |
| brokers.ts: Nack when the job fails | 411, 31 | 411, 31 | 445 | 238 | 215 | 118 | violation, handled (8, 6) |
| brokers.ts: at most two Nacks, dead_letter 3 | 846, 54 | 846, 52 | 846 | 456 | 342 | 192 | proved |
| brokers.ts: at most two Nacks, dead_letter 2 | 140, 8 | 140, 8 | 210 | 117 | 115 | 65 | violation, handled (5, 4) |
| brokers.ts: always Ack | 45, 2 | 45, 2 | 45 | 29 | 13 | 10 | proved |
| brokers.ts: the dead letter's field | 125, 5 | 125, 5 | 125 | 88 | 56 | 37 | proved |
| brokers.ts: a redelivery past the Ack | 732, 30 | 732, 24 | 994 | 534 | no (NC) | no (NC) | violation, queue_full (10) |
| brokers.ts: again after a Nack | 265, 11 | 265, 11 | 332 | 189 | no (NC) | no (NC) | violation, again (7) |
| brokers.ts: two broker ports, reorder 1 | 43,989, 2,926 | 43,989, 2,942 | 43,989 | 12,070 | 11,349 | 3,271 | proved |
| brokers.ts: a broker port and a plain one | 43,989, 3,014 | 43,989, 2,957 | 43,989 | 22,947 | 11,349 | 6,162 | proved |
| brokers.ts: redeliver, always Ack | 45, 2 | 45, 2 | 45 | 29 | 13 | 10 | proved |
| brokers.ts: redeliver, always Nack | 158, 6 | 158, 6 | 158 | 88 | 136 | 76 | proved |
| brokers.ts: a per component, Nack | 16, 1 | 16, 1 | 16 | 16 | 12 | 12 | proved |
| brokers.ts: a per component, Ack | 5, 0 | 5, 0 | 5 | 5 | 3 | 3 | proved |
| brokers.ts: dedup, no reply (its contract is refused since F9'-8 (a)) | 4,527, 206 | 4,527, 204 | 4,527 | 2,301 | no (NC) | no (NC) | proved |
| brokers.ts: a body of integers | 43, 3 | 43, 2 | 43 | 28 | 13 | 10 | proved |
| durable-runtime.ts: queue worker, dead_letter 10, dup 1 | 144, 10 | 144, 9 | 272 | 156 | no (NC) | no (NC) | violation, queue_full (4) |
| po17-o7.ts: a worker with other state names | 45, 2 | 45, 2 | 45 | 29 | no (NC) | no (NC) | proved |

- **Reads and senders (item 9).** The conditions are the same with them. A read depends only on the component's
  variables, which neither a reordering of conversations nor the take of a reply changes, and a sender is one more value
  of its message. `test/brokers-native.ts` compares the layers with the checker on programs with both.
- **Q7, layer A: not built.** The profile (`test/broker-measure.ts --profile`), without time, in shares of the store's
  bytes and of the search's time. The "compact record" is a prototype of layer A's record, written for the same states
  in a store of its own. It has no decoder, so its time is compared to encode only. The time of the conversations is
  that of a store without them, which decodes a record for each state too.

| Program | states | bytes per state | conversations: memory | conversations: time to encode and decode | compact record: memory saved | compact record: time saved, to encode |
|---|---|---|---|---|---|---|
| examples/queue-worker/component-always-nack.viz | 468 | 193 | 21.1% (lists 14.2%, records 6.9%) | 2.4% | 0.0% | -8.5% |
| examples/queue-worker/component.viz | 1,206 | 128 | 19.4% (lists 13.9%, records 5.5%) | 7.4% | 0.0% | -5.7% |
| test/conformance/cases/broker/component.viz | 193 | 365 | 19.3% (lists 12.0%, records 7.4%) | 10.4% | 0.0% | 1.5% |
| bench: queue worker, dead_letter 3, max 1 | 1,206 | 128 | 19.4% (lists 13.9%, records 5.5%) | 7.4% | 0.0% | -5.6% |
| bench: queue worker, dead_letter 5, max 1 | 2,322 | 104 | 28.2% (lists 19.5%, records 8.7%) | 7.8% | 3.4% | -5.2% |
| bench: queue worker, dead_letter 3, max 2 | 60,259 | 72 | 38.4% (lists 37.8%, records 0.7%) | 11.1% | 0.0% | -4.3% |
| bench: queue worker, dead_letter 4, max 2 | 203,164 | 63 | 25.9% (lists 25.6%, records 0.4%) | 10.8% | 0.1% | -4.7% |
| table: queue worker, dead_letter 2, max 2, kept | 209,450 | 61 | 25.8% (lists 25.6%, records 0.2%) | 9.2% | 0.1% | -9.9% |
| table: always-nack worker, dead_letter 3, max 2 | 13,865 | 81 | 37.9% (lists 36.1%, records 1.9%) | 11.0% | 0.7% | -4.4% |
| table: case broker, max 1 | 193 | 365 | 19.3% (lists 12.0%, records 7.4%) | 8.6% | 0.0% | -5.9% |
| table: case broker, max 2 | 1,190 | 149 | 30.0% (lists 26.5%, records 3.5%) | 9.7% | 0.0% | -3.1% |
| brokers.ts: the design's Worker (loss 1) | 90 | 713 | 16.2% (lists 8.1%, records 8.1%) | 11.9% | 0.0% | -4.9% |
| brokers.ts: always Nack | 232 | 309 | 20.6% (lists 11.8%, records 8.8%) | 16.1% | 0.0% | -10.1% |
| brokers.ts: Nack when the job fails | 411 | 220 | 21.1% (lists 14.2%, records 6.9%) | 7.0% | 0.0% | -5.5% |
| brokers.ts: at most two Nacks, dead_letter 3 | 846 | 134 | 26.4% (lists 19.0%, records 7.4%) | 9.8% | 0.0% | -7.0% |
| brokers.ts: at most two Nacks, dead_letter 2 | 140 | 504 | 19.3% (lists 12.0%, records 7.4%) | 8.1% | 0.0% | -4.7% |
| brokers.ts: always Ack | 45 | 1392 | 16.5% (lists 8.3%, records 8.3%) | 13.9% | 0.0% | -11.4% |
| brokers.ts: the dead letter's field | 125 | 522 | 17.5% (lists 9.6%, records 7.9%) | 13.6% | 0.0% | -10.9% |
| brokers.ts: a redelivery past the Ack | 732 | 166 | 31.4% (lists 24.4%, records 6.9%) | 13.8% | 0.0% | -9.5% |
| brokers.ts: again after a Nack | 266 | 309 | 23.2% (lists 15.6%, records 7.6%) | 15.9% | 0.0% | -8.7% |
| brokers.ts: two broker ports, reorder 1 | 43,989 | 98 | 38.1% (lists 38.0%, records 0.1%) | 28.4% | 0.0% | -9.8% |
| brokers.ts: a broker port and a plain one | 43,989 | 98 | 38.1% (lists 38.0%, records 0.1%) | 27.0% | 0.0% | -10.2% |
| brokers.ts: redeliver, always Ack | 45 | 1392 | 16.5% (lists 8.3%, records 8.3%) | 11.9% | 0.0% | -8.6% |
| brokers.ts: redeliver, always Nack | 158 | 453 | 20.6% (lists 11.8%, records 8.8%) | 15.4% | 0.0% | -11.0% |
| brokers.ts: a per component, Nack | 16 | 4240 | 15.3% (lists 7.6%, records 7.6%) | 4.9% | 0.0% | -8.1% |
| brokers.ts: a per component, Ack | 5 | 13568 | 15.3% (lists 7.6%, records 7.6%) | 5.0% | 0.0% | -1.7% |
| brokers.ts: dedup, no reply (its contract is refused since F9'-8 (a)) | 4,527 | 134 | 48.9% (lists 33.1%, records 15.9%) | 19.4% | 11.0% | -17.4% |
| brokers.ts: a body of integers | 43 | 1457 | 16.5% (lists 8.3%, records 8.3%) | 7.7% | 0.0% | -14.8% |
| durable-runtime.ts: queue worker, dead_letter 10, dup 1 | 144 | 497 | 20.6% (lists 11.8%, records 8.8%) | 5.2% | 0.0% | -7.7% |
| po17-o7.ts: a worker with other state names | 45 | 1392 | 16.5% (lists 8.3%, records 8.3%) | 7.5% | 0.0% | -13.3% |

  Conversations take 15.3% to 48.9% of the memory and 2.4% to 28.4% of the time per state, so Q7's threshold of 10% is
  passed. But Q7 says "only if", and layer A is to be built only for a gain (section 0), and the prototype shows none:
  it saves at most 3.4% of the memory, except 11.0% on "dedup, no reply" (4,527 states), and takes longer to
  encode than the general record on every program but one of 193 states. On the large programs the cost is in the tables of the lists of
  conversations, one entry per distinct list, which a compact record does not make fewer; layers B and C do. So layer A
  is not built. The times are the least of three runs and still noisy (the program of 193 states appears twice, at 1.5%
  and -5.9%); the shares of memory are exact.

### 15.2 M2, as built

- **Layer B** is `src/check/broker-orbit.ts` (`signature`, `arranger`), called by `keyed.ts` through `layerB` of `brokers.ts`: on the
  state before it is stored, on the comparison of the rebuild and in the workers. The mate of 9.1 needs no arrangement: its
  successors are those of the stored state in any order of the conversations (Lemma B1). It is on only with
  `--brokers native`, on the ports that meet NB. `not_built` lists `C` where NC holds.
- **NB has two conditions more** than M1: a component that is not written in the language, which Lemma B1 does not audit,
  and `--accelerate` on a program with time (OI-9). The second is the search's own test: a timer, a timeout, an instant or a
  date clock, and not a timeline, which that option does not touch. When the accelerated search is made again without
  acceleration, that search has no layer either, as `search` says.
- **The representative** was first the least `κ` over every order inside the classes of equal signature. With `max` 8 or 9
  and jobs that are all alike it did not end, or ended the process, on a program that `R` proves in a second: the state
  budget does not see that work. It is now the one of section 3.2, with its bound: the same worker takes 55 states at `max
  8` and 105 at `max 12`, at once. The number of orbits is the same, one state for each, where the whole graph is searched; a search that
  stops early may count some states more or fewer (13,522 for 13,524 on a queue worker), since the order of the search is another.
- **What building it found in this document**: the length of the counterexample (Corollary B), the count with time (OI-10),
  the states of Lemma B2 that differ in more than names, and the two conditions above. Each is corrected where it stands.
- **F9' did not land first.** It changes verdicts, so it waited for the owner's review, and landed after M2 as a change of its
  own. The gates of layer B run on it now.
- **The regression of the native counts, for the review (O5).** States, and transitions where the search explored the whole
  graph. The result, the violation and the number of steps are the reference's on every row; "another run" marks a
  counterexample with other steps. F9' changed one row, the design's Worker, and no other output of either mode; and it refuses the contract of one
  program, whose place another one takes.

| Program | reference | native | result |
|---|---|---|---|
| examples/queue-worker/component-always-nack.viz | 468 | 272 | handled, 8 steps |
| examples/queue-worker/component.viz | 1,206 / 4,544 | 638 / 2,624 | proved |
| test/conformance/cases/broker/component.viz | 193 | 128 | handled, 5 steps |
| bench: queue worker, dead_letter 3, max 1 | 1,206 / 4,544 | 638 / 2,624 | proved |
| bench: queue worker, dead_letter 5, max 1 | 2,322 / 8,756 | 1,218 / 5,012 | proved |
| bench: queue worker, dead_letter 3, max 2 | 60,258 | 13,522 | handled, 10 steps (another run) |
| bench: queue worker, dead_letter 4, max 2 | 203,163 | 43,764 | handled, 13 steps (another run) |
| table: queue worker, dead_letter 2, max 2, kept | 209,450 / 1,289,771 | 58,414 / 382,557 | proved |
| table: always-nack worker, dead_letter 3, max 2 | 13,865 | 3,196 | handled, 8 steps |
| table: case broker, max 1 | 193 | 128 | handled, 5 steps |
| table: case broker, max 2 | 1,190 | 430 | handled, 5 steps |
| brokers.ts: the design's Worker (loss 1) | 90 / 332; with F9' 2,864 / 9,621 | 58 / 236; with F9' 1,011 / 3,598 | proved |
| brokers.ts: always Nack | 232 | 142 | handled, 8 steps |
| brokers.ts: Nack when the job fails | 411 | 238 | handled, 8 steps |
| brokers.ts: at most two Nacks, dead_letter 3 | 846 / 2,757 | 456 / 1,649 | proved |
| brokers.ts: at most two Nacks, dead_letter 2 | 140 | 90 | handled, 5 steps |
| brokers.ts: always Ack | 45 / 124 | 29 / 92 | proved |
| brokers.ts: the dead letter's field | 125 / 389 | 88 / 315 | proved |
| brokers.ts: a redelivery past the Ack | 732 | 433 | queue_full, 10 steps |
| brokers.ts: again after a Nack | 265 | 158 | again, 7 steps |
| brokers.ts: two broker ports, reorder 1 | 43,989 / 237,708 | 12,070 / 81,658 | proved |
| brokers.ts: a broker port and a plain one | 43,989 / 237,708 | 22,947 / 139,353 | proved |
| brokers.ts: redeliver, always Ack | 45 / 124 | 29 / 92 | proved |
| brokers.ts: redeliver, always Nack | 158 / 540 | 88 / 353 | proved |
| brokers.ts: a per component, Nack | 16 / 22 | 16 / 22 | proved |
| brokers.ts: a per component, Ack | 5 / 6 | 5 / 6 | proved |
| brokers.ts: dedup, no reply (its contract is refused since F9'-8 (a)) | 4,527 / 19,488 | 2,301 / 10,204 | proved |
| brokers.ts: dedup, a Nack, and another job (in its place) | 180 / 600 | 100 / 393 | proved |
| brokers.ts: a body of integers | 43 / 99 | 28 / 69 | proved |
| durable-runtime.ts: queue worker, dead_letter 10, dup 1 | 144 | 103 | queue_full, 4 steps |
| po17-o7.ts: a worker with other state names | 45 / 124 | 29 / 92 | proved |

- **The gates.** `test/brokers-orbit.ts` has G1 to G5 for B and mutations 1, 2, 7, 13 and 15; `test/brokers-native.ts` has 10 (G0).
  - *Lemma B3 and the bound*: 6,000 states made at random, each in six orders and names, with ten mutations of the module;
    max 7 to 12 against `R`; and the bound lowered to 1, for the search made again.
  - *Mutation 7* is the rebuild that takes any edge. The other half, a last step that takes the first violation and not the
    reported one, no program shows without collections (some 200 were tried): two violating deliveries at one state need two
    conversations open, and at the first level one of them is a step too many. The code keeps the test of the violation.
  - *Mutation 10* gives no wrong answer. With NB's test of a timeout dropped, no program had other results, and no state
    other futures: the state holds the clock of a conversation in its entry, so the clock moves with it. NB still excludes
    timeouts, since Lemma B1 is not proved for them; this is evidence for OI-3.
  - *What the gates compare* is counted, with a least number: both modes end by themselves on 41 of the 49 programs of the
    corpus and 71 of the 110 random ones (74 before F9', and since F9'-1 with 2,000 states for 1,500), those that spend them with
    4 times as many. They compare the level of a
    violation and the number of states with time too, the goal that is not reached, the external of a cut, timelines, date
    clocks and `everyOrder`.
  - *Mutation 13* needs workers that run the mutated copy (`workers` in `test/mutant.ts`), with a control that they do.
  - Leaving a part out of the signature is no error: the classes grow, and so does the time, not the graph.
- **The time per state is higher** (OI-11).

## 16. Open items

- **OI-1, a redelivery after a lost `Ack` (closed by F9', solution (a); the runtime's side is section 9 of
  [f9-redelivery-proof.md](f9-redelivery-proof.md)).** Under F9, `rd` was cleared when the component sent `Ack`, so a run where
  the `Ack` is lost (with `loss` on the port) has no redelivery of that message; a real at-least-once broker
  redelivers it after its visibility timeout or from its last committed offset. `R` has a nearby behavior: the peer
  may reopen the same key with the same body once the conversation closed (a check of a worker that always acks, with
  `for each k: at_most 1 jobs[k]?Job`, finds it in five steps). On a `dedup` port the two differ: the reopening is a new
  message (new id, the handler runs), a real redelivery is a copy (same id, replayed). That every observation of the
  copy is covered by the reopening is not proved. It is part of the row assumption today, and not item 3's to change
  (PO5 relates the native search to `R` as it is). Proposed solutions: (a) F9': `rd` lives until the broker takes
  the `Ack`, so a lost `Ack` leaves the redelivery enabled; a semantics change with a regression update, and Theorem C
  still holds, since under (c2) no `Ack` is lost and a take that clears `rd` disables nothing that was enabled while
  the `Ack` was pending; (b) decide it with N5 in 0.4's M2, where the real queue is proved against the machine of 3.3. **Decided (Q8 (b)):**
  solution (a), F9', as a separate change with its own proof note (this machine and Lemma C0 restated under F9') and a
  regression update reviewed by a human (O5), in 0.2. It landed after M2, with the owner's approval of the outputs it
  changes.
- **OI-2, layer C with `loss` or `dup` on the port.** Decided (Q10 (a)): in 0.2, as milestone M3b, built only once
  its proof closes. Proposed: the closure decides each reply's fate at once, among
  the take, a loss (if the budget allows) and a copy followed by the take (the copy left in `co`, taken later by an
  ordinary step). A proof sketch: a loss or a copy of a reply reads only `co` and the shared budget; moving it to
  right after the reply's send keeps every run, since a later loss or copy elsewhere that the run made first had at
  least one more unit of budget at its point (the run spent both). The proof needs Lemma C0 restated with copies of
  replies in `co`, and it would bring layer C to the durable profile and to the SQS-like row.
- **OI-3, time on a broker port.** B needs the zone's clocks to be renamed with the entries that hold them; C needs
  the take to commute with time passing in the zone graph (a step with no guard and no reset leaves the zone as it
  is). Proposed: prove both on the zone representation of the keyed checker, with G3 on the timed corpus.
- **OI-4, symmetry on every keyed port.** Lemma B1's audit does not use F9; it reads the rules of keyed ports in
  general. Proposed: extend NB to every keyed port with no clock in its conversations, after the audit is repeated for
  `requires` ports (the component's `new` keys) and `key exchange`; a quotient for many programs beyond brokers.
- **OI-5, `Publish`.** The producer's side has no F9 freedom; its broker answers `Accepted` or `Rejected`. B applies
  under OI-4; a take of `Put` is a candidate for C with its own Lemma C0. Proposed: with OI-4.
- **OI-6, the reported violation.** With several violations at the first level, each mode reports the one its order
  meets first (PO5 item 2). Decided by Q5 (a): each mode its own first violation, each replayed through `R` by
  `viz run`, so nothing reported is unproved; Q5's option (b) stays available if the owner later wants the property
  named to be the same in both modes.
- **OI-7, layer C with `pure` externals over opaque or ordered values.** (c5) keeps C off such programs, because `tidy`
  forgets memo entries before it removes conversations (Lemma C1 fails on the memo, section 2.2), and (c5) stays until
  one of the solutions below is proved. Write `s` for a state of `R` right after a take whose conversation's `last`
  held the only reference to `x`, with a memo entry `f(x) = r`, and `t = forget(s)` (`s` without the memo entries
  whose arguments are nowhere else outside the memo). `s` and `t` are not bisimilar. `s` keeps the entry for one step
  (the next step's `tidy` drops it unless that step brings `x` back), and in that step the environment may send `x`
  again (the canonical form, whose values present are those the environment chooses from, reads the memo): the state
  `s1` after it holds `x` and the entry `f(x) = r`. `t` has no `x`, so its matching send is of a new value `y`, and the
  state `t1` holds `y` with no entry: a later call `f(y)` may answer `not r` in `t1`, never in `s1`. Proposed: (a) the
  closure ends with one more `forget` after its removals, and a lemma that `s` and `t` have the same observations at
  every level, proved by two step-for-step simulations instead of a bisimulation:
  - `S`, `t` simulates `s`: `u S v` iff `v` is `u` up to renaming except that the memo of `v` is a subset of the memo
    of `u`. Each action of `u` is matched by the same action of `v`: a value present in `u` and absent from `v` (the
    argument of a missing entry) is renamed to a new value of `v`; a call that an entry of `u` answers and `v` lacks
    is free in `v`, which takes the same result (a `pure` external's result is a boolean) and records it; the `for
    each` choices a new value opens in `v` (`introduce`, `fresh`) are forks that include not watching, the choice `u`
    makes, since in `u` the value is not new; `new` takes a value absent from `v`, the state before the step, a
    renaming apart; and `forget` keeps in `v` only entries whose arguments are present outside the memo, hence present
    in `u`, where it keeps them too, so the subset holds after the step;
  - `D`, `s` simulates `t`: `u D v` iff `u` and `v` are equal up to renaming once both drop the memo entries whose
    arguments are nowhere else outside the memo. Each action of `v` is matched by the same action of `u`, and a new
    value of `v` by a value absent from `u`, memo included (so never a dropped argument, which `new` avoids as well,
    since `freshValue` reads the memo); after the step, `u`'s `tidy` drops the entries `v` lacks (their arguments are
    still nowhere else), so the two states are equal up to renaming.

  The call cap breaks `S` as `R` counts today. A search lists at most 12 results of one run, a call the memo answers
  does not count, and a run that needs a 13th is cut (D6, spec rule 5.3; `MAX_EXTERNAL_CALLS` in `step.ts`). So the
  free call of `v` that `S` matches to a memo answer of `u` costs `v` one result that `u` does not spend: from `s`, the
  environment sends `x` again and its handler calls `f(x)`, which the memo answers, then 12 non-`pure` externals, and
  the run is listed and may end in a violation; the same run from `t` (with `y`) needs a 13th result and is cut. The
  verdicts may differ (a violation against a cut's `inconclusive`), and Theorem C's "`G_N` has a cut iff `G_R` has one"
  fails. `D` is not affected: a run of `u` needs no more results than the matching run of `v`. Option (b) below meets
  the same case: `R` keeps the run that sends `x` again before the take, which `N`, whose take is fused, matches only
  with a new value. Proposed for the cap: (i) D6 counts every call of a run, those the memo answers included, so `u`
  and `v`, which make the same calls, are cut at the same call; a change of `R` (spec rule 5.3, the count in
  `step.ts`) with its own proof note and a regression update reviewed by a human (O5), since a run that reaches the
  cap only through memo answers is cut where it is listed today; (ii) Theorem C restated one-sided on cuts for these
  programs: `N` may meet a cut where `R`'s run is answered by an entry `N` dropped, so its verdict may be
  `inconclusive` where `R`'s is a violation, never `proved` where `R`'s is not; sound, but no longer PO5 item 1 as
  restated under Q1 (c), so the owner would have to accept it.

  With (i), `s S t` and `s D t` hold as relations on runs: `checkState` and the goal positions do not read the memo,
  and a run's observations, a cut included, depend on its calls and their results, which the matching keeps. So every
  run from `s` has a run from `t` with the same observations step by step, and conversely. That is not yet the same
  observations in the two successor lists, because a cut drops runs the search would list: `expand` lists the runs of
  an action depth first, the result `false` before `true`, and at a cut it lists no other run of that action at that
  node (D6, spec rule 5.3; `stack.length = 0` in `keyed.ts`). `t`'s free call has both results where `s`'s memo has
  one, so a run of `t` on the other result, which `s` does not have, can be cut first and drop the run that matches
  `s`'s. The case: the entry is `f(x) = true`, the run on `true` is short and ends in a violation, the run on `false`
  makes 12 more calls. `s` answers `f(x)` from the memo and lists the violation; `t`'s free call `f(y)` lists `false`
  first, cuts it at its 13th result and never lists the run on `true`: `s` has a violation where `t` has a cut. (i)
  does not change it: `t` has no memo answer, and `s`'s violating run has one result. Checked with `viz check` on two
  programs that make this edge from a state with the entry `f(1) = true` (a first message calls `f(1)`, a second calls
  `f(1)` or `f(2)`, then sends a message the protocol refuses on `true` or calls 12 other externals on `false`): with
  `f(1)`, the memo answer, a `send_outside_protocol` violation; with `f(2)`, a free call, `inconclusive`, cut at
  `p(12)`; with `f(2)` and 11 other calls, the violation again. What (a) with (i) proves: a cut is met at the same
  levels from `s` and from `t` (a cut of a run of `s` is a cut of its match in `t`, unless `t` cut that action at that
  node first; a cut of `t` is one of `s` by `D`, whose matching action makes the same free calls in the same order);
  every violation, obligation, deadlock and completed goal met from `t` is met from `s` at the same level (`D`); and
  one met from `s` is met from `t` at the same level unless `t` met a cut first, at that level or before, on the path
  its match follows. So the verdict from `t` is the verdict from `s`, except that it may be a cut's `inconclusive`
  where `s`'s is a violation: never `proved` or `unreachable_goal` where `s`'s is not, and a counterexample found from
  `t` maps through `D` to a run of `R`, which `viz run` replays. That is one-sided, as (ii), not PO5 item 1, so
  Theorem C as stated is not proved by (a) with (i). Proposed to close it, beside (i): (iii) a cut drops no other run
  of its action: the search lists every run of the action at that node, and the cut is still met (the mode without
  pruning the search already uses to rebuild a counterexample past a cut); with (i) and (iii), every run of `s` is
  listed from `t` with its observations, and the cuts are met at the same levels, so the two states have the same
  observations at every level and the lemma holds as written above. A change of `R` (spec rule 5.3's "no other run of
  it there is listed", `expand` in `keyed.ts`) with its own proof note and a regression update reviewed by a human
  (O5): a violation now listed after a cut of the same action is reported where the verdict is a cut's `inconclusive`
  today, and the runs listed past a cut add to the counts. That number is bounded, but not by the cap on one run's
  results, which bounds no number of runs: the runs of one action at one node are the leaves of its tree of choices, at
  most `2^12` sequences of counted external results (each `true` or `false`, at most 12 in a run) times the `for each`,
  test and order choices the run makes, each bounded by the state's collections; that is the same finite set the action
  lists today when it meets no cut, and every new state those runs reach is a stored node under the state budget, as any
  other. The rebuild of a counterexample past a cut counts only its cut runs against the budget (`cutRuns`,
  `limit.trace_rebuild`); its other runs are bounded per action and node by the same tree, and per rebuild by the sum of
  that bound over the nodes of the path. (iv)
  Theorem C restated one-sided for these programs, as in (ii), only for a violation behind a cut, which the owner
  would have to accept. (b) below meets the case as well, for the reason it needs (i). The successor lists differ
  (`t`'s free call lists both results where `s`'s memo answers one), so the first violation within a level may differ,
  which Q5 (a) (OI-6) allows. To be written in M3b's proof note, with Lemma C1 and Theorem C restated over these
  simulations and the extra `forget` (the closure no longer a function of `R`'s nodes alone, so PO5's count bound is
  restated there too); checked by G3, extended to check `S` and `D` on the corpus, and G4 on programs with `pure`
  externals that re-send a value after its conversation's take, among them the cap case above (a handler that calls
  the external on the re-sent value, then 12 non-`pure` externals: cut from both `s` and `t` under (i), or from
  neither) and the case of the cut that drops a run (a handler that calls the external on the re-sent value, with the
  entry `true`, then on `true` a violation and on `false` 12 non-`pure` externals: the violation from both `s` and `t`
  under (i) and (iii)); (b) `tidy` in `R` forgets after the removals, a change of `R` with its own proof note and a
  regression update reviewed by a human (O5), as F9', which needs (i) as well. Recommendation: (a) with (i), with M3b:
  (i) is the one change of `R` both options need for the cap, and (a) adds no other. Open after the owner's decision
  below: (a) with (i) proves only the one-sided result above; the owner is to choose (iii) or (iv) before M3b's proof
  note, and (c5) stays until then.
- **OI-8, a message that always fails, on a `dedup` broker port (closed by F9', solution (b): `nk` counts the broker's sends;
  rule 2 of [f9-redelivery-proof.md](f9-redelivery-proof.md) is the bound asked for, and its section 8 has the gates and the
  mutations).** What follows is F9's behavior. A copy of a message whose `dedup` record holds the
  handler's `Nack` is replayed (section 1.1): no handler runs, `brokerReply` is not called, and the replayed `Nack` does
  not count toward `dead_letter` (`nk` unchanged). Two moves deliver such a copy, each keeping the message's id:
  `redeliver` (a copy of `rd` into `ci`) and `dup` (rule 7: a copy of the `Job` while it waits in `ci`, within the
  port's `dup` budget). Either needs `dedup` and `dead_letter N` with `N` at least 2 on the port. With `dead_letter 1`
  there is none: the first delivery of a message has no record, its handler runs, and its first `Nack` brings `nk` to
  1, which emits `p~DeadLetter`, clears `rd` and drops the copies in `ci` (`brokerReply`). Without `dead_letter`, a
  message whose handler always sends `Nack` is redelivered without end on any port with `redeliver`, with or without
  `dedup`: no bound was declared, so that loop is the declared semantics, not this gap. With `dup` and without
  `redeliver`, the gap is bounded: a copy made while the `Job` waited is delivered after the handler's `Nack` and
  replays it, so a message gets a handled `Nack` and up to the `dup` budget of replayed ones and is not dead-lettered,
  where without `dedup` each copy runs the handler and its `Nack` counts (checked with the step function and `viz run`
  on a port with `dedup`, `dup 1` and `dead_letter 2`, no `redeliver`, and a handler that always sends `Nack`: the
  original's `Nack` brings `nk` to 1, the copy's delivery replays it, `nk` stays 1 and no `jobs~DeadLetter` happens;
  without `dedup` the copy's `Nack` is the second and `jobs~DeadLetter` happens). With `redeliver`, it is not: on a port
  with `redeliver`, `dedup` and `dead_letter N`, `N` at least 2, a message whose handler always sends `Nack` is
  redelivered without end and never dead-lettered (the probe of section 1.1: three redeliveries, `nk` stays 1), where
  without `dedup` it is dead-lettered at its `N`-th `Nack`. A run of `R` can therefore loop on one message forever: a
  progress gap, which `R` reports neither as a violation nor as a dead letter, and which `dead_letter` was declared to
  bound; with `dup` alone, a dead letter that the same run without `dedup` emits may be missing. Proposed: (a) count a
  replayed `Nack` toward `dead_letter`, whichever move delivered the copy: the record keeps the count, each replay of
  a `Nack` from the record adds one, and the `N`-th emits `p~DeadLetter` as a handler's `N`-th `Nack` does; (b)
  dead-letter by the broker's delivery count, as at-least-once brokers do (a count of the deliveries of the message,
  kept with `rd`, each `redeliver` and each delivery of a `dup` copy adding one, and the `N`-th delivery not
  acknowledged dead-lettering it), whatever the component replays. Either changes `R`, so it belongs with the F9' work
  (owner decision Q8 (b), brought into 0.2): one proof note with F9' (the machine of 3.3 and Lemma C0 restated with the
  count), a regression update reviewed by a human (O5), before M2. Its proof obligation: a bounded-delivery lemma, the
  property the gap breaks: on a port with `dead_letter N`, with or without `dedup`, every message gets at most `N`
  `Nack`s, handled or replayed (after a `redeliver` or a `dup`), before it is acknowledged or dead-lettered (under
  (a)), or is delivered at most `N` times, original, redeliveries and `dup` copies together (under (b), which also
  bounds the redeliveries of a message whose handler sends no reply, which (a) leaves unbounded); and two gates: the
  probe above made a test of `R` (a `dedup` port with `redeliver`, `dead_letter 2` and a handler that always sends
  `Nack`: the message dead-lettered at the bound, as without `dedup`), and the `dup` case made one (a `dedup` port
  with `dup 1`, `dead_letter 2`, no `redeliver`, and the same handler: the message dead-lettered at the copy's
  delivery, as without `dedup`), with the mutation "a replayed `Nack` not counted" (for (a), or "a redelivery not
  counted" and "a `dup` copy's delivery not counted" for (b)) failing them, and G2's broker ports with `dedup` and
  `dead_letter`, with and without `dup`, compared in both modes after the change.
- **OI-9, layer B with `--accelerate`.** Found while M2 was built. Theorem B of item 7 skips the periods of a timer from a
  state that comes back to itself. Under layer B it comes back to its orbit: the same state with the conversations in another
  order, for which that theorem is not proved. So NB fails for a program with time under `--accelerate`, and the port is searched by `R`.
  Solutions: (a) prove item 7's theorem for a cycle that closes up to a permutation, from Lemma B1 and the finite
  order of a permutation; (b) keep item 7's test on the state with its own order, so that only a cycle that closes exactly is
  skipped, and prove that B then changes nothing in it. Recommended: (b), the smaller proof.
- **OI-12, the states past the bound.** A program with a state of more than 120 arrangements loses layer B for the whole
  search. No program of the corpus and no random one passes 6. Solutions: (a) use the automorphisms that two arrangements of
  one `κ` show to leave others out, as the tools that compare graphs do; (b) keep the layer for the other states and store
  that state as it is, with a proof of the count. Recommended: (a), when a program needs it.
- **OI-13, the order of the `dedup` records in the stored form.** It is kept as it is and read by nothing, so states that differ in it alone are stored apart, in both modes, and Corollary B is weaker for it. Solutions: (a) sort the records in the canonical form and in the encoding of the store, by the names of their ids, with item 11's proof made again for that place; the counts of programs with `dedup`
  change, and a human looks at them; the second look of 9.2 and the sort in the self-check then go; (b) leave it. Recommended: (a), with the next change of the encoding.
- **OI-10, the count with time.** `states(N) ≤ states(R)` is not proved for a program with time on another port (Corollary
  B). No test met a larger native count (the gates ask for it: a larger one is a failure to look at). Solutions: (a) store
  zones so that the stored set does not depend on the order (remove a stored zone that a new one includes), which changes
  the counts of every program with time; (b) state the bound over the states without their zones, which are one per orbit,
  and report both counts. Recommended: (b).
- **OI-11, the time of layer B.** The representative costs some 25 to 110 microseconds for each successor, more with a larger `max` (signatures, and
  for a tie the test of Lemma B3). Where B removes three states of four the search is faster; on "a broker port and a plain
  one", which has half the states, it takes twice the time (7.7 s against 3.4 s, the least of three runs). Solutions: (a)
  compute the signature and the key from the records of item 11's store, which most successors share with their parent, and
  not from the text; (b) keep the arrangement of a port whose conversations the step did not change. Recommended: (a),
  measured before the native mode becomes the default (Q2).

- **OI-12, layer C on the ledger of F9'.** Sections 3.3, 3.4, 7 and 8 use rules that F9' changed: when `rd` goes, what `nk`
  counts, the dead letter at the last `Nack`, and the place of `max`. The search has the part of the closure that is proved for
  the new rules (Lemma T of f9-redelivery-proof.md, in both modes), so what is left to gain is smaller: 42 states to 22 on the
  queue worker. Solutions: (a) prove C again on the ledger, as an extension of Lemma T to the contracts and faults that it leaves
  out; (b) drop C, and keep Lemma T. Recommended: (a) measured first on the programs where it could matter, and (b) if none has a
  gain above 2.

## 17. Decisions for the owner

**Decided by the owner (2026-12-19):** Q1 (c), all three layers (A, then B, then C), with the design's PO5 row and gate restated; Q2 yes, native by default once M3's gates pass, keeping `--brokers reference`, with one reviewed regression update (O5). **The other questions, decided by the owner (2026-12-19) under the condition that each obeys the principles of the design:** Q3 (a), Q4 (a), with (c) as OI-4 after M3, Q5 (a), Q6 (a), with (c) only if a program of the corpus needs it, Q7 (a), Q8 (b, changed under the owner's condition: principles 4 and 5 of the design, proven and the closed loop: under (a) every 0.2 verdict on a broker port rests on a row assumption that an at-least-once broker is known not to keep after a lost `Ack`, a behavior outside the model that nothing proves or reports until 0.4; with (b) F9' puts that redelivery in `R`, with its own proof note and a reviewed regression update (O5), in 0.2 and before M2, not deferred to 0.4), Q9 (a), Q10 (a), as milestone M3b, built only once its proof closes.

**Decided by the owner (2026-12-24):** F9' becomes the semantics of every broker port, both parts (`acked` and `counts`),
knowing that programs proved before may be refused. What a broker does with a message whose last delivery has no reply
(F9'-1) was not part of the approval. The review then found that a violation of F9 can also become another one, or `proved`:
section 5 of f9-redelivery-proof.md lists the changes.

**Decided by the owner (2026-12-25), for 0.2:** that list is accepted; a message whose `N`-th delivery gets no answer is given up
(F9'-1, solution (c)); a port with `redeliver` or `dead_letter` needs a contract that takes one message of a conversation at a
time (F9'-8, solution (a)); and the spec's row of a partitioned log is an approximation. Several messages without an `Ack`, and
`rewind`, are for 0.4 (D-MSG-4). Then, the same day, the ledger that the broker alone writes, which replaces the first form of
F9': a send counts and not a delivery, the place of `max` is free at the `Nack`, `dead_letter` needs `redeliver`, the dead letter
may come later than the last `Nack`, and the adapter has the three duties of section 6 of that note (A1, A5 and A6; there are eight now).

**Decided by the owner (2026-12-20):** OI-7 as recommended: (a) with (i), with M3b: the two simulations of (a), and
D6 counting every result of a run, memo answers included (a change of `R`: spec rule 5.3, the count in `step.ts` and
the text of `limit.external_calls`, with its own proof note and a regression update reviewed by a human). (c5) stays
until it is proved.

**Decided by the owner (2026-12-20), later the same day:** OI-7's cut case as recommended, (iii): a cut drops no other
run of its action (every run is listed and the cut is still met), a change of `R` (spec rule 5.3 and `expand`) with its
own proof note and a regression update reviewed by a human, built with (i) in M3b. (c5) stays until (a), (i) and (iii)
are proved.

- **Q1. What PO5 promises.**
  - (a) An isomorphism only (layer A): counts, order and counterexamples identical; the gain is memory and time per
    state, likely small after item 11.
  - (b) A strong bisimulation (A and B): the verdict and the level of the violation identical (the length up to one step:
    Corollary B), counts smaller (1.8
    to 5.5 times on the measured programs).
  - (c) (b) and the reduction C: the verdict identical, counterexamples shorter, counts 2.7 to 21 times smaller.
  - Impact: (b) and (c) restate the design's PO5 row as section 4 (gate: "identical verdicts; counts of a whole
    graph at most the reference's, and identical in the reference mode") and need the regression update of Q2.
  - **Recommended: (c)**, B before C (M2, M3), each layer on only once its gates pass.
- **Q2. The default mode.**
  - (a) Native opt-in, the reference by default: PO18 untouched for the default; agents get the gain only if they ask.
  - (b) Native by default once M3's gates pass, `--brokers reference` kept, both modes in every gate; one regression
    update of the native counts and counterexamples, reviewed by a human (O5); PO18 then applies within each mode.
  - (c) Native only, the reference removed: contradicts the design ("the library component stays, as the reference").
  - **Recommended: (b).**
- **Q3. The reference.**
  - (a) `R`, the step function's F9 semantics, and the design's sentence "in 0.1 a broker is a component of the
    standard library" corrected to "the std contracts and F9's freedoms, run by the step function's generic peer".
  - (b) Write a broker component in VIZ now and prove the native search against it: it cannot be composed with the
    user's component before N8, so the proof would still go through `R`.
  - **Recommended: (a)**; the broker written in VIZ is 0.4's (N1).
- **Q4. Which ports.**
  - (a) B under NB (every broker port without a clock), C under NC (the `Deliver` shape).
  - (b) Only the `Deliver` shape for both.
  - (c) B on every keyed port now (OI-4), which needs the wider audit first.
  - **Recommended: (a)**, with (c) as OI-4 after M3.
- **Q5. Which violation is reported.**
  - (a) Each mode its own first one; the native one is proved to be a violation of `R` by its replay.
  - (b) A canonical rule for both modes: the search finishes the first violating level and reports the least
    `(kind, property)` in the order of the program. It costs the rest of that level (about 92,000 states, as the
    scratch explorer counts the whole level, against the checker's 60,258 on "dead_letter 3, max 2"), changes 0.1's
    choice in some programs (a regression update), and makes the property the same in both modes under B; under C
    the first violating level differs, and so may the property.
  - **Recommended: (a).**
- **Q6. The representative.**
  - (a) Exact: the least `κ` over the sorted arrangements (section 3.2), one per orbit; the count is the number of
    orbits, a property of the program that any later engine (parallel, 0.3's) can be compared with; the cost grows
    with the factorial of the largest class of equal signatures.
  - (b) A normal form that is not always the least (the signature sort with ties left in the stored order): cheaper,
    still sound (each node is in its orbit), but an orbit may be stored more than once and the count depends on the
    rule, which every later engine must then copy.
  - (c) (a), falling back to `R` for a port whose largest class exceeds a bound, with the reason in the JSON.
  - **Recommended: (a)**; measured at M2, and (c) only if a program of the corpus needs it.
  - *As built:* (a), one representative for each orbit, without the factorial for entries that are alike; and (c) for a
    state that has too many arrangements left all the same (section 3.2). The gate for "no program of the corpus needs it"
    was wrong: `max 8` with equal jobs, which no program of the corpus has, did not end.
- **Q7. Layer A.**
  - (a) Build it only if a profile at M1 shows that broker conversations cost more than 10% of the memory or the time
    per state after item 11's encoding and sharing.
  - (b) Build it regardless.
  - (c) Drop it.
  - **Recommended: (a)**, as item 11 measures first.
- **Q8. OI-1 (a redelivery after a lost `Ack`).**
  - (a) Item 3 stays neutral; decide with N5 in 0.4's M2.
  - (b) F9' now, as a separate change with its own proof note and regression update, before 0.4's M1. **Chosen, and landed.**
  - **Recommended: (a)**, with the open item in docs/spec.md's broker section now, so that the row assumption names it.
- **Q9. The output.**
  - (a) `search.brokers` and per port the layers or the failed condition in the versioned JSON, the ledger rows of
    section 13 in every native verdict, and a line in the text output.
  - (b) Only a line in the text output.
  - **Recommended: (a)**: agents read where the proof ends (principle 6).
- **Q10. OI-2 in 0.2.**
  - (a) Prove and build C with `loss` and `dup` (OI-2) in 0.2, as milestone M3b, if its proof closes.
  - (b) Leave it to 0.4.
  - **Recommended: (a)**: without it, durable services, whose profile puts `dup` on every port, get B only.

**Decided under the owner's standing approval (2026-12-20):** ρ is the least κ among the arrangements whose
conversation entries are in signature order (3.2), not the least κ over all permutations: the set is the same for
every state of an orbit, so Lemma B2 and Theorem B hold with one node per orbit, at the cost Q6 states.

**Decided under the owner's standing approval (2026-12-20), later:** the signature writes each ordered value by its
rank name, as `sortEntries` does, rather than leaving ordered values out (3.2); under OI-8 (b) each delivery of a `dup`
copy counts, so `dedup` never changes whether a message is dead-lettered; the runs past a cut need no new counter,
since the runs of one action at one node are finite and new states fall under the state budget.

## 18. For the reviewer

1. Check Lemma B1's audit against every reader of `cv` in `step.ts` and `keyed.ts`: no rule may read an entry's
   position (`enabled`'s order is allowed: it only orders the list).
2. Check Lemma C0's induction against `deliver` (its `dedup` replay before the protocol gate, which calls no
   `brokerReply`), `sendConv` (the protocol before the queue), `brokerReply` and `tidy`, in particular the dead
   letter's `co = [Nack]` with `o = 0` and a replayed `Nack` reaching *replied* with `nk` unchanged.
3. Check Lemma C1's case of a value that the take removes from the state: the opening with it, then the take, against
   the take, then the opening with a new value and the `for each` choice false.
4. Check that (c3) is enough for "handlers do not read `c`": a send from a handler of `p` to another conversation of
   `p` breaks it, and (c3) refuses that.
5. Check Lemma C2 against `checkState`: `quiet` and `free` are set by any message in flight on a keyed port; and
   that goal positions move only on events, so a take keeps them.
6. Check section 9's rebuild: the first edge with the right image exists at the concrete state, by Lemma B1 and
   Theorem C, and is listed there, by the listing past cuts when the pruned one misses it; its budget ends in
   `limit.trace_rebuild`, never in a silent loss; and the takes it writes are enabled there.
