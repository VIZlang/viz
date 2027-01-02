# N8: composition, end-to-end properties across components (research)

The research document for 0.4's composition (N8 in docs/design/roadmap-0.3-0.4.md, section "Proof obligations of
'proven end to end'"). The roadmap gives N8 three parts: a `system` declaration, a per-message-key cutoff for
pipelines of `per key` components, and assume-guarantee for the rest. Its gate is an end-to-end property proved, such
as "every confirmed job is processed with effect exactly once" for the queue-worker example and its producer (a target
the owner replaced by S1 to S3 and L of section 7.2, decision Q2). N8 is on 0.4's critical path: 0.4 is released only
when it closes. **Status: research; reviewed; the owner's decisions are taken.** The owner accepted the target S1, S2,
S3 and L of section 7.2 in place of the roadmap's, and the recommendation of each of Q1 to Q12 as written (section 11,
"Owner decisions"). Nothing here is implemented, and nothing changes a verdict. Each theorem below says whether its
proof closes here, closes as a sketch that a proof document must complete, or is open. Where a proof is stuck, the
text says where. The literature is cited by name; the papers marked "(title checked)" in section 12 were checked for
their title, venue and claim only, and are read in full before a proof document relies on them (the roadmap's risk
"some literature was checked only by title").

## 1. The problem

### 1.1 What VIZ checks today

`viz check` checks one component at a time. Each port of the component has a **free peer**: the peer sends any
message its protocol state allows, with any value of each field, and the network and the broker do whatever the
service's `faults` allow (docs/spec.md, "Semantics", rules 1 to 8, and "Brokers"). Call this the component's
**single check**, and write `M(C)` for its transition system. The single check is already compositional in one
direction: the contract of a port is the only thing the component assumes about the other side.

For a `per k: K` component, the per-instance cutoff (docs/design/0.1-language.md, "The per-instance cutoff theorem";
the proof is docs/design/cutoff-proof.md) makes the check of one instance exact for any number of instances,
where the peers keep the conversations of two instances apart (H3 there).
Its restrictions R1 to R5 say that instances share nothing, and R5 says that properties and goals are per instance.

### 1.2 The model of a system

A **system** is a finite set of named component instances (an instance of a `per` component stands for the family
of its instances, one per key) and a set of **links**. A link joins a `requires` port of one instance to a
`provides` port of another, with the same contract. The ports that no link joins are the system's **boundary**: they
keep a free peer, as in the single check.

The **product** `Sys` is the transition system whose state is:

- the variables of every instance of every component (for a `per` component, of every instance created so far);
- for each conversation of each link: the requirer's protocol state, the provider's protocol state, and the two
  queues of messages in flight between them;
- for each boundary port, what the single check keeps for it: the peer's protocol state, the two queues, the
  client's last message;
- the fault budgets of the links (declared by the system, section 6) and of the boundary ports (what remains of the
  components' declared budgets once the links take their share, L2);
- the monitors of the system's properties, and of each component's own properties;
- the clock, the timers of each instance, and any timeline.

Its actions are the rules of the single check, with one change: on a link there is no free peer. A message one end
sends joins the link's queue toward the other end, and is taken there by rules 3 to 5 of the other end. Faults on a
link spend the link's budgets. Time is one clock for the whole system: every instance sees the same elapses, and
each instance's timers fire within its own declared lag.

### 1.3 What an end-to-end property is

An **end-to-end property** is a property of `Sys` whose events belong to more than one instance: for example "for
each message key m, the ledger applies the job of m at most once", whose events are the producer's confirm of m and
the ledger's receipt of `Apply` on the conversation m. It is written in the property language of docs/spec.md
("Properties"), with events named by instance (section 6). A **per-key** end-to-end property is one of the form
`for each m: φ(m)`, where every event of φ is on a conversation with key m.

### 1.4 Why the per-instance cutoff does not cover it

The cutoff's proof projects a run on one instance `j` and keeps only the steps on `j`'s conversations. Three of its
premises fail for a system:

1. **R5 fails by definition.** An end-to-end property sees the events of several instances, of several components.
   The projection on one instance forgets the other instances' events, so the property cannot be judged on it.
2. **The peers are no longer free.** In the single check, the peer of a port may do anything its protocol allows. In
   `Sys` the peer is a component, and the property may hold only because of what that component does (the ledger
   applies a job once because the worker sends `Apply` once). The single check of one component cannot know this.
3. **Instances of different components interact.** The cutoff's Lemma 1 (locality: every step touches one
   instance) holds within one component. In `Sys` a send of one instance changes a queue of another.

The roadmap and 0.1's D9 already put properties across instances outside 0.1 and 0.2: "a theory for several needs
research". This document is that research, for the case 0.4 needs.

### 1.5 The results at a glance

| Id | Statement | Status |
|---|---|---|
| Theorem 1 (projection) | every run of `Sys` projects to a run of each component's single check, so a property proved by a single check holds in `Sys` | closes under side conditions L1 to L8; two lemmas (copy alignment, dedup replay) to write; one discrepancy found (F1) |
| Theorem 2 (A1, per-key cutoff) | for a key-preserving pipeline of `per k` components, a per-key end-to-end property holds for any number of keys iff it holds with one key | closes (section 4.2) |
| Theorem 2' (several keys) | a property over m distinct keys of such a pipeline: m keys suffice | closes, as a corollary |
| Theorem 3 (A2, key views) | a component that couples keys (a queue with a capacity) may be replaced by a per-key **key view** it refines; proofs carry over, violations must be replayed | closes as a sketch, for safety and for `respond` as VIZ defines it |
| Conjecture C1 | a capacity of N gives a cutoff of N + 1 keys without key views | open; not used |
| Theorem 4 (B, circular assume-guarantee, safety) | guarantees proved under assumptions that the other components' guarantees discharge hold in `Sys` | closes (section 5.2), for safety assumptions on peer outputs, on linked ports only (G5) |
| Theorem 5 (B, liveness) | `respond` obligations compose when every linked provider answers in the handler that takes the request (W) | sketch; a provider that waits for another input, acyclic graph or cycle, is open |
| Target | "every confirmed job is applied or parked exactly once" for producer, queue, worker and ledger | reduces to Theorems 2 and 3 and one finite check; blocked on the language gaps of section 7.5 |

## 2. Definitions

- **Event of an instance.** As in docs/spec.md ("Events"): `port?Msg`, `port!Msg`, `port~Refused`, `port~DeadLetter`
  and outcome events, with the instance's name added in a system (`work.jobs[m]?Job`).
- **Run, trace.** A run of a transition system is a finite sequence of steps from the initial state; its trace is
  the sequence of its events. Properties of VIZ are judged on traces (safety forms) or on the states a run reaches
  (`respond`, deadlock).
- **Safety.** Every property form of docs/spec.md except `respond` and goals is a safety property: a violation is
  seen at a finite prefix, and every extension of a violating prefix violates it. Deadlock and `obligation` are
  judged on states (section 5.4).
- **Projection on an instance.** `π_i(ρ)` keeps the steps of a run ρ of `Sys` that change the state `M(C_i)` keeps:
  the steps of instance i, the steps of the other end of i's links that take from or add to i's link queues, and
  the faults on those queues. Elapses of time are always kept.
- **Key-preserving link.** A link whose contract is keyed by `K`, joining two `per k: K` components, such that every
  send of the requiring instance with key k on that link is on the conversation k (`send out[k]!…`, checked
  syntactically: the key expression is the instance key). The providing instance of key k then receives only on
  conversation k, which R2 already routes to it.
- **Slice of key k.** In a system whose links are all key-preserving and whose boundary ports follow P3 (section
  4.1): the instances of key k of every component, their conversations on every link and boundary port (each of key
  k, or the one conversation of an unkeyed boundary port), and nothing else.

## 3. Theorem 1: projection

The base of both parts. It says that the single checks VIZ already runs stay sound inside a system, and states
exactly what a link must satisfy for that.

**Side conditions** (each a typing rule of the `system` declaration, section 6, except L8):

- **L1, same contract.** A link joins a `requires` port and a `provides` port of the same contract (the same
  declaration, or a structurally equal one: same key, messages, fields, queue, order, protocol).
- **L2, fault cover.** Each fault budget of a link (loss, dup, reorder; section 6) is covered on both ends: for each
  budget `b` of instance i that covers a set of ports P, the sum of the link budgets of that kind on links touching
  P is at most `b` (any budget is covered by `any`), and the boundary ports of P keep only the remainder, `b` minus
  that sum, as one budget shared among them (`any` minus a finite sum is `any`). So the faults `Sys` allows on the
  ports of P, linked or not, are together at most `b`, as in i's single check: with `loss 1 on p, q`, p linked and q
  at the boundary, a link budget `loss 1` on p leaves q no loss. A link with no declared fault has none.
  (Alternatives: forbid a budget that covers both linked and boundary ports, simpler but it refuses `loss 1 on p, q`
  outright; or keep each component budget as one pool that link and boundary faults both spend, a link fault
  spending the pools of both ends.)
- **L3, idempotent needs dedup.** If the contract declares `idempotent M`, the providing port is `dedup` (the
  single check of the requirer assumes that the provider discards copies of M; in `Sys` the provider must do it).
- **L4, no refusal on a link.** A linked `provides` port has no reachable refusal: it is keyed by its instance's key
  (one conversation), or the sum of the requirers' `max` on the link is at most its `max`. A refusal in `Sys` moves
  the requirer's protocol state and not the provider's, which no run of the provider's single check matches; the
  lemma that would allow it is not written (decision Q8, accepted as recommended).
- **L5, broker freedoms.** On a linked port that declares `redeliver` or `dead_letter`, the other end is a component
  that performs them (a form 0.4 adds, section 7.5), within the declared freedom: a redelivery only when nothing
  waits in the queue and the replies were taken, a dead letter exactly at the N-th `Nack`. This is the model-level
  part of N5 (contract refinement), and N8 takes it from N5.
- **L6, separate externals and timelines.** Each component keeps its own externals (two components that call an
  external of the same name call two functions) and its own timelines, until a later decision binds them (decision
  Q10, accepted as recommended: separate in 0.4).
- **L7, global freshness.** `new` in `Sys` gives a value absent from the whole state of `Sys` before the step, which the runtime's
  UUIDs give.
- **L8, copy alignment** (to prove, not a typing rule; see F1 below).

**Theorem 1.** Under L1 to L8, for every instance i and every run ρ of `Sys`, `π_i(ρ)` is a run of `M(C_i)` (up to a
renaming of opaque values), with the same events of i in the same order. Hence a safety property of `C_i` that its
single check proves holds on every run of `Sys`, and no instance of `Sys` reaches `send_outside_protocol`,
`queue_full`, `missing_handler` or a `runtime_error` that its single check excludes.

**Proof (structure).** By induction on the length of ρ, define a map `α_i` from the states of `Sys` to those of
`M(C_i)`: the variables of i; on each linked port of i, i's protocol state as the component's state, the other end's
protocol state as the peer's state, and the link queues as the port's queues (minus the copies of L8); i's budgets
minus the faults spent on i's links and on i's boundary ports; i's monitors. Then each step of `Sys` is either
invisible to i (α_i unchanged) or a step of `M(C_i)` from `α_i(s)` to `α_i(s')`, by cases:

1. **A step of i** (rule 5, or a timer, or time): the same rule of `M(C_i)`, since the step reads only i's
   variables and the head of i's queue, and the sends append to the link queues, which α_i maps to i's queues. The
   `queue` limit is the contract's on both sides (L1), so `queue_full` agrees.
2. **The other end j sends on the link** (j's rule 5): rule 1 of `M(C_i)`, the peer sends. It is enabled there: j's
   protocol state allows the message, or j's own step is `send_outside_protocol`, which is j's violation, not i's;
   the queue is below its limit, or j's step is `queue_full`; the values are of the contract's field types, and the
   free peer offers every such value (integers in range, ordered values at every rank and gap, opaque values present
   in i's state or absent; an absent value is any fresh one up to renaming, Lemma 4 of cutoff-proof.md).
3. **The other end j takes from the link** (j's rules 3 to 5): rule 2 of `M(C_i)`, the peer receives; if j's
   protocol state does not allow the message, j rejects it (rule 4) and the free peer ignores it (rule 2): both leave
   the peer state unchanged.
4. **A fault on a link queue or a boundary queue of i**: the same fault in `M(C_i)`, whose budget covers it (L2:
   link and boundary faults on the ports of one budget are together within it).
5. **Any other step** (another instance, another link, a boundary port of another instance) leaves α_i unchanged.

The violations of i are judged on i's events and state, which α_i keeps, so they agree. Protocol conformance looks
circular: i conforms because j's sends conform, and j because i's do. The induction breaks the circle: at the first
step of ρ where any instance leaves its protocol, every earlier step of every instance conformed, so the prefix
before it projects to a run of that instance's single check (cases 1 to 5 use only conformance of the earlier steps),
and that single check reaches the same violation. This is Misra and Chandy's argument for networks of processes, and
the safety case of Abadi and Lamport's composition theorem (section 5.5). ∎ (structure)

**What remains to write, and the finding.**

- **Copy alignment (L8).** Copies differ between `Sys` and the single checks in two places. (a) A copy of a reply,
  arriving at a requirer, is discarded by the requirer's runtime (rule 3); in the provider's single check the free
  client takes it by rule 2, and if the client's protocol state allows the message, that state moves. **Finding F1:**
  for a protocol in which the client's state after a reply allows the same reply again, the single check's client
  state then runs ahead of every real client, and α no longer maps `Sys`'s state to it. The client could then send
  messages no real client would send, which makes the single check stronger than needed (sound for the provider's
  safety, since the free client only gains moves) but breaks the step-by-step map of case 3. Either the map takes the
  copy as a step the free client ignores (needs rule 2 to offer "ignore a copy", a semantic change, O5), or the proof
  uses a simulation instead of a map. (b) Replies that `dedup` replays for a copy of a request are copies in `Sys`,
  discarded at the requirer, while the requirer's single check, under `idempotent`, has the provider discard the
  request copy and send nothing. α drops the copies on requires-side queues, which rule 3 always discards at the head;
  under `order none` and `reorder` a copy may be taken out of order and become the message (docs/spec.md, "With the
  0.1 faults"), and that case is the one to write out. Decision Q9 (accepted as recommended): measure first, then
  the map with a typing rule or a simulation.
- **Deadlock and obligation** are not covered: they are judged on states where "nothing else can happen", and in
  `Sys` that depends on the other components (section 5.4).

## 4. Part A: the per-message-key cutoff

### 4.1 Setting and side conditions

A **key-preserving pipeline** over an opaque type `K` is a system in which:

- **P1.** Every component is `per k: K` for the same `K`, and passes the type rules of the cutoff (R1 to R4).
- **P2.** Every link is key-preserving (section 2). Every linked contract is keyed by `K`; `key exchange` and
  unkeyed contracts are not linked.
- **P3.** Every boundary port is unkeyed or keyed by the instance key: a boundary `provides` port is keyed by the
  instance key (R2); a boundary `requires` port is unkeyed (one conversation per instance), or keyed by `K` with
  every send of an instance on the conversation of its own key (`send out[k]!…`, checked syntactically as in P2), and
  not `key exchange`. R3 alone is not enough: it lets an instance open a conversation keyed by any value it holds, so
  instances a and b that both received the key a could each send one `Req` on `out[a]`, and
  `for each m: at_most 1 C.out[m]!Req` would fail with two keys and hold with one. (Alternatives: keep R3 and name a
  boundary event by its instance's key as well as its conversation's, with P6 ranging over the instance key; or
  keep such ports out of the property's events. Both change P6 and the events of section 6.)
- **P4.** Data independence in `K`: values of `K` are only compared for equality, assigned, stored and sent (already
  a type rule: keys are opaque).
- **P5.** The fault budgets of links and boundary ports are shared by all keys (as in the cutoff, the shared budget
  is the stronger environment).
- **P6.** The property is per key: `for each m: φ(m)`, every event of φ on a conversation with key m, or an event of
  an instance with key m. Several keys: `for each m1, …, mr distinct: φ(m1, …, mr)` (Theorem 2').

There is no restriction on the graph of links: a chain, a tree, a diamond, or a cycle (an instance may answer an
earlier stage on another link), since each link stays within one key.

### 4.2 Theorem 2 (A1)

**Theorem 2.** Let `Sys` be a key-preserving pipeline (P1 to P5) and `ψ = for each m: φ(m)` a per-key property (P6).
Let `Sys_n` be `Sys` where the environment uses at most n distinct keys, and `Sys_1` the system with the one key `#1`
(one instance of each component, all with key `#1`). For every `n ≥ 1`, and for `Sys` with keys fresh forever,
`Sys_n` violates ψ iff `Sys_1` violates `φ(#1)`. The same holds for `respond` and deadlock judged per key (below).

**Proof.** The proof is the cutoff's proof with the slice of a key in the place of an instance.

- **Lemma A (locality of slices).** Every step of `Sys` reads and writes one slice only, apart from fault budgets,
  the clock and timelines. A step of an instance of key k reads its own variables (R1) and the head of a queue of
  one of its conversations (P2, P3: every conversation an instance of key k takes from has key k, or is its own
  conversation of an unkeyed boundary port), and appends to queues of such conversations (P2 on links, P3 on the
  boundary). A boundary peer's action and a fault act on one queue, hence one slice. A conversation of key k on a
  link or a boundary `requires` port is created only by a send of the slice's own instance (P2, P3), and one on a
  boundary `provides` port is routed to the instance of key k (R2), so the slices are disjoint and every state of
  `Sys` is the union of its slices, the budgets, the clock and the timelines.
- **Lemma B (renaming).** As Lemma 3 of cutoff-proof.md, for the product: every component's handlers treat opaque values
  by equality only (P4), so a bijection on opaque values maps runs of `Sys` to runs of `Sys`.
- **Lemma C (fresh values).** As Lemma 4 of cutoff-proof.md: in `Sys_1` the boundary peers offer every value present in
  the slice and one absent one, and `new` is absent from the slice before the step; values held only by other slices are absent
  from the slice of `#1`, so a run that uses them is equal, up to a renaming fixing the slice, to one that uses
  fresh values.

*If.* A run of `Sys_1` is a run of `Sys_n` (and of `Sys`) in which the other keys are never opened: their slices stay
empty, and the budgets spent are the same.

*Only if.* Take a run ρ of `Sys_n` that violates `φ(k)` for a key k. Keep the steps of ρ in the slice of k, the
faults on its queues and every elapse of time and move of a timeline. By Lemma A, every kept step is enabled after
the kept steps before it: the dropped steps never touch the slice's state; the faults kept are at most the shared
budget (P5); the clock and the timelines are kept whole. By Lemma C, values the slice receives that only other
slices made are fresh to it, and by Lemma B rename k to `#1`. The result is a run of `Sys_1` with the same events of
the slice in the same order; φ sees only those (P6), so it is violated at the same event. ∎

**Liveness per key.** VIZ judges `respond` (`obligation`) and deadlock on states where nothing else can happen
(docs/spec.md, "Checks on a state"). In `Sys` those tests must be **per key**, as the cutoff already does them per
instance, and each keeps its meaning in a single check: the slice of k is *quiet for `respond`* when no action of the
slice is enabled other than a fault or a new message of a boundary client, and *quiet for deadlock* when no action of
the slice is enabled other than a fault (a boundary client's enabled send counts as progress, as in docs/spec.md).
In `Sys_n` other slices may move forever, so a global test would be weaker; by Lemma A, the actions enabled in the
slice of k depend only on the slice (and the budgets and clock, which only add faults or elapses), so the slice of k
is quiet in `Sys_n`, in either sense, iff its image is quiet in `Sys_1` in the same sense. The `respond` and deadlock
checks per key therefore agree, with the same argument as the cutoff's last bullet.

**Theorem 2' (several keys).** For a property over r distinct keys, `for each m1, …, mr distinct: φ`, of a
key-preserving pipeline, `Sys_r` (r keys) is exact. Proof: the same projection keeps the r slices of the violating
keys; Lemma A makes them independent of the others. The cutoff is r and not smaller: two slices can only be compared
by a property, never by the system, so with independent slices the theorem is the exact count of the property's
variables. This is the shape of the classical cutoffs for systems of non-interacting processes (Emerson and Kahlon;
Bloem et al.'s survey), in the trivial case where the processes share nothing but the environment.

**Status.** Closes. A proof document must restate it with the product's rules once the `system` declaration's
semantics is in docs/spec.md, and the gate G1 (section 8) checks it as the cutoff's AT4 does.

**What Theorem 2 needs from 0.4.** That the services a pipeline passes through are themselves `per` the message key.
The queue of 0.4 is not: it is one instance per queue, with a capacity, an order and a prefetch window shared by all
the messages it holds. That coupling is what Theorem 3 handles.

### 4.3 Theorem 3 (A2): key views

**Idea.** A component Q whose ports are all keyed by K, but which is not `per K` (it holds a map of messages with a
capacity, delivers in an order, limits a window), couples the keys only in ways that a single key sees as choices:
its `Put` may be `Rejected` because the queue is full, its delivery of m may wait behind earlier messages. A **key
view** `V_Q` is a `per k: K` component with the same ports that makes those choices freely, per key. If Q's
behavior on every key is one that `V_Q` allows, `Sys` with Q is covered by `Sys'` with `V_Q`, and `Sys'` is a
key-preserving pipeline, so Theorem 2 applies to it. This is assume-guarantee in which Q's guarantee is its key view,
and the way thread-modular verification treats each thread against an abstraction of the others (Flanagan and
Qadeer); the per-key guarantees Q1 to Q8 of the roadmap are what `V_Q` encodes.

**Premises.** Let R be a relation between the states of Q's single check and the states of `V_Q` for one watched key
w (the variables of `V_Q`'s instance w, and its conversations of key w):

- **K1, initial.** The initial states are related.
- **K2, simulation per key.** If s R v and Q moves s → s' with events e on conversations of key w (and any events on
  other keys), then `V_Q` moves v → v' with the same events on key w, and s' R v'; if Q's step has no event and no
  queue change on key w, s' R v. The free peers on key w move alike on both sides.
- **K3, progress.** If s R v and `V_Q`'s instance w has an enabled action at v that is not a peer's (a send, a
  redelivery, a dead letter, a timer), then Q has an enabled action of its own at s, on any key: one of its
  handlers can take the head of one of its incoming queues, or one of its timers can fire. A free peer's send or
  take, and a fault, do not count.
- **K4, deterministic view.** `V_Q`'s state for w is a function of the events on key w (its free choices appear as
  distinct events: `Accepted` or `Rejected`).

With K4, K1 and K2 become a safety property of Q's single check: a monitor that watches one key, as `for each` does
(it guesses the key when the key enters the state; docs/spec.md, "What the checker explores with keys"), runs `V_Q`
on that key's events and fails when Q makes an event `V_Q` cannot make. K3 is a check on each state of the same
search: when the monitor's `V_Q` state has an enabled own action, Q has an enabled action of its own. The check is
not "the state is not quiet": the single check's quiet test counts a free provider's reply as progress (docs/spec.md,
"Checks on a state"), so Q's state is not quiet while Q waits for a reply, but in `Sys` the linked provider may stay
silent, and then Q has no corresponding action. So the premises are
decided by one exhaustive single check of Q, with the existing machinery and a new monitor.

**Theorem 3.** Let `Sys` be a pipeline that satisfies P1 to P6 except that one or more components Q are key-indexed
(every port keyed by K) instead of `per K`, and let `Sys'` replace each such Q by a key view `V_Q` with K1 to K4
established. Then:

1. (safety) if `Sys'_1` satisfies `φ(#1)`, then `Sys` satisfies `for each m: φ(m)` for any number of keys;
2. (`respond` and deadlock, global quiet test) if `Sys'_1` has no `obligation` or deadlock, neither has `Sys` when
   its quiet tests are global (a state is quiet for `respond` when no action of any instance is enabled other than a
   fault or a new message of a boundary client, and quiet for deadlock when no action other than a fault is); with
   the per-key quiet tests of section 4.2 this item is open (proof, 2);
3. a violation of `Sys'_1` is **not** a violation of `Sys`: `V_Q` may make a choice (a `Rejected`, a delay) that Q
   makes only with other keys present.

**Proof sketch.**

1. Take a run ρ of `Sys` and a key w. Map each state of `Sys` to a state of `Sys'` by replacing Q's state with
   `V_Q`'s state for w given by K4 (the other keys of `V_Q` are mapped from their own events in the same way). By K2
   each step of ρ is a step of `Sys'` or leaves the slice of w unchanged, with the same events on key w; K1 starts
   it. So the slice of w in ρ is the slice of w in a run of `Sys'`, and Theorem 2 maps that to `Sys'_1`.
2. Take a state s of `Sys` where the slice of w is quiet (in particular, any globally quiet state) and an
   obligation of key w is pending. Its image in `Sys'` has the same pending obligation (the monitors see the same
   events). Every instance of the slice other than `V_Q`'s has no enabled action (the same state as in s). If
   `V_Q`'s instance w had an enabled own action, K3 would give Q an enabled action of its own, on some key, in Q's
   state in s; it is enabled in s as well, since it depends only on Q's variables, queue heads, timers and clock, the
   same in s and in its projection on Q's single check (Theorem 1). This is where
   the step is stuck in general: an action of Q on another key does not make the slice of w move, so s can be quiet
   for w while Q works on other keys. It closes for VIZ's present definition, in which `respond` is judged where
   nothing at all can happen except faults and boundary clients' messages: then Q has no action in s, so `V_Q`'s
   instance w has none, the image is quiet, and `Sys'_1` has the obligation. With the per-key quiet test of section
   4.2, K3 must say "Q has an enabled action on key w", which a FIFO queue does not satisfy (a message waits behind
   others). So the per-key test and Theorem 3 do not combine: decision Q4 (accepted as recommended: the global test
   where a key view is used).
3. Immediate: `V_Q` has more behaviors.

**Violations under a key view.** By principle 2 of 0.1 a violation is never spurious. A violation of `Sys'_1` is
therefore replayed in the concrete `Sys` with Q, with a bounded number of keys (at most Q's capacity plus the keys of
the property), by explicit search guided by the abstract trace. If the replay finds it, it is a violation, exact,
with its concrete trace. Otherwise the result is `inconclusive`, with the abstract trace and the reason (decision
Q11, accepted as recommended). This is the refinement step of CEGAR without the refinement: the key view is fixed,
written once per library component.

**Status.** Safety (1) closes as a sketch; liveness (2) closes for the global quiet test only. A proof document must
define R for the queue of 0.4 and prove K1 to K4 for it, which is N1's work done again as a refinement.

### 4.4 What a general cutoff would need, and why it is not proposed

**Conjecture C1.** For a pipeline in which the only coupling between keys is a capacity of N (a `max N` on a port
that is not keyed by the instance key, or a map of N entries), and a per-key safety property, `Sys_{N+1}` is exact.

The intuition: to make a key's step depend on others, the others must fill the capacity, which needs N of them. The
proof is stuck in three places:

- **Dormant instances.** An instance of a `per` component keeps its state forever after its conversations close. Its
  key stays in the state, so the environment may send it again, and the number of non-initial instances is unbounded.
  A cutoff must show that the instances that matter to the coupling are those the coupling component currently holds,
  which needs an argument that the others are interchangeable: a counter abstraction (Pnueli, Xu and Zuck) over
  instance states, where an instance's state still carries opaque values related to the coupling component's.
- **Order.** A FIFO across keys makes the delivery of one key depend on the history of others, not only on a count.
  The cutoffs of Emerson and Kahlon depend on the shape of the guards (conjunctive or disjunctive), and German and
  Sistla's on a single controller with identical users; neither covers a queue whose order relates many keys.
- **Data.** Data independence (Wolper; Lazić and Nowak) gives a cutoff of the number of key values the system can
  hold at once plus the property's, which here is unbounded because of dormant instances.

Parameterized verification is undecidable in general (Apt and Kozen), so a general cutoff for VIZ systems is not to be
expected. Theorem 3 sidesteps C1: the key view makes the coupling a free choice, which costs completeness (section
4.3, item 3) and keeps soundness. C1 is listed for research and is not on N8's path.

### 4.5 Related work for Part A

- **Parameterized verification and cutoffs.** Apt and Kozen (undecidability); German and Sistla (systems with many
  identical processes and a controller); Emerson and Namjoshi (token rings); Emerson and Kahlon, "Reducing model
  checking of the many to the few" (cutoffs for guarded systems); the survey of Bloem, Jacobs, Khalimov, Konnov,
  Rubin, Veith and Widder. Theorem 2 is the degenerate case of no interaction, where the cutoff is the number of
  quantified variables; its value is that VIZ's type rules (R1 to R4, P2) make that case syntactic.
- **Data independence.** Wolper (POPL 1986) showed that a program that only copies and compares a data type can be
  checked with a small domain for properties about one datum; Lazić (with Nowak and Roscoe) extended it. VIZ's
  renaming of opaque values (Lemmas 3 and 4 of cutoff-proof.md) is this argument, and Lemma C uses it again.
- **Symmetry reduction.** Ip and Dill (scalarsets in Murφ), Emerson and Sistla, and Clarke, Enders, Filkorn and Jha.
  The canonical renaming of the explicit search is a symmetry reduction; Theorem 2 is stronger, since it removes the
  other keys instead of merging their permutations.
- **Local and thread-modular reasoning.** Flanagan and Qadeer (thread-modular model checking); Cohen and Namjoshi,
  "Local proofs for global safety properties" (title checked), which proves global safety from per-process invariants
  and notes that local reasoning is incomplete, as Theorem 3's item 3 is. Their completion of local proofs is a
  candidate for refining a key view if a fixed one proves too weak.

## 5. Part B: assume-guarantee for the rest

Part A covers systems that split by key. The rest (fan-in to a shared service, request and reply to a component
that is not per key, two components that talk in both directions) needs assume-guarantee: each component is checked
alone under an assumption about its peers, and proves a guarantee that discharges the peers' assumptions.

### 5.1 Assumptions and guarantees in VIZ terms

VIZ already has both, implicitly:

- **The assumption of a port** is its contract (the free peer follows the protocol, with the declared queue and
  order) plus its declared faults and broker freedoms. Call it `A_{i,p}`: the set of traces of the peer's sends and
  the channel's actions on port p that the single check allows.
- **The guarantee** of a component is everything its single check proves: protocol conformance on every port, no
  runtime error, and its properties. Each property is over the component's own events.

Theorem 1 is the rule for these: the guarantee "conforms to the protocol" discharges the assumption "the peer
follows the protocol", and L2 and L5 discharge the faults and the freedoms. A stronger rule is needed when a
component's property holds only because the peer does more than its protocol says: for example the queue's guarantee
"a message is delivered again after its `Ack` only as a copy already in flight" (Q2), which the worker's exactly-once
rests on and which a free broker does not give. 0.1 states such things as broker freedoms with a fixed meaning; a
general rule lets a port state its own assumption.

**A proposed form** (decision Q5, accepted as recommended: added when an example outside key-preserving pipelines
needs it): `assume` on a port, a safety property over the events of that port written from the peer's side,
restricting the free peer:

```
service Worker {
  provides jobs: Deliver
  assume jobs: after jobs!Ack never jobs?Job        // per conversation: no new delivery after Ack
}
```

The single check then explores only peer moves that keep every `assume` monitor unviolated.

### 5.2 Theorem 4: the circular rule for safety

**Conditions on assumptions and guarantees.**

- **G1, safety.** Each assumption and guarantee is a safety property (the forms of docs/spec.md except `respond`).
- **G2, who controls what.** An assumption `A_{i,p}` constrains only actions controlled by the peer of p and by the
  channel (the peer's sends, losses, copies, reorderings, redeliveries); a guarantee `G_i` constrains only actions
  controlled by i (its sends and the outcomes of its calls, which are i's events). On each port the events split into
  inputs and outputs by the protocol's `?` and `!`, so this is syntactic.
- **G3, receptiveness.** A component never blocks an input its protocol allows: an input that is not in the protocol
  is rejected by the runtime (rule 4), one that is in it runs a handler or is `missing_handler`, a violation of the
  single check. So an assumption can never be "discharged" by a component refusing to listen.
- **G4, link entailment.** For each link (i.p, j.q): every trace of the link's events allowed by `G_j` (restricted to
  q), by the link's channel (its queue, order and declared faults) and by j's protocol, is allowed by `A_{i,p}`. This
  is a finite check: the product of `G_j`'s monitor, the channel and `A_{i,p}`'s monitor, over the link's events
  alone, explored exhaustively (a per-key link is checked on one key by Theorem 2).
- **G5, assumptions on links only.** Every `assume` is on a linked port. A boundary port keeps its free peer in `Sys`,
  which no guarantee constrains, so G4 cannot discharge an assumption there: a component that assumes its boundary
  client never sends X proves `never Bad`, and in `Sys` the free client sends X. A component with an `assume` on a
  boundary port gives no guarantee to the system: the system properties that would rest on it are refused with a
  code (section 6). Theorem 1 alone never transfers a verdict proved under an `assume`; Theorem 4 does, under G5.
  (Alternative: lift a boundary assumption to an assumption of the system on its environment, stated with the
  verdict, which then holds only under it; a conditional verdict is a larger change.)

**Theorem 4.** If every component's single check proves `G_i` under its assumptions (`M(C_i)` restricted to
`A_{i,p}` on every port p proves `G_i`), and G1 to G5 and L1 to L8 hold, then every run of `Sys` satisfies every
`G_i`, and every `A_{i,p}`.

**Proof.** Suppose not, and take a shortest run ρ of `Sys` whose trace violates some `G_i` or some `A_{i,p}`. A
violation of a safety property is seen at its last step (G1), and that step is controlled by one party (G2).

- If the last step violates `A_{i,p}`, p is linked (G5), and the step is a step of the peer j or of the link's
  channel. If it is a step of j that also violates `G_j`, the next case applies to j. Otherwise every guarantee holds
  on all of ρ (the prefix by minimality, the last step by assumption), and j conforms to its protocol (Theorem 1), so
  the link's trace up to and including the step is allowed by `G_j`, by the channel and by j's protocol. By G4 it is
  allowed by `A_{i,p}`: contradiction.
- If the last step violates `G_i`, it is a step of i. The prefix before it satisfies every assumption (ρ is
  shortest), so by Theorem 1 its projection on i is a run of `M(C_i)` that stays within the assumptions; the last step
  is enabled there too (G3: i's step does not depend on the peers' cooperation). So `M(C_i)` restricted to its
  assumptions reaches a violation of `G_i`: contradiction with the single check. ∎

The rule is circular (i's assumption may rest on j's guarantee and j's on i's), and sound because of G1 and G2: no
party can violate the other side's assumption at the same step at which its own guarantee would fail. This is
Abadi and Lamport's composition principle (in their terms, the guarantee holds one step longer than the
assumption, their "while-plus") and Misra and Chandy's proof rule for networks of processes, both for safety.

**Status.** Closes, given Theorem 1. What is new for VIZ is the `assume` form, the restricted single check, the
link entailment check G4 and the rule G5. The restricted check needs care for the `respond` and deadlock checks: an
assumption that prunes peer moves changes which states are quiet, so a liveness verdict under an assumption is not
sound by Theorem 4. Under an `assume`, `respond` and deadlock are judged as today, on the unrestricted moves of the
free peer restricted only where the assumption forbids a send (it may not forbid the peer from staying silent; G2
already makes silence always allowed). This is to be proved, and until it is, a component with an `assume` reports
its `respond` and deadlock verdicts as not covered.

### 5.3 What a component's contract must state

For Theorem 4 to be usable in VIZ's semantics, a guarantee that another component relies on must be stated:

- **On its own outputs only** (G2): "after `Ack` the worker never sends `Nack` on the same conversation", never
  "the broker does not redeliver".
- **Per conversation, with the conversation's key** when the peer's assumption is per conversation: VIZ's `for each`
  inside a non-`per` component, or implicitly per instance in a `per` component.
- **Robust to the declared faults**: a guarantee over the component's sends holds whatever the channel does, since
  faults act after the send. An assumption over the peer's sends is stated at the receiver after the channel: G4's
  channel includes the link's faults, so an assumption that ignores copies or losses fails G4 when the link has them.
- **Untimed in its relation to the peer.** Message delivery has no time bound in VIZ (docs/design/0.1-language.md,
  "The core model", 4), so a guarantee can bound the component's own reaction time on its own clock (a `within`), but
  an assumption cannot rest on the peer answering in time. Timed assumptions on peers are out (as D10, a network
  delivery bound, is out of 0.2).
- **Over values by equality** for opaque values (renaming), as every property already is.

### 5.4 Liveness: Theorem 5

The safety rule does not extend to liveness: circular reasoning about liveness is unsound in general (each side can
wait forever for the other). McMillan's rule for circular liveness reasoning breaks the circle by induction over
time; Namjoshi and Trefler give a sound and complete circular rule with auxiliary assertions on the interfaces
(title checked), and Maier shows that circular rules of a certain compositional form cannot be both sound and
complete (title checked). N8 needs much less, because VIZ's liveness is narrow: `respond` and deadlock are judged on
quiet states, which makes them properties of the reachable states, not of infinite runs.

**The wait-for graph.** Draw an edge from i to j when i's `respond` or deadlock verdict assumes j answers (i requires
a port that j provides: the single check lets the free provider answer, so a state where i waits for a reply is not
quiet). An acyclic graph is not enough: a provider j may owe i its answer while it waits for another input (a next
message of a linked client, or a reply of its own provider). In each single check a free peer supplies that input,
so neither reports anything, while `Sys` can be quiet with i's obligation pending; the graph has only the edge
i → j and does not see the wait. Theorem 5 therefore restricts the providers:

- **W, answer in the handler.** For every linked `provides` port of a component j, no reachable state of j's single
  check has a conversation of that port in a protocol state with a send (`!`) out of it: every send a request calls
  for is made by the handler that takes the request, and j never owes an answer between steps. A state check of j's
  own single check.

**Theorem 5 (sketch).** If every component satisfies W, and each component has no `obligation` in its single check,
then `Sys` has none, whatever the shape of the wait-for graph; and `Sys` has no deadlock on a linked `provides` port
(W excludes the state). Sketch: take a quiet state s of `Sys` with a pending obligation of i. In i's single check,
`α_i(s)` has the same actions of i (the same variables, queue heads, timers and clock); the free clients of i's
`provides` ports do not count, in both (the obligation test excludes their messages); the boundary peers are those of
`Sys`, where none moves; the queues toward linked peers are empty (the peer's take would be enabled in `Sys`); and
the free provider j of a linked `requires` port of i sends only if j's protocol state allows a send, which W excludes
(s projects to a reachable state of j's single check, Theorem 1). So `α_i(s)` is quiet with the same pending
obligation, and i's single check reports it. Under W no provider waits, so no cycle of waits can form.

**Outside W** (a provider that waits for another input before it answers, or a protocol where it may stay silent):
open, for an acyclic graph as for a cycle (i waits for j, which waits for i, a distributed deadlock no single check
can see). So is a deadlock on a boundary `provides` port of a component that has a linked `provides` port: it may
wait for a linked client that never sends, which its free client would send. The route to close it, an induction
down a wait-for graph whose edges cover every input a provider may wait on, needs j's single check to report the
wait as a deadlock or an obligation, which j's free peers prevent. N8 does not propose a liveness rule for such
systems in 0.4: a system outside W is checked by Part A (if key-preserving, the one-key product sees the wait) or
its liveness verdict is reported as not covered (decision Q4, accepted as recommended).

**Livelock.** Because `respond` is judged on quiet states, a run that cycles forever (a message lost and redelivered
forever under `loss any`) never reaches a quiet state and violates nothing. This is VIZ's present semantics, and it
carries over to systems unchanged; it is why section 7's target uses bounded loss.

### 5.5 Related work for Part B

- **Misra and Chandy**, "Proofs of networks of processes" (1981): circular rules for safety over message histories.
  Theorem 4's induction is theirs.
- **Abadi and Lamport**, "Composing specifications" (1993) and "Conjoining specifications" (1995): the composition
  theorem for assumption/guarantee specifications, its condition that assumptions be safety properties, and the
  split of actions between environment and component that G2 restates.
- **Jones** (rely-guarantee) and **Owicki and Gries**: the shared-variable counterpart; Flanagan and Qadeer automate
  it for threads, as section 4.3 uses.
- **McMillan**, "Circular compositional reasoning about liveness" (1999), and his compositional proof of Tomasulo's
  algorithm; **Namjoshi and Trefler**, "On the completeness of compositional reasoning methods" (2010); **Maier**
  (2003) on the limits of circular rules.
- **Pnueli**, "In transition from global to modular temporal reasoning about programs" (1985); **Henzinger, Qadeer
  and Rajamani**, "You assume, we guarantee" (1998); **Alur and Henzinger**, reactive modules.
- **Interface automata** (de Alfaro and Henzinger) and **contract-based design** (Benveniste et al., "Contracts for
  system design"): the theory of when two interfaces are compatible, which L1 and G4 are instances of.
- **Learning assumptions**: Cobleigh, Giannakopoulou and Păsăreanu. A way to find an `assume` automatically, which
  N8 does not need for its target.
- **ModP**: Desai, Phanishayee, Qadeer and Seshia, "Compositional programming and testing of dynamic distributed
  systems" (OOPSLA 2018; title checked): assume-guarantee by trace refinement for asynchronously communicating state
  machines with dynamic creation, the closest setting to VIZ's. ModP uses it to test; VIZ needs it to prove.
- **Communicating finite-state machines**: Brand and Zafiropulo showed that unbounded FIFO channels make
  verification undecidable. VIZ's channels are bounded (`queue N`), which is why every product above is finite per key.

## 6. The `system` declaration

Minimal: enough to name instances, join ports, declare link faults and state properties across components.

```
system Jobs {
  instance prod:   Produce            // a component; for a `per` component, the family of its instances
  instance queue:  JobQueue
  instance work:   Work
  instance ledger: Record

  link prod.out   -> queue.in         // a requires port -> a provides port, same contract
  link queue.out  -> work.jobs
  link work.eff   -> ledger.in

  faults { loss 1 on queue.out, dup 1 on work.eff }       // per link, named by its requiring end

  property once:  for each m: at_most 1 ledger.in[m]?Apply or ledger.in[m]?Park
  property done:  for each m: after prod.out[m]?Accepted respond ledger.in[m]?Apply or ledger.in[m]?Park
}
```

**Typing.**

- `instance n: C` names a component declared in the same files. Instance names are unique. A component may be
  instantiated more than once (two instances of a non-`per` component are two components).
- `link a.p -> b.q`: `p` is a `requires` port of a, `q` a `provides` port of b, with the same contract (L1); each port
  is linked at most once; a ≠ b. The idempotent, refusal and broker-freedom rules L3 to L5 are checked here.
- `faults` names links by their requiring end. Each budget is covered by both ends' declared budgets (L2). Faults on
  boundary ports are what remains of the components' declared budgets after the links of the same budget (L2).
- **Events** in system properties are written `instance.port[key]?Msg` (and `!`, `~`), from that instance's point of
  view. On a port keyed by the instance key, the key is written too (`prod.cli[m]`), so that `for each m` can range
  over the keys of `per` instances, which is not allowed inside a `per` component today.
- **Part A applies** when the typechecker finds P1 to P3 (every component `per` the same K, every link key-preserving),
  or P1 to P3 with key-indexed components that have a key view (Theorem 3). Otherwise the system is checked by Part B
  (Theorem 4) for the properties it can decompose, and the others are refused with a code that names what is missing:
  N8 never checks a system property it cannot prove exactly.
- The components' own properties stay theirs and keep their single-check verdicts (Theorem 1 transfers them; a
  verdict proved under an `assume` transfers by Theorem 4 only, under G5).

**Semantics.** The product of section 1.2, with the quiet test of decision Q4 (accepted as recommended): the global
one when a key view is used, the per-key one of section 4.2 otherwise. `viz check` on a system reports one verdict
per system property and lists which theorem justified it, the side conditions it checked, and, for Theorem 3, the
key views it relied on.

## 7. The worked target

### 7.1 The example and its producer

`examples/queue-worker` has one component, the worker, with a free broker on `jobs: Deliver`, `redeliver` and
`dead_letter 3`. The target adds a producer, makes the broker a component (the queue of 0.4's M1), and gives the
effect a receiver, so that "processed with effect" is an event of the system. Sketch, in the proposed syntax:

```
// the producer: one instance per job, created by its client's Submit
component Produce for Producer per m: MsgKey {
  on cli?Submit(b)     { send out[m]!Put(b) }        // key-preserving: the instance key
  on out[x]?Accepted   { send cli!Confirmed }
  on out[x]?Rejected   { send cli!Refused }
}

// the worker: one instance per job; its state is the job's idempotency record
component Work for Worker per m: MsgKey {
  var st: enum { Fresh, Applied, Parked } = Fresh
  var tries: int[0..2] = 0
  on jobs?Job(b) {
    if st != Fresh { send jobs!Ack }                  // a redelivery after the effect: acknowledge only
    else if run(b) { st = Applied  send eff[m]!Apply(b)  send jobs!Ack }
    else if tries < 2 { tries = tries + 1  send jobs!Nack }
    else { st = Parked  send eff[m]!Park(b)  send jobs!Ack }
  }
  on eff[x]?Done { }
}

// the ledger: the effect's receiver, deduplicating copies on the link
component Record for Ledger per m: MsgKey {
  on in?Apply(b) { send in!Done }
  on in?Park(b)  { send in!Done }
}
```

with `Effect` a contract keyed by `MsgKey` (`Idle ? Apply -> Busy`, `Idle ? Park -> Busy`, `Busy ! Done -> Done`),
`requires eff: Effect max 1` on the worker, `provides in: Effect dedup` on the ledger, and the queue `JobQueue`
providing `in: Publish` and requiring `out: Deliver`, with `dead_letter 3`.

### 7.2 The property, formally

For each message key m, write, in the system's trace:

- `conf(m)`: `prod.out[m]?Accepted`, the producer receives the queue's confirm;
- `put(m)`: `prod.out[m]!Put`;
- `eff(m)`: `ledger.in[m]?Apply`, the effect, counted at the receiver after deduplication (a copy that `dedup`
  answers makes no `?` event; it is replayed, docs/spec.md, "Keys, conversations and instances");
- `park(m)`: `ledger.in[m]?Park`, the job given up, visibly;
- `dl(m)`: `queue.out[m]~DeadLetter`.

"Every confirmed job is processed with effect exactly once" is, for the example as it is, **false**: `run` is a
non-pure external that may return `false` at every call, so a job can fail forever, and the worker parks it after
three attempts (or, in `component-always-nack.viz`, sends it to the dead-letter queue). No program can apply a job
whose processing always fails, and VIZ has no fairness on externals. The property that replaces it (decision Q2,
accepted as recommended):

- **S1 (at most once):** `for each m: at_most 1 eff(m) or park(m)`.
- **S2 (no phantom):** `for each m: put(m) precedes eff(m) or park(m)`.
- **S3 (no dead letter):** `for each m: never dl(m)` (the worker parks after two `Nack`s, so the queue's limit of 3
  is never reached).
- **L (at least once):** `for each m: after conf(m) respond eff(m) or park(m)`, judged on quiet states (no new
  `Submit` from the producer's clients; network faults do not count as progress; the queue's redeliveries and timers
  are the queue's own actions, and do).

S1 and L together say: in every run that reaches a quiet state after the confirmation, every confirmed job is
applied or parked exactly once, and never both. L judges only quiet states, so a run that stays busy forever (other
keys keep an action enabled, or a livelock, section 5.4) is under no obligation; that is VIZ's present meaning of
`respond`. "Applied exactly once" alone is S1 and L under the further assumption that `run` returns `true` within the
worker's three attempts (two `Nack`s, then the park): "`run` eventually succeeds" is not enough, since the worker
parks after its third failure even if a later call would succeed. That assumption is not stated in VIZ (decision
Q2).

**Why the effect is a message.** An external call is not exactly-once in any runtime: a crash after `run` returns and
before the handler's transaction commits makes the durable runtime run the handler again (the durable profile:
"a crash is a delay plus a duplicate", docs/spec.md), and `run` is called twice, while the model, in which a handler
is atomic, calls it once. Effects that can be exactly once are those inside the transaction: the instance's own
state, and messages in its outbox to a receiver that deduplicates. The target therefore puts the effect in a message
to a `dedup` receiver (decision Q3, accepted as recommended).

### 7.3 Its proof, via A and B

1. **The queue's key view (Theorem 3).** `V_Q` is `per m`: on `in?Put(b)` it answers `Accepted` and stores b, or
   `Rejected` (a free choice: the queue may be full); once it stored b it may send `out!Job(b)`; after a `Nack` it
   may send `Job(b)` again, and at the third `Nack` it makes `~DeadLetter`; it may redeliver while no reply came
   (as `redeliver` does); after `Ack` it sends nothing new on m. These are Q1 to Q3 and the per-key part of Q8. K1 to
   K4 are proved for the queue component by one single check with the key view's monitor (section 4.3).
2. **The one-key system (Theorem 2).** `Sys'` = producer, `V_Q`, worker and ledger, all `per m` and linked
   key-preserving. By Theorem 2, S1, S2, S3 and L for any number of keys are decided by `Sys'_1`: one instance of
   each, key `#1`, with the boundary peer of `prod.cli` and the link faults. That is a finite state space of a few
   thousand states at most (each component has a handful of states per key, the queues have length 1, the budgets
   are 1), explored exactly.
3. **Back to the concrete queue (Theorem 3).** A proof of S1 to S3 on `Sys'_1` is a proof on `Sys` with the queue,
   for any number of keys. L carries over with the global quiet test (section 4.3, 2).
4. **Theorem 1** carries the components' own verdicts (protocol conformance, the queue's Q1 to Q8) into `Sys`.

Why it holds, informally: the worker's per-instance state `st` makes a redelivery after the effect an `Ack` without a
second `Apply` (S1 against the queue's redeliveries); `dedup` on the ledger makes a copy of `Apply` on the link a
replay, not a second `?Apply` (S1 against `dup 1 on work.eff`); the producer confirms only on `Accepted`, after which
the queue stores the job, delivers it and redelivers it after the lost delivery of `loss 1 on queue.out` (L); the
worker sends at most two `Nack`s per job (S3).

The mutants the proof must reject, each with a violation replayed in the concrete system: the worker without `st`
(two `Apply` after a redelivery that crosses the `Ack`, the case docs/spec.md describes under `redeliver`); the ledger
without `dedup` with `dup 1 on work.eff`; the producer that confirms on `Rejected` (L fails: nothing is stored); the
worker of `component-always-nack.viz` (S3 fails); a queue that delivers anew after `Ack` (K2 fails for that queue, so
Theorem 3 does not apply and the system is refused, or, with its true key view, S1 fails).

### 7.4 What a component cannot carry into the claim

The end-to-end claim of 0.4 for this system rests on, besides N8: Q1 (no loss after confirm) on the real store (N4,
and `fsync` as a named assumption); the durable runtime keeping the worker's `st` and the ledger's `dedup` records
across crashes (PO1, PO2); `dedup` records kept as long as a copy can arrive (the runtime keeps 64 in memory today,
docs/spec.md; the roadmap ties retention to the redelivery horizon in M2); and real faults within the declared
budgets (N7). N8 proves the model; those obligations carry it to the running system.

### 7.5 What the language lacks today to state it

1. **The `system` declaration** (section 6): instances, links, link faults, system properties, events named by
   instance, `for each` over the keys of `per` instances.
2. **The queue as a component.** Redelivery and dead-lettering are freedoms of a free broker, not actions a component
   can perform: a component that sends `Job` again while its protocol state is `Working` makes
   `send_outside_protocol`. The queue needs forms that perform them (a redelivery as a copy of the last message of a
   conversation, a dead letter that ends the conversation on both sides), which 0.4's M1 introduces with the queue
   component; L5 relates them to the worker's declared freedoms.
3. **The key view** of the queue, `V_Q`, and the refinement monitor that checks K1 to K4 (section 4.3).
4. **A system-level `respond`**: its quiet test over the system (per key or global, Q4), with the queue's
   redeliveries counted as actions. Today a single check counts a redelivery as a fault, so a `respond` that needs a
   retry after a `Nack` fails with `obligation` in a single check.
5. **The effect as an event of the receiver.** An outcome event of an external is not exactly-once (section 7.2);
   the target needs the effect to be a message to a `dedup` receiver.
6. **Nothing else in the property language**: `for each`, `at_most` with alternatives, `precedes` and `respond`
   exist. The property language needs no new form for the target.

## 8. Gates

Bounded product checks are evidence only, as the roadmap says. A theorem's claim rests on its proof; the gates make
a wrong proof, or code that does not match it, visible.

| Gate | What it checks | Kind |
|---|---|---|
| G1 (Theorem 2) | a generator of random key-preserving pipelines (two to four `per` components, random contracts and handlers, link faults); a concrete product explorer with 1, 2 and 3 keys must agree with the one-key slice on every per-key system property, `respond` and deadlock per key included; as AT4 does for the cutoff | differential, bounded |
| G2 (Theorem 1) | for random pairs and chains of linked components: every reachable state of the bounded product maps by α_i to a reachable state of `M(C_i)`, and every property a single check proves holds on the product | translation validation on every reachable state, bounded |
| G3 (Theorem 3) | the key-view monitor on the queue component (K1 to K4, exhaustive); and the concrete system with the queue and up to capacity + 2 keys against `Sys'_1`: every concrete violation appears in `Sys'_1`; every `Sys'_1` violation is replayed or reported `inconclusive` | exhaustive check of the premises; bounded differential |
| G4 (Theorem 4) | the link entailment checks (exhaustive, part of the proof); a bounded product check of the same system with 0.3's engine once it exists, reported as bounded | proof check; bounded evidence |
| G5 (typing) | each side condition L1 to L5, P1 to P3 and the condition G5 of section 5.2 (an `assume` on a boundary port) broken on purpose by a mutated system: refused with its code | mutation |
| G6 (target) | section 7: the system proved; each mutant of 7.3 gives its violation, replayed in the concrete system by `viz run` | regression |

The reference explorer comes first, as for every 0.1 form ("Reference explorer extensions (always before the
checker)"): a plain product explorer over the step function, with concrete keys, before any slice or key view.

## 9. Milestones

N8 starts now, in parallel with 0.2's remaining items and 0.3 (the roadmap's order allows it: it has no code
dependency). Its code waits for the forms of M1 where it needs them.

| Milestone | Content | Gate |
|---|---|---|
| N8.0, research | this document; the owner's decisions of section 11 (taken) | owner review (done) |
| N8.1, product and projection | the `system` declaration in docs/spec.md (syntax, typing, the product's rules); the reference product explorer; the proof document of Theorem 1 with the copy-alignment lemma and F1 decided | G2, G5 for L1 to L4 |
| N8.2, per-key cutoff | the proof document of Theorem 2 against the product's rules; the slice checker; per-key `respond` and deadlock | G1 |
| N8.3, key views | needs 0.4's M1 (the queue component and its forms); the key view of the queue, the refinement monitor, the proof of K1 to K4 for it; replay of abstract violations | G3 |
| N8.4, the target | section 7 checked: S1 to S3 and L proved; the mutants | G6 |
| N8.5, assume-guarantee | when an example outside key-preserving pipelines needs it (decision Q5): `assume`, the restricted single check, the link entailment check, the proof document of Theorem 4; Theorem 5 under W | G4 |

0.4's gate for N8 ("an end-to-end property proved") is reached at N8.4. N8.5 widens what can be proved, and is not
needed for the gate (decision Q5, accepted as recommended).

## 10. Risks

| Risk | Mitigation |
|---|---|
| Theorem 1's copy alignment does not close without changing rule 2 (F1), and a change moves verdicts | the change only affects protocols where a reply copy is allowed again; measure it on the corpus first (decision Q9); a simulation proof is the fallback |
| the key view of the queue is too coarse, and the target's L fails on `Sys'_1` with a choice only a full queue makes | the replay gives `inconclusive`, never a wrong verdict; then refine the view (a `Rejected` only while the producer has more than one job in flight) or check the concrete system with bounded keys as evidence while the view is refined |
| per-key liveness and key views do not combine (section 4.3, 2) | keep the global quiet test for systems with key views (Q4), which is VIZ's present meaning of `respond` |
| real pipelines are not key-preserving (fan-in, aggregation, a key changed at a stage, consumer groups) | Part B for them, with Theorem 4; what neither part covers is refused with a code, never checked weakly |
| the target as stated in the roadmap is false (section 7.2) | the owner replaced it by S1, S2, S3 and L (decision Q2); the roadmap's N8 gate cites section 7.2 |
| liveness across a provider that waits for another input (outside Theorem 5's W), or circular liveness, is needed for a real system | out of 0.4; such a system's liveness verdict is reported as not covered, unless Part A applies |
| the product of many components per key grows | a slice has one instance per component; at most a few thousand states for the target; 0.3's engine for larger slices |
| the literature cited by title only is misread | each paper read in full before its proof document cites it (section 12) |
| 0.4's queue forms (M1) slip, and N8.3 with them | N8.1 and N8.2 do not depend on M1; the target can be checked first with a hand-written per-key queue model, reported as a model, while the queue component is built |

## 11. Decisions

The questions put to the owner, with the recommendation of this document. The owner's decisions follow the table.

| Id | Question | Recommendation |
|---|---|---|
| Q1 | The scope of end-to-end properties in 0.4 | per-key properties of key-preserving pipelines (Theorem 2), with key views for the native services (Theorem 3); properties across keys (D9) stay out, except r distinct keys of an independent pipeline (Theorem 2') |
| Q2 | The exact statement of the target | S1, S2, S3 and L of section 7.2: every confirmed job is applied or parked exactly once, never both, and never dead-lettered; "applied exactly once" alone needs a fairness assumption on externals that VIZ does not have, and is not claimed |
| Q3 | What an "effect" is | a message to a `dedup` receiver, or the state of a `per` instance in the colocated store; the docs say plainly that an external call is never exactly-once |
| Q4 | The quiet test of `respond` and deadlock in a system | global (nothing can happen but faults and boundary clients) when a key view is used; per key otherwise; a cyclic wait-for graph's liveness reported as not covered |
| Q5 | Assume-guarantee (`assume`, Theorem 4) in 0.4 | prove Theorem 4 now (it closes) but add the `assume` form only when an example outside key-preserving pipelines needs it; the gate of N8 does not need it |
| Q6 | Key views: written or derived | written by hand in the standard library next to each service, checked by the refinement monitor (K1 to K4); derived views later |
| Q7 | Link faults | declared in the `system`, each covered by both ends' budgets (L2) |
| Q8 | Refusals (`max`) on linked `provides` ports | not allowed (L4) until a refusal lemma is proved |
| Q9 | F1, the copy of a reply at the free client (rule 2) | measure first: count the corpus programs whose protocol allows a reply again after itself; if none, prove Theorem 1 with the map and a typing rule; otherwise prove it with a simulation and leave rule 2 alone |
| Q10 | Shared externals and timelines across components | separate per component in 0.4 (L6); binding them is later |
| Q11 | A violation found under a key view | replayed in the concrete system with bounded keys; reported only if replayed, otherwise `inconclusive` with the abstract trace (principle 2 of 0.1) |
| Q12 | Where `system` lives | in the same files as the services and components, one `system` per check; `viz check` on a file with a `system` checks the system |

**Owner decisions.** The owner accepted the recommendation of each question as written:

- **Q1:** per-key properties of key-preserving pipelines, with key views for the native services; properties across
  keys stay out, except r distinct keys of an independent pipeline.
- **Q2:** the target is S1, S2, S3 and L of section 7.2, in place of the roadmap's "processed with effect exactly
  once"; "applied exactly once" alone is not claimed.
- **Q3:** an effect is a message to a `dedup` receiver or the state of a `per` instance in the colocated store; an
  external call is never exactly-once.
- **Q4:** the global quiet test when a key view is used, the per-key one otherwise; liveness Theorem 5 does not cover
  is reported as not covered.
- **Q5:** Theorem 4 is proved now; the `assume` form comes when an example outside key-preserving pipelines needs it,
  and N8's gate does not wait for it.
- **Q6:** key views written by hand in the standard library, checked by the refinement monitor; derived views later.
- **Q7:** link faults declared in the `system`, each covered by both ends' budgets.
- **Q8:** no refusal on a linked `provides` port until a refusal lemma is proved.
- **Q9:** F1 is measured on the corpus first; then the map with a typing rule, or a simulation with rule 2 unchanged.
- **Q10:** externals and timelines separate per component in 0.4.
- **Q11:** a violation under a key view is reported only if replayed in the concrete system, otherwise
  `inconclusive` with the abstract trace.
- **Q12:** `system` lives in the same files as the services and components, one per check.

Four rules came from review after these decisions. They add no option: L2's remainder (boundary ports keep what the
links leave of a component's budget) makes explicit how Q7's cover counts a budget that spans linked and boundary
ports; Theorem 5's W makes explicit which liveness Q4 reports as not covered (a linked provider that waits for another
input before it answers, in an acyclic graph as in a cycle); and P3's rule on boundary `requires` ports and Theorem
4's G5 (assumptions on linked ports only) narrow where Q1's Theorem 2 and Q5's Theorem 4 apply.

Three clarifications came from a later review. They narrow claims and change no decision: Q4's quiet tests, global
or per key, keep the two meanings of a single check (a boundary client's enabled send is progress for deadlock, not
for `respond`); K3 asks for an enabled action of Q's own, not for a state that is not quiet, since a free provider's
reply in Q's single check has no counterpart in `Sys` when the linked provider is silent; and Q2's target holds on
runs that reach a quiet state after the confirmation, while "applied exactly once" alone would need `run` to succeed
within the worker's three attempts, which is more than a fairness assumption on externals.

## 12. For the reviewer

1. Theorem 2 is the cutoff's proof with slices for instances. Check that Lemma A holds for every rule of the
   semantics with the link change of section 1.2, rule by rule, and in particular `dedup` records (per port and
   conversation, hence per slice) and `for each` monitors of the components (per instance).
2. Check Theorem 1's case 2: that the free peer of the single check offers every value a linked component can send,
   for every kind of value (integers, opaque, ordered, dates, timelines, instants).
3. F1 and the copy-alignment lemma are the open points of Theorem 1; decision Q9 says how to close them.
4. Theorem 3, item 2: the argument closes only with the global quiet test. Check that no per-key formulation of K3
   holds for a FIFO queue.
5. Theorem 4's proof uses G3 (receptiveness). Check that `max` refusals (excluded by L4) and the cap of 12 external
   calls (a cut, PO9) do not break it: a cut makes the single check `inconclusive`, so no guarantee is claimed.
6. Literature checked for title, venue and claim only (by search): Desai et al., OOPSLA 2018 (ModP); Namjoshi and
   Trefler, ACM TOCL 2010; Maier, FoSSaCS 2003; Cohen and Namjoshi, CAV 2007. Cited from memory and to be checked the
   same way before a proof document relies on them: Emerson and Kahlon, CADE 2000; German and Sistla, JACM 1992;
   Emerson and Namjoshi, POPL 1995; Apt and Kozen, IPL 1986; Wolper, POPL 1986; Lazić and Nowak, CONCUR 2000; Ip and
   Dill, FMSD 1996; Emerson and Sistla, FMSD 1996; Clarke, Enders, Filkorn and Jha, FMSD 1996; Pnueli, Xu and Zuck,
   CAV 2002; Bloem et al., Morgan & Claypool 2015; Flanagan and Qadeer, SPIN 2003; Misra and Chandy, IEEE TSE 1981;
   Abadi and Lamport, ACM TOPLAS 1993 and 1995; McMillan, CHARME 1999 and CAV 1998; Pnueli, 1985; Henzinger, Qadeer
   and Rajamani, CAV 1998; Alur and Henzinger, FMSD 1999; de Alfaro and Henzinger, FSE 2001; Benveniste et al.,
   Foundations and Trends 2018; Cobleigh, Giannakopoulou and Păsăreanu, TACAS 2003; Brand and Zafiropulo, JACM 1983.
